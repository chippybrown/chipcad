//! ChipCAD v0.1.4 B-Rep modeling, woodworking joinery, mass properties, mesh, and shop drawing ops.

use serde::{Deserialize, Serialize};
use solidcraft_kernel::api::{Loop2, Plane, Region2, Seg2, Vec2, Vec3};
use solidcraft_kernel::measure::measure;
use solidcraft_kernel::{
    Body, BoolOp, boolean, box_solid, cylinder, delete_faces, draft, extrude, loft_regions,
    offset_faces, revolve, shell, split_by_plane, transform_face, transform_matrix,
};

use crate::mesh_io::{self, finalize_mesh};
use crate::model::{
    AppState, EvaluatedPart, MeshDto, Part, PartBase, PartOp, SketchShape,
    body_diag, build_sketch_body, build_sketch_plane_and_region, cross3, dot3, normalize3,
    plane_from_point_normal, tessellate_body,
};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LoftSectionDto {
    pub shape: SketchShape,
    pub plane_origin: [f64; 3],
    pub u_axis: [f64; 3],
    pub v_axis: [f64; 3],
    pub normal: [f64; 3],
}

#[derive(Clone, Debug, Serialize)]
pub struct PartMassDto {
    pub id: String,
    pub name: String,
    pub volume_mm3: f64,
    pub area_mm2: f64,
    pub bbox_min: [f64; 3],
    pub bbox_max: [f64; 3],
    pub centroid: [f64; 3],
    pub weight_g: f64,
}

#[derive(Clone, Debug, Serialize)]
pub struct InterferenceDto {
    pub part_a_id: String,
    pub part_a_name: String,
    pub part_b_id: String,
    pub part_b_name: String,
    pub intersects: bool,
    pub overlap_volume_mm3: f64,
    pub min_clearance_mm: f64,
}

#[derive(Clone, Debug, Serialize)]
pub struct MassPropsReportDto {
    pub density_g_cm3: f64,
    pub total_volume_mm3: f64,
    pub total_area_mm2: f64,
    pub total_weight_g: f64,
    pub combined_centroid: [f64; 3],
    pub parts: Vec<PartMassDto>,
    pub interferences: Vec<InterferenceDto>,
}

#[derive(Clone, Debug, Serialize)]
pub struct DrawingViewDto {
    pub name: String,
    pub width: f64,
    pub height: f64,
    pub min_x: f64,
    pub min_y: f64,
    pub lines: Vec<[f64; 4]>,
}

#[derive(Clone, Debug, Serialize)]
pub struct BomRowDto {
    pub part_name: String,
    pub qty: usize,
    pub width_mm: f64,
    pub depth_mm: f64,
    pub height_mm: f64,
    pub material: String,
    pub volume_mm3: f64,
}

#[derive(Clone, Debug, Serialize)]
pub struct ShopDrawingDto {
    pub project_name: String,
    pub views: Vec<DrawingViewDto>,
    pub bom: Vec<BomRowDto>,
}

pub fn build_revolve_body(
    shape: &SketchShape,
    plane_origin: [f64; 3],
    u_axis: [f64; 3],
    v_axis: [f64; 3],
    normal: [f64; 3],
    axis_origin: [f64; 2],
    axis_dir: [f64; 2],
    angle_deg: f64,
) -> Result<Body, String> {
    if !angle_deg.is_finite() || angle_deg.abs() < 1e-3 || angle_deg.abs() > 360.0 + 1e-3 {
        return Err("Revolve angle must be between 0 and 360 degrees".into());
    }
    let alen = (axis_dir[0] * axis_dir[0] + axis_dir[1] * axis_dir[1]).sqrt();
    if alen < 1e-9 {
        return Err("Revolve axis direction cannot be zero".into());
    }
    let (plane, region, _sign) =
        build_sketch_plane_and_region(shape, plane_origin, u_axis, v_axis, normal)?;
    let bodies = revolve(
        &plane,
        &[region],
        Vec2::new(axis_origin[0], axis_origin[1]),
        Vec2::new(axis_dir[0] / alen, axis_dir[1] / alen),
        angle_deg.to_radians(),
    )
    .map_err(|e| format!("Revolve failed: {e:?}"))?;
    bodies
        .into_iter()
        .next()
        .ok_or_else(|| "Revolve produced no solid body".into())
}

pub fn build_loft_body(sections: &[LoftSectionDto]) -> Result<Body, String> {
    if sections.len() < 2 {
        return Err("Loft requires at least 2 sketch profiles".into());
    }
    let mut built = Vec::with_capacity(sections.len());
    for s in sections {
        let (plane, region, _sign) = build_sketch_plane_and_region(
            &s.shape,
            s.plane_origin,
            s.u_axis,
            s.v_axis,
            s.normal,
        )?;
        built.push((plane, region));
    }
    loft_regions(&built).map_err(|e| format!("Loft failed: {e:?}"))
}

pub fn apply_mirror_matrix(
    body: &Body,
    plane_origin: [f64; 3],
    plane_normal: [f64; 3],
) -> Result<Body, String> {
    let n = normalize3(plane_normal)?;
    let [nx, ny, nz] = n;
    let d = dot3(plane_origin, n);
    // Householder reflection: x' = x - 2 (n . (x - o)) n = (I - 2 n n^T) x + 2 d n
    // Column-major 4x4 matrix
    let m = [
        [1.0 - 2.0 * nx * nx, -2.0 * nx * ny, -2.0 * nx * nz, 0.0],
        [-2.0 * ny * nx, 1.0 - 2.0 * ny * ny, -2.0 * ny * nz, 0.0],
        [-2.0 * nz * nx, -2.0 * nz * ny, 1.0 - 2.0 * nz * nz, 0.0],
        [2.0 * d * nx, 2.0 * d * ny, 2.0 * d * nz, 1.0],
    ];
    transform_matrix(body, m).map_err(|e| format!("Mirror failed: {e:?}"))
}

pub fn apply_shell_op(
    body: &Body,
    open_face_points: &[[f64; 3]],
    thickness: f64,
) -> Result<Body, String> {
    if !thickness.is_finite() || thickness.abs() < 1e-3 {
        return Err("Shell thickness must be non-zero".into());
    }
    let open: Vec<Vec3> = open_face_points
        .iter()
        .map(|p| Vec3::new(p[0], p[1], p[2]))
        .collect();
    shell(body, &open, thickness)
        .map_err(|e| format!("Shell failed (try smaller thickness or different open face): {e:?}"))
}

pub fn apply_draft_op(
    body: &Body,
    face_points: &[[f64; 3]],
    neutral_origin: [f64; 3],
    pull_dir: [f64; 3],
    angle_deg: f64,
) -> Result<Body, String> {
    if !angle_deg.is_finite() || angle_deg.abs() < 1e-3 || angle_deg.abs() > 60.0 {
        return Err("Draft angle must be between 0.01 and 60 degrees".into());
    }
    if face_points.is_empty() {
        return Err("Select at least one side face to draft".into());
    }
    let pull = normalize3(pull_dir)?;
    let neutral = plane_from_point_normal(neutral_origin, pull)?;
    let pts: Vec<Vec3> = face_points
        .iter()
        .map(|p| Vec3::new(p[0], p[1], p[2]))
        .collect();
    draft(
        body,
        &pts,
        &neutral,
        Vec3::new(pull[0], pull[1], pull[2]),
        angle_deg.to_radians(),
    )
    .map_err(|e| format!("Draft failed: {e:?}"))
}

pub fn apply_direct_face_edit(
    body: &Body,
    mode: &str,
    face_point: [f64; 3],
    face_index: usize,
    _normal: [f64; 3],
    distance: f64,
    translate: [f64; 3],
) -> Result<Body, String> {
    let pt = Vec3::new(face_point[0], face_point[1], face_point[2]);
    match mode {
        "offset" | "replace" => {
            if distance.abs() < 1e-6 {
                return Ok(body.clone());
            }
            offset_faces(body, &[pt], distance)
                .map_err(|e| format!("Face offset failed: {e:?}"))
        }
        "move" => {
            let t = Vec3::new(translate[0], translate[1], translate[2]);
            transform_face(body, pt, t, pt, Vec3::Z, 0.0)
                .map_err(|e| format!("Move face failed: {e:?}"))
        }
        "delete" => delete_faces(body, &[face_index])
            .map_err(|e| format!("Delete face failed (face may be required for closed solid): {e:?}")),
        _ => Err(format!("Unknown face edit mode: {mode}")),
    }
}

pub fn apply_hole_wizard_op(
    body: &Body,
    hole_type: &str,
    face_point: [f64; 3],
    normal: [f64; 3],
    diameter: f64,
    depth: f64,
    through: bool,
    cbore_dia: f64,
    cbore_depth: f64,
    csink_dia: f64,
    csink_angle: f64,
) -> Result<Body, String> {
    if diameter <= 0.0 {
        return Err("Hole diameter must be positive".into());
    }
    let cut_depth = if through {
        body_diag(body) + 20.0
    } else if depth > 0.0 {
        depth
    } else {
        return Err("Hole depth must be positive".into());
    };
    let plane = plane_from_point_normal(face_point, normal)?;
    let main_reg = Region2 {
        outer: Loop2::circle(Vec2::new(0.0, 0.0), diameter * 0.5),
        holes: vec![],
    };
    let main_tool = extrude(&plane, &[main_reg], -cut_depth, 1.0)
        .map_err(|e| format!("Hole cylinder failed: {e:?}"))?
        .into_iter()
        .next()
        .ok_or_else(|| "Hole tool produced no body".to_string())?;

    let mut cur = boolean(body, &main_tool, BoolOp::Cut)
        .map_err(|e| format!("Hole cut failed: {e:?}"))?
        .ok_or_else(|| "Hole cut removed entire body".to_string())?;

    match hole_type {
        "counterbore" => {
            if cbore_dia > diameter && cbore_depth > 0.0 {
                let cb_reg = Region2 {
                    outer: Loop2::circle(Vec2::new(0.0, 0.0), cbore_dia * 0.5),
                    holes: vec![],
                };
                if let Ok(mut cb_bodies) = extrude(&plane, &[cb_reg], -cbore_depth, 1.0) {
                    if let Some(cb_tool) = cb_bodies.pop() {
                        if let Ok(Some(res)) = boolean(&cur, &cb_tool, BoolOp::Cut) {
                            cur = res;
                        }
                    }
                }
            }
        }
        "countersink" => {
            if csink_dia > diameter {
                let half_angle = (csink_angle.clamp(30.0, 150.0) * 0.5).to_radians();
                let cs_depth = ((csink_dia - diameter) * 0.5) / half_angle.tan().max(0.1);
                let n = normalize3(normal)?;
                let top_origin = [
                    face_point[0] + n[0] * 0.5,
                    face_point[1] + n[1] * 0.5,
                    face_point[2] + n[2] * 0.5,
                ];
                let bot_origin = [
                    face_point[0] - n[0] * cs_depth,
                    face_point[1] - n[1] * cs_depth,
                    face_point[2] - n[2] * cs_depth,
                ];
                let top_plane = plane_from_point_normal(top_origin, n)?;
                let bot_plane = plane_from_point_normal(bot_origin, n)?;
                let top_r = csink_dia * 0.5 + 0.5 * half_angle.tan();
                let bot_r = (diameter * 0.5).max(0.1);
                let sections = vec![
                    (
                        bot_plane,
                        Region2 {
                            outer: Loop2::circle(Vec2::new(0.0, 0.0), bot_r),
                            holes: vec![],
                        },
                    ),
                    (
                        top_plane,
                        Region2 {
                            outer: Loop2::circle(Vec2::new(0.0, 0.0), top_r),
                            holes: vec![],
                        },
                    ),
                ];
                if let Ok(cone) = loft_regions(&sections) {
                    if let Ok(Some(res)) = boolean(&cur, &cone, BoolOp::Cut) {
                        cur = res;
                    }
                }
            }
        }
        _ => {}
    }

    Ok(cur)
}

