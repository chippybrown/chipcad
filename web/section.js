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
  };
  try {
    const sv = JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {};
    if (typeof sv.open === 'boolean') S.open = sv.open;
  } catch (_) {}
  function persistLocal() { try { localStorage.setItem(LS_KEY, JSON.stringify({ open: S.open })); } catch (_) {} }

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
        if (!entry || !entry.mesh) continue;
        entry.mesh.updateWorldMatrix(true, false);
        box.expandByObject(entry.mesh);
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
    const m = span * 0.02 + 0.01;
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

  // ---------------- Apply clipping ----------------
  const patched = new Map(); // material -> { planes, side }
  function inHelper(o) { for (let q = o; q; q = q.parent) if (q === helper) return true; return false; }
  function eachMaterial(fn) {
    scene.traverse((o) => {
      if (!o.material || inHelper(o)) return;
      if (!(o.isMesh || o.isLine || o.isLineSegments || o.isLineLoop || o.isPoints)) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) if (m) fn(m, o);
    });
  }
  function tintBackFaces(mat) {
    if (mat.userData.ccSecTint) return;
    mat.userData.ccSecTint = { prev: mat.onBeforeCompile, prevKey: mat.customProgramCacheKey };
    const prev = mat.onBeforeCompile;
    mat.onBeforeCompile = function (shader, rnd) {
      if (typeof prev === 'function') prev.call(this, shader, rnd);
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <color_fragment>',
        '#include <color_fragment>\n\tif ( ! gl_FrontFacing ) { diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.55, 0.27, 0.07 ), 0.55 ); }'
      );
    };
    const prevKey = mat.customProgramCacheKey;
    mat.customProgramCacheKey = function () { return (typeof prevKey === 'function' ? prevKey.call(this) : '') + '|ccSecBack'; };
    mat.needsUpdate = true;
  }
  function untintBackFaces(mat) {
    const t = mat.userData.ccSecTint;
    if (!t) return;
    mat.onBeforeCompile = t.prev;
    mat.customProgramCacheKey = t.prevKey;
    delete mat.userData.ccSecTint;
    mat.needsUpdate = true;
  }

  function applyClipping() {
    if (!S.enabled) { restoreAll(); return; }
    renderer.localClippingEnabled = true;
    cutNormal.copy(computeCutNormal());
    // Keep the side opposite the cut normal: distance = -cutNormal . p + cutNormal . anchor >= 0
    plane.normal.copy(cutNormal).negate();
    plane.constant = cutNormal.dot(S.anchor);
    const live = new Set();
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
      }
      if (o.isMesh && !o.userData.isSectionPlane) {
        if (m.side !== THREE.DoubleSide) m.side = THREE.DoubleSide;
        if (m.isMeshStandardMaterial || m.isMeshPhysicalMaterial || m.isMeshPhongMaterial || m.isMeshLambertMaterial) tintBackFaces(m);
      }
    });
    for (const [m] of patched) if (!live.has(m)) { patched.delete(m); }
  }
  function restoreAll() {
    if (!patched.size) return;
    for (const [m, rec] of patched) {
      m.clippingPlanes = rec.planes;
      m.side = rec.side;
      untintBackFaces(m);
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
      new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.10, side: THREE.DoubleSide, depthWrite: false })
    );
    fill.quaternion.copy(q); fill.position.copy(pc); fill.renderOrder = 950;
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
      if (!S.hasAnchor) { S.t = 0.5; anchorFromT(); }
      else tFromAnchor();
    } else {
      setPicking(false);
    }
    refresh(false);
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
    getState: capture,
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
      let clipped = 0, total = 0, tinted = 0;
      eachMaterial((m) => { total++; if (Array.isArray(m.clippingPlanes) && m.clippingPlanes.includes(plane)) clipped++; if (m.userData.ccSecTint) tinted++; });
      const labels = [...document.querySelectorAll('#v014-2d-labels > *, .placed-dim-badge')].map(el => ({ t: el.textContent.trim().slice(0, 30), hidden: el.classList.contains('cv-sec-clipped') }));
      return { enabled: S.enabled, total, clipped, tinted, helperVisible: helper.visible, localClipping: renderer.localClippingEnabled, patched: patched.size, labels };
    },
  };

  refresh(false);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
