//! Explicit, versioned-by-application IPC values. Native identities never use JS numbers.
use oflh_core::{Error, Identity};
use serde::{Deserialize, Serialize};

/// A stable key for a captured process lifetime, including subsecond birth time.
pub fn identity_key(identity: Identity) -> String {
    format!(
        "{}:{}:{}",
        identity.pid, identity.started, identity.started_sub
    )
}

/// Structured desktop failure with the original native error code when present.
#[derive(Clone, Debug, Serialize, thiserror::Error)]
#[error("{message}")]
pub struct Failure {
    /// Stable error category for UI handling.
    pub kind: String,
    /// Human-readable, display-sanitized operation context.
    pub message: String,
    /// Original native OS error code, when available.
    pub os_code: Option<i32>,
    /// Detailed error chain for user-requested diagnostics.
    pub details: Option<String>,
}
pub(crate) fn error_chain(error: &(dyn std::error::Error + 'static)) -> String {
    let mut lines = Vec::new();
    let mut source = Some(error);
    while let Some(error) = source {
        lines.push(error.to_string());
        source = error.source();
    }
    lines.join("\nCaused by: ")
}
pub(crate) fn safe_diagnostic(value: &str) -> String {
    value
        .split('\n')
        .map(oflh_core::safe)
        .collect::<Vec<_>>()
        .join("\n")
}
impl From<Error> for Failure {
    fn from(error: Error) -> Self {
        let (kind, os_code) = match &error {
            Error::Changed => ("identity_changed", None),
            Error::Protected => ("protected", None),
            Error::Cancelled => ("cancelled", None),
            Error::WaitTimedOut => ("wait_timeout", None),
            Error::WaitTargetHeld => ("wait_target_held", None),
            Error::CloseUnavailable => ("close_unavailable", None),
            Error::Unavailable(_) => ("unavailable", None),
            Error::Io { source, .. } => (
                match source.kind() {
                    #[cfg(windows)]
                    _ if source.raw_os_error() == Some(1223) => "cancelled",
                    std::io::ErrorKind::PermissionDenied => "permission_denied",
                    std::io::ErrorKind::NotFound => "not_found",
                    _ => "io",
                },
                source.raw_os_error(),
            ),
        };
        Self {
            kind: kind.into(),
            message: oflh_core::safe(&error.to_string()),
            os_code,
            details: Some(safe_diagnostic(&error_chain(&error))),
        }
    }
}
impl Failure {
    /// A failure with a stable category the UI translates.
    pub(crate) fn kind(kind: &str, message: impl Into<String>) -> Self {
        Self {
            kind: kind.into(),
            message: message.into(),
            os_code: None,
            details: None,
        }
    }
    pub(crate) fn invalid(message: impl Into<String>) -> Self {
        Self {
            kind: "invalid_request".into(),
            message: message.into(),
            os_code: None,
            details: None,
        }
    }
}

/// Small scan notification. The frontend fetches only the visible result page.
#[derive(Clone, Debug, Serialize)]
pub struct Status {
    /// Latest scan request sequence, including cancellations.
    pub generation: u32,
    /// Generation of the displayed immutable snapshot.
    pub revision: u32,
    /// Whether a scan is queued or running.
    pub scanning: bool,
    /// Elapsed inspection time; frozen when the request completes or is cancelled.
    pub elapsed_ms: u64,
    /// Total backend time of the last accepted successful inspection, including
    /// indexing/publication. Retained across new requests, failures and cancellation.
    pub last_scan_elapsed_ms: Option<u64>,
    /// Approximate native work attempted; totals and coverage are not implied.
    pub progress: ScanProgress,
    /// Sanitized display path of the last successful target.
    pub target: String,
    /// Number of observed process lifetimes.
    pub processes: usize,
    /// Total local TCP listeners and UDP bindings, independent of the file target.
    pub ports: usize,
    /// Number of target-matching file observations.
    pub usages: usize,
    /// Coverage limitations supplied by the native backend.
    pub warnings: Vec<String>,
    /// Failure for this operation, if any.
    pub error: Option<Failure>,
    /// Active or completed wait state, independent of the displayed inspection.
    pub wait: WaitStatus,
    /// Compact Cargo workspace application version.
    pub version: &'static str,
    /// Full source commit used to build this application, when available.
    pub commit: &'static str,
    /// GitHub Actions run for this build, when available.
    pub build_url: &'static str,
    /// Pull request that produced this build, when available.
    pub pull_request_url: &'static str,
}

#[allow(missing_docs)]
/// Options for a bounded target wait. Native paths do not round-trip through UI strings.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WaitRequest {
    pub path: Option<std::path::PathBuf>,
    pub include_ports: bool,
    pub port: Option<u16>,
    pub timeout: Option<std::time::Duration>,
}
/// Wait for one captured table selection, retaining native paths and birth identities.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SelectionWaitRequest {
    /// Accepted snapshot that owns the reference or process key.
    pub revision: u32,
    /// Exact resource or process selected by the user.
    pub target: SelectionWaitTarget,
    /// Deadline in seconds; absence means no deadline.
    pub timeout_seconds: Option<u64>,
    /// The user chose "Delete" as the follow-up; protected targets are refused up front.
    #[serde(default)]
    pub delete_after: bool,
}
/// Opaque references prevent display paths and PID-only keys from becoming action inputs.
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum SelectionWaitTarget {
    /// All observed users of this exact native path must disappear.
    File {
        /// Snapshot-local native path reference.
        reference: String,
    },
    /// Only this captured process lifetime must exit; no file is declared free.
    Process {
        /// PID plus complete birth identity.
        key: String,
    },
    /// All local bindings of this selected port number must disappear.
    Port {
        /// Snapshot-local port reference.
        reference: String,
    },
}
/// Display-only description retained with the running or completed wait.
#[derive(Clone, Debug, Serialize)]
pub struct WaitTargetView {
    /// `file`, `process`, or `port`; process completion never implies file freedom.
    pub kind: &'static str,
    /// Sanitized path, process name/PID, or port number.
    pub display: String,
}

