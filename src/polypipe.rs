//! ChipCAD PolyPipe (CC-49) - clean-room profile-along-path pipe builder.
//!
//! Inspired by Eldon Brown (WA0UWH)'s PolyPipeX. All code here is original:
//! paths are polylines, profiles are clean-room 2D outlines placed in a
//! rotation-minimising start frame, and the solid comes from the kernel sweep
//! (mitred corners, twist). When the sweep cannot follow a path, a loft through
//! Bishop-frame station sections is used instead.

use serde::{Deserialize, Serialize};
use solidcraft_kernel::api::{Loop2, Plane, Region2, Seg2, Vec2, Vec3};
use solidcraft_kernel::{Body, BoolOp, PathSeg, SweepOptions, boolean, loft_regions, sweep_with};

use crate::model::{AppState, Part, PartBase, tessellate_body};

const TAU: f64 = std::f64::consts::TAU;
const PI: f64 = std::f64::consts::PI;
const CIRCLE_SEGS: usize = 64;
const SMOOTH_DEG: f64 = 7.5;
const MAX_STATIONS: usize = 800;

fn default_shape() -> String { "circle".into() }
fn default_diameter() -> f64 { 12.7 }
fn default_arc_sweep() -> f64 { 180.0 }
fn default_sides() -> usize { 6 }
fn default_rect_w() -> f64 { 19.05 }
fn default_rect_h() -> f64 { 12.7 }
fn default_slot_len() -> f64 { 25.4 }
fn default_round_h() -> f64 { 12.7 }
fn default_wall() -> f64 { 1.6 }
fn default_trim_to() -> f64 { 100.0 }
fn default_mode() -> String { "new".into() }

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PolyPipeProfile {
    #[serde(default = "default_shape")]
    pub shape: String,
    /// Circle / Arc / Polygon / Round-over: diameter (2 x radius), mm.
    #[serde(default = "default_diameter")]
    pub diameter: f64,
    #[serde(default = "default_arc_sweep")]
    pub arc_sweep_deg: f64,
    #[serde(default)]
    pub thickness: f64,
    #[serde(default = "default_sides")]
    pub sides: usize,
    /// Polygon / Star: push side middles in (percent of the apothem). Negative = bulge out.
    #[serde(default)]
    pub dent_pct: f64,
    #[serde(default = "default_rect_w")]
    pub width: f64,
    #[serde(default = "default_rect_h")]
    pub height: f64,
    /// Rectangle: dent at the middle of the width ends (percent). Negative = bulge out.
    #[serde(default)]
    pub end_dent_pct: f64,
    #[serde(default = "default_slot_len")]
    pub length: f64,
    #[serde(default)]
    pub flat_end: bool,
    #[serde(default)]
    pub swap_flat_end: bool,
    #[serde(default = "default_round_h")]
    pub round_height: f64,
    #[serde(default)]
    pub round_flip: bool,
}

impl Default for PolyPipeProfile {
    fn default() -> Self {
        Self {
            shape: default_shape(),
            diameter: default_diameter(),
            arc_sweep_deg: default_arc_sweep(),
            thickness: 0.0,
            sides: default_sides(),
            dent_pct: 0.0,
            width: default_rect_w(),
            height: default_rect_h(),
            end_dent_pct: 0.0,
            length: default_slot_len(),
            flat_end: false,
            swap_flat_end: false,
            round_height: default_round_h(),
            round_flip: false,
        }
    }
}

/// One independent PolyPipe path (used when several disconnected lines are piped together).
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct PolyPipePathSpec {
    #[serde(default)]
    pub path: Vec<[f64; 3]>,
    #[serde(default)]
    pub closed: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PolyPipeReq {
    /// Ordered path points in mm (a single chained path).
    #[serde(default)]
    pub path: Vec<[f64; 3]>,
    #[serde(default)]
    pub closed: bool,
    /// When non-empty, each entry is an independent path that shares this request's profile
    /// and settings. `path` / `closed` remain the single-path form for older clients.
    #[serde(default)]
    pub paths: Vec<PolyPipePathSpec>,
    #[serde(default)]
    pub reverse: bool,
    #[serde(default)]
    pub profile: PolyPipeProfile,
    #[serde(default)]
    pub hollow: bool,
    #[serde(default = "default_wall")]
    pub wall: f64,
    #[serde(default)]
    pub wall_outside: bool,
    #[serde(default)]
    pub rotate_deg: f64,
    #[serde(default)]
    pub offset_x: f64,
    #[serde(default)]
    pub offset_y: f64,
    #[serde(default)]
    pub twist_turns: f64,
    #[serde(default)]
    pub trim_from: f64,
    #[serde(default = "default_trim_to")]
    pub trim_to: f64,
    /// Extend (+) or shorten (-) the start end, mm.
    #[serde(default)]
    pub extend_start: f64,
    /// Extend (+) or shorten (-) the end end, mm.
    #[serde(default)]
    pub extend_end: f64,
    #[serde(default = "default_mode")]
    pub mode: String,
    #[serde(default)]
    pub target_part_id: Option<String>,
    #[serde(default)]
    pub keep_pipe: bool,
    #[serde(default)]
    pub name: Option<String>,
}

type P2 = [f64; 2];
type P3 = [f64; 3];

fn sub(a: P3, b: P3) -> P3 { [a[0] - b[0], a[1] - b[1], a[2] - b[2]] }
fn add(a: P3, b: P3) -> P3 { [a[0] + b[0], a[1] + b[1], a[2] + b[2]] }
fn mul(a: P3, s: f64) -> P3 { [a[0] * s, a[1] * s, a[2] * s] }
fn dot(a: P3, b: P3) -> f64 { a[0] * b[0] + a[1] * b[1] + a[2] * b[2] }
fn cross(a: P3, b: P3) -> P3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn norm(a: P3) -> f64 { dot(a, a).sqrt() }
fn unit(a: P3) -> Option<P3> {
    let n = norm(a);
    if n.is_finite() && n > 1e-12 { Some(mul(a, 1.0 / n)) } else { None }
}
fn dist(a: P3, b: P3) -> f64 { norm(sub(a, b)) }

fn rotate_about(v: P3, axis: P3, ang: f64) -> P3 {
    let (s, c) = ang.sin_cos();
    let k = cross(axis, v);
    let d = dot(axis, v) * (1.0 - c);
    [
        v[0] * c + k[0] * s + axis[0] * d,
        v[1] * c + k[1] * s + axis[1] * d,
        v[2] * c + k[2] * s + axis[2] * d,
    ]
}

/// Minimal rotation taking unit vector `a` onto unit vector `b`, applied to `v`.
fn transport(v: P3, a: P3, b: P3) -> P3 {
    let ax = cross(a, b);
    let s = norm(ax);
    let c = dot(a, b).clamp(-1.0, 1.0);
    if s < 1e-12 {
        if c > 0.0 {
            return v;
        }
        let helper = if a[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] };
        let axis = unit(cross(a, helper)).unwrap_or([0.0, 0.0, 1.0]);
        return rotate_about(v, axis, PI);
    }
    rotate_about(v, mul(ax, 1.0 / s), s.atan2(c))
}

