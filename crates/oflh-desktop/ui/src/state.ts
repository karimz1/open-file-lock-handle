import type { Row, Status } from "./api";

export function portOwnerLabel(row: Row): string {
  const publications = row.port?.docker;
  if (!publications?.length) return row.name;
  const containers = [...new Set(publications.map(({ name }) => name))];
  const docker = `Docker · ${containers.join(", ")}`;
  return row.port?.docker_only || !row.pid ? docker : `${row.name} · ${docker}`;
}

export const initialStatus: Status = {
  generation: 0,
  revision: 0,
  scanning: false,
  elapsed_ms: 0,
  last_scan_elapsed_ms: null,
  progress: {
    phase: "processes",
    processes: 0,
    resources: 0,
    files: 0,
    directories: 0,
  },
  target: "",
  processes: 0,
  ports: 0,
  usages: 0,
  wait: { waiting: false, elapsed_ms: 0, outcome: null, error: null },
  warnings: [],
  error: null,
  version: "",
  commit: "",
  build_url: "",
  pull_request_url: "",
};
// Completion may arrive before the command acknowledgment. Never resurrect a finished scan.
export function acceptStatus(current: Status, incoming: Status): Status {
  if (incoming.generation < current.generation) return current;
  if (
    incoming.generation === current.generation &&
    !current.scanning &&
    incoming.scanning
  )
    return current;
  if (
    incoming.generation === current.generation &&
    incoming.scanning &&
    current.scanning &&
    (incoming.elapsed_ms ?? 0) < (current.elapsed_ms ?? 0)
  )
    return current;
  if (
    current.wait.id !== undefined &&
    incoming.wait.id !== undefined &&
    (incoming.wait.id < current.wait.id ||
      (incoming.wait.id === current.wait.id &&
        current.wait.outcome &&
        incoming.wait.waiting))
  )
    return { ...incoming, wait: current.wait };
  return incoming;
}
export function selectKey(
  current: Set<string>,
  key: string,
  additive: boolean,
): Set<string> {
  if (!additive) return new Set([key]);
  const next = new Set(current);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}
export function memory(value: number | null): string {
  if (value === null) return "—";
  return `${(value / 1048576).toFixed(value < 10485760 ? 1 : 0)} MB`;
}

// Presentation only: native paths and action references remain untouched in Rust.
// Windows separators are recognized only for drive/UNC paths; backslashes are
// valid filename characters on Unix and must not be silently reinterpreted.
export function compactPath(path: string, target: string): string {
  const windows = /^[a-z]:[\\/]/i.test(path) || path.startsWith("\\\\");
  const normalize = (value: string) =>
    windows ? value.replaceAll("\\", "/") : value;
  const displayPath = normalize(path);
  const base = normalize(target).replace(/\/+$/, "");
  if (target && displayPath.startsWith(`${base}/`)) {
    return displayPath.slice(base.length + 1) || displayPath;
  }
  return displayPath.split("/").filter(Boolean).at(-1) || path;
}
