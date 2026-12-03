//! Published ports and container management for a local Docker Engine.
use oflh_core::{Cancellation, Error, Port, Protocol, Result, io};
#[cfg(unix)]
use reqwest::blocking::Client;
use reqwest::{Method, StatusCode};
use serde::Serialize;
use serde_json::Value;
#[cfg(unix)]
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

#[cfg(unix)]
const ENGINE: &str = "http://localhost";
const MAX_LIST_BYTES: usize = 8 * 1024 * 1024;
const DISCOVERY_TIMEOUT: Duration = Duration::from_secs(5);

/// A host binding reported by Docker for a specific container.
#[derive(Clone, Debug, Eq, PartialEq, Ord, PartialOrd)]
pub struct PublishedPort {
    container_id: String,
    /// Docker container name, with the API's leading slash removed.
    pub name: String,
    /// Published host address, transport protocol, and port.
    pub host: Port,
    /// Destination port inside the container.
    pub container_port: u16,
}

impl PublishedPort {
    /// Full Docker container ID, independent of native process identities.
    pub fn container_id(&self) -> &str {
        &self.container_id
    }
}

#[cfg(any(test, feature = "test-support"))]
impl PublishedPort {
    /// Build a publication for tests, including tests in other crates.
    pub fn fixture(id: char, name: &str, host: Port, container_port: u16) -> Self {
        Self {
            container_id: id.to_string().repeat(64),
            name: name.into(),
            host,
            container_port,
        }
    }
}

fn endpoint() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        Some(PathBuf::from(r"\\.\pipe\docker_engine"))
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::FileTypeExt;
        let desktop = std::env::var_os("HOME").map(PathBuf::from).map(|home| {
            home.join(if cfg!(target_os = "macos") {
                ".docker/run/docker.sock"
            } else {
                ".docker/desktop/docker.sock"
            })
        });
        desktop
            .into_iter()
            .chain([PathBuf::from("/var/run/docker.sock")])
            .find(|path| {
                path.metadata()
                    .is_ok_and(|meta| meta.file_type().is_socket())
            })
    }
}

#[cfg(unix)]
fn request(
    socket: &Path,
    method: Method,
    path: &str,
    timeout: Duration,
) -> Result<Option<(StatusCode, Vec<u8>)>> {
    let response = Client::builder()
        .unix_socket(socket)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| docker_error(path, error))?
        .request(method, format!("{ENGINE}{path}"))
        .timeout(timeout)
        .send()
        .map_err(|error| {
            if error.is_timeout() {
                docker_timeout()
            } else {
                docker_error(path, error)
            }
        })?;
    let status = response.status();
    let mut body = Vec::new();
    response
        .take((MAX_LIST_BYTES + 1) as u64)
        .read_to_end(&mut body)
        .map_err(|error| {
            if error.kind() == std::io::ErrorKind::TimedOut
                || error
                    .get_ref()
                    .and_then(|source| source.downcast_ref::<reqwest::Error>())
                    .is_some_and(reqwest::Error::is_timeout)
            {
                docker_timeout()
            } else {
                io("read Docker response", error)
            }
        })?;
    if body.len() > MAX_LIST_BYTES {
        return Err(docker_error(path, "response is too large"));
    }
    Ok(Some((status, body)))
}

#[cfg(windows)]
fn request(
    pipe: &Path,
    method: Method,
    path: &str,
    timeout: Duration,
) -> Result<Option<(StatusCode, Vec<u8>)>> {
    use http_body_util::{BodyExt, Empty, Limited};
    use hyper::{Request, body::Bytes, client::conn::http1};
    use hyper_util::rt::TokioIo;
    use tokio::net::windows::named_pipe::ClientOptions;

    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| io("create Docker I/O runtime", error))?;
    runtime.block_on(async {
        tokio::time::timeout(timeout, async {
            let stream = loop {
                match ClientOptions::new().open(pipe) {
                    Ok(stream) => break stream,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                    Err(error)
                        if error.raw_os_error()
                            == Some(windows_sys::Win32::Foundation::ERROR_PIPE_BUSY as i32) =>
                    {
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                    Err(error) => return Err(io("open Docker named pipe", error)),
                }
            };
            let (mut sender, connection) = http1::handshake(TokioIo::new(stream))
                .await
                .map_err(|error| docker_error(path, error))?;
            // The runtime owns the connection and drops it on every exit path.
            tokio::spawn(connection);
            let request = Request::builder()
                .method(method)
                .uri(path)
                .header("Host", "localhost")
                .header("Connection", "close")
                .header("Content-Length", "0")
                .body(Empty::<Bytes>::new())
                .map_err(|error| docker_error(path, error))?;
            let response = sender
                .send_request(request)
                .await
                .map_err(|error| docker_error(path, error))?;
            let status = response.status();
            let body = Limited::new(response.into_body(), MAX_LIST_BYTES)
                .collect()
                .await
                .map_err(|error| docker_error(path, error))?;
            Ok(Some((status, body.to_bytes().to_vec())))
        })
        .await
        .map_err(|_| docker_timeout())?
    })
}

