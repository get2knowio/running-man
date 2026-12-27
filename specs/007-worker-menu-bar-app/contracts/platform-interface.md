# Contract: the platform interfaces

**Spec**: FR-060 to FR-062 · **Research**: R8 to R12

Everything specific to one operating system lives behind five small interfaces in the crate `rm-platform`. The engine, the command line and the interface's logic depend only on the traits; they are given an implementation at start-up, exactly as the old worker is given a `CommandRunner` and clocks. Each trait has a macOS implementation, a Windows implementation and an in-memory fake (in `rm-testing`).

Signatures below are the contract's shape, not final Rust; errors are a small enum per trait whose `Display` never contains a secret.

## The rule

`cfg(target_os = …)`, `cfg(unix)`, `cfg(windows)` and operating-system-specific crates (`objc2*`, `windows-sys`, `security-framework`, `core-foundation`) may appear only in:

- `app/crates/rm-platform/src/{macos,windows,other}/`
- `app/crates/rm-app/src/tray/` (the tray implementation needs the interface's event loop)
- `build.rs` files and `app/packaging/`

`scripts/check-platform-boundary.ts` (run in CI) searches the workspace's Rust sources and manifests and fails on any other occurrence (SC-016).

## 1. Credential storage

```rust
pub trait CredentialStore {
    /// Proves the store can keep a secret, without keeping one (inventory B-024).
    async fn probe(&self) -> Result<(), CredentialError>;
    async fn write(&self, account: &HostId, secret: &HostToken) -> Result<(), CredentialError>;
    async fn read(&self, account: &HostId) -> Result<Option<HostToken>, CredentialError>;
    async fn delete(&self, account: &HostId) -> Result<(), CredentialError>;
    /// "the login Keychain", "Windows Credential Manager", …: for status output.
    fn describe(&self) -> &'static str;
}
```

| | Implementation |
| --- | --- |
| macOS | `/usr/bin/security`, the exact commands of 0.4.0, through the injected command runner; the secret on standard input (inventory B-030 to B-033; research R8) |
| Windows | Credential Manager, generic credential `io.get2know.running-man.worker/<hostId>` |
| other (Linux, for tests and the end-to-end suite) | none: `--token-store file` only; `probe` fails with a sentence |

`HostToken` is a type whose `Debug` and `Display` print `[redacted]` and which is not `Serialize`. The file store of 0.4.0 (`--token-store file`) is not a platform matter and stays in the engine.

## 2. Start at login

```rust
pub trait LoginItem {
    async fn install(&self, spec: &LoginSpec) -> Result<(), LoginError>;
    async fn uninstall(&self, which: Which) -> Result<(), LoginError>;
    async fn start(&self, which: Which) -> Result<(), LoginError>;
    /// Asks it to stop and waits until it has (inventory B-193).
    async fn stop(&self, which: Which) -> Result<Stopped, LoginError>;
    async fn state(&self, which: Which) -> Result<ServiceState, LoginError>;
    /// The program an installed item points at, if any (for take-over).
    async fn installed_program(&self, which: Which) -> Result<Option<PathBuf>, LoginError>;
    /// Why this program's location cannot be used, if it cannot (research R10).
    fn unstable_location(&self, program: &Path) -> Option<String>;
}
pub enum Which { Engine, Interface }
```

| | Implementation |
| --- | --- |
| macOS | LaunchAgent property lists and `/bin/launchctl` (inventory B-190 to B-197; [data-model.md](../data-model.md) §1.3, §1.4) |
| Windows | a value under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`; `start` / `stop` unsupported (returns an error with a sentence) |
| other | unsupported |

## 3. Wake detection

```rust
pub trait WakeSource {
    /// Resolves each time the machine is found to have slept, with the length.
    async fn next_wake(&mut self) -> Slept;
}
```

One implementation for every operating system: the comparison of the wall clock with a clock that stops in sleep, plus the late-timer check, on injected clocks (inventory B-136; research R11). It sits behind the trait so that a notification-based source can be added for one operating system without touching the loop (deferred work D-7).

```rust
pub trait Clocks {            // injected everywhere time is read
    fn wall_ms(&self) -> u64; // SystemTime
    fn awake_ms(&self) -> u64; // Instant: CLOCK_UPTIME_RAW on macOS
}
```

## 4. Tray

```rust
pub trait Tray {
    fn set_indicator(&mut self, state: IndicatorState, accessibility_title: &str, short_text: Option<&str>);
    fn set_menu(&mut self, model: &MenuModel);
    /// Menu choices, delivered on the interface's event loop.
    fn events(&self) -> Receiver<MenuAction>;
}
pub enum MenuAction { Pause, Resume, OpenDashboard, OpenWindow, Quit, StartWorker }
```

- `MenuModel` is plain data built by a pure function from a `Snapshot` (status lines, which of Pause / Resume, what is enabled). All menu logic is in that function and is unit-tested on every operating system; the implementation only renders it.
- macOS and Windows: `tray-icon` + `muda`. macOS fallback: `NSStatusItem` + `NSMenu` through `objc2` (research R2), same trait.
- Must be created and used on the main thread; the trait object is `!Send`.

## 5. Container-engine discovery

```rust
pub trait EngineLocator {
    /// The directory holding the container engine's client, from the caller's PATH; absolute directories only.
    fn locate(&self, path_env: &str) -> Option<PathBuf>;
    /// The PATH a login service should run with.
    fn service_path(&self, engine_dir: &Path) -> String;
}
```

| | Implementation |
| --- | --- |
| macOS | `docker` in an absolute directory of `PATH` (inventory B-191); service path = that directory + `/usr/bin:/bin:/usr/sbin:/sbin` |
| Windows | `docker.exe` in `PATH`; nothing more — which engine, and whether its containers are Linux or Windows, is the deferred feature's decision |
| other | as macOS, for the end-to-end suite |

What the engine *is* (operating system, architecture, where it runs) is never discovered here: it is **measured** by the checks (002) and decided by the server.

## 6. Internal: files, lock and local socket

Not one of the five, same rule: `rm-platform::fs` provides the private directory and file modes (0700 / 0600 on Unix; the user-only ACL default of the profile directory on Windows), the atomic write, the run lock (SQLite `BEGIN EXCLUSIVE` on `run.lock`, the same on every operating system — research R9), the local socket's name and the peer check.

## 7. Windows in this feature

- Builds and passes `cargo test --workspace` on `windows-latest` (FR-061).
- `run` → exit 2, "Running jobs on Windows is not supported in this release." (FR-062). `pair` is refused the same way, so that no Windows machine can become a host the server offers work to.
- Nothing in the server changes for Windows.

## 8. Tests

| Where | What |
| --- | --- |
| `rm-platform` unit (all OS) | macOS credential store and login item against a recording command runner: exact argv, standard input, order, refusals (these run on Linux too — they only build argument lists) |
| `rm-platform` unit (Windows runner) | Credential Manager round trip (skipped with a recorded reason if the hosted runner's account cannot use it); Run-key value written and removed under a test key |
| `rm-platform` unit (all OS) | wake source with fake clocks; lock: second taker refused, released on drop |
| `rm-app` unit (macOS and Windows runners) | `MenuModel` from snapshots for all eight states; menu order (FR-018) |
| `scripts/check-platform-boundary.test.ts` | the rule itself, with a seeded violation |
| live | E-09 to E-13, L-01, L-08 |
