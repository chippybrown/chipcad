//! Native Artwork layer for ChipCAD: non-structural surface decoration on planar faces.
//!
//! Supports:
//! - Actual TTF Text objects (bundled Crimson Text SemiBold/Regular, Liberation Serif/Sans,
//!   plus Windows/Linux system font lookup), with automatic composite glyph resolution
//!   (e.g. lowercase 'i') and smooth adaptive Bezier tessellation.
//! - Single-line / polyline Vectors (ticks, notches, borders, decorative paths).
//! - Fast, watertight 3D V-Carve simulation directly on the part mesh (zero slow 3D CSG):
//!   angled V-walls, rounded conical V-bit plunge/exit ends on open vectors, variable-depth
//!   medial-ridge V-grooves with flat-bottom clamping on wide text/shapes, island/hole
//!   preservation, and per-group inlay coloring.

use std::collections::HashMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use ttf_parser::{Face, OutlineBuilder};

use crate::model::{EvaluatedPart, MeshDto, MeshGroupDto, PartOp};

const FONT_CRIMSON_SEMIBOLD: &[u8] = include_bytes!("../assets/fonts/CrimsonText-SemiBold.ttf");
const FONT_CRIMSON_REGULAR: &[u8] = include_bytes!("../assets/fonts/CrimsonText-Regular.ttf");
const FONT_LIBERATION_SERIF: &[u8] = include_bytes!("../assets/fonts/LiberationSerif-Regular.ttf");
const FONT_LIBERATION_SANS: &[u8] = include_bytes!("../assets/fonts/LiberationSans-Regular.ttf");

pub fn default_font() -> String {
    "Crimson Text SemiBold".to_string()
}

pub fn default_align() -> String {
    "center".to_string()
}

pub fn default_v_angle() -> f64 {
    90.0
}

pub fn default_v_max_depth() -> f64 {
    8.0
}

pub fn default_v_line_depth() -> f64 {
    2.5
}

pub fn default_inlay_color() -> String {
    "#14100C".to_string()
}

pub fn available_fonts() -> Vec<&'static str> {
    vec![
        "Crimson Text SemiBold",
        "Crimson Text",
        "Liberation Serif",
        "Liberation Sans",
    ]
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ArtworkItem {
    Text {
        text: String,
        #[serde(default = "default_font")]
        font: String,
        height_mm: f64,
        x: f64,
        y: f64,
        #[serde(default)]
        rotation_deg: f64,
        #[serde(default = "default_align")]
        align: String,
        #[serde(default)]
        v_angle_deg: Option<f64>,
        #[serde(default)]
        max_depth_mm: Option<f64>,
        #[serde(default)]
        inlay_color: Option<String>,
        #[serde(default)]
        label: Option<String>,
    },
    Vector {
        points: Vec<[f64; 2]>,
        #[serde(default)]
        closed: bool,
        #[serde(default)]
        depth_mm: Option<f64>,
        #[serde(default)]
        v_angle_deg: Option<f64>,
        #[serde(default)]
        inlay_color: Option<String>,
        #[serde(default)]
        label: Option<String>,
    },
}

#[derive(Clone, Debug)]
pub struct GlyphRegion {
    pub outer: Vec<[f64; 2]>,
    pub holes: Vec<Vec<[f64; 2]>>,
}

