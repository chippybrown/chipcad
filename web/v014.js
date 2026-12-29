// ChipCAD v0.1.4 — All 31 Advanced Tools, HUDs, Parameters, Parts & 2D Shop Drawings
import { evalLengthMm, evalNumberOrNaN } from '/expr.js';

let bridge = null;
let v014Hud = null;
let drawingModal = null;
let constructionGroup = null;
let comMarkerGroup = null;
let labelGroup = null;
let shellPreviewGroup = null;
let shellState = null;

// Persistent v0.1.4 scene metadata (saved via scene_meta in .chipcad.json)
let v014Meta = {
  parameters: [
    { name: 'thickness', expr: '19.05mm', value: 19.05 },
    { name: 'width', expr: '600mm', value: 600 },
    { name: 'depth', expr: '300mm', value: 300 },
  ],
  configurations: [
    { name: 'Standard', overrides: { width: '600mm', depth: '300mm' } },
    { name: 'Wide', overrides: { width: '900mm', depth: '300mm' } },
    { name: 'Deep', overrides: { width: '600mm', depth: '500mm' } },
  ],
  activeConfig: 'Standard',
  constructionGeom: [],
  assemblies: [],
  mates: [],
  labels2d: [],
  constraints: [],
};

// Runtime interactive states
let loftQueue = [];
let alignState = { step: 0, srcPartId: null, srcPt: null, srcN: null };
let lastMoveCopyInfo = null; // For SketchUp 3x / *3 / /3 VCB arrays
let lastRotCopyInfo = null;
let protractorPts = [];

const HOLE_PRESETS = {
  'M3': { dia: 3.4, cbDia: 6.0, cbDepth: 3.2, csDia: 6.4, csAng: 90, pitch: 0.5 },
  'M4': { dia: 4.5, cbDia: 7.6, cbDepth: 4.2, csDia: 8.4, csAng: 90, pitch: 0.7 },
  'M5': { dia: 5.5, cbDia: 9.2, cbDepth: 5.2, csDia: 10.4, csAng: 90, pitch: 0.8 },
  'M6': { dia: 6.6, cbDia: 11.0, cbDepth: 6.2, csDia: 12.6, csAng: 90, pitch: 1.0 },
  'M8': { dia: 9.0, cbDia: 14.0, cbDepth: 8.2, csDia: 17.0, csAng: 90, pitch: 1.25 },
  'M10': { dia: 11.0, cbDia: 17.0, cbDepth: 10.2, csDia: 21.0, csAng: 90, pitch: 1.5 },
  'M12': { dia: 13.5, cbDia: 20.0, cbDepth: 12.2, csDia: 25.0, csAng: 90, pitch: 1.75 },
  '#6': { dia: 3.8, cbDia: 7.1, cbDepth: 3.5, csDia: 7.4, csAng: 82, pitch: 0.79 },
  '#8': { dia: 4.5, cbDia: 8.4, cbDepth: 4.2, csDia: 8.9, csAng: 82, pitch: 0.79 },
  '#10': { dia: 5.1, cbDia: 9.5, cbDepth: 4.8, csDia: 10.2, csAng: 82, pitch: 1.06 },
  '1/4"': { dia: 6.8, cbDia: 11.1, cbDepth: 6.4, csDia: 13.2, csAng: 82, pitch: 1.27 },
  '3/8"': { dia: 10.1, cbDia: 15.9, cbDepth: 9.5, csDia: 19.5, csAng: 82, pitch: 1.59 },
  '1/2"': { dia: 13.5, cbDia: 20.6, cbDepth: 12.7, csDia: 25.4, csAng: 82, pitch: 1.95 },
};

const MATERIAL_DENSITIES = [
  { label: 'Plywood (0.65 g/cm³)', d: 0.65 },
  { label: 'Red Oak (0.75 g/cm³)', d: 0.75 },
  { label: 'Pine / Fir (0.50 g/cm³)', d: 0.50 },
  { label: 'Walnut (0.64 g/cm³)', d: 0.64 },
  { label: 'MDF (0.76 g/cm³)', d: 0.76 },
  { label: 'Aluminum 6061 (2.70 g/cm³)', d: 2.70 },
  { label: 'Mild Steel (7.85 g/cm³)', d: 7.85 },
  { label: 'PLA Plastic (1.24 g/cm³)', d: 1.24 },
  { label: 'PETG Plastic (1.27 g/cm³)', d: 1.27 },
  { label: 'HDPE / Polypipe (0.95 g/cm³)', d: 0.95 },
];

export function initV014(chipCadBridge) {
  bridge = chipCadBridge;
  const THREE = bridge.THREE;
  constructionGroup = new THREE.Group();
  constructionGroup.name = 'v014-construction';
  bridge.scene.add(constructionGroup);

  comMarkerGroup = new THREE.Group();
  comMarkerGroup.name = 'v014-com';
  bridge.scene.add(comMarkerGroup);

  shellPreviewGroup = new THREE.Group();
  shellPreviewGroup.name = 'v014-shell-preview';
  bridge.scene.add(shellPreviewGroup);

  labelGroup = document.createElement('div');
  labelGroup.id = 'v014-2d-labels';
  labelGroup.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:8;overflow:hidden;';
  document.getElementById('viewport-wrap')?.appendChild(labelGroup);

  v014Hud = document.createElement('div');
  v014Hud.id = 'hud-v014';
  v014Hud.className = 'float-hud v014-hud hidden';
  document.getElementById('viewport-wrap')?.appendChild(v014Hud);
  window.addEventListener('wheel', onParametersHudWheel, { passive: false, capture: true });

  drawingModal = document.createElement('div');
  drawingModal.id = 'v014-drawing-modal';
  drawingModal.className = 'v014-modal hidden';
  document.body.appendChild(drawingModal);

  // Continuously keep 2D callout labels projected on screen
  const tickLabels = () => {
    sync2DLabels();
    requestAnimationFrame(tickLabels);
  };
  requestAnimationFrame(tickLabels);

  return {
    onSetTool: handleSetTool,
    onViewportClick: handleViewportClick,
    onVcb: handleVcb,
    onStateApplied: handleStateApplied,
    onUnitsChanged: handleUnitsChanged,
    evalParamSync: evalParamExpressionSync,
    recordMoveCopy: (info) => { lastMoveCopyInfo = info; lastRotCopyInfo = null; },
    recordRotCopy: (info) => { lastRotCopyInfo = info; lastMoveCopyInfo = null; },
    getMeta: () => v014Meta,
    loadMeta: (m) => {
      if (m && typeof m === 'object') {
        v014Meta = { ...v014Meta, ...m };
        recomputeParams();
        renderConstructionGeom();
      }
    },
  };
}

function saveV014Meta() {
  bridge?.saveV014Meta?.(v014Meta);
}

function recomputeParams() {
  const vars = {};
  for (const p of v014Meta.parameters || []) {
    const val = evalParamExpressionSync(p.expr, vars);
    if (Number.isFinite(val)) {
      p.value = val;
      vars[p.name] = val;
    }
  }
}

export function evalParamExpressionSync(expr, extraVars = null) {
  const vars = extraVars || {};
  if (!extraVars) {
    for (const p of v014Meta.parameters || []) {
      if (p.name && Number.isFinite(p.value)) vars[p.name] = p.value;
    }
  }
  const units = (typeof window !== 'undefined' && window.ChipCAD?.getUnits?.()) || 'mm';
  const r = evalLengthMm(expr, { units, vars });
  return r.ok ? r.valueMm : NaN;
}

function parseHudNumber(id, fallback) {
  const raw = document.getElementById(id)?.value;
  const v = evalNumberOrNaN(raw);
  return Number.isFinite(v) ? v : fallback;
}

function partOptionsHtml(selectedId = null, includeNone = false) {
  const parts = bridge.getState()?.parts || [];
  let html = includeNone ? '<option value="">(None)</option>' : '';
  for (const p of parts) {
    const sel = p.id === selectedId ? ' selected' : '';
    html += `<option value="${p.id}"${sel}>${escapeHtml(p.name)}</option>`;
  }
  return html;
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function showHud(title, bodyHtml, onBind) {
  v014Hud.classList.remove('v-par-open');
  v014Hud.innerHTML = `
    <div class="hud-title">
      <span>${title}</span>
      <button class="hud-close" id="v014-hud-close" title="Close">×</button>
    </div>
    <div class="v014-hud-body">${bodyHtml}</div>
  `;
  v014Hud.classList.remove('hidden');
  document.getElementById('v014-hud-close').onclick = () => {
    v014Hud.classList.add('hidden');
    bridge.setTool('select');
  };
  if (onBind) onBind(v014Hud);
}

function hideHud() {
  clearShellPreview();
  v014Hud?.classList.add('hidden');
}

function getLatestSketch() {
  return bridge.getActiveSketch() || bridge.getLatestDrawnSketch();
}

function getActivePartId() {
  return bridge.getSelectedPartId() || bridge.getState()?.parts?.[0]?.id || null;
}

function getActiveFaceOrTop(partId) {
  const pick = bridge.getLastFacePick();
  if (pick && pick.partId === partId) return pick;
  const part = bridge.getState()?.parts?.find(p => p.id === partId);
  if (!part) return null;
  const top = part.faces?.find(f => f.normal && f.normal[2] > 0.9) || part.faces?.[0];
  if (top) {
    return { partId, faceIndex: top.index, point: top.centroid, normal: top.normal || [0, 0, 1] };
  }
  const mx = (part.bbox_min[0] + part.bbox_max[0]) * 0.5;
  const my = (part.bbox_min[1] + part.bbox_max[1]) * 0.5;
  return { partId, faceIndex: 0, point: [mx, my, part.bbox_max[2]], normal: [0, 0, 1] };
}

function buildSketchShapeDto(sk) {
  if (!sk) return null;
  if (sk.kind === 'rect') {
    return { kind: 'rect', u_min: Math.min(sk.u0, sk.u1), u_max: Math.max(sk.u0, sk.u1), v_min: Math.min(sk.v0, sk.v1), v_max: Math.max(sk.v0, sk.v1) };
  }
  if (sk.kind === 'circle') {
    return { kind: 'circle', u: sk.u0, v: sk.v0, radius: sk.r };
  }
  if (sk.kind === 'polygon' && Array.isArray(sk.points)) {
    return { kind: 'polygon', points: sk.points };
  }
  if (sk.kind === 'profile' && Array.isArray(sk.segments)) {
    return { kind: 'profile', segments: sk.segments };
  }
  return null;
}

// ============================================================================
// TOOL ACTIVATION DISPATCHER (ALL 31 NEW TOOLS)
// ============================================================================
function handleSetTool(tool) {
  hideHud();
  drawingModal?.classList.add('hidden');
  alignState = { step: 0, srcPartId: null, srcPt: null, srcN: null };
  protractorPts = [];

  const V014_TOOLS = new Set([
    'slot', 'ellipse', 'rounded_rect', 'construction_toggle', 'sketch_fillet',
    'mirror_2d', 'sketch_pattern', 'constraints', 'project_intersect',
    'revolve', 'loft', 'shell', 'hole_wizard', 'woodwork_joints',
    'boolean_combine', 'split_body', 'rib_emboss', 'draft', 'thread',
    'mirror_3d', 'pattern_3d', 'direct_face', 'align', 'assemblies',
    'protractor', 'text_3d', 'artwork_vcarve', 'construction_geom', 'mass_props',
    'dxf_svg', 'mesh_slicer', 'parameters', 'drawings', 'sketch_heal', 'part_labels',
  ]);
  if (!V014_TOOLS.has(tool)) return false;

  switch (tool) {
    case 'slot': openSlotHud(); break;
    case 'ellipse': openEllipseHud(); break;
    case 'rounded_rect': openRoundedRectHud(); break;
    case 'construction_toggle': runConstructionToggle(); break;
    case 'sketch_fillet': openSketchFilletHud(); break;
    case 'mirror_2d': openMirror2DHud(); break;
    case 'sketch_pattern': openSketchPatternHud(); break;
    case 'constraints': openConstraintsHud(); break;
    case 'project_intersect': openProjectIntersectHud(); break;
    case 'revolve': openRevolveHud(); break;
    case 'loft': openLoftHud(); break;
    case 'shell': openShellHud(); break;
    case 'hole_wizard': openHoleWizardHud(); break;
    case 'woodwork_joints': openWoodworkHud(); break;
    case 'boolean_combine': openBooleanHud(); break;
    case 'split_body': openSplitBodyHud(); break;
    case 'rib_emboss': openRibEmbossHud(); break;
    case 'draft': openDraftHud(); break;
    case 'thread': openThreadHud(); break;
    case 'mirror_3d': openMirror3DHud(); break;
    case 'pattern_3d': openPattern3DHud(); break;
    case 'direct_face': openDirectFaceHud(); break;
    case 'align': openAlignHud(); break;
    case 'assemblies': openAssembliesHud(); break;
    case 'protractor': openProtractorHud(); break;
    case 'text_3d': openTextHud(); break;
    case 'artwork_vcarve': openArtworkHud(); break;
    case 'construction_geom': openConstructionGeomHud(); break;
    case 'mass_props': openMassPropsHud(); break;
    case 'dxf_svg': openDxfSvgHud(); break;
    case 'sketch_heal': window.ChipCADSketchHeal?.open?.(); break;
    case 'mesh_slicer': openMeshSlicerHud(); break;
    case 'parameters': openParametersHud(); break;
    case 'drawings': openDrawingsModal(); break;
    case 'part_labels': window.ChipCADLabels?.openLabelsModal?.(); break;
  }
  return true;
}

// ---- 1. SLOT (Straight & Arc) ----
function openSlotHud() {
  bridge.setHint('Slot: Configure Straight or Arc slot dimensions and place as an extrudable sketch.');
  showHud('Slot', `
    <div class="hud-row"><label class="hud-label">Type</label>
      <select id="v-slot-type" class="v-in"><option value="straight">Straight Slot</option><option value="arc">Arc Slot (90°)</option></select>
    </div>
    <div class="hud-row"><label class="hud-label">Length</label><input id="v-slot-len" class="v-in" value="60mm"/></div>
    <div class="hud-row"><label class="hud-label">Width</label><input id="v-slot-wid" class="v-in" value="16mm"/></div>
    <div class="hud-row"><label class="hud-label">Center X,Y</label><input id="v-slot-xy" class="v-in" value="50, 30"/></div>
    <button id="v-slot-go" class="tb-btn primary full-btn">Create Slot Sketch</button>
  `, () => {
    document.getElementById('v-slot-go').onclick = () => {
      const type = document.getElementById('v-slot-type').value;
      const len = bridge.parseLenMm(document.getElementById('v-slot-len').value) || 60;
      const wid = bridge.parseLenMm(document.getElementById('v-slot-wid').value) || 16;
      const [cx, cy] = document.getElementById('v-slot-xy').value.split(',').map(v => bridge.parseLenMm(v) || 0);
      const r = Math.max(1, wid * 0.5);
      const segs = [];
      if (type === 'straight') {
        const half = Math.max(0.5, (len - wid) * 0.5);
        segs.push(
          { kind: 'arc', center: [cx + half, cy], radius: r, start: -Math.PI / 2, sweep: Math.PI },
          { kind: 'line', a: [cx + half, cy + r], b: [cx - half, cy + r] },
          { kind: 'arc', center: [cx - half, cy], radius: r, start: Math.PI / 2, sweep: Math.PI },
          { kind: 'line', a: [cx - half, cy - r], b: [cx + half, cy - r] },
        );
      } else {
        const R = Math.max(r * 2.2, len * 0.65);
        segs.push(
          { kind: 'arc', center: [cx, cy], radius: R + r, start: 0, sweep: Math.PI / 2 },
          { kind: 'arc', center: [cx, cy + R], radius: r, start: Math.PI / 2, sweep: Math.PI },
          { kind: 'arc', center: [cx, cy], radius: R - r, start: Math.PI / 2, sweep: -Math.PI / 2 },
          { kind: 'arc', center: [cx + R, cy], radius: r, start: Math.PI, sweep: Math.PI },
        );
      }
      bridge.addProfileSketch(segs, getActiveFaceOrTop(getActivePartId()));
      bridge.showToast('Slot sketch created — use Push/Pull (P) to extrude or cut');
    };
  });
}

// ---- 2A. ELLIPSE ----
function openEllipseHud() {
  bridge.setHint('Ellipse: Enter major/minor radii and place an extrudable 2D ellipse.');
  showHud('Ellipse', `
    <div class="hud-row"><label class="hud-label">Radius X</label><input id="v-el-rx" class="v-in" value="35mm"/></div>
    <div class="hud-row"><label class="hud-label">Radius Y</label><input id="v-el-ry" class="v-in" value="20mm"/></div>
    <div class="hud-row"><label class="hud-label">Center X,Y</label><input id="v-el-xy" class="v-in" value="50, 30"/></div>
    <button id="v-el-go" class="tb-btn primary full-btn">Create Ellipse Sketch</button>
  `, () => {
    document.getElementById('v-el-go').onclick = () => {
      const rx = bridge.parseLenMm(document.getElementById('v-el-rx').value) || 35;
      const ry = bridge.parseLenMm(document.getElementById('v-el-ry').value) || 20;
      const [cx, cy] = document.getElementById('v-el-xy').value.split(',').map(v => bridge.parseLenMm(v) || 0);
      const k = 0.5522847498307936;
      const kx = rx * k, ky = ry * k;
      const segs = [
        { kind: 'cubic', p0: [cx + rx, cy], p1: [cx + rx, cy + ky], p2: [cx + kx, cy + ry], p3: [cx, cy + ry] },
        { kind: 'cubic', p0: [cx, cy + ry], p1: [cx - kx, cy + ry], p2: [cx - rx, cy + ky], p3: [cx - rx, cy] },
        { kind: 'cubic', p0: [cx - rx, cy], p1: [cx - rx, cy - ky], p2: [cx - kx, cy - ry], p3: [cx, cy - ry] },
        { kind: 'cubic', p0: [cx, cy - ry], p1: [cx + kx, cy - ry], p2: [cx + rx, cy - ky], p3: [cx + rx, cy] },
      ];
      bridge.addProfileSketch(segs, getActiveFaceOrTop(getActivePartId()));
      bridge.showToast('Ellipse sketch created — Push/Pull (P) to extrude');
    };
  });
}

// ---- 2B. ROUNDED RECTANGLE ----
function openRoundedRectHud() {
  bridge.setHint('Rounded Rectangle: Enter width, height, and corner radius.');
  showHud('Rounded Rectangle', `
    <div class="hud-row"><label class="hud-label">Width</label><input id="v-rr-w" class="v-in" value="80mm"/></div>
    <div class="hud-row"><label class="hud-label">Height</label><input id="v-rr-h" class="v-in" value="50mm"/></div>
    <div class="hud-row"><label class="hud-label">Corner R</label><input id="v-rr-r" class="v-in" value="10mm"/></div>
    <div class="hud-row"><label class="hud-label">Center X,Y</label><input id="v-rr-xy" class="v-in" value="50, 30"/></div>
    <button id="v-rr-go" class="tb-btn primary full-btn">Create Rounded Rect</button>
  `, () => {
    document.getElementById('v-rr-go').onclick = () => {
      const w = bridge.parseLenMm(document.getElementById('v-rr-w').value) || 80;
      const h = bridge.parseLenMm(document.getElementById('v-rr-h').value) || 50;
      const r = Math.min(bridge.parseLenMm(document.getElementById('v-rr-r').value) || 10, w * 0.45, h * 0.45);
      const [cx, cy] = document.getElementById('v-rr-xy').value.split(',').map(v => bridge.parseLenMm(v) || 0);
      const x0 = cx - w / 2, x1 = cx + w / 2, y0 = cy - h / 2, y1 = cy + h / 2;
      const segs = [
        { kind: 'line', a: [x0 + r, y0], b: [x1 - r, y0] },
        { kind: 'arc', center: [x1 - r, y0 + r], radius: r, start: -Math.PI / 2, sweep: Math.PI / 2 },
        { kind: 'line', a: [x1, y0 + r], b: [x1, y1 - r] },
        { kind: 'arc', center: [x1 - r, y1 - r], radius: r, start: 0, sweep: Math.PI / 2 },
        { kind: 'line', a: [x1 - r, y1], b: [x0 + r, y1] },
        { kind: 'arc', center: [x0 + r, y1 - r], radius: r, start: Math.PI / 2, sweep: Math.PI / 2 },
        { kind: 'line', a: [x0, y1 - r], b: [x0, y0 + r] },
        { kind: 'arc', center: [x0 + r, y0 + r], radius: r, start: Math.PI, sweep: Math.PI / 2 },
      ];
      bridge.addProfileSketch(segs, getActiveFaceOrTop(getActivePartId()));
      bridge.showToast('Rounded Rectangle created — Push/Pull (P) to extrude');
    };
  });
}

// ---- 3. CONSTRUCTION TOGGLE ----
function runConstructionToggle() {
  const sk = getLatestSketch();
  if (!sk) {
    bridge.showToast('Draw a sketch first to toggle Construction mode', true);
    bridge.setTool('select');
    return;
  }
  sk.isConstruction = !sk.isConstruction;
  bridge.refreshSketches();
  bridge.showToast(sk.isConstruction ? 'Sketch set to Construction (dashed guide)' : 'Sketch set to Normal (extrudable)');
  bridge.setTool('select');
}

// ---- 4. SKETCH FILLET / CHAMFER 2D ----
function openSketchFilletHud() {
  bridge.setHint('Corner Fillet / Chamfer: Round or bevel corners of the active sketch profile.');
  showHud('Corner Fillet / Chamfer', `
    <div class="hud-row"><label class="hud-label">Mode</label>
      <select id="v-sf-mode" class="v-in"><option value="fillet">Fillet (Round)</option><option value="chamfer">Chamfer (Bevel)</option></select>
    </div>
    <div class="hud-row"><label class="hud-label">Radius / Dist</label><input id="v-sf-r" class="v-in" value="6mm"/></div>
    <button id="v-sf-go" class="tb-btn primary full-btn">Apply to Active Sketch</button>
  `, () => {
    document.getElementById('v-sf-go').onclick = () => {
      const sk = getLatestSketch();
      if (!sk) { bridge.showToast('Draw a 2D rectangle or polygon first', true); return; }
      const mode = document.getElementById('v-sf-mode').value;
      const r = bridge.parseLenMm(document.getElementById('v-sf-r').value) || 6;
      const pts = bridge.sampleSketchOutlineUV(sk);
      if (!pts || pts.length < 3) { bridge.showToast('Sketch needs at least 3 corners', true); return; }
      const out = [];
      const n = pts.length;
      for (let i = 0; i < n; i++) {
        const prev = pts[(i - 1 + n) % n];
        const curr = pts[i];
        const next = pts[(i + 1) % n];
        const v1 = [prev[0] - curr[0], prev[1] - curr[1]];
        const v2 = [next[0] - curr[0], next[1] - curr[1]];
        const l1 = Math.hypot(v1[0], v1[1]), l2 = Math.hypot(v2[0], v2[1]);
        const d = Math.min(r, l1 * 0.4, l2 * 0.4);
        if (d < 0.05) { out.push(curr); continue; }
        const p1 = [curr[0] + (v1[0] / l1) * d, curr[1] + (v1[1] / l1) * d];
        const p2 = [curr[0] + (v2[0] / l2) * d, curr[1] + (v2[1] / l2) * d];
        if (mode === 'chamfer') {
          out.push(p1, p2);
        } else {
          for (let k = 0; k <= 5; k++) {
            const t = k / 5;
            const u = 1 - t;
            out.push([
              u * u * p1[0] + 2 * u * t * curr[0] + t * t * p2[0],
              u * u * p1[1] + 2 * u * t * curr[1] + t * t * p2[1],
            ]);
          }
        }
      }
      sk.kind = 'polygon';
      sk.points = out;
      bridge.refreshSketches();
      bridge.showToast(`Applied 2D ${mode} (${bridge.fmtLen(r)})`);
    };
  });
}

// ---- 5. MIRROR 2D ----
function openMirror2DHud() {
  bridge.setHint('Mirror Profile: Mirror the active sketch profile across U (X) or V (Y) axis.');
  showHud('Mirror Profile', `
    <div class="hud-row"><label class="hud-label">Axis</label>
      <select id="v-m2-ax" class="v-in"><option value="u">Mirror across V axis (Flip U)</option><option value="v">Mirror across U axis (Flip V)</option></select>
    </div>
    <div class="hud-row"><label class="hud-label">Offset</label><input id="v-m2-off" class="v-in" value="0mm"/></div>
    <label class="check-label"><input id="v-m2-keep" type="checkbox" checked/> Keep Original</label>
    <button id="v-m2-go" class="tb-btn primary full-btn">Mirror Sketch</button>
  `, () => {
    document.getElementById('v-m2-go').onclick = () => {
      const sk = getLatestSketch();
      if (!sk) { bridge.showToast('Draw a 2D sketch first', true); return; }
      const ax = document.getElementById('v-m2-ax').value;
      const off = bridge.parseLenMm(document.getElementById('v-m2-off').value) || 0;
      const keep = document.getElementById('v-m2-keep').checked;
      const pts = bridge.sampleSketchOutlineUV(sk);
      const mirrored = pts.map(([u, v]) => ax === 'u' ? [2 * off - u, v] : [u, 2 * off - v]).reverse();
      if (keep) {
        bridge.addPolygonSketch(mirrored, {
          partId: sk.targetPartId,
          point: sk.planeOrigin,
          normal: sk.normal,
          uAxis: sk.uAxis,
          vAxis: sk.vAxis,
        });
      } else {
        sk.kind = 'polygon';
        sk.points = mirrored;
        bridge.refreshSketches();
      }
      bridge.showToast('Mirrored 2D sketch');
    };
  });
}

// ---- 6. SKETCH PATTERN (Linear / Circular) ----
function patternSourceSketch() {
  // CC-224: pattern the profile the user selected (e.g. a notch drawn inside a larger profile),
  // not merely the most recently created sketch (which is often the healed host outline).
  try {
    const ids = new Set();
    const ss = bridge.getSelectedSketch ? bridge.getSelectedSketch() : null;
    if (ss && ss.id) ids.add(ss.id);
    const sel = window.ChipCADSketchSelect && window.ChipCADSketchSelect.getSelection ? window.ChipCADSketchSelect.getSelection() : [];
    for (const q of sel) if (q && q.id) ids.add(q.id);
    const list = (bridge.getDrawnSketches() || []).filter(k => k && k.closed && ids.has(k.id));
    if (list.length) {
      let best = list[0], bestA = Infinity;
      for (const k of list) {
        const pts = bridge.sampleSketchOutlineUV(k) || [];
        let a = 0;
        for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; }
        a = Math.abs(a) * 0.5;
        if (a < bestA) { bestA = a; best = k; }
      }
      return best;
    }
  } catch (_) {}
  return getLatestSketch();
}

