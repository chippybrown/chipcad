//! Local project and part catalog ("My Library").

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use tiny_http::{Method, Request, Response};

use crate::mesh_bin::PackedMesh;
use crate::model::AppState;
use crate::thumbs;
use crate::versions;

const EXTS: &[&str] = &[
    "chipcad", "sc", "skp", "step", "stp", "stl", "3mf", "dxf",
];

const SKIP_DIRS: &[&str] = &[
    "windows", "program files", "program files (x86)", "programdata", "appdata",
    "node_modules", ".git", "target", "$recycle.bin", "system volume information",
    "recovery", "perflogs", ".cache", ".npm", ".cargo", ".rustup", "dist", "build",
    "__pycache__", ".svn", ".hg", "library", "applications",
];

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
struct LibraryStore {
    #[serde(default)]
    folders: Vec<String>,
    #[serde(default)]
    starred: Vec<String>,
    #[serde(default)]
    scan_disk: bool,
}

#[derive(Clone, Serialize, Deserialize)]
struct LibraryItem {
    path: String,
    name: String,
    ext: String,
    folder: String,
    bytes: u64,
    modified_ms: u64,
    starred: bool,
    #[serde(default)]
    version: Option<u32>,
    #[serde(default)]
    version_base: Option<String>,
    #[serde(default)]
    version_count: Option<usize>,
    #[serde(default)]
    version_badge: Option<String>,
    #[serde(default)]
    versions: Vec<LibraryVersion>,
}

#[derive(Clone, Serialize, Deserialize)]
struct LibraryVersion {
    path: String,
    name: String,
    version: u32,
    modified_ms: u64,
}

fn store_path() -> PathBuf {
    thumbs::config_dir().join("library.json")
}

fn index_path() -> PathBuf {
    thumbs::config_dir().join("library-index.json")
}

fn load_store() -> LibraryStore {
    let path = store_path();
    let mut store = fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<LibraryStore>(&s).ok())
        .unwrap_or_default();
    if store.folders.is_empty() {
        store.folders = default_folders();
    }
    store
}

fn save_store(store: &LibraryStore) {
    let path = store_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(store) {
        let _ = fs::write(path, text);
    }
}

fn documents_dir() -> PathBuf {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    let docs = home.join("Documents");
    if docs.is_dir() { docs } else { home }
}

fn default_folders() -> Vec<String> {
    let docs = documents_dir();
    let mut out = Vec::new();
    for rel in ["ChipCAD", "SolidCraft/My Projects"] {
        let p = docs.join(rel);
        if p.is_dir() {
            out.push(p.to_string_lossy().into_owned());
        }
    }
    if out.is_empty() {
        out.push(docs.to_string_lossy().into_owned());
    }
    out
}

fn skip_dir_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with('.') || SKIP_DIRS.iter().any(|s| lower == *s)
}

fn wanted(path: &Path) -> bool {
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    if name.ends_with(".chipcad.json") || name.ends_with(".chipcam") || name.ends_with(".chipcam.json") {
        return true;
    }
    if name.ends_with(".json") {
        return false;
    }
    path.extension()
        .and_then(|s| s.to_str())
        .map(|ext| EXTS.iter().any(|want| ext.eq_ignore_ascii_case(want)))
        .unwrap_or(false)
}

fn scan_folder(root: &Path, starred: &[String], out: &mut Vec<LibraryItem>, depth: u8, max_depth: u8) {
    if depth > max_depth || out.len() > 8000 {
        return;
    }
    let Ok(entries) = fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if skip_dir_name(name) { continue; }
            if crate::fusion_import::is_fusion_export(&path) {
                let meta = entry.metadata().ok();
                let modified_ms = meta
                    .as_ref()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                let path_s = path.to_string_lossy().into_owned();
                out.push(LibraryItem {
                    ext: "fusion".into(),
                    folder: path.parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|| root.to_string_lossy().into_owned()),
                    bytes: meta.map(|m| m.len()).unwrap_or(0),
                    modified_ms,
                    starred: starred.iter().any(|s| s == &path_s),
                    version: None,
                    version_base: None,
                    version_count: None,
                    version_badge: None,
                    versions: Vec::new(),
                    name: name.to_string(),
                    path: path_s,
                });
                continue;
            }
            scan_folder(&path, starred, out, depth + 1, max_depth);
            continue;
        }
        if !wanted(&path) { continue; }
        let meta = entry.metadata().ok();
        let modified_ms = meta
            .as_ref()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let path_s = path.to_string_lossy().into_owned();
        let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
        let parsed = versions::parse_version_name(&name);
        out.push(LibraryItem {
            ext: path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase(),
            folder: path.parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|| root.to_string_lossy().into_owned()),
            bytes: meta.map(|m| m.len()).unwrap_or(0),
            modified_ms,
            starred: starred.iter().any(|s| s == &path_s),
            version: parsed.as_ref().map(|(_, n)| *n),
            version_base: parsed.as_ref().map(|(b, _)| b.clone()),
            version_count: None,
            version_badge: parsed.as_ref().map(|(_, n)| format!("v{n}")),
            versions: Vec::new(),
            name,
            path: path_s,
        });
    }
}