pub fn apply_rib_emboss_op(
    body: &Body,
    mode: &str,
    shape: &SketchShape,
    plane_origin: [f64; 3],
    u_axis: [f64; 3],
    v_axis: [f64; 3],
    normal: [f64; 3],
    depth: f64,
) -> Result<Body, String> {
    if depth.abs() < 1e-3 {
        return Err("Rib/Emboss depth must be non-zero".into());
    }
    let (start, end, op) = match mode {
        "deboss" | "engrave" => (-depth.abs(), 0.5, BoolOp::Cut),
        _ => (-0.5, depth.abs(), BoolOp::Union),
    };
    let tool = build_sketch_body(shape, plane_origin, u_axis, v_axis, normal, start, end)?;
    boolean(body, &tool, op)
        .map_err(|e| format!("Rib/Emboss failed: {e:?}"))?
        .ok_or_else(|| "Rib/Emboss produced no body".into())
}

pub fn apply_thread_op(
    body: &Body,
    face_point: [f64; 3],
    axis: [f64; 3],
    diameter: f64,
    pitch: f64,
    length: f64,
    internal: bool,
    modeled: bool,
) -> Result<Body, String> {
    if !modeled {
        // Cosmetic thread leaves B-Rep intact (metadata stored in PartOp::Thread)
        return Ok(body.clone());
    }
    if diameter <= 0.0 || pitch <= 0.1 || length <= 0.1 {
        return Err("Thread diameter, pitch, and length must be positive".into());
    }
    let ax = normalize3(axis)?;
    let n_rings = ((length / pitch).floor() as usize).clamp(2, 24);
    let groove_depth = (pitch * 0.35).min(diameter * 0.12);
    let mut cur = body.clone();
    for i in 0..n_rings {
        let z = (i as f64 + 0.5) * pitch;
        let pt = [
            face_point[0] - ax[0] * z,
            face_point[1] - ax[1] * z,
            face_point[2] - ax[2] * z,
        ];
        let plane = plane_from_point_normal(pt, ax)?;
        let (outer_r, inner_r) = if internal {
            (diameter * 0.5 + groove_depth, (diameter * 0.5 - 0.5).max(0.2))
        } else {
            (diameter * 0.5 + 0.5, (diameter * 0.5 - groove_depth).max(0.2))
        };
        let ring = Region2 {
            outer: Loop2::circle(Vec2::new(0.0, 0.0), outer_r),
            holes: vec![Loop2::circle(Vec2::new(0.0, 0.0), inner_r)],
        };
        if let Ok(mut bodies) = extrude(&plane, &[ring], -pitch * 0.22, pitch * 0.22) {
            if let Some(tool) = bodies.pop() {
                if let Ok(Some(next)) = boolean(&cur, &tool, BoolOp::Cut) {
                    cur = next;
                }
            }
        }
    }
    Ok(cur)
}

/// Evaluate an imported STL/OBJ mesh part with Transform / Scale / Mirror ops applied directly.
pub fn evaluate_mesh_part(
    base_positions: &[f32],
    base_normals: &[f32],
    indices: &[u32],
    steps: &[PartOp],
) -> Result<EvaluatedPart, String> {
    let mut pos = base_positions.to_vec();
    let mut nrm = base_normals.to_vec();
    let mut idx = indices.to_vec();

    for op in steps {
        match op {
            PartOp::Transform {
                dx,
                dy,
                dz,
                rotate_pivot,
                rotate_axis,
                rotate_angle_deg,
                ..
            } => {
                let has_rot = rotate_angle_deg.abs() > 1e-6;
                let piv = rotate_pivot.unwrap_or([0.0, 0.0, 0.0]);
                let ax = rotate_axis
                    .and_then(|a| normalize3(a).ok())
                    .unwrap_or([0.0, 0.0, 1.0]);
                let ang = rotate_angle_deg.to_radians();
                let (s, c) = ang.sin_cos();
                for chunk in pos.chunks_exact_mut(3) {
                    let mut p = [chunk[0] as f64, chunk[1] as f64, chunk[2] as f64];
                    if has_rot {
                        p = rotate_pt_around(p, piv, ax, s, c);
                    }
                    chunk[0] = (p[0] + dx) as f32;
                    chunk[1] = (p[1] + dy) as f32;
                    chunk[2] = (p[2] + dz) as f32;
                }
                if has_rot {
                    for chunk in nrm.chunks_exact_mut(3) {
                        let v = [chunk[0] as f64, chunk[1] as f64, chunk[2] as f64];
                        let r = rotate_pt_around(v, [0.0, 0.0, 0.0], ax, s, c);
                        chunk[0] = r[0] as f32;
                        chunk[1] = r[1] as f32;
                        chunk[2] = r[2] as f32;
                    }
                }
            }
            PartOp::Scale { origin, factors, .. } => {
                for chunk in pos.chunks_exact_mut(3) {
                    for k in 0..3 {
                        chunk[k] = (origin[k] + (chunk[k] as f64 - origin[k]) * factors[k]) as f32;
                    }
                }
            }
            PartOp::Mirror { plane_origin, plane_normal, .. } => {
                if let Ok(n) = normalize3(*plane_normal) {
                    for chunk in pos.chunks_exact_mut(3) {
                        let p = [chunk[0] as f64, chunk[1] as f64, chunk[2] as f64];
                        let d = (p[0] - plane_origin[0]) * n[0]
                            + (p[1] - plane_origin[1]) * n[1]
                            + (p[2] - plane_origin[2]) * n[2];
                        chunk[0] = (p[0] - 2.0 * d * n[0]) as f32;
                        chunk[1] = (p[1] - 2.0 * d * n[1]) as f32;
                        chunk[2] = (p[2] - 2.0 * d * n[2]) as f32;
                    }
                }
            }
            PartOp::PushPull { face_point, normal, distance, .. } => {
                push_pull_mesh_face(&mut pos, &mut nrm, &mut idx, *face_point, *normal, *distance)?;
            }
            _ => {}
        }
    }

    let im = finalize_mesh(pos, nrm, idx)?;
    let cx = (im.bbox_min[0] + im.bbox_max[0]) * 0.5;
    let cy = (im.bbox_min[1] + im.bbox_max[1]) * 0.5;
    let cz = (im.bbox_min[2] + im.bbox_max[2]) * 0.5;
    let (tri_faces, clustered) = mesh_io::coplanar_face_ids(&im.positions, &im.indices);
    let faces = clustered
        .iter()
        .enumerate()
        .map(|(index, (normal, centroid, area))| crate::model::FaceDto {
            index,
            area: *area,
            centroid: *centroid,
            normal: Some(*normal),
        })
        .collect();
    Ok(EvaluatedPart {
        body: None,
        volume: im.volume,
        surface_area: im.area,
        centroid: [cx, cy, cz],
        bbox_min: im.bbox_min,
        bbox_max: im.bbox_max,
        faces,
        mesh: MeshDto {
            positions: im.positions,
            normals: im.normals,
            indices: im.indices,
            tri_faces,
            edges: im.edges,
            groups: Vec::new(),
            mesh_bin: None,
        },
    })
}

