import * as THREE from '/vendor/three.module.min.js';
import { OrbitControls } from '/vendor/OrbitControls.js';

const MM_PER_IN = 25.4;
const PREFS_KEY = 'chipcad.prefs.v1';
const NEUTRAL_GRAY = '#b8c2cc';

const defaultPrefs = {
  units: 'mm',          // 'mm' | 'in'
  mouseMode: 'sketchup',// 'sketchup' | 'fusion'
  componentColors: true,
  showGrid: true,
  showEdges: true,
};

function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...defaultPrefs };
    return { ...defaultPrefs, ...JSON.parse(raw) };
  } catch {
    return { ...defaultPrefs };
  }
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {}
}

let prefs = loadPrefs();
let appState = null;
let selectedPartId = null;
let activeTool = 'push_pull'; // 'select' | 'push_pull' | 'cut'
let cutSubMode = 'hole';      // 'hole' | 'pocket'
let hoveredFace = null;       // { partId, faceIndex }
let selectedFace = null;      // { partId, faceIndex, face }
let hasFittedOnce = false;

// DOM refs
const viewportEl = document.getElementById('viewport');
const partsListEl = document.getElementById('parts-list');
const partCountEl = document.getElementById('part-count');
const inspectorEl = document.getElementById('inspector');
const statusHintEl = document.getElementById('status-hint');
const statusMouseEl = document.getElementById('status-mouse');
const statusFaceEl = document.getElementById('status-face');
const toastEl = document.getElementById('toast');
const viewcubeEl = document.getElementById('viewcube');

const hudPushPull = document.getElementById('hud-pushpull');
const ppNormalTag = document.getElementById('pp-normal-tag');
const ppSlider = document.getElementById('pp-slider');
const ppDistInput = document.getElementById('pp-dist');

const hudCut = document.getElementById('hud-cut');
const cutNormalTag = document.getElementById('cut-normal-tag');
const cutDiaInput = document.getElementById('cut-dia');
const cutHoleDepthInput = document.getElementById('cut-hole-depth');
const cutPwInput = document.getElementById('cut-pw');
const cutPhInput = document.getElementById('cut-ph');
const cutPDepthInput = document.getElementById('cut-pdepth');
const cutThroughInput = document.getElementById('cut-through');

// ---- Units helpers ----
function toDisplay(mm) {
  return prefs.units === 'in' ? mm / MM_PER_IN : mm;
}
function fromDisplay(val) {
  return prefs.units === 'in' ? val * MM_PER_IN : val;
}
function fmtLen(mm, digits = null) {
  const d = digits ?? (prefs.units === 'in' ? 3 : 2);
  return Number(toDisplay(mm).toFixed(d)).toString();
}
function fmtVol(mm3) {
  if (prefs.units === 'in') {
    const in3 = mm3 / (MM_PER_IN ** 3);
    return `${in3.toFixed(3)} in³`;
  }
  const cm3 = mm3 / 1000;
  return `${cm3.toFixed(2)} cm³ (${Math.round(mm3).toLocaleString()} mm³)`;
}

// ---- Toast ----
let toastTimer = null;
function showToast(msg, isError = false) {
  toastEl.textContent = msg;
  toastEl.classList.toggle('error', isError);
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), isError ? 4500 : 2600);
}

// ---- Three.js Scene (Z-up CAD space) ----
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(38, 1, 0.5, 50000);
camera.up.set(0, 0, 1);
camera.position.set(170, -170, 140);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.shadowMap.enabled = false;
viewportEl.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.screenSpacePanning = true;
controls.mouseButtons = {
  LEFT: null,
  MIDDLE: THREE.MOUSE.ROTATE,
  RIGHT: THREE.MOUSE.ROTATE,
};

// Studio lighting
scene.add(new THREE.AmbientLight(0xffffff, 0.62));
const hemi = new THREE.HemisphereLight(0xf8fafc, 0xcbd5e1, 0.45);
hemi.position.set(0, 0, 400);
scene.add(hemi);
const keyLight = new THREE.DirectionalLight(0xffffff, 0.85);
keyLight.position.set(220, -260, 340);
scene.add(keyLight);
const fillLight = new THREE.DirectionalLight(0xe2e8f0, 0.45);
fillLight.position.set(-240, 220, 160);
scene.add(fillLight);

// Ground grid on XY plane (Z = 0)
const gridHelper = new THREE.GridHelper(400, 40, 0x94a3b8, 0xd4dde7);
gridHelper.rotation.x = Math.PI / 2;
gridHelper.position.z = -0.02;
scene.add(gridHelper);

// Subtle world origin axes on ground
const originAxes = new THREE.AxesHelper(35);
originAxes.position.z = 0.01;
scene.add(originAxes);

const partsGroup = new THREE.Group();
scene.add(partsGroup);

const highlightGroup = new THREE.Group();
scene.add(highlightGroup);

// Maps for fast picking
const partMeshes = new Map(); // partId -> { mesh, edges, triFaces, positions, indices }

function resizeRenderer() {
  const w = viewportEl.clientWidth || 1;
  const h = viewportEl.clientHeight || 1;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
}
new ResizeObserver(resizeRenderer).observe(viewportEl);
resizeRenderer();

