//! Docker publications attached to host ports, shared by the desktop and terminal.
use crate::docker::PublishedPort;
use oflh_core::{Cancellation, Error, Port, Process, Result, Snapshot, safe};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

/// The container and destination port reported for a Docker publication.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct DockerPublication {
    /// Sanitized container name.
    pub name: String,
    /// Port inside the container.
    pub container_port: u16,
    #[serde(skip)]
    binding: Option<PublishedPort>,
}

impl DockerPublication {
    /// Describe a publication captured from the local Engine.
    pub fn captured(binding: PublishedPort) -> Self {
        Self {
            name: safe(&binding.name),
            container_port: binding.container_port,
            binding: Some(binding),
        }
    }

    /// Describe a publication without a captured binding, for display and tests.
    pub fn display_only(name: impl Into<String>, container_port: u16) -> Self {
        Self {
            name: name.into(),
            container_port,
            binding: None,
        }
    }

    /// The captured Engine binding, when this publication came from the Engine.
    pub fn binding(&self) -> Option<&PublishedPort> {
        self.binding.as_ref()
    }
}

/// Docker publications grouped by host endpoint, with the ports only Docker reported.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct DockerPorts {
    publications: BTreeMap<Port, Vec<DockerPublication>>,
    docker_only: BTreeSet<Port>,
}

impl DockerPorts {
    /// Group Engine publications by host endpoint without touching the snapshot.
    pub fn from_bindings(bindings: Vec<PublishedPort>) -> Self {
        let mut publications = BTreeMap::<Port, Vec<DockerPublication>>::new();
        for binding in bindings {
            let publication = DockerPublication::captured(binding.clone());
            let matching = publications.entry(binding.host).or_default();
            if !matching.contains(&publication) {
                matching.push(publication);
            }
        }
        Self {
            publications,
            docker_only: BTreeSet::new(),
        }
    }

    /// Build attachments from already described publications, including display-only ones.
    pub fn from_publications(publications: BTreeMap<Port, Vec<DockerPublication>>) -> Self {
        Self {
            publications,
            docker_only: BTreeSet::new(),
        }
    }

    /// Read published ports from the local Engine. A Docker failure becomes a
    /// snapshot warning; cancellation is returned to the caller.
    pub fn collect(
        snapshot: &mut Snapshot,
        cancel: &Cancellation,
        published_ports: impl FnOnce(&Cancellation) -> Result<Vec<PublishedPort>>,
    ) -> Result<Self> {
        match published_ports(cancel) {
            Ok(bindings) => Ok(Self::from_bindings(bindings)),
            Err(Error::Cancelled) => Err(Error::Cancelled),
            Err(error) => {
                snapshot.warnings.push(error.to_string());
                Ok(Self::default())
            }
        }
    }

    /// Add a synthetic process named "Docker" for host ports that Docker
    /// published and the native scan did not observe, then record those ports.
    pub fn attach_missing(&mut self, snapshot: &mut Snapshot) {
        let mut docker_only: BTreeSet<_> = self.publications.keys().cloned().collect();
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
        self.docker_only = docker_only;
    }

    /// Publications Docker reported for this host endpoint.
    pub fn publications(&self, port: &Port) -> &[DockerPublication] {
        self.publications.get(port).map_or(&[], Vec::as_slice)
    }

    /// Whether Docker reported this binding without a matching native socket.
    pub fn is_docker_only(&self, port: &Port) -> bool {
        self.docker_only.contains(port)
    }

    /// The single captured container for this host endpoint, if exactly one exists.
    pub fn stop_target(&self, port: &Port) -> Option<&PublishedPort> {
        let [publication] = self.publications(port) else {
            return None;
        };
        publication.binding()
    }

    /// Whether Docker reported no publications.
    pub fn is_empty(&self) -> bool {
        self.publications.is_empty()
    }

    /// Search labels: "Docker" and each container name, when the port has publications.
    pub fn search_labels(&self, port: &Port) -> Vec<&str> {
        let publications = self.publications(port);
        if publications.is_empty() {
            return Vec::new();
        }
        std::iter::once("Docker")
            .chain(publications.iter().map(|item| item.name.as_str()))
            .collect()
    }
}

