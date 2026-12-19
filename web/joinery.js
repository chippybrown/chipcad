// ChipCAD Click-a-Seam Cabinet Joinery (web/joinery.js) - CC-95
// Click the seam between two touching panels (or pick Host + Mating), choose Dado / Rabbet / Tab & Slot,
// set Glue Clearance, Joint Depth, CNC Dogbones + Bit Dia, Tab Count, preview live, then Apply.
// Geometry is computed by the Rust backend (POST /api/joinery) with the B-Rep boolean engine and
// recorded as a History step on each affected part.
(function () {
  'use strict';
  const C = () => window.ChipCAD || {};
  const MM = 25.4;
  const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4h7v16H3z" fill="currentColor" fill-opacity="0.15"/><path d="M14 9h7v6h-7z" fill="currentColor" fill-opacity="0.15"/><path d="M10 9h2v6h-2" stroke-dasharray="1.5 1.5"/><path d="M12 6.5v11"/></svg>';

  const S = {
    open: false, type: 'dado', host: null, mating: null, axis: null,
    clearance: 0.254, depth: 6.35, dogbones: true, bit: 6.35, tabs: 3,
    previewOk: false, previewErr: '', label: '',
  };
  let pill = null, panel = null, previewGroup = null, downPt = null, suppressUntil = 0, previewSeq = 0;
  const savedMats = new Map();

  const units = () => { try { return C().getUnits() || 'mm'; } catch (_) { return 'mm'; } };
  const unitLbl = () => (units() === 'in' ? 'in' : 'mm');
  const fmtNum = (mm) => String(Number((units() === 'in' ? mm / MM : mm).toFixed(units() === 'in' ? 4 : 2)));
  function parseLen(str) {
    try { const v = C().parseLenMm(String(str)); if (Number.isFinite(v)) return v; } catch (_) {}
    const n = parseFloat(str);
    return Number.isFinite(n) ? (units() === 'in' ? n * MM : n) : NaN;
  }
  const parts = () => (C().getState()?.parts || []).filter((p) => p.visible !== false && !p.error);
  const partById = (id) => (C().getState()?.parts || []).find((p) => p.id === id) || null;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------------- seam detection ----------------
  const TOL = 0.2;
  function overlap(a, b, i) { return Math.min(a.bbox_max[i], b.bbox_max[i]) - Math.max(a.bbox_min[i], b.bbox_min[i]); }
  function touches(a, b) {
    let bad = 0, good = 0;
    for (let i = 0; i < 3; i++) { const o = overlap(a, b, i); if (o < -TOL) bad++; else if (o > TOL) good++; }
    return bad === 0 && good >= 2;
  }
  function distToBox(p, b) {
    let d = 0;
    for (let i = 0; i < 3; i++) { const v = p[i] < b.bbox_min[i] ? b.bbox_min[i] - p[i] : p[i] > b.bbox_max[i] ? p[i] - b.bbox_max[i] : 0; d += v * v; }
    return Math.sqrt(d);
  }
  function findMate(hostId, point, faceNormal) {
    const h = partById(hostId);
    if (!h) return null;
    let best = null, bestScore = Infinity;
    for (const q of parts()) {
      if (q.id === hostId || !touches(h, q)) continue;
      let score = point ? distToBox(point, q) : 0;
      if (faceNormal && point) {
        // Prefer the neighbour on the side the clicked face looks toward.
        const c = [0, 1, 2].map((i) => (q.bbox_min[i] + q.bbox_max[i]) / 2 - point[i]);
        const d = c[0] * faceNormal[0] + c[1] * faceNormal[1] + c[2] * faceNormal[2];
        if (d < -TOL) score += 1000;
      }
      if (score < bestScore) { bestScore = score; best = q; }
    }
    return best ? best.id : null;
  }

  // ---------------- highlight ----------------
  function clearHighlights() {
    const meshes = C().getPartMeshes?.();
    for (const [id, m] of savedMats) {
      const e = meshes?.get(id);
      if (e && e.mesh) e.mesh.material = m;
    }
    savedMats.clear();
  }
  function highlight() {
    clearHighlights();
    const THREE = C().THREE; const meshes = C().getPartMeshes?.();
    if (!THREE || !meshes || !S.open) return;
    for (const [id, col] of [[S.host, 0x2563eb], [S.mating, 0xf97316]]) {
      if (!id) continue;
      const e = meshes.get(id);
      if (!e || !e.mesh) continue;
      savedMats.set(id, e.mesh.material);
      const m = Array.isArray(e.mesh.material) ? e.mesh.material[0].clone() : e.mesh.material.clone();
      m.color = new THREE.Color(col);
      if (m.emissive) m.emissive = new THREE.Color(col).multiplyScalar(0.25);
      e.mesh.material = m;
    }
  }

  // ---------------- preview ----------------
  function clearPreview() {
    if (previewGroup) {
      C().scene?.remove(previewGroup);
      previewGroup.traverse((o) => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
      previewGroup = null;
    }
  }
  function meshFrom(THREE, md, color, opacity) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(md.positions, 3));
    if (md.normals && md.normals.length === md.positions.length) g.setAttribute('normal', new THREE.Float32BufferAttribute(md.normals, 3));
    else g.computeVertexNormals();
    g.setIndex(md.indices);
    const mat = new THREE.MeshStandardMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    return new THREE.Mesh(g, mat);
  }
  function body() {
    return {
      joint_type: S.type, host_id: S.host, mating_id: S.mating,
      glue_clearance: S.clearance, depth: S.depth, dogbones: S.dogbones, bit_diameter: S.bit, tab_count: S.tabs,
      contact_axis: S.axis,
    };
  }
  async function refreshPreview() {
    const seq = ++previewSeq;
    clearPreview();
    S.previewOk = false; S.previewErr = '';
    syncUi();
    if (!S.open || !S.host || !S.mating) return;
    try {
      const res = await fetch('/api/joinery', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body(), preview: true }) });
      const data = await res.json();
      if (seq !== previewSeq || !S.open) return;
      if (!res.ok) { S.previewErr = data.error || ('Error ' + res.status); syncUi(); return; }
      const THREE = C().THREE;
      previewGroup = new THREE.Group();
      previewGroup.name = 'joinery-preview';
      previewGroup.add(meshFrom(THREE, data.host.mesh, 0x2563eb, 0.55));
      previewGroup.add(meshFrom(THREE, data.mating.mesh, 0xf97316, 0.55));
      // Dogbone relief markers: bright rings at each dogbone cylinder so corners read clearly.
      for (const t of data.host.tools || []) {
        if (t.shape !== 'cyl') continue;
        const ring = new THREE.Mesh(new THREE.TorusGeometry(t.radius, Math.max(0.25, t.radius * 0.12), 8, 32), new THREE.MeshBasicMaterial({ color: 0x16a34a, depthTest: false }));
        const ax = new THREE.Vector3(t.b[0], t.b[1], t.b[2]).normalize();
        ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), ax);
        ring.position.set(t.a[0] + ax.x * t.height / 2, t.a[1] + ax.y * t.height / 2, t.a[2] + ax.z * t.height / 2);
        ring.renderOrder = 999;
        previewGroup.add(ring);
      }
      C().scene.add(previewGroup);
      S.previewOk = true; S.label = data.label || '';
      S.axis = S.axis ?? null;
      syncUi();
    } catch (e) {
      if (seq === previewSeq) { S.previewErr = String(e && e.message || e); syncUi(); }
    }
  }

  // ---------------- UI ----------------
  function ensureUi() {
    const bar = document.getElementById('cv-mode-bar');
    if (!pill) {
      pill = document.createElement('div');
      pill.id = 'cj-pill';
      pill.className = 'cj-pill hidden';
      pill.setAttribute('role', 'toolbar');
      pill.setAttribute('aria-label', 'Joinery');
      for (const ev of ['pointerdown', 'mousedown', 'pointerup', 'wheel', 'dblclick', 'click']) pill.addEventListener(ev, (e) => e.stopPropagation());
      pill.addEventListener('click', onUiClick);
    }
    if (bar && pill.parentElement !== bar) bar.appendChild(pill);
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'cj-panel';
      panel.className = 'cj-panel hidden';
      panel.setAttribute('aria-label', 'Joinery parameters');
      for (const ev of ['pointerdown', 'mousedown', 'pointerup', 'wheel', 'dblclick']) panel.addEventListener(ev, (e) => e.stopPropagation());
      panel.addEventListener('click', onUiClick);
      panel.addEventListener('change', onUiChange);
      panel.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.target.blur?.(); } e.stopPropagation(); });
      document.body.appendChild(panel);
    }
  }

  function renderPill() {
    const b = (act, label, on, title) => '<button type="button" class="cj-btn' + (on ? ' on' : '') + '" data-act="' + act + '" title="' + esc(title || label) + '">' + label + '</button>';
    pill.innerHTML = '<span class="cj-title">' + ICON + 'Joinery</span>'
      + b('dado', 'Dado', S.type === 'dado', 'Groove cut into the Host panel; Mating panel extends into it')
      + b('rabbet', 'Rabbet', S.type === 'rabbet', 'Stepped notch along the edge of the Host panel')
      + b('tab_slot', 'Tab &amp; Slot', S.type === 'tab_slot', 'Interlocking tabs on the Mating panel, slots in the Host panel')
      + '<span class="cj-sep"></span>'
      + b('dogbones', 'Dogbones', S.dogbones, 'CNC dogbone corner reliefs sized to the bit diameter')
      + b('swap', 'Swap', false, 'Swap Host (blue) and Mating (orange)')
      + '<button type="button" class="cj-btn cj-apply" data-act="apply"' + (S.previewOk ? '' : ' disabled') + '>Apply</button>'
      + b('close', '&times;', false, 'Close Joinery (Esc)');
  }

  function renderPanel() {
    const opts = (sel) => '<option value="">— pick —</option>' + parts().map((p) => '<option value="' + esc(p.id) + '"' + (p.id === sel ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('');
    const u = unitLbl();
    const row = (lbl, id, val, extra) => '<label class="cj-row"><span>' + lbl + '</span><span class="cj-inwrap"><input id="' + id + '" class="cj-in" value="' + val + '" ' + (extra || '') + '/><i>' + (extra && extra.includes('number') ? '' : u) + '</i></span></label>';
    const status = S.previewErr ? '<div class="cj-status err">' + esc(S.previewErr) + '</div>'
      : (!S.host || !S.mating) ? '<div class="cj-status">Click the seam between two touching panels, or pick Host + Mating.</div>'
      : S.previewOk ? '<div class="cj-status ok">Preview: ' + esc(S.label) + ' · <b class="cj-h">Host</b> blue · <b class="cj-m">Mating</b> orange</div>'
      : '<div class="cj-status">Computing preview…</div>';
    panel.innerHTML = '<div class="cj-head">Cabinet Joinery <span>Click-a-Seam</span></div>'
      + '<label class="cj-row"><span><b class="cj-h">Host</b> (groove/slot)</span><select id="cj-host" class="cj-in">' + opts(S.host) + '</select></label>'
      + '<label class="cj-row"><span><b class="cj-m">Mating</b> (tongue/tab)</span><select id="cj-mate" class="cj-in">' + opts(S.mating) + '</select></label>'
      + row('Glue Clearance', 'cj-clr', fmtNum(S.clearance))
      + row('Joint Depth', 'cj-depth', fmtNum(S.depth))
      + row('Bit Dia', 'cj-bit', fmtNum(S.bit))
      + row('Tab Count', 'cj-tabs', S.tabs, 'type="number" min="1" max="24" step="1"')
      + status;
    placePanel();
  }
  function placePanel() {
    if (!panel || !pill) return;
    const r = pill.getBoundingClientRect();
    const w = panel.offsetWidth || 250;
    let left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left));
    panel.style.left = left + 'px';
    panel.style.top = (r.bottom + 8) + 'px';
  }
  function syncUi() {
    ensureUi();
    pill.classList.toggle('hidden', !S.open);
    panel.classList.toggle('hidden', !S.open);
    if (!S.open) return;
    renderPill();
    renderPanel();
  }

  function onUiClick(e) {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'close') return close();
    if (act === 'apply') return apply();
    if (act === 'swap') return swap();
    if (act === 'dogbones') { S.dogbones = !S.dogbones; return refreshPreview(); }
    if (['dado', 'rabbet', 'tab_slot'].includes(act)) { S.type = act; return refreshPreview(); }
  }
  function onUiChange(e) {
    const el = e.target;
    if (el.id === 'cj-host') { S.host = el.value || null; if (S.host && S.host === S.mating) S.mating = null; S.axis = null; highlight(); return refreshPreview(); }
    if (el.id === 'cj-mate') { S.mating = el.value || null; if (S.mating && S.mating === S.host) S.host = null; S.axis = null; highlight(); return refreshPreview(); }
    if (el.id === 'cj-tabs') { S.tabs = Math.max(1, Math.min(24, parseInt(el.value, 10) || 3)); return refreshPreview(); }
    const v = parseLen(el.value);
    if (!Number.isFinite(v)) return syncUi();
    if (el.id === 'cj-clr') S.clearance = Math.max(0, v);
    if (el.id === 'cj-depth') { if (v > 0) S.depth = v; }
    if (el.id === 'cj-bit') { if (v > 0) S.bit = v; }
    refreshPreview();
  }

  function swap() {
    const h = S.host; S.host = S.mating; S.mating = h; S.axis = null;
    highlight();
    refreshPreview();
  }

  async function apply() {
    if (!S.host || !S.mating) return;
    try {
      const res = await fetch('/api/joinery', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body(), preview: false }) });
      const data = await res.json();
      if (!res.ok) { S.previewErr = data.error || ('Error ' + res.status); syncUi(); C().showToast?.(S.previewErr, true); return; }
      clearPreview();
      clearHighlights();
      if (data.state) C().applyState?.(data.state);
      C().showToast?.((data.label || 'Joinery') + ' applied — recorded in History (Ctrl+Z to undo)');
      S.host = null; S.mating = null; S.axis = null; S.previewOk = false;
      syncUi();
      try { C().setHint?.('Joinery: click the seam between two touching panels'); } catch (_) {}
    } catch (e) {
      C().showToast?.('Joinery failed: ' + e, true);
    }
  }

  // ---------------- viewport picking ----------------
  function pickAt(e) {
    const THREE = C().THREE, renderer = C().renderer, camera = C().camera;
    if (!THREE || !renderer) return null;
    const rect = renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, camera);
    const meshes = Array.from(C().getPartMeshes?.().values() || []).filter((v) => v.mesh && v.mesh.visible);
    const hits = rc.intersectObjects(meshes.map((v) => v.mesh), false);
    if (!hits.length) return null;
    const hit = hits[0];
    const partId = hit.object.userData.partId;
    const entry = C().getPartMeshes().get(partId);
    let normal = null;
    if (entry && hit.faceIndex != null) {
      const fi = entry.triFaces[hit.faceIndex];
      const f = partById(partId)?.faces?.find((x) => x.index === fi);
      if (f && f.normal) normal = f.normal;
    }
    if (!normal && hit.face) normal = [hit.face.normal.x, hit.face.normal.y, hit.face.normal.z];
    return { partId, point: [hit.point.x, hit.point.y, hit.point.z], normal };
  }

  function onPick(hit) {
    const clicked = hit.partId;
    if (S.host && !S.mating && clicked !== S.host) {
      S.mating = clicked;
    } else if (S.host && S.mating && clicked !== S.host && clicked !== S.mating) {
      S.host = clicked; S.mating = findMate(clicked, hit.point, hit.normal);
    } else {
      // Seam click: the clicked panel is the Host; its touching neighbour is the Mating panel.
      S.host = clicked;
      S.mating = findMate(clicked, hit.point, hit.normal);
      if (!S.mating) {
        // Maybe the neighbour is on the other side of the seam; try without normal preference.
        S.mating = findMate(clicked, hit.point, null);
      }
    }
    S.axis = null;
    if (hit.normal && S.host && S.mating) {
      const n = hit.normal.map(Math.abs);
      const ax = n.indexOf(Math.max(...n));
      if (n[ax] > 0.99) {
        // Use the clicked face normal only if it is the approach direction between the panels.
        const h = partById(S.host), m = partById(S.mating);
        if (h && m) {
          const o = overlap(h, m, ax);
          if (o <= TOL || (o > TOL && [0, 1, 2].every((i) => overlap(h, m, i) > TOL) && o <= Math.min(...[0, 1, 2].map((i) => overlap(h, m, i))) + TOL)) S.axis = ax;
        }
      }
    }
    if (!S.mating) C().showToast?.('No touching panel found next to ' + (partById(clicked)?.name || 'that panel'), true);
    highlight();
    refreshPreview();
  }

  function onPointerDown(e) { if (S.open && e.button === 0) downPt = [e.clientX, e.clientY]; }
  function onPointerUp(e) {
    if (!S.open || e.button !== 0 || !downPt) return;
    const moved = Math.hypot(e.clientX - downPt[0], e.clientY - downPt[1]);
    downPt = null;
    if (moved > 4) return;
    const hit = pickAt(e);
    if (!hit) return;
    e.stopPropagation(); e.stopImmediatePropagation(); e.preventDefault();
    suppressUntil = performance.now() + 400;
    onPick(hit);
  }
  function onClickCapture(e) {
    if (S.open && performance.now() < suppressUntil) { suppressUntil = 0; e.stopPropagation(); e.preventDefault(); }
  }
  function onKey(e) {
    if (!S.open) return;
    if (e.key === 'Escape' && !(e.target instanceof HTMLInputElement)) { close(); }
  }

  function open() {
    ensureUi();
    S.open = true;
    // Pre-fill from a current selection if it touches another panel.
    const sel = C().getSelectedPartId?.();
    if (sel && partById(sel)) {
      const mate = findMate(sel, null, null);
      if (mate) { S.host = sel; S.mating = mate; }
    }
    highlight();
    syncUi();
    refreshPreview();
    try { C().setHint?.('Joinery: click the seam between two touching panels (Host = clicked panel), adjust, then Apply'); } catch (_) {}
  }
  function close() {
    S.open = false;
    clearPreview();
    clearHighlights();
    if (pill) pill.classList.add('hidden');
    if (panel) panel.classList.add('hidden');
    try { C().setHint?.(''); } catch (_) {}
  }

  // ---------------- toolbar button ----------------
  function injectButton() {
    const bar = document.getElementById('cad-group-bar') || document.querySelector('.cad-top-ribbon') || document.querySelector('.toolbar');
    if (!bar || document.getElementById('cj-tb-btn')) return;
    const btn = document.createElement('button');
    btn.id = 'cj-tb-btn';
    btn.type = 'button';
    btn.className = 'cad-group-btn cj-tb-btn';
    btn.title = 'Joinery — Click-a-Seam cabinet joinery: Dado, Rabbet, Tab & Slot with glue clearance and CNC dogbones';
    btn.innerHTML = '<span class="cad-ico">' + ICON + '</span><span class="cad-grp-lbl">Joinery</span>';
    btn.addEventListener('click', (e) => { e.stopPropagation(); if (S.open) close(); else open(); });
    bar.appendChild(btn);
  }

  function init() {
    ensureUi();
    injectButton();
    new MutationObserver(() => { injectButton(); ensureUi(); }).observe(document.body, { childList: true, subtree: true });
    const canvas = C().renderer && C().renderer.domElement;
    if (canvas) {
      canvas.addEventListener('pointerdown', onPointerDown, true);
      window.addEventListener('pointerup', (e) => { if (e.target === canvas) onPointerUp(e); }, true);
      canvas.addEventListener('click', onClickCapture, true);
      canvas.addEventListener('dblclick', onClickCapture, true);
    }
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', placePanel);
    // Scene rebuilds (undo, apply, theme) replace meshes; re-apply highlight if still open.
    window.ChipCADJoinery = {
      open, close, swap, apply,
      set: (patch) => { Object.assign(S, patch || {}); highlight(); refreshPreview(); },
      getState: () => JSON.parse(JSON.stringify(S)),
      pick: (partId, point) => onPick({ partId, point: point || null, normal: null }),
    };
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(init, 0));
  else setTimeout(init, 0);
})();
