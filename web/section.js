// ChipCAD — live, non-destructive Section View (cross-section plane) in the right-hand View panel.
// X / Y / Z / Pick Face planes, depth slider + numeric readout in current units, Flip,
// Tilt A / Tilt B, Show Plane helper, clipped labels/measurements, and Scene capture/restore.
// Self-contained: hooks into the renderer and existing part materials without editing app.js.

const LS_KEY = 'chipcad.sectionView';

function boot() {
  const C = window.ChipCAD;
  if (!C || !C.THREE || !C.scene || !C.renderer || !document.getElementById('cv-view-panel')) { setTimeout(boot, 80); return; }
  try { init(C); } catch (e) { console.error('Section View init failed', e); }
}

function init(C) {
  const THREE = C.THREE;
  const scene = C.scene, camera = C.camera, renderer = C.renderer;
  const panel = document.getElementById('cv-view-panel');
  const canvas = renderer.domElement;

  const EYE_ON = '<svg class="cvp-eye" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg class="cvp-eye cvp-eye-off" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

  // ---------------- State ----------------
  const S = {
    enabled: false,
    open: false,          // collapsible section body
    axis: 'x',            // 'x' | 'y' | 'z' | 'face'
    base: new THREE.Vector3(1, 0, 0),
    anchor: new THREE.Vector3(),  // slice point (tilt pivot); plane passes through it
    t: 0.5,               // slider fraction 0..1
    flip: false,
    tiltA: 0,
    tiltB: 0,
    showPlane: true,
    tiltOpen: false,
    picking: false,
    hasAnchor: false,
    capColorMode: 'part',  // CC-117: 'part' (subtle auto-contrast hatch) | 'custom' (part-coloured caps, 45° hatch lines in capColor)
    capColor: '#e85d04',   // CC-117: custom hatch-line colour (high-contrast CAD cut orange)
  };
  const DEFAULT_CAP_COLOR = '#e85d04';
  const normHex = (h) => (typeof h === 'string' && /^#[0-9a-fA-F]{6}$/.test(h.trim())) ? h.trim().toLowerCase() : null;
  try {
    const sv = JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {};
    if (typeof sv.open === 'boolean') S.open = sv.open;
    if (sv.capColorMode === 'custom' || sv.capColorMode === 'part') S.capColorMode = sv.capColorMode;
    const hx = normHex(sv.capColor); if (hx) S.capColor = hx;
  } catch (_) {}
  function persistLocal() { try { localStorage.setItem(LS_KEY, JSON.stringify({ open: S.open, capColorMode: S.capColorMode, capColor: S.capColor })); } catch (_) {} }

  const plane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
  const cutNormal = new THREE.Vector3(1, 0, 0); // points toward the removed (clipped-away) side
  const helper = new THREE.Group();
  helper.name = 'ccSectionHelper';
  helper.visible = false;
  scene.add(helper);

  // ---------------- Styles ----------------
  const style = document.createElement('style');
  style.textContent = [
    '.ccs-pill {',
    '  position: relative; display: flex; flex-direction: row; flex-wrap: nowrap; align-items: center; gap: 6px; white-space: nowrap;',
    '  background: rgba(15, 23, 42, 0.88); color: #f8fafc; border: 1px solid rgba(249, 115, 22, 0.65);',
    '  border-radius: 999px; padding: 4px 6px 4px 12px; font-size: 12px; font-weight: 600;',
    '  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.25); pointer-events: auto; user-select: none; flex: 0 0 auto;',
    '}',
    '.ccs-pill.hidden { display: none; }',
    '.ccs-pill-title { color: #fdba74; flex: 0 0 auto; }',
    '.ccs-pill .ccs-planes { display: inline-flex; flex-wrap: nowrap; gap: 2px; flex: 0 0 auto; }',
    '.ccs-pill button { flex: 0 0 auto; border: 1px solid rgba(148, 163, 184, 0.35); background: rgba(30, 41, 59, 0.75); color: #e2e8f0; border-radius: 999px; font-size: 11.5px; font-weight: 600; padding: 2px 8px; cursor: pointer; white-space: nowrap; line-height: 1.4; }',
    '.ccs-pill button:hover { background: rgba(51, 65, 85, 0.95); border-color: #fdba74; color: #fff; }',
    '.ccs-pill .ccs-planes button.active { background: #f97316; border-color: #f97316; color: #fff; }',
    '.ccs-pill .ccs-planes button.picking { background: #fb923c; border-color: #fed7aa; color: #1f1300; }',
    '.ccs-pill-depth { display: inline-flex; align-items: center; gap: 5px; flex-wrap: nowrap; white-space: nowrap; padding: 0 6px; border-left: 1px solid rgba(148, 163, 184, 0.35); border-right: 1px solid rgba(148, 163, 184, 0.35); flex: 0 0 auto; }',
    '.ccs-pill .ccs-lbl { font-size: 11.5px; color: #cbd5e1; flex: 0 0 auto; }',
    '.ccs-pill input[type="range"]#ccs-depth { width: 96px; min-width: 50px; height: 14px; margin: 0; accent-color: #f97316; cursor: pointer; flex: 0 1 auto; }',
    '.ccs-pill .ccs-num { width: 62px; flex: 0 0 auto; box-sizing: border-box; font-size: 11px; font-weight: 600; padding: 2px 4px; border: 1px solid rgba(148, 163, 184, 0.35); border-radius: 6px; background: rgba(30, 41, 59, 0.75); color: #f8fafc; text-align: right; font-variant-numeric: tabular-nums; user-select: text; }',
    '.ccs-pill .ccs-num:focus { outline: none; border-color: #fdba74; }',
    '.ccs-pill button.flipped { background: #ffedd5; border-color: #f97316; color: #c2410c; }',
    '.ccs-pill button.off { opacity: 0.5; text-decoration: line-through; }',
    '.ccs-pill button.ccs-off { background: #f97316; border-color: #f97316; color: #fff; font-weight: 700; }',
    '.ccs-pill button.ccs-off:hover { background: #fb923c; }',
    '/* CC-117: compact Hatch Color control (Part | Custom swatch) kept on the single pill row. */',
    '.ccs-pill .ccs-capcolor { display: inline-flex; align-items: center; gap: 3px; flex: 0 0 auto; flex-wrap: nowrap; white-space: nowrap; padding: 0 5px 0 6px; border-left: 1px solid rgba(148, 163, 184, 0.35); }',
    '.ccs-pill .ccs-capcolor .ccs-lbl { padding-right: 1px; }',
    '.ccs-pill button#ccs-cap-part { padding: 2px 7px; }',
    '.ccs-pill button#ccs-cap-part.active { background: #f97316; border-color: #f97316; color: #fff; }',
    '.ccs-pill .ccs-cap-swatch::before { content: ""; position: absolute; inset: 0; background: repeating-linear-gradient(45deg, transparent 0 3px, rgba(15, 23, 42, 0.55) 3px 4.5px); pointer-events: none; }',
    '.ccs-pill .ccs-capcolor.custom .ccs-cap-swatch::before { display: none; }',
    '.ccs-pill .ccs-cap-swatch { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 20px; flex: 0 0 auto; border-radius: 5px; border: 1px solid rgba(148, 163, 184, 0.55); overflow: hidden; cursor: pointer; box-sizing: border-box; background: #e85d04; }',
    '.ccs-pill .ccs-cap-swatch:hover { border-color: #fdba74; }',
    '.ccs-pill .ccs-capcolor.custom .ccs-cap-swatch { border: 2px solid #fff; box-shadow: 0 0 0 1px #f97316; }',
    '.ccs-pill input[type="color"]#ccs-cap-color { position: absolute; inset: -6px; width: calc(100% + 12px); height: calc(100% + 12px); padding: 0; margin: 0; border: 0; opacity: 0; cursor: pointer; }',
    '.cv-mode-bar.cv-mb-c1 .ccs-pill .ccs-capcolor .ccs-lbl { display: none; }',
    '.cv-mode-bar.cv-mb-c2 .ccs-pill .ccs-capcolor { padding: 0 3px 0 4px; }',
    'body.ccs-picking #viewport-wrap canvas, body.ccs-picking canvas { cursor: crosshair !important; }',
    '.cv-sec-clipped { display: none !important; }',
    '/* Tighten spacing when several mode pills share the single top row. */',
    '.cv-mode-bar:has(> .ccs-pill:not(.hidden)):has(> :not(.ccs-pill):not(.hidden)) { gap: 6px; }',
    '.cv-mode-bar:has(> .ccs-pill:not(.hidden)):has(> :not(.ccs-pill):not(.hidden)) > .ccs-pill { gap: 4px; padding: 4px 5px 4px 9px; }',
    '.cv-mode-bar:has(> .ccs-pill:not(.hidden)):has(> :not(.ccs-pill):not(.hidden)) > .ccs-pill input[type="range"]#ccs-depth { width: 64px; }',
    '.cv-mode-bar:has(> .ccs-pill:not(.hidden)):has(> :not(.ccs-pill):not(.hidden)) > .ccs-pill button { padding-left: 6px; padding-right: 6px; }',
    '.cv-mode-bar:has(> .ccs-pill:not(.hidden)) > .interact-banner:not(.hidden) { gap: 5px; padding: 5px 7px 5px 9px; }',
    '.cv-mode-bar:has(> .ccs-pill:not(.hidden)) > .interact-banner .ib-btn { padding-left: 6px; padding-right: 6px; }',
    '.cv-mode-bar:has(> .ccs-pill:not(.hidden)) > .interact-banner .ib-count { display: none; }',
    '.cv-mode-bar:has(> .ccs-pill:not(.hidden)):has(> .cv-iso-pill:not(.hidden)) > .cv-iso-pill input[type="range"]#cv-iso-pill-fade { width: 60px; }',
    '.cv-mode-bar:has(> .ccs-pill:not(.hidden)):has(> .cv-iso-pill:not(.hidden)) > .cv-iso-pill .cv-iso-pill-text { max-width: 130px; }',
  ].join('\n');
  document.head.appendChild(style);

  // ---------------- DOM ----------------
  // CC-104: Section View is a single eyeball row in the View panel (like Labels / Measurements);
  // its controls live in a single-line pill in the shared top mode bar (#cv-mode-bar).
  const wrap = document.createElement('div');
  wrap.className = 'cvp-row ccs-row-eye';
  wrap.id = 'ccs-section';
  wrap.setAttribute('role', 'switch');
  wrap.setAttribute('tabindex', '0');
  wrap.setAttribute('aria-checked', 'false');
  wrap.setAttribute('aria-label', 'Section View');
  wrap.title = 'Section View: show or hide the live cross-section cut (click to toggle). Turning it off keeps your last cut; turning it back on restores it. Controls appear in the top bar.';
  wrap.innerHTML = '<span class="cvp-name">Section View</span><span class="cvp-eye-wrap"></span>';
  const edgesRow = panel.querySelector('[data-cv-toggle="edges"]');
  const lastRow = edgesRow || [...panel.querySelectorAll('.cvp-row[data-cv-toggle]')].pop();
  if (lastRow) lastRow.insertAdjacentElement('afterend', wrap);
  else (panel.querySelector('.cvp-body') || panel).appendChild(wrap);

  const pillEl = document.createElement('div');
  pillEl.className = 'ccs-pill hidden';
  pillEl.id = 'ccs-pill';
  pillEl.setAttribute('aria-label', 'Section View controls');
  pillEl.innerHTML = [
    '<span class="ccs-pill-title">Section:</span>',
    '<span class="ccs-planes" role="group" aria-label="Section plane">',
    '  <button type="button" data-ccs-axis="x" title="Slice along X (sideways through the model)">X</button>',
    '  <button type="button" data-ccs-axis="y" title="Slice along Y (front to back)">Y</button>',
    '  <button type="button" data-ccs-axis="z" title="Slice along Z (horizontal slice)">Z</button>',
    '  <button type="button" data-ccs-axis="face" id="ccs-pick" title="Pick Face: click any 3D face to align the section plane to it">Pick Face</button>',
    '</span>',
    '<span class="ccs-pill-depth" title="Depth: drag to sweep the cut plane through the model"><span class="ccs-lbl">Depth</span><input type="range" id="ccs-depth" min="0" max="1000" step="1" value="500" aria-label="Section depth"><input type="text" class="ccs-num" id="ccs-pos" autocomplete="off" spellcheck="false" aria-label="Section position" title="Position of the cut plane along its axis, measured from the near side of the model (type a value to move it)"></span>',
    '<button type="button" class="ccs-btn" id="ccs-flip" title="Flip: cut away the other side">Flip</button>',
    '<button type="button" class="ccs-btn" id="ccs-mid" title="Mid: move the cut to the middle of the model">Mid</button>',
    '<button type="button" class="ccs-btn" id="ccs-showplane" role="switch" aria-checked="true" title="Plane: show or hide the translucent helper rectangle and the gold drag arrow where the cut plane sits">Plane</button>',
    '<span class="ccs-capcolor" id="ccs-capcolor" role="group" aria-label="Section hatch color"><span class="ccs-lbl">Hatch</span><button type="button" class="ccs-btn" id="ccs-cap-part" role="switch" aria-checked="true" title="Hatch: Part \u2014 each sliced face keeps its own part color with a subtle auto-contrast 45\u00b0 hatch (click to switch back from Custom)">Part</button><label class="ccs-cap-swatch" id="ccs-cap-swatch" title="Hatch: Custom \u2014 click to pick a color for just the 45\u00b0 cross-hatch lines; every cut face keeps its own part color"><input type="color" id="ccs-cap-color" value="#e85d04" aria-label="Custom section hatch line color"></label></span>',
    '<button type="button" class="ccs-btn ccs-off" id="ccs-off" title="Off: hide the section cut (your axis, depth and flip are kept for next time)">Off</button>',
  ].join('\n');
  const modeBar = document.getElementById('cv-mode-bar');
  if (modeBar) modeBar.appendChild(pillEl);
  else (document.getElementById('viewport-wrap') || document.body).appendChild(pillEl);
  for (const ev of ['pointerdown', 'pointerup', 'mousedown', 'pointermove', 'mousemove', 'wheel', 'dblclick', 'click', 'contextmenu']) pillEl.addEventListener(ev, (e) => e.stopPropagation());
  pillEl.addEventListener('keydown', (e) => e.stopPropagation());
  pillEl.addEventListener('keyup', (e) => e.stopPropagation());

  for (const ev of ['pointerdown', 'pointerup', 'mousedown', 'wheel', 'dblclick', 'contextmenu']) wrap.addEventListener(ev, (e) => e.stopPropagation());
  wrap.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); setEnabled(!S.enabled); } });

  const $ = (id) => document.getElementById(id);

  // CC-104: keep every active mode pill on ONE line. When the row would overflow its
  // max width (clear of the ViewCube controls), step the bar through compact levels.
  const bar = modeBar;
  let fitPending = false;
  function overflowing() { return bar && bar.scrollWidth > bar.clientWidth + 1; }
  function fitModeBar() {
    if (!bar) return;
    let cur = 0; for (let l = 1; l <= 5; l++) if (bar.classList.contains('cv-mb-c' + l)) cur = l;
    const setLevel = (l) => { for (let k = 0; k <= 5; k++) { const want = l > 0 && k >= 1 && k <= l; if (bar.classList.contains('cv-mb-c' + k) !== want) bar.classList.toggle('cv-mb-c' + k, want); } };
    if (cur !== 0) setLevel(0);
    let l = 0;
    while (l < 5 && overflowing()) { l++; setLevel(l); }
  }
  function scheduleFit() { if (fitPending) return; fitPending = true; requestAnimationFrame(() => { fitPending = false; fitModeBar(); }); }
  if (bar) {
    new MutationObserver(scheduleFit).observe(bar, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
    if (window.ResizeObserver) { const ro = new ResizeObserver(scheduleFit); ro.observe(bar); const vw = document.getElementById('viewport-wrap'); if (vw) ro.observe(vw); }
    window.addEventListener('resize', scheduleFit);
  }

  // ---------------- Geometry helpers ----------------
  function modelBox() {
    const box = new THREE.Box3();
    const meshes = C.getPartMeshes ? C.getPartMeshes() : null;
    if (meshes) {
      for (const entry of meshes.values()) {
        if (!entry || !entry.mesh || !entry.mesh.visible) continue;
        entry.mesh.updateWorldMatrix(true, false);
        box.expandByObject(entry.mesh);
      }
      if (box.isEmpty()) {
        for (const entry of meshes.values()) {
          if (!entry || !entry.mesh) continue;
          entry.mesh.updateWorldMatrix(true, false);
          box.expandByObject(entry.mesh);
        }
      }
    }
    if (box.isEmpty()) box.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(100, 60, 20));
    return box;
  }
  function boxCorners(b) {
    const out = [];
    for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) out.push(new THREE.Vector3(x, y, z));
    return out;
  }
  function basisOf(n) {
    const nn = n.clone().normalize();
    const ref = Math.abs(nn.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
    const u = new THREE.Vector3().crossVectors(ref, nn).normalize();
    const v = new THREE.Vector3().crossVectors(nn, u).normalize();
    return { u, v, n: nn };
  }
  function computeCutNormal() {
    const { u, v } = basisOf(S.base);
    const n = S.base.clone().normalize();
    const qa = new THREE.Quaternion().setFromAxisAngle(u, THREE.MathUtils.degToRad(S.tiltA));
    const qb = new THREE.Quaternion().setFromAxisAngle(v, THREE.MathUtils.degToRad(S.tiltB));
    n.applyQuaternion(qa).applyQuaternion(qb).normalize();
    if (S.flip) n.negate();
    return n;
  }
  function rangeAlong(n, box) {
    let mn = Infinity, mx = -Infinity;
    for (const c of boxCorners(box)) { const d = c.dot(n); if (d < mn) mn = d; if (d > mx) mx = d; }
    const span = Math.max(mx - mn, 1e-6);
    const m = Math.max(10, span * 0.02);
    return { mn: mn - m, mx: mx + m, rawMin: mn, rawMax: mx };
  }
  // Place anchor from slider fraction: t=0 -> fully uncut (plane at the far side along +cutNormal), t=1 -> fully past.
  function anchorFromT() {
    const n = computeCutNormal();
    const r = rangeAlong(n, modelBox());
    const s = r.mx - S.t * (r.mx - r.mn);
    const cur = S.anchor.dot(n);
    S.anchor.addScaledVector(n, s - cur);
    S.hasAnchor = true;
  }
  function tFromAnchor() {
    const n = computeCutNormal();
    const r = rangeAlong(n, modelBox());
    const s = S.anchor.dot(n);
    S.t = Math.max(0, Math.min(1, (r.mx - s) / (r.mx - r.mn)));
  }

  // ---------------- Solid CAD Cross-Section Caps ----------------
  const capGroup = new THREE.Group();
  capGroup.name = 'ccSectionCaps';
  capGroup.visible = false;
  scene.add(capGroup);

  let hatchTex = null;
  function getHatchTexture() {
    if (hatchTex) return hatchTex;
    const size = 128;
    const cv = document.createElement('canvas');
    cv.width = size; cv.height = size;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.22)';
    ctx.lineWidth = 2;
    const step = 16;
    ctx.beginPath();
    for (let k = -size; k < size * 2; k += step) {
      ctx.moveTo(k, 0);
      ctx.lineTo(k + size, size);
    }
    ctx.stroke();
    hatchTex = new THREE.CanvasTexture(cv);
    hatchTex.wrapS = THREE.RepeatWrapping;
    hatchTex.wrapT = THREE.RepeatWrapping;
    hatchTex.anisotropy = 4;
    if ('colorSpace' in hatchTex && THREE.SRGBColorSpace) hatchTex.colorSpace = THREE.SRGBColorSpace;
    hatchTex.needsUpdate = true;
    return hatchTex;
  }

  // CC-117b: custom hatch. Only the 45° lines take the chosen colour; every cut face keeps its own
  // part colour as the fill. The lines live on a transparent-background texture drawn by a thin overlay
  // mesh per cap (unlit, so the picked colour shows exactly), sharing the cap geometry and UVs.
  let customTex = null, customTexKey = '';
  let whiteTex = null;
  function getWhiteTexture() {
    if (whiteTex) return whiteTex;
    const cv = document.createElement('canvas');
    cv.width = 2; cv.height = 2;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 2, 2);
    whiteTex = new THREE.CanvasTexture(cv);
    if ('colorSpace' in whiteTex && THREE.SRGBColorSpace) whiteTex.colorSpace = THREE.SRGBColorSpace;
    whiteTex.needsUpdate = true;
    return whiteTex;
  }
  function getCustomHatchTexture(hex) {
    if (customTex && customTexKey === hex) return customTex;
    const size = 128;
    if (!customTex) {
      const cv = document.createElement('canvas');
      cv.width = size; cv.height = size;
      customTex = new THREE.CanvasTexture(cv);
      customTex.wrapS = THREE.RepeatWrapping;
      customTex.wrapT = THREE.RepeatWrapping;
      customTex.anisotropy = 4;
      customTex.generateMipmaps = false;   // keep thin lines from fading into averaged mip levels
      customTex.minFilter = THREE.LinearFilter;
      if ('colorSpace' in customTex && THREE.SRGBColorSpace) customTex.colorSpace = THREE.SRGBColorSpace;
    }
    const cv = customTex.image;
    const ctx = cv.getContext('2d');
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, size, size);
    // paint the background with the line colour at alpha 0 so mipmaps / filtering never bleed black into the lines
    ctx.fillStyle = hex;
    ctx.fillRect(0, 0, size, size);
    const img = ctx.getImageData(0, 0, size, size);
    for (let i = 3; i < img.data.length; i += 4) img.data[i] = 0;
    ctx.putImageData(img, 0, 0);
    ctx.strokeStyle = hex;
    ctx.lineWidth = 4;     // slightly bolder than the subtle Part hatch so the colour reads at normal zoom
    ctx.lineCap = 'butt';
    ctx.beginPath();
    for (let k = -size; k < size * 2; k += 16) { ctx.moveTo(k, 0); ctx.lineTo(k + size, size); }
    ctx.stroke();
    customTex.needsUpdate = true;
    customTexKey = hex;
    return customTex;
  }

  // CC-117: re-colour existing caps in place (no geometry rebuild, no new materials/textures per change -> no leaks).
  function applyCapColors() {
    const custom = S.capColorMode === 'custom';
    const baseTex = custom ? getWhiteTexture() : getHatchTexture();
    const lineTex = custom ? getCustomHatchTexture(S.capColor) : customTex;
    for (const c of capGroup.children) {
      if (!c.userData) continue;
      if (c.userData.isSectionHatch) {
        c.visible = custom;
        if (lineTex && c.material.map !== lineTex) { c.material.map = lineTex; c.material.needsUpdate = true; }
        continue;
      }
      if (!c.userData.isSectionCap) continue;
      if (c.isMesh && c.material && c.userData.partCapColor) {
        // fill always stays the part's own colour, in both Part and Custom modes
        if (!c.material.color.equals(c.userData.partCapColor)) c.material.color.copy(c.userData.partCapColor);
        if (c.material.map !== baseTex) { c.material.map = baseTex; c.material.needsUpdate = true; }
      } else if (c.isLineSegments && c.material) {
        // boundary outline stays clean and dark
        if (c.material.color.getHex() !== 0x0f172a) c.material.color.setHex(0x0f172a);
      }
    }
  }

  let capStats = { capCount: 0, capTriangles: 0, capOutlines: 0 };
  let lastCapSig = '';

  function clearCaps() {
    while (capGroup.children.length) {
      const c = capGroup.children.pop();
      if (c.geometry && !c.userData.isSectionHatch) c.geometry.dispose();
      if (c.material) {
        if (Array.isArray(c.material)) c.material.forEach(mm => mm && mm.dispose());
        else c.material.dispose();
      }
    }
    capGroup.visible = false;
    capStats = { capCount: 0, capTriangles: 0, capOutlines: 0 };
    lastCapSig = '';
  }

  function polySignedArea2D(pts) {
    let a = 0;
    const n = pts.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      a += (pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1]);
    }
    return a * 0.5;
  }

  function pointInPoly2D(px, py, poly) {
    let inside = false;
    const n = poly.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = poly[i][0], yi = poly[i][1];
      const xj = poly[j][0], yj = poly[j][1];
      if (((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / (yj - yi) + xi)) {
        inside = !inside;
      }
    }
    return inside;
  }

  function simplifyLoop2D(pts) {
    if (pts.length < 3) return [];
    const dedup = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const prev = dedup.length ? dedup[dedup.length - 1] : pts[pts.length - 1];
      const dx = p[0] - prev[0], dy = p[1] - prev[1];
      if (dx * dx + dy * dy > 1e-8) dedup.push(p);
    }
    if (dedup.length < 3) return [];
    const out = [];
    const n = dedup.length;
    for (let i = 0; i < n; i++) {
      const a = dedup[(i - 1 + n) % n];
      const b = dedup[i];
      const c = dedup[(i + 1) % n];
      const ux = b[0] - a[0], uy = b[1] - a[1];
      const vx = c[0] - b[0], vy = c[1] - b[1];
      const l1 = Math.hypot(ux, uy), l2 = Math.hypot(vx, vy);
      if (l1 < 1e-5 || l2 < 1e-5) continue;
      const cross = Math.abs(ux * vy - uy * vx);
      if (cross > 1e-4 * l1 * l2) out.push(b);
    }
    return out.length >= 3 ? out : dedup;
  }

  // Slice one BufferGeometry (world space) with plane -> array of closed 2D loops in (u, v) basis.
  function sliceMeshToLoops2D(mesh, u, v, nCut, planeOrigin, pNorm, pConst) {
    const geom = mesh.geometry;
    if (!geom || !geom.attributes || !geom.attributes.position) return [];
    const pos = geom.attributes.position;
    const idx = geom.index;
    const vCount = pos.count;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(vCount / 3);
    if (triCount <= 0) return [];

    // World AABB quick-reject
    if (!geom.boundingBox) geom.computeBoundingBox();
    const bb = geom.boundingBox;
    const m = mesh.matrixWorld.elements;
    const nx = pNorm.x, ny = pNorm.y, nz = pNorm.z;
    let minD = Infinity, maxD = -Infinity;
    const xs = [bb.min.x, bb.max.x], ys = [bb.min.y, bb.max.y], zs = [bb.min.z, bb.max.z];
    for (let ix = 0; ix < 2; ix++) for (let iy = 0; iy < 2; iy++) for (let iz = 0; iz < 2; iz++) {
      const lx = xs[ix], ly = ys[iy], lz = zs[iz];
      const wx = m[0] * lx + m[4] * ly + m[8] * lz + m[12];
      const wy = m[1] * lx + m[5] * ly + m[9] * lz + m[13];
      const wz = m[2] * lx + m[6] * ly + m[10] * lz + m[14];
      const d = nx * wx + ny * wy + nz * wz + pConst;
      if (d < minD) minD = d;
      if (d > maxD) maxD = d;
    }
    if (minD > 1e-3 || maxD < -1e-3) return [];

    // Symbolic perturbation (-1e-4 into kept side) avoids coplanar face degeneracies
    const pC = pConst - 1e-4;
    const wxArr = new Float64Array(vCount);
    const wyArr = new Float64Array(vCount);
    const wzArr = new Float64Array(vCount);
    const dArr = new Float64Array(vCount);
    const pArr = pos.array;
    const stride = pos.itemSize || 3;
    for (let i = 0; i < vCount; i++) {
      const o = i * stride;
      const lx = pArr[o], ly = pArr[o + 1], lz = pArr[o + 2];
      const wx = m[0] * lx + m[4] * ly + m[8] * lz + m[12];
      const wy = m[1] * lx + m[5] * ly + m[9] * lz + m[13];
      const wz = m[2] * lx + m[6] * ly + m[10] * lz + m[14];
      wxArr[i] = wx; wyArr[i] = wy; wzArr[i] = wz;
      dArr[i] = nx * wx + ny * wy + nz * wz + pC;
    }

    const ox = planeOrigin.x, oy = planeOrigin.y, oz = planeOrigin.z;
    const ux = u.x, uy = u.y, uz = u.z;
    const vx = v.x, vy = v.y, vz = v.z;
    const cx = nCut.x, cy = nCut.y, cz = nCut.z;
    const iArr = idx ? idx.array : null;

    // Collect oriented 2D segments: [ax, ay, bx, by]
    const segs = [];
    for (let t = 0; t < triCount; t++) {
      const i0 = iArr ? iArr[t * 3] : t * 3;
      const i1 = iArr ? iArr[t * 3 + 1] : t * 3 + 1;
      const i2 = iArr ? iArr[t * 3 + 2] : t * 3 + 2;
      const d0 = dArr[i0], d1 = dArr[i1], d2 = dArr[i2];
      const s0 = d0 >= 0 ? 1 : 0;
      const s1 = d1 >= 0 ? 1 : 0;
      const s2 = d2 >= 0 ? 1 : 0;
      if (s0 === s1 && s1 === s2) continue;

      let pAx = 0, pAy = 0, pAz = 0, pBx = 0, pBy = 0, pBz = 0, got = 0;
      if (s0 !== s1) {
        const f = d0 / (d0 - d1);
        pAx = wxArr[i0] + f * (wxArr[i1] - wxArr[i0]);
        pAy = wyArr[i0] + f * (wyArr[i1] - wyArr[i0]);
        pAz = wzArr[i0] + f * (wzArr[i1] - wzArr[i0]);
        got = 1;
      }
      if (s1 !== s2) {
        const f = d1 / (d1 - d2);
        const px = wxArr[i1] + f * (wxArr[i2] - wxArr[i1]);
        const py = wyArr[i1] + f * (wyArr[i2] - wyArr[i1]);
        const pz = wzArr[i1] + f * (wzArr[i2] - wzArr[i1]);
        if (got === 0) { pAx = px; pAy = py; pAz = pz; got = 1; }
        else { pBx = px; pBy = py; pBz = pz; got = 2; }
      }
      if (got < 2 && s2 !== s0) {
        const f = d2 / (d2 - d0);
        pBx = wxArr[i2] + f * (wxArr[i0] - wxArr[i2]);
        pBy = wyArr[i2] + f * (wyArr[i0] - wyArr[i2]);
        pBz = wzArr[i2] + f * (wzArr[i0] - wzArr[i2]);
        got = 2;
      }
      if (got < 2) continue;

      const sdx = pBx - pAx, sdy = pBy - pAy, sdz = pBz - pAz;
      if (sdx * sdx + sdy * sdy + sdz * sdz < 1e-10) continue;

      // Orient segment so outer contours are CCW and holes are CW in (u, v)
      const e1x = wxArr[i1] - wxArr[i0], e1y = wyArr[i1] - wyArr[i0], e1z = wzArr[i1] - wzArr[i0];
      const e2x = wxArr[i2] - wxArr[i0], e2y = wyArr[i2] - wyArr[i0], e2z = wzArr[i2] - wzArr[i0];
      const tnx = e1y * e2z - e1z * e2y;
      const tny = e1z * e2x - e1x * e2z;
      const tnz = e1x * e2y - e1y * e2x;
      // (seg3 x nCut) . N_tri
      const scx = sdy * cz - sdz * cy;
      const scy = sdz * cx - sdx * cz;
      const scz = sdx * cy - sdy * cx;
      const dot = scx * tnx + scy * tny + scz * tnz;

      const ax = (pAx - ox) * ux + (pAy - oy) * uy + (pAz - oz) * uz;
      const ay = (pAx - ox) * vx + (pAy - oy) * vy + (pAz - oz) * vz;
      const bx = (pBx - ox) * ux + (pBy - oy) * uy + (pBz - oz) * uz;
      const by = (pBx - ox) * vx + (pBy - oy) * vy + (pBz - oz) * vz;
      if (dot < 0) segs.push([bx, by, ax, ay]);
      else segs.push([ax, ay, bx, by]);
    }
    if (!segs.length) return [];

    // Stitch segments into closed 2D loops
    const Q = 1000; // 0.001 mm snap grid
    const keyOf = (x, y) => Math.round(x * Q) + ',' + Math.round(y * Q);
    const startMap = new Map();
    for (let i = 0; i < segs.length; i++) {
      const k = keyOf(segs[i][0], segs[i][1]);
      let arr = startMap.get(k);
      if (!arr) { arr = []; startMap.set(k, arr); }
      arr.push(i);
    }

    const used = new Uint8Array(segs.length);
    const closedLoops = [];
    const openChains = [];

    for (let i = 0; i < segs.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      const s = segs[i];
      const chain = [[s[0], s[1]], [s[2], s[3]]];
      const startKey = keyOf(s[0], s[1]);
      let curX = s[2], curY = s[3];
      let closed = false;
      for (let guard = 0; guard < segs.length; guard++) {
        const curKey = keyOf(curX, curY);
        if (curKey === startKey && chain.length >= 3) {
          chain.pop();
          closed = true;
          break;
        }
        const cand = startMap.get(curKey);
        let nextIdx = -1;
        if (cand) {
          for (let j = 0; j < cand.length; j++) {
            if (!used[cand[j]]) { nextIdx = cand[j]; break; }
          }
        }
        if (nextIdx < 0) break;
        used[nextIdx] = 1;
        const ns = segs[nextIdx];
        curX = ns[2]; curY = ns[3];
        chain.push([curX, curY]);
      }
      if (closed) closedLoops.push(chain);
      else openChains.push(chain);
    }

    // Fallback: stitch any open chains (e.g. non-manifold or mixed-winding meshes)
    const maxSnapSq = 0.25 * 0.25;
    let merged = true;
    while (merged && openChains.length > 0) {
      merged = false;
      for (let a = 0; a < openChains.length; a++) {
        const ca = openChains[a];
        if (!ca) continue;
        const tail = ca[ca.length - 1];
        const head = ca[0];
        const dxSelf = tail[0] - head[0], dySelf = tail[1] - head[1];
        if (ca.length >= 3 && dxSelf * dxSelf + dySelf * dySelf <= maxSnapSq) {
          ca.pop();
          closedLoops.push(ca);
          openChains[a] = null;
          merged = true;
          continue;
        }
        let bestB = -1, bestRev = false, bestD = maxSnapSq;
        for (let b = 0; b < openChains.length; b++) {
          if (b === a || !openChains[b]) continue;
          const cb = openChains[b];
          const b0 = cb[0], b1 = cb[cb.length - 1];
          const d0 = (tail[0] - b0[0]) ** 2 + (tail[1] - b0[1]) ** 2;
          if (d0 < bestD) { bestD = d0; bestB = b; bestRev = false; }
          const d1 = (tail[0] - b1[0]) ** 2 + (tail[1] - b1[1]) ** 2;
          if (d1 < bestD) { bestD = d1; bestB = b; bestRev = true; }
        }
        if (bestB >= 0) {
          const cb = bestRev ? openChains[bestB].slice().reverse() : openChains[bestB];
          for (let k = 1; k < cb.length; k++) ca.push(cb[k]);
          openChains[bestB] = null;
          merged = true;
        }
      }
    }
    for (const c of openChains) {
      if (!c || c.length < 3) continue;
      const d = (c[0][0] - c[c.length - 1][0]) ** 2 + (c[0][1] - c[c.length - 1][1]) ** 2;
      if (d <= 1.0) { c.pop(); if (c.length >= 3) closedLoops.push(c); }
    }

    const valid = [];
    for (const loop of closedLoops) {
      const simp = simplifyLoop2D(loop);
      if (simp.length >= 3 && Math.abs(polySignedArea2D(simp)) > 1e-4) valid.push(simp);
    }
    return valid;
  }

  function buildPartCap(mesh, partColor, u, v, nCut, planeOrigin, pNorm, pConst, isFaded, opacity) {
    const loops = sliceMeshToLoops2D(mesh, u, v, nCut, planeOrigin, pNorm, pConst);
    if (!loops.length) return null;

    // Even-odd nesting hierarchy: even depth = outer contour (CCW), odd depth = hole (CW)
    const meta = loops.map((pts, idx) => {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of pts) {
        if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
      }
      const area = polySignedArea2D(pts);
      return { idx, pts, area, absArea: Math.abs(area), minX, maxX, minY, maxY, depth: 0, parent: -1, holes: [] };
    });

    for (let i = 0; i < meta.length; i++) {
      const p = meta[i].pts[0];
      let bestParent = -1, bestArea = Infinity;
      for (let j = 0; j < meta.length; j++) {
        if (i === j || meta[j].absArea <= meta[i].absArea) continue;
        if (p[0] < meta[j].minX || p[0] > meta[j].maxX || p[1] < meta[j].minY || p[1] > meta[j].maxY) continue;
        if (pointInPoly2D(p[0], p[1], meta[j].pts)) {
          meta[i].depth++;
          if (meta[j].absArea < bestArea) { bestArea = meta[j].absArea; bestParent = j; }
        }
      }
      meta[i].parent = bestParent;
    }

    const outers = [];
    for (let i = 0; i < meta.length; i++) {
      const m = meta[i];
      if (m.depth % 2 === 0) {
        if (m.area < 0) m.pts.reverse();
        outers.push(m);
      } else {
        if (m.area > 0) m.pts.reverse();
        if (m.parent >= 0) meta[m.parent].holes.push(m);
      }
    }

    const positions = [];
    const normals = [];
    const uvs = [];
    const outlinePositions = [];
    const hatchScale = 48; // 48 mm per 128px tile -> 6 mm line spacing
    const capEps = -0.015; // sit flush inside the kept shell
    const lineEps = 0.04;  // sit crisply proud of the cap face
    const ox = planeOrigin.x, oy = planeOrigin.y, oz = planeOrigin.z;
    const ux = u.x, uy = u.y, uz = u.z;
    const vx = v.x, vy = v.y, vz = v.z;
    const cx = nCut.x, cy = nCut.y, cz = nCut.z;

    const emitOutline = (pts) => {
      const n = pts.length;
      for (let i = 0; i < n; i++) {
        const a = pts[i], b = pts[(i + 1) % n];
        outlinePositions.push(
          ox + ux * a[0] + vx * a[1] + cx * lineEps,
          oy + uy * a[0] + vy * a[1] + cy * lineEps,
          oz + uz * a[0] + vz * a[1] + cz * lineEps,
          ox + ux * b[0] + vx * b[1] + cx * lineEps,
          oy + uy * b[0] + vy * b[1] + cy * lineEps,
          oz + uz * b[0] + vz * b[1] + cz * lineEps
        );
      }
    };

    let triTotal = 0;
    for (const outer of outers) {
      emitOutline(outer.pts);
      const contourV2 = outer.pts.map(p => new THREE.Vector2(p[0], p[1]));
      const holesV2 = outer.holes.map(h => {
        emitOutline(h.pts);
        return h.pts.map(p => new THREE.Vector2(p[0], p[1]));
      });
      const faces = THREE.ShapeUtils.triangulateShape(contourV2, holesV2);
      if (!faces || !faces.length) continue;
      const allPts = contourV2.slice();
      for (const h of holesV2) for (const pt of h) allPts.push(pt);
      for (let f = 0; f < faces.length; f++) {
        let i0 = faces[f][0], i1 = faces[f][1], i2 = faces[f][2];
        const a = allPts[i0], b = allPts[i1], c = allPts[i2];
        if (!a || !b || !c) continue;
        // Guarantee CCW in (u, v) so triangle faces +cutNormal
        const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
        const p0 = a, p1 = cross < 0 ? c : b, p2 = cross < 0 ? b : c;
        for (const pt of [p0, p1, p2]) {
          positions.push(
            ox + ux * pt.x + vx * pt.y + cx * capEps,
            oy + uy * pt.x + vy * pt.y + cy * capEps,
            oz + uz * pt.x + vz * pt.y + cz * capEps
          );
          normals.push(cx, cy, cz);
          uvs.push(pt.x / hatchScale, pt.y / hatchScale);
        }
        triTotal++;
      }
    }

    if (!positions.length) return null;

    const capGeom = new THREE.BufferGeometry();
    capGeom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    capGeom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    capGeom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));

    const capMat = new THREE.MeshStandardMaterial({
      color: partColor,
      map: getHatchTexture(),
      roughness: 0.72,
      metalness: 0.04,
      side: THREE.DoubleSide, // CC-221 caps visible from kept side
      transparent: isFaded,
      opacity: isFaded ? Math.min(0.85, opacity) : 1.0,
      depthWrite: !isFaded,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      clippingPlanes: [],
    });

    const capMesh = new THREE.Mesh(capGeom, capMat);
    capMesh.raycast = () => {};
    capMesh.renderOrder = isFaded ? 20 : 10;
    capMesh.userData.isSectionCap = true;
    capMesh.userData.partCapColor = partColor.clone();

    // CC-117b: custom-colour hatch overlay (shares geometry; hidden in Part mode)
    const hatchMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: customTex || getWhiteTexture(),
      transparent: true,
      opacity: isFaded ? Math.min(0.85, opacity) : 1.0,
      depthWrite: false,
      side: THREE.DoubleSide, // CC-221 caps visible from kept side
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      toneMapped: false,
      clippingPlanes: [],
    });
    const hatchMesh = new THREE.Mesh(capGeom, hatchMat);
    hatchMesh.raycast = () => {};
    hatchMesh.renderOrder = isFaded ? 20.5 : 10.5;
    hatchMesh.userData.isSectionHatch = true;
    hatchMesh.visible = S.capColorMode === 'custom';

    let outlineObj = null;
    if (outlinePositions.length) {
      const lineGeom = new THREE.BufferGeometry();
      lineGeom.setAttribute('position', new THREE.Float32BufferAttribute(outlinePositions, 3));
      const lineMat = new THREE.LineBasicMaterial({
        color: 0x0f172a,
        transparent: isFaded,
        opacity: isFaded ? Math.min(0.7, opacity) : 0.92,
        clippingPlanes: [],
      });
      outlineObj = new THREE.LineSegments(lineGeom, lineMat);
      outlineObj.raycast = () => {};
      outlineObj.renderOrder = isFaded ? 21 : 11;
      outlineObj.userData.isSectionCap = true;
    }

    return { capMesh, hatchMesh, outlineObj, triTotal, segCount: outlinePositions.length / 6 };
  }

  function computeCapSignature() {
    const pm = C.getPartMeshes ? C.getPartMeshes() : null;
    let sig = plane.normal.x.toFixed(4) + ',' + plane.normal.y.toFixed(4) + ',' + plane.normal.z.toFixed(4) + ',' + plane.constant.toFixed(4);
    if (!pm) return sig;
    for (const [pid, entry] of pm.entries()) {
      if (!entry || !entry.mesh) continue;
      const mesh = entry.mesh;
      if (!mesh.visible) continue;
      mesh.updateWorldMatrix(true, false);
      const m = mesh.material;
      const mat = Array.isArray(m) ? m[0] : m;
      const e = mesh.matrixWorld.elements;
      sig += '|' + pid + ':' + (mesh.geometry ? mesh.geometry.uuid : '') + ':'
        + e[0].toFixed(3) + ',' + e[5].toFixed(3) + ',' + e[10].toFixed(3) + ','
        + e[12].toFixed(2) + ',' + e[13].toFixed(2) + ',' + e[14].toFixed(2) + ','
        + e[1].toFixed(3) + ',' + e[4].toFixed(3) + ',' + e[8].toFixed(3) + ':'
        + (mat && mat.color ? mat.color.getHexString() : '') + ':'
        + (mat ? (mat.wireframe ? 'w' : 's') + (mat.transparent ? 't' : 'o') + (mat.opacity || 1).toFixed(2) : '');
    }
    return sig;
  }

  function updateCaps(force) {
    if (!S.enabled && !hudActive) { clearCaps(); return; }
    const sig = computeCapSignature();
    if (!force && sig === lastCapSig) return;
    clearCaps();
    lastCapSig = sig;

    const pm = C.getPartMeshes ? C.getPartMeshes() : null;
    if (!pm || !pm.size) return;

    const partsById = new Map();
    try {
      const st = C.getState && C.getState();
      if (st && Array.isArray(st.parts)) for (const p of st.parts) partsById.set(p.id, p);
    } catch (_) {}

    const { u, v } = basisOf(cutNormal);
    const planeOrigin = plane.normal.clone().multiplyScalar(-plane.constant);
    let capCount = 0, capTriangles = 0, capOutlines = 0;

    for (const [pid, entry] of pm.entries()) {
      if (!entry || !entry.mesh || !entry.mesh.visible) continue;
      const mesh = entry.mesh;
      const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      if (!mat || mat.wireframe) continue;
      const opacity = typeof mat.opacity === 'number' ? mat.opacity : 1;
      if (mat.transparent && opacity < 0.05) continue;
      const isFaded = !!(mat.transparent && opacity < 0.99);

      // Derive solid cap color from part color, slightly darkened for CAD cut-face contrast
      const col = new THREE.Color(0x94a3b8);
      const pDef = partsById.get(pid);
      if (mat.map && mat.color && mat.color.getHex() === 0xffffff && pDef && pDef.color) {
        col.set(pDef.color);
      } else if (mat.color) {
        col.copy(mat.color);
      }
      const hsl = { h: 0, s: 0, l: 0 };
      col.getHSL(hsl);
      col.setHSL(hsl.h, Math.min(1, hsl.s * 1.08), Math.max(0.14, hsl.l * 0.86));

      mesh.updateWorldMatrix(true, false);
      const built = buildPartCap(mesh, col, u, v, cutNormal, planeOrigin, plane.normal, plane.constant, isFaded, opacity);
      if (!built) continue;
      capGroup.add(built.capMesh);
      if (built.hatchMesh) capGroup.add(built.hatchMesh);
      if (built.outlineObj) capGroup.add(built.outlineObj);
      capCount++;
      capTriangles += built.triTotal;
      capOutlines += built.segCount;
    }

    capGroup.visible = capCount > 0;
    capStats = { capCount, capTriangles, capOutlines };
    applyCapColors();
  }

  // ---------------- Apply clipping ----------------
  const patched = new Map(); // material -> { planes, side }
  function inHelper(o) { const hv = C.getHudSectionVisual ? C.getHudSectionVisual() : null; for (let q = o; q; q = q.parent) if (q === helper || q === capGroup || (hv && q === hv)) return true; return false; }
  function eachMaterial(fn) {
    scene.traverse((o) => {
      if (!o.material || inHelper(o)) return;
      if (!(o.isMesh || o.isLine || o.isLineSegments || o.isLineLoop || o.isPoints || o.isSprite)) return; // CC-221: sprites too
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) if (m) fn(m, o);
    });
  }

  function applyClipping() {
    if (!S.enabled) { restoreAll(); return; }
    renderer.localClippingEnabled = true;
    cutNormal.copy(computeCutNormal());
    // Keep the side opposite the cut normal: distance = -cutNormal . p + cutNormal . anchor >= 0
    plane.normal.copy(cutNormal).negate();
    plane.constant = cutNormal.dot(S.anchor);
    const live = new Set();
    const partMeshSet = new Set();
    const pm = C.getPartMeshes ? C.getPartMeshes() : null;
    if (pm) for (const en of pm.values()) if (en && en.mesh) partMeshSet.add(en.mesh);

    eachMaterial((m, o) => {
      live.add(m);
      let rec = patched.get(m);
      if (!rec) { rec = { planes: m.clippingPlanes, side: m.side }; patched.set(m, rec); }
      const base = Array.isArray(rec.planes) ? rec.planes.filter(p => p !== plane) : [];
      const want = base.concat([plane]);
      const cur = m.clippingPlanes;
      if (!Array.isArray(cur) || cur.length !== want.length || want.some((p, i) => cur[i] !== p)) {
        m.clippingPlanes = want;
        m.clipShadows = true;
        m.needsUpdate = true; // CC-221: recompile so NUM_CLIPPING_PLANES matches
      }
      // Keep solid part shells FrontSide while sectioning so hollow interiors are never visible;
      // solid cross-section caps cleanly close the cut plane.
      if (o.isMesh && partMeshSet.has(o) && !m.wireframe && (!m.transparent || m.opacity >= 0.99)) {
        if (m.side !== THREE.FrontSide) { m.side = THREE.FrontSide; m.needsUpdate = true; }
      }
    });
    for (const [m] of patched) if (!live.has(m)) { patched.delete(m); }
    updateCaps(false);
  }
  function restoreAll() {
    clearCaps();
    if (!patched.size) return;
    for (const [m, rec] of patched) {
      m.clippingPlanes = rec.planes;
      m.side = rec.side;
      m.needsUpdate = true;
    }
    patched.clear();
  }

  // ---------------- Helper plane visual ----------------
  function renderHelper() {
    while (helper.children.length) {
      const c = helper.children.pop();
      c.geometry && c.geometry.dispose();
      c.material && c.material.dispose();
    }
    const show = S.enabled && S.showPlane;
    helper.visible = show;
    if (!show) return;
    const box = modelBox();
    const size = box.getSize(new THREE.Vector3());
    const diag = Math.max(size.length(), 10);
    const { u, v } = basisOf(cutNormal);
    // Fit rectangle to model projection on the plane tangents, centred on the anchor projected footprint.
    const center = box.getCenter(new THREE.Vector3());
    const pc = S.anchor.clone().add(center.clone().sub(S.anchor).projectOnPlane(cutNormal));
    let hu = 0, hv = 0;
    for (const c of boxCorners(box)) {
      const d = c.clone().sub(pc);
      hu = Math.max(hu, Math.abs(d.dot(u))); hv = Math.max(hv, Math.abs(d.dot(v)));
    }
    hu = hu * 1.08 + diag * 0.01; hv = hv * 1.08 + diag * 0.01;
    const m = new THREE.Matrix4().makeBasis(u, v, cutNormal);
    const q = new THREE.Quaternion().setFromRotationMatrix(m);
    const fill = new THREE.Mesh(
      new THREE.PlaneGeometry(hu * 2, hv * 2),
      new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
    );
    fill.quaternion.copy(q); fill.position.copy(pc).addScaledVector(cutNormal, 0.06); fill.renderOrder = 950;
    fill.raycast = () => {};
    helper.add(fill);
    const corners = [[-hu, -hv], [hu, -hv], [hu, hv], [-hu, hv], [-hu, -hv]].map(([a, b]) => pc.clone().addScaledVector(u, a).addScaledVector(v, b));
    const border = new THREE.Line(new THREE.BufferGeometry().setFromPoints(corners), new THREE.LineBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.9, depthTest: false }));
    border.renderOrder = 951; border.raycast = () => {};
    helper.add(border);
    buildGizmo(pc, diag);
  }

  // ---------------- 3D Push/Pull drag arrow gizmo (Fusion-style) ----------------
  const gizmo = new THREE.Group();
  gizmo.name = 'ccSectionGizmo';
  const gizmoMats = [];
  let gizmoHover = false, gizmoLen = 100, gizmoCenter = new THREE.Vector3();
  let gizmoDrag = null;
  const GIZMO_COLOR = 0xf59e0b, GIZMO_HOVER = 0xfde047;
  function gizmoWorldLen(center, diag) {
    const h = Math.max(canvas.clientHeight || 800, 200);
    const dist = Math.max(camera.position.distanceTo(center), 1);
    const worldPerPx = 2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov || 38) / 2) / h;
    return Math.max(diag * 0.06, Math.min(diag * 0.35, worldPerPx * 110));
  }
  function gizmoMat() {
    const m = new THREE.MeshBasicMaterial({ color: gizmoHover || gizmoDrag ? GIZMO_HOVER : GIZMO_COLOR, depthTest: false, depthWrite: false, transparent: true, opacity: 0.98 });
    gizmoMats.push(m);
    return m;
  }
  function buildGizmo(pc, diag) {
    while (gizmo.children.length) { const c = gizmo.children.pop(); c.geometry && c.geometry.dispose(); }
    for (const m of gizmoMats) m.dispose();
    gizmoMats.length = 0;
    gizmoCenter.copy(pc);
    const L = gizmoWorldLen(pc, diag);
    gizmoLen = L;
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), cutNormal.clone().normalize());
    const shaftR = L * 0.045, headR = L * 0.14, headL = L * 0.30, shaftHalf = L * 0.5 - headL;
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(shaftR, shaftR, shaftHalf * 2, 16), gizmoMat());
    shaft.renderOrder = 980;
    gizmo.add(shaft);
    for (const sgn of [1, -1]) {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(headR, headL, 20), gizmoMat());
      cone.position.y = sgn * (shaftHalf + headL / 2);
      if (sgn < 0) cone.rotation.z = Math.PI;
      cone.renderOrder = 981;
      gizmo.add(cone);
    }
    const hub = new THREE.Mesh(new THREE.SphereGeometry(L * 0.075, 16, 12), gizmoMat());
    hub.renderOrder = 982;
    gizmo.add(hub);
    const hit = new THREE.Mesh(new THREE.CylinderGeometry(L * 0.24, L * 0.24, L * 1.25, 10),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, depthTest: false }));
    hit.userData.ccSectionGizmoHit = true;
    gizmo.add(hit);
    gizmo.quaternion.copy(q);
    gizmo.position.copy(pc);
    helper.add(gizmo);
  }
  function setGizmoHighlight() {
    const c = gizmoHover || gizmoDrag ? GIZMO_HOVER : GIZMO_COLOR;
    for (const m of gizmoMats) m.color.setHex(c);
    gizmo.scale.setScalar(gizmoHover || gizmoDrag ? 1.12 : 1);
  }
  const gizmoRay = new THREE.Raycaster();
  const gizmoNdc = new THREE.Vector2();
  function gizmoHitAt(e) {
    if (!(S.enabled && S.showPlane) || !helper.visible || S.picking) return false;
    const rect = canvas.getBoundingClientRect();
    gizmoNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    gizmoNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    gizmoRay.setFromCamera(gizmoNdc, camera);
    gizmo.updateMatrixWorld(true);
    return gizmoRay.intersectObject(gizmo, true).length > 0;
  }
  function axisScreen() {
    const rect = canvas.getBoundingClientRect();
    const a = gizmoCenter.clone().project(camera);
    const b = gizmoCenter.clone().add(cutNormal).project(camera);
    const ax = (a.x * 0.5 + 0.5) * rect.width, ay = (-a.y * 0.5 + 0.5) * rect.height;
    const bx = (b.x * 0.5 + 0.5) * rect.width, by = (-b.y * 0.5 + 0.5) * rect.height;
    return { dx: bx - ax, dy: by - ay };
  }
  const pill = document.createElement('div');
  pill.id = 'ccs-drag-pill';
  pill.style.cssText = 'position:fixed;z-index:60;pointer-events:none;display:none;background:rgba(15,23,42,0.9);color:#fde68a;border:1px solid rgba(245,158,11,0.8);border-radius:999px;padding:3px 10px;font-size:12px;font-weight:700;box-shadow:0 3px 10px rgba(15,23,42,0.3);white-space:nowrap;';
  document.body.appendChild(pill);
  function pillText(deltaMm) {
    const tilted = !!(S.tiltA || S.tiltB) || S.axis === 'face';
    const n = computeCutNormal();
    const r = rangeAlong(n, modelBox());
    const pos = S.anchor.dot(n) - r.rawMin;
    const name = tilted ? 'Depth' : S.axis.toUpperCase();
    const d = Math.abs(deltaMm) < 1e-6 ? 0 : deltaMm;
    return name + ': ' + fmtPos(Math.abs(pos) < 1e-6 ? 0 : pos) + '  (' + (d >= 0 ? '+' : '−') + fmtPos(Math.abs(d)) + ')';
  }
  function showPill(e, deltaMm) {
    pill.textContent = pillText(deltaMm);
    pill.style.display = 'block';
    pill.style.left = (e.clientX + 18) + 'px';
    pill.style.top = (e.clientY - 34) + 'px';
  }
  function hidePill() { pill.style.display = 'none'; }

  function moveAnchorAlongNormal(delta) {
    const n = computeCutNormal();
    const r = rangeAlong(n, modelBox());
    let sv = S.anchor.dot(n) + delta;
    sv = Math.max(r.mn, Math.min(r.mx, sv));
    S.anchor.addScaledVector(n, sv - S.anchor.dot(n));
    S.hasAnchor = true;
    tFromAnchor();
    refresh(false);
  }

  canvas.addEventListener('pointermove', (e) => {
    if (gizmoDrag) return;
    const hit = e.buttons === 0 && gizmoHitAt(e);
    if (hit !== gizmoHover) {
      gizmoHover = hit;
      setGizmoHighlight();
      canvas.style.cursor = hit ? 'grab' : '';
    }
  }, true);
  canvas.addEventListener('pointerleave', () => { if (gizmoHover && !gizmoDrag) { gizmoHover = false; setGizmoHighlight(); canvas.style.cursor = ''; } });
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !gizmoHitAt(e)) return;
    e.stopPropagation(); e.preventDefault();
    const ax = axisScreen();
    const len = Math.hypot(ax.dx, ax.dy);
    gizmoDrag = {
      id: e.pointerId,
      x: e.clientX, y: e.clientY,
      ux: len > 1e-3 ? ax.dx / len : 0, uy: len > 1e-3 ? ax.dy / len : -1,
      pxPerUnit: len > 1e-3 ? len : 1,
      degenerate: len <= 1e-3,
      startS: S.anchor.dot(computeCutNormal()),
      prevControls: C.controls ? C.controls.enabled : true,
    };
    if (C.controls) C.controls.enabled = false;
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
    canvas.style.cursor = 'grabbing';
    setGizmoHighlight();
    showPill(e, 0);
  }, true);
  window.addEventListener('pointermove', (e) => {
    if (!gizmoDrag || e.pointerId !== gizmoDrag.id) return;
    e.stopPropagation(); e.preventDefault();
    const mx = e.clientX - gizmoDrag.x, my = e.clientY - gizmoDrag.y;
    const px = gizmoDrag.degenerate ? -my : (mx * gizmoDrag.ux + my * gizmoDrag.uy);
    const target = gizmoDrag.startS + px / gizmoDrag.pxPerUnit;
    moveAnchorAlongNormal(target - S.anchor.dot(computeCutNormal()));
    showPill(e, S.anchor.dot(computeCutNormal()) - gizmoDrag.startS);
  }, true);
  function endGizmoDrag(e) {
    if (!gizmoDrag || (e && e.pointerId !== undefined && e.pointerId !== gizmoDrag.id)) return;
    if (C.controls) C.controls.enabled = gizmoDrag.prevControls;
    try { canvas.releasePointerCapture(gizmoDrag.id); } catch (_) {}
    gizmoDrag = null;
    hidePill();
    gizmoHover = !!(e && e.clientX !== undefined && gizmoHitAt(e));
    canvas.style.cursor = gizmoHover ? 'grab' : '';
    setGizmoHighlight();
    syncUi();
  }
  window.addEventListener('pointerup', endGizmoDrag, true);
  window.addEventListener('pointercancel', endGizmoDrag, true);

  // ---------------- Labels & measurements on the clipped side ----------------
  const _p = new THREE.Vector3();
  function ptOf(v) {
    if (!v) return null;
    if (Array.isArray(v) && v.length >= 3) return new THREE.Vector3(Number(v[0]), Number(v[1]), Number(v[2]));
    if (typeof v === 'object' && v.x !== undefined) return new THREE.Vector3(Number(v.x), Number(v.y), Number(v.z));
    return null;
  }
  function isClipped(p) { return S.enabled && plane.distanceToPoint(p) < -1e-4; }
  function markEl(el, clip) {
    if (!el) return;
    if (el.classList.contains('cv-sec-clipped') !== clip) el.classList.toggle('cv-sec-clipped', clip);
  }
  function updateLabels() {
    const g = document.getElementById('v014-2d-labels');
    if (g) for (const el of g.children) {
      let clip = false;
      if (S.enabled && el.dataset.lx !== undefined) {
        _p.set(Number(el.dataset.lx), Number(el.dataset.ly), Number(el.dataset.lz));
        clip = isClipped(_p);
      }
      markEl(el, clip);
    }
    for (const el of document.querySelectorAll('.placed-dim-badge, .live-dim-pill')) {
      let clip = false;
      const d = el._cvPlacedDim;
      const a1 = d && ptOf(d.p1), a2 = d && ptOf(d.p2);
      if (S.enabled && a1 && a2) {
        _p.copy(a1).add(a2).multiplyScalar(0.5);
        const ov = d && ptOf(d.offsetVec);
        if (ov) _p.add(ov);
        clip = isClipped(_p);
      }
      markEl(el, clip);
    }
    // 3D dimension lines: clip them with the same plane.
    const dg = C.getDimsGroup && C.getDimsGroup();
    if (dg) dg.traverse((o) => {
      if (!o.material || o.isMesh && false) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m) continue;
        if (S.enabled) {
          if (!patched.has(m)) patched.set(m, { planes: m.clippingPlanes, side: m.side });
          const rec = patched.get(m);
          const base = Array.isArray(rec.planes) ? rec.planes.filter(p => p !== plane) : [];
          const want = base.concat([plane]);
          if (!Array.isArray(m.clippingPlanes) || m.clippingPlanes.length !== want.length) m.clippingPlanes = want;
        }
      }
    });
  }

  // Label / badge layers are rebuilt every frame by the app; re-apply clipping right after each rebuild.
  let lblQueued = false;
  const lblObs = new MutationObserver(() => {
    if (lblQueued || !S.enabled) return;
    lblQueued = true;
    queueMicrotask(() => { lblQueued = false; try { updateLabels(); } catch (_) {} });
  });
  for (const sel of ['#v014-2d-labels', '#viewport-wrap', 'body']) {
    const root = document.querySelector(sel);
    if (root) { lblObs.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] }); break; }
  }

  // ---------------- Units ----------------
  function unitsIn() { try { return C.getUnits && C.getUnits() === 'in'; } catch (_) { return false; } }
  function fmtPos(mm) {
    try { if (C.fmtLenNum) { const s = C.fmtLenNum(mm); return unitsIn() ? s + '"' : s + ' mm'; } } catch (_) {}
    return unitsIn() ? (mm / 25.4).toFixed(3) + '"' : mm.toFixed(1) + ' mm';
  }
  function parsePos(str) {
    let s = String(str || '').trim();
    try { if (C.parseLenMm) { const v = C.parseLenMm(s); if (Number.isFinite(v)) return v; } } catch (_) {}
    const v = parseFloat(s.replace(/[^0-9.\-\/ ]/g, ''));
    if (!Number.isFinite(v)) return NaN;
    return unitsIn() && !/mm/i.test(s) ? v * 25.4 : v;
  }

  // ---------------- UI sync ----------------
  function syncUi() {
    wrap.classList.toggle('off', !S.enabled);
    wrap.setAttribute('aria-checked', S.enabled ? 'true' : 'false');
    const ew = wrap.querySelector('.cvp-eye-wrap');
    const want = S.enabled ? 'on' : 'off';
    if (ew.dataset.state !== want) { ew.innerHTML = S.enabled ? EYE_ON : EYE_OFF; ew.dataset.state = want; }
    pillEl.classList.toggle('hidden', !S.enabled);
    pillEl.querySelectorAll('[data-ccs-axis]').forEach(b => {
      b.classList.toggle('active', b.dataset.ccsAxis === S.axis && !S.picking);
      b.classList.toggle('picking', b.dataset.ccsAxis === 'face' && S.picking);
    });
    $('ccs-pick').textContent = S.picking ? 'Click face\u2026' : 'Pick Face';
    const sl = $('ccs-depth');
    if (document.activeElement !== sl) sl.value = String(Math.round(S.t * 1000));
    const n = computeCutNormal();
    const box = modelBox();
    const r = rangeAlong(n, box);
    const posMm = S.anchor.dot(n) - r.rawMin;
    const inp = $('ccs-pos');
    if (document.activeElement !== inp) inp.value = fmtPos(Math.abs(posMm) < 1e-6 ? 0 : posMm);
    const axName = S.axis === 'face' ? 'Face' : S.axis.toUpperCase();
    inp.title = 'Distance from the ' + (S.flip ? 'far' : 'near') + ' side of the model along ' + ((S.tiltA || S.tiltB) ? 'the cut direction' : axName) + ' (type a value to move the cut)';
    $('ccs-flip').classList.toggle('flipped', S.flip);
    const sp = $('ccs-showplane');
    sp.classList.toggle('off', !S.showPlane);
    sp.setAttribute('aria-checked', S.showPlane ? 'true' : 'false');
  }

  function refresh(reanchor) {
    if (reanchor) anchorFromT();
    applyClipping();
    renderHelper();
    updateLabels();
    syncUi();
  }

  // ---------------- Actions ----------------
  function setEnabled(on) {
    on = !!on;
    if (on === S.enabled) { if (on) S.open = true; syncUi(); return; }
    S.enabled = on;
    if (on) {
      S.open = true;
      if (!S.hasAnchor) {
        S.t = 0.5;
        anchorFromT();
        // CC-221: Ensure initial section plane slices through at least one solid (never an empty gap between parts)
        try {
          const n = computeCutNormal();
          const s0 = S.anchor.dot(n);
          const pm = C.getPartMeshes ? C.getPartMeshes() : null;
          const st = C.getState ? C.getState() : null;
          const refIds = new Set((st && Array.isArray(st.parts)) ? st.parts.filter(p => p.is_reference).map(p => p.id) : []);
          const selId = C.getSelectedPartId ? C.getSelectedPartId() : null;
          let hitsAny = false;
          let bestBox = null, bestScore = -1;
          if (pm && pm.size) {
            for (const [pid, entry] of pm.entries()) {
              if (!entry || !entry.mesh || !entry.mesh.visible) continue;
              entry.mesh.updateWorldMatrix(true, false);
              const pb = new THREE.Box3().setFromObject(entry.mesh);
              if (pb.isEmpty()) continue;
              const pr = rangeAlong(n, pb);
              const margin = Math.min(0.5, (pr.mx - pr.mn) * 0.05);
              if (pr.mn + margin < s0 && s0 < pr.mx - margin) hitsAny = true;
              const sz = pb.getSize(new THREE.Vector3());
              const vol = Math.max(1e-3, sz.x * sz.y * sz.z);
              const score = vol * (pid === selId ? 10 : 1) * (refIds.has(pid) ? 0.01 : 1);
              if (score > bestScore) { bestScore = score; bestBox = pb; }
            }
          }
          if (!hitsAny && bestBox) {
            bestBox.getCenter(S.anchor);
            S.hasAnchor = true;
            tFromAnchor();
          }
        } catch (_) {}
      } else tFromAnchor();
    } else {
      setPicking(false);
    }
    refresh(false);
    try {
      const st = capture();
      const appSt = C.getState ? C.getState() : null;
      const curMeta = (appSt && appSt.scene_meta) ? { ...appSt.scene_meta } : {};
      curMeta.section = { enabled: !!st.enabled, showPlane: st.showPlane !== false, axis: st.axis, origin: st.anchor, normal: st.normal };
      if (appSt) appSt.scene_meta = curMeta;
      fetch('/api/scene/meta', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(curMeta) }).catch(() => {});
    } catch (_) {}
  }
  function setAxis(ax) {
    if (ax === 'face') { setPicking(!S.picking); return; }
    setPicking(false);
    S.axis = ax;
    S.base.set(ax === 'x' ? 1 : 0, ax === 'y' ? 1 : 0, ax === 'z' ? 1 : 0);
    if (!S.enabled) S.enabled = true;
    S.open = true;
    // keep slider fraction; re-place anchor along new normal but keep lateral position sensible: reset lateral to centre
    const c = modelBox().getCenter(new THREE.Vector3());
    S.anchor.copy(c);
    refresh(true);
  }
  function setFlip(f) { S.flip = !!f; if (!S.enabled) S.enabled = true; refresh(true); }
  function setTilt(a, b, keepAnchor) {
    if (a !== undefined && a !== null && Number.isFinite(Number(a))) S.tiltA = Math.max(-90, Math.min(90, Number(a)));
    if (b !== undefined && b !== null && Number.isFinite(Number(b))) S.tiltB = Math.max(-90, Math.min(90, Number(b)));
    if (S.tiltA || S.tiltB) S.tiltOpen = true;
    // tilt about the current slice point: anchor stays put
    tFromAnchor();
    refresh(false);
  }
  function setDepthT(t) { S.t = Math.max(0, Math.min(1, t)); if (!S.enabled) S.enabled = true; refresh(true); }
  function setPositionMm(mm) {
    const n = computeCutNormal();
    const r = rangeAlong(n, modelBox());
    const s = r.rawMin + mm;
    S.anchor.addScaledVector(n, s - S.anchor.dot(n));
    S.hasAnchor = true;
    tFromAnchor();
    if (!S.enabled) S.enabled = true;
    refresh(false);
  }

  // Pick Face
  function setPicking(on) {
    on = !!on;
    if (on === S.picking) return;
    S.picking = on;
    document.body.classList.toggle('ccs-picking', on);
    if (on) { if (!S.enabled) { S.enabled = true; if (!S.hasAnchor) { S.t = 0.5; anchorFromT(); } refresh(false); } if (C.setHint) C.setHint('Section View: click any 3D face to align the cut plane to it (Esc to cancel)'); }
    syncUi();
  }
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let downPt = null;
  canvas.addEventListener('pointerdown', (e) => { if (S.picking) downPt = [e.clientX, e.clientY]; }, true);
  canvas.addEventListener('pointerup', (e) => {
    if (!S.picking || e.button !== 0 || !downPt) return;
    const moved = Math.hypot(e.clientX - downPt[0], e.clientY - downPt[1]);
    downPt = null;
    if (moved > 4) return; // orbit drag, keep picking
    const rect = canvas.getBoundingClientRect();
    ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    ray.setFromCamera(ndc, camera);
    const meshes = [];
    const pm = C.getPartMeshes ? C.getPartMeshes() : null;
    if (pm) for (const en of pm.values()) if (en && en.mesh && en.mesh.visible) meshes.push(en.mesh);
    const hits = ray.intersectObjects(meshes, false).filter(h => !S.enabled || plane.distanceToPoint(h.point) >= -1e-4);
    if (!hits.length) return;
    e.stopPropagation(); e.preventDefault();
    const h = hits[0];
    const nrm = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld).normalize() : new THREE.Vector3(0, 0, 1);
    S.axis = 'face';
    S.base.copy(nrm);
    S.tiltA = 0; S.tiltB = 0;
    // Plane lies on the picked face: anchor = hit point; choose flip so the side toward the camera is cut away.
    S.anchor.copy(h.point);
    S.hasAnchor = true;
    const toCam = camera.position.clone().sub(h.point);
    S.flip = S.base.dot(toCam) < 0;
    setPicking(false);
    S.enabled = true;
    tFromAnchor();
    refresh(false);
    if (C.showToast) C.showToast('Section plane aligned to picked face — drag Depth to slice in from it');
  }, true);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.picking) setPicking(false); }, true);

  // ---------------- Wiring ----------------
  wrap.addEventListener('click', () => setEnabled(!S.enabled));
  pillEl.querySelectorAll('[data-ccs-axis]').forEach(b => b.addEventListener('click', () => setAxis(b.dataset.ccsAxis)));
  $('ccs-depth').addEventListener('input', (e) => setDepthT(Number(e.target.value) / 1000));
  const posInp = $('ccs-pos');
  function commitPos() { const v = parsePos(posInp.value); if (Number.isFinite(v)) setPositionMm(v); syncUi(); }
  posInp.addEventListener('change', commitPos);
  posInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commitPos(); posInp.blur(); } });
  $('ccs-flip').addEventListener('click', () => setFlip(!S.flip));
  $('ccs-mid').addEventListener('click', () => setDepthT(0.5));
  $('ccs-showplane').addEventListener('click', () => { S.showPlane = !S.showPlane; renderHelper(); syncUi(); });
  $('ccs-off').addEventListener('click', () => setEnabled(false));

  // ---------------- CC-117: Cap Color (Part | Custom) ----------------
  function syncCapColorUi() {
    const grp = $('ccs-capcolor'); if (!grp) return;
    const custom = S.capColorMode === 'custom';
    grp.classList.toggle('custom', custom);
    const pb = $('ccs-cap-part');
    pb.classList.toggle('active', !custom);
    pb.setAttribute('aria-checked', custom ? 'false' : 'true');
    const ci = $('ccs-cap-color');
    if (ci.value.toLowerCase() !== S.capColor) ci.value = S.capColor;
    $('ccs-cap-swatch').style.background = S.capColor;
    ci.title = custom ? ('Custom hatch line color ' + S.capColor + ' \u2014 click to change') : 'Custom hatch line color \u2014 click to draw the 45\u00b0 cross-hatch lines in one chosen color (cut faces keep their part colors)';
  }
  function setCapColor(mode, hex) {
    if (mode === 'custom' || mode === 'part') S.capColorMode = mode;
    const h = normHex(hex); if (h) S.capColor = h;
    persistLocal();
    applyCapColors();
    syncCapColorUi();
  }
  $('ccs-cap-part').addEventListener('click', () => setCapColor(S.capColorMode === 'part' ? 'custom' : 'part'));
  {
    const ci = $('ccs-cap-color');
    const toCustom = () => { if (S.capColorMode !== 'custom') setCapColor('custom'); };
    ci.addEventListener('pointerdown', toCustom);
    ci.addEventListener('click', toCustom);
    ci.addEventListener('focus', toCustom);
    ci.addEventListener('input', () => setCapColor('custom', ci.value));
    ci.addEventListener('change', () => setCapColor('custom', ci.value));
  }
  syncCapColorUi();

  // ---------------- CC-221: Section Plane HUD (X tool, app.js sectionState) ----------------
  let hudActive = false;
  function hudPlane() {
    if (S.enabled) return null;
    try { return C.getHudSectionPlane ? C.getHudSectionPlane() : null; } catch (_) { return null; }
  }
  function applyHudClipping(hp) {
    hudActive = true;
    renderer.localClippingEnabled = true;
    plane.normal.copy(hp.normal);
    plane.constant = hp.constant;
    cutNormal.copy(hp.normal).negate();
    const live = new Set();
    const partMeshSet = new Set();
    const pm = C.getPartMeshes ? C.getPartMeshes() : null;
    if (pm) for (const en of pm.values()) if (en && en.mesh) partMeshSet.add(en.mesh);
    eachMaterial((m, o) => {
      live.add(m);
      let rec = patched.get(m);
      if (!rec) { rec = { planes: m.clippingPlanes, side: m.side }; patched.set(m, rec); }
      const base = Array.isArray(rec.planes) ? rec.planes.filter(p => p !== plane) : [];
      const want = base.concat([plane]);
      const cur = m.clippingPlanes;
      if (!Array.isArray(cur) || cur.length !== want.length || want.some((p, i) => cur[i] !== p)) {
        m.clippingPlanes = want;
        m.clipShadows = true;
        m.needsUpdate = true; // CC-221: recompile so NUM_CLIPPING_PLANES matches
      }
      if (o.isMesh && partMeshSet.has(o) && !m.wireframe && (!m.transparent || m.opacity >= 0.99)) {
        if (m.side !== THREE.FrontSide) { m.side = THREE.FrontSide; m.needsUpdate = true; }
      }
    });
    for (const [m] of patched) if (!live.has(m)) { patched.delete(m); }
    updateCaps(false);
  }

  // ---------------- Render hook: keep clipping applied to rebuilt materials ----------------
  const origRender = renderer.render;
  let lastBoxSig = '';
  renderer.render = function (sc, cam) {
    if (sc === scene) {
      if (S.enabled) {
        applyClipping();
        updateLabels();
        const b = modelBox();
        const sig = b.min.toArray().concat(b.max.toArray()).map(v => v.toFixed(2)).join(',');
        if (sig !== lastBoxSig) { lastBoxSig = sig; renderHelper(); syncUi(); }
        if (helper.visible && gizmo.parent) {
          const want = gizmoWorldLen(gizmoCenter, Math.max(modelBox().getSize(new THREE.Vector3()).length(), 10));
          if (Math.abs(want - gizmoLen) / Math.max(gizmoLen, 1e-6) > 0.04) renderHelper();
        }
      } else {
        const hp = hudPlane();
        if (hp) applyHudClipping(hp);
        else if (hudActive) { hudActive = false; restoreAll(); }
      }
    }
    return origRender.call(this, sc, cam);
  };

  // ---------------- Scenes ----------------
  function capture() {
    return {
      enabled: S.enabled,
      axis: S.axis,
      base: S.base.toArray(),
      normal: computeCutNormal().toArray(),
      anchor: S.anchor.toArray(),
      offset: S.anchor.dot(computeCutNormal()),
      t: S.t,
      flip: S.flip,
      tiltA: S.tiltA,
      tiltB: S.tiltB,
      showPlane: S.showPlane,
      hasAnchor: S.hasAnchor,
    };
  }
  function restore(st) {
    if (!st || typeof st !== 'object') {
      // Scenes saved before Section View existed: leave current state alone.
      return false;
    }
    S.axis = ['x', 'y', 'z', 'face'].includes(st.axis) ? st.axis : 'x';
    if (Array.isArray(st.base)) S.base.fromArray(st.base).normalize();
    else S.base.set(S.axis === 'y' ? 0 : S.axis === 'z' ? 0 : 1, S.axis === 'y' ? 1 : 0, S.axis === 'z' ? 1 : 0);
    S.flip = !!st.flip;
    S.tiltA = Number(st.tiltA) || 0;
    S.tiltB = Number(st.tiltB) || 0;
    S.showPlane = st.showPlane !== false;
    if (Array.isArray(st.anchor)) { S.anchor.fromArray(st.anchor); S.hasAnchor = true; }
    if (typeof st.t === 'number') S.t = st.t;
    setPicking(false);
    S.enabled = !!st.enabled;
    if (S.enabled) S.open = true;
    if (S.enabled && !S.hasAnchor) anchorFromT();
    refresh(false);
    return true;
  }

  window.ChipCADSection = {
    get enabled() { return S.enabled; },
    isEnabled: () => S.enabled,
    getState: capture,
    getCapColor: () => ({ mode: S.capColorMode, color: S.capColor }),
    setCapColor: (mode, hex) => setCapColor(mode, hex),
    capColors: () => capGroup.children.filter(c => c.isMesh && c.userData.partCapColor).map(c => '#' + c.material.color.getHexString()),
    hatchInfo: () => ({ mode: S.capColorMode, color: S.capColor, overlays: capGroup.children.filter(c => c.userData.isSectionHatch).length, overlaysVisible: capGroup.children.filter(c => c.userData.isSectionHatch && c.visible).length, caps: capGroup.children.filter(c => c.isMesh && c.userData.partCapColor).length, children: capGroup.children.length }),
    isClipped,
    setEnabled,
    setAxis,
    setFlip,
    setTilt,
    setDepthT,
    setPositionMm,
    pickFace: () => setPicking(true),
    capture,
    restore,
    getPlane: () => ({ normal: plane.normal.toArray(), constant: plane.constant, cutNormal: cutNormal.toArray(), anchor: S.anchor.toArray() }),
    gizmoInfo: () => {
      const rect = canvas.getBoundingClientRect();
      gizmo.updateMatrixWorld(true);
      const c = gizmoCenter.clone().project(camera);
      const tip = gizmoCenter.clone().addScaledVector(cutNormal, gizmoLen * 0.5).project(camera);
      const toScr = (q) => [rect.left + (q.x * 0.5 + 0.5) * rect.width, rect.top + (-q.y * 0.5 + 0.5) * rect.height];
      return { visible: helper.visible && gizmo.parent === helper && S.enabled && S.showPlane, center: toScr(c), tip: toScr(tip), len: gizmoLen, dragging: !!gizmoDrag, hover: gizmoHover, controlsEnabled: C.controls ? C.controls.enabled : null, pill: pill.style.display !== 'none' ? pill.textContent : null };
    },
    debugInfo: () => {
      let clipped = 0, total = 0, frontSideParts = 0;
      const pm = C.getPartMeshes ? C.getPartMeshes() : null;
      const partMeshSet = new Set();
      if (pm) for (const en of pm.values()) if (en && en.mesh) partMeshSet.add(en.mesh);
      eachMaterial((m, o) => {
        total++;
        if (Array.isArray(m.clippingPlanes) && m.clippingPlanes.includes(plane)) clipped++;
        if (o.isMesh && partMeshSet.has(o) && m.side === THREE.FrontSide) frontSideParts++;
      });
      const r = rangeAlong(computeCutNormal(), modelBox());
      const labels = [...document.querySelectorAll('#v014-2d-labels > *, .placed-dim-badge')].map(el => ({ t: el.textContent.trim().slice(0, 30), hidden: el.classList.contains('cv-sec-clipped') }));
      return { enabled: S.enabled, total, clipped, frontSideParts, capCount: capStats.capCount, capTriangles: capStats.capTriangles, capOutlines: capStats.capOutlines, capVisible: capGroup.visible, range: { min: r.mn, max: r.mx, rawMin: r.rawMin, rawMax: r.rawMax }, helperVisible: helper.visible, localClipping: renderer.localClippingEnabled, patched: patched.size, labels };
    },
  };

  refresh(false);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