function patternUnitSuffix() {
  try { return bridge.getUnits && bridge.getUnits() === 'in' ? 'in' : 'mm'; } catch (_) { return 'mm'; }
}

function openSketchPatternHud() {
  bridge.setHint('Profile Pattern: Select a sketch profile, then create a linear or circular array of it.');
  const us = patternUnitSuffix();
  const defSp = us === 'in' ? '1in' : '30mm';
  showHud('Profile Pattern', [
    '<div class="hud-row"><label class="hud-label">Mode</label>',
    '<select id="v-sp-mode" class="v-in"><option value="linear">Linear Grid</option><option value="circular">Circular Array</option></select>',
    '</div>',
    '<div class="hud-row"><label class="hud-label">Direction U</label>',
    '<select id="v-sp-dir" class="v-in"><option value="pos">Positive (+U)</option><option value="neg">Negative (-U)</option><option value="both">Both sides</option></select>',
    '</div>',
    '<div class="hud-row"><label class="hud-label">Count U / N (incl. original)</label><input id="v-sp-cx" type="text" inputmode="decimal" class="v-in" value="3"/></div>',
    '<div class="hud-row"><label class="hud-label">Spacing U</label><input id="v-sp-sx" class="v-in" value="' + defSp + '"/></div>',
    '<div class="hud-row"><label class="hud-label">Count V</label><input id="v-sp-cy" type="text" inputmode="decimal" class="v-in" value="1"/></div>',
    '<div class="hud-row"><label class="hud-label">Spacing V</label><input id="v-sp-sy" class="v-in" value="' + defSp + '"/></div>',
    '<button id="v-sp-go" class="tb-btn primary full-btn">Generate Pattern</button>'
  ].join('\n'), () => {
    document.getElementById('v-sp-go').onclick = () => {
      const sk = patternSourceSketch();
      if (!sk) { bridge.showToast('Draw a 2D sketch first', true); return; }
      const mode = document.getElementById('v-sp-mode').value;
      const dir = (document.getElementById('v-sp-dir') || {}).value || 'pos';
      const cx = Math.max(1, Math.round(parseHudNumber('v-sp-cx', 3)));
      const cy = Math.max(1, Math.round(parseHudNumber('v-sp-cy', 1)));
      const sx = bridge.parseLenMm(document.getElementById('v-sp-sx').value) || 30;
      const sy = bridge.parseLenMm(document.getElementById('v-sp-sy').value) || 30;
      const pts = bridge.sampleSketchOutlineUV(sk);
      const ctx = { partId: sk.targetPartId, point: sk.planeOrigin, normal: sk.normal, uAxis: sk.uAxis, vAxis: sk.vAxis };
      let added = 0;
      if (mode === 'linear') {
        let ixs = [];
        if (dir === 'both') {
          const each = Math.floor((cx - 1) / 2);
          for (let i = -each; i <= each; i++) ixs.push(i);
        } else if (dir === 'neg') {
          for (let i = 0; i > -cx; i--) ixs.push(i);
        } else {
          for (let i = 0; i < cx; i++) ixs.push(i);
        }
        for (const ix of ixs) {
          for (let iy = 0; iy < cy; iy++) {
            if (ix === 0 && iy === 0) continue;
            bridge.addPolygonSketch(pts.map(([u, v]) => [u + ix * sx, v + iy * sy]), ctx, { deferHeal: true });
            added++;
          }
        }
        if (bridge.healSketches) bridge.healSketches();
      } else {
        for (let i = 1; i < cx; i++) {
          const ang = (i / cx) * Math.PI * 2;
          const c = Math.cos(ang), s = Math.sin(ang);
          bridge.addPolygonSketch(pts.map(([u, v]) => [u * c - v * s, u * s + v * c]), ctx);
          added++;
        }
      }
      bridge.showToast('Created ' + added + ' patterned 2D sketches');
    };
  });
}

// ---- 7. SKETCH CONSTRAINTS ----
function openConstraintsHud() {
  bridge.setHint('Constraints: Apply geometric constraints & solve the active sketch.');
  const types = ['Coincident', 'Horizontal', 'Vertical', 'Parallel', 'Perpendicular', 'Equal', 'Midpoint', 'Concentric', 'Tangent', 'Fix'];
  const btns = types.map(t => `<button class="tb-btn chip-btn v-con-btn" data-ctype="${t}">${t}</button>`).join('');
  showHud('Constraints', `
    <div class="sp-chips">${btns}</div>
    <div id="v-con-list" class="v-list"></div>
    <button id="v-con-solve" class="tb-btn primary full-btn">Solve Active Sketch</button>
  `, () => {
    const renderList = () => {
      const el = document.getElementById('v-con-list');
      if (!el) return;
      el.innerHTML = (v014Meta.constraints || []).map((c, idx) =>
        `<div class="v-list-row"><span>${c.type} (sk: ${c.sketchId})</span><button class="mini-x" data-idx="${idx}">×</button></div>`
      ).join('') || '<div class="v-muted">No constraints applied yet.</div>';
      el.querySelectorAll('.mini-x').forEach(b => {
        b.onclick = () => { v014Meta.constraints.splice(Number(b.dataset.idx), 1); saveV014Meta(); renderList(); };
      });
    };
    renderList();
    v014Hud.querySelectorAll('.v-con-btn').forEach(btn => {
      btn.onclick = () => {
        const sk = getLatestSketch();
        if (!sk) { bridge.showToast('Draw a 2D sketch first', true); return; }
        const ctype = btn.dataset.ctype;
        v014Meta.constraints.push({ type: ctype, sketchId: sk.id || 'active' });
        applyConstraintSolve(sk, ctype);
        saveV014Meta();
        renderList();
        bridge.refreshSketches();
        bridge.showToast(`Applied ${ctype} constraint`);
      };
    });
    document.getElementById('v-con-solve').onclick = () => {
      const sk = getLatestSketch();
      if (!sk) { bridge.showToast('No active sketch', true); return; }
      for (const c of v014Meta.constraints) applyConstraintSolve(sk, c.type);
      bridge.refreshSketches();
      bridge.showToast('Solved sketch constraints');
    };
  });
}

function applyConstraintSolve(sk, ctype) {
  const pts = bridge.sampleSketchOutlineUV(sk);
  if (!pts || pts.length < 2) return;
  if (ctype === 'Horizontal') {
    const avgV = (pts[0][1] + pts[1][1]) * 0.5;
    pts[0][1] = avgV; pts[1][1] = avgV;
  } else if (ctype === 'Vertical') {
    const avgU = (pts[0][0] + pts[1][0]) * 0.5;
    pts[0][0] = avgU; pts[1][0] = avgU;
  } else if (ctype === 'Equal' && pts.length === 4) {
    const w = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]);
    const h = Math.hypot(pts[2][0] - pts[1][0], pts[2][1] - pts[1][1]);
    const side = (w + h) * 0.5;
    pts[1] = [pts[0][0] + side, pts[0][1]];
    pts[2] = [pts[0][0] + side, pts[0][1] + side];
    pts[3] = [pts[0][0], pts[0][1] + side];
  } else if (ctype === 'Perpendicular' && pts.length >= 3) {
    const dx = pts[1][0] - pts[0][0], dy = pts[1][1] - pts[0][1];
    const l = Math.hypot(dx, dy) || 1;
    const l2 = Math.hypot(pts[2][0] - pts[1][0], pts[2][1] - pts[1][1]) || l;
    pts[2] = [pts[1][0] - (dy / l) * l2, pts[1][1] + (dx / l) * l2];
  } else if (ctype === 'Concentric' && sk.kind === 'circle') {
    sk.u0 = 0; sk.v0 = 0;
    return;
  }
  sk.kind = 'polygon';
  sk.points = pts;
}

