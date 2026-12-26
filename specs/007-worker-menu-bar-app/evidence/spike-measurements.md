# Measured where the feature was designed (not on a Mac)

**Date**: 2026-12-26 · **Where**: Linux x86-64 (kernel 6.18), `rustc` / `cargo` 1.97.0, Bun 1.4.5. No Mac, no Windows machine, no display.

These are measurements of throw-away spikes, made to rule options in or out while planning (research R1–R13). The spikes are not product code and are not in the repository. **None of this is evidence about macOS behaviour**, and none of it changes a live row of the qualification report. Each row says what was run and what came out; "could not measure" rows say why.

Rust targets installed for cross-checking: `aarch64-apple-darwin`, `x86_64-pc-windows-gnu`, `x86_64-pc-windows-msvc`, `aarch64-pc-windows-msvc`. "Check" means `cargo check --target …`: the code type-checks for that target; it was **not** linked or run there.

## S-1 Engine skeleton

A command-line program with a current-thread tokio runtime, a 5-second tick, an HTTPS client (reqwest 0.13.5), JSON (serde), argument parsing (clap 4.6.10), a local socket (interprocess 2.4.11), a file lock, and per-OS credential modules (macOS: `security-framework` 3.7.0 `get_generic_password`; Windows: `windows-sys` `CredReadW`).

| What | Result |
| --- | --- |
| Release build on Linux (`opt-level = "s"`, LTO, stripped, `panic = "abort"`) | PASS, 1 min 08 s clean build |
| Stripped binary size (Linux, rustls + aws-lc-rs) | 3,124,552 bytes |
| Crates in the dependency tree | 139 |
| Idle `run` for 20 s (5 s tick): resident memory | 3,836 KB |
| … threads | 1 |
| … processor time | 0:00 (below the resolution of `ps`) |
| … voluntary context switches | 14 |
| Check for `aarch64-apple-darwin`, native-tls | PASS (the Keychain module type-checks) |
| Check for `x86_64-pc-windows-gnu`, native-tls | PASS (the Credential Manager module type-checks) |
| Check for `x86_64-pc-windows-msvc`, native-tls | PASS |
| Check for the same three targets with rustls (aws-lc-rs) | **could not measure**: `aws-lc-sys`' build script needs a C compiler for the target; none is installed here |

For comparison: the old worker's compiled binary embeds the Bun runtime (about 60 MB on disk; not measured here on macOS).

## S-2 TLS with `ring` instead of `aws-lc-rs`

reqwest with `rustls-no-provider`, rustls 0.23.49 with the `ring` provider installed explicitly.

| What | Result |
| --- | --- |
| Release build on Linux | PASS |
| Stripped binary size | 2,015,512 bytes |
| An HTTPS request to a public host through this environment's proxy | completed with an HTTP status; the certificate chain was verified against the system's store |
| `aws-lc` in the dependency tree | absent |
| Check for macOS / Windows targets | **could not measure**: `ring`'s build script needs a C compiler for the target |

## S-3 Window only

`eframe` 0.38.1 (glow, accesskit, default fonts), one window, one label.

| What | Result |
| --- | --- |
| Release build on Linux | PASS |
| Stripped binary size | 7,202,360 bytes |
| Crates in the dependency tree | 251 |
| Run | **could not measure**: no display |

## S-4 Window + menu bar item

`eframe` 0.38.1 with `tray-icon` 0.29.0 (menu through `muda` 0.22.3): `TrayIconBuilder` with a menu, `with_icon_as_template(true)`, `with_title`, created inside `eframe::run_native`; `eframe::App` with `ui`.

| What | Result |
| --- | --- |
| Check for `aarch64-apple-darwin` | PASS |
| Check for `x86_64-pc-windows-gnu` | PASS |
| Check for `x86_64-pc-windows-msvc` | PASS |
| Check / build on Linux | FAIL — `tray-icon` on Linux needs GTK development libraries (`pango`), not installed. Linux desktop is out of scope |
| Link or run on any target | **could not measure** |

## S-5 The single-worker lock, old against new

The old worker's lock is an open `BEGIN EXCLUSIVE` SQLite transaction on `run.lock` (`bun:sqlite`). A Rust program took the same lock two ways.

| Holder | Second taker | Result |
| --- | --- | --- |
| Bun 1.4.5 (`bun:sqlite`, `BEGIN EXCLUSIVE`) | Rust, `rusqlite` 0.44.0 bundled SQLite, `BEGIN EXCLUSIVE` | **refused** — "database is locked" (wanted) |
| Bun, as above | Rust, `flock` through `fd-lock` 4.0.4 on the same file | **acquired** — an advisory file lock does not see SQLite's lock. Rejected as a mechanism |
| Rust, `rusqlite` `BEGIN EXCLUSIVE` | Bun, `BEGIN EXCLUSIVE` | **refused** — `SQLITE_BUSY` (wanted) |
| Bun, then killed with `SIGKILL` | Bun | **acquired** — no stale lock |
| Size of the Rust lock program alone | 1,413,680 bytes |

On macOS Bun uses the system's SQLite and the engine its bundled one. Not measured: gate item E-10.

## Resolved versions (2026-12-26)

eframe / egui / egui-winit 0.38.1 · winit 0.30.13 · tray-icon 0.29.0 · muda 0.22.3 · accesskit 0.25.2 · accesskit_winit 0.34.3 · glow 0.17.0 · reqwest 0.13.5 · rustls 0.23.49 · tokio 1.55.0 · security-framework 3.7.0 · objc2 0.6.5 · objc2-app-kit 0.3.2 · interprocess 2.4.11 · clap 4.6.10 · rusqlite 0.44.0 · fd-lock 4.0.4 (rejected).

## What could not be consulted

`docs.rs`, `doc.rust-lang.org`, `docs.github.com` and `github.com` pages were not reachable from this environment. Crate facts were read from the crates' source at the versions above; Apple facts from Apple's documentation data; GitHub issues #28, #34, #36–#39 were not read (research R21).
