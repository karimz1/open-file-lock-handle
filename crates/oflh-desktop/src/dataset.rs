//! Immutable native snapshot and cached search fields. Display paths are never action inputs.
use crate::contract::*;
use oflh_core::{
    Process, Snapshot, safe,
    search::{ProcessIndex, Query, Scratch},
};
use std::{
    cmp::Ordering,
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

/// One grid row kept compact (32 bytes, like the earlier tuple) because the
/// whole result set is sorted. A process row stores its first matching
/// observation in `usage`; its full file list is built only for the visible page.
struct RowMatch {
    process: usize,
    usage: Option<usize>,
    score: u32,
    process_row: bool,
}
/// Compiled column filters, present only when at least one is set.
struct ColumnMatcher<'a> {
    filters: &'a ColumnFilters,
    name: Query,
    path: Query,
    access: Query,
}
impl<'a> ColumnMatcher<'a> {
    fn new(filters: &'a ColumnFilters) -> Option<Self> {
        (*filters != ColumnFilters::default()).then(|| Self {
            filters,
            name: Query::new(&filters.name),
            path: Query::new(&filters.path),
            access: Query::new(&filters.access),
        })
    }
}
const _: () = assert!(std::mem::size_of::<RowMatch>() <= 32);
struct CachedQuery {
    query: TableQuery,
    rows: Arc<[RowMatch]>,
}

/// Snapshot-owned search cache. Cloning the surrounding Arc is cheap for IPC commands.
pub struct Dataset {
    /// Generation that owns every path reference in this dataset.
    pub revision: u32,
    /// Native observations retained losslessly.
    pub snapshot: Snapshot,
    indices: Vec<ProcessIndex>,
    port_indices: Vec<Vec<oflh_core::ports::PortIndex>>,
    docker_ports: BTreeMap<oflh_core::Port, Vec<DockerPortView>>,
    docker_only: BTreeSet<oflh_core::Port>,
    identities: std::collections::HashMap<String, usize>,
    query_cache: Mutex<Option<CachedQuery>>,
    counts: (usize, usize, usize),
}
impl Dataset {
    /// Build an immutable snapshot and its reusable indices.
    pub fn new(revision: u32, snapshot: Snapshot) -> Self {
        Self::with_docker_ports(revision, snapshot, BTreeMap::new())
    }

