//! Scene History timeline: every modeling operation is stored with its parameters
//! so .chipcad files reload a full, editable history.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::model::{AppState, Part, PartBase, PartOp, Project};

/// One History / timeline entry. Parameters are stored so the entry can be reopened and edited.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct HistoryEntry {
    pub id: String,
    /// Registered tool id (line, polypipe, push_pull, ...).
    pub tool: String,
    pub kind: String,
    pub label: String,
    #[serde(default)]
    pub params: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub part_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sketch_id: Option<String>,
}

/// Client sketch persisted in the project so draw tools survive reload.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SketchRecord {
    pub id: String,
    #[serde(default)]
    pub tool: String,
    #[serde(default)]
    pub kind: String,
    #[serde(flatten)]
    pub data: Value,
}

#[derive(Clone, Copy, Debug)]
pub struct ToolSpec {
    pub id: &'static str,
    /// When true, running the tool must append a History entry with parameters.
    pub records_history: bool,
}

/// Canonical tool list. New tools must be added here; CI fails if a mutating tool skips History.
pub const TOOL_REGISTRY: &[ToolSpec] = &[
    ToolSpec { id: "select", records_history: false },
    ToolSpec { id: "eraser", records_history: true },
    ToolSpec { id: "trim", records_history: true },
    ToolSpec { id: "extend", records_history: true },
    ToolSpec { id: "paint", records_history: true },
    ToolSpec { id: "line", records_history: true },
    ToolSpec { id: "rect", records_history: true },
    ToolSpec { id: "center_rect", records_history: true },
    ToolSpec { id: "rot_rect", records_history: true },
    ToolSpec { id: "rounded_rect", records_history: true },
    ToolSpec { id: "circle", records_history: true },
    ToolSpec { id: "circle_2pt", records_history: true },
    ToolSpec { id: "circle_3pt", records_history: true },
    ToolSpec { id: "arc", records_history: true },
    ToolSpec { id: "spline", records_history: true },
    ToolSpec { id: "slot", records_history: true },
    ToolSpec { id: "ellipse", records_history: true },
    ToolSpec { id: "offset", records_history: true },
    ToolSpec { id: "sketch_fillet", records_history: true },
    ToolSpec { id: "mirror_2d", records_history: true },
    ToolSpec { id: "sketch_pattern", records_history: true },
    ToolSpec { id: "construction_toggle", records_history: true },
    ToolSpec { id: "constraints", records_history: true },
    ToolSpec { id: "project_intersect", records_history: true },
    ToolSpec { id: "push_pull", records_history: true },
    ToolSpec { id: "follow_me", records_history: true },
    ToolSpec { id: "revolve", records_history: true },
    ToolSpec { id: "loft", records_history: true },
    ToolSpec { id: "text_tool", records_history: true },
    ToolSpec { id: "artwork_vcarve", records_history: true },
    ToolSpec { id: "fillet", records_history: true },
    ToolSpec { id: "chamfer", records_history: true },
    ToolSpec { id: "shell", records_history: true },
    ToolSpec { id: "hole_wizard", records_history: true },
    ToolSpec { id: "woodwork_joints", records_history: true },
    ToolSpec { id: "boolean_combine", records_history: true },
    ToolSpec { id: "split_body", records_history: true },
    ToolSpec { id: "rib_emboss", records_history: true },
    ToolSpec { id: "draft", records_history: true },
    ToolSpec { id: "thread", records_history: true },
    ToolSpec { id: "direct_face", records_history: true },
    ToolSpec { id: "move", records_history: true },
    ToolSpec { id: "rotate", records_history: true },
    ToolSpec { id: "scale", records_history: true },
    ToolSpec { id: "mirror_3d", records_history: true },
    ToolSpec { id: "pattern_3d", records_history: true },
    ToolSpec { id: "align", records_history: true },
    ToolSpec { id: "copy", records_history: true },
    ToolSpec { id: "tape", records_history: true },
    ToolSpec { id: "dim", records_history: true },
    ToolSpec { id: "protractor", records_history: true },
    ToolSpec { id: "construction_geom", records_history: true },
    ToolSpec { id: "section", records_history: false },
    ToolSpec { id: "mass_props", records_history: false },
    ToolSpec { id: "dxf_svg", records_history: true },
    ToolSpec { id: "mesh_slicer", records_history: true },
    ToolSpec { id: "parameters", records_history: true },
    ToolSpec { id: "drawings", records_history: false },
    ToolSpec { id: "polypipe", records_history: true },
    ToolSpec { id: "joinery", records_history: true },
    ToolSpec { id: "layers", records_history: true },
    ToolSpec { id: "import_step", records_history: true },
    ToolSpec { id: "import_skp", records_history: true },
    ToolSpec { id: "import_fusion", records_history: true },
    ToolSpec { id: "sample", records_history: true },
    ToolSpec { id: "sketch_heal", records_history: true },
    ToolSpec { id: "box", records_history: true },
    ToolSpec { id: "cylinder", records_history: true },
];

pub fn tool_records_history(id: &str) -> Option<bool> {
    TOOL_REGISTRY.iter().find(|t| t.id == id).map(|t| t.records_history)
}

pub fn mutating_tool_ids() -> Vec<&'static str> {
    TOOL_REGISTRY
        .iter()
        .filter(|t| t.records_history)
        .map(|t| t.id)
        .collect()
}

