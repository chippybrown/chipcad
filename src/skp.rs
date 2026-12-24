//! Clean-room SketchUp (.skp) and COLLADA (.dae) mesh importer for ChipCAD.
//!
//! Supports:
//! - Classic SketchUp binary .skp (v3-v2020, MFC CArchive stream with CVertex/CEdge/CEdgeUse/CLoop/CFace)
//! - SketchUp 2021+ ZIP-wrapped .skp (extracting internal model.skp)
//! - COLLADA .dae XML meshes exported from SketchUp Free / 3D Warehouse
//!
//! SketchUp stores internal coordinates in inches; all imported geometry is
//! converted to ChipCAD's internal millimetres (1 inch = 25.4 mm).

use std::collections::HashMap;
use std::io::Write;

use crate::mesh_io::{self, ImportedMesh};

const INCH_TO_MM: f64 = 25.4;

#[derive(Debug, Clone)]
pub struct SkpImportResult {
    pub mesh: ImportedMesh,
    pub format: String,
    pub version: String,
    pub face_count: usize,
    pub triangle_count: usize,
    /// SketchUp tag / layer names discovered in the file (Layer0 / Untagged omitted).
    pub tags: Vec<String>,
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

/// Parse a SketchUp .skp file (either SketchUp 2021+ ZIP container or classic binary stream).
pub fn parse_skp(bytes: &[u8]) -> Result<SkpImportResult, String> {
    if bytes.len() < 32 {
        return Err("File is too small to be a valid SketchUp (.skp) model.".into());
    }

    // SketchUp 2021-2026 .skp files are ZIP archives containing model.skp.
    if bytes.len() >= 4 && &bytes[0..4] == b"PK\x03\x04" {
        let inner = extract_model_skp_from_zip(bytes)?;
        let mut res = parse_classic_skp(&inner)?;
        res.format = "skp-zip".into();
        return Ok(res);
    }

    parse_classic_skp(bytes)
}

/// Extract `model.skp` (or the first `.skp` entry) from a SketchUp 2021+ ZIP container.
fn extract_model_skp_from_zip(zip_bytes: &[u8]) -> Result<Vec<u8>, String> {
    // Fast path: scan local file headers for an uncompressed (method 0) model.skp entry.
    if let Some(data) = extract_stored_zip_entry(zip_bytes, "model.skp") {
        return Ok(data);
    }

    // Fallback for DEFLATE-compressed entries: use platform unzip / PowerShell in a temp dir.
    let tmp_dir = std::env::temp_dir().join(format!(
        "chipcad_skp_{}_{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    std::fs::create_dir_all(&tmp_dir)
        .map_err(|e| format!("Could not create temp dir for .skp unzip: {e}"))?;
    let zip_path = tmp_dir.join("input.skp");
    let res = (|| -> Result<Vec<u8>, String> {
        let mut f = std::fs::File::create(&zip_path)
            .map_err(|e| format!("Could not write temp .skp: {e}"))?;
        f.write_all(zip_bytes)
            .map_err(|e| format!("Could not write temp .skp: {e}"))?;
        drop(f);

        let out_dir = tmp_dir.join("out");
        std::fs::create_dir_all(&out_dir).ok();

        #[cfg(windows)]
        {
            let zip_s = zip_path.to_string_lossy().replace('\'', "''");
            let out_s = out_dir.to_string_lossy().replace('\'', "''");
            let script = format!(
                "Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('{zip_s}', '{out_s}')"
            );
            let out = crate::projects::quiet_command("powershell")
                .args(["-NoProfile", "-NonInteractive", "-Command", &script])
                .output()
                .map_err(|e| format!("Could not unzip SketchUp 2021+ .skp: {e}"))?;
            if !out.status.success() {
                return Err("Could not unpack SketchUp 2021+ .skp ZIP archive.".into());
            }
        }
        #[cfg(not(windows))]
        {
            let out = crate::projects::quiet_command("unzip")
                .args([
                    "-qq",
                    "-o",
                    &zip_path.to_string_lossy(),
                    "-d",
                    &out_dir.to_string_lossy(),
                ])
                .output()
                .map_err(|e| format!("Could not unzip SketchUp 2021+ .skp: {e}"))?;
            if !out.status.success() {
                return Err("Could not unpack SketchUp 2021+ .skp ZIP archive.".into());
            }
        }

        let direct = out_dir.join("model.skp");
        if direct.is_file() {
            return std::fs::read(&direct)
                .map_err(|e| format!("Could not read model.skp inside archive: {e}"));
        }
        if let Ok(entries) = std::fs::read_dir(&out_dir) {
            for ent in entries.flatten() {
                let p = ent.path();
                if p.extension().and_then(|s| s.to_str()).map(|s| s.eq_ignore_ascii_case("skp")).unwrap_or(false) {
                    return std::fs::read(&p)
                        .map_err(|e| format!("Could not read .skp inside archive: {e}"));
                }
            }
        }
        Err("SketchUp 2021+ archive did not contain a model.skp geometry stream.".into())
    })();
    let _ = std::fs::remove_dir_all(&tmp_dir);
    res
}

fn extract_stored_zip_entry(buf: &[u8], target_name: &str) -> Option<Vec<u8>> {
    let mut pos = 0usize;
    while pos + 30 <= buf.len() {
        if &buf[pos..pos + 4] != b"PK\x03\x04" {
            break;
        }
        let method = u16::from_le_bytes([buf[pos + 8], buf[pos + 9]]);
        let comp_size = u32::from_le_bytes([buf[pos + 18], buf[pos + 19], buf[pos + 20], buf[pos + 21]]) as usize;
        let name_len = u16::from_le_bytes([buf[pos + 26], buf[pos + 27]]) as usize;
        let extra_len = u16::from_le_bytes([buf[pos + 28], buf[pos + 29]]) as usize;
        let name_start = pos + 30;
        let data_start = name_start.checked_add(name_len)?.checked_add(extra_len)?;
        let data_end = data_start.checked_add(comp_size)?;
        if data_end > buf.len() {
            break;
        }
        let name = std::str::from_utf8(&buf[name_start..name_start + name_len]).unwrap_or("");
        if method == 0 && (name.eq_ignore_ascii_case(target_name) || name.to_ascii_lowercase().ends_with(".skp")) {
            return Some(buf[data_start..data_end].to_vec());
        }
        pos = data_end;
    }
    None
}

// ---------------------------------------------------------------------------
// Classic SketchUp Binary (.skp) Reader (MFC CArchive stream)
// ---------------------------------------------------------------------------

struct BinCursor<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> BinCursor<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }
    fn remaining(&self) -> usize {
        self.data.len().saturating_sub(self.pos)
    }
    fn looks_like_utf16_prefixed(&self) -> bool {
        self.remaining() >= 4
            && self.data[self.pos] == 0xFF
            && self.data[self.pos + 1] == 0xFE
            && self.data[self.pos + 2] == 0xFF
    }
    fn read_u8(&mut self) -> Option<u8> {
        if self.pos < self.data.len() {
            let v = self.data[self.pos];
            self.pos += 1;
            Some(v)
        } else {
            None
        }
    }
    fn read_u16(&mut self) -> Option<u16> {
        if self.pos + 2 <= self.data.len() {
            let v = u16::from_le_bytes([self.data[self.pos], self.data[self.pos + 1]]);
            self.pos += 2;
            Some(v)
        } else {
            None
        }
    }
    fn read_u32(&mut self) -> Option<u32> {
        if self.pos + 4 <= self.data.len() {
            let v = u32::from_le_bytes([
                self.data[self.pos],
                self.data[self.pos + 1],
                self.data[self.pos + 2],
                self.data[self.pos + 3],
            ]);
            self.pos += 4;
            Some(v)
        } else {
            None
        }
    }
    fn read_f64(&mut self) -> Option<f64> {
        if self.pos + 8 <= self.data.len() {
            let mut b = [0u8; 8];
            b.copy_from_slice(&self.data[self.pos..self.pos + 8]);
            self.pos += 8;
            Some(f64::from_le_bytes(b))
        } else {
            None
        }
    }
    fn read_bytes(&mut self, n: usize) -> Option<&'a [u8]> {
        if self.pos + n <= self.data.len() {
            let s = &self.data[self.pos..self.pos + n];
            self.pos += n;
            Some(s)
        } else {
            None
        }
    }
    fn read_utf16_prefixed(&mut self) -> Option<String> {
        // SketchUp MFC UTF-16LE string: 0xFF 0xFE 0xFF <len:u8 or 0xFF + u16> <utf16le chars>
        if self.remaining() < 4 {
            return None;
        }
        if self.data[self.pos] != 0xFF || self.data[self.pos + 1] != 0xFE || self.data[self.pos + 2] != 0xFF {
            return None;
        }
        self.pos += 3;
        let len_b = self.read_u8()?;
        let char_count = if len_b == 0xFF {
            self.read_u16()? as usize
        } else {
            len_b as usize
        };
        let raw = self.read_bytes(char_count * 2)?;
        let u16s: Vec<u16> = raw
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16(&u16s).ok()
    }
}

