// CC-98: Adaptive, Unit-Aware Ground Grid
// Replaces the tiny fixed 400 mm GridHelper with a ground grid that
//  - expands to surround the active model's X/Y bounding box (generous margin, snapped to major lines through the origin)
//  - picks clean unit-aware major/minor spacing from the model + camera scale (in: 1/16"/1/4", 1/4"/1", 1"/12" ...; mm: 1/10, 10/100, 50/500, 100/1000 ...)
//  - fades softly at its edges, follows the Grid toggle (G / View panel) and the theme / background palette
//  - shows the active spacing in the status bar, with Auto / Fixed lock in Settings > Display & Viewport
import * as THREE from '/vendor/three.module.min.js';

const LS_KEY = 'chipcad.grid.v1';
const IN = 25.4;

// [minor, major] in display units
const LADDER_IN = [
  [1 / 64, 1 / 16], [1 / 32, 1 / 8], [1 / 16, 1 / 4], [1 / 8, 1 / 2], [1 / 4, 1],
  [1 / 2, 6], [1, 12], [6, 48], [12, 120], [24, 240], [120, 1200], [600, 6000],
];
const LADDER_MM = [
  [0.1, 1], [0.5, 5], [1, 10], [5, 50], [10, 100], [50, 500], [100, 1000],
  [500, 5000], [1000, 10000], [5000, 50000],
];
const TARGET_MINOR_PX = 14;   // preferred on-screen spacing of minor lines
const MAX_LINES_PER_AXIS = 700;

function boot() {
  const C = window.ChipCAD;
  if (!C || !C.scene || !C.camera || !C.renderer) { setTimeout(boot, 60); return; }
  try { init(C); } catch (e) { console.error('adaptive-grid init failed', e); }
}

function loadCfg() {
  try { const c = JSON.parse(localStorage.getItem(LS_KEY) || '{}'); return c && typeof c === 'object' ? c : {}; } catch { return {}; }
}
function saveCfg(c) { try { localStorage.setItem(LS_KEY, JSON.stringify(c)); } catch (_) {} }

function fmtIn(v) {
  if (v >= 12 && Math.abs(v / 12 - Math.round(v / 12)) < 1e-9 && v !== 12) return (v / 12) + "'";
  if (v >= 1) return (Math.round(v * 1000) / 1000) + '"';
  const d = Math.round(1 / v);
  return '1/' + d + '"';
}
function fmtMm(v) { return (Math.round(v * 1000) / 1000) + ' mm'; }

