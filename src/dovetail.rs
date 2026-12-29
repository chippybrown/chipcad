//! Interlocking dovetail joinery: through, half-blind, and sliding.
//! Both boards are cut. CNC-realistic mode defaults to Chip's 14° / 1/2" dovetail bit
//! after a 1/4" end-mill clearing pass.

use crate::joinery::JoineryTool;
use crate::model::{ProfileSeg, SketchShape};

pub const HAND_ANGLE_DEG: f64 = 9.462322208025617; // atan(1/6)
pub const CNC_ANGLE_DEG: f64 = 14.0;
pub const CNC_BIT_DIA_MM: f64 = 12.7; // 1/2"
pub const CNC_BIT_ALT_DIA_MM: f64 = 13.49375; // 17/32"

pub fn cnc_dovetail_bit_choices() -> [f64; 2] {
    [CNC_BIT_DIA_MM, CNC_BIT_ALT_DIA_MM]
}
pub const CNC_ROUGH_BIT_DIA_MM: f64 = 6.35; // 1/4" end mill
pub const CNC_CUT_DEPTH_MM: f64 = 12.7; // 1/2" dovetail-bit cut depth

const EPS: f64 = 0.05;
const TOL: f64 = 0.2;

#[derive(Clone, Debug)]
pub struct DovetailOpts {
    pub variant: String,
    pub angle_deg: f64,
    pub angle_spec: String,
    pub count: usize,
    pub spacing: f64,
    pub half_pins: bool,
    pub cnc: bool,
    pub bit_diameter: f64,
    pub rough_bit_diameter: f64,
    pub cutter_radius: f64,
}

impl Default for DovetailOpts {
    fn default() -> Self {
        Self {
            variant: "through".into(),
            angle_deg: 0.0,
            angle_spec: String::new(),
            count: 4,
            spacing: 0.0,
            half_pins: true,
            cnc: false,
            bit_diameter: 0.0,
            rough_bit_diameter: CNC_ROUGH_BIT_DIA_MM,
            cutter_radius: 0.0,
        }
    }
}

impl DovetailOpts {
    pub fn resolved_angle_deg(&self) -> Result<f64, String> {
        if !self.angle_spec.trim().is_empty() {
            return parse_dovetail_angle(&self.angle_spec);
        }
        if self.angle_deg > 0.0 {
            return Ok(self.angle_deg);
        }
        Ok(if self.cnc { CNC_ANGLE_DEG } else { HAND_ANGLE_DEG })
    }

    pub fn resolved_bit_dia(&self, fallback: f64) -> f64 {
        if self.bit_diameter > 0.0 {
            self.bit_diameter
        } else if self.cnc {
            CNC_BIT_DIA_MM
        } else if fallback > 0.0 {
            fallback
        } else {
            CNC_ROUGH_BIT_DIA_MM
        }
    }

    pub fn resolved_cutter_radius(&self, bit_dia: f64) -> f64 {
        if self.cutter_radius > 0.0 {
            self.cutter_radius
        } else if self.cnc {
            bit_dia * 0.5
        } else {
            0.0
        }
    }
}

pub fn parse_dovetail_angle(spec: &str) -> Result<f64, String> {
    let s = spec.trim().to_ascii_lowercase().replace('°', "").replace("deg", "");
    if let Some((a, b)) = s.split_once(':') {
        let rise: f64 = a.trim().parse().map_err(|_| format!("Bad dovetail slope '{spec}'"))?;
        let run: f64 = b.trim().parse().map_err(|_| format!("Bad dovetail slope '{spec}'"))?;
        if !(rise > 0.0 && run > 0.0) {
            return Err("Dovetail slope must be positive, e.g. 1:6 or 1:8".into());
        }
        return Ok((rise / run).atan().to_degrees());
    }
    let deg: f64 = s.trim().parse().map_err(|_| format!("Bad dovetail angle '{spec}'"))?;
    if !(deg > 1.0 && deg < 30.0) {
        return Err("Dovetail angle must be between 1° and 30°".into());
    }
    Ok(deg)
}

