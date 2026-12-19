
// CC-108: History / Part Steps feature locator.
// Clicking (or hovering) a History step shows exactly where that feature sits on the 3D model
// (x-ray beacon + glowing geometry drawn with depthTest:false so it shows through other panels)
// and opens a single-line top Feature pill in #cv-mode-bar with the feature name, owning part,
// dimension readout, Zoom, Edit and close. Rolling history backward/forward highlights the
// current active step too.
(function () {
  const C = () => window.ChipCAD;
  const H = () => window.ChipCADHistory;
  let THREE = null;

  let pinned = null;      // { partId, n, source: 'click'|'rollback' }
  let hover = null;       // { partId, n }
  let group = null;       // THREE.Group holding highlight objects
  let lastRbKey = '';
  let camTween = null;
  const pulseT0 = performance.now();

  const fmt = (mm) => { try { return C().fmtLen(mm); } catch { return String(mm); } };
  const state = () => C()?.getState?.();
  const getPart = (id) => state()?.parts?.find(p => p.id === id) || null;

  // ---------------- math ----------------
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const len = (a) => Math.hypot(a[0], a[1], a[2]);
  const norm = (a) => { const l = len(a); return l > 1e-12 ? mul(a, 1 / l) : [0, 0, 1]; };
  const isPt = (p) => Array.isArray(p) && p.length >= 3 && p.every(v => Number.isFinite(v));

  function rotAround(p, pivot, axis, deg) {
    const k = norm(axis), a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const v = sub(p, pivot);
    const r = add(add(mul(v, c), mul(cross(k, v), s)), mul(k, dot(k, v) * (1 - c)));
    return add(pivot, r);
  }

  // Apply every transform/scale/mirror step AFTER step index "from" so the feature lands
  // where it is in the finished part (e.g. hinge cups on the 38 deg ajar door).
  function laterOps(part, from) {
    return (part.steps || []).slice(from + 1).filter(s => s.kind === 'transform' || s.kind === 'scale' || s.kind === 'mirror');
  }
  function mapPoint(p, ops) {
    let q = p.slice();
    for (const st of ops) {
      if (st.kind === 'transform') {
        if (Math.abs(st.rotate_angle_deg || 0) > 1e-9) q = rotAround(q, st.rotate_pivot || [0, 0, 0], st.rotate_axis || [0, 0, 1], st.rotate_angle_deg);
        q = add(q, [st.dx || 0, st.dy || 0, st.dz || 0]);
      } else if (st.kind === 'scale' && isPt(st.origin) && Array.isArray(st.factors)) {
        q = st.origin.map((o, i) => o + (q[i] - o) * (st.factors[i] ?? 1));
      } else if (st.kind === 'mirror' && isPt(st.plane_origin) && isPt(st.plane_normal)) {
        const n = norm(st.plane_normal);
        q = sub(q, mul(n, 2 * dot(sub(q, st.plane_origin), n)));
      }
    }
    return q;
  }
  function mapDir(d, ops) {
    let q = d.slice();
    for (const st of ops) {
      if (st.kind === 'transform' && Math.abs(st.rotate_angle_deg || 0) > 1e-9) q = rotAround(q, [0, 0, 0], st.rotate_axis || [0, 0, 1], st.rotate_angle_deg);
      else if (st.kind === 'scale' && Array.isArray(st.factors)) q = q.map((v, i) => v * (st.factors[i] || 1));
      else if (st.kind === 'mirror' && isPt(st.plane_normal)) { const n = norm(st.plane_normal); q = sub(q, mul(n, 2 * dot(q, n))); }
    }
    return norm(q);
  }
  // Pocket plane basis, same as the kernel's plane_from_point_normal.
  function planeBasis(n) {
    n = norm(n);
    const ref = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const x = norm(cross(ref, n));
    const y = cross(n, x);
    return { x, y };
  }

  function partBox(part) {
    if (isPt(part?.bbox_min) && isPt(part?.bbox_max)) return { min: part.bbox_min.slice(), max: part.bbox_max.slice() };
    const e = C()?.getPartMeshEntry?.(part?.id);
    if (e && e.positions && e.positions.length >= 3) {
      const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < e.positions.length; i += 3) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], e.positions[i + k]); mx[k] = Math.max(mx[k], e.positions[i + k]); }
      return { min: mn, max: mx };
    }
    return null;
  }
  const boxCenter = (b) => b.min.map((v, i) => (v + b.max[i]) / 2);
  function boxOfPoints(pts) {
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (const p of pts) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], p[k]); mx[k] = Math.max(mx[k], p[k]); }
    return { min: mn, max: mx };
  }

  function stepTitle(part, n) {
    try {
      if (n === 1) return H().baseLabel ? H().baseLabel(part) : 'Base';
      const st = part.steps[n - 2];
      return H().stepLabel ? H().stepLabel(st) : String(st?.kind || 'Step');
    } catch { return 'Step ' + n; }
  }

  // ---------------- feature geometry ----------------
  function describe(part, n) {
    const title = stepTitle(part, n);
    if (n === 1) {
      const b = partBox(part);
      if (!b) return null;
      const bs = part.base || {};
      let dims = '';
      if (bs.kind === 'box') dims = fmt(bs.width) + ' × ' + fmt(bs.depth) + ' × ' + fmt(bs.height);
      else if (bs.kind === 'cylinder') dims = 'Ø ' + fmt(bs.diameter) + ' × ' + fmt(bs.height);
      else dims = b.max.map((v, i) => fmt(v - b.min[i])).join(' × ');
      return { kind: 'part', box: b, center: boxCenter(b), dims, title };
    }
    const idx = n - 2;
    const st = part.steps?.[idx];
    if (!st) return null;
    const ops = laterOps(part, idx);
    const pb = partBox(part);
    if ((st.kind === 'cut_hole' || st.kind === 'hole_wizard') && isPt(st.face_point)) {
      const nrm = mapDir(isPt(st.normal) ? st.normal : [0, 0, 1], ops);
      const fp = mapPoint(st.face_point, ops);
      const r = Math.max((st.diameter || 1) / 2, 0.1);
      let depth = st.depth;
      if (st.through || !(depth > 0)) {
        depth = pb ? Math.abs(dot(pb.max.map((v, i) => v - pb.min[i]), nrm.map(Math.abs))) : r * 2;
      }
      const end = sub(fp, mul(nrm, depth));
      const pts = [];
      const { x, y } = planeBasis(nrm);
      for (const c of [fp, end]) for (const sx of [-1, 1]) for (const sy of [-1, 1]) pts.push(add(c, add(mul(x, sx * r), mul(y, sy * r))));
      return { kind: 'hole', fp, nrm, r, depth, through: !!st.through, box: boxOfPoints(pts), center: sub(fp, mul(nrm, depth / 2)),
        dims: 'Ø ' + fmt(st.diameter) + ' × ' + fmt(depth) + (st.through ? ' thru' : ''), title };
    }
    if ((st.kind === 'cut_pocket' || st.kind === 'cut_rect') && isPt(st.face_point)) {
      const n0 = isPt(st.normal) ? st.normal : [0, 0, 1];
      const nrm = mapDir(n0, ops);
      const fp = mapPoint(st.face_point, ops);
      let depth = st.depth;
      if (st.through || !(depth > 0)) depth = pb ? Math.abs(dot(pb.max.map((v, i) => v - pb.min[i]), nrm.map(Math.abs))) : 10;
      const b0 = planeBasis(n0);
      const bx = mapDir(b0.x, ops), by = mapDir(b0.y, ops);
      const hw = (st.width || 1) / 2, hh = (st.height || 1) / 2;
      const corners = [];
      for (const c of [fp, sub(fp, mul(nrm, depth))]) for (const sx of [-1, 1]) for (const sy of [-1, 1]) corners.push(add(c, add(mul(bx, sx * hw), mul(by, sy * hh))));
      return { kind: 'box', corners, nrm, box: boxOfPoints(corners), center: sub(fp, mul(nrm, depth / 2)),
        dims: fmt(st.width) + ' × ' + fmt(st.height) + ' × ' + fmt(depth), title };
    }
    if (st.kind === 'sketch_extrude' || st.kind === 'rib_emboss') {
      const o = isPt(st.plane_origin) ? st.plane_origin : null;
      if (o && isPt(st.u_axis) && isPt(st.v_axis)) {
        const u = st.u_axis, v = st.v_axis, nn = isPt(st.normal) ? st.normal : norm(cross(u, v));
        const sh = st.shape || {};
        let uv = [];
        if (sh.kind === 'rect') uv = [[sh.u_min, sh.v_min], [sh.u_max, sh.v_min], [sh.u_max, sh.v_max], [sh.u_min, sh.v_max]];
        else if (sh.kind === 'circle') { const rr = sh.radius || 1; uv = [[sh.u - rr, sh.v - rr], [sh.u + rr, sh.v - rr], [sh.u + rr, sh.v + rr], [sh.u - rr, sh.v + rr]]; }
        else if (Array.isArray(sh.points)) uv = sh.points;
        if (uv.length) {
          const d = st.distance ?? st.depth ?? 0;
          const sgn = st.is_cut ? -1 : 1;
          const pts = [];
          for (const q of uv) for (const t of [0, sgn * d]) pts.push(mapPoint(add(add(o, mul(u, q[0])), add(mul(v, q[1]), mul(nn, t))), ops));
          const box = boxOfPoints(pts);
          return { kind: 'wirebox', box, center: boxCenter(box), dims: d ? 'Extrude ' + fmt(Math.abs(d)) : '', title };
        }
      }
    }
    if (st.kind === 'push_pull' && isPt(st.face_point)) {
      const fp = mapPoint(st.face_point, ops);
      const nrm = mapDir(isPt(st.normal) ? st.normal : [0, 0, 1], ops);
      const s = Math.max(Math.abs(st.distance || 0), 5);
      const box = boxOfPoints([sub(fp, [s, s, s]), add(fp, [s, s, s]), add(fp, mul(nrm, st.distance || 0))]);
      return { kind: 'pushpull', fp, nrm, dist: st.distance || 0, box, center: fp, dims: fmt(st.distance || 0), title };
    }
    if ((st.kind === 'fillet' || st.kind === 'chamfer') && Array.isArray(st.edge_points) && st.edge_points.length && !st.all_edges) {
      const pts = st.edge_points.filter(isPt).map(p => mapPoint(p, ops));
      if (pts.length) {
        const pad = Math.max(st.radius || st.distance || 2, 2) * 2;
        const box = boxOfPoints(pts);
        box.min = box.min.map(v => v - pad); box.max = box.max.map(v => v + pad);
        const c = pts.reduce((a, p) => add(a, p), [0, 0, 0]).map(v => v / pts.length);
        return { kind: 'edges', pts, box, center: c, dims: st.kind === 'fillet' ? 'R' + fmt(st.radius) : fmt(st.distance), title };
      }
    }
    if (st.kind === 'transform') {
      if (!pb) return null;
      const mv = [st.dx || 0, st.dy || 0, st.dz || 0];
      const dims = Math.abs(st.rotate_angle_deg || 0) > 0.01 ? (st.rotate_angle_deg).toFixed(1) + '°' : '[' + mv.map(fmt).join(', ') + ']';
      return { kind: 'part', box: pb, center: boxCenter(pb), dims, title, pivot: isPt(st.rotate_pivot) ? st.rotate_pivot : null };
    }
    // Anything else: owning part bounding box + center beacon.
    if (!pb) return null;
    let dims = '';
    if (st.kind === 'shell' && st.thickness != null) dims = 'Wall ' + fmt(st.thickness);
    else if (st.kind === 'fillet') dims = 'R' + fmt(st.radius);
    else if (st.kind === 'chamfer') dims = fmt(st.distance);
    return { kind: 'part', box: pb, center: boxCenter(pb), dims, title };
  }

  // ---------------- 3D highlight ----------------
  function ensureGroup() {
    if (!THREE) THREE = C()?.THREE;
    if (!THREE || !C()?.scene) return null;
    if (!group) {
      group = new THREE.Group();
      group.name = 'cc108-history-highlight';
      group.userData.cc108 = true;
      C().scene.add(group);
    }
    return group;
  }
  function disposeObj(ch) {
    ch.traverse(o => { o.geometry?.dispose?.(); if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => m.dispose?.()); });
  }
  function clearTag(tag) {
    if (!group) return;
    for (const ch of [...group.children]) if (ch.userData.tag === tag) { group.remove(ch); disposeObj(ch); }
  }
  const V = (p) => new THREE.Vector3(p[0], p[1], p[2]);

  function matLine(color, opacity) {
    return new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false });
  }
  function matMesh(color, opacity) {
    return new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
  }
  function linesFromPairs(pairs, color, opacity, tube) {
    const g = new THREE.Group();
    const pos = [];
    for (const [a, b] of pairs) pos.push(...a, ...b);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const ln = new THREE.LineSegments(geo, matLine(color, opacity));
    ln.renderOrder = 10002;
    g.add(ln);
    if (tube) {
      for (const [a, b] of pairs) {
        const A = V(a), B = V(b), L = A.distanceTo(B);
        if (L < 1e-6) continue;
        const cg = new THREE.CylinderGeometry(tube, tube, L, 8, 1, true);
        const m = new THREE.Mesh(cg, matMesh(color, opacity * 0.35));
        m.position.copy(A).add(B).multiplyScalar(0.5);
        m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize());
        m.renderOrder = 10001;
        g.add(m);
      }
    }
    return g;
  }
  function ring(center, normal, radius, color, opacity, tubeR) {
    const g = new THREE.Group();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), V(normal).normalize());
    const m = new THREE.Mesh(new THREE.TorusGeometry(radius, tubeR, 10, 64), matMesh(color, opacity));
    m.quaternion.copy(q); m.position.copy(V(center)); m.renderOrder = 10003;
    g.add(m);
    const hm = new THREE.Mesh(new THREE.TorusGeometry(radius, tubeR * 2.6, 10, 64), matMesh(color, opacity * 0.22));
    hm.quaternion.copy(q); hm.position.copy(m.position); hm.renderOrder = 10001;
    g.add(hm);
    return g;
  }
  // Scale markers to the whole model so a 1/4" hole is still obvious when the full cabinet is in view.
  function modelDiag() {
    let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity], any = false;
    for (const p of state()?.parts || []) {
      if (!isPt(p.bbox_min) || !isPt(p.bbox_max)) continue;
      any = true;
      for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], p.bbox_min[k]); mx[k] = Math.max(mx[k], p.bbox_max[k]); }
    }
    return any ? len(sub(mx, mn)) : 500;
  }
  function reticle(center, normal, radius, color, opacity) {
    // Target ring + 4 ticks around the feature, big enough to spot from the home view.
    const { x, y } = planeBasis(normal);
    const g = new THREE.Group();
    const pts = [];
    const N = 72;
    const rel = (q) => sub(q, center);
    for (let i = 0; i < N; i++) {
      const a0 = i / N * Math.PI * 2, a1 = (i + 1) / N * Math.PI * 2;
      pts.push([rel(add(center, add(mul(x, Math.cos(a0) * radius), mul(y, Math.sin(a0) * radius)))), rel(add(center, add(mul(x, Math.cos(a1) * radius), mul(y, Math.sin(a1) * radius))))]);
    }
    for (const d of [x, y, mul(x, -1), mul(y, -1)]) pts.push([rel(add(center, mul(d, radius * 0.8))), rel(add(center, mul(d, radius * 1.35)))]);
    g.add(linesFromPairs(pts, color, opacity, 0));
    const tm = new THREE.Mesh(new THREE.TorusGeometry(radius, radius * 0.035, 8, 72), matMesh(color, opacity));
    tm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), V(normal).normalize());
    tm.renderOrder = 10003;
    g.add(tm);
    g.position.copy(V(center));
    g.userData.reticle = { center: center.slice(), radius };
    return g;
  }
  function beacon(center, size, color, opacity) {
    const g = new THREE.Group();
    const s = new THREE.Mesh(new THREE.SphereGeometry(size * 0.16, 16, 12), matMesh(color, opacity));
    s.position.copy(V(center)); s.renderOrder = 10004; g.add(s);
    const halo = new THREE.Mesh(new THREE.SphereGeometry(size * 0.42, 16, 12), matMesh(color, opacity * 0.22));
    halo.position.copy(V(center)); halo.renderOrder = 10001; halo.userData.pulse = true; g.add(halo);
    const L = size * 1.6;
    const pairs = [];
    for (let k = 0; k < 3; k++) { const d = [0, 0, 0]; d[k] = L; pairs.push([sub(center, d), add(center, d)]); }
    g.add(linesFromPairs(pairs, color, opacity * 0.9, 0));
    return g;
  }
  function boxEdges(b) {
    const c = [];
    for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) c.push([x, y, z]);
    const idx = (xi, yi, zi) => xi * 4 + yi * 2 + zi;
    const pairs = [];
    for (let yi = 0; yi < 2; yi++) for (let zi = 0; zi < 2; zi++) pairs.push([c[idx(0, yi, zi)], c[idx(1, yi, zi)]]);
    for (let xi = 0; xi < 2; xi++) for (let zi = 0; zi < 2; zi++) pairs.push([c[idx(xi, 0, zi)], c[idx(xi, 1, zi)]]);
    for (let xi = 0; xi < 2; xi++) for (let yi = 0; yi < 2; yi++) pairs.push([c[idx(xi, yi, 0)], c[idx(xi, yi, 1)]]);
    return pairs;
  }
  function cornersEdges(k) {
    const pairs = [];
    for (const o of [0, 4]) { pairs.push([k[o], k[o + 1]], [k[o + 1], k[o + 3]], [k[o + 3], k[o + 2]], [k[o + 2], k[o]]); }
    for (let i = 0; i < 4; i++) pairs.push([k[i], k[i + 4]]);
    return pairs;
  }

  function buildHighlight(part, n, tag, subtle) {
    const g = ensureGroup();
    if (!g) return null;
    clearTag(tag);
    const f = describe(part, n);
    if (!f) return null;
    const color = subtle ? 0xfde047 : 0x22e6ff;
    const op = subtle ? 0.55 : 1.0;
    const diag = len(sub(f.box.max, f.box.min));
    const root = new THREE.Group();
    root.userData.tag = tag;
    root.userData.feature = { partId: part.id, n, center: f.center, box: f.box, kind: f.kind };
    if (f.kind === 'hole') {
      const tubeR = Math.max(f.r * 0.13, 0.25) * (subtle ? 0.7 : 1);
      const end = sub(f.fp, mul(f.nrm, f.depth));
      root.add(ring(f.fp, f.nrm, f.r, color, op, tubeR));
      root.add(ring(end, f.nrm, f.r, color, op * 0.85, tubeR * 0.8));
      const { x, y } = planeBasis(f.nrm);
      const pairs = [];
      for (const d of [x, y, mul(x, -1), mul(y, -1)]) pairs.push([add(f.fp, mul(d, f.r)), add(end, mul(d, f.r))]);
      const ext = Math.max(f.r * 3, 12);
      pairs.push([add(f.fp, mul(f.nrm, ext)), sub(end, mul(f.nrm, ext))]);
      root.add(linesFromPairs(pairs, color, op, subtle ? 0 : tubeR * 0.6));
      root.add(beacon(f.center, Math.max(f.r * 2.2, 6), 0xffd24a, op));
      const R = Math.max(f.r * 3.2, modelDiag() * (subtle ? 0.035 : 0.05));
      root.add(reticle(f.center, f.nrm, R, subtle ? color : 0xff3df0, op));
      root.add(reticle(f.center, f.nrm, R * 0.62, color, op * 0.9));
    } else if (f.kind === 'box') {
      root.add(linesFromPairs(cornersEdges(f.corners), color, op, subtle ? 0 : Math.max(diag * 0.012, 0.3)));
      root.add(beacon(f.center, Math.max(diag * 0.25, 6), 0xffd24a, op));
      root.add(reticle(f.center, f.nrm, Math.max(diag * 0.9, modelDiag() * 0.045), subtle ? color : 0xff3df0, op));
    } else if (f.kind === 'edges') {
      for (const p of f.pts) root.add(beacon(p, Math.max(diag * 0.2, 5), color, op));
    } else if (f.kind === 'pushpull') {
      root.add(linesFromPairs([[f.fp, add(f.fp, mul(f.nrm, f.dist || 0))]], color, op, 0));
      root.add(beacon(f.fp, 8, 0xffd24a, op));
    } else {
      const b = { min: f.box.min.map(v => v - 0.6), max: f.box.max.map(v => v + 0.6) };
      root.add(linesFromPairs(boxEdges(b), color, op * (f.kind === 'part' ? 0.9 : 1), subtle ? 0 : Math.max(diag * 0.004, 0.3)));
      root.add(beacon(f.pivot || f.center, Math.max(Math.min(diag * 0.08, 40), 6), 0xffd24a, op));
    }
    g.add(root);
    return f;
  }

  function pulse() {
    requestAnimationFrame(pulse);
    if (!group || !group.children.length) return;
    const t = (performance.now() - pulseT0) / 1000;
    const k = 1 + 0.25 * Math.sin(t * 4.2);
    group.traverse(o => { if (o.userData.pulse) o.scale.setScalar(k); });
    // Keep target rings about the same on-screen size (~46 px radius) at any zoom.
    const cam = C().camera, ctl = C().controls;
    if (!cam || !ctl) return;
    const vh = C().renderer?.domElement?.clientHeight || 800;
    group.traverse(o => {
      const rt = o.userData.reticle;
      if (!rt) return;
      let wpp;
      if (cam.isOrthographicCamera) wpp = (cam.top - cam.bottom) / (cam.zoom || 1) / vh;
      else wpp = 2 * cam.position.distanceTo(V(rt.center)) * Math.tan((cam.fov || 45) * Math.PI / 360) / vh;
      const want = Math.min(rt.radius, Math.max(wpp * 46, rt.radius * 0.12));
      o.scale.setScalar(want / rt.radius);
    });
  }
  requestAnimationFrame(pulse);

  // ---------------- top pill ----------------
  let pill = null;
  function ensurePill() {
    if (pill && pill.isConnected) return pill;
    const bar = document.getElementById('cv-mode-bar');
    if (!bar) return null;
    pill = document.createElement('div');
    pill.id = 'cv-feat-pill';
    pill.className = 'cv-feat-pill hidden';
    pill.setAttribute('role', 'status');
    pill.innerHTML = '<span class="cv-feat-pill-dot"></span>'
      + '<span class="cv-feat-pill-text" id="cv-feat-pill-text"></span>'
      + '<span class="cv-feat-pill-dims" id="cv-feat-pill-dims"></span>'
      + '<button type="button" id="cv-feat-pill-zoom" title="Zoom to Feature: fly the camera in to frame this feature up close">Zoom</button>'
      + '<button type="button" id="cv-feat-pill-edit" title="Edit this step\'s parameters">Edit</button>'
      + '<button type="button" id="cv-feat-pill-x" class="cv-feat-pill-x" title="Clear the feature highlight (Esc)" aria-label="Close">×</button>';
    bar.appendChild(pill);
    for (const ev of ['pointerdown', 'mousedown', 'wheel', 'dblclick']) pill.addEventListener(ev, (e) => e.stopPropagation());
    pill.querySelector('#cv-feat-pill-zoom').onclick = (e) => { e.stopPropagation(); zoomToPinned(); };
    pill.querySelector('#cv-feat-pill-edit').onclick = (e) => { e.stopPropagation(); editPinned(); };
    pill.querySelector('#cv-feat-pill-x').onclick = (e) => { e.stopPropagation(); clearPinned(); };
    return pill;
  }
  function showPill(part, n, f) {
    const p = ensurePill();
    if (!p) return;
    const label = f.title + ' · ' + part.name;
    const t = p.querySelector('#cv-feat-pill-text');
    t.textContent = label;
    t.title = 'Step ' + n + ': ' + label;
    const d = p.querySelector('#cv-feat-pill-dims');
    d.textContent = f.dims || '';
    d.style.display = f.dims ? '' : 'none';
    p.dataset.partId = part.id;
    p.dataset.n = String(n);
    p.classList.remove('hidden');
  }
  function hidePill() { if (pill) pill.classList.add('hidden'); }

  // ---------------- row / part list marking ----------------
  function markRows() {
    document.querySelectorAll('.hist-row.cc108-hist-step').forEach(r => r.classList.remove('cc108-hist-step'));
    document.querySelectorAll('.part-row.cc108-hist-part').forEach(r => r.classList.remove('cc108-hist-part'));
    if (!pinned) return;
    if (C()?.getSelectedPartId?.() === pinned.partId) {
      const row = document.querySelector('#hist-section .hist-row[data-hist-n="' + pinned.n + '"]');
      if (row) row.classList.add('cc108-hist-step');
    }
    const pr = document.querySelector('#parts-list .part-row[data-part-id="' + CSS.escape(pinned.partId) + '"]');
    if (pr) pr.classList.add('cc108-hist-part');
  }

  function showPinned(partId, n, source) {
    const part = getPart(partId);
    if (!part) return false;
    const f = buildHighlight(part, n, 'pinned', false);
    if (!f) return false;
    pinned = { partId, n, source: source || 'click' };
    if (hover) { clearTag('hover'); hover = null; }
    showPill(part, n, f);
    markRows();
    return true;
  }
  function clearPinned() {
    pinned = null;
    clearTag('pinned');
    hidePill();
    markRows();
  }

  function editPinned() {
    if (!pinned) return;
    if (C().getSelectedPartId() !== pinned.partId) return;
    try { H().openEditor(pinned.n); } catch (e) { console.warn('CC-108 edit', e); }
  }

  // ---------------- zoom ----------------
  function zoomToPinned() {
    if (!pinned || !THREE) return false;
    const part = getPart(pinned.partId);
    const f = part && describe(part, pinned.n);
    if (!f) return false;
    const cam = C().camera, controls = C().controls;
    const box = new THREE.Box3(V(f.box.min), V(f.box.max));
    let size = new THREE.Vector3(); box.getSize(size);
    // Give small features (a 1/4" dogbone hole) some surrounding context.
    const minExt = Math.max(size.length() * 0.6, 45);
    box.expandByVector(new THREE.Vector3(Math.max(0, minExt - size.x) / 2, Math.max(0, minExt - size.y) / 2, Math.max(0, minExt - size.z) / 2));
    box.getSize(size);
    const center = new THREE.Vector3(); box.getCenter(center);
    let dir = cam.position.clone().sub(controls.target);
    if (dir.lengthSq() < 1e-6) dir.set(0.72, -0.78, 0.62);
    dir.normalize();
    if ((f.kind === 'hole' || f.kind === 'box' || f.kind === 'pushpull') && f.nrm) {
      const nn = V(f.nrm).normalize();
      if (nn.dot(dir) < 0.15) nn.negate();
      dir = nn.multiplyScalar(0.75).add(dir.multiplyScalar(0.6)).normalize();
    }
    const corners = [];
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) corners.push(new THREE.Vector3(x, y, z));
    const probe = cam.clone();
    const coverage = (dist) => {
      probe.position.copy(center).addScaledVector(dir, dist);
      probe.up.set(0, 0, 1);
      probe.lookAt(center);
      probe.updateMatrixWorld(true);
      probe.updateProjectionMatrix();
      let a = -Infinity, b = Infinity, c = -Infinity, d = Infinity;
      for (const q of corners) { const v = q.clone().project(probe); a = Math.max(a, v.x); b = Math.min(b, v.x); c = Math.max(c, v.y); d = Math.min(d, v.y); }
      return Math.max((a - b) / 2, (c - d) / 2);
    };
    let dist;
    if (cam.isOrthographicCamera) {
      dist = cam.position.distanceTo(controls.target);
    } else {
      const want = 0.55;
      let lo = 0.5, hi = Math.max(1000, cam.position.distanceTo(center) * 4, size.length() * 40);
      for (let i = 0; i < 48; i++) { const mid = (lo + hi) / 2; if (coverage(mid) > want) lo = mid; else hi = mid; }
      dist = Math.max((lo + hi) / 2, (controls.minDistance || 0) + 0.1);
    }
    camTween = { sp: cam.position.clone(), ep: center.clone().addScaledVector(dir, dist), st: controls.target.clone(), et: center.clone(), t0: performance.now(), dur: 650 };
    requestAnimationFrame(stepTween);
    return true;
  }
  function stepTween() {
    if (!camTween) return;
    const cam = C().camera, controls = C().controls;
    const t = Math.min(1, (performance.now() - camTween.t0) / camTween.dur);
    const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    cam.position.lerpVectors(camTween.sp, camTween.ep, e);
    controls.target.lerpVectors(camTween.st, camTween.et, e);
    cam.up.set(0, 0, 1);
    cam.lookAt(controls.target);
    if (t >= 1) { camTween = null; controls.update(); return; }
    requestAnimationFrame(stepTween);
  }
  window.addEventListener('pointerdown', (e) => { if (!(e.target && e.target.closest && e.target.closest('#cv-feat-pill'))) camTween = null; }, true);

  // ---------------- history row events ----------------
  function rowInfo(row) {
    const n = parseInt(row.dataset.histN, 10);
    if (!row.closest('#hist-section') || !Number.isFinite(n)) return null;
    const list = row.closest('.hist-list');
    const partId = C()?.getSelectedPartId?.();
    if (!partId) return null;
    return { n, partId, rbMode: !!(list && list.classList.contains('rb-mode')) };
  }

  document.addEventListener('click', (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    const row = t.closest('.hist-row');
    if (!row || t.closest('button')) return;
    const info = rowInfo(row);
    if (!info) return;
    if (info.rbMode) { setTimeout(checkRollback, 0); return; }
    // Normal mode: show where the feature is + the top pill instead of the floating Edit pop-up
    // (the pill's Edit button opens that existing editor).
    e.stopPropagation();
    e.preventDefault();
    try { H()?.closeEditor?.(); } catch {}
    if (pinned && pinned.partId === info.partId && pinned.n === info.n && pinned.source === 'click') { clearPinned(); return; }
    showPinned(info.partId, info.n, 'click');
  }, true);

  document.addEventListener('pointerover', (e) => {
    const row = e.target?.closest?.('.hist-row');
    if (!row) return;
    const info = rowInfo(row);
    if (!info) return;
    if (hover && hover.partId === info.partId && hover.n === info.n) return;
    if (pinned && pinned.partId === info.partId && pinned.n === info.n) { clearTag('hover'); hover = null; return; }
    const part = getPart(info.partId);
    if (!part) return;
    hover = { partId: info.partId, n: info.n };
    buildHighlight(part, info.n, 'hover', true);
  }, true);
  document.addEventListener('pointerout', (e) => {
    const row = e.target?.closest?.('.hist-row');
    if (!row) return;
    if (e.relatedTarget && row.contains(e.relatedTarget)) return;
    if (hover) { clearTag('hover'); hover = null; }
  }, true);

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !pinned) return;
    if (document.getElementById('hist-edit-pop')) return; // first Esc closes the Edit pop-up
    clearPinned();
  }, false);

  // ---------------- rollback watcher ----------------
  function checkRollback() {
    const rb = H()?.getRollback?.();
    const key = rb ? rb.partId + ':' + rb.index : '';
    if (key === lastRbKey) return;
    lastRbKey = key;
    if (rb && rb.index < rb.total) showPinned(rb.partId, rb.index, 'rollback');
    else if (pinned && pinned.source === 'rollback') clearPinned();
  }
  setInterval(() => {
    try {
      checkRollback();
      if (pinned) {
        const part = getPart(pinned.partId);
        const total = part ? 1 + (part.steps?.length || 0) : 0;
        if (!part || pinned.n > total) { clearPinned(); return; }
        if (C().getSelectedPartId() !== pinned.partId && pinned.source === 'click') { clearPinned(); return; }
        markRows();
        if (group && !group.parent && C().scene) C().scene.add(group);
      }
    } catch {}
  }, 200);

  // ---------------- styles ----------------
  const css = document.createElement('style');
  css.id = 'cc108-history-highlight-css';
  css.textContent = [
    '.cv-feat-pill{position:relative;display:flex;flex-direction:row;flex-wrap:nowrap;align-items:center;gap:8px;white-space:nowrap;',
    'background:rgba(15,23,42,.9);color:#f8fafc;border:1px solid rgba(34,230,255,.75);border-radius:999px;padding:3px 5px 3px 10px;',
    'font-size:12px;font-weight:600;box-shadow:0 4px 14px rgba(15,23,42,.25),0 0 10px rgba(34,230,255,.35);pointer-events:auto;user-select:none;max-height:32px;min-width:0;}',
    '.cv-feat-pill.hidden{display:none;}',
    '.cv-feat-pill-dot{width:9px;height:9px;border-radius:50%;background:#22e6ff;box-shadow:0 0 8px #22e6ff;flex:0 0 auto;}',
    '.cv-feat-pill-text{max-width:230px;flex:0 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;}',
    '.cv-feat-pill-dims{flex:0 0 auto;color:#fde047;font-variant-numeric:tabular-nums;padding-left:8px;border-left:1px solid rgba(148,163,184,.35);}',
    '.cv-feat-pill button{flex:0 0 auto;border:1px solid rgba(148,163,184,.45);background:rgba(30,41,59,.9);color:#f8fafc;border-radius:999px;',
    'font-size:11.5px;font-weight:600;padding:2px 9px;cursor:pointer;line-height:1.4;}',
    '.cv-feat-pill button:hover{background:#0e7490;border-color:#22e6ff;}',
    '.cv-feat-pill .cv-feat-pill-x{padding:1px 7px;font-size:14px;}',
    '.hist-row.cc108-hist-step{border-color:#06b6d4 !important;background:rgba(34,230,255,.12);box-shadow:0 0 0 1px #06b6d4 inset;}',
    '.part-row.cc108-hist-part{box-shadow:inset 3px 0 0 #22d3ee;}',
  ].join('');
  document.head.appendChild(css);

  window.ChipCADHistoryHighlight = {
    show: (partId, n) => showPinned(partId, n, 'click'),
    clear: () => clearPinned(),
    zoom: () => zoomToPinned(),
    getPinned: () => pinned ? { ...pinned } : null,
    describe: (partId, n) => { const p = getPart(partId); return p ? describe(p, n) : null; },
    getGroupInfo: () => {
      if (!group) return null;
      const kids = group.children.filter(c => c.userData.tag === 'pinned');
      return { inScene: !!group.parent, pinnedChildren: kids.length, hoverChildren: group.children.filter(c => c.userData.tag === 'hover').length,
        feature: kids[0]?.userData.feature || null };
    },
  };
})();
