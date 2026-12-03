'use strict';

const { Database: BunDatabase } = require('bun:sqlite');

const kDb = Symbol('db');
const kStatement = Symbol('statement');
const kOpen = Symbol('open');
const kSafeIntegers = Symbol('safeIntegers');
const kDepth = Symbol('depth');

function SqliteError(message, code, errno) {
	if (new.target == null) {
		return new SqliteError(message, code, errno);
	}
	Error.call(this, message);
	Object.defineProperty(this, 'message', { value: '' + message, writable: true, enumerable: false, configurable: true });
	Error.captureStackTrace(this, SqliteError);
	this.code = code;
	this.errno = errno;
}
Object.setPrototypeOf(SqliteError, Error);
Object.setPrototypeOf(SqliteError.prototype, Error.prototype);
Object.defineProperty(SqliteError.prototype, 'name', { value: 'SqliteError', writable: true, enumerable: false, configurable: true });

// bun:sqlite reports the extended result code in `errno` (e.g. 2067 for
// SQLITE_CONSTRAINT_UNIQUE) and the extended name in `code`. The extended
// `code` string passes through unchanged (Puter branches on it); `errno` is
// masked to the primary code for Knex-style consumers, and the extended value
// stays available as `rawCode`, matching better-sqlite3.
function normalizeError(err) {
	if (err instanceof SqliteError) {
		return err;
	}
	if (err != null && typeof err.code === 'string' && err.code.startsWith('SQLITE_') && typeof err.errno === 'number') {
		const wrapped = new SqliteError(err.message, err.code, err.errno & 0xff);
		Object.defineProperty(wrapped, 'rawCode', { value: err.errno, writable: true, enumerable: false, configurable: true });
		Object.defineProperty(wrapped, 'stack', { value: err.stack, writable: true, enumerable: false, configurable: true });
		return wrapped;
	}
	return err;
}

function assertOpen(db) {
	if (!db[kOpen]) {
		throw new TypeError('The database connection is not open');
	}
}

function toRow(row) {
	for (const key in row) {
		const value = row[key];
		if (value instanceof Uint8Array) {
			row[key] = Buffer.from(value);
		}
	}
	return row;
}

// better-sqlite3 binds booleans as integers; bun:sqlite also accepts them,
// but normalizing here keeps the bound values identical across drivers.
function bindArgs(args) {
	return args.map((value) => {
		if (typeof value === 'boolean') return value ? 1 : 0;
		return value;
	});
}

class Statement {
	constructor(db, statement) {
		this[kDb] = db;
		this[kStatement] = statement;
	}

	get reader() {
		return this[kStatement].reader;
	}

	safeIntegers(toggle) {
		assertOpen(this[kDb]);
		this[kStatement].safeIntegers(toggle === undefined ? true : Boolean(toggle));
		return this;
	}

	all(...args) {
		assertOpen(this[kDb]);
		if (!this[kStatement].reader) {
			throw new TypeError('This statement does not return data. Use run() instead');
		}
		try {
			return this[kStatement].all(...bindArgs(args)).map(toRow);
		} catch (err) {
			throw normalizeError(err);
		}
	}

	get(...args) {
		assertOpen(this[kDb]);
		if (!this[kStatement].reader) {
			throw new TypeError('This statement does not return data. Use run() instead');
		}
		try {
			const row = this[kStatement].get(...bindArgs(args));
			return row == null ? undefined : toRow(row);
		} catch (err) {
			throw normalizeError(err);
		}
	}

	run(...args) {
		assertOpen(this[kDb]);
		try {
			return this[kStatement].run(...bindArgs(args));
		} catch (err) {
			throw normalizeError(err);
		}
	}
}