// ---- 8. PROJECT / INTERSECT ----
function openProjectIntersectHud() {
  bridge.setHint('Project Edge: Click any part face to project its outline onto the active sketch plane.');
  showHud('Project Edge', `
    <div class="v-muted">Click any 3D face in the viewport, or project the selected part's top footprint directly.</div>
    <div class="hud-row"><label class="hud-label">Part</label><select id="v-proj-part" class="v-in">${partOptionsHtml(getActivePartId())}</select></div>
    <button id="v-proj-go" class="tb-btn primary full-btn">Project Footprint to Sketch</button>
  `, () => {
    document.getElementById('v-proj-go').onclick = () => {
      const pid = document.getElementById('v-proj-part').value;
      const part = bridge.getState()?.parts?.find(p => p.id === pid);
      if (!part) return;
      const [x0, y0] = part.bbox_min;
      const [x1, y1, z1] = part.bbox_max;
      bridge.addPolygonSketch(
        [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
        { partId: pid, point: [0, 0, z1], normal: [0, 0, 1], uAxis: [1, 0, 0], vAxis: [0, 1, 0] }
      );
      bridge.showToast(`Projected ${part.name} outline to sketch`);
    };
  });
}

// ---- 9. REVOLVE ----
function openRevolveHud() {
  bridge.setHint('Revolve: Revolve the active 2D sketch (or demo profile) around an axis.');
  showHud('Revolve (3D)', `
    <div class="hud-row"><label class="hud-label">Angle (°)</label><input id="v-rev-ang" type="text" inputmode="decimal" class="v-in" value="360" min="1" max="360"/></div>
    <div class="hud-row"><label class="hud-label">Axis</label>
      <select id="v-rev-ax" class="v-in"><option value="v">V Axis (Vertical)</option><option value="u">U Axis (Horizontal)</option></select>
    </div>
    <div class="hud-row"><label class="hud-label">Axis Offset</label><input id="v-rev-off" class="v-in" value="0mm"/></div>
    <button id="v-rev-go" class="tb-btn primary full-btn">Revolve Active Sketch</button>
    <button id="v-rev-demo" class="tb-btn chip-btn full-btn">Quick Turned Ring</button>
  `, () => {
    const runRevolve = async (useDemo) => {
      const ang = parseHudNumber('v-rev-ang', 360);
      const ax = document.getElementById('v-rev-ax').value;
      const off = bridge.parseLenMm(document.getElementById('v-rev-off').value) || 0;
      let body;
      const sk = !useDemo ? getLatestSketch() : null;
      if (sk) {
        body = {
          shape: buildSketchShapeDto(sk),
          plane_origin: sk.planeOrigin, u_axis: sk.uAxis, v_axis: sk.vAxis, normal: sk.normal,
          axis_origin: ax === 'v' ? [off, 0] : [0, off],
          axis_dir: ax === 'v' ? [0, 1] : [1, 0],
          angle_deg: ang,
        };
      } else {
        body = {
          shape: { kind: 'rect', u_min: 15, u_max: 30, v_min: 0, v_max: 25 },
          plane_origin: [0, 0, 0], u_axis: [1, 0, 0], v_axis: [0, 0, 1], normal: [0, 1, 0],
          axis_origin: [0, 0], axis_dir: [0, 1], angle_deg: ang,
        };
      }
      const res = await bridge.apiCall('/api/sketch/revolve', { method: 'POST', body });
      if (res) bridge.showToast(`Revolved ${ang}° solid`);
    };
    document.getElementById('v-rev-go').onclick = () => runRevolve(false);
    document.getElementById('v-rev-demo').onclick = () => runRevolve(true);
  });
}

// ---- 10. LOFT ----
function openLoftHud() {
  bridge.setHint('Loft: Add 2+ sketch profiles at different heights and blend smoothly.');
  showHud('Loft (3D)', `
    <div class="v-muted">Queue 2+ sketches (or generate a smooth transition loft).</div>
    <div id="v-loft-list" class="v-list"></div>
    <div class="hud-row">
      <button id="v-loft-add" class="tb-btn chip-btn" style="flex:1">+ Add Active Sketch</button>
      <button id="v-loft-clr" class="tb-btn chip-btn">Clear</button>
    </div>
    <button id="v-loft-go" class="tb-btn primary full-btn">Loft Queued Sections</button>
    <button id="v-loft-demo" class="tb-btn chip-btn full-btn">Quick Square-to-Circle Loft</button>
  `, () => {
    const renderQ = () => {
      const el = document.getElementById('v-loft-list');
      if (el) el.innerHTML = loftQueue.map((s, i) => `<div class="v-list-row"><span>Section ${i + 1} (${s.shape.kind})</span></div>`).join('') || '<div class="v-muted">0 sections queued</div>';
    };
    renderQ();
    document.getElementById('v-loft-add').onclick = () => {
      const sk = getLatestSketch();
      if (!sk) { bridge.showToast('Draw a 2D sketch first', true); return; }
      loftQueue.push({
        shape: buildSketchShapeDto(sk),
        plane_origin: sk.planeOrigin, u_axis: sk.uAxis, v_axis: sk.vAxis, normal: sk.normal,
      });
      renderQ();
    };
    document.getElementById('v-loft-clr').onclick = () => { loftQueue = []; renderQ(); };
    document.getElementById('v-loft-go').onclick = async () => {
      if (loftQueue.length < 2) { bridge.showToast('Add at least 2 sketch profiles to Loft', true); return; }
      const res = await bridge.apiCall('/api/sketch/loft', { method: 'POST', body: { sections: loftQueue } });
      if (res) { loftQueue = []; renderQ(); bridge.showToast('Loft solid created'); }
    };
    document.getElementById('v-loft-demo').onclick = async () => {
      const sections = [
        { shape: { kind: 'rect', u_min: -25, u_max: 25, v_min: -25, v_max: 25 }, plane_origin: [0, 0, 0], u_axis: [1, 0, 0], v_axis: [0, 1, 0], normal: [0, 0, 1] },
        { shape: { kind: 'circle', u: 0, v: 0, radius: 14 }, plane_origin: [0, 0, 50], u_axis: [1, 0, 0], v_axis: [0, 1, 0], normal: [0, 0, 1] },
      ];
      const res = await bridge.apiCall('/api/sketch/loft', { method: 'POST', body: { sections } });
      if (res) bridge.showToast('Square-to-Circle Loft created');
    };
  });
}

// ---- 11. SHELL / THICKEN (Live 3D Preview + Wheel Thickness Control) ----
function defaultShellThicknessMm() {
  return bridge?.getUnits?.() === 'in' ? 0.125 * 25.4 : 3;
}

function fmtShellThickness(mm) {
  if (!Number.isFinite(mm)) mm = defaultShellThicknessMm();
  if (bridge?.getUnits?.() === 'in') {
    const inches = Number((mm / 25.4).toFixed(4));
    return `${inches}"`;
  }
  return `${Number(mm.toFixed(2))} mm`;
}

function maxSafeShellThicknessMm(part) {
  if (!part?.bbox_min || !part?.bbox_max) return 50;
  const dx = Math.abs(part.bbox_max[0] - part.bbox_min[0]);
  const dy = Math.abs(part.bbox_max[1] - part.bbox_min[1]);
  const dz = Math.abs(part.bbox_max[2] - part.bbox_min[2]);
  const minDim = Math.min(dx, dy, dz);
  return Math.max(0.5, minDim * 0.45);
}

function clearShellPreviewMeshOnly() {
  if (!shellPreviewGroup) return;
  while (shellPreviewGroup.children.length) {
    const ch = shellPreviewGroup.children.pop();
    ch.traverse?.(obj => {
      obj.geometry?.dispose?.();
      if (Array.isArray(obj.material)) obj.material.forEach(m => m?.dispose?.());
      else obj.material?.dispose?.();
    });
  }
}

function restoreHiddenShellPart(partId) {
  if (!partId || !bridge?.getPartMeshEntry) return;
  const entry = bridge.getPartMeshEntry(partId);
  if (!entry) return;
  if (entry.mesh) entry.mesh.visible = true;
  if (entry.edges) entry.edges.visible = bridge.getPrefs?.()?.showEdges !== false;
}

function clearShellPreview() {
  clearShellPreviewMeshOnly();
  if (shellState) {
    if (shellState.hiddenPartId) restoreHiddenShellPart(shellState.hiddenPartId);
    if (shellState.wheelHandler) window.removeEventListener('wheel', shellState.wheelHandler, true);
    if (shellState.keyHandler) window.removeEventListener('keydown', shellState.keyHandler, true);
    if (shellState.ptrDownHandler) window.removeEventListener('pointerdown', shellState.ptrDownHandler, true);
    if (shellState.ptrMoveHandler) window.removeEventListener('pointermove', shellState.ptrMoveHandler, true);
    if (shellState.ptrUpHandler) window.removeEventListener('pointerup', shellState.ptrUpHandler, true);
    if (shellState.ptrCancelHandler) window.removeEventListener('pointercancel', shellState.ptrCancelHandler, true);
    shellState = null;
  }
}

function isAxisAlignedBoxPart(part) {
  if (!part?.faces || part.faces.length !== 6) return false;
  for (const f of part.faces) {
    const n = f.normal;
    if (!n) return false;
    const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
    const isAxis = (ax > 0.99 && ay < 0.02 && az < 0.02) ||
                   (ay > 0.99 && ax < 0.02 && az < 0.02) ||
                   (az > 0.99 && ax < 0.02 && ay < 0.02);
    if (!isAxis) return false;
  }
  return true;
}

function shellFaceSideKey(n) {
  if (!n) return null;
  if (n[2] > 0.9) return '+z';
  if (n[2] < -0.9) return '-z';
  if (n[1] > 0.9) return '+y';
  if (n[1] < -0.9) return '-y';
  if (n[0] > 0.9) return '+x';
  if (n[0] < -0.9) return '-x';
  return null;
}

function shellOpenFaces() {
  return (shellState && Array.isArray(shellState.openFaces)) ? shellState.openFaces : [];
}

function buildBoxShellPreview(THREE, part, openFaces, t, tooThick) {
  const min = part.bbox_min;
  const max = part.bbox_max;
  const open = new Set();
  for (const f of openFaces) {
    const k = shellFaceSideKey(f?.normal);
    if (k) open.add(k);
  }

  let ix0 = open.has('-x') ? min[0] : min[0] + t, ix1 = open.has('+x') ? max[0] : max[0] - t;
  let iy0 = open.has('-y') ? min[1] : min[1] + t, iy1 = open.has('+y') ? max[1] : max[1] - t;
  let iz0 = open.has('-z') ? min[2] : min[2] + t, iz1 = open.has('+z') ? max[2] : max[2] - t;

  const pos = [];
  const norm = [];
  const pushQuad = (a, b, c, d, nx, ny, nz) => {
    pos.push(...a, ...b, ...c, ...a, ...c, ...d);
    for (let i = 0; i < 6; i++) norm.push(nx, ny, nz);
  };

  // Inner cavity walls with inward-pointing normals (visible from inside cavity)
  if (!open.has('-z')) pushQuad([ix0, iy0, iz0], [ix1, iy0, iz0], [ix1, iy1, iz0], [ix0, iy1, iz0], 0, 0, 1);
  if (!open.has('+z')) pushQuad([ix0, iy1, iz1], [ix1, iy1, iz1], [ix1, iy0, iz1], [ix0, iy0, iz1], 0, 0, -1);
  if (!open.has('-y')) pushQuad([ix0, iy0, iz1], [ix1, iy0, iz1], [ix1, iy0, iz0], [ix0, iy0, iz0], 0, 1, 0);
  if (!open.has('+y')) pushQuad([ix1, iy1, iz1], [ix0, iy1, iz1], [ix0, iy1, iz0], [ix1, iy1, iz0], 0, -1, 0);
  if (!open.has('-x')) pushQuad([ix0, iy1, iz1], [ix0, iy0, iz1], [ix0, iy0, iz0], [ix0, iy1, iz0], 1, 0, 0);
  if (!open.has('+x')) pushQuad([ix1, iy0, iz1], [ix1, iy1, iz1], [ix1, iy1, iz0], [ix1, iy0, iz0], -1, 0, 0);

  const innerGeom = new THREE.BufferGeometry();
  innerGeom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  innerGeom.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  const baseColor = new THREE.Color(part.color || '#60a5fa');
  const innerColor = tooThick ? new THREE.Color('#ef4444') : baseColor.clone().multiplyScalar(0.76);
  const innerMat = new THREE.MeshStandardMaterial({
    color: innerColor,
    roughness: 0.65,
    metalness: 0.05,
    side: THREE.DoubleSide,
  });
  if (pos.length) shellPreviewGroup.add(new THREE.Mesh(innerGeom, innerMat));

  // Inner cavity crisp edge lines (skip edges lying on an open side)
  const ePts = [];
  const seg = (a, b, sideA, sideB) => { if (open.has(sideA) || open.has(sideB)) return; ePts.push(...a, ...b); };
  // bottom ring (z = iz0)
  seg([ix0, iy0, iz0], [ix1, iy0, iz0], '-z', '-y'); seg([ix1, iy0, iz0], [ix1, iy1, iz0], '-z', '+x');
  seg([ix1, iy1, iz0], [ix0, iy1, iz0], '-z', '+y'); seg([ix0, iy1, iz0], [ix0, iy0, iz0], '-z', '-x');
  // top ring (z = iz1)
  seg([ix0, iy0, iz1], [ix1, iy0, iz1], '+z', '-y'); seg([ix1, iy0, iz1], [ix1, iy1, iz1], '+z', '+x');
  seg([ix1, iy1, iz1], [ix0, iy1, iz1], '+z', '+y'); seg([ix0, iy1, iz1], [ix0, iy0, iz1], '+z', '-x');
  // verticals
  seg([ix0, iy0, iz0], [ix0, iy0, iz1], '-x', '-y'); seg([ix1, iy0, iz0], [ix1, iy0, iz1], '+x', '-y');
  seg([ix1, iy1, iz0], [ix1, iy1, iz1], '+x', '+y'); seg([ix0, iy1, iz0], [ix0, iy1, iz1], '-x', '+y');
  if (ePts.length) {
    const ieGeom = new THREE.BufferGeometry();
    ieGeom.setAttribute('position', new THREE.Float32BufferAttribute(ePts, 3));
    shellPreviewGroup.add(new THREE.LineSegments(ieGeom, new THREE.LineBasicMaterial({
      color: tooThick ? 0xdc2626 : 0x0f172a,
      transparent: true,
      opacity: 0.72,
    })));
  }

  // Rim strips on every open face (outer perimeter -> inner cavity opening).
  // A strip on the edge shared with another open face is skipped (that edge is open through).
  const rPos = [];
  const rNorm = [];
  const pushRimQuad = (a, b, c, d, nx, ny, nz) => {
    rPos.push(...a, ...b, ...c, ...a, ...c, ...d);
    for (let i = 0; i < 6; i++) rNorm.push(nx, ny, nz);
  };
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  for (const openSide of open) {
    if (openSide === '+z' || openSide === '-z') {
      const z = openSide === '+z' ? z1 : z0;
      const nz = openSide === '+z' ? 1 : -1;
      const q = (a, b, c, d) => openSide === '+z' ? pushRimQuad(a, b, c, d, 0, 0, nz) : pushRimQuad(a, d, c, b, 0, 0, nz);
      if (!open.has('-y')) q([x0, y0, z], [x1, y0, z], [ix1, iy0, z], [ix0, iy0, z]);
      if (!open.has('+x')) q([x1, y0, z], [x1, y1, z], [ix1, iy1, z], [ix1, iy0, z]);
      if (!open.has('+y')) q([x1, y1, z], [x0, y1, z], [ix0, iy1, z], [ix1, iy1, z]);
      if (!open.has('-x')) q([x0, y1, z], [x0, y0, z], [ix0, iy0, z], [ix0, iy1, z]);
    } else if (openSide === '+y' || openSide === '-y') {
      const y = openSide === '+y' ? y1 : y0;
      const ny = openSide === '+y' ? 1 : -1;
      const q = (a, b, c, d) => openSide === '+y' ? pushRimQuad(a, d, c, b, 0, ny, 0) : pushRimQuad(a, b, c, d, 0, ny, 0);
      if (!open.has('-z')) q([x0, y, z0], [x1, y, z0], [ix1, y, iz0], [ix0, y, iz0]);
      if (!open.has('+x')) q([x1, y, z0], [x1, y, z1], [ix1, y, iz1], [ix1, y, iz0]);
      if (!open.has('+z')) q([x1, y, z1], [x0, y, z1], [ix0, y, iz1], [ix1, y, iz1]);
      if (!open.has('-x')) q([x0, y, z1], [x0, y, z0], [ix0, y, iz0], [ix0, y, iz1]);
    } else {
      const x = openSide === '+x' ? x1 : x0;
      const nx = openSide === '+x' ? 1 : -1;
      const q = (a, b, c, d) => openSide === '+x' ? pushRimQuad(a, b, c, d, nx, 0, 0) : pushRimQuad(a, d, c, b, nx, 0, 0);
      if (!open.has('-y')) q([x, y0, z0], [x, y1, z0], [x, iy1, iz0], [x, iy0, iz0]);
      if (!open.has('+z')) q([x, y1, z0], [x, y1, z1], [x, iy1, iz1], [x, iy1, iz0]);
      if (!open.has('+y')) q([x, y1, z1], [x, y0, z1], [x, iy0, iz1], [x, iy1, iz1]);
      if (!open.has('-z')) q([x, y0, z1], [x, y0, z0], [x, iy0, iz0], [x, iy0, iz1]);
    }
  }
  if (rPos.length) {
    const rimGeom = new THREE.BufferGeometry();
    rimGeom.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
    rimGeom.setAttribute('normal', new THREE.Float32BufferAttribute(rNorm, 3));
    const rimMat = new THREE.MeshStandardMaterial({
      color: tooThick ? 0xf87171 : baseColor.clone().lerp(new THREE.Color('#38bdf8'), 0.18),
      roughness: 0.45,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });
    shellPreviewGroup.add(new THREE.Mesh(rimGeom, rimMat));
  }
}

function buildGeneralShellPreview(THREE, part, openFaces, t, tooThick) {
  const m = part.mesh;
  if (!m?.positions || !m?.indices) return;
  const pos = m.positions;
  const idx = m.indices;
  const triFaces = m.tri_faces || [];
  const openIdxSet = new Set(openFaces.map(f => f?.faceIndex).filter(v => v !== null && v !== undefined));
  const openPlanes = openFaces.filter(f => f && f.normal && f.point).map(f => {
    const n = f.normal;
    return { n, d: f.point[0] * n[0] + f.point[1] * n[1] + f.point[2] * n[2] };
  });

  // Smooth vertex normals per unique spatial position so offset stays watertight
  const keyOf = (x, y, z) => `${Math.round(x * 100)},${Math.round(y * 100)},${Math.round(z * 100)}`;
  const vNormAcc = new Map();
  const vCount = pos.length / 3;
  const nArr = m.normals && m.normals.length === pos.length ? m.normals : null;
  for (let i = 0; i < vCount; i++) {
    const k = keyOf(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    let acc = vNormAcc.get(k);
    if (!acc) { acc = [0, 0, 0]; vNormAcc.set(k, acc); }
    if (nArr) {
      acc[0] += nArr[i * 3];
      acc[1] += nArr[i * 3 + 1];
      acc[2] += nArr[i * 3 + 2];
    }
  }
  const innerPos = new Float32Array(pos.length);
  for (let i = 0; i < vCount; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    const k = keyOf(x, y, z);
    const acc = vNormAcc.get(k) || [0, 0, 1];
    let nx = acc[0], ny = acc[1], nz = acc[2];
    for (const pl of openPlanes) {
      const onOpenPlane = Math.abs(x * pl.n[0] + y * pl.n[1] + z * pl.n[2] - pl.d) < 0.35;
      if (onOpenPlane) {
        // Keep vertices on an open face plane flush; offset purely perpendicular to that plane's normal
        const dot = nx * pl.n[0] + ny * pl.n[1] + nz * pl.n[2];
        nx -= dot * pl.n[0];
        ny -= dot * pl.n[1];
        nz -= dot * pl.n[2];
      }
    }
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-6) {
      innerPos[i * 3] = x; innerPos[i * 3 + 1] = y; innerPos[i * 3 + 2] = z;
      continue;
    }
    innerPos[i * 3] = x - (nx / len) * t;
    innerPos[i * 3 + 1] = y - (ny / len) * t;
    innerPos[i * 3 + 2] = z - (nz / len) * t;
  }

  const innerIdx = [];
  const openEdgeCount = new Map();
  const triCount = Math.floor(idx.length / 3);
  for (let ti = 0; ti < triCount; ti++) {
    const a = idx[ti * 3], b = idx[ti * 3 + 1], c = idx[ti * 3 + 2];
    const isOpenTri = openIdxSet.has(triFaces[ti]);
    if (isOpenTri) {
      const pairs = [[a, b], [b, c], [c, a]];
      for (const [u, v] of pairs) {
        const ku = keyOf(pos[u * 3], pos[u * 3 + 1], pos[u * 3 + 2]);
        const kv = keyOf(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
        const ek = ku < kv ? ku + '|' + kv : kv + '|' + ku;
        const rec = openEdgeCount.get(ek);
        if (rec) { rec.count++; rec.faces.add(triFaces[ti]); }
        else openEdgeCount.set(ek, { u, v, count: 1, faces: new Set([triFaces[ti]]) });
      }
      continue;
    }
    // Flip winding for inward-facing cavity wall
    innerIdx.push(a, c, b);
  }

  const innerGeom = new THREE.BufferGeometry();
  innerGeom.setAttribute('position', new THREE.BufferAttribute(innerPos, 3));
  innerGeom.setIndex(innerIdx);
  innerGeom.computeVertexNormals();
  const baseColor = new THREE.Color(part.color || '#60a5fa');
  const innerMat = new THREE.MeshStandardMaterial({
    color: tooThick ? 0xef4444 : baseColor.clone().multiplyScalar(0.76),
    roughness: 0.65,
    metalness: 0.05,
    side: THREE.DoubleSide,
  });
  if (innerIdx.length) shellPreviewGroup.add(new THREE.Mesh(innerGeom, innerMat));

  // Build rim quads around open-face boundary edges (edges shared by two open faces are open through)
  if (openEdgeCount.size) {
    const rPos = [];
    const rimEdgePts = [];
    for (const rec of openEdgeCount.values()) {
      if (rec.count !== 1) continue;
      const { u, v } = rec;
      const ou = [pos[u * 3], pos[u * 3 + 1], pos[u * 3 + 2]];
      const ov = [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
      const iu = [innerPos[u * 3], innerPos[u * 3 + 1], innerPos[u * 3 + 2]];
      const iv = [innerPos[v * 3], innerPos[v * 3 + 1], innerPos[v * 3 + 2]];
      rPos.push(...ou, ...ov, ...iv, ...ou, ...iv, ...iu);
      rimEdgePts.push(...iu, ...iv);
    }
    if (rPos.length) {
      const rimGeom = new THREE.BufferGeometry();
      rimGeom.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
      rimGeom.computeVertexNormals();
      const rimMat = new THREE.MeshStandardMaterial({
        color: tooThick ? 0xf87171 : baseColor.clone().lerp(new THREE.Color('#38bdf8'), 0.18),
        roughness: 0.45,
        metalness: 0.08,
        side: THREE.DoubleSide,
      });
      shellPreviewGroup.add(new THREE.Mesh(rimGeom, rimMat));
    }
    if (rimEdgePts.length) {
      const reGeom = new THREE.BufferGeometry();
      reGeom.setAttribute('position', new THREE.Float32BufferAttribute(rimEdgePts, 3));
      shellPreviewGroup.add(new THREE.LineSegments(reGeom, new THREE.LineBasicMaterial({
        color: tooThick ? 0xdc2626 : 0x0f172a,
        transparent: true,
        opacity: 0.78,
      })));
    }
  }
}

// Highlight every selected open face (orange) on top of the live preview
function addShellOpenFaceHighlights(THREE, part, openFaces) {
  const m = part.mesh;
  if (!m?.positions || !m?.indices || !openFaces.length) return;
  const triFaces = m.tri_faces || [];
  for (const f of openFaces) {
    if (f.faceIndex === null || f.faceIndex === undefined) continue;
    const verts = [];
    const n = f.normal || [0, 0, 1];
    const off = 0.15;
    for (let ti = 0; ti < triFaces.length; ti++) {
      if (triFaces[ti] !== f.faceIndex) continue;
      for (let k = 0; k < 3; k++) {
        const vi = m.indices[ti * 3 + k] * 3;
        verts.push(m.positions[vi] + n[0] * off, m.positions[vi + 1] + n[1] * off, m.positions[vi + 2] + n[2] * off);
      }
    }
    if (!verts.length) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    const mat = new THREE.MeshBasicMaterial({
      color: 0xf97316,
      transparent: true,
      opacity: 0.2,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    const mesh = new THREE.Mesh(g, mat);
    mesh.renderOrder = 5;
    mesh.name = 'v014-shell-open-face';
    shellPreviewGroup.add(mesh);
    const eg = new THREE.EdgesGeometry(g, 20);
    const line = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: 0xea580c, depthTest: false, transparent: true, opacity: 0.95 }));
    line.renderOrder = 6;
    shellPreviewGroup.add(line);
  }
}

function shellFaceLabel(part, f) {
  const n = f?.normal;
  if (n) {
    if (n[2] > 0.9) return 'Top';
    if (n[2] < -0.9) return 'Bottom';
    if (n[1] < -0.9) return 'Front';
    if (n[1] > 0.9) return 'Back';
    if (n[0] > 0.9) return 'Right';
    if (n[0] < -0.9) return 'Left';
  }
  return `Face #${f?.faceIndex ?? '?'}`;
}

function updateShellOpenFacesUi() {
  if (!shellState) return;
  const faces = shellOpenFaces();
  const cnt = document.getElementById('v-sh-open-count');
  if (cnt) cnt.textContent = faces.length === 1 ? '1 face selected' : `${faces.length} faces selected`;
  const chips = document.getElementById('v-sh-open-chips');
  if (chips) {
    const part = bridge?.getState?.()?.parts?.find(p => p.id === shellState.partId);
    chips.innerHTML = faces.map((f, i) => `<span class="v-sh-chip" data-i="${i}" title="Click to deselect this face">${escapeHtml(shellFaceLabel(part, f))} <b>×</b></span>`).join('');
    chips.querySelectorAll('.v-sh-chip').forEach(ch => {
      ch.onclick = () => {
        if (!shellState) return;
        const i = Number(ch.dataset.i);
        shellState.openFaces.splice(i, 1);
        syncShellOpenCompat();
        updateShellOpenFacesUi();
        renderShellPreview();
      };
    });
  }
  const clr = document.getElementById('v-sh-open-clear');
  if (clr) clr.disabled = faces.length === 0;
}

// Keep legacy single-face fields in sync for any older readers
function syncShellOpenCompat() {
  if (!shellState) return;
  const faces = shellOpenFaces();
  shellState.openTop = faces.length > 0;
  shellState.openFace = faces.length ? faces[faces.length - 1] : (shellState.openFace || null);
}

function renderShellPreview() {
  if (!shellState || !shellPreviewGroup || !bridge) return;
  const THREE = bridge.THREE;
  clearShellPreviewMeshOnly();

  const part = bridge.getState()?.parts?.find(p => p.id === shellState.partId);
  if (!part || !part.mesh) return;

  // Hide original solid mesh so the live shelled preview replaces it cleanly
  if (shellState.hiddenPartId && shellState.hiddenPartId !== part.id) {
    restoreHiddenShellPart(shellState.hiddenPartId);
  }
  const origEntry = bridge.getPartMeshEntry?.(part.id);
  if (origEntry) {
    if (origEntry.mesh) origEntry.mesh.visible = false;
    if (origEntry.edges) origEntry.edges.visible = false;
    shellState.hiddenPartId = part.id;
  }

  const maxSafe = maxSafeShellThicknessMm(part);
  const rawT = shellState.thicknessMm;
  const tooThick = !Number.isFinite(rawT) || rawT <= 0.05 || rawT >= maxSafe;
  const warnEl = document.getElementById('v-sh-warn');
  if (warnEl) {
    if (tooThick) {
      warnEl.textContent = rawT <= 0.05
        ? 'Wall thickness must be greater than 0.'
        : `Too thick for this part (max ~${fmtShellThickness(maxSafe * 0.95)})`;
      warnEl.classList.remove('hidden');
    } else {
      warnEl.textContent = '';
      warnEl.classList.add('hidden');
    }
  }

  const t = Math.max(0.2, Math.min(Number.isFinite(rawT) ? rawT : defaultShellThicknessMm(), maxSafe * 0.96));
  const openFaces = shellOpenFaces().filter(f => !f.partId || f.partId === part.id);
  const openIdxSet = new Set(openFaces.map(f => f.faceIndex));
  const anyOpen = openFaces.length > 0;

  // 1. Outer shell mesh (original mesh minus all open face triangles)
  const m = part.mesh;
  const triFaces = m.tri_faces || [];
  const outerIndices = [];
  const triCount = Math.floor(m.indices.length / 3);
  for (let ti = 0; ti < triCount; ti++) {
    if (anyOpen && openIdxSet.has(triFaces[ti])) continue;
    outerIndices.push(m.indices[ti * 3], m.indices[ti * 3 + 1], m.indices[ti * 3 + 2]);
  }
  const outerGeom = new THREE.BufferGeometry();
  outerGeom.setAttribute('position', new THREE.Float32BufferAttribute(m.positions, 3));
  if (m.normals && m.normals.length === m.positions.length) {
    outerGeom.setAttribute('normal', new THREE.Float32BufferAttribute(m.normals, 3));
  } else {
    outerGeom.computeVertexNormals();
  }
  outerGeom.setIndex(outerIndices);

  const outerMat = bridge.makePartMaterial
    ? bridge.makePartMaterial(part)
    : new THREE.MeshStandardMaterial({ color: part.color || '#60a5fa', roughness: 0.45, metalness: 0.08 });
  if (tooThick && outerMat.emissive) outerMat.emissive.setHex(0x7f1d1d);
  if (!anyOpen) {
    outerMat.transparent = true;
    outerMat.opacity = 0.36;
    outerMat.depthWrite = false;
  }
  shellPreviewGroup.add(new THREE.Mesh(outerGeom, outerMat));

  if (m.edges && m.edges.length >= 6 && bridge.getPrefs?.()?.showEdges !== false) {
    const eGeom = new THREE.BufferGeometry();
    eGeom.setAttribute('position', new THREE.Float32BufferAttribute(m.edges, 3));
    shellPreviewGroup.add(new THREE.LineSegments(eGeom, new THREE.LineBasicMaterial({
      color: tooThick ? 0xdc2626 : 0x1e3a8a,
      transparent: true,
      opacity: 0.85,
    })));
  }

  // 2. Inner hollow cavity + open-face rims
  if (isAxisAlignedBoxPart(part)) {
    buildBoxShellPreview(THREE, part, openFaces, t, tooThick);
  } else {
    buildGeneralShellPreview(THREE, part, openFaces, t, tooThick);
  }

  // 3. Orange highlight on every selected open face
  addShellOpenFaceHighlights(THREE, part, openFaces);
  updateShellOpenFacesUi();
}

// Pick a part face under the pointer, including the shell target whose original mesh is hidden during preview
function pickShellFaceAtEvent(e) {
  const THREE = bridge?.THREE;
  const C = window.ChipCAD;
  if (!THREE || !C?.renderer || !C?.camera || !C.getPartMeshes) return null;
  const rect = C.renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
  const rc = new THREE.Raycaster();
  rc.setFromCamera(ndc, C.camera);
  const pm = C.getPartMeshes();
  const meshes = [];
  const owner = new Map();
  for (const [pid, entry] of pm.entries()) {
    if (!entry?.mesh) continue;
      const isShellHidden = shellState && shellState.hiddenPartId === pid;
    if (!entry.mesh.visible && !isShellHidden) continue;
    meshes.push(entry.mesh);
    owner.set(entry.mesh, pid);
  }
  // Raycaster skips invisible objects; briefly include the hidden shell target
  const hid = shellState?.hiddenPartId ? pm.get(shellState.hiddenPartId)?.mesh : null;
  const wasVisible = hid ? hid.visible : true;
  if (hid) hid.visible = true;
  let hits;
  try { hits = rc.intersectObjects(meshes, false); } finally { if (hid) hid.visible = wasVisible; }
  const secClip = window.ChipCADSection && window.ChipCADSection.isClipped;
  const hit = secClip ? hits.find(h => !secClip(h.point)) : hits[0];
  if (!hit || hit.faceIndex == null) return null;
  const pid = owner.get(hit.object) || hit.object.userData?.partId;
  const entry = pm.get(pid);
  if (!entry || !entry.triFaces) return null;
  const faceIndex = entry.triFaces[hit.faceIndex];
  const part = bridge.getState()?.parts?.find(p => p.id === pid);
  const face = part?.faces?.find(f => f.index === faceIndex) || null;
  return {
    partId: pid,
    faceIndex,
    point: face?.centroid ? [...face.centroid] : [hit.point.x, hit.point.y, hit.point.z],
    hitPoint: [hit.point.x, hit.point.y, hit.point.z],
    normal: face?.normal ? [...face.normal] : [0, 0, 1],
  };
}

function shellFaceFromPick(pick) {
  const part = bridge.getState()?.parts?.find(p => p.id === pick.partId);
  const face = part?.faces?.find(f => f.index === pick.faceIndex);
  return {
    partId: pick.partId,
    faceIndex: pick.faceIndex,
    point: face?.centroid ? [...face.centroid] : [...(pick.point || [0, 0, 0])],
    normal: face?.normal ? [...face.normal] : [...(pick.normal || [0, 0, 1])],
  };
}

// Toggle / add a clicked face while the Shell HUD is open. Returns true if handled.
function handleShellFaceClick(pick) {
  if (!shellState || !pick || pick.faceIndex === null || pick.faceIndex === undefined) return false;
  if (!Array.isArray(shellState.openFaces)) shellState.openFaces = [];
  const f = shellFaceFromPick(pick);
  if (pick.partId !== shellState.partId) {
    // Clicked a face on a different part: switch target and start with that face
    if (shellState.hiddenPartId) restoreHiddenShellPart(shellState.hiddenPartId);
    shellState.hiddenPartId = null;
    shellState.partId = pick.partId;
    shellState.openFaces = [f];
    const partEl = document.getElementById('v-sh-part');
    if (partEl) partEl.value = pick.partId;
  } else {
    const idx = shellState.openFaces.findIndex(x => x.faceIndex === f.faceIndex);
    if (idx >= 0) shellState.openFaces.splice(idx, 1);
    else shellState.openFaces.push(f);
  }
  syncShellOpenCompat();
  updateShellOpenFacesUi();
  renderShellPreview();
  const n = shellState.openFaces.length;
  bridge.setHint(`Shell: ${n === 1 ? '1 open face' : n + ' open faces'} — Click faces to add/remove · Wheel adjusts wall · Click empty space to apply · Esc cancels`);
  return true;
}

function openShellHud() {
  clearShellPreview();
  const selFace = bridge.getSelectedFace?.();
  const selPartId = bridge.getSelectedPartId?.();
  const parts = bridge.getState()?.parts || [];
  const hasPreselected = !!(selFace?.partId || selPartId);
  const targetPartId = selFace?.partId || selPartId || parts[0]?.id || null;
  const targetPart = parts.find(p => p.id === targetPartId) || null;

  if (!targetPart) {
    bridge.setHint('Shell: Create or select a solid part first.');
    showHud('Shell / Thicken', '<div style="font-size:12px;opacity:0.8">Create or click a part first to shell it.</div>');
    return;
  }

  // Seed open faces: the pre-selected face if there is one, otherwise the last picked / top face (previous default)
  let seed = null;
  if (selFace && selFace.partId === targetPart.id && selFace.face) {
    seed = shellFaceFromPick({
      partId: selFace.partId,
      faceIndex: selFace.faceIndex,
      point: selFace.face?.centroid || bridge.getLastFacePick()?.point,
      normal: selFace.face?.normal || [0, 0, 1],
    });
  } else {
    const d = getActiveFaceOrTop(targetPart.id);
    if (d) seed = shellFaceFromPick(d);
  }
  const initOpenFaces = seed ? [seed] : [];

  const maxSafe = maxSafeShellThicknessMm(targetPart);
  const initMm = Math.min(defaultShellThicknessMm(), maxSafe * 0.8);
  const title = hasPreselected ? `Shell — ${escapeHtml(targetPart.name)}` : 'Shell / Thicken';
  const partRowHtml = hasPreselected
    ? `<input type="hidden" id="v-sh-part" value="${escapeHtml(targetPart.id)}"/>`
    : `<div class="hud-row"><label class="hud-label">Part</label><select id="v-sh-part" class="v-in">${partOptionsHtml(targetPart.id)}</select></div>`;

  bridge.setHint(`Shell (${targetPart.name}): Click faces to add/remove open faces · Wheel adjusts wall · Click empty space to apply · Esc cancels`);
  showHud(title, `
    ${partRowHtml}
    <div class="hud-row"><label class="hud-label">Wall Thick</label><input id="v-sh-t" class="v-in" value="${escapeHtml(fmtShellThickness(initMm))}"/></div>
    <div id="v-sh-warn" class="hud-warn hidden" style="color:#dc2626;font-size:11.5px;margin:2px 0 6px;line-height:1.3"></div>
    <div class="hud-row v-sh-open-row"><label class="hud-label">Open Faces</label><span id="v-sh-open-count" class="v-sh-open-count">0 faces selected</span><button id="v-sh-open-clear" class="hud-btn v-sh-open-clear" type="button" title="Clear all open faces (closed hollow shell)">Clear</button></div>
    <div id="v-sh-open-chips" class="v-sh-open-chips"></div>
    <div class="v-sh-open-hint">Click faces to remove (0 = closed hollow shell)</div>
    <div style="font-size:11px;opacity:0.72;margin:4px 0 8px">Wheel adjusts · Click empty space to apply · Esc cancels</div>
    <div style="display:flex;gap:6px">
      <button id="v-sh-cancel" class="hud-btn" style="flex:1">Cancel</button>
      <button id="v-sh-go" class="hud-btn primary" style="flex:2">Apply Shell</button>
    </div>
  `, () => {
    const tInput = document.getElementById('v-sh-t');
    const partEl = document.getElementById('v-sh-part');

    let shellCommitting = false;
    const commitShell = async () => {
      if (!shellState || shellCommitting) return false;
      const pid = shellState.partId;
      const t = shellState.thicknessMm;
      if (!Number.isFinite(t) || t <= 0.05) {
        bridge.showToast('Wall thickness must be greater than 0', true);
        return false;
      }
      shellCommitting = true;
      try {
        const faces = shellOpenFaces().filter(f => !f.partId || f.partId === pid);
        const pts = faces.map(f => f.point);
        const res = await bridge.apiCall(`/api/parts/${pid}/shell`, {
          method: 'POST',
          body: { open_face_points: pts, thickness: t },
        });
        if (res) {
          clearShellPreview();
          hideHud();
          bridge.setTool('select');
          bridge.showToast(pts.length
            ? `Shelled part to ${fmtShellThickness(t)} wall (${pts.length} open ${pts.length === 1 ? 'face' : 'faces'})`
            : `Shelled part to ${fmtShellThickness(t)} wall (closed hollow)`);
          return true;
        }
        return false;
      } finally {
        shellCommitting = false;
      }
    };

    const cancelShell = () => {
      clearShellPreview();
      hideHud();
      bridge.setTool('select');
    };

    const syncFromInput = () => {
      if (!shellState || !tInput) return;
      const parsed = bridge.parseLenMm(tInput.value);
      if (Number.isFinite(parsed) && parsed > 0) {
        shellState.thicknessMm = parsed;
      }
      renderShellPreview();
    };

    const onWheel = (e) => {
      if (!shellState) return;
      const overField = !!(e.target && e.target.closest && e.target.closest('#v-sh-t'));
      if (!overField) return; // wheel zooms unless the cursor is over the wall-thickness field
      e.preventDefault();
      e.stopImmediatePropagation();
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 16;
      else if (e.deltaMode === 2) dy *= 100;
      if (!dy) return;
      const dir = dy < 0 ? 1 : -1;
      const isIn = bridge.getUnits?.() === 'in';
      const curPart = bridge.getState()?.parts?.find(p => p.id === shellState.partId);
      // CC-130: view-aware step, capped to ~15% of the safe wall so one click can't blow through the part
      let stepMm;
      const autoFn = window.ChipCAD?.computeAutoWheelStep;
      if (typeof autoFn === 'function') {
        stepMm = autoFn({ e, ctrlCoarse: true, maxMm: maxSafeShellThicknessMm(curPart) * 0.15 }).mm;
      } else {
        stepMm = isIn
          ? (e.shiftKey ? 0.03125 * 25.4 : (e.ctrlKey || e.altKey) ? 0.25 * 25.4 : 0.0625 * 25.4)
          : (e.shiftKey ? 0.1 : (e.ctrlKey || e.altKey) ? 10 : 1);
      }
      const minMm = isIn ? 0.03125 * 25.4 : 0.5;
      const maxMm = Math.max(minMm, maxSafeShellThicknessMm(curPart) * 0.95);
      let next = shellState.thicknessMm + dir * stepMm;
      next = Math.max(minMm, Math.min(maxMm, next));
      next = Math.round(next * 1e6) / 1e6;
      shellState.thicknessMm = next;
      if (tInput) tInput.value = fmtShellThickness(next);
      renderShellPreview();
      bridge.setHint(`Shell: Wall ${fmtShellThickness(next)} (Wheel adjusts · Click faces to add/remove · Click empty space to apply · Shift fine · Ctrl coarse · Esc cancels)`);
    };

    const onKeyDown = (e) => {
      if (!shellState) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        cancelShell();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopImmediatePropagation();
        commitShell();
      }
    };

    // Face picking while the Shell HUD is open.
    // IMPORTANT: Never call stopPropagation / stopImmediatePropagation on pointerdown or pointerup!
    // app.js's window bubble-phase pointerup (which clears customOrbit & releases pointer capture)
    // and OrbitControls' document pointerup MUST always receive matching pointerup events, otherwise
    // viewport pan/orbit stays permanently attached to the cursor.
    let downXY = null;
    let downPointerId = null;
    let maxMoved = 0;
    const canvas = window.ChipCAD?.renderer?.domElement || null;
    const onPtrDown = (e) => {
      if (e.button === 0 && e.target === canvas) {
        downXY = { x: e.clientX, y: e.clientY };
        downPointerId = e.pointerId;
        maxMoved = 0;
      } else {
        downXY = null;
        downPointerId = null;
        maxMoved = 0;
      }
    };
    const onPtrMove = (e) => {
      if (!downXY || e.pointerId !== downPointerId) return;
      const d = Math.hypot(e.clientX - downXY.x, e.clientY - downXY.y);
      if (d > maxMoved) maxMoved = d;
    };
    const onPtrCancel = () => {
      downXY = null;
      downPointerId = null;
      maxMoved = 0;
    };
    const onPtrUp = (e) => {
      if (!shellState || e.button !== 0) return;
      const start = downXY;
      const moved = start ? Math.max(maxMoved, Math.hypot(e.clientX - start.x, e.clientY - start.y)) : Infinity;
      const pidMatch = downPointerId === null || e.pointerId === downPointerId;
      downXY = null;
      downPointerId = null;
      maxMoved = 0;
      if (!start || !pidMatch || e.target !== canvas) return;
      if (moved >= 5) return; // orbit / pan drag — never toggle a face
      const pick = pickShellFaceAtEvent(e);
      if (!pick) return; // empty space: let click-away apply the shell
      // Suppress the immediate click-away auto-commit in app.js (cc70HandleCanvasClickAway)
      // while letting pointerup bubble normally to OrbitControls and app.js's customOrbit release.
      shellState.suppressNextCommit = true;
      setTimeout(() => { if (shellState) shellState.suppressNextCommit = false; }, 0);
      handleShellFaceClick(pick);
    };

    shellState = {
      partId: targetPart.id,
      openFaces: initOpenFaces,
      openFace: initOpenFaces[0] || null,
      openTop: initOpenFaces.length > 0,
      thicknessMm: initMm,
      fromFaceSelection: hasPreselected,
      hiddenPartId: null,
      suppressNextCommit: false,
      wheelHandler: onWheel,
      keyHandler: onKeyDown,
      ptrDownHandler: onPtrDown,
      ptrMoveHandler: onPtrMove,
      ptrUpHandler: onPtrUp,
      ptrCancelHandler: onPtrCancel,
      commit: commitShell,
      cancel: cancelShell,
    };

    window.addEventListener('wheel', onWheel, { passive: false, capture: true });
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPtrDown, true);
    window.addEventListener('pointermove', onPtrMove, true);
    window.addEventListener('pointerup', onPtrUp, true);
    window.addEventListener('pointercancel', onPtrCancel, true);

    tInput?.addEventListener('input', syncFromInput);
    tInput?.addEventListener('change', syncFromInput);
    const clr = document.getElementById('v-sh-open-clear');
    if (clr) clr.onclick = () => {
      if (!shellState) return;
      shellState.openFaces = [];
      syncShellOpenCompat();
      updateShellOpenFacesUi();
      renderShellPreview();
    };
    if (partEl && partEl.tagName === 'SELECT') {
      partEl.addEventListener('change', () => {
        if (!shellState) return;
        shellState.partId = partEl.value;
        const d = getActiveFaceOrTop(partEl.value);
        shellState.openFaces = d ? [shellFaceFromPick(d)] : [];
        syncShellOpenCompat();
        renderShellPreview();
      });
    }
    document.getElementById('v-sh-cancel').onclick = cancelShell;
    document.getElementById('v-sh-go').onclick = commitShell;

    // Immediately render live 3D shell preview on open!
    renderShellPreview();
  });
}

