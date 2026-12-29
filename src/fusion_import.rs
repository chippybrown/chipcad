//! Fusion 360 `chipcad-fusion-v1` export importer.
//!
//! Reads `design.json` plus optional `.step` / `.3mf`, `parts/`, and
//! `sketches/*.dxf`. Reference Parts stay rigid props. Sketch curves and text
//! come from DXF when present, otherwise from the curves stored in `design.json`.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::history::SketchRecord;
use crate::mesh_io;
use crate::model::{AppState, Part, PartBase};

pub fn is_fusion_export(path: &Path) -> bool {
    design_json_path(path).is_some()
}

pub fn design_json_path(path: &Path) -> Option<PathBuf> {
    if path.is_file() {
        let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
        if name.eq_ignore_ascii_case("design.json") && looks_like_fusion_json(path) {
            return Some(path.to_path_buf());
        }
        return None;
    }
    let candidate = path.join("design.json");
    if candidate.is_file() && looks_like_fusion_json(&candidate) {
        Some(candidate)
    } else {
        None
    }
}

fn looks_like_fusion_json(path: &Path) -> bool {
    let Ok(text) = fs::read_to_string(path) else { return false };
    text.contains("chipcad-fusion-v1")
}

pub fn import_fusion_export(state: &mut AppState, path: &Path) -> Result<Vec<String>, String> {
    let design_path = design_json_path(path).ok_or_else(|| {
        "This folder is not a Fusion export. Expected design.json with schema chipcad-fusion-v1.".to_string()
    })?;
    let root = design_path.parent().unwrap_or(path);
    let text = fs::read_to_string(&design_path).map_err(|e| e.to_string())?;
    let doc: Value = serde_json::from_str(&text).map_err(|e| format!("Could not read design.json: {e}"))?;
    if doc.get("schema_version").and_then(|v| v.as_str()) != Some("chipcad-fusion-v1") {
        return Err("design.json is not a chipcad-fusion-v1 Fusion export.".into());
    }

    state.push_undo();
    let design_name = doc
        .get("design_name")
        .and_then(|v| v.as_str())
        .unwrap_or("Fusion Design")
        .to_string();

    let part_files = index_part_files(&doc, root);
    let mut ids = Vec::new();
    if let Some(tree) = doc.pointer("/occurrences/tree").and_then(|v| v.as_array()) {
        for node in tree {
            import_occurrence(state, root, node, &part_files, None, &mut ids)?;
        }
    }
    if ids.is_empty() {
        if let Some(bodies) = doc.pointer("/occurrences/root/brep_bodies").and_then(|v| v.as_array()) {
            for body in bodies {
                if let Some(id) = insert_bbox_part(state, body, design_name.as_str(), false)? {
                    ids.push(id);
                }
            }
        }
    }
    if ids.is_empty() {
        if let Some(step_rel) = doc.pointer("/files/whole/step").and_then(|v| v.as_str()) {
            let step_path = root.join(step_rel);
            if step_path.is_file() {
                let step = fs::read_to_string(&step_path).map_err(|e| e.to_string())?;
                let imported = state.import_step(&step, &design_name)?;
                ids.extend(imported);
            }
        }
    }
    if ids.is_empty() {
        return Err("The Fusion export had no component geometry ChipCAD could place.".into());
    }

    import_sketches(state, root, &doc)?;
    write_parameters(state, &doc);
    if ids.len() > 1 {
        state.group_parts_as_subparts(&design_name, &ids);
    }
    state.record_history(
        "import_fusion",
        "import",
        &format!("Import Fusion {design_name}"),
        json!({ "design": design_name, "ids": ids, "path": design_path.to_string_lossy() }),
        ids.first().cloned(),
        None,
        None,
    );
    Ok(ids)
}

