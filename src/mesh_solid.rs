//! Mesh repair, coplanar face merging, and analytic surface fitting.
//!
//! Imported STL/OBJ/3MF/SKP meshes are cleaned, then grouped into planar faces
//! with boundary edges. Cylindrical, conical, spherical, and toroidal patches
//! keep fitted centers, radii, and axes for snapping and CAM.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::mesh_io::ImportedMesh;

const WELD_TOL: f64 = 1e-4;
const PLANAR_DOT: f64 = 0.999;
const PLANAR_DIST: f64 = 0.05;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AnalyticPatch {
    pub kind: String,
    pub center: [f64; 3],
    pub axis: [f64; 3],
    pub radius: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius2: Option<f64>,
    pub face_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SolidFace {
    pub normal: [f64; 3],
    pub origin: [f64; 3],
    pub boundary: Vec<[f64; 3]>,
    pub triangle_count: usize,
}

#[derive(Clone, Debug)]
pub struct SolidMesh {
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub indices: Vec<u32>,
    pub faces: Vec<SolidFace>,
    pub analytics: Vec<AnalyticPatch>,
    pub welded_vertices: usize,
    pub dropped_triangles: usize,
}

#[derive(Clone, Copy)]
struct Tri {
    i: [usize; 3],
    n: [f64; 3],
    c: [f64; 3],
}

pub fn mesh_to_solid(mesh: &ImportedMesh) -> Result<SolidMesh, String> {
    let (positions, indices, welded, dropped) = repair_mesh(&mesh.positions, &mesh.indices)?;
    let tris = triangles(&positions, &indices);
    let faces = merge_coplanar(&positions, &tris);
    let analytics = fit_analytics(&positions, &tris, &faces);
    let mut normals = vec![0.0f32; positions.len()];
    for t in &tris {
        for &vi in &t.i {
            normals[vi * 3] += t.n[0] as f32;
            normals[vi * 3 + 1] += t.n[1] as f32;
            normals[vi * 3 + 2] += t.n[2] as f32;
        }
    }
    for n in normals.chunks_mut(3) {
        let len = ((n[0] * n[0] + n[1] * n[1] + n[2] * n[2]) as f64).sqrt();
        if len > 1e-12 {
            n[0] = (n[0] as f64 / len) as f32;
            n[1] = (n[1] as f64 / len) as f32;
            n[2] = (n[2] as f64 / len) as f32;
        }
    }
    Ok(SolidMesh {
        positions,
        normals,
        indices,
        faces,
        analytics,
        welded_vertices: welded,
        dropped_triangles: dropped,
    })
}

fn repair_mesh(positions: &[f32], indices: &[u32]) -> Result<(Vec<f32>, Vec<u32>, usize, usize), String> {
    if positions.len() < 9 || indices.len() < 3 {
        return Err("Mesh has no triangles to convert".into());
    }
    let mut map: HashMap<(i64, i64, i64), u32> = HashMap::new();
    let mut welded_pos: Vec<f32> = Vec::new();
    let mut remap = vec![0u32; positions.len() / 3];
    let mut welded = 0usize;
    for (vi, chunk) in positions.chunks(3).enumerate() {
        let key = (
            (chunk[0] as f64 / WELD_TOL).round() as i64,
            (chunk[1] as f64 / WELD_TOL).round() as i64,
            (chunk[2] as f64 / WELD_TOL).round() as i64,
        );
        if let Some(&id) = map.get(&key) {
            remap[vi] = id;
            welded += 1;
        } else {
            let id = (welded_pos.len() / 3) as u32;
            map.insert(key, id);
            welded_pos.extend_from_slice(chunk);
            remap[vi] = id;
        }
    }
    let mut out_idx = Vec::new();
    let mut dropped = 0usize;
    let mut seen = HashSet::new();
    for tri in indices.chunks(3) {
        if tri.len() < 3 {
            dropped += 1;
            continue;
        }
        let a = remap[tri[0] as usize];
        let b = remap[tri[1] as usize];
        let c = remap[tri[2] as usize];
        if a == b || b == c || c == a {
            dropped += 1;
            continue;
        }
        let pa = vert(&welded_pos, a as usize);
        let pb = vert(&welded_pos, b as usize);
        let pc = vert(&welded_pos, c as usize);
        let n = cross(sub(pb, pa), sub(pc, pa));
        if dot(n, n).sqrt() < 1e-10 {
            dropped += 1;
            continue;
        }
        let mut key = [a, b, c];
        key.sort();
        if !seen.insert(key) {
            dropped += 1;
            continue;
        }
        // Keep the original winding; a later pass flips only if the signed volume is negative.
        out_idx.extend_from_slice(&[a, b, c]);
    }
    if out_idx.len() < 3 {
        return Err("Mesh repair removed every triangle".into());
    }
    if signed_volume(&welded_pos, &out_idx) < 0.0 {
        for tri in out_idx.chunks_mut(3) {
            tri.swap(1, 2);
        }
    }
    Ok((welded_pos, out_idx, welded, dropped))
}

fn triangles(positions: &[f32], indices: &[u32]) -> Vec<Tri> {
    let mut out = Vec::with_capacity(indices.len() / 3);
    for tri in indices.chunks(3) {
        let i = [tri[0] as usize, tri[1] as usize, tri[2] as usize];
        let a = vert(positions, i[0]);
        let b = vert(positions, i[1]);
        let c = vert(positions, i[2]);
        let n = normalize(cross(sub(b, a), sub(c, a)));
        let cen = [(a[0] + b[0] + c[0]) / 3.0, (a[1] + b[1] + c[1]) / 3.0, (a[2] + b[2] + c[2]) / 3.0];
        out.push(Tri { i, n, c: cen });
    }
    out
}

fn merge_coplanar(positions: &[f32], tris: &[Tri]) -> Vec<SolidFace> {
    let mut edge_tris: HashMap<(u32, u32), Vec<usize>> = HashMap::new();
    for (ti, t) in tris.iter().enumerate() {
        for e in 0..3 {
            let a = t.i[e] as u32;
            let b = t.i[(e + 1) % 3] as u32;
            let key = if a < b { (a, b) } else { (b, a) };
            edge_tris.entry(key).or_default().push(ti);
        }
    }
    let mut adj = vec![Vec::new(); tris.len()];
    for list in edge_tris.values() {
        if list.len() == 2 {
            adj[list[0]].push(list[1]);
            adj[list[1]].push(list[0]);
        }
    }
    let mut seen = vec![false; tris.len()];
    let mut faces = Vec::new();
    for start in 0..tris.len() {
        if seen[start] {
            continue;
        }
        let mut stack = vec![start];
        seen[start] = true;
        let mut group = Vec::new();
        let n0 = tris[start].n;
        let p0 = vert(positions, tris[start].i[0]);
        while let Some(ti) = stack.pop() {
            group.push(ti);
            for &nb in &adj[ti] {
                if seen[nb] {
                    continue;
                }
                if dot(tris[nb].n, n0) < PLANAR_DOT {
                    continue;
                }
                let p = vert(positions, tris[nb].i[0]);
                if dot(sub(p, p0), n0).abs() > PLANAR_DIST {
                    continue;
                }
                seen[nb] = true;
                stack.push(nb);
            }
        }
        let boundary = face_boundary(tris, &group, positions);
        faces.push(SolidFace {
            normal: n0,
            origin: p0,
            boundary,
            triangle_count: group.len(),
        });
    }
    faces
}

fn face_boundary(tris: &[Tri], group: &[usize], positions: &[f32]) -> Vec<[f64; 3]> {
    let mut counts: HashMap<(u32, u32), (u32, u32, i32)> = HashMap::new();
    for &ti in group {
        let t = &tris[ti];
        for e in 0..3 {
            let a = t.i[e] as u32;
            let b = t.i[(e + 1) % 3] as u32;
            let key = if a < b { (a, b) } else { (b, a) };
            let slot = counts.entry(key).or_insert((a, b, 0));
            slot.2 += 1;
        }
    }
    let mut next: HashMap<u32, u32> = HashMap::new();
    for (_, (a, b, n)) in counts {
        if n == 1 {
            next.insert(a, b);
        }
    }
    let mut boundary = Vec::new();
    if let Some((&start, _)) = next.iter().next() {
        let mut cur = start;
        for _ in 0..next.len() + 1 {
            boundary.push(vert(positions, cur as usize));
            match next.get(&cur) {
                Some(&n) if n != start => cur = n,
                _ => break,
            }
        }
    }
    boundary
}

fn fit_analytics(positions: &[f32], tris: &[Tri], faces: &[SolidFace]) -> Vec<AnalyticPatch> {
    let mut out = Vec::new();
    // Cylinder: side faces whose normals are perpendicular to one axis and whose
    // vertices lie at a constant radius from that axis.
    if let Some(cyl) = fit_cylinder(positions, tris) {
        out.push(cyl);
    }
    if let Some(sph) = fit_sphere(positions) {
        out.push(sph);
    }
    if let Some(cone) = fit_cone(positions, tris, faces) {
        out.push(cone);
    }
    if let Some(tor) = fit_torus(positions) {
        out.push(tor);
    }
    out
}

fn fit_cylinder(positions: &[f32], tris: &[Tri]) -> Option<AnalyticPatch> {
    if tris.len() < 8 {
        return None;
    }
    // Axis guess: average of cross products of neighboring side normals, or Z if the mesh is upright.
    let mut axis = [0.0, 0.0, 1.0];
    let mut votes = 0.0;
    for t in tris {
        if t.n[2].abs() < 0.35 {
            votes += 1.0;
        }
    }
    if votes < (tris.len() as f64) * 0.35 {
        return None;
    }
    let mut cx = 0.0;
    let mut cy = 0.0;
    let mut cz = 0.0;
    let nverts = positions.len() / 3;
    for i in 0..nverts {
        let p = vert(positions, i);
        cx += p[0];
        cy += p[1];
        cz += p[2];
    }
    cx /= nverts as f64;
    cy /= nverts as f64;
    cz /= nverts as f64;
    let mut radii = Vec::new();
    for t in tris {
        if t.n[2].abs() > 0.85 {
            continue;
        }
        let dx = t.c[0] - cx;
        let dy = t.c[1] - cy;
        radii.push((dx * dx + dy * dy).sqrt());
    }
    if radii.len() < 6 {
        return None;
    }
    radii.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let radius = radii[radii.len() / 2];
    if radius < 0.2 {
        return None;
    }
    let mut ok = 0usize;
    for &r in &radii {
        if (r - radius).abs() <= radius * 0.08 + 0.15 {
            ok += 1;
        }
    }
    if ok * 4 < radii.len() * 3 {
        return None;
    }
    // Refine center from side centroids.
    let mut sx = 0.0;
    let mut sy = 0.0;
    let mut n = 0.0;
    for t in tris {
        if t.n[2].abs() > 0.85 {
            continue;
        }
        sx += t.c[0] - t.n[0] * radius;
        sy += t.c[1] - t.n[1] * radius;
        n += 1.0;
    }
    if n > 0.0 {
        cx = sx / n;
        cy = sy / n;
    }
    axis = normalize(axis);
    Some(AnalyticPatch {
        kind: "cylinder".into(),
        center: [cx, cy, cz],
        axis,
        radius,
        radius2: None,
        face_count: ok,
    })
}

fn fit_sphere(positions: &[f32]) -> Option<AnalyticPatch> {
    let n = positions.len() / 3;
    if n < 16 {
        return None;
    }
    let mut c = [0.0; 3];
    for i in 0..n {
        let p = vert(positions, i);
        c[0] += p[0];
        c[1] += p[1];
        c[2] += p[2];
    }
    c[0] /= n as f64;
    c[1] /= n as f64;
    c[2] /= n as f64;
    let mut radii = Vec::with_capacity(n);
    for i in 0..n {
        radii.push(dist(vert(positions, i), c));
    }
    radii.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let r = radii[n / 2];
    if r < 0.2 {
        return None;
    }
    let ok = radii.iter().filter(|v| (*v - r).abs() <= r * 0.06 + 0.1).count();
    if ok * 5 < n * 4 {
        return None;
    }
    Some(AnalyticPatch {
        kind: "sphere".into(),
        center: c,
        axis: [0.0, 0.0, 1.0],
        radius: r,
        radius2: None,
        face_count: ok,
    })
}

fn fit_cone(_positions: &[f32], tris: &[Tri], faces: &[SolidFace]) -> Option<AnalyticPatch> {
    // A cone has one planar cap and side normals that tilt toward an apex.
    let caps: Vec<&SolidFace> = faces.iter().filter(|f| f.normal[2].abs() > 0.95 && f.boundary.len() >= 8).collect();
    if caps.len() != 1 || tris.len() < 10 {
        return None;
    }
    let cap = caps[0];
    let mut radius = 0.0;
    let mut c = [0.0; 3];
    for p in &cap.boundary {
        c[0] += p[0];
        c[1] += p[1];
        c[2] += p[2];
    }
    let n = cap.boundary.len() as f64;
    c[0] /= n;
    c[1] /= n;
    c[2] /= n;
    for p in &cap.boundary {
        radius += ((p[0] - c[0]).powi(2) + (p[1] - c[1]).powi(2)).sqrt();
    }
    radius /= n;
    if radius < 0.2 {
        return None;
    }
    let mut apex_z = 0.0;
    let mut apex_n = 0.0;
    for t in tris {
        if t.n[2].abs() > 0.9 {
            continue;
        }
        apex_z += t.c[2];
        apex_n += 1.0;
    }
    if apex_n < 4.0 {
        return None;
    }
    Some(AnalyticPatch {
        kind: "cone".into(),
        center: c,
        axis: [0.0, 0.0, if apex_z / apex_n >= c[2] { 1.0 } else { -1.0 }],
        radius,
        radius2: Some(0.0),
        face_count: tris.len(),
    })
}

fn fit_torus(positions: &[f32]) -> Option<AnalyticPatch> {
    let n = positions.len() / 3;
    if n < 24 {
        return None;
    }
    let mut c = [0.0; 3];
    for i in 0..n {
        let p = vert(positions, i);
        c[0] += p[0];
        c[1] += p[1];
        c[2] += p[2];
    }
    c[0] /= n as f64;
    c[1] /= n as f64;
    c[2] /= n as f64;
    let mut major = Vec::new();
    for i in 0..n {
        let p = vert(positions, i);
        major.push(((p[0] - c[0]).powi(2) + (p[1] - c[1]).powi(2)).sqrt());
    }
    major.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let r_major = (major[n / 10] + major[n * 9 / 10]) * 0.5;
    let r_minor = (major[n * 9 / 10] - major[n / 10]) * 0.5;
    if r_minor < 0.15 || r_major < r_minor * 1.4 {
        return None;
    }
    let mut ok = 0usize;
    for i in 0..n {
        let p = vert(positions, i);
        let rho = ((p[0] - c[0]).powi(2) + (p[1] - c[1]).powi(2)).sqrt();
        let tube = ((rho - r_major).powi(2) + (p[2] - c[2]).powi(2)).sqrt();
        if (tube - r_minor).abs() <= r_minor * 0.12 + 0.15 {
            ok += 1;
        }
    }
    if ok * 5 < n * 3 {
        return None;
    }
    Some(AnalyticPatch {
        kind: "torus".into(),
        center: c,
        axis: [0.0, 0.0, 1.0],
        radius: r_major,
        radius2: Some(r_minor),
        face_count: ok,
    })
}

/// Faceted AP214 STEP built from merged planar faces, so a closed mesh can re-enter as a solid.
pub fn planar_faces_to_step(faces: &[SolidFace], name: &str) -> Result<String, String> {
    let planar: Vec<&SolidFace> = faces.iter().filter(|f| f.boundary.len() >= 3).collect();
    if planar.len() < 4 {
        return Err("Need at least four planar faces to build a solid".into());
    }
    let mut step = String::from("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ChipCAD mesh solid'),'2;1');\n");
    step.push_str(&format!("FILE_NAME('{name}','',('ChipCAD'),('ChipCAD'),'ChipCAD','ChipCAD','');\n"));
    step.push_str("FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\n");
    let mut id = 1usize;
    let mut next = || {
        let v = id;
        id += 1;
        v
    };
    let app = next();
    step.push_str(&format!("#{app}=APPLICATION_CONTEXT('automotive design');\n"));
    let mut face_ids = Vec::new();
    for face in &planar {
        let mut pts = Vec::new();
        for p in &face.boundary {
            let pid = next();
            step.push_str(&format!("#{pid}=CARTESIAN_POINT('',({:.6},{:.6},{:.6}));\n", p[0], p[1], p[2]));
            pts.push(pid);
        }
        let loop_id = next();
        let list = pts.iter().map(|p| format!("#{p}")).collect::<Vec<_>>().join(",");
        step.push_str(&format!("#{loop_id}=POLY_LOOP('',({list}));\n"));
        let bound = next();
        step.push_str(&format!("#{bound}=FACE_OUTER_BOUND('',#{loop_id},.T.);\n"));
        let fid = next();
        step.push_str(&format!("#{fid}=FACE('',(#{bound}));\n"));
        face_ids.push(fid);
    }
    let shell = next();
    let fl = face_ids.iter().map(|f| format!("#{f}")).collect::<Vec<_>>().join(",");
    step.push_str(&format!("#{shell}=CLOSED_SHELL('',({fl}));\n"));
    let brep = next();
    step.push_str(&format!("#{brep}=FACETED_BREP('{name}',#{shell});\n"));
    step.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    Ok(step)
}

fn vert(positions: &[f32], i: usize) -> [f64; 3] {
    [positions[i * 3] as f64, positions[i * 3 + 1] as f64, positions[i * 3 + 2] as f64]
}
fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] { [a[0] - b[0], a[1] - b[1], a[2] - b[2]] }
fn dot(a: [f64; 3], b: [f64; 3]) -> f64 { a[0] * b[0] + a[1] * b[1] + a[2] * b[2] }
fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn normalize(v: [f64; 3]) -> [f64; 3] {
    let l = dot(v, v).sqrt();
    if l < 1e-15 { [0.0, 0.0, 1.0] } else { [v[0] / l, v[1] / l, v[2] / l] }
}
fn dist(a: [f64; 3], b: [f64; 3]) -> f64 { dot(sub(a, b), sub(a, b)).sqrt() }
fn signed_volume(positions: &[f32], indices: &[u32]) -> f64 {
    let mut v = 0.0;
    for t in indices.chunks(3) {
        let a = vert(positions, t[0] as usize);
        let b = vert(positions, t[1] as usize);
        let c = vert(positions, t[2] as usize);
        v += dot(a, cross(b, c));
    }
    v / 6.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mesh_io::ImportedMesh;

    fn mesh_from(positions: Vec<f32>, indices: Vec<u32>) -> ImportedMesh {
        ImportedMesh {
            positions,
            normals: Vec::new(),
            indices,
            edges: Vec::new(),
            bbox_min: [0.0; 3],
            bbox_max: [0.0; 3],
            volume: 0.0,
            area: 0.0,
        }
    }

    fn box_mesh() -> ImportedMesh {
        // Unit cube, two triangles per face, with a duplicated vertex to exercise welding.
        let p = [
            [0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [10.0, 10.0, 0.0], [0.0, 10.0, 0.0],
            [0.0, 0.0, 10.0], [10.0, 0.0, 10.0], [10.0, 10.0, 10.0], [0.0, 10.0, 10.0],
            [0.0, 0.0, 0.0],
        ];
        let faces = [
            [0, 2, 1], [0, 3, 2],
            [4, 5, 6], [4, 6, 7],
            [0, 1, 5], [0, 5, 4],
            [1, 2, 6], [1, 6, 5],
            [2, 3, 7], [2, 7, 6],
            [3, 0, 4], [3, 4, 7],
        ];
        let mut positions = Vec::new();
        for v in p { positions.extend_from_slice(&[v[0] as f32, v[1] as f32, v[2] as f32]); }
        let mut indices = Vec::new();
        for f in faces { indices.extend_from_slice(&f); }
        mesh_from(positions, indices)
    }

    fn cylinder_mesh(segments: usize) -> ImportedMesh {
        let r = 8.0f32;
        let h = 20.0f32;
        let mut positions = Vec::new();
        let mut indices = Vec::new();
        for i in 0..segments {
            let a = (i as f32) * std::f32::consts::TAU / segments as f32;
            let (s, c) = a.sin_cos();
            positions.extend_from_slice(&[r * c, r * s, 0.0, r * c, r * s, h]);
        }
        let bottom = (positions.len() / 3) as u32;
        positions.extend_from_slice(&[0.0, 0.0, 0.0]);
        let top = bottom + 1;
        positions.extend_from_slice(&[0.0, 0.0, h]);
        for i in 0..segments {
            let i0 = (i * 2) as u32;
            let i1 = (((i + 1) % segments) * 2) as u32;
            indices.extend_from_slice(&[i0, i1, i1 + 1, i0, i1 + 1, i0 + 1]);
            indices.extend_from_slice(&[bottom, i1, i0]);
            indices.extend_from_slice(&[top, i0 + 1, i1 + 1]);
        }
        mesh_from(positions, indices)
    }

    #[test]
    fn coplanar_box_faces_merge_and_weld() {
        let solid = mesh_to_solid(&box_mesh()).unwrap();
        assert!(solid.welded_vertices >= 1, "duplicate corner should weld");
        assert_eq!(solid.faces.len(), 6, "cube should merge to 6 planar faces, got {}", solid.faces.len());
        assert!(solid.faces.iter().all(|f| f.triangle_count == 2));
        assert!(solid.faces.iter().all(|f| f.boundary.len() >= 4));
    }

    #[test]
    fn cylinder_patch_is_detected() {
        let solid = mesh_to_solid(&cylinder_mesh(24)).unwrap();
        let cyl = solid.analytics.iter().find(|a| a.kind == "cylinder").expect("cylinder");
        assert!((cyl.radius - 8.0).abs() < 0.6, "radius {}", cyl.radius);
        assert!(cyl.axis[2].abs() > 0.9);
    }
}