/// Push/Pull a coplanar mesh face. Shared boundary vertices stretch the neighboring faces.
fn push_pull_mesh_face(
    pos: &mut Vec<f32>,
    nrm: &mut Vec<f32>,
    indices: &mut Vec<u32>,
    face_point: [f64; 3],
    normal: [f64; 3],
    distance: f64,
) -> Result<(), String> {
    if distance.abs() < 1e-6 {
        return Ok(());
    }
    let nlen = (normal[0] * normal[0] + normal[1] * normal[1] + normal[2] * normal[2]).sqrt();
    if nlen < 1e-9 {
        return Err("Push/Pull needs a face normal".into());
    }
    let mut n = [normal[0] / nlen, normal[1] / nlen, normal[2] / nlen];
    let (tri_faces, faces) = mesh_io::coplanar_face_ids(pos, indices);
    let mut best = None;
    let mut best_d = f64::INFINITY;
    for (fi, (fnm, centroid, _)) in faces.iter().enumerate() {
        let dot = (fnm[0] * n[0] + fnm[1] * n[1] + fnm[2] * n[2]).abs();
        if dot < 0.7 {
            continue;
        }
        let plane = ((face_point[0] - centroid[0]) * fnm[0]
            + (face_point[1] - centroid[1]) * fnm[1]
            + (face_point[2] - centroid[2]) * fnm[2])
            .abs();
        let dx = centroid[0] - face_point[0];
        let dy = centroid[1] - face_point[1];
        let dz = centroid[2] - face_point[2];
        let d = plane * 1000.0 + (dx * dx + dy * dy + dz * dz).sqrt();
        if d < best_d {
            best_d = d;
            best = Some(fi as u32);
        }
    }
    let face = if let Some(face) = best {
        face
    } else {
        let mut nearest = None;
        let mut nearest_d = f64::INFINITY;
        for (fi, (fnm, centroid, _)) in faces.iter().enumerate() {
            let plane = ((face_point[0] - centroid[0]) * fnm[0]
                + (face_point[1] - centroid[1]) * fnm[1]
                + (face_point[2] - centroid[2]) * fnm[2])
                .abs();
            if plane < nearest_d {
                nearest_d = plane;
                nearest = Some(fi as u32);
            }
        }
        nearest.ok_or_else(|| "Push/Pull could not find that mesh face".to_string())?
    };
    // CC-221: move along the picked face's own outward normal (oriented like the request),
    // so a slightly tilted request normal can never drag the face sideways.
    if let Some((fnm, _, _)) = faces.get(face as usize) {
        let fl = (fnm[0] * fnm[0] + fnm[1] * fnm[1] + fnm[2] * fnm[2]).sqrt();
        if fl > 1e-9 {
            let f = [fnm[0] / fl, fnm[1] / fl, fnm[2] / fl];
            let d = f[0] * n[0] + f[1] * n[1] + f[2] * n[2];
            if d.abs() > 0.7 {
                let sg = if d < 0.0 { -1.0 } else { 1.0 };
                n = [f[0] * sg, f[1] * sg, f[2] * sg];
            }
        }
    }
    // CC-221: weld coincident vertices by position. Imported SKP/STL meshes repeat each
    // corner once per face, so index-based boundary tests saw every face edge as "open"
    // and built new side walls instead of stretching the neighbouring faces.
    let pkey = |p: &[f32], i: u32| -> (i64, i64, i64) {
        let k = i as usize * 3;
        (
            (p[k] as f64 * 1000.0).round() as i64,
            (p[k + 1] as f64 * 1000.0).round() as i64,
            (p[k + 2] as f64 * 1000.0).round() as i64,
        )
    };
    let mut verts = std::collections::HashSet::new();
    let mut selected = vec![false; indices.len() / 3];
    for (t, &fid) in tri_faces.iter().enumerate() {
        if fid != face {
            continue;
        }
        selected[t] = true;
        verts.insert(indices[t * 3]);
        verts.insert(indices[t * 3 + 1]);
        verts.insert(indices[t * 3 + 2]);
    }
    if verts.is_empty() {
        return Err("Push/Pull face has no triangles".into());
    }
    type PKey = (i64, i64, i64);
    let ekey = |a: PKey, b: PKey| if a < b { (a, b) } else { (b, a) };
    let mut edge_count: std::collections::HashMap<(PKey, PKey), usize> = std::collections::HashMap::new();
    for (t, &on) in selected.iter().enumerate() {
        if !on {
            continue;
        }
        for e in 0..3 {
            let a = indices[t * 3 + e];
            let b = indices[t * 3 + (e + 1) % 3];
            *edge_count.entry(ekey(pkey(pos, a), pkey(pos, b))).or_insert(0) += 1;
        }
    }
    let boundary_keys: std::collections::HashSet<(PKey, PKey)> = edge_count.into_iter().filter(|(_, c)| *c == 1).map(|(k, _)| k).collect();
    let mut shared_keys = std::collections::HashSet::new();
    for (t, &on) in selected.iter().enumerate() {
        if on {
            continue;
        }
        for e in 0..3 {
            let a = indices[t * 3 + e];
            let b = indices[t * 3 + (e + 1) % 3];
            let key = ekey(pkey(pos, a), pkey(pos, b));
            if boundary_keys.contains(&key) {
                shared_keys.insert(key);
            }
        }
    }
    // Boundary edges (by index) whose welded edge is not shared with any other face are open.
    let mut boundary: Vec<(u32, u32)> = Vec::new();
    let mut seen_open = std::collections::HashSet::new();
    for (t, &on) in selected.iter().enumerate() {
        if !on {
            continue;
        }
        for e in 0..3 {
            let a = indices[t * 3 + e];
            let b = indices[t * 3 + (e + 1) % 3];
            let key = ekey(pkey(pos, a), pkey(pos, b));
            if boundary_keys.contains(&key) && !shared_keys.contains(&key) && seen_open.insert(key) {
                boundary.push((a, b));
            }
        }
    }
    let shared_with_other: std::collections::HashSet<(u32, u32)> = std::collections::HashSet::new();
    let face_keys: std::collections::HashSet<PKey> = verts.iter().map(|&v| pkey(pos, v)).collect();
    let old: Vec<[f32; 3]> = verts.iter().map(|&vi| {
        let i = vi as usize * 3;
        [pos[i], pos[i + 1], pos[i + 2]]
    }).collect();
    let vert_list: Vec<u32> = verts.iter().copied().collect();
    let _ = &vert_list;
    // Move every copy of the face's corner positions so neighbouring side faces stretch with it.
    for vi in 0..(pos.len() / 3) {
        if !face_keys.contains(&pkey(pos, vi as u32)) {
            continue;
        }
        let i = vi * 3;
        pos[i] += (n[0] * distance) as f32;
        pos[i + 1] += (n[1] * distance) as f32;
        pos[i + 2] += (n[2] * distance) as f32;
    }
    // Open boundary edges need new side faces. Edges already shared with neighboring faces stretch in place.
    let mut new_index = std::collections::HashMap::new();
    for (edge_i, &(a, b)) in boundary.iter().enumerate() {
        if shared_with_other.contains(&(a, b)) {
            continue;
        }
        let ia = *new_index.entry(a).or_insert_with(|| {
            let src = old[vert_list.iter().position(|&v| v == a).unwrap()];
            let id = (pos.len() / 3) as u32;
            pos.extend_from_slice(&src);
            if nrm.len() >= (a as usize + 1) * 3 {
                let ni = a as usize * 3;
                nrm.extend_from_slice(&[nrm[ni], nrm[ni + 1], nrm[ni + 2]]);
            }
            id
        });
        let ib = *new_index.entry(b).or_insert_with(|| {
            let src = old[vert_list.iter().position(|&v| v == b).unwrap()];
            let id = (pos.len() / 3) as u32;
            pos.extend_from_slice(&src);
            id
        });
        let _ = edge_i;
        indices.extend_from_slice(&[ia, a, b, ia, b, ib]);
    }
    Ok(())
}

fn rotate_pt_around(p: [f64; 3], piv: [f64; 3], ax: [f64; 3], s: f64, c: f64) -> [f64; 3] {
    let v = [p[0] - piv[0], p[1] - piv[1], p[2] - piv[2]];
    let kdv = dot3(ax, v);
    let kxv = cross3(ax, v);
    [
        piv[0] + v[0] * c + kxv[0] * s + ax[0] * kdv * (1.0 - c),
        piv[1] + v[1] * c + kxv[1] * s + ax[1] * kdv * (1.0 - c),
        piv[2] + v[2] * c + kxv[2] * s + ax[2] * kdv * (1.0 - c),
    ]
}

/// Build an extruded 3D text solid using crisp 5x7 block-pixel vector strokes.
pub fn build_text_3d_body(
    text: &str,
    height_mm: f64,
    depth_mm: f64,
    origin: [f64; 3],
    u_axis: [f64; 3],
    v_axis: [f64; 3],
    normal: [f64; 3],
) -> Result<Body, String> {
    let clean = text.trim();
    if clean.is_empty() {
        return Err("Text cannot be empty".into());
    }
    if height_mm <= 0.5 || depth_mm.abs() < 0.1 {
        return Err("Text height and depth must be positive".into());
    }
    let u = normalize3(u_axis)?;
    let v = normalize3(v_axis)?;
    let n = normalize3(normal)?;
    let cell = height_mm / 7.0;
    let plane = Plane {
        origin: Vec3::new(origin[0], origin[1], origin[2]),
        x: Vec3::new(u[0], u[1], u[2]),
        y: Vec3::new(v[0], v[1], v[2]),
    };
    let sign = if dot3(cross3(u, v), n) >= 0.0 { 1.0 } else { -1.0 };
    let (s0, s1) = if sign * depth_mm >= 0.0 {
        (0.0, sign * depth_mm)
    } else {
        (sign * depth_mm, 0.0)
    };

    let mut acc: Option<Body> = None;
    let mut cursor_x = 0.0f64;

    for ch in clean.chars().take(24) {
        let rows = glyph_5x7(ch.to_ascii_uppercase());
        // Merge horizontal runs per row into clean rectangles for fast B-Rep union
        for (ri, &bits) in rows.iter().enumerate() {
            let y0 = (6 - ri) as f64 * cell;
            let mut col = 0;
            while col < 5 {
                if (bits >> (4 - col)) & 1 == 1 {
                    let c_start = col;
                    while col < 5 && ((bits >> (4 - col)) & 1 == 1) {
                        col += 1;
                    }
                    let x0 = cursor_x + c_start as f64 * cell;
                    let x1 = cursor_x + col as f64 * cell + cell * 0.04;
                    let y1 = y0 + cell + cell * 0.04;
                    let reg = Region2 {
                        outer: Loop2 {
                            segs: vec![
                                Seg2::Line { a: Vec2::new(x0, y0), b: Vec2::new(x1, y0) },
                                Seg2::Line { a: Vec2::new(x1, y0), b: Vec2::new(x1, y1) },
                                Seg2::Line { a: Vec2::new(x1, y1), b: Vec2::new(x0, y1) },
                                Seg2::Line { a: Vec2::new(x0, y1), b: Vec2::new(x0, y0) },
                            ],
                        },
                        holes: vec![],
                    };
                    if let Ok(mut bodies) = extrude(&plane, &[reg], s0, s1) {
                        if let Some(b) = bodies.pop() {
                            acc = match acc {
                                None => Some(b),
                                Some(prev) => boolean(&prev, &b, BoolOp::Union)
                                    .ok()
                                    .flatten()
                                    .or(Some(prev)),
                            };
                        }
                    }
                } else {
                    col += 1;
                }
            }
        }
        cursor_x += 6.0 * cell;
    }

    acc.ok_or_else(|| "Text produced no solid geometry".into())
}

