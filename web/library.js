// ChipCAD 0.1.58 My Library catalog.
(function () {
  let items = [];
  let folders = [];
  let filter = { view: 'all', ext: '', folder: '', q: '' };
  let selected = null;
  let previewMode = '2d';
  let previewBg = 0xf1f5f9;

  function cad() { return window.ChipCAD; }

  function ensure() {
    let root = document.getElementById('my-library');
    if (root) return root;
    root = document.createElement('div');
    root.id = 'my-library';
    root.style.cssText = 'display:none;position:fixed;inset:48px 16px 16px 16px;z-index:60;background:#f8fafc;border:1px solid #cbd5e1;border-radius:12px;box-shadow:0 16px 40px rgba(15,23,42,.2);grid-template-columns:220px 1fr 280px;overflow:hidden;font:13px system-ui,sans-serif;color:#0f172a';
    root.innerHTML = `
      <aside style="border-right:1px solid #e2e8f0;padding:10px;overflow:auto;background:#fff">
        <strong>Quick Views</strong>
        <div id="lib-views"></div>
        <strong>File Types</strong>
        <div id="lib-types"></div>
        <strong>Projects & Folders</strong>
        <div id="lib-folders"></div>
        <button id="lib-add-folder" style="margin-top:8px">Add folder</button>
      </aside>
      <section style="display:flex;flex-direction:column;min-width:0">
        <div style="display:flex;gap:8px;padding:10px;align-items:center">
          <input id="lib-search" placeholder="Search" style="flex:1;padding:6px 8px;border:1px solid #cbd5e1;border-radius:8px">
          <div id="lib-chips" style="display:flex;gap:4px;flex-wrap:wrap"></div>
          <button id="lib-close">Close</button>
        </div>
        <div id="lib-grid" style="padding:10px;overflow:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px"></div>
      </section>
      <section id="lib-detail" style="border-left:1px solid #e2e8f0;padding:10px;background:#fff;overflow:auto">
        <div id="lib-preview" style="height:180px;background:#f1f5f9;border-radius:8px;display:flex;align-items:center;justify-content:center;color:#64748b">Select a card</div>
        <div style="display:flex;gap:6px;margin-top:8px">
          <button id="lib-toggle-view">2D / 3D</button>
          <button id="lib-reset-view">Reset View</button>
          <button id="lib-bg">Background</button>
        </div>
        <div id="lib-detail-name" style="margin-top:8px;font-weight:600"></div>
        <div style="display:flex;flex-direction:column;gap:6px;margin-top:8px">
          <button id="lib-open">Open</button>
          <button id="lib-import">Import into Current Project</button>
          <button id="lib-ref">Insert as Reference Part</button>
        </div>
      </section>`;
    document.body.appendChild(root);
    root.querySelector('#lib-close').onclick = () => { root.style.display = 'none'; };
    root.querySelector('#lib-search').oninput = (e) => { filter.q = e.target.value; render(); };
    root.querySelector('#lib-add-folder').onclick = async () => {
      const path = prompt('Folder to scan');
      if (!path) return;
      folders = folders.concat([path]);
      await fetch('/api/library/folders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folders }) });
      await load();
    };
    root.querySelector('#lib-toggle-view').onclick = () => { previewMode = previewMode === '2d' ? '3d' : '2d'; showPreview(); };
    root.querySelector('#lib-reset-view').onclick = () => showPreview();
    root.querySelector('#lib-bg').onclick = () => { previewBg = previewBg === 0xf1f5f9 ? 0x0f172a : 0xf1f5f9; showPreview(); };
    root.querySelector('#lib-open').onclick = () => insertSelected(false, true);
    root.querySelector('#lib-import').onclick = () => insertSelected(false, false);
    root.querySelector('#lib-ref').onclick = () => insertSelected(true, false);
    return root;
  }

  async function load() {
    const res = await fetch('/api/library/scan');
    const data = await res.json();
    items = data.items || [];
    folders = data.folders || [];
    render();
  }

  function visible() {
    return items.filter((it) => {
      if (filter.view === 'starred' && !it.starred) return false;
      if (filter.ext && it.ext !== filter.ext) return false;
      if (filter.folder && it.folder !== filter.folder && !it.path.startsWith(filter.folder)) return false;
      if (filter.q && !it.name.toLowerCase().includes(filter.q.toLowerCase())) return false;
      return true;
    });
  }

  function render() {
    const root = ensure();
    const views = root.querySelector('#lib-views');
    views.innerHTML = '';
    for (const [id, label] of [['all', 'All'], ['starred', 'Starred / Keepers'], ['recent', 'Recent']]) {
      const b = document.createElement('button');
      b.textContent = label;
      b.style.cssText = 'display:block;width:100%;text-align:left;margin:4px 0;border:0;background:' + (filter.view === id ? '#dbeafe' : 'transparent') + ';padding:4px 6px;border-radius:6px;cursor:pointer';
      b.onclick = () => { filter.view = id; render(); };
      views.appendChild(b);
    }
    const types = root.querySelector('#lib-types');
    types.innerHTML = '';
    for (const ext of ['chipcad', 'sc', 'skp', 'step', 'stp', 'stl', '3mf']) {
      const b = document.createElement('button');
      b.textContent = ext;
      b.style.cssText = 'margin:2px;border:0;background:#e2e8f0;border-radius:999px;padding:2px 8px;cursor:pointer';
      b.onclick = () => { filter.ext = filter.ext === ext ? '' : ext; render(); };
      types.appendChild(b);
    }
    const fl = root.querySelector('#lib-folders');
    fl.innerHTML = '';
    for (const folder of folders) {
      const b = document.createElement('button');
      b.textContent = folder.split(/[\\/]/).pop() || folder;
      b.title = folder;
      b.style.cssText = 'display:block;width:100%;text-align:left;border:0;background:transparent;padding:3px 4px;cursor:pointer';
      b.onclick = () => { filter.folder = filter.folder === folder ? '' : folder; render(); };
      fl.appendChild(b);
    }
    const chips = root.querySelector('#lib-chips');
    chips.innerHTML = '';
    for (const [key, val] of [['ext', filter.ext], ['folder', filter.folder], ['q', filter.q]]) {
      if (!val) continue;
      const chip = document.createElement('button');
      chip.textContent = val + ' ×';
      chip.onclick = () => { filter[key] = ''; render(); };
      chips.appendChild(chip);
    }
    const grid = root.querySelector('#lib-grid');
    grid.innerHTML = '';
    const list = filter.view === 'recent' ? visible().slice(0, 40) : visible();
    for (const it of list) {
      const card = document.createElement('div');
      card.style.cssText = 'background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:8px;cursor:pointer;position:relative';
      card.innerHTML = `<div style="height:72px;border-radius:8px;background:linear-gradient(135deg,#e2e8f0,#f8fafc);display:flex;align-items:center;justify-content:center;color:#475569">${it.ext.toUpperCase()}</div><div style="margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${it.name}</div><button data-star style="position:absolute;top:6px;right:6px;border:0;background:transparent;cursor:pointer">${it.starred ? '★' : '☆'}</button>`;
      card.onclick = (e) => {
        if (e.target.closest('[data-star]')) return;
        selected = it;
        showPreview();
      };
      card.querySelector('[data-star]').onclick = async (e) => {
        e.stopPropagation();
        it.starred = !it.starred;
        await fetch('/api/library/star', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: it.path, starred: it.starred }) });
        render();
      };
      grid.appendChild(card);
    }
  }

  async function showPreview() {
    const root = ensure();
    const box = root.querySelector('#lib-preview');
    root.querySelector('#lib-detail-name').textContent = selected ? selected.name : '';
    if (!selected) { box.textContent = 'Select a card'; return; }
    box.textContent = 'Loading preview…';
    const res = await fetch('/api/library/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: selected.path }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.meshes || !data.meshes.length) {
      box.textContent = selected.ext.toUpperCase() + ' · ' + selected.name;
      return;
    }
    if (previewMode === '2d' || !cad() || !cad().THREE) {
      box.innerHTML = '';
      const canvas = document.createElement('canvas');
      canvas.width = 240; canvas.height = 160;
      box.appendChild(canvas);
      drawThumb(canvas, data.meshes);
      return;
    }
    orbitPreview(box, data.meshes);
  }

  function drawThumb(canvas, meshes) {
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#f1f5f9';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#334155';
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const pts = [];
    for (const m of meshes) {
      for (let i = 0; i < m.positions.length; i += 9) {
        const x = m.positions[i], y = m.positions[i + 2];
        pts.push([x, y]);
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
    }
    const sx = (canvas.width - 16) / Math.max(1, maxX - minX);
    const sy = (canvas.height - 16) / Math.max(1, maxY - minY);
    const s = Math.min(sx, sy);
    ctx.beginPath();
    for (const [x, y] of pts) {
      const px = 8 + (x - minX) * s;
      const py = canvas.height - 8 - (y - minY) * s;
      ctx.rect(px, py, 1.2, 1.2);
    }
    ctx.stroke();
  }

  function orbitPreview(box, meshes) {
    const T = cad().THREE;
    box.innerHTML = '';
    const canvas = document.createElement('canvas');
    canvas.width = 250; canvas.height = 170;
    box.appendChild(canvas);
    const renderer = new T.WebGLRenderer({ canvas, antialias: true });
    renderer.setSize(250, 170, false);
    const scene = new T.Scene();
    scene.background = new T.Color(previewBg);
    const camera = new T.PerspectiveCamera(40, 250 / 170, 0.1, 100000);
    camera.position.set(180, -220, 160);
    camera.lookAt(0, 0, 0);
    scene.add(new T.AmbientLight(0xffffff, 0.8));
    const light = new T.DirectionalLight(0xffffff, 0.7);
    light.position.set(40, -30, 80);
    scene.add(light);
    for (const m of meshes) {
      const geo = new T.BufferGeometry();
      geo.setAttribute('position', new T.Float32BufferAttribute(m.positions, 3));
      if (m.indices) geo.setIndex(m.indices);
      geo.computeVertexNormals();
      const mesh = new T.Mesh(geo, new T.MeshStandardMaterial({ color: m.color || '#94a3b8' }));
      scene.add(mesh);
    }
    let yaw = 0.6, pitch = 0.4, drag = null;
    canvas.onpointerdown = (e) => { drag = { x: e.clientX, y: e.clientY }; };
    window.addEventListener('pointerup', () => { drag = null; });
    canvas.onpointermove = (e) => {
      if (!drag) return;
      yaw += (e.clientX - drag.x) * 0.01;
      pitch += (e.clientY - drag.y) * 0.01;
      drag = { x: e.clientX, y: e.clientY };
    };
    const tick = () => {
      if (!document.body.contains(canvas)) { renderer.dispose(); return; }
      camera.position.set(Math.cos(yaw) * 280, Math.sin(yaw) * 280, 80 + pitch * 80);
      camera.lookAt(0, 0, 0);
      renderer.render(scene, camera);
      requestAnimationFrame(tick);
    };
    tick();
  }

  async function insertSelected(asReference, openNew) {
    if (!selected) return;
    if (openNew && /\.(chipcad|json)$/i.test(selected.name)) {
      cad().showToast('Open uses Import into Current Project for this build');
    }
    const res = await fetch('/api/library/insert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: selected.path, as_reference: asReference }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { cad().showToast(data.error || 'Insert failed', true); return; }
    cad().applyPartsDelta(data);
    cad().showToast(asReference ? 'Inserted Reference Part' : 'Imported into current project');
  }

  function boot() {
    const btn = document.getElementById('btn-tb-library');
    if (!btn) { setTimeout(boot, 200); return; }
    btn.onclick = async () => {
      const root = ensure();
      root.style.display = 'grid';
      await load();
    };
  }
  boot();
})();