// ---- Mouse Mode handling (SketchUp vs Fusion + right-drag orbit) ----
function applyMouseButtons(shiftHeld = false) {
  if (prefs.mouseMode === 'sketchup') {
    controls.mouseButtons.MIDDLE = shiftHeld ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
  } else {
    controls.mouseButtons.MIDDLE = shiftHeld ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
  }
  controls.mouseButtons.RIGHT = THREE.MOUSE.ROTATE;
  controls.mouseButtons.LEFT = null;
}

renderer.domElement.addEventListener('pointerdown', (e) => {
  applyMouseButtons(e.shiftKey);
}, true);
renderer.domElement.addEventListener('contextmenu', (e) => e.preventDefault());

// ---- ViewCube + XYZ Triad Sync ----
const axisXLine = document.getElementById('axis-x');
const axisYLine = document.getElementById('axis-y');
const axisZLine = document.getElementById('axis-z');
const labelX = document.getElementById('label-x');
const labelY = document.getElementById('label-y');
const labelZ = document.getElementById('label-z');

const _invQuat = new THREE.Quaternion();
const _vX = new THREE.Vector3();
const _vY = new THREE.Vector3();
const _vZ = new THREE.Vector3();

function updateNavWidget() {
  camera.updateMatrixWorld();
  const e = camera.matrixWorldInverse.elements;
  // Upper-left 3x3 of matrixWorldInverse (column-major):
  // col0 = (e[0], e[1], e[2]), col1 = (e[4], e[5], e[6]), col2 = (e[8], e[9], e[10])
  // ViewCube CSS local (u, v, w) -> CAD world (u, -w, -v) -> cam -> CSS (cx, -cy, cz)
  // Resulting column-major 4x4 CSS matrix3d:
  const m = [
     e[0], -e[1],  e[2], 0,
    -e[8],  e[9], -e[10], 0,
    -e[4],  e[5], -e[6], 0,
     0,     0,     0,    1,
  ];
  viewcubeEl.style.transform = `matrix3d(${m.map(v => v.toFixed(5)).join(',')})`;

  // XYZ Triad
  _invQuat.copy(camera.quaternion).invert();
  _vX.set(1, 0, 0).applyQuaternion(_invQuat);
  _vY.set(0, 1, 0).applyQuaternion(_invQuat);
  _vZ.set(0, 0, 1).applyQuaternion(_invQuat);

  const setAxis = (line, lbl, v) => {
    const x2 = (v.x * 22).toFixed(2);
    const y2 = (-v.y * 22).toFixed(2);
    line.setAttribute('x2', x2);
    line.setAttribute('y2', y2);
    lbl.setAttribute('x', (v.x * 30).toFixed(2));
    lbl.setAttribute('y', (-v.y * 30 + 3.5).toFixed(2));
  };
  setAxis(axisXLine, labelX, _vX);
  setAxis(axisYLine, labelY, _vY);
  setAxis(axisZLine, labelZ, _vZ);
}

// Smooth camera snap
let camAnim = null;
function animateCameraTo(pos, target, upVec = new THREE.Vector3(0, 0, 1)) {
  camAnim = {
    startPos: camera.position.clone(),
    endPos: pos.clone(),
    startTarget: controls.target.clone(),
    endTarget: target.clone(),
    startUp: camera.up.clone(),
    endUp: upVec.clone().normalize(),
    t: 0,
  };
}

function sceneBounds() {
  const box = new THREE.Box3();
  for (const entry of partMeshes.values()) {
    box.expandByObject(entry.mesh);
  }
  if (box.isEmpty()) {
    box.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(100, 60, 20));
  }
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);
  const radius = Math.max(size.length() * 0.5, 25);
  return { center, radius };
}

function snapView(kind) {
  const { center, radius } = sceneBounds();
  const dist = radius * 2.8;
  const upZ = new THREE.Vector3(0, 0, 1);
  switch (kind) {
    case 'home':
      animateCameraTo(center.clone().add(new THREE.Vector3(dist * 0.72, -dist * 0.78, dist * 0.62)), center, upZ);
      break;
    case 'front':
      animateCameraTo(center.clone().add(new THREE.Vector3(0, -dist, 0)), center, upZ);
      break;
    case 'back':
      animateCameraTo(center.clone().add(new THREE.Vector3(0, dist, 0)), center, upZ);
      break;
    case 'right':
      animateCameraTo(center.clone().add(new THREE.Vector3(dist, 0, 0)), center, upZ);
      break;
    case 'left':
      animateCameraTo(center.clone().add(new THREE.Vector3(-dist, 0, 0)), center, upZ);
      break;
    case 'top':
      animateCameraTo(center.clone().add(new THREE.Vector3(0, -0.001, dist)), center, upZ);
      break;
    case 'bottom':
      animateCameraTo(center.clone().add(new THREE.Vector3(0, -0.001, -dist)), center, upZ);
      break;
  }
}

function fitView() {
  const { center, radius } = sceneBounds();
  const dir = camera.position.clone().sub(controls.target).normalize();
  if (dir.lengthSq() < 0.01) dir.set(0.7, -0.75, 0.6).normalize();
  animateCameraTo(center.clone().addScaledVector(dir, radius * 2.8), center, new THREE.Vector3(0, 0, 1));
}