fn glyph_5x7(c: char) -> [u8; 7] {
    match c {
        'A' => [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
        'B' => [0b11110, 0b10001, 0b10001, 0b11110, 0b10001, 0b10001, 0b11110],
        'C' => [0b01110, 0b10001, 0b10000, 0b10000, 0b10000, 0b10001, 0b01110],
        'D' => [0b11110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b11110],
        'E' => [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111],
        'F' => [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b10000],
        'G' => [0b01110, 0b10001, 0b10000, 0b10111, 0b10001, 0b10001, 0b01110],
        'H' => [0b10001, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
        'I' => [0b01110, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
        'J' => [0b00111, 0b00010, 0b00010, 0b00010, 0b10010, 0b10010, 0b01100],
        'K' => [0b10001, 0b10010, 0b10100, 0b11000, 0b10100, 0b10010, 0b10001],
        'L' => [0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111],
        'M' => [0b10001, 0b11011, 0b10101, 0b10101, 0b10001, 0b10001, 0b10001],
        'N' => [0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001],
        'O' => [0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
        'P' => [0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000],
        'Q' => [0b01110, 0b10001, 0b10001, 0b10001, 0b10101, 0b10010, 0b01101],
        'R' => [0b11110, 0b10001, 0b10001, 0b11110, 0b10100, 0b10010, 0b10001],
        'S' => [0b01111, 0b10000, 0b10000, 0b01110, 0b00001, 0b00001, 0b11110],
        'T' => [0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
        'U' => [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
        'V' => [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01010, 0b00100],
        'W' => [0b10001, 0b10001, 0b10001, 0b10101, 0b10101, 0b11011, 0b10001],
        'X' => [0b10001, 0b10001, 0b01010, 0b00100, 0b01010, 0b10001, 0b10001],
        'Y' => [0b10001, 0b10001, 0b01010, 0b00100, 0b00100, 0b00100, 0b00100],
        'Z' => [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b10000, 0b11111],
        '0' => [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110],
        '1' => [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
        '2' => [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111],
        '3' => [0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b00001, 0b11110],
        '4' => [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],
        '5' => [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],
        '6' => [0b01110, 0b10000, 0b11110, 0b10001, 0b10001, 0b10001, 0b01110],
        '7' => [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
        '8' => [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
        '9' => [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00001, 0b01110],
        '-' => [0b00000, 0b00000, 0b00000, 0b11111, 0b00000, 0b00000, 0b00000],
        '.' => [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b01100, 0b01100],
        ' ' => [0; 7],
        _ => [0b11111, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b11111],
    }
}

fn bake_body_part(
    st: &mut AppState,
    body: Body,
    name: String,
    color: String,
    material: Option<String>,
) -> Result<String, String> {
    let step_data = solidcraft_kernel::step_export(&[&body], &name)
        .map_err(|e| format!("STEP bake failed: {e:?}"))?;
    let ev = tessellate_body(body)?;
    let id = st.project.alloc_id("part");
    st.project.parts.push(Part {
        id: id.clone(),
        name: name.clone(),
        visible: true,
        color,
        material,
        history_enabled: true,
            is_reference: false,
            reference_source: None,
            reference_group: None,
        base: PartBase::ImportedStep {
            step_data: step_data.into(),
            body_index: 0,
            source_name: name,
        },
        steps: Vec::new(),
        replica_group: None,
        replica_pose: None,
    });
    st.cache.insert(id.clone(), Ok(ev));
    Ok(id)
}

fn replace_part_with_baked_body(st: &mut AppState, part_id: &str, body: Body) -> Result<(), String> {
    let idx = st
        .project
        .parts
        .iter()
        .position(|p| p.id == part_id)
        .ok_or_else(|| "Part not found".to_string())?;
    let name = st.project.parts[idx].name.clone();
    let step_data = solidcraft_kernel::step_export(&[&body], &name)
        .map_err(|e| format!("STEP bake failed: {e:?}"))?;
    let ev = tessellate_body(body)?;
    st.project.parts[idx].base = PartBase::ImportedStep {
        step_data: step_data.into(),
        body_index: 0,
        source_name: name,
    };
    st.project.parts[idx].steps.clear();
    st.cache.insert(part_id.to_string(), Ok(ev));
    Ok(())
}

impl AppState {
    fn get_solid_body(&self, part_id: &str) -> Result<Body, String> {
        let ev = self
            .cache
            .get(part_id)
            .ok_or_else(|| format!("Part '{part_id}' not found"))?
            .as_ref()
            .map_err(|e| e.clone())?;
        ev.body
            .clone()
            .ok_or_else(|| "This operation requires a solid B-Rep part (not an imported mesh)".into())
    }

    pub fn sketch_revolve(
        &mut self,
        shape: SketchShape,
        plane_origin: [f64; 3],
        u_axis: [f64; 3],
        v_axis: [f64; 3],
        normal: [f64; 3],
        axis_origin: [f64; 2],
        axis_dir: [f64; 2],
        angle_deg: f64,
        name: Option<String>,
    ) -> Result<String, String> {
        let body = build_revolve_body(
            &shape,
            plane_origin,
            u_axis,
            v_axis,
            normal,
            axis_origin,
            axis_dir,
            angle_deg,
        )?;
        let ev = tessellate_body(body)?;
        self.push_undo();
        let id = self.project.alloc_id("part");
        let n = self.project.parts.len() + 1;
        let part_name = name.unwrap_or_else(|| format!("Revolve {n}"));
        let color = self.project.next_color();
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
            base: PartBase::Revolve {
                shape,
                plane_origin,
                u_axis,
                v_axis,
                normal,
                axis_origin,
                axis_dir,
                angle_deg,
            },
            steps: Vec::new(),
            replica_group: None,
            replica_pose: None,
        });
        self.cache.insert(id.clone(), Ok(ev));
        self.record_history("revolve", "revolve", "Revolve", serde_json::json!({ "angle_deg": angle_deg }), Some(id.clone()), None, None);
        Ok(id)
    }

    pub fn sketch_loft(
        &mut self,
        sections: Vec<LoftSectionDto>,
        name: Option<String>,
    ) -> Result<String, String> {
        let body = build_loft_body(&sections)?;
        let ev = tessellate_body(body)?;
        self.push_undo();
        let id = self.project.alloc_id("part");
        let n = self.project.parts.len() + 1;
        let part_name = name.unwrap_or_else(|| format!("Loft {n}"));
        let color = self.project.next_color();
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
            base: PartBase::Loft { sections },
            steps: Vec::new(),
            replica_group: None,
            replica_pose: None,
        });
        self.cache.insert(id.clone(), Ok(ev));
        self.record_history("loft", "loft", "Loft", serde_json::json!({ "section_count": self.project.parts.iter().find(|p| p.id == id).map(|p| match &p.base { crate::model::PartBase::Loft { sections } => sections.len(), _ => 0 }).unwrap_or(0) }), Some(id.clone()), None, None);
        Ok(id)
    }

    pub fn shell_part(
        &mut self,
        part_id: &str,
        open_face_points: Vec<[f64; 3]>,
        thickness: f64,
    ) -> Result<(), String> {
        let op_id = self.project.alloc_id("op");
        self.apply_op(
            part_id,
            PartOp::Shell {
                id: op_id,
                open_face_points,
                thickness,
            },
        )
    }

    pub fn hole_wizard(
        &mut self,
        part_id: &str,
        hole_type: String,
        face_point: [f64; 3],
        normal: [f64; 3],
        diameter: f64,
        depth: f64,
        through: bool,
        cbore_dia: f64,
        cbore_depth: f64,
        csink_dia: f64,
        csink_angle: f64,
        thread_spec: Option<String>,
    ) -> Result<(), String> {
        let op_id = self.project.alloc_id("op");
        self.apply_op(
            part_id,
            PartOp::HoleWizard {
                id: op_id,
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
                thread_spec,
            },
        )
    }

    pub fn draft_part(
        &mut self,
        part_id: &str,
        face_points: Vec<[f64; 3]>,
        neutral_origin: [f64; 3],
        pull_dir: [f64; 3],
        angle_deg: f64,
    ) -> Result<(), String> {
        let op_id = self.project.alloc_id("op");
        self.apply_op(
            part_id,
            PartOp::Draft {
                id: op_id,
                face_points,
                neutral_origin,
                pull_dir,
                angle_deg,
            },
        )
    }

    pub fn direct_face_edit(
        &mut self,
        part_id: &str,
        mode: String,
        face_point: [f64; 3],
        face_index: usize,
        normal: [f64; 3],
        distance: f64,
        translate: [f64; 3],
    ) -> Result<(), String> {
        let op_id = self.project.alloc_id("op");
        self.apply_op(
            part_id,
            PartOp::DirectFaceEdit {
                id: op_id,
                mode,
                face_point,
                face_index,
                normal,
                distance,
                translate,
            },
        )
    }

    pub fn rib_emboss(
        &mut self,
        part_id: &str,
        mode: String,
        shape: SketchShape,
        plane_origin: [f64; 3],
        u_axis: [f64; 3],
        v_axis: [f64; 3],
        normal: [f64; 3],
        depth: f64,
    ) -> Result<(), String> {
        let op_id = self.project.alloc_id("op");
        self.apply_op(
            part_id,
            PartOp::RibEmboss {
                id: op_id,
                mode,
                shape,
                plane_origin,
                u_axis,
                v_axis,
                normal,
                depth,
            },
        )
    }

    pub fn thread_part(
        &mut self,
        part_id: &str,
        face_point: [f64; 3],
        axis: [f64; 3],
        diameter: f64,
        pitch: f64,
        length: f64,
        internal: bool,
        modeled: bool,
        designation: String,
    ) -> Result<(), String> {
        let op_id = self.project.alloc_id("op");
        self.apply_op(
            part_id,
            PartOp::Thread {
                id: op_id,
                face_point,
                axis,
                diameter,
                pitch,
                length,
                internal,
                modeled,
                designation,
            },
        )
    }

    pub fn boolean_combine(
        &mut self,
        target_id: &str,
        tool_ids: &[String],
        op: &str,
        keep_tools: bool,
    ) -> Result<String, String> {
        if tool_ids.is_empty() {
            return Err("Select at least one tool part".into());
        }
        let bool_op = match op {
            "union" => BoolOp::Union,
            "subtract" | "cut" => BoolOp::Cut,
            "intersect" => BoolOp::Intersect,
            _ => return Err(format!("Unknown boolean op: {op}")),
        };
        let mut cur = self.get_solid_body(target_id)?;
        for tid in tool_ids {
            if tid == target_id {
                continue;
            }
            let tool = self.get_solid_body(tid)?;
            cur = boolean(&cur, &tool, bool_op)
                .map_err(|e| format!("Boolean {op} failed: {e:?}"))?
                .ok_or_else(|| format!("Boolean {op} produced no overlapping/remaining solid"))?;
        }

        let mut tool_steps = Vec::new();
        for tid in tool_ids {
            if tid == target_id {
                continue;
            }
            let tool = self.get_solid_body(tid)?;
            tool_steps.push(crate::io::export_step(&[&tool], tid)?);
        }
        self.push_undo();
        let idx = self.project.parts.iter().position(|p| p.id == target_id).ok_or("Target part not found")?;
        if self.project.parts[idx].history_enabled {
            let op_id = self.project.alloc_id("op");
            let op = PartOp::Boolean {
                id: op_id,
                op: op.to_string(),
                tool_ids: tool_ids.to_vec(),
                tool_steps,
                keep_tools,
            };
            self.project.parts[idx].steps.push(op.clone());
            if let Err(e) = self.rebuild_part(target_id) {
                self.undo().ok();
                return Err(e);
            }
            self.record_part_op(target_id, &op);
        } else {
            replace_part_with_baked_body(self, target_id, cur)?;
            self.record_history("boolean_combine", "boolean", format!("Boolean {op}"), serde_json::json!({ "op": op, "tool_ids": tool_ids, "keep_tools": keep_tools }), Some(target_id.to_string()), None, None);
        }
        if !keep_tools {
            for tid in tool_ids {
                if tid != target_id {
                    self.project.parts.retain(|p| p.id != *tid);
                    self.cache.remove(tid);
                }
            }
            self.cleanup_replica_groups();
        }
        Ok(target_id.to_string())
    }

    pub fn split_body(
        &mut self,
        part_id: &str,
        plane_origin: [f64; 3],
        plane_normal: [f64; 3],
    ) -> Result<Vec<String>, String> {
        let body = self.get_solid_body(part_id)?;
        let n = normalize3(plane_normal)?;
        let plane = plane_from_point_normal(plane_origin, n)?;

        // Try native split_by_plane first; fallback to half-space boolean Cut + Intersect
        let pieces: Vec<Body> = match split_by_plane(&body, &plane) {
            Ok(v) if v.len() >= 2 => v,
            _ => {
                let sz = body_diag(&body) * 3.0 + 100.0;
                let half_reg = Region2 {
                    outer: Loop2 {
                        segs: vec![
                            Seg2::Line { a: Vec2::new(-sz, -sz), b: Vec2::new(sz, -sz) },
                            Seg2::Line { a: Vec2::new(sz, -sz), b: Vec2::new(sz, sz) },
                            Seg2::Line { a: Vec2::new(sz, sz), b: Vec2::new(-sz, sz) },
                            Seg2::Line { a: Vec2::new(-sz, sz), b: Vec2::new(-sz, -sz) },
                        ],
                    },
                    holes: vec![],
                };
                let half_box = extrude(&plane, &[half_reg], 0.0, sz)
                    .map_err(|e| format!("Split half-space failed: {e:?}"))?
                    .into_iter()
                    .next()
                    .ok_or_else(|| "Split half-space empty".to_string())?;
                let side_a = boolean(&body, &half_box, BoolOp::Intersect)
                    .map_err(|e| format!("Split side A failed: {e:?}"))?;
                let side_b = boolean(&body, &half_box, BoolOp::Cut)
                    .map_err(|e| format!("Split side B failed: {e:?}"))?;
                let mut out = Vec::new();
                if let Some(a) = side_a { out.push(a); }
                if let Some(b) = side_b { out.push(b); }
                out
            }
        };

        if pieces.len() < 2 {
            return Err("Split plane did not divide the part into two pieces".into());
        }

        let (base_name, color, mat) = {
            let p = self
                .project
                .parts
                .iter()
                .find(|p| p.id == part_id)
                .ok_or_else(|| "Part not found".to_string())?;
            (p.name.clone(), p.color.clone(), p.material.clone())
        };

        self.push_undo();
        let mut ids = Vec::new();
        let mut it = pieces.into_iter();
        let idx = self.project.parts.iter().position(|p| p.id == part_id).ok_or("Part not found")?;
        if self.project.parts[idx].history_enabled {
            let op_id = self.project.alloc_id("op");
            let op = PartOp::Split {
                id: op_id,
                plane_origin,
                plane_normal: n,
                keep_first: true,
            };
            self.project.parts[idx].steps.push(op.clone());
            if let Some(p) = self.project.parts.iter_mut().find(|p| p.id == part_id) {
                p.name = format!("{base_name} A");
            }
            if let Err(e) = self.rebuild_part(part_id) {
                self.undo().ok();
                return Err(e);
            }
            self.record_part_op(part_id, &op);
            ids.push(part_id.to_string());
            let _ = it.next(); // first piece is the kept history result
        } else if let Some(first) = it.next() {
            replace_part_with_baked_body(self, part_id, first)?;
            if let Some(p) = self.project.parts.iter_mut().find(|p| p.id == part_id) {
                p.name = format!("{base_name} A");
            }
            ids.push(part_id.to_string());
            self.record_history("split_body", "split", "Split Body", serde_json::json!({ "plane_origin": plane_origin, "plane_normal": n }), Some(part_id.to_string()), None, None);
        }
        for (i, piece) in it.enumerate() {
            let suffix = (b'B' + (i as u8).min(24)) as char;
            let new_color = self.project.next_color();
            let nid = bake_body_part(
                self,
                piece,
                format!("{base_name} {suffix}"),
                if i == 0 { new_color } else { color.clone() },
                mat.clone(),
            )?;
            self.record_history("split_body", "split", format!("Split Body {suffix}"), serde_json::json!({ "plane_origin": plane_origin, "plane_normal": n, "piece": suffix.to_string() }), Some(nid.clone()), None, None);
            ids.push(nid);
        }
        Ok(ids)
    }

    pub fn mirror_parts(
        &mut self,
        part_ids: &[String],
        plane_origin: [f64; 3],
        plane_normal: [f64; 3],
        keep_original: bool,
    ) -> Result<Vec<String>, String> {
        if part_ids.is_empty() {
            return Err("Select at least one part to mirror".into());
        }
        let n = normalize3(plane_normal)?;
        self.push_undo();
        let mut out_ids = Vec::new();

        for pid in part_ids {
            if keep_original {
                let Some(src) = self.project.parts.iter().find(|p| p.id == *pid).cloned() else {
                    continue;
                };
                let new_id = self.project.alloc_id("part");
                let op_id = self.project.alloc_id("op");
                let mut cloned = src;
                cloned.id = new_id.clone();
                cloned.name = format!("{} (Mirror)", cloned.name);
                cloned.replica_group = None;
                cloned.replica_pose = None;
                cloned.steps.push(PartOp::Mirror {
                    id: op_id,
                    plane_origin,
                    plane_normal: n,
                });
                self.project.parts.push(cloned);
                if let Err(e) = self.rebuild_part(&new_id) {
                    self.undo().ok();
                    return Err(e);
                }
                out_ids.push(new_id);
            } else {
                let op_id = self.project.alloc_id("op");
                if let Some(p) = self.project.parts.iter_mut().find(|p| p.id == *pid) {
                    p.steps.push(PartOp::Mirror {
                        id: op_id,
                        plane_origin,
                        plane_normal: n,
                    });
                }
                if let Err(e) = self.rebuild_part(pid) {
                    self.undo().ok();
                    return Err(e);
                }
                out_ids.push(pid.clone());
            }
        }
        self.record_history("mirror_3d", "mirror", "Mirror", serde_json::json!({ "part_ids": part_ids, "plane_origin": plane_origin, "plane_normal": n, "keep_original": keep_original }), out_ids.first().cloned(), None, None);
        Ok(out_ids)
    }

    pub fn pattern_3d(
        &mut self,
        part_id: &str,
        mode: &str,
        count_x: usize,
        spacing_x: f64,
        count_y: usize,
        spacing_y: f64,
        count_z: usize,
        spacing_z: f64,
        axis_origin: [f64; 3],
        axis_dir: [f64; 3],
        total_angle_deg: f64,
        path_points: &[[f64; 3]],
    ) -> Result<Vec<String>, String> {
        let src = self
            .project
            .parts
            .iter()
            .find(|p| p.id == part_id)
            .cloned()
            .ok_or_else(|| "Part not found".to_string())?;

        let mut transforms: Vec<([f64; 3], Option<([f64; 3], [f64; 3], f64)>)> = Vec::new();
        match mode {
            "linear" => {
                let cx = count_x.clamp(1, 20);
                let cy = count_y.clamp(1, 20);
                let cz = count_z.clamp(1, 20);
                if cx * cy * cz > 64 {
                    return Err("Pattern limited to 64 instances at once".into());
                }
                for ix in 0..cx {
                    for iy in 0..cy {
                        for iz in 0..cz {
                            if ix == 0 && iy == 0 && iz == 0 {
                                continue;
                            }
                            let eff_sx = if spacing_x.abs() < 1e-3 && spacing_y.abs() < 1e-3 && spacing_z.abs() < 1e-3 { 100.0 } else { spacing_x };
                            transforms.push((
                                [
                                    ix as f64 * eff_sx,
                                    iy as f64 * spacing_y,
                                    iz as f64 * spacing_z,
                                ],
                                None,
                            ));
                        }
                    }
                }
            }
            "circular" => {
                let n = count_x.clamp(2, 36);
                let ax = normalize3(axis_dir)?;
                let step = if (total_angle_deg.abs() - 360.0).abs() < 1e-3 {
                    total_angle_deg / (n as f64)
                } else {
                    total_angle_deg / ((n - 1).max(1) as f64)
                };
                let mut pivot = axis_origin;
                if let Some(Ok(ev)) = self.cache.get(part_id) {
                    let cx = (ev.bbox_min[0] + ev.bbox_max[0]) * 0.5;
                    let cy = (ev.bbox_min[1] + ev.bbox_max[1]) * 0.5;
                    let dist_xy = ((cx - pivot[0]).powi(2) + (cy - pivot[1]).powi(2)).sqrt();
                    if dist_xy < 1.0 && spacing_x.abs() > 1.0 {
                        pivot[0] -= spacing_x;
                    }
                }
                for i in 1..n {
                    transforms.push(([0.0, 0.0, 0.0], Some((pivot, ax, step * i as f64))));
                }
            }
            "path" => {
                if path_points.len() < 2 {
                    return Err("Path pattern requires at least 2 points".into());
                }
                let p0 = path_points[0];
                for p in path_points.iter().skip(1).take(32) {
                    transforms.push(([p[0] - p0[0], p[1] - p0[1], p[2] - p0[2]], None));
                }
            }
            _ => return Err(format!("Unknown pattern mode: {mode}")),
        }

        if transforms.is_empty() {
            return Err("Pattern produced no new instances (increase count > 1)".into());
        }

        self.push_undo();
        let mut created = Vec::new();
        for (i, (delta, rot)) in transforms.into_iter().enumerate() {
            let new_id = self.project.alloc_id("part");
            let op_id = self.project.alloc_id("op");
            let mut copy = src.clone();
            copy.id = new_id.clone();
            let mut seq = i + 2;
            copy.name = loop {
                let cand = format!("{} #{}", src.name, seq);
                if !self.project.parts.iter().any(|p| p.name == cand) {
                    break cand;
                }
                seq += 1;
            };
            copy.replica_group = None;
            copy.replica_pose = None;
            let (rp, ra, rdeg) = match rot {
                Some((p, a, deg)) => (Some(p), Some(a), deg),
                None => (None, None, 0.0),
            };
            copy.steps.push(PartOp::Transform {
                id: op_id,
                dx: delta[0],
                dy: delta[1],
                dz: delta[2],
                rotate_pivot: rp,
                rotate_axis: ra,
                rotate_angle_deg: rdeg,
            });
            self.project.parts.push(copy);
            if let Err(e) = self.rebuild_part(&new_id) {
                self.undo().ok();
                return Err(e);
            }
            created.push(new_id);
        }
        self.record_history("pattern_3d", "pattern", "Pattern", serde_json::json!({
            "part_id": part_id, "mode": mode, "count_x": count_x, "spacing_x": spacing_x,
            "count_y": count_y, "spacing_y": spacing_y, "count_z": count_z, "spacing_z": spacing_z,
            "axis_origin": axis_origin, "axis_dir": axis_dir, "total_angle_deg": total_angle_deg,
            "path_points": path_points,
        }), Some(part_id.to_string()), None, None);
        Ok(created)
    }

    pub fn align_parts(
        &mut self,
        source_id: &str,
        source_point: [f64; 3],
        source_normal: [f64; 3],
        target_point: [f64; 3],
        target_normal: [f64; 3],
        flip: bool,
    ) -> Result<(), String> {
        let sn = normalize3(source_normal)?;
        let mut tn = normalize3(target_normal)?;
        // Default mate: source normal opposes target normal (flush mating faces)
        if !flip {
            tn = [-tn[0], -tn[1], -tn[2]];
        }
        let cos_a = dot3(sn, tn).clamp(-1.0, 1.0);
        let angle_deg = cos_a.acos().to_degrees();
        let mut rot_spec = None;
        let mut moved_src = source_point;

        if angle_deg > 0.01 {
            let mut ax = cross3(sn, tn);
            let ax_len = (ax[0] * ax[0] + ax[1] * ax[1] + ax[2] * ax[2]).sqrt();
            if ax_len < 1e-6 {
                // 180-degree flip: pick any perpendicular axis
                ax = if sn[2].abs() < 0.9 {
                    cross3(sn, [0.0, 0.0, 1.0])
                } else {
                    cross3(sn, [1.0, 0.0, 0.0])
                };
            }
            let ax = normalize3(ax)?;
            rot_spec = Some(crate::model::RotateSpec {
                pivot: source_point,
                axis: ax,
                angle_deg,
            });
            // Pivot is source_point, so source_point stays at source_point after rotation!
            moved_src = source_point;
        }
        let dx = target_point[0] - moved_src[0];
        let dy = target_point[1] - moved_src[1];
        let dz = target_point[2] - moved_src[2];
        self.transform_part(source_id, dx, dy, dz, rot_spec, false)?;
        self.record_history("align", "align", "Align", serde_json::json!({
            "source_id": source_id, "source_point": source_point, "source_normal": source_normal,
            "target_point": target_point, "target_normal": target_normal, "flip": flip,
        }), Some(source_id.to_string()), None, None);
        Ok(())
    }

    pub fn woodwork_joint(
        &mut self,
        joint_type: &str,
        part_a_id: &str,
        part_b_id: Option<&str>,
        bit_diameter: f64,
        tooth_count: usize,
        tooth_depth: f64,
        clearance: f64,
        edge_axis: &str,
        corner_points: &[[f64; 3]],
    ) -> Result<Vec<String>, String> {
        if matches!(joint_type, "dovetail" | "through_dovetail" | "half_blind_dovetail" | "sliding_dovetail") {
            let bid = part_b_id.ok_or_else(|| "Dovetail needs a mating board".to_string())?;
            let mut opts = crate::dovetail::DovetailOpts::default();
            opts.count = tooth_count.clamp(1, 16);
            opts.bit_diameter = bit_diameter;
            if joint_type == "half_blind_dovetail" {
                opts.variant = "half_blind".into();
            } else if joint_type == "sliding_dovetail" {
                opts.variant = "sliding".into();
            }
            // CNC-realistic dovetails default to Chip's 14° / 1/2" bit when the bit is a dovetail size.
            if bit_diameter >= 12.0 {
                opts.cnc = true;
                opts.bit_diameter = bit_diameter;
            }
            self.joinery(
                "dovetail",
                part_a_id,
                bid,
                clearance,
                tooth_depth,
                false,
                bit_diameter,
                tooth_count,
                None,
                &opts,
                false,
            )?;
            return Ok(vec![part_a_id.to_string(), bid.to_string()]);
        }
        let body = self.get_solid_body(part_a_id)?;
        let next = apply_woodwork_to_body(&body, joint_type, bit_diameter, tooth_count, tooth_depth, clearance, edge_axis, corner_points, "a")?;
        self.push_undo();
        let mut touched = vec![part_a_id.to_string()];
        let idx = self.project.parts.iter().position(|p| p.id == part_a_id).ok_or("Part not found")?;
        if self.project.parts[idx].history_enabled {
            let op_id = self.project.alloc_id("op");
            let op = PartOp::Woodwork {
                id: op_id,
                joint_type: joint_type.to_string(),
                bit_diameter,
                tooth_count,
                tooth_depth,
                clearance,
                edge_axis: edge_axis.to_string(),
                corner_points: corner_points.to_vec(),
                role: "a".into(),
            };
            self.project.parts[idx].steps.push(op.clone());
            if let Err(e) = self.rebuild_part(part_a_id) {
                self.undo().ok();
                return Err(e);
            }
            self.record_part_op(part_a_id, &op);
        } else {
            replace_part_with_baked_body(self, part_a_id, next)?;
            self.record_history("woodwork_joints", "woodwork", format!("Woodwork {joint_type}"), serde_json::json!({ "joint_type": joint_type, "bit_diameter": bit_diameter }), Some(part_a_id.to_string()), None, None);
        }
        if let Some(bid) = part_b_id {
            if bid != part_a_id {
                if let Ok(body_b) = self.get_solid_body(bid) {
                    if let Ok(next_b) = apply_woodwork_to_body(&body_b, joint_type, bit_diameter, tooth_count, tooth_depth, clearance, edge_axis, corner_points, "b") {
                        let bidx = self.project.parts.iter().position(|p| p.id == bid);
                        if let Some(bidx) = bidx {
                            if self.project.parts[bidx].history_enabled {
                                let op_id = self.project.alloc_id("op");
                                let op = PartOp::Woodwork {
                                    id: op_id,
                                    joint_type: joint_type.to_string(),
                                    bit_diameter,
                                    tooth_count,
                                    tooth_depth,
                                    clearance,
                                    edge_axis: edge_axis.to_string(),
                                    corner_points: corner_points.to_vec(),
                                    role: "b".into(),
                                };
                                self.project.parts[bidx].steps.push(op.clone());
                                if self.rebuild_part(bid).is_ok() {
                                    self.record_part_op(bid, &op);
                                    touched.push(bid.to_string());
                                }
                            } else if replace_part_with_baked_body(self, bid, next_b).is_ok() {
                                touched.push(bid.to_string());
                            }
                        }
                    }
                }
            }
        }
        Ok(touched)
    }
}

/// Re-apply a stored woodwork joint onto the current body.
pub fn apply_woodwork_to_body(
    body: &Body,
    joint_type: &str,
    bit_diameter: f64,
    tooth_count: usize,
    tooth_depth: f64,
    clearance: f64,
    edge_axis: &str,
    corner_points: &[[f64; 3]],
    role: &str,
) -> Result<Body, String> {
    let mut body = body.clone();
    match joint_type {
            "dogbone" => {
                if role == "b" {
                    return Ok(body);
                }
                let m = measure(&body).map_err(|e| format!("Measure failed: {e:?}"))?;
                let r = (bit_diameter.max(1.0)) * 0.5;
                let z0 = m.bbox.min.z - 1.0;
                let h = (m.bbox.max.z - m.bbox.min.z) + 2.0;
                let pts: Vec<[f64; 3]> = if !corner_points.is_empty() {
                    corner_points.to_vec()
                } else {
                    let inset = r * 2.5;
                    vec![
                        [m.bbox.min.x + inset, m.bbox.min.y + inset, z0],
                        [m.bbox.max.x - inset, m.bbox.min.y + inset, z0],
                        [m.bbox.max.x - inset, m.bbox.max.y - inset, z0],
                        [m.bbox.min.x + inset, m.bbox.max.y - inset, z0],
                    ]
                };
                for pt in pts {
                    let cyl = cylinder(Vec3::new(pt[0], pt[1], z0), Vec3::Z, r, h)
                        .map_err(|e| format!("Dogbone cylinder failed: {e:?}"))?;
                    if let Ok(Some(next)) = boolean(&body, &cyl, BoolOp::Cut) {
                        body = next;
                    }
                }
                Ok(body)
            }
            "finger_joint" => {
                let m = measure(&body).map_err(|e| format!("Measure failed: {e:?}"))?;
                let n = tooth_count.clamp(2, 30);
                let depth = tooth_depth.max(2.0);
                let tol = clearance.clamp(0.0, 2.0);
                let (min_x, max_x) = (m.bbox.min.x, m.bbox.max.x);
                let (min_y, max_y) = (m.bbox.min.y, m.bbox.max.y);
                let (min_z, max_z) = (m.bbox.min.z, m.bbox.max.z);
                let span = if edge_axis == "y" { max_y - min_y } else { max_x - min_x };
                let tooth_w = span / (n as f64);
                let odd = role != "b";
                for i in 0..n {
                    let take = if odd { i % 2 == 1 } else { i % 2 == 0 };
                    if !take { continue; }
                    let (a, b) = if role == "b" {
                        if edge_axis == "y" {
                            (
                                Vec3::new(m.bbox.min.x - 1.0, min_y + i as f64 * tooth_w - tol * 0.5, m.bbox.min.z - 1.0),
                                Vec3::new(m.bbox.min.x + depth, min_y + (i + 1) as f64 * tooth_w + tol * 0.5, m.bbox.max.z + 1.0),
                            )
                        } else {
                            (
                                Vec3::new(min_x + i as f64 * tooth_w - tol * 0.5, m.bbox.min.y - 1.0, m.bbox.min.z - 1.0),
                                Vec3::new(min_x + (i + 1) as f64 * tooth_w + tol * 0.5, m.bbox.min.y + depth, m.bbox.max.z + 1.0),
                            )
                        }
                    } else if edge_axis == "y" {
                        (
                            Vec3::new(max_x - depth, min_y + i as f64 * tooth_w - tol * 0.5, min_z - 1.0),
                            Vec3::new(max_x + 1.0, min_y + (i + 1) as f64 * tooth_w + tol * 0.5, max_z + 1.0),
                        )
                    } else {
                        (
                            Vec3::new(min_x + i as f64 * tooth_w - tol * 0.5, max_y - depth, min_z - 1.0),
                            Vec3::new(min_x + (i + 1) as f64 * tooth_w + tol * 0.5, max_y + 1.0, max_z + 1.0),
                        )
                    };
                    if let Ok(slot) = box_solid(a, b) {
                        if let Ok(Some(next)) = boolean(&body, &slot, BoolOp::Cut) {
                            body = next;
                        }
                    }
                }
                Ok(body)
            }
            "tab_slot" => {
                let m = measure(&body).map_err(|e| format!("Measure failed: {e:?}"))?;
                let n = tooth_count.clamp(1, 12);
                let tab_len = tooth_depth.max(2.0);
                let tol = clearance.clamp(0.0, 2.0);
                let span_x = m.bbox.max.x - m.bbox.min.x;
                let tab_w = (span_x / ((2 * n + 1) as f64)).max(3.0);
                let thick = (m.bbox.max.z - m.bbox.min.z).max(2.0);
                for i in 0..n {
                    let x0 = m.bbox.min.x + ((2 * i + 1) as f64) * tab_w;
                    let x1 = x0 + tab_w;
                    if role == "b" {
                        if let Ok(mortise) = box_solid(
                            Vec3::new(x0 - tol, m.bbox.max.y - 0.5, m.bbox.min.z - tol),
                            Vec3::new(x1 + tol, m.bbox.max.y + tab_len + 1.0, m.bbox.min.z + thick + tol),
                        ) {
                            if let Ok(Some(next)) = boolean(&body, &mortise, BoolOp::Cut) {
                                body = next;
                            }
                        }
                    } else {
                        let tab = box_solid(
                            Vec3::new(x0, m.bbox.max.y - 0.5, m.bbox.min.z),
                            Vec3::new(x1, m.bbox.max.y + tab_len, m.bbox.min.z + thick),
                        )
                        .map_err(|e| format!("Tab box failed: {e:?}"))?;
                        if let Ok(Some(next)) = boolean(&body, &tab, BoolOp::Union) {
                            body = next;
                        }
                    }
                }
                Ok(body)
            }
            other => Err(format!("Unknown woodwork joint type: {other}")),
        }
}

/// Split `body` and keep the first or second piece.
pub fn apply_split_keep(body: &Body, plane_origin: [f64; 3], plane_normal: [f64; 3], keep_first: bool) -> Result<Body, String> {
    let n = normalize3(plane_normal)?;
    let plane = plane_from_point_normal(plane_origin, n)?;
    let pieces: Vec<Body> = match split_by_plane(body, &plane) {
        Ok(v) if v.len() >= 2 => v,
        _ => {
            let sz = body_diag(body) * 3.0 + 100.0;
            let half_reg = Region2 {
                outer: Loop2 {
                    segs: vec![
                        Seg2::Line { a: Vec2::new(-sz, -sz), b: Vec2::new(sz, -sz) },
                        Seg2::Line { a: Vec2::new(sz, -sz), b: Vec2::new(sz, sz) },
                        Seg2::Line { a: Vec2::new(sz, sz), b: Vec2::new(-sz, sz) },
                        Seg2::Line { a: Vec2::new(-sz, sz), b: Vec2::new(-sz, -sz) },
                    ],
                },
                holes: vec![],
            };
            let half_box = extrude(&plane, &[half_reg], 0.0, sz)
                .map_err(|e| format!("Split half-space failed: {e:?}"))?
                .into_iter()
                .next()
                .ok_or_else(|| "Split half-space empty".to_string())?;
            let side_a = boolean(body, &half_box, BoolOp::Intersect)
                .map_err(|e| format!("Split side A failed: {e:?}"))?;
            let side_b = boolean(body, &half_box, BoolOp::Cut)
                .map_err(|e| format!("Split side B failed: {e:?}"))?;
            let mut out = Vec::new();
            if let Some(a) = side_a { out.push(a); }
            if let Some(b) = side_b { out.push(b); }
            out
        }
    };
    if pieces.len() < 2 {
        return Err("Split plane did not divide the part into two pieces".into());
    }
    let idx = if keep_first { 0 } else { 1.min(pieces.len() - 1) };
    pieces.into_iter().nth(idx).ok_or_else(|| "Split produced no piece".into())
}

impl AppState {
    pub fn add_text_3d(
        &mut self,
        text: String,
        height: f64,
        depth: f64,
        origin: [f64; 3],
        u_axis: [f64; 3],
        v_axis: [f64; 3],
        normal: [f64; 3],
    ) -> Result<String, String> {
        let _ = build_text_3d_body(&text, height, depth, origin, u_axis, v_axis, normal)?;
        self.push_undo();
        let id = self.project.alloc_id("part");
        let color = self.project.next_color();
        let name = format!("Text: {}", text.trim().chars().take(18).collect::<String>());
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
            base: PartBase::Text3d {
                text: text.clone(),
                height,
                depth,
                origin,
                u_axis,
                v_axis,
                normal,
            },
            steps: Vec::new(),
            replica_group: None,
            replica_pose: None,
        });
        if let Err(e) = self.rebuild_part(&id) {
            self.undo().ok();
            return Err(e);
        }
        self.record_history("text_tool", "text3d", format!("Text {text}"), serde_json::json!({ "text": text, "height": height, "depth": depth, "origin": origin }), Some(id.clone()), None, None);
        Ok(id)
    }

    pub fn import_mesh_bytes(&mut self, bytes: &[u8], filename: &str) -> Result<String, String> {
        let lower = filename.to_ascii_lowercase();
        let mut mesh = if lower.ends_with(".obj") {
            let text = std::str::from_utf8(bytes)
                .map_err(|_| "OBJ file must be valid UTF-8".to_string())?;
            mesh_io::parse_obj(text)?
        } else {
            mesh_io::parse_stl(bytes)?
        };
        crate::mesh_bin::optimize_imported_mesh(&mut mesh.positions, &mut mesh.normals, &mut mesh.indices);
        let stem = filename
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or("Mesh")
            .trim_end_matches(".stl")
            .trim_end_matches(".STL")
            .trim_end_matches(".obj")
            .trim_end_matches(".OBJ");
        let name = if stem.is_empty() { "Imported Mesh".to_string() } else { stem.to_string() };

        self.push_undo();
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
                positions: mesh.positions,
                normals: mesh.normals,
                indices: mesh.indices,
                source_name: name,
                mesh_bin: None,
            },
            steps: Vec::new(),
            replica_group: None,
            replica_pose: None,
        });
        self.rebuild_part(&id)?;
        self.record_history("mesh_slicer", "mesh", format!("Import {filename}"), serde_json::json!({ "filename": filename }), Some(id.clone()), None, None);
        Ok(id)
    }

    /// Store a repaired mesh and its analytic face metadata on an imported mesh part.
    pub fn apply_mesh_solid(&mut self, part_id: &str, solid: &crate::mesh_solid::SolidMesh) -> Result<(), String> {
        let part = self
            .project
            .parts
            .iter_mut()
            .find(|p| p.id == part_id)
            .ok_or_else(|| format!("Part not found: {part_id}"))?;
        match &mut part.base {
            PartBase::Mesh { positions, normals, indices, .. } => {
                *positions = solid.positions.clone();
                *normals = solid.normals.clone();
                *indices = solid.indices.clone();
            }
            _ => return Err("Convert to Solid works on imported mesh parts".into()),
        }
        let mut meta = self.project.scene_meta.clone().unwrap_or_else(|| serde_json::json!({}));
        if !meta.is_object() {
            meta = serde_json::json!({});
        }
        meta["meshSolids"][part_id] = serde_json::json!({
            "faces": solid.faces,
            "analytics": solid.analytics,
            "welded_vertices": solid.welded_vertices,
            "dropped_triangles": solid.dropped_triangles,
        });
        self.project.scene_meta = Some(meta);
        self.rebuild_part(part_id)
    }

    pub fn convert_part_to_solid(&mut self, part_id: &str) -> Result<(), String> {
        let part = self.project.parts.iter().find(|p| p.id == part_id).ok_or_else(|| format!("Part not found: {part_id}"))?;
        let mesh = match &part.base {
            PartBase::Mesh { positions, normals, indices, .. } => crate::mesh_io::ImportedMesh {
                positions: positions.clone(),
                normals: normals.clone(),
                indices: indices.clone(),
                edges: Vec::new(),
                bbox_min: [0.0; 3],
                bbox_max: [0.0; 3],
                volume: 0.0,
                area: 0.0,
            },
            _ => return Err("Convert to Solid works on imported mesh parts".into()),
        };
        let solid = crate::mesh_solid::mesh_to_solid(&mesh)?;
        self.push_undo();
        self.apply_mesh_solid(part_id, &solid)?;
        self.record_history("mesh_slicer", "mesh", "Convert to Solid", serde_json::json!({ "part_id": part_id }), Some(part_id.to_string()), None, None);
        Ok(())
    }

    pub fn mass_properties(
        &self,
        part_ids: Option<&[String]>,
        density_g_cm3: f64,
        check_interference: bool,
    ) -> MassPropsReportDto {
        let d = if density_g_cm3.is_finite() && density_g_cm3 > 0.0 {
            density_g_cm3
        } else {
            0.70 // Default hardwood/plywood g/cm^3
        };
        let mut selected: Vec<(&Part, &EvaluatedPart)> = Vec::new();
        for p in &self.project.parts {
            if let Some(ids) = part_ids {
                if !ids.is_empty() && !ids.iter().any(|x| x == &p.id) {
                    continue;
                }
            } else if !p.visible {
                continue;
            }
            if let Some(Ok(ev)) = self.cache.get(&p.id) {
                selected.push((p, ev));
            }
        }

        let mut total_vol = 0.0;
        let mut total_area = 0.0;
        let mut weighted_c = [0.0; 3];
        let mut parts_dto = Vec::with_capacity(selected.len());

        for &(p, ev) in &selected {
            let weight_g = (ev.volume / 1000.0) * d;
            total_vol += ev.volume;
            total_area += ev.surface_area;
            for k in 0..3 {
                weighted_c[k] += ev.centroid[k] * ev.volume;
            }
            parts_dto.push(PartMassDto {
                id: p.id.clone(),
                name: p.name.clone(),
                volume_mm3: ev.volume,
                area_mm2: ev.surface_area,
                bbox_min: ev.bbox_min,
                bbox_max: ev.bbox_max,
                centroid: ev.centroid,
                weight_g,
            });
        }

        let combined_centroid = if total_vol > 1e-9 {
            [
                weighted_c[0] / total_vol,
                weighted_c[1] / total_vol,
                weighted_c[2] / total_vol,
            ]
        } else {
            [0.0, 0.0, 0.0]
        };

        let mut interferences = Vec::new();
        if check_interference && selected.len() >= 2 {
            for i in 0..selected.len() {
                for j in (i + 1)..selected.len() {
                    let (pa, eva) = selected[i];
                    let (pb, evb) = selected[j];
                    let clearance = aabb_distance(eva.bbox_min, eva.bbox_max, evb.bbox_min, evb.bbox_max);
                    let mut overlap_vol = 0.0;
                    if clearance <= 1e-3 {
                        if let (Some(ba), Some(bb)) = (&eva.body, &evb.body) {
                            if let Ok(Some(inter)) = boolean(ba, bb, BoolOp::Intersect) {
                                if let Ok(m) = measure(&inter) {
                                    overlap_vol = m.volume.max(0.0);
                                }
                            }
                        }
                    }
                    interferences.push(InterferenceDto {
                        part_a_id: pa.id.clone(),
                        part_a_name: pa.name.clone(),
                        part_b_id: pb.id.clone(),
                        part_b_name: pb.name.clone(),
                        intersects: overlap_vol > 0.01,
                        overlap_volume_mm3: overlap_vol,
                        min_clearance_mm: if overlap_vol > 0.01 { 0.0 } else { clearance },
                    });
                }
            }
        }

        MassPropsReportDto {
            density_g_cm3: d,
            total_volume_mm3: total_vol,
            total_area_mm2: total_area,
            total_weight_g: (total_vol / 1000.0) * d,
            combined_centroid,
            parts: parts_dto,
            interferences,
        }
    }

    pub fn export_2d_segments(&self, part_id: Option<&str>, view: &str) -> Vec<([f64; 2], [f64; 2])> {
        let mut segs = Vec::new();
        for p in &self.project.parts {
            if let Some(pid) = part_id {
                if p.id != pid { continue; }
            } else if !p.visible {
                continue;
            }
            if let Some(Ok(ev)) = self.cache.get(&p.id) {
                for chunk in ev.mesh.edges.chunks_exact(6) {
                    let a = project_pt([chunk[0] as f64, chunk[1] as f64, chunk[2] as f64], view);
                    let b = project_pt([chunk[3] as f64, chunk[4] as f64, chunk[5] as f64], view);
                    if (a[0] - b[0]).hypot(a[1] - b[1]) > 0.05 {
                        segs.push((a, b));
                    }
                }
            }
        }
        segs
    }

    pub fn shop_drawing_views(&self) -> ShopDrawingDto {
        let view_names = [("Top (XY)", "top"), ("Front (XZ)", "front"), ("Right (YZ)", "right"), ("Isometric", "iso")];
        let mut views = Vec::new();
        for (label, key) in view_names {
            let segs = self.export_2d_segments(None, key);
            let mut min_x = f64::INFINITY;
            let mut max_x = f64::NEG_INFINITY;
            let mut min_y = f64::INFINITY;
            let mut max_y = f64::NEG_INFINITY;
            let mut lines = Vec::with_capacity(segs.len());
            for (a, b) in segs {
                for pt in [a, b] {
                    if pt[0] < min_x { min_x = pt[0]; }
                    if pt[0] > max_x { max_x = pt[0]; }
                    if pt[1] < min_y { min_y = pt[1]; }
                    if pt[1] > max_y { max_y = pt[1]; }
                }
                lines.push([a[0], a[1], b[0], b[1]]);
            }
            if !min_x.is_finite() {
                min_x = 0.0; max_x = 100.0; min_y = 0.0; max_y = 100.0;
            }
            views.push(DrawingViewDto {
                name: label.into(),
                width: (max_x - min_x).max(1.0),
                height: (max_y - min_y).max(1.0),
                min_x,
                min_y,
                lines,
            });
        }

        // Group BOM rows by rounded dimensions + material
        let mut bom: Vec<BomRowDto> = Vec::new();
        for p in &self.project.parts {
            if !p.visible { continue; }
            if let Some(Ok(ev)) = self.cache.get(&p.id) {
                let w = ev.bbox_max[0] - ev.bbox_min[0];
                let d = ev.bbox_max[1] - ev.bbox_min[1];
                let h = ev.bbox_max[2] - ev.bbox_min[2];
                let mat = p.material.clone().unwrap_or_else(|| "Unspecified".into());
                if let Some(existing) = bom.iter_mut().find(|r| {
                    r.material == mat
                        && (r.width_mm - w).abs() < 0.2
                        && (r.depth_mm - d).abs() < 0.2
                        && (r.height_mm - h).abs() < 0.2
                        && r.part_name.split(" #").next() == p.name.split(" #").next()
                }) {
                    existing.qty += 1;
                } else {
                    bom.push(BomRowDto {
                        part_name: p.name.clone(),
                        qty: 1,
                        width_mm: w,
                        depth_mm: d,
                        height_mm: h,
                        material: mat,
                        volume_mm3: ev.volume,
                    });
                }
            }
        }

        ShopDrawingDto {
            project_name: self.project.name.clone(),
            views,
            bom,
        }
    }
}

