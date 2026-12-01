# Development

How to build, run, and test oflh from source. Clone the repository first, then
run the build and test commands from the repository root.

- [Clone the repository](#clone-the-repository)
- [Prerequisites](#prerequisites)
- [Build the CLI](#cli)
- [Build the desktop app](#desktop-development)
- [Run the checks](#validate-changes)
- [Project layout](#project-layout)
- [Terminal snapshots and translations](#terminal-snapshots-and-translations)
- [Profiling](#native-inspection-profiles)
- [Manual checks](#testing-the-development-inspection-changes)

## Clone the repository

With Git installed:

```sh
git clone https://github.com/karimz1/open-file-lock-handle.git
cd open-file-lock-handle
```

## Prerequisites

| For | You need |
| --- | --- |
| CLI, desktop app, and all Rust tests | [rustup](https://rustup.rs). The pinned toolchain (`rust-toolchain.toml`, currently 1.98.1 with `rustfmt` and `clippy`) installs automatically on first use. |
| Desktop app (additional requirements) | Node.js (CI uses 24) and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS |
| Native tests | A C compiler (`cc`/`clang`, or MSVC on Windows) for the lock fixture, and permission to create processes, pseudo-terminals, and loopback sockets |

On Debian or Ubuntu, the desktop build needs:

```sh
sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev libxdo-dev libssl-dev librsvg2-dev patchelf
```

A [dev container](../.devcontainer/devcontainer.json) with Rust and Node.js is
included.

## CLI

```sh
cargo build --release --locked --bin oflh
./target/release/oflh .
```

`cargo run` also works; `oflh` is the workspace's default member. Local builds
report the workspace version and the git commit, for example `0.9.0-rc.1` and
`commit abc1234`, or `abc1234-dirty` when the working tree has uncommitted
changes. They still never check for updates.

<a id="build-desktop"></a>
<a id="desktop-development"></a>

## Desktop

Use the development build script to install the frontend dependencies, build
the desktop executable without an installer, and print the commit being built:

```sh
# Linux and macOS
scripts/build-dev.sh
scripts/build-dev.sh --run          # also start the app
scripts/build-dev.sh --skip-npm-ci  # reuse an existing node_modules
```

```powershell
# Windows (the Bypass flag is enough under the default execution policy)
powershell -ExecutionPolicy Bypass -File scripts\build-dev.ps1
powershell -ExecutionPolicy Bypass -File scripts\build-dev.ps1 -Run
powershell -ExecutionPolicy Bypass -File scripts\build-dev.ps1 -SkipNpmCi
powershell -ExecutionPolicy Bypass -File scripts\build-dev.ps1 -Installer
powershell -ExecutionPolicy Bypass -File scripts\build-dev.ps1 -Portable
powershell -ExecutionPolicy Bypass -File scripts\build-dev.ps1 -Installer -Portable -Version 1.0.0-rc.1
```

On Windows, `-Installer` creates the NSIS setup executable under
`target/release/bundle/nsis/`. `-Portable` creates
`target/release/bundle/portable/oflh-desktop-portable.zip` with the release
archive layout. You can combine the switches to package the same executable
both ways. `-Version` sets the version in the app and installer for local RC
testing. The installer build also produces signed updater artifacts when
`TAURI_SIGNING_PRIVATE_KEY` is configured. `-Run` starts the built desktop
executable after the requested packaging completes.

The same steps, if you prefer to run them yourself:

```sh
npm --prefix crates/oflh-desktop/ui ci
npm --prefix crates/oflh-desktop/ui run tauri -- build --no-bundle -- --locked
./target/release/oflh-desktop
```

On Windows the binary is `target\release\oflh-desktop.exe`. The script and
the commands above both produce a local build that shows the workspace version
and git commit in **About OFLH** and in `oflh-desktop --version`. The Tauri
shell is behind the `oflh-desktop` crate's `desktop` feature, so plain
`cargo build --workspace` and `cargo test --workspace` do not need WebKitGTK.

Updater signing is only needed for release builds; see
[Set up the updater keys](releasing.md#set-up-the-updater-keys).

### Build an installer locally

```sh
cargo xtask build-installer
```

This runs `npm ci` in `crates/oflh-desktop/ui` when `node_modules` is missing,
then builds the installer for your OS with the same bundles as CI: NSIS
(`.exe`) on Windows, `.deb` and `.rpm` on Linux, and `.app` and `.dmg` on
macOS. It prints the paths of the new packages under
`target/release/bundle/`. On Windows, `cargo xtask package-desktop` also writes
a `-portable.zip` next to the installer, using the same tested executable.

| Option | Effect |
| --- | --- |
| `--bundles LIST` | Build other Tauri bundles, for example `--bundles msi` or `--bundles deb` |
| `--clean` | Run `npm ci` even if `node_modules` exists |
| `--signed` | Also build signed updater artifacts; needs `TAURI_SIGNING_PRIVATE_KEY` |

The Windows installer artwork (`crates/oflh-desktop/windows/branding/*.bmp`)
is generated from the app logo. After changing the logo or colours, run
`python3 crates/oflh-desktop/windows/branding/generate.py` (needs Pillow) and
commit the new bitmaps. They are drawn at the 100% sizes MUI2 reserves, so
NSIS stretches them slightly on high-DPI screens.

Without a signing key, updater artifacts (`.sig`, `.app.tar.gz`) are turned
off for the build, so local installers work without the release keys. When
`TAURI_SIGNING_PRIVATE_KEY` is set, they are built as in CI.

On Windows, Smart App Control or another application control policy (App
Control for Business, AppLocker) can block the unsigned programs a build runs:
Cargo build scripts and native binaries in `node_modules`. The build then fails
with `os error 4551` ("An Application Control policy has blocked this file").
If you cannot turn the policy off, run the **Desktop** workflow on GitHub
Actions with `upload_artifacts` set to `true` (Actions → Desktop → Run
workflow) and download the installer from the run's artifacts, which are
kept for one day.

## Validate changes

One command runs the gates CI enforces for Rust code:

```sh
cargo xtask check
```

It runs, in order:

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
```

For desktop frontend changes, also run:

```sh
npm --prefix crates/oflh-desktop/ui run format:check
npm --prefix crates/oflh-desktop/ui test          # Vitest unit tests
npm --prefix crates/oflh-desktop/ui run build     # TypeScript check + Vite build
npm --prefix crates/oflh-desktop/ui run test:ui   # Playwright (once: cd crates/oflh-desktop/ui && npx playwright install chrome webkit)
```

And for updater changes, with the desktop prerequisites installed:

```sh
cargo test -p oflh-desktop --features updater-tests --locked
```

The updater tests use a loopback HTTP server and synthetic signed payloads;
they never contact the real update service.

Native tests start real processes that hold files, locks, and sockets. A
failure there usually means a real behavior change or a restricted
environment. Investigate it; do not skip or loosen the test. Changes to a
platform backend need native runs on Linux, macOS, and Windows for both x86-64
and ARM64, which [CI](../.github/workflows/ci.yml) provides on every pull
request. Cross-compiling is not a substitute.

Each workflow with matrix jobs ends in one status job (**CI result**,
**Desktop result**, **GUI E2E result**, **Windows discovery result**, **Release result**). It runs
even after failures and passes only when every job and every matrix leg
succeeded; cancelled or unexpected skipped jobs fail it. Intentional skips are
listed in the job and shown as such in its summary. Use these jobs as the
required checks in branch protection. Non-blocking multi-user steps (Windows
second-session sign-out, macOS non-admin pass) report their real outcome as a
warning and in the run summary.

[Regression coverage](inspection-regressions.md) lists which test guards which
behavior.

### Desktop GUI end-to-end tests

The Playwright tests above run the frontend against a mocked backend.
The desktop workflow runs them on Windows, macOS, and Linux. Chromium runs
the full suite; WebKit additionally runs the gear menu pointer regressions and
keyboard navigation test. These use browser mouse events because synthetic DOM
clicks do not reproduce WebKit losing button focus before the click arrives.
Run just this coverage with
`npm --prefix crates/oflh-desktop/ui run test:ui -- -g "gear pointer regression|gear is icon-only"`.
These browser checks complement the native app builds and GUI tests; they do not
replace testing the packaged app. The
[GUI end-to-end suite](../crates/oflh-desktop/gui-e2e/README.md) drives the real
app instead: a debug build with the test-only `gui-e2e` feature embeds a local
WebDriver server, and WebdriverIO clicks, types and reads the real window while
fixture processes hold files and ports. [GUI E2E](../.github/workflows/gui-e2e.yml)
runs it on all six desktop runners and keeps screenshots of the newest run for
three days.

```sh
npm --prefix crates/oflh-desktop/ui ci
(cd crates/oflh-desktop/ui && npm run tauri -- build --debug --no-bundle --features gui-e2e -- --locked)
npm --prefix crates/oflh-desktop/gui-e2e ci
npm --prefix crates/oflh-desktop/gui-e2e test   # Linux: see the README for xvfb-run
```

### Windows installer UI automation

The desktop crate owns the [Windows installer test guide](../crates/oflh-desktop/tests/installer/README.md).
The suite uses FlaUI.UIA3 and NUnit against real NSIS dialogs and built packages;
it runs on interactive Windows CI runners. It checks owner-relative dialog
placement, default cancellation, installation, reinstallation and uninstallation.
Screenshots and TRX results are CI artifacts, not committed images.

The repository [llms.txt](../llms.txt) links this guide and official framework
references. The [website index](https://oflh.karimzouine.com/llms.txt) covers
public downloads and user documentation. These indexes provide navigation;
Google's [AI search guidance](https://developers.google.com/search/docs/appearance/ai-features)
still recommends normal crawlable, helpful content rather than special AI files.

## Project layout

```text
crates/
  oflh-core/        targets, identities, observations, search (no OS calls)
  oflh-platform/    Linux, macOS, Windows backends; ports; updates; elevation
    tests/          native integration tests and the C lock fixture
    examples/       profiling harnesses (never shipped)
  oflh-tui/         terminal UI; tests/snapshots/ holds golden screens
  oflh/             the `oflh` binary: argument parsing and startup
  oflh-desktop/     desktop service (Rust) and Tauri shell
    ui/             React + TypeScript frontend, Vitest and Playwright tests
    gui-e2e/        WebdriverIO tests that drive the real app
xtask/              cargo xtask: check, packaging, release assembly
docs/               user and contributor documentation
  measurements/     raw JSON from recorded benchmarks
.github/workflows/  ci.yml, desktop.yml, gui-e2e.yml, release.yml, and helpers
```

See [Architecture](architecture.md) for what belongs in each crate.

## Terminal snapshots and translations

The terminal UI is tested against golden screens in
`crates/oflh-tui/tests/snapshots/`. After an intentional layout change,
regenerate them and review every changed file:

```sh
OFLH_UPDATE_SNAPSHOTS=1 cargo test -p oflh-tui --locked
git diff crates/oflh-tui/tests/snapshots/
```

Set `OFLH_VISUAL_DIR=/some/dir` to also export SVG renderings for visual
review. Wide (CJK) glyphs must occupy their real terminal width.

The terminal app ships in English, German, and Simplified Chinese.
`crates/oflh-tui/src/messages.rs` holds the terminal strings and help;
`crates/oflh/src/messages.rs` holds `--help` and CLI errors. The formatting
macros compile every language variant with the same arguments, so a missing
argument is a compile error. Translate labels only; keep search tokens,
shortcuts, file names, and OS error text unchanged. Locale tests pass values in
or use child-process environments rather than mutating the test process's
environment.

Desktop translations live in `crates/oflh-desktop/ui/src/locales/`; see the
[translation guide](../crates/oflh-desktop/ui/src/locales/README.md).

<a id="native-inspection-profiles"></a>

## Profiling

Developer harnesses live in `examples/` and are excluded from shipped binaries:

| Command | Measures |
| --- | --- |
| `cargo run --release --locked -p oflh-platform --example inspection_profile` | Native scan of synthetic held-file fixtures |
| `cargo run --release --locked -p oflh-desktop --example grid_profile` | Desktop search and paging over 50,000 rows |
| `cargo run --release --locked -p oflh-tui --features profiling --example navigation_profile` | Terminal search, sorting, and drawing |

[Inspection performance](inspection-performance.md) explains how to compare a
change against a baseline and what the counters mean.

<a id="testing-the-development-inspection-changes"></a>

## Manual checks

Automated tests cover most behavior, but check these by hand after changing
scanning or the desktop grid:

1. Inspect a folder that a known process is using, then `/` (or `C:\`). Confirm
   the expected process appears and read the coverage warnings.
2. Turn on five-second auto refresh and start a long scan. `F5`, `Ctrl+R`,
   dropping a new target, and the auto timer must not restart it. **Cancel**
   must close the progress panel, and auto refresh must wait a full interval
   before running again.
3. With a large result, change the search and column filters, scroll, and press
   `Home`/`End`. Rows and selection must always match the current query.
4. Double-click a column divider to fit it; pressing `Enter` on a divider must
   not change its width. **Fit all columns** must account for off-screen rows
   and skip hidden columns.
