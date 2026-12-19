// ChipCAD CC-129: Two-part Boolean Subtract / Union / Intersect UX
// Select 2+ parts (Ctrl/Cmd-click in viewport or Parts tree, or Box Select), right-click ->
// "Boolean: Subtract (Cut)" / "Union (Join)" / "Intersect". The Boolean HUD opens pre-set to that
// operation with Target (Keep) vs Tool (Cutter) auto-picked, tinted in the 3D viewport, with a
// one-click Swap. Enter / OK / Apply runs POST /api/parts/boolean; Esc / Cancel dismisses.
(function () {
  'use strict';
  const C = () => window.ChipCAD || {};
  const TARGET_COL = 0x0d9488; // teal
  const TOOL_COL = 0xf97316;   // orange/red

  // ---------------- selection tracking ----------------
  let lastMode = 'click';      // 'click' (ordered) | 'box' (unordered)
  let boxAt = 0;
  let rmbSnap = null;          // selection captured on right-button press, before the menu may alter it
  const order = [];            // part ids in the order they were (multi-)selected by clicks

  function parts() { return C().getState?.()?.parts || []; }
  function partById(id) { return parts().find(p => p.id === id) || null; }
  function nameOf(id) { return partById(id)?.name || id; }

function syncBox() {
    const t = window.__cc129BoxSelectAt || 0;
    if (t && t !== boxAt && t > clickAt) { lastMode = 'box'; boxAt = t; order.length = 0; }
  }
  function syncBoxSafe() { try { syncBox(); } catch (_) {} }
  function currentSelection() {
    const c = C();
    const exists = new Set(parts().map(p => p.id));
    const out = [];
    const add = (id) => { if (id && exists.has(id) && !out.includes(id)) out.push(id); };
    syncBoxSafe();
    const grp = c.getMultiSelectedPartIds?.() || [];
    if (grp.length > 1) { for (const id of grp) add(id); return { ids: out, mode: lastMode }; }
    const sel = c.getSelection?.() || {};
    // viewport Ctrl/Cmd-click multi-selects faces/edges, possibly across parts: keep click order
    const faceParts = [];
    for (const f of (sel.faces || [])) if (f?.partId && !faceParts.includes(f.partId)) faceParts.push(f.partId);
    for (const e of (sel.edges || [])) if (e?.partId && !faceParts.includes(e.partId)) faceParts.push(e.partId);
    if (sel.vertex?.partId && !faceParts.includes(sel.vertex.partId)) faceParts.push(sel.vertex.partId);
    if (faceParts.length > 1) {
      // if our click-order record covers these parts, use it (first clicked first)
      const ord = order.filter(id => faceParts.includes(id));
      for (const id of (ord.length === faceParts.length ? ord : faceParts)) add(id);
      return { ids: out, mode: 'click' };
    }
    for (const id of grp) add(id);
    for (const id of faceParts) add(id);
    add(sel.partId);
    return { ids: out, mode: 'click' };
  }

  function bboxVolume(id) {
    const p = partById(id);
    if (!p || !p.bbox_min || !p.bbox_max) return 0;
    return Math.max(0, p.bbox_max[0] - p.bbox_min[0]) * Math.max(0, p.bbox_max[1] - p.bbox_min[1]) * Math.max(0, p.bbox_max[2] - p.bbox_min[2]);
  }
  function autoPick(ids, mode) {
    if (ids.length < 2) return { target: ids[0] || null, tools: [], how: 'single' };
    if (mode === 'box') {
      const sorted = [...ids].sort((a, b) => bboxVolume(b) - bboxVolume(a));
      return { target: sorted[0], tools: sorted.slice(1), how: 'size' };
    }
    return { target: ids[0], tools: ids.slice(1), how: 'order' };
  }

  // Track click order of parts (viewport + tree), and box-select finishing.
  let clickAt = 0;
  function noteClicked(partId, additive) {
    clickAt = performance.now();
    if (!partId) return;
    if (!additive) { order.length = 0; order.push(partId); lastMode = 'click'; return; }
    if (!order.length) {
      const sel = C().getSelection?.() || {};
      if (sel.partId && sel.partId !== partId) order.push(sel.partId);
    }
    const i = order.indexOf(partId);
    if (i >= 0) order.splice(i, 1); else order.push(partId);
    lastMode = 'click';
  }
  function partAtEvent(e) {
    try {
      const eng = C().getInferenceEngine?.();
      const sub = eng ? eng.pickSubEntity(e) : null;
      return sub ? sub.partId : null;
    } catch (_) { return null; }
  }
  function installTracking() {
    const canvas = C().renderer?.domElement;
    if (canvas) {
      canvas.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const tool = C().getActiveTool?.();
        if (tool && tool !== 'select') return;
        const pid = partAtEvent(e);
        const additive = !!(e.ctrlKey || e.metaKey || e.shiftKey);
        canvas.__cc129Down = { pid, additive, x: e.clientX, y: e.clientY };
      }, true);
      canvas.addEventListener('pointerup', (e) => {
        const d = canvas.__cc129Down; canvas.__cc129Down = null;
        if (!d || e.button !== 0) return;
        if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return; // drag (box select / orbit)
        if (performance.now() - boxAt < 300) return;
        setTimeout(() => noteClicked(d.pid, d.additive), 0);
      }, true);
    }
    const list = document.querySelector('.parts-list') || document.getElementById('parts-list');
    if (list) {
      list.addEventListener('click', (e) => {
        const row = e.target.closest?.('.part-row');
        if (!row) return;
        const pid = row.dataset.partId || (row.dataset.key || '').replace(/^p:/, '');
        noteClicked(pid, !!(e.ctrlKey || e.metaKey || e.shiftKey));
      }, true);
    }
    // box select: a left-drag marquee that was visible marks the selection as unordered

    // snapshot selection on right-button press (viewport or tree) before menus change it
    window.addEventListener('pointerdown', (e) => {
      if (e.button === 2) rmbSnap = { ...currentSelection(), t: performance.now() };
    }, true);
    window.addEventListener('contextmenu', (e) => {
      if (!rmbSnap || performance.now() - rmbSnap.t > 1500) rmbSnap = { ...currentSelection(), t: performance.now() };
    }, true);
  }

  // ---------------- 3D highlight + badges ----------------
  const S = { open: false, op: 'subtract', target: null, tools: [], how: '', keep: false, busy: false };
  const savedMats = new Map();
  let badgeLayer = null;
  let badgeRaf = 0;

  function clearHighlights() {
    const meshes = C().getPartMeshes?.();
    for (const [id, m] of savedMats) {
      const e = meshes?.get(id);
      if (e && e.mesh && e.mesh.userData && e.mesh.userData.cc129Tinted) { e.mesh.material = m; delete e.mesh.userData.cc129Tinted; }
    }
    savedMats.clear();
    if (badgeLayer) badgeLayer.innerHTML = '';
  }
  function highlight() {
    clearHighlights();
    const THREE = C().THREE; const meshes = C().getPartMeshes?.();
    if (!THREE || !meshes || !S.open) return;
    const paint = (id, col, tool) => {
      const e = meshes.get(id);
      if (!e || !e.mesh) return;
      if (!savedMats.has(id)) savedMats.set(id, e.mesh.material);
      const base = savedMats.get(id);
      const m = Array.isArray(base) ? base[0].clone() : base.clone();
      m.color = new THREE.Color(col);
      if (m.emissive) m.emissive = new THREE.Color(col).multiplyScalar(tool ? 0.2 : 0.3);
      if (tool) { m.transparent = true; m.opacity = 0.55; m.depthWrite = false; }
      e.mesh.material = m;
      e.mesh.userData = e.mesh.userData || {};
      e.mesh.userData.cc129Tinted = true;
    };
    for (const t of S.tools) if (t !== S.target) paint(t, TOOL_COL, true);
    if (S.target) paint(S.target, TARGET_COL, false);
    updateBadges();
  }
  function ensureBadgeLayer() {
    if (badgeLayer) return badgeLayer;
    badgeLayer = document.createElement('div');
    badgeLayer.id = 'cc129-badges';
    (document.getElementById('viewport-wrap') || document.body).appendChild(badgeLayer);
    return badgeLayer;
  }
  function updateBadges() {
    if (!S.open) { if (badgeLayer) badgeLayer.innerHTML = ''; return; }
    const layer = ensureBadgeLayer();
    layer.innerHTML = '';
    const wrap = document.getElementById('viewport-wrap') || document.body;
    const wr = wrap.getBoundingClientRect();
    const mk = (id, text, cls) => {
      const p = partById(id);
      if (!p || !p.bbox_min) return;
      // anchor at the right-most projected top corner so the badge sits clear of the left-side HUD
      let s = null;
      for (const cx of [p.bbox_min[0], p.bbox_max[0]]) for (const cy of [p.bbox_min[1], p.bbox_max[1]]) {
        const q = C().projectToScreen?.([cx, cy, p.bbox_max[2]]);
        if (q && (!s || q.x > s.x)) s = q;
      }
      if (!s) return;
      const b = document.createElement('div');
      b.className = 'cc129-badge ' + cls;
      b.textContent = text;
      b.dataset.partId = id;
      b.style.left = (s.x - wr.left + 14) + 'px';
      b.style.top = (s.y - wr.top) + 'px';
      layer.appendChild(b);
    };
    if (S.target) mk(S.target, 'Target · Keep', 'target');
    S.tools.forEach((t, i) => { if (t !== S.target) mk(t, S.op === 'subtract' ? 'Tool · Cutter' : 'Tool', 'tool'); });
  }
  function badgeLoop() {
    if (!S.open) { badgeRaf = 0; return; }
    updateBadges();
    badgeRaf = requestAnimationFrame(badgeLoop);
  }

  // ---------------- HUD ----------------
  const hud = () => document.getElementById('hud-v014');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const OP_LABEL = { subtract: 'Subtract (Cut)', union: 'Union (Join)', intersect: 'Intersect' };

  function hudHtml() {
    const all = parts();
    const opts = (selId) => all.map(p => '<option value="' + esc(p.id) + '"' + (p.id === selId ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('');
    const toolRows = all.map(p => '<label class="check-label cc129-tool-row' + (p.id === S.target ? ' is-target' : '') + '"><input type="checkbox" class="v-bool-tool cc129-tool" value="' + esc(p.id) + '"' + (S.tools.includes(p.id) && p.id !== S.target ? ' checked' : '') + (p.id === S.target ? ' disabled' : '') + '/> <span class="cc129-dot ' + (S.tools.includes(p.id) && p.id !== S.target ? 'tool' : '') + '"></span>' + esc(p.name) + (p.id === S.target ? ' <span class="cc129-mini">(Target)</span>' : '') + '</label>').join('');
    const how = S.how === 'order' ? 'Target = first part you selected' : S.how === 'size' ? 'Target = larger part (box selection)' : '';
    const pills = ['subtract', 'union', 'intersect'].map(op => '<button type="button" class="seg-btn cc129-op' + (S.op === op ? ' active' : '') + '" data-op="' + op + '">' + OP_LABEL[op] + '</button>').join('');
    return '<div class="hud-title"><span>Boolean Combine</span><button class="hud-close" id="v014-hud-close" title="Close (Esc)">×</button></div>'
      + '<div class="v014-hud-body cc129-body">'
      + '<div class="seg-toggle full-width cc129-ops" role="tablist">' + pills + '</div>'
      + '<div class="cc129-role target"><span class="cc129-badge-chip target">Target · Keep</span><select id="v-bool-tgt" class="v-in">' + opts(S.target) + '</select></div>'
      + '<button type="button" id="cc129-swap" class="tb-btn cc129-swap" title="Swap Target and Tool">⇄ Swap Target &amp; Tool</button>'
      + '<div class="cc129-role tool"><span class="cc129-badge-chip tool">' + (S.op === 'subtract' ? 'Tool · Cutter' : 'Tool Part(s)') + '</span></div>'
      + '<div class="v-list cc129-tools">' + toolRows + '</div>'
      + (how ? '<div class="cc129-how">' + how + ' · use ⇄ Swap to flip</div>' : '')
      + '<label class="check-label"><input id="v-bool-keep" type="checkbox"' + (S.keep ? ' checked' : '') + '/> Keep Tool Parts</label>'
      + '<div class="cc129-actions"><button type="button" id="cc129-cancel" class="tb-btn">Cancel</button><button type="button" id="v-bool-go" class="tb-btn primary">OK / Apply</button></div>'
      + '<div class="cc129-keys">Enter = Apply · Esc = Cancel</div>'
      + '</div>';
  }

  function renderHud() {
    const h = hud(); if (!h) return;
    h.innerHTML = hudHtml();
    h.classList.add('cc129-bool-hud');
    h.querySelector('#v014-hud-close').onclick = () => close(true);
    h.querySelector('#cc129-cancel').onclick = () => close(true);
    h.querySelectorAll('.cc129-op').forEach(b => b.onclick = () => { S.op = b.dataset.op; renderHud(); highlight(); });
    h.querySelector('#v-bool-tgt').onchange = (e) => {
      const old = S.target;
      S.target = e.target.value;
      S.tools = S.tools.filter(t => t !== S.target);
      if (old && old !== S.target && !S.tools.length) S.tools = [old];
      S.how = 'manual';
      renderHud(); highlight();
    };
    h.querySelectorAll('.cc129-tool').forEach(cb => cb.onchange = () => {
      S.tools = [...h.querySelectorAll('.cc129-tool:checked')].map(x => x.value).filter(id => id !== S.target);
      S.how = 'manual';
      renderHud(); highlight();
    });
    h.querySelector('#cc129-swap').onclick = () => swap();
    h.querySelector('#v-bool-keep').onchange = (e) => { S.keep = e.target.checked; };
    h.querySelector('#v-bool-go').onclick = () => apply();
  }

  function swap() {
    if (!S.target || !S.tools.length) { C().showToast?.('Pick a Target and a Tool to swap', true); return; }
    const newTarget = S.tools[0];
    const rest = S.tools.slice(1);
    S.tools = [S.target, ...rest];
    S.target = newTarget;
    S.how = 'manual';
    renderHud(); highlight();
  }

  function open(opts = {}) {
    const h = hud(); if (!h) return;
    let ids = opts.ids, mode = opts.mode;
    if (!ids) {
      const snap = (opts.fromMenu && rmbSnap && performance.now() - rmbSnap.t < 8000) ? rmbSnap : currentSelection();
      ids = snap.ids; mode = snap.mode;
    }
    ids = (ids || []).filter(id => partById(id));
    S.op = ['subtract', 'union', 'intersect'].includes(opts.op) ? opts.op : 'subtract';
    S.keep = false;
    if (ids.length >= 2) {
      const pick = autoPick(ids, mode);
      S.target = pick.target; S.tools = pick.tools; S.how = pick.how;
    } else {
      const all = parts();
      S.target = ids[0] || C().getSelectedPartId?.() || all[0]?.id || null;
      const other = all.find(p => p.id !== S.target);
      S.tools = other ? [other.id] : [];
      S.how = '';
    }
    S.open = true;
    h.classList.remove('hidden');
    renderHud();
    highlight();
    if (!badgeRaf) badgeRaf = requestAnimationFrame(badgeLoop);
    const n = S.tools.length;
    C().setHint?.('Boolean ' + OP_LABEL[S.op] + ': Target (teal) is kept, Tool' + (n > 1 ? 's' : '') + ' (orange) ' + (S.op === 'subtract' ? 'cut away' : 'combine') + '. ⇄ Swap flips them · Enter applies · Esc cancels.');
  }

  function close(resetTool) {
    if (!S.open && !(hud() && hud().classList.contains('cc129-bool-hud'))) return;
    S.open = false;
    clearHighlights();
    const h = hud();
    if (h) { h.classList.add('hidden'); h.classList.remove('cc129-bool-hud'); }
    if (resetTool) { try { C().setTool?.('select'); } catch (_) {} }
  }

  async function apply() {
    if (!S.open || S.busy) return;
    const tools = S.tools.filter(t => t !== S.target);
    if (!S.target || !tools.length) { C().showToast?.('Pick a Target and at least one Tool part', true); return; }
    S.busy = true;
    const opName = OP_LABEL[S.op];
    let res = null;
    try {
      const r = await fetch('/api/parts/boolean', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target_id: S.target, tool_ids: tools, op: S.op, keep_tools: !!S.keep }) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) { C().showToast?.(data.error || ('Boolean ' + opName + ' failed'), true); return; }
      res = data;
      close(false);
      if (data.state) C().applyState?.(data.state, data.id || null);
      try { C().clearSelection?.(); } catch (_) {}
      C().showToast?.('Boolean ' + opName + ' complete');
    } catch (err) {
      C().showToast?.('Connection error: ' + err.message, true);
    } finally { S.busy = false; }
    return res;
  }

  // ---------------- context menus ----------------
  function menuSelection() {
    if (rmbSnap && performance.now() - rmbSnap.t < 8000 && rmbSnap.ids.length >= 2) return rmbSnap;
    return currentSelection();
  }
  function decorateMenu(menu) {
    if (!menu || menu.dataset.cc129Done || menu.classList.contains('cc75-pp-menu')) return;
    const isVp = menu.classList.contains('cc71-menu');
    const isTree = menu.classList.contains('tree-ctx-menu');
    if (!isVp && !isTree) return;
    if (isVp && menu.dataset.kind === 'empty') return;
    const sel = menuSelection();
    if (sel.ids.length < 2) return;
    if (isTree) {
      const key = menu.dataset.key;
      if (!key) return;
    }
    menu.dataset.cc129Done = '1';
    const sep = document.createElement('div'); sep.className = 'cc71-sep';
    const head = document.createElement('div'); head.className = 'cc71-head cc129-ctx-head';
    head.textContent = 'Boolean · ' + sel.ids.length + ' parts selected';
    const frag = [sep, head];
    for (const op of ['subtract', 'union', 'intersect']) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = (op === 'subtract' ? 'Boolean: ' : '') + OP_LABEL[op];
      b.dataset.action = 'boolean_' + op;
      b.dataset.cc129Op = op;
      b.onclick = (e) => {
        e.stopPropagation();
        menu.remove();
        open({ op, ids: sel.ids, mode: sel.mode });
      };
      frag.push(b);
    }
    // place before the trailing Delete item when present, otherwise append (before Joinery section)
    const joinHead = menu.querySelector('.cj-ctx-head');
    const anchor = joinHead ? joinHead.previousElementSibling : null;
    for (const n of frag) { if (anchor) menu.insertBefore(n, anchor); else if (joinHead) menu.insertBefore(n, joinHead); else menu.appendChild(n); }
    const r = menu.getBoundingClientRect();
    if (r.bottom > window.innerHeight - 4) menu.style.top = Math.max(4, window.innerHeight - r.height - 6) + 'px';
    if (r.right > window.innerWidth - 4) menu.style.left = Math.max(4, window.innerWidth - r.width - 6) + 'px';
  }

  function init() {
    installTracking();
    new MutationObserver((muts) => {
      for (const mu of muts) for (const n of mu.addedNodes) {
        if (n.nodeType === 1 && n.classList && (n.classList.contains('ctx-menu'))) decorateMenu(n);
      }
    }).observe(document.body, { childList: true });
    const h = hud();
    if (h) new MutationObserver(() => {
      if (S.open && (h.classList.contains('hidden') || !h.classList.contains('cc129-bool-hud'))) { S.open = false; clearHighlights(); }
    }).observe(h, { attributes: true, attributeFilter: ['class'], childList: true });
    window.addEventListener('keydown', (e) => {
      if (!S.open) return;
      const t = e.target;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
      else if (e.key === 'Enter' && !(t && (t.tagName === 'TEXTAREA' || t.isContentEditable))) { e.preventDefault(); e.stopPropagation(); apply(); }
    }, true);
    // scene rebuilds (theme switch, undo) recreate meshes: re-apply tints while open
    let lastCount = -1;
    setInterval(() => {
      if (!S.open) return;
      const meshes = C().getPartMeshes?.();
      if (!meshes) return;
      const ids = [S.target, ...S.tools].filter(Boolean);
      if (ids.some(id => { const e = meshes.get(id); return e && e.mesh && !e.mesh.userData?.cc129Tinted; })) { savedMats.clear(); highlight(); }
    }, 400);

    window.ChipCADBoolean = {
      open, close, swap, apply, highlight,
      getSelection: currentSelection,
      getState: () => JSON.parse(JSON.stringify({ ...S, lastMode })),
    };
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(init, 0));
  else setTimeout(init, 0);
})();
