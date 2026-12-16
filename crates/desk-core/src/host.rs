//! Where Desk's backend runs, as the app sees it: on this computer itself,
//! inside a WSL distro on Windows, or on a machine of the person's own that
//! Desk reaches over SSH. Starting a program there and writing a path for
//! each side go through [`Host`], so nothing else needs to know which it is.

use std::collections::BTreeMap;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::LINUX_HELPER_EXECUTABLE;
pub use crate::machine::Machine;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Host {
    Native,
    Wsl(Wsl),
    /// A Linux machine the person owns (a build server), reached with their
    /// own `ssh`.
    Ssh(Machine),
}

/// A WSL distro the backend runs in, as setup found it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Wsl {
    pub distro: String,
    pub user: String,
    /// The person's home inside the distro, absolute (`/home/sarah`).
    pub home: String,
    /// Where Windows drives are mounted, with its trailing slash (`/mnt/`).
    pub automount: String,
}

/// WSL's own default for [`Wsl::automount`].
pub const DEFAULT_AUTOMOUNT: &str = "/mnt/";

/// A program to run, however this host runs programs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Invocation {
    pub program: PathBuf,
    pub args: Vec<String>,
}

impl Invocation {
    /// The command, with no console window flashing up on Windows.
    pub fn command(&self) -> std::process::Command {
        let mut command = std::process::Command::new(&self.program);
        command.args(&self.args);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        command
    }

    /// Its output, never waiting past `deadline` (see [`output_within`]).
    pub fn output_within(&self, deadline: Duration) -> io::Result<Output> {
        output_within(self.command(), deadline)
    }
}

/// `command`'s output, as [`Command::output`] gives it, but never waited
/// for past `deadline`: one still running then is killed and said to have
/// timed out, and one that ended while a process it started still holds
/// its output open is read no further than the deadline.
pub fn output_within(mut command: Command, deadline: Duration) -> io::Result<Output> {
    let started = Instant::now();
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let (done, drained) = mpsc::channel();
    let stdout = drain(child.stdout.take(), done.clone());
    let stderr = drain(child.stderr.take(), done);
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if started.elapsed() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                format!("it didn't answer within {} s", deadline.as_secs()),
            ));
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    for _ in 0..2 {
        if drained
            .recv_timeout(deadline.saturating_sub(started.elapsed()))
            .is_err()
        {
            break;
        }
    }
    Ok(Output {
        status,
        stdout: taken(&stdout),
        stderr: taken(&stderr),
    })
}

/// What `pipe` says, gathered as it comes on a thread of its own, which
/// says on `done` when the pipe has closed.
fn drain(pipe: Option<impl Read + Send + 'static>, done: mpsc::Sender<()>) -> Arc<Mutex<Vec<u8>>> {
    let said = Arc::new(Mutex::new(Vec::new()));
    let into = Arc::clone(&said);
    std::thread::spawn(move || {
        if let Some(mut pipe) = pipe {
            let mut chunk = [0u8; 8192];
            while let Ok(n @ 1..) = pipe.read(&mut chunk) {
                into.lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .extend_from_slice(&chunk[..n]);
            }
        }
        let _ = done.send(());
    });
    said
}

fn taken(said: &Mutex<Vec<u8>>) -> Vec<u8> {
    std::mem::take(
        &mut *said
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner),
    )
}

impl Wsl {
    /// The backend's folder inside the distro.
    pub fn root(&self) -> String {
        format!("{}/.local/share/Desk", self.home.trim_end_matches('/'))
    }

    /// The installed versions of the backend's programs.
    pub fn bin(&self) -> String {
        format!("{}/bin", self.root())
    }

    /// Desk Helper inside the distro, through the `current` link setup flips.
    pub fn helper(&self) -> String {
        format!("{}/current/{LINUX_HELPER_EXECUTABLE}", self.bin())
    }

    fn wsl(&self, args: impl IntoIterator<Item = String>) -> Invocation {
        Invocation {
            program: "wsl.exe".into(),
            args: ["-d", &self.distro, "--cd", &self.home, "--exec"]
                .into_iter()
                .map(str::to_string)
                .chain(args)
                .collect(),
        }
    }