// Render loop
function animate() {
  requestAnimationFrame(animate);
  if (camAnim) {
    camAnim.t = Math.min(1, camAnim.t + 0.12);
    const s = 1 - Math.pow(1 - camAnim.t, 3);
    camera.position.lerpVectors(camAnim.startPos, camAnim.endPos, s);
    controls.target.lerpVectors(camAnim.startTarget, camAnim.endTarget, s);
    camera.up.lerpVectors(camAnim.startUp, camAnim.endUp, s).normalize();
    if (camAnim.t >= 1) camAnim = null;
  }
  controls.update();
  updateNavWidget();
  renderer.render(scene, camera);
}
animate();

// ---- Face Highlighting ----
function clearHighlights() {
  while (highlightGroup.children.length) {
    const ch = highlightGroup.children.pop();
    ch.geometry?.dispose();
    ch.material?.dispose();
  }
}

function buildFaceOverlay(partId, faceIndex, colorHex, opacity) {
  const entry = partMeshes.get(partId);
  if (!entry) return null;
  const { triFaces, positions, indices } = entry;
  const verts = [];
  for (let t = 0; t < triFaces.length; t++) {
    if (triFaces[t] !== faceIndex) continue;
    for (let k = 0; k < 3; k++) {
      const vi = indices[t * 3 + k] * 3;
      verts.push(positions[vi], positions[vi + 1], positions[vi + 2]);
    }
  }
  if (!verts.length) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geom.computeVertexNormals();
  const mat = new THREE.MeshBasicMaterial({
    color: colorHex,
    transparent: true,
    opacity,
    side: THREE.DoubleSide,
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  return new THREE.Mesh(geom, mat);
}

function refreshHighlights() {
  clearHighlights();
  if (selectedFace) {
    const ov = buildFaceOverlay(selectedFace.partId, selectedFace.faceIndex, 0x2563eb, 0.36);
    if (ov) highlightGroup.add(ov);
  }
  if (hoveredFace && (!selectedFace || hoveredFace.partId !== selectedFace.partId || hoveredFace.faceIndex !== selectedFace.faceIndex)) {
    const ov = buildFaceOverlay(hoveredFace.partId, hoveredFace.faceIndex, 0x38bdf8, 0.25);
    if (ov) highlightGroup.add(ov);
  }
}

// ---- Raycasting for Hover & Click ----
const raycaster = new THREE.Raycaster();
const pointerNdc = new THREE.Vector2();
let pointerDownXY = null;

function pickFaceAtEvent(e) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerNdc, camera);

  const targets = Array.from(partMeshes.values()).map(v => v.mesh);
  const hits = raycaster.intersectObjects(targets, false);
  if (!hits.length) return null;
  const hit = hits[0];
  const partId = hit.object.userData.partId;
  const entry = partMeshes.get(partId);
  if (!entry || hit.faceIndex == null) return null;
  const bFaceIdx = entry.triFaces[hit.faceIndex];
  const part = appState?.parts.find(p => p.id === partId);
  const face = part?.faces.find(f => f.index === bFaceIdx) || null;
  return { partId, faceIndex: bFaceIdx, face, point: hit.point };
}

renderer.domElement.addEventListener('pointermove', (e) => {
  if (e.buttons !== 0) return;
  const hit = pickFaceAtEvent(e);
  const next = hit ? { partId: hit.partId, faceIndex: hit.faceIndex } : null;
  const changed = (next?.partId !== hoveredFace?.partId) || (next?.faceIndex !== hoveredFace?.faceIndex);
  if (changed) {
    hoveredFace = next;
    refreshHighlights();
    if (hit && hit.face) {
      const tag = hit.face.normal ? normalLabel(hit.face.normal) : 'curved';
      statusFaceEl.textContent = `Face #${hit.faceIndex} (${tag}) · Area ${fmtLen(Math.sqrt(hit.face.area), 1)}²`;
      renderer.domElement.style.cursor = (activeTool !== 'select' && hit.face.normal) ? 'pointer' : 'default';
    } else {
      statusFaceEl.textContent = '';
      renderer.domElement.style.cursor = 'default';
    }
  }
});

renderer.domElement.addEventListener('pointerdown', (e) => {
  if (e.button === 0) pointerDownXY = { x: e.clientX, y: e.clientY };
});

renderer.domElement.addEventListener('pointerup', (e) => {
  if (e.button !== 0 || !pointerDownXY) return;
  const dx = e.clientX - pointerDownXY.x;
  const dy = e.clientY - pointerDownXY.y;
  pointerDownXY = null;
  if (Math.hypot(dx, dy) > 5) return;

  const hit = pickFaceAtEvent(e);
  if (!hit) {
    selectedFace = null;
    hideHuds();
    refreshHighlights();
    return;
  }

  selectedPartId = hit.partId;
  renderPartsList();
  renderInspector();

  if (activeTool === 'select') {
    selectedFace = hit.face ? { partId: hit.partId, faceIndex: hit.faceIndex, face: hit.face } : null;
    hideHuds();
    refreshHighlights();
    return;
  }

  if (!hit.face || !hit.face.normal) {
    showToast('Select a flat (planar) face for Push / Pull or Cut.', true);
    return;
  }

  selectedFace = {
    partId: hit.partId,
    faceIndex: hit.faceIndex,
    face: hit.face,
    clickPoint: [hit.point.x, hit.point.y, hit.point.z],
  };
  refreshHighlights();

  if (activeTool === 'push_pull') {
    openPushPullHud(selectedFace);
  } else if (activeTool === 'cut') {
    openCutHud(selectedFace);
  }
});