/// Owner text for a port row, matching the desktop Ports view.
///
/// A Docker-only binding, or a binding whose owner has no PID, shows only
/// `Docker · container`. A native owner with a PID is prefixed:
/// `process · Docker · container`.
pub fn port_owner_label(
    process_name: &str,
    pid: u32,
    publications: &[DockerPublication],
    docker_only: bool,
) -> String {
    if publications.is_empty() {
        return process_name.to_owned();
    }
    let mut containers = Vec::new();
    for publication in publications {
        if !containers.iter().any(|name| name == &publication.name) {
            containers.push(publication.name.clone());
        }
    }
    let docker = format!("Docker · {}", containers.join(", "));
    if docker_only || pid == 0 {
        docker
    } else {
        format!("{process_name} · {docker}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use oflh_core::Protocol;

    fn port(address: &str, number: u16) -> Port {
        Port {
            protocol: Protocol::Tcp,
            address: address.parse().unwrap(),
            number,
        }
    }

    #[test]
    fn docker_only_ports_become_a_synthetic_docker_process() {
        let published = port("0.0.0.0", 3001);
        let native = port("127.0.0.1", 8080);
        let mut snapshot = Snapshot {
            processes: vec![Process {
                identity: oflh_core::Identity {
                    pid: 42,
                    started: 7,
                    started_sub: 0,
                },
                name: "dotnet".into(),
                ports: vec![native.clone()],
                ..Process::default()
            }],
            ..Snapshot::default()
        };
        let mut docker = DockerPorts::from_bindings(vec![
            PublishedPort::fixture('a', "imgcompress", published.clone(), 5000),
            PublishedPort::fixture('a', "imgcompress", native.clone(), 80),
        ]);
        docker.attach_missing(&mut snapshot);

        assert!(docker.is_docker_only(&published));
        assert!(!docker.is_docker_only(&native));
        let synthetic = snapshot
            .processes
            .iter()
            .find(|process| process.name == "Docker")
            .expect("synthetic Docker process");
        assert_eq!(synthetic.identity.pid, 0);
        assert_eq!(synthetic.ports, vec![published.clone()]);
        assert!(docker.stop_target(&published).is_some());
        assert_eq!(
            docker.search_labels(&published),
            vec!["Docker", "imgcompress"]
        );
    }

    #[test]
    fn several_containers_on_one_host_port_have_no_unique_stop_target() {
        let host = port("0.0.0.0", 3001);
        let docker = DockerPorts::from_bindings(vec![
            PublishedPort::fixture('a', "web", host.clone(), 80),
            PublishedPort::fixture('b', "api", host.clone(), 8080),
        ]);
        assert!(docker.stop_target(&host).is_none());
        assert_eq!(docker.publications(&host).len(), 2);
    }

    #[test]
    fn owner_label_matches_the_desktop_ports_view() {
        let one = vec![DockerPublication::display_only("imgcompress", 5000)];
        assert_eq!(
            port_owner_label("Docker", 0, &one, true),
            "Docker · imgcompress"
        );
        assert_eq!(
            port_owner_label("com.docker.backend.exe", 42, &one, false),
            "com.docker.backend.exe · Docker · imgcompress"
        );
        assert_eq!(port_owner_label("dotnet", 7, &[], false), "dotnet");
        let two = vec![
            DockerPublication::display_only("web", 80),
            DockerPublication::display_only("web", 81),
            DockerPublication::display_only("api", 90),
        ];
        assert_eq!(port_owner_label("x", 0, &two, true), "Docker · web, api");
    }

    #[test]
    fn docker_timeout_keeps_native_results_and_adds_a_warning() {
        let mut snapshot = Snapshot {
            processes: vec![Process {
                name: "example".into(),
                ..Process::default()
            }],
            ..Snapshot::default()
        };
        let cancel = Cancellation::default();
        let publications = DockerPorts::collect(&mut snapshot, &cancel, |_| {
            Err(Error::Unavailable("Docker did not respond in time.".into()))
        })
        .unwrap();
        assert!(publications.publications(&port("0.0.0.0", 1)).is_empty());
        assert_eq!(snapshot.processes[0].name, "example");
        assert_eq!(snapshot.warnings, ["Docker did not respond in time."]);
    }
}
