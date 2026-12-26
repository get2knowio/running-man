//! The commands. Wording and order of output are those of the 0.4.0 worker.

use std::path::{Path, PathBuf};
use std::rc::Rc;

use base64::Engine as _;
use rm_engine::cleanup::{CleanupResult, cleanup};
use rm_engine::client::WorkerClient;
use rm_engine::credential::load_credential;
use rm_engine::docker::{Docker, parse_container_list};
use rm_engine::facts::{MeasureOptions, collect_facts, describe_host, measure_engine};
use rm_engine::isolation::{IsolationOptions, measure_isolation};
use rm_engine::journal::{FileJournal, Journal};
use rm_engine::limits::{limit_path, read_limit, write_limit};
use rm_engine::log::{LogSink, last_lines};
use rm_engine::run::{Deps, Engine, Observer, RunError};
use rm_engine::state::{self, EngineKey, LastContact, LastIsolation, LastReconciliation, Stopped, TokenStore, WorkerState};
use rm_engine::transport::{HttpTransport, ReqwestTransport};
use rm_engine::{ipc, snapshot};
use rm_platform::fs::RunLock;
use rm_platform::{Clocks, LoginSpec, ServiceState, Which};
use rm_protocol::constants::SERVICE_ENV;
use rm_protocol::isolation::{ISOLATION_NOT_MEASURED, Isolation, IsolationResult, NoticeLevel, isolation_notice};
use rm_protocol::labels::is_valid_image_ref;
use rm_protocol::pairing::{decode_pairing_token, is_loopback_url};
use rm_protocol::snapshot::{EngineInfo, ServiceInfo};
use rm_protocol::text::iso_time;
use rm_protocol::verification::{CheckStatus, EngineFacts, evaluate};
use rm_protocol::wire::ReconcileCause;
use serde_json::Value;

use crate::host::{EngineHost, running_engine};
use crate::{Io, USAGE, exit};

fn docker(io: &Io) -> Docker {
    Docker::new(io.runner.clone())
}

fn now(io: &Io) -> i64 {
    io.clocks.wall_ms() as i64
}

fn transport(io: &Io, ca: Option<&str>) -> Result<Rc<dyn HttpTransport>, String> {
    match &io.transport {
        Some(transport) => Ok(transport.clone()),
        None => Ok(Rc::new(ReqwestTransport::new(ca)?)),
    }
}

/// `--ca-cert`, made absolute: it is read again at every `run`, from wherever that is started.
fn absolute(path: &str) -> PathBuf {
    let path = Path::new(path);
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir().map(|here| here.join(path)).unwrap_or_else(|_| path.to_path_buf())
    }
}

fn read_ca(path: Option<&str>) -> Result<Option<String>, String> {
    match path {
        None => Ok(None),
        Some(path) => std::fs::read_to_string(path).map(Some).map_err(|error| format!("Could not read the CA certificate {path}: {error}")),
    }
}

