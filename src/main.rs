#![allow(dead_code)]

mod artwork;
mod dxf_svg;
mod sketch_heal;
mod io;
mod mesh_io;
mod model;
mod ops_v014;
mod params;
mod catalog;
mod projects;
mod samples;
mod skp;
mod skp_native;
mod mesh_solid;
mod sc_import;
mod part_tree;
mod polypipe;
mod joinery;
mod dovetail;
mod labels_js;
mod history;
mod updater;
mod ref_images;
mod library;
mod mesh_bin;
mod thumbs;
mod versions;
mod fusion_import;

use std::env;
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Deserializer};
use tiny_http::{Header, Method, Request, Response, Server, StatusCode};

use model::{AppState, PALETTE, PartBase, PartOp, PathSegDto, ProfileSeg, Project, RotateSpec, SketchShape, offset_shape_2d};

const EMBED_INDEX: &str = include_str!("../web/index.html");
const EMBED_STYLE: &str = include_str!("../web/style.css");
const EMBED_APP: &str = include_str!("../web/app.js");
const EMBED_ICONS: &str = include_str!("../web/icons.js");
const EMBED_TOOLBAR: &str = include_str!("../web/toolbar.js");
const EMBED_V014: &str = include_str!("../web/v014.js");
const EMBED_EXPR: &str = include_str!("../web/expr.js");
const EMBED_TEXT_LABELS: &str = include_str!("../web/text-labels.js");
const EMBED_INFERENCE: &str = include_str!("../web/inference.js");
const EMBED_THREEMF: &str = include_str!("../web/threemf.js");
const EMBED_CATALOG: &str = include_str!("../web/catalog.js");
const EMBED_LEN_PARSE: &str = include_str!("../web/len-parse.js");
const EMBED_RECT_GEOM: &str = include_str!("../web/rect-geom.js");
const EMBED_WHEEL_STEP: &str = include_str!("../web/wheel-step.js");
const EMBED_TOOL_FAMILIES: &str = include_str!("../web/tool-families.js");
const EMBED_CAD_OPS: &str = include_str!("../web/cad-ops.js");
const EMBED_PAVER: &str = include_str!("../web/paver-layout.js");
const EMBED_THREE: &str = include_str!("../web/vendor/three.module.min.js");
const EMBED_ORBIT: &str = include_str!("../web/vendor/OrbitControls.js");

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

struct Config {
    port: u16,
    open_browser: bool,
    web_dir: Option<PathBuf>,
}

fn parse_args() -> Config {
    let mut port: u16 = env::var("CHIPCAD_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(7843);
    let mut open_browser = true;
    let mut web_dir: Option<PathBuf> = None;

    let mut args = env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--port" | "-p" => {
                if let Some(v) = args.next() {
                    if let Ok(p) = v.parse::<u16>() {
                        port = p;
                    }
                }
            }
            "--no-open" => open_browser = false,
            "--web-dir" => {
                if let Some(v) = args.next() {
                    web_dir = Some(PathBuf::from(v));
                }
            }
            "--dump-skp" => {
                let Some(path) = args.next() else {
                    eprintln!("Usage: chipcad --dump-skp <file.skp>");
                    std::process::exit(2);
                };
                match std::fs::read(&path) {
                    Ok(bytes) => match crate::skp_native::dump_skp_layers(&bytes) {
                        Ok(text) => {
                            print!("{text}");
                            std::process::exit(0);
                        }
                        Err(e) => {
                            eprintln!("{e}");
                            std::process::exit(1);
                        }
                    },
                    Err(e) => {
                        eprintln!("Could not read {path}: {e}");
                        std::process::exit(1);
                    }
                }
            }
            "--help" | "-h" => {
                println!("ChipCAD v{}", env!("CARGO_PKG_VERSION"));
                println!("Usage: chipcad [--port <PORT>] [--no-open] [--web-dir <DIR>] [--dump-skp <file.skp>]");
                std::process::exit(0);
            }
            _ => {}
        }
    }

    Config {
        port,
        open_browser,
        web_dir,
    }
}

fn open_url(url: &str) {
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("cmd").args(["/C", "start", "", url]).spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(url).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = Command::new("xdg-open").arg(url).spawn();
    }
}

pub(crate) fn header(name: &str, value: &str) -> Header {
    Header::from_bytes(name.as_bytes(), value.as_bytes()).unwrap()
}

pub(crate) fn json_ok<T: serde::Serialize>(val: &T) -> Response<std::io::Cursor<Vec<u8>>> {
    let body = serde_json::to_vec(val).unwrap_or_else(|_| b"{}".to_vec());
    Response::from_data(body)
        .with_status_code(StatusCode(200))
        .with_header(header("Content-Type", "application/json; charset=utf-8"))
        .with_header(header("Cache-Control", "no-store"))
}

pub(crate) fn json_err(status: u16, msg: impl Into<String>) -> Response<std::io::Cursor<Vec<u8>>> {
    let body = serde_json::to_vec(&serde_json::json!({ "error": msg.into() })).unwrap();
    Response::from_data(body)
        .with_status_code(StatusCode(status))
        .with_header(header("Content-Type", "application/json; charset=utf-8"))
}

fn read_body_bytes(req: &mut Request) -> Result<Vec<u8>, String> {
    let mut buf = Vec::new();
    req.as_reader()
        .read_to_end(&mut buf)
        .map_err(|e| format!("Failed to read request body: {e}"))?;
    Ok(buf)
}

pub(crate) fn read_json<T: for<'de> Deserialize<'de>>(req: &mut Request) -> Result<T, String> {
    let bytes = read_body_bytes(req)?;
    serde_json::from_slice(&bytes).map_err(|e| format!("Invalid JSON: {e}"))
}

pub(crate) fn query_param<'a>(query: &'a str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key {
                return Some(percent_decode(v));
            }
        }
    }
    None
}

fn percent_decode(s: &str) -> String {
    percent_decode_impl(s, true)
}

fn percent_decode_path(s: &str) -> String {
    percent_decode_impl(s, false)
}

fn percent_decode_impl(s: &str, plus_as_space: bool) -> String {
    let mut out = Vec::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(v) = u8::from_str_radix(hex, 16) {
                    out.push(v);
                    i += 3;
                    continue;
                }
            }
        } else if plus_as_space && bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn serve_static(path: &str, web_dir: &Option<PathBuf>) -> Option<Response<std::io::Cursor<Vec<u8>>>> {
    let known = match path {
        "/" | "/index.html" => Some(("index.html", "text/html; charset=utf-8", EMBED_INDEX)),
        "/style.css" => Some(("style.css", "text/css; charset=utf-8", EMBED_STYLE)),
        "/app.js" => Some(("app.js", "application/javascript; charset=utf-8", EMBED_APP)),
        "/icons.js" => Some(("icons.js", "application/javascript; charset=utf-8", EMBED_ICONS)),
        "/toolbar.js" => Some(("toolbar.js", "application/javascript; charset=utf-8", EMBED_TOOLBAR)),
        "/v014.js" => Some(("v014.js", "application/javascript; charset=utf-8", EMBED_V014)),
        "/expr.js" => Some(("expr.js", "application/javascript; charset=utf-8", EMBED_EXPR)),
        "/text-labels.js" => Some(("text-labels.js", "application/javascript; charset=utf-8", EMBED_TEXT_LABELS)),
        "/inference.js" => Some(("inference.js", "application/javascript; charset=utf-8", EMBED_INFERENCE)),
        "/threemf.js" => Some(("threemf.js", "application/javascript; charset=utf-8", EMBED_THREEMF)),
        "/catalog.js" => Some(("catalog.js", "application/javascript; charset=utf-8", EMBED_CATALOG)),
        "/len-parse.js" => Some(("len-parse.js", "application/javascript; charset=utf-8", EMBED_LEN_PARSE)),
        "/rect-geom.js" => Some(("rect-geom.js", "application/javascript; charset=utf-8", EMBED_RECT_GEOM)),
        "/wheel-step.js" => Some(("wheel-step.js", "application/javascript; charset=utf-8", EMBED_WHEEL_STEP)),
        "/tool-families.js" => Some(("tool-families.js", "application/javascript; charset=utf-8", EMBED_TOOL_FAMILIES)),
        "/cad-ops.js" => Some(("cad-ops.js", "application/javascript; charset=utf-8", EMBED_CAD_OPS)),
        "/paver-layout.js" => Some(("paver-layout.js", "application/javascript; charset=utf-8", EMBED_PAVER)),
        "/vendor/three.module.min.js" => Some((
            "vendor/three.module.min.js",
            "application/javascript; charset=utf-8",
            EMBED_THREE,
        )),
        "/vendor/OrbitControls.js" => Some((
            "vendor/OrbitControls.js",
            "application/javascript; charset=utf-8",
            EMBED_ORBIT,
        )),
        _ => None,
    };

    let (mime, bytes) = if let Some((rel, mime, embedded)) = known {
        let bytes = if let Some(dir) = web_dir {
            fs::read(dir.join(rel)).unwrap_or_else(|_| embedded.as_bytes().to_vec())
        } else {
            embedded.as_bytes().to_vec()
        };
        (mime, bytes)
    } else if let Some(dir) = web_dir {
        let rel = path.strip_prefix('/')?;
        if rel.is_empty() || rel.contains("..") || rel.contains('\\') || rel.starts_with('/') {
            return None;
        }
        let mime = if rel.ends_with(".js") {
            "application/javascript; charset=utf-8"
        } else if rel.ends_with(".css") {
            "text/css; charset=utf-8"
        } else if rel.ends_with(".svg") {
            "image/svg+xml"
        } else if rel.ends_with(".ico") {
            "image/x-icon"
        } else if rel.ends_with(".png") {
            "image/png"
        } else if rel.ends_with(".gz") {
            // CC-99: gzip-compressed bundled Sample Projects
            "application/gzip"
        } else if rel.ends_with(".json") || rel.ends_with(".chipcad") {
            // CC-99: bundled Sample Projects (.chipcad.json / .chipcad) served from web/samples
            "application/json; charset=utf-8"
        } else {
            return None;
        };
        let bytes = fs::read(dir.join(rel)).ok()?;
        (mime, bytes)
    } else {
        return None;
    };

    Some(
        Response::from_data(bytes)
            .with_status_code(StatusCode(200))
            .with_header(header("Content-Type", mime))
            .with_header(header("Cache-Control", "no-cache")),
    )
}

#[derive(Deserialize)]
struct AddBoxReq {
    name: Option<String>,
    width: f64,
    depth: f64,
    height: f64,
    #[serde(default)]
    origin: [f64; 3],
}

#[derive(Deserialize)]
struct AddCylinderReq {
    name: Option<String>,
    diameter: f64,
    height: f64,
    #[serde(default)]
    origin: [f64; 3],
}

