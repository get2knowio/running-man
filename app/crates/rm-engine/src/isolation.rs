//! Measures whether two runners on this machine could reach each other: an idle
//! container on one network, and attempts to connect to it from its own network
//! (the control) and from another. Run with the checks, never for each launch.
//! Whatever it makes carries the probe mark and is removed again, also on failure.

use rm_protocol::constants::PROBE_STALE_MS;
use rm_protocol::isolation::{Isolation, IsolationResult, judge_isolation};
use rm_protocol::text::js_slice;

use crate::CommandResult;
use crate::docker::{Docker, parse_probe_list};

fn said(result: &CommandResult) -> String {
    let text = [result.stderr.trim(), result.stdout.trim()].into_iter().find(|text| !text.is_empty()).map(str::to_string);
    let text = text.unwrap_or_else(|| format!("exit code {}", result.exit_code));
    js_slice(text.split('\n').next_back().unwrap_or(""), 200).to_string()
}

fn unknown(observed: String) -> Isolation {
    Isolation { result: IsolationResult::Unknown, observed }
}

/// `^(\d{1,3})(\.\d{1,3}){3}$`: it reaches a command line, so only the shape of an address is accepted.
fn is_ipv4(text: &str) -> bool {
    let parts: Vec<&str> = text.split('.').collect();
    parts.len() == 4 && parts.iter().all(|part| (1..=3).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_digit()))
}

/// Removes what an earlier probe left when it was cut short. One under way elsewhere is recent, and is left alone.
pub async fn sweep_probes(docker: &Docker, now: u64) {
    let stale = |stamp: Option<u64>| stamp.is_none_or(|stamp| now.saturating_sub(stamp) >= PROBE_STALE_MS);
    let containers = docker.probe_containers().await;
    if containers.ok() {
        for entry in parse_probe_list(&containers.stdout).into_iter().filter(|entry| stale(entry.stamp)) {
            docker.remove(&entry.id).await;
        }
    }
    let networks = docker.probe_networks().await;
    if networks.ok() {
        for entry in parse_probe_list(&networks.stdout).into_iter().filter(|entry| stale(entry.stamp)) {
            docker.network_remove(&entry.id).await;
        }
    }
}

pub struct IsolationOptions<'a> {
    /// The image that has just been verified; the probe runs nothing else.
    pub image_id: &'a str,
    pub now: u64,
    /// Makes the names of this probe's networks its own.
    pub tag: Option<&'a str>,
}

fn random_tag() -> String {
    let mut bytes = [0u8; 4];
    // Without random bytes the time still tells two probes apart.
    if getrandom::fill(&mut bytes).is_err() {
        bytes = (std::process::id()).to_be_bytes();
    }
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

async fn probe(
    docker: &Docker,
    names: &[String; 2],
    stamp: u64,
    image_id: &str,
    network_ids: &mut Vec<String>,
    peer: &mut Option<String>,
) -> Isolation {
    for name in names {
        let created = docker.probe_network_create(name, stamp).await;
        let id = created.stdout.trim();
        if !created.ok() || id.is_empty() {
            return unknown(format!("docker network create: {}", said(&created)));
        }
        network_ids.push(id.to_string());
    }

    let started = docker.probe_peer(&names[0], stamp, image_id).await;
    *peer = started.stdout.trim().split('\n').next_back().filter(|id| !id.is_empty()).map(str::to_string);
    let Some(peer) = peer.as_deref().filter(|_| started.ok()) else {
        return unknown(format!("docker run (peer): {}", said(&started)));
    };

    let inspected = docker.container_address(peer).await;
    let address = inspected.stdout.trim();
    if !inspected.ok() || !is_ipv4(address) {
        let seen = if inspected.ok() { format!("unexpected \"{}\"", js_slice(address, 60)) } else { said(&inspected) };
        return unknown(format!("docker inspect (peer address): {seen}"));
    }

    let control = docker.probe_connect(&names[0], stamp, image_id, address).await;
    let across = docker.probe_connect(&names[1], stamp, image_id, address).await;
    let text = |result: &CommandResult| format!("{}\n{}", result.stdout, result.stderr);
    if docker.stopping() {
        // Cut short by the engine stopping: what was seen says nothing.
        return unknown("the measurement was cut short".into());
    }
    judge_isolation(&text(&control), &text(&across))
}

pub async fn measure_isolation(docker: &Docker, options: &IsolationOptions<'_>) -> Isolation {
    let tag = options.tag.map(str::to_string).unwrap_or_else(random_tag);
    let names = [format!("rm-probe-{tag}-a"), format!("rm-probe-{tag}-b")];
    let (mut network_ids, mut peer) = (Vec::new(), None);

    sweep_probes(docker, options.now).await;
    let result = probe(docker, &names, options.now, options.image_id, &mut network_ids, &mut peer).await;
    // Whatever was made is removed, whatever happened and even when the engine is stopping.
    // By id, and the container first: a network in use cannot be removed.
    let removing = docker.seen_through();
    if let Some(peer) = peer {
        removing.remove(&peer).await;
    }
    for id in network_ids {
        removing.network_remove(&id).await;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    // inventory: B-073
    #[test]
    fn only_the_shape_of_an_address_passes() {
        for good in ["172.30.0.2", "1.2.3.4", "999.999.999.999"] {
            assert!(is_ipv4(good), "{good}");
        }
        for bad in
            ["", "1.2.3", "1.2.3.4.5", "1.2.3.x", "1.2.3.4; rm -rf /", "--privileged", "1234.1.1.1", "1..2.3", " 1.2.3.4", "1.2.3.4\n5"]
        {
            assert!(!is_ipv4(bad), "{bad}");
        }
    }
}
