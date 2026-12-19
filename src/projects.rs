//! v0.1.28: Default Projects Folder (Documents/ChipCAD) + persisted settings + project file list/save/open.
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use tiny_http::{Method, Request, Response};

use crate::model::{AppState, Project};

pub const PROJECT_EXT: &str = ".chipcad.json";

#[derive(Serialize, Deserialize, Default, Clone)]
struct Settings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    projects_dir: Option<String>,
}

/// Filename (inside projects_dir) of the project currently open / last saved.
static CURRENT_FILE: Mutex<Option<String>> = Mutex::new(None);

/// Build a Command that never flashes a console window on Windows.
pub(crate) fn quiet_command(prog: &str) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(prog);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    c
}

fn home_dir() -> PathBuf {
    if cfg!(windows) {
        if let Ok(p) = std::env::var("USERPROFILE") {
            if !p.is_empty() {
                return PathBuf::from(p);
            }
        }
    }
    std::env::var("HOME").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("."))
}

pub fn config_dir() -> PathBuf {
    if let Ok(p) = std::env::var("CHIPCAD_CONFIG_DIR") {
        if !p.trim().is_empty() {
            return PathBuf::from(p);
        }
    }
    if cfg!(windows) {
        if let Ok(p) = std::env::var("APPDATA") {
            if !p.is_empty() {
                return PathBuf::from(p).join("chipcad");
            }
        }
        return home_dir().join("AppData").join("Roaming").join("chipcad");
    }
    if cfg!(target_os = "macos") {
        return home_dir().join("Library").join("Application Support").join("chipcad");
    }
    if let Ok(p) = std::env::var("XDG_CONFIG_HOME") {
        if !p.is_empty() {
            return PathBuf::from(p).join("chipcad");
        }
    }
    home_dir().join(".config").join("chipcad")
}

fn settings_path() -> PathBuf {
    config_dir().join("settings.json")
}

fn documents_dir() -> PathBuf {
    if cfg!(windows) {
        // Respect a Documents folder redirected by OneDrive / group policy.
        let out = quiet_command("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", "[Environment]::GetFolderPath('MyDocuments')"])
            .output();
        if let Ok(o) = out {
            let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
            if o.status.success() && !s.is_empty() && Path::new(&s).is_dir() {
                return PathBuf::from(s);
            }
        }
    }
    home_dir().join("Documents")
}

pub fn default_projects_dir() -> PathBuf {
    documents_dir().join("ChipCAD")
}

fn load_settings() -> Settings {
    fs::read(settings_path())
        .ok()
        .and_then(|b| serde_json::from_slice::<Settings>(&b).ok())
        .unwrap_or_default()
}

fn save_settings(s: &Settings) -> Result<(), String> {
    let dir = config_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let bytes = serde_json::to_vec_pretty(s).map_err(|e| e.to_string())?;
    fs::write(settings_path(), bytes).map_err(|e| format!("Could not write settings: {e}"))
}

fn expand_path(raw: &str) -> PathBuf {
    let t = raw.trim().trim_matches('"');
    if t == "~" {
        return home_dir();
    }
    if let Some(rest) = t.strip_prefix("~/").or_else(|| t.strip_prefix("~\\")) {
        return home_dir().join(rest);
    }
    if cfg!(windows) {
        if let Some(rest) = t.strip_prefix("%USERPROFILE%").or_else(|| t.strip_prefix("%userprofile%")) {
            return home_dir().join(rest.trim_start_matches(['\\', '/']));
        }
    }
    PathBuf::from(t)
}

pub fn projects_dir() -> PathBuf {
    let s = load_settings();
    match s.projects_dir {
        Some(p) if !p.trim().is_empty() => expand_path(&p),
        _ => default_projects_dir(),
    }
}

fn ensure_dir(p: &Path) -> Result<(), String> {
    if p.exists() && !p.is_dir() {
        return Err(format!("{} is a file, not a folder", p.display()));
    }
    fs::create_dir_all(p).map_err(|e| format!("Could not create folder {}: {e}", p.display()))
}

fn settings_json() -> serde_json::Value {
    let dir = projects_dir();
    let def = default_projects_dir();
    let _ = ensure_dir(&dir);
    serde_json::json!({
        "projects_dir": dir.to_string_lossy(),
        "default_projects_dir": def.to_string_lossy(),
        "is_default": dir == def,
        "settings_file": settings_path().to_string_lossy(),
        "current_file": CURRENT_FILE.lock().unwrap().clone(),
        "project_name": serde_json::Value::Null,
        "os": std::env::consts::OS,
        "browse_supported": browse_supported(),
    })
}

