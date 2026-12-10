//! What Desk's grid terminals need from where they run: where Desk's Claude
//! Code plugin is (its hooks, which register a `claude` started in one of
//! them with the hub), and what is running in one (Codex is recognised this
//! way, by its process, not tracked).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use desk_core::host::Host;
use tauri::Manager;

/// Desk's Claude Code plugin folder as the terminals' shells name it: on
/// this computer a copy of the one shipped in the app's resources, or
/// inside WSL, installed beside the backend.
pub fn plugin_dir<R: tauri::Runtime>(app: &tauri::AppHandle<R>, host: &Host) -> Option<String> {
    match host {
        Host::Native => {
            let shipped = app.path().resource_dir().ok()?.join("claude-plugin");
            if !shipped.join("hooks").join("hooks.json").is_file() {
                return None;
            }
            let under = desk_core::Paths::new().ok()?.root.join("claude-plugin");
            let version = app.package_info().version.to_string();
            // Never the shipped folder itself: Claude Code writes into the
            // plugin folders it loads (its typings), and a file added inside
            // Desk.app breaks its signature, so macOS calls Desk damaged at
            // its next start.
            match placed_plugin(&shipped, &under, &version) {
                Ok(dir) => Some(dir.to_string_lossy().into_owned()),
                Err(e) => {
                    tracing::warn!(error = %e, "Desk's Claude Code plugin couldn't be copied out of the app: terminals start without it");
                    None
                }
            }
        }
        Host::Wsl(w) => Some(format!("{}/current/claude-plugin", w.bin())),
        // Named from the machine's home, read over SSH (`desk_machine::Link`).
        Host::Ssh(_) => None,
    }
}

/// How many versions' copies of the plugin are kept: a terminal started
/// before an update keeps naming its own until it ends.
const PLUGIN_COPIES_KEPT: usize = 3;

/// The shipped plugin copied to `under/{version}`, writable, so Claude Code
/// can write beside it. A copy that already holds every shipped file as
/// shipped is used as it is (what Claude Code added stays); otherwise it is
/// copied again whole and put in place in one rename. The oldest copies
/// beyond the newest few are removed.
pub fn placed_plugin(shipped: &Path, under: &Path, version: &str) -> eyre::Result<PathBuf> {
    let dest = under.join(version);
    if !holds(&dest, shipped)? {
        std::fs::create_dir_all(under)?;
        let fresh = under.join(format!(".{version}.{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&fresh);
        copy_tree(shipped, &fresh)?;
        let old = under.join(format!(".{version}.{}.old", std::process::id()));
        if dest.exists() {
            std::fs::rename(&dest, &old)?;
        }
        std::fs::rename(&fresh, &dest)?;
        let _ = std::fs::remove_dir_all(&old);
    }
    prune(under, &dest);
    Ok(dest)
}

/// Whether every file under `from` is in `to` with the same bytes.
fn holds(to: &Path, from: &Path) -> eyre::Result<bool> {
    if !to.is_dir() {
        return Ok(false);
    }
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let (src, dst) = (entry.path(), to.join(entry.file_name()));
        let same = if entry.file_type()?.is_dir() {
            holds(&dst, &src)?
        } else {
            std::fs::read(&dst).is_ok_and(|b| b == std::fs::read(&src).unwrap_or_default())
        };
        if !same {
            return Ok(false);
        }
    }
    Ok(true)
}

fn copy_tree(from: &Path, to: &Path) -> eyre::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let (src, dst) = (entry.path(), to.join(entry.file_name()));
        if entry.file_type()?.is_dir() {
            copy_tree(&src, &dst)?;
        } else {
            std::fs::copy(&src, &dst)?;
        }
    }
    Ok(())
}

/// Removes the copies past the newest [`PLUGIN_COPIES_KEPT`] (by when they
/// were made), never `current`, and leftovers of an interrupted copy.
fn prune(under: &Path, current: &Path) {
    let Ok(entries) = std::fs::read_dir(under) else {
        return;
    };
    let mut copies = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if entry.file_name().to_string_lossy().starts_with('.') {
            let _ = std::fs::remove_dir_all(&path);
        } else if path != current && path.is_dir() {
            let made = entry.metadata().and_then(|m| m.modified()).ok();
            copies.push((made, path));
        }
    }
    copies.sort_by_key(|c| std::cmp::Reverse(c.0));
    for (_, path) in copies.into_iter().skip(PLUGIN_COPIES_KEPT - 1) {
        let _ = std::fs::remove_dir_all(path);
    }
}

/// One process as `ps` lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Process {
    pub pid: u32,
    pub ppid: u32,
    /// The executable's name, without its folder (or a login shell's `-`).
    pub name: String,
}

/// `ps -Ao pid=,ppid=,comm=`: two numbers, then the command, which can
/// contain spaces.
pub fn parse_ps(text: &str) -> Vec<Process> {
    text.lines()
        .filter_map(|line| {
            let (pid, rest) = line.trim_start().split_once(char::is_whitespace)?;
            let (ppid, comm) = rest.trim_start().split_once(char::is_whitespace)?;
            let (pid, ppid, comm) = (pid.parse().ok()?, ppid.parse().ok()?, comm.trim());
            let name = comm.rsplit('/').next().unwrap_or(comm);
            let name = name.strip_prefix('-').unwrap_or(name).to_string();
            (!name.is_empty()).then_some(Process { pid, ppid, name })
        })
        .collect()
}