fn index_part_files(doc: &Value, root: &Path) -> HashMap<String, PathBuf> {
    let mut map = HashMap::new();
    if let Some(parts) = doc.pointer("/files/parts").and_then(|v| v.as_array()) {
        for part in parts {
            let key = part.get("component_key").and_then(|v| v.as_str()).unwrap_or("");
            let rel = part
                .get("step")
                .and_then(|v| v.as_str())
                .or_else(|| part.get("3mf").and_then(|v| v.as_str()));
            if key.is_empty() || rel.is_none() {
                continue;
            }
            let path = root.join(rel.unwrap());
            if path.is_file() {
                map.insert(key.to_string(), path);
            }
        }
    }
    map
}

fn import_occurrence(
    state: &mut AppState,
    root: &Path,
    node: &Value,
    part_files: &HashMap<String, PathBuf>,
    parent_ref: Option<&str>,
    ids: &mut Vec<String>,
) -> Result<(), String> {
    let name = node
        .get("occurrence_name")
        .or_else(|| node.get("component_name"))
        .and_then(|v| v.as_str())
        .unwrap_or("Part")
        .to_string();
    let is_ref = node.get("is_reference_part").and_then(|v| v.as_bool()).unwrap_or(false)
        || node.get("is_referenced_component").and_then(|v| v.as_bool()).unwrap_or(false)
        || parent_ref.is_some();
    let children = node.get("children").and_then(|v| v.as_array());
    let has_children = children.map(|c| !c.is_empty()).unwrap_or(false);
    let visible = node.get("is_visible").and_then(|v| v.as_bool()).unwrap_or(true)
        && node.get("is_light_bulb_on").and_then(|v| v.as_bool()).unwrap_or(true);

    if has_children {
        let group = if is_ref {
            Some(format!("ref_fusion_{}", ids.len() + 1))
        } else {
            parent_ref.map(|s| s.to_string())
        };
        if let Some(kids) = children {
            let before = ids.len();
            for child in kids {
                import_occurrence(state, root, child, part_files, group.as_deref().or(parent_ref), ids)?;
            }
            if is_ref {
                let group_ids = ids[before..].to_vec();
                if !group_ids.is_empty() {
                    state.mark_imported_reference(&group_ids, Some(name.clone()));
                    for id in &group_ids {
                        if let Some(part) = state.project.parts.iter_mut().find(|p| p.id == *id) {
                            part.is_reference = true;
                            part.reference_group = group.clone();
                            part.reference_source = Some(name.clone());
                        }
                    }
                }
            }
        }
        return Ok(());
    }

    let key = node.get("component_key").and_then(|v| v.as_str()).unwrap_or("");
    let color = node
        .get("component_color_hex")
        .and_then(|v| v.as_str())
        .unwrap_or("#94a3b8")
        .to_string();
    let xf = world_matrix_mm(node);
    let mut mesh = None;
    if let Some(path) = part_files.get(key) {
        mesh = mesh_from_part_file(path).ok();
    }
    if mesh.is_none() {
        mesh = bbox_mesh(node);
    }
    let Some((mut positions, mut normals, indices)) = mesh else {
        return Ok(());
    };
    transform_positions(&mut positions, &mut normals, &xf);
    let id = state.project.alloc_id("part");
    state.project.parts.push(Part {
        id: id.clone(),
        name: name.clone(),
        visible,
        color,
        material: node.get("material").and_then(|v| v.as_str()).map(|s| s.to_string()),
        history_enabled: true,
        is_reference: is_ref,
        reference_source: if is_ref { Some(name.clone()) } else { None },
        reference_group: parent_ref.map(|s| s.to_string()),
        base: PartBase::Mesh {
            positions,
            normals,
            indices,
            source_name: name,
            mesh_bin: None,
        },
        steps: Vec::new(),
        replica_group: None,
        replica_pose: None,
    });
    state.rebuild_part(&id)?;
    ids.push(id);
    let _ = root;
    Ok(())
}

