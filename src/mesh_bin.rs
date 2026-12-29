//! Compact binary mesh storage, import optimization, and project pack/unpack.
//!
//! Runtime geometry stays as `f32`/`u32` arrays. Disk projects and the
//! `/api/scene.bin` / `/api/part/:id/mesh.bin` endpoints use a packed
//! little-endian buffer so large Reference Parts are not rewritten as JSON
//! number lists on every save or scene round-trip.

use base64::Engine as _;
use serde::{Deserialize, Serialize};

use crate::model::{MeshDto, PartBase, Project};

pub const MESH_MAGIC: &[u8; 4] = b"CHMB";
pub const SCENE_MAGIC: &[u8; 4] = b"CHSC";
pub const MESH_VERSION: u32 = 1;

#[derive(Clone, Debug, Default)]
pub struct PackedMesh {
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub indices: Vec<u32>,
    pub tri_faces: Vec<u32>,
    pub edges: Vec<f32>,
}

fn write_u32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn read_u32(bytes: &[u8], off: &mut usize) -> Result<u32, String> {
    if *off + 4 > bytes.len() {
        return Err("Truncated binary mesh".into());
    }
    let v = u32::from_le_bytes(bytes[*off..*off + 4].try_into().unwrap());
    *off += 4;
    Ok(v)
}

fn write_f32s(out: &mut Vec<u8>, vals: &[f32]) {
    write_u32(out, vals.len() as u32);
    for v in vals {
        out.extend_from_slice(&v.to_le_bytes());
    }
}

fn write_u32s(out: &mut Vec<u8>, vals: &[u32]) {
    write_u32(out, vals.len() as u32);
    for v in vals {
        out.extend_from_slice(&v.to_le_bytes());
    }
}

fn read_f32s(bytes: &[u8], off: &mut usize) -> Result<Vec<f32>, String> {
    let n = read_u32(bytes, off)? as usize;
    let need = n.saturating_mul(4);
    if *off + need > bytes.len() {
        return Err("Truncated binary mesh floats".into());
    }
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let s = *off + i * 4;
        out.push(f32::from_le_bytes(bytes[s..s + 4].try_into().unwrap()));
    }
    *off += need;
    Ok(out)
}

fn read_u32s(bytes: &[u8], off: &mut usize) -> Result<Vec<u32>, String> {
    let n = read_u32(bytes, off)? as usize;
    let need = n.saturating_mul(4);
    if *off + need > bytes.len() {
        return Err("Truncated binary mesh indices".into());
    }
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let s = *off + i * 4;
        out.push(u32::from_le_bytes(bytes[s..s + 4].try_into().unwrap()));
    }
    *off += need;
    Ok(out)
}

pub fn pack_mesh(mesh: &PackedMesh) -> Vec<u8> {
    let mut out = Vec::with_capacity(
        24 + (mesh.positions.len() + mesh.normals.len() + mesh.edges.len() + mesh.indices.len() + mesh.tri_faces.len()) * 4,
    );
    out.extend_from_slice(MESH_MAGIC);
    write_u32(&mut out, MESH_VERSION);
    write_f32s(&mut out, &mesh.positions);
    write_f32s(&mut out, &mesh.normals);
    write_u32s(&mut out, &mesh.indices);
    write_u32s(&mut out, &mesh.tri_faces);
    write_f32s(&mut out, &mesh.edges);
    out
}

pub fn unpack_mesh(bytes: &[u8]) -> Result<PackedMesh, String> {
    if bytes.len() < 8 || &bytes[0..4] != MESH_MAGIC {
        return Err("Not a ChipCAD binary mesh".into());
    }
    let mut off = 4;
    let ver = read_u32(bytes, &mut off)?;
    if ver != MESH_VERSION {
        return Err(format!("Unsupported binary mesh version {ver}"));
    }
    Ok(PackedMesh {
        positions: read_f32s(bytes, &mut off)?,
        normals: read_f32s(bytes, &mut off)?,
        indices: read_u32s(bytes, &mut off)?,
        tri_faces: read_u32s(bytes, &mut off)?,
        edges: read_f32s(bytes, &mut off)?,
    })
}

pub fn pack_mesh_b64(mesh: &PackedMesh) -> String {
    base64::engine::general_purpose::STANDARD.encode(pack_mesh(mesh))
}

pub fn unpack_mesh_b64(text: &str) -> Result<PackedMesh, String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(text.trim())
        .map_err(|e| format!("Invalid mesh_bin base64: {e}"))?;
    unpack_mesh(&bytes)
}

