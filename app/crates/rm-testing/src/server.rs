//! The server's side of `/worker/v1`, scripted. Records every request as it was sent.

use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::rc::Rc;
use std::time::Duration;

use async_trait::async_trait;
use rm_engine::run::Flag;
use rm_engine::transport::{HttpResponse, HttpTransport};
use serde_json::{Value, json};

#[derive(Debug, Clone)]
pub struct Request {
    /// From `/worker/v1` on.
    pub path: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub text: String,
    pub body: Value,
}

pub enum Answer {
    Json(u16, Value),
    Status(u16),
    Raw(u16, Vec<u8>),
    /// The connection fails.
    Fail(String),
    /// Never answers.
    Hang,
    /// Answers once the gate opens.
    When(Flag, Box<Answer>),
}

type Handler = Box<dyn Fn(&Request) -> Option<Answer>>;

pub struct FakeServer {
    pub requests: RefCell<Vec<Request>>,
    polls: RefCell<VecDeque<Value>>,
    handlers: RefCell<Vec<(String, Handler)>>,
    /// How long an empty poll is held, in the test's time.
    pub poll_hold_ms: Cell<u64>,
    /// The image id a claim answers with.
    pub image_id: RefCell<String>,
    pub host_token: RefCell<String>,
    reconciliations: Cell<u32>,
}

impl FakeServer {
    pub fn new() -> Rc<Self> {
        Rc::new(Self {
            requests: RefCell::default(),
            polls: RefCell::default(),
            handlers: RefCell::default(),
            poll_hold_ms: Cell::new(30),
            image_id: RefCell::new(format!("sha256:{}", "a".repeat(64))),
            host_token: RefCell::new("rmh_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG".into()),
            reconciliations: Cell::new(0),
        })
    }

    /// The next poll is answered with this command.
    pub fn command(&self, command: Value) {
        self.polls.borrow_mut().push_back(command);
    }

    pub fn start(&self, id: &str, name: &str) {
        self.command(json!({ "command": "start", "runner": {
            "id": id, "name": name, "launchId": format!("lch_{id}"), "launchExpiresAt": "2030-01-01T00:00:00.000Z",
            "imageRef": "ghcr.io/actions/actions-runner:latest", "labels": ["self-hosted", "linux", "arm64"],
        }}));
    }

    /// Answers requests whose path ends with `suffix`, until it gives `None`. Later handlers are asked first.
    pub fn on(&self, suffix: &str, handler: impl Fn(&Request) -> Option<Answer> + 'static) {
        self.handlers.borrow_mut().insert(0, (suffix.to_string(), Box::new(handler)));
    }

    pub fn clear_handlers(&self) {
        self.handlers.borrow_mut().clear();
    }

    pub fn to(&self, suffix: &str) -> Vec<Request> {
        self.requests.borrow().iter().filter(|request| request.path.ends_with(suffix)).cloned().collect()
    }

    /// `(runner id, event type)` of every event received, in order.
    pub fn events(&self) -> Vec<(String, String)> {
        self.to("/events")
            .iter()
            .map(|request| {
                let id = request.path.split('/').nth(2).unwrap_or("").to_string();
                (id, request.body["type"].as_str().unwrap_or("").to_string())
            })
            .collect()
    }

    pub fn events_of(&self, runner_id: &str) -> Vec<String> {
        self.events().into_iter().filter(|(id, _)| id == runner_id).map(|(_, kind)| kind).collect()
    }

    /// Everything that was sent, as one text: for looking for what must never be in it.
    pub fn everything_sent(&self) -> String {
        self.requests.borrow().iter().map(|request| format!("{} {}", request.url, request.text)).collect::<Vec<_>>().join("\n")
    }

    fn default_answer(&self, request: &Request) -> DefaultAnswer {
        let path = request.path.as_str();
        if path == "/poll" {
            return match self.polls.borrow_mut().pop_front() {
                Some(command) => DefaultAnswer::Now(Answer::Json(200, command)),
                None => DefaultAnswer::Held,
            };
        }
        let answer = if path == "/pair" {
            Answer::Json(200, json!({ "hostId": "host_0123456789abcdef", "token": *self.host_token.borrow(), "deploymentLabel": "test" }))
        } else if path == "/reconcile" {
            self.reconciliations.set(self.reconciliations.get() + 1);
            // Keeps what is running: what a server that knows these runners would say.
            let decisions: Vec<Value> = request.body["containers"]
                .as_array()
                .map(|containers| {
                    containers
                        .iter()
                        .filter(|c| c["state"] == "running")
                        .map(|c| json!({ "runnerId": c["runnerId"], "action": "keep", "reason": "known" }))
                        .collect()
                })
                .unwrap_or_default();
            Answer::Json(
                200,
                json!({ "reconciliationId": format!("rec_{}", self.reconciliations.get()), "state": "awaiting_result", "decisions": decisions, "cancelled": [] }),
            )
        } else if path.ends_with("/claim") {
            let id = path.split('/').nth(2).unwrap_or("");
            Answer::Json(200, json!({ "jitConfig": format!("fake-jit-config-for-{id}"), "name": id, "imageId": *self.image_id.borrow() }))
        } else {
            Answer::Status(204)
        };
        DefaultAnswer::Now(answer)
    }
}

enum DefaultAnswer {
    Now(Answer),
    Held,
}

async fn give(answer: Answer) -> Result<HttpResponse, String> {
    let mut answer = answer;
    loop {
        match answer {
            Answer::Json(status, value) => return Ok(HttpResponse { status, body: value.to_string().into_bytes() }),
            Answer::Status(status) => return Ok(HttpResponse { status, body: Vec::new() }),
            Answer::Raw(status, body) => return Ok(HttpResponse { status, body }),
            Answer::Fail(message) => return Err(message),
            Answer::Hang => std::future::pending::<()>().await,
            Answer::When(gate, then) => {
                gate.wait().await;
                answer = *then;
            }
        }
    }
}

#[async_trait(?Send)]
impl HttpTransport for FakeServer {
    async fn post(&self, url: &str, headers: &[(&'static str, String)], body: String) -> Result<HttpResponse, String> {
        let path = url.split_once("/worker/v1").map(|(_, path)| path.to_string()).unwrap_or_else(|| url.to_string());
        let request = Request {
            path,
            url: url.to_string(),
            headers: headers.iter().map(|(name, value)| (name.to_string(), value.clone())).collect(),
            body: serde_json::from_str(&body).unwrap_or(Value::Null),
            text: body,
        };
        self.requests.borrow_mut().push(request.clone());
        let scripted = self
            .handlers
            .borrow()
            .iter()
            .filter(|(suffix, _)| request.path.ends_with(suffix.as_str()))
            .find_map(|(_, handler)| handler(&request));
        if let Some(answer) = scripted {
            return give(answer).await;
        }
        match self.default_answer(&request) {
            DefaultAnswer::Now(answer) => give(answer).await,
            DefaultAnswer::Held => {
                tokio::time::sleep(Duration::from_millis(self.poll_hold_ms.get())).await;
                // A command queued while the poll was held is given with it.
                let command = self.polls.borrow_mut().pop_front().unwrap_or_else(|| json!({ "command": "none" }));
                give(Answer::Json(200, command)).await
            }
        }
    }
}
