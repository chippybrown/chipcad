mod io;
mod model;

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
            "--help" | "-h" => {
                println!("ChipCAD v0.1.3");
                println!("Usage: chipcad [--port <PORT>] [--no-open] [--web-dir <DIR>]");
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

fn header(name: &str, value: &str) -> Header {
    Header::from_bytes(name.as_bytes(), value.as_bytes()).unwrap()
}

fn json_ok<T: serde::Serialize>(val: &T) -> Response<std::io::Cursor<Vec<u8>>> {
    let body = serde_json::to_vec(val).unwrap_or_else(|_| b"{}".to_vec());
    Response::from_data(body)
        .with_status_code(StatusCode(200))
        .with_header(header("Content-Type", "application/json; charset=utf-8"))
        .with_header(header("Cache-Control", "no-store"))
}

fn json_err(status: u16, msg: impl Into<String>) -> Response<std::io::Cursor<Vec<u8>>> {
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

fn read_json<T: for<'de> Deserialize<'de>>(req: &mut Request) -> Result<T, String> {
    let bytes = read_body_bytes(req)?;
    serde_json::from_slice(&bytes).map_err(|e| format!("Invalid JSON: {e}"))
}

fn query_param<'a>(query: &'a str, key: &str) -> Option<String> {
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
        } else if bytes[i] == b'+' {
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
    let (rel, mime, embedded) = match path {
        "/" | "/index.html" => ("index.html", "text/html; charset=utf-8", EMBED_INDEX),
        "/style.css" => ("style.css", "text/css; charset=utf-8", EMBED_STYLE),
        "/app.js" => ("app.js", "application/javascript; charset=utf-8", EMBED_APP),
        "/vendor/three.module.min.js" => (
            "vendor/three.module.min.js",
            "application/javascript; charset=utf-8",
            EMBED_THREE,
        ),
        "/vendor/OrbitControls.js" => (
            "vendor/OrbitControls.js",
            "application/javascript; charset=utf-8",
            EMBED_ORBIT,
        ),
        _ => return None,
    };

    let bytes = if let Some(dir) = web_dir {
        fs::read(dir.join(rel)).unwrap_or_else(|_| embedded.as_bytes().to_vec())
    } else {
        embedded.as_bytes().to_vec()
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

#[derive(Deserialize)]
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

fn handle_request(
    req: &mut Request,
    state: &Arc<Mutex<AppState>>,
    web_dir: &Option<PathBuf>,
) -> Response<std::io::Cursor<Vec<u8>>> {
    let raw_url = req.url().to_string();
    let (path, query) = match raw_url.split_once('?') {
        Some((p, q)) => (p, q),
        None => (raw_url.as_str(), ""),
    };
    let method = req.method().clone();

    if method == Method::Get {
        if let Some(resp) = serve_static(path, web_dir) {
            return resp;
        }
    }

    match (method, path) {
        (Method::Get, "/api/health") => {
            json_ok(&serde_json::json!({ "ok": true, "app": "chipcad", "version": "0.1.3" }))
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

        (Method::Get, "/api/state") => {
            let st = state.lock().unwrap();
            json_ok(&st.state_dto())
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
            let mut st = state.lock().unwrap();
            match st.import_step(&step_text, &filename) {
                Ok(ids) => json_ok(&serde_json::json!({ "ids": ids, "state": st.state_dto() })),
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
            let bytes = serde_json::to_vec_pretty(&st.project).unwrap_or_else(|_| b"{}".to_vec());
            let name = st.project.name.clone();
            Response::from_data(bytes)
                .with_status_code(StatusCode(200))
                .with_header(header("Content-Type", "application/json; charset=utf-8"))
                .with_header(header("Content-Disposition", &format!("attachment; filename=\"{name}.chipcad.json\"")))
        }

        (Method::Post, "/api/project/load") => {
            let proj: Project = match read_json(req) {
                Ok(v) => v,
                Err(e) => return json_err(400, e),
            };
            let mut st = state.lock().unwrap();
            st.push_undo();
            st.project = proj;
            st.rebuild_all();
            json_ok(&st.state_dto())
        }

        // Dynamic routes: /api/parts/:id/...
        (m, p) if p.starts_with("/api/parts/") => {
            let rest = &p["/api/parts/".len()..];
            let segs: Vec<&str> = rest.split('/').collect();
            match (m, segs.as_slice()) {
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
                        st.project.parts[idx].material = mat_opt.and_then(|s| {
                            let t = s.trim().to_string();
                            if t.is_empty() { None } else { Some(t) }
                        });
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
                        Ok(()) => json_ok(&st.state_dto()),
                        Err(e) => json_err(400, e),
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
                        PartOp::Transform { .. } | PartOp::Scale { .. } => {}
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

                (Method::Delete, [part_id, "steps", step_id]) => {
                    let mut st = state.lock().unwrap();
                    match st.delete_step(part_id, step_id) {
                        Ok(()) => json_ok(&st.state_dto()),
                        Err(e) => json_err(400, e),
                    }
                }

                _ => json_err(404, "Not found"),
            }
        }

        _ => json_err(404, "Not found"),
    }
}

fn main() {
    let cfg = parse_args();
    let addr = format!("127.0.0.1:{}", cfg.port);
    let url = format!("http://{addr}");

    let server = Server::http(&addr).unwrap_or_else(|e| {
        eprintln!("Failed to bind {addr}: {e}");
        std::process::exit(1);
    });

    let state = Arc::new(Mutex::new(AppState::new()));
    println!("ChipCAD v0.1.1 listening on {url}");
    if let Some(dir) = &cfg.web_dir {
        println!("Serving frontend from {}", dir.display());
    }
    if cfg.open_browser {
        open_url(&url);
    }

    for mut req in server.incoming_requests() {
        let resp = handle_request(&mut req, &state, &cfg.web_dir);
        let _ = req.respond(resp);
    }
}