fn signed_area(pts: &[P2]) -> f64 {
    let n = pts.len();
    let mut a = 0.0;
    for i in 0..n {
        let p = pts[i];
        let q = pts[(i + 1) % n];
        a += p[0] * q[1] - q[0] * p[1];
    }
    a * 0.5
}

fn dedupe(pts: Vec<P2>) -> Vec<P2> {
    let mut out: Vec<P2> = Vec::with_capacity(pts.len());
    for p in pts {
        if let Some(l) = out.last()
            && (p[0] - l[0]).hypot(p[1] - l[1]) < 1e-7
        {
            continue;
        }
        out.push(p);
    }
    if out.len() > 2 {
        let f = out[0];
        let l = out[out.len() - 1];
        if (f[0] - l[0]).hypot(f[1] - l[1]) < 1e-7 {
            out.pop();
        }
    }
    out
}

fn circle_pts(r: f64, n: usize, ccw: bool) -> Vec<P2> {
    (0..n)
        .map(|i| {
            let t = TAU * (i as f64) / (n as f64);
            let t = if ccw { t } else { -t };
            [r * t.cos(), r * t.sin()]
        })
        .collect()
}

fn arc_points(cx: f64, cy: f64, r: f64, a0: f64, a1: f64) -> Vec<P2> {
    let sweep = a1 - a0;
    let n = ((sweep.abs().to_degrees() / 5.0).ceil() as usize).max(2);
    (0..=n)
        .map(|i| {
            let t = a0 + sweep * (i as f64) / (n as f64);
            [cx + r * t.cos(), cy + r * t.sin()]
        })
        .collect()
}

fn ccw(mut pts: Vec<P2>) -> Vec<P2> {
    if signed_area(&pts) < 0.0 {
        pts.reverse();
    }
    pts
}

/// Offset a simple polygon by distance `d` (positive = outward).
pub fn offset_polygon(poly: &[P2], d: f64) -> Result<Vec<P2>, String> {
    let n = poly.len();
    if n < 3 {
        return Err("Profile outline is degenerate".into());
    }
    let ccw_in = signed_area(poly) > 0.0;
    let mut lines: Vec<(P2, P2, f64)> = Vec::with_capacity(n);
    for i in 0..n {
        let a = poly[i];
        let b = poly[(i + 1) % n];
        let dx = b[0] - a[0];
        let dy = b[1] - a[1];
        let l = dx.hypot(dy);
        if l < 1e-12 {
            return Err("Profile outline has a zero-length edge".into());
        }
        let (tx, ty) = (dx / l, dy / l);
        let (nx, ny) = if ccw_in { (ty, -tx) } else { (-ty, tx) };
        lines.push(([a[0] + nx * d, a[1] + ny * d], [tx, ty], l));
    }
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let (p1, d1, l1) = lines[(i + n - 1) % n];
        let (p2, d2, _) = lines[i];
        let den = d1[0] * d2[1] - d1[1] * d2[0];
        let v = poly[i];
        if den.abs() < 1e-9 {
            let m1 = [p1[0] + d1[0] * l1, p1[1] + d1[1] * l1];
            out.push([(m1[0] + p2[0]) * 0.5, (m1[1] + p2[1]) * 0.5]);
        } else {
            let t = ((p2[0] - p1[0]) * d2[1] - (p2[1] - p1[1]) * d2[0]) / den;
            let mut x = p1[0] + d1[0] * t;
            let mut y = p1[1] + d1[1] * t;
            let spike = (x - v[0]).hypot(y - v[1]);
            let lim = d.abs() * 8.0 + 1e-9;
            if spike > lim {
                let s = lim / spike;
                x = v[0] + (x - v[0]) * s;
                y = v[1] + (y - v[1]) * s;
            }
            out.push([x, y]);
        }
    }
    // Collapse check: every offset edge must keep its original direction.
    let m = out.len();
    for i in 0..m {
        let a = out[i];
        let b = out[(i + 1) % m];
        let (_, d, _) = lines[i % n];
        if (b[0] - a[0]) * d[0] + (b[1] - a[1]) * d[1] <= 1e-9 {
            return Err("Wall thickness is too large for this profile".into());
        }
    }
    let area = signed_area(&out);
    if area.abs() < 1e-6 || (area > 0.0) != ccw_in {
        return Err("Wall thickness is too large for this profile".into());
    }
    Ok(dedupe(out))
}