function normalLabel(n) {
  if (!n) return 'curved';
  const [x, y, z] = n;
  if (z > 0.95) return '+Z (Top)';
  if (z < -0.95) return '-Z (Bottom)';
  if (x > 0.95) return '+X (Right)';
  if (x < -0.95) return '-X (Left)';
  if (y > 0.95) return '+Y (Back)';
  if (y < -0.95) return '-Y (Front)';
  return `(${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)})`;
}

// ---- HUDs ----
function hideHuds() {
  hudPushPull.classList.add('hidden');
  hudCut.classList.add('hidden');
}

function openPushPullHud(sel) {
  hudCut.classList.add('hidden');
  ppNormalTag.textContent = normalLabel(sel.face.normal);
  const defMm = 10;
  const maxMm = 60;
  ppSlider.min = (-toDisplay(maxMm)).toFixed(2);
  ppSlider.max = toDisplay(maxMm).toFixed(2);
  ppSlider.step = prefs.units === 'in' ? '0.05' : '1';
  ppSlider.value = toDisplay(defMm).toFixed(prefs.units === 'in' ? 3 : 1);
  ppDistInput.value = ppSlider.value;
  hudPushPull.classList.remove('hidden');
  setTimeout(() => { ppDistInput.focus(); ppDistInput.select(); }, 10);
}

function openCutHud(sel) {
  hudPushPull.classList.add('hidden');
  cutNormalTag.textContent = normalLabel(sel.face.normal);
  cutDiaInput.value = fmtLen(10);
  cutHoleDepthInput.value = fmtLen(10);
  cutPwInput.value = fmtLen(30);
  cutPhInput.value = fmtLen(20);
  cutPDepthInput.value = fmtLen(10);
  cutThroughInput.checked = false;
  updateCutModeUi();
  hudCut.classList.remove('hidden');
  setTimeout(() => {
    const inp = cutSubMode === 'hole' ? cutDiaInput : cutPwInput;
    inp.focus();
    inp.select();
  }, 10);
}

function updateCutModeUi() {
  document.getElementById('cut-mode-hole').classList.toggle('active', cutSubMode === 'hole');
  document.getElementById('cut-mode-pocket').classList.toggle('active', cutSubMode === 'pocket');
  document.getElementById('cut-hole-fields').classList.toggle('hidden', cutSubMode !== 'hole');
  document.getElementById('cut-pocket-fields').classList.toggle('hidden', cutSubMode !== 'pocket');
}

ppSlider.addEventListener('input', () => {
  ppDistInput.value = ppSlider.value;
});
ppDistInput.addEventListener('input', () => {
  const v = parseFloat(ppDistInput.value);
  if (Number.isFinite(v)) ppSlider.value = v;
});

async function applyPushPull() {
  if (!selectedFace) return;
  const val = parseFloat(ppDistInput.value);
  if (!Number.isFinite(val) || Math.abs(val) < 1e-6) {
    showToast('Enter a non-zero Push/Pull distance.', true);
    return;
  }
  const distMm = fromDisplay(val);
  const ok = await apiCall(`/api/parts/${selectedFace.partId}/push_pull`, {
    method: 'POST',
    body: {
      face_point: selectedFace.face.centroid,
      normal: selectedFace.face.normal,
      distance: distMm,
    },
  });
  if (ok) {
    selectedFace = null;
    hideHuds();
    showToast(`Push / Pull ${val > 0 ? '+' : ''}${val} ${prefs.units}`);
  }
}

async function applyCut() {
  if (!selectedFace) return;
  const through = cutThroughInput.checked;
  const pt = selectedFace.clickPoint || selectedFace.face.centroid;
  if (cutSubMode === 'hole') {
    const dia = fromDisplay(parseFloat(cutDiaInput.value));
    const depth = fromDisplay(parseFloat(cutHoleDepthInput.value));
    const ok = await apiCall(`/api/parts/${selectedFace.partId}/cut_hole`, {
      method: 'POST',
      body: {
        face_point: pt,
        normal: selectedFace.face.normal,
        diameter: dia,
        depth: through ? 10 : depth,
        through,
      },
    });
    if (ok) {
      selectedFace = null;
      hideHuds();
      showToast('Cut round hole');
    }
  } else {
    const width = fromDisplay(parseFloat(cutPwInput.value));
    const height = fromDisplay(parseFloat(cutPhInput.value));
    const depth = fromDisplay(parseFloat(cutPDepthInput.value));
    const ok = await apiCall(`/api/parts/${selectedFace.partId}/cut_pocket`, {
      method: 'POST',
      body: {
        face_point: pt,
        normal: selectedFace.face.normal,
        width,
        height,
        depth: through ? 10 : depth,
        through,
      },
    });
    if (ok) {
      selectedFace = null;
      hideHuds();
      showToast('Cut rectangular pocket');
    }
  }
}

