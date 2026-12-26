//! The early check the server asks for, and watching the image behind a name.
//! Runs beside the loop: a first pull takes minutes.

use std::rc::Rc;

use rm_protocol::constants::IMAGE_EVERY_MS;
use rm_protocol::labels::is_valid_image_ref;
use rm_protocol::verification::evaluate;
use rm_protocol::wire::{CheckTrigger, ChecksRequest};
use tokio::task::spawn_local;

use crate::facts::{MeasureOptions, collect_facts, measure_image_id};
use crate::isolation::{IsolationOptions, measure_isolation};
use crate::run::{Engine, LastImage};

impl Engine {
    pub(crate) fn check(self: &Rc<Self>, image_ref: &str, trigger: CheckTrigger) {
        if !is_valid_image_ref(image_ref) {
            return;
        }
        if self.checking.get() {
            if !self.measuring.get() && trigger == CheckTrigger::Requested {
                *self.asked_again.borrow_mut() = Some(image_ref.to_string());
            }
            return;
        }
        self.checking.set(true);
        self.measuring.set(true);
        let (this, image_ref) = (self.clone(), image_ref.to_string());
        spawn_local(async move {
            if let Err(error) = this.check_once(&image_ref, trigger).await {
                this.log(&format!("Could not send the image check: {error}"));
            }
            this.checking.set(false);
            this.measuring.set(false);
            let again = this.asked_again.borrow_mut().take();
            if let Some(again) = again
                && !this.stopping()
            {
                this.check(&again, CheckTrigger::Requested);
            }
        });
    }

    async fn check_once(&self, image_ref: &str, trigger: CheckTrigger) -> Result<(), crate::client::ApiError> {
        let options = MeasureOptions { image_ref, docker_host: self.deps.docker_host.as_deref(), process_arch: &self.deps.process_arch };
        // Measured on both sides of a sleep or a reconciliation, it would pass for one made since.
        let (verification, isolation) = loop {
            let begun = self.era.get();
            let verification = collect_facts(&self.measure, &options).await;
            // With the checks and from the image they verified; never for each launch.
            let isolation = match verification.image.id.as_deref() {
                Some(image_id) if evaluate(&verification).pass && !self.stopping() => {
                    Some(measure_isolation(&self.measure, &IsolationOptions { image_id, now: self.now(), tag: None }).await)
                }
                _ => None,
            };
            self.notice_sleep();
            if begun == self.era.get() || self.stopping() {
                break (verification, isolation);
            }
        };
        if self.stopping() {
            // Cut short by the stop: what was measured says nothing, and is not sent.
            return Ok(());
        }
        self.measuring.set(false);
        *self.last_image.borrow_mut() =
            Some(LastImage { reference: image_ref.to_string(), id: verification.image.id.clone(), at: self.now() });
        if let Some(isolation) = &isolation {
            if self.isolation_said.get() != Some(isolation.result) {
                self.log(&format!("{} ({})", isolation.result.sentence(), isolation.observed));
            }
            self.isolation_said.set(Some(isolation.result));
            self.deps.observer.isolation(isolation, &verification.engine);
            let now = self.now() as i64;
            self.update_view(|view| view.isolation = Some((isolation.clone(), now)));
        }
        self.deps.client.checks(&ChecksRequest { image_ref: image_ref.to_string(), verification, trigger, isolation }).await
    }

    /// Another image behind the same name is looked at before anything is started from it.
    pub(crate) async fn watch_image(self: &Rc<Self>) {
        let reference = {
            let mut last = self.last_image.borrow_mut();
            let Some(last) = last.as_mut() else { return };
            if self.checking.get() || self.now().saturating_sub(last.at) < IMAGE_EVERY_MS {
                return;
            }
            last.at = self.now();
            last.reference.clone()
        };
        let id = measure_image_id(&self.measure, &reference).await;
        let known = self.last_image.borrow().as_ref().and_then(|last| last.id.clone());
        if id.is_some() && id != known {
            self.check(&reference, CheckTrigger::ImageChanged);
        }
    }
}