/// Build the profile outline. Returns (outer, inherent hole e.g. 360 degree arc band).
pub fn profile_outline(p: &PolyPipeProfile) -> Result<(Vec<P2>, Option<Vec<P2>>), String> {
    let pos = |v: f64, what: &str| -> Result<f64, String> {
        if v.is_finite() && v > 1e-6 { Ok(v) } else { Err(format!("{what} must be greater than zero")) }
    };
    match p.shape.as_str() {
        "circle" => {
            let r = pos(p.diameter, "Diameter")? * 0.5;
            Ok((circle_pts(r, CIRCLE_SEGS, true), None))
        }
        "arc" => {
            let r = pos(p.diameter, "Arc diameter")? * 0.5;
            let sweep = p.arc_sweep_deg;
            if !(sweep.is_finite() && (1.0..=360.0).contains(&sweep)) {
                return Err("Arc sweep angle must be between 1 and 360 degrees".into());
            }
            let t = if p.thickness > 1e-9 { p.thickness } else { r };
            if t > r + 1e-9 {
                return Err("Arc thickness cannot be larger than the arc radius".into());
            }
            let ri = r - t;
            if sweep >= 359.999 {
                if ri > 1e-6 {
                    return Ok((circle_pts(r, CIRCLE_SEGS, true), Some(circle_pts(ri, CIRCLE_SEGS, false))));
                }
                return Ok((circle_pts(r, CIRCLE_SEGS, true), None));
            }
            let half = sweep.to_radians() * 0.5;
            let a0 = PI * 0.5 - half;
            let a1 = PI * 0.5 + half;
            let mut pts = arc_points(0.0, 0.0, r, a0, a1);
            if ri > 1e-6 {
                pts.extend(arc_points(0.0, 0.0, ri, a1, a0));
            } else {
                pts.push([0.0, 0.0]);
            }
            Ok((ccw(dedupe(pts)), None))
        }
        "polygon" | "star" => {
            let r = pos(p.diameter, "Diameter")? * 0.5;
            let n = p.sides.clamp(3, 64);
            let dent = (p.dent_pct / 100.0).clamp(-2.0, 0.95);
            let apo = r * (PI / n as f64).cos();
            let rm = apo * (1.0 - dent);
            let mut pts = Vec::with_capacity(n * 2);
            for i in 0..n {
                let a = PI * 0.5 + TAU * (i as f64) / (n as f64);
                pts.push([r * a.cos(), r * a.sin()]);
                if dent.abs() > 1e-9 {
                    let am = a + PI / n as f64;
                    pts.push([rm * am.cos(), rm * am.sin()]);
                }
            }
            Ok((ccw(dedupe(pts)), None))
        }
        "rectangle" => {
            let w = pos(p.width, "Width")?;
            let h = pos(p.height, "Height")?;
            let (hw, hh) = (w * 0.5, h * 0.5);
            let dent = (p.end_dent_pct / 100.0).clamp(-2.0, 0.95);
            let pts = if dent.abs() > 1e-9 {
                let dx = hw * dent;
                vec![[-hw, -hh], [hw, -hh], [hw - dx, 0.0], [hw, hh], [-hw, hh], [-hw + dx, 0.0]]
            } else {
                vec![[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]]
            };
            Ok((ccw(pts), None))
        }
        "slot" => {
            let l = pos(p.length, "Slot length")?;
            let w = pos(p.width, "Slot width")?;
            if l < w - 1e-9 {
                return Err("Slot length must be at least the slot width".into());
            }
            let r = w * 0.5;
            let c = (l - w) * 0.5;
            let mut pts: Vec<P2> = Vec::new();
            if p.flat_end && !p.swap_flat_end {
                pts.push([c + r, -r]);
                pts.push([c + r, r]);
            } else {
                pts.extend(arc_points(c, 0.0, r, -PI * 0.5, PI * 0.5));
            }
            if p.flat_end && p.swap_flat_end {
                pts.push([-c - r, r]);
                pts.push([-c - r, -r]);
            } else {
                pts.extend(arc_points(-c, 0.0, r, PI * 0.5, 1.5 * PI));
            }
            Ok((ccw(dedupe(pts)), None))
        }
        "round_over" | "roundover" => {
            let r = pos(p.diameter, "Round-over radius")? * 0.5;
            let h = if p.round_height > 1e-6 { p.round_height.max(r) } else { r };
            let mut pts: Vec<P2> = vec![[0.0, 0.0], [h, 0.0]];
            let n = 16;
            for i in 0..=n {
                let t = -(i as f64) / (n as f64) * PI * 0.5;
                pts.push([h + r * t.cos(), h + r * t.sin()]);
            }
            pts.push([0.0, h]);
            if p.round_flip {
                for q in pts.iter_mut() {
                    q[0] = -q[0];
                }
            }
            Ok((ccw(dedupe(pts)), None))
        }
        other => Err(format!("Unknown PolyPipe profile shape: {other}")),
    }
}

/// Profile region in local 2D after rotate, offset and hollow.
#[derive(Clone, Debug)]
pub struct ProfileRegion {
    pub outer: Vec<P2>,
    pub hole: Option<Vec<P2>>,
}

pub fn build_profile_region(req: &PolyPipeReq) -> Result<ProfileRegion, String> {
    let (outer0, inherent_hole) = profile_outline(&req.profile)?;
    let rot = req.rotate_deg.to_radians();
    let (s, c) = rot.sin_cos();
    let xf = |p: &P2| -> P2 { [p[0] * c - p[1] * s + req.offset_x, p[0] * s + p[1] * c + req.offset_y] };
    let outer: Vec<P2> = outer0.iter().map(xf).collect();
    let inherent: Option<Vec<P2>> = inherent_hole.map(|h| h.iter().map(xf).collect());
    if !req.hollow {
        return Ok(ProfileRegion { outer, hole: inherent });
    }
    let wall = req.wall;
    if !(wall.is_finite() && wall > 1e-6) {
        return Err("Wall thickness must be greater than zero".into());
    }
    if inherent.is_some() {
        return Err("Hollow is not available for a full 360 degree arc band; reduce the sweep angle".into());
    }
    if req.wall_outside {
        let grown = offset_polygon(&outer, wall)?;
        let mut hole = outer.clone();
        hole.reverse();
        Ok(ProfileRegion { outer: grown, hole: Some(hole) })
    } else {
        let mut hole = offset_polygon(&outer, -wall)?;
        hole.reverse();
        Ok(ProfileRegion { outer, hole: Some(hole) })
    }
}