fn json(endpoint: &Path, method: Method, path: &str, timeout: Duration) -> Result<Option<Value>> {
    request(endpoint, method, path, timeout)?
        .map(|(status, body)| {
            if !status.is_success() {
                return Err(http_error(path, status, &body));
            }
            serde_json::from_slice(&body).map_err(|error| docker_error(path, error))
        })
        .transpose()
}

/// Check whether a local Docker Engine responds to API requests.
pub fn available() -> bool {
    endpoint().as_deref().is_some_and(available_at)
}

fn available_at(endpoint: &Path) -> bool {
    matches!(
        request(endpoint, Method::GET, "/_ping", DISCOVERY_TIMEOUT),
        Ok(Some((StatusCode::OK, _)))
    )
}

/// Discover published ports from the local Docker Engine on a background worker.
pub fn published_ports(cancel: &Cancellation) -> Result<Vec<PublishedPort>> {
    cancel.check()?;
    endpoint().map_or_else(|| Ok(Vec::new()), |endpoint| list(&endpoint, cancel))
}

/// Stop a container after Docker confirms it still reports the captured binding.
pub fn stop_container(binding: &PublishedPort, cancel: &Cancellation) -> Result<()> {
    stop(&local_endpoint()?, binding, cancel)
}

fn local_endpoint() -> Result<PathBuf> {
    endpoint().ok_or_else(|| docker_error("connect", "local Engine unavailable"))
}

fn list(endpoint: &Path, cancel: &Cancellation) -> Result<Vec<PublishedPort>> {
    cancel.check()?;
    let response = json(endpoint, Method::GET, "/containers/json", DISCOVERY_TIMEOUT);
    cancel.check()?;
    let Some(value) = response? else {
        return Ok(Vec::new());
    };
    decode(container_list(&value)?, cancel)
}

fn stop(endpoint: &Path, binding: &PublishedPort, cancel: &Cancellation) -> Result<()> {
    if !list(endpoint, cancel)?.contains(binding) {
        return Err(Error::Unavailable(
            "Docker port mapping changed; refresh before trying again".into(),
        ));
    }
    cancel.check()?;
    container_action(endpoint, binding.container_id(), "stop")
}

fn container_action(endpoint: &Path, id: &str, action: &str) -> Result<()> {
    match request(
        endpoint,
        Method::POST,
        &format!("/containers/{id}/{action}"),
        Duration::from_secs(60),
    )? {
        Some((StatusCode::NO_CONTENT | StatusCode::NOT_MODIFIED, _)) => Ok(()),
        Some((status, body)) => Err(http_error(action, status, &body)),
        None => Err(docker_error(action, "local Engine unavailable")),
    }
}

/// A container and its writable storage as reported by the local Engine.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Container {
    /// Full Docker container identifier.
    pub id: String,
    /// Display name.
    pub name: String,
    /// Image used by the container.
    pub image: String,
    /// Docker lifecycle state, such as running or exited.
    pub state: String,
    /// Writable layer size in bytes, when reported by the engine.
    pub writable_bytes: Option<u64>,
    /// Published host endpoints and their destination ports.
    pub ports: Vec<ContainerPort>,
}

/// A published container port with its host and container endpoints.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct ContainerPort {
    /// Address Docker bound on the host.
    pub address: std::net::IpAddr,
    /// Port Docker bound on the host.
    pub number: u16,
    /// Transport protocol label.
    pub protocol: &'static str,
    /// Destination port inside the container.
    pub destination: u16,
}

