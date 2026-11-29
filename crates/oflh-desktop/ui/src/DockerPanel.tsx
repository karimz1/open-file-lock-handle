import { Activity, ExternalLink, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  errorMessage,
  type DockerContainer,
  type DockerStats,
} from "./api";
import { t } from "./i18n";
import { Modal } from "./Modal";
import "./DockerPanel.css";

export function DockerPanel({
  onContainerChanged,
  refreshGeneration,
}: {
  onContainerChanged: () => void;
  refreshGeneration: number;
}) {
  const [containers, setContainers] = useState<DockerContainer[] | null>(null);
  const [pending, setPending] = useState<DockerContainer | "prune" | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const refreshed = useRef<number | null>(null);
  const [error, setError] = useState("");
  const [reclaimed, setReclaimed] = useState<number | null>(null);
  const [samples, setSamples] = useState<Record<string, DockerStats> | null>(
    null,
  );
  const running = containers?.filter(({ state }) => state === "running") ?? [];
  const stopped = containers?.filter(canPrune) ?? [];
  const estimate = total(stopped.map(({ writable_bytes }) => writable_bytes));
  const sampling = useRef<AbortController | null>(null);
  const totalCpu = total(running.map(({ id }) => samples?.[id]?.cpu_percent));
  const totalMemory = total(
    running.map(({ id }) => samples?.[id]?.memory_bytes),
  );

  const refresh = useCallback(async () => {
    setBusy(true);
    setError("");
    setSamples(null);
    try {
      setContainers(await api.dockerContainers());
    } catch (failure) {
      setContainers(null);
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!busy && refreshed.current !== refreshGeneration) {
      refreshed.current = refreshGeneration;
      void refresh();
    }
  }, [busy, refresh, refreshGeneration]);
  useEffect(() => () => sampling.current?.abort(), []);

  const sample = async () => {
    setBusy(true);
    setError("");
    const controller = new AbortController();
    sampling.current = controller;
    const next: Record<string, DockerStats> = {};
    // Avoid opening an unbounded number of concurrent streams on the engine.
    for (let index = 0; index < running.length; index += 4) {
      await Promise.all(
        running.slice(index, index + 4).map(async ({ id }) => {
          try {
            next[id] = await api.dockerStats(id);
          } catch {
            // Containers can disappear during a sample. Keep the other readings.
          }
        }),
      );
      if (controller.signal.aborted) return;
    }
    sampling.current = null;
    setSamples(next);
    if (
      running.some(
        ({ id }) =>
          next[id]?.cpu_percent == null || next[id]?.memory_bytes == null,
      )
    )
      setError(t("docker.k_partial_stats"));
    setBusy(false);
  };

  const confirm = async () => {
    if (!pending || busy) return;
    setPending(null);
    setBusy(true);
    setError("");
    setReclaimed(null);
    try {
      if (pending === "prune") {
        setReclaimed(await api.dockerPruneStopped());
      } else {
        await api.dockerSetRunning(pending.id, canStart(pending));
        onContainerChanged();
      }
    } catch (failure) {
      setContainers(null);
      setError(errorMessage(failure));
      setBusy(false);
      return;
    }
    await refresh();
  };

  return (
    <section className="content-page docker-page" aria-busy={busy}>
      <h1>Docker</h1>
      {!!containers?.length && (
        <p className="docker-summary">
          {t("docker.k_inventory", {
            running: running.length,
            total: containers.length,
            size: bytes(
              total(containers.map(({ writable_bytes }) => writable_bytes)),
            ),
          })}
        </p>
      )}
      <div className="docker-actions">
        <button
          className="danger-text"
          disabled={busy || !stopped.length}
          onClick={() => setPending("prune")}
        >
          <Trash2 size={15} aria-hidden="true" /> {t("docker.k_prune")}
        </button>
        <button
          disabled={busy || !running.length}
          onClick={() => void sample()}
        >
          <Activity size={15} aria-hidden="true" /> {t("docker.k_sample")}
        </button>
      </div>
      {samples && (
        <p role="status">
          {t("docker.k_totals", {
            cpu: cpu(totalCpu),
            memory: bytes(totalMemory),
          })}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {reclaimed !== null && (
        <p role="status">
          {t("docker.k_reclaimed", { size: bytes(reclaimed) })}
        </p>
      )}
      {busy && !containers && <p role="status">{t("docker.k_loading")}</p>}
      {containers?.length === 0 && <p>{t("docker.k_empty")}</p>}
      {!!containers?.length && (
        <div className="docker-table">
          <table>
            <thead>
              <tr>
                <th scope="col">{t("docker.k_container")}</th>
                <th scope="col">{t("docker.k_state")}</th>
                <th scope="col">{t("inspection.k_local_ports")}</th>
                <th scope="col">{t("docker.k_writable")}</th>
                <th scope="col">{t("docker.k_cpu")}</th>
                <th scope="col">RAM</th>
                <th scope="col" className="docker-row-action">
                  {t("docker.k_action")}
                </th>
              </tr>
            </thead>
            <tbody>
              {containers.map((container) => (
                <tr key={container.id}>
                  <th scope="row">
                    {container.name}
                    <small className="muted">{container.image}</small>
                    <small className="muted">
                      <code title={container.id}>
                        {container.id.slice(0, 12)}
                      </code>
                    </small>
                  </th>
                  <td>
                    <span className="docker-state" data-state={container.state}>
                      {stateLabel(container.state)}
                    </span>
                  </td>
                  <td>
                    <div className="docker-ports">
                      {container.ports.map(
                        ({ address, number, protocol, destination }) => {
                          const host = address.includes(":")
                            ? `[${address}]`
                            : address;
                          const label = `${host}:${number} → ${destination}/${protocol}`;
                          return protocol === "TCP" ? (
                            <button
                              key={label}
                              className="docker-port"
                              title={t("docker.k_open_port")}
                              onClick={() => {
                                void api
                                  .openDockerPort(address, number)
                                  .catch((failure) =>
                                    setError(errorMessage(failure)),
                                  );
                              }}
                            >
                              <code>{label}</code>
                              <ExternalLink size={12} aria-hidden="true" />
                            </button>
                          ) : (
                            <code key={label}>{label}</code>
                          );
                        },
                      )}
                      {!container.ports.length && "–"}
                    </div>
                  </td>
                  <td>{bytes(container.writable_bytes)}</td>
                  <td>{cpu(samples?.[container.id]?.cpu_percent ?? null)}</td>
                  <td>
                    {bytes(samples?.[container.id]?.memory_bytes ?? null)}
                  </td>
                  <td className="docker-row-action">
                    {(canStart(container) || canStop(container)) && (
                      <button
                        disabled={busy}
                        onClick={() => setPending(container)}
                      >
                        {t(
                          canStart(container)
                            ? "docker.k_start"
                            : "termination.k_stop_docker",
                        )}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pending && (
        <Modal
          title={
            pending === "prune"
              ? t("docker.k_prune")
              : t(
                  canStart(pending)
                    ? "docker.k_confirm_start"
                    : "termination.k_confirm_docker_stop",
                  { name: pending.name },
                )
          }
          danger={pending === "prune" || !canStart(pending)}
          close={() => setPending(null)}
        >
          <p>
            {pending === "prune"
              ? t("docker.k_prune_impact", {
                  count: stopped.length,
                  size: bytes(estimate),
                })
              : t(
                  canStart(pending)
                    ? "docker.k_start_impact"
                    : "termination.k_docker_stop_impact",
                )}
          </p>
          <div className="modal-actions">
            <button data-default-focus onClick={() => setPending(null)}>
              {t("common.k_cancel")}
            </button>
            <button
              className={
                pending === "prune" || !canStart(pending) ? "danger" : "primary"
              }
              onClick={() => void confirm()}
            >
              {t(
                pending === "prune"
                  ? "docker.k_prune"
                  : canStart(pending)
                    ? "docker.k_start"
                    : "termination.k_stop_docker",
              )}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}

const canStart = ({ state }: DockerContainer) =>
  state === "created" || state === "exited";
const canStop = ({ state }: DockerContainer) =>
  state === "running" || state === "restarting";
const canPrune = (container: DockerContainer) =>
  canStart(container) || container.state === "dead";

function total(values: (number | null | undefined)[]) {
  let sum = 0;
  for (const value of values) {
    if (value == null) return null;
    sum += value;
  }
  return sum;
}

function cpu(value: number | null) {
  return value === null ? "–" : `${value.toFixed(1)}%`;
}

function stateLabel(state: string) {
  switch (state) {
    case "running":
      return t("docker.k_running");
    case "exited":
      return t("docker.k_stopped");
    case "created":
      return t("docker.k_created");
    default:
      return state || "–";
  }
}

function bytes(value: number | null) {
  if (value === null) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}
