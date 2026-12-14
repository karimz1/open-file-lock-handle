use crate::docker::{DockerConfirm, DockerUi};
use crate::view::messages::{Language, localized};
use crossterm::event::{KeyCode as K, KeyEvent, KeyModifiers as M};
use oflh_core::ports::{PortIndex, PortQuery};
use oflh_core::{
    search::{ProcessIndex, Query, Scratch},
    *,
};
use oflh_platform::docker::PublishedPort;
use oflh_platform::docker_ports::DockerPorts;
use std::collections::{HashMap, HashSet};
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Screen {
    Main,
    Details,
    Help,
    Confirm,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Sort {
    #[default]
    Relevance,
    Name,
    Pid,
    Memory,
    Cpu,
}
#[derive(Clone, Debug)]
pub struct Row {
    pub process: usize,
    pub usages: Vec<usize>,
    pub port: Option<usize>,
    score: u32,
}
#[derive(Clone, Debug)]
pub struct ActionTarget {
    pub identity: Identity,
    pub name: String,
}
#[derive(Clone, Debug)]
pub struct Tree {
    pub nodes: Vec<ActionTarget>,
    pub cursor: usize,
}
#[derive(Debug)]
pub enum Effect {
    None,
    Quit,
    Scan,
    CancelScan,
    Wait,
    CancelWait,
    CheckUpdate,
    FollowPort(Identity, std::path::PathBuf),
    Kill(Vec<Identity>, bool, KillScope),
    /// Read windows and children for the pending targets.
    Impact(Vec<Identity>),
    Link(&'static str),
    /// Sign out the confirmed session after revalidating it.
    SignOut(oflh_sessions::SessionKey),
    /// Docker container list or confirmed container action.
    Docker(DockerRequest),
}
/// How a confirmed termination applies to apps.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct KillScope {
    /// Per identity: it is an app's main process, closed with its helpers.
    pub apps: Vec<bool>,
}
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum UpdateFeedback {
    #[default]
    Quiet,
    Checking,
    Current,
    Failed(String),
}
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct UpdateNotice {
    pub enabled: bool,
    pub checking: bool,
    pub version: Option<String>,
    dismissed: Option<String>,
    manual: bool,
    pub feedback: UpdateFeedback,
}
impl UpdateNotice {
    pub fn visible_version(&self) -> Option<&str> {
        self.version
            .as_deref()
            .filter(|version| self.dismissed.as_deref() != Some(*version))
    }
    pub fn begin(&mut self, manual: bool) -> bool {
        if !self.enabled || self.checking {
            return false;
        }
        self.checking = true;
        self.manual = manual;
        if manual {
            self.feedback = UpdateFeedback::Checking;
        }
        true
    }
    pub fn complete(&mut self, result: std::result::Result<Option<String>, String>) -> bool {
        let before = (
            self.visible_version().map(str::to_owned),
            self.feedback.clone(),
        );
        self.checking = false;
        match result {
            Ok(Some(version)) => {
                self.version = Some(version);
                self.feedback = UpdateFeedback::Quiet;
            }
            Ok(None) if self.manual => self.feedback = UpdateFeedback::Current,
            Err(error) if self.manual => self.feedback = UpdateFeedback::Failed(error),
            _ => {}
        }
        self.manual = false;
        before
            != (
                self.visible_version().map(str::to_owned),
                self.feedback.clone(),
            )
    }
    pub fn dismiss(&mut self) {
        self.dismissed = self.version.clone();
        self.feedback = UpdateFeedback::Quiet;
    }
}
/// Immutable search data prepared by the scanner, never by the render loop.
pub struct PreparedSnapshot {
    snapshot: Snapshot,
    indices: Vec<ProcessIndex>,
    port_indices: Vec<Vec<PortIndex>>,
    positions: HashMap<Identity, usize>,
    name_keys: Vec<String>,
    file_processes: usize,
    docker: DockerPorts,
    docker_available: bool,
}
impl PreparedSnapshot {
    /// Used by tests and by the developer-only profiling example.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn new(snapshot: Snapshot, cancel: &Cancellation) -> Result<Self> {
        Self::with_docker(snapshot, DockerPorts::default(), false, cancel)
    }
    /// Prepare a snapshot that already includes Docker publications.
    pub fn with_docker(
        snapshot: Snapshot,
        docker: DockerPorts,
        docker_available: bool,
        cancel: &Cancellation,
    ) -> Result<Self> {
        cancel.set_phase(InspectionPhase::Indexing);
        let mut indices = Vec::with_capacity(snapshot.processes.len());
        let mut port_indices = Vec::with_capacity(snapshot.processes.len());
        let mut positions = HashMap::with_capacity(snapshot.processes.len());
        let mut name_keys = Vec::with_capacity(snapshot.processes.len());
        let mut file_processes = 0;
        for (position, process) in snapshot.processes.iter().enumerate() {
            cancel.check()?;
            indices.push(ProcessIndex::with_cancellation(process, cancel)?);
            port_indices.push(
                process
                    .ports
                    .iter()
                    .map(|port| {
                        let index = PortIndex::new(process, port);
                        let labels = docker.search_labels(port);
                        if labels.is_empty() {
                            index
                        } else {
                            index.with_labels(labels)
                        }
                    })
                    .collect(),
            );
            positions.insert(process.identity, position);
            name_keys.push(process.name.to_lowercase());
            file_processes += usize::from(!process.usages.is_empty());
        }
        cancel.check()?;
        Ok(Self {
            snapshot,
            indices,
            port_indices,
            positions,
            name_keys,
            file_processes,
            docker,
            docker_available,
        })
    }
}
pub struct App {
    pub target: Target,
    pub follow_port_folder: bool,
    pub version: String,
    pub commit: String,
    pub language: Language,
    pub update: UpdateNotice,
    pub snapshot: Snapshot,
    indices: Vec<ProcessIndex>,
    port_indices: Vec<Vec<PortIndex>>,
    positions: HashMap<Identity, usize>,
    name_keys: Vec<String>,
    pub file_processes: usize,
    pub locked_files: usize,
    pub detail_locked_files: usize,
    pub rows: Vec<Row>,
    pub cursor: usize,
    pub screen: Screen,
    pub locked: bool,
    pub ports: bool,
    pub ports_requested: bool,
    pub ports_path_only: bool,
    pub port_query: String,
    pub detail_ports: bool,
    pub sort: Sort,
    pub selected: HashSet<Identity>,
    pub query: String,
    pub detail_query: String,
    pub editing: bool,
    edit_before: String,
    pub input_cursor: usize,
    pub detail_id: Option<Identity>,
    pub detail_scope: Option<Usage>,
    pub detail_locks: bool,
    pub usage_rows: Vec<usize>,
    pub usage_cursor: usize,
    pub path_page: usize,
    pub tree: Option<Tree>,
    pub hide_inspector: bool,
    pub auto: bool,
    pub scanning: bool,
    pub scan_started: Option<std::time::Instant>,
    pub scan_elapsed: std::time::Duration,
    pub last_scan_elapsed: Option<std::time::Duration>,
    pub scan_progress: InspectionProgress,
    pub stopping: bool,
    pub pulse: usize,
    pub pending: Vec<ActionTarget>,
    pub force: bool,
    pub confirm: bool,
    pub parent_action: bool,
    /// Close only the selected helper processes, not the apps they belong to.
    pub helper_only: bool,
    /// Best-effort impact per pending target, read off the UI thread.
    pub impact: HashMap<Identity, oflh_core::impact::Impact>,
    /// Whether the confirmation lists the full impact (toggled with `d`).
    pub impact_details: bool,
    /// Details list every kept row instead of the first few per group.
    pub impact_all: bool,
    /// Set while drawing: the confirmation is taller than the terminal.
    pub confirm_scrollable: bool,
    pub scroll: usize,
    pub status: String,
    pub error: bool,
    pub width: u16,
    pub height: u16,
    pub page: usize,
    /// Owner sessions of processes; empty in tests unless a fake is set.
    pub sessions: crate::session::Sessions,
    /// Sign-out awaiting confirmation.
    pub sign_out: Option<crate::session::SignOutPrompt>,
    /// Docker publications, availability, tab contents, and confirmation.
    pub docker: DockerUi,
    pub waiting: bool,
    pub wait_started: Option<std::time::Instant>,
    pub wait_elapsed: std::time::Duration,
    pub wait_timeout: Option<std::time::Duration>,
}
impl App {
    pub fn new(target: Target, version: String) -> Self {
        Self {
            target,
            follow_port_folder: false,
            version,
            commit: String::new(),
            language: Language::English,
            update: UpdateNotice::default(),
            snapshot: Snapshot::default(),
            indices: Vec::new(),
            port_indices: Vec::new(),
            positions: HashMap::new(),
            name_keys: Vec::new(),
            file_processes: 0,
            locked_files: 0,
            detail_locked_files: 0,
            rows: Vec::new(),
            cursor: 0,
            screen: Screen::Main,
            locked: false,
            ports: false,
            ports_requested: false,
            ports_path_only: false,
            port_query: String::new(),
            detail_ports: false,
            sort: Sort::Relevance,
            selected: HashSet::new(),
            query: String::new(),
            detail_query: String::new(),
            editing: false,
            edit_before: String::new(),
            input_cursor: 0,
            detail_id: None,
            detail_scope: None,
            detail_locks: false,
            usage_rows: Vec::new(),
            usage_cursor: 0,
            path_page: 0,
            tree: None,
            hide_inspector: false,
            auto: false,
            scanning: false,
            scan_started: None,
            scan_elapsed: std::time::Duration::ZERO,
            last_scan_elapsed: None,
            scan_progress: InspectionProgress::default(),
            stopping: false,
            pulse: 0,
            pending: Vec::new(),
            force: false,
            confirm: false,
            parent_action: false,
            helper_only: false,
            impact: HashMap::new(),
            impact_details: false,
            impact_all: false,
            confirm_scrollable: false,
            scroll: 0,
            status: String::new(),
            sessions: Default::default(),
            sign_out: None,
            docker: DockerUi::default(),
            waiting: false,
            wait_started: None,
            wait_elapsed: std::time::Duration::ZERO,
            wait_timeout: None,
            error: false,
            width: 80,
            height: 24,
            page: 10,
        }
    }
    pub fn can_auto_scan(&self) -> bool {
        !self.scanning
            && !self.stopping
            && !self.waiting
            && !self.editing
            && self.tree.is_none()
            && matches!(self.screen, Screen::Main | Screen::Details)
    }
    /// Select an optional one-minute wait deadline, documented in terminal usage.
    pub fn configure_wait(&mut self, timeout: Option<std::time::Duration>) {
        self.wait_timeout = timeout;
        if timeout.is_some() {
            self.waiting = false;
        }
    }
    pub fn begin_scan(&mut self, now: std::time::Instant) {
        self.scanning = true;
        self.scan_started = Some(now);
        self.scan_elapsed = std::time::Duration::ZERO;
        self.scan_progress = InspectionProgress::default();
    }
    pub fn finish_scan(&mut self, now: std::time::Instant, success: bool) {
        self.scanning = false;
        if success && (self.error || self.status == self.language.text("Cancelling inspection…"))
        {
            self.status.clear();
            self.error = false;
        }
        if let Some(started) = self.scan_started.take() {
            self.scan_elapsed = now.saturating_duration_since(started);
            if success {
                self.last_scan_elapsed = Some(self.scan_elapsed);
            }
        }
    }
    pub fn current(&self) -> Option<&Process> {
        self.rows
            .get(self.cursor)
            .and_then(|row| self.snapshot.processes.get(row.process))
    }
    pub fn detail(&self) -> Option<&Process> {
        self.detail_id.and_then(|identity| {
            self.positions
                .get(&identity)
                .and_then(|&position| self.snapshot.processes.get(position))
        })
    }
    #[cfg(test)]
    pub fn replace(&mut self, snapshot: Snapshot) {
        self.accept(PreparedSnapshot::new(snapshot, &Cancellation::default()).unwrap());
    }
    pub fn accept(&mut self, prepared: PreparedSnapshot) {
        let selected = self.current().map(|process| process.identity);
        let selected_port = self.rows.get(self.cursor).and_then(|row| {
            row.port
                .map(|index| self.snapshot.processes[row.process].ports[index].clone())
        });
        let usage = self
            .rows
            .get(self.cursor)
            .filter(|_| self.locked)
            .and_then(|row| {
                self.snapshot.processes[row.process]
                    .usages
                    .get(row.usages[0])
            })
            .cloned();
        let detail_port = self
            .detail()
            .filter(|_| self.detail_ports)
            .and_then(|process| {
                self.usage_rows
                    .get(self.usage_cursor)
                    .and_then(|&index| process.ports.get(index))
                    .cloned()
            });
        let detail_usage = self
            .detail()
            .filter(|_| !self.detail_ports)
            .and_then(|process| {
                self.usage_rows
                    .get(self.usage_cursor)
                    .and_then(|&i| process.usages.get(i))
            })
            .cloned();
        self.snapshot = prepared.snapshot;
        self.indices = prepared.indices;
        self.port_indices = prepared.port_indices;
        self.docker.ports = prepared.docker;
        // The Engine went away while the Docker tab was open: leave it,
        // like the desktop sidebar does.
        self.docker.available = prepared.docker_available;
        if !self.docker.available {
            self.docker.view = false;
        }
        self.positions = prepared.positions;
        self.name_keys = prepared.name_keys;
        self.file_processes = prepared.file_processes;
        self.selected
            .retain(|identity| self.positions.contains_key(identity));
        self.refilter();
        if let Some(position) = self.rows.iter().position(|row| {
            Some(self.snapshot.processes[row.process].identity) == selected
                && selected_port.as_ref().is_none_or(|port| {
                    row.port.is_some_and(|index| {
                        self.snapshot.processes[row.process].ports[index] == *port
                    })
                })
                && usage.as_ref().is_none_or(|usage| {
                    row.usages
                        .iter()
                        .any(|&i| self.snapshot.processes[row.process].usages[i] == *usage)
                })
        }) {
            self.cursor = position
        }
        self.filter_details();
        if let Some(port) = detail_port
            && let Some(process) = self.detail()
            && let Some(position) = self
                .usage_rows
                .iter()
                .position(|&index| process.ports[index] == port)
        {
            self.usage_cursor = position;
        }
        if !self.detail_ports
            && let Some(process) = self.detail()
            && let Some(position) = self
                .usage_rows
                .iter()
                .position(|&i| Some(&process.usages[i]) == detail_usage.as_ref())
        {
            self.usage_cursor = position
        }
    }
    pub fn metrics(&mut self, metrics: Vec<(Identity, Metrics)>) {
        for (identity, m) in metrics {
            if let Some(process) = self
                .positions
                .get(&identity)
                .and_then(|&position| self.snapshot.processes.get_mut(position))
            {
                process.memory = m.memory;
                process.cpu = m.cpu
            }
        }
        if matches!(self.sort, Sort::Cpu | Sort::Memory) {
            let identity = self.current().map(|process| process.identity);
            let port = self.rows.get(self.cursor).and_then(|row| row.port);
            self.sort_rows();
            if let Some(i) = self.rows.iter().position(|row| {
                Some(self.snapshot.processes[row.process].identity) == identity && row.port == port
            }) {
                self.cursor = i
            }
        }
    }
    pub fn refilter(&mut self) {
        if self.ports {
            self.filter_ports();
            return;
        }
        let query = Query::new(&self.query);
        let mut scratch = Scratch::default();
        self.rows.clear();
        let ranked = self.sort == Sort::Relevance && !query.is_empty();
        let mut locked_paths = HashSet::new();
        for (i, process) in self.snapshot.processes.iter().enumerate() {
            let index = &self.indices[i];
            // Terms already satisfied by metadata must not be recomputed for each file.
            let file_query = query.file_terms(&index.metadata, &mut scratch);
            if self.locked {
                let metadata_score = if ranked {
                    query.score(&index.metadata, &mut scratch)
                } else {
                    0
                };
                for (j, usage) in process.usages.iter().enumerate() {
                    if usage.lock.is_some() && file_query.matches(&index.usages[j], &mut scratch) {
                        locked_paths.insert(&usage.path);
                        let score = if ranked {
                            metadata_score.max(query.score(&index.usages[j], &mut scratch))
                        } else {
                            0
                        };
                        self.rows.push(Row {
                            process: i,
                            usages: vec![j],
                            port: None,
                            score,
                        });
                    }
                }
            } else {
                // Every remaining term must match one observation, never separate files.
                let usages: Vec<_> = index
                    .usages
                    .iter()
                    .enumerate()
                    .filter_map(|(j, fields)| file_query.matches(fields, &mut scratch).then_some(j))
                    .collect();
                if !usages.is_empty() {
                    let score = if ranked {
                        index.score(&query, &mut scratch)
                    } else {
                        0
                    };
                    self.rows.push(Row {
                        process: i,
                        usages,
                        port: None,
                        score,
                    });
                }
            }
        }
        self.locked_files = locked_paths.len();
        self.sort_rows();
        self.cursor = self.cursor.min(self.rows.len().saturating_sub(1));
    }
    fn sort_rows(&mut self) {
        let processes = &self.snapshot.processes;
        let sort = self.sort;
        let ports = self.ports;
        self.rows.sort_by(|a, b| {
            let left_process = &processes[a.process];
            let right_process = &processes[b.process];
            let ordering = match sort {
                Sort::Relevance if ports => {
                    a.port
                        .zip(b.port)
                        .map_or(std::cmp::Ordering::Equal, |(left, right)| {
                            left_process.ports[left]
                                .number
                                .cmp(&right_process.ports[right].number)
                        })
                }
                Sort::Relevance => b.score.cmp(&a.score),
                Sort::Name => self.name_keys[a.process].cmp(&self.name_keys[b.process]),
                Sort::Pid => left_process.identity.pid.cmp(&right_process.identity.pid),
                Sort::Memory => right_process.memory.cmp(&left_process.memory),
                Sort::Cpu => right_process
                    .cpu
                    .partial_cmp(&left_process.cpu)
                    .unwrap_or(std::cmp::Ordering::Equal),
            };
            ordering.then(left_process.identity.pid.cmp(&right_process.identity.pid))
        });
    }
    pub fn filter_details(&mut self) {
        self.usage_rows.clear();
        self.detail_locked_files = 0;
        let Some(identity) = self.detail_id else {
            return;
        };
        let Some(&i) = self.positions.get(&identity) else {
            return;
        };
        let process = &self.snapshot.processes[i];
        if self.detail_ports {
            let query = PortQuery::new(&self.detail_query);
            let mut scratch = Scratch::default();
            for (index, port) in process.ports.iter().enumerate() {
                if query.matches(port, &self.port_indices[i][index], &mut scratch) {
                    self.usage_rows.push(index);
                }
            }
            self.usage_cursor = self
                .usage_cursor
                .min(self.usage_rows.len().saturating_sub(1));
            return;
        }
        let query = Query::new(&self.detail_query);
        let mut scratch = Scratch::default();
        let mut ranked = Vec::new();
        for (j, usage) in process.usages.iter().enumerate() {
            if self.detail_locks && usage.lock.is_none()
                || self
                    .detail_scope
                    .as_ref()
                    .is_some_and(|scope| scope != usage)
            {
                continue;
            }
            let fields = &self.indices[i].usages[j];
            if query.matches(fields, &mut scratch) {
                ranked.push((j, query.score(fields, &mut scratch)))
            }
        }
        self.detail_locked_files = ranked
            .iter()
            .filter_map(|&(position, _)| {
                let usage = &process.usages[position];
                usage.lock.as_ref().map(|_| &usage.path)
            })
            .collect::<HashSet<_>>()
            .len();
        ranked.sort_by_key(|&(_, text)| std::cmp::Reverse(text));
        self.usage_rows = ranked.into_iter().map(|(i, _)| i).collect();
        self.usage_cursor = self
            .usage_cursor
            .min(self.usage_rows.len().saturating_sub(1));
        self.path_page = 0;
    }
    pub fn paste(&mut self, text: &str) {
        if !self.editing {
            return;
        }
        for c in text.chars().filter(|c| !c.is_control()) {
            self.insert(c)
        }
    }
    pub fn input(&self) -> &str {
        if self.docker.view && self.screen == Screen::Main {
            &self.docker.query
        } else if self.screen == Screen::Details {
            &self.detail_query
        } else if self.ports {
            &self.port_query
        } else {
            &self.query
        }
    }
    fn input_mut(&mut self) -> &mut String {
        if self.docker.view && self.screen == Screen::Main {
            &mut self.docker.query
        } else if self.screen == Screen::Details {
            &mut self.detail_query
        } else if self.ports {
            &mut self.port_query
        } else {
            &mut self.query
        }
    }
    fn changed(&mut self) {
        if self.docker.view && self.screen == Screen::Main {
            self.docker.cursor = 0;
            self.docker.refilter();
        } else if self.screen == Screen::Details {
            self.usage_cursor = 0;
            self.filter_details()
        } else {
            self.cursor = 0;
            self.refilter()
        }
    }
    fn insert(&mut self, character: char) {
        if self.input().chars().count() >= 256 {
            return;
        }
        let position = self.input_cursor;
        self.input_mut().insert(position, character);
        self.input_cursor += character.len_utf8();
        self.changed()
    }
    fn begin_search(&mut self) {
        self.editing = true;
        self.edit_before = self.input().to_owned();
        self.input_cursor = self.input().len()
    }
    fn edit_key(&mut self, key: KeyEvent) {
        match key.code {
            K::Enter => self.editing = false,
            K::Esc => {
                let before = self.edit_before.clone();
                *self.input_mut() = before;
                self.editing = false;
                self.changed()
            }
            K::Backspace => {
                let position = self.input_cursor;
                if let Some((prev, _)) = self.input()[..position].char_indices().next_back() {
                    self.input_mut().drain(prev..position);
                    self.input_cursor = prev;
                    self.changed()
                }
            }
            K::Delete => {
                let position = self.input_cursor;
                if let Some(character) = self.input()[position..].chars().next() {
                    self.input_mut()
                        .drain(position..position + character.len_utf8());
                    self.changed()
                }
            }
            K::Left => {
                self.input_cursor = self.input()[..self.input_cursor]
                    .char_indices()
                    .next_back()
                    .map_or(0, |(i, _)| i)
            }
            K::Right => {
                if let Some(character) = self.input()[self.input_cursor..].chars().next() {
                    self.input_cursor += character.len_utf8()
                }
            }
            K::Home => self.input_cursor = 0,
            K::End => self.input_cursor = self.input().len(),
            K::Up | K::Down => self.navigate(key.code),
            K::Char('u') if key.modifiers.contains(M::CONTROL) => {
                self.input_mut().clear();
                self.input_cursor = 0;
                self.changed()
            }
            K::Char(character) if !key.modifiers.intersects(M::CONTROL | M::ALT) => {
                self.insert(character)
            }
            _ => {}
        }
    }