#[derive(Clone, Copy)]
pub struct BoardBox {
    pub min: [f64; 3],
    pub max: [f64; 3],
}
impl BoardBox {
    fn size(&self, i: usize) -> f64 { self.max[i] - self.min[i] }
}

pub struct DovetailPlan {
    pub host_tools: Vec<JoineryTool>,
    pub mating_tools: Vec<JoineryTool>,
    pub contact_axis: usize,
    pub label: String,
}

fn thin_axis(b: &BoardBox) -> usize {
    (0..3).min_by(|&i, &j| b.size(i).total_cmp(&b.size(j))).unwrap()
}

fn unit(axis: usize, sign: f64) -> [f64; 3] {
    let mut v = [0.0; 3];
    v[axis] = sign;
    v
}

fn mk_box(cut: bool, ranges: [(f64, f64); 3]) -> JoineryTool {
    JoineryTool {
        shape: "box".into(),
        cut,
        a: [ranges[0].0, ranges[1].0, ranges[2].0],
        b: [ranges[0].1, ranges[1].1, ranges[2].1],
        ..JoineryTool::default()
    }
}

fn mk_prism(
    cut: bool,
    u_ax: usize,
    v_ax: usize,
    n_ax: usize,
    n0: f64,
    n1: f64,
    points: Vec<[f64; 2]>,
    radius: f64,
) -> Result<JoineryTool, String> {
    let mut origin = [0.0; 3];
    origin[n_ax] = n0.min(n1) - EPS;
    let dist = (n1 - n0).abs() + 2.0 * EPS;
    let _ = radius;
    Ok(JoineryTool {
        shape: "prism".into(),
        cut,
        a: origin,
        b: unit(n_ax, 1.0),
        points,
        profile: Vec::new(),
        plane_origin: Some(origin),
        u_axis: Some(unit(u_ax, 1.0)),
        v_axis: Some(unit(v_ax, 1.0)),
        normal: Some(unit(n_ax, 1.0)),
        distance: dist,
        ..JoineryTool::default()
    })
}

fn signed_area(pts: &[[f64; 2]]) -> f64 {
    let mut a = 0.0;
    for i in 0..pts.len() {
        let p = pts[i];
        let q = pts[(i + 1) % pts.len()];
        a += p[0] * q[1] - q[0] * p[1];
    }
    a * 0.5
}

fn ensure_ccw(mut pts: Vec<[f64; 2]>) -> Vec<[f64; 2]> {
    if signed_area(&pts) < 0.0 {
        pts.reverse();
    }
    pts
}

fn fillet_polygon_points(points: &[[f64; 2]], radius: f64) -> Result<Vec<[f64; 2]>, String> {
    let segs = fillet_polygon(points, radius)?;
    let mut out = Vec::new();
    for seg in segs {
        match seg {
            ProfileSeg::Line { a, b } => {
                if out.last().copied() != Some(a) {
                    out.push(a);
                }
                out.push(b);
            }
            ProfileSeg::Arc { center, radius, start, sweep } => {
                let steps = ((sweep.abs() / 0.35).ceil() as usize).clamp(3, 10);
                for i in 0..=steps {
                    let t = start + sweep * (i as f64) / (steps as f64);
                    let p = [center[0] + radius * t.cos(), center[1] + radius * t.sin()];
                    if out.last().map(|q| (q[0] - p[0]).hypot(q[1] - p[1]) > 1e-4).unwrap_or(true) {
                        out.push(p);
                    }
                }
            }
            ProfileSeg::Cubic { .. } => {}
        }
    }
    if out.len() >= 2 && (out[0][0] - out[out.len() - 1][0]).hypot(out[0][1] - out[out.len() - 1][1]) < 1e-4 {
        out.pop();
    }
    if out.len() < 3 {
        return Err("Dovetail fillet produced too few points".into());
    }
    Ok(out)
}

