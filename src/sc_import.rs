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

#[derive(Clone, Debug)]
pub struct ScComponent {
    pub id: u64,
    pub name: String,
    pub parent: u64,
}

#[derive(Clone, Debug)]
pub struct ScBodyRec {
    pub name: String,
    pub component: u64,
    pub feature: u64,
}

#[derive(Clone, Debug, Default)]
pub struct ScDesign {
    pub title: String,
    pub components: Vec<ScComponent>,
    pub bodies: Vec<ScBodyRec>,
    pub body_components: std::collections::BTreeMap<String, u64>,
}

pub fn import_sc(bytes: &[u8]) -> Result<Vec<ScPart>, String> {
    let design = read_design(bytes)?;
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
        steps.extend(inline_step_features(&document));
    }
    if steps.is_empty() {
        return Err("SolidCraft .sc file contained no blobs/*.step geometry".into());
    }
    let mut out = Vec::new();
    for (idx, (blob, step)) in steps.into_iter().enumerate() {
        let stem = blob.rsplit('/').next().unwrap_or("Part").trim_end_matches(".step").trim_end_matches(".stp");
        let hash_name = stem.len() >= 32 && stem.chars().all(|c| c.is_ascii_hexdigit());
        let body = design.bodies.get(idx);
        let info = meta.get(idx).cloned().unwrap_or_default();
        let name = if let Some(body) = body.filter(|b| !b.name.trim().is_empty()) {
            body.name.clone()
        } else if !info.0.is_empty() && !(info.0.len() >= 32 && info.0.chars().all(|c| c.is_ascii_hexdigit())) {
            info.0
        } else if !hash_name {
            stem.to_string()
        } else {
            format!("Body {}", idx + 1)
        };
        let parent_name = body.and_then(|b| component_name(&design, owner_component(&design, b)));
        out.push(ScPart { name, color: info.1.or_else(|| body_color(&document, body.map(|b| b.name.as_str()).unwrap_or(""))), step, parent_name });
    }
    Ok(out)
}

pub fn read_design(bytes: &[u8]) -> Result<ScDesign, String> {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|e| format!("Not a SolidCraft .sc archive: {e}"))?;
    let document = read_zip_text(&mut zip, "document.json").unwrap_or_default();
    let model = read_zip_text(&mut zip, "cache/model.json").unwrap_or_default();
    let mut design = ScDesign::default();
    if let Ok(v) = serde_json::from_str::<Value>(&document) {
        design.title = v.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string();
        if let Some(comps) = v.get("components").and_then(|c| c.as_array()) {
            for c in comps {
                design.components.push(ScComponent {
                    id: c.get("id").and_then(|x| x.as_u64()).unwrap_or(0),
                    name: c.get("name").and_then(|x| x.as_str()).unwrap_or("Part").to_string(),
                    parent: c.get("parent").and_then(|x| x.as_u64()).unwrap_or(0),
                });
            }
        }
        if let Some(map) = v.get("body_components").and_then(|c| c.as_object()) {
            for (name, id) in map {
                if let Some(cid) = id.as_u64() {
                    design.body_components.insert(name.clone(), cid);
                }
            }
        }
    }
    if let Ok(v) = serde_json::from_str::<Value>(&model) {
        if let Some(bodies) = v.pointer("/model/model_bodies").and_then(|b| b.as_array()) {
            for b in bodies {
                design.bodies.push(ScBodyRec {
                    name: b.get("name").and_then(|x| x.as_str()).unwrap_or("Body").to_string(),
                    component: b.get("component").and_then(|x| x.as_u64()).unwrap_or(0),
                    feature: b.get("feature").and_then(|x| x.as_u64()).unwrap_or(0),
                });
            }
        }
    }
    Ok(design)
}

pub fn cached_body_slices(bytes: &[u8]) -> Result<Vec<Vec<u8>>, String> {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|e| format!("Not a SolidCraft .sc archive: {e}"))?;
    let model = read_zip_text(&mut zip, "cache/model.json").ok_or_else(|| "SolidCraft .sc file has no cached model".to_string())?;
    let v: Value = serde_json::from_str(&model).map_err(|e| format!("Could not read cached model: {e}"))?;
    let slices = v.get("slices").and_then(|s| s.as_array()).ok_or_else(|| "Cached model has no body slices".to_string())?;
    let bodies = v.get("bodies").and_then(|s| s.as_array()).ok_or_else(|| "Cached model has no bodies".to_string())?;
    let mut bin = Vec::new();
    zip.by_name("cache/bodies.bin")
        .map_err(|_| "SolidCraft .sc file has no cache/bodies.bin".to_string())?
        .read_to_end(&mut bin)
        .map_err(|e| format!("Could not read cached bodies: {e}"))?;
    let mut out = Vec::new();
    for body in bodies {
        let slice_idx = body.as_array().and_then(|a| a.first()).and_then(|x| x.as_u64()).unwrap_or(0) as usize;
        let slice = slices.get(slice_idx).and_then(|s| s.as_array()).ok_or_else(|| "Cached body slice is missing".to_string())?;
        let off = slice.first().and_then(|x| x.as_u64()).unwrap_or(0) as usize;
        let len = slice.get(1).and_then(|x| x.as_u64()).unwrap_or(0) as usize;
        if off + len > bin.len() {
            return Err("Cached body slice is out of range".into());
        }
        out.push(bin[off..off + len].to_vec());
    }
    if out.is_empty() {
        return Err("Cached model contained no bodies".into());
    }
    Ok(out)
}

