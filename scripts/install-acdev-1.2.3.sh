#!/usr/bin/env bash
# Pinned CES Linux x86_64 1.2.3-ces.7 distribution; no latest installer.
set -euo pipefail
version=1.2.3-ces.7
dest="${ACDEV_INSTALL:-$HOME/.acdev-1.2.3}"
base="https://dl.0x00.community/ces/acdev/ces-7"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
cd "$stage"
curl --fail --location --retry 3 "$base/SHA256SUMS" -o SHA256SUMS
for name in "acdev-$version.tar.gz" "acde-api-$version.tar.gz" acdevrt-x86_64-unknown-linux-gnu.tar.zst; do
  curl --fail --location --retry 3 "$base/$name" -o "$name"
  awk -v name="$name" '$2 == name {print}' SHA256SUMS > selected.sha256
  test -s selected.sha256
  sha256sum -c selected.sha256
done
mkdir -p "$dest"
tar -xzf "acdev-$version.tar.gz" --strip-components=1 -C "$dest"
mkdir -p "$dest/lib/acde-api" "$dest/libexec"
tar -xzf "acde-api-$version.tar.gz" --strip-components=1 -C "$dest/lib/acde-api"
tar --zstd -xf acdevrt-x86_64-unknown-linux-gnu.tar.zst -C "$dest/libexec"
chmod +x "$dest/bin/acdev" "$dest/libexec/acdev"
"$dest/bin/acdev" --version
printf 'Add to PATH: %s/bin\n' "$dest"