/// Build an HTTP URL for a published host port, using loopback for wildcard binds.
pub fn port_http_url(address: std::net::IpAddr, port: std::num::NonZeroU16) -> String {
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
    let address = match address {
        IpAddr::V4(ip) if ip.is_unspecified() => Ipv4Addr::LOCALHOST.into(),
        IpAddr::V6(ip) if ip.is_unspecified() => Ipv6Addr::LOCALHOST.into(),
        ip => ip,
    };
    format!("http://{}/", SocketAddr::new(address, port.get()))
}

/// List running and stopped containers, including writable layer sizes.
pub fn containers() -> Result<Vec<Container>> {
    let value = required_json(
        &local_endpoint()?,
        Method::GET,
        "/containers/json?all=1&size=1",
        Duration::from_secs(20),
    )?;
    Ok(container_list(&value)?
        .iter()
        .filter_map(container_view)
        .collect())
}

/// Start an existing container or stop it gracefully, addressed by its full ID.
pub fn set_running(id: &str, running: bool) -> Result<()> {
    if !valid_id(id) {
        return Err(docker_error("container action", "invalid container ID"));
    }
    container_action(
        &local_endpoint()?,
        id,
        if running { "start" } else { "stop" },
    )
}

/// One resource sample for a running container.
#[derive(Debug, Serialize)]
pub struct ContainerStats {
    /// Share of total CPU capacity inside the Engine host or VM.
    pub cpu_percent: Option<f64>,
    /// Working memory in bytes, excluding reclaimable file cache on Linux.
    pub memory_bytes: Option<u64>,
}

/// Sample CPU and memory for an existing container.
pub fn stats(id: &str) -> Result<ContainerStats> {
    if !valid_id(id) {
        return Err(docker_error("container stats", "invalid container ID"));
    }
    let value = required_json(
        &local_endpoint()?,
        Method::GET,
        &format!("/containers/{id}/stats?stream=false"),
        Duration::from_secs(5),
    )?;
    Ok(decode_stats(&value))
}

fn decode_stats(value: &Value) -> ContainerStats {
    let current = &value["cpu_stats"];
    let previous = &value["precpu_stats"];
    let cpu_delta = counter_delta(
        &current["cpu_usage"]["total_usage"],
        &previous["cpu_usage"]["total_usage"],
    );
    let memory = &value["memory_stats"];
    let windows = memory["privateworkingset"].as_u64();
    let available = if windows.is_some() {
        use time::{OffsetDateTime, format_description::well_known::Rfc3339};
        let parse = |key| OffsetDateTime::parse(value[key].as_str()?, &Rfc3339).ok();
        parse("read")
            .zip(parse("preread"))
            .and_then(|(read, previous)| {
                let intervals = u64::try_from((read - previous).whole_nanoseconds() / 100).ok()?;
                intervals.checked_mul(value["num_procs"].as_u64()?)
            })
    } else {
        counter_delta(&current["system_cpu_usage"], &previous["system_cpu_usage"])
    };
    let working_memory = memory["usage"].as_u64().map(|usage| {
        let cache = memory["stats"]["total_inactive_file"]
            .as_u64()
            .or_else(|| memory["stats"]["inactive_file"].as_u64())
            .filter(|&cache| cache < usage)
            .unwrap_or_default();
        usage - cache
    });
    ContainerStats {
        cpu_percent: cpu_delta
            .zip(available.filter(|&available| available > 0))
            .map(|(used, available)| 100.0 * used as f64 / available as f64),
        memory_bytes: windows.or(working_memory),
    }
}

fn counter_delta(current: &Value, previous: &Value) -> Option<u64> {
    current.as_u64()?.checked_sub(previous.as_u64()?)
}

/// Remove stopped containers after confirmation and return reclaimed bytes.
pub fn prune_stopped() -> Result<u64> {
    let value = required_json(
        &local_endpoint()?,
        Method::POST,
        "/containers/prune",
        Duration::from_secs(60),
    )?;
    value["SpaceReclaimed"]
        .as_u64()
        .ok_or_else(|| docker_error("prune containers", "invalid response"))
}

fn required_json(endpoint: &Path, method: Method, path: &str, timeout: Duration) -> Result<Value> {
    json(endpoint, method, path, timeout)?
        .ok_or_else(|| docker_error("connect", "local Engine unavailable"))
}

fn container_list(value: &Value) -> Result<&[Value]> {
    value
        .as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| docker_error("list containers", "invalid response"))
}

