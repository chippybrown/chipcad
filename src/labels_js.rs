//! Runs the Node part-label tests from `cargo test` when Node is available.

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::process::Command;

    #[test]
    fn part_label_js_tests_pass() {
        let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let test_file = manifest.join("tests").join("labels.test.js");
        assert!(test_file.is_file(), "missing {}", test_file.display());

        let node = if cfg!(windows) { "node.exe" } else { "node" };
        let output = Command::new(node)
            .arg("--test")
            .arg(&test_file)
            .current_dir(&manifest)
            .output();

        let output = match output {
            Ok(o) => o,
            Err(e) => panic!("failed to run {node} for part label tests: {e}"),
        };
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(
            output.status.success(),
            "part label tests failed\nstdout:\n{stdout}\nstderr:\n{stderr}"
        );
    }
}