pub async fn pair(io: &Io, token: Option<&str>, ca_cert: Option<&str>, allow_insecure_loopback: bool, to_file: bool) -> i32 {
    if let Some(reason) = io.platform.jobs_unsupported {
        (io.err)(reason);
        return exit::REFUSED;
    }
    match state::load_state(&io.home) {
        Ok(None) => {}
        Ok(Some(_)) => {
            (io.err)("This Mac is already paired. Run `running-man-worker unpair` first.");
            return exit::REFUSED;
        }
        Err(problem) => {
            (io.err)(&problem);
            return exit::ERROR;
        }
    }
    let token = match token {
        Some(token) => token.to_string(),
        None => io.read_line.as_ref().and_then(|read| read()).unwrap_or_default().trim().to_string(),
    };
    let ca_cert_path = ca_cert.map(|path| absolute(path).to_string_lossy().into_owned());
    let prepared = (|| {
        let payload = decode_pairing_token(&token).map_err(str::to_string)?;
        let ca = read_ca(ca_cert_path.as_deref())?;
        let client = WorkerClient::new(&payload.url, None, allow_insecure_loopback, transport(io, ca.as_deref())?)?;
        Ok::<_, String>((payload, client))
    })();
    let (payload, client) = match prepared {
        Ok(prepared) => prepared,
        Err(message) => {
            (io.err)(&message);
            return exit::REFUSED;
        }
    };

    if !to_file {
        // Looked at before the single-use code is spent.
        if let Err(error) = io.platform.credentials.probe().await {
            (io.err)(&format!("{error}\nNothing was paired. To keep the token in a private file instead, add `--token-store file`."));
            return exit::REFUSED;
        }
    }

    let failed = |message: String, refused: bool| {
        (io.err)(&format!("Pairing failed: {message}"));
        if refused { exit::REFUSED } else { exit::ERROR }
    };
    let host = match describe_host(&docker(io), rm_protocol::VERSION).await {
        Ok(host) => host,
        Err(message) => return failed(message, false),
    };
    let paired = match client.pair(&payload.code, &host).await {
        Ok(paired) => paired,
        Err(error) => return failed(error.to_string(), error.status().is_some_and(|status| status < 500)),
    };
    let mut state = WorkerState {
        url: payload.url.clone(),
        host_id: paired.host_id.clone(),
        token: None,
        ca_cert_path,
        token_store: Some(if to_file { TokenStore::File } else { TokenStore::Keychain }),
        extra: Default::default(),
    };
    if to_file {
        state.token = Some(paired.token.clone());
    } else if let Err(error) = io.platform.credentials.write(&paired.host_id, &paired.token).await {
        return failed(error.to_string(), false);
    }
    if let Err(error) = state::save_state(&io.home, &state) {
        return failed(error, false);
    }
    (io.out)(&format!("Paired \"{}\" ({}) with {}.", host.display_name, host.chip, payload.url));
    let kept =
        if to_file { state::state_path(&io.home).to_string_lossy().into_owned() } else { io.platform.credentials.describe().to_string() };
    (io.out)(&format!("The credential is kept in {kept}."));
    (io.out)("Next: `running-man-worker check`, then `running-man-worker run`.");
    exit::OK
}

const ISOLATION_TITLE: &str = "Runners kept apart on the network";

/// The engine in use now, for telling whether a stored measurement is about it.
async fn current_engine(io: &Io) -> EngineFacts {
    measure_engine(&docker(io), io.env.get("DOCKER_HOST").map(String::as_str), &mut Vec::new()).await
}

/// The latest measurement, when it was made with the engine in use now. One that cannot be
/// asked which it is says nothing against the measurement.
async fn isolation_for_this_engine(io: &Io) -> (Option<LastIsolation>, bool) {
    let Some(stored) = state::load_last_isolation(&io.home) else { return (None, false) };
    let current = current_engine(io).await;
    if current.endpoint.is_none() || stored.is_of(&EngineKey::of(&current)) {
        return (Some(stored), false);
    }
    (None, true)
}

/// What `limit` says about more than one runner, from the latest measurement on this machine.
async fn isolation_advice(io: &Io, wanted: u8) -> Option<String> {
    if wanted <= 1 {
        return None;
    }
    let (measured, other_engine) = isolation_for_this_engine(io).await;
    let notice = isolation_notice(measured.as_ref().map(|last| &last.isolation), u32::from(wanted))?;
    let how = match (notice.text == ISOLATION_NOT_MEASURED, other_engine) {
        (true, true) => " The last measurement was made with a different container engine. `running-man-worker check` measures it.",
        (true, false) => " `running-man-worker check` measures it.",
        _ => "",
    };
    Some(format!("{}: {}{how}", if notice.level == NoticeLevel::Warning { "Warning" } else { "Note" }, notice.text))
}

