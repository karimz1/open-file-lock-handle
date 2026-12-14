<p align="center">
  <img src="crates/oflh-desktop/app-icon.svg" alt="Open File Lock Handle logo" width="88">
</p>

<h1 align="center">Open File Lock Handle (oflh)</h1>

<p align="center"><b>Find which process is using a file, folder, or port on Windows, Linux, and macOS.</b></p>

<p align="center">
  <img src=".github/social-preview.png" alt="oflh: find what's using your file or port. OFLH Desktop lists the processes using a folder; the oflh terminal app shows the selected process and its parent process tree. Runs on Windows, Linux, and macOS." width="100%">
</p>

<p align="center">
  <a href="https://oflh.karimzouine.com/">oflh.karimzouine.com</a>
</p>

<p align="center">
  <a href="https://github.com/karimz1/open-file-lock-handle/releases"><img src="https://img.shields.io/github/downloads/karimz1/open-file-lock-handle/total?label=downloads" alt="Downloads"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <a href="#languages"><img src="https://img.shields.io/badge/languages-English%20%7C%20Deutsch%20%7C%20%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-blue" alt="Languages: English, Deutsch, 简体中文"></a>
</p>

You want to rename, move, or delete a file, and the system refuses because "another program" has it open, without saying which one. oflh (Open File Lock Handle) answers that question. Point it at a file, a folder, or a whole drive and it lists every process using it, along with the parent processes that started each one. Point it at a port and it shows which process is bound to it. Then you close that program, or terminate it from oflh after a confirmation.

It is free and open source, and runs on Windows, macOS, and Linux (x86-64 and ARM64). There is a desktop app for clicking through results and an interactive terminal app for the command line; both use the same Rust scanner. It is for anyone who has hit a locked file in Explorer or Finder, and for developers and administrators chasing a busy build folder, mount point, or port.

<a id="acknowledgments"></a>

### Featured & Listed on

