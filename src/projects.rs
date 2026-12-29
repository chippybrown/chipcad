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

/// Per-request current file. Thread-local so concurrent HTTP workers do not
/// overwrite another browser session's open project.
static SESSION_FILES: std::sync::LazyLock<Mutex<std::collections::HashMap<String, Option<String>>>> = std::sync::LazyLock::new(|| Mutex::new(std::collections::HashMap::new()));

thread_local! {
    static TL_SESSION: std::cell::RefCell<String> = const { std::cell::RefCell::new(String::new()) };
    static TL_FILE: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
}

fn current_file_ref() -> Option<String> {
    TL_FILE.with(|f| f.borrow().clone())
}

fn set_current_file_ref(value: Option<String>) {
    TL_FILE.with(|f| *f.borrow_mut() = value);
}

/// Point this worker at the browser session before handling its request.
pub fn activate_session(id: &str) {
    let next = SESSION_FILES.lock().unwrap().get(id).cloned().unwrap_or(None);
    TL_SESSION.with(|s| *s.borrow_mut() = id.to_string());
    set_current_file_ref(next);
}

/// Remember the active session's current file after the request finishes.
pub fn persist_session() {
    let id = TL_SESSION.with(|s| s.borrow().clone());
    if id.is_empty() {
        return;
    }
    let cur = current_file_ref();
    SESSION_FILES.lock().unwrap().insert(id, cur);
}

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
        "current_file": current_file_ref(),
        "project_name": serde_json::Value::Null,
        "os": std::env::consts::OS,
        "browse_supported": browse_supported(),
        "file_dialog_supported": browse_supported(),
        "current_path": current_path().map(|p| p.to_string_lossy().to_string()),
    })
}

/// CC-131: full absolute path of the file the current project is saved to (inside or outside the Projects Folder).
fn current_path() -> Option<PathBuf> {
    current_file_ref().map(|c| resolve_current(&c))
}

fn resolve_current(c: &str) -> PathBuf {
    let p = PathBuf::from(c);
    if p.is_absolute() { p } else { projects_dir().join(c) }
}

/// Store an absolute path as the current file: bare filename when it lives directly in the Projects Folder (legacy form), else the full path.
fn current_ref_for(target: &Path) -> String {
    let dir = projects_dir();
    if let (Some(parent), Some(name)) = (target.parent(), target.file_name()) {
        if same_dir(parent, &dir) {
            return name.to_string_lossy().to_string();
        }
    }
    target.to_string_lossy().to_string()
}

fn same_dir(a: &Path, b: &Path) -> bool {
    let ca = fs::canonicalize(a).unwrap_or_else(|_| a.to_path_buf());
    let cb = fs::canonicalize(b).unwrap_or_else(|_| b.to_path_buf());
    if cfg!(windows) {
        ca.to_string_lossy().trim_end_matches(['\\', '/']).eq_ignore_ascii_case(cb.to_string_lossy().trim_end_matches(['\\', '/']))
    } else {
        ca == cb
    }
}

fn same_file(a: &Path, b: &Path) -> bool {
    if cfg!(windows) {
        a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy())
    } else {
        a == b
    }
}

fn is_abs_str(s: &str) -> bool {
    Path::new(s).is_absolute()
}

/// Accept a current-file reference sent by the UI: bare filename inside the Projects Folder, or a full absolute path anywhere.
fn valid_current_ref(s: &str) -> bool {
    if is_abs_str(s) {
        return !s.contains('\0');
    }
    valid_project_filename(s)
}

/// Normalise a user-chosen full save path: must be absolute; add .chipcad.json when no project extension is given.
fn normalize_save_path(raw: &str) -> Result<PathBuf, String> {
    let t = raw.trim().trim_matches('"');
    if t.is_empty() {
        return Err("Please choose a file path".into());
    }
    let mut p = expand_path(t);
    if !p.is_absolute() {
        return Err("Please use a full file path (for example C:\\Users\\<you>\\Desktop\\MyPart.chipcad.json).".into());
    }
    let lower = p.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    if lower.is_empty() {
        return Err("Please include a file name".into());
    }
    if !(lower.ends_with(".chipcad.json") || lower.ends_with(".json") || lower.ends_with(".chipcad")) {
        let mut n = p.file_name().unwrap().to_os_string();
        n.push(PROJECT_EXT);
        p.set_file_name(n);
    }
    Ok(p)
}