// ---- Rebuild 3D Scene from State ----
function rebuildScene() {
  while (partsGroup.children.length) {
    const ch = partsGroup.children.pop();
    ch.traverse?.(obj => {
      obj.geometry?.dispose();
      obj.material?.dispose();
    });
  }
  partMeshes.clear();

  if (!appState) return;
  for (const part of appState.parts) {
    if (!part.visible || !part.mesh) continue;
    const m = part.mesh;
    const geom = new THREE.BufferGeometry();
    const posArr = new Float32Array(m.positions);
    const normArr = new Float32Array(m.normals);
    geom.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    if (normArr.length === posArr.length) {
      geom.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
    } else {
      geom.computeVertexNormals();
    }
    geom.setIndex(m.indices);

    const fillColor = prefs.componentColors ? part.color : NEUTRAL_GRAY;
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(fillColor),
      roughness: 0.42,
      metalness: 0.08,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.userData.partId = part.id;
    partsGroup.add(mesh);

    let edgesObj = null;
    if (m.edges && m.edges.length >= 6) {
      const eGeom = new THREE.BufferGeometry();
      eGeom.setAttribute('position', new THREE.Float32BufferAttribute(m.edges, 3));
      const eMat = new THREE.LineBasicMaterial({
        color: part.id === selectedPartId ? 0x1e3a8a : 0x334155,
        transparent: true,
        opacity: part.id === selectedPartId ? 0.85 : 0.45,
      });
      edgesObj = new THREE.LineSegments(eGeom, eMat);
      edgesObj.visible = prefs.showEdges;
      partsGroup.add(edgesObj);
    }

    partMeshes.set(part.id, {
      mesh,
      edges: edgesObj,
      triFaces: m.tri_faces,
      positions: m.positions,
      indices: m.indices,
    });
  }

  refreshHighlights();
  if (!hasFittedOnce && appState.parts.length > 0) {
    hasFittedOnce = true;
    snapView('home');
  }
}

// ---- Sidebar UI ----
function renderPartsList() {
  if (!appState) return;
  partCountEl.textContent = String(appState.parts.length);
  partsListEl.innerHTML = '';

  for (const part of appState.parts) {
    const row = document.createElement('div');
    row.className = 'part-row'
      + (part.id === selectedPartId ? ' selected' : '')
      + (!part.visible ? ' hidden-part' : '');

    const swatch = document.createElement('span');
    swatch.className = 'part-swatch';
    swatch.style.background = prefs.componentColors ? part.color : NEUTRAL_GRAY;

    const nameSpan = document.createElement('span');
    nameSpan.className = 'part-name';
    nameSpan.textContent = part.name;

    const visBtn = document.createElement('button');
    visBtn.className = 'part-icon-btn';
    visBtn.title = part.visible ? 'Hide part' : 'Show part';
    visBtn.textContent = part.visible ? '👁' : '🚫';
    visBtn.onclick = (e) => {
      e.stopPropagation();
      apiCall(`/api/parts/${part.id}`, { method: 'PATCH', body: { visible: !part.visible } });
    };

    const delBtn = document.createElement('button');
    delBtn.className = 'part-icon-btn del';
    delBtn.title = 'Delete part';
    delBtn.textContent = '×';
    delBtn.onclick = (e) => {
      e.stopPropagation();
      if (selectedPartId === part.id) selectedPartId = null;
      if (selectedFace?.partId === part.id) { selectedFace = null; hideHuds(); }
      apiCall(`/api/parts/${part.id}`, { method: 'DELETE' });
    };

    row.onclick = () => {
      selectedPartId = part.id;
      renderPartsList();
      renderInspector();
      rebuildScene();
    };

    row.append(swatch, nameSpan, visBtn, delBtn);
    partsListEl.appendChild(row);
  }
}

