use crate::docker::{DockerConfirm, DockerEngine, DockerOutcome, LocalDocker};
use crate::{Event, app::PreparedSnapshot};
use oflh_core::*;
use oflh_platform::{Backend, scan_port_folder, scan_with_ports};
use std::sync::{Arc, Condvar, Mutex, mpsc::SyncSender};
/// Requests supported by the worker-owned scanner.
pub enum Work {
    Scan(Target),
    ScanPorts(Target),
    FollowPort(Identity, std::path::PathBuf),
    Sample(Vec<Identity>),
    Kill(Vec<Identity>, bool, crate::app::KillScope),
    Wait {
        target: Target,
        port: Option<u16>,
        timeout: Option<std::time::Duration>,
    },
    Docker(crate::app::DockerRequest),
}
struct Job {
    generation: u64,
    work: Work,
    cancel: Cancellation,
}
#[derive(Default)]
struct Slot {
    job: Option<Job>,
    shutdown: bool,
}
/// One scanner thread with a single replaceable pending request.
pub struct Worker {
    slot: Arc<(Mutex<Slot>, Condvar)>,
    cancel: Cancellation,
}
impl Worker {
    /// Start the scanner thread; native calls run without holding the queue lock.
    pub fn new(backend: Box<dyn Backend>, sender: SyncSender<Event>) -> std::io::Result<Self> {
        Self::with_docker(backend, Box::new(LocalDocker), sender)
    }

    /// Start the scanner thread with an explicit Docker Engine client.
    pub fn with_docker(
        mut backend: Box<dyn Backend>,
        mut docker: Box<dyn DockerEngine>,
        sender: SyncSender<Event>,
    ) -> std::io::Result<Self> {
        let slot = Arc::new((Mutex::new(Slot::default()), Condvar::new()));
        let worker = slot.clone();
        std::thread::Builder::new()
            .name("oflh-scanner".into())
            .spawn(move || {
                loop {
                    let (mutex, ready) = &*worker;
                    let mut state = mutex.lock().unwrap_or_else(|e| e.into_inner());
                    while state.job.is_none() && !state.shutdown {
                        state = ready.wait(state).unwrap_or_else(|e| e.into_inner())
                    }
                    if state.shutdown {
                        break;
                    }
                    let Some(job) = state.job.take() else {
                        continue;
                    };
                    drop(state);
                    let result = execute_job(&mut *backend, &mut *docker, job);
                    if sender.send(result).is_err() {
                        break;
                    }
                }
            })?;
        Ok(Self {
            slot,
            cancel: Cancellation::default(),
        })
    }
    pub fn progress(&self) -> InspectionProgress {
        self.cancel.progress()
    }
    pub fn cancel_scan(&self) {
        self.cancel.cancel();
    }
    /// Cancel previous work and replace any request that has not started yet.
    pub fn request(&mut self, generation: u64, work: Work) {
        self.cancel.cancel();
        self.cancel = Cancellation::default();
        let (mutex, ready) = &*self.slot;
        let mut state = mutex.lock().unwrap_or_else(|e| e.into_inner());
        state.job = Some(Job {
            generation,
            work,
            cancel: self.cancel.clone(),
        });
        ready.notify_one();
    }
}
/// Execute one request outside the queue lock so input can cancel or replace work.
fn execute_job(backend: &mut dyn Backend, docker: &mut dyn DockerEngine, job: Job) -> Event {
    match job.work {
        Work::Scan(target) => Event::Scan(
            job.generation,
            backend
                .scan(&target, &job.cancel)
                .and_then(|snapshot| prepare(snapshot, docker, &job.cancel)),
        ),
        Work::ScanPorts(target) => Event::Scan(
            job.generation,
            scan_with_ports(backend, &target, &job.cancel)
                .and_then(|snapshot| prepare(snapshot, docker, &job.cancel)),
        ),
        Work::FollowPort(identity, path) => Event::ScopedScan(
            job.generation,
            Box::new(
                scan_port_folder(backend, identity, &path, &job.cancel).and_then(
                    |(target, snapshot)| Ok((target, prepare(snapshot, docker, &job.cancel)?)),
                ),
            ),
        ),
        Work::Wait {
            target,
            port,
            timeout,
        } => Event::Wait(
            job.generation,
            oflh_platform::wait_until_free(
                backend,
                oflh_platform::WaitTarget {
                    path: Some(&target),
                    // The terminal Ports view filters all local bindings by number.
                    check: port.map_or(
                        oflh_core::check::CheckTarget::Path,
                        oflh_core::check::CheckTarget::Port,
                    ),
                },
                oflh_core::wait::Options {
                    timeout,
                    ..Default::default()
                },
                std::time::Instant::now(),
                &job.cancel,
            ),
        ),
        Work::Sample(identities) => {
            Event::Metrics(job.generation, backend.sample(&identities, &job.cancel))
        }
        Work::Kill(identities, force, scope) => {
            let mut ended = 0;
            let mut errors = Vec::new();
            for (index, identity) in identities.into_iter().enumerate() {
                if job.cancel.check().is_err() {
                    errors.push("cancelled remaining actions".into());
                    break;
                }
                let result = if scope.apps.get(index).copied().unwrap_or(false) {
                    backend.terminate_app(identity, force, &job.cancel)
                } else {
                    backend.terminate(identity, force, &job.cancel)
                };
                match result {
                    Ok(()) => ended += 1,
                    Err(error) => errors.push(format!("PID {}: {error}", identity.pid)),
                }
            }
            Event::Killed(ended, errors)
        }
        Work::Docker(crate::app::DockerRequest::List) => {
            if !docker.available() {
                return Event::DockerAvailable(false);
            }
            Event::DockerContainers(docker.containers())
        }
        Work::Docker(crate::app::DockerRequest::Act(action)) => {
            Event::DockerActed(run_docker_action(docker, action, &job.cancel))
        }
    }
}

