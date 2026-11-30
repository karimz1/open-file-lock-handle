import { readFileSync } from "node:fs";
import { test, expect, type Locator, type Page } from "@playwright/test";
import {
  assertNoWatchedVirtualRowViolations,
  assertVirtualRowsLayout,
  watchVirtualRowLayout,
} from "./virtualRowLayout";
import { countRenders, installRenderProbe, updates } from "./renderProbe";

/** Matches App.tsx: shortcut titles use ⌘ on Apple platforms and Ctrl elsewhere. */
async function commandModifier(page: Page): Promise<"⌘" | "Ctrl"> {
  const platform = await page.evaluate(() => navigator.platform);
  return /Mac|iPhone|iPad/.test(platform) ? "⌘" : "Ctrl";
}

/** Wait until a box has stayed still for two consecutive reads after a resize. */
async function stableBoundingBox(locator: Locator) {
  let previous: { x: number; y: number; width: number; height: number } | null =
    null;
  await expect
    .poll(async () => {
      const box = await locator.boundingBox();
      if (!box) return false;
      const same =
        previous !== null &&
        previous.x === box.x &&
        previous.y === box.y &&
        previous.width === box.width &&
        previous.height === box.height;
      previous = box;
      return same;
    })
    .toBe(true);
  return previous!;
}

// Synthetic IPC fixtures are test-only. The production bundle always invokes Rust.
const documentationScreenshotPath = (filename: string) =>
  process.env.OFLH_UPDATE_SCREENSHOTS === "1"
    ? `../../../images/${filename}`
    : `test-results/${filename}`;

test.beforeEach(async ({ page }) => {
  if (process.env.OFLH_NATIVE_ICON_PATH) {
    const icon = readFileSync(process.env.OFLH_NATIVE_ICON_PATH, "utf8");
    await page.addInitScript((icon) => {
      (window as any).__nativeApplicationIcon = icon;
    }, icon);
  }
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("theme-test-initialized")) {
      localStorage.setItem("oflh-theme", "light");
      sessionStorage.setItem("theme-test-initialized", "1");
    }
  });
  await page.addInitScript(() => {
    const calls: { command: string; args: Record<string, unknown> }[] = [];
    const callbacks = new Map<number, (payload: unknown) => void>();
    const callbackEvents = new Map<number, string>();
    let callbackId = 0;
    let terminated = false;
    let dockerStopped = false;
    const dockerContainers = [
      {
        id: "a".repeat(64),
        name: "web-fixture",
        image: "example:web",
        state: "running",
        writable_bytes: 1024,
        ports: [
          {
            address: "0.0.0.0",
            number: 3001,
            destination: 5000,
            protocol: "TCP",
          },
          { address: "::", number: 5353, destination: 53, protocol: "UDP" },
        ],
      },
      {
        id: "b".repeat(64),
        name: "old-fixture",
        image: "example:old",
        state: "exited",
        writable_bytes: 2048,
        ports: [],
      },
    ];
    let refreshCount = 0;
    const processRows = Array.from({ length: 1500 }, (_, index) => ({
      key: `${4000 + index}:18446744073709551615:0/exe`,
      process_key: `${4000 + index}:18446744073709551615:0`,
      name: ["Blender", "node", "rust-analyzer", "cargo", "FixtureWorker"][
        index % 5
      ],
      pid: 4000 + index,
      user: "developer",
      path: "/workspace/project/target/debug/fixture",
      path_ref: `1:${index}:exe`,
      icon_ref: `1:${index}:exe`,
      relation: "process",
      access: "unknown",
      evidence: null,
      evidence_label: null,
      deleted: false,
      memory: 73400320,
      cpu: null,
      usages: 12,
      actionable: true,
      port: null,
    }));
    const portRows = [
      {
        ...processRows[0],
        key: "4000:18446744073709551615:0/TCP-127.0.0.1:8080",
        port: {
          protocol: "TCP",
          state: "LISTEN",
          address: "127.0.0.1",
          number: 8080,
          endpoint: "127.0.0.1:8080",
          reference: "1:0:port-0",
        },
      },
      {
        ...processRows[1],
        key: "0:0:0/UDP-[::]:5353",
        name: "owner unavailable",
        path: "",
        memory: null,
        cpu: null,
        pid: 0,
        process_key: "0:0:0",
        actionable: false,
        port: {
          protocol: "UDP",
          state: "BOUND",
          address: "::",
          number: 5353,
          endpoint: "[::]:5353",
          reference: "1:1:port-0",
        },
      },
    ];
    const flags = new URLSearchParams(location.search);
    if (flags.has("manyDocker")) {
      for (let index = 1; index <= 40; index++) {
        dockerContainers.push({
          id: index.toString(16).padStart(64, "0"),
          name: `worker-${index}`,
          image: "example:worker",
          state: "running",
          writable_bytes: 0,
          ports: [],
        });
      }
    }
    if (flags.has("dockerPorts") || flags.has("dockerBackend")) {
      const native = flags.has("dockerBackend");
      portRows.push({
        ...(native ? processRows[0] : portRows[1]),
        key: native
          ? "4000:18446744073709551615:0/TCP-0.0.0.0:3001"
          : "0:0:0/TCP-0.0.0.0:3001",
        name: native ? "com.docker.backend.exe" : "Docker",
        port: {
          protocol: "TCP",
          state: native ? "LISTEN" : "",
          address: "0.0.0.0",
          number: 3001,
          endpoint: "0.0.0.0:3001",
          reference: native ? "1:0:port-1" : "1:1:port-1",
          docker_only: !native,
          can_stop_docker: true,
          docker: [{ name: "imgcompress", container_port: 5000 }],
        } as (typeof portRows)[number]["port"],
      });
    }
    let status = {
      generation: 1,
      revision: 1,
      scanning: false,
      elapsed_ms: 0,
      last_scan_elapsed_ms: null as number | null,
      progress: {
        phase: "processes",
        processes: 0,
        resources: 0,
        files: 0,
        directories: 0,
      },
      target: "/workspace/project",
      processes: 1500,
      ports: portRows.length,
      usages: 18000,
      warnings: [
        "Some processes could not be inspected because access was denied.",
      ],
      error: null,
      wait: { waiting: false, elapsed_ms: 0, outcome: null, error: null },
      version:
        new URL(location.href).searchParams.get("version") ?? "development",
      commit: "0123456789abcdef0123456789abcdef01234567",
      build_url:
        "https://github.com/karimz1/open-file-lock-handle/actions/runs/1234567890",
      pull_request_url:
        "https://github.com/karimz1/open-file-lock-handle/pull/42",
    };
    if (new URL(location.href).searchParams.has("empty-target")) {
      status = {
        ...status,
        revision: 0,
        target: "",
        processes: 0,
        ports: 0,
        usages: 0,
      };
    }
    let recentTargets = [
      { id: 1, display: "/workspace/project" },
      { id: 2, display: "/workspace/another-project" },
      { id: 3, display: "/tmp/fixture" },
      ...Array.from({ length: 9 }, (_, index) => ({
        id: index + 4,
        display: `/workspace/generated-${index}`,
      })),
    ];
    Object.assign(window, {
      __testCalls: calls,
      __waitFree: () => {},
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
      __TAURI_INTERNALS__: {
        metadata: {
          currentWindow: { label: "main" },
          currentWebview: { windowLabel: "main", label: "main" },
        },
        transformCallback(callback: (payload: unknown) => void) {
          callbacks.set(++callbackId, callback);
          return callbackId;
        },
        unregisterCallback(id: number) {
          callbacks.delete(id);
          callbackEvents.delete(id);
        },
        async invoke(command: string, args: Record<string, any> = {}) {
          calls.push({ command, args });
          if (command === "plugin:event|listen") {
            callbackEvents.set(args.handler, args.event);
            if (args.event === "scan-status")
              (window as any).__waitFree = callbacks.get(args.handler);
            return 1;
          }
          if (command === "plugin:event|unlisten") return;
          if (command === "update_mode")
            return (window as any).__updateMode ?? "install";
          if (command === "plugin:resources|close") return;
          if (command === "plugin:updater|check") {
            if ((window as any).__updateCheckFails)
              throw new Error("Synthetic update endpoint failure");
            return (window as any).__updateMetadata ?? null;
          }
          if (command === "plugin:updater|download_and_install") {
            if ((window as any).__updateInstallFails)
              throw new Error("Synthetic update signature failure");
            return;
          }
          if (command === "plugin:process|restart") return;
          if (command === "system_info") return { os: "linux", arch: "x86_64" };
          if (command === "status") {
            if (status.scanning && (window as any).__failProgressForTest)
              throw new Error("Synthetic progress failure");
            if (status.scanning) {
              status = {
                ...status,
                elapsed_ms: status.elapsed_ms + 250,
                progress: {
                  phase: "files",
                  files: status.progress.files + 128,
                  resources: 512,
                  processes: 32,
                  directories: 4,
                },
              };
            }
            return status;
          }
          if (command === "cancel" && (window as any).__failCancelForTest)
            throw new Error("Synthetic cancel failure");
          if (command === "cancel")
            return (status = {
              ...status,
              generation: status.generation + 1,
              scanning: false,
            });
          if (
            command === "wait_for_selection" &&
            args.request.delete_after &&
            (window as any).__protectedDelete
          )
            throw {
              kind: "protected_delete_target",
              message:
                "OFLH does not delete drive roots, home folders, or system folders",
              os_code: null,
              details: null,
            };
          if (command === "wait_for_selection") {
            const waiting = (status = {
              ...status,
              wait: {
                ...status.wait,
                id: ((status.wait as any).id ?? 0) + 1,
                target: {
                  kind: args.request.target.kind,
                  display:
                    args.request.target.kind === "process"
                      ? "FixturePdfEditor (PID 4000)"
                      : args.request.target.kind === "port"
                        ? "Port 8080"
                        : "/build/documents/Bestellbestätigung .pdf",
                },
                waiting: true,
                elapsed_ms: 500,
                outcome: null,
                error: null,
              },
            } as typeof status);
            if ((window as any).__emitWaitFree) {
              const freeStatus = {
                ...waiting,
                wait: { ...waiting.wait, waiting: false, outcome: "free" },
              };
              setTimeout(() => {
                status = freeStatus as typeof status;
                (window as any).__waitFree({
                  event: "scan-status",
                  payload: freeStatus,
                });
              }, 100);
            }
            return waiting;
          }
          if (command === "cancel_wait") {
            return (status = {
              ...status,
              wait: {
                ...status.wait,
                waiting: false,
                elapsed_ms: 500,
                outcome: "failed",
                error: {
                  kind: "cancelled",
                  message: "Cancelled",
                  os_code: null,
                },
              },
            });
          }
          if (command === "notify_wait_free") return;
          if (command === "choose_wait_destination") {
            const folders = (window as any).__waitFolders;
            const folder = folders
              ? (folders.shift() ?? null)
              : { display: "/build/destination", reference: "folder-1" };
            if (folder) (window as any).__chosenWaitFolder = folder;
            return folder;
          }
          if (command === "wait_follow_up") {
            if ((window as any).__holdWaitFollowUp)
              await new Promise<void>((resolve) => {
                (window as any).__releaseWaitFollowUp = resolve;
              });
            if ((window as any).__failWaitFollowUp)
              throw {
                kind: "io",
                message: "Synthetic move failure",
                os_code: 5,
              };
            const folder = (window as any).__chosenWaitFolder;
            if (
              args.action === "move" &&
              args.destination !== folder?.reference
            )
              throw new Error("Unknown native folder reference");
            const path =
              args.action === "move"
                ? `${folder.display}/Bestellbestätigung .pdf`
                : args.action === "rename"
                  ? `/build/documents/${args.newName}`
                  : args.action === "delete"
                    ? null
                    : "/build/documents/Bestellbestätigung .pdf";
            const reveal_error = (window as any).__failWaitReveal
              ? {
                  kind: "io",
                  message: "Synthetic file manager failure",
                  os_code: 5,
                }
              : null;
            if (path && !reveal_error)
              ((window as any).__revealedWaitPaths ??= []).push(path);
            return {
              action: args.action,
              path,
              reveal_error,
              notification_error: null,
            };
          }
          if (command === "focus_window") return;
          // Terminal-server fixture: several people signed in at once.
          const multi = (window as any).__multiUser as
            { elevated: boolean; os?: string } | undefined;
          const sessionsFixture = [
            {
              id: "1",
              user: "karim",
              domain: "TS01",
              kind: "console",
              state: "active",
              client: null,
              tty: null,
              since: Math.floor(Date.now() / 1000) - 3 * 3600,
              own: true,
            },
            {
              id: "3",
              user: "max.muster",
              domain: "CORP",
              kind: "rdp",
              state: "active",
              client: "LAPTOP-7",
              tty: null,
              since: Math.floor(Date.now() / 1000) - 2 * 3600,
              own: false,
            },
            {
              id: "5",
              user: "anna.schmidt",
              domain: "CORP",
              kind: "rdp",
              state: "disconnected",
              client: "PC-ANNA",
              tty: null,
              since: Math.floor(Date.now() / 1000) - 5 * 3600,
              own: false,
            },
          ];
          const ownerOf = (pid: number) => {
            const index = pid - 4000;
            if (index % 7 === 6)
              return { user: "SYSTEM", service: true, session: null };
            const session = sessionsFixture[index % 3];
            return { user: session.user, service: false, session };
          };
          const gate = (own: boolean) =>
            multi?.os === "linux"
              ? multi.elevated
                ? "available"
                : "requires_root"
              : multi?.elevated || own
                ? "available"
                : "requires_admin";
          if (command === "share_files")
            return multi && multi.os !== "linux"
              ? {
                  close: multi.elevated ? "available" : "requires_admin",
                  error: null,
                  files: ((window as any).__shareFiles ??= [
                    {
                      id: 71,
                      path: "C:\\Shares\\Finance\\Q3-report.xlsx",
                      user: "anna.schmidt",
                      client: "PC-ANNA",
                      locks: 2,
                      write: true,
                    },
                    {
                      id: 72,
                      path: "C:\\Shares\\Finance\\budget.docx",
                      user: "max.muster",
                      client: "LAPTOP-7",
                      locks: 0,
                      write: false,
                    },
                  ]),
                }
              : { close: "unsupported", files: [], error: null };
          if (command === "prepare_close_file") {
            const file = (window as any).__shareFiles.find(
              (item: any) => item.id === args.id,
            );
            return { ticket: "close-ticket", file };
          }
          if (command === "close_file") {
            (window as any).__shareFiles = (window as any).__shareFiles.filter(
              (item: any) => item.id !== 71,
            );
            return;
          }
          if (command === "prepare_sign_out") {
            const owner = ownerOf(Number(String(args.key).split(":")[0]));
            const session = owner.session!;
            const items = processRows
              .filter((row) => ownerOf(row.pid).session?.id === session.id)
              .map((row) => `${row.name} (PID ${row.pid})`);
            return {
              ticket: "sign-out-ticket",
              session,
              processes: {
                items: items.slice(0, 500),
                more: Math.max(0, items.length - 500),
              },
            };
          }
          if (command === "sign_out" || command === "send_message") return;
          if (command === "process_icon") {
            // Blender and node have app icons; the rest use the fallback.
            const index = Number(String(args.reference).split(":")[1]);
            if (index === 0 && (window as any).__nativeApplicationIcon)
              return (window as any).__nativeApplicationIcon;
            const color = ["#e87d0d", "#3c873a"][index % 5];
            return color
              ? `data:image/svg+xml,${encodeURIComponent(
                  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="${color}"/></svg>`,
                )}`
              : null;
          }
          if (command === "recent") return recentTargets;
          if (command === "remove_recent") {
            recentTargets = recentTargets.filter(
              (target) => target.id !== args.id,
            );
            return;
          }
          if (command === "clear_recent") {
            recentTargets = [];
            return;
          }
          if (command === "new_window") {
            if ((window as any).__failNewWindowForTest)
              throw {
                kind: "io",
                message: "Synthetic window launch failure",
                os_code: 5,
              };
            if ((window as any).__holdNewWindowForTest)
              return new Promise<void>((resolve) => {
                (window as any).__finishNewWindow = resolve;
              });
            return;
          }
          if (command === "refresh" && (window as any).__holdRefreshForTest) {
            const acknowledgement = (status = {
              ...status,
              generation: status.generation + 1,
              scanning: true,
            });
            if ((window as any).__delayRefreshAck)
              return new Promise((resolve) => {
                (window as any).__ackRefresh = () => resolve(acknowledgement);
              });
            return acknowledgement;
          }
          if (command === "reveal" && (window as any).__failReveal) {
            throw {
              kind: "desktop_integration",
              message:
                "Could not reveal target; the fallback action also failed",
              os_code: null,
              details:
                "Primary action failed: FileManager1 is unavailable\nFallback action failed: xdg-open failed\nRust backtrace: fixture stack",
            };
          }
          if (
            command === "reveal" &&
            (window as any).__failRevealReferences?.includes(args.reference)
          ) {
            throw {
              kind: "desktop_integration",
              message:
                "The file manager could not open this folder. It may be inaccessible.",
              os_code: 5,
              details:
                "Opening the folder failed: Access is denied. (os error 5)\nRust backtrace: fixture stack",
            };
          }
          if (command === "docker_available") return !flags.has("noDocker");
          if (command === "docker_containers") {
            if (flags.has("holdDocker")) {
              await new Promise<void>((resolve) => {
                (window as any).__releaseDockerForTest = resolve;
              });
            }
            return dockerContainers;
          }
          if (command === "open_docker_port") return;
          if (command === "docker_stats")
            return { cpu_percent: 12.5, memory_bytes: 1048576 };
          if (command === "docker_set_running") {
            if (flags.has("holdDockerStop") && !args.running) {
              await new Promise<void>((resolve) => {
                (window as any).__releaseDockerStopForTest = resolve;
              });
            }
            const container = dockerContainers.find(({ id }) => id === args.id);
            if (!container) throw new Error("Unknown Docker container");
            container.state = args.running ? "running" : "exited";
            return;
          }
          if (command === "docker_prune_stopped") {
            const index = dockerContainers.findIndex(
              ({ state }) => state === "exited",
            );
            if (index < 0) throw new Error("No stopped Docker container");
            return dockerContainers.splice(index, 1)[0].writable_bytes;
          }
          if (command === "prepare_docker_stop") {
            const row = portRows.find(
              ({ port }) =>
                port.number === 3001 &&
                port.reference.replace(/^\d+:/, `${args.revision}:`) ===
                  args.reference,
            );
            if (!row) throw new Error("Unknown Docker port");
            return { ticket: "docker-test", name: "imgcompress" };
          }
          if (command === "stop_docker") {
            if (args.ticket !== "docker-test")
              throw new Error("Invalid ticket");
            const index = portRows.findIndex(
              ({ port }) => port.number === 3001,
            );
            if (index >= 0) portRows.splice(index, 1);
            dockerStopped = true;
            return;
          }
          if (command === "inspect_ports")
            return (status = {
              ...status,
              generation: status.generation + 1,
              revision: status.revision + 1,
              ports: portRows.length,
            });
          if (command === "close_inspection")
            return (status = {
              ...status,
              generation: status.generation + 1,
              revision: 0,
              scanning: false,
              target: "",
              processes: 0,
              usages: 0,
              ports: 0,
              last_scan_elapsed_ms: null,
            });
          if (command === "inspect_dropped")
            return (status = {
              ...status,
              generation: status.generation + 1,
              revision: Math.max(1, status.revision),
              target:
                (window as any).__droppedPathForTest ?? "/workspace/project",
              processes: processRows.length,
              usages: 18000,
            });
          if (command === "inspect")
            return (status = {
              ...status,
              generation: status.generation + 1,
              revision: status.revision + 1,
              target: args.path,
              processes: processRows.length,
              usages: 18000,
            });
          if (["refresh", "revisit", "choose"].includes(command)) {
            if (command === "refresh") refreshCount++;
            return (status = {
              ...status,
              generation: status.generation + 1,
              revision:
                terminated ||
                dockerStopped ||
                (window as any).__advanceRevisionForTest
                  ? status.revision + 1
                  : status.revision,
              ports: dockerStopped ? portRows.length : status.ports,
            });
          }
          if (command === "page" && (window as any).__failNextPageForTest) {
            (window as any).__failNextPageForTest = false;
            throw {
              kind: "io",
              message: "Synthetic result-page failure",
              os_code: 5,
            };
          }
          if (
            command === "page" &&
            (window as any).__holdPagesForTest &&
            args.revision > 1
          ) {
            await new Promise<void>((resolve) => {
              ((window as any).__heldPages ??= []).push(resolve);
            });
          }
          if (command === "page" && (window as any).__pageDelayMsForTest) {
            await new Promise((resolve) =>
              setTimeout(resolve, (window as any).__pageDelayMsForTest),
            );
          }
          const freshRow = (row: (typeof processRows)[number]) => ({
            ...row,
            ...(multi && row.pid
              ? {
                  user: ownerOf(row.pid).user,
                  session: ownerOf(row.pid).session?.id ?? "0",
                  session_kind: ownerOf(row.pid).session?.kind ?? "services",
                }
              : {}),
            path_ref: row.path_ref.replace(/^\d+:/, `${args.revision}:`),
            icon_ref: row.icon_ref.replace(/^\d+:/, `${args.revision}:`),
            port: row.port
              ? {
                  ...(row.port as any),
                  reference: (row.port as any).reference.replace(
                    /^\d+:/,
                    `${args.revision}:`,
                  ),
                }
              : null,
          });
          if (
            (command === "page" || command === "select_all") &&
            args.query.ports
          ) {
            const rows = portRows.filter(
              (row) =>
                (!args.query.text ||
                  row.port.number.toString() ===
                    args.query.text.replace("port:", "")) &&
                (!args.query.ports_path_only || row.pid > 0) &&
                (!args.query.process_key ||
                  row.process_key === args.query.process_key) &&
                !(terminated && row.pid === 4000) &&
                !(
                  terminated &&
                  (window as any).__delayedPortExit &&
                  row.pid === 0 &&
                  refreshCount >= 2
                ),
            );
            if (command === "select_all")
              return [...new Set(rows.map((row) => row.process_key))];
            return {
              revision: args.revision,
              total: rows.length,
              rows: rows.map(freshRow),
            };
          }
          if (command === "page") {
            if ((window as any).__folderRevealFixture) {
              const process = processRows[0];
              process.name = "Spotify.exe";
              const folder =
                "C:\\Program Files\\WindowsApps\\SpotifyAB.SpotifyMusic_1.309.205.0_x64__zpdnekdrzrea0";
              const file = `${folder}\\chrome_100_percent.pak`;
              const files = [
                {
                  path: { display: folder, reference: `${args.revision}:0:0` },
                  references: 1,
                  observations: [
                    {
                      relation: "open",
                      access: "directory",
                      evidence: null,
                      evidence_label: null,
                      deleted: false,
                    },
                  ],
                  more_references: 0,
                },
                {
                  path: { display: file, reference: `${args.revision}:0:1` },
                  references: 1,
                  observations: [
                    {
                      relation: "open",
                      access: "read",
                      evidence: null,
                      evidence_label: null,
                      deleted: false,
                    },
                  ],
                  more_references: 0,
                },
              ];
              return {
                revision: args.revision,
                total: 1,
                rows: [
                  {
                    ...freshRow(process),
                    path: folder,
                    path_ref: `${args.revision}:0:0`,
                    matching_files: { files, total: 2 },
                  },
                ].slice(
                  args.query.offset,
                  args.query.offset + args.query.limit,
                ),
              };
            }
            if ((window as any).__fileMatchFixture) {
              const process = processRows[0];
              process.name = "FixturePdfEditor";
              process.path = "/build/PdfEditor.exe";
              const paths = [
                "/build/documents/" +
                  "long-folder/".repeat(5) +
                  "Bestellbestätigung .pdf",
                "/build/documents/Bestellung-2.pdf",
                "/build/documents/Bestellung-3.pdf",
                "/build/documents/Bestellung-4.pdf",
              ];
              const observations = [
                {
                  relation: "open",
                  access: "unknown",
                  evidence: null,
                  evidence_label: null,
                  deleted: false,
                },
                {
                  relation: "mapped",
                  access: "mapped",
                  evidence: null,
                  evidence_label: null,
                  deleted: false,
                },
                {
                  relation: "native file user",
                  access: "unknown",
                  evidence:
                    "SHARING CONFLICT: delete denied; reported file user, lock owner unverified",
                  evidence_label: "Sharing conflict; owner unverified",
                  deleted: false,
                },
              ];
              const all = paths
                .flatMap((path, index) =>
                  (index === 0 ? observations : [observations[0]]).map(
                    (observation, relation) => ({
                      ...freshRow(process),
                      ...observation,
                      path,
                      key: `${process.process_key}/${index * 3 + relation}`,
                      path_ref: `${args.revision}:0:${index * 3 + relation}`,
                    }),
                  ),
                )
                .filter(
                  (row) =>
                    (!args.query.text ||
                      row.path
                        .toLowerCase()
                        .includes(args.query.text.toLowerCase())) &&
                    (!args.query.locks_only || row.evidence) &&
                    (!args.query.columns?.path ||
                      row.path.includes(args.query.columns.path)),
                );
              const files = [...new Set(all.map((row) => row.path))].map(
                (path) => {
                  const rows = all.filter((row) => row.path === path);
                  return {
                    path: { display: path, reference: rows[0].path_ref },
                    references: rows.length,
                    observations: rows.map(
                      ({
                        relation,
                        access,
                        evidence,
                        evidence_label,
                        deleted,
                      }) => ({
                        relation,
                        access,
                        evidence,
                        evidence_label,
                        deleted,
                      }),
                    ),
                    more_references: 0,
                  };
                },
              );
              const rows = args.query.handles
                ? all
                : all.length
                  ? [
                      {
                        ...freshRow(process),
                        path: all[0].path,
                        path_ref: all[0].path_ref,
                        matching_files: {
                          files: files.slice(0, 3),
                          total: files.length,
                        },
                      },
                    ]
                  : [];
              return {
                revision: args.revision,
                total: rows.length,
                rows: rows.slice(
                  args.query.offset,
                  args.query.offset + args.query.limit,
                ),
              };
            }
            if ((window as any).__searchClearRaceFixture) {
              const catalog = Array.from({ length: 12 }, (_, index) => ({
                ...processRows[index],
                name:
                  index === 1
                    ? "backgroundTaskHost.exe"
                    : index === 2
                      ? "SpotifyLauncher.exe"
                      : "Spotify.exe",
                path:
                  "C:\\Program Files\\WindowsApps\\SpotifyAB.SpotifyMusic_1.308.620.0_x64__zpdnekdrzrea0\\CachedData\\" +
                  "long-folder-name/".repeat(4) +
                  `spotify-${index}.dat`,
              }));
              const text = (args.query.text || "").toLowerCase();
              const source = text
                ? catalog.filter(
                    (row) =>
                      row.name.toLowerCase().includes(text) ||
                      row.path.toLowerCase().includes(text),
                  )
                : [...catalog, ...processRows.slice(catalog.length)];
              const rows = source.map((row) => ({
                ...freshRow(row),
                ...(text
                  ? {
                      matching_files: {
                        files: [
                          {
                            path: {
                              display: row.path,
                              reference: row.path_ref,
                            },
                            references: 1,
                            observations: [],
                            more_references: 0,
                          },
                        ],
                        total: 4 + (row.pid % 5),
                      },
                    }
                  : {}),
              }));
              return {
                revision: args.revision,
                total: rows.length,
                rows: rows.slice(
                  args.query.offset,
                  args.query.offset + args.query.limit,
                ),
              };
            }
            if ((window as any).__wideCellsForTest) {
              processRows[1400].name =
                "OffscreenWorkerWithAnExceptionallyLongProcessName";
              processRows[1400].path =
                "/workspace/project/" +
                "long-directory-name/".repeat(12) +
                "fixture";
              processRows[1400].memory = 123456789012345;
            }

            if ((window as any).__holdFitForTest && args.query.offset >= 200) {
              await new Promise<void>((resolve) => {
                (window as any).__releaseFitForTest = resolve;
              });
            }
            const rows = processRows.filter(
              (row) =>
                (!args.query.text ||
                  row.name
                    .toLowerCase()
                    .includes(args.query.text.toLowerCase())) &&
                (!args.query.columns?.name ||
                  row.name
                    .toLowerCase()
                    .includes(args.query.columns.name.toLowerCase())),
            );
            return {
              revision: args.revision,
              total: rows.length,
              rows: rows
                .slice(args.query.offset, args.query.offset + args.query.limit)
                .map(freshRow),
            };
          }
          if (command === "details") {
            if ((window as any).__detailsDelayMsForTest)
              await new Promise((resolve) =>
                setTimeout(resolve, (window as any).__detailsDelayMsForTest),
              );
            if ((window as any).__failDetailsKeysForTest?.includes(args.key))
              throw {
                kind: "identity_changed",
                message: "Captured identity absent",
                os_code: null,
              };
            if ((window as any).__holdDetailsForTest && args.revision > 1)
              await new Promise<void>((resolve) => {
                ((window as any).__heldDetails ??= []).push(resolve);
              });
            const captured = [...processRows, ...portRows].find(
              (row) => row.process_key === args.key,
            );
            if (!captured)
              throw {
                kind: "identity_changed",
                message: "Captured identity absent",
                os_code: null,
              };
            const process = freshRow(captured);
            const owner =
              multi && process.pid ? ownerOf(process.pid) : undefined;
            return {
              process,
              owner,
              session_actions: owner?.session
                ? {
                    send_message:
                      multi?.os === "linux"
                        ? "unsupported"
                        : gate(owner.session.own),
                    sign_out: gate(multi?.os !== "linux" && owner.session.own),
                  }
                : null,
              ports: 1,
              can_inspect_folder: process?.pid !== 0,
              executable: {
                display: process?.path,
                reference: process?.path_ref,
              },
              cwd: {
                display: "/workspace/project",
                reference: `${args.revision}:0:cwd`,
              },
              ancestors: [
                {
                  name: "fixture-shell",
                  pid: 3000,
                  key: "3000:900:0",
                  actionable: true,
                },
                {
                  name: "fixture-init",
                  pid: 1,
                  key: "1:1:0",
                  actionable: false,
                },
              ],
            };
          }
          if (
            command === "select_all" &&
            ((window as any).__searchClearRaceFixture ||
              (window as any).__fileMatchFixture) &&
            args.query.text
          ) {
            // Match the page fixtures exactly: ask them for every row and
            // keep the lookup out of the recorded calls.
            const lookup = {
              revision: args.revision,
              query: { ...args.query, offset: 0, limit: 100000 },
            };
            const result = await (window as any).__TAURI_INTERNALS__.invoke(
              "page",
              lookup,
            );
            calls.splice(
              calls.findIndex((call: any) => call.args === lookup),
              1,
            );
            return [...new Set(result.rows.map((row: any) => row.process_key))];
          }
          if (command === "select_all")
            return processRows
              .filter(
                (row) =>
                  !args.query.text ||
                  row.name
                    .toLowerCase()
                    .includes(args.query.text.toLowerCase()),
              )
              .map((row) => row.process_key);
          if (command === "prepare")
            return {
              ticket: "captured-ticket",
              force: args.force,
              apps_available: Boolean((window as any).__appOf),
              whole_app: args.wholeApp !== false,
              targets: args.keys.map((key: string) => {
                const row = processRows.find((row) => row.process_key === key)!;
                return {
                  key,
                  name: row.name,
                  pid: row.pid,
                  role: "holder",
                  app:
                    args.wholeApp !== false
                      ? (window as any).__appOf
                      : undefined,
                  owner: multi ? ownerOf(row.pid) : undefined,
                  impact:
                    typeof (window as any).__impact === "function"
                      ? (window as any).__impact(row.name)
                      : (window as any).__impact,
                };
              }),
            };
          if (command === "prepare_elevated")
            return {
              ticket: "admin-ticket",
              force: (window as any).__adminForce ?? true,
              elevated: true,
              targets: [
                {
                  key: "4000:18446744073709551615:0",
                  name: "fixture-process",
                  pid: 4000,
                },
              ],
            };
          if (command === "prepare_ancestor")
            return {
              ticket: "parent-ticket",
              force: args.force,
              targets: [
                {
                  key: args.key,
                  name: "fixture-shell",
                  pid: 3000,
                  role: "ancestor",
                },
              ],
            };
          if (command === "terminate" && (window as any).__terminationResults) {
            return (window as any).__terminationResults;
          }
          if (command === "terminate" && args.ticket === "parent-ticket") {
            // Held open until the test releases it, so the waiting state is
            // asserted without racing a fixed delay on slow runners.
            await new Promise<void>((resolve) => {
              (window as any).__finishParentTermination = resolve;
            });
            return [{ pid: 3000, outcome: "exited", error: null }];
          }
          if (
            command === "terminate" &&
            (window as any).__terminateSuccessfully
          ) {
            terminated = true;
            return [{ pid: 4000, outcome: "exited", error: null }];
          }
          if (command === "terminate")
            return [
              {
                pid: 4000,
                outcome: "failed",
                error: {
                  kind: "identity_changed",
                  message:
                    "Process exited or PID was reused; refresh before trying again",
                  os_code: null,
                },
              },
            ];
          if (
            [
              "dismiss",
              "copy",
              "copy_diagnostic",
              "reveal",
              "open_project",
              "open_profile",
              "open_donation",
              "open_sponsors",
              "open_release_notes",
              "open_installed_release",
              "open_build",
              "open_download",
              "open_issue",
            ].includes(command)
          )
            return;
          throw new Error(`Unexpected test IPC command ${command}`);
        },
      },
      __mutateRowsForTest(action: string, index = 0) {
        if (action === "update") processRows[index].cpu = 42;
        if (action === "move")
          processRows[index].path = "/workspace/project/new-observation.bin";
        if (action === "empty") {
          processRows.splice(0);
          portRows.splice(0);
        }
        if (action === "exit") {
          processRows.splice(index, 1);
          portRows.splice(index, 1);
        }
        if (action === "reuse") {
          processRows[index] = {
            ...processRows[index],
            process_key: "4000:999999:0",
            key: "4000:999999:0/exe",
            name: "ReusedPid",
          };
          portRows.splice(index, 1);
        }
      },
      __releasePagesForTest() {
        (window as any).__holdPagesForTest = false;
        ((window as any).__heldPages ?? [])
          .splice(0)
          .forEach((resolve: () => void) => resolve());
      },
      __releaseDetailsForTest() {
        (window as any).__holdDetailsForTest = false;
        ((window as any).__heldDetails ?? [])
          .splice(0)
          .forEach((resolve: () => void) => resolve());
      },
      __emitTestEvent(event: string, payload: unknown) {
        if (event === "scan-status" && payload && typeof payload === "object")
          status = { ...status, ...payload };
        for (const [id, callback] of callbacks) {
          if (callbackEvents.get(id) === event) {
            callback({
              event,
              id,
              payload: event === "scan-status" ? status : payload,
            });
          }
        }
      },
    });
  });
});

test("completed duration survives active, cancelled, failed and stale scans", async ({
  page,
}) => {
  await page.goto("/");
  const duration = page.locator(".scan-duration");
  await expect(duration).toHaveCount(0);
  await page.evaluate(() =>
    (window as any).__emitTestEvent("scan-status", {
      generation: 2,
      revision: 2,
      scanning: false,
      elapsed_ms: 1532,
      last_scan_elapsed_ms: 1532,
    }),
  );
  await expect(duration).toHaveText("Last scan: 1.5 sec");
  await page.evaluate(() => {
    (window as any).__holdRefreshForTest = true;
  });
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  const dialog = page.getByRole("region", {
    name: "Inspection progress",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await expect(duration).toHaveText("Last scan: 1.5 sec");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(duration).toHaveText("Last scan: 1.5 sec");
  await page.evaluate(() =>
    (window as any).__emitTestEvent("scan-status", {
      generation: 5,
      scanning: false,
      error: {
        kind: "unavailable",
        message: "Synthetic failure",
        os_code: null,
      },
    }),
  );
  await expect(duration).toHaveText("Last scan: 1.5 sec");
  await page.evaluate(() =>
    (window as any).__emitTestEvent("scan-status", {
      generation: 3,
      revision: 3,
      scanning: false,
      last_scan_elapsed_ms: 90000,
    }),
  );
  await expect(duration).toHaveText("Last scan: 1.5 sec");
  await page.evaluate(() =>
    (window as any).__emitTestEvent("scan-status", {
      generation: 6,
      revision: 6,
      scanning: false,
      error: null,
      elapsed_ms: 0,
      last_scan_elapsed_ms: 0,
    }),
  );
  await expect(duration).toHaveText("Last scan: 0 ms");
  await page.evaluate(() =>
    (window as any).__emitTestEvent("scan-status", {
      generation: 7,
      revision: 7,
      scanning: false,
      elapsed_ms: 90000,
      last_scan_elapsed_ms: 90000,
    }),
  );
  await expect(duration).toHaveText("Last scan: 1.5 min");
});

for (const [language, expected] of [
  ["en", "Last scan: 1.5 min"],
  ["de", "Letzter Scan: 1,5 Min."],
  ["zh", "上次扫描：1.5分钟"],
]) {
  test(`completed duration fits the minimum window in ${language}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 860, height: 560 });
    await page.addInitScript((language) => {
      localStorage.setItem("oflh-language", language);
      localStorage.setItem("oflh-font-size", "14");
    }, language);
    await page.goto("/");
    await page.evaluate(() =>
      (window as any).__emitTestEvent("scan-status", {
        generation: 2,
        revision: 2,
        scanning: false,
        elapsed_ms: 90000,
        last_scan_elapsed_ms: 90000,
      }),
    );
    const duration = page.locator(".scan-duration");
    await expect(duration).toHaveText(expected);
    await expect(page.getByRole("grid")).toHaveAttribute(
      "aria-rowcount",
      "1501",
    );
    const bounds = await duration.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(860);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(860);
    await page.screenshot({ path: `test-results/last-scan-${language}.png` });
  });
}
test("virtualized workspace, theme, process details, keyboard and copy", async ({
  page,
}) => {
  await page.goto("/");
  const grid = page.getByRole("grid");
  await expect(grid.getByText("4000", { exact: true })).toBeVisible();
  expect(await grid.getByRole("row").count()).toBeLessThan(60);
  await expect(page.getByText("1500 results")).toBeVisible();
  const first = grid.getByRole("row").nth(1);
  await first.dblclick();
  await expect(
    page.getByRole("complementary", { name: "Process details" }),
  ).toBeVisible();
  await expect(page.getByText("1 process selected")).toBeVisible();
  await page.keyboard.press("Control+c");
  await expect(
    page.getByRole("status").filter({ hasText: "Selection copied" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close process details" }).click();
  await page.screenshot({ path: "test-results/workspace-light.png" });
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "VS Code Dark", exact: true }).click();
  await page.getByRole("button", { name: /^Processes/ }).click();
  await expect(grid.getByText("4000", { exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/workspace-dark.png" });
  await grid.focus();
  await page.keyboard.press("End");
  await expect(grid.getByText("5499", { exact: true })).toBeVisible();
  expect(await grid.getByRole("row").count()).toBeLessThan(60);
});
test("whole sortable headers work and optional columns persist", async ({
  page,
}) => {
  await page.goto("/");
  const grid = page.getByRole("grid");
  const pidHeader = grid
    .getByRole("columnheader")
    .filter({ has: page.getByRole("button", { name: "Sort by PID" }) });
  const sortButton = pidHeader.getByRole("button");
  const sortBounds = await sortButton.boundingBox();
  await sortButton.click({
    position: { x: sortBounds!.width - 20, y: sortBounds!.height / 2 },
  });
  await expect
    .poll(async () => {
      const calls = await page.evaluate(() => (window as any).__testCalls);
      return calls.filter((call: any) => call.command === "page").at(-1).args
        .query.sort;
    })
    .toBe("pid");

  await page.getByText("Columns", { exact: true }).click();
  const columns = page.getByRole("group", { name: "Visible columns" });
  await columns.getByLabel("CPU", { exact: true }).uncheck();
  await expect(grid.getByRole("columnheader", { name: "CPU" })).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole("grid").getByRole("columnheader", { name: "CPU" }),
  ).toHaveCount(0);
  await page.getByText("Columns", { exact: true }).click();
  await page
    .getByRole("group", { name: "Visible columns" })
    .getByLabel("CPU", { exact: true })
    .check();
  await expect(
    page.getByRole("grid").getByRole("columnheader", { name: "CPU" }),
  ).toBeVisible();
});
test("dark themes keep UI text and surface boundaries distinct", async ({
  page,
}) => {
  await page.goto("/");
  await page.keyboard.press("Control+,");
  const contrast = (foreground: string, background: string) => {
    const luminance = (color: string) => {
      const channels = color
        .match(/[\da-f]{2}/gi)!
        .map((channel) => parseInt(channel, 16) / 255)
        .map((channel) =>
          channel <= 0.04045
            ? channel / 12.92
            : ((channel + 0.055) / 1.055) ** 2.4,
        );
      return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    };
    const values = [luminance(foreground), luminance(background)].sort(
      (left, right) => right - left,
    );
    return (values[0] + 0.05) / (values[1] + 0.05);
  };
  for (const theme of ["Rider Dark", "VS Code Dark"]) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    const colors = await page.locator("html").evaluate((element) => {
      const style = getComputedStyle(element);
      return Object.fromEntries(
        ["bg", "panel", "sidebar", "text", "muted", "border"].map((name) => [
          name,
          style.getPropertyValue(`--${name}`).trim(),
        ]),
      ) as Record<string, string>;
    });
    expect(contrast(colors.text, colors.panel)).toBeGreaterThan(10);
    expect(contrast(colors.muted, colors.panel)).toBeGreaterThan(7);
    expect(contrast(colors.border, colors.panel)).toBeGreaterThan(2.5);
    expect(contrast(colors.panel, colors.bg)).toBeGreaterThan(1.1);
    expect(contrast(colors.sidebar, colors.panel)).toBeGreaterThan(1.1);
  }
});
test("file usage cells show the complete path", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /^File usages/ }).click();
  const firstRow = page.getByRole("grid").getByRole("row").nth(1);
  await expect(firstRow.getByRole("gridcell").nth(2)).toHaveText(
    "/workspace/project/target/debug/fixture",
  );
  await expect(firstRow.getByRole("gridcell").nth(2)).toHaveCSS(
    "white-space",
    "normal",
  );
});
test("reveal errors expose diagnostics and a reproducible issue draft", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() => {
    (window as any).__failReveal = true;
  });
  const firstRow = page.getByRole("grid").getByRole("row").nth(1);
  const reportCalls: { command: string; args: Record<string, any> }[] = [];

  for (const action of ["Reveal in file manager", "Open containing folder"]) {
    await firstRow.click({ button: "right" });
    await page.getByRole("button", { name: action, exact: true }).click();
    const errorBanner = page.getByRole("alert");
    await expect(errorBanner).toContainText("Operation could not complete");
    await expect(errorBanner).toContainText(action);
    await errorBanner.getByRole("button", { name: "Details" }).click();
    const detailsDialog = page.getByRole("dialog", {
      name: "Operation details",
    });
    const details = detailsDialog.locator(".error-details-modal");
    await expect(details).toContainText("FileManager1 is unavailable");
    await expect(details).toContainText("xdg-open failed");
    await expect(details).toContainText("Rust backtrace: fixture stack");
    await detailsDialog.getByRole("button", { name: "Copy details" }).click();
    await expect(page.getByText("Error details copied")).toBeVisible();
    await detailsDialog
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await errorBanner.getByRole("button", { name: "Open issue" }).click();
    const calls = await page.evaluate(() => (window as any).__testCalls);
    expect(
      calls.find((call: any) => call.command === "copy_diagnostic").args.text,
    ).toContain("Rust backtrace: fixture stack");
    reportCalls.push(
      calls.filter((call: any) => call.command === "open_issue").at(-1),
    );
    await errorBanner.getByRole("button", { name: "Dismiss error" }).click();
  }

  const revealCalls = await page.evaluate(() =>
    (window as any).__testCalls.filter(
      (call: any) => call.command === "reveal",
    ),
  );
  expect(revealCalls.map((call: any) => call.args.containing)).toEqual([
    false,
    true,
  ]);
  expect(reportCalls).toHaveLength(2);
  for (const call of reportCalls) {
    expect(call.args.body).toContain("Steps to reproduce");
    expect(call.args.body).toContain("OFLH version: development");
    expect(call.args.body).toContain("Rust backtrace: fixture stack");
    expect(call.args.body).toContain("remove any private paths");
  }
  expect(reportCalls[0].args.body).toContain("Choose Reveal in file manager");
  expect(reportCalls[1].args.body).toContain("Choose Open containing folder");
});
test("auto refresh pauses while context actions are open", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  await page
    .getByRole("button", { name: "Automatic refresh interval" })
    .click();
  await page.getByRole("option", { name: "5s", exact: true }).click();
  const row = page.getByRole("grid").getByRole("row").nth(1);
  await row.click({ button: "right" });
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.evaluate(() => {
    (window as any).__advanceRevisionForTest = true;
  });
  await page.clock.fastForward(5000);
  await expect(page.getByRole("dialog")).toBeVisible();
  let refreshCalls = await page.evaluate(
    () =>
      (window as any).__testCalls.filter(
        (call: any) => call.command === "refresh",
      ).length,
  );
  expect(refreshCalls).toBe(0);
  await page
    .getByRole("button", { name: "Reveal in file manager", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.clock.fastForward(5000);
  await expect
    .poll(async () => {
      refreshCalls = await page.evaluate(
        () =>
          (window as any).__testCalls.filter(
            (call: any) => call.command === "refresh",
          ).length,
      );
      return refreshCalls;
    })
    .toBeGreaterThan(0);
  await expect(page.getByText("Operation could not complete")).toHaveCount(0);
  const revealCalls = await page.evaluate(() =>
    (window as any).__testCalls.filter(
      (call: any) => call.command === "reveal",
    ),
  );
  expect(revealCalls).toHaveLength(1);
});
test("the result toolbar keeps the Maximize button on the search row at 1280 px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/toolbar-1280.png" });
  const search = await page.locator(".search-box").boundingBox();
  const maximize = await page
    .getByRole("button", { name: "Maximize grid" })
    .boundingBox();
  const toolbar = await page.locator(".search-toolbar").boundingBox();
  expect(search && maximize && toolbar).toBeTruthy();
  expect(
    maximize!.y,
    "the Maximize button starts below the search box",
  ).toBeLessThan(search!.y + search!.height / 2);
  expect(toolbar!.height, "toolbar height").toBeLessThan(75);
});