/// Serialisable waiting state; elapsed time advances between scan publications.
#[derive(Clone, Debug, Default, Serialize)]
#[allow(missing_docs)]
pub struct WaitStatus {
    pub id: u64,
    pub target: Option<WaitTargetView>,
    pub waiting: bool,
    pub elapsed_ms: u64,
    pub outcome: Option<&'static str>,
    pub error: Option<Failure>,
}
/// Finished filesystem action; a reveal failure does not undo a successful move.
#[derive(Clone, Debug, Serialize)]
pub struct WaitFollowUpResult {
    /// Completed action name (`reveal`, `move`, `rename`, or `delete`).
    pub action: String,
    /// Actual resulting display path, absent after deletion; never an action input.
    pub path: Option<String>,
    /// File manager could not open the result although the filesystem action succeeded.
    pub reveal_error: Option<Failure>,
    /// Optional desktop notification failed after the filesystem action completed.
    pub notification_error: Option<Failure>,
}

/// Live work counters, distinct from the accepted snapshot's result counts.
#[derive(Clone, Debug, Serialize)]
pub struct ScanProgress {
    /// Processes, files, ports or indexing stage.
    pub phase: &'static str,
    /// Process inspection attempts.
    pub processes: u64,
    /// Descriptor, mapping and module inspection attempts (not unique files).
    pub resources: u64,
    /// Files checked by Windows resource discovery; zero on Unix.
    pub files: u64,
    /// Directories visited on Windows; zero on Unix.
    pub directories: u64,
}
impl From<oflh_core::InspectionProgress> for ScanProgress {
    fn from(progress: oflh_core::InspectionProgress) -> Self {
        Self {
            phase: match progress.phase {
                oflh_core::InspectionPhase::Processes => "processes",
                oflh_core::InspectionPhase::Files => "files",
                oflh_core::InspectionPhase::Ports => "ports",
                oflh_core::InspectionPhase::Indexing => "indexing",
            },
            processes: progress.processes,
            resources: progress.resources,
            files: progress.files,
            directories: progress.directories,
        }
    }
}

