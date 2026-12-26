//! What may be said about a secret, and a record of the commands a measurement ran.

use std::cell::RefCell;
use std::rc::Rc;

use async_trait::async_trait;
use rm_platform::{Clocks, CommandResult, CommandRunner, RunOptions};
use rm_protocol::secret::HostToken;
use sha2::{Digest, Sha256};

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

/// All that is ever said about the credential: enough to see that two reads
/// returned the same value, and nothing that helps anyone guess it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fingerprint {
    pub length: usize,
    /// The first eight hexadecimal digits of the SHA-256.
    pub sha256_start: String,
}

impl Fingerprint {
    /// The one place the evaluation looks at the value.
    pub fn of(token: &HostToken) -> Self {
        let value = token.expose();
        Self { length: value.len(), sha256_start: sha256_hex(value.as_bytes())[..8].to_string() }
    }
}

impl std::fmt::Display for Fingerprint {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "length {}, SHA-256 begins {}", self.length, self.sha256_start)
    }
}

/// One command a measurement ran. Its standard output is deliberately not kept:
/// that is where `security` prints the credential.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Observation {
    pub argv: Vec<String>,
    pub exit_code: i32,
    pub took_ms: u64,
    pub stderr: String,
}

/// Passes commands on, and notes how each one ended and how long it took.
#[derive(Clone)]
pub struct Observing {
    inner: Rc<dyn CommandRunner>,
    clocks: Rc<dyn Clocks>,
    seen: Rc<RefCell<Vec<Observation>>>,
}

impl Observing {
    pub fn new(inner: Rc<dyn CommandRunner>, clocks: Rc<dyn Clocks>) -> Self {
        Self { inner, clocks, seen: Rc::default() }
    }

    pub fn seen(&self) -> Vec<Observation> {
        self.seen.borrow().clone()
    }
}

#[async_trait(?Send)]
impl CommandRunner for Observing {
    async fn run(&self, argv: &[String], options: RunOptions) -> CommandResult {
        let started = self.clocks.awake_ms();
        let result = self.inner.run(argv, options).await;
        let took_ms = self.clocks.awake_ms().saturating_sub(started);
        self.seen.borrow_mut().push(Observation {
            argv: argv.to_vec(),
            exit_code: result.exit_code,
            took_ms,
            stderr: result.stderr.trim().to_string(),
        });
        result
    }
}

/// `2026-12-26T09:15:02Z` from milliseconds since 1970: every line of a record carries the wall clock.
pub fn utc(wall_ms: u64) -> String {
    let seconds = wall_ms / 1000;
    let (days, of_day) = (seconds / 86_400, seconds % 86_400);
    // Days since 1970-01-01 to a calendar date (Howard Hinnant's civil-from-days).
    let shifted = days as i64 + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 { month_index + 3 } else { month_index - 9 };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", of_day / 3600, of_day % 3600 / 60, of_day % 60)
}

/// `12.3 s` from milliseconds.
pub fn seconds(ms: u64) -> String {
    format!("{}.{} s", ms / 1000, ms % 1000 / 100)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fingerprint_says_the_length_and_eight_digits_and_never_the_value() {
        let token = HostToken::new("rmh_0123456789abcdefghijklmnopqrstuvwxyz");
        let print = Fingerprint::of(&token);
        assert_eq!(print.length, 40);
        assert_eq!(print.sha256_start.len(), 8);
        assert!(print.sha256_start.bytes().all(|byte| byte.is_ascii_hexdigit()));
        let said = format!("{print} {print:?}");
        assert!(!said.contains("rmh_0123456789"));
        // The same value gives the same fingerprint; another value another.
        assert_eq!(print, Fingerprint::of(&HostToken::new("rmh_0123456789abcdefghijklmnopqrstuvwxyz")));
        assert_ne!(print, Fingerprint::of(&HostToken::new("rmh_0123456789abcdefghijklmnopqrstuvwxyZ")));
    }

    #[test]
    fn sha256_is_the_real_one() {
        assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn the_wall_clock_is_written_as_a_date() {
        assert_eq!(utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(utc(951_782_400_000), "2000-02-29T00:00:00Z");
        assert_eq!(utc(1_798_276_502_999), "2026-12-26T09:15:02Z");
        assert_eq!(seconds(12_345), "12.3 s");
    }
}