fn fillet_polygon(points: &[[f64; 2]], radius: f64) -> Result<Vec<ProfileSeg>, String> {
    let pts = ensure_ccw(points.to_vec());
    let n = pts.len();
    if n < 3 {
        return Err("Dovetail profile needs at least 3 points".into());
    }
    let mut segs = Vec::new();
    let mut starts = Vec::with_capacity(n);
    let mut ends = Vec::with_capacity(n);
    let mut centers = Vec::with_capacity(n);
    let mut radii = Vec::with_capacity(n);
    for i in 0..n {
        let prev = pts[(i + n - 1) % n];
        let cur = pts[i];
        let next = pts[(i + 1) % n];
        let mut e1 = [cur[0] - prev[0], cur[1] - prev[1]];
        let mut e2 = [next[0] - cur[0], next[1] - cur[1]];
        let l1 = (e1[0] * e1[0] + e1[1] * e1[1]).sqrt();
        let l2 = (e2[0] * e2[0] + e2[1] * e2[1]).sqrt();
        if l1 < 1e-6 || l2 < 1e-6 {
            return Err("Degenerate dovetail profile edge".into());
        }
        e1[0] /= l1; e1[1] /= l1;
        e2[0] /= l2; e2[1] /= l2;
        let cross = e1[0] * e2[1] - e1[1] * e2[0];
        let r = radius.min(0.35 * l1).min(0.35 * l2);
        if r < 0.05 || cross <= 1e-6 {
            starts.push(cur);
            ends.push(cur);
            centers.push(cur);
            radii.push(0.0);
            continue;
        }
        let start = [cur[0] - e1[0] * r, cur[1] - e1[1] * r];
        let end = [cur[0] + e2[0] * r, cur[1] + e2[1] * r];
        // Left normal of incoming edge for a CCW polygon points inward.
        let n1 = [-e1[1], e1[0]];
        let center = [start[0] + n1[0] * r, start[1] + n1[1] * r];
        starts.push(start);
        ends.push(end);
        centers.push(center);
        radii.push(r);
    }
    for i in 0..n {
        let a = ends[i];
        let b = starts[(i + 1) % n];
        if radii[i] > 0.0 {
            let c = centers[i];
            let start_ang = (starts[i][1] - c[1]).atan2(starts[i][0] - c[0]);
            let end_ang = (ends[i][1] - c[1]).atan2(ends[i][0] - c[0]);
            let mut sweep = end_ang - start_ang;
            while sweep <= 0.0 { sweep += std::f64::consts::TAU; }
            while sweep > std::f64::consts::TAU { sweep -= std::f64::consts::TAU; }
            segs.push(ProfileSeg::Arc { center: c, radius: radii[i], start: start_ang, sweep });
        }
        if (a[0] - b[0]).hypot(a[1] - b[1]) > 1e-6 {
            segs.push(ProfileSeg::Line { a, b });
        }
    }
    if segs.is_empty() {
        return Err("Dovetail fillet produced an empty profile".into());
    }
    Ok(segs)
}

struct Layout {
    tails: Vec<(f64, f64)>,
    pins: Vec<(f64, f64, bool, bool)>, // z0, z1, open_min, open_max
}