function Database(filename, options) {
	if (new.target == null) {
		return new Database(filename, options);
	}
	if (filename == null) {
		filename = '';
	}
	if (typeof filename !== 'string') {
		throw new TypeError('Expected first argument to be a string');
	}
	if (options == null) {
		options = {};
	}
	if (typeof options !== 'object') {
		throw new TypeError('Expected second argument to be an options object');
	}

	let name = filename.trim();
	if (name === '') {
		name = ':memory:';
	}

	this[kOpen] = true;
	this[kSafeIntegers] = false;
	this[kDepth] = 0;
	try {
		// `nativeBinding` is deliberately dropped: there is no addon to load.
		this[kDb] = new BunDatabase(name, { readonly: Boolean(options.readonly) });
	} catch (err) {
		this[kOpen] = false;
		throw normalizeError(err);
	}
	// better-sqlite3 enables foreign keys on open and waits up to 5s on a
	// locked database; bun:sqlite leaves both off by default.
	this[kDb].exec('PRAGMA foreign_keys = ON');
	this[kDb].exec('PRAGMA busy_timeout = 5000');
}

Database.prototype.prepare = function prepare(sql) {
	assertOpen(this);
	let statement;
	try {
		statement = this[kDb].prepare(sql);
	} catch (err) {
		throw normalizeError(err);
	}
	if (this[kSafeIntegers]) {
		statement.safeIntegers(true);
	}
	return new Statement(this, statement);
};

// better-sqlite3's exec is a no-op for comment-only SQL (Puter migration 0006
// is intentionally empty); bun:sqlite throws "no valid SQL statement" instead.
function isCommentOnlySql(sql) {
	const stripped = sql
		.replace(/\/\*[\s\S]*?\*\//g, ' ')
		.replace(/--[^\n]*/g, ' ');
	return stripped.trim() === '';
}

Database.prototype.exec = function exec(sql) {
	assertOpen(this);
	if (typeof sql !== 'string') {
		throw new TypeError('Expected first argument to be a string');
	}
	if (isCommentOnlySql(sql)) {
		return this;
	}
	try {
		this[kDb].exec(sql);
	} catch (err) {
		throw normalizeError(err);
	}
	return this;
};

// Synchronous transactions with better-sqlite3 semantics: the returned
// function runs fn inside BEGIN/COMMIT, rolling back on throw; nested calls
// use savepoints so an inner failure can be caught by the outer fn without
// losing the outer transaction. A fn returning a promise is a misuse and
// rolls back, as in better-sqlite3.
Database.prototype.transaction = function transaction(fn) {
	assertOpen(this);
	if (typeof fn !== 'function') {
		throw new TypeError('Expected first argument to be a function');
	}
	const db = this;

	const make = (beginSql) => function (...args) {
		assertOpen(db);
		const depth = db[kDepth];
		const savepoint = `__compat_sp_${depth}`;
		try {
			db[kDb].exec(depth === 0 ? beginSql : `SAVEPOINT ${savepoint}`);
		} catch (err) {
			throw normalizeError(err);
		}
		db[kDepth] = depth + 1;
		let result;
		try {
			result = fn.apply(this, args);
			if (result != null && typeof result.then === 'function') {
				throw new TypeError('Transaction function cannot return a promise');
			}
		} catch (err) {
			db[kDepth] = depth;
			try {
				if (depth === 0) {
					if (db[kDb].inTransaction) db[kDb].exec('ROLLBACK');
				} else {
					db[kDb].exec(`ROLLBACK TO ${savepoint}`);
					db[kDb].exec(`RELEASE ${savepoint}`);
				}
			} catch (rollbackErr) {
				throw normalizeError(rollbackErr);
			}
			throw err;
		}
		db[kDepth] = depth;
		try {
			db[kDb].exec(depth === 0 ? 'COMMIT' : `RELEASE ${savepoint}`);
		} catch (err) {
			throw normalizeError(err);
		}
		return result;
	};

	const deferred = make('BEGIN DEFERRED');
	deferred.deferred = deferred;
	deferred.immediate = make('BEGIN IMMEDIATE');
	deferred.exclusive = make('BEGIN EXCLUSIVE');
	deferred.default = deferred;
	return deferred;
};

Database.prototype.defaultSafeIntegers = function defaultSafeIntegers(toggle) {
	this[kSafeIntegers] = toggle === undefined ? true : Boolean(toggle);
	return this;
};

Database.prototype.close = function close() {
	if (this[kOpen]) {
		this[kOpen] = false;
		this[kDb].close();
	}
	return this;
};

module.exports = Database;
module.exports.SqliteError = SqliteError;