/// Resolve a font name to TTF bytes (bundled first, then system font directories).
fn load_font_bytes(font_name: &str) -> Vec<u8> {
    let key = font_name.trim().to_ascii_lowercase();
    if key.is_empty()
        || key.contains("crimson") && (key.contains("semi") || key.contains("bold"))
        || key == "crimson text"
    {
        return FONT_CRIMSON_SEMIBOLD.to_vec();
    }
    if key.contains("crimson") {
        return FONT_CRIMSON_REGULAR.to_vec();
    }
    if key.contains("liberation serif") || key == "serif" || key == "times" {
        return FONT_LIBERATION_SERIF.to_vec();
    }
    if key.contains("liberation sans") || key == "sans" || key == "arial" || key == "helvetica" {
        return FONT_LIBERATION_SANS.to_vec();
    }

    let direct = PathBuf::from(font_name);
    if direct.is_file() {
        if let Ok(b) = std::fs::read(&direct) {
            return b;
        }
    }
    let search_dirs: &[&str] = &[
        "C:\\Windows\\Fonts",
        "/usr/share/fonts/truetype",
        "/usr/share/fonts",
    ];
    let norm_query: String = key.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    for dir in search_dirs {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for ent in entries.flatten() {
                let p = ent.path();
                if let Some(name) = p.file_stem().and_then(|s| s.to_str()) {
                    let norm: String = name
                        .to_ascii_lowercase()
                        .chars()
                        .filter(|c| c.is_ascii_alphanumeric())
                        .collect();
                    if norm == norm_query || norm.contains(&norm_query) {
                        if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
                            if ext.eq_ignore_ascii_case("ttf") || ext.eq_ignore_ascii_case("otf") {
                                if let Ok(b) = std::fs::read(&p) {
                                    return b;
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    FONT_CRIMSON_SEMIBOLD.to_vec()
}

struct FlattenOutline {
    contours: Vec<Vec<[f64; 2]>>,
    cur: Vec<[f64; 2]>,
    last: [f64; 2],
    tol_fu: f64,
}

impl FlattenOutline {
    fn new(tol_fu: f64) -> Self {
        Self {
            contours: Vec::new(),
            cur: Vec::new(),
            last: [0.0, 0.0],
            tol_fu: tol_fu.max(1.0),
        }
    }
    fn push_pt(&mut self, p: [f64; 2]) {
        if let Some(&prev) = self.cur.last() {
            if (p[0] - prev[0]).hypot(p[1] - prev[1]) < 1e-4 {
                return;
            }
        }
        self.cur.push(p);
        self.last = p;
    }
}

impl OutlineBuilder for FlattenOutline {
    fn move_to(&mut self, x: f32, y: f32) {
        if self.cur.len() >= 3 {
            self.contours.push(std::mem::take(&mut self.cur));
        } else {
            self.cur.clear();
        }
        self.push_pt([x as f64, y as f64]);
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.push_pt([x as f64, y as f64]);
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        let p0 = self.last;
        let p1 = [x1 as f64, y1 as f64];
        let p2 = [x as f64, y as f64];
        let dx = p0[0] - 2.0 * p1[0] + p2[0];
        let dy = p0[1] - 2.0 * p1[1] + p2[1];
        let dev = 0.25 * dx.hypot(dy);
        let steps = ((dev / self.tol_fu).sqrt().ceil() as usize).clamp(4, 16);
        for i in 1..=steps {
            let t = i as f64 / steps as f64;
            let mt = 1.0 - t;
            let px = mt * mt * p0[0] + 2.0 * mt * t * p1[0] + t * t * p2[0];
            let py = mt * mt * p0[1] + 2.0 * mt * t * p1[1] + t * t * p2[1];
            self.push_pt([px, py]);
        }
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        let p0 = self.last;
        let p1 = [x1 as f64, y1 as f64];
        let p2 = [x2 as f64, y2 as f64];
        let p3 = [x as f64, y as f64];
        let d1 = ((p1[0] - p0[0]) * (p3[1] - p0[1]) - (p1[1] - p0[1]) * (p3[0] - p0[0])).abs();
        let d2 = ((p2[0] - p0[0]) * (p3[1] - p0[1]) - (p2[1] - p0[1]) * (p3[0] - p0[0])).abs();
        let chord = (p3[0] - p0[0]).hypot(p3[1] - p0[1]).max(1.0);
        let dev = (d1.max(d2) / chord).max(1.0);
        let steps = ((dev / self.tol_fu).sqrt().ceil() as usize).clamp(5, 18);
        for i in 1..=steps {
            let t = i as f64 / steps as f64;
            let mt = 1.0 - t;
            let px = mt * mt * mt * p0[0]
                + 3.0 * mt * mt * t * p1[0]
                + 3.0 * mt * t * t * p2[0]
                + t * t * t * p3[0];
            let py = mt * mt * mt * p0[1]
                + 3.0 * mt * mt * t * p1[1]
                + 3.0 * mt * t * t * p2[1]
                + t * t * t * p3[1];
            self.push_pt([px, py]);
        }
    }
    fn close(&mut self) {
        if self.cur.len() >= 3 {
            let first = self.cur[0];
            if let Some(&last) = self.cur.last() {
                if (first[0] - last[0]).hypot(first[1] - last[1]) < 1e-4 {
                    self.cur.pop();
                }
            }
            if self.cur.len() >= 3 {
                self.contours.push(std::mem::take(&mut self.cur));
            } else {
                self.cur.clear();
            }
        } else {
            self.cur.clear();
        }
    }
}

fn signed_area(poly: &[[f64; 2]]) -> f64 {
    let n = poly.len();
    if n < 3 {
        return 0.0;
    }
    let mut a = 0.0;
    for i in 0..n {
        let p = poly[i];
        let q = poly[(i + 1) % n];
        a += p[0] * q[1] - q[0] * p[1];
    }
    0.5 * a
}

fn point_in_poly(pt: [f64; 2], poly: &[[f64; 2]]) -> bool {
    let mut inside = false;
    let n = poly.len();
    if n < 3 {
        return false;
    }
    let mut j = n - 1;
    for i in 0..n {
        let pi = poly[i];
        let pj = poly[j];
        let intersect = ((pi[1] > pt[1]) != (pj[1] > pt[1]))
            && (pt[0] < (pj[0] - pi[0]) * (pt[1] - pi[1]) / (pj[1] - pi[1] + 1e-30) + pi[0]);
        if intersect {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn point_in_region(pt: [f64; 2], reg: &GlyphRegion) -> bool {
    if !point_in_poly(pt, &reg.outer) {
        return false;
    }
    for h in &reg.holes {
        if point_in_poly(pt, h) {
            return false;
        }
    }
    true
}

fn clean_ring(pts: &[[f64; 2]], min_dist: f64) -> Vec<[f64; 2]> {
    let mut out: Vec<[f64; 2]> = Vec::with_capacity(pts.len());
    for &p in pts {
        if let Some(&last) = out.last() {
            if (p[0] - last[0]).hypot(p[1] - last[1]) < min_dist {
                continue;
            }
        }
        out.push(p);
    }
    while out.len() >= 2 {
        let first = out[0];
        let last = *out.last().unwrap();
        if (first[0] - last[0]).hypot(first[1] - last[1]) < min_dist {
            out.pop();
        } else {
            break;
        }
    }
    out
}

/// Group raw 2D contours into outer loops (CCW) paired with their direct hole/island loops (CW).
fn classify_contours(raw: Vec<Vec<[f64; 2]>>) -> Vec<GlyphRegion> {
    let mut contours: Vec<(Vec<[f64; 2]>, f64)> = Vec::new();
    for c in raw {
        let ring = clean_ring(&c, 1e-3);
        if ring.len() < 3 {
            continue;
        }
        let area = signed_area(&ring);
        if area.abs() < 1e-4 {
            continue;
        }
        contours.push((ring, area));
    }
    let n = contours.len();
    let mut depth = vec![0usize; n];
    let mut parent = vec![None::<usize>; n];
    for i in 0..n {
        let probe = contours[i].0[0];
        let mut best_parent: Option<(usize, f64)> = None;
        for j in 0..n {
            if i == j {
                continue;
            }
            if contours[j].1.abs() > contours[i].1.abs() && point_in_poly(probe, &contours[j].0) {
                depth[i] += 1;
                let a = contours[j].1.abs();
                if best_parent.map_or(true, |(_, ba)| a < ba) {
                    best_parent = Some((j, a));
                }
            }
        }
        parent[i] = best_parent.map(|(idx, _)| idx);
    }

    let mut outer_map: HashMap<usize, usize> = HashMap::new();
    let mut regions: Vec<GlyphRegion> = Vec::new();
    for i in 0..n {
        if depth[i] % 2 == 0 {
            let mut ring = contours[i].0.clone();
            if signed_area(&ring) < 0.0 {
                ring.reverse();
            }
            outer_map.insert(i, regions.len());
            regions.push(GlyphRegion {
                outer: ring,
                holes: Vec::new(),
            });
        }
    }
    for i in 0..n {
        if depth[i] % 2 == 1 {
            if let Some(pidx) = parent[i] {
                if let Some(&ridx) = outer_map.get(&pidx) {
                    let mut ring = contours[i].0.clone();
                    if signed_area(&ring) > 0.0 {
                        ring.reverse();
                    }
                    regions[ridx].holes.push(ring);
                }
            }
        }
    }
    regions
}

/// Lay out a Text ArtworkItem into 2D GlyphRegions in face (u, v) coordinates (mm).
pub fn layout_text_regions(
    text: &str,
    font: &str,
    height_mm: f64,
    x: f64,
    y: f64,
    rotation_deg: f64,
    align: &str,
) -> Vec<GlyphRegion> {
    if text.trim().is_empty() || height_mm <= 0.1 {
        return Vec::new();
    }
    let bytes = load_font_bytes(font);
    let Ok(face) = Face::parse(&bytes, 0) else {
        return Vec::new();
    };
    let upem = face.units_per_em() as f64;
    let cap_fu = ['Z', 'H', '6']
        .iter()
        .find_map(|&ch| {
            let gid = face.glyph_index(ch)?;
            let bb = face.glyph_bounding_box(gid)?;
            let h = (bb.y_max - bb.y_min) as f64;
            (h > 10.0).then_some(h)
        })
        .or_else(|| face.capital_height().map(|h| h as f64))
        .unwrap_or(upem * 0.7);
    let scale = height_mm / cap_fu.max(1.0);
    let tol_fu = (0.04 / scale).clamp(1.0, 20.0);

    let mut pen_x = 0.0_f64;
    let mut raw_glyphs: Vec<Vec<Vec<[f64; 2]>>> = Vec::new();
    let mut prev_gid: Option<ttf_parser::GlyphId> = None;

    for ch in text.chars() {
        if ch == ' ' {
            let adv = face
                .glyph_index(' ')
                .and_then(|g| face.glyph_hor_advance(g))
                .map(|a| a as f64)
                .unwrap_or(upem * 0.30);
            pen_x += adv;
            prev_gid = None;
            continue;
        }
        let Some(gid) = face.glyph_index(ch) else {
            continue;
        };
        if let Some(pg) = prev_gid {
            if let Some(kern) = face.tables().kern {
                for st in kern.subtables {
                    if st.horizontal && !st.variable {
                        if let Some(k) = st.glyphs_kerning(pg, gid) {
                            pen_x += k as f64;
                            break;
                        }
                    }
                }
            }
        }
        let mut builder = FlattenOutline::new(tol_fu);
        if face.outline_glyph(gid, &mut builder).is_some() {
            let shifted: Vec<Vec<[f64; 2]>> = builder
                .contours
                .into_iter()
                .map(|c| c.into_iter().map(|p| [(pen_x + p[0]) * scale, p[1] * scale]).collect())
                .collect();
            if !shifted.is_empty() {
                raw_glyphs.push(shifted);
            }
        }
        let adv = face
            .glyph_hor_advance(gid)
            .map(|a| a as f64)
            .unwrap_or(upem * 0.5);
        pen_x += adv * 0.98;
        prev_gid = Some(gid);
    }

    if raw_glyphs.is_empty() {
        return Vec::new();
    }

    let (mut min_x, mut max_x, mut min_y, mut max_y) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
    for g in &raw_glyphs {
        for c in g {
            for p in c {
                min_x = min_x.min(p[0]);
                max_x = max_x.max(p[0]);
                min_y = min_y.min(p[1]);
                max_y = max_y.max(p[1]);
            }
        }
    }
    let anchor_x = match align.to_ascii_lowercase().as_str() {
        "left" => min_x,
        "right" => max_x,
        _ => 0.5 * (min_x + max_x),
    };
    let anchor_y = 0.5 * (min_y + max_y);
    let rad = rotation_deg.to_radians();
    let (cr, sr) = (rad.cos(), rad.sin());

    let mut all_regions: Vec<GlyphRegion> = Vec::new();
    for g in raw_glyphs {
        let transformed: Vec<Vec<[f64; 2]>> = g
            .into_iter()
            .map(|c| {
                c.into_iter()
                    .map(|p| {
                        let lx = p[0] - anchor_x;
                        let ly = p[1] - anchor_y;
                        [x + lx * cr - ly * sr, y + lx * sr + ly * cr]
                    })
                    .collect()
            })
            .collect();
        all_regions.extend(classify_contours(transformed));
    }
    all_regions
}

fn dist_point_to_seg(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    let abx = b[0] - a[0];
    let aby = b[1] - a[1];
    let len2 = abx * abx + aby * aby;
    if len2 < 1e-12 {
        return (p[0] - a[0]).hypot(p[1] - a[1]);
    }
    let t = (((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / len2).clamp(0.0, 1.0);
    let qx = a[0] + t * abx;
    let qy = a[1] + t * aby;
    (p[0] - qx).hypot(p[1] - qy)
}

fn dist_to_region_boundary(p: [f64; 2], reg: &GlyphRegion) -> f64 {
    let mut best = f64::INFINITY;
    let mut check_loop = |ring: &[[f64; 2]]| {
        let n = ring.len();
        for i in 0..n {
            let d = dist_point_to_seg(p, ring[i], ring[(i + 1) % n]);
            if d < best {
                best = d;
            }
        }
    };
    check_loop(&reg.outer);
    for h in &reg.holes {
        check_loop(h);
    }
    best
}

fn subdivide_ring(ring: &[[f64; 2]], max_edge: f64) -> Vec<[f64; 2]> {
    let n = ring.len();
    let mut out = Vec::with_capacity(n * 2);
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        out.push(a);
        let len = (b[0] - a[0]).hypot(b[1] - a[1]);
        if len > max_edge {
            let k = (len / max_edge).ceil() as usize;
            for j in 1..k {
                let t = j as f64 / k as f64;
                out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
            }
        }
    }
    out
}

/// Pure-Rust Bowyer-Watson 2D Delaunay triangulation.
fn delaunay_2d(pts: &[[f64; 2]]) -> Vec<[usize; 3]> {
    let n = pts.len();
    if n < 3 {
        return Vec::new();
    }
    let (mut min_x, mut max_x, mut min_y, mut max_y) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
    for p in pts {
        min_x = min_x.min(p[0]);
        max_x = max_x.max(p[0]);
        min_y = min_y.min(p[1]);
        max_y = max_y.max(p[1]);
    }
    let dx = (max_x - min_x).max(1.0);
    let dy = (max_y - min_y).max(1.0);
    let dmax = dx.max(dy);
    let mx = 0.5 * (min_x + max_x);
    let my = 0.5 * (min_y + max_y);

    let mut all = pts.to_vec();
    all.push([mx - 20.0 * dmax, my - dmax]);
    all.push([mx, my + 20.0 * dmax]);
    all.push([mx + 20.0 * dmax, my - dmax]);

    struct Tri {
        v: [usize; 3],
        cx: f64,
        cy: f64,
        r2: f64,
    }
    fn make_tri(v: [usize; 3], pts: &[[f64; 2]]) -> Option<Tri> {
        let a = pts[v[0]];
        let b = pts[v[1]];
        let c = pts[v[2]];
        let d = 2.0 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
        if d.abs() < 1e-12 {
            return None;
        }
        let a2 = a[0] * a[0] + a[1] * a[1];
        let b2 = b[0] * b[0] + b[1] * b[1];
        let c2 = c[0] * c[0] + c[1] * c[1];
        let cx = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
        let cy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
        let r2 = (a[0] - cx).powi(2) + (a[1] - cy).powi(2);
        Some(Tri { v, cx, cy, r2 })
    }

    let mut tris: Vec<Tri> = Vec::with_capacity(n * 2);
    if let Some(st) = make_tri([n, n + 1, n + 2], &all) {
        tris.push(st);
    }

    for i in 0..n {
        let p = all[i];
        let mut bad = Vec::new();
        let mut keep = Vec::with_capacity(tris.len());
        for t in tris.into_iter() {
            let dist2 = (p[0] - t.cx).powi(2) + (p[1] - t.cy).powi(2);
            if dist2 <= t.r2 + 1e-9 {
                bad.push(t.v);
            } else {
                keep.push(t);
            }
        }
        tris = keep;
        let mut edges: Vec<[usize; 2]> = Vec::with_capacity(bad.len() * 3);
        for b in &bad {
            edges.push([b[0], b[1]]);
            edges.push([b[1], b[2]]);
            edges.push([b[2], b[0]]);
        }
        for (ei, &e) in edges.iter().enumerate() {
            let mut shared = false;
            for (ej, &other) in edges.iter().enumerate() {
                if ei != ej && ((e[0] == other[0] && e[1] == other[1]) || (e[0] == other[1] && e[1] == other[0])) {
                    shared = true;
                    break;
                }
            }
            if !shared {
                if let Some(nt) = make_tri([e[0], e[1], i], &all) {
                    tris.push(nt);
                }
            }
        }
    }

    tris.into_iter()
        .filter(|t| t.v[0] < n && t.v[1] < n && t.v[2] < n)
        .map(|t| t.v)
        .collect()
}

struct FaceFrame {
    origin: [f64; 3],
    u: [f64; 3],
    v: [f64; 3],
    n: [f64; 3],
}

impl FaceFrame {
    fn to_world(&self, u: f64, v: f64, z_off: f64) -> [f32; 3] {
        [
            (self.origin[0] + u * self.u[0] + v * self.v[0] + z_off * self.n[0]) as f32,
            (self.origin[1] + u * self.u[1] + v * self.v[1] + z_off * self.n[1]) as f32,
            (self.origin[2] + u * self.u[2] + v * self.v[2] + z_off * self.n[2]) as f32,
        ]
    }
    fn project_uv(&self, p: [f64; 3]) -> [f64; 2] {
        let d = [p[0] - self.origin[0], p[1] - self.origin[1], p[2] - self.origin[2]];
        [
            d[0] * self.u[0] + d[1] * self.u[1] + d[2] * self.u[2],
            d[0] * self.v[0] + d[1] * self.v[1] + d[2] * self.v[2],
        ]
    }
    fn signed_dist(&self, p: [f64; 3]) -> f64 {
        (p[0] - self.origin[0]) * self.n[0]
            + (p[1] - self.origin[1]) * self.n[1]
            + (p[2] - self.origin[2]) * self.n[2]
    }
}

struct MeshBuilder {
    positions: Vec<f32>,
    normals: Vec<f32>,
    indices: Vec<u32>,
    tri_faces: Vec<u32>,
    edges: Vec<f32>,
}

impl MeshBuilder {
    fn new() -> Self {
        Self {
            positions: Vec::new(),
            normals: Vec::new(),
            indices: Vec::new(),
            tri_faces: Vec::new(),
            edges: Vec::new(),
        }
    }

    fn push_tri_flat(&mut self, a: [f32; 3], b: [f32; 3], c: [f32; 3], face_id: u32, prefer_normal: Option<[f32; 3]>) {
        let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        let mut nx = ab[1] * ac[2] - ab[2] * ac[1];
        let mut ny = ab[2] * ac[0] - ab[0] * ac[2];
        let mut nz = ab[0] * ac[1] - ab[1] * ac[0];
        let len = (nx * nx + ny * ny + nz * nz).sqrt();
        if len < 1e-8 {
            return;
        }
        nx /= len;
        ny /= len;
        nz /= len;
        let (p1, p2, p3) = if let Some(pn) = prefer_normal {
            if nx * pn[0] + ny * pn[1] + nz * pn[2] < 0.0 {
                nx = -nx;
                ny = -ny;
                nz = -nz;
                (a, c, b)
            } else {
                (a, b, c)
            }
        } else {
            (a, b, c)
        };
        let base = (self.positions.len() / 3) as u32;
        for p in [p1, p2, p3] {
            self.positions.extend_from_slice(&p);
            self.normals.extend_from_slice(&[nx, ny, nz]);
        }
        self.indices.extend_from_slice(&[base, base + 1, base + 2]);
        self.tri_faces.push(face_id);
    }
}

/// Build an exact 3D V-groove with rounded conical V-bit ends for a 2D open segment P0->P1.
/// Returns the top-face capsule hole polygon and appends 3D V-groove triangles to out.
fn build_open_vector_vgroove(
    p0_raw: [f64; 2],
    p1_raw: [f64; 2],
    depth: f64,
    v_angle_deg: f64,
    bounds: [f64; 4],
    frame: &FaceFrame,
    face_id: u32,
    out: &mut MeshBuilder,
) -> Option<Vec<[f64; 2]>> {
    let half_ang = (v_angle_deg * 0.5).clamp(5.0, 85.0).to_radians();
    let hw = (depth * half_ang.tan()).max(0.15);
    let margin = 0.08;
    let clamp_pt = |p: [f64; 2]| -> [f64; 2] {
        [
            p[0].clamp(bounds[0] + hw + margin, bounds[1] - hw - margin),
            p[1].clamp(bounds[2] + hw + margin, bounds[3] - hw - margin),
        ]
    };
    let p0 = clamp_pt(p0_raw);
    let p1 = clamp_pt(p1_raw);
    let dx = p1[0] - p0[0];
    let dy = p1[1] - p0[1];
    let len = dx.hypot(dy);
    if len < 0.05 {
        return None;
    }
    let tx = dx / len;
    let ty = dy / len;
    let nx = -ty;
    let ny = tx;
    let prefer_up = [frame.n[0] as f32, frame.n[1] as f32, frame.n[2] as f32];

    let cap_segs: usize = 12;
    let mut cap0 = Vec::with_capacity(cap_segs + 1);
    let mut cap1 = Vec::with_capacity(cap_segs + 1);
    for i in 0..=cap_segs {
        let ang = (i as f64 / cap_segs as f64) * std::f64::consts::PI;
        let ca = ang.cos();
        let sa = ang.sin();
        cap1.push([p1[0] + hw * (ca * nx + sa * tx), p1[1] + hw * (ca * ny + sa * ty)]);
    }
    for i in 0..=cap_segs {
        let ang = (i as f64 / cap_segs as f64) * std::f64::consts::PI;
        let ca = -ang.cos();
        let sa = -ang.sin();
        cap0.push([p0[0] + hw * (ca * nx + sa * tx), p0[1] + hw * (ca * ny + sa * ty)]);
    }

    let b0 = frame.to_world(p0[0], p0[1], -depth);
    let b1 = frame.to_world(p1[0], p1[1], -depth);

    // Conical V-bit end cap at P1
    for i in 0..cap_segs {
        let a = frame.to_world(cap1[i][0], cap1[i][1], 0.0);
        let b = frame.to_world(cap1[i + 1][0], cap1[i + 1][1], 0.0);
        out.push_tri_flat(a, b, b1, face_id, Some(prefer_up));
    }
    // Conical V-bit end cap at P0
    for i in 0..cap_segs {
        let a = frame.to_world(cap0[i][0], cap0[i][1], 0.0);
        let b = frame.to_world(cap0[i + 1][0], cap0[i + 1][1], 0.0);
        out.push_tri_flat(a, b, b0, face_id, Some(prefer_up));
    }
    // Left V-wall (+n side)
    let l0 = frame.to_world(cap0[cap_segs][0], cap0[cap_segs][1], 0.0);
    let l1 = frame.to_world(cap1[0][0], cap1[0][1], 0.0);
    out.push_tri_flat(l0, l1, b1, face_id, Some(prefer_up));
    out.push_tri_flat(l0, b1, b0, face_id, Some(prefer_up));

    // Right V-wall (-n side)
    let r1 = frame.to_world(cap1[cap_segs][0], cap1[cap_segs][1], 0.0);
    let r0 = frame.to_world(cap0[0][0], cap0[0][1], 0.0);
    out.push_tri_flat(r1, r0, b0, face_id, Some(prefer_up));
    out.push_tri_flat(r1, b0, b1, face_id, Some(prefer_up));

    let mut capsule = Vec::with_capacity(cap_segs * 2 + 2);
    capsule.extend_from_slice(&cap1[..cap_segs]);
    capsule.extend_from_slice(&cap0[..cap_segs]);
    Some(capsule)
}

/// Build real 3D variable-depth V-carve walls for a closed GlyphRegion (outer + holes).
fn build_region_vcarve(
    reg: &GlyphRegion,
    v_angle_deg: f64,
    max_depth: f64,
    frame: &FaceFrame,
    face_id: u32,
    out: &mut MeshBuilder,
) {
    let half_ang = (v_angle_deg * 0.5).clamp(5.0, 85.0).to_radians();
    let tan_half = half_ang.tan().max(0.05);
    let prefer_up = [frame.n[0] as f32, frame.n[1] as f32, frame.n[2] as f32];

    let (mut min_u, mut max_u, mut min_v, mut max_v) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
    for p in &reg.outer {
        min_u = min_u.min(p[0]);
        max_u = max_u.max(p[0]);
        min_v = min_v.min(p[1]);
        max_v = max_v.max(p[1]);
    }
    let span = (max_u - min_u).max(max_v - min_v).max(1.0);
    let max_edge = (span * 0.08).clamp(0.6, 1.8);
    let grid_h = (span / 26.0).clamp(0.45, 1.4);

    let mut pts: Vec<[f64; 2]> = Vec::new();
    let mut zs: Vec<f64> = Vec::new();

    // 1. Subdivided boundary vertices at z = 0.0 (exact watertight stitch to top face)
    let sub_outer = subdivide_ring(&reg.outer, max_edge);
    for p in sub_outer {
        pts.push(p);
        zs.push(0.0);
    }
    for h in &reg.holes {
        for p in subdivide_ring(h, max_edge) {
            pts.push(p);
            zs.push(0.0);
        }
    }

    // 2. Interior grid + medial-ridge refinement points
    let nx = (((max_u - min_u) / grid_h).ceil() as usize).clamp(2, 34);
    let ny = (((max_v - min_v) / grid_h).ceil() as usize).clamp(2, 34);
    let du = (max_u - min_u) / nx as f64;
    let dv = (max_v - min_v) / ny as f64;
    let h_min = du.min(dv);

    let mut grid_d = vec![-1.0_f64; (nx + 1) * (ny + 1)];
    for iy in 1..ny {
        let v = min_v + iy as f64 * dv;
        for ix in 1..nx {
            let u = min_u + ix as f64 * du;
            if point_in_region([u, v], reg) {
                let d = dist_to_region_boundary([u, v], reg);
                grid_d[iy * (nx + 1) + ix] = d;
            }
        }
    }

    for iy in 1..ny {
        for ix in 1..nx {
            let d = grid_d[iy * (nx + 1) + ix];
            if d < 0.25 * h_min {
                continue;
            }
            let mut u = min_u + ix as f64 * du;
            let mut v = min_v + iy as f64 * dv;
            let dl = grid_d[iy * (nx + 1) + (ix - 1)];
            let dr = grid_d[iy * (nx + 1) + (ix + 1)];
            let db = grid_d[(iy - 1) * (nx + 1) + ix];
            let dt = grid_d[(iy + 1) * (nx + 1) + ix];
            let mut best_d = d;
            if (d >= dl && d >= dr) || (d >= db && d >= dt) {
                let mut step = 0.28 * h_min;
                for _ in 0..3 {
                    let mut improved = false;
                    for &(su, sv) in &[(step, 0.0), (-step, 0.0), (0.0, step), (0.0, -step)] {
                        let cand = [u + su, v + sv];
                        if point_in_region(cand, reg) {
                            let cd = dist_to_region_boundary(cand, reg);
                            if cd > best_d + 1e-4 {
                                best_d = cd;
                                u = cand[0];
                                v = cand[1];
                                improved = true;
                            }
                        }
                    }
                    if !improved {
                        step *= 0.5;
                    }
                }
            }
            if pts.iter().all(|q| (q[0] - u).hypot(q[1] - v) > 0.15 * h_min) {
                pts.push([u, v]);
                zs.push(-(best_d / tan_half).min(max_depth));
            }
        }
    }

    // 3. Delaunay triangulation, filtered to triangles inside (outer - holes)
    let tris = delaunay_2d(&pts);
    for t in tris {
        let pa = pts[t[0]];
        let pb = pts[t[1]];
        let pc = pts[t[2]];
        let cen = [(pa[0] + pb[0] + pc[0]) / 3.0, (pa[1] + pb[1] + pc[1]) / 3.0];
        if !point_in_region(cen, reg) {
            continue;
        }
        let wa = frame.to_world(pa[0], pa[1], zs[t[0]]);
        let wb = frame.to_world(pb[0], pb[1], zs[t[1]]);
        let wc = frame.to_world(pc[0], pc[1], zs[t[2]]);
        out.push_tri_flat(wa, wb, wc, face_id, Some(prefer_up));
    }
}

/// Triangulate a 2D polygon with holes using earcutr and push onto out at z = 0.
fn emit_planar_polygon_with_holes(
    outer: &[[f64; 2]],
    holes: &[Vec<[f64; 2]>],
    frame: &FaceFrame,
    face_id: u32,
    out: &mut MeshBuilder,
) {
    let mut coords: Vec<f64> = Vec::with_capacity(outer.len() * 2 + holes.iter().map(|h| h.len() * 2).sum::<usize>());
    let mut hole_indices: Vec<usize> = Vec::with_capacity(holes.len());
    let mut all_pts: Vec<[f64; 2]> = Vec::with_capacity(outer.len() + holes.iter().map(|h| h.len()).sum::<usize>());

    let outer_ccw: Vec<[f64; 2]> = if signed_area(outer) < 0.0 {
        outer.iter().rev().copied().collect()
    } else {
        outer.to_vec()
    };
    for &p in &outer_ccw {
        coords.push(p[0]);
        coords.push(p[1]);
        all_pts.push(p);
    }
    for h in holes {
        if h.len() < 3 {
            continue;
        }
        hole_indices.push(all_pts.len());
        let h_cw: Vec<[f64; 2]> = if signed_area(h) > 0.0 {
            h.iter().rev().copied().collect()
        } else {
            h.clone()
        };
        for &p in &h_cw {
            coords.push(p[0]);
            coords.push(p[1]);
            all_pts.push(p);
        }
    }

    let Ok(tri_idx) = earcutr::earcut(&coords, &hole_indices, 2) else {
        return;
    };
    let prefer_up = [frame.n[0] as f32, frame.n[1] as f32, frame.n[2] as f32];
    for chunk in tri_idx.chunks_exact(3) {
        let a = all_pts[chunk[0]];
        let b = all_pts[chunk[1]];
        let c = all_pts[chunk[2]];
        out.push_tri_flat(
            frame.to_world(a[0], a[1], 0.0),
            frame.to_world(b[0], b[1], 0.0),
            frame.to_world(c[0], c[1], 0.0),
            face_id,
            Some(prefer_up),
        );
    }
}

/// Apply all Artwork ops to an evaluated part mesh (fast, watertight, multi-material groups).
pub fn apply_artwork_ops(ev: &mut EvaluatedPart, steps: &[PartOp]) {
    let artwork_ops: Vec<&PartOp> = steps
        .iter()
        .filter(|s| matches!(s, PartOp::Artwork { .. }))
        .collect();
    if artwork_ops.is_empty() {
        return;
    }

    let first_op = artwork_ops[0];
    let PartOp::Artwork {
        plane_origin,
        u_axis,
        v_axis,
        normal,
        ..
    } = first_op
    else {
        return;
    };

    let n_len = (normal[0] * normal[0] + normal[1] * normal[1] + normal[2] * normal[2]).sqrt().max(1e-9);
    let n_unit = [normal[0] / n_len, normal[1] / n_len, normal[2] / n_len];
    let u_len = (u_axis[0] * u_axis[0] + u_axis[1] * u_axis[1] + u_axis[2] * u_axis[2]).sqrt().max(1e-9);
    let u_unit = [u_axis[0] / u_len, u_axis[1] / u_len, u_axis[2] / u_len];
    let v_len = (v_axis[0] * v_axis[0] + v_axis[1] * v_axis[1] + v_axis[2] * v_axis[2]).sqrt().max(1e-9);
    let v_unit = [v_axis[0] / v_len, v_axis[1] / v_len, v_axis[2] / v_len];
    let frame = FaceFrame {
        origin: *plane_origin,
        u: u_unit,
        v: v_unit,
        n: n_unit,
    };

    let old = &ev.mesh;
    let mut base_out = MeshBuilder::new();
    base_out.edges = old.edges.clone();

    let (mut min_u, mut max_u, mut min_v, mut max_v) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
    let mut target_face_id: u32 = 0;
    let mut removed_any = false;

    for (ti, tri) in old.indices.chunks_exact(3).enumerate() {
        let get_p = |idx: u32| -> [f64; 3] {
            let k = (idx as usize) * 3;
            [
                old.positions[k] as f64,
                old.positions[k + 1] as f64,
                old.positions[k + 2] as f64,
            ]
        };
        let pa = get_p(tri[0]);
        let pb = get_p(tri[1]);
        let pc = get_p(tri[2]);

        let on_plane = frame.signed_dist(pa).abs() < 0.08
            && frame.signed_dist(pb).abs() < 0.08
            && frame.signed_dist(pc).abs() < 0.08;
        let ab = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
        let ac = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
        let cx = ab[1] * ac[2] - ab[2] * ac[1];
        let cy = ab[2] * ac[0] - ab[0] * ac[2];
        let cz = ab[0] * ac[1] - ab[1] * ac[0];
        let cl = (cx * cx + cy * cy + cz * cz).sqrt().max(1e-12);
        let dot_n = (cx * frame.n[0] + cy * frame.n[1] + cz * frame.n[2]) / cl;
        let fid = old.tri_faces.get(ti).copied().unwrap_or(0);

        if on_plane && dot_n > 0.95 {
            removed_any = true;
            target_face_id = fid;
            for p in [pa, pb, pc] {
                let uv = frame.project_uv(p);
                min_u = min_u.min(uv[0]);
                max_u = max_u.max(uv[0]);
                min_v = min_v.min(uv[1]);
                max_v = max_v.max(uv[1]);
            }
        } else {
            let base = (base_out.positions.len() / 3) as u32;
            for &vi in tri {
                let k = (vi as usize) * 3;
                base_out.positions.extend_from_slice(&old.positions[k..k + 3]);
                base_out.normals.extend_from_slice(&old.normals[k..k + 3]);
            }
            base_out.indices.extend_from_slice(&[base, base + 1, base + 2]);
            base_out.tri_faces.push(fid);
        }
    }

    if !removed_any || !min_u.is_finite() {
        return;
    }

    let bounds = [min_u, max_u, min_v, max_v];
    let outer_rect = vec![
        [min_u, min_v],
        [max_u, min_v],
        [max_u, max_v],
        [min_u, max_v],
    ];

    let mut top_holes: Vec<Vec<[f64; 2]>> = Vec::new();
    let mut island_caps: Vec<Vec<[f64; 2]>> = Vec::new();
    let mut inlay_builders: Vec<(String, MeshBuilder)> = Vec::new();
    let get_inlay_idx = |color: &str, builders: &mut Vec<(String, MeshBuilder)>| -> usize {
        if let Some(pos) = builders.iter().position(|(c, _)| c.eq_ignore_ascii_case(color)) {
            pos
        } else {
            builders.push((color.to_string(), MeshBuilder::new()));
            builders.len() - 1
        }
    };

    for op in artwork_ops {
        let PartOp::Artwork {
            v_angle_deg,
            max_depth_mm,
            line_depth_mm,
            inlay_color,
            items,
            ..
        } = op
        else {
            continue;
        };

        for item in items {
            match item {
                ArtworkItem::Vector {
                    points,
                    closed,
                    depth_mm,
                    v_angle_deg: item_ang,
                    inlay_color: item_col,
                    ..
                } => {
                    let ang = item_ang.unwrap_or(*v_angle_deg);
                    let col = item_col.as_deref().unwrap_or(inlay_color.as_str());
                    let bidx = get_inlay_idx(col, &mut inlay_builders);
                    if *closed && points.len() >= 3 {
                        let depth = depth_mm.unwrap_or(*max_depth_mm);
                        let regs = classify_contours(vec![points.clone()]);
                        for reg in regs {
                            top_holes.push(reg.outer.clone());
                            for h in &reg.holes {
                                island_caps.push(h.clone());
                            }
                            build_region_vcarve(&reg, ang, depth, &frame, target_face_id, &mut inlay_builders[bidx].1);
                        }
                    } else if points.len() >= 2 {
                        let depth = depth_mm.unwrap_or(*line_depth_mm).min(*max_depth_mm);
                        for seg in points.windows(2) {
                            if let Some(cap) = build_open_vector_vgroove(
                                seg[0],
                                seg[1],
                                depth,
                                ang,
                                bounds,
                                &frame,
                                target_face_id,
                                &mut inlay_builders[bidx].1,
                            ) {
                                top_holes.push(cap);
                            }
                        }
                    }
                }
                ArtworkItem::Text {
                    text,
                    font,
                    height_mm,
                    x,
                    y,
                    rotation_deg,
                    align,
                    v_angle_deg: item_ang,
                    max_depth_mm: item_md,
                    inlay_color: item_col,
                    ..
                } => {
                    let ang = item_ang.unwrap_or(*v_angle_deg);
                    let md = item_md.unwrap_or(*max_depth_mm);
                    let col = item_col.as_deref().unwrap_or(inlay_color.as_str());
                    let bidx = get_inlay_idx(col, &mut inlay_builders);
                    let regs = layout_text_regions(text, font, *height_mm, *x, *y, *rotation_deg, align);
                    for reg in regs {
                        let inside = reg.outer.iter().all(|p| {
                            p[0] > min_u + 0.05 && p[0] < max_u - 0.05 && p[1] > min_v + 0.05 && p[1] < max_v - 0.05
                        });
                        if !inside {
                            continue;
                        }
                        top_holes.push(reg.outer.clone());
                        for h in &reg.holes {
                            island_caps.push(h.clone());
                        }
                        build_region_vcarve(&reg, ang, md, &frame, target_face_id, &mut inlay_builders[bidx].1);
                    }
                }
            }
        }
    }

    emit_planar_polygon_with_holes(&outer_rect, &top_holes, &frame, target_face_id, &mut base_out);
    for island in &island_caps {
        emit_planar_polygon_with_holes(island, &[], &frame, target_face_id, &mut base_out);
    }

    let base_index_count = base_out.indices.len() as u32;
    let mut groups: Vec<MeshGroupDto> = vec![MeshGroupDto {
        start: 0,
        count: base_index_count,
        color: None,
    }];

    for (col, ib) in inlay_builders {
        if ib.indices.is_empty() {
            continue;
        }
        let start = base_out.indices.len() as u32;
        let v_offset = (base_out.positions.len() / 3) as u32;
        base_out.positions.extend_from_slice(&ib.positions);
        base_out.normals.extend_from_slice(&ib.normals);
        for idx in ib.indices {
            base_out.indices.push(idx + v_offset);
        }
        base_out.tri_faces.extend_from_slice(&ib.tri_faces);
        let count = base_out.indices.len() as u32 - start;
        groups.push(MeshGroupDto {
            start,
            count,
            color: Some(col),
        });
    }

    ev.mesh = MeshDto {
        positions: base_out.positions,
        normals: base_out.normals,
        indices: base_out.indices,
        tri_faces: base_out.tri_faces,
        edges: base_out.edges,
        groups,
        mesh_bin: None,
    };
}
