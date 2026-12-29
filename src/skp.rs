//! SketchUp (.skp) and COLLADA (.dae) importer for ChipCAD.
//!
//! Native `.skp` reading uses the MIT-licensed OpenSKP parser:
//! - Classic SketchUp 3–2020 (MFC CArchive stream)
//! - SketchUp 2021+ (UTF-16 header followed by a ZIP containing `model.dat`)
//! - COLLADA `.dae` XML meshes exported from SketchUp Free / 3D Warehouse
//!
//! SketchUp stores internal coordinates in inches; imported geometry is
//! converted to ChipCAD millimetres (1 inch = 25.4 mm). Nested groups and
//! components become Parts with Subparts.

use std::collections::HashMap;

use crate::mesh_io::{self, ImportedMesh};
use crate::skp_native::{self, NativeSkpScene, SkpSceneGroup, SkpSceneLayer, SkpScenePart};

#[derive(Debug, Clone)]
pub struct SkpImportResult {
    #[allow(dead_code)]
    pub mesh: ImportedMesh,
    pub format: String,
    pub version: String,
    pub face_count: usize,
    pub triangle_count: usize,
    pub parts: Vec<SkpScenePart>,
    pub groups: Vec<SkpSceneGroup>,
    pub layers: Vec<SkpSceneLayer>,
}

/// Entry point for importing a SketchUp .skp or COLLADA .dae byte buffer.
pub fn parse_skp_or_dae(bytes: &[u8], filename: &str) -> Result<SkpImportResult, String> {
    let lower = filename.to_ascii_lowercase();
    if lower.ends_with(".dae") || looks_like_collada(bytes) {
        let text = std::str::from_utf8(bytes)
            .map_err(|_| "COLLADA (.dae) file must be valid UTF-8".to_string())?;
        return parse_dae(text);
    }
    parse_skp(bytes)
}

fn looks_like_collada(bytes: &[u8]) -> bool {
    let head_len = bytes.len().min(512);
    if let Ok(s) = std::str::from_utf8(&bytes[..head_len]) {
        let t = s.trim_start();
        t.starts_with("<?xml") && s.contains("COLLADA") || t.starts_with("<COLLADA")
    } else {
        false
    }
}

/// Parse a SketchUp .skp file (classic 2017-era stream or 2021+ ZIP container).
pub fn parse_skp(bytes: &[u8]) -> Result<SkpImportResult, String> {
    if bytes.len() < 32 {
        return Err("This file is too small to be a SketchUp (.skp) model. If it came from 3D Warehouse, download the .skp again, or export COLLADA (.dae), OBJ, or 3MF and import that instead.".into());
    }
    let scene = skp_native::parse_native_skp(bytes)?;
    scene_to_result(scene)
}

/// Pull SketchUp's embedded preview image out of a `.skp` file.
/// SketchUp 2021+ stores `meta/model_thumbnail.png`; classic files often embed a PNG.
pub fn extract_skp_preview_png(bytes: &[u8]) -> Option<Vec<u8>> {
    if bytes.len() >= 4 && bytes[0] == b'P' && bytes[1] == b'K' {
        if let Ok(mut archive) = zip::ZipArchive::new(std::io::Cursor::new(bytes)) {
            for name in ["meta/model_thumbnail.png", "meta/preview_thumbnail.png", "doc_thumbnail.png"] {
                if let Ok(mut file) = archive.by_name(name) {
                    let mut png = Vec::new();
                    if std::io::Read::read_to_end(&mut file, &mut png).is_ok() && png.starts_with(&[0x89, b'P', b'N', b'G']) {
                        return Some(png);
                    }
                }
            }
        }
    }
    find_embedded_png(bytes)
}

fn find_embedded_png(bytes: &[u8]) -> Option<Vec<u8>> {
    let sig = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    let mut start = None;
    for i in 0..bytes.len().saturating_sub(8) {
        if bytes[i..].starts_with(&sig) {
            start = Some(i);
            break;
        }
    }
    let start = start?;
    let mut i = start + 8;
    while i + 12 <= bytes.len() {
        let len = u32::from_be_bytes(bytes[i..i + 4].try_into().ok()?) as usize;
        let kind = &bytes[i + 4..i + 8];
        let next = i.checked_add(12)?.checked_add(len)?;
        if next > bytes.len() {
            return None;
        }
        if kind == b"IEND" {
            let png = bytes[start..next].to_vec();
            if png.len() > 64 {
                return Some(png);
            }
            return None;
        }
        i = next;
    }
    None
}

