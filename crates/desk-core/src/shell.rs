//! The environment a terminal would have. launchd, systemd and the desktop
//! start Desk's processes with almost none of it, so `claude`, `codex`, nvm
//! and Homebrew wouldn't be found.

use std::collections::BTreeMap;
use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const MARKER: &str = "__DESK_ENV__";
const TIMEOUT: Duration = Duration::from_secs(20);

/// The login shell's environment, or this process's own when the shell
/// can't be read in time.
pub fn login_env() -> BTreeMap<String, String> {
    read_login_env().unwrap_or_else(|| std::env::vars().collect())
}

/// The login shell's environment; none when the shell can't be read in
/// time.
pub fn read_login_env() -> Option<BTreeMap<String, String>> {
    let shell = login_shell(
        std::env::var("SHELL").ok().as_deref(),
        account_shell().as_deref(),
        |p| std::path::Path::new(p).is_file(),
    );
    read(&shell)
}

/// The shell when neither `$SHELL` nor the account names one.
const FALLBACK_SHELL: &str = if cfg!(target_os = "macos") {
    "/bin/zsh"
} else {
    "/bin/sh"
};

/// The person's login shell: `$SHELL` when it is a file, else the one their
/// account names, else the system's own.
pub fn login_shell(
    shell: Option<&str>,
    account: Option<&str>,
    is_file: impl Fn(&str) -> bool,
) -> String {
    [shell, account]
        .into_iter()
        .flatten()
        .find(|s| is_file(s))
        .unwrap_or(FALLBACK_SHELL)
        .to_string()
}

/// The shell in a `getent passwd` line (its last field).
pub fn passwd_shell(line: &str) -> Option<String> {
    let shell = line.trim().split(':').nth(6)?.trim();
    (!shell.is_empty()).then(|| shell.to_string())
}

/// The shell in `dscl . -read /Users/<user> UserShell`'s answer.
pub fn dscl_shell(text: &str) -> Option<String> {
    let shell = text.trim().strip_prefix("UserShell:")?.trim();
    (!shell.is_empty()).then(|| shell.to_string())
}

/// The shell the person's account names.
fn account_shell() -> Option<String> {
    let user = std::env::var("USER").ok()?;
    let read = |program: &str, args: &[&str]| {
        let out = Command::new(program).args(args).output().ok()?;
        out.status
            .success()
            .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
    };
    if cfg!(target_os = "macos") {
        read(
            "dscl",
            &[".", "-read", &format!("/Users/{user}"), "UserShell"],
        )
        .and_then(|t| dscl_shell(&t))
    } else {
        read("getent", &["passwd", &user]).and_then(|t| passwd_shell(&t))
    }
}

