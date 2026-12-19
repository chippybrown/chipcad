// CC-115: Tangent Chain edge selection for Fillet / Chamfer.
// Pure geometry over the part's B-rep display edges (part.mesh.edges, flat segment pairs)
// plus mesh triangles + tri_faces for face adjacency. Exposes window.ChipCADTangentChain.
(function () {
  'use strict';
  const TANGENT_TOL_DEG = 13;          // edges meeting within ~13 deg of straight count as tangent
  const cache = new WeakMap();         // part.mesh -> model

  const vkey = (x, y, z) => Math.round(x * 1000) + ',' + Math.round(y * 1000) + ',' + Math.round(z * 1000);
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const len = (a) => Math.hypot(a[0], a[1], a[2]);
  const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

  function distPointSeg(p, a, b) {
    const ab = sub(b, a), ap = sub(p, a);
    const l2 = dot(ab, ab);
    let t = l2 > 1e-12 ? dot(ap, ab) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    return len([ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t]);
  }

  function build(part) {
    const mesh = part && part.mesh;
    if (!mesh || !mesh.edges) return null;
    if (cache.has(mesh)) return cache.get(mesh);
    const E = mesh.edges;
    const segs = [];
    const vIndex = new Map();
    const verts = [];   // { p, segs: [] }
    const vid = (p) => {
      const k = vkey(p[0], p[1], p[2]);
      let i = vIndex.get(k);
      if (i === undefined) { i = verts.length; vIndex.set(k, i); verts.push({ p, segs: [] }); }
      return i;
    };
    for (let i = 0; i + 5 < E.length; i += 6) {
      const a = [E[i], E[i + 1], E[i + 2]], b = [E[i + 3], E[i + 4], E[i + 5]];
      if (len(sub(a, b)) < 1e-6) continue;
      const s = { a, b, va: vid(a), vb: vid(b), curve: -1, faces: new Set() };
      segs.push(s);
      verts[s.va].segs.push(segs.length - 1);
      verts[s.vb].segs.push(segs.length - 1);
    }

    // Triangle edge -> faces
    const triEdgeFaces = new Map();
    const pos = mesh.positions, idx = mesh.indices, tf = mesh.tri_faces;
    const faceNormal = new Map();
    if (pos && idx && tf) {
      for (let t = 0; t < tf.length; t++) {
        const fi = tf[t];
        const P = [0, 1, 2].map(k => { const vi = idx[t * 3 + k]; return [pos[vi * 3], pos[vi * 3 + 1], pos[vi * 3 + 2]]; });
        if (!faceNormal.has(fi)) {
          const n = cross(sub(P[1], P[0]), sub(P[2], P[0]));
          if (len(n) > 1e-12) faceNormal.set(fi, { n: norm(n), c: P[0] });
        }
        for (let k = 0; k < 3; k++) {
          const ka = vkey(...P[k]), kb = vkey(...P[(k + 1) % 3]);
          const key = ka < kb ? ka + '|' + kb : kb + '|' + ka;
          let set = triEdgeFaces.get(key);
          if (!set) { set = new Set(); triEdgeFaces.set(key, set); }
          set.add(fi);
        }
      }
    }
    for (const s of segs) {
      const ka = vkey(...s.a), kb = vkey(...s.b);
      const key = ka < kb ? ka + '|' + kb : kb + '|' + ka;
      const set = triEdgeFaces.get(key);
      if (set) for (const f of set) s.faces.add(f);
    }

    // Group segments into topological curves: walk through vertices of degree 2
    const curves = [];
    const used = new Uint8Array(segs.length);
    const other = (si, v) => segs[si].va === v ? segs[si].vb : segs[si].va;
    const walk = (startSeg, startV) => {
      const ci = curves.length;
      const c = { id: ci, segs: [], ends: [], closed: false, faces: new Set() };
      curves.push(c);
      let si = startSeg, v = startV;
      while (true) {
        used[si] = 1; segs[si].curve = ci; c.segs.push(si);
        const nv = other(si, v);
        if (verts[nv].segs.length !== 2) { c.ends.push(nv); break; }
        const nxt = verts[nv].segs.find(x => x !== si);
        if (nxt === undefined || used[nxt]) { c.closed = (nxt === startSeg); c.ends.push(nv); break; }
        si = nxt; v = nv;
      }
      return c;
    };
    for (let v = 0; v < verts.length; v++) {
      if (verts[v].segs.length === 2) continue;
      for (const si of verts[v].segs) if (!used[si]) { const c = walk(si, v); c.ends.unshift(v); }
    }
    for (let si = 0; si < segs.length; si++) {
      if (used[si]) continue;
      const c = walk(si, segs[si].va); c.closed = true;   // closed loop (e.g. cylinder rim)
    }
    for (const c of curves) for (const si of c.segs) for (const f of segs[si].faces) c.faces.add(f);

    // Straight? all points within tolerance of the end-to-end chord
    for (const c of curves) {
      c.straight = false;
      if (c.closed || c.ends.length < 2) continue;
      const A = verts[c.ends[0]].p, B = verts[c.ends[1]].p;
      const L = len(sub(B, A));
      if (L < 1e-6) continue;
      const tol = Math.max(0.01, L * 0.002);
      let ok = true;
      for (const si of c.segs) { if (distPointSeg(segs[si].a, A, B) > tol || distPointSeg(segs[si].b, A, B) > tol) { ok = false; break; } }
      c.straight = ok;
    }

    const model = { segs, verts, curves, faceNormal };
    cache.set(mesh, model);
    return model;
  }

  // Direction of curve c leaving vertex v (unit vector), using the first segment at v
  function leaveDir(m, c, v) {
    for (const si of m.verts[v].segs) {
      const s = m.segs[si];
      if (s.curve !== c.id) continue;
      const from = s.va === v ? s.a : s.b, to = s.va === v ? s.b : s.a;
      return norm(sub(to, from));
    }
    return null;
  }

  function tangentNeighbours(m, ci, v) {
    const c = m.curves[ci];
    const d0 = leaveDir(m, c, v);
    if (!d0) return [];
    const lim = -Math.cos(TANGENT_TOL_DEG * Math.PI / 180);
    const out = [];
    const seen = new Set();
    for (const si of m.verts[v].segs) {
      const oc = m.segs[si].curve;
      if (oc === ci || seen.has(oc)) continue;
      seen.add(oc);
      const d1 = leaveDir(m, m.curves[oc], v);
      if (d1 && dot(d0, d1) <= lim) out.push(oc);
    }
    return out;
  }

  function tangentChain(m, ci) {
    const res = new Set([ci]);
    const stack = [ci];
    while (stack.length) {
      const c = m.curves[stack.pop()];
      if (c.closed) continue;
      for (const v of c.ends) for (const n of tangentNeighbours(m, c.id, v)) {
        if (!res.has(n)) { res.add(n); stack.push(n); }
      }
    }
    return res;
  }

  // Connected component of curves bounding face fi, starting from curve ci
  function faceLoop(m, ci, fi) {
    const onFace = (c) => m.curves[c].faces.has(fi);
    if (!onFace(ci)) return new Set([ci]);
    const byVert = new Map();
    for (const c of m.curves) {
      if (!c.faces.has(fi)) continue;
      for (const v of c.ends) { if (!byVert.has(v)) byVert.set(v, []); byVert.get(v).push(c.id); }
    }
    const res = new Set([ci]);
    const stack = [ci];
    while (stack.length) {
      const c = m.curves[stack.pop()];
      if (c.closed) continue;
      for (const v of c.ends) {
        const inc = byVert.get(v) || [];
        // follow along this face boundary; at boundary junctions take every boundary edge on this face
        for (const n of inc) if (!res.has(n)) { res.add(n); stack.push(n); }
      }
    }
    return res;
  }

  function findSegment(m, ed) {
    let best = -1, bd = Infinity;
    for (let i = 0; i < m.segs.length; i++) {
      const s = m.segs[i];
      const d = Math.min(
        len(sub(s.a, ed.a)) + len(sub(s.b, ed.b)),
        len(sub(s.a, ed.b)) + len(sub(s.b, ed.a)));
      if (d < bd) { bd = d; best = i; }
      if (bd < 1e-6) break;
    }
    return best;
  }

  function curveRecord(m, ci, partId) {
    const c = m.curves[ci];
    const segs = c.segs.map(si => ({ a: m.segs[si].a.slice(), b: m.segs[si].b.slice() }));
    // representative segment: middle one, midpoint lies on the kernel edge
    const ms = segs[Math.floor(segs.length / 2)];
    return {
      partId, curve: ci, segs,
      a: ms.a.slice(), b: ms.b.slice(),
      mid: [(ms.a[0] + ms.b[0]) / 2, (ms.a[1] + ms.b[1]) / 2, (ms.a[2] + ms.b[2]) / 2],
    };
  }

  // Which curve does an fc edge record belong to?
  function curveOfRecord(part, rec) {
    const m = build(part);
    if (!m) return -1;
    if (rec.curve !== undefined && rec.curve !== null && m.curves[rec.curve]) return rec.curve;
    const si = findSegment(m, rec);
    return si >= 0 ? m.segs[si].curve : -1;
  }

  // Compute the chain for a picked segment edge.
  // viewDir: camera forward direction [x,y,z] (optional) used to choose which adjacent face loop.
  // Returns { kind: 'tangent'|'loop'|'single', edges: [records] }
  function chainFor(part, ed, viewDir) {
    const m = build(part);
    const single = () => ({ kind: 'single', edges: [Object.assign({}, ed, { segs: [{ a: ed.a.slice(), b: ed.b.slice() }] })] });
    if (!m || !m.segs.length) return single();
    const si = findSegment(m, ed);
    if (si < 0) return single();
    const ci = m.segs[si].curve;
    const tc = tangentChain(m, ci);
    if (tc.size > 1) return { kind: 'tangent', edges: [...tc].map(c => curveRecord(m, c, part.id)) };
    const c = m.curves[ci];
    if (c.straight && c.faces.size) {
      // pick the adjacent face most facing the camera
      // Faces turned toward the camera (facing > 0). Among those, prefer a horizontal
      // "cap" face (top / underside, |n.z| > 0.85) so clicking a top edge of a box picks
      // the top perimeter loop; otherwise the face most squarely facing the camera.
      let bestF = null, bestScore = -Infinity;
      const cand = [];
      for (const fi of c.faces) {
        const fn = m.faceNormal.get(fi);
        let facing = 0;
        if (fn && viewDir) facing = -dot(fn.n, viewDir);
        else if (fn) facing = fn.n[2];
        cand.push({ fi, facing, horiz: fn ? Math.abs(fn.n[2]) > 0.85 : false });
      }
      const visible = cand.filter(x => x.facing > 0.05);
      const pool = visible.length ? visible : cand;
      const caps = pool.filter(x => x.horiz);
      const pick = (caps.length === 1) ? caps : pool;
      for (const x of pick) if (x.facing > bestScore) { bestScore = x.facing; bestF = x.fi; }
      if (bestF !== null) {
        const loop = faceLoop(m, ci, bestF);
        if (loop.size > 1) return { kind: 'loop', edges: [...loop].map(x => curveRecord(m, x, part.id)) };
      }
    }
    return { kind: 'single', edges: [curveRecord(m, ci, part.id)] };
  }

  // Full record (with all tessellation segments) for one picked edge
  function wholeEdge(part, ed) {
    const m = build(part);
    if (!m) return ed;
    const si = findSegment(m, ed);
    if (si < 0) return ed;
    return curveRecord(m, m.segs[si].curve, part.id);
  }

  // CC-123: every boundary curve (outer perimeter + any holes) of B-rep face fi
  function facePerimeter(part, fi) {
    const m = build(part);
    if (!m || fi === undefined || fi === null) return [];
    const out = [];
    for (const c of m.curves) if (c.faces.has(fi)) out.push(curveRecord(m, c.id, part.id));
    return out;
  }

  window.ChipCADTangentChain = { build, chainFor, curveOfRecord, wholeEdge, facePerimeter, TANGENT_TOL_DEG };
})();