function init(C) {
  const scene = C.scene, camera = C.camera, renderer = C.renderer;
  const prefs = () => (C.getPrefs ? C.getPrefs() : { units: 'mm', showGrid: true });
  const cfg = loadCfg();
  const state = {
    mode: cfg.mode === 'fixed' ? 'fixed' : 'auto',
    fixed: cfg.fixed && cfg.fixed.in && cfg.fixed.mm ? cfg.fixed : null,
    idx: { in: -1, mm: -1 },
    cur: null,       // { units, minorMm, majorMm, minorU, majorU, label }
    rect: null,      // { x0, y0, x1, y1 }
    lastKey: '',
  };

  // --- find & retire the old fixed grid (kept in the scene, always hidden) ---
  let oldGrid = null;
  const findOld = () => { if (!oldGrid) oldGrid = scene.children.find(o => o.isGridHelper || o.type === 'GridHelper') || null; return oldGrid; };

  // --- our grid ---
  const group = new THREE.Group();
  group.name = 'cc98-adaptive-grid';
  const uniforms = {
    uMinor: { value: new THREE.Color('#94a3b8') },
    uMajor: { value: new THREE.Color('#64748b') },
    uOpacity: { value: 0.85 },
    uRect: { value: new THREE.Vector4(-200, -200, 200, 200) },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: [
      'attribute float aMajor;',
      'varying float vMajor;',
      'varying vec2 vXY;',
      'void main() {',
      '  vMajor = aMajor;',
      '  vec4 wp = modelMatrix * vec4(position, 1.0);',
      '  vXY = wp.xy;',
      '  gl_Position = projectionMatrix * viewMatrix * wp;',
      '}',
    ].join('\n'),
    fragmentShader: [
      'uniform vec3 uMinor;',
      'uniform vec3 uMajor;',
      'uniform float uOpacity;',
      'uniform vec4 uRect;',
      'varying float vMajor;',
      'varying vec2 vXY;',
      'void main() {',
      '  vec2 c = (uRect.xy + uRect.zw) * 0.5;',
      '  vec2 h = max((uRect.zw - uRect.xy) * 0.5, vec2(1e-3));',
      '  vec2 d = abs(vXY - c) / h;',
      '  float e = max(d.x, d.y);',
      '  float fade = 1.0 - smoothstep(0.62, 1.0, e);',
      '  vec3 col = mix(uMinor, uMajor, vMajor);',
      '  float a = uOpacity * fade * mix(0.78, 1.0, vMajor);',
      '  if (a < 0.004) discard;',
      '  gl_FragColor = vec4(col, a);',
      '  #include <colorspace_fragment>',
      '}',
    ].join('\n'),
  });
  let lines = null;
  scene.add(group);

  function buildGeometry(rect, minor, major) {
    const pos = [], maj = [];
    const isMajor = (v) => { const k = v / major; return Math.abs(k - Math.round(k)) < 1e-6; };
    const z = -0.03;
    // lines parallel to Y (constant X)
    const ix0 = Math.ceil(rect.x0 / minor - 1e-6), ix1 = Math.floor(rect.x1 / minor + 1e-6);
    for (let i = ix0; i <= ix1; i++) {
      const x = i * minor, m = isMajor(x) ? 1 : 0;
      pos.push(x, rect.y0, z, x, rect.y1, z); maj.push(m, m);
    }
    const iy0 = Math.ceil(rect.y0 / minor - 1e-6), iy1 = Math.floor(rect.y1 / minor + 1e-6);
    for (let j = iy0; j <= iy1; j++) {
      const y = j * minor, m = isMajor(y) ? 1 : 0;
      pos.push(rect.x0, y, z, rect.x1, y, z); maj.push(m, m);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aMajor', new THREE.Float32BufferAttribute(maj, 1));
    g.computeBoundingSphere();
    return g;
  }

  // --- model bounds (visible parts) ---
  const _box = new THREE.Box3(), _b = new THREE.Box3();
  function modelBoundsXY() {
    _box.makeEmpty();
    const pm = C.getPartMeshes ? C.getPartMeshes() : null;
    if (!pm) return null;
    for (const [, e] of pm) {
      const m = e && e.mesh;
      if (!m || !m.geometry || m.visible === false) continue;
      let vis = true; m.traverseAncestors?.((a) => { if (a.visible === false) vis = false; });
      if (!vis) continue;
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      if (!m.geometry.boundingBox) continue;
      m.updateWorldMatrix(true, false);
      _b.copy(m.geometry.boundingBox).applyMatrix4(m.matrixWorld);
      _box.union(_b);
    }
    if (_box.isEmpty()) return null;
    return { x0: _box.min.x, y0: _box.min.y, x1: _box.max.x, y1: _box.max.y };
  }

  function mmPerPixel() {
    const h = renderer.domElement.clientHeight || 800;
    const tgt = C.controls ? C.controls.target : new THREE.Vector3();
    if (camera.isOrthographicCamera) return (camera.top - camera.bottom) / (camera.zoom || 1) / h;
    const dist = Math.max(camera.position.distanceTo(tgt), 1);
    const visH = 2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / (camera.zoom || 1);
    return visH / h;
  }

  function ladderFor(units) { return units === 'in' ? LADDER_IN : LADDER_MM; }
  function unitMm(units) { return units === 'in' ? IN : 1; }

  function pickAuto(units, desiredMm, extentMm) {
    const lad = ladderFor(units), u = unitMm(units);
    let best = 0, bestD = Infinity;
    for (let i = 0; i < lad.length; i++) {
      const mMm = lad[i][0] * u;
      if (extentMm / mMm > MAX_LINES_PER_AXIS) continue;
      const d = Math.abs(Math.log(mMm / desiredMm));
      if (d < bestD - 1e-9) { bestD = d; best = i; }
    }
    const cur = state.idx[units];
    if (cur >= 0 && cur < lad.length && cur !== best) {
      const mMm = lad[cur][0] * u;
      const dCur = Math.abs(Math.log(mMm / desiredMm));
      // hysteresis: hold the current step until the ideal moves clearly past the neighbour
      if (dCur < bestD + 0.22 && extentMm / mMm <= MAX_LINES_PER_AXIS * 1.3) return cur;
    }
    return best;
  }

  function label(units, minorU, majorU) {
    const f = units === 'in' ? fmtIn : fmtMm;
    return f(minorU) + ' / ' + f(majorU);
  }

  function computeRect(bb, majorMm, mpp) {
    let r;
    if (bb) {
      const sx = bb.x1 - bb.x0, sy = bb.y1 - bb.y0;
      const span = Math.max(sx, sy, majorMm);
      const margin = Math.max(span * 0.35, majorMm * 2);
      r = { x0: bb.x0 - margin, y0: bb.y0 - margin, x1: bb.x1 + margin, y1: bb.y1 + margin };
      // make sure the grid is never a thin strip for flat/narrow models
      const minSide = span * 0.9;
      if (r.x1 - r.x0 < minSide) { const c = (r.x0 + r.x1) / 2; r.x0 = c - minSide / 2; r.x1 = c + minSide / 2; }
      if (r.y1 - r.y0 < minSide) { const c = (r.y0 + r.y1) / 2; r.y0 = c - minSide / 2; r.y1 = c + minSide / 2; }
    } else {
      // empty drawing: a comfortable patch around the origin sized to the view
      const half = Math.max(majorMm * 10, Math.min(mpp * 450, majorMm * 40));
      r = { x0: -half, y0: -half, x1: half, y1: half };
    }
    // snap outward to major lines (majors pass through the origin, so lines stay aligned to it)
    r.x0 = Math.floor(r.x0 / majorMm + 1e-6) * majorMm;
    r.y0 = Math.floor(r.y0 / majorMm + 1e-6) * majorMm;
    r.x1 = Math.ceil(r.x1 / majorMm - 1e-6) * majorMm;
    r.y1 = Math.ceil(r.y1 / majorMm - 1e-6) * majorMm;
    if (r.x1 - r.x0 < majorMm) r.x1 = r.x0 + majorMm;
    if (r.y1 - r.y0 < majorMm) r.y1 = r.y0 + majorMm;
    return r;
  }

  // --- palette (mirrors app.js applyBackgroundBrightness) ---
  function hex2rgb(h) { const c = new THREE.Color(h); return c; }
  function lerpHex(a, b, t) { return hex2rgb(a).lerp(hex2rgb(b), Math.max(0, Math.min(1, t))); }
  let paletteKey = '';
  function updatePalette() {
    const p = prefs();
    const v0 = Number(p.bgBrightness);
    const v = Number.isFinite(v0) ? Math.max(0, Math.min(100, v0)) : 65;
    const theme = document.documentElement.getAttribute('data-theme') || 'light';
    const key = v + '|' + theme + '|' + !!p.bgThemeCustom;
    if (key === paletteKey) return;
    paletteKey = key;
    let minor, major, op;
    const TV = { dark: { minor: '#343b48', major: '#4a5363' }, 'slate-blue': { minor: '#33496b', major: '#4d6a94' } };
    if (TV[theme] && !p.bgThemeCustom) {
      minor = hex2rgb(TV[theme].minor); major = hex2rgb(TV[theme].major); op = 0.8;
    } else {
      minor = v < 50 ? lerpHex('#5b6472', '#8a94a3', v / 50) : lerpHex('#8a94a3', '#94a3b8', (v - 50) / 50);
      major = v < 50 ? lerpHex('#8b95a3', '#a8b2bf', v / 50) : lerpHex('#7b8794', '#64748b', (v - 50) / 50);
      op = v < 35 ? 0.7 : 0.9;
    }
    uniforms.uMinor.value.copy(minor);
    uniforms.uMajor.value.copy(major);
    uniforms.uOpacity.value = op;
  }

  // --- status bar readout ---
  let statusEl = null;
  function ensureStatus() {
    if (statusEl && statusEl.isConnected) return;
    const bar = document.querySelector('footer.statusbar');
    if (!bar) return;
    statusEl = document.getElementById('status-grid');
    if (!statusEl) {
      statusEl = document.createElement('span');
      statusEl.id = 'status-grid';
      statusEl.className = 'status-grid';
      statusEl.style.cssText = 'white-space:nowrap;opacity:.85;font-variant-numeric:tabular-nums;';
      const face = document.getElementById('status-face');
      const sep = document.createElement('span');
      sep.className = 'status-sep status-grid-sep';
      sep.textContent = '·';
      if (face) { bar.insertBefore(statusEl, face); bar.insertBefore(sep, face); }
      else { bar.appendChild(sep); bar.appendChild(statusEl); }
      statusEl._sep = sep;
    }
  }
  function updateStatus(visible) {
    ensureStatus();
    if (!statusEl) return;
    const txt = state.cur ? 'Grid: ' + state.cur.label + (state.mode === 'fixed' ? ' (fixed)' : '') : '';
    if (statusEl.textContent !== txt) statusEl.textContent = txt;
    statusEl.title = state.mode === 'fixed'
      ? 'Ground grid spacing (minor / major), locked to Fixed in Settings → Display & Viewport'
      : 'Ground grid spacing (minor / major), adapts automatically to the model, zoom and units';
    statusEl.style.display = visible ? '' : 'none';
    if (statusEl._sep) statusEl._sep.style.display = visible ? '' : 'none';
  }

  // --- Settings → Display & Viewport: Auto / Fixed ---
  let settingsBuilt = false;
  function ensureSettings() {
    if (settingsBuilt && document.getElementById('cc98-grid-mode')) return;
    const anchor = document.getElementById('toggle-grid');
    const item = anchor ? anchor.closest('.sp-item') : null;
    if (!item) return;
    settingsBuilt = true;
    const row = document.createElement('div');
    row.className = 'sp-item';
    row.id = 'cc98-grid-spacing';
    row.setAttribute('data-sp-item', '');
    row.setAttribute('data-sp-kw', 'grid spacing auto fixed adaptive ground floor units inches mm');
    row.innerHTML =
      '<div class="sp-row"><span class="sp-label">Grid Spacing</span>' +
      '<span class="seg" role="radiogroup" aria-label="Grid spacing" id="cc98-grid-mode" style="display:inline-flex;gap:2px;padding:2px;border-radius:6px;background:var(--bg-soft, rgba(15,23,42,.06))">' +
      '<button type="button" class="seg-btn" data-cc98-mode="auto" title="Grid spacing adapts to the model, zoom and units">Auto</button>' +
      '<button type="button" class="seg-btn" data-cc98-mode="fixed" title="Keep the current grid spacing">Fixed</button>' +
      '</span></div>' +
      '<div class="sp-row" id="cc98-grid-fixed-row" style="margin-top:6px"><span class="sp-label">Fixed Spacing</span>' +
      '<select class="sp-select" id="cc98-grid-fixed" aria-label="Fixed grid spacing"></select></div>' +
      '<div class="sp-help">Auto picks clean spacing for the current units (for example 1" / 12" or 10 mm / 100 mm) and grows the grid to surround the model. Fixed keeps one spacing.</div>';
    item.insertAdjacentElement('afterend', row);
    row.querySelectorAll('[data-cc98-mode]').forEach(btn => {
      btn.addEventListener('click', () => setMode(btn.getAttribute('data-cc98-mode')));
    });
    row.querySelector('#cc98-grid-fixed').addEventListener('change', (ev) => {
      const units = prefs().units === 'in' ? 'in' : 'mm';
      const lad = ladderFor(units);
      const i = Number(ev.target.value);
      if (!lad[i]) return;
      state.fixed = state.fixed || {};
      // remember the choice per unit so switching units keeps clean numbers
      state.fixed[units] = lad[i].slice();
      const other = units === 'in' ? 'mm' : 'in';
      state.fixed[other] = nearestLadder(other, lad[i][0] * unitMm(units));
      state.mode = 'fixed';
      persist(); syncSettings(); state.lastKey = '';
    });
    syncSettings();
  }
  function nearestLadder(units, minorMm) {
    const lad = ladderFor(units), u = unitMm(units);
    let best = 0, bd = Infinity;
    lad.forEach((p, i) => { const d = Math.abs(Math.log(p[0] * u / minorMm)); if (d < bd) { bd = d; best = i; } });
    return lad[best].slice();
  }
  function syncSettings() {
    const row = document.getElementById('cc98-grid-spacing');
    if (!row) return;
    row.querySelectorAll('[data-cc98-mode]').forEach(b => b.classList.toggle('active', b.getAttribute('data-cc98-mode') === state.mode));
    const units = prefs().units === 'in' ? 'in' : 'mm';
    const sel = row.querySelector('#cc98-grid-fixed');
    const lad = ladderFor(units);
    const want = lad.map((p, i) => '<option value="' + i + '">' + label(units, p[0], p[1]) + '</option>').join('');
    if (sel.dataset.units !== units) { sel.innerHTML = want; sel.dataset.units = units; }
    const fx = state.fixed && state.fixed[units] ? state.fixed[units] : (state.cur ? [state.cur.minorU, state.cur.majorU] : lad[0]);
    const idx = Math.max(0, lad.findIndex(p => Math.abs(p[0] - fx[0]) < 1e-9));
    sel.value = String(idx);
    row.querySelector('#cc98-grid-fixed-row').style.display = state.mode === 'fixed' ? '' : 'none';
  }
  function persist() { saveCfg({ mode: state.mode, fixed: state.fixed }); }
  function setMode(mode) {
    mode = mode === 'fixed' ? 'fixed' : 'auto';
    if (mode === 'fixed' && state.cur) {
      // lock whatever is showing now, and the equivalent clean pair in the other unit
      const units = state.cur.units, other = units === 'in' ? 'mm' : 'in';
      state.fixed = {};
      state.fixed[units] = [state.cur.minorU, state.cur.majorU];
      state.fixed[other] = nearestLadder(other, state.cur.minorMm);
    }
    state.mode = mode;
    persist(); syncSettings(); state.lastKey = '';
  }

  // --- per-frame update ---
  let frame = 0;
  let cachedBB = null, bbFrame = -100;
  function update() {
    frame++;
    const og = findOld();
    if (og && og.parent) og.parent.remove(og); // retire the tiny fixed grid; its .visible still tracks the Grid toggle
    const p = prefs();
    const visible = og ? og.visible !== false : p.showGrid !== false;
    group.visible = visible;
    ensureSettings();
    updatePalette();

    const units = p.units === 'in' ? 'in' : 'mm';
    if (frame - bbFrame > 10) { cachedBB = modelBoundsXY(); bbFrame = frame; }
    const bb = cachedBB;
    const mpp = mmPerPixel();
    const desiredMm = Math.max(mpp * TARGET_MINOR_PX, 1e-4);

    let minorU, majorU;
    if (state.mode === 'fixed' && state.fixed && state.fixed[units]) {
      [minorU, majorU] = state.fixed[units];
    } else {
      const spanGuess = bb ? Math.max(bb.x1 - bb.x0, bb.y1 - bb.y0) * 1.7 + 1 : mpp * 900;
      const i = pickAuto(units, desiredMm, spanGuess);
      state.idx[units] = i;
      [minorU, majorU] = ladderFor(units)[i];
    }
    const u = unitMm(units);
    const minorMm = minorU * u, majorMm = majorU * u;
    const rect = computeRect(bb, majorMm, mpp);
    const key = [units, minorMm, majorMm, rect.x0, rect.y0, rect.x1, rect.y1].map(v => typeof v === 'number' ? v.toFixed(3) : v).join('|');
    if (key !== state.lastKey) {
      state.lastKey = key;
      const g = buildGeometry(rect, minorMm, majorMm);
      if (lines) { group.remove(lines); lines.geometry.dispose(); lines.geometry = g; group.add(lines); }
      else { lines = new THREE.LineSegments(g, material); lines.name = 'cc98-adaptive-grid-lines'; lines.frustumCulled = false; lines.renderOrder = -1; group.add(lines); }
      state.rect = rect;
      uniforms.uRect.value.set(rect.x0, rect.y0, rect.x1, rect.y1);
      state.cur = { units, minorMm, majorMm, minorU, majorU, label: label(units, minorU, majorU) };
      syncSettings();
    }
    updateStatus(visible);
  }

  scene.onBeforeRender = ((prev) => function (...args) { try { update(); } catch (e) { if (!scene.__cc98Err) { scene.__cc98Err = true; console.error('adaptive-grid', e); } } return prev ? prev.apply(this, args) : undefined; })(scene.onBeforeRender);

  window.ChipCADAdaptiveGrid = {
    getState: () => ({ mode: state.mode, fixed: state.fixed, cur: state.cur, rect: state.rect, visible: group.visible, oldGridRetired: oldGrid ? !oldGrid.parent : null, bounds: modelBoundsXY() }),
    setMode,
    update,
  };
}

boot();
