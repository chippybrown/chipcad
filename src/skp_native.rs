//! Native SketchUp (.skp) import via the MIT-licensed OpenSKP parser.
//!
//! Reads classic SketchUp 3–2020 streams and SketchUp 2021+ ZIP/`model.dat`
//! containers, then converts geometry to ChipCAD millimetres (Z-up). Nested
//! groups and components become Parts with Subparts; face materials become
//! part colours; SketchUp tags become layers.

use std::collections::{BTreeMap, HashSet};

use openskp::{
    compute_face_normal, parse_skp, triangulate_face_3d, Definition, EntityId, Face, Instance,
    ParseOptions, SkpModel,
};

use crate::mesh_io::{self, ImportedMesh};

const INCH_TO_MM: f64 = 25.4;
const MAX_DEPTH: usize = 64;
const IDENTITY_XF: [f64; 13] = [
    1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0,
];

#[derive(Debug, Clone)]
pub struct SkpSceneLayer {
    pub name: String,
    pub visible: bool,
    pub color: String,
}

#[derive(Debug, Clone)]
pub struct SkpSceneGroup {
    pub key: String,
    pub name: String,
    pub parent_key: Option<String>,
    pub layer: String,
    pub visible: bool,
}

#[derive(Debug, Clone)]
pub struct SkpScenePart {
    pub key: String,
    pub name: String,
    pub parent_key: Option<String>,
    pub mesh: ImportedMesh,
    pub color: String,
    #[allow(dead_code)]
    pub material_name: Option<String>,
    pub layer: String,
    pub visible: bool,
    pub image: bool,
    #[allow(dead_code)]
    pub face_count: usize,
    #[allow(dead_code)]
    pub triangle_count: usize,
}

#[derive(Debug, Clone)]
pub struct NativeSkpScene {
    pub version: String,
    pub format: String,
    pub parts: Vec<SkpScenePart>,
    pub groups: Vec<SkpSceneGroup>,
    pub layers: Vec<SkpSceneLayer>,
    pub face_count: usize,
    pub triangle_count: usize,
}

pub fn parse_native_skp(bytes: &[u8]) -> Result<NativeSkpScene, String> {
    if bytes.len() < 16 {
        return Err(friendly_error(
            bytes,
            "The file is too small to be a SketchUp model.",
        ));
    }
    if !looks_like_sketchup(bytes) {
        return Err(
            "This file is not a SketchUp (.skp) model. If it came from 3D Warehouse, download the .skp again, or export COLLADA (.dae), OBJ, or 3MF and import that instead."
                .into(),
        );
    }

    let model = parse_skp(bytes, &ParseOptions::default()).map_err(|e| {
        friendly_error(
            bytes,
            &format!("ChipCAD could not read the SketchUp geometry ({e})."),
        )
    })?;

    let mut builder = SceneBuilder::new(&model);
    builder.import_root()?;
    // Large classic files can lose the root placement list. Recover nested
    // component transforms from definitions that nothing else places, instead
    // of dumping every definition at the origin.
    if model.root().instances.is_empty() {
        builder.import_unreferenced_definitions()?;
    }
    if builder.parts.is_empty() {
        builder.import_unplaced_definitions()?;
    }
    let scene = builder.finish();
    drop(model);
    scene
}

/// Print the layer table and every definition, instance, group, and face.
/// Used by `chipcad --dump-skp <file>` and `CHIPCAD_SKP_DEBUG=1`.
pub fn dump_skp_layers(bytes: &[u8]) -> Result<String, String> {
    let model = parse_skp(bytes, &ParseOptions::default()).map_err(|e| e.to_string())?;
    let mut out = String::new();
    out.push_str(&format!("version {}\n", model.version));
    out.push_str("LAYER TABLE\n");
    for layer in &model.layers {
        out.push_str(&format!(
            "  name={:?} hidden={} color=#{:02x}{:02x}{:02x}\n",
            layer.name, layer.hidden, layer.color[0], layer.color[1], layer.color[2]
        ));
    }
    dump_definition(&model, model.root(), "ROOT", &mut out);
    let mut defs: Vec<_> = model.definitions.values().collect();
    defs.sort_by_key(|d| d.id);
    for def in defs {
        dump_definition(&model, def, "DEF", &mut out);
    }
    Ok(out)
}

