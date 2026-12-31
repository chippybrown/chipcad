// CC-109: Full creation-parameter editing in the History / Part Steps "Edit Step" pop-up.
// - Base primitives (Base Box / Base Cylinder) and primitive-like Base Sketch Extrudes show every
//   creation parameter: Operation (New Part | Merge | Cut), Target Part, size, Position X/Y/Z, Axis.
// - Switching a New Part primitive to Merge/Cut turns it into a Sketch Join / Sketch Cut step on the
//   target part (same geometry, placed in world space incl. later Move/Rotate steps) and removes the
//   standalone part. The original part record is kept in scene_meta.histPrimOps so the step can be
//   switched back to New Part later (name, colour, later steps restored).
// - Every other step kind exposes all of its stored creation parameters (depth, through, position,
//   direction, angle, factors, ...) edited through a single project round-trip (one undo step).
(function () {
  const C = () => window.ChipCAD;
  const H = () => window.ChipCADHistory;
  const units = () => { try { return C().getUnits(); } catch { return 'mm'; } };
  const unitLbl = () => (units() === 'in' ? 'in' : 'mm');
  const toMm = (v) => (units() === 'in' ? v * 25.4 : v);
  const num = (mm) => { const v = units() === 'in' ? mm / 25.4 : mm; return String(Number(v.toFixed(units() === 'in' ? 6 : 4))); };
  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const EPS = 1e-6;

  // ---------------- small vector / rigid-transform helpers ----------------
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const len = (a) => Math.hypot(a[0], a[1], a[2]);
  const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const IDENT = { r: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: [0, 0, 0] };
  function rigid(translate, pivot, axis, angle) {
    const ax = Math.abs(angle) > 1e-12 ? norm(axis) : [0, 0, 1];
    const c = Math.cos(angle), s = Math.sin(angle), k = 1 - c, [x, y, z] = ax;
    const r = [
      [k * x * x + c, k * x * y - z * s, k * x * z + y * s],
      [k * x * y + z * s, k * y * y + c, k * y * z - x * s],
      [k * x * z - y * s, k * y * z + x * s, k * z * z + c],
    ];
    const rp = applyDir({ r }, pivot);
    return { r, t: [pivot[0] - rp[0] + translate[0], pivot[1] - rp[1] + translate[1], pivot[2] - rp[2] + translate[2]] };
  }
  function applyDir(T, d) { return [0, 1, 2].map(i => T.r[i][0] * d[0] + T.r[i][1] * d[1] + T.r[i][2] * d[2]); }
  function applyPt(T, p) { return add(applyDir(T, p), T.t); }
  function compose(A, B) { // A after B
    const r = [0, 1, 2].map(i => [0, 1, 2].map(j => A.r[i][0] * B.r[0][j] + A.r[i][1] * B.r[1][j] + A.r[i][2] * B.r[2][j]));
    return { r, t: add(applyDir(A, B.t), A.t) };
  }
  function inverse(T) {
    const r = [0, 1, 2].map(i => [0, 1, 2].map(j => T.r[j][i]));
    const ti = [0, 1, 2].map(i => -(r[i][0] * T.t[0] + r[i][1] * T.t[1] + r[i][2] * T.t[2]));
    return { r, t: ti };
  }
  const isIdent = (T) => !T || (T.r.every((row, i) => row.every((v, j) => Math.abs(v - (i === j ? 1 : 0)) < 1e-12)) && T.t.every(v => Math.abs(v) < 1e-12));
  function stepXform(st) {
    if (!st || st.kind !== 'transform') return null;
    const ang = (st.rotate_angle_deg || 0) * Math.PI / 180;
    return rigid([st.dx || 0, st.dy || 0, st.dz || 0], st.rotate_pivot || [0, 0, 0], st.rotate_axis || [0, 0, 1], ang);
  }
  // Transform applied by the steps AFTER index sidx of a part (world = T * stored coords).
  function afterXform(part, sidx) {
    let T = clone(IDENT);
    const steps = part.steps || [];
    for (let i = sidx + 1; i < steps.length; i++) { const X = stepXform(steps[i]); if (X) T = compose(X, T); }
    return T;
  }
  // Full placement of a part: its transform steps in order.
  function partXform(part) {
    let T = clone(IDENT);
    for (const st of (part.steps || [])) { const X = stepXform(st); if (X) T = compose(X, T); }
    return T;
  }
  const AXES = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
  function axisName(n) {
    if (!n) return 'custom';
    const a = n.map(Math.abs);
    if (a[2] > 0.9999) return 'z';
    if (a[0] > 0.9999) return 'x';
    if (a[1] > 0.9999) return 'y';
    return 'custom';
  }
  function basisFor(n) {
    n = norm(n);
    const ref = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const u = norm(cross(ref, n));
    const v = cross(n, u);
    return { u, v, n };
  }

  // ---------------- project helpers ----------------
  async function loadProject() { return await (await fetch('/api/project/save', { cache: 'no-store' })).json(); }
  async function saveProject(proj) {
    const res = await fetch('/api/project/load', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(proj) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('Error ' + res.status));
    return data;
  }
  function allocId(proj, prefix) { const n = proj.next_id || 1; proj.next_id = n + 1; return prefix + '_' + n; }
  const metaOf = (proj) => { if (!proj.scene_meta || typeof proj.scene_meta !== 'object') proj.scene_meta = {}; if (!proj.scene_meta.histPrimOps) proj.scene_meta.histPrimOps = {}; return proj.scene_meta.histPrimOps; };
  const partById = (proj, id) => (proj.parts || []).find(p => p.id === id) || null;

  function applyServerState(data, focusId) {
    const st = data && data.state ? data.state : data;
    if (st && st.parts) C().applyState(st);
    if (focusId) {
      const row = document.querySelector('#parts-list .part-row[data-part-id="' + CSS.escape(focusId) + '"]');
      const nm = row && (row.querySelector('.part-name') || row);
      if (nm) nm.click();
    }
  }

  // ---------------- primitive description ----------------
  // A primitive = prism (profile + straight extrusion). Returns local description:
  // { type:'cyl'|'box'|'profile', profile, anchor (profile centre / min corner), dir (unit), length, signed }
  function primFromBase(base) {
    if (!base) return null;
    if (base.kind === 'cylinder') return { type: 'cyl', anchor: [...base.origin], dir: [0, 0, 1], length: base.height, diameter: base.diameter };
    if (base.kind === 'box') return { type: 'box', anchor: [...base.origin], dir: [0, 0, 1], length: base.height, width: base.width, depth: base.depth };
    if (base.kind === 'sketch_extrude') {
      const n = norm(base.normal), d = base.distance;
      const o = [...base.plane_origin];
      const start = d < 0 ? add(o, mul(n, d)) : o;
      const sh = base.shape || {};
      const u = base.u_axis, v = base.v_axis;
      const uv = (a, b) => add(start, add(mul(u, a), mul(v, b)));
      const P = { type: 'profile', shape: clone(sh), u: [...u], v: [...v], dir: d < 0 ? mul(n, -1) : n, length: Math.abs(d), anchor: start };
      if (sh.kind === 'circle') { P.type = 'cyl'; P.diameter = sh.radius * 2; P.anchor = uv(sh.u, sh.v); }
      else if (sh.kind === 'rect' && axisName(n) !== 'custom' && axisName(u) !== 'custom' && axisName(v) !== 'custom') {
        const cs = [uv(sh.u_min, sh.v_min), uv(sh.u_max, sh.v_min), uv(sh.u_min, sh.v_max), uv(sh.u_max, sh.v_max)];
        const end = add(start, mul(P.dir, P.length));
        const mn = [0, 1, 2].map(i => Math.min(...cs.map(c => c[i]), start[i], end[i]));
        const mx = [0, 1, 2].map(i => Math.max(...cs.map(c => c[i]), start[i], end[i]));
        return { type: 'box', anchor: mn, dir: [0, 0, 1], length: mx[2] - mn[2], width: mx[0] - mn[0], depth: mx[1] - mn[1] };
      }
      return P;
    }
    return null;
  }
  function xformPrim(P, T) {
    if (isIdent(T)) return P;
    const Q = clone(P);
    Q.anchor = applyPt(T, P.anchor);
    Q.dir = norm(applyDir(T, P.dir));
    if (P.u) Q.u = norm(applyDir(T, P.u));
    if (P.v) Q.v = norm(applyDir(T, P.v));
    return Q;
  }
  // Build a sketch-extrude description (plane + shape + distance) for a world primitive.
  function primToSketch(P) {
    if (P.type === 'cyl') {
      const { u, v, n } = basisFor(P.dir);
      return { shape: { kind: 'circle', u: 0, v: 0, radius: P.diameter / 2 }, plane_origin: [...P.anchor], u_axis: u, v_axis: v, normal: n, distance: P.length };
    }
    if (P.type === 'box') {
      return { shape: { kind: 'rect', u_min: 0, u_max: P.width, v_min: 0, v_max: P.depth }, plane_origin: [...P.anchor], u_axis: [1, 0, 0], v_axis: [0, 1, 0], normal: [0, 0, 1], distance: P.length };
    }
    return { shape: clone(P.shape), plane_origin: [...P.anchor], u_axis: [...P.u], v_axis: [...P.v], normal: [...P.dir], distance: P.length };
  }
  // Local (untransformed) base for a New Part from a primitive description.
  function primToBase(P, prevBase) {
    if (P.type === 'cyl' && axisName(P.dir) === 'z' && P.dir[2] > 0) return { kind: 'cylinder', diameter: P.diameter, height: P.length, origin: [...P.anchor] };
    if (P.type === 'box') return { kind: 'box', width: P.width, depth: P.depth, height: P.length, origin: [...P.anchor] };
    const s = primToSketch(P);
    return { kind: 'sketch_extrude', ...s };
  }
  function primBBox(P) {
    const pts = [];
    const end = add(P.anchor, mul(P.dir, P.length));
    if (P.type === 'cyl') {
      const r = P.diameter / 2;
      const { u, v } = basisFor(P.dir);
      for (const c of [P.anchor, end]) for (const s of [-1, 1]) for (const t of [-1, 1]) pts.push(add(c, add(mul(u, s * r), mul(v, t * r))));
    } else if (P.type === 'box') {
      pts.push(P.anchor, add(P.anchor, [P.width, P.depth, P.length]));
    } else {
      pts.push(P.anchor, end);
      const sh = P.shape || {};
      if (sh.kind === 'circle') { const { u, v } = { u: P.u, v: P.v }; for (const c of [P.anchor, end]) { pts.push(add(c, mul(u, sh.radius)), add(c, mul(u, -sh.radius)), add(c, mul(v, sh.radius)), add(c, mul(v, -sh.radius))); } }
    }
    const mn = [0, 1, 2].map(i => Math.min(...pts.map(p => p[i])));
    const mx = [0, 1, 2].map(i => Math.max(...pts.map(p => p[i])));
    return { mn, mx };
  }
  const boxesOverlap = (a, b, tol = 0.01) => [0, 1, 2].every(i => a.mn[i] <= b.mx[i] + tol && b.mn[i] <= a.mx[i] + tol);

  function statePart(id) { return (C().getState()?.parts || []).find(p => p.id === id) || null; }

  // Overlapping candidate targets for a world primitive (smart default for Merge/Cut).
  function overlapTargets(P, excludeIds) {
    const bb = primBBox(P);
    const st = C().getState();
    return (st?.parts || []).filter(p => !excludeIds.includes(p.id) && p.bbox_min && boxesOverlap(bb, { mn: p.bbox_min, mx: p.bbox_max }))
      .sort((a, b) => (b.visible === true) - (a.visible === true));
  }

  // Recognise a sketch_extrude step that represents a primitive tool.
  function primFromSketchStep(st, rec) {
    if (rec && rec.prim) return clone(rec.prim);
    const fake = { kind: 'sketch_extrude', shape: st.shape, plane_origin: st.plane_origin, u_axis: st.u_axis, v_axis: st.v_axis, normal: st.normal, distance: st.distance };
    return primFromBase(fake);
  }

  // ---------------- editor model ----------------
  // model = { mode:'prim'|'step'|'generic', op, fields:[...], ... }
  // field: { key, label, kind:'len'|'deg'|'num'|'bool'|'choice'|'text', value, options?, group?:'xyz' }
  let projCache = null;
  let model = null;
  let rendering = 0;

  function L(key, label, mm) { return { key, label, kind: 'len', value: num(mm), mm }; }
  function D(key, label, deg) { return { key, label, kind: 'deg', value: String(+Number(deg || 0).toFixed(3)) }; }
  function N(key, label, v) { return { key, label, kind: 'num', value: String(+Number(v || 0).toFixed(4)) }; }
  function B(key, label, v) { return { key, label, kind: 'bool', value: !!v }; }
  function CH(key, label, v, options) { return { key, label, kind: 'choice', value: v, options }; }
  function XYZ(prefix, label, p) { return ['x', 'y', 'z'].map((a, i) => ({ key: prefix + '_' + a, label: label + ' ' + a.toUpperCase() + ' (' + unitLbl() + ')', kind: 'len', value: num(p[i]), group: prefix, mm: p[i] })); }

  function axisField(dir) {
    const a = axisName(dir);
    const opts = [['z', 'Z'], ['x', 'X'], ['y', 'Y']];
    if (a === 'custom') opts.push(['custom', 'Custom']);
    return CH('axis', 'Axis', a, opts);
  }

  function targetField(m) {
    const st = C().getState();
    const parts = (st?.parts || []).filter(p => !m.excludeIds.includes(p.id));
    return { key: 'target', label: 'Target Part', kind: 'target', value: m.targetId || '', options: parts.map(p => [p.id, p.name + (m.overlapIds.includes(p.id) ? ' (overlaps)' : '')]) };
  }

  function primFields(m) {
    const u = unitLbl();
    const P = m.prim;
    const f = [];
    f.push({ key: 'op', label: 'Operation', kind: 'op', value: m.op });
    if (m.op !== 'new') f.push(targetField(m));
    if (P.type === 'cyl') { f.push(L('diameter', 'Diameter (' + u + ')', P.diameter)); f.push(L('height', 'Height (' + u + ')', P.length)); }
    else if (P.type === 'box') { f.push(L('width', 'Width (' + u + ')', P.width)); f.push(L('depth', 'Depth (' + u + ')', P.depth)); f.push(L('height', 'Height (' + u + ')', P.length)); }
    else {
      const sh = P.shape || {};
      if (sh.kind === 'circle') f.push(L('diameter', 'Diameter (' + u + ')', sh.radius * 2));
      else if (sh.kind === 'rect') { f.push(L('sw', 'Width (' + u + ')', sh.u_max - sh.u_min)); f.push(L('sh', 'Height (' + u + ')', sh.v_max - sh.v_min)); }
      else if (sh.kind === 'slot') { f.push(L('sw', 'Length (' + u + ')', sh.length)); f.push(L('sh', 'Width (' + u + ')', sh.width)); }
      else if (sh.kind === 'rounded_rect') { f.push(L('sw', 'Width (' + u + ')', sh.width)); f.push(L('sh', 'Height (' + u + ')', sh.height)); f.push(L('rad', 'Radius (' + u + ')', sh.radius)); }
      f.push(L('height', 'Extrude (' + u + ')', P.length));
    }
    f.push(...XYZ('pos', 'Pos', P.anchor));
    if (P.type !== 'box') f.push(axisField(P.dir));
    return f;
  }

  function genericFields(st) {
    const u = unitLbl();
    const f = [];
    switch (st.kind) {
      case 'push_pull':
        f.push(L('distance', 'Distance (' + u + ')', st.distance));
        if (st.face_point) f.push(...XYZ('fp', 'Face', st.face_point));
        if (st.normal) f.push(CH('dir', 'Direction', dirChoice(st.normal), dirOptions(st.normal)));
        break;
      case 'sketch_extrude':
        f.push(CH('op', 'Operation', st.is_cut ? 'cut' : 'merge', [['merge', 'Merge'], ['cut', 'Cut'], ['new', 'New Part']]));
        shapeFields(f, st.shape, u);
        if (!st.through || !st.is_cut) f.push(L('distance', (st.is_cut ? 'Depth (' : 'Distance (') + u + ')', st.distance));
        if (st.is_cut) f.push(B('through', 'Through all', st.through));
        if (st.plane_origin) f.push(...XYZ('po', 'Plane', st.plane_origin));
        if (st.normal) f.push(CH('dir', 'Direction', dirChoice(st.normal), dirOptions(st.normal)));
        break;
      case 'cut_hole':
        f.push(L('diameter', 'Diameter (' + u + ')', st.diameter));
        f.push(B('through', 'Through all', st.through));
        if (!st.through) f.push(L('depth', 'Depth (' + u + ')', st.depth));
        if (st.face_point) f.push(...XYZ('fp', 'Pos', st.face_point));
        if (st.normal) f.push(CH('dir', 'Direction', dirChoice(st.normal), dirOptions(st.normal)));
        break;
      case 'cut_pocket': case 'cut_rect':
        f.push(L('width', 'Width (' + u + ')', st.width));
        f.push(L('height', 'Height (' + u + ')', st.height));
        f.push(B('through', 'Through all', st.through));
        if (!st.through) f.push(L('depth', 'Depth (' + u + ')', st.depth));
        if (st.face_point) f.push(...XYZ('fp', 'Pos', st.face_point));
        break;
      case 'fillet': f.push(L('radius', 'Radius (' + u + ')', st.radius)); if ('all_edges' in st) f.push(B('all_edges', 'All edges', st.all_edges)); break;
      case 'chamfer': f.push(L('distance', 'Distance (' + u + ')', st.distance)); if ('all_edges' in st) f.push(B('all_edges', 'All edges', st.all_edges)); break;
      case 'shell':
        f.push(L('thickness', 'Wall Thick (' + u + ')', st.thickness));
        break;
      case 'hole_wizard':
        if (st.hole_type) f.push({ key: 'hole_type', label: 'Type', kind: 'text', value: st.hole_type });
        f.push(L('diameter', 'Diameter (' + u + ')', st.diameter));
        f.push(B('through', 'Through all', st.through));
        if (!st.through) f.push(L('depth', 'Depth (' + u + ')', st.depth));
        if (st.cbore_dia) f.push(L('cbore_dia', 'C-Bore ⌀ (' + u + ')', st.cbore_dia));
        if (st.cbore_dia) f.push(L('cbore_depth', 'C-Bore Depth (' + u + ')', st.cbore_depth));
        if (st.csink_dia) f.push(L('csink_dia', 'C-Sink ⌀ (' + u + ')', st.csink_dia));
        if (st.csink_dia) f.push(D('csink_angle', 'C-Sink Angle (°)', st.csink_angle));
        if (st.face_point) f.push(...XYZ('fp', 'Pos', st.face_point));
        break;
      case 'draft':
        f.push(D('angle_deg', 'Angle (°)', st.angle_deg));
        if (st.pull_dir) f.push(CH('dir', 'Pull Dir', dirChoice(st.pull_dir), dirOptions(st.pull_dir)));
        break;
      case 'transform':
        f.push(...XYZ('mv', 'Move', [st.dx || 0, st.dy || 0, st.dz || 0]));
        f.push(D('rotate_angle_deg', 'Rotate (°)', st.rotate_angle_deg));
        if (Math.abs(st.rotate_angle_deg || 0) > 1e-9 || st.rotate_axis) {
          f.push(CH('raxis', 'Rot Axis', axisName(st.rotate_axis || [0, 0, 1]), [['x', 'X'], ['y', 'Y'], ['z', 'Z'], ...(axisName(st.rotate_axis || [0, 0, 1]) === 'custom' ? [['custom', 'Custom']] : [])]));
          if (st.rotate_pivot) f.push(...XYZ('pv', 'Pivot', st.rotate_pivot));
        }
        break;
      case 'scale':
        f.push(N('fx', 'Factor X', st.factors?.[0] ?? 1)); f.push(N('fy', 'Factor Y', st.factors?.[1] ?? 1)); f.push(N('fz', 'Factor Z', st.factors?.[2] ?? 1));
        if (st.origin) f.push(...XYZ('so', 'Origin', st.origin));
        break;
      case 'mirror':
        if (st.plane_origin) f.push(...XYZ('mo', 'Plane', st.plane_origin));
        if (st.plane_normal) f.push(CH('dir', 'Normal', dirChoice(st.plane_normal), dirOptions(st.plane_normal)));
        break;
      case 'thread':
        f.push(L('diameter', 'Diameter (' + u + ')', st.diameter)); f.push(L('pitch', 'Pitch (' + u + ')', st.pitch)); f.push(L('length', 'Length (' + u + ')', st.length));
        f.push(B('internal', 'Internal', st.internal));
        break;
      case 'rib_emboss':
        f.push(L('depth', 'Depth (' + u + ')', st.depth));
        shapeFields(f, st.shape, u);
        break;
      case 'direct_face_edit':
        if (st.mode) f.push({ key: 'mode', label: 'Mode', kind: 'text', value: st.mode, readonly: true });
        f.push(L('distance', 'Distance (' + u + ')', st.distance));
        if (st.translate) f.push(...XYZ('tr', 'Move', st.translate));
        break;
      default: break;
    }
    return f;
  }
  function shapeFields(f, sh, u) {
    if (!sh) return;
    if (sh.kind === 'circle') f.push(L('s_dia', 'Diameter (' + u + ')', sh.radius * 2));
    else if (sh.kind === 'rect') { f.push(L('s_w', 'Profile W (' + u + ')', sh.u_max - sh.u_min)); f.push(L('s_h', 'Profile H (' + u + ')', sh.v_max - sh.v_min)); }
    else if (sh.kind === 'slot') { f.push(L('s_w', 'Slot Length (' + u + ')', sh.length)); f.push(L('s_h', 'Slot Width (' + u + ')', sh.width)); f.push(D('s_ang', 'Slot Angle (°)', sh.angle_deg)); }
    else if (sh.kind === 'rounded_rect') { f.push(L('s_w', 'Profile W (' + u + ')', sh.width)); f.push(L('s_h', 'Profile H (' + u + ')', sh.height)); f.push(L('s_r', 'Corner R (' + u + ')', sh.radius)); }
  }
  function dirChoice(n) { const a = axisName(n); if (a === 'custom') return 'custom'; return (n[{ x: 0, y: 1, z: 2 }[a]] < 0 ? '-' : '+') + a; }
  function dirOptions(n) { const o = [['+x', '+X'], ['-x', '-X'], ['+y', '+Y'], ['-y', '-Y'], ['+z', '+Z'], ['-z', '-Z']]; if (axisName(n) === 'custom') o.push(['custom', 'Custom']); return o; }
  function dirFromChoice(c) { const s = c[0] === '-' ? -1 : 1; return mul(AXES[c[1]] || [0, 0, 1], s); }

  // ---------------- build model for a history row ----------------
  async function buildModel(partId, n) {
    const proj = await loadProject();
    projCache = proj;
    const part = partById(proj, partId);
    if (!part) return null;
    const meta = (proj.scene_meta && proj.scene_meta.histPrimOps) || {};
    if (n === 1) {
      const P0 = primFromBase(part.base);
      if (!P0) return { mode: 'none', partId, n };
      const T = partXform(part);
      const P = xformPrim(P0, T);
      const nonRigid = (part.steps || []).filter(s => s.kind !== 'transform');
      const m = { mode: 'prim', partId, n, op: 'new', prim: P, local: P0, xform: T, excludeIds: [part.id], overlapIds: [], targetId: '', baseKind: part.base.kind, blocked: nonRigid.length ? 'This part has later feature steps (' + nonRigid.map(s => s.kind.replace(/_/g, ' ')).join(', ') + '), so it can\'t be turned into a Merge/Cut tool.' : '' };
      const ov = overlapTargets(P, m.excludeIds);
      m.overlapIds = ov.map(p => p.id);
      m.targetId = ov.length ? ov[0].id : ((C().getState()?.parts || []).find(p => p.id !== part.id)?.id || '');
      m.fields = primFields(m);
      return m;
    }
    const st = (part.steps || [])[n - 2];
    if (!st) return null;
    if (st.kind === 'sketch_extrude') {
      const rec = meta[st.id];
      const P0 = primFromSketchStep(st, rec);
      if (P0 && (rec || ['circle', 'rect'].includes(st.shape?.kind))) {
        const T = afterXform(part, n - 2);
        const P = xformPrim(P0, T);
        const m = { mode: 'step', partId, n, stepId: st.id, op: st.is_cut ? 'cut' : 'merge', prim: P, stored: P0, xform: T, excludeIds: [], overlapIds: [], targetId: part.id, rec: rec ? clone(rec) : null, through: !!st.through };
        m.overlapIds = overlapTargets(P, [part.id]).map(p => p.id);
        m.fields = primFields(m);
        return m;
      }
    }
    return { mode: 'generic', partId, n, stepId: st.id, kind: st.kind, fields: genericFields(st), xform: afterXform(part, n - 2) };
  }

  // ---------------- rendering ----------------
  function fieldHtml(f) {
    if (f.kind === 'op') {
      const opts = [['new', 'New Part'], ['merge', 'Merge'], ['cut', 'Cut']];
      return '<div class="hud-row hp-op-row"><label class="hud-label">Operation</label><div class="hp-seg" role="radiogroup">'
        + opts.map(([v, l]) => '<button type="button" class="hp-seg-btn' + (f.value === v ? ' on' : '') + '" data-op="' + v + '" role="radio" aria-checked="' + (f.value === v) + '">' + l + '</button>').join('')
        + '</div></div>';
    }
    if (f.kind === 'choice' && f.key === 'op') {
      return '<div class="hud-row hp-op-row"><label class="hud-label">Operation</label><div class="hp-seg" role="radiogroup">'
        + f.options.map(([v, l]) => '<button type="button" class="hp-seg-btn' + (f.value === v ? ' on' : '') + '" data-op="' + v + '" role="radio" aria-checked="' + (f.value === v) + '">' + l + '</button>').join('')
        + '</div></div>';
    }
    if (f.kind === 'target') {
      return '<div class="hud-row"><label class="hud-label">Target Part</label><select class="hud-input hp-sel" data-key="target">'
        + (f.options.length ? f.options.map(([v, l]) => '<option value="' + esc(v) + '"' + (v === f.value ? ' selected' : '') + '>' + esc(l) + '</option>').join('') : '<option value="">(no other parts)</option>')
        + '</select></div>';
    }
    if (f.kind === 'choice') {
      return '<div class="hud-row"><label class="hud-label">' + esc(f.label) + '</label><div class="hp-seg hp-seg-sm" data-choice="' + f.key + '">'
        + f.options.map(([v, l]) => '<button type="button" class="hp-seg-btn' + (f.value === v ? ' on' : '') + '" data-val="' + v + '">' + esc(l) + '</button>').join('')
        + '</div></div>';
    }
    if (f.kind === 'bool') {
      return '<div class="hud-row"><label class="hud-label">' + esc(f.label) + '</label><input type="checkbox" class="hp-chk" data-key="' + f.key + '"' + (f.value ? ' checked' : '') + ' /></div>';
    }
    if (f.kind === 'text') {
      return '<div class="hud-row"><label class="hud-label">' + esc(f.label) + '</label><input class="hud-input hp-txt" type="text" data-key="' + f.key + '" value="' + esc(f.value) + '"' + (f.readonly ? ' readonly' : '') + ' /></div>';
    }
    return '<div class="hud-row"><label class="hud-label">' + esc(f.label) + '</label><input class="hud-input hist-edit-inp" type="text" inputmode="decimal" data-key="' + f.key + '" data-kind="' + f.kind + '" value="' + esc(f.value) + '" /></div>';
  }

  function renderPop(pop, part, n) {
    if (!model) return;
    const st = n > 1 ? (part.steps || [])[n - 2] : null;
    let title = n === 1 ? H().baseLabel(part) : H().stepLabel(st);
    if (model.mode === 'step' && model.rec) title = primName(model.prim) + (model.op === 'cut' ? ' Cut' : ' Merge');
    let body = '';
    let note = '';
    if (model.mode === 'none' || !model.fields.length) {
      body = '<div class="hist-edit-hint">This step has no editable values.</div>';
    } else {
      const groups = [];
      for (const f of model.fields) {
        if (f.group) {
          const g = groups.find(x => x.g === f.group);
          if (g) { g.items.push(f); continue; }
          groups.push({ g: f.group, items: [f] });
        } else groups.push({ f });
      }
      body = groups.map(g => g.g
        ? '<div class="hud-row hp-xyz"><label class="hud-label">' + esc(g.items[0].label.replace(/ [XYZ] \(.*\)$/, '')) + ' (' + unitLbl() + ')</label><div class="hp-xyz-ins">'
          + g.items.map(f => '<label class="hp-xyz-i"><span>' + f.key.slice(-1).toUpperCase() + '</span><input class="hud-input hist-edit-inp" type="text" inputmode="decimal" data-key="' + f.key + '" data-kind="len" value="' + esc(f.value) + '" /></label>').join('')
          + '</div></div>'
        : fieldHtml(g.f)).join('');
      if (model.blocked && model.mode === 'prim') note = '<div class="hist-edit-hint hp-warn">' + esc(model.blocked) + '</div>';
      body += '<div class="hist-edit-hint">Click a value to edit it · roll the wheel on a clicked value to scrub it</div>';
    }
    const canApply = model.mode !== 'none' && model.fields.length;
    pop.innerHTML = '<div class="hud-title"><span>Edit Step ' + n + ': ' + esc(title) + '</span><button type="button" class="hud-close" id="hist-edit-x" title="Cancel (Esc)">×</button></div>'
      + '<div class="hp-fields">' + body + note + '</div>'
      + '<div class="hud-row hist-edit-actions"><button type="button" class="tb-btn chip-btn" id="hist-edit-cancel">Cancel</button>'
      + (canApply ? '<button type="button" class="btn-primary" id="hist-edit-apply">Apply</button>' : '') + '</div>';
    pop.classList.add('hp-pop');
    const mk = document.createElement('span'); mk.className = 'hp-mark'; mk.hidden = true; pop.appendChild(mk);
    wire(pop);
  }
  function primName(P) { return P.type === 'cyl' ? 'Cylinder' : P.type === 'box' ? 'Box' : 'Extrude'; }

  function readInputs(pop) {
    // copy current input values back into model fields so re-render keeps edits
    if (!model) return;
    for (const f of model.fields) {
      const inp = pop.querySelector('[data-key="' + f.key + '"]');
      if (!inp) continue;
      if (f.kind === 'bool') f.value = inp.checked;
      else if (f.kind === 'target' || f.kind === 'text') f.value = inp.value;
      else if (f.kind === 'len' || f.kind === 'deg' || f.kind === 'num') f.value = inp.value;
    }
    if (model.mode === 'step' || model.mode === 'prim') {
      const t = pop.querySelector('[data-key="target"]');
      if (t) model.targetId = t.value;
    }
  }

  function wire(pop) {
    const close = () => H().closeEditor();
    pop.querySelector('#hist-edit-x').onclick = close;
    pop.querySelector('#hist-edit-cancel').onclick = close;
    const ap = pop.querySelector('#hist-edit-apply');
    if (ap) ap.onclick = () => apply();
    pop.querySelectorAll('.hp-seg-btn[data-op]').forEach(b => {
      b.onclick = () => {
        readInputs(pop);
        const v = b.dataset.op;
        if (model.mode === 'prim' && v !== 'new' && model.blocked) { C().showToast(model.blocked, true); return; }
        if (model.mode === 'prim' || model.mode === 'step') {
          syncPrimFromInputs();
          model.op = v;
          model.fields = primFields(model);
        } else {
          const f = model.fields.find(x => x.key === 'op'); if (f) f.value = v;
        }
        const part = statePart(model.partId);
        if (part) renderPop(pop, part, model.n);
      };
    });
    pop.querySelectorAll('.hp-seg[data-choice] .hp-seg-btn').forEach(b => {
      b.onclick = () => {
        readInputs(pop);
        const key = b.parentElement.dataset.choice;
        const f = model.fields.find(x => x.key === key);
        if (f) f.value = b.dataset.val;
        if ((model.mode === 'prim' || model.mode === 'step') && key === 'axis') { syncPrimFromInputs(); model.fields = primFields(model); }
        const part = statePart(model.partId);
        if (part) renderPop(pop, part, model.n);
      };
    });
    pop.querySelectorAll('.hp-chk').forEach(c => {
      c.onchange = () => {
        readInputs(pop);
        if (model.mode === 'generic' && (c.dataset.key === 'through')) {
          // rebuild to show/hide Depth
          const proj = projCache; const part = partById(proj, model.partId); const st = part && part.steps[model.n - 2];
          if (st) { const s2 = clone(st); s2.through = c.checked; const keep = model.fields; model.fields = genericFields(s2); for (const f of model.fields) { const k = keep.find(x => x.key === f.key); if (k && f.key !== 'through' && f.kind !== 'bool') f.value = k.value; } }
        }
        const part = statePart(model.partId);
        if (part) renderPop(pop, part, model.n);
      };
    });
  }

  // Pull numeric edits into model.prim (world space) / keep axis choice.
  function syncPrimFromInputs() {
    if (!model || !model.prim) return;
    const P = model.prim;
    const get = (k) => { const f = model.fields.find(x => x.key === k); if (!f) return undefined; const v = window.ChipCADExpr?.evalNumberOrNaN ? window.ChipCADExpr.evalNumberOrNaN(f.value) : parseFloat(f.value); return Number.isFinite(v) ? v : NaN; };
    const getLen = (k) => { const f = model.fields.find(x => x.key === k); if (!f) return undefined; if (f.mm !== undefined && String(f.value) === num(f.mm)) return f.mm; const mm = C().parseLenMm ? C().parseLenMm(f.value) : NaN; if (Number.isFinite(mm)) return mm; const v = parseFloat(f.value); if (!Number.isFinite(v)) return NaN; return toMm(v); };
    const setIf = (v, fn) => { if (v !== undefined && Number.isFinite(v)) fn(v); };
    setIf(getLen('diameter'), v => { P.diameter = v; if (P.shape && P.shape.kind === 'circle') P.shape.radius = v / 2; });
    setIf(getLen('height'), v => { P.length = v; });
    setIf(getLen('width'), v => { P.width = v; });
    setIf(getLen('depth'), v => { P.depth = v; });
    setIf(getLen('rad'), v => { if (P.shape) P.shape.radius = v; });
    setIf(getLen('sw'), v => { if (!P.shape) return; if (P.shape.kind === 'rect') { const c = (P.shape.u_min + P.shape.u_max) / 2; P.shape.u_min = c - v / 2; P.shape.u_max = c + v / 2; } else if (P.shape.kind === 'slot') P.shape.length = v; else if (P.shape.kind === 'rounded_rect') P.shape.width = v; });
    setIf(getLen('sh'), v => { if (!P.shape) return; if (P.shape.kind === 'rect') { const c = (P.shape.v_min + P.shape.v_max) / 2; P.shape.v_min = c - v / 2; P.shape.v_max = c + v / 2; } else if (P.shape.kind === 'slot') P.shape.width = v; else if (P.shape.kind === 'rounded_rect') P.shape.height = v; });
    ['x', 'y', 'z'].forEach((a, i) => setIf(getLen('pos_' + a), v => { P.anchor[i] = v; }));
    const af = model.fields.find(x => x.key === 'axis');
    if (af && af.value !== 'custom' && axisName(P.dir) !== af.value) {
      // keep direction sign if same axis; otherwise positive axis
      P.dir = [...AXES[af.value]];
      if (P.type === 'profile') { const b = basisFor(P.dir); P.u = b.u; P.v = b.v; }
    }
    const t = model.fields.find(x => x.key === 'target');
    if (t) model.targetId = t.value;
  }

  // ---------------- apply ----------------
  function validatePrim(P) {
    if (P.type === 'cyl' && !(P.diameter > EPS)) return 'Diameter must be positive';
    if (P.type === 'box' && (!(P.width > EPS) || !(P.depth > EPS))) return 'Width and depth must be positive';
    if (!(P.length > EPS)) return 'Height must be positive';
    if (!P.anchor.every(Number.isFinite)) return 'Position must be numeric';
    return '';
  }

  async function apply() {
    const pop = document.getElementById('hist-edit-pop');
    if (!pop || !model) return;
    readInputs(pop);
    const m = model;
    try {
      if (m.mode === 'prim' || m.mode === 'step') {
        syncPrimFromInputs();
        const err = validatePrim(m.prim); if (err) { C().showToast(err, true); return; }
        await applyPrim(m);
      } else if (m.mode === 'generic') {
        await applyGeneric(m);
      }
    } catch (e) {
      C().showToast('Could not update step: ' + e.message, true);
    }
  }

  function worldToStored(P, T) { return xformPrim(P, inverse(T)); }

  function makeStepFromPrim(proj, Pstored, isCut, id) {
    const s = primToSketch(Pstored);
    return { kind: 'sketch_extrude', id: id || allocId(proj, 'op'), shape: s.shape, plane_origin: s.plane_origin, u_axis: s.u_axis, v_axis: s.v_axis, normal: s.normal, distance: s.distance, is_cut: !!isCut, through: false };
  }

  function checkTargetOverlap(targetId, P) {
    const tp = statePart(targetId);
    if (!tp) throw new Error('Choose a target part');
    if (tp.bbox_min && !boxesOverlap(primBBox(P), { mn: tp.bbox_min, mx: tp.bbox_max })) throw new Error('The shape does not overlap ' + tp.name);
  }

  async function applyPrim(m) {
    const proj = await loadProject();
    const part = partById(proj, m.partId);
    if (!part) throw new Error('Part not found');
    const meta = metaOf(proj);
    let focus = null;
    let msg = '';
    if (m.mode === 'prim') {
      if (m.op === 'new') {
        // edit in place; the primitive keeps its later Move/Rotate steps
        const Pl = worldToStored(m.prim, m.xform);
        const oldOrigin = part.base.origin ? [...part.base.origin] : null;
        if (part.base.kind === 'cylinder' && Pl.type === 'cyl' && axisName(Pl.dir) === 'z' && Pl.dir[2] > 0) {
          part.base = { kind: 'cylinder', diameter: Pl.diameter, height: Pl.length, origin: [...Pl.anchor] };
        } else if (part.base.kind === 'box' && Pl.type === 'box') {
          part.base = { kind: 'box', width: Pl.width, depth: Pl.depth, height: Pl.length, origin: [...Pl.anchor] };
        } else if (part.base.kind === 'sketch_extrude' && Pl.type === 'profile') {
          const s = primToSketch(Pl);
          part.base = { ...part.base, ...s };
        } else if (Pl.type === 'cyl' && part.base.kind === 'sketch_extrude' && part.base.shape?.kind === 'circle' && axisName(Pl.dir) === 'z' && Pl.dir[2] > 0 && !(part.steps || []).length) {
          part.base = { kind: 'cylinder', diameter: Pl.diameter, height: Pl.length, origin: [...Pl.anchor] };
        } else {
          part.base = primToBase(Pl);
        }
        msg = 'Updated ' + part.name;
        focus = part.id;
      } else {
        if (m.blocked) throw new Error(m.blocked);
        if (!m.targetId) throw new Error('Choose a target part');
        checkTargetOverlap(m.targetId, m.prim);
        const target = partById(proj, m.targetId);
        if (!target) throw new Error('Target part not found');
        const Tt = partXform(target); // step appended at end: stored coords = inverse(target placement) * world
        const Pstored = worldToStored(m.prim, Tt);
        const sid = allocId(proj, 'op');
        const step = makeStepFromPrim(proj, Pstored, m.op === 'cut', sid);
        target.steps = target.steps || [];
        target.steps.push(step);
        const idx = proj.parts.findIndex(p => p.id === part.id);
        const src = clone(part);
        proj.parts.splice(idx, 1);
        meta[sid] = { prim: clone(Pstored), source: src, sourceIndex: idx, targetId: target.id };
        focus = target.id;
        msg = (m.op === 'cut' ? 'Cut ' : 'Merged ') + src.name + (m.op === 'cut' ? ' out of ' : ' into ') + target.name;
      }
    } else {
      // existing sketch step representing a primitive tool on part (target)
      const sidx = (part.steps || []).findIndex(s => s.id === m.stepId);
      if (sidx < 0) throw new Error('Step not found');
      const rec = meta[m.stepId] || null;
      if (m.op === 'new') {
        const Pw = m.prim;
        part.steps.splice(sidx, 1);
        let np;
        if (rec && rec.source) {
          np = clone(rec.source);
          if (proj.parts.some(p => p.id === np.id)) np.id = allocId(proj, 'part');
          // update the source base to the edited primitive, expressed in the source's own frame
          const Ts = partXform(np);
          const Pl = worldToStored(Pw, Ts);
          const nb = primToBase(Pl, np.base);
          if (np.base && np.base.kind === 'sketch_extrude' && nb.kind === 'sketch_extrude') np.base = { ...np.base, ...nb };
          else np.base = nb;
          // if the source had transform steps, the base change is in its local frame; fine.
          const at = Math.min(rec.sourceIndex ?? proj.parts.length, proj.parts.length);
          proj.parts.splice(at, 0, np);
        } else {
          const id = allocId(proj, 'part');
          np = { id, name: primName(Pw) + ' ' + proj.parts.length, visible: true, color: '#e07a5f', material: null, history_enabled: true, base: primToBase(Pw), steps: [] };
          proj.parts.push(np);
        }
        delete meta[m.stepId];
        focus = np.id;
        msg = 'Made ' + np.name + ' a separate New Part';
      } else {
        const newTargetId = m.targetId || part.id;
        const Pstored = worldToStored(m.prim, m.xform);
        if (newTargetId !== part.id) {
          checkTargetOverlap(newTargetId, m.prim);
          const target = partById(proj, newTargetId);
          if (!target) throw new Error('Target part not found');
          part.steps.splice(sidx, 1);
          const Tt = partXform(target);
          const step = makeStepFromPrim(proj, worldToStored(m.prim, Tt), m.op === 'cut', m.stepId);
          target.steps = target.steps || [];
          target.steps.push(step);
          if (rec) { rec.prim = clone(worldToStored(m.prim, Tt)); rec.targetId = target.id; meta[m.stepId] = rec; }
          focus = target.id;
        } else {
          const old = part.steps[sidx];
          const step = makeStepFromPrim(proj, Pstored, m.op === 'cut', old.id);
          step.through = m.op === 'cut' ? !!old.through : false;
          part.steps[sidx] = step;
          if (rec) { rec.prim = clone(Pstored); meta[m.stepId] = rec; }
          focus = part.id;
        }
        msg = 'Updated ' + (m.op === 'cut' ? 'Cut' : 'Merge') + ' step';
      }
    }
    const data = await saveProject(proj);
    H().closeEditor();
    applyServerState(data, focus);
    C().showToast(msg);
  }

  async function applyGeneric(m) {
    const proj = await loadProject();
    const part = partById(proj, m.partId);
    if (!part) throw new Error('Part not found');
    const sidx = (part.steps || []).findIndex(s => s.id === m.stepId);
    if (sidx < 0) throw new Error('Step not found');
    const st = part.steps[sidx];
    const F = {};
    for (const f of m.fields) {
      if (f.kind === 'bool') F[f.key] = !!f.value;
      else if (f.kind === 'choice' || f.kind === 'text') F[f.key] = f.value;
      else {
        if (f.kind === 'len') {
          if (f.mm !== undefined && String(f.value) === num(f.mm)) { F[f.key] = f.mm; continue; }
          const mm = C().parseLenMm ? C().parseLenMm(f.value) : NaN;
          if (!Number.isFinite(mm)) throw new Error('Enter a valid expression for ' + f.label);
          F[f.key] = mm;
          continue;
        }
        const v = window.ChipCADExpr?.evalNumberOrNaN ? window.ChipCADExpr.evalNumberOrNaN(f.value) : parseFloat(f.value);
        if (!Number.isFinite(v)) throw new Error('Enter a valid expression for ' + f.label);
        F[f.key] = v;
      }
    }
    const setXYZ = (obj, prefix) => { if (!obj) return; ['x', 'y', 'z'].forEach((a, i) => { if (F[prefix + '_' + a] !== undefined) obj[i] = F[prefix + '_' + a]; }); };
    const shape = st.shape;
    const applyShape = () => {
      if (!shape) return;
      if (shape.kind === 'circle' && F.s_dia !== undefined) shape.radius = F.s_dia / 2;
      if (shape.kind === 'rect') {
        if (F.s_w !== undefined) { const c = (shape.u_min + shape.u_max) / 2; shape.u_min = c - F.s_w / 2; shape.u_max = c + F.s_w / 2; }
        if (F.s_h !== undefined) { const c = (shape.v_min + shape.v_max) / 2; shape.v_min = c - F.s_h / 2; shape.v_max = c + F.s_h / 2; }
      }
      if (shape.kind === 'slot') { if (F.s_w !== undefined) shape.length = F.s_w; if (F.s_h !== undefined) shape.width = F.s_h; if (F.s_ang !== undefined) shape.angle_deg = F.s_ang; }
      if (shape.kind === 'rounded_rect') { if (F.s_w !== undefined) shape.width = F.s_w; if (F.s_h !== undefined) shape.height = F.s_h; if (F.s_r !== undefined) shape.radius = F.s_r; }
    };
    let focus = part.id;
    switch (st.kind) {
      case 'push_pull':
        if (F.distance !== undefined) st.distance = F.distance;
        setXYZ(st.face_point, 'fp');
        if (F.dir && F.dir !== 'custom') st.normal = dirFromChoice(F.dir);
        break;
      case 'sketch_extrude': {
        if (F.distance !== undefined) st.distance = F.distance;
        if (F.through !== undefined) st.through = !!F.through;
        applyShape();
        setXYZ(st.plane_origin, 'po');
        if (F.dir && F.dir !== 'custom') st.normal = dirFromChoice(F.dir);
        if (F.op === 'new') {
          // extract as a new part
          part.steps.splice(sidx, 1);
          const id = allocId(proj, 'part');
          const np = { id, name: 'Part ' + (proj.parts.length + 1), visible: true, color: '#e07a5f', material: null, history_enabled: true,
            base: { kind: 'sketch_extrude', shape: st.shape, plane_origin: st.plane_origin, u_axis: st.u_axis, v_axis: st.v_axis, normal: st.normal, distance: st.distance }, steps: [] };
          proj.parts.push(np);
          focus = id;
        } else if (F.op) {
          st.is_cut = F.op === 'cut';
          if (!st.is_cut) st.through = false;
        }
        break;
      }
      case 'cut_hole':
        if (F.diameter !== undefined) st.diameter = F.diameter;
        if (F.through !== undefined) st.through = !!F.through;
        if (F.depth !== undefined) st.depth = F.depth;
        setXYZ(st.face_point, 'fp');
        if (F.dir && F.dir !== 'custom') st.normal = dirFromChoice(F.dir);
        break;
      case 'cut_pocket': case 'cut_rect':
        if (F.width !== undefined) st.width = F.width;
        if (F.height !== undefined) st.height = F.height;
        if (F.through !== undefined) st.through = !!F.through;
        if (F.depth !== undefined) st.depth = F.depth;
        setXYZ(st.face_point, 'fp');
        break;
      case 'fillet': if (F.radius !== undefined) st.radius = F.radius; if (F.all_edges !== undefined) st.all_edges = F.all_edges; break;
      case 'chamfer': if (F.distance !== undefined) st.distance = F.distance; if (F.all_edges !== undefined) st.all_edges = F.all_edges; break;
      case 'shell': if (F.thickness !== undefined) st.thickness = F.thickness; break;
      case 'hole_wizard':
        if (F.hole_type !== undefined) st.hole_type = F.hole_type;
        if (F.diameter !== undefined) st.diameter = F.diameter;
        if (F.through !== undefined) st.through = !!F.through;
        if (F.depth !== undefined) st.depth = F.depth;
        for (const k of ['cbore_dia', 'cbore_depth', 'csink_dia', 'csink_angle']) if (F[k] !== undefined) st[k] = F[k];
        setXYZ(st.face_point, 'fp');
        break;
      case 'draft':
        if (F.angle_deg !== undefined) st.angle_deg = F.angle_deg;
        if (F.dir && F.dir !== 'custom') st.pull_dir = dirFromChoice(F.dir);
        break;
      case 'transform':
        if (F.mv_x !== undefined) { st.dx = F.mv_x; st.dy = F.mv_y; st.dz = F.mv_z; }
        if (F.rotate_angle_deg !== undefined) st.rotate_angle_deg = F.rotate_angle_deg;
        if (F.raxis && F.raxis !== 'custom') st.rotate_axis = [...AXES[F.raxis]];
        if (st.rotate_pivot) setXYZ(st.rotate_pivot, 'pv');
        break;
      case 'scale':
        st.factors = [F.fx ?? st.factors[0], F.fy ?? st.factors[1], F.fz ?? st.factors[2]];
        setXYZ(st.origin, 'so');
        break;
      case 'mirror':
        setXYZ(st.plane_origin, 'mo');
        if (F.dir && F.dir !== 'custom') st.plane_normal = dirFromChoice(F.dir);
        break;
      case 'thread':
        for (const k of ['diameter', 'pitch', 'length']) if (F[k] !== undefined) st[k] = F[k];
        if (F.internal !== undefined) st.internal = F.internal;
        break;
      case 'rib_emboss': if (F.depth !== undefined) st.depth = F.depth; applyShape(); break;
      case 'direct_face_edit': if (F.distance !== undefined) st.distance = F.distance; setXYZ(st.translate, 'tr'); break;
      default: break;
    }
    const data = await saveProject(proj);
    H().closeEditor();
    applyServerState(data, focus);
    C().showToast('Updated step ' + m.n);
  }

  // ---------------- hook into history.js editor ----------------
  let token = 0;
  async function enhance() {
    const pop = document.getElementById('hist-edit-pop');
    const ed = H() && H().getEditor && H().getEditor();
    if (!pop || !ed) return;
    const my = ++token;
    rendering++;
    try {
      const mdl = await buildModel(ed.partId, ed.n);
      if (my !== token) return;
      const pop2 = document.getElementById('hist-edit-pop');
      const ed2 = H().getEditor && H().getEditor();
      if (!pop2 || !ed2 || ed2.partId !== ed.partId || ed2.n !== ed.n) return;
      if (!mdl) return;
      model = mdl;
      const part = statePart(ed.partId);
      if (part) renderPop(pop2, part, ed.n);
    } catch (e) {
      console.warn('history params', e);
    } finally { rendering--; }
  }

  function install() {
    if (!window.ChipCADHistory || !window.ChipCADHistory._cc109) { setTimeout(install, 50); return; }
    const pop0 = document.getElementById('hist-edit-pop');
    const obs = new MutationObserver(() => {
      const pop = document.getElementById('hist-edit-pop');
      if (!pop) { model = null; return; }
      if (pop.querySelector('.hp-mark')) return;
      enhance();
    });
    obs.observe(document.body, { childList: true, subtree: true });
    // Enter key: history.js applies its own (limited) field set; take over.
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const pop = document.getElementById('hist-edit-pop');
      if (!pop || !pop.classList.contains('hp-pop') || !model) return;
      if (!pop.contains(e.target) && document.activeElement !== pop) return;
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      if (pop.querySelector('#hist-edit-apply')) apply(); else H().closeEditor();
    }, true);
    void pop0;
  }
  install();

  window.ChipCADHistoryParams = { getModel: () => model, enhance };
})();
