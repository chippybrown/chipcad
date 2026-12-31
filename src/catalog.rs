//! ChipCAD Catalog & External Import Hub backend:
//! - McMaster-Carr part lookup & STEP/STL fetch (with graceful browser-download fallback)
//! - Thingiverse / Printables / direct CAD URL lookup, search & import
//! - Onshape REST API v6 STEP & STL export (with local API key storage)
//! - SketchUp (.skp) & COLLADA (.dae) import endpoint (/api/import/skp)

use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use tiny_http::{Method, Request, Response};

use crate::model::{AppState, Part, PartBase};
use crate::projects::{config_dir, quiet_command};
use crate::skp;

const MAX_DOWNLOAD_BYTES: usize = 50 * 1024 * 1024; // 50 MB safety cap
const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

#[derive(Serialize, Deserialize, Default, Clone)]
struct CatalogSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    onshape_access_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    onshape_secret_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    thingiverse_token: Option<String>,
}

fn catalog_settings_path() -> PathBuf {
    config_dir().join("catalog.json")
}

fn load_catalog_settings() -> CatalogSettings {
    fs::read(catalog_settings_path())
        .ok()
        .and_then(|b| serde_json::from_slice::<CatalogSettings>(&b).ok())
        .unwrap_or_default()
}

fn save_catalog_settings(s: &CatalogSettings) -> Result<(), String> {
    let dir = config_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let bytes = serde_json::to_vec_pretty(s).map_err(|e| e.to_string())?;
    fs::write(catalog_settings_path(), bytes)
        .map_err(|e| format!("Could not write catalog settings: {e}"))
}

fn mask_key(opt: &Option<String>) -> String {
    match opt.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) if s.len() > 8 => format!("{}...{}", &s[..4], &s[s.len() - 4..]),
        Some(_) => "****".into(),
        None => String::new(),
    }
}

struct CurlResp {
    status: u16,
    body: Vec<u8>,
}

/// Run curl with optional headers, method, JSON body, and Basic Auth (passed via stdin config
/// so credentials never appear in process arguments).
fn run_curl(
    method: &str,
    url: &str,
    headers: &[(&str, &str)],
    json_body: Option<&str>,
    basic_auth: Option<(&str, &str)>,
    timeout_secs: u32,
) -> Result<CurlResp, String> {
    let marker = b"\n__CHIPCAD_HTTP_STATUS__:";
    let mut args: Vec<String> = vec![
        "-sS".into(),
        "-L".into(),
        "--max-time".into(),
        timeout_secs.to_string(),
        "--max-filesize".into(),
        MAX_DOWNLOAD_BYTES.to_string(),
        "-A".into(),
        BROWSER_UA.into(),
        "-X".into(),
        method.into(),
        "-w".into(),
        "\n__CHIPCAD_HTTP_STATUS__:%{http_code}".into(),
    ];
    for (k, v) in headers {
        args.push("-H".into());
        args.push(format!("{k}: {v}"));
    }
    if let Some(body) = json_body {
        args.push("-H".into());
        args.push("Content-Type: application/json".into());
        args.push("--data-raw".into());
        args.push(body.into());
    }
    if basic_auth.is_some() {
        args.push("--config".into());
        args.push("-".into());
    }
    args.push(url.into());

    let mut cmd = quiet_command("curl");
    cmd.args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if basic_auth.is_some() {
        cmd.stdin(Stdio::piped());
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Could not invoke curl: {e}"))?;

    if let Some((user, pass)) = basic_auth {
        if let Some(mut stdin) = child.stdin.take() {
            let safe_u = user.replace('\\', "\\\\").replace('"', "\\\"");
            let safe_p = pass.replace('\\', "\\\\").replace('"', "\\\"");
            let _ = writeln!(stdin, "user = \"{safe_u}:{safe_p}\"");
        }
    }

    let out = child
        .wait_with_output()
        .map_err(|e| format!("Network request failed: {e}"))?;

    if !out.status.success() && out.stdout.is_empty() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            "Network request failed (curl exited with error).".into()
        } else {
            format!("Network request failed: {err}")
        });
    }

    let raw = out.stdout;
    if let Some(idx) = raw.windows(marker.len()).rposition(|w| w == marker) {
        let status_str = String::from_utf8_lossy(&raw[idx + marker.len()..]);
        let status = status_str.trim().parse::<u16>().unwrap_or(0);
        Ok(CurlResp {
            status,
            body: raw[..idx].to_vec(),
        })
    } else {
        Ok(CurlResp { status: 0, body: raw })
    }
}

fn looks_like_html(bytes: &[u8]) -> bool {
    let head = &bytes[..bytes.len().min(512)];
    if let Ok(s) = std::str::from_utf8(head) {
        let l = s.trim_start().to_ascii_lowercase();
        l.starts_with("<!doctype html") || l.starts_with("<html") || l.contains("<head>")
    } else {
        false
    }
}

fn looks_like_step(bytes: &[u8]) -> bool {
    let head = &bytes[..bytes.len().min(512)];
    if let Ok(s) = std::str::from_utf8(head) {
        s.contains("ISO-10303-21")
    } else {
        false
    }
}