fn dump_definition(model: &SkpModel, def: &Definition, kind: &str, out: &mut String) {
    out.push_str(&format!(
        "{kind} id={} name={:?} group={} image={} faces={} instances={}\n",
        def.id,
        def.name,
        def.is_group,
        def.is_image,
        def.faces.len(),
        def.instances.len()
    ));
    for face in def.faces.values() {
        let resolved = face
            .layer_id
            .and_then(|id| model.layer_by_id(id).map(|l| l.name.clone()))
            .unwrap_or_else(|| face.layer.clone());
        out.push_str(&format!(
            "  FACE id={} raw_layer={:?} layer_id={:?} resolved={:?} hidden={}\n",
            face.id, face.layer, face.layer_id, resolved, face.hidden
        ));
    }
    for inst in &def.instances {
        let resolved = resolve_layer_name(model, &inst.layer);
        out.push_str(&format!(
            "  {} id={:?} name={:?} ref={:?} raw_layer={:?} resolved={:?} hidden={} parent_def={}\n",
            if inst.is_group { "GROUP" } else { "INSTANCE" },
            inst.id,
            inst.name,
            inst.ref_idx,
            inst.layer,
            resolved,
            inst.hidden,
            def.id
        ));
    }
}

fn resolve_layer_name(model: &SkpModel, raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Ok(id) = trimmed.parse::<i64>() {
        if let Some(layer) = model.layer_by_id(id) {
            return layer.name.clone();
        }
    }
    if let Some(layer) = model.layers.iter().find(|l| l.name.eq_ignore_ascii_case(trimmed)) {
        return layer.name.clone();
    }
    trimmed.to_string()
}

pub fn peek_sketchup_version(bytes: &[u8]) -> Option<String> {
    let (_magic, version) = read_header_strings(bytes)?;
    Some(version)
}

fn looks_like_sketchup(bytes: &[u8]) -> bool {
    read_header_strings(bytes)
        .map(|(magic, _)| magic.contains("SketchUp"))
        .unwrap_or(false)
}

fn friendly_error(bytes: &[u8], detail: &str) -> String {
    let version = peek_sketchup_version(bytes)
        .map(|v| format!(" This file reports SketchUp {v}."))
        .unwrap_or_default();
    format!(
        "{detail}{version} Try opening the model in SketchUp and using File → Save As, then choose SketchUp 2017. You can also export COLLADA (.dae), OBJ, or 3MF and import that file instead."
    )
}

fn read_header_strings(bytes: &[u8]) -> Option<(String, String)> {
    let (magic, pos) = read_utf16_prefixed(bytes, 0)?;
    let (version, _) = read_utf16_prefixed(bytes, pos)?;
    Some((magic, version))
}

fn read_utf16_prefixed(bytes: &[u8], mut pos: usize) -> Option<(String, usize)> {
    if bytes.len() < pos + 4 {
        return None;
    }
    if bytes[pos] != 0xFF || bytes[pos + 1] != 0xFE || bytes[pos + 2] != 0xFF {
        return None;
    }
    pos += 3;
    let len_b = *bytes.get(pos)?;
    pos += 1;
    let char_count = if len_b == 0xFF {
        let lo = *bytes.get(pos)? as usize;
        let hi = *bytes.get(pos + 1)? as usize;
        pos += 2;
        lo | (hi << 8)
    } else {
        len_b as usize
    };
    let end = pos.checked_add(char_count.checked_mul(2)?)?;
    if end > bytes.len() {
        return None;
    }
    let u16s: Vec<u16> = bytes[pos..end]
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    Some((String::from_utf16(&u16s).ok()?, end))
}

struct SceneBuilder<'a> {
    model: &'a SkpModel,
    parts: Vec<SkpScenePart>,
    groups: Vec<SkpSceneGroup>,
    next_key: usize,
    face_count: usize,
    triangle_count: usize,
}

impl<'a> SceneBuilder<'a> {
    fn new(model: &'a SkpModel) -> Self {
        Self {
            model,
            parts: Vec::new(),
            groups: Vec::new(),
            next_key: 1,
            face_count: 0,
            triangle_count: 0,
        }
    }

    fn alloc_key(&mut self, prefix: &str) -> String {
        let key = format!("{prefix}{}", self.next_key);
        self.next_key += 1;
        key
    }