pub fn packed_from_dto(mesh: &MeshDto) -> PackedMesh {
    PackedMesh {
        positions: mesh.positions.clone(),
        normals: mesh.normals.clone(),
        indices: mesh.indices.clone(),
        tri_faces: mesh.tri_faces.clone(),
        edges: mesh.edges.clone(),
    }
}

pub fn packed_from_base(positions: &[f32], normals: &[f32], indices: &[u32]) -> PackedMesh {
    PackedMesh {
        positions: positions.to_vec(),
        normals: normals.to_vec(),
        indices: indices.to_vec(),
        tri_faces: Vec::new(),
        edges: Vec::new(),
    }
}

/// Pack every visible evaluated mesh into one scene blob.
pub fn pack_scene(parts: &[(String, MeshDto)]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(SCENE_MAGIC);
    write_u32(&mut out, MESH_VERSION);
    write_u32(&mut out, parts.len() as u32);
    for (id, mesh) in parts {
        let id_bytes = id.as_bytes();
        write_u32(&mut out, id_bytes.len() as u32);
        out.extend_from_slice(id_bytes);
        let blob = pack_mesh(&packed_from_dto(mesh));
        write_u32(&mut out, blob.len() as u32);
        out.extend_from_slice(&blob);
    }
    out
}

#[allow(dead_code)]
pub fn unpack_scene(bytes: &[u8]) -> Result<Vec<(String, PackedMesh)>, String> {
    if bytes.len() < 12 || &bytes[0..4] != SCENE_MAGIC {
        return Err("Not a ChipCAD scene binary".into());
    }
    let mut off = 4;
    let ver = read_u32(bytes, &mut off)?;
    if ver != MESH_VERSION {
        return Err(format!("Unsupported scene binary version {ver}"));
    }
    let n = read_u32(bytes, &mut off)? as usize;
    let mut out = Vec::with_capacity(n);
    for _ in 0..n {
        let id_len = read_u32(bytes, &mut off)? as usize;
        if off + id_len > bytes.len() {
            return Err("Truncated scene part id".into());
        }
        let id = String::from_utf8(bytes[off..off + id_len].to_vec()).map_err(|_| "Invalid scene part id")?;
        off += id_len;
        let blob_len = read_u32(bytes, &mut off)? as usize;
        if off + blob_len > bytes.len() {
            return Err("Truncated scene mesh blob".into());
        }
        let mesh = unpack_mesh(&bytes[off..off + blob_len])?;
        off += blob_len;
        out.push((id, mesh));
    }
    Ok(out)
}

fn weld_key(x: f32, y: f32, z: f32, tol: f32) -> (i32, i32, i32) {
    let s = 1.0 / tol.max(1e-6);
    ((x * s).round() as i32, (y * s).round() as i32, (z * s).round() as i32)
}

/// Deduplicate vertices and drop degenerate triangles.
pub fn dedup_mesh(positions: &mut Vec<f32>, normals: &mut Vec<f32>, indices: &mut Vec<u32>) {
    if positions.len() < 9 || indices.len() < 3 {
        return;
    }
    let tol = 1e-4_f32;
    let mut map = std::collections::HashMap::<(i32, i32, i32), u32>::new();
    let mut new_pos = Vec::new();
    let mut new_nrm = Vec::new();
    let mut remap = vec![0u32; positions.len() / 3];
    let has_n = normals.len() == positions.len();
    for i in 0..positions.len() / 3 {
        let x = positions[i * 3];
        let y = positions[i * 3 + 1];
        let z = positions[i * 3 + 2];
        let key = weld_key(x, y, z, tol);
        let idx = if let Some(&existing) = map.get(&key) {
            existing
        } else {
            let next = (new_pos.len() / 3) as u32;
            map.insert(key, next);
            new_pos.extend_from_slice(&[x, y, z]);
            if has_n {
                new_nrm.extend_from_slice(&normals[i * 3..i * 3 + 3]);
            }
            next
        };
        remap[i] = idx;
    }
    let mut new_idx = Vec::with_capacity(indices.len());
    for tri in indices.chunks_exact(3) {
        let a = remap.get(tri[0] as usize).copied().unwrap_or(tri[0]);
        let b = remap.get(tri[1] as usize).copied().unwrap_or(tri[1]);
        let c = remap.get(tri[2] as usize).copied().unwrap_or(tri[2]);
        if a == b || b == c || c == a {
            continue;
        }
        new_idx.extend_from_slice(&[a, b, c]);
    }
    *positions = new_pos;
    if has_n {
        *normals = new_nrm;
    }
    *indices = new_idx;
}

