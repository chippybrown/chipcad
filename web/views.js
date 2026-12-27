// ChipCAD — compact View panel under the ViewCube:
// Labels / Measurements / Live Dims / Auto Dims / Hide Back Labels / Grid / Axes toggles,
// solid-object raycast occlusion for back-side labels, camera presets, and Saved Views.

const LS_KEY = 'chipcad.viewPanel';

function boot() {
  const C = window.ChipCAD;
  if (!C || !C.THREE || !C.scene) { setTimeout(boot, 60); return; }
  init(C);
}

function loadLocal() {
  try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {}; } catch (_) { return {}; }
}

function init(C) {
  const THREE = C.THREE;
  const camera = C.camera, controls = C.controls;
  const nav = document.querySelector('.nav-widget');
  const ring = nav && nav.querySelector('.viewcube-ring');
  if (!nav || !ring) return;

  const saved = loadLocal();
  const view = {
    labels: saved.labels !== false,
    measurements: saved.measurements !== false,
    hideBack: saved.hideBack !== false,
    collapsed: !!saved.collapsed,
    // CC-144: Scenes is its own card with its own remembered collapse state.
    scenesCollapsed: !!saved.scenesCollapsed,
  };
  function persistLocal() {
    try { localStorage.setItem(LS_KEY, JSON.stringify({ labels: view.labels, measurements: view.measurements, hideBack: view.hideBack, collapsed: view.collapsed, scenesCollapsed: view.scenesCollapsed })); } catch (_) {}
  }

  // ---------------- Panel DOM ----------------
  const EYE_ON = '<svg class="cvp-eye" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg class="cvp-eye cvp-eye-off" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
  const panel = document.createElement('div');
  panel.id = 'cv-view-panel';
  panel.className = 'cv-view-panel';
  panel.setAttribute('aria-label', 'View options');
  panel.innerHTML = [
    '<div class="cvp-head">',
    '  <span class="cvp-title">View</span>',
    '  <button type="button" class="cvp-collapse" id="cvp-collapse" title="Collapse / expand View panel">&#9662;</button>',
    '</div>',
    '<div class="cvp-body" id="cvp-body">',
    '<div class="cvp-row" role="switch" tabindex="0" data-cv-toggle="labels" title="Labels: show or hide part labels, balloons, and leader text notes (click to toggle)"><span class="cvp-name">Labels</span><span class="cvp-eye-wrap"></span></div>',
    '<div class="cvp-row" role="switch" tabindex="0" data-cv-toggle="measurements" title="Measurements: show or hide dimension lines and measurement badges (click to toggle)"><span class="cvp-name">Measurements</span><span class="cvp-eye-wrap"></span></div>',
    '<div class="cvp-row" role="switch" tabindex="0" data-cv-toggle="liveDims" title="Live Dims: show live width, depth, and height dimensions (click to toggle)"><span class="cvp-name">Live Dims</span><span class="cvp-eye-wrap"></span></div>',
    '<div class="cvp-row" role="switch" tabindex="0" data-cv-toggle="autoDims" title="Auto Dims: keep driving dimensions on new sketches and extrudes (click to toggle)"><span class="cvp-name">Auto Dims</span><span class="cvp-eye-wrap"></span></div>',
    '<div class="cvp-row" role="switch" tabindex="0" data-cv-toggle="hideBack" title="Hide Back Labels: hide labels whose anchor is behind solid parts (click to toggle)"><span class="cvp-name">Hide Back Labels</span><span class="cvp-eye-wrap"></span></div>',
    '<div class="cvp-row" role="switch" tabindex="0" data-cv-toggle="grid" title="Grid: show or hide the grid (click to toggle)"><span class="cvp-name">Grid</span><span class="cvp-eye-wrap"></span></div>',
    '<div class="cvp-row" role="switch" tabindex="0" data-cv-toggle="axes" title="Origin Axes: show or hide the origin axes (click to toggle)"><span class="cvp-name">Origin Axes</span><span class="cvp-eye-wrap"></span></div>',
        '<div class="cvp-row" role="switch" tabindex="0" data-cv-toggle="edges" title="Edges: show or hide part edge lines (click to toggle)"><span class="cvp-name">Edges</span><span class="cvp-eye-wrap"></span></div>',
    '<div class="cvp-display" id="cvp-display">',
    '  <div class="cvp-display-head" id="cvp-display-toggle" title="Show / hide display settings (synced with Settings)"><span class="cvp-subtitle">Display</span><span class="cvp-display-caret" id="cvp-display-caret">&#9662;</span></div>',
    '  <div class="cvp-display-body" id="cvp-display-body">',
    '    <div class="cvp-disp-row"><span class="cvp-disp-lbl">Mode</span><span class="cvp-seg"><button type="button" data-cv-dmode="colors" title="Colors: flat part colors">Colors</button><button type="button" data-cv-dmode="materials" title="Materials: wood / material textures">Materials</button></span></div>',
    '    <div class="cvp-disp-row" title="Viewport Background: Dark to Light (same as Settings)"><span class="cvp-disp-lbl">Backgr.</span><span class="cvp-bg-swatch" id="cvp-bg-swatch"></span><input type="range" id="cvp-bg" min="0" max="100" step="1" aria-label="Viewport background darkness"></div>',
    '    <div class="cvp-bg-tiles" id="cvp-bg-tiles"><button type="button" data-cv-bg="12" title="Background: Dark" style="background:#1d2129"></button><button type="button" data-cv-bg="45" title="Background: Dim" style="background:#6f7886"></button><button type="button" data-cv-bg="65" title="Background: Studio" style="background:#9aa3af"></button><button type="button" data-cv-bg="95" title="Background: Light" style="background:#e6eaef"></button></div>',
    '  </div>',
    '</div>',
    '</div>',
  ].join('\n');
  ring.insertAdjacentElement('afterend', panel);

  // CC-144: Scenes lives in its own stacked card directly under the View card,
  // with an independent collapse toggle. All scene IDs (#cvp-save, #cvp-save-form,
  // #cvp-save-name, #cvp-saved-list ...) are unchanged.
  const scenesPanel = document.createElement('div');
  scenesPanel.id = 'cv-scenes-panel';
  scenesPanel.className = 'cv-view-panel cv-scenes-panel';
  scenesPanel.setAttribute('aria-label', 'Scenes');
  scenesPanel.innerHTML = [
    '<div class="cvp-head cvp-scenes-head" id="cvp-scenes-head" title="Collapse / expand Scenes">',
    '  <span class="cvp-title">Scenes <span class="cvp-scenes-count" id="cvp-scenes-count">(0)</span><span class="cvp-scene-edit-badge hidden" id="cvp-scene-edit-badge">Editing Scene</span></span>',
    '  <span class="cvp-scenes-actions">',
    '    <button type="button" class="cvp-save" id="cvp-save" title="Capture the current camera, eye toggles and part visibility as a new scene">+ Capture</button>',
    '    <button type="button" class="cvp-collapse" id="cvp-scenes-collapse" title="Collapse / expand Scenes" aria-label="Collapse / expand Scenes">&#9662;</button>',
    '  </span>',
    '</div>',
    '<div class="cvp-body" id="cvp-scenes-body">',
    '<div class="cvp-save-form hidden" id="cvp-save-form">',
    '  <input type="text" id="cvp-save-name" maxlength="40" placeholder="Scene name" autocomplete="off" spellcheck="false">',
    '  <button type="button" id="cvp-save-ok" title="Save scene">&#10003;</button>',
    '  <button type="button" id="cvp-save-cancel" title="Cancel">&times;</button>',
    '</div>',
    '<div class="cvp-saved-list" id="cvp-saved-list"></div>',
    '</div>',
  ].join('\n');
  panel.insertAdjacentElement('afterend', scenesPanel);

  const splitStyle = document.createElement('style');
  splitStyle.id = 'cv-view-scenes-split-style';
  splitStyle.textContent = [
    '#cv-scenes-panel { width: 164px; }',
    '#cv-scenes-panel .cvp-scenes-head { cursor: pointer; gap: 4px; }',
    '#cv-scenes-panel .cvp-scenes-actions { display: inline-flex; align-items: center; gap: 3px; }',
    '#cv-scenes-panel .cvp-scenes-count { font-weight: 600; color: var(--muted, #64748b); }',
    '#cv-scenes-panel.collapsed .cvp-body { display: none; }',
    '#cv-scenes-panel .cvp-saved-list { max-height: min(46vh, 360px); overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }',
    '#cv-view-panel.collapsed ~ #cv-scenes-panel .cvp-saved-list { max-height: min(58vh, 480px); }',
    // CC-145: Scene Edit Mode, drag reorder, context menu.
    '#cv-scenes-panel .cvp-scene-edit-badge { display: inline-block; margin-left: 4px; padding: 0 5px; border-radius: 7px; font-size: 9.5px; font-weight: 700; text-transform: none; letter-spacing: 0; background: var(--accent, #2563eb); color: #fff; vertical-align: middle; }',
    '#cv-scenes-panel .cvp-scene-edit-badge.hidden { display: none; }',
    '#cv-scenes-panel.cvp-editing #cvp-save, #cv-scenes-panel.cvp-editing #cvp-scenes-count, #cv-scenes-panel.cvp-editing #cvp-save-form { display: none; }',
    '#cv-scenes-panel .cvp-scene-edit { display: flex; flex-direction: column; gap: 5px; padding: 3px 1px 2px; }',
    '#cv-scenes-panel .cvp-scene-edit-orig { font-size: 10.5px; color: var(--muted, #64748b); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
    '#cv-scenes-panel .cvp-scene-edit-orig b { color: var(--text); font-weight: 600; }',
    '#cv-scenes-panel .cvp-scene-edit-lbl { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted, #64748b); }',
    '#cv-scenes-panel .cvp-scene-edit-input { width: 100%; box-sizing: border-box; font-size: 11.5px; padding: 3px 5px; border: 1px solid var(--accent, #2563eb); border-radius: 4px; background: var(--panel, #fff); color: var(--text); }',
    '#cv-scenes-panel .cvp-scene-edit-hint { font-size: 10.5px; line-height: 1.3; color: var(--muted, #64748b); }',
    '#cv-scenes-panel .cvp-scene-edit-btns { display: flex; gap: 5px; }',
    '#cv-scenes-panel .cvp-scene-edit-btns button { flex: 1; font-size: 11px; padding: 3px 4px; border-radius: 4px; cursor: pointer; border: 1px solid var(--border, #cbd5e1); background: transparent; color: var(--text); }',
    '#cv-scenes-panel .cvp-scene-edit-btns .cvp-scene-edit-save { background: var(--accent, #2563eb); border-color: var(--accent, #2563eb); color: #fff; font-weight: 600; }',
    '#cv-scenes-panel .cvp-scene-edit-btns .cvp-scene-edit-save:hover { filter: brightness(1.08); }',
    '#cv-scenes-panel .cvp-scene-edit-btns .cvp-scene-edit-cancel:hover { background: var(--accent-soft, #eff6ff); }',
    '#cv-scenes-panel .cvp-saved-row { position: relative; }',
    '#cv-scenes-panel .cvp-saved-row[draggable="true"] { cursor: grab; }',
    '#cv-scenes-panel .cvp-drag-handle { flex: none; width: 8px; font-size: 10px; line-height: 1; letter-spacing: -1px; color: var(--muted, #94a3b8); opacity: 0.55; cursor: grab; user-select: none; }',
    '#cv-scenes-panel .cvp-saved-row:hover .cvp-drag-handle { opacity: 1; }',
    '#cv-scenes-panel .cvp-saved-row.cvp-dragging { opacity: 0.45; }',
    '#cv-scenes-panel .cvp-saved-row.cvp-drop-before::before, #cv-scenes-panel .cvp-saved-row.cvp-drop-after::after { content: ""; position: absolute; left: 0; right: 0; height: 2px; border-radius: 1px; background: #2563eb; box-shadow: 0 0 3px rgba(37, 99, 235, 0.7); pointer-events: none; }',
    '#cv-scenes-panel .cvp-saved-row.cvp-drop-before::before { top: -1px; }',
    '#cv-scenes-panel .cvp-saved-row.cvp-drop-after::after { bottom: -1px; }',
    '#cv-scenes-panel .cvp-saved-row.cvp-flash .cvp-saved-name { background: var(--accent-soft, #dbeafe); color: var(--accent, #2563eb); font-weight: 600; }',
    '.cvp-scene-menu { position: fixed; z-index: 10050; min-width: 138px; padding: 4px; border-radius: 6px; border: 1px solid var(--border, #cbd5e1); background: var(--panel, #fff); color: var(--text, #0f172a); box-shadow: 0 6px 18px rgba(15, 23, 42, 0.18); font-size: 11.5px; display: flex; flex-direction: column; }',
    '.cvp-scene-menu button { display: block; width: 100%; text-align: left; border: none; background: transparent; color: inherit; font: inherit; padding: 4px 8px; border-radius: 4px; cursor: pointer; white-space: nowrap; }',
    '.cvp-scene-menu button:hover, .cvp-scene-menu button:focus-visible { background: var(--accent-soft, #eff6ff); color: var(--accent, #2563eb); outline: none; }',
    '.cvp-scene-menu button.danger { color: #dc2626; }',
    '.cvp-scene-menu button.danger:hover, .cvp-scene-menu button.danger:focus-visible { background: #fee2e2; color: #b91c1c; }',
    '.cvp-scene-menu .cvp-scene-menu-sep { height: 1px; margin: 3px 4px; background: rgba(100, 116, 139, 0.25); }',
    'html:is([data-theme="dark"], [data-theme="slate-blue"]) .cvp-scene-menu { background: #1e293b; border-color: rgba(148, 163, 184, 0.3); color: #e2e8f0; }',
    'html:is([data-theme="dark"], [data-theme="slate-blue"]) .cvp-scene-menu button:hover { background: rgba(59, 130, 246, 0.22); color: #93c5fd; }',
    'html:is([data-theme="dark"], [data-theme="slate-blue"]) .cvp-scene-menu button.danger:hover { background: rgba(220, 38, 38, 0.25); color: #fca5a5; }',
  ].join('\n');
  document.head.appendChild(splitStyle);

  // Keep pointer/wheel events inside the panels from reaching the 3D camera controls.
  for (const ev of ['pointerdown', 'pointerup', 'mousedown', 'wheel', 'dblclick', 'contextmenu']) {
    panel.addEventListener(ev, (e) => e.stopPropagation());
    scenesPanel.addEventListener(ev, (e) => e.stopPropagation());
  }

  // Keep the Scenes list inside the viewport even on short screens.
  function fitScenesList() {
    const list = $('cvp-saved-list');
    if (!list || view.scenesCollapsed) return;
    const top = list.getBoundingClientRect().top;
    const avail = Math.floor(window.innerHeight - top - 14);
    const cap = view.collapsed ? Math.min(window.innerHeight * 0.58, 480) : Math.min(window.innerHeight * 0.46, 360);
    list.style.maxHeight = Math.max(60, Math.min(cap, avail)) + 'px';
  }
  window.addEventListener('resize', () => requestAnimationFrame(fitScenesList));
  function setScenesCollapsed(c, persist) {
    view.scenesCollapsed = !!c;
    if (persist) persistLocal();
    scenesPanel.classList.toggle('collapsed', view.scenesCollapsed);
    const b = $('cvp-scenes-collapse');
    if (b) { b.innerHTML = view.scenesCollapsed ? '&#9656;' : '&#9662;'; b.setAttribute('aria-expanded', view.scenesCollapsed ? 'false' : 'true'); }
    if (!view.scenesCollapsed) requestAnimationFrame(fitScenesList);
  }
  function updateScenesCount() {
    const el = $('cvp-scenes-count');
    if (el) { const n = getSavedViews().length; if (el.textContent !== '(' + n + ')') el.textContent = '(' + n + ')'; }
  }

  const $ = (id) => document.getElementById(id);
  function gridOn() { return C.getPrefs ? C.getPrefs().showGrid !== false : true; }
  function axesOn() { return C.getPrefs ? C.getPrefs().showAxes !== false : true; }
  function edgesOn() { return C.getPrefs ? C.getPrefs().showEdges !== false : true; }
  function liveDimsOn() { return !!(C.getPrefs && C.getPrefs().showLiveDims); }
  function autoDimsOn() { return !!(C.getPrefs && C.getPrefs().autoDims); }
  function displayMode() { return C.getPrefs ? (C.getPrefs().displayMode || 'colors') : 'colors'; }
  function bgValue() { const v = Number(C.getPrefs ? C.getPrefs().bgBrightness : 65); return Number.isFinite(v) ? v : 65; }
  let displayOpen = false;
  try { displayOpen = localStorage.getItem('chipcad.viewDisplayOpen') === '1'; } catch (_) {}
  function syncDisplayUi() {
    const box = $('cvp-display');
    if (!box) return;
    box.classList.toggle('open', displayOpen);
    $('cvp-display-caret').innerHTML = displayOpen ? '&#9662;' : '&#9656;';
    panel.querySelectorAll('[data-cv-dmode]').forEach(b => b.classList.toggle('active', b.dataset.cvDmode === displayMode()));
    const sl = $('cvp-bg');
    if (sl && document.activeElement !== sl && sl.value !== String(bgValue())) sl.value = String(bgValue());
    const sw = $('cvp-bg-swatch');
    panel.querySelectorAll('[data-cv-bg]').forEach(b => b.classList.toggle('active', Number(b.dataset.cvBg) === bgValue()));
    if (sw) {
      const wrap = document.querySelector('.viewport-wrap');
      const bg = wrap ? getComputedStyle(wrap).backgroundColor : '';
      if (bg && sw.style.background !== bg) sw.style.background = bg;
    }
  }

  function applyMeasurementsVisibility() {
    const g = C.getDimsGroup && C.getDimsGroup();
    if (g && g.visible !== view.measurements) g.visible = view.measurements;
  }

  function toggleState(k) {
    if (k === 'labels') return view.labels;
    if (k === 'measurements') return view.measurements;
    if (k === 'hideBack') return view.hideBack;
    if (k === 'grid') return gridOn();
    if (k === 'axes') return axesOn();
    if (k === 'edges') return edgesOn();
    if (k === 'liveDims') return liveDimsOn();
    if (k === 'autoDims') return autoDimsOn();
    return true;
  }

  function syncUi() {
    panel.querySelectorAll('[data-cv-toggle]').forEach(rowEl => {
      const on = toggleState(rowEl.dataset.cvToggle);
      rowEl.classList.toggle('off', !on);
      rowEl.setAttribute('aria-checked', on ? 'true' : 'false');
      const wrap = rowEl.querySelector('.cvp-eye-wrap');
      const want = on ? 'on' : 'off';
      if (wrap.dataset.state !== want) { wrap.innerHTML = on ? EYE_ON : EYE_OFF; wrap.dataset.state = want; }
    });
    panel.classList.toggle('collapsed', view.collapsed);
    $('cvp-collapse').innerHTML = view.collapsed ? '&#9656;' : '&#9662;';
    $('cvp-collapse').setAttribute('aria-expanded', view.collapsed ? 'false' : 'true');
    setScenesCollapsed(view.scenesCollapsed, false);
    requestAnimationFrame(fitScenesList);
    document.body.classList.toggle('cv-hide-labels', !view.labels);
    document.body.classList.toggle('cv-hide-measures', !view.measurements);
    applyMeasurementsVisibility();
    syncDisplayUi();
  }

  function flipToggle(k) {
    if (k === 'labels') view.labels = !view.labels;
    else if (k === 'measurements') view.measurements = !view.measurements;
    else if (k === 'hideBack') view.hideBack = !view.hideBack;
    else if (k === 'grid') document.getElementById('toggle-grid')?.click();
    else if (k === 'axes') document.getElementById('toggle-axes')?.click();
    else if (k === 'edges') document.getElementById('toggle-edges')?.click();
    else if (k === 'liveDims') document.getElementById('toggle-livedims')?.click();
    else if (k === 'autoDims') document.getElementById('toggle-autodims')?.click();
    persistLocal(); syncUi(); updateOcclusion(true);
  }
  panel.querySelectorAll('[data-cv-toggle]').forEach(rowEl => {
    rowEl.addEventListener('click', () => flipToggle(rowEl.dataset.cvToggle));
    rowEl.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); flipToggle(rowEl.dataset.cvToggle); } });
  });
  $('cvp-display-toggle').addEventListener('click', () => {
    displayOpen = !displayOpen;
    try { localStorage.setItem('chipcad.viewDisplayOpen', displayOpen ? '1' : '0'); } catch (_) {}
    syncDisplayUi();
  });
  panel.querySelectorAll('[data-cv-dmode]').forEach(b => b.addEventListener('click', () => {
    const want = b.dataset.cvDmode;
    if (displayMode() !== want) document.querySelector('[data-dmode="' + want + '"]')?.click();
    syncDisplayUi();
  }));
  $('cvp-bg').addEventListener('input', (e) => {
    const src = document.getElementById('bg-brightness');
    if (src) { src.value = e.target.value; src.dispatchEvent(new Event('input', { bubbles: true })); }
    syncDisplayUi();
  });
  panel.querySelectorAll('[data-cv-bg]').forEach(b => b.addEventListener('click', () => {
    const t = document.querySelector('#sp-bg-tiles [data-bg="' + b.dataset.cvBg + '"]');
    if (t) t.click();
    else { const src = document.getElementById('bg-brightness'); if (src) { src.value = b.dataset.cvBg; src.dispatchEvent(new Event('input', { bubbles: true })); } }
    syncDisplayUi();
  }));
  $('cvp-collapse').addEventListener('click', () => { view.collapsed = !view.collapsed; persistLocal(); syncUi(); });
  $('cvp-scenes-head').addEventListener('click', (e) => {
    if (e.target.closest('#cvp-save')) return; // + Capture must not toggle collapse
    setScenesCollapsed(!view.scenesCollapsed, true);
  });
  // The View header (title area) also toggles, matching the Scenes header.
  panel.querySelector('.cvp-head').addEventListener('click', (e) => {
    if (e.target.closest('#cvp-collapse')) return;
    view.collapsed = !view.collapsed; persistLocal(); syncUi();
  });
  panel.querySelector('.cvp-head').style.cursor = 'pointer';

  // ---------------- Camera presets ----------------
  function sceneBounds() {
    const box = new THREE.Box3();
    const meshes = C.getPartMeshes ? C.getPartMeshes() : null;
    if (meshes) {
      for (const entry of meshes.values()) {
        if (!entry.mesh || !entry.mesh.visible) continue;
        entry.mesh.updateWorldMatrix(true, false);
        box.expandByObject(entry.mesh);
      }
    }
    if (box.isEmpty()) box.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(100, 60, 20));
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    return { box, center, radius: Math.max(size.length() * 0.5, 25) };
  }
  function fitDistance(radius) {
    const vFov = THREE.MathUtils.degToRad(camera.fov || 38);
    const aspect = camera.aspect || 1;
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
    return (radius / Math.sin(Math.min(vFov, hFov) / 2)) * 1.05;
  }
  const PRESETS = {
    iso: [0.72, -0.78, 0.62],
    front: [0, -1, 0],
    back: [0, 1, 0],
    left: [-1, 0, 0],
    right: [1, 0, 0],
    top: [0, 0, 1],
  };
  let camAnim = null;
  function animateCamera(pos, target, up) {
    camAnim = {
      sp: camera.position.clone(), ep: pos.clone(),
      st: controls.target.clone(), et: target.clone(),
      su: camera.up.clone(), eu: (up || new THREE.Vector3(0, 0, 1)).clone().normalize(),
      t0: performance.now(),
    };
  }
  function stepCamera() {
    if (!camAnim) return;
    const t = Math.min(1, (performance.now() - camAnim.t0) / 380);
    const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    camera.position.lerpVectors(camAnim.sp, camAnim.ep, e);
    controls.target.lerpVectors(camAnim.st, camAnim.et, e);
    camera.up.lerpVectors(camAnim.su, camAnim.eu, e).normalize();
    camera.lookAt(controls.target);
    controls.update();
    if (t >= 1) { camAnim = null; updateOcclusion(true); }
  }
  controls.addEventListener('start', () => { camAnim = null; });

  function goPreset(name) {
    const { center, radius } = sceneBounds();
    if (name === 'fit') {
      const dir = camera.position.clone().sub(controls.target);
      if (dir.lengthSq() < 1e-6) dir.set.apply(dir, PRESETS.iso);
      dir.normalize();
      animateCamera(center.clone().addScaledVector(dir, fitDistance(radius)), center, camera.up.clone());
      return;
    }
    if (!PRESETS[name]) return;
    const dir = new THREE.Vector3().fromArray(PRESETS[name]).normalize();
    const up = name === 'top' ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
    animateCamera(center.clone().addScaledVector(dir, fitDistance(radius)), center, up);
  }
  panel.querySelectorAll('[data-cv-view]').forEach(b => b.addEventListener('click', () => goPreset(b.dataset.cvView)));

  // ---------------- Solid occlusion for labels ----------------
  const raycaster = new THREE.Raycaster();
  const _anchor = new THREE.Vector3();
  const _dir = new THREE.Vector3();
  const _n = new THREE.Vector3();
  let lastOccKey = '';
  let occStats = { total: 0, hidden: 0 };

  function solidMeshes() {
    const out = [];
    const meshes = C.getPartMeshes ? C.getPartMeshes() : null;
    if (meshes) {
      for (const entry of meshes.values()) {
        const m = entry.mesh;
        if (m && m.visible && m.parent && !m.userData.cvIsoContext) out.push(m);
      }
    }
    return out;
  }

  function anchorOccluded(anchor, meshes) {
    _dir.copy(anchor).sub(camera.position);
    const dist = _dir.length();
    if (dist < 1e-6) return false;
    _dir.divideScalar(dist);
    raycaster.set(camera.position, _dir);
    raycaster.near = 0;
    raycaster.far = dist;
    const hits = raycaster.intersectObjects(meshes, false);
    for (const h of hits) {
      const mats = Array.isArray(h.object.material) ? h.object.material : [h.object.material];
      // See-through materials (e.g. glass) don't hide what's behind them.
      if (mats.length && mats.every(mt => mt && mt.transparent && mt.opacity < 0.5)) continue;
      return h.distance < dist - OCCLUSION_EPS;
    }
    return false;
  }

  function labelEls() {
    const out = [];
    const g = document.getElementById('v014-2d-labels');
    if (g) out.push(...g.children);
    const t = document.getElementById('chipcad-text-labels');
    if (t) out.push(...t.querySelectorAll('.ctl-box'));
    return out;
  }

  function updateOcclusion(force) {
    const els = labelEls();
    if (!els.length) { occStats = { total: 0, hidden: 0 }; return; }
    if (!force) {
      const key = camera.position.x.toFixed(3) + ',' + camera.position.y.toFixed(3) + ',' + camera.position.z.toFixed(3) + '|' +
        camera.quaternion.x.toFixed(4) + ',' + camera.quaternion.y.toFixed(4) + ',' + camera.quaternion.z.toFixed(4) + '|' +
        view.labels + view.hideBack + '|' + els.length;
      if (key === lastOccKey) return;
      lastOccKey = key;
    }
    let hidden = 0;
    const active = view.labels && view.hideBack;
    const meshes = active ? solidMeshes() : [];
    for (const el of els) {
      let occ = false;
      if (active && el.dataset.lx !== undefined) {
        _anchor.set(Number(el.dataset.lx), Number(el.dataset.ly), Number(el.dataset.lz));
        if (el.dataset.nx !== undefined) {
          _n.set(Number(el.dataset.nx), Number(el.dataset.ny), Number(el.dataset.nz));
          if (_n.lengthSq() > 1e-9 && _n.dot(_dir.copy(_anchor).sub(camera.position)) > 0) occ = true; // faces away
        }
        if (!occ) occ = anchorOccluded(_anchor, meshes);
      }
      if (el.classList.contains('cv-occluded') !== occ) el.classList.toggle('cv-occluded', occ);
      if (occ) hidden++;
    }
    occStats = { total: els.length, hidden };
  }

  // The label layer is rebuilt every animation frame by v0.1.4; re-apply occlusion right
  // after each rebuild (microtask, before paint) so hidden labels never flash.
  const labelRoot = document.getElementById('v014-2d-labels');
  if (labelRoot) {
    new MutationObserver(() => { updateOcclusion(true); updateHiddenPartAnnotations(); }).observe(labelRoot, { childList: true });
  }
  const watchTextLabels = () => {
    const textRoot = document.getElementById('chipcad-text-labels');
    if (!textRoot) { setTimeout(watchTextLabels, 80); return; }
    new MutationObserver(() => { updateOcclusion(true); updateHiddenPartAnnotations(); }).observe(textRoot, { childList: true });
  };
  watchTextLabels();



  // ---------------- Isolate Fade slider ----------------
  function isoFadeLabel(f) {
    if (f <= 0) return 'Hidden 0%';
    if (f <= 15) return 'Skeleton ' + f + '%';
    if (f >= 100) return 'Solid 100%';
    return 'Ghost ' + f + '%';
  }
  // Compact readout for the top pill: just the percentage (mode name lives in the tooltip).
  function isoFadePct(f) { return Math.round(f) + '%'; }
  // Single-row top mode bar: every active mode pill (Isolate, Interact, later Section / Exploded)
  // sits side by side in one horizontal line at the top of the viewport.
  const modeBar = document.createElement('div');
  modeBar.id = 'cv-mode-bar';
  modeBar.className = 'cv-mode-bar';
  modeBar.setAttribute('aria-label', 'Active view modes');
  document.getElementById('viewport-wrap')?.appendChild(modeBar);
  const pill = document.createElement('div');
  pill.id = 'cv-iso-pill';
  pill.className = 'cv-iso-pill hidden';
  const FADE_TITLE = 'How the other (non-isolated) parts are shown: 0% Hidden, 1-15% Skeleton, 16-99% Ghost, 100% Solid';
  pill.innerHTML = '<span class="cv-iso-pill-text" id="cv-iso-pill-text">Isolated</span>'
    + '<span class="cv-iso-pill-fade"><span class="cv-iso-pill-lbl">Others:</span>'
    + '<input type="range" id="cv-iso-pill-fade" min="0" max="100" step="1" value="12" aria-label="Other parts visibility while isolated" title="' + FADE_TITLE + '">'
    + '<span class="cv-iso-pill-val" id="cv-iso-pill-val" title="' + FADE_TITLE + '">Skeleton 12%</span></span>'
    + '<button type="button" id="cv-iso-pill-btn" title="Unisolate: restore the visibility from before Isolate">Unisolate</button>';
  modeBar.appendChild(pill);
  // Keep other top mode banners (Interact Mode) in the same single row.
  function adoptModeBanners() {
    const wrap = document.getElementById('viewport-wrap');
    if (!wrap) return;
    for (const el of wrap.querySelectorAll(':scope > .interact-banner')) modeBar.appendChild(el);
  }
  adoptModeBanners();
  const wrapEl = document.getElementById('viewport-wrap');
  if (wrapEl) new MutationObserver(adoptModeBanners).observe(wrapEl, { childList: true });
  const pillFade = pill.querySelector('#cv-iso-pill-fade');
  for (const ev of ['pointerdown', 'mousedown', 'pointermove', 'mousemove', 'wheel', 'dblclick', 'click', 'contextmenu', 'keydown', 'keyup']) {
    pillFade.addEventListener(ev, (e) => e.stopPropagation());
  }
  pillFade.addEventListener('input', (e) => {
    applyFade(Number(e.target.value));
  });
  for (const ev of ['pointerdown', 'mousedown', 'wheel', 'dblclick']) pill.addEventListener(ev, (e) => e.stopPropagation());
  async function doUnisolate() {
    if (C.unisolate) await C.unisolate();
    syncIsolateUi();
    ownerCache.sig = '';
    updateHiddenPartAnnotations();
  }
  pill.querySelector('#cv-iso-pill-btn').addEventListener('click', doUnisolate);

  function syncIsolateUi() {
    const st = C.getIsolateState ? C.getIsolateState() : null;
    const active = !!(st && st.active);
    pill.classList.toggle('hidden', !active);
    if (active) {
      const txt = 'Isolated: ' + (st.name || 'part');
      const t = $('cv-iso-pill-text');
      t.textContent = txt;
      t.title = txt;
    }
    if (st) {
      const sl = $('cv-iso-pill-fade');
      if (sl && document.activeElement !== sl) sl.value = String(st.fade);
      const val = $('cv-iso-pill-val');
      if (val) { val.textContent = isoFadePct(st.fade); val.title = FADE_TITLE + ' — now: ' + isoFadeLabel(st.fade); }
    }
  }
  function applyFade(f) {
    if (!Number.isFinite(f)) return;
    const val = $('cv-iso-pill-val');
    if (val) { val.textContent = isoFadePct(f); val.title = FADE_TITLE + ' — now: ' + isoFadeLabel(f); }
    C.setIsolateFade && C.setIsolateFade(f);
    ownerCache.sig = '';
    updateHiddenPartAnnotations();
  }

  // ---------------- Hidden-part binding for labels & measurements ----------------
  // Annotations follow the parts they belong to: explicit partId(s) if stored, otherwise the
  // part(s) whose world bounding box (expanded by OWNER_TOL mm) is nearest to the anchor /
  // dimension endpoints. When every owning part is hidden (e.g. Isolate), the annotation hides.
  const OWNER_TOL = 35;
  const OCCLUSION_EPS = 45;
  let ownerCache = { sig: '', parts: [] };

  function partBoxes() {
    const st = C.getState();
    const parts = (st && st.parts) || [];
    const meshes = C.getPartMeshes ? C.getPartMeshes() : new Map();
    const sig = parts.map(p => p.id + ':' + (p.visible ? 1 : 0) + ':' + (meshes.has(p.id) ? 1 : 0)).join(',') + '|' + (st && st.scene_meta && st.scene_meta.partHierarchy ? JSON.stringify(st.scene_meta.partHierarchy.hidden || {}) : '');
    if (sig === ownerCache.sig) return ownerCache.parts;
    const out = [];
    for (const p of parts) {
      let box = null;
      if (Array.isArray(p.bbox_min) && Array.isArray(p.bbox_max)) {
        box = new THREE.Box3(new THREE.Vector3().fromArray(p.bbox_min), new THREE.Vector3().fromArray(p.bbox_max));
      } else {
        const e = meshes.get(p.id);
        if (e && e.mesh) { e.mesh.updateWorldMatrix(true, false); box = new THREE.Box3().setFromObject(e.mesh); }
      }
      if (!box || box.isEmpty()) continue;
      const shown = !!p.visible && meshes.has(p.id) && meshes.get(p.id).mesh.visible !== false;
      out.push({ id: String(p.id), name: p.name || '', box, shown });
    }
    ownerCache = { sig, parts: out };
    lastOccKey = '';
    return out;
  }

  function ownersOfPoint(pt, boxes) {
    // returns array of part ids that own this point
    let best = Infinity; const owners = [];
    for (const pb of boxes) {
      const d = pb.box.distanceToPoint(pt);
      if (d > OWNER_TOL) continue;
      if (d < best - 0.5) { best = d; owners.length = 0; owners.push(pb); }
      else if (Math.abs(d - best) <= 0.5) owners.push(pb);
    }
    if (!owners.length) {
      // nothing within tolerance: fall back to the single nearest part
      let nb = null, nd = Infinity;
      for (const pb of boxes) { const d = pb.box.distanceToPoint(pt); if (d < nd) { nd = d; nb = pb; } }
      if (nb) owners.push(nb);
    }
    return owners;
  }

  function ownersVisible(owners) {
    if (!owners.length) return true;
    return owners.some(o => o.shown);
  }

  function explicitOwners(ids, boxes) {
    const set = new Set(ids.map(String));
    return boxes.filter(b => set.has(b.id));
  }

  const _p = new THREE.Vector3();
  function labelHiddenByParts(el, boxes) {
    if (!boxes.length || el.dataset.lx === undefined) return false;
    if (!boxes.some(b => !b.shown)) return false; // everything visible: nothing to hide
    let ids = null;
    if (el.dataset.partIds) ids = el.dataset.partIds.split(',').filter(Boolean);
    else if (el.dataset.partId !== undefined) ids = [el.dataset.partId];
    if (ids && ids.length) {
      const owners = explicitOwners(ids, boxes);
      if (owners.length) return !ownersVisible(owners);
    }
    _p.set(Number(el.dataset.lx), Number(el.dataset.ly), Number(el.dataset.lz));
    return !ownersVisible(ownersOfPoint(_p, boxes));
  }

  function dimHiddenByParts(d, boxes) {
    if (!d || !boxes.length || !boxes.some(b => !b.shown)) return false;
    const pid = d.partId ?? d.part_id;
    const pids = d.partIds ?? d.part_ids;
    const ids = Array.isArray(pids) ? pids : (pid != null ? [pid] : null);
    if (ids && ids.length) {
      const owners = explicitOwners(ids, boxes);
      if (owners.length) return !ownersVisible(owners);
    }
    const pts = [];
    if (d.p1 && d.p1.isVector3) pts.push(d.p1); else if (Array.isArray(d.p1)) pts.push(new THREE.Vector3().fromArray(d.p1));
    if (d.p2 && d.p2.isVector3) pts.push(d.p2); else if (Array.isArray(d.p2)) pts.push(new THREE.Vector3().fromArray(d.p2));
    if (d.radial && d.center && d.center.isVector3) pts.push(d.center);
    if (!pts.length) return false;
    // every endpoint's owning part(s) must still be visible
    for (const pt of pts) if (!ownersVisible(ownersOfPoint(pt, boxes))) return true;
    return false;
  }

  function updateHiddenPartAnnotations() {
    const boxes = partBoxes();
    for (const el of labelEls()) {
      const hide = labelHiddenByParts(el, boxes);
      if (el.classList.contains('cv-part-hidden') !== hide) el.classList.toggle('cv-part-hidden', hide);
    }
    const g = C.getDimsGroup && C.getDimsGroup();
    const cache = new Map();
    const dimHide = (d) => { if (!cache.has(d)) cache.set(d, dimHiddenByParts(d, boxes)); return cache.get(d); };
    if (g) {
      for (const ch of g.children) {
        const d = ch.userData.cvPlacedDim;
        let hide = false;
        if (d) hide = dimHide(d);
        else if (ch.userData.cvLivePartId != null && boxes.some(b => !b.shown)) {
          const o = explicitOwners([ch.userData.cvLivePartId], boxes);
          hide = o.length ? !ownersVisible(o) : false;
        }
        if (ch.visible === hide) ch.visible = !hide;
      }
    }
    for (const el of document.querySelectorAll('.placed-dim-badge, .live-dim-pill')) {
      let hide = false;
      if (el._cvPlacedDim) hide = dimHide(el._cvPlacedDim);
      else if (el._cvLivePartId != null && boxes.some(b => !b.shown)) {
        const o = explicitOwners([el._cvLivePartId], boxes);
        hide = o.length ? !ownersVisible(o) : false;
      }
      if (el.classList.contains('cv-part-hidden') !== hide) el.classList.toggle('cv-part-hidden', hide);
    }
  }

  function frame() {
    stepCamera();
    applyMeasurementsVisibility();
    updateOcclusion(false);
    updateHiddenPartAnnotations();
    const gRow = panel.querySelector('[data-cv-toggle="grid"]'), aRow = panel.querySelector('[data-cv-toggle="axes"]');
    if (gRow && gRow.classList.contains('off') === gridOn()) syncUi();
    else if (aRow && aRow.classList.contains('off') === axesOn()) syncUi();
    else if (panel.querySelector('[data-cv-toggle="edges"]')?.classList.contains('off') === edgesOn()) syncUi();
    else if (panel.querySelector('[data-cv-toggle="liveDims"]')?.classList.contains('off') === liveDimsOn()) syncUi();
    else if (panel.querySelector('[data-cv-toggle="autoDims"]')?.classList.contains('off') === autoDimsOn()) syncUi();
    else syncDisplayUi();
    renderSavedViews(false);
    syncIsolateUi();
    requestAnimationFrame(frame);
  }

  // ---------------- Scenes (SketchUp-style saved views) ----------------
  // Stored in scene_meta.scenes; legacy scene_meta.savedViews is read as a fallback and kept mirrored.
  function getSavedViews() {
    const st = C.getState();
    const m = st && st.scene_meta;
    if (!m) return [];
    const arr = Array.isArray(m.scenes) ? m.scenes : (Array.isArray(m.savedViews) ? m.savedViews : []);
    return arr.filter(v => v && typeof v === 'object' && v.name);
  }
  async function postMeta(cur) {
    try { await fetch('/api/scene/meta', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cur) }); } catch (_) {}
  }
  async function writeSavedViews(list) {
    const st = C.getState();
    if (!st) return;
    const cur = (st.scene_meta && typeof st.scene_meta === 'object') ? { ...st.scene_meta } : {};
    cur.scenes = list;
    cur.savedViews = list;
    st.scene_meta = cur;
    await postMeta(cur);
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  const ICON_UPDATE = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>';
  const ICON_RENAME = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';

  let renamingId = null;
  let lastListSig = null;
  // CC-145: Scene Edit Mode state ({ id, wasViewCollapsed, wasScenesCollapsed, original }).
  let sceneEdit = null;
  function renderSavedViews(force) {
    const list = getSavedViews();
    if (sceneEdit && !list.some(v => v.id === sceneEdit.id)) finishSceneEditUi(); // edited scene vanished
    const sig = JSON.stringify(list.map(v => v.id + ':' + v.name)) + '|' + renamingId + '|' + (sceneEdit ? 'edit:' + sceneEdit.id : '');
    if (!force && sig === lastListSig) return;
    lastListSig = sig;
    const box = $('cvp-saved-list');
    updateScenesCount();
    requestAnimationFrame(fitScenesList);
    if (sceneEdit) { renderSceneEditPanel(box, list.find(v => v.id === sceneEdit.id)); return; }
    if (!list.length) { box.innerHTML = '<div class="cvp-empty">No scenes yet</div>'; return; }
    box.innerHTML = list.map((v, i) => {
      if (v.id === renamingId) {
        return '<div class="cvp-saved-row renaming"><input type="text" class="cvp-rename-input" data-cv-rename-id="' + esc(v.id) + '" maxlength="40" value="' + esc(v.name) + '" autocomplete="off" spellcheck="false"></div>';
      }
      return '<div class="cvp-saved-row" draggable="true" data-cv-scene-id="' + esc(v.id) + '" data-cv-index="' + i + '">' +
        '<span class="cvp-drag-handle" title="Drag to reorder (or right-click for scene options)" aria-hidden="true">&#8942;&#8942;</span>' +
        '<button type="button" class="cvp-saved-name" data-cv-restore="' + esc(v.id) + '" title="Restore this scene (camera, eye toggles, part visibility, layer visibility). Double-click to rename. Right-click for more options.">' + esc(v.name) + '</button>' +
        '<button type="button" class="cvp-saved-act" data-cv-rename="' + esc(v.id) + '" title="Edit scene (name, View toggles, camera)">' + ICON_RENAME + '</button>' +
        '</div>';
    }).join('');
    if (renamingId) {
      const inp = box.querySelector('.cvp-rename-input');
      if (inp) { setTimeout(() => { inp.focus(); inp.select(); }, 0); }
    }
  }

  function captureView(name, id) {
    const st = C.getState();
    const parts = {};
    for (const p of (st && st.parts) || []) parts[String(p.id)] = !!p.visible;
    const ph = st && st.scene_meta && st.scene_meta.partHierarchy;
    return {
      id: id || ('sc_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)),
      name,
      camera: { position: camera.position.toArray(), target: controls.target.toArray(), up: camera.up.toArray() },
      parts,
      hierHidden: ph && ph.hidden ? { ...ph.hidden } : {},
      labels: view.labels,
      measurements: view.measurements,
      hideBack: view.hideBack,
      grid: gridOn(),
      axes: axesOn(),
      section: window.ChipCADSection ? window.ChipCADSection.capture() : undefined,
      isolateFade: C.getIsolateState ? C.getIsolateState().fade : undefined,
      explode: window.ChipCADExplode ? window.ChipCADExplode.capture() : undefined,
      // CC-145: display style (Edges eye toggle + Colors / Materials mode).
      edges: edgesOn(),
      displayMode: displayMode(),
      // CC-166: Interact joint positions (door hinge angles, drawer slide extension)
      // so the scene comes back exactly as it was captured.
      interact: captureInteractJoints(),
      // Layers: remember which layers were visible when this scene was captured.
      layers: window.ChipCADLayers ? window.ChipCADLayers.captureVisibility() : undefined,
    };
  }

  // CC-166: snapshot of every Interact joint's current position ({ joints: { key: t } }).
  function captureInteractJoints() {
    const I = window.ChipCADInteract;
    if (!I) return undefined;
    try {
      if (typeof I.captureJoints === 'function') return I.captureJoints();
      if (typeof I.capture === 'function') return I.capture();
    } catch (_) {}
    return undefined;
  }

  // CC-166: read a scene's saved joint positions. Scenes captured before joint
  // positions were saved have no field, which means "everything closed".
  function sceneInteractSnapshot(v) {
    if (!v || typeof v !== 'object') return null;
    if (v.interact != null) return v.interact;
    if (v.jointPositions != null) return v.jointPositions;
    if (v.interactJoints != null) return v.interactJoints;
    if (v.joints && typeof v.joints === 'object') {
      // Only treat as positions if the values are numbers / {t}, not joint definitions ({type}).
      const vals = Object.values(v.joints);
      if (vals.length && vals.every(x => typeof x === 'number' || (x && typeof x === 'object' && typeof x.type !== 'string'))) return v.joints;
    }
    return null;
  }

  function restoreInteractJoints(v) {
    const I = window.ChipCADInteract;
    if (!I) return;
    const snap = sceneInteractSnapshot(v);
    try {
      if (typeof I.restoreJoints === 'function') I.restoreJoints(snap);
      else if (typeof I.restore === 'function') I.restore(snap);
    } catch (_) {}
  }

  async function saveCurrentView(name) {
    name = String(name || '').trim();
    if (!name) return null;
    const list = getSavedViews().filter(v => v.name !== name);
    const v = captureView(name);
    list.push(v);
    await writeSavedViews(list);
    renderSavedViews(true);
    if (C.showToast) C.showToast('Captured scene "' + name + '"');
    return v;
  }

  async function updateScene(id) {
    const list = getSavedViews();
    const i = list.findIndex(v => v.id === id);
    if (i < 0) return false;
    list[i] = captureView(list[i].name, list[i].id);
    await writeSavedViews(list);
    renderSavedViews(true);
    if (C.showToast) C.showToast('Updated scene "' + list[i].name + '"');
    return true;
  }

  async function renameScene(id, name) {
    name = String(name || '').trim();
    renamingId = null;
    const list = getSavedViews();
    const v = list.find(x => x.id === id);
    if (v && name) { v.name = name; await writeSavedViews(list); }
    renderSavedViews(true);
  }

  async function restoreView(id) {
    const v = getSavedViews().find(x => x.id === id);
    if (!v) return false;
    let changed = false;
    const st = C.getState();
    if (v.parts && st) {
      for (const p of st.parts || []) {
        const want = v.parts[String(p.id)];
        if (want === undefined || !!p.visible === !!want) continue;
        try { await fetch('/api/parts/' + p.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visible: !!want }) }); changed = true; } catch (_) {}
      }
    }
    if (v.hierHidden && typeof v.hierHidden === 'object') {
      const s2 = C.getState();
      const cur = (s2 && s2.scene_meta && typeof s2.scene_meta === 'object') ? { ...s2.scene_meta } : {};
      const ph = Object.assign({ parents: {}, assemblies: [], collapsed: {} }, cur.partHierarchy || {});
      if (JSON.stringify(ph.hidden || {}) !== JSON.stringify(v.hierHidden)) {
        ph.hidden = { ...v.hierHidden };
        cur.partHierarchy = ph;
        s2.scene_meta = cur;
        await postMeta(cur);
        changed = true;
      }
    }
    if (changed) {
      try { const next = await (await fetch('/api/state', { cache: 'no-store' })).json(); C.applyState(next); } catch (_) {}
    }
    if (typeof v.labels === 'boolean') view.labels = v.labels;
    if (typeof v.measurements === 'boolean') view.measurements = v.measurements;
    if (typeof v.hideBack === 'boolean') view.hideBack = v.hideBack;
    if (typeof v.grid === 'boolean' && v.grid !== gridOn()) document.getElementById('toggle-grid')?.click();
    if (typeof v.axes === 'boolean' && v.axes !== axesOn()) document.getElementById('toggle-axes')?.click();
    if (typeof v.edges === 'boolean' && v.edges !== edgesOn()) document.getElementById('toggle-edges')?.click();
    if (typeof v.displayMode === 'string' && v.displayMode !== displayMode()) document.querySelector('[data-dmode="' + v.displayMode + '"]')?.click();
    persistLocal(); syncUi();
    if (typeof v.isolateFade === 'number' && Number.isFinite(v.isolateFade) && C.setIsolateFade) { C.setIsolateFade(v.isolateFade); syncIsolateUi(); }
    if (v.section && window.ChipCADSection) { try { window.ChipCADSection.restore(v.section); } catch (_) {} }
    else if (!v.section && window.ChipCADSection && window.ChipCADSection.getState().enabled) { try { window.ChipCADSection.setEnabled(false); } catch (_) {} }
    // Exploded View: scenes saved before it existed restore as assembled (explode off).
    if (window.ChipCADExplode) { try { window.ChipCADExplode.restore(v.explode || null); } catch (_) {} }
    // CC-166: put doors / drawers back where they were when this scene was captured
    // (scenes without saved joint positions restore fully closed). Applied after the
    // Exploded View restore; explode offsets are composed on top at render time.
    restoreInteractJoints(v);
    if (v.layers && window.ChipCADLayers) {
      try { await window.ChipCADLayers.restoreVisibility(v.layers); } catch (_) {}
    }
    if (v.camera && Array.isArray(v.camera.position) && Array.isArray(v.camera.target)) {
      animateCamera(new THREE.Vector3().fromArray(v.camera.position), new THREE.Vector3().fromArray(v.camera.target),
        Array.isArray(v.camera.up) ? new THREE.Vector3().fromArray(v.camera.up) : new THREE.Vector3(0, 0, 1));
    }
    updateOcclusion(true);
    return true;
  }

  async function deleteView(id) {
    await writeSavedViews(getSavedViews().filter(v => v.id !== id));
    renderSavedViews(true);
  }

  const form = $('cvp-save-form'), nameInp = $('cvp-save-name');
  $('cvp-save').addEventListener('click', (e) => {
    e.stopPropagation();
    if (view.scenesCollapsed) setScenesCollapsed(false, true); // capturing needs the form visible
    form.classList.remove('hidden');
    // Scenes can be drag-reordered, so default names never carry a numeric prefix.
    {
      const taken = new Set(getSavedViews().map(v => String(v.name)));
      let nm = 'New Scene', n = 2;
      while (taken.has(nm)) nm = 'New Scene ' + (n++);
      nameInp.value = nm;
    }
    setTimeout(() => { nameInp.focus(); nameInp.select(); }, 0);
  });
  function closeForm() { form.classList.add('hidden'); }
  async function commitForm() {
    const n = nameInp.value.trim();
    if (!n) { nameInp.focus(); return; }
    closeForm();
    await saveCurrentView(n);
  }
  $('cvp-save-ok').addEventListener('click', commitForm);
  $('cvp-save-cancel').addEventListener('click', closeForm);
  for (const inp of [nameInp]) {
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); commitForm(); }
      else if (e.key === 'Escape') { e.preventDefault(); closeForm(); }
    });
    inp.addEventListener('keyup', (e) => e.stopPropagation());
    inp.addEventListener('keypress', (e) => e.stopPropagation());
  }
  const listBox = $('cvp-saved-list');
  listBox.addEventListener('click', (e) => {
    const upd = e.target.closest('[data-cv-update]');
    if (upd) { updateScene(upd.dataset.cvUpdate); return; }
    const ren = e.target.closest('[data-cv-rename]');
    if (ren) { editScene(ren.dataset.cvRename); return; }
    const r = e.target.closest('[data-cv-restore]');
    if (r) restoreView(r.dataset.cvRestore);
  });
  listBox.addEventListener('dblclick', (e) => {
    const r = e.target.closest('[data-cv-restore]');
    if (r) { renamingId = r.dataset.cvRestore; renderSavedViews(true); }
  });
  listBox.addEventListener('keydown', (e) => {
    const inp = e.target.closest('.cvp-rename-input');
    if (!inp) return;
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); renameScene(inp.dataset.cvRenameId, inp.value); }
    else if (e.key === 'Escape') { e.preventDefault(); renamingId = null; renderSavedViews(true); }
  });
  listBox.addEventListener('keyup', (e) => { if (e.target.closest('.cvp-rename-input')) e.stopPropagation(); });
  listBox.addEventListener('focusout', (e) => {
    const inp = e.target.closest && e.target.closest('.cvp-rename-input');
    if (inp && renamingId === inp.dataset.cvRenameId) renameScene(inp.dataset.cvRenameId, inp.value);
  });

  // ---------------- CC-145: Scene Edit Mode, right-click menu, drag reorder ----------------
  function renderSceneEditPanel(box, v) {
    if (!v) return;
    const existing = box.querySelector('#cvp-scene-edit-name');
    if (existing && existing.dataset.cvEditId === String(v.id)) return; // keep what the user is typing
    box.innerHTML = '<div class="cvp-scene-edit" id="cvp-scene-edit">' +
      '<div class="cvp-scene-edit-orig" title="' + esc(v.name) + '">Editing <b>' + esc(v.name) + '</b></div>' +
      '<label class="cvp-scene-edit-lbl" for="cvp-scene-edit-name">Name</label>' +
      '<input type="text" class="cvp-scene-edit-input" id="cvp-scene-edit-name" data-cv-edit-id="' + esc(v.id) + '" maxlength="40" value="' + esc(v.name) + '" autocomplete="off" spellcheck="false">' +
      '<div class="cvp-scene-edit-hint">Adjust View toggles or camera above, then Save.</div>' +
      '<div class="cvp-scene-edit-btns">' +
        '<button type="button" class="cvp-scene-edit-save" id="cvp-scene-edit-save" title="Recapture & Save: save the name and the current view, toggles and camera into this scene (Enter)">Save</button>' +
        '<button type="button" class="cvp-scene-edit-cancel" id="cvp-scene-edit-cancel" title="Discard changes (Esc)">Cancel</button>' +
      '</div>' +
    '</div>';
    const inp = box.querySelector('#cvp-scene-edit-name');
    if (inp) setTimeout(() => { try { inp.focus(); inp.select(); } catch (_) {} }, 0);
  }
  function setViewCollapsedRaw(c) { view.collapsed = !!c; syncUi(); } // temporary, not remembered
  function setSceneEditChrome(on) {
    scenesPanel.classList.toggle('cvp-editing', !!on);
    const badge = $('cvp-scene-edit-badge');
    if (badge) badge.classList.toggle('hidden', !on);
  }
  function flashScene(id) {
    requestAnimationFrame(() => {
      const row = listBox.querySelector('.cvp-saved-row[data-cv-scene-id="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]');
      if (!row) return;
      try { row.scrollIntoView({ block: 'nearest' }); } catch (_) {}
      row.classList.add('cvp-flash');
      setTimeout(() => row.classList.remove('cvp-flash'), 2200);
    });
  }
  // Leave edit mode UI and put View / Scenes collapse states back the way they were.
  function finishSceneEditUi() {
    const ed = sceneEdit;
    sceneEdit = null;
    setSceneEditChrome(false);
    if (ed) {
      if (!!view.collapsed !== !!ed.wasViewCollapsed) setViewCollapsedRaw(ed.wasViewCollapsed);
      if (view.scenesCollapsed !== !!ed.wasScenesCollapsed) setScenesCollapsed(ed.wasScenesCollapsed, false);
    }
    renderSavedViews(true);
    if (ed) flashScene(ed.id);
    return ed;
  }

  async function editScene(id) {
    closeSceneMenu();
    const v = getSavedViews().find(x => x.id === id);
    if (!v) return false;
    if (sceneEdit) {
      if (sceneEdit.id === id) return true;
      await cancelSceneEdit();
    }
    renamingId = null;
    closeForm();
    sceneEdit = {
      id,
      wasViewCollapsed: !!view.collapsed,
      wasScenesCollapsed: !!view.scenesCollapsed,
      original: JSON.parse(JSON.stringify(v)),
    };
    setSceneEditChrome(true);
    if (view.scenesCollapsed) setScenesCollapsed(false, false);
    if (view.collapsed) setViewCollapsedRaw(false); // auto-expand View so its toggles are right there
    renderSavedViews(true);
    await restoreView(id);
    return true;
  }

  async function saveSceneEdit(name) {
    if (!sceneEdit) return false;
    const id = sceneEdit.id;
    const inp = $('cvp-scene-edit-name');
    let nm = String(name != null ? name : (inp ? inp.value : '')).trim();
    const list = getSavedViews();
    const i = list.findIndex(x => x.id === id);
    if (i < 0) { finishSceneEditUi(); return false; }
    if (!nm) nm = list[i].name;
    list[i] = captureView(nm, id);
    await writeSavedViews(list);
    finishSceneEditUi();
    if (C.showToast) C.showToast('Saved scene "' + nm + '"');
    return true;
  }

  async function cancelSceneEdit() {
    if (!sceneEdit) return false;
    const ed = sceneEdit;
    const list = getSavedViews();
    const i = list.findIndex(x => x.id === ed.id);
    if (i >= 0 && ed.original) { list[i] = JSON.parse(JSON.stringify(ed.original)); await writeSavedViews(list); }
    finishSceneEditUi();
    if (i >= 0) await restoreView(ed.id); // put the scene's original settings back on screen
    return true;
  }

  listBox.addEventListener('click', (e) => {
    if (e.target.closest('#cvp-scene-edit-save')) { saveSceneEdit(); return; }
    if (e.target.closest('#cvp-scene-edit-cancel')) { cancelSceneEdit(); }
  });
  for (const ev of ['keydown', 'keyup', 'keypress']) {
    listBox.addEventListener(ev, (e) => {
      const inp = e.target.closest && e.target.closest('#cvp-scene-edit-name');
      if (!inp) return;
      e.stopPropagation();
      if (ev !== 'keydown') return;
      if (e.key === 'Enter') { e.preventDefault(); saveSceneEdit(); }
      else if (e.key === 'Escape') { e.preventDefault(); cancelSceneEdit(); }
    });
  }

  // ---- Reordering ----
  async function reorderScene(fromIndex, toIndex) {
    const list = getSavedViews();
    fromIndex = Number(fromIndex); toIndex = Number(toIndex);
    if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex)) return false;
    if (fromIndex < 0 || fromIndex >= list.length) return false;
    toIndex = Math.max(0, Math.min(list.length - 1, toIndex));
    if (fromIndex === toIndex) return true;
    const [moved] = list.splice(fromIndex, 1);
    list.splice(toIndex, 0, moved);
    await writeSavedViews(list);
    renderSavedViews(true);
    return true;
  }
  async function moveSceneToTop(id) {
    const from = getSavedViews().findIndex(v => v.id === id);
    if (from < 0) return false;
    const ok = await reorderScene(from, 0);
    if (ok && from > 0 && C.showToast) C.showToast('Moved scene to top');
    return ok;
  }

  let dragId = null;
  function clearDropMarks() {
    listBox.querySelectorAll('.cvp-drop-before, .cvp-drop-after, .cvp-dragging').forEach(el => el.classList.remove('cvp-drop-before', 'cvp-drop-after', 'cvp-dragging'));
  }
  listBox.addEventListener('dragstart', (e) => {
    const row = e.target.closest && e.target.closest('.cvp-saved-row[draggable="true"]');
    if (!row || sceneEdit) { e.preventDefault(); return; }
    closeSceneMenu();
    dragId = row.dataset.cvSceneId;
    row.classList.add('cvp-dragging');
    try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId); } catch (_) {}
  });
  listBox.addEventListener('dragover', (e) => {
    if (!dragId) return;
    e.preventDefault();
    try { e.dataTransfer.dropEffect = 'move'; } catch (_) {}
    const row = e.target.closest && e.target.closest('.cvp-saved-row[draggable="true"]');
    listBox.querySelectorAll('.cvp-drop-before, .cvp-drop-after').forEach(el => { if (el !== row) el.classList.remove('cvp-drop-before', 'cvp-drop-after'); });
    if (!row) return;
    const r = row.getBoundingClientRect();
    const after = e.clientY > r.top + r.height / 2;
    row.classList.toggle('cvp-drop-after', after);
    row.classList.toggle('cvp-drop-before', !after);
  });
  listBox.addEventListener('dragleave', (e) => {
    if (e.target === listBox) listBox.querySelectorAll('.cvp-drop-before, .cvp-drop-after').forEach(el => el.classList.remove('cvp-drop-before', 'cvp-drop-after'));
  });
  listBox.addEventListener('drop', (e) => {
    if (!dragId) return;
    e.preventDefault();
    const fromId = dragId;
    dragId = null;
    const row = e.target.closest && e.target.closest('.cvp-saved-row[draggable="true"]');
    let target = null;
    if (row) {
      const r = row.getBoundingClientRect();
      target = { id: row.dataset.cvSceneId, after: e.clientY > r.top + r.height / 2 };
    } else {
      const rows = [...listBox.querySelectorAll('.cvp-saved-row[draggable="true"]')];
      if (rows.length) target = { id: rows[rows.length - 1].dataset.cvSceneId, after: true };
    }
    clearDropMarks();
    if (!target || target.id === fromId) return;
    const list = getSavedViews();
    const from = list.findIndex(v => v.id === fromId);
    if (from < 0) return;
    const [moved] = list.splice(from, 1);
    let ti = list.findIndex(v => v.id === target.id);
    if (ti < 0) { list.splice(from, 0, moved); return; }
    if (target.after) ti += 1;
    list.splice(ti, 0, moved);
    writeSavedViews(list).then(() => renderSavedViews(true));
  });
  listBox.addEventListener('dragend', () => { dragId = null; clearDropMarks(); });

  // ---- Right-click context menu ----
  let sceneMenu = null;
  function closeSceneMenu() {
    if (!sceneMenu) return;
    sceneMenu.remove();
    sceneMenu = null;
    document.removeEventListener('pointerdown', onMenuOutside, true);
    document.removeEventListener('keydown', onMenuKey, true);
    window.removeEventListener('scroll', closeSceneMenu, true);
    window.removeEventListener('wheel', closeSceneMenu, true);
    window.removeEventListener('resize', closeSceneMenu);
  }
  function onMenuOutside(e) { if (sceneMenu && !sceneMenu.contains(e.target)) closeSceneMenu(); }
  function onMenuKey(e) { if (e.key === 'Escape') { e.stopPropagation(); closeSceneMenu(); } }
  function openSceneMenu(id, x, y) {
    closeSceneMenu();
    const v = getSavedViews().find(s => s.id === id);
    if (!v) return;
    const m = document.createElement('div');
    m.className = 'cvp-scene-menu';
    m.id = 'cvp-scene-menu';
    m.setAttribute('role', 'menu');
    m.dataset.cvSceneId = id;
    m.innerHTML =
      '<button type="button" role="menuitem" data-cv-menu="edit">Edit Scene</button>' +
      '<button type="button" role="menuitem" data-cv-menu="recapture">Recapture View</button>' +
      '<button type="button" role="menuitem" data-cv-menu="top">Move to Top</button>' +
      '<div class="cvp-scene-menu-sep"></div>' +
      '<button type="button" role="menuitem" class="danger" data-cv-menu="delete">Delete Scene</button>';
    document.body.appendChild(m);
    const w = m.offsetWidth, h = m.offsetHeight;
    m.style.left = Math.max(4, Math.min(x, window.innerWidth - w - 4)) + 'px';
    m.style.top = Math.max(4, Math.min(y, window.innerHeight - h - 4)) + 'px';
    for (const ev of ['pointerdown', 'mousedown', 'wheel', 'contextmenu']) m.addEventListener(ev, (e) => { e.stopPropagation(); if (ev === 'contextmenu') e.preventDefault(); });
    m.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-cv-menu]');
      if (!b) return;
      const act = b.dataset.cvMenu;
      closeSceneMenu();
      if (act === 'edit') editScene(id);
      else if (act === 'recapture') updateScene(id);
      else if (act === 'top') moveSceneToTop(id);
      else if (act === 'delete') {
        await deleteView(id);
        if (C.showToast) C.showToast('Deleted scene "' + v.name + '"');
      }
    });
    sceneMenu = m;
    setTimeout(() => {
      if (sceneMenu !== m) return;
      document.addEventListener('pointerdown', onMenuOutside, true);
      document.addEventListener('keydown', onMenuKey, true);
      window.addEventListener('scroll', closeSceneMenu, true);
      window.addEventListener('wheel', closeSceneMenu, true);
      window.addEventListener('resize', closeSceneMenu);
    }, 0);
  }
  scenesPanel.addEventListener('contextmenu', (e) => {
    const row = e.target.closest && e.target.closest('.cvp-saved-row[data-cv-scene-id]');
    if (!row || sceneEdit) return;
    e.preventDefault();
    e.stopPropagation();
    openSceneMenu(row.dataset.cvSceneId, e.clientX, e.clientY);
  });

  syncUi();
  renderSavedViews(true);
  requestAnimationFrame(frame);

  window.ChipCADViews = {
    onIsolateChanged: () => { syncIsolateUi(); ownerCache.sig = ''; updateHiddenPartAnnotations(); updateOcclusion(true); },
    getState: () => ({ ...view, grid: gridOn(), axes: axesOn(), occlusion: { ...occStats } }),
    setToggle: (k, val) => {
      if (k === 'labels') view.labels = !!val;
      if (k === 'measurements') view.measurements = !!val;
      if (k === 'hideBack') view.hideBack = !!val;
      persistLocal(); syncUi(); updateOcclusion(true);
    },
    goPreset,
    saveCurrentView,
    restoreView,
    deleteView,
    getSavedViews,
    getScenes: getSavedViews,
    setViewCollapsed: (c) => { view.collapsed = !!c; persistLocal(); syncUi(); },
    setScenesCollapsed: (c) => setScenesCollapsed(c, true),
    getCollapseState: () => ({ view: view.collapsed, scenes: view.scenesCollapsed }),
    updateScene,
    renameScene,
    editScene,
    saveSceneEdit,
    cancelSceneEdit,
    isSceneEditing: () => (sceneEdit ? sceneEdit.id : null),
    reorderScene,
    moveSceneToTop,
    deleteScene: deleteView,
    labelInfo: () => labelEls().map(el => ({ text: el.textContent, occluded: el.classList.contains('cv-occluded'), point: [Number(el.dataset.lx), Number(el.dataset.ly), Number(el.dataset.lz)] })),
    updateOcclusion: () => updateOcclusion(true),
    isAnimating: () => !!camAnim,
  };
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
