#!/usr/bin/env bash
# Installs the Bun of upstream's CI (test.yml `bun-version`) on a Linux x64
# runner, verified against its published digest. In place of the action
# oven-sh/setup-bun: this fork's Actions allow no action from elsewhere.
set -euo pipefail
version=1.4.4
sha256=bf8ccbfb2b0b80159e0f9a6d15c55317add8077534dbc6130a3edb52fccb395c
dir=${1:?usage: lazurio/ci-bun.sh <directory>}
mkdir -p "$dir"
curl -fsSL --retry 3 -o "$dir/bun.zip" \
  "https://github.com/oven-sh/bun/releases/download/bun-v$version/bun-linux-x64.zip"
echo "$sha256  $dir/bun.zip" | sha256sum --check --quiet
unzip -q -j -o "$dir/bun.zip" bun-linux-x64/bun -d "$dir"
rm "$dir/bun.zip"
"$dir/bun" --version
[ -z "${GITHUB_PATH:-}" ] || echo "$dir" >> "$GITHUB_PATH"
