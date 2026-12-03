'use strict';

// bcrypt 6.0.0 call surface used by Puter: async hash(plain, 8) and compare,
// via default import and named { compare }. bcryptjs produces $2b$ hashes and
// verifies $2a$/$2b$/$2y$, so existing hashes stay valid.
const bcryptjs = require('bcryptjs');

exports.hash = bcryptjs.hash;
exports.compare = bcryptjs.compare;
exports.genSalt = bcryptjs.genSalt;
exports.genSaltSync = bcryptjs.genSaltSync;
exports.hashSync = bcryptjs.hashSync;
exports.compareSync = bcryptjs.compareSync;
exports.getRounds = bcryptjs.getRounds;
exports.getSalt = bcryptjs.getSalt;
exports.truncates = bcryptjs.truncates;
exports.setRandomFallback = bcryptjs.setRandomFallback;
exports.encodeBase64 = bcryptjs.encodeBase64;
exports.decodeBase64 = bcryptjs.decodeBase64;
exports.default = exports;