    fn help_key(&mut self, key: K) -> Effect {
        match key {
            K::Esc | K::Char('q') | K::Char('?') => {
                self.screen = Screen::Main;
                self.scroll = 0
            }
            K::Up | K::Char('k') => self.scroll = self.scroll.saturating_sub(1),
            K::Down | K::Char('j') => self.scroll += 1,
            K::PageDown => self.scroll += self.page,
            K::PageUp => self.scroll = self.scroll.saturating_sub(self.page),
            // Drawing clamps the offset to the last full page.
            K::Home => self.scroll = 0,
            K::End => self.scroll = usize::MAX / 2,
            K::Char('R') => {
                return Effect::Link("https://github.com/karimz1/open-file-lock-handle");
            }
            K::Char('D') => return Effect::Link("https://buymeacoffee.com/karimz1"),
            _ => {}
        }
        Effect::None
    }

    pub fn key(&mut self, key: KeyEvent) -> Effect {
        if key.modifiers.contains(M::CONTROL) && key.code == K::Char('c') {
            return Effect::Quit;
        }
        if self.editing {
            self.edit_key(key);
            return Effect::None;
        }
        if key.code == K::Char('q') {
            return Effect::Quit;
        }
        if key.code == K::Char('z') && self.waiting {
            self.waiting = false;
            return Effect::CancelWait;
        }
        if key.code == K::Char('w') && !self.scanning && !self.stopping {
            self.waiting = true;
            self.wait_started = Some(std::time::Instant::now());
            self.wait_elapsed = std::time::Duration::ZERO;
            self.status = self.language.text("Waiting until free · z cancel").into();
            self.error = false;
            return Effect::Wait;
        }
        if key.code == K::Char('z') && self.scanning {
            return Effect::CancelScan;
        }
        if self.docker.confirm.is_some() {
            return self.docker_confirm_key(key.code);
        }
        if self.sign_out.is_some() {
            return self.sign_out_key(key.code);
        }
        if self.screen == Screen::Confirm {
            return self.confirm_key(key.code);
        }
        if self.update.enabled && !key.modifiers.intersects(M::CONTROL | M::ALT) {
            match key.code {
                K::Char('u') => return Effect::CheckUpdate,
                K::Char('U') if self.update.visible_version().is_some() => {
                    return Effect::Link(oflh_platform::updates::RELEASE_PAGE);
                }
                K::Char('b') => {
                    self.update.dismiss();
                    return Effect::None;
                }
                _ => {}
            }
        }
        if self.screen == Screen::Help {
            return self.help_key(key.code);
        }
        if let Some(tree) = &mut self.tree {
            match key.code {
                K::Esc | K::Left | K::Tab | K::BackTab | K::Char('i') => self.tree = None,
                K::Up => tree.cursor = tree.cursor.saturating_sub(1),
                K::Down | K::Char('j') => {
                    tree.cursor = (tree.cursor + 1).min(tree.nodes.len().saturating_sub(1))
                }
                K::Home => tree.cursor = 0,
                K::End => tree.cursor = tree.nodes.len().saturating_sub(1),
                K::Char('k' | 'x') => {
                    if self.width < 38 || self.height < 22 {
                        self.status = self
                            .language
                            .text("Enlarge the terminal to review the selected ancestor.")
                            .into();
                        self.error = true
                    } else {
                        return self.prepare_kill(key.code);
                    }
                }
                K::Char('1' | '2' | '3' | '4') => return self.switch_tab(key.code),
                K::Char('q') => return Effect::Quit,
                _ => {}
            }
            return Effect::None;
        }
        match key.code {
            K::Char('/') => self.begin_search(),
            K::Char('r') | K::F(5) => {
                if self.docker.view {
                    return Effect::Docker(DockerRequest::List);
                }
                if !self.scanning && !self.stopping {
                    return Effect::Scan;
                }
            }
            K::Char('a') => self.auto = !self.auto,
            K::Char('c') if self.docker.view || !matches!(self.port_stop(), PortStop::Process) => {
                return self.container_key();
            }
            K::Char('k' | 'K' | 'x' | 'X')
                if !self.docker.view
                    && matches!(key.code, K::Char('k'))
                    && self.selected_port_has_docker() =>
            {
                return self.prepare_container_stop();
            }
            K::Char('x' | 'X') if self.selected_port_has_docker() && !self.docker.view => {
                self.status = self
                    .language
                    .text("Containers are stopped gracefully. Press c to stop the container.")
                    .into();
                self.error = true;
            }
            K::Char('k' | 'K' | 'x' | 'X') if self.docker.view => {
                return self.docker_tab_action(key.code);
            }
            K::Char('k' | 'K' | 'x' | 'X') => return self.prepare_kill(key.code),
            K::Char('?') => {
                self.screen = Screen::Help;
                self.scroll = 0
            }
            K::Char('R') => {
                return Effect::Link("https://github.com/karimz1/open-file-lock-handle");
            }
            K::Char('D') => return Effect::Link("https://buymeacoffee.com/karimz1"),
            K::Esc => {
                if self.screen == Screen::Details {
                    if self.detail_ports != self.ports {
                        self.detail_ports = self.ports;
                        self.usage_cursor = 0;
                        self.detail_query.clear();
                        self.filter_details()
                    } else {
                        self.screen = Screen::Main
                    }
                } else if !self.input().is_empty() {
                    self.input_mut().clear();
                    self.refilter()
                } else {
                    self.selected.clear()
                }
            }
            K::Up
            | K::Down
            | K::PageUp
            | K::PageDown
            | K::Home
            | K::End
            | K::Char('j' | 'g' | 'G') => self.navigate(key.code),
            _ if self.screen == Screen::Details => match key.code {
                K::Char('p' | 'f') if (key.code == K::Char('p')) != self.detail_ports => {
                    self.detail_ports = key.code == K::Char('p');
                    self.detail_query.clear();
                    self.usage_cursor = 0;
                    self.filter_details();
                    if !self.detail_ports && self.ports {
                        return self.port_folder_effect(self.detail());
                    }
                    if self.detail_ports && !self.ports_requested {
                        self.ports_requested = true;
                        if !self.stopping {
                            return Effect::Scan;
                        }
                    }
                }
                K::Char('L') => self.prepare_sign_out(),
                K::Char('l') if !self.detail_ports => {
                    self.detail_locks = !self.detail_locks;
                    self.filter_details()
                }
                K::Left => self.path_page = self.path_page.saturating_sub(1),
                K::Right => self.path_page = self.path_page.saturating_add(1),
                _ => {}
            },
            K::Enter if self.docker.view => {}
            K::Enter => {
                self.open_details();
                if self.ports {
                    return self.port_folder_effect(self.detail());
                }
            }
            K::Char('1' | '2' | '3' | '4') => return self.switch_tab(key.code),
            K::Char('s') if self.docker.view => return self.docker_start_selected(),
            K::Char('p') if self.docker.view => return self.docker_prune(),
            K::Char('f') if self.docker.view => {
                self.docker.state_filter = self.docker.state_filter.next();
                self.docker.refilter();
            }
            K::Char('s') if self.ports => {
                self.ports_path_only = !self.ports_path_only;
                self.cursor = 0;
                self.refilter();
            }
            K::Char(' ') => {
                if let Some(identity) = self.current().map(|process| process.identity)
                    && !self.selected.remove(&identity)
                {
                    self.selected.insert(identity);
                }
            }
            K::Char('i') => self.hide_inspector = !self.hide_inspector,
            K::Tab | K::Right if self.docker.view => {}
            K::Tab | K::Right => {
                if let Some(process) = self.current() {
                    let mut nodes: Vec<_> = process
                        .ancestors
                        .iter()
                        .rev()
                        .map(|a| ActionTarget {
                            identity: a.identity,
                            name: a.name.clone(),
                        })
                        .collect();
                    nodes.push(ActionTarget {
                        identity: process.identity,
                        name: process.name.clone(),
                    });
                    let cursor = nodes.len() - 1;
                    self.tree = Some(Tree { nodes, cursor })
                }
            }
            K::Char('n' | 'p' | 'm' | 'c') => {
                self.sort = match key.code {
                    K::Char('n') => Sort::Name,
                    K::Char('m') => Sort::Memory,
                    K::Char('c') => Sort::Cpu,
                    _ => Sort::Pid,
                };
                self.sort_rows()
            }
            _ => {}
        }
        Effect::None
    }
    fn port_folder_effect(&self, process: Option<&Process>) -> Effect {
        if !self.follow_port_folder || self.ports_path_only || self.stopping || self.scanning {
            return Effect::None;
        }
        let Some(process) = process else {
            return Effect::None;
        };
        let folder = process.inspection_folder();
        match folder {
            Some(folder) if folder != self.target.path => {
                Effect::FollowPort(process.identity, folder.to_owned())
            }
            _ => Effect::None,
        }
    }

