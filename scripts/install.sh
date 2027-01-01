#!/bin/sh
# Running Man — host setup, first part (specs/009-host-setup, contract "release-assets", steps S1 to S5).
#
# What this script does, all of it as the user who runs it, with no administrator rights:
#   1. looks at this machine (operating system, processor, service manager) and picks the worker built for it;
#   2. looks for the container engine;
#   3. downloads that worker and SHA256SUMS from this version's GitHub release into a private temporary directory;
#   4. checks SHA256SUMS against the value the dashboard's command stated (RUNNING_MAN_SUMS), and the worker against SHA256SUMS;
#   5. runs the verified worker once to see that it runs here and is this version;
# and then hands over to `running-man-worker setup`, which explains what it needs administrator rights for and asks once.
#
# It writes nothing outside its temporary directory, never contacts the Running Man server, and never puts the
# pairing token in an argument or prints it: the token goes to the worker on standard input.
#
# POSIX sh. The whole body is one function called on the last line: a file cut off in transit does nothing.

VERSION="0.14.2"
RELEASES="https://github.com/get2knowio/running-man/releases/download"

main() {
  set -eu
  umask 077
  set -f

  code="${RUNNING_MAN_PAIR:-}"
  unset RUNNING_MAN_PAIR
  args="${RUNNING_MAN_SETUP_ARGS:-}"
  base="${RUNNING_MAN_RELEASE_BASE:-$RELEASES}"
  root="${RUNNING_MAN_ROOT:-}" # only the script's own tests set this: where /proc and /run begin
  json=0
  case " $args " in *" --json "*) json=1 ;; esac
  d=""
  trap 'if [ -n "$d" ]; then rm -rf "$d"; fi' EXIT
  # Not every shell runs the line above when a signal ends it: interrupted, the script ends itself, and so cleans up.
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM

  # S1: what this machine is, as its own programs say.
  os=$(uname -s)
  arch=$(uname -m)
  asset=""
  case "$os" in
    Linux)
      case "$arch" in
        x86_64 | amd64)
          flags=" $(sed -n 's/^flags[[:space:]]*:[[:space:]]*//p' "$root/proc/cpuinfo" 2>/dev/null | head -n 1) "
          model=$(sed -n 's/^model name[[:space:]]*:[[:space:]]*//p' "$root/proc/cpuinfo" 2>/dev/null | head -n 1)
          lacks=""
          for flag in sse4_2 popcnt; do
            case "$flags" in *" $flag "*) ;; *) lacks="${lacks:+$lacks, }$flag" ;; esac
          done
          if [ -n "$lacks" ]; then refuse 1 platform Platform cpu_too_old "This processor (${model:-$arch}) lacks $lacks. The worker needs them."; fi
          case "$flags" in
            *" avx2 "*) asset="running-man-worker-linux-x64" why="Linux on x64, the processor has AVX2" ;;
            *) asset="running-man-worker-linux-x64-baseline" why="Linux on x64, the processor has no AVX2" ;;
          esac
          ;;
        aarch64 | arm64) asset="running-man-worker-linux-arm64" why="Linux on ARM64" ;;
        *) refuse 1 platform Platform unsupported_arch "This machine reports $arch. A runner host is x64 or ARM64." ;;
      esac
      if [ ! -d "$root/run/systemd/system" ]; then
        refuse 1 platform Platform no_service_manager "No systemd was found (/run/systemd/system). The worker can be run by hand: docs/linux-worker.md has the way by hand."
      fi
      ;;
    Darwin)
      if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = "1" ]; then
        refuse 1 platform Platform translated "This terminal runs under translation (sysctl.proc_translated is 1). Open a native one."
      fi
      if [ "$arch" != "arm64" ] || [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" != "1" ]; then
        refuse 1 platform Platform not_apple_silicon "This Mac is not Apple Silicon (uname -m says $arch). A Mac host needs it."
      fi
      asset="running-man-worker" why="macOS on Apple Silicon"
      ;;
    *) refuse 1 platform Platform unsupported_os "This is $os. A runner host is Linux or macOS." ;;
  esac
  step 1 platform Platform done "$why: this machine takes $asset"

  # S2: the container engine. Being refused for lack of permission is not a refusal here:
  # the engine is asked again later, as the account the worker will run as.
  if ! command -v docker >/dev/null 2>&1; then
    refuse 2 engine Engine engine_missing 'No container engine was found (`docker` is not on the PATH). Install Docker Engine first; Running Man does not install it.'
  fi
  if said=$(docker info --format '{{.ServerVersion}}' 2>&1); then
    step 2 engine Engine done "the container engine answers"
  else
    case "$said" in
      *"permission denied"*) step 2 engine Engine done "the container engine is here; this user may not use it, so it is checked as the service account" ;;
      *) refuse 2 engine Engine engine_not_answering "\`docker info\` did not answer: $(printf '%s' "$said" | tail -n 1)." ;;
    esac
  fi

  # S3: the worker and the checksums, from this version's release, into a directory only this user can read.
  case "$base" in
    https://* | http://127.0.0.1[:/]* | http://localhost[:/]* | "http://[::1]"[:/]*) ;;
    *) refuse 3 fetch Fetch download_failed "Could not download $asset: RUNNING_MAN_RELEASE_BASE must be https://, or http:// on this machine itself." ;;
  esac
  if command -v sha256sum >/dev/null 2>&1; then sum="sha256sum"; elif command -v shasum >/dev/null 2>&1; then sum="shasum -a 256"; else
    fail 4 verify Checksum "neither sha256sum nor shasum was found, so nothing can be verified"
  fi
  d=$(mktemp -d "${TMPDIR:-/tmp}/running-man.XXXXXX")
  chmod 700 "$d"
  worker="$d/running-man-worker"
  fetch SHA256SUMS "$d/SHA256SUMS" release_not_found "There is no release v$VERSION of Running Man. The one-line setup needs a published release."
  fetch "$asset" "$worker" asset_missing "Release v$VERSION has no worker for this machine ($asset)."
  step 3 fetch Fetch done "$asset and SHA256SUMS of v$VERSION from $base"

  # S4: the checksum file against what the dashboard's command stated, then the worker against the checksum file.
  if [ -n "${RUNNING_MAN_SUMS:-}" ]; then
    if [ "$(hash_of "$d/SHA256SUMS")" != "$RUNNING_MAN_SUMS" ]; then
      refuse 4 verify Checksum server_checksum_mismatch "SHA256SUMS of v$VERSION is not the one this server was built with. Nothing was run. The download was deleted."
    fi
  fi
  listed=$(awk -v name="$asset" '$2 == name || $2 == "*" name { print $1; exit }' "$d/SHA256SUMS")
  if [ -z "$listed" ]; then refuse 4 verify Checksum checksum_missing "SHA256SUMS of v$VERSION does not list $asset."; fi
  if [ "$(hash_of "$worker")" != "$listed" ]; then
    refuse 4 verify Checksum checksum_mismatch "$asset does not match SHA256SUMS of v$VERSION. Nothing was run. The download was deleted."
  fi
  if [ -n "${RUNNING_MAN_SUMS:-}" ]; then
    step 4 verify Checksum done "$asset matches SHA256SUMS of v$VERSION, and SHA256SUMS is the one this server was built with"
  else
    step 4 verify Checksum warning "$asset matches SHA256SUMS of v$VERSION. No checksum was given with the command, so it was checked against the release only"
  fi

  # S5: the verified worker, run once.
  chmod 755 "$worker"
  if ! is=$("$worker" --version 2>&1); then
    refuse 5 runnable "Runs here" not_runnable "The verified worker does not run on this machine: $(printf '%s' "$is" | tail -n 1)."
  fi
  if [ "$is" != "$VERSION" ]; then
    refuse 5 runnable "Runs here" wrong_version "The worker says it is $(printf '%s' "$is" | head -n 1), not $VERSION."
  fi
  step 5 runnable "Runs here" done "it runs here and is $VERSION"

  # Hand over. The worker removes the temporary directory at its end. The token is its standard input, nothing else.
  trap - EXIT HUP INT TERM
  if [ -n "${RUNNING_MAN_CA_CERT:-}" ]; then set -- --ca-cert "$RUNNING_MAN_CA_CERT"; else set --; fi
  if [ -n "$code" ]; then
    # shellcheck disable=SC2086 # the options are words, split on purpose
    exec "$worker" setup --staged "$d" --code-stdin "$@" $args <<TOKEN