function handleUnitsChanged() {
  if (!shellState) return;
  const tInput = document.getElementById('v-sh-t');
  if (tInput) tInput.value = fmtShellThickness(shellState.thicknessMm);
  renderShellPreview();
}

window.ChipCADShell = {
  isActive: () => !!shellState,
  getState: () => shellState ? {
    partId: shellState.partId,
    thicknessMm: shellState.suppressNextCommit ? Math.max(shellState.thicknessMm || 0, 1) : shellState.thicknessMm,
    openTop: shellState.openTop,
    openFaces: shellOpenFaces().map(f => ({ faceIndex: f.faceIndex, point: f.point, normal: f.normal })),
    openFaceCount: shellOpenFaces().length,
    highlightCount: shellPreviewGroup ? shellPreviewGroup.children.filter(c => c.name === 'v014-shell-open-face').length : 0,
    fromFaceSelection: shellState.fromFaceSelection,
    hasPreview: !!(shellPreviewGroup && shellPreviewGroup.children.length > 0),
    hiddenOriginal: !!(shellState.hiddenPartId && bridge?.getPartMeshEntry?.(shellState.hiddenPartId)?.mesh?.visible === false),
  } : null,
  commit: () => {
    if (shellState?.suppressNextCommit) {
      shellState.suppressNextCommit = false;
      return false;
    }
    return shellState?.commit?.();
  },
  cancel: () => shellState?.cancel?.(),
};

