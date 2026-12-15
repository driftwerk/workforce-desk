//! The backend — Desk Helper, the local hub, its memory store and Postgres —
//! as the app reaches it: in the app's own folder on macOS and Linux, inside
//! a WSL distro on Windows, where only Desk Helper reads its secrets and
//! hands them over its output.

use std::path::Path;

use eyre::{Context, Result};
use serde::{Deserialize, Serialize};

use crate::host::{Host, Invocation, Wsl};
use crate::{
    HubPorts, LOCAL_HUB_ID, Paths, Secret, SecretStore, Secrets, device_token_account, read_ports,
};

/// How to talk to the local hub. Its `Debug` leaves the tokens out.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Connection {
    pub gateway_url: String,
    pub admin_token: String,
    /// Desk's own device token, once Desk Helper has paired Desk with the
    /// hub.
    pub device_token: Option<String>,
    /// The backend version installed there, as `connection --json` says it
    /// (older helpers don't).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

impl std::fmt::Debug for Connection {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Connection")
            .field("gateway_url", &self.gateway_url)
            .field("device_token", &self.device_token.as_ref().map(|_| "…"))
            .finish_non_exhaustive()
    }
}

/// The connection as the backend's own files hold it; none until Desk
/// Helper has chosen the ports and made the gateway token.
pub fn read_connection(paths: &Paths, secrets: &Secrets) -> Result<Option<Connection>> {
    let Some(ports) = read_ports(&paths.hub_state())? else {
        return Ok(None);
    };
    let Some(admin_token) = secrets.get(Secret::GatewayToken)? else {
        return Ok(None);
    };
    Ok(Some(Connection {
        gateway_url: ports.gateway_url(),
        admin_token,
        device_token: secrets.get_account(&device_token_account(LOCAL_HUB_ID))?,
        version: None,
    }))
}

/// What `desk-helper connection --json` printed.
pub fn parse_connection(stdout: &[u8]) -> Result<Option<Connection>> {
    serde_json::from_slice(stdout).context("reading what Desk Helper said about the local hub")
}

/// Ends the PTY holder (and with it the hub's terminals), forgets the
/// backend's secrets and deletes its folder: everything the backend keeps.
#[cfg(unix)]
pub fn remove_everything(paths: &Paths, secrets: &Secrets) -> Result<()> {
    crate::holder::stop(&paths.pty_socket(), std::time::Duration::from_secs(10))?;
    secrets.forget_backend()?;
    match std::fs::remove_dir_all(&paths.root) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e).with_context(|| format!("deleting {}", paths.root.display())),
    }
}

/// The oldest glibc the Linux backend runs on: RHEL 9's and Amazon Linux
/// 2023's. The backend itself needs only 2.28: the release builds Desk's
/// programs and the Postgres it embeds in manylinux_2_28
/// (scripts/postgres-linux.sh checks it against this). 2.34 is the oldest
/// the release tests it on (backend-build.yml's smoke test).
pub const MIN_GLIBC: (u32, u32) = (2, 34);

/// The longest Desk waits for its backend to answer a question (where its
/// hub is, whether it answers): long enough for WSL to start its VM, never
/// so long that a `wsl.exe` that hangs keeps Desk waiting for good.
pub const ASK_WAIT: std::time::Duration = std::time::Duration::from_secs(30);

/// More than a hub's `state.toml` ever holds.
const STATE_MAX: u64 = 64 * 1024;

/// The last `bytes` of the file at `path` on this computer; none when it
/// isn't there.
pub fn read_end(path: &Path, bytes: u64) -> std::io::Result<Option<Vec<u8>>> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let len = file.metadata()?.len();
    file.seek(SeekFrom::Start(len.saturating_sub(bytes)))?;
    let mut end = Vec::new();
    file.read_to_end(&mut end)?;
    Ok(Some(end))
}

