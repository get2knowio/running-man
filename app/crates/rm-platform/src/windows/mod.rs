//! Windows: built and unit-tested, not supported. Files rely on the profile
//! directory's user-only default; there is no local channel yet. The
//! credential store, login item and named pipe are tasks T107–T110.
#![cfg(windows)]

use std::io::{self, Write};
use std::path::Path;

pub fn create_dir_all_with_mode(directory: &Path, _mode: u32) -> io::Result<()> {
    std::fs::create_dir_all(directory)
}

pub fn write_with_mode(path: &Path, bytes: &[u8], _mode: u32) -> io::Result<()> {
    std::fs::write(path, bytes)
}

pub fn append_with_mode(path: &Path, bytes: &[u8], _mode: u32) -> io::Result<()> {
    std::fs::OpenOptions::new().append(true).create(true).open(path)?.write_all(bytes)
}

pub fn mode(_path: &Path) -> Option<u32> {
    None
}

pub async fn stop_requested() -> io::Result<()> {
    tokio::signal::ctrl_c().await
}

pub type LocalStream = tokio::io::DuplexStream;

pub struct LocalListener;

fn unsupported() -> io::Error {
    io::Error::new(io::ErrorKind::Unsupported, "The local channel is not available on Windows in this release.")
}

impl LocalListener {
    pub fn bind(_path: &Path) -> io::Result<Self> {
        Err(unsupported())
    }

    pub async fn accept(&self) -> io::Result<(LocalStream, bool)> {
        Err(unsupported())
    }
}

pub async fn connect_local(_path: &Path) -> io::Result<LocalStream> {
    Err(unsupported())
}
