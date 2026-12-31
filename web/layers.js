// ChipCAD Layers (SketchUp Tags-style): show/hide groups of Parts, Subparts, and faces.
// Stored in scene_meta.layers so .chipcad files stay backward compatible.
(function () {
'use strict';

const LS_KEY = 'chipcad.layersPanel';
const DEFAULT_ID = 'layer_default';
const PALETTE = ['#4f86c6', '#e07a5f', '#5fa777', '#d4a24c', '#8e7cc3', '#4ea8a8', '#c96b8b', '#7a8fa6'];

function boot() {
  const C = window.ChipCAD;
  if (!C || !C.scene || !document.getElementById('cv-scenes-panel')) { setTimeout(boot, 60); return; }
  init(C);
}

function loadLocal() {
  try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {}; } catch (_) { return {}; }
}

function defaultLayer() {
  return { id: DEFAULT_ID, name: 'Default', color: '#94a3b8', visible: true };
}

function emptyAssign() {
  return { parts: {}, subparts: {}, faces: {} };
}

function init(C) {
  const saved = loadLocal();
  const ui = { collapsed: !!saved.collapsed };
  function persistLocal() {
    try { localStorage.setItem(LS_KEY, JSON.stringify({ collapsed: ui.collapsed })); } catch (_) {}
  }

  const EYE_ON = '<svg class="cvp-eye" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg class="cvp-eye cvp-eye-off" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

  const panel = document.createElement('div');
  panel.id = 'cv-layers-panel';
  panel.className = 'cv-view-panel cv-layers-panel';
  panel.setAttribute('aria-label', 'Layers');
  panel.innerHTML = [
    '<div class="cvp-head cvp-layers-head" id="cvp-layers-head" title="Collapse / expand Layers">',
    '  <span class="cvp-title">Layers <span class="cvp-layers-count" id="cvp-layers-count">(1)</span></span>',
    '  <span class="cvp-layers-actions">',
    '    <button type="button" class="cvp-save" id="cvp-layer-add" title="Add a layer">+ Add</button>',
    '    <button type="button" class="cvp-collapse" id="cvp-layers-collapse" title="Collapse / expand Layers" aria-label="Collapse / expand Layers">&#9662;</button>',
    '  </span>',
    '</div>',
    '<div class="cvp-body" id="cvp-layers-body">',
    '  <div class="cvp-layers-hint">New geometry goes on the active layer. Click a name to make it active.</div>',
    '  <div class="cvp-layers-list" id="cvp-layers-list"></div>',
    '  <div class="cvp-layers-assign-row">',
    '    <button type="button" class="cvp-save" id="cvp-layer-assign" title="Assign the selected Parts, Subparts, or faces to the active layer">Assign selection</button>',
    '  </div>',
    '</div>',
  ].join('\n');

  const scenesPanel = document.getElementById('cv-scenes-panel');
  const viewPanel = document.getElementById('cv-view-panel');
  if (scenesPanel) scenesPanel.insertAdjacentElement('beforebegin', panel);
  else if (viewPanel) viewPanel.insertAdjacentElement('afterend', panel);
  else document.body.appendChild(panel);

  const style = document.createElement('style');
  style.id = 'cv-layers-style';
  style.textContent = [
    '#cv-layers-panel { width: 164px; }',
    '#cv-layers-panel .cvp-layers-head { cursor: pointer; gap: 4px; }',
    '#cv-layers-panel .cvp-layers-actions { display: inline-flex; align-items: center; gap: 3px; }',
    '#cv-layers-panel .cvp-layers-count { font-weight: 600; color: var(--muted, #64748b); }',
    '#cv-layers-panel.collapsed .cvp-body { display: none; }',
    '#cv-layers-panel .cvp-layers-hint { font-size: 10px; line-height: 1.3; color: var(--muted, #64748b); margin: 1px 1px 4px; }',
    '#cv-layers-panel .cvp-layers-list { max-height: min(28vh, 220px); overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }',
    '#cv-layers-panel .cvp-layer-row { display: flex; align-items: center; gap: 3px; padding: 2px 1px; border-radius: 4px; }',
    '#cv-layers-panel .cvp-layer-row:hover { background: var(--accent-soft, #eff6ff); }',
    '#cv-layers-panel .cvp-layer-row.active { background: var(--accent-soft, #dbeafe); }',
    '#cv-layers-panel .cvp-layer-row.off .cvp-layer-name { color: var(--muted, #64748b); }',
    '#cv-layers-panel .cvp-layer-eye { border: none; background: transparent; padding: 0; cursor: pointer; display: inline-flex; color: var(--accent, #2563eb); }',
    '#cv-layers-panel .cvp-layer-row.off .cvp-layer-eye { color: var(--muted, #94a3b8); opacity: 0.65; }',
    '#cv-layers-panel .cvp-layer-swatch { width: 11px; height: 11px; border-radius: 2px; border: 1px solid rgba(15,23,42,0.25); padding: 0; cursor: pointer; flex: none; }',
    '#cv-layers-panel .cvp-layer-name { flex: 1; min-width: 0; text-align: left; border: none; background: transparent; color: var(--text); font-size: 11.5px; padding: 1px 2px; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
    '#cv-layers-panel .cvp-layer-active { font-size: 9px; font-weight: 700; color: var(--accent, #2563eb); }',
    '#cv-layers-panel .cvp-layer-del { border: none; background: transparent; color: var(--muted, #94a3b8); cursor: pointer; font-size: 13px; line-height: 1; padding: 0 2px; }',
    '#cv-layers-panel .cvp-layer-del:hover { color: #dc2626; }',
    '#cv-layers-panel .cvp-layers-assign-row { margin-top: 5px; }',
    '#cv-layers-panel .cvp-layers-assign-row .cvp-save { width: 100%; }',
    '#cv-layers-panel .cvp-rename-input { width: 100%; box-sizing: border-box; font-size: 11px; padding: 1px 3px; border: 1px solid var(--accent, #2563eb); border-radius: 4px; background: var(--panel, #fff); color: var(--text); }',
    'html:is([data-theme="dark"], [data-theme="slate-blue"]) #cv-layers-panel .cvp-layer-row.active { background: rgba(59, 130, 246, 0.22); }',
  ].join('\n');
  document.head.appendChild(style);

  for (const ev of ['pointerdown', 'pointerup', 'mousedown', 'wheel', 'dblclick', 'contextmenu']) {
    panel.addEventListener(ev, (e) => e.stopPropagation());
  }

  const $ = (id) => document.getElementById(id);
  let renamingId = null;
  let lastSig = '';
  let knownPartIds = null;
  let knownProject = null;
  let pendingSketchLayer = null;

  function sceneMeta() {
    const st = C.getState();
    return (st && st.scene_meta && typeof st.scene_meta === 'object') ? st.scene_meta : {};
  }

  function layersState() {
    const m = sceneMeta();
    const raw = (m.layers && typeof m.layers === 'object') ? m.layers : {};
    const items = Array.isArray(raw.items) ? raw.items.filter(l => l && l.id && l.name) : [];
    if (!items.some(l => l.id === DEFAULT_ID)) items.unshift(defaultLayer());
    for (const l of items) {
      if (typeof l.visible !== 'boolean') l.visible = true;
      if (!l.color) l.color = l.id === DEFAULT_ID ? '#94a3b8' : PALETTE[items.indexOf(l) % PALETTE.length];
    }
    const assign = (raw.assign && typeof raw.assign === 'object') ? raw.assign : emptyAssign();
    assign.parts = (assign.parts && typeof assign.parts === 'object') ? assign.parts : {};
    assign.subparts = (assign.subparts && typeof assign.subparts === 'object') ? assign.subparts : {};
    assign.faces = (assign.faces && typeof assign.faces === 'object') ? assign.faces : {};
    let active = raw.active;
    if (!items.some(l => l.id === active)) active = DEFAULT_ID;
    return { items, active, assign };
  }

  async function writeLayers(next, rebuild) {
    const st = C.getState();
    if (!st) return;
    const cur = (st.scene_meta && typeof st.scene_meta === 'object') ? { ...st.scene_meta } : {};
    cur.layers = {
      items: next.items.map(l => ({ id: l.id, name: l.name, color: l.color, visible: !!l.visible })),
      active: next.active,
      assign: {
        parts: { ...next.assign.parts },
        subparts: { ...next.assign.subparts },
        faces: { ...next.assign.faces },
      },
    };
    st.scene_meta = cur;
    try {
      await fetch('/api/scene/meta', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cur) });
    } catch (_) {}
    render(true);
    if (rebuild !== false && C.rebuildScene) C.rebuildScene();
    const sel = C.getSelectedPartId && C.getSelectedPartId();
    if (sel && !partLayerVisible(sel) && C.clearSelection) C.clearSelection();
  }

  function layerById(id) {
    return layersState().items.find(l => l.id === id) || null;
  }

  function layerVisible(id) {
    const l = layerById(id || DEFAULT_ID);
    return !l || l.visible !== false;
  }

  function partLayerId(partId) {
    const a = layersState().assign.parts[String(partId)];
    return a || DEFAULT_ID;
  }

  function subpartLayerId(asmId) {
    const a = layersState().assign.subparts[String(asmId)];
    return a || DEFAULT_ID;
  }

  function faceLayerId(partId, faceIndex) {
    const key = String(partId) + ':' + String(faceIndex);
    const a = layersState().assign.faces[key];
    return a || partLayerId(partId);
  }

  function ancestorSubpartsVisible(partId) {
    const H = C.getHierarchy && C.getHierarchy();
    if (!H) return true;
    let cur = H.hierParent(H.pk(partId));
    let guard = 0;
    while (cur && guard++ < 1000) {
      if (H.isAsmKey(cur)) {
        const id = cur.slice(2);
        if (!layerVisible(subpartLayerId(id))) return false;
      }
      cur = H.hierParent(cur);
    }
    return true;
  }

  function partLayerVisible(partId) {
    if (!layerVisible(partLayerId(partId))) return false;
    return ancestorSubpartsVisible(partId);
  }

  function faceVisible(partId, faceIndex) {
    return partLayerVisible(partId) && layerVisible(faceLayerId(partId, faceIndex));
  }

  function filterMeshForPart(partId, mesh) {
    if (!mesh || !mesh.indices || !mesh.tri_faces) return mesh;
    const st = layersState();
    const hasFaceAssign = Object.keys(st.assign.faces).some(k => k.startsWith(String(partId) + ':'));
    if (!hasFaceAssign) return mesh;
    const keepIdx = [];
    const keepFaces = [];
    const n = Math.min(mesh.tri_faces.length, Math.floor(mesh.indices.length / 3));
    for (let t = 0; t < n; t++) {
      const fi = mesh.tri_faces[t];
      if (!faceVisible(partId, fi)) continue;
      keepIdx.push(mesh.indices[t * 3], mesh.indices[t * 3 + 1], mesh.indices[t * 3 + 2]);
      keepFaces.push(fi);
    }
    if (keepIdx.length === mesh.indices.length) return mesh;
    return {
      positions: mesh.positions,
      normals: mesh.normals,
      indices: keepIdx,
      tri_faces: keepFaces,
      edges: mesh.edges,
      groups: mesh.groups,
    };
  }

  function ensureAssignments(st, createdLayer) {
    const next = layersState();
    let dirty = false;
    const ids = new Set(((st && st.parts) || []).map(p => String(p.id)));
    if (!knownPartIds) {
      for (const id of ids) {
        if (!next.assign.parts[id]) { next.assign.parts[id] = DEFAULT_ID; dirty = true; }
      }
      knownPartIds = ids;
    } else {
      const layer = createdLayer || pendingSketchLayer || next.active || DEFAULT_ID;
      for (const id of ids) {
        if (!knownPartIds.has(id) && !next.assign.parts[id]) {
          next.assign.parts[id] = layer;
          dirty = true;
        }
      }
      for (const id of Object.keys(next.assign.parts)) {
        if (!ids.has(id)) { delete next.assign.parts[id]; dirty = true; }
      }
      for (const key of Object.keys(next.assign.faces)) {
        const pid = key.split(':')[0];
        if (!ids.has(pid)) { delete next.assign.faces[key]; dirty = true; }
      }
      knownPartIds = ids;
      pendingSketchLayer = null;
    }
    if (!sceneMeta().layers) dirty = true;
    return dirty ? next : null;
  }

  function onApplyState(st) {
    st = st || C.getState();
    const proj = st && st.project_name;
    if (proj !== knownProject) {
      knownPartIds = null;
      knownProject = proj;
    }
    const dirty = ensureAssignments(st);
    if (dirty) writeLayers(dirty, false);
    else render(false);
  }

  function uniqueName(base) {
    const taken = new Set(layersState().items.map(l => String(l.name).toLowerCase()));
    let nm = base, n = 2;
    while (taken.has(nm.toLowerCase())) nm = base + ' ' + (n++);
    return nm;
  }

  function newId() {
    return 'ly_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  async function addLayer(name) {
    const next = layersState();
    const layer = {
      id: newId(),
      name: uniqueName(String(name || 'Layer').trim() || 'Layer'),
      color: PALETTE[next.items.length % PALETTE.length],
      visible: true,
    };
    next.items.push(layer);
    next.active = layer.id;
    renamingId = layer.id;
    await writeLayers(next, false);
    if (C.showToast) C.showToast('Added layer "' + layer.name + '"');
    return layer;
  }

  async function renameLayer(id, name) {
    name = String(name || '').trim();
    renamingId = null;
    if (!name || id === DEFAULT_ID) { render(true); return; }
    const next = layersState();
    const l = next.items.find(x => x.id === id);
    if (l) l.name = name;
    await writeLayers(next, false);
  }

  async function setActive(id) {
    const next = layersState();
    if (!next.items.some(l => l.id === id)) return;
    next.active = id;
    await writeLayers(next, false);
  }

  async function toggleVisible(id) {
    const next = layersState();
    const l = next.items.find(x => x.id === id);
    if (!l) return;
    l.visible = !l.visible;
    await writeLayers(next, true);
  }

  async function setColor(id, color) {
    const next = layersState();
    const l = next.items.find(x => x.id === id);
    if (!l || !color) return;
    l.color = color;
    await writeLayers(next, false);
  }

  async function deleteLayer(id) {
    if (id === DEFAULT_ID) return;
    const next = layersState();
    const gone = next.items.find(l => l.id === id);
    if (!gone) return;
    next.items = next.items.filter(l => l.id !== id);
    if (next.active === id) next.active = DEFAULT_ID;
    for (const [k, v] of Object.entries(next.assign.parts)) if (v === id) next.assign.parts[k] = DEFAULT_ID;
    for (const [k, v] of Object.entries(next.assign.subparts)) if (v === id) next.assign.subparts[k] = DEFAULT_ID;
    for (const [k, v] of Object.entries(next.assign.faces)) if (v === id) next.assign.faces[k] = DEFAULT_ID;
    await writeLayers(next, true);
    if (C.showToast) C.showToast('Deleted layer "' + gone.name + '" (contents moved to Default)');
  }

  function selectedTargets() {
    const faces = [];
    const face = C.getSelectedFace && C.getSelectedFace();
    if (face && face.partId != null && face.faceIndex != null) faces.push(face);
    const extra = C.getSelectedFaces && C.getSelectedFaces();
    if (Array.isArray(extra)) {
      for (const f of extra) {
        if (f && f.partId != null && f.faceIndex != null && !faces.some(x => x.partId === f.partId && x.faceIndex === f.faceIndex)) faces.push(f);
      }
    }
    const H = C.getHierarchy && C.getHierarchy();
    const subparts = [];
    const parts = [];
    const asmKey = C.getSelectedAsmKey && C.getSelectedAsmKey();
    if (asmKey && H && H.isAsmKey(asmKey)) subparts.push(asmKey.slice(2));
    const sel = C.getSelectedPartId && C.getSelectedPartId();
    if (sel) parts.push(sel);
    return { faces, subparts, parts };
  }

  async function assignSelection(layerId) {
    const next = layersState();
    const id = layerId || next.active || DEFAULT_ID;
    if (!next.items.some(l => l.id === id)) return false;
    const t = selectedTargets();
    let n = 0;
    const labelsApi = window.ChipCADTextLabels;
    if (labelsApi && labelsApi.getSelectedId && labelsApi.getSelectedId() && labelsApi.assignSelectedLayer) {
      if (labelsApi.assignSelectedLayer(id)) n++;
    }
    if (t.faces.length) {
      for (const f of t.faces) { next.assign.faces[String(f.partId) + ':' + String(f.faceIndex)] = id; n++; }
    } else if (t.subparts.length) {
      for (const sid of t.subparts) { next.assign.subparts[String(sid)] = id; n++; }
    } else {
      for (const pid of t.parts) { next.assign.parts[String(pid)] = id; n++; }
    }
    const refApi = window.ChipCADRefImages;
    const refSel = refApi && refApi.getState && refApi.getState().selectedId;
    if (refSel && typeof refApi.assignLayer === 'function') {
      await refApi.assignLayer(refSel, id);
      n++;
    }
    if (!n) {
      if (C.showToast) C.showToast('Select a Part, Subpart, face, or reference image to assign', true);
      return false;
    }
    await writeLayers(next, true);
    try { window.ChipCADHistoryOps?.recordOp?.('layers', { layer_id: id, count: n, parts: t.parts, faces: t.faces, subparts: t.subparts }, { label: 'Layers assignment' }); } catch (_) {}
    const layer = next.items.find(l => l.id === id);
    if (C.showToast) C.showToast('Assigned ' + n + ' item' + (n === 1 ? '' : 's') + ' to "' + (layer ? layer.name : 'layer') + '"');
    return true;
  }

  function ensureNamedLayer(name) {
    const next = layersState();
    const want = String(name || '').trim();
    if (!want) return DEFAULT_ID;
    const lower = want.toLowerCase();
    if (lower === '0' || lower === 'layer0' || lower === 'layer 0' || lower === 'untagged' || lower === 'default') return DEFAULT_ID;
    const found = next.items.find(l => String(l.name).toLowerCase() === lower);
    if (found) return found.id;
    const layer = {
      id: newId(),
      name: want,
      color: PALETTE[next.items.length % PALETTE.length],
      visible: true,
    };
    next.items.push(layer);
    // Caller writes later.
    const st = C.getState();
    if (st) {
      const cur = (st.scene_meta && typeof st.scene_meta === 'object') ? { ...st.scene_meta } : {};
      cur.layers = { items: next.items, active: next.active, assign: next.assign };
      st.scene_meta = cur;
    }
    return layer.id;
  }

  async function ingestImportedTags(tags, partIds) {
    const names = Array.isArray(tags) ? tags : [];
    const st = C.getState();
    const parts = (st && st.parts) || [];
    const hier = st && st.scene_meta && st.scene_meta.partHierarchy;
    const assemblies = hier && Array.isArray(hier.assemblies) ? hier.assemblies : [];
    for (const name of names) ensureNamedLayer(name);
    for (const part of parts) if (part && part.layer) ensureNamedLayer(part.layer);
    for (const asm of assemblies) if (asm && asm.layer) ensureNamedLayer(asm.layer);
    const after = layersState();
    const wanted = new Set((Array.isArray(partIds) ? partIds : (partIds ? [partIds] : [])).map(String));
    let mapped = 0;
    for (const part of parts) {
      if (!part || !part.id || !part.layer) continue;
      if (wanted.size && !wanted.has(String(part.id))) continue;
      after.assign.parts[String(part.id)] = ensureNamedLayer(part.layer);
      mapped += 1;
    }
    for (const asm of assemblies) {
      if (!asm || !asm.id || !asm.layer) continue;
      after.assign.subparts[String(asm.id)] = ensureNamedLayer(asm.layer);
    }
    if (!mapped) {
      const ids = Array.isArray(partIds) ? partIds : (partIds ? [partIds] : []);
      const custom = names.map(n => ensureNamedLayer(n)).filter(id => id !== DEFAULT_ID);
      const latest = layersState();
      if (ids.length && custom.length === 1) {
        for (const pid of ids) latest.assign.parts[String(pid)] = custom[0];
      } else {
        for (const pid of ids) if (!latest.assign.parts[String(pid)]) latest.assign.parts[String(pid)] = DEFAULT_ID;
      }
      await writeLayers(latest, true);
    } else {
      await writeLayers(after, true);
    }
    if (names.length && C.showToast) C.showToast('Mapped ' + names.length + ' imported tag' + (names.length === 1 ? '' : 's') + ' to Layers');
  }

  async function ingestDxfSketches(sketches) {
    const list = Array.isArray(sketches) ? sketches : [];
    let last = DEFAULT_ID;
    for (const sk of list) {
      if (sk && sk.layer) last = ensureNamedLayer(sk.layer);
    }
    const next = layersState();
    await writeLayers(next, false);
    pendingSketchLayer = last;
    return last;
  }

  function noteSketchLayer(layerId) {
    pendingSketchLayer = layerId || null;
  }

  function captureVisibility() {
    const out = {};
    for (const l of layersState().items) out[l.id] = !!l.visible;
    return out;
  }

  async function restoreVisibility(map) {
    if (!map || typeof map !== 'object') return;
    const next = layersState();
    let changed = false;
    for (const l of next.items) {
      if (typeof map[l.id] === 'boolean' && l.visible !== map[l.id]) {
        l.visible = map[l.id];
        changed = true;
      }
    }
    if (changed) await writeLayers(next, true);
  }

  function setCollapsed(c, persist) {
    ui.collapsed = !!c;
    if (persist) persistLocal();
    panel.classList.toggle('collapsed', ui.collapsed);
    const b = $('cvp-layers-collapse');
    if (b) { b.innerHTML = ui.collapsed ? '&#9656;' : '&#9662;'; b.setAttribute('aria-expanded', ui.collapsed ? 'false' : 'true'); }
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function render(force) {
    const st = layersState();
    const sig = JSON.stringify(st.items.map(l => [l.id, l.name, l.color, l.visible])) + '|' + st.active + '|' + renamingId;
    const count = $('cvp-layers-count');
    if (count) count.textContent = '(' + st.items.length + ')';
    if (!force && sig === lastSig) return;
    lastSig = sig;
    const box = $('cvp-layers-list');
    if (!box) return;
    box.innerHTML = st.items.map(l => {
      if (l.id === renamingId) {
        return '<div class="cvp-layer-row renaming"><input type="text" class="cvp-rename-input" data-ly-rename-id="' + esc(l.id) + '" maxlength="40" value="' + esc(l.name) + '" autocomplete="off" spellcheck="false"></div>';
      }
      const active = l.id === st.active;
      return '<div class="cvp-layer-row' + (active ? ' active' : '') + (l.visible ? '' : ' off') + '" data-ly-id="' + esc(l.id) + '">' +
        '<button type="button" class="cvp-layer-eye" data-ly-eye="' + esc(l.id) + '" title="' + (l.visible ? 'Hide' : 'Show') + ' layer ' + esc(l.name) + '">' + (l.visible ? EYE_ON : EYE_OFF) + '</button>' +
        '<input type="color" class="cvp-layer-swatch" data-ly-color="' + esc(l.id) + '" value="' + esc(l.color) + '" title="Layer color">' +
        '<button type="button" class="cvp-layer-name" data-ly-active="' + esc(l.id) + '" title="Set active layer (new geometry goes here). Double-click to rename.">' + esc(l.name) + '</button>' +
        (active ? '<span class="cvp-layer-active" title="Active layer">●</span>' : '') +
        (l.id === DEFAULT_ID ? '' : '<button type="button" class="cvp-layer-del" data-ly-del="' + esc(l.id) + '" title="Delete layer (contents move to Default)">&times;</button>') +
        '</div>';
    }).join('');
    if (renamingId) {
      const inp = box.querySelector('.cvp-rename-input');
      if (inp) setTimeout(() => { inp.focus(); inp.select(); }, 0);
    }
  }

  $('cvp-layers-head').addEventListener('click', (e) => {
    if (e.target.closest('#cvp-layer-add')) return;
    setCollapsed(!ui.collapsed, true);
  });
  $('cvp-layer-add').addEventListener('click', (e) => {
    e.stopPropagation();
    if (ui.collapsed) setCollapsed(false, true);
    addLayer('Layer');
  });
  $('cvp-layer-assign').addEventListener('click', () => assignSelection());
  $('cvp-layers-list').addEventListener('click', (e) => {
    const eye = e.target.closest('[data-ly-eye]');
    if (eye) { toggleVisible(eye.dataset.lyEye); return; }
    const del = e.target.closest('[data-ly-del]');
    if (del) { deleteLayer(del.dataset.lyDel); return; }
    const act = e.target.closest('[data-ly-active]');
    if (act) setActive(act.dataset.lyActive);
  });
  $('cvp-layers-list').addEventListener('dblclick', (e) => {
    const act = e.target.closest('[data-ly-active]');
    if (act && act.dataset.lyActive !== DEFAULT_ID) { renamingId = act.dataset.lyActive; render(true); }
  });
  $('cvp-layers-list').addEventListener('change', (e) => {
    const sw = e.target.closest('[data-ly-color]');
    if (sw) setColor(sw.dataset.lyColor, sw.value);
  });
  $('cvp-layers-list').addEventListener('keydown', (e) => {
    const inp = e.target.closest('.cvp-rename-input');
    if (!inp) return;
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); renameLayer(inp.dataset.lyRenameId, inp.value); }
    else if (e.key === 'Escape') { e.preventDefault(); renamingId = null; render(true); }
  });

  setCollapsed(ui.collapsed, false);
  onApplyState(C.getState());
  render(true);
  if (C.rebuildScene) C.rebuildScene();

  window.ChipCADLayers = {
    partLayerVisible,
    faceVisible,
    filterMeshForPart,
    onApplyState,
    captureVisibility,
    restoreVisibility,
    ingestImportedTags,
    ingestDxfSketches,
    noteSketchLayer,
    assignSelection,
    addLayer,
    deleteLayer,
    setActive,
    getState: layersState,
    resetKnownParts: () => { knownPartIds = null; },
  };
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
})();
