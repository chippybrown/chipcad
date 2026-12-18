use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use solidcraft_kernel::api::{Loop2, MeshTolerance, Plane, Region2, Seg2, Vec2, Vec3};
use solidcraft_kernel::measure::measure;
use solidcraft_kernel::{Body, BoolOp, boolean, box_solid, cylinder, extrude, offset_faces};

use crate::io;

/// Readable CAD component color palette (distinct, pleasant, high contrast).
pub const PALETTE: &[&str] = &[
    "#4f86c6", // steel blue
    "#e07a5f", // terracotta
    "#5fa777", // sage green
    "#d4a24c", // warm ochre
    "#8e7cc3", // muted violet
    "#4ea8a8", // teal
    "#c96b8b", // rose
    "#7a8fa6", // slate
];

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PartBase {
    Box {
        width: f64,
        depth: f64,
        height: f64,
        #[serde(default)]
        origin: [f64; 3],
    },
    Cylinder {
        diameter: f64,
        height: f64,
        #[serde(default)]
        origin: [f64; 3],
    },
    ImportedStep {
        step_data: String,
        #[serde(default)]
        body_index: usize,
        #[serde(default)]
        source_name: String,
    },
}

/// Lightweight base description sent to the browser (omits large STEP payloads).
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PartBaseSummary {
    Box {
        width: f64,
        depth: f64,
        height: f64,
        origin: [f64; 3],
    },
    Cylinder {
        diameter: f64,
        height: f64,
        origin: [f64; 3],
    },
    ImportedStep {
        source_name: String,
    },
}