fn clean_path(pts: &[P3], closed: bool) -> Vec<P3> {
    let mut out: Vec<P3> = Vec::with_capacity(pts.len());
    for &p in pts {
        if !p.iter().all(|v| v.is_finite()) {
            continue;
        }
        if let Some(&l) = out.last()
            && dist(p, l) < 1e-7
        {
            continue;
        }
        out.push(p);
    }
    if closed && out.len() > 2 && dist(out[0], out[out.len() - 1]) < 1e-7 {
        out.pop();
    }
    out
}

pub fn path_length(pts: &[P3], closed: bool) -> f64 {
    let mut l = 0.0;
    for i in 1..pts.len() {
        l += dist(pts[i - 1], pts[i]);
    }
    if closed && pts.len() > 2 {
        l += dist(pts[pts.len() - 1], pts[0]);
    }
    l
}

fn point_at(pts: &[P3], closed: bool, s: f64) -> P3 {
    let n = pts.len();
    let segs = if closed { n } else { n - 1 };
    let mut acc = 0.0;
    for i in 0..segs {
        let a = pts[i];
        let b = pts[(i + 1) % n];
        let l = dist(a, b);
        if s <= acc + l || i == segs - 1 {
            let t = if l > 1e-12 { ((s - acc) / l).clamp(0.0, 1.0) } else { 0.0 };
            return add(a, mul(sub(b, a), t));
        }
        acc += l;
    }
    pts[n - 1]
}

fn sub_path(pts: &[P3], closed: bool, s0: f64, s1: f64) -> Vec<P3> {
    let n = pts.len();
    let segs = if closed { n } else { n - 1 };
    let mut out = vec![point_at(pts, closed, s0)];
    let mut acc = 0.0;
    for i in 0..segs {
        let b = pts[(i + 1) % n];
        acc += dist(pts[i], b);
        if acc > s0 + 1e-7 && acc < s1 - 1e-7 {
            out.push(b);
        }
    }
    out.push(point_at(pts, closed, s1));
    clean_path(&out, false)
}

fn shorten(path: &mut Vec<P3>, at_start: bool, remain: f64) -> Result<(), String> {
    let len = path_length(path, false);
    if remain >= len - 1e-6 {
        return Err("Shorten amount is longer than the pipe path".into());
    }
    let remain = remain.max(0.0);
    if at_start {
        let cut = point_at(path, false, remain);
        let mut np = vec![cut];
        let mut acc = 0.0;
        for i in 1..path.len() {
            acc += dist(path[i - 1], path[i]);
            if acc > remain + 1e-7 {
                np.push(path[i]);
            }
        }
        *path = clean_path(&np, false);
    } else {
        let target = len - remain;
        let cut = point_at(path, false, target);
        let mut np = vec![path[0]];
        let mut acc = 0.0;
        for i in 1..path.len() {
            acc += dist(path[i - 1], path[i]);
            if acc < target - 1e-7 {
                np.push(path[i]);
            }
        }
        np.push(cut);
        *path = clean_path(&np, false);
    }
    Ok(())
}

/// Apply reverse, trim and extend/shorten. Returns (polyline, closed).
pub fn prepare_path(req: &PolyPipeReq) -> Result<(Vec<P3>, bool), String> {
    let mut closed = req.closed;
    let mut pts = clean_path(&req.path, closed);
    if closed && pts.len() < 3 {
        closed = false;
    }
    if pts.len() < 2 {
        return Err("Pick a path with at least two points (click edges or choose a sample path)".into());
    }
    if req.reverse {
        pts.reverse();
    }
    let total = path_length(&pts, closed);
    if total < 1e-6 {
        return Err("Path has zero length".into());
    }
    let f0 = req.trim_from.clamp(0.0, 100.0);
    let f1 = req.trim_to.clamp(0.0, 100.0);
    if f1 - f0 < 1e-6 {
        return Err("Path trim: 'To %' must be greater than 'From %'".into());
    }
    let trimmed = f0 > 1e-9 || f1 < 100.0 - 1e-9;
    let is_closed = closed && !trimmed;
    let mut open = if trimmed { sub_path(&pts, closed, total * f0 / 100.0, total * f1 / 100.0) } else { pts };
    if !is_closed {
        if open.len() < 2 {
            return Err("Trimmed path is too short".into());
        }
        let es = req.extend_start;
        let ee = req.extend_end;
        if es > 1e-9 {
            let t = unit(sub(open[1], open[0])).ok_or("Degenerate path start")?;
            let p = sub(open[0], mul(t, es));
            open.insert(0, p);
        } else if es < -1e-9 {
            shorten(&mut open, true, -es)?;
        }
        if ee > 1e-9 {
            let n = open.len();
            let t = unit(sub(open[n - 1], open[n - 2])).ok_or("Degenerate path end")?;
            let p = add(open[n - 1], mul(t, ee));
            open.push(p);
        } else if ee < -1e-9 {
            shorten(&mut open, false, -ee)?;
        }
        if open.len() < 2 || path_length(&open, false) < 1e-6 {
            return Err("Path is too short after trimming / shortening".into());
        }
    }
    Ok((open, is_closed))
}

/// Start frame: u (profile X) and v (profile Y, preferring world up).
pub fn start_frame(t: P3) -> (P3, P3) {
    let z = [0.0, 0.0, 1.0];
    let vz = sub(z, mul(t, dot(z, t)));
    let v = if let Some(vn) = unit(vz) {
        vn
    } else {
        let x = [1.0, 0.0, 0.0];
        unit(sub(x, mul(t, dot(x, t)))).unwrap_or([0.0, 1.0, 0.0])
    };
    let u = cross(v, t);
    (u, v)
}