    fn switch_tab(&mut self, key: K) -> Effect {
        let folder_effect = if self.ports && key != K::Char('3') {
            self.port_folder_effect(
                self.rows
                    .get(self.cursor)
                    .map(|row| &self.snapshot.processes[row.process]),
            )
        } else {
            Effect::None
        };
        if key == K::Char('4') && !self.docker.available {
            return Effect::None;
        }
        self.tree = None;
        self.locked = key == K::Char('2');
        self.ports = key == K::Char('3');
        let entering_docker = key == K::Char('4');
        let reload_containers = entering_docker && !self.docker.view;
        self.docker.view = entering_docker;
        self.cursor = 0;
        if self.docker.view {
            self.docker.refilter();
        } else {
            self.refilter();
        }
        if reload_containers {
            return Effect::Docker(DockerRequest::List);
        }
        if !matches!(folder_effect, Effect::None) {
            return folder_effect;
        }
        if self.ports && !self.ports_requested {
            self.ports_requested = true;
            if self.stopping || self.scanning {
                Effect::None
            } else {
                Effect::Scan
            }
        } else {
            Effect::None
        }
    }

    fn filter_ports(&mut self) {
        let query = PortQuery::new(&self.port_query);
        let mut scratch = Scratch::default();
        self.rows.clear();
        for (process_index, process) in self.snapshot.processes.iter().enumerate() {
            if self.ports_path_only && process.usages.is_empty() {
                continue;
            }
            for (port_index, port) in process.ports.iter().enumerate() {
                if query.matches(
                    port,
                    &self.port_indices[process_index][port_index],
                    &mut scratch,
                ) {
                    self.rows.push(Row {
                        process: process_index,
                        usages: Vec::new(),
                        port: Some(port_index),
                        score: 0,
                    });
                }
            }
        }
        self.sort_rows();
        self.cursor = self.cursor.min(self.rows.len().saturating_sub(1));
    }

