//! Bundled Sample Projects: locate web/samples, gunzip .chipcad.json.gz files,
//! and serve decompressed project JSON to the browser.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Deserialize;
use tiny_http::{Method, Request, Response};

use crate::model::{AppState, Project};

#[derive(Debug, Deserialize)]
struct CatalogFile {
    #[serde(default)]
    samples: Vec<CatalogSample>,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct CatalogSample {
    id: String,
    #[serde(default)]
    title: String,
    file: String,
    #[serde(default)]
    bundled: bool,
}

/// Directory that holds catalog.json and the bundled .gz sample projects.
pub fn samples_dir(web_dir: &Option<PathBuf>) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(dir) = web_dir {
        candidates.push(dir.join("samples"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.join("web").join("samples"));
            candidates.push(parent.join("samples"));
        }
    }
    candidates.push(PathBuf::from("web").join("samples"));
    candidates.push(PathBuf::from("samples"));
    candidates.into_iter().find(|p| p.join("catalog.json").is_file() || p.is_dir())
}

pub fn gunzip_if_needed(bytes: &[u8]) -> Result<Vec<u8>, String> {
    if bytes.len() >= 2 && bytes[0] == 0x1f && bytes[1] == 0x8b {
        let mut decoder = flate2::read::GzDecoder::new(bytes);
        let mut out = Vec::new();
        decoder
            .read_to_end(&mut out)
            .map_err(|e| format!("Could not decompress this sample project: {e}"))?;
        Ok(out)
    } else {
        Ok(bytes.to_vec())
    }
}

pub fn parse_project_bytes(bytes: &[u8]) -> Result<Project, String> {
    let json = gunzip_if_needed(bytes)?;
    crate::mesh_bin::parse_project_json(&json).map_err(|e| {
        format!("This file is not a valid ChipCAD project ({e})")
    })
}

fn load_catalog(dir: &Path) -> Result<CatalogFile, String> {
    let path = dir.join("catalog.json");
    let bytes = fs::read(&path).map_err(|_| {
        "The sample catalog is missing from this ChipCAD install.".to_string()
    })?;
    serde_json::from_slice(&bytes).map_err(|e| format!("The sample catalog could not be read ({e})"))
}

fn safe_sample_filename(name: &str) -> bool {
    if name.is_empty() || name.contains("..") || name.contains('/') || name.contains('\\') {
        return false;
    }
    name.ends_with(".chipcad.json.gz")
        || name.ends_with(".chipcad.json")
        || name.ends_with(".chipcad")
        || name.ends_with(".png")
        || name == "catalog.json"
}

pub fn read_sample_file(dir: &Path, file: &str) -> Result<Vec<u8>, String> {
    if !safe_sample_filename(file) {
        return Err("That sample file name is not valid.".into());
    }
    let path = dir.join(file);
    fs::read(&path).map_err(|_| {
        format!("The sample file “{file}” is missing from this ChipCAD install.")
    })
}

pub fn load_sample_project(web_dir: &Option<PathBuf>, id_or_file: &str) -> Result<(CatalogSample, Project, Vec<u8>), String> {
    let dir = samples_dir(web_dir).ok_or_else(|| {
        "ChipCAD could not find the Sample Projects folder. Reinstall ChipCAD or start it with --web-dir web.".to_string()
    })?;
    let catalog = load_catalog(&dir)?;
    let sample = catalog
        .samples
        .iter()
        .find(|s| s.id == id_or_file || s.file == id_or_file)
        .cloned()
        .ok_or_else(|| format!("There is no sample named “{id_or_file}”."))?;
    let bytes = read_sample_file(&dir, &sample.file)?;
    let json = gunzip_if_needed(&bytes)?;
    let project = parse_project_bytes(&json)?;
    Ok((sample, project, json))
}

/// Load every catalog sample that is present on disk. Used by tests and startup checks.
#[cfg_attr(not(test), allow(dead_code))]
pub fn load_all_present_samples(web_dir: &Option<PathBuf>) -> Result<Vec<(String, usize)>, String> {
    let dir = samples_dir(web_dir).ok_or_else(|| "Sample Projects folder not found".to_string())?;
    let catalog = load_catalog(&dir)?;
    let mut loaded = Vec::new();
    for sample in catalog.samples {
        let path = dir.join(&sample.file);
        if !path.is_file() {
            if sample.bundled {
                let label = if sample.title.is_empty() { sample.id.as_str() } else { sample.title.as_str() };
                let _ = sample.bundled;
                return Err(format!("Bundled sample “{label}” is missing ({})", sample.file));
            }
            continue;
        }
        let bytes = fs::read(&path).map_err(|e| format!("Could not read {}: {e}", sample.file))?;
        let project = parse_project_bytes(&bytes)?;
        if project.parts.is_empty() {
            return Err(format!("Sample “{}” has no parts", sample.id));
        }
        loaded.push((sample.id, project.parts.len()));
    }
    if loaded.is_empty() {
        return Err("No bundled sample projects were found".into());
    }
    Ok(loaded)
}