/// What Desk needs of a Linux's C library, in the person's words.
pub fn glibc_needed() -> String {
    format!(
        "Desk needs a Linux with glibc {}.{} or newer, such as Ubuntu 22.04, Debian 12, RHEL 9 or Amazon Linux 2023",
        MIN_GLIBC.0, MIN_GLIBC.1
    )
}

/// Whether a glibc version (`2.39`, `2.35.1`) is [`MIN_GLIBC`] or newer.
pub fn glibc_supported(version: &str) -> bool {
    let mut parts = version.trim().split('.').map(|p| p.parse::<u32>().ok());
    match (parts.next().flatten(), parts.next().flatten()) {
        (Some(major), Some(minor)) => (major, minor) >= MIN_GLIBC,
        _ => false,
    }
}

/// `desk-helper --check`: whether the backend can run where it is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Check {
    pub ok: bool,
    /// The C library's version on Linux with glibc.
    pub glibc: Option<String>,
    pub arch: String,
    /// Whether a port can be opened on 127.0.0.1.
    pub loopback: bool,
    /// Whether Desk's folder is on a Linux filesystem, not a Windows drive
    /// WSL mounts (where Postgres and the PTY holder can't work).
    pub root_on_ext4: bool,
}

impl Check {
    pub fn of(glibc: Option<String>, arch: &str, loopback: bool, root_on_ext4: bool) -> Check {
        let ok = glibc.as_deref().is_none_or(glibc_supported)
            && matches!(arch, "x86_64" | "aarch64")
            && loopback
            && root_on_ext4;
        Check {
            ok,
            glibc,
            arch: arch.into(),
            loopback,
            root_on_ext4,
        }
    }

    /// What failed, in the person's words; none when nothing did.
    pub fn problem(&self) -> Option<String> {
        if self.ok {
            None
        } else if !self.root_on_ext4 {
            Some("Desk's folder is on a Windows drive; it needs to be in your Linux home".into())
        } else if !self.loopback {
            Some("Desk can't open a port on 127.0.0.1 there".into())
        } else if !matches!(self.arch.as_str(), "x86_64" | "aarch64") {
            Some(format!("Desk doesn't run on {}", self.arch))
        } else {
            Some(format!(
                "{} (this Linux has glibc {})",
                glibc_needed(),
                self.glibc.as_deref().unwrap_or("of unknown version")
            ))
        }
    }
}

/// Which backend the app uses, where it isn't this computer itself (on
/// Windows, a WSL distro): kept in the app's folder once setup chose it.
pub fn read_host(paths: &Paths) -> Result<Option<Host>> {
    match std::fs::read_to_string(paths.backend_host()) {
        Ok(s) => Ok(Some(serde_json::from_str(&s).with_context(|| {
            format!("reading {}", paths.backend_host().display())
        })?)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e).with_context(|| format!("reading {}", paths.backend_host().display())),
    }
}

pub fn write_host(paths: &Paths, host: &Host) -> Result<()> {
    crate::write_private(&paths.backend_host(), &serde_json::to_string_pretty(host)?)
}

/// Where the backend is, and its folder as the app opens it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Backend {
    pub host: Host,
    pub paths: Paths,
}

impl Backend {
    /// The backend on this computer, sharing the app's folder.
    pub fn native(paths: Paths) -> Self {
        Self {
            host: Host::Native,
            paths,
        }
    }

    /// The backend inside a WSL distro; its folder through Windows'
    /// `\\wsl.localhost` share.
    pub fn wsl(wsl: Wsl) -> Self {
        let root = wsl.root();
        let host = Host::Wsl(wsl);
        Self {
            paths: Paths::at(host.host_path(&root)),
            host,
        }
    }

    /// The last `bytes` of the file at `path`, in the backend's folder as
    /// [`Backend::paths`] names it; none when it isn't there. Elsewhere
    /// than here it is asked for with `tail`, never waiting past
    /// [`ASK_WAIT`]: a read through Windows' share of a distro can stall
    /// for good.
    pub fn read_end(&self, path: &Path, bytes: u64) -> std::io::Result<Option<Vec<u8>>> {
        self.read_end_with(path, bytes, |i| i.output_within(ASK_WAIT))
    }

