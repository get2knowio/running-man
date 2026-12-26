# Research: Turn the Worker into a Menu Bar App

**Date**: 2026-12-26 · **Spec**: [spec.md](./spec.md)

Sources: a read-through of this repository at `2ac1422` (`main`, version 0.4.0) — every file under `worker/`, the worker's tests, `tests/integration/`, the `shared/` modules the worker imports, the contracts of 002–004 and the documents of 005; the source of the candidate crates at the exact versions resolved on 2026-12-26 (read from the Cargo registry after building the spikes); Apple's developer documentation fetched on 2026-12-26; and throw-away Rust spikes built and run on Linux x86-64 ([evidence/spike-measurements.md](./evidence/spike-measurements.md)).

**Where this was written there is no Mac and no display.** Nothing in this document about how macOS behaves was observed. Every such statement is marked, and every one that the design depends on is an item of the evaluation gate ([evidence/library-evaluation.md](./evidence/library-evaluation.md)), which must be recorded before the parts it concerns are built (spec FR-070 to FR-072).

Each fact carries one of three marks:

- **[primary]** — read in the thing itself on the date given (a crate's source at a named version, Apple's own documentation page, this repository's code), or measured here in a spike.
- **[secondary]** — from recollection of documentation or from third-party write-ups that could not be re-read from this environment (`docs.rs`, `doc.rust-lang.org`, `docs.github.com` and others were not reachable). Believed, not checked.
- **[unverified]** — a claim about what macOS (or Windows) does at run time. Nobody has observed it for this design. Each has a gate item `E-nn`.

Two further markers, as in 004: **LIVE VALIDATION PENDING** (only a real Mac with a real GitHub repository can confirm it) and **Changes 004** (replaces something an earlier feature decided; collected in R23).

GitHub issues #28, #34 and #36–#39 were **not** opened: this work was done without touching GitHub. What is said about them rests on their titles as given in the task and on the code they concern. That is a limitation; R21 says what to check.

## R0 — What this feature stands on

- **[primary]** 0.4.0 is released; 701 server/worker tests and 55 frontend tests passed on 2026-12-25 (`specs/004-sleep-recovery-qualification/evidence/README.md`).
- **[primary]** Live validation of 002–004 is incomplete (`specs/004-…/evidence/qualification-report.md`, read 2026-12-26): Q-13 (server restart during a job), Q-14 (worker killed during a job; `AbandonProcessGroup` held) and Q-17 are *reported passed by the operator, not verified by us*; Q-07 (two runners) is reported with step 6 **failed on network isolation on that engine**, which is why isolation became a measurement and a warning; Q-08 to Q-11 (sleep) are **pending and not planned** — the operator chose not to put that Mac to sleep; every other row is pending.
- **Consequence**: "the two-runner test and the sleep and recovery tests pass as they did with the old worker" has almost no recorded baseline. **Decision**: each parity check is run with the old worker and then with the new one, on the same Mac, same release of the server, and compared row by row (spec FR-073, SC-005; [quickstart.md](./quickstart.md) section C). A row the old worker has never passed live cannot be "regressed" by the new one, and the report says which rows those are.
- **[primary]** 005 (`specs/005-macos-jobs`) is design only; its plan names three gates, none met. Ordering is R20.

## R1 — One process or two

**Decision: two processes.** The **engine** is the command-line program `running-man-worker` (the same name as today): it is the login service, it runs `run`, and it is every other command. The **interface** is a separate program inside the app bundle that draws the menu bar item and the window and talks to the engine over a local socket ([contracts/engine-ipc.md](./contracts/engine-ipc.md)). Both ship in one `.app`; the engine also ships alone.

Reasons:

1. **Failure independence by construction (FR-006).** The interface brings a windowing library, a GPU-backed renderer, an accessibility bridge and AppKit's main-thread rules into the process. In one process, an abort in any of them — or a hang of the main thread, which on macOS must own the event loop — stops the engine or the thread scheduling around it. A process boundary is the only isolation that does not depend on every one of those libraries never failing. **[primary]** tray-icon 0.29 requires that "an event loop must be running on the main thread" on macOS and that the tray icon be created there (its README); winit owns that loop. The engine would be a guest in the interface's process.
2. **The qualified supervision stays as it is.** The one live fact this project has about the login service is Q-14: the engine was killed, launchd restarted it in about a second, and `AbandonProcessGroup` kept the job's container alive for adoption. Keeping the engine a plain LaunchAgent with the same label and the same keys preserves exactly that. Putting the engine inside a GUI app changes who supervises it, with what restart rules, and what happens to its children.
3. **No graphical session (FR-007).** The engine links no windowing or AppKit code, so it runs over SSH, on a headless Mac and — later — as a Windows background process. **[unverified]** A process that initialises AppKit with no window server available fails or hangs; not worth finding out.
4. **Quit means what it says.** With two processes "quit the menu bar item" and "stop the worker" are two different, honest actions (FR-021).
5. **One implementation of every command.** The interface calls the engine; it has no second copy of pairing, limits or service management to drift from the command line (FR-005, FR-043).

Costs, accepted: a local protocol to specify and test (R6); two programs that must agree on a version (they ship together and check at connection, FR-010); the interface needs a way to start the engine (it runs `running-man-worker service start`).

Rejected: **one process with the engine on background threads** — fails reason 1 and 2. **One binary that re-executes itself as the engine** — keeps one file but still has two processes, and makes the engine binary carry the whole interface; the stand-alone engine for screenless machines (FR-067) would be the full app. **An XPC service** — macOS-only by nature, which is the opposite of FR-060.

## R2 — Libraries for the interface

**Decision** (provisional until gate items E-01 to E-08 are recorded):

| Part | Choice | Version resolved 2026-12-26 |
| --- | --- | --- |
| Window | `eframe` / `egui`, `glow` renderer, features `accesskit`, `default_fonts` | 0.38.1 (winit 0.30.13, accesskit 0.25.2) |
| Menu bar item and its menu | `tray-icon` (which uses `muda` for the menu) | tray-icon 0.29.0, muda 0.22.3 |
| Fallback for the menu bar item, if E-02/E-04/E-07 fail | AppKit's `NSStatusItem` and `NSMenu` directly through `objc2` / `objc2-app-kit`, behind the same `Tray` interface (R12) | objc2 0.6.5, objc2-app-kit 0.3.2 |

Facts:

- **[primary]** The menu of a `tray-icon` item on macOS **is** the platform's own menu: `tray-icon` 0.29.0 `src/platform_impl/macos/mod.rs` creates an `NSStatusItem` from `NSStatusBar::systemStatusBar()` and attaches an `NSMenu` built by `muda`. So the source prompt's fallback ("use the platform's own menu there") is already what the first choice does for the menu; egui never draws the menu bar part. The fallback in the table removes the wrapper crate, not egui.
- **[primary]** A spike using exactly this combination — `eframe::run_native` with a `TrayIconBuilder` carrying a `muda` menu, `with_icon_as_template(true)` and `with_title(..)` — **type-checks** for `aarch64-apple-darwin`, `x86_64-pc-windows-gnu` and `x86_64-pc-windows-msvc` (spike S-4). It was not linked or run for those targets.
- **[primary]** `tray-icon`'s own repository has an `examples/egui.rs` that creates the tray icon inside `eframe::run_native` (fetched 2026-12-26), i.e. the combination is an intended one.
- **[secondary]** Tauri's tray is this same `tray-icon` crate (it was split out of Tauri). Adopting Tauri would add a web view and a JavaScript front end for no gain here. **Rejected.**
- **[secondary]** Alternatives for the window — `iced`, `slint`, a native AppKit window through `objc2` — were not evaluated in depth: the owner asked for egui, and nothing found argues against it for a small settings window. A native window would have to be written again for Windows.
- Renderer: `glow` (OpenGL) is chosen over `wgpu` for a smaller dependency tree. **[primary]** The window-only spike with `glow` is a 7.2 MB stripped Linux binary with 251 crates in its tree (S-3). **[unverified]** That OpenGL (deprecated by Apple) still performs acceptably for an idle window on current macOS → E-08; if not, switch the feature to `wgpu` (Metal), which changes nothing else.

## R3 — egui as a menu bar (accessory) app: Dock, window, idle cost

- **[primary]** No Dock icon, option 1: the `Info.plist` key `LSUIElement`, "a Boolean value indicating whether the app is an agent app that runs in the background and doesn't appear in the Dock" (Apple documentation, fetched 2026-12-26). This needs no code and applies before the process draws anything.
- **[primary]** No Dock icon, option 2: winit 0.30.13 exposes `EventLoopBuilderExtMacOS::with_activation_policy(ActivationPolicy::Accessory)` (`src/platform/macos.rs:257-407`), and eframe 0.38.1 lets the app reach the builder through `NativeOptions::event_loop_builder` (`src/epi.rs:380`).
- **Decision**: set **both** — `LSUIElement` in the bundle (covers the packaged app from its first instant) and the accessory policy in code (covers a binary run outside a bundle during development).
- **[secondary]** Reports from other toolkits describe a Dock icon flashing briefly, or an accessory app failing to come to the front when its window is opened, on some macOS versions. **[unverified]** for this combination → E-01, E-03.
- **[primary]** Showing and hiding the window: `egui::ViewportCommand::Visible(bool)` and `ViewportCommand::Focus` exist (egui 0.38.1 `src/viewport.rs:1102`, `:1175`); a close request can be intercepted (`ViewportInfo::close_requested`, `ViewportCommand::CancelClose`, `:1089-1093`). **Decision**: closing the window cancels the close and hides the viewport; "Open window" makes it visible and focuses it. The process and the tray item live on (FR-020).
- **[primary]** What runs while the window is hidden: eframe 0.38 split `App::update` into `App::logic` and `App::ui` (changelog, PR #7775). "While the window is hidden, eframe runs no egui pass at all … and calls [`logic`] instead"; "to force another call to `logic`, call `egui::Context::request_repaint` at any time (e.g. from another thread)" (`src/epi.rs:163-184`). This is exactly the shape needed: tray events and engine snapshots arrive on other threads, call `request_repaint`, and are handled in `logic` without painting.
- **[primary]** Idle behaviour: the event loop is set to `ControlFlow::Wait`, or `WaitUntil(next_repaint_time)` only when a repaint is scheduled (`src/native/run.rs:143`, `:292-304`). With nothing requesting repaints the process should sleep in the run loop. Repaints for invisible windows are throttled to one per 100 ms (`run.rs:21-27`, written for Windows).
- **Design rule that follows**: the interface never polls. It repaints only when (a) the engine sent a snapshot that differs from the one shown, (b) the user did something, or (c) once a minute while the window is visible, to advance "since …" times. Nothing calls `request_repaint` on a timer while the window is hidden.
- **[unverified]** Actual processor use, wake-ups and memory of the hidden-window app on macOS → E-08. The spec's figure (SC-012: under 1 % of one core averaged over 10 minutes, window closed, no job) is a target the gate replaces with a measurement.
- **[primary]** For comparison only, the engine side: a tokio current-thread loop with a 5-second tick and a held lock is a 3.1 MB binary using 3.8 MB resident memory and no measurable processor time over 20 s **on Linux** (S-1). It says nothing about macOS.

## R4 — Light and dark menu bars, several displays

- **[primary]** Template images: "Images you mark as template images should consist of only black and clear colors … Template images are not intended to be used as standalone images. They are always mixed with other content and processed to create the desired appearance" (Apple, `NSImage.isTemplate`, fetched 2026-12-26). The system draws a template image in the right colour for a light or dark menu bar and for the highlighted state.
- **[primary]** tray-icon 0.29.0 sets it: `nsimage.setTemplate(icon_is_template)` (`platform_impl/macos/mod.rs:361`), from `TrayIconBuilder::with_icon_as_template(true)`; it can also set a text title beside the image (`button.setTitle`, `:260`).
- **Decision**: eight monochrome template glyphs, one per state, that differ in **outline**, not in fill or colour ([data-model.md](./data-model.md) "Indicator"); no colour is used in the menu bar at all, which settles FR-014 and light/dark together. The state's words are the first line of the menu and the item's accessibility title. An option to show a short word beside the glyph is offered in the window and is off by default (menu bar space).
- **[secondary]** A status item is shown on every display that shows a menu bar ("Displays have separate Spaces" on), without the app doing anything. **[unverified]** → E-05, together with the window reappearing on a remaining display after one is disconnected.
- **[unverified]** Legibility of the glyphs at menu-bar size, on tinted wallpapers and with "Reduce transparency" → E-04.

## R5 — Accessibility

- **[primary]** eframe's `accesskit` feature enables `egui-winit/accesskit` (eframe 0.38.1 `Cargo.toml`); AccessKit's macOS adapter "implements the NSAccessibility protocols in the AppKit framework" (AccessKit README, fetched 2026-12-26). egui labels, buttons, sliders and text fields are exposed through it.
- **[primary]** The menu is a real `NSMenu` (R2), which the system makes accessible itself. tray-icon handles the status item's accessibility press (`on_accessibility_press`, `mod.rs:520`).
- **[unverified]** That VoiceOver actually reads the status item's state, every menu item and every control of the window, and that the window is fully operable with the keyboard → E-07. egui is an immediate-mode toolkit whose accessibility support is younger than AppKit's; this is the item most likely to return a qualified answer. A failure of the **menu bar item** triggers the fallback of R2. A failure of the **window** does not block the feature's P1 stories — every window function exists on the command line — and is recorded as a limitation with an issue.

## R6 — The channel between interface and engine

**Decision**: a Unix-domain stream socket at `~/.config/running-man/engine.sock`, created by `run`, carrying newline-delimited JSON; the full contract is [contracts/engine-ipc.md](./contracts/engine-ipc.md).

- The directory is already mode 0700 and owned by the user (inventory B-035), so only that account can reach the socket; the socket is created 0600. The engine additionally checks the peer's user id. **[secondary]** `getpeereid` / `LOCAL_PEERCRED` give that on macOS; behind the platform interface (R12).
- **[primary]** The `interprocess` crate (2.4.11) offers one "local socket" type that is a Unix-domain socket on Unix and a named pipe on Windows, with tokio support; it compiled for all three targets inside spike S-1/S-4. It keeps the transport out of the operating-system-specific code.
- The engine publishes a **snapshot** — the whole state the interface shows — whenever it changes, at most four times a second. The interface holds no state of its own. The same snapshot is `status --json` (R17), so the menu, the window and the command line cannot disagree (FR-016).
- The channel never carries the credential or a launch configuration (FR-011): the snapshot type has no field for either, and a test serialises snapshots built from a state that contains both and scans the bytes.
- Commands that must work with no engine running (pairing, the service, take-over, rollback, checks) are not sent over the socket: the interface runs the engine's command line for them, with fixed arguments and the pairing code on standard input. So there is one implementation of each, and the socket is small.
- **[unverified]** Path-length limit of a Unix socket (about 104 bytes on macOS) against long home directories → E-16; the fallback is a socket under a short per-user temporary directory with the path written to a file in the state directory.
- Rejected: HTTP on loopback (a TCP port any local user can reach; needs its own authentication); XPC (macOS only); a file the engine rewrites and the interface watches (no commands; latency; partial reads).

## R7 — Async runtime, HTTP and TLS for the engine

**Decision**: `tokio` (current-thread runtime), `reqwest` 0.13 without default features, with `rustls` and the `ring` provider installed explicitly.

- The loop is concurrent in a small way — a held long-poll, several attached `docker run` children, timers, the local socket, signals — and every wait must be cancellable by a stop, a wake or a newer request (inventory B-119, B-137). That is what an async runtime with `select` is for. One thread is enough and keeps ordering simple.
- **[primary]** tokio's paused clock (`tokio::time::pause`, `advance`) makes every timing test deterministic with no real sleeping, which is the property the old worker's tests get from injected clocks and short units — and the class of problem issue #34 (a flaky worker test) belongs to.
- **[primary]** Measured (S-1, S-2): `reqwest` with the `rustls` feature pulls `aws-lc-rs`, whose build needs a C toolchain per target; with `rustls-no-provider` plus `rustls`'s `ring` feature the client is a 2.0 MB stripped Linux binary and completed a TLS handshake to a public host through this environment's proxy, trusting the system's certificate store. Cross-**checking** either TLS stack for macOS or Windows from Linux fails only for want of a C cross-compiler (`aws-lc-sys` / `ring` build scripts); with `native-tls` it checks cleanly for all three targets. On the real CI runners (macOS and Windows hosts) there is a native C toolchain.
- `rustls` rather than `native-tls`: the same TLS behaviour on every operating system, and a private certificate authority (`--ca-cert`, inventory B-023) is one `add_root_certificate` call. **[secondary]** `native-tls` on macOS sits on Apple's deprecated Secure Transport.
- `redirect::Policy::none()` and a 45-second timeout reproduce inventory B-134.
- Rejected: a blocking client (`ureq`) with threads — cancelling a held poll means closing sockets from another thread; async-std / smol — smaller ecosystems, no paused clock of the same quality.

## R8 — The credential in the Keychain (the upgrade-in-place risk)

What exists on a paired Mac today **[primary]** (`worker/keychain.ts`): a generic-password item in the user's login keychain, service `io.get2know.running-man.worker`, account = host id, created by `/usr/bin/security -i` reading `add-generic-password -U -s … -a … -w <token>` from standard input — with no `-T` and no `-A` — and read by `/usr/bin/security find-generic-password … -w`.

How access to such an item is decided:

- **[primary]** "each protected keychain item … has an associated access instance that contains an access control list (ACL) … the system checks whether the calling app is among the entry's trusted apps. If so, the system grants access. Otherwise, the system prompts the user for confirmation. The user may choose to Deny, Allow, or Always Allow" (Apple, "Access Control Lists", fetched 2026-12-26).
- **[primary]** `security add-generic-password`: `-T appPath` "Specify an application which may access this item (multiple -T options are allowed)"; `-A` "Allow any application to access this item without warning (insecure, not recommended!)" (`security.1` from Apple's open-source Security project, fetched 2026-12-26).
- **[secondary]** With neither option, the item's trusted application is the program that created it — `/usr/bin/security` itself. That is why the old worker, which reads through `/usr/bin/security`, is never asked.
- **[secondary]** A trusted application is recorded by its code-signing requirement when it is properly signed, and by a hash of the binary when it is not; an unsigned or ad-hoc-signed program that is rebuilt is a different program to the Keychain. **[secondary]** Recent macOS versions add a "partition list" keyed on the signer's team.
- **[secondary]** In a context that cannot show the question (no graphical session; some background contexts) the read fails with `errSecInteractionNotAllowed` instead.

Consequence: if the new engine read the item **directly** through the Security framework (`security-framework` 3.7.0 `passwords::get_generic_password`, which is `SecItemCopyMatching` **[primary]**), it would be an application the item does not trust. The owner would get a Keychain dialog asking for the login password — at the first run after upgrading, from a background service, possibly with nobody looking — and, after "Always Allow", again after every unsigned rebuild. Worse for the way back: if the new engine then **re-created** the item so that it trusted itself, the old worker's `/usr/bin/security` would no longer be trusted, and rollback would prompt or fail.

**Decision**: the macOS implementation of credential storage in this feature **keeps using `/usr/bin/security`, with exactly the commands of 0.4.0** (inventory B-030 to B-033): same item, same trusted application, no question, and the old worker can read it again after a rollback. The secret still reaches `security` on standard input and is never on a command line. This sits behind the credential-storage interface (R12), so a native implementation can replace it later without touching the engine.

- **[unverified]** That a differently built and differently signed engine, running under launchd, reading through `/usr/bin/security`, is not asked anything → **E-09**. This is the single most important gate item for US1. The gate also records, for the deferred work, what a direct read does.
- Moving to the Security framework directly — and deciding then whether to re-create the item with the app as its trusted application — is deferred until the old worker is gone and rollback no longer matters (issue in R22).
- What the Keychain does and does not protect is unchanged from 004 R12: any program running as the same user can run `/usr/bin/security` too. Out of scope, as in 004.
- `--token-store file` stays, with the same file and format (B-026, B-034).

## R9 — Only one worker: the lock both must honour

**[primary]** The old worker's lock (`worker/state.ts` `acquireRunLock`): it opens `~/.config/running-man/run.lock` as a SQLite database with `bun:sqlite` and runs `BEGIN EXCLUSIVE`; a second process gets `SQLITE_BUSY`. The operating system releases the lock when the process ends.

For old and new to exclude each other (FR-057) the new engine must take a lock the **old** one already checks — the old worker cannot be changed retroactively on machines where it is installed.

- **[primary] Measured on Linux (S-5)**: a Rust process using `rusqlite` 0.44 with bundled SQLite, running `BEGIN EXCLUSIVE` on the same file, is refused ("database is locked") while a Bun 1.4.5 process holds it, and a Bun process is refused (`SQLITE_BUSY`) while the Rust process holds it. After the holder is killed with `SIGKILL` the next taker succeeds. A lock taken with `flock` on the same file (`fd-lock` 4.0.4) is **not** refused while Bun holds its lock — so an ordinary advisory file lock would silently let both run.
- **Decision**: the new engine locks `run.lock` the same way: SQLite, `BEGIN EXCLUSIVE`, through `rusqlite` with bundled SQLite. About 1 MB of binary for a guarantee by construction.
- Second, independent barrier: the login service keeps the **same launchd label** (`io.get2know.running-man.worker`). **[secondary]** launchd refuses to bootstrap a second job with a label that is already loaded in the same domain, so two services cannot coexist either.
- **[unverified]** That it also holds on macOS, where Bun uses the system's SQLite library and the Rust engine its bundled one (the locking protocol is SQLite's own and uses POSIX byte-range locks on the file, so it should) → **E-10**.

## R10 — Start at login

Today **[primary]** (`worker/service.ts`, inventory B-190 to B-199): a per-user LaunchAgent written to `~/Library/LaunchAgents/io.get2know.running-man.worker.plist`, managed with `/bin/launchctl bootstrap | bootout | kickstart | kill | print`.

- **[primary]** Apple's current API is `SMAppService` (macOS 13 and later): for agents, its register and unregister methods "provide a replacement for installing property lists in `~/Library/LaunchAgents`"; it controls "helper executables that live inside an app's main bundle" (Apple, fetched 2026-12-26).
- **[secondary]** `SMAppService` needs the agent's property list inside the app bundle (`Contents/Library/LaunchAgents`), behaves differently for unsigned apps, and shows the item under the developer's name in System Settings → General → Login Items. **[secondary]** Property lists written to `~/Library/LaunchAgents` keep working on current macOS and also appear there, as an "allowed in the background" item, with a notification when added.
- **Decision**: **keep the LaunchAgent property list and `launchctl`** for the engine, unchanged except for the program's path (inventory Δ5), and use the **same mechanism** for the interface: a second agent, label `io.get2know.running-man.app`, `RunAtLoad`, no `KeepAlive`, `LimitLoadToSessionType` `Aqua`, `ProcessType` `Interactive`. Reasons: it is the one mechanism this project has seen work on a real Mac (Q-14); it is identical for a signed and an unsigned build, which matters while signing credentials are missing; it is driven through the injected command runner and therefore tested without a Mac; and the engine's agent must not move into the bundle's control while rollback to the old worker has to rewrite it.
- `SMAppService` is **not adopted** in this feature. The gate records how the background-item notification reads for a signed and an unsigned build (E-11); adopting `SMAppService` is deferred (R22).
- **App Translocation** **[secondary]**: an app opened from the disk image or the Downloads folder while it still carries the quarantine mark runs from a random read-only location, so a service pointing at that path breaks at the next login. **Decision**: start at login and take-over are refused unless the engine's own path is under `/Applications` or `~/Applications`, or (stand-alone engine) is not under a path containing `/AppTranslocation/` and is not on a read-only volume; the refusal says "move Running Man to Applications first" (FR-036, US7 scenario 7). **[unverified]** → E-13.
- The interface is never set to restart when it exits: a crashing interface must not loop. The engine keeps `KeepAlive` on unsuccessful exit, as today.

## R11 — Noticing a wake

Today **[primary]** (`worker/wake.ts`, inventory B-136): every 5 seconds the wall clock is compared with a monotonic clock; a difference above 30 seconds is a sleep; a timer that fired more than 30 seconds late says the same. 004 R2 marks whether macOS behaves as assumed as unverified, and the sleep checks were never run (R0).

- **[primary]** Rust's `std::time::Instant` uses `clock_gettime` with `CLOCK_UPTIME_RAW` on Darwin, `CLOCK_MONOTONIC` on other Unix systems and `QueryPerformanceCounter` on Windows; "it is also not specified whether system suspends count as elapsed time or not. The behavior varies across platforms and Rust versions" (`library/std/src/time.rs`, fetched 2026-12-26).
- **[secondary]** `CLOCK_UPTIME_RAW` does not advance while the Mac is asleep (it is the clock behind `mach_absolute_time`); the wall clock (`SystemTime`) does. So the old worker's comparison ports directly.
- **[primary]** The alternative, a notification: `NSWorkspace.didWakeNotification` is posted "when the device wakes from sleep", and "to receive this notification, use [the workspace's own notification center] … If you use a different notification center to register, you won't receive the notification" (Apple, fetched 2026-12-26). **[secondary]** Receiving it needs AppKit and a running main run loop — which the interface has and the engine deliberately does not (R1). **[secondary]** IOKit's `IORegisterForSystemPower` works without AppKit but needs a Core Foundation run loop on a thread of its own.
- **Decision**: the engine keeps the **clock comparison** with the late-timer fallback, as one implementation of the wake-detection interface (R12) that is the same on every operating system and is tested with injected clocks. No notification API in this feature. The fallback matters on Windows, where **[secondary]** `QueryPerformanceCounter` keeps counting through sleep, so there only the late timer detects it — acceptable, since even with no detection the held poll times out within 45 s and the server's `resync` forces a reconciliation (004 plan, risks).
- **[unverified]** That the two clocks diverge across a real sleep as assumed → **E-12** (and 004's Q-08 to Q-11, run for the first time as part of this feature's parity checks).

## R12 — One operating system at a time; Windows in CI

**Decision**: five traits in one crate (`rm-platform`), each with a macOS implementation, a Windows implementation and an in-memory fake for tests ([contracts/platform-interface.md](./contracts/platform-interface.md)). `cfg(target_os = …)` may appear only in that crate's `macos/`, `windows/` and `other/` modules, in the interface crate's `tray/` module, and in build scripts and packaging. A test greps the workspace for it (FR-060, SC-016).

| Interface | macOS (this feature) | Windows (this feature: enough for unit tests) |
| --- | --- | --- |
| Credential storage | `/usr/bin/security` (R8) | Credential Manager (`CredReadW` / `CredWriteW` / `CredDeleteW`) |
| Start at login | LaunchAgent + `launchctl` (R10) | `HKCU\…\CurrentVersion\Run` value |
| Wake detection | clock comparison (R11) | the same implementation (late timer) |
| Tray | `tray-icon` (R2) | `tray-icon` (it supports Windows) |
| Container-engine discovery | find `docker` in the caller's `PATH`, absolute directories only (inventory B-191) | find `docker.exe` in `PATH` |

- **[primary]** Measured (S-1, S-4): the engine spike with a macOS `security-framework` module and a Windows `windows-sys` Credential Manager module, and the interface spike, **type-check** for `x86_64-pc-windows-gnu` and `x86_64-pc-windows-msvc` from Linux (with `native-tls`; see R7 for why not `rustls` from Linux). Nothing was linked or run for Windows.
- The single-worker lock (R9), the local socket (R6, via `interprocess`) and file permissions are also operating-system-sensitive. They are not among the five the owner named; they live in the same crate under a sixth, internal module (`rm-platform::fs`), covered by the same rule.
- The measurement of the **host** (`sysctl`, `ioreg`, `sw_vers`, …) is not behind an interface: it is a list of commands run through the command runner, and on anything but macOS the checks fail by measurement, which is the correct answer. `run` on Windows refuses before that with one sentence (FR-062).
- CI ([contracts/packaging.md](./contracts/packaging.md) §5): `windows-latest` builds the whole workspace and runs `cargo test --workspace`. The Windows tray and Credential Manager code is exercised only as far as it can be without a desktop session: construction of menu models, the credential store against the real Credential Manager of the runner's account **[unverified]** (if the hosted runner's account cannot use it, that test is skipped there with a recorded reason, not silently).
- **Nothing here runs a job on Windows.** That needs decisions this feature does not take (Linux containers through WSL 2 or Windows containers; x64 or ARM64; what the server may offer; how architecture is *measured* there). Deferred (R22).

## R13 — The protocol as fixtures

Today **[primary]**: the protocol exists as TypeScript types and tolerant parsers in `shared/protocol.ts`, imported by the server and by the old worker. One language, one definition, no drift possible — and no artefact a second language can use.

**Decision**: three kinds of shared, language-neutral files under `protocol/` at the repository root ([contracts/protocol-fixtures.md](./contracts/protocol-fixtures.md)):

1. **Exchange fixtures** (`protocol/worker-v1/*.json`): one file per exchange — endpoint, request headers and body, response status and body — for every endpoint, command, event body and error of 002–004's worker API plus this feature's additions. They are **recorded from the real server**: a Bun script drives the server in-process (the integration harness with the fake GitHub) through scripted scenarios, using the old worker's client for the request side, and writes what was exchanged, with volatile values (ids, times, tokens) replaced by fixed placeholders. `--check` regenerates and fails on any difference from the committed files. That is the "one source": the server's actual behaviour.
   - Server side of FR-050: the `--check` run in CI. A server change that alters a message makes it fail until the fixtures are regenerated — which shows up as a diff the Rust tests then have to pass.
   - Engine side of FR-050: Rust tests deserialize every response fixture into the engine's types and re-serialize every request the engine builds for the same scripted inputs, comparing with the request fixture as JSON values. A unit test also feeds each request fixture to nothing but `serde` round-trips to prove no field is dropped.
   - After the old worker is removed, request fixtures stay as frozen goldens, validated by the server's own parsers (`parsePollRequest`, `parseReconcileRequest`, …), and are re-recorded from the **new** engine through the end-to-end suite.
2. **Decision vectors** (`protocol/vectors/*.json`): for each pure function both sides compute (FR-051) — verification verdict, isolation judgement, scrubber, reconnect delay, image-reference / runner-id / runner-name / server-URL rules, pairing-token decoding, container-list parsing, job-process detection, the isolation notice — a list of `{ input, expected }` cases **generated by running the TypeScript function** over a hand-written list of inputs (taken from the existing `*.test.ts` tables plus edge cases). Bun regenerates with `--check`; Rust asserts its port gives every `expected`.
3. **A constants manifest** (`protocol/constants.json`): header name, body limits, entry limits, timing constants, label keys, patterns — generated from `shared/protocol.ts`, `shared/recovery.ts`, `shared/labels.ts`; Rust asserts its constants equal it.

- **No JSON Schema.** Considered and rejected: a schema is a third description that can itself drift from both implementations; validating against it needs a new dependency in a repository that has two runtime dependencies; and recorded exchanges exercised by real code on both sides catch the same changes with examples a person can read. If a schema is wanted later it can be generated from the Rust types (`schemars`) as documentation.
- The version of record stays `package.json`; the Cargo workspace version must equal it, asserted in both test suites.

## R14 — End-to-end without a Mac

**Decision**: a Bun test suite (`tests/e2e-engine/`) starts the real server on loopback with the fake GitHub (as `tests/integration/shutdown.test.ts` already does with `Bun.serve`), builds the engine for the host, and runs the **real engine binary** as a child process with: a temporary `HOME`; `--token-store file`; and a directory first on `PATH` holding a **stand-in `docker`** and stand-ins for `sysctl`, `uname`, `ioreg`, `hostname` and `sw_vers` (a small Rust program in the test-kit crate, driven by a JSON state file the test writes and reads). It covers pairing, checks, a launch to completion, stop, retirement, declining at the limit, pause, reconciliation, adoption after killing the engine, a server restart, revocation, and old-and-new exclusion (the old worker run from source with `bun worker/main.ts` against the same `HOME`).

- It runs on the ordinary Linux CI runner: the engine's core is not macOS-specific, and the facts it "measures" come from the stand-ins.
- What it cannot do is fake time across processes. Sleep, back-off and timing behaviours are covered inside Rust with the paused clock (inventory sections H–K); the end-to-end suite covers what real time allows.
- `/usr/bin/security`, `/bin/launchctl` and `/usr/bin/id` are run by full path (inventory B-033) and cannot be replaced through `PATH`. Their wrappers are tested in Rust against a recording command runner, exactly as the old worker's are, and confirmed live.

## R15 — Upgrade in place, state compatibility, and the way back

Every file the old worker knows keeps its location and format ([data-model.md](./data-model.md) "Files the old worker knows"): `worker.json`, `limits.json`, `journal.json`, `last-contact.json`, `last-reconciliation.json`, `isolation.json`, `service.json`, `run.lock`, the Keychain item, the LaunchAgent label and file, the log location. New state goes in new files the old worker never opens: `pause.json`, `outcomes.json`, `previous-worker.json`, `summary.json`, `engine.sock`.

- One addition to an existing file is unavoidable: Δ3 (R21) records which container engine an isolation measurement was made with. **[primary]** The old worker reads `isolation.json` through `parseIsolation`, which takes `result` and `observed` and ignores other keys (`shared/isolation.ts`), and reads `at` separately — so an added `engine` key is ignored by 0.4.0. A cross-language test proves it.
- **Take-over** (`running-man-worker migrate`, and the same from the window): reads the installed agent's `ProgramArguments[0]`; if it is not this engine, treats it as the old worker; refuses while a runner on this machine has a job process (measured with `docker top`, as retirement does) unless `--force`; runs the **old** program's `service stop` semantics by unloading the agent (launchd sends `SIGTERM`; the old worker removes its idle runners and reports them — they are idle, so nothing is lost; the server replaces them through the new engine); writes `previous-worker.json` (the old program's path, its version as it printed it, the old plist's bytes); installs the new agent; starts it. The first thing the new engine does is reconcile (cause `start`), as any worker restart does.
- **Rollback** (`running-man-worker rollback`): the same in reverse from `previous-worker.json` — refuses if the old program is gone; refuses while a job runs unless `--force`; stops to say that a pause will not be honoured (the old worker does not know `pause.json`); restores the old plist byte for byte; removes the interface's login agent; starts the old worker.
- Tests: Rust unit tests with the recording command runner for both sequences; the cross-language suite runs the old worker from source and the new engine alternately on one state directory and checks pairing, limit, journal entries and isolation survive each direction; live check L-11 on a real Mac.
- **Why switching is refused during a job rather than done by killing the old worker and adopting its container**: adoption after a kill works (Q-14) but is a recovery path, not a procedure; an upgrade can wait for a job. `--force` exists and says what it interrupts.

## R16 — Pause, and what the server must learn

Chosen model (spec clarification 3): two switches, two owners, effective state = neither set.

- On the machine: `pause.json` `{ paused: true, at }`; absent means not paused. Set by `pause` / the menu / the window; cleared by `resume`.
- The engine enforces it locally before anything else: while paused, `begin()` declines every `start` (as it declines above the limit, before any claim) with the new reason `local_pause`.
- The server must do the rest, because only it may withdraw a registration before a container is removed (003 guarantee 4): told `paused: true` in a poll or a reconcile, it plans that host as it plans a drained pool — no `start`, idle runners retired, busy ones left — **without** changing `capacity.target` or the desired state, and answers with `pauseAcknowledged: true`. A `declined: local_pause` is recorded as an event and is **not** a launch failure (no back-off, no hold; FR-027).
- An older server ignores the unknown field and never acknowledges. The engine therefore knows, from the first poll answer, whether pausing is supported, and refuses `pause` with the reason when it is not (FR-028) rather than declining starts into a hold.
- Server additions, all additive ([contracts/worker-api.md](./contracts/worker-api.md)): one nullable column on `hosts`; one optional request field and two optional response fields on `poll`; one optional request field on `reconcile`; one accepted `declined` reason; one planner input; one snapshot field; one line in `HostCard` and one hold reason in `CapacityCard`. The migration takes the next free number — 5 if this ships before 005, 6 after (005 claims 5).
- Rejected: reporting `maxRunners: 0` — today's server treats anything outside 1–8 as 1 and **lowers the saved capacity** to match a lower limit (003 FR-015), which would destroy the operator's setting; and a remote control for Drain (see the clarification).

## R17 — The indicator, and knowing that a job is running

- The indicator (spec FR-013) is one pure function, `indicate(state) -> { state, text, since, reasons }`, in the protocol crate, tested as a table over every combination that matters; the interface only maps `state` to a glyph. `status` prints the same text.
- **Busy is measured on the machine**: every 5 seconds, while any runner container is present, the engine runs `docker top <container id>` for each and applies the existing job-process rule (inventory B-113). This is an allowed command (003 cli) used for a second purpose; it adds at most 8 short commands every 5 s. **[unverified]** its cost with two runners on a real engine → E-17. The alternative — taking "busy" from GitHub through the server — is up to a poll interval late and unavailable out of contact, and would make the icon contradict what `docker top` shows.
- **Which job** comes from the server's summary (R16's response field `summary`), because only GitHub knows it. **[primary]** The server stores a job's run id, job id, link and conclusion (`src/db/runners.ts`), not a title; the summary carries those and nothing is added to the server to obtain a name. Until it arrives the window says "running a job (not yet identified)".
- *Draining*, *held* and the pool's hold come from the summary; when out of contact they are shown as last known with the summary's time, and the indicator is *out of contact* regardless (priority order).
- Latency: local changes reach the snapshot within one 5-second measurement plus the 250 ms publish limit; server-side changes within one held poll (25 s). FR-017's 15 s and 30 s have margin.
- To make a change of the limit or of pause reach the server promptly, the engine cuts short the poll it is holding and polls again (the server already answers a superseded poll with `none`, 002 api).

