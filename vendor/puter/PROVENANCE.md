# vendor/puter provenance

- Upstream: https://github.com/HeyPuter/puter
- Pinned commit: `eef4b26cb72efaca35d84db32ed43009c715c708`
  (main HEAD at fetch time, 2026-12-03T07:48:26Z,
  "fix(hosting): normalize full hosts in create() object form (#4854)")
- Fetch method: `git fetch --depth 1 origin eef4b26cb72efaca35d84db32ed43009c715c708`
  into a scratch clone, verified with `git rev-parse HEAD`, then copied here
  with `rsync -a --exclude='.git'`. No `.git` directory is included.
- License: AGPL-3.0 (see `LICENSE.txt` in this directory). Trademark notes in
  `TRADEMARK.md`.
- Policy: upstream business source under this directory stays unmodified.
  All DopameOS adaptation (config, compat shims, subdomain middleware,
  startup and packaging) lives outside `vendor/` in the migration layer.
  If a file here must ever change, record the exact diff in this file.

## Local modifications

(none)