    /// The drive letter and the rest of a path under [`Wsl::automount`].
    fn on_drive<'a>(&self, backend: &'a str) -> Option<(char, &'a str)> {
        let rest = backend.strip_prefix(self.automount.as_str())?;
        let mut chars = rest.chars();
        let letter = chars.next().filter(char::is_ascii_alphabetic)?;
        let after = chars.as_str();
        (after.is_empty() || after.starts_with('/')).then_some((letter, after))
    }
}

/// A path written with either separator, as its parts.
fn parts(path: &str) -> impl Iterator<Item = &str> {
    path.split(['/', '\\']).filter(|p| !p.is_empty())
}

impl Host {
    pub fn invocation(&self, program: &str, args: &[&str]) -> Invocation {
        let args = args.iter().map(|a| a.to_string());
        match self {
            Host::Native => Invocation {
                program: program.into(),
                args: args.collect(),
            },
            Host::Wsl(w) => w.wsl(std::iter::once(program.to_string()).chain(args)),
            Host::Ssh(m) => m.command(
                &std::iter::once(program.to_string())
                    .chain(args)
                    .collect::<Vec<_>>(),
            ),
        }
    }

    /// Desk Helper where this host runs it: none on this computer, where
    /// the app finds its own.
    pub fn helper(&self) -> Option<String> {
        match self {
            Host::Native => None,
            Host::Wsl(w) => Some(w.helper()),
            Host::Ssh(m) => Some(m.helper()),
        }
    }

    /// `script` run by a login shell, so the person's PATH and `~` apply.
    pub fn login_invocation(&self, script: &str) -> Invocation {
        self.invocation("/bin/sh", &["-lc", script])
    }

    /// A backend path as this computer's own file manager opens it.
    pub fn host_path(&self, backend: &str) -> PathBuf {
        match self {
            Host::Native => backend.into(),
            Host::Wsl(w) => match w.on_drive(backend) {
                Some((letter, rest)) => {
                    let rest: Vec<_> = parts(rest).collect();
                    format!("{}:\\{}", letter.to_ascii_uppercase(), rest.join("\\")).into()
                }
                None => {
                    let rest: Vec<_> = parts(backend).collect();
                    format!("\\\\wsl.localhost\\{}\\{}", w.distro, rest.join("\\")).into()
                }
            },
            // Not on this computer at all: the path as the machine says it,
            // which nothing here opens.
            Host::Ssh(_) => backend.into(),
        }
    }

