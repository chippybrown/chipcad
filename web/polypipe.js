// ChipCAD PolyPipe (web/polypipe.js) - CC-49
// Clean-room profile-along-path pipe tool, inspired by Eldon Brown (WA0UWH)'s PolyPipeX.
// Original code: path chaining from picked part edges / sketch curves, 6 profile shapes,
// hollow, rotate/offset/twist, trim & extend, Bishop-frame live 3D preview, and real
// solid creation through POST /api/parts/polypipe (New / Add / Remove / Intersect).
(function () {
  'use strict';
  const CREDIT = 'Eldon Brown (WA0UWH \u00b7 inspired by PolyPipeX)';
  const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 18c4 0 4-12 9-12s4 8 9 8" stroke-width="4.2" opacity="0.35"/><path d="M3 18c4 0 4-12 9-12s4 8 9 8"/><ellipse cx="3" cy="18" rx="1.4" ry="2.4" fill="currentColor" fill-opacity="0.2"/><ellipse cx="21" cy="14" rx="1.4" ry="2.4"/></svg>';
  const C = () => window.ChipCAD || {};
  const THREE = () => C().THREE;
  const MM = 25.4;

  const state = {
    open: false,
    segs: [],          // picked segments [{a:[3], b:[3], key}] across every selected path
    path: [],          // ordered points of the active path
    closed: false,
    paths: [],         // independent paths [{ segs, path, closed }]
    activePath: 0,
    sample: null,
    profile: { shape: 'circle', diameter: 12.7, arc_sweep_deg: 180, thickness: 3.175, sides: 5, dent_pct: 40,
      width: 19.05, height: 12.7, end_dent_pct: 0, length: 25.4, flat_end: false, swap_flat_end: false,
      round_height: 12.7, round_flip: false },
    hollow: false, wall: 1.6, wall_outside: false,
    rotate_deg: 0, offset_x: 0, offset_y: 0, twist_turns: 0,
    trim_from: 0, trim_to: 100, extend_start: 0, extend_end: 0, reverse: false,
    stations: false, station_count: 9,
    mode: 'new', target: null,
    edit: null,        // CC-133: { partId, legacy, note } while editing a PolyPipe from History
    sec: { hollow: false, orient: false, trim: false }, // CC-133: collapsible twisties
  };

  let panel = null, group = null, raf = 0, downPt = null;

  // ---------------- units ----------------
  const units = () => { try { return C().getUnits() || 'mm'; } catch (_) { return 'mm'; } };
  const toDisp = (mm) => (units() === 'in' ? mm / MM : mm);
  const fromDisp = (v) => (units() === 'in' ? v * MM : v);
  const unitLbl = () => (units() === 'in' ? 'in' : 'mm');
  const fmtNum = (mm) => { const v = toDisp(mm); return String(Number(v.toFixed(units() === 'in' ? 4 : 2))); };
  function parseLen(str) {
    try { const v = C().parseLenMm(str); if (Number.isFinite(v)) return v; } catch (_) {}
    const n = parseFloat(str);
    return Number.isFinite(n) ? fromDisp(n) : NaN;
  }

  // ---------------- math ----------------
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const len = (a) => Math.hypot(a[0], a[1], a[2]);
  const dist = (a, b) => len(sub(a, b));
  const unit = (a) => { const n = len(a); return n > 1e-12 ? mul(a, 1 / n) : null; };
  const TAU = Math.PI * 2;
  function rotAbout(v, ax, ang) {
    const s = Math.sin(ang), c = Math.cos(ang), k = cross(ax, v), d = dot(ax, v) * (1 - c);
    return [v[0] * c + k[0] * s + ax[0] * d, v[1] * c + k[1] * s + ax[1] * d, v[2] * c + k[2] * s + ax[2] * d];
  }
  function transport(v, a, b) {
    const ax = cross(a, b), s = len(ax), c = Math.max(-1, Math.min(1, dot(a, b)));
    if (s < 1e-12) {
      if (c > 0) return v;
      const h = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      return rotAbout(v, unit(cross(a, h)) || [0, 0, 1], Math.PI);
    }
    return rotAbout(v, mul(ax, 1 / s), Math.atan2(s, c));
  }
  function startFrame(t) {
    const z = [0, 0, 1];
    let v = unit(sub(z, mul(t, dot(z, t))));
    if (!v) { const x = [1, 0, 0]; v = unit(sub(x, mul(t, dot(x, t)))) || [0, 1, 0]; }
    return [cross(v, t), v];
  }
  function area2(p) { let a = 0; for (let i = 0; i < p.length; i++) { const q = p[i], r = p[(i + 1) % p.length]; a += q[0] * r[1] - r[0] * q[1]; } return a / 2; }
  function dedupe(pts) {
    const out = [];
    for (const p of pts) { const l = out[out.length - 1]; if (l && Math.hypot(p[0] - l[0], p[1] - l[1]) < 1e-7) continue; out.push(p); }
    if (out.length > 2) { const f = out[0], l = out[out.length - 1]; if (Math.hypot(f[0] - l[0], f[1] - l[1]) < 1e-7) out.pop(); }
    return out;
  }
  const ccw = (p) => (area2(p) < 0 ? p.slice().reverse() : p);
  function circlePts(r, n, ccwDir) { const o = []; for (let i = 0; i < n; i++) { let t = TAU * i / n; if (!ccwDir) t = -t; o.push([r * Math.cos(t), r * Math.sin(t)]); } return o; }
  function arcPts(cx, cy, r, a0, a1) {
    const sw = a1 - a0, n = Math.max(2, Math.ceil(Math.abs(sw) * 180 / Math.PI / 5)), o = [];
    for (let i = 0; i <= n; i++) { const t = a0 + sw * i / n; o.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]); }
    return o;
  }

  // ---------------- profiles (mirrors src/polypipe.rs) ----------------
  function profileOutline(p) {
    const P = Math.PI;
    switch (p.shape) {
      case 'circle': return { outer: circlePts(Math.max(p.diameter, 0.01) / 2, 64, true), hole: null };
      case 'arc': {
        const r = Math.max(p.diameter, 0.01) / 2;
        const sweep = Math.max(1, Math.min(360, p.arc_sweep_deg));
        const t = p.thickness > 1e-9 ? Math.min(p.thickness, r) : r;
        const ri = r - t;
        if (sweep >= 359.999) return ri > 1e-6 ? { outer: circlePts(r, 64, true), hole: circlePts(ri, 64, false) } : { outer: circlePts(r, 64, true), hole: null };
        const half = sweep * P / 360, a0 = P / 2 - half, a1 = P / 2 + half;
        let pts = arcPts(0, 0, r, a0, a1);
        if (ri > 1e-6) pts = pts.concat(arcPts(0, 0, ri, a1, a0)); else pts.push([0, 0]);
        return { outer: ccw(dedupe(pts)), hole: null };
      }
      case 'polygon': {
        const r = Math.max(p.diameter, 0.01) / 2, n = Math.max(3, Math.min(64, Math.round(p.sides)));
        const dent = Math.max(-2, Math.min(0.95, p.dent_pct / 100));
        const rm = r * Math.cos(P / n) * (1 - dent);
        const pts = [];
        for (let i = 0; i < n; i++) {
          const a = P / 2 + TAU * i / n;
          pts.push([r * Math.cos(a), r * Math.sin(a)]);
          if (Math.abs(dent) > 1e-9) { const am = a + P / n; pts.push([rm * Math.cos(am), rm * Math.sin(am)]); }
        }
        return { outer: ccw(dedupe(pts)), hole: null };
      }
      case 'rectangle': {
        const hw = Math.max(p.width, 0.01) / 2, hh = Math.max(p.height, 0.01) / 2;
        const dent = Math.max(-2, Math.min(0.95, p.end_dent_pct / 100));
        let pts;
        if (Math.abs(dent) > 1e-9) { const dx = hw * dent; pts = [[-hw, -hh], [hw, -hh], [hw - dx, 0], [hw, hh], [-hw, hh], [-hw + dx, 0]]; }
        else pts = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
        return { outer: ccw(pts), hole: null };
      }
      case 'slot': {
        const w = Math.max(p.width, 0.01), l = Math.max(p.length, w), r = w / 2, c = (l - w) / 2;
        let pts = [];
        if (p.flat_end && !p.swap_flat_end) pts.push([c + r, -r], [c + r, r]); else pts = pts.concat(arcPts(c, 0, r, -P / 2, P / 2));
        if (p.flat_end && p.swap_flat_end) pts.push([-c - r, r], [-c - r, -r]); else pts = pts.concat(arcPts(-c, 0, r, P / 2, 1.5 * P));
        return { outer: ccw(dedupe(pts)), hole: null };
      }
      case 'round_over': {
        const r = Math.max(p.diameter, 0.01) / 2, h = p.round_height > 1e-6 ? Math.max(p.round_height, r) : r;
        const pts = [[0, 0], [h, 0]];
        for (let i = 0; i <= 16; i++) { const t = -(i / 16) * P / 2; pts.push([h + r * Math.cos(t), h + r * Math.sin(t)]); }
        pts.push([0, h]);
        if (p.round_flip) pts.forEach(q => { q[0] = -q[0]; });
        return { outer: ccw(dedupe(pts)), hole: null };
      }
    }
    return { outer: circlePts(6, 64, true), hole: null };
  }

  function offsetPolygon(poly, d) {
    const n = poly.length; if (n < 3) return null;
    const ccwIn = area2(poly) > 0;
    const lines = [];
    for (let i = 0; i < n; i++) {
      const a = poly[i], b = poly[(i + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
      if (l < 1e-12) return null;
      const tx = dx / l, ty = dy / l, nx = ccwIn ? ty : -ty, ny = ccwIn ? -tx : tx;
      lines.push({ p: [a[0] + nx * d, a[1] + ny * d], d: [tx, ty], l });
    }
    const out = [];
    for (let i = 0; i < n; i++) {
      const A = lines[(i + n - 1) % n], B = lines[i], den = A.d[0] * B.d[1] - A.d[1] * B.d[0], v = poly[i];
      if (Math.abs(den) < 1e-9) {
        const m1 = [A.p[0] + A.d[0] * A.l, A.p[1] + A.d[1] * A.l];
        out.push([(m1[0] + B.p[0]) / 2, (m1[1] + B.p[1]) / 2]);
      } else {
        const t = ((B.p[0] - A.p[0]) * B.d[1] - (B.p[1] - A.p[1]) * B.d[0]) / den;
        let x = A.p[0] + A.d[0] * t, y = A.p[1] + A.d[1] * t;
        const spike = Math.hypot(x - v[0], y - v[1]), lim = Math.abs(d) * 8 + 1e-9;
        if (spike > lim) { const s = lim / spike; x = v[0] + (x - v[0]) * s; y = v[1] + (y - v[1]) * s; }
        out.push([x, y]);
      }
    }
    const m = out.length;
    for (let i = 0; i < m; i++) { const a = out[i], b = out[(i + 1) % m], d = lines[i % n].d; if ((b[0] - a[0]) * d[0] + (b[1] - a[1]) * d[1] <= 1e-9) return null; }
    const a = area2(out);
    if (Math.abs(a) < 1e-6 || (a > 0) !== ccwIn) return null;
    return dedupe(out);
  }

  function profileRegion() {
    const base = profileOutline(state.profile);
    const rot = state.rotate_deg * Math.PI / 180, s = Math.sin(rot), c = Math.cos(rot);
    const xf = (p) => [p[0] * c - p[1] * s + state.offset_x, p[0] * s + p[1] * c + state.offset_y];
    const outer = base.outer.map(xf);
    const inh = base.hole ? base.hole.map(xf) : null;
    if (!state.hollow || inh) return { outer, hole: inh, warn: state.hollow && inh ? 'Hollow is not available for a full 360\u00b0 arc band' : null };
    const wall = state.wall;
    if (!(wall > 1e-6)) return { outer, hole: null, warn: 'Wall thickness must be > 0' };
    if (state.wall_outside) {
      const g = offsetPolygon(outer, wall);
      if (!g) return { outer, hole: null, warn: 'Wall too large' };
      return { outer: g, hole: outer.slice().reverse(), warn: null };
    }
    const h = offsetPolygon(outer, -wall);
    if (!h) return { outer, hole: null, warn: 'Wall thickness is too large for this profile' };
    return { outer, hole: h.reverse(), warn: null };
  }

  // ---------------- path ----------------
  function cleanPath(pts, closed) {
    const out = [];
    for (const p of pts) { const l = out[out.length - 1]; if (l && dist(p, l) < 1e-7) continue; out.push(p.slice()); }
    if (closed && out.length > 2 && dist(out[0], out[out.length - 1]) < 1e-7) out.pop();
    return out;
  }
  function pathLength(pts, closed) {
    let l = 0; for (let i = 1; i < pts.length; i++) l += dist(pts[i - 1], pts[i]);
    if (closed && pts.length > 2) l += dist(pts[pts.length - 1], pts[0]);
    return l;
  }
  function pointAt(pts, closed, s) {
    const n = pts.length, segs = closed ? n : n - 1; let acc = 0;
    for (let i = 0; i < segs; i++) {
      const a = pts[i], b = pts[(i + 1) % n], l = dist(a, b);
      if (s <= acc + l || i === segs - 1) { const t = l > 1e-12 ? Math.max(0, Math.min(1, (s - acc) / l)) : 0; return add(a, mul(sub(b, a), t)); }
      acc += l;
    }
    return pts[n - 1];
  }
  function subPath(pts, closed, s0, s1) {
    const n = pts.length, segs = closed ? n : n - 1, out = [pointAt(pts, closed, s0)]; let acc = 0;
    for (let i = 0; i < segs; i++) { const b = pts[(i + 1) % n]; acc += dist(pts[i], b); if (acc > s0 + 1e-7 && acc < s1 - 1e-7) out.push(b); }
    out.push(pointAt(pts, closed, s1));
    return cleanPath(out, false);
  }
  function shorten(path, atStart, remain) {
    const L = pathLength(path, false);
    if (remain >= L - 1e-6) return null;
    remain = Math.max(0, remain);
    if (atStart) {
      const np = [pointAt(path, false, remain)]; let acc = 0;
      for (let i = 1; i < path.length; i++) { acc += dist(path[i - 1], path[i]); if (acc > remain + 1e-7) np.push(path[i]); }
      return cleanPath(np, false);
    }
    const target = L - remain, np = [path[0]]; let acc = 0;
    for (let i = 1; i < path.length; i++) { acc += dist(path[i - 1], path[i]); if (acc < target - 1e-7) np.push(path[i]); }
    np.push(pointAt(path, false, target));
    return cleanPath(np, false);
  }
  function preparePathFrom(pathPts, closedIn) {
    let closed = closedIn;
    let pts = cleanPath(pathPts, closed);
    if (closed && pts.length < 3) closed = false;
    if (pts.length < 2) return { error: 'Click edges in the view or choose a sample path' };
    if (state.reverse) pts.reverse();
    const total = pathLength(pts, closed);
    const f0 = Math.max(0, Math.min(100, state.trim_from)), f1 = Math.max(0, Math.min(100, state.trim_to));
    if (f1 - f0 < 1e-6) return { error: 'Path trim: To % must be greater than From %' };
    const trimmed = f0 > 1e-9 || f1 < 100 - 1e-9;
    const isClosed = closed && !trimmed;
    let open = trimmed ? subPath(pts, closed, total * f0 / 100, total * f1 / 100) : pts;
    if (!isClosed) {
      if (open.length < 2) return { error: 'Trimmed path is too short' };
      const es = state.extend_start, ee = state.extend_end;
      if (es > 1e-9) { const t = unit(sub(open[1], open[0])); open.unshift(sub(open[0], mul(t, es))); }
      else if (es < -1e-9) { const r = shorten(open, true, -es); if (!r) return { error: 'Shorten amount is longer than the path' }; open = r; }
      if (ee > 1e-9) { const n = open.length, t = unit(sub(open[n - 1], open[n - 2])); open.push(add(open[n - 1], mul(t, ee))); }
      else if (ee < -1e-9) { const r = shorten(open, false, -ee); if (!r) return { error: 'Shorten amount is longer than the path' }; open = r; }
    }
    return { path: open, closed: isClosed };
  }
  function preparePath() {
    return preparePathFrom(state.path, state.closed);
  }
  function selectedPathList() {
    if (state.sample) return [{ segs: [], path: state.path, closed: state.closed }];
    if (state.paths && state.paths.length) return state.paths;
    if (state.path && state.path.length) return [{ segs: state.segs, path: state.path, closed: state.closed }];
    return [];
  }
  function prepareAllPaths() {
    const list = selectedPathList();
    if (!list.length) return { error: 'Click edges in the view or choose a sample path' };
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const pp = preparePathFrom(list[i].path, list[i].closed);
      if (pp.error) return { error: list.length > 1 ? ('Path ' + (i + 1) + ': ' + pp.error) : pp.error };
      out.push(pp);
    }
    return { paths: out };
  }
  function pathCount() {
    if (state.sample) return 1;
    if (state.paths && state.paths.length) return state.paths.length;
    return state.path && state.path.length ? 1 : 0;
  }

  // Bishop-frame stations with mitred corner sections (same construction as the Rust fallback).
  const SMOOTH_COS = Math.cos(7.5 * Math.PI / 180);
  function stations(path, closed, twist) {
    const n = path.length, segs = closed ? n : n - 1;
    const tans = [], lens = [];
    for (let i = 0; i < segs; i++) { tans.push(unit(sub(path[(i + 1) % n], path[i])) || [1, 0, 0]); lens.push(dist(path[(i + 1) % n], path[i])); }
    const total = Math.max(1e-12, lens.reduce((a, b) => a + b, 0));
    const vkind = (i) => { const tin = i === 0 ? tans[segs - 1] : tans[i - 1], tout = tans[i % segs]; return [tin, tout, dot(tin, tout) >= SMOOTH_COS]; };
    const raw = [];
    if (closed) {
      const [tin, tout, sm] = vkind(0);
      if (sm) raw.push({ p: path[0], t: unit(add(tin, tout)) || tout, s: 0, m: null });
      else { raw.push({ p: path[0], t: tin, s: 0, m: null }); raw.push({ p: path[0], t: unit(add(tin, tout)) || tout, s: 0, m: tin }); raw.push({ p: path[0], t: tout, s: 0, m: null }); }
    } else raw.push({ p: path[0], t: tans[0], s: 0, m: null });
    let acc = 0;
    for (let i = 0; i < segs; i++) {
      const a = path[i], b = path[(i + 1) % n];
      const k = Math.abs(twist) < 1e-9 ? 1 : Math.max(1, Math.ceil(Math.abs(twist) * lens[i] / total * 24));
      for (let j = 1; j < k; j++) { const f = j / k; raw.push({ p: add(a, mul(sub(b, a), f)), t: tans[i], s: acc + lens[i] * f, m: null }); }
      acc += lens[i];
      const vi = (i + 1) % n;
      if (!closed && i === segs - 1) { raw.push({ p: path[n - 1], t: tans[i], s: acc, m: null }); break; }
      if (closed && vi === 0) {
        const [tin, , sm] = vkind(0);
        if (!sm) raw.push({ p: path[0], t: tin, s: acc, m: null });
        raw.push({ p: path[0], t: raw[0].t, s: acc, m: raw[0].m });
        break;
      }
      const [tin, tout, sm] = vkind(vi);
      if (sm) raw.push({ p: path[vi], t: unit(add(tin, tout)) || tout, s: acc, m: null });
      else { const m = unit(add(tin, tout)) || tin; raw.push({ p: path[vi], t: tin, s: acc, m: null }); raw.push({ p: path[vi], t: m, s: acc, m: tin }); raw.push({ p: path[vi], t: tout, s: acc, m: null }); }
    }
    const out = [];
    let u = startFrame(raw[0].t)[0], prev = raw[0].t;
    for (let k = 0; k < raw.length; k++) {
      const r = raw[k];
      if (k > 0) u = transport(u, prev, r.t);
      prev = r.t;
      u = unit(sub(u, mul(r.t, dot(u, r.t)))) || u;
      let v = cross(r.t, u), mx = 0, my = 0;
      if (r.m) { const d = dot(r.m, r.t); if (Math.abs(d) > 1e-6) { mx = -dot(u, r.t) / d; my = -dot(v, r.t) / d; } }
      const st = { p: r.p, u, v, n: r.t, mx, my, s: r.s };
      if (Math.abs(twist) > 1e-12) {
        const ang = TAU * twist * st.s / total, sn = Math.sin(ang), cs = Math.cos(ang);
        st.u = add(mul(u, cs), mul(v, sn)); st.v = add(mul(v, cs), mul(u, -sn));
      }
      out.push(st);
    }
    if (closed && out.length > 2 && Math.abs(twist) < 1e-12) {
      const f = out[0], l = out[out.length - 1];
      const ang = Math.atan2(dot(cross(l.u, f.u), l.n), dot(l.u, f.u));
      if (Math.abs(ang) > 1e-9) {
        const sl = Math.max(1e-12, l.s);
        for (const st of out) { const a = ang * st.s / sl, sn = Math.sin(a), cs = Math.cos(a); const u0 = st.u, v0 = st.v; st.u = add(mul(u0, cs), mul(v0, sn)); st.v = add(mul(v0, cs), mul(u0, -sn)); }
      }
    }
    return out;
  }
  const place = (st, q) => { const along = st.mx * q[0] + st.my * q[1]; return add(st.p, add(add(mul(st.u, q[0]), mul(st.v, q[1])), mul(st.n, along))); };

  // ---------------- chaining picked segments ----------------
  function chainSegments(segs) {
    if (!segs.length) return { path: [], closed: false };
    const tol = 1e-3;
    const used = new Array(segs.length).fill(false);
    used[0] = true;
    let chain = [segs[0].a.slice(), segs[0].b.slice()];
    let grew = true;
    while (grew) {
      grew = false;
      for (let i = 0; i < segs.length; i++) {
        if (used[i]) continue;
        const s = segs[i], head = chain[0], tail = chain[chain.length - 1];
        if (dist(s.a, tail) < tol) chain.push(s.b.slice());
        else if (dist(s.b, tail) < tol) chain.push(s.a.slice());
        else if (dist(s.b, head) < tol) chain.unshift(s.a.slice());
        else if (dist(s.a, head) < tol) chain.unshift(s.b.slice());
        else continue;
        used[i] = true; grew = true;
      }
    }
    // merge collinear tessellation pieces of curved edges
    const closed = chain.length > 3 && dist(chain[0], chain[chain.length - 1]) < tol;
    return { path: chain, closed, unused: used.filter(u => !u).length };
  }

  function splitConnectedGroups(segs) {
    const left = (segs || []).slice();
    const groups = [];
    while (left.length) {
      const group = [left.shift()];
      let grew = true;
      while (grew) {
        grew = false;
        for (let i = left.length - 1; i >= 0; i--) {
          if (group.some(g => sameSeg(g, left[i])) || segConnected(left[i], group)) {
            group.push(left.splice(i, 1)[0]);
            grew = true;
          }
        }
      }
      groups.push(group);
    }
    return groups;
  }
  function makePathFromSegs(segs) {
    const ch = chainSegments(segs);
    return { segs: segs.slice(), path: ch.path, closed: ch.closed, unused: ch.unused || 0 };
  }
  function flattenPathSegs() {
    const out = [];
    for (const p of state.paths || []) for (const s of p.segs || []) out.push(s);
    return out;
  }
  function setActiveFromPaths() {
    if (!state.paths.length) {
      state.segs = []; state.path = []; state.closed = false; state.activePath = 0;
      return;
    }
    if (state.activePath < 0 || state.activePath >= state.paths.length) state.activePath = state.paths.length - 1;
    const a = state.paths[state.activePath];
    state.path = a.path; state.closed = a.closed;
    state.segs = flattenPathSegs();
  }
  function replacePathsFromSegList(segs) {
    const groups = splitConnectedGroups(segs);
    state.paths = groups.map(makePathFromSegs);
    state.activePath = Math.max(0, state.paths.length - 1);
    state.sample = null;
    setActiveFromPaths();
  }
  function sketchIdFromKey(key) {
    if (typeof key !== 'string' || !key.startsWith('s:')) return null;
    const j = key.indexOf(':', 2);
    return j > 2 ? key.slice(2, j) : null;
  }
  function expandSketchChain(seedSeg, allSegs) {
    const sid = sketchIdFromKey(seedSeg.key);
    const pool = sid ? allSegs.filter(s => sketchIdFromKey(s.key) === sid && dist(s.a, s.b) > 1e-6) : [seedSeg];
    const groups = splitConnectedGroups(pool);
    return groups.find(g => g.some(s => sameSeg(s, seedSeg))) || [seedSeg];
  }
  function pathIndexContaining(seg, groupSegs) {
    const hit = state.paths.findIndex(p => (p.segs || []).some(s => sameSeg(s, seg)));
    if (hit >= 0) return hit;
    return state.paths.findIndex(p => (groupSegs || []).some(g => (p.segs || []).some(s => sameSeg(s, g))));
  }
  function mergeTouchingPaths() {
    let merged = true;
    while (merged) {
      merged = false;
      outer: for (let i = 0; i < state.paths.length; i++) {
        for (let j = i + 1; j < state.paths.length; j++) {
          if (state.paths[i].segs.some(s => segConnected(s, state.paths[j].segs))) {
            state.paths[i] = makePathFromSegs(state.paths[i].segs.concat(state.paths[j].segs));
            state.paths.splice(j, 1);
            if (state.activePath === j) state.activePath = i;
            else if (state.activePath > j) state.activePath--;
            merged = true;
            break outer;
          }
        }
      }
    }
  }
  function polypipeHint() {
    const n = pathCount();
    if (n > 1) return 'PolyPipe: ' + n + ' paths selected. Shift/Ctrl-click a selected path to remove it, or another separate line to add it, then Create PolyPipe';
    return 'PolyPipe: click part edges or sketch lines to chain a path. Shift/Ctrl-click to add another separate line or polyline, then Create PolyPipe';
  }
  function updateHint() {
    try { C().setHint(polypipeHint()); } catch (_) {}
  }

  function samplePath(kind) {
    const pts = [];
    if (kind === 'straight') return { path: [[0, 0, 0], [101.6, 0, 0]], closed: false };
    if (kind === 'elbow') {
      const R = 19.05;
      pts.push([0, 0, 0], [50.8 - R, 0, 0]);
      for (let i = 0; i <= 12; i++) { const a = -Math.PI / 2 + (Math.PI / 2) * i / 12; pts.push([50.8 - R + R * Math.cos(a), R + R * Math.sin(a), 0]); }
      pts.push([50.8, 50.8, 0]);
      return { path: pts, closed: false };
    }
    if (kind === 'ubend') {
      const R = 25.4;
      pts.push([0, 0, 0], [50.8, 0, 0]);
      for (let i = 1; i <= 24; i++) { const a = -Math.PI / 2 + Math.PI * i / 24; pts.push([50.8 + R * Math.cos(a), R + R * Math.sin(a), 0]); }
      pts.push([0, 2 * R, 0]);
      return { path: pts, closed: false };
    }
    if (kind === 'helix') {
      const R = 25.4, H = 76.2, turns = 2, N = 96;
      for (let i = 0; i <= N; i++) { const t = i / N, a = TAU * turns * t; pts.push([R * Math.cos(a), R * Math.sin(a), H * t]); }
      return { path: pts, closed: false };
    }
    return { path: [], closed: false };
  }

  // ---------------- preview ----------------
  function ensureGroup() {
    const T = THREE();
    if (!group && T && C().scene) { group = new T.Group(); group.name = 'polypipe-preview'; C().scene.add(group); }
    return group;
  }
  function clearGroup() {
    if (!group) return;
    for (const ch of group.children.slice()) {
      group.remove(ch);
      if (ch.geometry) ch.geometry.dispose();
      if (ch.material) { if (ch.material.map) ch.material.map.dispose(); ch.material.dispose(); }
    }
  }
  function schedulePreview() { if (raf) cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { raf = 0; updatePreview(); }); }

  function buildPreviewMesh(sts, closed, reg) {
    const T = THREE();
    const pos = [];
    const rings = sts.map(st => { const o = reg.outer.map(q => place(st, q)); const h = reg.hole ? reg.hole.map(q => place(st, q)) : null; return { o, h, all: h ? o.concat(h) : o }; });
    const tri = (a, b, c) => { pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]); };
    const nR = rings.length;
    const spans = closed ? nR - 1 : nR - 1; // closed station list repeats first at end
    for (let i = 0; i < spans; i++) {
      const A = rings[i], B = rings[i + 1];
      const no = A.o.length;
      for (let j = 0; j < no; j++) {
        const k = (j + 1) % no;
        tri(A.o[j], B.o[j], B.o[k]); tri(A.o[j], B.o[k], A.o[k]);
      }
      if (A.h) {
        const nh = A.h.length;
        for (let j = 0; j < nh; j++) {
          const k = (j + 1) % nh;
          tri(A.h[j], B.h[k], B.h[j]); tri(A.h[j], A.h[k], B.h[k]);
        }
      }
    }
    if (!closed) {
      for (const [R, flip] of [[rings[0], false], [rings[nR - 1], true]] ) {
        const capTris = capTriangles(reg);
        for (const [a, b, c] of capTris) {
          const pa = R.all[a], pb = R.all[b], pc = R.all[c];
          if (flip) tri(pa, pc, pb); else tri(pa, pb, pc);
        }
      }
    }
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    return g;
  }

  // Ear clipping of outer ring with optional hole bridged in.
  function capTriangles(reg) {
    let outer = reg.outer.map((p, i) => ({ p, i }));
    if (area2(reg.outer) < 0) outer.reverse();
    let idx = outer.map(o => o.i);
    const pts = reg.outer.slice();
    if (reg.hole) {
      let hole = reg.hole.map((p, i) => ({ p, i: reg.outer.length + i }));
      if (area2(reg.hole) > 0) hole.reverse();
      reg.hole.forEach(p => pts.push(p));
      // bridge: hole vertex with max x to nearest outer vertex to its right
      let hi = 0; hole.forEach((h, i) => { if (h.p[0] > hole[hi].p[0]) hi = i; });
      const hp = hole[hi].p;
      let oi = 0, best = Infinity;
      idx.forEach((id, i) => { const d = Math.hypot(pts[id][0] - hp[0], pts[id][1] - hp[1]); if (d < best) { best = d; oi = i; } });
      const merged = [];
      for (let i = 0; i <= oi; i++) merged.push(idx[i]);
      for (let k = 0; k <= hole.length; k++) merged.push(hole[(hi + k) % hole.length].i);
      for (let i = oi; i < idx.length; i++) merged.push(idx[i]);
      idx = merged;
    }
    const tris = [];
    const crossZ = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const inTri = (p, a, b, c) => { const d1 = crossZ(a, b, p), d2 = crossZ(b, c, p), d3 = crossZ(c, a, p); const neg = d1 < 0 || d2 < 0 || d3 < 0, posv = d1 > 0 || d2 > 0 || d3 > 0; return !(neg && posv); };
    let guard = 0;
    while (idx.length > 3 && guard++ < 5000) {
      let clipped = false;
      for (let i = 0; i < idx.length; i++) {
        const a = idx[(i + idx.length - 1) % idx.length], b = idx[i], c = idx[(i + 1) % idx.length];
        if (crossZ(pts[a], pts[b], pts[c]) <= 1e-12) continue;
        let any = false;
        for (const q of idx) { if (q === a || q === b || q === c) continue; if (inTri(pts[q], pts[a], pts[b], pts[c]) && Math.abs(crossZ(pts[a], pts[b], pts[q])) > 1e-12) { any = true; break; } }
        if (any) continue;
        tris.push([a, b, c]); idx.splice(i, 1); clipped = true; break;
      }
      if (!clipped) { idx.splice(1, 1); }
    }
    if (idx.length === 3) tris.push([idx[0], idx[1], idx[2]]);
    return tris;
  }

  let lastInfo = { stations: 0, length: 0, tris: 0, error: null };

  let hiddenEditPart = null; // { id, meshVis, edgesVis }
  function restoreEditPartVisibility() {
    if (!hiddenEditPart) return;
    const pm = C().getPartMeshes ? C().getPartMeshes() : null;
    const en = pm && pm.get ? pm.get(hiddenEditPart.id) : null;
    if (en) {
      if (en.mesh) en.mesh.visible = hiddenEditPart.meshVis;
      if (en.edges) en.edges.visible = hiddenEditPart.edgesVis;
    }
    hiddenEditPart = null;
  }
  function syncEditPartVisibility() {
    const want = (state.open && state.edit && state.edit.partId) ? state.edit.partId : null;
    if (!want) { restoreEditPartVisibility(); return; }
    if (hiddenEditPart && hiddenEditPart.id !== want) restoreEditPartVisibility();
    const pm = C().getPartMeshes ? C().getPartMeshes() : null;
    const en = pm && pm.get ? pm.get(want) : null;
    if (!en) return;
    if (!hiddenEditPart) {
      hiddenEditPart = { id: want, meshVis: en.mesh ? en.mesh.visible : true, edgesVis: en.edges ? en.edges.visible : true };
    }
    if (en.mesh) en.mesh.visible = false;
    if (en.edges) en.edges.visible = false;
  }

  function updatePreview() {
    const T = THREE();
    if (!state.open || !T) { clearGroup(); return; }
    syncEditPartVisibility();
    const g = ensureGroup();
    if (!g) return;
    clearGroup();
    const all = prepareAllPaths();
    const info = panel && panel.querySelector('.pp-status');
    if (all.error) { lastInfo = { stations: 0, length: 0, tris: 0, error: all.error }; if (info) info.textContent = all.error; return; }
    const reg = profileRegion();
    const colors = { new: 0x3b82f6, add: 0x22a35a, remove: 0xef4444, intersect: 0xa855f7 };
    const pathColors = [0xf59e0b, 0x22d3ee, 0xa3e635, 0xf472b6, 0xc084fc, 0xfb7185];
    let stationsN = 0, lengthN = 0, trisN = 0;
    const mk = (p, col) => { const m = new T.Mesh(new T.SphereGeometry(1, 12, 8), new T.MeshBasicMaterial({ color: col, depthTest: false })); m.position.set(p[0], p[1], p[2]); m.renderOrder = 31; m.userData.marker = true; g.add(m); };
    all.paths.forEach((pp, pi) => {
      const sts = stations(pp.path, pp.closed, state.twist_turns);
      const geom = buildPreviewMesh(sts, pp.closed, reg);
      const mat = new T.MeshStandardMaterial({ color: colors[state.mode] || 0x3b82f6, transparent: true, opacity: 0.62, roughness: 0.45, metalness: 0.05, side: T.DoubleSide, depthWrite: false });
      const mesh = new T.Mesh(geom, mat);
      mesh.renderOrder = 20;
      g.add(mesh);
      const pathPts = pp.path.map(p => new T.Vector3(p[0], p[1], p[2]));
      if (pp.closed) pathPts.push(pathPts[0].clone());
      const hi = pathColors[pi % pathColors.length];
      const pathLine = new T.Line(new T.BufferGeometry().setFromPoints(pathPts), new T.LineBasicMaterial({ color: hi, depthTest: false }));
      pathLine.renderOrder = 30;
      g.add(pathLine);
      // Extra highlight so every selected path stays obvious even in a busy view.
      const glow = new T.Line(new T.BufferGeometry().setFromPoints(pathPts.map(p => p.clone())), new T.LineBasicMaterial({ color: 0xfef08a, depthTest: false, transparent: true, opacity: 0.95 }));
      glow.renderOrder = 29;
      g.add(glow);
      if (!pp.closed) { mk(pp.path[0], 0x16a34a); mk(pp.path[pp.path.length - 1], 0xdc2626); }
      if (state.stations) {
        const cnt = Math.max(2, Math.min(40, state.station_count));
        const L = pathLength(pp.path, pp.closed);
        const linePos = [];
        for (let i = 0; i < cnt; i++) {
          const f = pp.closed ? i / cnt : i / (cnt - 1);
          const s = f * L;
          let best = sts[0];
          for (const st of sts) if (Math.abs(st.s - s) < Math.abs(best.s - s)) best = st;
          const p = pointAt(pp.path, pp.closed, s);
          const st = { ...best, p };
          for (const loop of [reg.outer, reg.hole]) {
            if (!loop) continue;
            for (let j = 0; j < loop.length; j++) {
              const a = place(st, loop[j]), b = place(st, loop[(j + 1) % loop.length]);
              linePos.push(a[0], a[1], a[2], b[0], b[1], b[2]);
            }
          }
        }
        const sg = new T.BufferGeometry();
        sg.setAttribute('position', new T.Float32BufferAttribute(linePos, 3));
        const rings = new T.LineSegments(sg, new T.LineBasicMaterial({ color: 0x0ea5e9, transparent: true, opacity: 0.75, depthTest: false }));
        rings.renderOrder = 32;
        g.add(rings);
      }
      stationsN += sts.length;
      lengthN += pathLength(pp.path, pp.closed);
      trisN += geom.getAttribute('position').count / 3;
    });
    scaleMarkers();
    lastInfo = { stations: stationsN, length: lengthN, tris: trisN, error: reg.warn };
    if (info) {
      const n = all.paths.length;
      const L = lastInfo.length;
      const prefix = n > 1 ? (n + ' paths \u00b7 ') : 'Path ';
      info.textContent = reg.warn ? reg.warn : `${prefix}${fmtNum(L)} ${unitLbl()} \u00b7 ${stationsN} stations \u00b7 live preview`;
    }
  }

  function scaleMarkers() {
    if (!group) return;
    const cam = C().camera;
    if (!cam) return;
    for (const ch of group.children) {
      if (ch.userData && ch.userData.marker) {
        const d = cam.position.distanceTo(ch.position);
        const s = Math.max(0.3, d * 0.008);
        ch.scale.setScalar(s);
      }
    }
  }

  // ---------------- picking ----------------
  function candidateSegments() {
    const out = [];
    const pm = C().getPartMeshes ? C().getPartMeshes() : null;
    const st = C().getState ? C().getState() : null;
    const vis = new Map((st && st.parts ? st.parts : []).map(p => [p.id, p.visible !== false]));
    if (pm && pm.forEach) {
      pm.forEach((entry, id) => {
        if (vis.has(id) && !vis.get(id)) return;
        const e = entry && entry.edges;
        if (!e || !e.geometry) return;
        const attr = e.geometry.getAttribute('position');
        if (!attr) return;
        e.updateMatrixWorld();
        const T = THREE();
        const va = new T.Vector3(), vb = new T.Vector3();
        for (let i = 0; i + 1 < attr.count; i += 2) {
          va.fromBufferAttribute(attr, i).applyMatrix4(e.matrixWorld);
          vb.fromBufferAttribute(attr, i + 1).applyMatrix4(e.matrixWorld);
          out.push({ a: [va.x, va.y, va.z], b: [vb.x, vb.y, vb.z], key: 'p:' + id + ':' + i });
        }
      });
    }
    const scene = C().scene;
    if (scene) {
      scene.traverse(obj => {
        if (!obj.isLine || obj.userData == null || obj.userData.sketchId == null || !obj.visible) return;
        const attr = obj.geometry.getAttribute('position');
        if (!attr) return;
        obj.updateMatrixWorld();
        const T = THREE();
        for (let i = 0; i + 1 < attr.count; i++) {
          const va = new T.Vector3().fromBufferAttribute(attr, i).applyMatrix4(obj.matrixWorld);
          const vb = new T.Vector3().fromBufferAttribute(attr, i + 1).applyMatrix4(obj.matrixWorld);
          out.push({ a: [va.x, va.y, va.z], b: [vb.x, vb.y, vb.z], key: 's:' + obj.userData.sketchId + ':' + i });
        }
      });
    }
    return out;
  }

  function pickSegmentAt(ev) {
    const canvas = C().renderer && C().renderer.domElement;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
    let best = null, bestD = 9;
    for (const s of candidateSegments()) {
      let pa, pb;
      try { pa = C().projectToScreen(s.a); pb = C().projectToScreen(s.b); } catch (_) { continue; }
      if (!pa || !pb) continue;
      const ax = pa.x ?? pa[0], ay = pa.y ?? pa[1], bx = pb.x ?? pb[0], by = pb.y ?? pb[1];
      if (![ax, ay, bx, by].every(Number.isFinite)) continue;
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      let t = l2 > 1e-9 ? ((mx - ax) * dx + (my - ay) * dy) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(mx - (ax + dx * t), my - (ay + dy * t));
      if (d < bestD) { bestD = d; best = s; }
    }
    return best;
  }

  function sameSeg(x, y) {
    const tol = 1e-3;
    return (dist(x.a, y.a) < tol && dist(x.b, y.b) < tol) || (dist(x.a, y.b) < tol && dist(x.b, y.a) < tol);
  }

  function segConnected(seg, list) {
    const tol = 1e-3;
    return list.some(s => dist(s.a, seg.a) < tol || dist(s.b, seg.a) < tol || dist(s.a, seg.b) < tol || dist(s.b, seg.b) < tol);
  }

  function partIdFromKey(key) {
    if (typeof key !== 'string' || !key.startsWith('p:')) return null;
    const j = key.indexOf(':', 2);
    return j > 2 ? key.slice(2, j) : null;
  }

  // CC-133: Automatic tangent-chain expansion along smooth curved/twisted part edges.
  // Walks forward from seedSeg.b and backward from seedSeg.a across same-part segments,
  // continuing while there is a unique smooth continuation (turning angle <= maxAngleDeg).
  function expandTangentChain(seedSeg, allPartSegs, maxAngleDeg = 28) {
    if (!seedSeg || !allPartSegs || !allPartSegs.length) return seedSeg ? [seedSeg] : [];
    const pid = seedSeg.partId || partIdFromKey(seedSeg.key);
    const pool = pid
      ? allPartSegs.filter(s => (s.partId || partIdFromKey(s.key)) === pid && dist(s.a, s.b) > 1e-6)
      : allPartSegs.filter(s => dist(s.a, s.b) > 1e-6);
    if (pool.length <= 1) return [seedSeg];
    const cosMin = Math.cos(maxAngleDeg * Math.PI / 180);
    const tol = 1e-3;
    const used = new Array(pool.length).fill(false);
    const seedIdx = pool.findIndex(s => sameSeg(s, seedSeg));
    if (seedIdx >= 0) used[seedIdx] = true;

    const walk = (startPt, startDir, stopPt) => {
      const added = [];
      let pt = startPt;
      let dir = startDir;
      if (!dir) return added;
      for (let step = 0; step < pool.length; step++) {
        const smooth = [];
        for (let i = 0; i < pool.length; i++) {
          if (used[i]) continue;
          const s = pool[i];
          let nextPt = null;
          if (dist(s.a, pt) < tol) nextPt = s.b;
          else if (dist(s.b, pt) < tol) nextPt = s.a;
          else continue;
          const d = unit(sub(nextPt, pt));
          if (!d) continue;
          const c = dot(dir, d);
          if (c >= cosMin) smooth.push({ i, s, nextPt, d, c });
        }
        // Stop cleanly at sharp corners (0 smooth) or T-junctions with competing smooth branches (>1).
        if (smooth.length !== 1) break;
        const pick = smooth[0];
        used[pick.i] = true;
        added.push(pick.s);
        pt = pick.nextPt;
        dir = pick.d;
        if (stopPt && dist(pt, stopPt) < tol) break;
      }
      return added;
    };

    const fwdDir = unit(sub(seedSeg.b, seedSeg.a));
    const bwdDir = unit(sub(seedSeg.a, seedSeg.b));
    const fwd = walk(seedSeg.b, fwdDir, seedSeg.a);
    const closedLoop = fwd.length > 0 && (dist(fwd[fwd.length - 1].a, seedSeg.a) < tol || dist(fwd[fwd.length - 1].b, seedSeg.a) < tol);
    const bwd = closedLoop ? [] : walk(seedSeg.a, bwdDir, seedSeg.b);
    return [...bwd.reverse(), seedSeg, ...fwd];
  }

  function toggleSegment(seg, mods) {
    const additive = !!(mods && (mods.shift || mods.ctrl || mods.meta));
    if (state.sample) {
      state.sample = null;
      state.paths = [];
      state.segs = [];
      state.path = [];
      state.closed = false;
    } else if ((!state.paths || !state.paths.length) && state.segs.length) {
      replacePathsFromSegList(state.segs);
    }
    const allSegs = candidateSegments();
    const pid = seg.partId || partIdFromKey(seg.key);
    let groupSegs;
    if (pid) groupSegs = expandTangentChain(seg, allSegs, 28);
    else if (additive && sketchIdFromKey(seg.key)) groupSegs = expandSketchChain(seg, allSegs);
    else groupSegs = [seg];

    const hit = pathIndexContaining(seg, groupSegs);
    if (hit >= 0) {
      if (additive) {
        // Shift/Ctrl on an already selected path removes that whole line / polyline.
        state.paths.splice(hit, 1);
        state.activePath = Math.max(0, Math.min(state.activePath, state.paths.length - 1));
      } else {
        const kept = state.paths[hit].segs.filter(s => !groupSegs.some(g => sameSeg(s, g)));
        if (!kept.length) state.paths.splice(hit, 1);
        else state.paths[hit] = makePathFromSegs(kept);
        state.activePath = Math.max(0, Math.min(hit, state.paths.length - 1));
      }
    } else if (additive) {
      const conn = state.paths.findIndex(p => groupSegs.some(g => segConnected(g, p.segs)));
      if (conn >= 0) {
        const segs = state.paths[conn].segs.slice();
        for (const g of groupSegs) if (!segs.some(s => sameSeg(s, g))) segs.push(g);
        state.paths[conn] = makePathFromSegs(segs);
        state.activePath = conn;
        mergeTouchingPaths();
      } else {
        state.paths.push(makePathFromSegs(groupSegs));
        state.activePath = state.paths.length - 1;
      }
    } else if (!state.paths.length) {
      state.paths = [makePathFromSegs(groupSegs)];
      state.activePath = 0;
    } else {
      const conn = state.paths.findIndex(p => groupSegs.some(g => segConnected(g, p.segs)));
      if (conn >= 0) {
        const segs = state.paths[conn].segs.slice();
        for (const g of groupSegs) if (!segs.some(s => sameSeg(s, g))) segs.push(g);
        state.paths[conn] = makePathFromSegs(segs);
        state.activePath = conn;
        mergeTouchingPaths();
      } else {
        // CC-133: clicking an edge that does not touch the current path starts a NEW path on that edge
        // instead of appending a disconnected segment that the chain would ignore (path "jumping back").
        state.paths = [makePathFromSegs(groupSegs)];
        state.activePath = 0;
      }
    }
    state.sample = null;
    setActiveFromPaths();
    const unused = (state.paths || []).reduce((n, p) => n + (p.unused || 0), 0);
    syncPathInfo(unused);
    updateHint();
    schedulePreview();
  }

  function useSelectedEdges() {
    const segs = selectionSegments();
    if (!segs.length) { toast('Select one or more part edges first, or click edges in the view', true); return; }
    loadSegments(segs);
    syncPathInfo(0);
    updateHint();
    schedulePreview();
  }

  function setSample(kind) {
    const s = samplePath(kind);
    state.segs = [];
    state.paths = [];
    state.activePath = 0;
    state.sample = kind;
    state.path = s.path; state.closed = s.closed;
    syncPathInfo(0);
    updateHint();
    schedulePreview();
  }

  function syncPathInfo(unused) {
    if (!panel) return;
    const el = panel.querySelector('.pp-path-info');
    if (!el) return;
    const n = pathCount();
    if (state.sample) el.textContent = 'Sample path: ' + ({ straight: 'Straight', elbow: '90\u00b0 Elbow', ubend: 'U-Bend', helix: 'Helix' }[state.sample] || state.sample);
    else if (!n) el.textContent = 'No path yet \u2014 click edges or pick a sample. Shift/Ctrl-click adds another line.';
    else {
      const segsN = state.segs.length;
      const pathLbl = n + ' path' + (n === 1 ? '' : 's') + ' selected';
      const detail = n === 1
        ? `${segsN} edge segment${segsN === 1 ? '' : 's'} \u00b7 ${state.closed ? 'closed loop' : state.path.length + ' points'}`
        : `${segsN} edge segment${segsN === 1 ? '' : 's'}`;
      el.textContent = `${pathLbl} \u00b7 ${detail}${unused ? ' \u00b7 ' + unused + ' not connected (ignored)' : ''}`;
    }
    const badge = panel.querySelector('.pp-path-count');
    if (badge) {
      badge.textContent = n ? (n + ' path' + (n === 1 ? '' : 's')) : '0 paths';
      badge.classList.toggle('has-paths', n > 0);
      badge.classList.toggle('multi', n > 1);
    }
    panel.querySelectorAll('[data-sample]').forEach(b => b.classList.toggle('active', b.dataset.sample === state.sample));
  }

  function toast(msg, err) { try { C().showToast(msg, !!err); } catch (_) {} }

  // ---------------- panel ----------------
  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function lenField(id, label, mm, opts = {}) {
    return `<label class="pp-field"><span>${label}</span><span class="pp-inwrap"><input type="text" inputmode="decimal" data-len="${id}" value="${esc(fmtNum(mm))}" ${opts.signed ? 'data-signed="1"' : ''}><em class="pp-u">${unitLbl()}</em></span></label>`;
  }
  function numField(id, label, v, attrs = '') {
    return `<label class="pp-field"><span>${label}</span><span class="pp-inwrap"><input type="text" inputmode="decimal" data-num="${id}" value="${esc(v)}" ${attrs}></span></label>`;
  }
  function slider(id, label, v, min, max, step, suffix) {
    return `<div class="pp-slider"><div class="pp-slider-top"><span>${label}</span><b data-out="${id}">${esc(v)}${suffix || ''}</b></div><input type="range" data-range="${id}" min="${min}" max="${max}" step="${step}" value="${v}"></div>`;
  }

  function profileFields() {
    const p = state.profile;
    switch (p.shape) {
      case 'circle': return lenField('diameter', 'Diameter', p.diameter);
      case 'arc': return lenField('diameter', 'Diameter', p.diameter) + lenField('thickness', 'Thickness', p.thickness) + slider('arc_sweep_deg', 'Sweep angle', p.arc_sweep_deg, 1, 360, 1, '\u00b0');
      case 'polygon': return numField('sides', 'Sides (3\u201364)', p.sides, 'min="3" max="64" step="1"') + lenField('diameter', 'Diameter', p.diameter) + slider('dent_pct', 'Dent (+) / Bulge (\u2212) %', p.dent_pct, -100, 95, 1, '%');
      case 'rectangle': return lenField('width', 'Width', p.width) + lenField('height', 'Height', p.height) + slider('end_dent_pct', 'End dent (+) / bulge (\u2212) %', p.end_dent_pct, -100, 95, 1, '%');
      case 'slot': return lenField('length', 'Length', p.length) + lenField('width', 'Width', p.width) +
        `<label class="pp-check"><input type="checkbox" data-chk="flat_end" ${p.flat_end ? 'checked' : ''}> Flat end</label>` +
        (p.flat_end ? `<label class="pp-check"><input type="checkbox" data-chk="swap_flat_end" ${p.swap_flat_end ? 'checked' : ''}> Flat end on other side</label>` : '');
      case 'round_over': return lenField('diameter', 'Diameter (2 \u00d7 radius)', p.diameter) + lenField('round_height', 'Height', p.round_height) +
        `<label class="pp-check"><input type="checkbox" data-chk="round_flip" ${p.round_flip ? 'checked' : ''}> Round on the other side</label>`;
    }
    return '';
  }

  function partsOptions() {
    const st = C().getState ? C().getState() : null;
    let parts = (st && st.parts) || [];
    if (state.edit && (!state.edit.rec || !state.edit.rec.before)) {
      parts = parts.filter(p => p.id !== state.edit.partId);
    }
    if (!state.target || !parts.some(p => p.id === state.target)) {
      const sel = C().getSelectedPartId ? C().getSelectedPartId() : null;
      state.target = (sel && parts.some(p => p.id === sel)) ? sel : (parts[0] ? parts[0].id : null);
    }
    return parts.map(p => `<option value="${esc(p.id)}" ${p.id === state.target ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  }

  function twistyBadges() {
    const hBadge = state.hollow ? (fmtNum(state.wall) + ' ' + unitLbl() + (state.wall_outside ? ' out' : ' in')) : '';
    const oParts = [];
    if (Math.abs(state.twist_turns) > 1e-6) oParts.push(state.twist_turns + 't');
    if (Math.abs(state.rotate_deg) > 1e-6) oParts.push(state.rotate_deg + '\u00b0');
    if (Math.abs(state.offset_x) > 1e-6 || Math.abs(state.offset_y) > 1e-6) oParts.push('offset');
    const tParts = [];
    if (Math.abs(state.trim_from) > 1e-6 || Math.abs(state.trim_to - 100) > 1e-6) tParts.push(state.trim_from + '\u2013' + state.trim_to + '%');
    if (Math.abs(state.extend_start) > 1e-6 || Math.abs(state.extend_end) > 1e-6) tParts.push('ends');
    return { hollow: hBadge, orient: oParts.join(' \u00b7 '), trim: tParts.join(' \u00b7 ') };
  }

  function twistyHead(key, label, badge) {
    const open = !!state.sec[key];
    return '<button type="button" class="pp-twisty' + (open ? ' open' : '') + '" data-twisty="' + key + '" aria-expanded="' + open + '">' +
      '<span class="pp-tw-arr">' + (open ? '\u25be' : '\u25b8') + '</span>' +
      '<span class="pp-tw-lbl">' + label + '</span>' +
      (badge ? '<span class="pp-tw-badge">' + esc(badge) + '</span>' : '') +
      '</button>';
  }

  function renderPanel() {
    if (!panel) return;
    const shapes = [['circle', 'Circle'], ['arc', 'Arc'], ['polygon', 'Polygon / Star'], ['rectangle', 'Rectangle'], ['slot', 'Slot'], ['round_over', 'Round-over']];
    const badges = twistyBadges();
    const showHollowBody = state.sec.hollow || state.hollow;
    const editNote = state.edit ? ('<div class="pp-edit-note">' + esc(state.edit.note || ('Editing ' + (state.edit.name || 'PolyPipe') + ' \u2014 adjust settings, then Update PolyPipe')) + '</div>') : '';
    const shapesHtml = shapes.map(([k, n]) => '<button type="button" data-shape="' + k + '" class="' + (state.profile.shape === k ? 'active' : '') + '">' + n + '</button>').join('');
    panel.innerHTML =
      '<div class="pp-head hud-title">' +
        '<span class="pp-ico">' + ICON + '</span>' +
        '<div class="pp-titles"><div class="pp-title">' + (state.edit ? 'Edit PolyPipe' : 'PolyPipe') + '</div><div class="pp-sub" title="' + esc(CREDIT) + '">' + esc(CREDIT) + '</div></div>' +
        '<button type="button" class="pp-x" title="Close (Esc)" aria-label="Close">\u00d7</button>' +
      '</div>' +
      editNote +
      '<div class="pp-sec">' +
        '<div class="pp-sec-h">Path <span class="pp-path-count">0 paths</span></div>' +
        '<div class="pp-path-info"></div>' +
        '<div class="pp-path-hint">Shift-click or Ctrl-click to add or remove a separate line</div>' +
        '<div class="pp-samples">' +
          '<button type="button" data-sample="straight">Straight</button>' +
          '<button type="button" data-sample="elbow">90\u00b0 Elbow</button>' +
          '<button type="button" data-sample="ubend">U-Bend</button>' +
          '<button type="button" data-sample="helix">Helix</button>' +
        '</div>' +
        '<div class="pp-row2">' +
          '<button type="button" class="pp-mini" data-act="use-sel">Use selected</button>' +
          '<button type="button" class="pp-mini" data-act="clear-path">Clear</button>' +
          '<label class="pp-check pp-check-inline"><input type="checkbox" data-top="reverse"' + (state.reverse ? ' checked' : '') + '> Reverse</label>' +
        '</div>' +
      '</div>' +
      '<div class="pp-sec">' +
        '<div class="pp-sec-h">Profile shape</div>' +
        '<div class="pp-shapes">' + shapesHtml + '</div>' +
        '<div class="pp-grid">' + profileFields() + '</div>' +
      '</div>' +
      '<div class="pp-sec pp-toggles-sec">' +
        '<div class="pp-inline-checks">' +
          '<label class="pp-check"><input type="checkbox" data-top="hollow"' + (state.hollow ? ' checked' : '') + '> Hollow</label>' +
          '<label class="pp-check"><input type="checkbox" data-top="stations"' + (state.stations ? ' checked' : '') + '> Show profile stations</label>' +
        '</div>' +
        (state.stations ? '<div class="pp-grid pp-subgrid">' + numField('station_count', 'Stations', state.station_count, 'min="2" max="40" step="1"') + '</div>' : '') +
      '</div>' +
      '<div class="pp-sec pp-twisty-sec">' +
        twistyHead('hollow', 'Hollow / Wall', badges.hollow) +
        (showHollowBody ? '<div class="pp-tw-body"><div class="pp-grid">' + lenField('wall', 'Wall thickness', state.wall) + '</div><div class="pp-seg"><button type="button" data-wall="in" class="' + (!state.wall_outside ? 'active' : '') + '">Wall inside</button><button type="button" data-wall="out" class="' + (state.wall_outside ? 'active' : '') + '">Wall outside</button></div></div>' : '') +
        twistyHead('orient', 'Twist &amp; Rotate', badges.orient) +
        (state.sec.orient ? '<div class="pp-tw-body"><div class="pp-grid">' + numField('rotate_deg', 'Rotate \u00b0', state.rotate_deg, 'step="5"') + numField('twist_turns', 'Twist (turns)', state.twist_turns, 'step="0.25"') + lenField('offset_x', 'Offset X', state.offset_x, { signed: true }) + lenField('offset_y', 'Offset Y', state.offset_y, { signed: true }) + '</div></div>' : '') +
        twistyHead('trim', 'Trim / Extend Ends', badges.trim) +
        (state.sec.trim ? '<div class="pp-tw-body"><div class="pp-grid">' + numField('trim_from', 'From %', state.trim_from, 'min="0" max="100" step="1"') + numField('trim_to', 'To %', state.trim_to, 'min="0" max="100" step="1"') + lenField('extend_start', 'Start (+ext/\u2212short)', state.extend_start, { signed: true }) + lenField('extend_end', 'End (+ext/\u2212short)', state.extend_end, { signed: true }) + '</div></div>' : '') +
      '</div>' +
      '<div class="pp-sec">' +
        '<div class="pp-sec-h">Result</div>' +
        '<div class="pp-seg pp-modes">' +
          '<button type="button" data-mode="new" class="' + (state.mode === 'new' ? 'active' : '') + '">New Part</button>' +
          '<button type="button" data-mode="add" class="' + (state.mode === 'add' ? 'active' : '') + '">Add</button>' +
          '<button type="button" data-mode="remove" class="' + (state.mode === 'remove' ? 'active' : '') + '">Remove</button>' +
          '<button type="button" data-mode="intersect" class="' + (state.mode === 'intersect' ? 'active' : '') + '">Intersect</button>' +
        '</div>' +
        (state.mode !== 'new' ? '<label class="pp-field pp-target"><span>Target part</span><select data-target>' + partsOptions() + '</select></label>' : '') +
      '</div>' +
      '<div class="pp-status"></div>' +
      '<div class="pp-actions">' +
        '<button type="button" class="pp-btn" data-act="cancel">Cancel</button>' +
        '<button type="button" class="pp-btn pp-primary" data-act="create">' + (state.edit ? 'Update PolyPipe' : 'Create PolyPipe') + '</button>' +
      '</div>';
    syncPathInfo(0);
    updatePreview();
  }
  function refreshProfileFields() { renderPanel(); }

  function onPanelInput(e) {
    const t = e.target;
    if (!(t instanceof HTMLElement)) return;
    if (t.dataset.len) {
      const v = parseLen(t.value);
      if (!Number.isFinite(v)) return;
      setLen(t.dataset.len, v);
      schedulePreview();
    } else if (t.dataset.num) {
      const v = window.ChipCADExpr?.evalNumberOrNaN ? window.ChipCADExpr.evalNumberOrNaN(t.value) : parseFloat(t.value);
      if (!Number.isFinite(v)) return;
      setNum(t.dataset.num, v);
      schedulePreview();
    } else if (t.dataset.range) {
      const v = parseFloat(t.value);
      state.profile[t.dataset.range] = v;
      const out = panel.querySelector(`[data-out="${t.dataset.range}"]`);
      if (out) out.textContent = v + (t.dataset.range.endsWith('pct') ? '%' : '\u00b0');
      schedulePreview();
    } else if (t.dataset.target !== undefined && t.tagName === 'SELECT') {
      state.target = t.value;
    }
  }
  function setLen(id, mm) {
    if (id === 'wall') state.wall = mm;
    else if (['offset_x', 'offset_y', 'extend_start', 'extend_end'].includes(id)) state[id] = mm;
    else state.profile[id] = mm;
  }
  function setNum(id, v) {
    if (id === 'sides') state.profile.sides = Math.max(3, Math.min(64, Math.round(v)));
    else if (id === 'station_count') state.station_count = Math.max(2, Math.min(40, Math.round(v)));
    else if (id in state.profile) state.profile[id] = v;
    else state[id] = v;
  }

  function onPanelChange(e) {
    const t = e.target;
    if (!(t instanceof HTMLInputElement)) return;
    if (t.dataset.chk) {
      state.profile[t.dataset.chk] = t.checked;
      if (t.dataset.chk === 'flat_end') renderPanel(); else schedulePreview();
    } else if (t.dataset.top) {
      state[t.dataset.top] = t.checked;
      if (t.dataset.top === 'hollow') state.sec.hollow = t.checked;
      if (t.dataset.top === 'hollow' || t.dataset.top === 'stations') renderPanel(); else schedulePreview();
    }
  }

  function onPanelClick(e) {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.classList.contains('pp-x') || b.dataset.act === 'cancel') { close(); return; }
    if (b.dataset.act === 'create') { if (state.edit) updateEdited(); else create(); return; }
    if (b.dataset.act === 'use-sel') { useSelectedEdges(); return; }
    if (b.dataset.act === 'clear-path') { clearPathState(); syncPathInfo(0); updateHint(); schedulePreview(); return; }
    if (b.dataset.sample) { setSample(b.dataset.sample); return; }
    if (b.dataset.shape) { state.profile.shape = b.dataset.shape; refreshProfileFields(); return; }
    if (b.dataset.wall) { state.wall_outside = b.dataset.wall === 'out'; renderPanel(); return; }
    if (b.dataset.twisty) { const k = b.dataset.twisty; state.sec[k] = !state.sec[k]; if (k === 'hollow' && !state.sec.hollow) state.hollow = false; renderPanel(); return; }
    if (b.dataset.mode) { state.mode = b.dataset.mode; renderPanel(); return; }
  }

  function requestBody() {
    const list = selectedPathList();
    const first = list[0] || { path: state.path, closed: state.closed };
    const body = {
      path: first.path, closed: first.closed, reverse: state.reverse,
      profile: state.profile,
      hollow: state.hollow, wall: state.wall, wall_outside: state.wall_outside,
      rotate_deg: state.rotate_deg, offset_x: state.offset_x, offset_y: state.offset_y, twist_turns: state.twist_turns,
      trim_from: state.trim_from, trim_to: state.trim_to, extend_start: state.extend_start, extend_end: state.extend_end,
      mode: state.mode, target_part_id: state.mode === 'new' ? null : state.target,
    };
    if (list.length > 1) body.paths = list.map(p => ({ path: p.path, closed: p.closed }));
    return body;
  }

  async function create() {
    const all = prepareAllPaths();
    if (all.error) { toast(all.error, true); return null; }
    if (state.mode !== 'new' && !state.target) { toast('Choose a target part', true); return null; }
    const btn = panel && panel.querySelector('[data-act="create"]');
    if (btn) { btn.disabled = true; btn.textContent = 'Creating\u2026'; }
    let res = null;
    const body = requestBody();
    const before = state.mode !== 'new' ? await getProject() : null;
    try {
      res = await C().apiCall('/api/parts/polypipe', { method: 'POST', body: JSON.stringify(body) });
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Create PolyPipe'; }
    }
    if (res && res.id) {
      const n = (res.ids && res.ids.length) ? res.ids.length : all.paths.length;
      toast(n > 1 ? (n + ' PolyPipes created') : 'PolyPipe created');
      try { await rememberPolyPipe(res, body, before, selectedPathList()); } catch (e) { console.warn('PolyPipe metadata', e); }
      // CC-133: forget the finished path so the next PolyPipe starts clean on whatever edge is picked next.
      clearPathState();
      state.createdSinceOpen = true;
      close();
    }
    return res;
  }

  function buildPanel() {
    if (panel) return panel;
    panel = document.createElement('div');
    panel.id = 'polypipe-panel';
    panel.className = 'pp-panel float-hud hidden';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'PolyPipe');
    const host = document.getElementById('viewport-wrap') || document.body;
    host.appendChild(panel);
    panel.addEventListener('input', onPanelInput);
    panel.addEventListener('change', onPanelChange);
    panel.addEventListener('click', onPanelClick);
    panel.addEventListener('pointerdown', e => e.stopPropagation());
    panel.addEventListener('keydown', e => {
      if (e.key === 'Enter' && e.target instanceof HTMLInputElement) { e.preventDefault(); e.target.blur(); }
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
      e.stopPropagation();
    });
    return panel;
  }

  // ---------------- viewport click capture ----------------
  function onPointerDown(e) { if (e.button === 0) downPt = [e.clientX, e.clientY]; }
  function onPointerUp(e) {
    if (!state.open || e.button !== 0 || !downPt) return;
    const moved = Math.hypot(e.clientX - downPt[0], e.clientY - downPt[1]);
    downPt = null;
    if (moved > 4) return;
    const seg = pickSegmentAt(e);
    if (!seg) return;
    e.stopPropagation();
    e.stopImmediatePropagation();
    e.preventDefault();
    suppressClickUntil = performance.now() + 400;
    toggleSegment(seg, { shift: e.shiftKey, ctrl: e.ctrlKey, meta: e.metaKey });
  }
  let suppressClickUntil = 0;
  function onClickCapture(e) {
    if (state.open && performance.now() < suppressClickUntil) {
      suppressClickUntil = 0;
      e.stopPropagation();
      e.preventDefault();
    }
  }
  function onKey(e) {
    if (state.open && e.key === 'Escape' && !(e.target instanceof HTMLInputElement)) close();
  }

  function selectionSegments() {
    const sel = C().getSelection ? C().getSelection() : null;
    const edges = (sel && sel.edges) || [];
    const raw = edges.filter(e => e && e.a && e.b).map((e, i) => {
      const pid = e.partId || (sel && sel.partId) || null;
      return { a: [e.a.x, e.a.y, e.a.z], b: [e.b.x, e.b.y, e.b.z], partId: pid, key: pid ? ('p:' + pid + ':sel' + i) : ('sel:' + i) };
    });
    if (raw.length === 1 && raw[0].partId) {
      const expanded = expandTangentChain(raw[0], candidateSegments(), 28);
      if (expanded.length > 1) return expanded;
    }
    return raw;
  }

  // Load segments as the current selection. Disconnected groups become separate paths.
  function loadSegments(segs) {
    replacePathsFromSegList(segs || []);
    return { path: state.path, closed: state.closed, unused: 0 };
  }
  function clearPathState() {
    state.segs = []; state.path = []; state.closed = false; state.sample = null;
    state.paths = []; state.activePath = 0;
  }

  // CC-133: open PolyPipe on the currently selected edge(s) / sketch line(s), replacing any stale path.
  function openFromSelection(segs) {
    const use = (Array.isArray(segs) && segs.length) ? segs.map((s, i) => ({ a: s.a.slice(), b: s.b.slice(), key: 'sel:' + i })) : selectionSegments();
    if (use.length) pendingSegs = use;
    else pendingSegs = null;
    open();
  }
  let pendingSegs = null;
  let openingEdit = false;

  function open() {
    buildPanel();
    state.open = true;
    panel.classList.remove('hidden');
    const forced = pendingSegs; pendingSegs = null;
    if (!openingEdit) {
      state.edit = null;
      state.sec = { hollow: false, orient: false, trim: false };
      restoreEditPartVisibility();
    }
    openingEdit = false;
    if (state.edit) {
      syncEditPartVisibility();
      renderPanel();
      try { C().setHint('Edit PolyPipe: adjust the path / profile, then Update PolyPipe (Esc cancels)'); } catch (_) {}
      return;
    }
    const selSegs = forced || selectionSegments();
    if (selSegs.length) {
      // A current selection always wins over a stale previous path.
      loadSegments(selSegs);
    } else if (state.createdSinceOpen) {
      clearPathState();
    }
    state.createdSinceOpen = false;
    if (!state.path.length) setSampleSilent('elbow');
    renderPanel();
    updateHint();
  }
  function setSampleSilent(kind) { const s = samplePath(kind); state.sample = kind; state.paths = []; state.segs = []; state.path = s.path; state.closed = s.closed; }

  function close() {
    state.open = false;
    state.edit = null;
    restoreEditPartVisibility();
    if (panel) panel.classList.add('hidden');
    clearGroup();
    try { C().setHint('Click any planar face to Push / Pull.'); } catch (_) {}
  }

  // ---------------- CC-133: PolyPipe parameters remembered in scene_meta so History can re-edit ----------------
  const META_KEY = 'polypipes';
  const clone = (o) => JSON.parse(JSON.stringify(o));
  async function getProject() {
    try { const r = await fetch('/api/project/save', { cache: 'no-store' }); return await r.json(); } catch (_) { return null; }
  }
  async function postJson(url, body) {
    const r = await fetch(url, { method: 'POST', headers: body === undefined ? undefined : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || ('Error ' + r.status));
    return d;
  }
  function metaMap(proj) {
    const m = proj && proj.scene_meta && typeof proj.scene_meta === 'object' ? proj.scene_meta[META_KEY] : null;
    return (m && typeof m === 'object') ? m : {};
  }
  async function writeMeta(patch) {
    const st = C().getState ? C().getState() : null;
    const cur = (st && st.scene_meta && typeof st.scene_meta === 'object') ? { ...st.scene_meta } : {};
    cur[META_KEY] = { ...((cur[META_KEY] && typeof cur[META_KEY] === 'object') ? cur[META_KEY] : {}), ...patch };
    if (st) st.scene_meta = cur;
    await fetch('/api/scene/meta', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cur) });
  }
  const isBoolMode = (m) => { m = String(m || 'new').toLowerCase(); return !(m === 'new' || m === ''); };

  async function rememberPolyPipe(res, body, before, preparedPaths) {
    const proj = await getProject();
    if (!proj) return;
    const patch = {};
    if (!isBoolMode(body.mode)) {
      const ids = (res.ids && res.ids.length) ? res.ids : [res.id];
      ids.forEach((id, i) => {
        const req = clone(body);
        delete req.paths;
        const src = preparedPaths && preparedPaths[i];
        if (src) { req.path = clone(src.path); req.closed = !!src.closed; }
        patch[id] = { req, partId: id, mode: 'new' };
      });
    } else {
      const tid = res.id;
      const beforeTarget = before && (before.parts || []).find(p => p.id === tid);
      patch[tid] = { req: clone(body), partId: tid, mode: String(body.mode).toLowerCase(), before: beforeTarget ? clone(beforeTarget) : null };
      if (body.keep_pipe) {
        const oldIds = new Set(((before && before.parts) || []).map(p => p.id));
        const extra = (proj.parts || []).find(p => !oldIds.has(p.id));
        if (extra) patch[extra.id] = { req: { ...clone(body), mode: 'new', target_part_id: null }, partId: extra.id, mode: 'new' };
      }
    }
    await writeMeta(patch);
  }

  function isPolyPipePart(part) {
    if (!part) return false;
    const st = C().getState ? C().getState() : null;
    const map = (st && st.scene_meta && st.scene_meta[META_KEY]) || {};
    if (map[part.id]) return true;
    const src = part.base && part.base.source_name;
    return typeof src === 'string' && /^PolyPipe\b/.test(src);
  }

  function applyReqToState(req) {
    const r = req || {};
    if (r.profile) state.profile = { ...state.profile, ...clone(r.profile) };
    for (const k of ['hollow', 'wall', 'wall_outside', 'rotate_deg', 'offset_x', 'offset_y', 'twist_turns', 'trim_from', 'trim_to', 'extend_start', 'extend_end', 'reverse']) {
      if (r[k] !== undefined && r[k] !== null) state[k] = r[k];
    }
    state.mode = r.mode || 'new';
    state.target = r.target_part_id || null;
    state.sample = null;
    const specs = (Array.isArray(r.paths) && r.paths.length) ? r.paths : [{ path: r.path, closed: r.closed }];
    state.paths = [];
    specs.forEach((spec, pi) => {
      const path = Array.isArray(spec.path) ? clone(spec.path) : [];
      const closed = !!spec.closed;
      const segs = [];
      for (let i = 0; i + 1 < path.length; i++) segs.push({ a: path[i].slice(), b: path[i + 1].slice(), key: 'edit:' + pi + ':' + i });
      if (closed && path.length > 2) segs.push({ a: path[path.length - 1].slice(), b: path[0].slice(), key: 'edit:' + pi + ':close' });
      state.paths.push({ segs, path, closed, unused: 0 });
    });
    state.activePath = 0;
    setActiveFromPaths();
  }

  async function openEdit(partId, stepId) {
    const st = C().getState ? C().getState() : null;
    const part = st && (st.parts || []).find(p => p.id === partId);
    if (!part) return false;
    const proj = await getProject();
    const live = (proj.parts || []).find(p => p.id === partId) || part;
    let rec = metaMap(proj)[partId];
    if (stepId) {
      const step = (live.steps || []).find(s => s.id === stepId && (s.kind === 'polypipe' || s.kind === 'poly_pipe'));
      if (step && step.req) rec = { req: step.req, partId, mode: step.req.mode || 'add', stepId };
    } else if (live.base && (live.base.kind === 'polypipe' || live.base.kind === 'poly_pipe') && live.base.req) {
      rec = { req: live.base.req, partId, mode: 'new' };
    } else {
      const step = [...(live.steps || [])].reverse().find(s => (s.kind === 'polypipe' || s.kind === 'poly_pipe') && s.req);
      if (step) rec = { req: step.req, partId, mode: step.req.mode || 'add', stepId: step.id };
    }
    if (rec && rec.req) {
      applyReqToState(rec.req);
      state.edit = { partId, legacy: false, name: part.name, rec: clone(rec) };
      state.sec = {
        hollow: !!state.hollow,
        orient: Math.abs(state.rotate_deg) > 1e-6 || Math.abs(state.offset_x) > 1e-6 || Math.abs(state.offset_y) > 1e-6 || Math.abs(state.twist_turns) > 1e-6,
        trim: Math.abs(state.trim_from) > 1e-6 || Math.abs(state.trim_to - 100) > 1e-6 || Math.abs(state.extend_start) > 1e-6 || Math.abs(state.extend_end) > 1e-6,
      };
    } else {
      clearPathState();
      state.mode = 'new';
      state.sec = { hollow: false, orient: false, trim: false };
      state.edit = { partId, legacy: true, name: part.name,
        note: 'This PolyPipe was made before its settings were saved. Click its path edges and set the profile, then Update PolyPipe to rebuild it.' };
    }
    openingEdit = true;
    open();
    if (state.edit && state.edit.legacy) { state.sample = null; state.path = []; state.segs = []; renderPanel(); }
    return true;
  }

  // Rebuild the edited PolyPipe in place (same part id, name, colour and later steps kept). One undo step.
  async function updateEdited() {
    const ed = state.edit;
    if (!ed) return;
    const pp = prepareAllPaths();
    if (pp.error) { toast(ed.legacy ? 'Click the path edges for this PolyPipe first' : pp.error, true); return; }
    const btn = panel && panel.querySelector('[data-act="create"]');
    if (btn) { btn.disabled = true; btn.textContent = 'Updating\u2026'; }
    let loadedBase = false, madeScratch = false;
    let orig = null;
    try {
      orig = await getProject();
      const target = (orig.parts || []).find(p => p.id === ed.partId);
      if (!target) throw new Error('That PolyPipe part no longer exists');
      const rec = ed.rec || null;
      const body = requestBody();
      if (ed.legacy) { body.mode = 'new'; body.target_part_id = null; }
      if (!ed.legacy) {
        const updated = await postJson('/api/parts/polypipe/update', { part_id: ed.partId, step_id: rec && rec.stepId ? rec.stepId : null, req: body });
        try { C().applyState(updated.state || updated, ed.partId); } catch (_) {}
        toast('PolyPipe updated');
        state.edit = null;
        clearPathState();
        state.createdSinceOpen = true;
        close();
        return;
      }
      const bool = isBoolMode(body.mode);
      let newBefore = null;
      let destPartId = ed.partId;
      let dropOldNewPart = false;
      if (bool) {
        if (rec && rec.before) {
          if (!(orig.parts || []).some(p => p.id === ed.partId)) throw new Error('target missing');
          const bp = clone(orig);
          bp.parts[bp.parts.findIndex(p => p.id === ed.partId)] = clone(rec.before);
          newBefore = clone(rec.before);
          await postJson('/api/project/load', bp);
          loadedBase = true;
        } else if (body.target_part_id && body.target_part_id !== ed.partId) {
          const tPart = (orig.parts || []).find(p => p.id === body.target_part_id);
          if (!tPart) throw new Error('Choose a valid target part');
          destPartId = tPart.id;
          newBefore = clone(tPart);
          dropOldNewPart = true;
        } else {
          throw new Error('Choose a target part for Add / Remove / Intersect');
        }
      }
      body.name = target.name;
      const mk = await postJson('/api/parts/polypipe', body);
      madeScratch = true;
      const after = await getProject();
      const newRec = (after.parts || []).find(p => p.id === mk.id);
      if (!newRec) throw new Error('rebuild produced no part');
      const newBase = clone(newRec.base);
      if (madeScratch) { await postJson('/api/undo'); madeScratch = false; }
      if (loadedBase) { await postJson('/api/undo'); loadedBase = false; }
      const finalProj = clone(orig);
      const fi = finalProj.parts.findIndex(p => p.id === destPartId);
      if (fi < 0) throw new Error('Target part missing');
      finalProj.parts[fi].base = newBase;
      if (dropOldNewPart) finalProj.parts = finalProj.parts.filter(p => p.id !== ed.partId);
      if (!finalProj.scene_meta || typeof finalProj.scene_meta !== 'object') finalProj.scene_meta = {};
      const map = { ...metaMap(finalProj) };
      if (dropOldNewPart) delete map[ed.partId];
      map[destPartId] = { req: clone(body), partId: destPartId, mode: bool ? String(body.mode).toLowerCase() : 'new', before: newBefore };
      finalProj.scene_meta[META_KEY] = map;
      restoreEditPartVisibility();
      const loaded = await postJson('/api/project/load', finalProj);
      try { C().applyState(loaded.state || loaded, destPartId); } catch (_) {}
      toast('PolyPipe updated');
      state.edit = null;
      clearPathState();
      state.createdSinceOpen = true;
      close();
    } catch (err) {
      // Best effort: get back to the original project if scratch work is left over.
      try {
        if (madeScratch) await postJson('/api/undo');
        if (loadedBase) await postJson('/api/undo');
      } catch (_) {}
      toast('Update PolyPipe failed: ' + (err && err.message ? err.message : err), true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = state.edit ? 'Update PolyPipe' : 'Create PolyPipe'; }
    }
  }

  // History panel: clicking the base row of a PolyPipe part opens the PolyPipe pop-up in Edit Mode.
  function hookHistory() {
    document.addEventListener('click', (e) => {
      const row = e.target instanceof Element ? e.target.closest('.hist-row') : null;
      if (!row || e.target.closest('button')) return;
      if (row.dataset.histN !== '1' || row.dataset.stepId) return;
      const list = row.closest('.hist-list');
      if (list && list.classList.contains('rb-mode')) return;
      let pid = null;
      try { pid = C().getSelectedPartId(); } catch (_) {}
      const st = C().getState ? C().getState() : null;
      const part = st && (st.parts || []).find(p => p.id === pid);
      if (!isPolyPipePart(part)) return;
      e.stopPropagation();
      e.preventDefault();
      setTimeout(() => { document.getElementById('hist-edit-pop')?.classList.add('hidden'); openEdit(pid); }, 0);
    }, true);
  }

  // ---------------- CC-133: sketch lines / curves as selectable PolyPipe paths ----------------
  // Drawn sketch lines/curves are not part of the app selection, so PolyPipe tracks the last
  // left-clicked sketch itself. A later part edge / face selection supersedes it.
  let sketchSel = null; // { id, segs: [{a,b}], sig }
  function selSig() {
    try {
      const sel = C().getSelection ? C().getSelection() : null;
      if (!sel) return '';
      return JSON.stringify([sel.partId, (sel.edges || []).length, (sel.faces || []).length, !!sel.vertex,
        (sel.edges || []).map(e => [e.a.x, e.a.y, e.a.z, e.b.x, e.b.y, e.b.z].map(v => Math.round(v * 1000)))]);
    } catch (_) { return ''; }
  }
  function sketchSegments(sk) {
    const out = [];
    const scene = C().scene;
    if (!scene || !sk) return out;
    scene.traverse(obj => {
      if (!obj.isLine || !obj.userData || obj.userData.sketchId !== sk.id || !obj.visible) return;
      const attr = obj.geometry.getAttribute('position');
      if (!attr) return;
      obj.updateMatrixWorld();
      const T = THREE();
      for (let i = 0; i + 1 < attr.count; i++) {
        const va = new T.Vector3().fromBufferAttribute(attr, i).applyMatrix4(obj.matrixWorld);
        const vb = new T.Vector3().fromBufferAttribute(attr, i + 1).applyMatrix4(obj.matrixWorld);
        out.push({ a: [va.x, va.y, va.z], b: [vb.x, vb.y, vb.z] });
      }
    });
    return out;
  }
  function activeSketchSel() {
    if (!sketchSel) return null;
    if (sketchSel.sig !== selSig()) { sketchSel = null; return null; }
    const all = (C().getDrawnSketches ? C().getDrawnSketches() : []) || [];
    if (!all.some(k => k && k.id === sketchSel.id)) { sketchSel = null; return null; }
    return sketchSel;
  }
  function pickSketchAt(e) {
    try { return C().pickDrawnSketchAtEvent ? C().pickDrawnSketchAtEvent(e) : null; } catch (_) { return null; }
  }
  function trackSketchClicks() {
    const canvas = C().renderer && C().renderer.domElement;
    if (!canvas) return;
    let d = null;
    canvas.addEventListener('pointerdown', (e) => { if (e.button === 0) d = [e.clientX, e.clientY]; }, true);
    canvas.addEventListener('pointerup', (e) => {
      if (e.button !== 0 || !d) return;
      const moved = Math.hypot(e.clientX - d[0], e.clientY - d[1]); d = null;
      if (moved > 4 || state.open) return;
      try { if (C().getActiveTool && C().getActiveTool() !== 'select') return; } catch (_) {}
      const sk = pickSketchAt(e);
      setTimeout(() => {
        if (!sk) { sketchSel = null; return; }
        const segs = sketchSegments(sk);
        sketchSel = segs.length ? { id: sk.id, segs, sig: selSig() } : null;
        syncSketchBar();
      }, 60);
    }, true);
  }

  // Bottom action bar: show "Create PolyPipe" for a clicked sketch line/curve.
  let sketchBar = null;
  function syncSketchBar() {
    const ss = activeSketchSel();
    const edgeBar = document.getElementById('cad-context-bar');
    const edgeBarShown = edgeBar && !edgeBar.classList.contains('hidden');
    if (!ss || edgeBarShown) { if (sketchBar) sketchBar.classList.add('hidden'); return; }
    if (!sketchBar) {
      sketchBar = document.createElement('div');
      sketchBar.id = 'pp-sketch-bar';
      sketchBar.className = 'cad-context-bar pp-sketch-bar';
      sketchBar.setAttribute('role', 'toolbar');
      sketchBar.innerHTML = '<span class="cc-ctx-tag cc-ctx-edge">Sketch line</span><button type="button" class="cc-ctx-btn" data-pp-create="1" title="Create PolyPipe along this sketch line / curve">' + ICON + '<span>Create PolyPipe</span></button>';
      sketchBar.querySelector('svg')?.setAttribute('width', '18');
      sketchBar.querySelector('svg')?.setAttribute('height', '18');
      sketchBar.addEventListener('pointerdown', ev => ev.stopPropagation());
      sketchBar.querySelector('button').addEventListener('click', (ev) => {
        ev.stopPropagation();
        const cur = activeSketchSel();
        sketchBar.classList.add('hidden');
        if (cur) openFromSelection(cur.segs);
      });
      (document.getElementById('viewport-wrap') || document.body).appendChild(sketchBar);
    }
    sketchBar.classList.remove('hidden');
  }

  // Right-click: add "Create PolyPipe" for edges (and right-clicked sketch lines).
  function addCtxItem(menu, label, fn) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.dataset.action = 'polypipe';
    b.onclick = (e) => { e.stopPropagation(); menu.remove(); fn(); };
    return b;
  }
  function placeMenu(menu, x, y) {
    document.body.appendChild(menu);
    const w = menu.offsetWidth, h = menu.offsetHeight;
    menu.style.left = Math.max(4, Math.min(x, window.innerWidth - w - 6)) + 'px';
    menu.style.top = Math.max(4, Math.min(y, window.innerHeight - h - 6)) + 'px';
  }
  function hookContextMenus() {
    const canvas = C().renderer && C().renderer.domElement;
    if (!canvas) return;
    // Runs after the app's own contextmenu handler (same target, bubble phase, registered later).
    canvas.addEventListener('contextmenu', (e) => {
      const x = e.clientX, y = e.clientY;
      setTimeout(() => {
        const menu = document.querySelector('.ctx-menu.cc71-menu');
        if (menu) {
          if (menu.dataset.kind !== 'edge' || menu.querySelector('[data-action="polypipe"]')) return;
          const segs = selectionSegments();
          if (!segs.length) return;
          const items = [...menu.querySelectorAll('button')];
          const after = items.find(b => b.dataset.action === 'measure');
          const b = addCtxItem(menu, 'Create PolyPipe', () => openFromSelection(segs));
          if (after) after.after(b); else menu.appendChild(b);
          placeMenu(menu, parseFloat(menu.style.left) || x, parseFloat(menu.style.top) || y);
          return;
        }
        // No app menu for sketch lines: offer Create PolyPipe when the right-click landed on one.
        if (document.querySelector('.ctx-menu')) return;
        const sk = pickSketchAt({ clientX: x, clientY: y });
        if (!sk) return;
        const segs = sketchSegments(sk);
        if (!segs.length) return;
        const m = document.createElement('div');
        m.className = 'ctx-menu cc71-menu pp-sketch-menu';
        m.dataset.kind = 'sketch';
        m.setAttribute('role', 'menu');
        const h = document.createElement('div'); h.className = 'cc71-head'; h.textContent = 'Sketch line';
        m.appendChild(h);
        m.appendChild(addCtxItem(m, 'Create PolyPipe', () => openFromSelection(segs)));
        placeMenu(m, x, y);
        sketchSel = { id: sk.id, segs, sig: selSig() };
        const close = (ev) => { if (!m.contains(ev.target)) { m.remove(); window.removeEventListener('pointerdown', close, true); } };
        setTimeout(() => window.addEventListener('pointerdown', close, true), 0);
        window.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') m.remove(); }, { once: true });
      }, 0);
    });
  }

  // ---------------- menu injection (Build / Create 3D group) ----------------
  function injectMenu() {
    const panelEl = document.querySelector('#grp-create3d')?.parentElement?.querySelector('.cad-dropdown-panel');
    if (panelEl && !panelEl.querySelector('[data-pp-menu]')) {
      const list = panelEl.querySelector('.cad-dd-list') || panelEl;
      const row = document.createElement('div');
      row.className = 'cad-dd-item';
      row.dataset.ppMenu = '1';
      row.dataset.tool = 'polypipe';
      row.title = 'PolyPipe \u2014 sweep a profile along a path \u00b7 ' + CREDIT;
      const btn = document.createElement('button');
      btn.className = 'cad-dd-main';
      btn.innerHTML = `<span class="cad-dd-ico">${ICON}</span><span class="cad-dd-text"><span class="cad-dd-name">PolyPipe</span><span class="cad-dd-desc">Sweep Circle, Arc, Star, Rectangle, Slot or Round-over profiles along edges</span></span>`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        panelEl.classList.add('hidden');
        document.getElementById('grp-create3d')?.classList.remove('open');
        open();
      });
      row.appendChild(btn);
      list.appendChild(row);
    }
  }

  function init() {
    buildPanel();
    injectMenu();
    trackSketchClicks();
    hookHistory();
    hookContextMenus();
    const mo = new MutationObserver(() => injectMenu());
    mo.observe(document.body, { childList: true, subtree: true });
    const canvas = C().renderer && C().renderer.domElement;
    if (canvas) {
      canvas.addEventListener('pointerdown', onPointerDown, true);
      // Window capture runs before the app's own canvas pointerup handlers.
      window.addEventListener('pointerup', (e) => { if (e.target === canvas) onPointerUp(e); }, true);
      canvas.addEventListener('click', onClickCapture, true);
      canvas.addEventListener('dblclick', onClickCapture, true);
    }
    window.addEventListener('keydown', onKey, true);
    const controls = C().controls;
    if (controls && controls.addEventListener) controls.addEventListener('change', () => { if (state.open) scaleMarkers(); });
    window.ChipCADPolyPipe = {
      open, close, create, setSample, useSelectedEdges, openFromSelection, openEdit, isPolyPipePart, canEditPart: isPolyPipePart, expandTangentChain,
      getState: () => JSON.parse(JSON.stringify({ ...state, preview: lastInfo, previewChildren: group ? group.children.length : 0, pathCount: pathCount() })),
      toggleSegment, splitConnectedGroups, prepareAllPaths,
      set: (patch) => { Object.assign(state, patch || {}); if (patch && patch.profile) state.profile = { ...state.profile, ...patch.profile }; if (state.open) renderPanel(); },
      requestBody,
      _stations: () => { const pp = preparePath(); return pp.error ? [] : stations(pp.path, pp.closed, state.twist_turns); },
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(init, 0));
  else setTimeout(init, 0);
})();
