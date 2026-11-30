import {
  ChevronDown,
  ExternalLink,
  Search,
  Square,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage, type DockerContainer } from "./api";
import { t } from "./i18n";
import { Modal } from "./Modal";
import "./DockerPanel.css";

export function DockerPanel({
  active,
  onContainerChanged,
  refreshGeneration,
}: {
  active: boolean;
  onContainerChanged: () => void;
  refreshGeneration: number;
}) {
  const [containers, setContainers] = useState<DockerContainer[] | null>(null);
  const [pending, setPending] = useState<DockerContainer | "prune" | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [changingContainer, setChangingContainer] = useState<string | null>(
    null,
  );
  const refreshed = useRef<number | null>(null);
  const [error, setError] = useState("");
  const loading = !containers && !error;
  const [reclaimed, setReclaimed] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [stateFilter, setStateFilter] = useState("");
  const stopped = containers?.filter(canPrune) ?? [];
  const estimate = total(stopped.map(({ writable_bytes }) => writable_bytes));
  const search = query.trim().toLowerCase();
  const visible = containers?.filter(
    (container) =>
      (!stateFilter || container.state === stateFilter) &&
      [
        container.name,
        container.image,
        container.id,
        stateLabel(container.state),
        ...container.ports.flatMap(
          ({ address, number, protocol, destination }) => [
            address,
            String(number),
            protocol,
            String(destination),
          ],
        ),
      ].some((value) => value.toLowerCase().includes(search)),
  );

  const refresh = useCallback(async () => {
    setBusy(true);
    setError("");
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

  useEffect(() => {
    if (!active) setPending(null);
  }, [active]);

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
        setChangingContainer(pending.id);
        await api.dockerSetRunning(pending.id, canStart(pending));
        onContainerChanged();
      }
      await refresh();
    } catch (failure) {
      setContainers(null);
      setError(errorMessage(failure));
      setBusy(false);
    } finally {
      setChangingContainer(null);
    }
  };

  return (
    <section
      className="content-page docker-page"
      hidden={!active}
      aria-busy={busy || loading}
    >
      <header className="docker-heading">
        <h1>Docker</h1>
        <button
          className="danger-text"
          disabled={busy || !stopped.length}
          onClick={() => setPending("prune")}
        >
          <Trash2 size={15} aria-hidden="true" /> {t("docker.k_prune")}
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      {reclaimed !== null && (
        <p role="status">
          {t("docker.k_reclaimed", { size: bytes(reclaimed) })}
        </p>
      )}
      {containers?.length === 0 && <p>{t("docker.k_empty")}</p>}
      {(loading || !!containers?.length) && (
        <div className="recent-toolbar">
          <label className="recent-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              disabled={loading}
              aria-label={t("docker.k_search")}
              placeholder={t("docker.k_search")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <div className="docker-state-filter">
            <select
              aria-label={t("docker.k_state")}
              value={stateFilter}
              disabled={loading}
              onChange={(event) => setStateFilter(event.target.value)}
            >
              <option value="">{t("docker.k_all_states")}</option>
              {[
                ...new Set([
                  ...(stateFilter ? [stateFilter] : []),
                  ...(containers?.map(({ state }) => state) ?? []),
                ]),
              ].map((state) => (
                <option key={state} value={state}>
                  {stateLabel(state)}
                </option>
              ))}
            </select>
            <ChevronDown size={16} aria-hidden="true" />
          </div>
        </div>
      )}
      {!!containers?.length && visible?.length === 0 && (
        <p>{t("docker.k_no_matches")}</p>
      )}
      {loading && (
        <div className="recent-list docker-skeleton">
          <span className="sr-only" role="status">
            {t("docker.k_loading")}
          </span>
          {[0, 1, 2, 3].map((row) => (
            <div className="docker-skeleton-row" aria-hidden="true" key={row}>
              <span />
              <span />
              <span />
              <span />
            </div>
          ))}
        </div>
      )}
      {!!visible?.length && (
        <div
          className="recent-list docker-table"
          role="region"
          aria-label={t("docker.k_container_list")}
          tabIndex={0}
        >
          <table>
            <thead>
              <tr>
                <th scope="col">{t("docker.k_container")}</th>
                <th scope="col">{t("docker.k_state")}</th>
                <th scope="col">{t("docker.k_host_ports")}</th>
                <th scope="col" className="docker-row-action">
                  {t("docker.k_action")}
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((container) => (
                <tr
                  key={container.id}
                  aria-busy={changingContainer === container.id || undefined}
                >
                  <th scope="row">
                    <details className="docker-container-details">
                      <summary>{container.name}</summary>
                      <div className="docker-container-meta">
                        <small className="muted">{container.image}</small>
                        <small className="muted">
                          <code title={container.id}>
                            {container.id.slice(0, 12)}
                          </code>
                        </small>
                        <small className="muted">
                          {t("docker.k_writable")} ·{" "}
                          {bytes(container.writable_bytes)}
                        </small>
                      </div>
                    </details>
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
                  <td className="docker-row-action">
                    {(canStart(container) || canStop(container)) && (
                      <button
                        className={
                          canStop(container) ? "danger-text" : undefined
                        }
                        disabled={busy}
                        onClick={() => setPending(container)}
                      >
                        {canStop(container) && (
                          <Square size={14} aria-hidden="true" />
                        )}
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
      {active && pending && (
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
