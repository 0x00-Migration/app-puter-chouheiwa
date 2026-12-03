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

Install Bun 1.4.5, Node.js 22 or newer, npm, curl, tar and zstd. Then:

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
   `apps.open('puter', null, {newWindow: true})`. Check different window IDs,
   one backend process, and real `item.*`/`cache.updated` events and rendered
   updates in the other window. Stop the whole session and restart to verify
   the account and edited file bytes remain.

The standalone development service is controlled by `bun run start`,
`bun run health` and `bun run stop`; its isolated data is `.dev-data`.
`bun run test` checks the service API and share ACLs, but does not establish UI
acceptance. `bun run probe` checks SQLite migrations/transactions and bcrypt.
Do not commit data, uploads, secrets, node_modules or generated packages.