fn stack_versions(items: Vec<LibraryItem>) -> Vec<LibraryItem> {
    use std::collections::HashMap;
    let mut groups: HashMap<(String, String, String), Vec<LibraryItem>> = HashMap::new();
    let mut singles = Vec::new();
    for item in items {
        if let (Some(base), Some(_)) = (item.version_base.clone(), item.version) {
            groups.entry((item.folder.clone(), base, item.ext.clone())).or_default().push(item);
        } else {
            singles.push(item);
        }
    }
    for ((_folder, _base, _ext), mut vers) in groups {
        vers.sort_by(|a, b| b.version.cmp(&a.version).then(b.modified_ms.cmp(&a.modified_ms)));
        let count = vers.len();
        let history: Vec<LibraryVersion> = vers.iter().map(|v| LibraryVersion {
            path: v.path.clone(),
            name: v.name.clone(),
            version: v.version.unwrap_or(0),
            modified_ms: v.modified_ms,
        }).collect();
        let mut latest = vers.remove(0);
        latest.version_count = Some(count);
        latest.version_badge = latest.version.map(|n| versions::version_badge(n, count));
        latest.versions = history;
        singles.push(latest);
    }
    singles.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
    singles
}

fn scan_all(store: &LibraryStore) -> Vec<LibraryItem> {
    let mut items = Vec::new();
    for folder in &store.folders {
        scan_folder(Path::new(folder), &store.starred, &mut items, 0, 6);
    }
    if store.scan_disk {
        if let Ok(cached) = fs::read_to_string(index_path()) {
            if let Ok(extra) = serde_json::from_str::<Vec<LibraryItem>>(&cached) {
                for item in extra {
                    if !items.iter().any(|i| i.path == item.path) {
                        items.push(item);
                    }
                }
            }
        }
    }
    stack_versions(items)
}

fn disk_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from);
    if let Some(h) = home {
        roots.push(h.join("Documents"));
        roots.push(h.join("Desktop"));
        roots.push(h.join("Downloads"));
        roots.push(h);
    }
    #[cfg(windows)]
    {
        for letter in b'C'..=b'Z' {
            let p = PathBuf::from(format!("{}:\\", letter as char));
            if p.is_dir() {
                roots.push(p);
            }
        }
    }
    roots.into_iter().filter(|p| p.is_dir()).collect()
}

fn run_disk_index(starred: &[String]) -> Vec<LibraryItem> {
    let mut items = Vec::new();
    for root in disk_roots() {
        scan_folder(&root, starred, &mut items, 0, 8);
    }
    items.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
    if let Some(parent) = index_path().parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string(&items) {
        let _ = fs::write(index_path(), text);
    }
    items
}

fn folder_tree(items: &[LibraryItem]) -> Vec<serde_json::Value> {
    use std::collections::BTreeMap;
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for item in items {
        *counts.entry(item.folder.clone()).or_insert(0) += 1;
    }
    counts
        .into_iter()
        .map(|(folder, count)| serde_json::json!({ "folder": folder, "count": count }))
        .collect()
}

