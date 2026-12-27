//! Interface 6: Private files, the atomic write and the one-worker lock. The same on
//! every system; what differs (file modes) is in `other/`.

use std::io;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, ErrorCode};

use crate::other;

/// Creates the directory (and its parents) for this user only. An existing one is left as it is.
pub fn private_dir(directory: &Path) -> io::Result<()> {
    other::create_dir_all_with_mode(directory, 0o700)
}

/// Written through a temporary file renamed into place, readable by its owner only:
/// `run` reads these files while other commands write them.
pub fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    write_atomic(path, bytes, 0o600)
}

pub fn write_atomic(path: &Path, bytes: &[u8], mode: u32) -> io::Result<()> {
    let mut partial = path.as_os_str().to_owned();
    partial.push(format!(".{}.tmp", std::process::id()));
    let partial = PathBuf::from(partial);
    other::write_with_mode(&partial, bytes, mode)?;
    std::fs::rename(&partial, path)
}

/// Appends, creating the file for its owner only.
pub fn append_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    other::append_with_mode(path, bytes, 0o600)
}

/// The mode bits of a file, where the system has them.
pub fn mode(path: &Path) -> Option<u32> {
    other::mode(path)
}

/// Held for as long as `run` lasts, because a second worker would remove the
/// first one's containers as leftovers. An exclusive SQLite transaction on
/// `run.lock`: the lock the 0.4.0 worker takes, so old and new exclude each
/// other, and one that ends with the process however it ends.
pub struct RunLock {
    _connection: Connection,
}

impl RunLock {
    /// `Ok(None)` when another process holds it.
    pub fn acquire(directory: &Path) -> Result<Option<RunLock>, String> {
        private_dir(directory).map_err(|error| format!("Could not create {}: {error}", directory.display()))?;
        let path = directory.join("run.lock");
        let connection = Connection::open(&path).map_err(|error| format!("Could not open {}: {error}", path.display()))?;
        // Refused at once, never waited for.
        connection.busy_timeout(std::time::Duration::ZERO).map_err(|error| error.to_string())?;
        match connection.execute_batch("BEGIN EXCLUSIVE") {
            Ok(()) => Ok(Some(RunLock { _connection: connection })),
            Err(rusqlite::Error::SqliteFailure(failure, _))
                if matches!(failure.code, ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) =>
            {
                Ok(None)
            }
            Err(error) => Err(format!("Could not lock {}: {error}", path.display())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temporary(name: &str) -> PathBuf {
        let directory = std::env::temp_dir().join(format!("rm-platform-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&directory);
        directory
    }

    // inventory: B-038
    #[test]
    fn a_second_taker_is_refused_until_the_first_lets_go() {
        let directory = temporary("lock");
        let first = RunLock::acquire(&directory).unwrap();
        assert!(first.is_some());
        assert!(RunLock::acquire(&directory).unwrap().is_none());
        assert!(RunLock::acquire(&directory).unwrap().is_none());
        drop(first);
        assert!(RunLock::acquire(&directory).unwrap().is_some());
        std::fs::remove_dir_all(&directory).unwrap();
    }

    // inventory: B-035
    #[test]
    fn files_are_written_whole_and_for_their_owner_only() {
        let directory = temporary("files").join("nested");
        private_dir(&directory).unwrap();
        let path = directory.join("worker.json");
        // An existing file with a loose mode is tightened by being replaced.
        other::write_with_mode(&path, b"old", 0o644).unwrap();
        write_private(&path, b"{\"a\":1}\n").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"{\"a\":1}\n");
        if let Some(bits) = mode(&path) {
            assert_eq!(bits & 0o777, 0o600);
            assert_eq!(mode(&directory).unwrap() & 0o777, 0o700);
        }
        // Nothing half-written is left beside it.
        let names: Vec<_> = std::fs::read_dir(&directory).unwrap().map(|entry| entry.unwrap().file_name()).collect();
        assert_eq!(names, ["worker.json"]);
        append_private(&directory.join("log"), b"one\n").unwrap();
        append_private(&directory.join("log"), b"two\n").unwrap();
        assert_eq!(std::fs::read(directory.join("log")).unwrap(), b"one\ntwo\n");
        std::fs::remove_dir_all(directory.parent().unwrap()).unwrap();
    }
}
