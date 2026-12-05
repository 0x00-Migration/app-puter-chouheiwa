// Single-origin transport adapter for Puter under the acde runtime.
//
// Puter splits GUI (root domain) and API (api.<domain>) across subdomains and
// hands browsers presigned S3 URLs pointing at the in-process fauxqs server.
// acde delivers one origin (http://acde.local) over a private unix socket and
// only routes the app's declared port. This adapter centralizes the mapping
// without touching upstream business code:
//
//  1. fauxqs keeps listening through the official preload (unix socket), but
//     its reported address becomes the public origin, so presigned URLs are
//     same-origin and server-side SDK calls stay on the socket.
//  2. Server-side http.request to the public origin goes to the fauxqs socket.
//  3. Browser S3 traffic (/<bucket>/...) arriving on the app port is proxied
//     to the fauxqs socket with the signed Host preserved.
//  4. Every other request gets Host rewritten to the root or api.<domain>
//     based on the live express route table, so upstream subdomain gates see
//     the subdomain they expect. Socket.IO upgrades/polling get the root host.
import http from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const probeGate = (handle, subdomains) => {
    let verdict = null;
    const next = (arg) => {
        if (verdict !== null) return;
        verdict = arg === 'route' ? false : arg instanceof Error ? null : true;
    };
    try {
        handle({ subdomains }, {}, next);
    } catch {
        return null;
    }
    return verdict;
};

function buildRouteTable(app) {
    const routes = [];
    // express 5.2 exposes the router via app.router (closure-backed getter);
    // older express used app._router.
    const stack = app?.router?.stack ?? app?._router?.stack ?? [];
    for (const layer of stack) {
        if (!layer.route) continue;
        const methods = Object.keys(layer.route.methods).filter(
            (m) => layer.route.methods[m],
        );
        const first = layer.route.stack[0]?.handle;
        let allowRoot = null;
        let allowApi = null;
        if (typeof first === 'function') {
            const src = Function.prototype.toString.call(first);
            // The subdomain gate and the root-only gate are pure functions of
            // req.subdomains; anything else (auth, rate limit) is not probed.
            if (/allowList|subdomains/.test(src)) {
                allowRoot = probeGate(first, []);
                allowApi = probeGate(first, ['api']);
            }
        }
        // Prefer the precompiled regexp; fall back to express's own matcher
        // for layers that expose it lazily. Classification runs in the same
        // synchronous tick as dispatch, which re-matches and resets params.
        const regexp = layer.regexp instanceof RegExp ? layer.regexp : null;
        const match = regexp
            ? (p) => regexp.test(p)
            : (p) => {
                  try {
                      return Boolean(layer.match(p));
                  } catch {
                      return false;
                  }
              };
        routes.push({ match, methods, allowRoot, allowApi });
    }
    return routes;
}

const PRELOAD_SCRIPT = '<script type="module" src="/app/puter/editor-attach.js"></script>';

// Sizzle (bundled in upstream jQuery) enables its querySelectorAll path only
// when the method stringifies as native code. The guest runtime implements DOM
// methods in JS, so Sizzle falls back to its own tokenizer, which rejects the
// case-insensitive attribute flag ("[data-path=... i]") used by Puter's trash
// UI and breaks delete-to-trash. Run before the classic jQuery script: mark
// querySelectorAll as native for that detection, but only after proving the
// runtime actually supports the i-flag selector.
const QSA_DETECT_SCRIPT = '<script>(function(){var q=document.querySelectorAll;' +
    'if(!q||/\\[native code\\]/.test(String(q)))return;' +
    'try{q.call(document,\'[data-path="" i]\')}catch(e){return}' +
    'q.toString=function(){return "function querySelectorAll() { [native code] }"}})();</script>';

// Buffer the GUI HTML response and append the trusted preload as a main-world
// module script. Only text/html is touched; other responses pass through.
function injectPreloadScript(res) {
    if (!res || res.__preloadInjected) return;
    res.__preloadInjected = true;
    let isHtml = false;
    const chunks = [];
    const detectHtml = () => {
        if (isHtml) return true;
        const ct = res.getHeader?.('content-type');
        if (typeof ct === 'string' && ct.includes('text/html')) { isHtml = true; res.removeHeader?.('content-length'); }
        return isHtml;
    };
    const origWriteHead = res.writeHead;
    const origWrite = res.write;
    const origEnd = res.end;
    res.writeHead = function (status, ...args) {
        const headers = (args.length && typeof args[0] === 'object' ? args[0] : args[1]) || {};
        const ct = headers['content-type'] ?? headers['Content-Type'] ?? res.getHeader?.('content-type');
        isHtml = typeof ct === 'string' && ct.includes('text/html');
        if (isHtml) {
            delete headers['content-length'];
            delete headers['Content-Length'];
            res.removeHeader?.('content-length');
        }
        return origWriteHead.call(this, status, ...args);
    };
    res.write = function (chunk, ...args) {
        if (detectHtml() && chunk) { chunks.push(Buffer.from(chunk)); return true; }
        return origWrite.call(this, chunk, ...args);
    };
    res.end = function (chunk, ...args) {
        if (detectHtml()) {
            if (chunk) chunks.push(Buffer.from(chunk));
            let body = Buffer.concat(chunks).toString('utf8');
            body = /<head[^>]*>/i.test(body)
                ? body.replace(/<head[^>]*>/i, (m) => m + QSA_DETECT_SCRIPT)
                : QSA_DETECT_SCRIPT + body;
            body = body.includes('</body>') ? body.replace('</body>', PRELOAD_SCRIPT + '</body>') : body + PRELOAD_SCRIPT;
            return origEnd.call(this, body, ...args);
        }
        return origEnd.call(this, chunk, ...args);
    };
}