pub async fn check(io: &Io, image_ref: &str, as_json: bool) -> i32 {
    if !is_valid_image_ref(image_ref) {
        (io.err)("That is not a valid image reference.");
        return exit::REFUSED;
    }
    let docker = docker(io);
    let options = MeasureOptions { image_ref, docker_host: io.env.get("DOCKER_HOST").map(String::as_str), process_arch: &io.process_arch };
    let facts = collect_facts(&docker, &options).await;
    let verdict = evaluate(&facts);
    // Information, never a refusal: one runner at a time has nothing to be kept apart from.
    let mut isolation: Option<Isolation> = None;
    if let (true, Some(image_id)) = (verdict.pass, facts.image.id.as_deref()) {
        let measured = measure_isolation(&docker, &IsolationOptions { image_id, now: io.clocks.wall_ms(), tag: None }).await;
        let _ = state::save_last_isolation(
            &io.home,
            &LastIsolation { isolation: measured.clone(), at: now(io), engine: Some(EngineKey::of(&facts.engine)) },
        );
        isolation = Some(measured);
    }
    if as_json {
        let mut value = serde_json::to_value(&facts).unwrap_or(Value::Null);
        if let (Value::Object(object), Some(isolation)) = (&mut value, &isolation) {
            object.insert("isolation".into(), serde_json::to_value(isolation).unwrap_or(Value::Null));
        }
        (io.out)(&serde_json::to_string_pretty(&value).unwrap_or_default());
    } else {
        for result in &verdict.checks {
            let mark = match result.status {
                CheckStatus::Pass => "PASS",
                CheckStatus::Fail => "FAIL",
                CheckStatus::Skipped => "SKIP",
            };
            let code = result.code.map(|code| format!(" [{}]", code.as_str())).unwrap_or_default();
            (io.out)(&format!("{mark}  {}: {}{code}", result.check.title(), result.observed));
        }
        if let Some(isolation) = &isolation {
            // Never FAIL: the result decides nothing.
            let mark = match isolation.result {
                IsolationResult::Isolated => "INFO",
                IsolationResult::NotIsolated => "WARN",
                IsolationResult::Unknown => "NOTE",
            };
            (io.out)(&format!("{mark}  {ISOLATION_TITLE}: {} ({})", isolation.result.in_words(), isolation.observed));
        }
        match verdict.reasons.first() {
            None => (io.out)("Ready: this Mac can run a native linux/arm64 runner."),
            Some(reason) => (io.out)(&format!("Refused: {}", reason.message)),
        }
        if let Some(isolation) = isolation.filter(|isolation| isolation.result != IsolationResult::Isolated) {
            let level = if isolation.result == IsolationResult::NotIsolated { "Warning" } else { "Note" };
            (io.out)(&format!("{level}: {}", isolation.result.sentence()));
        }
    }
    if verdict.pass { exit::OK } else { exit::CHECK_FAILED }
}

/// Kept for `status`. Failing to write any of it must not end the run.
struct Keeper {
    home: PathBuf,
    clocks: Rc<dyn Clocks>,
}

impl Observer for Keeper {
    fn contact(&self, ok: bool, message: &str) {
        let _ = state::save_last_contact(&self.home, &LastContact { at: self.clocks.wall_ms() as i64, ok, message: message.to_string() });
    }
    fn reconciled(&self, cause: ReconcileCause) {
        let _ = state::save_last_reconciliation(
            &self.home,
            &LastReconciliation { at: self.clocks.wall_ms() as i64, cause: cause.as_str().to_string() },
        );
    }
    fn isolation(&self, isolation: &Isolation, engine: &EngineFacts) {
        let last = LastIsolation { isolation: isolation.clone(), at: self.clocks.wall_ms() as i64, engine: Some(EngineKey::of(engine)) };
        let _ = state::save_last_isolation(&self.home, &last);
    }
}

fn log_path(io: &Io) -> PathBuf {
    io.platform.login.log_path().unwrap_or_else(|| state::directory(&io.home).join("worker.log"))
}

fn session_id() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|error| format!("No random bytes for a session id: {error}"))?;
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes))
}