fn atomic_write(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = target.parent().ok_or_else(|| "Invalid file path".to_string())?;
    ensure_dir(parent)?;
    if target.is_dir() {
        return Err(format!("{} is a folder, not a file", target.display()));
    }
    let fname = target.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "project".into());
    let tmp = parent.join(format!(".{fname}.saving"));
    let res = fs::write(&tmp, bytes).and_then(|_| {
        // Windows rename fails when the destination already exists; replace it.
        if cfg!(windows) && target.exists() {
            fs::remove_file(target)?;
        }
        fs::rename(&tmp, target)
    });
    if let Err(e) = res {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Could not save {}: {e}", target.display()));
    }
    Ok(())
}

fn conflict(msg: String, filename: &str, path: &Path) -> Response<std::io::Cursor<Vec<u8>>> {
    Response::from_data(
        serde_json::to_vec(&serde_json::json!({ "error": msg, "exists": true, "filename": filename, "path": path.to_string_lossy() })).unwrap(),
    )
    .with_status_code(tiny_http::StatusCode(409))
    .with_header(crate::header("Content-Type", "application/json; charset=utf-8"))
}

/// CC-131: save the current project to an explicit full path anywhere on the PC.
fn save_to_path(state: &Mutex<AppState>, raw: &str, overwrite: bool) -> Response<std::io::Cursor<Vec<u8>>> {
    let target = match normalize_save_path(raw) {
        Ok(p) => p,
        Err(e) => return crate::json_err(400, e),
    };
    let mut st = state.lock().unwrap();
    let current = current_file_ref().map(|c| resolve_current(&c));
    let is_current = current.as_deref().map(|c| same_file(c, &target)).unwrap_or(false);
    let fname = target.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    if target.exists() && !is_current && !overwrite {
        return conflict(format!("{} already exists", target.display()), &fname, &target);
    }
    // Name the project after the chosen file (like other CAD apps).
    let lower = fname.to_lowercase();
    let stem = if lower.ends_with(PROJECT_EXT) {
        fname[..fname.len() - PROJECT_EXT.len()].to_string()
    } else if lower.ends_with(".json") {
        fname[..fname.len() - 5].to_string()
    } else if lower.ends_with(".chipcad") {
        fname[..fname.len() - 8].to_string()
    } else {
        fname.clone()
    };
    if !stem.trim().is_empty() {
        st.project.name = stem;
    }
    let bytes = crate::mesh_bin::project_to_save_bytes(&st.project);
    if let Err(e) = atomic_write(&target, &bytes) {
        return crate::json_err(500, e);
    }
    persist_project_thumb(&target, &st);
    let cref = current_ref_for(&target);
    set_current_file_ref(Some(cref.clone()));
    crate::json_ok(&serde_json::json!({
        "ok": true,
        "filename": cref,
        "name": fname,
        "path": target.to_string_lossy(),
        "projects_dir": projects_dir().to_string_lossy(),
        "external": is_abs_str(&cref),
        "size": bytes.len(),
        "project_name": st.project.name,
    }))
}

/// CC-131: open a project from an explicit full path anywhere on the PC.
fn open_from_path(state: &Mutex<AppState>, raw: &str) -> Response<std::io::Cursor<Vec<u8>>> {
    let t = raw.trim().trim_matches('"');
    let target = expand_path(t);
    if !target.is_absolute() {
        return crate::json_err(400, "Please use a full file path");
    }
    let bytes = match fs::read(&target) {
        Ok(b) => b,
        Err(e) => return crate::json_err(404, format!("Could not read {}: {e}", target.display())),
    };
            let proj: Project = match crate::mesh_bin::parse_project_json(&bytes).or_else(|_| crate::samples::parse_project_bytes(&bytes)) {
                Ok(p) => p,
                Err(e) => return crate::json_err(400, format!("{} is not a valid ChipCAD project: {e}", target.display())),
            };
    let mut st = state.lock().unwrap();
    st.push_undo();
    st.project = proj;
    crate::history::prepare_loaded_project(&mut st.project);
    st.rebuild_all();
    st.synthesize_history_if_empty();
    let cref = current_ref_for(&target);
    set_current_file_ref(Some(cref.clone()));
    crate::json_ok(&serde_json::json!({
        "ok": true,
        "filename": cref,
        "path": target.to_string_lossy(),
        "state": st.state_dto(),
    }))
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
    let lower = f.to_lowercase();
    !f.is_empty()
        && !f.contains('/')
        && !f.contains('\\')
        && !f.contains("..")
        && !f.contains(':')
        && (lower.ends_with(".chipcad.json") || lower.ends_with(".chipcad") || lower.ends_with(".json"))
}