pub fn owner_component(design: &ScDesign, body: &ScBodyRec) -> u64 {
    if body.component != 0 {
        return body.component;
    }
    design.body_components.get(&body.name).copied().unwrap_or(0)
}

pub fn component_name(design: &ScDesign, id: u64) -> Option<String> {
    if id == 0 {
        return None;
    }
    design.components.iter().find(|c| c.id == id).map(|c| c.name.clone())
}

pub fn hierarchy_tree(design: &ScDesign, part_ids: &[String], part_names: &[String]) -> Option<crate::part_tree::PartNode> {
    if part_ids.is_empty() {
        return None;
    }
    let title = if design.title.trim().is_empty() { "Imported Part" } else { design.title.trim() };
    let mut root = crate::part_tree::PartNode::branch("sc-root", title);
    let mut comp_nodes: std::collections::BTreeMap<u64, crate::part_tree::PartNode> = std::collections::BTreeMap::new();
    for c in &design.components {
        comp_nodes.insert(c.id, crate::part_tree::PartNode::branch(format!("sc-c{}", c.id), c.name.clone()));
    }
    for (i, id) in part_ids.iter().enumerate() {
        let name = part_names.get(i).cloned().unwrap_or_else(|| format!("Body {}", i + 1));
        let leaf = crate::part_tree::PartNode::leaf(format!("sc-b{i}"), name, id.clone());
        let owner = design.bodies.get(i).map(|b| owner_component(design, b)).unwrap_or(0);
        if owner != 0 {
            if let Some(node) = comp_nodes.get_mut(&owner) {
                node.children.push(leaf);
                continue;
            }
        }
        root.children.push(leaf);
    }
    // Nest components under their parents, deepest last.
    let mut pending: Vec<u64> = design.components.iter().map(|c| c.id).collect();
    pending.sort_by_key(|id| component_depth(design, *id));
    for id in pending.into_iter().rev() {
        let Some(node) = comp_nodes.remove(&id) else { continue };
        if node.children.is_empty() {
            continue;
        }
        let parent = design.components.iter().find(|c| c.id == id).map(|c| c.parent).unwrap_or(0);
        if parent != 0 {
            if let Some(p) = comp_nodes.get_mut(&parent) {
                p.children.push(node);
                continue;
            }
        }
        root.children.push(node);
    }
    if root.children.is_empty() {
        None
    } else {
        Some(root)
    }
}

fn component_depth(design: &ScDesign, id: u64) -> usize {
    let mut depth = 0;
    let mut cur = id;
    let mut guard = 0;
    while cur != 0 && guard < 64 {
        guard += 1;
        depth += 1;
        cur = design.components.iter().find(|c| c.id == cur).map(|c| c.parent).unwrap_or(0);
    }
    depth
}

fn inline_step_features(document: &str) -> Vec<(String, String)> {
    let Ok(v) = serde_json::from_str::<Value>(document) else { return Vec::new() };
    let mut out = Vec::new();
    let Some(features) = v.get("features").and_then(|f| f.as_array()) else { return out };
    for f in features {
        let step = f.pointer("/kind/Import/step").or_else(|| f.get("step")).and_then(|s| s.as_str()).unwrap_or("");
        if step.contains("ISO-10303-21") {
            let name = f.get("name").and_then(|n| n.as_str()).unwrap_or("Import");
            out.push((name.to_string(), step.to_string()));
        }
    }
    out
}

pub fn body_color_of(bytes: &[u8], body: &str) -> Option<String> {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).ok()?;
    let document = read_zip_text(&mut zip, "document.json")?;
    body_color(&document, body)
}

fn body_color(document: &str, body: &str) -> Option<String> {
    let v: Value = serde_json::from_str(document).ok()?;
    let c = v.pointer(&format!("/appearances/bodies/{body}/color"))?.as_array()?;
    if c.len() < 3 {
        return None;
    }
    Some(format!(
        "#{:02x}{:02x}{:02x}",
        c[0].as_u64().unwrap_or(0),
        c[1].as_u64().unwrap_or(0),
        c[2].as_u64().unwrap_or(0)
    ))
}

/// Nested Part tree from `document.json` or `cache/model.json`, any depth.
pub fn import_sc_tree(bytes: &[u8]) -> Option<crate::part_tree::PartNode> {
    if let Ok(design) = read_design(bytes) {
        if !design.components.is_empty() || design.bodies.len() > 1 {
            let ids: Vec<String> = (0..design.bodies.len().max(1)).map(|i| format!("pending-{i}")).collect();
            let names: Vec<String> = if design.bodies.is_empty() {
                vec![design.title.clone()]
            } else {
                design.bodies.iter().map(|b| b.name.clone()).collect()
            };
            if let Some(tree) = hierarchy_tree(&design, &ids, &names) {
                return Some(tree);
            }
        }
    }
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
