// SketchUp-style selection for drawn lines, curves, and closed sketch faces.
// Drawn sketch geometry used to sit outside the app selection, so Line / Arc /
// Spline / imported DXF-SVG curves could not be clicked after they were drawn.
(function () {
  'use strict';

  const Pick = () => window.ChipCADPick;
  const Edit = () => window.ChipCADCurveEdit;
  let selected = [];          // [{ id, mode: 'curve'|'segment'|'vertex'|'face', segIndex, vertIndex }]
  let hover = null;
  let drag = null;
  let handleGroup = null;
  let lastClick = null;
  let undoStack = [];
  let redoStack = [];
  let suppressClick = false;

  function C() { return window.ChipCAD; }

  function boot() {
    if (!C() || !C().scene || !C().renderer || !Pick()) { setTimeout(boot, 40); return; }
    init();
  }

  function layerVisible(sk) {
    if (!sk) return false;
    if (sk.hidden || sk.locked) return false;
    const L = window.ChipCADLayers;
    if (sk.layerId && L && L.getState) {
      const st = L.getState();
      const layer = (st.items || []).find(l => l.id === sk.layerId);
      if (layer && layer.visible === false) return false;
    }
    if (sk.targetPartId && C().partPickable && !C().partPickable(sk.targetPartId)) return false;
    return true;
  }

  function asVec(p) {
    const T = C().THREE;
    if (!p) return null;
    if (p.isVector3) return p.clone();
    if (Array.isArray(p)) return new T.Vector3(p[0], p[1], p[2]);
    return new T.Vector3(p.x, p.y, p.z);
  }

  function outlineWorld(sk) {
    const api = C();
    if (!sk) return [];
    if (sk.closed && api.sampleSketchOutlineUV && api.uvToWorld) {
      const uv = api.sampleSketchOutlineUV(sk) || [];
      const pts = uv.map(([u, v]) => api.uvToWorld(sk, u, v, 0));
      if (pts.length >= 3) pts.push(pts[0].clone());
      return pts;
    }
    if (sk.worldPoints && sk.worldPoints.length) return sk.worldPoints.map(asVec);
    return [];
  }

  function cloneSketchValue(v) {
    if (v == null) return v;
    if (v.isVector3) return v.clone();
    if (Array.isArray(v)) return v.map(cloneSketchValue);
    if (typeof v === 'object') {
      const o = {};
      for (const k of Object.keys(v)) o[k] = cloneSketchValue(v[k]);
      return o;
    }
    return v;
  }

  function snapshotSketches() {
    const list = (C().getDrawnSketches && C().getDrawnSketches()) || [];
    return list.map(cloneSketchValue);
  }

  function restoreSketches(snap) {
    const list = C().getDrawnSketches && C().getDrawnSketches();
    if (!list) return;
    list.splice(0, list.length);
    for (const sk of snap || []) list.push(cloneSketchValue(sk));
    if (C().renderDrawnSketches) C().renderDrawnSketches();
    if (C().rebuildSnapCache) C().rebuildSnapCache();
    if (C().renderInspector) C().renderInspector();
    refresh();
  }

  function pushUndo() {
    undoStack.push(snapshotSketches());
    redoStack = [];
    if (undoStack.length > 80) undoStack.shift();
  }

  function undoSketch() {
    if (!undoStack.length) return false;
    redoStack.push(snapshotSketches());
    restoreSketches(undoStack.pop());
    if (C().showToast) C().showToast('Undid sketch edit');
    return true;
  }

  function redoSketch() {
    if (!redoStack.length) return false;
    undoStack.push(snapshotSketches());
    restoreSketches(redoStack.pop());
    if (C().showToast) C().showToast('Redid sketch edit');
    return true;
  }

  function ensureCurveModel(sk) {
    if (!sk || !Edit()) return sk;
    if (Array.isArray(sk.ctrlUV) && sk.ctrlUV.length >= 2) {
      if (!sk.tangentUV || sk.tangentUV.length !== sk.ctrlUV.length) {
        sk.tangentUV = Edit().catmullTangents(sk.ctrlUV, !!sk.closed);
      }
      return sk;
    }
    if (sk.kind === 'profile' && Array.isArray(sk.segments) && sk.segments.some(s => s.kind === 'cubic')) {
      const fit = Edit().fitFromCubics(sk.segments);
      if (fit) {
        sk.ctrlUV = fit.ctrl;
        sk.tangentUV = fit.tangents;
        sk.curveClosed = fit.closed;
      }
    }
    return sk;
  }

  function rebuildCurveSketch(sk) {
    const api = C();
    if (!sk || !Edit() || !api.uvToWorld) return;
    ensureCurveModel(sk);
    if (!sk.ctrlUV) return;
    const closed = !!(sk.closed || sk.curveClosed);
    const segs = Edit().cubicsFromFitTangents(sk.ctrlUV, sk.tangentUV, closed);
    if (sk.kind === 'profile' || closed) {
      const keep = (sk.segments || []).filter(s => s.kind !== 'cubic');
      sk.segments = keep.length && !closed ? segs.concat(keep) : segs;
      if (closed) sk.segments = segs;
    }
    const wp = [];
    for (const seg of segs) {
      for (let i = 0; i < 12; i++) {
        const t = i / 12, u = 1 - t;
        const cu = u * u * u * seg.p0[0] + 3 * u * u * t * seg.p1[0] + 3 * u * t * t * seg.p2[0] + t * t * t * seg.p3[0];
        const cv = u * u * u * seg.p0[1] + 3 * u * u * t * seg.p1[1] + 3 * u * t * t * seg.p2[1] + t * t * t * seg.p3[1];
        wp.push(api.uvToWorld(sk, cu, cv, 0));
      }
    }
    const last = closed ? sk.ctrlUV[0] : sk.ctrlUV[sk.ctrlUV.length - 1];
    wp.push(api.uvToWorld(sk, last[0], last[1], 0));
    sk.worldPoints = wp;
    sk.pathSegs = [];
    for (let i = 0; i < wp.length - 1; i++) {
      sk.pathSegs.push({ kind: 'line', a: [wp[i].x, wp[i].y, wp[i].z], b: [wp[i + 1].x, wp[i + 1].y, wp[i + 1].z] });
    }
    if (api.getActiveSketch && api.getActiveSketch() && api.getActiveSketch().id === sk.id && api.refreshSketches) {
      api.refreshSketches();
    }
  }

  function controlPoints(sk) {
    const api = C();
    const out = [];
    if (!sk) return out;
    ensureCurveModel(sk);
    if (Array.isArray(sk.ctrlUV) && api.uvToWorld) {
      const tans = sk.tangentUV || (Edit() ? Edit().catmullTangents(sk.ctrlUV, !!sk.closed) : []);
      sk.ctrlUV.forEach(([u, v], i) => {
        out.push({ i, pt: api.uvToWorld(sk, u, v, 0), kind: 'fit', uv: [u, v] });
        if (tans[i]) {
          out.push({ i, pt: api.uvToWorld(sk, tans[i].in[0], tans[i].in[1], 0), kind: 'tanIn', uv: tans[i].in.slice() });
          out.push({ i, pt: api.uvToWorld(sk, tans[i].out[0], tans[i].out[1], 0), kind: 'tanOut', uv: tans[i].out.slice() });
        }
      });
      return out;
    }
    const arcSeg = (sk.segments || []).find(s => s.kind === 'arc');
    if (arcSeg && Edit() && api.uvToWorld) {
      const fit = Edit().arcFitPoints(arcSeg);
      return [
        { i: 0, pt: api.uvToWorld(sk, fit.start[0], fit.start[1], 0), kind: 'arcStart', uv: fit.start },
        { i: 1, pt: api.uvToWorld(sk, fit.mid[0], fit.mid[1], 0), kind: 'arcMid', uv: fit.mid },
        { i: 2, pt: api.uvToWorld(sk, fit.end[0], fit.end[1], 0), kind: 'arcEnd', uv: fit.end },
        { i: 3, pt: api.uvToWorld(sk, fit.center[0], fit.center[1], 0), kind: 'arcCenter', uv: fit.center },
      ];
    }
    if (sk.kind === 'circle' && api.uvToWorld) {
      out.push({ i: 0, pt: api.uvToWorld(sk, sk.u, sk.v, 0), kind: 'center' });
      out.push({ i: 1, pt: api.uvToWorld(sk, sk.u + sk.radius, sk.v, 0), kind: 'radius' });
      return out;
    }
    if (sk.kind === 'rect' && api.uvToWorld) {
      const corners = [[sk.uMin, sk.vMin], [sk.uMax, sk.vMin], [sk.uMax, sk.vMax], [sk.uMin, sk.vMax]];
      return corners.map(([u, v], i) => ({ i, pt: api.uvToWorld(sk, u, v, 0), kind: 'corner' }));
    }
    if ((sk.kind === 'polygon' || sk.kind === 'split_ring') && sk.points && api.uvToWorld) {
      return sk.points.map((p, i) => ({ i, pt: api.uvToWorld(sk, p[0], p[1], 0), kind: 'corner' }));
    }
    if (sk.kind === 'profile' && sk.segments && api.uvToWorld) {
      const seen = [];
      const add = (uv) => {
        if (!uv) return;
        if (seen.some(s => Math.hypot(s[0] - uv[0], s[1] - uv[1]) < 1e-4)) return;
        seen.push(uv);
      };
      for (const seg of sk.segments) {
        if (seg.kind === 'line') { add(seg.a); add(seg.b); }
        else if (seg.kind === 'arc') {
          add([seg.center[0] + seg.radius * Math.cos(seg.start), seg.center[1] + seg.radius * Math.sin(seg.start)]);
          add([seg.center[0] + seg.radius * Math.cos(seg.start + seg.sweep), seg.center[1] + seg.radius * Math.sin(seg.start + seg.sweep)]);
        } else if (seg.kind === 'cubic') { add(seg.p0); add(seg.p3); }
      }
      return seen.map((uv, i) => ({ i, pt: api.uvToWorld(sk, uv[0], uv[1], 0), kind: 'corner', uv }));
    }
    const world = outlineWorld(sk);
    if (!sk.closed && world.length) {
      out.push({ i: 0, pt: world[0], kind: 'end' });
      if (world.length > 1) out.push({ i: world.length - 1, pt: world[world.length - 1], kind: 'end' });
      if (sk.kind === 'polyline') {
        return world.map((pt, i) => ({ i, pt, kind: 'corner' }));
      }
    }
    return out;
  }

  function toScreen(pt) {
    const api = C();
    const rect = api.renderer.domElement.getBoundingClientRect();
    const v = pt.clone().project(api.camera);
    if (v.z > 1) return null;
    return { x: (v.x * 0.5 + 0.5) * rect.width, y: (-v.y * 0.5 + 0.5) * rect.height };
  }

  function eventScreen(e) {
    const rect = C().renderer.domElement.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top, rect };
  }

  function sketchRecords() {
    const api = C();
    const list = [];
    const sketches = (api.getDrawnSketches && api.getDrawnSketches()) || [];
    const active = api.getActiveSketch && api.getActiveSketch();
    const all = active && !sketches.includes(active) ? sketches.concat([active]) : sketches.slice();
    for (const sk of all) {
      if (!layerVisible(sk)) continue;
      const world = outlineWorld(sk);
      if (world.length < 2) continue;
      const screenPts = [];
      let ok = true;
      for (const p of world) {
        const s = toScreen(p);
        if (!s) { ok = false; break; }
        screenPts.push(s);
      }
      if (!ok || screenPts.length < 2) continue;
      const verts = controlPoints(sk);
      const screenVerts = verts.map(v => toScreen(v.pt)).filter(Boolean);
      list.push({
        id: sk.id,
        sk,
        closed: !!sk.closed,
        hidden: !!sk.hidden,
        locked: !!sk.locked,
        layerId: sk.layerId || null,
        screenPts,
        screenVerts,
        world,
        verts,
      });
    }
    return list;
  }

  function pickAtEvent(e, opts) {
    opts = opts || {};
    const { x, y } = eventScreen(e);
    const selectedIds = new Set(selected.map(s => s.id));
    return Pick().pickClosestCurve(x, y, sketchRecords(), {
      allowFace: opts.allowFace !== false,
      tol: opts.tol,
      preferVertex: opts.preferVertex === true || (opts.preferVertex !== false && selectedIds.size > 0 && opts.handlesOnly),
      isVisible: (c) => layerVisible(c.sk),
    });
  }

  function segmentCount(sk) {
    if (!sk) return 0;
    if (Array.isArray(sk.worldPoints) && sk.worldPoints.length >= 2 && !sk.closed) return sk.worldPoints.length - 1;
    if (sk.kind === 'rect') return 4;
    if (Array.isArray(sk.points) && sk.points.length >= 2) return sk.closed ? sk.points.length : sk.points.length - 1;
    return 0;
  }

  function pruneToLive() {
    const sketches = (C().getDrawnSketches && C().getDrawnSketches()) || [];
    const byId = new Map(sketches.map(sk => [sk.id, sk]));
    selected = selected.filter((sel) => {
      const sk = byId.get(sel.id);
      if (!sk) return false;
      if (sel.mode === 'segment') {
        const n = segmentCount(sk);
        return sel.segIndex == null || (sel.segIndex >= 0 && sel.segIndex < Math.max(n, 1));
      }
      return true;
    });
    if (hover && !byId.has(hover.id)) hover = null;
    refresh();
  }

  function clearSelectionVisuals() {
    selected = [];
    hover = null;
    undoStack = [];
    redoStack = [];
    clearHandles();
  }

  function hitSelectedHandle(e) {
    return hitHandle(e);
  }

  function findSketch(id) {
    const sketches = (C().getDrawnSketches && C().getDrawnSketches()) || [];
    return sketches.find(s => s.id === id) || ((C().getActiveSketch && C().getActiveSketch() && C().getActiveSketch().id === id) ? C().getActiveSketch() : null);
  }

  function isSelected(id) { return selected.some(s => s.id === id); }

  function clearPartSelection() {
    if (C().clearPartSelectionForSketch) C().clearPartSelectionForSketch();
  }

  function modifierMode(e) {
    const shift = !!(e && e.shiftKey);
    const ctrl = !!(e && (e.ctrlKey || e.metaKey));
    if (shift && ctrl) return 'subtract';
    if (ctrl) return 'add';
    if (shift) return 'toggle';
    return 'replace';
  }

  function sameRec(a, b) {
    return a.id === b.id && a.mode === b.mode && a.segIndex === b.segIndex && a.vertIndex === b.vertIndex;
  }

  function applySelection(next, additive, opts) {
    opts = opts || {};
    const mode = opts.mode || (additive ? 'toggle' : 'replace');
    if (mode === 'replace') selected = [];
    for (const rec of next) {
      const idx = selected.findIndex(s => sameRec(s, rec));
      if (mode === 'subtract') {
        if (idx >= 0) selected.splice(idx, 1);
      } else if (mode === 'toggle') {
        if (idx >= 0) selected.splice(idx, 1);
        else selected.push(rec);
      } else if (idx < 0) {
        selected.push(rec);
      }
    }
    if (selected.length && !opts.keepParts) clearPartSelection();
    for (const rec of selected) {
      const sk = findSketch(rec.id);
      if (sk && sk.ctrlUV) rebuildCurveSketch(sk);
    }
    refresh();
    if (C().renderInspector) C().renderInspector();
    if (C().renderDrawnSketches) C().renderDrawnSketches();
  }

  function connectedIds(startId) {
    const records = sketchRecords();
    const byId = new Map(records.map(r => [r.id, r]));
    const start = byId.get(startId);
    if (!start) return [startId];
    const ends = (r) => {
      const w = r.world;
      return [w[0], w[w.length - 1]];
    };
    const close = (a, b) => a.distanceTo(b) < 0.35;
    const seen = new Set([startId]);
    const stack = [startId];
    while (stack.length) {
      const id = stack.pop();
      const rec = byId.get(id);
      if (!rec) continue;
      const e0 = ends(rec);
      for (const other of records) {
        if (seen.has(other.id)) continue;
        const e1 = ends(other);
        if (e0.some(a => e1.some(b => close(a, b))) || rec.world.some(p => other.world.some(q => close(p, q) && (p === rec.world[0] || p === rec.world[rec.world.length - 1] || q === other.world[0] || q === other.world[other.world.length - 1])))) {
          seen.add(other.id);
          stack.push(other.id);
        }
      }
    }
    return [...seen];
  }

  function handleSelectClick(e) {
    if (suppressClick) { suppressClick = false; return true; }
    if (!C() || C().getActiveTool() !== 'select') return false;
    const handle = hitSelectedHandle(e);
    const hit = pickAtEvent(e, { allowFace: true, preferVertex: true });
    const mode = modifierMode(e);
    const additive = mode !== 'replace';
    const curveId = (hit && hit.curve && hit.curve.id) || (handle && handle.sk.id) || null;
    if (!hit && !handle) {
      if (!additive && selected.length) {
        selected = [];
        refresh();
        if (C().renderInspector) C().renderInspector();
        if (C().renderDrawnSketches) C().renderDrawnSketches();
      }
      return false;
    }
    const now = performance.now();
    const same = lastClick && (now - lastClick.t) < 500 && Math.hypot(e.clientX - lastClick.x, e.clientY - lastClick.y) < 12 && lastClick.id === curveId;
    const count = same ? Math.min(lastClick.count + 1, 3) : 1;
    const wasSelectedBeforeSequence = same ? !!lastClick.wasSelected : selected.some(s => s.id === curveId);
    lastClick = { t: now, x: e.clientX, y: e.clientY, count, id: curveId, wasSelected: wasSelectedBeforeSequence };
    if (count === 1 && handle && selected.some(s => s.id === handle.sk.id)) {
      applySelection([{ id: handle.sk.id, mode: 'vertex', vertIndex: handle.handleIndex }], additive, { mode });
      return true;
    }
    if (!hit) return true;

    const edgeCount = (hit.curve.world && hit.curve.world.length > 1) ? hit.curve.world.length - 1 : 0;
    const bounding = [];
    for (let i = 0; i < edgeCount; i++) bounding.push({ id: hit.curve.id, mode: 'segment', segIndex: i });

    if (count === 3) {
      const recs = [];
      for (const id of connectedIds(hit.curve.id)) {
        recs.push({ id, mode: 'curve' });
        const rec = sketchRecords().find(r => r.id === id);
        if (rec && rec.sk && rec.sk.closed) recs.push({ id, mode: 'face' });
      }
      applySelection(recs, additive, { mode });
      if (C().showToast) C().showToast('Selected everything connected');
      return true;
    }
    if (count === 2) {
      if (hit.kind === 'face' || (hit.curve.closed && hit.kind !== 'edge')) {
        applySelection([{ id: hit.curve.id, mode: 'face' }].concat(bounding), false);
        if (C().showToast) C().showToast('Selected face and bounding edges');
      } else {
        const recs = [{ id: hit.curve.id, mode: 'segment', segIndex: hit.index }];
        if (hit.curve.closed) recs.push({ id: hit.curve.id, mode: 'face' });
        applySelection(recs, false);
        if (C().showToast) C().showToast(hit.curve.closed ? 'Selected edge and connected face' : 'Selected edge');
      }
      return true;
    }
    if (hit.kind === 'face') {
      applySelection([{ id: hit.curve.id, mode: 'face' }], additive, { mode });
      return true;
    }
    if (hit.kind === 'vertex') {
      applySelection([{ id: hit.curve.id, mode: 'vertex', vertIndex: hit.index }], additive, { mode });
      return true;
    }
    applySelection([{ id: hit.curve.id, mode: 'segment', segIndex: hit.index }], additive, { mode });
    return true;
  }

  function handleHover(e) {
    if (!C() || C().getActiveTool() !== 'select') {
      if (hover) { hover = null; refresh(); }
      return false;
    }
    const hit = pickAtEvent(e, { allowFace: true, preferVertex: false });
    const next = hit ? { id: hit.curve.id, kind: hit.kind === 'face' ? 'face' : 'edge', index: hit.index } : null;
    const changed = JSON.stringify(next) !== JSON.stringify(hover);
    hover = next;
    if (changed) refresh();
    return !!hit;
  }

  function ensureHandleGroup() {
    const api = C();
    if (handleGroup) return handleGroup;
    handleGroup = new api.THREE.Group();
    handleGroup.name = 'sketch-select-handles';
    api.scene.add(handleGroup);
    return handleGroup;
  }

  function clearHandles() {
    if (!handleGroup) return;
    while (handleGroup.children.length) {
      const ch = handleGroup.children.pop();
      ch.geometry?.dispose();
      ch.material?.dispose();
    }
  }

  function addLine(pts, color, order) {
    const api = C();
    const ln = new api.THREE.Line(
      new api.THREE.BufferGeometry().setFromPoints(pts),
      new api.THREE.LineBasicMaterial({ color, depthTest: false })
    );
    ln.renderOrder = order || 940;
    ensureHandleGroup().add(ln);
  }

  function addDot(pt, color) {
    const api = C();
    const m = new api.THREE.Mesh(
      new api.THREE.SphereGeometry(1, 10, 10),
      new api.THREE.MeshBasicMaterial({ color, depthTest: false })
    );
    const dist = api.camera.position.distanceTo(pt);
    m.scale.setScalar(Math.max(dist * 0.006, 0.45));
    m.position.copy(pt);
    m.renderOrder = 950;
    m.userData.sketchHandle = true;
    ensureHandleGroup().add(m);
    return m;
  }

  function refresh() {
    clearHandles();
    const records = sketchRecords();
    const byId = new Map(records.map(r => [r.id, r]));
    if (hover && byId.has(hover.id) && !isSelected(hover.id)) {
      const rec = byId.get(hover.id);
      if (hover.kind === 'edge' && rec.world[hover.index] && rec.world[hover.index + 1]) {
        addLine([
          rec.world[hover.index].clone().addScaledVector(rec.sk.normal, 0.18),
          rec.world[hover.index + 1].clone().addScaledVector(rec.sk.normal, 0.18),
        ], 0xfacc15, 935);
      } else {
        addLine(rec.world.map(p => p.clone().addScaledVector(rec.sk.normal, 0.18)), 0xfacc15, 935);
      }
    }
    for (const sel of selected) {
      const rec = byId.get(sel.id);
      if (!rec) continue;
      const whole = sel.mode === 'face' || sel.mode === 'curve';
      if (sel.mode === 'segment' && rec.world[sel.segIndex] && rec.world[sel.segIndex + 1]) {
        addLine([
          rec.world[sel.segIndex].clone().addScaledVector(rec.sk.normal, 0.2),
          rec.world[sel.segIndex + 1].clone().addScaledVector(rec.sk.normal, 0.2),
        ], 0xf97316, 945);
      } else if (whole) {
        addLine(rec.world.map(p => p.clone().addScaledVector(rec.sk.normal, 0.2)), 0xf97316, 945);
      }
      const endpointIdx = new Set();
      if (sel.mode === 'segment') {
        endpointIdx.add(sel.segIndex);
        endpointIdx.add(sel.segIndex + 1);
        if (rec.sk.closed && sel.segIndex + 1 >= rec.verts.length) endpointIdx.add(0);
      }
      for (const v of rec.verts) {
        const tangent = v.kind === 'tanIn' || v.kind === 'tanOut';
        const show = whole || tangent
          || (sel.mode === 'vertex' && v.i === sel.vertIndex)
          || (sel.mode === 'segment' && !tangent && endpointIdx.has(v.i));
        if (!show) continue;
        if (tangent && whole) {
          const fit = rec.verts.find(x => x.kind === 'fit' && x.i === v.i);
          if (fit) addLine([
            fit.pt.clone().addScaledVector(rec.sk.normal, 0.22),
            v.pt.clone().addScaledVector(rec.sk.normal, 0.22),
          ], 0x22d3ee, 948);
        }
        if (tangent && !whole) continue;
        addDot(
          v.pt.clone().addScaledVector(rec.sk.normal, 0.22),
          sel.mode === 'vertex' && v.i === sel.vertIndex ? 0xfb7185 : (tangent ? 0x22d3ee : 0xf97316)
        );
      }
    }
    if (C().renderer && C().scene && C().camera) C().renderer.render(C().scene, C().camera);
  }

  function inspectorHtml() {
    if (!selected.length) return '';
    const sk = findSketch(selected[0].id);
    if (!sk) return '';
    const kind = sk.kind || 'sketch';
    const n = selected.length;
    const closed = sk.closed ? 'Closed profile' : 'Open curve';
    const lockLbl = sk.locked ? 'Unlock' : 'Lock';
    return (
      '<div class="insp-section" id="insp-sketch-sel">' +
      '<div class="insp-title"><span>Sketch selection</span></div>' +
      '<div class="stat-row"><span>Items</span><span>' + n + '</span></div>' +
      '<div class="stat-row"><span>Kind</span><span>' + kind + '</span></div>' +
      '<div class="stat-row"><span>Shape</span><span>' + closed + '</span></div>' +
      (sk.locked ? '<div class="stat-row"><span>Lock</span><span>Locked</span></div>' : '') +
      '<div class="hud-row" style="margin-top:8px;gap:6px;display:flex;">' +
      '<button type="button" class="tb-btn" id="insp-sk-del">Delete</button>' +
      '<button type="button" class="tb-btn" id="insp-sk-lock">' + lockLbl + '</button>' +
      '</div>' +
      '<div class="empty-inspector" style="margin-top:8px;">Drag fit points or cyan tangent handles to reshape. Double-click selects the curve and its face; double-click again to add a point. Triple-click selects everything connected. Delete removes the selected point. Click an edge to select that edge.</div>' +
      '</div>'
    );
  }

  function bindInspector() {
    const del = document.getElementById('insp-sk-del');
    const lock = document.getElementById('insp-sk-lock');
    if (del) del.onclick = () => deleteSelected();
    if (lock) lock.onclick = () => {
      for (const sel of selected) {
        const sk = findSketch(sel.id);
        if (sk) sk.locked = !sk.locked;
      }
      selected = selected.filter(s => { const sk = findSketch(s.id); return sk && !sk.locked; });
      refresh();
      if (C().renderInspector) C().renderInspector();
    };
  }

  function deleteSelected() {
    if (!selected.length) return false;
    const pointSel = selected.find(s => s.mode === 'vertex' && s.vertIndex != null);
    if (pointSel) {
      const sk = findSketch(pointSel.id);
      if (sk) {
        const handles = controlPoints(sk);
        const h = handles[pointSel.vertIndex];
        if (h && (h.kind === 'fit' || h.kind === 'ctrl') && deleteFitPoint(sk, h.i)) return true;
      }
    }
    const segSel = selected.length === 1 && selected[0].mode === 'segment' ? selected[0] : null;
    if (segSel && deleteOneSegment(segSel)) return true;
    pushUndo();
    const ids = new Set(selected.map(s => s.id));
    const sketches = C().getDrawnSketches ? C().getDrawnSketches() : [];
    const openSegs = [];
    for (const id of ids) {
      const sk = sketches.find((s) => s && s.id === id);
      if (sk && !sk.closed && C().sketchWorldSegments) openSegs.push(...C().sketchWorldSegments(sk));
    }
    if (C().deleteSketchesById) C().deleteSketchesById([...ids]);
    if (openSegs.length && C().removeSketchEdgeAndMerge) {
      for (const seg of openSegs) C().removeSketchEdgeAndMerge(seg);
    }
    selected = [];
    hover = null;
    refresh();
    if (C().renderInspector) C().renderInspector();
    if (C().commitSketchHistory) C().commitSketchHistory('eraser', 'Delete sketch');
    if (C().showToast) C().showToast('Deleted sketch');
    return true;
  }

  function worldOutline(sk) {
    const api = C();
    if (!sk || !api) return [];
    if (Array.isArray(sk.worldPoints) && sk.worldPoints.length >= 2 && sk.kind !== 'rect') {
      return sk.worldPoints.map(p => api.asVec3 ? api.asVec3(p) : p);
    }
    if (typeof api.sampleSketchOutlineUV === 'function' && typeof api.uvToWorld === 'function') {
      const uv = api.sampleSketchOutlineUV(sk) || [];
      return uv.map(([u, v]) => api.uvToWorld(sk, u, v, 0));
    }
    return [];
  }

  function deleteOneSegment(sel) {
    const sk = findSketch(sel.id);
    if (!sk || sel.segIndex == null) return false;
    const pts = worldOutline(sk);
    const closed = !!(sk.closed || sk.kind === 'rect' || sk.kind === 'circle');
    const count = closed ? pts.length : Math.max(0, pts.length - 1);
    if (count < 2 || sel.segIndex < 0 || sel.segIndex >= count) return false;
    pushUndo();
    const a = pts[sel.segIndex];
    const b = closed ? pts[(sel.segIndex + 1) % pts.length] : pts[sel.segIndex + 1];
    if (a && b && C().removeSketchEdgeAndMerge) {
      C().removeSketchEdgeAndMerge({ a: [a.x, a.y, a.z], b: [b.x, b.y, b.z], src: sk.id });
      selected = [];
      hover = null;
      refresh();
      if (C().commitSketchHistory) C().commitSketchHistory('eraser', 'Delete sketch edge');
      if (C().showToast) C().showToast('Deleted edge');
      return true;
    }
    const pieces = [];
    if (closed) {
      const ordered = [];
      for (let i = 1; i <= pts.length; i++) ordered.push(pts[(sel.segIndex + i) % pts.length]);
      pieces.push(ordered);
    } else {
      const left = pts.slice(0, sel.segIndex + 1);
      const right = pts.slice(sel.segIndex + 1);
      if (left.length >= 2) pieces.push(left);
      if (right.length >= 2) pieces.push(right);
    }
    if (C().deleteSketchesById) C().deleteSketchesById([sk.id]);
    const sketches = C().getDrawnSketches ? C().getDrawnSketches() : null;
    for (const piece of pieces) {
      if (!sketches) break;
      sketches.push({
        id: 'sk_' + Date.now().toString(16) + '_' + Math.random().toString(16).slice(2, 6),
        kind: 'polyline',
        closed: false,
        planeOrigin: piece[0],
        uAxis: sk.uAxis,
        vAxis: sk.vAxis,
        normal: sk.normal,
        worldPoints: piece,
        pathSegs: piece.slice(0, -1).map((p, i) => ({ kind: 'line', a: [p.x, p.y, p.z], b: [piece[i + 1].x, piece[i + 1].y, piece[i + 1].z] })),
      });
    }
    selected = [];
    hover = null;
    if (C().renderDrawnSketches) C().renderDrawnSketches();
    if (C().rebuildSnapCache) C().rebuildSnapCache();
    refresh();
    if (C().commitSketchHistory) C().commitSketchHistory('eraser', 'Delete sketch edge');
    if (C().showToast) C().showToast('Deleted edge');
    return true;
  }

  function deleteFitPoint(sk, index) {
    ensureCurveModel(sk);
    if (!sk.ctrlUV || !Edit()) return false;
    const next = Edit().deleteFitPoint(sk.ctrlUV, index, !!(sk.closed || sk.curveClosed));
    if (!next) {
      if (C().showToast) C().showToast('Need at least two points on an open curve', true);
      return true;
    }
    pushUndo();
    sk.ctrlUV = next;
    sk.tangentUV = Edit().catmullTangents(sk.ctrlUV, !!(sk.closed || sk.curveClosed));
    rebuildCurveSketch(sk);
    selected = [{ id: sk.id, mode: 'curve' }];
    if (C().renderDrawnSketches) C().renderDrawnSketches();
    if (C().rebuildSnapCache) C().rebuildSnapCache();
    refresh();
    if (C().renderInspector) C().renderInspector();
    if (C().showToast) C().showToast('Removed curve point');
    return true;
  }

  function addPointOnCurve(hit, e) {
    const sk = hit && hit.curve && hit.curve.sk;
    if (!sk || sk.locked) return false;
    ensureCurveModel(sk);
    const api = C();
    let world = null;
    if (api.findSnap) {
      const snap = api.findSnap(e, { planeOrigin: sk.planeOrigin, planeNormal: sk.normal });
      if (snap && snap.pos) world = snap.pos.clone();
    }
    if (!world && e && e._world) world = e._world;
    if (!world) world = rayOnSketchPlane(e, sk);
    if (!world || !api.worldToUV) return false;
    const uv = api.worldToUV(sk, world);
    pushUndo();
    if (sk.ctrlUV) {
      const seg = Edit().closestSegIndex(sk.ctrlUV, uv, !!(sk.closed || sk.curveClosed));
      const inserted = Edit().insertFitPoint(sk.ctrlUV, sk.tangentUV, seg + 1, uv);
      sk.ctrlUV = inserted.ctrl;
      sk.tangentUV = Edit().catmullTangents(sk.ctrlUV, !!(sk.closed || sk.curveClosed));
      rebuildCurveSketch(sk);
    } else if ((sk.segments || []).some(s => s.kind === 'arc')) {
      const arc = sk.segments.find(s => s.kind === 'arc');
      const fit = Edit().arcFitPoints(arc);
      sk.ctrlUV = [fit.start, uv, fit.end];
      sk.closed = false;
      sk.kind = 'spline';
      sk.tangentUV = Edit().catmullTangents(sk.ctrlUV, false);
      rebuildCurveSketch(sk);
    } else {
      undoStack.pop();
      return false;
    }
    applySelection([{ id: sk.id, mode: 'curve' }], false);
    if (C().showToast) C().showToast('Added curve point');
    return true;
  }

  function translateSketch(sk, delta) {
    if (!sk || sk.locked) return;
    if (sk.planeOrigin) sk.planeOrigin.add(delta);
    if (sk.worldPoints) {
      for (const p of sk.worldPoints) {
        if (p.isVector3) p.add(delta);
        else if (Array.isArray(p)) { p[0] += delta.x; p[1] += delta.y; p[2] += delta.z; }
      }
    }
    if (sk.pathSegs) {
      for (const seg of sk.pathSegs) {
        if (seg.a) { seg.a[0] += delta.x; seg.a[1] += delta.y; seg.a[2] += delta.z; }
        if (seg.b) { seg.b[0] += delta.x; seg.b[1] += delta.y; seg.b[2] += delta.z; }
        if (seg.center) { seg.center[0] += delta.x; seg.center[1] += delta.y; seg.center[2] += delta.z; }
      }
    }
  }

  function cloneSketchForCopy(sk) {
    const copy = cloneSketchValue(sk);
    copy.id = 'sk_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const delta = C().THREE ? new C().THREE.Vector3(8, 8, 0) : { x: 8, y: 8, z: 0 };
    translateSketch(copy, delta);
    return copy;
  }

  function runCurveAction(action) {
    const sk = selected.length ? findSketch(selected[0].id) : null;
    if (!sk && action !== 'join') return;
    const api = C();
    if (action === 'move') { if (api.setTool) api.setTool('move'); return; }
    if (action === 'rotate') { if (api.setTool) api.setTool('rotate'); return; }
    if (action === 'offset') { if (api.setTool) api.setTool('offset'); return; }
    if (action === 'edit') { applySelection([{ id: sk.id, mode: 'curve' }], false); if (api.showToast) api.showToast('Drag fit points or cyan tangent handles'); return; }
    if (action === 'add_point') {
      const mid = outlineWorld(sk)[Math.floor(outlineWorld(sk).length / 2)];
      if (!mid) return;
      addPointOnCurve({ curve: { sk }, kind: 'edge' }, { clientX: 0, clientY: 0, _world: mid });
      return;
    }
    if (action === 'copy') {
      pushUndo();
      const copy = cloneSketchForCopy(sk);
      const list = api.getDrawnSketches();
      list.push(copy);
      applySelection([{ id: copy.id, mode: 'curve' }], false);
      if (api.showToast) api.showToast('Copied curve');
      return;
    }
    if (action === 'reverse') {
      pushUndo();
      ensureCurveModel(sk);
      if (sk.ctrlUV) { sk.ctrlUV.reverse(); if (sk.tangentUV) sk.tangentUV.reverse().forEach(t => { const inn = t.in; t.in = t.out; t.out = inn; }); rebuildCurveSketch(sk); }
      else if (sk.points) sk.points.reverse();
      else if (sk.worldPoints) sk.worldPoints.reverse();
      if (api.renderDrawnSketches) api.renderDrawnSketches();
      refresh();
      if (api.showToast) api.showToast('Reversed curve');
      return;
    }
    if (action === 'split') {
      pushUndo();
      ensureCurveModel(sk);
      if (sk.ctrlUV && sk.ctrlUV.length >= 3) {
        const mid = Math.floor(sk.ctrlUV.length / 2);
        const a = sk.ctrlUV.slice(0, mid + 1);
        const b = sk.ctrlUV.slice(mid);
        sk.ctrlUV = a; sk.closed = false; sk.kind = 'spline';
        sk.tangentUV = Edit().catmullTangents(sk.ctrlUV, false);
        rebuildCurveSketch(sk);
        const other = cloneSketchValue(sk);
        other.id = 'sk_split_' + Date.now().toString(36);
        other.ctrlUV = b;
        other.tangentUV = Edit().catmullTangents(other.ctrlUV, false);
        rebuildCurveSketch(other);
        api.getDrawnSketches().push(other);
      }
      if (api.renderDrawnSketches) api.renderDrawnSketches();
      refresh();
      if (api.showToast) api.showToast('Split curve');
      return;
    }
    if (action === 'explode') {
      pushUndo();
      const world = outlineWorld(sk);
      const list = api.getDrawnSketches();
      for (let i = 0; i < world.length - 1; i++) {
        list.push({
          id: 'sk_ex_' + Date.now().toString(36) + '_' + i,
          kind: 'polyline', closed: false,
          planeOrigin: sk.planeOrigin.clone(), uAxis: sk.uAxis.clone(), vAxis: sk.vAxis.clone(), normal: sk.normal.clone(),
          worldPoints: [world[i].clone(), world[i + 1].clone()],
          pathSegs: [{ kind: 'line', a: [world[i].x, world[i].y, world[i].z], b: [world[i + 1].x, world[i + 1].y, world[i + 1].z] }],
        });
      }
      api.deleteSketchesById([sk.id]);
      selected = [];
      if (api.showToast) api.showToast('Exploded curve into segments');
      return;
    }
    if (action === 'join') {
      const ids = [...new Set(selected.map(s => s.id))];
      if (ids.length < 2) { if (api.showToast) api.showToast('Select two or more connected curves to join', true); return; }
      pushUndo();
      const curves = ids.map(findSketch).filter(Boolean);
      const pts = [];
      for (const c of curves) for (const p of outlineWorld(c)) pts.push(p.clone());
      const joined = {
        id: 'sk_join_' + Date.now().toString(36),
        kind: 'polyline', closed: false,
        planeOrigin: curves[0].planeOrigin.clone(), uAxis: curves[0].uAxis.clone(), vAxis: curves[0].vAxis.clone(), normal: curves[0].normal.clone(),
        worldPoints: pts,
      };
      api.deleteSketchesById(ids);
      api.getDrawnSketches().push(joined);
      applySelection([{ id: joined.id, mode: 'curve' }], false);
      if (api.showToast) api.showToast('Joined curves');
      return;
    }
    if (action === 'push_pull' || action === 'make_face') {
      if (!sk.closed) { if (api.showToast) api.showToast('Close the curve first', true); return; }
      if (action === 'make_face') { applySelection([{ id: sk.id, mode: 'face' }, { id: sk.id, mode: 'curve' }], false); if (api.showToast) api.showToast('Made face from closed curve'); return; }
      if (api.activateSketchForPushPull) api.activateSketchForPushPull(sk);
      if (api.setTool) api.setTool('push_pull');
      return;
    }
    if (action === 'hide') {
      pushUndo();
      for (const sel of selected) { const s = findSketch(sel.id); if (s) s.hidden = true; }
      selected = [];
      if (api.renderDrawnSketches) api.renderDrawnSketches();
      refresh();
      return;
    }
    if (action === 'lock') {
      pushUndo();
      sk.locked = !sk.locked;
      if (sk.locked) selected = selected.filter(s => s.id !== sk.id);
      refresh();
      if (api.renderInspector) api.renderInspector();
      return;
    }
    if (action === 'layer') {
      if (window.ChipCADLayers && window.ChipCADLayers.getState) {
        sk.layerId = window.ChipCADLayers.getState().active;
        if (api.showToast) api.showToast('Assigned curve to the active layer');
      } else if (api.showToast) api.showToast('Layers are available when the Layers panel is loaded');
      return;
    }
    if (action === 'delete') deleteSelected();
  }

  function moveSelected(delta) {
    const ids = new Set(selected.map(s => s.id));
    for (const id of ids) translateSketch(findSketch(id), delta);
    if (C().renderDrawnSketches) C().renderDrawnSketches();
    if (C().rebuildSnapCache) C().rebuildSnapCache();
    refresh();
  }

  function selectionStretches() {
    return selected.length > 0 && selected.every(s => s.mode === 'segment' || s.mode === 'vertex');
  }

  function outlineCount(sk) {
    const api = C();
    if (sk && sk.closed && api.sampleSketchOutlineUV) return (api.sampleSketchOutlineUV(sk) || []).length;
    return (sk && sk.worldPoints) ? sk.worldPoints.length : 0;
  }

  function movedVertexIndexes(sk) {
    const n = outlineCount(sk);
    const idx = new Set();
    for (const sel of selected) {
      if (sel.id !== sk.id) continue;
      if (sel.mode === 'vertex' && Number.isFinite(sel.vertIndex)) idx.add(sel.vertIndex);
      if (sel.mode === 'segment' && Number.isFinite(sel.segIndex)) {
        idx.add(sel.segIndex);
        const next = sel.segIndex + 1;
        idx.add(sk.closed && n > 0 && next >= n ? 0 : next);
      }
    }
    return idx;
  }

  function stillAxisRect(pts) {
    if (!pts || pts.length !== 4) return false;
    const us = pts.map(p => p[0]);
    const vs = pts.map(p => p[1]);
    const uMin = Math.min(...us), uMax = Math.max(...us);
    const vMin = Math.min(...vs), vMax = Math.max(...vs);
    if (uMax - uMin < 0.2 || vMax - vMin < 0.2) return false;
    return pts.every(([u, v]) => (Math.abs(u - uMin) < 0.05 || Math.abs(u - uMax) < 0.05)
      && (Math.abs(v - vMin) < 0.05 || Math.abs(v - vMax) < 0.05));
  }

  function applyWorldDeltaToSketch(sk, indexes, delta) {
    const api = C();
    if (!sk || sk.locked || !api.worldToUV || !api.uvToWorld) return { ok: false, reason: 'Sketch is locked' };
    const n = sk.normal;
    const planar = delta.clone();
    if (n) planar.addScaledVector(n, -planar.dot(n));
    if (sk.kind === 'rect') {
      const corners = [[sk.uMin, sk.vMin], [sk.uMax, sk.vMin], [sk.uMax, sk.vMax], [sk.uMin, sk.vMax]];
      for (const i of indexes) {
        if (!corners[i]) continue;
        const w = api.uvToWorld(sk, corners[i][0], corners[i][1], 0).add(planar);
        corners[i] = api.worldToUV(sk, w);
      }
      if (stillAxisRect(corners)) {
        sk.uMin = Math.min(...corners.map(p => p[0]));
        sk.uMax = Math.max(...corners.map(p => p[0]));
        sk.vMin = Math.min(...corners.map(p => p[1]));
        sk.vMax = Math.max(...corners.map(p => p[1]));
        return { ok: true };
      }
      if (corners.some((p, i) => {
        const q = corners[(i + 1) % 4];
        return Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.2;
      })) return { ok: false, reason: 'That move would collapse the face' };
      sk.kind = 'polygon';
      sk.points = corners;
      sk.closed = true;
      return { ok: true, skewed: true };
    }
    if ((sk.kind === 'polygon' || sk.kind === 'split_ring') && sk.points) {
      for (const i of indexes) {
        if (!sk.points[i]) continue;
        const w = api.uvToWorld(sk, sk.points[i][0], sk.points[i][1], 0).add(planar);
        sk.points[i] = api.worldToUV(sk, w);
      }
      return { ok: true, skewed: true };
    }
    if (sk.kind === 'profile' && sk.segments) {
      const verts = controlPoints(sk);
      for (const i of indexes) {
        const vert = verts.find(v => v.i === i && v.uv);
        if (!vert) continue;
        const w = vert.pt.clone().add(planar);
        applyVertexDrag(sk, vert, w);
      }
      return { ok: true, skewed: true };
    }
    if (sk.worldPoints) {
      for (const i of indexes) {
        const p = sk.worldPoints[i];
        if (!p) continue;
        if (p.isVector3) p.add(planar);
        else { p[0] += planar.x; p[1] += planar.y; p[2] += planar.z; }
      }
      return { ok: true, skewed: true };
    }
    return { ok: false, reason: 'That sketch cannot be stretched' };
  }

  function stretchSelected(delta) {
    const api = C();
    const d = delta && delta.isVector3 ? delta : new api.THREE.Vector3(delta.x || 0, delta.y || 0, delta.z || 0);
    const ids = [...new Set(selected.map(s => s.id))];
    let skewed = false;
    for (const id of ids) {
      const sk = findSketch(id);
      const result = applyWorldDeltaToSketch(sk, movedVertexIndexes(sk), d);
      if (!result.ok) return result;
      if (result.skewed) skewed = true;
    }
    if (api.renderDrawnSketches) api.renderDrawnSketches();
    if (api.rebuildSnapCache) api.rebuildSnapCache();
    refresh();
    return { ok: true, skewed };
  }

  function snapshotSelectionSketches() {
    return snapshotSketches();
  }

  function restoreSelectionSketches(snap) {
    restoreSketches(snap);
  }

  function applyVertexDrag(sk, vert, worldPt) {
    const api = C();
    if (!sk || sk.locked || !api.worldToUV) return;
    const uv = api.worldToUV(sk, worldPt);
    ensureCurveModel(sk);
    if (sk.ctrlUV && (vert.kind === 'fit' || vert.kind === 'ctrl')) {
      const prev = sk.ctrlUV[vert.i];
      const du = uv[0] - prev[0], dv = uv[1] - prev[1];
      sk.ctrlUV[vert.i] = uv;
      if (sk.tangentUV && sk.tangentUV[vert.i]) {
        sk.tangentUV[vert.i].in = [sk.tangentUV[vert.i].in[0] + du, sk.tangentUV[vert.i].in[1] + dv];
        sk.tangentUV[vert.i].out = [sk.tangentUV[vert.i].out[0] + du, sk.tangentUV[vert.i].out[1] + dv];
      }
      rebuildCurveSketch(sk);
    } else if (sk.ctrlUV && sk.tangentUV && (vert.kind === 'tanIn' || vert.kind === 'tanOut')) {
      sk.tangentUV[vert.i][vert.kind === 'tanIn' ? 'in' : 'out'] = uv;
      rebuildCurveSketch(sk);
    } else if (vert.kind === 'arcStart' || vert.kind === 'arcMid' || vert.kind === 'arcEnd' || vert.kind === 'arcCenter') {
      reshapeArc(sk, vert, uv);
    } else if (sk.kind === 'circle') {
      if (vert.kind === 'center') { sk.u = uv[0]; sk.v = uv[1]; }
      else sk.radius = Math.max(0.2, Math.hypot(uv[0] - sk.u, uv[1] - sk.v));
    } else if (sk.kind === 'rect') {
      const corners = [[sk.uMin, sk.vMin], [sk.uMax, sk.vMin], [sk.uMax, sk.vMax], [sk.uMin, sk.vMax]];
      corners[vert.i] = uv;
      sk.kind = 'polygon';
      sk.points = corners;
      sk.closed = true;
    } else if (sk.kind === 'polygon' && sk.points && sk.points[vert.i]) {
      sk.points[vert.i] = uv;
    } else if (sk.kind === 'profile' && vert.uv) {
      const ou = vert.uv[0], ov = vert.uv[1];
      const du = uv[0] - ou, dv = uv[1] - ov;
      for (const seg of sk.segments || []) {
        const bump = (p) => { if (p && Math.hypot(p[0] - ou, p[1] - ov) < 1e-3) { p[0] += du; p[1] += dv; } };
        if (seg.kind === 'line') { bump(seg.a); bump(seg.b); }
        else if (seg.kind === 'cubic') { bump(seg.p0); bump(seg.p3); }
        else if (seg.kind === 'arc') {
          const s = [seg.center[0] + seg.radius * Math.cos(seg.start), seg.center[1] + seg.radius * Math.sin(seg.start)];
          const e = [seg.center[0] + seg.radius * Math.cos(seg.start + seg.sweep), seg.center[1] + seg.radius * Math.sin(seg.start + seg.sweep)];
          if (Math.hypot(s[0] - ou, s[1] - ov) < 1e-3 || Math.hypot(e[0] - ou, e[1] - ov) < 1e-3) {
            seg.center[0] += du; seg.center[1] += dv;
          }
        }
      }
      vert.uv = uv;
    } else if (sk.worldPoints && sk.worldPoints[vert.i]) {
      const p = sk.worldPoints[vert.i];
      if (p.isVector3) p.copy(worldPt);
      if (sk.pathSegs) {
        if (vert.i > 0 && sk.pathSegs[vert.i - 1]) sk.pathSegs[vert.i - 1].b = [worldPt.x, worldPt.y, worldPt.z];
        if (sk.pathSegs[vert.i]) sk.pathSegs[vert.i].a = [worldPt.x, worldPt.y, worldPt.z];
      }
    }
    if (api.renderDrawnSketches) api.renderDrawnSketches();
    if (api.rebuildSnapCache) api.rebuildSnapCache();
    refresh();
  }

  function reshapeArc(sk, vert, uv) {
    const api = C();
    const arc = (sk.segments || []).find(s => s.kind === 'arc');
    if (!arc || !Edit()) return;
    const fit = Edit().arcFitPoints(arc);
    let start = fit.start, mid = fit.mid, end = fit.end;
    if (vert.kind === 'arcStart') start = uv;
    else if (vert.kind === 'arcMid') mid = uv;
    else if (vert.kind === 'arcEnd') end = uv;
    else if (vert.kind === 'arcCenter') {
      const du = uv[0] - fit.center[0], dv = uv[1] - fit.center[1];
      arc.center = [uv[0], uv[1]];
      start = [fit.start[0] + du, fit.start[1] + dv];
      end = [fit.end[0] + du, fit.end[1] + dv];
      mid = [fit.mid[0] + du, fit.mid[1] + dv];
    }
    if (vert.kind !== 'arcCenter' && api.computeCircleFrom3Pts) {
      const circ = api.computeCircleFrom3Pts(start, mid, end);
      if (circ) {
        arc.center = circ.center;
        arc.radius = circ.radius;
        arc.start = circ.start;
        arc.sweep = circ.sweep;
      }
    } else if (vert.kind === 'arcCenter') {
      arc.start = Math.atan2(start[1] - arc.center[1], start[0] - arc.center[0]);
      const endA = Math.atan2(end[1] - arc.center[1], end[0] - arc.center[0]);
      arc.sweep = endA - arc.start;
    }
    const line = (sk.segments || []).find(s => s.kind === 'line');
    if (line) {
      const ns = [arc.center[0] + arc.radius * Math.cos(arc.start), arc.center[1] + arc.radius * Math.sin(arc.start)];
      const ne = [arc.center[0] + arc.radius * Math.cos(arc.start + arc.sweep), arc.center[1] + arc.radius * Math.sin(arc.start + arc.sweep)];
      line.a = ne; line.b = ns;
    }
  }

  function hitHandle(e) {
    if (!selected.length) return null;
    const { x, y } = eventScreen(e);
    let best = null, bestD = Pick().VERTEX_TOL_PX + 3;
    for (const sel of selected) {
      const sk = findSketch(sel.id);
      if (!sk || sk.locked) continue;
      const handles = controlPoints(sk);
      for (let hi = 0; hi < handles.length; hi++) {
        const v = handles[hi];
        const s = toScreen(v.pt);
        if (!s) continue;
        const d = Math.hypot(s.x - x, s.y - y);
        if (d < bestD) { bestD = d; best = { sk, vert: v, handleIndex: hi }; }
      }
    }
    return best;
  }

  function snappedWorld(e, sk) {
    const api = C();
    let pt = null;
    if (api.findSnap) {
      const snap = api.findSnap(e, { planeOrigin: sk.planeOrigin, planeNormal: sk.normal });
      if (snap && snap.pos) {
        if (!drag || !drag.startWorld || snap.pos.distanceTo(drag.startWorld) > 0.8) pt = snap.pos.clone();
      }
    }
    return pt || rayOnSketchPlane(e, sk);
  }

  function rayOnSketchPlane(e, sk) {
    const api = C();
    const rect = api.renderer.domElement.getBoundingClientRect();
    const ndc = new api.THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const raycaster = new api.THREE.Raycaster();
    raycaster.setFromCamera(ndc, api.camera);
    const plane = new api.THREE.Plane().setFromNormalAndCoplanarPoint(sk.normal, sk.planeOrigin);
    const out = new api.THREE.Vector3();
    return raycaster.ray.intersectPlane(plane, out) ? out : null;
  }

  function init() {
    const canvas = C().renderer.domElement;
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || C().getActiveTool() !== 'select') return;
      const h = hitHandle(e);
      if (!h) return;
      drag = { sk: h.sk, vert: h.vert, handleIndex: h.handleIndex, pointerId: e.pointerId, startWorld: h.vert.pt.clone(), startX: e.clientX, startY: e.clientY, moved: false, undoPushed: false };
    }, true);
    window.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 4) return;
      if (!drag.undoPushed) { pushUndo(); drag.undoPushed = true; }
      drag.moved = true;
      const pt = snappedWorld(e, drag.sk);
      if (pt) applyVertexDrag(drag.sk, drag.vert, pt);
    }, true);
    window.addEventListener('pointerup', (e) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const wasDrag = drag.moved;
      drag = null;
      if (wasDrag) {
        suppressClick = true;
        if (C().rebuildSnapCache) C().rebuildSnapCache();
        refresh();
      }
    }, true);

    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'z' || e.key.toLowerCase() === 'y')) {
        // Server undo restores sketches and their dimensions together. A local
        // sketch-only undo would bring the rectangle back and leave the dims gone.
        clearSelectionVisuals();
        return;
      }
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (C().getSelectedConstraintId && C().getSelectedConstraintId()) return;
      if (!selected.length) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      deleteSelected();
    }, true);

    window.ChipCADSketchSelect = {
      pickAtEvent,
      handleSelectClick,
      handleHover,
      handleRightClick: (e) => {
        const hit = pickAtEvent(e, { allowFace: true, preferVertex: false });
        if (!hit) return null;
        if (!selected.some(s => s.id === hit.curve.id)) applySelection([{ id: hit.curve.id, mode: 'curve' }], false);
        return { kind: 'curve', partId: hit.curve.sk.targetPartId || null, sketchId: hit.curve.id };
      },
      primarySketch: () => selected.length ? findSketch(selected[0].id) : null,
      runAction: (action) => runCurveAction(action),
      hasSelection: () => selected.length > 0,
      getSelection: () => selected.slice(),
      clear: () => { selected = []; hover = null; refresh(); },
      inspectorHtml,
      bindInspector,
      deleteSelected,
      moveSelected,
      selectionStretches,
      stretchSelected,
      snapshotSelectionSketches,
      restoreSelectionSketches,
      sketchesInBox: (x0, y0, x1, y1) => {
        const box = Pick().normalizeBox(x0, y0, x1, y1);
        return Pick().curvesInBox(sketchRecords(), box, { isVisible: (c) => layerVisible(c.sk) }).map(c => c.id);
      },
      applyBox: (ids, additive) => {
        applySelection((ids || []).map(id => ({ id, mode: 'curve' })), additive, { keepParts: true });
      },
      refresh,
      pruneToLive,
      clearSelectionVisuals,
      layerVisible,
      isDragging: () => !!drag,
      canUndo: () => undoStack.length > 0,
      canRedo: () => redoStack.length > 0,
      undo: undoSketch,
      redo: redoSketch,
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
