//! Cached PNG thumbnails for Open Project and My Library.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use flate2::write::ZlibEncoder;
use flate2::Compression;

use crate::mesh_bin::PackedMesh;

pub fn config_dir() -> PathBuf {
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        return PathBuf::from(profile).join(".config").join("chipcad");
    }
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
    home.join(".config").join("chipcad")
}

pub fn thumbs_dir() -> PathBuf {
    config_dir().join("thumbs")
}

fn fnv64(bytes: &[u8]) -> u64 {
    let mut h = 0xcbf29ce484222325u64;
    for b in bytes {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

pub fn cache_key(path: &Path, mtime_ms: u64) -> String {
    let canon = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let mut raw = canon.to_string_lossy().into_owned();
    raw.push('|');
    raw.push_str(&mtime_ms.to_string());
    format!("{:016x}", fnv64(raw.as_bytes()))
}

pub fn cache_path(path: &Path, mtime_ms: u64) -> PathBuf {
    thumbs_dir().join(format!("{}.png", cache_key(path, mtime_ms)))
}

pub fn file_mtime_ms(path: &Path) -> u64 {
    fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn read_cached(path: &Path) -> Option<Vec<u8>> {
    let mtime = file_mtime_ms(path);
    let cached = cache_path(path, mtime);
    fs::read(cached).ok()
}

pub fn write_cached(path: &Path, png: &[u8]) -> Result<PathBuf, String> {
    let dir = thumbs_dir();
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = cache_path(path, file_mtime_ms(path));
    fs::write(&dest, png).map_err(|e| e.to_string())?;
    Ok(dest)
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            let mask = (!(crc & 1)).wrapping_add(1);
            crc = (crc >> 1) ^ (0xedb8_8320 & mask);
        }
    }
    !crc
}

fn chunk(tag: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(12 + data.len());
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(tag);
    out.extend_from_slice(data);
    let mut crc_src = Vec::with_capacity(4 + data.len());
    crc_src.extend_from_slice(tag);
    crc_src.extend_from_slice(data);
    out.extend_from_slice(&crc32(&crc_src).to_be_bytes());
    out
}

pub fn encode_png_rgba(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    if rgba.len() != (width * height * 4) as usize {
        return Err("PNG buffer size mismatch".into());
    }
    let mut raw = Vec::with_capacity(((width * 4 + 1) * height) as usize);
    for y in 0..height {
        raw.push(0);
        let start = (y * width * 4) as usize;
        raw.extend_from_slice(&rgba[start..start + (width * 4) as usize]);
    }
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(&raw).map_err(|e| e.to_string())?;
    let compressed = encoder.finish().map_err(|e| e.to_string())?;

    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);

    let mut png = Vec::new();
    png.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);
    png.extend(chunk(b"IHDR", &ihdr));
    png.extend(chunk(b"IDAT", &compressed));
    png.extend(chunk(b"IEND", &[]));
    Ok(png)
}

fn put_pixel(buf: &mut [u8], w: u32, h: u32, x: i32, y: i32, rgb: [u8; 3]) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
        return;
    }
    let i = ((y as u32 * w + x as u32) * 4) as usize;
    buf[i] = rgb[0];
    buf[i + 1] = rgb[1];
    buf[i + 2] = rgb[2];
    buf[i + 3] = 255;
}

fn fill_tri(buf: &mut [u8], w: u32, h: u32, a: [f32; 2], b: [f32; 2], c: [f32; 2], rgb: [u8; 3]) {
    let min_x = a[0].min(b[0]).min(c[0]).floor() as i32;
    let max_x = a[0].max(b[0]).max(c[0]).ceil() as i32;
    let min_y = a[1].min(b[1]).min(c[1]).floor() as i32;
    let max_y = a[1].max(b[1]).max(c[1]).ceil() as i32;
    let area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if area.abs() < 1e-4 {
        return;
    }
    for y in min_y..=max_y {
        for x in min_x..=max_x {
            let p = [x as f32 + 0.5, y as f32 + 0.5];
            let w0 = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
            let w1 = (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0]);
            let w2 = (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0]);
            if (w0 >= 0.0 && w1 >= 0.0 && w2 >= 0.0) || (w0 <= 0.0 && w1 <= 0.0 && w2 <= 0.0) {
                put_pixel(buf, w, h, x, y, rgb);
            }
        }
    }
}