fn browse_supported() -> bool {
    if cfg!(windows) {
        return true;
    }
    if std::env::var("DISPLAY").is_err() && std::env::var("WAYLAND_DISPLAY").is_err() && !cfg!(target_os = "macos") {
        return false;
    }
    if cfg!(target_os = "macos") {
        return true;
    }
    Command::new("sh").args(["-c", "command -v zenity || command -v kdialog"]).output().map(|o| o.status.success()).unwrap_or(false)
}

fn browse_folder(initial: &Path) -> Result<Option<String>, String> {
    if !browse_supported() {
        return Err("Folder picker isn't available here — type the folder path instead.".into());
    }
    if cfg!(windows) {
        let init = initial.to_string_lossy().replace('\'', "''");
        let script = format!(
            "Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; \
             $f.Description = 'Choose ChipCAD Projects Folder'; $f.ShowNewFolderButton = $true; $f.SelectedPath = '{init}'; \
             $top = New-Object System.Windows.Forms.Form; $top.TopMost = $true; \
             if ($f.ShowDialog($top) -eq [System.Windows.Forms.DialogResult]::OK) {{ [Console]::Out.Write($f.SelectedPath) }}"
        );
        let o = quiet_command("powershell")
            .args(["-NoProfile", "-STA", "-Command", &script])
            .output()
            .map_err(|e| format!("Could not open folder picker: {e}"))?;
        let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
        return Ok(if s.is_empty() { None } else { Some(s) });
    }
    if cfg!(target_os = "macos") {
        let o = Command::new("osascript")
            .args(["-e", "POSIX path of (choose folder with prompt \"Choose ChipCAD Projects Folder\")"])
            .output()
            .map_err(|e| format!("Could not open folder picker: {e}"))?;
        let s = String::from_utf8_lossy(&o.stdout).trim().trim_end_matches('/').to_string();
        return Ok(if s.is_empty() { None } else { Some(s) });
    }
    let init = format!("{}/", initial.to_string_lossy());
    let o = if Command::new("sh").args(["-c", "command -v zenity"]).output().map(|o| o.status.success()).unwrap_or(false) {
        Command::new("zenity").args(["--file-selection", "--directory", "--title=Choose ChipCAD Projects Folder", &format!("--filename={init}")]).output()
    } else {
        Command::new("kdialog").args(["--getexistingdirectory", &init]).output()
    }
    .map_err(|e| format!("Could not open folder picker: {e}"))?;
    let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
    Ok(if s.is_empty() { None } else { Some(s) })
}

/// Turn a user-typed project name into a safe file stem (no path separators / reserved chars).
pub fn safe_stem(name: &str) -> String {
    let mut n = name.trim().to_string();
    let lower = n.to_lowercase();
    if lower.ends_with(PROJECT_EXT) {
        n.truncate(n.len() - PROJECT_EXT.len());
    } else if lower.ends_with(".json") {
        n.truncate(n.len() - 5);
    }
    let cleaned: String = n
        .chars()
        .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c })
        .collect();
    let cleaned = cleaned.trim().trim_matches('.').trim().to_string();
    if cleaned.is_empty() { "Untitled".to_string() } else { cleaned }
}

fn valid_project_filename(f: &str) -> bool {
    !f.is_empty()
        && !f.contains('/')
        && !f.contains('\\')
        && !f.contains("..")
        && !f.contains(':')
        && f.to_lowercase().ends_with(".json")
}

