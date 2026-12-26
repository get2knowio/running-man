# Contract: packaging, signing and release

**Spec**: FR-063 to FR-069 · **Research**: R18, R19

Nothing here has been run: there was no Mac and no Apple credential where this was written. Every command below is from Apple's documentation (fetched 2026-12-26) or from this repository's existing workflows; the pipeline is a gate item (E-14) and a live check (L-12).

## 1. What a release contains

Added to the existing release (the server image and its notes are unchanged):

| Artefact | Contents | Signed build | Without credentials |
| --- | --- | --- | --- |
| `Running-Man-<version>.dmg` | `Running Man.app`, a link to `/Applications` | Developer ID, hardened runtime, notarized, stapled | `Running-Man-<version>-UNSIGNED.dmg` (ad-hoc signed, not notarized) |
| `running-man-worker-<version>-darwin-arm64.zip` | the engine alone | Developer ID, hardened runtime, notarized (a bare executable cannot be stapled) | `…-UNSIGNED.zip` |
| `running-man-worker-darwin-arm64` | the **old** worker, as today, until it is removed (FR-059) | unsigned, as today | same |
| `SHA256SUMS` | one line per artefact above | | |

Release notes gain a "Mac app" section: which of the two states this release is in, the checksums' file, how to install, and — when unsigned — the owner's checklist (§6) and the two supported ways to use it (§7).

## 2. The bundle

```text
Running Man.app/
└── Contents/
    ├── Info.plist
    ├── MacOS/
    │   ├── Running Man            # the interface (CFBundleExecutable)
    │   └── running-man-worker     # the engine and command line
    └── Resources/
        └── AppIcon.icns
```

`Info.plist`: `CFBundleIdentifier` `io.get2know.running-man`; `CFBundleName` `Running Man`; `CFBundleShortVersionString` and `CFBundleVersion` = the version of record; `LSUIElement` true; `LSMinimumSystemVersion` (the lowest macOS the gate was run on; 13.0 unless the gate says otherwise); `NSHighResolutionCapable` true; `LSApplicationCategoryType` `public.app-category.developer-tools`. No usage-description keys: the app asks for no protected resource.

Architecture: `arm64` only. No entitlements file (hardened runtime with none).

For shell use the guide suggests one line the user may run: a symbolic link from `/usr/local/bin/running-man-worker` to the engine in the bundle. The app never writes outside the user's home by itself.

## 3. Build steps (the `mac` job)

1. `cargo build --release --locked --target aarch64-apple-darwin -p rm-cli -p rm-app`
2. `app/packaging/bundle.sh <version>` assembles the bundle from the two binaries, the `Info.plist` template and the icon.
3. Signing, inside-out, when credentials are present:
   ```sh
   codesign --force --options runtime --timestamp --sign "$IDENTITY" "Running Man.app/Contents/MacOS/running-man-worker"
   codesign --force --options runtime --timestamp --sign "$IDENTITY" "Running Man.app"
   ```
   Otherwise: `codesign --force --sign - "Running Man.app"` (ad hoc).
4. `hdiutil create -volname "Running Man" -srcfolder <staging> -ov -format UDZO <name>.dmg`; when signed, `codesign --timestamp --sign "$IDENTITY" <name>.dmg`.
5. When signed: `xcrun notarytool submit <name>.dmg --key … --key-id … --issuer … --wait`, then `xcrun stapler staple <name>.dmg`. The same `submit --wait` for the engine's zip (`ditto -c -k`), not stapled.
6. Verification — the job **fails** if credentials are present and any of these does not pass (FR-064):
   ```sh
   codesign --verify --deep --strict --verbose=2 "Running Man.app"
   codesign -d --verbose=4 "Running Man.app"            # must show flags=…runtime and the Developer ID authority
   xcrun stapler validate <name>.dmg
   spctl --assess --type open --context context:primary-signature -v <name>.dmg
   spctl --assess --type execute -v "Running Man.app"
   ```
7. `shasum -a 256` over every artefact → `SHA256SUMS`; upload with `gh release upload`.

The certificate is imported into a temporary keychain created for the job and deleted at its end; the `.p8` key is written to the runner's temporary directory and removed. Neither is echoed; the job runs with `set +x`.

## 4. Secrets the workflow reads