fn project_pt(p: [f64; 3], view: &str) -> [f64; 2] {
    match view {
        "front" => [p[0], p[2]],
        "right" => [p[1], p[2]],
        "iso" => {
            let c30 = 0.8660254037844386;
            let s30 = 0.5;
            [(p[0] - p[1]) * c30, (p[0] + p[1]) * s30 * 0.5 + p[2] * 0.8660254]
        }
        _ => [p[0], p[1]], // top
    }
}

fn aabb_distance(a_min: [f64; 3], a_max: [f64; 3], b_min: [f64; 3], b_max: [f64; 3]) -> f64 {
    let mut sq = 0.0;
    for k in 0..3 {
        let gap = if a_max[k] < b_min[k] {
            b_min[k] - a_max[k]
        } else if b_max[k] < a_min[k] {
            a_min[k] - b_max[k]
        } else {
            0.0
        };
        sq += gap * gap;
    }
    sq.sqrt()
}

#[cfg(test)]
mod tests_v014 {
    use super::*;
    use crate::dxf_svg::{export_dxf_segments, export_svg_segments, parse_dxf, parse_svg};
    use crate::params::eval_expr;
    use std::collections::HashMap;

    #[test]
    fn revolve_and_loft_solids() {
        let mut app = AppState::new();
        let rev_id = app
            .sketch_revolve(
                SketchShape::Rect { u_min: 10.0, u_max: 25.0, v_min: 0.0, v_max: 30.0 },
                [0.0, 0.0, 0.0],
                [1.0, 0.0, 0.0],
                [0.0, 0.0, 1.0],
                [0.0, 1.0, 0.0],
                [0.0, 0.0],
                [0.0, 1.0],
                360.0,
                Some("Ring".into()),
            )
            .unwrap();
        let rev_vol = app.cache.get(&rev_id).unwrap().as_ref().unwrap().volume;
        let expected = std::f64::consts::PI * (25.0 * 25.0 - 10.0 * 10.0) * 30.0;
        assert!((rev_vol - expected).abs() / expected < 0.03, "rev_vol={rev_vol} expected={expected}");

        let loft_id = app
            .sketch_loft(
                vec![
                    LoftSectionDto {
                        shape: SketchShape::Rect { u_min: -20.0, u_max: 20.0, v_min: -20.0, v_max: 20.0 },
                        plane_origin: [0.0, 0.0, 0.0],
                        u_axis: [1.0, 0.0, 0.0],
                        v_axis: [0.0, 1.0, 0.0],
                        normal: [0.0, 0.0, 1.0],
                    },
                    LoftSectionDto {
                        shape: SketchShape::Rect { u_min: -10.0, u_max: 10.0, v_min: -10.0, v_max: 10.0 },
                        plane_origin: [0.0, 0.0, 40.0],
                        u_axis: [1.0, 0.0, 0.0],
                        v_axis: [0.0, 1.0, 0.0],
                        normal: [0.0, 0.0, 1.0],
                    },
                ],
                Some("Frustum".into()),
            )
            .unwrap();
        let loft_vol = app.cache.get(&loft_id).unwrap().as_ref().unwrap().volume;
        assert!(loft_vol > 30_000.0 && loft_vol < 45_000.0, "loft_vol={loft_vol}");
    }

