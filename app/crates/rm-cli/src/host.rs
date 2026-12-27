//! What the running engine shows on its local channel, and asking a running
//! engine from another process.

use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::Duration;

use rm_engine::ipc::Host;
use rm_engine::limits::write_limit;
use rm_engine::run::Engine;
use rm_engine::{log, snapshot, state};
use rm_platform::Clocks;
use rm_protocol::snapshot::{EngineInfo, ServiceInfo, Snapshot};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::watch;

pub struct EngineHost {
    pub engine: Rc<Engine>,
    pub home: PathBuf,
    pub info: EngineInfo,
    pub service: ServiceInfo,
    pub clocks: Rc<dyn Clocks>,
    pub log_path: Option<PathBuf>,
}

impl Host for EngineHost {
    fn snapshot(&self) -> Snapshot {
        snapshot::of_engine(&self.engine.view(), self.info.clone(), &self.home, self.service.clone(), self.clocks.wall_ms() as i64)
    }

    fn set_limit(&self, max_runners: u8) -> Result<Option<String>, String> {
        write_limit(&self.home, max_runners)?;
        // The poll being held is cut short, so that the server learns at once.
        self.engine.nudge();
        let measured = state::load_last_isolation(&self.home).map(|last| last.isolation);
        Ok(rm_protocol::isolation::isolation_notice(measured.as_ref(), u32::from(max_runners)).map(|notice| notice.text.to_string()))
    }

    fn log_tail(&self, lines: usize) -> (Vec<String>, Option<String>) {
        match &self.log_path {
            Some(path) => (log::last_lines(path, lines), Some(path.to_string_lossy().into_owned())),
            None => (Vec::new(), None),
        }
    }

    fn stop(&self) -> usize {
        let runners = self.engine.view().runners.len();
        self.engine.stop();
        runners
    }

    fn changes(&self) -> watch::Receiver<u64> {
        self.engine.changes()
    }
}

/// The snapshot of the engine running for this user, if one answers.
pub async fn running_engine(home: &Path) -> Option<Value> {
    let path = state::socket_path(home);
    if !path.exists() {
        return None;
    }
    let asked = async {
        let stream = rm_platform::other::connect_local(&path).await.ok()?;
        let (reader, mut writer) = tokio::io::split(stream);
        let hello = json!({ "id": 1, "type": "hello", "protocol": rm_engine::ipc::PROTOCOL, "client": "cli", "clientVersion": rm_protocol::VERSION });
        writer.write_all(format!("{hello}\n{}\n", json!({ "id": 2, "type": "snapshot" })).as_bytes()).await.ok()?;
        let mut lines = BufReader::new(reader).lines();
        lines.next_line().await.ok()??;
        let answer: Value = serde_json::from_str(&lines.next_line().await.ok()??).ok()?;
        answer.get("snapshot").filter(|snapshot| snapshot.is_object()).cloned()
    };
    tokio::time::timeout(Duration::from_secs(2), asked).await.ok().flatten()
}
