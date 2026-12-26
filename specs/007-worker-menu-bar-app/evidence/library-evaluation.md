# Evaluation before building (the gate)

> **Summary: NOT CARRIED OUT.** Every item reads **PENDING**. Nothing about macOS in this feature's design has been observed. No task of [tasks.md](../tasks.md) marked with a gate item may start until that item has a result and a decision (spec FR-070 to FR-072); §4 lists them.

**Who**: a person, or an assistant session with the owner at hand, on an Apple Silicon Mac paired with the 0.4.0 worker; a second display for E-05; about half a day. **With what**: the evaluation spike (`app/spikes/evaluation/`, tasks T008–T010) — a throw-away menu bar app with the candidate libraries and a throw-away engine — not product code. **Procedure**: [quickstart.md](../quickstart.md) section B.

Status values: `GO` · `NO-GO` (the design changes: say how) · `GO WITH LIMITS` (say which) · `PENDING`.

**What needs what** (the procedure marks each step): the Mac must **sleep** only for E-06 and the full E-12 — both optional, done last, never during a job; if declined they stay `PENDING — declined` and the tasks that depend on them rest on simulation. E-12 has a part that needs no sleep (one reading of the system's two clocks). **E-11 stops the installed 0.4.0 service** until it is restored and is likewise optional. E-01 (visual half), E-04, E-05 and E-07 need a person at the screen. Everything else is read from the spike's own output and leaves the 0.4.0 pairing, Keychain item, login item and jobs alone.

**The spike as delivered** (tasks T008–T010): tested with fakes on Linux; its macOS-only code type-checked for `aarch64-apple-darwin`; **never run on a Mac** by its authors. A step that does not behave as the procedure says is itself a finding for this record.

## 1. What was used

| Item | Value |
| --- | --- |
| Date | PENDING |
| Carried out by | PENDING |
| Mac model and chip | PENDING |
| macOS version(s) | PENDING |
| Displays | PENDING |
| Container engine and version | PENDING |
| Old worker version installed | PENDING |
| How the build was obtained (built on this Mac / the `evaluation` CI artefact, run id) | PENDING |
| Spike commit | PENDING |
| Crate versions (from `Cargo.lock`) | PENDING |
| Rust toolchain | PENDING |

## 2. The interface libraries (FR-070, first part)

| # | Question | How | Expected | Observed | Status |
| --- | --- | --- | --- | --- | --- |
| E-01 | No Dock icon, no entry in the application switcher — at launch, with the window open, after closing it | Launch the bundled spike (`LSUIElement` + accessory policy); watch the Dock and Cmd-Tab; repeat run outside a bundle | Never appears, not even briefly | PENDING | PENDING |
| E-02 | The menu bar item appears, its menu opens, items fire, and the icon and the menu's first line change **while the window is hidden** | Spike cycles the eight states every 5 s from a background thread | Every change shows within 1 s, window hidden or shown; menu choices arrive | PENDING | PENDING |
| E-03 | Window: open from the menu comes to the front; close hides; reopen works; 20 times | — | Always in front; process and item survive closing | PENDING | PENDING |
| E-04 | Light and dark menu bars; tinted wallpaper; "Reduce transparency"; highlighted (menu open) | Screenshot each of the eight glyphs in each | All eight legible and distinct in each; also in a greyscale copy | PENDING | PENDING |
| E-05 | Several displays | Second display attached, "Displays have separate Spaces" on and off; open the window on the second display, unplug it, open the window again | Item present on each menu bar the system shows; window reappears on a remaining display | PENDING | PENDING |
| E-06 | Sleep and wake | Sleep 2 min with the window hidden; again with it open; again with the lid closed on battery | After wake: item present and current within 15 s, menu works, window usable, no crash, no spin | PENDING | PENDING |
| E-07 | Accessibility | VoiceOver on: move to the status item, open the menu, walk every item; open the window, walk every control, change the limit, operate everything by keyboard only | State spoken in words; every menu item and control named and operable | PENDING | PENDING |
| E-08 | Cost when idle | 10 min window hidden, 10 min window open and untouched: average % CPU (`top -l` / Activity Monitor), idle wake-ups per second, memory footprint, energy impact; glow renderer, and wgpu if glow is poor | Hidden: < 1 % of one core averaged, wake-ups near zero. Record the figures either way | PENDING | PENDING |

**Decision for the menu bar part** (FR-071): PENDING — `tray-icon` / direct `NSStatusItem` through `objc2` (if E-02, E-04 or E-07 fail for the item).
**Decision for the window**: PENDING — egui (glow / wgpu) / limits recorded as issue D-10.

## 3. What the design assumes about macOS (FR-070, second part)

| # | Question | How | Expected | Observed | Status |
| --- | --- | --- | --- | --- | --- |
| E-09 | The new engine reads the **existing** Keychain item without any question | On the Mac paired with 0.4.0: run the spike engine's `read-credential` (it runs `/usr/bin/security find-generic-password … -w` and prints only the length) — from Terminal, from SSH, and as a LaunchAgent; unsigned build and ad-hoc signed build. Then, for the record only, the direct Security-framework read | No dialog, no password, exit 0, correct length, in all three contexts. (Direct read: record what happens; it is not used) | PENDING | PENDING |
| E-10 | Old and new exclude each other | Old worker running → spike engine `lock`; spike holding → old worker `run`; kill the holder → the other acquires | Second is refused both ways; no stale lock | PENDING | PENDING |
| E-11 | The login service with a new program | Install the spike engine under the **same label** with the same keys; start a container as its child; `kill -9` the engine | launchd restarts it; the container survives (`AbandonProcessGroup`); the "background item added" notice is recorded as shown, for unsigned and ad-hoc builds | PENDING | PENDING |
| E-12 | The clocks across a sleep | Spike prints wall and awake clocks every 5 s; sleep 2 min | Wall advances ~120 s more than awake; detected within 5 s of waking | PENDING | PENDING |
| E-13 | App Translocation | Download the spike `.dmg` with a browser; run from the image and from Downloads; print the executable's path | A randomised read-only path is reported; the stable-location rule refuses start at login there and accepts `/Applications` | PENDING | PENDING |
| E-14 | Hardened runtime with no entitlements | Sign the spike ad hoc with `--options runtime`; run the engine's child commands (`docker`, `/usr/bin/security`, `/bin/launchctl`) and open the window | All work | PENDING | PENDING |
| E-15 | A locally built app runs with default security settings | Build on the Mac, copy to Applications, open | Opens with no warning to override | PENDING | PENDING |
| E-16 | The local socket | Create it in `~/.config/running-man/`; connect; read the peer's user id; try from a second account | Works; peer id correct; second account cannot connect; path within the system's limit | PENDING | PENDING |
| E-17 | Cost of measuring "busy" | `docker top` every 5 s for two running containers for 10 min | Negligible CPU; no effect on the containers | PENDING | PENDING |

## 4. Decisions

| Part of the plan | Tasks held until decided | Depends on | Decision |
| --- | --- | --- | --- |
| Credential storage through `/usr/bin/security` | T030 | E-09 | PENDING |
| Run lock through SQLite | T032 | E-10 | PENDING |
| Wake detection by clocks | T038 | E-12 | PENDING |
| Login service unchanged | T049 | E-11 | PENDING |
| Take-over, rollback, stable-location rule | T059 | E-11, E-13 | PENDING |
| Local socket | T066 | E-16 | PENDING |
| Busy measurement | T085 | E-17 | PENDING |
| Interface: menu bar item | T090 | E-01, E-02, E-04, E-05, E-06, E-07 | PENDING |
| Interface: app shell | T091 | E-01, E-03 | PENDING |
| Interface: window | T098 | E-03, E-07, E-08 | PENDING |
| Packaging | T101 | E-13, E-14 (E-15 for the unsigned guidance, T105) | PENDING |

## 5. Evidence

Screenshots (menu bar only, no window content with identifiers), `top` / `powermetrics` excerpts and the spike's own output (`eval-app.log`, each `eval-engine` run) go in `evidence/evaluation/`. The spike prints the credential's length and the first eight hex digits of its SHA-256, never its value; do not add output of any other tool that reads the Keychain. Run `bun scripts/scan-evidence.ts specs/007-worker-menu-bar-app/evidence` before committing.

## 6. Record sheet

One block per item, filled in from quickstart B. Copy the spike's lines verbatim; write `not done` or `declined` rather than leaving a field out. `By` is who observed it: the session's output, or a named person's eyes.

| # | Step | Needs | What to write down | Recorded | By |
| --- | --- | --- | --- | --- | --- |
| — | B.1 | — | `eval-engine environment` output; way 1 or way 2; for way 2 the `SHA256SUMS` check and `xattr -l` listing | PENDING | PENDING |
| E-01 | B.3 no. 1 | eyes | `activation policy:` line, bundled and bare; Dock / switcher: appeared at any moment? | PENDING | PENDING |
| E-02 | B.3 no. 2 | eyes for the visual half | largest `drawn N ms` of eight; menu choice arrived; glyph and first line seen to change | PENDING | PENDING |
| E-03 | B.3 no. 3 | — | `OPENED 20 times; had the keyboard focus a moment later: K of 20`; item survived every close | PENDING | PENDING |
| E-04 | B.3 no. 4 | eyes, hands | appearance names logged; per setting: eight legible and distinct, colour and grey; screenshot files | PENDING | PENDING |
| E-05 | B.3 no. 5 | hands, second display | `displays attached` / `separate Spaces` lines; item on each menu bar; window after unplugging | PENDING | PENDING |
| E-06 | B.5 | **sleep** (optional) | `WOKE:` line; seconds to the first new state line; menu and window usable; which of the three sleeps were done | PENDING | PENDING |
| E-07 | B.3 no. 7 | hands | words spoken for the item, each menu item, each control; keyboard-only result; the `window:` lines | PENDING | PENDING |
| E-08 | B.3 no. 8 | 20 min | both `MEASURED` blocks; `top` averages if taken; renderer | PENDING | PENDING |
| E-09 | B.4 no. 9 | — | per context (Terminal, launch agent, SSH if available; linker-signed and `codesign`-signed copy): result, exit code, `took`, dialogs; same length and hash prefix everywhere; `--direct`: what happened or `not done` | PENDING | PENDING |
| E-10 | B.4 no. 10 | — | part A result; part B the old worker's message and exit code; part C both results | PENDING | PENDING |
| E-11 | B.4 no. 11 | **stops the 0.4.0 service** (optional) | both pids; restart seen, and how soon; container survived; background-item notice's words; restore `byte for byte: yes`; worker in contact | PENDING | PENDING |
| E-12 | B.4 no. 12a; B.5 | part b: **sleep** (optional) | a: `apart` against `pmset -g log`. b: the `SLEPT:` line and its neighbours | PENDING | PENDING |
| E-13 | B.4 no. 13 | owner for the browser download | the four path lines per place run from; what macOS did with a browser download, or `not done` | PENDING | PENDING |
| E-14 | B.4 no. 14 | — | `flags` line; each child command worked; window opened | PENDING | PENDING |
| E-15 | B.4 no. 15 | eyes | opened with no warning: yes / no and the words; `spctl --assess` output | PENDING | PENDING |
| E-16 | B.4 no. 16 | owner for the second account | path length; both modes; same-user line; removed; second account refused, or `not done` | PENDING | PENDING |
| E-17 | B.4 no. 17 | 10 min | calls and failures; least / median / most; client processor time; containers still running; engine CPU from Activity Monitor | PENDING | PENDING |
| — | B.6 | — | `cleanup` output; `running-man-worker status` afterwards | PENDING | PENDING |