    #[test]
    fn shell_and_hole_wizard() {
        let mut app = AppState::new_with_starter_box();
        let box_id = app.project.parts[0].id.clone(); // 100x60x20
        let v0 = app.cache.get(&box_id).unwrap().as_ref().unwrap().volume;
        app.shell_part(&box_id, vec![[50.0, 30.0, 20.0]], 3.0).unwrap();
        let v1 = app.cache.get(&box_id).unwrap().as_ref().unwrap().volume;
        assert!(v1 < v0 * 0.6, "shelled vol {v1} should be much less than {v0}");

        let box2 = app.add_box(Some("Plate".into()), 60.0, 60.0, 20.0, [200.0, 0.0, 0.0]).unwrap();
        let pv0 = app.cache.get(&box2).unwrap().as_ref().unwrap().volume;
        app.hole_wizard(
            &box2,
            "counterbore".into(),
            [230.0, 30.0, 20.0],
            [0.0, 0.0, 1.0],
            8.0,
            20.0,
            true,
            16.0,
            6.0,
            0.0,
            90.0,
            None,
        )
        .unwrap();
        let pv1 = app.cache.get(&box2).unwrap().as_ref().unwrap().volume;
        assert!(pv1 < pv0 - 1500.0, "counterbore cut vol {pv1} vs {pv0}");
    }

