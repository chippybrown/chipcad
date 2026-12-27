use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use solidcraft_kernel::api::{Loop2, MeshTolerance, Plane, Region2, RegionPlace, Seg2, Vec2, Vec3};
use solidcraft_kernel::measure::measure;
use solidcraft_kernel::{Body, BoolOp, PathSeg, boolean, box_solid, chamfer, cylinder, extrude, fillet, offset_faces, planar_faces_on, region_place, sweep, transform, transform_matrix};

use crate::history::{HistoryEntry, SketchRecord};
use crate::io;
use crate::ops_v014::{self, LoftSectionDto};
use crate::polypipe::PolyPipeReq;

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
pub enum ProfileSeg {
    Line {
        a: [f64; 2],
        b: [f64; 2],
    },
    Arc {
        center: [f64; 2],
        radius: f64,
        start: f64,
        sweep: f64,
    },
    Cubic {
        p0: [f64; 2],
        p1: [f64; 2],
        p2: [f64; 2],
        p3: [f64; 2],
    },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PathSegDto {
    Line {
        a: [f64; 3],
        b: [f64; 3],
    },
    Arc {
        a: [f64; 3],
        center: [f64; 3],
        axis: [f64; 3],
        angle: f64,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SketchShape {
    Rect {
        u_min: f64,
        u_max: f64,
        v_min: f64,
        v_max: f64,
    },
    Circle {
        u: f64,
        v: f64,
        radius: f64,
    },
    Polygon {
        points: Vec<[f64; 2]>,
    },
    Profile {
        segments: Vec<ProfileSeg>,
    },
    Slot {
        u: f64,
        v: f64,
        length: f64,
        width: f64,
        #[serde(default)]
        angle_deg: f64,
    },
    RoundedRect {
        u: f64,
        v: f64,
        width: f64,
        height: f64,
        radius: f64,
    },
}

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
    SketchExtrude {
        shape: SketchShape,
        plane_origin: [f64; 3],
        u_axis: [f64; 3],
        v_axis: [f64; 3],
        normal: [f64; 3],
        distance: f64,
    },
    Sweep {
        shape: SketchShape,
        plane_origin: [f64; 3],
        u_axis: [f64; 3],
        v_axis: [f64; 3],
        normal: [f64; 3],
        path: Vec<PathSegDto>,
    },
    ImportedStep {
        step_data: std::sync::Arc<str>,
        #[serde(default)]
        body_index: usize,
        #[serde(default)]
        source_name: String,
    },
    Revolve {
        shape: SketchShape,
        plane_origin: [f64; 3],
        u_axis: [f64; 3],
        v_axis: [f64; 3],
        normal: [f64; 3],
        axis_origin: [f64; 2],
        axis_dir: [f64; 2],
        angle_deg: f64,
    },
    Loft {
        sections: Vec<LoftSectionDto>,
    },
    Mesh {
        #[serde(default)]
        positions: Vec<f32>,
        #[serde(default)]
        normals: Vec<f32>,
        #[serde(default)]
        indices: Vec<u32>,
        #[serde(default)]
        source_name: String,
        /// Compact packed mesh used on disk. Hydrated into the arrays on load.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mesh_bin: Option<String>,
    },
    /// Parametric PolyPipe: path, profile, wall, and orientation are stored and rebuilt.
    #[serde(rename = "polypipe")]
    PolyPipe {
        req: PolyPipeReq,
    },
    Text3d {
        text: String,
        height: f64,
        depth: f64,
        origin: [f64; 3],
        u_axis: [f64; 3],
        v_axis: [f64; 3],
        normal: [f64; 3],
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
    SketchExtrude {
        distance: f64,
    },
    Sweep {
        path_segments: usize,
    },
    ImportedStep {
        source_name: String,
    },
    Revolve {
        angle_deg: f64,
    },
    Loft {
        section_count: usize,
    },
    Mesh {
        source_name: String,
        triangle_count: usize,
    },
    #[serde(rename = "polypipe")]
    PolyPipe {
        shape: String,
        diameter: f64,
        hollow: bool,
        wall: f64,
        path_points: usize,
    },
    Text3d {
        text: String,
        height: f64,
        depth: f64,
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
            PartBase::SketchExtrude { distance, .. } => PartBaseSummary::SketchExtrude {
                distance: *distance,
            },
            PartBase::Sweep { path, .. } => PartBaseSummary::Sweep {
                path_segments: path.len(),
            },
            PartBase::ImportedStep { source_name, .. } => PartBaseSummary::ImportedStep {
                source_name: source_name.clone(),
            },
            PartBase::Revolve { angle_deg, .. } => PartBaseSummary::Revolve {
                angle_deg: *angle_deg,
            },
            PartBase::Loft { sections } => PartBaseSummary::Loft {
                section_count: sections.len(),
            },
            PartBase::Mesh { source_name, indices, .. } => PartBaseSummary::Mesh {
                source_name: source_name.clone(),
                triangle_count: indices.len() / 3,
            },
            PartBase::PolyPipe { req } => PartBaseSummary::PolyPipe {
                shape: req.profile.shape.clone(),
                diameter: req.profile.diameter,
                hollow: req.hollow,
                wall: req.wall,
                path_points: if req.paths.is_empty() { req.path.len() } else { req.paths.iter().map(|p| p.path.len()).sum() },
            },
            PartBase::Text3d { text, height, depth, .. } => PartBaseSummary::Text3d {
                text: text.clone(),
                height: *height,
                depth: *depth,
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
    SketchExtrude {
        id: String,
        shape: SketchShape,
        plane_origin: [f64; 3],
        u_axis: [f64; 3],
        v_axis: [f64; 3],
        normal: [f64; 3],
        distance: f64,
        is_cut: bool,
        #[serde(default)]
        through: bool,
    },
    Transform {
        id: String,
        dx: f64,
        dy: f64,
        dz: f64,
        #[serde(default)]
        rotate_pivot: Option<[f64; 3]>,
        #[serde(default)]
        rotate_axis: Option<[f64; 3]>,
        #[serde(default)]
        rotate_angle_deg: f64,
    },
    Fillet {
        id: String,
        #[serde(default)]
        edge_points: Vec<[f64; 3]>,
        #[serde(default)]
        all_edges: bool,
        radius: f64,
    },
    Chamfer {
        id: String,
        #[serde(default)]
        edge_points: Vec<[f64; 3]>,
        #[serde(default)]
        all_edges: bool,
        distance: f64,
    },
    Scale {
        id: String,
        origin: [f64; 3],
        factors: [f64; 3],
    },
    Shell {
        id: String,
        #[serde(default)]
        open_face_points: Vec<[f64; 3]>,
        thickness: f64,
    },
    HoleWizard {
        id: String,
        hole_type: String,
        face_point: [f64; 3],
        normal: [f64; 3],
        diameter: f64,
        depth: f64,
        #[serde(default)]
        through: bool,
        #[serde(default)]
        cbore_dia: f64,
        #[serde(default)]
        cbore_depth: f64,
        #[serde(default)]
        csink_dia: f64,
        #[serde(default)]
        csink_angle: f64,
        #[serde(default)]
        thread_spec: Option<String>,
    },
    Draft {
        id: String,
        face_points: Vec<[f64; 3]>,
        neutral_origin: [f64; 3],
        pull_dir: [f64; 3],
        angle_deg: f64,
    },
    DirectFaceEdit {
        id: String,
        mode: String,
        face_point: [f64; 3],
        #[serde(default)]
        face_index: usize,
        normal: [f64; 3],
        #[serde(default)]
        distance: f64,
        #[serde(default)]
        translate: [f64; 3],
    },
    Mirror {
        id: String,
        plane_origin: [f64; 3],
        plane_normal: [f64; 3],
    },
    Thread {
        id: String,
        face_point: [f64; 3],
        axis: [f64; 3],
        diameter: f64,
        pitch: f64,
        length: f64,
        #[serde(default)]
        internal: bool,
        #[serde(default)]
        modeled: bool,
        #[serde(default)]
        designation: String,
    },
    RibEmboss {
        id: String,
        mode: String,
        shape: SketchShape,
        plane_origin: [f64; 3],
        u_axis: [f64; 3],
        v_axis: [f64; 3],
        normal: [f64; 3],
        depth: f64,
    },
    /// CC-95: Click-a-Seam cabinet joinery (dado / rabbet / tab & slot / dovetail) recorded as one History step.
    Joinery {
        id: String,
        #[serde(default)]
        label: String,
        #[serde(default)]
        joint_type: String,
        #[serde(default)]
        role: String,
        #[serde(default)]
        glue_clearance: f64,
        #[serde(default)]
        depth: f64,
        #[serde(default)]
        dogbones: bool,
        #[serde(default)]
        bit_diameter: f64,
        #[serde(default)]
        tools: Vec<crate::joinery::JoineryTool>,
    },
    Artwork {
        id: String,
        #[serde(default)]
        label: Option<String>,
        plane_origin: [f64; 3],
        u_axis: [f64; 3],
        v_axis: [f64; 3],
        normal: [f64; 3],
        #[serde(default = "crate::artwork::default_v_angle")]
        v_angle_deg: f64,
        #[serde(default = "crate::artwork::default_v_max_depth")]
        max_depth_mm: f64,
        #[serde(default = "crate::artwork::default_v_line_depth")]
        line_depth_mm: f64,
        #[serde(default = "crate::artwork::default_inlay_color")]
        inlay_color: String,
        #[serde(default)]
        items: Vec<crate::artwork::ArtworkItem>,
    },
    #[serde(rename = "polypipe")]
    PolyPipe {
        id: String,
        req: PolyPipeReq,
    },
    Boolean {
        id: String,
        op: String,
        #[serde(default)]
        tool_ids: Vec<String>,
        /// STEP snapshots of tool bodies so the boolean can rebuild after tools are removed.
        #[serde(default)]
        tool_steps: Vec<String>,
        #[serde(default)]
        keep_tools: bool,
    },
    Woodwork {
        id: String,
        joint_type: String,
        #[serde(default)]
        bit_diameter: f64,
        #[serde(default)]
        tooth_count: usize,
        #[serde(default)]
        tooth_depth: f64,
        #[serde(default)]
        clearance: f64,
        #[serde(default)]
        edge_axis: String,
        #[serde(default)]
        corner_points: Vec<[f64; 3]>,
        #[serde(default)]
        role: String,
    },
    Split {
        id: String,
        plane_origin: [f64; 3],
        plane_normal: [f64; 3],
        /// Keep the first split piece on this part.
        #[serde(default)]
        keep_first: bool,
    },
}

impl PartOp {
    pub fn id(&self) -> &str {
        match self {
            PartOp::PushPull { id, .. } => id,
            PartOp::CutHole { id, .. } => id,
            PartOp::CutPocket { id, .. } => id,
            PartOp::SketchExtrude { id, .. } => id,
            PartOp::Transform { id, .. } => id,
            PartOp::Fillet { id, .. } => id,
            PartOp::Chamfer { id, .. } => id,
            PartOp::Scale { id, .. } => id,
            PartOp::Shell { id, .. } => id,
            PartOp::HoleWizard { id, .. } => id,
            PartOp::Draft { id, .. } => id,
            PartOp::DirectFaceEdit { id, .. } => id,
            PartOp::Mirror { id, .. } => id,
            PartOp::Thread { id, .. } => id,
            PartOp::RibEmboss { id, .. } => id,
            PartOp::Joinery { id, .. } => id,
            PartOp::Artwork { id, .. } => id,
            PartOp::PolyPipe { id, .. } => id,
            PartOp::Boolean { id, .. } => id,
            PartOp::Woodwork { id, .. } => id,
            PartOp::Split { id, .. } => id,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Part {
    pub id: String,
    pub name: String,
    pub visible: bool,
    pub color: String,
    #[serde(default)]
    pub material: Option<String>,
    pub history_enabled: bool,
    /// Lightweight imported hardware. Clicking a Subpart selects the whole Reference Part.
    #[serde(default)]
    pub is_reference: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reference_source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reference_group: Option<String>,
    pub base: PartBase,
    #[serde(default)]
    pub steps: Vec<PartOp>,
    /// Linked replica group (SketchUp-style component instances). Parts sharing a
    /// group keep identical geometry; each keeps its own position/rotation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replica_group: Option<String>,
    /// Rigid placement of this replica relative to the group's definition frame.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replica_pose: Option<ReplicaPose>,
}

/// Rigid transform: x' = R * x + t, with R stored row-major.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ReplicaPose {
    pub r: [[f64; 3]; 3],
    pub t: [f64; 3],
}

impl Default for ReplicaPose {
    fn default() -> Self {
        Self::identity()
    }
}

impl ReplicaPose {
    pub fn identity() -> Self {
        Self { r: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], t: [0.0; 3] }
    }
    pub fn apply_point(&self, p: [f64; 3]) -> [f64; 3] {
        let mut o = self.t;
        for i in 0..3 {
            for j in 0..3 {
                o[i] += self.r[i][j] * p[j];
            }
        }
        o
    }
    pub fn apply_dir(&self, v: [f64; 3]) -> [f64; 3] {
        let mut o = [0.0; 3];
        for i in 0..3 {
            for j in 0..3 {
                o[i] += self.r[i][j] * v[j];
            }
        }
        o
    }
    pub fn inverse(&self) -> Self {
        let mut rt = [[0.0; 3]; 3];
        for i in 0..3 {
            for j in 0..3 {
                rt[i][j] = self.r[j][i];
            }
        }
        let tmp = Self { r: rt, t: [0.0; 3] };
        let ti = tmp.apply_dir(self.t);
        Self { r: rt, t: [-ti[0], -ti[1], -ti[2]] }
    }
    pub fn is_identity(&self) -> bool {
        let id = Self::identity();
        for i in 0..3 {
            for j in 0..3 {
                if (self.r[i][j] - id.r[i][j]).abs() > 1e-9 {
                    return false;
                }
            }
            if self.t[i].abs() > 1e-9 {
                return false;
            }
        }
        true
    }

    fn rotation_is_identity(&self) -> bool {
        let id = Self::identity();
        (0..3).all(|i| (0..3).all(|j| (self.r[i][j] - id.r[i][j]).abs() < 1e-9))
    }

    /// Express as a Transform step: rotate about `pivot` along `axis` by angle, then translate.
    pub fn to_transform_step(&self) -> ([f64; 3], [f64; 3], f64, [f64; 3]) {
        if self.rotation_is_identity() {
            return ([0.0; 3], [0.0, 0.0, 1.0], 0.0, self.t);
        }
        let r = self.r;
        let trace = r[0][0] + r[1][1] + r[2][2];
        let cos_a = ((trace - 1.0) / 2.0).clamp(-1.0, 1.0);
        let angle = cos_a.acos();
        let axis;
        if (std::f64::consts::PI - angle).abs() < 1e-6 {
            // 180 degrees: axis from the symmetric part (R + I) / 2 = a a^T.
            let mut best = 0;
            for i in 1..3 {
                if r[i][i] > r[best][best] {
                    best = i;
                }
            }
            let mut a = [0.0; 3];
            let d = ((r[best][best] + 1.0) / 2.0).max(0.0).sqrt();
            a[best] = d;
            if d > 1e-9 {
                for j in 0..3 {
                    if j != best {
                        a[j] = (r[best][j] + r[j][best]) / (4.0 * d);
                    }
                }
            }
            axis = normalize3(a).unwrap_or([0.0, 0.0, 1.0]);
        } else {
            let s = 2.0 * angle.sin();
            axis = normalize3([(r[2][1] - r[1][2]) / s, (r[0][2] - r[2][0]) / s, (r[1][0] - r[0][1]) / s])
                .unwrap_or([0.0, 0.0, 1.0]);
        }
        // pivot 0: translation of the step equals t.
        ([0.0; 3], axis, angle.to_degrees(), self.t)
    }

    /// self ∘ other (apply other first, then self).
    pub fn compose(&self, other: &Self) -> Self {
        let mut r = [[0.0; 3]; 3];
        for i in 0..3 {
            for j in 0..3 {
                for k in 0..3 {
                    r[i][j] += self.r[i][k] * other.r[k][j];
                }
            }
        }
        Self { r, t: self.apply_point(other.t) }
    }
    pub fn translation(d: [f64; 3]) -> Self {
        Self { t: d, ..Self::identity() }
    }
    /// Rotate about the line through `pivot` along `axis` by `angle` (radians), then translate.
    /// Mirrors solidcraft's `transform` convention (rotate first, then translate).
    pub fn rigid(translate: [f64; 3], pivot: [f64; 3], axis: [f64; 3], angle: f64) -> Self {
        let ax = if angle.abs() > 1e-12 { normalize3(axis).unwrap_or([0.0, 0.0, 1.0]) } else { [0.0, 0.0, 1.0] };
        let (c, s) = (angle.cos(), angle.sin());
        let k = 1.0 - c;
        let (x, y, z) = (ax[0], ax[1], ax[2]);
        let r = [
            [k * x * x + c, k * x * y - z * s, k * x * z + y * s],
            [k * x * y + z * s, k * y * y + c, k * y * z - x * s],
            [k * x * z - y * s, k * y * z + x * s, k * z * z + c],
        ];
        let rot = Self { r, t: [0.0; 3] };
        let rp = rot.apply_dir(pivot);
        Self {
            r,
            t: [
                pivot[0] - rp[0] + translate[0],
                pivot[1] - rp[1] + translate[1],
                pivot[2] - rp[2] + translate[2],
            ],
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Project {
    pub name: String,
    pub parts: Vec<Part>,
    #[serde(default = "default_next_id")]
    pub next_id: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scene_meta: Option<serde_json::Value>,
    /// Scene History timeline. Missing on older files; synthesized on load.
    #[serde(default)]
    pub history: Vec<HistoryEntry>,
    /// Drawn sketches persisted with the project.
    #[serde(default)]
    pub sketches: Vec<SketchRecord>,
}

fn default_next_id() -> u64 {
    1
}

impl Project {
    pub fn new_default() -> Self {
        let p = Self {
            name: "Untitled".into(),
            parts: Vec::new(),
            next_id: 1,
            scene_meta: None,
            history: Vec::new(),
            sketches: Vec::new(),
        };
        // v0.1.4c: clean empty slate on startup (no starter box), like SketchUp.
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

fn next_numbered_name(parts: &[Part], prefix: &str) -> String {
    let mut max = 0usize;
    let head = format!("{prefix} ");
    for part in parts {
        if let Some(rest) = part.name.strip_prefix(&head) {
            if let Ok(n) = rest.parse::<usize>() {
                max = max.max(n);
            }
        }
    }
    format!("{prefix} {}", max + 1)
}

fn import_parent_name(filename: &str) -> String {
    let stem = filename
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(filename)
        .trim_end_matches(".step")
        .trim_end_matches(".stp")
        .trim_end_matches(".STEP")
        .trim_end_matches(".STP")
        .trim_end_matches(".sc")
        .trim_end_matches(".SC");
    if stem.trim().is_empty() { "Imported Part".into() } else { stem.to_string() }
}

fn unique_copy_name(parts: &[Part], source: &str) -> String {
    let mut base = source.trim().to_string();
    while let Some(stripped) = base.strip_suffix(" Copy") {
        base = stripped.trim_end().to_string();
    }
    let taken = |name: &str| parts.iter().any(|p| p.name == name);
    if let Some((stem, num)) = base.rsplit_once(' ') {
        if let Ok(n) = num.parse::<usize>() {
            let mut next = n + 1;
            loop {
                let candidate = format!("{stem} {next}");
                if !taken(&candidate) {
                    return candidate;
                }
                next += 1;
            }
        }
    }
    let mut n = 2usize;
    loop {
        let candidate = format!("{base} {n}");
        if !taken(&candidate) {
            return candidate;
        }
        n += 1;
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
pub struct MeshGroupDto {
    pub start: u32,
    pub count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct MeshDto {
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub indices: Vec<u32>,
    pub tri_faces: Vec<u32>,
    /// Flat line segment pairs [x0,y0,z0, x1,y1,z1, ...] for crisp B-rep edge rendering.
    pub edges: Vec<f32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub groups: Vec<MeshGroupDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mesh_bin: Option<String>,
}

#[derive(Clone, Debug)]
pub struct EvaluatedPart {
    pub body: Option<Body>,
    pub volume: f64,
    pub surface_area: f64,
    pub centroid: [f64; 3],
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
    pub material: Option<String>,
    pub history_enabled: bool,
    #[serde(default)]
    pub is_reference: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reference_source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reference_group: Option<String>,
    pub base: PartBaseSummary,
    pub steps: Vec<PartOp>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replica_group: Option<String>,
    /// Number of parts in this part's replica group (0 when not linked).
    pub replica_count: usize,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scene_meta: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub history: Vec<HistoryEntry>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sketches: Vec<SketchRecord>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RotateSpec {
    pub pivot: [f64; 3],
    pub axis: [f64; 3],
    pub angle_deg: f64,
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

    /// Test helper: state pre-seeded with the former 100 x 60 x 20 starter box (no undo entry).
    #[cfg(test)]
    pub(crate) fn new_with_starter_box() -> Self {
        let mut s = Self::new();
        let id = s.project.alloc_id("part");
        s.project.parts.push(Part {
            id,
            name: "Box 1".into(),
            visible: true,
            color: PALETTE[0].into(),
            material: None,
            history_enabled: true,
            is_reference: false,
            reference_source: None,
            reference_group: None,
            base: PartBase::Box {
                width: 100.0,
                depth: 60.0,
                height: 20.0,
                origin: [0.0, 0.0, 0.0],
            },
            steps: Vec::new(),
            replica_group: None,
            replica_pose: None,
        });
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

    /// CC-68: non-destructive Push/Pull preview. Evaluates the Push/Pull on a private
    /// clone of the project and returns the resulting state without touching the real
    /// project, undo stack, or redo stack.
    pub fn preview_push_pull(&self, part_id: &str, face_point: [f64; 3], normal: [f64; 3], distance: f64) -> Result<StateDto, String> {
        let mut tmp = AppState {
            project: self.project.clone(),
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            cache: self.cache.clone(),
        };
        if !tmp.project.parts.iter().any(|p| p.id == part_id) {
            return Err(format!("Part not found: {part_id}"));
        }
        if distance.abs() >= 1e-6 {
            let op = PartOp::PushPull {
                id: "preview".to_string(),
                face_point,
                normal,
                distance,
            };
            tmp.apply_op(part_id, op)?;
        }
        Ok(tmp.state_dto_for_parts(&[part_id.to_string()]))
    }

    /// State payload containing only the requested parts. Push/Pull preview and
    /// commit use this so a multi-body import does not resend every other mesh.
    pub fn state_dto_for_parts(&self, ids: &[String]) -> StateDto {
        self.state_dto_filtered(Some(ids))
    }

    /// The edited part, plus linked replicas that apply_op may have rewritten.
    pub fn push_pull_changed_ids(&self, part_id: &str) -> Vec<String> {
        let mut ids = vec![part_id.to_string()];
        if let Some(part) = self.project.parts.iter().find(|p| p.id == part_id) {
            if let Some(gid) = part.replica_group.as_ref() {
                for other in &self.project.parts {
                    if other.id != part_id && other.replica_group.as_ref() == Some(gid) {
                        ids.push(other.id.clone());
                    }
                }
            }
        }
        ids
    }

    pub fn rebuild_all(&mut self) {
        let _ = crate::mesh_bin::hydrate_project(&mut self.project);
        self.cache.clear();
        for part in &self.project.parts {
            let res = evaluate_part(part);
            self.cache.insert(part.id.clone(), res);
        }
    }

    /// Evaluate `project` for a live preview. Does not change this state or undo history.
    pub fn preview_project(project: Project) -> StateDto {
        let mut tmp = AppState {
            project,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            cache: HashMap::new(),
        };
        tmp.rebuild_all();
        tmp.state_dto()
    }

    /// Replace the project and record one undo step.
    pub fn load_project(&mut self, project: Project) {
        self.push_undo();
        self.project = project;
        self.rebuild_all();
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
        self.state_dto_filtered(None)
    }

    /// Same as `state_dto`, but mesh arrays are replaced with compact `mesh_bin` payloads.
    pub fn state_dto_binary(&self) -> StateDto {
        let mut dto = self.state_dto();
        for part in &mut dto.parts {
            if let Some(mesh) = part.mesh.as_mut() {
                mesh.mesh_bin = Some(crate::mesh_bin::pack_mesh_b64(&crate::mesh_bin::packed_from_dto(mesh)));
                mesh.positions.clear();
                mesh.normals.clear();
                mesh.indices.clear();
                mesh.tri_faces.clear();
                mesh.edges.clear();
            }
        }
        dto
    }

    pub fn scene_meshes(&self) -> Vec<(String, MeshDto)> {
        self.project
            .parts
            .iter()
            .filter_map(|p| match self.cache.get(&p.id) {
                Some(Ok(ev)) if p.visible => Some((p.id.clone(), ev.mesh.clone())),
                _ => None,
            })
            .collect()
    }

    pub fn part_mesh(&self, id: &str) -> Option<MeshDto> {
        match self.cache.get(id) {
            Some(Ok(ev)) => Some(ev.mesh.clone()),
            _ => None,
        }
    }

    fn state_dto_filtered(&self, ids: Option<&[String]>) -> StateDto {
        let parts = self
            .project
            .parts
            .iter()
            .filter(|p| ids.map(|ids| ids.iter().any(|id| id == &p.id)).unwrap_or(true))
            .map(|p| match self.cache.get(&p.id) {
                Some(Ok(ev)) => PartStateDto {
                    id: p.id.clone(),
                    name: p.name.clone(),
                    visible: p.visible,
                    color: p.color.clone(),
                    material: p.material.clone(),
                    history_enabled: p.history_enabled,
                    is_reference: p.is_reference,
                    reference_source: p.reference_source.clone(),
                    reference_group: p.reference_group.clone(),
                    base: p.base.summary(),
                    steps: p.steps.clone(),
                    replica_group: p.replica_group.clone(),
                    replica_count: p
                        .replica_group
                        .as_ref()
                        .map(|g| self.project.parts.iter().filter(|q| q.replica_group.as_ref() == Some(g)).count())
                        .unwrap_or(0),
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
                    material: p.material.clone(),
                    history_enabled: p.history_enabled,
                    is_reference: p.is_reference,
                    reference_source: p.reference_source.clone(),
                    reference_group: p.reference_group.clone(),
                    base: p.base.summary(),
                    steps: p.steps.clone(),
                    replica_group: p.replica_group.clone(),
                    replica_count: p
                        .replica_group
                        .as_ref()
                        .map(|g| self.project.parts.iter().filter(|q| q.replica_group.as_ref() == Some(g)).count())
                        .unwrap_or(0),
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
                    material: p.material.clone(),
                    history_enabled: p.history_enabled,
                    is_reference: p.is_reference,
                    reference_source: p.reference_source.clone(),
                    reference_group: p.reference_group.clone(),
                    base: p.base.summary(),
                    steps: p.steps.clone(),
                    replica_group: p.replica_group.clone(),
                    replica_count: p
                        .replica_group
                        .as_ref()
                        .map(|g| self.project.parts.iter().filter(|q| q.replica_group.as_ref() == Some(g)).count())
                        .unwrap_or(0),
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
            scene_meta: self.project.scene_meta.clone(),
            history: self.project.history.clone(),
            sketches: self.project.sketches.clone(),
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
            material: None,
            history_enabled: true,
            is_reference: false,
            reference_source: None,
            reference_group: None,
            base: PartBase::Box { width, depth, height, origin },
            steps: Vec::new(),
            replica_group: None,
            replica_pose: None,
        });
        if let Err(e) = self.rebuild_part(&id) {
            self.undo().ok();
            return Err(e);
        }
        self.record_history("box", "box", "Box", serde_json::json!({ "width": width, "depth": depth, "height": height, "origin": origin }), Some(id.clone()), None, None);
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
            material: None,
            history_enabled: true,
            is_reference: false,
            reference_source: None,
            reference_group: None,
            base: PartBase::Cylinder { diameter, height, origin },
            steps: Vec::new(),
            replica_group: None,
            replica_pose: None,
        });
        if let Err(e) = self.rebuild_part(&id) {
            self.undo().ok();
            return Err(e);
        }
        self.record_history("cylinder", "cylinder", "Cylinder", serde_json::json!({ "diameter": diameter, "height": height, "origin": origin }), Some(id.clone()), None, None);
        Ok(id)
    }

    pub fn import_step(&mut self, step_text: &str, filename: &str) -> Result<Vec<String>, String> {
        let imported = io::import_step(step_text, filename)?;
        let mut prepared = Vec::with_capacity(imported.len());
        for ip in imported {
            let ev = tessellate_body(ip.body)?;
            prepared.push((ip.name, ip.body_index, ev));
        }
        self.insert_imported_step(prepared, step_text, filename)
    }

    /// Insert STEP bodies that were parsed and tessellated outside the session lock.
    pub fn insert_imported_step(
        &mut self,
        prepared: Vec<(String, usize, EvaluatedPart)>,
        step_text: &str,
        filename: &str,
    ) -> Result<Vec<String>, String> {
        self.insert_imported_step_grouped(prepared, step_text, filename, true)
    }

    pub fn insert_imported_step_grouped(
        &mut self,
        prepared: Vec<(String, usize, EvaluatedPart)>,
        step_text: &str,
        filename: &str,
        group_multi: bool,
    ) -> Result<Vec<String>, String> {
        self.push_undo();
        let shared_step: std::sync::Arc<str> = std::sync::Arc::from(step_text);
        let mut ids = Vec::with_capacity(prepared.len());
        for (name, body_index, ev) in prepared {
            let id = self.project.alloc_id("part");
            let color = self.project.next_color();
            self.project.parts.push(Part {
                id: id.clone(),
                name,
                visible: true,
                color,
                material: None,
                history_enabled: true,
            is_reference: false,
            reference_source: None,
            reference_group: None,
                base: PartBase::ImportedStep {
                    step_data: std::sync::Arc::clone(&shared_step),
                    body_index,
                    source_name: filename.to_string(),
                },
                steps: Vec::new(),
                replica_group: None,
                replica_pose: None,
            });
            if let Some(body) = ev.body.as_ref() {
                remember_imported_step_body(step_text, body_index, body);
            }
            self.cache.insert(id.clone(), Ok(ev));
            ids.push(id.clone());
            self.record_history("import_step", "import", format!("Import {filename}"), serde_json::json!({ "filename": filename, "body_index": body_index }), Some(id), None, None);
        }
        if group_multi {
            let names: Vec<(String, String)> = ids.iter().filter_map(|id| {
                self.project.parts.iter().find(|p| p.id == *id).map(|p| (p.id.clone(), p.name.clone()))
            }).collect();
            self.apply_import_hierarchy(step_text, filename, &names);
            self.mark_imported_reference(&ids, Some(filename.to_string()));
        }
        Ok(ids)
    }

    /// Keep a recursive Part → Subpart tree from a STEP or `.sc` import.
    pub fn apply_import_hierarchy(&mut self, step_text: &str, filename: &str, parts: &[(String, String)]) {
        if parts.is_empty() {
            return;
        }
        if let Some(mut tree) = crate::part_tree::step_hierarchy(step_text) {
            crate::part_tree::bind_parts(&mut tree, parts);
            if tree.name == "Imported Part" {
                tree.name = import_parent_name(filename);
            }
            self.write_part_tree(&tree);
            return;
        }
        if parts.len() > 1 {
            let ids: Vec<String> = parts.iter().map(|(id, _)| id.clone()).collect();
            self.group_parts_as_subparts(&import_parent_name(filename), &ids);
        }
    }

    /// Insert one cached SolidCraft body that was decoded and tessellated already.
    pub fn insert_cached_solid(&mut self, name: String, ev: EvaluatedPart, filename: &str) -> Result<String, String> {
        let id = self.project.alloc_id("part");
        let color = self.project.next_color();
        self.project.parts.push(Part {
            id: id.clone(),
            name: name.clone(),
            visible: true,
            color,
            material: None,
            history_enabled: true,
            is_reference: false,
            reference_source: None,
            reference_group: None,
            base: PartBase::Mesh {
                positions: ev.mesh.positions.clone(),
                normals: ev.mesh.normals.clone(),
                indices: ev.mesh.indices.clone(),
                source_name: filename.to_string(),
                mesh_bin: None,
            },
            steps: Vec::new(),
            replica_group: None,
            replica_pose: None,
        });
        self.cache.insert(id.clone(), Ok(ev));
        self.record_history("import_step", "import", format!("Import {filename}"), serde_json::json!({ "filename": filename, "body": name }), Some(id.clone()), None, None);
        Ok(id)
    }

    pub fn write_part_tree(&mut self, tree: &crate::part_tree::PartNode) {
        let mut meta = self.project.scene_meta.clone().unwrap_or_else(|| serde_json::json!({}));
        if !meta.is_object() {
            meta = serde_json::json!({});
        }
        meta["partHierarchy"] = crate::part_tree::hierarchy_json(tree);
        self.project.scene_meta = Some(meta);
    }

    /// Nest imported pieces under one collapsible parent Part. The parent is a tree node;
    /// each imported body stays a Subpart the user can expand and select.
    pub fn group_parts_as_subparts(&mut self, parent_name: &str, ids: &[String]) {
        if ids.len() < 2 {
            return;
        }
        let mut meta = self.project.scene_meta.clone().unwrap_or_else(|| serde_json::json!({}));
        if !meta.is_object() {
            meta = serde_json::json!({});
        }
        let mut hier = meta.get("partHierarchy").cloned().unwrap_or_else(|| serde_json::json!({
            "parents": {},
            "assemblies": [],
            "collapsed": {},
            "hidden": {}
        }));
        if !hier.is_object() {
            hier = serde_json::json!({ "parents": {}, "assemblies": [], "collapsed": {}, "hidden": {} });
        }
        let parent_id = format!("grp{}", self.project.next_id);
        self.project.next_id += 1;
        let parent_key = format!("a:{parent_id}");
        if let Some(list) = hier.get_mut("assemblies").and_then(|v| v.as_array_mut()) {
            list.push(serde_json::json!({ "id": parent_id, "name": parent_name, "parentId": null }));
        } else {
            hier["assemblies"] = serde_json::json!([{ "id": parent_id, "name": parent_name, "parentId": null }]);
        }
        if !hier.get("parents").map(|v| v.is_object()).unwrap_or(false) {
            hier["parents"] = serde_json::json!({});
        }
        if let Some(parents) = hier.get_mut("parents").and_then(|v| v.as_object_mut()) {
            for id in ids {
                parents.insert(format!("p:{id}"), serde_json::json!(parent_key));
            }
        }
        if !hier.get("collapsed").map(|v| v.is_object()).unwrap_or(false) {
            hier["collapsed"] = serde_json::json!({});
        }
        hier["collapsed"][&parent_key] = serde_json::json!(true);
        meta["partHierarchy"] = hier;
        self.project.scene_meta = Some(meta);
    }

    /// Move or rotate every Subpart of a parent Part by the same transform.
    pub fn transform_parts(
        &mut self,
        ids: &[String],
        dx: f64,
        dy: f64,
        dz: f64,
        rotate: Option<RotateSpec>,
    ) -> Result<(), String> {
        if ids.is_empty() {
            return Err("No Subparts to transform".into());
        }
        self.push_undo();
        let keep = self.undo_stack.len();
        for id in ids {
            self.transform_part_inner(id, dx, dy, dz, rotate.clone(), false)?;
        }
        self.undo_stack.truncate(keep);
        Ok(())
    }

    /// Move or copy many parts under one undo entry. Returns the ids that changed,
    /// including newly created copies.
    pub fn transform_batch(
        &mut self,
        ids: &[String],
        dx: f64,
        dy: f64,
        dz: f64,
        rotate: Option<RotateSpec>,
        copy: bool,
    ) -> Result<Vec<String>, String> {
        self.transform_batch_ex(ids, dx, dy, dz, rotate, copy, false)
    }

    pub fn transform_batch_ex(
        &mut self,
        ids: &[String],
        dx: f64,
        dy: f64,
        dz: f64,
        rotate: Option<RotateSpec>,
        copy: bool,
        skip_undo: bool,
    ) -> Result<Vec<String>, String> {
        if ids.is_empty() {
            return Err("No parts to transform".into());
        }
        if !skip_undo {
            self.push_undo();
        }
        let keep = self.undo_stack.len();
        let mut changed = Vec::new();
        for id in ids {
            let target = self.transform_part(id, dx, dy, dz, rotate.clone(), copy)?;
            changed.push(id.clone());
            if copy && target != *id {
                changed.push(target);
            }
        }
        self.undo_stack.truncate(keep);
        changed.sort();
        changed.dedup();
        self.collapse_reference_history(&changed, if copy { "copy" } else if rotate.is_some() { "rotate" } else { "move" });
        Ok(changed)
    }

    pub fn set_reference(&mut self, ids: &[String], is_reference: bool, source: Option<String>) -> Result<(), String> {
        if ids.is_empty() {
            return Err("No parts to mark".into());
        }
        self.push_undo();
        let group = if is_reference { Some(self.project.alloc_id("ref")) } else { None };
        for id in ids {
            let Some(part) = self.project.parts.iter_mut().find(|p| p.id == *id) else {
                return Err(format!("Part not found: {id}"));
            };
            part.is_reference = is_reference;
            part.reference_group = group.clone();
            if is_reference {
                if let Some(src) = source.clone() {
                    part.reference_source = Some(src);
                }
            }
        }
        Ok(())
    }

    /// Mark imported multi-part geometry as one rigid Reference Part group.
    /// Import already recorded undo, so this does not push another snapshot.
    pub fn mark_imported_reference(&mut self, ids: &[String], source: Option<String>) {
        if ids.len() < 2 {
            return;
        }
        let group = self.project.alloc_id("ref");
        for id in ids {
            if let Some(part) = self.project.parts.iter_mut().find(|p| p.id == *id) {
                part.is_reference = true;
                part.reference_group = Some(group.clone());
                if let Some(src) = source.clone() {
                    part.reference_source = Some(src);
                }
            }
        }
        self.collapse_reference_import_history(ids);
    }

    pub fn reference_group_title(&self, ids: &[String]) -> String {
        let parts: Vec<&Part> = ids.iter().filter_map(|id| self.project.parts.iter().find(|p| p.id == *id)).collect();
        let from_source = parts.iter().find_map(|p| p.reference_source.as_deref()).map(|src| {
            src.rsplit(['/', '\\']).next().unwrap_or(src)
                .trim_end_matches(".step").trim_end_matches(".STEP")
                .trim_end_matches(".stp").trim_end_matches(".STP")
                .trim_end_matches(".skp").trim_end_matches(".SKP")
                .trim_end_matches(".sc").trim_end_matches(".SC")
                .trim_end_matches(".3mf").trim_end_matches(".3MF")
                .trim_end_matches(".stl").trim_end_matches(".STL")
                .to_string()
        });
        let from_tree = self.project.scene_meta.as_ref()
            .and_then(|m| m.get("partHierarchy"))
            .and_then(|h| h.get("assemblies"))
            .and_then(|a| a.as_array())
            .and_then(|list| list.iter().find_map(|node| {
                let parent = node.get("parentId").and_then(|v| v.as_str());
                if parent.is_none() || parent == Some("") {
                    node.get("name").and_then(|v| v.as_str()).map(|s| s.to_string())
                } else {
                    None
                }
            }));
        let name = from_source.or(from_tree).unwrap_or_else(|| {
            parts.first().map(|p| p.name.clone()).unwrap_or_else(|| "Reference Part".into())
        });
        format!("{name} · REF ({} subparts)", parts.len().max(ids.len()))
    }

    fn collapse_reference_history(&mut self, ids: &[String], tool: &str) {
        if ids.len() < 2 {
            return;
        }
        let all_ref = ids.iter().all(|id| self.project.parts.iter().any(|p| p.id == *id && p.is_reference));
        if !all_ref {
            return;
        }
        let idset: std::collections::HashSet<&str> = ids.iter().map(|s| s.as_str()).collect();
        while let Some(last) = self.project.history.last() {
            let hit = last.tool == tool && last.part_id.as_deref().map(|p| idset.contains(p)).unwrap_or(false);
            if hit {
                self.project.history.pop();
            } else {
                break;
            }
        }
        let label = self.reference_group_title(ids);
        self.record_history(tool, "transform", label, serde_json::json!({ "ids": ids, "reference": true }), ids.first().cloned(), None, None);
    }

    fn collapse_reference_import_history(&mut self, ids: &[String]) {
        if ids.len() < 2 {
            return;
        }
        let idset: std::collections::HashSet<&str> = ids.iter().map(|s| s.as_str()).collect();
        let import_tools = ["import_step", "import_skp", "mesh_slicer", "import"];
        while let Some(last) = self.project.history.last() {
            let hit = import_tools.iter().any(|t| last.tool == *t)
                && last.part_id.as_deref().map(|p| idset.contains(p)).unwrap_or(false);
            if hit {
                self.project.history.pop();
            } else {
                break;
            }
        }
        let label = format!("Import {}", self.reference_group_title(ids));
        self.record_history("import_step", "import", label, serde_json::json!({ "ids": ids, "reference": true }), ids.first().cloned(), None, None);
    }

    pub fn apply_op(&mut self, part_id: &str, op: PartOp) -> Result<(), String> {
        let undo_before = self.undo_stack.len();
        let recorded = op.clone();
        self.apply_op_inner(part_id, op)?;
        if self.undo_stack.len() != undo_before {
            self.sync_replicas_or_undo(part_id)?;
            self.record_part_op(part_id, &recorded);
        }
        Ok(())
    }

    pub(crate) fn record_part_op(&mut self, part_id: &str, op: &PartOp) {
        let (tool, kind, label) = match op {
            PartOp::PushPull { distance, .. } => ("push_pull", "push_pull", format!("Push/Pull {distance}")),
            PartOp::CutHole { .. } => ("hole_wizard", "cut_hole", "Hole".into()),
            PartOp::CutPocket { .. } => ("push_pull", "cut_pocket", "Pocket".into()),
            PartOp::SketchExtrude { is_cut, .. } => ("push_pull", "sketch_extrude", if *is_cut { "Sketch Cut".into() } else { "Sketch Join".into() }),
            PartOp::Transform { rotate_angle_deg, .. } => {
                if rotate_angle_deg.abs() > 0.01 { ("rotate", "transform", "Rotate".into()) } else { ("move", "transform", "Move".into()) }
            }
            PartOp::Fillet { .. } => ("fillet", "fillet", "Fillet".into()),
            PartOp::Chamfer { .. } => ("chamfer", "chamfer", "Chamfer".into()),
            PartOp::Scale { factors, .. } => {
                if factors.iter().any(|f| *f < 0.0) { ("scale", "scale", "Scale / Mirror".into()) } else { ("scale", "scale", "Scale".into()) }
            }
            PartOp::Shell { .. } => ("shell", "shell", "Shell".into()),
            PartOp::HoleWizard { .. } => ("hole_wizard", "hole_wizard", "Hole".into()),
            PartOp::Draft { .. } => ("draft", "draft", "Draft".into()),
            PartOp::DirectFaceEdit { .. } => ("direct_face", "direct_face_edit", "Face Edit".into()),
            PartOp::Mirror { .. } => ("mirror_3d", "mirror", "Mirror".into()),
            PartOp::Thread { .. } => ("thread", "thread", "Thread".into()),
            PartOp::RibEmboss { .. } => ("rib_emboss", "rib_emboss", "Rib / Emboss".into()),
            PartOp::Joinery { label, .. } => ("joinery", "joinery", label.clone()),
            PartOp::Artwork { .. } => ("artwork_vcarve", "artwork", "Artwork".into()),
            PartOp::PolyPipe { req, .. } => ("polypipe", "polypipe", crate::history::polypipe_label(req)),
            PartOp::Boolean { op, .. } => ("boolean_combine", "boolean", format!("Boolean {op}")),
            PartOp::Woodwork { joint_type, .. } => ("woodwork_joints", "woodwork", format!("Woodwork {joint_type}")),
            PartOp::Split { .. } => ("split_body", "split", "Split Body".into()),
        };
        let params = serde_json::to_value(op).unwrap_or(serde_json::json!({}));
        self.record_history(tool, kind, label, params, Some(part_id.to_string()), Some(op.id().to_string()), None);
    }

    fn pose_of(&self, idx: usize) -> ReplicaPose {
        self.project.parts[idx].replica_pose.clone().unwrap_or_default()
    }

    fn group_members(&self, gid: &str) -> Vec<usize> {
        self.project
            .parts
            .iter()
            .enumerate()
            .filter(|(_, p)| p.replica_group.as_deref() == Some(gid))
            .map(|(i, _)| i)
            .collect()
    }

    /// Drop replica links from groups that have fewer than 2 members left.
    pub fn cleanup_replica_groups(&mut self) {
        let mut counts: HashMap<String, usize> = HashMap::new();
        for p in &self.project.parts {
            if let Some(g) = &p.replica_group {
                *counts.entry(g.clone()).or_insert(0) += 1;
            }
        }
        for p in &mut self.project.parts {
            if let Some(g) = &p.replica_group {
                if counts.get(g).copied().unwrap_or(0) < 2 {
                    p.replica_group = None;
                    p.replica_pose = None;
                }
            }
        }
    }

    fn sync_replicas_or_undo(&mut self, part_id: &str) -> Result<(), String> {
        if let Err(e) = self.sync_replicas_from(part_id) {
            self.undo().ok();
            return Err(format!("Linked replica update failed: {e}"));
        }
        Ok(())
    }

    /// Copy the geometry of `part_id` onto every other member of its replica group,
    /// re-applying each member's own placement relative to the source.
    pub fn sync_replicas_from(&mut self, part_id: &str) -> Result<(), String> {
        let Some(sidx) = self.project.parts.iter().position(|p| p.id == part_id) else {
            return Ok(());
        };
        let Some(gid) = self.project.parts[sidx].replica_group.clone() else {
            return Ok(());
        };
        let members = self.group_members(&gid);
        if members.len() < 2 {
            return Ok(());
        }
        let src = self.project.parts[sidx].clone();
        let src_inv = self.pose_of(sidx).inverse();
        for tidx in members {
            if tidx == sidx {
                continue;
            }
            let m = self.pose_of(tidx).compose(&src_inv);
            let t = &mut self.project.parts[tidx];
            t.base = src.base.clone();
            t.steps = src.steps.clone();
            t.history_enabled = src.history_enabled;
            if !m.is_identity() {
                let (pivot, axis, angle_deg, translate) = m.to_transform_step();
                let op_id = format!("replica_place_{}", t.id);
                t.steps.push(PartOp::Transform {
                    id: op_id,
                    dx: translate[0],
                    dy: translate[1],
                    dz: translate[2],
                    rotate_pivot: if angle_deg.abs() > 1e-9 { Some(pivot) } else { None },
                    rotate_axis: if angle_deg.abs() > 1e-9 { Some(axis) } else { None },
                    rotate_angle_deg: angle_deg,
                });
            }
            let tid = t.id.clone();
            self.rebuild_part(&tid)?;
        }
        Ok(())
    }

    /// A linked replica's base origin was edited (placement change): fold the world
    /// displacement into its pose so later linked geometry edits keep it in place.
    pub fn note_base_origin_shift(&mut self, part_id: &str, old_origin: [f64; 3], new_origin: [f64; 3]) {
        let Some(idx) = self.project.parts.iter().position(|p| p.id == part_id) else { return };
        if self.project.parts[idx].replica_group.is_none() {
            return;
        }
        let d = [new_origin[0] - old_origin[0], new_origin[1] - old_origin[1], new_origin[2] - old_origin[2]];
        if d.iter().all(|v| v.abs() < 1e-12) {
            return;
        }
        // Rotation accumulated by transform steps after the base.
        let mut rot = ReplicaPose::identity();
        for st in &self.project.parts[idx].steps {
            if let PartOp::Transform { rotate_pivot, rotate_axis, rotate_angle_deg, .. } = st {
                if rotate_angle_deg.abs() > 1e-9 {
                    let rp = rotate_pivot.unwrap_or([0.0; 3]);
                    let ra = rotate_axis.unwrap_or([0.0, 0.0, 1.0]);
                    let rr = ReplicaPose::rigid([0.0; 3], rp, ra, rotate_angle_deg.to_radians());
                    rot = ReplicaPose { r: rr.r, t: [0.0; 3] }.compose(&rot);
                }
            }
        }
        let w = rot.apply_dir(d);
        let mut pose = self.pose_of(idx);
        pose.t = [pose.t[0] + w[0], pose.t[1] + w[1], pose.t[2] + w[2]];
        self.project.parts[idx].replica_pose = Some(pose);
    }

    pub fn make_unique(&mut self, part_id: &str) -> Result<(), String> {
        let idx = self
            .project
            .parts
            .iter()
            .position(|p| p.id == part_id)
            .ok_or_else(|| format!("Part not found: {part_id}"))?;
        if self.project.parts[idx].replica_group.is_none() {
            return Ok(());
        }
        self.push_undo();
        self.project.parts[idx].replica_group = None;
        self.project.parts[idx].replica_pose = None;
        self.cleanup_replica_groups();
        Ok(())
    }

    pub fn delete_part(&mut self, part_id: &str) -> Result<(), String> {
        let idx = self
            .project
            .parts
            .iter()
            .position(|p| p.id == part_id)
            .ok_or_else(|| format!("Part not found: {part_id}"))?;
        self.push_undo();
        self.project.parts.remove(idx);
        self.cache.remove(part_id);
        self.cleanup_replica_groups();
        self.record_history("eraser", "delete", "Delete Part", serde_json::json!({ "part_id": part_id }), Some(part_id.to_string()), None, None);
        Ok(())
    }

    fn apply_op_inner(&mut self, part_id: &str, op: PartOp) -> Result<(), String> {
        let idx = self
            .project
            .parts
            .iter()
            .position(|p| p.id == part_id)
            .ok_or_else(|| format!("Part not found: {part_id}"))?;

        self.push_undo();
        let history_enabled = self.project.parts[idx].history_enabled;
        if history_enabled {
            // CC-114: every committed Push/Pull is recorded as its own History step (box, cylinder,
            // and general solids alike) so it shows in History, replays on rebuild, and can be
            // rolled back / undone. Only the minimum-size guards for pristine Box/Cylinder bases remain.
            if let PartOp::PushPull { normal, distance, .. } = &op {
                let d = *distance;
                if d.abs() < 1e-6 {
                    self.undo_stack.pop();
                    return Ok(());
                }
                let n = normalize3(*normal).unwrap_or([0.0, 0.0, 1.0]);

                if self.project.parts[idx].steps.is_empty() {
                    match &self.project.parts[idx].base {
                        PartBase::Box { width, depth, height, .. } => {
                            let (cur, name, axis) = if n[0].abs() > 0.999 {
                                (*width, "Box width", true)
                            } else if n[1].abs() > 0.999 {
                                (*depth, "Box depth", true)
                            } else if n[2].abs() > 0.999 {
                                (*height, "Box height", true)
                            } else {
                                (0.0, "", false)
                            };
                            if axis && cur + d < 0.5 {
                                self.undo_stack.pop();
                                return Err(format!("{name} cannot shrink below 0.5 mm"));
                            }
                        }
                        PartBase::Cylinder { diameter, height, .. } => {
                            if n[2].abs() > 0.999 {
                                if *height + d < 0.5 {
                                    self.undo_stack.pop();
                                    return Err("Cylinder height cannot shrink below 0.5 mm".into());
                                }
                            } else if n[2].abs() < 0.05 && *diameter + 2.0 * d < 1.0 {
                                self.undo_stack.pop();
                                return Err("Cylinder diameter cannot shrink below 1.0 mm".into());
                            }
                        }
                        _ => {}
                    }
                }
            }

            let before_bbox = self.cache.get(part_id).and_then(|r| r.as_ref().ok()).map(|ev| (ev.bbox_min, ev.bbox_max));
            let incremental_body = if !matches!(self.project.parts[idx].base, PartBase::Mesh { .. })
                && !matches!(op, PartOp::Artwork { .. })
            {
                self.cache.get(part_id).and_then(|r| r.as_ref().ok()).and_then(|ev| ev.body.clone())
            } else {
                None
            };
            self.project.parts[idx].steps.push(op.clone());
            let apply_res = if let Some(cur_body) = incremental_body {
                match apply_single_op(&cur_body, &op).and_then(tessellate_body) {
                    Ok(mut ev) => {
                        crate::artwork::apply_artwork_ops(&mut ev, &self.project.parts[idx].steps);
                        self.cache.insert(part_id.to_string(), Ok(ev));
                        Ok(())
                    }
                    Err(e) => Err(e),
                }
            } else {
                self.rebuild_part(part_id)
            };
            if let Err(e) = apply_res {
                self.undo().ok();
                return Err(e);
            }
            if let (PartOp::PushPull { face_point, normal, distance, .. }, Some((bmin, bmax))) = (&op, before_bbox) {
                let after = self.cache.get(part_id).and_then(|r| r.as_ref().ok());
                let unchanged = after.map(|ev| {
                    (0..3).all(|i| (ev.bbox_min[i] - bmin[i]).abs() < 1e-4 && (ev.bbox_max[i] - bmax[i]).abs() < 1e-4)
                }).unwrap_or(true);
                let point_off_part = face_point[0] < bmin[0] - 1.0 || face_point[0] > bmax[0] + 1.0
                    || face_point[1] < bmin[1] - 1.0 || face_point[1] > bmax[1] + 1.0
                    || face_point[2] < bmin[2] - 1.0 || face_point[2] > bmax[2] + 1.0;
                if unchanged && point_off_part && distance.abs() >= 0.01 {
                    let retry_face = self.cache.get(part_id).and_then(|r| r.as_ref().ok()).and_then(|part| {
                        part.faces.iter().min_by(|a, b| {
                            let da = (a.centroid[0] - face_point[0]).powi(2) + (a.centroid[1] - face_point[1]).powi(2) + (a.centroid[2] - face_point[2]).powi(2);
                            let db = (b.centroid[0] - face_point[0]).powi(2) + (b.centroid[1] - face_point[1]).powi(2) + (b.centroid[2] - face_point[2]).powi(2);
                            da.total_cmp(&db)
                        }).map(|face| (face.centroid, face.normal.unwrap_or(*normal)))
                    });
                    if let Some((centroid, face_normal)) = retry_face {
                            let retry = PartOp::PushPull {
                                id: op.id().to_string(),
                                face_point: centroid,
                                normal: face_normal,
                                distance: *distance,
                            };
                            if let Some(last) = self.project.parts[idx].steps.last_mut() {
                                *last = retry;
                            }
                            if let Err(e) = self.rebuild_part(part_id) {
                                self.undo().ok();
                                return Err(e);
                            }
                    }
                }
            }
        } else {
            // Direct / no-history mode: apply directly to current body and bake to STEP.
            let current_body = self
                .cache
                .get(part_id)
                .and_then(|r| r.as_ref().ok())
                .and_then(|ev| ev.body.clone())
                .ok_or("Part has no valid body")?;
            let next_body = match apply_single_op(&current_body, &op) {
                Ok(b) => b,
                Err(e) => {
                    self.undo().ok();
                    return Err(e);
                }
            };
            let name = self.project.parts[idx].name.clone();
            let step_data = io::export_step(&[&next_body], &name)?;
            let ev = tessellate_body(next_body)?;
            self.project.parts[idx].base = PartBase::ImportedStep {
                step_data: step_data.into(),
                body_index: 0,
                source_name: "Direct Solid".into(),
            };
            self.project.parts[idx].steps.clear();
            self.cache.insert(part_id.to_string(), Ok(ev));
        }
        Ok(())
    }

    /// Parts whose bounding box overlaps the solid produced by extruding `shape`.
    fn overlapping_parts(
        &self,
        shape: &SketchShape,
        plane_origin: [f64; 3],
        u_axis: [f64; 3],
        v_axis: [f64; 3],
        normal: [f64; 3],
        distance: f64,
        through: bool,
    ) -> Result<Vec<String>, String> {
        if distance.abs() < 1e-4 && !through {
            return Ok(vec![]);
        }
        let (s0, e0) = if through {
            (-100000.0, 1.0)
        } else if distance < 0.0 {
            (distance, 0.5)
        } else {
            (-0.5, distance.max(0.5))
        };
        let tool = build_sketch_body(shape, plane_origin, u_axis, v_axis, normal, s0, e0)?;
        let tm = measure(&tool).map_err(|e| format!("Measure failed: {e:?}"))?;
        let tmin = [tm.bbox.min.x, tm.bbox.min.y, tm.bbox.min.z];
        let tmax = [tm.bbox.max.x, tm.bbox.max.y, tm.bbox.max.z];
        let mut hits = Vec::new();
        for p in &self.project.parts {
            if !p.visible {
                continue;
            }
            if let Some(Ok(ev)) = self.cache.get(&p.id) {
                let overlap = (0..3).all(|i| tmin[i] < ev.bbox_max[i] - 1e-6 && ev.bbox_min[i] < tmax[i] - 1e-6);
                if overlap {
                    hits.push(p.id.clone());
                }
            }
        }
        Ok(hits)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn sketch_extrude(
        &mut self,
        shape: SketchShape,
        plane_origin: [f64; 3],
        u_axis: [f64; 3],
        v_axis: [f64; 3],
        normal: [f64; 3],
        distance: f64,
        mode: &str,
        target_part_id: Option<String>,
        through: bool,
        name: Option<String>,
    ) -> Result<String, String> {
        // Resolve Auto / overlapping-part targets (sketch drawn on ground or straddling an edge/corner).
        let mut mode = mode.to_string();
        let mut target_part_id = target_part_id;
        let mut distance = distance;
        if mode == "join" {
            mode = "add".into();
        }
        if mode == "auto" && target_part_id.is_none() {
            // Auto on ground: pushing down into an overlapped part cuts it; otherwise new part.
            let hits = self.overlapping_parts(&shape, plane_origin, u_axis, v_axis, normal, distance, false)?;
            mode = if !hits.is_empty() && distance < 0.0 { "cut".into() } else { "new".into() };
            if mode == "cut" {
                target_part_id = None;
            }
        } else if mode == "auto" {
            mode = if distance < 0.0 { "cut".into() } else { "add".into() };
        }
        if (mode == "cut" || mode == "add") && target_part_id.is_none() {
            let mut hits = self.overlapping_parts(&shape, plane_origin, u_axis, v_axis, normal, distance, through && mode == "cut")?;
            if hits.is_empty() && mode == "cut" && !through {
                // Ground sketch extruded the other way: try the opposite direction.
                let flipped = self.overlapping_parts(&shape, plane_origin, u_axis, v_axis, normal, -distance, false)?;
                if !flipped.is_empty() {
                    distance = -distance;
                    hits = flipped;
                }
            }
            if hits.is_empty() {
                return Err(if mode == "cut" {
                    "Cut: the extruded shape does not overlap any part".into()
                } else {
                    "Join: the extruded shape does not overlap any part".into()
                });
            }
            if mode == "cut" && hits.len() > 1 {
                self.push_undo();
                let undo_len = self.undo_stack.len();
                for pid in &hits {
                    let op_id = self.project.alloc_id("op");
                    let op = PartOp::SketchExtrude {
                        id: op_id,
                        shape: shape.clone(),
                        plane_origin,
                        u_axis,
                        v_axis,
                        normal,
                        distance,
                        is_cut: true,
                        through,
                    };
                    let res = self.apply_op_inner(pid, op);
                    while self.undo_stack.len() > undo_len {
                        self.undo_stack.pop();
                    }
                    if let Err(e) = res {
                        self.undo().ok();
                        return Err(e);
                    }
                    if let Err(e) = self.sync_replicas_from(pid) {
                        self.undo().ok();
                        return Err(e);
                    }
                }
                return Ok(hits[0].clone());
            }
            target_part_id = Some(hits[0].clone());
        }
        match mode.as_str() {
            "new" => {
                if distance.abs() < 1e-4 {
                    return Err("Extrude distance must be non-zero".into());
                }
                self.push_undo();
                let id = self.project.alloc_id("part");
                let n_parts = self.project.parts.len() + 1;
                let color = self.project.next_color();

                // Prefer native Box/Cylinder bases when drawn on an axis-aligned plane so
                // the new part gets clean editable dimensions & zero history clutter!
                let (base, default_name) = try_native_base_from_sketch(
                    &shape,
                    plane_origin,
                    u_axis,
                    v_axis,
                    normal,
                    distance,
                    n_parts,
                )
                .unwrap_or_else(|| {
                    (
                        PartBase::SketchExtrude {
                            shape: shape.clone(),
                            plane_origin,
                            u_axis,
                            v_axis,
                            normal,
                            distance,
                        },
                        format!("Panel {n_parts}"),
                    )
                });
                let default_name = if default_name.starts_with("Cylinder ") {
                    next_numbered_name(&self.project.parts, "Cylinder")
                } else {
                    next_numbered_name(&self.project.parts, "Panel")
                };

                self.project.parts.push(Part {
                    id: id.clone(),
                    name: name.unwrap_or(default_name),
                    visible: true,
                    color,
                    material: None,
                    history_enabled: true,
            is_reference: false,
            reference_source: None,
            reference_group: None,
                    base,
                    steps: Vec::new(),
                    replica_group: None,
                    replica_pose: None,

                });
                if let Err(e) = self.rebuild_part(&id) {
                    self.undo().ok();
                    return Err(e);
                }
                self.record_history("push_pull", "sketch_extrude", "Sketch Extrude", serde_json::json!({ "distance": distance, "mode": "new" }), Some(id.clone()), None, None);
                Ok(id)
            }
            "add" | "cut" => {
                let target_id = target_part_id
                    .ok_or_else(|| format!("mode '{mode}' requires target_part_id"))?;
                let is_cut = mode == "cut";
                if !is_cut && distance.abs() < 1e-4 {
                    return Err("Extrude distance must be non-zero".into());
                }
                if is_cut && !through && distance.abs() < 1e-4 {
                    return Err("Cut depth must be non-zero".into());
                }
                let op_id = self.project.alloc_id("op");
                let op = PartOp::SketchExtrude {
                    id: op_id,
                    shape,
                    plane_origin,
                    u_axis,
                    v_axis,
                    normal,
                    distance,
                    is_cut,
                    through,
                };
                self.apply_op(&target_id, op)?;
                Ok(target_id)
            }
            other => Err(format!("Unsupported sketch extrude mode: {other}")),
        }
    }

    /// Replace the sketch that created a base or a sketch extrude/cut, then rebuild every later step.
    pub fn reedit_sketch_feature(
        &mut self,
        part_id: &str,
        step_id: Option<&str>,
        shape: SketchShape,
        plane_origin: [f64; 3],
        u_axis: [f64; 3],
        v_axis: [f64; 3],
        normal: [f64; 3],
        distance: f64,
    ) -> Result<(), String> {
        let idx = self
            .project
            .parts
            .iter()
            .position(|p| p.id == part_id)
            .ok_or_else(|| format!("Part not found: {part_id}"))?;
        self.push_undo();
        if let Some(step_id) = step_id.filter(|s| !s.is_empty()) {
            let step = self.project.parts[idx]
                .steps
                .iter_mut()
                .find(|s| s.id() == step_id)
                .ok_or_else(|| format!("Sketch step not found: {step_id}"))?;
            match step {
                PartOp::SketchExtrude {
                    shape: slot,
                    plane_origin: po,
                    u_axis: ua,
                    v_axis: va,
                    normal: nm,
                    distance: dist,
                    ..
                } => {
                    *slot = shape;
                    *po = plane_origin;
                    *ua = u_axis;
                    *va = v_axis;
                    *nm = normal;
                    if distance.abs() > 1e-6 {
                        *dist = distance;
                    }
                }
                _ => return Err("That history step is not a sketch feature".into()),
            }
        } else {
            let n_parts = self.project.parts.len();
            let base = &self.project.parts[idx].base;
            let next = match base {
                PartBase::SketchExtrude { distance: old_dist, .. } => PartBase::SketchExtrude {
                    shape: shape.clone(),
                    plane_origin,
                    u_axis,
                    v_axis,
                    normal,
                    distance: if distance.abs() > 1e-6 { distance } else { *old_dist },
                },
                PartBase::Box { .. } | PartBase::Cylinder { .. } => {
                    let dist = if distance.abs() > 1e-6 {
                        distance
                    } else {
                        match base {
                            PartBase::Box { height, .. } => *height,
                            PartBase::Cylinder { height, .. } => *height,
                            _ => distance,
                        }
                    };
                    try_native_base_from_sketch(&shape, plane_origin, u_axis, v_axis, normal, dist, n_parts)
                        .map(|(b, _)| b)
                        .unwrap_or(PartBase::SketchExtrude {
                            shape: shape.clone(),
                            plane_origin,
                            u_axis,
                            v_axis,
                            normal,
                            distance: dist,
                        })
                }
                _ => {
                    return Err("This part was not created from an editable sketch".into());
                }
            };
            self.project.parts[idx].base = next;
        }
        if let Err(e) = self.rebuild_part(part_id) {
            self.undo().ok();
            return Err(e);
        }
        self.sync_replicas_or_undo(part_id)?;
        self.record_history(
            "push_pull",
            "sketch_reedit",
            "Edit Sketch",
            serde_json::json!({ "part_id": part_id, "step_id": step_id }),
            Some(part_id.to_string()),
            step_id.map(|s| s.to_string()),
            None,
        );
        Ok(())
    }

    pub fn transform_part(
        &mut self,
        part_id: &str,
        dx: f64,
        dy: f64,
        dz: f64,
        rotate: Option<RotateSpec>,
        copy: bool,
    ) -> Result<String, String> {
        let undo_before = self.undo_stack.len();
        let target_id = self.transform_part_inner(part_id, dx, dy, dz, rotate.clone(), copy)?;
        if self.undo_stack.len() == undo_before {
            return Ok(target_id);
        }
        // Track replica links + placement (placement only; geometry stays linked).
        let motion = match &rotate {
            Some(r) if r.angle_deg.abs() > 1e-6 => {
                ReplicaPose::rigid([dx, dy, dz], r.pivot, r.axis, r.angle_deg.to_radians())
            }
            _ => ReplicaPose::translation([dx, dy, dz]),
        };
        if copy {
            let Some(sidx) = self.project.parts.iter().position(|p| p.id == part_id) else {
                return Ok(target_id);
            };
            if self.project.parts[sidx].replica_group.is_none() {
                let gid = self.project.alloc_id("replica");
                self.project.parts[sidx].replica_group = Some(gid);
                self.project.parts[sidx].replica_pose = Some(ReplicaPose::identity());
            }
            let gid = self.project.parts[sidx].replica_group.clone();
            let src_pose = self.pose_of(sidx);
            if let Some(tidx) = self.project.parts.iter().position(|p| p.id == target_id) {
                self.project.parts[tidx].replica_group = gid;
                self.project.parts[tidx].replica_pose = Some(motion.compose(&src_pose));
                // Keep linked replicas looking alike (same colour/material as the source).
                self.project.parts[tidx].color = self.project.parts[sidx].color.clone();
                self.project.parts[tidx].material = self.project.parts[sidx].material.clone();
            }
        } else if let Some(tidx) = self.project.parts.iter().position(|p| p.id == target_id) {
            if self.project.parts[tidx].replica_group.is_some() {
                let pose = self.pose_of(tidx);
                self.project.parts[tidx].replica_pose = Some(motion.compose(&pose));
            }
        }
        Ok(target_id)
    }

    fn transform_part_inner(
        &mut self,
        part_id: &str,
        dx: f64,
        dy: f64,
        dz: f64,
        rotate: Option<RotateSpec>,
        copy: bool,
    ) -> Result<String, String> {
        let orig_idx = self
            .project
            .parts
            .iter()
            .position(|p| p.id == part_id)
            .ok_or_else(|| format!("Part not found: {part_id}"))?;

        let has_rot = rotate
            .as_ref()
            .map_or(false, |r| r.angle_deg.abs() > 1e-6);
        let has_trans = dx.abs() > 1e-6 || dy.abs() > 1e-6 || dz.abs() > 1e-6;
        if !has_rot && !has_trans && !copy {
            return Ok(part_id.to_string());
        }

        self.push_undo();

        let (target_idx, target_id) = if copy {
            let mut cloned = self.project.parts[orig_idx].clone();
            let new_id = self.project.alloc_id("part");
            cloned.id = new_id.clone();
            cloned.name = unique_copy_name(&self.project.parts, &cloned.name);
            cloned.color = self.project.next_color();
            self.project.parts.push(cloned);
            (self.project.parts.len() - 1, new_id)
        } else {
            (orig_idx, part_id.to_string())
        };

        let history_enabled = self.project.parts[target_idx].history_enabled;

        // Every Move / Rotate is its own History step so it can be reopened and edited.
        if has_rot || has_trans {
            let (rp, ra, rdeg) = match rotate.as_ref() {
                Some(r) if r.angle_deg.abs() > 1e-6 => (Some(r.pivot), Some(r.axis), r.angle_deg),
                _ => (None, None, 0.0),
            };
            let op_id = self.project.alloc_id("op");
            let op = PartOp::Transform {
                id: op_id,
                dx,
                dy,
                dz,
                rotate_pivot: rp,
                rotate_axis: ra,
                rotate_angle_deg: rdeg,
            };

            if history_enabled {
                // Merge consecutive pure-translation steps cleanly
                let mut merged = false;
                if !has_rot {
                    if let Some(PartOp::Transform {
                        dx: pdx,
                        dy: pdy,
                        dz: pdz,
                        rotate_angle_deg,
                        ..
                    }) = self.project.parts[target_idx].steps.last_mut()
                    {
                        if rotate_angle_deg.abs() < 1e-6 {
                            *pdx += dx;
                            *pdy += dy;
                            *pdz += dz;
                            merged = true;
                        }
                    }
                }
                if !merged {
                    self.project.parts[target_idx].steps.push(op);
                }
                if let Err(e) = self.rebuild_part(&target_id) {
                    self.undo().ok();
                    return Err(e);
                }
            } else {
                let src_id = if copy { part_id } else { target_id.as_str() };
                let current_body = self
                    .cache
                    .get(src_id)
                    .and_then(|r| r.as_ref().ok())
                    .and_then(|ev| ev.body.clone())
                    .ok_or("Part has no valid body")?;
                let next_body = match apply_single_op(&current_body, &op) {
                    Ok(b) => b,
                    Err(e) => {
                        self.undo().ok();
                        return Err(e);
                    }
                };
                let name = self.project.parts[target_idx].name.clone();
                let step_data = io::export_step(&[&next_body], &name)?;
                let ev = tessellate_body(next_body)?;
                self.project.parts[target_idx].base = PartBase::ImportedStep {
                    step_data: step_data.into(),
                    body_index: 0,
                    source_name: "Direct Solid".into(),
                };
                self.project.parts[target_idx].steps.clear();
                self.cache.insert(target_id.clone(), Ok(ev));
            }
        } else if copy {
            if let Err(e) = self.rebuild_part(&target_id) {
                self.undo().ok();
                return Err(e);
            }
        }

        let tool = if copy { "copy" } else if has_rot { "rotate" } else { "move" };
        self.record_history(
            tool,
            "transform",
            if copy { "Copy" } else if has_rot { "Rotate" } else { "Move" },
            serde_json::json!({
                "dx": dx, "dy": dy, "dz": dz, "copy": copy,
                "rotate": rotate.as_ref().map(|r| serde_json::json!({ "pivot": r.pivot, "axis": r.axis, "angle_deg": r.angle_deg })),
            }),
            Some(target_id.clone()),
            None,
            None,
        );
        Ok(target_id)
    }

    pub fn delete_step(&mut self, part_id: &str, step_id: &str) -> Result<(), String> {
        self.delete_step_smart(part_id, step_id, false).map(|_| ())
    }

    /// CC-134: non-destructive preview of deleting a feature step. Evaluates the part
    /// without `step_id` and reports which downstream steps replay cleanly vs. fail.
    pub fn preview_delete_step(
        &self,
        part_id: &str,
        step_id: &str,
    ) -> Result<DeleteStepPreview, String> {
        let part = self
            .project
            .parts
            .iter()
            .find(|x| x.id == part_id)
            .ok_or_else(|| format!("Part not found: {part_id}"))?;
        let sidx = part
            .steps
            .iter()
            .position(|s| s.id() == step_id)
            .ok_or_else(|| format!("Step not found: {step_id}"))?;
        let (_ev, kept_indices, failing_downstream) = evaluate_without_step(part, sidx)?;
        let replayed_ids = kept_indices
            .into_iter()
            .filter(|&i| i > sidx)
            .map(|i| part.steps[i].id().to_string())
            .collect();
        Ok(DeleteStepPreview {
            replayed_ids,
            failing_downstream,
        })
    }

    /// CC-134: delete a feature step and replay remaining downstream steps in one undoable
    /// transaction. When `drop_failing_downstream` is true, any downstream step that can no
    /// longer replay cleanly is removed and reported in the returned list (all restored by
    /// a single `undo()`).
    pub fn delete_step_smart(
        &mut self,
        part_id: &str,
        step_id: &str,
        drop_failing_downstream: bool,
    ) -> Result<Vec<DroppedStepInfo>, String> {
        let pidx = self
            .project
            .parts
            .iter()
            .position(|x| x.id == part_id)
            .ok_or_else(|| format!("Part not found: {part_id}"))?;
        let sidx = self.project.parts[pidx]
            .steps
            .iter()
            .position(|s| s.id() == step_id)
            .ok_or_else(|| format!("Step not found: {step_id}"))?;
        self.push_undo();
        let part_clone = self.project.parts[pidx].clone();
        let (ev, kept_indices, failing) = match evaluate_without_step(&part_clone, sidx) {
            Ok(v) => v,
            Err(e) => {
                self.undo().ok();
                return Err(e);
            }
        };
        if !drop_failing_downstream && !failing.is_empty() {
            self.undo().ok();
            return Err(failing[0].error.clone());
        }
        let new_steps: Vec<PartOp> = kept_indices
            .into_iter()
            .map(|i| part_clone.steps[i].clone())
            .collect();
        self.project.parts[pidx].steps = new_steps;
        self.cache.insert(part_id.to_string(), Ok(ev));
        self.sync_replicas_or_undo(part_id)?;
        Ok(failing)
    }

    /// CC-72: non-destructive Fillet/Chamfer preview. Applies the Fillet (mode
    /// "fillet") or Chamfer on a private clone of the project and returns the
    /// resulting state without touching the real project, cache, or undo stacks.
    pub fn preview_fillet_chamfer(
        &self,
        part_id: &str,
        mode: &str,
        edge_points: Vec<[f64; 3]>,
        all_edges: bool,
        value: f64,
    ) -> Result<StateDto, String> {
        let mut tmp = AppState {
            project: self.project.clone(),
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            cache: self.cache.clone(),
        };
        if !tmp.project.parts.iter().any(|p| p.id == part_id) {
            return Err(format!("Part not found: {part_id}"));
        }
        if mode == "chamfer" {
            tmp.chamfer_part(part_id, edge_points, all_edges, value)?;
        } else {
            tmp.fillet_part(part_id, edge_points, all_edges, value)?;
        }
        Ok(tmp.state_dto())
    }

    /// Evaluate a part as it was after its first `upto` feature steps (0 = base only).
    /// Pure read: the project, evaluation cache, and undo stacks are not modified.
    pub fn history_preview(&self, part_id: &str, upto: Option<usize>) -> Result<serde_json::Value, String> {
        let part = self
            .project
            .parts
            .iter()
            .find(|p| p.id == part_id)
            .ok_or_else(|| format!("Part not found: {part_id}"))?;
        let total = part.steps.len();
        let n = upto.unwrap_or(total).min(total);
        let mut prefix = part.clone();
        prefix.steps.truncate(n);
        match evaluate_part(&prefix) {
            Ok(ev) => Ok(serde_json::json!({
                "part_id": part_id,
                "upto": n,
                "step_count": total,
                "volume": ev.volume,
                "bbox_min": ev.bbox_min,
                "bbox_max": ev.bbox_max,
                "face_count": ev.faces.len(),
                "faces": ev.faces,
                "mesh": ev.mesh,
                "error": serde_json::Value::Null,
            })),
            Err(e) => Ok(serde_json::json!({
                "part_id": part_id,
                "upto": n,
                "step_count": total,
                "mesh": serde_json::Value::Null,
                "error": e,
            })),
        }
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
            let current_body = self
                .cache
                .get(part_id)
                .and_then(|r| r.as_ref().ok())
                .and_then(|ev| ev.body.clone())
                .ok_or("Part has no valid body to freeze")?;
            let name = self.project.parts[idx].name.clone();
            let step_data = io::export_step(&[&current_body], &name)?;
            self.project.parts[idx].history_enabled = false;
            self.project.parts[idx].base = PartBase::ImportedStep {
                step_data: step_data.into(),
                body_index: 0,
                source_name: "Frozen Solid".into(),
            };
            self.project.parts[idx].steps.clear();
        } else {
            self.project.parts[idx].history_enabled = true;
        }
        Ok(())
    }

    pub fn set_scene_meta(&mut self, mut meta: serde_json::Value) {
        crate::ref_images::sanitize_meta(&mut meta);
        self.project.scene_meta = Some(meta);
    }

    pub fn sanitize_reference_images(&mut self) {
        if let Some(meta) = self.project.scene_meta.as_mut() {
            crate::ref_images::sanitize_meta(meta);
        }
    }

    /// Replace embedded reference images. Optionally records an undo step.
    pub fn commit_reference_images(
        &mut self,
        images: Vec<serde_json::Value>,
        undo: bool,
    ) -> Result<Vec<serde_json::Value>, String> {
        if images.len() > crate::ref_images::MAX_IMAGES {
            return Err(format!(
                "A project can hold at most {} reference images.",
                crate::ref_images::MAX_IMAGES
            ));
        }
        let mut clean = Vec::with_capacity(images.len());
        for img in &images {
            clean.push(crate::ref_images::validate_image(img)?);
        }
        if undo {
            self.push_undo();
        }
        crate::ref_images::write_images(&mut self.project.scene_meta, clean.clone());
        Ok(clean)
    }

    pub fn sketch_sweep(
        &mut self,
        shape: SketchShape,
        plane_origin: [f64; 3],
        u_axis: [f64; 3],
        v_axis: [f64; 3],
        normal: [f64; 3],
        path: Vec<PathSegDto>,
        name: Option<String>,
    ) -> Result<String, String> {
        if path.is_empty() {
            return Err("Sweep path must have at least one segment".into());
        }
        // Validate by building once before committing
        let _ = build_sweep_body(&shape, plane_origin, u_axis, v_axis, normal, &path)?;
        self.push_undo();
        let id = self.project.alloc_id("part");
        let color = self.project.next_color();
        let part_name = name.unwrap_or_else(|| format!("Sweep {}", self.project.parts.len() + 1));
        self.project.parts.push(Part {
            id: id.clone(),
            name: part_name,
            visible: true,
            color,
            material: None,
            history_enabled: true,
            is_reference: false,
            reference_source: None,
            reference_group: None,
            base: PartBase::Sweep {
                shape,
                plane_origin,
                u_axis,
                v_axis,
                normal,
                path,
            },
            steps: Vec::new(),
            replica_group: None,
            replica_pose: None,
        });
        if let Err(e) = self.rebuild_part(&id) {
            self.undo().ok();
            return Err(e);
        }
        self.record_history("follow_me", "sweep", "Follow Me / Sweep", serde_json::json!({ "path_segments": self.project.parts.iter().find(|p| p.id == id).map(|p| match &p.base { PartBase::Sweep { path, .. } => path.len(), _ => 0 }).unwrap_or(0) }), Some(id.clone()), None, None);
        Ok(id)
    }

    pub fn fillet_part(
        &mut self,
        part_id: &str,
        edge_points: Vec<[f64; 3]>,
        all_edges: bool,
        radius: f64,
    ) -> Result<(), String> {
        if !radius.is_finite() || radius <= 1e-4 {
            return Err("Fillet radius must be positive".into());
        }
        if !all_edges && edge_points.is_empty() {
            return Err("Select at least one edge (or choose All Edges)".into());
        }
        let op_id = self.project.alloc_id("op");
        self.apply_op(
            part_id,
            PartOp::Fillet {
                id: op_id,
                edge_points,
                all_edges,
                radius,
            },
        )
    }

    pub fn chamfer_part(
        &mut self,
        part_id: &str,
        edge_points: Vec<[f64; 3]>,
        all_edges: bool,
        distance: f64,
    ) -> Result<(), String> {
        if !distance.is_finite() || distance <= 1e-4 {
            return Err("Chamfer distance must be positive".into());
        }
        if !all_edges && edge_points.is_empty() {
            return Err("Select at least one edge (or choose All Edges)".into());
        }
        let op_id = self.project.alloc_id("op");
        self.apply_op(
            part_id,
            PartOp::Chamfer {
                id: op_id,
                edge_points,
                all_edges,
                distance,
            },
        )
    }

    pub fn scale_part(
        &mut self,
        part_id: &str,
        origin: [f64; 3],
        factors: [f64; 3],
    ) -> Result<(), String> {
        for f in factors {
            if !f.is_finite() || f.abs() < 1e-4 {
                return Err("Scale factor must be non-zero and finite".into());
            }
        }
        let op_id = self.project.alloc_id("op");
        self.apply_op(
            part_id,
            PartOp::Scale {
                id: op_id,
                origin,
                factors,
            },
        )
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
                if let Some(b) = &ev.body {
                    out.push((p.name.clone(), b));
                }
            }
        }
        if out.is_empty() {
            return Err("No valid parts selected or visible for export".into());
        }
        Ok(out)
    }
}

pub(crate) fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub(crate) fn cross3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

pub(crate) fn normalize3(v: [f64; 3]) -> Result<[f64; 3], String> {
    let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if len < 1e-9 {
        return Err("Zero-length vector".into());
    }
    Ok([v[0] / len, v[1] / len, v[2] / len])
}

fn is_axis_aligned(v: [f64; 3]) -> bool {
    let ax = v[0].abs();
    let ay = v[1].abs();
    let az = v[2].abs();
    (ax > 0.999 && ay < 1e-3 && az < 1e-3)
        || (ay > 0.999 && ax < 1e-3 && az < 1e-3)
        || (az > 0.999 && ax < 1e-3 && ay < 1e-3)
}

fn try_native_base_from_sketch(
    shape: &SketchShape,
    plane_origin: [f64; 3],
    u_axis: [f64; 3],
    v_axis: [f64; 3],
    normal: [f64; 3],
    distance: f64,
    n_parts: usize,
) -> Option<(PartBase, String)> {
    let u = normalize3(u_axis).ok()?;
    let v = normalize3(v_axis).ok()?;
    let n = normalize3(normal).ok()?;

    match shape {
        SketchShape::Rect { u_min, u_max, v_min, v_max } => {
            if !(is_axis_aligned(u) && is_axis_aligned(v) && is_axis_aligned(n)) {
                return None;
            }
            let corners = [
                (*u_min, *v_min, 0.0),
                (*u_max, *v_min, 0.0),
                (*u_min, *v_max, 0.0),
                (*u_max, *v_max, 0.0),
                (*u_min, *v_min, distance),
                (*u_max, *v_max, distance),
            ];
            let mut min_p = [f64::INFINITY; 3];
            let mut max_p = [f64::NEG_INFINITY; 3];
            for (cu, cv, cn) in corners {
                let p = [
                    plane_origin[0] + u[0] * cu + v[0] * cv + n[0] * cn,
                    plane_origin[1] + u[1] * cu + v[1] * cv + n[1] * cn,
                    plane_origin[2] + u[2] * cu + v[2] * cv + n[2] * cn,
                ];
                for i in 0..3 {
                    if p[i] < min_p[i] { min_p[i] = p[i]; }
                    if p[i] > max_p[i] { max_p[i] = p[i]; }
                }
            }
            let w = max_p[0] - min_p[0];
            let d = max_p[1] - min_p[1];
            let h = max_p[2] - min_p[2];
            if w > 1e-3 && d > 1e-3 && h > 1e-3 {
                Some((
                    PartBase::Box { width: w, depth: d, height: h, origin: min_p },
                    format!("Panel {n_parts}"),
                ))
            } else {
                None
            }
        }
        SketchShape::Circle { u: cu, v: cv, radius } => {
            if n[2].abs() > 0.999 && *radius > 1e-3 && distance.abs() > 1e-3 {
                let cx = plane_origin[0] + u[0] * cu + v[0] * cv;
                let cy = plane_origin[1] + u[1] * cu + v[1] * cv;
                let z0 = plane_origin[2];
                let z1 = plane_origin[2] + n[2] * distance;
                let min_z = z0.min(z1);
                let h = (z1 - z0).abs();
                Some((
                    PartBase::Cylinder {
                        diameter: *radius * 2.0,
                        height: h,
                        origin: [cx, cy, min_z],
                    },
                    format!("Cylinder {n_parts}"),
                ))
            } else {
                None
            }
        }
        SketchShape::Polygon { .. }
        | SketchShape::Profile { .. }
        | SketchShape::Slot { .. }
        | SketchShape::RoundedRect { .. } => None,
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct DroppedStepInfo {
    pub id: String,
    pub index: usize,
    pub error: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct DeleteStepPreview {
    pub replayed_ids: Vec<String>,
    pub failing_downstream: Vec<DroppedStepInfo>,
}


impl AppState {
    pub fn add_artwork(
        &mut self,
        part_id: &str,
        label: Option<String>,
        plane_origin: [f64; 3],
        u_axis: [f64; 3],
        v_axis: [f64; 3],
        normal: [f64; 3],
        v_angle_deg: f64,
        max_depth_mm: f64,
        line_depth_mm: f64,
        inlay_color: String,
        items: Vec<crate::artwork::ArtworkItem>,
    ) -> Result<String, String> {
        if items.is_empty() {
            return Err("Artwork must include at least one text or vector item".into());
        }
        let Some(idx) = self.project.parts.iter().position(|p| p.id == part_id) else {
            return Err("Part not found".into());
        };
        let op_id = self.project.alloc_id("art");
        let op = PartOp::Artwork {
            id: op_id.clone(),
            label,
            plane_origin,
            u_axis,
            v_axis,
            normal,
            v_angle_deg: v_angle_deg.clamp(15.0, 150.0),
            max_depth_mm: max_depth_mm.clamp(0.2, 50.0),
            line_depth_mm: line_depth_mm.clamp(0.2, 50.0),
            inlay_color: if inlay_color.trim().is_empty() {
                crate::artwork::default_inlay_color()
            } else {
                inlay_color
            },
            items,
        };
        self.push_undo();
        self.project.parts[idx].steps.push(op.clone());
        let pid = self.project.parts[idx].id.clone();
        self.rebuild_part(&pid)?;
        self.record_part_op(&pid, &op);
        Ok(op_id)
    }
}

pub fn evaluate_part(part: &Part) -> Result<EvaluatedPart, String> {
    if let PartBase::Mesh { positions, normals, indices, .. } = &part.base {
        return ops_v014::evaluate_mesh_part(positions, normals, indices, &part.steps);
    }
    let mut body = build_base(&part.base)?;
    for step in &part.steps {
        body = apply_single_op(&body, step)?;
    }
    let mut ev = tessellate_body(body)?;
    crate::artwork::apply_artwork_ops(&mut ev, &part.steps);
    Ok(ev)
}

/// Evaluate `part` with step `sidx` omitted. Upstream steps (< sidx) must succeed;
/// downstream steps (> sidx) that fail to replay are collected in `failing` instead
/// of aborting so callers can preview or drop broken downstream features cleanly.
fn evaluate_without_step(
    part: &Part,
    sidx: usize,
) -> Result<(EvaluatedPart, Vec<usize>, Vec<DroppedStepInfo>), String> {
    if let PartBase::Mesh { positions, normals, indices, .. } = &part.base {
        let mut kept: Vec<usize> = Vec::with_capacity(part.steps.len().saturating_sub(1));
        let mut failing: Vec<DroppedStepInfo> = Vec::new();
        let mut running: Vec<PartOp> = Vec::new();
        for (i, step) in part.steps.iter().enumerate() {
            if i == sidx {
                continue;
            }
            if i < sidx {
                running.push(step.clone());
                kept.push(i);
            } else {
                let mut trial = running.clone();
                trial.push(step.clone());
                match ops_v014::evaluate_mesh_part(positions, normals, indices, &trial) {
                    Ok(_) => {
                        running.push(step.clone());
                        kept.push(i);
                    }
                    Err(e) => {
                        failing.push(DroppedStepInfo {
                            id: step.id().to_string(),
                            index: i + 2,
                            error: e,
                        });
                    }
                }
            }
        }
        let ev = ops_v014::evaluate_mesh_part(positions, normals, indices, &running)?;
        return Ok((ev, kept, failing));
    }

    let mut body = build_base(&part.base)?;
    let mut kept: Vec<usize> = Vec::with_capacity(part.steps.len().saturating_sub(1));
    let mut failing: Vec<DroppedStepInfo> = Vec::new();
    for (i, step) in part.steps.iter().enumerate() {
        if i == sidx {
            continue;
        }
        if i < sidx {
            body = apply_single_op(&body, step)?;
            kept.push(i);
        } else {
            match apply_single_op(&body, step) {
                Ok(next) => {
                    body = next;
                    kept.push(i);
                }
                Err(e) => {
                    failing.push(DroppedStepInfo {
                        id: step.id().to_string(),
                        index: i + 2,
                        error: e,
                    });
                }
            }
        }
    }
    let mut ev = tessellate_body(body)?;
    let kept_ops: Vec<PartOp> = kept.iter().map(|&idx| part.steps[idx].clone()).collect();
    crate::artwork::apply_artwork_ops(&mut ev, &kept_ops);
    Ok((ev, kept, failing))
}

fn polygon_signed_area(pts: &[[f64; 2]]) -> f64 {
    let n = pts.len();
    if n < 3 {
        return 0.0;
    }
    let mut area2 = 0.0;
    for i in 0..n {
        let a = pts[i];
        let b = pts[(i + 1) % n];
        area2 += a[0] * b[1] - b[0] * a[1];
    }
    area2 * 0.5
}

fn clean_polygon_points(points: &[[f64; 2]]) -> Result<Vec<[f64; 2]>, String> {
    let mut pts: Vec<[f64; 2]> = Vec::with_capacity(points.len());
    for &p in points {
        if let Some(&last) = pts.last() {
            if (p[0] - last[0]).hypot(p[1] - last[1]) < 1e-5 {
                continue;
            }
        }
        pts.push(p);
    }
    if pts.len() >= 2 {
        let first = pts[0];
        let last = *pts.last().unwrap();
        if (first[0] - last[0]).hypot(first[1] - last[1]) < 1e-5 {
            pts.pop();
        }
    }
    if pts.len() < 3 {
        return Err("Polygon must have at least 3 distinct points".into());
    }
    let area = polygon_signed_area(&pts);
    if area.abs() < 1e-5 {
        return Err("Polygon has zero area".into());
    }
    if area < 0.0 {
        pts.reverse();
    }
    Ok(pts)
}

/// Offset a closed 2D polygon outward (positive distance) or inward (negative distance).
pub fn offset_polygon_2d(points: &[[f64; 2]], distance: f64) -> Result<Vec<[f64; 2]>, String> {
    let pts = clean_polygon_points(points)?;
    if distance.abs() < 1e-6 {
        return Ok(pts);
    }
    let n = pts.len();
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let prev = pts[(i + n - 1) % n];
        let curr = pts[i];
        let next = pts[(i + 1) % n];
        let e1 = [curr[0] - prev[0], curr[1] - prev[1]];
        let e2 = [next[0] - curr[0], next[1] - curr[1]];
        let l1 = e1[0].hypot(e1[1]);
        let l2 = e2[0].hypot(e2[1]);
        if l1 < 1e-9 || l2 < 1e-9 {
            return Err("Degenerate edge in polygon".into());
        }
        // For CCW polygon, outward normal of edge (dx, dy) is (dy, -dx) / len
        let n1 = [e1[1] / l1, -e1[0] / l1];
        let n2 = [e2[1] / l2, -e2[0] / l2];
        let bx = n1[0] + n2[0];
        let by = n1[1] + n2[1];
        let denom = n1[0] * n2[0] + n1[1] * n2[1] + 1.0;
        if denom.abs() < 1e-6 {
            out.push([curr[0] + n1[0] * distance, curr[1] + n1[1] * distance]);
        } else {
            let mut scale = distance / denom;
            let max_miter = distance.abs() * 4.0;
            let blen = bx.hypot(by);
            if blen * scale.abs() > max_miter && blen > 1e-9 {
                scale = scale.signum() * max_miter / blen;
            }
            out.push([curr[0] + bx * scale, curr[1] + by * scale]);
        }
    }
    if polygon_signed_area(&out) <= 1e-5 {
        return Err("Offset collapsed the profile (distance too large inward)".into());
    }
    // Reject inverted edges (when inward offset crosses past the center)
    for i in 0..n {
        let j = (i + 1) % n;
        let orig_dx = pts[j][0] - pts[i][0];
        let orig_dy = pts[j][1] - pts[i][1];
        let new_dx = out[j][0] - out[i][0];
        let new_dy = out[j][1] - out[i][1];
        if orig_dx * new_dx + orig_dy * new_dy <= 1e-6 {
            return Err("Offset collapsed the profile (distance too large inward)".into());
        }
    }
    Ok(out)
}

pub fn offset_shape_2d(shape: &SketchShape, distance: f64) -> Result<SketchShape, String> {
    match shape {
        SketchShape::Rect { u_min, u_max, v_min, v_max } => {
            let x0 = u_min.min(*u_max) - distance;
            let x1 = u_min.max(*u_max) + distance;
            let y0 = v_min.min(*v_max) - distance;
            let y1 = v_min.max(*v_max) + distance;
            if x1 - x0 < 1e-3 || y1 - y0 < 1e-3 {
                return Err("Offset collapsed the rectangle".into());
            }
            Ok(SketchShape::Rect { u_min: x0, u_max: x1, v_min: y0, v_max: y1 })
        }
        SketchShape::Circle { u, v, radius } => {
            let r = *radius + distance;
            if r < 1e-3 {
                return Err("Offset collapsed the circle".into());
            }
            Ok(SketchShape::Circle { u: *u, v: *v, radius: r })
        }
        SketchShape::Polygon { points } => {
            let pts = offset_polygon_2d(points, distance)?;
            Ok(SketchShape::Polygon { points: pts })
        }
        SketchShape::Profile { segments } => {
            // Sample profile segments into a dense polygon and offset cleanly
            let mut pts = Vec::new();
            for seg in segments {
                match seg {
                    ProfileSeg::Line { a, .. } => pts.push(*a),
                    ProfileSeg::Arc { center, radius, start, sweep } => {
                        let steps = ((sweep.abs() / (std::f64::consts::PI / 12.0)).ceil() as usize).max(4);
                        for i in 0..steps {
                            let ang = start + sweep * (i as f64 / steps as f64);
                            pts.push([center[0] + radius * ang.cos(), center[1] + radius * ang.sin()]);
                        }
                    }
                    ProfileSeg::Cubic { p0, p1, p2, p3 } => {
                        let steps = 12usize;
                        for i in 0..steps {
                            let t = i as f64 / steps as f64;
                            let u = 1.0 - t;
                            let x = u*u*u*p0[0] + 3.0*u*u*t*p1[0] + 3.0*u*t*t*p2[0] + t*t*t*p3[0];
                            let y = u*u*u*p0[1] + 3.0*u*u*t*p1[1] + 3.0*u*t*t*p2[1] + t*t*t*p3[1];
                            pts.push([x, y]);
                        }
                    }
                }
            }
            let offset_pts = offset_polygon_2d(&pts, distance)?;
            Ok(SketchShape::Polygon { points: offset_pts })
        }
        SketchShape::Slot { u, v, length, width, angle_deg } => {
            let nw = *width + 2.0 * distance;
            let nl = *length + 2.0 * distance;
            if nw < 1e-3 || nl < 1e-3 {
                return Err("Offset collapsed the slot".into());
            }
            Ok(SketchShape::Slot { u: *u, v: *v, length: nl, width: nw, angle_deg: *angle_deg })
        }
        SketchShape::RoundedRect { u, v, width, height, radius } => {
            let nw = *width + 2.0 * distance;
            let nh = *height + 2.0 * distance;
            if nw < 1e-3 || nh < 1e-3 {
                return Err("Offset collapsed the rounded rectangle".into());
            }
            let nr = (*radius + distance).max(0.0).min(nw.min(nh) * 0.5 - 1e-4).max(0.0);
            Ok(SketchShape::RoundedRect { u: *u, v: *v, width: nw, height: nh, radius: nr })
        }
    }
}

pub(crate) fn build_sketch_plane_and_region(
    shape: &SketchShape,
    plane_origin: [f64; 3],
    u_axis: [f64; 3],
    v_axis: [f64; 3],
    normal: [f64; 3],
) -> Result<(Plane, Region2, f64), String> {
    let u = normalize3(u_axis)?;
    let v_raw = normalize3(v_axis)?;
    let n = normalize3(normal)?;
    let uv = dot3(u, v_raw);
    let v = normalize3([v_raw[0] - u[0] * uv, v_raw[1] - u[1] * uv, v_raw[2] - u[2] * uv])?;

    let sign = if dot3(cross3(u, v), n) >= 0.0 { 1.0 } else { -1.0 };
    let plane = Plane {
        origin: Vec3::new(plane_origin[0], plane_origin[1], plane_origin[2]),
        x: Vec3::new(u[0], u[1], u[2]),
        y: Vec3::new(v[0], v[1], v[2]),
    };

    let region = match shape {
        SketchShape::Rect { u_min, u_max, v_min, v_max } => {
            let x0 = u_min.min(*u_max);
            let x1 = u_min.max(*u_max);
            let y0 = v_min.min(*v_max);
            let y1 = v_min.max(*v_max);
            if x1 - x0 < 1e-3 || y1 - y0 < 1e-3 {
                return Err("Rectangle width and height must be positive".into());
            }
            let p = [
                Vec2::new(x0, y0),
                Vec2::new(x1, y0),
                Vec2::new(x1, y1),
                Vec2::new(x0, y1),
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
        SketchShape::Circle { u: cu, v: cv, radius } => {
            if *radius < 1e-3 {
                return Err("Circle radius must be positive".into());
            }
            Region2 {
                outer: Loop2::circle(Vec2::new(*cu, *cv), *radius),
                holes: vec![],
            }
        }
        SketchShape::Polygon { points } => {
            let pts = clean_polygon_points(points)?;
            let m = pts.len();
            let segs = (0..m)
                .map(|i| {
                    let a = pts[i];
                    let b = pts[(i + 1) % m];
                    Seg2::Line { a: Vec2::new(a[0], a[1]), b: Vec2::new(b[0], b[1]) }
                })
                .collect();
            Region2 { outer: Loop2 { segs }, holes: vec![] }
        }
        SketchShape::Profile { segments } => {
            if segments.is_empty() {
                return Err("Profile must have at least one segment".into());
            }
            let segs: Vec<Seg2> = segments
                .iter()
                .map(|s| match s {
                    ProfileSeg::Line { a, b } => Seg2::Line {
                        a: Vec2::new(a[0], a[1]),
                        b: Vec2::new(b[0], b[1]),
                    },
                    ProfileSeg::Arc { center, radius, start, sweep } => Seg2::Arc {
                        center: Vec2::new(center[0], center[1]),
                        radius: *radius,
                        start: *start,
                        sweep: *sweep,
                    },
                    ProfileSeg::Cubic { p0, p1, p2, p3 } => Seg2::Cubic {
                        p0: Vec2::new(p0[0], p0[1]),
                        p1: Vec2::new(p1[0], p1[1]),
                        p2: Vec2::new(p2[0], p2[1]),
                        p3: Vec2::new(p3[0], p3[1]),
                    },
                })
                .collect();
            Region2 { outer: Loop2 { segs }, holes: vec![] }
        }
        SketchShape::Slot { u: cu, v: cv, length, width, angle_deg } => {
            if *width < 1e-3 || *length < 1e-3 {
                return Err("Slot length and width must be positive".into());
            }
            let r = *width * 0.5;
            if *length <= *width + 1e-4 {
                Region2 {
                    outer: Loop2::circle(Vec2::new(*cu, *cv), r),
                    holes: vec![],
                }
            } else {
                let half = (*length - *width) * 0.5;
                let theta = angle_deg.to_radians();
                let (sin_t, cos_t) = theta.sin_cos();
                let c1 = Vec2::new(*cu + half * cos_t, *cv + half * sin_t);
                let c2 = Vec2::new(*cu - half * cos_t, *cv - half * sin_t);
                let off_n = Vec2::new(-r * sin_t, r * cos_t);
                let p_br = Vec2::new(c1.x - off_n.x, c1.y - off_n.y);
                let p_tr = Vec2::new(c1.x + off_n.x, c1.y + off_n.y);
                let p_tl = Vec2::new(c2.x + off_n.x, c2.y + off_n.y);
                let p_bl = Vec2::new(c2.x - off_n.x, c2.y - off_n.y);
                let segs = vec![
                    Seg2::Arc {
                        center: c1,
                        radius: r,
                        start: theta - std::f64::consts::FRAC_PI_2,
                        sweep: std::f64::consts::PI,
                    },
                    Seg2::Line { a: p_tr, b: p_tl },
                    Seg2::Arc {
                        center: c2,
                        radius: r,
                        start: theta + std::f64::consts::FRAC_PI_2,
                        sweep: std::f64::consts::PI,
                    },
                    Seg2::Line { a: p_bl, b: p_br },
                ];
                Region2 { outer: Loop2 { segs }, holes: vec![] }
            }
        }
        SketchShape::RoundedRect { u: cu, v: cv, width, height, radius } => {
            if *width < 1e-3 || *height < 1e-3 {
                return Err("Rounded rectangle width and height must be positive".into());
            }
            let hw = *width * 0.5;
            let hh = *height * 0.5;
            let x0 = *cu - hw;
            let x1 = *cu + hw;
            let y0 = *cv - hh;
            let y1 = *cv + hh;
            let max_r = (hw.min(hh) - 1e-4).max(0.0);
            let r = radius.clamp(0.0, max_r);
            if r < 1e-4 {
                let p = [
                    Vec2::new(x0, y0),
                    Vec2::new(x1, y0),
                    Vec2::new(x1, y1),
                    Vec2::new(x0, y1),
                ];
                Region2 {
                    outer: Loop2 {
                        segs: (0..4).map(|i| Seg2::Line { a: p[i], b: p[(i + 1) % 4] }).collect(),
                    },
                    holes: vec![],
                }
            } else {
                let fpi2 = std::f64::consts::FRAC_PI_2;
                let segs = vec![
                    Seg2::Line { a: Vec2::new(x0 + r, y0), b: Vec2::new(x1 - r, y0) },
                    Seg2::Arc { center: Vec2::new(x1 - r, y0 + r), radius: r, start: -fpi2, sweep: fpi2 },
                    Seg2::Line { a: Vec2::new(x1, y0 + r), b: Vec2::new(x1, y1 - r) },
                    Seg2::Arc { center: Vec2::new(x1 - r, y1 - r), radius: r, start: 0.0, sweep: fpi2 },
                    Seg2::Line { a: Vec2::new(x1 - r, y1), b: Vec2::new(x0 + r, y1) },
                    Seg2::Arc { center: Vec2::new(x0 + r, y1 - r), radius: r, start: fpi2, sweep: fpi2 },
                    Seg2::Line { a: Vec2::new(x0, y1 - r), b: Vec2::new(x0, y0 + r) },
                    Seg2::Arc { center: Vec2::new(x0 + r, y0 + r), radius: r, start: std::f64::consts::PI, sweep: fpi2 },
                ];
                Region2 { outer: Loop2 { segs }, holes: vec![] }
            }
        }
    };

    Ok((plane, region, sign))
}

pub(crate) fn build_sketch_body(
    shape: &SketchShape,
    plane_origin: [f64; 3],
    u_axis: [f64; 3],
    v_axis: [f64; 3],
    normal: [f64; 3],
    start_along_n: f64,
    end_along_n: f64,
) -> Result<Body, String> {
    let (plane, region, sign) = build_sketch_plane_and_region(shape, plane_origin, u_axis, v_axis, normal)?;
    let a = start_along_n * sign;
    let b = end_along_n * sign;
    let (start, end) = if a <= b { (a, b) } else { (b, a) };
    if (end - start).abs() < 1e-4 {
        return Err("Extrude distance must be non-zero".into());
    }

    extrude(&plane, &[region], start, end)
        .map_err(|e| format!("Sketch extrude failed: {e:?}"))?
        .into_iter()
        .next()
        .ok_or_else(|| "Sketch extrude produced no body".into())
}

fn build_sweep_body(
    shape: &SketchShape,
    plane_origin: [f64; 3],
    u_axis: [f64; 3],
    v_axis: [f64; 3],
    normal: [f64; 3],
    path: &[PathSegDto],
) -> Result<Body, String> {
    let (plane, region, _) = build_sketch_plane_and_region(shape, plane_origin, u_axis, v_axis, normal)?;
    let spans: Vec<PathSeg> = path
        .iter()
        .map(|seg| match seg {
            PathSegDto::Line { a, b } => Ok(PathSeg::Line {
                a: Vec3::new(a[0], a[1], a[2]),
                b: Vec3::new(b[0], b[1], b[2]),
            }),
            PathSegDto::Arc { a, center, axis, angle } => {
                let ax = normalize3(*axis)?;
                Ok(PathSeg::Arc {
                    a: Vec3::new(a[0], a[1], a[2]),
                    center: Vec3::new(center[0], center[1], center[2]),
                    axis: Vec3::new(ax[0], ax[1], ax[2]),
                    angle: *angle,
                })
            }
        })
        .collect::<Result<Vec<_>, String>>()?;
    if spans.is_empty() {
        return Err("Sweep path is empty".into());
    }
    sweep(&plane, &region, &spans).map_err(|e| format!("Follow Me / Sweep failed: {e:?}"))
}


/// Imported STEP files are stored in full on every body of a multi-body import.
/// Re-parsing that file on every rebuild made Push/Pull re-read all bodies.
/// Cache each imported base body after the first parse (or after import).
fn imported_base_cache() -> &'static std::sync::Mutex<HashMap<(u64, usize, usize), Body>> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<HashMap<(u64, usize, usize), Body>>> = std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

fn imported_step_key(step_data: &str) -> (u64, usize) {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    step_data.hash(&mut hasher);
    (hasher.finish(), step_data.len())
}

pub(crate) fn remember_imported_step_body(step_data: &str, body_index: usize, body: &Body) {
    let (hash, len) = imported_step_key(step_data);
    let mut cache = imported_base_cache().lock().unwrap_or_else(|e| e.into_inner());
    cache.entry((hash, len, body_index)).or_insert_with(|| body.clone());
}

fn imported_step_body(step_data: &str, body_index: usize) -> Result<Body, String> {
    let (hash, len) = imported_step_key(step_data);
    {
        let cache = imported_base_cache().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(body) = cache.get(&(hash, len, body_index)) {
            return Ok(body.clone());
        }
    }
    let imported = solidcraft_kernel::step_import(step_data)
        .map_err(|e| format!("STEP reload failed: {e:?}"))?;
    let mut found = None;
    {
        let mut cache = imported_base_cache().lock().unwrap_or_else(|e| e.into_inner());
        for (i, ib) in imported.bodies.into_iter().enumerate() {
            if i == body_index {
                found = Some(ib.body.clone());
            }
            cache.entry((hash, len, i)).or_insert(ib.body);
        }
    }
    found.ok_or_else(|| format!("STEP body index {body_index} missing"))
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
        PartBase::SketchExtrude {
            shape,
            plane_origin,
            u_axis,
            v_axis,
            normal,
            distance,
        } => build_sketch_body(shape, *plane_origin, *u_axis, *v_axis, *normal, 0.0, *distance),
        PartBase::Sweep {
            shape,
            plane_origin,
            u_axis,
            v_axis,
            normal,
            path,
        } => build_sweep_body(shape, *plane_origin, *u_axis, *v_axis, *normal, path),
        PartBase::ImportedStep { step_data, body_index, .. } => imported_step_body(step_data, *body_index),
        PartBase::Revolve {
            shape,
            plane_origin,
            u_axis,
            v_axis,
            normal,
            axis_origin,
            axis_dir,
            angle_deg,
        } => ops_v014::build_revolve_body(
            shape,
            *plane_origin,
            *u_axis,
            *v_axis,
            *normal,
            *axis_origin,
            *axis_dir,
            *angle_deg,
        ),
        PartBase::Loft { sections } => ops_v014::build_loft_body(sections),
        PartBase::Mesh { .. } => Err("Mesh parts are evaluated directly".into()),
        PartBase::PolyPipe { req } => {
            let (body, _, _) = crate::polypipe::build_polypipe_body(req)?;
            Ok(body)
        }
        PartBase::Text3d { text, height, depth, origin, u_axis, v_axis, normal } => {
            ops_v014::build_text_3d_body(text, *height, *depth, *origin, *u_axis, *v_axis, *normal)
        }
    }
}

pub(crate) fn plane_from_point_normal(point: [f64; 3], normal: [f64; 3]) -> Result<Plane, String> {
    let n = Vec3::new(normal[0], normal[1], normal[2]);
    let len = (n.x * n.x + n.y * n.y + n.z * n.z).sqrt();
    if len < 1e-9 {
        return Err("Face normal is zero".into());
    }
    let n = Vec3::new(n.x / len, n.y / len, n.z / len);
    let ref_v = if n.z.abs() < 0.9 { Vec3::Z } else { Vec3::X };
    let x = Vec3::new(
        ref_v.y * n.z - ref_v.z * n.y,
        ref_v.z * n.x - ref_v.x * n.z,
        ref_v.x * n.y - ref_v.y * n.x,
    );
    let xlen = (x.x * x.x + x.y * x.y + x.z * x.z).sqrt();
    let x = Vec3::new(x.x / xlen, x.y / xlen, x.z / xlen);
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

pub(crate) fn body_diag(body: &Body) -> f64 {
    if let Ok(m) = measure(body) {
        let dx = m.bbox.max.x - m.bbox.min.x;
        let dy = m.bbox.max.y - m.bbox.min.y;
        let dz = m.bbox.max.z - m.bbox.min.z;
        (dx * dx + dy * dy + dz * dz).sqrt().max(10.0)
    } else {
        1000.0
    }
}

/// Boolean subtraction fallback for inward/cut Push/Pull when `offset_faces` cannot
/// move a face past an opposite wall or step. Extracts the planar face's exact B-Rep
/// profile in its local (u, v) plane, extrudes a cutter prism (with 0.05 mm start-side
/// clearance and through-wall overshoot when reaching the opposite wall), and cuts it.
fn push_pull_through_cut_fallback(
    body: &Body,
    face_point: [f64; 3],
    normal: [f64; 3],
    distance: f64,
) -> Result<Body, String> {
    let depth = -distance;
    if depth <= 1e-5 {
        return Err("Fallback only applies to inward/cut Push/Pull".into());
    }
    let n = match normalize3(normal) {
        Ok(v) => v,
        Err(_) => {
            let faces = body.faces(0.05).map_err(|e| format!("Face query failed: {e:?}"))?;
            faces
                .into_iter()
                .filter_map(|f| {
                    let fnm = f.plane_normal?;
                    let dx = f.centroid.x - face_point[0];
                    let dy = f.centroid.y - face_point[1];
                    let dz = f.centroid.z - face_point[2];
                    Some((dx * dx + dy * dy + dz * dz, [fnm.x, fnm.y, fnm.z]))
                })
                .min_by(|a, b| a.0.total_cmp(&b.0))
                .and_then(|(_, v)| normalize3(v).ok())
                .ok_or_else(|| "Could not determine planar face normal for Push/Pull cut".to_string())?
        }
    };

    let plane = plane_from_point_normal(face_point, n)?;
    let on_plane = planar_faces_on(body, &plane, 0.25)
        .map_err(|e| format!("Planar face extraction failed: {e:?}"))?;

    let matching: Vec<_> = on_plane
        .into_iter()
        .filter(|pf| pf.outward.x * n[0] + pf.outward.y * n[1] + pf.outward.z * n[2] > 0.5)
        .collect();
    if matching.is_empty() {
        return Err("No matching planar face found on Push/Pull plane".into());
    }

    let origin_2d = Vec2::new(0.0, 0.0);
    let chosen = matching
        .iter()
        .find(|pf| {
            pf.regions.iter().any(|r| {
                matches!(
                    region_place(r, origin_2d),
                    Ok(RegionPlace::Inside | RegionPlace::Boundary)
                )
            })
        })
        .unwrap_or(&matching[0]);

    if chosen.regions.is_empty() {
        return Err("Selected planar face has no boundary regions".into());
    }

    // Check how far the body extends behind this face along -n so through-cuts cleanly overshoot.
    let mut max_reach = 0.0_f64;
    if let Ok(m) = measure(body) {
        let xs = [m.bbox.min.x, m.bbox.max.x];
        let ys = [m.bbox.min.y, m.bbox.max.y];
        let zs = [m.bbox.min.z, m.bbox.max.z];
        for &x in &xs {
            for &y in &ys {
                for &z in &zs {
                    let reach = (face_point[0] - x) * n[0]
                        + (face_point[1] - y) * n[1]
                        + (face_point[2] - z) * n[2];
                    if reach > max_reach {
                        max_reach = reach;
                    }
                }
            }
        }
    }

    let cut_end = if max_reach > 0.0 && depth >= max_reach - 0.5 {
        -(depth.max(max_reach) + 1.0)
    } else {
        -depth
    };

    let cutters = extrude(&plane, &chosen.regions, cut_end, 0.05)
        .map_err(|e| format!("Through-cut tool extrude failed: {e:?}"))?;
    if cutters.is_empty() {
        return Err("Through-cut tool produced no body".into());
    }

    let mut current = body.clone();
    for tool in &cutters {
        current = boolean(&current, tool, BoolOp::Cut)
            .map_err(|e| format!("Through-cut boolean failed: {e:?}"))?
            .ok_or_else(|| "Push/Pull cut removed the entire part".to_string())?;
    }
    Ok(current)
}

/// Find a guaranteed interior surface point on a planar face matching `normal` near `face_point`.
/// Handles annular / holed faces (e.g., a round column with a center hole) whose geometric centroid
/// lies in empty air inside the hole rather than on the face itself.
fn find_planar_face_surface_point(
    body: &Body,
    face_point: [f64; 3],
    normal: [f64; 3],
) -> Option<Vec3> {
    let n = normalize3(normal).ok()?;
    let faces = body.faces(0.1).ok()?;
    let target_d = dot3(face_point, n);
    let best_face = faces
        .into_iter()
        .filter(|f| {
            let Some(fnm) = f.plane_normal else { return false };
            let dot = (fnm.x * n[0] + fnm.y * n[1] + fnm.z * n[2]).abs();
            if dot < 0.85 {
                return false;
            }
            let fd = f.centroid.x * n[0] + f.centroid.y * n[1] + f.centroid.z * n[2];
            (fd - target_d).abs() < 0.5
        })
        .min_by(|a, b| {
            let da = (a.centroid.x - face_point[0]).powi(2)
                + (a.centroid.y - face_point[1]).powi(2)
                + (a.centroid.z - face_point[2]).powi(2);
            let db = (b.centroid.x - face_point[0]).powi(2)
                + (b.centroid.y - face_point[1]).powi(2)
                + (b.centroid.z - face_point[2]).powi(2);
            da.total_cmp(&db)
        })?;
    let mesh = body
        .mesh(&MeshTolerance {
            chord: 0.25,
            angle: Some(std::f64::consts::PI / 18.0),
        })
        .ok()?;
    let mut best_tri: Option<(f64, Vec3)> = None;
    for (ti, &fi) in mesh.tri_face.iter().enumerate() {
        if fi as usize != best_face.index {
            continue;
        }
        let tri = mesh.triangles[ti];
        let p0 = mesh.positions[tri[0] as usize];
        let p1 = mesh.positions[tri[1] as usize];
        let p2 = mesh.positions[tri[2] as usize];
        let cx = (p0.x + p1.x + p2.x) / 3.0;
        let cy = (p0.y + p1.y + p2.y) / 3.0;
        let cz = (p0.z + p1.z + p2.z) / 3.0;
        let d2 = (cx - face_point[0]).powi(2)
            + (cy - face_point[1]).powi(2)
            + (cz - face_point[2]).powi(2);
        if best_tri.map_or(true, |(bd, _)| d2 < bd) {
            best_tri = Some((d2, Vec3::new(cx, cy, cz)));
        }
    }
    best_tri.map(|(_, p)| p)
}

fn apply_single_op(body: &Body, op: &PartOp) -> Result<Body, String> {
    match op {
        PartOp::PushPull { face_point, normal, distance, .. } => {
            if distance.abs() < 1e-6 {
                return Ok(body.clone());
            }
            let pt = Vec3::new(face_point[0], face_point[1], face_point[2]);
            match offset_faces(body, &[pt], *distance) {
                Ok(next) => Ok(next),
                Err(e) => {
                    if let Some(surf_pt) = find_planar_face_surface_point(body, *face_point, *normal) {
                        if let Ok(next) = offset_faces(body, &[surf_pt], *distance) {
                            return Ok(next);
                        }
                    }
                    if let Ok(faces) = body.faces(0.1) {
                        if let Some(face) = faces.into_iter().filter(|f| f.plane_normal.is_some()).min_by(|a, b| {
                            let da = (a.centroid.x - face_point[0]).powi(2) + (a.centroid.y - face_point[1]).powi(2) + (a.centroid.z - face_point[2]).powi(2);
                            let db = (b.centroid.x - face_point[0]).powi(2) + (b.centroid.y - face_point[1]).powi(2) + (b.centroid.z - face_point[2]).powi(2);
                            da.total_cmp(&db)
                        }) {
                            let c = face.centroid;
                            if let Ok(next) = offset_faces(body, &[c], *distance) {
                                return Ok(next);
                            }
                        }
                    }
                    if *distance < 0.0 {
                        if let Ok(cut_body) = push_pull_through_cut_fallback(body, *face_point, *normal, *distance) {
                            return Ok(cut_body);
                        }
                    }
                    Err(format!("Push/Pull failed: {e:?}"))
                }
            }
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
        PartOp::SketchExtrude {
            shape,
            plane_origin,
            u_axis,
            v_axis,
            normal,
            distance,
            is_cut,
            through,
            ..
        } => {
            if *is_cut {
                let (s, e) = if *through {
                    (-(body_diag(body) + 20.0), 1.0)
                } else if *distance < 0.0 {
                    (*distance, 0.5)
                } else {
                    (-0.5, *distance)
                };
                let tool = build_sketch_body(shape, *plane_origin, *u_axis, *v_axis, *normal, s, e)?;
                boolean(body, &tool, BoolOp::Cut)
                    .map_err(|e| format!("Sketch cut failed: {e:?}"))?
                    .ok_or_else(|| "Cut removed the entire part".into())
            } else {
                let tool = build_sketch_body(shape, *plane_origin, *u_axis, *v_axis, *normal, 0.0, *distance)?;
                boolean(body, &tool, BoolOp::Union)
                    .map_err(|e| format!("Sketch join failed: {e:?}"))?
                    .ok_or_else(|| "Join produced no body".into())
            }
        }
        PartOp::Transform {
            dx,
            dy,
            dz,
            rotate_pivot,
            rotate_axis,
            rotate_angle_deg,
            ..
        } => {
            let t = Vec3::new(*dx, *dy, *dz);
            let origin = rotate_pivot
                .map(|p| Vec3::new(p[0], p[1], p[2]))
                .unwrap_or(Vec3::ZERO);
            let axis = rotate_axis
                .and_then(|a| normalize3(a).ok())
                .map(|a| Vec3::new(a[0], a[1], a[2]))
                .unwrap_or(Vec3::Z);
            let angle = rotate_angle_deg.to_radians();
            transform(body, t, origin, axis, angle)
                .map_err(|e| format!("Transform failed: {e:?}"))
        }
        PartOp::Fillet { edge_points, all_edges, radius, .. } => {
            if !radius.is_finite() || *radius <= 1e-4 {
                return Err("Fillet radius must be positive".into());
            }
            let pts = collect_edge_pick_points(body, edge_points, *all_edges)?;
            fillet(body, &pts, *radius)
                .map_err(|e| format!("Fillet failed (radius may be too large for selected edge): {e:?}"))
        }
        PartOp::Chamfer { edge_points, all_edges, distance, .. } => {
            if !distance.is_finite() || *distance <= 1e-4 {
                return Err("Chamfer distance must be positive".into());
            }
            let pts = collect_edge_pick_points(body, edge_points, *all_edges)?;
            chamfer(body, &pts, *distance)
                .map_err(|e| format!("Chamfer failed (distance may be too large for selected edge): {e:?}"))
        }
        PartOp::Scale { origin, factors, .. } => {
            let [ox, oy, oz] = *origin;
            let [sx, sy, sz] = *factors;
            for f in [sx, sy, sz] {
                if !f.is_finite() || f.abs() < 1e-4 {
                    return Err("Scale factor must be non-zero".into());
                }
            }
            // Column-major 4x4: T(origin) * diag(sx, sy, sz, 1) * T(-origin)
            let m = [
                [sx, 0.0, 0.0, 0.0],
                [0.0, sy, 0.0, 0.0],
                [0.0, 0.0, sz, 0.0],
                [ox * (1.0 - sx), oy * (1.0 - sy), oz * (1.0 - sz), 1.0],
            ];
            transform_matrix(body, m)
                .map_err(|e| format!("Scale failed: {e:?}"))
        }
        PartOp::Shell { open_face_points, thickness, .. } => {
            ops_v014::apply_shell_op(body, open_face_points, *thickness)
        }
        PartOp::HoleWizard {
            hole_type,
            face_point,
            normal,
            diameter,
            depth,
            through,
            cbore_dia,
            cbore_depth,
            csink_dia,
            csink_angle,
            ..
        } => ops_v014::apply_hole_wizard_op(
            body,
            hole_type,
            *face_point,
            *normal,
            *diameter,
            *depth,
            *through,
            *cbore_dia,
            *cbore_depth,
            *csink_dia,
            *csink_angle,
        ),
        PartOp::Draft { face_points, neutral_origin, pull_dir, angle_deg, .. } => {
            ops_v014::apply_draft_op(body, face_points, *neutral_origin, *pull_dir, *angle_deg)
        }
        PartOp::DirectFaceEdit { mode, face_point, face_index, normal, distance, translate, .. } => {
            ops_v014::apply_direct_face_edit(body, mode, *face_point, *face_index, *normal, *distance, *translate)
        }
        PartOp::Mirror { plane_origin, plane_normal, .. } => {
            ops_v014::apply_mirror_matrix(body, *plane_origin, *plane_normal)
        }
        PartOp::Thread { face_point, axis, diameter, pitch, length, internal, modeled, .. } => {
            ops_v014::apply_thread_op(body, *face_point, *axis, *diameter, *pitch, *length, *internal, *modeled)
        }
        PartOp::RibEmboss { mode, shape, plane_origin, u_axis, v_axis, normal, depth, .. } => {
            ops_v014::apply_rib_emboss_op(body, mode, shape, *plane_origin, *u_axis, *v_axis, *normal, *depth)
        }
        PartOp::Joinery { tools, .. } => crate::joinery::apply_joinery_tools(body, tools),
        PartOp::Artwork { .. } => Ok(body.clone()),
        PartOp::PolyPipe { req, .. } => crate::polypipe::apply_polypipe_op(body, req),
        PartOp::Boolean { op, tool_steps, .. } => apply_boolean_step(body, op, tool_steps),
        PartOp::Woodwork { joint_type, bit_diameter, tooth_count, tooth_depth, clearance, edge_axis, corner_points, role, .. } => {
            ops_v014::apply_woodwork_to_body(body, joint_type, *bit_diameter, *tooth_count, *tooth_depth, *clearance, edge_axis, corner_points, role)
        }
        PartOp::Split { plane_origin, plane_normal, keep_first, .. } => {
            ops_v014::apply_split_keep(body, *plane_origin, *plane_normal, *keep_first)
        }
    }
}

fn apply_boolean_step(body: &Body, op: &str, tool_steps: &[String]) -> Result<Body, String> {
    let bool_op = match op {
        "union" | "add" => BoolOp::Union,
        "subtract" | "cut" | "remove" => BoolOp::Cut,
        "intersect" => BoolOp::Intersect,
        other => return Err(format!("Unknown boolean op: {other}")),
    };
    let mut cur = body.clone();
    for step in tool_steps {
        let imported = solidcraft_kernel::step_import(step).map_err(|e| format!("Boolean tool reload failed: {e:?}"))?;
        let tool = imported.bodies.into_iter().next().map(|ib| ib.body).ok_or("Boolean tool STEP is empty")?;
        cur = boolean(&cur, &tool, bool_op)
            .map_err(|e| format!("Boolean {op} failed: {e:?}"))?
            .ok_or_else(|| format!("Boolean {op} produced no solid"))?;
    }
    Ok(cur)
}

fn collect_edge_pick_points(
    body: &Body,
    edge_points: &[[f64; 3]],
    all_edges: bool,
) -> Result<Vec<Vec3>, String> {
    if !all_edges && !edge_points.is_empty() {
        return Ok(edge_points
            .iter()
            .map(|p| Vec3::new(p[0], p[1], p[2]))
            .collect());
    }
    let diag = body_diag(body);
    let tol = (diag * 0.002).clamp(0.05, 1.0);
    let mesh = body
        .mesh(&MeshTolerance::display(tol))
        .map_err(|e| format!("Edge query failed: {e:?}"))?;
    let mut pts = Vec::new();
    for (ei, poly) in mesh.edges.iter().enumerate() {
        if mesh.seams.get(ei).copied().unwrap_or(false) || poly.len() < 2 {
            continue;
        }
        let mid_idx = poly.len() / 2;
        let a = poly[mid_idx - 1];
        let b = poly[mid_idx];
        pts.push(Vec3::new(
            (a.x + b.x) * 0.5,
            (a.y + b.y) * 0.5,
            (a.z + b.z) * 0.5,
        ));
    }
    if pts.is_empty() {
        return Err("No valid edges found on part".into());
    }
    Ok(pts)
}

pub fn tessellate_body(body: Body) -> Result<EvaluatedPart, String> {
    let m = measure(&body).map_err(|e| format!("Measure failed: {e:?}"))?;
    let diag = {
        let dx = m.bbox.max.x - m.bbox.min.x;
        let dy = m.bbox.max.y - m.bbox.min.y;
        let dz = m.bbox.max.z - m.bbox.min.z;
        (dx * dx + dy * dy + dz * dz).sqrt().max(1.0)
    };
    let chord = (diag * 0.0005).clamp(0.01, 0.25);
    let mesh_tol = MeshTolerance {
        chord,
        angle: Some(std::f64::consts::PI / 36.0),
    };
    let mesh = body
        .mesh(&mesh_tol)
        .map_err(|e| format!("Tessellation failed: {e:?}"))?;
    let raw_faces = body
        .faces(chord)
        .map_err(|e| format!("Face query failed: {e:?}"))?;

    let mut faces: Vec<FaceDto> = raw_faces
        .into_iter()
        .map(|f| FaceDto {
            index: f.index,
            area: f.area,
            centroid: [f.centroid.x, f.centroid.y, f.centroid.z],
            normal: f.plane_normal.map(|n| [n.x, n.y, n.z]),
        })
        .collect();
    for face in &mut faces {
        if face.normal.is_some() {
            continue;
        }
        if let Some(ti) = mesh.tri_face.iter().position(|&fi| fi as usize == face.index) {
            let t = mesh.triangles[ti];
            let a = mesh.positions[t[0] as usize];
            let b = mesh.positions[t[1] as usize];
            let c = mesh.positions[t[2] as usize];
            let ux = b.x - a.x;
            let uy = b.y - a.y;
            let uz = b.z - a.z;
            let vx = c.x - a.x;
            let vy = c.y - a.y;
            let vz = c.z - a.z;
            let nx = uy * vz - uz * vy;
            let ny = uz * vx - ux * vz;
            let nz = ux * vy - uy * vx;
            let len = (nx * nx + ny * ny + nz * nz).sqrt();
            if len > 1e-9 {
                face.normal = Some([nx / len, ny / len, nz / len]);
            }
        }
    }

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
        body: Some(body),
        volume: m.volume,
        surface_area: m.area,
        centroid: [m.centroid.x, m.centroid.y, m.centroid.z],
        bbox_min: [m.bbox.min.x, m.bbox.min.y, m.bbox.min.z],
        bbox_max: [m.bbox.max.x, m.bbox.max.y, m.bbox.max.z],
        faces,
        mesh: MeshDto {
            positions,
            normals,
            indices,
            tri_faces: mesh.tri_face,
            edges,
            groups: Vec::new(),
            mesh_bin: None,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn approx(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-1
    }

    #[test]
    fn starts_with_clean_empty_slate() {
        let app = AppState::new();
        assert_eq!(app.project.parts.len(), 0);
        assert!(app.state_dto().parts.is_empty());
    }

    #[test]
    fn ground_rect_push_pull_on_empty_scene() {
        let mut app = AppState::new();
        let id = app.sketch_extrude(
            SketchShape::Rect { u_min: 0.0, u_max: 40.0, v_min: 0.0, v_max: 30.0 },
            [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0],
            15.0, "auto", None, false, None,
        ).unwrap();
        assert_eq!(app.project.parts.len(), 1);
        assert!(approx(dto_of(&app, &id).volume, 18_000.0));
    }

    #[test]
    fn full_direct_and_parametric_workflow() {
        let mut app = AppState::new_with_starter_box();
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

        // Push/Pull top face (+Z) by +10 mm -> updates Box height directly (0 steps), 120 x 60 x 30 = 216,000 mm^3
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
        assert_eq!(app.project.parts[0].steps.len(), 1); // CC-114: Push/Pull is a History step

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
        assert_eq!(app.project.parts[0].steps.len(), 3); // CC-114: Push/Pull + pocket + hole
    }

    #[test]
    fn box_push_pull_five_times_records_five_steps() {
        let mut app = AppState::new_with_starter_box();
        let box_id = app.project.parts[0].id.clone();

        // 5 push/pulls on +X, -X, +Y, +Z, -Z
        let ops = [
            ([100.0, 30.0, 10.0], [1.0, 0.0, 0.0], 10.0),  // w: 110
            ([0.0, 30.0, 10.0], [-1.0, 0.0, 0.0], 5.0),    // w: 115, ox: -5
            ([50.0, 60.0, 10.0], [0.0, 1.0, 0.0], -10.0),  // d: 50
            ([50.0, 25.0, 20.0], [0.0, 0.0, 1.0], 15.0),   // h: 35
            ([50.0, 25.0, 0.0], [0.0, 0.0, -1.0], 5.0),    // h: 40, oz: -5
        ];
        for (pt, n, d) in ops {
            let op_id = app.project.alloc_id("op");
            app.apply_op(&box_id, PartOp::PushPull { id: op_id, face_point: pt, normal: n, distance: d }).unwrap();
        }
        // CC-114: each Push/Pull is its own History step; the base box stays as created.
        assert_eq!(app.project.parts[0].steps.len(), 5);
        // Expected volume = 115 * 50 * 40 = 230,000
        assert!(approx(app.state_dto().parts[0].volume, 230_000.0));
        let dto = app.state_dto().parts[0].clone();
        assert!(approx(dto.bbox_max[0] - dto.bbox_min[0], 115.0));
        assert!(approx(dto.bbox_max[1] - dto.bbox_min[1], 50.0));
        assert!(approx(dto.bbox_max[2] - dto.bbox_min[2], 40.0));
        assert!(approx(dto.bbox_min[0], -5.0));
        assert!(approx(dto.bbox_min[2], -5.0));
        match app.project.parts[0].base {
            PartBase::Box { width, depth, height, origin } => {
                assert!(approx(width, 100.0));
                assert!(approx(depth, 60.0));
                assert!(approx(height, 20.0));
                assert!(approx(origin[0], 0.0));
                assert!(approx(origin[2], 0.0));
            }
            _ => panic!("Expected Box base"),
        }
    }

    #[test]
    fn sketch_extrude_new_add_and_cut() {
        let mut app = AppState::new_with_starter_box();
        let box_id = app.project.parts[0].id.clone();

        // 1. New Rect on ground -> 40 x 30 x 15 = 18,000 mm^3
        let new_rect_id = app
            .sketch_extrude(
                SketchShape::Rect { u_min: 120.0, u_max: 160.0, v_min: 0.0, v_max: 30.0 },
                [0.0, 0.0, 0.0],
                [1.0, 0.0, 0.0],
                [0.0, 1.0, 0.0],
                [0.0, 0.0, 1.0],
                15.0,
                "new",
                None,
                false,
                Some("Drawn Block".into()),
            )
            .unwrap();
        let rect_dto = app.state_dto().parts.into_iter().find(|p| p.id == new_rect_id).unwrap();
        assert!(approx(rect_dto.volume, 18_000.0));

        // Editing the source rectangle sketch resizes the solid and keeps a later hole.
        let edited = app
            .sketch_extrude(
                SketchShape::Rect { u_min: 0.0, u_max: 20.0, v_min: 0.0, v_max: 10.0 },
                [0.0, 0.0, 0.0],
                [1.0, 0.0, 0.0],
                [0.0, 1.0, 0.0],
                [0.0, 0.0, 1.0],
                8.0,
                "new",
                None,
                false,
                Some("Sketch Edit Block".into()),
            )
            .unwrap();
        app.apply_op(
            &edited,
            PartOp::CutHole {
                id: "hole_edit".into(),
                face_point: [10.0, 5.0, 8.0],
                normal: [0.0, 0.0, 1.0],
                diameter: 4.0,
                depth: 8.0,
                through: true,
            },
        )
        .unwrap();
        app.reedit_sketch_feature(
            &edited,
            None,
            SketchShape::Rect { u_min: 0.0, u_max: 36.0, v_min: 0.0, v_max: 10.0 },
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
            8.0,
        )
        .unwrap();
        let edited_dto = app.state_dto().parts.into_iter().find(|p| p.id == edited).unwrap();
        assert!(approx(edited_dto.bbox_max[0] - edited_dto.bbox_min[0], 36.0), "width {:?}", edited_dto.bbox_max);
        assert!(edited_dto.volume < 36.0 * 10.0 * 8.0, "downstream hole should still cut the resized solid");
        assert!(app.project.parts.iter().find(|p| p.id == edited).unwrap().steps.len() == 1);

        // Multi-piece STEP import nests every body under one parent Part.
        let mut src = AppState::new();
        src.sketch_extrude(
            SketchShape::Rect { u_min: 0.0, u_max: 10.0, v_min: 0.0, v_max: 8.0 },
            [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0],
            6.0, "new", None, false, Some("Jaw".into()),
        ).unwrap();
        src.sketch_extrude(
            SketchShape::Rect { u_min: 20.0, u_max: 28.0, v_min: 0.0, v_max: 8.0 },
            [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0],
            6.0, "new", None, false, Some("Bar".into()),
        ).unwrap();
        let bodies = src.export_bodies(None).unwrap();
        let refs: Vec<&_> = bodies.iter().map(|(_, b)| *b).collect();
        let step = crate::io::export_step(&refs, "5039A52_Trigger-Action Bar Clamp").unwrap();
        let mut imported = AppState::new();
        let ids = imported.import_step(&step, "5039A52_Trigger-Action Bar Clamp.step").unwrap();
        assert!(ids.len() >= 2, "expected multiple imported bodies, got {}", ids.len());
        let hier = imported.project.scene_meta.as_ref().unwrap()["partHierarchy"].clone();
        let parent = hier["assemblies"][0]["name"].as_str().unwrap();
        assert_eq!(parent, "5039A52_Trigger-Action Bar Clamp");
        let parent_key = format!("a:{}", hier["assemblies"][0]["id"].as_str().unwrap());
        for id in &ids {
            assert_eq!(hier["parents"][format!("p:{id}")], parent_key);
        }
        let before: Vec<f64> = ids.iter().map(|id| {
            imported.state_dto().parts.into_iter().find(|p| p.id == *id).unwrap().bbox_min[0]
        }).collect();
        imported.transform_parts(&ids, 15.0, 0.0, 0.0, None).unwrap();
        // A nested parent moves only its own subtree: Wheel → Hub → Bolt, not a sibling.
        let mut nested = crate::part_tree::step_hierarchy(
            "#10=PRODUCT('Car','Car','',(#1));\n#11=PRODUCT_DEFINITION_FORMATION('','',#10);\n#12=PRODUCT_DEFINITION('','',#11,#2);\n#20=PRODUCT('Wheel','Wheel','',(#1));\n#21=PRODUCT_DEFINITION_FORMATION('','',#20);\n#22=PRODUCT_DEFINITION('','',#21,#2);\n#30=PRODUCT('Hub','Hub','',(#1));\n#31=PRODUCT_DEFINITION_FORMATION('','',#30);\n#32=PRODUCT_DEFINITION('','',#31,#2);\n#40=PRODUCT('Bolt','Bolt','',(#1));\n#41=PRODUCT_DEFINITION_FORMATION('','',#40);\n#42=PRODUCT_DEFINITION('','',#41,#2);\n#50=NEXT_ASSEMBLY_USAGE_OCCURRENCE('','','',#12,#22,$);\n#51=NEXT_ASSEMBLY_USAGE_OCCURRENCE('','','',#22,#32,$);\n#52=NEXT_ASSEMBLY_USAGE_OCCURRENCE('','','',#32,#42,$);\n",
        ).unwrap();
        assert_eq!(nested.depth(), 4);
        crate::part_tree::bind_parts(&mut nested, &[
            (ids[0].clone(), "Wheel".into()),
            (ids[1].clone(), "Hub".into()),
        ]);
        let wheel_ids = nested.children[0].subtree_part_ids();
        assert!(wheel_ids.contains(&ids[0]) || nested.children[0].part_id.as_ref() == Some(&ids[0]));
        for (id, x0) in ids.iter().zip(before) {
            let x1 = imported.state_dto().parts.into_iter().find(|p| p.id == *id).unwrap().bbox_min[0];
            assert!((x1 - x0 - 15.0).abs() < 0.2, "subpart {id} moved from {x0} to {x1}");
        }
        // Moving the nested Wheel parent moves Hub and Bolt with it, and leaves a sibling still.
        let hub = imported.sketch_extrude(
            SketchShape::Rect { u_min: 40.0, u_max: 46.0, v_min: 0.0, v_max: 6.0 },
            [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0],
            4.0, "new", None, false, Some("Hub".into()),
        ).unwrap();
        let bolt = imported.sketch_extrude(
            SketchShape::Rect { u_min: 50.0, u_max: 54.0, v_min: 0.0, v_max: 4.0 },
            [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0],
            3.0, "new", None, false, Some("Bolt".into()),
        ).unwrap();
        let sibling = imported.sketch_extrude(
            SketchShape::Rect { u_min: 70.0, u_max: 76.0, v_min: 0.0, v_max: 6.0 },
            [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0],
            4.0, "new", None, false, Some("Door".into()),
        ).unwrap();
        let mut car = crate::part_tree::PartNode::branch("car", "Car");
        let mut wheel = crate::part_tree::PartNode::leaf("wheel", "Wheel", ids[0].clone());
        let mut hub_node = crate::part_tree::PartNode::leaf("hub", "Hub", hub.clone());
        hub_node.children.push(crate::part_tree::PartNode::leaf("bolt", "Bolt", bolt.clone()));
        wheel.children.push(hub_node);
        car.children.push(wheel);
        car.children.push(crate::part_tree::PartNode::leaf("door", "Door", sibling.clone()));
        imported.write_part_tree(&car);
        let hub_x = imported.state_dto().parts.into_iter().find(|p| p.id == hub).unwrap().bbox_min[0];
        let bolt_x = imported.state_dto().parts.into_iter().find(|p| p.id == bolt).unwrap().bbox_min[0];
        let door_x = imported.state_dto().parts.into_iter().find(|p| p.id == sibling).unwrap().bbox_min[0];
        let wheel_ids = car.children[0].subtree_part_ids();
        imported.transform_parts(&wheel_ids, 9.0, 0.0, 0.0, None).unwrap();
        let hub_x2 = imported.state_dto().parts.into_iter().find(|p| p.id == hub).unwrap().bbox_min[0];
        let bolt_x2 = imported.state_dto().parts.into_iter().find(|p| p.id == bolt).unwrap().bbox_min[0];
        let door_x2 = imported.state_dto().parts.into_iter().find(|p| p.id == sibling).unwrap().bbox_min[0];
        assert!((hub_x2 - hub_x - 9.0).abs() < 0.2);
        assert!((bolt_x2 - bolt_x - 9.0).abs() < 0.2);
        assert!((door_x2 - door_x).abs() < 0.2, "sibling Door must stay put");
        assert_eq!(imported.project.scene_meta.as_ref().unwrap()["partHierarchy"]["tree"]["children"][0]["children"][0]["children"][0]["name"], "Bolt");

        // 2. New Circle on ground -> r=10, h=20 -> pi*100*20
        let new_cyl_id = app
            .sketch_extrude(
                SketchShape::Circle { u: -30.0, v: 20.0, radius: 10.0 },
                [0.0, 0.0, 0.0],
                [1.0, 0.0, 0.0],
                [0.0, 1.0, 0.0],
                [0.0, 0.0, 1.0],
                20.0,
                "new",
                None,
                false,
                None,
            )
            .unwrap();
        let cyl_dto = app.state_dto().parts.into_iter().find(|p| p.id == new_cyl_id).unwrap();
        assert!(approx(cyl_dto.volume, std::f64::consts::PI * 100.0 * 20.0));
        assert_eq!(cyl_dto.name, "Cylinder 1");
        let panel_id = app
            .sketch_extrude(
                SketchShape::Rect { u_min: 200.0, u_max: 240.0, v_min: 0.0, v_max: 18.0 },
                [0.0, 0.0, 0.0],
                [1.0, 0.0, 0.0],
                [0.0, 1.0, 0.0],
                [0.0, 0.0, 1.0],
                20.0,
                "new",
                None,
                false,
                None,
            )
            .unwrap();
        let panel = app.state_dto().parts.into_iter().find(|p| p.id == panel_id).unwrap();
        assert_eq!(panel.name, "Panel 1");

        // 3. Add Rect boss on top face of Box 1 (z=20): 20x20x10 = +4,000 -> 124,000
        app.sketch_extrude(
            SketchShape::Rect { u_min: 10.0, u_max: 30.0, v_min: 10.0, v_max: 30.0 },
            [0.0, 0.0, 20.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
            10.0,
            "add",
            Some(box_id.clone()),
            false,
            None,
        )
        .unwrap();
        let box_after_add = app.state_dto().parts.into_iter().find(|p| p.id == box_id).unwrap();
        assert!(approx(box_after_add.volume, 124_000.0));

        // 4. Cut Circle through Box 1 at (70, 30, 20), r=5 -> -pi*25*20
        app.sketch_extrude(
            SketchShape::Circle { u: 70.0, v: 30.0, radius: 5.0 },
            [0.0, 0.0, 20.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
            -20.0,
            "cut",
            Some(box_id.clone()),
            true,
            None,
        )
        .unwrap();
        let box_after_cut = app.state_dto().parts.into_iter().find(|p| p.id == box_id).unwrap();
        assert!(approx(box_after_cut.volume, 124_000.0 - std::f64::consts::PI * 25.0 * 20.0));
    }

    #[test]
    fn transform_translate_rotate_and_copy() {
        let mut app = AppState::new_with_starter_box();
        let box_id = app.project.parts[0].id.clone();

        // Translate by (+50, +25, +10) -> recorded as its own Move History step
        app.transform_part(&box_id, 50.0, 25.0, 10.0, None, false).unwrap();
        assert_eq!(app.project.parts[0].steps.len(), 1);
        assert!(app.project.history.iter().any(|h| h.tool == "move"));
        let dto1 = app.state_dto().parts[0].clone();
        assert!(approx(dto1.bbox_min[0], 50.0));
        assert!(approx(dto1.bbox_min[1], 25.0));
        assert!(approx(dto1.bbox_min[2], 10.0));

        // Rotate 90 deg around Z through (50, 25, 10)
        app.transform_part(
            &box_id,
            0.0,
            0.0,
            0.0,
            Some(RotateSpec { pivot: [50.0, 25.0, 10.0], axis: [0.0, 0.0, 1.0], angle_deg: 90.0 }),
            false,
        )
        .unwrap();
        let dto2 = app.state_dto().parts[0].clone();
        assert!(approx(dto2.volume, 120_000.0));
        assert!(approx(dto2.bbox_max[0] - dto2.bbox_min[0], 60.0));
        assert!(approx(dto2.bbox_max[1] - dto2.bbox_min[1], 100.0));

        // Copy + Translate by (+100, 0, 0)
        let copy_id = app.transform_part(&box_id, 100.0, 0.0, 0.0, None, true).unwrap();
        assert_ne!(copy_id, box_id);
        assert_eq!(app.project.parts.len(), 2);
        assert_eq!(app.project.parts.iter().find(|p| p.id == copy_id).unwrap().name, "Box 2");
        let copy2 = app.transform_part(&copy_id, 100.0, 0.0, 0.0, None, true).unwrap();
        assert_eq!(app.project.parts.iter().find(|p| p.id == copy2).unwrap().name, "Box 3");
        let copy_dto = app.state_dto().parts.into_iter().find(|p| p.id == copy_id).unwrap();
        assert!(approx(copy_dto.volume, 120_000.0));
        assert!(approx(copy_dto.bbox_min[0], dto2.bbox_min[0] + 100.0));
    }

    fn dto_of(app: &AppState, id: &str) -> PartStateDto {
        app.state_dto().parts.into_iter().find(|p| p.id == id).unwrap()
    }

    #[test]
    fn move_copy_creates_linked_replica_and_syncs_geometry() {
        let mut app = AppState::new_with_starter_box();
        let a = app.project.parts[0].id.clone(); // 100 x 60 x 20 box
        let b = app.transform_part(&a, 200.0, 0.0, 0.0, None, true).unwrap();
        let ga = app.project.parts.iter().find(|p| p.id == a).unwrap().replica_group.clone();
        let gb = app.project.parts.iter().find(|p| p.id == b).unwrap().replica_group.clone();
        assert!(ga.is_some());
        assert_eq!(ga, gb);
        assert_eq!(dto_of(&app, &b).replica_count, 2);
        let b_before = dto_of(&app, &b);

        // Push/Pull the top (+Z) of A up by 10 -> both get taller, B stays at x=200.
        app.apply_op(&a, PartOp::PushPull { id: "pp1".into(), face_point: [50.0, 30.0, 20.0], normal: [0.0, 0.0, 1.0], distance: 10.0 }).unwrap();
        let da = dto_of(&app, &a);
        let db = dto_of(&app, &b);
        assert!(approx(da.bbox_max[2] - da.bbox_min[2], 30.0));
        assert!(approx(db.bbox_max[2] - db.bbox_min[2], 30.0));
        assert!(approx(db.bbox_min[0], b_before.bbox_min[0]));
        assert!(approx(db.volume, 100.0 * 60.0 * 30.0));

        // Resize B via base patch -> A follows, positions preserved.
        let idx_b = app.project.parts.iter().position(|p| p.id == b).unwrap();
        if let PartBase::Box { width, .. } = &mut app.project.parts[idx_b].base {
            *width = 150.0;
        }
        app.rebuild_part(&b).unwrap();
        app.sync_replicas_from(&b).unwrap();
        let da = dto_of(&app, &a);
        assert!(approx(da.bbox_max[0] - da.bbox_min[0], 150.0));
        assert!(approx(da.bbox_min[0], 0.0));

        // Moving B only moves B.
        app.transform_part(&b, 0.0, 100.0, 0.0, None, false).unwrap();
        let da = dto_of(&app, &a);
        let db = dto_of(&app, &b);
        assert!(approx(da.bbox_min[1], 0.0));
        assert!(approx(db.bbox_min[1], 100.0));

        // Edit A after B moved: B follows geometry and keeps its moved position.
        app.apply_op(&a, PartOp::PushPull { id: "pp2".into(), face_point: [50.0, 30.0, 30.0], normal: [0.0, 0.0, 1.0], distance: 5.0 }).unwrap();
        let db = dto_of(&app, &b);
        assert!(approx(db.bbox_max[2] - db.bbox_min[2], 35.0), "B height {:?}", db.bbox_max[2] - db.bbox_min[2]);
        assert!(approx(db.bbox_min[1], 100.0));
        assert!(approx(db.bbox_min[0], 200.0));

        // Rotate B 90 deg about Z, then change height on A -> B keeps rotation (footprint swapped) and syncs height.
        app.transform_part(&b, 0.0, 0.0, 0.0, Some(RotateSpec { pivot: [200.0, 100.0, 0.0], axis: [0.0, 0.0, 1.0], angle_deg: 90.0 }), false).unwrap();
        let db_rot = dto_of(&app, &b);
        app.apply_op(&a, PartOp::PushPull { id: "pp3".into(), face_point: [50.0, 30.0, 35.0], normal: [0.0, 0.0, 1.0], distance: 5.0 }).unwrap();
        let db = dto_of(&app, &b);
        assert!(approx(db.bbox_max[2] - db.bbox_min[2], 40.0), "B height after rotate {:?}", db.bbox_max[2] - db.bbox_min[2]);
        assert!(approx(db.bbox_max[0] - db.bbox_min[0], db_rot.bbox_max[0] - db_rot.bbox_min[0]));
        assert!(approx(db.bbox_max[1] - db.bbox_min[1], db_rot.bbox_max[1] - db_rot.bbox_min[1]));
        assert!(approx(db.volume, dto_of(&app, &a).volume));

        // Undo restores linked state consistently.
        app.undo().unwrap();
        assert!(approx(dto_of(&app, &b).bbox_max[2] - dto_of(&app, &b).bbox_min[2], 35.0));
    }

    #[test]
    fn make_unique_detaches_replica() {
        let mut app = AppState::new_with_starter_box();
        let a = app.project.parts[0].id.clone();
        let b = app.transform_part(&a, 200.0, 0.0, 0.0, None, true).unwrap();
        app.make_unique(&b).unwrap();
        assert!(app.project.parts.iter().all(|p| p.replica_group.is_none()));
        app.apply_op(&a, PartOp::PushPull { id: "pp1".into(), face_point: [50.0, 30.0, 20.0], normal: [0.0, 0.0, 1.0], distance: 10.0 }).unwrap();
        let da = dto_of(&app, &a);
        let db = dto_of(&app, &b);
        assert!(approx(da.bbox_max[2] - da.bbox_min[2], 30.0));
        assert!(approx(db.bbox_max[2] - db.bbox_min[2], 20.0));
        app.undo().unwrap();
        // Undo of the resize keeps them unlinked; undo again restores the link.
        app.undo().unwrap();
        assert!(app.project.parts.iter().all(|p| p.replica_group.is_some()));
    }

    #[test]
    fn ground_circle_cut_straddling_box_corner_cuts_notch() {
        let mut app = AppState::new_with_starter_box();
        let box_id = app.project.parts[0].id.clone(); // box 0..100 x 0..60 x 0..20
        let v0 = dto_of(&app, &box_id).volume;
        // Circle centered on the corner (100, 0) on the ground, radius 10, extruded up 30.
        app.sketch_extrude(
            SketchShape::Circle { u: 100.0, v: 0.0, radius: 10.0 },
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
            30.0,
            "cut",
            None,
            false,
            None,
        ).unwrap();
        assert_eq!(app.project.parts.len(), 1);
        let v1 = dto_of(&app, &box_id).volume;
        let quarter = std::f64::consts::PI * 100.0 * 20.0 / 4.0;
        assert!(v1 < v0);
        assert!(approx(v0 - v1, quarter), "removed {}", v0 - v1);
    }

    #[test]
    fn custom_polygon_and_arc_spline_profiles_extrude() {
        let mut app = AppState::new();
        // 1) Regular hexagon (N-gon) of radius 20 -> area = 3*sqrt(3)/2 * 400
        let hex: Vec<[f64; 2]> = (0..6)
            .map(|i| {
                let a = (i as f64) * std::f64::consts::TAU / 6.0;
                [20.0 * a.cos(), 20.0 * a.sin()]
            })
            .collect();
        let hex_id = app.sketch_extrude(
            SketchShape::Polygon { points: hex },
            [150.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
            15.0,
            "new",
            None,
            false,
            Some("Hex 1".into()),
        ).unwrap();
        let expected_hex_vol = 1.5 * 3.0_f64.sqrt() * 400.0 * 15.0;
        let hv = dto_of(&app, &hex_id).volume;
        assert!((hv - expected_hex_vol).abs() < 20.0, "hex vol={hv}, expected={expected_hex_vol}");

        // 2) Profile with Line + Arc (stadium / D-shape)
        let d_shape = SketchShape::Profile {
            segments: vec![
                ProfileSeg::Line { a: [0.0, -10.0], b: [0.0, 10.0] },
                ProfileSeg::Arc {
                    center: [0.0, 0.0],
                    radius: 10.0,
                    start: std::f64::consts::FRAC_PI_2,
                    sweep: -std::f64::consts::PI,
                },
            ],
        };
        let d_id = app.sketch_extrude(
            d_shape,
            [220.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
            10.0,
            "new",
            None,
            false,
            Some("ArcProfile".into()),
        ).unwrap();
        let expected_d_vol = 0.5 * std::f64::consts::PI * 100.0 * 10.0;
        let dv = dto_of(&app, &d_id).volume;
        assert!((dv - expected_d_vol).abs() < 15.0, "d_shape vol={dv}, expected={expected_d_vol}");

        // 3) Closed Cubic spline profile
        let spline_shape = SketchShape::Profile {
            segments: vec![
                ProfileSeg::Cubic { p0: [0.0, 0.0], p1: [10.0, -8.0], p2: [20.0, -8.0], p3: [30.0, 0.0] },
                ProfileSeg::Cubic { p0: [30.0, 0.0], p1: [20.0, 14.0], p2: [10.0, 14.0], p3: [0.0, 0.0] },
            ],
        };
        let sp_id = app.sketch_extrude(
            spline_shape,
            [280.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
            12.0,
            "new",
            None,
            false,
            Some("SplineProfile".into()),
        ).unwrap();
        assert!(dto_of(&app, &sp_id).volume > 500.0);
    }

    #[test]
    fn offset_2d_inward_and_outward() {
        let sq = SketchShape::Polygon {
            points: vec![[0.0, 0.0], [40.0, 0.0], [40.0, 40.0], [0.0, 40.0]],
        };
        let out = offset_shape_2d(&sq, 5.0).unwrap();
        let inn = offset_shape_2d(&sq, -5.0).unwrap();
        let SketchShape::Polygon { points: op } = out else { panic!("expected polygon"); };
        let SketchShape::Polygon { points: ip } = inn else { panic!("expected polygon"); };
        assert!(approx(polygon_signed_area(&op), 50.0 * 50.0));
        assert!(approx(polygon_signed_area(&ip), 30.0 * 30.0));
        // Collapsing inward should error cleanly
        assert!(offset_shape_2d(&sq, -25.0).is_err());
    }

    #[test]
    fn follow_me_sweep_along_path() {
        let mut app = AppState::new();
        // Sweep a 10x10 square on XZ plane along an L-shaped path on Y then X
        let id = app.sketch_sweep(
            SketchShape::Rect { u_min: -5.0, u_max: 5.0, v_min: -5.0, v_max: 5.0 },
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 0.0, 1.0],
            [0.0, 1.0, 0.0],
            vec![
                PathSegDto::Line { a: [0.0, 0.0, 0.0], b: [0.0, 50.0, 0.0] },
                PathSegDto::Line { a: [0.0, 50.0, 0.0], b: [40.0, 50.0, 0.0] },
            ],
            Some("Molding".into()),
        ).unwrap();
        let d = dto_of(&app, &id);
        assert!(d.volume > 7000.0 && d.volume < 11000.0, "sweep vol={}", d.volume);
        app.undo().unwrap();
        assert_eq!(app.project.parts.len(), 0);
    }

    #[test]
    fn fillet_and_chamfer_with_graceful_error() {
        let mut app = AppState::new_with_starter_box();
        let box_id = app.project.parts[0].id.clone(); // 100x60x20
        let v0 = dto_of(&app, &box_id).volume;
        // Fillet one top edge (midpoint [50, 0, 20]) with radius 4
        app.fillet_part(&box_id, vec![[50.0, 0.0, 20.0]], false, 4.0).unwrap();
        let v1 = dto_of(&app, &box_id).volume;
        assert!(v1 < v0 && v1 > v0 - 1000.0, "v0={v0}, v1={v1}");

        // Chamfer opposite top edge (midpoint [50, 60, 20]) with distance 3
        app.chamfer_part(&box_id, vec![[50.0, 60.0, 20.0]], false, 3.0).unwrap();
        let v2 = dto_of(&app, &box_id).volume;
        assert!(v2 < v1, "v1={v1}, v2={v2}");

        // Impossibly huge radius should fail gracefully and leave part intact
        let err = app.fillet_part(&box_id, vec![[0.0, 30.0, 20.0]], false, 500.0);
        assert!(err.is_err());
        assert!(approx(dto_of(&app, &box_id).volume, v2));
    }

    #[test]
    fn scale_uniform_nonuniform_and_mirror() {
        let mut app = AppState::new_with_starter_box();
        let box_id = app.project.parts[0].id.clone(); // 100x60x20, vol 120000
        // 1-axis scale along X by 1.5 around origin
        app.scale_part(&box_id, [0.0, 0.0, 0.0], [1.5, 1.0, 1.0]).unwrap();
        let d1 = dto_of(&app, &box_id);
        assert!(approx(d1.bbox_max[0] - d1.bbox_min[0], 150.0));
        assert!(approx(d1.volume, 180_000.0));

        // Mirror across X=0 (factor -1)
        app.scale_part(&box_id, [0.0, 0.0, 0.0], [-1.0, 1.0, 1.0]).unwrap();
        let d2 = dto_of(&app, &box_id);
        assert!(approx(d2.bbox_min[0], -150.0));
        assert!(approx(d2.bbox_max[0], 0.0));
        assert!(approx(d2.volume, 180_000.0));
    }

    #[test]
    fn push_pull_through_cut_boolean_fallback() {
        let mut app = AppState::new_with_starter_box();
        let box_id = app.project.parts[0].id.clone(); // 100x60x20, vol = 120,000
        // Add a 30x30x10 boss on top of the box (z = 20..30)
        app.sketch_extrude(
            SketchShape::Rect { u_min: 35.0, u_max: 65.0, v_min: 15.0, v_max: 45.0 },
            [0.0, 0.0, 20.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
            10.0,
            "join",
            Some(box_id.clone()),
            false,
            None,
        ).unwrap();
        let v_boss = dto_of(&app, &box_id).volume;
        assert!((v_boss - 129_000.0).abs() < 10.0, "expected 129000, got {v_boss}");

        // Push the boss top face all the way through the 10mm boss + 20mm plate (-35mm)
        app.apply_op(
            &box_id,
            PartOp::PushPull {
                id: "pp_through".into(),
                face_point: [50.0, 30.0, 30.0],
                normal: [0.0, 0.0, 1.0],
                distance: -35.0,
            },
        ).unwrap();
        let v_cut = dto_of(&app, &box_id).volume;
        // 100*60*20 - 30*30*20 = 102,000
        assert!((v_cut - 102_000.0).abs() < 20.0, "expected ~102000 after through-cut, got {v_cut}");
    }

    #[test]
    fn smooth_brep_curves_circle_slot_rounded_rect_arc() {
        let mut app = AppState::new();

        // 1. Circle (r = 20, h = 10) -> vol = pi * 400 * 10 ~= 12566.37
        let cid = app.sketch_extrude(
            SketchShape::Circle { u: 0.0, v: 0.0, radius: 20.0 },
            [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0],
            10.0, "new", None, false, Some("SmoothCircle".into()),
        ).unwrap();
        let cd = dto_of(&app, &cid);
        let exp_c = std::f64::consts::PI * 20.0 * 20.0 * 10.0;
        assert!((cd.volume - exp_c).abs() < 5.0, "circle vol={} exp={}", cd.volume, exp_c);
        let c_tris = cd.mesh.as_ref().unwrap().indices.len() / 3;
        assert!(c_tris >= 100, "circle mesh too coarse: {c_tris} tris");

        // 2. Slot (length = 60, width = 16, h = 10) -> area = 44*16 + pi*64
        let sid = app.sketch_extrude(
            SketchShape::Slot { u: 80.0, v: 0.0, length: 60.0, width: 16.0, angle_deg: 0.0 },
            [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0],
            10.0, "new", None, false, Some("SmoothSlot".into()),
        ).unwrap();
        let sd = dto_of(&app, &sid);
        let exp_s = ((60.0 - 16.0) * 16.0 + std::f64::consts::PI * 8.0 * 8.0) * 10.0;
        assert!((sd.volume - exp_s).abs() < 5.0, "slot vol={} exp={}", sd.volume, exp_s);
        let s_tris = sd.mesh.as_ref().unwrap().indices.len() / 3;
        assert!(s_tris >= 100, "slot mesh too coarse: {s_tris} tris");

        // 3. RoundedRect (80x50, r = 10, h = 10) -> area = 4000 - (4 - pi)*100
        let rid = app.sketch_extrude(
            SketchShape::RoundedRect { u: 0.0, v: 80.0, width: 80.0, height: 50.0, radius: 10.0 },
            [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0],
            10.0, "new", None, false, Some("SmoothRoundedRect".into()),
        ).unwrap();
        let rd = dto_of(&app, &rid);
        let exp_r = (80.0 * 50.0 - (4.0 - std::f64::consts::PI) * 100.0) * 10.0;
        assert!((rd.volume - exp_r).abs() < 5.0, "rounded_rect vol={} exp={}", rd.volume, exp_r);
        let r_tris = rd.mesh.as_ref().unwrap().indices.len() / 3;
        assert!(r_tris >= 100, "rounded_rect mesh too coarse: {r_tris} tris");

        // 4. Arc-based closed Profile (semicircle r = 20, h = 10)
        let aid = app.sketch_extrude(
            SketchShape::Profile {
                segments: vec![
                    ProfileSeg::Arc { center: [80.0, 80.0], radius: 20.0, start: 0.0, sweep: std::f64::consts::PI },
                    ProfileSeg::Line { a: [60.0, 80.0], b: [100.0, 80.0] },
                ],
            },
            [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0],
            10.0, "new", None, false, Some("SmoothArc".into()),
        ).unwrap();
        let ad = dto_of(&app, &aid);
        let exp_a = 0.5 * std::f64::consts::PI * 20.0 * 20.0 * 10.0;
        assert!((ad.volume - exp_a).abs() < 5.0, "arc profile vol={} exp={}", ad.volume, exp_a);
        let a_tris = ad.mesh.as_ref().unwrap().indices.len() / 3;
        assert!(a_tris >= 50, "arc mesh too coarse: {a_tris} tris");
    }

    #[test]
    fn cylinder_push_pull_height_and_radius() {
        let mut app = AppState::new();
        let cid = app.add_cylinder(Some("Column".into()), 60.0, 100.0, [0.0, 0.0, 0.0]).unwrap();
        // Pull top (+Z) by +20 -> height = 120
        app.apply_op(&cid, PartOp::PushPull {
            id: "pp_top".into(),
            face_point: [0.0, 0.0, 100.0],
            normal: [0.0, 0.0, 1.0],
            distance: 20.0,
        }).unwrap();
        // Pull curved side radially (+X) by +10 -> diameter = 80
        app.apply_op(&cid, PartOp::PushPull {
            id: "pp_rad".into(),
            face_point: [30.0, 0.0, 60.0],
            normal: [1.0, 0.0, 0.0],
            distance: 10.0,
        }).unwrap();
        // Push curved side inward by -5 -> diameter = 70
        app.apply_op(&cid, PartOp::PushPull {
            id: "pp_rad_in".into(),
            face_point: [40.0, 0.0, 60.0],
            normal: [0.0, 1.0, 0.0],
            distance: -5.0,
        }).unwrap();
        let d = dto_of(&app, &cid);
        assert_eq!(d.steps.len(), 3); // CC-114: Push/Pull steps are recorded
        let exp_vol = std::f64::consts::PI * 35.0 * 35.0 * 120.0;
        assert!((d.volume - exp_vol).abs() < 20.0, "vol={} exp={}", d.volume, exp_vol);
    }

    #[test]
    fn cylinder_with_hole_top_face_push_pull_at_centroid() {
        let mut app = AppState::new();
        let cid = app.add_cylinder(Some("HollowCol".into()), 60.0, 80.0, [0.0, 0.0, 0.0]).unwrap();
        // Cut a center hole (r=10, depth=20) from top -> top face becomes an annulus whose centroid [0,0,80] is inside the hole
        app.sketch_extrude(
            SketchShape::Circle { u: 0.0, v: 0.0, radius: 10.0 },
            [0.0, 0.0, 80.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0],
            -20.0, "cut", Some(cid.clone()), false, None,
        ).unwrap();
        // Push/Pull top face using centroid [0,0,80] -> must succeed via surface-point fallback
        app.apply_op(&cid, PartOp::PushPull {
            id: "pp_annulus".into(),
            face_point: [0.0, 0.0, 80.0],
            normal: [0.0, 0.0, 1.0],
            distance: 15.0,
        }).unwrap();
        let d = dto_of(&app, &cid);
        assert!((d.bbox_max[2] - 95.0).abs() < 0.2, "expected top at z=95, got {}", d.bbox_max[2]);
    }

    #[test]
    fn cc134_delete_step_replays_downstream_and_undoes() {
        let mut app = AppState::new_with_starter_box();
        let box_id = app.project.parts[0].id.clone(); // 100 x 60 x 20
        let pp_id = app.project.alloc_id("op");
        app.apply_op(&box_id, PartOp::PushPull {
            id: pp_id.clone(),
            face_point: [50.0, 30.0, 20.0],
            normal: [0.0, 0.0, 1.0],
            distance: 10.0,
        }).unwrap();
        app.fillet_part(&box_id, vec![], true, 2.0).unwrap();
        assert_eq!(app.project.parts[0].steps.len(), 2);
        let fillet_id = app.project.parts[0].steps[1].id().to_string();

        // Preview deleting PushPull: Fillet R2 replays cleanly on 100x60x20.
        let prev = app.preview_delete_step(&box_id, &pp_id).unwrap();
        assert_eq!(prev.replayed_ids, vec![fillet_id.clone()]);
        assert!(prev.failing_downstream.is_empty());
        assert_eq!(app.project.parts[0].steps.len(), 2); // non-destructive

        // Delete PushPull with smart replay.
        let dropped = app.delete_step_smart(&box_id, &pp_id, true).unwrap();
        assert!(dropped.is_empty());
        assert_eq!(app.project.parts[0].steps.len(), 1);
        assert_eq!(app.project.parts[0].steps[0].id(), fillet_id);
        let d_after = dto_of(&app, &box_id);
        assert!((d_after.bbox_max[2] - 20.0).abs() < 0.2);

        // Single undo restores PushPull + height 30 + Fillet.
        app.undo().unwrap();
        assert_eq!(app.project.parts[0].steps.len(), 2);
        let d_undo = dto_of(&app, &box_id);
        assert!((d_undo.bbox_max[2] - 30.0).abs() < 0.2);
    }

    #[test]
    fn cc134_delete_step_drops_failing_downstream_in_one_undo() {
        let mut app = AppState::new_with_starter_box();
        let box_id = app.project.parts[0].id.clone(); // 100 x 60 x 20
        let pp_id = app.project.alloc_id("op");
        app.apply_op(&box_id, PartOp::PushPull {
            id: pp_id.clone(),
            face_point: [50.0, 30.0, 20.0],
            normal: [0.0, 0.0, 1.0],
            distance: 40.0,
        }).unwrap(); // now 100 x 60 x 60
        app.fillet_part(&box_id, vec![], true, 15.0).unwrap(); // R15 works on 60mm height, fails on 20mm height
        assert_eq!(app.project.parts[0].steps.len(), 2);
        let fillet_id = app.project.parts[0].steps[1].id().to_string();

        // Preview reports the downstream Fillet as failing.
        let prev = app.preview_delete_step(&box_id, &pp_id).unwrap();
        assert!(prev.replayed_ids.is_empty());
        assert_eq!(prev.failing_downstream.len(), 1);
        assert_eq!(prev.failing_downstream[0].id, fillet_id);

        // Strict delete_step still rejects without mutating.
        assert!(app.delete_step(&box_id, &pp_id).is_err());
        assert_eq!(app.project.parts[0].steps.len(), 2);

        // Smart delete removes PushPull + broken downstream Fillet in one undo step.
        let dropped = app.delete_step_smart(&box_id, &pp_id, true).unwrap();
        assert_eq!(dropped.len(), 1);
        assert_eq!(dropped[0].id, fillet_id);
        assert!(app.project.parts[0].steps.is_empty());
        let d_after = dto_of(&app, &box_id);
        assert!((d_after.bbox_max[2] - 20.0).abs() < 0.2);

        // One undo restores BOTH PushPull and Fillet.
        app.undo().unwrap();
        assert_eq!(app.project.parts[0].steps.len(), 2);
        let d_undo = dto_of(&app, &box_id);
        assert!((d_undo.bbox_max[2] - 60.0).abs() < 0.2);
    }

    #[test]
    fn text_labels_roundtrip_in_scene_meta_and_chipcad_json() {
        let mut app = AppState::new();
        app.set_scene_meta(serde_json::json!({
            "textLabelSettings": { "fontSize": 15, "arrow": "dot", "pin": "view" },
            "textLabels": [{
                "id": "tl_1",
                "text": "Start here\nsecond line",
                "kind": "face",
                "partId": "part_1",
                "faceIndex": 0,
                "anchor": [10.0, 20.0, 30.0],
                "textPos": [40.0, 20.0, 50.0],
                "leader": true,
                "arrow": "closed",
                "pin": "3d",
                "fontSize": 14
            }],
            "scenes": [{ "id": "sc_1", "name": "Front", "labels": false }]
        }));
        let dto = app.state_dto();
        let meta = dto.scene_meta.expect("scene_meta");
        assert_eq!(meta["textLabels"][0]["text"], "Start here\nsecond line");
        assert_eq!(meta["textLabelSettings"]["arrow"], "dot");
        assert_eq!(meta["scenes"][0]["labels"], false);

        let bytes = serde_json::to_vec(&app.project).unwrap();
        let loaded: Project = serde_json::from_slice(&bytes).unwrap();
        let loaded_meta = loaded.scene_meta.expect("loaded scene_meta");
        assert_eq!(loaded_meta["textLabels"][0]["kind"], "face");
        assert_eq!(loaded_meta["textLabels"][0]["leader"], true);
        assert_eq!(loaded_meta["scenes"][0]["name"], "Front");
    }

    #[test]
    fn text_labels_frontend_unit_tests() {
        let manifest = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let script = manifest.join("web/text-labels.test.mjs");
        assert!(script.is_file(), "missing {}", script.display());
        let node = std::process::Command::new("node").arg(&script).output();
        match node {
            Ok(out) => {
                let stdout = String::from_utf8_lossy(&out.stdout);
                let stderr = String::from_utf8_lossy(&out.stderr);
                assert!(out.status.success(), "node tests failed:\n{stdout}\n{stderr}");
                assert!(stdout.contains("text-labels tests passed"), "{stdout}");
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                // Node is present on GitHub-hosted Linux and Windows runners.
                // Skip only when a local environment has no node binary.
            }
            Err(err) => panic!("failed to launch node: {err}"),
        }
    }

    #[test]
    fn project_without_layers_still_loads() {
        let json = r#"{
            "name": "Legacy",
            "parts": [],
            "next_id": 1,
            "scene_meta": { "scenes": [{ "id": "sc_1", "name": "Front" }] }
        }"#;
        let proj: Project = serde_json::from_str(json).expect("legacy project JSON should load");
        assert_eq!(proj.name, "Legacy");
        assert!(proj.scene_meta.as_ref().unwrap().get("layers").is_none());
        let round = serde_json::to_value(&proj).unwrap();
        assert!(round.get("scene_meta").is_some());
    }

    #[test]
    fn transform_batch_moves_parts_under_one_undo() {
        let mut st = AppState::new_with_starter_box();
        let id = st.project.parts[0].id.clone();
        let before = st.undo_stack.len();
        let changed = st.transform_batch(&[id.clone()], 10.0, 0.0, 0.0, None, false).unwrap();
        assert!(changed.contains(&id));
        assert_eq!(st.undo_stack.len(), before + 1);
        let part = st.project.parts.iter().find(|p| p.id == id).unwrap();
        let moved = part.steps.iter().any(|op| matches!(op, PartOp::Transform { dx, .. } if (*dx - 10.0).abs() < 1e-6));
        assert!(moved, "batch move should record a 10 mm transform");
    }

    #[test]
    fn reference_import_and_move_collapse_to_one_history_row() {
        let mut st = AppState::new();
        st.push_undo();
        let mut ids = Vec::new();
        for i in 0..3 {
            let id = st.project.alloc_id("part");
            st.project.parts.push(Part {
                id: id.clone(),
                name: format!("Jaw {i}"),
                visible: true,
                color: "#cccccc".into(),
                material: None,
                history_enabled: true,
                is_reference: false,
                reference_source: None,
                reference_group: None,
                base: PartBase::Box { width: 10.0, depth: 10.0, height: 10.0, origin: [0.0; 3] },
                steps: Vec::new(),
                replica_group: None,
                replica_pose: None,
            });
            st.rebuild_part(&id).unwrap();
            st.record_history("import_step", "import", "Import clamp.step", serde_json::json!({ "filename": "clamp.step" }), Some(id.clone()), None, None);
            ids.push(id);
        }
        st.mark_imported_reference(&ids, Some("51755A11_Trigger-Action Bar Clamp-Spreader.step".into()));
        let import_rows: Vec<_> = st.project.history.iter().filter(|h| h.kind == "import" || h.tool.contains("import")).collect();
        assert_eq!(import_rows.len(), 1, "import history {:?}", st.project.history.iter().map(|h| h.label.clone()).collect::<Vec<_>>());
        assert!(import_rows[0].label.contains("REF"));
        assert!(import_rows[0].label.contains("3 subparts"));
        st.transform_batch(&ids, 5.0, 0.0, 0.0, None, false).unwrap();
        let move_rows: Vec<_> = st.project.history.iter().filter(|h| h.tool == "move").collect();
        assert_eq!(move_rows.len(), 1);
        assert!(move_rows[0].label.contains("REF"));
    }

    #[test]
    fn reference_flag_defaults_off_on_legacy_part() {
        let json = r##"{
            "id": "part_1",
            "name": "Clamp",
            "visible": true,
            "color": "#cccccc",
            "history_enabled": true,
            "base": { "kind": "box", "width": 10.0, "depth": 10.0, "height": 10.0, "origin": [0.0, 0.0, 0.0] },
            "steps": []
        }"##;
        let part: Part = serde_json::from_str(json).expect("legacy part");
        assert!(!part.is_reference);
        assert!(part.reference_source.is_none());
    }

    #[test]
    fn project_with_layers_round_trips_in_scene_meta() {
        let json = r##"{
            "name": "Layered",
            "parts": [],
            "next_id": 1,
            "scene_meta": {
                "layers": {
                    "items": [
                        { "id": "layer_default", "name": "Default", "color": "#94a3b8", "visible": true },
                        { "id": "ly_case", "name": "Casework", "color": "#4f86c6", "visible": false }
                    ],
                    "active": "ly_case",
                    "assign": { "parts": { "part_1": "ly_case" }, "subparts": {}, "faces": {} }
                },
                "scenes": [{
                    "id": "sc_1",
                    "name": "Case only",
                    "layers": { "layer_default": false, "ly_case": true }
                }]
            }
        }"##;
        let proj: Project = serde_json::from_str(json).expect("layered project JSON should load");
        let meta = proj.scene_meta.as_ref().unwrap();
        assert_eq!(meta["layers"]["active"], "ly_case");
        assert_eq!(meta["scenes"][0]["layers"]["ly_case"], true);
        let saved = serde_json::to_string(&proj).unwrap();
        let again: Project = serde_json::from_str(&saved).unwrap();
        assert_eq!(again.scene_meta.unwrap()["layers"]["items"][1]["name"], "Casework");
    }

    #[test]
    fn pick_geometry_node_tests() {
        let manifest = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let script = manifest.join("tests/pick.test.js");
        assert!(script.exists(), "tests/pick.test.js should exist");
        let node = std::process::Command::new("node")
            .args(["--test", "tests/pick.test.js", "tests/curve-edit.test.js"])
            .current_dir(&manifest)
            .output();
        match node {
            Ok(out) => {
                let stdout = String::from_utf8_lossy(&out.stdout);
                let stderr = String::from_utf8_lossy(&out.stderr);
                assert!(
                    out.status.success(),
                    "pick tests failed\nstdout:\n{stdout}\nstderr:\n{stderr}"
                );
            }
            Err(err) => panic!("node is required to run pick tests: {err}"),
        }
    }
}