    fn import_root(&mut self) -> Result<(), String> {
        let root = self.model.root();
        let default_layer = self.default_layer_name();
        self.emit_definition_faces(
            root,
            &IDENTITY_XF,
            None,
            None,
            &default_layer,
            true,
            "Model",
        )?;
        let mut visiting = HashSet::new();
        for inst in &root.instances {
            self.import_instance(inst, &IDENTITY_XF, None, None, &default_layer, true, 0, &mut visiting)?;
        }
        Ok(())
    }

    fn import_unplaced_definitions(&mut self) -> Result<(), String> {
        let default_layer = self.default_layer_name();
        let ids: Vec<EntityId> = self.model.definitions.keys().copied().collect();
        for id in ids {
            let Some(def) = self.model.definitions.get(&id) else { continue };
            if def.faces.is_empty() {
                continue;
            }
            let name = if def.name.trim().is_empty() { "Component".to_string() } else { def.name.clone() };
            self.emit_definition_faces(def, &IDENTITY_XF, None, None, &default_layer, true, &name)?;
        }
        Ok(())
    }

    /// When the root placement list is empty, place every definition that no
    /// other definition instances. Nested instances keep their transforms.
    fn import_unreferenced_definitions(&mut self) -> Result<(), String> {
        let mut referenced = HashSet::new();
        for def in self.model.definitions.values() {
            for inst in &def.instances {
                if let Some(id) = self.resolve_definition_id(inst) {
                    referenced.insert(id);
                }
            }
        }
        let default_layer = self.default_layer_name();
        let ids: Vec<EntityId> = self.model.definitions.keys().copied().collect();
        let mut visiting = HashSet::new();
        for id in ids {
            if referenced.contains(&id) {
                continue;
            }
            let Some(def) = self.model.definitions.get(&id) else { continue };
            if def.faces.is_empty() && def.instances.is_empty() {
                continue;
            }
            let name = if def.name.trim().is_empty() {
                "Component".to_string()
            } else {
                def.name.clone()
            };
            let fake = Instance {
                name: name.clone(),
                ref_idx: Some(id),
                guid: def.guid.clone(),
                matrix: IDENTITY_XF.to_vec(),
                layer: String::new(),
                hidden: false,
                ..Instance::default()
            };
            self.import_instance(
                &fake,
                &IDENTITY_XF,
                None,
                None,
                &default_layer,
                true,
                0,
                &mut visiting,
            )?;
        }
        Ok(())
    }

    fn resolve_definition_id(&self, inst: &Instance) -> Option<EntityId> {
        if let Some(id) = inst.ref_idx {
            if self.model.definitions.contains_key(&id) {
                return Some(id);
            }
        }
        if !inst.guid.trim().is_empty() {
            if let Some(def) = self
                .model
                .definitions
                .values()
                .find(|d| d.guid == inst.guid)
            {
                return Some(def.id);
            }
        }
        None
    }

    fn import_instance(
        &mut self,
        inst: &Instance,
        parent_xf: &[f64],
        parent_key: Option<String>,
        inherited_material: Option<EntityId>,
        inherited_layer: &str,
        parent_visible: bool,
        depth: usize,
        visiting: &mut HashSet<EntityId>,
    ) -> Result<(), String> {
        if depth > MAX_DEPTH {
            return Err("This SketchUp model nests groups/components too deeply to import.".into());
        }
        let Some(def_id) = self.resolve_definition_id(inst) else {
            return Ok(());
        };
        if !visiting.insert(def_id) {
            return Ok(());
        }
        let Some(def) = self.model.definitions.get(&def_id) else {
            visiting.remove(&def_id);
            return Ok(());
        };

        let xf = multiply_matrices(parent_xf, &inst.matrix);
        let layer = self.instance_layer(inst, inherited_layer);
        // Keep the part itself visible. Hidden SketchUp tags are applied through the Layers panel.
        let visible = parent_visible && !inst.hidden;
        let material = inst.material_id.or(inherited_material);
        let name = instance_display_name(inst, def);

        let face_buckets = self.bucket_faces(def, material, &layer);
        let has_faces = !face_buckets.is_empty();
        let has_children = !def.instances.is_empty();

        if has_faces && !has_children && face_buckets.len() == 1 {
            let bucket = &face_buckets[0];
            self.emit_mesh_part(
                name,
                parent_key,
                def,
                bucket,
                &xf,
                visible,
            )?;
        } else if has_faces || has_children {
            let group_key = self.alloc_key("g");
            self.groups.push(SkpSceneGroup {
                key: group_key.clone(),
                name: name.clone(),
                parent_key: parent_key.clone(),
                layer: layer.clone(),
                visible,
            });
            for bucket in &face_buckets {
                let part_name = if face_buckets.len() == 1 {
                    format!("{name} faces")
                } else {
                    format!("{name} · {}", bucket.label)
                };
                self.emit_mesh_part(
                    part_name,
                    Some(group_key.clone()),
                    def,
                    bucket,
                    &xf,
                    visible,
                )?;
            }
            for child in &def.instances {
                self.import_instance(
                    child,
                    &xf,
                    Some(group_key.clone()),
                    material,
                    &layer,
                    visible,
                    depth + 1,
                    visiting,
                )?;
            }
        }

        visiting.remove(&def_id);
        Ok(())
    }

