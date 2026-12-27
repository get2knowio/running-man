#!/bin/bash
# Puts the evaluation bundle into a disk image and a zip, both named UNSIGNED
# (specs/007-worker-menu-bar-app/contracts/packaging.md §3 step 4; gate items E-13, E-15).
#
#   make-dmg.sh [--out <directory>]      (default: dist/ beside this script; run bundle.sh first)
#
# Writes <out>/Running-Man-Evaluation-UNSIGNED.dmg (the bundle and a link to /Applications),
# <out>/Running-Man-Evaluation-UNSIGNED.zip (the bundle alone) and <out>/SHA256SUMS.
# Changes nothing outside <out> and a temporary directory it removes.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
out="$here/dist"
while [ $# -gt 0 ]; do
  case "$1" in
    --out) out="$2"; shift ;;
    *) echo "make-dmg.sh: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done

if [ "$(uname -s)" != "Darwin" ]; then
  echo "make-dmg.sh: a disk image is made on a Mac." >&2
  exit 2
fi
app="$out/Running Man Evaluation.app"
if [ ! -d "$app" ]; then
  echo "make-dmg.sh: $app is missing. Run bundle.sh first." >&2
  exit 1
fi

name="Running-Man-Evaluation-UNSIGNED"
staging="$(mktemp -d)"
trap 'rm -r "$staging"' EXIT

# `ditto` keeps the signature, the executable bits and the bundle's structure.
ditto "$app" "$staging/Running Man Evaluation.app"
ln -s /Applications "$staging/Applications"
printf 'UNSIGNED evaluation build. Ad-hoc signature, not notarized. Not a release.\n' > "$staging/UNSIGNED.txt"

hdiutil create -volname "Running Man Evaluation UNSIGNED" -srcfolder "$staging" -ov -format UDZO "$out/$name.dmg"
ditto -c -k --keepParent "$app" "$out/$name.zip"
(cd "$out" && shasum -a 256 "$name.dmg" "$name.zip" > SHA256SUMS)

echo "--- what was made"
ls -l "$out/$name.dmg" "$out/$name.zip"
cat "$out/SHA256SUMS"
echo "UNSIGNED: ad-hoc signature, not notarized."
