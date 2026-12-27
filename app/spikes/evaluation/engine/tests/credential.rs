//! E-09 and the rule above all others: the evaluation never shows the credential.
#![allow(clippy::unwrap_used)]

mod common;

use common::{HOST, Mac, SECRET, SERVICE};
use eval_engine::credential::{AGENT_LABEL, AGENT_WAIT_MS, agent_plist};
use eval_engine::report::Fingerprint;
use rm_protocol::secret::HostToken;
use rm_testing::run_local;

fn fingerprint() -> String {
    Fingerprint::of(&HostToken::new(SECRET)).to_string()
}

#[test]
fn the_read_is_exactly_the_command_of_0_4_0_and_says_only_length_and_hash() {
    run_local(async {
        let mac = Mac::paired("read");
        assert_eq!(mac.run("read-credential").await, 0);
        let said = mac.output();
        assert!(said.contains("run from a terminal"), "{said}");
        assert!(said.contains(&format!("command: /usr/bin/security find-generic-password -s {SERVICE} -a <host id> -w")), "{said}");
        assert!(said.contains("exit code: 0"), "{said}");
        assert!(said.contains(&format!("read: yes — {}", fingerprint())), "{said}");
        assert!(said.contains(&format!("length {}", SECRET.len())));
        assert!(said.contains("signature: Signature=adhoc | CodeDirectory v=20400 flags=0x20002(adhoc,linker-signed)"), "{said}");
        assert!(!said.contains(HOST), "the host id is not needed in a record");
        // The one command that touched the Keychain, as 0.4.0 runs it; nothing written, nothing deleted.
        let security: Vec<String> = mac.commands.borrow().iter().filter(|line| line.contains("security")).cloned().collect();
        assert_eq!(security, [format!("/usr/bin/security find-generic-password -s {SERVICE} -a {HOST} -w")]);
        assert!(mac.fake.security_input.borrow().is_empty());
        assert_eq!(mac.fake.keychain.borrow().get(&format!("{SERVICE} {HOST}")).map(String::as_str), Some(SECRET));
        assert_eq!(mac.ran("/bin/launchctl"), 0);
    });
}

#[test]
fn over_ssh_it_says_so() {
    run_local(async {
        let mac = Mac::paired("ssh");
        mac.env.borrow_mut().insert("SSH_CONNECTION".into(), "::1 50000 ::1 22".into());
        assert_eq!(mac.run("read-credential").await, 0);
        assert!(mac.output().contains("run from an SSH session"));
    });
}

#[test]
fn an_item_that_cannot_be_read_is_reported_with_what_security_said_and_changes_nothing() {
    run_local(async {
        let mac = Mac::paired("unreadable");
        *mac.fake.keychain_failure.borrow_mut() = Some("security: SecKeychainSearchCopyNext: User interaction is not allowed.".into());
        assert_eq!(mac.run("read-credential").await, 1);
        let said = mac.output();
        assert!(said.contains("exit code: 36"), "{said}");
        assert!(
            said.contains("it said on standard error: security: SecKeychainSearchCopyNext: User interaction is not allowed."),
            "{said}"
        );
        assert!(said.contains("read: no"), "{said}");
        assert!(said.contains("RESULT: not read. Nothing was changed."), "{said}");
    });
}

#[test]
fn where_there_is_no_keychain_item_nothing_is_run() {
    run_local(async {
        let unpaired = Mac::new("unpaired");
        assert_eq!(unpaired.run("read-credential").await, 2);
        assert!(unpaired.output().contains("not paired"));
        assert!(unpaired.commands.borrow().is_empty());

        let in_file = Mac::paired("in-file");
        std::fs::write(
            in_file.home.join(".config/running-man/worker.json"),
            format!("{{\"url\":\"https://x.test\",\"hostId\":\"{HOST}\",\"tokenStore\":\"file\",\"token\":\"{SECRET}\"}}"),
        )
        .unwrap();
        assert_eq!(in_file.run("read-credential").await, 2);
        assert!(in_file.output().contains("E-09 does not apply"));
        assert!(in_file.commands.borrow().is_empty());
        assert!(!in_file.output().contains(SECRET));
    });
}

#[test]
fn the_launch_agent_has_its_own_label_reads_the_same_value_and_leaves_nothing() {
    run_local(async {
        let mac = Mac::paired("agent");
        assert_eq!(mac.run("read-credential --as-launch-agent").await, 0);
        let said = mac.output();
        assert!(said.contains("run from a login agent started by launchd"), "{said}");
        assert!(said.contains(&format!("read: yes — {}", fingerprint())), "{said}");
        // Launchd throws the agent's own output away; it wrote to the file instead.
        assert!(mac.agent_said.borrow().is_empty());
        // Loaded and unloaded under its own label; the worker's is never named.
        let launchctl: Vec<String> = mac.commands.borrow().iter().filter(|line| line.starts_with("/bin/launchctl")).cloned().collect();
        assert!(launchctl.iter().any(|line| line.starts_with("/bin/launchctl bootstrap gui/501 ")), "{launchctl:?}");
        assert_eq!(launchctl.last().unwrap(), &format!("/bin/launchctl bootout gui/501/{AGENT_LABEL}"));
        assert!(launchctl.iter().all(|line| !line.contains(&format!("gui/501/{SERVICE}")) && !line.contains(&format!("{SERVICE}.plist"))));
        assert_ne!(AGENT_LABEL, SERVICE);
        assert!(mac.fake.launchd_loaded.get() && mac.fake.launchd_running.get(), "the worker's service was not touched");
        assert_eq!(std::fs::read_to_string(mac.plist_path()).unwrap(), mac.old_plist());
        let left: Vec<_> = std::fs::read_dir(mac.home.join(".running-man-evaluation")).unwrap().collect();
        assert!(left.is_empty(), "{left:?}");
    });
}