/// A backend query over the loaded snapshot, not a new system scan.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub struct TableQuery {
    /// Independent filters on displayed columns, applied before paging and selection.
    pub columns: ColumnFilters,
    /// Shared Rust search expression.
    pub text: String,
    /// Captured lifetime key used for selection or optional query scope.
    pub process_key: Option<String>,
    /// Requested ordering.
    pub sort: Sort,
    /// Reverse the selected ordering.
    pub descending: bool,
    /// Return one row per matching file observation.
    pub handles: bool,
    /// Query local ports using the shared port matcher.
    pub ports: bool,
    /// Restrict ports to processes also referencing the current file target.
    pub ports_path_only: bool,
    /// Require additional lock or sharing-conflict evidence.
    pub locks_only: bool,
    /// Zero-based first result to return.
    pub offset: usize,
    /// Requested page size; Rust clamps it to 1 through 200.
    pub limit: usize,
}
/// Optional column predicates. Unknown metrics never satisfy a numeric bound.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub struct ColumnFilters {
    /// Shared text matcher restricted to the process name.
    pub name: String,
    /// Exact observed PID (query only, never an action identity).
    pub pid: Option<u32>,
    /// Shared text matcher restricted to the full displayed path or local address.
    pub path: String,
    /// Minimum total-capacity CPU percentage, inclusive.
    pub cpu_min: Option<f64>,
    /// Maximum total-capacity CPU percentage, inclusive.
    pub cpu_max: Option<f64>,
    /// Minimum resident memory in MiB, inclusive.
    pub memory_min: Option<f64>,
    /// Maximum resident memory in MiB, inclusive.
    pub memory_max: Option<f64>,
    /// Evidence category, distinct from an open handle alone.
    pub evidence: EvidenceFilter,
    /// Shared text matcher on access/relation or port protocol/state.
    pub access: String,
}
/// Evidence filter for file observations.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum EvidenceFilter {
    /// No evidence restriction.
    #[default]
    Any,
    /// Additional lock or sharing-conflict evidence is present.
    Present,
    /// A kernel lock was observed.
    Kernel,
    /// Sharing-conflict evidence without verified ownership.
    Sharing,
    /// No lock evidence was observed (not proof of no lock).
    None,
}
/// Ordering for a loaded snapshot query.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Sort {
    #[default]
    /// Shared query ranking, highest score first.
    Relevance,
    /// Observed process name.
    Name,
    /// Numeric process identifier.
    Pid,
    /// Native path ordering.
    Path,
    /// Observed resident bytes.
    Memory,
    /// Observed total-machine CPU percentage.
    Cpu,
    /// Numeric local port.
    Port,
    /// TCP or UDP protocol.
    Protocol,
    /// Native local interface address.
    Address,
}

