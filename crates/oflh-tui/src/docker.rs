//! Docker tab and container actions for the terminal app.
use crate::view::messages::{Language, localized};
use oflh_core::{Cancellation, Result};
use oflh_platform::docker::{Container, PublishedPort};
use oflh_platform::docker_ports::DockerPorts;

/// Engine operations used by the terminal app. Tests supply a fake.
pub trait DockerEngine: Send {
    /// Whether a local Docker Engine responds.
    fn available(&mut self) -> bool;
    /// Published host ports reported by the Engine.
    fn published_ports(&mut self, cancel: &Cancellation) -> Result<Vec<PublishedPort>>;
    /// Running and stopped containers.
    fn containers(&mut self) -> Result<Vec<Container>>;
    /// Start or gracefully stop a container by full ID.
    fn set_running(&mut self, id: &str, running: bool) -> Result<()>;
    /// Stop the container of a captured published-port binding.
    fn stop_published(&mut self, binding: &PublishedPort, cancel: &Cancellation) -> Result<()>;
    /// Remove stopped containers and return reclaimed bytes.
    fn prune_stopped(&mut self) -> Result<u64>;
}

/// Production access to the local Docker Engine.
pub struct LocalDocker;

impl DockerEngine for LocalDocker {
    fn available(&mut self) -> bool {
        oflh_platform::docker::available()
    }
    fn published_ports(&mut self, cancel: &Cancellation) -> Result<Vec<PublishedPort>> {
        oflh_platform::docker::published_ports(cancel)
    }
    fn containers(&mut self) -> Result<Vec<Container>> {
        oflh_platform::docker::containers()
    }
    fn set_running(&mut self, id: &str, running: bool) -> Result<()> {
        oflh_platform::docker::set_running(id, running)
    }
    fn stop_published(&mut self, binding: &PublishedPort, cancel: &Cancellation) -> Result<()> {
        oflh_platform::docker::stop_container(binding, cancel)
    }
    fn prune_stopped(&mut self) -> Result<u64> {
        oflh_platform::docker::prune_stopped()
    }
}

/// Result of a confirmed Docker action.
#[derive(Debug)]
pub enum DockerOutcome {
    /// A container was stopped.
    Stopped,
    /// A container was started.
    Started,
    /// Stopped containers were removed.
    Pruned(u64),
    /// The Engine rejected or could not complete the action.
    Failed(String),
}

/// State filter on the Docker tab.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum StateFilter {
    /// Every container.
    #[default]
    All,
    /// Running or restarting.
    Running,
    /// Created, exited, or dead.
    Stopped,
}

impl StateFilter {
    /// Next filter in the cycle.
    pub fn next(self) -> Self {
        match self {
            Self::All => Self::Running,
            Self::Running => Self::Stopped,
            Self::Stopped => Self::All,
        }
    }
}

/// A Docker action waiting for confirmation. Cancel is the default.
#[derive(Clone, Debug)]
pub enum DockerConfirm {
    /// Stop the unique container that publishes a host port.
    StopPort {
        /// Captured publication.
        binding: PublishedPort,
        /// Container name shown in the prompt.
        name: String,
    },
    /// Start or stop a container from the Docker tab.
    SetRunning {
        /// Full container ID.
        id: String,
        /// Container name.
        name: String,
        /// True to start, false to stop.
        running: bool,
    },
    /// Remove stopped containers.
    Prune {
        /// Stopped containers in the preview.
        count: usize,
        /// Writable-layer bytes, unknown when any size is missing.
        bytes: Option<u64>,
    },
}

/// Docker tab contents and a pending confirmation.
#[derive(Default)]
pub struct DockerUi {
    /// The local Engine responded to the last probe.
    pub available: bool,
    /// The Docker tab is selected.
    pub view: bool,
    /// Last loaded container list.
    pub containers: Vec<Container>,
    /// Indices of containers matching search and state filter.
    pub visible: Vec<usize>,
    /// Cursor in `visible`.
    pub cursor: usize,
    /// Docker-tab search text.
    pub query: String,
    /// State filter.
    pub state_filter: StateFilter,
    /// A container list request is in flight.
    pub loading: bool,
    /// Last container-list error.
    pub error: Option<String>,
    /// Publications attached to the current port snapshot.
    pub ports: DockerPorts,
    /// Confirmation overlay.
    pub confirm: Option<DockerConfirm>,
    /// Whether the confirm button, rather than Cancel, is focused.
    pub confirm_choice: bool,
}

