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
            let dest = desk_core::Paths::new().ok()?.root.join("claude-plugin");
            // Never the shipped folder itself: Claude Code writes into the
            // plugin folders it loads (its typings), and a file added inside
            // Desk.app breaks its signature, so macOS calls Desk damaged at
            // its next start. One place for every version: the hub keeps
            // the folder it was last given for the sessions it starts
            // itself, so it must stay right across updates.
            match placed_plugin(&shipped, &dest) {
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

/// One copy at a time, whichever window asks.
static PLACING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// The shipped plugin copied to `dest`, writable, so Claude Code can write
/// beside it. A copy that already holds every shipped file as shipped is
/// used as it is (what Claude Code added stays); otherwise, after an update
/// changed it, it is copied again whole and put in place in one rename, at
/// the same path, which running sessions keep naming.
pub fn placed_plugin(shipped: &Path, dest: &Path) -> eyre::Result<PathBuf> {
    let _one = PLACING.lock().unwrap_or_else(|e| e.into_inner());
    if !holds(dest, shipped)? {
        let parent = dest
            .parent()
            .ok_or_else(|| eyre::eyre!("{} has no parent", dest.display()))?;
        let name = dest.file_name().unwrap_or_default().to_string_lossy();
        std::fs::create_dir_all(parent)?;
        let fresh = parent.join(format!(".{name}.new.{}", std::process::id()));
        let old = parent.join(format!(".{name}.old.{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&fresh);
        let _ = std::fs::remove_dir_all(&old);
        copy_tree(shipped, &fresh)?;
        if dest.exists() {
            std::fs::rename(dest, &old)?;
        }
        std::fs::rename(&fresh, dest)?;
        let _ = std::fs::remove_dir_all(&old);
    }
    Ok(dest.to_path_buf())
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
        let dest = t.path().join("data/claude-plugin");
        assert_eq!(placed_plugin(&from, &dest).unwrap(), dest);
        assert_eq!(
            std::fs::read_to_string(dest.join("hooks/hooks.json")).unwrap(),
            "{}"
        );
        // What Claude Code writes lands in the copy, never in the app's.
        std::fs::write(dest.join("tsconfig.json"), "{}").unwrap();
        assert_eq!(placed_plugin(&from, &dest).unwrap(), dest);
        assert!(dest.join("tsconfig.json").is_file());
        assert!(!from.join("tsconfig.json").exists());
    }

    #[test]
    fn an_update_refreshes_the_copy_where_it_is() {
        let t = tempfile::tempdir().unwrap();
        let from = shipped(t.path(), "{}");
        let dest = t.path().join("data/claude-plugin");
        placed_plugin(&from, &dest).unwrap();
        std::fs::write(from.join("hooks/hooks.json"), "{\"a\":1}").unwrap();
        assert_eq!(placed_plugin(&from, &dest).unwrap(), dest);
        assert_eq!(
            std::fs::read_to_string(dest.join("hooks/hooks.json")).unwrap(),
            "{\"a\":1}"
        );
        let names: Vec<_> = std::fs::read_dir(t.path().join("data"))
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(names, ["claude-plugin"]);
    }

    #[cfg(unix)]
    #[test]
    fn this_process_is_found() {
        let names = programs_under(&Host::Native, std::process::id()).unwrap();
        assert!(!names.is_empty());
    }
}
