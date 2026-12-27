//! Local project and part catalog ("My Library").

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use tiny_http::{Method, Request, Response};

use crate::model::AppState;

const EXTS: &[&str] = &[
    "chipcad", "json", "sc", "skp", "step", "stp", "stl", "3mf", "dxf",
];

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
struct LibraryStore {
    #[serde(default)]
    folders: Vec<String>,
    #[serde(default)]
    starred: Vec<String>,
}

#[derive(Serialize)]
struct LibraryItem {
    path: String,
    name: String,
    ext: String,
    folder: String,
    bytes: u64,
    modified_ms: u64,
    starred: bool,
}

fn store_path() -> PathBuf {
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
    home.join(".config").join("chipcad").join("library.json")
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
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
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
    out
}

fn wanted(path: &Path) -> bool {
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    if name.ends_with(".chipcad.json") || name.ends_with(".chipcam") || name.ends_with(".chipcam.json") {
        return true;
    }
    path.extension()
        .and_then(|s| s.to_str())
        .map(|ext| EXTS.iter().any(|want| ext.eq_ignore_ascii_case(want)))
        .unwrap_or(false)
}

fn scan_folder(root: &Path, starred: &[String], out: &mut Vec<LibraryItem>, depth: u8) {
    if depth > 6 || out.len() > 2000 {
        return;
    }
    let Ok(entries) = fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if name.starts_with('.') { continue; }
            scan_folder(&path, starred, out, depth + 1);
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
        out.push(LibraryItem {
            name: path.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string(),
            ext: path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase(),
            folder: root.to_string_lossy().into_owned(),
            bytes: meta.map(|m| m.len()).unwrap_or(0),
            modified_ms,
            starred: starred.iter().any(|s| s == &path_s),
            path: path_s,
        });
    }
}

fn scan_all(store: &LibraryStore) -> Vec<LibraryItem> {
    let mut items = Vec::new();
    for folder in &store.folders {
        scan_folder(Path::new(folder), &store.starred, &mut items, 0);
    }
    items.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
    items
}

fn preview_mesh(path: &Path) -> Result<serde_json::Value, String> {
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    let mut state = AppState::new();
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("preview").to_string();
    match ext.as_str() {
        "stl" => {
            state.import_mesh_bytes(&bytes, &name)?;
        }
        "obj" => {
            state.import_mesh_bytes(&bytes, &name)?;
        }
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
        "chipcad" | "json" => {
            let text = String::from_utf8_lossy(&bytes);
            let proj: crate::model::Project = serde_json::from_str(&text).map_err(|e| e.to_string())?;
            state.project = proj;
            state.rebuild_all();
        }
        _ => return Err("No 3D preview for this file type".into()),
    }
    let dto = state.state_dto();
    let meshes: Vec<serde_json::Value> = dto.parts.iter().take(12).filter_map(|p| {
        p.mesh.as_ref().map(|m| serde_json::json!({
            "id": p.id,
            "name": p.name,
            "color": p.color,
            "positions": m.positions,
            "indices": m.indices,
        }))
    }).collect();
    Ok(serde_json::json!({ "meshes": meshes, "name": name }))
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
    Some(match (method, path) {
        (Method::Get, "/api/library/folders") => {
            let store = load_store();
            crate::json_ok(&serde_json::json!({ "folders": store.folders, "starred": store.starred }))
        }
        (Method::Post, "/api/library/folders") => {
            #[derive(Deserialize)]
            struct Body { folders: Vec<String> }
            match crate::read_json::<Body>(req) {
                Ok(body) => {
                    let mut store = load_store();
                    store.folders = body.folders.into_iter().filter(|f| Path::new(f).is_dir()).collect();
                    save_store(&store);
                    crate::json_ok(&serde_json::json!({ "folders": store.folders }))
                }
                Err(e) => crate::json_err(400, e),
            }
        }
        (Method::Get, "/api/library/scan") | (Method::Post, "/api/library/scan") => {
            let store = load_store();
            crate::json_ok(&serde_json::json!({ "folders": store.folders, "items": scan_all(&store) }))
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
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("part").to_string();
    let source = path.to_string_lossy().into_owned();
    let mut st = state.lock().unwrap();
    let before: Vec<String> = st.project.parts.iter().map(|p| p.id.clone()).collect();
    match ext.as_str() {
        "stl" | "obj" => { st.import_mesh_bytes(&bytes, &name)?; }
        "step" | "stp" => {
            let text = String::from_utf8_lossy(&bytes);
            st.import_step(&text, &name)?;
        }
        "sc" => {
            let parts = crate::sc_import::import_sc(&bytes)?;
            for part in parts {
                let imported = crate::io::import_step(&part.step, &part.name)?;
                for ip in imported {
                    let ev = crate::model::tessellate_body(ip.body)?;
                    st.insert_cached_solid(part.name.clone(), ev, &name)?;
                }
            }
        }
        "chipcad" | "json" => {
            let text = String::from_utf8_lossy(&bytes);
            let proj: crate::model::Project = serde_json::from_str(&text).map_err(|e| e.to_string())?;
            st.push_undo();
            for mut part in proj.parts {
                part.id = st.project.alloc_id("part");
                st.project.parts.push(part);
            }
            st.rebuild_all();
        }
        _ => return Err("This file type cannot be inserted yet".into()),
    }
    let ids: Vec<String> = st.project.parts.iter().filter(|p| !before.iter().any(|id| id == &p.id)).map(|p| p.id.clone()).collect();
    if as_reference && !ids.is_empty() {
        st.set_reference(&ids, true, Some(source))?;
    }
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scan_finds_step_and_chipcad_files() {
        let dir = std::env::temp_dir().join(format!("chipcad-lib-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        fs::write(dir.join("clamp.step"), b"ISO-10303-21;").unwrap();
        fs::write(dir.join("notes.txt"), b"no").unwrap();
        let mut items = Vec::new();
        scan_folder(&dir, &[], &mut items, 0);
        assert!(items.iter().any(|i| i.name == "clamp.step"));
        assert!(!items.iter().any(|i| i.name == "notes.txt"));
        let _ = fs::remove_dir_all(&dir);
    }
}
