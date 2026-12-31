//! Picture-to-3D-relief for CNC carving (ArtCAM / VCarve / Aspire style).
//!
//! A relief is a heightfield solid: a rectangular (or face-placed) plaque whose
//! top surface follows a grayscale depth map. White is high by default.
//!
//! Photo-to-depth: this build estimates depth from luminance with edge-aware
//! (bilateral) smoothing. A neural monocular model is not bundled; see
//! `depth_status()` for the method label shown in the UI.

use image::GenericImageView;
use serde::{Deserialize, Serialize};

use crate::mesh_io::{self, ImportedMesh};
use crate::model::{AppState, MeshDto, Part, PartBase};

pub const DEPTH_METHOD_HEIGHTMAP: &str = "heightmap";
pub const DEPTH_METHOD_LUMINANCE: &str = "luminance_edge_aware";
pub const SOURCE_HEIGHTMAP: &str = "heightmap";
pub const SOURCE_PHOTO: &str = "photo";
pub const MODE_RAISED: &str = "raised";
pub const MODE_RECESSED: &str = "recessed";

pub fn default_keep_aspect() -> bool {
    true
}
pub fn default_mode() -> String {
    MODE_RAISED.to_string()
}
pub fn default_resolution() -> u32 {
    128
}
pub fn default_source_kind() -> String {
    SOURCE_HEIGHTMAP.to_string()
}
pub fn default_depth_method() -> String {
    DEPTH_METHOD_HEIGHTMAP.to_string()
}
pub fn default_blur() -> f64 {
    0.6
}
pub fn default_max_depth() -> f64 {
    6.0
}
pub fn default_base() -> f64 {
    8.0
}
pub fn default_width() -> f64 {
    120.0
}

/// Settings stored on a Relief part (image payload lives on `PartBase::Relief`).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ReliefSettings {
    #[serde(default = "default_source_kind")]
    pub source_kind: String,
    #[serde(default = "default_depth_method")]
    pub depth_method: String,
    #[serde(default = "default_width")]
    pub width_mm: f64,
    #[serde(default = "default_width")]
    pub height_mm: f64,
    #[serde(default = "default_keep_aspect")]
    pub keep_aspect: bool,
    #[serde(default = "default_max_depth")]
    pub max_depth_mm: f64,
    #[serde(default = "default_base")]
    pub base_thickness_mm: f64,
    #[serde(default = "default_mode")]
    pub mode: String,
    #[serde(default)]
    pub invert: bool,
    #[serde(default = "default_blur")]
    pub blur: f64,
    #[serde(default = "default_resolution")]
    pub resolution: u32,
    #[serde(default)]
    pub origin: [f64; 3],
    #[serde(default = "axis_x")]
    pub u_axis: [f64; 3],
    #[serde(default = "axis_y")]
    pub v_axis: [f64; 3],
    #[serde(default = "axis_z")]
    pub normal: [f64; 3],
}

fn axis_x() -> [f64; 3] {
    [1.0, 0.0, 0.0]
}
fn axis_y() -> [f64; 3] {
    [0.0, 1.0, 0.0]
}
fn axis_z() -> [f64; 3] {
    [0.0, 0.0, 1.0]
}

