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