pub async fn run(io: &Io) -> i32 {
    let as_service = io.env.get(SERVICE_ENV).map(String::as_str) == Some("1");
    let sink = as_service.then(|| Rc::new(LogSink::new(log_path(io), io.clocks.clone())));
    let out: crate::Out = match &sink {
        Some(sink) => {
            let sink = sink.clone();
            Rc::new(move |line: &str| sink.line(line))
        }
        None => io.out.clone(),
    };
    let err: crate::Out = match &sink {
        Some(sink) => {
            let sink = sink.clone();
            Rc::new(move |line: &str| sink.line(line))
        }
        None => io.err.clone(),
    };
    // Something starting again would not change. The service stays stopped, and says why.
    let hopeless = |reason: &str, code: i32| {
        err(reason);
        if !as_service {
            return code;
        }
        let _ = state::save_stopped(&io.home, &Stopped { stopped_because: reason.to_string(), at: now(io) });
        exit::OK
    };

    if let Some(reason) = io.platform.jobs_unsupported {
        return hopeless(reason, exit::REFUSED);
    }
    match state::load_state(&io.home) {
        Ok(Some(_)) => {}
        Ok(None) => return hopeless("This Mac is not paired. Start pairing in the dashboard.", exit::REFUSED),
        Err(problem) => {
            err(&problem);
            return exit::ERROR;
        }
    }
    let _lock = match RunLock::acquire(&state::directory(&io.home)) {
        Ok(Some(lock)) => lock,
        Ok(None) => {
            err("`running-man-worker run` is already running on this Mac.");
            return exit::REFUSED;
        }
        Err(problem) => {
            err(&problem);
            return exit::ERROR;
        }
    };
    let prepared = async {
        let credential =
            load_credential(&io.home, &*io.platform.credentials).await?.ok_or("This Mac is not paired. Start pairing in the dashboard.")?;
        state::clear_stopped(&io.home);
        let ca = read_ca(credential.state.ca_cert_path.as_deref())?;
        // A loopback http:// URL can only have been stored with the pairing flag.
        let client = WorkerClient::new(
            &credential.state.url,
            Some(credential.token),
            is_loopback_url(&credential.state.url),
            transport(io, ca.as_deref())?,
        )?;
        Ok::<_, String>((client, credential.state.host_id, session_id()?))
    };
    let (client, host_id, session_id) = match prepared.await {
        Ok(prepared) => prepared,
        Err(problem) => {
            err(&problem);
            return exit::ERROR;
        }
    };

    let home = io.home.clone();
    let engine = Engine::new(Deps {
        client,
        host_id,
        journal: Rc::new(FileJournal::open(&io.home, out.clone())),
        session_id: session_id.clone(),
        runner: io.runner.clone(),
        docker_host: io.env.get("DOCKER_HOST").cloned(),
        process_arch: io.process_arch.clone(),
        log: out.clone(),
        stop: io.stop.clone(),
        delay_ms: io.delay_ms,
        observer: Rc::new(Keeper { home: io.home.clone(), clocks: io.clocks.clone() }),
        limit: Rc::new(move || read_limit(&home)),
        clocks: io.clocks.clone(),
        wake_every_ms: io.wake_every_ms,
        random: io.random.clone(),
    });

    // The local channel: created by whoever holds the lock, and never a reason not to run.
    let channel = match rm_platform::other::LocalListener::bind(&state::socket_path(&io.home)) {
        Ok(listener) => {
            let service = ServiceInfo {
                engine: if as_service { "running".to_string() } else { "not_installed".to_string() },
                interface: "not_installed".into(),
                log_path: as_service.then(|| log_path(io).to_string_lossy().into_owned()),
                stop_reason: None,
            };
            let info = EngineInfo {
                version: rm_protocol::VERSION.into(),
                session_id,
                pid: std::process::id(),
                started_at: now(io),
                under_service: as_service,
            };
            let host = Rc::new(EngineHost {
                engine: engine.clone(),
                home: io.home.clone(),
                info,
                service,
                clocks: io.clocks.clone(),
                log_path: as_service.then(|| log_path(io)),
            });
            Some(tokio::task::spawn_local(ipc::serve(listener, host, out.clone())))
        }
        Err(error) => {
            out(&format!("The local channel could not be opened ({error}); running without it."));
            None
        }
    };

    let ended = engine.run().await;
    if let Some(channel) = channel {
        // Ends the listener, which removes the socket.
        channel.abort();
        let _ = channel.await;
    }
    match ended {
        Ok(()) => {
            out("Stopped.");
            exit::OK
        }
        Err(RunError::CredentialRefused) => hopeless(&RunError::CredentialRefused.to_string(), exit::ERROR),
    }
}

pub async fn cleanup_command(io: &Io, yes: bool) -> i32 {
    let _lock = match RunLock::acquire(&state::directory(&io.home)) {
        Ok(Some(lock)) => lock,
        Ok(None) => {
            (io.err)("`running-man-worker run` is running. Stop it first (Ctrl-C, or `service stop`).");
            return exit::REFUSED;
        }
        Err(problem) => {
            (io.err)(&problem);
            return exit::ERROR;
        }
    };
    let confirm = async || match (&io.confirm, yes) {
        (_, true) => true,
        (Some(confirm), false) => confirm().await,
        (None, false) => false,
    };
    match cleanup(&docker(io), &*io.out, confirm).await {
        CleanupResult::Done => exit::OK,
        CleanupResult::Declined => exit::REFUSED,
        CleanupResult::Incomplete | CleanupResult::EngineUnavailable => exit::ERROR,
    }
}