$code
TOKEN
  fi
  # shellcheck disable=SC2086
  exec "$worker" setup --staged "$d" "$@" $args
}

hash_of() { $sum "$1" | awk '{ print $1 }'; }

# fetch <file> <to> <code when the release has no such file> <its sentence>
fetch() {
  url="$base/v$VERSION/$1"
  if command -v curl >/dev/null 2>&1; then
    # A release at an https address is never fetched over anything else, wherever it redirects to.
    case "$base" in https://*) proto="=https" ;; *) proto="=http,https" ;; esac
    status=$(curl -sSL --proto "$proto" --proto-redir "$proto" --connect-timeout 30 -o "$2" -w '%{http_code}' "$url" 2>"$d/error") && got=0 || got=$?
    case "$got:$status" in
      0:200) return 0 ;;
      0:404) refuse 3 fetch Fetch "$3" "$4" ;;
      6:* | 7:* | 28:* | 35:*) refuse 3 fetch Fetch no_route_to_release "This machine cannot reach GitHub's release downloads. docs/linux-worker.md has the way by hand." ;;
      0:*) refuse 3 fetch Fetch download_failed "Could not download $1: the server answered $status." ;;
      *) refuse 3 fetch Fetch download_failed "Could not download $1: $(tail -n 1 "$d/error")." ;;
    esac
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$2" "$url" 2>"$d/error" && got=0 || got=$?
    case "$got" in
      0) return 0 ;;
      8) refuse 3 fetch Fetch "$3" "$4" ;;
      4) refuse 3 fetch Fetch no_route_to_release "This machine cannot reach GitHub's release downloads. docs/linux-worker.md has the way by hand." ;;
      *) refuse 3 fetch Fetch download_failed "Could not download $1: wget ended with $got." ;;
    esac
  else
    refuse 3 fetch Fetch download_failed "Could not download $1: neither curl nor wget was found."
  fi
}

# step <index> <step> <title> <result> <detail>, in the contract's two forms.
step() { report "$1" "$2" "$3" "$4" "" "$5"; }
refuse() {
  report "$1" "$2" "$3" refused "$4" "$5"
  exit 2
}
fail() {
  report "$1" "$2" "$3" failed "" "$4"
  exit 1
}
report() {
  if [ "$json" = 1 ]; then
    detail=$(printf '%s' "$6" | tr -d '\000-\037' | sed 's/\\/\\\\/g; s/"/\\"/g')
    printf '{"procedure":"setup","step":"%s","index":%s,"of":14,"result":"%s",%s"detail":"%s","changed":[]}\n' \
      "$2" "$1" "$(printf '%s' "$4" | tr ' ' '_')" "${5:+\"code\":\"$5\",}" "$detail"
  else
    printf '[%2s/14] %s: %s%s — %s\n' "$1" "$3" "$4" "${5:+ [$5]}" "$6"
  fi
}

main "$@"
