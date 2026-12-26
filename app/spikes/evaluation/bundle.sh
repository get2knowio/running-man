#!/bin/bash
# Assembles the evaluation gate's UNSIGNED app bundle from two built executables
# (specs/007-worker-menu-bar-app/contracts/packaging.md §2, gate items E-13 to E-15).
#
#   bundle.sh [--runtime] [--out <directory>] [--bin <directory>]
#
#   --runtime   make the ad-hoc signature with the hardened runtime (`--options runtime`),
#               which is what a notarized build must have; the default is without
#   --out       where to put it            (default: dist/ beside this script)
#   --bin       where the executables are  (default: target/release/ beside this script)
#
# Writes <out>/Running Man Evaluation.app. The signature is ad hoc: it names no developer,
# and the bundle is not notarized. It is for the Mac it was built on, or for a tester who
# fetched it from this repository's own CI. This script changes nothing outside <out>.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
out="$here/dist"
bin="$here/target/release"
runtime=0
while [ $# -gt 0 ]; do
  case "$1" in
    --runtime) runtime=1 ;;
    --out) out="$2"; shift ;;
    --bin) bin="$2"; shift ;;
    *) echo "bundle.sh: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done

if [ "$(uname -s)" != "Darwin" ]; then
  echo "bundle.sh: an app bundle is assembled and signed on a Mac." >&2
  exit 2
fi
for name in eval-app eval-engine; do
  if [ ! -x "$bin/$name" ]; then
    echo "bundle.sh: $bin/$name is missing. Build first: cargo build --release --locked" >&2
    exit 1
  fi
done

app="$out/Running Man Evaluation.app"
if [ -e "$app" ]; then
  # Only ever a bundle this script made before, in its own output directory.
  rm -r "$app"
fi
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$bin/eval-app" "$app/Contents/MacOS/Running Man Evaluation"
cp "$bin/eval-engine" "$app/Contents/MacOS/eval-engine"
cp "$here/Info.plist" "$app/Contents/Info.plist"
printf 'UNSIGNED evaluation build. Ad-hoc signature, not notarized. Not a release.\n' > "$app/Contents/Resources/UNSIGNED.txt"

plutil -lint "$app/Contents/Info.plist"

# Inside-out, as the real pipeline will: the nested executable first, then the bundle.
if [ "$runtime" = 1 ]; then
  codesign --force --options runtime --sign - "$app/Contents/MacOS/eval-engine"
  codesign --force --options runtime --sign - "$app"
else
  codesign --force --sign - "$app/Contents/MacOS/eval-engine"
  codesign --force --sign - "$app"
fi

echo "--- what was made (record these lines for E-14)"
echo "bundle: $app"
echo "hardened runtime asked for: $([ "$runtime" = 1 ] && echo yes || echo no)"
codesign --verify --deep --strict --verbose=2 "$app"
codesign -d --verbose=4 "$app" 2>&1 | grep -E '^(Identifier|Format|CodeDirectory|Signature|TeamIdentifier|Runtime Version)' || true
for executable in "$app/Contents/MacOS/"*; do
  echo "architectures of $(basename "$executable"): $(lipo -archs "$executable")"
done
echo "UNSIGNED: ad-hoc signature, not notarized."
