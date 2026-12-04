# Puter on acdev 1.2.3

This package runs the self-hosted Puter desktop and a local UTF-8 editor on Bun,
inside acdev 1.2.3. The account, file UI, editor and shared-backend native-window
flows below were exercised in the real Linux 1.2.3 host desktop runtime.

Upstream: [HeyPuter/puter](https://github.com/HeyPuter/puter), pinned at
`eef4b26cb72efaca35d84db32ed43009c715c708`.
The complete source snapshot in `vendor/puter` retains AGPL-3.0 and its trademark
notice. The new editor is MIT; the official acdev preload is AGPL-3.0-only.
See the respective LICENSE files. Upstream business JavaScript is unmodified.

## Install and build (Linux x86_64)

Install Bun 1.4.5, Node.js 24.21.0, npm, curl, tar and zstd. Then:

```sh
bash scripts/install-acdev-1.2.3.sh
export PATH="$HOME/.acdev-1.2.3/bin:$PATH"
bun install --frozen-lockfile
bun run install:upstream
bun run check
bun run build
acdev check .acde --platform linux
acdev dev .acde
```

The installer downloads the official versioned CLI, SDK and runtime archives,
verifies each against official SHA256SUMS, and preserves 1.2.3's
`libexec/acdev` layout. It does not run the current rolling installer.
`bun run build` runs the official `acdev build` with explicit `backend.files`,
then adds the manifest-only preload, editor assets and shared app backend lifetime.
Run the wrapper for the complete package, since bare `acdev build` regenerates
the base manifest. CI uses the same commands and archives `.acde`.

## Migration

- `compat/better-sqlite3` implements the required API using `bun:sqlite`;
  `compat/bcrypt` uses pinned bcryptjs. Run `bun run wire` after installing
  upstream dependencies. Neither package ships a native .node addon; sharp
  remains the upstream N-API implementation.
- `backend/host-adapter.js` routes the upstream GUI, API and signed uploads
  through one origin without changing upstream business code.
- Express/Socket.IO, local fauxqs S3 and dynalite use the official private Unix
  socket transport. There is no application TCP listener. The manifest shares
  one backend between all Puter windows.
- SQLite metadata, file bytes and generated secrets live in `ACDE_APP_DATA`;
  they are not package assets. Runtime stop/start preserves this directory.
- `integration/editor` is served locally. The trusted parent binds the resolved
  launch UID from UIWindow and the process registry, never from a child-supplied
  file path. All reads/writes use the authenticated parent SDK and backend ACLs.
  Save checks the current bytes before writing and reads back afterward; this is
  conflict detection, not an atomic compare-and-swap or collaborative editor.
- Text is limited to 2 MiB valid UTF-8. Existing BOM and line endings are retained.
  Failed saves retain the text and require an explicit reread before another save.

## Actions (总管)

The app declares three acdev actions (`acde.apps[].actions` in
`acde.config.jsonc`). Handlers live in `integration/actions/puter-actions.js`,
are registered by the trusted GUI preload (`backend/editor-attach.js`) through
the official `acde:actions` `handle`, and reuse the signed-in GUI's
authenticated Puter SDK, so the existing session, FS ACLs and path
authorization apply to every call. They ship in the package through
`backend.files` and the `/builtin/actions/` asset mapping. Calls return
`{ok:true,output}` or `{error:{code,message}}`; local `acdev action` results
carry `approved:false` because a host session has no system agent.

| Action | Purpose | Parameters | Risk |
| --- | --- | --- | --- |
| `get_current_user` | Return the signed-in Puter username, home and Desktop paths so agents can build correct paths (the Puter FS is separate from the OS FS) | none | readOnly |
| `create_folder` | Create a folder in an existing parent directory; refuses duplicates, returns the real entry | `parent` (absolute dir path), `name` (1–255 chars, no `/` `\` NUL) | risky |
| `write_text_file` | Save UTF-8 text (≤2 MiB, no NUL, BOM/CRLF preserved); refuses existing files unless `overwrite:true`; reads bytes back to verify | `path` (absolute file path), `content` (string), `overwrite` (boolean, default false) | destructive |
| `share_file` | Share a file with another existing user; `read` is read-only | `path` (absolute file path), `username`, `mode` (`read` default, or `write`) | risky |

Error codes: `invalid_input`, `unauthenticated`, `not_found`,
`already_exists`, `permission_denied`, `operation_failed`, `cancelled`.

Reproducible local verification (after `bun run build`, with a signed-in
synthetic account created in the UI of `acdev dev .acde`):

```sh
acdev action puter get_current_user '{}'
acdev action puter create_folder '{"parent":"/<user>/Desktop","name":"action-demo"}'
acdev action puter write_text_file '{"path":"/<user>/Desktop/action-demo/notes.txt","content":"你好，Puter\r\n"}'
acdev action puter write_text_file '{"path":"/<user>/Desktop/action-demo/notes.txt","content":"again"}'   # already_exists
acdev action puter write_text_file '{"path":"/<user>/Desktop/action-demo/notes.txt","content":"再次保存\r\n","overwrite":true}'
acdev action puter share_file '{"path":"/<user>/Desktop/action-demo/notes.txt","username":"<other-user>","mode":"read"}'
```

Verify results through the Files UI or the native SDK (`readdir`/`stat`/
`read`), and confirm the recipient can read but not write the shared file.

### Action ↔ core-task acceptance table

Under the official evaluation stance, third-party app pages may expose an empty
`look` semantic tree (a platform limitation); the declared **Actions are the
agent-operation acceptance path** (the 总管 selects and calls them as Tools).
Each action below maps to a core task, with test data, expected output and the
permission/approval boundary. `<user>` is the signed-in account, `<other>` a
second real account; paths are canonical absolute Puter paths.

| Action / core task | Test data | Expected output | Permission / approval boundary |
| --- | --- | --- | --- |
| `get_current_user` — path discovery for all file tasks | `{}` while signed in; then signed out | `{ok:true,output:{username,home:"/<user>",desktop:"/<user>/Desktop"}}` matching the real session; signed out → `unauthenticated` | `readOnly`; reads only the caller's own session identity, changes nothing |
| `create_folder` — core 2 (desktop folder) | `parent:/<user>/Desktop`, `name:action-demo`; then repeat the same call | first call `{ok:true,output.entry}` with real `uid/name/path/is_dir:true`; repeat `{error:{code:"already_exists"}}`; missing parent → `not_found` (message points to `get_current_user`); relative/traversal parent → `invalid_input` | reuse the signed-in session's FS ACLs; `risky` → in a guest the system agent reviews `app.operate` (auto-allow by rule or human confirm); no write outside the caller's authorized paths |
| `write_text_file` — core 2/3 (file bytes + editor save) | `path:/<user>/Desktop/action-demo/notes.txt`, `content:"你好，Puter\r\n"` (BOM/CRLF); repeat without `overwrite`; repeat with `overwrite:true` | first `{ok:true,output:{entry,overwritten:false,read_back_verified:true}}` and stored bytes equal the input (BOM/CRLF preserved, size matches); repeat without overwrite → `already_exists` (bytes unchanged); with overwrite → `overwritten:true,read_back_verified:true`; NUL/unpaired-surrogate/>2 MiB → `invalid_input` | `destructive` → guest system confirm (allow produces the write, deny leaves bytes unchanged); writes refuse existing files unless explicit `overwrite:true`; cross-user/readonly target → `permission_denied` |
| `share_file` — sharing capability | `path:/<user>/Desktop/action-demo/notes.txt`, `username:<other>`, `mode:read` | `{ok:true,output.share:{uid,mode:"read",recipient:<other>}}`; `<other>` can `read` the file; `<other>` write/delete → backend 403 → `permission_denied`; the built-in editor opened by `<other>` on the shared file refuses save while original bytes stay unchanged; self-share → `invalid_input`; directory → `invalid_input` | `risky` → guest `app.operate` review; grants only the requested mode (`read` is read-only); the recipient's own session ACLs enforce read-only, never the caller's arguments |

Negative/ACL coverage common to the three file actions: `invalid_input` (bad args/path/name),
`not_found` (missing target), `already_exists` (duplicate), `permission_denied`
(cross-user or read-only write/delete), `unauthenticated` (no/expired session).
In a guest an accepted call returns `untrusted:true`; on a host session
`approved:false`. Risky/destructive calls that the system policy leaves to a
person produce a real system confirm page; allow/deny there is part of the
acceptance and must be exercised with the confirm page's own semantic refs.

## Real UI acceptance

Use `acdev inspect`, current element refs with `acdev act`, and `acdev shot`.
Do not substitute SDK calls for the following UI operations.

1. In a fresh isolated runtime data directory, create an account and complete
   the six-digit email confirmation. The self-hosted configuration has no SMTP;
   for a synthetic test account, retrieve its generated code from the isolated
   SQLite database and enter it in the actual confirmation dialog.
2. Under Files → Desktop, use New folder and Upload, then Rename and Delete
   in the context menu. Upload a Chinese UTF-8 file with BOM/CRLF and an empty
   text file.
3. Right-click the file → Open With → Puter 文本编辑器. Edit, save, close and reopen.
   Verify the actual stored bytes. Also test denied writes and external-change
   conflicts: the editor must retain unsaved text. Use Share… to grant another
   account read-only access, log into that account and open from Shared; saving
   must fail while the original bytes remain unchanged. Runtime 1.2.3 does not expose
   iframe controls through its parent semantic tree; focus the iframe ref and
   use Tab and keyboard input, never screen coordinates.
4. In a real host desktop session open two native Puter windows using
   `apps.open('puter', null, {newWindow: true})` (the manifest declares
   `open: ["puter"]` for this). Check different window IDs,
   one backend process, and real `item.*`/`cache.updated` events and rendered
   updates in the other window. Stop the whole session and restart to verify
   the account and edited file bytes remain.

The standalone development service is controlled by `bun run start`,
`bun run health` and `bun run stop`; its isolated data is `.dev-data`.
`bun run test` checks the service API and share ACLs, but does not establish UI
acceptance. `bun run probe` checks SQLite migrations/transactions and bcrypt.
Do not commit data, uploads, secrets, node_modules or generated packages.