    pub fn select_all(&mut self) {
        let all = self.rows.iter().all(|row| {
            self.selected
                .contains(&self.snapshot.processes[row.process].identity)
        });
        for row in &self.rows {
            let identity = self.snapshot.processes[row.process].identity;
            if all {
                self.selected.remove(&identity);
            } else {
                self.selected.insert(identity);
            }
        }
    }
    fn navigate(&mut self, key: K) {
        let (len, cursor) = if self.docker.view && self.screen == Screen::Main {
            (self.docker.visible.len(), &mut self.docker.cursor)
        } else if self.screen == Screen::Details {
            (self.usage_rows.len(), &mut self.usage_cursor)
        } else {
            (self.rows.len(), &mut self.cursor)
        };
        *cursor = match key {
            K::Up => cursor.saturating_sub(1),
            K::Down | K::Char('j') => cursor.saturating_add(1),
            K::PageUp => cursor.saturating_sub(self.page),
            K::PageDown => cursor.saturating_add(self.page),
            K::Home | K::Char('g') => 0,
            K::End | K::Char('G') => len.saturating_sub(1),
            _ => *cursor,
        }
        .min(len.saturating_sub(1));
        self.path_page = 0;
    }
    fn open_details(&mut self) {
        let Some(row) = self.rows.get(self.cursor) else {
            return;
        };
        let process = &self.snapshot.processes[row.process];
        self.detail_id = Some(process.identity);
        self.detail_ports = self.ports;
        self.detail_scope = if self.locked {
            Some(process.usages[row.usages[0]].clone())
        } else {
            None
        };
        self.detail_query = if self.ports {
            self.port_query.clone()
        } else {
            Query::new(&self.query)
                .file_terms(&self.indices[row.process].metadata, &mut Scratch::default())
                .text()
        };
        self.detail_locks = false;
        self.usage_cursor = 0;
        self.screen = Screen::Details;
        self.filter_details()
    }
    fn prepare_kill(&mut self, key: K) -> Effect {
        if self.stopping {
            return Effect::None;
        }
        self.pending.clear();
        self.impact.clear();
        self.impact_details = false;
        self.impact_all = false;
        self.confirm = false;
        self.scroll = 0;
        self.force = matches!(key, K::Char('x' | 'X'));
        self.parent_action = false;
        self.helper_only = false;
        if let Some(tree) = &self.tree {
            let target = tree.nodes[tree.cursor].clone();
            if target.identity.validate().is_err() {
                self.status = self
                    .language
                    .text("This ancestor cannot be terminated: protected or identity unavailable.")
                    .into();
                self.error = true;
                return Effect::None;
            }
            self.parent_action = tree.cursor + 1 < tree.nodes.len();
            self.pending.push(target)
        } else if self.screen == Screen::Details {
            if let Some(process) = self.detail() {
                self.pending.push(ActionTarget {
                    identity: process.identity,
                    name: process.name.clone(),
                })
            }
        } else if !self.selected.is_empty() {
            self.pending.extend(
                self.snapshot
                    .processes
                    .iter()
                    .filter(|process| self.selected.contains(&process.identity))
                    .map(|process| ActionTarget {
                        identity: process.identity,
                        name: process.name.clone(),
                    }),
            )
        } else if matches!(key, K::Char('K' | 'X')) {
            let mut seen = HashSet::new();
            for row in &self.rows {
                let process = &self.snapshot.processes[row.process];
                // Docker-only port rows have no host process to terminate.
                if row
                    .port
                    .and_then(|index| process.ports.get(index))
                    .is_some_and(|port| self.docker.ports.is_docker_only(port))
                {
                    continue;
                }
                if seen.insert(process.identity) {
                    self.pending.push(ActionTarget {
                        identity: process.identity,
                        name: process.name.clone(),
                    })
                }
            }
        } else if let Some(process) = self.current() {
            self.pending.push(ActionTarget {
                identity: process.identity,
                name: process.name.clone(),
            })
        }
        if self
            .pending
            .iter()
            .any(|target| target.identity.validate().is_err())
        {
            self.pending.clear();
            self.status = self.language.text("Cannot terminate: selection includes a protected process or an unavailable identity.").into();
            self.error = true;
            return Effect::None;
        }
        if self.pending.is_empty() {
            return Effect::None;
        }
        self.screen = Screen::Confirm;
        Effect::Impact(self.pending.iter().map(|target| target.identity).collect())
    }
    /// Attach impact read for `ids`, ignoring results for an older confirmation.
    pub fn accept_impact(&mut self, ids: &[Identity], impact: Vec<oflh_core::impact::Impact>) {
        if self.screen != Screen::Confirm
            || ids.len() != self.pending.len()
            || ids
                .iter()
                .zip(&self.pending)
                .any(|(id, target)| *id != target.identity)
        {
            return;
        }
        self.impact = ids
            .iter()
            .copied()
            .zip(impact)
            .map(|(id, mut entry)| {
                oflh_core::impact::omit_selected_children(&mut entry, ids);
                (id, entry)
            })
            .collect();
    }
    /// The app a pending helper belongs to, unless only helpers are closed.
    pub fn app_of(&self, identity: Identity) -> Option<&oflh_core::app::AppRoot> {
        if self.helper_only {
            return None;
        }
        self.app_root(identity)
    }
    /// Whether any pending target is a helper of an app.
    pub fn apps_available(&self) -> bool {
        self.pending
            .iter()
            .any(|target| self.app_root(target.identity).is_some())
    }
    fn app_root(&self, identity: Identity) -> Option<&oflh_core::app::AppRoot> {
        if self.parent_action {
            return None;
        }
        self.impact
            .get(&identity)
            .and_then(|impact| impact.app.as_ref())
            .filter(|app| app.identity.validate().is_ok())
    }
    /// Identities to end and how: a helper is replaced by its app, and
    /// several helpers of one app become one action.
    fn kill_targets(&mut self) -> (Vec<Identity>, KillScope) {
        let mut identities = Vec::new();
        let mut scope = KillScope::default();
        for target in &self.pending {
            let (identity, app) = match self.app_of(target.identity) {
                Some(app) => (app.identity, true),
                None => (target.identity, false),
            };
            match identities.iter().position(|known| *known == identity) {
                Some(index) => scope.apps[index] |= app,
                None => {
                    identities.push(identity);
                    scope.apps.push(app)
                }
            }
        }
        self.pending.clear();
        (identities, scope)
    }
    /// Session of the process shown in details, if it has one.
    pub fn detail_session(&mut self) -> Option<oflh_sessions::Session> {
        let pid = self.detail()?.identity.pid;
        self.sessions.of(pid)
    }

