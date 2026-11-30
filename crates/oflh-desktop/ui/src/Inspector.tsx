import { useEffect, useRef, useState } from "react";
import {
  Copy,
  ExternalLink,
  Files,
  Hourglass,
  ChevronRight,
  CornerDownRight,
  ShieldAlert,
  Square,
  X,
} from "lucide-react";
import {
  type Details,
  type PathValue,
  type Row,
  type WaitSelection,
} from "./api";
import { memory } from "./state";
import { SessionPanel } from "./SessionPanel";
import { MatchingFiles } from "./MatchingFiles";
import { t, tValue, type MessageKey } from "./i18n";
// The last measured maximum width. A new Inspector starts from it, so the
// panel keeps its width instead of snapping while it measures its parent.
let lastMaximum = 720;
export function Inspector({
  details,
  availability,
  rowCurrent,
  row,
  close,
  copy,
  reveal,
  handles,
  ports,
  inspectFolder,
  terminateAncestor,
  terminateCurrent,
  revision,
  notify,
  report,
  target,
  onWait,
  onDockerStop,
  dockerStopDisabled,
  waitDisabled,
  revealMatches = null,
  onRevealed,
}: {
  onWait: (selection: WaitSelection) => void;
  onDockerStop: (reference: string) => void;
  dockerStopDisabled: boolean;
  waitDisabled: boolean;
  revealMatches?: object | null;
  onRevealed?: () => void;
  target: string;
  revision: number;
  notify: (message: string) => void;
  report: (failure: unknown) => void;
  details: Details;
  availability: "current" | "updating" | "switching" | "missing";
  rowCurrent: boolean;
  row: Row | null;
  close: () => void;
  copy: (field: string, reference?: string) => void;
  reveal: (reference: string) => void;
  handles: (preserveSearch?: boolean) => void;
  ports: () => void;
  inspectFolder: () => void;
  terminateAncestor: (key: string, force: boolean) => void;
  terminateCurrent: (force: boolean) => void;
}) {
  // While the next process loads, the previous details stay visible. They are
  // inert, so nothing can be activated, and they keep their normal look so a
  // fast answer does not flash disabled buttons.
  const switching = availability === "switching";
  const current = availability === "current" || switching;
  const panel = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(() => {
    try {
      const value = Number(localStorage.getItem("oflh-details-width"));
      return value >= 260 && value <= 720 ? value : 340;
    } catch {
      return 340;
    }
  });
  const [maximum, setMaximum] = useState(lastMaximum);
  const actualWidth = Math.min(width, maximum);
  const drag = useRef<{ x: number; width: number } | null>(null);
  useEffect(() => {
    const parent = panel.current?.parentElement;
    if (!parent) return;
    const observer = new ResizeObserver(() => {
      lastMaximum = Math.max(260, Math.min(720, parent.clientWidth - 280));
      setMaximum(lastMaximum);
    });
    observer.observe(parent);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem("oflh-details-width", String(width));
    } catch {
      /* Keep the session preference. */
    }
  }, [width]);
  useEffect(() => {
    if (!revealMatches || !row?.matching_files) return;
    const node = panel.current?.querySelector<HTMLElement>(".matching-files");
    if (!node) return;
    node.scrollIntoView({ block: "start", inline: "nearest" });
    node.focus({ preventScroll: true });
    onRevealed?.();
  }, [revealMatches, row?.matching_files, onRevealed]);
  const resize = (value: number) =>
    setWidth(Math.max(260, Math.min(maximum, value)));
  const [ancestorKey, setAncestorKey] = useState<string>(
    details.process.process_key,
  );
  const nodes = [...details.ancestors].reverse().concat({
    key: details.process.process_key,
    name: details.process.name,
    pid: details.process.pid,
    actionable: details.process.actionable,
  });
  const ancestor = nodes.find((item) => item.key === ancestorKey);
  const currentSelected = ancestorKey === details.process.process_key;
  const selectedPort = row?.port;
  const dockerPort = !!selectedPort?.docker?.length;
  const portDetails = selectedPort && (
    <section>
      <h4>{t("inspector.k_selected_port")}</h4>
      <p className="mono detail-path">{selectedPort.endpoint}</p>
      <p>
        {selectedPort.protocol}
        {selectedPort.state && ` · ${tValue(selectedPort.state)}`}
      </p>
      {selectedPort.docker?.map(({ name, container_port }) => (
        <p className="mono detail-path" key={`${name}:${container_port}`}>
          Docker · {name} · {selectedPort.number} → {container_port}/
          {selectedPort.protocol}
        </p>
      ))}
      {selectedPort.can_stop_docker && (
        <button
          className="danger-text"
          disabled={!current || !rowCurrent || dockerStopDisabled}
          onClick={() => onDockerStop(selectedPort.reference)}
        >
          <Square size={14} aria-hidden="true" />
          {t("termination.k_review_docker_stop")}
        </button>
      )}
      {selectedPort.docker?.length && !selectedPort.can_stop_docker ? (
        <p>{t("termination.k_stop_docker_in_manager")}</p>
      ) : null}
      {!selectedPort.docker_only && (
        <button
          disabled={!current || !rowCurrent || waitDisabled}
          onClick={() =>
            onWait({
              revision,
              target: { kind: "port", reference: selectedPort.reference },
              display: `Port ${selectedPort.number}`,
            })
          }
        >
          <Hourglass size={13} />
          {t("wait.k_port_action")}
        </button>
      )}
    </section>
  );
  const waitForFile = (value: PathValue) =>
    onWait({
      revision,
      target: { kind: "file", reference: value.reference },
      display: value.display,
    });
  const path = (
    label: MessageKey,
    value: PathValue,
    available = current,
    canWait = false,
  ) => (
    <section>
      <h4>{t(label)}</h4>
      <p className="detail-path mono">
        {value.display || t("common.k_unavailable_2c9c1f79")}
      </p>
      {value.display && (
        <div className="inline-actions">
          <button
            disabled={!available}
            onClick={() => copy("path", value.reference)}
          >
            <Copy size={13} />
            {t("selection.k_copy_path")}
          </button>
          <button disabled={!available} onClick={() => reveal(value.reference)}>
            <ExternalLink size={13} />
            {t("common.k_reveal")}
          </button>
          {canWait && (
            <button
              disabled={!available || waitDisabled}
              onClick={() => waitForFile(value)}
            >
              <Hourglass size={13} />
              {t("wait.k_file_action")}
            </button>
          )}
        </div>
      )}
    </section>
  );
  return (
    <div
      className="inspector-container"
      ref={panel}
      style={{ width: actualWidth }}
    >
      <div
        role="separator"
        aria-label={t("inspector.k_resize_process_details")}
        aria-orientation="vertical"
        aria-valuemin={260}
        aria-valuemax={maximum}
        aria-valuenow={actualWidth}
        tabIndex={0}
        className="panel-resizer"
        onDoubleClick={() => setWidth(340)}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          drag.current = { x: event.clientX, width: actualWidth };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (drag.current)
            resize(drag.current.width + drag.current.x - event.clientX);
        }}
        onPointerUp={(event) => {
          drag.current = null;
          if (event.currentTarget.hasPointerCapture(event.pointerId))
            event.currentTarget.releasePointerCapture(event.pointerId);
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            resize(actualWidth + (event.key === "ArrowLeft" ? 20 : -20));
          }
          if (event.key === "Home") {
            event.preventDefault();
            resize(260);
          }
          if (event.key === "End") {
            event.preventDefault();
            resize(maximum);
          }
        }}
      />
      <aside
        className="inspector"
        aria-label={t("inspector.k_process_details")}
        aria-busy={switching}
        inert={switching}
      >
        <header>
          <span className="eyebrow">
            {t("inspector.k_process_details_2d6f7b50")}
          </span>
          <button
            className="icon-button"
            aria-label={t("inspector.k_close_process_details")}
            onClick={close}
          >
            <X size={16} />
          </button>
        </header>
        {availability === "missing" && (
          <p className="hint detail-refresh-note" role="status">
            {t("inspection.k_captured_process_missing")}
          </p>
        )}
        <div className="detail-title">
          <div className="detail-icon">
            <Files size={22} />
          </div>
          <h2>{details.process.name || "(unnamed)"}</h2>
          <p className="mono muted">PID {details.process.pid}</p>
        </div>
        {row && !rowCurrent && (
          <p className="hint detail-refresh-note" role="status">
            {t("inspection.k_captured_observation")}
          </p>
        )}
        {dockerPort && portDetails}
        {row?.matching_files && (
          <MatchingFiles
            row={row}
            current={current && rowCurrent}
            copy={copy}
            reveal={reveal}
            showAll={() => handles(true)}
            onWait={waitForFile}
            waitDisabled={waitDisabled}
          />
        )}
        <div
          className="detail-navigation"
          aria-label={t("inspection.k_process_inspection_views")}
        >
          {details.process.actionable && (
            <button
              disabled={!current || waitDisabled}
              onClick={() =>
                onWait({
                  revision,
                  target: { kind: "process", key: details.process.process_key },
                  display: `${details.process.name} (PID ${details.process.pid})`,
                })
              }
            >
              <Hourglass size={14} />
              {t("wait.k_process_action")}
            </button>
          )}
          <button onClick={() => handles()}>
            <Files size={14} /> {t("inspector.k_matching_handles")}{" "}
            <span>{details.process.usages}</span>
            <ChevronRight size={14} />
          </button>
          <button onClick={ports}>
            {t("inspection.k_local_ports")} <span>{details.ports}</span>
            <ChevronRight size={14} />
          </button>
        </div>
        <section>
          <h4>{t("inspector.k_process_ancestry")}</h4>
          <p className="hint">
            {t("inspector.k_oldest_captured_parent_current_process_79d8937a")}
          </p>
          <ol
            className="ancestry"
            aria-label={t("inspector.k_process_ancestry")}
          >
            {nodes.map((node, index) => {
              const current = node.key === details.process.process_key;
              return (
                <li
                  key={node.key}
                  style={{ marginLeft: Math.min(index, 5) * 10 }}
                >
                  {index > 0 && (
                    <CornerDownRight
                      size={14}
                      className="ancestry-connector"
                      aria-hidden="true"
                    />
                  )}
                  <button
                    aria-pressed={ancestorKey === node.key}
                    className={current ? "current-process" : ""}
                    onClick={() => setAncestorKey(node.key)}
                  >
                    <span className="ancestry-name">
                      {node.name || t("common.k_unavailable")}
                      {current && <small>{t("app.k_current_process")}</small>}
                    </span>
                    <code>{node.pid}</code>
                    <ChevronRight size={14} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ol>
          {!details.ancestors.length && (
            <p className="hint">
              {t("inspector.k_no_parent_information_available")}
            </p>
          )}
          {ancestor && !dockerPort && (
            <div className="ancestor-actions">
              <p className="hint">
                {t("selection.k_selected_9a976fc2")}:{" "}
                <strong>{ancestor.name || t("common.k_unavailable")}</strong> ·
                PID {ancestor.pid}
              </p>
              {!currentSelected && (
                <p className="hint">
                  {t(
                    "termination.k_stopping_a_parent_may_close_its_childre_04c26acd",
                  )}
                </p>
              )}
              {ancestor.actionable ? (
                <div className="inline-actions">
                  <button
                    className="danger-text"
                    disabled={!current}
                    onClick={() =>
                      currentSelected
                        ? terminateCurrent(false)
                        : terminateAncestor(ancestor.key, false)
                    }
                  >
                    <Square size={14} aria-hidden="true" />
                    {currentSelected
                      ? t("termination.k_terminate_process")
                      : t("termination.k_terminate_parent")}
                  </button>
                  <button
                    className="danger-text force-action"
                    disabled={!current}
                    onClick={() =>
                      currentSelected
                        ? terminateCurrent(true)
                        : terminateAncestor(ancestor.key, true)
                    }
                  >
                    <ShieldAlert size={14} aria-hidden="true" />
                    {currentSelected
                      ? t("termination.k_force_terminate_process")
                      : t("termination.k_force_terminate_parent")}
                  </button>
                </div>
              ) : (
                <p className="hint">
                  {t("termination.k_protected_process_or_unavailable_identity")}
                </p>
              )}
            </div>
          )}
        </section>
        <div className="detail-metrics">
          <div>
            <span>{t("inspector.k_memory")}</span>
            <strong>{memory(details.process.memory)}</strong>
          </div>
          <div>
            <span>{t("inspector.k_cpu_total_capacity")}</span>
            <strong>
              {details.process.cpu === null
                ? t("common.k_unavailable_2c9c1f79")
                : `${details.process.cpu.toFixed(1)}%`}
            </strong>
          </div>
        </div>
        <section>
          <SessionPanel
            details={details}
            revision={revision}
            current={current}
            row={row}
            rowCurrent={rowCurrent}
            target={target}
            notify={notify}
            report={report}
          />
          <div className="inline-actions">
            <button disabled={!current} onClick={() => copy("pid")}>
              <Copy size={13} />
              {t("selection.k_copy_pid")}
            </button>
            <button disabled={!current} onClick={() => copy("name")}>
              <Copy size={13} />
              {t("selection.k_copy_name")}
            </button>
          </div>
        </section>
        {!dockerPort && portDetails}
        {row && !row.port && !row.matching_files && (
          <>
            {path(
              "inspector.k_selected_file_full_path",
              {
                display: row.path,
                reference: row.path_ref,
              },
              current && rowCurrent,
              true,
            )}
            <section>
              <h4>{t("inspector.k_file_observation")}</h4>
              <p>
                {tValue(row.relation)} · {tValue(row.access)}
              </p>
              {row.evidence_label && <p>{tValue(row.evidence_label)}</p>}
              {row.evidence && <p className="detail-path">{row.evidence}</p>}
              {row.deleted && (
                <p className="danger-text">{t("table.k_file_was_deleted")}</p>
              )}
            </section>
          </>
        )}
        {path("inspector.k_executable", details.executable)}
        {path("inspector.k_working_directory", details.cwd)}
        {details.can_inspect_folder && (
          <section>
            <button disabled={!current} onClick={inspectFolder}>
              {t("inspector.k_inspect_owner_folder")}
            </button>
          </section>
        )}
        <p className="hint detail-footnote">
          {t(
            availability === "updating" || switching
              ? "inspection.k_updating_details"
              : "inspector.k_matching_handles_are_target_observation_13c2ef67",
          )}
        </p>
      </aside>
    </div>
  );
}
