// ChipCAD modeling helpers shared by the viewport and Node tests.
// Axis snap, endpoint welding, loop faces, trim/extend, dimension offset snap,
// and window/crossing box-select math live here so the UI and tests stay aligned.
(function (root) {
  'use strict';

  const AXIS_SNAP_DEG = 1.5;
  const AXIS_SNAP_COS = Math.cos((AXIS_SNAP_DEG * Math.PI) / 180);
  const WELD_TOL_MM = 0.35;
  const ZERO_LEN_MM = 0.2;
  const DIM_OFFSET_SNAP_MM = 2.5;

  function dist3(a, b) {
    const ax = a.x != null ? a.x : a[0], ay = a.y != null ? a.y : a[1], az = a.z != null ? a.z : a[2];
    const bx = b.x != null ? b.x : b[0], by = b.y != null ? b.y : b[1], bz = b.z != null ? b.z : b[2];
    return Math.hypot(ax - bx, ay - by, az - bz);
  }

  function asXYZ(p) {
    if (!p) return [0, 0, 0];
    if (Array.isArray(p)) return [Number(p[0]) || 0, Number(p[1]) || 0, Number(p[2]) || 0];
    return [Number(p.x) || 0, Number(p.y) || 0, Number(p.z) || 0];
  }

  function nearlyEqual(a, b, tol) {
    return dist3(a, b) <= (tol == null ? WELD_TOL_MM : tol);
  }

  function isZeroLength(a, b, tol) {
    return dist3(a, b) < (tol == null ? ZERO_LEN_MM : tol);
  }

  // Capture an axis only when the 3D direction is within AXIS_SNAP_DEG.
  // Screen-space gravity uses the same tight cone. Shift forces the nearest axis.
  function inferAxisFromDelta(delta, opts) {
    opts = opts || {};
    const d = asXYZ(delta);
    const len = Math.hypot(d[0], d[1], d[2]);
    if (len < 0.5 && !opts.force) return null;
    const axes = [
      { key: 'x', v: [1, 0, 0] },
      { key: 'y', v: [0, 1, 0] },
      { key: 'z', v: [0, 0, 1] },
    ];
    const dir = len > 1e-9 ? [d[0] / len, d[1] / len, d[2] / len] : [1, 0, 0];
    let best = null;
    for (const a of axes) {
      const c = Math.abs(dir[0] * a.v[0] + dir[1] * a.v[1] + dir[2] * a.v[2]);
      if ((!best || c > best.c)) best = { key: a.key, c };
    }
    if (opts.force) return best ? best.key : null;
    if (best && best.c > AXIS_SNAP_COS) return best.key;
    return null;
  }

  function inferAxisFromScreen(dxs, dys, axisScreens, opts) {
    opts = opts || {};
    const dl = Math.hypot(dxs, dys);
    if (dl < 6 && !opts.force) return null;
    let best = null;
    for (const a of axisScreens || []) {
      const al = Math.hypot(a.x, a.y);
      if (al < 2) continue;
      const c = Math.abs((dxs * a.x + dys * a.y) / (dl * al));
      if (!best || c > best.c) best = { key: a.key, c };
    }
    if (!best) return null;
    if (opts.force) return best.key;
    if (best.c > AXIS_SNAP_COS) return best.key;
    return null;
  }

  function weldKey(p, tol) {
    const t = tol == null ? WELD_TOL_MM : tol;
    const q = asXYZ(p);
    const s = 1 / t;
    return Math.round(q[0] * s) + ':' + Math.round(q[1] * s) + ':' + Math.round(q[2] * s);
  }

  function snapToExisting(pt, existing, tol) {
    const t = tol == null ? WELD_TOL_MM : tol;
    let best = null, bestD = t;
    for (const e of existing || []) {
      const d = dist3(pt, e);
      if (d <= bestD) { bestD = d; best = e; }
    }
    return best ? asXYZ(best) : asXYZ(pt);
  }

  // Collect unique welded vertices and undirected segments.
  function weldSegments(segments, tol) {
    const t = tol == null ? WELD_TOL_MM : tol;
    const verts = [];
    const findOrAdd = (p) => {
      const q = asXYZ(p);
      for (let i = 0; i < verts.length; i++) {
        if (dist3(verts[i], q) <= t) return i;
      }
      verts.push(q);
      return verts.length - 1;
    };
    const edges = [];
    const seen = new Set();
    for (const seg of segments || []) {
      if (!seg) continue;
      const ia = findOrAdd(seg.a);
      const ib = findOrAdd(seg.b);
      if (ia === ib) continue;
      if (dist3(verts[ia], verts[ib]) < ZERO_LEN_MM) continue;
      const key = ia < ib ? ia + '-' + ib : ib + '-' + ia;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ a: ia, b: ib, src: seg.src || null });
    }
    return { verts, edges };
  }

  function adjacency(welded) {
    const adj = welded.verts.map(() => []);
    welded.edges.forEach((e, i) => {
      adj[e.a].push({ to: e.b, edge: i });
      adj[e.b].push({ to: e.a, edge: i });
    });
    return adj;
  }

  function pointInPoly2(pt, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      const hit = ((yi > pt[1]) !== (yj > pt[1])) &&
        (pt[0] < (xj - xi) * (pt[1] - yi) / ((yj - yi) || 1e-12) + xi);
      if (hit) inside = !inside;
    }
    return inside;
  }

  function signedArea2(poly) {
    let a = 0;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length];
      a += p[0] * q[1] - q[0] * p[1];
    }
    return a * 0.5;
  }

  // Split coplanar segments at crossings and T-junctions, then walk the
  // bounded faces. A rectangle with a line across it becomes two faces.
  // A loop drawn inside another face becomes its own face; the parent keeps a hole.
  function planarFaces(segments, tol) {
    const t = tol == null ? WELD_TOL_MM : tol;
    const raw = (segments || []).map(s => ({ a: asXYZ(s.a), b: asXYZ(s.b) }))
      .filter(s => !isZeroLength(s.a, s.b, t));
    if (raw.length < 3) return [];

    const origin = raw[0].a.slice();
    let uAxis = null, vAxis = null, normal = null;
    for (const s of raw) {
      const d = [s.b[0] - s.a[0], s.b[1] - s.a[1], s.b[2] - s.a[2]];
      const len = Math.hypot(d[0], d[1], d[2]);
      if (len < t) continue;
      if (!uAxis) { uAxis = [d[0] / len, d[1] / len, d[2] / len]; continue; }
      const cx = uAxis[1] * d[2] - uAxis[2] * d[1];
      const cy = uAxis[2] * d[0] - uAxis[0] * d[2];
      const cz = uAxis[0] * d[1] - uAxis[1] * d[0];
      const cl = Math.hypot(cx, cy, cz);
      if (cl / len > 1e-3) {
        normal = [cx / cl, cy / cl, cz / cl];
        vAxis = [
          normal[1] * uAxis[2] - normal[2] * uAxis[1],
          normal[2] * uAxis[0] - normal[0] * uAxis[2],
          normal[0] * uAxis[1] - normal[1] * uAxis[0],
        ];
        break;
      }
    }
    if (!uAxis) return [];
    if (!normal) {
      normal = Math.abs(uAxis[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
      const cx = uAxis[1] * normal[2] - uAxis[2] * normal[1];
      const cy = uAxis[2] * normal[0] - uAxis[0] * normal[2];
      const cz = uAxis[0] * normal[1] - uAxis[1] * normal[0];
      const cl = Math.hypot(cx, cy, cz) || 1;
      vAxis = [cx / cl, cy / cl, cz / cl];
      normal = [
        uAxis[1] * vAxis[2] - uAxis[2] * vAxis[1],
        uAxis[2] * vAxis[0] - uAxis[0] * vAxis[2],
        uAxis[0] * vAxis[1] - uAxis[1] * vAxis[0],
      ];
    }

    const to2 = (p) => {
      const d = [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]];
      return [d[0] * uAxis[0] + d[1] * uAxis[1] + d[2] * uAxis[2], d[0] * vAxis[0] + d[1] * vAxis[1] + d[2] * vAxis[2]];
    };
    const to3 = (p) => [
      origin[0] + uAxis[0] * p[0] + vAxis[0] * p[1],
      origin[1] + uAxis[1] * p[0] + vAxis[1] * p[1],
      origin[2] + uAxis[2] * p[0] + vAxis[2] * p[1],
    ];

    const segs2 = raw.map(s => ({ a: to2(s.a), b: to2(s.b) }));
    const cuts = segs2.map(() => [0, 1]);
    const addCut = (i, u) => {
      if (u > 1e-6 && u < 1 - 1e-6) cuts[i].push(u);
    };
    for (let i = 0; i < segs2.length; i++) {
      for (let j = i + 1; j < segs2.length; j++) {
        const A = segs2[i].a, B = segs2[i].b, C = segs2[j].a, D = segs2[j].b;
        const r = [B[0] - A[0], B[1] - A[1]];
        const s = [D[0] - C[0], D[1] - C[1]];
        const den = r[0] * s[1] - r[1] * s[0];
        const q = [C[0] - A[0], C[1] - A[1]];
        if (Math.abs(den) > 1e-10) {
          const u = (q[0] * s[1] - q[1] * s[0]) / den;
          const v = (q[0] * r[1] - q[1] * r[0]) / den;
          if (u >= -1e-6 && u <= 1 + 1e-6 && v >= -1e-6 && v <= 1 + 1e-6) {
            addCut(i, Math.max(0, Math.min(1, u)));
            addCut(j, Math.max(0, Math.min(1, v)));
          }
        }
        for (const end of [C, D]) {
          const ab = closestPointOnSegment(end, A, B);
          if (Math.hypot(end[0] - ab.point[0], end[1] - ab.point[1]) <= t) addCut(i, ab.t);
        }
        for (const end of [A, B]) {
          const cd = closestPointOnSegment(end, C, D);
          if (Math.hypot(end[0] - cd.point[0], end[1] - cd.point[1]) <= t) addCut(j, cd.t);
        }
      }
    }

    const pieces = [];
    for (let i = 0; i < segs2.length; i++) {
      const us = [...new Set(cuts[i].map(u => Math.round(u * 1e6) / 1e6))].sort((a, b) => a - b);
      for (let k = 0; k < us.length - 1; k++) {
        const a = [
          segs2[i].a[0] + (segs2[i].b[0] - segs2[i].a[0]) * us[k],
          segs2[i].a[1] + (segs2[i].b[1] - segs2[i].a[1]) * us[k],
        ];
        const b = [
          segs2[i].a[0] + (segs2[i].b[0] - segs2[i].a[0]) * us[k + 1],
          segs2[i].a[1] + (segs2[i].b[1] - segs2[i].a[1]) * us[k + 1],
        ];
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) > t) pieces.push({ a, b });
      }
    }

    const verts = [];
    const findOrAdd = (p) => {
      for (let i = 0; i < verts.length; i++) {
        if (Math.hypot(verts[i][0] - p[0], verts[i][1] - p[1]) <= t) return i;
      }
      verts.push(p);
      return verts.length - 1;
    };
    const edges = [];
    const seen = new Set();
    for (const p of pieces) {
      const ia = findOrAdd(p.a), ib = findOrAdd(p.b);
      if (ia === ib) continue;
      const key = ia < ib ? ia + '-' + ib : ib + '-' + ia;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ a: ia, b: ib });
    }
    if (edges.length < 3) return [];

    const outgoing = verts.map(() => []);
    edges.forEach((e, i) => {
      const angAB = Math.atan2(verts[e.b][1] - verts[e.a][1], verts[e.b][0] - verts[e.a][0]);
      const angBA = Math.atan2(verts[e.a][1] - verts[e.b][1], verts[e.a][0] - verts[e.b][0]);
      outgoing[e.a].push({ to: e.b, edge: i, ang: angAB, dir: 1 });
      outgoing[e.b].push({ to: e.a, edge: i, ang: angBA, dir: -1 });
    });
    outgoing.forEach(list => list.sort((a, b) => a.ang - b.ang));

    const used = new Set();
    const cycles = [];
    const halfKey = (edge, dir) => edge + ':' + dir;
    for (let i = 0; i < edges.length; i++) {
      for (const dir of [1, -1]) {
        if (used.has(halfKey(i, dir))) continue;
        const startFrom = dir === 1 ? edges[i].a : edges[i].b;
        let from = startFrom;
        let edge = i;
        let d = dir;
        const loop = [];
        let guard = 0;
        let closed = false;
        while (guard++ < edges.length + 2) {
          used.add(halfKey(edge, d));
          const to = d === 1 ? edges[edge].b : edges[edge].a;
          loop.push(from);
          const list = outgoing[to];
          const revAng = Math.atan2(verts[from][1] - verts[to][1], verts[from][0] - verts[to][0]);
          let idx = list.findIndex(h => Math.abs(h.ang - revAng) < 1e-6 || h.to === from);
          if (idx < 0) break;
          const next = list[(idx - 1 + list.length) % list.length];
          from = to;
          edge = next.edge;
          d = next.dir;
          if (from === startFrom && edge === i && d === dir) { closed = true; break; }
        }
        if (closed && loop.length >= 3) cycles.push(loop);
      }
    }

    const faces = [];
    for (const loop of cycles) {
      const poly = loop.map(vi => verts[vi]);
      const area = signedArea2(poly);
      if (area <= t * t) continue; // clockwise walk is the unbounded outer face
      const pts3 = poly.map(to3);
      faces.push({ points: pts3, area, holes: [] });
    }

    // Attach holes: a smaller face whose centroid lies inside a larger face,
    // and that is not itself split by an edge of the larger face.
    faces.sort((a, b) => b.area - a.area);
    const kept = [];
    for (const face of faces) {
      const c2 = (() => {
        let x = 0, y = 0;
        const poly = face.points.map(to2);
        for (const p of poly) { x += p[0]; y += p[1]; }
        return [x / poly.length, y / poly.length];
      })();
      let parent = null;
      for (const outer of kept) {
        const op = outer.points.map(to2);
        if (pointInPoly2(c2, op) && face.area < outer.area * 0.999) {
          parent = outer;
          break;
        }
      }
      if (parent) parent.holes.push(face.points);
      kept.push(face);
    }
    return kept.map(f => ({ points: f.points, holes: f.holes, closed: true }));
  }

  function planeFromPoints(a, b, c) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-8) return null;
    nx /= len; ny /= len; nz /= len;
    if (nx < -1e-8 || (Math.abs(nx) <= 1e-8 && ny < -1e-8) || (Math.abs(nx) <= 1e-8 && Math.abs(ny) <= 1e-8 && nz < 0)) {
      nx = -nx; ny = -ny; nz = -nz;
    }
    const d = nx * a[0] + ny * a[1] + nz * a[2];
    return { n: [nx, ny, nz], d, o: a.slice() };
  }

  function pointPlaneDist(p, plane) {
    return Math.abs(plane.n[0] * p[0] + plane.n[1] * p[1] + plane.n[2] * p[2] - plane.d);
  }

  function samePlane(a, b, tol) {
    const dot = Math.abs(a.n[0] * b.n[0] + a.n[1] * b.n[1] + a.n[2] * b.n[2]);
    return dot > 0.999 && Math.abs(a.d - b.d) <= tol;
  }

  // Closed coplanar loops in any orientation. Edges on one plane are walked
  // separately from edges on another, so a vertical side can become a face.
  function planarFacesAny(segments, tol) {
    const t = tol == null ? WELD_TOL_MM : tol;
    const raw = (segments || []).map(s => ({ a: asXYZ(s.a), b: asXYZ(s.b) }))
      .filter(s => !isZeroLength(s.a, s.b, t));
    if (raw.length < 3) return [];
    const planes = [];
    const consider = (plane) => {
      if (!plane) return;
      if (planes.some(p => samePlane(p, plane, t))) return;
      planes.push(plane);
    };
    for (let i = 0; i < raw.length; i++) {
      for (let j = i + 1; j < raw.length; j++) {
        const pts = [raw[i].a, raw[i].b, raw[j].a, raw[j].b];
        consider(planeFromPoints(pts[0], pts[1], pts[2]));
        consider(planeFromPoints(pts[0], pts[1], pts[3]));
        consider(planeFromPoints(pts[0], pts[2], pts[3]));
      }
    }
    const faces = [];
    const seen = new Set();
    for (const plane of planes) {
      const onPlane = raw.filter(s => pointPlaneDist(s.a, plane) <= t && pointPlaneDist(s.b, plane) <= t);
      if (onPlane.length < 3) continue;
      for (const face of planarFaces(onPlane, t)) {
        const key = face.points.map(p => p.map(v => Math.round(v * 20) / 20).join(',')).sort().join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        faces.push(face);
      }
    }
    return faces;
  }

  // Find simple closed loops (faces) from welded line segments.
  function findClosedLoops(segments, tol) {
    const welded = weldSegments(segments, tol);
    const adj = adjacency(welded);
    const used = new Set();
    const loops = [];

    function walk(start, next, firstEdge) {
      const path = [start, next];
      const edges = [firstEdge];
      let prev = start, cur = next;
      for (let guard = 0; guard < welded.edges.length + 2; guard++) {
        const opts = adj[cur].filter(n => n.to !== prev);
        if (!opts.length) return null;
        // Prefer unused edges; at a junction take the unused continuation.
        const cand = opts.find(n => !used.has(n.edge) && !edges.includes(n.edge)) || opts[0];
        if (cand.to === start) {
          edges.push(cand.edge);
          return { verts: path, edges };
        }
        if (path.includes(cand.to)) return null;
        path.push(cand.to);
        edges.push(cand.edge);
        prev = cur;
        cur = cand.to;
      }
      return null;
    }

    for (let i = 0; i < welded.edges.length; i++) {
      if (used.has(i)) continue;
      const e = welded.edges[i];
      const loop = walk(e.a, e.b, i) || walk(e.b, e.a, i);
      if (loop && loop.verts.length >= 3) {
        loop.edges.forEach(id => used.add(id));
        loops.push({
          points: loop.verts.map(vi => welded.verts[vi].slice()),
          closed: true,
        });
      }
    }
    return loops;
  }

  function closestPointOnSegment(p, a, b) {
    const P = asXYZ(p), A = asXYZ(a), B = asXYZ(b);
    const ab = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
    const ap = [P[0] - A[0], P[1] - A[1], P[2] - A[2]];
    const l2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
    let t = l2 > 1e-12 ? (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    return { t, point: [A[0] + ab[0] * t, A[1] + ab[1] * t, A[2] + ab[2] * t] };
  }

  function segmentIntersection(a, b, c, d) {
    const A = asXYZ(a), B = asXYZ(b), C = asXYZ(c), D = asXYZ(d);
    const r = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
    const s = [D[0] - C[0], D[1] - C[1], D[2] - C[2]];
    const qmp = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
    const rxs = [
      r[1] * s[2] - r[2] * s[1],
      r[2] * s[0] - r[0] * s[2],
      r[0] * s[1] - r[1] * s[0],
    ];
    const denom = rxs[0] * rxs[0] + rxs[1] * rxs[1] + rxs[2] * rxs[2];
    if (denom < 1e-12) return null;
    const qpxr = [
      qmp[1] * r[2] - qmp[2] * r[1],
      qmp[2] * r[0] - qmp[0] * r[2],
      qmp[0] * r[1] - qmp[1] * r[0],
    ];
    const t = (qpxr[0] * rxs[0] + qpxr[1] * rxs[1] + qpxr[2] * rxs[2]) / denom; // actually u along s? wait
    // Use 2D-on-plane fallback via closest approach projected onto first segment.
    const rDotR = r[0] * r[0] + r[1] * r[1] + r[2] * r[2];
    const sDotS = s[0] * s[0] + s[1] * s[1] + s[2] * s[2];
    const rDotS = r[0] * s[0] + r[1] * s[1] + r[2] * s[2];
    const rDotQ = r[0] * qmp[0] + r[1] * qmp[1] + r[2] * qmp[2];
    const sDotQ = s[0] * qmp[0] + s[1] * qmp[1] + s[2] * qmp[2];
    const det = rDotR * sDotS - rDotS * rDotS;
    if (Math.abs(det) < 1e-12) return null;
    const u = (rDotS * sDotQ - sDotS * rDotQ) / det; // parameter on AB? standard formula:
    // ua = (s·(A-C) wait). Recast:
    const uAB = (rDotR * sDotQ - rDotS * rDotQ) / det; // this is wrong; use dedicated 3D closest
    void t; void u; void uAB;
    const rxsLen = Math.sqrt(denom);
    const dist = Math.abs(
      (qmp[0] * rxs[0] + qmp[1] * rxs[1] + qmp[2] * rxs[2]) / rxsLen
    );
    if (dist > WELD_TOL_MM) return null;
    // Parameters from closest points.
    const n = [rxs[0] / rxsLen, rxs[1] / rxsLen, rxs[2] / rxsLen];
    const cma = [A[0] - C[0], A[1] - C[1], A[2] - C[2]];
    const tAB = (
      ((C[0] - A[0]) * (s[1] * n[2] - s[2] * n[1]) +
        (C[1] - A[1]) * (s[2] * n[0] - s[0] * n[2]) +
        (C[2] - A[2]) * (s[0] * n[1] - s[1] * n[0]))
    ) / rxsLen;
    void cma;
    const tCD = (
      ((A[0] - C[0]) * (r[1] * n[2] - r[2] * n[1]) +
        (A[1] - C[1]) * (r[2] * n[0] - r[0] * n[2]) +
        (A[2] - C[2]) * (r[0] * n[1] - r[1] * n[0]))
    ) / -rxsLen;
    if (tAB < -1e-6 || tAB > 1 + 1e-6 || tCD < -1e-6 || tCD > 1 + 1e-6) return null;
    const tt = Math.max(0, Math.min(1, tAB));
    return {
      t: tt,
      point: [A[0] + r[0] * tt, A[1] + r[1] * tt, A[2] + r[2] * tt],
    };
  }

  function intersectionsOnLine(line, cutters) {
    const hits = [];
    for (const c of cutters || []) {
      const hit = segmentIntersection(line.a, line.b, c.a, c.b);
      if (!hit) continue;
      if (hit.t <= 1e-4 || hit.t >= 1 - 1e-4) continue;
      hits.push(hit);
    }
    hits.sort((a, b) => a.t - b.t);
    return hits;
  }

  // Trim: remove the clicked side of the line back to the nearest intersection.
  function trimSegment(line, clickT, cutters) {
    const hits = intersectionsOnLine(line, cutters);
    if (!hits.length) return null;
    const t = Math.max(0, Math.min(1, clickT));
    let left = 0, right = 1;
    for (const h of hits) {
      if (h.t < t) left = h.t;
      if (h.t > t) { right = h.t; break; }
    }
    const A = asXYZ(line.a), B = asXYZ(line.b);
    const lerp = (u) => [A[0] + (B[0] - A[0]) * u, A[1] + (B[1] - A[1]) * u, A[2] + (B[2] - A[2]) * u];
    if (left <= 1e-6 && right >= 1 - 1e-6) return null;
    if (left <= 1e-6) return { a: lerp(right), b: B.slice(), removed: 'start' };
    if (right >= 1 - 1e-6) return { a: A.slice(), b: lerp(left), removed: 'end' };
    // Clicked the middle span: keep the longer remaining piece.
    const keepStart = t - left < right - t;
    if (keepStart) return { a: A.slice(), b: lerp(left), removed: 'middle-end' };
    return { a: lerp(right), b: B.slice(), removed: 'middle-start' };
  }

  function raySegmentHit(origin, dir, a, b) {
    const O = asXYZ(origin), D = asXYZ(dir), A = asXYZ(a), B = asXYZ(b);
    const r = D;
    const s = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
    const rxs = [r[1] * s[2] - r[2] * s[1], r[2] * s[0] - r[0] * s[2], r[0] * s[1] - r[1] * s[0]];
    const denom = rxs[0] * rxs[0] + rxs[1] * rxs[1] + rxs[2] * rxs[2];
    if (denom < 1e-12) return null;
    const qmp = [A[0] - O[0], A[1] - O[1], A[2] - O[2]];
    const dist = Math.abs(qmp[0] * rxs[0] + qmp[1] * rxs[1] + qmp[2] * rxs[2]) / Math.sqrt(denom);
    if (dist > WELD_TOL_MM * 4) return null;
    const rDotR = r[0] * r[0] + r[1] * r[1] + r[2] * r[2];
    if (rDotR < 1e-12) return null;
    // Parameter along the ray of the closest point to the segment line.
    const t = ((A[0] - O[0]) * r[0] + (A[1] - O[1]) * r[1] + (A[2] - O[2]) * r[2]) / rDotR;
    if (t <= 1e-4) return null;
    const P = [O[0] + r[0] * t, O[1] + r[1] * t, O[2] + r[2] * t];
    const on = closestPointOnSegment(P, A, B);
    if (dist3(P, on.point) > WELD_TOL_MM * 4) return null;
    return { t, point: on.point };
  }

  // Extend the chosen end of a line to the next boundary along its direction.
  function extendSegment(line, whichEnd, boundaries) {
    const A = asXYZ(line.a), B = asXYZ(line.b);
    const origin = whichEnd === 'a' ? A : B;
    const other = whichEnd === 'a' ? B : A;
    const dir = [origin[0] - other[0], origin[1] - other[1], origin[2] - other[2]];
    let best = null;
    for (const c of boundaries || []) {
      const hit = raySegmentHit(origin, dir, c.a, c.b);
      if (!hit) continue;
      if (!best || hit.t < best.t) best = hit;
    }
    if (!best) return null;
    if (whichEnd === 'a') return { a: best.point, b: B.slice() };
    return { a: A.slice(), b: best.point };
  }

  function snapDimOffset(offsetVec, existing, tol) {
    const off = asXYZ(offsetVec);
    const len = Math.hypot(off[0], off[1], off[2]);
    if (len < 1e-6) return { offset: off, snapped: false, guide: null };
    const dir = [off[0] / len, off[1] / len, off[2] / len];
    const limit = tol == null ? DIM_OFFSET_SNAP_MM : tol;
    let best = null;
    for (const ex of existing || []) {
      const e = asXYZ(ex);
      const el = Math.hypot(e[0], e[1], e[2]);
      if (el < 1e-6) continue;
      const edir = [e[0] / el, e[1] / el, e[2] / el];
      const align = dir[0] * edir[0] + dir[1] * edir[1] + dir[2] * edir[2];
      if (align < 0.92) continue;
      const d = Math.abs(len - el);
      if (d <= limit && (!best || d < best.d)) best = { d, len: el, dir: edir };
    }
    if (!best) return { offset: off, snapped: false, guide: null };
    const snapped = [best.dir[0] * best.len, best.dir[1] * best.len, best.dir[2] * best.len];
    return { offset: snapped, snapped: true, guide: snapped };
  }

  function boxMode(x0, x1) {
    return x1 < x0 ? 'crossing' : 'window';
  }

  function pointInBox(x, y, box) {
    return x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY;
  }

  function normalizeBox(x0, y0, x1, y1) {
    return {
      minX: Math.min(x0, x1), maxX: Math.max(x0, x1),
      minY: Math.min(y0, y1), maxY: Math.max(y0, y1),
      mode: boxMode(x0, x1),
    };
  }

  function polylineHitsBox(pts, box) {
    if (!pts || !pts.length) return false;
    if (box.mode === 'window') return pts.every(p => pointInBox(p.x, p.y, box));
    if (pts.some(p => pointInBox(p.x, p.y, box))) return true;
    return false;
  }

  function entityHitsBox(entity, box) {
    const pts = entity.screenPts || [];
    if (!pts.length) return false;
    if (box.mode === 'window') {
      if (pts.every(p => pointInBox(p.x, p.y, box))) return true;
      return false;
    }
    if (pts.some(p => pointInBox(p.x, p.y, box))) return true;
    if (entity.closed && pts.length >= 3) {
      const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
      const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
      if (pointInBox(cx, cy, box)) return true;
    }
    return polylineHitsBox(pts, box);
  }

  function lineChainCommit(pts, action) {
    const list = (pts || []).slice();
    if (action === 'escape' || action === 'enter') {
      return { commit: list.length >= 2, keep: list, dropRubberBand: true, exitTool: true };
    }
    return { commit: false, keep: list, dropRubberBand: false, exitTool: false };
  }

  // Move-copy arrays: x3 / 3x place copies at the same spacing; /3 / 3/ divide the span.
  function parseMoveArray(raw) {
    const t = String(raw || '').trim().toLowerCase().replace(/\s+/g, '');
    let m = t.match(/^x(\d+)$/) || t.match(/^(\d+)x$/) || t.match(/^(\d+)\*$/) || t.match(/^\*(\d+)$/);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n >= 2 && n <= 100) return { kind: 'external', count: n };
    }
    m = t.match(/^\/(\d+)$/) || t.match(/^(\d+)\/$/);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n >= 2 && n <= 100) return { kind: 'internal', count: n };
    }
    return null;
  }

  function moveArrayOffsets(delta, spec) {
    const d = asXYZ(delta);
    const out = [];
    if (!spec || spec.count < 2) return out;
    if (spec.kind === 'external') {
      for (let i = 1; i <= spec.count; i++) out.push([d[0] * i, d[1] * i, d[2] * i]);
    } else {
      for (let i = 1; i <= spec.count; i++) {
        const f = i / spec.count;
        out.push([d[0] * f, d[1] * f, d[2] * f]);
      }
    }
    return out;
  }

  function selectionFromClick(kind, clickCount) {
    if (clickCount >= 3) return 'all-connected';
    if (clickCount === 2 && kind === 'face') return 'face-and-bounding-edges';
    if (clickCount === 2 && kind === 'edge') return 'edge-and-connected-faces';
    if (kind === 'face') return 'face';
    if (kind === 'edge') return 'edge';
    if (kind === 'vertex') return 'vertex';
    return 'none';
  }

  function pushPullRepeat(lastDistance, opts) {
    opts = opts || {};
    if (!Number.isFinite(lastDistance) || Math.abs(lastDistance) < 1e-6) return null;
    return { distance: lastDistance, newStartFace: !!opts.ctrl };
  }

  const api = {
    AXIS_SNAP_DEG,
    AXIS_SNAP_COS,
    WELD_TOL_MM,
    ZERO_LEN_MM,
    DIM_OFFSET_SNAP_MM,
    dist3,
    asXYZ,
    nearlyEqual,
    isZeroLength,
    inferAxisFromDelta,
    inferAxisFromScreen,
    weldKey,
    snapToExisting,
    weldSegments,
    findClosedLoops,
    planarFaces,
    planarFacesAny,
    closestPointOnSegment,
    segmentIntersection,
    intersectionsOnLine,
    trimSegment,
    extendSegment,
    snapDimOffset,
    boxMode,
    normalizeBox,
    entityHitsBox,
    lineChainCommit,
    parseMoveArray,
    moveArrayOffsets,
    selectionFromClick,
    pushPullRepeat,
  };

  root.ChipCADOps = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this));