export function installTransportAdapter({ packageRoot, domain, origin, fauxqsPort }) {
    const originUrl = new URL(origin);
    const rootHost = domain;
    const apiHost = `api.${domain}`;
    const originHost = originUrl.host;
    const socketsDir = process.env.ACDE_APP_SOCKETS;
    if (!socketsDir) throw new Error('ACDE_APP_SOCKETS must be set (official preload socket directory)');
    const fauxqsSocket = join(socketsDir, `${fauxqsPort}.sock`);
    const bucketPrefix = '/puter-local/';

    // 1. fauxqs reports the public origin instead of the loopback address.
    //    fauxqs only exports an import condition, so resolve its ESM entry
    //    from the package manifest rather than require.resolve.
    const fauxqsDir = [
        join(packageRoot, 'vendor/puter/node_modules/fauxqs'),
        join(packageRoot, 'vendor/puter/src/backend/node_modules/fauxqs'),
    ].find((p) => existsSync(join(p, 'package.json')));
    if (!fauxqsDir) throw new Error('fauxqs package not found in upstream node_modules');
    const fauxqsPkg = JSON.parse(readFileSync(join(fauxqsDir, 'package.json'), 'utf8'));
    const fauxqsRel =
        fauxqsPkg.exports?.['.']?.import?.default ??
        fauxqsPkg.exports?.['.']?.default ??
        fauxqsPkg.main;
    const fauxqsPath = join(fauxqsDir, fauxqsRel);
    Bun.plugin({
        name: 'dopameos-fauxqs-origin',
        setup(build) {
            build.module('fauxqs', async () => {
                const real = await import(fauxqsPath);
                const startFauxqs = async (opts) => {
                    const server = await real.startFauxqs(opts);
                    Object.defineProperty(server, 'address', {
                        value: origin,
                        configurable: true,
                    });
                    return server;
                };
                return { loader: 'object', exports: { ...real, startFauxqs } };
            });
        },
    });

    // 1a. Force path-style S3 addressing. Upstream's local fauxqs config omits
    //     forcePathStyle and relies on the SDK auto-detecting an IP endpoint;
    //     since the endpoint is now the public origin (a hostname), the SDK
    //     would otherwise use virtual-hosted style (puter-local.acde.local) and
    //     fail DNS. Path-style keeps both SDK calls and presigned URLs on the
    //     single origin. This deployment uses only local fauxqs, never real S3.
    const vendorRequire = createRequire(join(packageRoot, 'vendor/puter/package.json'));
    const s3SdkPath = vendorRequire.resolve('@aws-sdk/client-s3');
    Bun.plugin({
        name: 'dopameos-s3-path-style',
        setup(build) {
            build.module('@aws-sdk/client-s3', async () => {
                const real = await import(s3SdkPath);
                const OrigS3Client = real.S3Client;
                class PathStyleS3Client extends OrigS3Client {
                    constructor(config = {}) {
                        super({ ...config, forcePathStyle: true });
                    }
                }
                return { loader: 'object', exports: { ...real, S3Client: PathStyleS3Client } };
            });
        },
    });

    // 1b. dynalite (local DynamoDB) listens on port 0, which the preload turns
    //     into 0.sock and reports as port 0; DDBClient's `port || 4567` fallback
    //     then computes the endpoint http://127.0.0.1:4567. Redirect that
    //     endpoint to the 0.sock the preload actually created.
    const ddbEndpointPort = 4567;
    const ddbSocket = join(socketsDir, '0.sock');

    // 2. Server-side SDK calls to local services ride their unix sockets.
    //    fauxqs reports the public origin (port 80) -> fauxqs socket; dynalite
    //    reports 127.0.0.1:4567 -> 0.sock. Host stays the signed value.
    const origRequest = http.request;
    const toOptions = (u) => ({
        hostname: u.hostname,
        port: u.port || 80,
        path: u.pathname + u.search,
    });
    const socketFor = (hostname, port) => {
        if (hostname === originUrl.hostname && (port === '80' || port === originUrl.port)) {
            // fauxqs only treats a request as path-style when Host is dotless or
            // an IP; a dotted Host triggers virtual-host bucket rewriting. It
            // does not verify SigV4 signatures, so a dotless Host is safe and
            // keeps the bucket in the URL path (forcePathStyle on the SDK).
            return { socket: fauxqsSocket, host: 'localhost' };
        }
        if ((hostname === '127.0.0.1' || hostname === 'localhost') && port === String(ddbEndpointPort)) {
            return { socket: ddbSocket, host: `127.0.0.1:${ddbEndpointPort}` };
        }
        return null;
    };
    http.request = function (options, ...rest) {
        const opts =
            typeof options === 'string' ? toOptions(new URL(options))
            : options instanceof URL ? toOptions(options)
            : options;
        // Smithy's NodeHttpHandler passes `host`; node callers may pass `hostname`.
        const hostname = opts?.hostname ?? opts?.host;
        const target = socketFor(hostname, String(opts?.port ?? 80));
        if (target) {
            const mapped = { ...opts, socketPath: target.socket, agent: false, headers: { ...opts?.headers, host: target.host } };
            delete mapped.host;
            delete mapped.hostname;
            delete mapped.port;
            return origRequest.call(http, mapped, ...rest);
        }
        return origRequest.call(http, options, ...rest);
    };

    // 3+4. Hook server creation: classify requests against the live route
    // table and proxy S3 object traffic, before express or engine.io sees them.
    const origCreateServer = http.createServer;
    http.createServer = function (...args) {
        const server = origCreateServer.apply(http, args);
        const app = args.find((a) => typeof a === 'function');
        // Only adapt the main Puter express app. fauxqs (fastify) and dynalite
        // create their own http servers; wrapping those would make a
        // /puter-local/ request proxy back to itself in an infinite loop.
        const isExpressApp = Array.isArray(app?.router?.stack) || Array.isArray(app?._router?.stack);
        if (!isExpressApp) return server;
        const routes = buildRouteTable(app);
        console.log(`[transport] single-origin adapter: ${routes.length} routes classified (root=${rootHost}, api=${apiHost})`);

        const hostFor = (req) => {
            const path = (req.url ?? '/').split('?')[0];
            const method = (req.method ?? 'GET').toLowerCase();
            let api = false;
            let root = false;
            for (const r of routes) {
                if (!r.methods.includes(method) && !(method === 'head' && r.methods.includes('get'))) continue;
                if (!r.match(path)) continue;
                if (r.allowApi === null && r.allowRoot === null) {
                    root = true; // subdomain '*' or ungated
                } else {
                    if (r.allowApi) api = true;
                    if (r.allowRoot) root = true;
                }
            }
            // The GUI catch-all also matches API paths. An explicit API route
            // must win over that fallback; otherwise /drivers/call becomes 404.
            return api ? apiHost : rootHost;
        };

        const proxyToFauxqs = (req, res) => {
            const headers = { ...req.headers, host: 'localhost' };
            delete headers.expect;
            delete headers.connection;
            const preq = origRequest.call(http, {
                socketPath: fauxqsSocket,
                agent: false,
                method: req.method,
                path: req.url,
                headers,
            }, (pres) => {
                res.writeHead(pres.statusCode ?? 502, pres.headers);
                pres.pipe(res);
            });
            preq.on('error', (err) => {
                console.error('[transport] fauxqs proxy error:', err.message);
                if (!res.headersSent) res.writeHead(502);
                res.end();
            });
            req.pipe(preq);
        };

        const origEmit = server.emit;
        server.emit = function (event, ...evArgs) {
            if (event === 'request' || event === 'upgrade') {
                const req = evArgs[0];
                if (req?.headers) {
                    const path = (req.url ?? '/').split('?')[0];
                    if (event === 'request' && path.startsWith(bucketPrefix)) {
                        proxyToFauxqs(req, evArgs[1]);
                        return true;
                    }
                    req.headers.host = event === 'upgrade' ? rootHost : hostFor(req);
                    delete req.headers['x-forwarded-host'];
                    // The guest engine imports window.preload outside the page's
                    // main world, so the trusted preload (action registration +
                    // editor binding) never runs there. Inject it as a document
                    // module script on the GUI HTML so it runs in the main world
                    // on every runtime; the preload guards against double run.
                    if (event === 'request' && (req.method ?? 'GET').toLowerCase() === 'get' &&
                        req.headers.host === rootHost && (path === '/' || path === '/index.html')) {
                        injectPreloadScript(evArgs[1]);
                    }
                }
            }
            return origEmit.call(this, event, ...evArgs);
        };
        return server;
    };
}