    /// [`Backend::read_end`], with `run` running the `tail` (`wsl.exe`, or
    /// a stand-in).
    pub fn read_end_with(
        &self,
        path: &Path,
        bytes: u64,
        run: impl FnOnce(&Invocation) -> std::io::Result<std::process::Output>,
    ) -> std::io::Result<Option<Vec<u8>>> {
        match self.tail(path, bytes)? {
            None => read_end(path, bytes),
            Some(tail) => {
                let out = run(&tail)?;
                Ok(out.status.success().then_some(out.stdout))
            }
        }
    }

    /// `tail` of the last `bytes` of `path` inside WSL; none when the
    /// backend is here.
    fn tail(&self, path: &Path, bytes: u64) -> std::io::Result<Option<Invocation>> {
        let root = match &self.host {
            Host::Native => return Ok(None),
            Host::Wsl(w) => w.root(),
            Host::Ssh(m) => {
                return Err(std::io::Error::other(format!(
                    "{}'s files are read through its link",
                    m.name
                )));
            }
        };
        let rest = path.strip_prefix(&self.paths.root).map_err(|_| {
            std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                format!("{} isn't in the backend's folder", path.display()),
            )
        })?;
        let there = rest
            .iter()
            .fold(root, |at, part| format!("{at}/{}", part.to_string_lossy()));
        Ok(Some(
            self.host
                .invocation("tail", &["-c", &bytes.to_string(), &there]),
        ))
    }

    /// The hub's ports, from its `state.toml`, read as
    /// [`Backend::read_end`] reads.
    pub fn ports(&self) -> Result<Option<HubPorts>> {
        let state = self.paths.hub_state();
        self.read_end(&state, STATE_MAX)
            .with_context(|| format!("reading {}", state.display()))?
            .map(|text| {
                toml::from_str(&String::from_utf8_lossy(&text))
                    .with_context(|| format!("reading {}", state.display()))
            })
            .transpose()
    }

    /// The connection, never waiting on the backend past [`ASK_WAIT`].
    pub fn connection(&self) -> Result<Option<Connection>> {
        self.connection_with(|i| i.output_within(ASK_WAIT))
    }

    /// The connection, with `run` running what a WSL backend is asked
    /// (`wsl.exe`, or a stand-in).
    pub fn connection_with(
        &self,
        run: impl FnOnce(&Invocation) -> std::io::Result<std::process::Output>,
    ) -> Result<Option<Connection>> {
        match &self.host {
            Host::Native => {
                read_connection(&self.paths, &Secrets::for_host(&self.paths, &self.host)?)
            }
            host => connection_over(host, run),
        }
    }
}

