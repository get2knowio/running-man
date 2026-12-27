//! The single definition of "native ARM64" (`shared/verification.ts`). The
//! engine uses it to print reasons; the server uses it to decide. Architecture
//! comes from measured facts only: no label, tag, name or owner's value is read.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::text::js_slice;

pub const RUNNER_BINARY_PATH: &str = "/home/runner/bin/Runner.Listener";
/// ELF `e_machine` for AArch64 (bytes 18-19, little-endian).
pub const ELF_MACHINE_AARCH64: &str = "b7 00";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CheckId {
    Host,
    Worker,
    EngineLocation,
    EngineArchitecture,
    Image,
    RunnerBinary,
    Emulation,
}

impl CheckId {
    pub const ALL: [CheckId; 7] =
        [Self::Host, Self::Worker, Self::EngineLocation, Self::EngineArchitecture, Self::Image, Self::RunnerBinary, Self::Emulation];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Host => "host",
            Self::Worker => "worker",
            Self::EngineLocation => "engine_location",
            Self::EngineArchitecture => "engine_architecture",
            Self::Image => "image",
            Self::RunnerBinary => "runner_binary",
            Self::Emulation => "emulation",
        }
    }

    pub fn title(self) -> &'static str {
        match self {
            Self::Host => "Host is Apple Silicon",
            Self::Worker => "Worker runs natively",
            Self::EngineLocation => "Container engine is local",
            Self::EngineArchitecture => "Engine is native ARM64 Linux",
            Self::Image => "Image is linux/arm64",
            Self::RunnerBinary => "Runner program is ARM64",
            Self::Emulation => "No emulation",
        }
    }

    fn parse(text: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|check| check.as_str() == text)
    }

    /// Checks that pull or run an image: never measured once an earlier check has failed.
    fn dependent(self) -> bool {
        matches!(self, Self::Image | Self::RunnerBinary | Self::Emulation)
    }

    pub fn about_the_engine(self) -> bool {
        matches!(self, Self::EngineLocation | Self::EngineArchitecture)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RefusalCode {
    HostNotAppleSilicon,
    WorkerTranslated,
    EngineRemote,
    EngineNotArm64,
    ImageMissingArm64,
    ImageNotArm64,
    RunnerBinaryNotArm64,
    EmulationRequired,
    CheckIncomplete,
}

impl RefusalCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::HostNotAppleSilicon => "host_not_apple_silicon",
            Self::WorkerTranslated => "worker_translated",
            Self::EngineRemote => "engine_remote",
            Self::EngineNotArm64 => "engine_not_arm64",
            Self::ImageMissingArm64 => "image_missing_arm64",
            Self::ImageNotArm64 => "image_not_arm64",
            Self::RunnerBinaryNotArm64 => "runner_binary_not_arm64",
            Self::EmulationRequired => "emulation_required",
            Self::CheckIncomplete => "check_incomplete",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostFacts {
    pub hw_optional_arm64: Option<String>,
    pub uname_m: Option<String>,
    pub proc_translated: Option<String>,
    pub process_arch: Option<String>,
    pub chip: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineFacts {
    pub context_name: Option<String>,
    pub endpoint: Option<String>,
    pub docker_host_env: Option<String>,
    pub os_type: Option<String>,
    pub architecture: Option<String>,
    pub server_version: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageFacts {
    #[serde(rename = "ref")]
    pub reference: Option<String>,
    pub present: Option<bool>,
    pub id: Option<String>,
    pub repo_digests: Vec<String>,
    pub os: Option<String>,
    pub architecture: Option<String>,
    pub pull_error: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunnerBinaryFacts {
    pub path: Option<String>,
    pub container_uname_m: Option<String>,
    pub elf_machine: Option<String>,
}

/// A command that failed or printed something unreadable.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FactError {
    pub check: CheckId,
    pub message: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Facts {
    pub host: HostFacts,
    pub engine: EngineFacts,
    pub image: ImageFacts,
    pub runner_binary: RunnerBinaryFacts,
    pub errors: Vec<FactError>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Reason {
    pub code: RefusalCode,
    pub check: CheckId,
    pub observed: String,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CheckStatus {
    Pass,
    Fail,
    Skipped,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CheckResult {
    pub check: CheckId,
    pub status: CheckStatus,
    pub code: Option<RefusalCode>,
    pub observed: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Verdict {
    pub pass: bool,
    pub checks: Vec<CheckResult>,
    pub reasons: Vec<Reason>,
}

const MAX_FIELD: usize = 500;

fn text(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).filter(|text| !text.is_empty()).map(|text| js_slice(text, MAX_FIELD).to_string())
}

/// Coerces untrusted JSON into `Facts`; anything unexpected becomes absent.
pub fn parse_facts(input: &Value) -> Facts {
    let empty = serde_json::Map::new();
    let part = |value: Option<&Value>| value.and_then(Value::as_object).cloned().unwrap_or_default();
    let root = input.as_object().unwrap_or(&empty);
    let (host, engine, image, binary) =
        (part(root.get("host")), part(root.get("engine")), part(root.get("image")), part(root.get("runnerBinary")));
    let mut errors = Vec::new();
    match root.get("errors") {
        Some(Value::Array(entries)) => {
            for entry in entries.iter().take(20) {
                let check = entry.get("check").and_then(Value::as_str).and_then(CheckId::parse).unwrap_or(CheckId::Host);
                errors.push(FactError { check, message: text(entry.get("message")).unwrap_or_else(|| "unreported error".into()) });
            }
        }
        None => {}
        Some(_) => errors.push(FactError { check: CheckId::Host, message: "unreadable error list".into() }),
    }
    Facts {
        host: HostFacts {
            hw_optional_arm64: text(host.get("hwOptionalArm64")),
            uname_m: text(host.get("unameM")),
            proc_translated: text(host.get("procTranslated")),
            process_arch: text(host.get("processArch")),
            chip: text(host.get("chip")),
        },
        engine: EngineFacts {
            context_name: text(engine.get("contextName")),
            endpoint: text(engine.get("endpoint")),
            docker_host_env: text(engine.get("dockerHostEnv")),
            os_type: text(engine.get("osType")),
            architecture: text(engine.get("architecture")),
            server_version: text(engine.get("serverVersion")),
        },
        image: ImageFacts {
            reference: text(image.get("ref")),
            present: image.get("present").and_then(Value::as_bool),
            id: text(image.get("id")),
            repo_digests: image
                .get("repoDigests")
                .and_then(Value::as_array)
                .map(|digests| digests.iter().take(10).filter_map(|digest| text(Some(digest))).collect())
                .unwrap_or_default(),
            os: text(image.get("os")),
            architecture: text(image.get("architecture")),
            pull_error: text(image.get("pullError")),
        },
        runner_binary: RunnerBinaryFacts {
            path: text(binary.get("path")),
            container_uname_m: text(binary.get("containerUnameM")),
            elf_machine: text(binary.get("elfMachine")),
        },
        errors,
    }
}

struct Outcome {
    code: Option<RefusalCode>,
    observed: String,
    message: String,
}

fn pass(observed: String) -> Outcome {
    Outcome { code: None, observed, message: String::new() }
}
fn fail(code: RefusalCode, observed: String, message: String) -> Outcome {
    Outcome { code: Some(code), observed, message }
}
fn incomplete(check: CheckId, observed: String) -> Outcome {
    let message = format!("The \"{}\" check could not be completed (observed: {observed}).", check.title());
    fail(RefusalCode::CheckIncomplete, observed, message)
}

fn shown(value: &Option<String>) -> &str {
    value.as_deref().unwrap_or("unknown")
}
fn is(value: &Option<String>, expected: &str) -> bool {
    value.as_deref() == Some(expected)
}

fn is_translated(host: &HostFacts) -> bool {
    is(&host.proc_translated, "1") || (is(&host.hw_optional_arm64, "1") && host.process_arch.is_some() && !is(&host.process_arch, "arm64"))
}

fn check_host(facts: &Facts) -> Outcome {
    let host = &facts.host;
    let observed =
        format!("hw.optional.arm64={}, uname -m={}, chip={}", shown(&host.hw_optional_arm64), shown(&host.uname_m), shown(&host.chip));
    let refused = |observed: String| {
        let message = format!("This Mac is not running natively on Apple Silicon ({observed}).");
        fail(RefusalCode::HostNotAppleSilicon, observed, message)
    };
    if is(&host.hw_optional_arm64, "1") {
        // Under translation uname reports x86_64; the worker check names that.
        if is(&host.uname_m, "arm64") || (host.uname_m.is_some() && is_translated(host)) {
            return pass(observed);
        }
        return if host.uname_m.is_none() { incomplete(CheckId::Host, observed) } else { refused(observed) };
    }
    if host.hw_optional_arm64.is_some() || (host.uname_m.is_some() && !is(&host.uname_m, "arm64")) {
        return refused(observed);
    }
    incomplete(CheckId::Host, observed)
}

fn check_worker(facts: &Facts) -> Outcome {
    let host = &facts.host;
    let observed = format!("sysctl.proc_translated={}, process.arch={}", shown(&host.proc_translated), shown(&host.process_arch));
    if is(&host.proc_translated, "1") || (host.process_arch.is_some() && !is(&host.process_arch, "arm64")) {
        let message = format!(
            "The worker is not a native ARM64 process ({observed}). Install the darwin-arm64 build and do not run it under Rosetta."
        );
        return fail(RefusalCode::WorkerTranslated, observed, message);
    }
    if !is(&host.proc_translated, "0") || !is(&host.process_arch, "arm64") {
        return incomplete(CheckId::Worker, observed);
    }
    pass(observed)
}

fn check_engine_location(facts: &Facts) -> Outcome {
    let engine = &facts.engine;
    let remote = |value: &Option<String>| value.as_deref().is_some_and(|value| !value.starts_with("unix://"));
    let observed = format!(
        "context={}, endpoint={}, DOCKER_HOST={}",
        shown(&engine.context_name),
        shown(&engine.endpoint),
        engine.docker_host_env.as_deref().unwrap_or("unset")
    );
    if remote(&engine.docker_host_env) || remote(&engine.endpoint) {
        let message = format!("The container engine is not local to this Mac ({observed}).");
        return fail(RefusalCode::EngineRemote, observed, message);
    }
    if engine.endpoint.is_none() {
        return incomplete(CheckId::EngineLocation, observed);
    }
    pass(observed)
}

fn check_engine_architecture(facts: &Facts) -> Outcome {
    let engine = &facts.engine;
    let observed = format!("{}/{}", shown(&engine.os_type), shown(&engine.architecture));
    let (Some(os), Some(architecture)) = (&engine.os_type, &engine.architecture) else {
        return incomplete(CheckId::EngineArchitecture, observed);
    };
    if os != "linux" || !matches!(architecture.as_str(), "aarch64" | "arm64") {
        let message = format!("The container engine is not native ARM64 Linux (it reports {observed}).");
        return fail(RefusalCode::EngineNotArm64, observed, message);
    }
    pass(observed)
}

fn check_image(facts: &Facts) -> Outcome {
    let image = &facts.image;
    let reference = shown(&image.reference);
    if image.present == Some(false)
        && let Some(pull_error) = &image.pull_error
    {
        return fail(
            RefusalCode::ImageMissingArm64,
            format!("no linux/arm64 image for {reference}: {pull_error}"),
            format!("No linux/arm64 image is available for {reference} ({pull_error})."),
        );
    }
    if image.present != Some(true) {
        return incomplete(CheckId::Image, format!("{reference}: not inspected"));
    }
    let (Some(os), Some(architecture), Some(id)) = (&image.os, &image.architecture, &image.id) else {
        let observed = format!("{reference}: platform={}/{}, id={}", shown(&image.os), shown(&image.architecture), shown(&image.id));
        return incomplete(CheckId::Image, observed);
    };
    let platform = format!("{os}/{architecture}");
    if os != "linux" || architecture != "arm64" {
        let message = format!("Image {reference} is {platform}, not linux/arm64.");
        return fail(RefusalCode::ImageNotArm64, platform, message);
    }
    pass(format!("{platform} {id}"))
}

fn check_runner_binary(facts: &Facts) -> Outcome {
    let binary = &facts.runner_binary;
    let observed = format!("{}: e_machine={}", shown(&binary.path), shown(&binary.elf_machine));
    let Some(machine) = &binary.elf_machine else { return incomplete(CheckId::RunnerBinary, observed) };
    if machine != ELF_MACHINE_AARCH64 {
        let message =
            format!("The runner program in the image is not an ARM64 build (ELF e_machine {machine}, expected {ELF_MACHINE_AARCH64}).");
        return fail(RefusalCode::RunnerBinaryNotArm64, observed, message);
    }
    pass(observed)
}

fn check_emulation(facts: &Facts) -> Outcome {
    let observed = format!("container uname -m={}", shown(&facts.runner_binary.container_uname_m));
    let Some(machine) = &facts.runner_binary.container_uname_m else { return incomplete(CheckId::Emulation, observed) };
    if machine != "aarch64" {
        let message = format!("Running this image would rely on emulation ({observed}, expected aarch64).");
        return fail(RefusalCode::EmulationRequired, observed, message);
    }
    pass(observed)
}

fn run(check: CheckId, facts: &Facts) -> Outcome {
    match check {
        CheckId::Host => check_host(facts),
        CheckId::Worker => check_worker(facts),
        CheckId::EngineLocation => check_engine_location(facts),
        CheckId::EngineArchitecture => check_engine_architecture(facts),
        CheckId::Image => check_image(facts),
        CheckId::RunnerBinary => check_runner_binary(facts),
        CheckId::Emulation => check_emulation(facts),
    }
}

pub fn evaluate(facts: &Facts) -> Verdict {
    let mut checks = Vec::new();
    let mut reasons: Vec<Reason> = Vec::new();
    for check in CheckId::ALL {
        let mut outcome = run(check, facts);
        let unsettled = matches!(outcome.code, None | Some(RefusalCode::CheckIncomplete));
        // A command failure can never turn into a pass.
        if let Some(error) = facts.errors.iter().find(|entry| entry.check == check).filter(|_| unsettled) {
            outcome = incomplete(check, error.message.clone());
        } else if outcome.code == Some(RefusalCode::CheckIncomplete) && check.dependent() && !reasons.is_empty() {
            checks.push(CheckResult {
                check,
                status: CheckStatus::Skipped,
                code: None,
                observed: "not measured".into(),
                message: "Not measured because an earlier check failed.".into(),
            });
            continue;
        }
        match outcome.code {
            None => checks.push(CheckResult {
                check,
                status: CheckStatus::Pass,
                code: None,
                observed: outcome.observed,
                message: check.title().into(),
            }),
            Some(code) => {
                checks.push(CheckResult {
                    check,
                    status: CheckStatus::Fail,
                    code: Some(code),
                    observed: outcome.observed.clone(),
                    message: outcome.message.clone(),
                });
                reasons.push(Reason { code, check, observed: outcome.observed, message: outcome.message });
            }
        }
    }
    Verdict { pass: reasons.is_empty(), checks, reasons }
}

/// The verdict on part of the machine: the engine alone, or the host alone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PartVerdict {
    pub pass: bool,
    pub code: Option<RefusalCode>,
    pub observed: String,
    pub message: String,
}

fn part(facts: &Facts, wanted: [CheckId; 2], shown: CheckId, observed: impl Fn(&str) -> String, message: &str) -> PartVerdict {
    let results: Vec<CheckResult> = evaluate(facts).checks.into_iter().filter(|result| wanted.contains(&result.check)).collect();
    if let Some(failed) = results.iter().find(|result| result.status != CheckStatus::Pass) {
        return PartVerdict { pass: false, code: failed.code, observed: failed.observed.clone(), message: failed.message.clone() };
    }
    let seen = results.iter().find(|result| result.check == shown).map(|result| result.observed.as_str()).unwrap_or("");
    PartVerdict { pass: true, code: None, observed: observed(seen), message: message.into() }
}

/// The two engine checks alone, for what the machine reports between starts.
pub fn evaluate_engine(engine: &EngineFacts, errors: &[FactError]) -> PartVerdict {
    let facts = Facts { engine: engine.clone(), errors: errors.to_vec(), ..Facts::default() };
    part(
        &facts,
        [CheckId::EngineLocation, CheckId::EngineArchitecture],
        CheckId::EngineArchitecture,
        |seen| format!("local, {seen}"),
        "The container engine is available.",
    )
}

/// The host and worker checks alone, for what the machine reports when it reconciles.
pub fn evaluate_host(host: &HostFacts, errors: &[FactError]) -> PartVerdict {
    let facts = Facts { host: host.clone(), errors: errors.to_vec(), ..Facts::default() };
    part(&facts, [CheckId::Host, CheckId::Worker], CheckId::Host, str::to_string, "This Mac runs natively on Apple Silicon.")
}