// ---- 12. HOLE WIZARD ----
function openHoleWizardHud() {
  bridge.setHint('Hole Wizard: Choose hole type & fastener preset, then click any part face (or click Place).');
  const presetOpts = Object.keys(HOLE_PRESETS).map(k => `<option value="${k}">${k}</option>`).join('');
  showHud('Hole Wizard', `
    <div class="hud-row"><label class="hud-label">Type</label>
      <select id="v-hw-type" class="v-in">
        <option value="simple">Simple</option>
        <option value="counterbore">Counterbore</option>
        <option value="countersink">Countersink</option>
        <option value="tapped">Tapped</option>
      </select>
    </div>
    <div class="hud-row"><label class="hud-label">Preset</label><select id="v-hw-pre" class="v-in">${presetOpts}</select></div>
    <div class="hud-row"><label class="hud-label">Dia</label><input id="v-hw-dia" class="v-in" value="6.6mm"/></div>
    <div class="hud-row"><label class="hud-label">Depth</label><input id="v-hw-dep" class="v-in" value="15mm"/></div>
    <div class="hud-row"><label class="hud-label">CBore Dia/D</label><input id="v-hw-cb" class="v-in" value="11, 6"/></div>
    <div class="hud-row"><label class="hud-label">CSink Dia/°</label><input id="v-hw-cs" class="v-in" value="12.6, 90"/></div>
    <label class="check-label"><input id="v-hw-thru" type="checkbox" checked/> Through All</label>
    <button id="v-hw-go" class="tb-btn primary full-btn">Place on Selected Face</button>
  `, () => {
    const pre = document.getElementById('v-hw-pre');
    pre.value = 'M6';
    pre.onchange = () => {
      const p = HOLE_PRESETS[pre.value];
      if (!p) return;
      document.getElementById('v-hw-dia').value = p.dia + 'mm';
      document.getElementById('v-hw-cb').value = `${p.cbDia}, ${p.cbDepth}`;
      document.getElementById('v-hw-cs').value = `${p.csDia}, ${p.csAng}`;
    };
    document.getElementById('v-hw-go').onclick = () => placeHoleAt(getActiveFaceOrTop(getActivePartId()));
  });
}

async function placeHoleAt(face) {
  if (!face) { bridge.showToast('Select or click a part face first', true); return; }
  const type = document.getElementById('v-hw-type')?.value || 'simple';
  const dia = bridge.parseLenMm(document.getElementById('v-hw-dia')?.value) || 6.6;
  const dep = bridge.parseLenMm(document.getElementById('v-hw-dep')?.value) || 15;
  const thru = !!document.getElementById('v-hw-thru')?.checked;
  const [cbDia, cbDep] = (document.getElementById('v-hw-cb')?.value || '11,6').split(',').map(v => { const mm = bridge.parseLenMm(v); return Number.isFinite(mm) ? mm : 0; });
  const csParts = (document.getElementById('v-hw-cs')?.value || '12.6,90').split(',');
  const csDia = Number.isFinite(bridge.parseLenMm(csParts[0])) ? bridge.parseLenMm(csParts[0]) : 0;
  const csAng = Number.isFinite(evalNumberOrNaN(csParts[1])) ? evalNumberOrNaN(csParts[1]) : 0;
  const res = await bridge.apiCall(`/api/parts/${face.partId}/hole-wizard`, {
    method: 'POST',
    body: {
      hole_type: type, face_point: face.point, normal: face.normal,
      diameter: dia, depth: dep, through: thru,
      cbore_dia: cbDia, cbore_depth: cbDep, csink_dia: csDia, csink_angle: csAng,
      thread_spec: type === 'tapped' ? (document.getElementById('v-hw-pre')?.value || 'M6') : null,
    },
  });
  if (res) bridge.showToast(`Placed ${type} hole (${bridge.fmtLen(dia)})`);
}

// ---- 13. WOODWORK JOINTS (Dogbone, Finger Joint, Tab & Slot) ----
function openWoodworkHud() {
  bridge.setHint('Woodwork Joints: Generate CNC Dogbone reliefs, Finger Joints, or Tab & Slot joinery.');
  showHud('Woodwork & CNC Joints', `
    <div class="hud-row"><label class="hud-label">Joint Type</label>
      <select id="v-ww-type" class="v-in">
        <option value="dogbone">CNC Dogbone Reliefs</option>
        <option value="finger_joint">Finger / Box Joint</option>
        <option value="tab_slot">Tab &amp; Slot (Mortise/Tenon)</option>
        <option value="dovetail">Through Dovetail</option>
        <option value="half_blind_dovetail">Half-blind Dovetail</option>
        <option value="sliding_dovetail">Sliding Dovetail</option>
      </select>
    </div>
    <div class="hud-row"><label class="hud-label">Part A</label><select id="v-ww-a" class="v-in">${partOptionsHtml(getActivePartId())}</select></div>
    <div class="hud-row"><label class="hud-label">Mating Part B</label><select id="v-ww-b" class="v-in">${partOptionsHtml(null, true)}</select></div>
    <div class="hud-row"><label class="hud-label">Bit Dia</label><input id="v-ww-bit" class="v-in" value="0.25in"/></div>
    <div class="hud-row"><label class="hud-label">Teeth / Tabs</label><input id="v-ww-n" type="text" inputmode="decimal" class="v-in" value="5" min="1" max="24"/></div>
    <div class="hud-row"><label class="hud-label">Depth</label><input id="v-ww-d" class="v-in" value="19.05mm"/></div>
    <div class="hud-row"><label class="hud-label">Clearance</label><input id="v-ww-tol" class="v-in" value="0.15mm"/></div>
    <div class="hud-row"><label class="hud-label">Edge Axis</label>
      <select id="v-ww-ax" class="v-in"><option value="x">Along X Edge</option><option value="y">Along Y Edge</option></select>
    </div>
    <button id="v-ww-go" class="tb-btn primary full-btn">Generate Joinery</button>
  `, () => {
    document.getElementById('v-ww-go').onclick = async () => {
      const res = await bridge.apiCall('/api/parts/woodwork-joint', {
        method: 'POST',
        body: {
          joint_type: document.getElementById('v-ww-type').value,
          part_a_id: document.getElementById('v-ww-a').value,
          part_b_id: document.getElementById('v-ww-b').value || null,
          bit_diameter: bridge.parseLenMm(document.getElementById('v-ww-bit').value) || 6.35,
          tooth_count: Math.round(parseHudNumber('v-ww-n', 5)),
          tooth_depth: bridge.parseLenMm(document.getElementById('v-ww-d').value) || 19.05,
          clearance: bridge.parseLenMm(document.getElementById('v-ww-tol').value) || 0.15,
          edge_axis: document.getElementById('v-ww-ax').value,
        },
      });
      if (res) bridge.showToast('Woodwork joinery applied');
    };
  });
}

// ---- 14. BOOLEAN COMBINE ----
function openBooleanHud() {
  if (window.ChipCADBoolean?.open) { window.ChipCADBoolean.open({ op: 'subtract' }); return; } // CC-129
  bridge.setHint('Boolean Combine: Union, Subtract, or Intersect parts using the B-Rep kernel.');
  const parts = bridge.getState()?.parts || [];
  const toolChecks = parts.map((p, i) =>
    `<label class="check-label"><input type="checkbox" class="v-bool-tool" value="${p.id}" ${i === 1 ? 'checked' : ''}/> ${escapeHtml(p.name)}</label>`
  ).join('');
  showHud('Boolean Combine', `
    <div class="hud-row"><label class="hud-label">Operation</label>
      <select id="v-bool-op" class="v-in"><option value="union">Union (Join)</option><option value="subtract">Subtract (Cut)</option><option value="intersect">Intersect</option></select>
    </div>
    <div class="hud-row"><label class="hud-label">Target Part</label><select id="v-bool-tgt" class="v-in">${partOptionsHtml(getActivePartId())}</select></div>
    <div class="hud-label" style="margin-top:4px">Tool Part(s)</div>
    <div class="v-list">${toolChecks}</div>
    <label class="check-label"><input id="v-bool-keep" type="checkbox"/> Keep Tool Parts</label>
    <button id="v-bool-go" class="tb-btn primary full-btn">Apply Boolean</button>
  `, () => {
    document.getElementById('v-bool-go').onclick = async () => {
      const tgt = document.getElementById('v-bool-tgt').value;
      const tools = [...v014Hud.querySelectorAll('.v-bool-tool:checked')].map(el => el.value).filter(id => id !== tgt);
      if (!tools.length) { bridge.showToast('Check at least one Tool part different from Target', true); return; }
      const res = await bridge.apiCall('/api/parts/boolean', {
        method: 'POST',
        body: {
          target_id: tgt, tool_ids: tools,
          op: document.getElementById('v-bool-op').value,
          keep_tools: document.getElementById('v-bool-keep').checked,
        },
      });
      if (res) bridge.showToast('Boolean combine complete');
    };
  });
}

// ---- 15. SPLIT BODY / FACE ----
function openSplitBodyHud() {
  bridge.setHint('Split Body: Slice a part cleanly along an X, Y, or Z plane into two B-Rep parts.');
  const part = bridge.getState()?.parts?.find(p => p.id === getActivePartId());
  const midX = part ? ((part.bbox_min[0] + part.bbox_max[0]) * 0.5).toFixed(1) : '50';
  showHud('Split Body', `
    <div class="hud-row"><label class="hud-label">Part</label><select id="v-spb-part" class="v-in">${partOptionsHtml(getActivePartId())}</select></div>
    <div class="hud-row"><label class="hud-label">Plane</label>
      <select id="v-spb-ax" class="v-in"><option value="x">YZ Plane (Split X)</option><option value="y">XZ Plane (Split Y)</option><option value="z">XY Plane (Split Z)</option></select>
    </div>
    <div class="hud-row"><label class="hud-label">Position</label><input id="v-spb-pos" class="v-in" value="${midX}mm"/></div>
    <button id="v-spb-go" class="tb-btn primary full-btn">Split Into Two Parts</button>
  `, () => {
    document.getElementById('v-spb-go').onclick = async () => {
      const pid = document.getElementById('v-spb-part').value;
      const ax = document.getElementById('v-spb-ax').value;
      const pos = bridge.parseLenMm(document.getElementById('v-spb-pos').value) || 0;
      const origin = ax === 'x' ? [pos, 0, 0] : ax === 'y' ? [0, pos, 0] : [0, 0, pos];
      const normal = ax === 'x' ? [1, 0, 0] : ax === 'y' ? [0, 1, 0] : [0, 0, 1];
      const res = await bridge.apiCall(`/api/parts/${pid}/split`, { method: 'POST', body: { plane_origin: origin, plane_normal: normal } });
      if (res) bridge.showToast('Part split into two B-Rep bodies');
    };
  });
}

// ---- 16. RIB / WEB / EMBOSS ----
function openRibEmbossHud() {
  bridge.setHint('Rib / Web / Emboss: Add a raised rib/emboss or recessed deboss from the active sketch.');
  showHud('Rib / Web / Emboss', `
    <div class="hud-row"><label class="hud-label">Part</label><select id="v-re-part" class="v-in">${partOptionsHtml(getActivePartId())}</select></div>
    <div class="hud-row"><label class="hud-label">Mode</label>
      <select id="v-re-mode" class="v-in">
        <option value="rib">Raised Rib / Web</option>
        <option value="emboss">Raised Emboss</option>
        <option value="deboss">Recessed Deboss / Engrave</option>
      </select>
    </div>
    <div class="hud-row"><label class="hud-label">Depth / H</label><input id="v-re-d" class="v-in" value="6mm"/></div>
    <button id="v-re-go" class="tb-btn primary full-btn">Apply to Active Sketch</button>
  `, () => {
    document.getElementById('v-re-go').onclick = async () => {
      const sk = getLatestSketch();
      if (!sk) { bridge.showToast('Draw a 2D sketch on the part face first', true); return; }
      const pid = document.getElementById('v-re-part').value;
      const res = await bridge.apiCall(`/api/parts/${pid}/rib-emboss`, {
        method: 'POST',
        body: {
          mode: document.getElementById('v-re-mode').value,
          shape: buildSketchShapeDto(sk),
          plane_origin: sk.planeOrigin, u_axis: sk.uAxis, v_axis: sk.vAxis, normal: sk.normal,
          depth: bridge.parseLenMm(document.getElementById('v-re-d').value) || 6,
        },
      });
      if (res) bridge.showToast('Rib / Emboss applied');
    };
  });
}

// ---- 17. DRAFT ----
function openDraftHud() {
  bridge.setHint('Draft: Apply a taper angle to side faces of a part along a pull axis.');
  showHud('Draft (Taper)', `
    <div class="hud-row"><label class="hud-label">Part</label><select id="v-dr-part" class="v-in">${partOptionsHtml(getActivePartId())}</select></div>
    <div class="hud-row"><label class="hud-label">Pull Axis</label>
      <select id="v-dr-ax" class="v-in"><option value="z">Z (Vertical)</option><option value="x">X</option><option value="y">Y</option></select>
    </div>
    <div class="hud-row"><label class="hud-label">Angle (°)</label><input id="v-dr-ang" type="text" inputmode="decimal" class="v-in" value="5" step="0.5" min="0.5" max="45"/></div>
    <button id="v-dr-go" class="tb-btn primary full-btn">Apply Draft to Side Faces</button>
  `, () => {
    document.getElementById('v-dr-go').onclick = async () => {
      const pid = document.getElementById('v-dr-part').value;
      const part = bridge.getState()?.parts?.find(p => p.id === pid);
      if (!part) return;
      const ax = document.getElementById('v-dr-ax').value;
      const pull = ax === 'x' ? [1, 0, 0] : ax === 'y' ? [0, 1, 0] : [0, 0, 1];
      const sidePts = (part.faces || [])
        .filter(f => f.normal && Math.abs(f.normal[0] * pull[0] + f.normal[1] * pull[1] + f.normal[2] * pull[2]) < 0.2)
        .map(f => f.centroid);
      if (!sidePts.length) { bridge.showToast('No side faces perpendicular to pull axis found', true); return; }
      const res = await bridge.apiCall(`/api/parts/${pid}/draft`, {
        method: 'POST',
        body: {
          face_points: sidePts,
          neutral_origin: part.bbox_min,
          pull_dir: pull,
          angle_deg: parseHudNumber('v-dr-ang', 5),
        },
      });
      if (res) bridge.showToast('Draft taper applied');
    };
  });
}

// ---- 18. THREAD ----
function openThreadHud() {
  bridge.setHint('Thread: Add modeled or cosmetic screw threads to a cylindrical face or hole.');
  showHud('Screw Thread', `
    <div class="hud-row"><label class="hud-label">Part</label><select id="v-th-part" class="v-in">${partOptionsHtml(getActivePartId())}</select></div>
    <div class="hud-row"><label class="hud-label">Spec</label>
      <select id="v-th-spec" class="v-in"><option value="M6x1.0">M6 × 1.0</option><option value="M8x1.25">M8 × 1.25</option><option value="M10x1.5">M10 × 1.5</option><option value="1/4-20">1/4-20 UNC</option><option value="3/8-16">3/8-16 UNC</option></select>
    </div>
    <div class="hud-row"><label class="hud-label">Dia / Pitch</label><input id="v-th-dp" class="v-in" value="8, 1.25"/></div>
    <div class="hud-row"><label class="hud-label">Length</label><input id="v-th-len" class="v-in" value="15mm"/></div>
    <label class="check-label"><input id="v-th-int" type="checkbox"/> Internal Thread (Hole)</label>
    <label class="check-label"><input id="v-th-mod" type="checkbox" checked/> Modeled 3D Grooves (uncheck for Cosmetic)</label>
    <button id="v-th-go" class="tb-btn primary full-btn">Apply Thread</button>
  `, () => {
    document.getElementById('v-th-go').onclick = async () => {
      const pid = document.getElementById('v-th-part').value;
      const face = getActiveFaceOrTop(pid);
      const thParts = document.getElementById('v-th-dp').value.split(',');
      const dia = Number.isFinite(bridge.parseLenMm(thParts[0])) ? bridge.parseLenMm(thParts[0]) : 1;
      const pitch = Number.isFinite(evalNumberOrNaN(thParts[1])) ? evalNumberOrNaN(thParts[1]) : 1;
      const res = await bridge.apiCall(`/api/parts/${pid}/thread`, {
        method: 'POST',
        body: {
          face_point: face ? face.point : [0, 0, 20],
          axis: face ? face.normal : [0, 0, 1],
          diameter: dia, pitch,
          length: bridge.parseLenMm(document.getElementById('v-th-len').value) || 15,
          internal: document.getElementById('v-th-int').checked,
          modeled: document.getElementById('v-th-mod').checked,
          designation: document.getElementById('v-th-spec').value,
        },
      });
      if (res) bridge.showToast('Thread applied');
    };
  });
}

// ---- 19. MIRROR 3D ----
function openMirror3DHud() {
  bridge.setHint('Mirror: Mirror part(s) across X, Y, or Z plane.');
  showHud('Mirror', `
    <div class="hud-row"><label class="hud-label">Part</label><select id="v-m3-part" class="v-in">${partOptionsHtml(getActivePartId())}</select></div>
    <div class="hud-row"><label class="hud-label">Plane</label>
      <select id="v-m3-ax" class="v-in"><option value="x">YZ Plane (Flip X)</option><option value="y">XZ Plane (Flip Y)</option><option value="z">XY Plane (Flip Z)</option></select>
    </div>
    <div class="hud-row"><label class="hud-label">Offset</label><input id="v-m3-off" class="v-in" value="0mm"/></div>
    <label class="check-label"><input id="v-m3-keep" type="checkbox" checked/> Keep Original</label>
    <button id="v-m3-go" class="tb-btn primary full-btn">Mirror Part</button>
  `, () => {
    document.getElementById('v-m3-go').onclick = async () => {
      const pid = document.getElementById('v-m3-part').value || bridge.getState?.()?.parts?.[0]?.id;
      if (!pid) { bridge.showToast('Create or select a part to mirror first', true); return; }
      const ax = document.getElementById('v-m3-ax').value;
      const off = bridge.parseLenMm(document.getElementById('v-m3-off').value) || 0;
      const origin = ax === 'x' ? [off, 0, 0] : ax === 'y' ? [0, off, 0] : [0, 0, off];
      const normal = ax === 'x' ? [1, 0, 0] : ax === 'y' ? [0, 1, 0] : [0, 0, 1];
      const res = await bridge.apiCall('/api/parts/mirror', {
        method: 'POST',
        body: { part_ids: [pid], plane_origin: origin, plane_normal: normal, keep_original: document.getElementById('v-m3-keep').checked },
      });
      if (res) bridge.showToast('Mirrored part in 3D');
    };
  });
}

