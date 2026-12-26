# Evaluation before building (the gate)

> **Summary: NOT CARRIED OUT.** Every item reads **PENDING**. Nothing about macOS in this feature's design has been observed. No task of [tasks.md](../tasks.md) marked with a gate item may start until that item has a result and a decision (spec FR-070 to FR-072); §4 lists them.

**Who**: a person with an Apple Silicon Mac paired with the 0.4.0 worker, a second display, and about half a day. **With what**: the evaluation spike (`app/spikes/evaluation/`, tasks T008–T010) — a throw-away menu bar app with the candidate libraries and a throw-away engine — not product code. **Procedure**: [quickstart.md](../quickstart.md) section B.

Status values: `GO` · `NO-GO` (the design changes: say how) · `GO WITH LIMITS` (say which) · `PENDING`.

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

Screenshots (menu bar only, no window content with identifiers), `top` / `powermetrics` excerpts and the spike's own output go in `evidence/evaluation/`. Run `bun scripts/scan-evidence.ts specs/007-worker-menu-bar-app/evidence` before committing.