    /// A path the person picked, as the backend sees it; none for one it
    /// can't reach (a network share, another distro).
    pub fn backend_path(&self, picked: &Path) -> Option<String> {
        let picked = picked.to_string_lossy();
        let w = match self {
            Host::Native => return Some(picked.into_owned()),
            // A folder picked on this computer isn't on the machine.
            Host::Ssh(_) => return None,
            Host::Wsl(w) => w,
        };
        let picked = picked
            .strip_prefix(r"\\?\UNC\")
            .map(|rest| format!(r"\\{rest}"))
            .unwrap_or_else(|| picked.strip_prefix(r"\\?\").unwrap_or(&picked).to_string());
        if let Some(unc) = picked.strip_prefix(r"\\") {
            let mut p = parts(unc);
            let server = p.next()?;
            let distro = p.next()?;
            let ours = (server.eq_ignore_ascii_case("wsl.localhost") || server == "wsl$")
                && distro.eq_ignore_ascii_case(&w.distro);
            return ours.then(|| format!("/{}", p.collect::<Vec<_>>().join("/")));
        }
        let mut chars = picked.chars();
        let letter = chars.next().filter(char::is_ascii_alphabetic)?;
        let rest = chars.as_str().strip_prefix(':')?;
        let rest: Vec<_> = parts(rest).collect();
        let drive = format!("{}{}", w.automount, letter.to_ascii_lowercase());
        Some(if rest.is_empty() {
            drive
        } else {
            format!("{drive}/{}", rest.join("/"))
        })
    }

    /// The host of the process reading `env`: inside WSL when WSL says so
    /// (it sets `WSL_DISTRO_NAME` in every process it starts).
    pub fn running_here(env: &BTreeMap<String, String>) -> Host {
        match env.get("WSL_DISTRO_NAME") {
            Some(distro) => Host::Wsl(Wsl {
                distro: distro.clone(),
                user: env.get("USER").cloned().unwrap_or_default(),
                home: env.get("HOME").cloned().unwrap_or_default(),
                automount: DEFAULT_AUTOMOUNT.into(),
            }),
            None => Host::Native,
        }
    }
}

/// The variable WSL's launcher passes the Windows computer's name in.
pub const COMPUTER_NAME_ENV: &str = "DESK_COMPUTER_NAME";

#[cfg(test)]
mod tests {
    #[cfg(unix)]
    mod bounded {
        use super::super::*;

        fn sh(script: &str) -> Command {
            let mut c = Command::new("sh");
            c.args(["-c", script]);
            c
        }

        #[test]
        fn a_quick_command_answers_as_output_would() {
            let out = output_within(
                sh("printf said; printf why >&2; exit 3"),
                Duration::from_secs(10),
            )
            .unwrap();
            assert_eq!(out.stdout, b"said");
            assert_eq!(out.stderr, b"why");
            assert_eq!(out.status.code(), Some(3));
        }

        #[test]
        fn a_long_answer_is_read_whole() {
            let out =
                output_within(sh("head -c 300000 /dev/zero"), Duration::from_secs(10)).unwrap();
            assert_eq!(out.stdout.len(), 300_000);
        }

        #[test]
        fn a_command_that_never_answers_is_stopped_at_the_deadline() {
            let started = Instant::now();
            let e = output_within(sh("sleep 30"), Duration::from_millis(300)).unwrap_err();
            assert_eq!(e.kind(), io::ErrorKind::TimedOut);
            assert!(started.elapsed() < Duration::from_secs(5));
        }

        #[test]
        fn what_a_command_said_is_kept_when_what_it_started_holds_its_output() {
            let started = Instant::now();
            let out =
                output_within(sh("printf done; sleep 30 &"), Duration::from_millis(500)).unwrap();
            assert!(out.status.success());
            assert_eq!(out.stdout, b"done");
            assert!(started.elapsed() < Duration::from_secs(5));
        }
    }

    use super::*;

    fn ubuntu() -> Host {
        Host::Wsl(Wsl {
            distro: "Ubuntu".into(),
            user: "sarah".into(),
            home: "/home/sarah".into(),
            automount: DEFAULT_AUTOMOUNT.into(),
        })
    }

    #[test]
    fn programs_run_directly_here_and_through_wsl_exe_in_wsl() {
        assert_eq!(
            Host::Native.invocation("desk-helper", &["--stop"]),
            Invocation {
                program: "desk-helper".into(),
                args: vec!["--stop".into()],
            }
        );
        let i = ubuntu().invocation(
            "/home/sarah/.local/share/Desk/bin/current/desk-helper",
            &["connection", "--json"],
        );
        assert_eq!(i.program, PathBuf::from("wsl.exe"));
        assert_eq!(
            i.args,
            [
                "-d",
                "Ubuntu",
                "--cd",
                "/home/sarah",
                "--exec",
                "/home/sarah/.local/share/Desk/bin/current/desk-helper",
                "connection",
                "--json"
            ]
        );
    }

    #[test]
    fn a_login_script_runs_in_a_login_shell_on_either_host() {
        assert_eq!(
            Host::Native.login_invocation("echo ~").args,
            ["-lc", "echo ~"]
        );
        let i = ubuntu().login_invocation("claude --version");
        assert_eq!(
            i.args[4..],
            ["--exec", "/bin/sh", "-lc", "claude --version"]
        );
    }

    #[test]
    fn the_backend_lives_in_the_linux_home() {
        let Host::Wsl(w) = ubuntu() else {
            unreachable!()
        };
        assert_eq!(w.root(), "/home/sarah/.local/share/Desk");
        assert_eq!(
            w.helper(),
            "/home/sarah/.local/share/Desk/bin/current/desk-helper"
        );
    }

    #[test]
    fn paths_cross_between_windows_and_wsl() {
        let host = ubuntu();
        let table = [
            ("/home/sarah/x", r"\\wsl.localhost\Ubuntu\home\sarah\x"),
            ("/mnt/c/Users/Sarah/dev", r"C:\Users\Sarah\dev"),
            ("/mnt/d", r"D:\"),
            (
                "/home/sarah/dev/acme web/ünïcode",
                r"\\wsl.localhost\Ubuntu\home\sarah\dev\acme web\ünïcode",
            ),
        ];
        for (backend, windows) in table {
            assert_eq!(host.host_path(backend), PathBuf::from(windows), "{backend}");
            assert_eq!(
                host.backend_path(Path::new(windows)).as_deref(),
                Some(backend.trim_end_matches('/')),
                "{windows}"
            );
        }
        assert_eq!(
            Host::Native
                .backend_path(Path::new("/Users/sarah/dev"))
                .as_deref(),
            Some("/Users/sarah/dev")
        );
    }

    #[test]
    fn older_and_verbatim_windows_forms_are_understood() {
        let host = ubuntu();
        for (picked, backend) in [
            (r"\\wsl$\Ubuntu\home\sarah\x", "/home/sarah/x"),
            (r"\\WSL.LOCALHOST\ubuntu\home\sarah", "/home/sarah"),
            (
                r"\\?\UNC\wsl.localhost\Ubuntu\home\sarah\x",
                "/home/sarah/x",
            ),
            (r"\\?\C:\Users\Sarah", "/mnt/c/Users/Sarah"),
            (r"c:/Users/Sarah/", "/mnt/c/Users/Sarah"),
        ] {
            assert_eq!(
                host.backend_path(Path::new(picked)).as_deref(),
                Some(backend),
                "{picked}"
            );
        }
    }

    #[test]
    fn a_share_or_another_distro_is_out_of_reach() {
        let host = ubuntu();
        for picked in [
            r"\\fileserver\team\docs",
            r"\\wsl.localhost\Debian\home\sarah",
            r"\\wsl$",
            "relative\\folder",
        ] {
            assert_eq!(host.backend_path(Path::new(picked)), None, "{picked}");
        }
    }

    #[test]
    fn automount_is_honoured() {
        let host = Host::Wsl(Wsl {
            automount: "/win/".into(),
            ..match ubuntu() {
                Host::Wsl(w) => w,
                Host::Native | Host::Ssh(_) => unreachable!(),
            }
        });
        assert_eq!(host.host_path("/win/e/data"), PathBuf::from(r"E:\data"));
        assert_eq!(
            host.backend_path(Path::new(r"E:\data")).as_deref(),
            Some("/win/e/data")
        );
        assert_eq!(
            host.host_path("/mnt/c/x"),
            PathBuf::from(r"\\wsl.localhost\Ubuntu\mnt\c\x")
        );
    }

    #[test]
    fn a_process_knows_when_wsl_started_it() {
        assert_eq!(Host::running_here(&BTreeMap::new()), Host::Native);
        let env = BTreeMap::from([
            ("WSL_DISTRO_NAME".to_string(), "Ubuntu-24.04".to_string()),
            ("USER".to_string(), "sarah".to_string()),
            ("HOME".to_string(), "/home/sarah".to_string()),
        ]);
        assert_eq!(
            Host::running_here(&env),
            Host::Wsl(Wsl {
                distro: "Ubuntu-24.04".into(),
                user: "sarah".into(),
                home: "/home/sarah".into(),
                automount: "/mnt/".into(),
            })
        );
    }

    #[test]
    fn the_host_is_kept_as_tagged_json() {
        assert_eq!(
            serde_json::to_value(ubuntu()).unwrap(),
            serde_json::json!({"kind": "wsl", "distro": "Ubuntu", "user": "sarah", "home": "/home/sarah", "automount": "/mnt/"})
        );
        assert_eq!(
            serde_json::from_value::<Host>(serde_json::json!({"kind": "native"})).unwrap(),
            Host::Native
        );
    }
}