test("removing a recent target closes the gap smoothly instead of jumping", async ({
  page,
}) => {
  // The entry closes for 140 ms and is dropped 160 ms after it gets its
  // leaving class. Polling for that class with requestAnimationFrame missed it
  // on macOS CI when the runner drew no frame in that window (run 45774067770),
  // so record the class change from a MutationObserver instead: its callback
  // runs right after the script that adds the class, before any frame or the
  // timer that drops the entry. Reading the animations there resolves the new
  // style, which starts the transition.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  await page
    .getByRole("navigation")
    .getByRole("button", { name: /Recent targets/ })
    .click();
  const recentList = page.locator('.recent-list[aria-label="Recent targets"]');
  await expect(recentList.locator(".recent-entry")).toHaveCount(12);
  const entries = await recentList
    .locator(".recent-target")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("title")));
  const below = recentList.getByRole("button", {
    name: entries[1]!,
    exact: true,
  });
  await expect(below).toBeVisible();
  const before = (await below.boundingBox())!.y;
  const remove = recentList.getByRole("button", {
    name: `Remove ${entries[0]}`,
    exact: true,
  });
  await remove.evaluate((button) => {
    const entry = button.closest(".recent-entry")!;
    const list = entry.parentElement!;
    (window as any).__recentClose = new Promise<{
      properties: string[];
      durations: number[];
    }>((resolve, reject) => {
      const observer = new MutationObserver(() => {
        if (entry.classList.contains("recent-leaving")) {
          observer.disconnect();
          const animations = entry.getAnimations();
          resolve({
            properties: animations.map(
              (animation) =>
                (animation as CSSTransition).transitionProperty ?? "",
            ),
            durations: animations.map(
              (animation) =>
                Number(animation.effect?.getComputedTiming().duration) || 0,
            ),
          });
        } else if (!entry.isConnected) {
          observer.disconnect();
          reject(new Error("the removed entry was dropped without closing"));
        }
      });
      observer.observe(entry, { attributes: true, attributeFilter: ["class"] });
      observer.observe(list, { childList: true });
    });
  });
  await remove.click();
  const running = await page.evaluate(
    () =>
      (window as any).__recentClose as Promise<{
        properties: string[];
        durations: number[];
      }>,
  );
  expect(running.properties, "height is in transition").toContain("height");
  expect(
    Math.max(...running.durations, 0),
    "the close is animated",
  ).toBeGreaterThan(0);
  await expect(recentList.locator(".recent-entry")).toHaveCount(11);
  const after = (await below.boundingBox())!.y;
  expect(before - after, "the next entry moves up by one row").toBeGreaterThan(
    25,
  );
});
test("recent targets can be searched, removed, and cleared", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("navigation")
    .getByRole("button", { name: /Recent targets/ })
    .click();
  const recentList = page.locator('.recent-list[aria-label="Recent targets"]');
  await expect(recentList.locator(".recent-entry")).toHaveCount(12);
  const dimensions = await recentList.evaluate((element: HTMLElement) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
  }));
  expect(dimensions.scrollHeight).toBeGreaterThan(dimensions.clientHeight);

  const search = page.getByRole("searchbox", { name: "Search recent targets" });
  await search.fill("another-project");
  await expect(page.getByText("1 of 12", { exact: true })).toBeVisible();
  await expect(
    recentList.getByRole("button", {
      name: "/workspace/another-project",
      exact: true,
    }),
  ).toBeVisible();

  await search.fill("");
  await recentList
    .getByRole("button", { name: "Remove /workspace/another-project" })
    .click();
  await expect(recentList.locator(".recent-entry")).toHaveCount(11);
  await page.getByRole("button", { name: "Clear all", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "No recent targets" }),
  ).toBeVisible();
});
/**
 * Pauses the open animations of a dialog and its backdrop the moment the
 * dialog opens, before any frame is drawn. The fade is then checked by seeking
 * each animation instead of sampling frames, which a slow runner draws too few
 * of.
 */
async function holdDialogAnimations(page: Page) {
  await page.evaluate(() => {
    const held: Animation[] = ((window as any).__dialogAnimations = []);
    new MutationObserver((mutations) => {
      for (const { target } of mutations) {
        const dialog = target as HTMLDialogElement;
        if (dialog.tagName !== "DIALOG" || !dialog.open) continue;
        // Reading animations resolves the new style, which starts them.
        for (const animation of document.getAnimations()) {
          if ((animation.effect as KeyframeEffect).target !== dialog) continue;
          animation.pause();
          if (!held.includes(animation)) held.push(animation);
        }
      }
    }).observe(document, {
      attributes: true,
      attributeFilter: ["open"],
      subtree: true,
    });
  });
}

/** Opacity of each held animation at its start, middle and end. */
async function seekDialogAnimations(page: Page) {
  return page.evaluate(() => {
    const dialog = document.querySelector("dialog[open]")!;
    return ((window as any).__dialogAnimations as Animation[]).map(
      (animation) => {
        const effect = animation.effect as KeyframeEffect;
        const pseudo = effect.pseudoElement;
        const duration = Number(effect.getComputedTiming().duration);
        const opacityAt = (time: number) => {
          animation.currentTime = time;
          return Number(getComputedStyle(dialog, pseudo).opacity);
        };
        const start = opacityAt(0);
        const middle = opacityAt(duration / 2);
        animation.finish();
        const end = Number(getComputedStyle(dialog, pseudo).opacity);
        return { part: pseudo ?? "dialog", duration, start, middle, end };
      },
    );
  });
}

async function openAbout(page: Page) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const about = page.getByRole("menuitem", { name: "About OFLH" });
  await expect(about).toBeVisible();
  await about.click();
  await expect(page.getByRole("dialog", { name: "About OFLH" })).toBeVisible();
}

test("a dialog fades in instead of popping in", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await holdDialogAnimations(page);
  await openAbout(page);
  await expect
    .poll(() => page.evaluate(() => (window as any).__dialogAnimations.length))
    .toBe(2);
  const fades = await seekDialogAnimations(page);
  expect(fades.map((fade) => fade.part).sort()).toEqual([
    "::backdrop",
    "dialog",
  ]);
  for (const fade of fades) {
    expect(fade.start, `${fade.part} opacity when it opens`).toBeLessThan(0.9);
    expect(fade.middle, `${fade.part} opacity halfway`).toBeGreaterThan(
      fade.start,
    );
    expect(fade.middle, `${fade.part} opacity halfway`).toBeLessThan(1);
    expect(fade.end, `${fade.part} opacity once open`).toBe(1);
    // Short enough to never feel slow.
    expect(fade.duration).toBeGreaterThan(0);
    expect(fade.duration).toBeLessThan(400);
  }
  await expect(page.getByRole("dialog", { name: "About OFLH" })).toHaveCSS(
    "opacity",
    "1",
  );
});

test("a dialog appears at once when the system asks for reduced motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await holdDialogAnimations(page);
  await openAbout(page);
  // Any open animation would have been held when the dialog opened.
  const opacity = await page.evaluate(async () => {
    for (let frame = 0; frame < 2; frame += 1) {
      await new Promise(requestAnimationFrame);
    }
    const dialog = document.querySelector("dialog[open]")!;
    return {
      held: (window as any).__dialogAnimations.length,
      dialog: Number(getComputedStyle(dialog).opacity),
      backdrop: Number(getComputedStyle(dialog, "::backdrop").opacity),
    };
  });
  expect(opacity).toEqual({ held: 0, dialog: 1, backdrop: 1 });
});

test("the search explanation grows in smoothly instead of pushing the grid down", async ({
  page,
}) => {
  // The grow is only 140 ms. Sampling the grid's top with
  // requestAnimationFrame therefore looks like one large step when a
  // runner drops those frames, which is what failed GUI E2E / macOS on
  // 1147a14 and 4e8502f (25.6 px vs a 24.6 px 75% threshold; the full
  // movement was about 33 px, so the animation did run). Ask the Web
  // Animations API whether search-explanation-in is actually running.
  // Visibility of the explanation text can become true mid-grow, which
  // is what failed desktop / GUI E2E / macOS on v0.9.0-rc.1: the grid
  // had only moved 14.5 px, below both the 20 px floor and the finished
  // padding plus border (15 px). Wait for the animation to finish, then
  // compare the space inserted between the search toolbar and the grid
  // to the explanation's actual height. The grid's raw top also moves
  // when the query UI changes the toolbar height (clear button vs the
  // search shortcut): on #265 that added a steady 2.6 px on Linux,
  // Windows, and macOS, which is not part of the explanation.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  const search = page.getByRole("textbox", { name: "Search loaded results" });
  await search.click();
  const grid = page.locator("#results-grid");
  const toolbar = page.locator(".search-toolbar");
  const beforeGrid = (await grid.boundingBox())!;
  const beforeToolbar = (await toolbar.boundingBox())!;
  const beforeGap = beforeGrid.y - (beforeToolbar.y + beforeToolbar.height);
  const animationStarted = page.evaluate(() => {
    return new Promise<{ names: string[]; durations: number[] }>(
      (resolve, reject) => {
        const started = performance.now();
        const tick = () => {
          const explanation = document.querySelector(".search-explanation");
          if (explanation) {
            const animations = explanation.getAnimations();
            if (animations.length) {
              resolve({
                names: animations.map(
                  (animation) =>
                    (animation as CSSAnimation).animationName ?? "",
                ),
                durations: animations.map(
                  (animation) =>
                    Number(animation.effect?.getComputedTiming().duration) || 0,
                ),
              });
              return;
            }
          }
          if (performance.now() - started > 2000) {
            reject(new Error("the search explanation never started growing"));
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      },
    );
  });
  await search.pressSequentially("node");
  const running = await animationStarted;
  expect(running.names, "the grow animation runs").toContain(
    "search-explanation-in",
  );
  expect(
    Math.max(...running.durations, 0),
    "the grow is animated",
  ).toBeGreaterThan(0);
  await page.evaluate(() => {
    const explanation = document.querySelector(".search-explanation");
    if (!explanation) {
      throw new Error(
        "the search explanation disappeared before it finished growing",
      );
    }
    // Already finished animations are dropped from getAnimations(), so
    // an empty list means the grow has completed.
    return Promise.all(
      explanation.getAnimations().map((animation) => animation.finished),
    );
  });
  await expect(
    page.getByText("Search includes full paths", { exact: false }),
  ).toBeVisible();
  const afterGrid = (await grid.boundingBox())!;
  const afterToolbar = (await toolbar.boundingBox())!;
  const afterGap = afterGrid.y - (afterToolbar.y + afterToolbar.height);
  const explanationHeight = (await page
    .locator(".search-explanation")
    .boundingBox())!.height;
  expect(
    afterGap - beforeGap,
    "the grid moves down by the height of the explanation",
  ).toBeCloseTo(explanationHeight, 0);
});
test("automatic refresh repeats at the selected interval", async ({ page }) => {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Automatic refresh interval" })
    .click();
  await page.getByRole("option", { name: "5s", exact: true }).click();
  await expect
    .poll(
      async () => {
        const calls = await page.evaluate(() => (window as any).__testCalls);
        return calls.filter((call: any) => call.command === "refresh").length;
      },
      { timeout: 7000 },
    )
    .toBeGreaterThan(0);
});
test("automatic refresh is session-only and waits for a completed scan", async ({
  page,
}) => {
  await page.goto("/?empty-target");
  await expect(page.getByLabel("Automatic refresh interval")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Refresh", exact: true }),
  ).toBeDisabled();

  await page
    .getByRole("textbox", { name: "Target file or folder path" })
    .fill("/workspace/project");
  await page.evaluate(() => {
    (window as any).__advanceRevisionForTest = true;
  });
  await page.getByRole("button", { name: "Inspect", exact: true }).click();
  const interval = page.getByLabel("Automatic refresh interval");
  await expect(interval).toBeEnabled();
  await page
    .locator('summary[aria-label="Automatic refresh information"]')
    .click();
  await expect(page.getByRole("note")).toContainText("Off by default");
  await expect(page.getByRole("note")).toContainText(
    "manual refresh is often better for a focused check",
  );
  await interval.click();
  await page.getByRole("option", { name: "5s", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => localStorage.getItem("oflh-auto-reload-seconds")),
    )
    .toBeNull();

  await page.reload();
  await expect(page.getByLabel("Automatic refresh interval")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Refresh", exact: true }),
  ).toBeDisabled();
});
test("automatic reload dropdown follows theme and font size and supports the keyboard", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("oflh-font-size", "24"));
  await page.goto("/");
  const interval = page.getByRole("button", {
    name: "Automatic refresh interval",
  });
  for (const theme of ["rider", "light"]) {
    await page.evaluate(
      (theme) => (document.documentElement.dataset.theme = theme),
      theme,
    );
    await interval.click();
    const list = page.getByRole("listbox", {
      name: "Automatic refresh interval",
    });
    await expect(list).toBeVisible();
    const colors = await list.evaluate((element) => ({
      background: getComputedStyle(element).backgroundColor,
      text: getComputedStyle(element).color,
      panel: getComputedStyle(document.querySelector(".auto-refresh-control")!)
        .backgroundColor,
      size: parseFloat(getComputedStyle(element).fontSize),
    }));
    expect(colors.background).toBe(colors.panel);
    expect(colors.text).not.toBe(colors.background);
    expect(colors.size).toBeGreaterThan(21);
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(interval).toHaveText("5s");
    await expect(interval).toBeFocused();
    await interval.click();
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(interval).toBeFocused();
    await interval.click();
    await page.getByRole("heading", { name: "Processes", exact: true }).click();
    await expect(list).toHaveCount(0);
  }
  await interval.click();
  await page.keyboard.press("Tab");
  await expect(
    page.locator('summary[aria-label="Automatic refresh information"]'),
  ).toBeFocused();
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await interval.click();
  await page.screenshot({ path: "test-results/reload-large-font.png" });
});

test("automatic reload help closes outside and with Escape", async ({
  page,
}) => {
  await page.goto("/");
  const help = page.locator(
    'summary[aria-label="Automatic refresh information"]',
  );
  const note = page.getByRole("note");
  await help.click();
  await expect(note).toBeVisible();
  await note.getByText("Automatic refresh", { exact: true }).click();
  await expect(note).toBeVisible();
  await page.getByRole("heading", { name: "Processes", exact: true }).click();
  await expect(note).not.toBeVisible();
  await help.click();
  await page.keyboard.press("Escape");
  await expect(note).not.toBeVisible();
  await expect(help).toBeFocused();
  await help.click();
  await page.keyboard.press("Tab");
  await expect(note).not.toBeVisible();
});

