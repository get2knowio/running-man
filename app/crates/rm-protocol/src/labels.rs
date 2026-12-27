//! Image reference, runner name and runner id rules (`shared/labels.ts`).
//! These values reach a command line, so only the server's shapes pass.

pub const DEFAULT_RUNNER_IMAGE: &str = "ghcr.io/actions/actions-runner:latest";

fn all(text: &str, allowed: impl Fn(u8) -> bool) -> bool {
    text.bytes().all(allowed)
}

/// `^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,254}$`: starts with an alphanumeric, so it is never read as an option.
pub fn is_valid_image_ref(reference: &str) -> bool {
    let bytes = reference.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 255
        && bytes[0].is_ascii_alphanumeric()
        && all(reference, |b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'/' | b':' | b'@' | b'-'))
}

/// `^rm-[a-z0-9-]{1,60}$`
pub fn is_runner_name(name: &str) -> bool {
    name.strip_prefix("rm-")
        .is_some_and(|rest| (1..=60).contains(&rest.len()) && all(rest, |b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'))
}

/// `^rnr_[A-Za-z0-9_-]{1,64}$`
pub fn is_runner_id(id: &str) -> bool {
    id.strip_prefix("rnr_")
        .is_some_and(|rest| (1..=64).contains(&rest.len()) && all(rest, |b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'))
}