## R18 — Packaging, signing and notarization

What Apple requires **[primary]** (Apple, "Notarizing macOS software before distribution" and "Customizing the notarization workflow", fetched 2026-12-26):

- "Use a 'Developer ID' application, kernel extension, system extension, or installer certificate for your code-signing signature. (Don't use a Mac Distribution, ad hoc, Apple Developer, or local development certificate.)"
- "Enable the Hardened Runtime capability for your app and command line targets"; "Include a secure timestamp with your code-signing signature"; no `com.apple.security.get-task-allow` entitlement.
- "The notary service accepts disk images (UDIF format), signed flat installer packages, and ZIP archives. It processes nested containers as well"; "the notary service generates a ticket for the top-level file that you specify, as well as for each nested file."
- "attach the ticket to your software using the `stapler` tool … To attach a ticket to your app, bundle, disk image, or flat installer package"; without stapling, "Gatekeeper finds the ticket online."
- `notarytool` replaced `altool` on 1 November 2023; credentials are an App Store Connect API key, or an Apple ID with an app-specific password.
- "your Account Holder must sign the app with your Developer ID"; creating a Developer ID certificate has "Required role: Account Holder" (Apple, "Developer ID certificates", fetched 2026-12-26).
- "The Apple Developer Program is 99 USD per membership year"; an organisation "must have a D-U-N-S Number" and the person enrolling "must have the legal authority to bind your organization" (Apple, enrollment page, fetched 2026-12-26).
- "As long as your Developer ID certificate was valid when you compiled your app, then users can download and run your app, even after the expiration date of the certificate" (same page).

