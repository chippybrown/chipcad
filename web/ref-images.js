// ChipCAD reference (trace) images.
// Import JPG / PNG / WebP, place on XY / XZ / YZ or a picked face, scale by two
// points + a typed real distance, then move, rotate, fade, lock, hide, or show.
// Images sit behind geometry, are not selectable while locked, and are stored
// inside the .chipcad project. They are never exported as solids or CAM paths.
(function () {
  'use strict';

  const META_KEY = 'referenceImages';
  const DEFAULT_WIDTH_MM = 200;
  const BEHIND_MM = 0.08;
  const MAX_EDGE_PX = 2048;

  const state = {
    images: [],
    selectedId: null,
    masterVisible: true,
    mode: null, // place | pick-face | scale | move | rotate
    pending: null, // imported image waiting to be placed
    placePlane: 'xy',
    scalePts: [],
    drag: null,
    nextId: 1,
    panelOpen: true,
  };

  let group = null;
  let preview = null;
  let panel = null;
  let hud = null;
  let fileInput = null;
  const meshes = new Map(); // id -> THREE.Mesh

  const C = () => window.ChipCAD || {};
  const THREE = () => C().THREE;

  function toast(msg, err) {
    try { C().showToast?.(msg, !!err); } catch (_) {}
  }
  function hint(msg) {
    try { C().setHint?.(msg); } catch (_) {}
  }
  function units() {
    try { return C().getUnits?.() || 'mm'; } catch (_) { return 'mm'; }
  }

  // ---------------- length parse (mirrors src/ref_images.rs) ----------------
  function parseNumber(s) {
    const t = String(s || '').trim();
    if (!t) return NaN;
    const mixed = t.match(/^(-?\d+(?:\.\d+)?)\s+(\d+)\s*\/\s*(\d+)$/);
    if (mixed) {
      const whole = parseFloat(mixed[1]);
      const frac = parseInt(mixed[2], 10) / parseInt(mixed[3], 10);
      return whole < 0 ? whole - frac : whole + frac;
    }
    if (t.includes('/')) {
      const parts = t.split('/');
      if (parts.length === 2) {
        const n = parseFloat(parts[0]);
        const d = parseFloat(parts[1]);
        if (Number.isFinite(n) && Number.isFinite(d) && Math.abs(d) > 1e-12) return n / d;
      }
    }
    const n = parseFloat(t);
    return Number.isFinite(n) ? n : NaN;
  }

  function parseLengthMm(input, defaultUnits) {
    const raw = String(input || '').trim();
    if (!raw) return NaN;
    const s = raw.replace(/[′’]/g, "'").replace(/[″”]/g, '"');
    const lower = s.toLowerCase();
    const feet = lower.match(/^(.+?)\s*(?:'|ft|feet|foot)\s*(.*)$/);
    if (feet) {
      const ft = parseNumber(feet[1]);
      if (!Number.isFinite(ft)) return NaN;
      let inches = 0;
      const rest = (feet[2] || '').trim();
      if (rest) {
        const inchStr = rest.replace(/["]|inches|inch|in$/g, '').trim();
        inches = parseNumber(inchStr);
        if (!Number.isFinite(inches)) return NaN;
      }
      const mm = ft * 304.8 + inches * 25.4;
      return mm > 0 ? mm : NaN;
    }
    const suffixes = [
      [/millimet(?:er|re)s?$|mm$/i, 1],
      [/centimet(?:er|re)s?$|cm$/i, 10],
      [/met(?:er|re)s?$|m$/i, 1000],
      [/inches$|inch$|in$|"$/i, 25.4],
    ];
    for (const [re, scale] of suffixes) {
      if (re.test(s)) {
        const n = parseNumber(s.replace(re, ''));
        return Number.isFinite(n) && n > 0 ? n * scale : NaN;
      }
    }
    const n = parseNumber(s);
    if (!Number.isFinite(n) || n <= 0) return NaN;
    return (defaultUnits || units()) === 'in' ? n * 25.4 : n;
  }

  // ---------------- math ----------------
  function v3(a) { return new (THREE()).Vector3(a[0], a[1], a[2]); }
  function arr(v) { return [v.x, v.y, v.z]; }
  function dist(a, b) {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  }
  function norm(a) {
    const n = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / n, a[1] / n, a[2] / n];
  }
  function cross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function mul(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }

  function planeBasis(kind, faceNormal) {
    if (kind === 'xz') return { u: [1, 0, 0], v: [0, 0, 1], n: [0, -1, 0], originHint: [0, 0, 0] };
    if (kind === 'yz') return { u: [0, 1, 0], v: [0, 0, 1], n: [1, 0, 0], originHint: [0, 0, 0] };
    if (kind === 'face' && faceNormal) {
      const n = norm(faceNormal);
      const ref = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      let u = norm(cross(ref, n));
      if (Math.abs(n[2]) > 0.999) u = [1, 0, 0];
      const v = norm(cross(n, u));
      return { u, v, n, originHint: [0, 0, 0] };
    }
    return { u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1], originHint: [0, 0, 0] };
  }

  function rotateInPlane(u, v, n, deg) {
    const rad = (deg || 0) * Math.PI / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    // Rodrigues around n
    const rot = (p) => {
      const k = cross(n, p);
      const d = dot(n, p);
      return [
        p[0] * c + k[0] * s + n[0] * d * (1 - c),
        p[1] * c + k[1] * s + n[1] * d * (1 - c),
        p[2] * c + k[2] * s + n[2] * d * (1 - c),
      ];
    };
    return { u: norm(rot(u)), v: norm(rot(v)) };
  }

  function imageCorners(img) {
    const { u, v } = rotateInPlane(img.uAxis, img.vAxis, img.normal, img.rotationDeg);
    const o = img.origin;
    const w = img.widthMm, h = img.heightMm;
    return [
      o,
      add(o, mul(u, w)),
      add(add(o, mul(u, w)), mul(v, h)),
      add(o, mul(v, h)),
    ];
  }

  function imageCenter(img) {
    const { u, v } = rotateInPlane(img.uAxis, img.vAxis, img.normal, img.rotationDeg);
    return add(img.origin, add(mul(u, img.widthMm / 2), mul(v, img.heightMm / 2)));
  }

  function layerVisible(img) {
    if (!img) return false;
    if (!state.masterVisible) return false;
    if (img.visible === false) return false;
    const layers = window.ChipCADLayers;
    if (img.layerId && layers) {
      try {
        if (typeof layers.isVisible === 'function') {
          if (!layers.isVisible(img.layerId)) return false;
        } else if (typeof layers.getState === 'function') {
          const item = (layers.getState().items || []).find((l) => l.id === img.layerId);
          if (item && item.visible === false) return false;
        }
      } catch (_) {}
    }
    return true;
  }

  function currentLayerId() {
    const layers = window.ChipCADLayers;
    if (!layers) return null;
    try {
      if (typeof layers.currentId === 'function') return layers.currentId() || null;
      if (typeof layers.getState === 'function') return layers.getState().active || null;
    } catch (_) {}
    return layers.currentLayerId || null;
  }

  // ---------------- persist ----------------
  function snapshot() {
    return state.images.map((img) => ({ ...img }));
  }

  async function commit(undo) {
    const res = await fetch('/api/ref-images/commit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ images: snapshot(), undo: undo !== false }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast(data.error || 'Could not save reference images', true);
      return false;
    }
    if (data.images) state.images = data.images;
    if (data.state && C().applyState) {
      // applyState rebuilds parts; keep our image list from the server.
      const keep = state.images;
      C().applyState(data.state);
      state.images = keep;
    }
    rebuildMeshes();
    renderPanel();
    return true;
  }

  function hydrateFromState(st) {
    const raw = st && st.scene_meta && st.scene_meta[META_KEY];
    state.images = Array.isArray(raw) ? raw.map((x) => ({ ...x })) : [];
    if (state.selectedId && !state.images.some((i) => i.id === state.selectedId)) {
      state.selectedId = null;
    }
    rebuildMeshes();
    renderPanel();
  }

  // ---------------- image decode ----------------
  function isImageFile(file) {
    if (!file) return false;
    const n = (file.name || '').toLowerCase();
    const t = (file.type || '').toLowerCase();
    return t === 'image/jpeg' || t === 'image/png' || t === 'image/webp'
      || n.endsWith('.jpg') || n.endsWith('.jpeg') || n.endsWith('.png') || n.endsWith('.webp');
  }

  function mimeOf(file) {
    const t = (file.type || '').toLowerCase();
    if (t === 'image/png' || t === 'image/webp' || t === 'image/jpeg') return t;
    const n = (file.name || '').toLowerCase();
    if (n.endsWith('.png')) return 'image/png';
    if (n.endsWith('.webp')) return 'image/webp';
    return 'image/jpeg';
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ''));
      r.onerror = () => reject(new Error('Could not read the image file.'));
      r.readAsDataURL(file);
    });
  }

  function loadHtmlImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Could not decode the image.'));
      img.src = src;
    });
  }

  async function prepareImage(file) {
    const dataUrl = await readFileAsDataUrl(file);
    const html = await loadHtmlImage(dataUrl);
    let w = html.naturalWidth || html.width;
    let h = html.naturalHeight || html.height;
    if (!w || !h) throw new Error('Image has no pixel size.');
    let outUrl = dataUrl;
    let mime = mimeOf(file);
    if (Math.max(w, h) > MAX_EDGE_PX) {
      const scale = MAX_EDGE_PX / Math.max(w, h);
      const cw = Math.max(1, Math.round(w * scale));
      const ch = Math.max(1, Math.round(h * scale));
      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      canvas.getContext('2d').drawImage(html, 0, 0, cw, ch);
      mime = mime === 'image/png' ? 'image/png' : (mime === 'image/webp' ? 'image/webp' : 'image/jpeg');
      outUrl = canvas.toDataURL(mime, 0.9);
      w = cw;
      h = ch;
    }
    return {
      name: file.name || 'Reference Image',
      mime,
      data: outUrl,
      widthPx: w,
      heightPx: h,
    };
  }

  // ---------------- three.js ----------------
  function ensureGroup() {
    const T = THREE();
    const scene = C().scene;
    if (!T || !scene) return null;
    if (!group) {
      group = new T.Group();
      group.name = 'chipcad-reference-images';
      scene.add(group);
    }
    return group;
  }

  function disposeMesh(mesh) {
    if (!mesh) return;
    mesh.parent?.remove(mesh);
    mesh.geometry?.dispose();
    if (mesh.material) {
      mesh.material.map?.dispose();
      mesh.material.dispose();
    }
  }

  function makeMesh(img) {
    const T = THREE();
    const tex = new T.TextureLoader().load(img.data);
    tex.colorSpace = T.SRGBColorSpace || tex.colorSpace;
    tex.needsUpdate = true;
    const geom = new T.PlaneGeometry(1, 1);
    const mat = new T.MeshBasicMaterial({
      map: tex,
      transparent: true,
      opacity: img.opacity == null ? 0.55 : img.opacity,
      depthWrite: false,
      depthTest: true,
      side: T.DoubleSide,
    });
    const mesh = new T.Mesh(geom, mat);
    mesh.renderOrder = -20;
    mesh.userData.refImageId = img.id;
    mesh.userData.refImage = true;
    applyMeshTransform(mesh, img);
    mesh.visible = layerVisible(img);
    return mesh;
  }

  function applyMeshTransform(mesh, img) {
    const T = THREE();
    const { u, v } = rotateInPlane(img.uAxis, img.vAxis, img.normal, img.rotationDeg);
    const n = img.normal;
    const center = imageCenter(img);
    const behind = add(center, mul(n, -BEHIND_MM));
    const m = new T.Matrix4();
    m.makeBasis(v3(u), v3(v), v3(n));
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(m);
    mesh.matrix.setPosition(behind[0], behind[1], behind[2]);
    mesh.matrix.scale(new T.Vector3(img.widthMm, img.heightMm, 1));
    mesh.updateMatrixWorld(true);
    if (mesh.material) mesh.material.opacity = img.opacity == null ? 0.55 : img.opacity;
    mesh.visible = layerVisible(img);
  }

  function rebuildMeshes() {
    const g = ensureGroup();
    if (!g) return;
    const keep = new Set(state.images.map((i) => i.id));
    for (const [id, mesh] of meshes) {
      if (!keep.has(id)) {
        disposeMesh(mesh);
        meshes.delete(id);
      }
    }
    for (const img of state.images) {
      let mesh = meshes.get(img.id);
      if (!mesh) {
        mesh = makeMesh(img);
        meshes.set(img.id, mesh);
        g.add(mesh);
      } else {
        applyMeshTransform(mesh, img);
      }
    }
    updateSelectionOutline();
  }

  let outline = null;
  function updateSelectionOutline() {
    const T = THREE();
    const g = ensureGroup();
    if (!T || !g) return;
    if (outline) {
      g.remove(outline);
      outline.geometry?.dispose();
      outline.material?.dispose();
      outline = null;
    }
    const img = selected();
    if (!img || img.locked || !layerVisible(img)) return;
    const corners = imageCorners(img).map((p) => add(p, mul(img.normal, -BEHIND_MM)));
    const pts = [...corners, corners[0]].map((p) => v3(p));
    outline = new T.Line(
      new T.BufferGeometry().setFromPoints(pts),
      new T.LineBasicMaterial({ color: 0x2563eb, depthTest: false })
    );
    outline.renderOrder = 20;
    g.add(outline);
  }

  function selected() {
    return state.images.find((i) => i.id === state.selectedId) || null;
  }

  // ---------------- picking ----------------
  function ndcFromEvent(e) {
    const canvas = C().renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * 2 - 1,
      y: -((e.clientY - rect.top) / rect.height) * 2 + 1,
    };
  }

  function rayFromEvent(e) {
    const T = THREE();
    const ndc = ndcFromEvent(e);
    const raycaster = new T.Raycaster();
    raycaster.setFromCamera(new T.Vector2(ndc.x, ndc.y), C().camera);
    return raycaster;
  }

  function partHit(e) {
    try {
      if (typeof C().pickFaceAtEvent === 'function') return C().pickFaceAtEvent(e);
    } catch (_) {}
    return null;
  }

  function planePoint(e, origin, normal) {
    const T = THREE();
    const raycaster = rayFromEvent(e);
    const plane = new T.Plane().setFromNormalAndCoplanarPoint(v3(normal), v3(origin));
    const out = new T.Vector3();
    return raycaster.ray.intersectPlane(plane, out) ? arr(out) : null;
  }

  function pickImage(e, { includeLocked = false } = {}) {
    const T = THREE();
    const raycaster = rayFromEvent(e);
    const candidates = [];
    for (const img of state.images) {
      if (!layerVisible(img)) continue;
      if (img.locked && !includeLocked) continue;
      const mesh = meshes.get(img.id);
      if (!mesh) continue;
      candidates.push(mesh);
    }
    if (!candidates.length) return null;
    const hits = raycaster.intersectObjects(candidates, false);
    if (!hits.length) return null;
    const hit = hits[0];
    const part = partHit(e);
    if (part && part.point) {
      const cam = C().camera.position;
      const dImg = hit.point.distanceTo(cam);
      const dPart = part.point.distanceTo(cam);
      if (dPart + 0.05 < dImg) return null; // geometry sits in front
    }
    return { img: state.images.find((i) => i.id === hit.object.userData.refImageId), point: arr(hit.point), distance: hit.distance };
  }

  function placementPoint(e) {
    if (state.placePlane === 'face' || state.mode === 'pick-face') {
      const face = partHit(e);
      if (face && face.face && face.face.normal && face.point) {
        return { point: arr(face.point), normal: face.face.normal, plane: 'face' };
      }
      return null;
    }
    const basis = planeBasis(state.placePlane);
    const pt = planePoint(e, basis.originHint, basis.n);
    return pt ? { point: pt, normal: basis.n, plane: state.placePlane } : null;
  }

  // ---------------- workflow ----------------
  function allocId() {
    const id = 'img_' + (state.nextId++);
    return id;
  }

  async function beginImport(file) {
    if (!isImageFile(file)) {
      toast('Use a JPG, PNG, or WebP image.', true);
      return;
    }
    try {
      toast('Reading ' + (file.name || 'image') + '…');
      state.pending = await prepareImage(file);
      state.mode = 'choose-plane';
      state.selectedId = null;
      showHud();
      hint('Reference image: choose Ground (XY), Front (XZ), Right (YZ), or Pick Face.');
    } catch (err) {
      toast(String(err.message || err), true);
    }
  }

  function startPlace(plane) {
    state.placePlane = plane;
    state.mode = plane === 'face' ? 'pick-face' : 'place';
    showHud();
    hint(plane === 'face'
      ? 'Click a planar face to place the reference image.'
      : 'Click to place the reference image on the ' + plane.toUpperCase() + ' plane.');
  }

  function placeAt(hit) {
    const pending = state.pending;
    if (!pending || !hit) return;
    const basis = planeBasis(hit.plane, hit.normal);
    const aspect = pending.heightPx / pending.widthPx;
    const widthMm = DEFAULT_WIDTH_MM;
    const heightMm = DEFAULT_WIDTH_MM * aspect;
    // Place so the click is the lower-left corner.
    const img = {
      id: allocId(),
      name: pending.name,
      mime: pending.mime,
      data: pending.data,
      widthPx: pending.widthPx,
      heightPx: pending.heightPx,
      origin: hit.point,
      uAxis: basis.u,
      vAxis: basis.v,
      normal: basis.n,
      widthMm,
      heightMm,
      rotationDeg: 0,
      opacity: 0.55,
      locked: false,
      visible: true,
      layerId: currentLayerId(),
      plane: hit.plane,
    };
    state.images.push(img);
    state.selectedId = img.id;
    state.pending = null;
    state.mode = 'scale';
    state.scalePts = [];
    rebuildMeshes();
    renderPanel();
    showHud();
    hint('Scale: click two points on the image, then type the real distance between them (for example 36" or 2\').');
    commit(true);
  }

  function startScale(id) {
    const img = state.images.find((i) => i.id === (id || state.selectedId));
    if (!img) return;
    if (img.locked) { toast('Unlock the image before scaling.', true); return; }
    state.selectedId = img.id;
    state.mode = 'scale';
    state.scalePts = [];
    showHud();
    hint('Scale: click two points on the image, then type the real distance (36" or 2\').');
  }

  async function finishScale(typed) {
    const img = selected();
    if (!img || state.scalePts.length < 2) return;
    const mm = parseLengthMm(typed, units());
    if (!Number.isFinite(mm) || mm <= 0) {
      toast('Type a distance such as 36" or 2\'.', true);
      return;
    }
    const p1 = state.scalePts[0];
    const p2 = state.scalePts[1];
    const current = dist(p1, p2);
    if (current < 1e-6) {
      toast('Pick two different points.', true);
      return;
    }
    const factor = mm / current;
    img.origin = [
      p1[0] + (img.origin[0] - p1[0]) * factor,
      p1[1] + (img.origin[1] - p1[1]) * factor,
      p1[2] + (img.origin[2] - p1[2]) * factor,
    ];
    img.widthMm *= factor;
    img.heightMm *= factor;
    state.mode = null;
    state.scalePts = [];
    hideScalePrompt();
    clearScaleMarkers();
    showHud();
    await commit(true);
    hint('Reference image scaled. Use Select to move it, or lock it and trace over it.');
    toast('Scaled so those two points are ' + typed.trim() + '.');
  }

  function startMove() {
    const img = selected();
    if (!img) return;
    if (img.locked) { toast('Unlock the image before moving.', true); return; }
    state.mode = 'move';
    hint('Move: drag the image on its plane. Esc cancels.');
    showHud();
  }

  function startRotate() {
    const img = selected();
    if (!img) return;
    if (img.locked) { toast('Unlock the image before rotating.', true); return; }
    state.mode = 'rotate';
    hint('Rotate: drag around the image, or type an angle. Esc cancels.');
    showHud();
  }

  async function setField(id, patch, undo) {
    const img = state.images.find((i) => i.id === id);
    if (!img) return;
    Object.assign(img, patch);
    rebuildMeshes();
    renderPanel();
    await commit(undo !== false);
  }

  function cancelMode() {
    if (state.mode === 'place' || state.mode === 'pick-face' || state.mode === 'choose-plane') {
      state.pending = null;
    }
    state.mode = null;
    state.scalePts = [];
    state.drag = null;
    hideScalePrompt();
    clearScaleMarkers();
    showHud();
    hint('Click any planar face to Push / Pull.');
  }

  // ---------------- UI ----------------
  function ensurePanel() {
    if (panel) return panel;
    panel = document.createElement('div');
    panel.id = 'refimg-panel';
    panel.className = 'refimg-panel';
    panel.innerHTML = [
      '<div class="refimg-head">',
      '  <span>Reference Images</span>',
      '  <span class="refimg-head-actions">',
      '    <button type="button" id="refimg-master" title="Show or hide all reference images">Hide</button>',
      '    <button type="button" id="refimg-add" title="Import a JPG, PNG, or WebP">+</button>',
      '  </span>',
      '</div>',
      '<div class="refimg-body" id="refimg-body"></div>',
    ].join('');
    const host = document.getElementById('viewport-wrap') || document.body;
    host.appendChild(panel);
    panel.querySelector('#refimg-add').onclick = () => fileInput && fileInput.click();
    panel.querySelector('#refimg-master').onclick = () => {
      state.masterVisible = !state.masterVisible;
      rebuildMeshes();
      renderPanel();
    };
    return panel;
  }

  function layerOptions(selectedId) {
    const layers = window.ChipCADLayers;
    if (!layers) return '';
    let list = [];
    try {
      if (typeof layers.list === 'function') list = layers.list() || [];
      else if (typeof layers.getState === 'function') list = layers.getState().items || [];
      else if (Array.isArray(layers.layers)) list = layers.layers;
    } catch (_) { list = []; }
    if (!list.length) return '';
    const opts = ['<option value="">(no layer)</option>'].concat(list.map((ly) => {
      const id = ly.id || ly;
      const name = ly.name || id;
      return '<option value="' + String(id).replace(/"/g, '') + '"' + (id === selectedId ? ' selected' : '') + '>' + name + '</option>';
    }));
    return '<label class="refimg-layer">Layer <select data-refimg-layer>' + opts.join('') + '</select></label>';
  }

  function renderPanel() {
    ensurePanel();
    const body = panel.querySelector('#refimg-body');
    const masterBtn = panel.querySelector('#refimg-master');
    masterBtn.textContent = state.masterVisible ? 'Hide' : 'Show';
    panel.classList.toggle('hidden', !state.images.length && !state.pending && !state.mode);
    if (!state.images.length) {
      body.innerHTML = '<div class="refimg-empty">Import a JPG, PNG, or WebP to trace over.</div>';
      return;
    }
    body.innerHTML = state.images.map((img) => {
      const sel = img.id === state.selectedId ? ' selected' : '';
      const locked = img.locked ? ' locked' : '';
      return [
        '<div class="refimg-row' + sel + locked + '" data-refimg-id="' + img.id + '">',
        '  <div class="refimg-row-top">',
        '    <button type="button" class="refimg-eye" data-act="vis" title="Show or hide">' + (img.visible === false ? '○' : '●') + '</button>',
        '    <span class="refimg-name" title="' + escapeHtml(img.name) + '">' + escapeHtml(img.name) + '</span>',
        '    <button type="button" class="refimg-lock" data-act="lock" title="Lock or unlock">' + (img.locked ? 'Locked' : 'Lock') + '</button>',
        '  </div>',
        '  <div class="refimg-row-tools">',
        '    <label>Opacity <input type="range" min="5" max="100" value="' + Math.round((img.opacity || 0.55) * 100) + '" data-act="opacity"></label>',
        '    <button type="button" data-act="scale"' + (img.locked ? ' disabled' : '') + '>Scale</button>',
        '    <button type="button" data-act="move"' + (img.locked ? ' disabled' : '') + '>Move</button>',
        '    <button type="button" data-act="rotate"' + (img.locked ? ' disabled' : '') + '>Rotate</button>',
        '    <button type="button" data-act="delete">Delete</button>',
        '  </div>',
        layerOptions(img.layerId),
        '</div>',
      ].join('');
    }).join('');

    body.querySelectorAll('.refimg-row').forEach((row) => {
      const id = row.getAttribute('data-refimg-id');
      row.addEventListener('click', (e) => {
        if (e.target.closest('button,input,select,label')) return;
        const img = state.images.find((i) => i.id === id);
        if (!img || img.locked) return;
        state.selectedId = id;
        renderPanel();
        updateSelectionOutline();
      });
      row.querySelector('[data-act="vis"]').onclick = (e) => {
        e.stopPropagation();
        const img = state.images.find((i) => i.id === id);
        setField(id, { visible: img.visible === false }, true);
      };
      row.querySelector('[data-act="lock"]').onclick = (e) => {
        e.stopPropagation();
        const img = state.images.find((i) => i.id === id);
        const locked = !img.locked;
        if (locked && state.selectedId === id) state.selectedId = null;
        setField(id, { locked }, true);
      };
      row.querySelector('[data-act="opacity"]').oninput = (e) => {
        const img = state.images.find((i) => i.id === id);
        img.opacity = Math.max(0.05, Math.min(1, Number(e.target.value) / 100));
        rebuildMeshes();
      };
      row.querySelector('[data-act="opacity"]').onchange = () => commit(true);
      row.querySelector('[data-act="scale"]').onclick = (e) => { e.stopPropagation(); state.selectedId = id; startScale(id); };
      row.querySelector('[data-act="move"]').onclick = (e) => { e.stopPropagation(); state.selectedId = id; startMove(); };
      row.querySelector('[data-act="rotate"]').onclick = (e) => { e.stopPropagation(); state.selectedId = id; startRotate(); };
      row.querySelector('[data-act="delete"]').onclick = async (e) => {
        e.stopPropagation();
        state.images = state.images.filter((i) => i.id !== id);
        if (state.selectedId === id) state.selectedId = null;
        await commit(true);
      };
      const layerSel = row.querySelector('[data-refimg-layer]');
      if (layerSel) {
        layerSel.onchange = () => setField(id, { layerId: layerSel.value || null }, true);
      }
    });
  }

  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function ensureHud() {
    if (hud) return hud;
    hud = document.createElement('div');
    hud.id = 'refimg-hud';
    hud.className = 'refimg-hud hidden';
    (document.getElementById('viewport-wrap') || document.body).appendChild(hud);
    return hud;
  }

  function showHud() {
    ensureHud();
    if (!state.mode) {
      hud.classList.add('hidden');
      return;
    }
    hud.classList.remove('hidden');
    if (state.mode === 'choose-plane') {
      hud.innerHTML = [
        '<div class="refimg-hud-title">Place reference image</div>',
        '<div class="refimg-hud-row">',
        '  <button type="button" data-plane="xy">Ground (XY)</button>',
        '  <button type="button" data-plane="xz">Front (XZ)</button>',
        '  <button type="button" data-plane="yz">Right (YZ)</button>',
        '  <button type="button" data-plane="face">Pick Face</button>',
        '</div>',
        '<div class="refimg-hud-hint">Then click in the 3D view to place it. Esc cancels.</div>',
      ].join('');
      hud.querySelectorAll('[data-plane]').forEach((btn) => {
        btn.onclick = () => startPlace(btn.getAttribute('data-plane'));
      });
      return;
    }
    if (state.mode === 'place' || state.mode === 'pick-face') {
      hud.innerHTML = '<div class="refimg-hud-title">Click to place the image</div><div class="refimg-hud-hint">Esc cancels.</div>';
      return;
    }
    if (state.mode === 'scale') {
      const n = state.scalePts.length;
      hud.innerHTML = '<div class="refimg-hud-title">Scale image</div><div class="refimg-hud-hint">'
        + (n === 0 ? 'Click the first point.' : n === 1 ? 'Click the second point.' : 'Type the real distance.')
        + ' Example: 36" or 2\'. Esc cancels.</div>';
      if (n >= 2) showScalePrompt();
      return;
    }
    if (state.mode === 'move') {
      hud.innerHTML = '<div class="refimg-hud-title">Move image</div><div class="refimg-hud-hint">Drag the image. Esc ends move.</div>';
      return;
    }
    if (state.mode === 'rotate') {
      const img = selected();
      hud.innerHTML = [
        '<div class="refimg-hud-title">Rotate image</div>',
        '<div class="refimg-hud-row"><label>Angle <input id="refimg-angle" type="text" value="' + (img ? img.rotationDeg : 0) + '" /> °</label>',
        '<button type="button" id="refimg-angle-ok">Apply</button></div>',
        '<div class="refimg-hud-hint">Drag around the image center, or type degrees. Esc ends rotate.</div>',
      ].join('');
      hud.querySelector('#refimg-angle-ok').onclick = async () => {
        const v = parseFloat(hud.querySelector('#refimg-angle').value);
        if (!Number.isFinite(v) || !img) return;
        img.rotationDeg = v;
        await commit(true);
      };
    }
  }

  function showScalePrompt() {
    let box = document.getElementById('refimg-scale-prompt');
    if (!box) {
      box = document.createElement('div');
      box.id = 'refimg-scale-prompt';
      box.className = 'refimg-scale-prompt';
      box.innerHTML = [
        '<div class="refimg-hud-title">Real distance between the two points</div>',
        '<div class="refimg-hud-row">',
        '  <input id="refimg-scale-input" type="text" placeholder="36&quot; or 2\'" autocomplete="off" />',
        '  <button type="button" id="refimg-scale-ok">Scale</button>',
        '  <button type="button" id="refimg-scale-cancel">Cancel</button>',
        '</div>',
      ].join('');
      (document.getElementById('viewport-wrap') || document.body).appendChild(box);
      box.querySelector('#refimg-scale-ok').onclick = () => finishScale(box.querySelector('#refimg-scale-input').value);
      box.querySelector('#refimg-scale-cancel').onclick = () => cancelMode();
      box.querySelector('#refimg-scale-input').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') finishScale(e.target.value);
        if (e.key === 'Escape') cancelMode();
        e.stopPropagation();
      });
    }
    box.classList.remove('hidden');
    const inp = box.querySelector('#refimg-scale-input');
    inp.value = '';
    inp.placeholder = '36" or 2\'';
    setTimeout(() => { inp.focus(); inp.select(); }, 0);
  }

  function hideScalePrompt() {
    document.getElementById('refimg-scale-prompt')?.classList.add('hidden');
  }

  // ---------------- events ----------------
  function selectToolActive() {
    const t = C().getActiveTool?.() || 'select';
    return t === 'select';
  }

  function wantsPointer(e) {
    if (e.button !== 0) return false;
    if (state.mode === 'place' || state.mode === 'pick-face' || state.mode === 'scale' || state.mode === 'move' || state.mode === 'rotate') return true;
    // Drawing / Push-Pull / other tools must pass through so the user can trace over the image.
    if (!selectToolActive()) return false;
    const hit = pickImage(e);
    return !!(hit && hit.img);
  }

  function onPointerDown(e) {
    if (!C().renderer) return;
    if (e.target !== C().renderer.domElement) return;
    if (e.button !== 0) return;
    if (!wantsPointer(e) && state.mode !== 'place' && state.mode !== 'pick-face') {
      if (selectToolActive() && state.selectedId && !state.mode) {
        state.selectedId = null;
        updateSelectionOutline();
        renderPanel();
      }
      return;
    }

    if (state.mode === 'place' || state.mode === 'pick-face') {
      const hit = placementPoint(e);
      if (!hit) {
        toast(state.mode === 'pick-face' ? 'Click a planar face.' : 'Click on the chosen plane.', true);
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      placeAt(hit);
      return;
    }

    if (state.mode === 'scale') {
      const img = selected();
      if (!img) return;
      const pt = planePoint(e, img.origin, img.normal);
      if (!pt) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      state.scalePts.push(pt);
      drawScaleMarkers();
      showHud();
      return;
    }

    const hit = pickImage(e);
    if (!hit || !hit.img) {
      if (state.mode === 'move' || state.mode === 'rotate') {
        // Stay in the explicit Move/Rotate tool, but do not swallow empty clicks.
        return;
      }
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    state.selectedId = hit.img.id;
    try { C().clearSelection?.(); } catch (_) {}
    renderPanel();
    updateSelectionOutline();
    if (hit.img.locked) return;

    const mode = state.mode === 'rotate' ? 'rotate' : (state.mode === 'move' ? 'move' : 'drag');
    state.drag = {
      id: hit.img.id,
      start: hit.point,
      origin0: hit.img.origin.slice(),
      rot0: hit.img.rotationDeg || 0,
      center: imageCenter(hit.img),
      planeNormal: hit.img.normal.slice(),
      moved: false,
      kind: mode,
    };
    if (mode === 'move' || mode === 'rotate') showHud();
  }

  function onPointerMove(e) {
    if (!state.drag) return;
    const img = state.images.find((i) => i.id === state.drag.id);
    if (!img) return;
    const pt = planePoint(e, state.drag.origin0, state.drag.planeNormal || img.normal);
    if (!pt) return;
    if (state.drag.kind === 'rotate') {
      const c = state.drag.center;
      const a0 = Math.atan2(
        dot(sub(state.drag.start, c), img.vAxis),
        dot(sub(state.drag.start, c), img.uAxis)
      );
      const a1 = Math.atan2(
        dot(sub(pt, c), img.vAxis),
        dot(sub(pt, c), img.uAxis)
      );
      img.rotationDeg = state.drag.rot0 + (a1 - a0) * 180 / Math.PI;
    } else {
      const d = sub(pt, state.drag.start);
      let next = add(state.drag.origin0, d);
      // Keep the image on its original plane so a drag cannot drift off Z / the face.
      const n = state.drag.planeNormal;
      const drift = dot(sub(next, state.drag.origin0), n);
      next = sub(next, mul(n, drift));
      img.origin = next;
    }
    state.drag.moved = true;
    rebuildMeshes();
  }

  async function onPointerUp() {
    if (!state.drag) return;
    const moved = state.drag.moved;
    state.drag = null;
    if (moved) await commit(true);
  }

  let scaleMarks = [];
  function clearScaleMarkers() {
    const g = ensureGroup();
    for (const m of scaleMarks) {
      g?.remove(m);
      m.geometry?.dispose();
      m.material?.dispose();
    }
    scaleMarks = [];
  }
  function drawScaleMarkers() {
    const T = THREE();
    const g = ensureGroup();
    if (!T || !g) return;
    clearScaleMarkers();
    for (const p of state.scalePts) {
      const mesh = new T.Mesh(
        new T.SphereGeometry(3.2, 12, 10),
        new T.MeshBasicMaterial({ color: 0xf59e0b, depthTest: false })
      );
      mesh.position.set(p[0], p[1], p[2]);
      mesh.renderOrder = 30;
      g.add(mesh);
      scaleMarks.push(mesh);
    }
  }

  function onKey(e) {
    if (e.key === 'Escape' && (state.mode || state.pending)) {
      cancelMode();
      e.preventDefault();
    }
  }

  function bindDrop() {
    const wrap = document.getElementById('viewport-wrap') || document.body;
    wrap.addEventListener('drop', async (e) => {
      const files = Array.from(e.dataTransfer?.files || []);
      const images = files.filter(isImageFile);
      if (!images.length) return;
      e.preventDefault();
      e.stopPropagation();
      for (const f of images) await beginImport(f);
      const rest = files.filter((f) => !isImageFile(f));
      if (rest.length && C().importCadFile) {
        for (const f of rest) await C().importCadFile(f);
      }
    }, true);
  }

  function wrapApplyState() {
    const api = C();
    if (!api || api.__refImagesWrapped) return;
    const orig = api.applyState;
    if (typeof orig !== 'function') return;
    api.applyState = function (st, focus) {
      const result = orig.call(this, st, focus);
      try { hydrateFromState(st || api.getState?.()); } catch (err) { console.error(err); }
      return result;
    };
    api.__refImagesWrapped = true;
  }

  function boot() {
    const api = C();
    if (!api || !api.THREE || !api.scene || !api.renderer) {
      setTimeout(boot, 80);
      return;
    }
    wrapApplyState();
    ensureGroup();
    ensurePanel();
    ensureHud();
    fileInput = document.getElementById('file-import-refimg');
    const menuBtn = document.getElementById('btn-import-refimg');
    if (menuBtn) {
      menuBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        document.getElementById('file-dropdown')?.classList.add('hidden');
        fileInput && fileInput.click();
      });
    }
    if (fileInput) {
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        fileInput.value = '';
        if (file) await beginImport(file);
      });
    }
    const canvas = api.renderer.domElement;
    canvas.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', onPointerUp, true);
    window.addEventListener('keydown', onKey, true);
    bindDrop();
    hydrateFromState(api.getState?.());
    renderPanel();
    // Undo / Open / New use the internal applyState, so keep images in sync with the project.
    let lastSig = '';
    setInterval(() => {
      if (state.drag || state.mode) return;
      const active = document.activeElement;
      if (active && active.closest && active.closest('#refimg-panel, #refimg-hud, #refimg-scale-prompt')) return;
      const st = C().getState?.();
      const raw = st && st.scene_meta && st.scene_meta[META_KEY];
      let layerSig = '';
      try {
        const ly = window.ChipCADLayers && window.ChipCADLayers.getState && window.ChipCADLayers.getState();
        layerSig = JSON.stringify((ly && ly.items) || []);
      } catch (_) {}
      const sig = JSON.stringify((Array.isArray(raw) ? raw : []).map((i) => [
        i.id, i.origin, i.widthMm, i.heightMm, i.rotationDeg, i.opacity, i.locked, i.visible, i.layerId, (i.data || '').length,
      ])) + '|' + layerSig;
      if (sig !== lastSig) {
        lastSig = sig;
        hydrateFromState(st);
      }
    }, 200);

    window.ChipCADRefImages = {
      list: () => snapshot(),
      importFile: beginImport,
      setVisible: (id, visible) => setField(id, { visible: !!visible }, true),
      setLocked: (id, locked) => setField(id, { locked: !!locked }, true),
      setOpacity: (id, opacity) => setField(id, { opacity: Math.max(0.05, Math.min(1, Number(opacity) || 0.55)) }, true),
      assignLayer: (id, layerId) => setField(id, { layerId: layerId || null }, true),
      setLayerVisible: () => { rebuildMeshes(); renderPanel(); },
      setMasterVisible: (v) => { state.masterVisible = !!v; rebuildMeshes(); renderPanel(); },
      parseLengthMm,
      isBusy: () => !!state.mode,
      getState: () => ({ images: snapshot(), selectedId: state.selectedId, mode: state.mode, masterVisible: state.masterVisible }),
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