test("scan progress does not move the results grid", async ({ page }) => {
  await page.goto("/");
  const grid = page.locator(".table-scroll");
  const before = await grid.boundingBox();
  await page.evaluate(() => {
    (window as any).__holdRefreshForTest = true;
  });
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Inspection progress", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeVisible();
  const during = await grid.boundingBox();
  expect(during!.y).toBe(before!.y);
  expect(during!.height).toBe(before!.height);
});
test("hidden selection confirmation defaults to cancel and preserves force mode", async ({
  page,
}) => {
  await page.goto("/");
  const grid = page.getByRole("grid");
  await expect(page.getByText("1500 results")).toBeVisible();
  await grid.getByRole("row").nth(1).click();
  await page
    .getByRole("textbox", { name: "Search loaded results" })
    .fill("node");
  await expect(page.getByText("300 results")).toBeVisible();
  await page
    .getByRole("button", { name: "Force terminate…", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeFocused();
  await expect(dialog.getByText("PID 4000")).toBeVisible();
  await page.screenshot({ path: "test-results/confirmation.png" });
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await page.getByRole("button", { name: "Terminate…", exact: true }).click();
  await dialog.getByRole("button", { name: /^Close (?!dialog)/ }).click();
  await expect(
    page.getByText(
      "Process changed or already exited. No termination was sent.",
    ),
  ).toBeVisible();
  const calls = await page.evaluate(
    () =>
      (
        window as unknown as {
          __testCalls: { command: string; args: Record<string, unknown> }[];
        }
      ).__testCalls,
  );
  expect(calls.find((call) => call.command === "terminate")?.args).toEqual({
    ticket: "captured-ticket",
  });
  expect(
    calls
      .filter((call) => call.command === "prepare")
      .map((call) => call.args.force),
  ).toEqual([true, false]);
});

const blenderImpact = {
  windows: {
    items: ["scene.blend - Blender", "render.blend - Blender", "Preferences"],
    more: 0,
  },
  children: { items: ["python3 (PID 4100)"], more: 0 },
  files: {
    items: [
      "/build/scene.blend",
      "/build/textures/a.png",
      "/build/textures/b.png",
      "/build/textures/c.png",
      "/build/textures/d.png",
    ],
    more: 4,
  },
  ports: { items: ["TCP 3000"], more: 0 },
};

test("confirmation shows one impact line and reveals capped details on demand", async ({
  page,
}) => {
  await page.addInitScript(
    (impact) => ((window as any).__impact = impact),
    blenderImpact,
  );
  await page.goto("/");
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await page.getByRole("button", { name: "Terminate…", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const summary = dialog.locator(".impact-summary");
  await expect(summary).toHaveText(
    "Blender closes completely, with all 3 open windows, such as “scene.blend - Blender”. 1 background process keeps running.",
  );
  await expect(summary.locator(".impact-warning")).toHaveText(
    "Blender closes completely, with all 3 open windows, such as “scene.blend - Blender”.",
  );
  await expect(dialog.getByText("render.blend - Blender")).toBeHidden();
  await expect(
    dialog.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeFocused();
  const box = await dialog.boundingBox();
  await page.screenshot({ path: "test-results/impact-collapsed.png" });
  await dialog.locator(".impact-details summary").first().focus();
  await page.keyboard.press("Enter");
  await expect(dialog.getByText("render.blend - Blender")).toBeVisible();
  await expect(
    dialog.getByRole("heading", { name: "Windows (3)" }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("heading", { name: "Background processes (1)" }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("heading", { name: "Files (9)" }),
  ).toBeVisible();
  await expect(
    dialog.locator(".impact-primary", { hasText: "python3" }),
  ).toBeVisible();
  await expect(dialog.getByText("PID 4100")).toBeVisible();
  // Rust kept five of nine files; expanding says the rest were not listed.
  const showFiles = dialog.getByRole("button", { name: "Show all 9" });
  await expect(showFiles).toHaveAttribute("aria-expanded", "false");
  await showFiles.focus();
  await page.keyboard.press("Enter");
  const lessFiles = dialog.getByRole("button", { name: "Show less" });
  await expect(lessFiles).toBeFocused();
  await expect(lessFiles).toHaveAttribute("aria-expanded", "true");
  await expect(dialog.getByText("+4 more not listed")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(showFiles).toBeFocused();
  await expect(dialog.getByText("+4 more not listed")).toBeHidden();
  // Short groups never show the control.
  await expect(
    dialog.getByRole("button", { name: /^Show all 3$/ }),
  ).toHaveCount(0);
  await expect(
    dialog.locator(".impact-secondary[title='/build/textures/a.png']"),
  ).toHaveText("/build/textures");
  await dialog.getByRole("button", { name: "Copy 4100" }).focus();
  await page.keyboard.press("Enter");
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__testCalls.some(
          (call: any) =>
            call.command === "copy_diagnostic" && call.args.text === "4100",
        ),
      ),
    )
    .toBe(true);
  await dialog.locator(".impact-details summary").first().focus();
  await expect(
    dialog.getByText("They are not terminated and usually keep running."),
  ).toBeVisible();
  await expect(
    dialog.getByText("Based on the latest scan", { exact: false }),
  ).toBeVisible();
  await page.screenshot({ path: "test-results/impact-expanded.png" });
  expect((await dialog.boundingBox())!.width).toBe(box!.width);
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
});

for (const [width, height] of [
  [800, 600],
  [860, 560],
]) {
  test(`expanded impact scrolls inside the confirmation at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(
      (impact) =>
        ((window as any).__impact = (name: string) =>
          name === "Blender"
            ? impact
            : { ...impact, windows: { items: [`${name} – main`], more: 0 } }),
      blenderImpact,
    );
    await page.goto("/");
    const rows = page.getByRole("grid").getByRole("row");
    await rows.nth(1).click();
    for (let row = 2; row <= 6; row++)
      await rows.nth(row).click({ modifiers: ["ControlOrMeta"] });
    await page.getByRole("button", { name: "Terminate…", exact: true }).click();
    const dialog = page.getByRole("dialog");
    const list = dialog.getByRole("list", { name: "Affected processes" });
    await expect(list.locator(":scope > li")).toHaveCount(6);
    for (const summary of await dialog.locator(".impact-details summary").all())
      await summary.click();
    const inViewport = async (locator: typeof dialog) => {
      const box = (await locator.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(height);
    };
    await inViewport(dialog);
    await inViewport(dialog.locator("#dialog-title"));
    await inViewport(
      dialog.getByRole("button", { name: "Cancel", exact: true }),
    );
    await inViewport(dialog.getByRole("button", { name: /^Close (?!dialog)/ }));
    const metrics = () =>
      list.evaluate((node) => ({
        top: node.scrollTop,
        overflow: node.scrollHeight - node.clientHeight,
        bar: (node as HTMLElement).offsetWidth - node.clientWidth,
      }));
    const area = dialog.locator(".confirmation-scroll");
    const fade = (edge: "::before" | "::after") =>
      area.evaluate(
        (node, edge) => Number(getComputedStyle(node, edge).opacity),
        edge,
      );
    await list.evaluate((node) => node.scrollTo({ top: 0 }));
    await expect.poll(async () => (await metrics()).top).toBe(0);
    const before = await metrics();
    expect(before.overflow).toBeGreaterThan(0);
    await expect(area).toHaveAttribute("data-fade-bottom", "true");
    await expect(area).not.toHaveAttribute("data-fade-top");
    await expect.poll(() => fade("::after")).toBe(1);
    await expect.poll(() => fade("::before")).toBe(0);
    // The slim thumb uses the theme's muted colour, not the faint border.
    expect(
      await list.evaluate(
        (node) =>
          getComputedStyle(node, "::-webkit-scrollbar-thumb").backgroundColor,
      ),
    ).not.toBe("rgba(0, 0, 0, 0)");
    await page.screenshot({
      path: `test-results/impact-small-${width}x${height}.png`,
    });
    expect(before.bar).toBeGreaterThan(0);
    await list.focus();
    await page.keyboard.press("PageDown");
    await expect.poll(async () => (await metrics()).top).toBeGreaterThan(0);
    // PageDown scrolls with a smooth animation on macOS. A key pressed while
    // that animation is still running replaces it instead of adding to it,
    // so wait until the list stopped moving before pressing End.
    await list.evaluate(
      (node) =>
        new Promise<void>((resolve) => {
          let last = -1;
          let still = 0;
          const tick = () => {
            still = node.scrollTop === last ? still + 1 : 0;
            last = node.scrollTop;
            if (still >= 5) resolve();
            else requestAnimationFrame(tick);
          };
          tick();
        }),
    );
    await page.keyboard.press("End");
    await expect
      .poll(async () => {
        const now = await metrics();
        return now.overflow - now.top;
      })
      .toBeLessThan(2);
    await expect(area).not.toHaveAttribute("data-fade-bottom");
    await expect(area).toHaveAttribute("data-fade-top", "true");
    await expect.poll(() => fade("::after")).toBe(0);
    await page.screenshot({
      path: `test-results/impact-small-scrolled-end-${width}x${height}.png`,
    });
    await inViewport(dialog.getByRole("button", { name: /^Close (?!dialog)/ }));
    await page.keyboard.press("Tab");
    await expect(dialog.locator(":focus")).toHaveCount(1);
  });
}

test("short confirmation list shows no scroll fades", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await page.getByRole("button", { name: "Terminate…", exact: true }).click();
  const area = page.getByRole("dialog").locator(".confirmation-scroll");
  await expect(area).toBeVisible();
  await expect(area).not.toHaveAttribute("data-fade-bottom");
  await expect(area).not.toHaveAttribute("data-fade-top");
});

test("service warning fits and scrolls in a small confirmation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 860, height: 560 });
  await page.addInitScript(
    () =>
      ((window as any).__impact = {
        windows: null,
        children: {
          items: Array.from({ length: 8 }, (_, n) => `worker (PID ${50 + n})`),
          more: 4,
        },
        files: { items: ["/var/lib/postgresql/data/pg_wal"], more: 0 },
        ports: { items: ["TCP 127.0.0.1:5432"], more: 0 },
        service: "postgresql.service",
        critical: false,
      }),
  );
  await page.goto("/");
  const rows = page.getByRole("grid").getByRole("row");
  await rows.nth(1).click();
  for (let row = 2; row <= 4; row++)
    await rows.nth(row).click({ modifiers: ["ControlOrMeta"] });
  await page.getByRole("button", { name: "Terminate…", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.locator(".impact-summary .impact-warning").first(),
  ).toHaveText("A service will probably restart it right away.");
  await page.screenshot({ path: "test-results/impact-service.png" });
  for (const summary of await dialog.locator(".impact-details summary").all())
    await summary.click();
  const list = dialog.getByRole("list", { name: "Affected processes" });
  const service = list.getByRole("heading", { name: "Service" }).last();
  await expect(
    list.getByRole("button", { name: "Copy postgresql.service" }).first(),
  ).toBeAttached();
  await service.scrollIntoViewIfNeeded();
  await expect(service).toBeInViewport();
  const cancel = (await dialog
    .getByRole("button", { name: "Cancel", exact: true })
    .boundingBox())!;
  expect(cancel.y + cancel.height).toBeLessThanOrEqual(560);
  expect(
    await list.evaluate((node) => node.scrollHeight - node.clientHeight),
  ).toBeGreaterThan(0);
  await page.screenshot({ path: "test-results/impact-service-small.png" });
});

test("confirmation without impact adds nothing to the target row", async ({
  page,
}) => {
  await page.addInitScript(
    () =>
      ((window as any).__impact = {
        windows: { items: ["Only window"], more: 0 },
        children: { items: [], more: 0 },
        files: { items: ["/build/scene.blend"], more: 0 },
        ports: { items: [], more: 0 },
      }),
  );
  await page.goto("/");
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await page.getByRole("button", { name: "Terminate…", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/PID \d+/).first()).toBeVisible();
  await expect(dialog.locator(".impact-summary")).toHaveCount(0);
  await expect(dialog.locator(".impact-details")).toHaveCount(0);
});

for (const initialTarget of ["/", "/?empty-target"]) {
  test(`Ports keeps the sidebar file and folder controls available (${initialTarget})`, async ({
    page,
  }) => {
    await page.goto(initialTarget);
    const sidebar = page.locator(".sidebar");
    const heading = page.locator(".workspace-heading");
    const field = page.getByRole("textbox", {
      name: "Target file or folder path",
    });
    await expect(field).toBeVisible();
    await expect(
      sidebar.getByText("INSPECT TARGET", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: /^Ports/ }).click();
    await expect(
      page.getByRole("grid", {
        name: "Local TCP listeners and UDP bindings",
      }),
    ).toBeVisible();
    for (const label of ["Open file", "Open folder"]) {
      await expect(
        sidebar.getByRole("button", { name: label, exact: true }),
      ).toBeEnabled();
    }
    for (const label of ["Choose file", "Choose folder"]) {
      await expect(
        page.getByRole("button", { name: label, exact: true }),
      ).toHaveCount(0);
    }
    await expect(
      sidebar.getByText("INSPECT TARGET", { exact: true }),
    ).toBeVisible();
    await expect(field).toHaveCount(0);
    await page.screenshot({
      path: `test-results/ports-controls${initialTarget === "/" ? "" : "-empty-target"}.png`,
    });

    for (const view of ["Processes", "File usages"]) {
      await sidebar
        .getByRole("button", { name: new RegExp(`^${view}`) })
        .click();
      for (const label of ["Open file", "Open folder"]) {
        await expect(
          sidebar.getByRole("button", { name: label, exact: true }),
        ).toBeVisible();
        await expect(
          heading.getByRole("button", { name: label, exact: true }),
        ).toHaveCount(0);
      }
      await expect(field).toBeVisible();
      if (initialTarget === "/")
        await expect(field).toHaveValue("/workspace/project");
    }
    for (const view of ["Recent targets", "Settings"]) {
      if (view === "Settings") await page.keyboard.press("Control+,");
      else
        await sidebar.getByRole("button", { name: /^Recent targets/ }).click();
      for (const label of ["Open file", "Open folder"]) {
        await expect(
          sidebar.getByRole("button", { name: label, exact: true }),
        ).toBeVisible();
      }
    }
    for (const [label, folder] of [
      ["Open file", false],
      ["Open folder", true],
    ] as const) {
      await sidebar.getByRole("button", { name: /^Ports/ }).click();
      await sidebar.getByRole("button", { name: label, exact: true }).click();
      await expect(field).toBeVisible();
      const calls = await page.evaluate(() => (window as any).__testCalls);
      expect(
        calls.filter(({ command }: any) => command === "choose").at(-1)?.args,
      ).toEqual({ folder });
    }
  });
}

test("Explorer handoffs show the accepted file inspection from Ports", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await page.keyboard.press("Control+3");
  await expect(
    page.getByRole("heading", { name: "Local ports" }),
  ).toBeVisible();
  await page.evaluate(() => {
    (window as any).__emitTestEvent("target-dropped", null);
    (window as any).__emitTestEvent("scan-status", {
      generation: 2,
      revision: 2,
      target: "/workspace/from-explorer.txt",
    });
  });
  await expect(
    page.getByRole("heading", { name: "Processes", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Target file or folder path" }),
  ).toHaveValue("/workspace/from-explorer.txt");
  expect(
    await page.evaluate(() =>
      (window as any).__testCalls.filter(
        (call: any) => call.command === "inspect_dropped",
      ),
    ),
  ).toEqual([]);
});

test("Ports rejects native drops without scanning or switching views", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  const overlay = page.getByRole("heading", {
    name: "Drop file or folder to inspect",
  });
  await page.evaluate(() =>
    (window as any).__emitTestEvent("drag-active", true),
  );
  await expect(overlay).toBeVisible();
  await page.keyboard.press("Control+3");
  await expect(overlay).toHaveCount(0);
  await page.evaluate(() => {
    (window as any).__emitTestEvent("drag-active", true);
    (window as any).__emitTestEvent("target-drop-requested", 1);
  });
  await expect(overlay).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Local ports" }),
  ).toBeVisible();
  expect(
    await page.evaluate(() =>
      (window as any).__testCalls.filter(
        (call: any) => call.command === "inspect_dropped",
      ),
    ),
  ).toEqual([]);

  await page.getByRole("button", { name: /^File usages/ }).click();
  await page.evaluate(() =>
    (window as any).__emitTestEvent("drag-active", true),
  );
  await expect(overlay).toBeVisible();
  await page.evaluate(() =>
    (window as any).__emitTestEvent("target-drop-requested", 2),
  );
  await page.getByRole("button", { name: "This window", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Processes", exact: true }),
  ).toBeVisible();
  await expect(overlay).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__testCalls
          .filter((call: any) => call.command === "inspect_dropped")
          .map((call: any) => call.args.request),
      ),
    )
    .toEqual([2]);
});

test("port searches stay in Rust IPC and expose binding actions safely", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByText("1500 results")).toBeVisible();
  await page.getByRole("button", { name: /^Ports/ }).click();
  const grid = page.getByRole("grid", {
    name: "Local TCP listeners and UDP bindings",
  });
  await expect(grid.getByText("8080", { exact: true })).toBeVisible();
  await expect(grid.getByText("BOUND", { exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/ports.png" });
  await grid
    .getByText("owner unavailable", { exact: true })
    .click({ button: "right" });
  await expect(
    page.getByRole("dialog").getByRole("button", { name: "Force terminate…" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page
    .getByRole("textbox", { name: "Search loaded results" })
    .fill("port:8080");
  await expect(page.getByText(/^1 results?$/)).toBeVisible();
  await grid.getByText("8080", { exact: true }).click({ button: "right" });
  await page
    .getByRole("button", { name: "Copy local endpoint", exact: true })
    .click();
  const calls = await page.evaluate(
    () =>
      (
        window as unknown as {
          __testCalls: { command: string; args: Record<string, any> }[];
        }
      ).__testCalls,
  );
  expect(
    calls.some(
      (call) =>
        call.command === "page" &&
        call.args.query.ports &&
        call.args.query.text === "port:8080",
    ),
  ).toBe(true);
  expect(calls.find((call) => call.command === "copy")?.args.reference).toBe(
    "1:0:port-0",
  );
});

test("Ports show the Docker container and destination port", async ({
  page,
}) => {
  await page.goto("/?dockerPorts");
  await page.getByRole("button", { name: /^Ports/ }).click();
  const grid = page.getByRole("grid", {
    name: "Local TCP listeners and UDP bindings",
  });
  const label = grid.getByText("Docker · imgcompress", { exact: true });
  await expect(label).toBeVisible();
  await grid.getByRole("button", { name: /Docker · imgcompress/ }).click();
  await expect(
    page.getByText("Docker · imgcompress · 3001 → 5000/TCP"),
  ).toBeVisible();
  await label.click({ button: "right" });
  const menu = page.getByRole("dialog");
  await expect(
    menu.getByRole("button", { name: "Copy local endpoint" }),
  ).toBeVisible();
  await expect(
    menu.getByRole("button", { name: /terminate|wait/i }),
  ).toHaveCount(0);
  await menu.getByRole("button", { name: "Stop container…" }).click();
  const confirmation = page.getByRole("dialog", { name: "Stop imgcompress?" });
  const cancel = confirmation.getByRole("button", { name: "Cancel" });
  await expect(cancel).toBeFocused();
  await expect(confirmation).toContainText("entire container");
  await cancel.click();
  await expect(label).toBeVisible();

  await label.click();
  const toolbar = page.locator(".selection-toolbar");
  const clear = await toolbar
    .getByRole("button", { name: "Deselect all" })
    .boundingBox();
  const bounds = await toolbar.boundingBox();
  expect(bounds!.x + bounds!.width - clear!.x - clear!.width).toBeLessThan(20);
  await expect(toolbar.getByRole("button", { name: /terminate/i })).toHaveCount(
    0,
  );
  await toolbar.getByRole("button", { name: "Stop container…" }).click();
  await confirmation
    .getByRole("button", { name: "Stop container", exact: true })
    .click();
  await expect(label).toHaveCount(0);
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(calls.filter((call: any) => call.command === "stop_docker")).toEqual([
    { command: "stop_docker", args: { ticket: "docker-test" } },
  ]);
  expect(calls.some((call: any) => call.command === "terminate")).toBe(false);
});

test("Ports show the Docker stop action for a Windows host listener", async ({
  page,
}) => {
  await page.goto("/?dockerBackend");
  await page.getByRole("button", { name: /^Ports/ }).click();
  const search = page.getByLabel("Search loaded results");
  await search.fill("3001");
  const grid = page.getByRole("grid", {
    name: "Local TCP listeners and UDP bindings",
  });
  await expect(page.getByText(/^1 results?$/)).toBeVisible();
  const inspector = page.getByRole("complementary", {
    name: "Process details",
  });
  await grid.getByText("3001", { exact: true }).click();
  const toolbar = page.locator(".selection-toolbar:not(.selection-hint)");
  await expect(toolbar.getByText("imgcompress")).toBeVisible();
  await expect(inspector.getByText(/imgcompress.*3001/)).toBeVisible();
  await expect(
    inspector.getByRole("button", { name: "Terminate process…" }),
  ).toHaveCount(0);
  await inspector.getByRole("button", { name: "Stop container…" }).click();
  const confirmation = page.getByRole("dialog", { name: "Stop imgcompress?" });
  await confirmation
    .getByRole("button", { name: "Stop container", exact: true })
    .click();
  await expect(page.getByText("No matching local ports")).toBeVisible();
  await expect(search).toHaveValue("3001");
  await expect(toolbar).toHaveCount(0);
  await expect(inspector).toHaveCount(0);
});

test("Docker preloads with a skeleton and retains rows during reopening", async ({
  page,
}) => {
  await page.goto("/?holdDocker");
  const docker = page.getByRole("button", { name: "Docker", exact: true });
  const count = () =>
    page.evaluate(
      () =>
        (window as any).__testCalls.filter(
          ({ command }: any) => command === "docker_containers",
        ).length,
    );
  await expect.poll(count).toBe(1);
  await docker.click();
  const skeleton = page.locator(".docker-skeleton");
  await expect(skeleton).toBeVisible();
  await expect(skeleton).toHaveCSS("animation-name", "none");
  await page.evaluate(() => (window as any).__releaseDockerForTest());
  const row = page.getByRole("row").filter({ hasText: "web-fixture" });
  await expect(row).toBeVisible();
  await expect(skeleton).toHaveCount(0);
  await page.getByRole("button", { name: /^Recent targets/ }).click();
  await docker.click();
  await expect.poll(count).toBe(2);
  await expect(row).toBeVisible();
  await expect(page.getByRole("region", { name: "Container list" })).toHaveCSS(
    "animation-name",
    "none",
  );
  await expect(skeleton).toHaveCount(0);
  await page.evaluate(() => (window as any).__releaseDockerForTest());

  const stop = row.getByRole("button", { name: "Stop container" });
  await expect(stop).toBeEnabled();
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect.poll(count).toBe(3);
  await expect(stop).toBeDisabled();
  await expect(stop).toHaveCSS("opacity", "1");
  await page.evaluate(() => (window as any).__releaseDockerForTest());
  await expect(stop).toBeEnabled();
  await expect(stop).toHaveCSS("opacity", "1");
});

test("Docker tab opens ports, manages containers, and previews cleanup", async ({
  page,
}) => {
  await page.goto("/?holdDockerStop");
  await page.getByRole("button", { name: "Docker", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Docker", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Control+4");
  await expect(
    page.getByRole("heading", { name: "Recent targets", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Control+Shift+Tab");
  const web = page.getByRole("row").filter({ hasText: "web-fixture" });
  const old = page.getByRole("row").filter({ hasText: "old-fixture" });
  await web.locator("summary").click();
  await expect(web).toContainText("0.0.0.0:3001 → 5000/TCP");
  await expect(web.locator(".docker-state")).toHaveAttribute(
    "data-state",
    "running",
  );
  await expect(old.locator(".docker-state")).toHaveAttribute(
    "data-state",
    "exited",
  );
  await web.getByRole("button", { name: "0.0.0.0:3001 → 5000/TCP" }).click();
  await expect(web.getByRole("button", { name: /UDP/ })).toHaveCount(0);
  const calls = () => page.evaluate(() => (window as any).__testCalls);
  expect(
    (await calls()).find((call: any) => call.command === "open_docker_port")
      ?.args,
  ).toEqual({
    address: "0.0.0.0",
    port: 3001,
  });
  const refresh = page.getByRole("button", { name: "Refresh", exact: true });
  await expect(refresh).toHaveCount(1);
  const count = async () =>
    (await calls()).filter((call: any) => call.command === "docker_containers")
      .length;
  const initial = await count();
  await page.keyboard.press("F5");
  await expect.poll(count).toBe(initial + 1);
  await refresh.click();
  await expect.poll(count).toBe(initial + 2);
  await expect(web.locator("code").first()).toHaveAttribute(
    "title",
    "a".repeat(64),
  );

  const columnWidths = () =>
    page
      .getByRole("columnheader")
      .evaluateAll((headers) =>
        headers.map((header) => header.getBoundingClientRect().width),
      );
  const widthsBeforeStop = await columnWidths();
  await web.getByRole("button", { name: "Stop container" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Stop container" })
    .click();
  await expect(web).toHaveAttribute("aria-busy", "true");
  await expect(old).toBeVisible();
  expect(await columnWidths()).toEqual(widthsBeforeStop);
  await page.evaluate(() => (window as any).__releaseDockerStopForTest());
  await expect(web).toContainText("Stopped");
  await expect(web).not.toHaveAttribute("aria-busy", "true");
  expect(await columnWidths()).toEqual(widthsBeforeStop);
  await web.getByRole("button", { name: "Start container" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Start container" })
    .click();
  await expect(web).toContainText("Running");

  await page.getByRole("button", { name: "Remove stopped containers" }).click();
  const cleanup = page.getByRole("dialog");
  await expect(cleanup).toContainText("The preview includes 1");
  await expect(cleanup).toContainText("2.0 KiB");
  await expect(cleanup.getByRole("button", { name: "Cancel" })).toBeFocused();
  await cleanup.getByRole("button", { name: "Cancel" }).click();
  await expect(old).toBeVisible();
  await page.getByRole("button", { name: "Remove stopped containers" }).click();
  await cleanup
    .getByRole("button", { name: "Remove stopped containers" })
    .click();
  await expect(old).toHaveCount(0);
  await expect(page.getByText(/Docker reclaimed/)).toContainText("2.0 KiB");
  await expect(web).toContainText("Running");
});

test("Docker tab scrolls and filters containers in a short window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 500 });
  await page.goto("/?manyDocker");
  await page.getByRole("button", { name: "Docker", exact: true }).click();
  const list = page.getByRole("region", { name: "Container list" });
  await expect(list.getByRole("row")).toHaveCount(43);
  expect(
    await list.evaluate((node) => node.scrollHeight > node.clientHeight),
  ).toBe(true);
  await list.focus();
  await page.keyboard.press("End");
  await expect
    .poll(() => list.evaluate((node) => node.scrollTop))
    .toBeGreaterThan(0);
  const last = list.getByRole("row").filter({ hasText: "worker-40" });
  await expect(last).toBeInViewport();
  const search = page.getByRole("searchbox", { name: "Search containers" });
  await expect(
    list.getByRole("columnheader", { name: "Published host ports" }),
  ).toBeVisible();
  await search.fill("5000");
  await expect(list.getByRole("row")).toHaveCount(2);
  await expect(list.getByText("web-fixture")).toBeVisible();
  const status = page.getByRole("combobox", { name: "State", exact: true });
  await status.selectOption("exited");
  await expect(page.getByText("No matching containers.")).toBeVisible();
  await search.clear();
  await expect(list.getByRole("row")).toHaveCount(2);
  await expect(list.getByText("old-fixture")).toBeVisible();
  await status.selectOption("");
  await search.fill("worker-40");
  await expect(list.getByRole("row")).toHaveCount(2);
  await expect(last).toBeVisible();
  await search.fill("no-such-container");
  await expect(page.getByText("No matching containers.")).toBeVisible();
});

test("Desktop inspections and navigation work without Docker installed", async ({
  page,
}) => {
  await page.goto("/?noDocker");
  const commands = () =>
    page.evaluate(() =>
      (window as any).__testCalls.map(
        ({ command }: { command: string }) => command,
      ),
    );
  await expect.poll(commands).toContain("docker_available");
  await expect(
    page.getByRole("button", { name: "Docker", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("1500 results")).toBeVisible();
  await page.getByRole("button", { name: /^File usages/ }).click();
  await expect(page.getByRole("grid")).toBeVisible();

  await page.getByRole("button", { name: /^Ports/ }).click();
  const ports = page.getByRole("grid", {
    name: "Local TCP listeners and UDP bindings",
  });
  await expect(ports.getByText("8080", { exact: true })).toBeVisible();
  await expect(ports.getByText("BOUND", { exact: true })).toBeVisible();

  await page.keyboard.press("Control+Tab");
  await expect(
    page.getByRole("heading", { name: "Recent targets", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Control+Shift+Tab");
  await expect(ports).toBeVisible();
  await page.getByRole("button", { name: "Open file", exact: true }).click();
  await expect.poll(commands).toContain("choose");
  await expect(
    page.getByRole("heading", { name: "Processes", exact: true }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect.poll(commands).toContain("refresh");
  await expect(page.getByText("1500 results")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Docker", exact: true }),
  ).toHaveCount(0);
  expect(
    (await commands()).filter(
      (command: string) =>
        command.includes("docker") && command !== "docker_available",
    ),
  ).toEqual([]);
});

test("parent termination verifies exit, clears stale details and refreshes", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByText("1500 results")).toBeVisible();
  await page.getByRole("grid").getByRole("row").nth(1).dblclick();
  await page.getByRole("button", { name: "fixture-shell 3000" }).click();
  await page
    .getByRole("button", { name: "Terminate parent…", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeFocused();
  await expect(dialog.locator(".role-badge")).toHaveText("Parent");
  await expect(
    dialog.getByText(
      "Stopping a parent may close its children or your session.",
    ),
  ).toBeVisible();
  await dialog.getByRole("button", { name: /^Close (?!dialog)/ }).click();
  await expect(page.getByText("Waiting for process exit…")).toBeVisible();
  await page.evaluate(() => (window as any).__finishParentTermination());
  await expect(page.getByText("Process exited", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("complementary", { name: "Process details" }),
  ).not.toBeVisible();
  await expect(
    page.getByText("Operation could not complete"),
  ).not.toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Star on GitHub" }).click();
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(calls.some((call: any) => call.command === "refresh")).toBe(true);
  expect(
    calls.find((call: any) => call.command === "prepare_ancestor").args,
  ).toEqual({
    owner: "4000:18446744073709551615:0",
    key: "3000:900:0",
    force: false,
  });
  expect(calls.some((call: any) => call.command === "open_project")).toBe(true);
});

test("details splitter and font preferences resize and persist", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByText("1500 results")).toBeVisible();
  await page.getByRole("grid").getByRole("row").nth(1).dblclick();
  const splitter = page.getByRole("separator", {
    name: "Resize process details",
  });
  await expect(splitter).toHaveAttribute("aria-valuenow", "340");
  await splitter.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(splitter).toHaveAttribute("aria-valuenow", "360");
  const box = (await splitter.boundingBox())!;
  await page.mouse.move(box.x + 4, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x - 56, box.y + 40);
  await page.mouse.up();
  await expect(splitter).toHaveAttribute("aria-valuenow", "420");
  await page.keyboard.press("Control+,");
  await page
    .getByRole("combobox", { name: "Size", exact: true })
    .selectOption("18");
  await expect(page.locator("html")).toHaveCSS("font-size", "18px");
  await page.reload();
  await expect(page.locator("html")).toHaveCSS("font-size", "18px");
  await page.getByRole("grid").getByRole("row").nth(1).dblclick();
  await expect(splitter).toHaveAttribute("aria-valuenow", "420");
  await expect(page.getByRole("grid").getByRole("row").nth(1)).toHaveCSS(
    "height",
    "53px",
  );
  await page.screenshot({ path: "test-results/large-font-details.png" });
  await page.setViewportSize({ width: 860, height: 700 });
  const panel = await page
    .getByRole("complementary", { name: "Process details" })
    .boundingBox();
  expect(panel!.x + panel!.width).toBeLessThanOrEqual(861);
});

test("theme presets persist and ancestry reads from parent to highlighted process", async ({
  page,
}) => {
  await page.goto("/");
  for (const [label, id] of [
    ["Rider Dark", "rider"],
    ["VS Code Dark", "vscode"],
    ["OFLH Purple", "purple"],
  ]) {
    await page.keyboard.press("Control+,");
    const choice = page.getByRole("button", { name: label, exact: true });
    await choice.click();
    await expect(choice).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("html")).toHaveAttribute("data-theme", id);
    await page.screenshot({ path: `test-results/theme-${id}.png` });
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", id);
  }
  await page.getByRole("grid").getByRole("row").nth(1).dblclick();
  const ancestry = page.getByRole("list", { name: "Process ancestry" });
  await expect(ancestry.getByRole("button").nth(0)).toHaveText(/fixture-init/);
  await expect(ancestry.getByRole("button").nth(1)).toHaveText(/fixture-shell/);
  const current = ancestry.getByRole("button", {
    name: /Blender Current process 4000/,
  });
  await expect(current).toHaveAttribute("aria-pressed", "true");
  await ancestry.getByRole("button", { name: "fixture-shell 3000" }).click();
  await expect(current).toHaveAttribute("aria-pressed", "false");
  await expect(
    page.getByRole("button", { name: "Terminate parent…", exact: true }),
  ).toBeVisible();
  await current.click();
  await expect(
    page.getByRole("button", { name: "Terminate process…", exact: true }),
  ).toBeVisible();
  await ancestry.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/ancestry-purple.png" });
});

test("workspace shortcuts expose hints and respect editors and dialogs", async ({
  page,
}) => {
  await page.goto("/");
  const modifier = await commandModifier(page);
  await expect(
    page.getByRole("button", { name: "Refresh", exact: true }),
  ).toHaveAttribute("title", new RegExp(`${modifier}.*R.*F5`));
  await page.keyboard.press("Control+3");
  await expect(
    page.getByRole("heading", { name: "Local ports" }),
  ).toBeVisible();
  await page.keyboard.press("/");
  const search = page.getByRole("textbox", { name: "Search loaded results" });
  await expect(search).toBeFocused();
  await page.keyboard.press("Control+1");
  await expect(
    page.getByRole("heading", { name: "Local ports" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+1");
  await expect(
    page.getByRole("heading", { name: "Processes", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Control+Tab");
  await expect(
    page.getByRole("heading", { name: "File usages", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Control+Shift+Tab");
  await page.getByRole("grid").getByRole("row").nth(1).dblclick();
  await page.keyboard.press("Control+Shift+d");
  await expect(
    page.getByRole("complementary", { name: "Process details" }),
  ).not.toBeVisible();
  await page.keyboard.press("Control+Shift+d");
  await expect(
    page.getByRole("complementary", { name: "Process details" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Terminate…", exact: true }).click();
  await page.keyboard.press("Control+3");
  await expect(
    page.getByRole("heading", { name: "Processes", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+,");
  await expect(
    page.getByRole("heading", { name: "Settings", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Control+f");
  await expect(search).toBeFocused();
});

test("shortcut titles use the Command glyph when the platform is macOS", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", {
      configurable: true,
      get: () => "MacIntel",
    });
  });
  await page.goto("/");
  await expect(await commandModifier(page)).toBe("⌘");
  await expect(
    page.getByRole("button", { name: "Refresh", exact: true }),
  ).toHaveAttribute("title", "Refresh (⌘+R or F5)");
  await expect(
    page.getByRole("button", { name: "New window", exact: true }),
  ).toHaveAttribute("title", "Open a separate OFLH window (⌘+Shift+N)");
  const pickers = page.getByRole("group", { name: "Choose a scan target" });
  await expect(
    pickers.getByRole("button", { name: "Choose file" }),
  ).toHaveAttribute("title", "Choose a file to scan (⌘+O)");
  await expect(
    pickers.getByRole("button", { name: "Choose folder" }),
  ).toHaveAttribute("title", "Choose a folder to scan (⌘+Shift+O)");
});

for (const [locale, applyLabel] of [
  ["en", "Apply theme"],
  ["de", "Theme anwenden"],
  ["zh", "应用主题"],
]) {
  test(`first launch applies the theme without inspecting in ${locale}`, async ({
    page,
  }) => {
    await page.goto("/");
    await page.evaluate((language) => {
      localStorage.removeItem("oflh-theme");
      localStorage.setItem("oflh-language", language);
    }, locale);
    await page.reload();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: applyLabel, exact: true }).click();
    await expect(dialog).not.toBeVisible();
    const calls = await page.evaluate(() => (window as any).__testCalls);
    expect(
      calls.some((call: any) =>
        [
          "refresh",
          "inspect",
          "inspect_ports",
          "choose",
          "revisit",
          "follow_process",
        ].includes(call.command),
      ),
    ).toBe(false);
    await page.reload();
    await expect(dialog).not.toBeVisible();
  });
}

test("first launch previews a theme and migrates neutral Dark", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.removeItem("oflh-theme"));
  await page.reload();
  const dialog = page.getByRole("dialog", { name: "Make OFLH yours" });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "VS Code Dark", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    dialog.getByRole("button", { name: "Dark", exact: true }),
  ).toHaveCount(0);
  await dialog
    .getByRole("button", { name: "OFLH Purple", exact: true })
    .click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "purple");
  await page.screenshot({ path: "test-results/first-launch.png" });
  await dialog.getByRole("button", { name: "Apply theme" }).click();
  await page.reload();
  await expect(dialog).not.toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "purple");
  await page.evaluate(() => localStorage.setItem("oflh-theme", "dark"));
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "vscode");
  await expect(dialog).not.toBeVisible();
});

// #200: the scope bar is one translated sentence, not a translated prefix
// joined to a hard-coded English "for".
for (const [locale, showAll, scope] of [
  [
    "en",
    "View all matching file usages",
    /^Showing file usages for FixturePdfEditor/,
  ],
  [
    "de",
    "Alle passenden Dateizugriffe anzeigen",
    /^Angezeigt werden Dateinutzungen für FixturePdfEditor/,
  ],
  ["zh", "查看所有匹配的文件使用情况", /^显示 FixturePdfEditor 的文件使用情况/],
] as const) {
  test(`the process scope bar reads as one translated sentence (${locale})`, async ({
    page,
  }) => {
    await page.addInitScript((language) => {
      (window as any).__fileMatchFixture = true;
      localStorage.setItem("oflh-language", language);
    }, locale);
    await page.goto("/");
    await page.getByRole("grid").getByRole("row").nth(1).click();
    const panel = page.getByRole("complementary");
    await panel.getByRole("button", { name: showAll, exact: true }).click();
    const bar = page.locator(".scope-bar");
    await expect(bar).toBeVisible();
    await expect(bar).toHaveText(scope);
    await expect(bar.locator("strong")).toHaveText("FixturePdfEditor");
    if (locale !== "en") await expect(bar).not.toContainText(" for ");
  });
}

test("process search shows matching file paths and grouped references above ancestry", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__fileMatchFixture = true;
  });
  await page.goto("/");
  const search = page.getByRole("textbox", { name: "Search loaded results" });
  await search.fill("bestell");
  const row = page.getByRole("grid").getByRole("row").nth(1);
  const path = row.locator(".path-cell");
  await expect(path).toContainText("Bestellbestätigung .pdf");
  await expect(path).not.toContainText("PdfEditor.exe");
  await expect(path).toHaveCSS("white-space", "normal");
  await row
    .getByRole("button", { name: "Show all 4 matching files", exact: true })
    .click();
  const panel = page.getByRole("complementary", { name: "Process details" });
  const files = panel.getByRole("region", {
    name: "Matching files",
    exact: true,
  });
  await expect(files).toBeInViewport();
  await expect(files.locator(".matching-file-list > li")).toHaveCount(3);
  const first = files.locator(".matching-file-list > li").first();
  await expect(first).toContainText("Bestellbestätigung .pdf");
  await first
    .getByText("3 references · access and evidence", { exact: true })
    .click();
  await expect(first).toContainText("Sharing conflict; owner unverified");
  await expect(first.locator("details li")).toHaveCount(3);
  await first.getByRole("button", { name: "Copy path", exact: true }).click();
  await first.getByRole("button", { name: "Reveal", exact: true }).click();
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(
    calls.find((call: any) => call.command === "copy").args.reference,
  ).toBe("1:0:0");
  expect(
    calls.find((call: any) => call.command === "reveal").args.reference,
  ).toBe("1:0:0");
  expect(
    await files.evaluate((element) =>
      element.compareDocumentPosition(
        element.parentElement!.querySelector(".ancestry")!,
      ),
    ),
  ).toBe(4);
  await page.screenshot({ path: "test-results/matching-process-files.png" });
  await files
    .getByRole("button", { name: "View all matching file usages", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "File usages", exact: true }),
  ).toBeVisible();
  await expect(search).toHaveValue("bestell");
  await expect(page.getByRole("grid")).toHaveAttribute("aria-rowcount", "7");
});

test("matching files Reveal on a folder entry opens that folder and reports permission errors", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__folderRevealFixture = true;
    localStorage.setItem("oflh-language", "de");
  });
  await page.goto("/");
  await page.getByRole("grid").getByRole("row").nth(1).click();
  const files = page.getByRole("region", {
    name: "Passende Dateien",
    exact: true,
  });
  await expect(files).toBeVisible();
  const entries = files.locator(".matching-file-list > li");
  await expect(entries).toHaveCount(2);
  const folder = entries.nth(0);
  const file = entries.nth(1);
  await expect(folder).toContainText(
    "C:\\Program Files\\WindowsApps\\SpotifyAB.SpotifyMusic_1.309.205.0_x64__zpdnekdrzrea0",
  );
  await expect(folder).not.toContainText("chrome_100_percent.pak");
  await folder
    .getByText("1 Referenz · Zugriff und Nachweise", { exact: true })
    .click();
  await expect(folder).toContainText("Offen · Ordner");
  await file
    .getByText("1 Referenz · Zugriff und Nachweise", { exact: true })
    .click();
  await expect(file).toContainText("chrome_100_percent.pak");
  await folder.getByRole("button", { name: "Anzeigen", exact: true }).click();
  await file.getByRole("button", { name: "Anzeigen", exact: true }).click();
  const revealCalls = await page.evaluate(() =>
    (window as any).__testCalls.filter(
      (call: any) => call.command === "reveal",
    ),
  );
  expect(revealCalls.map((call: any) => call.args)).toEqual([
    { revision: 1, reference: "1:0:0", containing: false },
    { revision: 1, reference: "1:0:1", containing: false },
  ]);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.evaluate(() => {
    (window as any).__failRevealReferences = ["1:0:0"];
  });
  await folder.getByRole("button", { name: "Anzeigen", exact: true }).click();
  const errorBanner = page.getByRole("alert");
  await expect(errorBanner).toContainText(
    "Der Vorgang konnte nicht abgeschlossen werden",
  );
  await expect(errorBanner).toContainText(
    "The file manager could not open this folder. It may be inaccessible.",
  );
  await page.screenshot({
    path: "test-results/reveal-folder-entry.png",
  });
});

test("a changed process search updates file details without carrying the previous path", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__fileMatchFixture = true;
  });
  await page.goto("/");
  const search = page.getByRole("textbox", { name: "Search loaded results" });
  await search.fill("bestellbest");
  await page.getByRole("grid").getByRole("row").nth(1).click();
  const files = page.getByRole("region", {
    name: "Matching files",
    exact: true,
  });
  await expect(files).toContainText("Bestellbestätigung .pdf");
  await search.fill("Bestellung-2");
  await expect(files).toContainText("Bestellung-2.pdf");
  await expect(files).not.toContainText("Bestellbestätigung .pdf");
  await expect(
    files.getByRole("button", { name: "Copy path", exact: true }),
  ).toBeEnabled();
  await search.fill("absent-file");
  await expect(page.getByRole("grid")).toHaveAttribute("aria-rowcount", "1");
  // The process no longer matches, so its details close instead of
  // showing a stale path.
  await expect(files).toHaveCount(0);
});

test("clicking +N in a process search opens details on matching files", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__searchClearRaceFixture = true;
  });
  await page.setViewportSize({ width: 860, height: 560 });
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await page
    .getByRole("textbox", { name: "Search loaded results" })
    .fill("spotify");
  const row = page.getByRole("grid").getByRole("row").nth(1);
  const more = row.locator(".matching-files-more");
  await expect(more).toBeVisible();
  await expect(more).toHaveText("+3 more");
  await more.click();
  const panel = page.getByRole("complementary", { name: "Process details" });
  const files = panel.getByRole("region", {
    name: "Matching files",
    exact: true,
  });
  await expect(files).toBeVisible();
  await expect(
    files.getByRole("heading", { name: /Matching files/ }),
  ).toBeInViewport();
  await expect(
    files.getByRole("button", {
      name: "View all matching file usages",
      exact: true,
    }),
  ).toBeVisible();
  // A second click must still bring the section into view. Opening the row
  // first, then scrolling the panel, is what leaves +N looking like a no-op.
  await panel.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(
    files.getByRole("heading", { name: /Matching files/ }),
  ).not.toBeInViewport();
  await more.click();
  await expect(
    files.getByRole("heading", { name: /Matching files/ }),
  ).toBeInViewport();
  await expect(files).toBeFocused();
  await expect(more).toHaveAccessibleName("Show all 4 matching files");
});

// Records every focus change with the stack that caused it, so a failing
// run names the code that moved focus away from the search box.
async function traceFocus(page: import("@playwright/test").Page) {
  await page.evaluate(() => {
    const log: string[] = [];
    (window as any).__focusLog = log;
    document.addEventListener(
      "focusin",
      (event) => {
        const target = event.target as HTMLElement;
        const name =
          target.getAttribute("aria-label") ||
          target.className ||
          target.tagName;
        const stack = (new Error().stack || "")
          .split("\n")
          .slice(2, 8)
          .map((line) => line.trim())
          .join(" | ");
        log.push(`${target.tagName}.${name} <- ${stack}`);
      },
      true,
    );
  });
}

const searchFocusCases: {
  name: string;
  arrange: (page: import("@playwright/test").Page) => Promise<void>;
  initial?: string;
}[] = [
  {
    name: "after double-clicking a row",
    arrange: async (page) => {
      await page.getByRole("grid").getByRole("row").nth(1).dblclick();
    },
  },
  {
    name: "after double-clicking a row and deselecting it",
    arrange: async (page) => {
      await page.getByRole("grid").getByRole("row").nth(1).dblclick();
      await page.getByRole("button", { name: "Deselect all" }).click();
      await expect(
        page.getByRole("button", { name: "Deselect all" }),
      ).toHaveCount(0);
    },
  },
  {
    name: "after opening a row with Enter",
    arrange: async (page) => {
      await page.getByRole("grid").getByRole("row").nth(1).click();
      await page.keyboard.press("Enter");
    },
  },
  {
    name: "after clicking +N in an earlier search",
    initial: "sp",
    arrange: async (page) => {
      await page
        .getByRole("textbox", { name: "Search loaded results" })
        .fill("sp");
      await page
        .getByRole("grid")
        .getByRole("row")
        .nth(1)
        .locator(".matching-files-more")
        .click();
    },
  },
  {
    name: "after details were opened, closed, and another row was clicked",
    arrange: async (page) => {
      const row = page.getByRole("grid").getByRole("row").nth(1);
      await row.dblclick();
      await row.getByRole("button", { name: /^Close details/ }).click();
      await page.getByRole("grid").getByRole("row").nth(3).click();
    },
  },
  {
    name: "after only selecting a row",
    arrange: async (page) => {
      await page.getByRole("grid").getByRole("row").nth(1).click();
    },
  },
];

for (const scenario of searchFocusCases) {
  test(`typing a process search keeps focus ${scenario.name}`, async ({
    page,
  }) => {
    await page.addInitScript(() => {
      (window as any).__searchClearRaceFixture = true;
    });
    await page.goto("/");
    await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
    await scenario.arrange(page);
    const search = page.getByRole("textbox", { name: "Search loaded results" });
    await search.click();
    await search.press("End");
    await traceFocus(page);
    const typed = scenario.initial ? "otify" : "spotify";
    await search.pressSequentially(typed, { delay: 60 });
    // Let the filtered page arrive; the steal happened when it rendered.
    await expect(page.getByText("12 results", { exact: true })).toBeVisible();
    await page.waitForTimeout(250);
    const log = await page.evaluate(() => (window as any).__focusLog);
    expect(log, "focus moved while typing").toEqual([]);
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("spotify");
    await page.screenshot({
      path: `test-results/search-focus-${scenario.name.replace(/\W+/g, "-")}.png`,
    });
  });
}

test("typing a process search keeps the toolbar mounted and Select all steady", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__searchClearRaceFixture = true;
  });
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  const search = page.getByRole("textbox", { name: "Search loaded results" });
  const selectAll = page.getByRole("button", { name: "Select all" });
  await expect(selectAll).toBeEnabled();
  await search.click();
  await page.evaluate(() => {
    const toolbar = document.querySelector(".search-toolbar")!;
    const nodes = [
      ...toolbar.querySelectorAll("input, button.select-all, details"),
    ];
    const changes: string[] = [];
    new MutationObserver((records) => {
      for (const record of records) {
        const target = record.target as HTMLElement;
        if (record.type === "attributes" && target.matches("button.select-all"))
          changes.push(
            `${record.attributeName}=${target.getAttribute(record.attributeName!)}`,
          );
        for (const node of record.removedNodes)
          if (nodes.some((kept) => node === kept || node.contains(kept)))
            changes.push(`removed ${(node as HTMLElement).className}`);
      }
    }).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["disabled", "aria-pressed"],
    });
    (window as any).__toolbar = { nodes, changes };
  });
  await search.pressSequentially("spotify", { delay: 60 });
  await expect(page.getByText("12 results", { exact: true })).toBeVisible();
  await expect(selectAll).toBeEnabled();
  const result = await page.evaluate(() => {
    const { nodes, changes } = (window as any).__toolbar;
    const toolbar = document.querySelector(".search-toolbar")!;
    const current = [
      ...toolbar.querySelectorAll("input, button.select-all, details"),
    ];
    return {
      changes,
      sameNodes: nodes.every(
        (node: Element, index: number) => node === current[index],
      ),
    };
  });
  expect(result.changes).toEqual([]);
  expect(result.sameNodes).toBe(true);
});

test("process search filters once typing pauses while the box updates on every key", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__searchClearRaceFixture = true;
  });
  // The pause is measured on the page clock: a slow runner's real gaps
  // between keys must not count as a pause in typing.
  await page.clock.install();
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  const search = page.getByRole("textbox", { name: "Search loaded results" });
  await search.click();
  await page.evaluate(() => ((window as any).__testCalls.length = 0));
  const searches = () =>
    page.evaluate(() =>
      (window as any).__testCalls
        .filter(
          (call: any) =>
            call.command === "page" || call.command === "select_all",
        )
        .map((call: any) => `${call.command}:${call.args.query.text}`)
        .sort(),
    );
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  for (const [index, key] of [..."spotify"].entries()) {
    await page.keyboard.type(key);
    await expect(search).toHaveValue("spotify".slice(0, index + 1));
    await page.clock.runFor(80);
    expect(await searches(), `after "${key}"`).toEqual([]);
  }
  await page.clock.runFor(200);
  await page.clock.resume();
  await expect.poll(searches).toEqual(["page:spotify", "select_all:spotify"]);
  await expect(page.getByText("12 results", { exact: true })).toBeVisible();
});

test("process details close when a search filters the process out and stay while it matches", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__searchClearRaceFixture = true;
  });
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  const search = page.getByRole("textbox", { name: "Search loaded results" });
  const panel = page.getByRole("complementary", { name: "Process details" });
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await expect(panel).toBeVisible();
  await search.click();
  await search.pressSequentially("spotify-0", { delay: 40 });
  await expect(page.getByText(/^1 results?$/)).toBeVisible();
  await expect(panel).toBeVisible();
  await expect(page.getByText("1 process selected")).toBeVisible();
  await search.fill("");
  await search.pressSequentially("launcher", { delay: 40 });
  await expect(page.getByText(/^1 results?$/)).toBeVisible();
  await expect(panel).not.toBeVisible();
  await expect(search).toBeFocused();
  // Selection may include processes outside the view, so it stays.
  await expect(page.getByText("1 process selected")).toBeVisible();
});

test("process search rows with matching paths keep their layout", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__searchClearRaceFixture = true;
  });
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  const search = page.getByRole("textbox", { name: "Search loaded results" });
  await search.fill("spotify");
  await expect(page.locator(".matching-files-more").first()).toBeVisible();
  await expect(page.getByRole("grid")).toHaveAttribute("aria-rowcount", "13");
  await assertVirtualRowsLayout(page);
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await expect(page.locator(".matching-files-more")).toHaveCount(0);
  await assertVirtualRowsLayout(page);
  await watchVirtualRowLayout(page);
  await search.fill("spotify");
  await expect(page.locator(".matching-files-more").first()).toBeVisible();
  await assertVirtualRowsLayout(page);
  await assertNoWatchedVirtualRowViolations(page);
});

test("clearing a process search quickly drops stale matches and keeps rows from overlapping", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__searchClearRaceFixture = true;
    (window as any).__pageDelayMsForTest = 200;
  });
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.goto("/");
  const search = page.getByRole("textbox", { name: "Search loaded results" });
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await watchVirtualRowLayout(page);
  await search.fill("spotify");
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(search).toHaveValue("");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await expect(page.locator(".matching-files-more")).toHaveCount(0);
  await assertVirtualRowsLayout(page);
  await search.pressSequentially("spotify", { delay: 20 });
  await expect(page.locator(".matching-files-more").first()).toBeVisible();
  await assertVirtualRowsLayout(page);
  for (let i = 0; i < 7; i++) await search.press("Backspace");
  await expect(search).toHaveValue("");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await expect(page.locator(".matching-files-more")).toHaveCount(0);
  await assertVirtualRowsLayout(page);
  // A second search after short rows were measured is the overlap case in #169.
  await search.fill("spotify");
  await expect(page.locator(".matching-files-more").first()).toBeVisible();
  await assertVirtualRowsLayout(page);
  await assertNoWatchedVirtualRowViolations(page);
});

test("the grid keeps its rows on screen while the next query loads", async ({
  page,
}) => {
  await page.goto("/");
  const search = page.getByRole("textbox", { name: "Search loaded results" });
  const grid = page.getByRole("grid");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await search.fill("node");
  await expect(page.getByText("300 results", { exact: true })).toBeVisible();
  await expect(grid).toHaveAttribute("aria-busy", "false");
  // Remember the row elements so a refilter can be told apart from a rebuild.
  await page.evaluate(() => {
    document
      .querySelectorAll(".data-row")
      .forEach((row) => ((row as any).__sameRow = true));
    const frames = { total: 0, empty: 0, loadingText: 0 };
    (window as any).__gridFrames = frames;
    const sample = () => {
      const rows = document.querySelectorAll(".data-row").length;
      frames.total++;
      if (!rows) frames.empty++;
      if (!rows && /Loading results/.test(document.body.innerText))
        frames.loadingText++;
      (window as any).__gridSampler = requestAnimationFrame(sample);
    };
    sample();
    (window as any).__pageDelayMsForTest = 700;
  });
  await search.press("Backspace");
  await expect(search).toHaveValue("nod");
  // The debounce has fired and the page request is in flight.
  await expect(grid).toHaveAttribute("aria-busy", "true");
  await page.waitForTimeout(250);
  await page.screenshot({ path: "test-results/grid-stale-while-loading.png" });
  const during = await page.evaluate(() => ({
    rows: document.querySelectorAll(".data-row").length,
    kept: document.querySelectorAll(".data-row").length
      ? [...document.querySelectorAll(".data-row")].every(
          (row) => (row as any).__sameRow,
        )
      : false,
  }));
  expect(during.rows, "rows stay visible while loading").toBeGreaterThan(5);
  expect(during.kept).toBe(true);
  await expect(grid).toHaveAttribute("aria-busy", "false");
  await page.evaluate(() => {
    cancelAnimationFrame((window as any).__gridSampler);
    (window as any).__pageDelayMsForTest = 0;
  });
  const result = await page.evaluate(() => ({
    frames: (window as any).__gridFrames,
    rows: document.querySelectorAll(".data-row").length,
    sameRows: [...document.querySelectorAll(".data-row")].filter(
      (row) => (row as any).__sameRow,
    ).length,
  }));
  expect(result.frames.empty, "frames with an empty grid").toBe(0);
  expect(result.frames.loadingText).toBe(0);
  // Same processes match "nod" and "node", so React should reuse their rows.
  expect(result.sameRows).toBe(result.rows);
});

test("stale rows are read-only until the page for the new query arrives", async ({
  page,
}) => {
  await page.goto("/");
  const search = page.getByRole("textbox", { name: "Search loaded results" });
  const grid = page.getByRole("grid");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await page.evaluate(() => ((window as any).__pageDelayMsForTest = 900));
  await search.fill("node");
  await expect(grid).toHaveAttribute("aria-busy", "true");
  expect(
    await grid.locator(".data-row").count(),
    "the previous rows are still on screen",
  ).toBeGreaterThan(5);
  const box = await grid.locator(".data-row").first().boundingBox();
  expect(box).not.toBeNull();
  // A real pointer lands on the container, not on the stale row.
  await page.mouse.click(box!.x + 330, box!.y + box!.height / 2);
  await page.mouse.dblclick(box!.x + 330, box!.y + box!.height / 2);
  await grid.focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("complementary", { name: "Process details" }),
  ).toHaveCount(0);
  await expect(page.getByText(/process(es)? selected/)).toHaveCount(0);
  await expect(page.getByText("300 results", { exact: true })).toBeVisible();
  await expect(grid).toHaveAttribute("aria-busy", "false");
  await grid.getByRole("row").nth(1).click();
  await expect(page.getByText("1 process selected")).toBeVisible();
});

test("switching views never shows the previous view's rows under new columns", async ({
  page,
}) => {
  await page.goto("/");
  const grid = page.getByRole("grid");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await page.evaluate(() => ((window as any).__pageDelayMsForTest = 800));
  await page.keyboard.press("Control+3");
  await expect(
    page.getByRole("heading", { name: "Local ports" }),
  ).toBeVisible();
  await page.waitForTimeout(250);
  await expect(grid.getByText("Blender")).toHaveCount(0);
  await expect(grid.locator(".data-row")).toHaveCount(0);
  await expect(grid.getByText("8080", { exact: false })).toBeVisible();
});

test("virtual process rows keep their boxes through search, font, columns and resize", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__searchClearRaceFixture = true;
  });
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  const search = page.getByRole("textbox", { name: "Search loaded results" });
  await watchVirtualRowLayout(page);
  await search.fill("spotify");
  await expect(page.locator(".matching-files-more").first()).toBeVisible();
  await assertVirtualRowsLayout(page);
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await assertVirtualRowsLayout(page);
  await search.fill("spotify");
  await expect(page.locator(".matching-files-more").first()).toBeVisible();
  await assertVirtualRowsLayout(page);
  await page.keyboard.press("Control+,");
  await page
    .getByRole("combobox", { name: "Size", exact: true })
    .selectOption("18");
  await expect(page.locator("html")).toHaveCSS("font-size", "18px");
  await page.keyboard.press("Control+1");
  await expect(page.locator(".matching-files-more").first()).toBeVisible();
  await assertVirtualRowsLayout(page);
  await page.locator("details.column-picker > summary").click();
  await page
    .getByRole("group", { name: "Visible columns" })
    .getByLabel("CPU", { exact: true })
    .uncheck();
  await expect(
    page.getByRole("grid").getByRole("columnheader", { name: "CPU" }),
  ).toHaveCount(0);
  await page.locator("details.column-picker > summary").click();
  await assertVirtualRowsLayout(page);
  await page.setViewportSize({ width: 860, height: 560 });
  await expect(page.locator(".matching-files-more").first()).toBeVisible();
  await assertVirtualRowsLayout(page);
  await assertNoWatchedVirtualRowViolations(page);
});

for (const [
  locale,
  sendLabel,
  messageLabel,
  delivery,
  previewLabel,
  ownNotice,
] of [
  [
    "en",
    "Send message…",
    "Message",
    "The recipient does not need OFLH.",
    "Recipient preview",
    "This is your own session.",
  ],
  [
    "de",
    "Nachricht senden…",
    "Nachricht",
    "Der Empfänger braucht kein OFLH.",
    "Empfängervorschau",
    "Das ist deine eigene Sitzung.",
  ],
  [
    "zh",
    "发送消息…",
    "消息",
    "收件人无需安装 OFLH。",
    "收件人预览",
    "这是你自己的会话。",
  ],
]) {
  test(`native message preview retains the file context and explains delivery in ${locale}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 860, height: 560 });
    await page.addInitScript((language) => {
      localStorage.setItem("oflh-language", language);
      (window as any).__fileMatchFixture = true;
      (window as any).__multiUser = { elevated: true };
    }, locale);
    await page.goto("/");
    // The same synthetic search field and grid exist in each locale.
    await page.locator(".search-box input").fill("bestellbest");
    // Wait for the debounced search before picking the filtered row.
    await expect(page.getByRole("grid")).toHaveAttribute("aria-rowcount", "2");
    const row = page.getByRole("grid").getByRole("row").nth(1);
    await row.click();
    const sendMessage = page
      .getByRole("complementary")
      .getByRole("button", { name: sendLabel, exact: true });
    await expect(sendMessage).toBeEnabled();
    // At 860x560 the details panel opens over the still-wide process row.
    // Wait until that overlap is gone, otherwise the click hits the row.
    await expect
      .poll(async () => {
        const button = await sendMessage.boundingBox();
        const rowBox = await row.boundingBox();
        if (!button) return "no-button";
        if (!rowBox) return "ok";
        const overlap = !(
          button.x >= rowBox.x + rowBox.width ||
          rowBox.x >= button.x + button.width ||
          button.y >= rowBox.y + rowBox.height ||
          rowBox.y >= button.y + button.height
        );
        return overlap ? "overlap" : "ok";
      })
      .toBe("ok");
    await sendMessage.click();
    const modal = page.getByRole("dialog");
    await expect(modal).toBeVisible();
    await expect(modal).toContainText(delivery);
    await expect(modal).toContainText(ownNotice);
    const note = modal.getByRole("textbox", {
      name: messageLabel,
      exact: true,
    });
    await expect(note).not.toBeEmpty();
    await note.fill("hey");
    const preview = modal.locator(".session-message-preview");
    await expect(preview.getByText(new RegExp(previewLabel))).toBeVisible();
    await expect(preview).toContainText("Bestellbestätigung .pdf");
    await expect(preview).toContainText("FixturePdfEditor");
    await expect(preview).toContainText("4000");
    await expect(preview).toContainText("hey");
    const text = await preview.locator("pre").innerText();
    const send = modal.locator(".modal-actions .primary");
    await expect(send).toBeEnabled();
    await expect(send).toBeInViewport();
    await page.screenshot({
      path: `test-results/native-message-${locale}.png`,
    });
    await send.click();
    await expect(modal).not.toBeVisible();
    const calls = await page.evaluate(() =>
      (window as any).__testCalls.filter(
        (call: any) => call.command === "send_message",
      ),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].args.text).toBe(text);
    expect(calls[0].args.key).toBe("4000:18446744073709551615:0");
    expect([...calls[0].args.text].length).toBeLessThanOrEqual(1000);
  });
}

test("native message limits include automatic context and stale drafts cannot send", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__fileMatchFixture = true;
    (window as any).__multiUser = { elevated: true };
  });
  await page.goto("/");
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await page
    .getByRole("button", { name: "Send message…", exact: true })
    .click();
  const modal = page.getByRole("dialog");
  const note = modal.getByRole("textbox", { name: "Message", exact: true });
  const send = modal.getByRole("button", { name: "Send", exact: true });
  await note.fill("x".repeat(1000));
  await expect(send).toBeDisabled();
  await expect(modal).toContainText("The full message is too long.");
  await note.fill(" ");
  await expect(send).toBeDisabled();
  await note.fill("Please check this file.");
  await expect(send).toBeEnabled();
  // A newly accepted native snapshot must not be combined with the old draft.
  await page.evaluate(() => {
    (window as any).__waitFree({
      event: "scan-status",
      payload: {
        generation: 2,
        revision: 2,
        scanning: false,
        elapsed_ms: 0,
        last_scan_elapsed_ms: 100,
        progress: {
          phase: "files",
          processes: 1,
          resources: 1,
          files: 1,
          directories: 0,
        },
        target: "/workspace/project",
        processes: 1,
        ports: 0,
        usages: 1,
        warnings: [],
        error: null,
        wait: { waiting: false, elapsed_ms: 0, outcome: null, error: null },
        version: "development",
        commit: "",
        build_url: "",
        pull_request_url: "",
      },
    });
  });
  await expect(send).toBeDisabled();
  await expect(modal).toContainText(
    "Close this draft and reopen it from the current results.",
  );
  const calls = await page.evaluate(() =>
    (window as any).__testCalls.filter(
      (call: any) => call.command === "send_message",
    ),
  );
  expect(calls).toHaveLength(0);
});

