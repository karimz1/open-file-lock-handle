# Desktop guide

OFLH Desktop shows which processes use a file, folder, or local port, in a
window. It uses the same scanner as the [terminal app](terminal-usage.md). For
downloads, see the [README](../README.md#desktop-install).

- [Inspect a file or folder](#inspect-files-and-processes)
- [Follow the parent process tree](#follow-the-parent-process-tree)
- [Search and filters](#search-and-filters)
- [Ports](#ports)
- [Docker](#docker)
- [Selection and copying](#selection-and-copying)
- [Process actions](#process-actions)
- [Refresh and long scans](#keyboard-and-refresh)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Appearance and language](#appearance)
- [Updates](#updates)
- [Windows portable zip](#windows-portable-zip)
- [Linux archive installation](#linux-archive-installation)

## Inspect files and processes

![OFLH Desktop on Windows inspecting the C: drive with a Firefox search, matching file handles, local ports, and the selected process's parent tree](../images/oflh-desktop-windows-find-process-locking-file.webp)

**Desktop example (Windows):** inspect a file, folder, or whole drive, then
select a process to see its matching files and parent tree.

When no target is open, the workspace prompts you to drag a file or folder
onto it. If an inspection finds no matching processes, the empty result keeps
the permission notice and explains how to inspect another target.

Open a target in any of these ways:

- Drop a file or folder onto the window while outside the **Ports** view.
- Choose **Choose file** or **Choose folder** in the empty workspace, or use
  **Open file** (`Ctrl+O`) or **Open folder** (`Ctrl+Shift+O`) in the sidebar.
  Once a target is open, file and folder buttons also appear in the target box.
- Type or paste a path into the target box and press `Enter` or choose
  **Inspect**. Surrounding quotes, such as those added by Windows
  **Copy as path**, are removed.
- Pick one of your last twelve targets under **Recent targets** (`Ctrl+4`).
- On Windows, right-click a file and choose **Inspect file**, or right-click a
  folder, a drive, or the empty area of a folder window and choose
  **Inspect folder**. See [Explorer context menu](#explorer-context-menu).

The information icon beside the target path explains drag-and-drop and path
entry. Click it or focus it and press `Enter` to show the help; `Escape` closes it.

Choose **New window** (`Ctrl+Shift+N`) to open a separate OFLH instance with its
own inspection. Dropping a target while another inspection is open asks where
to open it: **This window** replaces the current inspection, **New window**
keeps it open, and **Cancel** leaves it unchanged. Cancel is focused by default.
The first drop into an empty window starts inspecting immediately. The **Ports**
view ignores file and folder drops.

A folder target includes everything below it, so you can open `C:\` or `/` to
search the whole system. The sidebar switches between two views of the result:

- **Processes** (`Ctrl+1`) has one row per process. Its **Path** column shows
  the first matching file's full path; **+N more** opens the matching files
  in details. The executable path is listed separately in details.
- **File usages** (`Ctrl+2`) has one row per matching file reference.

Click a process row to see **Matching files** near the top of details, with
buttons to copy each path or reveal it in the file manager. Repeated references
to the same native path appear together; expand the reference count to see
their access and lock evidence. The preview shows up to three files and eight
distinct observation categories per file. **View all matching file usages**
keeps the search and filters and opens every matching reference for that process.
**Matching handles**, **Local ports**, and **Process ancestry** remain available.

An open file is not proof of a lock. Tick **Lock evidence only** to keep only
rows with lock or sharing-conflict evidence. On Windows, reported users of a
locked file are not proven to be the process holding the lock. When a scan
could not see everything, open **coverage notices** below the table to see why.

On Windows, ordinary drive and network paths are shown as `C:\…` or
`\\server\share\…`. Paths that need the extended namespace keep their `\\?\`
prefix, including in copied text, so they mean the same thing wherever you
paste them.

Choose **Close inspection** beside the target field to remove the target,
results, and row selection. Recent targets are kept. This action does not
terminate processes or change files. **Deselect all** in the selection bar
removes only the row selection.

### Explorer context menu

The Windows installer adds **Inspect file** and **Inspect folder** to the
File Explorer context menu. The option is on the installer's welcome page and
is checked by default. Entries appear for one selected item at a time.

Choosing an entry starts OFLH Desktop and inspects the item. Repeated Explorer
or Start menu launches use the same window and bring it to the front. An Explorer
target replaces that window's inspection, cancelling any scan still running
there. An open window
running as administrator cannot receive targets from Explorer, so a second
window opens in that case.

**New window** and the drop dialog's **New window** choice open independently
on Windows too, keeping the existing inspection and selection. These independent
windows do not receive Explorer launches.

- On Windows 11, the entries are under **Show more options** (or
  `Shift+F10`), not in the shortened first menu.
- The labels use the Windows display language at install time: English,
  German, or Simplified Chinese, with English for other languages. Updates
  rewrite them, so they follow a changed display language after the next
  update.
- The entries are registered for the account that installed OFLH Desktop and
  are removed by the uninstaller. Updates and passive or silent installs keep
  your previous choice. Pass `/NOCONTEXTMENU` to the installer to leave them
  out.
- To start an inspection from a script or shortcut, run
  `oflh-desktop.exe --inspect "<path>"`. A relative path is resolved against
  the directory you run it from.

Drag the sidebar's right edge to resize it. You can also focus the divider
with Tab and use Left/Right to change its width. Double-click the divider or
press Home while it is focused to restore the default width. A chosen width
is remembered separately from the collapsed state.

## Follow the parent process tree

A helper such as `node`, `dotnet`, or `python` rarely tells you which app to
close. Select it and look at **Process ancestry** in the details panel. The tree
runs from the oldest recorded parent (up to eight levels) down to the selected
process. Click any parent to inspect it or use its process actions.

Parents oflh could not identify are shown as unavailable and cannot be acted
on. Stopping a parent can close its whole application and affect its children.

## Search and filters

![Column filters narrowing the Processes view to processes named node](../images/desktop-filters.png)

The search box (`Ctrl+F` or `/`) matches process names, PIDs, and full paths
with the same rules as the [terminal search](terminal-usage.md#search),
including `*` wildcards and initials. Because full paths are searched, a folder
name can match every row; to match names only, use **Column filters**.

**Column filters** add per-column conditions: process name, exact PID, full path,
access or relation, CPU and memory ranges, and evidence type. They combine with
the main search. Numeric bounds are inclusive, and a process whose CPU or memory
could not be measured never matches a numeric bound. Choose **Apply filters**
to apply them or **Clear filters** to remove them.

Search, filters, column widths, and the details panel all survive a refresh.

## Ports

![OFLH Desktop Local ports view on Windows filtered to steam, showing TCP listeners, bound UDP sockets, addresses, process IDs, and the selected process's parent tree](../images/oflh-desktop-windows-local-ports-tcp-udp-owner.webp)

**Desktop example (Windows):** the local TCP and UDP bindings owned by Steam
processes, with the selected process's details beside the list.

**Ports** (`Ctrl+3`) lists local TCP listeners and bound UDP sockets with their
owning process. It does not show established connections or tell you whether a
port is reachable from another machine.

The desktop app checks the local Docker Engine when it is accessible, including
Docker Desktop with the WSL2 backend through the Windows Docker named pipe.
On Linux and macOS, it checks the local Docker Desktop or system Unix socket.
Look for **Docker** and the container name in the port
list. The details show the host port and destination port inside the container.
You can include the container name in a port search. A Docker publication can
appear even when the native scan finds no matching socket or process. When a
port identifies one container, choose **Stop container…** and confirm its name.
This stops the whole container and affects all its published ports.

Use **Open file** or **Open folder** in the sidebar to start a path inspection
from **Ports**. To inspect a path by dropping it, switch to **Processes** or
**File usages** first.

Search `port:3000` for an exact port, `30` for any port containing 30, or
combine terms: `port:3000 tcp`, `udp`, `ipv6`, `pid:1234`. **Target processes
only** keeps owners that also use the inspected path.

Opening **Local ports** from a process's details scopes the view to that one
process. The scope survives refresh and termination, so an empty list confirms
the process's ports are gone. Clear the scope to see everything again.

## Docker

Open **Docker** in the sidebar to list running and stopped containers on the
local Engine. Filter by state or search by name, image, ID, status, IP address,
protocol, host port, or container port. **Published host ports** shows the
mapping from each host address and port to the container port. Expand a
container to see its image, ID, and the disk space used by changes in its
writable layer.

Click a published TCP port to open the host address and port over HTTP in
your browser. Wildcard addresses open on the corresponding loopback address.
Use **Refresh** in the top bar or press **F5** to reload the container list.
The sidebar shows **Docker** when the local Engine responds.

You can start existing containers or stop them gracefully. The confirmation
dialog shows the container name. Stopping a container affects all of its
published ports. **Remove stopped containers** previews the current count and
writable layer size before confirmation, then reports the space Docker
reclaimed. The estimate covers
writable layers. This action deletes stopped containers and their writable
changes, and keeps images, volumes, and build cache.

## Selection and copying

Click selects a row, `Ctrl`/`Cmd`-click toggles a process, `Shift`-click selects
a range, and **Select all** (`Ctrl+A`) selects every row that matches the
current filters. Selection is per process: several file rows of the same
process highlight together. Selections can include processes that the current
filter hides; the action bar and confirmation say so.

`Ctrl+C` copies the selected rows. The context menu and details panel copy a
path, file name, process name, or PID, and **Reveal** opens the file manager at
the native path.

The toolbar button changes to **Deselect all** when all matching processes
are selected. Clicking it clears those matches and keeps any hidden selections.

## Process actions

![OFLH Desktop process actions menu for firefox.exe on Windows, including copying a path or PID, revealing a file, matching handles, Terminate, and Force terminate](../images/oflh-desktop-windows-process-actions-menu.webp)

**Desktop example (Windows):** right-click a process for its actions.

The safest way to free a file or port is to close the application normally.
When that is not possible:

- **Terminate** asks the process to exit (`SIGTERM` on Linux and macOS, a
  window-close request on Windows).
- **Force terminate** kills it immediately, without cleanup.

Both open a confirmation listing every target by name and PID, with **Cancel**
as the default. Save your work first. Before acting, oflh checks that each PID
still belongs to the process you selected; results refresh afterwards.

![OFLH Desktop Terminate processes confirmation on Windows for firefox.exe, with its PID, unsaved-work warning, and Cancel and Terminate buttons](../images/oflh-desktop-windows-terminate-process-confirmation.webp)

**Desktop example (Windows):** review the named processes before confirming;
**Cancel** is the default.

### What the confirmation shows

Since 0.9 the confirmation also lists what ending each process affects. Open
**Details** under a target to see every item:

- **Windows** (Windows only): open top-level windows that close with the
  program.
- **Background processes**: running child processes. They are not ended; some
  may exit with their parent.
- **Files** and **Ports**: other files the process has open and the network
  ports whose connections will drop, from the latest scan.
- **Service**: when a Windows service, a systemd unit, or a launchd job in your
  user domain runs the process, a warning says the service will probably
  restart it right away. Detection is best effort.
- On Windows, processes the system needs (for example `csrss.exe`,
  `winlogon.exe`, or `lsass.exe`) carry a warning that ending them can crash
  the PC.

Long confirmations scroll; a slim scrollbar and faded edges show that there is
more content. The same applies to every scrolling region in the app.

If a normal termination fails or the process is still running, the results
dialog offers **Force terminate** for just those processes, again behind a
confirmation. Normal termination never escalates automatically, and processes
whose identity changed or could not be checked are not offered this option.

## Other users and sessions

On shared Windows and Linux machines, the details of a process show its owner
and login session: session type (console, RDP, SSH, and so on), state, and the
remote client. The **User** and **Session** columns can be turned on in the
process table. macOS shows the owner only.

- **Sign out user…** closes every program in that session after a confirmation
  that lists them. On Windows, signing out another user needs administrator
  rights; on Linux it always needs root.
- **Send message…** (Windows) shows a message in that user's session, for
  example to ask them to save and close a file. Another user's session needs
  administrator rights. Windows displays a native dialog; the recipient does
  not need OFLH. The form includes an editable request and a preview of the
  complete message, including the file (or inspected target or port), process
  name, PID, and recipient session. File context remains included when you
  replace the suggested request. The 1,000-character limit includes this
  context; paths are not silently shortened. Sending does not close anything,
  allow a reply, or confirm that the recipient read the message. When the owner
  is your own session, the form explains that it will appear on your desktop.
- **Open over the network** (Windows, administrator): when someone has the
  target open through an SMB share, the panel lists them and **Close open
  file** closes that network open.

oflh checks the session or file again right before acting; if it changed,
nothing is done.

> This section depends on [#138](https://github.com/karimz1/open-file-lock-handle/pull/138).

### Administrator retry

When termination fails only because of permissions, the results dialog offers
**Retry with administrator privileges…** for the denied processes, keeping the
same normal or force mode. It opens a fresh confirmation; nothing is elevated
without your approval.

The app itself stays unprivileged. On confirmation it starts a short-lived,
headless copy of itself with administrator rights, which re-checks each
process's identity and protection before acting:

| OS | Elevation prompt |
| --- | --- |
| Windows | UAC |
| Linux | `/usr/bin/pkexec` (needs polkit and an authentication agent) |
| macOS | System administrator prompt via `osascript` |

The OS may prompt once per process; cancelling a prompt stops the remaining
requests. Administrator rights do not override protected processes, and the
unprivileged app may be unable to confirm afterwards that the process exited.

<a id="long-running-inspections"></a>
<a id="keyboard-and-refresh"></a>

## Refresh and long scans

Refresh with `F5` or `Ctrl+R`. The **Auto** control next to **Refresh** repeats
the scan at an interval you choose; it is off at every launch and pauses during
scans and confirmations.

Opening a target or refreshing manually keeps the workspace visible and locks
inspection controls and tab switching immediately. The footer reports the work
and elapsed time. For scans lasting more than a quarter second, **Cancel** and
**Show inspection progress** appear; the latter opens stage and work counters. There is no percentage,
because the total amount of work is not known in advance. **Cancel** keeps the
previous results; an OS call already in progress may take a moment to return.

Automatic refreshes run in the background instead: the current results stay
usable, the footer shows **Updating results…** with a **Cancel** button, and new
rows replace old ones in place without losing your scroll position. The footer
also shows how long the last completed scan took.

If a process exits or stops matching, its open details panel says so and its
actions are disabled. A failed refresh keeps the old results and shows the
error.

## Keyboard shortcuts

`Ctrl` is `Cmd` on macOS. The full list is in **Settings**.

| Shortcut | Action |
| --- | --- |
| `Ctrl+O` / `Ctrl+Shift+O` | Open file / open folder |
| `Ctrl+Shift+N` | Open a new OFLH window |
| `Ctrl+1` … `Ctrl+4` | Processes / File usages / Ports / Recent targets |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous view |
| `Ctrl+F` or `/` | Focus search |
| `F5` or `Ctrl+R` | Refresh |
| `Ctrl+A` / `Ctrl+C` | Select all / copy selected rows |
| `Ctrl+Shift+D` | Toggle the details panel |
| `Ctrl+B` | Collapse or expand the sidebar |
| `Ctrl++` / `Ctrl+-` / `Ctrl+0` | Larger / smaller / default font size |
| `Ctrl+,` | Settings |
| `Esc` | Leave search, or clear the selection |

Double-click a column divider to fit the column to its contents, including rows
that are scrolled out of view. A focused divider can be resized with the arrow
keys. **Fit all columns** fits every visible column.

## Appearance

The gear menu at the bottom left opens **Settings** and **Themes**. Themes are
Light, System, Rider Dark, VS Code Dark, and OFLH Purple; **System** switches
between Light and VS Code Dark with your OS. Settings also controls font size
and language (English, German, Simplified Chinese, or the system language). 
**Open window maximized** (under **Window**, off by default) starts the app
maximized from the next launch; the window can still be restored and resized.
The app remembers theme, font size, language, and details panel width.

The process table and the confirmation show each program's real icon, read
from the executable on Windows, the app bundle on macOS, and the `.desktop`
entry and icon theme on Linux. Processes without one get a neutral icon.

**Open window maximized** (Settings, off by default) starts the window
maximized. It stays a normal window: the title bar's restore button returns it
to 1280 × 800. The setting applies from the next launch.

## Updates

The app checks for a new release at startup and hourly. An available update
shows a **1** badge on the gear; nothing pops up on its own. Choose **Check for
updates** in the gear menu to check immediately.

On Windows and macOS, an installed copy can use **Install and restart** to
download the signed update, install it, and relaunch. The Windows portable zip
and Linux packages use the same dialog to open the
[download page](https://oflh.karimzouine.com/#download); unpack or install the
new build yourself. When updating a portable zip, move the existing `data`
folder into the new folder.

**About OFLH** in the gear menu shows the installed version, commit, OS, and
license, with a button to copy them for bug reports.

**Donate**, at the bottom right, opens Buy Me a Coffee, GitHub Sponsors, or
PayPal in your browser.


<a id="windows-portable-zip"></a>

## Windows portable zip

Use the portable zip when you do not want to run the installer or need to keep
the app and its settings in one folder, for example on a USB drive. Extract
`oflh-desktop.windows.<arch>-portable.zip`, then run `oflh-desktop.exe`. No
administrator rights are needed to start it. Administrator permission is
requested only if you confirm ending a protected process.

Settings, recent targets, and the interface theme live in the `data` folder
next to the executable. The empty `portable` file next to the executable is
what turns this on; do not delete it. The package does not add Explorer
context-menu entries or an uninstaller: delete the folder to remove it.

The portable build uses the Microsoft Edge WebView2 Runtime already present on
Windows 10 (April 2018 or later) and Windows 11. If the app says the runtime is
missing, install it from
[Microsoft](https://developer.microsoft.com/microsoft-edge/webview2/).

## Linux archive installation

Use the archive when a `.deb` or `.rpm` doesn't suit your distribution. Download
`oflh-desktop.linux.amd64.tar.gz` (x86-64) or `oflh-desktop.linux.arm64.tar.gz`
(AArch64) from
[GitHub Releases](https://github.com/karimz1/open-file-lock-handle/releases),
verify it against `checksums.txt`, and run it from your graphical session:

```sh
sha256sum --ignore-missing -c checksums.txt
tar -xzf oflh-desktop.linux.amd64.tar.gz
./oflh-desktop/oflh-desktop
```

No root, package manager, or `PATH` change is needed. To update, download the
new archive and extract it into a fresh directory.

The archive contains the executable but not its system libraries. It needs a
glibc at least as new as Ubuntu 24.04's, GTK 3, WebKitGTK 4.1, and libsoup 3.
musl-based distributions such as Alpine are not supported. On Arch Linux:

```sh
sudo pacman -Syu webkit2gtk-4.1 gtk3
```

CI extracts and launches the archive as an unprivileged user on Ubuntu and
Fedora (x86-64 and ARM64) and on Arch Linux (x86-64).


## Wait until free

Start waiting from a result's context menu or details:

- **Wait for file to become free** watches the selected file or folder across
  all processes. Each entry under **Matching files** has this action, so a
  drive-root inspection can wait for one PDF without watching the whole drive.
- **Wait for process exit** watches the selected PID and its captured birth
  identity. Process exit does not mean its files are free; other processes may
  still have them open. This mode only notifies and has no file follow-up.
- **Wait for port to become free** watches the selected port number across all
  local bindings, independently of the file inspection or search text.

The dialog shows the exact target. **Set a time limit** enables a deadline of
1 to 86,400 seconds; leaving it off waits until completion or cancellation.
Checks run once per second on the background worker. Nothing is terminated.
The status banner names the target and lets you cancel without changing the
accepted inspection. Only one wait runs at a time.

When a confirming scan reports no matching holders, OFLH shows a desktop
notification and brings the window forward. You can instead select reveal,
delete, move or rename before starting. For a move, choose the destination folder
in the dialog and review the resulting path before starting. For a rename,
enter one filename, including its extension, in the current folder. Paths,
reserved device names and invalid filename characters are rejected. A fresh scan
runs immediately before the selected action and refuses it if a holder returns.
Moving, renaming and deletion require an explicit checkbox for the displayed
target and never happen just because a wait completed. Changing the destination
or name resets this confirmation. Existing destination entries are never
replaced. Moves across filesystems are not copied automatically; if unsupported,
the original remains in place and the action reports an error. Deletion is
permanent: it bypasses the Recycle Bin or Trash, and a folder is deleted with
everything in it.

After a successful move or rename, OFLH opens the new location in the file
manager and selects the result, keeping focus there. The status and desktop
notification name the actual resulting path only after the action completes.
If opening the file manager fails, the status still shows the successful
filesystem action and new path, with a separate warning.

Starting a new wait resets the
follow-up to **Notify only**. Notifications and follow-ups belong to the
specific wait; cancelled or replaced results cannot complete a newer wait.