    fn prepare_sign_out(&mut self) {
        use crate::session;
        let Some(target) = self.detail_session() else {
            self.status = session::unsupported(self.language).into();
            self.error = true;
            return;
        };
        match self
            .sessions
            .availability(oflh_sessions::Action::SignOut, &target)
        {
            oflh_sessions::Availability::Available => {}
            availability => {
                self.status = session::requirement(self.language, availability)
                    .unwrap_or_else(|| session::unsupported(self.language))
                    .into();
                self.error = true;
                return;
            }
        }
        let pids: Vec<(u32, String)> = self
            .snapshot
            .processes
            .iter()
            .map(|process| (process.identity.pid, process.name.clone()))
            .collect();
        let processes = pids
            .into_iter()
            .filter(|(pid, _)| {
                self.sessions
                    .of(*pid)
                    .is_some_and(|other| other.id == target.id)
            })
            .map(|(pid, name)| format!("{} (PID {pid})", oflh_core::safe(&name)))
            .collect();
        self.sign_out = Some(session::SignOutPrompt {
            session: target,
            processes,
            confirm: false,
        });
    }

    fn sign_out_key(&mut self, key: K) -> Effect {
        let Some(prompt) = &mut self.sign_out else {
            return Effect::None;
        };
        match key {
            K::Esc | K::Char('q' | 'n') => self.sign_out = None,
            K::Tab | K::BackTab | K::Left | K::Right => prompt.confirm = !prompt.confirm,
            K::Enter if prompt.confirm => {
                let key = prompt.key();
                return Effect::SignOut(key);
            }
            K::Enter => self.sign_out = None,
            _ => {}
        }
        Effect::None
    }

