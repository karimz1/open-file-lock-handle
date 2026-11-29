//! Published ports reported by a local Docker Engine.
use oflh_core::{Cancellation, Error, Port, Protocol, Result, io};
use reqwest::blocking::Client;
use serde_json::Value;
use std::io::Read;
use std::path::Path;
use std::time::Duration;

const SOCKET: &str = "/var/run/docker.sock";
const ENGINE: &str = "http://localhost";
const MAX_LIST_BYTES: usize = 8 * 1024 * 1024;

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

/// Discover published ports from the default local Unix socket.
/// Returns an empty list if the socket is absent. Run on a background worker.
pub fn published_ports(cancel: &Cancellation) -> Result<Vec<PublishedPort>> {
    cancel.check()?;
    match std::fs::metadata(SOCKET) {
        Ok(_) => list(&client(Path::new(SOCKET))?, cancel),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(io("locate the local Docker socket", error)),
    }
}

/// Stop a container after the caller confirms the action and Docker still
/// reports the captured binding. Run on a background worker.
pub fn stop_container(binding: &PublishedPort, cancel: &Cancellation) -> Result<()> {
    let client = client(Path::new(SOCKET))?;
    stop(&client, binding, cancel)
}

fn client(socket: &Path) -> Result<Client> {
    Client::builder()
        .unix_socket(socket)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(2))
        .build()
        .map_err(|error| docker_error("connect", error))
}

fn list(client: &Client, cancel: &Cancellation) -> Result<Vec<PublishedPort>> {
    cancel.check()?;
    let response = client
        .get(format!("{ENGINE}/containers/json"))
        .send()
        .map_err(|error| docker_error("list containers", error))?;
    if !response.status().is_success() {
        return Err(docker_error("list containers", response.status()));
    }
    let mut body = Vec::new();
    response
        .take((MAX_LIST_BYTES + 1) as u64)
        .read_to_end(&mut body)
        .map_err(|error| io("read Docker container list", error))?;
    cancel.check()?;
    if body.len() > MAX_LIST_BYTES {
        return Err(Error::Unavailable(
            "Docker container list is too large".into(),
        ));
    }
    let containers: Vec<Value> =
        serde_json::from_slice(&body).map_err(|error| docker_error("read containers", error))?;
    decode(&containers, cancel)
}

fn stop(client: &Client, binding: &PublishedPort, cancel: &Cancellation) -> Result<()> {
    if !list(client, cancel)?.contains(binding) {
        return Err(Error::Unavailable(
            "Docker port mapping changed; refresh before trying again".into(),
        ));
    }
    cancel.check()?;
    let status = client
        .post(format!("{ENGINE}/containers/{}/stop", binding.container_id))
        .timeout(Duration::from_secs(30))
        .send()
        .map_err(|error| docker_error("stop container", error))?
        .status();
    match status {
        reqwest::StatusCode::NO_CONTENT | reqwest::StatusCode::NOT_MODIFIED => Ok(()),
        _ => Err(docker_error("stop container", status)),
    }
}

fn decode(containers: &[Value], cancel: &Cancellation) -> Result<Vec<PublishedPort>> {
    let mut published = Vec::new();
    for container in containers {
        cancel.check()?;
        let Some(id) = container["Id"]
            .as_str()
            .filter(|id| id.len() == 64 && id.bytes().all(|byte| byte.is_ascii_hexdigit()))
        else {
            continue;
        };
        let name = container["Names"][0]
            .as_str()
            .unwrap_or_default()
            .trim_start_matches('/');
        let name = if name.is_empty() { &id[..12] } else { name };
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
            let result = stop(&client(&socket).unwrap(), binding, &cancel);
            if mapping_exists {
                result.unwrap();
            } else {
                assert!(result.unwrap_err().to_string().contains("mapping changed"));
            }
            server.join().unwrap();
        }
    }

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
