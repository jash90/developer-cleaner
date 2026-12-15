//! Finding developer tools from a GUI process.
//!
//! An app opened from Finder, the Dock or a login item inherits launchd's minimal `PATH`
//! (`/usr/bin:/bin:/usr/sbin:/sbin`). Tools installed with Homebrew, cargo, pipx or a
//! version manager are not on it, so a bare `Command::new("uv")` fails with "No such file
//! or directory" even though the same call works from a terminal or `tauri dev`.
//!
//! Programs are therefore resolved to an absolute path, and every child gets the extended
//! `PATH` too: package managers such as pnpm are scripts that start with
//! `#!/usr/bin/env node`, which fails the same way when `node` cannot be found.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;

/// Install locations that a login shell adds to `PATH` but launchd does not.
/// Relative entries are under the home folder.
const KNOWN_DIRS: &[&str] = &[
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    ".local/bin",
    ".cargo/bin",
    ".bun/bin",
    ".volta/bin",
    ".rbenv/shims",
    ".pyenv/shims",
    "Library/pnpm",
    "miniconda3/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
];

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

/// The inherited `PATH` first, so a user's own ordering still wins, then the known
/// install locations that are missing from it.
pub(crate) fn search_dirs() -> Vec<PathBuf> {
    dirs_for(std::env::var_os("PATH"), home_dir())
}

fn dirs_for(inherited: Option<OsString>, home: Option<PathBuf>) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = inherited
        .map(|path| std::env::split_paths(&path).collect())
        .unwrap_or_default();
    for entry in KNOWN_DIRS {
        let dir = if entry.starts_with('/') {
            PathBuf::from(entry)
        } else if let Some(home) = &home {
            home.join(entry)
        } else {
            continue;
        };
        if !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    dirs
}

/// `PATH` for child processes: the search directories that exist.
pub(crate) fn child_path() -> OsString {
    let existing: Vec<PathBuf> = search_dirs().into_iter().filter(|d| d.is_dir()).collect();
    std::env::join_paths(existing).unwrap_or_else(|_| std::env::var_os("PATH").unwrap_or_default())
}

fn executable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        path.is_file()
    }
}

/// Absolute path of `name`, looked up in [`search_dirs`].
pub(crate) fn find_program(name: &str) -> Option<PathBuf> {
    let candidates: Vec<String> = if cfg!(windows) {
        ["exe", "cmd", "bat"]
            .iter()
            .map(|ext| format!("{name}.{ext}"))
            .chain(std::iter::once(name.to_string()))
            .collect()
    } else {
        vec![name.to_string()]
    };
    search_dirs()
        .into_iter()
        .flat_map(|dir| candidates.iter().map(move |file| dir.join(file)))
        .find(|path| executable(path))
}

/// A command for `name` resolved to an absolute path, with the extended `PATH`.
/// `None` when the program is not installed in any known location.
pub(crate) fn command(name: &str) -> Option<Command> {
    let program = find_program(name)?;
    let mut command = Command::new(program);
    command.env("PATH", child_path());
    Some(command)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn launchd_path_is_extended_with_install_locations() {
        let home = PathBuf::from("/Users/someone");
        let dirs = dirs_for(
            Some("/usr/bin:/bin:/usr/sbin:/sbin".into()),
            Some(home.clone()),
        );
        assert_eq!(dirs[0], PathBuf::from("/usr/bin"));
        assert!(dirs.contains(&PathBuf::from("/opt/homebrew/bin")));
        assert!(dirs.contains(&home.join(".local/bin")));
        assert!(dirs.contains(&home.join(".cargo/bin")));
        // Already present entries are not repeated.
        assert_eq!(
            dirs.iter()
                .filter(|d| d.as_path() == Path::new("/usr/bin"))
                .count(),
            1
        );
    }

    #[test]
    fn inherited_order_wins() {
        let dirs = dirs_for(Some("/custom/bin:/usr/local/bin".into()), None);
        assert_eq!(dirs[0], PathBuf::from("/custom/bin"));
        assert_eq!(dirs[1], PathBuf::from("/usr/local/bin"));
    }

    #[test]
    fn unknown_program_is_none() {
        assert!(find_program("definitely-not-a-real-tool-4b1f").is_none());
    }
}