function renderInspector() {
  const part = appState?.parts.find(p => p.id === selectedPartId);
  if (!part) {
    inspectorEl.innerHTML = '<div class="empty-inspector">Select a part to inspect or edit dimensions.</div>';
    return;
  }

  const u = prefs.units;
  const dx = part.bbox_max[0] - part.bbox_min[0];
  const dy = part.bbox_max[1] - part.bbox_min[1];
  const dz = part.bbox_max[2] - part.bbox_min[2];

  let baseHtml = '';
  if (part.base.kind === 'box') {
    baseHtml = `
      <div class="insp-section">
        <div class="insp-title"><span>Box Dimensions (${u})</span></div>
        <div class="dim-grid cols-3">
          <div class="dim-field"><label>Width (X)</label><input class="dim-input" data-dim="width" type="number" step="any" value="${fmtLen(part.base.width)}"/></div>
          <div class="dim-field"><label>Depth (Y)</label><input class="dim-input" data-dim="depth" type="number" step="any" value="${fmtLen(part.base.depth)}"/></div>
          <div class="dim-field"><label>Height (Z)</label><input class="dim-input" data-dim="height" type="number" step="any" value="${fmtLen(part.base.height)}"/></div>
        </div>
        <div class="dim-grid cols-3" style="margin-top:6px">
          <div class="dim-field"><label>Origin X</label><input class="dim-input" data-dim="ox" type="number" step="any" value="${fmtLen(part.base.origin[0])}"/></div>
          <div class="dim-field"><label>Origin Y</label><input class="dim-input" data-dim="oy" type="number" step="any" value="${fmtLen(part.base.origin[1])}"/></div>
          <div class="dim-field"><label>Origin Z</label><input class="dim-input" data-dim="oz" type="number" step="any" value="${fmtLen(part.base.origin[2])}"/></div>
        </div>
      </div>`;
  } else if (part.base.kind === 'cylinder') {
    baseHtml = `
      <div class="insp-section">
        <div class="insp-title"><span>Cylinder Dimensions (${u})</span></div>
        <div class="dim-grid">
          <div class="dim-field"><label>Diameter</label><input class="dim-input" data-dim="diameter" type="number" step="any" value="${fmtLen(part.base.diameter)}"/></div>
          <div class="dim-field"><label>Height (Z)</label><input class="dim-input" data-dim="height" type="number" step="any" value="${fmtLen(part.base.height)}"/></div>
        </div>
        <div class="dim-grid cols-3" style="margin-top:6px">
          <div class="dim-field"><label>Origin X</label><input class="dim-input" data-dim="ox" type="number" step="any" value="${fmtLen(part.base.origin[0])}"/></div>
          <div class="dim-field"><label>Origin Y</label><input class="dim-input" data-dim="oy" type="number" step="any" value="${fmtLen(part.base.origin[1])}"/></div>
          <div class="dim-field"><label>Origin Z</label><input class="dim-input" data-dim="oz" type="number" step="any" value="${fmtLen(part.base.origin[2])}"/></div>
        </div>
      </div>`;
  } else {
    baseHtml = `
      <div class="insp-section">
        <div class="insp-title"><span>Solid Source</span></div>
        <div class="meas-box"><div class="meas-row"><span>Origin</span><strong>${escapeHtml(part.base.source_name || 'STEP Solid')}</strong></div></div>
      </div>`;
  }

  let stepsHtml = '';
  if (part.history_enabled) {
    const cards = part.steps.map((st, idx) => {
      if (st.kind === 'push_pull') {
        return `<div class="step-card" data-step-id="${st.id}">
          <div class="step-head"><span>${idx + 1}. Push / Pull</span><button class="part-icon-btn del step-del" data-step-id="${st.id}" title="Delete step">×</button></div>
          <div class="step-params">
            <label>Dist (${u}) <input type="number" step="any" data-field="distance" value="${fmtLen(st.distance)}"/></label>
          </div>
        </div>`;
      }
      if (st.kind === 'cut_hole') {
        return `<div class="step-card" data-step-id="${st.id}">
          <div class="step-head"><span>${idx + 1}. Round Hole</span><button class="part-icon-btn del step-del" data-step-id="${st.id}" title="Delete step">×</button></div>
          <div class="step-params">
            <label>Ø <input type="number" step="any" data-field="diameter" value="${fmtLen(st.diameter)}"/></label>
            <label>Depth <input type="number" step="any" data-field="depth" value="${fmtLen(st.depth)}" ${st.through ? 'disabled' : ''}/></label>
            <label><input type="checkbox" data-field="through" ${st.through ? 'checked' : ''}/> Thru</label>
          </div>
        </div>`;
      }
      return `<div class="step-card" data-step-id="${st.id}">
        <div class="step-head"><span>${idx + 1}. Rect Pocket</span><button class="part-icon-btn del step-del" data-step-id="${st.id}" title="Delete step">×</button></div>
        <div class="step-params">
          <label>W <input type="number" step="any" data-field="width" value="${fmtLen(st.width)}"/></label>
          <label>H <input type="number" step="any" data-field="height" value="${fmtLen(st.height)}"/></label>
          <label>Depth <input type="number" step="any" data-field="depth" value="${fmtLen(st.depth)}" ${st.through ? 'disabled' : ''}/></label>
        </div>
      </div>`;
    }).join('');
    stepsHtml = `
      <div class="insp-section">
        <div class="insp-title"><span>Part Steps (${part.steps.length})</span></div>
        ${cards || '<div style="color:var(--muted);font-size:12px">No steps yet. Click a face to Push/Pull or Cut.</div>'}
      </div>`;
  }

  inspectorEl.innerHTML = `
    <div class="insp-section">
      <div class="insp-title"><span>Part Name</span></div>
      <input id="insp-name" class="name-input" value="${escapeHtml(part.name)}" />
    </div>
    ${baseHtml}
    <div class="insp-section">
      <div class="insp-title"><span>Measurements</span></div>
      <div class="meas-box">
        <div class="meas-row"><span>Size (W × D × H)</span><strong>${fmtLen(dx)} × ${fmtLen(dy)} × ${fmtLen(dz)} ${u}</strong></div>
        <div class="meas-row"><span>Volume</span><strong>${fmtVol(part.volume)}</strong></div>
        <div class="meas-row"><span>Faces</span><strong>${part.face_count}</strong></div>
      </div>
    </div>
    ${stepsHtml}
    <div class="insp-section">
      <button id="btn-freeze-toggle" class="freeze-btn ${part.history_enabled ? '' : 'frozen'}">
        ${part.history_enabled ? 'Freeze Part (Switch to No History)' : 'Frozen (No History) — Click to Enable Steps'}
      </button>
    </div>
  `;

  // Wire rename
  const nameInput = document.getElementById('insp-name');
  const commitName = () => {
    const val = nameInput.value.trim();
    if (val && val !== part.name) {
      apiCall(`/api/parts/${part.id}`, { method: 'PATCH', body: { name: val } });
    }
  };
  nameInput.addEventListener('blur', commitName);
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameInput.blur(); });

  // Wire editable base dimensions
  const dimInputs = inspectorEl.querySelectorAll('.dim-input');
  const commitBase = () => {
    const get = (k) => fromDisplay(parseFloat(inspectorEl.querySelector(`[data-dim="${k}"]`).value));
    if (part.base.kind === 'box') {
      const next = { kind: 'box', width: get('width'), depth: get('depth'), height: get('height'), origin: [get('ox'), get('oy'), get('oz')] };
      if (Object.values(next).flat().some(v => typeof v === 'number' && !Number.isFinite(v))) return;
      apiCall(`/api/parts/${part.id}`, { method: 'PATCH', body: { base: next } });
    } else if (part.base.kind === 'cylinder') {
      const next = { kind: 'cylinder', diameter: get('diameter'), height: get('height'), origin: [get('ox'), get('oy'), get('oz')] };
      if (Object.values(next).flat().some(v => typeof v === 'number' && !Number.isFinite(v))) return;
      apiCall(`/api/parts/${part.id}`, { method: 'PATCH', body: { base: next } });
    }
  };
  dimInputs.forEach(inp => {
    inp.addEventListener('change', commitBase);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commitBase(); } });
  });

  // Wire step edits and deletes
  inspectorEl.querySelectorAll('.step-del').forEach(btn => {
    btn.onclick = () => apiCall(`/api/parts/${part.id}/steps/${btn.dataset.stepId}`, { method: 'DELETE' });
  });
  inspectorEl.querySelectorAll('.step-card input').forEach(inp => {
    inp.addEventListener('change', () => {
      const card = inp.closest('.step-card');
      const stepId = card.dataset.stepId;
      const field = inp.dataset.field;
      const body = {};
      if (inp.type === 'checkbox') {
        body[field] = inp.checked;
      } else {
        const v = parseFloat(inp.value);
        if (!Number.isFinite(v)) return;
        body[field] = fromDisplay(v);
      }
      apiCall(`/api/parts/${part.id}/steps/${stepId}`, { method: 'PATCH', body });
    });
  });

  // Wire freeze toggle
  document.getElementById('btn-freeze-toggle').onclick = () => {
    apiCall(`/api/parts/${part.id}/freeze`, {
      method: 'POST',
      body: { history_enabled: !part.history_enabled },
    });
  };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}

