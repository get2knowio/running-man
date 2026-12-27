//! `cleanup`: the machine's owner removing everything that carries Running
//! Man's mark, with no server and no pairing. Only what the label finds, only
//! by id. That includes what an isolation probe that was cut short left behind.

use crate::docker::{Docker, parse_container_list, parse_network_list, parse_probe_list};
use rm_protocol::wire::{ContainerItem, ContainerState, NetworkItem};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CleanupResult {
    Done,
    Declined,
    Incomplete,
    EngineUnavailable,
}

struct Marked {
    containers: Vec<ContainerItem>,
    networks: Vec<NetworkItem>,
    probe_containers: Vec<String>,
    probe_networks: Vec<String>,
}

impl Marked {
    fn containers(&self) -> usize {
        self.containers.len() + self.probe_containers.len()
    }
    fn networks(&self) -> usize {
        self.networks.len() + self.probe_networks.len()
    }
}

async fn marked(docker: &Docker) -> Option<Marked> {
    let (containers, networks) = (docker.list(None).await, docker.networks(None).await);
    let (probe_containers, probe_networks) = (docker.probe_containers().await, docker.probe_networks().await);
    if ![&containers, &networks, &probe_containers, &probe_networks].iter().all(|listed| listed.ok()) {
        return None;
    }
    let ids = |text: &str| parse_probe_list(text).into_iter().map(|entry| entry.id).collect();
    Some(Marked {
        containers: parse_container_list(&containers.stdout),
        networks: parse_network_list(&networks.stdout),
        probe_containers: ids(&probe_containers.stdout),
        probe_networks: ids(&probe_networks.stdout),
    })
}

/// `confirm` is asked before anything is removed; `--yes` answers it.
pub async fn cleanup(docker: &Docker, out: &dyn Fn(&str), confirm: impl AsyncFnOnce() -> bool) -> CleanupResult {
    let Some(found) = marked(docker).await else {
        out("The container engine did not answer, so nothing could be listed or removed.");
        return CleanupResult::EngineUnavailable;
    };
    if found.containers() + found.networks() == 0 {
        out("Nothing on this Mac carries Running Man's mark.");
        return CleanupResult::Done;
    }
    for container in &found.containers {
        let state = if container.state == ContainerState::Running { "running" } else { "exited" };
        out(&format!("container {}  {state}  runner {}", container.container_id, container.runner_id));
    }
    for network in &found.networks {
        out(&format!("network   {}  runner {}", network.network_id, network.runner_id));
    }
    for id in &found.probe_containers {
        out(&format!("container {id}  isolation probe"));
    }
    for id in &found.probe_networks {
        out(&format!("network   {id}  isolation probe"));
    }
    if !confirm().await {
        out("Nothing was removed.");
        return CleanupResult::Declined;
    }
    for container in &found.containers {
        docker.remove(&container.container_id).await;
    }
    for network in &found.networks {
        docker.network_remove(&network.network_id).await;
    }
    // Containers first: a network in use cannot be removed.
    for id in &found.probe_containers {
        docker.remove(id).await;
    }
    for id in &found.probe_networks {
        docker.network_remove(id).await;
    }

    match marked(docker).await {
        None => {
            out("Could not confirm the removal.");
            CleanupResult::Incomplete
        }
        Some(left) if left.containers() + left.networks() > 0 => {
            out(&format!("Still present: {} container(s), {} network(s).", left.containers(), left.networks()));
            CleanupResult::Incomplete
        }
        Some(_) => {
            out(&format!("Removed {} container(s) and {} network(s).", found.containers(), found.networks()));
            CleanupResult::Done
        }
    }
}