**Decision** ([contracts/packaging.md](./contracts/packaging.md)):

- **Format**: `Running-Man-<version>.dmg` containing `Running Man.app` and a link to `/Applications`. A disk image can be signed, notarized **and stapled**, needs only the Developer ID *Application* certificate (an installer package needs a second, *Installer* certificate), and is the drag-to-Applications install FR-063 asks for. The stand-alone engine is `running-man-worker-<version>-darwin-arm64.zip`: signed and notarized; a bare executable cannot carry a stapled ticket, so its first run needs the network for Gatekeeper's online check — stated in the guide.
- **Architecture**: `aarch64-apple-darwin` only. The checks refuse an Intel Mac by measurement (002), so a universal binary would ship code that can only refuse.
- **Bundle**: `Contents/MacOS/Running Man` (interface), `Contents/MacOS/running-man-worker` (engine), `Info.plist` with `LSUIElement`, `CFBundleShortVersionString` = the version of record, `CFBundleIdentifier` `io.get2know.running-man`. Each executable is signed with the hardened runtime and a secure timestamp, then the bundle, then the disk image.
- **Entitlements**: none. **[unverified]** that the hardened runtime with no entitlements lets the engine start `docker`, `/usr/bin/security` and `/bin/launchctl` as child processes and lets the interface draw → E-14. (Starting other programs is not restricted by the hardened runtime; loading unsigned libraries and JIT are, and neither is used.)
- **Where it is built**: a GitHub-hosted macOS runner on Apple Silicon, in `publish.yml`, with Apple's own `codesign`, `notarytool` and `stapler`. **[primary]** A pure-Rust alternative exists — `apple-codesign` (`rcodesign`) signs, notarizes and staples bundles and disk images "from anywhere you can get the Rust crate to compile. Linux, Windows, and macOS" (its README, fetched 2026-12-26) — but the app still has to be **compiled and linked** for macOS, which needs a Mac or a cross-linking toolchain this project does not have; with a Mac runner already required, Apple's tools are the conservative choice. `rcodesign` is noted as the way to move signing off the Mac runner later.
- **Without credentials** (FR-065): the same job builds the same bundle, signs it ad hoc (Apple Silicon will not run an unsigned executable at all; the linker's ad-hoc signature is not a Developer ID signature), names the artefacts `…-UNSIGNED.dmg` / `…-UNSIGNED.zip`, skips notarization, and adds the owner's checklist to the release notes.
- **What people are told while it is unsigned** (FR-066): (1) build it on the Mac it will run on — a locally built app carries no quarantine mark **[secondary]**, so Gatekeeper is not involved **[unverified]** → E-15; or (2) keep using the old worker. The guide never says to remove the quarantine attribute, to "Open Anyway", or to disable Gatekeeper, and `docs/mac-worker.md`'s current `xattr -d com.apple.quarantine` line **[primary]** (`docs/mac-worker.md:31-32`) is removed. A test greps the documentation for those phrases.
- **Checksums** (FR-068): `SHA256SUMS` for every artefact, published with the release.
- **No updater** (FR-069): no update framework is linked; the only outbound connection in the engine is to the paired server; a test asserts the interface crate has no HTTP client in its dependency tree.

**What the owner must supply** (the release notes and `docs/releasing.md` carry this list):

| # | What | Where | Notes |
| --- | --- | --- | --- |
| 1 | Apple Developer Program membership | developer.apple.com/programs/enroll | 99 USD a year. As an individual: the signature shows the person's name. As an organisation (to show the organisation's name): needs a D-U-N-S number and legal authority; verification can take days to weeks **[secondary]** |
| 2 | A **Developer ID Application** certificate | Certificates, Identifiers & Profiles; Account Holder only | Export certificate and private key as a password-protected `.p12`. Keep the private key safe: it cannot be downloaded again |
| 3 | An App Store Connect **API key** for notarization | App Store Connect → Users and Access → Integrations → Keys | A team key; download the `.p8` once; note the Key ID and the Issuer ID. (Alternative: Apple ID + app-specific password + Team ID) |
| 4 | Repository secrets | GitHub → Settings → Secrets and variables → Actions | `MACOS_CERTIFICATE_P12` (base64), `MACOS_CERTIFICATE_PASSWORD`, `MACOS_NOTARY_KEY_P8` (base64), `MACOS_NOTARY_KEY_ID`, `MACOS_NOTARY_ISSUER_ID` |
| 5 | A decision on the bundle identifier and the team shown | — | `io.get2know.running-man` is proposed; the team is whoever holds item 1 |