/// The connection as Desk Helper on `host` (a WSL distro, a machine over
/// SSH) says it, with `run` running what it is asked. What it printed holds
/// the tokens, so no error here ever carries it.
pub fn connection_over(
    host: &Host,
    run: impl FnOnce(&Invocation) -> std::io::Result<std::process::Output>,
) -> Result<Option<Connection>> {
    let (helper, place) = match host {
        Host::Native => eyre::bail!("Desk Helper here is read from its own files"),
        Host::Wsl(w) => (w.helper(), format!("in {}", w.distro)),
        Host::Ssh(m) => (m.helper(), format!("on {}", m.name)),
    };
    let out = run(&host.invocation(&helper, &["connection", "--json"]))
        .with_context(|| format!("asking Desk Helper {place} for its hub"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        match host {
            // A machine's words are its own: shown as such, and cleaned.
            Host::Ssh(m) => eyre::bail!(
                "Desk Helper {place} couldn't say where its hub is.{}",
                crate::machine::said_by(&m.name, &stderr)
                    .map(|s| format!(" {s}"))
                    .unwrap_or_default()
            ),
            _ => eyre::bail!("Desk Helper {place} couldn't say: {}", stderr.trim()),
        }
    }
    parse_connection(&out.stdout)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{HubPorts, KeyStore, write_ports};

    #[test]
    fn the_connection_waits_for_the_ports_and_the_token() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        let secrets = Secrets::of(&paths, KeyStore::File);
        assert_eq!(read_connection(&paths, &secrets).unwrap(), None);
        let ports = HubPorts {
            postgres: 1,
            admin: 2,
            gateway: 3,
            memory: 4,
        };
        write_ports(&paths.hub_state(), &ports).unwrap();
        assert_eq!(read_connection(&paths, &secrets).unwrap(), None);
        secrets.set(Secret::GatewayToken, "admin").unwrap();
        let unpaired = read_connection(&paths, &secrets).unwrap().unwrap();
        assert_eq!(unpaired.gateway_url, "http://127.0.0.1:3");
        assert_eq!(unpaired.device_token, None);
        secrets
            .set_account(&device_token_account(LOCAL_HUB_ID), "device")
            .unwrap();
        let paired = read_connection(&paths, &secrets).unwrap().unwrap();
        assert_eq!(paired.device_token.as_deref(), Some("device"));
        let said = serde_json::to_vec(&Some(paired.clone())).unwrap();
        assert_eq!(parse_connection(&said).unwrap(), Some(paired.clone()));
        assert_eq!(parse_connection(b"null").unwrap(), None);
        // What an older helper says, without its version, still reads.
        let older =
            br#"{"gateway_url":"http://127.0.0.1:3","admin_token":"admin","device_token":null}"#;
        assert_eq!(parse_connection(older).unwrap().unwrap().version, None);
        let said = serde_json::to_vec(&Connection {
            version: Some("0.3.0".into()),
            ..paired.clone()
        })
        .unwrap();
        assert_eq!(
            parse_connection(&said).unwrap().unwrap().version.as_deref(),
            Some("0.3.0")
        );
        assert!(parse_connection(b"Welcome to Ubuntu").is_err());
    }

    #[test]
    fn a_check_says_what_failed() {
        assert_eq!(
            Check::of(Some("2.39".into()), "x86_64", true, true).problem(),
            None
        );
        assert_eq!(
            Check::of(Some("2.35".into()), "x86_64", true, true).problem(),
            None,
            "Ubuntu 22.04"
        );
        let old = Check::of(Some("2.31".into()), "x86_64", true, true);
        assert!(!old.ok);
        let said = old.problem().unwrap();
        assert!(said.contains("glibc 2.34 or newer"), "{said}");
        assert!(said.contains("glibc 2.31"), "{said}");
        assert!(
            Check::of(None, "x86_64", true, false)
                .problem()
                .unwrap()
                .contains("Windows drive")
        );
        assert!(
            Check::of(None, "riscv64", true, true)
                .problem()
                .unwrap()
                .contains("riscv64")
        );
        let said = serde_json::to_string(&old).unwrap();
        assert_eq!(serde_json::from_str::<Check>(&said).unwrap(), old);
    }

    #[test]
    fn the_chosen_backend_is_kept_in_the_apps_folder() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        assert_eq!(read_host(&paths).unwrap(), None);
        let host = Host::Wsl(Wsl {
            distro: "Ubuntu".into(),
            user: "sarah".into(),
            home: "/home/sarah".into(),
            automount: "/mnt/".into(),
        });
        write_host(&paths, &host).unwrap();
        assert_eq!(read_host(&paths).unwrap(), Some(host));
    }

    #[test]
    fn glibc_must_be_rhel_9s_or_newer() {
        for (v, ok) in [
            ("2.34", true),
            ("2.35", true),
            ("2.36", true),
            ("2.39", true),
            ("3.0", true),
            ("2.34.1", true),
            ("2.33", false),
            ("2.31", false),
            ("2.28", false),
            ("1.99", false),
            ("", false),
            ("musl", false),
        ] {
            assert_eq!(glibc_supported(v), ok, "{v}");
        }
    }

    #[test]
    fn a_wsl_backend_is_opened_through_the_distros_share() {
        let backend = Backend::wsl(Wsl {
            distro: "Ubuntu".into(),
            user: "sarah".into(),
            home: "/home/sarah".into(),
            automount: "/mnt/".into(),
        });
        assert_eq!(
            backend.paths.root,
            std::path::PathBuf::from(r"\\wsl.localhost\Ubuntu\home\sarah\.local\share\Desk")
        );
        assert_eq!(Backend::native(Paths::at("/x")).paths, Paths::at("/x"));
    }

    #[test]
    fn inside_wsl_a_file_is_asked_of_the_distro_never_read_through_its_share() {
        let backend = Backend::wsl(Wsl {
            distro: "Ubuntu".into(),
            user: "sarah".into(),
            home: "/home/sarah/".into(),
            automount: "/mnt/".into(),
        });
        let log = backend.paths.logs().join("desk-hubd.log");
        let tail = backend.tail(&log, 65536).unwrap().unwrap();
        assert_eq!(tail.program, std::path::Path::new("wsl.exe"));
        assert_eq!(
            tail.args,
            [
                "-d",
                "Ubuntu",
                "--cd",
                "/home/sarah/",
                "--exec",
                "tail",
                "-c",
                "65536",
                "/home/sarah/.local/share/Desk/logs/desk-hubd.log"
            ]
        );
        let elsewhere = Path::new("/etc/passwd");
        assert_eq!(
            backend.tail(elsewhere, 1).unwrap_err().kind(),
            std::io::ErrorKind::InvalidInput
        );
    }

    #[cfg(unix)]
    #[test]
    fn inside_wsl_a_missing_file_is_none_and_a_tail_that_never_answers_an_error() {
        use std::os::unix::process::ExitStatusExt;
        let backend = Backend::wsl(Wsl {
            distro: "Ubuntu".into(),
            user: "sarah".into(),
            home: "/home/sarah".into(),
            automount: "/mnt/".into(),
        });
        let log = backend.paths.logs().join("hub.log");
        let said = |code: i32, stdout: &[u8]| {
            let stdout = stdout.to_vec();
            move |_: &Invocation| {
                Ok(std::process::Output {
                    status: std::process::ExitStatus::from_raw(code << 8),
                    stdout,
                    stderr: Vec::new(),
                })
            }
        };
        assert_eq!(
            backend.read_end_with(&log, 4, said(0, b"end\n")).unwrap(),
            Some(b"end\n".to_vec())
        );
        assert_eq!(backend.read_end_with(&log, 4, said(1, b"")).unwrap(), None);
        let timed_out = backend.read_end_with(&log, 4, |_| {
            Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "no answer",
            ))
        });
        assert_eq!(timed_out.unwrap_err().kind(), std::io::ErrorKind::TimedOut);
    }

    #[test]
    fn here_only_the_end_of_a_file_is_read_and_a_missing_one_is_none() {
        let dir = tempfile::tempdir().unwrap();
        let backend = Backend::native(Paths::at(dir.path()));
        let log = dir.path().join("a.log");
        assert_eq!(backend.read_end(&log, 4).unwrap(), None);
        std::fs::write(&log, b"start\xff end").unwrap();
        assert_eq!(backend.read_end(&log, 4).unwrap().unwrap(), b" end");
        assert_eq!(
            backend.read_end(&log, 100).unwrap().unwrap(),
            b"start\xff end"
        );
        assert_eq!(backend.ports().unwrap(), None);
        let ports = HubPorts {
            postgres: 1,
            admin: 2,
            gateway: 3,
            memory: 4,
        };
        write_ports(&backend.paths.hub_state(), &ports).unwrap();
        assert_eq!(backend.ports().unwrap(), Some(ports));
    }
}