#[derive(Deserialize)]
struct PatchPartReq {
    name: Option<String>,
    visible: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    color: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    material: Option<Option<String>>,
    base: Option<PatchBaseReq>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum PatchBaseReq {
    Box {
        width: f64,
        depth: f64,
        height: f64,
        origin: [f64; 3],
    },
    Cylinder {
        diameter: f64,
        height: f64,
        origin: [f64; 3],
    },
}

#[derive(Deserialize)]
struct FreezeReq {
    history_enabled: bool,
}

#[derive(Deserialize)]
struct PushPullReq {
    face_point: [f64; 3],
    normal: [f64; 3],
    distance: f64,
}

#[derive(Deserialize)]
struct CutHoleReq {
    face_point: [f64; 3],
    normal: [f64; 3],
    diameter: f64,
    depth: f64,
    #[serde(default)]
    through: bool,
}

#[derive(Deserialize)]
struct CutPocketReq {
    face_point: [f64; 3],
    normal: [f64; 3],
    width: f64,
    height: f64,
    depth: f64,
    #[serde(default)]
    through: bool,
}

#[derive(Deserialize)]
struct SketchExtrudeReq {
    shape: String,
    u_min: Option<f64>,
    u_max: Option<f64>,
    v_min: Option<f64>,
    v_max: Option<f64>,
    u: Option<f64>,
    v: Option<f64>,
    radius: Option<f64>,
    length: Option<f64>,
    width: Option<f64>,
    height: Option<f64>,
    angle_deg: Option<f64>,
    points: Option<Vec<[f64; 2]>>,
    segments: Option<Vec<ProfileSeg>>,
    plane_origin: [f64; 3],
    u_axis: [f64; 3],
    v_axis: [f64; 3],
    normal: [f64; 3],
    distance: f64,
    mode: String,
    target_part_id: Option<String>,
    #[serde(default)]
    through: bool,
    name: Option<String>,
}

#[derive(Deserialize)]
struct SketchOffsetReq {
    shape: String,
    u_min: Option<f64>,
    u_max: Option<f64>,
    v_min: Option<f64>,
    v_max: Option<f64>,
    u: Option<f64>,
    v: Option<f64>,
    radius: Option<f64>,
    length: Option<f64>,
    width: Option<f64>,
    height: Option<f64>,
    angle_deg: Option<f64>,
    points: Option<Vec<[f64; 2]>>,
    segments: Option<Vec<ProfileSeg>>,
    distance: f64,
}

#[derive(Deserialize)]
struct SketchSweepReq {
    shape: String,
    u_min: Option<f64>,
    u_max: Option<f64>,
    v_min: Option<f64>,
    v_max: Option<f64>,
    u: Option<f64>,
    v: Option<f64>,
    radius: Option<f64>,
    length: Option<f64>,
    width: Option<f64>,
    height: Option<f64>,
    angle_deg: Option<f64>,
    points: Option<Vec<[f64; 2]>>,
    segments: Option<Vec<ProfileSeg>>,
    plane_origin: [f64; 3],
    u_axis: [f64; 3],
    v_axis: [f64; 3],
    normal: [f64; 3],
    path: Vec<PathSegDto>,
    name: Option<String>,
}

#[derive(Deserialize)]
struct FilletPreviewReq {
    #[serde(default)]
    mode: String,
    #[serde(default)]
    edge_points: Vec<[f64; 3]>,
    #[serde(default)]
    all_edges: bool,
    value: f64,
}

#[derive(Deserialize)]
struct FilletReq {
    #[serde(default)]
    edge_points: Vec<[f64; 3]>,
    #[serde(default)]
    all_edges: bool,
    radius: f64,
}

#[derive(Deserialize)]
struct ChamferReq {
    #[serde(default)]
    edge_points: Vec<[f64; 3]>,
    #[serde(default)]
    all_edges: bool,
    distance: f64,
}

#[derive(Deserialize)]
struct ScaleReq {
    origin: [f64; 3],
    factors: [f64; 3],
}

#[derive(Clone, Deserialize, serde::Serialize)]
struct RotateReq {
    pivot: [f64; 3],
    axis: [f64; 3],
    angle_deg: f64,
}

#[derive(Deserialize)]
struct TransformReq {
    #[serde(default)]
    dx: f64,
    #[serde(default)]
    dy: f64,
    #[serde(default)]
    dz: f64,
    rotate: Option<RotateReq>,
    #[serde(default)]
    copy: bool,
}

#[derive(Deserialize)]
struct TransformBatchReq {
    ids: Vec<String>,
    #[serde(default)]
    dx: f64,
    #[serde(default)]
    dy: f64,
    #[serde(default)]
    dz: f64,
    rotate: Option<RotateReq>,
    #[serde(default)]
    copy: bool,
    #[serde(default)]
    skip_undo: bool,
}

#[derive(Deserialize)]
struct ReferenceReq {
    ids: Vec<String>,
    is_reference: bool,
    #[serde(default)]
    reference_source: Option<String>,
}

#[derive(Deserialize)]
struct PatchStepReq {
    distance: Option<f64>,
    radius: Option<f64>,
    diameter: Option<f64>,
    width: Option<f64>,
    height: Option<f64>,
    depth: Option<f64>,
    through: Option<bool>,
}

#[derive(Deserialize)]
struct ImportStepJsonReq {
    name: Option<String>,
    data: String,
}


#[derive(Deserialize)]
struct RevolveReq {
    shape: SketchShape,
    plane_origin: [f64; 3],
    u_axis: [f64; 3],
    v_axis: [f64; 3],
    normal: [f64; 3],
    axis_origin: [f64; 2],
    axis_dir: [f64; 2],
    #[serde(default = "default_360")]
    angle_deg: f64,
    name: Option<String>,
}
fn default_360() -> f64 { 360.0 }

#[derive(Deserialize)]
struct LoftReq {
    sections: Vec<ops_v014::LoftSectionDto>,
    name: Option<String>,
}

#[derive(Deserialize)]
struct ShellReq {
    #[serde(default)]
    open_face_points: Vec<[f64; 3]>,
    thickness: f64,
}

#[derive(Deserialize)]
struct HoleWizardReq {
    hole_type: String,
    face_point: [f64; 3],
    normal: [f64; 3],
    diameter: f64,
    #[serde(default)]
    depth: f64,
    #[serde(default)]
    through: bool,
    #[serde(default)]
    cbore_dia: f64,
    #[serde(default)]
    cbore_depth: f64,
    #[serde(default)]
    csink_dia: f64,
    #[serde(default = "default_90")]
    csink_angle: f64,
    thread_spec: Option<String>,
}
fn default_90() -> f64 { 90.0 }

#[derive(Deserialize)]
struct DraftReq {
    face_points: Vec<[f64; 3]>,
    neutral_origin: [f64; 3],
    pull_dir: [f64; 3],
    angle_deg: f64,
}

#[derive(Deserialize)]
struct FaceEditReq {
    mode: String,
    face_point: [f64; 3],
    #[serde(default)]
    face_index: usize,
    normal: [f64; 3],
    #[serde(default)]
    distance: f64,
    #[serde(default)]
    translate: [f64; 3],
}

#[derive(Deserialize)]
struct RibEmbossReq {
    mode: String,
    shape: SketchShape,
    plane_origin: [f64; 3],
    u_axis: [f64; 3],
    v_axis: [f64; 3],
    normal: [f64; 3],
    depth: f64,
}

#[derive(Deserialize)]
struct ThreadReq {
    face_point: [f64; 3],
    axis: [f64; 3],
    diameter: f64,
    pitch: f64,
    length: f64,
    #[serde(default)]
    internal: bool,
    #[serde(default)]
    modeled: bool,
    #[serde(default)]
    designation: String,
}

#[derive(Deserialize)]
struct SplitReq {
    plane_origin: [f64; 3],
    plane_normal: [f64; 3],
}

#[derive(Deserialize)]
struct BooleanCombineReq {
    target_id: String,
    tool_ids: Vec<String>,
    op: String,
    #[serde(default)]
    keep_tools: bool,
}

#[derive(Deserialize)]
struct MirrorReq {
    part_ids: Vec<String>,
    plane_origin: [f64; 3],
    plane_normal: [f64; 3],
    #[serde(default = "default_true")]
    keep_original: bool,
}
fn default_true() -> bool { true }

#[derive(Deserialize)]
struct PatternReq {
    part_id: String,
    mode: String,
    #[serde(default = "default_one")]
    count_x: usize,
    #[serde(default)]
    spacing_x: f64,
    #[serde(default = "default_one")]
    count_y: usize,
    #[serde(default)]
    spacing_y: f64,
    #[serde(default = "default_one")]
    count_z: usize,
    #[serde(default)]
    spacing_z: f64,
    #[serde(default)]
    axis_origin: [f64; 3],
    #[serde(default = "default_z_axis")]
    axis_dir: [f64; 3],
    #[serde(default = "default_360")]
    total_angle_deg: f64,
    #[serde(default)]
    path_points: Vec<[f64; 3]>,
}
fn default_one() -> usize { 1 }
fn default_z_axis() -> [f64; 3] { [0.0, 0.0, 1.0] }

#[derive(Deserialize)]
struct AlignReq {
    source_id: String,
    source_point: [f64; 3],
    source_normal: [f64; 3],
    target_point: [f64; 3],
    target_normal: [f64; 3],
    #[serde(default)]
    flip: bool,
}

#[derive(Deserialize)]
struct JoineryReq {
    joint_type: String,
    host_id: String,
    mating_id: String,
    #[serde(default)]
    glue_clearance: Option<f64>,
    #[serde(default)]
    depth: Option<f64>,
    #[serde(default)]
    dogbones: Option<bool>,
    #[serde(default)]
    bit_diameter: Option<f64>,
    #[serde(default)]
    tab_count: Option<usize>,
    #[serde(default)]
    contact_axis: Option<usize>,
    #[serde(default)]
    preview: Option<bool>,
    #[serde(default)]
    variant: Option<String>,
    #[serde(default)]
    angle_deg: Option<f64>,
    #[serde(default)]
    angle: Option<String>,
    #[serde(default)]
    tail_count: Option<usize>,
    #[serde(default)]
    spacing: Option<f64>,
    #[serde(default)]
    half_pins: Option<bool>,
    #[serde(default)]
    cnc: Option<bool>,
    #[serde(default)]
    cutter_radius: Option<f64>,
    #[serde(default)]
    rough_bit_diameter: Option<f64>,
}

#[derive(Deserialize)]
struct WoodworkJointReq {
    joint_type: String,
    part_a_id: String,
    part_b_id: Option<String>,
    #[serde(default = "default_bit_dia")]
    bit_diameter: f64,
    #[serde(default = "default_teeth")]
    tooth_count: usize,
    #[serde(default = "default_depth")]
    tooth_depth: f64,
    #[serde(default)]
    clearance: f64,
    #[serde(default = "default_x_str")]
    edge_axis: String,
    #[serde(default)]
    corner_points: Vec<[f64; 3]>,
}
fn default_bit_dia() -> f64 { 6.35 }
fn default_teeth() -> usize { 5 }
fn default_depth() -> f64 { 19.05 }
fn default_x_str() -> String { "x".into() }

#[derive(Deserialize)]
struct ArtworkReq {
    #[serde(default)]
    label: Option<String>,
    plane_origin: [f64; 3],
    u_axis: [f64; 3],
    v_axis: [f64; 3],
    normal: [f64; 3],
    #[serde(default = "crate::artwork::default_v_angle")]
    v_angle_deg: f64,
    #[serde(default = "crate::artwork::default_v_max_depth")]
    max_depth_mm: f64,
    #[serde(default = "crate::artwork::default_v_line_depth")]
    line_depth_mm: f64,
    #[serde(default = "crate::artwork::default_inlay_color")]
    inlay_color: String,
    items: Vec<crate::artwork::ArtworkItem>,
}

#[derive(Deserialize)]
struct Text3DReq {
    text: String,
    #[serde(default = "default_text_h")]
    height: f64,
    #[serde(default = "default_text_d")]
    depth: f64,
    #[serde(default)]
    origin: [f64; 3],
    #[serde(default = "default_x_axis")]
    u_axis: [f64; 3],
    #[serde(default = "default_y_axis")]
    v_axis: [f64; 3],
    #[serde(default = "default_z_axis")]
    normal: [f64; 3],
}
fn default_text_h() -> f64 { 20.0 }
fn default_text_d() -> f64 { 4.0 }
fn default_x_axis() -> [f64; 3] { [1.0, 0.0, 0.0] }
fn default_y_axis() -> [f64; 3] { [0.0, 1.0, 0.0] }

#[derive(Deserialize)]
struct MassReq {
    #[serde(default)]
    part_ids: Vec<String>,
    #[serde(default = "default_density")]
    density_g_cm3: f64,
    #[serde(default = "default_true")]
    check_interference: bool,
}
fn default_density() -> f64 { 0.70 }

#[derive(Deserialize)]
struct TextImportReq {
    data: String,
}

#[derive(Deserialize)]
struct SketchSegReq {
    segments: Vec<sketch_heal::Seg2>,
    #[serde(default)]
    tolerance_mm: Option<f64>,
}

#[derive(Deserialize)]
struct MeshImportReq {
    name: String,
    data_base64: String,
    #[serde(default)]
    as_solid: Option<bool>,
}

#[derive(Deserialize)]
struct ParamEvalReq {
    expr: String,
    #[serde(default)]
    vars: std::collections::HashMap<String, f64>,
}

fn session_id_from_request(req: &tiny_http::Request) -> String {
    for header in req.headers() {
        let name = header.field.as_str().as_str();
        if name.eq_ignore_ascii_case("X-ChipCAD-Session") {
            let v = header.value.as_str().trim();
            if !v.is_empty() && v.len() < 80 && v.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
                return v.to_string();
            }
        }
        if name.eq_ignore_ascii_case("Cookie") {
            for part in header.value.as_str().split(';') {
                let part = part.trim();
                if let Some(v) = part.strip_prefix("chipcad_session=") {
                    let v = v.trim();
                    if !v.is_empty() && v.len() < 80 && v.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
                        return v.to_string();
                    }
                }
            }
        }
    }
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("s{t:x}-{n:x}")
}

