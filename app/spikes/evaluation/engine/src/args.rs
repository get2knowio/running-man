//! Options: `--name`, `--name value`, and bare words.

use std::collections::HashMap;

/// The options that take a value; every other `--name` is a switch.
const VALUED: [&str; 6] = ["--home", "--image", "--seconds", "--every", "--own-containers", "--report"];

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Parsed {
    values: HashMap<String, String>,
    switches: Vec<String>,
    pub words: Vec<String>,
}

impl Parsed {
    pub fn has(&self, switch: &str) -> bool {
        self.switches.iter().any(|given| given == switch)
    }

    pub fn value(&self, name: &str) -> Option<&str> {
        self.values.get(name).map(String::as_str)
    }

    /// A whole number of at least `least`, or the default when the option was not given.
    pub fn number(&self, name: &str, default: u64, least: u64) -> Result<u64, String> {
        match self.value(name) {
            None => Ok(default),
            Some(text) => match text.parse::<u64>() {
                Ok(number) if number >= least => Ok(number),
                _ => Err(format!("{name} takes a whole number of at least {least}.")),
            },
        }
    }
}

pub fn parse(arguments: &[String]) -> Result<Parsed, String> {
    let mut parsed = Parsed::default();
    let mut rest = arguments.iter();
    while let Some(argument) = rest.next() {
        if VALUED.contains(&argument.as_str()) {
            let value = rest.next().ok_or_else(|| format!("{argument} needs a value."))?;
            parsed.values.insert(argument.clone(), value.clone());
        } else if argument.starts_with("--") {
            parsed.switches.push(argument.clone());
        } else {
            parsed.words.push(argument.clone());
        }
    }
    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(line: &str) -> Vec<String> {
        line.split_whitespace().map(String::from).collect()
    }

    #[test]
    fn switches_values_and_words_are_told_apart() {
        let parsed = parse(&words("--hold --home /tmp/x path --seconds 30")).expect("parses");
        assert!(parsed.has("--hold"));
        assert!(!parsed.has("--home"));
        assert_eq!(parsed.value("--home"), Some("/tmp/x"));
        assert_eq!(parsed.words, ["path"]);
        assert_eq!(parsed.number("--seconds", 600, 1), Ok(30));
        assert_eq!(parsed.number("--every", 5, 1), Ok(5));
    }

    #[test]
    fn a_missing_or_bad_value_is_said() {
        assert_eq!(parse(&words("--home")), Err("--home needs a value.".into()));
        let parsed = parse(&words("--every 0 --seconds soon")).expect("parses");
        assert!(parsed.number("--every", 5, 1).is_err());
        assert!(parsed.number("--seconds", 5, 1).is_err());
    }
}
