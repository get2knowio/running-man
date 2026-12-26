//! Measures this machine. Reports what it observed; the verdict belongs to
//! `rm_protocol::verification`, and to the server. Nothing here reads a label
//! or a name to learn an architecture.

use std::sync::LazyLock;

use regex::Regex;
use rm_platform::argv;
use rm_platform::exec::CommandResult;
use rm_protocol::text::js_slice;
use rm_protocol::verification::{CheckId, EngineFacts, FactError, Facts, HostFacts, ImageFacts, RunnerBinaryFacts, evaluate};
use rm_protocol::wire::HostDescription;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::docker::Docker;

pub struct MeasureOptions<'a> {
    pub image_ref: &'a str,
    /// `DOCKER_HOST` from the environment, when set.
    pub docker_host: Option<&'a str>,
    /// The architecture this process was built for and runs as.
    pub process_arch: &'a str,
}

const MAX_MESSAGE: usize = 300;

fn last_line(result: &CommandResult) -> String {
    let said = if result.stderr.trim().is_empty() { result.stdout.trim() } else { result.stderr.trim() };
    match said.split('\n').next_back().filter(|line| !line.is_empty()) {
        Some(line) => js_slice(line, MAX_MESSAGE).to_string(),
        None => format!("exit code {}", result.exit_code),
    }
}

/// The first object of what a command printed as JSON.
fn parse_json(text: &str) -> Option<Value> {
    let value: Value = serde_json::from_str(text).ok()?;
    let first = match value {
        Value::Array(mut items) if !items.is_empty() => items.swap_remove(0),
        Value::Array(_) => return None,
        other => other,
    };
    first.is_object().then_some(first)
}

fn text_or_none(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).filter(|text| !text.is_empty()).map(str::to_string)
}

/// A command's trimmed output, or `None` with the failure recorded.
async fn read(docker: &Docker, argv: Vec<String>, check: CheckId, errors: &mut Vec<FactError>) -> Option<String> {
    let result = docker.command(argv.clone()).await;
    if result.ok() && !result.stdout.trim().is_empty() {
        return Some(result.stdout.trim().to_string());
    }
    // Intel Macs do not have these sysctls at all; that absence is itself a measurement.
    if argv[0] == "sysctl" && result.stderr.to_lowercase().contains("unknown oid") {
        return None;
    }
    errors.push(FactError { check, message: format!("{}: {}", argv.join(" "), last_line(&result)) });
    None
}

pub async fn measure_host(docker: &Docker, process_arch: &str, errors: &mut Vec<FactError>) -> HostFacts {
    HostFacts {
        hw_optional_arm64: read(docker, argv!["sysctl", "-n", "hw.optional.arm64"], CheckId::Host, errors).await,
        uname_m: read(docker, argv!["uname", "-m"], CheckId::Host, errors).await,
        proc_translated: read(docker, argv!["sysctl", "-n", "sysctl.proc_translated"], CheckId::Worker, errors).await,
        process_arch: Some(process_arch.to_string()),
        chip: read(docker, argv!["sysctl", "-n", "machdep.cpu.brand_string"], CheckId::Host, errors).await,
    }
}

static UUID: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#""IOPlatformUUID"\s*=\s*"([^"]+)""#).expect("a valid pattern"));

/// What the dashboard shows about this machine. The hardware UUID is hashed here and goes no further.
pub async fn describe_host(docker: &Docker, worker_version: &str) -> Result<HostDescription, String> {
    async fn output(docker: &Docker, argv: Vec<String>) -> String {
        let result = docker.command(argv).await;
        if result.ok() { result.stdout.trim().to_string() } else { String::new() }
    }
    let unknown = |value: String| if value.is_empty() { "unknown".to_string() } else { js_slice(&value, 200).to_string() };

    let registry = output(docker, argv!["ioreg", "-rd1", "-c", "IOPlatformExpertDevice"]).await;
    let hardware_id_hash = match UUID.captures(&registry) {
        Some(found) => Sha256::digest(found[1].as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect::<String>(),
        None => return Err("Could not read this Mac's hardware UUID (ioreg).".into()),
    };
    let apple_silicon = output(docker, argv!["sysctl", "-n", "hw.optional.arm64"]).await == "1";
    Ok(HostDescription {
        display_name: unknown(output(docker, argv!["hostname"]).await),
        hardware_id_hash,
        model: unknown(output(docker, argv!["sysctl", "-n", "hw.model"]).await),
        chip: unknown(output(docker, argv!["sysctl", "-n", "machdep.cpu.brand_string"]).await),
        os_version: unknown(output(docker, argv!["sw_vers", "-productVersion"]).await),
        hw_arch: if apple_silicon { "arm64".into() } else { unknown(output(docker, argv!["uname", "-m"]).await) },
        worker_version: worker_version.to_string(),
    })
}

pub async fn measure_engine(docker: &Docker, docker_host: Option<&str>, errors: &mut Vec<FactError>) -> EngineFacts {
    let mut engine =
        EngineFacts { docker_host_env: docker_host.filter(|host| !host.is_empty()).map(str::to_string), ..EngineFacts::default() };

    let context = docker.context_inspect().await;
    if let Some(parsed) = context.ok().then(|| parse_json(&context.stdout)).flatten() {
        engine.context_name = text_or_none(parsed.get("Name"));
        engine.endpoint = text_or_none(parsed.pointer("/Endpoints/docker/Host"));
    }
    if engine.endpoint.is_none() {
        let observed =
            if context.ok() { format!("unrecognised output {}", js_slice(context.stdout.trim(), 200)) } else { last_line(&context) };
        errors.push(FactError { check: CheckId::EngineLocation, message: format!("docker context inspect: {observed}") });
    }

    let info = docker.info().await;
    let parsed = info.ok().then(|| parse_json(&info.stdout)).flatten();
    let field = |name: &str| parsed.as_ref().and_then(|info| text_or_none(info.get(name)));
    engine.os_type = field("OSType");
    engine.architecture = field("Architecture");
    engine.server_version = field("ServerVersion");
    if engine.os_type.is_none() || engine.architecture.is_none() {
        let reported = parsed.as_ref().and_then(|info| info.pointer("/ServerErrors/0")).filter(|error| !error.is_null());
        let observed = match reported {
            Some(Value::String(text)) => text.clone(),
            Some(other) => other.to_string(),
            None if info.ok() => "no platform reported".to_string(),
            None => last_line(&info),
        };
        errors
            .push(FactError { check: CheckId::EngineArchitecture, message: format!("docker info: {}", js_slice(&observed, MAX_MESSAGE)) });
    }
    engine
}

static NO_SUCH: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)no such (image|object)").expect("a valid pattern"));