test("the details panel stays on screen while the next process loads", async ({
  page,
}) => {
  await page.goto("/");
  const grid = page.getByRole("grid");
  const panel = page.getByRole("complementary", { name: "Process details" });
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await grid.getByRole("row").nth(2).click();
  await expect(panel).toBeVisible();
  await expect(panel.getByText("PID 4001", { exact: true })).toBeVisible();
  const before = await grid.boundingBox();
  await page.evaluate(() => {
    (window as any).__detailsDelayMsForTest = 900;
    const frames = { total: 0, withoutPanel: 0 };
    (window as any).__panelFrames = frames;
    const sample = () => {
      frames.total++;
      if (!document.querySelector(".inspector")) frames.withoutPanel++;
      (window as any).__panelSampler = requestAnimationFrame(sample);
    };
    sample();
  });
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(300);
  await page.screenshot({ path: "test-results/details-while-switching.png" });
  // The old details are still there, marked busy and not clickable.
  await expect(panel).toBeVisible();
  await expect(panel.getByText("PID 4001", { exact: true })).toBeVisible();
  await expect(panel).toHaveAttribute("aria-busy", "true");
  await expect(panel).toHaveJSProperty("inert", true);
  const during = await grid.boundingBox();
  expect(during!.width, "the grid does not jump to full width").toBe(
    before!.width,
  );
  await expect(panel.getByText("PID 4002", { exact: true })).toBeVisible();
  await expect(panel).not.toHaveAttribute("aria-busy", "true");
  await expect(panel).toHaveJSProperty("inert", false);
  const frames = await page.evaluate(() => {
    cancelAnimationFrame((window as any).__panelSampler);
    return (window as any).__panelFrames;
  });
  expect(frames.withoutPanel, "frames without the panel").toBe(0);
  expect((await grid.boundingBox())!.width).toBe(before!.width);
});

test("the details panel never shows the old process once the new one cannot be loaded", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__failDetailsKeysForTest = ["4002:18446744073709551615:0"];
  });
  await page.goto("/");
  const grid = page.getByRole("grid");
  const panel = page.getByRole("complementary", { name: "Process details" });
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await grid.getByRole("row").nth(2).click();
  await expect(panel.getByText("PID 4001", { exact: true })).toBeVisible();
  await page.evaluate(() => ((window as any).__detailsDelayMsForTest = 300));
  await page.keyboard.press("ArrowDown");
  await expect(grid.getByRole("row").nth(3)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(panel).toHaveCount(0);
  await expect(page.getByText("PID 4001", { exact: true })).toHaveCount(0);
});

test("single-click rows open details and panel buttons close them", async ({
  page,
}) => {
  await page.goto("/");
  const row = page.getByRole("grid").getByRole("row").nth(1);
  await expect(
    row.getByText("target/debug/fixture", { exact: true }),
  ).toBeVisible();
  await row.click();
  const panel = page.getByRole("complementary", { name: "Process details" });
  await expect(panel).toBeVisible();
  await expect(
    row.getByRole("button", { name: /^Close details/ }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(
    panel.getByRole("button", { name: /^Matching handles/ }),
  ).toBeInViewport();
  await expect(
    panel.getByRole("button", { name: /^Local ports/ }),
  ).toBeInViewport();
  await expect(
    panel.getByRole("heading", { name: "Process ancestry" }),
  ).toBeInViewport();
  await page.screenshot({ path: "test-results/details-navigation.png" });
  const file = panel.locator("section").filter({
    has: page.getByRole("heading", { name: "Selected file · full path" }),
  });
  await expect(
    file.getByText("/workspace/project/target/debug/fixture", { exact: true }),
  ).toHaveCount(1);
  await file.getByRole("button", { name: "Copy path", exact: true }).click();
  await row.getByRole("button", { name: /^Close details/ }).click();
  await expect(panel).not.toBeVisible();
  await row.click();
  await expect(panel).toBeVisible();
  const nextRow = page.getByRole("grid").getByRole("row").nth(2);
  await nextRow.click();
  await expect(
    panel.getByRole("heading", { name: "node", exact: true }),
  ).toBeVisible();
  await expect(
    row.getByRole("button", { name: /^Open details/ }),
  ).toHaveAttribute("aria-expanded", "false");
  await nextRow.getByRole("button", { name: /^Close details/ }).click();
  await expect(panel).not.toBeVisible();
  await page.keyboard.press("F5");
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(calls.some((call: any) => call.command === "refresh")).toBe(true);
  expect(
    calls.find((call: any) => call.command === "copy").args.reference,
  ).toBe("1:0:exe");
});

test("donation lightbox fits minimum windows and larger fonts", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("oflh-font-size", "24"));
  await page.setViewportSize({ width: 860, height: 560 });
  await page.goto("/");
  await page.getByRole("button", { name: "Donate", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Support OFLH" });
  await expect(dialog.locator(".support-option")).toHaveCount(3);
  const fits = await dialog.evaluate((element) => ({
    width: element.clientWidth,
    contents: element.scrollWidth,
    height: element.getBoundingClientRect().height,
  }));
  expect(fits.contents).toBeLessThanOrEqual(fits.width);
  expect(fits.height).toBeLessThanOrEqual(560);
  await dialog.getByRole("button", { name: "Continue to PayPal" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Donate", exact: true }),
  ).toBeFocused();
});

test("Donate explains all three support options and opens the selected destination", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Settings", exact: true }),
  ).toHaveCount(1);
  await expect(
    page
      .getByRole("banner")
      .getByRole("button", { name: "Settings", exact: true }),
  ).toHaveCount(0);
  const footer = page.getByRole("contentinfo");
  const profile = footer.getByRole("button", {
    name: "Karim Zouine",
    exact: true,
  });
  await expect(profile).toBeVisible();
  await expect(profile).toHaveAttribute("title", "Open Karim Zouine’s website");
  await profile.click();
  await footer.getByRole("button", { name: "Donate", exact: true }).click();
  let support = page.getByRole("dialog", { name: "Support OFLH" });
  await expect(support).toContainText("Good for");
  await expect(support).toContainText("Trade-off");
  await expect(support).toContainText("company support");
  await expect(support.locator(".support-option")).toHaveCount(3);
  expect((await support.boundingBox())!.width).toBeGreaterThan(850);
  await page.screenshot({ path: "test-results/donate-three-options.png" });
  await support.getByRole("button", { name: "Continue to PayPal" }).click();
  await footer.getByRole("button", { name: "Donate", exact: true }).click();
  support = page.getByRole("dialog", { name: "Support OFLH" });
  await support
    .getByRole("button", { name: "Continue with Buy Me a Coffee" })
    .click();
  await footer.getByRole("button", { name: "Donate", exact: true }).click();
  support = page.getByRole("dialog", { name: "Support OFLH" });
  await support
    .getByRole("button", { name: "Continue to GitHub Sponsors" })
    .click();
  await page.keyboard.press("Control+,");
  await expect(page.getByText(/There is no company behind it/)).toBeVisible();
  await page.getByRole("button", { name: "View project on GitHub" }).click();
  await page
    .getByRole("main")
    .getByRole("button", { name: "Karim Zouine", exact: true })
    .click();
  await expect(
    page.getByRole("navigation").getByRole("button", { name: "Donate" }),
  ).toHaveCount(0);
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(
    calls.filter((call: any) => call.command === "open_donation"),
  ).toHaveLength(1);
  expect(calls.some((call: any) => call.command === "open_paypal")).toBe(true);
  expect(calls.some((call: any) => call.command === "open_project")).toBe(true);
  expect(
    calls.filter((call: any) => call.command === "open_sponsors"),
  ).toHaveLength(1);
  expect(
    calls.filter((call: any) => call.command === "open_profile"),
  ).toHaveLength(2);
});

test("About links the installed release and shows a pipeline only for RC builds", async ({
  page,
}) => {
  await page.goto("/?version=0.4.0");
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "Installed version 0.4.0" }).click();
  await expect(
    page.getByRole("button", { name: "View RC pipeline" }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Search and inspection", { exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("Commit 0123456789ab")).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      (window as any).__testCalls.some(
        (call: any) => call.command === "open_installed_release",
      ),
    ),
  ).toBe(true);
  await page.goto("/?version=0.5.0-rc.1");
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "View RC pipeline" }).click();
  await expect(
    page.getByRole("button", { name: "View pull request" }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      (window as any).__testCalls.some(
        (call: any) => call.command === "open_build",
      ),
    ),
  ).toBe(true);
});

test("developer settings can preview the diagnostic lightbox", async ({
  page,
}) => {
  await page.goto("/");
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "Show sample error" }).click();
  const errorBanner = page.getByRole("alert");
  await expect(errorBanner).toContainText(
    "Sample file-manager operation failed",
  );
  await errorBanner.getByRole("button", { name: "Details" }).click();
  const details = page.getByRole("dialog", { name: "Operation details" });
  await expect(details.locator(".error-details-modal")).toContainText(
    "development preview",
  );
  await details.getByRole("button", { name: "Copy details" }).click();
  await expect(page.getByText("Error details copied")).toBeVisible();
});

test("termination preserves the captured owner port filter", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await page
    .getByRole("complementary", { name: "Process details" })
    .getByRole("button", { name: /^Local ports/ })
    .click();
  await expect(page.getByText(/^1 results?$/)).toBeVisible();
  await page.evaluate(() => {
    (window as any).__terminateSuccessfully = true;
  });
  await page.getByRole("button", { name: "Terminate…", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Close (?!dialog)/ })
    .click();
  await expect(page.getByText("Process exited", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Clear process filter" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "No matching local ports" }),
  ).toBeVisible();
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(
    calls
      .filter((call: any) => call.command === "page" && call.args.query.ports)
      .at(-1).args.query.process_key,
  ).toBe("4000:18446744073709551615:0");
});

for (const mode of ["install", "download"] as const) {
  test(`startup update badge and menu share state with Settings (${mode})`, async ({
    page,
  }) => {
    await page.addInitScript((mode) => {
      (window as any).__updateMode = mode;
      (window as any).__updateMetadata = {
        rid: 1,
        currentVersion: "0.4.0",
        version: "9.9.9",
        rawJson: {},
      };
    }, mode);
    await page.goto("/");
    const gear = page.getByRole("button", { name: "Settings", exact: true });
    await expect(gear.locator(".update-badge")).toHaveText("1");
    await gear.click();
    const menu = page.getByRole("menu", { name: "Settings" });
    const action = "New update available";
    await expect(menu.getByRole("menuitem", { name: action })).toBeVisible();
    await page.screenshot({ path: `test-results/update-menu-${mode}.png` });
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(gear).toBeFocused();
    await gear.click();
    await menu.getByRole("menuitem", { name: "Settings", exact: true }).click();
    await expect(page.getByText("Update available: v9.9.9")).toBeVisible();
    await page.keyboard.press("Control+1");
    await gear.click();
    await menu.getByRole("menuitem", { name: action }).click();
    const dialog = page.getByRole("dialog", { name: "New update available" });
    await expect(dialog).toBeVisible();
    const versionColor = await dialog
      .locator(".update-dialog-version strong")
      .evaluate((element) => ({
        heading: getComputedStyle(element).color,
        body: getComputedStyle(element.closest("dialog")!).color,
      }));
    expect(versionColor.heading).toBe(versionColor.body);
    const before = await page.evaluate(() => (window as any).__testCalls);
    expect(
      before.some(
        (call: any) =>
          call.command === "open_download" ||
          call.command === "plugin:updater|download_and_install",
      ),
    ).toBe(false);
    if (mode === "download")
      await expect(
        dialog.getByText(
          /Automatic updates are not available for this Linux package/,
        ),
      ).toBeVisible();
    await page.screenshot({ path: `test-results/update-dialog-${mode}.png` });
    await dialog
      .getByRole("button", {
        name:
          mode === "download" ? "Go to download page" : "Install and restart",
      })
      .click();
    await expect(dialog).toHaveCount(0);
    const calls = await page.evaluate(() => (window as any).__testCalls);
    expect(
      calls.filter((call: any) => call.command === "plugin:updater|check"),
    ).toHaveLength(1);
    if (mode === "download") {
      expect(
        calls.find((call: any) => call.command === "plugin:updater|check").args
          .target,
      ).toBe("windows-x86_64");
      expect(calls.some((call: any) => call.command === "open_download")).toBe(
        true,
      );
      expect(
        calls.some((call: any) => call.command === "plugin:resources|close"),
      ).toBe(true);
      expect(
        calls.some(
          (call: any) => call.command === "plugin:updater|download_and_install",
        ),
      ).toBe(false);
      expect(
        calls.some((call: any) => call.command === "plugin:process|restart"),
      ).toBe(false);
      await expect(gear.locator(".update-badge")).toBeVisible();
    } else {
      await expect(gear.locator(".update-badge")).toHaveCount(0);
      expect(
        calls.some(
          (call: any) => call.command === "plugin:updater|download_and_install",
        ),
      ).toBe(true);
    }
  });
}

test("Open window maximized is off by default, persists, and maximizes on the next launch", async ({
  page,
}) => {
  const maximizeCalls = async () =>
    (await page.evaluate(() => (window as any).__testCalls)).filter(
      (call: any) => call.command === "plugin:window|maximize",
    );
  await page.goto("/");
  await page.keyboard.press("Control+,");
  const toggle = page.getByRole("checkbox", { name: "Open window maximized" });
  await expect(toggle).not.toBeChecked();
  expect(await maximizeCalls()).toHaveLength(0);
  await page.screenshot({
    path: "test-results/open-maximized-setting.png",
    clip: (await toggle.locator("xpath=ancestor::section[1]").boundingBox())!,
  });
  await toggle.check();
  expect(
    await page.evaluate(() => localStorage.getItem("oflh-open-maximized")),
  ).toBe("1");
  // The change applies from the next launch, not to the running window.
  expect(await maximizeCalls()).toHaveLength(0);
  await page.reload();
  await expect.poll(async () => (await maximizeCalls()).length).toBe(1);
  expect((await maximizeCalls())[0].args).toMatchObject({ label: "main" });
  await page.keyboard.press("Control+,");
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await page.reload();
  await expect(
    page.getByRole("checkbox", { name: "Open window maximized" }),
  ).toHaveCount(0);
  expect(await maximizeCalls()).toHaveLength(0);
});

test("Settings reports when no update is available and links to the releases page", async ({
  page,
}) => {
  await page.goto("/");
  await page.keyboard.press("Control+,");
  await expect(page.getByText("You’re up to date.")).toBeVisible();
  await page.getByRole("button", { name: "View release notes" }).click();
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(calls.some((call: any) => call.command === "open_release_notes")).toBe(
    true,
  );
});

test("Settings offers to install an announced update and relaunches after install", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__updateMetadata = {
      rid: 1,
      currentVersion: "0.1.0",
      version: "9.9.9",
      date: "2026-01-01",
      body: "Fixture release notes",
      rawJson: {},
    };
  });
  await page.goto("/");
  await page.keyboard.press("Control+,");
  await expect(page.getByText("Update available: v9.9.9")).toBeVisible();
  await page.getByRole("button", { name: "Install and restart" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Install and restart" })
    .click();
  await expect(
    page.getByText("Update installed. Restart OFLH to finish."),
  ).toBeVisible();
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(
    calls.some(
      (call: any) => call.command === "plugin:updater|download_and_install",
    ),
  ).toBe(true);
  expect(
    calls.some((call: any) => call.command === "plugin:process|restart"),
  ).toBe(true);
});

test("failed update installation never restarts and can be retried", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__updateMetadata = {
      rid: 1,
      currentVersion: "1.0.0-rc.1",
      version: "9.9.9-rc.1",
      body: "Synthetic RC",
      rawJson: {},
    };
    (window as any).__updateInstallFails = true;
  });
  await page.goto("/");
  await page.keyboard.press("Control+,");
  await expect(page.getByText("Update available: v9.9.9-rc.1")).toBeVisible();
  await page.getByRole("button", { name: "Install and restart" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Install and restart" })
    .click();
  await expect(
    page
      .getByRole("dialog")
      .getByText("Could not complete the update. Try again."),
  ).toBeVisible();
  let calls = await page.evaluate(() => (window as any).__testCalls);
  expect(
    calls.some((call: any) => call.command === "plugin:process|restart"),
  ).toBe(false);
  await page.evaluate(() => {
    (window as any).__updateInstallFails = false;
  });
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Install and restart" })
    .click();
  await expect(
    page.getByText("Update installed. Restart OFLH to finish."),
  ).toBeVisible();
  calls = await page.evaluate(() => (window as any).__testCalls);
  expect(
    calls.filter((call: any) => call.command === "plugin:process|restart"),
  ).toHaveLength(1);
});

