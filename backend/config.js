// Runtime config for the self-hosted Puter instance. Lives in the app data
// directory (never in git). Secrets are generated on first start and kept;
// everything else is recomputed so package layout changes are picked up.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const isPlainObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const deepMerge = (base, override) => {
    const out = { ...base };
    for (const [k, v] of Object.entries(override)) {
        out[k] = isPlainObject(v) && isPlainObject(out[k]) ? deepMerge(out[k], v) : v;
    }
    return out;
};

export function ensureConfig({ dataDir, packageRoot, port, domain, origin, editorDir }) {
    mkdirSync(dataDir, { recursive: true });
    const configPath = join(dataDir, 'config.json');
    let secrets = {};
    if (existsSync(configPath)) {
        try {
            const prev = JSON.parse(readFileSync(configPath, 'utf8'));
            if (prev.jwt_secret_v2 && prev.url_signature_secret) {
                secrets = {
                    jwt_secret_v2: prev.jwt_secret_v2,
                    url_signature_secret: prev.url_signature_secret,
                };
            }
        } catch { /* regenerate below */ }
    }
    if (!secrets.jwt_secret_v2) {
        secrets = {
            jwt_secret_v2: randomBytes(48).toString('hex'),
            url_signature_secret: randomBytes(48).toString('hex'),
        };
    }

    const builtin_apps = {
        'dev-center': join(packageRoot, 'vendor/puter/src/dev-center'),
    };
    if (editorDir && existsSync(editorDir)) {
        builtin_apps.editor = editorDir;
    }

    // Running from source, Puter's config.ts computes PACKAGE_ROOT one level
    // too high (src/backend is 2 deep, not 3), so it cannot find the bundled
    // config.default.json. Merge those defaults here so the generated override
    // is complete regardless of how Puter resolves its own defaults path.
    const upstreamDefaultsPath = join(packageRoot, 'vendor/puter/config.default.json');
    const upstreamDefaults = existsSync(upstreamDefaultsPath)
        ? JSON.parse(readFileSync(upstreamDefaultsPath, 'utf8'))
        : {};

    const overrides = {
        config_name: 'dopameos-selfhosted',
        env: 'production',
        no_browser_launch: true,
        no_devwatch: true,
        port,
        protocol: 'http',
        domain,
        origin,
        pub_port: 80,
        api_base_url: origin,
        // The acde runtime reaches the backend over localhost and forwards
        // Origin: http://localhost for page requests, while the real GUI page
        // origin is `origin`. The backend is private to the runtime (unix
        // socket, no TCP), so allowing the runtime's loopback origin is safe
        // and is the upstream-sanctioned escape hatch (guiOriginGate).
        allow_gui_origins: ['http://localhost', `http://localhost:${port}`, `http://127.0.0.1:${port}`],
        cookie_name: 'puter_auth_token',
        allow_all_host_values: true,
        allow_no_host_header: true,
        ...secrets,
        captcha: { enabled: false },
        disable_user_signup: false,
        strict_email_verification_required: false,
        // Self-hosted sharing without phone/card verification; FS ACLs stay on.
        verifiedFactorGate: { enabled: false },
        unlimitedMetering: true,
        enable_public_folders: true,
        is_storage_limited: false,
        gui_profile: 'bundle',
        gui_assets_root: join(packageRoot, 'vendor/puter/src/gui'),
        puterjs_root: join(packageRoot, 'vendor/puter/src/puter-js/dist'),
        // Serve the SDK from this instance, never the public CDN.
        gui_puterjs_bundle: '/sdk/puter.js',
        builtin_apps,
        extensions: [join(packageRoot, 'backend/extensions')],
        import_ts_extensions: true,
        database: {
            engine: 'sqlite',
            path: join(dataDir, 'puter-database.sqlite'),
        },
        dynamo: {
            path: join(dataDir, 'puter-ddb'),
        },
        s3: {
            localConfig: {
                host: '127.0.0.1',
                port: 4566,
                dataDir: join(dataDir, 'fauxqs-data'),
                s3StorageDir: join(dataDir, 'fauxqs-s3-data'),
            },
        },
        events: { enabled: false },
    };
    const config = deepMerge(upstreamDefaults, overrides);
    writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
    return configPath;
}