/// A table row; path references are resolved against its snapshot revision.
#[derive(Clone, Debug, Serialize)]
pub struct Row {
    /// Stable lifetime or row key; native birth counters remain strings.
    pub key: String,
    /// Captured lifetime key used for selection or optional query scope.
    pub process_key: String,
    /// Sanitized process name.
    pub name: String,
    /// Observed PID; never sufficient on its own for an action.
    pub pid: u32,
    /// Sanitized observed account name.
    pub user: String,
    /// Sanitized display path, never used as an action input.
    pub path: String,
    /// Opaque snapshot path reference for native actions.
    pub path_ref: String,
    /// Bounded, query-matching file groups for a process row; absent for observations.
    pub matching_files: Option<MatchingFiles>,
    /// Opaque reference to the executable, used only to look up its icon.
    pub icon_ref: String,
    /// Login session id the process runs in, filled per page; `None` when unknown.
    pub session: Option<String>,
    /// Session kind name, see [`SessionView::kind`].
    pub session_kind: Option<&'static str>,
    /// Observed association with the target file.
    pub relation: String,
    /// Observed access mode; unknown remains explicit.
    pub access: String,
    /// Additional evidence, including platform ownership uncertainty.
    pub evidence: Option<String>,
    /// Concise evidence category preserving Windows ownership uncertainty.
    pub evidence_label: Option<String>,
    /// Whether the observed path has been unlinked.
    pub deleted: bool,
    /// Resident bytes, or null when unavailable.
    pub memory: Option<u64>,
    /// Percentage of total CPU capacity, or null without valid samples.
    pub cpu: Option<f64>,
    /// Number of target-matching file observations.
    pub usages: usize,
    /// Whether intrinsic protected-process guards permit confirmation.
    pub actionable: bool,
    /// Socket observation for port-table rows.
    pub port: Option<PortView>,
}
/// A bounded preview of distinct native paths matching a process-table query.
#[derive(Clone, Debug, Serialize)]
pub struct MatchingFiles {
    /// First matching paths in observation order, capped at three.
    pub files: Vec<MatchingFile>,
    /// Total distinct native paths, including paths omitted from the preview.
    pub total: usize,
}
/// Repeated observations grouped by their lossless native path.
#[derive(Clone, Debug, Serialize)]
pub struct MatchingFile {
    /// Display path and snapshot-bound native action reference.
    pub path: PathValue,
    /// Number of references to this path matching the current query.
    pub references: usize,
    /// Distinct access/evidence combinations, capped at eight.
    pub observations: Vec<FileObservation>,
    /// References with combinations omitted from the bounded observation preview.
    pub more_references: usize,
}
/// A displayed observation category; a resource user is not necessarily a lock owner.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct FileObservation {
    /// Observed relation to the file.
    pub relation: String,
    /// Observed access mode, including unknown access.
    pub access: String,
    /// Full evidence with platform ownership limitations.
    pub evidence: Option<String>,
    /// Concise evidence category.
    pub evidence_label: Option<String>,
    /// Whether this observation refers to an unlinked path.
    pub deleted: bool,
}
/// A bounded window into the sorted, filtered snapshot.
#[derive(Clone, Debug, Serialize)]
pub struct Page {
    /// Generation of the displayed immutable snapshot.
    pub revision: u32,
    /// Total number of rows matching this query.
    pub total: usize,
    /// Only the requested result window.
    pub rows: Vec<Row>,
}
/// Display text paired with an opaque native path reference.
#[derive(Clone, Debug, Serialize)]
pub struct PathValue {
    /// Sanitized display text, potentially lossy for non-Unicode paths.
    pub display: String,
    /// Opaque reference that resolves to a native PathBuf.
    pub reference: String,
}
/// Read-only captured ancestor; its lifetime key is never reconstructed from a PID.
#[derive(Clone, Debug, Serialize)]
pub struct AncestorView {
    /// Whether the captured identity passes protected-process guards.
    pub actionable: bool,
    /// Sanitized process name.
    pub name: String,
    /// Observed PID; never sufficient on its own for an action.
    pub pid: u32,
    /// Stable lifetime or row key; native birth counters remain strings.
    pub key: String,
}
/// On-demand metadata for a selected process lifetime.
#[derive(Clone, Debug, Serialize)]
pub struct Details {
    /// Selected process summary.
    pub process: Row,
    /// Executable image path, when available.
    pub executable: PathValue,
    /// Working directory path, when available.
    pub cwd: PathValue,
    /// Nearest ancestor first, with captured birth identities.
    pub ancestors: Vec<AncestorView>,
    /// Number of captured local bindings owned by this lifetime.
    pub ports: usize,
    /// Whether an identity-checked owner-folder inspection can be requested.
    pub can_inspect_folder: bool,
    /// Owning user and session.
    pub owner: OwnerView,
    /// Session actions and whether they need elevation; `None` without a session.
    pub session_actions: Option<SessionActions>,
}
/// Why a process is listed in a confirmation.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TargetRole {
    /// The process the scan attributed the file or port to.
    #[default]
    Holder,
    /// An ancestor chosen from the holder's process tree.
    Ancestor,
}
/// A display list capped in Rust; `more` counts entries left out.
#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub struct CappedList {
    /// Sanitized entries, in display order.
    pub items: Vec<String>,
    /// Entries not included in `items`.
    pub more: usize,
}
impl From<oflh_core::impact::Capped> for CappedList {
    fn from(capped: oflh_core::impact::Capped) -> Self {
        Self {
            items: capped.items,
            more: capped.more,
        }
    }
}
/// What else terminating one process may affect, read when the confirmation
/// was prepared. Termination still targets only this process.
#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub struct TargetImpact {
    /// Visible top-level window titles; `None` when the platform cannot list them.
    pub windows: Option<CappedList>,
    /// Running direct children as `name (PID n)`; `None` when unreadable.
    pub children: Option<CappedList>,
    /// Files the latest scan attributed to this process.
    pub files: CappedList,
    /// Local ports the latest scan attributed to this process.
    pub ports: CappedList,
    /// Service manager unit that may restart the process; best effort.
    pub service: Option<String>,
    /// Windows critical process: ending it stops the system.
    pub critical: bool,
}
/// A process displayed in a destructive-action confirmation.
#[derive(Clone, Debug, Serialize)]
pub struct ActionTarget {
    /// Stable lifetime or row key; native birth counters remain strings.
    pub key: String,
    /// Sanitized process name.
    pub name: String,
    /// Observed PID; never sufficient on its own for an action.
    pub pid: u32,
    /// Holder or selected ancestor.
    pub role: TargetRole,
    /// Best-effort side effects, collected before the confirmation is shown.
    pub impact: TargetImpact,
    /// Owning user and session, read when the confirmation was prepared.
    pub owner: OwnerView,
    /// Set when closing this holder closes the whole app it is a helper of.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app: Option<AppView>,
}
/// The app a helper process belongs to.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct AppView {
    /// Sanitized name of the app's main process.
    pub name: String,
    /// Observed PID of the main process; never sufficient on its own.
    pub pid: u32,
}
/// Single-use confirmation receipt. The Rust service retains the actual identities.
#[derive(Clone, Debug, Serialize)]
pub struct Confirmation {
    /// Single-use confirmation receipt; identities and mode stay in Rust.
    pub ticket: String,
    /// Explicit force mode captured when preparing the confirmation.
    pub force: bool,
    /// Explicit OS authorization retry, captured by the service.
    pub elevated: bool,
    /// All confirmed processes, including any hidden by filters.
    pub targets: Vec<ActionTarget>,
    /// At least one holder is a helper of an app, so the user may choose
    /// between closing the app and closing only the helper.
    pub apps_available: bool,
    /// Helpers close through their app (the default) instead of alone.
    pub whole_app: bool,
}
/// Result of a request and a bounded check of its captured process lifetime.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionOutcome {
    /// The original process is confirmed no longer running after the request.
    Exited,
    /// The original process remains running after the verification deadline.
    StillRunning,
    /// The request was sent, but process state could not be checked.
    Unverified,
    /// The request failed; no success is inferred.
    Failed,
}
/// Outcome for one captured process.
#[derive(Clone, Debug, Serialize)]
pub struct ActionResult {
    /// Verified outcome; sending a request alone does not prove exit.
    pub outcome: ActionOutcome,
    /// Permission-specific recovery retained in Rust for this result receipt.
    pub admin_recovery: bool,
    /// Observed PID; never sufficient on its own for an action.
    pub pid: u32,
    /// Failure for this operation, if any.
    pub error: Option<Failure>,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn identity_keys_preserve_full_native_counters() {
        let identity = Identity {
            pid: 42,
            started: u64::MAX,
            started_sub: 999999,
        };
        assert_eq!(identity_key(identity), "42:18446744073709551615:999999");
        assert_ne!(
            identity_key(identity),
            identity_key(Identity {
                started: u64::MAX - 1,
                ..identity
            })
        );
    }
    #[cfg(windows)]
    #[test]
    fn uac_cancellation_preserves_the_native_error_code() {
        let failure = Failure::from(oflh_core::io(
            "request UAC authorization",
            std::io::Error::from_raw_os_error(1223),
        ));
        assert_eq!(failure.kind, "cancelled");
        assert_eq!(failure.os_code, Some(1223));
        assert!(failure.message.contains("request UAC authorization"));
    }
    #[test]
    fn failures_keep_category_context_and_os_code() {
        let source = std::io::Error::from_raw_os_error(2);
        let failure = Failure::from(oflh_core::io("inspect target", source));
        assert_eq!(failure.os_code, Some(2));
        assert_eq!(failure.kind, "not_found");
        assert!(failure.message.contains("inspect target"));
        assert_eq!(Failure::from(Error::Changed).kind, "identity_changed");
        assert_eq!(Failure::from(Error::Protected).kind, "protected");
        let source = std::io::Error::new(std::io::ErrorKind::PermissionDenied, "fixture");
        assert_eq!(
            Failure::from(oflh_core::io("scan", source)).kind,
            "permission_denied"
        );
    }
    #[test]
    fn ipc_query_rejects_unknown_fields_and_sort_modes() {
        assert!(serde_json::from_str::<TableQuery>(r#"{"sort":"pid","limit":200}"#).is_ok());
        assert!(serde_json::from_str::<TableQuery>(r#"{"sort":"shell"}"#).is_err());
        assert!(serde_json::from_str::<TableQuery>(r#"{"identity":42}"#).is_err());
    }
}

/// A local binding, not a claim of external network reachability.
#[derive(Clone, Debug, Serialize)]
pub struct PortView {
    /// TCP or UDP.
    pub protocol: &'static str,
    /// LISTEN for TCP; BOUND for UDP.
    pub state: &'static str,
    /// IPv4 or IPv6 interface address.
    pub address: String,
    /// Local port number.
    pub number: u16,
    /// Endpoint with IPv6 brackets where necessary.
    pub endpoint: String,
    /// Opaque snapshot reference for copying the exact binding.
    pub reference: String,
    /// Docker Engine publications matching this host endpoint.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub docker: Vec<DockerPortView>,
    /// Whether Docker reported this binding without a matching native socket.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub docker_only: bool,
    /// A unique container can be stopped for this binding.
    pub can_stop_docker: bool,
}

/// The container and destination port reported for a Docker publication.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct DockerPortView {
    /// Sanitized container name.
    pub name: String,
    /// Port inside the container.
    pub container_port: u16,
    #[cfg(unix)]
    #[serde(skip)]
    pub(crate) binding: Option<oflh_platform::docker::PublishedPort>,
}

/// A pending stop for a container identified through its published port.
#[derive(Clone, Debug, Serialize)]
pub struct DockerStopConfirmation {
    /// Single-use ticket for this exact container.
    pub ticket: String,
    /// Name of the whole container that will stop.
    pub name: String,
}

/// A login session, as shown next to a process.
#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub struct SessionView {
    /// Native session id (WTS number or logind name).
    pub id: String,
    /// Signed-in account, sanitized.
    pub user: String,
    /// Windows domain, sanitized.
    pub domain: Option<String>,
    /// `console`, `rdp`, `ssh`, `tty`, `x11`, `wayland`, `services` or `other`.
    pub kind: &'static str,
    /// `active`, `idle`, `disconnected`, `closing` or `other`.
    pub state: &'static str,
    /// Remote client computer, sanitized.
    pub client: Option<String>,
    /// Terminal such as `pts/2`.
    pub tty: Option<String>,
    /// Logon time, Unix seconds.
    pub since: Option<u64>,
    /// Whether OFLH itself runs in this session.
    pub own: bool,
}
impl SessionView {
    pub(crate) fn new(session: &oflh_sessions::Session, own: Option<&str>) -> Self {
        let text = |value: &Option<String>| value.as_deref().map(oflh_core::safe);
        Self {
            id: oflh_core::safe(&session.id),
            user: oflh_core::safe(&session.user),
            domain: text(&session.domain),
            kind: session.kind.as_str(),
            state: session.state.as_str(),
            client: text(&session.client),
            tty: text(&session.tty),
            since: session.since,
            own: own == Some(session.id.as_str()),
        }
    }
}
/// Who runs a process, and in which session.
#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub struct OwnerView {
    /// Account name from the process token or credentials, sanitized.
    pub user: String,
    /// SYSTEM, LocalService, root and similar accounts.
    pub service: bool,
    /// The session, when the platform reports one.
    pub session: Option<SessionView>,
}
/// Whether each session action can run, using `oflh_sessions::Availability` names.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct SessionActions {
    /// Send a message box to the session.
    pub send_message: &'static str,
    /// Sign the session's user out.
    pub sign_out: &'static str,
}
/// Confirmation for signing a user out; the service keeps the captured session key.
#[derive(Clone, Debug, Serialize)]
pub struct SignOutConfirmation {
    /// Single-use receipt.
    pub ticket: String,
    /// The session that will be signed out.
    pub session: SessionView,
    /// Processes from the latest scan that run in it, as `name (PID n)`.
    pub processes: CappedList,
}
/// A file on this computer opened over an SMB share.
#[derive(Clone, Debug, Serialize)]
pub struct ShareFileView {
    /// Server open-file id.
    pub id: u32,
    /// Local path, sanitized.
    pub path: String,
    /// Account that opened it, sanitized.
    pub user: String,
    /// Client computers, sanitized.
    pub client: Option<String>,
    /// Byte-range locks held.
    pub locks: u32,
    /// Opened for writing.
    pub write: bool,
}
/// Share opens matching the current target.
#[derive(Clone, Debug, Serialize)]
pub struct ShareFiles {
    /// `available`, `requires_admin` or `unsupported` for "Close open file".
    pub close: &'static str,
    /// Matching opens; empty when none or unreadable.
    pub files: Vec<ShareFileView>,
    /// Why the list could not be read (for example missing rights).
    pub error: Option<String>,
}
/// Confirmation for closing a share open; the service keeps the captured key.
#[derive(Clone, Debug, Serialize)]
pub struct CloseFileConfirmation {
    /// Single-use receipt.
    pub ticket: String,
    /// The open that will be closed.
    pub file: ShareFileView,
}
