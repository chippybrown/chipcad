// ChipCAD 0.1.57: Parameters drawer, CAD/CAM tabs, import options.
(function () {
  const CAM_KEY = 'chipcad.camUrl';
  const camUrl = () => (localStorage.getItem(CAM_KEY) || 'http://127.0.0.1:7842').replace(/\/$/, '');

  function ready(fn) {
    if (window.ChipCAD) fn();
    else setTimeout(() => ready(fn), 40);
  }

  function paramList() {
    const meta = window.ChipCAD?.getState?.()?.scene_meta || {};
    const list = meta.v014 && Array.isArray(meta.v014.parameters) ? meta.v014.parameters : [];
    return list;
  }

  function isAuto(name) { return /^d\d+$/i.test(name || ''); }

  function sortedParams() {
    const list = paramList().slice();
    const named = list.filter(p => !isAuto(p.name)).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const auto = list.filter(p => isAuto(p.name)).sort((a, b) => Number(String(a.name).slice(1)) - Number(String(b.name).slice(1)));
    return { named, auto };
  }

  function varsNow() {
    const vars = {};
    for (const p of paramList()) {
      const n = Number(p.value);
      if (p.name && Number.isFinite(n)) vars[p.name] = n;
    }
    return vars;
  }

  function evalExpr(expr) {
    if (window.ChipCADExpr && window.ChipCADExpr.evalLengthMm) {
      const r = window.ChipCADExpr.evalLengthMm(expr, { vars: varsNow() });
      if (r && r.ok) return r.valueMm;
    }
    const n = Number(expr);
    return Number.isFinite(n) ? n : NaN;
  }

  function saveParams(list) {
    const C = window.ChipCAD;
    const meta = { ...(C.getState()?.scene_meta || {}) };
    meta.v014 = { ...(meta.v014 || {}), parameters: list };
    C.saveSceneMeta(meta);
  }

  function renameParam(oldName, newName) {
    if (!oldName || !newName || oldName === newName) return;
    const list = paramList().map(p => {
      const expr = String(p.expr || '').replace(new RegExp('\\b' + oldName + '\\b', 'g'), newName);
      return p.name === oldName ? { ...p, name: newName, expr } : { ...p, expr };
    });
    saveParams(list);
    const dims = window.ChipCAD.getPlacedDims?.() || [];
    for (const d of dims) {
      if (d.paramName === oldName) d.paramName = newName;
    }
  }

  function highlightDim(name, on) {
    document.querySelectorAll('.placed-dim, .dim-pill, [data-param]').forEach(el => {
      if ((el.dataset.param || '') === name) el.classList.toggle('fx-hot', !!on);
    });
    document.querySelectorAll('#fx-drawer tr[data-param]').forEach(tr => {
      tr.classList.toggle('fx-hot', !!on && tr.dataset.param === name);
    });
  }

  function syncAutoDims() {
    const dims = window.ChipCAD?.getPlacedDims?.() || [];
    const list = paramList().slice();
    const used = new Set(list.map(p => p.name));
    let n = 1;
    const nextAuto = () => {
      while (used.has('d' + n)) n += 1;
      const name = 'd' + n;
      used.add(name);
      n += 1;
      return name;
    };
    let changed = false;
    for (const d of dims) {
      if (!d || d.mode === 'reference') continue;
      const len = Math.hypot(d.p2[0] - d.p1[0], d.p2[1] - d.p1[1], d.p2[2] - d.p1[2]);
      if (!(len > 0.05)) continue;
      if (!d.paramName) {
        d.paramName = nextAuto();
        window.ChipCAD.setPlacedDimParam?.(d.id, d.paramName);
        changed = true;
      }
      const existing = list.find(p => p.name === d.paramName);
      if (!existing) {
        list.push({ name: d.paramName, expr: String(Number(len.toFixed(3))), value: len, dimId: d.id });
        changed = true;
      } else if (!isAuto(existing.name) || Math.abs(Number(existing.value) - len) > 0.01) {
        if (isAuto(existing.name)) {
          existing.expr = String(Number(len.toFixed(3)));
          existing.value = len;
          changed = true;
        }
      }
    }
    if (changed) saveParams(list);
  }

  function renderDrawer() {
    const body = document.getElementById('fx-drawer-body');
    if (!body) return;
    syncAutoDims();
    const { named, auto } = sortedParams();
    const row = (p) => `<tr data-param="${p.name}"><td><input class="fx-name" value="${p.name}" /></td><td><input class="fx-expr" value="${p.expr || ''}" /></td><td>${Number.isFinite(Number(p.value)) ? Number(p.value).toFixed(2) : ''}</td></tr>`;
    body.innerHTML = `<table class="fx-table"><thead><tr><th>Name</th><th>Expression</th><th>Value</th></tr></thead><tbody>
      ${named.map(row).join('')}
      ${named.length && auto.length ? '<tr class="fx-divider"><td colspan="3">Dimensions</td></tr>' : ''}
      ${auto.map(row).join('')}
    </tbody></table>
    <div class="fx-add"><input id="fx-new-name" placeholder="height" /><input id="fx-new-expr" placeholder='36"' /><button type="button" id="fx-add">Add</button></div>`;
    body.querySelectorAll('tr[data-param]').forEach(tr => {
      const name = tr.dataset.param;
      tr.addEventListener('mouseenter', () => highlightDim(name, true));
      tr.addEventListener('mouseleave', () => highlightDim(name, false));
      tr.addEventListener('click', () => {
        highlightDim(name, true);
        const dim = (window.ChipCAD.getPlacedDims?.() || []).find(d => d.paramName === name);
        if (dim) window.ChipCAD.refreshDimensions?.();
      });
      tr.querySelector('.fx-name').addEventListener('change', (e) => {
        renameParam(name, e.target.value.trim());
        renderDrawer();
      });
      tr.querySelector('.fx-expr').addEventListener('change', (e) => {
        const list = paramList().map(p => p.name === name ? { ...p, expr: e.target.value, value: evalExpr(e.target.value) } : p);
        saveParams(list);
        window.ChipCADParametric?.onParametersEdited?.();
        renderDrawer();
      });
    });
    body.querySelector('#fx-add').onclick = () => {
      const name = body.querySelector('#fx-new-name').value.trim();
      const expr = body.querySelector('#fx-new-expr').value.trim();
      if (!name || !expr) return;
      const list = paramList().filter(p => p.name !== name);
      list.push({ name, expr, value: evalExpr(expr) });
      saveParams(list);
      renderDrawer();
    };
  }

  function ensureFx() {
    const header = document.querySelector('header.toolbar');
    if (!header || document.getElementById('btn-fx')) return;
    const btn = document.createElement('button');
    btn.id = 'btn-fx';
    btn.className = 'tb-btn chip-btn';
    btn.textContent = 'fx';
    btn.title = 'Parameters';
    header.appendChild(btn);
    const drawer = document.createElement('aside');
    drawer.id = 'fx-drawer';
    drawer.hidden = true;
    drawer.innerHTML = '<div class="fx-head" id="fx-drag"><b>Parameters (fx)</b><button type="button" id="fx-close" title="Close">×</button></div><div id="fx-drawer-body"></div>';
    document.body.appendChild(drawer);
    btn.onclick = () => { drawer.hidden = !drawer.hidden; if (!drawer.hidden) renderDrawer(); };
    const head = drawer.querySelector('#fx-drag');
    let drag = null;
    head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('#fx-close')) return;
      const r = drawer.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      head.setPointerCapture(e.pointerId);
    });
    head.addEventListener('pointermove', (e) => {
      if (!drag) return;
      drawer.style.left = Math.max(8, e.clientX - drag.dx) + 'px';
      drawer.style.top = Math.max(8, e.clientY - drag.dy) + 'px';
      drawer.style.right = 'auto';
    });
    head.addEventListener('pointerup', () => { drag = null; });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !drawer.hidden) { drawer.hidden = true; }
    });
    document.addEventListener('pointerover', (e) => {
      const el = e.target && e.target.closest && e.target.closest('.placed-dim-badge, .live-dim-pill, .placed-dim, .dim-pill');
      if (!el || !el.dataset.param) return;
      highlightDim(el.dataset.param, true);
    });
    document.addEventListener('pointerout', (e) => {
      const el = e.target && e.target.closest && e.target.closest('.placed-dim-badge, .live-dim-pill, .placed-dim, .dim-pill');
      if (!el || !el.dataset.param) return;
      highlightDim(el.dataset.param, false);
    });
    drawer.querySelector('#fx-close').onclick = () => { drawer.hidden = true; };
  }

  async function applyInlineDimension(rec, raw) {
    const text = String(raw || '').trim();
    const m = text.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/);
    if (!m) {
      const v = evalExpr(text);
      if (!Number.isFinite(v)) return false;
      if (/[A-Za-z_+\-*/]/.test(text) && window.ChipCAD) {
        // Expression without a new name still drives the dimension.
        return false;
      }
      return false;
    }
    const name = m[1];
    const expr = m[2].trim();
    const value = evalExpr(expr);
    if (!Number.isFinite(value)) return false;
    const list = paramList().filter(p => p.name !== name);
    list.push({ name, expr, value });
    saveParams(list);
    if (rec && rec.ref) rec.ref.paramName = name;
    if (rec && rec.el) rec.el.dataset.param = name;
    const drawer = document.getElementById('fx-drawer');
    if (drawer && !drawer.hidden) renderDrawer();
    return true;
  }

  function ensureCam() {
    const header = document.querySelector('header.toolbar');
    if (!header || document.getElementById('mode-cad')) return;
    const wrap = document.createElement('div');
    wrap.id = 'cad-cam-tabs';
    wrap.innerHTML = '<button type="button" id="mode-cad" class="tb-btn chip-btn">CAD</button><button type="button" id="mode-cam" class="tb-btn chip-btn">CAM</button>';
    header.appendChild(wrap);
    const panel = document.createElement('div');
    panel.id = 'cam-panel';
    panel.hidden = true;
    panel.innerHTML = '<div id="cam-status"></div><iframe id="cam-frame" title="ChipCAM"></iframe>';
    document.body.appendChild(panel);
    const showCad = () => { panel.hidden = true; document.body.classList.remove('cam-mode'); };
    const showCam = async () => {
      panel.hidden = false;
      document.body.classList.add('cam-mode');
      const status = panel.querySelector('#cam-status');
      const frame = panel.querySelector('#cam-frame');
      status.textContent = 'Connecting to ChipCAM…';
      try {
        const health = await fetch(camUrl() + '/api/health', { mode: 'cors' });
        if (!health.ok) throw new Error('ChipCAM did not respond');
        try {
          const state = window.ChipCAD.getState?.();
          await fetch(camUrl() + '/api/chipcad/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ parts: state?.parts || [], name: state?.project_name || 'ChipCAD' }),
          });
        } catch (_) {}
        frame.src = camUrl() + '/';
        status.textContent = '';
      } catch (err) {
        frame.removeAttribute('src');
        status.innerHTML = 'ChipCAM is not running at ' + camUrl() + '. <button type="button" id="cam-retry">Retry</button>';
        status.querySelector('#cam-retry').onclick = showCam;
      }
    };
    wrap.querySelector('#mode-cad').onclick = showCad;
    wrap.querySelector('#mode-cam').onclick = showCam;
    window.ChipCADSendToCam = showCam;
  }

  function ensureImportToggle() {
    if (document.getElementById('import-meshes-as-solids')) return;
    const menu = document.getElementById('file-dropdown');
    if (!menu) return;
    const label = document.createElement('label');
    label.className = 'dd-item';
    label.innerHTML = '<input id="import-meshes-as-solids" type="checkbox" checked /> Import meshes as solids';
    menu.appendChild(label);
    const box = label.querySelector('input');
    box.checked = localStorage.getItem('chipcad.importMeshesAsSolids') !== '0';
    box.onchange = () => localStorage.setItem('chipcad.importMeshesAsSolids', box.checked ? '1' : '0');
  }

  function applyUiScale(scale) {
    const next = scale === 1 ? 1 : 0.75;
    document.documentElement.style.setProperty('--ui-scale', String(next));
    try { localStorage.setItem('chipcad.uiScale', String(next)); } catch (_) {}
    document.getElementById('ui-scale-compact')?.classList.toggle('active', next === 0.75);
    document.getElementById('ui-scale-full')?.classList.toggle('active', next === 1);
  }
  window.applyUiScale = applyUiScale;

  ready(() => {
    let scale = 0.75;
    try {
      const saved = Number(localStorage.getItem('chipcad.uiScale'));
      if (saved === 1 || saved === 0.75) scale = saved;
    } catch (_) {}
    applyUiScale(scale);
    document.getElementById('ui-scale-compact')?.addEventListener('click', () => applyUiScale(0.75));
    document.getElementById('ui-scale-full')?.addEventListener('click', () => applyUiScale(1));
    ensureFx();
    ensureCam();
    ensureImportToggle();
    window.ChipCADFx = { applyInlineDimension, renderDrawer, renameParam };
    const style = document.createElement('style');
    style.textContent = `
      #fx-drawer { position: fixed; top: 72px; right: 24px; width: min(420px, 92vw); max-height: min(70vh, 560px); background: var(--panel, #fff); color: var(--text, #0f172a); border: 1px solid var(--border, #cbd5e1); border-radius: 14px; z-index: 40; overflow: auto; padding: 0 0 12px; box-shadow: 0 18px 40px rgba(15,23,42,.22); }
      #fx-drawer .fx-head { display: flex; align-items: center; justify-content: space-between; padding: 10px 12px; font-size: 15px; color: var(--text, #0f172a); cursor: grab; border-bottom: 1px solid var(--border, #e2e8f0); background: var(--panel-2, #f8fafc); border-radius: 14px 14px 0 0; }
      #fx-drawer .fx-head button { border: 0; background: transparent; font-size: 20px; cursor: pointer; color: inherit; }
      #fx-drawer[hidden], #cam-panel[hidden] { display: none; }
      #fx-drawer-body { padding: 10px 12px 0; }
      .fx-table { width: 100%; border-collapse: collapse; font-size: 13px; }
      .fx-table th { padding: 6px 4px; text-align: left; color: #0f172a; font-weight: 700; background: #e2e8f0; }
      .fx-table td { padding: 5px 4px; text-align: left; color: #0f172a; }
      .fx-table input { width: 100%; min-height: 28px; padding: 4px 6px; color: #0f172a; background: #fff; border: 1px solid #94a3b8; border-radius: 6px; }
      .fx-add { display: flex; gap: 6px; margin-top: 12px; }
      .fx-add input { flex: 1; min-height: 28px; }
      .fx-divider td { padding-top: 8px; color: #64748b; border-top: 1px solid #e2e8f0; }
      .fx-hot { outline: 2px solid #2563eb; background: #eff6ff; }
      #cad-cam-tabs { display: flex; gap: 4px; margin-left: 8px; }
      #cam-panel { position: fixed; inset: 52px 0 0 0; z-index: 25; background: #f8fafc; }
      #cam-frame { width: 100%; height: calc(100% - 28px); border: 0; }
      #cam-status { padding: 6px 10px; }
      body.cam-mode .workspace { visibility: hidden; }
      .cc-proj-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 8px; }
      .cc-proj-card { display: flex; flex-direction: column; text-align: left; }
      .cc-proj-thumb { width: 100%; height: 84px; object-fit: cover; background: #e2e8f0; }
      .cc-proj-thumb-fallback { display: flex; align-items: center; justify-content: center; font-size: 28px; color: #475569; }
      .cc-open-pathbar { display: flex; gap: 6px; margin: 8px 0; }
    `;
    document.head.appendChild(style);
  });
})();
