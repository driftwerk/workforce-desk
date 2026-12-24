//! What Desk Helper does when asked rather than run: the app (on Windows,
//! through WSL) stops it, asks how to reach the hub, checks it can run, or
//! removes everything it keeps.

use std::collections::BTreeMap;
use std::path::Path;
use std::time::{Duration, Instant};

use desk_core::backend::Check;
use desk_core::host::Host;
use desk_core::install::Install;
use desk_core::{Paths, Secrets, backend, process};
use eyre::{Context, Result};

/// What the helper was started to do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Command {
    /// Keep the hub running (no arguments, or
    /// [`crate::programs::OVERRIDES`]); with `--machine`, as a machine's ([`crate::config::Mode::Machine`]).
    Run {
        machine: bool,
    },
    Stop,
    Connection,
    RemoveEverything,
    Check,
}

impl Command {
    pub fn parse(args: &[String]) -> Result<Command> {
        let has = |flag: &str| args.iter().any(|a| a == flag);
        Ok(match args.first().map(String::as_str) {
            Some("connection") if has("--json") => Command::Connection,
            Some("connection") => eyre::bail!("connection only answers --json"),
            _ if has("--stop") => Command::Stop,
            _ if has("--remove-everything") => Command::RemoveEverything,
            _ if has("--check") => Command::Check,
            // A machine is a Linux box Desk on another computer drives over
            // SSH: anywhere else `--machine` would strip a person's own
            // computer of its Desk agent and memories.
            _ if has(desk_core::backend_install::MACHINE_FLAG) && !cfg!(target_os = "linux") => {
                eyre::bail!("--machine is only for a Linux machine Desk drives over SSH")
            }
            _ => Command::Run {
                machine: has(desk_core::backend_install::MACHINE_FLAG),
            },
        })
    }
}

/// The process id in the helper's pid file, while that process is this
/// program (a pid left by one that crashed could name another by now).
fn running_helper(paths: &Paths) -> Option<u32> {
    let pid: u32 = std::fs::read_to_string(paths.helper_pid())
        .ok()?
        .trim()
        .parse()
        .ok()?;
    let name = std::env::current_exe()
        .ok()?
        .file_name()?
        .to_string_lossy()
        .into_owned();
    process::command_of(pid)
        .filter(|comm| process::is_program(comm, &name))
        .map(|_| pid)
}

/// How long a running helper gets to stop the hub, the memory store and
/// Postgres.
const STOP_WITHIN: Duration = Duration::from_secs(90);