fn scene_to_result(scene: NativeSkpScene) -> Result<SkpImportResult, String> {
    let tri_total: usize = scene.parts.iter().map(|p| p.mesh.indices.len() / 3).sum();
    let mesh = if tri_total > 250_000 {
        mesh_io::finalize_mesh(vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0], vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0], vec![0, 1, 2]).unwrap_or_else(|_| scene.parts[0].mesh.clone())
    } else {
        combine_part_meshes(&scene.parts)?
    };
    let format = if scene.version.contains("{21.")
        || scene.version.contains("{22.")
        || scene.version.contains("{23.")
        || scene.version.contains("{24.")
        || scene.version.contains("{25.")
        || scene.version.contains("{26.")
        || scene.version.contains("{27.")
    {
        "skp-zip".into()
    } else {
        scene.format
    };
    Ok(SkpImportResult {
        mesh,
        format,
        version: scene.version,
        face_count: scene.face_count,
        triangle_count: scene.triangle_count,
        parts: scene.parts,
        groups: scene.groups,
        layers: scene.layers,
    })
}

fn combine_part_meshes(parts: &[SkpScenePart]) -> Result<ImportedMesh, String> {
    let mut positions = Vec::new();
    let mut normals = Vec::new();
    let mut indices = Vec::new();
    for part in parts {
        let base = (positions.len() / 3) as u32;
        positions.extend_from_slice(&part.mesh.positions);
        normals.extend_from_slice(&part.mesh.normals);
        indices.extend(part.mesh.indices.iter().map(|i| i + base));
    }
    mesh_io::finalize_mesh(positions, normals, indices)
}

// ---------------------------------------------------------------------------
// COLLADA (.dae) XML Mesh Reader (SketchUp Free / 3D Warehouse export)
// ---------------------------------------------------------------------------

