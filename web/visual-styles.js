// ChipCAD — Visual Styles (Fusion 360-style): Shaded, X-Ray, Wireframe (Skeleton), Hidden Edges.
// Self-contained module: injects its own controls into the right-hand View panel (Display section)
// and Settings > Display & Viewport, overrides part materials each frame, and stores the style in
// Scenes (scene_meta.scenes[].visualStyle). Loaded after views.js.

(function () {
'use strict';
const VS_KEY = 'chipcad.visualStyle';
const VS_OP_KEY = 'chipcad.xrayOpacity';
const STYLES = ['shaded', 'xray', 'wireframe', 'hidden'];
const LABELS = { shaded: 'Shaded', xray: 'X-Ray', wireframe: 'Wire', hidden: 'Hidden' };
const FULL = { shaded: 'Shaded: solid faces with crisp edges', xray: 'X-Ray: see-through ghost solids so you can inspect joints, dadoes, dogbones and glue gaps', wireframe: 'Wireframe / Skeleton: edge lines only, all edges visible', hidden: 'Hidden Edges: solid faces plus faint see-through back edges' };
const DEFAULT_OP = 28;

function vsLoad() {
  let s = 'shaded', op = DEFAULT_OP;
  try {
    const v = localStorage.getItem(VS_KEY);
    if (STYLES.includes(v)) s = v;
    const o = Number(localStorage.getItem(VS_OP_KEY));
    if (localStorage.getItem(VS_OP_KEY) !== null && Number.isFinite(o)) op = Math.max(10, Math.min(70, o));
  } catch (_) {}
  return { style: s, opacity: op };
}

function boot() {
  const C = window.ChipCAD;
  if (!C || !C.THREE || !C.scene || !C.getPartMeshes) { setTimeout(boot, 60); return; }
  // Wait for the View panel (views.js) so the Display section exists.
  if (!document.getElementById('cvp-display-body') && !boot.waited) { boot.waited = Date.now(); }
  if (!document.getElementById('cvp-display-body') && Date.now() - boot.waited < 8000) { setTimeout(boot, 60); return; }
  init(C);
}

function init(C) {
  const THREE = C.THREE;
  const st = vsLoad();
  const state = { style: st.style, opacity: st.opacity };

  function persist() {
    try { localStorage.setItem(VS_KEY, state.style); localStorage.setItem(VS_OP_KEY, String(state.opacity)); } catch (_) {}
  }

  // ---------------- Styles ----------------
  const css = document.createElement('style');
  css.id = 'vs-style';
  css.textContent = [
    '.vs-row { display: flex; flex-direction: column; gap: 2px; padding: 2px 0; }',
    '.vs-lbl { font-size: 10.5px; color: var(--muted, #64748b); }',
    '.vs-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 3px; }',
    '.vs-grid button { border: 1px solid rgba(15, 23, 42, 0.16); border-radius: 4px; background: transparent; color: var(--text); font-size: 10px; padding: 2px 0; cursor: pointer; min-width: 0; }',
    '.vs-grid button:hover { border-color: var(--accent, #2563eb); }',
    '.vs-grid button.active { background: var(--accent, #2563eb); border-color: var(--accent, #2563eb); color: #fff; }',
    '.vs-op { display: none; align-items: center; gap: 4px; font-size: 10px; color: var(--muted, #64748b); }',
    '.vs-op.show { display: flex; }',
    '.vs-op input[type="range"] { flex: 1; min-width: 0; height: 14px; margin: 0; accent-color: var(--accent, #2563eb); cursor: pointer; }',
    '.vs-op .vs-op-val { width: 26px; text-align: right; }',
    '.vs-sp-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; margin-top: 4px; }',
    '.vs-sp-grid .sp-tile { min-width: 0; }',
    '.vs-sp-prev { position: relative; display: block; width: 100%; max-width: 66px; height: 38px; border-radius: 6px; border: 1px solid rgba(0,0,0,0.14); background: linear-gradient(135deg, #eef2f7, #d7dee8); overflow: hidden; }',
    '.vs-sp-op { display: none; align-items: center; gap: 8px; margin-top: 6px; font-size: 12px; }',
    '.vs-sp-op.show { display: flex; }',
    '.vs-sp-op input { flex: 1; min-width: 0; accent-color: var(--accent, #2563eb); }',
  ].join('\n');
  document.head.appendChild(css);

  const ICON = {
    shaded: '<svg width="40" height="30" viewBox="0 0 40 30"><polygon points="8,12 20,6 32,12 20,18" fill="#7aa6dc" stroke="#1e3a5f"/><polygon points="8,12 20,18 20,27 8,21" fill="#4f86c6" stroke="#1e3a5f"/><polygon points="32,12 20,18 20,27 32,21" fill="#3b6ea8" stroke="#1e3a5f"/></svg>',
    xray: '<svg width="40" height="30" viewBox="0 0 40 30"><polygon points="8,12 20,6 32,12 20,18" fill="#7aa6dc" fill-opacity="0.35" stroke="#1e3a5f"/><polygon points="8,12 20,18 20,27 8,21" fill="#4f86c6" fill-opacity="0.3" stroke="#1e3a5f"/><polygon points="32,12 20,18 20,27 32,21" fill="#3b6ea8" fill-opacity="0.3" stroke="#1e3a5f"/><path d="M8,12 L20,15 L32,12 M20,15 L20,24" stroke="#1e3a5f" stroke-dasharray="2 1.5" fill="none"/></svg>',
    wireframe: '<svg width="40" height="30" viewBox="0 0 40 30" fill="none" stroke="#1e3a5f"><polygon points="8,12 20,6 32,12 20,18"/><polyline points="8,12 8,21 20,27 32,21 32,12"/><line x1="20" y1="18" x2="20" y2="27"/><path d="M8,12 L20,15 L32,12 M20,15 L20,24" stroke-dasharray="2 1.5" opacity="0.6"/></svg>',
    hidden: '<svg width="40" height="30" viewBox="0 0 40 30"><polygon points="8,12 20,6 32,12 20,18" fill="#7aa6dc" stroke="#1e3a5f"/><polygon points="8,12 20,18 20,27 8,21" fill="#4f86c6" stroke="#1e3a5f"/><polygon points="32,12 20,18 20,27 32,21" fill="#3b6ea8" stroke="#1e3a5f"/><path d="M8,12 L20,15 L32,12 M20,15 L20,24" stroke="#1e3a5f" stroke-opacity="0.45" stroke-dasharray="2 1.5" fill="none"/></svg>',
  };

  // ---- View panel Display section ----
  const dispBody = document.getElementById('cvp-display-body');
  if (dispBody) {
    const row = document.createElement('div');
    row.className = 'vs-row';
    row.id = 'vs-panel-row';
    row.innerHTML = '<span class="vs-lbl">Visual Style</span><div class="vs-grid" role="radiogroup" aria-label="Visual Style">' +
      STYLES.map(s => '<button type="button" role="radio" data-vs-style="' + s + '" title="' + FULL[s] + '">' + LABELS[s] + '</button>').join('') +
      '</div><div class="vs-op" id="vs-op"><span>X-Ray</span><input type="range" id="vs-op-slider" min="10" max="70" step="1" aria-label="X-Ray opacity"><span class="vs-op-val" id="vs-op-val"></span></div>';
    dispBody.insertBefore(row, dispBody.firstChild);
  }

  // ---- Settings > Display & Viewport ----
  const vmItem = document.querySelector('.sp-cat-group[data-sp-cat="display"] [data-tile-dmode]')?.closest('.sp-item');
  if (vmItem) {
    const item = document.createElement('div');
    item.className = 'sp-item';
    item.id = 'vs-settings-item';
    item.setAttribute('data-sp-item', '');
    item.setAttribute('data-sp-kw', 'visual style shaded x-ray xray wireframe skeleton hidden edges see through transparent ghost');
    item.innerHTML = '<div class="sp-row"><span class="sp-label">Visual Style</span></div>' +
      '<div class="vs-sp-grid" role="radiogroup" aria-label="Visual Style">' +
      STYLES.map(s => '<button type="button" class="sp-tile" role="radio" data-vs-style="' + s + '" title="' + FULL[s] + '"><span class="vs-sp-prev">' + ICON[s] + '</span><span>' + (s === 'wireframe' ? 'Wireframe' : LABELS[s] === 'Hidden' ? 'Hidden Edges' : LABELS[s]) + '</span></button>').join('') +
      '</div><div class="vs-sp-op" id="vs-sp-op"><span>X-Ray opacity</span><input type="range" id="vs-sp-op-slider" min="10" max="70" step="1" aria-label="X-Ray opacity"><span id="vs-sp-op-val"></span></div>' +
      '<div class="sp-help">Shaded is the normal solid view. X-Ray makes parts see-through so you can check joints, dadoes, dogbones and glue gaps. Wireframe shows only the edge skeleton. Hidden Edges keeps solid faces and draws the back edges faintly.</div>';
    vmItem.insertAdjacentElement('afterend', item);
  }

  function syncUi() {
    document.querySelectorAll('[data-vs-style]').forEach(b => {
      const on = b.dataset.vsStyle === state.style;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    const xr = state.style === 'xray';
    document.getElementById('vs-op')?.classList.toggle('show', xr);
    document.getElementById('vs-sp-op')?.classList.toggle('show', xr);
    for (const id of ['vs-op-slider', 'vs-sp-op-slider']) {
      const sl = document.getElementById(id);
      if (sl && document.activeElement !== sl && sl.value !== String(state.opacity)) sl.value = String(state.opacity);
    }
    const v1 = document.getElementById('vs-op-val'); if (v1) v1.textContent = state.opacity + '%';
    const v2 = document.getElementById('vs-sp-op-val'); if (v2) v2.textContent = state.opacity + '%';
  }

  function setStyle(s, opts) {
    if (!STYLES.includes(s)) return false;
    state.style = s;
    if (!(opts && opts.transient)) persist();
    syncUi();
    applyAll(true);
    return true;
  }
  function setOpacity(v) {
    v = Math.round(Number(v));
    if (!Number.isFinite(v)) return;
    state.opacity = Math.max(10, Math.min(70, v));
    persist(); syncUi(); applyAll(true);
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-vs-style]');
    if (b) { e.preventDefault(); setStyle(b.dataset.vsStyle); }
  });
  for (const id of ['vs-op-slider', 'vs-sp-op-slider']) {
    document.getElementById(id)?.addEventListener('input', (e) => setOpacity(e.target.value));
  }
  // Factory reset returns to Shaded.
  document.getElementById('sp-reset-yes')?.addEventListener('click', () => setTimeout(() => { state.opacity = DEFAULT_OP; setStyle('shaded'); }, 0));

  // ---------------- Material / edge overrides ----------------
  const overlayGroup = new THREE.Group();
  overlayGroup.name = 'vs-hidden-edges';
  C.scene.add(overlayGroup);
  const overlays = new Map(); // partId -> { line, srcEdges, geomUuid }
  const touched = new Map();  // material -> original props

  function matsOf(mesh) { return Array.isArray(mesh.material) ? mesh.material : [mesh.material]; }

  function remember(m) {
    if (!m || touched.has(m)) return;
    touched.set(m, { transparent: m.transparent, opacity: m.opacity, depthWrite: m.depthWrite, colorWrite: m.colorWrite });
  }
  function restoreMat(m) {
    const o = m && touched.get(m);
    if (!o) return;
    m.transparent = o.transparent; m.opacity = o.opacity; m.depthWrite = o.depthWrite; m.colorWrite = o.colorWrite;
    m.needsUpdate = true;
    touched.delete(m);
  }

  function rememberEdge(e) {
    if (!e || !e.material || e.userData.vsOrig) return;
    e.userData.vsOrig = { visible: e.visible, opacity: e.material.opacity, depthTest: e.material.depthTest, transparent: e.material.transparent };
  }

  function removeOverlay(id) {
    const o = overlays.get(id);
    if (!o) return;
    overlayGroup.remove(o.line);
    o.line.geometry.dispose();
    o.line.material.dispose();
    overlays.delete(id);
  }

  function ensureOverlay(id, edges) {
    let o = overlays.get(id);
    if (o && (o.srcEdges !== edges || o.geomUuid !== edges.geometry.uuid)) { removeOverlay(id); o = null; }
    if (!o) {
      const mat = new THREE.LineDashedMaterial({ color: 0x1e293b, transparent: true, opacity: 0.32, depthTest: false, depthWrite: false, dashSize: 3, gapSize: 2 });
      const line = new THREE.LineSegments(edges.geometry.clone(), mat);
      line.computeLineDistances();
      line.raycast = function () {};
      line.renderOrder = 5;
      line.matrixAutoUpdate = false;
      overlayGroup.add(line);
      o = { line, srcEdges: edges, geomUuid: edges.geometry.uuid };
      overlays.set(id, o);
    }
    const src = edges.material;
    const m = o.line.material;
    const planes = src && src.clippingPlanes ? src.clippingPlanes : null;
    if (m.clippingPlanes !== planes) { m.clippingPlanes = planes; m.clipIntersection = !!(src && src.clipIntersection); m.needsUpdate = true; }
    o.line.matrix.copy(edges.matrixWorld);
    o.line.matrixWorld.copy(edges.matrixWorld);
    return o;
  }

  function edgesPrefOn() { const p = C.getPrefs && C.getPrefs(); return !p || p.showEdges !== false; }

  let lastSig = '';
  function applyAll(force) {
    const pm = C.getPartMeshes();
    if (!pm) return;
    const iso = C.getIsolateState ? C.getIsolateState() : null;
    const style = state.style;
    const ids = new Set();
    for (const [id, entry] of pm.entries()) {
      ids.add(id);
      const mesh = entry.mesh, edges = entry.edges;
      if (!mesh) continue;
      const isCtx = !!mesh.userData.cvIsoContext;
      if (isCtx) {
        // Isolate fade owns surrounding parts; just make sure our overlay is gone.
        removeOverlay(id);
        continue;
      }
      const mats = matsOf(mesh);
      if (style === 'shaded') {
        for (const m of mats) restoreMat(m);
        if (edges && edges.userData.vsApplied) {
          const o = edges.userData.vsOrig || {};
          edges.material.depthTest = o.depthTest !== false;
          if (o.opacity !== undefined) edges.material.opacity = o.opacity;
          edges.visible = edgesPrefOn();
          edges.userData.vsApplied = false;
        }
        removeOverlay(id);
        continue;
      }
      if (style === 'xray') {
        for (const m of mats) {
          if (!m) continue;
          remember(m);
          m.transparent = true; m.opacity = state.opacity / 100; m.depthWrite = false; m.colorWrite = true; m.needsUpdate = true;
        }
        if (edges) {
          rememberEdge(edges);
          edges.visible = true;
          edges.material.depthTest = edges.userData.vsOrig.depthTest !== false;
          edges.material.transparent = true;
          edges.material.opacity = 0.85;
          edges.userData.vsApplied = true;
        }
        removeOverlay(id);
      } else if (style === 'wireframe') {
        for (const m of mats) {
          if (!m) continue;
          remember(m);
          m.colorWrite = false; m.depthWrite = false; m.needsUpdate = true;
        }
        if (edges) {
          rememberEdge(edges);
          edges.visible = true;
          edges.material.transparent = true;
          edges.material.opacity = 0.95;
          edges.material.depthTest = false;
          edges.userData.vsApplied = true;
        }
        removeOverlay(id);
      } else if (style === 'hidden') {
        for (const m of mats) restoreMat(m);
        if (edges && edges.userData.vsApplied) {
          const o = edges.userData.vsOrig || {};
          edges.material.depthTest = o.depthTest !== false;
          if (o.opacity !== undefined) edges.material.opacity = o.opacity;
          edges.visible = edgesPrefOn();
          edges.userData.vsApplied = false;
        }
        if (edges) {
          const o = ensureOverlay(id, edges);
          o.line.visible = edgesPrefOn() && mesh.visible;
        } else removeOverlay(id);
      }
    }
    for (const id of [...overlays.keys()]) if (!ids.has(id)) removeOverlay(id);
    // Drop remembered originals for disposed materials lazily.
    if (touched.size > 400) touched.clear();
    lastSig = signature(pm, iso);
  }

  function signature(pm, iso) {
    let s = state.style + '|' + state.opacity + '|' + (iso && iso.active ? 'i' + iso.fade : '') + '|';
    for (const [id, e] of pm.entries()) s += id + ':' + (e.mesh ? e.mesh.uuid : '') + ':' + (e.mesh && e.mesh.userData.cvIsoContext ? 1 : 0) + ',';
    return s;
  }

  function frame() {
    try {
      const pm = C.getPartMeshes();
      const iso = C.getIsolateState ? C.getIsolateState() : null;
      if (pm) {
        const sig = signature(pm, iso);
        if (sig !== lastSig || state.style !== 'shaded') applyAll(false);
        if (state.style === 'hidden') {
          // keep overlay transforms / clipping in sync (parts can move)
          for (const [id, o] of overlays.entries()) {
            const e = pm.get(id);
            if (e && e.edges) { o.line.matrix.copy(e.edges.matrixWorld); o.line.matrixWorld.copy(e.edges.matrixWorld); }
          }
        }
      }
    } catch (err) { if (!frame.warned) { frame.warned = true; console.warn('visual-styles', err); } }
    requestAnimationFrame(frame);
  }

  // ---------------- Scenes ----------------
  // views.js writes scenes through POST /api/scene/meta. Stamp the current style onto scenes that
  // were just captured or updated; restore applies a scene's saved style.
  let known = snapshotScenes();
  function scenesOf(meta) {
    if (!meta) return [];
    const arr = Array.isArray(meta.scenes) ? meta.scenes : (Array.isArray(meta.savedViews) ? meta.savedViews : []);
    return arr.filter(v => v && typeof v === 'object');
  }
  function snapshotScenes() {
    const m = new Map();
    const s = C.getState && C.getState();
    for (const v of scenesOf(s && s.scene_meta)) m.set(v.id, JSON.stringify(sceneCore(v)));
    return m;
  }
  function sceneCore(v) { const c = { ...v }; delete c.name; delete c.visualStyle; delete c.xrayOpacity; delete c.section; return c; }

  const origFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    try {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      if (/\/api\/scene\/meta(\?|$)/.test(url) && init && typeof init.body === 'string' && (!init.method || init.method.toUpperCase() === 'POST')) {
        const body = JSON.parse(init.body);
        const list = scenesOf(body);
        let changed = false;
        const next = new Map();
        for (const v of list) {
          const core = JSON.stringify(sceneCore(v));
          const prev = known.get(v.id);
          if (prev === undefined || prev !== core || v.visualStyle === undefined) {
            v.visualStyle = state.style;
            v.xrayOpacity = state.opacity;
            changed = true;
          }
          next.set(v.id, core);
        }
        known = next;
        if (changed) {
          init = { ...init, body: JSON.stringify(body) };
          const s = C.getState && C.getState();
          if (s && s.scene_meta) {
            for (const v of scenesOf(s.scene_meta)) {
              const b = list.find(x => x.id === v.id);
              if (b && b.visualStyle) { v.visualStyle = b.visualStyle; v.xrayOpacity = b.xrayOpacity; }
            }
          }
        }
      }
    } catch (_) {}
    return origFetch(input, init);
  };

  function applySceneStyle(id) {
    const s = C.getState && C.getState();
    const v = scenesOf(s && s.scene_meta).find(x => x.id === id);
    if (!v || !STYLES.includes(v.visualStyle)) return;
    if (Number.isFinite(Number(v.xrayOpacity))) { state.opacity = Math.max(10, Math.min(70, Number(v.xrayOpacity))); }
    setStyle(v.visualStyle);
  }
  document.addEventListener('click', (e) => {
    const r = e.target.closest && e.target.closest('[data-cv-restore]');
    if (!r || e.detail > 1) return;
    const id = r.dataset.cvRestore;
    setTimeout(() => applySceneStyle(id), 350);
    setTimeout(() => applySceneStyle(id), 1200);
  }, true);
  function hookViewsApi() {
    const V = window.ChipCADViews;
    if (!V || typeof V.restoreView !== 'function') { setTimeout(hookViewsApi, 100); return; }
    if (V.__vsWrapped) return;
    V.__vsWrapped = true;
    const orig = V.restoreView;
    V.restoreView = async function (id) {
      const r = await orig.apply(this, arguments);
      applySceneStyle(id);
      return r;
    };
  }
  hookViewsApi();
  // Refresh known scene snapshot once state is loaded.
  setTimeout(() => { known = snapshotScenes(); }, 1500);

  syncUi();
  applyAll(true);
  requestAnimationFrame(frame);

  window.ChipCADVisualStyles = {
    getStyle: () => state.style,
    setStyle: (s) => setStyle(s),
    getOpacity: () => state.opacity,
    setOpacity,
    styles: STYLES.slice(),
    overlayCount: () => overlays.size,
    apply: () => applyAll(true),
  };
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
})();