/// Attach Docker publications and probe the Engine before indexing.
fn prepare(
    mut snapshot: Snapshot,
    docker: &mut dyn DockerEngine,
    cancel: &Cancellation,
) -> Result<PreparedSnapshot> {
    let mut ports =
        oflh_platform::docker_ports::DockerPorts::collect(&mut snapshot, cancel, |cancel| {
            docker.published_ports(cancel)
        })?;
    ports.attach_missing(&mut snapshot);
    let available = docker.available();
    PreparedSnapshot::with_docker(snapshot, ports, available, cancel)
}

fn run_docker_action(
    docker: &mut dyn DockerEngine,
    action: DockerConfirm,
    cancel: &Cancellation,
) -> DockerOutcome {
    match action {
        DockerConfirm::StopPort { binding, .. } => match docker.stop_published(&binding, cancel) {
            Ok(()) => DockerOutcome::Stopped,
            Err(error) => DockerOutcome::Failed(error.to_string()),
        },
        DockerConfirm::SetRunning { id, running, .. } => match docker.set_running(&id, running) {
            Ok(()) if running => DockerOutcome::Started,
            Ok(()) => DockerOutcome::Stopped,
            Err(error) => DockerOutcome::Failed(error.to_string()),
        },
        DockerConfirm::Prune { .. } => match docker.prune_stopped() {
            Ok(bytes) => DockerOutcome::Pruned(bytes),
            Err(error) => DockerOutcome::Failed(error.to_string()),
        },
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.cancel.cancel();
        let (mutex, ready) = &*self.slot;
        let mut state = mutex.lock().unwrap_or_else(|e| e.into_inner());
        state.shutdown = true;
        state.job = None;
        ready.notify_one();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::{Receiver, RecvTimeoutError, channel, sync_channel};
    use std::time::Duration;

    const TIMEOUT: Duration = Duration::from_secs(5);

    struct GatedBackend {
        started: std::sync::mpsc::Sender<()>,
        release: Receiver<()>,
        calls: usize,
    }

    impl Backend for GatedBackend {
        fn scan(&mut self, _: &Target, cancel: &Cancellation) -> Result<Snapshot> {
            self.calls += 1;
            self.started.send(()).unwrap();
            if self.calls == 1 {
                self.release.recv_timeout(TIMEOUT).unwrap();
            }
            cancel.check()?;
            Ok(Snapshot::default())
        }

        fn sample(&mut self, _: &[Identity], _: &Cancellation) -> Result<Vec<(Identity, Metrics)>> {
            panic!("unexpected sampling request")
        }

        fn terminate(&mut self, _: Identity, _: bool, _: &Cancellation) -> Result<()> {
            Ok(())
        }
    }

    #[test]
    fn pending_refreshes_coalesce_and_cancel_running_scan() {
        let (started_sender, started_receiver) = channel();
        let (release_sender, release_receiver) = channel();
        let (event_sender, event_receiver) = sync_channel(8);
        let backend = GatedBackend {
            started: started_sender,
            release: release_receiver,
            calls: 0,
        };
        let mut worker = Worker::new(Box::new(backend), event_sender).unwrap();
        let target = Target::new(".").unwrap();
        worker.request(1, Work::Scan(target.clone()));
        started_receiver.recv_timeout(TIMEOUT).unwrap();
        worker.request(2, Work::Scan(target.clone()));
        worker.request(3, Work::Scan(target));
        release_sender.send(()).unwrap();
        assert!(matches!(
            event_receiver.recv_timeout(TIMEOUT).unwrap(),
            Event::Scan(1, Err(Error::Cancelled))
        ));
        assert!(matches!(
            event_receiver.recv_timeout(TIMEOUT).unwrap(),
            Event::Scan(3, Ok(_))
        ));
        drop(worker);
        assert!(matches!(
            event_receiver.recv_timeout(TIMEOUT),
            Err(RecvTimeoutError::Disconnected)
        ));
    }

    #[test]
    fn shutdown_discards_pending_actions_without_waiting_for_native_call() {
        let (started_sender, started_receiver) = channel();
        let (release_sender, release_receiver) = channel();
        let (event_sender, event_receiver) = sync_channel(8);
        let backend = GatedBackend {
            started: started_sender,
            release: release_receiver,
            calls: 0,
        };
        let mut worker = Worker::new(Box::new(backend), event_sender).unwrap();
        worker.request(1, Work::Scan(Target::new(".").unwrap()));
        started_receiver.recv_timeout(TIMEOUT).unwrap();
        worker.request(
            2,
            Work::Kill(
                vec![Identity {
                    pid: 42,
                    started: 1,
                    started_sub: 0,
                }],
                true,
                Default::default(),
            ),
        );
        drop(worker);
        release_sender.send(()).unwrap();
        assert!(matches!(
            event_receiver.recv_timeout(TIMEOUT).unwrap(),
            Event::Scan(1, Err(Error::Cancelled))
        ));
        assert!(matches!(
            event_receiver.recv_timeout(TIMEOUT),
            Err(RecvTimeoutError::Disconnected)
        ));
    }
}

#[cfg(test)]
mod docker_tests {
    use super::*;
    use crate::app::DockerRequest;
    use oflh_platform::docker::{Container, PublishedPort};
    use std::sync::{Arc, Mutex, mpsc::sync_channel};
    use std::time::Duration;

    const TIMEOUT: Duration = Duration::from_secs(5);

    struct EmptyBackend;

    impl Backend for EmptyBackend {
        fn scan(&mut self, _: &Target, _: &Cancellation) -> Result<Snapshot> {
            Ok(Snapshot {
                processes: vec![Process {
                    identity: Identity {
                        pid: 42,
                        started: 1,
                        started_sub: 0,
                    },
                    name: "dotnet".into(),
                    ports: vec![Port {
                        protocol: Protocol::Tcp,
                        address: "127.0.0.1".parse().unwrap(),
                        number: 8080,
                    }],
                    ..Process::default()
                }],
                warnings: vec![],
            })
        }
        fn sample(&mut self, _: &[Identity], _: &Cancellation) -> Result<Vec<(Identity, Metrics)>> {
            Ok(vec![])
        }
        fn terminate(&mut self, _: Identity, _: bool, _: &Cancellation) -> Result<()> {
            Ok(())
        }
    }

    /// Mocked Engine: records actions, never talks to a socket.
    #[derive(Default)]
    struct FakeDocker {
        available: bool,
        calls: Arc<Mutex<Vec<String>>>,
    }

    impl DockerEngine for FakeDocker {
        fn available(&mut self) -> bool {
            self.available
        }
        fn published_ports(&mut self, _: &Cancellation) -> Result<Vec<PublishedPort>> {
            Ok(vec![PublishedPort::fixture(
                'a',
                "imgcompress",
                Port {
                    protocol: Protocol::Tcp,
                    address: "0.0.0.0".parse().unwrap(),
                    number: 3001,
                },
                5000,
            )])
        }
        fn containers(&mut self) -> Result<Vec<Container>> {
            Ok(vec![])
        }
        fn set_running(&mut self, id: &str, running: bool) -> Result<()> {
            self.calls
                .lock()
                .unwrap()
                .push(format!("set_running {id} {running}"));
            Ok(())
        }
        fn stop_published(&mut self, binding: &PublishedPort, _: &Cancellation) -> Result<()> {
            self.calls
                .lock()
                .unwrap()
                .push(format!("stop_published {}", binding.name));
            Ok(())
        }
        fn prune_stopped(&mut self) -> Result<u64> {
            self.calls.lock().unwrap().push("prune".into());
            Ok(4096)
        }
    }

    #[test]
    fn scans_attach_docker_publications_and_report_availability() {
        let (sender, receiver) = sync_channel(8);
        let mut worker = Worker::with_docker(
            Box::new(EmptyBackend),
            Box::new(FakeDocker {
                available: true,
                ..Default::default()
            }),
            sender,
        )
        .unwrap();
        worker.request(1, Work::Scan(Target::new(".").unwrap()));
        let Event::Scan(1, Ok(prepared)) = receiver.recv_timeout(TIMEOUT).unwrap() else {
            panic!("scan result expected");
        };
        let mut app = crate::app::App::new(Target::new(".").unwrap(), "test".into());
        app.accept(prepared);
        assert!(app.docker.available);
        let docker_only = Port {
            protocol: Protocol::Tcp,
            address: "0.0.0.0".parse().unwrap(),
            number: 3001,
        };
        assert!(app.docker.ports.is_docker_only(&docker_only));
        assert!(
            app.snapshot
                .processes
                .iter()
                .any(|process| process.name == "Docker"
                    && process.ports == vec![docker_only.clone()])
        );
    }

    #[test]
    fn docker_requests_use_the_mocked_engine() {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let (sender, receiver) = sync_channel(8);
        let mut worker = Worker::with_docker(
            Box::new(EmptyBackend),
            Box::new(FakeDocker {
                available: false,
                calls: calls.clone(),
            }),
            sender,
        )
        .unwrap();
        worker.request(1, Work::Docker(DockerRequest::List));
        assert!(matches!(
            receiver.recv_timeout(TIMEOUT).unwrap(),
            Event::DockerAvailable(false)
        ));

        let binding = PublishedPort::fixture(
            'a',
            "imgcompress",
            Port {
                protocol: Protocol::Tcp,
                address: "0.0.0.0".parse().unwrap(),
                number: 3001,
            },
            5000,
        );
        worker.request(
            2,
            Work::Docker(DockerRequest::Act(DockerConfirm::StopPort {
                binding,
                name: "imgcompress".into(),
            })),
        );
        assert!(matches!(
            receiver.recv_timeout(TIMEOUT).unwrap(),
            Event::DockerActed(DockerOutcome::Stopped)
        ));
        worker.request(
            3,
            Work::Docker(DockerRequest::Act(DockerConfirm::SetRunning {
                id: "b".repeat(64),
                name: "web".into(),
                running: true,
            })),
        );
        assert!(matches!(
            receiver.recv_timeout(TIMEOUT).unwrap(),
            Event::DockerActed(DockerOutcome::Started)
        ));
        worker.request(
            4,
            Work::Docker(DockerRequest::Act(DockerConfirm::Prune {
                count: 1,
                bytes: Some(4096),
            })),
        );
        assert!(matches!(
            receiver.recv_timeout(TIMEOUT).unwrap(),
            Event::DockerActed(DockerOutcome::Pruned(4096))
        ));
        assert_eq!(
            *calls.lock().unwrap(),
            vec![
                "stop_published imgcompress".to_string(),
                format!("set_running {} true", "b".repeat(64)),
                "prune".to_string(),
            ]
        );
    }
}