pub fn handle(
    req: &mut Request,
    method: &Method,
    path: &str,
    query: &str,
    web_dir: &Option<PathBuf>,
    state: &Mutex<AppState>,
) -> Option<Response<std::io::Cursor<Vec<u8>>>> {
    match (method, path) {
        (Method::Get, "/api/samples") | (Method::Get, "/api/samples/") => {
            let dir = match samples_dir(web_dir) {
                Some(d) => d,
                None => {
                    return Some(crate::json_err(
                        404,
                        "ChipCAD could not find the Sample Projects folder.",
                    ))
                }
            };
            match fs::read(dir.join("catalog.json")) {
                Ok(bytes) => Some(
                    Response::from_data(bytes)
                        .with_status_code(tiny_http::StatusCode(200))
                        .with_header(crate::header("Content-Type", "application/json; charset=utf-8"))
                        .with_header(crate::header("Cache-Control", "no-store")),
                ),
                Err(_) => Some(crate::json_err(
                    404,
                    "The sample catalog is missing from this ChipCAD install.",
                )),
            }
        }
        (Method::Get, "/api/samples/project") => {
            let id = crate::query_param(query, "id")
                .or_else(|| crate::query_param(query, "file"))
                .unwrap_or_default();
            if id.trim().is_empty() {
                return Some(crate::json_err(400, "Choose a sample project to open."));
            }
            match load_sample_project(web_dir, id.trim()) {
                Ok((_sample, _project, json)) => Some(
                    Response::from_data(json)
                        .with_status_code(tiny_http::StatusCode(200))
                        .with_header(crate::header("Content-Type", "application/json; charset=utf-8"))
                        .with_header(crate::header("Cache-Control", "no-store")),
                ),
                Err(e) => Some(crate::json_err(404, e)),
            }
        }
        (Method::Post, "/api/samples/open") => {
            let id = crate::query_param(query, "id").unwrap_or_default();
            let id = if id.trim().is_empty() {
                match crate::read_json::<serde_json::Value>(req) {
                    Ok(v) => v
                        .get("id")
                        .and_then(|x| x.as_str())
                        .unwrap_or("")
                        .to_string(),
                    Err(e) => return Some(crate::json_err(400, e)),
                }
            } else {
                id
            };
            if id.trim().is_empty() {
                return Some(crate::json_err(400, "Choose a sample project to open."));
            }
            match load_sample_project(web_dir, id.trim()) {
                Ok((_sample, project, _json)) => {
                    let mut st = state.lock().unwrap();
                    st.push_undo();
                    st.project = project;
                    st.rebuild_all();
                    Some(crate::json_ok(&st.state_dto()))
                }
                Err(e) => Some(crate::json_err(404, e)),
            }
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::AppState;

    fn repo_web() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("web")
    }

    #[test]
    fn every_bundled_sample_loads_as_a_project() {
        let web = repo_web();
        let loaded = load_all_present_samples(&Some(web.clone())).expect("samples should load");
        assert!(
            loaded.len() >= 8,
            "expected the bundled sample library, got {loaded:?}"
        );
        let catalog = load_catalog(&web.join("samples")).unwrap();
        for sample in catalog.samples.iter().filter(|s| s.bundled) {
            assert!(
                loaded.iter().any(|(id, _)| id == &sample.id),
                "bundled sample {} did not load",
                sample.id
            );
        }
        for (id, parts) in &loaded {
            assert!(*parts > 0, "{id} has no parts");
            let (_s, project, json) =
                load_sample_project(&Some(web.clone()), id).unwrap_or_else(|e| panic!("{id}: {e}"));
            assert!(!json.is_empty());
            let mut app = AppState::new();
            app.project = project;
            app.rebuild_all();
            assert_eq!(app.project.parts.len(), *parts);
        }
    }

    #[test]
    fn gzip_project_bytes_parse_the_same_as_plain_json() {
        let web = repo_web();
        let dir = web.join("samples");
        let gz = read_sample_file(&dir, "base-cabinet-2drawer-2door.chipcad.json.gz").unwrap();
        assert_eq!(&gz[..2], &[0x1f, 0x8b]);
        let from_gz = parse_project_bytes(&gz).unwrap();
        let plain = gunzip_if_needed(&gz).unwrap();
        let from_json = parse_project_bytes(&plain).unwrap();
        assert_eq!(from_gz.parts.len(), from_json.parts.len());
        assert!(from_gz.parts.len() >= 60);
    }

    #[test]
    fn missing_sample_id_is_a_human_readable_error() {
        let err = load_sample_project(&Some(repo_web()), "not-a-real-sample").unwrap_err();
        assert!(err.contains("no sample named"), "{err}");
        assert!(!err.contains("400"), "{err}");
    }
}
