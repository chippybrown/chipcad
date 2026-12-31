// CC-108 / CC-142: History / Part Steps feature locator + Builder's-View auto-zoom & fly-to.
// Clicking (or stepping through) a History step highlights the exact 3D operation
// (dado, rabbet, notch, dogbone, hole, pocket, sketch extrude, push/pull, chamfer/fillet, shell, base)
// and smoothly flies the camera to a builder's-eye 3/4 view looking directly at the working face
// of that exact operation, framed tightly with surrounding board context.
(function () {
  const C = () => window.ChipCAD;
  const H = () => window.ChipCADHistory;
  let THREE = null;

  let pinned = null;      // { partId, n, source: 'click'|'rollback'|'key' }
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
    if (part?.base?.kind === 'box' && isPt(part.base.origin)) {
      const o = part.base.origin;
      return { min: o.slice(), max: [o[0] + (part.base.width || 0), o[1] + (part.base.depth || 0), o[2] + (part.base.height || 0)] };
    }
    return null;
  }
  const boxCenter = (b) => b.min.map((v, i) => (v + b.max[i]) / 2);
  function boxOfPoints(pts) {
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (const p of pts) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], p[k]); mx[k] = Math.max(mx[k], p[k]); }
    return { min: mn, max: mx };
  }
  function pointInBox(p, b, tol) {
    const t = tol || 0;
    return p[0] >= b.min[0] - t && p[0] <= b.max[0] + t
      && p[1] >= b.min[1] - t && p[1] <= b.max[1] + t
      && p[2] >= b.min[2] - t && p[2] <= b.max[2] + t;
  }

  // Ensure a face normal at face_point points OUTWARD (from part material into open air),
  // regardless of whether a step stored outward face normal or inward drill direction.
  function orientOutwardAt(fp, nrm, pb) {
    const n = norm(nrm);
    if (!pb) return n;
    const span = sub(pb.max, pb.min);
    const eps = Math.max(0.5, Math.min(len(span) * 0.01, 2.0));
    const plusIn = pointInBox(add(fp, mul(n, eps)), pb, 0.05);
    const minusIn = pointInBox(sub(fp, mul(n, eps)), pb, 0.05);
    if (plusIn && !minusIn) return mul(n, -1);
    return n;
  }

  // Infer the outward working-face normal for a feature bounding box relative to its parent part box.
  // Returns a unit vector pointing FROM the board interior OUT through the open face(s) of the cut,
  // so a builder looking from +viewNormal sees directly into the dado, rabbet, notch, or edge.
  function inferOutwardNormal(featBox, pb) {
    if (!pb) return [0.65, -0.85, 0.55];
    const acc = [0, 0, 0];
    let any = false;
    for (let k = 0; k < 3; k++) {
      const pSpan = pb.max[k] - pb.min[k];
      if (pSpan < 1e-6) continue;
      const fSpan = featBox.max[k] - featBox.min[k];
      const tol = Math.max(1.5, pSpan * 0.025);
      const touchesMax = featBox.max[k] >= pb.max[k] - tol;
      const touchesMin = featBox.min[k] <= pb.min[k] + tol;
      if (touchesMax && !touchesMin) {
        // Shallow axis (cut depth) gets primary weight; secondary open edge (like rabbet side) gets secondary weight.
        acc[k] += (fSpan < pSpan * 0.6) ? 1.0 : 0.42;
        any = true;
      } else if (touchesMin && !touchesMax) {
        acc[k] -= (fSpan < pSpan * 0.6) ? 1.0 : 0.42;
        any = true;
      }
    }
    if (any && len(acc) > 1e-6) return norm(acc);
    // Fallback (e.g., through-cut or fully interior): pick the side of the thinnest board axis or closest face.
    const fc = boxCenter(featBox);
    const pc = boxCenter(pb);
    const d = sub(fc, pc);
    if (len(d) > 1e-3) return norm(d);
    // Pick thinnest part axis pointing toward front/outside
    const spans = [pb.max[0] - pb.min[0], pb.max[1] - pb.min[1], pb.max[2] - pb.min[2]];
    const minAxis = spans[0] <= spans[1] && spans[0] <= spans[2] ? 0 : (spans[1] <= spans[2] ? 1 : 2);
    const out = [0, 0, 0];
    out[minAxis] = minAxis === 1 ? -1 : 1;
    return out;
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
      return { kind: 'part', box: b, center: boxCenter(b), viewNormal: norm([0.62, -0.82, 0.45]), dims, title };
    }
    const idx = n - 2;
    const st = part.steps?.[idx];
    if (!st) return null;
    const ops = laterOps(part, idx);
    const pb = partBox(part);

    // CC-142: Joinery operations (dado, rabbet, notch, tab & slot, CNC dogbones)
    if (st.kind === 'joinery' && Array.isArray(st.tools) && st.tools.length) {
      const allPts = [];
      const toolBoxes = [];
      const dogbones = [];
      for (const t of st.tools) {
        if (t.shape === 'cyl' && isPt(t.a) && isPt(t.b)) {
          const p0 = mapPoint(t.a, ops);
          const ax = mapDir(t.b, ops);
          const h = Math.max(t.height || st.depth || 1, 0.5);
          const r = Math.max(t.radius || (st.bit_diameter ? st.bit_diameter / 2 : 1.5), 0.25);
          const p1 = add(p0, mul(ax, h));
          const { x, y } = planeBasis(ax);
          for (const c of [p0, p1]) {
            for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
              allPts.push(add(c, add(mul(x, sx * r), mul(y, sy * r))));
            }
          }
          dogbones.push({ p0, p1, ax, r, h, center: add(p0, mul(ax, h / 2)) });
        } else if (t.shape === 'prism' && Array.isArray(t.points) && t.points.length) {
          const nAx = Array.isArray(t.normal) ? t.normal : [0, 0, 1];
          const uAx = Array.isArray(t.u_axis) ? t.u_axis : [1, 0, 0];
          const vAx = Array.isArray(t.v_axis) ? t.v_axis : [0, 1, 0];
          const origin = Array.isArray(t.plane_origin) ? t.plane_origin : (t.a || [0, 0, 0]);
          const dist = Math.max(t.distance || 1, 0.5);
          for (const uv of t.points) {
            for (const s of [0, dist]) {
              const p = [
                origin[0] + uAx[0] * uv[0] + vAx[0] * uv[1] + nAx[0] * s,
                origin[1] + uAx[1] * uv[0] + vAx[1] * uv[1] + nAx[1] * s,
                origin[2] + uAx[2] * uv[0] + vAx[2] * uv[1] + nAx[2] * s,
              ];
              allPts.push(mapPoint(p, ops));
            }
          }
        } else if (isPt(t.a) && isPt(t.b)) {
          const mn = [Math.min(t.a[0], t.b[0]), Math.min(t.a[1], t.b[1]), Math.min(t.a[2], t.b[2])];
          const mx = [Math.max(t.a[0], t.b[0]), Math.max(t.a[1], t.b[1]), Math.max(t.a[2], t.b[2])];
          const corners = [];
          for (const x of [mn[0], mx[0]]) for (const y of [mn[1], mx[1]]) for (const z of [mn[2], mx[2]]) {
            const mp = mapPoint([x, y, z], ops);
            corners.push(mp);
            allPts.push(mp);
          }
          toolBoxes.push({ corners, box: boxOfPoints(corners), cut: t.cut !== false });
        }
      }
      if (allPts.length) {
        const box = boxOfPoints(allPts);
        const center = boxCenter(box);
        const viewNormal = inferOutwardNormal(box, pb);
        const dimsParts = [];
        const ext = sub(box.max, box.min).sort((a, b) => b - a);
        if (st.depth > 0) dimsParts.push('Depth ' + fmt(st.depth));
        if (ext[0] > 0) dimsParts.push('L ' + fmt(ext[0]));
        if (dogbones.length) dimsParts.push(dogbones.length + (dogbones.length === 1 ? ' dogbone' : ' dogbones'));
        return {
          kind: 'joinery',
          jointType: st.joint_type || 'joinery',
          box,
          center,
          viewNormal,
          nrm: viewNormal,
          toolBoxes,
          dogbones,
          dims: dimsParts.join(' · '),
          title: st.label ? (st.label + (st.dogbones && dogbones.length ? ' + Dogbone' : '')) : title,
        };
      }
    }

    if ((st.kind === 'cut_hole' || st.kind === 'hole_wizard') && isPt(st.face_point)) {
      const rawNrm = mapDir(isPt(st.normal) ? st.normal : [0, 0, 1], ops);
      const fp = mapPoint(st.face_point, ops);
      const nrm = orientOutwardAt(fp, rawNrm, pb);
      const r = Math.max((st.diameter || 1) / 2, 0.1);
      let depth = st.depth;
      if (st.through || !(depth > 0)) {
        depth = pb ? Math.abs(dot(pb.max.map((v, i) => v - pb.min[i]), nrm.map(Math.abs))) : r * 2;
      }
      const end = sub(fp, mul(nrm, depth));
      const pts = [];
      const { x, y } = planeBasis(nrm);
      for (const c of [fp, end]) for (const sx of [-1, 1]) for (const sy of [-1, 1]) pts.push(add(c, add(mul(x, sx * r), mul(y, sy * r))));
      return {
        kind: 'hole', fp, nrm, viewNormal: nrm, r, depth, through: !!st.through,
        box: boxOfPoints(pts), center: sub(fp, mul(nrm, depth / 2)),
        dims: 'Ø ' + fmt(st.diameter) + ' × ' + fmt(depth) + (st.through ? ' thru' : ''), title
      };
    }

    if ((st.kind === 'cut_pocket' || st.kind === 'cut_rect') && isPt(st.face_point)) {
      const n0 = isPt(st.normal) ? st.normal : [0, 0, 1];
      const rawNrm = mapDir(n0, ops);
      const fp = mapPoint(st.face_point, ops);
      const nrm = orientOutwardAt(fp, rawNrm, pb);
      let depth = st.depth;
      if (st.through || !(depth > 0)) depth = pb ? Math.abs(dot(pb.max.map((v, i) => v - pb.min[i]), nrm.map(Math.abs))) : 10;
      const b0 = planeBasis(n0);
      const bx = mapDir(b0.x, ops), by = mapDir(b0.y, ops);
      const hw = (st.width || 1) / 2, hh = (st.height || 1) / 2;
      const corners = [];
      for (const c of [fp, sub(fp, mul(nrm, depth))]) for (const sx of [-1, 1]) for (const sy of [-1, 1]) corners.push(add(c, add(mul(bx, sx * hw), mul(by, sy * hh))));
      return {
        kind: 'box', corners, nrm, viewNormal: nrm, box: boxOfPoints(corners), center: sub(fp, mul(nrm, depth / 2)),
        dims: fmt(st.width) + ' × ' + fmt(st.height) + ' × ' + fmt(depth), title
      };
    }

    if (st.kind === 'sketch_extrude' || st.kind === 'rib_emboss') {
      if (isPt(st.plane_origin) && isPt(st.u_axis) && isPt(st.v_axis) && isPt(st.normal)) {
        const o = st.plane_origin, u = st.u_axis, v = st.v_axis, nn = st.normal;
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
          const rawN = mapDir(nn, ops);
          const viewNormal = st.is_cut ? orientOutwardAt(mapPoint(o, ops), rawN, pb) : rawN;
          return { kind: 'wirebox', box, center: boxCenter(box), nrm: viewNormal, viewNormal, dims: d ? 'Extrude ' + fmt(Math.abs(d)) : '', title };
        }
      }
    }

    if (st.kind === 'push_pull' && isPt(st.face_point)) {
      const fp = mapPoint(st.face_point, ops);
      const rawNrm = mapDir(isPt(st.normal) ? st.normal : [0, 0, 1], ops);
      const nrm = orientOutwardAt(fp, rawNrm, pb);
      const s = Math.max(Math.abs(st.distance || 0), 12);
      const box = boxOfPoints([sub(fp, [s, s, s]), add(fp, [s, s, s]), add(fp, mul(nrm, st.distance || 0))]);
      return { kind: 'pushpull', fp, nrm, viewNormal: nrm, dist: st.distance || 0, box, center: fp, dims: fmt(st.distance || 0), title };
    }

    if ((st.kind === 'fillet' || st.kind === 'chamfer') && Array.isArray(st.edge_points) && st.edge_points.length && !st.all_edges) {
      const pts = st.edge_points.filter(isPt).map(p => mapPoint(p, ops));
      if (pts.length) {
        const pad = Math.max(st.radius || st.distance || 2, 2) * 2;
        const box = boxOfPoints(pts);
        box.min = box.min.map(v => v - pad); box.max = box.max.map(v => v + pad);
        const c = pts.reduce((a, p) => add(a, p), [0, 0, 0]).map(v => v / pts.length);
        const viewNormal = inferOutwardNormal(box, pb);
        return { kind: 'edges', pts, box, center: c, nrm: viewNormal, viewNormal, dims: st.kind === 'fillet' ? 'R' + fmt(st.radius) : fmt(st.distance), title };
      }
    }

    if (st.kind === 'shell' && pb) {
      let viewNormal = norm([0.62, -0.82, 0.55]);
      if (Array.isArray(st.open_face_points) && st.open_face_points.length && isPt(st.open_face_points[0])) {
        const fp = mapPoint(st.open_face_points[0], ops);
        const pad = 2;
        const fbox = { min: fp.map(v => v - pad), max: fp.map(v => v + pad) };
        viewNormal = inferOutwardNormal(fbox, pb);
      }
      return { kind: 'part', box: pb, center: boxCenter(pb), viewNormal, dims: st.thickness != null ? 'Wall ' + fmt(st.thickness) : '', title };
    }

    if (st.kind === 'transform') {
      if (!pb) return null;
      const mv = [st.dx || 0, st.dy || 0, st.dz || 0];
      const dims = Math.abs(st.rotate_angle_deg || 0) > 0.01 ? (st.rotate_angle_deg).toFixed(1) + '°' : '[' + mv.map(fmt).join(', ') + ']';
      return { kind: 'part', box: pb, center: boxCenter(pb), viewNormal: norm([0.62, -0.82, 0.45]), dims, title, pivot: isPt(st.rotate_pivot) ? st.rotate_pivot : null };
    }

    // Anything else: owning part bounding box + center beacon.
    if (!pb) return null;
    let dims = '';
    if (st.kind === 'shell' && st.thickness != null) dims = 'Wall ' + fmt(st.thickness);
    else if (st.kind === 'fillet') dims = 'R' + fmt(st.radius);
    else if (st.kind === 'chamfer') dims = fmt(st.distance);
    return { kind: 'part', box: pb, center: boxCenter(pb), viewNormal: norm([0.62, -0.82, 0.45]), dims, title };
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
    root.userData.feature = { partId: part.id, n, center: f.center, box: f.box, kind: f.kind, viewNormal: f.viewNormal };

    if (f.kind === 'joinery') {
      // Glowing wireframe + translucent fill for each dado/rabbet/notch tool box
      const tubeW = subtle ? 0 : Math.min(Math.max(diag * 0.004, 0.35), 1.4);
      for (const tb of f.toolBoxes || []) {
        root.add(linesFromPairs(cornersEdges(tb.corners), color, op, tubeW));
        const sz = sub(tb.box.max, tb.box.min);
        const bc = boxCenter(tb.box);
        const fill = new THREE.Mesh(
          new THREE.BoxGeometry(Math.max(sz[0], 0.2), Math.max(sz[1], 0.2), Math.max(sz[2], 0.2)),
          matMesh(color, subtle ? 0.08 : 0.16)
        );
        fill.position.copy(V(bc));
        fill.renderOrder = 10000;
        root.add(fill);
      }
      // Distinct glowing magenta/gold rings for each CNC dogbone corner cylinder
      for (const db of f.dogbones || []) {
        const dbCol = subtle ? 0xfde047 : 0xff3df0;
        const tr = Math.max(db.r * 0.18, 0.25);
        root.add(ring(db.p0, db.ax, db.r, dbCol, op, tr));
        root.add(ring(db.p1, db.ax, db.r, dbCol, op, tr));
        const { x, y } = planeBasis(db.ax);
        const pairs = [];
        for (const d of [x, y, mul(x, -1), mul(y, -1)]) pairs.push([add(db.p0, mul(d, db.r)), add(db.p1, mul(d, db.r))]);
        root.add(linesFromPairs(pairs, dbCol, op, 0));
      }
      // Target beacon & pulsing reticle at operation center on the working face normal
      const bSz = Math.min(Math.max(diag * 0.06, 8), 26);
      root.add(beacon(f.center, bSz, 0xffd24a, op));
      const R = Math.max(Math.min(diag * 0.22, 65), modelDiag() * (subtle ? 0.025 : 0.035));
      root.add(reticle(f.center, f.viewNormal || [0, 0, 1], R, subtle ? color : 0xff3df0, op));
      root.add(reticle(f.center, f.viewNormal || [0, 0, 1], R * 0.62, color, op * 0.9));
    } else if (f.kind === 'hole') {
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
      root.add(beacon(f.fp, Math.max(f.r * 2.0, 5), 0xffd24a, op));
      const R = Math.max(f.r * 3.2, modelDiag() * (subtle ? 0.035 : 0.05));
      root.add(reticle(f.fp, f.nrm, R, subtle ? color : 0xff3df0, op));
      root.add(reticle(f.fp, f.nrm, R * 0.62, color, op * 0.9));
    } else if (f.kind === 'box') {
      root.add(linesFromPairs(cornersEdges(f.corners), color, op, subtle ? 0 : Math.max(diag * 0.012, 0.3)));
      root.add(beacon(f.center, Math.max(diag * 0.25, 6), 0xffd24a, op));
      root.add(reticle(f.center, f.nrm, Math.max(diag * 0.9, modelDiag() * 0.045), subtle ? color : 0xff3df0, op));
    } else if (f.kind === 'edges') {
      for (const p of f.pts) root.add(beacon(p, Math.min(Math.max(diag * 0.08, 5), 18), color, op));
      root.add(linesFromPairs(boxEdges(f.box), color, op * 0.75, 0));
      root.add(reticle(f.center, f.viewNormal || [0, -1, 0], Math.max(Math.min(diag * 0.25, 60), 18), subtle ? color : 0xff3df0, op));
    } else if (f.kind === 'pushpull') {
      root.add(linesFromPairs([[f.fp, add(f.fp, mul(f.nrm, f.dist || 0))]], color, op, 0));
      root.add(beacon(f.fp, 8, 0xffd24a, op));
      root.add(reticle(f.fp, f.nrm, Math.max(modelDiag() * 0.035, 18), subtle ? color : 0xff3df0, op));
    } else {
      const b = { min: f.box.min.map(v => v - 0.6), max: f.box.max.map(v => v + 0.6) };
      root.add(linesFromPairs(boxEdges(b), color, op * (f.kind === 'part' ? 0.9 : 1), subtle ? 0 : Math.min(Math.max(diag * 0.004, 0.3), 1.5)));
      root.add(beacon(f.pivot || f.center, Math.max(Math.min(diag * 0.08, 40), 6), 0xffd24a, op));
      if (f.kind === 'wirebox') {
        root.add(reticle(f.center, f.viewNormal || [0, 0, 1], Math.max(Math.min(diag * 0.35, 60), 16), subtle ? color : 0xff3df0, op));
      }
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
    const cam = C().camera, ctl = C().controls;
    if (!cam || !ctl) return;
    const vh = C().renderer?.domElement?.clientHeight || 800;
    group.traverse(o => {
      const rt = o.userData.reticle;
      if (!rt) return;
      let wpp;
      if (cam.isOrthographicCamera) wpp = (cam.top - cam.bottom) / (cam.zoom || 1) / vh;
      else wpp = 2 * cam.position.distanceTo(V(rt.center)) * Math.tan((cam.fov || 45) * Math.PI / 360) / vh;
      const want = Math.min(rt.radius, Math.max(wpp * 42, rt.radius * 0.12));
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
      + '<button type="button" id="cv-feat-pill-zoom" title="Zoom to Feature: fly the camera to a builder\x27s-eye view of this operation">Zoom</button>'
      + '<button type="button" id="cv-feat-pill-edit" title="Edit this step\x27s parameters">Edit</button>'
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

  function showPinned(partId, n, source, opts) {
    const part = getPart(partId);
    if (!part) return false;
    const f = buildHighlight(part, n, 'pinned', false);
    if (!f) return false;
    pinned = { partId, n, source: source || 'click' };
    if (hover) { clearTag('hover'); hover = null; }
    showPill(part, n, f);
    markRows();
    // CC-142: Auto-fly camera to builder's-eye view of this exact operation
    if (!opts || opts.zoom !== false) zoomToPinned();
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

  // ---------------- CC-142: Builder's-eye 3/4 view & smooth fly-to ----------------
  // Ray vs AABB intersection test (t in [tMin, tMax]) to prefer an unobstructed 3/4 builder angle
  // when a part sits inside a multi-part assembly (e.g. cabinet side behind a closed door).
  function rayHitsBox(origin, dir, b, tMin, tMax) {
    let lo = tMin, hi = tMax;
    for (let k = 0; k < 3; k++) {
      const d = dir[k];
      if (Math.abs(d) < 1e-8) {
        if (origin[k] < b.min[k] || origin[k] > b.max[k]) return false;
      } else {
        let t1 = (b.min[k] - origin[k]) / d;
        let t2 = (b.max[k] - origin[k]) / d;
        if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
        lo = Math.max(lo, t1);
        hi = Math.min(hi, t2);
        if (lo > hi) return false;
      }
    }
    return true;
  }

  function occlusionScore(origin, dirVec, partId, maxDist) {
    const parts = state()?.parts || [];
    const d = [dirVec.x, dirVec.y, dirVec.z];
    let hits = 0;
    for (const p of parts) {
      if (p.id === partId || p.visible === false) continue;
      if (!isPt(p.bbox_min) || !isPt(p.bbox_max)) continue;
      if (rayHitsBox(origin, d, { min: p.bbox_min, max: p.bbox_max }, 4, maxDist)) hits++;
    }
    return hits;
  }

  // Computes a natural 3/4 builder's viewing direction looking directly at the working face
  // (+viewNormal) of the operation, offset ~25-32 deg azimuth & elevation with Z up,
  // choosing the less-occluded azimuth side when inside an assembly.
  function builderViewDir(f, partId, estDist) {
    const rawN = f.viewNormal || f.nrm;
    if (!rawN) return new THREE.Vector3(0.62, -0.82, 0.45).normalize();
    const outN = V(rawN).normalize();
    const worldUp = new THREE.Vector3(0, 0, 1);

    if (Math.abs(outN.z) < 0.88) {
      const right = new THREE.Vector3().crossVectors(worldUp, outN);
      if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
      right.normalize();
      const frontPref = new THREE.Vector3(0.15, -1, 0);
      if (right.dot(frontPref) < 0) right.negate();
      const upTan = new THREE.Vector3().crossVectors(outN, right).normalize();
      if (upTan.z < 0) upTan.negate();

      const candA = outN.clone().multiplyScalar(0.84).addScaledVector(right, 0.38).addScaledVector(upTan, 0.32);
      const candB = outN.clone().multiplyScalar(0.84).addScaledVector(right, -0.38).addScaledVector(upTan, 0.32);
      if (outN.z < -0.3) {
        if (candA.z < -0.35) candA.z = -0.30;
        if (candB.z < -0.35) candB.z = -0.30;
      }
      candA.normalize();
      candB.normalize();
      if (partId && f.center) {
        const checkDist = Math.max(estDist || 400, 180);
        const sA = occlusionScore(f.center, candA, partId, checkDist);
        const sB = occlusionScore(f.center, candB, partId, checkDist);
        if (sB < sA) return candB;
      }
      return candA;
    } else {
      const dir = outN.clone().multiplyScalar(0.84).add(new THREE.Vector3(0.32, -0.44, 0));
      return dir.normalize();
    }
  }

  function zoomToPinned() {
    if (!pinned) return false;
    if (!THREE) THREE = C()?.THREE;
    if (!THREE) return false;
    const part = getPart(pinned.partId);
    const f = part && describe(part, pinned.n);
    if (!f) return false;
    const cam = C().camera, controls = C().controls;
    if (!cam || !controls) return false;

    const rawBox = new THREE.Box3(V(f.box.min), V(f.box.max));
    const center = V(f.center);
    const rawSize = new THREE.Vector3();
    rawBox.getSize(rawSize);
    const rawDiag = rawSize.length();

    // Tight framing around the exact operation with comfortable surrounding context:
    // small features (5mm hole, 1/4" dogbone) get a ~65-80mm window; long grooves (dado, rabbet)
    // get tight padding capped at 50mm so they fill the viewport instead of zooming way out.
    const frameBox = rawBox.clone();
    if (f.kind === 'part') {
      frameBox.expandByScalar(Math.max(rawDiag * 0.06, 12));
    } else {
      const minSpan = (f.kind === 'hole') ? 65 : 80;
      const padX = Math.max(Math.min(rawSize.x * 0.14, 48), Math.max(0, minSpan - rawSize.x) * 0.5);
      const padY = Math.max(Math.min(rawSize.y * 0.14, 48), Math.max(0, minSpan - rawSize.y) * 0.5);
      const padZ = Math.max(Math.min(rawSize.z * 0.14, 48), Math.max(0, minSpan - rawSize.z) * 0.5);
      frameBox.expandByVector(new THREE.Vector3(padX, padY, padZ));
    }
    const frameSize = new THREE.Vector3();
    frameBox.getSize(frameSize);

    const dir = builderViewDir(f, part.id, Math.max(frameSize.length() * 1.8, 220));
    const corners = [];
    for (const x of [frameBox.min.x, frameBox.max.x])
      for (const y of [frameBox.min.y, frameBox.max.y])
        for (const z of [frameBox.min.z, frameBox.max.z])
          corners.push(new THREE.Vector3(x, y, z));

    const probe = cam.clone();
    const coverage = (dist) => {
      probe.position.copy(center).addScaledVector(dir, dist);
      probe.up.set(0, 0, 1);
      probe.lookAt(center);
      probe.updateMatrixWorld(true);
      probe.updateProjectionMatrix();
      let a = -Infinity, b = Infinity, c = -Infinity, d = Infinity;
      for (const q of corners) {
        const v = q.clone().project(probe);
        a = Math.max(a, v.x); b = Math.min(b, v.x);
        c = Math.max(c, v.y); d = Math.min(d, v.y);
      }
      return Math.max((a - b) / 2, (c - d) / 2);
    };

    let dist;
    let endZoom = cam.zoom || 1;
    if (cam.isOrthographicCamera) {
      dist = Math.max(frameSize.length() * 2.5, cam.position.distanceTo(controls.target));
      probe.position.copy(center).addScaledVector(dir, dist);
      probe.up.set(0, 0, 1);
      probe.lookAt(center);
      probe.zoom = 1;
      probe.updateMatrixWorld(true);
      probe.updateProjectionMatrix();
      let a = -Infinity, b = Infinity, c = -Infinity, d = Infinity;
      for (const q of corners) {
        const v = q.clone().project(probe);
        a = Math.max(a, v.x); b = Math.min(b, v.x);
        c = Math.max(c, v.y); d = Math.min(d, v.y);
      }
      const cov = Math.max((a - b) / 2, (c - d) / 2);
      if (cov > 1e-4) endZoom = Math.min(Math.max(0.68 / cov, 0.05), 40);
    } else {
      const want = f.kind === 'part' ? 0.65 : 0.70;
      let lo = Math.max((controls.minDistance || 0) + 15, 25);
      let hi = Math.max(1200, cam.position.distanceTo(center) * 4, frameSize.length() * 30);
      for (let i = 0; i < 48; i++) {
        const mid = (lo + hi) / 2;
        if (coverage(mid) > want) lo = mid; else hi = mid;
      }
      dist = Math.max((lo + hi) / 2, (controls.minDistance || 0) + 20);
    }

    const startTarget = controls.target.clone();
    const startOff = cam.position.clone().sub(startTarget);
    const startDist = Math.max(startOff.length(), 1);
    const startDir = startOff.lengthSq() > 1e-6 ? startOff.clone().normalize() : dir.clone();

    camTween = {
      st: startTarget,
      et: center.clone(),
      sDir: startDir,
      eDir: dir.clone(),
      sDist: startDist,
      eDist: dist,
      sZoom: cam.zoom || 1,
      eZoom: endZoom,
      t0: performance.now(),
      dur: 580,
    };
    requestAnimationFrame(stepTween);
    return true;
  }

  function slerpDir(a, b, t) {
    const d = Math.max(-1, Math.min(1, a.dot(b)));
    if (d > 0.9995) return a.clone().lerp(b, t).normalize();
    if (d < -0.999) {
      // Opposite sides: arc around via world Z-up or X tangent so we never pass through the board
      const axis = Math.abs(a.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
      const q = new THREE.Quaternion().setFromAxisAngle(axis, Math.PI * t);
      return a.clone().applyQuaternion(q).normalize();
    }
    const theta = Math.acos(d);
    const s = Math.sin(theta);
    const w0 = Math.sin((1 - t) * theta) / s;
    const w1 = Math.sin(t * theta) / s;
    return a.clone().multiplyScalar(w0).addScaledVector(b, w1).normalize();
  }

  function stepTween() {
    if (!camTween) return;
    const cam = C().camera, controls = C().controls;
    const t = Math.min(1, (performance.now() - camTween.t0) / camTween.dur);
    // Smooth cubic ease-in-out
    const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    const tgt = new THREE.Vector3().lerpVectors(camTween.st, camTween.et, e);
    const curDir = slerpDir(camTween.sDir, camTween.eDir, e);
    const curDist = camTween.sDist + (camTween.eDist - camTween.sDist) * e;
    controls.target.copy(tgt);
    cam.position.copy(tgt).addScaledVector(curDir, curDist);
    if (cam.isOrthographicCamera) {
      cam.zoom = camTween.sZoom + (camTween.eZoom - camTween.sZoom) * e;
      cam.updateProjectionMatrix();
    }
    cam.up.set(0, 0, 1);
    cam.lookAt(controls.target);
    if (t >= 1) { camTween = null; controls.update(); return; }
    requestAnimationFrame(stepTween);
  }

  window.addEventListener('pointerdown', (e) => {
    if (e.target && e.target.closest && (e.target.closest('#cv-feat-pill') || e.target.closest('.hist-row') || e.target.closest('#hist-prev') || e.target.closest('#hist-next'))) return;
    camTween = null;
  }, true);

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

  // Keyboard stepping (ArrowUp / ArrowDown) when a History step is pinned + Esc to clear
  window.addEventListener('keydown', (e) => {
    if (!pinned) return;
    const ae = document.activeElement;
    const typing = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || ae.isContentEditable);
    if (typing) return;
    if (e.key === 'Escape') {
      if (document.getElementById('hist-edit-pop')) return;
      clearPinned();
      return;
    }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (document.getElementById('hist-edit-pop')) return;
      const part = getPart(pinned.partId);
      if (!part) return;
      const total = 1 + (part.steps?.length || 0);
      const nextN = Math.max(1, Math.min(total, pinned.n + (e.key === 'ArrowDown' ? 1 : -1)));
      if (nextN !== pinned.n) {
        e.preventDefault();
        e.stopPropagation();
        showPinned(pinned.partId, nextN, 'key');
        const row = document.querySelector('#hist-section .hist-row[data-hist-n="' + nextN + '"]');
        if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
      }
    }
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
        if (C().getSelectedPartId() !== pinned.partId && pinned.source !== 'rollback') { clearPinned(); return; }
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
    show: (partId, n, opts) => showPinned(partId, n, 'click', opts),
    clear: () => clearPinned(),
    zoom: () => zoomToPinned(),
    isTweening: () => !!camTween,
    getPinned: () => pinned ? { ...pinned } : null,
    describe: (partId, n) => { const p = getPart(partId); return p ? describe(p, n) : null; },
    getGroupInfo: () => {
      if (!group) return null;
      const kids = group.children.filter(c => c.userData.tag === 'pinned');
      return {
        inScene: !!group.parent,
        pinnedChildren: kids.length,
        hoverChildren: group.children.filter(c => c.userData.tag === 'hover').length,
        feature: kids[0]?.userData.feature || null,
      };
    },
  };
})();
