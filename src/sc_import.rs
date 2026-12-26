//! SolidCraft `.sc` project import.
//!
//! An `.sc` file is a ZIP archive with `document.json`, `blobs/*.step`,
//! `cache/model.json`, and `cache/bodies.bin`. Part names and colors come from
//! the JSON documents; solid geometry comes from the embedded STEP files.

use std::io::{Cursor, Read};

use serde_json::Value;
use zip::ZipArchive;

#[derive(Clone, Debug)]
pub struct ScPart {
    pub name: String,
    pub color: Option<String>,
    pub step: String,
    pub parent_name: Option<String>,
}

pub fn import_sc(bytes: &[u8]) -> Result<Vec<ScPart>, String> {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|e| format!("Not a SolidCraft .sc archive: {e}"))?;
    let document = read_zip_text(&mut zip, "document.json").unwrap_or_default();
    let model = read_zip_text(&mut zip, "cache/model.json").unwrap_or_default();
    let meta = parse_part_meta(&document, &model);

    let mut steps = Vec::new();
    for i in 0..zip.len() {
        let mut file = zip.by_index(i).map_err(|e| format!("Could not read .sc entry: {e}"))?;
        let name = file.name().replace('\\', "/");
        let lower = name.to_ascii_lowercase();
        if lower.starts_with("blobs/") && (lower.ends_with(".step") || lower.ends_with(".stp")) {
            let mut text = String::new();
            file.read_to_string(&mut text).map_err(|e| format!("Could not read {name}: {e}"))?;
            if text.contains("ISO-10303-21") {
                steps.push((name, text));
            }
        }
    }
    if steps.is_empty() {
        return Err("SolidCraft .sc file contained no blobs/*.step geometry".into());
    }
    let mut out = Vec::new();
    for (idx, (blob, step)) in steps.into_iter().enumerate() {
        let stem = blob.rsplit('/').next().unwrap_or("Part").trim_end_matches(".step").trim_end_matches(".stp");
        let info = meta.get(idx).cloned().unwrap_or_default();
        let name = if !info.0.is_empty() { info.0 } else { stem.to_string() };
        out.push(ScPart { name, color: info.1, step, parent_name: None });
    }
    Ok(out)
}

/// Nested Part tree from `document.json` or `cache/model.json`, any depth.
pub fn import_sc_tree(bytes: &[u8]) -> Option<crate::part_tree::PartNode> {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).ok()?;
    let document = read_zip_text(&mut zip, "document.json").unwrap_or_default();
    if let Some(tree) = crate::part_tree::tree_from_sc_json(&document) {
        return Some(tree);
    }
    let model = read_zip_text(&mut zip, "cache/model.json").unwrap_or_default();
    crate::part_tree::tree_from_sc_json(&model)
}

fn read_zip_text(zip: &mut ZipArchive<Cursor<&[u8]>>, path: &str) -> Option<String> {
    let mut file = zip.by_name(path).ok()?;
    let mut text = String::new();
    file.read_to_string(&mut text).ok()?;
    Some(text)
}

fn parse_part_meta(document: &str, model: &str) -> Vec<(String, Option<String>)> {
    let mut out = Vec::new();
    for src in [document, model] {
        if src.trim().is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(src) else { continue };
        collect_parts(&v, &mut out);
        if !out.is_empty() {
            return out;
        }
    }
    out
}

fn collect_parts(v: &Value, out: &mut Vec<(String, Option<String>)>) {
    match v {
        Value::Array(items) => {
            for item in items {
                collect_parts(item, out);
            }
        }
        Value::Object(map) => {
            let name = map.get("name").or_else(|| map.get("label")).and_then(|x| x.as_str()).unwrap_or("").trim();
            let looks_part = map.contains_key("body") || map.contains_key("bodies") || map.contains_key("color") || map.get("kind").and_then(|k| k.as_str()) == Some("part") || map.contains_key("blob");
            if !name.is_empty() && looks_part {
                let color = map.get("color").and_then(|c| c.as_str()).map(|s| s.to_string());
                out.push((name.to_string(), color));
            }
            for key in ["parts", "bodies", "children", "features", "document"] {
                if let Some(child) = map.get(key) {
                    collect_parts(child, out);
                }
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    #[test]
    fn sc_zip_reads_step_blob_and_part_name() {
        let mut buf = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut buf);
            let opt = SimpleFileOptions::default();
            zip.start_file("document.json", opt).unwrap();
            zip.write_all(br##"{"parts":[{"name":"Side Panel","color":"#c4a574","blob":"blobs/side.step"}]}"##).unwrap();
            zip.start_file("blobs/side.step", opt).unwrap();
            zip.write_all(b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n").unwrap();
            zip.start_file("cache/model.json", opt).unwrap();
            zip.write_all(b"{}").unwrap();
            zip.finish().unwrap();
        }
        let parts = import_sc(buf.get_ref()).unwrap();
        assert_eq!(parts.len(), 1);
        assert_eq!(parts[0].name, "Side Panel");
        assert_eq!(parts[0].color.as_deref(), Some("#c4a574"));
        assert!(parts[0].step.contains("ISO-10303-21"));
    }

    #[test]
    fn sc_zip_keeps_each_named_piece() {
        let mut buf = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut buf);
            let opt = SimpleFileOptions::default();
            zip.start_file("document.json", opt).unwrap();
            zip.write_all(br##"{"parts":[{"name":"Jaw","color":"#111111","blob":"blobs/jaw.step"},{"name":"Bar","color":"#222222","blob":"blobs/bar.step"}]}"##).unwrap();
            zip.start_file("blobs/jaw.step", opt).unwrap();
            zip.write_all(b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n").unwrap();
            zip.start_file("blobs/bar.step", opt).unwrap();
            zip.write_all(b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n").unwrap();
            zip.finish().unwrap();
        }
        let parts = import_sc(buf.get_ref()).unwrap();
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0].name, "Jaw");
        assert_eq!(parts[1].name, "Bar");
    }
}