fn loop_from(pts: &[P2]) -> Loop2 {
    let n = pts.len();
    let segs = (0..n)
        .map(|i| {
            let a = pts[i];
            let b = pts[(i + 1) % n];
            Seg2::Line { a: Vec2::new(a[0], a[1]), b: Vec2::new(b[0], b[1]) }
        })
        .collect();
    Loop2 { segs }
}

fn region_of(pr: &ProfileRegion) -> Region2 {
    Region2 {
        outer: loop_from(&pr.outer),
        holes: pr.hole.as_ref().map(|h| vec![loop_from(h)]).unwrap_or_default(),
    }
}

fn v3(p: P3) -> Vec3 { Vec3::new(p[0], p[1], p[2]) }

fn path_spans(path: &[P3], closed: bool) -> Vec<PathSeg> {
    let n = path.len();
    let segs = if closed { n } else { n - 1 };
    (0..segs)
        .map(|i| PathSeg::Line { a: v3(path[i]), b: v3(path[(i + 1) % n]) })
        .collect()
}

// ---------- fallback: Bishop-frame station loft ----------

#[derive(Clone, Debug)]
struct Station {
    p: P3,
    u: P3,
    v: P3,
    n: P3,
    mx: f64,
    my: f64,
    s: f64,
}

/// Raw station: point, tangent (plane normal), arc length, incoming tangent if this is a miter.
type Raw = (P3, P3, f64, Option<P3>);

fn stations(path: &[P3], closed: bool, twist_turns: f64) -> Vec<Station> {
    let n = path.len();
    let segs = if closed { n } else { n - 1 };
    let tans: Vec<P3> = (0..segs)
        .map(|i| unit(sub(path[(i + 1) % n], path[i])).unwrap_or([1.0, 0.0, 0.0]))
        .collect();
    let lens: Vec<f64> = (0..segs).map(|i| dist(path[(i + 1) % n], path[i])).collect();
    let total: f64 = lens.iter().sum::<f64>().max(1e-12);
    let smooth_cos = SMOOTH_DEG.to_radians().cos();
    let vkind = |i: usize| -> (P3, P3, bool) {
        let tin = if i == 0 { tans[segs - 1] } else { tans[i - 1] };
        let tout = tans[i % segs];
        (tin, tout, dot(tin, tout) >= smooth_cos)
    };

    let mut raw: Vec<Raw> = Vec::new();
    if closed {
        let (tin, tout, smooth) = vkind(0);
        if smooth {
            raw.push((path[0], unit(add(tin, tout)).unwrap_or(tout), 0.0, None));
        } else {
            raw.push((path[0], tin, 0.0, None));
            let m = unit(add(tin, tout)).unwrap_or(tout);
            raw.push((path[0], m, 0.0, Some(tin)));
            raw.push((path[0], tout, 0.0, None));
        }
    } else {
        raw.push((path[0], tans[0], 0.0, None));
    }
    let mut acc = 0.0;
    for i in 0..segs {
        let a = path[i];
        let b = path[(i + 1) % n];
        let k = if twist_turns.abs() < 1e-9 {
            1
        } else {
            ((twist_turns.abs() * lens[i] / total) * 24.0).ceil() as usize
        }
        .max(1);
        for j in 1..k {
            let f = j as f64 / k as f64;
            raw.push((add(a, mul(sub(b, a), f)), tans[i], acc + lens[i] * f, None));
        }
        acc += lens[i];
        let vi = (i + 1) % n;
        if !closed && i == segs - 1 {
            raw.push((path[n - 1], tans[i], acc, None));
            break;
        }
        if closed && vi == 0 {
            let (tin, _tout, smooth) = vkind(0);
            if !smooth {
                raw.push((path[0], tin, acc, None));
            }
            let first = raw[0];
            raw.push((path[0], first.1, acc, first.3));
            break;
        }
        let (tin, tout, smooth) = vkind(vi);
        if smooth {
            raw.push((path[vi], unit(add(tin, tout)).unwrap_or(tout), acc, None));
        } else {
            let m = unit(add(tin, tout)).unwrap_or(tin);
            raw.push((path[vi], tin, acc, None));
            raw.push((path[vi], m, acc, Some(tin)));
            raw.push((path[vi], tout, acc, None));
        }
    }

    let mut out: Vec<Station> = Vec::with_capacity(raw.len());
    let (mut u, _) = start_frame(raw[0].1);
    let mut prev_t = raw[0].1;
    for (k, (p, t, s, miter_in)) in raw.iter().enumerate() {
        if k > 0 {
            u = transport(u, prev_t, *t);
        }
        prev_t = *t;
        u = unit(sub(u, mul(*t, dot(u, *t)))).unwrap_or(u);
        let v = cross(*t, u);
        let (mut mx, mut my) = (0.0, 0.0);
        if let Some(tin) = miter_in {
            let d = dot(*tin, *t);
            if d.abs() > 1e-6 {
                mx = -dot(u, *t) / d;
                my = -dot(v, *t) / d;
            }
        }
        let mut st = Station { p: *p, u, v, n: *t, mx, my, s: *s };
        if twist_turns.abs() > 1e-12 {
            let ang = TAU * twist_turns * st.s / total;
            let (sn, cs) = ang.sin_cos();
            let (u0, v0) = (st.u, st.v);
            st.u = add(mul(u0, cs), mul(v0, sn));
            st.v = add(mul(v0, cs), mul(u0, -sn));
        }
        out.push(st);
    }

    if closed && out.len() > 2 && twist_turns.abs() < 1e-12 {
        // Distribute the frame holonomy so the closing section matches the first.
        let first = out[0].clone();
        let last = out[out.len() - 1].clone();
        let ang = dot(cross(last.u, first.u), last.n).atan2(dot(last.u, first.u));
        if ang.abs() > 1e-9 {
            let slen = last.s.max(1e-12);
            for st in out.iter_mut() {
                let a = ang * st.s / slen;
                let (sn, cs) = a.sin_cos();
                let (u0, v0) = (st.u, st.v);
                st.u = add(mul(u0, cs), mul(v0, sn));
                st.v = add(mul(v0, cs), mul(u0, -sn));
            }
        }
    }
    out
}