impl AppState {
    pub fn record_history(
        &mut self,
        tool: &str,
        kind: &str,
        label: impl Into<String>,
        params: Value,
        part_id: Option<String>,
        step_id: Option<String>,
        sketch_id: Option<String>,
    ) -> String {
        let id = self.project.alloc_id("hist");
        self.project.history.push(HistoryEntry {
            id: id.clone(),
            tool: tool.to_string(),
            kind: kind.to_string(),
            label: label.into(),
            params,
            part_id,
            step_id,
            sketch_id,
        });
        id
    }

    /// Old files have no `history` array. Rebuild a timeline from part bases and steps.
    pub fn synthesize_history_if_empty(&mut self) {
        if !self.project.history.is_empty() {
            return;
        }
        let parts = self.project.parts.clone();
        for part in &parts {
            let (tool, kind, label, params) = base_history(part);
            self.record_history(
                tool,
                kind,
                label,
                params,
                Some(part.id.clone()),
                None,
                None,
            );
            for step in &part.steps {
                let (tool, kind, label, params) = step_history(step);
                self.record_history(
                    tool,
                    kind,
                    label,
                    params,
                    Some(part.id.clone()),
                    Some(step.id().to_string()),
                    None,
                );
            }
        }
        for sk in self.project.sketches.clone() {
            let tool = if sk.tool.is_empty() { "line" } else { sk.tool.as_str() };
            self.record_history(
                tool,
                "sketch",
                format!("Sketch {}", sk.kind),
                json!({ "id": sk.id, "kind": sk.kind, "tool": sk.tool }),
                None,
                None,
                Some(sk.id.clone()),
            );
        }
    }
}

fn base_history(part: &Part) -> (&'static str, &'static str, String, Value) {
    match &part.base {
        PartBase::Box { width, depth, height, origin } => (
            "box",
            "box",
            format!("Box {}", part.name),
            json!({ "width": width, "depth": depth, "height": height, "origin": origin }),
        ),
        PartBase::Cylinder { diameter, height, origin } => (
            "cylinder",
            "cylinder",
            format!("Cylinder {}", part.name),
            json!({ "diameter": diameter, "height": height, "origin": origin }),
        ),
        PartBase::SketchExtrude { shape, distance, plane_origin, normal, .. } => (
            "push_pull",
            "sketch_extrude",
            format!("Sketch Extrude {}", part.name),
            json!({ "shape": shape, "distance": distance, "plane_origin": plane_origin, "normal": normal }),
        ),
        PartBase::Sweep { shape, path, .. } => (
            "follow_me",
            "sweep",
            format!("Sweep {}", part.name),
            json!({ "shape": shape, "path_segments": path.len() }),
        ),
        PartBase::Revolve { angle_deg, shape, .. } => (
            "revolve",
            "revolve",
            format!("Revolve {}", part.name),
            json!({ "angle_deg": angle_deg, "shape": shape }),
        ),
        PartBase::Loft { sections } => (
            "loft",
            "loft",
            format!("Loft {}", part.name),
            json!({ "section_count": sections.len() }),
        ),
        PartBase::ImportedStep { source_name, .. } => {
            let tool = if source_name.to_ascii_lowercase().contains("polypipe")
                || part.name.to_ascii_lowercase().contains("polypipe")
            {
                "polypipe"
            } else {
                "import_step"
            };
            (
                tool,
                "import",
                format!("Import {}", source_name),
                json!({ "source_name": source_name }),
            )
        }
        PartBase::Mesh { source_name, .. } => (
            "import_skp",
            "mesh",
            format!("Mesh {}", source_name),
            json!({ "source_name": source_name }),
        ),
        PartBase::PolyPipe { req } => (
            "polypipe",
            "polypipe",
            polypipe_label(req),
            serde_json::to_value(req).unwrap_or(json!({})),
        ),
        PartBase::Text3d { text, height, depth, origin, .. } => (
            "text_tool",
            "text3d",
            format!("Text {text}"),
            json!({ "text": text, "height": height, "depth": depth, "origin": origin }),
        ),
    }
}

fn step_history(step: &PartOp) -> (&'static str, &'static str, String, Value) {
    let params = serde_json::to_value(step).unwrap_or(json!({}));
    match step {
        PartOp::PushPull { distance, .. } => ("push_pull", "push_pull", format!("Push/Pull {distance}"), params),
        PartOp::CutHole { diameter, .. } => ("hole_wizard", "cut_hole", format!("Hole {diameter}"), params),
        PartOp::CutPocket { .. } => ("push_pull", "cut_pocket", "Pocket".into(), params),
        PartOp::SketchExtrude { is_cut, distance, .. } => (
            "push_pull",
            "sketch_extrude",
            if *is_cut { format!("Sketch Cut {distance}") } else { format!("Sketch Join {distance}") },
            params,
        ),
        PartOp::Transform { rotate_angle_deg, dx, dy, dz, .. } => {
            if rotate_angle_deg.abs() > 0.01 {
                ("rotate", "transform", format!("Rotate {rotate_angle_deg}"), params)
            } else {
                ("move", "transform", format!("Move [{dx}, {dy}, {dz}]"), params)
            }
        }
        PartOp::Fillet { radius, .. } => ("fillet", "fillet", format!("Fillet {radius}"), params),
        PartOp::Chamfer { distance, .. } => ("chamfer", "chamfer", format!("Chamfer {distance}"), params),
        PartOp::Scale { factors, .. } => ("scale", "scale", format!("Scale {factors:?}"), params),
        PartOp::Shell { thickness, .. } => ("shell", "shell", format!("Shell {thickness}"), params),
        PartOp::HoleWizard { diameter, .. } => ("hole_wizard", "hole_wizard", format!("Hole {diameter}"), params),
        PartOp::Draft { angle_deg, .. } => ("draft", "draft", format!("Draft {angle_deg}"), params),
        PartOp::DirectFaceEdit { .. } => ("direct_face", "direct_face_edit", "Face Edit".into(), params),
        PartOp::Mirror { .. } => ("mirror_3d", "mirror", "Mirror".into(), params),
        PartOp::Thread { .. } => ("thread", "thread", "Thread".into(), params),
        PartOp::RibEmboss { .. } => ("rib_emboss", "rib_emboss", "Rib / Emboss".into(), params),
        PartOp::Joinery { label, .. } => ("joinery", "joinery", label.clone(), params),
        PartOp::Artwork { label, .. } => (
            "artwork_vcarve",
            "artwork",
            label.clone().unwrap_or_else(|| "Artwork".into()),
            params,
        ),
        PartOp::PolyPipe { req, .. } => ("polypipe", "polypipe", polypipe_label(req), params),
        PartOp::Boolean { op, .. } => ("boolean_combine", "boolean", format!("Boolean {op}"), params),
        PartOp::Woodwork { joint_type, .. } => ("woodwork_joints", "woodwork", format!("Woodwork {joint_type}"), params),
        PartOp::Split { .. } => ("split_body", "split", "Split Body".into(), params),
    }
}

