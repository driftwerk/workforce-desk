//! Running `wsl.exe`: with UTF-8 output, and no console window flashing up.

use std::path::PathBuf;
use std::process::{Command, Output};
use std::time::Duration;

use desk_core::host::Invocation;
use eyre::{Context, Result};

/// The `wsl.exe` Desk runs: Windows' own, or a stand-in in tests.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WslExe {
    program: PathBuf,
}

impl WslExe {
    pub fn system() -> Self {
        Self::at("wsl.exe")
    }

    pub fn at(program: impl Into<PathBuf>) -> Self {
        Self {
            program: program.into(),
        }
    }

    /// `wsl.exe args…`, asked to answer in UTF-8 (`--list` otherwise
    /// answers in UTF-16).
    pub fn command<S: AsRef<std::ffi::OsStr>>(&self, args: &[S]) -> Command {
        let mut command = Invocation {
            program: self.program.clone(),
            args: Vec::new(),
        }
        .command();
        command.args(args).env("WSL_UTF8", "1");
        command
    }

    pub fn run<S: AsRef<std::ffi::OsStr>>(&self, args: &[S]) -> Result<Output> {
        self.ran(self.command(args).output())
    }

    /// Like [`WslExe::run`], for a question: never waited for past
    /// `deadline` (see [`desk_core::host::output_within`]).
    pub fn run_within<S: AsRef<std::ffi::OsStr>>(
        &self,
        args: &[S],
        deadline: Duration,
    ) -> Result<Output> {
        self.ran(desk_core::host::output_within(self.command(args), deadline))
    }

    fn ran(&self, output: std::io::Result<Output>) -> Result<Output> {
        output.with_context(|| format!("running {}", self.program.display()))
    }

    /// A WSL host's invocation (`Host::Wsl(…).invocation(…)`), through this
    /// `wsl.exe`.
    pub fn invoke(&self, invocation: &Invocation) -> Result<Output> {
        self.run(&invocation.args)
    }

    /// Like [`WslExe::invoke`], and its standard output when it succeeds.
    /// What WSL said when it fails goes to the log (a report has it), not
    /// into the words the person reads.
    pub fn answer(&self, invocation: &Invocation) -> Result<String> {
        said(invocation, self.invoke(invocation)?)
    }

    /// Like [`WslExe::answer`], for a question: never waited for past
    /// `deadline`.
    pub fn ask(&self, invocation: &Invocation, deadline: Duration) -> Result<String> {
        said(invocation, self.run_within(&invocation.args, deadline)?)
    }
}

/// `out`'s standard output when `invocation` succeeded; why not, plainly,
/// when it didn't.
fn said(invocation: &Invocation, out: Output) -> Result<String> {
    if !out.status.success() {
        tracing::warn!(
            args = %invocation.args.join(" "),
            code = ?out.status.code(),
            said = %crate::detect::decode(&out.stderr).trim(),
            "a command in WSL failed"
        );
        let said = crate::detect::decode(&out.stderr);
        match plain(&said) {
            Some(plain) => eyre::bail!("{plain}"),
            None => {
                eyre::bail!("Linux said no (Settings → Help can save a report with what it said)")
            }
        }
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// What WSL or the Linux in it said, in the person's words, when it is
/// something they can put right; none for anything else (which goes to the
/// log, not to them).
pub fn plain(said: &str) -> Option<String> {
    let s = said.to_lowercase();
    let says = |words: &[&str]| words.iter().any(|w| s.contains(w));
    Some(
        if says(&["no space left on device", "disk quota exceeded", "enospc"]) {
            "Linux in WSL is out of disk space. Free some (or make its disk bigger), then try again.".into()
        } else if says(&["read-only file system"]) {
            "Linux in WSL can't write to its disk (it's read-only now). Restart WSL with wsl --shutdown, then try again.".into()
        } else if says(&[
            "virtual machine platform",
            "hcs_e_hyperv_not_installed",
            "virtualization",
        ]) {
            "WSL needs virtualization turned on (in the BIOS) and Windows' Virtual Machine Platform. Turn them on, then try again.".into()
        } else if says(&["0x80072ee", "network", "could not resolve", "timed out"]) {
            "WSL couldn't reach the internet. Check your connection or VPN, then try again.".into()
        } else if says(&[
            "there is no distribution with the supplied name",
            "wsl_e_distro_not_found",
        ]) {
            "That Linux isn't in WSL any more. Look again.".into()
        } else {
            return None;
        },
    )
}

#[cfg(test)]
mod tests {
    use super::plain;

    #[cfg(unix)]
    #[test]
    fn a_question_that_hangs_is_given_up_on_at_its_deadline() {
        use super::WslExe;
        use desk_core::host::Invocation;
        use std::time::{Duration, Instant};
        let sh = WslExe::at("sh");
        let started = Instant::now();
        let asked = Invocation {
            program: "sh".into(),
            args: vec!["-c".into(), "sleep 30".into()],
        };
        let e = sh.ask(&asked, Duration::from_millis(300)).unwrap_err();
        assert!(format!("{e:#}").contains("didn't answer within"), "{e:#}");
        assert!(started.elapsed() < Duration::from_secs(5));
        let quick = Invocation {
            program: "sh".into(),
            args: vec!["-c".into(), "printf here".into()],
        };
        assert_eq!(sh.ask(&quick, Duration::from_secs(10)).unwrap(), "here");
    }

    #[test]
    fn what_people_can_fix_is_said_plainly_and_the_rest_not_at_all() {
        assert!(
            plain("tar: write error: No space left on device")
                .unwrap()
                .contains("out of disk space")
        );
        assert!(
            plain("Error code: Wsl/Service/CreateInstance/HCS_E_HYPERV_NOT_INSTALLED")
                .unwrap()
                .contains("virtualization")
        );
        assert!(
            plain("WslRegisterDistribution failed with error: 0x80072ee7")
                .unwrap()
                .contains("internet")
        );
        assert_eq!(plain("segfault at 0x0 in libc.so.6"), None);
    }
}