| Secret | What |
| --- | --- |
| `MACOS_CERTIFICATE_P12` | base64 of the Developer ID Application certificate with its private key |
| `MACOS_CERTIFICATE_PASSWORD` | the `.p12`'s password |
| `MACOS_NOTARY_KEY_P8` | base64 of the App Store Connect API key |
| `MACOS_NOTARY_KEY_ID`, `MACOS_NOTARY_ISSUER_ID` | its identifiers |

All five present → signed path. None present → unsigned path. Some present → the job fails with the names of the missing ones (a half-configured release must not silently ship unsigned).

These are release credentials of the project, held as repository secrets and used only by the release job. They are unrelated to the GitHub App credentials the server holds, and never reach the server, the engine or the app.

## 5. CI on every change

| Job | Runner | Does |
| --- | --- | --- |
| `test` (existing) | ubuntu | as today, plus `protocol-fixtures --check`, `protocol-vectors --check`, `check-inventory`, `check-platform-boundary`, `check-docs` (§7), version equality |
| `engine` | ubuntu | `cargo fmt --check`; `cargo clippy --locked -- -D warnings`; `cargo test --locked` (default members: everything but `rm-app`); build the engine; `bun test tests/e2e-engine` |
| `windows` | windows-latest | `cargo build --locked --workspace`; `cargo test --locked --workspace` |
| `macos` | macOS, Apple Silicon | `cargo test --locked --workspace`; steps 1–2 and the ad-hoc part of 3; uploads the `.app` as a workflow artefact. Runs for changes under `app/`, on `main` and on releases |

`rust-toolchain.toml` pins the toolchain and its targets; `Cargo.lock` is committed.

## 6. What the owner must do before a signed release

1. Enrol in the Apple Developer Program (99 USD a year; as an organisation: D-U-N-S number and legal authority).
2. As Account Holder, create a **Developer ID Application** certificate; export it with its private key as `.p12`.
3. In App Store Connect, create a team API key for notarization; download the `.p8`; note Key ID and Issuer ID.
4. Add the five secrets of §4 to the repository.
5. Confirm the bundle identifier (`io.get2know.running-man`) and the name shown as the developer.
6. Re-run the release workflow for the tag (it is re-runnable, like the image job).

Until then every release is in the unsigned state and says so.

## 7. What people are told, and what they are never told

Signed release: download the `.dmg`, open it, drag to Applications, open. Nothing else.

Unsigned release — two supported ways:

- **Build it on the Mac it will run on** (`docs/mac-worker.md` gives the commands: install Rust, `cargo build --release`, `app/packaging/bundle.sh`). A locally built app was not downloaded and carries no quarantine mark.
- **Stay on the old worker** for now.

Never, in any document, message or release note (FR-066): removing the quarantine attribute; "Open Anyway"; right-click → Open to get past the warning; `spctl --master-disable` or any other switch that lowers Gatekeeper; disabling System Integrity Protection. `scripts/check-docs.ts` searches `README.md`, `docs/`, `app/`, the release-notes template and the workflows for `com.apple.quarantine`, `xattr -d`, `xattr -c`, `spctl --master-disable`, `--global-disable`, `Open Anyway`, `csrutil` and fails on a match outside this contract and the spec (which name them in order to forbid them). The `xattr -d com.apple.quarantine` line in `docs/mac-worker.md` is removed.

## 8. No updates

The app links no update framework and makes no request except to the paired server (the engine). A test asserts that `rm-app`'s dependency tree contains no HTTP client (`cargo tree -p rm-app` has no `reqwest`, `hyper`, `ureq`). The window shows the app's version and the server's; a difference is shown, as on the dashboard, with "install the matching release".

## 9. Tests

| Where | What |
| --- | --- |
| `tests/deploy.test.ts` (extended) | the workflows: the `mac` job's three credential states; that verification is not skippable when signed; artefact names; `SHA256SUMS`; `--locked` everywhere |
| `scripts/check-docs.test.ts` | the forbidden phrases, with a seeded violation |
| `app/packaging` test (macOS job) | the assembled bundle: both executables present and `arm64`; `Info.plist` keys; version equals `package.json` |
| `rm-app` test | no HTTP client in the dependency tree |
| live | E-13, E-14, E-15; L-12 (signed download opens with no override) — **blocked** until §6 is done |
