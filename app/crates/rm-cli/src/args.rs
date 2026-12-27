//! Reading the command line as the 0.4.0 worker did (Node's `parseArgs`, strict,
//! with positionals): `--name value`, `--name=value`, `-n value`, `-nvalue`, `--`.

use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Flag,
    Text,
}

pub struct OptionSpec {
    pub name: &'static str,
    pub short: Option<char>,
    pub kind: Kind,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Parsed {
    pub flags: Vec<&'static str>,
    pub texts: HashMap<&'static str, String>,
    pub positionals: Vec<String>,
}

impl Parsed {
    pub fn flag(&self, name: &str) -> bool {
        self.flags.contains(&name)
    }
    pub fn text(&self, name: &str) -> Option<&str> {
        self.texts.get(name).map(String::as_str)
    }
}

pub fn parse(args: &[String], options: &[OptionSpec]) -> Result<Parsed, String> {
    let mut parsed = Parsed::default();
    let mut index = 0;
    let take = |parsed: &mut Parsed, spec: &OptionSpec, shown: &str, inline: Option<&str>, index: &mut usize| -> Result<(), String> {
        match spec.kind {
            Kind::Flag => {
                if inline.is_some() {
                    return Err(format!("Option '{shown}' does not take an argument"));
                }
                if !parsed.flags.contains(&spec.name) {
                    parsed.flags.push(spec.name);
                }
            }
            Kind::Text => {
                let value = match inline {
                    Some(value) => value.to_string(),
                    None => {
                        *index += 1;
                        match args.get(*index) {
                            // What follows looks like an option: never taken as the value.
                            Some(next) if next.starts_with('-') && next.len() > 1 => {
                                return Err(format!(
                                    "Option '{shown}' argument is ambiguous.\nDid you forget to specify the option argument for '{shown}'?\nTo specify an option argument starting with a dash use '{shown}=...'."
                                ));
                            }
                            Some(next) => next.clone(),
                            None => return Err(format!("Option '{shown} <value>' argument missing")),
                        }
                    }
                };
                parsed.texts.insert(spec.name, value);
            }
        }
        Ok(())
    };
    while index < args.len() {
        let arg = &args[index];
        if arg == "--" {
            parsed.positionals.extend(args[index + 1..].iter().cloned());
            break;
        }
        if let Some(long) = arg.strip_prefix("--") {
            let (name, inline) = match long.split_once('=') {
                Some((name, value)) => (name, Some(value)),
                None => (long, None),
            };
            let spec = options.iter().find(|spec| spec.name == name).ok_or_else(|| format!("Unknown option '--{name}'"))?;
            take(&mut parsed, spec, &format!("--{name}"), inline, &mut index)?;
        } else if arg.len() > 1 && arg.starts_with('-') {
            let mut letters = arg[1..].chars();
            while let Some(letter) = letters.next() {
                let spec = options.iter().find(|spec| spec.short == Some(letter)).ok_or_else(|| format!("Unknown option '-{letter}'"))?;
                let rest = letters.as_str();
                if spec.kind == Kind::Text && !rest.is_empty() {
                    take(&mut parsed, spec, &format!("-{letter}"), Some(rest), &mut index)?;
                    break;
                }
                take(&mut parsed, spec, &format!("-{letter}"), None, &mut index)?;
            }
        } else {
            parsed.positionals.push(arg.clone());
        }
        index += 1;
    }
    Ok(parsed)
}

/// As `Number(text)` followed by "a whole number above zero": anything else is `None`.
pub fn positive_whole_number(text: &str) -> Option<usize> {
    let value: f64 = text.trim().parse().ok()?;
    (value.is_finite() && value > 0.0 && value.fract() == 0.0 && value <= 9_007_199_254_740_991.0).then_some(value as usize)
}

#[cfg(test)]
mod tests {
    use super::*;

    const OPTIONS: [OptionSpec; 3] = [
        OptionSpec { name: "image", short: None, kind: Kind::Text },
        OptionSpec { name: "json", short: None, kind: Kind::Flag },
        OptionSpec { name: "lines", short: Some('n'), kind: Kind::Text },
    ];

    fn read(args: &[&str]) -> Result<Parsed, String> {
        parse(&args.iter().map(|arg| arg.to_string()).collect::<Vec<_>>(), &OPTIONS)
    }

    // inventory: B-003
    #[test]
    fn options_are_read_as_the_old_worker_read_them() {
        let parsed = read(&["check", "--image", "a:b", "--json", "extra"]).unwrap();
        assert_eq!(
            (parsed.text("image"), parsed.flag("json"), parsed.positionals.as_slice()),
            (Some("a:b"), true, &["check".to_string(), "extra".to_string()][..])
        );
        assert_eq!(read(&["--image=a"]).unwrap().text("image"), Some("a"));
        assert_eq!(read(&["-n", "5"]).unwrap().text("lines"), Some("5"));
        assert_eq!(read(&["-n5"]).unwrap().text("lines"), Some("5"));
        assert_eq!(read(&["--", "--json"]).unwrap().positionals, ["--json"]);
        assert_eq!(read(&["-"]).unwrap().positionals, ["-"]);
        assert_eq!(read(&["--nope"]).unwrap_err(), "Unknown option '--nope'");
        assert_eq!(read(&["-x"]).unwrap_err(), "Unknown option '-x'");
        assert_eq!(read(&["--image"]).unwrap_err(), "Option '--image <value>' argument missing");
        assert_eq!(read(&["--json=yes"]).unwrap_err(), "Option '--json' does not take an argument");
        // A value that looks like an option is never swallowed as one.
        assert!(read(&["--image", "--privileged"]).unwrap_err().starts_with("Option '--image' argument is ambiguous."));
    }

    // inventory: B-014
    #[test]
    fn a_count_of_lines_is_a_whole_number_above_zero_or_nothing() {
        for (text, value) in [
            ("5", Some(5)),
            (" 12 ", Some(12)),
            ("1e2", Some(100)),
            ("5.0", Some(5)),
            ("0", None),
            ("-3", None),
            ("2.5", None),
            ("many", None),
            ("", None),
        ] {
            assert_eq!(positive_whole_number(text), value, "{text:?}");
        }
    }
}
