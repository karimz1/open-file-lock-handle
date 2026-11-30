import { SidebarResize, readSidebarWidth } from "./SidebarResize";
import { useScrollRegionFades } from "./ScrollArea";
import {
  confirmationText,
  confirmationValues,
  forceRecoveryTargets,
} from "./termination";
import { ImpactScrollArea, TerminationTarget } from "./TerminationImpact";
import {
  lazy,
  Suspense,
  useCallback,
  useMemo,
  useEffect,
  useRef,
  useState,
} from "react";
import { listen } from "@tauri-apps/api/event";
import {
  Activity,
  AppWindow,
  ChevronDown,
  Columns3,
  MoveHorizontal,
  SlidersHorizontal,
  Star,
  LoaderCircle,
  ArrowRight,
  Check,
  Copy,
  Coffee,
  CreditCard,
  ExternalLink,
  File,
  FileSearch,
  Files,
  FolderOpen,
  History,
  Keyboard,
  Maximize2,
  Minimize2,
  Network,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  ShieldAlert,
  Square,
  Info,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  api,
  errorMessage,
  type ActionResult,
  type Confirmation,
  type DockerStopConfirmation,
  type Details,
  type Failure,
  type Page,
  type Row,
  type Sort,
  type Status,
  type TableQuery,
  type ColumnFilters,
  type WaitSelection,
} from "./api";
import { acceptStatus, initialStatus, selectKey } from "./state";
import { readOpenMaximized, writeOpenMaximized } from "./windowStartup";
import { scanDuration } from "./scanDuration";
import { fileUsageNoticeKeys } from "./coverageNotice";
import { normalizeTypedPath } from "./targetPath";
import { TargetHelp } from "./TargetHelp";
import { Inspector } from "./Inspector";
import { DockerPanel } from "./DockerPanel";
import { useDebouncedValue } from "./useDebouncedValue";
import { useStableCallback } from "./useStableCallback";
import { Modal } from "./Modal";
import { SharePanel } from "./SharePanel";
import { readTheme, ThemePicker, useAppliedTheme } from "./Themes";
import { AutoRefresh } from "./AutoRefresh";
import {
  Table,
  fileColumns as fileColumnDefinitions,
  portColumns as portColumnDefinitions,
  type ColumnKey,
  type CachedPage,
} from "./Table";
import { ColumnFilterPanel } from "./ColumnFilters";
import { SettingsMenu } from "./SettingsMenu";
import { useUpdates } from "./useUpdates";
import { UpdateBanner } from "./UpdateBanner";
import { BackgroundInspection } from "./BackgroundInspection";
import { WaitUntilFree } from "./WaitUntilFree";
import { UpdateFeedback } from "./UpdateFeedback";
import {
  changeLocalePreference,
  isLocalePreference,
  languageOptions,
  t,
  tValue,
  useLocalePreference,
  type MessageKey,
} from "./i18n";

type View =
  "ports" | "processes" | "handles" | "history" | "settings" | "docker";
const AboutDialog = lazy(() =>
  import("./AboutDialog").then((module) => ({ default: module.AboutDialog })),
);
const columnKeys = new Set<ColumnKey>([
  "process",
  "pid",
  "user",
  "session",
  "path",
  "evidence",
  "memory",
  "cpu",
  "address",
  "port",
  "protocol",
]);
const filterLabels: Record<keyof ColumnFilters, MessageKey> = {
  name: "app.k_process",
  pid: "app.k_pid",
  path: "app.k_path",
  access: "inspector.k_access",
  cpu_min: "app.k_cpu_min",
  cpu_max: "app.k_cpu_max",
  memory_min: "inspector.k_memory_min",
  memory_max: "inspector.k_memory_max",
  evidence: "filters.k_evidence",
};
/** Columns that stay hidden until someone turns them on in the column picker. */
const optInColumns: ColumnKey[] = ["user", "session"];
/**
 * Renders a translated sentence whose {{name}} placeholder is the process
 * name in bold. Word order and prepositions stay in the locale catalogs.
 */
function ScopeSentence({ text, name }: { text: string; name: string }) {
  const [before, after = ""] = text.split("{{name}}");
  return (
    <>
      {before}
      <strong>{name}</strong>
      {after}
    </>
  );
}