fn handle_request(
    req: &mut Request,
    state: &Arc<Mutex<AppState>>,
    web_dir: &Option<PathBuf>,
) -> Response<std::io::Cursor<Vec<u8>>> {
    let raw_url = req.url().to_string();
    let (path_raw, query) = match raw_url.split_once('?') {
        Some((p, q)) => (p, q),
        None => (raw_url.as_str(), ""),
    };
    let path_decoded = percent_decode_path(path_raw);
    let path = path_decoded.as_str();
    let method = req.method().clone();

    if method == Method::Get || method == Method::Head {
        if let Some(resp) = serve_static(path, web_dir) {
            return resp;
        }
    }

    if let Some(resp) = updater::handle(req, &method, path, query) {
        return resp;
    }
    if let Some(resp) = projects::handle(req, &method, path, state) {
        return resp;
    }
    if let Some(resp) = catalog::handle(req, &method, path, state) {
        return resp;
    }
    if let Some(resp) = samples::handle(req, &method, path, query, web_dir, state) {
        return resp;
    }
    if let Some(resp) = library::handle(req, &method, path, state) {
        return resp;
    }
    if let Some(resp) = fusion_import::handle(req, &method, path, state) {
        return resp;
    }

    match (method, path) {
        (Method::Get, "/api/health") => {
            json_ok(&serde_json::json!({ "ok": true, "app": "chipcad", "version": env!("CARGO_PKG_VERSION") }))
        }

        (Method::Post, "/api/history") => {
            let body: serde_json::Value = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let tool = body.get("tool").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if crate::history::tool_records_history(&tool) != Some(true) {
                return json_err(400, format!("Unknown or non-mutating tool '{tool}'"));
            }
            let kind = body.get("kind").and_then(|v| v.as_str()).unwrap_or(&tool).to_string();
            let label = body.get("label").and_then(|v| v.as_str()).unwrap_or(&tool).to_string();
            let params = body.get("params").cloned().unwrap_or(body.clone());
            if params.as_object().map(|o| o.is_empty()).unwrap_or(false) {
                return json_err(400, "History parameters are required");
            }
            let part_id = body.get("part_id").and_then(|v| v.as_str()).map(|s| s.to_string());
            let step_id = body.get("step_id").and_then(|v| v.as_str()).map(|s| s.to_string());
            let sketch_id = body.get("sketch_id").and_then(|v| v.as_str()).map(|s| s.to_string());
            let mut st = state.lock().unwrap();
            st.push_undo();
            if let Some(sketch) = body.get("sketch") {
                let _ = st.add_sketch(&tool, sketch.clone());
                // add_sketch already pushed undo and recorded history
                st.undo_stack.pop();
            } else {
                st.record_history(&tool, &kind, label, params, part_id, step_id, sketch_id);
            }
            json_ok(&st.state_dto())
        }

        (Method::Post, "/api/scene/commit") => {
            let body: serde_json::Value = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let mut st = state.lock().unwrap();
            let sketches = body
                .get("sketches")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| serde_json::from_value(v.clone()).ok())
                        .collect()
                })
                .unwrap_or_else(|| st.project.sketches.clone());
            let dims = body.get("placedDims").cloned();
            let tool = body.get("tool").and_then(|v| v.as_str()).unwrap_or("line");
            let label = body
                .get("label")
                .and_then(|v| v.as_str())
                .unwrap_or(tool);
            if let Some(guides) = body.get("guides") {
                let mut meta = st.project.scene_meta.clone().unwrap_or_else(|| serde_json::json!({}));
                if !meta.is_object() {
                    meta = serde_json::json!({});
                }
                if let Some(obj) = meta.as_object_mut() {
                    obj.insert("guides".into(), guides.clone());
                }
                st.project.scene_meta = Some(meta);
            }
            let collapse = body.get("collapsePrevious").and_then(|v| v.as_bool()).unwrap_or(false);
            st.commit_client_scene_collapse(sketches, dims, tool, label, collapse);
            let mut extra = serde_json::Map::new();
            if let Some(snap) = body.get("snap") {
                extra.insert("snap".into(), snap.clone());
            }
            if let Some(snap_label) = body.get("snapLabel").and_then(|v| v.as_str()) {
                extra.insert("snapLabel".into(), serde_json::json!(snap_label));
            }
            if !extra.is_empty() {
                st.annotate_latest_history(serde_json::Value::Object(extra));
            }
            json_ok(&st.state_dto())
        }

        (Method::Get, "/api/scene/history_preview") => {
            let upto = query_param(query, "upto").and_then(|v| v.parse::<usize>().ok()).unwrap_or(0);
            let st = state.lock().unwrap();
            json_ok(&st.scene_history_preview(upto))
        }

        (Method::Post, "/api/sketches") => {
            let body: serde_json::Value = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let mut st = state.lock().unwrap();
            if let Some(arr) = body.get("sketches").and_then(|v| v.as_array()) {
                let sketches = arr.iter().filter_map(|v| serde_json::from_value(v.clone()).ok()).collect();
                st.replace_sketches(sketches);
            } else if body.get("tool").is_some() {
                let tool = body.get("tool").and_then(|v| v.as_str()).unwrap_or("line").to_string();
                if let Err(e) = st.add_sketch(&tool, body) {
                    return json_err(400, e);
                }
            }
            json_ok(&st.state_dto())
        }

        (Method::Post, "/api/parts/polypipe/update") => {
            let body: serde_json::Value = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let part_id = body.get("part_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let step_id = body.get("step_id").and_then(|v| v.as_str()).map(|s| s.to_string());
            let req_v = body.get("req").cloned().unwrap_or(body.clone());
            let req: polypipe::PolyPipeReq = match serde_json::from_value(req_v) {
                Ok(v) => v,
                Err(e) => return json_err(400, e.to_string()),
            };
            let mut st = state.lock().unwrap();
            let result = if let Some(sid) = step_id {
                st.update_polypipe_step(&part_id, &sid, req)
            } else {
                st.update_polypipe_base(&part_id, req)
            };
            match result {
                Ok(()) => json_ok(&st.state_dto()),
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/scene/meta") => {
            let meta: serde_json::Value = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let mut st = state.lock().unwrap();
            st.set_scene_meta(meta);
            json_ok(&serde_json::json!({ "ok": true }))
        }

        (Method::Get, "/api/ref-images") => {
            let st = state.lock().unwrap();
            json_ok(&serde_json::json!({
                "images": crate::ref_images::images_from_meta(&st.project.scene_meta)
            }))
        }

        (Method::Post, "/api/ref-images/commit") => {
            let body: serde_json::Value = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let images = body
                .get("images")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let undo = body.get("undo").and_then(|v| v.as_bool()).unwrap_or(true);
            let mut st = state.lock().unwrap();
            match st.commit_reference_images(images, undo) {
                Ok(clean) => json_ok(&serde_json::json!({ "images": clean, "state": st.state_dto() })),
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/ref-images/scale") => {
            let body: serde_json::Value = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let p1 = match body.get("p1").and_then(|v| v.as_array()) {
                Some(a) if a.len() == 3 => [
                    a[0].as_f64().unwrap_or(f64::NAN),
                    a[1].as_f64().unwrap_or(f64::NAN),
                    a[2].as_f64().unwrap_or(f64::NAN),
                ],
                _ => return json_err(400, "p1 must be [x,y,z]".to_string()),
            };
            let p2 = match body.get("p2").and_then(|v| v.as_array()) {
                Some(a) if a.len() == 3 => [
                    a[0].as_f64().unwrap_or(f64::NAN),
                    a[1].as_f64().unwrap_or(f64::NAN),
                    a[2].as_f64().unwrap_or(f64::NAN),
                ],
                _ => return json_err(400, "p2 must be [x,y,z]".to_string()),
            };
            let units = body.get("units").and_then(|v| v.as_str()).unwrap_or("mm");
            let text = body.get("distance").and_then(|v| v.as_str()).unwrap_or("");
            let real = match crate::ref_images::parse_length_mm(text, units) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            match crate::ref_images::scale_factor(p1, p2, real) {
                Ok(factor) => {
                    let origin = body
                        .get("origin")
                        .and_then(|v| v.as_array())
                        .and_then(|a| {
                            if a.len() == 3 {
                                Some([
                                    a[0].as_f64().unwrap_or(0.0),
                                    a[1].as_f64().unwrap_or(0.0),
                                    a[2].as_f64().unwrap_or(0.0),
                                ])
                            } else {
                                None
                            }
                        })
                        .unwrap_or(p1);
                    let width = body.get("widthMm").and_then(|v| v.as_f64()).unwrap_or(1.0);
                    let height = body.get("heightMm").and_then(|v| v.as_f64()).unwrap_or(1.0);
                    let (new_origin, new_w, new_h) =
                        crate::ref_images::apply_uniform_scale(origin, width, height, p1, factor);
                    json_ok(&serde_json::json!({
                        "factor": factor,
                        "distanceMm": real,
                        "measuredMm": crate::ref_images::dist3(p1, p2),
                        "origin": new_origin,
                        "widthMm": new_w,
                        "heightMm": new_h
                    }))
                }
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/ref-images/parse-length") => {
            let body: serde_json::Value = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let text = body.get("text").and_then(|v| v.as_str()).unwrap_or("");
            let units = body.get("units").and_then(|v| v.as_str()).unwrap_or("mm");
            match crate::ref_images::parse_length_mm(text, units) {
                Ok(mm) => json_ok(&serde_json::json!({ "mm": mm })),
                Err(e) => json_err(400, e),
            }
        }

        (Method::Get, "/api/state") => {
            let st = state.lock().unwrap();
            if query_param(query, "binary").as_deref() == Some("1") {
                json_ok(&st.state_dto_binary())
            } else {
                json_ok(&st.state_dto())
            }
        }

        (Method::Get, "/api/scene.bin") => {
            let st = state.lock().unwrap();
            let bytes = mesh_bin::pack_scene(&st.scene_meshes());
            Response::from_data(bytes)
                .with_status_code(StatusCode(200))
                .with_header(header("Content-Type", "application/octet-stream"))
                .with_header(header("Cache-Control", "no-store"))
        }

        (Method::Post, "/api/parts/box") => {
            let body: AddBoxReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let mut st = state.lock().unwrap();
            match st.add_box(body.name, body.width, body.depth, body.height, body.origin) {
                Ok(id) => json_ok(&serde_json::json!({ "id": id, "state": st.state_dto() })),
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/parts/cylinder") => {
            let body: AddCylinderReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let mut st = state.lock().unwrap();
            match st.add_cylinder(body.name, body.diameter, body.height, body.origin) {
                Ok(id) => json_ok(&serde_json::json!({ "id": id, "state": st.state_dto() })),
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/sketch/extrude") => {
            let body: SketchExtrudeReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let shape = match body.shape.as_str() {
                "rect" => SketchShape::Rect {
                    u_min: body.u_min.unwrap_or(0.0),
                    u_max: body.u_max.unwrap_or(0.0),
                    v_min: body.v_min.unwrap_or(0.0),
                    v_max: body.v_max.unwrap_or(0.0),
                },
                "circle" => SketchShape::Circle {
                    u: body.u.unwrap_or(0.0),
                    v: body.v.unwrap_or(0.0),
                    radius: body.radius.unwrap_or(0.0),
                },
                "polygon" => SketchShape::Polygon {
                    points: body.points.unwrap_or_default(),
                },
                "profile" => SketchShape::Profile {
                    segments: body.segments.unwrap_or_default(),
                },
                "slot" => SketchShape::Slot {
                    u: body.u.unwrap_or(0.0),
                    v: body.v.unwrap_or(0.0),
                    length: body.length.unwrap_or(0.0),
                    width: body.width.unwrap_or(0.0),
                    angle_deg: body.angle_deg.unwrap_or(0.0),
                },
                "rounded_rect" => SketchShape::RoundedRect {
                    u: body.u.unwrap_or(0.0),
                    v: body.v.unwrap_or(0.0),
                    width: body.width.unwrap_or(0.0),
                    height: body.height.unwrap_or(0.0),
                    radius: body.radius.unwrap_or(0.0),
                },
                other => return json_err(400, format!("Unknown shape: {other}")),
            };
            let mut st = state.lock().unwrap();
            match st.sketch_extrude(
                shape,
                body.plane_origin,
                body.u_axis,
                body.v_axis,
                body.normal,
                body.distance,
                &body.mode,
                body.target_part_id,
                body.through,
                body.name,
            ) {
                Ok(id) => json_ok(&serde_json::json!({ "id": id, "state": st.state_dto() })),
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/sketch/reedit") => {
            let body: serde_json::Value = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let part_id = body.get("part_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let step_id = body.get("step_id").and_then(|v| v.as_str()).map(|s| s.to_string());
            let shape_name = body.get("shape").and_then(|v| v.as_str()).unwrap_or("");
            let shape = match shape_name {
                "rect" => SketchShape::Rect {
                    u_min: body.get("u_min").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    u_max: body.get("u_max").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    v_min: body.get("v_min").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    v_max: body.get("v_max").and_then(|v| v.as_f64()).unwrap_or(0.0),
                },
                "circle" => SketchShape::Circle {
                    u: body.get("u").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    v: body.get("v").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    radius: body.get("radius").and_then(|v| v.as_f64()).unwrap_or(0.0),
                },
                "polygon" => SketchShape::Polygon {
                    points: body.get("points").and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default(),
                },
                other => return json_err(400, format!("Unknown shape: {other}")),
            };
            let arr3 = |key: &str| -> [f64; 3] {
                body.get(key)
                    .and_then(|v| v.as_array())
                    .map(|a| {
                        [
                            a.first().and_then(|x| x.as_f64()).unwrap_or(0.0),
                            a.get(1).and_then(|x| x.as_f64()).unwrap_or(0.0),
                            a.get(2).and_then(|x| x.as_f64()).unwrap_or(0.0),
                        ]
                    })
                    .unwrap_or([0.0, 0.0, 0.0])
            };
            let mut st = state.lock().unwrap();
            match st.reedit_sketch_feature(
                &part_id,
                step_id.as_deref(),
                shape,
                arr3("plane_origin"),
                arr3("u_axis"),
                arr3("v_axis"),
                arr3("normal"),
                body.get("distance").and_then(|v| v.as_f64()).unwrap_or(0.0),
            ) {
                Ok(()) => json_ok(&st.state_dto()),
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/sketch/offset") => {
            let body: SketchOffsetReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let shape = match body.shape.as_str() {
                "rect" => SketchShape::Rect {
                    u_min: body.u_min.unwrap_or(0.0),
                    u_max: body.u_max.unwrap_or(0.0),
                    v_min: body.v_min.unwrap_or(0.0),
                    v_max: body.v_max.unwrap_or(0.0),
                },
                "circle" => SketchShape::Circle {
                    u: body.u.unwrap_or(0.0),
                    v: body.v.unwrap_or(0.0),
                    radius: body.radius.unwrap_or(0.0),
                },
                "polygon" => SketchShape::Polygon {
                    points: body.points.unwrap_or_default(),
                },
                "profile" => SketchShape::Profile {
                    segments: body.segments.unwrap_or_default(),
                },
                "slot" => SketchShape::Slot {
                    u: body.u.unwrap_or(0.0),
                    v: body.v.unwrap_or(0.0),
                    length: body.length.unwrap_or(0.0),
                    width: body.width.unwrap_or(0.0),
                    angle_deg: body.angle_deg.unwrap_or(0.0),
                },
                "rounded_rect" => SketchShape::RoundedRect {
                    u: body.u.unwrap_or(0.0),
                    v: body.v.unwrap_or(0.0),
                    width: body.width.unwrap_or(0.0),
                    height: body.height.unwrap_or(0.0),
                    radius: body.radius.unwrap_or(0.0),
                },
                other => return json_err(400, format!("Unknown shape: {other}")),
            };
            match offset_shape_2d(&shape, body.distance) {
                Ok(out) => json_ok(&serde_json::json!({ "ok": true, "shape": out })),
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/sketch/sweep") => {
            let body: SketchSweepReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let shape = match body.shape.as_str() {
                "rect" => SketchShape::Rect {
                    u_min: body.u_min.unwrap_or(0.0),
                    u_max: body.u_max.unwrap_or(0.0),
                    v_min: body.v_min.unwrap_or(0.0),
                    v_max: body.v_max.unwrap_or(0.0),
                },
                "circle" => SketchShape::Circle {
                    u: body.u.unwrap_or(0.0),
                    v: body.v.unwrap_or(0.0),
                    radius: body.radius.unwrap_or(0.0),
                },
                "polygon" => SketchShape::Polygon {
                    points: body.points.unwrap_or_default(),
                },
                "profile" => SketchShape::Profile {
                    segments: body.segments.unwrap_or_default(),
                },
                "slot" => SketchShape::Slot {
                    u: body.u.unwrap_or(0.0),
                    v: body.v.unwrap_or(0.0),
                    length: body.length.unwrap_or(0.0),
                    width: body.width.unwrap_or(0.0),
                    angle_deg: body.angle_deg.unwrap_or(0.0),
                },
                "rounded_rect" => SketchShape::RoundedRect {
                    u: body.u.unwrap_or(0.0),
                    v: body.v.unwrap_or(0.0),
                    width: body.width.unwrap_or(0.0),
                    height: body.height.unwrap_or(0.0),
                    radius: body.radius.unwrap_or(0.0),
                },
                other => return json_err(400, format!("Unknown shape: {other}")),
            };
            let mut st = state.lock().unwrap();
            match st.sketch_sweep(
                shape,
                body.plane_origin,
                body.u_axis,
                body.v_axis,
                body.normal,
                body.path,
                body.name,
            ) {
                Ok(id) => json_ok(&serde_json::json!({ "id": id, "state": st.state_dto() })),
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/undo") => {
            let mut st = state.lock().unwrap();
            match st.undo() {
                Ok(()) => json_ok(&st.state_dto()),
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/redo") => {
            let mut st = state.lock().unwrap();
            match st.redo() {
                Ok(()) => json_ok(&st.state_dto()),
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/import/step") => {
            let bytes = match read_body_bytes(req) {
                Ok(b) => b,
                Err(e) => return json_err(400, e),
            };
            let (filename, step_text) = if let Ok(parsed) = serde_json::from_slice::<ImportStepJsonReq>(&bytes) {
                (parsed.name.unwrap_or_else(|| "imported.step".into()), parsed.data)
            } else {
                let name = query_param(query, "name").unwrap_or_else(|| "imported.step".into());
                let text = String::from_utf8_lossy(&bytes).into_owned();
                (name, text)
            };
            // Parse and tessellate outside the session lock so other requests stay live.
            match io::import_step(&step_text, &filename) {
                Ok(imported) => {
                    let mut prepared = Vec::with_capacity(imported.len());
                    for ip in imported {
                        match crate::model::tessellate_body(ip.body) {
                            Ok(ev) => prepared.push((ip.name, ip.body_index, ev)),
                            Err(e) => return json_err(400, e),
                        }
                    }
                    let mut st = state.lock().unwrap();
                    match st.insert_imported_step(prepared, &step_text, &filename) {
                        Ok(ids) => json_ok(&serde_json::json!({ "ids": ids, "state": st.state_dto() })),
                        Err(e) => json_err(400, e),
                    }
                }
                Err(e) => json_err(400, e),
            }
        }

        (Method::Get, "/api/export/step") => {
            let part_id = query_param(query, "part_id");
            let st = state.lock().unwrap();
            let items = match st.export_bodies(part_id.as_deref()) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let refs: Vec<&_> = items.iter().map(|(_, b)| *b).collect();
            let label = if items.len() == 1 { items[0].0.clone() } else { st.project.name.clone() };
            match io::export_step(&refs, &label) {
                Ok(step) => Response::from_data(step.into_bytes())
                    .with_status_code(StatusCode(200))
                    .with_header(header("Content-Type", "application/step; charset=utf-8"))
                    .with_header(header("Content-Disposition", &format!("attachment; filename=\"{label}.step\""))),
                Err(e) => json_err(500, e),
            }
        }

        (Method::Get, "/api/export/stl") => {
            let part_id = query_param(query, "part_id");
            let st = state.lock().unwrap();
            let items = match st.export_bodies(part_id.as_deref()) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let refs: Vec<&_> = items.iter().map(|(_, b)| *b).collect();
            let label = if items.len() == 1 { items[0].0.clone() } else { st.project.name.clone() };
            match io::export_stl(&refs, &label) {
                Ok(stl) => Response::from_data(stl)
                    .with_status_code(StatusCode(200))
                    .with_header(header("Content-Type", "application/octet-stream"))
                    .with_header(header("Content-Disposition", &format!("attachment; filename=\"{label}.stl\""))),
                Err(e) => json_err(500, e),
            }
        }

        (Method::Get, "/api/export/3mf") => {
            let part_id = query_param(query, "part_id");
            let st = state.lock().unwrap();
            let items = match st.export_bodies(part_id.as_deref()) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let refs: Vec<(&str, &_)> = items.iter().map(|(n, b)| (n.as_str(), *b)).collect();
            let label = if items.len() == 1 { items[0].0.clone() } else { st.project.name.clone() };
            match io::export_3mf(&refs) {
                Ok(bytes) => Response::from_data(bytes)
                    .with_status_code(StatusCode(200))
                    .with_header(header("Content-Type", "model/3mf"))
                    .with_header(header("Content-Disposition", &format!("attachment; filename=\"{label}.3mf\""))),
                Err(e) => json_err(500, e),
            }
        }

        (Method::Get, "/api/project/save") => {
            let st = state.lock().unwrap();
            let bytes = mesh_bin::project_to_save_bytes(&st.project);
            let name = st.project.name.clone();
            Response::from_data(bytes)
                .with_status_code(StatusCode(200))
                .with_header(header("Content-Type", "application/json; charset=utf-8"))
                .with_header(header("Content-Disposition", &format!("attachment; filename=\"{name}.chipcad.json\"")))
        }

        (Method::Post, "/api/project/load") => {
            let bytes = match read_body_bytes(req) {
                Ok(v) => v,
                Err(_) => {
                    return json_err(
                        400,
                        "ChipCAD could not read the project data. Try opening the sample again.",
                    )
                }
            };
            let proj: Project = match samples::parse_project_bytes(&bytes) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let mut st = state.lock().unwrap();
            st.push_undo();
            st.project = proj;
            crate::history::prepare_loaded_project(&mut st.project);
            st.sanitize_reference_images();
            st.rebuild_all();
            st.synthesize_history_if_empty();
            json_ok(&st.state_dto())
        }

        // Live parameter-slider preview: rebuild and return meshes without undo or committing.
        (Method::Post, "/api/project/preview") => {
            let proj: Project = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            json_ok(&AppState::preview_project(proj))
        }


        (Method::Post, "/api/sketch/revolve") => {
            let body: RevolveReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let mut st = state.lock().unwrap();
            match st.sketch_revolve(
                body.shape,
                body.plane_origin,
                body.u_axis,
                body.v_axis,
                body.normal,
                body.axis_origin,
                body.axis_dir,
                body.angle_deg,
                body.name,
            ) {
                Ok(id) => json_ok(&serde_json::json!({ "id": id, "state": st.state_dto() })),
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/sketch/loft") => {
            let body: LoftReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let mut st = state.lock().unwrap();
            match st.sketch_loft(body.sections, body.name) {
                Ok(id) => json_ok(&serde_json::json!({ "id": id, "state": st.state_dto() })),
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/parts/polypipe") => {
            let body: polypipe::PolyPipeReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let mut st = state.lock().unwrap();
            match st.polypipe_ids(&body) {
                Ok(ids) => {
                    let id = ids.first().cloned().unwrap_or_default();
                    json_ok(&serde_json::json!({ "id": id, "ids": ids, "state": st.state_dto() }))
                }
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/parts/boolean") => {
            let body: BooleanCombineReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let mut st = state.lock().unwrap();
            match st.boolean_combine(&body.target_id, &body.tool_ids, &body.op, body.keep_tools) {
                Ok(id) => json_ok(&serde_json::json!({ "id": id, "state": st.state_dto() })),
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/parts/mirror") => {
            let body: MirrorReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let mut st = state.lock().unwrap();
            match st.mirror_parts(&body.part_ids, body.plane_origin, body.plane_normal, body.keep_original) {
                Ok(ids) => json_ok(&serde_json::json!({ "ids": ids, "state": st.state_dto() })),
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/parts/pattern") => {
            let body: PatternReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let mut st = state.lock().unwrap();
            match st.pattern_3d(
                &body.part_id,
                &body.mode,
                body.count_x,
                body.spacing_x,
                body.count_y,
                body.spacing_y,
                body.count_z,
                body.spacing_z,
                body.axis_origin,
                body.axis_dir,
                body.total_angle_deg,
                &body.path_points,
            ) {
                Ok(ids) => json_ok(&serde_json::json!({ "ids": ids, "state": st.state_dto() })),
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/parts/align") => {
            let body: AlignReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let mut st = state.lock().unwrap();
            match st.align_parts(
                &body.source_id,
                body.source_point,
                body.source_normal,
                body.target_point,
                body.target_normal,
                body.flip,
            ) {
                Ok(()) => json_ok(&st.state_dto()),
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/parts/woodwork-joint") => {
            let body: WoodworkJointReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let mut st = state.lock().unwrap();
            match st.woodwork_joint(
                &body.joint_type,
                &body.part_a_id,
                body.part_b_id.as_deref(),
                body.bit_diameter,
                body.tooth_count,
                body.tooth_depth,
                body.clearance,
                &body.edge_axis,
                &body.corner_points,
            ) {
                Ok(ids) => json_ok(&serde_json::json!({ "ids": ids, "state": st.state_dto() })),
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/joinery") => {
            let body: JoineryReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let mut st = state.lock().unwrap();
            match st.joinery(
                &body.joint_type,
                &body.host_id,
                &body.mating_id,
                body.glue_clearance.unwrap_or(0.254),
                body.depth.unwrap_or(6.35),
                body.dogbones.unwrap_or(true),
                body.bit_diameter.unwrap_or(6.35),
                body.tab_count.unwrap_or(3),
                body.contact_axis,
                &{
                    let cnc = body.cnc.unwrap_or(false);
                    crate::joinery::dovetail_opts_from_request(
                        body.variant.clone().unwrap_or_else(|| "through".into()),
                        body.angle_deg.unwrap_or(0.0),
                        body.angle.clone().unwrap_or_default(),
                        body.tail_count.or(body.tab_count).unwrap_or(4),
                        body.spacing.unwrap_or(0.0),
                        body.half_pins.unwrap_or(true),
                        cnc,
                        body.bit_diameter.unwrap_or(if cnc { 12.7 } else { 6.35 }),
                        body.rough_bit_diameter.unwrap_or(6.35),
                        body.cutter_radius.unwrap_or(0.0),
                    )
                },
                body.preview.unwrap_or(false),
            ) {
                Ok(v) => json_ok(&v),
                Err(e) => json_err(400, e),
            }
        }

        (Method::Get, "/api/artwork/fonts") => {
            json_ok(&serde_json::json!({ "fonts": crate::artwork::available_fonts() }))
        }

        (Method::Post, "/api/parts/text3d") => {
            let body: Text3DReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let mut st = state.lock().unwrap();
            match st.add_text_3d(
                body.text,
                body.height,
                body.depth,
                body.origin,
                body.u_axis,
                body.v_axis,
                body.normal,
            ) {
                Ok(id) => json_ok(&serde_json::json!({ "id": id, "state": st.state_dto() })),
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/measure/mass") => {
            let body: MassReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let st = state.lock().unwrap();
            let ids_opt = if body.part_ids.is_empty() { None } else { Some(body.part_ids.as_slice()) };
            json_ok(&st.mass_properties(ids_opt, body.density_g_cm3, body.check_interference))
        }

        (Method::Post, "/api/import/dxf") => {
            let body: TextImportReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            match dxf_svg::parse_dxf(&body.data) {
                Ok(sketches) => {
                    let segments = sketch_heal::sketches_to_segments(&sketches);
                    json_ok(&serde_json::json!({ "sketches": sketches, "segments": segments }))
                }
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/import/svg") => {
            let body: TextImportReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            match dxf_svg::parse_svg(&body.data) {
                Ok(sketches) => {
                    let segments = sketch_heal::sketches_to_segments(&sketches);
                    json_ok(&serde_json::json!({ "sketches": sketches, "segments": segments }))
                }
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/sketch/check") => {
            let body: SketchSegReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let tol = body.tolerance_mm.unwrap_or(sketch_heal::DEFAULT_TOLERANCE_MM);
            json_ok(&sketch_heal::check_segments(&body.segments, tol))
        }

        (Method::Post, "/api/sketch/heal") => {
            let body: SketchSegReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let tol = body.tolerance_mm.unwrap_or(sketch_heal::DEFAULT_TOLERANCE_MM);
            let result = sketch_heal::heal_segments(&body.segments, tol);
            let mut st = state.lock().unwrap();
            st.push_undo();
            st.record_history(
                "sketch_heal",
                "sketch_heal",
                "Heal & Check",
                serde_json::json!({ "tolerance_mm": tol, "segment_count": body.segments.len() }),
                None,
                None,
                None,
            );
            json_ok(&result)
        }

        (Method::Post, "/api/import/mesh") => {
            let body: MeshImportReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            use base64::Engine as _;
            let bytes = match base64::engine::general_purpose::STANDARD.decode(&body.data_base64) {
                Ok(b) => b,
                Err(e) => return json_err(400, format!("Invalid base64: {e}")),
            };
            let as_solid = body.as_solid.unwrap_or(true);
            let parsed = if body.name.to_ascii_lowercase().ends_with(".obj") {
                std::str::from_utf8(&bytes).map_err(|_| "OBJ file must be valid UTF-8".to_string()).and_then(mesh_io::parse_obj)
            } else {
                mesh_io::parse_stl(&bytes)
            };
            let mesh = match parsed {
                Ok(m) => m,
                Err(e) => return json_err(400, e),
            };
            let solid = if as_solid { mesh_solid::mesh_to_solid(&mesh).ok() } else { None };
            let mut st = state.lock().unwrap();
            match st.import_mesh_bytes(&bytes, &body.name) {
                Ok(id) => {
                    if let Some(solid) = solid {
                        let _ = st.apply_mesh_solid(&id, &solid);
                    }
                    json_ok(&serde_json::json!({ "id": id, "state": st.state_dto(), "solid": as_solid }))
                }
                Err(e) => json_err(400, e),
            }
        }

        (Method::Post, "/api/import/sc") => {
            let body: MeshImportReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            use base64::Engine as _;
            let bytes = match base64::engine::general_purpose::STANDARD.decode(&body.data_base64) {
                Ok(b) => b,
                Err(e) => return json_err(400, format!("Invalid base64: {e}")),
            };
            let design = sc_import::read_design(&bytes).unwrap_or_default();
            let import_name = body.name.clone();
            let mut ids = Vec::new();
            let mut names = Vec::new();
            match sc_import::import_sc(&bytes) {
                Ok(parts) => {
                    let mut body_i = 0usize;
                    for part in parts {
                        let imported = match io::import_step(&part.step, &part.name) {
                            Ok(v) => v,
                            Err(e) => return json_err(400, e),
                        };
                        let mut prepared = Vec::new();
                        for ip in imported {
                            let name = design.bodies.get(body_i).map(|b| b.name.clone()).filter(|n| !n.trim().is_empty()).unwrap_or_else(|| {
                                if part.name.trim().is_empty() { ip.name.clone() } else { part.name.clone() }
                            });
                            body_i += 1;
                            match model::tessellate_body(ip.body) {
                                Ok(ev) => prepared.push((name, ip.body_index, ev)),
                                Err(e) => return json_err(400, e),
                            }
                        }
                        let mut st = state.lock().unwrap();
                        match st.insert_imported_step_grouped(prepared, &part.step, &body.name, false) {
                            Ok(new_ids) => {
                                if let Some(color) = part.color.as_deref() {
                                    for id in &new_ids {
                                        if let Some(p) = st.project.parts.iter_mut().find(|p| p.id == *id) {
                                            p.color = color.to_string();
                                        }
                                    }
                                }
                                for id in &new_ids {
                                    if let Some(p) = st.project.parts.iter().find(|p| p.id == *id) {
                                        names.push(p.name.clone());
                                    }
                                }
                                ids.extend(new_ids);
                            }
                            Err(e) => return json_err(400, e),
                        }
                    }
                }
                Err(_) => {
                    let slices = match sc_import::cached_body_slices(&bytes) {
                        Ok(s) => s,
                        Err(e) => return json_err(400, e),
                    };
                    {
                        let mut st = state.lock().unwrap();
                        st.push_undo();
                    }
                    for (idx, slice) in slices.into_iter().enumerate() {
                        let body = match solidcraft_kernel::decode_native_body(&slice) {
                            Ok(b) => b,
                            Err(e) => return json_err(400, format!("Could not read cached SolidCraft body: {e:?}")),
                        };
                        let ev = match model::tessellate_body(body) {
                            Ok(ev) => ev,
                            Err(e) => return json_err(400, e),
                        };
                        let name = design.bodies.get(idx).map(|b| b.name.clone()).filter(|n| !n.trim().is_empty()).unwrap_or_else(|| format!("Body {}", idx + 1));
                        let mut st = state.lock().unwrap();
                        match st.insert_cached_solid(name.clone(), ev, &import_name) {
                            Ok(id) => {
                                if let Some(color) = design.bodies.get(idx).and_then(|b| sc_import::body_color_of(&bytes, &b.name)) {
                                    if let Some(p) = st.project.parts.iter_mut().find(|p| p.id == id) {
                                        p.color = color;
                                    }
                                }
                                names.push(name);
                                ids.push(id);
                            }
                            Err(e) => return json_err(400, e),
                        }
                    }
                }
            }
            let mut st = state.lock().unwrap();
            if let Some(tree) = sc_import::hierarchy_tree(&design, &ids, &names) {
                st.write_part_tree(&tree);
            } else if ids.len() > 1 {
                let parent = body.name
                    .rsplit(['/', '\\'])
                    .next()
                    .unwrap_or("Imported Part")
                    .trim_end_matches(".sc")
                    .trim_end_matches(".SC");
                st.group_parts_as_subparts(if parent.is_empty() { "Imported Part" } else { parent }, &ids);
            }
            st.mark_imported_reference(&ids, Some(import_name.clone()));
            json_ok(&serde_json::json!({ "ids": ids, "state": st.state_dto() }))
        }

        (Method::Get, "/api/export/dxf") => {
            let part_id = query_param(query, "part");
            let view = query_param(query, "view").unwrap_or_else(|| "top".into());
            let st = state.lock().unwrap();
            let segs = st.export_2d_segments(part_id.as_deref(), &view);
            let dxf = dxf_svg::export_dxf_segments(&segs);
            let label = st.project.name.clone();
            Response::from_data(dxf.into_bytes())
                .with_status_code(StatusCode(200))
                .with_header(header("Content-Type", "application/dxf"))
                .with_header(header("Content-Disposition", &format!("attachment; filename=\"{label}.dxf\"")))
        }

        (Method::Get, "/api/export/svg") => {
            let part_id = query_param(query, "part");
            let view = query_param(query, "view").unwrap_or_else(|| "top".into());
            let st = state.lock().unwrap();
            let segs = st.export_2d_segments(part_id.as_deref(), &view);
            let label = st.project.name.clone();
            let svg = dxf_svg::export_svg_segments(&segs, &label);
            Response::from_data(svg.into_bytes())
                .with_status_code(StatusCode(200))
                .with_header(header("Content-Type", "image/svg+xml"))
                .with_header(header("Content-Disposition", &format!("attachment; filename=\"{label}.svg\"")))
        }

        (Method::Get, "/api/drawing/views") => {
            let st = state.lock().unwrap();
            json_ok(&st.shop_drawing_views())
        }

        (Method::Post, "/api/params/eval") => {
            let body: ParamEvalReq = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            match params::eval_expr(&body.expr, &body.vars) {
                Ok(val) => json_ok(&serde_json::json!({ "value": val })),
                Err(e) => json_err(400, e),
            }
        }

        // Dynamic routes: /api/parts/:id/...
        (m, p) if p.starts_with("/api/parts/") => {
            let rest = &p["/api/parts/".len()..];
            let segs: Vec<&str> = rest.split('/').collect();
            match (m, segs.as_slice()) {
                (Method::Post, ["transform-batch"]) => {
                    let body: TransformBatchReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let rot = body.rotate.map(|r| RotateSpec {
                        pivot: r.pivot,
                        axis: r.axis,
                        angle_deg: r.angle_deg,
                    });
                    let mut st = state.lock().unwrap();
                    let transformed = if body.skip_undo {
                        st.transform_batch_ex(&body.ids, body.dx, body.dy, body.dz, rot.clone(), body.copy, true)
                    } else {
                        st.transform_batch(&body.ids, body.dx, body.dy, body.dz, rot.clone(), body.copy)
                    };
                    match transformed {
                        Ok(ids) => {
                            let dto = st.state_dto_for_parts(&ids);
                            if body.copy {
                                json_ok(&serde_json::json!({
                                    "ids": ids,
                                    "can_undo": dto.can_undo,
                                    "can_redo": dto.can_redo,
                                    "parts_delta": dto.parts,
                                    "history": dto.history,
                                }))
                            } else {
                                let parts_meta: Vec<serde_json::Value> = dto.parts.iter().map(|p| serde_json::json!({
                                    "id": p.id,
                                    "name": p.name,
                                    "visible": p.visible,
                                    "color": p.color,
                                    "bbox_min": p.bbox_min,
                                    "bbox_max": p.bbox_max,
                                    "faces": p.faces,
                                    "volume": p.volume,
                                    "is_reference": p.is_reference,
                                    "reference_group": p.reference_group,
                                })).collect();
                                json_ok(&serde_json::json!({
                                    "ids": ids,
                                    "can_undo": dto.can_undo,
                                    "can_redo": dto.can_redo,
                                    "transform_delta": {
                                        "ids": ids,
                                        "dx": body.dx,
                                        "dy": body.dy,
                                        "dz": body.dz,
                                        "rotate": rot,
                                    },
                                    "parts_meta": parts_meta,
                                    "history": dto.history,
                                }))
                            }
                        }
                        Err(e) => json_err(400, e),
                    }
                }
                (Method::Get, [part_id, "mesh.bin"]) => {
                    let st = state.lock().unwrap();
                    match st.part_mesh(part_id) {
                        Some(mesh) => {
                            let bytes = mesh_bin::pack_mesh(&mesh_bin::packed_from_dto(&mesh));
                            Response::from_data(bytes)
                                .with_status_code(StatusCode(200))
                                .with_header(header("Content-Type", "application/octet-stream"))
                                .with_header(header("Cache-Control", "no-store"))
                        }
                        None => json_err(404, "Part mesh not found"),
                    }
                }
                (Method::Post, ["group-import"]) => {
                    #[derive(Deserialize)]
                    struct GroupReq { ids: Vec<String>, name: String }
                    let body: GroupReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let mut st = state.lock().unwrap();
                    if body.ids.len() > 1 {
                        st.group_parts_as_subparts(&body.name, &body.ids);
                        st.mark_imported_reference(&body.ids, None);
                    }
                    json_ok(&st.state_dto())
                }
                (Method::Post, ["reference"]) => {
                    let body: ReferenceReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let mut st = state.lock().unwrap();
                    match st.set_reference(&body.ids, body.is_reference, body.reference_source) {
                        Ok(()) => {
                            let dto = st.state_dto_for_parts(&body.ids);
                            json_ok(&serde_json::json!({
                                "can_undo": dto.can_undo,
                                "can_redo": dto.can_redo,
                                "parts_delta": dto.parts,
                                "history": dto.history,
                            }))
                        }
                        Err(e) => json_err(400, e),
                    }
                }
                (Method::Post, [part_id, "convert-solid"]) => {
                    let mut st = state.lock().unwrap();
                    match st.convert_part_to_solid(part_id) {
                        Ok(()) => json_ok(&st.state_dto()),
                        Err(e) => json_err(400, e),
                    }
                }
                (Method::Post, [part_id, "artwork"]) => {
                    let body: ArtworkReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let mut st = state.lock().unwrap();
                    match st.add_artwork(
                        part_id,
                        body.label,
                        body.plane_origin,
                        body.u_axis,
                        body.v_axis,
                        body.normal,
                        body.v_angle_deg,
                        body.max_depth_mm,
                        body.line_depth_mm,
                        body.inlay_color,
                        body.items,
                    ) {
                        Ok(id) => json_ok(&serde_json::json!({ "id": id, "state": st.state_dto() })),
                        Err(e) => json_err(400, e),
                    }
                }
                (Method::Patch, [part_id]) | (Method::Post, [part_id, "meta"]) => {
                    let body: PatchPartReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let mut st = state.lock().unwrap();
                    let Some(idx) = st.project.parts.iter().position(|x| x.id == *part_id) else {
                        return json_err(404, "Part not found");
                    };
                    let mut needs_rebuild = false;
                    let mut pushed_undo = false;
                    if body.base.is_some()
                        || body.name.is_some()
                        || body.color.is_some()
                        || body.material.is_some()
                    {
                        st.push_undo();
                        pushed_undo = true;
                    }
                    if let Some(name) = body.name {
                        let trimmed = name.trim();
                        if !trimmed.is_empty() {
                            st.project.parts[idx].name = trimmed.to_string();
                        }
                    }
                    if let Some(vis) = body.visible {
                        st.project.parts[idx].visible = vis;
                    }
                    if let Some(col_opt) = body.color {
                        match col_opt {
                            Some(col) if !col.trim().is_empty() => {
                                st.project.parts[idx].color = col.trim().to_string();
                            }
                            _ => {
                                st.project.parts[idx].color =
                                    PALETTE[idx % PALETTE.len()].to_string();
                            }
                        }
                    }
                    if let Some(mat_opt) = body.material {
                        let new_mat = mat_opt.and_then(|s| {
                            let t = s.trim().to_string();
                            if t.is_empty() { None } else { Some(t) }
                        });
                        st.project.parts[idx].material = new_mat.clone();
                        let mat_label = new_mat.as_deref().unwrap_or("None");
                        let part_name = st.project.parts[idx].name.clone();
                        st.record_history(
                            "material",
                            "material",
                            &format!("Material: {} ({})", mat_label, part_name),
                            serde_json::json!({ "part_id": part_id, "material": new_mat }),
                            Some(part_id.to_string()),
                            None,
                            None,
                        );
                    }
                    let old_base = st.project.parts[idx].base.clone();
                    let base_changed = body.base.is_some();
                    if let Some(base) = body.base {
                        st.project.parts[idx].base = match base {
                            PatchBaseReq::Box { width, depth, height, origin } => PartBase::Box {
                                width,
                                depth,
                                height,
                                origin,
                            },
                            PatchBaseReq::Cylinder { diameter, height, origin } => PartBase::Cylinder {
                                diameter,
                                height,
                                origin,
                            },
                        };
                        needs_rebuild = true;
                    }
                    if needs_rebuild {
                        if let Err(e) = st.rebuild_part(part_id) {
                            if pushed_undo {
                                st.undo().ok();
                            }
                            return json_err(400, e);
                        }
                    }
                    if base_changed && needs_rebuild {
                        fn base_origin(b: &PartBase) -> Option<[f64; 3]> {
                            match b {
                                PartBase::Box { origin, .. } | PartBase::Cylinder { origin, .. } => Some(*origin),
                                _ => None,
                            }
                        }
                        let new_base = st.project.parts[idx].base.clone();
                        if let (Some(o0), Some(o1)) = (base_origin(&old_base), base_origin(&new_base)) {
                            st.note_base_origin_shift(part_id, o0, o1);
                        }
                        if let Err(e) = st.sync_replicas_from(part_id) {
                            if pushed_undo {
                                st.undo().ok();
                            }
                            return json_err(400, e);
                        }
                    }
                    json_ok(&st.state_dto())
                }

                (Method::Post, [part_id, "make_unique"]) | (Method::Post, [part_id, "make-unique"]) => {
                    let mut st = state.lock().unwrap();
                    match st.make_unique(part_id) {
                        Ok(()) => json_ok(&st.state_dto()),
                        Err(e) => json_err(400, e),
                    }
                }

                (Method::Delete, [part_id]) => {
                    let mut st = state.lock().unwrap();
                    let Some(_idx) = st.project.parts.iter().position(|x| x.id == *part_id) else {
                        return json_err(404, "Part not found");
                    };
                    match st.delete_part(part_id) {
                        Ok(()) => json_ok(&st.state_dto()),
                        Err(e) => json_err(400, e),
                    }
                }

                (Method::Get, [part_id, "history_preview"]) => {
                    // Non-destructive history rollback preview: evaluate the part with only the
                    // first `upto` feature steps, without touching the project, cache, or undo.
                    let upto = query_param(query, "upto").and_then(|v| v.parse::<usize>().ok());
                    let st = state.lock().unwrap();
                    match st.history_preview(part_id, upto) {
                        Ok(v) => json_ok(&v),
                        Err(e) => json_err(404, e),
                    }
                }

                (Method::Post, [part_id, "freeze"]) => {
                    let body: FreezeReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let mut st = state.lock().unwrap();
                    match st.set_history_enabled(part_id, body.history_enabled) {
                        Ok(()) => json_ok(&st.state_dto()),
                        Err(e) => json_err(400, e),
                    }
                }

                (Method::Post, [part_id, "push_pull"]) => {
                    let body: PushPullReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let mut st = state.lock().unwrap();
                    let op_id = st.project.alloc_id("op");
                    let op = PartOp::PushPull {
                        id: op_id,
                        face_point: body.face_point,
                        normal: body.normal,
                        distance: body.distance,
                    };
                    match st.apply_op(part_id, op) {
                        Ok(()) => {
                            let ids = st.push_pull_changed_ids(part_id);
                            let dto = st.state_dto_for_parts(&ids);
                            json_ok(&serde_json::json!({
                                "project_name": dto.project_name,
                                "can_undo": dto.can_undo,
                                "can_redo": dto.can_redo,
                                "parts_delta": dto.parts,
                                "history": dto.history,
                            }))
                        }
                        Err(e) => json_err(400, e),
                    }
                }

                // CC-68: read-only live Push/Pull preview (real B-Rep result, no undo entry)
                (Method::Post, [part_id, "push_pull_preview"]) => {
                    let body: PushPullReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let st = state.lock().unwrap();
                    match st.preview_push_pull(part_id, body.face_point, body.normal, body.distance) {
                        Ok(dto) => json_ok(&dto),
                        Err(e) => json_err(400, if e.starts_with("Push/Pull failed") { e } else { format!("Push/Pull failed: {e}") }),
                    }
                }

                (Method::Post, [part_id, "transform"]) => {
                    let body: TransformReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let rot = body.rotate.map(|r| RotateSpec {
                        pivot: r.pivot,
                        axis: r.axis,
                        angle_deg: r.angle_deg,
                    });
                    let mut st = state.lock().unwrap();
                    match st.transform_part(part_id, body.dx, body.dy, body.dz, rot, body.copy) {
                        Ok(id) => json_ok(&serde_json::json!({ "id": id, "state": st.state_dto() })),
                        Err(e) => json_err(400, e),
                    }
                }

                (Method::Post, [part_id, "cut_hole"]) => {
                    let body: CutHoleReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let mut st = state.lock().unwrap();
                    let op_id = st.project.alloc_id("op");
                    let op = PartOp::CutHole {
                        id: op_id,
                        face_point: body.face_point,
                        normal: body.normal,
                        diameter: body.diameter,
                        depth: body.depth,
                        through: body.through,
                    };
                    match st.apply_op(part_id, op) {
                        Ok(()) => json_ok(&st.state_dto()),
                        Err(e) => json_err(400, e),
                    }
                }

                // CC-72: read-only live Fillet/Chamfer preview (real B-Rep result, no undo entry)
                (Method::Post, [part_id, "fillet_preview"]) => {
                    let body: FilletPreviewReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let st = state.lock().unwrap();
                    match st.preview_fillet_chamfer(part_id, &body.mode, body.edge_points, body.all_edges, body.value) {
                        Ok(dto) => json_ok(&dto),
                        Err(e) => json_err(400, e),
                    }
                }

                (Method::Post, [part_id, "fillet"]) => {
                    let body: FilletReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let mut st = state.lock().unwrap();
                    match st.fillet_part(part_id, body.edge_points, body.all_edges, body.radius) {
                        Ok(()) => json_ok(&st.state_dto()),
                        Err(e) => json_err(400, e),
                    }
                }

                (Method::Post, [part_id, "chamfer"]) => {
                    let body: ChamferReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let mut st = state.lock().unwrap();
                    match st.chamfer_part(part_id, body.edge_points, body.all_edges, body.distance) {
                        Ok(()) => json_ok(&st.state_dto()),
                        Err(e) => json_err(400, e),
                    }
                }


                (Method::Post, [part_id, "shell"]) => {
                    let body: ShellReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let mut st = state.lock().unwrap();
                    match st.shell_part(part_id, body.open_face_points, body.thickness) {
                        Ok(()) => json_ok(&st.state_dto()),
                        Err(e) => json_err(400, e),
                    }
                }

                (Method::Post, [part_id, "hole-wizard"]) => {
                    let body: HoleWizardReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let mut st = state.lock().unwrap();
                    match st.hole_wizard(
                        part_id,
                        body.hole_type,
                        body.face_point,
                        body.normal,
                        body.diameter,
                        body.depth,
                        body.through,
                        body.cbore_dia,
                        body.cbore_depth,
                        body.csink_dia,
                        body.csink_angle,
                        body.thread_spec,
                    ) {
                        Ok(()) => json_ok(&st.state_dto()),
                        Err(e) => json_err(400, e),
                    }
                }

                (Method::Post, [part_id, "draft"]) => {
                    let body: DraftReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let mut st = state.lock().unwrap();
                    match st.draft_part(part_id, body.face_points, body.neutral_origin, body.pull_dir, body.angle_deg) {
                        Ok(()) => json_ok(&st.state_dto()),
                        Err(e) => json_err(400, e),
                    }
                }

                (Method::Post, [part_id, "face-edit"]) => {
                    let body: FaceEditReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let mut st = state.lock().unwrap();
                    match st.direct_face_edit(
                        part_id,
                        body.mode,
                        body.face_point,
                        body.face_index,
                        body.normal,
                        body.distance,
                        body.translate,
                    ) {
                        Ok(()) => json_ok(&st.state_dto()),
                        Err(e) => json_err(400, e),
                    }
                }

                (Method::Post, [part_id, "rib-emboss"]) => {
                    let body: RibEmbossReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let mut st = state.lock().unwrap();
                    match st.rib_emboss(
                        part_id,
                        body.mode,
                        body.shape,
                        body.plane_origin,
                        body.u_axis,
                        body.v_axis,
                        body.normal,
                        body.depth,
                    ) {
                        Ok(()) => json_ok(&st.state_dto()),
                        Err(e) => json_err(400, e),
                    }
                }

                (Method::Post, [part_id, "thread"]) => {
                    let body: ThreadReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let mut st = state.lock().unwrap();
                    match st.thread_part(
                        part_id,
                        body.face_point,
                        body.axis,
                        body.diameter,
                        body.pitch,
                        body.length,
                        body.internal,
                        body.modeled,
                        body.designation,
                    ) {
                        Ok(()) => json_ok(&st.state_dto()),
                        Err(e) => json_err(400, e),
                    }
                }

                (Method::Post, [part_id, "split"]) => {
                    let body: SplitReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let mut st = state.lock().unwrap();
                    match st.split_body(part_id, body.plane_origin, body.plane_normal) {
                        Ok(ids) => json_ok(&serde_json::json!({ "ids": ids, "state": st.state_dto() })),
                        Err(e) => json_err(400, e),
                    }
                }

                (Method::Post, [part_id, "scale"]) => {
                    let body: ScaleReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let mut st = state.lock().unwrap();
                    match st.scale_part(part_id, body.origin, body.factors) {
                        Ok(()) => json_ok(&st.state_dto()),
                        Err(e) => json_err(400, e),
                    }
                }

                (Method::Post, [part_id, "cut_pocket"]) => {
                    let body: CutPocketReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let mut st = state.lock().unwrap();
                    let op_id = st.project.alloc_id("op");
                    let op = PartOp::CutPocket {
                        id: op_id,
                        face_point: body.face_point,
                        normal: body.normal,
                        width: body.width,
                        height: body.height,
                        depth: body.depth,
                        through: body.through,
                    };
                    match st.apply_op(part_id, op) {
                        Ok(()) => json_ok(&st.state_dto()),
                        Err(e) => json_err(400, e),
                    }
                }

                (Method::Patch, [part_id, "steps", step_id]) => {
                    let body: PatchStepReq = match read_json(req) {
                        Ok(v) => v,
                        Err(e) => return json_err(400, e),
                    };
                    let mut st = state.lock().unwrap();
                    let Some(pidx) = st.project.parts.iter().position(|x| x.id == *part_id) else {
                        return json_err(404, "Part not found");
                    };
                    let Some(sidx) = st.project.parts[pidx].steps.iter().position(|s| s.id() == *step_id) else {
                        return json_err(404, "Step not found");
                    };
                    st.push_undo();
                    match &mut st.project.parts[pidx].steps[sidx] {
                        PartOp::PushPull { distance, .. } => {
                            if let Some(d) = body.distance {
                                *distance = d;
                            }
                        }
                        PartOp::SketchExtrude { distance, through, .. } => {
                            if let Some(d) = body.distance {
                                *distance = d;
                            }
                            if let Some(t) = body.through {
                                *through = t;
                            }
                        }
                        PartOp::CutHole { diameter, depth, through, .. } => {
                            if let Some(v) = body.diameter {
                                *diameter = v;
                            }
                            if let Some(v) = body.depth {
                                *depth = v;
                            }
                            if let Some(v) = body.through {
                                *through = v;
                            }
                        }
                        PartOp::CutPocket { width, height, depth, through, .. } => {
                            if let Some(v) = body.width {
                                *width = v;
                            }
                            if let Some(v) = body.height {
                                *height = v;
                            }
                            if let Some(v) = body.depth {
                                *depth = v;
                            }
                            if let Some(v) = body.through {
                                *through = v;
                            }
                        }
                        PartOp::Transform { .. } | PartOp::Scale { .. } | PartOp::Shell { .. } | PartOp::HoleWizard { .. } | PartOp::Draft { .. } | PartOp::DirectFaceEdit { .. } | PartOp::Mirror { .. } | PartOp::Thread { .. } | PartOp::RibEmboss { .. } | PartOp::Joinery { .. } | PartOp::Artwork { .. } | PartOp::PolyPipe { .. } | PartOp::Boolean { .. } | PartOp::Woodwork { .. } | PartOp::Split { .. } => {}
                        PartOp::Fillet { radius, .. } => {
                            if let Some(v) = body.radius {
                                *radius = v;
                            }
                        }
                        PartOp::Chamfer { distance, .. } => {
                            if let Some(v) = body.distance {
                                *distance = v;
                            }
                        }
                    }
                    if let Err(e) = st.rebuild_part(part_id) {
                        st.undo().ok();
                        return json_err(400, e);
                    }
                    if let Err(e) = st.sync_replicas_from(part_id) {
                        st.undo().ok();
                        return json_err(400, e);
                    }
                    json_ok(&st.state_dto())
                }

                (Method::Get, [part_id, "steps", step_id, "delete_preview"]) => {
                    let st = state.lock().unwrap();
                    match st.preview_delete_step(part_id, step_id) {
                        Ok(v) => json_ok(&v),
                        Err(e) => json_err(400, e),
                    }
                }

                (Method::Delete, [part_id, "steps", step_id]) => {
                    let drop_failing = query_param(query, "drop_failing").as_deref() == Some("1");
                    let mut st = state.lock().unwrap();
                    if drop_failing {
                        match st.delete_step_smart(part_id, step_id, true) {
                            Ok(dropped) => json_ok(&serde_json::json!({
                                "state": st.state_dto(),
                                "dropped_steps": dropped,
                            })),
                            Err(e) => json_err(400, e),
                        }
                    } else {
                        match st.delete_step(part_id, step_id) {
                            Ok(()) => json_ok(&st.state_dto()),
                            Err(e) => json_err(400, e),
                        }
                    }
                }

                _ => json_err(404, "Not found"),
            }
        }

        _ => json_err(404, "Not found"),
    }
}

fn default_web_dir() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.join("web"));
        }
    }
    candidates.push(PathBuf::from("web"));
    candidates.into_iter().find(|p| p.is_dir())
}

fn main() {
    let mut cfg = parse_args();
    if cfg.web_dir.is_none() {
        cfg.web_dir = default_web_dir();
    }
    let addr = format!("127.0.0.1:{}", cfg.port);
    let url = format!("http://{addr}");

    let server = Arc::new(Server::http(&addr).unwrap_or_else(|e| {
        eprintln!("Failed to bind {addr}: {e}");
        std::process::exit(1);
    }));

    let sessions: Arc<Mutex<std::collections::HashMap<String, Arc<Mutex<AppState>>>>> = Arc::new(Mutex::new(std::collections::HashMap::new()));
    println!("ChipCAD v{} listening on {url}", env!("CARGO_PKG_VERSION"));
    if let Some(dir) = &cfg.web_dir {
        println!("Serving frontend from {}", dir.display());
    }
    if cfg.open_browser {
        open_url(&url);
    }

    // Concurrent request workers. Heavy import parsing happens inside the worker,
    // so File → Open and UI polling stay responsive while another request imports.
    let cfg = Arc::new(cfg);
    for req in server.incoming_requests() {
        let sessions = Arc::clone(&sessions);
        let cfg = Arc::clone(&cfg);
        std::thread::spawn(move || {
            let mut req = req;
            let sid = session_id_from_request(&req);
            projects::activate_session(&sid);
            let state = {
                let mut map = sessions.lock().unwrap();
                map.entry(sid.clone()).or_insert_with(|| Arc::new(Mutex::new(AppState::new()))).clone()
            };
            let mut resp = handle_request(&mut req, &state, &cfg.web_dir);
            projects::persist_session();
            if let Ok(header) = tiny_http::Header::from_bytes(&b"Set-Cookie"[..], format!("chipcad_session={sid}; Path=/; SameSite=Lax").as_bytes()) {
                resp.add_header(header);
            }
            let _ = req.respond(resp);
        });
    }
}

#[cfg(test)]
mod web_history_wheel_tests {
    const STYLE: &str = include_str!("../web/style.css");
    const HISTORY: &str = include_str!("../web/history.js");
    const APP: &str = include_str!("../web/app.js");
    const WALK: &str = include_str!("../web/build-walkthrough.js");

    #[test]
    fn jog_drums_are_half_as_thick() {
        assert!(STYLE.contains(".cc170-jog { position: relative; width: 18px;"));
        assert!(STYLE.contains(".cc170-wheel { position: fixed; z-index: 34; width: 28px;"));
        assert!(APP.contains("const v = any ? '36px' : '0px';"));
        assert!(WALK.contains("const v = (active || hwOn) ? '36px' : '0px';"));
    }

    #[test]
    fn history_wheel_scrub_is_hover_only() {
        assert!(!HISTORY.contains("closest('#hist-section')"));
        assert!(!HISTORY.contains("roll the wheel over Part Steps to scrub history"));
        assert!(APP.contains("root.addEventListener('wheel'"));
        assert!(HISTORY.contains("Mouse-wheel history scrubbing lives only on the docked History Wheel"));
    }

    #[test]
    fn arrow_keys_step_history_off_the_wheel() {
        assert!(HISTORY.contains("e.key !== 'ArrowUp' && e.key !== 'ArrowDown'"));
        assert!(HISTORY.contains("pointerOverHistoryWheel()"));
        assert!(HISTORY.contains("arrowsOwnedByTool"));
        assert!(APP.contains("arrowsOwnedByTool:"));
        assert!(HISTORY.contains("stepHistoryLogical(e.key === 'ArrowUp' ? -1 : 1)"));
    }

    #[test]
    fn part_steps_sort_is_display_only_and_persisted() {
        assert!(HISTORY.contains("chipcad.histStepsOrder"));
        assert!(HISTORY.contains("stepsOrder === 'desc' ? logical.slice().reverse() : logical"));
        assert!(HISTORY.contains("Independent of Part Steps display order"));
        assert!(APP.contains("id=\"hist-sort-toggle\""));
    }
}