Costs to decide on: the membership (99 USD a year, recurring; if it lapses, existing signed releases keep working, new ones cannot be notarized **[secondary]**); and CI minutes on macOS runners, which are billed at a higher per-minute rate than Linux for private repositories **[secondary]** (the pricing page fetched 2026-12-26 lists only larger runners explicitly: macOS 5-core M2 Pro 0.102 USD per minute against 0.005 for Linux 2-core arm; the standard-runner table was not retrievable). Whether this repository is public or private was not determined (GitHub was not touched). R19 limits when the macOS job runs.

## R19 — CI

| Job | Runner | When | What |
| --- | --- | --- | --- |
| existing `test` | ubuntu | every PR and push to `main` | unchanged, plus: fixtures and vectors `--check`; the inventory check; the documentation check (FR-066); the version-equality check |
| `engine` | ubuntu | every PR and push | `cargo fmt --check`, `cargo clippy -D warnings`, `cargo test` for the protocol, platform, engine, CLI and test-kit crates; build the engine; the end-to-end suite (R14) |
| `windows` | windows-latest | every PR and push | `cargo build --workspace`, `cargo test --workspace` (FR-061) |
| `macos` | macOS on Apple Silicon | PRs that touch `app/`, pushes to `main`, releases | `cargo test --workspace` (this is the only place the interface crate and the macOS platform code are compiled natively and unit-tested); build the bundle, ad-hoc signed; upload as a workflow artefact |
| `publish` → `mac` | macOS on Apple Silicon | releases | build, sign, notarize, staple, verify (or the unsigned path), checksums, upload |