/// The process `pid` and everything it started, outermost first (each
/// generation in pid order).
pub fn under(all: &[Process], pid: u32) -> Vec<String> {
    let mut children: BTreeMap<u32, Vec<&Process>> = BTreeMap::new();
    for p in all {
        children.entry(p.ppid).or_default().push(p);
    }
    let Some(root) = all.iter().find(|p| p.pid == pid) else {
        return Vec::new();
    };
    let mut out = vec![root.name.clone()];
    let mut generation = vec![root.pid];
    while !generation.is_empty() {
        let mut next: Vec<&Process> = generation
            .iter()
            .flat_map(|pid| children.get(pid).into_iter().flatten().copied())
            .collect();
        next.sort_by_key(|p| p.pid);
        out.extend(next.iter().map(|p| p.name.clone()));
        generation = next.iter().map(|p| p.pid).collect();
    }
    out
}

/// What's running in a terminal whose shell is `pid` (on `host`), shell
/// first.
pub fn programs_under(host: &Host, pid: u32) -> eyre::Result<Vec<String>> {
    let out = host
        .invocation("ps", &["-Ao", "pid=,ppid=,comm="])
        .command()
        .output()?;
    if !out.status.success() {
        eyre::bail!("ps failed: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(under(&parse_ps(&String::from_utf8_lossy(&out.stdout)), pid))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PS: &str = "    1     0 /sbin/launchd
  400     1 /Applications/Desk.app/Contents/MacOS/Desk Helper
  501   400 -zsh
  620   501 /Users/someone/.local/bin/claude
  640   620 /bin/sh
  521   400 /bin/zsh
  700   521 node
  701   700 /usr/local/lib/node_modules/@openai/codex/bin/codex
  junk line
";

    #[test]
    fn reads_ps_with_spaces_and_login_shells() {
        let all = parse_ps(PS);
        assert_eq!(all.len(), 8);
        assert_eq!(all[1].name, "Desk Helper");
        assert_eq!(all[2].name, "zsh");
        assert_eq!(
            all[3],
            Process {
                pid: 620,
                ppid: 501,
                name: "claude".into()
            }
        );
    }

    #[test]
    fn lists_a_shell_and_what_it_started() {
        let all = parse_ps(PS);
        assert_eq!(under(&all, 501), ["zsh", "claude", "sh"]);
        assert_eq!(under(&all, 521), ["zsh", "node", "codex"]);
        assert!(under(&all, 9999).is_empty());
    }

    fn shipped(root: &Path, hooks: &str) -> PathBuf {
        let p = root.join("shipped");
        std::fs::create_dir_all(p.join("hooks")).unwrap();
        std::fs::create_dir_all(p.join(".claude-plugin")).unwrap();
        std::fs::write(p.join("hooks/hooks.json"), hooks).unwrap();
        std::fs::write(p.join(".claude-plugin/plugin.json"), "{}").unwrap();
        p
    }

    #[test]
    fn the_plugin_is_copied_out_of_the_app() {
        let t = tempfile::tempdir().unwrap();
        let from = shipped(t.path(), "{}");
        let under = t.path().join("data/claude-plugin");
        let dir = placed_plugin(&from, &under, "0.3.0").unwrap();
        assert_eq!(dir, under.join("0.3.0"));
        assert_eq!(
            std::fs::read_to_string(dir.join("hooks/hooks.json")).unwrap(),
            "{}"
        );
        // What Claude Code writes lands in the copy, never in the app's.
        std::fs::write(dir.join("tsconfig.json"), "{}").unwrap();
        assert_eq!(placed_plugin(&from, &under, "0.3.0").unwrap(), dir);
        assert!(dir.join("tsconfig.json").is_file());
        assert!(!from.join("tsconfig.json").exists());
    }

    #[test]
    fn a_changed_plugin_is_copied_again() {
        let t = tempfile::tempdir().unwrap();
        let from = shipped(t.path(), "{}");
        let under = t.path().join("claude-plugin");
        let dir = placed_plugin(&from, &under, "0.3.0").unwrap();
        std::fs::write(from.join("hooks/hooks.json"), "{\"a\":1}").unwrap();
        assert_eq!(placed_plugin(&from, &under, "0.3.0").unwrap(), dir);
        assert_eq!(
            std::fs::read_to_string(dir.join("hooks/hooks.json")).unwrap(),
            "{\"a\":1}"
        );
        let names: Vec<_> = std::fs::read_dir(&under)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(names, ["0.3.0"]);
    }

    #[test]
    fn only_the_newest_copies_are_kept() {
        let t = tempfile::tempdir().unwrap();
        let from = shipped(t.path(), "{}");
        let under = t.path().join("claude-plugin");
        for v in ["0.1.0", "0.2.0", "0.3.0", "0.4.0"] {
            placed_plugin(&from, &under, v).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let mut names: Vec<_> = std::fs::read_dir(&under)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(names, ["0.2.0", "0.3.0", "0.4.0"]);
    }

    #[cfg(unix)]
    #[test]
    fn this_process_is_found() {
        let names = programs_under(&Host::Native, std::process::id()).unwrap();
        assert!(!names.is_empty());
    }
}