fn meshes_from_path(path: &Path) -> Result<Vec<PackedMesh>, String> {
    if crate::fusion_import::is_fusion_export(path) {
        let mut state = AppState::new();
        crate::fusion_import::import_fusion_export(&mut state, path)?;
        let dto = state.state_dto();
        return Ok(dto.parts.iter().filter_map(|p| p.mesh.as_ref().map(crate::mesh_bin::packed_from_dto)).collect());
    }
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    let name_l = path.file_name().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    let mut state = AppState::new();
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("preview").to_string();
    if name_l.ends_with(".chipcad.json") || ext == "chipcad" || (ext == "json" && name_l.ends_with(".chipcad.json")) {
        let proj = crate::mesh_bin::parse_project_json(&bytes).or_else(|_| {
            crate::samples::parse_project_bytes(&bytes)
        })?;
        state.project = proj;
        state.rebuild_all();
    } else {
        match ext.as_str() {
            "stl" | "obj" => { state.import_mesh_bytes(&bytes, &name)?; }
            "step" | "stp" => {
                let text = String::from_utf8_lossy(&bytes);
                state.import_step(&text, &name)?;
            }
            "sc" => {
                let parts = crate::sc_import::import_sc(&bytes)?;
                for part in parts.into_iter().take(8) {
                    let imported = crate::io::import_step(&part.step, &part.name)?;
                    for ip in imported {
                        let ev = crate::model::tessellate_body(ip.body)?;
                        state.insert_cached_solid(part.name.clone(), ev, &name)?;
                    }
                }
            }
            "skp" => {
                let parsed = crate::skp::parse_skp_or_dae(&bytes, &name)?;
                for part in parsed.parts.into_iter() {
                    if part.mesh.indices.len() < 3 { continue; }
                    let ev = crate::model::EvaluatedPart {
                        body: None,
                        volume: part.mesh.volume,
                        surface_area: part.mesh.area,
                        centroid: [0.0; 3],
                        bbox_min: part.mesh.bbox_min,
                        bbox_max: part.mesh.bbox_max,
                        faces: Vec::new(),
                        mesh: crate::model::MeshDto {
                            positions: part.mesh.positions,
                            normals: part.mesh.normals,
                            indices: part.mesh.indices,
                            tri_faces: Vec::new(),
                            edges: part.mesh.edges,
                            groups: Vec::new(),
                            mesh_bin: None,
                        },
                    };
                    state.insert_cached_solid(part.name, ev, &name)?;
                }
            }
            "3mf" => {
                let mesh = mesh_from_3mf(&bytes)?;
                return Ok(vec![mesh]);
            }
            "dxf" => return Err("No 3D preview for DXF".into()),
            _ => return Err("No 3D preview for this file type".into()),
        }
    }
    let dto = state.state_dto();
    Ok(dto.parts.iter().filter_map(|p| p.mesh.as_ref().map(crate::mesh_bin::packed_from_dto)).collect())
}

fn slim_preview_meshes(meshes: Vec<serde_json::Value>) -> Vec<serde_json::Value> {
    let total: usize = meshes.iter().map(|m| m.get("indices").and_then(|v| v.as_array()).map(|a| a.len() / 3).unwrap_or(0)).sum();
    let keep = if total > 180_000 { 180_000.0 / total as f64 } else { 1.0 };
    meshes.into_iter().map(|mut mesh| {
        if let Some(pos) = mesh.get_mut("positions").and_then(|v| v.as_array_mut()) {
            for n in pos.iter_mut() {
                if let Some(v) = n.as_f64() {
                    *n = serde_json::json!((v * 10.0).round() / 10.0);
                }
            }
        }
        let indices = mesh.get("indices").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let tris = indices.len() / 3;
        if tris > 0 && keep < 1.0 {
            let step = (1.0 / keep).ceil().max(1.0) as usize;
            let mut kept = Vec::new();
            for (i, tri) in indices.chunks(3).enumerate() {
                if i % step == 0 && tri.len() == 3 {
                    kept.extend_from_slice(tri);
                }
            }
            mesh["indices"] = serde_json::json!(kept);
        }
        mesh
    }).collect()
}

fn png_looks_blank(png: &[u8]) -> bool {
    let Some(pixels) = decode_png_rgba(png) else {
        return png.len() < 64;
    };
    if pixels.is_empty() {
        return true;
    }
    let bg = [pixels[0], pixels[1], pixels[2]];
    let mut different = 0usize;
    let total = pixels.len() / 4;
    for px in pixels.chunks_exact(4) {
        let dist = (px[0] as i16 - bg[0] as i16).unsigned_abs()
            + (px[1] as i16 - bg[1] as i16).unsigned_abs()
            + (px[2] as i16 - bg[2] as i16).unsigned_abs();
        if dist > 18 || px[3] < 250 {
            different += 1;
        }
    }
    (different as f64) / (total as f64) < 0.01
}