    #[test]
    fn boolean_split_mirror_pattern_align() {
        let mut app = AppState::new_with_starter_box();
        let a = app.project.parts[0].id.clone(); // 100x60x20 at [0,0,0]
        let b = app.add_box(Some("Overlap".into()), 40.0, 40.0, 40.0, [30.0, 10.0, -5.0]).unwrap();
        let v_before = app.cache.get(&a).unwrap().as_ref().unwrap().volume;
        app.boolean_combine(&a, &[b], "subtract", false).unwrap();
        let v_after = app.cache.get(&a).unwrap().as_ref().unwrap().volume;
        assert!(v_after < v_before - 20_000.0);

        let split_ids = app.split_body(&a, [50.0, 30.0, 10.0], [1.0, 0.0, 0.0]).unwrap();
        assert_eq!(split_ids.len(), 2);

        let mirrored = app.mirror_parts(&[split_ids[0].clone()], [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], true).unwrap();
        assert_eq!(mirrored.len(), 1);

        let pat = app.pattern_3d(&mirrored[0], "linear", 3, 120.0, 1, 0.0, 1, 0.0, [0.0; 3], [0.0, 0.0, 1.0], 360.0, &[]).unwrap();
        assert_eq!(pat.len(), 2);
    }

    #[test]
    fn woodwork_mass_dxf_svg_mesh_params() {
        let mut app = AppState::new_with_starter_box();
        let a = app.project.parts[0].id.clone();
        let v0 = app.cache.get(&a).unwrap().as_ref().unwrap().volume;
        app.woodwork_joint("dogbone", &a, None, 6.35, 5, 19.0, 0.1, "x", &[]).unwrap();
        let v1 = app.cache.get(&a).unwrap().as_ref().unwrap().volume;
        assert!(v1 < v0);

        let mass = app.mass_properties(None, 0.72, true);
        assert!(mass.total_volume_mm3 > 1000.0 && mass.total_weight_g > 0.5);

        let segs = app.export_2d_segments(None, "top");
        let dxf = export_dxf_segments(&segs);
        let svg = export_svg_segments(&segs, "Test");
        assert!(dxf.contains("ENTITIES") && svg.contains("<svg"));
        let parsed_dxf = parse_dxf(&dxf).unwrap();
        assert!(!parsed_dxf.is_empty());
        let parsed_svg = parse_svg("<svg><rect x=\"0\" y=\"0\" width=\"50\" height=\"30\"/></svg>").unwrap();
        assert_eq!(parsed_svg.len(), 1);

        let obj = "v 0 0 0\nv 10 0 0\nv 10 10 0\nv 0 10 0\nf 1 2 3 4\n";
        let mid = app.import_mesh_bytes(obj.as_bytes(), "quad.obj").unwrap();
        assert!(app.cache.get(&mid).unwrap().as_ref().unwrap().surface_area > 99.0);

        let mut vars = HashMap::new();
        vars.insert("width".into(), 600.0);
        vars.insert("thickness".into(), 19.05);
        let res = eval_expr("width / 2 - thickness + 1in", &vars).unwrap();
        assert!((res - (300.0 - 19.05 + 25.4)).abs() < 1e-6);
    }