fn valid_id(id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn container_name<'a>(container: &'a Value, id: &'a str) -> &'a str {
    let name = container["Names"][0]
        .as_str()
        .unwrap_or_default()
        .trim_start_matches('/');
    if name.is_empty() { &id[..12] } else { name }
}

fn container_view(container: &Value) -> Option<Container> {
    let id = container["Id"].as_str().filter(|id| valid_id(id))?;
    let ports = container["Ports"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(decode_port)
        .map(|(host, destination)| ContainerPort {
            address: host.address,
            number: host.number,
            protocol: host.protocol.label(),
            destination,
        })
        .collect();
    Some(Container {
        id: id.into(),
        name: oflh_core::safe(container_name(container, id)),
        image: oflh_core::safe(container["Image"].as_str().unwrap_or_default()),
        state: oflh_core::safe(container["State"].as_str().unwrap_or_default()),
        // The list request enables size reporting. Docker omits zero and
        // reports an unavailable size as a negative value.
        writable_bytes: container.get("SizeRw").map_or(Some(0), Value::as_u64),
        ports,
    })
}

fn decode(containers: &[Value], cancel: &Cancellation) -> Result<Vec<PublishedPort>> {
    let mut published = Vec::new();
    for container in containers {
        cancel.check()?;
        let Some(id) = container["Id"].as_str().filter(|id| valid_id(id)) else {
            continue;
        };
        let name = container_name(container, id);
        if let Some(ports) = container["Ports"].as_array() {
            for port in ports {
                cancel.check()?;
                if let Some((host, container_port)) = decode_port(port) {
                    published.push(PublishedPort {
                        container_id: id.into(),
                        name: name.into(),
                        host,
                        container_port,
                    });
                }
            }
        }
    }
    published.sort_unstable();
    published.dedup();
    Ok(published)
}

fn decode_port(port: &Value) -> Option<(Port, u16)> {
    let protocol = match port["Type"].as_str()? {
        "tcp" => Protocol::Tcp,
        "udp" => Protocol::Udp,
        _ => return None,
    };
    let address = port["IP"].as_str()?.parse().ok()?;
    let number = u16::try_from(port["PublicPort"].as_u64()?).ok()?;
    let container_port = u16::try_from(port["PrivatePort"].as_u64()?).ok()?;
    if number == 0 || container_port == 0 {
        return None;
    }
    Some((
        Port {
            protocol,
            address,
            number,
        },
        container_port,
    ))
}

fn docker_error(operation: &str, error: impl std::fmt::Display) -> Error {
    Error::Unavailable(format!("Docker {operation}: {error}"))
}

fn docker_timeout() -> Error {
    Error::Unavailable("Docker did not respond in time.".into())
}

fn http_error(operation: &str, status: StatusCode, body: &[u8]) -> Error {
    if let Ok(value) = serde_json::from_slice::<Value>(body)
        && let Some(message) = value["message"].as_str()
    {
        let message: String = message.chars().take(400).collect();
        return docker_error(
            operation,
            format_args!("{status}: {}", oflh_core::safe(&message)),
        );
    }
    docker_error(operation, status)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn missing_docker_endpoint_is_unavailable() {
        let dir = tempfile::tempdir().unwrap();
        #[cfg(unix)]
        let missing = dir.path().join("missing-docker.sock");
        #[cfg(windows)]
        let missing = PathBuf::from(format!(
            r"\\.\pipe\oflh-missing-docker-{}-{}",
            std::process::id(),
            dir.path().file_name().unwrap().to_string_lossy()
        ));
        assert!(!available_at(&missing));
    }

    #[test]
    fn management_keeps_full_ids_and_distinguishes_unknown_storage() {
        let id = "a".repeat(64);
        let container = json!({
            "Id": id,
            "Names": ["/example"],
            "Image": "example:latest",
            "State": "exited",
            "SizeRw": -1,
            "Ports": [
                {"IP": "::", "PublicPort": 3001, "PrivatePort": 5000, "Type": "tcp"},
            ],
        });
        let view = container_view(&container).unwrap();
        assert_eq!(view.id, id);
        assert_eq!(view.name, "example");
        assert_eq!(view.state, "exited");
        assert_eq!(view.writable_bytes, None);
        let [port] = view.ports.as_slice() else {
            panic!("one port expected")
        };
        assert_eq!(port.address.to_string(), "::");
        assert_eq!(
            (port.number, port.destination, port.protocol),
            (3001, 5000, "TCP")
        );
        let mut empty = container.clone();
        empty.as_object_mut().unwrap().remove("SizeRw");
        assert_eq!(container_view(&empty).unwrap().writable_bytes, Some(0));
        assert!(set_running("other/stop", true).is_err());
    }

    #[test]
    fn browser_urls_use_host_ports_and_matching_loopback_families() {
        let port = std::num::NonZeroU16::new(3001).unwrap();
        for (ip, url) in [
            ("0.0.0.0", "http://127.0.0.1:3001/"),
            ("::", "http://[::1]:3001/"),
            ("192.0.2.10", "http://192.0.2.10:3001/"),
            ("2001:db8::1", "http://[2001:db8::1]:3001/"),
        ] {
            assert_eq!(port_http_url(ip.parse().unwrap(), port), url);
        }
    }

    #[test]
    fn stats_use_total_cpu_capacity_and_working_memory() {
        let linux = json!({
            "cpu_stats": {"cpu_usage": {"total_usage": 220}, "system_cpu_usage": 1000},
            "precpu_stats": {"cpu_usage": {"total_usage": 20}, "system_cpu_usage": 200},
            "memory_stats": {"usage": 1024, "stats": {"inactive_file": 256}},
        });
        let windows = json!({
            "cpu_stats": {"cpu_usage": {"total_usage": 9_000_000}},
            "precpu_stats": {"cpu_usage": {"total_usage": 4_000_000}},
            "memory_stats": {"privateworkingset": 768},
            "preread": "2026-01-01T00:00:00Z", "read": "2026-01-01T00:00:01Z",
            "num_procs": 2,
        });
        for value in [linux, windows] {
            let stats = decode_stats(&value);
            assert_eq!(stats.cpu_percent, Some(25.0));
            assert_eq!(stats.memory_bytes, Some(768));
        }
        let unknown = decode_stats(&json!({}));
        assert_eq!(unknown.cpu_percent, None);
        assert_eq!(unknown.memory_bytes, None);
    }

    #[cfg(windows)]
    #[test]
    fn windows_named_pipe_accepts_a_slow_docker_port_list() {
        let response = json!([{
            "Id": "a".repeat(64),
            "Names": ["/example"],
            "Ports": [{"IP": "0.0.0.0", "PublicPort": 3001, "PrivatePort": 5000, "Type": "tcp"}],
        }]);
        let bindings = with_slow_named_pipe("/containers/json", response.to_string(), |pipe| {
            list(pipe, &Cancellation::default()).unwrap()
        });
        assert_eq!(bindings.len(), 1);
        assert_eq!(bindings[0].name, "example");
        assert_eq!(bindings[0].host.number, 3001);
    }

    #[cfg(windows)]
    #[test]
    fn windows_named_pipe_accepts_a_slow_docker_availability_probe() {
        assert!(with_slow_named_pipe("/_ping", "OK".into(), available_at));
    }

    #[cfg(windows)]
    fn with_slow_named_pipe<T>(
        path: &'static str,
        body: String,
        call: impl FnOnce(&Path) -> T,
    ) -> T {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt};
        use tokio::net::windows::named_pipe::ServerOptions;
        let pipe = PathBuf::from(format!(
            r"\\.\pipe\oflh-docker-test-{}-{}",
            std::process::id(),
            path.replace('/', "-")
        ));
        let server_pipe = pipe.clone();
        let (ready, start) = std::sync::mpsc::sync_channel(0);
        let (done, hold) = std::sync::mpsc::sync_channel(0);
        let server = std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            runtime.block_on(async {
                let mut server = ServerOptions::new()
                    .first_pipe_instance(true)
                    .create(server_pipe)
                    .unwrap();
                ready.send(()).unwrap();
                tokio::time::timeout(Duration::from_secs(8), async {
                    server.connect().await.unwrap();
                    let mut reader = tokio::io::BufReader::new(&mut server);
                    let mut line = String::new();
                    reader.read_line(&mut line).await.unwrap();
                    assert_eq!(line.trim_end(), format!("GET {path} HTTP/1.1"));
                    loop {
                        line.clear();
                        assert_ne!(reader.read_line(&mut line).await.unwrap(), 0);
                        if line == "\r\n" {
                            break;
                        }
                    }
                    tokio::time::sleep(Duration::from_millis(2_100)).await;
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}",
                        body.len()
                    );
                    server.write_all(response.as_bytes()).await.unwrap();
                })
                .await
                .unwrap();
                // Keep the pipe open until Hyper has read the entire response.
                hold.recv_timeout(Duration::from_secs(5)).unwrap();
            });
        });
        start.recv_timeout(Duration::from_secs(5)).unwrap();
        let result = call(&pipe);
        done.send(()).unwrap();
        server.join().unwrap();
        result
    }

    #[test]
    fn extracts_actual_tcp_and_udp_publications() {
        let id = "a".repeat(64);
        let containers = vec![json!({
            "Id": id,
            "Names": ["/imgcompress"],
            "Ports": [
                {"IP": "0.0.0.0", "PublicPort": 3001, "PrivatePort": 5000, "Type": "tcp"},
                {"IP": "::", "PublicPort": 3001, "PrivatePort": 5000, "Type": "tcp"},
                {"IP": "::1", "PublicPort": 3001, "PrivatePort": 53, "Type": "udp"},
                {"PrivatePort": 8080, "Type": "tcp"},
                {"IP": "0.0.0.0", "PublicPort": 0, "PrivatePort": 5000, "Type": "tcp"},
                {"IP": "invalid", "PublicPort": 3002, "PrivatePort": 5000, "Type": "tcp"},
            ],
        })];
        let bindings = decode(&containers, &Cancellation::default()).unwrap();
        assert_eq!(bindings.len(), 3);
        for binding in &bindings {
            assert_eq!(binding.container_id(), id);
            assert_eq!(binding.name, "imgcompress");
            assert_eq!(binding.host.number, 3001);
        }
        assert_eq!(bindings[0].container_port, 5000);
        assert_eq!(bindings[1].host.address.to_string(), "::");
        assert_eq!(bindings[2].host.protocol, Protocol::Udp);
        assert_eq!(bindings[2].container_port, 53);
    }

    #[cfg(unix)]
    #[test]
    fn stop_requires_the_captured_mapping_and_addresses_the_full_id() {
        for mapping_exists in [false, true] {
            let directory = tempfile::tempdir().unwrap();
            let socket = directory.path().join("docker.sock");
            let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
            let captured = json!([{
                "Id": "a".repeat(64),
                "Names": ["/imgcompress"],
                "Ports": [
                    {"IP": "0.0.0.0", "PublicPort": 3001, "PrivatePort": 5000, "Type": "tcp"},
                ],
            }]);
            let cancel = Cancellation::default();
            let bindings = decode(captured.as_array().unwrap(), &cancel).unwrap();
            let binding = &bindings[0];
            let id = binding.container_id().to_owned();
            let server = std::thread::spawn(move || {
                let body = if mapping_exists {
                    captured.to_string()
                } else {
                    "[]".into()
                };
                respond(&listener, "GET /containers/json HTTP/1.1", "200 OK", &body);
                if mapping_exists {
                    respond(
                        &listener,
                        &format!("POST /containers/{id}/stop HTTP/1.1"),
                        "204 No Content",
                        "",
                    );
                }
                listener.set_nonblocking(true).unwrap();
                assert_eq!(
                    listener.accept().unwrap_err().kind(),
                    std::io::ErrorKind::WouldBlock
                );
            });
            let result = stop(&socket, binding, &cancel);
            if mapping_exists {
                result.unwrap();
            } else {
                assert!(result.unwrap_err().to_string().contains("mapping changed"));
            }
            server.join().unwrap();
        }
    }

    #[cfg(unix)]
    fn respond(
        listener: &std::os::unix::net::UnixListener,
        request: &str,
        status: &str,
        body: &str,
    ) {
        use std::io::{BufRead, BufReader, Write};
        let (mut stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let mut reader = BufReader::new(&stream);
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        assert_eq!(line.trim_end(), request);
        loop {
            line.clear();
            assert_ne!(reader.read_line(&mut line).unwrap(), 0);
            if line == "\r\n" {
                break;
            }
        }
        write!(
            stream,
            "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
    }

    #[test]
    fn rejects_an_untrusted_container_identifier() {
        let containers = vec![json!({
            "Id": "imgcompress/../abc",
            "Ports": [
                {"IP": "0.0.0.0", "PublicPort": 3001, "PrivatePort": 5000, "Type": "tcp"},
            ],
        })];
        assert!(
            decode(&containers, &Cancellation::default())
                .unwrap()
                .is_empty()
        );
    }
}