impl Default for ReliefSettings {
    fn default() -> Self {
        Self {
            source_kind: default_source_kind(),
            depth_method: default_depth_method(),
            width_mm: default_width(),
            height_mm: default_width(),
            keep_aspect: true,
            max_depth_mm: default_max_depth(),
            base_thickness_mm: default_base(),
            mode: default_mode(),
            invert: false,
            blur: default_blur(),
            resolution: default_resolution(),
            origin: [0.0, 0.0, 0.0],
            u_axis: axis_x(),
            v_axis: axis_y(),
            normal: axis_z(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct HeightMap {
    pub width: usize,
    pub height: usize,
    /// Row-major, v = 0 is the bottom of the relief (image top is flipped so
    /// the picture reads upright when viewed from +normal). Values in 0..=1.
    pub values: Vec<f32>,
    pub src_width: u32,
    pub src_height: u32,
    #[allow(dead_code)]
    pub bit_depth: u8,
}

#[derive(Clone, Debug, Serialize)]
pub struct DepthStatus {
    pub method: String,
    pub label: String,
    pub neural_model_available: bool,
    pub neural_model_name: Option<String>,
    pub neural_model_license: Option<String>,
    pub notes: String,
}

pub fn depth_status() -> DepthStatus {
    DepthStatus {
        method: DEPTH_METHOD_LUMINANCE.to_string(),
        label: "Luminance depth (offline fallback)".to_string(),
        neural_model_available: false,
        neural_model_name: None,
        neural_model_license: None,
        notes: "Photo to depth uses luminance with edge-aware smoothing. No neural depth model is bundled in this build (a Depth Anything V2 Small / Apache-2.0 download can be added later). Height maps are used as-is.".to_string(),
    }
}

pub fn decode_image_bytes(bytes: &[u8]) -> Result<(image::DynamicImage, u8), String> {
    if bytes.len() < 8 {
        return Err("Image file is too small".into());
    }
    let img = image::load_from_memory(bytes).map_err(|e| format!("Could not read image: {e}"))?;
    let bit_depth = match img {
        image::DynamicImage::ImageLuma16(_)
        | image::DynamicImage::ImageLumaA16(_)
        | image::DynamicImage::ImageRgb16(_)
        | image::DynamicImage::ImageRgba16(_) => 16,
        _ => 8,
    };
    Ok((img, bit_depth))
}

fn pixel_luma01(img: &image::DynamicImage, x: u32, y: u32) -> f32 {
    match img {
        image::DynamicImage::ImageLuma8(buf) => buf.get_pixel(x, y).0[0] as f32 / 255.0,
        image::DynamicImage::ImageLumaA8(buf) => buf.get_pixel(x, y).0[0] as f32 / 255.0,
        image::DynamicImage::ImageLuma16(buf) => buf.get_pixel(x, y).0[0] as f32 / 65535.0,
        image::DynamicImage::ImageLumaA16(buf) => buf.get_pixel(x, y).0[0] as f32 / 65535.0,
        image::DynamicImage::ImageRgb16(buf) => {
            let p = buf.get_pixel(x, y).0;
            rec709(p[0] as f32 / 65535.0, p[1] as f32 / 65535.0, p[2] as f32 / 65535.0)
        }
        image::DynamicImage::ImageRgba16(buf) => {
            let p = buf.get_pixel(x, y).0;
            rec709(p[0] as f32 / 65535.0, p[1] as f32 / 65535.0, p[2] as f32 / 65535.0)
        }
        other => {
            let p = other.get_pixel(x, y).0;
            rec709(p[0] as f32 / 255.0, p[1] as f32 / 255.0, p[2] as f32 / 255.0)
        }
    }
}

fn rec709(r: f32, g: f32, b: f32) -> f32 {
    (0.2126 * r + 0.7152 * g + 0.0722 * b).clamp(0.0, 1.0)
}

/// Decode an image into a source-resolution luminance map (image-top = row 0).
pub fn image_to_luma(bytes: &[u8]) -> Result<(Vec<f32>, u32, u32, u8), String> {
    let (img, bits) = decode_image_bytes(bytes)?;
    let (w, h) = img.dimensions();
    if w < 2 || h < 2 {
        return Err("Image must be at least 2×2 pixels".into());
    }
    if w > 8192 || h > 8192 {
        return Err("Image is larger than 8192×8192".into());
    }
    let mut luma = vec![0.0f32; (w * h) as usize];
    for y in 0..h {
        for x in 0..w {
            luma[(y * w + x) as usize] = pixel_luma01(&img, x, y);
        }
    }
    Ok((luma, w, h, bits))
}

fn resample(src: &[f32], sw: usize, sh: usize, dw: usize, dh: usize) -> Vec<f32> {
    let mut out = vec![0.0f32; dw * dh];
    if sw == 0 || sh == 0 || dw == 0 || dh == 0 {
        return out;
    }
    for y in 0..dh {
        let v = if dh == 1 {
            0.0
        } else {
            y as f32 * (sh - 1) as f32 / (dh - 1) as f32
        };
        let y0 = v.floor() as usize;
        let y1 = (y0 + 1).min(sh - 1);
        let fy = v - y0 as f32;
        for x in 0..dw {
            let u = if dw == 1 {
                0.0
            } else {
                x as f32 * (sw - 1) as f32 / (dw - 1) as f32
            };
            let x0 = u.floor() as usize;
            let x1 = (x0 + 1).min(sw - 1);
            let fx = u - x0 as f32;
            let a = src[y0 * sw + x0];
            let b = src[y0 * sw + x1];
            let c = src[y1 * sw + x0];
            let d = src[y1 * sw + x1];
            out[y * dw + x] = a * (1.0 - fx) * (1.0 - fy)
                + b * fx * (1.0 - fy)
                + c * (1.0 - fx) * fy
                + d * fx * fy;
        }
    }
    out
}

fn gaussian_blur(src: &[f32], w: usize, h: usize, radius: f64) -> Vec<f32> {
    if radius < 0.15 || w == 0 || h == 0 {
        return src.to_vec();
    }
    let sigma = radius.max(0.3) as f32;
    let r = (sigma * 2.5).ceil() as i32;
    let mut kernel = Vec::new();
    let mut sum = 0.0f32;
    for i in -r..=r {
        let v = (-(i * i) as f32 / (2.0 * sigma * sigma)).exp();
        kernel.push(v);
        sum += v;
    }
    for k in &mut kernel {
        *k /= sum;
    }
    let mut tmp = vec![0.0f32; w * h];
    for y in 0..h {
        for x in 0..w {
            let mut acc = 0.0;
            for (ki, kv) in kernel.iter().enumerate() {
                let xx = (x as i32 + ki as i32 - r).clamp(0, w as i32 - 1) as usize;
                acc += src[y * w + xx] * kv;
            }
            tmp[y * w + x] = acc;
        }
    }
    let mut out = vec![0.0f32; w * h];
    for y in 0..h {
        for x in 0..w {
            let mut acc = 0.0;
            for (ki, kv) in kernel.iter().enumerate() {
                let yy = (y as i32 + ki as i32 - r).clamp(0, h as i32 - 1) as usize;
                acc += tmp[yy * w + x] * kv;
            }
            out[y * w + x] = acc;
        }
    }
    out
}

/// Edge-aware smoothing: spatial Gaussian × range Gaussian on luminance.
fn bilateral(src: &[f32], w: usize, h: usize, radius: f64) -> Vec<f32> {
    let r = radius.clamp(0.6, 6.0);
    let rad = r.ceil() as i32;
    let sigma_s = r as f32;
    let sigma_r = 0.12f32;
    let mut out = vec![0.0f32; w * h];
    for y in 0..h {
        for x in 0..w {
            let center = src[y * w + x];
            let mut acc = 0.0f32;
            let mut wsum = 0.0f32;
            for dy in -rad..=rad {
                let yy = (y as i32 + dy).clamp(0, h as i32 - 1) as usize;
                for dx in -rad..=rad {
                    let xx = (x as i32 + dx).clamp(0, w as i32 - 1) as usize;
                    let v = src[yy * w + xx];
                    let ds = ((dx * dx + dy * dy) as f32).sqrt();
                    let ws = (-ds * ds / (2.0 * sigma_s * sigma_s)).exp();
                    let dr = v - center;
                    let wr = (-dr * dr / (2.0 * sigma_r * sigma_r)).exp();
                    let ww = ws * wr;
                    acc += v * ww;
                    wsum += ww;
                }
            }
            out[y * w + x] = if wsum > 1e-8 { acc / wsum } else { center };
        }
    }
    out
}

fn contrast_stretch(values: &mut [f32]) {
    if values.is_empty() {
        return;
    }
    let mut sorted = values.to_vec();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let lo = sorted[(sorted.len() as f32 * 0.02) as usize];
    let hi = sorted[((sorted.len() as f32 * 0.98) as usize).min(sorted.len() - 1)];
    let span = (hi - lo).max(1e-4);
    for v in values {
        *v = ((*v - lo) / span).clamp(0.0, 1.0);
    }
}

/// Photo → depth using luminance + edge-aware smoothing. Clearly a fallback.
pub fn photo_to_depth_luma(luma: &[f32], w: usize, h: usize, blur: f64) -> Vec<f32> {
    let smooth = bilateral(luma, w, h, (blur + 1.2).clamp(1.0, 4.5));
    let mut depth = smooth;
    contrast_stretch(&mut depth);
    depth
}

pub fn grid_size(settings: &ReliefSettings, src_w: u32, src_h: u32) -> (usize, usize) {
    let res = settings.resolution.clamp(16, 384) as usize;
    let aspect = if src_w > 0 && src_h > 0 {
        src_w as f64 / src_h as f64
    } else {
        1.0
    };
    if aspect >= 1.0 {
        let nx = res;
        let ny = ((res as f64) / aspect).round().max(8.0) as usize;
        (nx, ny)
    } else {
        let ny = res;
        let nx = ((res as f64) * aspect).round().max(8.0) as usize;
        (nx, ny)
    }
}

pub fn resolved_size(settings: &ReliefSettings, src_w: u32, src_h: u32) -> (f64, f64) {
    let mut w = settings.width_mm.max(1.0);
    let mut h = settings.height_mm.max(1.0);
    if settings.keep_aspect && src_w > 0 && src_h > 0 {
        h = w * (src_h as f64) / (src_w as f64);
        if h < 1.0 {
            h = 1.0;
            w = h * (src_w as f64) / (src_h as f64);
        }
    }
    (w, h)
}

pub fn build_heightmap(bytes: &[u8], settings: &ReliefSettings) -> Result<HeightMap, String> {
    let (luma, sw, sh, bits) = image_to_luma(bytes)?;
    let (nx, ny) = grid_size(settings, sw, sh);
    // Image row 0 is the top of the picture; relief v=0 is the bottom, so flip.
    let mut flipped = vec![0.0f32; (sw * sh) as usize];
    for y in 0..sh as usize {
        let src_row = (sh as usize - 1 - y) * sw as usize;
        let dst_row = y * sw as usize;
        flipped[dst_row..dst_row + sw as usize]
            .copy_from_slice(&luma[src_row..src_row + sw as usize]);
    }
    let mut sampled = resample(&flipped, sw as usize, sh as usize, nx, ny);
    let photo = settings.source_kind == SOURCE_PHOTO;
    if photo {
        sampled = photo_to_depth_luma(&sampled, nx, ny, settings.blur);
    } else if settings.blur > 0.05 {
        sampled = gaussian_blur(&sampled, nx, ny, settings.blur);
    }
    if settings.invert {
        for v in &mut sampled {
            *v = 1.0 - *v;
        }
    }
    Ok(HeightMap {
        width: nx,
        height: ny,
        values: sampled,
        src_width: sw,
        src_height: sh,
        bit_depth: bits,
    })
}

fn normalize_axes(settings: &ReliefSettings) -> ([f64; 3], [f64; 3], [f64; 3]) {
    let n = crate::model::normalize3(settings.normal).unwrap_or([0.0, 0.0, 1.0]);
    let mut u = settings.u_axis;
    let ul = (u[0] * u[0] + u[1] * u[1] + u[2] * u[2]).sqrt();
    if ul < 1e-9 {
        u = if n[2].abs() < 0.9 { [0.0, 0.0, 1.0] } else { [1.0, 0.0, 0.0] };
    } else {
        u = [u[0] / ul, u[1] / ul, u[2] / ul];
    }
    // Gram-Schmidt u against n.
    let d = u[0] * n[0] + u[1] * n[1] + u[2] * n[2];
    u = [u[0] - n[0] * d, u[1] - n[1] * d, u[2] - n[2] * d];
    let ul = (u[0] * u[0] + u[1] * u[1] + u[2] * u[2]).sqrt().max(1e-9);
    u = [u[0] / ul, u[1] / ul, u[2] / ul];
    let v = [
        n[1] * u[2] - n[2] * u[1],
        n[2] * u[0] - n[0] * u[2],
        n[0] * u[1] - n[1] * u[0],
    ];
    (u, v, n)
}

fn world_pt(origin: [f64; 3], u: [f64; 3], v: [f64; 3], n: [f64; 3], x: f64, y: f64, z: f64) -> [f32; 3] {
    [
        (origin[0] + u[0] * x + v[0] * y + n[0] * z) as f32,
        (origin[1] + u[1] * x + v[1] * y + n[1] * z) as f32,
        (origin[2] + u[2] * x + v[2] * y + n[2] * z) as f32,
    ]
}

/// Surface Z of the relief at grid sample (raised: base + h*depth; recessed: base - h*depth).
pub fn surface_z(settings: &ReliefSettings, h01: f32) -> f64 {
    let base = settings.base_thickness_mm.max(0.4);
    let depth = settings.max_depth_mm.max(0.05);
    let h = h01.clamp(0.0, 1.0) as f64;
    if settings.mode == MODE_RECESSED {
        (base - h * depth).max(0.2)
    } else {
        base + h * depth
    }
}

pub fn heightmap_to_mesh(
    map: &HeightMap,
    settings: &ReliefSettings,
    src_w: u32,
    src_h: u32,
) -> Result<ImportedMesh, String> {
    let nx = map.width;
    let ny = map.height;
    if nx < 2 || ny < 2 {
        return Err("Relief grid is too small".into());
    }
    let (width_mm, height_mm) = resolved_size(settings, src_w, src_h);
    let (u, v, n) = normalize_axes(settings);
    let origin = settings.origin;

    let top_count = nx * ny;
    let mut positions: Vec<f32> = Vec::with_capacity(top_count * 2 * 3);
    let mut z_top = vec![0.0f64; top_count];

    for j in 0..ny {
        let y = if ny == 1 {
            0.0
        } else {
            height_mm * j as f64 / (ny - 1) as f64
        };
        for i in 0..nx {
            let x = if nx == 1 {
                0.0
            } else {
                width_mm * i as f64 / (nx - 1) as f64
            };
            let z = surface_z(settings, map.values[j * nx + i]);
            z_top[j * nx + i] = z;
            let p = world_pt(origin, u, v, n, x, y, z);
            positions.extend_from_slice(&p);
        }
    }
    // Bottom grid at z = 0.
    for j in 0..ny {
        let y = height_mm * j as f64 / (ny - 1) as f64;
        for i in 0..nx {
            let x = width_mm * i as f64 / (nx - 1) as f64;
            let p = world_pt(origin, u, v, n, x, y, 0.0);
            positions.extend_from_slice(&p);
        }
    }

    let mut indices: Vec<u32> = Vec::new();
    let top = |i: usize, j: usize| (j * nx + i) as u32;
    let bot = |i: usize, j: usize| (top_count + j * nx + i) as u32;

    for j in 0..ny - 1 {
        for i in 0..nx - 1 {
            let a = top(i, j);
            let b = top(i + 1, j);
            let c = top(i + 1, j + 1);
            let d = top(i, j + 1);
            indices.extend_from_slice(&[a, b, c, a, c, d]);
            let a = bot(i, j);
            let b = bot(i + 1, j);
            let c = bot(i + 1, j + 1);
            let d = bot(i, j + 1);
            indices.extend_from_slice(&[a, c, b, a, d, c]);
        }
    }
    // Side walls.
    let mut wall = |t0: u32, t1: u32, b0: u32, b1: u32| {
        indices.extend_from_slice(&[t0, b0, b1, t0, b1, t1]);
    };
    for i in 0..nx - 1 {
        wall(top(i, 0), top(i + 1, 0), bot(i, 0), bot(i + 1, 0));
        wall(top(i + 1, ny - 1), top(i, ny - 1), bot(i + 1, ny - 1), bot(i, ny - 1));
    }
    for j in 0..ny - 1 {
        wall(top(0, j + 1), top(0, j), bot(0, j + 1), bot(0, j));
        wall(top(nx - 1, j), top(nx - 1, j + 1), bot(nx - 1, j), bot(nx - 1, j + 1));
    }

    let normals = compute_normals(&positions, &indices);
    mesh_io::finalize_mesh(positions, normals, indices)
}

fn compute_normals(positions: &[f32], indices: &[u32]) -> Vec<f32> {
    let vcount = positions.len() / 3;
    let mut nrm = vec![0.0f32; vcount * 3];
    for tri in indices.chunks_exact(3) {
        let i0 = tri[0] as usize;
        let i1 = tri[1] as usize;
        let i2 = tri[2] as usize;
        let p = |i: usize| {
            [
                positions[i * 3] as f64,
                positions[i * 3 + 1] as f64,
                positions[i * 3 + 2] as f64,
            ]
        };
        let a = p(i0);
        let b = p(i1);
        let c = p(i2);
        let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        let nx = ab[1] * ac[2] - ab[2] * ac[1];
        let ny = ab[2] * ac[0] - ab[0] * ac[2];
        let nz = ab[0] * ac[1] - ab[1] * ac[0];
        for i in [i0, i1, i2] {
            nrm[i * 3] += nx as f32;
            nrm[i * 3 + 1] += ny as f32;
            nrm[i * 3 + 2] += nz as f32;
        }
    }
    for chunk in nrm.chunks_exact_mut(3) {
        let len = (chunk[0] * chunk[0] + chunk[1] * chunk[1] + chunk[2] * chunk[2]).sqrt();
        if len > 1e-8 {
            chunk[0] /= len;
            chunk[1] /= len;
            chunk[2] /= len;
        } else {
            chunk[2] = 1.0;
        }
    }
    nrm
}

pub fn relief_mesh_from_base(base: &PartBase) -> Result<Option<(Vec<f32>, Vec<f32>, Vec<u32>)>, String> {
    let PartBase::Relief {
        image_base64,
        settings,
        image_width_px,
        image_height_px,
        ..
    } = base
    else {
        return Ok(None);
    };
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(image_base64)
        .map_err(|e| format!("Relief image is not valid base64: {e}"))?;
    let map = build_heightmap(&bytes, settings)?;
    let sw = if *image_width_px > 0 {
        *image_width_px
    } else {
        map.src_width
    };
    let sh = if *image_height_px > 0 {
        *image_height_px
    } else {
        map.src_height
    };
    let mesh = heightmap_to_mesh(&map, settings, sw, sh)?;
    Ok(Some((mesh.positions, mesh.normals, mesh.indices)))
}

pub fn imported_to_dto(mesh: &ImportedMesh) -> MeshDto {
    let tri_count = mesh.indices.len() / 3;
    MeshDto {
        positions: mesh.positions.clone(),
        normals: mesh.normals.clone(),
        indices: mesh.indices.clone(),
        tri_faces: vec![0; tri_count],
        edges: mesh.edges.clone(),
        groups: Vec::new(),
    }
}

/// Height samples in millimetres above the plaque bottom, row-major, v=0 at bottom.
pub fn heightmap_mm(map: &HeightMap, settings: &ReliefSettings) -> Vec<f32> {
    map.values
        .iter()
        .map(|h| surface_z(settings, *h) as f32)
        .collect()
}

pub fn clamp_settings(mut s: ReliefSettings, src_w: u32, src_h: u32) -> ReliefSettings {
    s.width_mm = s.width_mm.clamp(1.0, 5000.0);
    s.height_mm = s.height_mm.clamp(1.0, 5000.0);
    s.max_depth_mm = s.max_depth_mm.clamp(0.05, 200.0);
    s.base_thickness_mm = s.base_thickness_mm.clamp(0.4, 500.0);
    if s.mode == MODE_RECESSED && s.base_thickness_mm < s.max_depth_mm + 0.4 {
        s.base_thickness_mm = s.max_depth_mm + 0.4;
    }
    s.blur = s.blur.clamp(0.0, 12.0);
    s.resolution = s.resolution.clamp(16, 384);
    if s.mode != MODE_RECESSED {
        s.mode = MODE_RAISED.to_string();
    }
    if s.source_kind != SOURCE_PHOTO {
        s.source_kind = SOURCE_HEIGHTMAP.to_string();
        s.depth_method = DEPTH_METHOD_HEIGHTMAP.to_string();
    } else {
        s.depth_method = DEPTH_METHOD_LUMINANCE.to_string();
    }
    let (w, h) = resolved_size(&s, src_w, src_h);
    s.width_mm = w;
    s.height_mm = h;
    s
}

impl AppState {
    pub fn preview_relief(
        &self,
        image_base64: &str,
        settings: ReliefSettings,
    ) -> Result<serde_json::Value, String> {
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(image_base64)
            .map_err(|e| format!("Invalid image base64: {e}"))?;
        let (_img, _bits) = decode_image_bytes(&bytes)?;
        let (luma, sw, sh, bits) = image_to_luma(&bytes)?;
        let _ = luma;
        let settings = clamp_settings(settings, sw, sh);
        let map = build_heightmap(&bytes, &settings)?;
        let mesh = heightmap_to_mesh(&map, &settings, sw, sh)?;
        let heights = heightmap_mm(&map, &settings);
        Ok(serde_json::json!({
            "mesh": imported_to_dto(&mesh),
            "settings": settings,
            "grid": [map.width, map.height],
            "image_px": [sw, sh],
            "bit_depth": bits,
            "heightmap_mm": heights,
            "depth_status": depth_status(),
            "bbox_min": mesh.bbox_min,
            "bbox_max": mesh.bbox_max,
        }))
    }

    pub fn add_relief_part(
        &mut self,
        name: Option<String>,
        image_base64: String,
        source_name: String,
        mut settings: ReliefSettings,
    ) -> Result<String, String> {
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(&image_base64)
            .map_err(|e| format!("Invalid image base64: {e}"))?;
        let (_luma, sw, sh, _bits) = image_to_luma(&bytes)?;
        settings = clamp_settings(settings, sw, sh);
        // Validate mesh builds.
        let map = build_heightmap(&bytes, &settings)?;
        let _ = heightmap_to_mesh(&map, &settings, sw, sh)?;

        self.push_undo();
        let id = self.project.alloc_id("part");
        let color = self.project.next_color();
        let label = name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                let stem = source_name
                    .rsplit(['/', '\\'])
                    .next()
                    .unwrap_or("Relief")
                    .rsplit_once('.')
                    .map(|(a, _)| a)
                    .unwrap_or("Relief");
                format!("Relief: {stem}")
            });
        self.project.parts.push(Part {
            id: id.clone(),
            name: label,
            visible: true,
            color,
            material: Some("maple".into()),
            history_enabled: true,
            base: PartBase::Relief {
                image_base64,
                source_name,
                image_width_px: sw,
                image_height_px: sh,
                settings,
            },
            steps: Vec::new(),
            replica_group: None,
            replica_pose: None,
        });
        self.rebuild_part(&id)?;
        self.record_history(
            "picture_relief",
            "relief",
            format!("Relief {}", self.project.parts.iter().find(|p| p.id == id).map(|p| p.name.clone()).unwrap_or_else(|| "Relief".into())),
            serde_json::json!({ "source_name": self.project.parts.iter().find(|p| p.id == id).and_then(|p| match &p.base { PartBase::Relief { source_name, .. } => Some(source_name.clone()), _ => None }) }),
            Some(id.clone()),
            None,
            None,
        );
        Ok(id)
    }

    pub fn update_relief_part(
        &mut self,
        part_id: &str,
        settings: ReliefSettings,
        image_base64: Option<String>,
        source_name: Option<String>,
    ) -> Result<(), String> {
        let Some(idx) = self.project.parts.iter().position(|p| p.id == part_id) else {
            return Err("Part not found".into());
        };
        let PartBase::Relief {
            image_base64: cur_img,
            source_name: cur_name,
            image_width_px,
            image_height_px,
            ..
        } = &self.project.parts[idx].base
        else {
            return Err("Selected part is not a relief".into());
        };
        let img = image_base64.unwrap_or_else(|| cur_img.clone());
        let src_name = source_name.unwrap_or_else(|| cur_name.clone());
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(&img)
            .map_err(|e| format!("Invalid image base64: {e}"))?;
        let (_luma, sw, sh, _bits) = image_to_luma(&bytes)?;
        let settings = clamp_settings(settings, sw, sh);
        let map = build_heightmap(&bytes, &settings)?;
        let _ = heightmap_to_mesh(&map, &settings, sw, sh)?;
        let _ = (image_width_px, image_height_px);

        self.push_undo();
        self.project.parts[idx].base = PartBase::Relief {
            image_base64: img,
            source_name: src_name,
            image_width_px: sw,
            image_height_px: sh,
            settings,
        };
        self.rebuild_part(part_id)?;
        self.record_history(
            "picture_relief",
            "relief",
            "Update Relief",
            serde_json::json!({ "part_id": part_id }),
            Some(part_id.to_string()),
            None,
            None,
        );
        Ok(())
    }

    pub fn chipcam_reliefs(&self) -> serde_json::Value {
        let mut items = Vec::new();
        for p in &self.project.parts {
            if let PartBase::Relief { source_name, settings, image_width_px, image_height_px, .. } = &p.base {
                items.push(serde_json::json!({
                    "part_id": p.id,
                    "name": p.name,
                    "source_name": source_name,
                    "visible": p.visible,
                    "settings": settings,
                    "image_px": [image_width_px, image_height_px],
                }));
            }
        }
        serde_json::json!({
            "format": "chipcad-relief-index-v1",
            "units": "mm",
            "reliefs": items,
            "handoff": {
                "heightmap": "/api/chipcam/relief/{part_id}",
                "mesh_stl": "/api/export/stl?part_id={part_id}",
                "mesh_3mf": "/api/export/3mf?part_id={part_id}",
            }
        })
    }

    pub fn chipcam_relief(&self, part_id: &str) -> Result<serde_json::Value, String> {
        let part = self
            .project
            .parts
            .iter()
            .find(|p| p.id == part_id)
            .ok_or_else(|| "Part not found".to_string())?;
        let PartBase::Relief {
            image_base64,
            source_name,
            settings,
            image_width_px,
            image_height_px,
        } = &part.base
        else {
            return Err("Part is not a relief".into());
        };
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(image_base64)
            .map_err(|e| format!("Invalid image base64: {e}"))?;
        let map = build_heightmap(&bytes, settings)?;
        let mesh = heightmap_to_mesh(&map, settings, *image_width_px, *image_height_px)?;
        let heights = heightmap_mm(&map, settings);
        let (w, h) = resolved_size(settings, *image_width_px, *image_height_px);
        Ok(serde_json::json!({
            "format": "chipcad-relief-v1",
            "units": "mm",
            "part_id": part.id,
            "name": part.name,
            "source_name": source_name,
            "source_kind": settings.source_kind,
            "depth_method": settings.depth_method,
            "mode": settings.mode,
            "width_mm": w,
            "height_mm": h,
            "base_thickness_mm": settings.base_thickness_mm,
            "max_depth_mm": settings.max_depth_mm,
            "invert": settings.invert,
            "blur": settings.blur,
            "resolution": settings.resolution,
            "placement": {
                "origin": settings.origin,
                "u_axis": settings.u_axis,
                "v_axis": settings.v_axis,
                "normal": settings.normal,
            },
            "heightmap": {
                "nx": map.width,
                "ny": map.height,
                "row_major": true,
                "v0": "bottom",
                "sample": "surface_z_mm_from_plaque_bottom",
                "values_mm": heights,
                "normalized_0_1": map.values,
            },
            "mesh": {
                "positions": mesh.positions,
                "normals": mesh.normals,
                "indices": mesh.indices,
                "triangle_count": mesh.indices.len() / 3,
            },
            "notes": "ChipCAM can raster-machine heightmap.values_mm (Z above the plaque bottom, origin at placement.origin, U along width, V along height) or import the triangle mesh. Recessed mode stores the carved top; raised mode stores the proud top. STL/3MF exports of this part_id are the same solid."
        }))
    }
}

/// Encode a tiny grayscale PNG (used by tests and the sample generator).
pub fn encode_gray_png(width: u32, height: u32, values: &[f32]) -> Result<Vec<u8>, String> {
    if values.len() != (width * height) as usize {
        return Err("PNG sample count mismatch".into());
    }
    let mut img = image::GrayImage::new(width, height);
    for y in 0..height {
        for x in 0..width {
            let v = values[(y * width + x) as usize].clamp(0.0, 1.0);
            img.put_pixel(x, y, image::Luma([(v * 255.0).round() as u8]));
        }
    }
    let mut buf = Vec::new();
    let mut cursor = std::io::Cursor::new(&mut buf);
    img.write_to(&mut cursor, image::ImageFormat::Png)
        .map_err(|e| format!("PNG encode failed: {e}"))?;
    Ok(buf)
}

/// Simple carved-medallion height map: circular plaque, concentric rings, 8-petal rose.
pub fn medallion_heightmap(n: u32) -> Vec<f32> {
    let mut out = vec![0.0f32; (n * n) as usize];
    let cx = (n as f32 - 1.0) * 0.5;
    let cy = cx;
    let rmax = cx * 0.92;
    for y in 0..n {
        for x in 0..n {
            let dx = x as f32 - cx;
            let dy = y as f32 - cy;
            let r = (dx * dx + dy * dy).sqrt();
            let a = dy.atan2(dx);
            let mut h = 0.0f32;
            if r <= rmax {
                let t = 1.0 - r / rmax;
                h = 0.18 + 0.22 * t;
                // Outer ring.
                let ring = ((r / rmax) * std::f32::consts::PI * 6.0).sin().abs();
                h += 0.08 * ring * t;
                // Eight petals.
                let petal = (a * 8.0).cos().max(0.0);
                let band = (1.0 - ((r / rmax) - 0.45).abs() / 0.28).clamp(0.0, 1.0);
                h += 0.55 * petal * band;
                // Center boss.
                if r < rmax * 0.18 {
                    h += 0.28 * (1.0 - r / (rmax * 0.18));
                }
                h = h.clamp(0.0, 1.0);
            }
            out[(y * n + x) as usize] = h;
        }
    }
    out
}

#[derive(Deserialize)]
struct ReliefPreviewReq {
    image_base64: String,
    #[serde(default)]
    settings: ReliefSettings,
}

#[derive(Deserialize)]
struct ReliefCreateReq {
    name: Option<String>,
    image_base64: String,
    #[serde(default)]
    source_name: String,
    #[serde(default)]
    settings: ReliefSettings,
}

#[derive(Deserialize)]
struct ReliefUpdateReq {
    #[serde(default)]
    image_base64: Option<String>,
    #[serde(default)]
    source_name: Option<String>,
    #[serde(default)]
    settings: ReliefSettings,
}

fn query_part_id(query: &str) -> Option<String> {
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == "part_id" || k == "part" {
                return Some(v.to_string());
            }
        }
    }
    None
}