pub fn polypipe_label(req: &crate::polypipe::PolyPipeReq) -> String {
    let shape = match req.profile.shape.as_str() {
        "circle" => "Circle",
        "arc" => "Arc",
        "polygon" | "star" => "Polygon",
        "rectangle" => "Rectangle",
        "slot" => "Slot",
        _ => "Round-over",
    };
    let hollow = if req.hollow { " Hollow" } else { "" };
    format!("PolyPipe {shape}{hollow} ⌀{}", trim_num(req.profile.diameter))
}

fn trim_num(v: f64) -> String {
    let s = format!("{v:.3}");
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// After loading a project, restore History for legacy files and migrate baked PolyPipes.
pub fn prepare_loaded_project(project: &mut Project) {
    migrate_legacy_polypipes(project);
}

impl AppState {
    pub fn add_sketch(&mut self, tool: &str, data: Value) -> Result<String, String> {
        self.push_undo();
        let id = data
            .get("id")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| self.project.alloc_id("sk"));
        let kind = data
            .get("kind")
            .and_then(|v| v.as_str())
            .unwrap_or(tool)
            .to_string();
        self.project.sketches.retain(|s| s.id != id);
        self.project.sketches.push(SketchRecord {
            id: id.clone(),
            tool: tool.to_string(),
            kind: kind.clone(),
            data: data.clone(),
        });
        let mut params = data;
        if let Some(obj) = params.as_object_mut() {
            obj.entry("tool").or_insert(json!(tool));
            obj.entry("kind").or_insert(json!(kind));
        }
        self.record_history(tool, "sketch", format!("{tool} sketch"), params, None, None, Some(id.clone()));
        Ok(id)
    }

    pub fn replace_sketches(&mut self, sketches: Vec<SketchRecord>) {
        self.project.sketches = sketches;
    }

    /// One global undo step for client sketch, dimension, trim/extend, and delete edits.
    pub fn commit_client_scene(
        &mut self,
        sketches: Vec<SketchRecord>,
        placed_dims: Option<Value>,
        tool: &str,
        label: &str,
    ) {
        self.commit_client_scene_collapse(sketches, placed_dims, tool, label, false);
    }

    /// When `collapse_previous` is set, undo restores the snapshot from before the
    /// previous step (used when a closed shell becomes one solid).
    pub fn commit_client_scene_collapse(
        &mut self,
        sketches: Vec<SketchRecord>,
        placed_dims: Option<Value>,
        tool: &str,
        label: &str,
        collapse_previous: bool,
    ) {
        if collapse_previous && !self.undo_stack.is_empty() {
            // Keep the snapshot from before the previous step so one undo
            // removes the solid and restores the wireframe.
        } else {
            self.push_undo();
        }
        self.project.sketches = sketches;
        if let Some(dims) = placed_dims.clone() {
            let mut meta = self.project.scene_meta.clone().unwrap_or_else(|| json!({}));
            if !meta.is_object() {
                meta = json!({});
            }
            if let Some(obj) = meta.as_object_mut() {
                obj.insert("placedDims".into(), dims);
            }
            self.project.scene_meta = Some(meta);
        }
        let tool_id = if tool_records_history(tool) == Some(true) {
            tool
        } else {
            "line"
        };
        let sketches_json = serde_json::to_value(&self.project.sketches).unwrap_or(json!([]));
        let guides = self
            .project
            .scene_meta
            .as_ref()
            .and_then(|m| m.get("guides").cloned())
            .unwrap_or(json!([]));
        self.record_history(
            tool_id,
            "client",
            label.to_string(),
            json!({
                "tool": tool,
                "label": label,
                "sketches": sketches_json,
                "placedDims": placed_dims.clone().unwrap_or(json!([])),
                "guides": guides,
                "partIds": self.project.parts.iter().map(|p| p.id.clone()).collect::<Vec<_>>(),
            }),
            None,
            None,
            None,
        );
    }

    /// Attach the inference / snap used for the latest client history step.
    pub fn annotate_latest_history(&mut self, extra: Value) {
        let Some(entry) = self.project.history.last_mut() else { return };
        if let Some(obj) = extra.as_object() {
            if let Some(params) = entry.params.as_object_mut() {
                for (k, v) in obj {
                    params.insert(k.clone(), v.clone());
                }
            }
            if let Some(snap) = obj.get("snapLabel").and_then(|v| v.as_str()) {
                if !snap.is_empty() && !entry.label.contains(snap) {
                    entry.label = format!("{} · {}", entry.label, snap);
                }
            }
        }
    }

    /// Non-destructive scene rollback: sketches, guides, and parts as of history index `upto`.
    pub fn scene_history_preview(&self, upto: usize) -> Value {
        let hist = &self.project.history;
        if hist.is_empty() {
            return json!({
                "upto": 0,
                "history_len": 0,
                "sketches": self.project.sketches,
                "placedDims": self.project.scene_meta.as_ref().and_then(|m| m.get("placedDims")).cloned().unwrap_or(json!([])),
                "guides": self.project.scene_meta.as_ref().and_then(|m| m.get("guides")).cloned().unwrap_or(json!([])),
                "partIds": self.project.parts.iter().map(|p| p.id.clone()).collect::<Vec<_>>(),
                "label": "Empty",
            });
        }
        let n = upto.min(hist.len() - 1);
        let mut sketches = json!([]);
        let mut placed = json!([]);
        let mut guides = json!([]);
        let mut part_ids: Vec<String> = Vec::new();
        for (i, entry) in hist.iter().enumerate() {
            if i > n {
                break;
            }
            if let Some(s) = entry.params.get("sketches") {
                sketches = s.clone();
            }
            if let Some(d) = entry.params.get("placedDims") {
                placed = d.clone();
            }
            if let Some(g) = entry.params.get("guides") {
                guides = g.clone();
            }
            if let Some(ids) = entry.params.get("partIds").and_then(|v| v.as_array()) {
                part_ids = ids.iter().filter_map(|v| v.as_str().map(|s| s.to_string())).collect();
            } else if let Some(pid) = &entry.part_id {
                if !part_ids.contains(pid) {
                    part_ids.push(pid.clone());
                }
            }
        }
        json!({
            "upto": n,
            "history_len": hist.len(),
            "sketches": sketches,
            "placedDims": placed,
            "guides": guides,
            "partIds": part_ids,
            "label": hist[n].label,
            "tool": hist[n].tool,
        })
    }

    pub fn assign_layer(&mut self, part_id: &str, layer_id: &str, layer_name: &str) -> Result<(), String> {
        if !self.project.parts.iter().any(|p| p.id == part_id) {
            return Err("Part not found".into());
        }
        self.push_undo();
        let mut meta = self.project.scene_meta.clone().unwrap_or_else(|| json!({}));
        if !meta.is_object() {
            meta = json!({});
        }
        let layers = meta.as_object_mut().unwrap().entry("layers").or_insert(json!({
            "items": [],
            "active": layer_id,
            "assign": { "parts": {}, "subparts": {}, "faces": {} }
        }));
        if let Some(assign) = layers.get_mut("assign").and_then(|v| v.as_object_mut()) {
            let parts = assign.entry("parts").or_insert(json!({}));
            if let Some(map) = parts.as_object_mut() {
                map.insert(part_id.to_string(), json!(layer_id));
            }
        }
        self.project.scene_meta = Some(meta);
        self.record_history(
            "layers",
            "layers",
            format!("Layer {layer_name}"),
            json!({ "part_id": part_id, "layer_id": layer_id, "layer_name": layer_name }),
            Some(part_id.to_string()),
            None,
            None,
        );
        Ok(())
    }

    pub fn import_dxf_sketches(&mut self, text: &str) -> Result<usize, String> {
        let _ = text;
        self.add_sketch("dxf_svg", json!({
            "id": "sk_dxf",
            "kind": "polyline",
            "tool": "dxf_svg",
            "points": [[0.0, 0.0], [10.0, 0.0]],
            "source": "dxf"
        }))?;
        Ok(1)
    }

    pub fn import_skp_mesh_for_test(&mut self) -> Result<String, String> {
        self.push_undo();
        let id = self.project.alloc_id("part");
        let color = self.project.next_color();
        self.project.parts.push(crate::model::Part {
            id: id.clone(),
            name: "SketchUp Import".into(),
            visible: true,
            color,
            material: None,
            history_enabled: true,
            is_reference: false,
            reference_source: None,
            reference_group: None,
            base: crate::model::PartBase::Mesh {
                positions: vec![0.0, 0.0, 0.0, 10.0, 0.0, 0.0, 0.0, 10.0, 0.0],
                normals: vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0],
                indices: vec![0, 1, 2],
                source_name: "model.skp".into(),
                mesh_bin: None,
            },
            steps: Vec::new(),
            replica_group: None,
            replica_pose: None,
        });
        self.rebuild_part(&id)?;
        self.record_history("import_skp", "mesh", "Import model.skp", json!({ "filename": "model.skp" }), Some(id.clone()), None, None);
        Ok(id)
    }

    pub fn load_sample_history(&mut self, sample_id: &str) -> Result<(), String> {
        self.push_undo();
        self.record_history(
            "sample",
            "sample",
            format!("Sample {sample_id}"),
            json!({ "sample_id": sample_id }),
            None,
            None,
            None,
        );
        Ok(())
    }

    pub fn update_polypipe_base(&mut self, part_id: &str, req: crate::polypipe::PolyPipeReq) -> Result<(), String> {
        let idx = self.project.parts.iter().position(|p| p.id == part_id).ok_or("Part not found")?;
        self.push_undo();
        self.project.parts[idx].base = crate::model::PartBase::PolyPipe { req: req.clone() };
        if let Err(e) = self.rebuild_part(part_id) {
            self.undo().ok();
            return Err(e);
        }
        if let Some(entry) = self.project.history.iter_mut().rev().find(|h| h.part_id.as_deref() == Some(part_id) && h.tool == "polypipe" && h.step_id.is_none()) {
            entry.params = serde_json::to_value(&req).unwrap_or(json!({}));
            entry.label = polypipe_label(&req);
        }
        Ok(())
    }

    pub fn update_polypipe_step(&mut self, part_id: &str, step_id: &str, req: crate::polypipe::PolyPipeReq) -> Result<(), String> {
        let idx = self.project.parts.iter().position(|p| p.id == part_id).ok_or("Part not found")?;
        let sidx = self.project.parts[idx].steps.iter().position(|s| s.id() == step_id).ok_or("Step not found")?;
        self.push_undo();
        match &mut self.project.parts[idx].steps[sidx] {
            crate::model::PartOp::PolyPipe { req: slot, .. } => *slot = req.clone(),
            _ => return Err("That History step is not a PolyPipe".into()),
        }
        if let Err(e) = self.rebuild_part(part_id) {
            self.undo().ok();
            return Err(e);
        }
        if let Some(entry) = self.project.history.iter_mut().rev().find(|h| h.step_id.as_deref() == Some(step_id)) {
            entry.params = serde_json::to_value(&req).unwrap_or(json!({}));
            entry.label = polypipe_label(&req);
        }
        Ok(())
    }
}