/// `--stop`: signals the running helper and waits for it to go.
pub fn stop(paths: &Paths) -> Result<()> {
    let Some(pid) = running_helper(paths) else {
        return Ok(());
    };
    process::terminate(pid).context("stopping Desk Helper")?;
    let deadline = Instant::now() + STOP_WITHIN;
    while running_helper(paths) == Some(pid) {
        if Instant::now() > deadline {
            eyre::bail!("Desk Helper (process {pid}) is still running");
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    Ok(())
}

/// `connection --json`: how to reach the hub, with the version installed
/// here, or `null` until it is set up.
pub fn connection(paths: &Paths, env: &BTreeMap<String, String>) -> Result<String> {
    let secrets = Secrets::for_host(paths, &Host::running_here(env))?;
    may_tell(secrets.store())?;
    let exe = std::env::current_exe()?;
    let version = installed_version(&Install::of(&exe, env, paths), &exe);
    Ok(serde_json::to_string(
        &backend::read_connection(paths, &secrets)?.map(|c| backend::Connection {
            version: Some(version),
            ..c
        }),
    )?)
}

/// Whether `connection --json` may print the hub's tokens. Only where Desk
/// can't read them itself: inside WSL and on a machine, whose secrets are
/// a private file Desk reaches through `wsl.exe` or SSH. Where they are in
/// the keychain (or the Secret Service), printing them would hand the
/// hub's token, and through it every account's sign-in, to any program
/// the person runs, without the keychain ever asking.
fn may_tell(store: desk_core::KeyStore) -> Result<()> {
    match store {
        desk_core::KeyStore::File => Ok(()),
        desk_core::KeyStore::System => eyre::bail!(
            "connection --json is only for WSL and machines: on this computer Desk reads its hub from the keychain itself"
        ),
    }
}

/// The version this program is: the name of its version's folder where
/// Desk installs versions (a development build's says `+dev.…`, which its
/// own number doesn't), else the number it was built as.
pub fn installed_version(install: &Install, exe: &Path) -> String {
    let folder = match install {
        Install::Versioned { .. } => exe
            .parent()
            .and_then(Path::file_name)
            .map(|n| n.to_string_lossy().into_owned())
            .filter(|n| n != "current"),
        _ => None,
    };
    folder.unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string())
}

/// `--remove-everything`: ends the PTY holder (and the hub's terminals),
/// forgets the backend's secrets and deletes its folder. Refused while the
/// helper runs.
pub fn remove_everything(paths: &Paths, env: &BTreeMap<String, String>) -> Result<()> {
    if let Some(pid) = running_helper(paths) {
        eyre::bail!("Desk Helper (process {pid}) is still running; stop it first");
    }
    backend::remove_everything(paths, &Secrets::for_host(paths, &Host::running_here(env))?)
}

/// The 9p filesystem WSL 2 mounts Windows drives with.
const V9FS_MAGIC: i64 = 0x0102_1997;

/// Whether `root` is on a Windows drive: under WSL's mounts, or on 9p.
pub fn on_windows_drive(root: &Path, filesystem: Option<i64>) -> bool {
    root.starts_with(desk_core::host::DEFAULT_AUTOMOUNT) || filesystem == Some(V9FS_MAGIC)
}

// `statfs`'s `f_type` is i64, i32 or u32 by architecture.
#[cfg(target_os = "linux")]
#[allow(clippy::unnecessary_cast)]
fn filesystem(path: &Path) -> Option<i64> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut fs = std::mem::MaybeUninit::<libc::statfs>::uninit();
    // SAFETY: a NUL-terminated path and a buffer statfs fills.
    let found = unsafe { libc::statfs(path.as_ptr(), fs.as_mut_ptr()) } == 0;
    // SAFETY: statfs filled it.
    found.then(|| unsafe { fs.assume_init() }.f_type as i64)
}

#[cfg(not(target_os = "linux"))]
fn filesystem(_: &Path) -> Option<i64> {
    None
}

#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn glibc() -> Option<String> {
    // SAFETY: returns a static NUL-terminated string.
    let v = unsafe { std::ffi::CStr::from_ptr(libc::gnu_get_libc_version()) };
    Some(v.to_string_lossy().into_owned())
}

#[cfg(not(all(target_os = "linux", target_env = "gnu")))]
fn glibc() -> Option<String> {
    None
}

/// Whether Desk's folder (or the nearest folder of it that exists) is on
/// a Windows drive.
pub fn root_on_windows_drive(root: &Path) -> bool {
    let existing = root.ancestors().find(|p| p.exists()).unwrap_or(root);
    on_windows_drive(root, filesystem(existing))
}