fn mesh_from_part_file(path: &Path) -> Result<(Vec<f32>, Vec<f32>, Vec<u32>), String> {
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    if ext == "step" || ext == "stp" {
        let text = fs::read_to_string(path).map_err(|e| e.to_string())?;
        let imported = crate::io::import_step(&text, path.file_name().and_then(|s| s.to_str()).unwrap_or("part.step"))?;
        let mut positions = Vec::new();
        let mut normals = Vec::new();
        let mut indices = Vec::new();
        for ip in imported {
            let ev = crate::model::tessellate_body(ip.body)?;
            let base = (positions.len() / 3) as u32;
            positions.extend_from_slice(&ev.mesh.positions);
            normals.extend_from_slice(&ev.mesh.normals);
            indices.extend(ev.mesh.indices.iter().map(|i| i + base));
        }
        if indices.len() < 3 {
            return Err("STEP part had no triangles".into());
        }
        return Ok((positions, normals, indices));
    }
    Err("Unsupported Fusion part file".into())
}

fn insert_bbox_part(state: &mut AppState, node: &Value, fallback_name: &str, is_ref: bool) -> Result<Option<String>, String> {
    let Some((positions, normals, indices)) = bbox_mesh(node) else { return Ok(None) };
    let name = node.get("name").and_then(|v| v.as_str()).unwrap_or(fallback_name).to_string();
    let id = state.project.alloc_id("part");
    state.project.parts.push(Part {
        id: id.clone(),
        name: name.clone(),
        visible: true,
        color: "#94a3b8".into(),
        material: None,
        history_enabled: true,
        is_reference: is_ref,
        reference_source: None,
        reference_group: None,
        base: PartBase::Mesh {
            positions,
            normals,
            indices,
            source_name: name,
            mesh_bin: None,
        },
        steps: Vec::new(),
        replica_group: None,
        replica_pose: None,
    });
    state.rebuild_part(&id)?;
    Ok(Some(id))
}

fn bbox_mesh(node: &Value) -> Option<(Vec<f32>, Vec<f32>, Vec<u32>)> {
    let min = xyz_mm(node.pointer("/bounding_box/min"))?;
    let max = xyz_mm(node.pointer("/bounding_box/max"))?;
    let (positions, normals, indices) = box_mesh(min, max);
    Some((positions, normals, indices))
}

fn box_mesh(min: [f64; 3], max: [f64; 3]) -> (Vec<f32>, Vec<f32>, Vec<u32>) {
    let c = [
        [min[0], min[1], min[2]],
        [max[0], min[1], min[2]],
        [max[0], max[1], min[2]],
        [min[0], max[1], min[2]],
        [min[0], min[1], max[2]],
        [max[0], min[1], max[2]],
        [max[0], max[1], max[2]],
        [min[0], max[1], max[2]],
    ];
    let faces = [
        ([0, 1, 2, 3], [0.0, 0.0, -1.0]),
        ([4, 7, 6, 5], [0.0, 0.0, 1.0]),
        ([0, 4, 5, 1], [0.0, -1.0, 0.0]),
        ([3, 2, 6, 7], [0.0, 1.0, 0.0]),
        ([0, 3, 7, 4], [-1.0, 0.0, 0.0]),
        ([1, 5, 6, 2], [1.0, 0.0, 0.0]),
    ];
    let mut positions = Vec::new();
    let mut normals = Vec::new();
    let mut indices = Vec::new();
    for (idx, n) in faces {
        let base = (positions.len() / 3) as u32;
        for i in idx {
            positions.extend_from_slice(&[c[i][0] as f32, c[i][1] as f32, c[i][2] as f32]);
            normals.extend_from_slice(&[n[0] as f32, n[1] as f32, n[2] as f32]);
        }
        indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    }
    (positions, normals, indices)
}

