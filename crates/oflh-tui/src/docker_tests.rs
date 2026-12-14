//! Docker parity tests for the terminal app, driven by a mocked Engine.
use super::tests::*;
use super::*;
use crate::app::{DockerRequest, PortStop, Sort};
use crate::docker::{DockerConfirm, DockerOutcome, StateFilter};
use crossterm::event::KeyCode as K;
use oflh_platform::docker::{Container, ContainerPort, PublishedPort};
use oflh_platform::docker_ports::DockerPorts;
use std::net::IpAddr;

pub(crate) fn endpoint(address: &str, number: u16) -> Port {
    Port {
        protocol: Protocol::Tcp,
        address: address.parse().unwrap(),
        number,
    }
}

fn process(pid: u32, name: &str, ports: Vec<Port>) -> Process {
    Process {
        identity: Identity {
            pid,
            started: u64::from(pid),
            started_sub: 0,
        },
        name: name.into(),
        ports,
        ..Process::default()
    }
}

pub(crate) fn container(id: char, name: &str, state: &str, ports: Vec<(u16, u16)>) -> Container {
    Container {
        id: id.to_string().repeat(64),
        name: name.into(),
        image: format!("{name}:latest"),
        state: state.into(),
        writable_bytes: Some(2048),
        ports: ports
            .into_iter()
            .map(|(number, destination)| ContainerPort {
                address: "0.0.0.0".parse::<IpAddr>().unwrap(),
                number,
                protocol: "TCP",
                destination,
            })
            .collect(),
    }
}

/// Ports seen by the Ports tab:
/// - 3001 published only by container `imgcompress` (docker-only)
/// - 8080 held by `dotnet` and also published by `imgcompress`
/// - 4000 published by two containers `web` and `api`
/// - 9000 a plain native listener
pub(crate) fn docker_app(available: bool) -> App {
    let mut app = App::new(Target::new(std::env::temp_dir()).unwrap(), "test".into());
    app.target.path = "/build".into();
    let mut snapshot = Snapshot {
        processes: vec![
            process(42, "dotnet", vec![endpoint("127.0.0.1", 8080)]),
            process(43, "nginx", vec![endpoint("0.0.0.0", 9000)]),
        ],
        warnings: vec![],
    };
    let mut docker = DockerPorts::from_bindings(vec![
        PublishedPort::fixture('a', "imgcompress", endpoint("0.0.0.0", 3001), 5000),
        PublishedPort::fixture('a', "imgcompress", endpoint("127.0.0.1", 8080), 80),
        PublishedPort::fixture('b', "web", endpoint("0.0.0.0", 4000), 80),
        PublishedPort::fixture('c', "api", endpoint("0.0.0.0", 4000), 8080),
    ]);
    docker.attach_missing(&mut snapshot);
    app.accept(
        PreparedSnapshot::with_docker(snapshot, docker, available, &Cancellation::default())
            .unwrap(),
    );
    key(&mut app, K::Char('3'));
    app
}

/// Move the Ports cursor to the row for `number`.
pub(crate) fn select_port(app: &mut App, number: u16) {
    let position = app
        .rows
        .iter()
        .position(|row| {
            row.port.is_some_and(|index| {
                app.snapshot.processes[row.process].ports[index].number == number
            })
        })
        .unwrap_or_else(|| panic!("port {number} not listed"));
    while app.cursor < position {
        key(app, K::Down);
    }
    while app.cursor > position {
        key(app, K::Up);
    }
}

fn containers() -> Vec<Container> {
    vec![
        container('a', "imgcompress", "running", vec![(3001, 5000)]),
        container('b', "web", "exited", vec![]),
        container('c', "api", "created", vec![]),
    ]
}

fn docker_tab() -> App {
    let mut app = docker_app(true);
    let effect = key(&mut app, K::Char('4'));
    assert!(matches!(effect, Effect::Docker(DockerRequest::List)));
    app.docker.loading = false;
    app.docker.containers = containers();
    app.docker.refilter();
    app
}

fn confirm_action(app: &mut App) -> Effect {
    key(app, K::Tab);
    assert!(app.docker.confirm_choice, "Tab focuses the action button");
    key(app, K::Enter)
}

#[test]
fn docker_tab_is_listed_only_when_the_engine_responds() {
    let mut app = docker_app(false);
    let text = screen_text(&mut app, "docker-unavailable", 120, 30);
    assert!(!text.contains("4 Docker"), "{text}");
    assert!(matches!(key(&mut app, K::Char('4')), Effect::None));
    assert!(!app.docker.view);

    let mut app = docker_app(true);
    let text = screen_text(&mut app, "docker-available", 120, 30);
    assert!(text.contains("4 Docker"), "{text}");
    key(&mut app, K::Char('4'));
    assert!(app.docker.view);
    key(&mut app, K::Char('1'));
    assert!(!app.docker.view);
}