pub fn normalize_mcmaster_part(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Extract from URL like https://www.mcmaster.com/91251A194/ or .../catalog/...
    let candidate = if trimmed.contains("mcmaster.com") {
        trimmed
            .split('/')
            .rev()
            .find(|seg| {
                let s = seg.split(['?', '#']).next().unwrap_or("");
                s.len() >= 4
                    && s.len() <= 16
                    && s.chars().all(|c| c.is_ascii_alphanumeric())
                    && s.chars().any(|c| c.is_ascii_digit())
            })
            .unwrap_or("")
            .split(['?', '#'])
            .next()
            .unwrap_or("")
    } else {
        trimmed
    };
    let cleaned: String = candidate
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_uppercase();
    if cleaned.len() >= 4 && cleaned.len() <= 16 && cleaned.chars().any(|c| c.is_ascii_digit()) {
        Some(cleaned)
    } else {
        None
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OnshapeTarget {
    pub host: String,
    pub did: String,
    pub wvm: String,   // "w", "v", or "m"
    pub wvmid: String,
    pub eid: String,
}

pub fn parse_onshape_url(raw: &str) -> Option<OnshapeTarget> {
    let s = raw.trim();
    let without_scheme = s
        .strip_prefix("https://")
        .or_else(|| s.strip_prefix("http://"))
        .unwrap_or(s);
    let (host, rest) = without_scheme.split_once('/')?;
    if !host.to_ascii_lowercase().contains("onshape.com") {
        return None;
    }
    let path_only = rest.split(['?', '#']).next().unwrap_or(rest);
    let segs: Vec<&str> = path_only.split('/').filter(|x| !x.is_empty()).collect();
    // Expect: documents / <did> / (w|v|m) / <wvmid> / e / <eid>
    let doc_idx = segs.iter().position(|&x| x == "documents")?;
    if doc_idx + 5 >= segs.len() {
        return None;
    }
    let did = segs[doc_idx + 1];
    let wvm = segs[doc_idx + 2];
    let wvmid = segs[doc_idx + 3];
    let e_kw = segs[doc_idx + 4];
    let eid = segs[doc_idx + 5];
    if !matches!(wvm, "w" | "v" | "m") || e_kw != "e" {
        return None;
    }
    if did.len() < 8 || wvmid.len() < 8 || eid.len() < 8 {
        return None;
    }
    Some(OnshapeTarget {
        host: format!("https://{host}"),
        did: did.to_string(),
        wvm: wvm.to_string(),
        wvmid: wvmid.to_string(),
        eid: eid.to_string(),
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MakerInput {
    Thingiverse(String),
    Printables(String),
    DirectFile(String),
    Search(String),
}

pub fn parse_maker_input(raw: &str) -> MakerInput {
    let s = raw.trim();
    let lower = s.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        let path_part = lower.split(['?', '#']).next().unwrap_or(&lower);
        if path_part.ends_with(".stl")
            || path_part.ends_with(".3mf")
            || path_part.ends_with(".step")
            || path_part.ends_with(".stp")
            || path_part.ends_with(".obj")
            || path_part.ends_with(".skp")
            || path_part.ends_with(".dae")
        {
            return MakerInput::DirectFile(s.to_string());
        }
        if lower.contains("thingiverse.com") {
            if let Some(pos) = lower.find("thing:") {
                let digits: String = s[pos + 6..].chars().take_while(|c| c.is_ascii_digit()).collect();
                if !digits.is_empty() {
                    return MakerInput::Thingiverse(digits);
                }
            }
            if let Some(pos) = lower.find("/thing/") {
                let digits: String = s[pos + 7..].chars().take_while(|c| c.is_ascii_digit()).collect();
                if !digits.is_empty() {
                    return MakerInput::Thingiverse(digits);
                }
            }
        }
        if lower.contains("printables.com/model/") {
            if let Some(pos) = lower.find("/model/") {
                let digits: String = s[pos + 7..].chars().take_while(|c| c.is_ascii_digit()).collect();
                if !digits.is_empty() {
                    return MakerInput::Printables(digits);
                }
            }
        }
    }
    if let Some(rest) = lower.strip_prefix("thing:") {
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if !digits.is_empty() {
            return MakerInput::Thingiverse(digits);
        }
    }
    if !s.is_empty() && s.len() >= 4 && s.len() <= 10 && s.chars().all(|c| c.is_ascii_digit()) {
        return MakerInput::Thingiverse(s.to_string());
    }
    MakerInput::Search(s.to_string())
}

fn url_encode_simple(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            b' ' => out.push_str("%20"),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn add_skp_mesh_to_state(state: &mut AppState, bytes: &[u8], filename: &str) -> Result<(String, skp::SkpImportResult), String> {
    let res = skp::parse_skp_or_dae(bytes, filename)?;
    let stem = filename
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("SketchUp Model")
        .trim_end_matches(".skp")
        .trim_end_matches(".SKP")
        .trim_end_matches(".dae")
        .trim_end_matches(".DAE");
    let fallback_name = if stem.is_empty() {
        "SketchUp Model".to_string()
    } else {
        stem.to_string()
    };

    state.push_undo();

    let mut key_to_part_id = std::collections::HashMap::new();
    let mut key_to_group_id = std::collections::HashMap::new();
    let mut first_id = None;
    let mut imported = 0usize;

    for part in &res.parts {
        let id = state.project.alloc_id("part");
        if first_id.is_none() {
            first_id = Some(id.clone());
        }
        let name = if part.name.trim().is_empty() || part.name == "Model" {
            fallback_name.clone()
        } else {
            part.name.clone()
        };
        state.project.parts.push(Part {
            id: id.clone(),
            name: name.clone(),
            visible: part.visible,
            color: part.color.clone(),
            material: None,
            history_enabled: true,
            base: PartBase::Mesh {
                positions: part.mesh.positions.clone(),
                normals: part.mesh.normals.clone(),
                indices: part.mesh.indices.clone(),
                source_name: name,
            },
            steps: Vec::new(),
            replica_group: None,
            replica_pose: None,
            layer: Some(part.layer.clone()),
        });
        state.rebuild_part(&id)?;
        key_to_part_id.insert(part.key.clone(), id);
        imported += 1;
    }

    if imported == 0 {
        return Err("The SketchUp file contained no importable parts.".into());
    }

    merge_skp_hierarchy(state, &res, &key_to_part_id, &mut key_to_group_id);
    let id = first_id.unwrap();
    state.record_history(
        "import_skp",
        "mesh",
        format!("Import {fallback_name}"),
        serde_json::json!({ "filename": fallback_name, "part_count": imported }),
        Some(id.clone()),
        None,
        None,
    );
    Ok((id, res))
}

fn merge_skp_hierarchy(
    state: &mut AppState,
    res: &skp::SkpImportResult,
    key_to_part_id: &std::collections::HashMap<String, String>,
    key_to_group_id: &mut std::collections::HashMap<String, String>,
) {
    let mut meta = state
        .project
        .scene_meta
        .clone()
        .unwrap_or_else(|| serde_json::json!({}));
    if !meta.is_object() {
        meta = serde_json::json!({});
    }
    let obj = meta.as_object_mut().unwrap();

    let mut hier = obj
        .get("partHierarchy")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({
            "parents": {},
            "assemblies": [],
            "collapsed": {},
            "hidden": {}
        }));
    if !hier.is_object() {
        hier = serde_json::json!({
            "parents": {},
            "assemblies": [],
            "collapsed": {},
            "hidden": {}
        });
    }
    let hier_obj = hier.as_object_mut().unwrap();
    if !hier_obj.get("parents").map(|v| v.is_object()).unwrap_or(false) {
        hier_obj.insert("parents".into(), serde_json::json!({}));
    }
    if !hier_obj.get("assemblies").map(|v| v.is_array()).unwrap_or(false) {
        hier_obj.insert("assemblies".into(), serde_json::json!([]));
    }
    if !hier_obj.get("hidden").map(|v| v.is_object()).unwrap_or(false) {
        hier_obj.insert("hidden".into(), serde_json::json!({}));
    }

    for group in &res.groups {
        let id = state.project.alloc_id("part");
        key_to_group_id.insert(group.key.clone(), id);
    }

    {
        let assemblies = hier_obj.get_mut("assemblies").unwrap().as_array_mut().unwrap();
        for group in &res.groups {
            let id = key_to_group_id.get(&group.key).unwrap();
            assemblies.push(serde_json::json!({
                "id": id,
                "name": group.name,
                "parentId": serde_json::Value::Null,
                "layer": group.layer,
            }));
        }
    }

    let resolve_parent = |parent_key: &Option<String>| -> Option<String> {
        let key = parent_key.as_ref()?;
        if let Some(gid) = key_to_group_id.get(key) {
            Some(format!("a:{gid}"))
        } else if let Some(pid) = key_to_part_id.get(key) {
            Some(format!("p:{pid}"))
        } else {
            None
        }
    };

    {
        let parents = hier_obj
            .get_mut("parents")
            .unwrap()
            .as_object_mut()
            .unwrap();
        for group in &res.groups {
            let id = key_to_group_id.get(&group.key).unwrap();
            if let Some(parent) = resolve_parent(&group.parent_key) {
                parents.insert(format!("a:{id}"), serde_json::Value::String(parent));
            }
        }
        for part in &res.parts {
            if let Some(pid) = key_to_part_id.get(&part.key) {
                if let Some(parent) = resolve_parent(&part.parent_key) {
                    parents.insert(format!("p:{pid}"), serde_json::Value::String(parent));
                }
            }
        }
    }
    {
        let hidden = hier_obj
            .get_mut("hidden")
            .unwrap()
            .as_object_mut()
            .unwrap();
        for group in &res.groups {
            if !group.visible {
                let id = key_to_group_id.get(&group.key).unwrap();
                hidden.insert(format!("a:{id}"), serde_json::Value::Bool(true));
            }
        }
    }
    {
        let parents = hier_obj
            .get("parents")
            .unwrap()
            .as_object()
            .unwrap()
            .clone();
        let assemblies = hier_obj
            .get_mut("assemblies")
            .unwrap()
            .as_array_mut()
            .unwrap();
        for asm in assemblies.iter_mut() {
            if let Some(id) = asm.get("id").and_then(|v| v.as_str()) {
                if let Some(parent) = parents.get(&format!("a:{id}")).and_then(|v| v.as_str()) {
                    asm["parentId"] = serde_json::Value::String(parent.to_string());
                }
            }
        }
    }

    obj.insert("partHierarchy".into(), hier);
    merge_skp_layers(obj, res, key_to_part_id, key_to_group_id);
    state.project.scene_meta = Some(meta);
}

fn is_default_skp_tag(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    lower.is_empty()
        || lower == "0"
        || lower == "layer0"
        || lower == "layer 0"
        || lower == "untagged"
        || lower == "default"
}

fn ensure_skp_layer(
    items: &mut Vec<serde_json::Value>,
    name_to_id: &mut std::collections::HashMap<String, String>,
    name: &str,
    visible: bool,
    color: &str,
) -> String {
    const DEFAULT_ID: &str = "layer_default";
    if is_default_skp_tag(name) {
        return DEFAULT_ID.to_string();
    }
    let key = name.trim().to_ascii_lowercase();
    if let Some(id) = name_to_id.get(&key) {
        return id.clone();
    }
    let mut n = 1usize;
    let id = loop {
        let candidate = format!("ly_skp_{n}");
        if !items.iter().any(|l| l.get("id").and_then(|v| v.as_str()) == Some(candidate.as_str())) {
            break candidate;
        }
        n += 1;
    };
    items.push(serde_json::json!({
        "id": id,
        "name": name.trim(),
        "color": if color.is_empty() { "#94a3b8" } else { color },
        "visible": visible,
    }));
    name_to_id.insert(key, id.clone());
    id
}

fn merge_skp_layers(
    obj: &mut serde_json::Map<String, serde_json::Value>,
    res: &skp::SkpImportResult,
    key_to_part_id: &std::collections::HashMap<String, String>,
    key_to_group_id: &std::collections::HashMap<String, String>,
) {
    const DEFAULT_ID: &str = "layer_default";
    let mut items = Vec::new();
    let mut active = DEFAULT_ID.to_string();
    let mut assign_parts = serde_json::Map::new();
    let mut assign_subparts = serde_json::Map::new();
    let mut assign_faces = serde_json::Map::new();

    if let Some(existing) = obj.get("layers") {
        if let Some(arr) = existing.as_array() {
            for layer in arr {
                if let Some(name) = layer.get("name").and_then(|v| v.as_str()) {
                    items.push(serde_json::json!({
                        "id": layer.get("id").and_then(|v| v.as_str()).unwrap_or(name),
                        "name": name,
                        "color": layer.get("color").and_then(|v| v.as_str()).unwrap_or("#94a3b8"),
                        "visible": layer.get("visible").and_then(|v| v.as_bool()).unwrap_or(true),
                    }));
                }
            }
        } else if let Some(map) = existing.as_object() {
            if let Some(arr) = map.get("items").and_then(|v| v.as_array()) {
                items = arr.clone();
            }
            if let Some(a) = map.get("active").and_then(|v| v.as_str()) {
                active = a.to_string();
            }
            if let Some(assign) = map.get("assign").and_then(|v| v.as_object()) {
                if let Some(parts) = assign.get("parts").and_then(|v| v.as_object()) {
                    assign_parts = parts.clone();
                }
                if let Some(subparts) = assign.get("subparts").and_then(|v| v.as_object()) {
                    assign_subparts = subparts.clone();
                }
                if let Some(faces) = assign.get("faces").and_then(|v| v.as_object()) {
                    assign_faces = faces.clone();
                }
            }
        }
    }
    if !items.iter().any(|l| l.get("id").and_then(|v| v.as_str()) == Some(DEFAULT_ID)) {
        items.insert(0, serde_json::json!({
            "id": DEFAULT_ID,
            "name": "Default",
            "color": "#94a3b8",
            "visible": true,
        }));
    }

    let mut name_to_id = std::collections::HashMap::new();
    for item in &items {
        if let (Some(id), Some(name)) = (
            item.get("id").and_then(|v| v.as_str()),
            item.get("name").and_then(|v| v.as_str()),
        ) {
            name_to_id.insert(name.to_ascii_lowercase(), id.to_string());
        }
    }

    for layer in &res.layers {
        ensure_skp_layer(&mut items, &mut name_to_id, &layer.name, layer.visible, &layer.color);
    }
    for part in &res.parts {
        let layer_id = ensure_skp_layer(&mut items, &mut name_to_id, &part.layer, true, "");
        if let Some(pid) = key_to_part_id.get(&part.key) {
            assign_parts.insert(pid.clone(), serde_json::Value::String(layer_id));
        }
    }
    for group in &res.groups {
        let layer_id = ensure_skp_layer(&mut items, &mut name_to_id, &group.layer, group.visible, "");
        if let Some(gid) = key_to_group_id.get(&group.key) {
            assign_subparts.insert(gid.clone(), serde_json::Value::String(layer_id));
        }
    }

    obj.insert(
        "layers".into(),
        serde_json::json!({
            "items": items,
            "active": active,
            "assign": {
                "parts": assign_parts,
                "subparts": assign_subparts,
                "faces": assign_faces,
            }
        }),
    );
}

#[derive(Deserialize)]
struct SkpImportReq {
    name: String,
    data_base64: String,
}

#[derive(Deserialize)]
struct CatalogSettingsReq {
    #[serde(default)]
    onshape_access_key: Option<String>,
    #[serde(default)]
    onshape_secret_key: Option<String>,
    #[serde(default)]
    thingiverse_token: Option<String>,
    #[serde(default)]
    clear_onshape: bool,
    #[serde(default)]
    clear_thingiverse: bool,
}

#[derive(Deserialize)]
struct McMasterFetchReq {
    part_number: String,
}

#[derive(Deserialize)]
struct MakerLookupReq {
    input: String,
}

#[derive(Deserialize)]
struct MakerSearchReq {
    query: String,
    #[serde(default)]
    source: Option<String>,
}

#[derive(Deserialize)]
struct MakerImportReq {
    url: String,
    #[serde(default)]
    name: Option<String>,
}

#[derive(Deserialize)]
struct OnshapeExportReq {
    url: String,
    #[serde(default)]
    format: Option<String>,
    #[serde(default)]
    access_key: Option<String>,
    #[serde(default)]
    secret_key: Option<String>,
}

/// Handle all /api/catalog/* and /api/import/skp routes.
pub fn handle(
    req: &mut Request,
    method: &Method,
    path: &str,
    state: &Mutex<AppState>,
) -> Option<Response<std::io::Cursor<Vec<u8>>>> {
    match (method, path) {
        (Method::Post, "/api/import/skp") => {
            let body: SkpImportReq = match crate::read_json(req) {
                Ok(v) => v,
                Err(e) => return Some(crate::json_err(400, e)),
            };
            let bytes = match base64::engine::general_purpose::STANDARD.decode(&body.data_base64) {
                Ok(b) => b,
                Err(e) => return Some(crate::json_err(400, format!("Invalid base64: {e}"))),
            };
            let mut st = state.lock().unwrap();
            match add_skp_mesh_to_state(&mut st, &bytes, &body.name) {
                Ok((id, info)) => Some(crate::json_ok(&serde_json::json!({
                    "id": id,
                    "part_ids": st.project.parts.iter().filter(|p| p.layer.is_some()).map(|p| p.id.clone()).collect::<Vec<_>>(),
                    "part_count": info.parts.len(),
                    "state": st.state_dto(),
                    "info": {
                        "format": info.format,
                        "version": info.version,
                        "face_count": info.face_count,
                        "triangle_count": info.triangle_count,
                        "part_count": info.parts.len(),
                        "layer_count": info.layers.len(),
                        "tags": info.tags,
                    }
                }))),
                Err(e) => Some(crate::json_err(400, e)),
            }
        }

        (Method::Get, "/api/catalog/settings") => {
            let s = load_catalog_settings();
            Some(crate::json_ok(&serde_json::json!({
                "onshape_access_key": s.onshape_access_key.clone().unwrap_or_default(),
                "has_onshape_secret": s.onshape_secret_key.as_deref().map(|v| !v.trim().is_empty()).unwrap_or(false),
                "onshape_secret_masked": mask_key(&s.onshape_secret_key),
                "has_thingiverse_token": s.thingiverse_token.as_deref().map(|v| !v.trim().is_empty()).unwrap_or(false),
                "thingiverse_token_masked": mask_key(&s.thingiverse_token),
            })))
        }

        (Method::Post, "/api/catalog/settings") => {
            let body: CatalogSettingsReq = match crate::read_json(req) {
                Ok(v) => v,
                Err(e) => return Some(crate::json_err(400, e)),
            };
            let mut s = load_catalog_settings();
            if body.clear_onshape {
                s.onshape_access_key = None;
                s.onshape_secret_key = None;
            } else {
                if let Some(ak) = body.onshape_access_key {
                    let t = ak.trim().to_string();
                    s.onshape_access_key = if t.is_empty() { None } else { Some(t) };
                }
                if let Some(sk) = body.onshape_secret_key {
                    let t = sk.trim().to_string();
                    if !t.is_empty() {
                        s.onshape_secret_key = Some(t);
                    }
                }
            }
            if body.clear_thingiverse {
                s.thingiverse_token = None;
            } else if let Some(tok) = body.thingiverse_token {
                let t = tok.trim().to_string();
                if !t.is_empty() {
                    s.thingiverse_token = Some(t);
                }
            }
            if let Err(e) = save_catalog_settings(&s) {
                return Some(crate::json_err(500, e));
            }
            Some(crate::json_ok(&serde_json::json!({
                "ok": true,
                "onshape_access_key": s.onshape_access_key.clone().unwrap_or_default(),
                "has_onshape_secret": s.onshape_secret_key.as_deref().map(|v| !v.trim().is_empty()).unwrap_or(false),
                "onshape_secret_masked": mask_key(&s.onshape_secret_key),
                "has_thingiverse_token": s.thingiverse_token.as_deref().map(|v| !v.trim().is_empty()).unwrap_or(false),
                "thingiverse_token_masked": mask_key(&s.thingiverse_token),
            })))
        }

        (Method::Post, "/api/catalog/mcmaster/fetch") => {
            let body: McMasterFetchReq = match crate::read_json(req) {
                Ok(v) => v,
                Err(e) => return Some(crate::json_err(400, e)),
            };
            let Some(pn) = normalize_mcmaster_part(&body.part_number) else {
                return Some(crate::json_err(
                    400,
                    "Enter a valid McMaster-Carr part number (for example 91251A194) or paste a mcmaster.com part link.",
                ));
            };
            let part_url = format!("https://www.mcmaster.com/{pn}/");

            // Attempt direct STEP fetch from known McMaster CAD URL patterns (short timeout).
            let candidate_urls = [
                format!("https://www.mcmaster.com/mvD/Library/STEP/{pn}.STEP"),
                format!("https://www.mcmaster.com/cad/{pn}.STEP"),
            ];
            for url in &candidate_urls {
                if let Ok(resp) = run_curl(
                    "GET",
                    url,
                    &[("Referer", &part_url), ("Accept", "*/*")],
                    None,
                    None,
                    8,
                ) {
                    if resp.status == 200 && !resp.body.is_empty() && !looks_like_html(&resp.body) {
                        if looks_like_step(&resp.body) {
                            if let Ok(step_text) = String::from_utf8(resp.body) {
                                let mut st = state.lock().unwrap();
                                match st.import_step(&step_text, &format!("McMaster-{pn}.step")) {
                                    Ok(ids) => {
                                        return Some(crate::json_ok(&serde_json::json!({
                                            "ok": true,
                                            "imported": true,
                                            "part_number": pn,
                                            "ids": ids,
                                            "state": st.state_dto(),
                                        })));
                                    }
                                    Err(e) => return Some(crate::json_err(400, e)),
                                }
                            }
                        }
                    }
                }
            }

            // Graceful fallback: McMaster-Carr requires an interactive browser session to download STEP.
            Some(crate::json_ok(&serde_json::json!({
                "ok": true,
                "imported": false,
                "blocked": true,
                "part_number": pn,
                "part_url": part_url,
                "message": format!("McMaster-Carr requires downloading the 3-D STEP file from your browser for part {pn}. Click 'Open Part Page' below, select 3-D STEP → Save, then drop the downloaded file into the dropzone below to import it immediately."),
            })))
        }

        (Method::Post, "/api/catalog/maker/lookup") => {
            let body: MakerLookupReq = match crate::read_json(req) {
                Ok(v) => v,
                Err(e) => return Some(crate::json_err(400, e)),
            };
            let settings = load_catalog_settings();
            match parse_maker_input(&body.input) {
                MakerInput::DirectFile(url) => {
                    let fname = url
                        .split(['?', '#'])
                        .next()
                        .unwrap_or(&url)
                        .rsplit('/')
                        .next()
                        .unwrap_or("model.stl")
                        .to_string();
                    let ext = fname.rsplit('.').next().unwrap_or("stl").to_ascii_lowercase();
                    Some(crate::json_ok(&serde_json::json!({
                        "ok": true,
                        "source": "direct",
                        "title": fname,
                        "files": [{ "name": fname, "url": url, "format": ext }],
                    })))
                }
                MakerInput::Thingiverse(id) => {
                    let page_url = format!("https://www.thingiverse.com/thing:{id}");
                    if let Some(tok) = settings.thingiverse_token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                        let auth = format!("Bearer {tok}");
                        let files_url = format!("https://api.thingiverse.com/things/{id}/files");
                        let meta_url = format!("https://api.thingiverse.com/things/{id}");
                        let title = run_curl("GET", &meta_url, &[("Authorization", &auth)], None, None, 10)
                            .ok()
                            .filter(|r| r.status == 200)
                            .and_then(|r| serde_json::from_slice::<serde_json::Value>(&r.body).ok())
                            .and_then(|v| v.get("name").and_then(|n| n.as_str()).map(|s| s.to_string()))
                            .unwrap_or_else(|| format!("Thing #{id}"));
                        if let Ok(resp) = run_curl("GET", &files_url, &[("Authorization", &auth)], None, None, 12) {
                            if resp.status == 200 {
                                if let Ok(arr) = serde_json::from_slice::<Vec<serde_json::Value>>(&resp.body) {
                                    let files: Vec<serde_json::Value> = arr
                                        .into_iter()
                                        .filter_map(|f| {
                                            let name = f.get("name")?.as_str()?.to_string();
                                            let lower = name.to_ascii_lowercase();
                                            if !(lower.ends_with(".stl") || lower.ends_with(".3mf") || lower.ends_with(".step") || lower.ends_with(".stp") || lower.ends_with(".obj")) {
                                                return None;
                                            }
                                            let url = f.get("direct_url").or_else(|| f.get("download_url")).or_else(|| f.get("public_url"))?.as_str()?.to_string();
                                            let size = f.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
                                            let fmt = lower.rsplit('.').next().unwrap_or("stl").to_string();
                                            Some(serde_json::json!({ "name": name, "url": url, "size": size, "format": fmt }))
                                        })
                                        .collect();
                                    return Some(crate::json_ok(&serde_json::json!({
                                        "ok": true,
                                        "source": "thingiverse",
                                        "id": id,
                                        "title": title,
                                        "page_url": page_url,
                                        "files": files,
                                    })));
                                }
                            }
                        }
                    }
                    // No token or token failed: fetch public title from Thingiverse page and offer 1-click open + dropzone
                    let mut title = format!("Thingiverse #{id}");
                    if let Ok(resp) = run_curl("GET", &page_url, &[], None, None, 8) {
                        if resp.status == 200 {
                            let html = String::from_utf8_lossy(&resp.body);
                            if let Some(s) = html.find("<title>") {
                                if let Some(e) = html[s + 7..].find("</title>") {
                                    let t = html[s + 7..s + 7 + e].trim().replace(" - Thingiverse", "");
                                    if !t.is_empty() {
                                        title = t;
                                    }
                                }
                            }
                        }
                    }
                    Some(crate::json_ok(&serde_json::json!({
                        "ok": true,
                        "source": "thingiverse",
                        "id": id,
                        "title": title,
                        "page_url": format!("{page_url}/files"),
                        "blocked": true,
                        "files": [],
                        "message": "Save a free Thingiverse API token below for 1-click direct file import, or open the Thing Files page and drop the downloaded STL/3MF right below.",
                    })))
                }
                MakerInput::Printables(id) => {
                    let page_url = format!("https://www.printables.com/model/{id}/files");
                    let gql = serde_json::json!({
                        "query": "query Print($id: ID!) { print(id: $id) { id name stls { id name fileSize } } }",
                        "variables": { "id": id }
                    });
                    if let Ok(resp) = run_curl("POST", "https://api.printables.com/graphql/", &[], Some(&gql.to_string()), None, 8) {
                        if resp.status == 200 && !looks_like_html(&resp.body) {
                            if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&resp.body) {
                                if let Some(print) = v.pointer("/data/print") {
                                    let title = print.get("name").and_then(|n| n.as_str()).unwrap_or("Printables Model").to_string();
                                    let files: Vec<serde_json::Value> = print
                                        .get("stls")
                                        .and_then(|s| s.as_array())
                                        .map(|arr| {
                                            arr.iter()
                                                .filter_map(|f| {
                                                    let name = f.get("name")?.as_str()?.to_string();
                                                    let size = f.get("fileSize").and_then(|x| x.as_u64()).unwrap_or(0);
                                                    Some(serde_json::json!({ "name": name, "size": size, "page_url": page_url }))
                                                })
                                                .collect()
                                        })
                                        .unwrap_or_default();
                                    return Some(crate::json_ok(&serde_json::json!({
                                        "ok": true,
                                        "source": "printables",
                                        "id": id,
                                        "title": title,
                                        "page_url": page_url,
                                        "files": files,
                                        "blocked": true,
                                        "message": "Open Printables Files to download the STL/3MF/STEP, then drop it directly into ChipCAD below.",
                                    })));
                                }
                            }
                        }
                    }
                    Some(crate::json_ok(&serde_json::json!({
                        "ok": true,
                        "source": "printables",
                        "id": id,
                        "title": format!("Printables Model #{id}"),
                        "page_url": page_url,
                        "blocked": true,
                        "files": [],
                        "message": "Printables protects automated server downloads with Cloudflare. Click Open Printables Files below, download the STL/3MF/STEP, and drop it into the dropzone to import immediately.",
                    })))
                }
                MakerInput::Search(q) => {
                    let enc = url_encode_simple(&q);
                    Some(crate::json_ok(&serde_json::json!({
                        "ok": true,
                        "source": "search",
                        "query": q,
                        "thingiverse_search_url": format!("https://www.thingiverse.com/search?q={enc}&type=things"),
                        "printables_search_url": format!("https://www.printables.com/search/models?q={enc}"),
                        "files": [],
                    })))
                }
            }
        }

        (Method::Post, "/api/catalog/maker/search") => {
            let body: MakerSearchReq = match crate::read_json(req) {
                Ok(v) => v,
                Err(e) => return Some(crate::json_err(400, e)),
            };
            let q = body.query.trim();
            if q.is_empty() {
                return Some(crate::json_err(400, "Enter a search keyword."));
            }
            let enc = url_encode_simple(q);
            let source = body.source.as_deref().unwrap_or("thingiverse");
            let settings = load_catalog_settings();

            if source == "thingiverse" {
                if let Some(tok) = settings.thingiverse_token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    let auth = format!("Bearer {tok}");
                    let url = format!("https://api.thingiverse.com/search/{enc}?type=things&per_page=12");
                    if let Ok(resp) = run_curl("GET", &url, &[("Authorization", &auth)], None, None, 10) {
                        if resp.status == 200 {
                            if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&resp.body) {
                                let hits: Vec<serde_json::Value> = v
                                    .get("hits")
                                    .and_then(|h| h.as_array())
                                    .map(|arr| {
                                        arr.iter()
                                            .filter_map(|item| {
                                                let id = item.get("id")?.as_u64()?;
                                                let name = item.get("name")?.as_str()?.to_string();
                                                let thumb = item.get("thumbnail").and_then(|t| t.as_str()).unwrap_or("").to_string();
                                                let creator = item.pointer("/creator/name").and_then(|c| c.as_str()).unwrap_or("").to_string();
                                                Some(serde_json::json!({
                                                    "id": id.to_string(),
                                                    "source": "thingiverse",
                                                    "name": name,
                                                    "creator": creator,
                                                    "thumbnail": thumb,
                                                    "url": format!("https://www.thingiverse.com/thing:{id}"),
                                                }))
                                            })
                                            .collect()
                                    })
                                    .unwrap_or_default();
                                return Some(crate::json_ok(&serde_json::json!({
                                    "ok": true,
                                    "source": "thingiverse",
                                    "items": hits,
                                    "search_url": format!("https://www.thingiverse.com/search?q={enc}&type=things"),
                                })));
                            }
                        }
                    }
                }
            }

            Some(crate::json_ok(&serde_json::json!({
                "ok": true,
                "source": source,
                "items": [],
                "blocked": true,
                "thingiverse_search_url": format!("https://www.thingiverse.com/search?q={enc}&type=things"),
                "printables_search_url": format!("https://www.printables.com/search/models?q={enc}"),
                "message": "Browse results directly on Thingiverse or Printables (or add a Thingiverse API token for live in-app search), then paste the model URL or drop the downloaded STL/3MF/STEP right here.",
            })))
        }

        (Method::Post, "/api/catalog/maker/import") => {
            let body: MakerImportReq = match crate::read_json(req) {
                Ok(v) => v,
                Err(e) => return Some(crate::json_err(400, e)),
            };
            let url = body.url.trim();
            if !(url.starts_with("https://") || url.starts_with("http://")) {
                return Some(crate::json_err(400, "URL must start with https:// or http://"));
            }
            let settings = load_catalog_settings();
            let mut hdrs: Vec<(&str, &str)> = Vec::new();
            let auth_header;
            if url.contains("api.thingiverse.com") {
                if let Some(tok) = settings.thingiverse_token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    auth_header = format!("Bearer {tok}");
                    hdrs.push(("Authorization", &auth_header));
                }
            }
            let resp = match run_curl("GET", url, &hdrs, None, None, 25) {
                Ok(r) => r,
                Err(e) => return Some(crate::json_err(502, e)),
            };
            if resp.status != 200 || resp.body.is_empty() {
                return Some(crate::json_err(
                    502,
                    format!("Remote host returned HTTP {} for that file URL.", resp.status),
                ));
            }
            if looks_like_html(&resp.body) {
                return Some(crate::json_err(
                    400,
                    "That URL returned an HTML webpage instead of a 3D file. Download the STL/3MF/STEP in your browser and drop it into ChipCAD.",
                ));
            }

            let filename = body
                .name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| {
                    url.split(['?', '#'])
                        .next()
                        .unwrap_or("imported.stl")
                        .rsplit('/')
                        .next()
                        .unwrap_or("imported.stl")
                        .to_string()
                });
            let lower = filename.to_ascii_lowercase();

            if lower.ends_with(".3mf") {
                let b64 = base64::engine::general_purpose::STANDARD.encode(&resp.body);
                return Some(crate::json_ok(&serde_json::json!({
                    "ok": true,
                    "format": "3mf",
                    "name": filename,
                    "data_base64": b64,
                })));
            }
            if lower.ends_with(".step") || lower.ends_with(".stp") || looks_like_step(&resp.body) {
                let step_text = match String::from_utf8(resp.body) {
                    Ok(t) => t,
                    Err(_) => return Some(crate::json_err(400, "Downloaded STEP file was not valid UTF-8.")),
                };
                let mut st = state.lock().unwrap();
                return match st.import_step(&step_text, &filename) {
                    Ok(ids) => Some(crate::json_ok(&serde_json::json!({
                        "ok": true,
                        "format": "step",
                        "ids": ids,
                        "state": st.state_dto(),
                    }))),
                    Err(e) => Some(crate::json_err(400, e)),
                };
            }
            if lower.ends_with(".skp") || lower.ends_with(".dae") {
                let mut st = state.lock().unwrap();
                return match add_skp_mesh_to_state(&mut st, &resp.body, &filename) {
                    Ok((id, info)) => Some(crate::json_ok(&serde_json::json!({
                        "ok": true,
                        "format": info.format,
                        "id": id,
                        "state": st.state_dto(),
                    }))),
                    Err(e) => Some(crate::json_err(400, e)),
                };
            }
            // STL / OBJ mesh
            let mut st = state.lock().unwrap();
            match st.import_mesh_bytes(&resp.body, &filename) {
                Ok(id) => Some(crate::json_ok(&serde_json::json!({
                    "ok": true,
                    "format": if lower.ends_with(".obj") { "obj" } else { "stl" },
                    "id": id,
                    "state": st.state_dto(),
                }))),
                Err(e) => Some(crate::json_err(400, e)),
            }
        }

        (Method::Post, "/api/catalog/onshape/export") => {
            let body: OnshapeExportReq = match crate::read_json(req) {
                Ok(v) => v,
                Err(e) => return Some(crate::json_err(400, e)),
            };
            let Some(target) = parse_onshape_url(&body.url) else {
                return Some(crate::json_err(
                    400,
                    "Paste a full Onshape document URL such as https://cad.onshape.com/documents/<did>/w/<wid>/e/<eid>",
                ));
            };

            let settings = load_catalog_settings();
            let ak = body
                .access_key
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .or(settings.onshape_access_key);
            let sk = body
                .secret_key
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .or(settings.onshape_secret_key);

            let (Some(ak), Some(sk)) = (ak, sk) else {
                return Some(crate::json_ok(&serde_json::json!({
                    "ok": false,
                    "needs_keys": true,
                    "parsed": {
                        "did": target.did,
                        "wvm": target.wvm,
                        "wvmid": target.wvmid,
                        "eid": target.eid,
                    },
                    "doc_url": format!("{}/documents/{}/{}/{}/e/{}", target.host, target.did, target.wvm, target.wvmid, target.eid),
                    "message": "Onshape's API requires your free personal API Access Key and Secret Key (from dev-portal.onshape.com/keys). Or open the document in Onshape, right-click the tab → Export → STEP, and drop it below.",
                })));
            };

            let fmt = body.format.as_deref().unwrap_or("step").to_ascii_lowercase();
            let auth = Some((ak.as_str(), sk.as_str()));

            if fmt == "stl" {
                let stl_url = format!(
                    "{}/api/v6/partstudios/d/{}/{}/{}/e/{}/stl?units=millimeter&mode=binary",
                    target.host, target.did, target.wvm, target.wvmid, target.eid
                );
                let resp = match run_curl("GET", &stl_url, &[("Accept", "application/octet-stream")], None, auth, 30) {
                    Ok(r) => r,
                    Err(e) => return Some(crate::json_err(502, e)),
                };
                if resp.status == 401 || resp.status == 403 {
                    return Some(crate::json_err(401, "Onshape rejected those API keys or you don't have export permission on this document."));
                }
                if resp.status != 200 || resp.body.is_empty() || looks_like_html(&resp.body) {
                    return Some(crate::json_err(502, format!("Onshape STL export failed (HTTP {}). Make sure the URL points to a Part Studio tab.", resp.status)));
                }
                let mut st = state.lock().unwrap();
                let fname = format!("Onshape-{}.stl", &target.eid[..target.eid.len().min(8)]);
                return match st.import_mesh_bytes(&resp.body, &fname) {
                    Ok(id) => Some(crate::json_ok(&serde_json::json!({
                        "ok": true,
                        "format": "stl",
                        "id": id,
                        "state": st.state_dto(),
                    }))),
                    Err(e) => Some(crate::json_err(400, e)),
                };
            }

            // STEP export via Onshape v6 Translations API (works for Part Studios)
            let trans_url = format!(
                "{}/api/v6/partstudios/d/{}/{}/{}/e/{}/translations",
                target.host, target.did, target.wvm, target.wvmid, target.eid
            );
            let payload = serde_json::json!({
                "formatName": "STEP",
                "storeInDocument": false,
                "flattenAssemblies": false,
            })
            .to_string();
            let start_resp = match run_curl("POST", &trans_url, &[("Accept", "application/json")], Some(&payload), auth, 20) {
                Ok(r) => r,
                Err(e) => return Some(crate::json_err(502, e)),
            };
            if start_resp.status == 401 || start_resp.status == 403 {
                return Some(crate::json_err(401, "Onshape rejected those API keys or you don't have export permission on this document."));
            }
            if start_resp.status < 200 || start_resp.status >= 300 {
                return Some(crate::json_err(
                    502,
                    format!("Onshape STEP translation could not start (HTTP {}). Verify the URL points to a Part Studio.", start_resp.status),
                ));
            }
            let start_json: serde_json::Value = match serde_json::from_slice(&start_resp.body) {
                Ok(v) => v,
                Err(_) => return Some(crate::json_err(502, "Unexpected response from Onshape translations API.")),
            };
            let tid = match start_json.get("id").and_then(|v| v.as_str()) {
                Some(id) => id.to_string(),
                None => return Some(crate::json_err(502, "Onshape did not return a translation job ID.")),
            };

            let poll_url = format!("{}/api/v6/translations/{tid}", target.host);
            let mut ext_data_id: Option<String> = None;
            for _ in 0..20 {
                thread::sleep(Duration::from_millis(1000));
                if let Ok(pr) = run_curl("GET", &poll_url, &[("Accept", "application/json")], None, auth, 10) {
                    if let Ok(pv) = serde_json::from_slice::<serde_json::Value>(&pr.body) {
                        let st_str = pv.get("requestState").and_then(|s| s.as_str()).unwrap_or("");
                        if st_str == "DONE" {
                            ext_data_id = pv
                                .get("resultExternalDataIds")
                                .and_then(|a| a.as_array())
                                .and_then(|a| a.first())
                                .and_then(|s| s.as_str())
                                .map(ToString::to_string);
                            break;
                        } else if st_str == "FAILED" {
                            let reason = pv.get("failureReason").and_then(|s| s.as_str()).unwrap_or("Translation failed");
                            return Some(crate::json_err(502, format!("Onshape STEP export failed: {reason}")));
                        }
                    }
                }
            }

            let Some(edid) = ext_data_id else {
                return Some(crate::json_err(504, "Onshape STEP translation timed out. Try again or use STL format."));
            };

            let dl_url = format!("{}/api/v6/documents/d/{}/externaldata/{edid}", target.host, target.did);
            let dl_resp = match run_curl("GET", &dl_url, &[("Accept", "application/octet-stream")], None, auth, 30) {
                Ok(r) => r,
                Err(e) => return Some(crate::json_err(502, e)),
            };
            if dl_resp.status != 200 || !looks_like_step(&dl_resp.body) {
                return Some(crate::json_err(502, "Downloaded Onshape translation was not a valid STEP file."));
            }
            let step_text = match String::from_utf8(dl_resp.body) {
                Ok(t) => t,
                Err(_) => return Some(crate::json_err(502, "Onshape STEP file was not valid UTF-8.")),
            };
            let mut st = state.lock().unwrap();
            let fname = format!("Onshape-{}.step", &target.eid[..target.eid.len().min(8)]);
            match st.import_step(&step_text, &fname) {
                Ok(ids) => Some(crate::json_ok(&serde_json::json!({
                    "ok": true,
                    "format": "step",
                    "ids": ids,
                    "state": st.state_dto(),
                }))),
                Err(e) => Some(crate::json_err(400, e)),
            }
        }

        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_normalize_mcmaster_part() {
        assert_eq!(normalize_mcmaster_part("91251a194"), Some("91251A194".into()));
        assert_eq!(
            normalize_mcmaster_part("https://www.mcmaster.com/91251A194/"),
            Some("91251A194".into())
        );
        assert_eq!(normalize_mcmaster_part("   "), None);
    }

    #[test]
    fn test_parse_onshape_url() {
        let u = "https://cad.onshape.com/documents/0123456789abcdef01234567/w/fedcba9876543210fedcba98/e/11223344556677889900aabb";
        let t = parse_onshape_url(u).expect("valid Onshape URL");
        assert_eq!(t.host, "https://cad.onshape.com");
        assert_eq!(t.wvm, "w");
        assert_eq!(t.did, "0123456789abcdef01234567");
        assert_eq!(t.eid, "11223344556677889900aabb");
        assert!(parse_onshape_url("https://example.com/foo").is_none());
    }

    #[test]
    fn test_parse_maker_input() {
        assert_eq!(
            parse_maker_input("https://www.thingiverse.com/thing:2810666"),
            MakerInput::Thingiverse("2810666".into())
        );
        assert_eq!(
            parse_maker_input("thing:123456"),
            MakerInput::Thingiverse("123456".into())
        );
        assert_eq!(
            parse_maker_input("https://www.printables.com/model/98765-cabinet-hinge"),
            MakerInput::Printables("98765".into())
        );
        assert_eq!(
            parse_maker_input("https://example.com/parts/bracket.step"),
            MakerInput::DirectFile("https://example.com/parts/bracket.step".into())
        );
    }

    #[test]
    fn sketchup_import_creates_parts_subparts_and_layers() {
        let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("testdata/skp/nesting_2017.skp");
        let bytes = std::fs::read(&path).expect("nesting fixture");
        let mut state = crate::model::AppState::new();
        let (_id, info) = add_skp_mesh_to_state(&mut state, &bytes, "nesting_2017.skp")
            .expect("nested SketchUp model should import");
        assert!(!state.project.parts.is_empty());
        assert!(state.project.parts.iter().all(|p| p.layer.is_some()));
        let meta = state.project.scene_meta.as_ref().expect("scene meta");
        let layers = meta.get("layers").expect("layers");
        let items = layers.get("items").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        assert!(!items.is_empty(), "imported tags should become Layers");
        let assigned = layers
            .get("assign")
            .and_then(|v| v.get("parts"))
            .and_then(|v| v.as_object())
            .map(|m| !m.is_empty())
            .unwrap_or(false);
        assert!(assigned, "imported parts should be assigned to Layers");
        if !info.groups.is_empty() {
            let hier = meta.get("partHierarchy").expect("hierarchy");
            let assemblies = hier.get("assemblies").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            assert!(!assemblies.is_empty(), "groups should appear as Parts with Subparts");
        }
    }
}