    pub(crate) fn with_docker_ports(
        revision: u32,
        mut snapshot: Snapshot,
        docker_ports: BTreeMap<oflh_core::Port, Vec<DockerPortView>>,
    ) -> Self {
        let mut docker_only: BTreeSet<_> = docker_ports.keys().cloned().collect();
        for port in snapshot.processes.iter().flat_map(|process| &process.ports) {
            docker_only.remove(port);
        }
        if !docker_only.is_empty() {
            snapshot.processes.push(Process {
                name: "Docker".into(),
                ports: docker_only.iter().cloned().collect(),
                ..Process::default()
            });
            snapshot.normalize();
        }
        let indices = snapshot.processes.iter().map(ProcessIndex::new).collect();
        let identities = snapshot
            .processes
            .iter()
            .enumerate()
            .map(|(index, process)| (identity_key(process.identity), index))
            .collect();
        let port_indices = snapshot
            .processes
            .iter()
            .map(|process| {
                process
                    .ports
                    .iter()
                    .map(|port| {
                        let index = oflh_core::ports::PortIndex::new(process, port);
                        match docker_ports.get(port) {
                            Some(publications) => index.with_labels(
                                std::iter::once("Docker")
                                    .chain(publications.iter().map(|item| item.name.as_str())),
                            ),
                            None => index,
                        }
                    })
                    .collect()
            })
            .collect();
        let counts = (
            snapshot
                .processes
                .iter()
                .filter(|process| !process.usages.is_empty())
                .count(),
            snapshot
                .processes
                .iter()
                .map(|process| process.ports.len())
                .sum(),
            snapshot
                .processes
                .iter()
                .map(|process| process.usages.len())
                .sum(),
        );
        Self {
            query_cache: Mutex::new(None),
            counts,
            port_indices,
            docker_ports,
            docker_only,
            identities,
            revision,
            snapshot,
            indices,
        }
    }
    /// File users in the accepted snapshot, computed once during indexing.
    pub fn file_users(&self) -> usize {
        self.counts.0
    }
    /// Local bindings in the accepted snapshot.
    pub fn port_count(&self) -> usize {
        self.counts.1
    }
    /// Target-matching observations in the accepted snapshot.
    pub fn usage_count(&self) -> usize {
        self.counts.2
    }
    /// One snapshot-local query cache bounds memory while reusing search/sort
    /// results across viewport pages, selection and content-width measurements.
    fn cached_matches(&self, request: &TableQuery) -> Result<Arc<[RowMatch]>, Failure> {
        let mut query = request.clone();
        query.offset = 0;
        query.limit = 0;
        let mut cache = self
            .query_cache
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(cached) = cache.as_ref().filter(|cached| cached.query == query) {
            return Ok(cached.rows.clone());
        }
        let rows: Arc<[RowMatch]> = self.matched(&query)?.into();
        *cache = Some(CachedQuery {
            query,
            rows: rows.clone(),
        });
        Ok(rows)
    }
    /// Resolve a captured lifetime key without accepting a PID-only substitute.
    pub fn process(&self, key: &str) -> Result<(usize, &Process), Failure> {
        let index = self
            .identities
            .get(key)
            .copied()
            .ok_or_else(|| Failure::from(oflh_core::Error::Changed))?;
        Ok((index, &self.snapshot.processes[index]))
    }
    fn matched(&self, request: &TableQuery) -> Result<Vec<RowMatch>, Failure> {
        let filters = &request.columns;
        for text in [&filters.name, &filters.path, &filters.access] {
            if text.len() > 4096 {
                return Err(Failure::invalid(
                    "Column searches are limited to 4096 bytes",
                ));
            }
        }
        for (minimum, maximum) in [
            (filters.cpu_min, filters.cpu_max),
            (filters.memory_min, filters.memory_max),
        ] {
            if minimum
                .into_iter()
                .chain(maximum)
                .any(|value| !value.is_finite() || value < 0.0)
                || minimum.zip(maximum).is_some_and(|(low, high)| low > high)
            {
                return Err(Failure::invalid(
                    "Filter bounds must be non-negative, with minimum no greater than maximum",
                ));
            }
        }
        if request.text.len() > 4096 {
            return Err(Failure::invalid("Search is limited to 4096 bytes"));
        }
        let columns = ColumnMatcher::new(filters);
        let mut scratch = Scratch::default();
        let mut matches = if request.ports {
            self.matched_ports(request)
        } else {
            self.matched_search(request, columns.as_ref(), &mut scratch)
        };
        if request.ports
            && let Some(columns) = &columns
        {
            matches.retain(|matched| {
                self.passes_columns(
                    request,
                    columns,
                    matched.process,
                    matched.usage,
                    &mut scratch,
                )
            });
        }
        Ok(matches)
    }
    /// Whether one row passes the column filters. Process rows are checked per usage.
    fn passes_columns(
        &self,
        request: &TableQuery,
        columns: &ColumnMatcher,
        process: usize,
        usage: Option<usize>,
        scratch: &mut Scratch,
    ) -> bool {
        let filters = columns.filters;
        let row = if request.ports {
            self.port_row(process, usage.unwrap_or_default())
        } else {
            self.row(process, usage)
        };
        let path_text = row
            .port
            .as_ref()
            .map_or(row.path.as_str(), |port| port.address.as_str());
        let access_text = row.port.as_ref().map_or_else(
            || format!("{} {}", row.relation, row.access),
            |port| format!("{} {}", port.protocol, port.state),
        );
        let text_matches = |query: &Query, text: &str, scratch: &mut Scratch| {
            query.is_empty()
                || query.matches(&[oflh_core::search::Field::new(text, false)], scratch)
        };
        let owner = &self.snapshot.processes[process];
        let evidence = if request.ports {
            None
        } else if let Some(usage) = usage {
            owner.usages[usage].lock.as_ref()
        } else {
            owner.usages.iter().find_map(|usage| usage.lock.as_ref())
        };
        let evidence_matches = match filters.evidence {
            EvidenceFilter::Any => true,
            EvidenceFilter::Present => evidence.is_some(),
            EvidenceFilter::None => evidence.is_none(),
            EvidenceFilter::Kernel => {
                matches!(evidence, Some(oflh_core::LockEvidence::Kernel(_)))
            }
            EvidenceFilter::Sharing => {
                matches!(evidence, Some(oflh_core::LockEvidence::SharingConflict(_)))
            }
        };
        filters.pid.is_none_or(|pid| row.pid == pid)
            && within_bounds(row.cpu, filters.cpu_min, filters.cpu_max)
            && within_bounds(
                row.memory.map(|bytes| bytes as f64 / 1048576.0),
                filters.memory_min,
                filters.memory_max,
            )
            && evidence_matches
            && text_matches(&columns.name, &row.name, scratch)
            && text_matches(&columns.path, path_text, scratch)
            && if !request.ports && usage.is_none() && !columns.access.is_empty() {
                owner.usages.iter().any(|usage| {
                    text_matches(
                        &columns.access,
                        &format!("{} {}", usage.relation.label(), usage.access.label()),
                        scratch,
                    )
                })
            } else {
                text_matches(&columns.access, &access_text, scratch)
            }
    }
    /// Usages of one process that match the search, lock filter and column filters.
    /// Ranking only needs the first one, so `first_only` stops there; the full list
    /// is built for the visible page only.
    fn process_files(
        &self,
        request: &TableQuery,
        file_query: &Query,
        columns: Option<&ColumnMatcher>,
        process_index: usize,
        scratch: &mut Scratch,
        first_only: bool,
    ) -> Vec<usize> {
        let process = &self.snapshot.processes[process_index];
        let mut files = Vec::new();
        for (usage_index, fields) in self.indices[process_index].usages.iter().enumerate() {
            if request.locks_only && process.usages[usage_index].lock.is_none() {
                continue;
            }
            if !file_query.matches(fields, scratch) {
                continue;
            }
            if columns.is_some_and(|columns| {
                !self.passes_columns(request, columns, process_index, Some(usage_index), scratch)
            }) {
                continue;
            }
            files.push(usage_index);
            if first_only {
                break;
            }
        }
        files
    }
    /// Search in Rust using exactly the shared word-boundary/wildcard matcher.
    fn matched_search(
        &self,
        request: &TableQuery,
        columns: Option<&ColumnMatcher>,
        scratch: &mut Scratch,
    ) -> Vec<RowMatch> {
        let query = Query::new(&request.text);
        let mut matches = Vec::new();
        for (process_index, index) in self.indices.iter().enumerate() {
            let process = &self.snapshot.processes[process_index];
            if process.usages.is_empty() {
                continue;
            }
            if request
                .process_key
                .as_ref()
                .is_some_and(|key| *key != identity_key(process.identity))
            {
                continue;
            }
            if !index.matches(&query, scratch) {
                continue;
            }
            // As in the TUI, metadata may satisfy terms, but all remaining terms
            // must match one observation rather than unrelated paths in the same process.
            let file_query = query.file_terms(&index.metadata, scratch);
            let relevance = request.sort == Sort::Relevance;
            if !request.handles {
                let first =
                    self.process_files(request, &file_query, columns, process_index, scratch, true);
                if let Some(&first) = first.first() {
                    matches.push(RowMatch {
                        process: process_index,
                        usage: Some(first),
                        process_row: true,
                        score: if relevance {
                            index.score(&query, scratch)
                        } else {
                            0
                        },
                    });
                }
                continue;
            }
            // Metadata is immutable across usages. Ranking is needed only for
            // relevance ordering, and its metadata score is shared by this process.
            let metadata_score = if relevance {
                query.score(&index.metadata, scratch)
            } else {
                0
            };
            for (usage_index, fields) in index.usages.iter().enumerate() {
                if request.locks_only && process.usages[usage_index].lock.is_none() {
                    continue;
                }
                if !file_query.matches(fields, scratch)
                    || columns.is_some_and(|columns| {
                        !self.passes_columns(
                            request,
                            columns,
                            process_index,
                            Some(usage_index),
                            scratch,
                        )
                    })
                {
                    continue;
                }
                matches.push(RowMatch {
                    process: process_index,
                    usage: Some(usage_index),
                    process_row: false,
                    score: if relevance {
                        query.score(fields, scratch).max(metadata_score)
                    } else {
                        0
                    },
                });
            }
        }
        self.sort_file_matches(request, &mut matches);
        matches
    }
    fn sort_file_matches(&self, request: &TableQuery, matches: &mut [RowMatch]) {
        if request.ports {
            return;
        }
        matches.sort_by(|left, right| {
            let first = &self.snapshot.processes[left.process];
            let second = &self.snapshot.processes[right.process];
            let ordering = match request.sort {
                Sort::Relevance => right.score.cmp(&left.score),
                Sort::Port | Sort::Protocol | Sort::Address => Ordering::Equal,
                Sort::Name => first.name.cmp(&second.name),
                Sort::Pid => first.identity.pid.cmp(&second.identity.pid),
                Sort::Path => row_path(first, left.usage).cmp(row_path(second, right.usage)),
                Sort::Memory => first.memory.cmp(&second.memory),
                Sort::Cpu => first
                    .cpu
                    .partial_cmp(&second.cpu)
                    .unwrap_or(Ordering::Equal),
            };
            let ordering = if request.descending {
                ordering.reverse()
            } else {
                ordering
            };
            ordering
                .then_with(|| left.process.cmp(&right.process))
                .then_with(|| left.usage.cmp(&right.usage))
        });
    }
    fn matched_ports(&self, request: &TableQuery) -> Vec<RowMatch> {
        let query = oflh_core::ports::PortQuery::new(&request.text);
        let mut scratch = Scratch::default();
        let mut matches = Vec::new();
        for (process_index, process) in self.snapshot.processes.iter().enumerate() {
            if request.ports_path_only && process.usages.is_empty() {
                continue;
            }
            if request
                .process_key
                .as_ref()
                .is_some_and(|key| *key != identity_key(process.identity))
            {
                continue;
            }
            for (port_index, port) in process.ports.iter().enumerate() {
                if query.matches(
                    port,
                    &self.port_indices[process_index][port_index],
                    &mut scratch,
                ) {
                    matches.push(RowMatch {
                        process: process_index,
                        usage: Some(port_index),
                        score: 0,
                        process_row: false,
                    });
                }
            }
        }
        matches.sort_by(|left, right| {
            let first = &self.snapshot.processes[left.process];
            let second = &self.snapshot.processes[right.process];
            let first_port = &first.ports[left.usage.unwrap_or_default()];
            let second_port = &second.ports[right.usage.unwrap_or_default()];
            let ordering = match request.sort {
                Sort::Relevance | Sort::Port => first_port.number.cmp(&second_port.number),
                Sort::Protocol => first_port.protocol.cmp(&second_port.protocol),
                Sort::Address => first_port.address.cmp(&second_port.address),
                Sort::Name => first.name.cmp(&second.name),
                Sort::Pid => first.identity.pid.cmp(&second.identity.pid),
                Sort::Path => first.executable.cmp(&second.executable),
                Sort::Memory => first.memory.cmp(&second.memory),
                Sort::Cpu => first
                    .cpu
                    .partial_cmp(&second.cpu)
                    .unwrap_or(Ordering::Equal),
            };
            let ordering = if request.descending {
                ordering.reverse()
            } else {
                ordering
            };
            ordering
                .then_with(|| left.process.cmp(&right.process))
                .then_with(|| left.usage.cmp(&right.usage))
        });
        matches
    }
    fn port_row(&self, process_index: usize, port_index: usize) -> Row {
        let mut row = self.row(process_index, None);
        let port = &self.snapshot.processes[process_index].ports[port_index];
        let endpoint = std::net::SocketAddr::new(port.address, port.number).to_string();
        row.key = format!("{}/{}-{endpoint}", row.process_key, port.protocol.label());
        let docker_only = self.docker_only.contains(port);
        if docker_only {
            row.name = "Docker".into();
        }
        row.port = Some(PortView {
            protocol: port.protocol.label(),
            state: if docker_only {
                ""
            } else {
                port.protocol.state()
            },
            address: port.address.to_string(),
            number: port.number,
            endpoint,
            reference: self.path_ref(process_index, &format!("port-{port_index}")),
            docker: self.docker_ports.get(port).cloned().unwrap_or_default(),
            docker_only,
            can_stop_docker: self.can_stop_docker(port),
        });
        row
    }
    fn can_stop_docker(&self, port: &oflh_core::Port) -> bool {
        #[cfg(unix)]
        {
            self.docker_stop_target(port).is_some()
        }
        #[cfg(not(unix))]
        {
            let _ = port;
            false
        }
    }