fn decode_png_rgba(png: &[u8]) -> Option<Vec<u8>> {
    if png.len() < 24 || !png.starts_with(&[0x89, b'P', b'N', b'G']) {
        return None;
    }
    let mut i = 8usize;
    let mut width = 0u32;
    let mut height = 0u32;
    let mut bit_depth = 0u8;
    let mut color_type = 0u8;
    let mut idat = Vec::new();
    while i + 12 <= png.len() {
        let len = u32::from_be_bytes(png[i..i + 4].try_into().ok()?) as usize;
        let kind = &png[i + 4..i + 8];
        let start = i + 8;
        let end = start.checked_add(len)?;
        if end + 4 > png.len() {
            return None;
        }
        if kind == b"IHDR" && len >= 13 {
            width = u32::from_be_bytes(png[start..start + 4].try_into().ok()?);
            height = u32::from_be_bytes(png[start + 4..start + 8].try_into().ok()?);
            bit_depth = png[start + 8];
            color_type = png[start + 9];
        } else if kind == b"IDAT" {
            idat.extend_from_slice(&png[start..end]);
        } else if kind == b"IEND" {
            break;
        }
        i = end + 4;
    }
    if width == 0 || height == 0 || bit_depth != 8 || idat.is_empty() {
        return None;
    }
    let bpp = match color_type {
        2 => 3,
        6 => 4,
        0 => 1,
        _ => return None,
    };
    let mut decoder = flate2::read::ZlibDecoder::new(idat.as_slice());
    let mut raw = Vec::new();
    std::io::Read::read_to_end(&mut decoder, &mut raw).ok()?;
    let stride = width as usize * bpp;
    if raw.len() < (stride + 1) * height as usize {
        return None;
    }
    let mut prev = vec![0u8; stride];
    let mut rgba = Vec::with_capacity(width as usize * height as usize * 4);
    for y in 0..height as usize {
        let row = &raw[y * (stride + 1)..(y + 1) * (stride + 1)];
        let filter = row[0];
        let mut cur = row[1..].to_vec();
        for x in 0..stride {
            let a = if x >= bpp { cur[x - bpp] } else { 0 };
            let b = prev[x];
            let c = if x >= bpp { prev[x - bpp] } else { 0 };
            cur[x] = match filter {
                0 => cur[x],
                1 => cur[x].wrapping_add(a),
                2 => cur[x].wrapping_add(b),
                3 => cur[x].wrapping_add(((a as u16 + b as u16) / 2) as u8),
                4 => cur[x].wrapping_add(paeth(a, b, c)),
                _ => return None,
            };
        }
        for x in 0..width as usize {
            match bpp {
                1 => rgba.extend_from_slice(&[cur[x], cur[x], cur[x], 255]),
                3 => rgba.extend_from_slice(&[cur[x * 3], cur[x * 3 + 1], cur[x * 3 + 2], 255]),
                _ => rgba.extend_from_slice(&cur[x * 4..x * 4 + 4]),
            }
        }
        prev = cur;
    }
    Some(rgba)
}

fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let p = a as i16 + b as i16 - c as i16;
    let pa = (p - a as i16).abs();
    let pb = (p - b as i16).abs();
    let pc = (p - c as i16).abs();
    if pa <= pb && pa <= pc { a } else if pb <= pc { b } else { c }
}

fn mesh_from_3mf(bytes: &[u8]) -> Result<PackedMesh, String> {
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| e.to_string())?;
    let mut xml = String::new();
    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = file.name().to_ascii_lowercase();
        if name.ends_with(".model") {
            use std::io::Read;
            file.read_to_string(&mut xml).map_err(|e| e.to_string())?;
            break;
        }
    }
    if xml.is_empty() {
        return Err("3MF had no model".into());
    }
    let mut positions = Vec::new();
    let mut indices = Vec::new();
    let mut rest = xml.as_str();
    while let Some(at) = rest.find("<vertex ") {
        rest = &rest[at + 8..];
        let x = xml_attr(rest, "x").unwrap_or(0.0);
        let y = xml_attr(rest, "y").unwrap_or(0.0);
        let z = xml_attr(rest, "z").unwrap_or(0.0);
        positions.extend_from_slice(&[x as f32, y as f32, z as f32]);
    }
    let mut rest = xml.as_str();
    while let Some(at) = rest.find("<triangle ") {
        rest = &rest[at + 10..];
        let v1 = xml_attr(rest, "v1").unwrap_or(0.0) as u32;
        let v2 = xml_attr(rest, "v2").unwrap_or(0.0) as u32;
        let v3 = xml_attr(rest, "v3").unwrap_or(0.0) as u32;
        indices.extend_from_slice(&[v1, v2, v3]);
    }
    if indices.len() < 3 {
        return Err("3MF had no triangles".into());
    }
    Ok(crate::mesh_bin::packed_from_base(&positions, &[], &indices))
}