/// Light vertex-cluster simplify for over-tessellated imported Reference Parts.
/// Sharp silhouette is kept by using a small cluster size relative to the bbox.
pub fn simplify_overkill(positions: &mut Vec<f32>, normals: &mut Vec<f32>, indices: &mut Vec<u32>, max_tris: usize) {
    let tris = indices.len() / 3;
    if tris <= max_tris || positions.len() < 9 {
        return;
    }
    let mut min = [f32::MAX; 3];
    let mut max = [f32::MIN; 3];
    for i in 0..positions.len() / 3 {
        for k in 0..3 {
            min[k] = min[k].min(positions[i * 3 + k]);
            max[k] = max[k].max(positions[i * 3 + k]);
        }
    }
    let diag = ((max[0] - min[0]).powi(2) + (max[1] - min[1]).powi(2) + (max[2] - min[2]).powi(2)).sqrt().max(1.0);
    // Cluster size grows until the triangle budget is met, but stays small vs the part.
    let mut cell = (diag * 0.002).clamp(0.02, 0.8);
    for _ in 0..8 {
        let mut clustered_pos = positions.clone();
        let mut clustered_nrm = normals.clone();
        let mut clustered_idx = indices.clone();
        cluster_vertices(&mut clustered_pos, &mut clustered_nrm, &mut clustered_idx, cell);
        if clustered_idx.len() / 3 <= max_tris || cell > diag * 0.02 {
            *positions = clustered_pos;
            *normals = clustered_nrm;
            *indices = clustered_idx;
            return;
        }
        cell *= 1.45;
    }
}

fn cluster_vertices(positions: &mut Vec<f32>, normals: &mut Vec<f32>, indices: &mut Vec<u32>, cell: f32) {
    if positions.len() < 9 {
        return;
    }
    let mut map = std::collections::HashMap::<(i32, i32, i32), u32>::new();
    let mut new_pos = Vec::new();
    let mut new_nrm = Vec::new();
    let mut remap = vec![0u32; positions.len() / 3];
    let has_n = normals.len() == positions.len();
    let inv = 1.0 / cell.max(1e-4);
    for i in 0..positions.len() / 3 {
        let x = positions[i * 3];
        let y = positions[i * 3 + 1];
        let z = positions[i * 3 + 2];
        let key = ((x * inv).floor() as i32, (y * inv).floor() as i32, (z * inv).floor() as i32);
        let idx = if let Some(&existing) = map.get(&key) {
            existing
        } else {
            let next = (new_pos.len() / 3) as u32;
            map.insert(key, next);
            new_pos.extend_from_slice(&[x, y, z]);
            if has_n {
                new_nrm.extend_from_slice(&normals[i * 3..i * 3 + 3]);
            }
            next
        };
        remap[i] = idx;
    }
    let mut new_idx = Vec::new();
    for tri in indices.chunks_exact(3) {
        let a = remap.get(tri[0] as usize).copied().unwrap_or(tri[0]);
        let b = remap.get(tri[1] as usize).copied().unwrap_or(tri[1]);
        let c = remap.get(tri[2] as usize).copied().unwrap_or(tri[2]);
        if a == b || b == c || c == a {
            continue;
        }
        new_idx.extend_from_slice(&[a, b, c]);
    }
    if new_idx.len() >= 3 {
        *positions = new_pos;
        if has_n {
            *normals = new_nrm;
        }
        *indices = new_idx;
    }
}

/// Optimize an imported mesh once: weld, then lightly simplify huge triangle soups.
pub fn optimize_imported_mesh(positions: &mut Vec<f32>, normals: &mut Vec<f32>, indices: &mut Vec<u32>) {
    dedup_mesh(positions, normals, indices);
    let tris = indices.len() / 3;
    if tris > 80_000 {
        simplify_overkill(positions, normals, indices, 60_000);
        dedup_mesh(positions, normals, indices);
    }
}

pub fn hydrate_project(project: &mut Project) -> Result<(), String> {
    for part in &mut project.parts {
        if let PartBase::Mesh { positions, normals, indices, mesh_bin, .. } = &mut part.base {
            if positions.is_empty() {
                if let Some(bin) = mesh_bin.as_deref() {
                    let packed = unpack_mesh_b64(bin)?;
                    *positions = packed.positions;
                    *normals = packed.normals;
                    *indices = packed.indices;
                }
            }
        }
    }
    Ok(())
}

