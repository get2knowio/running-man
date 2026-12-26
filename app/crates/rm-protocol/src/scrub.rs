//! Masking credentials in free text (`shared/scrub.ts`): the same rule the
//! server uses, for every log line and every free-text field the engine keeps.

use std::sync::LazyLock;

use regex::Regex;

pub const HOST_TOKEN_PREFIX: &str = "rmh_";
const REDACTED: &str = "[redacted]";

/// Every pattern but the last, in the server's order. `(?-u:\b)` is JavaScript's word boundary.
static NAMED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"(?-u:\b)gh[oprsu]_[A-Za-z0-9_]+(?:[.-][A-Za-z0-9_-]+)*",
        r"|(?-u:\b)github_pat_[A-Za-z0-9_]+",
        r"|rmpair1\.[A-Za-z0-9_-]+",
        r"|(?-u:\b)rmh_[A-Za-z0-9_-]{20,}",
        r"|(?-u:\b)Bearer +[A-Za-z0-9._~+/=-]{20,}",
        r"|-----BEGIN [A-Z ]*PRIVATE KEY-----",
    ))
    .expect("a valid pattern")
});

const LONG: usize = 100;
const fn unbroken(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'_' | b'=' | b'-')
}

/// The last pattern, which JavaScript writes with look-ahead: a hundred or more
/// unbroken characters holding at least one letter or digit (a launch
/// configuration, or anything else long). A rule of dashes is not one.
fn long_run(text: &str, from: usize) -> Option<(usize, usize)> {
    let bytes = text.as_bytes();
    let mut at = from;
    while at < bytes.len() {
        if !unbroken(bytes[at]) {
            at += 1;
            continue;
        }
        let end = at + bytes[at..].iter().take_while(|byte| unbroken(**byte)).count();
        if end - at >= LONG && bytes[at..end].iter().any(u8::is_ascii_alphanumeric) {
            return Some((at, end));
        }
        at = end;
    }
    None
}

/// The next thing that looks like a credential at or after `from`: the leftmost,
/// and of two that begin together the one the server's pattern lists first.
fn next_secret(text: &str, from: usize) -> Option<(usize, usize)> {
    let named = NAMED.find_at(text, from).map(|found| (found.start(), found.end()));
    match (named, long_run(text, from)) {
        (Some(named), Some(long)) => Some(if long.0 < named.0 { long } else { named }),
        (named, long) => named.or(long),
    }
}

/// Masks anything that looks like a credential.
pub fn scrub_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while let Some((start, end)) = next_secret(text, at) {
        out.push_str(&text[at..start]);
        out.push_str(REDACTED);
        at = end;
    }
    out.push_str(&text[at..]);
    out
}

/// Whether a line holds something that looks like a credential.
pub fn holds_secret(line: &str) -> bool {
    next_secret(line, 0).is_some()
}
