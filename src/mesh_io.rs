/// Binary & ASCII STL and Wavefront OBJ mesh import utilities.

#[derive(Clone, Debug)]
pub struct ImportedMesh {
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub indices: Vec<u32>,
    pub edges: Vec<f32>,
    pub bbox_min: [f64; 3],
    pub bbox_max: [f64; 3],
    pub volume: f64,
    pub area: f64,
}

pub fn parse_stl(bytes: &[u8]) -> Result<ImportedMesh, String> {
    if bytes.len() >= 84 {
        let tri_count = u32::from_le_bytes([bytes[80], bytes[81], bytes[82], bytes[83]]) as usize;
        let expected = 84usize.saturating_add(tri_count.saturating_mul(50));
        if expected == bytes.len() && tri_count > 0 {
            return parse_stl_binary(bytes, tri_count);
        }
    }
    let text = std::str::from_utf8(bytes)
        .map_err(|_| "STL file is neither valid binary STL nor UTF-8 ASCII STL".to_string())?;
    parse_stl_ascii(text)
}

fn parse_stl_binary(bytes: &[u8], tri_count: usize) -> Result<ImportedMesh, String> {
    let mut positions = Vec::with_capacity(tri_count * 9);
    let mut normals = Vec::with_capacity(tri_count * 9);
    let mut indices = Vec::with_capacity(tri_count * 3);

    for i in 0..tri_count {
        let off = 84 + i * 50;
        let read_f32 = |o: usize| f32::from_le_bytes([bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]]);
        let mut nx = read_f32(off);
        let mut ny = read_f32(off + 4);
        let mut nz = read_f32(off + 8);
        let v0 = [read_f32(off + 12), read_f32(off + 16), read_f32(off + 20)];
        let v1 = [read_f32(off + 24), read_f32(off + 28), read_f32(off + 32)];
        let v2 = [read_f32(off + 36), read_f32(off + 40), read_f32(off + 44)];

        let nlen = (nx * nx + ny * ny + nz * nz).sqrt();
        if !nlen.is_finite() || nlen < 1e-6 {
            let n = tri_normal(v0, v1, v2);
            nx = n[0]; ny = n[1]; nz = n[2];
        } else {
            nx /= nlen; ny /= nlen; nz /= nlen;
        }

        let base = (i * 3) as u32;
        for v in [v0, v1, v2] {
            positions.extend_from_slice(&v);
            normals.extend_from_slice(&[nx, ny, nz]);
        }
        indices.extend_from_slice(&[base, base + 1, base + 2]);
    }
    finalize_mesh(positions, normals, indices)
}

fn parse_stl_ascii(text: &str) -> Result<ImportedMesh, String> {
    let mut positions = Vec::new();
    let mut normals = Vec::new();
    let mut indices = Vec::new();
    let mut cur_verts: Vec<[f32; 3]> = Vec::new();

    for line in text.lines() {
        let trimmed = line.trim();
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("vertex ") {
            let parts: Vec<f32> = trimmed
                .split_whitespace()
                .skip(1)
                .filter_map(|s| s.parse::<f32>().ok())
                .collect();
            if parts.len() >= 3 {
                cur_verts.push([parts[0], parts[1], parts[2]]);
                if cur_verts.len() == 3 {
                    let n = tri_normal(cur_verts[0], cur_verts[1], cur_verts[2]);
                    let base = (positions.len() / 3) as u32;
                    for v in &cur_verts {
                        positions.extend_from_slice(v);
                        normals.extend_from_slice(&n);
                    }
                    indices.extend_from_slice(&[base, base + 1, base + 2]);
                    cur_verts.clear();
                }
            }
        }
    }
    if indices.is_empty() {
        return Err("ASCII STL contained no triangles".into());
    }
    finalize_mesh(positions, normals, indices)
}