impl PartBase {
    pub fn summary(&self) -> PartBaseSummary {
        match self {
            PartBase::Box { width, depth, height, origin } => PartBaseSummary::Box {
                width: *width,
                depth: *depth,
                height: *height,
                origin: *origin,
            },
            PartBase::Cylinder { diameter, height, origin } => PartBaseSummary::Cylinder {
                diameter: *diameter,
                height: *height,
                origin: *origin,
            },
            PartBase::ImportedStep { source_name, .. } => PartBaseSummary::ImportedStep {
                source_name: source_name.clone(),
            },
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PartOp {
    PushPull {
        id: String,
        face_point: [f64; 3],
        normal: [f64; 3],
        distance: f64,
    },
    CutHole {
        id: String,
        face_point: [f64; 3],
        normal: [f64; 3],
        diameter: f64,
        depth: f64,
        #[serde(default)]
        through: bool,
    },
    CutPocket {
        id: String,
        face_point: [f64; 3],
        normal: [f64; 3],
        width: f64,
        height: f64,
        depth: f64,
        #[serde(default)]
        through: bool,
    },
}

impl PartOp {
    pub fn id(&self) -> &str {
        match self {
            PartOp::PushPull { id, .. } => id,
            PartOp::CutHole { id, .. } => id,
            PartOp::CutPocket { id, .. } => id,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Part {
    pub id: String,
    pub name: String,
    pub visible: bool,
    pub color: String,
    pub history_enabled: bool,
    pub base: PartBase,
    #[serde(default)]
    pub steps: Vec<PartOp>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Project {
    pub name: String,
    pub parts: Vec<Part>,
    #[serde(default = "default_next_id")]
    pub next_id: u64,
}

fn default_next_id() -> u64 {
    1
}

impl Project {
    pub fn new_default() -> Self {
        let mut p = Self {
            name: "Untitled".into(),
            parts: Vec::new(),
            next_id: 1,
        };
        let id = p.alloc_id("part");
        p.parts.push(Part {
            id,
            name: "Box 1".into(),
            visible: true,
            color: PALETTE[0].into(),
            history_enabled: true,
            base: PartBase::Box {
                width: 100.0,
                depth: 60.0,
                height: 20.0,
                origin: [0.0, 0.0, 0.0],
            },
            steps: Vec::new(),
        });
        p
    }

    pub fn alloc_id(&mut self, prefix: &str) -> String {
        let n = self.next_id;
        self.next_id += 1;
        format!("{prefix}_{n}")
    }

    pub fn next_color(&self) -> String {
        PALETTE[self.parts.len() % PALETTE.len()].into()
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct FaceDto {
    pub index: usize,
    pub area: f64,
    pub centroid: [f64; 3],
    pub normal: Option<[f64; 3]>,
}

#[derive(Clone, Debug, Serialize)]
pub struct MeshDto {
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub indices: Vec<u32>,
    pub tri_faces: Vec<u32>,
    /// Flat line segment pairs [x0,y0,z0, x1,y1,z1, ...] for crisp B-rep edge rendering.
    pub edges: Vec<f32>,
}

#[derive(Clone, Debug)]
pub struct EvaluatedPart {
    pub body: Body,
    pub volume: f64,
    pub bbox_min: [f64; 3],
    pub bbox_max: [f64; 3],
    pub faces: Vec<FaceDto>,
    pub mesh: MeshDto,
}

#[derive(Clone, Debug, Serialize)]
pub struct PartStateDto {
    pub id: String,
    pub name: String,
    pub visible: bool,
    pub color: String,
    pub history_enabled: bool,
    pub base: PartBaseSummary,
    pub steps: Vec<PartOp>,
    pub volume: f64,
    pub bbox_min: [f64; 3],
    pub bbox_max: [f64; 3],
    pub face_count: usize,
    pub faces: Vec<FaceDto>,
    pub mesh: Option<MeshDto>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct StateDto {
    pub project_name: String,
    pub can_undo: bool,
    pub can_redo: bool,
    pub parts: Vec<PartStateDto>,
}

pub struct AppState {
    pub project: Project,
    pub undo_stack: Vec<Project>,
    pub redo_stack: Vec<Project>,
    pub cache: HashMap<String, Result<EvaluatedPart, String>>,
}

impl AppState {
    pub fn new() -> Self {
        let mut s = Self {
            project: Project::new_default(),
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            cache: HashMap::new(),
        };
        s.rebuild_all();
        s
    }

    pub fn push_undo(&mut self) {
        self.undo_stack.push(self.project.clone());
        if self.undo_stack.len() > 60 {
            self.undo_stack.remove(0);
        }
        self.redo_stack.clear();
    }

    pub fn undo(&mut self) -> Result<(), String> {
        let prev = self.undo_stack.pop().ok_or("Nothing to undo")?;
        self.redo_stack.push(self.project.clone());
        self.project = prev;
        self.rebuild_all();
        Ok(())
    }

    pub fn redo(&mut self) -> Result<(), String> {
        let next = self.redo_stack.pop().ok_or("Nothing to redo")?;
        self.undo_stack.push(self.project.clone());
        self.project = next;
        self.rebuild_all();
        Ok(())
    }

    pub fn rebuild_all(&mut self) {
        self.cache.clear();
        for part in &self.project.parts {
            let res = evaluate_part(part);
            self.cache.insert(part.id.clone(), res);
        }
    }

    pub fn rebuild_part(&mut self, part_id: &str) -> Result<(), String> {
        let part = self
            .project
            .parts
            .iter()
            .find(|p| p.id == part_id)
            .ok_or_else(|| format!("Part not found: {part_id}"))?
            .clone();
        let res = evaluate_part(&part);
        let err = res.as_ref().err().cloned();
        self.cache.insert(part.id, res);
        match err {
            Some(e) => Err(e),
            None => Ok(()),
        }
    }

    pub fn state_dto(&self) -> StateDto {
        let parts = self
            .project
            .parts
            .iter()
            .map(|p| match self.cache.get(&p.id) {
                Some(Ok(ev)) => PartStateDto {
                    id: p.id.clone(),
                    name: p.name.clone(),
                    visible: p.visible,
                    color: p.color.clone(),
                    history_enabled: p.history_enabled,
                    base: p.base.summary(),
                    steps: p.steps.clone(),
                    volume: ev.volume,
                    bbox_min: ev.bbox_min,
                    bbox_max: ev.bbox_max,
                    face_count: ev.faces.len(),
                    faces: ev.faces.clone(),
                    mesh: if p.visible { Some(ev.mesh.clone()) } else { None },
                    error: None,
                },
                Some(Err(e)) => PartStateDto {
                    id: p.id.clone(),
                    name: p.name.clone(),
                    visible: p.visible,
                    color: p.color.clone(),
                    history_enabled: p.history_enabled,
                    base: p.base.summary(),
                    steps: p.steps.clone(),
                    volume: 0.0,
                    bbox_min: [0.0; 3],
                    bbox_max: [0.0; 3],
                    face_count: 0,
                    faces: vec![],
                    mesh: None,
                    error: Some(e.clone()),
                },
                None => PartStateDto {
                    id: p.id.clone(),
                    name: p.name.clone(),
                    visible: p.visible,
                    color: p.color.clone(),
                    history_enabled: p.history_enabled,
                    base: p.base.summary(),
                    steps: p.steps.clone(),
                    volume: 0.0,
                    bbox_min: [0.0; 3],
                    bbox_max: [0.0; 3],
                    face_count: 0,
                    faces: vec![],
                    mesh: None,
                    error: Some("Not evaluated".into()),
                },
            })
            .collect();

        StateDto {
            project_name: self.project.name.clone(),
            can_undo: !self.undo_stack.is_empty(),
            can_redo: !self.redo_stack.is_empty(),
            parts,
        }
    }

    pub fn add_box(&mut self, name: Option<String>, width: f64, depth: f64, height: f64, origin: [f64; 3]) -> Result<String, String> {
        if width <= 0.0 || depth <= 0.0 || height <= 0.0 {
            return Err("Box dimensions must be positive".into());
        }
        self.push_undo();
        let id = self.project.alloc_id("part");
        let n = self.project.parts.len() + 1;
        let color = self.project.next_color();
        self.project.parts.push(Part {
            id: id.clone(),
            name: name.unwrap_or_else(|| format!("Box {n}")),
            visible: true,
            color,
            history_enabled: true,
            base: PartBase::Box { width, depth, height, origin },
            steps: Vec::new(),
        });
        if let Err(e) = self.rebuild_part(&id) {
            self.undo().ok();
            return Err(e);
        }
        Ok(id)
    }

    pub fn add_cylinder(&mut self, name: Option<String>, diameter: f64, height: f64, origin: [f64; 3]) -> Result<String, String> {
        if diameter <= 0.0 || height <= 0.0 {
            return Err("Cylinder diameter and height must be positive".into());
        }
        self.push_undo();
        let id = self.project.alloc_id("part");
        let n = self.project.parts.len() + 1;
        let color = self.project.next_color();
        self.project.parts.push(Part {
            id: id.clone(),
            name: name.unwrap_or_else(|| format!("Cylinder {n}")),
            visible: true,
            color,
            history_enabled: true,
            base: PartBase::Cylinder { diameter, height, origin },
            steps: Vec::new(),
        });
        if let Err(e) = self.rebuild_part(&id) {
            self.undo().ok();
            return Err(e);
        }
        Ok(id)
    }

    pub fn import_step(&mut self, step_text: &str, filename: &str) -> Result<Vec<String>, String> {
        let imported = io::import_step(step_text, filename)?;
        self.push_undo();
        let mut ids = Vec::with_capacity(imported.len());
        for ip in imported {
            let id = self.project.alloc_id("part");
            let color = self.project.next_color();
            let ev = tessellate_body(ip.body)?;
            self.project.parts.push(Part {
                id: id.clone(),
                name: ip.name.clone(),
                visible: true,
                color,
                history_enabled: true,
                base: PartBase::ImportedStep {
                    step_data: step_text.to_string(),
                    body_index: ip.body_index,
                    source_name: filename.to_string(),
                },
                steps: Vec::new(),
            });
            self.cache.insert(id.clone(), Ok(ev));
            ids.push(id);
        }
        Ok(ids)
    }

    pub fn apply_op(&mut self, part_id: &str, op: PartOp) -> Result<(), String> {
        let idx = self
            .project
            .parts
            .iter()
            .position(|p| p.id == part_id)
            .ok_or_else(|| format!("Part not found: {part_id}"))?;

        self.push_undo();
        let history_enabled = self.project.parts[idx].history_enabled;
        if history_enabled {
            self.project.parts[idx].steps.push(op);
            if let Err(e) = self.rebuild_part(part_id) {
                self.undo().ok();
                return Err(e);
            }
        } else {
            // Direct / no-history mode: apply directly to current body and bake to STEP.
            let current_body = self
                .cache
                .get(part_id)
                .and_then(|r| r.as_ref().ok())
                .map(|ev| ev.body.clone())
                .ok_or("Part has no valid body")?;
            let next_body = apply_single_op(&current_body, &op)?;
            let name = self.project.parts[idx].name.clone();
            let step_data = io::export_step(&[&next_body], &name)?;
            let ev = tessellate_body(next_body)?;
            self.project.parts[idx].base = PartBase::ImportedStep {
                step_data,
                body_index: 0,
                source_name: "Direct Solid".into(),
            };
            self.project.parts[idx].steps.clear();
            self.cache.insert(part_id.to_string(), Ok(ev));
        }
        Ok(())
    }

    pub fn set_history_enabled(&mut self, part_id: &str, enabled: bool) -> Result<(), String> {
        let idx = self
            .project
            .parts
            .iter()
            .position(|p| p.id == part_id)
            .ok_or_else(|| format!("Part not found: {part_id}"))?;

        if self.project.parts[idx].history_enabled == enabled {
            return Ok(());
        }
        self.push_undo();
        if !enabled {
            // Freeze current solid down to a plain no-history solid.
            let current_body = self
                .cache
                .get(part_id)
                .and_then(|r| r.as_ref().ok())
                .map(|ev| ev.body.clone())
                .ok_or("Part has no valid body to freeze")?;
            let name = self.project.parts[idx].name.clone();
            let step_data = io::export_step(&[&current_body], &name)?;
            self.project.parts[idx].history_enabled = false;
            self.project.parts[idx].base = PartBase::ImportedStep {
                step_data,
                body_index: 0,
                source_name: "Frozen Solid".into(),
            };
            self.project.parts[idx].steps.clear();
        } else {
            self.project.parts[idx].history_enabled = true;
        }
        Ok(())
    }

    pub fn export_bodies(&self, part_id: Option<&str>) -> Result<Vec<(String, &Body)>, String> {
        let mut out = Vec::new();
        for p in &self.project.parts {
            if let Some(pid) = part_id {
                if p.id != pid {
                    continue;
                }
            } else if !p.visible {
                continue;
            }
            if let Some(Ok(ev)) = self.cache.get(&p.id) {
                out.push((p.name.clone(), &ev.body));
            }
        }
        if out.is_empty() {
            return Err("No valid parts selected or visible for export".into());
        }
        Ok(out)
    }
}

pub fn evaluate_part(part: &Part) -> Result<EvaluatedPart, String> {
    let mut body = build_base(&part.base)?;
    for step in &part.steps {
        body = apply_single_op(&body, step)?;
    }
    tessellate_body(body)
}

fn build_base(base: &PartBase) -> Result<Body, String> {
    match base {
        PartBase::Box { width, depth, height, origin } => {
            if *width <= 0.0 || *depth <= 0.0 || *height <= 0.0 {
                return Err("Box dimensions must be positive".into());
            }
            let a = Vec3::new(origin[0], origin[1], origin[2]);
            let b = Vec3::new(origin[0] + width, origin[1] + depth, origin[2] + height);
            box_solid(a, b).map_err(|e| format!("Box failed: {e:?}"))
        }
        PartBase::Cylinder { diameter, height, origin } => {
            if *diameter <= 0.0 || *height <= 0.0 {
                return Err("Cylinder dimensions must be positive".into());
            }
            let base_pt = Vec3::new(origin[0], origin[1], origin[2]);
            cylinder(base_pt, Vec3::Z, *diameter * 0.5, *height)
                .map_err(|e| format!("Cylinder failed: {e:?}"))
        }
        PartBase::ImportedStep { step_data, body_index, .. } => {
            let imported = solidcraft_kernel::step_import(step_data)
                .map_err(|e| format!("STEP reload failed: {e:?}"))?;
            imported
                .bodies
                .into_iter()
                .nth(*body_index)
                .map(|ib| ib.body)
                .ok_or_else(|| format!("STEP body index {body_index} missing"))
        }
    }
}

fn plane_from_point_normal(point: [f64; 3], normal: [f64; 3]) -> Result<Plane, String> {
    let n = Vec3::new(normal[0], normal[1], normal[2]);
    let len = (n.x * n.x + n.y * n.y + n.z * n.z).sqrt();
    if len < 1e-9 {
        return Err("Face normal is zero".into());
    }
    let n = Vec3::new(n.x / len, n.y / len, n.z / len);
    let ref_v = if n.z.abs() < 0.9 { Vec3::Z } else { Vec3::X };
    // x = normalize(ref_v x n)
    let x = Vec3::new(
        ref_v.y * n.z - ref_v.z * n.y,
        ref_v.z * n.x - ref_v.x * n.z,
        ref_v.x * n.y - ref_v.y * n.x,
    );
    let xlen = (x.x * x.x + x.y * x.y + x.z * x.z).sqrt();
    let x = Vec3::new(x.x / xlen, x.y / xlen, x.z / xlen);
    // y = n x x
    let y = Vec3::new(
        n.y * x.z - n.z * x.y,
        n.z * x.x - n.x * x.z,
        n.x * x.y - n.y * x.x,
    );
    Ok(Plane {
        origin: Vec3::new(point[0], point[1], point[2]),
        x,
        y,
    })
}

fn rect_region(w: f64, h: f64) -> Region2 {
    let hw = w * 0.5;
    let hh = h * 0.5;
    let p = [
        Vec2::new(-hw, -hh),
        Vec2::new(hw, -hh),
        Vec2::new(hw, hh),
        Vec2::new(-hw, hh),
    ];
    Region2 {
        outer: Loop2 {
            segs: (0..4)
                .map(|i| Seg2::Line { a: p[i], b: p[(i + 1) % 4] })
                .collect(),
        },
        holes: vec![],
    }
}

fn circle_region(radius: f64) -> Region2 {
    Region2 {
        outer: Loop2::circle(Vec2::new(0.0, 0.0), radius),
        holes: vec![],
    }
}

fn body_diag(body: &Body) -> f64 {
    if let Ok(m) = measure(body) {
        let dx = m.bbox.max.x - m.bbox.min.x;
        let dy = m.bbox.max.y - m.bbox.min.y;
        let dz = m.bbox.max.z - m.bbox.min.z;
        (dx * dx + dy * dy + dz * dz).sqrt().max(10.0)
    } else {
        1000.0
    }
}

fn apply_single_op(body: &Body, op: &PartOp) -> Result<Body, String> {
    match op {
        PartOp::PushPull { face_point, distance, .. } => {
            if distance.abs() < 1e-6 {
                return Ok(body.clone());
            }
            let pt = Vec3::new(face_point[0], face_point[1], face_point[2]);
            offset_faces(body, &[pt], *distance)
                .map_err(|e| format!("Push/Pull failed: {e:?}"))
        }
        PartOp::CutHole { face_point, normal, diameter, depth, through, .. } => {
            if *diameter <= 0.0 {
                return Err("Hole diameter must be positive".into());
            }
            let cut_depth = if *through {
                body_diag(body) + 20.0
            } else {
                if *depth <= 0.0 {
                    return Err("Hole depth must be positive".into());
                }
                *depth
            };
            let plane = plane_from_point_normal(*face_point, *normal)?;
            let region = circle_region(*diameter * 0.5);
            let tool = extrude(&plane, &[region], -cut_depth, 1.0)
                .map_err(|e| format!("Hole tool extrude failed: {e:?}"))?
                .into_iter()
                .next()
                .ok_or("Hole tool produced no body")?;
            boolean(body, &tool, BoolOp::Cut)
                .map_err(|e| format!("Hole cut failed: {e:?}"))?
                .ok_or_else(|| "Cut removed the entire part".into())
        }
        PartOp::CutPocket { face_point, normal, width, height, depth, through, .. } => {
            if *width <= 0.0 || *height <= 0.0 {
                return Err("Pocket width and height must be positive".into());
            }
            let cut_depth = if *through {
                body_diag(body) + 20.0
            } else {
                if *depth <= 0.0 {
                    return Err("Pocket depth must be positive".into());
                }
                *depth
            };
            let plane = plane_from_point_normal(*face_point, *normal)?;
            let region = rect_region(*width, *height);
            let tool = extrude(&plane, &[region], -cut_depth, 1.0)
                .map_err(|e| format!("Pocket tool extrude failed: {e:?}"))?
                .into_iter()
                .next()
                .ok_or("Pocket tool produced no body")?;
            boolean(body, &tool, BoolOp::Cut)
                .map_err(|e| format!("Pocket cut failed: {e:?}"))?
                .ok_or_else(|| "Cut removed the entire part".into())
        }
    }
}

pub fn tessellate_body(body: Body) -> Result<EvaluatedPart, String> {
    let m = measure(&body).map_err(|e| format!("Measure failed: {e:?}"))?;
    let diag = {
        let dx = m.bbox.max.x - m.bbox.min.x;
        let dy = m.bbox.max.y - m.bbox.min.y;
        let dz = m.bbox.max.z - m.bbox.min.z;
        (dx * dx + dy * dy + dz * dz).sqrt().max(1.0)
    };
    let tol = (diag * 0.001).clamp(0.02, 0.5);
    let mesh = body
        .mesh(&MeshTolerance::display(tol))
        .map_err(|e| format!("Tessellation failed: {e:?}"))?;
    let raw_faces = body
        .faces(tol)
        .map_err(|e| format!("Face query failed: {e:?}"))?;

    let faces = raw_faces
        .into_iter()
        .map(|f| FaceDto {
            index: f.index,
            area: f.area,
            centroid: [f.centroid.x, f.centroid.y, f.centroid.z],
            normal: f.plane_normal.map(|n| [n.x, n.y, n.z]),
        })
        .collect();

    let mut positions = Vec::with_capacity(mesh.positions.len() * 3);
    for p in &mesh.positions {
        positions.push(p.x as f32);
        positions.push(p.y as f32);
        positions.push(p.z as f32);
    }

    let mut normals = Vec::with_capacity(mesh.normals.len() * 3);
    for n in &mesh.normals {
        normals.push(n.x as f32);
        normals.push(n.y as f32);
        normals.push(n.z as f32);
    }

    let mut indices = Vec::with_capacity(mesh.triangles.len() * 3);
    for t in &mesh.triangles {
        indices.push(t[0]);
        indices.push(t[1]);
        indices.push(t[2]);
    }

    let mut edges = Vec::new();
    for (ei, poly) in mesh.edges.iter().enumerate() {
        if mesh.seams.get(ei).copied().unwrap_or(false) {
            continue;
        }
        for pair in poly.windows(2) {
            let a = pair[0];
            let b = pair[1];
            edges.extend_from_slice(&[
                a.x as f32, a.y as f32, a.z as f32,
                b.x as f32, b.y as f32, b.z as f32,
            ]);
        }
    }

    Ok(EvaluatedPart {
        body,
        volume: m.volume,
        bbox_min: [m.bbox.min.x, m.bbox.min.y, m.bbox.min.z],
        bbox_max: [m.bbox.max.x, m.bbox.max.y, m.bbox.max.z],
        faces,
        mesh: MeshDto {
            positions,
            normals,
            indices,
            tri_faces: mesh.tri_face,
            edges,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn approx(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-2
    }

    #[test]
    fn full_direct_and_parametric_workflow() {
        let mut app = AppState::new();
        assert_eq!(app.project.parts.len(), 1);
        let box_id = app.project.parts[0].id.clone();

        // Default box is 100 x 60 x 20 = 120,000 mm^3
        let st = app.state_dto();
        assert!(approx(st.parts[0].volume, 120_000.0));
        assert_eq!(st.parts[0].face_count, 6);

        // Resize box base to 120 x 60 x 20 = 144,000 mm^3
        app.push_undo();
        app.project.parts[0].base = PartBase::Box {
            width: 120.0,
            depth: 60.0,
            height: 20.0,
            origin: [0.0, 0.0, 0.0],
        };
        app.rebuild_part(&box_id).unwrap();
        assert!(approx(app.state_dto().parts[0].volume, 144_000.0));

        // Push/Pull top face (+Z) by +10 mm -> 120 x 60 x 30 = 216,000 mm^3
        let top_face = app.state_dto().parts[0]
            .faces
            .iter()
            .find(|f| f.normal.map_or(false, |n| n[2] > 0.99))
            .unwrap()
            .clone();
        let op_id = app.project.alloc_id("op");
        app.apply_op(
            &box_id,
            PartOp::PushPull {
                id: op_id,
                face_point: top_face.centroid,
                normal: top_face.normal.unwrap(),
                distance: 10.0,
            },
        )
        .unwrap();
        assert!(approx(app.state_dto().parts[0].volume, 216_000.0));

        // Cut rectangular pocket 40 x 20 x 10 on top face -> 208,000 mm^3
        let top_face2 = app.state_dto().parts[0]
            .faces
            .iter()
            .find(|f| f.normal.map_or(false, |n| n[2] > 0.99))
            .unwrap()
            .clone();
        let op_id2 = app.project.alloc_id("op");
        app.apply_op(
            &box_id,
            PartOp::CutPocket {
                id: op_id2,
                face_point: top_face2.centroid,
                normal: top_face2.normal.unwrap(),
                width: 40.0,
                height: 20.0,
                depth: 10.0,
                through: false,
            },
        )
        .unwrap();
        assert!(approx(app.state_dto().parts[0].volume, 208_000.0));

        // Cut dia-10 through hole at (20, 30, 30) on top face
        let op_id3 = app.project.alloc_id("op");
        app.apply_op(
            &box_id,
            PartOp::CutHole {
                id: op_id3,
                face_point: [20.0, 30.0, 30.0],
                normal: [0.0, 0.0, 1.0],
                diameter: 10.0,
                depth: 30.0,
                through: true,
            },
        )
        .unwrap();
        let expected_vol = 208_000.0 - std::f64::consts::PI * 25.0 * 30.0;
        assert!(approx(app.state_dto().parts[0].volume, expected_vol));

        // Export STEP, STL, 3MF
        let bodies = app.export_bodies(Some(&box_id)).unwrap();
        let body_refs: Vec<&Body> = bodies.iter().map(|(_, b)| *b).collect();
        let named_refs: Vec<(&str, &Body)> = bodies.iter().map(|(n, b)| (n.as_str(), *b)).collect();

        let step = io::export_step(&body_refs, "test_part").unwrap();
        assert!(step.starts_with("ISO-10303-21;"));

        let stl = io::export_stl(&body_refs, "test_part").unwrap();
        assert!(stl.len() > 84);

        let tmf = io::export_3mf(&named_refs).unwrap();
        assert!(tmf.starts_with(b"PK\x03\x04"));

        // Re-import that STEP file as a new part and verify volume matches!
        let new_ids = app.import_step(&step, "roundtrip.step").unwrap();
        assert_eq!(new_ids.len(), 1);
        let imported_dto = app
            .state_dto()
            .parts
            .into_iter()
            .find(|p| p.id == new_ids[0])
            .unwrap();
        assert!(approx(imported_dto.volume, expected_vol));

        // Test Freeze / No History + Undo
        app.set_history_enabled(&box_id, false).unwrap();
        assert!(!app.project.parts[0].history_enabled);
        assert!(app.project.parts[0].steps.is_empty());
        app.undo().unwrap();
        assert!(app.project.parts[0].history_enabled);
        assert_eq!(app.project.parts[0].steps.len(), 3);
    }
}