/// Software isometric thumbnail from one or more packed meshes.
pub fn raster_meshes(meshes: &[PackedMesh], width: u32, height: u32) -> Vec<u8> {
    let mut rgba = vec![0u8; (width * height * 4) as usize];
    for px in rgba.chunks_exact_mut(4) {
        px[0] = 241;
        px[1] = 245;
        px[2] = 249;
        px[3] = 255;
    }
    let mut pts: Vec<[f32; 3]> = Vec::new();
    for mesh in meshes {
        for i in 0..mesh.positions.len() / 3 {
            pts.push([mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]]);
        }
    }
    if pts.is_empty() {
        return encode_png_rgba(width, height, &rgba).unwrap_or_default();
    }
    let mut min = [f32::MAX; 2];
    let mut max = [f32::MIN; 2];
    let project = |p: [f32; 3]| -> [f32; 2] {
        [p[0] - p[1] * 0.55, p[2] + p[1] * 0.35]
    };
    let mut projected: Vec<[f32; 2]> = pts.iter().map(|p| project(*p)).collect();
    projected.sort_by(|a, b| a[0].partial_cmp(&b[0]).unwrap_or(std::cmp::Ordering::Equal));
    let lo = projected.len() / 50;
    let hi = projected.len().saturating_sub(1).saturating_sub(lo);
    for q in &projected[lo..=hi.max(lo)] {
        min[0] = min[0].min(q[0]);
        max[0] = max[0].max(q[0]);
    }
    projected.sort_by(|a, b| a[1].partial_cmp(&b[1]).unwrap_or(std::cmp::Ordering::Equal));
    for q in &projected[lo..=hi.max(lo)] {
        min[1] = min[1].min(q[1]);
        max[1] = max[1].max(q[1]);
    }
    let span_x = (max[0] - min[0]).max(1e-4);
    let span_y = (max[1] - min[1]).max(1e-4);
    let sx = (width as f32 - 24.0) / span_x;
    let sy = (height as f32 - 24.0) / span_y;
    let s = sx.min(sy);
    let map = |p: [f32; 3]| -> [f32; 2] {
        let q = project(p);
        [8.0 + (q[0] - min[0]) * s, height as f32 - 8.0 - (q[1] - min[1]) * s]
    };
    let palette = [[71, 85, 105], [37, 99, 235], [15, 118, 110], [180, 83, 9], [126, 34, 206]];
    for (mi, mesh) in meshes.iter().enumerate() {
        let rgb = palette[mi % palette.len()];
        let step = if mesh.indices.len() / 3 < 8000 { 1 } else { ((mesh.indices.len() / 3) / 4000).max(1) };
        for (ti, tri) in mesh.indices.chunks_exact(3).enumerate() {
            if ti % step != 0 {
                continue;
            }
            let mut corners = [[0.0; 2]; 3];
            let mut ok = true;
            for k in 0..3 {
                let idx = tri[k] as usize;
                if idx * 3 + 2 >= mesh.positions.len() {
                    ok = false;
                    break;
                }
                corners[k] = map([
                    mesh.positions[idx * 3],
                    mesh.positions[idx * 3 + 1],
                    mesh.positions[idx * 3 + 2],
                ]);
            }
            if ok {
                fill_tri(&mut rgba, width, height, corners[0], corners[1], corners[2], rgb);
            }
        }
    }
    encode_png_rgba(width, height, &rgba).unwrap_or_default()
}

pub fn raster_dxf(shapes: &[crate::dxf_svg::ImportedSketch2D], width: u32, height: u32) -> Vec<u8> {
    let mut rgba = vec![0u8; (width * height * 4) as usize];
    for px in rgba.chunks_exact_mut(4) {
        px[0] = 248; px[1] = 250; px[2] = 252; px[3] = 255;
    }
    let mut min = [f64::MAX; 2];
    let mut max = [f64::MIN; 2];
    for shape in shapes {
        for p in &shape.points {
            min[0] = min[0].min(p[0]); min[1] = min[1].min(p[1]);
            max[0] = max[0].max(p[0]); max[1] = max[1].max(p[1]);
        }
    }
    if !min[0].is_finite() {
        return encode_png_rgba(width, height, &rgba).unwrap_or_default();
    }
    let sx = (width as f64 - 24.0) / (max[0] - min[0]).max(1.0);
    let sy = (height as f64 - 24.0) / (max[1] - min[1]).max(1.0);
    let s = sx.min(sy);
    let map = |p: [f64; 2]| -> (i32, i32) {
        let x = 12.0 + (p[0] - min[0]) * s;
        let y = height as f64 - 12.0 - (p[1] - min[1]) * s;
        (x.round() as i32, y.round() as i32)
    };
    for shape in shapes {
        for pair in shape.points.windows(2) {
            draw_line(&mut rgba, width, height, map(pair[0]), map(pair[1]));
        }
    }
    encode_png_rgba(width, height, &rgba).unwrap_or_default()
}

fn draw_line(buf: &mut [u8], w: u32, h: u32, a: (i32, i32), b: (i32, i32)) {
    let steps = (a.0 - b.0).abs().max((a.1 - b.1).abs()).max(1);
    for i in 0..=steps {
        let t = i as f32 / steps as f32;
        let x = a.0 as f32 + (b.0 - a.0) as f32 * t;
        let y = a.1 as f32 + (b.1 - a.1) as f32 * t;
        let px = x.round() as i32;
        let py = y.round() as i32;
        for dy in -1..=1 {
            for dx in -1..=1 {
                put_pixel(buf, w, h, px + dx, py + dy, [30, 64, 110]);
            }
        }
    }
}

pub fn placeholder_png(label: &str) -> Vec<u8> {
    let w = 160u32;
    let h = 100u32;
    let mut rgba = vec![0u8; (w * h * 4) as usize];
    for px in rgba.chunks_exact_mut(4) {
        px[0] = 226;
        px[1] = 232;
        px[2] = 240;
        px[3] = 255;
    }
    let _ = label;
    encode_png_rgba(w, h, &rgba).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn png_encoder_writes_signature() {
        let rgba = vec![255u8; 8 * 8 * 4];
        let png = encode_png_rgba(8, 8, &rgba).unwrap();
        assert_eq!(&png[0..8], &[137, 80, 78, 71, 13, 10, 26, 10]);
        assert!(png.len() > 40);
    }

    #[test]
    fn cache_key_changes_with_mtime() {
        let p = Path::new("/tmp/clamp-v1.chipcad.json");
        assert_ne!(cache_key(p, 1), cache_key(p, 2));
    }

    #[test]
    fn raster_writes_non_empty_png() {
        let mesh = PackedMesh {
            positions: vec![0.0, 0.0, 0.0, 10.0, 0.0, 0.0, 0.0, 10.0, 0.0],
            normals: vec![],
            indices: vec![0, 1, 2],
            tri_faces: vec![],
            edges: vec![],
        };
        let png = raster_meshes(&[mesh], 80, 50);
        assert_eq!(&png[0..8], &[137, 80, 78, 71, 13, 10, 26, 10]);
    }
}
