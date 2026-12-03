# Terminal guide

`oflh` is an interactive terminal app. It shows which processes use a file,
folder, or local port, lets you search and drill into the results, and can ask
a process to exit. For installation, see the [README](../README.md#install).

- [Usage](#usage)
- [Scripting without a terminal](#scripting)
- [Reading the results](#file-inspection)
- [Search](#search)
- [Ports](#ports)
- [Process actions](#process-actions)
- [Other users and sessions](#sessions)
- [Refresh and cancel](#refresh-and-cancel)
- [Keyboard reference](#keyboard-reference)
- [Languages](#terminal-languages)
- [Release notices](#release-notices)
- [Terminal requirements](#terminal-support)

## Usage

```text
oflh [OPTIONS] [PATH]
```

| Command | What it shows |
| --- | --- |
| `oflh` | Processes using anything under the current directory |
| `oflh ./build` | Processes using `./build` or anything below it |
| `oflh ./build/plugin.dll` | Processes using that one file |
| `oflh /` or `oflh 'C:\'` | Processes using anything on the filesystem or drive |
| `oflh --ports` | All local TCP listeners and bound UDP sockets |
| `oflh --port 3000` | Only bindings on local port 3000 |
| `oflh --ports ./project` | Ports owned by processes that use `./project` |
| `oflh --port 5040 ./project` | The same, filtered to port 5040 |

| Option | Effect |
| --- | --- |
| `--ports` | Start in the Ports tab |
| `--port PORT` | Start in the Ports tab filtered to one port (1–65535) |
| `--language en\|de\|zh\|system` | Interface language; `system` (default) follows the locale |
| `--no-update-check` | Never contact the network to check for releases |
| `--version` | Print the version and build provenance |
| `--help`, `-h` | Print help in the selected language |

Put options before `PATH`; anything after the path is treated as a second path
and rejected. Use `--` to pass a path that starts with a dash:
`oflh -- --weird-name`. Quote paths that contain spaces.

oflh needs an interactive terminal. When stdin or stdout is redirected it exits
with status 1 and the message `an interactive terminal is required`. Invalid
options exit with status 2.

<a id="scripting"></a>
## Scripting without a terminal

`oflh check` performs one inspection and exits. It works with redirected stdin
and stdout, on files, folders, and local ports:

```sh
oflh check ./build/app
oflh check --json ./build
oflh check --port 3000 --json
```

Without `--json`, a free target produces one line; a held target produces a
holder count and up to five process names. Diagnostics and coverage warnings
go to stderr. `--language` selects the human-message language; JSON keys remain
English.

| Exit code | Meaning |
| --- | --- |
| 0 | Free: no matching file/folder usages or local port bindings |
| 1 | Held: at least one matching holder or binding |
| 2 | Bad arguments or usage |
| 3 | Inspection failed, was cancelled, or is unsupported |

With `--ports` and no `--port`, the check lists port bindings: `oflh check --ports`
is held when any local binding exists, and `oflh check --ports ./project` is held
when a process using `./project` has one. File usages are not part of that
listing; run `oflh check ./project` for them.

With `--json`, stdout contains exactly one object. **Schema version 1** is stable;
future versions may add fields, so consumers must ignore unknown fields. The
`target` is `{ "kind": "path", "path": "..." }`,
`{ "kind": "port", "port": 3000 }`, or `{ "kind": "ports" }` for
`oflh check --ports` without a path. `free` uses the same free/held definition as
`oflh wait`. `processes[]` contains `pid`, `name`, `user`,
`executable`, `usages[]`, and `ports[]`. Usages contain `path`, `relation`,
`access`, `deleted`, and `lock` (text evidence or `null`); ports contain
`protocol` (`tcp` or `udp`), `address`, and `number`. `warnings` contains
partial-inspection notices, which do not by themselves make a target held.
Native paths that are not valid UTF-8 use the Unicode replacement character;
the scan itself retains the original native path.

<a id="file-inspection"></a>

## Reading the results

The header shows the inspected target. A folder target includes everything
below it. There are three tabs:

**1 Processes** groups observations by process: PID, name, user, CPU, memory,
access mode, port count, and the best-matching path (`+N` means N more matching
paths).

**2 Locked files** lists only observations with lock or sharing-conflict
evidence. See [platform support](platform-support.md#lock-evidence) for what
counts as evidence on each OS.

**3 Ports** lists local port bindings; see [Ports](#ports).

For example, a folder scan in **Processes** looks like this (abridged from
the terminal snapshot tests):

```text
  oflh   1 Processes  2 Locked files  3 Ports
  /build  ·  MANUAL · r refresh
  1 of 1 processes · sort: pid
     PID     PROCESS   USER    CPU%   RAM        ACCESS      PORTS  MATCHED PATH
     424242  dotnet    alice   2.4%   31.0 MiB   read/write  0      FileLockExampleCli.dll +2
```

Press `Enter` on a process to open its details: every matching file with its
relation and access mode, plus executable, working directory, parent, CPU,
memory, and ports. In details, `l` limits the list to lock evidence and `←`/`→`
scroll a long path.

```text
  oflh  /  process details
  dotnet   PID 424242 · alice
  EXE /usr/bin/dotnet
  CWD /build
  PARENT parent (424241)
  CPU 2.4% machine · RAM 31.0 MiB RSS
  ALL USAGES · 3 of 3 usages · 1 locked files   1 / 3
  FILE                          RELATION   ACCESS       DIRECTORY
  FileLockExampleCli.dll        locked     read/write   /build
  FileLockExampleCli.deps.json  open       unknown      /build
  other.dll                     open       unknown      /build
  SELECTED PATH · locked · read/write
  /build/FileLockExampleCli.dll · POSIX WRITE
```

The **RELATION** column says how the process references the file:

| Relation | Meaning |
| --- | --- |
| `open` | Open file descriptor or handle |
| `cwd` | The process's working directory (Linux and macOS) |
| `executable` | The process's own executable |
| `mapped` | Memory-mapped file or loaded module (DLL, shared library) |
| `locked` | Open, with lock or sharing-conflict evidence |
| `restart manager` | Windows Restart Manager reports this process as a user of the file |
| `native file user` | Windows file-user query reports this process as a user of the file |

The last two do not prove that process holds a lock. **ACCESS** shows the
observed mode: `read`, `write`, `read/write`, `execute`, `directory`, `mapped`,
`reference`, or `unknown`. It describes how the file was opened, not live I/O.

The side panel (toggle with `i`) appears on wide terminals and shows the
selected process's parent tree, metrics, ports, and executable. CPU is the share
of the whole machine (100% = all cores) over the last sample; RAM is RSS on Unix
and working set on Windows. A dash means the value could not be measured.

When a scan could not see everything, for example because of permissions, the
footer says *Results may be incomplete*. Press `?` for the details.

## Search

Press `/`, type, then `Enter` to keep the filter or `Esc` to discard it. The
list updates as you type. Search is case-insensitive and applies to process
names, PIDs, paths, and the relation/access labels above.

| Query | Matches |
| --- | --- |
| `dll` | Any name or path containing `dll` |
| `MIMJWT` | Initials of words: `Microsoft.IdentityModel.JsonWebTokens.dll` |
| `FLEC.` | Initials followed by a dot: `FileLockExampleCli.dll` |
| `FLEC*.json` | Initials, anything, then `.json`: `FileLockExampleCli.deps.json` |
| `micro*dll` | `micro`, then anything (including `/`), then `dll` |
| `*.dll` | Any field containing `.dll`, including `plugin.dll.backup` |
| `node mapped` | Both terms must match |
| `pid:424242` | That process ID only |

Initials match the starts of words; scattered letters do not match. Punctuation
is literal. Matches in a file or process name rank above matches that occur
only in a folder name, unless you sort by another column (`n` name, `p` PID,
`m` RAM, `c` CPU).

File-related terms carry over into process details, so the details view opens
already filtered. To see every file a process uses, clear the detail search with
`/`, `Ctrl+U`, `Enter`. Search and filters stay active across refreshes.

## Ports

Press `3` or start with `oflh --ports`. Each row is one address, protocol, and
port; IPv4 and IPv6 are listed separately.

```text
  5 bindings · ALL PORTS · s scope
    PORT   PROTO PID      PROCESS           ADDRESS     STATE   THIS PATH
    3000   TCP   424242   dotnet            127.0.0.1   LISTEN  yes
    3000   TCP   424242   dotnet            ::1         LISTEN  yes
    3000   TCP   424243   other-project     127.0.0.1   LISTEN  —
    5300   UDP   424242   dotnet            127.0.0.1   BOUND   yes
    9000   TCP   —        owner unavailable 0.0.0.0     LISTEN  —
```

TCP rows are listening sockets only, not established connections. UDP rows are
bound sockets, including client sockets, so `BOUND` does not mean a server is
listening. *owner unavailable* means oflh could not confirm which process owns
the socket; such rows cannot be terminated.

**Scope.** Without a path, the tab shows all ports. With a path
(`oflh --ports ./project`) it starts in **THIS PATH**, which shows only ports of
processes that also use that path. Press `s` to switch between the two. THIS
PATH does not prove the project created the socket, and on Windows some dev
servers only appear under ALL PORTS because their working directory cannot be
read.

**Port search** uses its own query, separate from file search:

| Query | Matches |
| --- | --- |
| `50` | Port numbers containing 50, such as 5040 |
| `port:3000` | Exactly port 3000 (not 13000, not a PID) |
| `tcp port:3000` | TCP listeners on 3000 |
| `udp`, `ipv6`, `127.0.0.1` | Protocol, address family, or address |
| `node port:3000` | Process text and exact port must both match |

**Docker.** When the local Docker Engine responds, the Ports tab also shows
which container publishes a host port, with the same labels as the desktop app:
`Docker · container` for a port that only Docker publishes, and
`process · Docker · container` when a host process (usually the Docker port
proxy) also holds the socket. Docker-only rows have no PID and no socket state.
The side panel of the selected port shows the mapping, for example
`Docker · imgcompress · 3001 → 5000/TCP`. Searching for a container name finds
its ports. If exactly one container publishes the selected port, `c` or `k`
opens **Stop container?**, with the same text as the desktop app and **Cancel**
preselected. The container is stopped gracefully; there is no force option, so
`x` on such a row only explains that you can press `c`. If several containers
publish the port, oflh does not guess and asks you to stop the container in
your container manager. After a container stops, the status line shows
`r: Check again`.

**From a port to its files.** `Enter` opens the owner's port details, `f` shows
the files it uses, `p` returns to its ports, and `Esc` goes back. If you started
without a path, opening an owner re-targets the file scan to that process's
working directory (or its executable's folder); the header shows which folder
was chosen. If you gave a path, the target stays fixed.

## Docker

When the local Docker Engine responds, a fourth tab **4 Docker** appears next
to Ports. It lists running and stopped containers like the desktop Docker panel.

| Key | Action |
| --- | --- |
| `/` | Search by name, image, ID, state, host address, protocol, host port, or container port |
| `f` | Cycle the state filter: all states, running, stopped |
| `c` | Stop the selected running container, or start it when it is stopped |
| `s` | Start the selected stopped container |
| `p` | Remove stopped containers (preview of count and writable-layer size first) |
| `r` / `F5` | Reload the container list |

Every container action opens a confirmation with the container name and
**Cancel** preselected; use `Tab` or `←` `→` to choose the action and `Enter`
to confirm. Containers are stopped gracefully, never force-killed. **Remove
stopped containers** deletes stopped containers and their writable layers, and
keeps images, volumes, and build cache. If the Engine stops responding, the
Docker tab disappears.

## Process actions

The usual way to free a file or port is to close the program that holds it.
oflh can do that for you:

| Key | Action |
| --- | --- |
| `Space` | Select or deselect the current process |
| `Ctrl+A` | Select or deselect all visible processes |
| `k` | Request normal termination of the selection, or the current process |
| `x` | Force-kill the selection, or the current process |
| `K` / `X` | Same, but with no selection they target **all filtered processes** |

Normal termination sends `SIGTERM` on Linux and macOS and a window-close
request (`WM_CLOSE`) on Windows. Windows console and service processes have no
window and may need `x`. Normal termination never escalates to force on its own.

Every action opens a confirmation that lists all targets, including selected
processes hidden by the current filter, with **Cancel** preselected:

```text
  FORCE KILL 1 processes?
  Immediate termination: no cleanup. Unsaved work may be lost.

  Affected processes (including selections hidden by filters):
    424242    dotnet

  ▶ Cancel      Force kill
```

### What the confirmation shows

Since 0.9 the confirmation also says what ending each process will affect. Press
`d` to expand or collapse the details, and `Space` on a capped list to show all
of its items:

- **Windows** (Windows only): the open top-level windows that close with the
  program, for example every open document of an editor. Linux and macOS show
  that the window list is not available on that platform.
- **Background processes**: running child processes. oflh does not end them;
  some may exit together with their parent.
- **Files** and **Ports**: the other files the process has open and the ports
  it holds, taken from the latest scan.
- **Service**: when a service manager runs the process (a Windows service, a
  systemd unit on Linux, or a launchd job in your user domain on macOS), the
  confirmation warns that the service will probably restart it right away.
  Detection is best effort.
- On Windows, processes the system needs (such as `csrss.exe` or
  `services.exe`) carry a warning that ending them can crash the PC.

A trimmed example from the snapshot tests:

```text
  Close Blender?
  OFLH asks the program to close. Unsaved work may be lost.

  Processes (filtered ones included):
    424242    Blender
              Blender closes completely, with all 7 open windows, such as “scene1.blend -
              Blender”.
              1 background process keeps running.
              Windows (7)
                scene1.blend - Blender
                …
                ▾ +2 more · Space show all 7
              Background processes (1)
                python3  PID 4100
                Background processes are not closed; some may exit with it.
              Files (3)
                FileLockExampleCli.dll  /build
                …
              Ports (1)
                5432  TCP 127.0.0.1
  Files and ports come from the latest scan.

  ▶ Cancel      Close
  Tab / ←→ choose · d details · Enter confirm · Esc cancel
```

A long confirmation scrolls with `↑`/`↓` and `PgUp`/`PgDn`.

Before sending anything, oflh checks that each PID still belongs to the same
process (PID plus start time). Protected processes and parents that could not
be identified cannot be stopped. A successful request triggers a refresh, but
does not guarantee the process has exited.

### Act on a parent process

A worker process often belongs to a larger app. Press `Tab` or `→` to focus the
parent tree in the side panel. The current process is highlighted; `↑` moves
toward its parents and `↓` back. In the tree, `k` and `x` apply only to the
highlighted node and ignore the main selection. `Esc`, `←`, or `Tab` leaves the
tree.

The tree keeps the processes it captured across refreshes. Stopping a parent
may close its application and affect its children, but oflh does not
recursively kill the tree. Save your work first.

<a id="sessions"></a>

### Other users and sessions

On shared Windows and Linux machines, process details show a `SESSION` line
with the owner, the login session (console, RDP, SSH, terminal, X11, Wayland,
or services), its state, how long it has been in that state, and the remote
client for RDP and SSH. Your own session is marked as such. macOS shows the
owner only.

`L` asks to sign out the user of the selected process's session. The prompt
lists the programs that will close and starts on **Cancel**. Signing out
another user needs administrator rights on Windows; on Linux it always needs
root. oflh checks the session again before acting and does nothing if it
changed.

> This section depends on [#138](https://github.com/karimz1/open-file-lock-handle/pull/138).

## Refresh and cancel

| Key | Action |
| --- | --- |
| `r` or `F5` | Rescan now |
| `a` | Toggle automatic rescans, five seconds after each scan finishes |
| `z` | Cancel the running scan |

While a scan runs, the previous results stay usable and the progress line shows
elapsed time and how many processes and resources have been visited (there is no
total, so no percentage). Further refresh requests are ignored until it
finishes. Cancellation is cooperative: an OS call already in progress finishes
first. Automatic refresh pauses while you edit a search, read help or a
confirmation, or focus the parent tree.

## Keyboard reference

Press `?` in the app for the complete list.

Lists that do not fit show their position in the header (for example
`1–11 of 60 ↕`) and a scrollbar on the right edge. This applies to the process
and port tables, process details, the help screen, and the confirmation.

| Key | Action |
| --- | --- |
| `1` / `2` / `3` / `4` | Processes / Locked files / Ports / Docker (when available) |
| `c` | Stop the container behind the selected port, or stop/start the selected container in Docker; otherwise sort by CPU |
| `↑` `↓` `PgUp` `PgDn` `Home` `End` | Move (`j`, `g`, `G` also work) |
| `Enter` | Open process details |
| `Esc` | Back, clear search, or clear selection |
| `/` | Edit search; `Enter` applies, `Esc` cancels |
| `Tab` / `→` | Focus the parent tree |
| `i` | Show or hide the side panel |
| `n` / `p` / `m` / `c` | Sort by name / PID / RAM / CPU |
| `s` | Ports: switch between THIS PATH and ALL PORTS |
| `f` / `p` / `l` | Details: files / ports / lock evidence only |
| `Space` / `Ctrl+A` | Select one / all visible |
| `k` / `x` / `K` / `X` | Terminate / force-kill (see [actions](#process-actions)) |
| `L` | Sign out the selected process's session user (see [sessions](#sessions)) |
| `d` | Confirmation: show or hide what each target affects |
| `r` / `F5` / `a` / `z` | Refresh / refresh / auto-refresh / cancel scan |
| `u` / `U` / `b` | Check for release / open release page / dismiss notice |
| `R` / `D` | Open the GitHub repository / donation page |
| `q` / `Ctrl+C` | Quit (`q` types a letter while editing search) |

<a id="terminal-languages"></a>

## Languages

The interface and `--help` are available in English, German, and Simplified
Chinese:

```sh
oflh --language de .
oflh --language zh --help
```

The default, `--language system`, uses the first non-empty `LC_ALL`,
`LC_MESSAGES`, or `LANG`, then the Windows user locale. Region variants such as
`de_DE.UTF-8` or `zh-CN` resolve to the matching language; anything else falls
back to English. Shortcuts, search tokens (`read`, `mapped`, `locked`, `tcp`,
`port:3000`), file names, and OS error text are the same in every language.

## Release notices

Release builds check for a newer stable version at startup and an hour after
each check. If one exists, a single footer line says so; nothing else on screen
moves. Press `u` to check now, `U` to open the release page, or `b` to hide the
notice for this session. oflh never installs updates itself.

The check fetches a version manifest from the OFLH website over HTTPS, with
GitHub as a fallback. It sends no paths, process data, or credentials. It does
not use proxy settings, so it may fail behind a proxy; automatic failures are
silent. Disable it with `--no-update-check`. Development builds never check.

<a id="terminal-support"></a>

## Terminal requirements

Any terminal emulator with Unicode and true-color support works. Wider windows
show the side panel; narrow ones switch to a compact layout. Confirmations need
enough room to list their targets and will ask you to enlarge the window
otherwise.

### Windows drive roots and paths

Inspect a drive root with `oflh 'C:\'` in PowerShell or `oflh C:\` in Command
Prompt. Paths are displayed in their familiar drive or UNC form (`C:\`,
`\\server\share`) while oflh keeps the exact native path internally. Names that
only make sense in the extended namespace (devices, reserved names, trailing
dots or spaces, alternate streams) keep their `\\?\` prefix. On Linux and macOS,
a backslash is an ordinary filename character.


## Wait until a target is free

`oflh wait PATH` and `oflh wait --port 3000` poll the same native inspection as the
interactive app without opening a TTY. No process is stopped. Any matching
reported usage or binding keeps the target held; a free scan is the final
confirmation, not process-exit detection or a watched PID. `wait` uses the same
free/held rule as `check` for the same options: with a path, `--port` and
`--ports` count only bindings of processes that use that path.

The default interval is one second. `--poll-interval SECONDS` changes it and
`--timeout SECONDS` sets a deadline. Values are positive whole seconds. Signals
such as Ctrl+C cancel cooperatively. Exit codes are **0** when a scan confirms
free, **4** on timeout, **130** on cancellation, **2** for bad arguments, and
**3** for inspection failures, extending the codes from `check`. On timeout,
stderr also names up to five processes that still hold the target.

In the interactive terminal press **w** to wait for the current target; a
Ports view with a `port:3000` filter waits for that local binding. Press **z**
to cancel. Auto-refresh pauses so scans never overlap. `--wait-timeout SECONDS`
configures the optional deadline for this interactive wait. The status line
shows elapsed time and whether the wait succeeded, timed out or was cancelled.