fn xml_attr(tag: &str, key: &str) -> Option<f64> {
    let pat = format!("{key}=\"");
    let at = tag.find(&pat)?;
    let rest = &tag[at + pat.len()..];
    let end = rest.find('"')?;
    rest[..end].parse().ok()
}

fn preview_cache_path(path: &Path) -> PathBuf {
    let mtime = fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    thumbs::thumbs_dir().join(format!("preview-{}.json", thumbs::cache_key(path, mtime)))
}

fn preview_mesh(path: &Path) -> Result<serde_json::Value, String> {
    let cache = preview_cache_path(path);
    if let Ok(text) = fs::read_to_string(&cache) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
            if v.get("meshes").and_then(|m| m.as_array()).map(|a| !a.is_empty()).unwrap_or(false) {
                return Ok(v);
            }
        }
    }
    let value = preview_mesh_uncached(path)?;
    if let Some(parent) = cache.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string(&value) {
        let _ = fs::write(&cache, text);
    }
    Ok(value)
}

fn preview_mesh_uncached(path: &Path) -> Result<serde_json::Value, String> {
    if crate::fusion_import::is_fusion_export(path) {
        let mut state = AppState::new();
        crate::fusion_import::import_fusion_export(&mut state, path)?;
        let dto = state.state_dto();
        let meshes: Vec<serde_json::Value> = dto.parts.iter().filter_map(|p| {
            let mesh = p.mesh.as_ref()?;
            if mesh.positions.len() < 9 || mesh.indices.len() < 3 { return None; }
            Some(serde_json::json!({
                "positions": mesh.positions,
                "indices": mesh.indices,
                "color": p.color,
                "name": p.name,
                "visible": p.visible,
            }))
        }).collect();
        if meshes.is_empty() {
            return Err("Fusion preview had no part meshes".into());
        }
        return Ok(serde_json::json!({ "meshes": slim_preview_meshes(meshes), "name": path.file_name().and_then(|s| s.to_str()).unwrap_or("preview") }));
    }
    if path.extension().and_then(|s| s.to_str()).unwrap_or("").eq_ignore_ascii_case("skp") {
        let bytes = fs::read(path).map_err(|e| e.to_string())?;
        let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("model.skp");
        let parsed = crate::skp::parse_skp_or_dae(&bytes, name)?;
        let hidden: std::collections::HashSet<String> = parsed.layers.iter().filter(|l| !l.visible).map(|l| l.name.to_ascii_lowercase()).collect();
        let meshes: Vec<serde_json::Value> = parsed.parts.iter().filter(|p| p.mesh.indices.len() >= 3).map(|p| {
            let layer_hidden = hidden.contains(&p.layer.to_ascii_lowercase());
            serde_json::json!({
                "positions": p.mesh.positions,
                "indices": p.mesh.indices,
                "color": p.color,
                "name": p.name,
                "layer": p.layer,
                "image": p.image || p.name.to_ascii_lowercase().starts_with("image"),
                "visible": p.visible && !layer_hidden && !p.layer.eq_ignore_ascii_case("pictures"),
            })
        }).collect();
        if meshes.is_empty() {
            return Err("SketchUp preview had no part meshes".into());
        }
        return Ok(serde_json::json!({ "meshes": slim_preview_meshes(meshes), "name": name }));
    }
    let meshes = meshes_from_path(path)?;
    let packed: Vec<serde_json::Value> = meshes.iter().map(|m| serde_json::json!({
        "positions": m.positions,
        "indices": m.indices,
    })).collect();
    Ok(serde_json::json!({ "meshes": packed, "name": path.file_name().and_then(|s| s.to_str()).unwrap_or("preview") }))
}