fn modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn list_projects() -> serde_json::Value {
    let dir = projects_dir();
    let _ = ensure_dir(&dir);
    let mut items: Vec<(u64, serde_json::Value)> = Vec::new();
    if let Ok(rd) = fs::read_dir(&dir) {
        for ent in rd.flatten() {
            let fname = ent.file_name().to_string_lossy().to_string();
            let lower = fname.to_lowercase();
            if !(lower.ends_with(PROJECT_EXT) || lower.ends_with(".chipcad")) {
                continue;
            }
            let meta = match ent.metadata() {
                Ok(m) if m.is_file() => m,
                _ => continue,
            };
            let ms = modified_ms(&meta);
            let stem = if lower.ends_with(PROJECT_EXT) { &fname[..fname.len() - PROJECT_EXT.len()] } else { &fname[..fname.len() - 8] };
            let inner_name = fs::read(ent.path())
                .ok()
                .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
                .map(|v| {
                    let parts = v.get("parts").and_then(|p| p.as_array()).map(|a| a.len()).unwrap_or(0);
                    let nm = v.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string();
                    (nm, parts)
                })
                .unwrap_or_default();
            items.push((ms, serde_json::json!({
                "filename": fname,
                "name": stem,
                "project_name": inner_name.0,
                "parts": inner_name.1,
                "modified_ms": ms,
                "size": meta.len(),
            })));
        }
    }
    items.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1["filename"].as_str().cmp(&b.1["filename"].as_str())));
    let list: Vec<serde_json::Value> = items.into_iter().map(|(_, v)| v).collect();
    serde_json::json!({
        "projects_dir": dir.to_string_lossy(),
        "projects": list,
        "current_file": CURRENT_FILE.lock().unwrap().clone(),
    })
}

#[derive(Deserialize, Default)]
struct SettingsReq {
    #[serde(default)]
    projects_dir: Option<String>,
    #[serde(default)]
    reset: bool,
}

#[derive(Deserialize, Default)]
struct SaveReq {
    #[serde(default)]
    name: Option<String>,
    /// Overwrite an existing file with this name even if it isn't the current project.
    #[serde(default)]
    overwrite: bool,
}

#[derive(Deserialize)]
struct OpenReq {
    filename: String,
}

fn current_file_json(state: &AppState) -> serde_json::Value {
    serde_json::json!({
        "current_file": CURRENT_FILE.lock().unwrap().clone(),
        "project_name": state.project.name,
    })
}