    /// Run a confirmed sign-out: single use, revalidated, never elevated.
    pub fn finish_sign_out(&mut self, key: &oflh_sessions::SessionKey) {
        let Some(prompt) = self.sign_out.take() else {
            return;
        };
        if prompt.key() != *key {
            return;
        }
        let result = match self.sessions.source() {
            Some(source)
                if self
                    .sessions
                    .availability(oflh_sessions::Action::SignOut, &prompt.session)
                    == oflh_sessions::Availability::Available =>
            {
                oflh_sessions::sign_out(source.as_ref(), key)
            }
            _ => Err(oflh_sessions::Error::PermissionDenied),
        };
        self.sessions.invalidate();
        match result {
            Ok(()) => {
                self.status = crate::session::done(self.language, &prompt.session.user);
                self.error = false
            }
            Err(error) => {
                self.status = crate::session::failed(self.language, &error);
                self.error = true
            }
        }
    }

    fn confirm_key(&mut self, key: K) -> Effect {
        match key {
            K::Esc | K::Char('q' | 'n') => {
                self.pending.clear();
                self.screen = Screen::Main
            }
            K::Tab | K::Left | K::Right => self.confirm = !self.confirm,
            K::Char('d') => self.impact_details = !self.impact_details,
            K::Char('h') if self.apps_available() => self.helper_only = !self.helper_only,
            // Space expands every group (opening Details if needed) or collapses them.
            K::Char(' ' | 'a') => {
                if self.impact_details {
                    self.impact_all = !self.impact_all
                } else {
                    self.impact_details = true;
                    self.impact_all = true
                }
            }
            K::Up | K::Char('k') => self.scroll = self.scroll.saturating_sub(1),
            K::Down | K::Char('j') => self.scroll += 1,
            K::Home => self.scroll = 0,
            K::End => self.scroll = usize::MAX / 2,
            K::PageUp => self.scroll = self.scroll.saturating_sub(self.page),
            K::PageDown => self.scroll += self.page,
            K::Enter => {
                if !self.confirm {
                    self.pending.clear();
                    self.screen = Screen::Main
                } else if self.width < 38 || self.height < 22 {
                    self.status = self
                        .language
                        .text("Enlarge the terminal to review targets before confirming.")
                        .into();
                    self.error = true
                } else {
                    self.screen = Screen::Main;
                    self.stopping = true;
                    self.status = self.language.text("Requesting termination…").into();
                    let (identities, scope) = self.kill_targets();
                    return Effect::Kill(identities, self.force, scope);
                }
            }
            _ => {}
        }
        Effect::None
    }
}

