//! Sketch Check and Heal: find open ends, hairline gaps, duplicates, overlaps,
//! and zero-length edges, then close small gaps, merge duplicates, and join
//! collinear pieces. Written for ChipCAD sketches and imported DXF/SVG loops.

use serde::{Deserialize, Serialize};

/// Default heal gap: 0.01 inch, stored internally in millimetres.
pub const DEFAULT_TOLERANCE_MM: f64 = 0.254;

const COINCIDE_MM: f64 = 1.0e-4;
const ZERO_LEN_MM: f64 = 1.0e-6;
const COLLINEAR_SIN: f64 = 1.0e-3;
const HAIRLINE_FLOOR_MM: f64 = 1.0;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
pub struct Seg2 {
    pub a: [f64; 2],
    pub b: [f64; 2],
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CheckIssue {
    pub kind: String,
    pub points: Vec<[f64; 2]>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CheckReport {
    pub issues: Vec<CheckIssue>,
    pub closed_regions: Vec<Vec<[f64; 2]>>,
    pub open_endpoints: usize,
    pub hairline_gaps: usize,
    pub duplicates: usize,
    pub overlaps: usize,
    pub zero_length: usize,
    pub problem_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct HealSketch {
    pub points: Vec<[f64; 2]>,
    pub closed: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct HealReport {
    pub segments: Vec<Seg2>,
    pub sketches: Vec<HealSketch>,
    pub closed_gaps: usize,
    pub removed_duplicates: usize,
    pub joined_collinear: usize,
    pub removed_zero_length: usize,
    pub summary: String,
}

fn dist(a: [f64; 2], b: [f64; 2]) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

fn nearly(a: [f64; 2], b: [f64; 2], eps: f64) -> bool {
    dist(a, b) <= eps
}

fn seg_len(s: &Seg2) -> f64 {
    dist(s.a, s.b)
}

fn same_seg(p: &Seg2, q: &Seg2, eps: f64) -> bool {
    (nearly(p.a, q.a, eps) && nearly(p.b, q.b, eps))
        || (nearly(p.a, q.b, eps) && nearly(p.b, q.a, eps))
}

fn midpoint(s: &Seg2) -> [f64; 2] {
    [(s.a[0] + s.b[0]) * 0.5, (s.a[1] + s.b[1]) * 0.5]
}

fn sub(a: [f64; 2], b: [f64; 2]) -> [f64; 2] {
    [a[0] - b[0], a[1] - b[1]]
}

fn dot(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}

fn cross(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

fn hypot2(v: [f64; 2]) -> f64 {
    v[0].hypot(v[1])
}

fn point_line_dist(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    let ab = sub(b, a);
    let len = hypot2(ab);
    if len <= ZERO_LEN_MM {
        return dist(p, a);
    }
    (cross(ab, sub(p, a)) / len).abs()
}

fn collinear(p: &Seg2, q: &Seg2, eps: f64) -> bool {
    if seg_len(p) <= ZERO_LEN_MM || seg_len(q) <= ZERO_LEN_MM {
        return false;
    }
    let dp = sub(p.b, p.a);
    let dq = sub(q.b, q.a);
    let lp = hypot2(dp);
    let lq = hypot2(dq);
    if (cross(dp, dq) / (lp * lq)).abs() > COLLINEAR_SIN {
        return false;
    }
    point_line_dist(q.a, p.a, p.b) <= eps && point_line_dist(q.b, p.a, p.b) <= eps
}

fn project_t(p: [f64; 2], origin: [f64; 2], dir: [f64; 2], len: f64) -> f64 {
    dot(sub(p, origin), dir) / len
}

fn overlap_span(p: &Seg2, q: &Seg2, eps: f64) -> Option<(f64, f64, [f64; 2], [f64; 2])> {
    if !collinear(p, q, eps) {
        return None;
    }
    let dir = sub(p.b, p.a);
    let len = hypot2(dir);
    if len <= ZERO_LEN_MM {
        return None;
    }
    let t0 = 0.0f64;
    let t1 = len;
    let mut u0 = project_t(q.a, p.a, dir, len);
    let mut u1 = project_t(q.b, p.a, dir, len);
    if u0 > u1 {
        std::mem::swap(&mut u0, &mut u1);
    }
    let lo = t0.max(u0);
    let hi = t1.min(u1);
    if hi + eps < lo {
        return None;
    }
    Some((lo, hi, p.a, dir))
}

fn cluster_points(pts: &[[f64; 2]], eps: f64) -> (Vec<[f64; 2]>, Vec<usize>) {
    let n = pts.len();
    let mut parent: Vec<usize> = (0..n).collect();
    fn find(parent: &mut [usize], mut i: usize) -> usize {
        while parent[i] != i {
            parent[i] = parent[parent[i]];
            i = parent[i];
        }
        i
    }
    for i in 0..n {
        for j in (i + 1)..n {
            if nearly(pts[i], pts[j], eps) {
                let a = find(&mut parent, i);
                let b = find(&mut parent, j);
                if a != b {
                    parent[b] = a;
                }
            }
        }
    }
    let mut roots = Vec::new();
    let mut map = vec![0usize; n];
    let mut sums: Vec<[f64; 3]> = Vec::new();
    for i in 0..n {
        let r = find(&mut parent, i);
        if let Some(idx) = roots.iter().position(|&x| x == r) {
            map[i] = idx;
            sums[idx][0] += pts[i][0];
            sums[idx][1] += pts[i][1];
            sums[idx][2] += 1.0;
        } else {
            map[i] = roots.len();
            roots.push(r);
            sums.push([pts[i][0], pts[i][1], 1.0]);
        }
    }
    let centers = sums
        .iter()
        .map(|s| [s[0] / s[2], s[1] / s[2]])
        .collect();
    (centers, map)
}

fn vertex_degrees(segs: &[Seg2], eps: f64) -> (Vec<[f64; 2]>, Vec<usize>, Vec<(usize, usize)>) {
    let mut pts = Vec::with_capacity(segs.len() * 2);
    for s in segs {
        pts.push(s.a);
        pts.push(s.b);
    }
    let (centers, map) = cluster_points(&pts, eps);
    let mut deg = vec![0usize; centers.len()];
    let mut edges = Vec::new();
    for i in 0..segs.len() {
        let ia = map[i * 2];
        let ib = map[i * 2 + 1];
        if ia == ib {
            continue;
        }
        deg[ia] += 1;
        deg[ib] += 1;
        edges.push((ia, ib));
    }
    (centers, deg, edges)
}

fn chain_closed_loops(centers: &[[f64; 2]], edges: &[(usize, usize)]) -> Vec<Vec<[f64; 2]>> {
    let n = centers.len();
    let mut adj: Vec<Vec<usize>> = vec![Vec::new(); n];
    for (i, &(a, b)) in edges.iter().enumerate() {
        adj[a].push(i);
        adj[b].push(i);
    }
    let mut used = vec![false; edges.len()];
    let mut loops = Vec::new();
    for start_e in 0..edges.len() {
        if used[start_e] {
            continue;
        }
        let (mut prev, mut cur) = edges[start_e];
        let origin = prev;
        let mut ring = vec![centers[prev], centers[cur]];
        used[start_e] = true;
        let mut guard = 0;
        loop {
            guard += 1;
            if guard > edges.len() + 2 {
                break;
            }
            if cur == origin && ring.len() >= 4 {
                ring.pop();
                if ring.len() >= 3 {
                    loops.push(ring);
                }
                break;
            }
            let mut next_e = None;
            for &ei in &adj[cur] {
                if used[ei] {
                    continue;
                }
                let (a, b) = edges[ei];
                let nxt = if a == cur { b } else { a };
                if nxt == prev && adj[cur].len() > 1 {
                    continue;
                }
                next_e = Some((ei, nxt));
                break;
            }
            let Some((ei, nxt)) = next_e else { break };
            used[ei] = true;
            prev = cur;
            cur = nxt;
            ring.push(centers[cur]);
            if cur == origin {
                ring.pop();
                if ring.len() >= 3 {
                    loops.push(ring);
                }
                break;
            }
        }
    }
    loops
}

fn polygon_area(pts: &[[f64; 2]]) -> f64 {
    if pts.len() < 3 {
        return 0.0;
    }
    let mut a = 0.0;
    for i in 0..pts.len() {
        let p = pts[i];
        let q = pts[(i + 1) % pts.len()];
        a += p[0] * q[1] - q[0] * p[1];
    }
    a * 0.5
}

fn hairline_window(tol: f64) -> f64 {
    tol.max(HAIRLINE_FLOOR_MM)
}

/// Inspect segments for open ends, hairline gaps, duplicates, overlaps, and zero-length edges.
/// Closed regions are loops whose vertices already meet within a coincidence tolerance.
pub fn check_segments(segs: &[Seg2], tolerance_mm: f64) -> CheckReport {
    let tol = if tolerance_mm.is_finite() && tolerance_mm > 0.0 {
        tolerance_mm
    } else {
        DEFAULT_TOLERANCE_MM
    };
    let mut issues = Vec::new();
    let mut zero_length = 0usize;
    let mut duplicates = 0usize;
    let mut overlaps = 0usize;

    for s in segs {
        if seg_len(s) <= ZERO_LEN_MM {
            zero_length += 1;
            issues.push(CheckIssue {
                kind: "zero_length".into(),
                points: vec![s.a],
            });
        }
    }

    for i in 0..segs.len() {
        if seg_len(&segs[i]) <= ZERO_LEN_MM {
            continue;
        }
        for j in (i + 1)..segs.len() {
            if seg_len(&segs[j]) <= ZERO_LEN_MM {
                continue;
            }
            if same_seg(&segs[i], &segs[j], COINCIDE_MM) {
                duplicates += 1;
                issues.push(CheckIssue {
                    kind: "duplicate".into(),
                    points: vec![midpoint(&segs[i]), segs[i].a, segs[i].b],
                });
            } else if let Some((lo, hi, origin, dir)) = overlap_span(&segs[i], &segs[j], COINCIDE_MM.max(tol * 0.01))
            {
                if hi - lo > COINCIDE_MM {
                    overlaps += 1;
                    let mid_t = (lo + hi) * 0.5;
                    let len = hypot2(dir).max(ZERO_LEN_MM);
                    let p = [
                        origin[0] + dir[0] / len * mid_t,
                        origin[1] + dir[1] / len * mid_t,
                    ];
                    issues.push(CheckIssue {
                        kind: "overlap".into(),
                        points: vec![p, segs[i].a, segs[i].b],
                    });
                }
            }
        }
    }

    let live: Vec<Seg2> = segs
        .iter()
        .copied()
        .filter(|s| seg_len(s) > ZERO_LEN_MM)
        .collect();
    let (centers, deg, edges) = vertex_degrees(&live, COINCIDE_MM);
    let mut open_pts = Vec::new();
    for (i, d) in deg.iter().enumerate() {
        if *d == 1 {
            open_pts.push(centers[i]);
            issues.push(CheckIssue {
                kind: "open_endpoint".into(),
                points: vec![centers[i]],
            });
        }
    }

    let window = hairline_window(tol);
    let mut hairline_gaps = 0usize;
    let mut paired = vec![false; open_pts.len()];
    for i in 0..open_pts.len() {
        if paired[i] {
            continue;
        }
        let mut best: Option<(usize, f64)> = None;
        for j in (i + 1)..open_pts.len() {
            if paired[j] {
                continue;
            }
            let d = dist(open_pts[i], open_pts[j]);
            if d > COINCIDE_MM && d <= window {
                if best.map(|(_, bd)| d < bd).unwrap_or(true) {
                    best = Some((j, d));
                }
            }
        }
        if let Some((j, _)) = best {
            paired[i] = true;
            paired[j] = true;
            hairline_gaps += 1;
            issues.push(CheckIssue {
                kind: "hairline_gap".into(),
                points: vec![open_pts[i], open_pts[j]],
            });
        }
    }

    let mut closed_regions = chain_closed_loops(&centers, &edges);
    closed_regions.retain(|loop_pts| polygon_area(loop_pts).abs() > 1.0e-6);

    let open_endpoints = open_pts.len();
    let problem_count = open_endpoints + hairline_gaps + duplicates + overlaps + zero_length;
    CheckReport {
        issues,
        closed_regions,
        open_endpoints,
        hairline_gaps,
        duplicates,
        overlaps,
        zero_length,
        problem_count,
    }
}

fn merge_overlaps(mut segs: Vec<Seg2>, eps: f64) -> (Vec<Seg2>, usize, usize) {
    let mut removed = 0usize;
    let mut joined = 0usize;
    let mut changed = true;
    while changed {
        changed = false;
        'outer: for i in 0..segs.len() {
            for j in (i + 1)..segs.len() {
                if same_seg(&segs[i], &segs[j], eps) {
                    segs.remove(j);
                    removed += 1;
                    changed = true;
                    break 'outer;
                }
                if let Some((lo, hi, origin, dir)) = overlap_span(&segs[i], &segs[j], eps) {
                    let len = hypot2(dir);
                    if len <= ZERO_LEN_MM {
                        continue;
                    }
                    let mut ts = [
                        project_t(segs[i].a, origin, dir, len),
                        project_t(segs[i].b, origin, dir, len),
                        project_t(segs[j].a, origin, dir, len),
                        project_t(segs[j].b, origin, dir, len),
                    ];
                    ts.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
                    let tmin = ts[0];
                    let tmax = ts[3];
                    let a = [
                        origin[0] + dir[0] / len * tmin,
                        origin[1] + dir[1] / len * tmin,
                    ];
                    let b = [
                        origin[0] + dir[0] / len * tmax,
                        origin[1] + dir[1] / len * tmax,
                    ];
                    segs[i] = Seg2 { a, b };
                    segs.remove(j);
                    if hi - lo > eps {
                        removed += 1;
                    } else {
                        joined += 1;
                    }
                    changed = true;
                    break 'outer;
                }
            }
        }
    }
    (segs, removed, joined)
}

fn snap_gaps(segs: &mut [Seg2], tol: f64) -> usize {
    let mut pts = Vec::with_capacity(segs.len() * 2);
    for s in segs.iter() {
        pts.push(s.a);
        pts.push(s.b);
    }
    let n = pts.len();
    if n == 0 {
        return 0;
    }
    let mut parent: Vec<usize> = (0..n).collect();
    fn find(parent: &mut [usize], mut i: usize) -> usize {
        while parent[i] != i {
            parent[i] = parent[parent[i]];
            i = parent[i];
        }
        i
    }
    let mut closed_gaps = 0usize;
    for i in 0..n {
        for j in (i + 1)..n {
            let d = dist(pts[i], pts[j]);
            if d <= tol {
                let a = find(&mut parent, i);
                let b = find(&mut parent, j);
                if a != b {
                    parent[b] = a;
                    if d > COINCIDE_MM {
                        closed_gaps += 1;
                    }
                }
            }
        }
    }
    let mut sums: Vec<[f64; 3]> = vec![[0.0, 0.0, 0.0]; n];
    for i in 0..n {
        let r = find(&mut parent, i);
        sums[r][0] += pts[i][0];
        sums[r][1] += pts[i][1];
        sums[r][2] += 1.0;
    }
    for i in 0..n {
        let r = find(&mut parent, i);
        if sums[r][2] > 0.0 {
            pts[i] = [sums[r][0] / sums[r][2], sums[r][1] / sums[r][2]];
        }
    }
    for (i, s) in segs.iter_mut().enumerate() {
        s.a = pts[i * 2];
        s.b = pts[i * 2 + 1];
    }
    closed_gaps
}

fn join_collinear(mut segs: Vec<Seg2>, eps: f64) -> (Vec<Seg2>, usize) {
    let mut joined = 0usize;
    let mut changed = true;
    while changed {
        changed = false;
        let (centers, deg, _) = vertex_degrees(&segs, eps);
        'outer: for i in 0..segs.len() {
            for j in (i + 1)..segs.len() {
                let shared = [
                    (segs[i].a, segs[j].a, segs[i].b, segs[j].b),
                    (segs[i].a, segs[j].b, segs[i].b, segs[j].a),
                    (segs[i].b, segs[j].a, segs[i].a, segs[j].b),
                    (segs[i].b, segs[j].b, segs[i].a, segs[j].a),
                ];
                for (p, q, far_i, far_j) in shared {
                    if !nearly(p, q, eps) {
                        continue;
                    }
                    let mut deg_here = 0usize;
                    for c in &centers {
                        if nearly(*c, p, eps) {
                            // recover degree from the last clustering
                            break;
                        }
                    }
                    let (c2, d2, _) = vertex_degrees(&segs, eps);
                    for (k, c) in c2.iter().enumerate() {
                        if nearly(*c, p, eps) {
                            deg_here = d2[k];
                            break;
                        }
                    }
                    let _ = deg;
                    if deg_here != 2 {
                        continue;
                    }
                    let merged = Seg2 { a: far_i, b: far_j };
                    if !collinear(&segs[i], &merged, eps.max(1.0e-3)) {
                        continue;
                    }
                    segs[i] = merged;
                    segs.remove(j);
                    joined += 1;
                    changed = true;
                    break 'outer;
                }
            }
        }
    }
    (segs, joined)
}

fn rebuild_sketches(segs: &[Seg2], eps: f64) -> Vec<HealSketch> {
    let live: Vec<Seg2> = segs
        .iter()
        .copied()
        .filter(|s| seg_len(s) > ZERO_LEN_MM)
        .collect();
    if live.is_empty() {
        return Vec::new();
    }
    let mut unused = live;
    let mut sketches = Vec::new();
    while let Some(first) = unused.pop() {
        let mut pts = vec![first.a, first.b];
        loop {
            let tail = *pts.last().unwrap();
            let mut found = None;
            for (i, s) in unused.iter().enumerate() {
                if nearly(s.a, tail, eps) {
                    found = Some((i, s.b));
                    break;
                }
                if nearly(s.b, tail, eps) {
                    found = Some((i, s.a));
                    break;
                }
            }
            if let Some((i, nxt)) = found {
                unused.remove(i);
                if nearly(nxt, pts[0], eps) {
                    sketches.push(HealSketch {
                        points: std::mem::take(&mut pts),
                        closed: true,
                    });
                    break;
                }
                pts.push(nxt);
            } else {
                break;
            }
        }
        if pts.len() >= 2 {
            let closed = pts.len() >= 3 && nearly(pts[0], *pts.last().unwrap(), eps);
            if closed {
                pts.pop();
            }
            sketches.push(HealSketch { points: pts, closed });
        }
    }
    sketches
}

fn summary_text(closed_gaps: usize, removed_duplicates: usize, joined_collinear: usize, removed_zero_length: usize) -> String {
    let mut parts = Vec::new();
    if closed_gaps > 0 {
        parts.push(format!(
            "Closed {} gap{}",
            closed_gaps,
            if closed_gaps == 1 { "" } else { "s" }
        ));
    }
    if removed_duplicates > 0 {
        parts.push(format!(
            "removed {} duplicate{}",
            removed_duplicates,
            if removed_duplicates == 1 { "" } else { "s" }
        ));
    }
    if joined_collinear > 0 {
        parts.push(format!(
            "joined {} collinear piece{}",
            joined_collinear,
            if joined_collinear == 1 { "" } else { "s" }
        ));
    }
    if removed_zero_length > 0 {
        parts.push(format!(
            "removed {} zero-length edge{}",
            removed_zero_length,
            if removed_zero_length == 1 { "" } else { "s" }
        ));
    }
    if parts.is_empty() {
        "Nothing to heal".into()
    } else {
        let mut s = parts.join(", ");
        if let Some(first) = s.get_mut(0..1) {
            first.make_ascii_uppercase();
        }
        s
    }
}

/// Close gaps under `tolerance_mm`, drop zero-length edges, merge duplicates/overlaps,
/// and join collinear pieces that share a degree-2 vertex.
pub fn heal_segments(segs: &[Seg2], tolerance_mm: f64) -> HealReport {
    let tol = if tolerance_mm.is_finite() && tolerance_mm > 0.0 {
        tolerance_mm
    } else {
        DEFAULT_TOLERANCE_MM
    };
    let mut removed_zero_length = 0usize;
    let mut work: Vec<Seg2> = Vec::new();
    for s in segs {
        if seg_len(s) <= ZERO_LEN_MM {
            removed_zero_length += 1;
        } else {
            work.push(*s);
        }
    }
    let (mut work, removed_duplicates, joined_touch) = merge_overlaps(work, COINCIDE_MM.max(tol * 0.02));
    let closed_gaps = snap_gaps(&mut work, tol);
    work.retain(|s| {
        if seg_len(s) <= ZERO_LEN_MM {
            false
        } else {
            true
        }
    });
    let (work, extra_dups, extra_join) = merge_overlaps(work, COINCIDE_MM);
    let removed_duplicates = removed_duplicates + extra_dups;
    let (work, joined_later) = join_collinear(work, COINCIDE_MM);
    let joined_collinear = joined_touch + extra_join + joined_later;
    let sketches = rebuild_sketches(&work, COINCIDE_MM);
    let summary = summary_text(
        closed_gaps,
        removed_duplicates,
        joined_collinear,
        removed_zero_length,
    );
    HealReport {
        segments: work,
        sketches,
        closed_gaps,
        removed_duplicates,
        joined_collinear,
        removed_zero_length,
        summary,
    }
}

/// Flatten imported sketch loops into undirected segments, keeping open chains open.
pub fn sketches_to_segments(sketches: &[crate::dxf_svg::ImportedSketch2D]) -> Vec<Seg2> {
    let mut segs = Vec::new();
    for sk in sketches {
        if sk.kind == "circle" {
            if let (Some(c), Some(r)) = (sk.center, sk.radius) {
                if r > ZERO_LEN_MM {
                    let n = 48usize;
                    for i in 0..n {
                        let a0 = (i as f64) * std::f64::consts::TAU / (n as f64);
                        let a1 = ((i + 1) as f64) * std::f64::consts::TAU / (n as f64);
                        segs.push(Seg2 {
                            a: [c[0] + r * a0.cos(), c[1] + r * a0.sin()],
                            b: [c[0] + r * a1.cos(), c[1] + r * a1.sin()],
                        });
                    }
                }
            }
            continue;
        }
        let pts = &sk.points;
        if pts.len() < 2 {
            if pts.len() == 1 {
                segs.push(Seg2 { a: pts[0], b: pts[0] });
            }
            continue;
        }
        for i in 0..pts.len() - 1 {
            segs.push(Seg2 {
                a: pts[i],
                b: pts[i + 1],
            });
        }
        if sk.closed && pts.len() >= 3 {
            let first = pts[0];
            let last = pts[pts.len() - 1];
            if !nearly(first, last, COINCIDE_MM) {
                segs.push(Seg2 { a: last, b: first });
            }
        }
    }
    segs
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dxf_svg::parse_dxf;

    fn load(name: &str) -> String {
        let path = format!("{}/testdata/dxf/{}", env!("CARGO_MANIFEST_DIR"), name);
        std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {path}: {e}"))
    }

    #[test]
    fn gappy_square_reports_hairline_gaps_and_open_ends() {
        let dxf = load("gappy_square.dxf");
        let sketches = parse_dxf(&dxf).expect("parse gappy square");
        let segs = sketches_to_segments(&sketches);
        assert!(segs.len() >= 4, "expected four sides, got {}", segs.len());
        let report = check_segments(&segs, DEFAULT_TOLERANCE_MM);
        assert!(
            report.open_endpoints >= 8,
            "open endpoints: {}",
            report.open_endpoints
        );
        assert!(
            report.hairline_gaps >= 4,
            "hairline gaps: {}",
            report.hairline_gaps
        );
        assert!(
            report.closed_regions.is_empty(),
            "gappy square must not shade as closed"
        );
        assert!(report.problem_count > 0);
    }

    #[test]
    fn gappy_square_heals_into_one_closed_loop() {
        let dxf = load("gappy_square.dxf");
        let sketches = parse_dxf(&dxf).expect("parse gappy square");
        let segs = sketches_to_segments(&sketches);
        let healed = heal_segments(&segs, DEFAULT_TOLERANCE_MM);
        assert!(
            healed.closed_gaps >= 4,
            "closed gaps: {} summary {}",
            healed.closed_gaps,
            healed.summary
        );
        assert!(
            healed.sketches.iter().any(|s| s.closed && s.points.len() >= 4),
            "expected a closed healed loop, got {:?}",
            healed.sketches
        );
        let after = check_segments(&healed.segments, DEFAULT_TOLERANCE_MM);
        assert_eq!(after.hairline_gaps, 0);
        assert_eq!(after.open_endpoints, 0);
        assert!(!after.closed_regions.is_empty());
        assert!(healed.summary.to_lowercase().contains("closed"));
        assert!(healed.summary.to_lowercase().contains("gap"));
    }

    #[test]
    fn duplicates_overlaps_and_zero_length_are_found_and_healed() {
        let dxf = load("duplicates_zero_collinear.dxf");
        let sketches = parse_dxf(&dxf).expect("parse messy dxf");
        let segs = sketches_to_segments(&sketches);
        let report = check_segments(&segs, DEFAULT_TOLERANCE_MM);
        assert!(report.zero_length >= 1, "zero-length: {}", report.zero_length);
        assert!(
            report.duplicates + report.overlaps >= 1,
            "dups {} overlaps {}",
            report.duplicates,
            report.overlaps
        );
        let healed = heal_segments(&segs, DEFAULT_TOLERANCE_MM);
        assert!(healed.removed_zero_length >= 1);
        assert!(healed.removed_duplicates >= 1);
        assert!(
            healed.joined_collinear >= 1,
            "joined collinear: {} segs {:?}",
            healed.joined_collinear,
            healed.segments
        );
        let after = check_segments(&healed.segments, DEFAULT_TOLERANCE_MM);
        assert_eq!(after.zero_length, 0);
        assert_eq!(after.duplicates, 0);
        assert!(healed.summary.to_lowercase().contains("duplicate"));
    }

    #[test]
    fn mixed_closed_and_gappy_only_shades_true_loops() {
        let dxf = load("mixed_closed_and_gappy.dxf");
        let sketches = parse_dxf(&dxf).expect("parse mixed dxf");
        let segs = sketches_to_segments(&sketches);
        let report = check_segments(&segs, DEFAULT_TOLERANCE_MM);
        assert_eq!(
            report.closed_regions.len(),
            1,
            "only the truly closed rectangle should shade, got {}",
            report.closed_regions.len()
        );
        assert!(report.hairline_gaps >= 1 || report.open_endpoints >= 2);
        let healed = heal_segments(&segs, DEFAULT_TOLERANCE_MM);
        let after = check_segments(&healed.segments, DEFAULT_TOLERANCE_MM);
        assert!(
            after.closed_regions.len() >= 2,
            "after heal both loops should close, got {}",
            after.closed_regions.len()
        );
    }

    #[test]
    fn heal_tolerance_leaves_large_gaps_open() {
        let segs = vec![
            Seg2 { a: [0.0, 0.0], b: [10.0, 0.0] },
            Seg2 { a: [12.0, 0.0], b: [12.0, 8.0] },
        ];
        let healed = heal_segments(&segs, DEFAULT_TOLERANCE_MM);
        assert_eq!(healed.closed_gaps, 0);
        let report = check_segments(&healed.segments, DEFAULT_TOLERANCE_MM);
        assert!(report.open_endpoints >= 2);
    }

    #[test]
    fn default_tolerance_is_one_hundredth_inch() {
        assert!((DEFAULT_TOLERANCE_MM - 0.254).abs() < 1e-12);
    }
}