pub fn pack_project_for_save(project: &Project) -> Project {
    let mut packed = project.clone();
    for part in &mut packed.parts {
        if let PartBase::Mesh { positions, normals, indices, mesh_bin, .. } = &mut part.base {
            if !positions.is_empty() {
                *mesh_bin = Some(pack_mesh_b64(&packed_from_base(positions, normals, indices)));
                positions.clear();
                normals.clear();
                indices.clear();
            }
        }
    }
    packed
}

pub fn project_to_save_bytes(project: &Project) -> Vec<u8> {
    serde_json::to_vec_pretty(&pack_project_for_save(project)).unwrap_or_else(|_| b"{}".to_vec())
}

pub fn parse_project_json(bytes: &[u8]) -> Result<Project, String> {
    let mut project: Project = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    hydrate_project(&mut project)?;
    Ok(project)
}

#[allow(dead_code)]
#[derive(Serialize, Deserialize)]
pub struct TransformDelta {
    pub ids: Vec<String>,
    pub dx: f64,
    pub dy: f64,
    pub dz: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rotate: Option<crate::model::RotateSpec>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mesh_round_trip_preserves_buffers() {
        let mesh = PackedMesh {
            positions: vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0],
            normals: vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0],
            indices: vec![0, 1, 2],
            tri_faces: vec![0],
            edges: vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0],
        };
        let packed = pack_mesh(&mesh);
        assert!(packed.starts_with(MESH_MAGIC));
        let back = unpack_mesh(&packed).unwrap();
        assert_eq!(back.positions, mesh.positions);
        assert_eq!(back.indices, mesh.indices);
        assert_eq!(back.edges, mesh.edges);
    }

    #[test]
    fn scene_round_trip_keeps_part_ids() {
        let mesh = MeshDto {
            positions: vec![0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 2.0, 0.0],
            normals: vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0],
            indices: vec![0, 1, 2],
            tri_faces: vec![0],
            edges: vec![],
            groups: vec![],
            mesh_bin: None,
        };
        let blob = pack_scene(&[("part_1".into(), mesh)]);
        let back = unpack_scene(&blob).unwrap();
        assert_eq!(back.len(), 1);
        assert_eq!(back[0].0, "part_1");
        assert_eq!(back[0].1.indices, vec![0, 1, 2]);
    }

    #[test]
    fn dedup_collapses_repeated_triangle_vertices() {
        let mut positions = vec![
            0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0,
            0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0,
        ];
        let mut normals = vec![0.0; 18];
        let mut indices = vec![0, 1, 2, 3, 4, 5];
        dedup_mesh(&mut positions, &mut normals, &mut indices);
        assert_eq!(positions.len() / 3, 3);
        assert_eq!(indices.len() / 3, 2);
    }

    #[test]
    fn legacy_json_mesh_still_loads_and_save_packs_bin() {
        let json = r##"{
            "name": "Legacy",
            "next_id": 2,
            "parts": [{
                "id": "part_1",
                "name": "Plate",
                "visible": true,
                "color": "#cccccc",
                "history_enabled": true,
                "base": {
                    "kind": "mesh",
                    "positions": [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0],
                    "normals": [0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0],
                    "indices": [0, 1, 2],
                    "source_name": "plate.stl"
                },
                "steps": []
            }],
            "history": [],
            "sketches": []
        }"##;
        let mut project = parse_project_json(json.as_bytes()).unwrap();
        match &project.parts[0].base {
            PartBase::Mesh { positions, .. } => assert_eq!(positions.len(), 9),
            _ => panic!("expected mesh"),
        }
        let saved = pack_project_for_save(&project);
        match &saved.parts[0].base {
            PartBase::Mesh { positions, mesh_bin, .. } => {
                assert!(positions.is_empty());
                assert!(mesh_bin.as_ref().unwrap().len() > 8);
            }
            _ => panic!("expected mesh"),
        }
        hydrate_project(&mut project).unwrap();
        let reopened = parse_project_json(&project_to_save_bytes(&project)).unwrap();
        match &reopened.parts[0].base {
            PartBase::Mesh { indices, .. } => assert_eq!(indices, &vec![0, 1, 2]),
            _ => panic!("expected mesh"),
        }
    }
}
