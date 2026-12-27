//! `eval-app`: the evaluation gate's throw-away menu bar app.

use std::path::PathBuf;

use eval_app::options::{self, USAGE};
use eval_app::window;

fn main() {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    if arguments.iter().any(|argument| argument == "--help" || argument == "-h") {
        println!("{USAGE}");
        return;
    }
    let options = match options::parse(&arguments) {
        Ok(options) => options,
        Err(problem) => {
            eprintln!("{problem}\n\n{USAGE}");
            std::process::exit(2);
        }
    };
    let executable = std::env::current_exe().unwrap_or_default();
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();

    #[cfg(target_os = "macos")]
    let result = window::run(options, &executable, &home, Box::new(eval_app::mac::shell), eval_app::mac::accessory);
    #[cfg(not(target_os = "macos"))]
    let result = window::run(options, &executable, &home, Box::new(|_, _, _| Ok(Box::new(eval_app::shell::NoShell))), |_| {});

    if let Err(problem) = result {
        eprintln!("{problem}");
        std::process::exit(1);
    }
}