fn layout_joint(s0: f64, s1: f64, opts: &DovetailOpts, flare: f64, min_open: f64) -> Result<Layout, String> {
    let span = s1 - s0;
    let n = opts.count.clamp(1, 16);
    let (half_w, tail_w, pin_w) = if opts.spacing > 1.0 {
        let pitch = opts.spacing;
        let tail_w = (pitch * 0.62).max(min_open);
        let pin_w = (pitch - tail_w).max(min_open * 0.55);
        let half = if opts.half_pins { pin_w } else { pin_w };
        (half, tail_w, pin_w)
    } else if opts.half_pins {
        let units = 0.5 + n as f64 + (n.saturating_sub(1) as f64) * 0.5 + 0.5;
        let u = span / units;
        (0.5 * u, u, 0.5 * u)
    } else {
        let units = 1.0 + n as f64 + (n.saturating_sub(1) as f64) + 1.0;
        let u = span / units;
        (u, u, u)
    };
    if tail_w < min_open {
        return Err(format!(
            "Tail sockets would be narrower than the {:.2} mm cutter opening; reduce the tail count or use a smaller bit",
            min_open
        ));
    }
    if pin_w - 2.0 * flare < 0.8 {
        return Err("Dovetail angle is too steep for this pin width".into());
    }
    let needed = if opts.half_pins {
        2.0 * half_w + n as f64 * tail_w + (n.saturating_sub(1) as f64) * pin_w
    } else {
        2.0 * pin_w + n as f64 * tail_w + (n.saturating_sub(1) as f64) * pin_w
    };
    if needed > span + 0.2 {
        return Err("Tail count and spacing do not fit on this joint".into());
    }
    let extra = (span - needed).max(0.0);
    let gap = extra / (2 * n) as f64;
    let mut z = s0;
    let mut tails = Vec::new();
    let mut pins = Vec::new();
    let end_w = if opts.half_pins { half_w } else { pin_w };
    pins.push((z, z + end_w + gap, true, false));
    z += end_w + gap;
    for i in 0..n {
        tails.push((z, z + tail_w));
        z += tail_w;
        if i + 1 < n {
            pins.push((z + gap, z + gap + pin_w, false, false));
            z += pin_w + 2.0 * gap;
        }
    }
    pins.push((z + gap, s1, false, true));
    Ok(Layout { tails, pins })
}

fn tail_polygon(depth_tip: f64, depth_base: f64, z0: f64, z1: f64, flare: f64, clr: f64) -> Vec<[f64; 2]> {
    ensure_ccw(vec![
        [depth_tip, z0 - flare - clr],
        [depth_base, z0 - clr],
        [depth_base, z1 + clr],
        [depth_tip, z1 + flare + clr],
    ])
}

fn pin_polygon(
    tip: f64,
    base: f64,
    z0: f64,
    z1: f64,
    flare: f64,
    clr: f64,
    open_min: bool,
    open_max: bool,
) -> Vec<[f64; 2]> {
    let tip0 = if open_min { z0 } else { z0 + flare };
    let tip1 = if open_max { z1 } else { z1 - flare };
    ensure_ccw(vec![
        [tip, tip0 - clr],
        [base, z0 - clr],
        [base, z1 + clr],
        [tip, tip1 + clr],
    ])
}

fn corner_relief(
    u_ax: usize,
    v_ax: usize,
    n_ax: usize,
    n0: f64,
    n1: f64,
    poly: &[[f64; 2]],
    radius: f64,
    show: f64,
    inner: f64,
) -> Vec<JoineryTool> {
    let mut out = Vec::new();
    if radius <= 0.05 {
        return out;
    }
    // 14° / 1/2" dovetail bit neck is about 1/4", so the finished inside radius is the neck radius.
    let neck_r = ((CNC_BIT_DIA_MM - 2.0 * CNC_CUT_DEPTH_MM * CNC_ANGLE_DEG.to_radians().tan()) * 0.5).max(1.6);
    let r = radius.min(neck_r).max(0.4);
    for p in poly {
        let on_show = (p[0] - show).abs() < 0.2;
        let on_inner = (p[0] - inner).abs() < 0.2;
        if on_show || !on_inner && (p[0] - show).abs() > (inner - show).abs() + 0.2 {
            // Keep relief on the closed shoulder corners; open tip corners are already free.
            if on_show {
                continue;
            }
        }
        if !on_inner {
            continue;
        }
        let mut base = [0.0; 3];
        base[u_ax] = p[0];
        base[v_ax] = p[1];
        base[n_ax] = n0.min(n1) - EPS;
        out.push(JoineryTool {
            shape: "cyl".into(),
            cut: true,
            a: base,
            b: unit(n_ax, 1.0),
            radius: r,
            height: (n1 - n0).abs() + 2.0 * EPS,
            ..JoineryTool::default()
        });
    }
    out
}