impl App {
    pub fn complete_wait(&mut self, result: &oflh_core::Result<()>) {
        self.waiting = false;
        self.wait_started = None;
        match result {
            Ok(()) => {
                self.status = self
                    .language
                    .text("FREE: no matching holders remain.")
                    .into();
                self.error = false;
            }
            Err(Error::WaitTimedOut) => {
                self.status = self
                    .language
                    .text("Wait timed out before the target became free.")
                    .into();
                self.error = true;
            }
            Err(Error::Cancelled) => {
                self.status = self.language.text("Waiting cancelled").into();
                self.error = false;
            }
            Err(error) => {
                self.status = localized!(self.language, "Wait failed: {error}", error = error);
                self.error = true;
            }
        }
    }
}

#[cfg(test)]
mod wait_tests {
    use super::*;
    use crossterm::event::{KeyCode, KeyEvent};
    #[test]
    fn w_starts_wait_and_z_cancels_without_terminating() {
        let mut app = App::new(Target::new(".").unwrap(), "test".into());
        assert!(matches!(
            app.key(KeyEvent::new(KeyCode::Char('w'), M::NONE)),
            Effect::Wait
        ));
        assert!(app.waiting);
        assert!(matches!(
            app.key(KeyEvent::new(KeyCode::Char('z'), M::NONE)),
            Effect::CancelWait
        ));
        assert!(!app.waiting);
        app.complete_wait(&Err(Error::WaitTimedOut));
        assert!(app.error);
        assert!(app.status.contains("timed out"));
        app.complete_wait(&Ok(()));
        assert!(!app.error && app.status.starts_with("FREE:"));
    }
}

