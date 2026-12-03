//! A single-owner UI with bounded background work and event-driven rendering.
#![forbid(unsafe_code)]
#![deny(missing_docs)]
#![cfg_attr(not(test), deny(clippy::unwrap_used, clippy::expect_used))]
mod app;
mod refresh;
mod session;
mod update_worker;
pub use view::messages::{Language, LanguageError};
mod docker;
#[cfg(test)]
mod docker_tests;
mod view;
mod worker;
use app::{App, Effect, PreparedSnapshot, Screen};
use crossterm::event::{self, Event as TerminalEvent, KeyCode, KeyEventKind, KeyModifiers};
use oflh_core::*;
use oflh_platform::Backend;
use refresh::RefreshSchedule;
use std::{
    sync::mpsc::{self, RecvTimeoutError},
    time::{Duration, Instant},
};
use update_worker::{UpdateSchedule, UpdateWorker};
use view::messages::localized;
use worker::{Work, Worker};
enum Event {
    Input(std::io::Result<TerminalEvent>),
    Scan(u64, Result<PreparedSnapshot>),
    Wait(u64, Result<()>),
    ScopedScan(u64, Box<Result<(Target, PreparedSnapshot)>>),
    Metrics(u64, Result<Vec<(Identity, Metrics)>>),
    Killed(usize, Vec<String>),
    Impact(Vec<Identity>, Vec<oflh_core::impact::Impact>),
    Update(std::result::Result<Option<String>, String>),
    DockerAvailable(bool),
    DockerContainers(Result<Vec<oflh_platform::docker::Container>>),
    DockerActed(crate::docker::DockerOutcome),
}
const REFRESH: Duration = Duration::from_secs(5);
const PULSE: Duration = Duration::from_millis(120);
struct TerminalGuard;
impl Drop for TerminalGuard {
    fn drop(&mut self) {
        let _ = crossterm::execute!(std::io::stdout(), event::DisableBracketedPaste);
        ratatui::restore();
    }
}
/// Initial view requested by the CLI. Refresh and process actions remain interactive.
#[derive(Clone, Debug, Default)]
pub struct StartOptions {
    /// Follow a selected port owner’s folder when no explicit path was supplied.
    pub follow_port_folder: bool,
    /// Explicit terminal language; None follows the environment/system locale.
    pub language: Option<Language>,
    /// Disable all network release checks, including manual requests.
    pub no_update_check: bool,
    /// Start in the Ports tab and collect network bindings.
    pub ports: bool,
    /// Start with bindings associated with an explicitly supplied target path.
    pub ports_path_only: bool,
    /// Optional exact local port to search for at startup.
    pub port: Option<u16>,
    /// Optional deadline for interactive w wait.
    pub wait_timeout: Option<Duration>,
}