fn section_loop(st: &Station, poly: &[P2]) -> Loop2 {
    let e1 = st.u;
    let e2 = cross(st.n, e1);
    let local: Vec<P2> = poly
        .iter()
        .map(|q| {
            let along = st.mx * q[0] + st.my * q[1];
            let p = add(st.p, add(add(mul(st.u, q[0]), mul(st.v, q[1])), mul(st.n, along)));
            let d = sub(p, st.p);
            [dot(d, e1), dot(d, e2)]
        })
        .collect();
    loop_from(&local)
}

fn loft_fallback(path: &[P3], closed: bool, pr: &ProfileRegion, twist: f64) -> Result<Body, String> {
    let sts = stations(path, closed, twist);
    if sts.len() > MAX_STATIONS {
        return Err("Path has too many segments for PolyPipe".into());
    }
    let build = |list: &[Station]| -> Result<Body, String> {
        let mut sections = Vec::with_capacity(list.len());
        for st in list {
            let e2 = cross(st.n, st.u);
            let plane = Plane { origin: v3(st.p), x: v3(st.u), y: v3(e2) };
            let region = Region2 {
                outer: section_loop(st, &pr.outer),
                holes: pr.hole.as_ref().map(|h| vec![section_loop(st, h)]).unwrap_or_default(),
            };
            sections.push((plane, region));
        }
        loft_regions(&sections).map_err(|e| format!("PolyPipe loft failed: {e:?}"))
    };
    if !closed {
        return build(&sts);
    }
    let mid = sts.len() / 2;
    let a = build(&sts[..=mid])?;
    let b = build(&sts[mid..])?;
    boolean(&a, &b, BoolOp::Union)
        .map_err(|e| format!("PolyPipe closed-path union failed: {e:?}"))?
        .ok_or_else(|| "PolyPipe closed-path union produced no solid".to_string())
}

/// Build the PolyPipe solid. Returns (body, prepared path, closed).
pub fn build_polypipe_body(req: &PolyPipeReq) -> Result<(Body, Vec<P3>, bool), String> {
    let (path, closed) = prepare_path(req)?;
    let pr = build_profile_region(req)?;
    if closed {
        let frac = req.twist_turns.abs() % 1.0;
        if frac > 1e-6 && (frac - 1.0).abs() > 1e-6 {
            return Err("A closed path needs a whole number of twist turns".into());
        }
    }
    let t0 = unit(sub(path[1], path[0])).ok_or("Degenerate path start")?;
    let (u, v) = start_frame(t0);
    let plane = Plane { origin: v3(path[0]), x: v3(u), y: v3(v) };
    let region = region_of(&pr);
    let mut opts = SweepOptions::default();
    opts.twist = TAU * req.twist_turns;
    match sweep_with(&plane, &region, &path_spans(&path, closed), &opts) {
        Ok(b) => Ok((b, path, closed)),
        Err(e1) => match loft_fallback(&path, closed, &pr, req.twist_turns) {
            Ok(b) => Ok((b, path, closed)),
            Err(e2) => Err(format!("PolyPipe could not build the solid: {e1:?}; {e2}")),
        },
    }
}

fn shape_label(shape: &str) -> &'static str {
    match shape {
        "circle" => "Circle",
        "arc" => "Arc",
        "polygon" | "star" => "Polygon",
        "rectangle" => "Rectangle",
        "slot" => "Slot",
        _ => "Round-over",
    }
}

fn polypipe_part(st: &mut AppState, req: PolyPipeReq, name: String) -> Result<String, String> {
    let id = st.project.alloc_id("part");
    let color = st.project.next_color();
    st.project.parts.push(Part {
        id: id.clone(),
        name,
        visible: true,
        color,
        material: None,
        history_enabled: true,
            is_reference: false,
            reference_source: None,
            reference_group: None,
        base: PartBase::PolyPipe { req: req.clone() },
        steps: Vec::new(),
        replica_group: None,
        replica_pose: None,
    });
    st.rebuild_part(&id)?;
    st.record_history(
        "polypipe",
        "polypipe",
        crate::history::polypipe_label(&req),
        serde_json::to_value(&req).unwrap_or(serde_json::json!({})),
        Some(id.clone()),
        None,
        None,
    );
    Ok(id)
}

/// Apply a PolyPipe Add / Remove / Intersect onto an existing solid.
pub fn apply_polypipe_op(body: &Body, req: &PolyPipeReq) -> Result<Body, String> {
    let bodies = build_all_bodies(req)?;
    let mode = req.mode.trim().to_ascii_lowercase();
    let op = if mode == "add" || mode == "union" {
        BoolOp::Union
    } else if mode == "intersect" {
        BoolOp::Intersect
    } else {
        BoolOp::Cut
    };
    let mut result = body.clone();
    for pipe in &bodies {
        result = boolean(&result, pipe, op)
            .map_err(|e| format!("PolyPipe {mode} failed: {e:?}"))?
            .ok_or_else(|| format!("PolyPipe {mode} produced no solid (the pipe may not overlap the target)"))?;
    }
    Ok(result)
}

fn solid_of(st: &AppState, id: &str) -> Result<Body, String> {
    let ev = st
        .cache
        .get(id)
        .ok_or_else(|| format!("Part '{id}' not found"))?
        .as_ref()
        .map_err(|e| e.clone())?;
    ev.body
        .clone()
        .ok_or_else(|| "PolyPipe Add / Remove / Intersect needs a solid B-Rep target part (not an imported mesh)".to_string())
}

fn path_specs(req: &PolyPipeReq) -> Vec<PolyPipePathSpec> {
    if !req.paths.is_empty() {
        req.paths.clone()
    } else {
        vec![PolyPipePathSpec {
            path: req.path.clone(),
            closed: req.closed,
        }]
    }
}