test("update check failure offers release notes and recovers on retry", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__updateCheckFails = true;
  });
  await page.goto("/");
  await page.keyboard.press("Control+,");
  await expect(page.getByText("Could not check for updates")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Install and restart" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "View release notes" }).click();
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(calls.some((call: any) => call.command === "open_release_notes")).toBe(
    true,
  );
  await page.evaluate(() => {
    (window as any).__updateCheckFails = false;
  });
  await page
    .getByRole("button", { name: "Check for updates", exact: true })
    .click();
  await expect(
    page.locator(".updates").getByText("You’re up to date."),
  ).toBeVisible();
  await expect(page.locator(".update-toast")).toHaveText(/You’re up to date/);
});

test("column filters submit typed predicates and F5 does not outline the entire grid", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Column filters", exact: true })
    .click();
  const filters = page.getByRole("form", { name: "Column filters" });
  await filters.getByLabel("Process name", { exact: true }).fill("node");
  await filters.getByLabel("CPU minimum (%)", { exact: true }).fill("0");
  await filters.getByLabel("Memory minimum (MiB)", { exact: true }).fill("32");
  await filters.getByLabel("Evidence", { exact: true }).selectOption("none");
  await filters.getByRole("button", { name: "Apply filters" }).click();
  await expect(page.getByText("300 results", { exact: true })).toBeVisible();
  const appliedFilters = page.getByRole("status", {
    name: "Applied column filters",
  });
  await expect(appliedFilters).toContainText("Process: node");
  await expect(filters.getByRole("button", { name: "Close" })).toBeDisabled();
  await expect(
    page.getByRole("button", { name: /Column filters/ }),
  ).toBeDisabled();
  await page.screenshot({ path: "test-results/column-filters.png" });
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(
    calls.filter((call: any) => call.command === "page").at(-1).args.query
      .columns,
  ).toMatchObject({
    name: "node",
    cpu_min: 0,
    memory_min: 32,
    evidence: "none",
  });
  await filters.getByLabel("Process name", { exact: true }).fill("no-match");
  await filters.getByRole("button", { name: "Apply filters" }).click();
  await expect(
    page.getByRole("heading", { name: "No matching processes" }),
  ).toBeVisible();
  await expect(appliedFilters).toContainText("Process: no-match");
  await appliedFilters.getByRole("button", { name: "Clear filters" }).click();
  await expect(appliedFilters).toHaveCount(0);
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await filters.getByRole("button", { name: "Close", exact: true }).click();
  const grid = page.getByRole("grid");
  await grid.focus();
  await page.keyboard.press("F5");
  await expect(grid).toHaveCSS("outline-style", "none");
  await page.keyboard.press("ArrowDown");
  await expect(grid.locator('[data-cursor="true"]')).toHaveCSS(
    "outline-style",
    "solid",
  );
});

for (const [saved, resolved, background] of [
  ["rider", "rider", "rgb(23, 25, 30)"],
  ["purple", "purple", "rgb(32, 32, 43)"],
  ["light", "light", "rgb(250, 251, 252)"],
  ["dark", "vscode", "rgb(30, 30, 30)"],
  ["invalid", "vscode", "rgb(30, 30, 30)"],
  ["system", "vscode", "rgb(30, 30, 30)"],
]) {
  test(`saved ${saved} theme paints before React loads`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.addInitScript(
      (theme) => localStorage.setItem("oflh-theme", theme),
      saved,
    );
    // Block the app bundle; theme-init.js is a separate public script.
    await page.route(/\/assets\/index-[^/]+\.js$/, (route) => route.abort());
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-theme", resolved);
    await expect(page.locator("html")).toHaveCSS(
      "background-color",
      background,
    );
    await expect(page.locator("#root")).toBeEmpty();
  });
}

test("column dividers remain visible without hover and resize with keyboard", async ({
  page,
}) => {
  await page.goto("/");
  const divider = page.getByRole("separator", {
    name: "Resize Process column",
    exact: true,
  });
  await expect(divider).toHaveCSS("width", "12px");
  expect(
    await divider.evaluate(
      (element) => getComputedStyle(element, "::after").backgroundColor,
    ),
  ).not.toBe("rgba(0, 0, 0, 0)");
  const before = await divider.boundingBox();
  await divider.focus();
  await page.keyboard.press("ArrowRight");
  const after = await divider.boundingBox();
  expect(after!.x).toBeGreaterThan(before!.x);
  const widthBeforeDrag = Number(await divider.getAttribute("aria-valuenow"));
  const dragBounds = await divider.boundingBox();
  await page.mouse.move(
    dragBounds!.x + dragBounds!.width / 2,
    dragBounds!.y + dragBounds!.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    dragBounds!.x + dragBounds!.width / 2 + 36,
    dragBounds!.y + dragBounds!.height / 2,
  );
  await page.mouse.up();
  await expect
    .poll(async () => Number(await divider.getAttribute("aria-valuenow")))
    .toBeGreaterThan(widthBeforeDrag);
});

test("double-click auto-fit includes offscreen matches and preserves virtualization and sorting", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__wideCellsForTest = true;
  });
  await page.goto("/");
  const grid = page.getByRole("grid");
  await expect(grid.getByText("4000", { exact: true })).toBeVisible();
  const process = page.getByRole("separator", {
    name: "Resize Process column",
    exact: true,
  });
  const path = page.getByRole("separator", {
    name: "Resize Path column",
    exact: true,
  });
  await process.dblclick();
  await expect
    .poll(async () => Number(await process.getAttribute("aria-valuenow")))
    .toBeGreaterThan(350);
  await path.scrollIntoViewIfNeeded();
  await path.dblclick();
  await expect
    .poll(async () => Number(await path.getAttribute("aria-valuenow")))
    .toBeGreaterThan(1000);
  expect(await grid.getByRole("row").count()).toBeLessThan(60);
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(
    calls.some(
      (call: any) => call.command === "page" && call.args.query.offset === 1400,
    ),
  ).toBe(true);
  expect(
    calls
      .filter((call: any) => call.command === "page")
      .every((call: any) => call.args.query.limit <= 200),
  ).toBe(true);
  expect(
    calls
      .filter((call: any) => call.command === "page")
      .every((call: any) => call.args.query.sort === "relevance"),
  ).toBe(true);
  await page
    .getByRole("textbox", { name: "Search loaded results" })
    .fill("node");
  // The search is debounced; wait for the filtered page before fitting.
  await expect(page.getByText("300 results", { exact: true })).toBeVisible();
  await expect(grid.getByText("4001", { exact: true })).toBeVisible();
  await process.scrollIntoViewIfNeeded();
  await process.focus();
  await process.dblclick();
  await expect
    .poll(async () => Number(await process.getAttribute("aria-valuenow")))
    .toBeLessThan(200);
  await expect(process).toBeFocused();
});

test("auto-fit works for every file and port column and scales with the font", async ({
  page,
}) => {
  await page.goto("/");
  const grid = page.getByRole("grid");
  await expect(grid.getByText("4000", { exact: true })).toBeVisible();
  for (const divider of await grid.getByRole("separator").all()) {
    await divider.scrollIntoViewIfNeeded();
    await divider.focus();
    await divider.dblclick();
    await expect(divider).toHaveAttribute("aria-busy", "false");
    expect(
      Number(await divider.getAttribute("aria-valuenow")),
    ).toBeGreaterThanOrEqual(70);
  }
  const name = page.getByRole("separator", {
    name: "Resize Process column",
    exact: true,
  });
  const small = Number(await name.getAttribute("aria-valuenow"));
  await page.keyboard.press("Control+,");
  await page
    .getByRole("combobox", { name: "Size", exact: true })
    .selectOption("24");
  await page.keyboard.press("Control+1");
  await expect(grid.getByText("4000", { exact: true })).toBeVisible();
  await name.focus();
  await name.dblclick();
  await expect
    .poll(async () => Number(await name.getAttribute("aria-valuenow")))
    .toBeGreaterThan(small);
  await page.keyboard.press("Control+3");
  await expect(grid.getByText("8080", { exact: true })).toBeVisible();
  for (const divider of await grid.getByRole("separator").all()) {
    await divider.scrollIntoViewIfNeeded();
    await divider.focus();
    await divider.dblclick();
    await expect(divider).toHaveAttribute("aria-busy", "false");
    expect(
      Number(await divider.getAttribute("aria-valuenow")),
    ).toBeGreaterThanOrEqual(70);
  }
  await page.screenshot({ path: "test-results/columns-autofit.png" });
});

test("changing filters cancels an in-flight column auto-fit", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__wideCellsForTest = true;
  });
  await page.goto("/");
  await expect(
    page.getByRole("grid").getByText("4000", { exact: true }),
  ).toBeVisible();
  await page.evaluate(() => {
    (window as any).__holdFitForTest = true;
  });
  const divider = page.getByRole("separator", {
    name: "Resize Process column",
    exact: true,
  });
  await divider.focus();
  await divider.dblclick();
  await expect(divider).toHaveAttribute("aria-busy", "true");
  await expect
    .poll(() => page.evaluate(() => !!(window as any).__releaseFitForTest))
    .toBe(true);
  await page
    .getByRole("textbox", { name: "Search loaded results" })
    .fill("node");
  // The search is debounced; wait for the filtered page.
  await expect(page.getByText("300 results", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("grid").getByText("4001", { exact: true }),
  ).toBeVisible();
  await page.evaluate(() => {
    (window as any).__holdFitForTest = false;
    (window as any).__releaseFitForTest();
  });
  await expect(divider).toHaveAttribute("aria-busy", "false");
  await expect(divider).toHaveAttribute("aria-valuenow", "220");
});

test("documentation screenshots use only synthetic inspection data", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/");
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "VS Code Dark", exact: true }).click();
  await page.getByRole("button", { name: /^Processes/ }).click();
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await expect(
    page.getByRole("complementary", { name: "Process details" }),
  ).toBeVisible();
  await page.mouse.move(0, 0);
  await page.screenshot({ path: documentationScreenshotPath("desktop.png") });

  await page.goto("/?empty-target");
  await expect(
    page.getByRole("heading", { name: "Drag a file or folder here" }),
  ).toBeVisible();
  await page.evaluate(() =>
    (window as any).__emitTestEvent("drag-active", true),
  );
  await expect(
    page.getByRole("heading", { name: "Drop file or folder to inspect" }),
  ).toBeVisible();
  await page.evaluate(() =>
    (window as any).__emitTestEvent("drag-active", false),
  );
  await page.evaluate(() =>
    (window as any).__emitTestEvent("target-drop-requested", 1),
  );
  await page.evaluate(() =>
    (window as any).__emitTestEvent("scan-status", {
      generation: 2,
      revision: 1,
      scanning: false,
      target: "/workspace/project",
      processes: 1500,
      ports: 2,
      usages: 18000,
      warnings: [],
      error: null,
      version:
        new URL(location.href).searchParams.get("version") ?? "development",
      commit: "0123456789abcdef0123456789abcdef01234567",
      build_url:
        "https://github.com/karimz1/open-file-lock-handle/actions/runs/1234567890",
      pull_request_url:
        "https://github.com/karimz1/open-file-lock-handle/pull/42",
    }),
  );
  await expect(
    page.getByRole("textbox", { name: "Target file or folder path" }),
  ).toHaveValue("/workspace/project");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await expect(
    page.getByRole("complementary", { name: "Process details" }),
  ).toBeVisible();
  await page.mouse.move(0, 0);
  await page.screenshot({
    path: documentationScreenshotPath("desktop-folder.png"),
  });

  await page.goto("/");
  await page
    .getByRole("textbox", { name: "Search loaded results" })
    .fill("node");
  await expect(page.getByText("300 results", { exact: true })).toBeVisible();
  await page.screenshot({
    path: documentationScreenshotPath("desktop-search.png"),
  });

  await page.goto("/");
  await page
    .getByRole("button", { name: "Column filters", exact: true })
    .click();
  const filters = page.getByRole("form", { name: "Column filters" });
  await filters.getByLabel("Process name", { exact: true }).fill("node");
  await filters.getByRole("button", { name: "Apply filters" }).click();
  await expect(page.getByText("300 results", { exact: true })).toBeVisible();
  await page.screenshot({
    path: documentationScreenshotPath("desktop-filters.png"),
  });

  await page.goto("/");
  await page.getByRole("button", { name: /^Ports/ }).click();
  const ports = page.getByRole("grid", {
    name: "Local TCP listeners and UDP bindings",
  });
  await expect(ports.getByText("8080", { exact: true })).toBeVisible();
  await expect(ports.getByText("BOUND", { exact: true })).toBeVisible();
  await page.screenshot({
    path: documentationScreenshotPath("desktop-ports.png"),
  });
});

test("target bar picks files or folders, accepts typed paths and explains drag and drop", async ({
  page,
}) => {
  await page.goto("/");
  const pickers = page.getByRole("group", { name: "Choose a scan target" });
  const chooseFile = pickers.getByRole("button", { name: "Choose file" });
  const chooseFolder = pickers.getByRole("button", { name: "Choose folder" });
  const modifier = await commandModifier(page);
  await expect(chooseFile).toHaveAttribute(
    "title",
    `Choose a file to scan (${modifier}+O)`,
  );
  await expect(chooseFolder).toHaveAttribute(
    "title",
    `Choose a folder to scan (${modifier}+Shift+O)`,
  );
  const field = page.getByRole("textbox", {
    name: "Target file or folder path",
  });
  await expect(field).toHaveValue("/workspace/project");
  await expect(field).toHaveAccessibleDescription(
    "Drag a file or folder anywhere in this window, or type a path and press Enter.",
  );
  const chooseCalls = async () =>
    (await page.evaluate(() => (window as any).__testCalls))
      .filter((call: any) => call.command === "choose")
      .map((call: any) => call.args.folder);

  // The picker buttons must not submit the path form.
  await chooseFile.click();
  await expect.poll(chooseCalls).toEqual([false]);
  await chooseFolder.click();
  await expect.poll(chooseCalls).toEqual([false, true]);
  const heading = page.locator(".workspace-heading");
  await expect(heading.getByRole("button")).toHaveCount(0);

  // A typed path stays editable and Enter inspects it. Quotes added by
  // "Copy as path" are removed before the path reaches Rust.
  await field.fill('  "/workspace/project/report.txt"  ');
  await field.press("Enter");
  await expect(field).toHaveValue("/workspace/project/report.txt");
  const inspected = await page.evaluate(() =>
    (window as any).__testCalls
      .filter((call: any) => call.command === "inspect")
      .map((call: any) => call.args.path),
  );
  expect(inspected).toEqual(["/workspace/project/report.txt"]);
  await expect(page.getByRole("main")).toHaveAttribute("aria-busy", "false");
  await field.fill("   ");
  await expect(
    page.getByRole("button", { name: "Inspect", exact: true }),
  ).toBeDisabled();

  await page.evaluate(() =>
    (window as any).__emitTestEvent("drag-active", true),
  );
  await expect(
    page.getByRole("heading", { name: "Drop file or folder to inspect" }),
  ).toBeVisible();
  await expect(
    page.getByText("Release to open the dropped target."),
  ).toBeVisible();
  await page.evaluate(() =>
    (window as any).__emitTestEvent("drag-active", false),
  );
  await expect(
    page.getByRole("heading", { name: "Drop file or folder to inspect" }),
  ).not.toBeVisible();

  // Guidance never takes a separate row and remains available in short windows.
  const hint =
    "Drag a file or folder anywhere in this window, or type a path and press Enter.";
  const help = page.locator('summary[aria-label="Target selection help"]');
  const note = page.locator('.target-help [role="note"]');
  await expect(note).not.toBeVisible();
  await expect(help).toHaveAttribute("title", hint);
  await page.setViewportSize({ width: 860, height: 560 });
  await expect(field).toHaveAccessibleDescription(hint);
  await help.click();
  await expect(note).toHaveText(hint);
  await expect(note).toBeVisible();
  await field.click();
  await expect(note).not.toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(note).not.toBeVisible();
});

test("empty workspace has one file and folder picker and keeps path entry and shortcuts", async ({
  page,
}) => {
  await page.goto("/?empty-target");
  const main = page.getByRole("main");
  await expect(
    main.getByRole("button", { name: "Choose file", exact: true }),
  ).toHaveCount(1);
  await expect(
    main.getByRole("button", { name: "Choose folder", exact: true }),
  ).toHaveCount(1);
  await expect(page.locator(".workspace-heading button")).toHaveCount(0);
  await expect(page.locator(".target-pickers")).toHaveCount(0);
  await expect(page.locator('.target-help [role="note"]')).not.toBeVisible();
  await main.getByRole("button", { name: "Choose file", exact: true }).click();
  await main
    .getByRole("button", { name: "Choose folder", exact: true })
    .click();
  await page.keyboard.press("Control+o");
  await page.keyboard.press("Control+Shift+o");
  await expect
    .poll(async () =>
      page.evaluate(() =>
        (window as any).__testCalls
          .filter((call: any) => call.command === "choose")
          .map((call: any) => call.args.folder),
      ),
    )
    .toEqual([false, true, false, true]);
  await page.screenshot({ path: "test-results/desktop-empty-clean.png" });

  const field = page.getByRole("textbox", {
    name: "Target file or folder path",
  });
  await field.fill("/workspace/report.txt");
  await field.press("Enter");
  await expect(field).toHaveValue("/workspace/report.txt");
  await expect(page.locator(".welcome")).toHaveCount(0);
  await expect(
    page.getByRole("group", { name: "Choose a scan target" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Close inspection", exact: true })
    .click();
  await expect(
    main.getByRole("button", { name: "Choose file", exact: true }),
  ).toHaveCount(1);
  await expect(page.locator(".target-pickers")).toHaveCount(0);
});

for (const locale of ["en", "de", "zh"] as const) {
  test(`target help fits short windows and preserves selection on Escape in ${locale}`, async ({
    page,
  }) => {
    await page.addInitScript((locale) => {
      localStorage.setItem("oflh-language", locale);
      localStorage.setItem("oflh-font-size", "24");
    }, locale);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await page.getByRole("grid").getByRole("row").nth(1).click();
    await page.setViewportSize({ width: 860, height: 560 });
    const selection = page.locator(".selection-toolbar");
    await expect(selection).toBeVisible();
    const selectedText = await selection.innerText();
    const help = page.locator(".target-help summary");
    const note = page.locator('.target-help [role="note"]');
    const grid = page.locator("#results-grid");
    const before = await stableBoundingBox(grid);
    await help.focus();
    await page.keyboard.press("Enter");
    await expect(note).toBeVisible();
    expect(await grid.boundingBox()).toEqual(before);
    const bounds = await note.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(860);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(560);
    await page.keyboard.press("Escape");
    await expect(note).not.toBeVisible();
    await expect(help).toBeFocused();
    await expect(selection).toHaveText(selectedText, { useInnerText: true });
    await page.keyboard.press("Enter");
    await expect(note).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(note).not.toBeVisible();
  });
}

test("German target bar explains how to change the scan target", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "language", {
      configurable: true,
      value: "de-DE",
    });
  });
  await page.goto("/");
  const pickers = page.getByRole("group", { name: "Scan-Ziel auswählen" });
  await expect(
    pickers.getByRole("button", { name: "Datei auswählen" }),
  ).toBeVisible();
  await expect(
    pickers.getByRole("button", { name: "Ordner auswählen" }),
  ).toBeVisible();
  const hint =
    "Datei oder Ordner ins Fenster ziehen, oder einen Pfad eingeben und Enter drücken.";
  await expect(page.locator('.target-help [role="note"]')).not.toBeVisible();
  await expect(
    page.getByRole("textbox", {
      name: "Pfad zur Zieldatei oder zum Zielordner",
    }),
  ).toHaveAccessibleDescription(hint);
  await page
    .getByRole("textbox", { name: "Pfad zur Zieldatei oder zum Zielordner" })
    .fill("");
  await expect(
    page.getByPlaceholder("Datei- oder Ordnerpfad eingeben oder einfügen …"),
  ).toBeVisible();
  await page.screenshot({
    path: "test-results/desktop-target-bar-de.png",
    clip: { x: 0, y: 0, width: 1280, height: 260 },
  });
  await page.goto("/?empty-target");
  await page.evaluate(() => {
    localStorage.setItem("oflh-theme", "vscode");
  });
  await page.reload();
  await expect(
    page.getByRole("heading", {
      name: "Datei oder Ordner hierher ziehen",
      exact: true,
    }),
  ).toBeVisible();
  await page.screenshot({ path: "test-results/desktop-empty-clean-de.png" });
});

test("gear stays last in the sidebar and support actions fit the minimum window footer", async ({
  page,
}) => {
  await page.setViewportSize({ width: 860, height: 560 });
  await page.goto("/");
  const footer = page.getByRole("contentinfo");
  const footerBounds = await footer.evaluate((element: HTMLElement) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
  }));
  expect(footerBounds.scrollWidth).toBeLessThanOrEqual(
    footerBounds.clientWidth,
  );
  await page.locator(".column-picker > summary").click();
  const columnMenu = page.getByRole("group", { name: "Visible columns" });
  const menuBounds = await columnMenu.boundingBox();
  expect(menuBounds!.x + menuBounds!.width).toBeLessThanOrEqual(860);
  await page.locator(".column-picker > summary").click();
  for (const name of ["Settings"]) {
    const button = page
      .getByRole("navigation")
      .getByRole("button", { name, exact: true });
    await expect(button).toBeVisible();
    await expect(
      page.getByRole("navigation").getByRole("button", { name, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("banner").getByRole("button", { name, exact: true }),
    ).toHaveCount(0);
    const box = await button.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(860);
  }
  const sidebar = page.getByRole("navigation");
  await expect(sidebar.locator(".sidebar-bottom > :last-child")).toHaveClass(
    "settings-menu",
  );
  const gear = sidebar.getByRole("button", { name: "Settings", exact: true });
  const star = footer.getByRole("button", {
    name: "Star on GitHub",
    exact: true,
  });
  await expect(star).toBeVisible();
  await expect(
    sidebar.getByRole("button", { name: "Star on GitHub", exact: true }),
  ).toHaveCount(0);
  const gearBounds = await gear.boundingBox();
  const starBounds = await star.boundingBox();
  const footerBox = await footer.boundingBox();
  expect(gearBounds!.y + gearBounds!.height).toBeLessThanOrEqual(footerBox!.y);
  expect(starBounds!.y).toBeGreaterThanOrEqual(footerBox!.y);
  expect(starBounds!.x).toBeGreaterThan(860 / 2);
  expect(starBounds!.x + starBounds!.width).toBeLessThanOrEqual(860);
  await expect(sidebar.getByText("Development", { exact: true })).toHaveCount(
    0,
  );
  await gear.click();
  const menu = page.getByRole("menu", { name: "Settings", exact: true });
  const popupBounds = await menu.boundingBox();
  expect(popupBounds!.y).toBeGreaterThanOrEqual(0);
  expect(popupBounds!.y + popupBounds!.height).toBeLessThanOrEqual(
    gearBounds!.y + gearBounds!.height,
  );
  const headerBounds = await page.getByRole("banner").boundingBox();
  expect(headerBounds!.y).toBe(0);
  await page.screenshot({ path: "test-results/sidebar-bottom-gear.png" });
  await page.keyboard.press("Escape");
  await sidebar
    .getByRole("button", { name: "Collapse sidebar", exact: true })
    .click();
  await expect(sidebar.locator(".sidebar-bottom > :last-child")).toHaveClass(
    "settings-menu",
  );
  await expect(gear).toBeVisible();
  await gear.click();
  await expect(menu).toBeVisible();
  await page.screenshot({
    path: "test-results/sidebar-bottom-gear-collapsed.png",
  });
  await menu.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await expect(
    page.getByRole("button", {
      name: "Installed version development",
      exact: true,
    }),
  ).toBeAttached();
  await expect(
    page.getByRole("navigation").getByRole("button", { name: "Donate" }),
  ).toHaveCount(0);
  await expect(
    footer.getByRole("button", { name: "Donate", exact: true }),
  ).toBeVisible();
});

test("system language selects German and unsupported languages fall back to English", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "language", {
      configurable: true,
      value: "de-DE",
    });
  });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await expect(
    page.getByRole("button", { name: "Einstellungen", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("grid", { name: "Prozesse, die dieses Ziel verwenden" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Spaltenfilter" }).click();
  const germanFilters = page.getByRole("form", { name: "Spaltenfilter" });
  await expect(germanFilters.getByLabel("Prozessname")).toBeVisible();

  await page.addInitScript(() => {
    Object.defineProperty(navigator, "language", {
      configurable: true,
      value: "pt-PT",
    });
  });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(
    page.getByRole("button", { name: "Settings", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("grid", { name: "Processes using this target" }),
  ).toBeVisible();
});

test("language setting switches languages and persists the preference", async ({
  page,
}) => {
  await page.goto("/");
  await page.keyboard.press("Control+,");
  await page.getByLabel("Language", { exact: true }).selectOption("de");

  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await expect(
    page.getByRole("button", { name: "Einstellungen", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Control+,");
  const language = page.getByLabel("Sprache", { exact: true });
  await expect(language).toHaveValue("de");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await page.keyboard.press("Control+,");
  await page.getByLabel("Sprache", { exact: true }).selectOption("system");

  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(
    page.getByRole("button", { name: "Settings", exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("oflh-language"))).toBe(
    "system",
  );
});

test("Chinese system language translates the workspace and process confirmation", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "language", {
      configurable: true,
      value: "zh-CN",
    });
  });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("lang", "zh");
  await expect(
    page.getByRole("grid", { name: "使用此目标的进程" }),
  ).toBeVisible();
  await expect(page.locator(".evidence-note")).toContainText(
    "文件被使用不代表被锁定",
  );
  await expect(page.locator(".evidence-note summary")).toContainText(
    "检测范围说明",
  );
  await page.getByRole("button", { name: "列筛选", exact: true }).click();
  const filters = page.getByRole("form", { name: "列筛选" });
  await expect(filters.getByLabel("进程名称")).toBeVisible();
  await page.screenshot({ path: "test-results/chinese-filters.png" });
  await filters.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("row").filter({ hasText: "Blender" }).first().click();
  await page.getByRole("button", { name: "终止…", exact: true }).click();
  const confirmation = page.getByRole("dialog");
  await expect(confirmation).toContainText("未保存的工作可能丢失");
  await expect(
    confirmation.getByRole("button", { name: "取消", exact: true }),
  ).toBeFocused();
  await page.screenshot({ path: "test-results/chinese-confirmation.png" });
});

test("Chinese language preference survives reload and can return to system default", async ({
  page,
}) => {
  await page.goto("/");
  await page.keyboard.press("Control+,");
  await page.getByLabel("Language", { exact: true }).selectOption("zh");
  await expect(page.locator("html")).toHaveAttribute("lang", "zh");
  expect(await page.evaluate(() => localStorage.getItem("oflh-language"))).toBe(
    "zh",
  );
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "zh");
  await page.keyboard.press("Control+,");
  await expect(page.getByLabel("语言", { exact: true })).toHaveValue("zh");
  await expect(
    page.getByRole("option", { name: "简体中文", exact: true }),
  ).toHaveCount(1);
  await expect(
    page.getByRole("heading", { name: "更新", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("已是最新版本。", { exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/chinese-settings.png" });
  await page.getByLabel("语言", { exact: true }).selectOption("system");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  expect(await page.evaluate(() => localStorage.getItem("oflh-language"))).toBe(
    "system",
  );
});

test("normal termination recovery confirms captured targets instead of refreshing again", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByText("1500 results")).toBeVisible();
  await page.evaluate(() => {
    (window as any).__terminationResults = [
      { pid: 4000, outcome: "still_running", error: null },
    ];
  });
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await page
    .getByRole("textbox", { name: "Search loaded results" })
    .fill("node");
  await page.getByRole("button", { name: "Terminate…", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /^Close (?!dialog)/ }).click();
  await expect(
    dialog.getByText(/Some processes could not be stopped normally/),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Check again" }),
  ).toBeVisible();
  await page.screenshot({ path: "test-results/force-recovery-results.png" });
  await dialog
    .getByRole("button", { name: "Force terminate…", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeFocused();
  await expect(dialog.getByText("PID 4000")).toBeVisible();
  await expect(dialog.getByText(/without letting it save/)).toBeVisible();
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(
    calls
      .filter((call: any) => call.command === "prepare")
      .map((call: any) => call.args),
  ).toEqual([
    {
      revision: 1,
      keys: ["4000:18446744073709551615:0"],
      force: false,
      wholeApp: true,
    },
    {
      revision: 1,
      keys: ["4000:18446744073709551615:0"],
      force: true,
      wholeApp: true,
    },
  ]);
  expect(
    calls.filter((call: any) => call.command === "terminate"),
  ).toHaveLength(1);
});

test("normal ancestor failure offers force recovery for the captured ancestor", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByText("1500 results")).toBeVisible();
  await page.evaluate(() => {
    (window as any).__terminationResults = [
      {
        pid: 3000,
        outcome: "failed",
        error: {
          kind: "permission_denied",
          message: "fixture permission failure",
          os_code: 13,
        },
      },
    ];
  });
  await page.getByRole("grid").getByRole("row").nth(1).dblclick();
  await page.getByRole("button", { name: "fixture-shell 3000" }).click();
  await page
    .getByRole("button", { name: "Terminate parent…", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /^Close (?!dialog)/ }).click();
  await expect(dialog.getByText("fixture permission failure")).toBeVisible();
  await dialog
    .getByRole("button", { name: "Force terminate…", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeFocused();
  await expect(dialog.getByText("PID 3000")).toBeVisible();
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(
    calls.filter((call: any) => call.command === "prepare_ancestor").at(-1)
      .args,
  ).toEqual({
    owner: "4000:18446744073709551615:0",
    key: "3000:900:0",
    force: true,
  });
});

for (const force of [false, true]) {
  test(`permission recovery preserves ${force ? "force" : "normal"} mode and defaults to cancel`, async ({
    page,
  }) => {
    await page.addInitScript((force) => {
      (window as any).__adminForce = force;
      (window as any).__terminationResults = [
        {
          pid: 4000,
          outcome: "failed",
          admin_recovery: true,
          error: {
            kind: "permission_denied",
            message: "Synthetic permission denied",
            os_code: 13,
          },
        },
      ];
    }, force);
    await page.goto("/");
    await page.getByRole("grid").getByRole("row").nth(1).click();
    await page
      .getByRole("button", {
        name: force ? "Force terminate…" : "Terminate…",
        exact: true,
      })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", {
        name: force ? /^Force quit / : /^Close (?!dialog)/,
      })
      .click();
    await page
      .getByRole("button", { name: "Retry with administrator privileges…" })
      .click();
    const dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("button", { name: "Cancel", exact: true }),
    ).toBeFocused();
    await expect(dialog.getByText("PID 4000")).toBeVisible();
    await expect(
      dialog.getByText(
        /operating system will request administrator authorization/,
      ),
    ).toBeVisible();
    await page.screenshot({
      path: `test-results/admin-confirmation-${force}.png`,
    });
    await page.keyboard.press("Escape");
    let calls = await page.evaluate(() => (window as any).__testCalls);
    expect(
      calls.filter((call: any) => call.command === "terminate"),
    ).toHaveLength(1);
    expect(
      calls.find((call: any) => call.command === "prepare_elevated").args,
    ).toEqual({ ticket: "captured-ticket" });
  });
}

test("confirmed administrator retry uses its new receipt and never offers repeated elevation", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__terminationResults = [
      {
        pid: 4000,
        outcome: "failed",
        admin_recovery: true,
        error: {
          kind: "permission_denied",
          message: "Synthetic permission denied",
          os_code: 13,
        },
      },
    ];
  });
  await page.goto("/");
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await page
    .getByRole("button", { name: "Force terminate…", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Force quit / })
    .click();
  await page
    .getByRole("button", { name: "Retry with administrator privileges…" })
    .click();
  await page.evaluate(() => {
    (window as any).__terminationResults = [
      {
        pid: 4000,
        outcome: "failed",
        admin_recovery: false,
        error: {
          kind: "permission_denied",
          message: "Synthetic elevated permission denied",
          os_code: 13,
        },
      },
    ];
  });
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Force quit / })
    .click();
  await expect(
    page.getByText("Synthetic elevated permission denied"),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry with administrator privileges…" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("dialog").getByRole("button", { name: "Force terminate…" }),
  ).toHaveCount(0);
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(
    calls
      .filter((call: any) => call.command === "terminate")
      .map((call: any) => call.args),
  ).toEqual([{ ticket: "captured-ticket" }, { ticket: "admin-ticket" }]);
});

test("gear is icon-only and themes submenu supports keyboard selection and persistence", async ({
  page,
}) => {
  await page.goto("/");
  const gear = page.getByRole("button", { name: "Settings", exact: true });
  await expect(gear).toHaveText("");
  await gear.click();
  const menu = page.getByRole("menu", { name: "Settings", exact: true });
  await expect(
    menu.getByRole("menuitem", { name: "Settings", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  const themes = menu.getByRole("menuitem", { name: "Themes", exact: true });
  await expect(themes).toBeFocused();
  await page.keyboard.press("ArrowRight");
  const submenu = page.getByRole("menu", { name: "Themes", exact: true });
  await expect(
    submenu.getByRole("menuitemradio", { name: "Light", exact: true }),
  ).toBeFocused();
  await expect(submenu.getByRole("menuitemradio")).toHaveCount(4);
  await page.screenshot({ path: "test-results/settings-themes-menu.png" });
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(gear).toBeFocused();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "rider");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "rider");
  await gear.click();
  await themes.hover();
  await expect(submenu).toBeVisible();
  await submenu
    .getByRole("menuitemradio", { name: "VS Code Dark", exact: true })
    .hover();
  await page.screenshot({ path: "test-results/settings-themes-dark.png" });
  await submenu
    .getByRole("menuitemradio", { name: "Rider Dark", exact: true })
    .focus();
  await page.keyboard.press("Escape");
  await expect(submenu).toHaveCount(0);
  await expect(themes).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
});

test("manual update checks show a latest-version toast and failure feedback outside Settings", async ({
  page,
}) => {
  await page.goto("/");
  const gear = page.getByRole("button", { name: "Settings", exact: true });
  await expect(page.locator(".update-toast")).toHaveCount(0);
  await gear.click();
  await page
    .getByRole("menuitem", { name: "Check for updates", exact: true })
    .click();
  await expect(page.locator(".update-toast")).toHaveText(/You’re up to date/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.evaluate(() => {
    (window as any).__updateCheckFails = true;
  });
  await gear.click();
  await page
    .getByRole("menuitem", { name: "Check for updates", exact: true })
    .click();
  await expect(page.locator(".update-toast")).toHaveText(
    /Could not check for updates/,
  );
});

test("hourly background checks discover updates quietly and retain the badge on network failure", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/");
  const gear = page.getByRole("button", { name: "Settings", exact: true });
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          (window as any).__testCalls.filter(
            (call: any) => call.command === "plugin:updater|check",
          ).length,
      ),
    )
    .toBe(1);
  await expect(gear.locator(".update-badge")).toHaveCount(0);
  await page.evaluate(() => {
    (window as any).__updateMetadata = {
      rid: 1,
      currentVersion: "0.5.0",
      version: "9.9.9",
      rawJson: {},
    };
  });
  await page.clock.fastForward(60 * 60 * 1000);
  await expect(gear.locator(".update-badge")).toHaveText("1");
  await expect(page.locator(".update-toast")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.evaluate(() => {
    (window as any).__updateCheckFails = true;
  });
  await page.clock.fastForward(60 * 60 * 1000);
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          (window as any).__testCalls.filter(
            (call: any) => call.command === "plugin:updater|check",
          ).length,
      ),
    )
    .toBe(3);
  await expect(gear.locator(".update-badge")).toHaveText("1");
  await expect(page.locator(".update-toast")).toHaveCount(0);
  await gear.click();
  await page
    .getByRole("menuitem", { name: "New update available", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.clock.fastForward(2 * 60 * 60 * 1000);
  expect(
    await page.evaluate(
      () =>
        (window as any).__testCalls.filter(
          (call: any) => call.command === "plugin:updater|check",
        ).length,
    ),
  ).toBe(3);
  await page.getByRole("dialog").getByRole("button", { name: "Later" }).click();
  await expect(gear.locator(".update-badge")).toHaveText("1");
});

test("manual check opens update confirmation and release notes before installation", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() => {
    (window as any).__updateMetadata = {
      rid: 1,
      currentVersion: "0.5.0",
      version: "9.9.9",
      rawJson: {},
    };
  });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Check for updates", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "New update available" });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByText(/bug fixes, stability improvements, and new features/),
  ).toBeVisible();
  await expect(
    dialog.getByText(/I recommend installing the latest version/),
  ).toBeVisible();
  await page.screenshot({ path: "test-results/update-confirmation.png" });
  await dialog.getByRole("button", { name: "View release notes" }).click();
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(calls.some((call: any) => call.command === "open_release_notes")).toBe(
    true,
  );
  expect(
    calls.some(
      (call: any) => call.command === "plugin:updater|download_and_install",
    ),
  ).toBe(false);
  await dialog.getByRole("button", { name: "Later" }).click();
  await expect(
    page
      .getByRole("button", { name: "Settings", exact: true })
      .locator(".update-badge"),
  ).toHaveText("1");
});