#[test]
fn ports_tab_labels_docker_rows_like_the_gui() {
    let mut app = docker_app(true);
    let text = screen_text(&mut app, "docker-ports-en", 140, 32);
    let row = |number: &str| {
        text.lines()
            .find(|line| line.trim_start().starts_with(number))
            .unwrap_or_else(|| panic!("row {number}\n{text}"))
            .to_string()
    };
    assert!(row("3001").contains("Docker · imgcompress"), "{text}");
    assert!(
        row("8080").contains("dotnet · Docker · imgcompress"),
        "{text}"
    );
    assert!(row("4000").contains("Docker · web, api"), "{text}");
    assert!(!row("9000").contains("Docker"), "{text}");
}

#[test]
fn port_search_finds_the_container_name() {
    let mut app = docker_app(true);
    key(&mut app, K::Char('/'));
    app.paste("imgcompress");
    key(&mut app, K::Enter);
    let numbers: Vec<u16> = app
        .rows
        .iter()
        .filter_map(|row| {
            row.port
                .map(|index| app.snapshot.processes[row.process].ports[index].number)
        })
        .collect();
    assert!(numbers.contains(&3001), "{numbers:?}");
    assert!(numbers.contains(&8080), "{numbers:?}");
    assert!(!numbers.contains(&9000), "{numbers:?}");
}

#[test]
fn c_and_k_open_the_container_stop_confirmation_for_one_container() {
    for stop_key in ['c', 'k'] {
        let mut app = docker_app(true);
        select_port(&mut app, 3001);
        assert!(matches!(app.port_stop(), PortStop::Container { .. }));
        let effect = key(&mut app, K::Char(stop_key));
        assert!(matches!(effect, Effect::None));
        let Some(DockerConfirm::StopPort { name, .. }) = &app.docker.confirm else {
            panic!("{stop_key} did not open the container confirmation");
        };
        assert_eq!(name, "imgcompress");
        assert!(!app.docker.confirm_choice, "Cancel is preselected");
        assert_ne!(app.screen, Screen::Confirm, "no process confirmation");

        // Enter on the preselected Cancel does nothing to the container.
        assert!(matches!(key(&mut app, K::Enter), Effect::None));
        assert!(app.docker.confirm.is_none());

        key(&mut app, K::Char(stop_key));
        let effect = confirm_action(&mut app);
        let Effect::Docker(DockerRequest::Act(DockerConfirm::StopPort { binding, .. })) = effect
        else {
            panic!("expected a graceful container stop request");
        };
        assert_eq!(binding.name, "imgcompress");
        assert_eq!(binding.container_port, 5000);
    }
}

#[test]
fn c_keeps_sorting_by_cpu_when_no_container_is_involved() {
    let mut app = docker_app(true);
    select_port(&mut app, 9000);
    key(&mut app, K::Char('c'));
    assert!(app.docker.confirm.is_none());
    assert_eq!(app.sort, Sort::Cpu);

    let mut app = docker_app(true);
    key(&mut app, K::Char('1'));
    key(&mut app, K::Char('c'));
    assert_eq!(app.sort, Sort::Cpu);
}

#[test]
fn several_containers_on_one_port_point_to_the_container_manager() {
    let mut app = docker_app(true);
    select_port(&mut app, 4000);
    assert!(matches!(app.port_stop(), PortStop::Ambiguous));
    key(&mut app, K::Char('c'));
    assert!(app.docker.confirm.is_none());
    assert_eq!(app.status, "Stop the container in your container manager.");
}

#[test]
fn x_does_not_force_kill_a_docker_port() {
    let mut app = docker_app(true);
    select_port(&mut app, 3001);
    let effect = key(&mut app, K::Char('x'));
    assert!(matches!(effect, Effect::None));
    assert_ne!(app.screen, Screen::Confirm);
    assert!(app.pending.is_empty());
    assert_eq!(
        app.status,
        "Containers are stopped gracefully. Press c to stop the container."
    );
}

#[test]
fn a_stopped_container_refreshes_the_ports_after_the_action() {
    let mut app = docker_app(true);
    app.apply_docker_outcome(DockerOutcome::Stopped);
    assert_eq!(app.status, "Docker container stopped · r: Check again");
    assert!(!app.error);
}