function readHiddenColumns(): Set<ColumnKey> {
  const hidden = readSavedHiddenColumns();
  try {
    // Saved sets from before these columns existed keep them hidden too.
    if (localStorage.getItem("oflh-optional-columns") === null)
      optInColumns.forEach((column) => hidden.add(column));
  } catch {
    optInColumns.forEach((column) => hidden.add(column));
  }
  return hidden;
}
function readSavedHiddenColumns(): Set<ColumnKey> {
  try {
    const saved: unknown = JSON.parse(
      localStorage.getItem("oflh-hidden-columns") ?? "[]",
    );
    return new Set(
      Array.isArray(saved)
        ? saved.filter(
            (value: unknown): value is ColumnKey =>
              typeof value === "string" && columnKeys.has(value as ColumnKey),
          )
        : [],
    );
  } catch {
    return new Set();
  }
}
function formatFailureDetails(failure: unknown): string {
  if (failure instanceof Error) return failure.stack || failure.message;
  if (typeof failure === "object" && failure !== null) {
    const value = failure as { details?: unknown; stack?: unknown };
    if (typeof value.details === "string") return value.details;
    if (typeof value.stack === "string") return value.stack;
    try {
      return JSON.stringify(failure, null, 2);
    } catch {
      return String(failure);
    }
  }
  return String(failure);
}
export function App() {
  useScrollRegionFades();
  const localePreference = useLocalePreference();
  const updates = useUpdates();
  const [showAbout, setShowAbout] = useState(false);

  const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
  const chooseFileTitle = t("inspection.k_choose_a_file_to_scan_shortcut", {
    shortcut: `${modifier}+O`,
  });
  const chooseFolderTitle = t("inspection.k_choose_a_folder_to_scan_shortcut", {
    shortcut: `${modifier}+Shift+O`,
  });
  const shortcut = (keys: string) => (
    <kbd className="shortcut" aria-hidden="true">
      {modifier}
      {modifier === "Ctrl" ? "+" : ""}
      {keys}
    </kbd>
  );
  const [fontSize, setFontSize] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("oflh-font-size"));
      return saved >= 12 && saved <= 24 ? saved : 14;
    } catch {
      return 14;
    }
  });
  const [openMaximized, setOpenMaximized] = useState(() =>
    readOpenMaximized(localStorage),
  );
  const [autoReloadSeconds, setAutoReloadSeconds] = useState(0);
  useEffect(() => {
    api
      .systemInfo()
      .then((info) => setOs(info.os))
      .catch(() => {});
  }, []);

  useEffect(() => {
    document.documentElement.style.fontSize = `${fontSize}px`;
    try {
      localStorage.setItem("oflh-font-size", String(fontSize));
    } catch {
      /* Session setting remains usable. */
    }
  }, [fontSize]);
  // Font size already scales the whole interface (see the "Scalable controls"
  // rules in style.css), so zoom in/out just steps the same value.
  const zoomPercent = Math.round((fontSize / 14) * 100);
  const adjustZoom = (steps: number) =>
    setFontSize((current) => Math.min(24, Math.max(12, current + steps * 2)));
  useEffect(() => {
    try {
      localStorage.removeItem("oflh-auto-reload-seconds");
    } catch {
      // Automatic refresh remains session-only.
    }
  }, []);
  const [status, setStatus] = useState(initialStatus);
  const statusRef = useRef(initialStatus);
  const scanRequestPending = useRef(false);
  const [startingScan, setStartingScan] = useState(false);
  const [os, setOs] = useState("");

  const [closingInspection, setClosingInspection] = useState(false);
  const [awaitingResults, setAwaitingResults] = useState(false);
  const scanBusy = status.scanning || startingScan;
  const [backgroundScan, setBackgroundScan] = useState(false);
  const backgroundRevision = useRef(0);
  const [view, setView] = useState<View>("processes");
  const dockerVisited = useRef(false);
  const [dockerRefresh, setDockerRefresh] = useState(0);
  const [dockerAvailable, setDockerAvailable] = useState(false);
  const checkDocker = useCallback(() => {
    void api
      .dockerAvailable()
      .catch(() => false)
      .then((available) => {
        setDockerAvailable(available);
        if (!available)
          setView((current) => (current === "docker" ? "processes" : current));
      });
  }, []);
  useEffect(() => {
    checkDocker();
    window.addEventListener("focus", checkDocker);
    return () => window.removeEventListener("focus", checkDocker);
  }, [checkDocker]);
  const dropTarget = useRef<(request: number) => void>(() => {});
  const [gridRevision, setGridRevision] = useState(0);
  // A failed page ends presentation work without making stale rows actionable.
  // Permit a fresh scan to recover instead of leaving the reload barrier stuck.
  const [failedGridRevision, setFailedGridRevision] = useState<number | null>(
    null,
  );
  const gridFailed =
    failedGridRevision === status.revision && gridRevision !== status.revision;
  const gridReady =
    !["processes", "handles", "ports"].includes(view) ||
    gridRevision === status.revision ||
    gridFailed;
  const preparingRefresh = awaitingResults && !status.scanning && !gridReady;
  const inspectionLocked = scanBusy || closingInspection || preparingRefresh;
  const scanUnavailable = inspectionLocked || status.wait.waiting;
  useEffect(() => {
    if (!scanBusy && gridReady) setAwaitingResults(false);
  }, [scanBusy, gridReady]);
  const [path, setPath] = useState("");
  const [pathEdited, setPathEdited] = useState(false);
  const previousTarget = useRef("");
  const [fileQuery, setFileQuery] = useState("");
  const pageCache = useRef(new Map<string, CachedPage>());
  const [portQuery, setPortQuery] = useState("");
  const [portsPathOnly, setPortsPathOnly] = useState(false);
  const query = view === "ports" ? portQuery : fileQuery;
  const setQuery = view === "ports" ? setPortQuery : setFileQuery;
  const [sort, setSort] = useState<Sort>("relevance");
  const [descending, setDescending] = useState(false);
  const [fileColumns, setFileColumns] = useState<ColumnFilters>({});
  const [portColumns, setPortColumns] = useState<ColumnFilters>({});
  const [hiddenColumns, setHiddenColumns] = useState(readHiddenColumns);
  const tableColumns =
    view === "ports" ? portColumnDefinitions : fileColumnDefinitions;
  const toggleHiddenColumn = (column: ColumnKey) => {
    setHiddenColumns((current) => {
      const next = new Set(current);
      if (next.has(column)) next.delete(column);
      else next.add(column);
      try {
        localStorage.setItem("oflh-hidden-columns", JSON.stringify([...next]));
        localStorage.setItem("oflh-optional-columns", "1");
      } catch {
        // The current session can still use the changed column set.
      }
      return next;
    });
  };
  const columnPicker = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const picker = columnPicker.current;
      if (picker && !picker.contains(event.target as Node)) picker.open = false;
    };
    const escape = (event: KeyboardEvent) => {
      const picker = columnPicker.current;
      if (event.key === "Escape" && picker?.open) {
        event.stopPropagation();
        picker.open = false;
        picker.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, []);
  const [showColumns, setShowColumns] = useState(false);
  const [fitAllRequest, setFitAllRequest] = useState(0);
  const [columnsFitting, setColumnsFitting] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem("oflh-sidebar-collapsed") === "1";
    } catch {
      return false;
    }
  });
  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidth);
  const sidebarIsCollapsed = sidebarCollapsed || maximized;
  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed((current) => {
      const next = !current;
      try {
        localStorage.setItem("oflh-sidebar-collapsed", next ? "1" : "0");
      } catch {
        // The current session can still use the changed preference.
      }
      return next;
    });
  };
  const columns = view === "ports" ? portColumns : fileColumns;
  const setColumns = view === "ports" ? setPortColumns : setFileColumns;
  const activeColumnFilters = Object.entries(columns).flatMap(([key, value]) =>
    value !== undefined && value !== "" && value !== "any"
      ? [{ key, label: filterLabels[key as keyof ColumnFilters], value }]
      : [],
  );
  const columnCount = activeColumnFilters.length;
  useEffect(() => {
    if (columnCount > 0) setShowColumns(true);
  }, [columnCount]);
  const [locks, setLocks] = useState(false);
  const [scope, setScope] = useState<{ key: string; name: string } | null>(
    null,
  );
  const [selected, setSelected] = useState(new Set<string>());
  const [activeRow, setActiveRow] = useState<{
    row: Row;
    revision: number;
    queryKey: string;
  } | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  // A one-shot request to scroll the details panel to the matching files of
  // one process. The panel clears it once handled, so later row updates (for
  // example a new search) cannot move focus out of the search box again.
  const [revealRequest, setRevealRequest] = useState<{
    key: string;
  } | null>(null);
  const clearRevealRequest = useCallback(() => setRevealRequest(null), []);
  const [details, setDetails] = useState<Details | null>(null);
  const [detailsRevision, setDetailsRevision] = useState(0);
  const [detailsMissing, setDetailsMissing] = useState(false);
  const [context, setContext] = useState<Row | null>(null);
  const [waitSelection, setWaitSelection] = useState<WaitSelection | null>(
    null,
  );
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [dockerConfirmation, setDockerConfirmation] = useState<
    (DockerStopConfirmation & { processKey: string }) | null
  >(null);
  const [ancestorOwner, setAncestorOwner] = useState<string | null>(null);
  const [resultContext, setResultContext] = useState<{
    confirmation: Confirmation;
    ancestorOwner: string | null;
  } | null>(null);
  const [showSupport, setShowSupport] = useState(false);
  const [results, setResults] = useState<ActionResult[] | null>(null);
  const [acting, setActing] = useState(false);
  const [settlingRefreshes, setSettlingRefreshes] = useState(0);
  const settlingTarget = useRef<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [pendingDrop, setPendingDrop] = useState<number | null>(null);
  const [openingWindow, setOpeningWindow] = useState(false);
  const windowRequestPending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [errorDetails, setErrorDetails] = useState<string | null>(null);
  const [showErrorDetails, setShowErrorDetails] = useState(false);
  const [errorContext, setErrorContext] = useState(
    t("app.k_desktop_operation"),
  );
  const [toast, setToast] = useState("");
  const [total, setTotal] = useState(0);
  const [recent, setRecent] = useState<{ id: number; display: string }[]>([]);
  const [recentQuery, setRecentQuery] = useState("");
  const filteredRecent = recent.filter((target) =>
    target.display
      .toLocaleLowerCase()
      .includes(recentQuery.toLocaleLowerCase()),
  );
  const [initialTheme] = useState(readTheme);
  const [theme, setTheme] = useState(initialTheme.theme);
  const appliedTheme = useAppliedTheme(theme);
  const [showThemeWelcome, setShowThemeWelcome] = useState(
    initialTheme.firstUse,
  );
  const searchRef = useRef<HTMLInputElement>(null);
  const apply = useCallback((incoming: Status) => {
    if (
      incoming.scanning &&
      incoming.generation > statusRef.current.generation &&
      !scanRequestPending.current
    )
      setBackgroundScan(false);
    const accepted = acceptStatus(statusRef.current, incoming);
    if (accepted.scanning) setAwaitingResults(true);
    statusRef.current = accepted;
    setStatus(accepted);
  }, []);
  const report = useCallback(
    (failure: unknown, context: string = t("app.k_desktop_operation")) => {
      const message = errorMessage(failure);
      setError(
        context === t("app.k_desktop_operation")
          ? message
          : `${context}: ${message}`,
      );
      setErrorDetails(formatFailureDetails(failure));
      setShowErrorDetails(false);
      setErrorContext(context);
    },
    [],
  );
  useEffect(() => {
    if (!autoReloadSeconds || !status.revision || scanUnavailable || !gridReady)
      return;
    const interval = window.setInterval(() => {
      if (
        !statusRef.current.scanning &&
        !statusRef.current.wait.waiting &&
        !scanRequestPending.current &&
        !document.querySelector("dialog[open]") &&
        !confirmation &&
        !acting &&
        !pathEdited &&
        !showErrorDetails &&
        !context
      )
        runScan(() => api.refresh(), view, false, true);
    }, autoReloadSeconds * 1000);
    return () => window.clearInterval(interval);
  }, [
    acting,
    apply,
    autoReloadSeconds,
    gridReady,
    confirmation,
    context,
    pathEdited,
    report,
    showErrorDetails,
    status.revision,
    scanBusy,
    scanUnavailable,
    view,
  ]);
  // The box shows every key at once; the grid and Select all follow after a
  // short pause in typing instead of reloading on each character.
  const searchText = useDebouncedValue(query, query ? 180 : 0);
  const tableQuery: TableQuery = useMemo(
    () => ({
      columns,
      text: searchText,
      sort,
      descending,
      handles: view === "handles",
      locks_only: view !== "ports" && locks,
      ports: view === "ports",
      ports_path_only: !!status.target && portsPathOnly,
      offset: 0,
      limit: 200,
      process_key: scope?.key,
    }),
    [
      columns,
      searchText,
      sort,
      descending,
      view,
      locks,
      status.target,
      portsPathOnly,
      scope?.key,
    ],
  );
  const tableQueryKey = JSON.stringify(tableQuery);
  // The grid and its rows are memoized. Stable handlers keep a keystroke in the
  // target path or a click from rendering rows that did not change.
  const toggleRow = useStableCallback((row: Row, revision: number) => {
    const closing =
      focused === row.process_key && activeRow?.row.key === row.key;
    setActiveRow({
      row,
      revision,
      queryKey: tableQueryKey,
    });
    setFocused(closing ? null : row.process_key);
  });
  const selectRow = useStableCallback(
    (row: Row, additive: boolean, revision: number) => {
      setSelected((current) => selectKey(current, row.process_key, additive));
      setActiveRow({
        row,
        revision,
        queryKey: tableQueryKey,
      });
      setFocused(row.process_key);
    },
  );
  const openRow = useStableCallback((row: Row, revision: number) => {
    setActiveRow({
      row,
      revision,
      queryKey: tableQueryKey,
    });
    setFocused(row.process_key);
    if (row.matching_files) setRevealRequest({ key: row.process_key });
  });
  const contextRow = useStableCallback((row: Row, revision: number) => {
    if (status.scanning || revision !== status.revision) {
      setToast(
        t("inspection.k_wait_for_the_current_scan_to_finish_bef_20cd41dd"),
      );
      return;
    }
    setContext(row);
    setActiveRow({
      row,
      revision,
      queryKey: tableQueryKey,
    });
    setFocused(row.process_key);
  });
  const sortRows = useStableCallback((next: Sort) => changeSort(next));
  const acceptPage = useStableCallback((page: Page) => {
    setGridRevision(page.revision);
    setFailedGridRevision(null);
    setActiveRow((current) => {
      if (!current) return current;
      const row = page.rows.find(
        (row) =>
          row.key === current.row.key &&
          (row.matching_files || row.path === current.row.path) &&
          row.port?.endpoint === current.row.port?.endpoint,
      );
      return row
        ? {
            row,
            revision: page.revision,
            queryKey: tableQueryKey,
          }
        : current;
    });
  });
  const failPage = useStableCallback((failure: unknown, revision: number) => {
    if (revision !== statusRef.current.revision) return;
    setFailedGridRevision(revision);
    report(failure);
  });
  useEffect(() => setRevealRequest(null), [tableQueryKey]);
  useEffect(() => {
    let active = true;
    const subscriptions = [
      listen<Status>("scan-status", (event) => {
        if (active) apply(event.payload);
      }),
      listen<number>("target-drop-requested", (event) => {
        if (active) dropTarget.current(event.payload);
      }),
      listen("target-dropped", () => {
        // Explorer launches have already been accepted by the native service.
        if (active) {
          setView("processes");
          setScope(null);
        }
      }),
      listen<boolean>("drag-active", (event) => {
        if (active) setDragging(event.payload);
      }),
      listen<Failure>("desktop-error", (event) => {
        if (active) report(event.payload);
      }),
    ];
    Promise.all(subscriptions)
      .then(() => api.status())
      .then((value) => {
        if (active) apply(value);
      })
      .catch((failure) => {
        if (active) report(failure);
      });
    return () => {
      active = false;
      subscriptions.forEach((subscription) => {
        void subscription.then((unlisten) => unlisten()).catch(() => {});
      });
    };
  }, [apply, report]);
  useEffect(() => {
    if (status.target) {
      setPath(status.target);
      setPathEdited(false);
    }
    if (status.target !== previousTarget.current) {
      setSelected(new Set());
      setFocused(null);
      setScope(null);
      previousTarget.current = status.target;
    }
  }, [status.target]);
  useEffect(() => {
    if (status.error) report(status.error);
  }, [status.error, report]);
  useEffect(() => {
    let active = true;
    api
      .recent()
      .then((value) => {
        if (active) setRecent(value);
      })
      .catch(report);
    return () => {
      active = false;
    };
  }, [status.revision, report]);
  useEffect(() => {
    let active = true;
    // Keep showing the previous process's details until the next ones arrive.
    // The panel marks them busy and read-only; clearing them here would remove
    // the panel and make the grid jump to full width and back.
    setDetails((current) => (focused ? current : null));
    setDetailsMissing(false);
    if (focused)
      api
        .details(status.revision, focused)
        .then((value) => {
          if (active) {
            setDetailsRevision(status.revision);
            setDetails((current) =>
              current?.process.process_key === value.process.process_key
                ? { ...value, ancestors: current.ancestors }
                : value,
            );
          }
        })
        .catch((failure) => {
          if (active) {
            setDetailsMissing(true);
            // Never leave another process's details next to the new selection.
            setDetails((current) =>
              current?.process.process_key === focused ? current : null,
            );
            if ((failure as Failure)?.kind !== "identity_changed")
              report(failure);
          }
        });
    return () => {
      active = false;
    };
  }, [focused, status.revision, report]);
  useEffect(() => {
    document.documentElement.dataset.theme = appliedTheme;
    try {
      if (!showThemeWelcome) localStorage.setItem("oflh-theme", theme);
    } catch {
      /* Theme still applies for this session. */
    }
  }, [theme, appliedTheme, showThemeWelcome]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 2300);
    return () => clearTimeout(timer);
  }, [toast]);
  const runScan = (
    work: () => Promise<Status | null>,
    nextView: View = "processes",
    resetScope = true,
    background = false,
  ) => {
    if (
      statusRef.current.scanning ||
      statusRef.current.wait.waiting ||
      scanRequestPending.current ||
      (["processes", "handles", "ports"].includes(view) &&
        gridRevision !== statusRef.current.revision &&
        failedGridRevision !== statusRef.current.revision)
    )
      return;
    scanRequestPending.current = true;
    setAwaitingResults(true);
    setBackgroundScan(background);
    if (background) backgroundRevision.current = statusRef.current.revision;
    setStartingScan(true);
    setError(null);
    void work()
      .then((value) => {
        if (value) {
          apply(value);
          if (!background) setView(nextView);
          if (resetScope) setScope(null);
        }
      })
      .catch(report)
      .finally(() => {
        scanRequestPending.current = false;
        setStartingScan(false);
      });
  };
  const refresh = () => {
    if (view === "docker") {
      checkDocker();
      setDockerRefresh((generation) => generation + 1);
    } else {
      checkDocker();
      if (status.revision) runScan(() => api.refresh(), view, false);
    }
  };
  const closeInspection = () => {
    if (scanUnavailable || scanRequestPending.current || acting) return;
    scanRequestPending.current = true;
    setClosingInspection(true);
    void api
      .closeInspection()
      .then((value) => {
        apply(value);
        setView("processes");
        pageCache.current.clear();
        setPath("");
        setPathEdited(false);
        setSelected(new Set());
        setFocused(null);
        setActiveRow(null);
        setDetails(null);
        setScope(null);
        setFileQuery("");
        setPortQuery("");
        setFileColumns({});
        setPortColumns({});
        setPortsPathOnly(false);
        setLocks(false);
        setGridRevision(0);
        setAutoReloadSeconds(0);
        setBackgroundScan(false);
        setAwaitingResults(false);
        setTotal(0);
        setError(null);
      })
      .catch(report)
      .finally(() => {
        scanRequestPending.current = false;
        setClosingInspection(false);
      });
  };
  const openNewWindow = (request?: number) => {
    if (
      inspectionLocked ||
      statusRef.current.scanning ||
      scanRequestPending.current ||
      windowRequestPending.current ||
      acting
    )
      return;
    windowRequestPending.current = true;
    setOpeningWindow(true);
    void api
      .newWindow(request)
      .then(() => setPendingDrop(null))
      .catch((failure) => {
        setPendingDrop(null);
        report(failure, t("inspection.k_new_window"));
      })
      .finally(() => {
        windowRequestPending.current = false;
        setOpeningWindow(false);
      });
  };
  const dismissDrop = () => {
    if (!windowRequestPending.current) setPendingDrop(null);
  };
  dropTarget.current = (request) => {
    setDragging(false);
    if (
      view === "ports" ||
      statusRef.current.wait.waiting ||
      inspectionLocked ||
      scanRequestPending.current ||
      windowRequestPending.current ||
      document.querySelector("dialog[open]")
    )
      return;
    if (statusRef.current.target) setPendingDrop(request);
    else runScan(() => api.inspectDropped(request));
  };
  const openIssueReport = () => {
    const body = [
      t("app.k_what_happened"),
      `${t("app.k_oflh_reported")} ${error ?? t("diagnostics.k_an_operation_could_not_complete")}`,
      "",
      t("diagnostics.k_steps_to_reproduce"),
      t("inspection.k_1_open_oflh_desktop_and_inspect_a_file_or_folder"),
      t("app.k_2_right_click_a_process_row_or_open_its_details"),
      `${t("app.k_3_choose")} ${errorContext}.`,
      t("diagnostics.k_4_note_the_result_and_any_os_or_file_ma_9ec676ec"),
      "",
      t("diagnostics.k_diagnostics"),
      `${t("diagnostics.k_oflh_version")} ${status.version || t("app.k_unknown")}`,
      `${t("diagnostics.k_platform")} ${navigator.platform || t("app.k_unknown")}`,
      "```text",
      errorDetails ||
        error ||
        t("diagnostics.k_no_diagnostic_details_were_provided"),
      "```",
      "",
      t("diagnostics.k_please_review_this_draft_and_remove_any_3d3c9702"),
    ].join("\n");
    void api
      .openIssue(t("diagnostics.k_desktop_operation_could_not_complete"), body)
      .catch(report);
  };
  const copyErrorDetails = () => {
    const text =
      errorDetails ||
      error ||
      t("diagnostics.k_no_diagnostic_details_available");
    void api
      .copyDiagnostic(text)
      .then(() => setToast(t("selection.k_error_details_copied")))
      .catch(report);
  };
  const removeRecent = (id: number, entry?: HTMLElement | null) => {
    const drop = () =>
      setRecent((current) => current.filter((item) => item.id !== id));
    void api
      .removeRecent(id)
      .then(() => {
        if (
          !entry ||
          window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ) {
          drop();
          return;
        }
        // Close the gap over a moment instead of moving every entry below it
        // in one frame, then drop the entry from the list.
        entry.inert = true;
        entry.style.height = `${entry.offsetHeight}px`;
        void entry.offsetHeight;
        entry.classList.add("recent-leaving");
        entry.style.height = "0px";
        window.setTimeout(drop, 160);
      })
      .catch(report);
  };
  const clearRecent = () => {
    void api
      .clearRecent()
      .then(() => setRecent([]))
      .catch(report);
  };
  const copy = (field = "rows", reference?: string, keys = [...selected]) => {
    void api
      .copy(status.revision, keys, field, reference)
      .then(() =>
        setToast(
          field === "path"
            ? t("selection.k_path_copied")
            : field === "filename"
              ? t("selection.k_filename_copied")
              : t("selection.k_selection_copied"),
        ),
      )
      .catch(report);
  };
  const reveal = (reference: string, containing = false) => {
    const operation = containing
      ? t("app.k_open_containing_folder")
      : t("app.k_reveal_in_file_manager");
    void api
      .reveal(status.revision, reference, containing)
      .catch((failure) => report(failure, operation));
  };
  // Keys of every row matching the current filters. While the keys for a
  // new query load, the previous set stays on screen so Select all does not
  // blink disabled on every keystroke; a click then waits for the fresh set.
  const [matching, setMatching] = useState<{
    scope: string;
    query: string;
    keys: string[];
  } | null>(null);
  const matchingScope = `${view}:${status.revision}`;
  const keysScope = useRef("");
  const selectionQuery = JSON.stringify({
    view,
    revision: status.revision,
    query: { ...tableQuery, offset: 0, limit: 0 },
  });
  useEffect(() => {
    let live = true;
    if (!status.revision || !["processes", "handles", "ports"].includes(view)) {
      setMatching(null);
      return;
    }
    void api
      .keys(status.revision, JSON.parse(selectionQuery).query)
      .then((keys) => {
        if (live)
          setMatching({ scope: matchingScope, query: selectionQuery, keys });
        // A new filter in the same view closes details for a process that no
        // longer matches; the selection stays, since it may include
        // processes outside this view on purpose.
        if (keysScope.current === matchingScope)
          setFocused((current) =>
            current && !keys.includes(current) ? null : current,
          );
        keysScope.current = matchingScope;
      })
      .catch((failure) => {
        if (live) report(failure);
      });
    return () => {
      live = false;
    };
  }, [status.revision, view, selectionQuery, matchingScope, report]);
  // Only a new search text keeps the previous keys; another view or scan
  // starts empty as before.
  const matchingKeys = matching?.scope === matchingScope ? matching.keys : null;
  const allMatchingSelected =
    !!matchingKeys?.length && matchingKeys.every((key) => selected.has(key));
  const toggleAll = () => {
    const apply = (keys: string[]) =>
      setSelected((current) => {
        const next = new Set(current);
        const all = keys.length > 0 && keys.every((key) => current.has(key));
        for (const key of keys) {
          if (all) next.delete(key);
          else next.add(key);
        }
        return next;
      });
    if (matching?.query === selectionQuery) apply(matching.keys);
    else
      void api
        .keys(status.revision, JSON.parse(selectionQuery).query)
        .then(apply)
        .catch(report);
  };
  const selectAll = () => {
    void api
      .keys(status.revision, tableQuery)
      .then((keys) => setSelected(new Set(keys)))
      .catch(report);
  };
  const lastPrepare = useRef<{ force: boolean; keys: string[] } | null>(null);
  const prepare = (force: boolean, keys = [...selected], wholeApp = true) => {
    setContext(null);
    setAncestorOwner(null);
    setActing(true);
    lastPrepare.current = { force, keys };
    void api
      .prepare(status.revision, keys, force, wholeApp)
      .then((value) => {
        setActing(false);
        setConfirmation(value);
      })
      .catch(report)
      .finally(() => setActing(false));
  };
  const selectedDockerPort =
    view === "ports" &&
    activeRow?.revision === status.revision &&
    activeRow.queryKey === tableQueryKey &&
    selected.size === 1 &&
    selected.has(activeRow.row.process_key) &&
    activeRow.row.port?.docker?.length
      ? activeRow.row.port
      : null;

  const prepareDockerStop = (reference: string, processKey: string) => {
    setContext(null);
    setActing(true);
    void api
      .prepareDockerStop(status.revision, reference)
      .then((value) => {
        setActing(false);
        setDockerConfirmation({ ...value, processKey });
      })
      .catch((failure) => {
        setActing(false);
        report(failure);
      });
  };
  const dismissDockerStop = () => {
    if (acting) return;
    setDockerConfirmation(null);
    void api.dismiss().catch(report);
  };
  const stopDocker = () => {
    if (!dockerConfirmation || acting) return;
    const { ticket, processKey } = dockerConfirmation;
    setActing(true);
    void api
      .stopDocker(ticket)
      .then(() => {
        // This selection refers to the publication that was stopped. The
        // process behind it may still be alive and serve other ports.
        setSelected((current) => {
          if (!current.has(processKey)) return current;
          const next = new Set(current);
          next.delete(processKey);
          return next;
        });
        setFocused((current) => (current === processKey ? null : current));
        setActiveRow((current) =>
          current?.row.process_key === processKey ? null : current,
        );
        setDetails((current) =>
          current?.process.process_key === processKey ? null : current,
        );
        setToast(t("termination.k_docker_stopped"));
        runScan(api.refresh, "ports", false, true);
      })
      .catch(report)
      .finally(() => {
        setDockerConfirmation(null);
        setActing(false);
      });
  };
  const dismiss = () => {
    if (acting) return;
    setConfirmation(null);
    void api.dismiss().catch(report);
  };
  const chooseSupport = (destination: "coffee" | "sponsors" | "paypal") => {
    setShowSupport(false);
    void (
      destination === "coffee"
        ? api.donate()
        : destination === "paypal"
          ? api.openPaypal()
          : api.openSponsors()
    ).catch(report);
  };
  const terminate = () => {
    if (!confirmation || acting) return;
    setActing(true);
    setError(null);
    setFocused(null);
    setDetails(null);
    void api
      .terminate(confirmation.ticket)
      .then((value) => {
        setConfirmation(null);
        setResultContext({ confirmation, ancestorOwner });
        setResults(value);
        settlingTarget.current = statusRef.current.target;
        setSettlingRefreshes(
          value.some((result) => result.outcome === "exited") ? 2 : 0,
        );
        setSelected(new Set());
        runScan(() => api.refresh(), view, false);
      })
      .catch(report)
      .finally(() => setActing(false));
  };
  // Child processes and sockets can close shortly after the parent exits.
  // Two bounded rescans settle the grid; never infer exit or signal from them.
  useEffect(() => {
    if (settlingRefreshes && status.target !== settlingTarget.current) {
      setSettlingRefreshes(0);
      return;
    }
    if (
      !settlingRefreshes ||
      scanUnavailable ||
      !gridReady ||
      acting ||
      confirmation
    )
      return;
    const timer = window.setTimeout(() => {
      setSettlingRefreshes((left) => left - 1);
      runScan(() => api.refresh(), view, false, true);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [
    settlingRefreshes,
    scanUnavailable,
    gridReady,
    acting,
    confirmation,
    view,
    status.revision,
    status.target,
  ]);
  const recoveryTargets = forceRecoveryTargets(
    resultContext?.confirmation ?? null,
    results ?? [],
  );
  const adminRecovery =
    results?.some((result) => result.admin_recovery) &&
    !resultContext?.confirmation.elevated;
  const prepareAdminRecovery = () => {
    if (!resultContext || acting) return;
    setActing(true);
    void api
      .prepareElevated(resultContext.confirmation.ticket)
      .then((value) => {
        setActing(false);
        setResults(null);
        setConfirmation(value);
      })
      .catch(report)
      .finally(() => setActing(false));
  };
  const prepareForceRecovery = () => {
    if (!resultContext || acting || status.scanning || !recoveryTargets.length)
      return;
    setActing(true);
    const owner = resultContext.ancestorOwner;
    const request = owner
      ? api.prepareAncestor(owner, recoveryTargets[0].key, true)
      : api.prepare(
          status.revision,
          recoveryTargets.map((target) => target.key),
          true,
        );
    void request
      .then((value) => {
        // Enable Cancel before the confirmation mounts and chooses its default focus.
        setActing(false);
        setAncestorOwner(owner);
        setResults(null);
        setConfirmation(value);
      })
      .catch(report)
      .finally(() => setActing(false));
  };
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      const editing =
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement ||
        (event.target instanceof HTMLElement && event.target.isContentEditable);
      const command = event.metaKey || event.ctrlKey;
      if (
        view === "docker" &&
        (event.key === "F5" || (command && event.key.toLowerCase() === "r"))
      ) {
        event.preventDefault();
        refresh();
        return;
      }
      if (
        inspectionLocked &&
        (event.key === "F5" ||
          (command &&
            (/^[1-4]$/.test(event.key) ||
              ["r", "o", "n", ",", "tab"].includes(event.key.toLowerCase()) ||
              event.key === "Tab")) ||
          (!backgroundScan &&
            (event.key === "Escape" ||
              (command && ["a", "d", "f"].includes(event.key.toLowerCase())))))
      ) {
        event.preventDefault();
        return;
      }
      if (command && event.shiftKey && event.key.toLowerCase() === "n") {
        event.preventDefault();
        openNewWindow();
      } else if (command && event.key === ",") {
        event.preventDefault();
        changeView("settings");
      } else if (
        !editing &&
        command &&
        !event.shiftKey &&
        /^[1-4]$/.test(event.key)
      ) {
        event.preventDefault();
        changeView(
          (["processes", "handles", "ports", "history"] as const)[
            Number(event.key) - 1
          ],
        );
      } else if (!editing && event.ctrlKey && event.key === "Tab") {
        event.preventDefault();
        const views = (
          ["processes", "handles", "ports", "docker", "history"] as const
        ).filter((item) => item !== "docker" || dockerAvailable);
        const index = views.findIndex((item) => item === view);
        const next =
          index < 0
            ? event.shiftKey
              ? views.length - 1
              : 0
            : (index + (event.shiftKey ? -1 : 1) + views.length) % views.length;
        changeView(views[next]);
      } else if (
        !editing &&
        command &&
        event.shiftKey &&
        event.key.toLowerCase() === "d"
      ) {
        event.preventDefault();
        if (focused) setFocused(null);
        else if (selected.size) setFocused([...selected][0]);
      } else if (
        (command && event.key.toLowerCase() === "f") ||
        (!editing && !command && event.key === "/")
      ) {
        event.preventDefault();
        if (!inspecting) changeView("processes");
        requestAnimationFrame(() => {
          searchRef.current?.focus();
          searchRef.current?.select();
        });
      } else if (editing && event.key === "Escape") {
        (event.target as HTMLElement).blur();
      } else if (
        (command && event.key.toLowerCase() === "r") ||
        event.key === "F5"
      ) {
        event.preventDefault();
        refresh();
      } else if (command && event.key.toLowerCase() === "o") {
        event.preventDefault();
        runScan(() => api.choose(event.shiftKey));
      } else if (!editing && command && event.key.toLowerCase() === "b") {
        event.preventDefault();
        toggleSidebarCollapsed();
      } else if (command && (event.key === "+" || event.key === "=")) {
        event.preventDefault();
        adjustZoom(1);
      } else if (command && event.key === "-") {
        event.preventDefault();
        adjustZoom(-1);
      } else if (command && event.key === "0") {
        event.preventDefault();
        setFontSize(14);
      } else if (
        !editing &&
        command &&
        event.key.toLowerCase() === "a" &&
        (view === "processes" || view === "handles" || view === "ports")
      ) {
        event.preventDefault();
        selectAll();
      } else if (
        !editing &&
        command &&
        event.key.toLowerCase() === "c" &&
        selected.size
      ) {
        event.preventDefault();
        copy();
      } else if (!editing && event.key === "Escape") {
        if (maximized) setMaximized(false);
        else {
          setSelected(new Set());
          setFocused(null);
        }
      }
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  });
  const changeSort = (next: Sort) => {
    if (next === sort) setDescending(!descending);
    else {
      setSort(next);
      setDescending(false);
    }
  };
  const changeView = (next: View) => {
    if (next === "docker" && !dockerAvailable) return;
    if (
      inspectionLocked ||
      statusRef.current.scanning ||
      scanRequestPending.current
    )
      return;
    if (next === "docker" && view !== "docker") {
      if (dockerVisited.current)
        setDockerRefresh((generation) => generation + 1);
      dockerVisited.current = true;
    }
    setView(next);
    setScope(null);
    setSort("relevance");
    setDescending(false);
    if (next === "settings" || next === "history" || next === "docker")
      setMaximized(false);
    if (next === "ports" && !status.revision && !status.scanning)
      runScan(() => api.ports(), "ports");
  };
  const inspecting =
    view === "processes" || view === "handles" || view === "ports";
  return (
    <div
      className="app-shell"
      onContextMenu={(event) => event.preventDefault()}
    >
      <header className="app-header">
        <div className="brand">
          <span className="brand-symbol">
            <FileSearch size={22} />
          </span>
          <strong>OFLH</strong>
          <span className="brand-divider" />
          <span>{t("app.k_desktop")}</span>
          <span className="rc-badge">RC</span>
        </div>
        <div className="header-actions">
          <button
            className="new-window-button"
            aria-label={t("inspection.k_new_window")}
            disabled={inspectionLocked || openingWindow || acting}
            onClick={() => openNewWindow()}
            title={t("inspection.k_new_window_hint", {
              shortcut: `${modifier}+Shift+N`,
            })}
          >
            <AppWindow size={14} />
            <span>{t("inspection.k_new_window")}</span>
          </button>
          {status.revision > 0 && (
            <AutoRefresh
              value={autoReloadSeconds}
              onChange={setAutoReloadSeconds}
              disabled={scanUnavailable}
            />
          )}
          <button
            disabled={
              view !== "docker" && (!status.revision || scanUnavailable)
            }
            onClick={refresh}
            title={`${t("status.k_refresh")} (${modifier}+R ${t("common.k_or")} F5)`}
          >
            <RefreshCw size={14} />
            {t("status.k_refresh")}
            <kbd className="shortcut" aria-hidden="true">
              F5
            </kbd>
          </button>
        </div>
      </header>
      <div className={`app-body${maximized ? " grid-maximized" : ""}`}>
        <nav
          inert={inspectionLocked}
          aria-disabled={inspectionLocked}
          className={`sidebar${sidebarIsCollapsed ? " collapsed" : ""}`}
          style={
            sidebarIsCollapsed || sidebarWidth === null
              ? undefined
              : { width: sidebarWidth }
          }
          aria-label={t("navigation.k_workspace")}
        >
          {!maximized && (
            <button
              className="sidebar-toggle"
              aria-expanded={!sidebarCollapsed}
              title={
                sidebarCollapsed
                  ? t("navigation.k_expand_sidebar")
                  : t("navigation.k_collapse_sidebar")
              }
              onClick={toggleSidebarCollapsed}
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen size={16} />
              ) : (
                <PanelLeftClose size={16} />
              )}
              <span className="nav-label">
                {sidebarCollapsed
                  ? t("navigation.k_expand_sidebar")
                  : t("navigation.k_collapse_sidebar")}
              </span>
            </button>
          )}
          <div className="nav-section">
            {t("navigation.k_workspace_70398828")}
          </div>
          <button
            title={`${t("navigation.k_processes")} (${modifier}+1)`}
            className={view === "processes" ? "active" : ""}
            onClick={() => changeView("processes")}
          >
            <Activity size={17} />
            <span className="nav-label">{t("navigation.k_processes")}</span>
            <span className="nav-badge">{status.processes || ""}</span>
            {shortcut("1")}
          </button>
          <button
            title={`${t("status.k_file_usages")} (${modifier}+2)`}
            className={view === "handles" ? "active" : ""}
            onClick={() => changeView("handles")}
          >
            <Files size={17} />
            <span className="nav-label">{t("status.k_file_usages")}</span>
            <span className="nav-badge">{status.usages || ""}</span>
            {shortcut("2")}
          </button>
          <button
            title={`${t("navigation.k_ports")} (${modifier}+3)`}
            className={view === "ports" ? "active" : ""}
            onClick={() => changeView("ports")}
          >
            <Network size={17} />
            <span className="nav-label">{t("navigation.k_ports")}</span>
            <span className="nav-badge">{status.ports || ""}</span>
            {shortcut("3")}
          </button>
          {dockerAvailable && (
            <button
              title="Docker"
              className={view === "docker" ? "active" : ""}
              onClick={() => changeView("docker")}
            >
              <Package size={17} />
              <span className="nav-label">Docker</span>
            </button>
          )}
          <button
            title={`${t("history.k_recent_targets")} (${modifier}+4)`}
            className={view === "history" ? "active" : ""}
            onClick={() => changeView("history")}
          >
            <History size={17} />
            <span className="nav-label">{t("history.k_recent_targets")}</span>
            {shortcut("4")}
          </button>
          <div className="sidebar-rule" />
          <div className="nav-section">{t("inspection.k_inspect_target")}</div>
          <button
            title={t("inspection.k_open_file")}
            disabled={scanUnavailable}
            onClick={() => runScan(() => api.choose(false))}
          >
            <File size={16} />
            <span className="nav-label">{t("inspection.k_open_file")}</span>
          </button>
          <button
            title={t("inspection.k_open_folder")}
            disabled={scanUnavailable}
            onClick={() => runScan(() => api.choose(true))}
          >
            <FolderOpen size={17} />
            <span className="nav-label">{t("inspection.k_open_folder")}</span>
          </button>
          <div className="sidebar-bottom">
            <p>
              {t("app.k_know_what_s_using")}
              <br />
              {t("app.k_your_files")}
            </p>
            <SettingsMenu
              updates={updates}
              openAbout={() => setShowAbout(true)}
              theme={theme}
              appliedTheme={appliedTheme}
              onThemeChange={setTheme}
              active={view === "settings"}
              openSettings={() => changeView("settings")}
            />
          </div>
        </nav>
        {!sidebarIsCollapsed && (
          <SidebarResize width={sidebarWidth} onChange={setSidebarWidth} />
        )}
        <main
          inert={inspectionLocked && !backgroundScan}
          aria-busy={inspectionLocked}
        >
          {maximized && (
            <div className="maximize-banner" role="status">
              <Maximize2 size={14} />
              <span>{t("table.k_focus_mode_hint", { shortcut: "Esc" })}</span>
              <button onClick={() => setMaximized(false)}>
                {t("table.k_restore_layout")}
              </button>
            </div>
          )}
          {error && (
            <div className="error-banner" role="alert">
              <ShieldAlert size={17} />
              <div className="error-content">
                <div className="error-summary">
                  <strong>
                    {t("diagnostics.k_operation_could_not_complete")}
                  </strong>
                  <p>{error}</p>
                </div>
                <div className="error-actions">
                  <button
                    onClick={() => setShowErrorDetails((visible) => !visible)}
                    aria-expanded={showErrorDetails}
                  >
                    {showErrorDetails
                      ? t("common.k_hide_details")
                      : t("common.k_details")}
                  </button>
                  <button onClick={openIssueReport}>
                    <ExternalLink size={13} /> {t("diagnostics.k_open_issue")}
                  </button>
                  <span>
                    {t(
                      "diagnostics.k_review_the_draft_and_remove_private_pat_831914fd",
                    )}
                  </span>
                </div>
              </div>
              <button
                className="icon-button"
                aria-label={t("app.k_dismiss_error")}
                onClick={() => {
                  setError(null);
                  setErrorDetails(null);
                  setShowErrorDetails(false);
                }}
              >
                <X size={16} />
              </button>
            </div>
          )}
          {dockerAvailable && (
            <DockerPanel
              active={view === "docker"}
              refreshGeneration={dockerRefresh}
              onContainerChanged={() => {
                if (
                  status.revision &&
                  statusRef.current.revision === status.revision &&
                  !statusRef.current.scanning
                )
                  runScan(api.refresh, "ports", false, true);
              }}
            />
          )}
          {inspecting ? (
            <>
              {!maximized && (
                <div className="workspace-heading">
                  <div>
                    <div className="eyebrow">
                      {view === "ports"
                        ? t("inspection.k_network_inspection")
                        : t("inspection.k_file_inspection")}
                    </div>
                    <h1>
                      {view === "ports"
                        ? t("inspection.k_local_ports")
                        : view === "handles"
                          ? t("status.k_file_usages")
                          : t("navigation.k_processes")}
                    </h1>
                    <p>
                      {view === "ports"
                        ? t(
                            "inspector.k_find_local_tcp_listeners_bound_udp_sock_7d6edd16",
                          )
                        : status.target
                          ? t(
                              "inspection.k_processes_referencing_your_target_and_i_9e70e943",
                            )
                          : t(
                              "inspection.k_find_out_which_processes_are_using_a_fi_c1cc0eee",
                            )}
                    </p>
                  </div>
                </div>
              )}
              {!maximized && view !== "ports" && (
                <div className="target-area" inert={scanUnavailable}>
                  <form
                    className="target-bar"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const typed = normalizeTypedPath(path);
                      if (typed !== path) setPath(typed);
                      runScan(() =>
                        !pathEdited && status.target
                          ? api.refresh()
                          : api.inspect(typed),
                      );
                    }}
                  >
                    {status.target && (
                      <div
                        className="target-pickers"
                        role="group"
                        aria-label={t("inspection.k_choose_a_scan_target")}
                      >
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={t("inspection.k_choose_file")}
                          title={chooseFileTitle}
                          onClick={() => runScan(() => api.choose(false))}
                        >
                          <File size={16} />
                        </button>
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={t("inspection.k_choose_folder")}
                          title={chooseFolderTitle}
                          onClick={() => runScan(() => api.choose(true))}
                        >
                          <FolderOpen size={17} />
                        </button>
                      </div>
                    )}
                    <input
                      aria-label={t("inspection.k_target_file_or_folder_path")}
                      aria-describedby="target-path-description"
                      placeholder={t(
                        "inspection.k_type_paste_or_drop_a_file_or_folder_path",
                      )}
                      value={path}
                      onChange={(event) => {
                        setPath(event.target.value);
                        setPathEdited(true);
                      }}
                      spellCheck={false}
                    />
                    <TargetHelp />
                    <button type="submit" disabled={!normalizeTypedPath(path)}>
                      {t("inspection.k_inspect")}
                      <ArrowRight size={14} />
                    </button>
                    {status.target && (
                      <button
                        type="button"
                        title={t("inspection.k_close_inspection_hint")}
                        disabled={inspectionLocked || acting}
                        onClick={closeInspection}
                      >
                        <X size={14} /> {t("inspection.k_close_inspection")}
                      </button>
                    )}
                  </form>
                </div>
              )}
              {view !== "ports" && !status.target ? (
                <div className="welcome">
                  <div className="welcome-icon">
                    <FileSearch size={36} />
                  </div>
                  <h2>{t("inspection.k_drag_target_here")}</h2>
                  <p>
                    {t(
                      "inspection.k_drop_a_file_or_folder_anywhere_in_this_window",
                    )}
                    <br />
                    {t(
                      "inspection.k_oflh_will_find_the_processes_referencing_it",
                    )}
                  </p>
                  <div className="welcome-actions">
                    <button
                      className="primary"
                      title={chooseFileTitle}
                      onClick={() => runScan(() => api.choose(false))}
                    >
                      <File size={15} />
                      {t("inspection.k_choose_file")}
                    </button>
                    <button
                      title={chooseFolderTitle}
                      onClick={() => runScan(() => api.choose(true))}
                    >
                      <FolderOpen size={15} />
                      {t("inspection.k_choose_folder")}
                    </button>
                  </div>
                  <div className="welcome-note">
                    <ShieldAlert size={15} />
                    <span>
                      {t(
                        "inspection.k_open_files_do_not_necessarily_mean_locked_files",
                      )}
                      <br />
                      {t(
                        "filters.k_oflh_shows_lock_evidence_when_the_opera_adfdf7ef",
                      )}
                    </span>
                  </div>
                </div>
              ) : (
                <>
                  <div className="search-toolbar">
                    <div className="search-box">
                      <Search size={15} />
                      <input
                        ref={searchRef}
                        aria-label={t("search.k_search_loaded_results")}
                        title={t(
                          "search.k_search_shortcut_f_or_escape_returns_to_e2053cec",
                          { shortcut: modifier },
                        )}
                        placeholder={
                          view === "ports"
                            ? t("search.k_search_ports_e_g_80_port_8080_tcp")
                            : t("search.k_search_names_pids_paths")
                        }
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                      />
                      {!query && shortcut("F")}
                      {query && (
                        <button
                          className="icon-button"
                          aria-label={t("search.k_clear_search")}
                          onClick={() => setQuery("")}
                        >
                          <X size={13} />
                        </button>
                      )}
                    </div>
                    {view === "ports" ? (
                      <label className="checkbox-label">
                        <input
                          type="checkbox"
                          disabled={!status.target}
                          checked={!!status.target && portsPathOnly}
                          onChange={(event) =>
                            setPortsPathOnly(event.target.checked)
                          }
                        />
                        {t("inspection.k_target_processes_only")}
                      </label>
                    ) : (
                      <label className="checkbox-label">
                        <input
                          type="checkbox"
                          checked={locks}
                          onChange={(event) => setLocks(event.target.checked)}
                        />
                        {t("filters.k_lock_evidence_only")}
                      </label>
                    )}

                    <button
                      className="select-all"
                      onClick={toggleAll}
                      disabled={!matchingKeys?.length}
                      aria-pressed={allMatchingSelected}
                    >
                      {t(
                        allMatchingSelected
                          ? "selection.k_deselect_all"
                          : "selection.k_select_all",
                      )}
                    </button>
                    <details className="column-picker" ref={columnPicker}>
                      <summary>
                        <Columns3 size={14} />
                        <span className="compact-label">
                          {t("table.k_columns")}
                        </span>
                        <ChevronDown
                          size={12}
                          className="column-picker-caret"
                        />
                      </summary>
                      <div
                        className="column-picker-menu"
                        role="group"
                        aria-label={t("table.k_visible_columns")}
                      >
                        <span className="column-picker-heading">
                          {t("table.k_show_in_grid")}
                        </span>
                        {tableColumns.map((column) => (
                          <label key={column.key}>
                            <input
                              type="checkbox"
                              checked={!hiddenColumns.has(column.key)}
                              disabled={column.key === "process"}
                              onChange={() => toggleHiddenColumn(column.key)}
                            />
                            {t(column.label)}
                          </label>
                        ))}
                      </div>
                    </details>
                    <button
                      aria-expanded={showColumns}
                      disabled={columnCount > 0}
                      title={
                        columnCount > 0
                          ? t("filters.k_clear_applied_filters_before_closing")
                          : t("filters.k_open_column_filters")
                      }
                      onClick={() => setShowColumns((visible) => !visible)}
                    >
                      <SlidersHorizontal size={14} />
                      <span className="compact-label">
                        {t("filters.k_column_filters")}
                      </span>
                      {columnCount ? ` (${columnCount})` : ""}
                    </button>
                    <button
                      title={t("table.k_fit_all_columns_hint")}
                      aria-controls="results-grid"
                      disabled={status.scanning || columnsFitting}
                      onClick={() => setFitAllRequest((current) => current + 1)}
                    >
                      <MoveHorizontal size={14} />{" "}
                      <span className="compact-label">
                        {t("table.k_fit_all_columns")}
                      </span>
                    </button>
                    <span className="muted result-count">
                      {total} {t("app.k_results")}
                    </span>
                    <button
                      className="icon-button"
                      aria-pressed={maximized}
                      aria-label={
                        maximized
                          ? t("table.k_restore_layout")
                          : t("table.k_maximize_grid")
                      }
                      title={
                        maximized
                          ? t("table.k_restore_layout")
                          : t("table.k_maximize_grid")
                      }
                      onClick={() => setMaximized((value) => !value)}
                    >
                      {maximized ? (
                        <Minimize2 size={14} />
                      ) : (
                        <Maximize2 size={14} />
                      )}
                    </button>
                  </div>
                  {showColumns && (
                    <ColumnFilterPanel
                      key={view === "ports" ? "port-filters" : "file-filters"}
                      value={columns}
                      ports={view === "ports"}
                      apply={setColumns}
                      close={() => setShowColumns(false)}
                      canClose={columnCount === 0}
                    />
                  )}
                  {columnCount > 0 && (
                    <div
                      className="active-filter-banner"
                      role="status"
                      aria-label={t("filters.k_applied_column_filters")}
                    >
                      <strong>
                        <SlidersHorizontal size={14} />
                        {t("filters.k_filters_active")}
                      </strong>
                      <div className="active-filter-values">
                        {activeColumnFilters.map((filter) => (
                          <span key={filter.key}>
                            {t(filter.label)}: {String(filter.value)}
                          </span>
                        ))}
                      </div>
                      <button onClick={() => setColumns({})}>
                        <X size={13} />
                        {t("filters.k_clear_filters")}
                      </button>
                    </div>
                  )}
                  {query && view !== "ports" && (
                    <div className="search-explanation">
                      <div>
                        <div>
                          {t(
                            "filters.k_search_includes_full_paths_a_shared_fol_1d2d885e",
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                  {scope && (
                    <div className="scope-bar">
                      <ScopeSentence
                        text={t(
                          view === "ports"
                            ? "app.k_scope_ports"
                            : "app.k_scope_file_usages",
                        )}
                        name={scope.name}
                      />
                      <button onClick={() => setScope(null)}>
                        <X size={12} />
                        {t("filters.k_clear_process_filter")}
                      </button>
                    </div>
                  )}
                  {selected.size > 0 ? (
                    <div className="selection-toolbar">
                      <strong>
                        {selectedDockerPort
                          ? selectedDockerPort.docker
                              ?.map(({ name }) => name)
                              .join(", ")
                          : `${selected.size} ${t(
                              selected.size === 1
                                ? "app.k_process_c2e2d662"
                                : "navigation.k_processes_da2c4eba",
                            )} ${t("selection.k_selected")}`}
                      </strong>
                      {!selectedDockerPort && (
                        <span className="muted">
                          {t(
                            "selection.k_may_include_processes_outside_this_view",
                          )}
                        </span>
                      )}
                      <button onClick={() => copy()}>
                        <Copy size={13} />
                        {t("selection.k_copy")}
                      </button>
                      {selectedDockerPort ? (
                        selectedDockerPort.can_stop_docker && (
                          <button
                            className="danger-text"
                            disabled={acting || inspectionLocked}
                            onClick={() =>
                              prepareDockerStop(
                                selectedDockerPort.reference,
                                activeRow!.row.process_key,
                              )
                            }
                          >
                            <Square size={13} aria-hidden="true" />
                            {t("termination.k_review_docker_stop")}
                          </button>
                        )
                      ) : (
                        <>
                          <button
                            className="danger-text"
                            disabled={acting || inspectionLocked}
                            onClick={() => prepare(false)}
                          >
                            <Square size={13} aria-hidden="true" />
                            {t("termination.k_terminate")}
                          </button>
                          <button
                            className="danger-text force-action"
                            disabled={acting || inspectionLocked}
                            onClick={() => prepare(true)}
                          >
                            <ShieldAlert size={13} aria-hidden="true" />
                            {t("termination.k_force_terminate")}
                          </button>
                        </>
                      )}
                      <button
                        disabled={inspectionLocked}
                        onClick={() => setSelected(new Set())}
                      >
                        <X size={14} />
                        {t("selection.k_deselect_all")}
                      </button>
                    </div>
                  ) : (
                    <div className="selection-toolbar selection-hint">
                      {t(
                        "selection.k_click_a_row_to_inspect_use_the_panel_bu_1ffc65e8",
                      )}
                    </div>
                  )}
                  <div className="results-workspace">
                    <Table
                      pageCache={pageCache.current}
                      fitAllRequest={fitAllRequest}
                      onFittingChange={setColumnsFitting}
                      fontSize={fontSize}
                      target={status.target}
                      expandedKey={
                        focused && activeRow?.row.process_key === focused
                          ? activeRow.row.key
                          : null
                      }
                      onToggle={toggleRow}
                      revision={status.revision}
                      query={tableQuery}
                      hiddenColumns={hiddenColumns}
                      selected={selected}
                      focused={focused}
                      onSelect={selectRow}
                      onOpen={openRow}
                      onContext={contextRow}
                      onSort={sortRows}
                      onPage={acceptPage}
                      onTotal={setTotal}
                      onPageError={failPage}
                      onError={report}
                    />
                    {details && (
                      <Inspector
                        onWait={setWaitSelection}
                        onDockerStop={(reference) =>
                          prepareDockerStop(
                            reference,
                            details.process.process_key,
                          )
                        }
                        dockerStopDisabled={acting || inspectionLocked}
                        waitDisabled={inspectionLocked || status.wait.waiting}
                        target={status.target}
                        revealMatches={
                          revealRequest?.key === details.process.process_key
                            ? revealRequest
                            : null
                        }
                        onRevealed={clearRevealRequest}
                        key={details.process.process_key}
                        terminateCurrent={(force) =>
                          prepare(force, [details.process.process_key])
                        }
                        terminateAncestor={(key, force) => {
                          setActing(true);
                          setAncestorOwner(details.process.process_key);
                          void api
                            .prepareAncestor(
                              details.process.process_key,
                              key,
                              force,
                            )
                            .then((value) => {
                              setActing(false);
                              setConfirmation(value);
                            })
                            .catch(report)
                            .finally(() => setActing(false));
                        }}
                        details={details}
                        revision={detailsRevision}
                        notify={setToast}
                        report={(failure) => report(failure)}
                        rowCurrent={
                          activeRow?.revision === status.revision &&
                          activeRow.queryKey === tableQueryKey
                        }
                        availability={
                          detailsMissing
                            ? "missing"
                            : details.process.process_key !== focused
                              ? "switching"
                              : detailsRevision === status.revision
                                ? "current"
                                : "updating"
                        }
                        row={
                          activeRow?.row.process_key ===
                          details.process.process_key
                            ? activeRow.row
                            : null
                        }
                        close={() => setFocused(null)}
                        copy={(field, reference) =>
                          copy(field, reference, [details.process.process_key])
                        }
                        reveal={reveal}
                        ports={() => {
                          if (inspectionLocked) return;
                          setView("ports");
                          setScope({
                            key: details.process.process_key,
                            name: details.process.name,
                          });
                          setPortQuery("");
                        }}
                        inspectFolder={() =>
                          runScan(() =>
                            api.followProcess(
                              status.revision,
                              details.process.process_key,
                            ),
                          )
                        }
                        handles={(preserveSearch) => {
                          if (inspectionLocked) return;
                          setView("handles");
                          setScope({
                            key: details.process.process_key,
                            name: details.process.name,
                          });
                          if (!preserveSearch) setFileQuery("");
                        }}
                      />
                    )}
                  </div>
                  <div className="evidence-note">
                    <ShieldAlert size={13} />
                    <span>
                      {view === "ports"
                        ? t(
                            "termination.k_local_bindings_do_not_prove_external_re_a5cdb1ad",
                          )
                        : fileUsageNoticeKeys(os).map((key, index) => (
                            <span key={key}>
                              {index > 0 ? " " : null}
                              {t(key)}
                            </span>
                          ))}
                    </span>
                    {view !== "ports" && status.revision > 0 && (
                      <SharePanel
                        revision={status.revision}
                        notify={setToast}
                        report={(failure) => report(failure)}
                      />
                    )}
                    {status.warnings.length > 0 && (
                      <details>
                        <summary>
                          {status.warnings.length}{" "}
                          {t("status.k_coverage_notices")}
                        </summary>
                        <ul>
                          {status.warnings.map((warning, index) => (
                            <li key={index}>{tValue(warning)}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </div>
                </>
              )}
            </>
          ) : view === "docker" ? null : view === "history" ? (
            <div className="content-page">
              <span className="eyebrow">{t("history.k_saved_history")}</span>
              <h1>{t("history.k_recent_targets")}</h1>
              <p className="muted">
                {t("history.k_reinspect_targets_saved_on_this_device_b58bafd9")}
              </p>
              {recent.length ? (
                <>
                  <div className="recent-toolbar">
                    <label className="recent-search">
                      <Search size={15} />
                      <input
                        type="search"
                        aria-label={t("history.k_search_recent_targets")}
                        placeholder={t("history.k_filter_recent_targets")}
                        value={recentQuery}
                        onChange={(event) => setRecentQuery(event.target.value)}
                      />
                    </label>
                    <span className="muted recent-count">
                      {filteredRecent.length} {t("app.k_of")} {recent.length}
                    </span>
                    <button
                      className="danger-text"
                      disabled={!recent.length}
                      onClick={clearRecent}
                    >
                      <Trash2 size={14} />
                      {t("app.k_clear_all")}
                    </button>
                  </div>
                  {filteredRecent.length ? (
                    <div
                      className="recent-list"
                      aria-label={t("history.k_recent_targets")}
                    >
                      {filteredRecent.map((target) => (
                        <div className="recent-entry" key={target.id}>
                          <button
                            className="recent-target"
                            title={target.display}
                            onClick={() =>
                              runScan(() => api.revisit(target.id))
                            }
                          >
                            <FolderOpen size={18} />
                            <span className="mono">{target.display}</span>
                            <ArrowRight size={15} />
                          </button>
                          <button
                            className="icon-button recent-remove"
                            aria-label={`${t("app.k_remove")} ${target.display}`}
                            title={t("history.k_remove_from_recent_targets")}
                            onClick={(event) =>
                              removeRecent(
                                target.id,
                                event.currentTarget.closest<HTMLElement>(
                                  ".recent-entry",
                                ),
                              )
                            }
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="empty recent-empty">
                      <Search size={26} />
                      <h3>{t("history.k_no_matching_recent_targets")}</h3>
                      <button onClick={() => setRecentQuery("")}>
                        {t("search.k_clear_search")}
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <div className="empty">
                  <History size={30} />
                  <h3>{t("history.k_no_recent_targets")}</h3>
                  <p>
                    {t(
                      "inspection.k_choose_a_file_or_folder_to_start_an_inspection",
                    )}
                  </p>
                </div>
              )}
            </div>
          ) : (
            <div className="content-page">
              <span className="eyebrow">{t("app.k_preferences")}</span>
              <h1>{t("navigation.k_settings")}</h1>
              <section className="setting-section">
                <div>
                  <h3>{t("settings.k_appearance")}</h3>
                  <p className="muted">
                    {t("themes.k_choose_a_theme_or_follow_your_system")}
                  </p>
                </div>
                <ThemePicker
                  theme={theme}
                  appliedTheme={appliedTheme}
                  onChange={setTheme}
                />
              </section>
              <section className="setting-section">
                <div>
                  <h3>{t("language.k_language")}</h3>
                  <p className="muted">
                    {t(
                      "language.k_choose_a_language_or_follow_your_system_setting",
                    )}
                  </p>
                </div>
                <div className="font-setting">
                  <label htmlFor="language">{t("language.k_language")}</label>
                  <select
                    id="language"
                    value={localePreference}
                    onChange={(event) => {
                      if (isLocalePreference(event.target.value))
                        changeLocalePreference(event.target.value);
                    }}
                  >
                    {languageOptions.map(({ value, label }) => (
                      <option key={value} value={value}>
                        {t(label)}
                      </option>
                    ))}
                  </select>
                </div>
              </section>
              <section className="setting-section">
                <div>
                  <h3>{t("settings.k_window")}</h3>
                  <p className="muted">
                    {t("settings.k_open_window_maximized_help")}
                  </p>
                </div>
                <div className="font-setting">
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={openMaximized}
                      onChange={(event) => {
                        setOpenMaximized(event.target.checked);
                        writeOpenMaximized(localStorage, event.target.checked);
                      }}
                    />
                    {t("settings.k_open_window_maximized")}
                  </label>
                </div>
              </section>
              <section className="setting-section">
                <div>
                  <h3>{t("settings.k_interface_font_size")}</h3>
                  <p className="muted">
                    {t(
                      "inspector.k_scale_text_throughout_the_workspace_inc_945ceeb1",
                    )}
                  </p>
                </div>
                <div className="font-setting">
                  <label htmlFor="font-size">{t("app.k_size")}</label>
                  <select
                    id="font-size"
                    value={fontSize}
                    onChange={(event) =>
                      setFontSize(Number(event.target.value))
                    }
                  >
                    {[12, 13, 14, 15, 16, 17, 18, 20, 22, 24].map((size) => (
                      <option key={size} value={size}>
                        {size} px
                      </option>
                    ))}
                  </select>
                  <button onClick={() => setFontSize(14)}>
                    {t("settings.k_reset_to_default")}
                  </button>
                </div>
              </section>
              <UpdateBanner {...updates} />
              <section className="setting-section">
                <div>
                  <h3>{t("settings.k_interface_zoom")}</h3>
                  <p className="muted">
                    {t("settings.k_scale_the_whole_interface_zoom_help")}
                  </p>
                </div>
                <div className="font-setting">
                  <button
                    className="icon-button"
                    aria-label={t("settings.k_zoom_out")}
                    title={`${t("settings.k_zoom_out")} (${modifier}+-)`}
                    disabled={fontSize <= 12}
                    onClick={() => adjustZoom(-1)}
                  >
                    <ZoomOut size={16} />
                  </button>
                  <span className="zoom-value">{zoomPercent}%</span>
                  <button
                    className="icon-button"
                    aria-label={t("settings.k_zoom_in")}
                    title={`${t("settings.k_zoom_in")} (${modifier}++)`}
                    disabled={fontSize >= 24}
                    onClick={() => adjustZoom(1)}
                  >
                    <ZoomIn size={16} />
                  </button>
                  <button onClick={() => setFontSize(14)}>
                    {t("settings.k_reset_to_default")}
                  </button>
                </div>
              </section>
              <section className="setting-section">
                <div>
                  <h3>{t("settings.k_about_oflh")}</h3>
                  <p>
                    {t("app.k_oflh_is_an_independent_project_by")}{" "}
                    <button
                      className="inline-link"
                      onClick={() => void api.openProfile().catch(report)}
                    >
                      Karim Zouine
                    </button>
                    {t(
                      "app.k_built_in_spare_time_there_is_no_company_5cd7cc08",
                    )}
                  </p>
                  <p className="muted">
                    {t(
                      "support.k_if_oflh_helps_your_work_you_can_support_4c5c07a8",
                    )}
                  </p>
                </div>
                <div className="inline-actions about-links">
                  <button onClick={() => void api.openProject().catch(report)}>
                    <ExternalLink size={14} />{" "}
                    {t("app.k_view_project_on_github")}
                  </button>
                  {!/^\d+\.\d+\.\d+$/.test(status.version) &&
                    status.build_url && (
                      <button
                        onClick={() => void api.openBuild().catch(report)}
                      >
                        <ExternalLink size={14} /> {t("app.k_view_rc_pipeline")}
                      </button>
                    )}
                </div>
                <p className="muted about-version">
                  <button
                    className="inline-link"
                    onClick={() =>
                      void api.openInstalledRelease().catch(report)
                    }
                  >
                    {t("app.k_installed_version", {
                      version: status.version,
                    })}
                  </button>{" "}
                  · {t("app.k_mit_license")}
                </p>
              </section>
              <section className="setting-section shortcuts">
                <h3>
                  <Keyboard size={17} />
                  {t("settings.k_keyboard_shortcuts")}
                </h3>
                <dl>
                  <dt>
                    {t("history.k_processes_file_usages_ports_recent_targets")}
                  </dt>
                  <dd>{modifier}+1 / 2 / 3 / 4</dd>
                  <dt>{t("navigation.k_next_previous_workspace")}</dt>
                  <dd>Ctrl+Tab / Ctrl+Shift+Tab</dd>
                  <dt>{t("inspector.k_toggle_selected_process_details")}</dt>
                  <dd>{modifier}+Shift+D</dd>
                  <dt>{t("navigation.k_settings")}</dt>
                  <dd>{modifier}+,</dd>
                  <dt>{t("inspection.k_open_file_folder")}</dt>
                  <dd>Ctrl / ⌘ O · {t("app.k_shift_for_folder")}</dd>
                  <dt>{t("inspection.k_new_window")}</dt>
                  <dd>{modifier}+Shift+N</dd>
                  <dt>{t("search.k_search_results")}</dt>
                  <dd>
                    {modifier}+F {t("common.k_or")} / ·{" "}
                    {t("search.k_escape_leaves_search")}
                  </dd>
                  <dt>{t("inspection.k_refresh_target")}</dt>
                  <dd>Ctrl / ⌘ R {t("common.k_or")} F5</dd>
                  <dt>{t("selection.k_select_all_matching_processes")}</dt>
                  <dd>Ctrl / ⌘ A</dd>
                  <dt>{t("selection.k_copy_selected_processes")}</dt>
                  <dd>Ctrl / ⌘ C</dd>
                  <dt>{t("app.k_navigate_toggle_selection")}</dt>
                  <dd>↑ ↓ / Space</dd>
                  <dt>{t("app.k_context_actions")}</dt>
                  <dd>Shift F10</dd>
                  <dt>{t("selection.k_clear_selection_and_details")}</dt>
                  <dd>Escape</dd>
                  <dt>{t("settings.k_zoom_in_out_reset")}</dt>
                  <dd>Ctrl / ⌘ + / - / 0</dd>
                </dl>
              </section>
              {import.meta.env.DEV && (
                <section className="setting-section developer-tools">
                  <div>
                    <h3>{t("app.k_developer_options")}</h3>
                    <p className="muted">
                      {t(
                        "diagnostics.k_preview_the_operation_error_details_and_667dc1ef",
                      )}
                    </p>
                  </div>
                  <button
                    onClick={() =>
                      report(
                        {
                          kind: "desktop_integration",
                          message: "Sample file-manager operation failed",
                          os_code: 2,
                          details:
                            "Sample reveal request\nCaused by: File manager is unavailable\nRust backtrace: development preview",
                        },
                        "Reveal in file manager",
                      )
                    }
                  >
                    <ShieldAlert size={14} />{" "}
                    {t("diagnostics.k_show_sample_error")}
                  </button>
                </section>
              )}
            </div>
          )}
        </main>
      </div>
      <WaitUntilFree
        status={status}
        selection={waitSelection}
        onChoose={setWaitSelection}
        onClose={() => setWaitSelection(null)}
        disabled={inspectionLocked}
        report={report}
        onStatus={apply}
      />
      <footer className="statusbar">
        <span className="status-current" role={scanBusy ? undefined : "status"}>
          {/* Reserves the width of the busy text, so the rest of the footer
              does not slide when a refresh starts and ends. */}
          <span
            className="status-sizer"
            aria-hidden="true"
            data-text={`${t("inspection.k_updating_results")} 0.0 s ${t("common.k_cancel")}`}
          />
          {scanBusy ? (
            <BackgroundInspection
              status={status}
              starting={startingScan}
              complete={apply}
              automatic={backgroundScan}
            />
          ) : (
            <>
              <span className="status-current-label">
                {gridFailed
                  ? t("inspection.k_result_update_failed")
                  : preparingRefresh
                    ? t("inspection.k_preparing_results")
                    : status.scanning
                      ? t("inspection.k_scanning")
                      : status.revision
                        ? t(
                            backgroundScan &&
                              status.revision > backgroundRevision.current
                              ? "inspection.k_results_refreshed"
                              : "inspection.k_inspection_complete",
                          )
                        : t("inspection.k_ready_to_inspect")}
              </span>
            </>
          )}
        </span>
        {status.last_scan_elapsed_ms != null && (
          <span
            className="scan-duration"
            title={t("status.k_last_completed_scan_duration")}
          >
            {t("status.k_last_scan_duration", {
              duration: scanDuration(status.last_scan_elapsed_ms),
            })}
          </span>
        )}
        <span className="status-metrics">
          {status.processes}{" "}
          {t(
            status.processes === 1
              ? "status.k_file_user_one"
              : "status.k_file_users",
          )}{" "}
          · {status.usages}{" "}
          {t(
            status.usages === 1
              ? "status.k_file_usage_one"
              : "status.k_file_usages_d01933d6",
          )}{" "}
          · {status.ports}{" "}
          {status.ports === 1
            ? t("status.k_port_one")
            : t("navigation.k_ports").toLocaleLowerCase()}
        </span>
        <span className="footer-end">
          <span className="footer-attribution">
            {selected.size
              ? `${selected.size} ${t("selection.k_selected")} · `
              : ""}
            {t("app.k_independent_project_by")}{" "}
            <button
              className="footer-profile"
              title={t("app.k_open_karim_zouine_website")}
              onClick={() => void api.openProfile().catch(report)}
            >
              Karim Zouine
            </button>
            , {t("app.k_built_in_spare_time")}
          </span>
          <button
            className="footer-link footer-star"
            title={t("navigation.k_star_on_github")}
            aria-label={t("navigation.k_star_on_github")}
            onClick={() => void api.openProject().catch(report)}
          >
            <Star size={14} aria-hidden="true" />
            <span>{t("navigation.k_star_on_github")}</span>
          </button>
          <button
            className="footer-link"
            title={t("support.k_choose_how_to_support_oflh")}
            onClick={() => setShowSupport(true)}
          >
            {t("support.k_donate")}
          </button>
        </span>
      </footer>
      {view !== "ports" && !scanBusy && dragging && (
        <div className="drop-overlay">
          <div>
            <FolderOpen size={42} />
            <h2>{t("inspection.k_drop_file_or_folder_to_inspect")}</h2>
            <p>{t("inspection.k_release_to_change_the_scan_target")}</p>
            <p>{t("inspection.k_one_target_at_a_time")}</p>
          </div>
        </div>
      )}
      {showAbout && (
        <Suspense fallback={null}>
          <AboutDialog
            status={status}
            close={() => setShowAbout(false)}
            report={report}
          />
        </Suspense>
      )}
      <UpdateFeedback updates={updates} report={report} />
      {pendingDrop !== null && (
        <Modal
          className="drop-window-modal"
          title={t("inspection.k_open_dropped_target")}
          close={dismissDrop}
        >
          <p>{t("inspection.k_choose_drop_window")}</p>
          <p className="muted">{t("inspection.k_drop_window_hint")}</p>
          <div className="modal-actions">
            <button
              data-default-focus
              disabled={openingWindow}
              onClick={dismissDrop}
            >
              {t("common.k_cancel")}
            </button>
            <button
              disabled={openingWindow}
              onClick={() => {
                const request = pendingDrop;
                setPendingDrop(null);
                runScan(() => api.inspectDropped(request));
              }}
            >
              {t("inspection.k_this_window")}
            </button>
            <button
              disabled={openingWindow}
              onClick={() => openNewWindow(pendingDrop)}
            >
              <AppWindow size={14} /> {t("inspection.k_new_window")}
            </button>
          </div>
        </Modal>
      )}
      {toast && (
        <div className="toast" role="status">
          <Check size={15} />
          {toast}
        </div>
      )}
      {showErrorDetails && error && (
        <Modal
          title={t("common.k_operation_details")}
          close={() => setShowErrorDetails(false)}
        >
          <p className="muted">
            {t(
              "diagnostics.k_diagnostic_details_can_contain_local_pa_5bc47018",
            )}
          </p>
          <pre className="error-details-modal">{errorDetails || error}</pre>
          <div className="modal-actions">
            <button onClick={copyErrorDetails}>
              <Copy size={14} /> {t("selection.k_copy_details")}
            </button>
            <button onClick={() => setShowErrorDetails(false)}>
              {t("common.k_close")}
            </button>
          </div>
        </Modal>
      )}
      {showSupport && (
        <Modal
          className="support-modal"
          title={t("support.k_support_oflh")}
          close={() => setShowSupport(false)}
        >
          <p className="support-intro">
            {t("support.k_support_is_optional_choose_the_route_th_7ee2133e")}
          </p>
          <div className="support-options">
            <section className="support-option">
              <h3>
                <Coffee size={17} /> {t("support.k_buy_me_a_coffee")}
              </h3>
              <p>
                <strong>{t("support.k_good_for")}</strong>{" "}
                {t("support.k_a_simple_contribution_from_an_individual")}
              </p>
              <p className="muted">
                <strong>{t("support.k_trade_off")}</strong>{" "}
                {t("support.k_checkout_is_handled_by_a_separate_service")}
              </p>
              <button
                className="primary"
                onClick={() => chooseSupport("coffee")}
              >
                {t("support.k_continue_with_buy_me_a_coffee")}
                <ExternalLink size={13} />
              </button>
            </section>
            <section className="support-option">
              <h3>
                <Star size={17} /> {t("support.k_github_sponsors")}
              </h3>
              <p>
                <strong>{t("support.k_good_for")}</strong>{" "}
                {t("support.k_ongoing_sponsorship_and_company_support")}
              </p>
              <p className="muted">
                <strong>{t("support.k_trade_off")}</strong>{" "}
                {t("support.k_sponsorship_uses_github_s_checkout_flow")}
              </p>
              <button
                className="primary"
                onClick={() => chooseSupport("sponsors")}
              >
                {t("support.k_continue_to_github_sponsors")}
                <ExternalLink size={13} />
              </button>
            </section>
            <section className="support-option">
              <h3>
                <CreditCard size={17} /> PayPal
              </h3>
              <p>{t("support.k_paypal_contribution")}</p>
              <button
                className="primary"
                onClick={() => chooseSupport("paypal")}
              >
                {t("support.k_continue_to_paypal")}
                <ExternalLink size={13} />
              </button>
            </section>
          </div>
        </Modal>
      )}
      {context && (
        <Modal
          title={context.name || `PID ${context.pid}`}
          close={() => setContext(null)}
        >
          <p className="muted">
            {t("app.k_actions_for_pid")} {context.pid}
          </p>
          <div className="context-actions">
            {(context.path || (context.port && !context.port.docker_only)) && (
              <button
                disabled={status.wait.waiting || inspectionLocked}
                onClick={() => {
                  setWaitSelection({
                    revision: status.revision,
                    target: context.port
                      ? { kind: "port", reference: context.port.reference }
                      : { kind: "file", reference: context.path_ref },
                    display: context.port
                      ? `Port ${context.port.number}`
                      : context.path,
                  });
                  setContext(null);
                }}
              >
                {t(context.port ? "wait.k_port_action" : "wait.k_file_action")}
              </button>
            )}
            {context.actionable && (
              <button
                disabled={status.wait.waiting || inspectionLocked}
                onClick={() => {
                  setWaitSelection({
                    revision: status.revision,
                    target: { kind: "process", key: context.process_key },
                    display: `${context.name} (PID ${context.pid})`,
                  });
                  setContext(null);
                }}
              >
                {t("wait.k_process_action")}
              </button>
            )}
            <hr />
            {context.port && (
              <>
                <button
                  onClick={() => {
                    copy("port", context.port!.reference);
                    setContext(null);
                  }}
                >
                  {t("selection.k_copy_port")}
                </button>
                <button
                  onClick={() => {
                    copy("endpoint", context.port!.reference);
                    setContext(null);
                  }}
                >
                  {t("selection.k_copy_local_endpoint")}
                </button>
                <hr />
              </>
            )}
            <button
              onClick={() => {
                copy("path", context.path_ref);
                setContext(null);
              }}
              disabled={!context.path}
            >
              <Copy size={15} />
              {t("selection.k_copy_path")}
            </button>
            <button
              onClick={() => {
                copy("filename", context.path_ref);
                setContext(null);
              }}
              disabled={!context.path}
            >
              {t("selection.k_copy_filename")}
            </button>
            {context.pid > 0 && (
              <button
                onClick={() => {
                  copy("pid", undefined, [context.process_key]);
                  setContext(null);
                }}
              >
                {t("selection.k_copy_pid")}
              </button>
            )}
            <button
              onClick={() => {
                copy("name", undefined, [context.process_key]);
                setContext(null);
              }}
            >
              {t("selection.k_copy_process_name")}
            </button>
            <button
              onClick={() => {
                reveal(context.path_ref);
                setContext(null);
              }}
              disabled={!context.path}
            >
              <ExternalLink size={15} />
              {t("app.k_reveal_in_file_manager")}
            </button>
            <button
              onClick={() => {
                reveal(context.path_ref, true);
                setContext(null);
              }}
              disabled={!context.path}
            >
              {t("app.k_open_containing_folder")}
            </button>
            <hr />
            <button
              onClick={() => {
                setFocused(context.process_key);
                setContext(null);
              }}
            >
              {t("inspector.k_view_process_details")}
            </button>
            <button
              onClick={() => {
                setView("handles");
                setScope({ key: context.process_key, name: context.name });
                setQuery("");
                setContext(null);
              }}
            >
              {t("inspector.k_view_matching_handles")}
            </button>
            {details?.process.process_key === context.process_key &&
              details.can_inspect_folder && (
                <button
                  onClick={() => {
                    runScan(() =>
                      api.followProcess(status.revision, context.process_key),
                    );
                    setContext(null);
                  }}
                >
                  {t("inspector.k_inspect_owner_folder")}
                </button>
              )}
            {context.port?.can_stop_docker && (
              <>
                <hr />
                <button
                  className="danger-text"
                  disabled={acting || inspectionLocked}
                  onClick={() =>
                    prepareDockerStop(
                      context.port!.reference,
                      context.process_key,
                    )
                  }
                >
                  <Square size={14} aria-hidden="true" />
                  {t("termination.k_review_docker_stop")}
                </button>
              </>
            )}
            {context.actionable && !context.port?.docker?.length && (
              <>
                <hr />
                <button
                  className="danger-text"
                  onClick={() => prepare(false, [context.process_key])}
                >
                  <Square size={14} aria-hidden="true" />
                  {t("termination.k_terminate")}
                </button>
                <button
                  className="danger-text force-action"
                  onClick={() => prepare(true, [context.process_key])}
                >
                  <ShieldAlert size={14} aria-hidden="true" />
                  {t("termination.k_force_terminate")}
                </button>
              </>
            )}
          </div>
        </Modal>
      )}
      {showThemeWelcome && (
        <Modal
          title={t("app.k_make_oflh_yours")}
          close={() => setShowThemeWelcome(false)}
        >
          <p>{t("themes.k_choose_your_workspace_theme_preview_it_12e8b92b")}</p>
          <ThemePicker
            theme={theme}
            appliedTheme={appliedTheme}
            onChange={setTheme}
          />
          <div className="modal-actions">
            <button
              className="primary"
              data-default-focus
              onClick={() => setShowThemeWelcome(false)}
            >
              {t("app.k_apply_theme")}
            </button>
          </div>
        </Modal>
      )}
      {dockerConfirmation && (
        <Modal
          title={t("termination.k_confirm_docker_stop", {
            name: dockerConfirmation.name,
          })}
          danger
          close={dismissDockerStop}
        >
          <p>{t("termination.k_docker_stop_impact")}</p>
          <div className="modal-actions">
            <button
              data-default-focus
              disabled={acting}
              onClick={dismissDockerStop}
            >
              {t("common.k_cancel")}
            </button>
            <button className="danger" disabled={acting} onClick={stopDocker}>
              {acting && <LoaderCircle size={14} className="spin" />}
              {t("termination.k_stop_docker")}
            </button>
          </div>
        </Modal>
      )}
      {confirmation && (
        <Modal
          title={t(
            confirmationText(confirmation, "title"),
            confirmationValues(confirmation),
          )}
          danger={confirmation.force}
          close={dismiss}
          className="confirmation-modal"
        >
          <div className="confirmation-note">
            <ShieldAlert size={18} aria-hidden="true" />
            <p>{t(confirmationText(confirmation, "note"))}</p>
          </div>
          {confirmation.elevated && (
            <p role="status">{t("termination.k_admin_confirmation")}</p>
          )}
          {confirmation.targets.some(
            (target) => target.role === "ancestor",
          ) && (
            <p className="impact-warning">
              {t(
                "termination.k_stopping_a_parent_may_close_its_childre_04c26acd",
              )}
            </p>
          )}
          <ImpactScrollArea label={t("termination.k_impact_targets_label")}>
            {confirmation.targets.map((target) => (
              <TerminationTarget key={target.key} target={target} />
            ))}
          </ImpactScrollArea>
          {confirmation.apps_available &&
            !confirmation.elevated &&
            lastPrepare.current && (
              <p className="app-scope">
                {!confirmation.whole_app && (
                  <span className="impact-warning">
                    {t("termination.k_app_helper_only_note")}{" "}
                  </span>
                )}
                <button
                  type="button"
                  className="link-button"
                  disabled={acting}
                  onClick={() => {
                    const last = lastPrepare.current;
                    if (last)
                      prepare(last.force, last.keys, !confirmation.whole_app);
                  }}
                >
                  {confirmation.whole_app
                    ? t("termination.k_app_helper_only")
                    : t("termination.k_app_whole_app")}
                </button>
              </p>
            )}
          <details className="safety-note">
            <summary>
              <Info size={13} aria-hidden="true" />
              {t("termination.k_safety_summary")}
            </summary>
            <ul>
              <li>{t("termination.k_safety_listed")}</li>
              <li>{t("termination.k_safety_identity")}</li>
              {!confirmation.force && (
                <li>{t("termination.k_safety_no_escalation")}</li>
              )}
            </ul>
          </details>
          <div className="modal-actions">
            <button
              data-default-focus
              autoFocus
              disabled={acting}
              onClick={dismiss}
            >
              {t("common.k_cancel")}
            </button>
            <button className="danger" disabled={acting} onClick={terminate}>
              {acting && <LoaderCircle size={14} className="spin" />}
              {acting
                ? t("app.k_waiting_for_process_exit")
                : t(
                    confirmationText(confirmation, "button"),
                    confirmationValues(confirmation, 28),
                  )}
            </button>
          </div>
        </Modal>
      )}
      {results && (
        <Modal
          title={t("termination.k_termination_results")}
          close={() => setResults(null)}
        >
          <p role="status">
            {status.scanning ? (
              <>
                <LoaderCircle size={14} className="spin" />{" "}
                {t("status.k_updating_results")}
              </>
            ) : (
              t("status.k_results_refreshed_exit_checks_use_the_o_d1d684f4")
            )}
          </p>
          <ul className="action-results">
            {results.map((result) => (
              <li key={result.pid}>
                <code>PID {result.pid}</code>
                <span className={result.error ? "danger-text" : ""}>
                  {result.outcome === "exited" ? (
                    <>
                      <Check size={15} /> {t("termination.k_process_exited")}
                    </>
                  ) : result.outcome === "still_running" ? (
                    t(
                      "termination.k_request_sent_still_running_after_1_5_seconds",
                    )
                  ) : result.outcome === "unverified" ? (
                    t("termination.k_request_sent_couldn_t_verify_exit")
                  ) : result.error?.kind === "close_unavailable" ? (
                    t("termination.k_close_unavailable")
                  ) : result.error?.kind === "identity_changed" ? (
                    t(
                      "termination.k_process_changed_or_already_exited_no_te_9b7e90d2",
                    )
                  ) : (
                    result.error?.message ||
                    t("termination.k_termination_request_failed")
                  )}
                  {result.outcome === "unverified" && result.error && (
                    <small>{result.error.message}</small>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {adminRecovery && (
            <p role="status">{t("termination.k_admin_recovery")}</p>
          )}
          {recoveryTargets.length > 0 && !adminRecovery && (
            <p role="status">
              {t("termination.k_normal_termination_recovery")}
            </p>
          )}
          <div className="modal-actions">
            {adminRecovery ? (
              <button
                className="danger"
                onClick={prepareAdminRecovery}
                disabled={acting}
              >
                {t("termination.k_retry_admin")}
              </button>
            ) : (
              recoveryTargets.length > 0 && (
                <button
                  className="danger"
                  onClick={prepareForceRecovery}
                  disabled={acting || status.scanning}
                >
                  {t("termination.k_force_terminate")}
                </button>
              )
            )}
            <button
              onClick={() => {
                setResults(null);
                refresh();
              }}
              disabled={status.scanning}
            >
              <RefreshCw size={14} /> {t("termination.k_check_again")}
            </button>
            <button data-default-focus onClick={() => setResults(null)}>
              {t("common.k_done")}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