fn thumb_png(path: &Path) -> Vec<u8> {
    if let Some(cached) = thumbs::read_cached(path) {
        return cached;
    }
    if path.extension().and_then(|s| s.to_str()).unwrap_or("").eq_ignore_ascii_case("skp") {
        if let Ok(bytes) = fs::read(path) {
            if let Some(png) = crate::skp::extract_skp_preview_png(&bytes) {
                let _ = thumbs::write_cached(path, &png);
                return png;
            }
        }
    }
    if path.is_dir() {
        let thumb = path.join("thumbs").join("thumbnail.png");
        if let Ok(png) = fs::read(&thumb) {
            if png.starts_with(&[0x89, b'P', b'N', b'G']) && !png_looks_blank(&png) {
                return png;
            }
        }
    }
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    if ext == "dxf" {
        if let Ok(text) = fs::read_to_string(path) {
            if let Ok(shapes) = crate::dxf_svg::parse_dxf(&text) {
                let png = thumbs::raster_dxf(&shapes, 320, 200);
                let _ = thumbs::write_cached(path, &png);
                return png;
            }
        }
    }
    let png = match meshes_from_path(path) {
        Ok(meshes) if !meshes.is_empty() => thumbs::raster_meshes(&meshes, 320, 200),
        _ => thumbs::placeholder_png(&path.file_name().and_then(|s| s.to_str()).unwrap_or("file")),
    };
    let _ = thumbs::write_cached(path, &png);
    png
}

fn png_response(bytes: Vec<u8>) -> Response<std::io::Cursor<Vec<u8>>> {
    Response::from_data(bytes)
        .with_status_code(tiny_http::StatusCode(200))
        .with_header(crate::header("Content-Type", "image/png"))
        .with_header(crate::header("Cache-Control", "max-age=60"))
}

pub fn handle(
    req: &mut Request,
    method: &Method,
    path: &str,
    state: &Arc<Mutex<AppState>>,
) -> Option<Response<std::io::Cursor<Vec<u8>>>> {
    if !path.starts_with("/api/library/") {
        return None;
    }
    let query = req.url().split_once('?').map(|(_, q)| q).unwrap_or("");
    Some(match (method, path) {
        (Method::Get, "/api/library/folders") => {
            let store = load_store();
            crate::json_ok(&serde_json::json!({ "folders": store.folders, "starred": store.starred, "scan_disk": store.scan_disk }))
        }
        (Method::Post, "/api/library/folders") => {
            #[derive(Deserialize)]
            struct Body {
                folders: Vec<String>,
                #[serde(default)]
                scan_disk: Option<bool>,
            }
            match crate::read_json::<Body>(req) {
                Ok(body) => {
                    let mut store = load_store();
                    store.folders = body.folders.into_iter().filter(|f| Path::new(f).is_dir()).collect();
                    if let Some(flag) = body.scan_disk {
                        store.scan_disk = flag;
                    }
                    save_store(&store);
                    crate::json_ok(&serde_json::json!({ "folders": store.folders, "scan_disk": store.scan_disk }))
                }
                Err(e) => crate::json_err(400, e),
            }
        }
        (Method::Get, "/api/library/scan") | (Method::Post, "/api/library/scan") => {
            let store = load_store();
            let items = scan_all(&store);
            crate::json_ok(&serde_json::json!({
                "folders": store.folders,
                "items": items,
                "tree": folder_tree(&items),
                "scan_disk": store.scan_disk,
            }))
        }
        (Method::Post, "/api/library/index") => {
            let mut store = load_store();
            store.scan_disk = true;
            save_store(&store);
            let starred = store.starred.clone();
            std::thread::spawn(move || {
                let _ = run_disk_index(&starred);
            });
            crate::json_ok(&serde_json::json!({ "ok": true, "started": true }))
        }
        (Method::Get, "/api/library/orbit") => {
            let file = crate::query_param(query, "path").unwrap_or_default();
            let frame = crate::query_param(query, "frame").unwrap_or_else(|| "0".into());
            let idx: u32 = frame.parse().unwrap_or(0).min(11);
            let root = Path::new(&file);
            let root = if root.is_file() { root.parent().unwrap_or(root) } else { root };
            let png = root.join("thumbs").join(format!("orbit_{idx:02}.png"));
            match fs::read(&png) {
                Ok(bytes) => png_response(bytes),
                Err(_) => crate::json_err(404, "Orbit frame not found"),
            }
        }
        (Method::Get, "/api/library/thumb") => {
            let file = crate::query_param(query, "path").unwrap_or_default();
            if file.is_empty() {
                crate::json_err(400, "path is required")
            } else {
                png_response(thumb_png(Path::new(&file)))
            }
        }
        (Method::Post, "/api/library/star") => {
            #[derive(Deserialize)]
            struct Body { path: String, starred: bool }
            match crate::read_json::<Body>(req) {
                Ok(body) => {
                    let mut store = load_store();
                    store.starred.retain(|p| p != &body.path);
                    if body.starred { store.starred.push(body.path); }
                    save_store(&store);
                    crate::json_ok(&serde_json::json!({ "starred": store.starred }))
                }
                Err(e) => crate::json_err(400, e),
            }
        }
        (Method::Post, "/api/library/preview") => {
            #[derive(Deserialize)]
            struct Body { path: String }
            match crate::read_json::<Body>(req) {
                Ok(body) => match preview_mesh(Path::new(&body.path)) {
                    Ok(v) => crate::json_ok(&v),
                    Err(e) => crate::json_err(400, e),
                },
                Err(e) => crate::json_err(400, e),
            }
        }
        (Method::Post, "/api/library/insert") => {
            #[derive(Deserialize)]
            struct Body {
                path: String,
                #[serde(default)]
                as_reference: bool,
            }
            match crate::read_json::<Body>(req) {
                Ok(body) => match insert_path(state, Path::new(&body.path), body.as_reference) {
                    Ok(ids) => {
                        let st = state.lock().unwrap();
                        let dto = st.state_dto_for_parts(&ids);
                        crate::json_ok(&serde_json::json!({
                            "ids": ids,
                            "can_undo": dto.can_undo,
                            "can_redo": dto.can_redo,
                            "parts_delta": dto.parts,
                            "history": dto.history,
                        }))
                    }
                    Err(e) => crate::json_err(400, e),
                },
                Err(e) => crate::json_err(400, e),
            }
        }
        _ => crate::json_err(404, "Not found"),
    })
}