[![Featured on WinFuture](https://img.shields.io/badge/Featured_on-WinFuture-1769aa)](https://winfuture.de/download/product/4227/)
[![Featured on CHIP](https://img.shields.io/badge/Featured_on-CHIP-e52329)](https://www.chip.de/download/system-tuning/oflh-open-file-lock-handle_83779584-8758-4ee0-9851-c882f92d6d18.html)
[![Listed on AlternativeTo](https://img.shields.io/badge/Listed_on-AlternativeTo-087e8b)](https://alternativeto.net/software/oflh-open-file-lock-handle/about/)
[![Listed on pfpbase](https://img.shields.io/badge/Listed_on-pfpbase-059669)](https://pfpbase.com/developer-tools/open-file-lock-handle/)

**Editorial coverage: OFLH on WinFuture (German).**
Thank you to the WinFuture editorial team for featuring OFLH.
[Read the article (German)](https://winfuture.de/download/product/4227/).

CHIP also reviewed OFLH Desktop in its download section. [Read the CHIP review (German)](https://www.chip.de/download/system-tuning/oflh-open-file-lock-handle_83779584-8758-4ee0-9851-c882f92d6d18.html).

You can also find OFLH's software listing on
[AlternativeTo](https://alternativeto.net/software/oflh-open-file-lock-handle/about/)
and
[pfpbase](https://pfpbase.com/developer-tools/open-file-lock-handle/).

---

**Reach for it when:**

- Windows says *"The action can't be completed because the file is open in another program"*
  or *"The process cannot access the file because it is being used by another process"*.
- `rm`, `umount`, or a build fails with *"Device or resource busy"* or *"Text file busy"*.
- A dev server won't start because of *"address already in use"* (`EADDRINUSE`).
- A folder can't be renamed or deleted and you don't know which file inside it is held.

![OFLH Desktop on Windows finding which processes are using files on the C: drive: the Processes view filtered to firefox lists 12 firefox.exe processes, some marked "Sharing conflict, owner unverified", and the details panel shows the selected process's matching handles, local ports, and parent process tree](images/oflh-desktop-windows-find-process-locking-file.webp)

**Desktop app example (Windows):** a graphical window with the process list,
matching files, local ports, and parent process tree.

[![Terminal demo: the oflh terminal app listing processes with their open files and process ancestry. Click to play the asciinema recording.](images/terminal-demo-thumbnail.png)](https://asciinema.org/a/1266562)

**Terminal app example (CLI / TUI):** the interactive terminal interface.
Click the image to watch the recording.

[Terminal demo (GIF)](images/demo.gif) · [asciinema recording](https://asciinema.org/a/1266562)

## Contents

- [OFLH Desktop](#oflh-desktop)
- [Why oflh](#why-oflh)
- [Install](#install)
- [Quick start](#getting-started)
- [Scan performance](#fast-whole-drive-file-usage-scans)
- [Limitations](#platform-behavior)
- [Privacy](#privacy)
- [FAQ](#faq)
- [Documentation](#project-references)

## OFLH Desktop

Open a file, a folder, or a whole drive: use **Open file** or **Open folder**, drop it onto the window, paste a path, or on Windows right-click it in File Explorer and choose **Inspect file** or **Inspect folder**. The **Processes** view then lists every process that uses the target, as in the screenshot above. Click a row to see its PID, memory and CPU use, the exact files it has open (**Matching handles**), its **Local ports**, and its **Process ancestry**. The search box matches process names, PIDs, and full paths, and **Auto** refresh keeps the list current while you work. Each process shows its real app icon. The app is available in English, German, and Simplified Chinese, with light and dark themes, and can optionally start maximized.

Using a file is not the same as locking it. Tick **Lock evidence only** to keep rows with lock or sharing-conflict evidence. Windows can show that a file is blocked but not always which process blocked it; those rows say *owner unverified*.

### Close the right process

![OFLH Desktop process actions menu on Windows for firefox.exe (PID 19196): copy path, file name, PID, or process name, reveal in file manager, open containing folder, view matching handles, inspect owner folder, Terminate, and Force terminate](images/oflh-desktop-windows-process-actions-menu.webp)

Right-click a row for its actions: copy its path or PID, reveal the file in the file manager, jump to its matching handles, or end the process. **Terminate** asks the process to exit; **Force terminate** stops it immediately. Closing the application yourself is still the safest option.

![OFLH Desktop "Terminate processes?" confirmation dialog on Windows listing firefox.exe with PID 19196, warning that unsaved work may be lost and that OFLH checks each process identity again before ending it, with Cancel and Terminate buttons](images/oflh-desktop-windows-terminate-process-confirmation.webp)

Nothing is ended without this confirmation. It names every target, including selected processes hidden by a filter, and **Cancel** is the default. Right before acting, oflh checks that each PID still belongs to the process you picked, so a reused PID cannot redirect the action. Unsaved work in that program can still be lost.

Since 0.9 the confirmation, in both apps, also says what ending the process affects: the windows that close with it (Windows), background processes that keep running, other files and ports it holds, and a warning when a service manager (Windows service, systemd, launchd) will probably restart it right away. Processes Windows needs to keep running get a crash warning.

### Shared computers

On shared Windows and Linux machines, oflh 0.9 shows who owns a process and which login session (console, RDP, SSH) it runs in. With administrator or root rights you can sign that user out, and on Windows send them a message or close a file they have open over an SMB share. Every action asks first and checks the session again before acting.

### Find what holds a port

![OFLH Desktop Local ports view on Windows searched for steam, showing which process owns each TCP listener and bound UDP socket: steam.exe and steamwebhelper.exe with local address, port, protocol, memory, and parent process tree](images/oflh-desktop-windows-local-ports-tcp-udp-owner.webp)

The **Ports** view lists local TCP listeners and bound UDP sockets with the process that owns each one. Search `port:3000` for one port, or combine terms such as `tcp`, `udp`, or `pid:1234`. It shows local bindings only, not established connections or whether a port is reachable from outside.

When OFLH Desktop can reach the local Docker Engine, **Ports** shows which container publishes a host port. Open **Docker** in the sidebar to search running and stopped containers, inspect their port mappings, open published TCP ports in your browser, or start and stop containers. You can also preview cleanup of stopped containers before confirming. See the [Docker panel guide](docs/desktop-usage.md#docker).

The terminal app shows the same Docker information. Its Ports tab labels ports
published by containers (`Docker · container`), `c` stops the container behind
the selected port after confirmation, and a **4 Docker** tab lists, starts,
stops, and cleans up containers when the local Engine responds. See
[Docker in the terminal](docs/terminal-usage.md#docker).

The [desktop guide](docs/desktop-usage.md) covers every view, filter, and shortcut.

## Why oflh

**Whole-drive scans take a fraction of a second.** Inspecting all of `C:\`
took 352 ms on a GitHub Actions runner. oflh does not walk the directory tree. It asks the operating system which files each running process
holds and matches those references against your target. The cost grows with
the number of open handles on the system, not the number of files on disk, so
`C:\` or `/` is barely slower than a small folder. See
[measured scan times](#fast-whole-drive-file-usage-scans).

**One tool, three platforms, files and ports together.** The same workflow and
search syntax work on Windows, Linux, and macOS, on x86-64 and ARM64. Port
lookup reads OS socket tables directly; oflh does not shell out to `lsof`,
`ss`, `netstat`, or `handle.exe`.

<a id="follow-the-parent-process-tree"></a>
**It tells you which app to close, not just which PID.** Every result carries
the process's parent chain, so a `node`, `dotnet`, or browser helper process
can be traced back to the editor, terminal, browser, or service that started
it.

**It separates "open" from "locked".** A file being open does not mean it is
locked. oflh reports lock evidence separately (POSIX/flock/OFD locks on Linux,
byte-range conflicts on macOS, sharing violations on Windows) and says plainly
when the owner of a Windows lock cannot be proven.

**It is careful with your processes.** oflh never closes handles inside another
process. To free a file it asks the application to close, or terminates the
process after a confirmation that defaults to **Cancel**. Before acting it checks
that the PID still belongs to the same process (PID plus start time), so a
reused PID cannot redirect the action.

**Small, local, open source.** The terminal app is a single 5–6 MB executable
with no installer or runtime. Scanning happens on your machine; nothing about
your files or processes is uploaded. MIT licensed, and every pull request is
tested on native Linux, macOS, and Windows runners for both x86-64 and ARM64.

<a id="platforms"></a>

## Install

Every [GitHub release](https://github.com/karimz1/open-file-lock-handle/releases/latest)
has builds for Windows, Linux, and macOS on x86-64 (`amd64`) and ARM64 (`arm64`,
including Apple Silicon), plus a `checksums.txt` with SHA-256 hashes. The
[website](https://oflh.karimzouine.com/) picks the right download for you.

<a id="desktop-install"></a>

### Desktop app

| Platform | Package |
| --- | --- |
| Windows | `oflh-desktop.windows.<arch>-installer.exe`, or `oflh-desktop.windows.<arch>-portable.zip` to run without installing |
| macOS | `oflh-desktop.darwin.<arch>.dmg` |
| Linux | `.deb`, `.rpm`, or a `.tar.gz` archive for other glibc distributions ([details](docs/desktop-usage.md#linux-archive-installation)) |

On Windows and macOS the installed app can download and install updates itself
after you confirm; the Windows portable zip and Linux packages are updated by
downloading a new build. ARM32 is not supported.

**Desktop app:** available since v0.2.0.

<a id="unsigned-installers"></a>

### Unsigned installers

Releases are not code-signed or notarized, so Windows may show "unknown
publisher" and macOS Gatekeeper may block the app. Verify the download against
`checksums.txt` before bypassing the warning. If macOS reports the app as
damaged, clear the quarantine flag:

```sh
xattr -cr "/Applications/OFLH Desktop.app"
```

<a id="cli-tui-install"></a>

### Terminal app

Homebrew (macOS and Linux):

```sh
brew install karimz1/tap/oflh-cli
```

Or download the standalone executable for your platform. It needs no installer:

| Platform | File |
| --- | --- |
| Windows | `oflh-cli.windows.amd64.exe`, `oflh-cli.windows.arm64.exe` |
| Linux | `oflh-cli.linux.amd64`, `oflh-cli.linux.arm64` |
| macOS | `oflh-cli.darwin.arm64` (Apple Silicon), `oflh-cli.darwin.amd64` (Intel) |

```sh
# macOS / Linux
chmod +x ./oflh-cli.darwin.arm64
./oflh-cli.darwin.arm64 ./build
```

```powershell
# Windows (PowerShell)
.\oflh-cli.windows.amd64.exe .\build
```

Rename the file to `oflh` (`oflh.exe` on Windows) and put it on your `PATH` to
run it from anywhere.

<a id="build-from-source"></a>

### Build from source

See [Development](docs/development.md) for cloning the repository,
prerequisites, and build commands for the desktop and terminal apps.
`scripts/build-dev.sh` and `scripts/build-dev.ps1` run the local desktop
build and include the git commit in the resulting app.

<a id="getting-started"></a>

## Quick start

### Desktop

1. Choose **Open file** or **Open folder**, drop a path onto the window, or
   (on Windows) right-click it in File Explorer and choose **Inspect file** or
   **Inspect folder**.
2. Click a process to see its matching files, local ports, and parent tree.
3. Narrow the list with search, **Column filters**, or **Lock evidence only**.
4. Close the application normally, or use **Terminate** from oflh. Save your work
   first; terminating a process can lose unsaved changes.
5. Refresh (`F5`) to confirm the file is no longer in use.

The [desktop guide](docs/desktop-usage.md) covers filters, selection, ports,
and administrator retry.

### Terminal

Run these commands in a terminal:

```sh
oflh ./build               # a folder
oflh ./build/plugin.dll    # a single file
oflh --port 3000           # TCP listener or bound UDP socket on port 3000
```

The [terminal guide](docs/terminal-usage.md) covers whole-drive scans,
reading results, search, ports, process actions, and keyboard shortcuts.

<a id="fast-whole-drive-file-usage-scans"></a>

## Scan performance

Recorded scans with an entire drive or root as the target:

| Platform | Target | Scan time |
| --- | --- | ---: |
| Windows x64 | `C:\` | [352 ms](docs/measurements/inspection-windows-x64-2026-10-06.json) |
| Windows ARM64 | `C:\` | [510 ms](docs/measurements/inspection-windows-arm64-2026-10-06.json) |
| Linux x86-64 | `/` | [195 ms](docs/measurements/inspection-linux-2026-10-05.json) |

These are single backend measurements from October 2026: Windows on GitHub's
native runners, Linux on a local machine. They exclude app startup and
rendering, and each scan reported some permission warnings. Your numbers will
depend on hardware, process count, and privileges.

On a synthetic Windows folder of 2,048 files with 128 held open, the current
backend takes 315 ms on x64 and 353 ms on ARM64, down from 3,303 ms and
5,384 ms with the earlier Restart Manager backend (median of five runs).
[Inspection performance](docs/inspection-performance.md) has the method, raw
data, and commands to reproduce.

<a id="platform-behavior"></a>

## Limitations

- **Open is not locked.** The Processes view lists every process with a
  reference to the target. Only **Locked files** requires lock evidence.
- **Windows cannot always name the lock owner.** A sharing violation proves the
  file is restricted, not which process restricted it. Such rows are labeled
  *owner unverified*.
- **You see what your account can see.** Processes owned by other users or
  protected by the OS may be missing; scans with gaps show *"Results may be
  incomplete"*. Run elevated for broader coverage.
- **Results are a snapshot.** An empty result does not guarantee the file is
  free a moment later. Refresh after closing a program.
- **Ports are local bindings only:** TCP listeners and bound UDP sockets, not
  established connections or remote reachability.
- **Terminating has consequences.** Unsaved work can be lost, and stopping a
  parent can take its children with it.

[Platform support](docs/platform-support.md) details what each OS backend can
and cannot detect.

## Privacy

Scanning is local. File names, file contents, process data, and results never
leave your machine. Release builds check for a newer version at startup and
hourly by fetching a small JSON manifest from the OFLH website (GitHub as a
fallback); the request carries no paths or process data. Turn it off in the
terminal app with `--no-update-check`.

## FAQ

### How do I find which process is locking a file on Windows?

Open the file in OFLH Desktop, or run `oflh path\to\file` in a terminal. You get
every process Windows reports as using that file, including programs that
loaded it as a module. **Lock evidence only** in the desktop app and
**Locked files** in the terminal app filter for lock or sharing-conflict evidence. To
check a folder or a whole drive, open the folder or `C:\` instead.

### How do I find which process is using a port?

In the desktop app, open **Ports** and search `port:8080` to see its TCP listener
or bound UDP socket with the owning process. In a terminal, run
`oflh --port 8080` for one port or `oflh --ports` for all local bindings.

### Why can't I delete a folder even though no file in it is open in an editor?

Something else has a file, a memory mapping, or the folder itself open: a
terminal whose working directory is inside it, a build server, an indexer, or
antivirus. Point oflh at the folder; it checks every descendant in one scan and
shows how each process uses it: open file, mapped file, executable, or
(on Linux and macOS) working directory.

### Can oflh unlock a file without closing the program?

No. Tools that force-close a handle inside another process can corrupt that
program's state, so oflh does not do it. It identifies the process and lets you
close it normally or terminate it.

### Do I need administrator or root rights?

No. oflh runs as a normal user and shows the processes your account can
inspect. Running it elevated reveals more processes. The desktop app offers
**Retry with administrator privileges** when a termination is denied.

### How is it different from `lsof`, `fuser`, or Resource Monitor?

Those are good tools tied to one platform. oflh gives the same interactive view
on Windows, Linux, and macOS, covers files and ports in one place, shows each
process's parent chain, reports lock evidence separately from plain open files,
and can scan a whole drive quickly because it never walks the directory tree.

### Can I use oflh in scripts?

Yes. `oflh check PATH` runs one non-interactive inspection; add `--json` for one
JSON document on stdout, or use `--port PORT` for a local port. It never opens a
terminal UI and does not require a TTY. Exit codes are **0** free, **1** held,
**2** bad arguments, and **3** inspection failed. `oflh wait PATH` polls until
the target is free (exit **4** on `--timeout`). See the
[terminal guide](docs/terminal-usage.md#scripting) for the stable versioned JSON
schema and examples.

### Is it safe to run?

oflh reads process and socket information from the OS. It never writes to the
files it inspects unless you choose a follow-up in **Wait until free** in the
desktop app (move, rename, or delete); that runs only after a final scan confirms
the target is free and never replaces an existing file.
Process actions always ask for confirmation with **Cancel** preselected and
re-verify the process identity before sending anything.

<a id="project-references"></a>

**Non-destructive wait:** `oflh wait file` or `oflh wait --port 3000`; optional `--timeout`, 0 when free, 4 on timeout.

## Documentation

| Guide | What's in it |
| --- | --- |
| [Desktop guide](docs/desktop-usage.md) | Inspecting, filtering, ports, actions, updates |
| [Terminal guide](docs/terminal-usage.md) | Search syntax, ports, process actions, keys, languages |
| [Platform support](docs/platform-support.md) | How each OS backend works and what it can miss |
| [Inspection performance](docs/inspection-performance.md) | Benchmarks and how to reproduce them |
| [Development](docs/development.md) | Building, testing, and project layout |
| [Architecture](docs/architecture.md) | Crates, threading, process-safety design |
| [Contributing](CONTRIBUTING.md) | Bug reports and pull requests |

<a id="languages"></a>
The desktop app (Settings → Language), terminal app, and CLI help
(`--language en|de|zh`) are available in English, German, and Simplified Chinese.
To correct a translation, see the
[desktop translation guide](crates/oflh-desktop/ui/src/locales/README.md) or the
[terminal notes](docs/development.md#terminal-snapshots-and-translations).

---

Found a bug? [Open an issue](https://github.com/karimz1/open-file-lock-handle/issues).
oflh is an independent project released under the [MIT License](LICENSE). If it
saves you time, you can support it through
[GitHub Sponsors](https://github.com/sponsors/karimz1) or
[Buy Me a Coffee](https://buymeacoffee.com/karimz1).