// ---- API Helper ----
async function apiCall(url, opts = {}) {
  try {
    const res = await fetch(url, {
      method: opts.method || 'GET',
      headers: opts.body && !(opts.body instanceof ArrayBuffer) && typeof opts.body !== 'string'
        ? { 'Content-Type': 'application/json' }
        : (opts.headers || {}),
      body: opts.body && typeof opts.body !== 'string' && !(opts.body instanceof ArrayBuffer)
        ? JSON.stringify(opts.body)
        : opts.body,
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || `Request failed (${res.status})`, true);
      return null;
    }
    const nextState = data.state || (data.parts ? data : null);
    if (nextState) {
      applyState(nextState, data.id || (data.ids && data.ids[0]) || null);
    }
    return data;
  } catch (err) {
    showToast(`Connection error: ${err.message}`, true);
    return null;
  }
}

function applyState(state, focusPartId = null) {
  appState = state;
  if (focusPartId) {
    selectedPartId = focusPartId;
  } else if (!selectedPartId || !appState.parts.some(p => p.id === selectedPartId)) {
    selectedPartId = appState.parts[0]?.id || null;
  }
  document.getElementById('btn-undo').disabled = !appState.can_undo;
  document.getElementById('btn-redo').disabled = !appState.can_redo;
  renderPartsList();
  renderInspector();
  rebuildScene();
}

// ---- Prefs & Toolbar Wiring ----
function syncPrefsUi() {
  document.getElementById('toggle-colors').classList.toggle('active', prefs.componentColors);
  document.getElementById('toggle-grid').classList.toggle('active', prefs.showGrid);
  document.getElementById('toggle-edges').classList.toggle('active', prefs.showEdges);
  document.getElementById('unit-mm').classList.toggle('active', prefs.units === 'mm');
  document.getElementById('unit-in').classList.toggle('active', prefs.units === 'in');
  document.getElementById('mouse-sketchup').classList.toggle('active', prefs.mouseMode === 'sketchup');
  document.getElementById('mouse-fusion').classList.toggle('active', prefs.mouseMode === 'fusion');

  document.querySelectorAll('.u-lbl').forEach(el => { el.textContent = prefs.units; });

  gridHelper.visible = prefs.showGrid;
  originAxes.visible = prefs.showGrid;
  applyMouseButtons(false);

  statusMouseEl.textContent = prefs.mouseMode === 'sketchup'
    ? 'SketchUp mouse: Middle/Right-drag Orbit · Shift+Middle Pan · Scroll Zoom'
    : 'Fusion mouse: Middle Pan · Shift+Middle or Right-drag Orbit · Scroll Zoom';

  rebuildScene();
  renderPartsList();
  renderInspector();
}

function setTool(tool) {
  activeTool = tool;
  document.querySelectorAll('.tool-btn').forEach(b => b.classList.toggle('active', b.dataset.tool === tool));
  hideHuds();
  if (tool === 'push_pull') {
    statusHintEl.textContent = 'Push / Pull: Click any flat face, then drag or type a distance.';
  } else if (tool === 'cut') {
    statusHintEl.textContent = 'Cut: Click any flat face to cut a Round Hole or Rectangular Pocket.';
  } else {
    statusHintEl.textContent = 'Select: Click a part to inspect or edit dimensions.';
  }
}

document.querySelectorAll('.tool-btn').forEach(btn => {
  btn.onclick = () => setTool(btn.dataset.tool);
});

document.getElementById('btn-add-box').onclick = () => {
  const offset = (appState?.parts.length || 0) * 120;
  apiCall('/api/parts/box', {
    method: 'POST',
    body: { width: 80, depth: 60, height: 25, origin: [offset, 0, 0] },
  });
};

