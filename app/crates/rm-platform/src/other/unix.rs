//! macOS and Linux: file modes, signals, and the local socket.

use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use tokio::net::{UnixListener, UnixStream};
use tokio::signal::unix::{SignalKind, signal};

pub fn create_dir_all_with_mode(directory: &Path, mode: u32) -> io::Result<()> {
    std::fs::DirBuilder::new().recursive(true).mode(mode).create(directory)
}

pub fn write_with_mode(path: &Path, bytes: &[u8], mode: u32) -> io::Result<()> {
    let mut file = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(mode).open(path)?;
    file.write_all(bytes)?;
    // The mode given at opening only applies when the file is created.
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
}

pub fn append_with_mode(path: &Path, bytes: &[u8], mode: u32) -> io::Result<()> {
    std::fs::OpenOptions::new().append(true).create(true).mode(mode).open(path)?.write_all(bytes)
}

pub fn mode(path: &Path) -> Option<u32> {
    std::fs::metadata(path).ok().map(|metadata| metadata.permissions().mode())
}

/// Resolves when the person, or the system, asks the program to stop:
/// `SIGINT`, `SIGTERM` or `SIGHUP`.
pub async fn stop_requested() -> io::Result<()> {
    let (mut interrupt, mut terminate, mut hangup) =
        (signal(SignalKind::interrupt())?, signal(SignalKind::terminate())?, signal(SignalKind::hangup())?);
    tokio::select! {
        _ = interrupt.recv() => {}
        _ = terminate.recv() => {}
        _ = hangup.recv() => {}
    }
    Ok(())
}

pub type LocalStream = UnixStream;

/// The engine's local channel: a socket only this user can open.
pub struct LocalListener {
    listener: UnixListener,
    path: PathBuf,
    owner: u32,
}

impl LocalListener {
    /// Replaces a socket a previous engine left; only the holder of the run lock may call this.
    pub fn bind(path: &Path) -> io::Result<Self> {
        match std::fs::remove_file(path) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
        let listener = UnixListener::bind(path)?;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
        // The socket was made by this process, so its owner is this user.
        let owner = std::fs::metadata(path)?.uid();
        Ok(Self { listener, path: path.to_path_buf(), owner })
    }

    /// The next connection, and whether its other end is this same user.
    pub async fn accept(&self) -> io::Result<(LocalStream, bool)> {
        let (stream, _) = self.listener.accept().await?;
        let same_user = stream.peer_cred().map(|peer| peer.uid() == self.owner).unwrap_or(false);
        Ok((stream, same_user))
    }
}

impl Drop for LocalListener {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

pub async fn connect_local(path: &Path) -> io::Result<LocalStream> {
    UnixStream::connect(path).await
}