async fn inspect_image(docker: &Docker, image: &mut ImageFacts, reference: &str, errors: &mut Vec<FactError>) {
    let result = docker.image_inspect(reference).await;
    if !result.ok() {
        if NO_SUCH.is_match(&result.stderr) {
            image.present = Some(false);
        } else {
            errors.push(FactError { check: CheckId::Image, message: format!("docker image inspect: {}", last_line(&result)) });
        }
        return;
    }
    let Some(parsed) = parse_json(&result.stdout) else {
        errors.push(FactError { check: CheckId::Image, message: "docker image inspect: unrecognised output".into() });
        return;
    };
    image.present = Some(true);
    image.id = text_or_none(parsed.get("Id"));
    image.repo_digests = parsed
        .get("RepoDigests")
        .and_then(Value::as_array)
        .map(|digests| digests.iter().take(5).filter_map(|digest| digest.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    image.os = text_or_none(parsed.get("Os"));
    image.architecture = text_or_none(parsed.get("Architecture"));
}

async fn measure_image(docker: &Docker, reference: &str, errors: &mut Vec<FactError>) -> ImageFacts {
    let mut image = ImageFacts { reference: Some(reference.to_string()), ..ImageFacts::default() };
    inspect_image(docker, &mut image, reference, errors).await;
    // Absent, or present only for another platform: try to obtain linux/arm64. Never any other platform.
    if image.present == Some(false) || (image.present == Some(true) && image.architecture.as_deref() != Some("arm64")) {
        let pulled = docker.pull(reference).await;
        if pulled.ok() {
            inspect_image(docker, &mut image, reference, errors).await;
        } else {
            image.pull_error = Some(last_line(&pulled));
        }
    }
    image
}

async fn measure_runner_binary(docker: &Docker, image_id: &str, errors: &mut Vec<FactError>) -> RunnerBinaryFacts {
    let result = docker.probe(image_id).await;
    if !result.ok() {
        errors.push(FactError { check: CheckId::RunnerBinary, message: format!("runner program probe: {}", last_line(&result)) });
    }
    let field = |name: &str| {
        let prefix = format!("{name}=");
        result.stdout.split('\n').find_map(|line| line.strip_prefix(prefix.as_str())).map(str::trim).filter(|value| !value.is_empty())
    };
    RunnerBinaryFacts {
        path: field("path").map(str::to_string),
        container_uname_m: field("uname").map(str::to_string),
        elf_machine: field("elf").map(|bytes| bytes.split_whitespace().collect::<Vec<_>>().join(" ")),
    }
}

/// The id behind an image reference now, without pulling or running anything; `None` when it cannot be read.
pub async fn measure_image_id(docker: &Docker, reference: &str) -> Option<String> {
    let inspected = docker.image_inspect(reference).await;
    if !inspected.ok() {
        return None;
    }
    let parsed: Value = serde_json::from_str(&inspected.stdout).ok()?;
    let first = if parsed.is_array() { parsed.get(0)? } else { &parsed };
    first.get("Id")?.as_str().map(str::to_string)
}

pub async fn collect_facts(docker: &Docker, options: &MeasureOptions<'_>) -> Facts {
    let mut errors = Vec::new();
    let host = measure_host(docker, options.process_arch, &mut errors).await;
    let engine = measure_engine(docker, options.docker_host, &mut errors).await;
    let mut facts = Facts {
        host,
        engine,
        image: ImageFacts { reference: Some(options.image_ref.to_string()), ..ImageFacts::default() },
        runner_binary: RunnerBinaryFacts::default(),
        errors,
    };

    // Pull and probe only on a verified local ARM64 engine.
    let platform_ok =
        evaluate(&facts).reasons.iter().all(|reason| matches!(reason.check, CheckId::Image | CheckId::RunnerBinary | CheckId::Emulation));
    if !platform_ok {
        return facts;
    }
    let mut errors = std::mem::take(&mut facts.errors);
    facts.image = measure_image(docker, options.image_ref, &mut errors).await;
    if let (Some(true), Some("linux"), Some("arm64"), Some(id)) =
        (facts.image.present, facts.image.os.as_deref(), facts.image.architecture.as_deref(), facts.image.id.clone())
    {
        facts.runner_binary = measure_runner_binary(docker, &id, &mut errors).await;
    }
    facts.errors = errors;
    facts
}