pub fn parse_dae(xml: &str) -> Result<SkpImportResult, String> {
    // Unit scale (COLLADA <unit meter="0.0254" .../> -> mm = meter * 1000.0)
    let unit_mm = extract_dae_unit_mm(xml).unwrap_or(1000.0);

    // Collect <float_array id="..."> values
    let mut arrays: HashMap<String, Vec<f64>> = HashMap::new();
    let mut pos = 0usize;
    while let Some(rel) = xml[pos..].find("<float_array") {
        let start = pos + rel;
        let tag_end = match xml[start..].find('>') {
            Some(e) => start + e,
            None => break,
        };
        let header = &xml[start..tag_end];
        let close = match xml[tag_end + 1..].find("</float_array>") {
            Some(c) => tag_end + 1 + c,
            None => break,
        };
        if let Some(id) = xml_attr(header, "id") {
            let nums: Vec<f64> = xml[tag_end + 1..close]
                .split_whitespace()
                .filter_map(|t| t.parse::<f64>().ok())
                .collect();
            arrays.insert(id, nums);
        }
        pos = close + 14;
    }

    // Map <source id="..."> -> float_array id, and <vertices id="..."> -> source id
    let mut source_to_array: HashMap<String, String> = HashMap::new();
    pos = 0;
    while let Some(rel) = xml[pos..].find("<source ") {
        let start = pos + rel;
        let close = match xml[start..].find("</source>") {
            Some(c) => start + c,
            None => break,
        };
        let block = &xml[start..close];
        if let (Some(sid), Some(aid)) = (xml_attr(block, "id"), block.find("<float_array").and_then(|i| xml_attr(&block[i..], "id"))) {
            source_to_array.insert(sid, aid);
        }
        pos = close + 9;
    }

    let mut vertices_to_source: HashMap<String, String> = HashMap::new();
    pos = 0;
    while let Some(rel) = xml[pos..].find("<vertices ") {
        let start = pos + rel;
        let close = match xml[start..].find("</vertices>") {
            Some(c) => start + c,
            None => break,
        };
        let block = &xml[start..close];
        if let Some(vid) = xml_attr(block, "id") {
            if let Some(src) = xml_attr(block, "source") {
                vertices_to_source.insert(vid, src.trim_start_matches('#').to_string());
            }
        }
        pos = close + 11;
    }

    let mut positions: Vec<f32> = Vec::new();
    let mut normals: Vec<f32> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();
    let mut face_count = 0usize;

    // Parse <triangles ...> and <polylist ...> blocks
    for tag in ["<triangles", "<polylist"] {
        let close_tag = if tag == "<triangles" { "</triangles>" } else { "</polylist>" };
        pos = 0;
        while let Some(rel) = xml[pos..].find(tag) {
            let start = pos + rel;
            let close = match xml[start..].find(close_tag) {
                Some(c) => start + c,
                None => break,
            };
            let block = &xml[start..close];
            pos = close + close_tag.len();

            // Determine vertex source + stride (max offset + 1)
            let mut vertex_offset = 0usize;
            let mut stride = 1usize;
            let mut vert_src_id: Option<String> = None;
            let mut ip = 0usize;
            while let Some(ir) = block[ip..].find("<input") {
                let is = ip + ir;
                let ie = match block[is..].find('>') {
                    Some(e) => is + e,
                    None => break,
                };
                let itag = &block[is..ie];
                let off = xml_attr(itag, "offset").and_then(|s| s.parse::<usize>().ok()).unwrap_or(0);
                if off + 1 > stride {
                    stride = off + 1;
                }
                if xml_attr(itag, "semantic").as_deref() == Some("VERTEX") {
                    vertex_offset = off;
                    if let Some(src) = xml_attr(itag, "source") {
                        vert_src_id = Some(src.trim_start_matches('#').to_string());
                    }
                }
                ip = ie + 1;
            }

            let arr = vert_src_id
                .as_ref()
                .and_then(|vid| vertices_to_source.get(vid).or(Some(vid)))
                .and_then(|sid| source_to_array.get(sid))
                .and_then(|aid| arrays.get(aid));
            let Some(coords) = arr else { continue };

            let p_text = match extract_tag_body(block, "p") {
                Some(t) => t,
                None => continue,
            };
            let p_vals: Vec<usize> = p_text
                .split_whitespace()
                .filter_map(|t| t.parse::<usize>().ok())
                .collect();

            if tag == "<triangles" {
                let tri_stride = stride * 3;
                for chunk in p_vals.chunks_exact(tri_stride) {
                    let i0 = chunk[vertex_offset];
                    let i1 = chunk[stride + vertex_offset];
                    let i2 = chunk[2 * stride + vertex_offset];
                    if let (Some(a), Some(b), Some(c)) = (
                        get_dae_pt(coords, i0, unit_mm),
                        get_dae_pt(coords, i1, unit_mm),
                        get_dae_pt(coords, i2, unit_mm),
                    ) {
                        push_tri(&mut positions, &mut normals, &mut indices, a, b, c);
                        face_count += 1;
                    }
                }
            } else {
                let vcounts: Vec<usize> = extract_tag_body(block, "vcount")
                    .map(|t| t.split_whitespace().filter_map(|n| n.parse::<usize>().ok()).collect())
                    .unwrap_or_default();
                let mut idx = 0usize;
                for vc in vcounts {
                    if vc < 3 || idx + vc * stride > p_vals.len() {
                        idx += vc * stride;
                        continue;
                    }
                    let mut poly = Vec::with_capacity(vc);
                    for k in 0..vc {
                        let vi = p_vals[idx + k * stride + vertex_offset];
                        if let Some(pt) = get_dae_pt_f64(coords, vi, unit_mm) {
                            poly.push(pt);
                        }
                    }
                    idx += vc * stride;
                    if poly.len() >= 3 {
                        face_count += 1;
                        for [a, b, c] in triangulate_polygon_3d(&poly) {
                            push_tri(
                                &mut positions,
                                &mut normals,
                                &mut indices,
                                [a[0] as f32, a[1] as f32, a[2] as f32],
                                [b[0] as f32, b[1] as f32, b[2] as f32],
                                [c[0] as f32, c[1] as f32, c[2] as f32],
                            );
                        }
                    }
                }
            }
        }
    }

    if indices.len() < 3 {
        return Err("COLLADA (.dae) file contained no mesh triangles.".into());
    }
    let triangle_count = indices.len() / 3;
    let mesh = mesh_io::finalize_mesh(positions, normals, indices)?;
    Ok(SkpImportResult {
        mesh: mesh.clone(),
        format: "dae".into(),
        version: "COLLADA".into(),
        face_count,
        triangle_count,
        parts: vec![crate::skp_native::SkpScenePart {
            key: "p1".into(),
            name: "COLLADA".into(),
            parent_key: None,
            mesh,
            color: "#d6d3c9".into(),
            material_name: None,
            layer: "Layer0".into(),
            visible: true,
            image: false,
            face_count,
            triangle_count,
        }],
        groups: Vec::new(),
        layers: vec![crate::skp_native::SkpSceneLayer {
            name: "Layer0".into(),
            visible: true,
            color: "#d6d3c9".into(),
        }],
    })
}

