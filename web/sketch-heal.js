// ChipCAD Sketch Heal & Check
// Finds open ends, hairline gaps, duplicates, overlaps, and zero-length edges.
// Heal closes gaps under a user tolerance, merges duplicates, and joins collinear pieces.
(function () {
  const DEFAULT_TOL_IN = 0.01;
  const MM_PER_IN = 25.4;

  let overlay = null;
  let hud = null;
  let lastReport = null;
  let undoStack = [];
  let redoStack = [];
  let offerEl = null;

  const C = () => window.ChipCAD;
  const THREE = () => C()?.THREE;

  function units() {
    try { return C().getUnits() === 'in' ? 'in' : 'mm'; } catch (_) { return 'mm'; }
  }
  function defaultTolMm() {
    return DEFAULT_TOL_IN * MM_PER_IN;
  }
  function defaultTolDisplay() {
    return units() === 'in' ? DEFAULT_TOL_IN : Number(defaultTolMm().toFixed(3));
  }
  function unitLabel() {
    return units() === 'in' ? 'in' : 'mm';
  }
  function parseTolMm(raw) {
    const s = String(raw || '').trim();
    if (!s) return defaultTolMm();
    try {
      const parsed = C().parseLenMm?.(s);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    } catch (_) {}
    const n = parseFloat(s);
    if (!Number.isFinite(n) || n <= 0) return defaultTolMm();
    return units() === 'in' ? n * MM_PER_IN : n;
  }

  function vec3(v) {
    const T = THREE();
    if (!v) return new T.Vector3();
    if (v.isVector3) return v.clone();
    if (Array.isArray(v)) return new T.Vector3(v[0] || 0, v[1] || 0, v[2] || 0);
    return new T.Vector3(v.x || 0, v.y || 0, v.z || 0);
  }

  function snapshotSketch(sk) {
    const copy = {
      id: sk.id,
      kind: sk.kind,
      closed: !!sk.closed,
      targetPartId: sk.targetPartId || null,
      planeOrigin: vec3(sk.planeOrigin).toArray(),
      uAxis: vec3(sk.uAxis).toArray(),
      vAxis: vec3(sk.vAxis).toArray(),
      normal: vec3(sk.normal).toArray(),
    };
    if (sk.points) copy.points = sk.points.map((p) => [p[0], p[1]]);
    if (sk.segments) copy.segments = JSON.parse(JSON.stringify(sk.segments));
    if (sk.worldPoints) {
      copy.worldPoints = sk.worldPoints.map((p) => vec3(p).toArray());
    }
    if (sk.pathSegs) copy.pathSegs = JSON.parse(JSON.stringify(sk.pathSegs));
    if (sk.kind === 'rect') {
      copy.uMin = sk.uMin; copy.uMax = sk.uMax; copy.vMin = sk.vMin; copy.vMax = sk.vMax;
    }
    if (sk.kind === 'circle') {
      copy.u = sk.u; copy.v = sk.v; copy.radius = sk.radius;
    }
    if (sk.kind === 'split_ring') {
      copy.outerPoints = (sk.outerPoints || []).map((p) => [p[0], p[1]]);
      copy.innerPoints = (sk.innerPoints || []).map((p) => [p[0], p[1]]);
    }
    return copy;
  }

  function restoreSketch(raw) {
    const T = THREE();
    const sk = {
      id: raw.id,
      kind: raw.kind,
      closed: !!raw.closed,
      targetPartId: raw.targetPartId || null,
      planeOrigin: new T.Vector3().fromArray(raw.planeOrigin || [0, 0, 0]),
      uAxis: new T.Vector3().fromArray(raw.uAxis || [1, 0, 0]),
      vAxis: new T.Vector3().fromArray(raw.vAxis || [0, 1, 0]),
      normal: new T.Vector3().fromArray(raw.normal || [0, 0, 1]),
    };
    if (raw.points) sk.points = raw.points.map((p) => [p[0], p[1]]);
    if (raw.segments) sk.segments = raw.segments;
    if (raw.worldPoints) sk.worldPoints = raw.worldPoints.map((p) => new T.Vector3().fromArray(p));
    if (raw.pathSegs) sk.pathSegs = raw.pathSegs;
    if (raw.kind === 'rect') {
      sk.uMin = raw.uMin; sk.uMax = raw.uMax; sk.vMin = raw.vMin; sk.vMax = raw.vMax;
    }
    if (raw.kind === 'circle') {
      sk.u = raw.u; sk.v = raw.v; sk.radius = raw.radius;
    }
    if (raw.kind === 'split_ring') {
      sk.outerPoints = raw.outerPoints || [];
      sk.innerPoints = raw.innerPoints || [];
    }
    return sk;
  }

  function snapshotAll() {
    const list = C().getDrawnSketches?.() || [];
    return list.map(snapshotSketch);
  }

  function applySnapshot(snap) {
    const restored = (snap || []).map(restoreSketch);
    C().replaceDrawnSketches?.(restored);
  }

  function worldToUv(sk, p) {
    const origin = vec3(sk.planeOrigin);
    const uAxis = vec3(sk.uAxis);
    const vAxis = vec3(sk.vAxis);
    const d = vec3(p).sub(origin);
    return [d.dot(uAxis), d.dot(vAxis)];
  }

  function uvToWorldArr(sk, u, v, lift) {
    const p = vec3(sk.planeOrigin)
      .addScaledVector(vec3(sk.uAxis), u)
      .addScaledVector(vec3(sk.vAxis), v)
      .addScaledVector(vec3(sk.normal), lift || 0);
    return [p.x, p.y, p.z];
  }

  function outlineUv(sk) {
    if (!sk) return [];
    if (sk.kind === 'polyline' && Array.isArray(sk.points) && sk.points.length) {
      return sk.points.map((p) => [p[0], p[1]]);
    }
    if ((!sk.closed || sk.kind === 'polyline' || sk.kind === 'spline') && Array.isArray(sk.worldPoints) && sk.worldPoints.length) {
      return sk.worldPoints.map((p) => worldToUv(sk, p));
    }
    try {
      const sampled = C().sampleSketchOutlineUV?.(sk);
      if (sampled && sampled.length) return sampled.map((p) => [p[0], p[1]]);
    } catch (_) {}
    if (Array.isArray(sk.points)) return sk.points.map((p) => [p[0], p[1]]);
    return [];
  }

  function planeKey(sk) {
    const o = vec3(sk.planeOrigin);
    const n = vec3(sk.normal);
    return [o.x, o.y, o.z, n.x, n.y, n.z].map((v) => v.toFixed(4)).join(',');
  }

  function collectPlanes() {
    const sketches = C().getDrawnSketches?.() || [];
    const groups = new Map();
    for (const sk of sketches) {
      const key = planeKey(sk);
      if (!groups.has(key)) groups.set(key, { plane: sk, sketches: [] });
      groups.get(key).sketches.push(sk);
    }
    return [...groups.values()];
  }

  function segmentsFromSketches(sketches) {
    const segs = [];
    for (const sk of sketches) {
      const pts = outlineUv(sk);
      if (pts.length < 2) {
        if (pts.length === 1) segs.push({ a: pts[0], b: pts[0] });
        continue;
      }
      for (let i = 0; i < pts.length - 1; i++) {
        segs.push({ a: pts[i], b: pts[i + 1] });
      }
      if (sk.closed && pts.length >= 3) {
        const a = pts[pts.length - 1];
        const b = pts[0];
        if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-6) {
          segs.push({ a, b });
        }
      }
    }
    return segs;
  }

  async function api(path, body) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('Request failed: ' + path));
    return data;
  }

  function ensureOverlay() {
    const T = THREE();
    if (!T || !C()?.scene) return null;
    if (!overlay) {
      overlay = new T.Group();
      overlay.name = 'sketch-heal-overlay';
      C().scene.add(overlay);
    }
    return overlay;
  }

  function clearOverlay() {
    if (!overlay) return;
    while (overlay.children.length) {
      const ch = overlay.children[0];
      overlay.remove(ch);
      ch.geometry?.dispose?.();
      if (Array.isArray(ch.material)) ch.material.forEach((m) => m.dispose?.());
      else ch.material?.dispose?.();
    }
  }

  function shadeLoop(plane, loopUv) {
    const T = THREE();
    if (!loopUv || loopUv.length < 3) return;
    const shape = new T.Shape();
    shape.moveTo(loopUv[0][0], loopUv[0][1]);
    for (let i = 1; i < loopUv.length; i++) shape.lineTo(loopUv[i][0], loopUv[i][1]);
    shape.closePath();
    const geom = new T.ShapeGeometry(shape);
    const mesh = new T.Mesh(
      geom,
      new T.MeshBasicMaterial({
        color: 0x34d399,
        transparent: true,
        opacity: 0.18,
        side: T.DoubleSide,
        depthWrite: false,
      })
    );
    const origin = vec3(plane.planeOrigin);
    const uAxis = vec3(plane.uAxis);
    const vAxis = vec3(plane.vAxis);
    const n = vec3(plane.normal);
    const basis = new T.Matrix4().makeBasis(uAxis, vAxis, n);
    mesh.quaternion.setFromRotationMatrix(basis);
    mesh.position.copy(origin).addScaledVector(n, 0.08);
    mesh.renderOrder = 880;
    overlay.add(mesh);
  }

  function markDot(plane, uv) {
    const T = THREE();
    const mesh = new T.Mesh(
      new T.SphereGeometry(0.55, 12, 12),
      new T.MeshBasicMaterial({ color: 0xef4444, depthTest: false })
    );
    const w = uvToWorldArr(plane, uv[0], uv[1], 0.22);
    mesh.position.set(w[0], w[1], w[2]);
    mesh.renderOrder = 990;
    overlay.add(mesh);
  }

  function drawReport(groups, reports) {
    if (!ensureOverlay()) return;
    clearOverlay();
    groups.forEach((g, idx) => {
      const report = reports[idx];
      if (!report) return;
      for (const loop of report.closed_regions || []) shadeLoop(g.plane, loop);
      const seen = new Set();
      for (const issue of report.issues || []) {
        for (const pt of issue.points || []) {
          const key = pt[0].toFixed(4) + ',' + pt[1].toFixed(4);
          if (seen.has(key)) continue;
          seen.add(key);
          markDot(g.plane, pt);
        }
      }
    });
    try { C().renderer?.render?.(C().scene, C().camera); } catch (_) {}
  }

  function currentTolMm() {
    const input = document.getElementById('sh-tol');
    return parseTolMm(input ? input.value : defaultTolDisplay());
  }

  function setSummary(text, isErr) {
    const el = document.getElementById('sh-summary');
    if (!el) return;
    el.textContent = text || '';
    el.style.color = isErr ? '#b91c1c' : '';
  }

  function issueLine(report) {
    if (!report) return 'No sketches to check.';
    if (!report.problem_count) {
      const n = (report.closed_regions || []).length;
      return n
        ? ('No problems found. ' + n + ' closed region' + (n === 1 ? '' : 's') + ' shaded for Push/Pull.')
        : 'No problems found.';
    }
    const bits = [];
    if (report.open_endpoints) bits.push(report.open_endpoints + ' open endpoint' + (report.open_endpoints === 1 ? '' : 's'));
    if (report.hairline_gaps) bits.push(report.hairline_gaps + ' hairline gap' + (report.hairline_gaps === 1 ? '' : 's'));
    if (report.duplicates) bits.push(report.duplicates + ' duplicate' + (report.duplicates === 1 ? '' : 's'));
    if (report.overlaps) bits.push(report.overlaps + ' overlap' + (report.overlaps === 1 ? '' : 's'));
    if (report.zero_length) bits.push(report.zero_length + ' zero-length edge' + (report.zero_length === 1 ? '' : 's'));
    return bits.join(', ');
  }

  async function runCheck() {
    const groups = collectPlanes();
    if (!groups.length) {
      lastReport = { problem_count: 0, closed_regions: [], issues: [] };
      clearOverlay();
      setSummary('Draw or import a sketch first.', true);
      C()?.showToast?.('Draw or import a sketch first', true);
      return lastReport;
    }
    const tol = currentTolMm();
    const reports = [];
    let merged = {
      issues: [],
      closed_regions: [],
      open_endpoints: 0,
      hairline_gaps: 0,
      duplicates: 0,
      overlaps: 0,
      zero_length: 0,
      problem_count: 0,
    };
    for (const g of groups) {
      const segs = segmentsFromSketches(g.sketches);
      const report = await api('/api/sketch/check', { segments: segs, tolerance_mm: tol });
      reports.push(report);
      merged.issues.push(...(report.issues || []));
      merged.closed_regions.push(...(report.closed_regions || []));
      merged.open_endpoints += report.open_endpoints || 0;
      merged.hairline_gaps += report.hairline_gaps || 0;
      merged.duplicates += report.duplicates || 0;
      merged.overlaps += report.overlaps || 0;
      merged.zero_length += report.zero_length || 0;
      merged.problem_count += report.problem_count || 0;
    }
    lastReport = merged;
    drawReport(groups, reports);
    setSummary(issueLine(merged));
    C()?.setHint?.('Heal & Check: red dots mark problems; shaded regions are closed and ready for Push/Pull.');
    return merged;
  }

  function sketchesFromHeal(plane, healed) {
    const T = THREE();
    const out = [];
    let n = 1;
    for (const sk of healed.sketches || []) {
      const pts = (sk.points || []).map((p) => [p[0], p[1]]);
      if (pts.length < 2) continue;
      const origin = vec3(plane.planeOrigin);
      const uAxis = vec3(plane.uAxis);
      const vAxis = vec3(plane.vAxis);
      const normal = vec3(plane.normal);
      if (sk.closed && pts.length >= 3) {
        out.push({
          id: 'sk_heal_' + Date.now() + '_' + n++,
          kind: 'polygon',
          closed: true,
          planeOrigin: origin.clone(),
          uAxis: uAxis.clone(),
          vAxis: vAxis.clone(),
          normal: normal.clone(),
          targetPartId: plane.targetPartId || null,
          points: pts,
        });
      } else {
        const worldPoints = pts.map(([u, v]) => {
          const p = origin.clone().addScaledVector(uAxis, u).addScaledVector(vAxis, v);
          return new T.Vector3(p.x, p.y, p.z);
        });
        const pathSegs = [];
        for (let i = 0; i < worldPoints.length - 1; i++) {
          const a = worldPoints[i], b = worldPoints[i + 1];
          pathSegs.push({ kind: 'line', a: [a.x, a.y, a.z], b: [b.x, b.y, b.z] });
        }
        out.push({
          id: 'sk_heal_' + Date.now() + '_' + n++,
          kind: 'polyline',
          closed: false,
          planeOrigin: origin.clone(),
          uAxis: uAxis.clone(),
          vAxis: vAxis.clone(),
          normal: normal.clone(),
          points: pts,
          worldPoints,
          pathSegs,
        });
      }
    }
    return out;
  }

  async function runHeal() {
    const groups = collectPlanes();
    if (!groups.length) {
      setSummary('Draw or import a sketch first.', true);
      C()?.showToast?.('Draw or import a sketch first', true);
      return null;
    }
    const before = snapshotAll();
    const tol = currentTolMm();
    const kept = [];
    const summaries = [];
    let closedGaps = 0, removedDups = 0, joined = 0, zeros = 0;
    const healedIds = new Set(groups.flatMap((g) => g.sketches.map((s) => s.id)));
    const all = C().getDrawnSketches?.() || [];
    for (const sk of all) {
      if (!healedIds.has(sk.id)) kept.push(sk);
    }
    for (const g of groups) {
      const segs = segmentsFromSketches(g.sketches);
      const healed = await api('/api/sketch/heal', { segments: segs, tolerance_mm: tol });
      closedGaps += healed.closed_gaps || 0;
      removedDups += healed.removed_duplicates || 0;
      joined += healed.joined_collinear || 0;
      zeros += healed.removed_zero_length || 0;
      if (healed.summary) summaries.push(healed.summary);
      kept.push(...sketchesFromHeal(g.plane, healed));
    }
    undoStack.push(before);
    redoStack = [];
    C().replaceDrawnSketches?.(kept);
    const summary = summaries[0] && groups.length === 1
      ? summaries[0]
      : buildSummary(closedGaps, removedDups, joined, zeros);
    setSummary(summary);
    C()?.showToast?.(summary);
    C()?.setHint?.(summary + ' — Ctrl+Z undoes Heal as one step.');
    await runCheck();
    setSummary(summary);
    syncUndoButtons();
    return summary;
  }

  function buildSummary(closedGaps, removedDups, joined, zeros) {
    const parts = [];
    if (closedGaps) parts.push('Closed ' + closedGaps + ' gap' + (closedGaps === 1 ? '' : 's'));
    if (removedDups) parts.push((parts.length ? 'removed ' : 'Removed ') + removedDups + ' duplicate' + (removedDups === 1 ? '' : 's'));
    if (joined) parts.push((parts.length ? 'joined ' : 'Joined ') + joined + ' collinear piece' + (joined === 1 ? '' : 's'));
    if (zeros) parts.push((parts.length ? 'removed ' : 'Removed ') + zeros + ' zero-length edge' + (zeros === 1 ? '' : 's'));
    return parts.length ? parts.join(', ') : 'Nothing to heal';
  }

  function syncUndoButtons() {
    const fmUndo = document.getElementById('fm-undo');
    const fmRedo = document.getElementById('fm-redo');
    const st = C()?.getState?.();
    if (fmUndo) {
      const can = !!(st?.can_undo || undoStack.length);
      fmUndo.disabled = !can;
      fmUndo.classList.toggle('fm-disabled', !can);
    }
    if (fmRedo) {
      const can = !!(st?.can_redo || redoStack.length);
      fmRedo.disabled = !can;
      fmRedo.classList.toggle('fm-disabled', !can);
    }
  }

  function refreshOverlayIfOpen() {
    if (hud && !hud.classList.contains('hidden')) {
      runCheck().catch(() => {});
    } else {
      clearOverlay();
    }
  }

  function undo() {
    if (!undoStack.length) return false;
    redoStack.push(snapshotAll());
    applySnapshot(undoStack.pop());
    C()?.showToast?.('Undid Heal');
    syncUndoButtons();
    refreshOverlayIfOpen();
    return true;
  }

  function redo() {
    if (!redoStack.length) return false;
    undoStack.push(snapshotAll());
    applySnapshot(redoStack.pop());
    C()?.showToast?.('Redid Heal');
    syncUndoButtons();
    refreshOverlayIfOpen();
    return true;
  }

  function ensureHud() {
    if (hud) return hud;
    const wrap = document.getElementById('viewport-wrap') || document.body;
    hud = document.createElement('div');
    hud.id = 'hud-sketch-heal';
    hud.className = 'float-hud hidden';
    hud.innerHTML = `
      <div class="hud-title"><span>Heal &amp; Check</span>
        <button type="button" class="hud-close" id="sh-close" title="Close">×</button>
      </div>
      <div class="v-muted">Red dots mark open ends, hairline gaps, duplicates, overlaps, and zero-length edges. Light shading shows regions that are truly closed for Push/Pull.</div>
      <div class="hud-row">
        <label class="hud-label" for="sh-tol">Gap tolerance</label>
        <input id="sh-tol" class="v-in" type="text" />
        <span class="hud-label" id="sh-unit"></span>
      </div>
      <div class="hud-row">
        <button type="button" id="sh-check" class="tb-btn" style="flex:1">Check</button>
        <button type="button" id="sh-heal" class="tb-btn primary" style="flex:1">Heal</button>
      </div>
      <div id="sh-summary" class="v-muted"></div>
    `;
    wrap.appendChild(hud);
    hud.querySelector('#sh-close').onclick = () => closeHud();
    hud.querySelector('#sh-check').onclick = () => runCheck().catch((e) => setSummary(String(e.message || e), true));
    hud.querySelector('#sh-heal').onclick = () => runHeal().catch((e) => setSummary(String(e.message || e), true));
    return hud;
  }

  function openHud() {
    ensureHud();
    const tol = document.getElementById('sh-tol');
    const unit = document.getElementById('sh-unit');
    if (tol && !tol.value) tol.value = String(defaultTolDisplay());
    if (unit) unit.textContent = unitLabel();
    hud.classList.remove('hidden');
    C()?.setHint?.('Heal & Check: Check marks problems; Heal closes gaps under the tolerance.');
    runCheck().catch(() => {});
  }

  function closeHud() {
    hud?.classList.add('hidden');
    clearOverlay();
    hideOffer();
  }

  function hideOffer() {
    offerEl?.classList.add('hidden');
  }

  function ensureOffer() {
    if (offerEl) return offerEl;
    offerEl = document.createElement('div');
    offerEl.id = 'sketch-heal-offer';
    offerEl.className = 'float-hud hidden';
    offerEl.style.top = 'auto';
    offerEl.style.bottom = '18px';
    offerEl.innerHTML = `
      <div class="hud-title"><span>Imported sketch needs Heal</span>
        <button type="button" class="hud-close" id="sh-offer-close" title="Close">×</button>
      </div>
      <div id="sh-offer-msg" class="v-muted"></div>
      <div class="hud-row">
        <button type="button" id="sh-offer-check" class="tb-btn" style="flex:1">Show problems</button>
        <button type="button" id="sh-offer-heal" class="tb-btn primary" style="flex:1">Heal now</button>
      </div>
    `;
    (document.getElementById('viewport-wrap') || document.body).appendChild(offerEl);
    offerEl.querySelector('#sh-offer-close').onclick = hideOffer;
    offerEl.querySelector('#sh-offer-check').onclick = () => {
      hideOffer();
      C()?.setTool?.('sketch_heal');
    };
    offerEl.querySelector('#sh-offer-heal').onclick = () => {
      hideOffer();
      openHud();
      runHeal().catch((e) => setSummary(String(e.message || e), true));
    };
    return offerEl;
  }

  async function afterImport() {
    try {
      const report = await runCheck();
      if (report && report.problem_count > 0) {
        ensureOffer();
        const msg = document.getElementById('sh-offer-msg');
        if (msg) msg.textContent = issueLine(report) + '. Heal can close gaps under ' + defaultTolDisplay() + ' ' + unitLabel() + '.';
        offerEl.classList.remove('hidden');
        C()?.showToast?.('Imported sketch has gaps or duplicates — Heal is available');
      }
    } catch (e) {
      console.warn('Sketch Check after import failed', e);
    }
  }

  function addImportedSketch(sk, faceCtx) {
    if (!C()) return;
    const ctx = faceCtx || null;
    if (sk.kind === 'circle' && sk.center && sk.radius) {
      const pts = [];
      for (let i = 0; i < 36; i++) {
        const a = (i / 36) * Math.PI * 2;
        pts.push([sk.center[0] + sk.radius * Math.cos(a), sk.center[1] + sk.radius * Math.sin(a)]);
      }
      if (C().addClosedPolygonSketch) C().addClosedPolygonSketch(pts, ctx);
      else C().addPolygonSketch(pts, ctx);
      return;
    }
    const pts = sk.points || [];
    if (sk.closed && pts.length >= 3) {
      if (C().addClosedPolygonSketch) C().addClosedPolygonSketch(pts, ctx);
      else C().addPolygonSketch(pts, ctx);
      return;
    }
    if (pts.length >= 2) {
      C().addOpenPolylineSketch?.(pts, ctx);
    }
  }

  window.ChipCADSketchHeal = {
    open: openHud,
    close: closeHud,
    check: runCheck,
    heal: runHeal,
    afterImport,
    addImportedSketch,
    undo,
    redo,
    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
    syncUndoButtons,
  };

  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey && undoStack.length) {
      e.preventDefault();
      e.stopImmediatePropagation();
      undo();
    } else if ((k === 'y' || (k === 'z' && e.shiftKey)) && redoStack.length) {
      e.preventDefault();
      e.stopImmediatePropagation();
      redo();
    }
  }, true);
})();
