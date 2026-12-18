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

/// Appends one line per call; opened once per run, so every run gets its own block in the file.
pub struct SetupLog {
    file: std::fs::File,
}

impl SetupLog {
    /// Creates the folder if it is missing and opens (or creates) `<dir>/setup.log` for appending.
    pub fn open(dir: &Path) -> std::io::Result<SetupLog> {
        std::fs::create_dir_all(dir)?;
        let file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(dir.join(SETUP_LOG_NAME))?;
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