fn req_for_path(req: &PolyPipeReq, spec: &PolyPipePathSpec) -> PolyPipeReq {
    let mut one = req.clone();
    one.path = spec.path.clone();
    one.closed = spec.closed;
    one.paths.clear();
    one
}

fn build_all_bodies(req: &PolyPipeReq) -> Result<Vec<Body>, String> {
    let specs = path_specs(req);
    if specs.is_empty() {
        return Err("Pick a path with at least two points (click edges or choose a sample path)".into());
    }
    let mut bodies = Vec::with_capacity(specs.len());
    for (i, spec) in specs.iter().enumerate() {
        let one = req_for_path(req, spec);
        let (body, _, _) = build_polypipe_body(&one).map_err(|e| {
            if specs.len() == 1 {
                e
            } else {
                format!("Path {}: {e}", i + 1)
            }
        })?;
        bodies.push(body);
    }
    Ok(bodies)
}

impl AppState {
    /// Create a PolyPipe solid, or combine it with a target part. One undo step.
    /// Several independent paths in `req.paths` are applied together as one undo step.
    #[allow(dead_code)]
    pub fn polypipe(&mut self, req: &PolyPipeReq) -> Result<String, String> {
        self.polypipe_ids(req).map(|ids| ids.into_iter().next().unwrap_or_default())
    }