// ---- 20. PATTERN 3D ----
function openPattern3DHud() {
  bridge.setHint('Pattern: Linear, Circular, or Path array (Tip: also type 3x or /3 after Move+Copy!).');
  showHud('Pattern', `
    <div class="hud-row"><label class="hud-label">Part</label><select id="v-p3-part" class="v-in">${partOptionsHtml(getActivePartId())}</select></div>
    <div class="hud-row"><label class="hud-label">Mode</label>
      <select id="v-p3-mode" class="v-in"><option value="linear">Linear Grid</option><option value="circular">Circular Polar</option><option value="path">Along Active Sketch Path</option></select>
    </div>
    <div class="hud-row"><label class="hud-label">Count X / N</label><input id="v-p3-cx" type="text" inputmode="decimal" class="v-in" value="3" min="1" max="20"/></div>
    <div class="hud-row"><label class="hud-label">Space X</label><input id="v-p3-sx" class="v-in" value="120mm"/></div>
    <div class="hud-row"><label class="hud-label">Count Y</label><input id="v-p3-cy" type="text" inputmode="decimal" class="v-in" value="1" min="1" max="20"/></div>
    <div class="hud-row"><label class="hud-label">Space Y</label><input id="v-p3-sy" class="v-in" value="80mm"/></div>
    <div class="hud-row"><label class="hud-label">Total Angle</label><input id="v-p3-ang" type="text" inputmode="decimal" class="v-in" value="360"/></div>
    <button id="v-p3-go" class="tb-btn primary full-btn">Create Pattern</button>
  `, () => {
    document.getElementById('v-p3-go').onclick = async () => {
      const mode = document.getElementById('v-p3-mode').value;
      let pathPts = [];
      if (mode === 'path') {
        const sk = getLatestSketch();
        if (sk) pathPts = bridge.sampleSketchOutlineUV(sk).map(([u, v]) => [u, v, sk.planeOrigin?.[2] || 0]);
      }
      const res = await bridge.apiCall('/api/parts/pattern', {
        method: 'POST',
        body: {
          part_id: document.getElementById('v-p3-part').value,
          mode,
          count_x: Math.round(parseHudNumber('v-p3-cx', 3)),
          spacing_x: bridge.parseLenMm(document.getElementById('v-p3-sx').value) || 120,
          count_y: Math.round(parseHudNumber('v-p3-cy', 1)),
          spacing_y: bridge.parseLenMm(document.getElementById('v-p3-sy').value) || 80,
          count_z: 1, spacing_z: 0,
          axis_origin: [0, 0, 0], axis_dir: [0, 0, 1],
          total_angle_deg: parseHudNumber('v-p3-ang', 360),
          path_points: pathPts,
        },
      });
      if (res) bridge.showToast('Pattern created');
    };
  });
}

// ---- 21. DIRECT FACE EDIT ----
function openDirectFaceHud() {
  bridge.setHint('Direct Face Edit: Click any planar face, then Offset, Move, Replace, or Delete it.');
  showHud('Direct Face Edit', `
    <div class="hud-row"><label class="hud-label">Action</label>
      <select id="v-df-mode" class="v-in">
        <option value="offset">Offset Face</option>
        <option value="move">Move Face (dX, dY, dZ)</option>
        <option value="replace">Replace / Push to Dist</option>
        <option value="delete">Delete Face</option>
      </select>
    </div>
    <div class="hud-row"><label class="hud-label">Distance</label><input id="v-df-dist" class="v-in" value="5mm"/></div>
    <div class="hud-row"><label class="hud-label">Move X,Y,Z</label><input id="v-df-xyz" class="v-in" value="0, 0, 10"/></div>
    <button id="v-df-go" class="tb-btn primary full-btn">Apply to Last Clicked Face</button>
  `, () => {
    document.getElementById('v-df-go').onclick = async () => {
      const face = getActiveFaceOrTop(getActivePartId());
      if (!face) { bridge.showToast('Click a face first', true); return; }
      const xyz = document.getElementById('v-df-xyz').value.split(',').map(v => bridge.parseLenMm(v) || 0);
      const res = await bridge.apiCall(`/api/parts/${face.partId}/face-edit`, {
        method: 'POST',
        body: {
          mode: document.getElementById('v-df-mode').value,
          face_point: face.point, face_index: face.faceIndex || 0, normal: face.normal,
          distance: bridge.parseLenMm(document.getElementById('v-df-dist').value) || 0,
          translate: [xyz[0] || 0, xyz[1] || 0, xyz[2] || 0],
        },
      });
      if (res) bridge.showToast('Direct Face Edit applied');
    };
  });
}

// ---- 22. ALIGN ----
function openAlignHud() {
  alignState = { step: 1, srcPartId: null, srcPt: null, srcN: null };
  bridge.setHint('Align: Click SOURCE face on Part A, then click TARGET face on Part B.');
  showHud('Align Parts', `
    <div id="v-al-status" class="v-muted">Step 1: Click Source face on Part A in the 3D viewport.</div>
    <label class="check-label"><input id="v-al-flip" type="checkbox"/> Flip Orientation (Same Normal)</label>
  `);
}

// ---- 23. ASSEMBLIES & MATES ----
function openAssembliesHud() {
  bridge.setHint('Parts & Mates: Group parts and test Rigid, Revolute (hinge), or Slider mates.');
  showHud('Parts & Mates', `
    <div class="hud-row"><label class="hud-label">Mate Type</label>
      <select id="v-asm-type" class="v-in"><option value="rigid">Rigid Group</option><option value="revolute">Revolute (Hinge)</option><option value="slider">Slider (Drawer)</option></select>
    </div>
    <div class="hud-row"><label class="hud-label">Part</label><select id="v-asm-part" class="v-in">${partOptionsHtml(getActivePartId())}</select></div>
    <div class="hud-row"><label class="hud-label">Axis</label>
      <select id="v-asm-ax" class="v-in"><option value="z">Z Axis</option><option value="x">X Axis</option><option value="y">Y Axis</option></select>
    </div>
    <button id="v-asm-add" class="tb-btn primary full-btn">+ Add Mate / Group</button>
    <div id="v-asm-list" class="v-list"></div>
  `, () => {
    const renderMates = () => {
      const el = document.getElementById('v-asm-list');
      if (!el) return;
      el.innerHTML = (v014Meta.mates || []).map((m, idx) => `
        <div class="v-mate-card">
          <div class="v-list-row">
            <strong>${escapeHtml(m.partName)} (${m.type})</strong>
            <button class="mini-x" data-idx="${idx}">×</button>
          </div>
          ${m.type !== 'rigid' ? `
            <div class="hud-row">
              <span class="hud-label">${m.type === 'revolute' ? 'Angle' : 'Slide'}</span>
              <input type="range" class="v-mate-slider" data-idx="${idx}" min="${m.type === 'revolute' ? -180 : -150}" max="${m.type === 'revolute' ? 180 : 150}" value="${m.val || 0}" style="flex:1"/>
              <span class="v-mate-val" style="min-width:40px;text-align:right;font-size:11px">${m.val || 0}${m.type === 'revolute' ? '°' : 'mm'}</span>
            </div>` : ''}
        </div>
      `).join('') || '<div class="v-muted">No mates yet.</div>';
      el.querySelectorAll('.mini-x').forEach(b => {
        b.onclick = () => { v014Meta.mates.splice(Number(b.dataset.idx), 1); saveV014Meta(); renderMates(); };
      });
      el.querySelectorAll('.v-mate-slider').forEach(sl => {
        sl.oninput = () => {
          const m = v014Meta.mates[Number(sl.dataset.idx)];
          m.val = Number(sl.value);
          sl.nextElementSibling.textContent = m.val + (m.type === 'revolute' ? '°' : 'mm');
          bridge.previewPartMate(m.partId, m.type, m.axis, m.val);
        };
      });
    };
    renderMates();
    document.getElementById('v-asm-add').onclick = () => {
      const pid = document.getElementById('v-asm-part').value;
      const part = bridge.getState()?.parts?.find(p => p.id === pid);
      if (!part) return;
      v014Meta.mates.push({
        partId: pid, partName: part.name,
        type: document.getElementById('v-asm-type').value,
        axis: document.getElementById('v-asm-ax').value, val: 0,
      });
      saveV014Meta();
      renderMates();
      bridge.showToast('Added part mate — drag slider to test motion');
    };
  });
}

// ---- 24. PROTRACTOR ----
function openProtractorHud() {
  protractorPts = [];
  bridge.setHint('Protractor: Click pivot & reference point (or enter angle below) to place an angled construction guide.');
  showHud('Protractor Guide', `
    <div class="hud-row"><label class="hud-label">Angle (°)</label><input id="v-pr-ang" type="text" inputmode="decimal" class="v-in" value="45" step="0.5"/></div>
    <div class="hud-row"><label class="hud-label">Origin X,Y,Z</label><input id="v-pr-orig" class="v-in" value="0, 0, 0"/></div>
    <button id="v-pr-go" class="tb-btn primary full-btn">Place Angled Guide</button>
  `, () => {
    document.getElementById('v-pr-go').onclick = () => {
      const ang = parseHudNumber('v-pr-ang', 45) * Math.PI / 180;
      const o = document.getElementById('v-pr-orig').value.split(',').map(v => bridge.parseLenMm(v) || 0);
      bridge.addConstructionGuide([o[0] || 0, o[1] || 0, o[2] || 0], [Math.cos(ang), Math.sin(ang), 0], `${(ang * 180 / Math.PI).toFixed(1)}°`);
      bridge.showToast('Placed angled protractor guide');
    };
  });
}

// ---- 25. TEXT / 2D LABEL / 3D TEXT ----
function openTextHud() {
  bridge.setHint('3D Text: Set the letters, height, and depth, then click a face or point to place extruded solid text.');
  showHud('3D Text', `
    <div class="hud-row"><label class="hud-label">Text</label><input id="v-tx-str" class="v-in" value="CHIPCAD"/></div>
    <div class="hud-row"><label class="hud-label">Height</label><input id="v-tx-h" class="v-in" value="18mm"/></div>
    <div class="hud-row"><label class="hud-label">Depth</label><input id="v-tx-d" class="v-in" value="4mm"/></div>
    <div class="hud-row"><label class="hud-label">Origin X,Y,Z</label><input id="v-tx-orig" class="v-in" value="10, 20, 20"/></div>
    <button id="v-tx-go" class="tb-btn primary full-btn">Place 3D Text</button>
  `, () => {
    document.getElementById('v-tx-go').onclick = () => place3DText();
  });
}

async function place3DText(originOverride) {
  const textEl = document.getElementById('v-tx-str');
  const text = (textEl && textEl.value || '').trim();
  if (!text) return;
  const o = originOverride || (document.getElementById('v-tx-orig')?.value || '0,0,0').split(',').map(v => bridge.parseLenMm(v) || 0);
  const origin = [o[0] || 0, o[1] || 0, o[2] || 0];
  const res = await bridge.apiCall('/api/parts/text3d', {
    method: 'POST',
    body: {
      text,
      height: bridge.parseLenMm(document.getElementById('v-tx-h')?.value) || 18,
      depth: bridge.parseLenMm(document.getElementById('v-tx-d')?.value) || 4,
      origin, u_axis: [1, 0, 0], v_axis: [0, 1, 0], normal: [0, 0, 1],
    },
  });
  if (res) bridge.showToast('Created 3D extruded text solid');
}

// ---- 26. CONSTRUCTION GEOMETRY (Planes, Axes, Points) ----
function openConstructionGeomHud() {
  bridge.setHint('Construction Geometry: Create persistent Offset Planes, Midplanes, Axes, and Points.');
  showHud('Construction Geometry', `
    <div class="hud-row"><label class="hud-label">Kind</label>
      <select id="v-cg-kind" class="v-in">
        <option value="offset_plane">Offset Plane (Z / X / Y)</option>
        <option value="midplane">Midplane (Part Center)</option>
        <option value="angled_plane">Angled Plane (45°)</option>
        <option value="axis">Reference Axis</option>
        <option value="point">Reference Point</option>
      </select>
    </div>
    <div class="hud-row"><label class="hud-label">Axis</label>
      <select id="v-cg-ax" class="v-in"><option value="z">Z</option><option value="x">X</option><option value="y">Y</option></select>
    </div>
    <div class="hud-row"><label class="hud-label">Offset</label><input id="v-cg-off" class="v-in" value="40mm"/></div>
    <button id="v-cg-add" class="tb-btn primary full-btn">+ Add Construction Ref</button>
    <div id="v-cg-list" class="v-list"></div>
  `, () => {
    const renderList = () => {
      const el = document.getElementById('v-cg-list');
      if (!el) return;
      el.innerHTML = (v014Meta.constructionGeom || []).map((g, i) =>
        `<div class="v-list-row"><span>${escapeHtml(g.label)}</span><button class="mini-x" data-i="${i}">×</button></div>`
      ).join('') || '<div class="v-muted">No reference geometry yet.</div>';
      el.querySelectorAll('.mini-x').forEach(b => {
        b.onclick = () => { v014Meta.constructionGeom.splice(Number(b.dataset.i), 1); saveV014Meta(); renderConstructionGeom(); renderList(); };
      });
    };
    renderList();
    document.getElementById('v-cg-add').onclick = () => {
      const kind = document.getElementById('v-cg-kind').value;
      const ax = document.getElementById('v-cg-ax').value;
      let off = bridge.parseLenMm(document.getElementById('v-cg-off').value) || 0;
      if (kind === 'midplane') {
        const p = bridge.getState()?.parts?.[0];
        if (p) off = (p.bbox_min[ax === 'x' ? 0 : ax === 'y' ? 1 : 2] + p.bbox_max[ax === 'x' ? 0 : ax === 'y' ? 1 : 2]) * 0.5;
      }
      v014Meta.constructionGeom.push({
        id: 'cg_' + Date.now(), kind, axis: ax, offset: off,
        label: `${kind.replace('_', ' ')} (${ax.toUpperCase()}=${bridge.fmtLen(off)})`,
      });
      saveV014Meta();
      renderConstructionGeom();
      renderList();
      bridge.showToast('Added construction geometry');
    };
  });
}

function renderConstructionGeom() {
  if (!constructionGroup || !bridge) return;
  const THREE = bridge.THREE;
  while (constructionGroup.children.length) constructionGroup.remove(constructionGroup.children[0]);
  for (const g of v014Meta.constructionGeom || []) {
    if (g.kind.includes('plane')) {
      const geom = new THREE.PlaneGeometry(160, 160);
      const mat = new THREE.MeshBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false });
      const m = new THREE.Mesh(geom, mat);
      const edge = new THREE.LineSegments(new THREE.EdgesGeometry(geom), new THREE.LineBasicMaterial({ color: 0xd97706 }));
      m.add(edge);
      if (g.axis === 'x') { m.rotation.y = Math.PI / 2; m.position.x = g.offset; }
      else if (g.axis === 'y') { m.rotation.x = Math.PI / 2; m.position.y = g.offset; }
      else { m.position.z = g.offset; }
      if (g.kind === 'angled_plane') m.rotation.x += Math.PI / 4;
      constructionGroup.add(m);
    } else if (g.kind === 'axis') {
      const pts = g.axis === 'x' ? [new THREE.Vector3(-120, g.offset, 0), new THREE.Vector3(120, g.offset, 0)]
        : g.axis === 'y' ? [new THREE.Vector3(g.offset, -120, 0), new THREE.Vector3(g.offset, 120, 0)]
        : [new THREE.Vector3(g.offset, 0, -120), new THREE.Vector3(g.offset, 0, 120)];
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineDashedMaterial({ color: 0xf59e0b, dashSize: 6, gapSize: 3 }));
      line.computeLineDistances();
      constructionGroup.add(line);
    } else if (g.kind === 'point') {
      const sp = new THREE.Mesh(new THREE.SphereGeometry(2.5, 12, 12), new THREE.MeshBasicMaterial({ color: 0xf59e0b }));
      sp.position.set(g.axis === 'x' ? g.offset : 0, g.axis === 'y' ? g.offset : 0, g.axis === 'z' ? g.offset : 0);
      constructionGroup.add(sp);
    }
  }
}

// ---- 27. MASS PROPERTIES & INTERFERENCE ----
function openMassPropsHud() {
  bridge.setHint('Mass Properties: Inspect volume, surface area, weight, Center of Mass, and part interferences.');
  const matOpts = MATERIAL_DENSITIES.map(m => `<option value="${m.d}">${m.label}</option>`).join('');
  showHud('Mass Properties & Clearance', `
    <div class="hud-row"><label class="hud-label">Material</label><select id="v-mp-mat" class="v-in">${matOpts}</select></div>
    <label class="check-label"><input id="v-mp-com" type="checkbox" checked/> Show Center of Mass 3D Marker</label>
    <button id="v-mp-run" class="tb-btn primary full-btn">Calculate &amp; Check Interference</button>
    <div id="v-mp-out" class="v-list" style="max-height:240px;overflow-y:auto"></div>
  `, () => {
    const run = async () => {
      const d = parseHudNumber('v-mp-mat', 0.7);
      const rep = await bridge.apiCall('/api/measure/mass', {
        method: 'POST',
        body: { part_ids: [], density_g_cm3: d, check_interference: true },
        skipState: true,
      });
      if (!rep) return;
      const out = document.getElementById('v-mp-out');
      const cm3 = rep.total_volume_mm3 / 1000;
      const in3 = rep.total_volume_mm3 / (25.4 ** 3);
      const lb = rep.total_weight_g / 453.592;
      let html = `
        <div class="v-stat-grid">
          <div><span>Volume</span><strong>${in3.toFixed(2)} in³ (${cm3.toFixed(1)} cm³)</strong></div>
          <div><span>Surface Area</span><strong>${(rep.total_area_mm2 / 100).toFixed(1)} cm²</strong></div>
          <div><span>Est. Weight</span><strong>${lb.toFixed(2)} lb (${rep.total_weight_g.toFixed(0)} g)</strong></div>
          <div><span>Center of Mass</span><strong>${rep.combined_centroid.map(n => n.toFixed(1)).join(', ')} mm</strong></div>
        </div>
      `;
      if (rep.interferences?.length) {
        html += '<div class="hud-label" style="margin-top:6px">Interference / Clearance</div>';
        for (const it of rep.interferences) {
          const badge = it.intersects
            ? `<span class="v-badge err">COLLISION (${(it.overlap_volume_mm3 / 1000).toFixed(2)} cm³)</span>`
            : `<span class="v-badge ok">Clear: ${bridge.fmtLen(it.min_clearance_mm)}</span>`;
          html += `<div class="v-list-row"><span>${escapeHtml(it.part_a_name)} ↔ ${escapeHtml(it.part_b_name)}</span>${badge}</div>`;
        }
      }
      out.innerHTML = html;
      renderComMarker(document.getElementById('v-mp-com').checked ? rep.combined_centroid : null);
    };
    document.getElementById('v-mp-run').onclick = run;
    document.getElementById('v-mp-mat').onchange = run;
    document.getElementById('v-mp-com').onchange = run;
    run();
  });
}

function renderComMarker(pt) {
  if (!comMarkerGroup || !bridge) return;
  const THREE = bridge.THREE;
  while (comMarkerGroup.children.length) comMarkerGroup.remove(comMarkerGroup.children[0]);
  if (!pt) return;
  const sp = new THREE.Mesh(new THREE.SphereGeometry(4, 16, 16), new THREE.MeshBasicMaterial({ color: 0xec4899, depthTest: false }));
  sp.position.set(pt[0], pt[1], pt[2]);
  sp.renderOrder = 990;
  comMarkerGroup.add(sp);
}

