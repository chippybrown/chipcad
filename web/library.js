// ChipCAD 0.1.60 Home hub: File, My Library, and Catalogs.
(function () {
  let items = [];
  let folders = [];
  let tree = [];
  let filter = { view: 'recent', ext: '', folder: '', q: '', groupVersions: true };
  let selected = null;
  let sortMode = 'newest';
  let preview = freshPreview();
  let orbitTimer = null;
  let inspector = null;
  const previewCache = new Map();

  function freshPreview() {
    return { mode: '3d', bg: 'gray', xray: false, color: true, explode: 0, section: { x: 1, y: 1, z: 1, flipX: false, flipY: false, flipZ: false } };
  }

  function cad() { return window.ChipCAD; }
  function thumbUrl(it) { return '/api/library/thumb?path=' + encodeURIComponent(it.path); }

  function ensure() {
    let root = document.getElementById('home-hub');
    if (root) return root;
    root = document.createElement('div');
    root.id = 'home-hub';
    root.style.cssText = 'display:none;position:fixed;inset:0;z-index:80;background:#f8fafc;color:#0f172a;font:13px system-ui,sans-serif;flex-direction:column;overflow:hidden';
    root.innerHTML = `
      <header style="display:flex;gap:8px;align-items:center;padding:10px 14px;border-bottom:1px solid #e2e8f0;background:#fff;flex-wrap:wrap">
        <strong>Home</strong>
        <button data-file="new">New</button>
        <button data-file="open">Open</button>
        <button data-file="save">Save</button>
        <button data-file="savenewver">Save New Version</button>
        <button data-file="import">Import</button>
        <button data-file="export">Export</button>
        <button data-file="catalog">Catalogs</button>
        <input id="home-search" placeholder="Search projects and parts" style="flex:1;min-width:180px;padding:6px 8px;border:1px solid #cbd5e1;border-radius:8px">
        <select id="home-sort"><option value="newest">Newest</option><option value="used">Recently used</option></select>
        <label style="display:flex;gap:4px;align-items:center"><input id="home-group" type="checkbox" checked> Group Versions</label>
        <button id="home-back">Back to Design</button>
      </header>
      <div style="display:flex;gap:6px;padding:8px 14px;flex-wrap:wrap" id="home-views"></div>
      <div id="home-grid" style="flex:1;overflow-x:hidden;overflow-y:auto;padding:12px 14px;display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px;align-content:start"></div>
      <div id="home-inspect" style="display:none;position:absolute;inset:56px 16px 16px 16px;background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:12px;overflow:auto"></div>`;
    document.body.appendChild(root);
    root.querySelector('#home-back').onclick = close;
    root.querySelector('#home-search').oninput = (e) => { filter.q = e.target.value; render(); };
    root.querySelector('#home-sort').onchange = (e) => { sortMode = e.target.value; render(); };
    root.querySelector('#home-group').onchange = (e) => { filter.groupVersions = e.target.checked; render(); };
    root.querySelectorAll('[data-file]').forEach((btn) => {
      btn.onclick = () => runFile(btn.dataset.file);
    });
    return root;
  }

  function runFile(action) {
    const C = cad();
    if (action === 'catalog') { window.openCatalogHub && window.openCatalogHub(); return; }
    if (action === 'import') { document.getElementById('btn-import-step')?.click(); return; }
    if (action === 'export') { document.querySelector('[data-export="step"]')?.click(); return; }
    const map = { new: 'new', open: 'open', save: 'save', savenewver: 'savenewver' };
    const item = document.querySelector(`[data-file-action="${map[action]}"]`);
    if (item) item.click();
    else if (action === 'new' && C) C.showToast('New project');
  }

  async function load() {
    const res = await fetch('/api/library/scan');
    const data = await res.json();
    items = data.items || [];
    folders = data.folders || [];
    tree = data.tree || [];
    render();
  }

  function visible() {
    let list = items.filter((it) => {
      if (filter.view === 'starred' && !it.starred) return false;
      if (filter.view === 'projects' && !/\.(chipcad|json)$/i.test(it.name) && it.ext !== 'fusion' && it.ext !== 'chipcad') return false;
      if (filter.view === 'parts' && (/\.chipcad/i.test(it.name) || it.ext === 'fusion')) return false;
      if (filter.ext && it.ext !== filter.ext) return false;
      if (filter.folder && it.folder !== filter.folder && !(it.path || '').startsWith(filter.folder)) return false;
      if (filter.q && !(it.name || '').toLowerCase().includes(filter.q.toLowerCase())) return false;
      return true;
    });
    if (!filter.groupVersions) {
      list = list.flatMap((it) => (it.versions && it.versions.length ? it.versions.map((v) => Object.assign({}, it, v, { versions: it.versions })) : [it]));
    }
    list.sort((a, b) => (sortMode === 'used' ? (b.modified_ms || 0) - (a.modified_ms || 0) : (b.modified_ms || 0) - (a.modified_ms || 0)));
    if (filter.view === 'recent') list = list.slice(0, 60);
    return list;
  }

  function render() {
    const root = ensure();
    const views = root.querySelector('#home-views');
    views.innerHTML = '';
    for (const [id, label] of [['recent', 'Recent'], ['projects', 'My Projects'], ['parts', 'Parts'], ['starred', 'Starred'], ['folders', 'Folders']]) {
      const b = document.createElement('button');
      b.textContent = label;
      b.style.cssText = 'border:0;border-radius:999px;padding:4px 10px;cursor:pointer;background:' + (filter.view === id ? '#dbeafe' : '#e2e8f0');
      b.onclick = () => { filter.view = id; render(); };
      views.appendChild(b);
    }
    if (filter.view === 'folders') {
      for (const row of (tree.length ? tree : folders.map((folder) => ({ folder })))) {
        const folder = row.folder || row;
        const b = document.createElement('button');
        b.textContent = String(folder).split(/[\\/]/).pop() || folder;
        b.title = folder;
        b.onclick = () => { filter.folder = folder; filter.view = 'recent'; render(); };
        views.appendChild(b);
      }
    }
    const grid = root.querySelector('#home-grid');
    grid.innerHTML = '';
    const list = visible();
    if (!list.length) {
      const empty = document.createElement('div');
      empty.style.cssText = 'grid-column:1/-1;padding:28px;color:#64748b';
      empty.textContent = 'No projects or parts in this view yet. Use Import, Catalogs, or Folders to add files.';
      grid.appendChild(empty);
    }
    for (const it of list) {
      const card = document.createElement('button');
      card.type = 'button';
      card.style.cssText = 'text-align:left;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:8px;cursor:pointer;min-width:0';
      const badge = it.version_badge ? `<span style="font-size:11px;color:#1d4ed8">${it.version_badge}</span>` : '';
      card.innerHTML = `<img alt="" data-thumb="${thumbUrl(it)}" style="width:100%;height:110px;object-fit:cover;border-radius:8px;background:#e2e8f0"><div style="margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${it.name}</div>${badge}`;
      card.onclick = () => { selected = it; openInspect(it); };
      grid.appendChild(card);
    }
    fillThumbs(grid);
  }

  function fillThumbs(grid) {
    const imgs = [...grid.querySelectorAll('img[data-thumb]')];
    let next = 0;
    const pump = () => {
      if (next >= imgs.length) return;
      const img = imgs[next++];
      img.onload = pump;
      img.onerror = pump;
      img.src = img.dataset.thumb;
    };
    for (let i = 0; i < 3; i++) pump();
  }

  async function openInspect(it) {
    disposeInspector();
    preview = freshPreview();
    const root = ensure();
    const panel = root.querySelector('#home-inspect');
    panel.style.display = 'block';
    panel.innerHTML = `
      <div style="display:flex;justify-content:space-between;gap:8px;align-items:center">
        <strong>${it.name}</strong>
        <button id="insp-close">×</button>
      </div>
      <div id="insp-view" style="height:min(62vh,640px);width:100%;margin-top:8px;border-radius:8px;overflow:hidden;background:#e5e7eb;position:relative"></div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;align-items:center">
        <button id="insp-mode">2D / 3D</button>
        <label>X <input id="insp-x" type="range" min="0" max="100" value="100"></label>
        <label>Y <input id="insp-y" type="range" min="0" max="100" value="100"></label>
        <label>Z <input id="insp-z" type="range" min="0" max="100" value="100"></label>
        <button id="insp-flip">Flip section</button>
        <label>Explode <input id="insp-explode" type="range" min="-100" max="100" value="0"></label>
        <button id="insp-xray">X-ray</button>
        <button id="insp-color">Color</button>
        <button id="insp-bg">Background</button>
        <button id="insp-reset">Reset</button>
      </div>
      <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
        <button id="insp-edit">Open to Edit</button>
        <button id="insp-insert">Insert as Part</button>
        <button id="insp-version">Save New Version</button>
        <button id="insp-export">Export</button>
      </div>`;
    panel.querySelector('#insp-close').onclick = () => { panel.style.display = 'none'; stopOrbit(); disposeInspector(); };
    panel.querySelector('#insp-mode').onclick = () => { preview.mode = preview.mode === '3d' ? '2d' : '3d'; showInspectPreview(it); };
    panel.querySelector('#insp-xray').onclick = () => { preview.xray = !preview.xray; applyInspector(); };
    panel.querySelector('#insp-color').onclick = () => { preview.color = !preview.color; applyInspector(); };
    panel.querySelector('#insp-bg').onclick = () => { preview.bg = preview.bg === 'white' ? 'gray' : preview.bg === 'gray' ? 'dark' : 'white'; applyInspector(); };
    panel.querySelector('#insp-reset').onclick = () => {
      preview = freshPreview();
      preview.explode = 0;
      openInspect(it);
    };
    panel.querySelector('#insp-flip').onclick = () => { preview.section.flipX = !preview.section.flipX; preview.section.flipY = !preview.section.flipY; preview.section.flipZ = !preview.section.flipZ; applyInspector(); };
    for (const axis of ['x', 'y', 'z']) {
      panel.querySelector('#insp-' + axis).oninput = (e) => { preview.section[axis] = Number(e.target.value) / 100; applyInspector(); };
    }
    panel.querySelector('#insp-explode').oninput = (e) => { preview.explode = Number(e.target.value) / 100; applyInspector(); };
    panel.querySelector('#insp-edit').onclick = () => openItem(it, true);
    panel.querySelector('#insp-insert').onclick = () => openItem(it, false);
    panel.querySelector('#insp-version').onclick = () => document.querySelector('[data-file-action="savenewver"]')?.click();
    panel.querySelector('#insp-export').onclick = () => document.querySelector('[data-export="step"]')?.click();
    showInspectPreview(it);
  }

  function paintStageImage(box, src, readyImg) {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:100%;height:100%;display:block';
    const draw = (img) => {
      const w = Math.max(box.clientWidth || 2, 2);
      const h = Math.max(box.clientHeight || 2, 2);
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      const probe = document.createElement('canvas');
      probe.width = 1; probe.height = 1;
      const pctx = probe.getContext('2d');
      pctx.drawImage(img, 0, 0, 1, 1);
      const px = pctx.getImageData(0, 0, 1, 1).data;
      ctx.fillStyle = `rgb(${px[0]},${px[1]},${px[2]})`;
      ctx.fillRect(0, 0, w, h);
      const scale = Math.min(w / img.width, h / img.height);
      const dw = img.width * scale;
      const dh = img.height * scale;
      ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
    };
    box.innerHTML = '';
    box.appendChild(canvas);
    if (readyImg && readyImg.complete) draw(readyImg);
    else {
      const img = new Image();
      img.onload = () => draw(img);
      img.src = src;
    }
  }

  function bgColor() {
    return preview.bg === 'white' ? '#ffffff' : preview.bg === 'dark' ? '#0f172a' : '#e5e7eb';
  }

  async function showInspectPreview(it) {
    const box = document.getElementById('insp-view');
    if (!box) return;
    box.style.background = bgColor();
    stopOrbit();
    if (it.ext === 'fusion' && preview.mode === '2d') {
      let frame = 0;
      const img = document.createElement('img');
      img.style.cssText = 'position:absolute;width:1px;height:1px;opacity:0';
      const paint = () => {
        img.onload = () => paintStageImage(box, img.src, img);
        img.onerror = () => paintStageImage(box, thumbUrl(it));
        img.src = '/api/library/orbit?path=' + encodeURIComponent(it.path) + '&frame=' + frame;
      };
      paint();
      orbitTimer = setInterval(() => { frame = (frame + 1) % 12; paint(); }, 180);
      box.onwheel = (e) => { e.preventDefault(); frame = (frame + (e.deltaY > 0 ? 1 : 11)) % 12; paint(); };
      return;
    }
    let data = previewCache.get(it.path);
    if (!data) {
      const res = await fetch('/api/library/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: it.path }) });
      data = await res.json().catch(() => ({}));
      if (res.ok && data.meshes && data.meshes.length) previewCache.set(it.path, data);
    }
    if (!data || !data.meshes || !data.meshes.length || !cad() || !cad().THREE) {
      box.innerHTML = `<img alt="" src="${thumbUrl(it)}" style="width:100%;height:100%;object-fit:contain;display:block;background:${bgColor()}">`;
      return;
    }
    draw3d(box, data.meshes, preview.mode === '2d');
  }

  function isPictureMesh(m, box) {
    if (m.image) return true;
    const name = String(m.name || '');
    const layer = String(m.layer || '');
    if (/^image\b/i.test(name) || /picture/i.test(name) || /^pictures$/i.test(layer)) return true;
    if (!box) return false;
    const size = new (cad().THREE.Vector3)();
    box.getSize(size);
    const dims = [size.x, size.y, size.z].sort((a, b) => a - b);
    return dims[0] < 1.5 && dims[2] > 5000;
  }

  function disposeInspector() {
    if (!inspector) return;
    inspector.alive = false;
    try { inspector.renderer.dispose(); } catch (_) {}
    inspector = null;
  }

  function draw3d(box, meshes, ortho) {
    const T = cad().THREE;
    disposeInspector();
    box.innerHTML = '';
    box.style.background = bgColor();
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:100%;height:100%;display:block';
    box.appendChild(canvas);
    const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: false });
    renderer.localClippingEnabled = true;
    const scene = new T.Scene();
    const camera = ortho ? new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 1e7) : new T.PerspectiveCamera(40, 1, 0.1, 1e7);
    scene.add(new T.AmbientLight(0xffffff, 0.55));
    const light = new T.DirectionalLight(0xffffff, 0.95);
    light.position.set(40, -30, 80);
    scene.add(light);
    const fill = new T.DirectionalLight(0xffffff, 0.35);
    fill.position.set(-30, 40, 20);
    scene.add(fill);
    const bounds = new T.Box3();
    const partMeshes = [];
    const fitBounds = new T.Box3();
    const spans = [];
    meshes.forEach((m) => {
      if (m.visible === false || m.image) return;
      const geo = new T.BufferGeometry();
      const pos = (m.positions || []).map((v) => Number.isFinite(v) ? v : 0);
      if (pos.length < 9) return;
      geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
      if (m.indices && m.indices.length >= 3) geo.setIndex(m.indices);
      geo.computeVertexNormals();
      geo.computeBoundingBox();
      const picture = isPictureMesh(m, geo.boundingBox);
      if (picture) return;
      if (geo.boundingBox) {
        const span = new T.Vector3();
        geo.boundingBox.getSize(span);
        spans.push({ box: geo.boundingBox.clone(), diag: span.length() });
        fitBounds.union(geo.boundingBox);
        bounds.union(geo.boundingBox);
      }
      const raw = String(m.color || '#f4f1ea');
      const white = /^#f{3,6}$/i.test(raw) || raw.toLowerCase() === '#ffffff';
      const mat = new T.MeshStandardMaterial({
        color: white ? '#f3f0e8' : raw,
        roughness: 0.72,
        metalness: 0.02,
        side: T.DoubleSide,
        clippingPlanes: [],
        clipShadows: false,
      });
      const mesh = new T.Mesh(geo, mat);
      mesh.userData.baseColor = white ? '#f3f0e8' : raw;
      mesh.userData.diag = geo.boundingBox ? geo.boundingBox.getSize(new T.Vector3()).length() : 0;
      scene.add(mesh);
      const edges = new T.LineSegments(new T.EdgesGeometry(geo, 25), new T.LineBasicMaterial({ color: 0x334155 }));
      mesh.add(edges);
      partMeshes.push(mesh);
    });
    if (spans.length) {
      const diags = spans.map((s) => s.diag).sort((a, b) => a - b);
      const median = diags[Math.floor(diags.length / 2)] || 1;
      fitBounds.makeEmpty();
      spans.forEach((s) => { if (s.diag <= median * 3) fitBounds.union(s.box); });
      partMeshes.forEach((mesh) => { if (mesh.userData.diag > median * 3) mesh.visible = false; });
    }
    if (!fitBounds.isEmpty()) bounds.copy(fitBounds);
    if (bounds.isEmpty()) bounds.set(new T.Vector3(-10, -10, -10), new T.Vector3(10, 10, 10));
    const size = new T.Vector3();
    bounds.getSize(size);
    const center = new T.Vector3();
    bounds.getCenter(center);
    const radius = Math.max(size.length() * 1.35, 40);
    camera.near = Math.max(radius / 500, 0.05);
    camera.far = Math.max(radius * 20, 1000);
    let yaw = 0.6, pitch = 0.4, drag = null;
    canvas.onpointerdown = (e) => { drag = { x: e.clientX, y: e.clientY }; };
    canvas.onpointerup = () => { drag = null; };
    canvas.onpointermove = (e) => {
      if (!drag || !inspector) return;
      inspector.yaw += (e.clientX - drag.x) * 0.01;
      inspector.pitch += (e.clientY - drag.y) * 0.01;
      drag = { x: e.clientX, y: e.clientY };
    };
    inspector = { alive: true, renderer, scene, camera, box, bounds, size, center, radius, yaw, pitch, partMeshes, T };
    applyInspector();
    const tick = () => {
      if (!inspector || !inspector.alive || !document.body.contains(canvas)) return;
      const w = Math.max(box.clientWidth || 2, 2);
      const h = Math.max(box.clientHeight || 2, 2);
      renderer.setSize(w, h, false);
      if (camera.isOrthographicCamera) {
        const aspect = w / h;
        const half = Math.max(radius * 0.55, 1);
        camera.left = -half * aspect;
        camera.right = half * aspect;
        camera.top = half;
        camera.bottom = -half;
      } else {
        camera.aspect = w / h;
      }
      camera.updateProjectionMatrix();
      camera.position.set(center.x + Math.cos(inspector.yaw) * radius, center.y + Math.sin(inspector.yaw) * radius, center.z + radius * 0.45 + inspector.pitch * radius * 0.2);
      camera.lookAt(center);
      camera.updateMatrixWorld(true);
      renderer.render(scene, camera);
      requestAnimationFrame(tick);
    };
    tick();
  }

  function sectionPlane(axis, flip, t) {
    const T = inspector.T;
    const min = inspector.bounds.min.getComponent(axis);
    const max = inspector.bounds.max.getComponent(axis);
    const size = Math.max(max - min, 1e-6);
    const normal = new T.Vector3();
    if (!flip) {
      const pos = min + size * t;
      normal.setComponent(axis, -1);
      return new T.Plane(normal, pos);
    }
    const pos = max - size * t;
    normal.setComponent(axis, 1);
    return new T.Plane(normal, -pos);
  }

  function applyInspector() {
    const box = document.getElementById('insp-view');
    if (box) box.style.background = bgColor();
    if (!inspector) return;
    const T = inspector.T;
    inspector.scene.background = new T.Color(bgColor());
    if (preview.mode !== '3d') return;
    const planes = [
      sectionPlane(0, preview.section.flipX, preview.section.x),
      sectionPlane(1, preview.section.flipY, preview.section.y),
      sectionPlane(2, preview.section.flipZ, preview.section.z),
    ];
    const span = Math.max(inspector.size.length(), 1);
    inspector.partMeshes.forEach((mesh) => {
      mesh.material.color.set(preview.color ? (mesh.userData.baseColor || '#94a3b8') : '#cbd5e1');
      mesh.material.transparent = !!preview.xray;
      mesh.material.opacity = preview.xray ? 0.35 : 1;
      mesh.material.clippingPlanes = planes;
      mesh.material.needsUpdate = true;
      mesh.geometry.computeBoundingBox();
      const c = new T.Vector3();
      mesh.geometry.boundingBox.getCenter(c);
      const dir = c.clone().sub(inspector.center);
      if (dir.lengthSq() < 1e-8) dir.set(1, 0, 0);
      dir.normalize();
      mesh.position.copy(dir.multiplyScalar(preview.explode * span * 0.55));
    });
    inspector.renderer.render(inspector.scene, inspector.camera);
  }

  function stopOrbit() {
    if (orbitTimer) clearInterval(orbitTimer);
    orbitTimer = null;
  }

  async function openItem(it, replace) {
    if (it.ext === 'fusion') {
      const r = await fetch('/api/import/fusion', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: it.path }) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) { cad().showToast(data.error || 'Could not import Fusion export', true); return; }
      if (data.state) cad().applyState(data.state);
      close();
      cad().showToast('Imported ' + it.name);
      return;
    }
    if (replace && (/\.(chipcad|json)$/i.test(it.name) || it.ext === 'chipcad')) {
      const r = await fetch('/api/projects/open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: it.path, filename: it.name }) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) { cad().showToast(data.error || 'Could not open project', true); return; }
      if (data.state) cad().applyState(data.state);
      close();
      return;
    }
    const res = await fetch('/api/library/insert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: it.path, as_reference: false }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { cad().showToast(data.error || 'Insert failed', true); return; }
    cad().applyPartsDelta(data);
    close();
  }

  function open() {
    const root = ensure();
    root.style.display = 'flex';
    load();
  }
  function close() {
    const root = document.getElementById('home-hub');
    if (root) root.style.display = 'none';
    const panel = document.getElementById('home-inspect');
    if (panel) panel.style.display = 'none';
    stopOrbit();
  }

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const root = document.getElementById('home-hub');
    if (!root || root.style.display === 'none') return;
    const panel = document.getElementById('home-inspect');
    if (panel && panel.style.display !== 'none') { panel.style.display = 'none'; stopOrbit(); e.stopPropagation(); return; }
    close();
    e.stopPropagation();
  }, true);

  function boot() {
    let btn = document.getElementById('btn-home-hub');
    if (!btn) {
      const brand = document.querySelector('.brand');
      btn = document.createElement('button');
      btn.id = 'btn-home-hub';
      btn.className = 'cad-group-btn';
      btn.textContent = 'Home';
      btn.title = 'Home: File, My Library, and Catalogs';
      if (brand && brand.parentElement) brand.parentElement.insertBefore(btn, brand.nextSibling);
      else document.body.appendChild(btn);
    }
    btn.onclick = open;
    const lib = document.getElementById('btn-tb-library');
    if (lib) lib.onclick = open;
    const cat = document.getElementById('btn-tb-catalog');
    if (cat) cat.onclick = () => { open(); window.openCatalogHub && window.openCatalogHub(); };
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
