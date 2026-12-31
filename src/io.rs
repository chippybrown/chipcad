use solidcraft_kernel::Body;

pub struct ImportedPart {
    pub name: String,
    pub body_index: usize,
    pub body: Body,
}

/// Import one or more solid bodies from a STEP file string.
pub fn import_step(step_text: &str, fallback_name: &str) -> Result<Vec<ImportedPart>, String> {
    let imported = solidcraft_kernel::step_import(step_text)
        .map_err(|e| format!("STEP import failed: {e:?}"))?;
    if imported.bodies.is_empty() {
        return Err("STEP file contained no solid bodies".into());
    }
    let stem = fallback_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(fallback_name)
        .trim_end_matches(".step")
        .trim_end_matches(".stp")
        .trim_end_matches(".STEP")
        .trim_end_matches(".STP");
    let stem = if stem.is_empty() { "Imported" } else { stem };

    let mut out = Vec::with_capacity(imported.bodies.len());
    for (idx, ib) in imported.bodies.into_iter().enumerate() {
        let name = if !ib.name.trim().is_empty() {
            ib.name.trim().to_string()
        } else if idx == 0 {
            stem.to_string()
        } else {
            format!("{stem} {}", idx + 1)
        };
        out.push(ImportedPart {
            name,
            body_index: idx,
            body: ib.body,
        });
    }
    Ok(out)
}

/// Export one or more bodies to an AP242 STEP string.
pub fn export_step(bodies: &[&Body], name: &str) -> Result<String, String> {
    if bodies.is_empty() {
        return Err("No visible parts to export".into());
    }
    solidcraft_kernel::step_export(bodies, name)
        .map_err(|e| format!("STEP export failed: {e:?}"))
}

/// Export one or more bodies to binary STL bytes.
pub fn export_stl(bodies: &[&Body], name: &str) -> Result<Vec<u8>, String> {
    if bodies.is_empty() {
        return Err("No visible parts to export".into());
    }
    let mut meshes = Vec::with_capacity(bodies.len());
    for b in bodies {
        let m = solidcraft_io::export_mesh(b)
            .map_err(|e| format!("Mesh tessellation for STL failed: {e:?}"))?;
        meshes.push(m);
    }
    Ok(solidcraft_io::stl_binary(&meshes, name))
}

fn tri_normal(a: [f32; 3], b: [f32; 3], c: [f32; 3]) -> [f32; 3] {
    let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let mut n = [
        ab[1] * ac[2] - ab[2] * ac[1],
        ab[2] * ac[0] - ab[0] * ac[2],
        ab[0] * ac[1] - ab[1] * ac[0],
    ];
    let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
    if len > 1e-12 {
        n[0] /= len;
        n[1] /= len;
        n[2] /= len;
    }
    n
}

/// Binary STL from already-tessellated ChipCAD meshes (B-Rep, imported mesh, relief).
pub fn export_stl_meshes(parts: &[(String, crate::model::MeshDto)], name: &str) -> Result<Vec<u8>, String> {
    if parts.is_empty() {
        return Err("No visible parts to export".into());
    }
    let mut tri_count = 0u32;
    for (_, mesh) in parts {
        tri_count = tri_count.saturating_add((mesh.indices.len() / 3) as u32);
    }
    if tri_count == 0 {
        return Err("No triangles to export".into());
    }
    let mut out = Vec::with_capacity(84 + tri_count as usize * 50);
    let mut header = format!("ChipCAD STL {name}").into_bytes();
    header.resize(80, b' ');
    out.extend_from_slice(&header);
    out.extend_from_slice(&tri_count.to_le_bytes());
    for (_, mesh) in parts {
        if mesh.positions.len() < 9 || mesh.indices.len() < 3 {
            continue;
        }
        for t in mesh.indices.chunks_exact(3) {
            let idx = |i: u32| -> Option<[f32; 3]> {
                let o = i as usize * 3;
                if o + 2 >= mesh.positions.len() {
                    None
                } else {
                    Some([mesh.positions[o], mesh.positions[o + 1], mesh.positions[o + 2]])
                }
            };
            let (Some(a), Some(b), Some(c)) = (idx(t[0]), idx(t[1]), idx(t[2])) else {
                continue;
            };
            let n = tri_normal(a, b, c);
            for v in [n, a, b, c] {
                out.extend_from_slice(&v[0].to_le_bytes());
                out.extend_from_slice(&v[1].to_le_bytes());
                out.extend_from_slice(&v[2].to_le_bytes());
            }
            out.extend_from_slice(&0u16.to_le_bytes());
        }
    }
    Ok(out)
}

fn mesh_object_from_dto(name: &str, mesh: &crate::model::MeshDto) -> Result<solidcraft_io::MeshObject, String> {
    if mesh.positions.len() < 9 || mesh.indices.len() < 3 {
        return Err("Mesh is empty".into());
    }
    let mut positions = Vec::with_capacity(mesh.positions.len() / 3);
    for c in mesh.positions.chunks_exact(3) {
        positions.push(solidcraft_kernel::api::Vec3::new(c[0] as f64, c[1] as f64, c[2] as f64));
    }
    let mut triangles = Vec::with_capacity(mesh.indices.len() / 3);
    for t in mesh.indices.chunks_exact(3) {
        triangles.push([t[0], t[1], t[2]]);
    }
    Ok(solidcraft_io::MeshObject {
        name: name.to_string(),
        positions,
        triangles,
        corner_normals: vec![],
        color: None,
        transparency: 0.0,
        looks: vec![],
        tri_looks: vec![],
        tri_faces: vec![],
        faces: 0,
        fan_diagonals: vec![],
    })
}

/// 3MF from already-tessellated ChipCAD meshes.
pub fn export_3mf_meshes(parts: &[(String, crate::model::MeshDto)]) -> Result<Vec<u8>, String> {
    if parts.is_empty() {
        return Err("No visible parts to export".into());
    }
    let mut objs = Vec::with_capacity(parts.len());
    for (name, mesh) in parts {
        objs.push(mesh_object_from_dto(name, mesh)?);
    }
    solidcraft_io::write_3mf(&objs).map_err(|e| format!("3MF export failed: {e:?}"))
}

/// Export one or more named bodies to 3MF bytes.
pub fn export_3mf(parts: &[(&str, &Body)]) -> Result<Vec<u8>, String> {
    if parts.is_empty() {
        return Err("No visible parts to export".into());
    }
    let mut objs = Vec::with_capacity(parts.len());
    for (name, b) in parts {
        let mesh = solidcraft_io::export_mesh(b)
            .map_err(|e| format!("Mesh tessellation for 3MF failed: {e:?}"))?;
        objs.push(solidcraft_io::MeshObject {
            name: (*name).to_string(),
            positions: mesh.positions,
            triangles: mesh.triangles,
            corner_normals: vec![],
            color: None,
            transparency: 0.0,
            looks: vec![],
            tri_looks: vec![],
            tri_faces: vec![],
            faces: 0,
            fan_diagonals: vec![],
        });
    }
    solidcraft_io::write_3mf(&objs).map_err(|e| format!("3MF export failed: {e:?}"))
}