fn modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn project_json_bytes(bytes: &[u8]) -> Option<serde_json::Value> {
    if let Ok(v) = serde_json::from_slice::<serde_json::Value>(bytes) {
        return Some(v);
    }
    if bytes.starts_with(&[0x1f, 0x8b]) {
        use std::io::Read;
        let mut decoder = flate2::read::GzDecoder::new(bytes);
        let mut text = Vec::new();
        decoder.read_to_end(&mut text).ok()?;
        return serde_json::from_slice(&text).ok();
    }
    None
}

fn urlencoding_lite(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' | b'\\' | b':' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn stack_project_versions(list: Vec<serde_json::Value>) -> Vec<serde_json::Value> {
    use std::collections::HashMap;
    let mut groups: HashMap<String, Vec<serde_json::Value>> = HashMap::new();
    let mut singles = Vec::new();
    for item in list {
        if let Some(base) = item.get("version_base").and_then(|v| v.as_str()) {
            groups.entry(base.to_string()).or_default().push(item);
        } else {
            singles.push(item);
        }
    }
    for (_base, mut vers) in groups {
        vers.sort_by(|a, b| {
            let va = a.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
            let vb = b.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
            vb.cmp(&va)
        });
        let count = vers.len();
        let history: Vec<serde_json::Value> = vers.iter().map(|v| serde_json::json!({
            "filename": v.get("filename"),
            "path": v.get("path"),
            "version": v.get("version"),
            "modified_ms": v.get("modified_ms"),
            "thumb_url": v.get("thumb_url"),
            "thumbnail": v.get("thumbnail"),
        })).collect();
        let mut latest = vers.remove(0);
        if let Some(n) = latest.get("version").and_then(|v| v.as_u64()) {
            latest["version_count"] = serde_json::json!(count);
            latest["version_badge"] = serde_json::json!(crate::versions::version_badge(n as u32, count));
            latest["versions"] = serde_json::json!(history);
        }
        singles.push(latest);
    }
    singles.sort_by(|a, b| {
        let ma = a.get("modified_ms").and_then(|v| v.as_u64()).unwrap_or(0);
        let mb = b.get("modified_ms").and_then(|v| v.as_u64()).unwrap_or(0);
        mb.cmp(&ma)
    });
    singles
}