pub async fn service(io: &Io, action: Option<&str>, lines: usize) -> i32 {
    let login = &io.platform.login;
    let done: Result<i32, String> = async {
        Ok(match action {
            Some("install") => {
                if load_credential(&io.home, &*io.platform.credentials).await?.is_none() {
                    (io.err)("Pair this Mac first: the service would have nothing to do.");
                    return Ok(exit::REFUSED);
                }
                let Some(engine_dir) = io.platform.locator.locate(io.env.get("PATH").map(String::as_str).unwrap_or("")) else {
                    (io.err)("`docker` is not on this terminal's PATH, so the service could not find it either. Nothing was installed.");
                    return Ok(exit::REFUSED);
                };
                if let Some(why) = login.unstable_location(&io.program) {
                    (io.err)(&format!("{why} Nothing was installed."));
                    return Ok(exit::REFUSED);
                }
                login
                    .install(&LoginSpec { which: Which::Engine, program: io.program.clone(), engine_dir })
                    .await
                    .map_err(|error| error.to_string())?;
                (io.out)("Installed. The worker starts now and at each login. It does not keep the Mac awake.");
                (io.out)(&format!("Log: {}", log_path(io).display()));
                exit::OK
            }
            Some("uninstall") => {
                login.uninstall(Which::Engine).await.map_err(|error| error.to_string())?;
                state::clear_stopped(&io.home);
                (io.out)("Uninstalled: the service and its logs are removed. The pairing is kept.");
                exit::OK
            }
            Some(action @ ("start" | "stop")) => {
                if !login.installed(Which::Engine) {
                    (io.err)("The service is not installed. Run `running-man-worker service install`.");
                    return Ok(exit::REFUSED);
                }
                if action == "stop" {
                    (io.out)("Stopping. It removes its runners first.");
                    if login.stop(Which::Engine).await.map_err(|error| error.to_string())? == rm_platform::Stopped::StillStopping {
                        return Err(rm_platform::macos::STILL_STOPPING.to_string());
                    }
                    (io.out)("Stopped.");
                } else {
                    state::clear_stopped(&io.home);
                    login.start(Which::Engine).await.map_err(|error| error.to_string())?;
                    (io.out)("Started.");
                }
                exit::OK
            }
            Some("status") => {
                service_status(io).await;
                exit::OK
            }
            Some("logs") => {
                for line in last_lines(&log_path(io), lines) {
                    (io.out)(&line);
                }
                exit::OK
            }
            _ => {
                (io.err)(USAGE);
                exit::REFUSED
            }
        })
    }
    .await;
    done.unwrap_or_else(|message| {
        (io.err)(&message);
        exit::ERROR
    })
}

async fn service_status(io: &Io) {
    let login = &io.platform.login;
    if !login.installed(Which::Engine) {
        return (io.out)("Service: not installed");
    }
    let state = login.state(Which::Engine).await.map(ServiceState::in_words).unwrap_or("unknown");
    (io.out)(&format!("Service: installed, {state}"));
    if let Some(stopped) = state::load_stopped(&io.home) {
        (io.out)(&format!("Stopped on {}: {}", iso_time(stopped.at), stopped.stopped_because));
    }
    (io.out)(&format!("Log: {}", log_path(io).display()));
}

pub async fn limit(io: &Io, value: Option<&str>) -> i32 {
    if let Some(value) = value {
        let wanted = match value.as_bytes() {
            [digit @ b'1'..=b'8'] => digit - b'0',
            _ => {
                (io.err)("The limit is a whole number from 1 to 8. Nothing was changed.");
                return exit::REFUSED;
            }
        };
        if let Err(problem) = write_limit(&io.home, wanted) {
            (io.err)(&problem);
            return exit::ERROR;
        }
        (io.out)(&format!("This Mac now allows at most {wanted} runner(s) at once."));
        // Said, not enforced: how many run together is the owner's decision.
        if let Some(advice) = isolation_advice(io, wanted).await {
            (io.err)(&advice);
        }
        return exit::OK;
    }
    let current = read_limit(&io.home);
    if let Some(warning) = &current.warning {
        (io.err)(warning);
    }
    (io.out)(&format!("This Mac allows at most {} runner(s) at once.", current.max_runners));
    (io.out)(&format!("Stored in: {}", limit_path(&io.home).display()));
    if let Some(advice) = isolation_advice(io, current.max_runners).await {
        (io.err)(&advice);
    }
    exit::OK
}