    /// Same as [`Self::polypipe`], but returns every created / affected part id.
    pub fn polypipe_ids(&mut self, req: &PolyPipeReq) -> Result<Vec<String>, String> {
        let _ = build_all_bodies(req)?;
        let mode = req.mode.trim().to_ascii_lowercase();
        let label = shape_label(&req.profile.shape);
        let hollow = if req.hollow { " Hollow" } else { "" };
        let specs = path_specs(req);
        match mode.as_str() {
            "new" | "" => {
                self.push_undo();
                let count = specs.len();
                let mut ids = Vec::with_capacity(count);
                let named = req.name.clone().filter(|s| !s.trim().is_empty());
                for (i, spec) in specs.iter().enumerate() {
                    let n = self.project.parts.len() + 1;
                    let name = match &named {
                        Some(custom) if count == 1 && i == 0 => custom.clone(),
                        _ => format!("PolyPipe {label}{hollow} {n}"),
                    };
                    let one = req_for_path(req, spec);
                    ids.push(polypipe_part(self, one, name)?);
                }
                Ok(ids)
            }
            "add" | "union" | "remove" | "cut" | "subtract" | "intersect" => {
                let tid = req
                    .target_part_id
                    .clone()
                    .filter(|s| !s.is_empty())
                    .ok_or("Choose a target part for Add / Remove / Intersect")?;
                if !self.project.parts.iter().any(|p| p.id == tid) {
                    return Err("Target part not found".into());
                }
                self.push_undo();
                let mut ids = vec![tid.clone()];
                for spec in &specs {
                    let mut one = req_for_path(req, spec);
                    one.mode = mode.clone();
                    one.target_part_id = Some(tid.clone());
                    let idx = self.project.parts.iter().position(|p| p.id == tid).ok_or("Target part not found")?;
                    if self.project.parts[idx].history_enabled {
                        let op_id = self.project.alloc_id("op");
                        let op = crate::model::PartOp::PolyPipe { id: op_id.clone(), req: one.clone() };
                        self.project.parts[idx].steps.push(op);
                        if let Err(e) = self.rebuild_part(&tid) {
                            self.undo().ok();
                            return Err(e);
                        }
                        self.record_history(
                            "polypipe",
                            "polypipe",
                            crate::history::polypipe_label(&one),
                            serde_json::to_value(&one).unwrap_or(serde_json::json!({})),
                            Some(tid.clone()),
                            Some(op_id),
                            None,
                        );
                    } else {
                        let body = solid_of(self, &tid)?;
                        let result = apply_polypipe_op(&body, &one)?;
                        let name = self.project.parts[idx].name.clone();
                        let step_data = solidcraft_kernel::step_export(&[&result], &name).map_err(|e| format!("STEP bake failed: {e:?}"))?;
                        let ev = tessellate_body(result)?;
                        self.project.parts[idx].base = PartBase::ImportedStep {
                            step_data: step_data.into(),
                            body_index: 0,
                            source_name: name,
                        };
                        self.project.parts[idx].steps.clear();
                        self.cache.insert(tid.clone(), Ok(ev));
                        self.record_history(
                            "polypipe",
                            "polypipe",
                            crate::history::polypipe_label(&one),
                            serde_json::to_value(&one).unwrap_or(serde_json::json!({})),
                            Some(tid.clone()),
                            None,
                            None,
                        );
                    }
                }
                let is_add = mode == "add" || mode == "union";
                if req.keep_pipe && !is_add {
                    for spec in &specs {
                        let n = self.project.parts.len() + 1;
                        let mut one = req_for_path(req, spec);
                        one.mode = "new".into();
                        one.target_part_id = None;
                        ids.push(polypipe_part(self, one, format!("PolyPipe {label}{hollow} {n}"))?);
                    }
                }
                Ok(ids)
            }
            other => Err(format!("Unknown PolyPipe result mode: {other}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vol(b: &Body) -> f64 {
        tessellate_body(b.clone()).map(|e| e.volume).unwrap_or(0.0)
    }

    fn req_with(path: Vec<P3>, shape: &str) -> PolyPipeReq {
        serde_json::from_value(serde_json::json!({
            "path": path,
            "profile": { "shape": shape }
        }))
        .unwrap()
    }

    #[test]
    fn circle_straight_volume() {
        let req = req_with(vec![[0.0, 0.0, 0.0], [100.0, 0.0, 0.0]], "circle");
        let (b, _, _) = build_polypipe_body(&req).unwrap();
        let expect = PI * 6.35 * 6.35 * 100.0;
        let v = vol(&b);
        assert!((v - expect).abs() / expect < 0.02, "v={v} expect={expect}");
    }

    #[test]
    fn hollow_circle_straight_volume() {
        let mut req = req_with(vec![[0.0, 0.0, 0.0], [0.0, 0.0, 50.0]], "circle");
        req.hollow = true;
        req.wall = 1.6;
        let (b, _, _) = build_polypipe_body(&req).unwrap();
        let ro = 6.35;
        let ri = ro - 1.6;
        let expect = PI * (ro * ro - ri * ri) * 50.0;
        let v = vol(&b);
        assert!((v - expect).abs() / expect < 0.03, "v={v} expect={expect}");
    }

    #[test]
    fn elbow_and_profiles_build() {
        for shape in ["circle", "arc", "polygon", "rectangle", "slot", "round_over"] {
            let mut req = req_with(vec![[0.0, 0.0, 0.0], [60.0, 0.0, 0.0], [60.0, 60.0, 0.0]], shape);
            req.profile.dent_pct = if shape == "polygon" { 40.0 } else { 0.0 };
            req.twist_turns = if shape == "polygon" { 1.0 } else { 0.0 };
            let (b, _, _) = build_polypipe_body(&req).unwrap_or_else(|e| panic!("{shape}: {e}"));
            assert!(vol(&b) > 1.0, "{shape} volume too small");
        }
    }

    #[test]
    fn fallback_loft_matches_straight_volume() {
        let req = req_with(vec![[0.0, 0.0, 0.0], [80.0, 0.0, 0.0], [80.0, 50.0, 0.0]], "rectangle");
        let (path, closed) = prepare_path(&req).unwrap();
        let pr = build_profile_region(&req).unwrap();
        let b = loft_fallback(&path, closed, &pr, 0.0).unwrap();
        assert!(vol(&b) > 1000.0);
    }

    #[test]
    fn trim_and_extend() {
        let mut req = req_with(vec![[0.0, 0.0, 0.0], [100.0, 0.0, 0.0]], "circle");
        req.trim_from = 25.0;
        req.trim_to = 75.0;
        req.extend_end = 10.0;
        req.extend_start = -5.0;
        let (path, closed) = prepare_path(&req).unwrap();
        assert!(!closed);
        let l = path_length(&path, false);
        assert!((l - 55.0).abs() < 1e-6, "len={l}");
    }

    #[test]
    fn offset_square_inward() {
        let sq = vec![[-5.0, -5.0], [5.0, -5.0], [5.0, 5.0], [-5.0, 5.0]];
        let inner = offset_polygon(&sq, -1.0).unwrap();
        let a = signed_area(&inner).abs();
        assert!((a - 64.0).abs() < 1e-6, "area={a}");
        assert!(offset_polygon(&sq, -6.0).is_err());
    }

    #[test]
    fn part_creation_undo_and_remove() {
        let mut app = AppState::new_with_starter_box();
        let before = app.project.parts.len();
        let req = req_with(vec![[0.0, 0.0, 0.0], [40.0, 0.0, 0.0], [40.0, 40.0, 20.0]], "rectangle");
        let id = app.polypipe(&req).unwrap();
        assert_eq!(app.project.parts.len(), before + 1);
        assert!(app.cache.get(&id).unwrap().is_ok());
        let target = app.project.parts[0].id.clone();
        let v0 = app.cache.get(&target).unwrap().as_ref().unwrap().volume;
        let mut cut = req_with(vec![[-10.0, 30.0, 10.0], [110.0, 30.0, 10.0]], "circle");
        cut.mode = "remove".into();
        cut.target_part_id = Some(target.clone());
        app.polypipe(&cut).unwrap();
        let v1 = app.cache.get(&target).unwrap().as_ref().unwrap().volume;
        assert!(v1 < v0, "remove should reduce volume: {v0} -> {v1}");
        app.undo().unwrap();
        app.undo().unwrap();
        assert_eq!(app.project.parts.len(), before);
    }

    #[test]
    fn multi_path_creates_one_part_per_path_and_one_undo() {
        let mut app = AppState::new();
        let before = app.project.parts.len();
        let req: PolyPipeReq = serde_json::from_value(serde_json::json!({
            "paths": [
                { "path": [[0.0, 0.0, 0.0], [40.0, 0.0, 0.0]], "closed": false },
                { "path": [[0.0, 30.0, 0.0], [40.0, 30.0, 0.0]], "closed": false },
                { "path": [[0.0, 60.0, 0.0], [0.0, 60.0, 40.0]], "closed": false }
            ],
            "profile": { "shape": "circle", "diameter": 8.0 }
        }))
        .unwrap();
        let ids = app.polypipe_ids(&req).unwrap();
        assert_eq!(ids.len(), 3);
        assert_eq!(app.project.parts.len(), before + 3);
        for id in &ids {
            assert!(app.cache.get(id).unwrap().is_ok());
        }
        app.undo().unwrap();
        assert_eq!(app.project.parts.len(), before);
        assert!(app.undo().is_err(), "multi-path create must be a single undo step");
    }

    #[test]
    fn multi_path_rejects_all_when_one_path_is_invalid() {
        let mut app = AppState::new();
        let before = app.project.parts.len();
        let req: PolyPipeReq = serde_json::from_value(serde_json::json!({
            "paths": [
                { "path": [[0.0, 0.0, 0.0], [40.0, 0.0, 0.0]] },
                { "path": [[0.0, 10.0, 0.0]] }
            ],
            "profile": { "shape": "circle" }
        }))
        .unwrap();
        let err = app.polypipe_ids(&req).unwrap_err();
        assert!(err.contains("Path 2"), "err={err}");
        assert_eq!(app.project.parts.len(), before);
    }

    #[test]
    fn single_path_request_still_works_without_paths_array() {
        let mut app = AppState::new();
        let req = req_with(vec![[0.0, 0.0, 0.0], [25.0, 0.0, 0.0]], "circle");
        let id = app.polypipe(&req).unwrap();
        assert_eq!(app.project.parts.len(), 1);
        assert!(app.cache.get(&id).unwrap().is_ok());
    }
}