    fn emit_definition_faces(
        &mut self,
        def: &Definition,
        xf: &[f64],
        parent_key: Option<String>,
        inherited_material: Option<EntityId>,
        inherited_layer: &str,
        visible: bool,
        fallback_name: &str,
    ) -> Result<(), String> {
        let buckets = self.bucket_faces(def, inherited_material, inherited_layer);
        for bucket in &buckets {
            let name = if buckets.len() == 1 {
                fallback_name.to_string()
            } else {
                format!("{fallback_name} · {}", bucket.label)
            };
            self.emit_mesh_part(
                name,
                parent_key.clone(),
                def,
                bucket,
                xf,
                visible,
            )?;
        }
        Ok(())
    }

    fn emit_mesh_part(
        &mut self,
        name: String,
        parent_key: Option<String>,
        def: &Definition,
        bucket: &FaceBucket,
        xf: &[f64],
        visible: bool,
    ) -> Result<(), String> {
        let mut positions = Vec::new();
        let mut normals = Vec::new();
        let mut indices = Vec::new();
        let mut face_count = 0usize;

        for face in &bucket.faces {
            if face.hidden {
                continue;
            }
            let loops = face_vertex_loops(def, face);
            if loops.is_empty() || loops[0].len() < 3 {
                continue;
            }
            let outer_pts: Vec<[f64; 3]> = loops[0]
                .iter()
                .filter_map(|id| def.vertices.get(id).map(|v| [v.x, v.y, v.z]))
                .collect();
            let normal = face
                .normal
                .or_else(|| compute_face_normal(&outer_pts))
                .unwrap_or([0.0, 0.0, 1.0]);
            let tris = triangulate_face_3d(&def.vertices, &loops, normal);
            if tris.is_empty() {
                continue;
            }
            face_count += 1;
            for [ia, ib, ic] in tris {
                let (Some(va), Some(vb), Some(vc)) = (
                    def.vertices.get(&ia),
                    def.vertices.get(&ib),
                    def.vertices.get(&ic),
                ) else {
                    continue;
                };
                let p0 = world_mm(xf, [va.x, va.y, va.z]);
                let p1 = world_mm(xf, [vb.x, vb.y, vb.z]);
                let p2 = world_mm(xf, [vc.x, vc.y, vc.z]);
                push_tri(&mut positions, &mut normals, &mut indices, p0, p1, p2);
            }
        }

        if indices.len() < 3 {
            return Ok(());
        }
        let triangle_count = indices.len() / 3;
        let mesh = mesh_io::finalize_mesh(positions, normals, indices)?;
        self.face_count += face_count;
        self.triangle_count += triangle_count;
        let key = self.alloc_key("p");
        self.parts.push(SkpScenePart {
            key,
            name,
            parent_key,
            mesh,
            color: bucket.color.clone(),
            material_name: bucket.material_name.clone(),
            layer: bucket.layer.clone(),
            visible,
            image: def.is_image,
            face_count,
            triangle_count,
        });
        Ok(())
    }

