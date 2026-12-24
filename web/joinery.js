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
    angle: '1:6', tails: 4, halfPins: true, cnc: false, variant: 'through', spacing: 0,
    previewOk: false, previewErr: '', label: '',
    autoTabs: true, cut: 'blind', depthManual: false, repeat: false, busy: false,
  };
  const LS_KEY = 'chipcad.joinery.params.v1';
  const PERSIST = ['type', 'clearance', 'depth', 'dogbones', 'bit', 'tabs', 'autoTabs', 'cut', 'depthManual', 'repeat', 'angle', 'tails', 'halfPins', 'cnc', 'variant', 'spacing'];
  function loadParams() {
    try {
      const raw = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
      if (raw && typeof raw === 'object') for (const k of PERSIST) if (raw[k] !== undefined) S[k] = raw[k];
    } catch (_) {}
  }
  function saveParams() {
    try { const o = {}; for (const k of PERSIST) o[k] = S[k]; localStorage.setItem(LS_KEY, JSON.stringify(o)); } catch (_) {}
  }
  loadParams();

  // ---------------- seam geometry helpers (axis-aligned panels) ----------------
  function contactAxisOf(h, m) {
    const ov = (i) => overlap(h, m, i);
    for (let i = 0; i < 3; i++) {
      if (Math.abs(ov(i)) <= TOL && [0, 1, 2].every((j) => j === i || ov(j) > TOL)) return i;
    }
    if ([0, 1, 2].every((i) => ov(i) > TOL)) return [0, 1, 2].reduce((a, b) => (ov(b) < ov(a) ? b : a), 0);
    return null;
  }
  function seamInfo() {
    const h = partById(S.host), m = partById(S.mating);
    if (!h || !m) return null;
    const k = S.axis != null ? S.axis : contactAxisOf(h, m);
    if (k == null) return null;
    const others = [0, 1, 2].filter((i) => i !== k);
    const sz = (p, i) => p.bbox_max[i] - p.bbox_min[i];
    const sAx = sz(m, others[0]) >= sz(m, others[1]) ? others[0] : others[1];
    const len = Math.min(h.bbox_max[sAx], m.bbox_max[sAx]) - Math.max(h.bbox_min[sAx], m.bbox_min[sAx]);
    return { k, hostThick: sz(h, k), seamLen: len };
  }
  // Auto: odd tab count >= 3 with tab width near the middle of 38-75 mm (target ~57 mm).
  function autoTabCount(len) {
    if (!(len > 0)) return 3;
    let n = Math.round((len / 57.15 - 1) / 2);
    if (n % 2 === 0) { const up = n + 1, dn = n - 1; n = Math.abs(up - (len / 57.15 - 1) / 2) < Math.abs(dn - (len / 57.15 - 1) / 2) ? up : dn; }
    n = Math.max(3, n);
    while (n > 3 && len / (2 * n + 1) < 12) n -= 2;
    return Math.min(23, n);
  }
  function effectiveTabs() {
    if (!S.autoTabs) return S.tabs;
    const info = seamInfo();
    return info ? autoTabCount(info.seamLen) : 3;
  }
  function isDovetail() { return S.type === 'dovetail' || S.type === 'sliding_dovetail'; }
  function effectiveDepth() {
    const info = seamInfo();
    if (S.type === 'dovetail' && S.variant !== 'half_blind' && info) return info.hostThick;
    if (S.type === 'dovetail' && S.variant === 'half_blind' && !S.depthManual) return S.cnc ? 12.7 : (info ? info.hostThick * 0.66 : 12.7);
    if (S.type === 'sliding_dovetail' && !S.depthManual) return S.cnc ? 12.7 : 9.525;
    if (S.cut === 'through' && info) return info.hostThick;
    if (S.cut === 'blind' && !S.depthManual && info && S.type === 'tab_slot') return info.hostThick / 2;
    return S.depth;
  }
  let pill = null, panel = null, previewGroup = null, downPt = null, suppressUntil = 0, previewSeq = 0;
  const savedMats = new Map();

  const units = () => { try { return C().getUnits() || 'mm'; } catch (_) { return 'mm'; } };
  const unitLbl = () => (units() === 'in' ? 'in' : 'mm');
  const fmtNum = (mm) => String(Number((units() === 'in' ? mm / MM : mm).toFixed(units() === 'in' ? 4 : 3)));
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
      joint_type: S.type === 'sliding_dovetail' ? 'sliding_dovetail' : (S.type === 'dovetail' && S.variant === 'half_blind' ? 'half_blind_dovetail' : S.type),
      host_id: S.host, mating_id: S.mating,
      glue_clearance: S.clearance, depth: effectiveDepth(), dogbones: S.dogbones, bit_diameter: S.bit, tab_count: isDovetail() ? S.tails : effectiveTabs(),
      contact_axis: S.axis,
      variant: S.type === 'sliding_dovetail' ? 'sliding' : S.variant,
      angle: S.angle, tail_count: S.tails, spacing: S.spacing, half_pins: S.halfPins, cnc: S.cnc,
      rough_bit_diameter: 6.35,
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
      + b('dovetail', 'Dovetail', S.type === 'dovetail', 'Interlocking tails and pins: both boards are cut')
      + b('sliding_dovetail', 'Sliding DT', S.type === 'sliding_dovetail', 'Sliding dovetail tongue and matching slot')
      + '<span class="cj-sep"></span>'
      + b('dogbones', 'Dogbones', S.dogbones, 'CNC dogbone corner reliefs sized to the bit diameter')
      + b('repeat', 'Repeat', S.repeat, 'Click-to-Apply: every click on a touching seam immediately cuts the joint with these parameters')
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
      + '<label class="cj-row"><span><b class="cj-h">Host</b> (' + (S.type === 'dovetail' ? 'pin board' : S.type === 'sliding_dovetail' ? 'slot board' : 'groove/slot') + ')</span><select id="cj-host" class="cj-in">' + opts(S.host) + '</select></label>'
      + '<label class="cj-row"><span><b class="cj-m">Mating</b> (' + (S.type === 'dovetail' ? 'tail board' : S.type === 'sliding_dovetail' ? 'tongue board' : 'tongue/tab') + ')</span><select id="cj-mate" class="cj-in">' + opts(S.mating) + '</select></label>'
      + row('Glue Clearance', 'cj-clr', fmtNum(S.clearance))
      + '<div class="cj-row"><span>Slot Depth</span><span class="cj-seg"><button type="button" class="cj-segb' + (S.cut === 'blind' ? ' on' : '') + '" data-act="blind" title="Blind: hidden / non-seeing joint, default half the Host thickness">Blind</button><button type="button" class="cj-segb' + (S.cut === 'through' ? ' on' : '') + '" data-act="through" title="Through: cut all the way through the Host panel">Through</button><button type="button" class="cj-segb' + (S.cut === 'custom' ? ' on' : '') + '" data-act="custom" title="Use the Joint Depth typed below">Custom</button></span></div>'
      + row('Joint Depth', 'cj-depth', fmtNum(effectiveDepth()), S.cut === 'through' ? 'disabled' : '')
      + row('Bit Dia', 'cj-bit', fmtNum(S.bit))
      + (isDovetail() ? dovetailRows() : '<label class="cj-row"><span>Tab Count</span><span class="cj-inwrap cj-tabwrap"><button type="button" class="cj-auto' + (S.autoTabs ? ' on' : '') + '" data-act="auto_tabs" title="Auto: odd tab count with balanced ~1.5-3 inch tabs, equally distributed. Type a count for manual.">Auto</button><input id="cj-tabs" class="cj-in cj-tabin" type="text" inputmode="decimal" min="1" max="24" step="1" value="' + effectiveTabs() + '"/></span></label>')
      + (S.type === 'tab_slot' && seamInfo() ? '<div class="cj-status">Tabs: ' + effectiveTabs() + ' × ' + fmtNum(seamInfo().seamLen / (2 * effectiveTabs() + 1)) + ' ' + unitLbl() + ' · seam ' + fmtNum(seamInfo().seamLen) + ' ' + unitLbl() + (S.autoTabs ? ' · Auto' : ' · Manual') + '</div>' : '')
      + (S.cnc && isDovetail() ? '<div class="cj-status">CNC: rough with 1/4&quot; end mill, finish with 14° dovetail bit (1/2&quot; or 17/32&quot; dia, 1/2&quot; cut). Sockets and inside radii match that bit.</div>' : '')
      + status;
    placePanel();
  }
  function placePanel() {
    // CC-163: dock the Cabinet Joinery popover in the upper-left corner of the 3D viewport
    // (below the top pill row), clear of the model. The shared HUD layout in app.js refines
    // the vertical offset so it never overlaps other upper-left pop-ups.
    if (!panel || !pill) return;
    const vp = document.getElementById('viewport-wrap');
    const vr = vp ? vp.getBoundingClientRect() : { left: 0, top: 0 };
    let top = 12;
    const bar = document.getElementById('cv-mode-bar');
    if (bar) {
      for (const c of bar.children) {
        if (c.classList.contains('hidden') || getComputedStyle(c).display === 'none') continue;
        const cr = c.getBoundingClientRect();
        if (cr.height > 0) top = Math.max(top, cr.bottom - vr.top + 8);
      }
    }
    panel.style.left = Math.round(vr.left + 12) + 'px';
    panel.style.top = Math.round(vr.top + top) + 'px';
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
  }
  function dovetailRows() {
    const ang = (id, label) => '<button type="button" class="cj-segb' + (S.angle === id ? ' on' : '') + '" data-act="ang_' + id + '">' + label + '</button>';
    return (S.type === 'dovetail'
      ? '<div class="cj-row"><span>Variant</span><span class="cj-seg"><button type="button" class="cj-segb' + (S.variant === 'through' ? ' on' : '') + '" data-act="var_through">Through</button><button type="button" class="cj-segb' + (S.variant === 'half_blind' ? ' on' : '') + '" data-act="var_half">Half-blind</button></span></div>'
      : '')
      + '<div class="cj-row"><span>Angle</span><span class="cj-seg">' + ang('1:6', '1:6') + ang('1:8', '1:8') + ang('7', '7°') + ang('9.5', '9.5°') + ang('14', '14°') + '</span></div>'
      + (S.type === 'dovetail' ? '<label class="cj-row"><span>Tail Count</span><span class="cj-inwrap"><input id="cj-tails" class="cj-in" type="text" inputmode="decimal" min="1" max="16" step="1" value="' + S.tails + '"/></span></label>' : '')
      + (S.type === 'dovetail' ? '<label class="cj-row"><span>Spacing</span><span class="cj-inwrap"><input id="cj-spacing" class="cj-in" value="' + (S.spacing > 0 ? fmtNum(S.spacing) : '') + '" placeholder="Auto"/><i>' + unitLbl() + '</i></span></label>' : '')
      + (S.type === 'dovetail' ? '<label class="cj-row"><span>Half-pins at ends</span><input id="cj-halfpins" type="checkbox"' + (S.halfPins ? ' checked' : '') + '/></label>' : '')
      + '<label class="cj-row"><span>CNC-realistic</span><input id="cj-cnc" type="checkbox"' + (S.cnc ? ' checked' : '') + '/></label>'
      + (S.cnc ? '<label class="cj-row"><span>Dovetail bit</span><span class="cj-seg"><button type="button" class="cj-segb' + (Math.abs(S.bit - 12.7) < 0.05 ? ' on' : '') + '" data-act="bit_half">1/2&quot;</button><button type="button" class="cj-segb' + (Math.abs(S.bit - 13.49375) < 0.05 ? ' on' : '') + '" data-act="bit_1732">17/32&quot;</button></span></label>' : '');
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
    if (['dado', 'rabbet', 'tab_slot', 'dovetail', 'sliding_dovetail'].includes(act)) {
      S.type = act;
      if (act === 'dovetail' || act === 'sliding_dovetail') {
        if (S.cnc) { S.angle = '14'; S.bit = 12.7; }
        S.depthManual = false;
      }
      saveParams(); return refreshPreview();
    }
    if (act.indexOf('ang_') === 0) { S.angle = act.slice(4); saveParams(); return refreshPreview(); }
    if (act === 'var_through' || act === 'var_half') { S.variant = act === 'var_half' ? 'half_blind' : 'through'; S.depthManual = false; saveParams(); return refreshPreview(); }
    if (act === 'bit_half') { S.bit = 12.7; saveParams(); return refreshPreview(); }
    if (act === 'bit_1732') { S.bit = 13.49375; saveParams(); return refreshPreview(); }
    if (act === 'repeat') { S.repeat = !S.repeat; saveParams(); syncUi(); return; }
    if (act === 'auto_tabs') { S.autoTabs = !S.autoTabs; if (!S.autoTabs) S.tabs = effectiveTabs() || S.tabs; saveParams(); return refreshPreview(); }
    if (act === 'blind' || act === 'through' || act === 'custom') {
      S.cut = act;
      if (act === 'blind') S.depthManual = false;
      if (act === 'custom') { S.depth = effectiveDepth(); }
      saveParams(); return refreshPreview();
    }
  }
  function onUiChange(e) {
    const el = e.target;
    if (el.id === 'cj-host') { S.host = el.value || null; if (S.host && S.host === S.mating) S.mating = null; S.axis = null; highlight(); return refreshPreview(); }
    if (el.id === 'cj-mate') { S.mating = el.value || null; if (S.mating && S.mating === S.host) S.host = null; S.axis = null; highlight(); return refreshPreview(); }
    if (el.id === 'cj-tabs') { const n = window.ChipCADExpr?.evalNumberOrNaN ? window.ChipCADExpr.evalNumberOrNaN(el.value) : parseInt(el.value, 10); S.tabs = Math.max(1, Math.min(24, Math.round(n) || 3)); S.autoTabs = false; saveParams(); return refreshPreview(); }
    if (el.id === 'cj-tails') { const n = window.ChipCADExpr?.evalNumberOrNaN ? window.ChipCADExpr.evalNumberOrNaN(el.value) : parseInt(el.value, 10); S.tails = Math.max(1, Math.min(16, Math.round(n) || 4)); saveParams(); return refreshPreview(); }
    if (el.id === 'cj-spacing') { const sp = parseLen(el.value); S.spacing = Number.isFinite(sp) && sp > 0 ? sp : 0; saveParams(); return refreshPreview(); }
    if (el.id === 'cj-halfpins') { S.halfPins = !!el.checked; saveParams(); return refreshPreview(); }
    if (el.id === 'cj-cnc') {
      S.cnc = !!el.checked;
      if (S.cnc) { S.angle = '14'; S.bit = 12.7; S.depthManual = false; }
      saveParams(); return refreshPreview();
    }
    const v = parseLen(el.value);
    if (!Number.isFinite(v)) return syncUi();
    if (el.id === 'cj-clr') S.clearance = Math.max(0, v);
    if (el.id === 'cj-depth') { if (v > 0) { S.depth = v; if (S.cut !== 'custom') { S.cut = S.cut === 'through' ? 'custom' : S.cut; } if (S.cut === 'blind') S.depthManual = true; else S.cut = 'custom'; } }
    if (el.id === 'cj-bit') { if (v > 0) S.bit = v; }
    saveParams();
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
      S.open = true;
      syncUi();
      try { C().setHint?.(S.repeat ? 'Joinery Repeat: click each seam to cut it with the same parameters (Ctrl+Z undoes one joint)' : 'Joinery: click the next seam — same parameters are kept'); } catch (_) {}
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
    if (S.repeat && S.host && S.mating) { refreshPreview().then(() => { if (S.previewOk) apply(); }); return; }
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

  // ---------------- viewport right-click Joinery section ----------------
  let lastRight = null;
  function onRightDown(e) {
    if (e.button !== 2) return;
    lastRight = { x: e.clientX, y: e.clientY, hit: pickAt(e), t: performance.now() };
  }
  function chooseFromMenu(type) {
    const lr = lastRight;
    if (!lr || !lr.hit) return;
    ensureUi();
    S.open = true;
    S.type = type;
    saveParams();
    const hit = lr.hit;
    S.host = hit.partId;
    S.mating = findMate(hit.partId, hit.point, hit.normal) || findMate(hit.partId, hit.point, null);
    S.axis = null;
    highlight();
    syncUi();
    refreshPreview();
    try { C().setHint?.('Joinery: ' + (type === 'tab_slot' ? 'Tab & Slot' : type === 'rabbet' ? 'Rabbet' : 'Dado') + ' — adjust parameters, then Apply'); } catch (_) {}
  }
  function decorateMenu(menu) {
    if (!menu || menu.dataset.cjDone || menu.classList.contains('cc75-pp-menu')) return;
    const lr = lastRight;
    if (!lr || !lr.hit || performance.now() - lr.t > 4000) return;
    const kind = menu.dataset.kind;
    if (kind === 'empty') return;
    menu.dataset.cjDone = '1';
    const mate = findMate(lr.hit.partId, lr.hit.point, lr.hit.normal) || findMate(lr.hit.partId, lr.hit.point, null);
    const sep = document.createElement('div'); sep.className = 'cc71-sep';
    const head = document.createElement('div'); head.className = 'cc71-head cj-ctx-head';
    head.textContent = mate ? 'Joinery · ' + (partById(lr.hit.partId)?.name || '') + ' + ' + (partById(mate)?.name || '') : 'Joinery';
    menu.appendChild(sep); menu.appendChild(head);
    for (const [type, label] of [['dado', 'Dado'], ['rabbet', 'Rabbet'], ['tab_slot', 'Tab & Slot'], ['dovetail', 'Dovetail'], ['sliding_dovetail', 'Sliding Dovetail']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.dataset.action = 'joinery_' + type;
      b.dataset.cjJoinery = type;
      if (!mate) { b.disabled = true; b.classList.add('cc71-disabled'); b.title = 'No touching panel at this point'; }
      b.onclick = (e) => {
        e.stopPropagation();
        menu.remove();
        chooseFromMenu(type);
      };
      menu.appendChild(b);
    }
    // keep on screen
    const r = menu.getBoundingClientRect();
    if (r.bottom > window.innerHeight - 4) menu.style.top = Math.max(4, window.innerHeight - r.height - 6) + 'px';
  }
  function watchMenus() {
    new MutationObserver((muts) => {
      for (const mu of muts) for (const n of mu.addedNodes) {
        if (n.nodeType === 1 && n.classList && n.classList.contains('cc71-menu')) decorateMenu(n);
      }
    }).observe(document.body, { childList: true });
  }

  // ---------------- toolbar button ----------------
  function injectButton() {
    const bar = document.getElementById('cad-group-bar') || document.querySelector('.cad-top-ribbon') || document.querySelector('.toolbar');
    if (!bar || document.getElementById('cj-tb-btn')) return;
    const btn = document.createElement('button');
    btn.id = 'cj-tb-btn';
    btn.type = 'button';
    btn.className = 'cad-group-btn cj-tb-btn';
    btn.title = 'Joinery — Click-a-Seam cabinet joinery: Dado, Rabbet, Tab & Slot, and interlocking Dovetails with glue clearance and CNC dogbones';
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
      canvas.addEventListener('pointerdown', onRightDown, true);
      canvas.addEventListener('click', onClickCapture, true);
      canvas.addEventListener('dblclick', onClickCapture, true);
    }
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', placePanel);
    watchMenus();
    // Scene rebuilds (undo, apply, theme) replace meshes; re-apply highlight if still open.
    window.ChipCADJoinery = {
      open, close, swap, apply,
      set: (patch) => { Object.assign(S, patch || {}); highlight(); refreshPreview(); },
      getState: () => JSON.parse(JSON.stringify(S)),
      pick: (partId, point) => onPick({ partId, point: point || null, normal: null }),
      chooseFromMenu, autoTabCount, seamInfo,
    };
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(init, 0));
  else setTimeout(init, 0);
})();