fn world_matrix_mm(node: &Value) -> [[f64; 4]; 4] {
    let mut m = [
        [1.0, 0.0, 0.0, 0.0],
        [0.0, 1.0, 0.0, 0.0],
        [0.0, 0.0, 1.0, 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ];
    let Some(rows) = node.pointer("/world_transform_4x4/mm").and_then(|v| v.as_array()) else {
        return m;
    };
    for r in 0..4 {
        let Some(row) = rows.get(r).and_then(|v| v.as_array()) else { continue };
        for c in 0..4 {
            if let Some(v) = row.get(c).and_then(|v| v.as_f64()) {
                m[r][c] = v;
            }
        }
    }
    m
}

fn transform_positions(positions: &mut [f32], normals: &mut [f32], m: &[[f64; 4]; 4]) {
    for p in positions.chunks_exact_mut(3) {
        let x = p[0] as f64;
        let y = p[1] as f64;
        let z = p[2] as f64;
        p[0] = (m[0][0] * x + m[0][1] * y + m[0][2] * z + m[0][3]) as f32;
        p[1] = (m[1][0] * x + m[1][1] * y + m[1][2] * z + m[1][3]) as f32;
        p[2] = (m[2][0] * x + m[2][1] * y + m[2][2] * z + m[2][3]) as f32;
    }
    for n in normals.chunks_exact_mut(3) {
        let x = n[0] as f64;
        let y = n[1] as f64;
        let z = n[2] as f64;
        let nx = m[0][0] * x + m[0][1] * y + m[0][2] * z;
        let ny = m[1][0] * x + m[1][1] * y + m[1][2] * z;
        let nz = m[2][0] * x + m[2][1] * y + m[2][2] * z;
        let len = (nx * nx + ny * ny + nz * nz).sqrt().max(1e-9);
        n[0] = (nx / len) as f32;
        n[1] = (ny / len) as f32;
        n[2] = (nz / len) as f32;
    }
}

fn xyz_mm(v: Option<&Value>) -> Option<[f64; 3]> {
    let arr = v?.get("mm")?.as_array()?;
    Some([
        arr.first()?.as_f64()?,
        arr.get(1)?.as_f64()?,
        arr.get(2)?.as_f64()?,
    ])
}

fn import_sketches(state: &mut AppState, root: &Path, doc: &Value) -> Result<(), String> {
    let sketch_dir = root.join("sketches");
    if sketch_dir.is_dir() {
        if let Ok(entries) = fs::read_dir(&sketch_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|s| s.to_str()).unwrap_or("").eq_ignore_ascii_case("dxf") {
                    if let Ok(text) = fs::read_to_string(&path) {
                        if let Ok(shapes) = crate::dxf_svg::parse_dxf(&text) {
                            for (i, shape) in shapes.into_iter().enumerate() {
                                let id = format!("sk_fusion_{}_{i}", state.project.sketches.len() + 1);
                                state.project.sketches.push(SketchRecord {
                                    id: id.clone(),
                                    tool: "dxf_svg".into(),
                                    kind: shape.kind.clone(),
                                    data: json!({
                                        "id": id,
                                        "kind": shape.kind,
                                        "points": shape.points,
                                        "closed": shape.closed,
                                        "layer": shape.layer,
                                        "source": "fusion-dxf"
                                    }),
                                });
                            }
                        }
                    }
                }
            }
        }
    }
    let Some(sketches) = doc.get("sketches").and_then(|v| v.as_array()) else {
        import_top_level_texts(state, doc);
        return Ok(());
    };
    for sk in sketches {
        if sk.get("is_visible").and_then(|v| v.as_bool()) == Some(false) {
            // Hidden Fusion sketches still carry CNC artwork; keep them and let the viewport draw them.
        }
        let name = sk.get("name").and_then(|v| v.as_str()).unwrap_or("Sketch");
        let plane = sketch_plane(sk);
        if let Some(curves) = sk.get("curves").and_then(|v| v.as_array()) {
            for (i, curve) in curves.iter().enumerate() {
                if curve.get("is_visible").and_then(|v| v.as_bool()) == Some(false) {
                    continue;
                }
                let world = curve_world_points(curve, &plane);
                if world.len() < 2 {
                    continue;
                }
                let id = format!("sk_fusion_{name}_{i}");
                let kind = curve.get("type").and_then(|v| v.as_str()).unwrap_or("polyline");
                let uv: Vec<[f64; 2]> = world.iter().map(|p| world_to_uv(p, &plane)).collect();
                state.project.sketches.push(SketchRecord {
                    id: id.clone(),
                    tool: "spline".into(),
                    kind: "polyline".into(),
                    data: json!({
                        "id": id,
                        "kind": "polyline",
                        "name": name,
                        "points": uv,
                        "worldPoints": world,
                        "planeOrigin": plane.origin,
                        "uAxis": plane.u,
                        "vAxis": plane.v,
                        "normal": plane.n,
                        "closed": false,
                        "construction": curve.get("is_construction").and_then(|v| v.as_bool()).unwrap_or(false),
                        "source": "fusion",
                        "curve": kind
                    }),
                });
            }
        }
        let texts = sk
            .get("sketchTexts")
            .or_else(|| sk.get("sketch_texts"))
            .or_else(|| sk.get("texts"))
            .and_then(|v| v.as_array());
        if let Some(texts) = texts {
            for (i, text) in texts.iter().enumerate() {
                push_sketch_text(state, name, i, text, &plane);
            }
        }
    }
    import_top_level_texts(state, doc);
    Ok(())
}