test("pointer-opened menus and termination dialogs do not pre-highlight actions, while keyboard focus stays visible", async ({
  page,
}) => {
  await page.goto("/");
  const gear = page.getByRole("button", { name: "Settings", exact: true });
  await gear.click();
  const menu = page.getByRole("menu", { name: "Settings", exact: true });
  const settings = menu.getByRole("menuitem", {
    name: "Settings",
    exact: true,
  });
  await expect(settings).toBeFocused();
  await expect(settings).toHaveCSS("outline-style", "none");
  const themes = menu.getByRole("menuitem", { name: "Themes", exact: true });
  await themes.hover();
  await expect(themes).toHaveCSS("outline-style", "none");
  await themes.click();
  const light = page.getByRole("menuitemradio", { name: "Light", exact: true });
  await expect(light).toBeFocused();
  await expect(light).toHaveCSS("outline-style", "none");
  await page.keyboard.press("ArrowDown");
  const rider = page.getByRole("menuitemradio", {
    name: "Rider Dark",
    exact: true,
  });
  await expect(rider).toBeFocused();
  await expect(rider).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await page
    .getByRole("button", { name: "Force terminate…", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
  await expect(cancel).toBeFocused();
  await expect(cancel).toHaveCSS("outline-style", "none");
  await page.screenshot({
    path: "test-results/pointer-termination-dialog.png",
  });
  await page.keyboard.press("Tab");
  const terminate = dialog.getByRole("button", {
    name: /^Force quit /,
  });
  await expect(terminate).toBeFocused();
  await expect(terminate).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Shift+Tab");
  await expect(cancel).toBeFocused();
  await expect(cancel).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(calls.some((call: any) => call.command === "terminate")).toBe(false);
});

test("System highlights the concrete theme and follows OS changes in cards and the menu", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await page.keyboard.press("Control+,");
  const system = page.getByRole("button", { name: "System", exact: true });
  const vscode = page.getByRole("button", {
    name: "VS Code Dark",
    exact: true,
  });
  const light = page.getByRole("button", { name: "Light", exact: true });
  await system.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "vscode");
  await expect(system).toHaveAttribute("aria-pressed", "true");
  await expect(vscode).toHaveAttribute("aria-pressed", "true");
  await expect(vscode).toHaveClass(/active/);
  await expect(system).not.toHaveClass(/active/);
  await expect(vscode.getByText("Used by System")).toBeVisible();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("menuitem", { name: "Themes", exact: true }).hover();
  const submenu = page.getByRole("menu", { name: "Themes", exact: true });
  const systemMode = submenu.getByRole("menuitemcheckbox", {
    name: "System",
    exact: true,
  });
  const vscodeItem = submenu.getByRole("menuitemradio", {
    name: "VS Code Dark",
    exact: true,
  });
  const lightItem = submenu.getByRole("menuitemradio", {
    name: "Light",
    exact: true,
  });
  await expect(systemMode).toHaveAttribute("aria-checked", "true");
  await expect(vscodeItem).toHaveAttribute("aria-checked", "true");
  await expect(
    submenu.getByRole("menuitemradio", { checked: true }),
  ).toHaveCount(1);
  await page.screenshot({ path: "test-results/system-theme-dark.png" });
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(systemMode).toHaveAttribute("aria-checked", "true");
  await expect(vscodeItem).toHaveAttribute("aria-checked", "false");
  await expect(lightItem).toHaveAttribute("aria-checked", "true");
  await expect(
    submenu.getByRole("menuitemradio", { checked: true }),
  ).toHaveCount(1);
  await expect(light).toHaveAttribute("aria-pressed", "true");
  await expect(light.getByText("Used by System")).toBeVisible();
  await lightItem.click();
  expect(await page.evaluate(() => localStorage.getItem("oflh-theme"))).toBe(
    "light",
  );
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

test("System can be enabled from the menu and persists across launches", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  const gear = page.getByRole("button", { name: "Settings", exact: true });
  await gear.click();
  await page.getByRole("menuitem", { name: "Themes", exact: true }).hover();
  await page
    .getByRole("menuitemcheckbox", { name: "System", exact: true })
    .click();
  expect(await page.evaluate(() => localStorage.getItem("oflh-theme"))).toBe(
    "system",
  );
  await expect(page.locator("html")).toHaveAttribute("data-theme", "vscode");
  await page.reload();
  await gear.click();
  await page.getByRole("menuitem", { name: "Themes", exact: true }).click();
  const vscode = page.getByRole("menuitemradio", {
    name: "VS Code Dark",
    exact: true,
  });
  await expect(vscode).toBeFocused();
  await expect(vscode).toHaveAttribute("aria-checked", "true");
  await page
    .getByRole("menuitemcheckbox", { name: "System", exact: true })
    .click();
  expect(await page.evaluate(() => localStorage.getItem("oflh-theme"))).toBe(
    "vscode",
  );
  await expect(page.locator("html")).toHaveAttribute("data-theme", "vscode");
});

test.describe("GitHub star and About", () => {
  // The first case can miss mocked system info on a cold browser start.
  test.describe.configure({ retries: process.env.CI ? 1 : 0 });
  for (const [locale, settings, star] of [
    ["en", "Settings", "Star on GitHub"],
    ["de", "Einstellungen", "Stern auf GitHub vergeben"],
    ["zh", "设置", "在 GitHub 上点星"],
  ]) {
    for (const fontSize of [14, 24]) {
      test(`GitHub star has a visible label and gear opens About above updates (${locale}, ${fontSize}px)`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: 860, height: 560 });
        await page.addInitScript(
          ({ locale, fontSize }) => {
            localStorage.setItem("oflh-language", locale);
            localStorage.setItem("oflh-font-size", String(fontSize));
            localStorage.setItem("oflh-theme", "vscode");
          },
          { locale, fontSize },
        );
        await page.goto("/?version=0.4.0");
        const footer = page.getByRole("contentinfo");
        const starButton = footer.getByRole("button", {
          name: star,
          exact: true,
        });
        await expect(starButton).toHaveText(star);
        await expect(starButton).toBeVisible();
        const starBounds = (await starButton.boundingBox())!;
        expect(starBounds.x).toBeGreaterThanOrEqual(0);
        expect(starBounds.x + starBounds.width).toBeLessThanOrEqual(860);
        const footerWidth = await footer.evaluate((element) => ({
          visible: element.clientWidth,
          content: element.scrollWidth,
        }));
        expect(footerWidth.content).toBeLessThanOrEqual(footerWidth.visible);
        const statusBounds = (await footer
          .locator(".status-current")
          .boundingBox())!;
        const footerBounds = (await footer.boundingBox())!;
        expect(statusBounds.y + statusBounds.height).toBeLessThanOrEqual(
          footerBounds.y + footerBounds.height,
        );
        await starButton.click();
        expect(
          await page.evaluate(() =>
            (window as any).__testCalls.some(
              (call: any) => call.command === "open_project",
            ),
          ),
        ).toBe(true);
        expect(
          await page.evaluate(() =>
            (window as any).__testCalls.some(
              (call: any) => call.command === "open_donation",
            ),
          ),
        ).toBe(false);
        await page.getByRole("button", { name: settings, exact: true }).click();
        const menu = page.getByRole("menu", { name: settings, exact: true });
        const about =
          locale === "de"
            ? "Über OFLH"
            : locale === "zh"
              ? "关于 OFLH"
              : "About OFLH";
        const check =
          locale === "de"
            ? "Nach Updates suchen"
            : locale === "zh"
              ? "检查更新"
              : "Check for updates";
        expect(
          (await menu.getByRole("menuitem").allTextContents()).slice(-2),
        ).toEqual([about, check]);
        if (locale === "de" && fontSize === 24)
          await page.screenshot({
            path: "test-results/gear-about-order-de.png",
          });
        await menu.getByRole("menuitem", { name: about, exact: true }).click();
        const dialog = page.getByRole("dialog", { name: about, exact: true });
        await expect(dialog).toBeVisible();
        await expect(
          dialog.getByText("Linux x86_64", { exact: true }),
        ).toBeVisible({ timeout: 15_000 });
        await expect(
          dialog.getByText("0123456789abcdef0123456789abcdef01234567", {
            exact: true,
          }),
        ).toBeVisible();
        await dialog
          .getByRole("button", { name: "0.4.0 (0123456)", exact: true })
          .click();
        expect(
          await page.evaluate(() =>
            (window as any).__testCalls.some(
              (call: any) => call.command === "open_installed_release",
            ),
          ),
        ).toBe(true);
        const copyLabel =
          locale === "de" ? "Kopieren" : locale === "zh" ? "复制" : "Copy";
        await dialog
          .getByRole("button", { name: copyLabel, exact: true })
          .click();
        const copied = await page.evaluate(
          () =>
            (window as any).__testCalls.find(
              (call: any) => call.command === "copy_diagnostic",
            )?.args.text,
        );
        expect(copied).toContain("Version: 0.4.0");
        expect(copied).toContain(
          "Commit: 0123456789abcdef0123456789abcdef01234567",
        );
        expect(copied).toContain("OS: Linux x86_64");
        expect(copied).toContain("License: MIT");
        if (locale === "de" && fontSize === 14)
          await page.screenshot({ path: "test-results/about-dialog-de.png" });
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: settings, exact: true }),
        ).toBeFocused();
      });
    }
  }
});

test("inspection barrier blocks manual and automatic reloads, shows work, and resumes after cancellation", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "Automatic refresh interval" })
    .click();
  await page.getByRole("option", { name: "5s", exact: true }).click();
  await page.evaluate(() => {
    (window as any).__holdRefreshForTest = true;
  });
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  const dialog = page.getByRole("region", {
    name: "Inspection progress",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await page.clock.runFor(300);
  await dialog.getByLabel("Show inspection progress").click();
  await expect(dialog.getByRole("progressbar")).not.toHaveAttribute(
    "aria-valuenow",
  );
  await page.keyboard.press("F5");
  await page.keyboard.press("Control+r");
  await page.keyboard.press("Control+o");
  await page.keyboard.press("Escape");
  await page.clock.runFor(6100);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("files checked");
  await expect(dialog).toContainText("512 references checked");
  expect(
    await page.evaluate(
      () =>
        (window as any).__testCalls.filter(
          (call: any) => call.command === "refresh",
        ).length,
    ),
  ).toBe(1);
  expect(
    await page.evaluate(
      () =>
        (window as any).__testCalls.filter(
          (call: any) => call.command === "choose",
        ).length,
    ),
  ).toBe(0);
  await page.screenshot({ path: "test-results/inspection-progress.png" });
  // The 5 s interval restarts when the scan ends. Stop the clock first, so
  // the real time a slow runner spends between Cancel and the next step does
  // not count towards it. The scan is still running, so the extra second
  // pauseAt skips cannot start a reload.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await page.clock.runFor(4900);
  expect(
    await page.evaluate(
      () =>
        (window as any).__testCalls.filter(
          (call: any) => call.command === "refresh",
        ).length,
    ),
  ).toBe(1);
  await page.clock.runFor(200);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Cancel automatic refresh" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as any).__testCalls.filter(
          (call: any) => call.command === "refresh",
        ).length,
    ),
  ).toBe(2);
});

test("delayed scan acknowledgment cannot allow a second reload or resurrect completed work", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() => {
    (window as any).__holdRefreshForTest = true;
    (window as any).__delayRefreshAck = true;
  });
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  const dialog = page.getByRole("region", {
    name: "Inspection progress",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("F5");
  await page.keyboard.press("Control+r");
  await page.evaluate(() => {
    (window as any).__emitTestEvent("scan-status", {
      generation: 2,
      revision: 1,
      scanning: false,
      elapsed_ms: 1200,
    });
    (window as any).__ackRefresh();
  });
  await expect(dialog).not.toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as any).__testCalls.filter(
          (call: any) => call.command === "refresh",
        ).length,
    ),
  ).toBe(1);
});

test("keyboard navigation crosses IPC page boundaries without displaying stale search rows", async ({
  page,
}) => {
  await page.goto("/");
  const grid = page.getByRole("grid");
  await expect(grid.getByText("4000", { exact: true })).toBeVisible();
  await grid.focus();
  await page.keyboard.press("End");
  await expect(grid.locator('[data-cursor="true"]')).toContainText("5499");
  await page.keyboard.press("Home");
  await expect(grid.locator('[data-cursor="true"]')).toContainText("4000");
  await page
    .getByRole("textbox", { name: "Search loaded results" })
    .fill("node");
  await expect(grid.getByText("4001", { exact: true })).toBeVisible();
  await expect(grid.getByText("4000", { exact: true })).not.toBeVisible();
  expect(await grid.getByRole("row").count()).toBeLessThan(60);
});

test("Enter on a column divider does not fit or open a row", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  const divider = page.getByRole("separator", {
    name: "Resize Process column",
    exact: true,
  });
  await expect(divider).toHaveAttribute(
    "title",
    "Double-click to fit column to contents",
  );
  const width = await divider.getAttribute("aria-valuenow");
  const count = await page.evaluate(
    () =>
      (window as any).__testCalls.filter((call: any) => call.command === "page")
        .length,
  );
  await divider.focus();
  await page.keyboard.press("Enter");
  await expect(divider).toHaveAttribute("aria-valuenow", width!);
  await expect(divider).toHaveAttribute("aria-busy", "false");
  expect(
    await page.evaluate(
      () =>
        (window as any).__testCalls.filter(
          (call: any) => call.command === "page",
        ).length,
    ),
  ).toBe(count);
  await expect(page.locator(".inspector")).not.toBeVisible();
});

test("Fit all columns includes offscreen content in one bounded traversal and skips hidden columns", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__wideCellsForTest = true;
    localStorage.setItem("oflh-hidden-columns", JSON.stringify(["cpu"]));
  });
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  const before = await page.evaluate(() => (window as any).__testCalls.length);
  await page
    .getByRole("button", { name: "Fit all columns", exact: true })
    .click();
  const process = page.getByRole("separator", {
    name: "Resize Process column",
    exact: true,
  });
  const path = page.getByRole("separator", {
    name: "Resize Path column",
    exact: true,
  });
  await expect
    .poll(async () => Number(await process.getAttribute("aria-valuenow")))
    .toBeGreaterThan(350);
  await expect
    .poll(async () => Number(await path.getAttribute("aria-valuenow")))
    .toBeGreaterThan(1000);
  await expect(
    page.getByRole("separator", { name: "Resize CPU column", exact: true }),
  ).toHaveCount(0);
  const offsets = await page.evaluate(
    (start) =>
      (window as any).__testCalls
        .slice(start)
        .filter((call: any) => call.command === "page")
        .map((call: any) => call.args.query.offset),
    before,
  );
  expect(offsets).toEqual([200, 400, 600, 800, 1000, 1200, 1400]);
  expect(await page.getByRole("grid").getByRole("row").count()).toBeLessThan(
    60,
  );
  await page.screenshot({ path: "test-results/fit-all-columns.png" });
});

test("a filter change cancels all-column fitting without applying stale widths", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  const divider = page.getByRole("separator", {
    name: "Resize Process column",
    exact: true,
  });
  const width = await divider.getAttribute("aria-valuenow");
  await page.evaluate(() => {
    (window as any).__holdFitForTest = true;
  });
  await page
    .getByRole("button", { name: "Fit all columns", exact: true })
    .click();
  await expect(divider).toHaveAttribute("aria-busy", "true");
  await expect
    .poll(() => page.evaluate(() => !!(window as any).__releaseFitForTest))
    .toBe(true);
  await page
    .getByRole("textbox", { name: "Search loaded results" })
    .fill("node");
  await expect(page.getByText("300 results", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    (window as any).__holdFitForTest = false;
    (window as any).__releaseFitForTest();
  });
  await expect(divider).toHaveAttribute("aria-busy", "false");
  await expect(divider).toHaveAttribute("aria-valuenow", width!);
});

const refreshCount = (page: import("@playwright/test").Page) =>
  page.evaluate(
    () =>
      (window as any).__testCalls.filter(
        (call: any) => call.command === "refresh",
      ).length,
  );
async function enableQuietRefresh(page: import("@playwright/test").Page) {
  await page
    .getByRole("button", { name: "Automatic refresh interval" })
    .click();
  await page.getByRole("option", { name: "5s", exact: true }).click();
  await page.evaluate(() => {
    (window as any).__holdRefreshForTest = true;
  });
  // Freeze wall time so interval boundaries do not depend on screenshot or IPC latency.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await page.clock.runFor(5100);
  await expect(
    page.getByRole("button", { name: "Cancel automatic refresh" }),
  ).toBeVisible();
}

test("quiet automatic refresh keeps search, grid focus, scroll, details and bounded rows until replacement is ready", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/");
  const grid = page.getByRole("grid");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await grid.evaluate((element) => {
    element.scrollTop = 12000;
    element.scrollLeft = 220;
  });
  await page.clock.runFor(200);
  const row = grid.locator(".data-row").filter({ hasText: "4300" });
  await expect(row).toBeVisible();
  await row.click();
  const details = page.getByRole("complementary", { name: "Process details" });
  await expect(details).toBeVisible();
  await details.evaluate((element) => {
    element.scrollTop = 150;
  });
  await enableQuietRefresh(page);
  await grid.focus();
  const before = await grid.evaluate((element) => ({
    top: element.scrollTop,
    left: element.scrollLeft,
  }));
  const panelTop = await details.evaluate((element) => element.scrollTop);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(grid).toBeFocused();
  await expect(row).toBeVisible();
  await grid.evaluate((element) => {
    (window as any).__gridMutations = 0;
    new MutationObserver((records) => {
      (window as any).__gridMutations += records.length;
    }).observe(element, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
  });
  await page.keyboard.press("F5");
  await page.keyboard.press("Control+r");
  await page.keyboard.press("Control+o");
  await page.clock.runFor(6000);
  expect(await refreshCount(page)).toBe(1);
  expect(await page.evaluate(() => (window as any).__gridMutations)).toBe(0);
  await expect(grid).toBeFocused();
  await expect(details).toContainText("PID 4300");
  await page.screenshot({ path: "test-results/quiet-refresh.png" });
  await page.evaluate(() => {
    (window as any).__holdPagesForTest = true;
    (window as any).__holdDetailsForTest = true;
    (window as any).__mutateRowsForTest("update", 300);
    (window as any).__emitTestEvent("scan-status", {
      generation: 2,
      revision: 2,
      scanning: false,
      elapsed_ms: 1800,
    });
  });
  await page.clock.runFor(100);
  await expect(grid).toHaveAttribute("aria-busy", "true");
  await expect(row).toBeVisible();
  await expect(page.locator(".status-current")).toContainText(
    "Preparing results",
  );
  await page.keyboard.press("F5");
  await page.clock.runFor(6000);
  expect(await refreshCount(page)).toBe(1);
  await expect(page.getByText("Loading results", { exact: true })).toHaveCount(
    0,
  );
  expect(
    await grid.evaluate((element) => ({
      top: element.scrollTop,
      left: element.scrollLeft,
    })),
  ).toEqual(before);
  await expect(
    details.getByRole("button", { name: "Copy path", exact: true }).first(),
  ).toBeDisabled();
  await page.evaluate(() => {
    (window as any).__releasePagesForTest();
    (window as any).__releaseDetailsForTest();
  });
  await expect(grid).toHaveAttribute("aria-busy", "false");
  await expect(row).toContainText("42.0%");
  await expect(grid).toBeFocused();
  expect(
    await grid.evaluate((element) => ({
      top: element.scrollTop,
      left: element.scrollLeft,
    })),
  ).toEqual(before);
  expect(await details.evaluate((element) => element.scrollTop)).toBe(panelTop);
  await expect(
    details.getByRole("button", { name: "Copy path", exact: true }).first(),
  ).toBeEnabled();
  await expect(row.getByRole("button")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(page.locator(".status-current")).toContainText(
    "Results refreshed",
  );
  expect(await grid.locator(".data-row").count()).toBeLessThan(60);
  await page.clock.runFor(4800);
  expect(await refreshCount(page)).toBe(1);
});

test("a failed replacement page keeps old rows safe and permits a new manual refresh", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/");
  const grid = page.getByRole("grid");
  await expect(grid.getByText("4000", { exact: true })).toBeVisible();
  await grid.locator(".data-row").filter({ hasText: "4000" }).click();
  const details = page.getByRole("complementary", { name: "Process details" });
  await expect(details).toBeVisible();
  await enableQuietRefresh(page);
  await page.evaluate(() => {
    (window as any).__failNextPageForTest = true;
    (window as any).__emitTestEvent("scan-status", {
      generation: 2,
      revision: 2,
      scanning: false,
    });
  });
  await page.clock.runFor(100);
  await expect(page.getByText(/Synthetic result-page failure/)).toBeVisible();
  await expect(page.locator(".status-current")).toContainText(
    "Could not update results",
  );
  await expect(grid).toHaveAttribute("aria-rowcount", "1501");
  await expect(grid).toHaveAttribute("aria-busy", "false");
  await expect(grid.getByText("4000", { exact: true })).toBeVisible();
  await expect(
    details.getByRole("button", { name: "Copy path", exact: true }).first(),
  ).toBeDisabled();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.clock.runFor(4800);
  expect(await refreshCount(page)).toBe(1);
  await page.keyboard.press("F5");
  await expect(
    page.getByRole("region", { name: "Inspection progress" }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await refreshCount(page)).toBe(2);
  await page.evaluate(() => {
    (window as any).__emitTestEvent("scan-status", {
      generation: 3,
      revision: 3,
      scanning: false,
    });
  });
  await page.clock.runFor(100);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".status-current")).toContainText(
    "Inspection complete",
  );
  await expect(
    details.getByRole("button", { name: "Copy path", exact: true }).first(),
  ).toBeEnabled();
  expect(await refreshCount(page)).toBe(2);
});

test("quiet automatic refresh permits searching and cancellation without stealing input focus or polling while idle", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await enableQuietRefresh(page);
  await expect(
    page.locator(".background-inspection").getByRole("status"),
  ).toHaveText("Updating results…");
  await expect(page.locator(".background-elapsed")).toHaveAttribute(
    "aria-live",
    "off",
  );
  const search = page.getByRole("textbox", { name: "Search loaded results" });
  await search.fill("node");
  // Debounced search (180 ms), then the page request delay once React
  // has rendered the new query.
  await page.clock.runFor(200);
  await page.clock.runFor(100);
  await expect(page.getByText("300 results", { exact: true })).toBeVisible();
  await expect(search).toBeFocused();
  await page.getByRole("button", { name: "Cancel automatic refresh" }).click();
  await expect(
    page.getByRole("button", { name: "Cancel automatic refresh" }),
  ).toHaveCount(0);
  await expect(search).toHaveValue("node");
  const polls = await page.evaluate(
    () =>
      (window as any).__testCalls.filter(
        (call: any) => call.command === "status",
      ).length,
  );
  await page.clock.runFor(4900);
  expect(
    await page.evaluate(
      () =>
        (window as any).__testCalls.filter(
          (call: any) => call.command === "status",
        ).length,
    ),
  ).toBe(polls);
  expect(await refreshCount(page)).toBe(1);
  await page.clock.runFor(200);
  expect(await refreshCount(page)).toBe(2);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

for (const action of ["exit", "reuse"] as const)
  test(`quiet refresh retains captured details for ${action} without aliasing another process`, async ({
    page,
  }) => {
    await page.clock.install();
    await page.goto("/");
    const grid = page.getByRole("grid");
    await expect(grid.getByText("4000", { exact: true })).toBeVisible();
    await grid.getByRole("row").nth(1).click();
    const details = page.getByRole("complementary", {
      name: "Process details",
    });
    await expect(details).toContainText("Blender");
    await enableQuietRefresh(page);
    await page.evaluate((action) => {
      (window as any).__mutateRowsForTest(action);
      (window as any).__emitTestEvent("scan-status", {
        generation: 2,
        revision: 2,
        scanning: false,
      });
    }, action);
    await page.clock.runFor(100);
    await expect(details).toContainText("This captured process is absent");
    await expect(details).toContainText("PID 4000");
    await expect(
      details.getByRole("heading", { name: "Blender", exact: true }),
    ).toBeVisible();
    await expect(
      details.getByRole("button", { name: "Terminate process…", exact: true }),
    ).toBeDisabled();
    await expect(
      details.getByRole("button", { name: "Copy path", exact: true }).first(),
    ).toBeDisabled();
    if (action === "reuse")
      await expect(grid.getByText("ReusedPid", { exact: true })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        (window as any).__testCalls.some((call: any) =>
          ["prepare", "terminate", "reveal", "copy"].includes(call.command),
        ),
      ),
    ).toBe(false);
  });

test("quiet refresh handles delayed acknowledgments, stale completion and failure without a second scan", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    (window as any).__delayRefreshAck = true;
  });
  await enableQuietRefresh(page);
  const cancel = page.getByRole("button", { name: "Cancel automatic refresh" });
  await expect(cancel).toBeDisabled();
  await page.keyboard.press("F5");
  await page.clock.runFor(10000);
  expect(await refreshCount(page)).toBe(1);
  await page.evaluate(() => {
    (window as any).__emitTestEvent("scan-status", {
      generation: 2,
      revision: 1,
      scanning: false,
      error: { kind: "io", message: "Synthetic refresh failure", os_code: 5 },
    });
    (window as any).__ackRefresh();
  });
  await expect(cancel).toHaveCount(0);
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.evaluate(() => {
    (window as any).__emitTestEvent("scan-status", {
      generation: 1,
      revision: 0,
      scanning: true,
    });
  });
  await expect(cancel).toHaveCount(0);
  await expect(page.locator(".status-current")).not.toContainText(
    "Results refreshed",
  );
});

test("quiet port refresh keeps selected binding and details until the new page arrives", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/");
  await page.getByRole("button", { name: /^Ports/ }).click();
  const grid = page.getByRole("grid");
  await expect(grid.getByText("8080", { exact: true })).toBeVisible();
  await grid.getByRole("row").nth(1).click();
  const details = page.getByRole("complementary", { name: "Process details" });
  await expect(details).toContainText("127.0.0.1:8080");
  await enableQuietRefresh(page);
  await page.evaluate(() => {
    (window as any).__holdPagesForTest = true;
    (window as any).__emitTestEvent("scan-status", {
      generation: 2,
      revision: 2,
      scanning: false,
    });
  });
  await page.clock.runFor(100);
  await expect(grid.getByText("8080", { exact: true })).toBeVisible();
  await expect(details).toContainText("127.0.0.1:8080");
  await page.evaluate(() => {
    (window as any).__releasePagesForTest();
  });
  await expect(grid).toHaveAttribute("aria-busy", "false");
  await expect(
    grid.getByRole("row").nth(1).getByRole("button"),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a changed target clears previous matches instead of presenting them as current", async ({
  page,
}) => {
  await page.goto("/");
  const grid = page.getByRole("grid");
  await expect(grid.getByText("4000", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    (window as any).__holdPagesForTest = true;
    (window as any).__emitTestEvent("scan-status", {
      generation: 2,
      revision: 2,
      scanning: false,
      target: "/workspace/other",
    });
  });
  await expect(grid.locator(".data-row")).toHaveCount(0);
  await expect(
    grid.getByText("Loading results", { exact: true }),
  ).toBeVisible();
});

test("quiet refresh reports progress and cancel failures, allows retry and keeps accepted results", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await enableQuietRefresh(page);
  await page.evaluate(() => {
    (window as any).__failProgressForTest = true;
    (window as any).__failCancelForTest = true;
  });
  await page.clock.runFor(300);
  await expect(page.locator(".background-error")).toContainText(
    "Progress is temporarily unavailable",
  );
  const cancel = page.getByRole("button", { name: "Cancel automatic refresh" });
  await cancel.click();
  await expect(page.locator(".background-error")).toContainText(
    "Synthetic cancel failure",
  );
  await expect(cancel).toBeEnabled();
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    (window as any).__failCancelForTest = false;
  });
  await cancel.click();
  await expect(cancel).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("quiet refresh rejects retained matches after a new query and publishes the latest query only", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/");
  const grid = page.getByRole("grid");
  await expect(grid.getByText("4000", { exact: true })).toBeVisible();
  await enableQuietRefresh(page);
  await page.evaluate(() => {
    (window as any).__holdPagesForTest = true;
    (window as any).__emitTestEvent("scan-status", {
      generation: 2,
      revision: 2,
      scanning: false,
    });
  });
  await page.clock.runFor(100);
  await page
    .getByRole("textbox", { name: "Search loaded results" })
    .fill("node");
  // Debounced search (180 ms), then the page request delay once React
  // has rendered the new query.
  await page.clock.runFor(200);
  await page.clock.runFor(100);
  // The previous rows may stay visible, but they are read-only and the grid
  // reports that the new page is still on its way.
  await expect(grid).toHaveAttribute("aria-busy", "true");
  await expect(grid.locator(".grid-rows")).toHaveJSProperty("inert", true);
  await page.evaluate(() => {
    (window as any).__releasePagesForTest();
  });
  await expect(page.getByText("300 results", { exact: true })).toBeVisible();
  await expect(grid.getByText("node", { exact: true }).first()).toBeVisible();
  await expect(grid.getByText("Blender", { exact: true })).toHaveCount(0);
});

const refreshControls = [
  ".new-window-button",
  ".sidebar .nav-section button",
  ".target-bar button[type=submit]",
  ".selection-toolbar button",
];

// The grey-out of locked controls starts after 250 ms. Frames in the first
// 230 ms of a lock must look unchanged; the rest is slack for frame timing.
const greyOutDelayMs = 230;

async function watchControlLook(page: import("@playwright/test").Page) {
  await page.evaluate(
    ({ selectors, greyOutDelayMs }) => {
      const look: {
        frames: number;
        lowest: number;
        locked: number;
        earlyFrames: number;
        earlyLowest: number;
        lockedAt?: number;
        unlockedAt?: number;
      } = { frames: 0, lowest: 1, locked: 0, earlyFrames: 0, earlyLowest: 1 };
      (window as any).__controlLook = look;
      const sample = () => {
        const now = performance.now();
        look.frames++;
        let lockedNow = false;
        let lowest = 1;
        for (const selector of selectors)
          for (const node of document.querySelectorAll(selector)) {
            lowest = Math.min(lowest, Number(getComputedStyle(node).opacity));
            if ((node as HTMLButtonElement).disabled || node.closest("[inert]"))
              lockedNow = true;
          }
        look.lowest = Math.min(look.lowest, lowest);
        if (lockedNow) {
          look.locked++;
          look.lockedAt ??= now;
          if (
            look.unlockedAt === undefined &&
            now - look.lockedAt < greyOutDelayMs
          ) {
            look.earlyFrames++;
            look.earlyLowest = Math.min(look.earlyLowest, lowest);
          }
        } else if (look.lockedAt !== undefined) {
          look.unlockedAt ??= now;
        }
        (window as any).__controlLookSampler = requestAnimationFrame(sample);
      };
      sample();
    },
    { selectors: refreshControls, greyOutDelayMs },
  );
}

async function finishScan(page: import("@playwright/test").Page) {
  await page.evaluate(() => {
    (window as any).__holdRefreshForTest = false;
    (window as any).__emitTestEvent("scan-status", {
      scanning: false,
      generation: 50,
      revision: 50,
    });
  });
}

test("a short refresh locks the controls without visibly greying them", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await expect(page.getByText("1 process selected")).toBeVisible();
  await page.evaluate(() => ((window as any).__holdRefreshForTest = true));
  await watchControlLook(page);
  // Start and finish the refresh inside the page, so no test runner round
  // trips stretch the lock.
  const lockedMs = await page
    .getByRole("button", { name: "Refresh", exact: true })
    .evaluate(async (button: HTMLButtonElement) => {
      const look = (window as any).__controlLook;
      button.click();
      const started = performance.now();
      while (look.lockedAt === undefined) {
        if (performance.now() - started > 5000)
          throw new Error("the refresh did not lock the controls");
        await new Promise(requestAnimationFrame);
      }
      await new Promise((resolve) => setTimeout(resolve, 80));
      (window as any).__holdRefreshForTest = false;
      (window as any).__emitTestEvent("scan-status", {
        scanning: false,
        generation: 50,
        revision: 50,
      });
      while (look.unlockedAt === undefined) {
        if (performance.now() - started > 5000)
          throw new Error("the controls stayed locked after the refresh");
        await new Promise(requestAnimationFrame);
      }
      return look.unlockedAt - look.lockedAt;
    });
  await expect(page.getByText("Updating results")).toHaveCount(0);
  await page.waitForTimeout(400);
  const look = await page.evaluate(() => {
    cancelAnimationFrame((window as any).__controlLookSampler);
    return (window as any).__controlLook;
  });
  // The controls really were locked while the scan ran.
  expect(look.earlyFrames).toBeGreaterThan(0);
  // How long the lock lasts depends on the machine (a slow CI runner needs
  // more time for the new page), so check what the user sees while a lock is
  // still short instead of how long this one lasted.
  expect(
    look.earlyLowest,
    `lowest control opacity in the first ${greyOutDelayMs} ms of a refresh (locked for ${Math.round(lockedMs)} ms)`,
  ).toBeGreaterThan(0.95);
});

test("a long refresh still shows the controls as unavailable", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await page.evaluate(() => ((window as any).__holdRefreshForTest = true));
  await watchControlLook(page);
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await page.waitForTimeout(900);
  await page.screenshot({ path: "test-results/refresh-long-controls.png" });
  await expect(page.locator(".new-window-button")).toBeDisabled();
  const lowest = await page.evaluate(
    () => (window as any).__controlLook.lowest,
  );
  expect(lowest).toBeLessThan(0.6);
  await finishScan(page);
  await expect(page.locator(".new-window-button")).toBeEnabled();
  await expect
    .poll(() =>
      page
        .locator(".new-window-button")
        .evaluate((node) => getComputedStyle(node).opacity),
    )
    .toBe("1");
});

test("the status line does not move when a refresh starts", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  const metrics = page.locator(".status-metrics");
  const before = (await metrics.boundingBox())!;
  await page.evaluate(() => ((window as any).__holdRefreshForTest = true));
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByText("Updating results")).toBeVisible();
  await page.waitForTimeout(500);
  await page.screenshot({ path: "test-results/refresh-status-line.png" });
  const during = (await metrics.boundingBox())!;
  // Fonts differ per OS, so the reserved width may be off by a pixel or two.
  // Without the reserved width the text moved by more than 100 px.
  expect(
    Math.abs(during.x - before.x),
    "status text shift while updating",
  ).toBeLessThan(4);
  await finishScan(page);
  await expect(page.getByText("Updating results")).toHaveCount(0);
  const after = (await metrics.boundingBox())!;
  expect(
    Math.abs(after.x - before.x),
    "status text shift after updating",
  ).toBeLessThan(4);
});