    fn bucket_faces(
        &self,
        def: &Definition,
        inherited_material: Option<EntityId>,
        inherited_layer: &str,
    ) -> Vec<FaceBucket> {
        let mut buckets: BTreeMap<(String, String, Option<String>), FaceBucket> = BTreeMap::new();
        for face in def.faces.values() {
            if face.hidden {
                continue;
            }
            let layer = self.face_layer(face, inherited_layer);
            let (color, material_name) = self.face_color(face, inherited_material, &layer);
            let key = (layer.clone(), color.clone(), material_name.clone());
            buckets
                .entry(key)
                .or_insert_with(|| FaceBucket {
                    label: material_name
                        .clone()
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| layer.clone()),
                    layer,
                    color,
                    material_name,
                    faces: Vec::new(),
                })
                .faces
                .push(face.clone());
        }
        buckets.into_values().collect()
    }

    fn face_layer(&self, face: &Face, inherited_layer: &str) -> String {
        // SketchUp Layer0 / Untagged means the face follows its component or group tag.
        let face_name = resolve_layer_name(self.model, &face.layer);
        if !is_default_tag(&face_name) {
            return face_name;
        }
        if let Some(id) = face.layer_id {
            if let Some(layer) = self.model.layer_by_id(id) {
                if !is_default_tag(&layer.name) {
                    return layer.name.clone();
                }
            }
        }
        if !is_default_tag(inherited_layer) {
            inherited_layer.to_string()
        } else {
            self.default_layer_name()
        }
    }

    fn instance_layer(&self, inst: &Instance, inherited_layer: &str) -> String {
        let own = resolve_layer_name(self.model, &inst.layer);
        if !is_default_tag(&own) {
            own
        } else if !is_default_tag(inherited_layer) {
            inherited_layer.to_string()
        } else {
            self.default_layer_name()
        }
    }

    fn face_color(
        &self,
        face: &Face,
        inherited_material: Option<EntityId>,
        layer: &str,
    ) -> (String, Option<String>) {
        if self.model.color_by_tag {
            if let Some(layer_info) = self.model.layers.iter().find(|l| l.name == layer) {
                return (rgb_hex(layer_info.color), None);
            }
        }
        let mat_id = face.material_id.or(inherited_material);
        if let Some(id) = mat_id {
            if let Some(mat) = self.model.material_by_id(id) {
                return (rgba_hex(mat.color), Some(mat.name.clone()));
            }
        }
        if let Some(front) = self.model.face_front_color {
            return (rgb_hex(front), None);
        }
        ("#d6d3c9".into(), None)
    }

    fn default_layer_name(&self) -> String {
        self.model
            .layers
            .first()
            .map(|l| l.name.clone())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Layer0".into())
    }

    fn layer_visible(&self, name: &str) -> bool {
        self.model
            .layers
            .iter()
            .find(|l| l.name == name)
            .map(|l| !l.hidden)
            .unwrap_or(true)
    }

    fn finish(self) -> Result<NativeSkpScene, String> {
        if self.parts.is_empty() {
            return Err(
                "The SketchUp file opened, but it contained no faces ChipCAD could turn into parts. If the model is only construction lines or images, export COLLADA (.dae), OBJ, or 3MF from SketchUp and import that instead."
                    .into(),
            );
        }
        let format = "skp".to_string();
        let layers = self
            .model
            .layers
            .iter()
            .map(|l| SkpSceneLayer {
                name: l.name.clone(),
                visible: !l.hidden,
                color: rgb_hex(l.color),
            })
            .collect();
        Ok(NativeSkpScene {
            version: self.model.version.clone(),
            format,
            parts: self.parts,
            groups: self.groups,
            layers,
            face_count: self.face_count,
            triangle_count: self.triangle_count,
        })
    }
}

struct FaceBucket {
    label: String,
    layer: String,
    color: String,
    material_name: Option<String>,
    faces: Vec<Face>,
}

fn is_default_tag(name: &str) -> bool {
    let key = name.trim().to_ascii_lowercase();
    key.is_empty() || key == "layer0" || key == "layer 0" || key == "untagged" || key == "default"
}

fn instance_display_name(inst: &Instance, def: &Definition) -> String {
    if !inst.name.trim().is_empty() {
        inst.name.trim().to_string()
    } else if !def.name.trim().is_empty() && def.name != "ROOT_MODEL" {
        def.name.trim().to_string()
    } else if inst.is_group || def.is_group {
        "Group".into()
    } else {
        "Component".into()
    }
}