/// What a stop key does on the selected port row.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PortStop {
    /// The row is not a Docker publication; use process termination.
    Process,
    /// Exactly one container publishes the port.
    Container {
        /// Captured publication to stop.
        binding: PublishedPort,
        /// Container name for the confirmation.
        name: String,
    },
    /// Several containers publish the port, or the binding was not captured.
    Ambiguous,
}

impl App {
    /// The port of the selected row, in the Ports tab or in port details.
    pub fn selected_port(&self) -> Option<&Port> {
        if self.screen == Screen::Details {
            if !self.detail_ports {
                return None;
            }
            let process = self.detail()?;
            return self
                .usage_rows
                .get(self.usage_cursor)
                .and_then(|&index| process.ports.get(index));
        }
        if !self.ports || self.tree.is_some() {
            return None;
        }
        let row = self.rows.get(self.cursor)?;
        let process = self.snapshot.processes.get(row.process)?;
        process.ports.get(row.port?)
    }

    /// Container action for the selected port, if Docker publishes it.
    pub fn port_stop(&self) -> PortStop {
        let Some(port) = self.selected_port() else {
            return PortStop::Process;
        };
        let publications = self.docker.ports.publications(port);
        if publications.is_empty() {
            return PortStop::Process;
        }
        match self.docker.ports.stop_target(port) {
            Some(binding) => PortStop::Container {
                binding: binding.clone(),
                name: binding.name.clone(),
            },
            None => PortStop::Ambiguous,
        }
    }

    /// Open the Docker stop confirmation for the selected port.
    fn prepare_container_stop(&mut self) -> Effect {
        if self.stopping {
            return Effect::None;
        }
        match self.port_stop() {
            PortStop::Container { binding, name } => {
                self.docker.confirm = Some(DockerConfirm::StopPort { binding, name });
                self.docker.confirm_choice = false;
            }
            PortStop::Ambiguous => {
                self.status = self
                    .language
                    .text("Stop the container in your container manager.")
                    .into();
                self.error = true;
            }
            PortStop::Process => {}
        }
        Effect::None
    }

    fn docker_confirm_key(&mut self, key: K) -> Effect {
        let Some(confirm) = self.docker.confirm.clone() else {
            return Effect::None;
        };
        match key {
            K::Esc | K::Char('q' | 'n') => {
                self.docker.confirm = None;
                self.docker.confirm_choice = false;
            }
            K::Tab | K::BackTab | K::Left | K::Right => {
                self.docker.confirm_choice = !self.docker.confirm_choice;
            }
            K::Enter if self.docker.confirm_choice => {
                self.docker.confirm = None;
                self.docker.confirm_choice = false;
                self.stopping = true;
                return Effect::Docker(DockerRequest::Act(confirm));
            }
            K::Enter => {
                self.docker.confirm = None;
                self.docker.confirm_choice = false;
            }
            _ => {}
        }
        Effect::None
    }
}

/// Background Docker requests.
#[derive(Clone, Debug)]
pub enum DockerRequest {
    /// Reload the container list and probe availability.
    List,
    /// Run a confirmed container action.
    Act(DockerConfirm),
}

impl App {
    fn selected_port_has_docker(&self) -> bool {
        !matches!(self.port_stop(), PortStop::Process)
    }

    /// `c`: stop the container behind the selected port, or act on the
    /// selected container in the Docker tab.
    fn container_key(&mut self) -> Effect {
        if self.docker.view {
            return self.docker_tab_action(K::Char('c'));
        }
        self.prepare_container_stop()
    }

    fn docker_tab_action(&mut self, key: K) -> Effect {
        if self.stopping {
            return Effect::None;
        }
        let Some(container) = self.docker.current().cloned() else {
            return Effect::None;
        };
        if crate::docker::can_stop(&container) {
            self.docker.confirm = Some(DockerConfirm::SetRunning {
                id: container.id,
                name: container.name,
                running: false,
            });
            self.docker.confirm_choice = false;
        } else if crate::docker::can_start(&container) && key != K::Char('x') {
            self.docker.confirm = Some(DockerConfirm::SetRunning {
                id: container.id,
                name: container.name,
                running: true,
            });
            self.docker.confirm_choice = false;
        }
        Effect::None
    }

    fn docker_start_selected(&mut self) -> Effect {
        if self.stopping {
            return Effect::None;
        }
        let Some(container) = self.docker.current().cloned() else {
            return Effect::None;
        };
        if crate::docker::can_start(&container) {
            self.docker.confirm = Some(DockerConfirm::SetRunning {
                id: container.id,
                name: container.name,
                running: true,
            });
            self.docker.confirm_choice = false;
        }
        Effect::None
    }

    fn docker_prune(&mut self) -> Effect {
        let (count, bytes) = self.docker.prune_preview();
        if count == 0 || self.stopping {
            return Effect::None;
        }
        self.docker.confirm = Some(DockerConfirm::Prune { count, bytes });
        self.docker.confirm_choice = false;
        Effect::None
    }
}

impl App {
    /// Show the result of a confirmed Docker action in the status line.
    pub fn apply_docker_outcome(&mut self, outcome: crate::docker::DockerOutcome) {
        use crate::docker::{DockerOutcome, bytes};
        match outcome {
            DockerOutcome::Stopped => {
                self.status = self.language.text("Docker container stopped").into();
                self.error = false;
            }
            DockerOutcome::Started => {
                self.status = self.language.text("Docker container started").into();
                self.error = false;
            }
            DockerOutcome::Pruned(size) => {
                self.status = localized!(
                    self.language,
                    "Docker reclaimed {size}.",
                    size = bytes(Some(size))
                );
                self.error = false;
            }
            DockerOutcome::Failed(error) => {
                self.status = safe(&error);
                self.error = true;
            }
        }
        if !self.error {
            self.status.push_str(" · ");
            self.status.push_str(self.language.text("r: Check again"));
        }
    }
}
