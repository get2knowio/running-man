//! `package.json` is the version of record; the workspace must carry the same
//! (specs/007-worker-menu-bar-app/contracts/protocol-fixtures.md §4).
#![allow(clippy::unwrap_used)]

use std::path::PathBuf;

#[test]
fn the_workspace_version_is_package_json_s() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let package: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(root.join("package.json")).unwrap()).unwrap();
    assert_eq!(rm_protocol::VERSION, package["version"].as_str().unwrap());
}