/// Run the interactive terminal with background scanning and RAII restoration.
pub fn run(
    target: Target,
    version: String,
    backend: Box<dyn Backend>,
    options: StartOptions,
) -> std::io::Result<()> {
    let mut terminal = ratatui::try_init()?;
    let _guard = TerminalGuard;
    crossterm::execute!(std::io::stdout(), event::EnableBracketedPaste)?;
    let mut app = App::new(target, version);
    app.commit = oflh_core::build_commit().into();
    app.language = options.language.unwrap_or_else(Language::system);
    app.update.enabled = !options.no_update_check
        && oflh_core::releases::can_check_releases(VERSION, PULL_REQUEST_URL);
    app.configure_wait(options.wait_timeout);
    app.ports = options.ports;
    app.ports_path_only = options.ports_path_only;
    app.follow_port_folder = options.follow_port_folder;
    app.ports_requested = true;
    app.sessions = session::Sessions::native(oflh_platform::elevation::is_elevated());
    app.port_query = options
        .port
        .map_or_else(String::new, |port| format!("port:{port}"));
    app.begin_scan(Instant::now());
    terminal.draw(|frame| view::draw(frame, &mut app))?;
    let (sender, receiver) = mpsc::sync_channel(128);
    let mut worker = Worker::new(backend, sender.clone())?;
    let mut updates = if app.update.enabled {
        Some(UpdateWorker::new(sender.clone(), VERSION.into())?)
    } else {
        None
    };
    let mut update_schedule = UpdateSchedule::new(app.update.enabled, Instant::now());
    let impact_sender = sender.clone();
    std::thread::Builder::new()
        .name("oflh-input".into())
        .spawn(move || {
            loop {
                let event = event::read();
                let failed = event.is_err();
                if sender.send(Event::Input(event)).is_err() || failed {
                    break;
                }
            }
        })?;
    let mut generation = 1;
    worker.request(generation, scan_work(&app));
    let mut pulse = Instant::now() + PULSE;
    let mut refresh = RefreshSchedule::new(REFRESH);
    let mut sample: Option<Instant> = None;
    let mut sampling = false;
    loop {
        let now = Instant::now();
        let mut deadline = now + Duration::from_secs(86400);
        if let Some(at) = update_schedule.deadline() {
            deadline = deadline.min(at);
        }
        if app.scanning || app.stopping || app.waiting {
            deadline = deadline.min(pulse)
        }
        if app.auto
            && app.can_auto_scan()
            && !sampling
            && let Some(at) = refresh.deadline()
        {
            deadline = deadline.min(at)
        }
        if let Some(at) = sample {
            deadline = deadline.min(at)
        }
        let mut dirty = false;
        let mut effect = Effect::None;
        match receiver.recv_timeout(deadline.saturating_duration_since(now)) {
            Ok(Event::Input(Ok(TerminalEvent::Key(key)))) if key.kind != KeyEventKind::Release => {
                let auto = app.auto;
                if !app.editing
                    && app.screen == Screen::Main
                    && app.tree.is_none()
                    && key.code == KeyCode::Char('a')
                    && key.modifiers.contains(KeyModifiers::CONTROL)
                {
                    app.select_all()
                } else {
                    effect = app.key(key)
                }
                if auto != app.auto {
                    refresh.completed(Instant::now())
                }
                dirty = true;
            }
            Ok(Event::Input(Ok(TerminalEvent::Paste(text)))) => {
                app.paste(&text);
                dirty = true
            }
            Ok(Event::Input(Ok(TerminalEvent::Resize(..)))) => dirty = true,
            Ok(Event::Input(Err(error))) => return Err(error),
            Ok(Event::Scan(result_generation, result)) if result_generation == generation => {
                sampling = false;
                let success = result.is_ok();
                match result {
                    Ok(snapshot) => {
                        app.accept(snapshot);
                        sample = Some(Instant::now() + Duration::from_secs(1))
                    }
                    Err(Error::Cancelled) => {
                        app.status = app.language.text("Inspection cancelled").into();
                        app.error = false;
                    }
                    Err(error) => {
                        app.status =
                            localized!(app.language, "Scan failed: {error}", error = error);
                        app.error = true
                    }
                }
                app.finish_scan(Instant::now(), success);
                refresh.completed(Instant::now());
                dirty = true
            }
            Ok(Event::Wait(result_generation, result)) if result_generation == generation => {
                sampling = false;
                sample = None;
                app.complete_wait(&result);
                dirty = true;
            }
            Ok(Event::ScopedScan(result_generation, result)) if result_generation == generation => {
                sampling = false;
                let success = result.is_ok();
                match *result {
                    Ok((target, snapshot)) => {
                        app.target = target;
                        app.accept(snapshot);
                        sample = Some(Instant::now() + Duration::from_secs(1));
                    }
                    Err(Error::Cancelled) => {
                        app.status = app.language.text("Inspection cancelled").into();
                        app.error = false;
                    }
                    Err(error) => {
                        app.status = localized!(
                            app.language,
                            "Process folder scan failed: {error}",
                            error = error
                        );
                        app.error = true;
                    }
                }
                app.finish_scan(Instant::now(), success);
                refresh.completed(Instant::now());
                dirty = true;
            }
            Ok(Event::Metrics(result_generation, result)) if result_generation == generation => {
                sampling = false;
                if let Ok(metrics) = result {
                    app.metrics(metrics)
                }
                dirty = true
            }
            Ok(Event::Killed(sent, errors)) => {
                app.stopping = false;
                app.error = !errors.is_empty();
                app.status = localized!(
                    app.language,
                    "{sent} termination requests sent{}",
                    if errors.is_empty() {
                        String::new()
                    } else {
                        format!(" · {}", errors.join("; "))
                    },
                    sent = sent
                );
                app.status.push_str(" · ");
                app.status.push_str(app.language.text("r: Check again"));

                if sent > 0 {
                    app.tree = None;
                    app.selected.clear()
                }
                effect = Effect::Scan;
                dirty = true
            }
            Ok(Event::Impact(ids, impact)) => {
                app.accept_impact(&ids, impact);
                dirty = true
            }
            Ok(Event::DockerAvailable(available)) => {
                app.docker.loading = false;
                app.docker.available = available;
                if !available {
                    app.docker.view = false;
                    app.docker.containers.clear();
                    app.docker.refilter();
                }
                dirty = true;
            }
            Ok(Event::DockerContainers(result)) => {
                app.docker.loading = false;
                match result {
                    Ok(containers) => {
                        app.docker.available = true;
                        app.docker.error = None;
                        app.docker.containers = containers;
                        app.docker.refilter();
                    }
                    Err(error) => {
                        app.docker.error = Some(error.to_string());
                    }
                }
                dirty = true;
            }
            Ok(Event::DockerActed(outcome)) => {
                app.stopping = false;
                app.apply_docker_outcome(outcome);
                effect = if app.docker.view {
                    Effect::Docker(app::DockerRequest::List)
                } else {
                    Effect::Scan
                };
                dirty = true;
            }
            Ok(Event::Update(result)) => {
                if let Some(worker) = &mut updates {
                    worker.completed();
                }
                dirty = app.update.complete(result);
                update_schedule.completed(Instant::now());
            }
            Err(RecvTimeoutError::Disconnected) => return Ok(()),
            _ => {}
        }
        match effect {
            Effect::Quit => return Ok(()),
            Effect::Scan if !app.scanning && !app.stopping && !app.waiting => {
                generation += 1;
                sample = None;
                sampling = false;
                app.begin_scan(Instant::now());
                refresh.started();
                worker.request(generation, scan_work(&app));
                pulse = Instant::now() + PULSE;
                dirty = true
            }
            Effect::FollowPort(identity, path) if !app.scanning && !app.stopping => {
                generation += 1;
                sample = None;
                sampling = false;
                app.begin_scan(Instant::now());
                refresh.started();
                worker.request(generation, Work::FollowPort(identity, path));
                pulse = Instant::now() + PULSE;
                dirty = true;
            }
            Effect::Kill(ids, force, scope) => {
                generation += 1;
                sample = None;
                app.finish_scan(Instant::now(), false);
                sampling = false;
                worker.request(generation, Work::Kill(ids, force, scope));
                pulse = Instant::now() + PULSE;
                dirty = true
            }
            Effect::Link(url) => {
                if let Err(error) = open_link(url) {
                    app.status = localized!(app.language, "Open browser: {error}", error = error);
                    app.error = true
                }
                dirty = true
            }
            Effect::Wait => {
                generation += 1;
                sample = None;
                sampling = false;
                app.auto = false;
                worker.request(
                    generation,
                    Work::Wait {
                        target: app.target.clone(),
                        port: selected_wait_port(&app),
                        timeout: app.wait_timeout,
                    },
                );
                pulse = Instant::now() + PULSE;
            }
            Effect::CancelWait => {
                worker.cancel_scan();
                app.complete_wait(&Err(Error::Cancelled));
            }
            Effect::CancelScan => {
                worker.cancel_scan();
                app.status = app.language.text("Cancelling inspection…").into();
                app.error = false;
                dirty = true;
            }
            Effect::CheckUpdate => {
                if let Some(worker) = &mut updates
                    && worker.request()
                {
                    app.update.begin(true);
                    update_schedule.started();
                    dirty = true;
                }
            }
            Effect::Impact(ids) => {
                // A fresh backend keeps this read off the scan worker, so it
                // neither cancels nor waits for a running scan.
                let sender = impact_sender.clone();
                let spawned = std::thread::Builder::new()
                    .name("oflh-impact".into())
                    .spawn(move || {
                        let impact = match oflh_platform::native() {
                            Ok(mut backend) => backend.impact(&ids),
                            Err(_) => vec![Default::default(); ids.len()],
                        };
                        let _ = sender.send(Event::Impact(ids, impact));
                    });
                if spawned.is_err() {
                    app.impact.clear()
                }
            }
            Effect::SignOut(key) => {
                app.finish_sign_out(&key);
                dirty = true
            }
            Effect::Docker(request) => {
                if matches!(request, app::DockerRequest::List) {
                    app.docker.loading = true;
                }
                worker.request(generation, Work::Docker(request));
                dirty = true;
            }
            Effect::None | Effect::Scan | Effect::FollowPort(..) => {}
        }
        let now = Instant::now();
        if update_schedule.due(now)
            && let Some(worker) = &mut updates
            && worker.request()
        {
            app.update.begin(false);
            update_schedule.started();
        }
        if (app.scanning || app.stopping || app.waiting) && now >= pulse {
            if let Some(started) = app.wait_started {
                app.wait_elapsed = now.saturating_duration_since(started);
                app.status = localized!(
                    app.language,
                    "Waiting for {seconds}s · z cancel",
                    seconds = app.wait_elapsed.as_secs()
                );
            }
            if let Some(started) = app.scan_started {
                app.scan_elapsed = now.saturating_duration_since(started);
                app.scan_progress = worker.progress();
            }
            app.pulse = (app.pulse + 1) % 4;
            pulse = now + PULSE;
            dirty = true
        }
        if app.auto && app.can_auto_scan() && !sampling && refresh.due(now) {
            generation += 1;
            sample = None;
            app.begin_scan(now);
            refresh.started();
            worker.request(generation, scan_work(&app));
            pulse = now + PULSE;
            dirty = true;
        }
        if sample.is_some_and(|at| now >= at) {
            sample = None;
            if !app.scanning && !app.stopping {
                sampling = true;
                worker.request(
                    generation,
                    Work::Sample(app.snapshot.processes.iter().map(|p| p.identity).collect()),
                )
            }
        }
        if dirty {
            terminal.draw(|frame| view::draw(frame, &mut app))?;
        }
    }
}
fn open_link(url: &'static str) -> std::io::Result<()> {
    use std::process::{Command, Stdio};
    #[cfg(target_os = "linux")]
    let mut command = {
        let mut command = Command::new("xdg-open");
        command.arg(url);
        command
    };
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = Command::new("open");
        command.arg(url);
        command
    };
    #[cfg(windows)]
    let mut command = {
        let mut command = Command::new("rundll32.exe");
        command.args(["url.dll,FileProtocolHandler", url]);
        command
    };
    #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
    return Err(std::io::Error::other("unsupported platform"));
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

fn selected_wait_port(app: &App) -> Option<u16> {
    app.port_query
        .split("port:")
        .nth(1)
        .and_then(|part| part.split_whitespace().next())
        .and_then(|part| part.parse().ok())
        .filter(|port| *port > 0)
}

fn scan_work(app: &App) -> Work {
    if app.ports_requested {
        Work::ScanPorts(app.target.clone())
    } else {
        Work::Scan(app.target.clone())
    }
}

#[cfg(test)]
#[cfg(test)]
pub(crate) mod tests;