    #[cfg(unix)]
    pub(crate) fn docker_stop_target(
        &self,
        port: &oflh_core::Port,
    ) -> Option<&oflh_platform::docker::PublishedPort> {
        let [publication] = self.docker_ports.get(port)?.as_slice() else {
            return None;
        };
        publication.binding.as_ref()
    }

    pub(crate) fn wait_port(&self, reference: &str) -> Result<u16, Failure> {
        let port = self.port(reference)?;
        if self.docker_only.contains(port) {
            return Err(Failure::invalid(
                "Waiting for Docker port publications is unavailable",
            ));
        }
        Ok(port.number)
    }

    pub(crate) fn port(&self, reference: &str) -> Result<&oflh_core::Port, Failure> {
        let parts: Vec<_> = reference.split(':').collect();
        if parts.len() != 3 || parts[0].parse::<u32>().ok() != Some(self.revision) {
            return Err(Failure::invalid(
                "This binding belongs to an older snapshot",
            ));
        }
        let process = parts[1]
            .parse::<usize>()
            .ok()
            .and_then(|index| self.snapshot.processes.get(index));
        let index = parts[2]
            .strip_prefix("port-")
            .and_then(|value| value.parse::<usize>().ok());
        process
            .zip(index)
            .and_then(|(process, index)| process.ports.get(index))
            .ok_or_else(|| Failure::invalid("Unknown local binding"))
    }
    /// Return unique process lifetime keys matching the full query, capped at 10,000.
    pub fn keys(&self, request: &TableQuery) -> Result<Vec<String>, Failure> {
        let mut seen = std::collections::HashSet::new();
        let keys: Vec<_> = self
            .cached_matches(request)?
            .iter()
            .map(|matched| identity_key(self.snapshot.processes[matched.process].identity))
            .filter(|key| seen.insert(key.clone()))
            .collect();
        if keys.len() > 10000 {
            return Err(Failure::invalid(
                "Narrow the search to select at most 10,000 processes",
            ));
        }
        Ok(keys)
    }
    /// Return at most 200 sorted rows; the full native snapshot remains in Rust.
    pub fn page(&self, request: &TableQuery) -> Result<Page, Failure> {
        let matches = self.cached_matches(request)?;
        let total = matches.len();
        let rows = matches
            .iter()
            .skip(request.offset)
            .take(request.limit.clamp(1, 200))
            .map(|matched| {
                if request.ports {
                    self.port_row(matched.process, matched.usage.unwrap_or_default())
                } else if matched.process_row {
                    self.process_match_row(request, matched)
                } else {
                    self.row(matched.process, matched.usage)
                }
            })
            .collect();
        Ok(Page {
            revision: self.revision,
            total,
            rows,
        })
    }
    fn process_match_row(&self, request: &TableQuery, matched: &RowMatch) -> Row {
        let mut scratch = Scratch::default();
        let query = Query::new(&request.text);
        let file_query = query.file_terms(&self.indices[matched.process].metadata, &mut scratch);
        let columns = ColumnMatcher::new(&request.columns);
        let files = self.process_files(
            request,
            &file_query,
            columns.as_ref(),
            matched.process,
            &mut scratch,
            false,
        );
        let mut row = self.row(matched.process, files.first().copied());
        // Selection and process-row focus stay stable as the matching file changes.
        row.key = format!("{}/exe", row.process_key);
        row.usages = files.len();
        let evidence_row = files.iter().find_map(|&usage| {
            self.snapshot.processes[matched.process].usages[usage]
                .lock
                .as_ref()
                .map(|_| self.row(matched.process, Some(usage)))
        });
        row.evidence = evidence_row
            .as_ref()
            .and_then(|value| value.evidence.clone());
        row.evidence_label = evidence_row.and_then(|value| value.evidence_label);
        row.matching_files = Some(self.matching_files(matched.process, &files));
        row
    }
    fn matching_files(&self, process_index: usize, usages: &[usize]) -> MatchingFiles {
        let process = &self.snapshot.processes[process_index];
        let mut paths = std::collections::HashMap::<&Path, Option<usize>>::new();
        let mut files: Vec<MatchingFile> = Vec::new();
        for &usage_index in usages {
            let usage = &process.usages[usage_index];
            let file_index = *paths.entry(&usage.path).or_insert_with(|| {
                if files.len() >= 3 {
                    return None;
                }
                files.push(MatchingFile {
                    path: PathValue {
                        display: display(&usage.path),
                        reference: self.path_ref(process_index, &usage_index.to_string()),
                    },
                    references: 0,
                    observations: Vec::new(),
                    more_references: 0,
                });
                Some(files.len() - 1)
            });
            let Some(file_index) = file_index else {
                continue;
            };
            let file = &mut files[file_index];
            file.references += 1;
            let observation = FileObservation {
                relation: usage.relation.label().into(),
                access: usage.access.label().into(),
                evidence: usage.lock.as_ref().map(|value| safe(&value.to_string())),
                evidence_label: usage
                    .lock
                    .as_ref()
                    .map(|value| evidence_label(value).into()),
                deleted: usage.deleted,
            };
            if !file.observations.contains(&observation) {
                if file.observations.len() < 8 {
                    file.observations.push(observation);
                } else {
                    file.more_references += 1;
                }
            }
        }
        MatchingFiles {
            files,
            total: paths.len(),
        }
    }
    /// Build a display row from validated internal indices.
    fn row(&self, process_index: usize, usage_index: Option<usize>) -> Row {
        let process = &self.snapshot.processes[process_index];
        let process_key = identity_key(process.identity);
        let usage = usage_index.and_then(|index| process.usages.get(index));
        let evidence = if usage_index.is_some() {
            usage.and_then(|value| value.lock.as_ref())
        } else {
            process.usages.iter().find_map(|value| value.lock.as_ref())
        };
        let path_index = usage_index
            .map(|index| index.to_string())
            .unwrap_or_else(|| "exe".into());
        Row {
            port: None,
            key: format!("{process_key}/{path_index}"),
            process_key,
            name: safe(&process.name),
            pid: process.identity.pid,
            user: safe(&process.user),
            path: display(row_path(process, usage_index)),
            path_ref: self.path_ref(process_index, &path_index),
            matching_files: None,
            icon_ref: self.path_ref(process_index, "exe"),
            session: None,
            session_kind: None,
            relation: usage
                .map(|value| value.relation.label())
                .unwrap_or("process")
                .into(),
            access: usage
                .map(|value| value.access.label())
                .unwrap_or("unknown")
                .into(),
            evidence: evidence.map(|value| safe(&value.to_string())),
            evidence_label: evidence.map(|value| evidence_label(value).into()),
            deleted: usage.is_some_and(|value| value.deleted),
            memory: process.memory,
            cpu: process.cpu,
            usages: process.usages.len(),
            actionable: process.identity.validate().is_ok(),
        }
    }
    fn path_ref(&self, process: usize, kind: &str) -> String {
        format!("{}:{process}:{kind}", self.revision)
    }
    /// Return metadata without serializing the entire handle collection.
    pub fn details(&self, key: &str) -> Result<Details, Failure> {
        let (index, process) = self.process(key)?;
        Ok(Details {
            ports: process.ports.len(),
            can_inspect_folder: process.inspection_folder().is_some(),
            owner: OwnerView {
                user: safe(&process.user),
                service: oflh_sessions::is_service_account(&process.user),
                session: None,
            },
            session_actions: None,
            process: self.row(index, None),
            executable: PathValue {
                display: display(&process.executable),
                reference: self.path_ref(index, "exe"),
            },
            cwd: PathValue {
                display: display(&process.cwd),
                reference: self.path_ref(index, "cwd"),
            },
            ancestors: process
                .ancestors
                .iter()
                .map(|ancestor| AncestorView {
                    actionable: ancestor.identity.validate().is_ok(),
                    name: safe(&ancestor.name),
                    pid: ancestor.identity.pid,
                    key: identity_key(ancestor.identity),
                })
                .collect(),
        })
    }
    /// Copy unsanitized, lossless text. Ordinary Windows paths use familiar
    /// notation; namespace-dependent paths retain their native prefix.
    pub fn copy_text(
        &self,
        keys: &[String],
        field: &str,
        reference: Option<&str>,
    ) -> Result<String, Failure> {
        if matches!(field, "port" | "endpoint") {
            let binding = self
                .port(reference.ok_or_else(|| Failure::invalid("Select a local binding first"))?)?;
            return Ok(if field == "port" {
                binding.number.to_string()
            } else {
                std::net::SocketAddr::new(binding.address, binding.number).to_string()
            });
        }
        if matches!(field, "path" | "filename") {
            let path =
                self.path(reference.ok_or_else(|| Failure::invalid("Select a path first"))?)?;
            let value = if field == "filename" {
                path.file_name()
                    .ok_or_else(|| Failure::invalid("No filename is available"))?
            } else {
                path.as_os_str()
            };
            return value
                .to_str()
                .map(|text| {
                    if field == "path" {
                        crate::path_text::clipboard(text)
                    } else {
                        text.to_owned()
                    }
                })
                .ok_or_else(|| {
                    Failure::invalid(
                        "This native path cannot be represented losslessly as clipboard text",
                    )
                });
        }
        if keys.is_empty() || keys.len() > 10000 {
            return Err(Failure::invalid("Select between 1 and 10,000 processes"));
        }
        let mut lines = Vec::new();
        for key in keys {
            let (_, process) = self.process(key)?;
            lines.push(match field {
                "pid" => process.identity.pid.to_string(),
                "name" => process.name.clone(),
                "rows" => format!(
                    "{}\t{}\t{}\t{}",
                    process.name,
                    process.identity.pid,
                    process.user,
                    crate::path_text::clipboard(process.executable.to_str().ok_or_else(|| {
                        Failure::invalid(
                            "An executable path cannot be represented losslessly as clipboard text",
                        )
                    })?)
                ),
                _ => return Err(Failure::invalid("Unknown copy field")),
            });
        }
        let text = lines.join("\n");
        if text.len() > 8 * 1024 * 1024 {
            return Err(Failure::invalid(
                "Selection exceeds the 8 MB clipboard limit",
            ));
        }
        Ok(text)
    }
    /// The executable behind a row's `icon_ref`; any other reference is rejected.
    pub fn executable(&self, reference: &str) -> Result<PathBuf, Failure> {
        if !reference.ends_with(":exe") {
            return Err(Failure::invalid("Icons are only available for executables"));
        }
        self.path(reference)
    }
    /// Reject stale/forged references; preserve non-Unicode native paths without round trips.
    pub fn path(&self, reference: &str) -> Result<PathBuf, Failure> {
        let parts: Vec<_> = reference.split(':').collect();
        if parts.len() != 3 || parts[0].parse::<u32>().ok() != Some(self.revision) {
            return Err(Failure::invalid(
                "This path belongs to an older snapshot; select it again",
            ));
        }
        let process = parts[1]
            .parse::<usize>()
            .ok()
            .and_then(|index| self.snapshot.processes.get(index))
            .ok_or_else(|| Failure::invalid("Unknown path reference"))?;
        let path = match parts[2] {
            "exe" => &process.executable,
            "cwd" => &process.cwd,
            index => {
                &process
                    .usages
                    .get(
                        index
                            .parse::<usize>()
                            .map_err(|_| Failure::invalid("Unknown path reference"))?,
                    )
                    .ok_or_else(|| Failure::invalid("Unknown path reference"))?
                    .path
            }
        };
        if path.as_os_str().is_empty() {
            return Err(Failure::invalid("Path is unavailable"));
        }
        Ok(path.clone())
    }
}
fn within_bounds(value: Option<f64>, minimum: Option<f64>, maximum: Option<f64>) -> bool {
    if minimum.is_none() && maximum.is_none() {
        return true;
    }
    value.is_some_and(|value| {
        minimum.is_none_or(|minimum| value >= minimum)
            && maximum.is_none_or(|maximum| value <= maximum)
    })
}
fn row_path(process: &Process, usage: Option<usize>) -> &Path {
    usage
        .and_then(|index| process.usages.get(index))
        .map(|usage| usage.path.as_path())
        .unwrap_or(&process.executable)
}
fn evidence_label(evidence: &oflh_core::LockEvidence) -> &'static str {
    match evidence {
        oflh_core::LockEvidence::Kernel(_) => "Kernel lock",
        oflh_core::LockEvidence::SharingConflict(_) => "Sharing conflict; owner unverified",
    }
}
pub(crate) fn display(path: &Path) -> String {
    crate::path_text::display(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use oflh_core::{Identity, LockEvidence, Relation, Usage};
    fn fixture() -> Dataset {
        Dataset::new(
            7,
            Snapshot {
                processes: vec![Process {
                    identity: Identity {
                        pid: 42,
                        started: u64::MAX,
                        started_sub: 0,
                    },
                    name: "FixtureWorker\u{202e}".into(),
                    user: "fixture".into(),
                    executable: PathBuf::from("/fixture/worker"),
                    usages: vec![
                        Usage {
                            path: PathBuf::from("/fixture/FileLockExampleCli.dll"),
                            ..Usage::default()
                        },
                        Usage {
                            path: PathBuf::from("/fixture/other.bin"),
                            lock: Some(LockEvidence::Kernel("POSIX WRITE".into())),
                            relation: Relation::Locked,
                            ..Usage::default()
                        },
                    ],
                    ..Process::default()
                }],
                warnings: vec![],
            },
        )
    }
    #[test]
    fn relevance_and_column_sorts_keep_metadata_and_file_matches_with_stable_order() {
        let dataset = Dataset::new(
            1,
            Snapshot {
                processes: [
                    (10, "worker", "z", "zzz.bin"),
                    (20, "other", "a", "worker.bin"),
                ]
                .into_iter()
                .map(|(pid, name, exe, file)| Process {
                    identity: Identity {
                        pid,
                        started: 10,
                        ..Identity::default()
                    },
                    name: name.into(),
                    executable: PathBuf::from(format!("/fixture/{exe}")),
                    usages: vec![Usage {
                        path: PathBuf::from(format!("/fixture/{file}")),
                        ..Usage::default()
                    }],
                    ..Process::default()
                })
                .collect(),
                warnings: vec![],
            },
        );
        for handles in [false, true] {
            for (sort, expected) in [
                (Sort::Relevance, [10, 20]),
                (Sort::Pid, [10, 20]),
                (Sort::Name, [20, 10]),
                (Sort::Path, [20, 10]),
                (Sort::Cpu, [10, 20]),
                (Sort::Memory, [10, 20]),
            ] {
                let mut query = TableQuery {
                    handles,
                    sort,
                    text: "worker".into(),
                    limit: 200,
                    ..TableQuery::default()
                };
                for descending in [false, true] {
                    query.descending = descending;
                    let page = dataset.page(&query).unwrap();
                    assert_eq!(page.total, 2);
                    let mut expected = expected;
                    if descending && !matches!(sort, Sort::Cpu | Sort::Memory) {
                        expected.reverse();
                    }
                    assert_eq!(
                        page.rows.iter().map(|row| row.pid).collect::<Vec<_>>(),
                        expected
                    );
                }
            }
        }
    }
    #[test]
    fn column_filters_disambiguate_shared_paths_and_bound_unknown_metrics() {
        let mut snapshot = fixture().snapshot;
        let mut second = snapshot.processes[0].clone();
        second.name = "OtherWorker".into();
        second.identity.pid += 1;
        snapshot.processes[0].memory = Some(64 * 1048576);
        snapshot.processes[0].cpu = Some(2.5);
        snapshot.processes.push(second);
        let dataset = Dataset::new(7, snapshot);
        // Both processes reference the same path: global search correctly keeps both.
        let mut request = TableQuery {
            text: "FileLockExample".into(),
            ..TableQuery::default()
        };
        assert_eq!(dataset.page(&request).unwrap().total, 2);
        request.columns.name = "Fixture*".into();
        assert_eq!(dataset.page(&request).unwrap().total, 1);
        assert_eq!(dataset.keys(&request).unwrap().len(), 1);
        request.columns.name.clear();
        request.columns.memory_min = Some(64.0);
        request.columns.memory_max = Some(64.0);
        request.columns.cpu_min = Some(2.5);
        request.columns.cpu_max = Some(2.5);
        assert_eq!(dataset.page(&request).unwrap().total, 1);
        request.columns.memory_min = Some(65.0);
        assert!(dataset.page(&request).is_err());
        request.columns = ColumnFilters {
            cpu_min: Some(0.0),
            ..ColumnFilters::default()
        };
        assert_eq!(dataset.page(&request).unwrap().total, 1); // Unknown is not zero.
        request.columns = ColumnFilters {
            evidence: EvidenceFilter::Kernel,
            path: "other.bin".into(),
            ..ColumnFilters::default()
        };
        request.text.clear();
        request.handles = true;
        assert_eq!(dataset.page(&request).unwrap().total, 2);
        request.columns.evidence = EvidenceFilter::None;
        assert_eq!(dataset.page(&request).unwrap().total, 0);
        request.columns = ColumnFilters::default();
        request.process_key = Some("999999:123:0".into());
        assert_eq!(dataset.page(&request).unwrap().total, 0);
        request.ports = true;
        assert_eq!(dataset.page(&request).unwrap().total, 0);
    }
    #[test]
    fn shared_search_applies_remaining_terms_to_individual_usages() {
        let dataset = fixture();
        let request = TableQuery {
            text: "FixtureWorker FLEC*dll".into(),
            handles: true,
            limit: 200,
            ..TableQuery::default()
        };
        let page = dataset.page(&request).unwrap();
        assert_eq!(page.total, 1);
        assert!(page.rows[0].path.ends_with("FileLockExampleCli.dll"));
        assert_eq!(page.rows[0].name, "FixtureWorker�");
        assert_eq!(page.rows[0].memory, None);
        assert!(serde_json::to_value(&page).unwrap()["rows"][0]["memory"].is_null());
        let request = TableQuery {
            locks_only: true,
            ..TableQuery::default()
        };
        assert_eq!(
            dataset.page(&request).unwrap().rows[0].evidence.as_deref(),
            Some("POSIX WRITE")
        );
    }
    #[test]
    fn process_queries_do_not_join_terms_across_unrelated_file_usages() {
        let dataset = fixture();
        let page = dataset
            .page(&TableQuery {
                text: "FileLockExampleCli.dll other.bin".into(),
                ..TableQuery::default()
            })
            .unwrap();
        assert_eq!(page.total, 0);
        let page = dataset
            .page(&TableQuery {
                text: "FixtureWorker FLEC*dll".into(),
                ..TableQuery::default()
            })
            .unwrap();
        assert_eq!(page.total, 1);
    }
    #[test]
    fn process_paths_preview_only_matching_files_and_group_references_without_losing_evidence() {
        let mut snapshot = fixture().snapshot;
        let pdf = PathBuf::from("/fixture/Bestellbestätigung .pdf");
        snapshot.processes[0].usages.extend([
            Usage {
                path: pdf.clone(),
                ..Usage::default()
            },
            Usage {
                path: pdf.clone(),
                relation: Relation::Mapped,
                ..Usage::default()
            },
            Usage {
                path: pdf.clone(),
                relation: Relation::NativeFileUser,
                lock: Some(LockEvidence::SharingConflict(oflh_core::AccessKind::Delete)),
                ..Usage::default()
            },
            Usage {
                path: "/fixture/Bestellung-2.pdf".into(),
                ..Usage::default()
            },
        ]);
        let dataset = Dataset::new(7, snapshot);
        let mut query = TableQuery {
            text: "FixtureWorker bestell".into(),
            limit: 200,
            ..TableQuery::default()
        };
        let page = dataset.page(&query).unwrap();
        assert_eq!(page.total, 1);
        let row = &page.rows[0];
        assert_eq!(row.key, "42:18446744073709551615:0/exe");
        assert_eq!(row.usages, 4);
        assert_eq!(dataset.path(&row.path_ref).unwrap(), pdf);
        assert_eq!(row.path, display(&pdf));
        assert_eq!(
            row.evidence_label.as_deref(),
            Some("Sharing conflict; owner unverified")
        );
        let matching = row.matching_files.as_ref().unwrap();
        assert_eq!(matching.total, 2);
        assert_eq!(matching.files[0].references, 3);
        assert_eq!(matching.files[0].observations.len(), 3);
        assert_eq!(matching.files[0].observations[1].relation, "mapped");
        assert!(
            matching.files[0].observations[2]
                .evidence
                .as_ref()
                .unwrap()
                .contains("owner unverified")
        );
        assert_eq!(
            dataset.path(&matching.files[0].path.reference).unwrap(),
            pdf
        );
        assert_eq!(
            dataset
                .details(&row.process_key)
                .unwrap()
                .executable
                .display,
            display(Path::new("/fixture/worker"))
        );
        query.locks_only = true;
        let locked = dataset.page(&query).unwrap();
        assert_eq!(locked.rows[0].key, row.key);
        let matching = locked.rows[0].matching_files.as_ref().unwrap();
        assert_eq!(matching.total, 1);
        assert_eq!(matching.files[0].references, 1);
        assert_eq!(
            matching.files[0].observations[0].relation,
            "native file user"
        );
        query.locks_only = false;
        query.text = "FileLockExample".into();
        let unlocked = dataset.page(&query).unwrap();
        assert!(unlocked.rows[0].evidence.is_none()); // Unrelated locked files must not leak evidence.
        assert_eq!(unlocked.rows[0].key, row.key);
        assert_eq!(unlocked.rows[0].matching_files.as_ref().unwrap().total, 1);
    }
    #[test]
    fn process_file_previews_are_bounded_and_column_filters_narrow_the_same_observation() {
        let mut snapshot = fixture().snapshot;
        snapshot.processes[0].usages = (0..10)
            .map(|index| Usage {
                path: "/fixture/first.pdf".into(),
                lock: Some(LockEvidence::Kernel(format!("range {index}"))),
                ..Usage::default()
            })
            .chain((0..5).map(|index| Usage {
                path: format!("/fixture/extra-{index}.pdf").into(),
                ..Usage::default()
            }))
            .collect();
        let dataset = Dataset::new(7, snapshot);
        let mut query = TableQuery {
            text: "pdf".into(),
            ..TableQuery::default()
        };
        let page = dataset.page(&query).unwrap();
        let matching = page.rows[0].matching_files.as_ref().unwrap();
        assert_eq!(matching.total, 6);
        assert_eq!(matching.files.len(), 3);
        assert_eq!(matching.files[0].references, 10);
        assert_eq!(matching.files[0].observations.len(), 8);
        assert_eq!(matching.files[0].more_references, 2);
        query.columns.path = "extra-4".into();
        let filtered = dataset.page(&query).unwrap();
        assert_eq!(filtered.total, 1);
        let row = &filtered.rows[0];
        assert!(row.path.ends_with("extra-4.pdf"));
        assert!(row.evidence.is_none());
        query.columns.evidence = EvidenceFilter::Kernel;
        assert_eq!(dataset.page(&query).unwrap().total, 0);
        query.columns = ColumnFilters::default();
        query.handles = true;
        let handles = dataset.page(&query).unwrap();
        assert_eq!(handles.total, 15);
        assert!(handles.rows[0].matching_files.is_none());
    }
    #[test]
    fn path_references_reject_stale_and_invalid_indices() {
        let dataset = fixture();
        assert_eq!(
            dataset.path("7:0:0").unwrap(),
            PathBuf::from("/fixture/FileLockExampleCli.dll")
        );
        for reference in ["6:0:0", "7:9:0", "7:0:999", "7:0:../../file", "7:0:cwd"] {
            assert!(dataset.path(reference).is_err(), "{reference}");
        }
    }
    #[test]
    fn icon_references_resolve_only_to_the_row_executable() {
        let dataset = fixture();
        let page = dataset.page(&TableQuery::default()).unwrap();
        let row = &page.rows[0];
        assert!(row.icon_ref.ends_with(":exe"));
        let executable = dataset.executable(&row.icon_ref).unwrap();
        assert_eq!(executable, dataset.path(&row.icon_ref).unwrap());
        // A file usage reference is never handed to the icon lookup.
        assert!(dataset.executable(&row.path_ref).is_err() || row.path_ref == row.icon_ref);
        assert!(dataset.executable("7:0:0").is_err());
        assert!(dataset.executable("6:0:exe").is_err());
    }
    #[test]
    fn paging_is_bounded_and_select_all_deduplicates_processes() {
        let mut snapshot = fixture().snapshot;
        let process = snapshot.processes[0].clone();
        snapshot.processes = (10..510)
            .map(|pid| Process {
                identity: Identity {
                    pid,
                    ..process.identity
                },
                ..process.clone()
            })
            .collect();
        let dataset = Dataset::new(8, snapshot);
        let query = TableQuery {
            sort: Sort::Pid,
            offset: 499,
            limit: usize::MAX,
            ..TableQuery::default()
        };
        let page = dataset.page(&query).unwrap();
        assert_eq!(page.total, 500);
        assert_eq!(page.rows.len(), 1);
        assert_eq!(page.rows[0].pid, 509);
        assert_eq!(
            dataset
                .page(&TableQuery {
                    offset: 0,
                    ..query.clone()
                })
                .unwrap()
                .rows
                .len(),
            200
        );
        assert_eq!(
            dataset
                .keys(&TableQuery {
                    handles: true,
                    ..query
                })
                .unwrap()
                .len(),
            500
        );
    }
    #[test]
    fn copy_uses_original_text_and_validates_all_keys() {
        let dataset = fixture();
        let key = identity_key(dataset.snapshot.processes[0].identity);
        assert_eq!(
            dataset.copy_text(&[key], "name", None).unwrap(),
            "FixtureWorker\u{202e}"
        );
        assert!(dataset.copy_text(&["42:1:0".into()], "pid", None).is_err());
        assert_eq!(
            dataset.copy_text(&[], "filename", Some("7:0:0")).unwrap(),
            "FileLockExampleCli.dll"
        );
    }
    #[cfg(windows)]
    #[test]
    fn familiar_windows_text_never_replaces_native_path_references() {
        let native = PathBuf::from(r"\\?\C:\Projects\file ü.bin");
        let mut snapshot = fixture().snapshot;
        snapshot.processes[0].executable = native.clone();
        snapshot.processes[0].cwd = PathBuf::from(r"\\?\UNC\server\share\folder");
        snapshot.processes[0].usages[0].path = native.clone();
        let dataset = Dataset::new(9, snapshot);
        let key = identity_key(dataset.snapshot.processes[0].identity);
        let page = dataset.page(&TableQuery::default()).unwrap();
        assert_eq!(page.rows[0].path, r"C:\Projects\file ü.bin");
        let details = dataset.details(&key).unwrap();
        assert_eq!(details.executable.display, r"C:\Projects\file ü.bin");
        assert_eq!(details.cwd.display, r"\\server\share\folder");
        assert_eq!(
            dataset.copy_text(&[], "path", Some("9:0:0")).unwrap(),
            r"C:\Projects\file ü.bin"
        );
        assert_eq!(dataset.path("9:0:0").unwrap(), native);
        assert!(
            dataset
                .copy_text(&[key], "rows", None)
                .unwrap()
                .ends_with(r"C:\Projects\file ü.bin")
        );
    }
    #[cfg(windows)]
    #[test]
    fn unpaired_utf16_paths_are_retained_and_never_copied_lossily() {
        use std::os::windows::ffi::OsStringExt;
        let mut units: Vec<u16> = r"\\?\C:\fixture\".encode_utf16().collect();
        units.push(0xd800);
        let path = PathBuf::from(std::ffi::OsString::from_wide(&units));
        let mut snapshot = fixture().snapshot;
        snapshot.processes[0].usages[0].path = path.clone();
        let dataset = Dataset::new(9, snapshot);
        assert_eq!(dataset.path("9:0:0").unwrap(), path);
        assert!(dataset.copy_text(&[], "path", Some("9:0:0")).is_err());
    }
    #[cfg(unix)]
    #[test]
    fn non_unicode_paths_are_retained_and_never_copied_lossily() {
        use std::os::unix::ffi::OsStringExt;
        let path = PathBuf::from(std::ffi::OsString::from_vec(b"/fixture/\xff".to_vec()));
        let mut snapshot = fixture().snapshot;
        snapshot.processes[0].usages[0].path = path.clone();
        let dataset = Dataset::new(9, snapshot);
        assert_eq!(dataset.path("9:0:0").unwrap(), path);
        assert!(dataset.copy_text(&[], "path", Some("9:0:0")).is_err());
    }
}

#[cfg(test)]
mod evidence_tests {
    use super::*;
    use oflh_core::{AccessKind, Identity, LockEvidence, Usage};
    #[test]
    fn process_evidence_filter_deduplicates_and_preserves_owner_uncertainty() {
        let process = Process {
            identity: Identity {
                pid: 42,
                started: 1,
                started_sub: 0,
            },
            usages: vec![
                Usage {
                    lock: Some(LockEvidence::SharingConflict(AccessKind::Delete)),
                    ..Usage::default()
                };
                2
            ],
            ..Process::default()
        };
        let dataset = Dataset::new(
            1,
            Snapshot {
                processes: vec![process],
                warnings: vec![],
            },
        );
        let page = dataset
            .page(&TableQuery {
                locks_only: true,
                ..TableQuery::default()
            })
            .unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(
            page.rows[0].evidence_label.as_deref(),
            Some("Sharing conflict; owner unverified")
        );
        assert_eq!(
            dataset
                .page(&TableQuery {
                    locks_only: true,
                    handles: true,
                    ..TableQuery::default()
                })
                .unwrap()
                .total,
            2
        );
    }
}

#[cfg(test)]
mod port_tests {
    use super::*;
    use oflh_core::{Identity, Port, Protocol, Usage};
    fn fixture() -> Dataset {
        let make_port = |number, protocol| Port {
            protocol,
            address: "::1".parse().unwrap(),
            number,
        };
        Dataset::new(
            4,
            Snapshot {
                processes: vec![
                    Process {
                        identity: Identity {
                            pid: 42,
                            started: u64::MAX,
                            started_sub: 0,
                        },
                        name: "server".into(),
                        ports: vec![make_port(80, Protocol::Tcp), make_port(8080, Protocol::Tcp)],
                        usages: vec![Usage::default()],
                        ..Process::default()
                    },
                    Process {
                        name: "owner unavailable".into(),
                        ports: vec![make_port(8080, Protocol::Udp)],
                        ..Process::default()
                    },
                ],
                warnings: vec![],
            },
        )
    }
    #[test]
    fn numeric_fragments_exact_queries_and_scopes_use_shared_port_semantics() {
        let dataset = fixture();
        let query = TableQuery {
            ports: true,
            limit: 200,
            text: "80".into(),
            ..TableQuery::default()
        };
        assert_eq!(dataset.page(&query).unwrap().total, 3);
        assert_eq!(
            dataset
                .page(&TableQuery {
                    text: "port:80".into(),
                    ..query.clone()
                })
                .unwrap()
                .total,
            1
        );
        assert_eq!(
            dataset
                .page(&TableQuery {
                    text: "port:8080 tcp server".into(),
                    ..query.clone()
                })
                .unwrap()
                .total,
            1
        );
        assert_eq!(
            dataset
                .page(&TableQuery {
                    ports_path_only: true,
                    ..query.clone()
                })
                .unwrap()
                .total,
            2
        );
        assert_eq!(
            dataset
                .page(&TableQuery {
                    text: "port:65536".into(),
                    ..query
                })
                .unwrap()
                .total,
            0
        );
        // File tables must not misrepresent port-only owners as target users.
        assert_eq!(dataset.page(&TableQuery::default()).unwrap().total, 1);
    }
    #[test]
    fn docker_publications_are_searchable_and_do_not_create_actionable_owners() {
        let existing = fixture();
        let native = existing.snapshot.processes[0].ports[1].clone();
        let published = Port {
            number: 3001,
            ..native.clone()
        };
        let publication = DockerPortView {
            name: "imgcompress".into(),
            container_port: 5000,
            #[cfg(unix)]
            binding: None,
        };
        let dataset = Dataset::with_docker_ports(
            4,
            existing.snapshot,
            BTreeMap::from([
                (native, vec![publication.clone()]),
                (published, vec![publication.clone()]),
            ]),
        );
        let request = TableQuery {
            ports: true,
            text: "docker imgcompress".into(),
            limit: 200,
            ..TableQuery::default()
        };
        let page = dataset.page(&request).unwrap();
        assert_eq!(page.total, 2); // The UDP socket on 8080 is independent.
        let container = &page.rows[0];
        let port = container.port.as_ref().unwrap();
        assert_eq!(port.docker, vec![publication]);
        assert!(port.docker_only);
        assert_eq!(container.pid, 0);
        assert!(!container.actionable);
        assert!(dataset.wait_port(&port.reference).is_err());
        assert_eq!(
            dataset
                .copy_text(&[], "endpoint", Some(&port.reference))
                .unwrap(),
            "[::1]:3001"
        );

        let native = &page.rows[1];
        assert_eq!(native.pid, 42);
        let port = native.port.as_ref().unwrap();
        assert!(!port.docker_only);
        assert_eq!(dataset.wait_port(&port.reference).unwrap(), 8080);
        assert_eq!(
            dataset
                .page(&TableQuery {
                    ports_path_only: true,
                    ..request
                })
                .unwrap()
                .total,
            1,
        );
    }

    #[test]
    fn ipv6_copy_and_unknown_owner_safety_are_preserved() {
        let dataset = fixture();
        let page = dataset
            .page(&TableQuery {
                ports: true,
                text: "udp".into(),
                ..TableQuery::default()
            })
            .unwrap();
        let row = &page.rows[0];
        assert!(!row.actionable);
        assert_eq!(row.process_key, "0:0:0");
        let port = row.port.as_ref().unwrap();
        assert_eq!(port.state, "BOUND");
        assert_eq!(
            dataset
                .copy_text(&[], "endpoint", Some(&port.reference))
                .unwrap(),
            "[::1]:8080"
        );
        assert!(
            dataset
                .copy_text(&[], "endpoint", Some("3:0:port-0"))
                .is_err()
        );
        assert!(
            !dataset
                .details(&row.process_key)
                .unwrap()
                .can_inspect_folder
        );
    }
}

#[cfg(test)]
mod query_cache_tests {
    use super::*;
    use oflh_core::{Identity, Usage};
    fn large_dataset(revision: u32) -> Dataset {
        Dataset::new(
            revision,
            Snapshot {
                processes: (0..1000)
                    .map(|index| Process {
                        identity: Identity {
                            pid: 4000 + index,
                            started: 10,
                            started_sub: 0,
                        },
                        name: format!("worker-{index:04}"),
                        usages: (0..20)
                            .map(|usage| Usage {
                                path: PathBuf::from(format!(
                                    "/fixture/{index:04}/file-{usage:02}.bin"
                                )),
                                ..Usage::default()
                            })
                            .collect(),
                        ..Process::default()
                    })
                    .collect(),
                warnings: vec![],
            },
        )
    }
    #[test]
    fn selection_safety_limit_does_not_truncate_inspection_or_late_pages() {
        let dataset = Dataset::new(
            1,
            Snapshot {
                processes: (4000..14001)
                    .map(|pid| Process {
                        identity: Identity {
                            pid,
                            started: 10,
                            started_sub: 0,
                        },
                        name: "worker".into(),
                        usages: vec![Usage {
                            path: PathBuf::from("/fixture/shared.bin"),
                            ..Usage::default()
                        }],
                        ..Process::default()
                    })
                    .collect(),
                warnings: vec![],
            },
        );
        let query = TableQuery {
            sort: Sort::Pid,
            offset: 9999,
            limit: usize::MAX,
            ..TableQuery::default()
        };
        let page = dataset.page(&query).unwrap();
        assert_eq!(dataset.file_users(), 10001);
        assert_eq!(page.total, 10001);
        assert_eq!(
            page.rows.iter().map(|row| row.pid).collect::<Vec<_>>(),
            [13999, 14000]
        );
        let error = dataset.keys(&query).unwrap_err();
        assert_eq!(error.kind, "invalid_request");
        assert!(error.message.contains("10,000"));
        assert_eq!(dataset.page(&query).unwrap().total, 10001);
        let narrowed = TableQuery {
            columns: ColumnFilters {
                pid: Some(14000),
                ..ColumnFilters::default()
            },
            ..query
        };
        assert_eq!(dataset.keys(&narrowed).unwrap(), ["14000:10:0"]);
    }
    #[test]
    fn skipping_relevance_scores_preserves_all_per_observation_matches_and_selection() {
        let dataset = large_dataset(1);
        for handles in [false, true] {
            for descending in [false, true] {
                for sort in [
                    Sort::Relevance,
                    Sort::Pid,
                    Sort::Name,
                    Sort::Path,
                    Sort::Cpu,
                    Sort::Memory,
                ] {
                    let query = TableQuery {
                        handles,
                        descending,
                        sort,
                        text: "worker file-19".into(),
                        offset: 950,
                        limit: 200,
                        ..TableQuery::default()
                    };
                    let matches = dataset.cached_matches(&query).unwrap();
                    // Metadata supplies "worker"; exactly one observation supplies
                    // "file-19". Ranking must never change the membership set.
                    assert_eq!(matches.len(), 1000);
                    let indices: std::collections::BTreeSet<_> = matches
                        .iter()
                        .map(|matched| {
                            assert_eq!(matched.usage, Some(19));
                            assert_eq!(matched.process_row, !handles);
                            if sort == Sort::Relevance {
                                assert!(matched.score > 0);
                            } else {
                                assert_eq!(matched.score, 0);
                            }
                            matched.process
                        })
                        .collect();
                    assert_eq!(indices, (0..1000).collect());
                    let page = dataset.page(&query).unwrap();
                    assert_eq!(page.total, 1000);
                    assert_eq!(page.rows.len(), 50);
                    let keys = dataset.keys(&query).unwrap();
                    assert_eq!(keys.len(), 1000); // Selection includes offscreen matches.
                    assert!(keys.contains(&"4000:10:0".to_owned()));
                    assert!(keys.contains(&"4999:10:0".to_owned()));
                    assert!(Arc::ptr_eq(
                        &matches,
                        &dataset.cached_matches(&query).unwrap()
                    ));
                    let split_terms = TableQuery {
                        text: "worker file-01 file-19".into(),
                        ..query
                    };
                    assert_eq!(dataset.page(&split_terms).unwrap().total, 0);
                }
            }
        }
    }
    #[test]
    fn a_new_snapshot_cannot_reuse_cached_lifetime_keys_or_native_path_references() {
        let original = large_dataset(7);
        let query = TableQuery {
            handles: true,
            process_key: Some("4000:10:0".into()),
            ..TableQuery::default()
        };
        let old_page = original.page(&query).unwrap();
        assert_eq!(old_page.total, 20);
        assert_eq!(original.keys(&query).unwrap(), ["4000:10:0"]);
        let old_reference = old_page.rows[0].path_ref.clone();
        let mut snapshot = original.snapshot.clone();
        snapshot.processes[0].identity.started = 11;
        snapshot.processes[0].usages[0].path = PathBuf::from("/fixture/reused-pid.bin");
        let refreshed = Dataset::new(8, snapshot);
        assert_eq!(refreshed.page(&query).unwrap().total, 0);
        assert!(refreshed.keys(&query).unwrap().is_empty());
        assert!(refreshed.details("4000:10:0").is_err());
        assert!(refreshed.path(&old_reference).is_err());
        let new_query = TableQuery {
            process_key: Some("4000:11:0".into()),
            ..query
        };
        let new_page = refreshed.page(&new_query).unwrap();
        assert_eq!(new_page.revision, 8);
        assert_eq!(new_page.total, 20);
        assert_eq!(refreshed.keys(&new_query).unwrap(), ["4000:11:0"]);
        assert_eq!(
            refreshed.path(&new_page.rows[0].path_ref).unwrap(),
            PathBuf::from("/fixture/reused-pid.bin")
        );
        assert_eq!(
            original.path(&old_reference).unwrap(),
            PathBuf::from("/fixture/0000/file-00.bin")
        );
    }
    #[test]
    fn pages_and_selection_reuse_the_full_query_without_aliasing_filter_changes() {
        let dataset = large_dataset(1);
        let mut query = TableQuery {
            handles: true,
            sort: Sort::Pid,
            ..TableQuery::default()
        };
        let original = dataset.cached_matches(&query).unwrap();
        assert_eq!(original.len(), 20000);
        query.offset = 199;
        query.limit = 2;
        assert!(Arc::ptr_eq(
            &original,
            &dataset.cached_matches(&query).unwrap()
        ));
        let boundary = dataset.page(&query).unwrap();
        assert_eq!(boundary.total, 20000);
        assert_eq!(boundary.rows.len(), 2);
        assert_eq!(boundary.rows[0].pid, 4009);
        assert_eq!(boundary.rows[1].pid, 4010);
        assert_eq!(dataset.keys(&query).unwrap().len(), 1000);
        assert!(Arc::ptr_eq(
            &original,
            &dataset.cached_matches(&query).unwrap()
        ));
        query.columns.pid = Some(4010);
        let filtered = dataset.cached_matches(&query).unwrap();
        assert_eq!(filtered.len(), 20);
        assert!(!Arc::ptr_eq(&original, &filtered));
        query.columns.pid = None;
        query.descending = true;
        assert_eq!(
            dataset
                .page(&TableQuery { offset: 0, ..query })
                .unwrap()
                .rows[0]
                .pid,
            4999
        );
        let refreshed = large_dataset(2);
        assert!(!Arc::ptr_eq(
            &original,
            &refreshed
                .cached_matches(&TableQuery {
                    handles: true,
                    sort: Sort::Pid,
                    ..TableQuery::default()
                })
                .unwrap()
        ));
        assert_eq!(refreshed.usage_count(), 20000);
    }
    #[test]
    fn cached_queries_do_not_bypass_validation_or_leak_between_ports_and_files() {
        let dataset = large_dataset(1);
        dataset.page(&TableQuery::default()).unwrap();
        let ports = dataset
            .page(&TableQuery {
                ports: true,
                ..TableQuery::default()
            })
            .unwrap();
        assert_eq!(ports.total, 0);
        assert!(
            dataset
                .page(&TableQuery {
                    text: "a".repeat(4097),
                    ..TableQuery::default()
                })
                .is_err()
        );
        assert!(
            dataset
                .page(&TableQuery {
                    columns: ColumnFilters {
                        cpu_min: Some(f64::NAN),
                        ..ColumnFilters::default()
                    },
                    ..TableQuery::default()
                })
                .is_err()
        );
    }
}