document.getElementById('btn-add-cyl').onclick = () => {
  const offset = (appState?.parts.length || 0) * 120;
  apiCall('/api/parts/cylinder', {
    method: 'POST',
    body: { diameter: 50, height: 40, origin: [offset + 25, 30, 0] },
  });
};

document.getElementById('btn-undo').onclick = () => apiCall('/api/undo', { method: 'POST' });
document.getElementById('btn-redo').onclick = () => apiCall('/api/redo', { method: 'POST' });

// Pref toggles
document.getElementById('toggle-colors').onclick = () => {
  prefs.componentColors = !prefs.componentColors;
  savePrefs();
  syncPrefsUi();
};
document.getElementById('toggle-grid').onclick = () => {
  prefs.showGrid = !prefs.showGrid;
  savePrefs();
  syncPrefsUi();
};
document.getElementById('toggle-edges').onclick = () => {
  prefs.showEdges = !prefs.showEdges;
  savePrefs();
  syncPrefsUi();
};
document.querySelectorAll('[data-unit]').forEach(btn => {
  btn.onclick = () => {
    prefs.units = btn.dataset.unit;
    savePrefs();
    syncPrefsUi();
  };
});
document.querySelectorAll('[data-mouse]').forEach(btn => {
  btn.onclick = () => {
    prefs.mouseMode = btn.dataset.mouse;
    savePrefs();
    syncPrefsUi();
  };
});

// ViewCube + Home + Fit
document.getElementById('btn-home').onclick = () => snapView('home');
document.getElementById('btn-fit').onclick = () => fitView();
document.querySelectorAll('.vc-face').forEach(btn => {
  btn.onclick = () => snapView(btn.dataset.view);
});

// HUD buttons
document.getElementById('pp-apply').onclick = applyPushPull;
document.getElementById('pp-cancel').onclick = () => { selectedFace = null; hideHuds(); refreshHighlights(); };
ppDistInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') applyPushPull();
  if (e.key === 'Escape') { selectedFace = null; hideHuds(); refreshHighlights(); }
});

document.getElementById('cut-mode-hole').onclick = () => { cutSubMode = 'hole'; updateCutModeUi(); };
document.getElementById('cut-mode-pocket').onclick = () => { cutSubMode = 'pocket'; updateCutModeUi(); };
document.getElementById('cut-apply').onclick = applyCut;
document.getElementById('cut-cancel').onclick = () => { selectedFace = null; hideHuds(); refreshHighlights(); };
hudCut.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') applyCut();
  if (e.key === 'Escape') { selectedFace = null; hideHuds(); refreshHighlights(); }
});

// Export dropdown
const exportDd = document.getElementById('export-dropdown');
document.getElementById('btn-export-menu').onclick = (e) => {
  e.stopPropagation();
  exportDd.classList.toggle('hidden');
};
document.addEventListener('click', () => exportDd.classList.add('hidden'));
exportDd.querySelectorAll('.dd-item').forEach(item => {
  item.onclick = () => {
    const fmt = item.dataset.export;
    const scope = item.dataset.scope;
    let url = `/api/export/${fmt}`;
    if (scope === 'selected') {
      if (!selectedPartId) { showToast('Select a part first.', true); return; }
      url += `?part_id=${encodeURIComponent(selectedPartId)}`;
    }
    window.location.href = url;
    showToast(`Exporting ${fmt.toUpperCase()}...`);
  };
});

// Import STEP
const fileImportStep = document.getElementById('file-import-step');
document.getElementById('btn-import-step').onclick = () => fileImportStep.click();
fileImportStep.onchange = async () => {
  const file = fileImportStep.files[0];
  fileImportStep.value = '';
  if (!file) return;
  showToast(`Importing ${file.name}...`);
  const text = await file.text();
  const res = await apiCall(`/api/import/step?name=${encodeURIComponent(file.name)}`, {
    method: 'POST',
    body: text,
  });
  if (res) {
    showToast(`Imported ${res.ids.length} part(s) from ${file.name}`);
    fitView();
  }
};

// Save & Load Project JSON
document.getElementById('btn-save-proj').onclick = () => {
  window.location.href = '/api/project/save';
};
const fileLoadProj = document.getElementById('file-load-proj');
document.getElementById('btn-load-proj').onclick = () => fileLoadProj.click();
fileLoadProj.onchange = async () => {
  const file = fileLoadProj.files[0];
  fileLoadProj.value = '';
  if (!file) return;
  const text = await file.text();
  const res = await apiCall('/api/project/load', { method: 'POST', body: text, headers: { 'Content-Type': 'application/json' } });
  if (res) {
    showToast(`Loaded project from ${file.name}`);
    fitView();
  }
};

// Keyboard shortcuts
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) apiCall('/api/redo', { method: 'POST' });
    else apiCall('/api/undo', { method: 'POST' });
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    apiCall('/api/redo', { method: 'POST' });
  } else if (e.key === 'Escape') {
    selectedFace = null;
    hideHuds();
    refreshHighlights();
    setTool('select');
  } else if (e.key.toLowerCase() === 'p') {
    setTool('push_pull');
  } else if (e.key.toLowerCase() === 'c') {
    setTool('cut');
  } else if (e.key.toLowerCase() === 'h') {
    snapView('home');
  } else if (e.key.toLowerCase() === 'f') {
    fitView();
  }
});

// Boot
syncPrefsUi();
setTool('push_pull');
apiCall('/api/state');