The Linux desktop is out of scope, so the interface crate is **not** built on Linux (it would need GTK development packages: **[primary]** the app spike fails on Linux for want of `pango`, S-4). The workspace is arranged so that `cargo test` on Linux excludes it by default.

`rust-toolchain.toml` pins the toolchain (the analogue of issue #39 for the new worker); `Cargo.lock` is committed; `cargo build --locked` everywhere.

## R20 — Before or after 005

**Recommendation: this feature first; 005's worker half is then written in Rust from the start.**

1. **005 is unbuilt and gated.** It needs its own evaluation (Tart, Softnet, the guest agent, the images) recorded as GO, and that has not started. Nothing would be thrown away by going first.
2. **The inventory is as small as it will ever be.** The old worker is 0.4.0 and frozen: the 158 rows of the inventory. 005 adds a second launch path, a ledger, guest measurement, a secret handed over on standard input, and new cleanup rules. Built in TypeScript first, all of it would be written, tested, **live-qualified on virtual machines** — the most expensive kind of live check there is — and then written, tested and live-qualified again in Rust.
3. **005's server half does not care.** Offerings, the host planner, `evaluateMacos` and the dashboard are server and frontend work in TypeScript and can proceed in parallel with this feature or after it.
4. **005's worker design ports cleanly.** It is written against the injected `CommandRunner` and constant argument lists — the same shape the Rust engine has. Its documents name `worker/tart.ts` and `worker/testing.ts`; re-pointing those paths is editorial (an issue in R22).
5. **The risk of going first** is that 005 slips further while this is qualified. The owner has already chosen to work on this first; the cost is calendar time, not rework.

**So that either order works:**

- The inventory is the porting contract. If 005 lands first on the old worker, its behaviours are added as section Q with their tests, and the fixture recorder (R13) picks up its new messages from the server by itself.
- The engine's launch path is one module behind one internal trait (`Launcher`: measure → claim → start → watch → clean up) with one implementation, containers. A second implementation is 005's to add; nothing here assumes there is only one kind of runner except the indicator's word "container", which is not shown.
- `limits.json` is read tolerantly (unknown keys kept on rewrite), because 005 adds `maxMacosRunners` to it.
- The snapshot's runner entries carry a `kind` (`"linux-container"`), so the interface does not change shape when a second kind appears.
- The server migration number is "next free" (R16).

## R21 — The related open issues

Read from their titles and the code, not from GitHub (see the top of this document). Before filing or closing anything, compare with the issues' actual text.

| Issue | What it is, as far as the code shows | This feature |
| --- | --- | --- |
| #28 sign, notarise and checksum the worker | The released worker is an unsigned Bun binary; the guide tells people to remove the quarantine mark | **Resolved for the new worker** once the owner supplies the credentials (R18): Developer ID signature, notarization, stapling, checksums. Until then it is *carried*: the release is marked unsigned and the guide no longer suggests the workaround. Not resolved for the old worker, which is not signed in its remaining life — say so when closing |
| #39 pin the Bun version / show it in `--version` | `setup-bun` takes the latest Bun; the worker's `--version` does not say what built it | **Moot for the new worker**: the Rust toolchain is pinned in `rust-toolchain.toml` and `--version` prints version, commit, toolchain and target (inventory Δ1). **Carried, narrowed to the server and the old worker** for as long as they are built with Bun |
| #34 a worker test is flaky | A test of the old worker depending on real time | **Not fixed by this feature** in `worker/`; it stays open until the old worker is removed, and that removal closes it. The new engine's tests use a paused clock and no real sleeping (R7), which is the lesson carried over; a flaky Rust test is a defect, not something to retry |
| #36 shutdown is delayed by an in-flight docker command | `stopAll` and the loop await container-engine commands that are under way | **Resolved in the new engine** as documented change Δ2 (FR-048): commands not belonging to an active runner are cancelled on stop |
| #37 re-measure isolation when the engine changes | `isolation.json` is about "this Mac", not about the engine it was measured on | **Resolved** as Δ3 (FR-032, FR-048) |
| #38 sweep probe networks at start | `sweepProbes` runs only before a measurement | **Resolved** as Δ4 (FR-048) |

Fixing #36–#38 in the rewrite is a deliberate, listed exception to "preserve behaviour": each is a few lines in code that is being written anyway, each has a test, and none touches what the parity checks measure. If the owner would rather keep the rewrite strictly behaviour-identical, the three become issues carried over unchanged and the three Δ rows are dropped — nothing else depends on them.

## R22 — Deferred work to file as issues

To be filed by the owner; nothing was filed. Titles are suggestions.

| # | Title | One line |
| --- | --- | --- |
| D-1 | Run jobs on a Windows machine | Decide Linux containers (WSL 2) versus Windows jobs, x64 versus ARM64, how architecture is measured there, and what the server may offer such a machine; then implement |
| D-2 | Linux desktop interface for the worker | Build and package the interface for Linux (tray backends, GTK dependency); the engine already runs there for tests |
| D-3 | Automatic updates for the worker app | Update check, signature verification and a channel; deliberately absent from 007 (supersedes #29 for the app) |
| D-4 | Remove the old TypeScript worker | After 007's report says qualified: delete `worker/`, drop it from releases, re-point the server suites that use it as a driver (inventory section P), remove take-over and rollback, close #34 |
| D-5 | Read the Keychain through the Security framework | Replace the `/usr/bin/security` implementation with a native one and decide how the existing item's access list is migrated; only after D-4 |
| D-6 | Adopt `SMAppService` for start at login | Register the agents from the bundle instead of writing property lists; needs a signed build and D-4 |
| D-7 | Native wake notification | Use the system's sleep/wake notifications instead of, or beside, the clock comparison, if E-12 or the live sleep checks show the clocks are not enough |
| D-8 | Dashboard: pause a machine remotely | A dashboard control for the machine's pause was rejected in 007; file only if wanted |
| D-9 | Re-point 005's worker tasks at the Rust engine | 005's plan and tasks name `worker/*.ts`; rewrite those paths and task wording for `app/crates/…` before 005 is implemented |
| D-10 | Accessibility follow-ups for the window | Whatever E-07 records as not good enough in egui's window |
| D-11 | Narrow #39 to the server | Pin Bun for the server image and the old worker; the new worker pins Rust |
| D-12 | System notifications from the app | Tell the owner about lost contact, a hold or an interrupted job without opening the menu (extends #30) |
| D-13 | Universal or Intel builds | Only if a use appears; today an Intel Mac is refused by measurement |
| D-14 | Move Mac signing off the Mac runner | Sign and notarize with `rcodesign` on Linux to cut macOS CI minutes, once the pipeline is proven |

## R23 — What this changes in 002–004

Nothing in `specs/002-*`, `specs/003-*` or `specs/004-*` is edited.

| Earlier decision | Change |
| --- | --- |
| 002/004 cli: "one self-contained executable for macOS on Apple Silicon" | Still one executable for the engine and command line; the interface is a second program in the same app (**Changes 004**) |
| 004 cli: `service install` points the agent at "this executable's absolute path" | Unchanged in rule; in practice the path is inside the installed app (inventory Δ5) |
| 003: the machine reports only its local maximum | It also reports whether its owner has paused it (R16) (**Changes 003**, additive) |
| 002–004 api: the poll answer carries one command | It may also carry `summary` and `pauseAcknowledged` (R16) (additive) |
| 004: the old worker's stop waits for an in-flight command; isolation is per Mac; probes swept before a measurement | Δ2, Δ3, Δ4 |
| 004 Out of scope: "signing or notarising the worker binary" | In scope here (R18) |
| `docs/mac-worker.md`: remove the quarantine mark if it refuses to run | Removed (FR-066) |

## R24 — Open questions the gate answers

Collected from above; each is a row of [evidence/library-evaluation.md](./evidence/library-evaluation.md).

E-01 no Dock icon · E-02 the tray item, its menu and live updates while the window is hidden · E-03 window open, close, reopen, front · E-04 light and dark · E-05 several displays · E-06 interface across sleep and wake · E-07 accessibility · E-08 idle cost · E-09 reading the existing Keychain item without a question · E-10 old and new exclude each other · E-11 the login service with the new program (kill, adopt, background-item notice) · E-12 the clocks across a sleep · E-13 App Translocation · E-14 hardened runtime with no entitlements · E-15 a locally built app runs without Gatekeeper · E-16 socket path and peer check · E-17 cost of measuring busy.
