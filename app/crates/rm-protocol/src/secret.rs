//! Secrets as types: none of them can be printed, formatted or serialised by
//! accident. Every place that needs the value calls `expose`, which is what to
//! search for when checking where a secret can go (FR-047).

use std::fmt;

use serde::{Deserialize, Deserializer};

const REDACTED: &str = "[redacted]";

macro_rules! secret {
    ($(#[$doc:meta])* $name:ident) => {
        $(#[$doc])*
        pub struct $name(String);

        impl $name {
            pub fn new(value: impl Into<String>) -> Self {
                Self(value.into())
            }

            /// The value itself. Only for the one place it is meant to go.
            pub fn expose(&self) -> &str {
                &self.0
            }

            /// Takes the value out of free text that may quote it.
            pub fn redact(&self, text: &str) -> String {
                if self.0.is_empty() { text.to_string() } else { text.replace(&self.0, REDACTED) }
            }
        }

        impl fmt::Debug for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(REDACTED)
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(REDACTED)
            }
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                String::deserialize(deserializer).map(Self)
            }
        }
    };
}

secret!(
    /// The machine's credential for the server. In the Keychain, or in `worker.json` under `--token-store file`.
    HostToken
);
secret!(
    /// One runner's launch configuration: in one HTTP response and one child's environment, nowhere else.
    /// Not `Clone`: it is moved into the one `docker run` call.
    JitConfig
);
secret!(
    /// The single-use code of a pairing token.
    PairingCode
);

impl Clone for HostToken {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // inventory: B-220
    // inventory: B-221
    #[test]
    fn no_way_of_printing_one_shows_it() {
        let (host, jit, code) = (HostToken::new("rmh_hostsecret"), JitConfig::new("jitsecret"), PairingCode::new("codesecret"));
        let printed = format!("{host} {host:?} {host:#?} {jit} {jit:?} {code} {code:?} {:?}", Some(&jit));
        for secret in ["rmh_hostsecret", "jitsecret", "codesecret"] {
            assert!(!printed.contains(secret), "{printed}");
        }
        assert_eq!(printed.matches("[redacted]").count(), 8);
    }

    #[test]
    fn can_be_read_from_an_answer_and_taken_out_of_text() {
        let jit: JitConfig = serde_json::from_str("\"abc123\"").unwrap();
        assert_eq!(jit.expose(), "abc123");
        assert_eq!(jit.redact("docker: bad value abc123 given"), "docker: bad value [redacted] given");
        assert_eq!(JitConfig::new("").redact("unchanged"), "unchanged");
    }

    /// Compile-time: a secret is not `Serialize`, and a launch configuration is not `Clone`.
    #[test]
    fn cannot_be_serialised_or_copied() {
        trait NotSerialize<A> {
            fn checked() {}
        }
        impl<T: ?Sized> NotSerialize<()> for T {}
        struct Serializable;
        impl<T: ?Sized + serde::Serialize> NotSerialize<Serializable> for T {}

        trait NotClone<A> {
            fn checked() {}
        }
        impl<T: ?Sized> NotClone<()> for T {}
        struct Cloneable;
        impl<T: ?Sized + Clone> NotClone<Cloneable> for T {}

        // Each line stops compiling (ambiguous) if the type gains the trait.
        <HostToken as NotSerialize<_>>::checked();
        <PairingCode as NotSerialize<_>>::checked();
        <JitConfig as NotSerialize<_>>::checked();
        <JitConfig as NotClone<_>>::checked();
    }
}
