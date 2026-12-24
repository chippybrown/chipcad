use std::process::Command;

fn run_node_test(script: &str) {
    let manifest = env!("CARGO_MANIFEST_DIR");
    let status = Command::new("node")
        .arg(script)
        .current_dir(manifest)
        .status()
        .unwrap_or_else(|e| panic!("failed to run node {script}: {e}"));
    assert!(status.success(), "node {script} failed");
}

#[test]
fn length_parser_accepts_feet_inches_and_metric() {
    run_node_test("web/len-parse.test.mjs");
}

#[test]
fn shared_expression_and_length_evaluator() {
    run_node_test("web/expr.test.mjs");
}

#[test]
fn rectangle_corner_and_center_geometry() {
    run_node_test("web/rect-geom.test.mjs");
}

#[test]
fn zoom_aware_wheel_steps_pick_nice_increments() {
    run_node_test("web/wheel-step.test.mjs");
}

#[test]
fn toolbar_families_and_pin_migration() {
    run_node_test("web/toolbar-families.test.mjs");
}

#[test]
fn stays_on_0_1_x() {
    let ver = env!("CARGO_PKG_VERSION");
    assert!(
        ver.starts_with("0.1."),
        "ChipCAD should stay on version 0.1.x, got {ver}"
    );
}
