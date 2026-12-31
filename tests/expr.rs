//! Runs the shared JS expression/length evaluator tests under `cargo test`.

use std::path::PathBuf;
use std::process::Command;

#[test]
fn shared_expression_and_length_evaluator() {
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let script = manifest.join("web/expr.test.mjs");
    let output = Command::new("node")
        .arg(&script)
        .current_dir(&manifest)
        .output()
        .unwrap_or_else(|e| panic!("failed to run node {}: {e}", script.display()));
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        output.status.success(),
        "expr.test.mjs failed\nstdout:\n{stdout}\nstderr:\n{stderr}"
    );
}