fn sliding_slot_polygon(surface: f64, bottom: f64, open_half: f64, bottom_half: f64, mid: f64, clr: f64) -> Vec<[f64; 2]> {
    ensure_ccw(vec![
        [surface, mid - open_half - clr],
        [bottom, mid - bottom_half - clr],
        [bottom, mid + bottom_half + clr],
        [surface, mid + open_half + clr],
    ])
}

pub fn plan_dovetail(
    host: BoardBox,
    mating: BoardBox,
    glue_clearance: f64,
    depth: f64,
    bit_diameter: f64,
    opts: &DovetailOpts,
) -> Result<DovetailPlan, String> {
    let variant = if opts.variant.is_empty() { "through" } else { opts.variant.as_str() };
    let clr = if glue_clearance.is_finite() { glue_clearance.clamp(0.0, 2.0) } else { 0.0 };
    let angle = opts.resolved_angle_deg()?;
    let bit = opts.resolved_bit_dia(bit_diameter);
    let radius = opts.resolved_cutter_radius(bit);
    if variant == "sliding" || variant == "sliding_dovetail" {
        return plan_sliding(host, mating, clr, depth, bit, radius, angle, opts);
    }
    plan_corner(host, mating, clr, depth, bit, radius, angle, opts, variant)
}

fn plan_corner(
    host: BoardBox,
    mating: BoardBox,
    clr: f64,
    depth: f64,
    bit: f64,
    radius: f64,
    angle: f64,
    opts: &DovetailOpts,
    variant: &str,
) -> Result<DovetailPlan, String> {
    let p_ax = thin_axis(&host);
    let t_ax = thin_axis(&mating);
    if p_ax == t_ax {
        return Err("Through and half-blind dovetails need two boards meeting at a corner (different thickness axes). Use Sliding for a T-joint.".into());
    }
    let s_ax = (0..3).find(|&i| i != p_ax && i != t_ax).unwrap();
    let s0 = host.min[s_ax].max(mating.min[s_ax]);
    let s1 = host.max[s_ax].min(mating.max[s_ax]);
    if s1 - s0 < 12.0 {
        return Err("Dovetail boards do not overlap enough along the joint".into());
    }
    let pin_thick = host.size(p_ax);
    let tail_thick = mating.size(t_ax);
    if pin_thick < 4.0 || tail_thick < 4.0 {
        return Err("Dovetail boards are too thin".into());
    }

    let tail_beyond_pos = mating.max[p_ax] > host.max[p_ax] + TOL;
    let tail_beyond_neg = mating.min[p_ax] < host.min[p_ax] - TOL;
    let pin_show_min = if tail_beyond_pos && !tail_beyond_neg {
        true
    } else if tail_beyond_neg && !tail_beyond_pos {
        false
    } else {
        mating.center_unused(p_ax) >= host.center_unused(p_ax)
    };
    let pin_beyond_pos = host.max[t_ax] > mating.max[t_ax] + TOL;
    let pin_beyond_neg = host.min[t_ax] < mating.min[t_ax] - TOL;
    let tail_show_min = if pin_beyond_pos && !pin_beyond_neg {
        true
    } else if pin_beyond_neg && !pin_beyond_pos {
        false
    } else {
        host.center_unused(t_ax) >= mating.center_unused(t_ax)
    };

    let pin_show = if pin_show_min { host.min[p_ax] } else { host.max[p_ax] };
    let pin_inner = if pin_show_min { host.max[p_ax] } else { host.min[p_ax] };
    let _tail_show = if tail_show_min { mating.min[t_ax] } else { mating.max[t_ax] };
    let _tail_inner = if tail_show_min { mating.max[t_ax] } else { mating.min[t_ax] };

    let half_blind = variant == "half_blind" || variant == "half-blind";
    let mut socket_depth = if half_blind {
        let d = if depth > 0.0 { depth } else if opts.cnc { CNC_CUT_DEPTH_MM } else { pin_thick * 0.66 };
        d.min(pin_thick - 1.2).max(3.0)
    } else {
        pin_thick
    };
    if opts.cnc && half_blind {
        socket_depth = socket_depth.min(CNC_CUT_DEPTH_MM.max(depth));
        socket_depth = socket_depth.min(pin_thick - 1.2).max(3.0);
    }
    let flare = socket_depth * angle.to_radians().tan();
    // Both boards share the pin-thickness profile, so the pin cheeks use the same flare.
    let pin_flare = flare;
    let min_open = if opts.cnc {
        let small = (bit - 2.0 * socket_depth * angle.to_radians().tan()).max(opts.rough_bit_diameter.max(CNC_ROUGH_BIT_DIA_MM));
        small + clr
    } else {
        3.0
    };
    let layout = layout_joint(s0, s1, opts, pin_flare.max(flare), min_open)?;

    let t0 = mating.min[t_ax].max(host.min[t_ax] - tail_thick);
    let t1 = mating.max[t_ax].min(host.max[t_ax] + tail_thick);
    let t_lo = mating.min[t_ax];
    let t_hi = mating.max[t_ax];
    let _ = (t0, t1);

    let mut host_tools = Vec::new();
    let mut mating_tools = Vec::new();

    // If the tail board stops at the pin board instead of overlapping it, grow a tail blank first.
    let covers_pin = mating.min[p_ax] <= host.min[p_ax] + TOL && mating.max[p_ax] >= host.max[p_ax] - TOL;
    if !covers_pin {
        let mut ranges = [(0.0, 0.0); 3];
        ranges[p_ax] = (host.min[p_ax], host.max[p_ax]);
        ranges[t_ax] = (t_lo, t_hi);
        ranges[s_ax] = (s0, s1);
        mating_tools.push(mk_box(false, ranges));
    }

    // Complementary sockets share one profile plane (pin thickness × joint length) and
    // are extruded through the tail-board thickness, so the tails and pins lock and mate.
    let (tail_tip, tail_base) = if half_blind {
        let tip = if pin_show_min { pin_inner - socket_depth } else { pin_inner + socket_depth };
        (tip, pin_inner)
    } else {
        (pin_show, pin_inner)
    };

    for &(z0, z1) in &layout.tails {
        let poly = tail_polygon(tail_tip, tail_base, z0, z1, flare, clr * 0.5);
        host_tools.push(mk_prism(true, p_ax, s_ax, t_ax, t_lo, t_hi, poly.clone(), radius)?);
        host_tools.extend(corner_relief(p_ax, s_ax, t_ax, t_lo, t_hi, &poly, radius, pin_show, pin_inner));
    }

    if half_blind {
        // Leave the show-face lap: remove tail-board stock that would poke through the lap.
        let mut ranges = [(0.0, 0.0); 3];
        if pin_show_min {
            ranges[p_ax] = (host.min[p_ax] - EPS, pin_inner - socket_depth);
        } else {
            ranges[p_ax] = (pin_inner + socket_depth, host.max[p_ax] + EPS);
        }
        ranges[t_ax] = (t_lo - EPS, t_hi + EPS);
        ranges[s_ax] = (s0 - EPS, s1 + EPS);
        mating_tools.push(mk_box(true, ranges));
    }

    for &(z0, z1, open_min, open_max) in &layout.pins {
        let poly = pin_polygon(tail_tip, tail_base, z0, z1, pin_flare, clr * 0.5, open_min, open_max);
        mating_tools.push(mk_prism(true, p_ax, s_ax, t_ax, t_lo, t_hi, poly.clone(), radius)?);
        mating_tools.extend(corner_relief(p_ax, s_ax, t_ax, t_lo, t_hi, &poly, radius, pin_show, pin_inner));
    }

    let n = opts.count.clamp(1, 16);
    let pins = if opts.half_pins { n + 1 } else { n + 1 };
    let kind = if half_blind { "Half-blind dovetail" } else { "Through dovetail" };
    let cnc = if opts.cnc {
        format!(", CNC  {angle:.1}°, bit Ø{bit:.2} mm, R{radius:.2} mm")
    } else {
        format!(", {angle:.2}°")
    };
    Ok(DovetailPlan {
        host_tools,
        mating_tools,
        contact_axis: p_ax,
        label: format!("{kind} ({pins} pins / {n} tails{cnc})"),
    })
}