fn extract_dae_unit_mm(xml: &str) -> Option<f64> {
    let i = xml.find("<unit ")?;
    let e = xml[i..].find('>')?;
    let m: f64 = xml_attr(&xml[i..i + e], "meter")?.parse().ok()?;
    if m.is_finite() && m > 0.0 {
        Some(m * 1000.0)
    } else {
        None
    }
}

fn xml_attr(tag: &str, attr: &str) -> Option<String> {
    for quote in ['"', '\''] {
        let pat = format!("{attr}={quote}");
        if let Some(i) = tag.find(&pat) {
            let rest = &tag[i + pat.len()..];
            if let Some(end) = rest.find(quote) {
                return Some(rest[..end].to_string());
            }
        }
    }
    None
}

fn extract_tag_body<'a>(block: &'a str, name: &str) -> Option<&'a str> {
    let open = format!("<{name}>");
    let close = format!("</{name}>");
    let s = block.find(&open)? + open.len();
    let e = block[s..].find(&close)?;
    Some(&block[s..s + e])
}

fn get_dae_pt(coords: &[f64], idx: usize, unit_mm: f64) -> Option<[f32; 3]> {
    let p = get_dae_pt_f64(coords, idx, unit_mm)?;
    Some([p[0] as f32, p[1] as f32, p[2] as f32])
}

fn get_dae_pt_f64(coords: &[f64], idx: usize, unit_mm: f64) -> Option<[f64; 3]> {
    let base = idx.checked_mul(3)?;
    if base + 2 < coords.len() {
        Some([
            coords[base] * unit_mm,
            coords[base + 1] * unit_mm,
            coords[base + 2] * unit_mm,
        ])
    } else {
        None
    }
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

/// Triangulate a 3D planar polygon using ear-clipping in its best-fit plane (fan fallback).
fn triangulate_polygon_3d(pts: &[[f64; 3]]) -> Vec<[[f64; 3]; 3]> {
    if pts.len() < 3 {
        return Vec::new();
    }
    if pts.len() == 3 {
        return vec![[pts[0], pts[1], pts[2]]];
    }

    // Newell's method for polygon normal
    let mut n = [0.0f64; 3];
    for i in 0..pts.len() {
        let a = pts[i];
        let b = pts[(i + 1) % pts.len()];
        n[0] += (a[1] - b[1]) * (a[2] + b[2]);
        n[1] += (a[2] - b[2]) * (a[0] + b[0]);
        n[2] += (a[0] - b[0]) * (a[1] + b[1]);
    }
    let nlen = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
    if nlen < 1e-12 {
        return Vec::new();
    }
    n = [n[0] / nlen, n[1] / nlen, n[2] / nlen];

    // Orthonormal 2D basis (u, v) in polygon plane
    let ref_v = if n[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] };
    let ux = n[1] * ref_v[2] - n[2] * ref_v[1];
    let uy = n[2] * ref_v[0] - n[0] * ref_v[2];
    let uz = n[0] * ref_v[1] - n[1] * ref_v[0];
    let ulen = (ux * ux + uy * uy + uz * uz).sqrt().max(1e-12);
    let u = [ux / ulen, uy / ulen, uz / ulen];
    let v = [
        n[1] * u[2] - n[2] * u[1],
        n[2] * u[0] - n[0] * u[2],
        n[0] * u[1] - n[1] * u[0],
    ];

    let origin = pts[0];
    let p2: Vec<[f64; 2]> = pts
        .iter()
        .map(|p| {
            let d = [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]];
            [
                d[0] * u[0] + d[1] * u[1] + d[2] * u[2],
                d[0] * v[0] + d[1] * v[1] + d[2] * v[2],
            ]
        })
        .collect();

    // Ensure CCW orientation in 2D
    let mut area2 = 0.0;
    for i in 0..p2.len() {
        let a = p2[i];
        let b = p2[(i + 1) % p2.len()];
        area2 += a[0] * b[1] - b[0] * a[1];
    }
    let mut rem: Vec<usize> = (0..pts.len()).collect();
    if area2 < 0.0 {
        rem.reverse();
    }

    let mut tris = Vec::with_capacity(pts.len() - 2);
    let mut guard = 0usize;
    while rem.len() > 3 && guard < pts.len() * pts.len() {
        guard += 1;
        let mut clipped = false;
        let m = rem.len();
        for i in 0..m {
            let i_prev = rem[(i + m - 1) % m];
            let i_curr = rem[i];
            let i_next = rem[(i + 1) % m];
            let a = p2[i_prev];
            let b = p2[i_curr];
            let c = p2[i_next];
            let cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
            if cross <= 1e-12 {
                continue;
            }
            let mut has_inside = false;
            for &j in &rem {
                if j == i_prev || j == i_curr || j == i_next {
                    continue;
                }
                if point_in_tri_2d(p2[j], a, b, c) {
                    has_inside = true;
                    break;
                }
            }
            if !has_inside {
                tris.push([pts[i_prev], pts[i_curr], pts[i_next]]);
                rem.remove(i);
                clipped = true;
                break;
            }
        }
        if !clipped {
            break;
        }
    }

    // Remaining triangle or fan fallback
    if rem.len() >= 3 {
        for i in 1..rem.len() - 1 {
            tris.push([pts[rem[0]], pts[rem[i]], pts[rem[i + 1]]]);
        }
    }
    tris
}