/// HTTP routes for relief preview, create/update, depth status, and ChipCAM handoff.
pub fn handle(
    req: &mut tiny_http::Request,
    method: &tiny_http::Method,
    path: &str,
    query: &str,
    state: &std::sync::Mutex<AppState>,
) -> Option<tiny_http::Response<std::io::Cursor<Vec<u8>>>> {
    use tiny_http::Method;
    match (method, path) {
        (Method::Get, "/api/relief/depth-status") => Some(crate::json_ok(&depth_status())),
        (Method::Post, "/api/relief/preview") => {
            let body: ReliefPreviewReq = match crate::read_json(req) {
                Ok(v) => v,
                Err(e) => return Some(crate::json_err(400, e)),
            };
            let st = state.lock().unwrap();
            match st.preview_relief(&body.image_base64, body.settings) {
                Ok(v) => Some(crate::json_ok(&v)),
                Err(e) => Some(crate::json_err(400, e)),
            }
        }
        (Method::Post, "/api/relief/create") => {
            let body: ReliefCreateReq = match crate::read_json(req) {
                Ok(v) => v,
                Err(e) => return Some(crate::json_err(400, e)),
            };
            let mut st = state.lock().unwrap();
            match st.add_relief_part(body.name, body.image_base64, body.source_name, body.settings) {
                Ok(id) => Some(crate::json_ok(&serde_json::json!({ "id": id, "state": st.state_dto() }))),
                Err(e) => Some(crate::json_err(400, e)),
            }
        }
        (Method::Get, "/api/chipcam/reliefs") => {
            let st = state.lock().unwrap();
            Some(crate::json_ok(&st.chipcam_reliefs()))
        }
        (Method::Get, "/api/chipcam/relief") => {
            let Some(pid) = query_part_id(query) else {
                return Some(crate::json_err(400, "part_id is required"));
            };
            let st = state.lock().unwrap();
            match st.chipcam_relief(&pid) {
                Ok(v) => Some(crate::json_ok(&v)),
                Err(e) => Some(crate::json_err(400, e)),
            }
        }
        (m, p) if p.starts_with("/api/parts/") && p.ends_with("/relief") => {
            let rest = &p["/api/parts/".len()..p.len() - "/relief".len()];
            if rest.contains('/') {
                return None;
            }
            if *m != Method::Post {
                return Some(crate::json_err(405, "POST required"));
            }
            let body: ReliefUpdateReq = match crate::read_json(req) {
                Ok(v) => v,
                Err(e) => return Some(crate::json_err(400, e)),
            };
            let mut st = state.lock().unwrap();
            match st.update_relief_part(rest, body.settings, body.image_base64, body.source_name) {
                Ok(()) => Some(crate::json_ok(&serde_json::json!({ "id": rest, "state": st.state_dto() }))),
                Err(e) => Some(crate::json_err(400, e)),
            }
        }
        (Method::Get, p) if p.starts_with("/api/chipcam/relief/") => {
            let pid = &p["/api/chipcam/relief/".len()..];
            if pid.is_empty() || pid.contains('/') {
                return Some(crate::json_err(400, "part_id is required"));
            }
            let st = state.lock().unwrap();
            match st.chipcam_relief(pid) {
                Ok(v) => Some(crate::json_ok(&v)),
                Err(e) => Some(crate::json_err(400, e)),
            }
        }
        (Method::Get, p) if p.starts_with("/api/relief/") && p.ends_with("/image") => {
            let pid = &p["/api/relief/".len()..p.len() - "/image".len()];
            let st = state.lock().unwrap();
            let Some(part) = st.project.parts.iter().find(|p| p.id == pid) else {
                return Some(crate::json_err(404, "Part not found"));
            };
            let PartBase::Relief { image_base64, .. } = &part.base else {
                return Some(crate::json_err(400, "Part is not a relief"));
            };
            Some(crate::json_ok(&serde_json::json!({ "image_base64": image_base64 })))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_png() -> Vec<u8> {
        let n = 32u32;
        let mut v = vec![0.0f32; (n * n) as usize];
        for y in 0..n {
            for x in 0..n {
                v[(y * n + x) as usize] = x as f32 / (n - 1) as f32;
            }
        }
        encode_gray_png(n, n, &v).unwrap()
    }

    #[test]
    fn decode_png_and_build_raised_mesh() {
        let png = sample_png();
        let settings = ReliefSettings {
            width_mm: 80.0,
            height_mm: 80.0,
            resolution: 24,
            blur: 0.0,
            max_depth_mm: 5.0,
            base_thickness_mm: 6.0,
            ..ReliefSettings::default()
        };
        let map = build_heightmap(&png, &settings).unwrap();
        assert_eq!(map.width, 24);
        let mesh = heightmap_to_mesh(&map, &settings, map.src_width, map.src_height).unwrap();
        assert!(mesh.indices.len() >= 12);
        assert!(mesh.bbox_max[2] > 10.0);
        assert!(mesh.volume > 0.0);
    }

    #[test]
    fn invert_and_recessed_change_surface() {
        let png = sample_png();
        let mut s = ReliefSettings {
            resolution: 16,
            blur: 0.0,
            max_depth_mm: 4.0,
            base_thickness_mm: 10.0,
            invert: false,
            mode: MODE_RAISED.into(),
            ..ReliefSettings::default()
        };
        let a = build_heightmap(&png, &s).unwrap();
        s.invert = true;
        let b = build_heightmap(&png, &s).unwrap();
        let mid = a.values.len() / 2;
        assert!((a.values[mid] + b.values[mid] - 1.0).abs() < 0.05);

        s.invert = false;
        s.mode = MODE_RECESSED.into();
        let z_raised = surface_z(
            &ReliefSettings {
                mode: MODE_RAISED.into(),
                max_depth_mm: 4.0,
                base_thickness_mm: 10.0,
                ..ReliefSettings::default()
            },
            1.0,
        );
        let z_rec = surface_z(&s, 1.0);
        assert!(z_raised > 10.0);
        assert!(z_rec < 10.0);
    }

    #[test]
    fn photo_depth_is_normalized() {
        let luma = vec![0.1, 0.2, 0.8, 0.9, 0.15, 0.25, 0.7, 0.85, 0.12, 0.22, 0.75, 0.88, 0.11, 0.21, 0.77, 0.91];
        let d = photo_to_depth_luma(&luma, 4, 4, 0.5);
        let mn = d.iter().cloned().fold(1.0f32, f32::min);
        let mx = d.iter().cloned().fold(0.0f32, f32::max);
        assert!(mn >= 0.0 && mx <= 1.0);
        assert!(mx - mn > 0.5);
    }

    #[test]
    fn keep_aspect_sets_height_from_width() {
        let s = ReliefSettings {
            width_mm: 100.0,
            height_mm: 10.0,
            keep_aspect: true,
            ..ReliefSettings::default()
        };
        let (w, h) = resolved_size(&s, 200, 100);
        assert!((w - 100.0).abs() < 1e-6);
        assert!((h - 50.0).abs() < 1e-6);
    }

    #[test]
    fn medallion_is_circular() {
        let n = 48u32;
        let v = medallion_heightmap(n);
        assert_eq!(v[0], 0.0);
        let c = v[((n / 2) * n + n / 2) as usize];
        assert!(c > 0.5);
    }
}
