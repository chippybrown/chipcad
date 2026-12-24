// ChipCAD — SketchUp-style leader Text tool and screen text labels.
// Written from scratch. Labels live in scene_meta.textLabels and travel with .chipcad files.
(function (root) {
  'use strict';

  const ARROW_STYLES = ['none', 'closed', 'open', 'dot', 'slash', 'tick'];
  const DEFAULT_SETTINGS = { fontSize: 13, arrow: 'closed', pin: 'view' };
  const META_LABELS = 'textLabels';
  const META_SETTINGS = 'textLabelSettings';

  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }
  function num(n, d) { const v = Number(n); return Number.isFinite(v) ? v : d; }
  function vec3(a, fallback) {
    if (Array.isArray(a) && a.length >= 3 && a.every(x => Number.isFinite(Number(x)))) {
      return [Number(a[0]), Number(a[1]), Number(a[2])];
    }
    return fallback ? fallback.slice() : [0, 0, 0];
  }
  function dist3(a, b) {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  }
  function mid3(a, b) {
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  }
  function add3(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function sub3(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }

  function normalizeArrow(v) {
    const s = String(v || '').toLowerCase();
    return ARROW_STYLES.indexOf(s) >= 0 ? s : DEFAULT_SETTINGS.arrow;
  }
  function normalizePin(v) {
    return v === '3d' || v === 'model' ? '3d' : 'view';
  }
  function normalizeSettings(raw) {
    const s = raw && typeof raw === 'object' ? raw : {};
    return {
      fontSize: clamp(Math.round(num(s.fontSize, DEFAULT_SETTINGS.fontSize)), 8, 48),
      arrow: normalizeArrow(s.arrow),
      pin: normalizePin(s.pin),
    };
  }

  function formatLen(mm, units) {
    const v = Number(mm) || 0;
    if (units === 'in') return (v / 25.4).toFixed(3).replace(/\.?0+$/, '') + '"';
    return (Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(2)).replace(/\.?0+$/, '') + ' mm';
  }
  function formatArea(mm2, units) {
    const v = Number(mm2) || 0;
    if (units === 'in') return (v / (25.4 * 25.4)).toFixed(3).replace(/\.?0+$/, '') + ' in²';
    if (Math.abs(v) >= 100) return v.toFixed(1).replace(/\.0$/, '') + ' mm²';
    return v.toFixed(2).replace(/\.?0+$/, '') + ' mm²';
  }
  function formatPoint(p, units) {
    const a = vec3(p);
    return '(' + formatLen(a[0], units) + ', ' + formatLen(a[1], units) + ', ' + formatLen(a[2], units) + ')';
  }

  function defaultLabelText(hit, units) {
    if (!hit) return 'Note';
    if (hit.kind === 'vertex' || hit.kind === 'point') return formatPoint(hit.point, units);
    if (hit.kind === 'edge') {
      const len = hit.length != null ? hit.length : (hit.a && hit.b ? dist3(hit.a, hit.b) : 0);
      return formatLen(len, units);
    }
    if (hit.kind === 'face') return formatArea(hit.area, units);
    if (hit.kind === 'part') return String(hit.name || 'Part');
    return formatPoint(hit.point, units);
  }

  function normalizeLabel(raw, settings) {
    if (!raw || typeof raw !== 'object') return null;
    const st = normalizeSettings(settings);
    const text = raw.text == null ? '' : String(raw.text);
    const leader = raw.leader !== false && raw.kind !== 'screen';
    return {
      id: String(raw.id || ('tl_' + Date.now().toString(36))),
      text,
      kind: raw.kind || (leader ? 'point' : 'screen'),
      partId: raw.partId || null,
      faceIndex: raw.faceIndex == null ? null : Number(raw.faceIndex),
      edgeKey: raw.edgeKey || null,
      vertexKey: raw.vertexKey || null,
      edgeT: Number.isFinite(Number(raw.edgeT)) ? clamp(Number(raw.edgeT), 0, 1) : 0.5,
      partOffset: Array.isArray(raw.partOffset) ? vec3(raw.partOffset) : null,
      partCenter: Array.isArray(raw.partCenter) ? vec3(raw.partCenter) : null,
      anchor: vec3(raw.anchor),
      textPos: vec3(raw.textPos, raw.anchor),
      screen: Array.isArray(raw.screen) ? [num(raw.screen[0], 80), num(raw.screen[1], 80)] : null,
      screenOffset: Array.isArray(raw.screenOffset) ? [num(raw.screenOffset[0], 48), num(raw.screenOffset[1], -36)] : [48, -36],
      leader,
      arrow: normalizeArrow(raw.arrow || st.arrow),
      pin: normalizePin(raw.pin || st.pin),
      fontSize: clamp(Math.round(num(raw.fontSize, st.fontSize)), 8, 48),
      layerId: raw.layerId || null,
    };
  }

  function serializeLabels(list, settings) {
    return (Array.isArray(list) ? list : []).map(l => normalizeLabel(l, settings)).filter(Boolean);
  }

  function partById(state, id) {
    return ((state && state.parts) || []).find(p => p && p.id === id) || null;
  }

  function partCenter(part) {
    if (!part) return [0, 0, 0];
    const a = part.bbox_min, b = part.bbox_max;
    if (Array.isArray(a) && Array.isArray(b)) return mid3(a, b);
    return [0, 0, 0];
  }

  function resolveAnchor(label, state, cache) {
    const lab = label || {};
    const fallback = vec3(lab.anchor);
    const part = lab.partId ? partById(state, lab.partId) : null;
    if (lab.kind === 'part' && part) return partCenter(part);
    if (lab.kind === 'face' && part && Array.isArray(part.faces)) {
      const f = part.faces.find(x => x && x.index === lab.faceIndex);
      if (f && Array.isArray(f.centroid)) return vec3(f.centroid, fallback);
    }
    if (cache && lab.partId) {
      if (lab.kind === 'vertex' && Array.isArray(cache.endpoints)) {
        let best = null, bestD = Infinity;
        for (const ep of cache.endpoints) {
          if (!ep || ep.partId !== lab.partId || !ep.pos) continue;
          const p = [ep.pos.x, ep.pos.y, ep.pos.z];
          if (lab.vertexKey && ep.key === lab.vertexKey) return p;
          const d = dist3(p, fallback);
          if (d < bestD) { bestD = d; best = p; }
        }
        if (best && bestD < 80) return best;
      }
      if (lab.kind === 'edge' && Array.isArray(cache.segments)) {
        let best = null, bestD = Infinity;
        for (const seg of cache.segments) {
          if (!seg || seg.partId !== lab.partId || !seg.a || !seg.b) continue;
          const a = [seg.a.x, seg.a.y, seg.a.z], b = [seg.b.x, seg.b.y, seg.b.z];
          if (lab.edgeKey && seg.edgeKey === lab.edgeKey) {
            const t = lab.edgeT;
            return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
          }
          const mid = mid3(a, b);
          const d = dist3(mid, fallback);
          if (d < bestD) { bestD = d; best = { a, b }; }
        }
        if (best && bestD < 80) {
          const t = lab.edgeT;
          return [
            best.a[0] + (best.b[0] - best.a[0]) * t,
            best.a[1] + (best.b[1] - best.a[1]) * t,
            best.a[2] + (best.b[2] - best.a[2]) * t,
          ];
        }
      }
    }
    if (part && lab.kind !== 'screen' && lab.kind !== 'point' && Array.isArray(lab.partOffset) && lab.partOffset.length === 3 && Array.isArray(lab.partCenter)) {
      const center = partCenter(part);
      if (dist3(center, lab.partCenter) > 0.05) return add3(center, lab.partOffset);
    }
    return fallback;
  }

  function attachMeta(hit, state) {
    const point = vec3(hit && hit.point);
    const part = hit && hit.partId ? partById(state, hit.partId) : null;
    const center = part ? partCenter(part) : point;
    return {
      kind: (hit && hit.kind) || 'point',
      partId: (hit && hit.partId) || null,
      faceIndex: hit && hit.faceIndex != null ? hit.faceIndex : null,
      edgeKey: (hit && hit.edgeKey) || null,
      vertexKey: (hit && hit.vertexKey) || null,
      edgeT: hit && Number.isFinite(hit.edgeT) ? hit.edgeT : 0.5,
      anchor: point,
      partCenter: center,
      partOffset: sub3(point, center),
    };
  }

  function labelsVisible() {
    try {
      if (typeof document !== 'undefined' && document.body && document.body.classList.contains('cv-hide-labels')) return false;
      const st = root.ChipCADViews && root.ChipCADViews.getState && root.ChipCADViews.getState();
      if (st && st.labels === false) return false;
    } catch (_) {}
    return true;
  }

  function layerVisible(label) {
    const L = root.ChipCADLayers;
    if (!L || !label) return true;
    try {
      const st = L.getState && L.getState();
      if (!st || !Array.isArray(st.items)) return true;
      const id = label.layerId || 'layer_default';
      const item = st.items.find(x => x && x.id === id);
      if (item && item.visible === false) return false;
      if (label.partId && typeof L.partLayerVisible === 'function' && !L.partLayerVisible(label.partId)) return false;
    } catch (_) {}
    return true;
  }

  function activeLayerId() {
    try {
      const st = root.ChipCADLayers && root.ChipCADLayers.getState && root.ChipCADLayers.getState();
      if (st && st.active) return st.active;
    } catch (_) {}
    return null;
  }

  function projectLabelForSheet(label, viewName, model) {
    const p = vec3(label.anchor);
    const cx = model.cx || 0, cy = model.cy || 0, cz = model.cz || 0;
    if (viewName === 'front') return [p[0] - cx, p[2] - cz];
    if (viewName === 'top') return [p[0] - cx, p[1] - cy];
    if (viewName === 'right') return [p[1] - cy, p[2] - cz];
    const INV_SQRT2 = 1 / Math.SQRT2, INV_SQRT6 = 1 / Math.sqrt(6);
    const dx = p[0] - cx, dy = p[1] - cy, dz = p[2] - cz;
    return [(dx + dy) * INV_SQRT2, (-dx + dy + 2 * dz) * INV_SQRT6];
  }

  const Core = {
    ARROW_STYLES,
    DEFAULT_SETTINGS,
    META_LABELS,
    META_SETTINGS,
    normalizeArrow,
    normalizePin,
    normalizeSettings,
    normalizeLabel,
    serializeLabels,
    defaultLabelText,
    formatLen,
    formatArea,
    formatPoint,
    resolveAnchor,
    attachMeta,
    labelsVisible,
    layerVisible,
    projectLabelForSheet,
    partCenter,
  };
  root.ChipCADTextLabelsCore = Core;
  if (typeof module !== 'undefined' && module.exports) module.exports = Core;

  if (typeof document === 'undefined') return;

  // -------------------- runtime --------------------
  let labels = [];
  let settings = normalizeSettings(null);
  let selectedId = null;
  let toolMode = 'leader'; // 'leader' | 'screen'
  let draft = null;
  let drag = null;
  let editingId = null;
  let overlay = null;
  let svg = null;
  let hud = null;
  let booted = false;
  let saveTimer = 0;

  function C() { return root.ChipCAD; }
  function state() { return C() && C().getState ? C().getState() : null; }
  function units() { return (C() && C().getUnits && C().getUnits()) || 'mm'; }
  function toast(msg, err) { if (C() && C().showToast) C().showToast(msg, err); }
  function hint(msg) { if (C() && C().setHint) C().setHint(msg); }

  function sceneMeta() {
    const st = state();
    return (st && st.scene_meta && typeof st.scene_meta === 'object') ? st.scene_meta : {};
  }

  function persist() {
    const api = C();
    if (!api || !api.saveSceneMeta) return;
    const payload = {};
    payload[META_LABELS] = serializeLabels(labels, settings);
    payload[META_SETTINGS] = { ...settings };
    clearTimeout(saveTimer);
    api.saveSceneMeta(payload);
  }

  function loadFromState(st) {
    if (editingId || drag || draft) return;
    const meta = (st && st.scene_meta && typeof st.scene_meta === 'object') ? st.scene_meta : {};
    settings = normalizeSettings(meta[META_SETTINGS] || settings);
    labels = serializeLabels(meta[META_LABELS] || [], settings);
    if (selectedId && !labels.some(l => l.id === selectedId)) selectedId = null;
    syncSettingsUi();
    render();
  }

  function cache() {
    try {
      const eng = C() && C().getInferenceEngine && C().getInferenceEngine();
      return eng && eng.getCache ? eng.getCache() : null;
    } catch (_) { return null; }
  }

  function liveAnchor(label) {
    const p = resolveAnchor(label, state(), cache());
    label.anchor = p;
    return p;
  }

  function project(pt) {
    if (!C() || !C().projectToScreen) return null;
    return C().projectToScreen(pt);
  }

  function canvasRect() {
    const canvas = C() && C().renderer && C().renderer.domElement;
    return canvas ? canvas.getBoundingClientRect() : { left: 0, top: 0, width: 1, height: 1 };
  }

  function eventScreen(e) {
    const r = canvasRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function screenToWorld(sx, sy, ref) {
    const api = C();
    if (!api || !api.THREE || !api.camera || !api.renderer) return vec3(ref);
    const THREE = api.THREE;
    const rect = canvasRect();
    const ndc = new THREE.Vector2((sx / rect.width) * 2 - 1, -(sy / rect.height) * 2 + 1);
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, api.camera);
    const refV = new THREE.Vector3(ref[0], ref[1], ref[2]);
    const normal = new THREE.Vector3();
    api.camera.getWorldDirection(normal);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, refV);
    const out = new THREE.Vector3();
    if (raycaster.ray.intersectPlane(plane, out)) return [out.x, out.y, out.z];
    return ref.slice();
  }

  function pickHit(e) {
    const api = C();
    if (!api) return null;
    const eng = api.getInferenceEngine && api.getInferenceEngine();
    const sub = eng && eng.pickSubEntity ? eng.pickSubEntity(e) : null;
    if (sub && e && e.shiftKey) sub._shiftPart = true;
    const snap = api.findSnap ? api.findSnap(e) : null;
    if (sub && sub.kind === 'vertex') {
      return {
        kind: 'vertex', partId: sub.partId, vertexKey: sub.key || null,
        point: [sub.pos.x, sub.pos.y, sub.pos.z],
      };
    }
    if (snap && (snap.kind === 'endpoint' || snap.kind === 'origin')) {
      return {
        kind: 'vertex', partId: snap.partId || (sub && sub.partId) || null,
        vertexKey: null, point: [snap.pos.x, snap.pos.y, snap.pos.z],
      };
    }
    if (sub && sub.kind === 'edge') {
      const a = [sub.a.x, sub.a.y, sub.a.z], b = [sub.b.x, sub.b.y, sub.b.z];
      const pt = snap && snap.pos ? [snap.pos.x, snap.pos.y, snap.pos.z] : mid3(a, b);
      const ab = dist3(a, b) || 1;
      const t = clamp(dist3(a, pt) / ab, 0, 1);
      return {
        kind: 'edge', partId: sub.partId, edgeKey: sub.edgeKey || null,
        a, b, length: dist3(a, b), edgeT: t, point: pt,
      };
    }
    if (sub && sub.kind === 'face') {
      const face = sub.face || {};
      const pt = sub.point ? [sub.point.x, sub.point.y, sub.point.z] : vec3(face.centroid);
      const part = partById(state(), sub.partId);
      // Shift-click a face to label the whole Part by name.
      if (sub._shiftPart) {
        return { kind: 'part', partId: sub.partId, name: part ? part.name : 'Part', point: pt };
      }
      return {
        kind: 'face', partId: sub.partId, faceIndex: sub.faceIndex,
        area: face.area, point: pt, name: part ? part.name : 'Part',
      };
    }
    if (snap && snap.pos) {
      return { kind: 'point', partId: snap.partId || null, point: [snap.pos.x, snap.pos.y, snap.pos.z] };
    }
    return null;
  }

  function labelsAreInteractive() {
    return labelsVisible();
  }

  function hitLabel(e) {
    if (!labelsAreInteractive()) return null;
    let t = e.target;
    if ((!t || !t.closest || !t.closest('[data-tl-id]')) && typeof document !== 'undefined') {
      t = document.elementFromPoint(e.clientX, e.clientY);
    }
    if (!t || !t.closest) return null;
    const box = t.closest('[data-tl-id]');
    if (!box) return null;
    const id = box.getAttribute('data-tl-id');
    const lab = labels.find(l => l.id === id);
    if (!lab || !layerVisible(lab)) return null;
    return { label: lab, part: box.getAttribute('data-tl-part') || 'text' };
  }

  function ensureDom() {
    const wrap = document.getElementById('viewport-wrap');
    if (!wrap) return;
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'chipcad-text-labels';
      overlay.className = 'ctl-layer';
      wrap.appendChild(overlay);
    }
    if (!svg) {
      svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.id = 'chipcad-text-leaders';
      svg.setAttribute('class', 'ctl-leaders');
      overlay.appendChild(svg);
    }
    if (!hud) {
      hud = document.createElement('div');
      hud.id = 'ctl-hud';
      hud.className = 'ctl-hud hidden';
      hud.innerHTML = [
        '<div class="ctl-hud-title">Leader Label</div>',
        '<div class="ctl-hud-row"><span>Mode</span><div class="ctl-seg">',
        '<button type="button" data-mode="leader" class="active">Leader</button>',
        '<button type="button" data-mode="screen">Screen Text</button>',
        '</div></div>',
        '<div class="ctl-hud-row"><span>Arrow</span><select id="ctl-arrow"></select></div>',
        '<div class="ctl-hud-row"><span>Leader</span><label><input type="checkbox" id="ctl-leader" checked> On</label></div>',
        '<div class="ctl-hud-row"><span>Place</span><select id="ctl-pin"><option value="view">Pinned to screen view</option><option value="3d">Anchored in 3D</option></select></div>',
        '<div class="ctl-hud-row"><span>Size</span><input id="ctl-size" type="number" min="8" max="48" step="1"></div>',
        '<div class="ctl-hud-help">Click a point, edge, face, vertex, or Part, drag out a leader, then click to place the note. Double-click a label to edit. Drag the text or the anchor to move it.</div>',
      ].join('');
      wrap.appendChild(hud);
      const arrow = hud.querySelector('#ctl-arrow');
      arrow.innerHTML = ARROW_STYLES.map(s => '<option value="' + s + '">' + s.replace(/^./, c => c.toUpperCase()) + '</option>').join('');
      hud.querySelectorAll('[data-mode]').forEach(btn => {
        btn.addEventListener('click', () => {
          const mode = btn.getAttribute('data-mode');
          if (C() && C().setTool) C().setTool(mode === 'screen' ? 'text_screen' : 'text_tool');
        });
      });
      hud.querySelector('#ctl-arrow').addEventListener('change', (ev) => applyOption('arrow', ev.target.value));
      hud.querySelector('#ctl-leader').addEventListener('change', (ev) => applyOption('leader', ev.target.checked));
      hud.querySelector('#ctl-pin').addEventListener('change', (ev) => applyOption('pin', ev.target.value));
      hud.querySelector('#ctl-size').addEventListener('change', (ev) => applyOption('fontSize', ev.target.value));
    }
  }

  function applyOption(key, value) {
    const lab = labels.find(l => l.id === selectedId);
    if (key === 'arrow') {
      const v = normalizeArrow(value);
      if (lab) lab.arrow = v; else settings.arrow = v;
    } else if (key === 'leader') {
      if (lab) lab.leader = !!value && lab.kind !== 'screen';
    } else if (key === 'pin') {
      const v = normalizePin(value);
      if (lab) lab.pin = v; else settings.pin = v;
    } else if (key === 'fontSize') {
      const v = clamp(Math.round(num(value, settings.fontSize)), 8, 48);
      if (lab) lab.fontSize = v; else settings.fontSize = v;
    }
    persist();
    syncSettingsUi();
    render();
  }

  function syncSettingsUi() {
    const lab = labels.find(l => l.id === selectedId);
    const src = lab || settings;
    if (hud) {
      const arrow = hud.querySelector('#ctl-arrow');
      const leader = hud.querySelector('#ctl-leader');
      const pin = hud.querySelector('#ctl-pin');
      const size = hud.querySelector('#ctl-size');
      if (arrow) arrow.value = lab ? lab.arrow : settings.arrow;
      if (leader) {
        const screen = toolMode === 'screen' || (lab && lab.kind === 'screen');
        leader.checked = lab ? !!lab.leader : !screen;
        leader.disabled = screen || !lab;
      }
      if (pin) pin.value = lab ? lab.pin : settings.pin;
      if (size) size.value = String(lab ? lab.fontSize : settings.fontSize);
    }
    const sizeEl = document.getElementById('proj-text-size');
    const arrowEl = document.getElementById('proj-text-arrow');
    if (sizeEl && document.activeElement !== sizeEl) sizeEl.value = String(settings.fontSize);
    if (arrowEl) arrowEl.value = settings.arrow;
    void src;
  }

  function arrowMarkup(style, x, y, tx, ty) {
    const dx = tx - x, dy = ty - y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;
    const px = -uy, py = ux;
    if (style === 'none') return '';
    if (style === 'dot') return '<circle cx="' + x + '" cy="' + y + '" r="3.2" fill="#0f172a"/>';
    if (style === 'slash') {
      return '<line x1="' + (x - 5 * (ux + px)) + '" y1="' + (y - 5 * (uy + py)) + '" x2="' + (x + 5 * (ux + px)) + '" y2="' + (y + 5 * (uy + py)) + '" stroke="#0f172a" stroke-width="1.6"/>';
    }
    if (style === 'tick') {
      return '<line x1="' + (x - 6 * px) + '" y1="' + (y - 6 * py) + '" x2="' + (x + 6 * px) + '" y2="' + (y + 6 * py) + '" stroke="#0f172a" stroke-width="1.6"/>';
    }
    const hx = x + ux * 11, hy = y + uy * 11;
    const a = (x + px * 4.2) + ',' + (y + py * 4.2);
    const b = (x - px * 4.2) + ',' + (y - py * 4.2);
    if (style === 'open') {
      return '<polyline points="' + a + ' ' + x + ',' + y + ' ' + b + '" fill="none" stroke="#0f172a" stroke-width="1.5"/>';
    }
    return '<polygon points="' + x + ',' + y + ' ' + (hx + px * 4.2) + ',' + (hy + py * 4.2) + ' ' + (hx - px * 4.2) + ',' + (hy - py * 4.2) + '" fill="#0f172a"/>';
  }

  function textScreenPos(label, anchorScr) {
    if (label.kind === 'screen' && label.pin === 'view' && label.screen) return { x: label.screen[0], y: label.screen[1] };
    if (label.pin === 'view' && anchorScr) {
      return { x: anchorScr.x + label.screenOffset[0], y: anchorScr.y + label.screenOffset[1] };
    }
    const scr = project(label.textPos);
    return scr || (anchorScr ? { x: anchorScr.x + 48, y: anchorScr.y - 36 } : { x: 80, y: 80 });
  }

  function clampScreen(pt) {
    const rect = canvasRect();
    const maxX = Math.max(24, rect.width - 210);
    const maxY = Math.max(24, rect.height - 28);
    return { x: clamp(pt.x, 8, maxX), y: clamp(pt.y, 18, maxY) };
  }

  function render() {
    ensureDom();
    if (!overlay || !svg) return;
    const show = labelsVisible();
    overlay.classList.toggle('ctl-hidden', !show);
    overlay.style.pointerEvents = 'none';
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    const editor = overlay.querySelector('.ctl-editor');
    if (!show) {
      if (editor) editor.remove();
      return;
    }

    const rect = canvasRect();
    svg.setAttribute('width', String(rect.width));
    svg.setAttribute('height', String(rect.height));
    svg.setAttribute('viewBox', '0 0 ' + rect.width + ' ' + rect.height);

    const drawOne = (label, preview) => {
      if (!preview && !layerVisible(label)) return;
      const anchor = label.kind === 'screen' ? null : liveAnchor(label);
      const aScr = anchor ? project(anchor) : null;
      if (label.kind !== 'screen' && !aScr) return;
      const tScr = clampScreen(textScreenPos(label, aScr));
      if (label.leader && aScr) {
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', aScr.x); line.setAttribute('y1', aScr.y);
        line.setAttribute('x2', tScr.x); line.setAttribute('y2', tScr.y);
        line.setAttribute('stroke', selectedId === label.id ? '#2563eb' : '#0f172a');
        line.setAttribute('stroke-width', selectedId === label.id ? '1.8' : '1.3');
        svg.appendChild(line);
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        g.innerHTML = arrowMarkup(label.arrow, aScr.x, aScr.y, tScr.x, tScr.y);
        svg.appendChild(g);
        if (!preview) {
          let handle = overlay.querySelector('.ctl-anchor[data-tl-id="' + label.id + '"]');
          if (!handle) {
            handle = document.createElement('div');
            handle.dataset.tlId = label.id;
            handle.dataset.tlPart = 'anchor';
            handle.style.pointerEvents = 'auto';
            overlay.appendChild(handle);
          }
          handle.className = 'ctl-anchor' + (selectedId === label.id ? ' selected' : '');
          handle.style.left = aScr.x + 'px';
          handle.style.top = aScr.y + 'px';
          handle.dataset.ctlSeen = '1';
        }
      }
      if (preview) return;
      if (editingId === label.id && editor) {
        editor.style.left = tScr.x + 'px';
        editor.style.top = tScr.y + 'px';
        return;
      }
      let box = overlay.querySelector('.ctl-box[data-tl-id="' + label.id + '"]');
      if (!box) {
        box = document.createElement('div');
        box.dataset.tlId = label.id;
        box.dataset.tlPart = 'text';
        box.style.pointerEvents = 'auto';
        overlay.appendChild(box);
      }
      box.className = 'ctl-box' + (selectedId === label.id ? ' selected' : '');
      box.dataset.lx = anchor ? anchor[0] : '';
      box.dataset.ly = anchor ? anchor[1] : '';
      box.dataset.lz = anchor ? anchor[2] : '';
      if (label.partId) box.dataset.partId = label.partId;
      else delete box.dataset.partId;
      box.style.left = tScr.x + 'px';
      box.style.top = tScr.y + 'px';
      box.style.fontSize = label.fontSize + 'px';
      box.textContent = label.text || ' ';
      box.dataset.ctlSeen = '1';
    };

    overlay.querySelectorAll('.ctl-box, .ctl-anchor').forEach(n => { delete n.dataset.ctlSeen; });
    for (const lab of labels) drawOne(lab, false);
    overlay.querySelectorAll('.ctl-box, .ctl-anchor').forEach(n => { if (n.dataset.ctlSeen !== '1') n.remove(); });
    if (draft && draft.anchorScr) {
      drawOne({
        id: '_draft', text: '', kind: draft.hit.kind, leader: true, arrow: settings.arrow,
        pin: 'view', fontSize: settings.fontSize, screenOffset: [
          (draft.curScr.x - draft.anchorScr.x), (draft.curScr.y - draft.anchorScr.y),
        ], anchor: draft.hit.point, textPos: draft.hit.point,
      }, true);
    }
  }

  function startEdit(id) {
    const lab = labels.find(l => l.id === id);
    if (!lab || !labelsAreInteractive()) return;
    editingId = id;
    selectedId = id;
    overlay.querySelectorAll('.ctl-editor').forEach(n => {
      n.dataset.ctlClosing = '1';
      n.remove();
    });
    render();
    const box = overlay.querySelector('.ctl-box[data-tl-id="' + id + '"]');
    if (!box) { editingId = null; return; }
    const ta = document.createElement('textarea');
    ta.className = 'ctl-editor';
    ta.value = lab.text;
    ta.style.left = box.style.left;
    ta.style.top = box.style.top;
    ta.style.fontSize = lab.fontSize + 'px';
    ta.style.pointerEvents = 'auto';
    overlay.appendChild(ta);
    ta.focus();
    ta.select();
    const finish = (save) => {
      if (ta.dataset.ctlClosing === '1') return;
      if (editingId !== id) return;
      ta.dataset.ctlClosing = '1';
      if (save) lab.text = ta.value;
      editingId = null;
      ta.remove();
      persist();
      render();
    };
    ta.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
      if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); finish(true); }
      ev.stopPropagation();
    });
    ta.addEventListener('blur', () => finish(true));
  }

  function addLabel(partial) {
    const lab = normalizeLabel({
      id: 'tl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      arrow: settings.arrow,
      pin: settings.pin,
      fontSize: settings.fontSize,
      layerId: activeLayerId(),
      ...partial,
    }, settings);
    labels.push(lab);
    selectedId = lab.id;
    persist();
    render();
    startEdit(lab.id);
    return lab;
  }

  function deleteSelected() {
    if (!selectedId || !labelsAreInteractive()) return false;
    const i = labels.findIndex(l => l.id === selectedId);
    if (i < 0) return false;
    labels.splice(i, 1);
    selectedId = null;
    persist();
    render();
    toast('Deleted text label');
    return true;
  }

  function placeLeader(hit, textScr) {
    const meta = attachMeta(hit, state());
    const aScr = project(hit.point) || textScr;
    const textPos = screenToWorld(textScr.x, textScr.y, hit.point);
    addLabel({
      ...meta,
      text: defaultLabelText(hit, units()),
      leader: true,
      textPos,
      screenOffset: [textScr.x - aScr.x, textScr.y - aScr.y],
    });
  }

  function placeScreen(scr) {
    const world = screenToWorld(scr.x, scr.y, [0, 0, 0]);
    addLabel({
      kind: 'screen',
      text: 'Note',
      leader: false,
      anchor: world,
      textPos: world,
      screen: [scr.x, scr.y],
      screenOffset: [0, 0],
    });
  }

  function isLabelTool(tool) {
    return tool === 'text_tool' || tool === 'text_screen';
  }

  function onToolChange() {
    const tool = C() && C().getActiveTool && C().getActiveTool();
    ensureDom();
    if (tool === 'text_screen') toolMode = 'screen';
    else if (tool === 'text_tool') toolMode = 'leader';
    if (hud) {
      hud.classList.toggle('hidden', !isLabelTool(tool));
      hud.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('active', b.getAttribute('data-mode') === toolMode));
      const title = hud.querySelector('.ctl-hud-title');
      if (title) title.textContent = toolMode === 'screen' ? 'Screen Text' : 'Leader Label';
    }
    if (isLabelTool(tool)) {
      hint(toolMode === 'screen'
        ? 'Screen Text: Click in the view to place a note with no leader.'
        : 'Leader Label: Click a vertex, edge, face, or point, drag out a leader, then click to place. Shift-click a face to label the Part.');
    }
    if (!isLabelTool(tool)) draft = null;
    render();
  }

  function bind() {
    const canvas = C() && C().renderer && C().renderer.domElement;
    if (!canvas || canvas.dataset.ctlBound) return;
    canvas.dataset.ctlBound = '1';

    let lastLabelClick = { id: null, t: 0 };
    const onDown = (e) => {
      if (e.button !== 0) return;
      if (editingId) return;
      if (!labelsAreInteractive() && !isLabelTool(C().getActiveTool && C().getActiveTool())) return;
      const hitLab = hitLabel(e);
      if (hitLab && labelsAreInteractive()) {
        const now = Date.now();
        if (hitLab.part === 'text' && lastLabelClick.id === hitLab.label.id && now - lastLabelClick.t < 400) {
          lastLabelClick = { id: null, t: 0 };
          startEdit(hitLab.label.id);
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        lastLabelClick = { id: hitLab.label.id, t: now };
        selectedId = hitLab.label.id;
        drag = {
          id: hitLab.label.id,
          part: hitLab.part,
          x: e.clientX, y: e.clientY,
          moved: false,
        };
        syncSettingsUi();
        render();
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (!isLabelTool(C().getActiveTool && C().getActiveTool())) {
        if (selectedId) { selectedId = null; render(); }
        return;
      }
      if (e.target !== canvas && !(e.target && e.target.closest && e.target.closest('#viewport'))) return;
      const scr = eventScreen(e);
      if (toolMode === 'screen') {
        placeScreen(scr);
        e.preventDefault(); e.stopPropagation();
        return;
      }
      if (draft && draft.anchorScr) {
        placeLeader(draft.hit, scr);
        draft = null;
        e.preventDefault(); e.stopPropagation();
        return;
      }
      const hit = pickHit(e);
      if (!hit) { toast('Click a point, edge, face, vertex, or Part', true); return; }
      draft = { hit, anchorScr: project(hit.point) || scr, curScr: scr, down: scr };
      hint('Drag out the leader, then click to place the text box.');
      e.preventDefault(); e.stopPropagation();
    };
    canvas.addEventListener('pointerdown', onDown, true);
    overlay.addEventListener('pointerdown', onDown, true);
    overlay.addEventListener('dblclick', (e) => {
      const hitLab = hitLabel(e);
      if (!hitLab) return;
      e.preventDefault(); e.stopPropagation();
      startEdit(hitLab.label.id);
    });

    window.addEventListener('pointermove', (e) => {
      if (drag) {
        const lab = labels.find(l => l.id === drag.id);
        if (!lab || !labelsAreInteractive()) return;
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (Math.hypot(dx, dy) > 2) drag.moved = true;
        drag.x = e.clientX; drag.y = e.clientY;
        if (drag.part === 'text') {
          if (lab.pin === 'view' || lab.kind === 'screen') {
            if (lab.kind === 'screen' && lab.pin === 'view') {
              lab.screen = [(lab.screen ? lab.screen[0] : 80) + dx, (lab.screen ? lab.screen[1] : 80) + dy];
            } else {
              lab.screenOffset = [lab.screenOffset[0] + dx, lab.screenOffset[1] + dy];
            }
          } else {
            const scr = eventScreen(e);
            lab.textPos = screenToWorld(scr.x, scr.y, lab.textPos);
          }
        } else if (drag.part === 'anchor') {
          const hit = pickHit(e);
          if (hit) {
            const meta = attachMeta(hit, state());
            Object.assign(lab, meta);
          }
        }
        render();
        return;
      }
      if (draft) {
        draft.curScr = eventScreen(e);
        render();
      }
    });

    window.addEventListener('pointerup', (e) => {
      if (drag) {
        if (drag.moved) persist();
        drag = null;
        return;
      }
      if (!draft || !isLabelTool(C().getActiveTool && C().getActiveTool())) return;
      const scr = eventScreen(e);
      const moved = Math.hypot(scr.x - draft.down.x, scr.y - draft.down.y) > 8;
      if (moved) {
        placeLeader(draft.hit, scr);
        draft = null;
      }
    });

    window.addEventListener('keydown', (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId && labelsAreInteractive()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        deleteSelected();
      }
      if (e.key === 'Escape' && draft) { draft = null; render(); }
    }, true);

    const tick = () => {
      try { render(); } catch (_) {}
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  function bindSettings() {
    const sizeEl = document.getElementById('proj-text-size');
    const arrowEl = document.getElementById('proj-text-arrow');
    if (sizeEl) sizeEl.addEventListener('change', () => {
      settings.fontSize = clamp(Math.round(num(sizeEl.value, 13)), 8, 48);
      persist(); syncSettingsUi();
    });
    if (arrowEl) arrowEl.addEventListener('change', () => {
      settings.arrow = normalizeArrow(arrowEl.value);
      persist(); syncSettingsUi();
    });
  }

  function boot() {
    if (booted) return;
    if (!C() || !C().renderer || !document.getElementById('viewport-wrap')) {
      setTimeout(boot, 60);
      return;
    }
    booted = true;
    ensureDom();
    bind();
    bindSettings();
    loadFromState(state());
    const origSet = C().setTool;
    // Poll active tool; setTool is not wrapped to avoid fighting other modules.
    let lastTool = null;
    setInterval(() => {
      const t = C().getActiveTool && C().getActiveTool();
      if (t !== lastTool) { lastTool = t; onToolChange(); }
    }, 200);
    void origSet;
  }

  root.ChipCADTextLabels = {
    core: Core,
    getLabels: () => serializeLabels(labels, settings),
    getSelectedId: () => selectedId,
    assignSelectedLayer: (layerId) => {
      const lab = labels.find(l => l.id === selectedId);
      if (!lab || !layerId) return false;
      lab.layerId = layerId;
      persist();
      render();
      return true;
    },
    getSettings: () => ({ ...settings }),
    loadFromState,
    labelsVisible,
    deleteSelected,
    isHidden: () => !labelsVisible(),
    canSelect: () => labelsAreInteractive(),
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(typeof window !== 'undefined' ? window : globalThis);
