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
      if ((el.dataset.param || el.textContent || '').includes(name)) el.classList.toggle('fx-hot', !!on);
    });
  }

  function renderDrawer() {
    const body = document.getElementById('fx-drawer-body');
    if (!body) return;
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
    drawer.innerHTML = '<div class="fx-head"><b>Parameters</b><button type="button" id="fx-close">×</button></div><div id="fx-drawer-body"></div>';
    document.body.appendChild(drawer);
    btn.onclick = () => { drawer.hidden = !drawer.hidden; if (!drawer.hidden) renderDrawer(); };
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
    const drawer = document.getElementById('fx-drawer');
    if (drawer && !drawer.hidden) renderDrawer();
    return false; // let the normal dimension apply path resize with the evaluated value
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
      #fx-drawer { position: fixed; top: 52px; right: 0; width: 320px; bottom: 0; background: #fff; border-left: 1px solid #cbd5e1; z-index: 30; overflow: auto; padding: 10px; }
      #fx-drawer[hidden], #cam-panel[hidden] { display: none; }
      .fx-table { width: 100%; border-collapse: collapse; font-size: 12px; }
      .fx-table input { width: 100%; }
      .fx-divider td { padding-top: 8px; color: #64748b; border-top: 1px solid #e2e8f0; }
      .fx-hot { outline: 2px solid #2563eb; }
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