    #[test]
    fn mesh_face_push_pull_grows_bbox_by_ten_mm() {
        let obj = "v 0 0 0\nv 40 0 0\nv 40 30 0\nv 0 30 0\nv 0 0 20\nv 40 0 20\nv 40 30 20\nv 0 30 20\nf 1 3 2\nf 1 4 3\nf 5 6 7\nf 5 7 8\nf 1 2 6\nf 1 6 5\nf 2 3 7\nf 2 7 6\nf 3 4 8\nf 3 8 7\nf 4 1 5\nf 4 5 8\n";
        let mut app = AppState::new();
        let id = app.import_mesh_bytes(obj.as_bytes(), "rack.obj").unwrap();
        let before = app.state_dto().parts.iter().find(|p| p.id == id).unwrap().clone();
        let face = before.faces.get(1).expect("clustered face 1");
        let normal = face.normal.expect("face normal");
        let op_id = app.project.alloc_id("op");
        app.apply_op(
            &id,
            PartOp::PushPull {
                id: op_id,
                face_point: face.centroid,
                normal,
                distance: 10.0,
            },
        )
        .unwrap();
        let after = app.state_dto().parts.into_iter().find(|p| p.id == id).unwrap();
        let axis = if normal[0].abs() > 0.9 { 0 } else if normal[1].abs() > 0.9 { 1 } else { 2 };
        let before_span = before.bbox_max[axis] - before.bbox_min[axis];
        let after_span = after.bbox_max[axis] - after.bbox_min[axis];
        assert!(
            (after_span - before_span - 10.0).abs() < 0.2,
            "face 1 push/pull should grow the bbox by 10 mm, before {before_span} after {after_span} normal {normal:?}"
        );
    }

    #[test]
    fn imported_step_face_push_pull_grows_bbox_by_ten_mm() {
        let mut app = AppState::new();
        let box_id = app.add_box(Some("src".into()), 40.0, 30.0, 20.0, [0.0, 0.0, 0.0]).unwrap();
        let bodies = app.export_bodies(Some(&box_id)).unwrap();
        let refs: Vec<&solidcraft_kernel::Body> = bodies.iter().map(|(_, b)| *b).collect();
        let step = crate::io::export_step(&refs, "rack").unwrap();
        let ids = app.import_step(&step, "rack.step").unwrap();
        let id = ids[0].clone();
        let before = app.state_dto().parts.into_iter().find(|p| p.id == id).unwrap();
        let face = before.faces.get(1).expect("imported face 1");
        let normal = face.normal.expect("face normal");
        let op_id = app.project.alloc_id("op");
        app.apply_op(
            &id,
            PartOp::PushPull {
                id: op_id,
                face_point: face.centroid,
                normal,
                distance: 10.0,
            },
        )
        .unwrap();
        let after = app.state_dto().parts.into_iter().find(|p| p.id == id).unwrap();
        let axis = if normal[0].abs() > 0.9 { 0 } else if normal[1].abs() > 0.9 { 1 } else { 2 };
        let before_span = before.bbox_max[axis] - before.bbox_min[axis];
        let after_span = after.bbox_max[axis] - after.bbox_min[axis];
        assert!(
            (after_span - before_span - 10.0).abs() < 0.2,
            "imported face 1 push/pull should grow the bbox by 10 mm, before {before_span} after {after_span} normal {normal:?}"
        );
    }
}
