// Scene History helpers: persist sketches, record client-side operations, and
// keep the History timeline in sync with .chipcad files.
(function () {
  const C = () => window.ChipCAD || {};

  const TOOL_REGISTRY = [
    'select', 'eraser', 'paint', 'line', 'rect', 'rot_rect', 'rounded_rect', 'circle', 'polygon',
    'arc', 'spline', 'slot', 'ellipse', 'offset', 'sketch_fillet', 'mirror_2d', 'sketch_pattern',
    'construction_toggle', 'constraints', 'project_intersect', 'push_pull', 'follow_me', 'revolve',
    'loft', 'text_tool', 'artwork_vcarve', 'fillet', 'chamfer', 'shell', 'hole_wizard',
    'woodwork_joints', 'boolean_combine', 'split_body', 'rib_emboss', 'draft', 'thread',
    'direct_face', 'move', 'rotate', 'scale', 'mirror_3d', 'pattern_3d', 'align', 'copy',
    'tape', 'dim', 'protractor', 'construction_geom', 'section', 'mass_props', 'dxf_svg',
    'mesh_slicer', 'parameters', 'drawings', 'polypipe', 'joinery', 'layers', 'import_step',
    'import_skp', 'sample', 'sketch_heal', 'box', 'cylinder',
  ];

  function sketchPayload(sk, tool) {
    const data = {};
    for (const [k, v] of Object.entries(sk || {})) {
      if (k === 'mesh' || k === 'line' || typeof v === 'function') continue;
      try { data[k] = JSON.parse(JSON.stringify(v, (_k, val) => (val && val.isVector3) ? [val.x, val.y, val.z] : val)); }
      catch (_) {}
    }
    data.id = sk.id;
    data.kind = sk.kind || tool;
    data.tool = tool || sk.tool || sk.kind || 'line';
    if (!data.points && !data.worldPoints && !data.segments && !data.radius) data.points = [[0, 0], [1, 0]];
    return data;
  }

  async function recordSketch(sk, tool) {
    if (!sk) return;
    const sketches = (C().getDrawnSketches ? C().getDrawnSketches() : []).map(s => sketchPayload(s, s.tool || s.kind || tool));
    if (sk && !sketches.some(s => s.id === sk.id)) sketches.push(sketchPayload(sk, tool));
    try {
      const res = await fetch('/api/scene/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sketches, tool: tool || 'line', label: (tool || 'line') + ' sketch' }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.parts && C().applyState) C().applyState(data);
    } catch (err) {
      console.warn('History sketch record failed', err);
    }
  }

  async function recordOp(tool, params, extra) {
    try {
      await fetch('/api/history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool, kind: tool, label: extra?.label || tool, params: params || { tool }, ...(extra || {}) }),
      });
    } catch (err) {
      console.warn('History record failed', err);
    }
  }

  async function syncSketches() {
    const sketches = (C().getDrawnSketches ? C().getDrawnSketches() : []).map(sk => sketchPayload(sk, sk.tool || sk.kind));
    try {
      await fetch('/api/sketches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sketches }),
      });
    } catch (_) {}
  }

  function restoreSketches(state) {
    if (!state || !Array.isArray(state.sketches)) return;
    if (C().hydrateDrawnSketches) {
      C().hydrateDrawnSketches(state.sketches);
      return;
    }
    const cur = C().getDrawnSketches ? C().getDrawnSketches() : null;
    if (!cur) return;
    cur.splice(0, cur.length);
    for (const rec of state.sketches) {
      const sk = { ...(rec.data || {}), id: rec.id, kind: rec.kind || rec.data?.kind, tool: rec.tool };
      cur.push(sk);
    }
    try { C().renderDrawnSketches?.(); } catch (_) {}
  }

  function hookSketchCommits() {
    const wrap = (name) => {
      const orig = window[name];
      // Functions live in module scope; hook via ChipCAD after boot.
    };
    void wrap;
  }

  function collapseReferenceHistory(hist, state) {
    const parts = (state && state.parts) || [];
    const byId = new Map(parts.map(p => [p.id, p]));
    const out = [];
    for (let i = 0; i < hist.length; i++) {
      const h = hist[i];
      const part = h.part_id ? byId.get(h.part_id) : null;
      const group = part && part.is_reference ? part.reference_group : null;
      if (!group) {
        out.push({ id: h.id, tool: h.tool, label: h.label, index: i, ref: !!(h.params && h.params.reference) });
        continue;
      }
      let j = i;
      while (j + 1 < hist.length) {
        const n = hist[j + 1];
        const np = n.part_id ? byId.get(n.part_id) : null;
        if (!np || np.reference_group !== group || n.tool !== h.tool) break;
        j += 1;
      }
      const members = parts.filter(p => p.reference_group === group);
      const title = (window.ChipCAD && window.ChipCAD.referencePartTitle)
        ? window.ChipCAD.referencePartTitle(members)
        : ((members[0] && members[0].name) || 'Reference Part') + ' · REF (' + members.length + ' subparts)';
      const verb = /import/i.test(h.tool) || /import/i.test(h.label || '') ? 'Import ' : ((h.label || h.tool) + ' ');
      out.push({ id: h.id, tool: h.tool, label: verb + title, index: j, ref: true });
      i = j;
    }
    return out;
  }

  function renderSceneHistory() {
    const host = document.getElementById('hist-section') || document.getElementById('scene-history');
    const state = C().getState ? C().getState() : null;
    const hist = state && Array.isArray(state.history) ? state.history : [];
    let el = document.getElementById('scene-history-list');
    if (!el) {
      el = document.createElement('div');
      el.id = 'scene-history-list';
      el.className = 'scene-history-list';
      const sec = document.getElementById('hist-section');
      if (sec) sec.appendChild(el);
      else document.getElementById('inspector')?.appendChild(el);
    }
    if (!hist.length) {
      el.innerHTML = '';
      return;
    }
    const rows = collapseReferenceHistory(hist, state);
    el.innerHTML = '<div class="insp-title" style="margin-top:8px"><span>Scene History</span>'
      + '<label class="scene-hist-wheel-lab" title="Hover the Scene History list and roll the mouse wheel to scrub"><input type="checkbox" id="scene-hist-wheel-check"> Wheel</label></div>'
      + rows.map((h, i) => '<div class="hist-row scene-hist-row" data-hist-id="' + h.id + '" data-hist-index="' + h.index + '" data-tool="' + h.tool + '" title="' + String(h.label || h.tool).replace(/"/g, '') + '">'
        + '<div class="hist-row-head"><span class="hist-num">' + (i + 1) + '</span><span class="hist-label">' + String(h.label || h.tool).replace(/[&<>]/g, '') + (h.ref ? ' <span class="cc-ref-badge">REF</span>' : '') + '</span></div></div>').join('');
    el.querySelectorAll('.scene-hist-row').forEach(row => {
      row.onclick = () => previewSceneHistory(Number(row.dataset.histIndex));
      row.ondblclick = () => editSceneEntry(row.dataset.histId);
    });
    wireSceneHistoryWheel(el, hist.length);
    void host;
  }

  let sceneHistIndex = null;
  async function previewSceneHistory(index) {
    const state = C().getState ? C().getState() : null;
    const hist = state && Array.isArray(state.history) ? state.history : [];
    if (!hist.length) return;
    const n = Math.max(0, Math.min(hist.length - 1, index));
    sceneHistIndex = n;
    try {
      const res = await fetch('/api/scene/history_preview?upto=' + n, { cache: 'no-store' });
      const preview = await res.json();
      if (C().applySceneHistoryPreview) C().applySceneHistoryPreview(preview);
      document.querySelectorAll('.scene-hist-row').forEach((row) => {
        row.classList.toggle('active', Number(row.dataset.histIndex) === n);
      });
    } catch (err) {
      console.warn('Scene history preview failed', err);
    }
  }

  function wireSceneHistoryWheel(el, len) {
    if (el._sceneWheelWired) return;
    el._sceneWheelWired = true;
    el.addEventListener('wheel', (e) => {
      const box = document.getElementById('scene-hist-wheel-check');
      if (box && !box.checked && !e.altKey) return;
      e.preventDefault();
      e.stopPropagation();
      const state = C().getState ? C().getState() : null;
      const hist = state && Array.isArray(state.history) ? state.history : [];
      if (!hist.length) return;
      const cur = sceneHistIndex == null ? hist.length - 1 : sceneHistIndex;
      const next = e.deltaY > 0 ? Math.min(hist.length - 1, cur + 1) : Math.max(0, cur - 1);
      previewSceneHistory(next);
    }, { passive: false });
    void len;
  }

  async function editSceneEntry(id) {
    const state = C().getState ? C().getState() : null;
    const entry = (state?.history || []).find(h => h.id === id);
    if (!entry) return;
    if (entry.tool === 'polypipe' && entry.part_id && window.ChipCADPolyPipe?.openEdit) {
      window.ChipCADPolyPipe.openEdit(entry.part_id, entry.step_id || null);
      return;
    }
    if (entry.part_id && window.ChipCADHistory?.openEditor) {
      const part = (state.parts || []).find(p => p.id === entry.part_id);
      if (part) {
        const n = entry.step_id ? (1 + (part.steps || []).findIndex(s => s.id === entry.step_id) + 1) : 1;
        window.ChipCADHistory.openEditor(Math.max(1, n));
      }
    }
  }

  function boot() {
    hookSketchCommits();
    const prev = C().applyState;
    if (prev && !prev._histWrapped) {
      const wrapped = (st, focus) => {
        prev(st, focus);
        restoreSketches(st);
        renderSceneHistory();
      };
      wrapped._histWrapped = true;
      if (window.ChipCAD) window.ChipCAD.applyState = wrapped;
    }
    renderSceneHistory();
  }

  window.ChipCADHistoryOps = {
    TOOL_REGISTRY,
    recordSketch,
    recordOp,
    syncSketches,
    restoreSketches,
    renderSceneHistory,
    boot,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(boot, 0));
  else setTimeout(boot, 0);
})();