/// Returns Some(response) if the request was handled here.
pub fn handle(
    req: &mut Request,
    method: &Method,
    path: &str,
    state: &Mutex<AppState>,
) -> Option<Response<std::io::Cursor<Vec<u8>>>> {
    match (method, path) {
        (Method::Get, "/api/settings") => {
            let mut v = settings_json();
            let st = state.lock().unwrap();
            v["project_name"] = serde_json::json!(st.project.name);
            Some(crate::json_ok(&v))
        }
        (Method::Post, "/api/settings") => {
            let body: SettingsReq = match crate::read_json(req) {
                Ok(v) => v,
                Err(e) => return Some(crate::json_err(400, e)),
            };
            let mut s = load_settings();
            if body.reset {
                s.projects_dir = None;
            } else if let Some(p) = body.projects_dir {
                if p.trim().is_empty() {
                    s.projects_dir = None;
                } else {
                    let expanded = expand_path(&p);
                    if !expanded.is_absolute() {
                        return Some(crate::json_err(400, "Please enter a full folder path (for example C:\\Users\\<you>\\Documents\\ChipCAD)."));
                    }
                    s.projects_dir = Some(expanded.to_string_lossy().to_string());
                }
            }
            let target = match &s.projects_dir {
                Some(p) => PathBuf::from(p),
                None => default_projects_dir(),
            };
            if let Err(e) = ensure_dir(&target) {
                return Some(crate::json_err(400, e));
            }
            if let Err(e) = save_settings(&s) {
                return Some(crate::json_err(500, e));
            }
            let mut v = settings_json();
            let st = state.lock().unwrap();
            v["project_name"] = serde_json::json!(st.project.name);
            Some(crate::json_ok(&v))
        }
        (Method::Post, "/api/settings/browse_folder") => {
            let initial = projects_dir();
            match browse_folder(&initial) {
                Ok(Some(p)) => Some(crate::json_ok(&serde_json::json!({ "ok": true, "path": p, "cancelled": false }))),
                Ok(None) => Some(crate::json_ok(&serde_json::json!({ "ok": true, "path": null, "cancelled": true }))),
                Err(e) => Some(crate::json_ok(&serde_json::json!({ "ok": false, "supported": false, "message": e }))),
            }
        }
        (Method::Get, "/api/projects") => Some(crate::json_ok(&list_projects())),
        (Method::Get, "/api/projects/current") => {
            let st = state.lock().unwrap();
            let mut v = current_file_json(&st);
            v["projects_dir"] = serde_json::json!(projects_dir().to_string_lossy());
            Some(crate::json_ok(&v))
        }
        (Method::Post, "/api/projects/save") => {
            let body: SaveReq = if req.body_length() == Some(0) {
                SaveReq::default()
            } else {
                match crate::read_json(req) {
                    Ok(v) => v,
                    Err(e) => return Some(crate::json_err(400, e)),
                }
            };
            let dir = projects_dir();
            if let Err(e) = ensure_dir(&dir) {
                return Some(crate::json_err(400, e));
            }
            let mut st = state.lock().unwrap();
            let current = CURRENT_FILE.lock().unwrap().clone();
            let filename = match body.name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(n) => format!("{}{}", safe_stem(n), PROJECT_EXT),
                None => match current.clone() {
                    Some(c) => c,
                    None => return Some(crate::json_err(400, "Project name required")),
                },
            };
            let target = dir.join(&filename);
            if target.exists() && current.as_deref() != Some(filename.as_str()) && !body.overwrite {
                return Some(
                    Response::from_data(
                        serde_json::to_vec(&serde_json::json!({
                            "error": format!("{filename} already exists in the Projects Folder"),
                            "exists": true,
                            "filename": filename,
                        }))
                        .unwrap(),
                    )
                    .with_status_code(tiny_http::StatusCode(409))
                    .with_header(crate::header("Content-Type", "application/json; charset=utf-8")),
                );
            }
            let stem = filename.trim_end_matches(PROJECT_EXT).to_string();
            let stem = if filename.to_lowercase().ends_with(PROJECT_EXT) { stem } else { filename.clone() };
            if body.name.is_some() {
                st.project.name = stem;
            }
            let bytes = serde_json::to_vec_pretty(&st.project).unwrap_or_else(|_| b"{}".to_vec());
            let tmp = dir.join(format!(".{filename}.saving"));
            // Write to a temp file, then swap it in (std::fs::rename replaces an existing file on Windows too).
            let write_res = fs::write(&tmp, &bytes).and_then(|_| fs::rename(&tmp, &target));
            if let Err(e) = write_res {
                let _ = fs::remove_file(&tmp);
                return Some(crate::json_err(500, format!("Could not save {}: {e}", target.display())));
            }
            *CURRENT_FILE.lock().unwrap() = Some(filename.clone());
            Some(crate::json_ok(&serde_json::json!({
                "ok": true,
                "filename": filename,
                "path": target.to_string_lossy(),
                "projects_dir": dir.to_string_lossy(),
                "size": bytes.len(),
            })))
        }
        (Method::Post, "/api/projects/open") => {
            let body: OpenReq = match crate::read_json(req) {
                Ok(v) => v,
                Err(e) => return Some(crate::json_err(400, e)),
            };
            if !valid_project_filename(&body.filename) {
                return Some(crate::json_err(400, "Invalid project filename"));
            }
            let dir = projects_dir();
            let target = dir.join(&body.filename);
            let bytes = match fs::read(&target) {
                Ok(b) => b,
                Err(e) => return Some(crate::json_err(404, format!("Could not read {}: {e}", target.display()))),
            };
            let proj: Project = match serde_json::from_slice(&bytes) {
                Ok(p) => p,
                Err(e) => return Some(crate::json_err(400, format!("{} is not a valid ChipCAD project: {e}", body.filename))),
            };
            let mut st = state.lock().unwrap();
            st.push_undo();
            st.project = proj;
            st.rebuild_all();
            *CURRENT_FILE.lock().unwrap() = Some(body.filename.clone());
            Some(crate::json_ok(&serde_json::json!({
                "ok": true,
                "filename": body.filename,
                "path": target.to_string_lossy(),
                "state": st.state_dto(),
            })))
        }
        (Method::Post, "/api/projects/current") => {
            // Frontend tells the backend which file a "Choose from computer…" open came from (or null for New).
            let v: serde_json::Value = crate::read_json(req).unwrap_or(serde_json::Value::Null);
            let f = v.get("filename").and_then(|x| x.as_str()).map(|s| s.to_string()).filter(|s| valid_project_filename(s));
            *CURRENT_FILE.lock().unwrap() = f;
            let st = state.lock().unwrap();
            Some(crate::json_ok(&current_file_json(&st)))
        }
        (Method::Post, "/api/projects/new") => {
            let mut st = state.lock().unwrap();
            st.push_undo();
            st.project = Project { name: "Untitled".into(), parts: Vec::new(), next_id: 1, scene_meta: None };
            st.rebuild_all();
            *CURRENT_FILE.lock().unwrap() = None;
            Some(crate::json_ok(&st.state_dto()))
        }
        _ => None,
    }
}