#[test]
fn an_agent_that_never_answers_is_unloaded_and_said_to_be_a_possible_question() {
    run_local(async {
        let mac = Mac::paired("agent-hangs");
        mac.agent_hangs.set(true);
        let before = tokio::time::Instant::now();
        assert_eq!(mac.run("read-credential --as-launch-agent").await, 1);
        assert_eq!(before.elapsed().as_millis() as u64, AGENT_WAIT_MS);
        let said = mac.output();
        assert!(said.contains("The agent wrote nothing within 60 s."), "{said}");
        assert!(said.contains("choose Deny"), "{said}");
        assert_eq!(mac.commands.borrow().last().unwrap(), &format!("/bin/launchctl bootout gui/501/{AGENT_LABEL}"));
        assert!(!mac.home.join(".running-man-evaluation/read-credential.plist").exists());
    });
}

#[test]
fn the_agents_file_names_this_program_and_nothing_secret() {
    let plist = agent_plist(std::path::Path::new("/Apps/A&B/eval-engine"), std::path::Path::new("/Users/x/.running-man-evaluation/r"));
    assert!(plist.contains("<string>/Apps/A&amp;B/eval-engine</string>"));
    assert!(plist.contains("<key>RunAtLoad</key><true/>"));
    assert!(!plist.contains("KeepAlive"), "it runs once");
    assert!(plist.contains(&format!("<key>Label</key><string>{AGENT_LABEL}</string>")));
    assert!(!plist.contains(&format!("<string>{SERVICE}</string>")), "never the worker's label");
}

#[test]
fn the_direct_read_is_only_made_from_a_terminal_and_says_what_the_system_said() {
    run_local(async {
        let mac = Mac::paired("direct");
        assert_eq!(mac.run("read-credential --direct").await, 1);
        let said = mac.take_output();
        assert!(said.contains("choose Deny. Never Always Allow"), "{said}");
        assert!(said.contains("read: no — the system said: OSStatus -25308: User interaction is not allowed."), "{said}");
        assert_eq!(mac.ran("/usr/bin/security"), 0, "the direct read does not go through security");

        *mac.native.direct.borrow_mut() = Ok(SECRET.to_string());
        assert_eq!(mac.run("read-credential --direct").await, 0);
        let said = mac.take_output();
        assert!(said.contains(&format!("read: yes — {}", fingerprint())), "{said}");
        assert!(!said.contains(SECRET));

        assert_eq!(mac.run("read-credential --direct --as-launch-agent").await, 2);
        assert_eq!(mac.ran("/bin/launchctl"), 0);
    });
}

/// The rule of the whole evaluation: whatever is run, the credential appears nowhere a person or a file could show it.
#[test]
fn no_subcommand_ever_shows_the_credential() {
    run_local(async {
        let mac = Mac::paired("secret");
        mac.fake.place("rm-one", "rnr_one", Some(HOST), None);
        *mac.native.direct.borrow_mut() = Ok(SECRET.to_string());
        // An answer from `security` that quotes the value must not get through either.
        for line in [
            "environment",
            "read-credential",
            "read-credential --as-launch-agent",
            "read-credential --direct",
            "lock",
            "service-trial",
            "service-trial --stop-the-installed-worker",
            "service-trial --status",
            "service-trial --restore",
            "clocks --seconds 10",
            "clocks --since-boot",
            "socket-trial",
            "top-trial --seconds 10",
            "cleanup",
        ] {
            mac.run(line).await;
        }
        let said = mac.output();
        assert!(said.contains(&fingerprint()), "the reads did happen: {said}");
        let visible = mac.everything_visible();
        assert!(!visible.contains(SECRET), "the credential was shown");
        // Not in pieces either: no long run of it.
        for start in 0..SECRET.len() - 12 {
            assert!(!visible.contains(&SECRET[start..start + 12]), "part of the credential was shown: {}", &SECRET[start..start + 12]);
        }
    });
}

#[test]
fn a_keychain_answer_that_quotes_the_value_is_redacted() {
    run_local(async {
        let mac = Mac::paired("quoted");
        *mac.security_also_says.borrow_mut() = Some(format!("security: note: returned {SECRET}"));
        assert_eq!(mac.run("read-credential").await, 0);
        let said = mac.output();
        assert!(said.contains("it said on standard error: security: note: returned [redacted]"), "{said}");
        assert!(!mac.everything_visible().contains(SECRET));
    });
}
