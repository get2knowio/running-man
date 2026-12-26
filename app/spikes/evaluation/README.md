# The evaluation spike — throw-away, UNSIGNED

This directory is **not product code**. It exists so that the evaluation gate of feature 007 (items E-01 to E-17) can be carried out on a real Mac before the interface, the take-over and the packaging are built. It is deleted when the gate is recorded (task T011).

**How to run the gate**: [specs/007-worker-menu-bar-app/quickstart.md](../../../specs/007-worker-menu-bar-app/quickstart.md), section B — one numbered procedure per item, with what each step touches and how to undo it. **Where results go**: [evidence/library-evaluation.md](../../../specs/007-worker-menu-bar-app/evidence/library-evaluation.md).

Nothing here has been run on a Mac by its authors. The macOS-only code was type-checked for `aarch64-apple-darwin` from Linux; CI's `evaluation` job is the first place it is compiled and linked.

## What is here

| Path | What |
| --- | --- |
| `app/` | `eval-app`: an `eframe`/`egui` window and a `tray-icon` status item, run as an accessory app. Cycles the eight indicator glyphs; writes what it observes to `~/.running-man-evaluation/eval-app.log` (E-01 to E-08, E-13) |
| `engine/` | `eval-engine`: `environment`, `read-credential`, `lock`, `service-trial`, `clocks`, `socket-trial`, `socket-connect`, `top-trial`, `cleanup` (E-09 to E-12, E-16, E-17). Reuses the product crates under `../../crates/` |
| `native/` | the few system calls both need: resource usage, the two macOS clocks, the direct Security-framework read |
| `Info.plist`, `bundle.sh`, `make-dmg.sh` | the bundle (`LSUIElement`), its ad-hoc signature with or without the hardened runtime, a disk image and a zip — all named `UNSIGNED` (E-13 to E-15) |

It is its own Cargo workspace, not a member of `app/`.

## Build

On the Mac it will run on:

```sh
cargo build --release --locked
./bundle.sh && ./make-dmg.sh
```

Or take the artefact `running-man-evaluation-UNSIGNED-macos-arm64` that the `evaluation` job of the `Test` workflow uploads for the pull request (quickstart B.1).

Everything built here carries an ad-hoc signature that names no developer and is not notarized. It is for the owner's own Mac. If macOS declines to open it, that is an observation for the record; nothing in the gate asks anyone to change a security setting.

## Rules it keeps

- It never prints, logs or stores the machine's credential: only its length and the first eight hex digits of its SHA-256. `engine/tests/credential.rs` runs every subcommand and searches everything it wrote or ran for the value.
- Every subcommand is read-only or reversible and says which. The one that stops the installed worker's service (`service-trial --stop-the-installed-worker`) saves the login item byte for byte first, refuses while a job runs, and is undone by `service-trial --restore`.
- It writes only under `~/.running-man-evaluation/`, plus one socket file `evaluation.sock` beside the worker's files that it removes itself. `eval-engine cleanup` removes all of it.

## Tests

```sh
cargo fmt --check && cargo clippy --locked --all-targets -- -D warnings && cargo test --locked
```

On Linux the window's code builds against X11 without AccessKit; the status item and AppKit calls exist on macOS only (`app/src/mac/`).