fn face_vertex_loops(def: &Definition, face: &Face) -> Vec<Vec<EntityId>> {
    let mut loops = Vec::new();
    for loop_edges in &face.loops {
        let mut ids = Vec::with_capacity(loop_edges.len());
        for co in loop_edges {
            let Some(edge) = def.edges.get(&co.edge_id) else {
                continue;
            };
            let vid = if co.orientation >= 0 {
                edge.v1_id
            } else {
                edge.v2_id
            };
            if def.vertices.contains_key(&vid) {
                ids.push(vid);
            }
        }
        if ids.len() >= 3 {
            loops.push(ids);
        }
    }
    loops
}

fn world_mm(xf: &[f64], p: [f64; 3]) -> [f32; 3] {
    let w = transform_point(xf, p);
    [
        (w[0] * INCH_TO_MM) as f32,
        (w[1] * INCH_TO_MM) as f32,
        (w[2] * INCH_TO_MM) as f32,
    ]
}

fn fold_scale(m: &[f64]) -> [f64; 13] {
    let mut o = IDENTITY_XF;
    if m.len() >= 13 && m[12] != 1.0 {
        for i in 0..12 {
            o[i] = m[i] * m[12];
        }
        o[12] = 1.0;
    } else {
        for i in 0..m.len().min(13) {
            o[i] = m[i];
        }
        if m.len() < 13 {
            o[12] = 1.0;
        }
    }
    o
}

fn transform_point(matrix: &[f64], p: [f64; 3]) -> [f64; 3] {
    if matrix.len() < 12 {
        return p;
    }
    let m = fold_scale(matrix);
    [
        m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[9],
        m[3] * p[0] + m[4] * p[1] + m[5] * p[2] + m[10],
        m[6] * p[0] + m[7] * p[1] + m[8] * p[2] + m[11],
    ]
}

fn multiply_matrices(a: &[f64], b: &[f64]) -> Vec<f64> {
    if a.is_empty() {
        return fold_scale(b).to_vec();
    }
    if b.is_empty() {
        return fold_scale(a).to_vec();
    }
    let p = fold_scale(a);
    let c = fold_scale(b);
    let mut o = vec![0.0; 13];
    for r in 0..3 {
        for q in 0..3 {
            o[r * 3 + q] = p[r * 3] * c[q] + p[r * 3 + 1] * c[3 + q] + p[r * 3 + 2] * c[6 + q];
        }
    }
    for r in 0..3 {
        o[9 + r] = p[r * 3] * c[9] + p[r * 3 + 1] * c[10] + p[r * 3 + 2] * c[11] + p[9 + r];
    }
    o[12] = 1.0;
    o
}

fn rgb_hex(c: [u8; 3]) -> String {
    format!("#{:02x}{:02x}{:02x}", c[0], c[1], c[2])
}

fn rgba_hex(c: [u8; 4]) -> String {
    format!("#{:02x}{:02x}{:02x}", c[0], c[1], c[2])
}

fn push_tri(
    positions: &mut Vec<f32>,
    normals: &mut Vec<f32>,
    indices: &mut Vec<u32>,
    p0: [f32; 3],
    p1: [f32; 3],
    p2: [f32; 3],
) {
    let n = compute_tri_normal(p0, p1, p2);
    let base = (positions.len() / 3) as u32;
    positions.extend_from_slice(&p0);
    positions.extend_from_slice(&p1);
    positions.extend_from_slice(&p2);
    normals.extend_from_slice(&n);
    normals.extend_from_slice(&n);
    normals.extend_from_slice(&n);
    indices.push(base);
    indices.push(base + 1);
    indices.push(base + 2);
}

fn compute_tri_normal(a: [f32; 3], b: [f32; 3], c: [f32; 3]) -> [f32; 3] {
    let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let nx = ab[1] * ac[2] - ab[2] * ac[1];
    let ny = ab[2] * ac[0] - ab[0] * ac[2];
    let nz = ab[0] * ac[1] - ab[1] * ac[0];
    let len = (nx * nx + ny * ny + nz * nz).sqrt();
    if len > 1e-8 {
        [nx / len, ny / len, nz / len]
    } else {
        [0.0, 0.0, 1.0]
    }
}