pub fn parse_obj(text: &str) -> Result<ImportedMesh, String> {
    let mut verts: Vec<[f32; 3]> = Vec::new();
    let mut positions = Vec::new();
    let mut normals = Vec::new();
    let mut indices = Vec::new();

    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("v ") {
            let parts: Vec<f32> = trimmed
                .split_whitespace()
                .skip(1)
                .filter_map(|s| s.parse::<f32>().ok())
                .collect();
            if parts.len() >= 3 {
                verts.push([parts[0], parts[1], parts[2]]);
            }
        } else if trimmed.starts_with("f ") {
            let mut face_idx = Vec::new();
            for tok in trimmed.split_whitespace().skip(1) {
                let first = tok.split('/').next().unwrap_or("");
                if let Ok(raw) = first.parse::<i64>() {
                    let idx = if raw > 0 {
                        (raw - 1) as usize
                    } else if raw < 0 {
                        verts.len().saturating_sub((-raw) as usize)
                    } else {
                        continue;
                    };
                    if idx < verts.len() {
                        face_idx.push(idx);
                    }
                }
            }
            if face_idx.len() >= 3 {
                let v0 = verts[face_idx[0]];
                for k in 1..(face_idx.len() - 1) {
                    let v1 = verts[face_idx[k]];
                    let v2 = verts[face_idx[k + 1]];
                    let n = tri_normal(v0, v1, v2);
                    let base = (positions.len() / 3) as u32;
                    for v in [v0, v1, v2] {
                        positions.extend_from_slice(&v);
                        normals.extend_from_slice(&n);
                    }
                    indices.extend_from_slice(&[base, base + 1, base + 2]);
                }
            }
        }
    }
    if indices.is_empty() {
        return Err("OBJ file contained no faces".into());
    }
    finalize_mesh(positions, normals, indices)
}

fn tri_normal(a: [f32; 3], b: [f32; 3], c: [f32; 3]) -> [f32; 3] {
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

pub fn finalize_mesh(
    positions: Vec<f32>,
    normals: Vec<f32>,
    indices: Vec<u32>,
) -> Result<ImportedMesh, String> {
    if positions.is_empty() || indices.len() < 3 {
        return Err("Mesh is empty".into());
    }
    let mut bmin = [f64::INFINITY; 3];
    let mut bmax = [f64::NEG_INFINITY; 3];
    for chunk in positions.chunks_exact(3) {
        for axis in 0..3 {
            let v = chunk[axis] as f64;
            if v < bmin[axis] { bmin[axis] = v; }
            if v > bmax[axis] { bmax[axis] = v; }
        }
    }
    let mut vol6 = 0.0f64;
    let mut area = 0.0f64;
    let mut edges = Vec::new();
    let max_edge_tris = 4000usize;
    let tri_count = indices.len() / 3;
    for t in 0..tri_count {
        let i0 = indices[t * 3] as usize * 3;
        let i1 = indices[t * 3 + 1] as usize * 3;
        let i2 = indices[t * 3 + 2] as usize * 3;
        let a = [positions[i0] as f64, positions[i0 + 1] as f64, positions[i0 + 2] as f64];
        let b = [positions[i1] as f64, positions[i1 + 1] as f64, positions[i1 + 2] as f64];
        let c = [positions[i2] as f64, positions[i2 + 1] as f64, positions[i2 + 2] as f64];
        vol6 += a[0] * (b[1] * c[2] - b[2] * c[1])
            - a[1] * (b[0] * c[2] - b[2] * c[0])
            + a[2] * (b[0] * c[1] - b[1] * c[0]);
        let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        let cx = ab[1] * ac[2] - ab[2] * ac[1];
        let cy = ab[2] * ac[0] - ab[0] * ac[2];
        let cz = ab[0] * ac[1] - ab[1] * ac[0];
        area += 0.5 * (cx * cx + cy * cy + cz * cz).sqrt();

        if tri_count <= max_edge_tris {
            edges.extend_from_slice(&[
                a[0] as f32, a[1] as f32, a[2] as f32, b[0] as f32, b[1] as f32, b[2] as f32,
            ]);
        }
    }
    Ok(ImportedMesh {
        positions,
        normals,
        indices,
        edges,
        bbox_min: bmin,
        bbox_max: bmax,
        volume: (vol6 / 6.0).abs(),
        area,
    })
}