struct SketchPlane {
    origin: [f64; 3],
    u: [f64; 3],
    v: [f64; 3],
    n: [f64; 3],
}

fn sketch_plane(sk: &Value) -> SketchPlane {
    let origin = xyz_mm(sk.get("origin_point")).or_else(|| xyz_mm(sk.get("origin"))).unwrap_or([0.0, 0.0, 0.0]);
    let u = vec3(sk.get("x_axis")).unwrap_or([1.0, 0.0, 0.0]);
    let v = vec3(sk.get("y_axis")).unwrap_or([0.0, 1.0, 0.0]);
    let n = vec3(sk.get("normal")).unwrap_or([0.0, 0.0, 1.0]);
    SketchPlane { origin, u, v, n }
}

fn vec3(v: Option<&Value>) -> Option<[f64; 3]> {
    let arr = v?.as_array()?;
    Some([arr.first()?.as_f64()?, arr.get(1)?.as_f64()?, arr.get(2)?.as_f64()?])
}

fn point_mm3(v: &Value) -> Option<[f64; 3]> {
    if let Some(mm) = v.get("mm").and_then(|x| x.as_array()) {
        if mm.len() >= 3 {
            return Some([mm[0].as_f64()?, mm[1].as_f64()?, mm[2].as_f64()?]);
        }
        if mm.len() >= 2 {
            return Some([mm[0].as_f64()?, mm[1].as_f64()?, 0.0]);
        }
    }
    None
}

fn world_to_uv(p: &[f64; 3], plane: &SketchPlane) -> [f64; 2] {
    let d = [p[0] - plane.origin[0], p[1] - plane.origin[1], p[2] - plane.origin[2]];
    [
        d[0] * plane.u[0] + d[1] * plane.u[1] + d[2] * plane.u[2],
        d[0] * plane.v[0] + d[1] * plane.v[1] + d[2] * plane.v[2],
    ]
}

fn curve_world_points(curve: &Value, plane: &SketchPlane) -> Vec<[f64; 3]> {
    let kind = curve.get("type").and_then(|v| v.as_str()).unwrap_or("");
    if kind == "arc" || kind == "circle" {
        if let Some(pts) = tessellate_arc(curve, kind == "circle") {
            return pts;
        }
    }
    if kind == "ellipse" || kind == "ellipticalarc" {
        if let Some(pts) = tessellate_ellipse(curve) {
            return pts;
        }
    }
    let mut pts = Vec::new();
    for key in ["fit_points", "control_points", "points", "sample_points"] {
        if let Some(arr) = curve.get(key).and_then(|v| v.as_array()) {
            for p in arr {
                if let Some(xyz) = point_mm3(p) {
                    pts.push(xyz);
                }
            }
            if pts.len() >= 2 {
                return pts;
            }
        }
    }
    for key in ["start", "end", "start_point", "end_point", "center"] {
        if let Some(p) = curve.get(key).and_then(point_mm3) {
            pts.push(p);
        }
    }
    if pts.len() >= 2 {
        return pts;
    }
    // Last resort: treat stored sketch UV as plane coordinates.
    let uv = curve_points_uv(curve);
    uv.into_iter()
        .map(|q| {
            [
                plane.origin[0] + plane.u[0] * q[0] + plane.v[0] * q[1],
                plane.origin[1] + plane.u[1] * q[0] + plane.v[1] * q[1],
                plane.origin[2] + plane.u[2] * q[0] + plane.v[2] * q[1],
            ]
        })
        .collect()
}