pub fn check(paths: &Paths) -> Check {
    Check::of(
        glibc(),
        std::env::consts::ARCH,
        std::net::TcpListener::bind("127.0.0.1:0").is_ok(),
        !root_on_windows_drive(&paths.root),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn each_command_is_read_from_its_arguments() {
        let desktop = Command::Run { machine: false };
        assert_eq!(Command::parse(&args(&[])).unwrap(), desktop);
        for overrides in [
            ["--workforce", "/x/workforce"],
            ["--relay", "https://relay.example.com"],
        ] {
            assert_eq!(Command::parse(&args(&overrides)).unwrap(), desktop);
        }
        let machine = Command::parse(&args(&["--machine"]));
        if cfg!(target_os = "linux") {
            assert_eq!(machine.unwrap(), Command::Run { machine: true });
        } else {
            let refused = machine.unwrap_err().to_string();
            assert!(refused.contains("only for a Linux machine"), "{refused}");
        }
        assert_eq!(Command::parse(&args(&["--stop"])).unwrap(), Command::Stop);
        assert_eq!(
            Command::parse(&args(&["connection", "--json"])).unwrap(),
            Command::Connection
        );
        assert!(Command::parse(&args(&["connection"])).is_err());
        assert_eq!(
            Command::parse(&args(&["--remove-everything"])).unwrap(),
            Command::RemoveEverything
        );
        assert_eq!(Command::parse(&args(&["--check"])).unwrap(), Command::Check);
    }

    #[test]
    fn the_hubs_tokens_are_printed_only_where_they_are_kept_in_a_file() {
        assert!(may_tell(desk_core::KeyStore::File).is_ok());
        let refused = may_tell(desk_core::KeyStore::System)
            .unwrap_err()
            .to_string();
        assert!(refused.contains("only for WSL and machines"), "{refused}");
    }

    #[test]
    fn the_version_is_its_folders_where_desk_installs_versions() {
        let bin = PathBuf::from("/home/ana/.local/share/Desk/bin");
        let versioned = Install::Versioned { bin: bin.clone() };
        assert_eq!(
            installed_version(&versioned, &bin.join("0.3.0+dev.4f2a9c1e0b7d/desk-helper")),
            "0.3.0+dev.4f2a9c1e0b7d"
        );
        assert_eq!(
            installed_version(&versioned, &bin.join("current/desk-helper")),
            env!("CARGO_PKG_VERSION")
        );
        assert_eq!(
            installed_version(&Install::Package, Path::new("/usr/bin/desk-helper")),
            env!("CARGO_PKG_VERSION")
        );
    }

    #[test]
    fn a_check_passes_only_when_everything_does() {
        let good = Check::of(Some("2.39".into()), "x86_64", true, true);
        assert!(good.ok);
        assert_eq!(
            serde_json::to_value(&good).unwrap(),
            serde_json::json!({"ok": true, "glibc": "2.39", "arch": "x86_64", "loopback": true, "root_on_ext4": true})
        );
        assert!(Check::of(None, "aarch64", true, true).ok);
        assert!(!Check::of(Some("2.31".into()), "x86_64", true, true).ok);
        assert!(!Check::of(Some("2.39".into()), "riscv64", true, true).ok);
        assert!(!Check::of(Some("2.39".into()), "x86_64", false, true).ok);
        assert!(!Check::of(Some("2.39".into()), "x86_64", true, false).ok);
    }

    #[test]
    fn a_folder_on_a_windows_drive_is_found() {
        assert!(on_windows_drive(
            Path::new("/mnt/c/Users/sarah/Desk"),
            Some(0xEF53)
        ));
        assert!(on_windows_drive(Path::new("/data/Desk"), Some(V9FS_MAGIC)));
        assert!(!on_windows_drive(
            Path::new("/home/sarah/.local/share/Desk"),
            Some(0xEF53)
        ));
        assert!(!on_windows_drive(Path::new("/home/sarah/Desk"), None));
    }

    #[test]
    fn this_computer_passes_its_own_check() {
        let dir = tempfile::tempdir().unwrap();
        let check = check(&Paths::at(dir.path().join("Desk")));
        assert!(check.loopback && check.root_on_ext4, "{check:?}");
    }

    #[test]
    fn nothing_running_is_nothing_to_stop() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        stop(&paths).unwrap();
        std::fs::create_dir_all(paths.helper_pid().parent().unwrap()).unwrap();
        // A pid left behind that names some other process is never signalled.
        let mut other = std::process::Command::new("sleep")
            .arg("60")
            .spawn()
            .unwrap();
        std::fs::write(paths.helper_pid(), other.id().to_string()).unwrap();
        stop(&paths).unwrap();
        assert!(other.try_wait().unwrap().is_none());
        let _ = other.kill();
    }

    #[test]
    fn removing_everything_takes_the_folder_and_the_secrets() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path().join("Desk"));
        let secrets = Secrets::of(&paths, desk_core::KeyStore::File);
        desk_core::SecretStore::get_or_create(&secrets, desk_core::Secret::GatewayToken).unwrap();
        std::fs::create_dir_all(paths.logs()).unwrap();
        let wsl = BTreeMap::from([("WSL_DISTRO_NAME".to_string(), "Ubuntu".to_string())]);
        remove_everything(&paths, &wsl).unwrap();
        assert!(!paths.root.exists());
        remove_everything(&paths, &wsl).unwrap();
    }

    #[test]
    fn the_connection_is_null_until_the_hub_is_set_up() {
        let dir = tempfile::tempdir().unwrap();
        let wsl = BTreeMap::from([("WSL_DISTRO_NAME".to_string(), "Ubuntu".to_string())]);
        assert_eq!(connection(&Paths::at(dir.path()), &wsl).unwrap(), "null");
    }
}