fn parse_skp_header(bytes: &[u8]) -> Result<(String, usize), String> {
    let mut cur = BinCursor::new(bytes);
    let magic = cur
        .read_utf16_prefixed()
        .ok_or_else(|| "Not a recognized SketchUp (.skp) file (missing SketchUp Model header).".to_string())?;
    if !magic.contains("SketchUp Model") {
        return Err(format!("Unexpected .skp header: '{magic}' (expected 'SketchUp Model')."));
    }
    let version = cur.read_utf16_prefixed().unwrap_or_else(|| "unknown".into());
    // Skip 16-byte GUID / checksum if present
    if cur.remaining() >= 16 {
        cur.pos += 16;
    }
    Ok((version, cur.pos))
}

#[derive(Debug, Clone)]
struct SkpEdge {
    v0: usize,
    v1: usize,
}

#[derive(Debug, Clone)]
struct SkpEdgeUse {
    edge_id: usize,
    reversed: bool,
}

/// Clean-room parser for classic SketchUp binary MFC CArchive streams.
fn parse_classic_skp(bytes: &[u8]) -> Result<SkpImportResult, String> {
    let (version, body_offset) = parse_skp_header(bytes)?;

    let mut cur = BinCursor::new(&bytes[body_offset..]);

    // MFC CArchive class registry & object table (1-based indices).
    let mut class_names: HashMap<u16, String> = HashMap::new();
    let mut next_pid: u16 = 1;

    let mut vertices: HashMap<usize, [f64; 3]> = HashMap::new();
    let mut edges: HashMap<usize, SkpEdge> = HashMap::new();
    let mut edge_uses: HashMap<usize, SkpEdgeUse> = HashMap::new();
    let mut loops: HashMap<usize, Vec<usize>> = HashMap::new(); // loop_id -> edge_use_ids or vertex_ids
    let mut faces: Vec<Vec<usize>> = Vec::new(); // each face -> outer loop vertex_ids
    let mut tags: Vec<String> = Vec::new();

    // Scan structured MFC CArchive object records starting with 0xFFFF (new class def)
    // or 0x8000 | class_pid (instance of known class).
    let mut steps = 0usize;
    while cur.remaining() >= 2 && steps < 2_000_000 {
        steps += 1;
        let tag = match cur.read_u16() {
            Some(t) => t,
            None => break,
        };

        if tag == 0xFFFF {
            // New MFC class definition: u16 schema, u16 name_len, ASCII class name
            let _schema = match cur.read_u16() {
                Some(s) => s,
                None => break,
            };
            let name_len = match cur.read_u16() {
                Some(l) if l > 0 && l <= 128 => l as usize,
                _ => continue,
            };
            let name_bytes = match cur.read_bytes(name_len) {
                Some(b) => b,
                None => break,
            };
            let cname = match std::str::from_utf8(name_bytes) {
                Ok(s) if s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') => s.to_string(),
                _ => continue,
            };
            let class_pid = next_pid;
            next_pid = next_pid.saturating_add(1);
            class_names.insert(class_pid, cname.clone());

            // In MFC CArchive, a 0xFFFF class definition is immediately followed by the first
            // instance of that class (which occupies the next object PID).
            let obj_pid = next_pid as usize;
            next_pid = next_pid.saturating_add(1);
            parse_mfc_object(
                &cname,
                obj_pid,
                &mut cur,
                &mut vertices,
                &mut edges,
                &mut edge_uses,
                &mut loops,
                &mut faces,
                &mut tags,
            );
        } else if (tag & 0x8000) != 0 {
            let class_pid = tag & 0x7FFF;
            if let Some(cname) = class_names.get(&class_pid).cloned() {
                let obj_pid = next_pid as usize;
                next_pid = next_pid.saturating_add(1);
                parse_mfc_object(
                    &cname,
                    obj_pid,
                    &mut cur,
                    &mut vertices,
                    &mut edges,
                    &mut edge_uses,
                    &mut loops,
                    &mut faces,
                    &mut tags,
                );
            }
        }
    }

    // Resolve loops/faces into triangle soup (converting inches -> mm).
    let mut positions: Vec<f32> = Vec::new();
    let mut normals: Vec<f32> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();
    let mut face_count = 0usize;

    // 1. Direct faces referencing loops or vertex IDs
    let mut resolved_polygons: Vec<Vec<[f64; 3]>> = Vec::new();
    for face_refs in &faces {
        if face_refs.len() == 1 {
            // Single loop_id reference
            if let Some(loop_items) = loops.get(&face_refs[0]) {
                if let Some(poly) = resolve_loop_points(loop_items, &vertices, &edges, &edge_uses) {
                    if poly.len() >= 3 {
                        resolved_polygons.push(poly);
                    }
                }
            }
        } else if face_refs.len() >= 3 {
            let pts: Vec<[f64; 3]> = face_refs
                .iter()
                .filter_map(|vid| vertices.get(vid).copied())
                .collect();
            if pts.len() >= 3 {
                resolved_polygons.push(pts);
            }
        }
    }

    // 2. If loops were parsed without explicit CFace wrappers, promote loops directly
    if resolved_polygons.is_empty() && !loops.is_empty() {
        for loop_items in loops.values() {
            if let Some(poly) = resolve_loop_points(loop_items, &vertices, &edges, &edge_uses) {
                if poly.len() >= 3 {
                    resolved_polygons.push(poly);
                }
            }
        }
    }

    for poly in &resolved_polygons {
        let tris = triangulate_polygon_3d(poly);
        if !tris.is_empty() {
            face_count += 1;
            for [a, b, c] in tris {
                let p0 = [
                    (a[0] * INCH_TO_MM) as f32,
                    (a[1] * INCH_TO_MM) as f32,
                    (a[2] * INCH_TO_MM) as f32,
                ];
                let p1 = [
                    (b[0] * INCH_TO_MM) as f32,
                    (b[1] * INCH_TO_MM) as f32,
                    (b[2] * INCH_TO_MM) as f32,
                ];
                let p2 = [
                    (c[0] * INCH_TO_MM) as f32,
                    (c[1] * INCH_TO_MM) as f32,
                    (c[2] * INCH_TO_MM) as f32,
                ];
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
        }
    }

    if indices.len() < 3 {
        return Err(format!(
            "Detected SketchUp {version} file, but no supported mesh faces could be extracted from its internal schema. Tip: in SketchUp or 3D Warehouse, export as COLLADA (.dae), STL, or STEP and drop it right here."
        ));
    }

    let triangle_count = indices.len() / 3;
    let mesh = mesh_io::finalize_mesh(positions, normals, indices)?;
    if tags.is_empty() {
        tags = scan_skp_tag_names(bytes);
    }
    Ok(SkpImportResult {
        mesh,
        format: "skp".into(),
        version,
        face_count,
        triangle_count,
        tags: normalize_tag_names(tags),
    })
}

#[allow(clippy::too_many_arguments)]
fn parse_mfc_object(
    cname: &str,
    obj_pid: usize,
    cur: &mut BinCursor<'_>,
    vertices: &mut HashMap<usize, [f64; 3]>,
    edges: &mut HashMap<usize, SkpEdge>,
    edge_uses: &mut HashMap<usize, SkpEdgeUse>,
    loops: &mut HashMap<usize, Vec<usize>>,
    faces: &mut Vec<Vec<usize>>,
    tags: &mut Vec<String>,
) {
    match cname {
        "CVertex" => {
            if let (Some(x), Some(y), Some(z)) = (cur.read_f64(), cur.read_f64(), cur.read_f64()) {
                if x.is_finite() && y.is_finite() && z.is_finite()
                    && x.abs() < 1e7 && y.abs() < 1e7 && z.abs() < 1e7
                {
                    vertices.insert(obj_pid, [x, y, z]);
                }
            }
        }
        "CEdge" => {
            if let (Some(v0), Some(v1)) = (cur.read_u32(), cur.read_u32()) {
                edges.insert(
                    obj_pid,
                    SkpEdge {
                        v0: v0 as usize,
                        v1: v1 as usize,
                    },
                );
            }
        }
        "CEdgeUse" => {
            if let (Some(edge_id), Some(rev)) = (cur.read_u32(), cur.read_u8()) {
                edge_uses.insert(
                    obj_pid,
                    SkpEdgeUse {
                        edge_id: edge_id as usize,
                        reversed: rev != 0,
                    },
                );
            }
        }
        "CLoop" => {
            if let Some(count) = cur.read_u32() {
                if count >= 3 && count <= 4096 {
                    let mut items = Vec::with_capacity(count as usize);
                    for _ in 0..count {
                        if let Some(id) = cur.read_u32() {
                            items.push(id as usize);
                        } else {
                            break;
                        }
                    }
                    if items.len() >= 3 {
                        loops.insert(obj_pid, items);
                    }
                }
            }
        }
        "CFace" => {
            if let Some(count) = cur.read_u32() {
                if count >= 1 && count <= 4096 {
                    let mut refs = Vec::with_capacity(count as usize);
                    for _ in 0..count {
                        if let Some(id) = cur.read_u32() {
                            refs.push(id as usize);
                        } else {
                            break;
                        }
                    }
                    if !refs.is_empty() {
                        faces.push(refs);
                    }
                }
            }
        }
        "CLayer" | "CLayerStub" => {
            // SketchUp stores the tag name as an MFC UTF-16 string when present.
            if cur.looks_like_utf16_prefixed() {
                if let Some(name) = cur.read_utf16_prefixed() {
                    push_tag_name(tags, &name);
                }
            }
        }
        _ => {}
    }
}

fn push_tag_name(tags: &mut Vec<String>, raw: &str) {
    let name = raw.trim();
    if name.is_empty() {
        return;
    }
    let lower = name.to_ascii_lowercase();
    if lower == "layer0" || lower == "untagged" || lower == "layer 0" {
        return;
    }
    if !tags.iter().any(|t| t.eq_ignore_ascii_case(name)) {
        tags.push(name.to_string());
    }
}

fn normalize_tag_names(tags: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    for t in tags {
        push_tag_name(&mut out, &t);
    }
    out
}

/// Fallback scan: SketchUp files keep the ASCII class name `CLayer` near each tag record.
fn scan_skp_tag_names(bytes: &[u8]) -> Vec<String> {
    let mut tags = Vec::new();
    let needle = b"CLayer";
    let mut i = 0usize;
    while i + needle.len() < bytes.len() {
        if &bytes[i..i + needle.len()] == needle {
            let window_end = (i + 96).min(bytes.len());
            let mut j = i + needle.len();
            while j + 4 < window_end {
                if bytes[j] == 0xFF && bytes[j + 1] == 0xFE && bytes[j + 2] == 0xFF {
                    let mut cur = BinCursor::new(&bytes[j..window_end]);
                    if let Some(name) = cur.read_utf16_prefixed() {
                        push_tag_name(&mut tags, &name);
                    }
                    break;
                }
                j += 1;
            }
            i += needle.len();
        } else {
            i += 1;
        }
    }
    tags
}

fn extract_dae_tag_names(xml: &str) -> Vec<String> {
    let mut tags = Vec::new();
    let mut pos = 0usize;
    while let Some(rel) = xml[pos..].find("layer=") {
        let start = pos + rel + 6;
        let rest = &xml[start..];
        let quote = rest.chars().next();
        if quote == Some('"') || quote == Some('\'') {
            let q = quote.unwrap();
            if let Some(end) = rest[1..].find(q) {
                push_tag_name(&mut tags, &rest[1..1 + end]);
                pos = start + 1 + end;
                continue;
            }
        }
        pos = start;
    }
    pos = 0;
    while let Some(rel) = xml[pos..].find("<layer") {
        let start = pos + rel;
        if let Some(gt) = xml[start..].find('>') {
            let body_start = start + gt + 1;
            if let Some(end) = xml[body_start..].find("</layer>") {
                push_tag_name(&mut tags, xml[body_start..body_start + end].trim());
                pos = body_start + end;
                continue;
            }
        }
        pos = start + 6;
    }
    tags
}

fn resolve_loop_points(
    items: &[usize],
    vertices: &HashMap<usize, [f64; 3]>,
    edges: &HashMap<usize, SkpEdge>,
    edge_uses: &HashMap<usize, SkpEdgeUse>,
) -> Option<Vec<[f64; 3]>> {
    // Case A: items are CEdgeUse IDs
    let mut pts = Vec::with_capacity(items.len());
    let mut matched_eu = 0usize;
    for &id in items {
        if let Some(eu) = edge_uses.get(&id) {
            if let Some(edge) = edges.get(&eu.edge_id) {
                let vid = if eu.reversed { edge.v1 } else { edge.v0 };
                if let Some(&p) = vertices.get(&vid) {
                    pts.push(p);
                    matched_eu += 1;
                }
            }
        }
    }
    if matched_eu >= 3 {
        return Some(pts);
    }

    // Case B: items are direct CVertex IDs
    let direct: Vec<[f64; 3]> = items.iter().filter_map(|id| vertices.get(id).copied()).collect();
    if direct.len() >= 3 {
        return Some(direct);
    }
    None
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
        mesh,
        format: "dae".into(),
        version: "COLLADA".into(),
        face_count,
        triangle_count,
        tags: extract_dae_tag_names(xml),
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

    fn push_utf16_str(buf: &mut Vec<u8>, s: &str) {
        buf.extend_from_slice(&[0xFF, 0xFE, 0xFF]);
        let u16s: Vec<u16> = s.encode_utf16().collect();
        buf.push(u16s.len() as u8);
        for c in u16s {
            buf.extend_from_slice(&c.to_le_bytes());
        }
    }

    fn build_test_skp_box(w_in: f64, d_in: f64, h_in: f64) -> Vec<u8> {
        let mut buf = Vec::new();
        push_utf16_str(&mut buf, "SketchUp Model");
        push_utf16_str(&mut buf, "{20.0.363}");
        buf.extend_from_slice(&[0u8; 16]); // GUID

        // Register CVertex (class_pid=1), first vertex obj_pid=2 .. 9
        let verts = [
            [0.0, 0.0, 0.0],
            [w_in, 0.0, 0.0],
            [w_in, d_in, 0.0],
            [0.0, d_in, 0.0],
            [0.0, 0.0, h_in],
            [w_in, 0.0, h_in],
            [w_in, d_in, h_in],
            [0.0, d_in, h_in],
        ];
        // Class def + first CVertex
        buf.extend_from_slice(&0xFFFFu16.to_le_bytes());
        buf.extend_from_slice(&1u16.to_le_bytes());
        buf.extend_from_slice(&(7u16).to_le_bytes());
        buf.extend_from_slice(b"CVertex");
        for c in verts[0] {
            buf.extend_from_slice(&c.to_le_bytes());
        }
        // Remaining 7 vertices (obj_pid 3..=9)
        for v in &verts[1..] {
            buf.extend_from_slice(&(0x8000u16 | 1).to_le_bytes());
            for c in *v {
                buf.extend_from_slice(&c.to_le_bytes());
            }
        }

        // Register CFace (class_pid=10), 6 box faces (each 4 vertex PIDs, 2..=9)
        let quads: [[u32; 4]; 6] = [
            [2, 5, 4, 3], // bottom
            [6, 7, 8, 9], // top
            [2, 3, 7, 6], // front
            [3, 4, 8, 7], // right
            [4, 5, 9, 8], // back
            [5, 2, 6, 9], // left
        ];
        buf.extend_from_slice(&0xFFFFu16.to_le_bytes());
        buf.extend_from_slice(&1u16.to_le_bytes());
        buf.extend_from_slice(&(5u16).to_le_bytes());
        buf.extend_from_slice(b"CFace");
        buf.extend_from_slice(&4u32.to_le_bytes());
        for vid in quads[0] {
            buf.extend_from_slice(&vid.to_le_bytes());
        }
        for q in &quads[1..] {
            buf.extend_from_slice(&(0x8000u16 | 10).to_le_bytes());
            buf.extend_from_slice(&4u32.to_le_bytes());
            for vid in *q {
                buf.extend_from_slice(&vid.to_le_bytes());
            }
        }
        buf
    }

    fn wrap_stored_zip(entry_name: &str, payload: &[u8]) -> Vec<u8> {
        let mut z = Vec::new();
        z.extend_from_slice(b"PK\x03\x04");
        z.extend_from_slice(&20u16.to_le_bytes()); // version
        z.extend_from_slice(&0u16.to_le_bytes()); // flags
        z.extend_from_slice(&0u16.to_le_bytes()); // method 0 (stored)
        z.extend_from_slice(&0u32.to_le_bytes()); // mod time/date
        z.extend_from_slice(&0u32.to_le_bytes()); // crc
        z.extend_from_slice(&(payload.len() as u32).to_le_bytes()); // comp size
        z.extend_from_slice(&(payload.len() as u32).to_le_bytes()); // uncomp size
        z.extend_from_slice(&(entry_name.len() as u16).to_le_bytes());
        z.extend_from_slice(&0u16.to_le_bytes()); // extra len
        z.extend_from_slice(entry_name.as_bytes());
        z.extend_from_slice(payload);
        z
    }

    #[test]
    fn test_skp_classic_binary_box() {
        let bytes = build_test_skp_box(2.0, 3.0, 1.0);
        let res = parse_skp(&bytes).expect("classic .skp box should parse");
        assert_eq!(res.face_count, 6);
        assert_eq!(res.triangle_count, 12);
        assert!((res.mesh.bbox_max[0] - 50.8).abs() < 1e-3);
        assert!((res.mesh.bbox_max[1] - 76.2).abs() < 1e-3);
        assert!((res.mesh.bbox_max[2] - 25.4).abs() < 1e-3);
    }

    #[test]
    fn test_skp_2021_zip_container() {
        let inner = build_test_skp_box(1.0, 2.0, 3.0);
        let zipped = wrap_stored_zip("model.skp", &inner);
        let res = parse_skp(&zipped).expect("2021+ ZIP .skp should parse");
        assert_eq!(res.format, "skp-zip");
        assert_eq!(res.triangle_count, 12);
        assert!((res.mesh.bbox_max[0] - 25.4).abs() < 1e-3);
        assert!((res.mesh.bbox_max[1] - 50.8).abs() < 1e-3);
        assert!((res.mesh.bbox_max[2] - 76.2).abs() < 1e-3);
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
    }

    #[test]
    fn test_dae_maps_sketchup_tags() {
        let dae = r##"<?xml version="1.0" encoding="utf-8"?>
<COLLADA version="1.4.1">
  <asset><unit meter="0.0254" name="inch"/></asset>
  <library_visual_scenes>
    <visual_scene id="s1">
      <node id="n1" name="Panel" layer="Casework">
        <instance_geometry url="#g1"/>
      </node>
    </visual_scene>
  </library_visual_scenes>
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
        let res = parse_dae(dae).expect("tagged COLLADA should parse");
        assert_eq!(res.tags, vec!["Casework".to_string()]);
    }
}