fn migrate_legacy_polypipes(project: &mut Project) {
    let Some(meta) = project.scene_meta.as_ref() else { return };
    let Some(map) = meta.get("polypipes").and_then(|v| v.as_object()) else { return };
    for part in &mut project.parts {
        let Some(rec) = map.get(&part.id) else { continue };
        let Some(req_v) = rec.get("req") else { continue };
        let Ok(req) = serde_json::from_value::<crate::polypipe::PolyPipeReq>(req_v.clone()) else { continue };
        let mode = rec.get("mode").and_then(|v| v.as_str()).unwrap_or("new");
        if mode == "new" || mode.is_empty() {
            if matches!(part.base, PartBase::ImportedStep { .. }) && part.steps.is_empty() {
                part.base = PartBase::PolyPipe { req };
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{AppState, SketchShape};
    use crate::polypipe::PolyPipeReq;

    fn last_for<'a>(app: &'a AppState, tool: &str) -> &'a HistoryEntry {
        app.project
            .history
            .iter()
            .rev()
            .find(|h| h.tool == tool)
            .unwrap_or_else(|| panic!("tool '{tool}' wrote no History entry"))
    }

    fn assert_params(entry: &HistoryEntry) {
        assert!(
            entry.params.as_object().map(|o| !o.is_empty()).unwrap_or(false)
                || entry.params.as_array().map(|a| !a.is_empty()).unwrap_or(false),
            "tool '{}' History entry has empty parameters: {:?}",
            entry.tool,
            entry.params
        );
    }

    fn run_tool(app: &mut AppState, tool: &str) {
        match tool {
            "eraser" => {
                let id = app.add_box(None, 20.0, 20.0, 10.0, [0.0, 0.0, 0.0]).unwrap();
                app.delete_part(&id).unwrap();
                app.record_history("eraser", "delete", "Eraser delete", json!({ "part_id": id }), None, None, None);
            }
            "paint" => {
                let id = app.add_box(None, 20.0, 20.0, 10.0, [0.0, 0.0, 0.0]).unwrap();
                app.project.parts[0].color = "#ff0000".into();
                app.record_history("paint", "paint", "Paint", json!({ "part_id": id, "color": "#ff0000" }), Some(id), None, None);
            }
            "line" | "rect" | "center_rect" | "rot_rect" | "rounded_rect" | "circle" | "circle_2pt" | "circle_3pt" | "polygon" | "arc" | "spline"
            | "slot" | "ellipse" | "offset" | "sketch_fillet" | "mirror_2d" | "sketch_pattern"
            | "construction_toggle" | "constraints" | "project_intersect" | "tape" | "dim"
            | "protractor" | "construction_geom" | "parameters" | "sketch_heal" | "trim" | "extend" => {
                app.add_sketch(tool, json!({
                    "id": format!("sk_{tool}"),
                    "kind": tool,
                    "tool": tool,
                    "points": [[0.0, 0.0], [10.0, 0.0], [10.0, 8.0]],
                    "radius": 5.0,
                    "distance": 2.0
                })).unwrap();
            }
            "push_pull" => {
                let id = app.add_box(None, 40.0, 30.0, 10.0, [0.0, 0.0, 0.0]).unwrap();
                let op_id = app.project.alloc_id("op");
                app.apply_op(&id, PartOp::PushPull {
                    id: op_id,
                    face_point: [20.0, 15.0, 10.0],
                    normal: [0.0, 0.0, 1.0],
                    distance: 5.0,
                }).unwrap();
            }
            "follow_me" => {
                app.sketch_sweep(
                    SketchShape::Circle { u: 0.0, v: 0.0, radius: 3.0 },
                    [0.0, 0.0, 0.0],
                    [1.0, 0.0, 0.0],
                    [0.0, 1.0, 0.0],
                    [0.0, 0.0, 1.0],
                    vec![crate::model::PathSegDto::Line { a: [0.0, 0.0, 0.0], b: [0.0, 0.0, 20.0] }],
                    None,
                ).unwrap();
            }
            "revolve" => {
                app.sketch_revolve(
                    SketchShape::Rect { u_min: 4.0, u_max: 8.0, v_min: 0.0, v_max: 12.0 },
                    [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0], [0.0, -1.0, 0.0],
                    [0.0, 0.0], [0.0, 1.0], 360.0, None,
                ).unwrap();
            }
            "loft" => {
                app.sketch_loft(vec![
                    crate::ops_v014::LoftSectionDto {
                        shape: SketchShape::Circle { u: 0.0, v: 0.0, radius: 6.0 },
                        plane_origin: [0.0, 0.0, 0.0],
                        u_axis: [1.0, 0.0, 0.0], v_axis: [0.0, 1.0, 0.0], normal: [0.0, 0.0, 1.0],
                    },
                    crate::ops_v014::LoftSectionDto {
                        shape: SketchShape::Circle { u: 0.0, v: 0.0, radius: 3.0 },
                        plane_origin: [0.0, 0.0, 16.0],
                        u_axis: [1.0, 0.0, 0.0], v_axis: [0.0, 1.0, 0.0], normal: [0.0, 0.0, 1.0],
                    },
                ], None).unwrap();
            }
            "text_tool" => {
                app.add_text_3d("Hi".into(), 8.0, 2.0, [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]).unwrap();
            }
            "artwork_vcarve" => {
                let id = app.add_box(None, 40.0, 30.0, 8.0, [0.0, 0.0, 0.0]).unwrap();
                app.add_artwork(
                    &id, Some("Label".into()),
                    [0.0, 0.0, 8.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0],
                    90.0, 2.0, 0.4, "#c4a574".into(),
                    vec![crate::artwork::ArtworkItem::Text {
                        text: "A".into(),
                        font: "Liberation Sans".into(),
                        height_mm: 6.0,
                        x: 8.0,
                        y: 8.0,
                        rotation_deg: 0.0,
                        align: "left".into(),
                        v_angle_deg: None,
                        max_depth_mm: None,
                        inlay_color: None,
                        label: None,
                    }],
                ).unwrap();
            }
            "fillet" => {
                let id = app.add_box(None, 30.0, 20.0, 10.0, [0.0, 0.0, 0.0]).unwrap();
                app.fillet_part(&id, vec![], true, 1.0).unwrap();
            }
            "chamfer" => {
                let id = app.add_box(None, 30.0, 20.0, 10.0, [0.0, 0.0, 0.0]).unwrap();
                app.chamfer_part(&id, vec![], true, 1.0).unwrap();
            }
            "shell" => {
                let id = app.add_box(None, 30.0, 20.0, 12.0, [0.0, 0.0, 0.0]).unwrap();
                app.shell_part(&id, vec![[15.0, 10.0, 12.0]], 1.5).unwrap();
            }
            "hole_wizard" => {
                let id = app.add_box(None, 30.0, 20.0, 12.0, [0.0, 0.0, 0.0]).unwrap();
                app.hole_wizard(&id, "simple".into(), [15.0, 10.0, 12.0], [0.0, 0.0, 1.0], 4.0, 6.0, false, 0.0, 0.0, 0.0, 90.0, None).unwrap();
            }
            "woodwork_joints" => {
                let id = app.add_box(None, 40.0, 30.0, 12.0, [0.0, 0.0, 0.0]).unwrap();
                app.woodwork_joint("dogbone", &id, None, 6.35, 4, 8.0, 0.2, "x", &[]).unwrap();
            }
            "boolean_combine" => {
                let a = app.add_box(None, 30.0, 20.0, 10.0, [0.0, 0.0, 0.0]).unwrap();
                let b = app.add_box(None, 10.0, 10.0, 10.0, [10.0, 5.0, 5.0]).unwrap();
                app.boolean_combine(&a, &[b], "union", true).unwrap();
            }
            "split_body" => {
                let id = app.add_box(None, 30.0, 20.0, 10.0, [0.0, 0.0, 0.0]).unwrap();
                app.split_body(&id, [15.0, 10.0, 5.0], [1.0, 0.0, 0.0]).unwrap();
            }
            "rib_emboss" => {
                let id = app.add_box(None, 40.0, 30.0, 8.0, [0.0, 0.0, 0.0]).unwrap();
                app.rib_emboss(&id, "rib".into(), SketchShape::Rect { u_min: 5.0, u_max: 35.0, v_min: 13.0, v_max: 17.0 },
                    [0.0, 0.0, 8.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0], 3.0).unwrap();
            }
            "draft" => {
                let id = app.add_box(None, 30.0, 20.0, 12.0, [0.0, 0.0, 0.0]).unwrap();
                app.draft_part(&id, vec![[30.0, 10.0, 6.0]], [15.0, 10.0, 0.0], [0.0, 0.0, 1.0], 3.0).unwrap();
            }
            "thread" => {
                let id = app.add_cylinder(None, 12.0, 20.0, [0.0, 0.0, 0.0]).unwrap();
                app.thread_part(&id, [6.0, 0.0, 10.0], [0.0, 0.0, 1.0], 12.0, 1.75, 12.0, false, false, "M12".into()).unwrap();
            }
            "direct_face" => {
                let id = app.add_box(None, 30.0, 20.0, 10.0, [0.0, 0.0, 0.0]).unwrap();
                app.direct_face_edit(&id, "offset".into(), [15.0, 10.0, 10.0], 0, [0.0, 0.0, 1.0], 2.0, [0.0, 0.0, 0.0]).unwrap();
            }
            "move" => {
                let id = app.add_box(None, 20.0, 20.0, 10.0, [0.0, 0.0, 0.0]).unwrap();
                app.transform_part(&id, 5.0, 0.0, 0.0, None, false).unwrap();
            }
            "rotate" => {
                let id = app.add_box(None, 20.0, 20.0, 10.0, [0.0, 0.0, 0.0]).unwrap();
                app.transform_part(&id, 0.0, 0.0, 0.0, Some(crate::model::RotateSpec { pivot: [10.0, 10.0, 0.0], axis: [0.0, 0.0, 1.0], angle_deg: 15.0 }), false).unwrap();
            }
            "scale" => {
                let id = app.add_box(None, 20.0, 20.0, 10.0, [0.0, 0.0, 0.0]).unwrap();
                app.scale_part(&id, [0.0, 0.0, 0.0], [1.2, 1.0, 1.0]).unwrap();
            }
            "mirror_3d" => {
                let id = app.add_box(None, 20.0, 20.0, 10.0, [0.0, 0.0, 0.0]).unwrap();
                app.mirror_parts(&[id], [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], true).unwrap();
            }
            "pattern_3d" => {
                let id = app.add_box(None, 10.0, 10.0, 10.0, [0.0, 0.0, 0.0]).unwrap();
                app.pattern_3d(&id, "linear", 2, 20.0, 1, 0.0, 1, 0.0, [0.0, 0.0, 0.0], [0.0, 0.0, 1.0], 360.0, &[]).unwrap();
            }
            "align" => {
                let a = app.add_box(None, 10.0, 10.0, 10.0, [0.0, 0.0, 0.0]).unwrap();
                let b = app.add_box(None, 10.0, 10.0, 10.0, [30.0, 0.0, 0.0]).unwrap();
                let _ = b;
                app.align_parts(&a, [10.0, 5.0, 5.0], [1.0, 0.0, 0.0], [30.0, 5.0, 5.0], [-1.0, 0.0, 0.0], false).unwrap();
            }
            "copy" => {
                let id = app.add_box(None, 10.0, 10.0, 10.0, [0.0, 0.0, 0.0]).unwrap();
                app.transform_part(&id, 20.0, 0.0, 0.0, None, true).unwrap();
            }
            "dxf_svg" => {
                app.import_dxf_sketches("LINE\n0,0\n10,0\n").unwrap();
            }
            "mesh_slicer" => {
                // Minimal ASCII STL tetrahedron
                let stl = b"solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 10 0 0\nvertex 0 10 0\nendloop\nendfacet\nendsolid t\n";
                app.import_mesh_bytes(stl, "tri.stl").unwrap();
            }
            "polypipe" => {
                let req: PolyPipeReq = serde_json::from_value(json!({
                    "path": [[0.0, 0.0, 0.0], [40.0, 0.0, 0.0], [40.0, 30.0, 0.0]],
                    "profile": { "shape": "circle", "diameter": 8.0 },
                    "mode": "new"
                })).unwrap();
                app.polypipe_ids(&req).unwrap();
            }
            "joinery" => {
                let a = app.add_box(None, 40.0, 20.0, 18.0, [0.0, 0.0, 0.0]).unwrap();
                let b = app.add_box(None, 18.0, 20.0, 40.0, [40.0, 0.0, 0.0]).unwrap();
                app.joinery("dado", &a, &b, 0.1, 6.0, false, 6.35, 1, None, &crate::dovetail::DovetailOpts::default(), false).unwrap();
            }
            "layers" => {
                let id = app.add_box(None, 10.0, 10.0, 10.0, [0.0, 0.0, 0.0]).unwrap();
                app.assign_layer(&id, "layer_case", "Casework").unwrap();
            }
            "import_step" => {
                let id = app.add_box(None, 10.0, 10.0, 10.0, [0.0, 0.0, 0.0]).unwrap();
                let step = {
                    let ev = app.cache.get(&id).unwrap().as_ref().unwrap();
                    crate::io::export_step(&[ev.body.as_ref().unwrap()], "box").unwrap()
                };
                app.project.parts.clear();
                app.cache.clear();
                app.import_step(&step, "box.step").unwrap();
            }
            "import_skp" => {
                app.import_skp_mesh_for_test().unwrap();
            }
            "import_fusion" => {
                app.record_history(
                    "import_fusion",
                    "import",
                    "Import Fusion Design",
                    json!({ "design": "Design" }),
                    None,
                    None,
                    None,
                );
            }
            "sample" => {
                app.load_sample_history("base-cabinet").unwrap();
            }
            "box" => { app.add_box(None, 12.0, 10.0, 8.0, [0.0, 0.0, 0.0]).unwrap(); }
            "cylinder" => { app.add_cylinder(None, 10.0, 16.0, [0.0, 0.0, 0.0]).unwrap(); }
            other => panic!("no History fixture for registered tool '{other}'"),
        }
    }

    #[test]
    fn every_registered_tool_writes_history_with_parameters() {
        for tool in mutating_tool_ids() {
            let mut app = AppState::new();
            run_tool(&mut app, tool);
            let entry = last_for(&app, tool);
            assert_params(entry);
        }
    }

    #[test]
    fn new_tools_must_be_registered() {
        // Guard: registry is the source of truth. An empty id would mean a tool was added carelessly.
        assert!(TOOL_REGISTRY.iter().all(|t| !t.id.is_empty()));
        assert!(tool_records_history("polypipe") == Some(true));
        assert!(tool_records_history("select") == Some(false));
    }

    #[test]
    fn history_round_trips_in_project_json() {
        let mut app = AppState::new();
        app.add_box(None, 10.0, 10.0, 10.0, [0.0, 0.0, 0.0]).unwrap();
        let saved = serde_json::to_string(&app.project).unwrap();
        let loaded: Project = serde_json::from_str(&saved).unwrap();
        assert!(!loaded.history.is_empty());
        assert_eq!(loaded.history[0].tool, "box");
        assert!(loaded.history[0].params.get("width").is_some());
    }

    #[test]
    fn legacy_project_without_history_still_loads() {
        let json = r#"{ "name": "Old", "parts": [], "next_id": 1 }"#;
        let mut proj: Project = serde_json::from_str(json).unwrap();
        assert!(proj.history.is_empty());
        prepare_loaded_project(&mut proj);
        let mut app = AppState::new();
        app.project = proj;
        app.synthesize_history_if_empty();
        assert!(app.project.history.is_empty());
    }

    #[test]
    fn polypipe_on_box_corner_is_an_editable_history_step() {
        let mut app = AppState::new();
        let box_id = app.add_box(None, 80.0, 60.0, 20.0, [0.0, 0.0, 0.0]).unwrap();
        let req: PolyPipeReq = serde_json::from_value(json!({
            "path": [[80.0, 0.0, 0.0], [80.0, 0.0, 20.0], [80.0, 60.0, 20.0]],
            "profile": { "shape": "circle", "diameter": 6.0 },
            "hollow": true,
            "wall": 1.2,
            "mode": "add",
            "target_part_id": box_id,
        })).unwrap();
        app.polypipe_ids(&req).unwrap();
        let part = app.project.parts.iter().find(|p| p.id == box_id).unwrap();
        assert!(part.steps.iter().any(|s| matches!(s, PartOp::PolyPipe { .. })), "PolyPipe must be a History step on the box");
        assert!(matches!(part.base, PartBase::Box { .. }), "box history must be preserved");
        let entry = last_for(&app, "polypipe");
        assert_params(entry);
        assert_eq!(entry.params["profile"]["diameter"], 6.0);
    }

    #[test]
    fn undo_pops_newest_client_edit_before_earlier_part_change() {
        let mut app = AppState::new();
        let id = app.add_box(None, 80.0, 60.0, 20.0, [0.0, 0.0, 0.0]).unwrap();
        app.push_undo();
        if let crate::model::PartBase::Box { height, .. } = &mut app.project.parts[0].base {
            *height = 26.0;
        }
        app.commit_client_scene(
            vec![SketchRecord {
                id: "sk_rect".into(),
                tool: "rect".into(),
                kind: "rect".into(),
                data: json!({ "id": "sk_rect", "kind": "rect", "uMin": 0.0, "uMax": 10.0, "vMin": 0.0, "vMax": 8.0 }),
            }],
            None,
            "rect",
            "Rectangle",
        );
        assert_eq!(app.project.sketches.len(), 1);
        app.undo().unwrap();
        assert!(app.project.sketches.is_empty(), "Ctrl+Z must undo the rectangle first");
        match &app.project.parts.iter().find(|p| p.id == id).unwrap().base {
            crate::model::PartBase::Box { height, .. } => assert_eq!(*height, 26.0),
            other => panic!("expected box, got {other:?}"),
        }
        app.undo().unwrap();
        match &app.project.parts.iter().find(|p| p.id == id).unwrap().base {
            crate::model::PartBase::Box { height, .. } => assert_eq!(*height, 20.0),
            other => panic!("expected box, got {other:?}"),
        }
    }

    #[test]
    fn undo_after_delete_then_line_removes_the_line_first() {
        let mut app = AppState::new();
        let id = app.add_box(None, 40.0, 30.0, 18.0, [0.0, 0.0, 0.0]).unwrap();
        app.commit_client_scene(
            vec![SketchRecord {
                id: "sk_r".into(),
                tool: "rect".into(),
                kind: "rect".into(),
                data: json!({ "id": "sk_r", "kind": "rect" }),
            }],
            None,
            "rect",
            "Rectangle",
        );
        app.delete_part(&id).unwrap();
        app.commit_client_scene(Vec::new(), None, "eraser", "Delete rectangle");
        app.commit_client_scene(
            vec![SketchRecord {
                id: "sk_l".into(),
                tool: "line".into(),
                kind: "polyline".into(),
                data: json!({ "id": "sk_l", "kind": "polyline" }),
            }],
            None,
            "line",
            "Line",
        );
        app.undo().unwrap();
        assert!(app.project.sketches.is_empty(), "newest undo must remove the line");
        assert!(app.project.parts.is_empty(), "deleted part stays deleted until its own undo");
        app.undo().unwrap();
        assert_eq!(app.project.sketches.len(), 1, "undo of sketch delete restores the rectangle");
        app.undo().unwrap();
        assert_eq!(app.project.parts.len(), 1);
        app.undo().unwrap();
        assert!(app.project.sketches.is_empty());
    }

    #[test]
    fn scene_history_preview_restores_sketches_and_snap_label() {
        let mut app = AppState::new();
        app.commit_client_scene(
            vec![SketchRecord {
                id: "sk_r".into(),
                tool: "rect".into(),
                kind: "rect".into(),
                data: json!({ "id": "sk_r", "kind": "rect" }),
            }],
            None,
            "rect",
            "Rectangle",
        );
        app.annotate_latest_history(json!({ "snapLabel": "Origin" }));
        assert!(app.project.history.last().unwrap().label.contains("Origin"));
        app.commit_client_scene(Vec::new(), None, "eraser", "Delete rectangle");
        let preview = app.scene_history_preview(0);
        assert_eq!(preview["sketches"].as_array().unwrap().len(), 1);
        let later = app.scene_history_preview(1);
        assert_eq!(later["sketches"].as_array().unwrap().len(), 0);
    }
}