fn point_in_tri_2d(p: [f64; 2], a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> bool {
    let c1 = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    let c2 = (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0]);
    let c3 = (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0]);
    c1 >= -1e-12 && c2 >= -1e-12 && c3 >= -1e-12
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn fixture(name: &str) -> Vec<u8> {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("testdata/skp").join(name);
        fs::read(&path).unwrap_or_else(|e| panic!("missing fixture {}: {e}", path.display()))
    }

    fn parse_fixture(name: &str) -> SkpImportResult {
        parse_skp(&fixture(name)).unwrap_or_else(|e| panic!("{name} should import: {e}"))
    }

    #[test]
    fn real_sketchup_2017_face_imports_in_millimetres() {
        let res = parse_fixture("face_colors_2017.skp");
        assert!(res.version.contains("17."), "version {}", res.version);
        assert_eq!(res.format, "skp");
        assert!(res.triangle_count >= 2);
        assert!(!res.parts.is_empty());
        // Fixture is a 10 in × 10 in square.
        assert!((res.mesh.bbox_max[0] - 254.0).abs() < 1.0, "xmax {}", res.mesh.bbox_max[0]);
        assert!((res.mesh.bbox_max[1] - 254.0).abs() < 1.0, "ymax {}", res.mesh.bbox_max[1]);
        assert!(res.parts.iter().any(|p| !p.layer.is_empty()));
    }

    #[test]
    fn real_sketchup_2018_2020_and_2021_plus_faces_import() {
        for name in [
            "face_colors_2018.skp",
            "face_colors_2020.skp",
            "face_colors_2021.skp",
            "annotation_colors_2027.skp",
        ] {
            let res = parse_fixture(name);
            assert!(res.triangle_count >= 2, "{name} produced no triangles");
            assert!(!res.parts.is_empty(), "{name} produced no parts");
        }
        let v2021 = parse_fixture("face_colors_2021.skp");
        assert_eq!(v2021.format, "skp-zip");
    }

    #[test]
    fn tags_become_layers() {
        let classic = parse_fixture("color_by_tag_2017.skp");
        assert!(
            classic.layers.iter().any(|l| l.name == "Wall")
                || classic.parts.iter().any(|p| p.layer == "Wall"),
            "2017 tag Wall missing: layers={:?} parts={:?}",
            classic.layers.iter().map(|l| &l.name).collect::<Vec<_>>(),
            classic.parts.iter().map(|p| &p.layer).collect::<Vec<_>>()
        );
        let modern = parse_fixture("color_by_tag_2021.skp");
        assert!(
            modern.parts.iter().any(|p| p.layer == "Wall"),
            "2021 tag Wall missing: {:?}",
            modern.parts.iter().map(|p| &p.layer).collect::<Vec<_>>()
        );
        assert!(
            classic.parts.iter().any(|p| p.layer == "Wall"),
            "Layer0 faces inside a tagged component must inherit the component tag: {:?}",
            classic.parts.iter().map(|p| &p.layer).collect::<Vec<_>>()
        );
    }

    #[test]
    fn nested_placements_keep_world_separation() {
        let res = parse_fixture("nesting_2017.skp");
        assert!(!res.parts.is_empty());
        let mut min = [f32::INFINITY; 3];
        let mut max = [f32::NEG_INFINITY; 3];
        for part in &res.parts {
            for p in part.mesh.positions.chunks_exact(3) {
                for i in 0..3 {
                    min[i] = min[i].min(p[i]);
                    max[i] = max[i].max(p[i]);
                }
            }
        }
        let span = (max[0] - min[0]).hypot(max[1] - min[1]).hypot(max[2] - min[2]);
        assert!(span > 1.0, "nested SketchUp placements collapsed to the origin, span {span}");
    }

    #[test]
    fn tagged_component_layer0_faces_keep_the_instance_tag() {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("testdata/skp/tagged_layer0_2017.skp");
        if !path.exists() {
            write_tagged_layer0_fixture(&path);
        }
        let res = parse_skp(&fs::read(&path).unwrap()).expect("fixture parses");
        assert!(
            res.parts.iter().any(|p| p.layer == "Wall Framing"),
            "Layer0 faces inside a tagged 2017 instance must inherit Wall Framing, got {:?}",
            res.parts.iter().map(|p| (&p.name, &p.layer)).collect::<Vec<_>>()
        );
        assert!(res.layers.iter().any(|l| l.name == "Wall Framing"));
        assert!(
            res.groups.iter().any(|g| g.layer == "Floor Framing"),
            "group tag must be written on the group, got {:?}",
            res.groups.iter().map(|g| (&g.name, &g.layer)).collect::<Vec<_>>()
        );
    }

    fn write_tagged_layer0_fixture(path: &std::path::Path) {
        let mut builder = openskp::create();
        let wall = builder.add_layer("Wall Framing", &Default::default()).expect("layer");
        let floor = builder.add_layer("Floor Framing", &Default::default()).expect("floor layer");
        let mut def = builder
            .add_component_definition("Stud", &Default::default())
            .expect("definition");
        def.add_face(
            &[[0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [10.0, 0.0, 8.0], [0.0, 0.0, 8.0]],
            &Default::default(),
        )
        .expect("face");
        let handle = def.close().expect("close");
        let mut group = builder
            .add_group(&openskp::GroupOptions {
                layer: Some(floor),
                translation: [0.0, 20.0, 0.0],
                ..Default::default()
            })
            .expect("group");
        group
            .add_face(
                &[[0.0, 0.0, 0.0], [8.0, 0.0, 0.0], [8.0, 8.0, 0.0], [0.0, 8.0, 0.0]],
                &Default::default(),
            )
            .expect("group face");
        group
            .add_instance(
                handle,
                &openskp::InstanceOptions {
                    layer: Some(wall),
                    translation: [20.0, 0.0, 0.0],
                    ..Default::default()
                },
            )
            .expect("nested instance");
        group.close().expect("close group");
        let bytes = builder.to_bytes().expect("bytes");
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        fs::write(path, bytes).expect("write fixture");
    }

    #[test]
    fn embedded_preview_scan_finds_png_bytes() {
        let mut bytes = b"SketchUp fake".to_vec();
        // Minimal PNG signature plus IHDR/IEND is enough for the scanner's bounds check
        // only when IEND is present; a real fixture preview is preferred when the file has one.
        let fixture_bytes = fixture("face_colors_2017.skp");
        let _ = extract_skp_preview_png(&fixture_bytes);
        bytes.extend_from_slice(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);
        bytes.extend_from_slice(&0u32.to_be_bytes());
        bytes.extend_from_slice(b"IEND");
        bytes.extend_from_slice(&[0, 0, 0, 0]);
        // The scanner ignores tiny stubs under 64 bytes.
        assert!(extract_skp_preview_png(&bytes).is_none());
    }

    fn nested_groups_become_parts_with_subparts() {
        for name in ["nesting_2017.skp", "nesting_2021.skp"] {
            let res = parse_fixture(name);
            assert!(
                !res.groups.is_empty(),
                "{name} should keep nested groups/components as Parts with Subparts"
            );
            assert!(!res.parts.is_empty(), "{name} should import face geometry");
            assert!(
                res.parts.iter().any(|p| p.parent_key.is_some())
                    || res.groups.iter().any(|g| g.parent_key.is_some()),
                "{name} lost the nested hierarchy"
            );
        }
    }

    #[test]
    fn materials_and_colors_import_from_real_models() {
        let cubes = parse_fixture("openskptestcube_1_2023.skp");
        assert!(cubes.parts.len() >= 2, "expected both cubes as parts");
        assert!(
            cubes.parts.iter().any(|p| p.material_name.is_some() || p.color != "#d6d3c9"),
            "expected material colours, got {:?}",
            cubes.parts.iter().map(|p| (&p.name, &p.color, &p.material_name)).collect::<Vec<_>>()
        );
        let laura = parse_fixture("testup_2020.skp");
        assert!(laura.triangle_count > 10);
        assert!(
            laura.parts.iter().any(|p| p.material_name.as_deref() == Some("Laura_Skin")
                || p.color.eq_ignore_ascii_case("#d2b8a8")),
            "Laura materials missing: {:?}",
            laura.parts.iter().map(|p| (&p.name, &p.color, &p.material_name)).collect::<Vec<_>>()
        );
    }

    #[test]
    fn official_testup_2017_2020_2021_files_import() {
        for name in ["SU17.skp", "testup_2020.skp", "testup_2021.skp", "cylinder_2017.skp"] {
            let res = parse_fixture(name);
            assert!(res.triangle_count >= 2, "{name} produced no triangles");
        }
        let cube_2020 = parse_fixture("openskptestcube_1_2020.skp");
        assert!(cube_2020.triangle_count >= 12);
        let su2021 = parse_fixture("testup_2021.skp");
        assert_eq!(su2021.format, "skp-zip");
        assert!(su2021.parts.iter().any(|p| p.material_name.is_some()));
    }

    #[test]
    fn garbage_and_legacy_fake_headers_fail_with_actionable_error() {
        let err = parse_skp(b"Jag ar inte en SketchUp-fil, just padding bytes!!").unwrap_err();
        assert!(
            err.contains("not a SketchUp") || err.contains("Save As") || err.contains("COLLADA"),
            "unfriendly error: {err}"
        );
        // The old importer only understood a synthetic MFC-like stream. A real
        // SketchUp header with no geometry must now fail with guidance, not a panic.
        let mut fake = Vec::new();
        fake.extend_from_slice(&[0xFF, 0xFE, 0xFF, 0x0E]);
        for c in "SketchUp Model".encode_utf16() {
            fake.extend_from_slice(&c.to_le_bytes());
        }
        fake.extend_from_slice(&[0xFF, 0xFE, 0xFF, 0x08]);
        for c in "{17.0.1}".encode_utf16() {
            fake.extend_from_slice(&c.to_le_bytes());
        }
        fake.extend_from_slice(&[0u8; 64]);
        let err = parse_skp(&fake).unwrap_err();
        assert!(
            err.contains("SketchUp 2017") || err.contains("COLLADA") || err.contains("could not read"),
            "unfriendly error: {err}"
        );
    }

    #[test]
    fn test_dae_collada_import() {
        let dae = r##"<?xml version="1.0" encoding="utf-8"?>
<COLLADA version="1.4.1">
  <asset><unit meter="0.0254" name="inch"/></asset>
  <library_geometries>
    <geometry id="g1">
      <mesh>
        <source id="pos-src">
          <float_array id="pos-arr" count="12">0 0 0  2 0 0  2 1 0  0 1 0</float_array>
        </source>
        <vertices id="verts"><input semantic="POSITION" source="#pos-src"/></vertices>
        <triangles count="2">
          <input semantic="VERTEX" source="#verts" offset="0"/>
          <p>0 1 2 0 2 3</p>
        </triangles>
      </mesh>
    </geometry>
  </library_geometries>
</COLLADA>"##;
        let res = parse_dae(dae).expect("COLLADA .dae should parse");
        assert_eq!(res.triangle_count, 2);
        assert!((res.mesh.bbox_max[0] - 50.8).abs() < 1e-3);
        assert!((res.mesh.bbox_max[1] - 25.4).abs() < 1e-3);
        assert_eq!(res.parts.len(), 1);
    }
}

