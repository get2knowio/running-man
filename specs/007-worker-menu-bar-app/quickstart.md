# Quickstart: validating the worker as a menu bar app

Three parts. **A** runs anywhere and is simulated. **B** is the evaluation that must happen on a real Mac *before* the interface, the take-over and the packaging are built. **C** is the live qualification of the finished app. B and C have not been carried out; nothing here was run where this was written.

## A. Automated (no GitHub, no Mac) — *simulated*

```sh
bun install --frozen-lockfile
bun tsc --noEmit && bun test                       # server, shared, old worker, fixtures --check, vectors --check,
                                                   # inventory, platform boundary, docs check, pause suite
(cd app && cargo fmt --check \
        && cargo clippy --locked -- -D warnings \
        && cargo test --locked)                    # protocol, platform, engine, cli, test kit
(cd app && cargo build --locked -p rm-cli -p rm-testing) && bun test tests/e2e-engine
bun scripts/scan-evidence.ts specs/*/evidence
(cd frontend && bun run build && bun run lint && bun run test)
```

On a Mac additionally: `(cd app && cargo test --locked --workspace)` (includes the interface crate). On Windows: `cargo build --locked --workspace && cargo test --locked --workspace`.

What it shows: the logic matches the design, the two languages agree on every recorded exchange and shared decision, the command line matches 0.4.0's, and no credential reaches any sink the tests can see. What it does not show: anything macOS, launchd, the Keychain, a display, a real container engine or Gatekeeper does.

To regenerate fixtures after an intended protocol change: `bun scripts/protocol-fixtures.ts && bun scripts/protocol-vectors.ts`, review the diff, then make the Rust tests pass.

## B. Evaluation before building — **LIVE VALIDATION PENDING**

Record in [evidence/library-evaluation.md](./evidence/library-evaluation.md) (§6 there is the sheet to fill in). The procedures below were written and tested with fakes on Linux. **None of them has been run on a Mac**; the macOS-only parts of the spike were type-checked for `aarch64-apple-darwin` but never executed before the first CI run. If a command here does not behave as described, that is a finding: record it, do not work around it.

**The tester** is a person or an assistant session on an Apple Silicon Mac that has a checkout of this branch, the 0.4.0 worker paired and its login service installed, and a container engine. Rust is needed only for way 1 below.

### B.0 Ground rules

1. **The installed 0.4.0 worker is not part of the experiment.** Its pairing (`~/.config/running-man/worker.json`), its Keychain item, its login item (`io.get2know.running-man.worker`) and any running job are left exactly as they are by every step except B.11 (E-11), which is separate, optional, refuses to start while a job runs, and has a one-command undo.
2. **Never run the old worker's `pair`, `unpair`, `cleanup`, `service install|uninstall` or `update` as part of this gate**, with any `HOME`.
3. **Nothing here asks you to lower any macOS protection.** If macOS declines to open or run something, write down its words and stop that step: the refusal is the observation. Listing a file's attributes (`xattr -l`) and inspecting a signature (`codesign -dv`, `spctl --assess`) are read-only and are used below; nothing is ever removed or switched off.
4. **The credential**: the spike prints its length and the first eight hex digits of its SHA-256, never the value. Do not run `security find-generic-password … -w` by hand; it prints the value into your terminal and, for an assistant session, into a transcript.
5. **Sleep** is needed only by B.6 (E-06) and B.12b (the full E-12). They are marked **[SLEEP]**, are done last, and may be declined: record `PENDING — declined` and what then rests on simulation. Everything else runs with the Mac awake.
6. Steps marked **[EYES]** need a person looking at the screen (or a screenshot); **[HANDS]** need a person at the Mac (plugging a display, VoiceOver, a system setting). An assistant session leaves those to the owner and records who did them.

What each step touches, at a glance:

| Step | Item | Safe while the 0.4.0 service is running, also during a job? | Changes | Undo |
| --- | --- | --- | --- | --- |
| B.1–B.5, B.7, B.8 | E-01–E-05, E-07, E-08 | Yes | a menu bar item while the app runs; `~/.running-man-evaluation/eval-app.log` | Quit from its menu; `eval-engine cleanup` |
| B.6 **[SLEEP]** | E-06 | **No, not during a job**: sleeping the Mac interrupts whatever runs on it. Between jobs it is what the worker's own recovery is designed for | sleeps the Mac | wake it |
| B.9 | E-09 | Yes. Reads only. `--as-launch-agent` loads a one-shot agent under the spike's own label and removes it. `--direct` may raise a dialog: answer **Deny** | nothing kept | `eval-engine cleanup` removes a leftover agent |
| B.10 | E-10 | Yes. Part A tries the real lock once and is refused. Parts B and C use a scratch home directory | a scratch directory | delete the scratch directory |
| B.11 **optional** | E-11 | **No.** It stops the 0.4.0 service; the Mac takes no jobs until restored. It refuses to start while a job runs | the login item's file (saved first, byte for byte) | `eval-engine service-trial --restore` |
| B.12a | E-12 (part) | Yes. Reads two clocks | nothing | — |
| B.12b **[SLEEP]** | E-12 | as B.6 | sleeps the Mac | wake it |
| B.13–B.15 | E-13–E-15 | Yes | a mounted disk image; a copy of the evaluation app in `/Applications` | `hdiutil detach`; delete that one copy |
| B.16 | E-16 | Yes. Creates `evaluation.sock` beside the worker's files and removes it; touches no other file there | nothing kept | `eval-engine cleanup` removes a leftover socket |
| B.17 | E-17 | Yes. Runs `docker top` (read-only) on the runner containers that are running, or on idle containers of its own | its own containers, removed at the end | `eval-engine cleanup` |

### B.1 Getting the build

Two supported ways. Record which was used.

**Way 1 — build it on this Mac** (needs Rust: `rustup` reads `app/rust-toolchain.toml`). A program built on the Mac was not downloaded.

```sh
cd app/spikes/evaluation
RM_EVAL_COMMIT="$(git rev-parse HEAD)" cargo build --release --locked
./bundle.sh                               # → dist/Running Man Evaluation.app   (ad-hoc signature)
./bundle.sh --runtime --out dist-runtime  # → the same with the hardened runtime, for B.14
./make-dmg.sh                             # → dist/Running-Man-Evaluation-UNSIGNED.dmg, .zip, SHA256SUMS
E="$PWD/target/release/eval-engine"
APP="$PWD/dist/Running Man Evaluation.app"
APP_RT="$PWD/dist-runtime/Running Man Evaluation.app"
```

**Way 2 — the build CI made for this branch** (no Rust). The `evaluation` job of the `Test` workflow uploads one artefact, `running-man-evaluation-UNSIGNED-macos-arm64`.

```sh
gh run list --workflow Test --branch "$(git branch --show-current)" --limit 5     # pick the newest successful run's id
mkdir -p ~/rm-evaluation && cd ~/rm-evaluation
gh run download <run-id> -n running-man-evaluation-UNSIGNED-macos-arm64 -D .
shasum -a 256 -c SHA256SUMS                                                       # every line must say OK
mkdir plain runtime
ditto -x -k Running-Man-Evaluation-UNSIGNED.zip plain
ditto -x -k Running-Man-Evaluation-hardened-runtime-UNSIGNED.zip runtime
APP="$PWD/plain/Running Man Evaluation.app"
APP_RT="$PWD/runtime/Running Man Evaluation.app"
E="$APP/Contents/MacOS/eval-engine"
xattr -l "$APP"                                                                   # read-only: record what it lists (possibly nothing)
```

Everything in that artefact is **UNSIGNED**: ad-hoc signatures that name no developer, not notarized, built from this pull request's commit. It is for the owner's own Mac and nobody else's. If macOS declines to run any part of it, record the words and use way 1 for the rest of the gate.

