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

Record in [evidence/library-evaluation.md](./evidence/library-evaluation.md). About half a day.

**Needs**: an Apple Silicon Mac that is paired with the 0.4.0 worker and has its login service installed (for E-09 to E-11 — if no such Mac exists, pair one with 0.4.0 first, following `docs/mac-worker.md` as released); a second display; Rust installed on the Mac; a container engine.

**Build the spike on the Mac** (so no download, no quarantine):

```sh
cd app/spikes/evaluation && cargo build --release && ./bundle.sh     # → target/Evaluation.app and target/release/eval-engine
```

1. **E-01 to E-03** — open `Evaluation.app`. Watch the Dock and Cmd-Tab. Let the item cycle its eight states with the window closed. Open, close and reopen the window twenty times from the menu.
2. **E-04** — switch appearance light/dark; set a strongly tinted wallpaper; toggle Reduce transparency. Screenshot the menu bar for each glyph; make greyscale copies.
3. **E-05** — attach the second display; toggle "Displays have separate Spaces" (needs log-out); move the window there, unplug, reopen.
4. **E-06** — sleep the Mac for two minutes three times (window hidden; window open; on battery with the lid closed). If the owner does not want this Mac put to sleep, record E-06 and E-12 as `PENDING — declined` and say what then rests on simulation.
5. **E-07** — VoiceOver (Cmd-F5): the status item, each menu item, each control of the window; then keyboard only.
6. **E-08** — `top -l 600 -s 1 -pid <pid> -stats cpu,idlew,mem` for ten minutes hidden and ten open; Activity Monitor's Energy tab; repeat with `--renderer wgpu` if the first is poor.
7. **E-09** — the important one:
   ```sh
   ./target/release/eval-engine read-credential            # from Terminal: prints "length <n>", exit 0, no dialog?
   ssh localhost "$PWD/target/release/eval-engine read-credential"
   ./target/release/eval-engine read-credential --as-launch-agent   # installs a one-shot agent under a spike label, prints its result
   codesign --force --sign - target/release/eval-engine && repeat the three
   ./target/release/eval-engine read-credential --direct   # for the record only: the Security framework read
   ```
   The spike prints only the length of what it read. Note every dialog exactly.
8. **E-10** — with the old worker's service running: `eval-engine lock` (must be refused). Stop the service; `eval-engine lock --hold` in one terminal; `running-man-worker run` (the old one) in another (must exit 2). Kill the holder with `kill -9`; the other must now start.
9. **E-11** — `eval-engine service-trial`: stops the old service, installs the spike under the same label with the same keys, starts a `sleep 600` container as its child, prints its own pid. `kill -9` it; check that launchd restarted it and `docker ps` still shows the container. Note the system's "background item" notification. `eval-engine service-trial --restore` puts the old service back; confirm the old worker is in contact.
10. **E-12** — `eval-engine clocks` during one of the sleeps of step 4.
11. **E-13 to E-15** — `./make-dmg.sh`; upload it somewhere private and download it with a browser (or use AirDrop from another Mac) so that it is quarantined; run from the image and from Downloads: the spike prints its own path. Do **not** override any warning: a refusal to open is the expected observation and is recorded as such. Then the locally built copy in Applications. Then the ad-hoc signature with `--options runtime`.
12. **E-16, E-17** — `eval-engine socket-trial` (and again from a second user account); `eval-engine top-trial` with two containers for ten minutes.
13. Fill in every row and the decisions. Scan the evidence. Commit. Delete the spike (task T011).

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
