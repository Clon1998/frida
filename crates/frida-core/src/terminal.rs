//! "Open in Terminal" (PLAN.md M24): opens the user's terminal app in a folder.
//!
//! The terminal is started as a fixed program with the folder as an argument or working
//! directory, never through a shell, so a folder name can't inject a command.

use std::path::{Path, PathBuf};
use std::process::Command;

use crate::error::{CoreError, Result};

/// The operating systems with a different way to open a terminal.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Os {
    MacOs,
    Windows,
    /// Linux and the other Unix systems.
    Unix,
}

impl Os {
    /// The system Frida runs on. `cfg!` is decided at compile time, like the `#[cfg]` on
    /// whole functions, but reads as an ordinary `bool`.
    pub fn current() -> Self {
        if cfg!(target_os = "macos") {
            Self::MacOs
        } else if cfg!(windows) {
            Self::Windows
        } else {
            Self::Unix
        }
    }
}

/// One way to start a terminal: a program, its arguments and the folder it starts in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalCommand {
    pub program: String,
    pub args: Vec<String>,
    pub current_dir: PathBuf,
    /// Windows: the program is a console program that needs its own console window.
    pub new_console: bool,
}

/// The commands to try, in order, to open a terminal in `dir`. `app` is the preference from
/// the settings (an app name on macOS, a program elsewhere); `env_terminal` is `$TERMINAL`.
///
/// Pure (no I/O), so every platform's choice can be tested on any machine.
pub fn terminal_commands(
    os: Os,
    app: Option<&str>,
    dir: &Path,
    env_terminal: Option<&str>,
) -> Vec<TerminalCommand> {
    let app = app.map(str::trim).filter(|a| !a.is_empty());
    let dir_arg = dir.to_string_lossy().into_owned();
    let command = |program: &str, args: Vec<String>, new_console: bool| TerminalCommand {
        program: program.to_string(),
        args,
        current_dir: dir.to_path_buf(),
        new_console,
    };
    match os {
        // `open -a <App> <folder>` opens the folder in that app: Terminal, iTerm, Ghostty, ...
        Os::MacOs => vec![command(
            "open",
            vec!["-a".into(), app.unwrap_or("Terminal").into(), dir_arg],
            false,
        )],
        Os::Windows => match app {
            Some(app) => vec![command(app, vec![], true)],
            None => vec![
                command("wt.exe", vec!["-d".into(), dir_arg], false),
                command("powershell.exe", vec!["-NoExit".into()], true),
            ],
        },
        Os::Unix => {
            let env_terminal = env_terminal.map(str::trim).filter(|t| !t.is_empty());
            match app.or(env_terminal) {
                Some(program) => vec![command(program, vec![], false)],
                None => vec![
                    command("x-terminal-emulator", vec![], false),
                    command("gnome-terminal", vec![], false),
                    command("konsole", vec![], false),
                    command("xterm", vec![], false),
                ],
            }
        }
    }
}

/// Opens a terminal in `dir`, trying [`terminal_commands`] in order until one starts.
pub fn open_terminal(app: Option<&str>, dir: &Path) -> Result<()> {
    if !dir.is_dir() {
        return Err(CoreError::NotFound {
            path: dir.to_path_buf(),
        });
    }
    let env_terminal = std::env::var("TERMINAL").ok();
    let commands = terminal_commands(Os::current(), app, dir, env_terminal.as_deref());
    let mut tried = Vec::new();
    for terminal in &commands {
        match start(terminal) {
            Ok(()) => return Ok(()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                tried.push(terminal.program.clone());
            }
            Err(err) => {
                return Err(CoreError::InvalidInput(format!(
                    "could not start {}: {err}",
                    terminal.program
                )));
            }
        }
    }
    Err(CoreError::InvalidInput(format!(
        "no terminal found (tried {}). Choose one in Settings → General.",
        tried.join(", ")
    )))
}