fn insert_path(state: &Arc<Mutex<AppState>>, path: &Path, as_reference: bool) -> Result<Vec<String>, String> {
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    let name_l = path.file_name().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    if crate::fusion_import::is_fusion_export(path) {
        let mut st = state.lock().unwrap();
        return crate::fusion_import::import_fusion_export(&mut st, path);
    }
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("part").to_string();
    let source = path.to_string_lossy().into_owned();
    let mut st = state.lock().unwrap();
    let before: Vec<String> = st.project.parts.iter().map(|p| p.id.clone()).collect();
    if name_l.ends_with(".chipcad.json") || ext == "chipcad" {
        let proj = crate::mesh_bin::parse_project_json(&bytes)
            .or_else(|_| crate::samples::parse_project_bytes(&bytes))?;
        st.push_undo();
        for mut part in proj.parts {
            part.id = st.project.alloc_id("part");
            st.project.parts.push(part);
        }
        st.rebuild_all();
    } else {
        match ext.as_str() {
            "stl" | "obj" => { st.import_mesh_bytes(&bytes, &name)?; }
            "step" | "stp" => {
                let text = String::from_utf8_lossy(&bytes);
                st.import_step(&text, &name)?;
            }
            "sc" => {
                let parts = crate::sc_import::import_sc(&bytes)?;
                let mut ids = Vec::new();
                for part in parts {
                    let imported = crate::io::import_step(&part.step, &part.name)?;
                    for ip in imported {
                        let ev = crate::model::tessellate_body(ip.body)?;
                        ids.push(st.insert_cached_solid(part.name.clone(), ev, &name)?);
                    }
                }
                if ids.len() > 1 {
                    st.group_parts_as_subparts(name.trim_end_matches(".sc").trim_end_matches(".SC"), &ids);
                    st.mark_imported_reference(&ids, Some(source.clone()));
                }
            }
            "skp" => {
                drop(st);
                return insert_skp_bytes(state, &bytes, &name, as_reference, &source);
            }
            _ => return Err("This file type cannot be inserted yet".into()),
        }
    }
    let ids: Vec<String> = st.project.parts.iter().filter(|p| !before.iter().any(|id| id == &p.id)).map(|p| p.id.clone()).collect();
    let multi = ids.len() > 1;
    if (as_reference || multi) && !ids.is_empty() {
        if as_reference {
            st.set_reference(&ids, true, Some(source))?;
            st.undo_stack.pop();
        } else if multi {
            st.mark_imported_reference(&ids, Some(source));
        }
    }
    Ok(ids)
}