// ---- 28. DXF / SVG I/O ----
function openDxfSvgHud() {
  bridge.setHint('DXF / SVG I/O: Import DXF or SVG outlines as sketches, or export top/front/right projections.');
  showHud('DXF / SVG Import & Export', `
    <div class="hud-label">Import 2D Outline to Sketch</div>
    <input id="v-dxf-file" type="file" accept=".dxf,.svg" class="v-in"/>
    <div class="sp-sep"></div>
    <div class="hud-label">Export 2D Projection for CNC / Laser</div>
    <div class="hud-row"><label class="hud-label">View</label>
      <select id="v-dxf-view" class="v-in"><option value="top">Top (XY)</option><option value="front">Front (XZ)</option><option value="right">Right (YZ)</option></select>
    </div>
    <div class="hud-row">
      <button id="v-exp-dxf" class="tb-btn primary" style="flex:1">Export DXF</button>
      <button id="v-exp-svg" class="tb-btn primary" style="flex:1">Export SVG</button>
    </div>
  `, () => {
    document.getElementById('v-dxf-file').onchange = async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const text = await f.text();
      const endpoint = f.name.toLowerCase().endsWith('.svg') ? '/api/import/svg' : '/api/import/dxf';
      const res = await bridge.apiCall(endpoint, { method: 'POST', body: { data: text }, skipState: true });
      if (res?.sketches?.length) {
        if (window.ChipCADLayers && window.ChipCADLayers.ingestDxfSketches) {
          await window.ChipCADLayers.ingestDxfSketches(res.sketches);
        }
        for (const sk of res.sketches) {
          const layerId = (window.ChipCADLayers && sk.layer && window.ChipCADLayers.getState)
            ? (window.ChipCADLayers.getState().items.find(l => String(l.name).toLowerCase() === String(sk.layer).toLowerCase()) || {}).id
            : null;
          const ctx = layerId ? { layerId } : null;
          if (window.ChipCADSketchHeal?.addImportedSketch) {
            window.ChipCADSketchHeal.addImportedSketch(sk, ctx);
          } else if (sk.kind === 'circle' && sk.center && sk.radius) {
            const pts = [];
            for (let i = 0; i < 36; i++) {
              const a = (i / 36) * Math.PI * 2;
              pts.push([sk.center[0] + sk.radius * Math.cos(a), sk.center[1] + sk.radius * Math.sin(a)]);
            }
            bridge.addPolygonSketch(pts, ctx);
          } else if (sk.points?.length >= 3) {
            bridge.addPolygonSketch(sk.points, ctx);
          }
        }
        bridge.showToast(`Imported ${res.sketches.length} 2D sketch shape(s) from ${f.name}`);
        window.ChipCADSketchHeal?.afterImport?.();
      }
    };
    document.getElementById('v-exp-dxf').onclick = () => {
      const v = document.getElementById('v-dxf-view').value;
      window.location.href = `/api/export/dxf?view=${v}`;
    };
    document.getElementById('v-exp-svg').onclick = () => {
      const v = document.getElementById('v-dxf-view').value;
      window.location.href = `/api/export/svg?view=${v}`;
    };
  });
}

// ---- 29. MESH IMPORT (STL / OBJ) & SEND TO SLICER ----
function openMeshSlicerHud() {
  bridge.setHint('Mesh Import & Slicer: Import STL/OBJ/3MF meshes or send 3MF/STL directly to your 3D print slicer.');
  showHud('Mesh Import & Slicer', `
    <div class="hud-label">Import STL (Binary/ASCII), OBJ, or 3MF</div>
    <input id="v-mesh-file" type="file" accept=".stl,.obj,.3mf" class="v-in"/>
    <div class="sp-sep"></div>
    <div class="hud-label">Send to 3D Print Slicer</div>
    <div class="hud-row">
      <button id="v-sl-3mf" class="tb-btn primary" style="flex:1">Send .3MF</button>
      <button id="v-sl-stl" class="tb-btn chip-btn" style="flex:1">Send .STL</button>
    </div>
    <div class="v-muted">Downloads slicer-ready file for Bambu Studio, OrcaSlicer, or PrusaSlicer.</div>
  `, () => {
    document.getElementById('v-mesh-file').onchange = async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      if (/\.3mf$/i.test(f.name) && window.ChipCAD?.importCadFile) {
        await window.ChipCAD.importCadFile(f);
        return;
      }
      const buf = await f.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      const res = await bridge.apiCall('/api/import/mesh', {
        method: 'POST',
        body: { name: f.name, data_base64: btoa(bin) },
      });
      if (res) bridge.showToast(`Imported mesh "${f.name}"`);
    };
    document.getElementById('v-sl-3mf').onclick = () => { window.location.href = '/api/export/3mf'; bridge.showToast('Exported 3MF for Slicer'); };
    document.getElementById('v-sl-stl').onclick = () => { window.location.href = '/api/export/stl'; bridge.showToast('Exported STL for Slicer'); };
  });
}