fn persist_project_thumb(path: &Path, st: &AppState) {
    let meshes: Vec<crate::mesh_bin::PackedMesh> = st
        .scene_meshes()
        .into_iter()
        .map(|(_, mesh)| crate::mesh_bin::packed_from_dto(&mesh))
        .collect();
    let png = if meshes.is_empty() {
        crate::thumbs::placeholder_png(&st.project.name)
    } else {
        crate::thumbs::raster_meshes(&meshes, 160, 100)
    };
    let _ = crate::thumbs::write_cached(path, &png);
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
                .and_then(|b| project_json_bytes(&b))
                .map(|v| {
                    let parts = v.get("parts").and_then(|p| p.as_array()).map(|a| a.len()).unwrap_or(0);
                    let nm = v.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string();
                    let thumb = v
                        .get("scene_meta")
                        .and_then(|m| m.get("thumbnail"))
                        .and_then(|t| t.as_str())
                        .unwrap_or("")
                        .to_string();
                    (nm, parts, thumb)
                })
                .unwrap_or_default();
            let path = ent.path();
            let thumb_url = format!("/api/library/thumb?path={}", urlencoding_lite(&path.to_string_lossy()));
            let parsed = crate::versions::parse_version_name(&fname);
            items.push((ms, serde_json::json!({
                "filename": fname,
                "path": path.to_string_lossy(),
                "name": stem,
                "project_name": inner_name.0,
                "parts": inner_name.1,
                "thumbnail": inner_name.2,
                "thumb_url": thumb_url,
                "modified_ms": ms,
                "size": meta.len(),
                "version": parsed.as_ref().map(|(_, n)| *n),
                "version_base": parsed.as_ref().map(|(b, _)| b.clone()),
            })));
        }
    }
    items.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1["filename"].as_str().cmp(&b.1["filename"].as_str())));
    let list = stack_project_versions(items.into_iter().map(|(_, v)| v).collect());
    serde_json::json!({
        "projects_dir": dir.to_string_lossy(),
        "projects": list,
        "current_file": current_file_ref(),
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
    /// CC-131: full absolute path anywhere on the PC (from the native Save As dialog or the Save As fallback modal).
    #[serde(default)]
    path: Option<String>,
    /// Save as the next versioned filename (`clamp-v3` → `clamp-v4`).
    #[serde(default)]
    new_version: bool,
}

#[derive(Deserialize, Default)]
struct OpenReq {
    #[serde(default)]
    filename: String,
    /// CC-131: full absolute path anywhere on the PC (from Browse PC…).
    #[serde(default)]
    path: Option<String>,
}

fn current_file_json(state: &AppState) -> serde_json::Value {
    serde_json::json!({
        "current_file": current_file_ref(),
        "project_name": state.project.name,
    })
}

fn ps_quote(s: &str) -> String {
    s.replace('\'', "''")
}

/// CC-131: native OS Save As / Open file dialog. Ok(None) = cancelled.
fn native_file_dialog(save: bool, default_name: &str, initial: &Path) -> Result<Option<String>, String> {
    if !browse_supported() {
        return Err("Native file dialog isn't available here.".into());
    }
    if cfg!(windows) {
        let init = ps_quote(&initial.to_string_lossy());
        let dname = ps_quote(default_name);
        let dlg = if save {
            format!(
                "$d = New-Object System.Windows.Forms.SaveFileDialog; $d.Title = 'Save ChipCAD Project As'; \
                 $d.FileName = '{dname}'; $d.DefaultExt = 'chipcad.json'; $d.AddExtension = $true; $d.OverwritePrompt = $true; "
            )
        } else {
            "$d = New-Object System.Windows.Forms.OpenFileDialog; $d.Title = 'Open ChipCAD Project'; $d.CheckFileExists = $true; $d.Multiselect = $false; ".to_string()
        };
        // Invisible TopMost owner form so the dialog always appears in front of the browser.
        let script = format!(
            "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; {dlg}\
             $d.Filter = 'ChipCAD Project (*.chipcad.json)|*.chipcad.json|ChipCAD / JSON (*.json)|*.json|All files (*.*)|*.*'; \
             $d.InitialDirectory = '{init}'; $d.RestoreDirectory = $true; \
             $top = New-Object System.Windows.Forms.Form; $top.TopMost = $true; $top.ShowInTaskbar = $false; \
             $top.StartPosition = 'CenterScreen'; $top.FormBorderStyle = 'None'; $top.Opacity = 0; $top.Width = 1; $top.Height = 1; \
             $top.Show(); $top.Activate(); $top.BringToFront(); \
             $r = $d.ShowDialog($top); $top.Close(); $top.Dispose(); \
             if ($r -eq [System.Windows.Forms.DialogResult]::OK) {{ [Console]::Out.Write($d.FileName) }}"
        );
        let o = quiet_command("powershell")
            .args(["-NoProfile", "-STA", "-Command", &script])
            .output()
            .map_err(|e| format!("Could not open file dialog: {e}"))?;
        if !o.status.success() {
            let err = String::from_utf8_lossy(&o.stderr).trim().to_string();
            return Err(if err.is_empty() { "Could not open file dialog".into() } else { err });
        }
        let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
        return Ok(if s.is_empty() { None } else { Some(s) });
    }
    if cfg!(target_os = "macos") {
        let script = if save {
            format!(
                "POSIX path of (choose file name with prompt \"Save ChipCAD Project As\" default name \"{}\" default location POSIX file \"{}\")",
                default_name.replace('"', ""),
                initial.to_string_lossy().replace('"', "")
            )
        } else {
            format!(
                "POSIX path of (choose file with prompt \"Open ChipCAD Project\" default location POSIX file \"{}\")",
                initial.to_string_lossy().replace('"', "")
            )
        };
        let o = Command::new("osascript").args(["-e", &script]).output().map_err(|e| format!("Could not open file dialog: {e}"))?;
        let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
        return Ok(if s.is_empty() { None } else { Some(s) });
    }
    let has = |prog: &str| Command::new("sh").args(["-c", &format!("command -v {prog}")]).output().map(|o| o.status.success()).unwrap_or(false);
    let init_file = initial.join(if save { default_name } else { "" });
    let o = if has("zenity") {
        let mut c = Command::new("zenity");
        c.args(["--file-selection", &format!("--filename={}", init_file.to_string_lossy())]);
        if save {
            c.args(["--save", "--confirm-overwrite", "--title=Save ChipCAD Project As"]);
        } else {
            c.arg("--title=Open ChipCAD Project");
        }
        c.output()
    } else {
        let mut c = Command::new("kdialog");
        if save {
            c.args(["--getsavefilename", &init_file.to_string_lossy(), "*.chipcad.json|ChipCAD Project"]);
        } else {
            c.args(["--getopenfilename", &initial.to_string_lossy(), "*.chipcad.json|ChipCAD Project"]);
        }
        c.output()
    }
    .map_err(|e| format!("Could not open file dialog: {e}"))?;
    let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
    Ok(if s.is_empty() { None } else { Some(s) })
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
        (Method::Post, "/api/projects/save-as") => {
            let body: SaveReq = match crate::read_json(req) {
                Ok(v) => v,
                Err(e) => return Some(crate::json_err(400, e)),
            };
            match body.path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(pth) => Some(save_to_path(state, pth, body.overwrite)),
                None => Some(crate::json_err(400, "Save As needs a full file path")),
            }
        }
        (Method::Post, "/api/dialog/save-file") | (Method::Post, "/api/dialog/open-file") => {
            let save = path == "/api/dialog/save-file";
            let v: serde_json::Value = crate::read_json(req).unwrap_or(serde_json::Value::Null);
            let default_name = v.get("default_name").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let initial_dir = v.get("initial_dir").and_then(|x| x.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(expand_path);
            let initial = match initial_dir {
                Some(d) if d.is_dir() => d,
                _ => current_path().and_then(|p| p.parent().map(|x| x.to_path_buf())).filter(|d| d.is_dir()).unwrap_or_else(projects_dir),
            };
            let dname = if default_name.trim().is_empty() {
                format!("Untitled{PROJECT_EXT}")
            } else {
                let st = safe_stem(&default_name);
                if default_name.to_lowercase().ends_with(PROJECT_EXT) { format!("{st}{PROJECT_EXT}") } else { format!("{st}{PROJECT_EXT}") }
            };
            if !browse_supported() {
                return Some(crate::json_ok(&serde_json::json!({ "ok": false, "supported": false, "message": "Native file dialog isn't available here.", "initial_dir": initial.to_string_lossy(), "default_name": dname })));
            }
            match native_file_dialog(save, &dname, &initial) {
                Ok(Some(pth)) => Some(crate::json_ok(&serde_json::json!({ "ok": true, "supported": true, "cancelled": false, "path": pth }))),
                Ok(None) => Some(crate::json_ok(&serde_json::json!({ "ok": true, "supported": true, "cancelled": true, "path": null }))),
                Err(e) => Some(crate::json_ok(&serde_json::json!({ "ok": false, "supported": false, "message": e }))),
            }
        }
        (Method::Get, "/api/dialog/save-defaults") => {
            let initial = current_path().and_then(|p| p.parent().map(|x| x.to_path_buf())).filter(|d| d.is_dir()).unwrap_or_else(projects_dir);
            let st = state.lock().unwrap();
            Some(crate::json_ok(&serde_json::json!({
                "supported": browse_supported(),
                "initial_dir": initial.to_string_lossy(),
                "projects_dir": projects_dir().to_string_lossy(),
                "current_path": current_path().map(|p| p.to_string_lossy().to_string()),
                "project_name": st.project.name,
                "ext": PROJECT_EXT,
            })))
        }
        (Method::Get, "/api/projects") => Some(crate::json_ok(&list_projects())),
        (Method::Get, "/api/projects/current") => {
            let st = state.lock().unwrap();
            let mut v = current_file_json(&st);
            v["projects_dir"] = serde_json::json!(projects_dir().to_string_lossy());
            v["current_path"] = serde_json::json!(current_path().map(|p| p.to_string_lossy().to_string()));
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
            // CC-131: explicit full path (Save As to any folder).
            if let Some(pth) = body.path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                return Some(save_to_path(state, pth, body.overwrite));
            }
            // CC-131: plain Save (Ctrl+S) of a project saved outside the Projects Folder writes back to that exact file.
            let cur_ref = current_file_ref();
            if let Some(c) = cur_ref.as_deref() {
                if is_abs_str(c) && body.name.as_deref().map(str::trim).filter(|s| !s.is_empty()).is_none() {
                    let target = PathBuf::from(c);
                    let st = state.lock().unwrap();
                    let bytes = crate::mesh_bin::project_to_save_bytes(&st.project);
                    if let Err(e) = atomic_write(&target, &bytes) {
                        return Some(crate::json_err(500, e));
                    }
                    persist_project_thumb(&target, &st);
                    let fname = target.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                    return Some(crate::json_ok(&serde_json::json!({
                        "ok": true,
                        "filename": c,
                        "name": fname,
                        "path": target.to_string_lossy(),
                        "projects_dir": projects_dir().to_string_lossy(),
                        "external": true,
                        "size": bytes.len(),
                    })));
                }
            }
            let dir = projects_dir();
            if let Err(e) = ensure_dir(&dir) {
                return Some(crate::json_err(400, e));
            }
            let mut st = state.lock().unwrap();
            let current = current_file_ref();
            let filename = if body.new_version {
                let cur_name = current.clone().unwrap_or_else(|| format!("{}{}", safe_stem(&st.project.name), PROJECT_EXT));
                crate::versions::next_version_filename(&cur_name).unwrap_or_else(|| {
                    let stem = cur_name.trim_end_matches(PROJECT_EXT).trim_end_matches(".chipcad");
                    format!("{stem}-v2{PROJECT_EXT}")
                })
            } else {
                match body.name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    Some(n) => format!("{}{}", safe_stem(n), PROJECT_EXT),
                    None => match current.clone() {
                        Some(c) => c,
                        None => return Some(crate::json_err(400, "Project name required")),
                    },
                }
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
            let bytes = crate::mesh_bin::project_to_save_bytes(&st.project);
            let tmp = dir.join(format!(".{filename}.saving"));
            // Write to a temp file, then swap it in (std::fs::rename replaces an existing file on Windows too).
            let write_res = fs::write(&tmp, &bytes).and_then(|_| fs::rename(&tmp, &target));
            if let Err(e) = write_res {
                let _ = fs::remove_file(&tmp);
                return Some(crate::json_err(500, format!("Could not save {}: {e}", target.display())));
            }
            persist_project_thumb(&target, &st);
            set_current_file_ref(Some(filename.clone()));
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
            if let Some(pth) = body.path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                return Some(open_from_path(state, pth));
            }
            if is_abs_str(&body.filename) {
                return Some(open_from_path(state, &body.filename));
            }
            if !valid_project_filename(&body.filename) {
                return Some(crate::json_err(400, "Invalid project filename"));
            }
            let dir = projects_dir();
            let target = dir.join(&body.filename);
            let bytes = match fs::read(&target) {
                Ok(b) => b,
                Err(e) => return Some(crate::json_err(404, format!("Could not read {}: {e}", target.display()))),
            };
            let proj: Project = match crate::mesh_bin::parse_project_json(&bytes).or_else(|_| crate::samples::parse_project_bytes(&bytes)) {
                Ok(p) => p,
                Err(e) => return Some(crate::json_err(400, format!("{} is not a valid ChipCAD project: {e}", body.filename))),
            };
            let mut st = state.lock().unwrap();
            st.push_undo();
            st.project = proj;
            crate::history::prepare_loaded_project(&mut st.project);
            st.rebuild_all();
            st.synthesize_history_if_empty();
            set_current_file_ref(Some(body.filename.clone()));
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
            let f = v.get("path").and_then(|x| x.as_str()).or_else(|| v.get("filename").and_then(|x| x.as_str())).map(|s| s.to_string()).filter(|s| valid_current_ref(s));
            set_current_file_ref(f);
            let st = state.lock().unwrap();
            Some(crate::json_ok(&current_file_json(&st)))
        }
        (Method::Post, "/api/projects/new") => {
            let mut st = state.lock().unwrap();
            st.push_undo();
            st.project = Project::new_default();
            st.rebuild_all();
            set_current_file_ref(None);
            Some(crate::json_ok(&st.state_dto()))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // CURRENT_FILE is process-global; serialize these tests.
    static TEST_LOCK: Mutex<()> = Mutex::new(());

    fn resp_json(r: Response<std::io::Cursor<Vec<u8>>>) -> (u16, serde_json::Value) {
        let status = r.status_code().0;
        let mut data = r.into_reader().into_inner();
        let v = serde_json::from_slice(&data).unwrap_or(serde_json::Value::Null);
        data.clear();
        (status, v)
    }

    fn temp_root(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("chipcad-cc131-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn cc131_save_and_open_outside_projects_folder() {
        let _g = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let root = temp_root("ext");
        let state = Mutex::new(AppState::new());
        state.lock().unwrap().project.name = "Untitled".into();

        // Save As to a nested folder that does not exist yet, name without extension.
        let want = root.join("Desktop").join("Jobs").join("TestPart.chipcad.json");
        let raw = root.join("Desktop").join("Jobs").join("TestPart");
        let (code, v) = resp_json(save_to_path(&state, &raw.to_string_lossy(), false));
        assert_eq!(code, 200, "{v}");
        assert!(want.is_file(), "file written to external folder");
        assert_eq!(v["filename"].as_str().unwrap(), want.to_string_lossy());
        assert_eq!(state.lock().unwrap().project.name, "TestPart");
        let cur = current_file_ref().unwrap();
        assert!(Path::new(&cur).is_absolute());
        assert_eq!(current_path().unwrap(), want);

        // Plain Save (no name) writes back to that exact external file.
        let before = fs::read(&want).unwrap();
        state.lock().unwrap().project.name = "TestPart renamed".into();
        let target = resolve_current(&cur);
        let bytes = serde_json::to_vec_pretty(&state.lock().unwrap().project).unwrap();
        atomic_write(&target, &bytes).unwrap();
        let after = fs::read(&want).unwrap();
        assert_ne!(before, after);
        let back: Project = serde_json::from_slice(&after).unwrap();
        assert_eq!(back.name, "TestPart renamed");

        // Saving a different project over it without overwrite -> 409; with overwrite -> ok.
        set_current_file_ref(None);
        let (code, v) = resp_json(save_to_path(&state, &want.to_string_lossy(), false));
        assert_eq!(code, 409, "{v}");
        let (code, _) = resp_json(save_to_path(&state, &want.to_string_lossy(), true));
        assert_eq!(code, 200);
        // Save As names the project after the chosen file.
        assert_eq!(state.lock().unwrap().project.name, "TestPart");

        // Open it back from the external path.
        set_current_file_ref(None);
        state.lock().unwrap().project.name = "Something else".into();
        let (code, v) = resp_json(open_from_path(&state, &want.to_string_lossy()));
        assert_eq!(code, 200, "{v}");
        assert_eq!(state.lock().unwrap().project.name, "TestPart");
        assert_eq!(current_file_ref().unwrap(), want.to_string_lossy());

        // Relative paths are rejected.
        assert!(normalize_save_path("relative/Part").is_err());
        let _ = fs::remove_dir_all(&root);
        set_current_file_ref(None);
    }

    #[test]
    fn cc131_files_inside_projects_folder_keep_bare_filename() {
        let _g = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = projects_dir();
        let inside = dir.join("CC131 Inside.chipcad.json");
        assert_eq!(current_ref_for(&inside), "CC131 Inside.chipcad.json");
        let outside = std::env::temp_dir().join("elsewhere").join("X.chipcad.json");
        assert_eq!(current_ref_for(&outside), outside.to_string_lossy());
        assert!(valid_current_ref("A.chipcad.json"));
        assert!(valid_current_ref(&outside.to_string_lossy()));
        assert!(!valid_current_ref("../A.chipcad.json"));
    }
}