fn insert_skp_bytes(
    state: &Arc<Mutex<AppState>>,
    bytes: &[u8],
    name: &str,
    as_reference: bool,
    source: &str,
) -> Result<Vec<String>, String> {
    let parsed = crate::skp::parse_skp_or_dae(bytes, name)?;
    let mut st = state.lock().unwrap();
    let before: Vec<String> = st.project.parts.iter().map(|p| p.id.clone()).collect();
    // insert_skp_result is private; import through the same public parse + part insert.
    st.push_undo();
    let mut ids = Vec::new();
    let parts = if parsed.parts.is_empty() {
        vec![crate::skp_native::SkpScenePart {
            key: "model".into(),
            name: name.to_string(),
            parent_key: None,
            mesh: parsed.mesh.clone(),
            color: st.project.next_color(),
            material_name: None,
            layer: "Layer0".into(),
            visible: true,
            image: false,
            face_count: parsed.face_count,
            triangle_count: parsed.triangle_count,
        }]
    } else {
        parsed.parts.clone()
    };
    for part in &parts {
        let mut positions = part.mesh.positions.clone();
        let mut normals = part.mesh.normals.clone();
        let mut indices = part.mesh.indices.clone();
        crate::mesh_bin::optimize_imported_mesh(&mut positions, &mut normals, &mut indices);
        if indices.len() < 3 { continue; }
        let ev = crate::model::EvaluatedPart {
            body: None,
            volume: part.mesh.volume,
            surface_area: part.mesh.area,
            centroid: [0.0; 3],
            bbox_min: part.mesh.bbox_min,
            bbox_max: part.mesh.bbox_max,
            faces: Vec::new(),
            mesh: crate::model::MeshDto {
                positions,
                normals,
                indices,
                tri_faces: Vec::new(),
                edges: part.mesh.edges.clone(),
                groups: Vec::new(),
                mesh_bin: None,
            },
        };
        ids.push(st.insert_cached_solid(part.name.clone(), ev, name)?);
        // insert_cached_solid records history but does not push undo; import already did.
    }
    if ids.len() > 1 {
        st.group_parts_as_subparts(name.trim_end_matches(".skp").trim_end_matches(".SKP"), &ids);
        st.mark_imported_reference(&ids, Some(source.to_string()));
    }
    let mut key_to_part = std::collections::HashMap::new();
    for (part, id) in parts.iter().zip(ids.iter()) {
        key_to_part.insert(part.key.clone(), id.clone());
    }
    crate::catalog::write_skp_layers_for_library(&mut st, &parsed, &parts, &key_to_part);
    if as_reference && !ids.is_empty() {
        st.set_reference(&ids, true, Some(source.to_string()))?;
        st.undo_stack.pop();
    }
    let _ = before;
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scan_finds_step_and_chipcad_files_and_skips_random_json() {
        let dir = std::env::temp_dir().join(format!("chipcad-lib-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        fs::write(dir.join("clamp.step"), b"ISO-10303-21;").unwrap();
        fs::write(dir.join("notes.txt"), b"no").unwrap();
        fs::write(dir.join("package.json"), b"{}").unwrap();
        fs::write(dir.join("clamp-v1.chipcad.json"), b"{\"name\":\"a\",\"parts\":[],\"next_id\":1}").unwrap();
        fs::write(dir.join("clamp-v2.chipcad.json"), b"{\"name\":\"b\",\"parts\":[],\"next_id\":1}").unwrap();
        let mut items = Vec::new();
        scan_folder(&dir, &[], &mut items, 0, 2);
        assert!(items.iter().any(|i| i.name == "clamp.step"));
        assert!(!items.iter().any(|i| i.name == "notes.txt"));
        assert!(!items.iter().any(|i| i.name == "package.json"));
        let stacked = stack_versions(items);
        let clamp = stacked.iter().find(|i| i.version_base.as_deref() == Some("clamp")).unwrap();
        assert_eq!(clamp.version, Some(2));
        assert_eq!(clamp.version_count, Some(2));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn skip_dirs_include_os_junk() {
        assert!(skip_dir_name("node_modules"));
        assert!(skip_dir_name("Windows"));
        assert!(skip_dir_name(".git"));
        assert!(!skip_dir_name("ChipCAD"));
    }
}