// ---- 30. PARAMETERS & CONFIGURATIONS ----
function optionalParamNumber(v) {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function paramSliderSpec(p) {
  return {
    min: optionalParamNumber(p?.min),
    max: optionalParamNumber(p?.max),
    step: (() => {
      const s = optionalParamNumber(p?.step);
      return s != null && s > 0 ? s : null;
    })(),
  };
}

function resolvedSliderRange(p) {
  const spec = paramSliderSpec(p);
  const v = Number.isFinite(p?.value) ? p.value : 0;
  let lo = spec.min != null ? spec.min : (v < 0 ? v * 2 : 0);
  let hi = spec.max != null ? spec.max : Math.max(Math.abs(v) * 2, lo + 10, v + 1);
  if (hi <= lo) hi = lo + (spec.step || 1);
  if (v < lo) lo = v;
  if (v > hi) hi = v;
  return { min: lo, max: hi, step: spec.step };
}

function defaultSliderStep(p) {
  const spec = paramSliderSpec(p);
  if (spec.step) return spec.step;
  const a = Math.abs(Number(p?.value) || 0);
  return a > 0 && a < 2 ? 0.1 : 1;
}

function snapParamValue(mm, p) {
  const spec = paramSliderSpec(p);
  let v = mm;
  if (!Number.isFinite(v)) return v;
  if (spec.min != null && v < spec.min) v = spec.min;
  if (spec.max != null && v > spec.max) v = spec.max;
  if (spec.step) {
    const origin = spec.min != null ? spec.min : 0;
    v = origin + Math.round((v - origin) / spec.step) * spec.step;
    if (spec.min != null && v < spec.min) v = spec.min;
    if (spec.max != null && v > spec.max) v = spec.max;
  }
  return v;
}

function parseOptionalParamMm(raw) {
  const s = String(raw || '').trim();
  if (!s) return { empty: true, value: null };
  const v = evalParamExpressionSync(s);
  if (Number.isFinite(v)) return { empty: false, value: v };
  const n = bridge?.parseLenMm?.(s);
  if (Number.isFinite(n)) return { empty: false, value: n };
  return { empty: false, value: NaN };
}

function formatOptionalParamMm(v) {
  const n = optionalParamNumber(v);
  if (n == null) return '';
  return bridge?.fmtLen ? bridge.fmtLen(n) : String(n);
}

function writeParamMm(p, mm) {
  p.value = mm;
  p.expr = String(Number(mm.toFixed(6))) + 'mm';
}

function roundSliderNum(n) {
  return Number(Number(n).toFixed(6));
}

function refreshParamCard(card, p) {
  if (!card || !p) return;
  const range = resolvedSliderRange(p);
  const slider = card.querySelector('.v-par-slider');
  const valueEl = card.querySelector('.v-par-value');
  const exprEl = card.querySelector('.v-par-edit');
  if (slider) {
    slider.min = String(roundSliderNum(range.min));
    slider.max = String(roundSliderNum(range.max));
    slider.step = String(roundSliderNum(range.step || defaultSliderStep(p)));
    slider.value = String(roundSliderNum(p.value || 0));
  }
  if (valueEl) valueEl.textContent = bridge.fmtLen(p.value || 0);
  if (exprEl && document.activeElement !== exprEl) exprEl.value = p.expr || '';
}

let refreshParametersHud = null;

let paramWheelCommitTimer = 0;
let paramSliderDrag = null;

async function ensureParamLive() {
  const api = window.ChipCADParametric;
  if (!api?.beginLiveEdit) return false;
  if (api.liveEditActive?.()) return true;
  return await api.beginLiveEdit();
}

function previewParamLive(p) {
  window.ChipCADParametric?.previewParameters?.({ [p.name]: p.value }, { toast: false });
}

async function commitParamLive() {
  if (paramWheelCommitTimer) {
    clearTimeout(paramWheelCommitTimer);
    paramWheelCommitTimer = 0;
  }
  await window.ChipCADParametric?.commitLiveEdit?.({ toast: false });
}

function scheduleWheelCommit() {
  if (paramWheelCommitTimer) clearTimeout(paramWheelCommitTimer);
  paramWheelCommitTimer = setTimeout(() => {
    paramWheelCommitTimer = 0;
    commitParamLive().then(() => {
      saveV014Meta();
      if (typeof refreshParametersHud === 'function') refreshParametersHud();
    });
  }, 280);
}

function nudgeParamFromWheel(p, card, e) {
  const step = defaultSliderStep(p) * (e.shiftKey ? 0.1 : (e.ctrlKey || e.altKey) ? 10 : 1);
  const dir = e.deltaY < 0 ? 1 : -1;
  const next = snapParamValue((Number(p.value) || 0) + dir * step, p);
  if (Math.abs(next - (Number(p.value) || 0)) < 1e-9) return;
  writeParamMm(p, next);
  refreshParamCard(card, p);
  ensureParamLive().then((ok) => {
    if (!ok) return;
    previewParamLive(p);
    scheduleWheelCommit();
  });
}

function forwardViewportZoom(e) {
  const canvas = bridge?.renderer?.domElement || document.querySelector('#viewport canvas');
  if (!canvas) return;
  canvas.dispatchEvent(new WheelEvent('wheel', {
    deltaX: e.deltaX,
    deltaY: e.deltaY,
    deltaZ: e.deltaZ,
    deltaMode: e.deltaMode,
    clientX: e.clientX,
    clientY: e.clientY,
    screenX: e.screenX,
    screenY: e.screenY,
    ctrlKey: e.ctrlKey,
    shiftKey: e.shiftKey,
    altKey: e.altKey,
    metaKey: e.metaKey,
    bubbles: true,
    cancelable: true,
  }));
}

function onParametersHudWheel(e) {
  if (!v014Hud || v014Hud.classList.contains('hidden')) return;
  if (!v014Hud.querySelector('#v-par-list')) return;
  const t = e.target;
  if (!(t instanceof Element) || !v014Hud.contains(t)) return;
  const hit = t.closest('.v-par-slider, .v-par-value');
  if (hit) {
    e.preventDefault();
    e.stopImmediatePropagation();
    const card = hit.closest('.v-par-card');
    const idx = Number(card?.dataset.idx);
    const p = v014Meta.parameters?.[idx];
    if (p) nudgeParamFromWheel(p, card, e);
    return;
  }
  const ae = document.activeElement;
  if (ae && v014Hud.contains(ae) && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT' || ae.tagName === 'TEXTAREA')) {
    return;
  }
  e.preventDefault();
  e.stopImmediatePropagation();
  forwardViewportZoom(e);
}

function openParametersHud() {
  bridge.setHint('Parameters & Configs: Drag a slider to resize the model live. Set optional min, max, and step. Hover a slider or value and roll the wheel to nudge it.');
  showHud('Parameters & Configurations', `
    <div class="hud-row"><label class="hud-label">Config</label>
      <select id="v-cfg-sel" class="v-in"></select>
    </div>
    <div id="v-par-list" class="v-list v-par-list"></div>
    <div class="hud-row">
      <input id="v-par-name" class="v-in" placeholder="name" style="width:80px"/>
      <input id="v-par-expr" class="v-in" placeholder="e.g. width/2" style="flex:1"/>
      <button id="v-par-add" class="tb-btn primary">+</button>
    </div>
  `, () => {
    v014Hud.classList.add('v-par-open');
    const cfgSel = document.getElementById('v-cfg-sel');
    const renderAll = () => {
      refreshParametersHud = renderAll;
      recomputeParams();
      cfgSel.innerHTML = (v014Meta.configurations || []).map(c =>
        `<option value="${escapeHtml(c.name)}"${c.name === v014Meta.activeConfig ? ' selected' : ''}>${escapeHtml(c.name)}</option>`
      ).join('');
      const el = document.getElementById('v-par-list');
      el.innerHTML = (v014Meta.parameters || []).map((p, idx) => {
        const range = resolvedSliderRange(p);
        const step = range.step || defaultSliderStep(p);
        return `
        <div class="v-par-card" data-idx="${idx}">
          <div class="v-list-row">
            <strong class="v-par-name">${escapeHtml(p.name)}</strong>
            <input class="v-in v-par-edit" data-idx="${idx}" value="${escapeHtml(p.expr)}" />
            <span class="v-par-value" data-idx="${idx}" title="Hover and roll the wheel to change this value">${bridge.fmtLen(p.value || 0)}</span>
            <button class="mini-x" data-idx="${idx}">×</button>
          </div>
          <input class="v-par-slider" data-idx="${idx}" type="range" min="${roundSliderNum(range.min)}" max="${roundSliderNum(range.max)}" step="${roundSliderNum(step)}" value="${roundSliderNum(Number(p.value) || 0)}" title="Drag to change ${escapeHtml(p.name)}" />
          <div class="v-par-limits">
            <label>min <input class="v-in v-par-min" data-idx="${idx}" value="${escapeHtml(formatOptionalParamMm(p.min))}" placeholder="optional" /></label>
            <label>max <input class="v-in v-par-max" data-idx="${idx}" value="${escapeHtml(formatOptionalParamMm(p.max))}" placeholder="optional" /></label>
            <label>step <input class="v-in v-par-step" data-idx="${idx}" value="${escapeHtml(formatOptionalParamMm(p.step))}" placeholder="optional" /></label>
          </div>
        </div>`;
      }).join('');
      el.querySelectorAll('.v-par-edit').forEach(inp => {
        const applyParam = () => {
          const val = evalParamExpressionSync(inp.value);
          if (!Number.isFinite(val)) {
            window.ChipCADExpr?.showExprHint?.(inp, 'Invalid expression');
            return;
          }
          window.ChipCADExpr?.clearExprHint?.(inp);
          v014Meta.parameters[Number(inp.dataset.idx)].expr = inp.value;
          saveV014Meta();
          renderAll();
          window.ChipCADParametric?.onParametersEdited?.();
        };
        inp.onchange = applyParam;
        inp.onkeydown = (e) => {
          if (e.key === 'Enter') { e.preventDefault(); applyParam(); }
          else if (e.key === 'Escape') { e.preventDefault(); inp.value = inp.dataset.exprOrig ?? inp.value; window.ChipCADExpr?.clearExprHint?.(inp); }
        };
      });
      const bindLimit = (sel, key) => {
        el.querySelectorAll(sel).forEach(inp => {
          inp.addEventListener('focus', () => inp.select());
          inp.onchange = () => {
            const p = v014Meta.parameters[Number(inp.dataset.idx)];
            const parsed = parseOptionalParamMm(inp.value);
            if (!parsed.empty && !Number.isFinite(parsed.value)) {
              bridge.showToast('Invalid ' + key + ' value', true);
              renderAll();
              return;
            }
            if (parsed.empty) delete p[key];
            else p[key] = parsed.value;
            if (key === 'step' && p.step != null && !(p.step > 0)) {
              delete p.step;
              bridge.showToast('Step must be greater than zero', true);
            }
            saveV014Meta();
            renderAll();
          };
        });
      };
      bindLimit('.v-par-min', 'min');
      bindLimit('.v-par-max', 'max');
      bindLimit('.v-par-step', 'step');
      el.querySelectorAll('.v-par-slider').forEach(slider => {
        const idx = Number(slider.dataset.idx);
        const card = slider.closest('.v-par-card');
        slider.addEventListener('pointerdown', async (ev) => {
          ev.stopPropagation();
          const p = v014Meta.parameters[idx];
          paramSliderDrag = { idx, name: p?.name, start: p?.value };
          await ensureParamLive();
        });
        slider.addEventListener('input', async () => {
          const p = v014Meta.parameters[idx];
          if (!p) return;
          if (!window.ChipCADParametric?.liveEditActive?.()) await ensureParamLive();
          const mm = snapParamValue(Number(slider.value), p);
          writeParamMm(p, mm);
          refreshParamCard(card, p);
          previewParamLive(p);
        });
        const finishDrag = async () => {
          if (!paramSliderDrag || paramSliderDrag.idx !== idx) return;
          paramSliderDrag = null;
          await commitParamLive();
          saveV014Meta();
          renderAll();
        };
        slider.addEventListener('pointerup', finishDrag);
        slider.addEventListener('pointercancel', finishDrag);
        slider.addEventListener('change', async () => {
          if (paramSliderDrag && paramSliderDrag.idx === idx) { await finishDrag(); return; }
          if (window.ChipCADParametric?.liveEditActive?.()) {
            await commitParamLive();
            saveV014Meta();
            renderAll();
          }
        });
      });
      el.querySelectorAll('.mini-x').forEach(b => {
        b.onclick = () => { v014Meta.parameters.splice(Number(b.dataset.idx), 1); saveV014Meta(); renderAll(); window.ChipCADParametric?.onParametersEdited?.(); };
      });
    };
    cfgSel.onchange = async () => {
      if (window.ChipCADParametric?.liveEditActive?.()) {
        await commitParamLive();
      }
      v014Meta.activeConfig = cfgSel.value;
      const cfg = v014Meta.configurations.find(c => c.name === cfgSel.value);
      if (cfg?.overrides) {
        for (const [k, v] of Object.entries(cfg.overrides)) {
          const p = v014Meta.parameters.find(x => x.name === k);
          if (p) p.expr = v;
        }
      }
      saveV014Meta();
      renderAll();
      bridge.showToast(`Switched configuration to ${cfgSel.value}`);
      window.ChipCADParametric?.onParametersEdited?.();
    };
    const addParam = () => {
      let rawName = document.getElementById('v-par-name').value.trim();
      let expr = document.getElementById('v-par-expr').value.trim();
      if (!expr && rawName.includes('=')) {
        const parts = rawName.split('=');
        rawName = parts[0].trim();
        expr = parts.slice(1).join('=').trim();
      }
      const name = rawName.replace(/[^a-zA-Z0-9_]/g, '');
      if (!name) { bridge.showToast('Enter a parameter name', true); return; }
      if (!expr) expr = '10';
      const val = evalParamExpressionSync(expr);
      if (!Number.isFinite(val)) {
        const exprInp = document.getElementById('v-par-expr');
        window.ChipCADExpr?.showExprHint?.(exprInp, 'Invalid expression');
        bridge.showToast('Invalid parameter expression', true);
        return;
      }
      if (!Array.isArray(v014Meta.parameters)) v014Meta.parameters = [];
      const existing = v014Meta.parameters.find(p => p.name === name);
      if (existing) { existing.expr = expr; existing.value = val; }
      else v014Meta.parameters.push({ name, expr, value: val });
      setTimeout(() => window.ChipCADParametric?.onParametersEdited?.(), 0);
      document.getElementById('v-par-name').value = '';
      document.getElementById('v-par-expr').value = '';
      saveV014Meta();
      renderAll();
      bridge.showToast('Added parameter ' + name + ' = ' + bridge.fmtLen(val));
    };
    document.getElementById('v-par-add').onclick = addParam;
    const addOnEnter = (e) => { if (e.key === 'Enter') { e.preventDefault(); addParam(); } };
    document.getElementById('v-par-name').addEventListener('keydown', addOnEnter);
    document.getElementById('v-par-expr').addEventListener('keydown', addOnEnter);
    renderAll();
  });
}

function shopDrawingProject(pt, viewName) {
  const p = Array.isArray(pt) ? pt : [0, 0, 0];
  const name = String(viewName || '');
  if (name.indexOf('Front') === 0) return [p[0], p[2]];
  if (name.indexOf('Right') === 0) return [p[1], p[2]];
  if (name.indexOf('Iso') === 0) {
    const c30 = 0.8660254037844386, s30 = 0.5;
    return [(p[0] - p[1]) * c30, (p[0] + p[1]) * s30 * 0.5 + p[2] * 0.8660254];
  }
  return [p[0], p[1]];
}

function shopDrawingLabels(box, ox, oy, sc) {
  const list = (window.ChipCADTextLabels && window.ChipCADTextLabels.getLabels)
    ? window.ChipCADTextLabels.getLabels()
    : [];
  if (!list.length) return '';
  let out = '';
  let screenSlot = 0;
  for (const lab of list) {
    if (!lab || !lab.text) continue;
    const screenOnly = lab.kind === 'screen' || lab.leader === false;
    if (screenOnly && String(box.view.name || '').indexOf('Top') !== 0) continue;
    const uv = shopDrawingProject(lab.anchor, box.view.name);
    const ax = ox + (uv[0] - box.view.min_x) * sc;
    const ay = oy + (box.view.height - (uv[1] - box.view.min_y)) * sc;
    let tx = screenOnly ? (box.x + 12) : (ax + 18);
    let ty = screenOnly ? (box.y + 36 + screenSlot * 14) : (ay - 16);
    if (screenOnly) screenSlot += 1;
    tx = Math.max(box.x + 8, Math.min(tx, box.x + box.w - 72));
    ty = Math.max(box.y + 28, Math.min(ty, box.y + box.h - 16));
    if (lab.leader !== false && lab.kind !== 'screen') {
      out += `<line x1="${ax.toFixed(1)}" y1="${ay.toFixed(1)}" x2="${tx.toFixed(1)}" y2="${ty.toFixed(1)}" stroke="#0f172a" stroke-width="1"/>`;
      out += `<circle cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="2.2" fill="#0f172a"/>`;
    }
    const lines = String(lab.text).split(/\n/);
    lines.forEach((line, i) => {
      out += `<text x="${(tx + 3).toFixed(1)}" y="${(ty + i * 11).toFixed(1)}" font-family="sans-serif" font-size="10" fill="#0f172a">${escapeHtml(line)}</text>`;
    });
  }
  return out;
}

// ---- 31. 2D SHOP DRAWINGS (Orthographic Views + Title Block + Cut List/BOM + Print/SVG) ----
async function openDrawingsModal() {
  const data = await bridge.apiCall('/api/drawing/views', { method: 'GET', skipState: true });
  if (!data) return;
  const today = new Date().toLocaleDateString();
  const buildSheetSvg = (title, author, scale) => {
    const W = 1100, H = 760;
    const boxes = [
      { x: 40, y: 40, w: 480, h: 310, view: data.views[0] },   // Top
      { x: 560, y: 40, w: 500, h: 310, view: data.views[3] },  // Iso
      { x: 40, y: 380, w: 480, h: 250, view: data.views[1] },  // Front
      { x: 560, y: 380, w: 500, h: 250, view: data.views[2] }, // Right
    ];
    let svg = `<svg id="shop-sheet-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" style="background:#fff;border:1px solid #cbd5e1;border-radius:6px">`;
    svg += `<rect x="14" y="14" width="${W - 28}" height="${H - 28}" fill="none" stroke="#0f172a" stroke-width="2"/>`;
    for (const b of boxes) {
      svg += `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1"/>`;
      svg += `<text x="${b.x + 10}" y="${b.y + 20}" font-family="sans-serif" font-size="12" font-weight="700" fill="#334155">${escapeHtml(b.view.name)}</text>`;
      const pad = 34;
      const sc = Math.min((b.w - pad * 2) / b.view.width, (b.h - pad * 2) / b.view.height);
      const ox = b.x + (b.w - b.view.width * sc) * 0.5;
      const oy = b.y + (b.h - b.view.height * sc) * 0.5 + 8;
      svg += '<g stroke="#0f172a" stroke-width="1.15" stroke-linecap="round">';
      for (const l of b.view.lines) {
        const x1 = ox + (l[0] - b.view.min_x) * sc;
        const y1 = oy + (b.view.height - (l[1] - b.view.min_y)) * sc;
        const x2 = ox + (l[2] - b.view.min_x) * sc;
        const y2 = oy + (b.view.height - (l[3] - b.view.min_y)) * sc;
        svg += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`;
      }
      svg += '</g>';
      svg += shopDrawingLabels(b, ox, oy, sc);
      // Overall dimension annotation
      svg += `<text x="${b.x + b.w - 10}" y="${b.y + b.h - 10}" text-anchor="end" font-family="monospace" font-size="11" fill="#2563eb">${bridge.fmtLen(b.view.width)} × ${bridge.fmtLen(b.view.height)}</text>`;
    }
    // Title block
    svg += `<rect x="40" y="650" width="1020" height="86" fill="#f1f5f9" stroke="#0f172a" stroke-width="1.4"/>`;
    svg += `<text x="58" y="684" font-family="sans-serif" font-size="20" font-weight="700" fill="#0f172a">${escapeHtml(title)}</text>`;
    svg += `<text x="58" y="714" font-family="sans-serif" font-size="12" fill="#475569">ChipCAD v0.1.5 Shop Drawing · Author: ${escapeHtml(author)} · Date: ${today} · Scale: ${escapeHtml(scale)} · Units: ${bridge.getUnits()}</text>`;
    svg += '</svg>';
    return svg;
  };

  const bomRows = (data.bom || []).map(r => `
    <tr>
      <td>${escapeHtml(r.part_name)}</td>
      <td>${r.qty}</td>
      <td>${bridge.fmtLen(r.width_mm)} × ${bridge.fmtLen(r.depth_mm)} × ${bridge.fmtLen(r.height_mm)}</td>
      <td>${escapeHtml(r.material)}</td>
    </tr>
  `).join('');

  drawingModal.innerHTML = `
    <div class="v014-modal-card">
      <div class="v014-modal-head">
        <strong>Shop Drawing Sheet &amp; Cut List</strong>
        <div style="display:flex;gap:8px;align-items:center">
          <input id="dr-title" class="v-in" value="${escapeHtml(data.project_name || 'ChipCAD Project')}" style="width:180px"/>
          <input id="dr-author" class="v-in" value="Chip Brown" style="width:120px"/>
          <input id="dr-scale" class="v-in" value="Auto Fit" style="width:80px"/>
          <button id="dr-export-svg" class="tb-btn primary">Export SVG</button>
          <button id="dr-print" class="tb-btn chip-btn">Print / PDF</button>
          <button id="dr-close" class="hud-close">×</button>
        </div>
      </div>
      <div id="dr-svg-wrap" style="padding:12px"></div>
      <div style="padding:0 12px 14px">
        <div class="hud-label" style="margin-bottom:6px">Cut List / Bill of Materials (BOM)</div>
        <table class="v-bom-table">
          <thead><tr><th>Part</th><th>Qty</th><th>Dimensions (W × D × H)</th><th>Material</th></tr></thead>
          <tbody>${bomRows || '<tr><td colspan="4">No visible parts</td></tr>'}</tbody>
        </table>
      </div>
    </div>
  `;
  drawingModal.classList.remove('hidden');

  const refreshSvg = () => {
    document.getElementById('dr-svg-wrap').innerHTML = buildSheetSvg(
      document.getElementById('dr-title').value,
      document.getElementById('dr-author').value,
      document.getElementById('dr-scale').value
    );
  };
  refreshSvg();
  document.getElementById('dr-title').oninput = refreshSvg;
  document.getElementById('dr-author').oninput = refreshSvg;
  document.getElementById('dr-scale').oninput = refreshSvg;
  document.getElementById('dr-close').onclick = () => { drawingModal.classList.add('hidden'); bridge.setTool('select'); };
  document.getElementById('dr-print').onclick = () => window.print();
  document.getElementById('dr-export-svg').onclick = () => {
    const svg = document.getElementById('dr-svg-wrap').innerHTML;
    const blob = new Blob([svg], { type: 'image/svg+xml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (document.getElementById('dr-title').value || 'shop-drawing') + '.svg';
    a.click();
  };
}

// ============================================================================
// VIEWPORT CLICK & VCB HANDLERS FOR v0.1.4 TOOLS
// ============================================================================
async function handleViewportClick(tool, facePick, worldPt) {
  if (tool === 'text_3d') {
    const origin = (facePick && facePick.point) || worldPt;
    if (!origin) return true;
    const origEl = document.getElementById('v-tx-orig');
    if (origEl) origEl.value = origin.map(v => Number(v).toFixed(2)).join(', ');
    await place3DText(origin);
    return true;
  }
  if (tool === 'shell' && shellState) {
    // Face clicks are handled by the Shell capture-phase pointer handler (multi-face toggle)
    return true;
  }
  if (tool === 'hole_wizard' && facePick) {
    await placeHoleAt(facePick);
    return true;
  }
  if (tool === 'align' && facePick) {
    if (alignState.step === 1) {
      alignState = { step: 2, srcPartId: facePick.partId, srcPt: facePick.point, srcN: facePick.normal };
      const el = document.getElementById('v-al-status');
      if (el) el.textContent = 'Step 2: Now click TARGET face on Part B.';
      bridge.showToast('Source face picked — now click Target face on Part B');
      return true;
    } else if (alignState.step === 2) {
      const flip = !!document.getElementById('v-al-flip')?.checked;
      const res = await bridge.apiCall('/api/parts/align', {
        method: 'POST',
        body: {
          source_id: alignState.srcPartId,
          source_point: alignState.srcPt,
          source_normal: alignState.srcN,
          target_point: facePick.point,
          target_normal: facePick.normal,
          flip,
        },
      });
      alignState = { step: 1, srcPartId: null, srcPt: null, srcN: null };
      const el = document.getElementById('v-al-status');
      if (el) el.textContent = 'Aligned! Click a new Source face to align another part.';
      if (res) bridge.showToast('Parts aligned flush');
      return true;
    }
  }
  if (tool === 'protractor' && worldPt) {
    protractorPts.push(worldPt);
    if (protractorPts.length === 1) {
      bridge.showToast('Protractor pivot set — click reference direction');
    } else if (protractorPts.length === 2) {
      const [p0, p1] = protractorPts;
      const ang = parseHudNumber('v-pr-ang', 45) * Math.PI / 180;
      const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
      const baseAng = Math.atan2(dy, dx);
      const a = baseAng + ang;
      bridge.addConstructionGuide(p0, [Math.cos(a), Math.sin(a), 0], `${(ang * 180 / Math.PI).toFixed(1)}°`);
      protractorPts = [];
      bridge.showToast('Placed angled construction guide');
    }
    return true;
  }
  return false;
}

// SketchUp-style 3x / *3 / /3 array typing right after Move+Copy or Rotate+Copy!
async function handleVcb(raw) {
  const m = raw.trim().match(/^(\*|x|X|\/)?\s*(\d+)\s*(x|X)?$/);
  if (!m) return false;
  const isDiv = m[1] === '/';
  const isMul = m[1] === '*' || m[1] === 'x' || m[1] === 'X' || m[3] === 'x' || m[3] === 'X';
  if (!isDiv && !isMul) return false;
  const n = parseInt(m[2], 10);
  if (!Number.isFinite(n) || n < 2 || n > 32) return false;

  if (lastMoveCopyInfo) {
    const { partId, dx, dy, dz } = lastMoveCopyInfo;
    const sx = isDiv ? dx / n : dx;
    const sy = isDiv ? dy / n : dy;
    const sz = isDiv ? dz / n : dz;
    // Create remaining copies via pattern_3d path
    const pts = [[0, 0, 0]];
    for (let i = 1; i < n; i++) {
      const step = isDiv ? i : i + 1;
      pts.push([sx * step, sy * step, sz * step]);
    }
    const res = await bridge.apiCall('/api/parts/pattern', {
      method: 'POST',
      body: { part_id: partId, mode: 'path', path_points: pts },
    });
    if (res) bridge.showToast(`Created ${isDiv ? '/' + n : n + 'x'} linear array`);
    lastMoveCopyInfo = null;
    return true;
  }
  if (lastRotCopyInfo) {
    const { partId, pivot, axis, angleDeg } = lastRotCopyInfo;
    const res = await bridge.apiCall('/api/parts/pattern', {
      method: 'POST',
      body: {
        part_id: partId, mode: 'circular', count_x: n,
        axis_origin: pivot, axis_dir: axis,
        total_angle_deg: isDiv ? angleDeg : angleDeg * (n - 1),
      },
    });
    if (res) bridge.showToast(`Created ${isDiv ? '/' + n : n + 'x'} radial array`);
    lastRotCopyInfo = null;
    return true;
  }
  return false;
}

function handleStateApplied() {
  renderConstructionGeom();
  sync2DLabels();
  if (shellState) {
    const exists = bridge?.getState?.()?.parts?.some(p => p.id === shellState.partId);
    if (exists) renderShellPreview();
    else clearShellPreview();
  }
}

function sync2DLabels() {
  if (!labelGroup || !bridge) return;
  const labels = v014Meta.labels2d || [];
  if (!labels.length) {
    if (labelGroup.childElementCount) labelGroup.innerHTML = '';
    return;
  }
  labelGroup.innerHTML = '';
  for (const l of labels) {
    const screen = bridge.projectToScreen(l.point);
    if (!screen) continue;
    const el = document.createElement('div');
    el.className = 'v014-callout';
    el.style.left = screen.x + 'px';
    el.style.top = screen.y + 'px';
    el.textContent = l.text;
    // View panel: expose the 3D anchor (and optional normal) for solid back-side occlusion
    if (Array.isArray(l.point)) { el.dataset.lx = l.point[0]; el.dataset.ly = l.point[1]; el.dataset.lz = l.point[2]; }
    { const pid = l.partId ?? l.part_id; if (pid != null) el.dataset.partId = pid; else delete el.dataset.partId;
      const pids = l.partIds ?? l.part_ids; if (Array.isArray(pids)) el.dataset.partIds = pids.join(','); else delete el.dataset.partIds; }
    if (Array.isArray(l.normal)) { el.dataset.nx = l.normal[0]; el.dataset.ny = l.normal[1]; el.dataset.nz = l.normal[2]; }
    labelGroup.appendChild(el);
  }
}


// ---- Artwork & 3D V-Carve HUD (TTF Text + Single-Line Vectors) ----
function openArtworkHud() {
  const st = bridge.getState();
  const parts = (st && st.parts) || [];
  const selId = bridge.getSelectedPartId ? bridge.getSelectedPartId() : (parts[0]?.id || '');
  const partOpts = parts.map(p =>
    '<option value="' + p.id + '"' + (p.id === selId ? ' selected' : '') + '>' + (p.name || p.id) + '</option>'
  ).join('');

  showHud('Artwork & 3D V-Carve', `
    <div style="font-size:11px;color:var(--muted);margin-bottom:6px">Non-structural surface text & vector linework with 3D V-groove simulation (exports cleanly to ChipCAM Artwork CAM).</div>
    <div class="v14-row"><label>Part</label><select id="art-part">${partOpts}</select></div>
    <div class="v14-row"><label>Type</label>
      <select id="art-kind">
        <option value="text">Text (TrueType Font)</option>
        <option value="vector">Vector Line / Path</option>
      </select>
    </div>
    <div id="art-text-fields">
      <div class="v14-row"><label>Text</label><input id="art-text" type="text" value="Hello" /></div>
      <div class="v14-row"><label>Font</label>
        <select id="art-font">
          <option value="Crimson Text SemiBold">Crimson Text SemiBold</option>
          <option value="Crimson Text">Crimson Text Regular</option>
          <option value="Liberation Serif">Liberation Serif</option>
          <option value="Liberation Sans">Liberation Sans</option>
        </select>
      </div>
      <div class="v14-row"><label>Height (mm)</label><input id="art-h" type="text" inputmode="decimal" step="1" value="30" /></div>
      <div class="v14-row"><label>Pos X / Y</label><input id="art-x" type="text" inputmode="decimal" step="1" value="76" style="width:62px" /><input id="art-y" type="text" inputmode="decimal" step="1" value="100" style="width:62px" /></div>
      <div class="v14-row"><label>Rotate (°)</label><input id="art-rot" type="text" inputmode="decimal" step="15" value="0" /></div>
    </div>
    <div id="art-vec-fields" style="display:none">
      <div class="v14-row"><label>Start X / Y</label><input id="art-x0" type="text" inputmode="decimal" step="1" value="20" style="width:62px" /><input id="art-y0" type="text" inputmode="decimal" step="1" value="50" style="width:62px" /></div>
      <div class="v14-row"><label>End X / Y</label><input id="art-x1" type="text" inputmode="decimal" step="1" value="130" style="width:62px" /><input id="art-y1" type="text" inputmode="decimal" step="1" value="50" style="width:62px" /></div>
      <div class="v14-row"><label>Line Depth</label><input id="art-ldepth" type="text" inputmode="decimal" step="0.25" value="2.5" /></div>
    </div>
    <div class="v14-row"><label>V-Bit (°)</label>
      <select id="art-vang"><option value="90">90° V-Bit</option><option value="60">60° V-Bit</option></select>
    </div>
    <div class="v14-row"><label>Max Depth</label><input id="art-maxd" type="text" inputmode="decimal" step="0.5" value="8.0" /></div>
    <div class="v14-row"><label>Inlay Color</label><input id="art-col" type="color" value="#14100c" /></div>
    <div class="v14-actions">
      <button id="art-apply" class="primary">Add Artwork</button>
      <button id="art-close">Close</button>
    </div>
  `);

  const kindSel = document.getElementById('art-kind');
  kindSel?.addEventListener('change', () => {
    const isTxt = kindSel.value === 'text';
    document.getElementById('art-text-fields').style.display = isTxt ? '' : 'none';
    document.getElementById('art-vec-fields').style.display = isTxt ? 'none' : '';
  });
  document.getElementById('art-close')?.addEventListener('click', () => hideHud());
  document.getElementById('art-apply')?.addEventListener('click', async () => {
    const partId = document.getElementById('art-part')?.value;
    const part = parts.find(p => p.id === partId);
    if (!part) return;
    const zTop = (part.bbox_max && part.bbox_max[2] != null) ? part.bbox_max[2] : 12.0;
    const vAng = Number.isFinite(evalNumberOrNaN(document.getElementById('art-vang')?.value || '90')) ? evalNumberOrNaN(document.getElementById('art-vang')?.value || '90') : 90;
    const maxD = Number.isFinite(evalNumberOrNaN(document.getElementById('art-maxd')?.value || '8')) ? evalNumberOrNaN(document.getElementById('art-maxd')?.value || '8') : 8;
    const col = document.getElementById('art-col')?.value || '#14100c';
    const isTxt = kindSel?.value === 'text';
    let items = [];
    let label = 'Artwork';
    if (isTxt) {
      const txt = document.getElementById('art-text')?.value || 'Hello';
      label = 'Text: ' + txt;
      items.push({
        kind: 'text',
        text: txt,
        font: document.getElementById('art-font')?.value || 'Crimson Text SemiBold',
        height_mm: Number.isFinite(bridge.parseLenMm(document.getElementById('art-h')?.value || '30')) ? bridge.parseLenMm(document.getElementById('art-h')?.value || '30') : 30,
        x: Number.isFinite(bridge.parseLenMm(document.getElementById('art-x')?.value || '76')) ? bridge.parseLenMm(document.getElementById('art-x')?.value || '76') : 76,
        y: Number.isFinite(bridge.parseLenMm(document.getElementById('art-y')?.value || '100')) ? bridge.parseLenMm(document.getElementById('art-y')?.value || '100') : 100,
        rotation_deg: Number.isFinite(evalNumberOrNaN(document.getElementById('art-rot')?.value || '0')) ? evalNumberOrNaN(document.getElementById('art-rot')?.value || '0') : 0,
        align: 'center',
      });
    } else {
      const x0 = Number.isFinite(bridge.parseLenMm(document.getElementById('art-x0')?.value || '20')) ? bridge.parseLenMm(document.getElementById('art-x0')?.value || '20') : 20;
      const y0 = Number.isFinite(bridge.parseLenMm(document.getElementById('art-y0')?.value || '50')) ? bridge.parseLenMm(document.getElementById('art-y0')?.value || '50') : 50;
      const x1 = Number.isFinite(bridge.parseLenMm(document.getElementById('art-x1')?.value || '130')) ? bridge.parseLenMm(document.getElementById('art-x1')?.value || '130') : 130;
      const y1 = Number.isFinite(bridge.parseLenMm(document.getElementById('art-y1')?.value || '50')) ? bridge.parseLenMm(document.getElementById('art-y1')?.value || '50') : 50;
      const ld = Number.isFinite(bridge.parseLenMm(document.getElementById('art-ldepth')?.value || '2.5')) ? bridge.parseLenMm(document.getElementById('art-ldepth')?.value || '2.5') : 2.5;
      label = 'Vector Line';
      items.push({ kind: 'vector', points: [[x0, y0], [x1, y1]], closed: false, depth_mm: ld });
    }
    const res = await bridge.apiCall('/api/parts/' + partId + '/artwork', {
      method: 'POST',
      body: {
        label,
        plane_origin: [0, 0, zTop],
        u_axis: [1, 0, 0],
        v_axis: [0, 1, 0],
        normal: [0, 0, 1],
        v_angle_deg: vAng,
        max_depth_mm: maxD,
        line_depth_mm: 2.5,
        inlay_color: col,
        items,
      },
    });
    if (res && res.state && bridge.applyState) bridge.applyState(res.state);
  });
}