fn curve_points_uv(curve: &Value) -> Vec<[f64; 2]> {
    let mut pts = Vec::new();
    for key in ["start", "end", "start_point", "end_point"] {
        if let Some(mm) = curve.pointer(&format!("/{key}/mm")).and_then(|v| v.as_array()) {
            if mm.len() >= 2 {
                pts.push([mm[0].as_f64().unwrap_or(0.0), mm[1].as_f64().unwrap_or(0.0)]);
            }
        }
    }
    pts
}

fn tessellate_arc(curve: &Value, full: bool) -> Option<Vec<[f64; 3]>> {
    let center = curve.get("center").and_then(point_mm3)?;
    let start = curve.get("start").or_else(|| curve.get("start_point")).and_then(point_mm3);
    let end = curve.get("end").or_else(|| curve.get("end_point")).and_then(point_mm3);
    let radius = curve
        .get("radius_mm")
        .or_else(|| curve.get("radius"))
        .and_then(|v| v.as_f64())
        .or_else(|| start.map(|s| dist(s, center)))?;
    if !(radius > 0.0) {
        return None;
    }
    let a0 = start.map(|s| (s[1] - center[1]).atan2(s[0] - center[0])).unwrap_or(0.0);
    let mut a1 = end.map(|s| (s[1] - center[1]).atan2(s[0] - center[0])).unwrap_or(a0 + std::f64::consts::TAU);
    if full {
        a1 = a0 + std::f64::consts::TAU;
    } else if a1 <= a0 {
        a1 += std::f64::consts::TAU;
    }
    let steps = 32;
    let mut pts = Vec::new();
    for i in 0..=steps {
        let t = a0 + (a1 - a0) * (i as f64) / (steps as f64);
        pts.push([center[0] + radius * t.cos(), center[1] + radius * t.sin(), center[2]]);
    }
    Some(pts)
}

fn tessellate_ellipse(curve: &Value) -> Option<Vec<[f64; 3]>> {
    let center = curve.get("center").and_then(point_mm3)?;
    let major = curve.get("major_axis").and_then(|v| vec3(Some(v))).unwrap_or([1.0, 0.0, 0.0]);
    let minor = curve.get("minor_axis").and_then(|v| vec3(Some(v))).unwrap_or([0.0, 1.0, 0.0]);
    let rx = curve.get("major_radius_mm").or_else(|| curve.get("major_radius")).and_then(|v| v.as_f64()).unwrap_or(1.0);
    let ry = curve.get("minor_radius_mm").or_else(|| curve.get("minor_radius")).and_then(|v| v.as_f64()).unwrap_or(1.0);
    let mut pts = Vec::new();
    for i in 0..=48 {
        let t = std::f64::consts::TAU * (i as f64) / 48.0;
        pts.push([
            center[0] + major[0] * rx * t.cos() + minor[0] * ry * t.sin(),
            center[1] + major[1] * rx * t.cos() + minor[1] * ry * t.sin(),
            center[2] + major[2] * rx * t.cos() + minor[2] * ry * t.sin(),
        ]);
    }
    Some(pts)
}

