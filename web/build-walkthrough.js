// CC-143: "Watch It Build" walkthrough player.
// Walks the whole model in build order (the top-to-bottom Parts tree order): every Part, and for each
// Part every History step (Step 1 base -> last step), then on to the next Part. Focus Mode hides
// not-yet-built parts and ghosts already-built parts so the model assembles from scratch.
// Self-contained: talks to the app only through window.ChipCAD / ChipCADHistory / ChipCADHistoryHighlight
// and the Parts tree DOM, so it never modifies the project (history previews are non-destructive).
(function () {
  'use strict';
  if (window.ChipCADWalkthrough) return;

  const C = () => window.ChipCAD;
  const H = () => window.ChipCADHistory;
  const HL = () => window.ChipCADHistoryHighlight;
  const PLAY_MS = 1800;
  const GHOST_OPACITY = 0.22;

  let active = false;
  let seq = [];            // [{ partId, partName, group, n, total, label }]
  let parts = [];          // [{ id, name, group }] in build order
  let idx = 0;
  let playing = false;
  let playTimer = null;
  let focusMode = 'ghost'; // 'ghost' | 'isolate' | 'off'
  let saved = null;        // state to restore on exit
  let token = 0;           // cancels stale async step applications
  let applying = false;
  let bar = null;
  let btn = null;
  const orig = new Map();  // material/edge -> original props

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const state = () => C()?.getState?.();
  const meshes = () => C()?.getPartMeshes?.() || new Map();

  // ---------------- build order = top-to-bottom Parts tree order ----------------
  function buildOrder() {
    const st = state();
    const all = (st && Array.isArray(st.parts)) ? st.parts : [];
    const out = [];
    let H1 = null;
    try { H1 = C().getHierarchy(); } catch (_) { H1 = null; }
    if (H1 && H1.hier && Array.isArray(H1.hier.assemblies)) {
      const hier = H1.hier;
      const parents = hier.parents || {};
      const byId = new Map(all.map(p => [p.id, p]));
      const asmName = (key) => { const a = hier.assemblies.find(x => 'a:' + x.id === key); return a ? a.name : ''; };
      const seen = new Set();
      const walk = (key, group) => {
        const kids = [];
        for (const a of hier.assemblies) if ((parents['a:' + a.id] || null) === key) kids.push('a:' + a.id);
        for (const p of all) if ((parents['p:' + p.id] || null) === key) kids.push('p:' + p.id);
        for (const c of kids) {
          if (seen.has(c)) continue;
          seen.add(c);
          if (c.startsWith('a:')) walk(c, asmName(c));
          else { const p = byId.get(c.slice(2)); if (p) out.push({ id: p.id, name: p.name, group: group || '' }); }
        }
      };
      walk(null, '');
    }
    // Any part not reached through the tree keeps its project order at the end.
    const got = new Set(out.map(p => p.id));
    for (const p of all) if (!got.has(p.id)) out.push({ id: p.id, name: p.name, group: '' });
    return out;
  }

  function stepLabel(part, n) {
    try {
      if (n === 1) return (H()?.baseLabel ? H().baseLabel(part) : '') || 'Base';
      const st = part.steps?.[n - 2];
      return (st && H()?.stepLabel) ? H().stepLabel(st) : ('Step ' + n);
    } catch (_) { return 'Step ' + n; }
  }

  function buildSequence() {
    const st = state();
    parts = buildOrder();
    seq = [];
    for (const p of parts) {
      const part = st.parts.find(q => q.id === p.id);
      if (!part) continue;
      const total = 1 + (part.steps?.length || 0);
      for (let n = 1; n <= total; n++) {
        seq.push({ partId: p.id, partName: p.name, group: p.group, n, total, label: stepLabel(part, n) });
      }
    }
  }

  // ---------------- selection through the Parts tree (no private app state) ----------------
  function expandAncestors(partId) {
    let H1; try { H1 = C().getHierarchy(); } catch (_) { return; }
    if (!H1) return;
    let key = H1.hierParent('p:' + partId);
    let guard = 0;
    const chain = [];
    while (key && guard++ < 50) { chain.unshift(key); key = H1.hierParent(key); }
    for (const k of chain) {
      if (H1.hier.collapsed && H1.hier.collapsed[k]) {
        const row = document.querySelector('#parts-list .part-row.asm-row[data-key="' + CSS.escape(k) + '"]');
        const chev = row && row.querySelector('.hier-chev');
        if (chev) chev.click();
      }
    }
  }

  function selectPart(partId) {
    if (C().getSelectedPartId() === partId) {
      const row = document.querySelector('#parts-list .part-row[data-part-id="' + CSS.escape(partId) + '"]');
      if (row && row.classList.contains('selected')) return true;
    }
    expandAncestors(partId);
    const row = document.querySelector('#parts-list .part-row[data-part-id="' + CSS.escape(partId) + '"]');
    if (!row) return false;
    row.click();
    return C().getSelectedPartId() === partId;
  }

  // ---------------- Focus Mode visuals (client-side only; rebuilt meshes are re-styled) ----------------
  function remember(m, keys) {
    if (!m || orig.has(m)) return;
    const o = {};
    for (const k of keys) o[k] = m[k];
    orig.set(m, o);
  }
  function restoreAll() {
    for (const [m, o] of orig) { for (const k of Object.keys(o)) m[k] = o[k]; }
    orig.clear();
    for (const [, e] of meshes()) {
      if (e.mesh) e.mesh.visible = true;
      if (e.edges) e.edges.visible = true;
    }
  }
  function styleGhost(entry) {
    const mesh = entry.mesh;
    if (!mesh) return;
    mesh.visible = true;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      if (!m) continue;
      remember(m, ['transparent', 'opacity', 'depthWrite']);
      m.transparent = true;
      m.opacity = GHOST_OPACITY;
      m.depthWrite = false;
    }
    if (entry.edges) {
      remember(entry.edges, ['visible']);
      remember(entry.edges.material, ['transparent', 'opacity']);
      entry.edges.material.transparent = true;
      entry.edges.material.opacity = 0.08;
    }
  }
  function styleHide(entry) {
    if (entry.mesh) { remember(entry.mesh, ['visible']); entry.mesh.visible = false; }
    if (entry.edges) { remember(entry.edges, ['visible']); entry.edges.visible = false; }
  }
  function styleSolid(entry) {
    if (entry.mesh) {
      const mats = Array.isArray(entry.mesh.material) ? entry.mesh.material : [entry.mesh.material];
      for (const m of mats) { const o = orig.get(m); if (o) { for (const k of Object.keys(o)) m[k] = o[k]; } }
      const o = orig.get(entry.mesh); entry.mesh.visible = o ? o.visible : true;
    }
    if (entry.edges) {
      const o = orig.get(entry.edges); entry.edges.visible = o ? o.visible : entry.edges.visible;
      const om = orig.get(entry.edges.material); if (om) { for (const k of Object.keys(om)) entry.edges.material[k] = om[k]; }
    }
  }

  function applyVisuals() {
    if (!active || !seq.length) return;
    const cur = seq[idx];
    const order = new Map(parts.map((p, i) => [p.id, i]));
    const curOrder = order.get(cur.partId);
    const st = state();
    for (const [id, entry] of meshes()) {
      const p = st?.parts?.find(q => q.id === id);
      if (p && p.visible === false) continue; // respect parts the user hid
      const o = order.has(id) ? order.get(id) : Infinity;
      if (focusMode === 'off') { styleSolid(entry); continue; }
      if (id === cur.partId) styleSolid(entry);
      else if (o > curOrder) styleHide(entry);
      else if (focusMode === 'isolate') styleHide(entry);
      else styleGhost(entry);
    }
  }

  // Keep styling applied if the app rebuilds the scene underneath us (selection, previews, resizes).
  let rafOn = false;
  function tick() {
    if (!active) { rafOn = false; return; }
    if (!applying) { try { applyVisuals(); } catch (_) {} }
    requestAnimationFrame(tick);
  }

  // ---------------- stepping ----------------
  async function waitFor(fn, ms) {
    const t0 = performance.now();
    while (performance.now() - t0 < ms) {
      if (fn()) return true;
      await new Promise(r => setTimeout(r, 30));
    }
    return fn();
  }

  async function applyStep() {
    if (!active || !seq.length) return;
    const my = ++token;
    const s = seq[idx];
    applying = true;
    try {
      selectPart(s.partId);
      await waitFor(() => C().getSelectedPartId() === s.partId, 600);
      if (my !== token) return;
      const hist = H();
      if (hist && hist.setIndex) {
        try {
          const r = hist.setIndex(s.n);
          if (r && typeof r.then === 'function') await r;
        } catch (_) {}
      }
      if (s.n < s.total) {
        await waitFor(() => { const rb = H()?.getRollback?.(); return rb && rb.partId === s.partId && rb.index === s.n && rb.hasPreview; }, 4000);
      }
      if (my !== token) return;
      // Builder's-eye fly-to of this exact operation.
      try { HL()?.show?.(s.partId, s.n); } catch (_) {}
    } finally {
      if (my === token) applying = false;
    }
    applyVisuals();
    renderBar();
    scrollTreeTo(s.partId);
  }

  function scrollTreeTo(partId) {
    const row = document.querySelector('#parts-list .part-row[data-part-id="' + CSS.escape(partId) + '"]');
    if (row && row.scrollIntoView) { try { row.scrollIntoView({ block: 'nearest' }); } catch (_) {} }
  }

  function goTo(i) {
    if (!active || !seq.length) return;
    idx = Math.max(0, Math.min(seq.length - 1, i));
    renderBar();
    applyStep();
  }
  function next() { if (idx >= seq.length - 1) { pause(); return; } goTo(idx + 1); }
  function prev() { goTo(idx - 1); }

  function play() {
    if (!active) return;
    if (idx >= seq.length - 1) idx = -1;
    playing = true;
    renderBar();
    clearTimeout(playTimer);
    const loop = () => {
      if (!playing || !active) return;
      if (idx >= seq.length - 1) { pause(); return; }
      goTo(idx + 1);
      playTimer = setTimeout(loop, PLAY_MS);
    };
    playTimer = setTimeout(loop, idx < 0 ? 50 : PLAY_MS);
  }
  function pause() {
    playing = false;
    clearTimeout(playTimer);
    renderBar();
  }
  function togglePlay() { playing ? pause() : play(); }

  function cycleFocus() {
    focusMode = focusMode === 'ghost' ? 'isolate' : focusMode === 'isolate' ? 'off' : 'ghost';
    applyVisuals();
    renderBar();
  }

  // ---------------- mouse-wheel scrubbing ----------------
  let wheelLockUntil = 0;
  let wheelAccum = 0;
  function wheelScrub(e) {
    if (!active) return;
    e.preventDefault();
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
    const now = performance.now();
    let d = e.deltaY;
    if (e.deltaMode === 1) d *= 33;
    if (wheelAccum !== 0 && Math.sign(wheelAccum) !== Math.sign(d)) wheelAccum = 0;
    wheelAccum += d;
    if (now < wheelLockUntil) { wheelLockUntil = now + 120; return; } // ~120 ms quiet-time debounce: one wheel click/burst = one step
    if (Math.abs(wheelAccum) < 2) return;
    const dir = wheelAccum > 0 ? 1 : -1;
    wheelAccum = 0;
    wheelLockUntil = now + 120;
    if (playing) pause();
    if (dir > 0) { if (idx < seq.length - 1) goTo(idx + 1); } else prev();
  }
  function wireWheelScrub() {
    if (!bar || bar.dataset.wheelWired) return;
    bar.dataset.wheelWired = '1';
    bar.addEventListener('wheel', wheelScrub, { passive: false, capture: true });
    // Shift + wheel anywhere over the 3D viewport scrubs; plain wheel keeps normal camera zoom.
    window.addEventListener('wheel', (e) => {
      if (!active || !e.shiftKey) return;
      const vp = document.getElementById('viewport-wrap');
      if (vp && e.target instanceof Node && !vp.contains(e.target)) return;
      if (bar.contains(e.target)) return; // bar handler already scrubs (with or without Shift)
      wheelScrub(e);
    }, { passive: false, capture: true });
  }

  // ---------------- start / exit ----------------
  function shortGroup(g) {
    if (!g) return '';
    return g.replace(/\s*\([^)]*\)\s*$/, '').trim();
  }

  function start(opts) {
    if (active) return true;
    if (!C() || !state()?.parts?.length) { try { C()?.showToast?.('Open or build a model first.', true); } catch (_) {} return false; }
    if (window.ChipCADInteract?.isActive?.()) { try { window.ChipCADInteract.setActive(false); } catch (_) {} }
    buildSequence();
    if (!seq.length) return false;
    const cam = C().camera, ctl = C().controls;
    saved = {
      selected: C().getSelectedPartId(),
      camPos: cam ? cam.position.clone() : null,
      target: ctl && ctl.target ? ctl.target.clone() : null,
      camUp: cam ? cam.up.clone() : null,
    };
    active = true;
    idx = 0;
    playing = false;
    focusMode = (opts && opts.focusMode) || 'ghost';
    ensureBar();
    bar.classList.remove('hidden');
    if (btn) btn.classList.add('on'); syncBW();
    document.body.classList.add('cc143-walkthrough-on');
    if (!rafOn) { rafOn = true; requestAnimationFrame(tick); }
    renderBar();
    applyStep();
    return true;
  }

  function exit() {
    if (!active) return;
    pause();
    active = false;
    token++;
    applying = false;
    try { H()?.exitRollback?.(); } catch (_) {}
    try { HL()?.clear?.(); } catch (_) {}
    restoreAll();
    if (bar) bar.classList.add('hidden');
    if (btn) btn.classList.remove('on'); syncBW();
    document.body.classList.remove('cc143-walkthrough-on');
    // Restore selection
    try {
      const sel = saved && saved.selected;
      if (sel && state()?.parts?.some(p => p.id === sel)) selectPart(sel);
      else C().clearSelection();
    } catch (_) {}
    try { C().rebuildScene(); } catch (_) {}
    // Restore camera
    try {
      const cam = C().camera, ctl = C().controls;
      if (saved && saved.camPos && cam) {
        cam.position.copy(saved.camPos);
        if (saved.camUp) cam.up.copy(saved.camUp);
        if (saved.target && ctl && ctl.target) { ctl.target.copy(saved.target); cam.lookAt(ctl.target); }
        ctl?.update?.();
      }
    } catch (_) {}
    saved = null;
  }

  // ---------------- UI ----------------
  function injectCss() {
    if (document.getElementById('cc143-walkthrough-css')) return;
    const css = document.createElement('style');
    css.id = 'cc143-walkthrough-css';
    css.textContent = [
      '.cc143-wib-btn{display:inline-flex;align-items:center;gap:4px;margin-left:auto;margin-right:6px;padding:2px 8px;border-radius:999px;',
      'border:1px solid rgba(34,211,238,.55);background:rgba(8,47,73,.08);color:inherit;font-size:10.5px;font-weight:700;letter-spacing:.02em;',
      'text-transform:none;cursor:pointer;line-height:1.5;white-space:nowrap;}',
      '.cc143-wib-btn:hover{background:rgba(34,211,238,.18);}',
      '.cc143-wib-btn.on{background:#0e7490;color:#fff;border-color:#22d3ee;}',
      '.cc143-wib-btn .cc143-play{font-size:9px;}',
      '.cc143-bar{position:absolute;left:50%;top:12px;bottom:auto;transform:translateX(-50%);z-index:36;display:flex;flex-direction:column;align-items:stretch;gap:4px;',
      'min-width:0;width:max-content;max-width:calc(100% - 210px);padding:6px 12px;background:rgba(15,23,42,.92);color:#f8fafc;border:1px solid rgba(34,211,238,.55);',
      'border-radius:16px;box-shadow:0 8px 24px rgba(15,23,42,.32);font-size:12px;backdrop-filter:blur(8px);user-select:none;white-space:nowrap;}',
      '.cc143-bar.hidden{display:none;}',
      '.cc143-row{display:flex;align-items:center;gap:6px;flex-wrap:nowrap;justify-content:center;min-width:0;}',
      '.cc143-bar button,.cc143-bar select{border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.1);color:#f8fafc;border-radius:999px;',
      'padding:3px 10px;font-size:11.5px;font-weight:600;cursor:pointer;line-height:1.5;}',
      '.cc143-bar button:hover{background:rgba(34,211,238,.25);border-color:#22d3ee;}',
      '.cc143-bar button:disabled{opacity:.4;cursor:default;}',
      '.cc143-bar .cc143-next{background:#0891b2;border-color:#22d3ee;font-size:14px;padding:4px 16px;font-weight:800;}',
      '.cc143-bar .cc143-next:hover{background:#06b6d4;}',
      '.cc143-bar select{max-width:170px;background:#1e293b;}',
      '.cc143-bar select option{background:#1e293b;color:#f8fafc;}',
      '.cc143-readout{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:760px;}',
      '.cc143-readout b{color:#67e8f9;}',
      '.cc143-readout .cc143-grp{color:#fde047;}',
      '.cc143-prog{height:4px;border-radius:999px;background:rgba(148,163,184,.3);overflow:hidden;}',
      '.cc143-prog > i{display:block;height:100%;width:0;background:linear-gradient(90deg,#22d3ee,#a3e635);transition:width .25s ease;}',
      '.cc143-dot{width:8px;height:8px;border-radius:50%;background:#22d3ee;box-shadow:0 0 8px #22d3ee;flex:0 0 auto;}',
      '.cc143-scrub-row{position:relative;height:14px;display:flex;align-items:center;flex:0 0 auto;width:auto;align-self:stretch;}',
      '.cc143-scrub-row .cc143-prog{position:absolute;left:0;right:0;top:5px;pointer-events:none;}',
      '.cc143-scrub{position:absolute;left:0;right:0;width:100%;margin:0;height:14px;background:transparent;-webkit-appearance:none;appearance:none;cursor:pointer;}',
      '.cc143-scrub::-webkit-slider-runnable-track{height:4px;background:transparent;}',
      '.cc143-scrub::-webkit-slider-thumb{-webkit-appearance:none;width:13px;height:13px;border-radius:50%;background:#f8fafc;border:2px solid #22d3ee;margin-top:-4.5px;box-shadow:0 0 6px rgba(34,211,238,.8);}',
      '.cc143-scrub::-moz-range-track{height:4px;background:transparent;}',
      '.cc143-scrub::-moz-range-thumb{width:11px;height:11px;border-radius:50%;background:#f8fafc;border:2px solid #22d3ee;}',
      '.cc143-hint{font-size:10.5px;color:#94a3b8;text-align:center;white-space:nowrap;}',
      '.cc143-exit{background:rgba(239,68,68,.25) !important;border-color:rgba(248,113,113,.6) !important;}',
      '.cc143-on{background:#0e7490 !important;border-color:#22d3ee !important;}',
      '.cc143-on{background:#0e7490 !important;border-color:#22d3ee !important;}', '.cc143-bar{display:none !important;}'
    ].join('');
    document.head.appendChild(css);
  }

  function injectButton() {
    if (btn && btn.isConnected) return;
    const header = document.querySelector('.sidebar .panel-header');
    if (!header) return;
    // CC-170: compact persistent "Build Wheel" checkbox replaces the wide Watch It Build pill.
    btn = document.createElement('label');
    btn.id = 'cc143-watch-build';
    btn.className = 'cc170-check cc170-bw';
    btn.title = 'Build Wheel: dock a slim jog wheel beside the Parts tree and roll down through every part and its history (Watch It Build)';
    btn.innerHTML = '<input type="checkbox" id="cc170-bw-check"><span>Build Wheel</span>';
    btn.querySelector('input').addEventListener('change', (e) => { e.stopPropagation(); e.target.checked ? start() : exit(); syncBW(); });
    const badge = header.querySelector('#part-count');
    if (badge) header.insertBefore(btn, badge); else header.appendChild(btn);
  }

  function ensureBar() {
    if (bar) return bar;
    bar = document.createElement('div');
    bar.id = 'cc143-walkthrough-bar';
    bar.className = 'cc143-bar hidden';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Watch It Build walkthrough');
    bar.innerHTML =
      '<div class="cc143-row">' +
        '<span class="cc143-dot"></span>' +
        '<span class="cc143-readout" id="cc143-readout"></span>' +
      '</div>' +
      '<div class="cc143-scrub-row"><div class="cc143-prog"><i id="cc143-prog"></i></div>' +
        '<input type="range" id="cc143-scrub" class="cc143-scrub" min="0" max="0" value="0" step="1" title="Drag to any step in the build timeline" aria-label="Build timeline scrubber"></div>' +
      '<div class="cc143-row">' +
        '<button type="button" id="cc143-prev" title="Previous step (ArrowLeft)">&#9664; Prev</button>' +
        '<button type="button" id="cc143-play" title="Play / Pause: auto-advance every 1.8 s">&#9654; Play</button>' +
        '<button type="button" id="cc143-next" class="cc143-next" title="Next step (Space / ArrowRight)">Next &#9654;</button>' +
        '<button type="button" id="cc143-focus" title="Focus Mode: Ghost earlier parts / Isolate current part / Off">Focus</button>' +
        '<select id="cc143-jump" title="Jump to Part"></select>' +
        '<button type="button" id="cc143-exit" class="cc143-exit" title="Exit walkthrough and restore the view (Esc)">Exit</button>' +
      '</div>' +
      '<div class="cc143-hint">Scroll over this bar or Shift+Wheel over the 3D view to scrub steps &middot; Space / &larr; &rarr; to step</div>';
    const wrap = document.getElementById('viewport-wrap') || document.body;
    wrap.appendChild(bar);
    bar.addEventListener('pointerdown', (e) => e.stopPropagation());
    bar.querySelector('#cc143-prev').onclick = () => { pause(); prev(); };
    bar.querySelector('#cc143-next').onclick = () => { pause(); next(); };
    bar.querySelector('#cc143-play').onclick = () => togglePlay();
    bar.querySelector('#cc143-focus').onclick = () => cycleFocus();
    bar.querySelector('#cc143-exit').onclick = () => exit();
    const scrub = bar.querySelector('#cc143-scrub');
    scrub.addEventListener('input', () => { const v = parseInt(scrub.value, 10) || 0; pause(); goTo(v); });
    scrub.addEventListener('pointerdown', (e) => e.stopPropagation());
    wireWheelScrub();
    bar.querySelector('#cc143-jump').onchange = (e) => {
      const pid = e.target.value;
      pause();
      const i = seq.findIndex(s => s.partId === pid);
      if (i >= 0) goTo(i);
    };
    return bar;
  }

  function renderBar() {
    if (!bar || !seq.length) return;
    const s = seq[idx] || seq[0];
    const grp = shortGroup(s.group);
    bar.querySelector('#cc143-readout').innerHTML =
      '<b>Build Step ' + (idx + 1) + ' / ' + seq.length + '</b> &middot; ' +
      (grp ? '<span class="cc143-grp">' + esc(grp) + '</span> &middot; ' : '') +
      esc(s.partName) + ' &mdash; ' + esc(s.label) +
      (s.total > 1 ? ' <span style="color:#94a3b8">(Step ' + s.n + '/' + s.total + ')</span>' : '');
    bar.querySelector('#cc143-prog').style.width = (((idx + 1) / seq.length) * 100).toFixed(2) + '%';
    bar.querySelector('#cc143-prev').disabled = idx <= 0;
    bar.querySelector('#cc143-next').disabled = idx >= seq.length - 1;
    bar.querySelector('#cc143-play').innerHTML = playing ? '&#10074;&#10074; Pause' : '&#9654; Play';
    const fb = bar.querySelector('#cc143-focus');
    fb.textContent = focusMode === 'ghost' ? 'Focus: Ghost' : focusMode === 'isolate' ? 'Focus: Isolate Part' : 'Focus: Off';
    fb.classList.toggle('cc143-on', focusMode !== 'off');
    const jump = bar.querySelector('#cc143-jump');
    const sig = parts.map(p => p.id).join(',');
    if (jump.dataset.sig !== sig) {
      jump.dataset.sig = sig;
      jump.innerHTML = '<option value="">Jump to Part…</option>' + parts.map((p, i) => '<option value="' + esc(p.id) + '">' + (i + 1) + '. ' + esc(p.name) + '</option>').join('');
    }
    jump.value = s.partId;
    const scrub = bar.querySelector('#cc143-scrub');
    scrub.max = String(Math.max(0, seq.length - 1));
    if (document.activeElement !== scrub || true) scrub.value = String(idx);
  }

  window.addEventListener('keydown', (e) => {
    if (!active) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === ' ' || e.code === 'Space' || e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); pause(); next(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); pause(); prev(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); exit(); }
  }, true);

  function init() {
    injectCss();
    injectButton();
    // The sidebar header can be re-rendered by other modules; keep the button present.
    const mo = new MutationObserver(() => injectButton());
    const sb = document.querySelector('.sidebar');
    if (sb) mo.observe(sb, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();


  // ---------------- CC-170: docked Build Wheel ----------------
  let bw = null, bwDir = 0, bwSpeed = 0, bwTimer = null, bwQueued = false;
  const BW_SPEEDS = [1, 2, 4];
  function bwStop() { bwDir = 0; bwSpeed = 0; clearTimeout(bwTimer); bwTimer = null; bwPaint(); }
  function bwStep(dir) {
    if (!active) return false;
    if (dir > 0) { if (idx >= seq.length - 1) return false; goTo(idx + 1); }
    else { if (idx <= 0) return false; goTo(idx - 1); }
    if (bw && bw.__spin) bw.__spin(dir);
    return true;
  }
  function bwAuto(dir) {
    if (!active) return;
    pause();
    if (bwDir === dir) bwSpeed = Math.min(bwSpeed + 1, BW_SPEEDS.length - 1); else { bwDir = dir; bwSpeed = 0; }
    clearTimeout(bwTimer);
    const tick = () => {
      if (!active || !bwDir) return;
      if (!bwStep(bwDir)) { bwStop(); return; }
      bwTimer = setTimeout(tick, 1800 / BW_SPEEDS[bwSpeed]);
    };
    bwTimer = setTimeout(tick, 400);
    bwPaint();
  }
  function bwPaint() {
    if (!bw) return;
    const u = bw.querySelector('[data-a="up"]'), d = bw.querySelector('[data-a="down"]');
    u.classList.toggle('playing', bwDir === -1); d.classList.toggle('playing', bwDir === 1);
    u.textContent = bwDir === -1 && bwSpeed ? '\u25b2' + BW_SPEEDS[bwSpeed] + '\u00d7' : '\u25b2';
    d.textContent = bwDir === 1 && bwSpeed ? '\u25bc' + BW_SPEEDS[bwSpeed] + '\u00d7' : '\u25bc';
  }
  function bwEnsure() {
    if (bw) return bw;
    const J = window.ChipCADJogWheel;
    bw = document.createElement('div');
    bw.id = 'cc170-build-wheel'; bw.className = 'cc170-wheel'; bw.hidden = true;
    bw.setAttribute('aria-label', 'Build Wheel');
    bw.innerHTML = J ? J.stripHtml('build') : '';
    document.body.appendChild(bw);
    if (J) J.wireJog(bw, (dir) => { bwStop(); pause(); bwStep(dir); });
    bw.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      const a = b.dataset.a;
      if (a === 'pause') { bwStop(); pause(); }
      else if (a === 'up') bwAuto(-1);
      else if (a === 'down') bwAuto(1);
    });
    return bw;
  }
  function syncBW() {
    const w = bwEnsure();
    const cb = btn && btn.querySelector('input');
    if (cb && cb.checked !== active) cb.checked = active;
    if (btn) btn.classList.toggle('on', active);
    document.body.classList.toggle('cc170-bw-on', !!active);
    if (w.hidden === !!active) w.hidden = !active;
    if (active) {
      const sb = document.querySelector('.sidebar');
      const pl = document.getElementById('parts-list');
      if (sb) {
        const sr = sb.getBoundingClientRect();
        w.style.left = Math.round(sr.right) + 'px';
        const pr = pl ? pl.getBoundingClientRect() : sr;
        const h = w.offsetHeight || 230;
        let top = Math.max(sr.top + 4, pr.top + 6);
        top = Math.min(top, window.innerHeight - h - 4);
        w.style.top = Math.round(top) + 'px';
      }
      const s = seq[idx];
      const rd = w.querySelector('[data-r]');
      if (rd && s) {
        rd.textContent = (idx + 1) + '/' + seq.length;
        w.title = 'Build Step ' + (idx + 1) + ' / ' + seq.length + ' · ' + s.partName + ' — ' + s.label + ' (Step ' + s.n + '/' + s.total + ')';
      }
    }
    const hwOn = !!(window.ChipCADHistoryWheel && window.ChipCADHistoryWheel.isOn());
    const v = (active || hwOn) ? '36px' : '0px';
    if (document.documentElement.style.getPropertyValue('--cc-wheel-offset') !== v) {
      document.documentElement.style.setProperty('--cc-wheel-offset', v);
      try { window.ChipCADUpperLeftHud?.layout?.(); } catch (_) {}
    }
  }
  function bwSchedule() { if (bwQueued) return; bwQueued = true; requestAnimationFrame(() => { bwQueued = false; syncBW(); }); }
  window.addEventListener('resize', bwSchedule);
  setInterval(() => { if (active) syncBW(); }, 400);


  window.ChipCADWalkthrough = {
    start, exit,
    next: () => { pause(); next(); },
    prev: () => { pause(); prev(); },
    play, pause, togglePlay,
    goTo,
    jumpToPart: (pid) => { const i = seq.findIndex(s => s.partId === pid); if (i >= 0) goTo(i); return i; },
    setFocusMode: (m) => { if (['ghost', 'isolate', 'off'].includes(m)) { focusMode = m; applyVisuals(); renderBar(); } return focusMode; },
    isActive: () => active,
    isPlaying: () => playing,
    getState: () => ({ active, playing, index: idx, total: seq.length, focusMode, step: seq[idx] ? { ...seq[idx] } : null }),
    getSequence: () => seq.map(s => ({ ...s })),
    getBuildOrder: () => buildOrder(),
    getVisuals: () => {
      const out = {};
      for (const [id, e] of meshes()) {
        const m = e.mesh;
        const mat = m && (Array.isArray(m.material) ? m.material[0] : m.material);
        out[id] = { visible: !!(m && m.visible), opacity: mat ? mat.opacity : null, transparent: mat ? mat.transparent : null };
      }
      return out;
    },
  };
})();