test("a native target scan after quiet refresh locks inspection controls without a modal", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await enableQuietRefresh(page);
  await page.getByRole("button", { name: "Cancel automatic refresh" }).click();
  await page.evaluate(() => {
    (window as any).__emitTestEvent("scan-status", {
      generation: 4,
      revision: 1,
      scanning: true,
    });
  });
  await expect(
    page.getByRole("region", { name: "Inspection progress", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("F5");
  expect(await refreshCount(page)).toBe(1);
});

for (const language of ["en", "de", "zh"])
  for (const fontSize of [14, 24])
    test(`quiet refresh footer fits the minimum window in ${language} at ${fontSize}px`, async ({
      page,
    }) => {
      await page.clock.install();
      await page.setViewportSize({ width: 860, height: 560 });
      await page.addInitScript(
        ({ language, fontSize }) => {
          localStorage.setItem("oflh-language", language);
          localStorage.setItem("oflh-font-size", String(fontSize));
        },
        { language, fontSize },
      );
      await page.goto("/");
      await expect(page.getByRole("grid")).toHaveAttribute(
        "aria-rowcount",
        "1501",
      );
      // Wait for the existing sidebar font-size transition before measuring.
      await expect(page.locator(".sidebar")).toHaveCSS(
        "width",
        `${fontSize * 16}px`,
      );
      const before = await page.getByRole("grid").boundingBox();
      await page.locator(".refresh-selector-trigger").click();
      await page.getByRole("option", { name: "5s", exact: true }).click();
      await page.evaluate(() => {
        (window as any).__holdRefreshForTest = true;
      });
      await page.clock.runFor(5100);
      const progress = page.locator(".background-inspection");
      await expect(progress).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      const cancel = progress.getByRole("button");
      await expect(cancel).toBeEnabled();
      const cancelBounds = await cancel.boundingBox();
      expect(cancelBounds!.x).toBeGreaterThanOrEqual(0);
      expect(cancelBounds!.x + cancelBounds!.width).toBeLessThanOrEqual(860);
      const after = await page.getByRole("grid").boundingBox();
      expect(after).toEqual(before);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(860);
      await page.screenshot({
        path: `test-results/quiet-refresh-${language}-${fontSize}.png`,
      });
    });

test("quiet refresh does not rebind a captured file to a different observation in the same row slot", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/");
  const grid = page.getByRole("grid");
  await expect(grid.getByText("4000", { exact: true })).toBeVisible();
  await grid.getByRole("row").nth(1).click();
  const details = page.getByRole("complementary", { name: "Process details" });
  await expect(details).toBeVisible();
  await enableQuietRefresh(page);
  await page.evaluate(() => {
    (window as any).__mutateRowsForTest("move");
    (window as any).__emitTestEvent("scan-status", {
      generation: 2,
      revision: 2,
      scanning: false,
    });
  });
  await page.clock.runFor(100);
  await expect(grid).toHaveAttribute("aria-busy", "false");
  await expect(details).toContainText(
    "This observation is from the previous inspection",
  );
  await expect(
    details.getByRole("button", { name: "Copy path", exact: true }).first(),
  ).toBeDisabled();
  await expect(
    details.getByRole("button", { name: "Terminate process…", exact: true }),
  ).toBeEnabled();
  await expect(
    details.getByText("/workspace/project/target/debug/fixture", {
      exact: true,
    }),
  ).toBeVisible();
});

test("quiet refresh publishes a legitimately empty snapshot and retains captured details explicitly", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/");
  const grid = page.getByRole("grid");
  await expect(grid.getByText("4000", { exact: true })).toBeVisible();
  await grid.getByRole("row").nth(1).click();
  await enableQuietRefresh(page);
  await page.evaluate(() => {
    (window as any).__mutateRowsForTest("empty");
    (window as any).__emitTestEvent("scan-status", {
      generation: 2,
      revision: 2,
      scanning: false,
      processes: 0,
      usages: 0,
      ports: 0,
    });
  });
  await page.clock.runFor(100);
  await expect(grid.locator(".data-row")).toHaveCount(0);
  await expect(
    grid.getByText("No matching processes", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("complementary", { name: "Process details" }),
  ).toContainText("This captured process is absent");
  await expect(page.locator(".status-current")).toContainText(
    "Results refreshed",
  );
});

test("Close inspection removes the target, results and selection while keeping recent targets", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await expect(
    page.getByText("1 process selected", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Deselect all", exact: true }).click();
  await expect(
    page.getByText("1 process selected", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: "Target file or folder path" }),
  ).toHaveValue("/workspace/project");
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await page
    .getByRole("button", { name: "Close inspection", exact: true })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Target file or folder path" }),
  ).toHaveValue("");
  await expect(page.getByRole("grid")).toHaveCount(0);
  await expect(
    page.getByRole("complementary", { name: "Process details" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Refresh", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: /^Recent targets/ }).click();
  await expect(
    page.getByRole("button", { name: "/workspace/project", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^Processes/ }).click();
  await page.getByRole("button", { name: /^Ports/ }).click();
  await expect(
    page.getByRole("grid", { name: "Local TCP listeners and UDP bindings" }),
  ).toBeVisible();
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(
    calls.filter((call: any) => call.command === "close_inspection"),
  ).toHaveLength(1);
  expect(
    calls.filter((call: any) => call.command === "inspect_ports"),
  ).toHaveLength(1);
});

test("empty file views distinguish no target from an inspection with no matches", async ({
  page,
}) => {
  await page.goto("/?empty-target");
  await expect(
    page.getByRole("heading", {
      name: "Drag a file or folder here",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "No matching processes", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: /^File usages/ }).click();
  await expect(
    page.getByRole("heading", {
      name: "Drag a file or folder here",
      exact: true,
    }),
  ).toBeVisible();
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    (window as any).__mutateRowsForTest("empty");
    (window as any).__emitTestEvent("scan-status", {
      generation: 2,
      revision: 2,
      processes: 0,
      usages: 0,
      ports: 0,
    });
  });
  await expect(
    page.getByRole("heading", { name: "No matching processes", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("To inspect another target, drop a file or folder here.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText(/Permission limits may hide some usage/),
  ).toBeVisible();
  await page.getByRole("button", { name: /^Ports/ }).click();
  await expect(
    page.getByRole("heading", { name: "No matching local ports", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("To inspect another target, drop a file or folder here.", {
      exact: true,
    }),
  ).toHaveCount(0);
});

test("returning to a loaded tab reuses only matching rows without a loading flash", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("grid").getByText("4000", { exact: true }),
  ).toBeVisible();
  for (const view of ["Ports", "File usages", "Processes"]) {
    await page.getByRole("button", { name: new RegExp(`^${view}`) }).click();
    await expect(
      page
        .getByRole("grid")
        .getByText(view === "Ports" ? "8080" : "4000", { exact: true }),
    ).toBeVisible();
  }
  const pageCalls = () =>
    page.evaluate(
      () =>
        (window as any).__testCalls.filter(
          (call: any) => call.command === "page",
        ).length,
    );
  const before = await pageCalls();
  await page.evaluate(() => {
    (window as any).__loadingFlashes = [];
    new MutationObserver(() => {
      const loading = document.querySelector(".empty h3");
      if (loading) (window as any).__loadingFlashes.push(loading.textContent);
    }).observe(document.querySelector("main")!, {
      subtree: true,
      childList: true,
    });
  });
  for (const view of [
    "Ports",
    "File usages",
    "Processes",
    "Recent targets",
    "Processes",
  ]) {
    await page.getByRole("button", { name: new RegExp(`^${view}`) }).click();
    if (view !== "Recent targets")
      await expect(
        page
          .getByRole("grid")
          .getByText(view === "Ports" ? "8080" : "4000", { exact: true }),
      ).toBeVisible();
  }
  expect(await pageCalls()).toBe(before);
  expect(await page.evaluate(() => (window as any).__loadingFlashes)).toEqual(
    [],
  );
  await page
    .getByRole("textbox", { name: "Search loaded results" })
    .fill("nothing-matches");
  await expect(
    page.getByRole("heading", { name: "No matching processes", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("grid").getByText("4000", { exact: true }),
  ).toHaveCount(0);
});

test("fast manual refreshes lock controls immediately without a spinner or modal flash", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    (window as any).__scanFlashes = [];
    new MutationObserver(() => {
      if (
        document.querySelector(
          "dialog.inspection-dialog, .app-header .spin, .background-inspection .spin",
        )
      )
        (window as any).__scanFlashes.push("spinner or modal");
    }).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
    });
    (window as any).__holdRefreshForTest = true;
  });
  const refresh = page.getByRole("button", { name: "Refresh", exact: true });
  await refresh.click();
  await expect(refresh).toBeDisabled();
  expect(
    await page
      .locator(".sidebar")
      .evaluate((node) => (node as HTMLElement).inert),
  ).toBe(true);
  await page.keyboard.press("Control+3");
  await page.keyboard.press("Control+o");
  await page.keyboard.press("F5");
  await page.evaluate(() =>
    (window as any).__emitTestEvent("target-drop-requested", 42),
  );
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(calls.filter((call: any) => call.command === "refresh")).toHaveLength(
    1,
  );
  expect(
    calls.filter((call: any) =>
      ["choose", "inspect_dropped", "close_inspection"].includes(call.command),
    ),
  ).toHaveLength(0);
  await page.evaluate(() =>
    (window as any).__emitTestEvent("scan-status", {
      generation: 2,
      revision: 2,
      scanning: false,
    }),
  );
  await expect(refresh).toBeEnabled();
  await expect(
    page.getByRole("heading", { name: "Processes", exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => (window as any).__scanFlashes)).toEqual([]);
});

test("New window opens a blank instance from the toolbar and keyboard without duplicate requests", async ({
  page,
}) => {
  await page.goto("/");
  const button = page.getByRole("button", { name: "New window", exact: true });
  const modifier = await commandModifier(page);
  await expect(button).toHaveAttribute(
    "title",
    `Open a separate OFLH window (${modifier}+Shift+N)`,
  );
  await page.evaluate(() => {
    (window as any).__holdNewWindowForTest = true;
  });
  await button.click();
  await expect(button).toBeDisabled();
  await page.keyboard.press("Control+Shift+n");
  await page.keyboard.press("Meta+Shift+n");
  const launches = () =>
    page.evaluate(() =>
      (window as any).__testCalls
        .filter((call: any) => call.command === "new_window")
        .map((call: any) => call.args.request),
    );
  expect(await launches()).toEqual([null]);
  await page.evaluate(() => {
    (window as any).__holdNewWindowForTest = false;
    (window as any).__finishNewWindow();
  });
  await expect(button).toBeEnabled();
  await page.keyboard.press("Control+Shift+n");
  await expect.poll(launches).toEqual([null, null]);
  await expect(
    page.getByRole("textbox", { name: "Target file or folder path" }),
  ).toHaveValue("/workspace/project");
});

test("dropping onto an open inspection defaults to Cancel and This window replaces the target", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await page.evaluate(() => {
    (window as any).__droppedPathForTest = "/workspace/report.txt";
    (window as any).__emitTestEvent("target-drop-requested", 7);
  });
  const dialog = page.getByRole("dialog", { name: "Open dropped target" });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      (window as any).__testCalls.filter((call: any) =>
        ["inspect_dropped", "new_window"].includes(call.command),
      ),
    ),
  ).toEqual([]);
  await expect(
    page.getByText("1 process selected", { exact: true }),
  ).toBeVisible();
  await page.evaluate(() =>
    (window as any).__emitTestEvent("target-drop-requested", 8),
  );
  await dialog
    .getByRole("button", { name: "This window", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: "Target file or folder path" }),
  ).toHaveValue("/workspace/report.txt");
  await expect(
    page.getByText("1 process selected", { exact: true }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      (window as any).__testCalls
        .filter((call: any) => call.command === "inspect_dropped")
        .map((call: any) => call.args.request),
    ),
  ).toEqual([8]);
});

test("opening a dropped target in New window keeps the current results, selection and details", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("grid").getByRole("row").nth(1).click();
  const details = page.getByRole("complementary", { name: "Process details" });
  await expect(details).toBeVisible();
  await page.evaluate(() =>
    (window as any).__emitTestEvent("target-drop-requested", 9),
  );
  const dialog = page.getByRole("dialog", { name: "Open dropped target" });
  await dialog.getByRole("button", { name: "New window", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: "Target file or folder path" }),
  ).toHaveValue("/workspace/project");
  await expect(
    page.getByText("1 process selected", { exact: true }),
  ).toBeVisible();
  await expect(details).toBeVisible();
  await expect(
    page.getByRole("grid").getByText("4000", { exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() =>
      (window as any).__testCalls
        .filter((call: any) =>
          ["inspect_dropped", "new_window"].includes(call.command),
        )
        .map((call: any) => ({
          command: call.command,
          request: call.args.request,
        })),
    ),
  ).toEqual([{ command: "new_window", request: 9 }]);
});

test("the first drop into an empty window starts without a window prompt", async ({
  page,
}) => {
  await page.goto("/?empty-target");
  await expect(
    page.getByRole("heading", { name: "Drag a file or folder here" }),
  ).toBeVisible();
  await page.evaluate(() =>
    (window as any).__emitTestEvent("target-drop-requested", 10),
  );
  await expect(
    page.getByRole("grid").getByText("4000", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      (window as any).__testCalls
        .filter((call: any) => call.command === "inspect_dropped")
        .map((call: any) => call.args.request),
    ),
  ).toEqual([10]);
});

test("a failed new-window launch reports the error and preserves the current inspection", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() => {
    (window as any).__failNewWindowForTest = true;
    (window as any).__emitTestEvent("target-drop-requested", 11);
  });
  await page
    .getByRole("dialog", { name: "Open dropped target" })
    .getByRole("button", { name: "New window", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText("New window: Synthetic window launch failure", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Target file or folder path" }),
  ).toHaveValue("/workspace/project");
  await expect(
    page.getByRole("button", { name: "New window", exact: true }),
  ).toBeEnabled();
});

for (const locale of ["en", "de", "zh"]) {
  test(`drop-window choices fit the minimum window in ${locale} at 24px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 860, height: 560 });
    await page.addInitScript((language) => {
      localStorage.setItem("oflh-language", language);
      localStorage.setItem("oflh-font-size", "24");
    }, locale);
    await page.goto("/");
    const title =
      locale === "de"
        ? "Abgelegtes Ziel öffnen"
        : locale === "zh"
          ? "打开拖入的目标"
          : "Open dropped target";
    for (const button of await page.locator(".header-actions button").all()) {
      const bounds = await button.boundingBox();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(860);
    }
    await page.evaluate(() =>
      (window as any).__emitTestEvent("target-drop-requested", 12),
    );
    const dialog = page.getByRole("dialog", { name: title });
    await expect(dialog).toBeVisible();
    const box = await dialog.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(860);
    expect(box!.y + box!.height).toBeLessThanOrEqual(560);
    for (const button of await dialog.locator(".modal-actions button").all()) {
      await expect(button).toBeVisible();
      const bounds = await button.boundingBox();
      expect(bounds!.x).toBeGreaterThanOrEqual(box!.x);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(
        box!.x + box!.width,
      );
    }
    if (locale === "de")
      await page.screenshot({ path: "test-results/drop-window-de.png" });
  });
}

const manyWindows = {
  ...blenderImpact,
  windows: {
    items: Array.from(
      { length: 150 },
      (_, index) => `scene${index + 1}.blend - Blender`,
    ),
    more: 0,
  },
};

test("a group with 150 windows previews five, expands in place and filters", async ({
  page,
}) => {
  await page.setViewportSize({ width: 860, height: 560 });
  await page.addInitScript(
    (impact) => ((window as any).__impact = impact),
    manyWindows,
  );
  await page.goto("/");
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await page.getByRole("button", { name: "Terminate…", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator(".impact-details summary").first().click();
  const group = dialog.locator(".impact-group").first();
  await expect(group.locator("li")).toHaveCount(5);
  await expect(group.getByRole("searchbox")).toHaveCount(0);
  await page.screenshot({ path: "test-results/impact-more-preview.png" });
  const show = group.getByRole("button", { name: "Show all 150" });
  await show.click();
  await expect(group.locator("li")).toHaveCount(150);
  const less = group.getByRole("button", { name: "Show less" });
  await expect(less).toBeFocused();
  // The list stays in the confirmation's scroll area; buttons stay reachable.
  const scroll = dialog.locator(".confirmation-scroll");
  await expect(scroll).toHaveAttribute("data-fade-bottom", "true");
  const list = dialog.locator(".confirmation-list");
  expect(
    await list.evaluate((node) => node.scrollHeight > node.clientHeight),
  ).toBe(true);
  await expect(
    dialog.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeInViewport();
  const filter = group.getByRole("searchbox", { name: "Filter list" });
  await expect(filter).toBeVisible();
  await page.screenshot({ path: "test-results/impact-more-expanded.png" });
  await filter.fill("scene14");
  await expect(group.locator("li")).toHaveCount(11);
  await expect(group.getByText("11 of 150")).toBeVisible();
  await page.screenshot({ path: "test-results/impact-more-filtered.png" });
  await filter.fill("nothing here");
  await expect(group.getByText("No matches")).toBeVisible();
  // Escape clears the filter first and only then closes the dialog.
  await page.keyboard.press("Escape");
  await expect(filter).toHaveValue("");
  await expect(dialog).toBeVisible();
  await less.click();
  await expect(group.locator("li")).toHaveCount(5);
  await expect(show).toBeFocused();
});

for (const [locale, terminate, label, less] of [
  ["de", "Beenden …", "Alle 150 anzeigen", "Weniger anzeigen"],
  ["zh", "终止…", "显示全部 150 项", "收起"],
]) {
  test(`Show all is localized in ${locale}`, async ({ page }) => {
    await page.addInitScript(
      ([impact, language]) => {
        (window as any).__impact = impact;
        localStorage.setItem("oflh-language", language as string);
      },
      [manyWindows, locale] as const,
    );
    await page.goto("/");
    await page.getByRole("grid").getByRole("row").nth(1).click();
    await page.getByRole("button", { name: terminate, exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator(".impact-details summary").first().click();
    await dialog.getByRole("button", { name: label }).click();
    await expect(dialog.getByRole("button", { name: less })).toBeFocused();
  });
}

for (const [width, height] of [
  [860, 560],
  [800, 600],
]) {
  test(`one target: plain title, short note and Show all in view at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(
      (impact) => ((window as any).__impact = impact),
      manyWindows,
    );
    await page.goto("/");
    await page.getByRole("grid").getByRole("row").nth(1).click();
    await page.getByRole("button", { name: "Terminate…", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Close Blender?" });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByText(
        "OFLH asks the program to close. Unsaved work may be lost.",
      ),
    ).toBeVisible();
    await expect(dialog.getByText(/escalate/)).toHaveCount(0);
    await expect(
      dialog.getByRole("button", { name: "Close Blender", exact: true }),
    ).toBeVisible();
    // The safety details are one line until asked for.
    const safety = dialog.locator(".safety-note");
    await expect(
      safety.getByText("including any hidden by filters", { exact: false }),
    ).toBeHidden();
    await dialog.locator(".impact-details summary").first().click();
    const list = dialog.locator(".confirmation-list");
    const show = dialog.getByRole("button", { name: "Show all 150" });
    const listBox = (await list.boundingBox())!;
    const showBox = (await show.boundingBox())!;
    expect(showBox.y + showBox.height).toBeLessThanOrEqual(
      listBox.y + listBox.height,
    );
    expect(await list.evaluate((node) => node.scrollTop)).toBe(0);
    await page.screenshot({
      path: `test-results/polish-confirm-single-${width}x${height}.png`,
    });
    await safety.locator("summary").click();
    await expect(
      safety.getByText("including any hidden by filters", { exact: false }),
    ).toBeVisible();
    await expect(
      safety.getByText("does not force it", { exact: false }),
    ).toBeVisible();
  });

  test(`several targets are counted in title and button at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(
      (impact) => ((window as any).__impact = impact),
      blenderImpact,
    );
    await page.goto("/");
    const rows = page.getByRole("grid").getByRole("row");
    await rows.nth(1).click();
    await rows.nth(2).click({ modifiers: ["Shift"] });
    await rows.nth(3).click({ modifiers: ["Shift"] });
    await page.getByRole("button", { name: "Terminate…", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Close 3 processes?" });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByText("OFLH asks each program to close.", { exact: false }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Close 3 processes", exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await page.screenshot({
      path: `test-results/polish-confirm-multi-${width}x${height}.png`,
    });
  });
}

/** True when the element overflows and its scrollbar takes real width. */
const overflowsWithScrollbar = (node: Element) => {
  const element = node as HTMLElement;
  return (
    element.scrollHeight > element.clientHeight + 1 &&
    element.offsetWidth - element.clientWidth >= 6
  );
};

for (const [width, height] of [
  [800, 600],
  [860, 560],
]) {
  test.describe(`scroll affordance at ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test("the results table shows a slim scrollbar and fades only at the bottom", async ({
      page,
    }) => {
      await page.goto("/");
      const table = page.locator(".table-scroll").first();
      await expect(
        page.getByRole("grid").getByRole("row").nth(1),
      ).toBeVisible();
      expect(await table.evaluate(overflowsWithScrollbar)).toBe(true);
      await expect(table).toHaveAttribute("data-fade-bottom", "");
      await page.screenshot({
        path: `test-results/scroll-table-${width}x${height}.png`,
      });
      // The sticky header stays crisp.
      await table.evaluate((node) => (node.scrollTop = 400));
      await expect(table).not.toHaveAttribute("data-fade-top", /.*/);
      await table.evaluate((node) => (node.scrollTop = node.scrollHeight));
      await expect(table).not.toHaveAttribute("data-fade-bottom", /.*/);
    });

    test("long dialogs scroll their body while the title and buttons stay visible", async ({
      page,
    }) => {
      await page.addInitScript(() =>
        localStorage.setItem("oflh-font-size", "24"),
      );
      await page.goto("/");
      await page.getByRole("button", { name: "Donate", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Support OFLH" });
      const body = dialog.locator(".modal-body");
      expect(await body.evaluate(overflowsWithScrollbar)).toBe(true);
      await expect(body).toHaveAttribute("data-fade-bottom", "");
      await expect(
        dialog.getByRole("heading", { name: "Support OFLH" }),
      ).toBeInViewport();
      await expect(
        dialog.getByRole("button", { name: "Close dialog" }),
      ).toBeInViewport();
      await page.screenshot({
        path: `test-results/scroll-modal-${width}x${height}.png`,
      });
      await body.evaluate((node) => (node.scrollTop = 60));
      await expect(body).toHaveAttribute("data-fade-top", "");
      await body.evaluate((node) => (node.scrollTop = node.scrollHeight));
      await expect(body).not.toHaveAttribute("data-fade-bottom", /.*/);
    });

    test("dialog buttons outside the body never scroll away", async ({
      page,
    }) => {
      await page.addInitScript(
        (impact) => ((window as any).__impact = impact),
        manyWindows,
      );
      await page.goto("/");
      await page.getByRole("grid").getByRole("row").nth(1).click();
      await page
        .getByRole("button", { name: "Terminate…", exact: true })
        .click();
      const dialog = page.getByRole("dialog");
      await dialog.locator(".impact-details summary").first().click();
      const actions = dialog.locator(":scope > .modal-actions");
      await expect(actions).toBeInViewport({ ratio: 1 });
      await dialog.getByRole("button", { name: "Show all 150" }).click();
      await expect(actions).toBeInViewport({ ratio: 1 });
      await expect(
        dialog.getByRole("button", { name: "Cancel", exact: true }),
      ).toBeInViewport({ ratio: 1 });
      const box = (await dialog.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      await page.screenshot({
        path: `test-results/scroll-confirm-${width}x${height}.png`,
      });
    });

    test("the inspector and sidebar use the same affordance when they overflow", async ({
      page,
    }) => {
      await page.goto("/");
      await page.getByRole("grid").getByRole("row").nth(1).click();
      const inspector = page.locator(".inspector");
      await expect(inspector).toBeVisible();
      for (const region of [inspector, page.locator(".sidebar")]) {
        const overflows = await region.evaluate(
          (node) => node.scrollHeight > node.clientHeight + 1,
        );
        if (overflows) {
          expect(await region.evaluate(overflowsWithScrollbar)).toBe(true);
          await expect(region).toHaveAttribute("data-fade-bottom", "");
        } else {
          await expect(region).not.toHaveAttribute("data-fade-bottom", /.*/);
        }
      }
      expect(
        await inspector.evaluate(
          (node) => node.scrollHeight > node.clientHeight,
        ),
      ).toBe(true);
      await page.screenshot({
        path: `test-results/scroll-inspector-${width}x${height}.png`,
      });
    });

    test("fitting regions show no fades", async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 1000 });
      await page.goto("/");
      await page.getByRole("button", { name: "Donate", exact: true }).click();
      const body = page.getByRole("dialog").locator(".modal-body");
      const fits = await body.evaluate(
        (node) => node.scrollHeight <= node.clientHeight + 1,
      );
      expect(fits).toBe(true);
      await expect(body).not.toHaveAttribute("data-fade-bottom", /.*/);
      await expect(body).not.toHaveAttribute("data-fade-top", /.*/);
      expect(await body.evaluate(overflowsWithScrollbar)).toBe(false);
    });
  });
}

test.describe("compact header on short windows", () => {
  for (const [width, height] of [
    [860, 560],
    [800, 600],
  ]) {
    test(`at ${width}x${height} the table gets the room and key actions stay visible`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.goto("/");
      const grid = page.getByRole("grid");
      await grid.getByRole("row").nth(1).click();
      // Labels hidden by the compact layout stay the accessible names.
      for (const name of ["Column filters", "Fit all columns"])
        await expect(page.getByRole("button", { name })).toBeInViewport();
      const header = page.locator(".app-header");
      for (const control of [
        page.getByRole("button", { name: /^Refresh/ }),
        page.getByRole("button", { name: "Inspect", exact: true }),
        page.getByRole("button", { name: "Close inspection" }),
        page.getByRole("textbox", { name: "Target file or folder path" }),
        page.getByRole("textbox", { name: "Search loaded results" }),
        page.getByRole("button", { name: "Terminate…", exact: true }),
      ])
        await expect(control).toBeInViewport({ ratio: 1 });
      await expect(
        page.getByRole("heading", { level: 1, name: "Processes" }),
      ).toBeAttached();
      const gridBox = (await grid.boundingBox())!;
      const headerBox = (await header.boundingBox())!;
      const rows = await grid.evaluate(
        (node) =>
          [...node.querySelectorAll('[role="row"]')].filter((row) => {
            const box = row.getBoundingClientRect();
            const outer = node.getBoundingClientRect();
            return box.top >= outer.top && box.bottom <= outer.bottom;
          }).length - 1,
      );
      console.log(
        `header ${width}x${height}: app-header ${headerBox.height}px, grid top ${gridBox.y}px, ${rows} rows`,
      );
      await page.screenshot({
        path: `test-results/header-${process.env.OFLH_HEADER_BASELINE === "1" ? "before" : "after"}-${width}x${height}.png`,
      });
      if (process.env.OFLH_HEADER_BASELINE !== "1") {
        expect(headerBox.height).toBeLessThanOrEqual(46);
        expect(rows).toBeGreaterThanOrEqual(6);
      }
    });
  }
});

test("tall windows keep the full page header", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { level: 1, name: "Processes" }),
  ).toBeVisible();
  await expect(
    page.getByText("Processes referencing your target and its contents."),
  ).toBeVisible();
  await expect(
    page.locator(".search-toolbar .compact-label").first(),
  ).toBeVisible();
});

test.describe("process icons", () => {
  for (const [width, height] of [
    [860, 560],
    [1280, 800],
  ]) {
    test(`rows and the confirmation show app icons with a neutral fallback at ${width}x${height}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.goto("/");
      const grid = page.getByRole("grid");
      const blender = grid.getByRole("row").nth(1);
      await expect(blender.locator("img.app-icon")).toBeVisible();
      await expect(
        grid.getByRole("row").nth(3).locator(".app-icon-fallback"),
      ).toBeVisible();
      // Icons are decorative: the row's accessible text is unchanged.
      await expect(blender.locator("img.app-icon")).toHaveAttribute("alt", "");
      const calls = await page.evaluate(() =>
        (window as any).__testCalls.filter(
          (call: any) => call.command === "process_icon",
        ),
      );
      // Lazy: only rendered rows ask for an icon, each once.
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.length).toBeLessThan(80);
      expect(new Set(calls.map((call: any) => call.args.reference)).size).toBe(
        calls.length,
      );
      await page.screenshot({
        path: `test-results/icons-table-${width}x${height}.png`,
      });
      await blender.click();
      await grid
        .getByRole("row")
        .nth(3)
        .click({ modifiers: ["Shift"] });
      await page
        .getByRole("button", { name: "Terminate…", exact: true })
        .click();
      const dialog = page.getByRole("dialog");
      const targets = dialog.locator(".confirmation-target");
      await expect(targets.nth(0).locator("img.app-icon")).toBeVisible();
      await expect(targets.nth(1).locator(".app-icon-fallback")).toBeVisible();
      await page.screenshot({
        path: `test-results/icons-confirm-${width}x${height}.png`,
      });
    });
  }
});

test.describe("multi-user sessions", () => {
  const setup = async (
    page: import("@playwright/test").Page,
    fixture: { elevated: boolean; os?: string },
    columns = false,
  ) => {
    await page.addInitScript(
      ([value, show]) => {
        (window as any).__multiUser = value;
        if (show) {
          localStorage.setItem("oflh-optional-columns", "1");
          localStorage.setItem("oflh-hidden-columns", "[]");
        }
      },
      [fixture, columns] as const,
    );
    await page.goto("/");
  };
  const panel = (page: import("@playwright/test").Page) =>
    page.getByRole("complementary", { name: "Process details" });
  const calls = (page: import("@playwright/test").Page, command: string) =>
    page.evaluate(
      (name) =>
        (window as any).__testCalls.filter(
          (call: any) => call.command === name,
        ),
      command,
    );

  test("user and session columns stay hidden until chosen", async ({
    page,
  }) => {
    await setup(page, { elevated: true });
    const grid = page.getByRole("grid");
    await expect(
      grid.getByRole("columnheader", { name: /Process/ }),
    ).toBeVisible();
    await expect(grid.getByRole("columnheader", { name: "User" })).toHaveCount(
      0,
    );
    await expect(
      grid.getByRole("columnheader", { name: "Session" }),
    ).toHaveCount(0);
  });

  for (const [width, height] of [
    [860, 560],
    [1280, 800],
  ]) {
    test(`admin sees owner, session and can message and sign out at ${width}x${height}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await setup(page, { elevated: true }, true);
      const grid = page.getByRole("grid");
      await expect(
        grid.getByRole("columnheader", { name: "User" }),
      ).toBeVisible();
      const row = grid.getByRole("row").nth(2);
      await expect(row).toContainText("max.muster");
      await expect(row).toContainText("3 · RDP");
      await page.screenshot({
        path: `test-results/sessions-table-${width}x${height}.png`,
      });
      await row.click();
      const details = panel(page);
      await expect(details.locator(".owner-line")).toContainText(
        /max\.muster · Session 3 \(RDP\) · active since .+ · from LAPTOP-7/,
      );
      await expect(page.locator(".share-panel summary")).toContainText("2");
      await page.locator(".share-panel summary").click();
      await page.screenshot({
        path: `test-results/sessions-details-${width}x${height}.png`,
      });
      await page.locator(".share-panel summary").click();

      await details.getByRole("button", { name: "Send message…" }).click();
      const message = page.getByRole("dialog");
      await message.getByRole("textbox").fill("Server restarts at 18:00.");
      await message.getByRole("button", { name: "Send", exact: true }).click();
      await expect(page.getByText("Message sent to max.muster.")).toBeVisible();
      const sent = (await calls(page, "send_message"))[0].args.text;
      expect(sent).toContain("Server restarts at 18:00.");
      expect(sent).toContain("Application: node (PID 4001)");
      expect(sent).toContain("To: max.muster · Session 3 (RDP)");
      expect(sent).toContain("Inspected target: /workspace/project");

      await details.getByRole("button", { name: "Sign out user…" }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("Sign out max.muster?");
      await expect(dialog).not.toContainText("This is your own session.");
      await expect(dialog).toContainText(
        "Unsaved work of max.muster will be lost.",
      );
      await expect(dialog).toContainText(/Programs that will close \(\d+\)/);
      await expect(dialog).toContainText(/node\s*PID 4001/);
      await page.screenshot({
        path: `test-results/sessions-signout-${width}x${height}.png`,
      });
      // Nothing happens until the explicit, user-named button.
      expect(await calls(page, "sign_out")).toHaveLength(0);
      await dialog
        .getByRole("button", { name: "Sign out max.muster", exact: true })
        .click();
      await expect(
        page.getByText("max.muster is being signed out."),
      ).toBeVisible();
      expect((await calls(page, "sign_out"))[0].args.ticket).toBe(
        "sign-out-ticket",
      );
    });
  }

  test("termination confirmation names the other user's session", async ({
    page,
  }) => {
    await setup(page, { elevated: true });
    const grid = page.getByRole("grid");
    await grid.getByRole("row").nth(2).click();
    await page.getByRole("button", { name: "Terminate…", exact: true }).click();
    const target = page.getByRole("dialog").locator(".target-owner");
    await expect(target).toContainText("max.muster · Session 3 (RDP)");
    await page.screenshot({
      path: "test-results/sessions-confirm-860x560.png",
    });
  });

  test("without admin rights actions are disabled and explained", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 860, height: 560 });
    await setup(page, { elevated: false });
    await page.getByRole("grid").getByRole("row").nth(2).click();
    const details = panel(page);
    const signOut = details.getByRole("button", { name: /^Sign out user…/ });
    await expect(signOut).toBeDisabled();
    await expect(
      details.getByRole("button", { name: /^Send message…/ }),
    ).toBeDisabled();
    await expect(
      details.getByText("Requires administrator rights").first(),
    ).toBeVisible();
    await page.locator(".share-panel summary").click();
    await expect(
      page
        .locator(".share-panel")
        .getByRole("button", { name: /^Close open file/ })
        .first(),
    ).toBeDisabled();
    await page.screenshot({
      path: "test-results/sessions-nonadmin-860x560.png",
    });
    await page.locator(".share-panel summary").click();
    // The own session never needs elevation.
    await page.getByRole("grid").getByRole("row").nth(1).click();
    await expect(
      details.getByRole("button", { name: "Sign out user…" }),
    ).toBeEnabled();
    await expect(details.locator(".owner-line")).toContainText("your session");
  });

  test("closing a share file needs confirmation and refreshes the list", async ({
    page,
  }) => {
    await setup(page, { elevated: true });
    const shares = page.locator(".share-panel");
    await shares.locator("summary").click();
    await shares
      .getByRole("listitem")
      .filter({ hasText: "Q3-report.xlsx" })
      .getByRole("button", { name: "Close open file" })
      .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("anna.schmidt loses access");
    expect(await calls(page, "close_file")).toHaveLength(0);
    await dialog.getByRole("button", { name: "Close open file" }).click();
    await expect(
      page.getByText("Closed the file for anna.schmidt."),
    ).toBeVisible();
    await expect(shares.getByRole("listitem")).toHaveCount(1); // admin: no requirement row
    expect((await calls(page, "close_file"))[0].args.ticket).toBe(
      "close-ticket",
    );
  });

  test("linux without root offers sign-out only, disabled with a reason", async ({
    page,
  }) => {
    await setup(page, { elevated: false, os: "linux" });
    await page.getByRole("grid").getByRole("row").nth(2).click();
    const details = panel(page);
    await expect(
      details.getByRole("button", { name: /^Send message/ }),
    ).toHaveCount(0);
    await expect(
      details.getByRole("button", { name: /^Sign out user…/ }),
    ).toBeDisabled();
    await expect(details.getByText("Requires root")).toBeVisible();
    await expect(page.locator(".share-panel")).toHaveCount(0);
  });

  test("German labels use the informal voice", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("oflh-language", "de"));
    await setup(page, { elevated: false });
    await page.getByRole("grid").getByRole("row").nth(2).click();
    await expect(
      page.getByText("Erfordert Administratorrechte").first(),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^Benutzer abmelden…/ }),
    ).toBeDisabled();
  });
});