fn dist(a: [f64; 3], b: [f64; 3]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

fn import_top_level_texts(state: &mut AppState, doc: &Value) {
    if let Some(texts) = doc.get("sketchTexts").or_else(|| doc.get("sketch_texts")).and_then(|v| v.as_array()) {
        let plane = SketchPlane { origin: [0.0, 0.0, 0.0], u: [1.0, 0.0, 0.0], v: [0.0, 1.0, 0.0], n: [0.0, 0.0, 1.0] };
        for (i, text) in texts.iter().enumerate() {
            push_sketch_text(state, "Sketch", i, text, &plane);
        }
    }
}

fn push_sketch_text(state: &mut AppState, name: &str, i: usize, text: &Value, plane: &SketchPlane) {
    let label = text
        .get("text")
        .or_else(|| text.get("value"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if label.is_empty() {
        return;
    }
    let pos = text
        .get("position")
        .or_else(|| text.get("origin"))
        .and_then(point_mm3)
        .unwrap_or(plane.origin);
    let id = format!("sk_fusion_text_{name}_{i}");
    let mut world = vec![pos];
    if let Some(lines) = text.get("boundary_lines").or_else(|| text.get("boundaryLines")).and_then(|v| v.as_array()) {
        for line in lines {
            let a = line.get("start").and_then(point_mm3);
            let b = line.get("end").and_then(point_mm3);
            if let (Some(a), Some(b)) = (a, b) {
                let lid = format!("{id}_b{}", world.len());
                state.project.sketches.push(SketchRecord {
                    id: lid.clone(),
                    tool: "line".into(),
                    kind: "polyline".into(),
                    data: json!({
                        "id": lid,
                        "kind": "polyline",
                        "worldPoints": [a, b],
                        "points": [world_to_uv(&a, plane), world_to_uv(&b, plane)],
                        "planeOrigin": plane.origin,
                        "uAxis": plane.u,
                        "vAxis": plane.v,
                        "normal": plane.n,
                        "closed": false,
                        "source": "fusion-text"
                    }),
                });
            }
        }
    }
    world.push(pos);
    state.project.sketches.push(SketchRecord {
        id: id.clone(),
        tool: "text".into(),
        kind: "text".into(),
        data: json!({
            "id": id,
            "kind": "text",
            "text": label,
            "worldPoints": [pos, [pos[0] + 0.01, pos[1], pos[2]]],
            "planeOrigin": pos,
            "uAxis": plane.u,
            "vAxis": plane.v,
            "normal": plane.n,
            "source": "fusion"
        }),
    });
}

fn write_parameters(state: &mut AppState, doc: &Value) {
    let mut params = Vec::new();
    for bucket in ["user", "model"] {
        if let Some(list) = doc.pointer(&format!("/parameters/{bucket}")).and_then(|v| v.as_array()) {
            for p in list {
                let name = p.get("name").and_then(|v| v.as_str()).unwrap_or("");
                if name.is_empty() {
                    continue;
                }
                let expr = p.get("expression").and_then(|v| v.as_str()).unwrap_or("");
                params.push(json!({
                    "name": name,
                    "expr": expr,
                    "value": p.get("value").cloned().unwrap_or(Value::Null),
                    "unit": p.get("unit").cloned().unwrap_or(Value::Null),
                }));
            }
        }
    }
    if params.is_empty() {
        return;
    }
    let mut meta = state.project.scene_meta.clone().unwrap_or_else(|| json!({}));
    if !meta.is_object() {
        meta = json!({});
    }
    meta["v014"] = json!({ "parameters": params });
    meta["fusion"] = json!({
        "schema": "chipcad-fusion-v1",
        "design_name": doc.get("design_name").cloned().unwrap_or(Value::Null),
        "units": doc.get("units").cloned().unwrap_or(Value::Null),
    });
    state.project.scene_meta = Some(meta);
}

pub fn handle(
    req: &mut tiny_http::Request,
    method: &tiny_http::Method,
    path: &str,
    state: &std::sync::Arc<std::sync::Mutex<AppState>>,
) -> Option<tiny_http::Response<std::io::Cursor<Vec<u8>>>> {
    if path != "/api/import/fusion" {
        return None;
    }
    if *method != tiny_http::Method::Post {
        return Some(crate::json_err(405, "POST required"));
    }
    #[derive(serde::Deserialize)]
    struct Body { path: String }
    Some(match crate::read_json::<Body>(req) {
        Ok(body) => {
            let mut st = state.lock().unwrap();
            match import_fusion_export(&mut st, Path::new(&body.path)) {
                Ok(ids) => crate::json_ok(&json!({ "ok": true, "ids": ids, "state": st.state_dto() })),
                Err(e) => crate::json_err(400, e),
            }
        }
        Err(e) => crate::json_err(400, e),
    })
}

pub fn fusion_thumbnail(path: &Path) -> Option<Vec<u8>> {
    let root = if path.is_file() { path.parent()? } else { path };
    let thumb = root.join("thumbs").join("thumbnail.png");
    fs::read(thumb).ok().filter(|b| b.starts_with(&[0x89, b'P', b'N', b'G']))
}

#[allow(dead_code)]
fn _keep_mesh_io() {
    let _ = mesh_io::finalize_mesh;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sample_exports_are_recognized_and_import_layout() {
        let kitchen = PathBuf::from("/home/ubuntu/.cursor/projects/agent-repos-chipcad/uploads/kitchen-cabinets-design_81a5.json");
        let keyhole = PathBuf::from("/home/ubuntu/.cursor/projects/agent-repos-chipcad/uploads/chip-2021-keyhole-design_e098.json");
        if !kitchen.is_file() || !keyhole.is_file() {
            return;
        }
        // The uploaded samples are design.json files, not folders named design.json.
        let kitchen_text = fs::read_to_string(&kitchen).unwrap();
        assert!(kitchen_text.contains("chipcad-fusion-v1"));
        let doc: Value = serde_json::from_str(&kitchen_text).unwrap();
        assert_eq!(doc["occurrences"]["tree"].as_array().unwrap().len() > 0, true);
        let refs = count_refs(&doc["occurrences"]["tree"]);
        assert!(refs >= 3, "expected linked Reference Parts, got {refs}");

        let mut state = AppState::new();
        // Import from a temp folder so the importer sees design.json.
        let dir = std::env::temp_dir().join(format!("chipcad-fusion-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::copy(&kitchen, dir.join("design.json")).unwrap();
        let ids = import_fusion_export(&mut state, &dir).expect("kitchen import");
        assert!(ids.len() > 10, "kitchen occurrences should become parts, got {}", ids.len());
        assert!(state.project.parts.iter().any(|p| p.is_reference));
        assert!(state.project.scene_meta.as_ref().unwrap()["v014"]["parameters"].as_array().unwrap().len() > 5);

        let dir2 = dir.join("keyhole");
        fs::create_dir_all(&dir2).unwrap();
        fs::copy(&keyhole, dir2.join("design.json")).unwrap();
        let mut state2 = AppState::new();
        let ids2 = import_fusion_export(&mut state2, &dir2).expect("keyhole import");
        assert!(!ids2.is_empty());
        assert!(!state2.project.sketches.is_empty(), "artwork splines should import as sketches");
        let drawn = state2.project.sketches.iter().filter(|sk| {
            sk.data.get("worldPoints").and_then(|v| v.as_array()).map(|a| a.len() >= 2).unwrap_or(false)
        }).count();
        assert!(drawn >= 8, "keyhole artwork curves should carry world points, got {drawn}");
        let spline = state2.project.sketches.iter().any(|sk| sk.data.get("curve").and_then(|v| v.as_str()) == Some("fittedspline"));
        assert!(spline, "fitted splines should be imported");
        let _ = fs::remove_dir_all(&dir);
    }

    fn count_refs(tree: &Value) -> usize {
        let mut n = 0;
        if let Some(arr) = tree.as_array() {
            for node in arr {
                if node.get("is_reference_part").and_then(|v| v.as_bool()).unwrap_or(false)
                    || node.get("is_referenced_component").and_then(|v| v.as_bool()).unwrap_or(false)
                {
                    n += 1;
                }
                n += count_refs(node.get("children").unwrap_or(&Value::Null));
            }
        }
        n
    }
}