impl BoardBox {
    fn center_unused(&self, i: usize) -> f64 { (self.min[i] + self.max[i]) * 0.5 }
}

fn plan_sliding(
    host: BoardBox,
    mating: BoardBox,
    clr: f64,
    depth: f64,
    bit: f64,
    radius: f64,
    angle: f64,
    opts: &DovetailOpts,
) -> Result<DovetailPlan, String> {
    // Host receives the slot. Depth is into the host along its thin axis when that is the contact,
    // otherwise along the smallest overlap.
    let mut k = thin_axis(&host);
    let ov = |i: usize| host.max[i].min(mating.max[i]) - host.min[i].max(mating.min[i]);
    if ov(k) > TOL && (0..3).any(|i| i != k && ov(i).abs() <= TOL) {
        if let Some(ax) = (0..3).find(|&i| ov(i).abs() <= TOL && (0..3).all(|j| j == i || ov(j) > TOL)) {
            k = ax;
        }
    } else if (0..3).all(|i| ov(i) > TOL) {
        k = (0..3).min_by(|&a, &b| ov(a).total_cmp(&ov(b))).unwrap();
    }
    let others: Vec<usize> = (0..3).filter(|&i| i != k).collect();
    let s = if mating.size(others[0]) >= mating.size(others[1]) { others[0] } else { others[1] };
    let t = if s == others[0] { others[1] } else { others[0] };
    let s0 = host.min[s].max(mating.min[s]);
    let s1 = host.max[s].min(mating.max[s]);
    if s1 - s0 < 8.0 {
        return Err("Sliding dovetail boards do not overlap along the slide".into());
    }
    let from_pos = mating.center_unused(k) >= host.center_unused(k);
    let face = if from_pos { host.max[k] } else { host.min[k] };
    let dir_in = if from_pos { -1.0 } else { 1.0 };
    let mut slot_depth = if depth > 0.0 { depth } else if opts.cnc { CNC_CUT_DEPTH_MM } else { 9.525 };
    slot_depth = slot_depth.min(host.size(k) - 1.0).max(3.0);
    if opts.cnc {
        slot_depth = slot_depth.min(CNC_CUT_DEPTH_MM.max(depth.min(host.size(k) - 1.0)));
    }
    let bottom = face + dir_in * slot_depth;
    let surface = face;
    let flare = slot_depth * angle.to_radians().tan();
    let bottom_half = if opts.cnc { (bit * 0.5).max(flare + 2.0) } else { (mating.size(t) * 0.35).max(4.0) + flare };
    let open_half = (bottom_half - flare).max(if opts.cnc { opts.rough_bit_diameter * 0.5 } else { 2.0 });
    if open_half * 2.0 >= mating.size(t) - 1.0 && mating.size(t) > 2.0 {
        // Tongue is cut from the mating board thickness; keep a shoulder.
    }
    let mid = mating.min[t].max(host.min[t]) * 0.5 + mating.max[t].min(host.max[t]) * 0.5;
    let mid = if (mating.max[t] - mating.min[t]) <= host.size(t) + TOL {
        (mating.min[t] + mating.max[t]) * 0.5
    } else {
        mid
    };

    let mut host_tools = Vec::new();
    let mut mating_tools = Vec::new();
    let slot = sliding_slot_polygon(surface - dir_in * EPS, bottom, open_half, bottom_half, mid, clr * 0.5);
    host_tools.push(mk_prism(true, k, t, s, s0, s1, slot, radius)?);

    // Build a tongue on the mating board: extend into the host if needed, then cut the shoulders.
    let already = if from_pos { face - mating.min[k] } else { mating.max[k] - face };
    if already < slot_depth - 1e-3 {
        let mut ranges = [(0.0, 0.0); 3];
        if from_pos {
            ranges[k] = (face - slot_depth, mating.min[k].min(face) + EPS);
        } else {
            ranges[k] = (mating.max[k].max(face) - EPS, face + slot_depth);
        }
        ranges[s] = (s0, s1);
        ranges[t] = (mid - bottom_half, mid + bottom_half);
        mating_tools.push(mk_box(false, ranges));
    }
    // Cut mating waste beside the tongue through the engaged depth.
    let tongue_tip = face + dir_in * slot_depth;
    let tongue_base = if already > TOL {
        if from_pos { mating.min[k] } else { mating.max[k] }
    } else {
        face
    };
    for side in [-1.0, 1.0] {
        let mut ranges = [(0.0, 0.0); 3];
        ranges[k] = (tongue_tip.min(tongue_base) - EPS, tongue_tip.max(tongue_base) + EPS);
        ranges[s] = (s0 - EPS, s1 + EPS);
        if side < 0.0 {
            ranges[t] = (mating.min[t] - EPS, mid - open_half + clr * 0.5);
        } else {
            ranges[t] = (mid + open_half - clr * 0.5, mating.max[t] + EPS);
        }
        if ranges[t].1 - ranges[t].0 > 0.2 {
            mating_tools.push(mk_box(true, ranges));
        }
    }
    // Shape the tongue flanks to the dovetail angle with prism cuts.
    for side in [-1.0, 1.0] {
        let open = mid + side * (open_half - clr * 0.5);
        let wide = mid + side * (bottom_half + clr * 0.5);
        let outer = mid + side * (mating.size(t) * 0.5 + bottom_half + 2.0);
        let poly = ensure_ccw(vec![
            [face, open],
            [tongue_tip, wide],
            [tongue_tip, outer],
            [face, outer],
        ]);
        mating_tools.push(mk_prism(true, k, t, s, s0, s1, poly, radius)?);
    }

    let cnc = if opts.cnc {
        format!(", CNC {angle:.1}°, bit Ø{bit:.2} mm, R{radius:.2} mm")
    } else {
        format!(", {angle:.2}°")
    };
    Ok(DovetailPlan {
        host_tools,
        mating_tools,
        contact_axis: k,
        label: format!("Sliding dovetail ({slot_depth:.2} mm deep{cnc})"),
    })
}

pub fn prism_body(tool: &JoineryTool) -> Result<solidcraft_kernel::Body, String> {
    let origin = tool.plane_origin.unwrap_or(tool.a);
    let u = tool.u_axis.unwrap_or([1.0, 0.0, 0.0]);
    let v = tool.v_axis.unwrap_or([0.0, 1.0, 0.0]);
    let n = tool.normal.unwrap_or([0.0, 0.0, 1.0]);
    if tool.distance.abs() < 1e-4 {
        return Err("Dovetail prism distance must be non-zero".into());
    }
    let shape = if !tool.profile.is_empty() {
        SketchShape::Profile { segments: tool.profile.clone() }
    } else if tool.points.len() >= 3 {
        SketchShape::Polygon { points: tool.points.clone() }
    } else {
        return Err("Dovetail prism needs a polygon or profile".into());
    };
    crate::model::build_sketch_body(&shape, origin, u, v, n, 0.0, tool.distance)
}