fn read(shell: &str) -> Option<BTreeMap<String, String>> {
    let script = format!("printf '\\0{MARKER}\\0'; env -0");
    let mut child = Command::new(shell)
        .args(["-l", "-i", "-c", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let started = Instant::now();
    loop {
        if child.try_wait().ok()?.is_some() {
            break;
        }
        if started.elapsed() > TIMEOUT {
            let _ = child.kill();
            return None;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let mut out = Vec::new();
    child.stdout.take()?.read_to_end(&mut out).ok()?;
    parse_env(&out)
}

/// The variables after the marker, so whatever a shell profile prints first
/// is ignored.
pub fn parse_env(raw: &[u8]) -> Option<BTreeMap<String, String>> {
    let text = String::from_utf8_lossy(raw);
    let (_, after) = text.split_once(&format!("\0{MARKER}\0"))?;
    Some(
        after
            .split('\0')
            .filter_map(|kv| kv.split_once('='))
            .filter(|(k, _)| !k.is_empty())
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect(),
    )
}

/// An environment for running `claude` or `codex` on the person's behalf:
/// nothing a parent Claude Code session leaked into it.
pub fn without_claude_markers(env: BTreeMap<String, String>) -> BTreeMap<String, String> {
    env.into_iter()
        .filter(|(k, _)| !k.starts_with("CLAUDE"))
        .collect()
}

/// A program's full path on `env`'s PATH.
pub fn which(program: &str, env: &BTreeMap<String, String>) -> Option<std::path::PathBuf> {
    env.get("PATH")?
        .split(':')
        .map(|dir| std::path::Path::new(dir).join(program))
        .find(|p| p.is_file())
}

/// Where the official Claude Code and Codex installers put their
/// launchers: `~/.local/bin`, which a login shell may not have on PATH until
/// a new terminal opens.
pub fn local_bin(env: &BTreeMap<String, String>) -> Option<std::path::PathBuf> {
    Some(std::path::Path::new(env.get("HOME")?).join(".local/bin"))
}

/// Where the installers people use put Claude Code and Codex, besides
/// `~/.local/bin` (their own installers'): Claude Code's own npm folder
/// (`~/.claude/local`), npm's global folder (`$NPM_CONFIG_PREFIX/bin`, or
/// the usual `~/.npm-global/bin`), Volta's and Homebrew's. A login shell
/// may not have one on PATH until a new terminal opens, or ever.
pub fn install_dirs(env: &BTreeMap<String, String>) -> Vec<std::path::PathBuf> {
    let mut dirs: Vec<std::path::PathBuf> = Vec::new();
    if let Some(home) = env.get("HOME").map(std::path::Path::new) {
        dirs.push(home.join(".local/bin"));
        dirs.push(home.join(".claude/local"));
        dirs.push(home.join(".npm-global/bin"));
        dirs.push(home.join(".volta/bin"));
    }
    dirs.extend(nvm_bins(env));
    // Only an absolute prefix: a relative one would be looked in wherever
    // Desk happens to run from.
    if let Some(prefix) = env
        .get("NPM_CONFIG_PREFIX")
        .or_else(|| env.get("npm_config_prefix"))
        .map(std::path::Path::new)
        .filter(|p| p.is_absolute())
    {
        dirs.push(prefix.join("bin"));
    }
    dirs.push("/opt/homebrew/bin".into());
    dirs.push("/usr/local/bin".into());
    dirs
}

/// The `bin` folder of nvm's default Node, where `npm install -g` puts
/// Codex or Claude Code under nvm. nvm loads in `~/.zshrc`, which a login
/// shell doesn't read, so its folder is never on that PATH. The default is
/// the newest installed version its `alias/default` names (`24`, `v24.15.0`),
/// else the newest installed one. Its `node` is in the same folder, so a
/// launcher's `#!/usr/bin/env node` finds it too.
pub fn nvm_bin(env: &BTreeMap<String, String>) -> Option<std::path::PathBuf> {
    let root = match env.get("NVM_DIR").map(std::path::Path::new) {
        Some(d) if d.is_absolute() => d.to_path_buf(),
        _ => std::path::Path::new(env.get("HOME")?).join(".nvm"),
    };
    let wanted = std::fs::read_to_string(root.join("alias/default"))
        .ok()
        .map(|a| a.trim().trim_start_matches('v').to_string())
        .filter(|a| !a.is_empty() && a.split('.').all(|n| n.parse::<u32>().is_ok()));
    let versions: Vec<(Vec<u32>, std::path::PathBuf)> =
        std::fs::read_dir(root.join("versions/node"))
            .ok()?
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                let parts: Option<Vec<u32>> = name
                    .strip_prefix('v')?
                    .split('.')
                    .map(|n| n.parse().ok())
                    .collect();
                let bin = e.path().join("bin");
                Some((parts?, bin)).filter(|(_, b)| b.is_dir())
            })
            .collect();
    let newest = |of: &mut dyn Iterator<Item = &(Vec<u32>, std::path::PathBuf)>| {
        of.max_by(|a, b| a.0.cmp(&b.0)).map(|(_, b)| b.clone())
    };
    let named = wanted.and_then(|w| {
        let want: Vec<u32> = w.split('.').filter_map(|n| n.parse().ok()).collect();
        newest(&mut versions.iter().filter(|(v, _)| v.starts_with(&want)))
    });
    named.or_else(|| newest(&mut versions.iter()))
}

/// Every nvm Node's `bin` folder: the default's ([`nvm_bin`]) first, then
/// the rest, newest first. A CLI installed with `npm install -g` lives under
/// the Node that was current then, which needn't be the default now (a
/// newer Node installed later, or a default nvm names as `node`), so each
/// is looked in.
pub fn nvm_bins(env: &BTreeMap<String, String>) -> Vec<std::path::PathBuf> {
    let Some(first) = nvm_bin(env) else {
        return Vec::new();
    };
    let root = first
        .parent()
        .and_then(|v| v.parent())
        .map(std::path::Path::to_path_buf);
    let mut rest: Vec<(Vec<u32>, std::path::PathBuf)> = root
        .and_then(|r| std::fs::read_dir(r).ok())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let parts: Option<Vec<u32>> = name
                .strip_prefix('v')?
                .split('.')
                .map(|n| n.parse().ok())
                .collect();
            let bin = e.path().join("bin");
            Some((parts?, bin)).filter(|(_, b)| b.is_dir() && *b != first)
        })
        .collect();
    rest.sort_by(|a, b| b.0.cmp(&a.0));
    std::iter::once(first)
        .chain(rest.into_iter().map(|(_, b)| b))
        .collect()
}