impl DockerUi {
    /// Recompute visible containers from the query and state filter.
    pub fn refilter(&mut self) {
        let search = self.query.trim().to_lowercase();
        self.visible = self
            .containers
            .iter()
            .enumerate()
            .filter(|(_, container)| {
                let state_ok = match self.state_filter {
                    StateFilter::All => true,
                    StateFilter::Running => can_stop(container),
                    StateFilter::Stopped => can_prune(container),
                };
                state_ok
                    && (search.is_empty()
                        || [
                            container.name.as_str(),
                            container.image.as_str(),
                            container.id.as_str(),
                            container.state.as_str(),
                        ]
                        .into_iter()
                        .any(|value| value.to_lowercase().contains(&search))
                        || container.ports.iter().any(|port| {
                            port.address.to_string().to_lowercase().contains(&search)
                                || port.number.to_string().contains(&search)
                                || port.protocol.to_lowercase().contains(&search)
                                || port.destination.to_string().contains(&search)
                        }))
            })
            .map(|(index, _)| index)
            .collect();
        self.cursor = self.cursor.min(self.visible.len().saturating_sub(1));
    }

    /// Selected container in the visible list.
    pub fn current(&self) -> Option<&Container> {
        self.visible
            .get(self.cursor)
            .and_then(|&index| self.containers.get(index))
    }

    /// Stopped containers that prune would remove, with writable-layer total.
    pub fn prune_preview(&self) -> (usize, Option<u64>) {
        let stopped: Vec<_> = self
            .containers
            .iter()
            .filter(|container| can_prune(container))
            .collect();
        let mut bytes = Some(0u64);
        for container in &stopped {
            bytes = match (bytes, container.writable_bytes) {
                (Some(sum), Some(value)) => sum.checked_add(value),
                _ => None,
            };
        }
        (stopped.len(), bytes)
    }
}

/// Running or restarting containers can be stopped.
pub fn can_stop(container: &Container) -> bool {
    container.state == "running" || container.state == "restarting"
}

/// Created or exited containers can be started.
pub fn can_start(container: &Container) -> bool {
    container.state == "created" || container.state == "exited"
}

/// Stopped containers included in the prune preview.
pub fn can_prune(container: &Container) -> bool {
    can_start(container) || container.state == "dead"
}

/// Localized lifecycle label, matching the desktop Docker panel.
pub fn state_label(language: Language, state: &str) -> String {
    match state {
        "running" => language.text("Running").into(),
        "exited" => language.text("Stopped").into(),
        "created" => language.text("Created").into(),
        "" => "–".into(),
        other => other.into(),
    }
}

/// Human-readable size using the desktop Docker units.
pub fn bytes(value: Option<u64>) -> String {
    let Some(mut value) = value.map(|value| value as f64) else {
        return "—".into();
    };
    let units = ["B", "KiB", "MiB", "GiB", "TiB"];
    let mut unit = 0;
    while value >= 1024.0 && unit < units.len() - 1 {
        value /= 1024.0;
        unit += 1;
    }
    if unit == 0 {
        format!("{value:.0} {}", units[unit])
    } else {
        format!("{value:.1} {}", units[unit])
    }
}

/// Published host port text: `0.0.0.0:3001 → 5000/TCP`.
pub fn port_mapping(port: &oflh_platform::docker::ContainerPort) -> String {
    let host = if port.address.is_ipv6() {
        format!("[{}]", port.address)
    } else {
        port.address.to_string()
    };
    format!(
        "{host}:{} → {}/{}",
        port.number, port.destination, port.protocol
    )
}

/// Confirmation title for a pending Docker action.
pub fn confirm_title(language: Language, confirm: &DockerConfirm) -> String {
    match confirm {
        DockerConfirm::StopPort { name, .. }
        | DockerConfirm::SetRunning {
            name,
            running: false,
            ..
        } => localized!(language, "Stop {name}?", name = oflh_core::safe(name)),
        DockerConfirm::SetRunning {
            name,
            running: true,
            ..
        } => localized!(language, "Start {name}?", name = oflh_core::safe(name)),
        DockerConfirm::Prune { .. } => language.text("Remove stopped containers").into(),
    }
}

/// Confirmation explanation for a pending Docker action.
pub fn confirm_impact(language: Language, confirm: &DockerConfirm) -> String {
    match confirm {
        DockerConfirm::StopPort { .. } | DockerConfirm::SetRunning { running: false, .. } => {
            language
                .text("This stops the entire container and its services on all published ports.")
                .into()
        }
        DockerConfirm::SetRunning { running: true, .. } => language
            .text("Starting this container may bind its published host ports.")
            .into(),
        DockerConfirm::Prune { count, bytes: size } => localized!(
            language,
            "The preview includes {count} containers with {size} in writable layers. This removes all stopped containers and their writable layers.",
            count = count,
            size = bytes(*size)
        ),
    }
}

/// Confirm-button label.
pub fn confirm_button(language: Language, confirm: &DockerConfirm) -> &'static str {
    match confirm {
        DockerConfirm::StopPort { .. } | DockerConfirm::SetRunning { running: false, .. } => {
            language.text("Stop container")
        }
        DockerConfirm::SetRunning { running: true, .. } => language.text("Start container"),
        DockerConfirm::Prune { .. } => language.text("Remove stopped containers"),
    }
}