test("issue 153: column picker dismisses outside and on Escape", async ({
  page,
}) => {
  await page.goto("/");
  const picker = page.locator(".column-picker");
  await picker.locator("summary").click();
  await expect(picker).toHaveAttribute("open", "");
  await page.getByRole("textbox", { name: "Search loaded results" }).click();
  await expect(picker).not.toHaveAttribute("open");
  await picker.locator("summary").click();
  await page.keyboard.press("Escape");
  await expect(picker).not.toHaveAttribute("open");
  await expect(picker.locator("summary")).toBeFocused();
});

test("issue 153: selection toggles without selecting button text", async ({
  page,
}) => {
  await page.goto("/");
  const all = page.getByRole("button", { name: "Select all", exact: true });
  await expect(all).toBeEnabled();
  await all.click();
  const clear = page
    .getByRole("button", { name: "Deselect all", exact: true })
    .first();
  await expect(clear).toHaveAttribute("aria-pressed", "true");
  await clear.click();
  await expect(all).toHaveAttribute("aria-pressed", "false");
  await all.dblclick();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");
});

test("issue 153: sidebar resizes by pointer and keyboard and persists", async ({
  page,
}) => {
  await page.goto("/");
  const sidebar = page.getByRole("navigation", { name: "Workspace" });
  const separator = page.getByRole("separator", { name: "Resize sidebar" });
  const before = (await sidebar.boundingBox())!.width;
  const box = (await separator.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 100, box.y + box.height / 2);
  await page.mouse.up();
  await expect
    .poll(async () => (await sidebar.boundingBox())!.width)
    .toBe(before + 100);
  await separator.focus();
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(async () => (await sidebar.boundingBox())!.width)
    .toBe(before + 116);
  await page.reload();
  await expect
    .poll(async () => (await sidebar.boundingBox())!.width)
    .toBe(before + 116);
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(separator).toHaveCount(0);
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await expect
    .poll(async () => (await sidebar.boundingBox())!.width)
    .toBe(before + 116);
});

test("issue 153: settings popup escapes sidebar clipping", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const about = page.getByRole("menuitem", { name: "About OFLH" });
  await expect(about).toBeVisible();
  const hit = await about.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return element.contains(
      document.elementFromPoint(rect.right - 5, rect.top + rect.height / 2),
    );
  });
  expect(hit).toBe(true);
  await about.click();
  await expect(page.getByRole("dialog", { name: "About OFLH" })).toBeVisible();
});

test("a helper process closes through its app, or alone when asked", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() => {
    (window as any).__appOf = { name: "Example", pid: 3900 };
    (window as any).__terminationResults = [
      {
        pid: 4000,
        outcome: "exited",
        error: null,
        released: false,
        held_by: ["Example (PID 4100)"],
      },
    ];
  });
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await page.getByRole("button", { name: "Terminate…", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByText(
      "Part of Example (PID 3900). Closing it closes the whole app.",
    ),
  ).toBeVisible();
  await dialog
    .getByRole("button", { name: "Only end the helper process" })
    .click();
  await expect(dialog.getByText(/usually starts a new helper/)).toBeVisible();
  await expect(dialog.getByText(/^Part of Example/)).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "Close the whole app instead" }),
  ).toBeVisible();
  const prepares = await page.evaluate(() =>
    (window as any).__testCalls
      .filter((call: any) => call.command === "prepare")
      .map((call: any) => call.args.wholeApp),
  );
  expect(prepares).toEqual([true, false]);
  await dialog
    .getByRole("button", { name: /^Close (?!dialog|the whole)/ })
    .click();
  const results = page.getByRole("dialog");
  await expect(results.getByText("Process exited")).toBeVisible();
  await expect(results.getByText(/file is free|held again/i)).toHaveCount(0);
});

test("Check again re-scans the same target and shows the result list", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() => {
    (window as any).__appOf = { name: "Example", pid: 3900 };
    (window as any).__terminationResults = [
      { pid: 3900, outcome: "exited", error: null },
    ];
  });
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await page.getByRole("button", { name: "Terminate…", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /^Close (?!dialog)/ }).click();
  const results = page.getByRole("dialog");
  await expect(results.getByText("Process exited")).toBeVisible();
  await expect(results.getByText(/file is free|held again/i)).toHaveCount(0);
  const refreshesBefore = await page.evaluate(
    () =>
      (window as any).__testCalls.filter(
        (call: any) => call.command === "refresh",
      ).length,
  );
  await results.getByRole("button", { name: "Check again" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("grid")).toBeVisible();
  const refreshesAfter = await page.evaluate(
    () =>
      (window as any).__testCalls.filter(
        (call: any) => call.command === "refresh",
      ).length,
  );
  expect(refreshesAfter).toBe(refreshesBefore + 1);
});

test("issue 153: rejected window close offers confirmed force recovery", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() => {
    (window as any).__terminationResults = [
      {
        pid: 4000,
        outcome: "failed",
        error: {
          kind: "close_unavailable",
          message: "No window accepted a close request.",
          os_code: null,
        },
      },
    ];
  });
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await page.getByRole("button", { name: "Terminate…", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /^Close (?!dialog)/ }).click();
  await dialog
    .getByRole("button", { name: "Force terminate…", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeFocused();
  await expect(dialog.getByText("PID 4000")).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as any).__testCalls.filter(
          (call: any) => call.command === "terminate",
        ).length,
    ),
  ).toBe(1);
});

test("issue 153: post-termination scans settle late socket exits then stop", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: /^Ports 2/ }).click();
  await page.evaluate(() => {
    (window as any).__terminateSuccessfully = true;
    (window as any).__delayedPortExit = true;
  });
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await page.getByRole("button", { name: "Terminate…", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Close (?!dialog)/ })
    .click();
  await expect(page.getByText("Process exited", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "No matching local ports" }),
  ).toBeVisible();
  const refreshCount = () =>
    page.evaluate(
      () =>
        (window as any).__testCalls.filter(
          (call: any) => call.command === "refresh",
        ).length,
    );
  await expect.poll(refreshCount).toBe(3);
  await page.waitForTimeout(1500);
  expect(await refreshCount()).toBe(3);
});

test("wait has timeout, cancellation, free notification and no automatic follow-up", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__fileMatchFixture = true;
  });
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Wait until free", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await page
    .getByRole("region", { name: "Matching files", exact: true })
    .getByRole("button", { name: "Wait for file to become free", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Bestellbestätigung .pdf");
  await expect(dialog.getByLabel("Set a time limit")).not.toBeChecked();
  await dialog.getByLabel("Set a time limit").check();
  await dialog.getByLabel("Time limit in seconds").fill("30");
  await page.screenshot({
    path: documentationScreenshotPath("desktop-wait-options.png"),
  });
  await dialog.getByRole("button", { name: "Start waiting" }).click();
  const request = await page.evaluate(
    () =>
      (window as any).__testCalls.find(
        (call: any) => call.command === "wait_for_selection",
      ).args.request,
  );
  expect(request).toEqual({
    revision: 1,
    target: { kind: "file", reference: "1:0:0" },
    timeout_seconds: 30,
    delete_after: false,
  });
  expect(request.path).toBeUndefined();
  await expect(
    page.getByRole("textbox", { name: "Search loaded results" }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Refresh", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByText("Updating results…", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Waiting until the target is free"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByText("Waiting cancelled.")).toBeVisible();
  await page.evaluate(() => ((window as any).__emitWaitFree = true));
  await page.getByRole("button", { name: "Wait again" }).click();
  await expect(dialog.getByLabel("Set a time limit")).not.toBeChecked();
  await dialog.getByRole("button", { name: "Start waiting" }).click();
  await expect(page.getByText("The target is free.")).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as any).__testCalls.filter(
          (call: any) => call.command === "notify_wait_free",
        ).length,
    ),
  ).toBe(1);
  expect(
    await page.evaluate(
      () =>
        (window as any).__testCalls.find(
          (call: any) => call.command === "notify_wait_free",
        ).args,
    ),
  ).toMatchObject({
    title: "OFLH: Target is free",
    body: "No holders of this target remain.",
  });
  expect(
    await page.evaluate(
      () =>
        (window as any).__testCalls.filter(
          (call: any) => call.command === "wait_follow_up",
        ).length,
    ),
  ).toBe(0);
  await page.screenshot({
    path: documentationScreenshotPath("desktop-wait-free.png"),
  });
});

test("process waiting uses its captured lifetime and offers no file follow-up", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__fileMatchFixture = true;
    (window as any).__emitWaitFree = true;
  });
  await page.goto("/");
  await page
    .getByRole("grid")
    .getByRole("row")
    .nth(1)
    .click({ button: "right" });
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Wait for process exit", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("FixturePdfEditor (PID 4000)");
  await expect(dialog).toContainText(
    "Other processes may still be using its files.",
  );
  await expect(dialog.getByRole("combobox")).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeFocused();
  await dialog.getByRole("button", { name: "Start waiting" }).click();
  await expect(
    page.getByText("The selected process has exited.", { exact: true }),
  ).toBeVisible();
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(
    calls.find((call: any) => call.command === "wait_for_selection").args
      .request,
  ).toEqual({
    revision: 1,
    target: { kind: "process", key: "4000:18446744073709551615:0" },
    timeout_seconds: null,
    delete_after: false,
  });
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => (window as any).__testCalls)).filter(
          (call: any) => call.command === "notify_wait_free",
        ).length,
    )
    .toBe(1);
  expect(
    calls.some(
      (call: any) =>
        call.command === "terminate" || call.command === "wait_follow_up",
    ),
  ).toBe(false);
});

test("file waiting confirms destructive follow-ups and resets them for another selection", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__fileMatchFixture = true;
  });
  await page.goto("/");
  await page.getByRole("grid").getByRole("row").nth(1).click();
  const file = page.locator(".matching-file-list > li").first();
  await file
    .getByRole("button", { name: "Wait for file to become free" })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("After it becomes free").selectOption("delete");
  const start = dialog.getByRole("button", { name: "Start waiting" });
  await expect(start).toBeDisabled();
  await dialog
    .getByRole("checkbox", {
      name: "Permanently delete this target after a final free scan. A folder is deleted with everything in it; nothing goes to the trash.",
    })
    .check();
  await expect(start).toBeEnabled();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await page
    .locator(".matching-file-list > li")
    .nth(1)
    .getByRole("button", { name: "Wait for file to become free" })
    .click();
  await expect(dialog).toContainText("Bestellung-2.pdf");
  await expect(dialog.getByLabel("After it becomes free")).toHaveValue("none");
});

test("deleting a protected folder is refused before waiting starts", async ({
  page,
}) => {
  const dialog = await openFileWait(page, { __protectedDelete: true });
  await dialog.getByLabel("After it becomes free").selectOption("delete");
  await dialog.getByRole("checkbox", { name: /Permanently delete/ }).check();
  await dialog.getByRole("button", { name: "Start waiting" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "OFLH does not delete drive roots, home folders, or system folders. Choose a file or a folder inside them.",
  );
  await expect(page.getByLabel("Selected target wait")).toHaveCount(0);
});

async function openFileWait(
  page: import("@playwright/test").Page,
  flags: Record<string, unknown> = {},
) {
  await page.addInitScript((flags) => {
    Object.assign(window, { __fileMatchFixture: true }, flags);
  }, flags);
  await page.goto("/");
  await page.getByRole("grid").getByRole("row").nth(1).click();
  await page
    .locator(".matching-file-list > li")
    .first()
    .getByRole("button", { name: "Wait for file to become free" })
    .click();
  return page.getByRole("dialog");
}

test("move reviews the chosen folder and awaits the real result before announcing success", async ({
  page,
}) => {
  const dialog = await openFileWait(page, {
    __emitWaitFree: true,
    __holdWaitFollowUp: true,
  });
  await dialog.getByLabel("After it becomes free").selectOption("move");
  const start = dialog.getByRole("button", { name: "Start waiting" });
  await expect(start).toBeDisabled();
  await dialog
    .getByRole("button", { name: "Choose folder…", exact: true })
    .click();
  await expect(dialog.locator(".wait-destination")).toContainText(
    "/build/destination",
  );
  await expect(dialog.locator(".wait-result-preview")).toContainText(
    "/build/destination/Bestellbestätigung .pdf",
  );
  await dialog
    .getByRole("checkbox", {
      name: "Move this selected target after a final confirming free scan.",
    })
    .check();
  await expect(start).toBeEnabled();
  await start.click();
  const activity = page.getByRole("region", { name: "Selected target wait" });
  await expect(activity).toContainText("Completing the selected action…");
  await expect(activity).not.toContainText("Moved to the selected folder.");
  expect(
    await page.evaluate(() => (window as any).__revealedWaitPaths ?? []),
  ).toEqual([]);
  await page.evaluate(() => (window as any).__releaseWaitFollowUp());
  await expect(activity).toContainText("Moved to the selected folder.");
  await expect(
    activity.getByRole("button", { name: "Wait again" }),
  ).toHaveCount(0);
  await expect(activity).toContainText(
    "/build/destination/Bestellbestätigung .pdf",
  );
  expect(
    await page.evaluate(() => (window as any).__revealedWaitPaths),
  ).toEqual(["/build/destination/Bestellbestätigung .pdf"]);
  const calls = await page.evaluate(() => (window as any).__testCalls);
  const action = calls.find((call: any) => call.command === "wait_follow_up");
  expect(action.args.destination).toBe("folder-1");
  expect(action.args.newName).toBeNull();
  expect(action.args.waitId).toBe(1);
  expect(
    calls.filter((call: any) => call.command === "wait_follow_up"),
  ).toHaveLength(1);
  expect(calls.some((call: any) => call.command === "notify_wait_free")).toBe(
    false,
  );
});

test("folder cancellation preserves the reviewed folder and a new choice resets confirmation", async ({
  page,
}) => {
  const dialog = await openFileWait(page, {
    __waitFolders: [
      null,
      { display: "/build/destination", reference: "folder-1" },
      null,
      { display: "/build/other", reference: "folder-2" },
    ],
  });
  await dialog.getByLabel("After it becomes free").selectOption("move");
  await dialog
    .getByRole("button", { name: "Choose folder…", exact: true })
    .click();
  await expect(dialog).toContainText("Choose a folder before starting.");
  await expect(
    dialog.getByRole("button", { name: "Start waiting" }),
  ).toBeDisabled();
  await dialog
    .getByRole("button", { name: "Choose folder…", exact: true })
    .click();
  const confirm = dialog.getByRole("checkbox", {
    name: "Move this selected target after a final confirming free scan.",
  });
  await confirm.check();
  await dialog
    .getByRole("button", { name: "Change folder…", exact: true })
    .click();
  await expect(confirm).toBeChecked();
  await expect(dialog.locator(".wait-result-preview")).toContainText(
    "/build/destination/",
  );
  await dialog
    .getByRole("button", { name: "Change folder…", exact: true })
    .click();
  await expect(confirm).not.toBeChecked();
  await expect(dialog.locator(".wait-result-preview")).toContainText(
    "/build/other/",
  );
});

test("rename validates the name, reviews its path and reveals the returned result", async ({
  page,
}) => {
  const dialog = await openFileWait(page, { __emitWaitFree: true });
  await dialog.getByLabel("After it becomes free").selectOption("rename");
  const name = dialog.getByRole("textbox", { name: "New name", exact: true });
  const start = dialog.getByRole("button", { name: "Start waiting" });
  for (const invalid of ["../escape.pdf", "NUL.pdf", "bad?.pdf"]) {
    await name.fill(invalid);
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await expect(start).toBeDisabled();
  }
  await name.fill("Bestellbestätigung .pdf");
  await expect(name).toHaveAttribute("aria-invalid", "false");
  await expect(start).toBeDisabled();
  await name.fill("Bestätigung archiviert.pdf");
  await expect(dialog.locator(".wait-result-preview")).toContainText(
    "Bestätigung archiviert.pdf",
  );
  await dialog
    .getByRole("checkbox", {
      name: "Rename this selected target after a final confirming free scan.",
    })
    .check();
  await name.fill("Bestätigung fertig.pdf");
  await expect(start).toBeDisabled();
  await dialog
    .getByRole("checkbox", {
      name: "Rename this selected target after a final confirming free scan.",
    })
    .check();
  await start.click();
  const activity = page.getByRole("region", { name: "Selected target wait" });
  await expect(activity).toContainText("Renamed.");
  await expect(
    activity.getByRole("button", { name: "Wait again" }),
  ).toHaveCount(0);
  await expect(activity).toContainText(
    "/build/documents/Bestätigung fertig.pdf",
  );
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(
    calls.find((call: any) => call.command === "wait_follow_up").args.newName,
  ).toBe("Bestätigung fertig.pdf");
  expect(
    await page.evaluate(() => (window as any).__revealedWaitPaths),
  ).toEqual(["/build/documents/Bestätigung fertig.pdf"]);
});

test("rename keeps the original extension, copies the original name and previews the final name", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const written: string[] = [];
    (window as any).__copiedNames = written;
    const clipboard = navigator.clipboard ?? ({} as Clipboard);
    clipboard.writeText = async (text: string) => {
      written.push(text);
    };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: clipboard,
    });
  });
  const dialog = await openFileWait(page, { __emitWaitFree: true });
  await dialog.getByLabel("After it becomes free").selectOption("rename");
  const name = dialog.getByRole("textbox", { name: "New name", exact: true });
  await page.screenshot({
    path: documentationScreenshotPath("desktop-wait-rename-extension.png"),
  });
  await expect(name).toHaveValue("Bestellbestätigung .pdf");
  await expect(name).toBeFocused();
  expect(
    await name.evaluate((element: HTMLInputElement) => [
      element.selectionStart,
      element.selectionEnd,
    ]),
  ).toEqual([0, "Bestellbestätigung ".length]);
  await name.pressSequentially("Archiv");
  await expect(name).toHaveValue("Archiv.pdf");
  await expect(
    dialog.getByText("Resulting name", { exact: true }),
  ).toBeVisible();
  await expect(dialog.getByText("Archiv.pdf", { exact: true })).toBeVisible();
  await expect(dialog.locator(".wait-result-preview")).toContainText(
    "/long-folder/Archiv.pdf",
  );
  await name.fill("OhneEndung");
  await expect(
    dialog.getByText("OhneEndung.pdf", { exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByText("The original extension was kept.", { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: documentationScreenshotPath("desktop-wait-rename-extension-kept.png"),
  });
  await dialog
    .getByRole("button", { name: "Copy original name", exact: true })
    .click();
  expect(await page.evaluate(() => (window as any).__copiedNames)).toEqual([
    "Bestellbestätigung .pdf",
  ]);
  await expect(
    dialog.getByText("Original name copied.", { exact: true }),
  ).toBeVisible();
  await name.fill("Neu.docx");
  await expect(dialog.locator(".wait-result-preview")).toContainText(
    "Neu.docx",
  );
  await expect(
    dialog.getByText("The original extension was kept.", { exact: true }),
  ).toHaveCount(0);
  await dialog
    .getByRole("checkbox", {
      name: "Rename this selected target after a final confirming free scan.",
    })
    .check();
  await dialog.getByRole("button", { name: "Start waiting" }).click();
  await expect(
    page.getByRole("region", { name: "Selected target wait" }),
  ).toContainText("Renamed.");
  const calls = await page.evaluate(() => (window as any).__testCalls);
  expect(
    calls.find((call: any) => call.command === "wait_follow_up").args.newName,
  ).toBe("Neu.docx");
});

for (const failure of ["operation", "reveal"] as const) {
  test(`move distinguishes ${failure} failure from a completed move`, async ({
    page,
  }) => {
    const dialog = await openFileWait(page, {
      __emitWaitFree: true,
      __failWaitFollowUp: failure === "operation",
      __failWaitReveal: failure === "reveal",
    });
    await dialog.getByLabel("After it becomes free").selectOption("move");
    await dialog
      .getByRole("button", { name: "Choose folder…", exact: true })
      .click();
    await dialog
      .getByRole("checkbox", {
        name: "Move this selected target after a final confirming free scan.",
      })
      .check();
    await dialog.getByRole("button", { name: "Start waiting" }).click();
    const activity = page.getByRole("region", { name: "Selected target wait" });
    if (failure === "operation") {
      await expect(activity).toContainText("The follow-up failed.");
      await expect(activity).not.toContainText("Moved to the selected folder.");
    } else {
      await expect(activity).toContainText("Moved to the selected folder.");
      await expect(activity).toContainText(
        "The action succeeded, but the file manager could not open the result.",
      );
      await expect(activity).toContainText(
        "/build/destination/Bestellbestätigung .pdf",
      );
    }
    expect(
      await page.evaluate(() => (window as any).__revealedWaitPaths ?? []),
    ).toEqual([]);
  });
}

test("cancelled move waits do not run any follow-up", async ({ page }) => {
  const dialog = await openFileWait(page);
  await dialog.getByLabel("After it becomes free").selectOption("move");
  await dialog
    .getByRole("button", { name: "Choose folder…", exact: true })
    .click();
  await dialog
    .getByRole("checkbox", {
      name: "Move this selected target after a final confirming free scan.",
    })
    .check();
  await dialog.getByRole("button", { name: "Start waiting" }).click();
  await page
    .getByRole("region", { name: "Selected target wait" })
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await expect(
    page.getByText("Waiting cancelled.", { exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() =>
      (window as any).__testCalls.filter(
        (call: any) => call.command === "wait_follow_up",
      ),
    ),
  ).toEqual([]);
});

for (const [theme, scheme] of [
  ["light", "light"],
  ["rider", "dark"],
  ["vscode", "dark"],
  ["purple", "dark"],
  ["system", "light"],
  ["system", "dark"],
] as const) {
  for (const fontSize of [14, 24]) {
    test(`message and wait forms have readable colors without horizontal scrolling in ${theme}/${scheme} at ${fontSize}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 860, height: 560 });
      await page.emulateMedia({ colorScheme: scheme });
      await page.addInitScript(
        ({ theme, fontSize }) => {
          sessionStorage.setItem("theme-test-initialized", "1");
          localStorage.setItem("oflh-theme", theme);
          localStorage.setItem("oflh-font-size", String(fontSize));
          (window as any).__fileMatchFixture = true;
          (window as any).__multiUser = { elevated: true };
        },
        { theme, fontSize },
      );
      await page.goto("/");
      await expect(page.locator("html")).toHaveAttribute(
        "data-theme",
        theme === "system" ? (scheme === "dark" ? "vscode" : "light") : theme,
      );
      const readability = async (field: import("@playwright/test").Locator) =>
        field.evaluate((element) => {
          const style = getComputedStyle(element);
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 1;
          const context = canvas.getContext("2d")!;
          const luminance = (color: string) => {
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
            const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data]
              .slice(0, 3)
              .map((value) => {
                const channel = value / 255;
                return channel <= 0.04045
                  ? channel / 12.92
                  : ((channel + 0.055) / 1.055) ** 2.4;
              });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          };
          const contrast = (foreground: string, background: string) => {
            const [light, dark] = [
              luminance(foreground),
              luminance(background),
            ].sort((a, b) => b - a);
            return (light + 0.05) / (dark + 0.05);
          };
          return {
            text: contrast(style.color, style.backgroundColor),
            border: contrast(style.borderTopColor, style.backgroundColor),
            background: style.backgroundColor,
            outline: style.outlineColor,
          };
        });
      await page.getByRole("grid").getByRole("row").nth(1).click();
      await page
        .getByRole("button", { name: "Send message…", exact: true })
        .click();
      const dialog = page.getByRole("dialog");
      const note = dialog.getByRole("textbox", {
        name: "Message",
        exact: true,
      });
      await note.fill("Please save and close this file when convenient.");
      const messageColors = await readability(note);
      expect(messageColors.text).toBeGreaterThanOrEqual(4.5);
      expect(messageColors.border).toBeGreaterThanOrEqual(3);
      await expect(note).toHaveCSS("outline-width", "2px");
      await expect(dialog.locator(".session-message-context")).toContainText(
        "Bestellbestätigung .pdf",
      );
      const messageBody = await dialog
        .locator(".session-message-preview pre")
        .innerText();
      await expect(dialog.locator(".modal-body")).toHaveJSProperty(
        "scrollLeft",
        0,
      );
      expect(
        await dialog
          .locator(".modal-body")
          .evaluate(
            (element) => element.scrollWidth <= element.clientWidth + 1,
          ),
      ).toBe(true);
      const send = dialog.getByRole("button", { name: "Send", exact: true });
      await expect(send).toBeInViewport();
      await page.screenshot({
        path: `test-results/message-theme-${theme}-${scheme}-${fontSize}.png`,
      });
      await send.click();
      const sent = await page.evaluate(
        () =>
          (window as any).__testCalls.find(
            (call: any) => call.command === "send_message",
          ).args.text,
      );
      expect(sent).toBe(messageBody);
      expect(sent).toContain("Bestellbestätigung .pdf");
      expect(sent).toContain("FixturePdfEditor");
      await page
        .locator(".matching-file-list > li")
        .first()
        .getByRole("button", { name: "Wait for file to become free" })
        .click();
      await dialog.getByLabel("Set a time limit").check();
      const timeoutColors = await readability(
        dialog.getByLabel("Time limit in seconds"),
      );
      const followUpColors = await readability(
        dialog.getByLabel("After it becomes free"),
      );
      const selectLayout = await dialog
        .locator(".wait-select")
        .evaluate((element) => {
          const select = element.querySelector("select")!;
          const arrow = element.querySelector("svg")!;
          const box = select.getBoundingClientRect();
          const icon = arrow.getBoundingClientRect();
          return {
            inset: box.right - icon.right,
            textPadding: parseFloat(getComputedStyle(select).paddingRight),
            arrowWidth: icon.width,
            appearance: getComputedStyle(select).appearance,
            events: getComputedStyle(arrow).pointerEvents,
          };
        });
      expect(selectLayout.inset).toBeGreaterThanOrEqual(12);
      expect(selectLayout.textPadding).toBeGreaterThan(
        selectLayout.inset + selectLayout.arrowWidth,
      );
      expect(selectLayout.appearance).toBe("none");
      expect(selectLayout.events).toBe("none");
      for (const colors of [timeoutColors, followUpColors]) {
        expect(colors.text).toBeGreaterThanOrEqual(4.5);
        expect(colors.border).toBeGreaterThanOrEqual(3);
      }
      expect(
        await dialog
          .locator(".modal-body")
          .evaluate(
            (element) => element.scrollWidth <= element.clientWidth + 1,
          ),
      ).toBe(true);
      await expect(
        dialog.getByRole("button", { name: "Start waiting" }),
      ).toBeInViewport();
      await page.screenshot({
        path: `test-results/wait-theme-${theme}-${scheme}-${fontSize}.png`,
      });
      await dialog.getByLabel("After it becomes free").selectOption("move");
      await page.evaluate(() => {
        (window as any).__waitFolders = [
          {
            display: "/build/" + "long-destination/".repeat(12),
            reference: "long-folder",
          },
        ];
      });
      await dialog
        .getByRole("button", { name: "Choose folder…", exact: true })
        .click();
      await expect(dialog.locator(".wait-result-preview")).toContainText(
        "Bestellbestätigung .pdf",
      );
      expect(
        await dialog
          .locator(".modal-body")
          .evaluate(
            (element) => element.scrollWidth <= element.clientWidth + 1,
          ),
      ).toBe(true);
      await expect(
        dialog.getByRole("button", { name: "Start waiting" }),
      ).toBeInViewport();
      await page.screenshot({
        path: `test-results/wait-move-${theme}-${scheme}-${fontSize}.png`,
      });
      await dialog.getByLabel("After it becomes free").selectOption("rename");
      const newName = dialog.getByRole("textbox", {
        name: "New name",
        exact: true,
      });
      await newName.fill("Bestätigung archiviert.pdf");
      const nameColors = await readability(newName);
      expect(nameColors.text).toBeGreaterThanOrEqual(4.5);
      expect(nameColors.border).toBeGreaterThanOrEqual(3);
      expect(
        await dialog
          .locator(".modal-body")
          .evaluate(
            (element) => element.scrollWidth <= element.clientWidth + 1,
          ),
      ).toBe(true);
      await expect(
        dialog.getByRole("button", { name: "Start waiting" }),
      ).toBeInViewport();
      await page.screenshot({
        path: `test-results/wait-rename-${theme}-${scheme}-${fontSize}.png`,
      });
    });
  }
}

test("changing language in Settings stays on the page and swaps text without a reload", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Processes/ })).toBeVisible();
  await page.keyboard.press("Control+,");
  await expect(
    page.getByRole("heading", { name: "Settings", exact: true }),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");

  await page.evaluate(() => {
    const marker = document.createElement("div");
    marker.id = "language-switch-sentinel";
    marker.hidden = true;
    document.body.appendChild(marker);
    (window as any).__oflhLanguageSwitchSentinel = "alive";
  });
  await page.screenshot({
    path: "test-results/language-switch-settings-en.png",
  });

  const language = page.locator("#language");
  await language.selectOption("de").catch(() => {
    // A full reload can tear the page down before selectOption finishes.
  });
  // If the app reloads, the process view comes back; wait for either outcome.
  await Promise.race([
    page
      .getByRole("heading", { name: "Einstellungen", exact: true })
      .waitFor({ state: "visible" }),
    page
      .getByRole("heading", { name: "Settings", exact: true })
      .waitFor({ state: "hidden" }),
  ]).catch(() => {});
  await page.screenshot({
    path: "test-results/language-switch-after-change.png",
  });

  expect(
    await page.evaluate(() => (window as any).__oflhLanguageSwitchSentinel),
  ).toBe("alive");
  await expect(page.locator("#language-switch-sentinel")).toHaveCount(1);
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await expect(
    page.getByRole("heading", { name: "Einstellungen", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("EINSTELLUNGEN", { exact: true })).toBeVisible();
  await expect(language).toHaveValue("de");
  await expect(page.getByRole("button", { name: /^Prozesse/ })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("oflh-language"))).toBe(
    "de",
  );

  await language.selectOption("zh");
  await expect(page.locator("#language-switch-sentinel")).toHaveCount(1);
  await expect(page.locator("html")).toHaveAttribute("lang", "zh");
  await expect(
    page.getByRole("heading", { name: "设置", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => (window as any).__oflhLanguageSwitchSentinel),
  ).toBe("alive");

  await language.selectOption("system");
  await expect(page.locator("#language-switch-sentinel")).toHaveCount(1);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(
    page.getByRole("heading", { name: "Settings", exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("oflh-language"))).toBe(
    "system",
  );
});

test("typing in the target path does not render the grid", async ({ page }) => {
  await installRenderProbe(page);
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  const path = page.getByRole("textbox", {
    name: "Target file or folder path",
  });
  await path.click();
  const counts = await countRenders(page, async () => {
    await path.pressSequentially("/tmp/a", { delay: 30 });
  });
  // The probe must see the app render on each key, or "0" proves nothing.
  expect(updates(counts, "App"), "App renders while typing").toBeGreaterThan(0);
  expect(updates(counts, "Table"), "Table renders while typing").toBe(0);
  expect(updates(counts, "GridRow"), "rows render while typing").toBe(0);
  expect(updates(counts, "RowIcon"), "row icons render while typing").toBe(0);
});

test("selecting a row renders only the rows whose state changed", async ({
  page,
}) => {
  await installRenderProbe(page);
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  const grid = page.getByRole("grid");
  const visibleRows = await grid.locator(".data-row").count();
  expect(visibleRows).toBeGreaterThan(10);
  const counts = await countRenders(page, async () => {
    await grid
      .getByRole("row")
      .nth(3)
      .click({ position: { x: 300, y: 10 } });
    await expect(page.locator(".inspector")).toBeVisible();
  });
  // The clicked row changes (selected, focused, expanded). Nothing else may.
  expect(updates(counts, "RowIcon"), "row icons rendered").toBeLessThanOrEqual(
    3,
  );
  expect(updates(counts, "GridRow"), "rows rendered").toBeLessThanOrEqual(3);
});

test("scrolling does not re-render the rows that stay on screen", async ({
  page,
}) => {
  await installRenderProbe(page);
  await page.goto("/");
  await expect(page.getByText("1500 results", { exact: true })).toBeVisible();
  const scroller = page.locator("#results-grid");
  const counts = await countRenders(page, async () => {
    await scroller.hover();
    for (let step = 0; step < 6; step++) {
      await page.mouse.wheel(0, 90);
      await page.waitForTimeout(40);
    }
  });
  const entered = counts.mounts["RowIcon"] ?? 0;
  expect(entered, "rows entered").toBeGreaterThan(0);
  // A row that entered may update once when its icon arrives. A row that
  // stayed on screen must not render at all.
  expect(updates(counts, "GridRow"), "grid rows re-rendered").toBe(0);
  expect(
    updates(counts, "RowIcon"),
    "row icons re-rendered",
  ).toBeLessThanOrEqual(entered);
});

// Real pointer events matter: WebKit does not focus buttons on mouse down.
for (const action of [
  "Settings",
  "About OFLH",
  "Check for updates",
  "Themes",
]) {
  test(`gear pointer regression: ${action} survives mouse down and activates`, async ({
    page,
  }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const menu = page.getByRole("menu", { name: "Settings", exact: true });
    const item = menu.getByRole("menuitem", { name: action, exact: true });
    await item.hover();
    await page.mouse.down();
    // The menu must remain mounted until mouseup can deliver the click.
    await expect(menu).toBeVisible();
    await page.mouse.up();
    if (action === "Settings") {
      await expect(
        page.getByRole("heading", { name: "Settings", exact: true }),
      ).toBeVisible();
      await expect(page.locator("#language")).toBeVisible();
      await expect(page.getByRole("grid")).toHaveCount(0);
      await page.getByRole("button", { name: /^Processes/ }).click();
      await expect(
        page.getByRole("heading", { name: "Processes", exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("grid")).toBeVisible();
    } else if (action === "About OFLH") {
      await expect(
        page.getByRole("dialog", { name: "About OFLH" }),
      ).toBeVisible();
    } else if (action === "Check for updates") {
      await expect(page.locator(".update-toast")).toHaveText(
        /You’re up to date/,
      );
    } else {
      const dark = page.getByRole("menuitemradio", {
        name: "VS Code Dark",
        exact: true,
      });
      await dark.hover();
      await page.mouse.down();
      await expect(menu).toBeVisible();
      await page.mouse.up();
      await expect(page.locator("html")).toHaveAttribute(
        "data-theme",
        "vscode",
      );
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute(
        "data-theme",
        "vscode",
      );
    }
    await expect(menu).toHaveCount(0);
  });
}

test("gear pointer regression: dismissal and focus navigation remain available", async ({
  page,
}) => {
  await page.goto("/");
  const gear = page.getByRole("button", { name: "Settings", exact: true });
  const menu = page.getByRole("menu", { name: "Settings", exact: true });
  await gear.click();
  await gear.click();
  await expect(menu).toHaveCount(0);
  await gear.click();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(gear).toBeFocused();
  await gear.click();
  await page.getByRole("grid").click({ position: { x: 5, y: 5 } });
  await expect(menu).toHaveCount(0);
  await gear.click();
  await page
    .getByRole("button", { name: "Collapse sidebar", exact: true })
    .focus();
  await expect(menu).toHaveCount(0);
});
