//! A best-effort persistent log of an install or uninstall (G10).
//!
//! The console and the report file of the elevated child are ephemeral; a failed setup must stay
//! diagnosable after the window is gone. Every step line and the final `DONE:` / `FAILED:` of a real
//! run (never a dry run) are appended to `%LOCALAPPDATA%\IME1.0\setup.log`, which survives the
//! uninstall. The file only holds what the person was already shown: step descriptions, warnings and
//! outcomes - no payload hashes, no license material, no secrets. Writing the log never fails the
//! setup itself.
//!
//! `PIME_SETUP_LOG_DIR` redirects the file for tests and power users. An **elevated** process ignores
//! it: a setup that restarted itself with administrator rights writes only to the per-user product
//! folder, never to a path chosen by an unelevated caller.

use std::io::Write;
use std::path::{Path, PathBuf};

/// The name of the file in the log directory.
pub const SETUP_LOG_NAME: &str = "setup.log";

/// L1: past this size the log is rotated to `setup.log.1` on the next open (best-effort), bounding the
/// disk an append-only log can consume across repeated reinstalls to ~2 MiB of history.
const MAX_LOG_BYTES: u64 = 1024 * 1024;

/// Appends one line per call; opened once per run, so every run gets its own block in the file.
pub struct SetupLog {
    file: std::fs::File,
}

impl SetupLog {
    /// Creates the folder if it is missing and opens (or creates) `<dir>/setup.log` for appending.
    /// L1: an overgrown log (past `MAX_LOG_BYTES`) is first rotated to `setup.log.1` (replacing the
    /// previous backup), so repeated reinstalls cannot grow it without bound. Best-effort: a rotation
    /// failure is swallowed and the append below still works on the old file.
    pub fn open(dir: &Path) -> std::io::Result<SetupLog> {
        std::fs::create_dir_all(dir)?;
        let path = dir.join(SETUP_LOG_NAME);
        if let Ok(meta) = std::fs::metadata(&path) {
            if meta.len() > MAX_LOG_BYTES {
                let _ = std::fs::rename(&path, dir.join("setup.log.1"));
            }
        }
        let file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)?;
        Ok(SetupLog { file })
    }

    /// Appends one line. A line that cannot be written is dropped: the log is best-effort by design.
    pub fn line(&mut self, s: &str) {
        let _ = writeln!(self.file, "{s}");
    }
}

/// Where the log lives: the per-user product folder under `LOCALAPPDATA`. Without `LOCALAPPDATA`
/// (a session that has none) the temp folder is the last resort, so a setup never fails over the log.
///
/// `elevated` must be the elevation of **this** process; `test_override` is the value of
/// `PIME_SETUP_LOG_DIR`, honored for a non-elevated process only.
pub fn default_dir(
    elevated: bool,
    local_app_data: Option<PathBuf>,
    test_override: Option<PathBuf>,
) -> PathBuf {
    if !elevated
        && let Some(dir) = test_override
    {
        return dir;
    }
    local_app_data
        .unwrap_or_else(std::env::temp_dir)
        .join(crate::plan::PRODUCT_FOLDER)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("pime-setup-log-it-{}-{name}", std::process::id()))
    }

    #[test]
    fn ut_g10_lines_are_appended_across_reopens_and_the_folder_is_created() {
        let d = dir("append");
        let _ = std::fs::remove_dir_all(&d);
        let mut log = SetupLog::open(&d).unwrap(); // the folder did not exist yet
        log.line("first");
        log.line("second");
        drop(log);
        let mut log = SetupLog::open(&d).unwrap();
        log.line("third");
        drop(log);
        let text = std::fs::read_to_string(d.join(SETUP_LOG_NAME)).unwrap();
        assert_eq!(text, "first\nsecond\nthird\n");
        let _ = std::fs::remove_dir_all(&d);
    }

    /// L1: an overgrown setup.log is rotated to setup.log.1 on the next open, so repeated reinstalls
    /// cannot grow the log without bound; a fresh log starts after rotation. A small log is untouched
    /// (the append semantics of G10, covered above).
    #[test]
    fn ut_l1_an_overgrown_log_is_rotated_on_open() {
        let d = dir("rotate");
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let big = vec![b'x'; (MAX_LOG_BYTES as usize) + 1];
        std::fs::write(d.join(SETUP_LOG_NAME), &big).unwrap();
        let mut log = SetupLog::open(&d).unwrap();
        log.line("fresh");
        drop(log);
        assert!(
            d.join("setup.log.1").is_file(),
            "the old log was rotated to setup.log.1"
        );
        let text = std::fs::read_to_string(d.join(SETUP_LOG_NAME)).unwrap();
        assert_eq!(text, "fresh\n", "a fresh log starts after rotation");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn ut_g10_the_log_directory_is_the_product_folder_under_localappdata() {
        let local = Some(PathBuf::from(r"C:\Users\me\AppData\Local"));
        assert_eq!(
            default_dir(false, local.clone(), None),
            PathBuf::from(r"C:\Users\me\AppData\Local\IME1.0")
        );
        // the test override is honored by a non-elevated process ...
        assert_eq!(
            default_dir(false, local.clone(), Some(PathBuf::from(r"D:\logs"))),
            PathBuf::from(r"D:\logs")
        );
        // ... and ignored by an elevated one, whatever an unelevated caller put into the environment
        assert_eq!(
            default_dir(true, local.clone(), Some(PathBuf::from(r"D:\logs"))),
            PathBuf::from(r"C:\Users\me\AppData\Local\IME1.0")
        );
        // without LOCALAPPDATA the temp folder is the last resort
        assert!(default_dir(false, None, None).ends_with("IME1.0"));
    }
}