/// Starts one terminal command. `open` on macOS finishes right away, so it is waited for to
/// report "Unable to find application"; terminals on other systems keep running and are not
/// waited for.
fn start(terminal: &TerminalCommand) -> std::io::Result<()> {
    let mut command = Command::new(&terminal.program);
    command
        .args(&terminal.args)
        .current_dir(&terminal.current_dir);
    new_console(&mut command, terminal.new_console);
    if terminal.program == "open" {
        let out = command.output()?;
        if !out.status.success() {
            let message = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(std::io::Error::other(message));
        }
        return Ok(());
    }
    let mut child = command.spawn()?;
    // Wait on a thread, so the finished terminal process is cleaned up (on Unix a child that
    // is never waited for stays behind as a "zombie" until Frida exits).
    std::thread::spawn(move || child.wait());
    Ok(())
}

/// Windows: console programs such as PowerShell get their own window (`CREATE_NEW_CONSOLE`).
/// Frida has no console they could share. See `frida-git`'s `hide_console_window` for how
/// `#[cfg(windows)]` and `CommandExt` work.
#[cfg(windows)]
fn new_console(command: &mut Command, enabled: bool) {
    use std::os::windows::process::CommandExt;
    const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
    if enabled {
        command.creation_flags(CREATE_NEW_CONSOLE);
    }
}

#[cfg(not(windows))]
fn new_console(_command: &mut Command, _enabled: bool) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn programs(commands: &[TerminalCommand]) -> Vec<(&str, Vec<&str>)> {
        commands
            .iter()
            .map(|c| {
                (
                    c.program.as_str(),
                    c.args.iter().map(String::as_str).collect(),
                )
            })
            .collect()
    }

    #[test]
    fn macos_opens_the_folder_in_terminal_or_the_chosen_app() {
        let dir = Path::new("/work/orders api");
        let default = terminal_commands(Os::MacOs, None, dir, None);
        assert_eq!(
            programs(&default),
            vec![("open", vec!["-a", "Terminal", "/work/orders api"])]
        );
        let iterm = terminal_commands(Os::MacOs, Some(" iTerm "), dir, Some("ignored"));
        assert_eq!(
            programs(&iterm),
            vec![("open", vec!["-a", "iTerm", "/work/orders api"])]
        );
        // A blank preference is no preference.
        assert_eq!(terminal_commands(Os::MacOs, Some("  "), dir, None), default);
    }

    #[test]
    fn windows_tries_windows_terminal_then_powershell() {
        let dir = Path::new(r"C:\work\orders");
        let default = terminal_commands(Os::Windows, None, dir, None);
        assert_eq!(
            programs(&default),
            vec![
                ("wt.exe", vec!["-d", r"C:\work\orders"]),
                ("powershell.exe", vec!["-NoExit"]),
            ]
        );
        assert!(default[1].new_console);
        let custom = terminal_commands(Os::Windows, Some("pwsh.exe"), dir, None);
        assert_eq!(programs(&custom), vec![("pwsh.exe", vec![])]);
        assert_eq!(custom[0].current_dir, dir);
    }

    #[test]
    fn unix_uses_the_preference_then_terminal_then_common_terminals() {
        let dir = Path::new("/work/orders");
        let chosen = terminal_commands(Os::Unix, Some("kitty"), dir, Some("alacritty"));
        assert_eq!(programs(&chosen), vec![("kitty", vec![])]);
        let env = terminal_commands(Os::Unix, None, dir, Some("alacritty"));
        assert_eq!(programs(&env), vec![("alacritty", vec![])]);
        let fallback = terminal_commands(Os::Unix, None, dir, Some(""));
        assert_eq!(fallback[0].program, "x-terminal-emulator");
        assert!(fallback.iter().all(|c| c.current_dir == dir));
    }

    #[test]
    fn a_missing_folder_is_an_error() {
        let err = open_terminal(None, Path::new("/definitely/not/here")).unwrap_err();
        assert!(matches!(err, CoreError::NotFound { .. }), "{err}");
    }
}