/// `env` with each of [`install_dirs`] at the end of PATH when it isn't
/// there (`~/.local/bin` first), so a CLI installed while Desk runs, or by
/// npm or Homebrew outside the login shell's PATH, is found without a
/// restart.
pub fn with_local_bin(mut env: BTreeMap<String, String>) -> BTreeMap<String, String> {
    let mut path: Vec<String> = env
        .get("PATH")
        .map(|p| {
            p.split(':')
                .filter(|d| !d.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let before = path.len();
    for dir in install_dirs(&env) {
        let dir = dir.to_string_lossy().into_owned();
        if !path.contains(&dir) {
            path.push(dir);
        }
    }
    if path.len() != before {
        env.insert("PATH".into(), path.join(":"));
    }
    env
}

/// A program on `env`'s PATH or in one of [`install_dirs`].
pub fn find_program(program: &str, env: &BTreeMap<String, String>) -> Option<std::path::PathBuf> {
    which(program, &with_local_bin(env.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn login_env_is_read_after_the_marker_so_shell_noise_is_ignored() {
        let raw =
            b"Welcome!\n\0__DESK_ENV__\0PATH=/opt/homebrew/bin:/usr/bin\0HOME=/Users/k\0EQ=a=b\0";
        let env = parse_env(raw).unwrap();
        assert_eq!(env["PATH"], "/opt/homebrew/bin:/usr/bin");
        assert_eq!(env["EQ"], "a=b");
        assert_eq!(env.len(), 3);
        assert!(parse_env(b"no marker").is_none());
    }

    #[test]
    fn the_login_shell_is_shell_then_the_accounts_then_the_systems() {
        let exists = |p: &str| ["/bin/zsh", "/usr/bin/fish"].contains(&p);
        assert_eq!(
            login_shell(Some("/usr/bin/fish"), Some("/bin/zsh"), exists),
            "/usr/bin/fish"
        );
        assert_eq!(
            login_shell(Some("/gone/bash"), Some("/bin/zsh"), exists),
            "/bin/zsh"
        );
        assert_eq!(login_shell(None, Some("/gone"), exists), FALLBACK_SHELL);
        assert_eq!(
            passwd_shell("sarah:x:1000:1000:Sarah Lee:/home/sarah:/usr/bin/fish\n").as_deref(),
            Some("/usr/bin/fish")
        );
        assert_eq!(passwd_shell("sarah:x:1000:1000::/home/sarah:"), None);
        assert_eq!(
            dscl_shell("UserShell: /bin/zsh\n").as_deref(),
            Some("/bin/zsh")
        );
        assert_eq!(dscl_shell("No such key: UserShell"), None);
    }

    #[test]
    fn programs_are_found_on_the_given_path_and_claude_markers_dropped() {
        let env = BTreeMap::from([
            ("PATH".to_string(), "/nope:/bin".to_string()),
            ("CLAUDE_CODE_CHILD_SESSION".to_string(), "1".to_string()),
        ]);
        assert_eq!(
            which("sh", &env).as_deref(),
            Some(std::path::Path::new("/bin/sh"))
        );
        assert!(which("no-such-program-desk", &env).is_none());
        assert!(
            !without_claude_markers(env)
                .keys()
                .any(|k| k.starts_with("CLAUDE"))
        );
    }

    #[test]
    fn a_cli_in_local_bin_is_found_off_path() {
        let home = tempfile::tempdir().unwrap();
        let bin = home.path().join(".local/bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("codex"), "").unwrap();
        let env = BTreeMap::from([
            ("PATH".to_string(), "/usr/bin".to_string()),
            (
                "HOME".to_string(),
                home.path().to_string_lossy().into_owned(),
            ),
        ]);
        assert_eq!(find_program("codex", &env), Some(bin.join("codex")));
        let path = with_local_bin(env)["PATH"].clone();
        assert!(
            path.starts_with(&format!("/usr/bin:{}:", bin.display())),
            "{path}"
        );
        let again = with_local_bin(BTreeMap::from([
            ("PATH".to_string(), path.clone()),
            (
                "HOME".to_string(),
                home.path().to_string_lossy().into_owned(),
            ),
        ]));
        assert_eq!(again["PATH"], path);
    }

    #[test]
    fn a_cli_is_found_where_its_installers_put_it_after_the_login_path() {
        let env = BTreeMap::from([
            ("HOME".to_string(), "/Users/k".to_string()),
            (
                "PATH".to_string(),
                "/usr/bin:/bin:/usr/local/bin".to_string(),
            ),
            ("NPM_CONFIG_PREFIX".to_string(), "/Users/k/.npm".to_string()),
        ]);
        let path = with_local_bin(env.clone())["PATH"].clone();
        assert_eq!(
            path,
            "/usr/bin:/bin:/usr/local/bin:/Users/k/.local/bin:/Users/k/.claude/local:/Users/k/.npm-global/bin:/Users/k/.volta/bin:/Users/k/.npm/bin:/opt/homebrew/bin"
        );
        // Once is enough.
        assert_eq!(with_local_bin(with_local_bin(env))["PATH"], path);

        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().display().to_string();
        let npm = dir.path().join(".npm-global/bin");
        std::fs::create_dir_all(&npm).unwrap();
        std::fs::write(npm.join("codex"), "#!/bin/sh\n").unwrap();
        let env = BTreeMap::from([
            ("HOME".to_string(), home),
            ("PATH".to_string(), "/usr/bin".to_string()),
        ]);
        assert_eq!(find_program("codex", &env), Some(npm.join("codex")));
    }

    #[test]
    fn codex_installed_under_nvm_is_found() {
        let dir = tempfile::tempdir().unwrap();
        let nvm = dir.path().join(".nvm");
        for v in ["v20.11.1", "v24.15.0", "v22.3.0"] {
            std::fs::create_dir_all(nvm.join("versions/node").join(v).join("bin")).unwrap();
        }
        let bin = |v: &str| nvm.join("versions/node").join(v).join("bin");
        std::fs::write(bin("v24.15.0").join("codex"), "#!/usr/bin/env node\n").unwrap();
        let env = BTreeMap::from([
            ("HOME".to_string(), dir.path().display().to_string()),
            ("PATH".to_string(), "/usr/bin".to_string()),
        ]);
        // No default named: the newest installed.
        assert_eq!(nvm_bin(&env), Some(bin("v24.15.0")));
        assert_eq!(
            find_program("codex", &env),
            Some(bin("v24.15.0").join("codex"))
        );
        // The default's version, by major or in full.
        std::fs::create_dir_all(nvm.join("alias")).unwrap();
        std::fs::write(nvm.join("alias/default"), "22\n").unwrap();
        assert_eq!(nvm_bin(&env), Some(bin("v22.3.0")));
        std::fs::write(nvm.join("alias/default"), "v20.11.1").unwrap();
        assert_eq!(nvm_bin(&env), Some(bin("v20.11.1")));
        // A name nvm resolves itself (`lts/*`, `node`): the newest.
        std::fs::write(nvm.join("alias/default"), "lts/*").unwrap();
        assert_eq!(nvm_bin(&env), Some(bin("v24.15.0")));
        // NVM_DIR wins over ~/.nvm; no nvm at all is nothing.
        let mut elsewhere = env.clone();
        elsewhere.insert(
            "NVM_DIR".into(),
            dir.path().join("none").display().to_string(),
        );
        assert_eq!(nvm_bin(&elsewhere), None);
        assert!(nvm_bins(&elsewhere).is_empty());
    }

    #[test]
    fn codex_under_an_older_node_than_the_default_is_found() {
        // Kingsley's Mac: alias/default says `node` (the newest, v26), but
        // Codex was installed with npm under v24 and v26 has none.
        let dir = tempfile::tempdir().unwrap();
        let nvm = dir.path().join(".nvm");
        let bin = |v: &str| nvm.join("versions/node").join(v).join("bin");
        for v in ["v22.23.3", "v24.15.0", "v26.13.1"] {
            std::fs::create_dir_all(bin(v)).unwrap();
            std::fs::write(bin(v).join("node"), "").unwrap();
        }
        std::fs::write(bin("v24.15.0").join("codex"), "#!/usr/bin/env node\n").unwrap();
        std::fs::create_dir_all(nvm.join("alias")).unwrap();
        std::fs::write(nvm.join("alias/default"), "node\n").unwrap();
        let env = BTreeMap::from([
            ("HOME".to_string(), dir.path().display().to_string()),
            ("PATH".to_string(), "/usr/bin".to_string()),
        ]);
        assert_eq!(
            nvm_bins(&env),
            vec![bin("v26.13.1"), bin("v24.15.0"), bin("v22.23.3")]
        );
        assert_eq!(
            find_program("codex", &env),
            Some(bin("v24.15.0").join("codex"))
        );
    }

    #[test]
    fn only_an_absolute_npm_prefix_is_looked_in() {
        let env = |prefix: &str| {
            BTreeMap::from([
                ("HOME".to_string(), "/Users/k".to_string()),
                ("NPM_CONFIG_PREFIX".to_string(), prefix.to_string()),
            ])
        };
        assert!(install_dirs(&env("/opt/npm")).contains(&std::path::PathBuf::from("/opt/npm/bin")));
        for relative in ["npm", "./npm", "../npm", ""] {
            let dirs = install_dirs(&env(relative));
            assert!(dirs.iter().all(|d| d.is_absolute()), "{relative}: {dirs:?}");
        }
    }
}