#[test]
fn docker_tab_lists_searches_filters_and_acts_with_confirmation() {
    let mut app = docker_tab();
    assert_eq!(app.docker.visible.len(), 3);
    let text = screen_text(&mut app, "docker-tab-list", 140, 32);
    for expected in [
        "imgcompress",
        "0.0.0.0:3001 → 5000/TCP",
        "Running",
        "Stopped",
    ] {
        assert!(text.contains(expected), "{expected}\n{text}");
    }

    key(&mut app, K::Char('/'));
    app.paste("3001");
    key(&mut app, K::Enter);
    assert_eq!(app.docker.visible.len(), 1);
    key(&mut app, K::Char('/'));
    app.key(crossterm::event::KeyEvent::new(
        K::Char('u'),
        crossterm::event::KeyModifiers::CONTROL,
    ));
    key(&mut app, K::Enter);
    assert!(app.docker.query.is_empty());

    key(&mut app, K::Char('f'));
    assert_eq!(app.docker.state_filter, StateFilter::Running);
    assert_eq!(app.docker.visible.len(), 1);
    key(&mut app, K::Char('f'));
    assert_eq!(app.docker.state_filter, StateFilter::Stopped);
    assert_eq!(app.docker.visible.len(), 2);
    key(&mut app, K::Char('f'));
    assert_eq!(
        (
            app.docker.visible.len(),
            app.docker.query.clone(),
            app.editing
        ),
        (3, String::new(), false)
    );

    // Running container: c asks to stop it.
    key(&mut app, K::Char('c'));
    assert!(matches!(
        app.docker.confirm,
        Some(DockerConfirm::SetRunning { running: false, .. })
    ));
    let effect = confirm_action(&mut app);
    assert!(matches!(
        effect,
        Effect::Docker(DockerRequest::Act(DockerConfirm::SetRunning {
            running: false,
            ..
        }))
    ));

    // The event loop clears `stopping` when the action result arrives.
    app.stopping = false;

    // Stopped container: s asks to start it.
    key(&mut app, K::Down);
    key(&mut app, K::Char('s'));
    assert!(matches!(
        app.docker.confirm,
        Some(DockerConfirm::SetRunning { running: true, .. })
    ));
    key(&mut app, K::Esc);
    assert!(app.docker.confirm.is_none());

    // Prune previews only stopped containers.
    key(&mut app, K::Char('p'));
    assert!(matches!(
        app.docker.confirm,
        Some(DockerConfirm::Prune { count: 2, .. })
    ));
    let text = screen_text(&mut app, "docker-prune-confirm", 140, 32);
    assert!(text.contains("Remove stopped containers"), "{text}");
    assert!(text.contains("2 containers with 4.0 KiB"), "{text}");
    let effect = confirm_action(&mut app);
    assert!(matches!(
        effect,
        Effect::Docker(DockerRequest::Act(DockerConfirm::Prune { .. }))
    ));
    app.apply_docker_outcome(DockerOutcome::Pruned(4096));
    assert_eq!(app.status, "Docker reclaimed 4.0 KiB. · r: Check again");
}

fn snapshot(name: &str, text: &str) {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join(format!("tests/snapshots/{name}.txt"));
    if std::env::var_os("OFLH_UPDATE_SNAPSHOTS").is_some() {
        std::fs::write(&path, text).unwrap();
    }
    assert_eq!(std::fs::read_to_string(&path).unwrap(), text, "{name}");
}

/// A confirmation box must fully cover the cells it occupies, including those
/// to the right of its border, so the inspector cannot leave fragments such as
/// "│000" beside the dialog.
fn assert_dialog_is_clear_of_background(text: &str, locale: &str) {
    let mut inside = false;
    let mut saw_box = false;
    for (index, line) in text.lines().enumerate() {
        if line.contains('┌') {
            inside = true;
            saw_box = true;
        }
        if inside {
            let end = line
                .rfind(['┐', '│', '┘'])
                .unwrap_or_else(|| panic!("{locale} line {index} has no dialog border:\n{text}"));
            let after = &line[end + line[end..].chars().next().unwrap().len_utf8()..];
            assert!(
                after.chars().all(|c| c == ' '),
                "{locale} dialog leaves background text on line {}: {:?}\n{text}",
                index + 1,
                after
            );
        }
        if line.contains('└') {
            inside = false;
        }
    }
    assert!(saw_box, "{locale} confirmation has no dialog box:\n{text}");
}

#[test]
fn docker_screens_have_stable_snapshots_in_every_language() {
    for (language, locale) in [
        (Language::English, "en"),
        (Language::German, "de"),
        (Language::Chinese, "zh"),
    ] {
        // Ports tab with Docker labels and the selected-port mapping.
        let mut app = docker_app(true);
        app.language = language;
        select_port(&mut app, 3001);
        let text = screen_text(&mut app, "docker-ports", 140, 32);
        snapshot(&format!("docker-ports-{locale}"), &text);

        // Stop-container confirmation opened with c.
        key(&mut app, K::Char('c'));
        let text = screen_text(&mut app, "docker-stop-confirm", 140, 32);
        assert_dialog_is_clear_of_background(&text, locale);
        snapshot(&format!("docker-stop-confirm-{locale}"), &text);

        // Docker tab with the container list.
        let mut app = docker_tab();
        app.language = language;
        let text = screen_text(&mut app, "docker-tab", 140, 32);
        snapshot(&format!("docker-tab-{locale}"), &text);

        // Prune confirmation.
        key(&mut app, K::Char('p'));
        let text = screen_text(&mut app, "docker-prune-confirm", 140, 32);
        assert_dialog_is_clear_of_background(&text, locale);
        snapshot(&format!("docker-prune-confirm-{locale}"), &text);
    }
}

#[test]
fn capital_k_on_ports_ignores_synthetic_docker_rows() {
    let mut app = docker_app(true);
    select_port(&mut app, 9000);
    key(&mut app, K::Char('K'));
    assert_eq!(app.screen, Screen::Confirm, "{}", app.status);
}