> What Apple says about software that is not notarized: since macOS Sequoia it cannot be opened by Control-clicking; "they'll need to visit System Settings > Privacy & Security to review security information for software before allowing it to run" ([Apple Developer news, 6 August 2024](https://developer.apple.com/news/?id=saqachfa), fetched 2026-12-26; Apple's user-facing page is [Safely open apps on your Mac](https://support.apple.com/102445), which could not be fetched where this was written and is cited from a search summary only). That review is the owner's decision about their own Mac. **This guide never asks for it and no step needs it** (spec FR-066): way 1 covers every item, and a refusal of a downloaded copy is itself the result B.13 and B.15 are looking for.

Then, for §1 of the record:

```sh
"$E" environment        # model, chip, macOS, docker, the worker's login item and version, the spike's commit — reads only
"$E" help
```

### B.2 How the app reports

`eval-app` (inside the bundle: `Contents/MacOS/Running Man Evaluation`) writes every observation, time-stamped, to **`~/.running-man-evaluation/eval-app.log`**, and to standard output when started from a terminal. Read results there:

```sh
open -n "$APP"                                   # as a user would; add options after --args
tail -f ~/.running-man-evaluation/eval-app.log
```

It shows no real state and talks to nothing: it cycles the eight indicator states every 5 s. Its menu has *Open Window*, *Hide Window*, *Write Down What Is Observed*, *Measure Idle Cost* (1 or 10 minutes), *Stop or Resume Changing State*, *Quit Evaluation*. Options: `"$APP/Contents/MacOS/Running Man Evaluation" --help`. Quit it between steps unless a step says otherwise.

### B.3 The interface items

**1. E-01 — no Dock icon, not in the application switcher.** **[EYES]** for the visual half.
- Do: `open -n "$APP"`; watch the Dock and Cmd-Tab at launch; choose *Open Window*, look again; close the window with its red button, look again. Then once outside a bundle (way 1 only): `./target/release/eval-app --show`.
- Read: the log line `activation policy: accessory`; `inside an app bundle: yes` (bundle) / `no` (bare).
- Record: the activation policy line for both runs; whether an icon appeared in the Dock or the switcher at any moment, even briefly (a person's statement, or "not looked at"). Also whether the window flashed on screen at launch: `eframe` shows its window after the first painted frame and the spike hides it at once; whether that is visible is not known.

**2. E-02 — the item changes while the window is hidden; menu choices arrive.**
- Do: leave the app running with the window hidden for one full cycle (40 s). Choose *Write Down What Is Observed* from the menu.
- Read: eight lines `state n of 8 … drawn N ms after the background thread asked; window hidden`; then `OBSERVED NOW:` with `menu choices received 1` or more.
- Record: the largest `N ms` of the eight; whether the glyph and the menu's first line visibly changed each time **[EYES]**; whether the menu choice arrived.

**3. E-03 — the window opens in front, closing hides, 20 times.**
- Do, by itself: `open -n "$APP" --args --reopen 20 --quit-after` (about 45 s). Then by hand **[EYES]**: open from the menu and close with the red button a few times.
- Read: twenty lines `window opened, look n: has the keyboard focus: … ; covered or not on screen: …` and the line `OPENED 20 times; had the keyboard focus a moment later: K of 20`; after a red-button close, `window hidden by its close button … the app goes on`.
- Record: `K of 20`; whether the item stayed in the menu bar after every close; anything said as `not reported`.

**4. E-04 — light, dark, tinted wallpaper, Reduce transparency, highlighted.** **[EYES] [HANDS]** — the owner changes the appearance in System Settings; nothing is changed by the spike.
- Do: `open -n "$APP" --args --cycle 3`. For each of: light; dark; a strongly tinted wallpaper; Reduce transparency on; the menu held open — take one screenshot of the menu bar per state (`screencapture -R` with the rectangle from the log line `the item on screen (x, y, width, height in pixels)`, or a person's screenshot), and a greyscale copy (`sips -s format png -s formatOptions best --matchTo '/System/Library/ColorSync/Profiles/Generic Gray Profile.icc' in.png --out grey.png`).
- Read: a new line `appearance of the menu bar item: …` each time the appearance changes.
- Record: the appearance names logged; for each setting, whether all eight glyphs are legible and told apart, also in grey. Put the settings back as they were.

**5. E-05 — several displays.** **[HANDS]**
- Do: with the app running, attach a second display; open the window, move it there, unplug the display, choose *Open Window*. If the owner agrees to log out for it: repeat with "Displays have separate Spaces" switched the other way, and switch it back afterwards.
- Read: `displays attached: 2` then `1`; `displays have separate Spaces: true|false`.
- Record: the logged lines; whether the item was on each menu bar; whether the window reappeared on the remaining display.

**6. E-06 — sleep and wake. [SLEEP]** — optional, last, never during a job. See B.5.

**7. E-07 — VoiceOver and keyboard.** **[HANDS] [EYES]**
- Do: `open -n "$APP" --args --no-cycle --state needs_you --show`. VoiceOver on (Cmd-F5); move to the status item (VO-M twice); open the menu and walk every item; in the window walk every control, move the slider, tick the checkbox, press the buttons; then VoiceOver off and the same by keyboard only.
- Read: `window: the slider was moved from 2 to …`, `window: word beside the glyph on` — proof the controls were operated.
- Record: the exact words spoken for the status item (expected: the state in words, "Needs you: the container engine is not answering"), for each menu item, for each control; anything unnamed or unreachable.

**8. E-08 — cost when idle.** Twenty minutes, unattended; leave the Mac alone meanwhile.
- Do:
  ```sh
  open -n -W "$APP" --args --no-cycle --measure 600 --quit-after            # window hidden
  open -n -W "$APP" --args --no-cycle --show --measure 600 --quit-after     # window open, untouched
  ```
  Optionally, beside each: `top -l 600 -s 1 -pid "$(pgrep -f 'Running Man Evaluation')" -stats pid,cpu,idlew,mem > top-hidden.txt`. If the hidden figure is poor and way 1 was used: rebuild with `cargo build --release --locked --features wgpu` and repeat with `--renderer wgpu`.
- Read: `MEASURED over 600.0 s — window hidden, not changing state` and its five lines (processor time and % of one core; times it gave up the processor per second; largest resident size; how often the app's logic ran and the window was painted).
- Record: both blocks verbatim; `top`'s average `%CPU` and `IDLEW` if taken; the renderer.

### B.4 What the design assumes about macOS

**9. E-09 — the existing Keychain item is readable without any question.** The important one. Reads only.
- Do, each from a normal Terminal session of the logged-in user:
  ```sh
  "$E" read-credential                         # as 0.4.0 does: /usr/bin/security find-generic-password
  "$E" read-credential --as-launch-agent       # the same read from a one-shot login agent (own label; removed afterwards)
  "$APP/Contents/MacOS/eval-engine" read-credential                    # the copy signed by bundle.sh
  "$APP/Contents/MacOS/eval-engine" read-credential --as-launch-agent
  codesign -dv "$E" 2>&1 | grep -E 'Signature|flags'                   # read-only: what kind of signature each copy has
  ```
  If Remote Login is **already** on: `ssh localhost "'$E' read-credential"`. Do not switch it on for this.
  For the record only, last: `"$E" read-credential --direct` — the Security-framework read the design does **not** use. It may make macOS ask on screen whether this program may use the item: write down the words and choose **Deny**. Never *Always Allow*: that would change the item's access list. An assistant session with nobody at the screen skips `--direct`.
- Read: `read: yes — length N, SHA-256 begins xxxxxxxx` and `RESULT: read`, or `RESULT: not read` with `security`'s exit code and own words; `took: N ms`; for the agent, the block `What the agent wrote:`.
- Record: for each context — result, exit code, how long `security` took, whether any dialog appeared (and its exact words); that length and hash prefix are the same in all contexts. Never the value.

**10. E-10 — old and new exclude each other.** No service is stopped.
- Part A, the real lock, while the 0.4.0 service is running: `"$E" lock`. Expected `RESULT: refused — another process holds the lock`. (If the service is *not* running it says `acquired` and releases at once; that is not this test.)
- Part B, the other direction, in a scratch home so that the real worker is not involved:
  ```sh
  S="$(mktemp -d)"
  "$E" lock --hold --home "$S" --fake-pairing            # terminal 1: holds; prints its pid
  HOME="$S" running-man-worker run; echo "exit $?"       # terminal 2: the old worker. Expected: "… is already running on this Mac.", exit 2
  "$E" lock --home "$S"                                  # expected: RESULT: refused
  ```
- Part C, no stale lock: `kill -9 <pid of terminal 1>`, then again `HOME="$S" running-man-worker run; echo "exit $?"` and `"$E" lock --home "$S"`. Expected: the old worker gets **past** the lock and stops at the next thing it needs — the fake pairing has no Keychain item — with "The credential is not readable from the login Keychain…", exit 1, without contacting any server; the spike's `lock` says `acquired`.
- Undo: `rm -r "$S"`.
- Record: the three results with exit codes and the old worker's exact messages. Only `run` is ever used with the scratch home (ground rule 2).

**11. E-11 — the login service with a new program.** **Optional and disruptive: it stops the 0.4.0 service.** Do it only with the owner's explicit go-ahead, when no job is running, and stay until it is restored. If declined: `PENDING — declined`; T049 and T059 then rest on simulation.
- Do:
  ```sh
  "$E" service-trial                                   # the plan and the measurements; changes nothing
  "$E" service-trial --stop-the-installed-worker       # refuses if a job is running or cannot be ruled out
  "$E" service-trial --status                          # the stand-in's pid; the container rm-evaluation-child
  kill -9 <that pid>
  "$E" service-trial --status                          # a new pid; the line saying the container outlived the old one
  "$E" service-trial --restore                         # the worker's login item back, byte for byte, and loaded
  running-man-worker status                            # and the dashboard: in contact again
  ```
  The stand-in sleeps in the runner image already on the Mac (`--image <ref>` to name another local image; nothing is pulled). Keep the spike's executable where it is until `--restore` is done.
- Read: `Saved the worker's login item (… bytes, SHA-256 …)`; in `--status`, `what the stand-in engine wrote`; after `--restore`, `the worker's login item is back, byte for byte: yes` and `RESULT: restored`.
- Record: both pids; whether launchd restarted it and how soon; whether the container survived the kill; the exact words of any "background items" notification macOS showed **[EYES]**; that the restore said `yes` and the worker is in contact.
- If anything goes wrong at any point: `"$E" service-trial --restore`. The saved copy is kept until a restore has succeeded, and `cleanup` refuses to delete it.

**12. E-12 — the clocks across a sleep.**
- Part a, no sleep needed: `"$E" clocks --since-boot`, and `pmset -g log | grep -E ' (Sleep|Wake) ' | tail -20` (read-only). It reads the system's clock that counts through sleep and the one that stops, once. Record `apart` and whether it matches the sleeps the system lists since boot. Zero on a Mac that has not slept shows nothing.
- Part b **[SLEEP]**: see B.5.

**13. E-13 — where the app thinks it runs.**
- Do: mount the image and run from it, then from a copy in Applications (which also serves B.15):
  ```sh
  hdiutil attach dist/Running-Man-Evaluation-UNSIGNED.dmg          # way 2: the .dmg in ~/rm-evaluation
  open -n -W "/Volumes/Running Man Evaluation UNSIGNED/Running Man Evaluation.app" --args --reopen 1 --quit-after
  hdiutil detach "/Volumes/Running Man Evaluation UNSIGNED"
  ```
  Optional, **owner only**: download the artefact with a browser from the pull request's checks page, so that it carries whatever a browser download carries, and open the app from Downloads by double-click. If macOS declines: write down its words; that is the result. Do not go further (ground rule 3).
- Read: the five lines after `eval-app started`: `this program: …`, `path is a translocated copy (contains /AppTranslocation/): …`, `path is on a mounted volume (starts with /Volumes/): …`, `path is under an Applications folder: …`.
- Record: those lines for each place it was run from; for a browser download, `xattr -l` of the downloaded file (read-only) and what macOS did.

**14. E-14 — hardened runtime with no entitlements.**
- Do, with the copy signed `--options runtime`:
  ```sh
  codesign -dv "$APP_RT" 2>&1 | grep flags                              # expected to show "runtime"
  R="$APP_RT/Contents/MacOS/eval-engine"
  "$R" environment                                                      # runs sysctl, sw_vers, docker, launchctl
  "$R" read-credential                                                  # runs /usr/bin/security
  "$R" top-trial --own-containers 1 --seconds 20 --every 5              # runs docker run / top / rm
  open -n -W "$APP_RT" --args --show --reopen 2 --quit-after            # the window and the status item
  ```
- Record: the `flags` line; whether each command worked as it did without the hardened runtime; the window's `OPENED 2 times` line.

**15. E-15 — a locally built app runs with default settings.** Way 1 only (for a way 2 copy, record instead what B.1 and B.13 showed).
- Do: `ditto "$APP" "/Applications/Running Man Evaluation.app"`, then double-click it in Finder **[EYES]** or `open -n "/Applications/Running Man Evaluation.app"`.
- Read: `path is under an Applications folder: yes`, `translocated copy: no`.
- Record: whether it opened with no warning at all; `spctl --assess --type execute -v "/Applications/Running Man Evaluation.app"` (read-only; expected to say rejected for an ad-hoc signature — record its words).
- Undo: quit it; `rm -r "/Applications/Running Man Evaluation.app"` (that one bundle only).

**16. E-16 — the local socket.**
- Do: `"$E" socket-trial`.
- Read: the path and its length against the limit of 103 bytes; `mode of the directory: 700`; `mode of the socket: 600`; `the other end is the same user: yes`; `removed: … (gone)`.
- Optional, **owner only**, needs a second account and a copy of the executable that account can run (for example in `/Users/Shared`): `"$E" socket-trial --hold` in one terminal; `sudo -u <other> /Users/Shared/eval-engine socket-connect <path>` in another; expected `RESULT: refused`. Ctrl-C the first; remove the copy.
- Record: every line; for the second account, the refusal's words or "not done".

**17. E-17 — the cost of measuring "busy".** Ten minutes.
- Do: while runner containers are running (idle ones are enough): `"$E" top-trial --seconds 600 --every 5` — it only reads them. Or, with none running or to leave the real ones alone: `"$E" top-trial --seconds 600 --every 5 --own-containers 2`.
- Read: `calls: N (0 failed)`; `each call took: least … median … most …`; `answers that showed a job`; processor time of the `docker` client processes; `containers still running afterwards: n of n`.
- Record: those lines; the container engine's own CPU for the same minutes from Activity Monitor **[EYES]**, or "not looked at".

### B.5 The two sleep items — optional, last **[SLEEP]**

Only with the owner's go-ahead, only when no job is running (`running-man-worker status`). One two-minute sleep serves both items; the other two sleeps of E-06 are extra.

```sh
open -n "$APP"                                     # window hidden, cycling
"$E" clocks --seconds 900 | tee clocks.txt         # in a terminal; then put the Mac to sleep for about two minutes (Apple menu › Sleep) and wake it
```

- **E-12**, read in `clocks.txt`: a line `SLEPT …` naming how long, written by the product's own wake detection, and the lines before and after it (`wall +… ms  awake +… ms  apart … ms`). Record them; expected: the wall clock about 120 s ahead of the awake clock, noticed at the first look after waking.
- **E-06**, read in `eval-app.log`: `WOKE: the clocks say this Mac slept about … s`, followed by further `state n of 8 … drawn …` lines. Record: seconds from waking to the first new state line; whether the item was present and its menu worked **[EYES]**; then choose *Open Window* and use it.
- Extra, if the owner wishes: the same with the window open (`--show`), and on battery with the lid closed.

### B.6 Afterwards

```sh
"$E" service-trial --status        # must say: saved copy … waiting to be restored: no
"$E" cleanup                       # removes the evaluation's agent, containers, socket and ~/.running-man-evaluation; refuses before a restore
running-man-worker status          # the 0.4.0 worker: as it was
```

Copy `eval-app.log` and the outputs you kept into `evidence/evaluation/` **before** `cleanup`. Then: delete the copy in `/Applications` (B.15), the scratch directory (B.10), `~/rm-evaluation` (way 2). Fill in every row and decision of the record; run `bun scripts/scan-evidence.ts specs/007-worker-menu-bar-app/evidence`; commit. Deleting the spike and the `evaluation` CI job is task T011's last step, after the decisions.

A `NO-GO` changes the plan before the dependent phase starts; it is a result, not a failure of the evaluation.

## C. Live qualification — **LIVE VALIDATION PENDING**

Record in [evidence/qualification-report.md](./evidence/qualification-report.md). One to two days, because the parity checks are done twice.

**Needs**: everything 004's qualification needs (an Apple Silicon Mac, a GitHub App, a private repository with the proof and long-running workflows of 002–004, the server of the release under test), with the **old worker of the same release installed and paired**; the app of the same release (signed, or built on that Mac); a second terminal over SSH.

### Part 1 — Baseline with the old worker

1. Record §1 of the report. Start the server export clock.
2. Run the parity checks P-01 to P-17 with the old worker, following 003's quickstart B and 004's quickstart B for each row. Record results in the "Old" column. Sleep rows the owner declines are `BLOCKED` in both columns.
3. Leave the machine with local maximum 2 and — for L-01 — one undelivered outcome: stop the server, let a runner end, start the server only after the take-over.

### Part 2 — Take-over

4. **L-01**: install the app (drag to Applications; never override a warning — if the unsigned download will not open, use the locally built app and record L-19). Open it; accept the take-over. Time it. Check the dashboard: same host, new version, limit 2, the waiting outcome delivered. Note every dialog.
5. **L-08**: try to start the old worker and a second engine by hand.
6. **L-16**, **L-15**: versions in four places; log out and in; reboot.

### Part 3 — The app

7. **L-02**: ten jobs; a screen recording of the menu bar with a clock, or timestamps from `status --json` polled once a second alongside.
8. **L-03**, **L-18**: the window — limit changes with the dashboard open beside it; checks compared with `running-man-worker check`; runners and job links; outcomes after a restart; log.
9. **L-04**, **L-05**: one ten-minute job; close the window ten times; `kill -9` the interface ten times, reopening it; record container id and engine pid before and after.
10. **L-06**: capacity 2, one job running: Quit → read the dialog (screenshot) → menu bar item only → verify; reopen; Quit → stop the worker → verify the dashboard.
11. **L-07**: the four combinations, then disconnect the network, pause, reconnect. At each step read the menu, `status`, and the dashboard.
12. **L-13**, **L-14**: screenshots of the eight states (use `--demo-state` of the interface, which draws a state without an engine), greyscale; VoiceOver; ten idle minutes.
13. **L-10**: over SSH, with the interface quit: the whole command line, exit codes noted.
14. **L-09**, **L-17**: the scans — logs, state directory, `ps` sampling during a launch (`while true; do ps -axww -o command; sleep 1; done > ps.txt`), a socket recording (`running-man-worker status --json` once a second plus the test client's `--record`), network connections (`nettop` or `lsof -i` sampled).

### Part 4 — Parity with the new worker

15. Run P-01 to P-17 again. Record in the "New" column. Compare row by row; list every difference in §5.

### Part 5 — The way back, and signing

16. **L-11**: with a job running, `rollback` must refuse; pause, then `rollback` must warn; resume, wait, `rollback`. Time it. Old worker in contact; then take over again to leave the machine on the new worker.
17. **L-12** (only with a signed release): on a Mac — ideally another one — with default settings, download with a browser, open. `spctl --assess`, `stapler validate`, `codesign -d`. If no signed release exists: record `BLOCKED` with the reason.
18. Save exports and excerpts; run the evidence scan; fill in the report and its summary.

## Spot checks

| Question | Command |
| --- | --- |
| Which worker is this machine running? | `launchctl print gui/$(id -u)/io.get2know.running-man.worker \| grep program` |
| What does the engine think? | `running-man-worker status` (or `status --json`) |
| Is it paused, and does the server know? | `running-man-worker status \| grep Paused` |
| What would rollback restore? | `cat ~/.config/running-man/previous-worker.json` |
| Is the app signed and notarized? | `codesign -dv --verbose=4 "/Applications/Running Man.app"`; `spctl -a -vv "/Applications/Running Man.app"` |
| Is anything stale in the fixtures? | `bun scripts/protocol-fixtures.ts --check && bun scripts/protocol-vectors.ts --check` |
| Which behaviours are not yet covered? | `bun scripts/check-inventory.ts` |

## Status

- A: not run — no product code exists yet.
- B: **LIVE VALIDATION PENDING** — the gate; holds the tasks listed in the gate's decision table.
- C: **LIVE VALIDATION PENDING**; L-12 blocked until signing credentials exist.