async fn local_state(io: &Io) {
    (io.out)(&format!("Local maximum: {}", read_limit(&io.home).max_runners));
    let (isolation, other_engine) = isolation_for_this_engine(io).await;
    match &isolation {
        Some(last) => {
            (io.out)(&format!(
                "Runner isolation: {} ({}; measured {})",
                last.isolation.result.in_words(),
                last.isolation.observed,
                iso_time(last.at)
            ));
            if last.isolation.result != IsolationResult::Isolated {
                (io.out)(&format!("  {}", last.isolation.result.sentence()));
            }
        }
        None if other_engine => (io.out)("Runner isolation: not measured for this container engine (`check` measures it)"),
        None => (io.out)("Runner isolation: not measured (`check` measures it)"),
    }
    let listed = docker(io).list(None).await;
    let count = if listed.ok() {
        parse_container_list(&listed.stdout).len().to_string()
    } else {
        "unknown (the engine did not answer)".to_string()
    };
    (io.out)(&format!("Runner containers: {count}"));
}

async fn service_info(io: &Io) -> ServiceInfo {
    let login = &io.platform.login;
    let engine = login.state(Which::Engine).await.map(ServiceState::as_str).unwrap_or("not_installed");
    ServiceInfo {
        engine: engine.to_string(),
        interface: "not_installed".into(),
        log_path: login.installed(Which::Engine).then(|| log_path(io).to_string_lossy().into_owned()),
        stop_reason: state::load_stopped(&io.home).map(|stopped| stopped.stopped_because),
    }
}

pub async fn status(io: &Io, as_json: bool) -> i32 {
    let paired = match state::load_state(&io.home) {
        Ok(paired) => paired,
        Err(problem) => {
            (io.err)(&problem);
            return exit::ERROR;
        }
    };
    // Reading it moves a token an earlier version left in the file.
    let problem = match &paired {
        Some(_) => load_credential(&io.home, &*io.platform.credentials).await.err(),
        None => None,
    };
    let running = running_engine(&io.home).await;
    if as_json {
        let snapshot = match running {
            Some(snapshot) => snapshot,
            None => serde_json::to_value(snapshot::not_running(&io.home, service_info(io).await, problem, now(io))).unwrap_or(Value::Null),
        };
        (io.out)(&snapshot.to_string());
        return exit::OK;
    }
    let state_line = running
        .as_ref()
        .and_then(|snapshot| snapshot.pointer("/indicator/text").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_else(|| "The worker is not running".to_string());
    if paired.is_none() {
        (io.out)("Not paired.");
        local_state(io).await;
        service_status(io).await;
        (io.out)("Paused: no");
        (io.out)(&format!("State: {state_line}"));
        return exit::OK;
    }
    let Ok(Some(state)) = state::load_state(&io.home) else { return exit::ERROR };
    (io.out)(&format!("Paired as {}", state.host_id));
    (io.out)(&format!("Server: {}", state.url));
    (io.out)(&format!("State file: {}", state::state_path(&io.home).display()));
    (io.out)(&format!(
        "Credential store: {}",
        if state.token_store == Some(TokenStore::Keychain) { "login Keychain" } else { "private file" }
    ));
    if let Some(problem) = problem {
        (io.out)(&format!("Credential problem: {problem}"));
    }
    match state::load_last_contact(&io.home) {
        Some(contact) => {
            (io.out)(&format!("Last contact: {} ({}: {})", iso_time(contact.at), if contact.ok { "ok" } else { "failed" }, contact.message))
        }
        None => (io.out)("Last contact: never (`run` has not connected yet)"),
    }
    match state::load_last_reconciliation(&io.home) {
        Some(last) => (io.out)(&format!("Last reconciliation: {} ({})", iso_time(last.at), last.cause)),
        None => (io.out)("Last reconciliation: never"),
    }
    (io.out)(&format!("Outcomes waiting to be sent: {}", FileJournal::open(&io.home, Rc::new(|_| {})).entries().len()));
    local_state(io).await;
    service_status(io).await;
    (io.out)("Paused: no");
    (io.out)(&format!("State: {state_line}"));
    exit::OK
}

pub async fn unpair(io: &Io) -> i32 {
    // A state file that cannot be read is removed all the same: this is the way out of it.
    if let Ok(Some(state)) = state::load_state(&io.home)
        && state.token_store != Some(TokenStore::File)
    {
        let _ = io.platform.credentials.delete(&state.host_id).await;
    }
    state::delete_state(&io.home);
    (io.out)("Local pairing removed. Also remove the Mac in the dashboard to revoke it on the server.");
    if io.platform.login.installed(Which::Engine) {
        (io.out)("The login service is still installed: `running-man-worker service uninstall` removes it.");
    }
    exit::OK
}
