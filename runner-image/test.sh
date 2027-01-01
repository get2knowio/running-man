#!/bin/sh
# Checks a built runner image by running it the way a hardened runner is run: as the image's own
# user, with no capabilities, no new privileges and no network. Nothing here needs a registry.
#
#   runner-image/test.sh <image> [linux/amd64|linux/arm64]
#
# With a platform, the image is run for that platform and its runner program must be built for it.
set -eu

image=${1:?usage: runner-image/test.sh <image> [linux/amd64|linux/arm64]}
platform=${2:-}

# ELF e_machine, bytes 18-19, as `od` prints them: what worker/docker.ts reads too.
case $platform in
  "") elf="" ;;
  linux/amd64) elf="3e 00" ;;
  linux/arm64) elf="b7 00" ;;
  *) echo "unknown platform: $platform" >&2; exit 2 ;;
esac

failed=0
# check <what> <script> [$0 of the script]: the script runs in a fresh container and must end with status 0.
check() {
  what=$1
  script=$2
  arg=${3:-}
  if out=$(docker run --rm ${platform:+--platform "$platform"} --network none \
      --cap-drop ALL --security-opt no-new-privileges --pids-limit 4096 \
      --entrypoint /bin/sh "$image" -c "$script" "$arg" 2>&1); then
    echo "ok    $what: $(printf '%s' "$out" | tail -n 1)"
  else
    echo "FAIL  $what"
    printf '%s\n' "$out" | sed 's/^/      /'
    failed=1
  fi
}

check "runs as runner, uid 1001" \
  '[ "$(id -un)" = runner ] && [ "$(id -u)" = 1001 ] && id'
check "works in /home/runner, which that user owns" \
  '[ "$(pwd)" = /home/runner ] && [ -O /home/runner ] && pwd'
# What the worker does before the runner starts (worker/docker.ts, RUNNER_LAUNCH_SCRIPT).
check "the home can be closed to group and others" \
  'chmod go-w /home/runner && case $(ls -ld /home/runner/.) in ?????w*|????????w*) exit 1;; esac; ls -ld /home/runner/. | cut -c1-10'
check "the runner start script is there" \
  '[ -x /home/runner/run.sh ] && echo /home/runner/run.sh'
# $0 is the header wanted for the platform asked for, or empty.
check "the runner program is built for the machine it runs on" \
  'p=/home/runner/bin/Runner.Listener; [ -f "$p" ] || exit 1
   e=$(od -An -tx1 -j18 -N2 "$p" | tr -s " " | sed "s/^ //"); m=$(uname -m); echo "uname=$m elf=$e"
   case "$m:$e" in x86_64:"3e 00"|aarch64:"b7 00") ;; *) exit 1;; esac
   [ -z "$0" ] || [ "$e" = "$0" ]' "$elf"
check "python3 -m venv makes an environment with pip" \
  'python3 -m venv /tmp/v && /tmp/v/bin/pip --version'
check "zstd" \
  'zstd --version'
# No network here, so the program is compiled and linked against the C library, and run.
check "cc compiles, links and runs a C program; make is there" \
  'cd /tmp && printf "#include <stdio.h>\nint main(void){puts(\"built\");return 0;}\n" > t.c && cc -o t t.c && ./t && make --version >/dev/null && c++ --version >/dev/null'
check "tar reads an xz archive" \
  'cd /tmp && echo x > f && tar -cJf a.tar.xz f && rm f && tar -xJf a.tar.xz && cat f >/dev/null && xz --version | head -n 1'
check "zip packs an archive that unzip reads back" \
  'mkdir -p /tmp/z/in /tmp/z/out && echo packed > /tmp/z/in/f && cd /tmp/z/in && zip -q ../a.zip f && cd ../out && unzip -q ../a.zip && [ "$(cat f)" = packed ] && zip -v | head -n 2 | tail -n 1'
# No network here: that the program is there and starts is what can be checked.
check "wget" \
  'wget --version | head -n 1'
check "rsync copies a directory" \
  'mkdir -p /tmp/r/from/sub && echo copied > /tmp/r/from/sub/f && rsync -a /tmp/r/from/ /tmp/r/to/ && [ "$(cat /tmp/r/to/sub/f)" = copied ] && rsync --version | head -n 1'
check "file names what a file is" \
  'file -b /home/runner/bin/Runner.Listener | grep -q "^ELF " && file -b /home/runner/run.sh | grep -qi "shell script" && file --version | head -n 1'
# What the build wrote down is what is installed: the list is of this image, and nothing was added after it.
check "the package list is in the image, and says what is installed" \
  'l=/usr/share/running-man/packages.tsv; [ -s "$l" ] && dpkg-query -W -f="\${Package}\t\${Version}\t\${Architecture}\n" | cmp -s - "$l" && for p in python3-venv zstd build-essential xz-utils zip wget rsync file; do grep -q "^$p	" "$l" || exit 1; done; echo "$(wc -l < "$l") packages"'
check "git, curl, jq and unzip are still there" \
  'git --version >/dev/null && curl --version >/dev/null && jq --version >/dev/null && unzip -v >/dev/null && echo yes'

exit $failed
