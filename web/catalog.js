// ChipCAD Catalog & External Import Hub (web/catalog.js)
// Tabbed modal for importing parts from:
// 1. McMaster-Carr (part lookup, curated shop hardware, STEP fetch + 1-click browser fallback & dropzone)
// 2. Thingiverse / Printables (URL / Thing ID / direct CAD URL lookup & import + quick search)
// 3. Onshape (document URL parser, local API keys, live STEP / STL export + public doc guide)
// 4. SketchUp (.skp & .dae direct import incl. 2021+ ZIP unwrap + 3D Warehouse search helper)

(() => {
  const MCMASTER_CATALOG = [
    // Fasteners
    { pn: '91251A194', cat: 'Fasteners', name: '1/4"-20 × 1" Socket Head Cap Screw', spec: 'Black-Oxide Alloy Steel, Hex Drive' },
    { pn: '91251A542', cat: 'Fasteners', name: '1/4"-20 × 1-1/2" Socket Head Cap Screw', spec: 'Black-Oxide Alloy Steel' },
    { pn: '91290A115', cat: 'Fasteners', name: 'M3 × 10 mm Socket Head Cap Screw', spec: 'DIN 912 Alloy Steel' },
    { pn: '91290A244', cat: 'Fasteners', name: 'M5 × 16 mm Socket Head Cap Screw', spec: 'DIN 912 Alloy Steel' },
    { pn: '94180A333', cat: 'Fasteners', name: 'M3 × 0.5 mm Heat-Set Threaded Insert', spec: 'Tapered Brass for 3D-Printed Parts' },
    { pn: '90592A016', cat: 'Fasteners', name: 'M5 × 0.8 mm Hex Nut', spec: 'Zinc-Plated Steel, DIN 934' },
    { pn: '90126A029', cat: 'Fasteners', name: '1/4" Flat Washer', spec: 'Zinc-Plated Steel, 0.625" OD' },
    { pn: '90295A120', cat: 'Fasteners', name: '1/4"-20 Nylon-Insert Locknut', spec: '18-8 Stainless Steel' },
    // Hinges
    { pn: '15835A13', cat: 'Hinges', name: 'Concealed European Cabinet Hinge (110°)', spec: '35 mm Cup, Full Overlay, Clip-On' },
    { pn: '1580A21', cat: 'Hinges', name: 'Surface-Mount Butt Hinge (2" × 2")', spec: '304 Stainless Steel, Removable Pin' },
    { pn: '1604A14', cat: 'Hinges', name: 'Continuous Piano Hinge (1-1/2" Open)', spec: '304 Stainless Steel, Pre-Drilled' },
    { pn: '1778A11', cat: 'Hinges', name: 'Lift-Off Door Hinge (Right Hand)', spec: 'Zinc-Plated Steel, 2" Leaf' },
    // Drawer Slides
    { pn: '1192A21', cat: 'Drawer Slides', name: '18" Side-Mount Ball-Bearing Drawer Slide', spec: 'Full Extension, 100 lb Capacity' },
    { pn: '1192A23', cat: 'Drawer Slides', name: '22" Side-Mount Ball-Bearing Drawer Slide', spec: 'Full Extension, 100 lb Capacity' },
    { pn: '1202A13', cat: 'Drawer Slides', name: '24" Heavy-Duty Drawer Slide', spec: 'Full Extension, 250 lb Capacity' },
    // Bearings
    { pn: '60355K501', cat: 'Bearings', name: '608-2RS Sealed Ball Bearing', spec: '8 mm ID × 22 mm OD × 7 mm W' },
    { pn: '5972K311', cat: 'Bearings', name: '6001-2RS Sealed Ball Bearing', spec: '12 mm ID × 28 mm OD × 8 mm W' },
    { pn: '6383K211', cat: 'Bearings', name: 'Oil-Embedded Bronze Sleeve Bearing', spec: '1/4" ID × 3/8" OD × 1/2" L' },
    { pn: '6655K47', cat: 'Bearings', name: 'Flanged Bronze Sleeve Bearing', spec: '1/2" ID × 5/8" OD × 3/4" L' },
    // T-Slot Extrusions
    { pn: '47065T101', cat: 'T-Slot Extrusions', name: '1" × 1" Single T-Slot Framing Rail', spec: '6105-T5 Anodized Aluminum (1010)' },
    { pn: '47065T102', cat: 'T-Slot Extrusions', name: '1" × 2" Double T-Slot Framing Rail', spec: '6105-T5 Anodized Aluminum (1020)' },
    { pn: '5537T101', cat: 'T-Slot Extrusions', name: '20 × 20 mm Metric T-Slot Rail', spec: 'Clear Anodized Aluminum (2020)' },
    { pn: '47065T239', cat: 'T-Slot Extrusions', name: '90° Gusseted Corner Bracket (1" Rail)', spec: 'Cast Aluminum, 2-Hole' },
    { pn: '47065T142', cat: 'T-Slot Extrusions', name: '1/4"-20 Drop-In T-Slot Nut', spec: 'Steel with Ball Spring for 1" Rail' },
  ];

  const MC_CATEGORIES = ['All', 'Fasteners', 'Hinges', 'Drawer Slides', 'Bearings', 'T-Slot Extrusions'];
  const MAKER_SHORTCUTS = ['Cabinet Handle', 'Drawer Organizer', 'Dust Collection Adapter', 'Cable Clip', 'Corner Bracket', 'Router Jig'];
  const WAREHOUSE_SHORTCUTS = ['Base Cabinet', 'Kitchen Sink', 'Drawer Pull', 'Workbench', 'Table Saw'];

  let activeTab = 'mcmaster';
  let activeMcCat = 'All';
  let catalogSettings = {
    onshape_access_key: '',
    has_onshape_secret: false,
    onshape_secret_masked: '',
    has_thingiverse_token: false,
    thingiverse_token_masked: '',
  };

  function bridge() {
    return window.__chipcadCatalogBridge || {};
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtBytes(n) {
    if (!n || n <= 0) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }

  async function apiJson(url, opts = {}) {
    const res = await fetch(url, {
      method: opts.method || 'GET',
      headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    let data = {};
    try { data = await res.json(); } catch (_) {}
    return { ok: res.ok, status: res.status, data };
  }

  function applyImportedState(state, message) {
    const b = bridge();
    if (state && typeof b.applyState === 'function') b.applyState(state);
    if (typeof b.fitView === 'function') b.fitView();
    if (message && typeof b.showToast === 'function') b.showToast(message);
  }

  function toast(msg, isError = false) {
    const b = bridge();
    if (typeof b.showToast === 'function') b.showToast(msg, isError);
  }

  function bytesToBase64(bytes) {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function base64ToUint8(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function importSkpOrDaeFile(file) {
    const buf = await file.arrayBuffer();
    let uploadBytes = new Uint8Array(buf);
    const lower = file.name.toLowerCase();

    // If this is a SketchUp 2021+ ZIP-wrapped .skp (PK), unwrap model.skp in-browser
    // using ChipCAD's existing readZip() helper so DEFLATE streams work everywhere cleanly.
    if (lower.endsWith('.skp') && uploadBytes.length >= 4 &&
        uploadBytes[0] === 0x50 && uploadBytes[1] === 0x4b && uploadBytes[2] === 0x03 && uploadBytes[3] === 0x04) {
      const b = bridge();
      if (typeof b.readZip === 'function') {
        try {
          const entries = await b.readZip(uploadBytes);
          const modelEntry = entries.get('model.skp') ||
            Array.from(entries.entries()).find(([k]) => k.toLowerCase().endsWith('.skp'))?.[1];
          if (modelEntry) {
            uploadBytes = await modelEntry.readBytes();
          }
        } catch (_) {
          // Fall back to server-side ZIP unwrap if needed
        }
      }
    }

    toast('Importing ' + file.name + '...');
    const r = await apiJson('/api/import/skp', {
      method: 'POST',
      body: { name: file.name, data_base64: bytesToBase64(uploadBytes) },
    });
    if (!r.ok) {
      throw new Error(r.data?.error || ('Could not import ' + file.name));
    }
    const info = r.data.info || {};
    const tris = info.triangle_count ? (' (' + info.triangle_count + ' triangles)') : '';
    applyImportedState(r.data.state, 'Imported SketchUp model "' + file.name + '"' + tris);
    return r.data;
  }

  // Expose SKP/DAE import helper to app.js so File -> Import and viewport drag-drop handle .skp/.dae too
  window.__chipcadImportSkpFile = importSkpOrDaeFile;

  async function importDroppedFiles(files, statusEl, onSuccess) {
    const b = bridge();
    let importedCount = 0;
    for (const file of files) {
      try {
        const lower = file.name.toLowerCase();
        if (lower.endsWith('.skp') || lower.endsWith('.dae')) {
          await importSkpOrDaeFile(file);
          importedCount++;
        } else if (typeof b.importCadFile === 'function') {
          await b.importCadFile(file);
          importedCount++;
        }
      } catch (err) {
        if (statusEl) {
          statusEl.className = 'cat-status error';
          statusEl.innerHTML = esc(err.message || ('Failed to import ' + file.name));
          statusEl.classList.remove('hidden');
        }
        toast(err.message || ('Failed to import ' + file.name), true);
        return;
      }
    }
    if (importedCount > 0 && typeof onSuccess === 'function') {
      onSuccess(importedCount);
    }
  }

  function wireDropzone(zoneEl, inputEl, statusEl, closeModalFn) {
    if (!zoneEl || !inputEl) return;
    zoneEl.addEventListener('click', () => inputEl.click());
    zoneEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      zoneEl.classList.add('dragover');
    });
    zoneEl.addEventListener('dragleave', () => zoneEl.classList.remove('dragover'));
    zoneEl.addEventListener('drop', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      zoneEl.classList.remove('dragover');
      const files = Array.from(e.dataTransfer?.files || []);
      if (!files.length) return;
      await importDroppedFiles(files, statusEl, () => closeModalFn());
    });
    inputEl.addEventListener('change', async () => {
      const files = Array.from(inputEl.files || []);
      inputEl.value = '';
      if (!files.length) return;
      await importDroppedFiles(files, statusEl, () => closeModalFn());
    });
  }

  async function loadSettings() {
    const r = await apiJson('/api/catalog/settings');
    if (r.ok && r.data) {
      catalogSettings = { ...catalogSettings, ...r.data };
    }
  }

  function parseOnshapeClient(raw) {
    const m = String(raw || '').trim().match(new RegExp('^https?://([^/]*onshape\.com)/documents/([a-zA-Z0-9]+)/(w|v|m)/([a-zA-Z0-9]+)/e/([a-zA-Z0-9]+)', 'i'));
    if (!m) return null;
    return { host: 'https://' + m[1], did: m[2], wvm: m[3].toLowerCase(), wvmid: m[4], eid: m[5] };
  }

  function closeCatalogModal() {
    document.querySelectorAll('.cat-modal-backdrop').forEach((el) => el.remove());
  }

  async function openCatalogHub(initialTab) {
    if (initialTab) activeTab = initialTab;
    closeCatalogModal();
    await loadSettings();

    const back = document.createElement('div');
    back.className = 'cc-modal-backdrop cat-modal-backdrop';
    back.innerHTML = `
      <div class="cc-modal cat-modal" role="dialog" aria-modal="true" aria-label="Catalog and External Import Hub">
        <div class="cc-modal-head cat-head">
          <div class="cat-title-wrap">
            <span class="cc-modal-title">Insert from Catalog / Web</span>
            <span class="cat-subtitle">Bring hardware, maker models, Onshape parts, and SketchUp files straight into ChipCAD</span>
          </div>
          <button type="button" class="cc-modal-x" id="cat-close-btn" title="Close (Esc)">✕</button>
        </div>

        <div class="cat-tabs" role="tablist">
          <button type="button" class="cat-tab" data-cat-tab="mcmaster" role="tab">McMaster-Carr</button>
          <button type="button" class="cat-tab" data-cat-tab="maker" role="tab">Thingiverse / Printables</button>
          <button type="button" class="cat-tab" data-cat-tab="onshape" role="tab">Onshape</button>
          <button type="button" class="cat-tab" data-cat-tab="sketchup" role="tab">SketchUp (.skp)</button>
        </div>

        <div class="cat-body" id="cat-body"></div>
      </div>
    `;
    document.body.appendChild(back);

    const bodyEl = back.querySelector('#cat-body');
    const close = () => closeCatalogModal();
    back.querySelector('#cat-close-btn').onclick = close;
    back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });

    const onEsc = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
        document.removeEventListener('keydown', onEsc, true);
      }
    };
    document.addEventListener('keydown', onEsc, true);

    function setTab(tab) {
      activeTab = tab;
      back.querySelectorAll('.cat-tab').forEach((btn) => {
        const active = btn.dataset.catTab === tab;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      if (tab === 'mcmaster') renderMcMaster(bodyEl, close);
      else if (tab === 'maker') renderMaker(bodyEl, close);
      else if (tab === 'onshape') renderOnshape(bodyEl, close);
      else if (tab === 'sketchup') renderSketchUp(bodyEl, close);
    }

    back.querySelectorAll('.cat-tab').forEach((btn) => {
      btn.onclick = () => setTab(btn.dataset.catTab);
    });

    setTab(activeTab);
  }

  // ---------------- 1. McMaster-Carr Tab ----------------
  function renderMcMaster(container, close) {
    container.innerHTML = `
      <div class="cat-pane" data-pane="mcmaster">
        <div class="cat-search-row">
          <input id="cat-mc-query" class="sp-path-input cat-input" type="text" placeholder="Search keyword (hinge, 1/4-20, 608) or paste McMaster part # (e.g. 91251A194)..." autocomplete="off" />
          <button type="button" id="cat-mc-fetch" class="tb-btn chip-btn sp-primary">Fetch STEP</button>
          <a id="cat-mc-web-search" class="tb-btn chip-btn cat-ext-link" href="https://www.mcmaster.com/" target="_blank" rel="noopener">Search Web ↗</a>
        </div>

        <div class="cat-pills" id="cat-mc-cats">
          ${MC_CATEGORIES.map((c) => '<button type="button" class="cat-pill' + (c === activeMcCat ? ' active' : '') + '" data-mc-cat="' + esc(c) + '">' + esc(c) + '</button>').join('')}
        </div>

        <div id="cat-mc-status" class="cat-status hidden"></div>

        <div class="cat-grid" id="cat-mc-grid"></div>

        <div class="cat-dropzone" id="cat-mc-drop">
          <div class="cat-drop-title">Drop downloaded McMaster STEP / STL here (or click to browse)</div>
          <div class="cat-drop-sub">Imports straight into your active scene as an editable 3D solid</div>
          <input type="file" id="cat-mc-file" accept=".step,.stp,.STEP,.STP,.stl,.STL,.3mf,.obj" hidden />
        </div>
      </div>
    `;

    const qInput = container.querySelector('#cat-mc-query');
    const fetchBtn = container.querySelector('#cat-mc-fetch');
    const webSearchLink = container.querySelector('#cat-mc-web-search');
    const statusEl = container.querySelector('#cat-mc-status');
    const gridEl = container.querySelector('#cat-mc-grid');

    async function fetchMcMasterPart(partNumber) {
      const pn = String(partNumber || '').trim();
      if (!pn) { qInput.focus(); return; }
      statusEl.className = 'cat-status info';
      statusEl.innerHTML = 'Looking up McMaster-Carr part <b>' + esc(pn) + '</b>…';
      statusEl.classList.remove('hidden');

      const r = await apiJson('/api/catalog/mcmaster/fetch', {
        method: 'POST',
        body: { part_number: pn },
      });
      if (!r.ok) {
        statusEl.className = 'cat-status error';
        statusEl.innerHTML = esc(r.data?.error || 'Part lookup failed.');
        return;
      }
      if (r.data.imported) {
        applyImportedState(r.data.state, 'Imported McMaster-Carr ' + r.data.part_number);
        close();
        return;
      }
      const partUrl = r.data.part_url || ('https://www.mcmaster.com/' + encodeURIComponent(pn) + '/');
      statusEl.className = 'cat-status warn';
      statusEl.innerHTML = `
        <div class="cat-status-row">
          <div><b>${esc(r.data.part_number || pn)}</b> — ${esc(r.data.message || 'Open on McMaster-Carr, click 3-D STEP → Save, then drop the file below.')}</div>
          <a class="tb-btn chip-btn sp-primary cat-ext-link" href="${esc(partUrl)}" target="_blank" rel="noopener">Open Part Page ↗</a>
        </div>
      `;
    }

    function renderCards() {
      const q = qInput.value.trim().toLowerCase();
      webSearchLink.href = q ? ('https://www.mcmaster.com/' + encodeURIComponent(q.replace(/\s+/g, '-')) + '/') : 'https://www.mcmaster.com/';
      const items = MCMASTER_CATALOG.filter((it) => {
        if (activeMcCat !== 'All' && it.cat !== activeMcCat) return false;
        if (!q) return true;
        return it.pn.toLowerCase().includes(q) || it.name.toLowerCase().includes(q) || it.spec.toLowerCase().includes(q) || it.cat.toLowerCase().includes(q);
      });

      if (!items.length) {
        gridEl.innerHTML = '<div class="cat-empty">No quick-pick match for "<b>' + esc(qInput.value.trim()) + '</b>". Click <b>Fetch STEP</b> to look up that McMaster part number directly, or click <b>Search Web ↗</b>.</div>';
        return;
      }

      gridEl.innerHTML = items.map((it) => `
        <div class="cat-card">
          <div class="cat-card-top">
            <span class="cat-pn">${esc(it.pn)}</span>
            <span class="cat-badge">${esc(it.cat)}</span>
          </div>
          <div class="cat-card-name">${esc(it.name)}</div>
          <div class="cat-card-spec">${esc(it.spec)}</div>
          <div class="cat-card-actions">
            <button type="button" class="tb-btn chip-btn sp-primary" data-mc-import="${esc(it.pn)}">Import STEP</button>
            <a class="tb-btn chip-btn cat-ext-link" href="https://www.mcmaster.com/${esc(it.pn)}/" target="_blank" rel="noopener">Part Page ↗</a>
          </div>
        </div>
      `).join('');

      gridEl.querySelectorAll('[data-mc-import]').forEach((btn) => {
        btn.onclick = () => fetchMcMasterPart(btn.dataset.mcImport);
      });
    }

    container.querySelectorAll('[data-mc-cat]').forEach((pill) => {
      pill.onclick = () => {
        activeMcCat = pill.dataset.mcCat;
        container.querySelectorAll('[data-mc-cat]').forEach((p) => p.classList.toggle('active', p.dataset.mcCat === activeMcCat));
        renderCards();
      };
    });

    qInput.addEventListener('input', renderCards);
    qInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') fetchMcMasterPart(qInput.value); });
    fetchBtn.onclick = () => fetchMcMasterPart(qInput.value);

    wireDropzone(container.querySelector('#cat-mc-drop'), container.querySelector('#cat-mc-file'), statusEl, close);
    renderCards();
  }

  // ---------------- 2. Thingiverse / Printables Tab ----------------
  function renderMaker(container, close) {
    container.innerHTML = `
      <div class="cat-pane" data-pane="maker">
        <div class="cat-search-row">
          <input id="cat-mk-input" class="sp-path-input cat-input" type="text" placeholder="Paste Thingiverse / Printables URL, thing:ID, direct .stl/.3mf/.step URL, or search..." autocomplete="off" />
          <button type="button" id="cat-mk-go" class="tb-btn chip-btn sp-primary">Lookup / Import</button>
        </div>

        <div class="cat-pills">
          <span class="cat-pill-label">Quick browse:</span>
          ${MAKER_SHORTCUTS.map((s) => '<button type="button" class="cat-pill" data-mk-q="' + esc(s) + '">' + esc(s) + '</button>').join('')}
        </div>

        <div class="cat-ext-bar">
          <a id="cat-mk-tv-link" class="tb-btn chip-btn cat-ext-link" href="https://www.thingiverse.com/search?q=woodworking&type=things" target="_blank" rel="noopener">Browse Thingiverse ↗</a>
          <a id="cat-mk-pr-link" class="tb-btn chip-btn cat-ext-link" href="https://www.printables.com/search/models?q=woodworking" target="_blank" rel="noopener">Browse Printables ↗</a>
          <span class="cc-foot-spacer"></span>
          <button type="button" id="cat-mk-tok-toggle" class="cc-link-btn">
            ${catalogSettings.has_thingiverse_token ? 'Thingiverse Token Saved ✓' : '+ Optional Thingiverse Token'}
          </button>
        </div>

        <div id="cat-mk-tok-box" class="cat-key-box hidden">
          <div class="cat-key-row">
            <input id="cat-tv-token" class="sp-path-input" type="password" placeholder="${catalogSettings.has_thingiverse_token ? ('Saved (' + esc(catalogSettings.thingiverse_token_masked) + ') — paste to replace') : 'Paste Thingiverse App Token (stored locally in your config folder)'}" />
            <button type="button" id="cat-tv-save" class="tb-btn chip-btn sp-primary">Save</button>
            ${catalogSettings.has_thingiverse_token ? '<button type="button" id="cat-tv-clear" class="tb-btn chip-btn">Clear</button>' : ''}
          </div>
        </div>

        <div id="cat-mk-status" class="cat-status hidden"></div>
        <div id="cat-mk-results" class="cat-file-list hidden"></div>

        <div class="cat-dropzone" id="cat-mk-drop">
          <div class="cat-drop-title">Drop STL, 3MF, STEP, or OBJ files here (or click to browse)</div>
          <div class="cat-drop-sub">Downloaded from Thingiverse, Printables, or GrabCAD — imports straight into your scene</div>
          <input type="file" id="cat-mk-file" accept=".stl,.STL,.3mf,.3MF,.step,.stp,.STEP,.STP,.obj,.OBJ" multiple hidden />
        </div>
      </div>
    `;

    const inputEl = container.querySelector('#cat-mk-input');
    const goBtn = container.querySelector('#cat-mk-go');
    const statusEl = container.querySelector('#cat-mk-status');
    const resultsEl = container.querySelector('#cat-mk-results');
    const tvLink = container.querySelector('#cat-mk-tv-link');
    const prLink = container.querySelector('#cat-mk-pr-link');
    const tokToggle = container.querySelector('#cat-mk-tok-toggle');
    const tokBox = container.querySelector('#cat-mk-tok-box');

    tokToggle.onclick = () => tokBox.classList.toggle('hidden');
    container.querySelector('#cat-tv-save').onclick = async () => {
      const val = container.querySelector('#cat-tv-token').value.trim();
      if (!val) return;
      const r = await apiJson('/api/catalog/settings', { method: 'POST', body: { thingiverse_token: val } });
      if (r.ok) {
        catalogSettings = { ...catalogSettings, ...r.data };
        toast('Thingiverse API token saved locally');
        renderMaker(container, close);
      }
    };
    const clearBtn = container.querySelector('#cat-tv-clear');
    if (clearBtn) {
      clearBtn.onclick = async () => {
        const r = await apiJson('/api/catalog/settings', { method: 'POST', body: { clear_thingiverse: true } });
        if (r.ok) {
          catalogSettings = { ...catalogSettings, ...r.data };
          toast('Thingiverse API token cleared');
          renderMaker(container, close);
        }
      };
    }

    async function importRemoteFile(url, name) {
      statusEl.className = 'cat-status info';
      statusEl.innerHTML = 'Downloading &amp; importing <b>' + esc(name || url) + '</b>…';
      statusEl.classList.remove('hidden');
      const r = await apiJson('/api/catalog/maker/import', { method: 'POST', body: { url, name } });
      if (!r.ok) {
        statusEl.className = 'cat-status error';
        statusEl.innerHTML = esc(r.data?.error || 'Could not import remote file.');
        return;
      }
      if (r.data.format === '3mf' && r.data.data_base64) {
        const b = bridge();
        const bytes = base64ToUint8(r.data.data_base64);
        const fakeFile = new File([bytes], r.data.name || 'model.3mf');
        if (typeof b.importCadFile === 'function') {
          await b.importCadFile(fakeFile);
          close();
          return;
        }
      }
      applyImportedState(r.data.state, 'Imported ' + (name || 'maker model'));
      close();
    }

    async function doLookup(rawVal) {
      const q = String(rawVal || '').trim();
      if (!q) { inputEl.focus(); return; }
      tvLink.href = 'https://www.thingiverse.com/search?q=' + encodeURIComponent(q) + '&type=things';
      prLink.href = 'https://www.printables.com/search/models?q=' + encodeURIComponent(q);

      statusEl.className = 'cat-status info';
      statusEl.innerHTML = 'Looking up <b>' + esc(q) + '</b>…';
      statusEl.classList.remove('hidden');
      resultsEl.classList.add('hidden');
      resultsEl.innerHTML = '';

      const r = await apiJson('/api/catalog/maker/lookup', { method: 'POST', body: { input: q } });
      if (!r.ok) {
        statusEl.className = 'cat-status error';
        statusEl.innerHTML = esc(r.data?.error || 'Lookup failed.');
        return;
      }
      const d = r.data;
      if (d.source === 'search') {
        const sr = await apiJson('/api/catalog/maker/search', { method: 'POST', body: { query: q, source: 'thingiverse' } });
        if (sr.ok && sr.data.items && sr.data.items.length) {
          statusEl.className = 'cat-status info';
          statusEl.innerHTML = 'Found <b>' + sr.data.items.length + '</b> Thingiverse models for "' + esc(q) + '":';
          resultsEl.innerHTML = sr.data.items.map((it) => `
            <div class="cat-file-row">
              <div class="cat-file-meta">
                <div class="cat-file-name">${esc(it.name)}</div>
                <div class="cat-file-sub">by ${esc(it.creator || 'maker')} · Thing #${esc(it.id)}</div>
              </div>
              <button type="button" class="tb-btn chip-btn sp-primary" data-mk-open-id="thing:${esc(it.id)}">Load Files</button>
              <a class="tb-btn chip-btn cat-ext-link" href="${esc(it.url)}" target="_blank" rel="noopener">Open ↗</a>
            </div>
          `).join('');
          resultsEl.classList.remove('hidden');
          resultsEl.querySelectorAll('[data-mk-open-id]').forEach((btn) => {
            btn.onclick = () => { inputEl.value = btn.dataset.mkOpenId; doLookup(btn.dataset.mkOpenId); };
          });
          return;
        }
        statusEl.className = 'cat-status warn';
        statusEl.innerHTML = `
          <div class="cat-status-row">
            <div>Search "<b>${esc(q)}</b>" on Thingiverse or Printables, download the STL/3MF/STEP (or copy the model URL), and drop it below.</div>
            <div class="cat-status-btns">
              <a class="tb-btn chip-btn sp-primary cat-ext-link" href="${esc(d.thingiverse_search_url)}" target="_blank" rel="noopener">Thingiverse ↗</a>
              <a class="tb-btn chip-btn cat-ext-link" href="${esc(d.printables_search_url)}" target="_blank" rel="noopener">Printables ↗</a>
            </div>
          </div>
        `;
        return;
      }

      if (d.files && d.files.length && d.files.some((f) => f.url)) {
        statusEl.className = 'cat-status info';
        statusEl.innerHTML = '<b>' + esc(d.title || 'Model') + '</b> — ' + d.files.length + ' importable file(s) ready:';
        resultsEl.innerHTML = d.files.map((f) => `
          <div class="cat-file-row">
            <div class="cat-file-meta">
              <div class="cat-file-name">${esc(f.name)}</div>
              <div class="cat-file-sub">${esc((f.format || '').toUpperCase())}${f.size ? ' · ' + fmtBytes(f.size) : ''}</div>
            </div>
            <button type="button" class="tb-btn chip-btn sp-primary" data-mk-imp-url="${esc(f.url)}" data-mk-imp-name="${esc(f.name)}">Import</button>
          </div>
        `).join('');
        resultsEl.classList.remove('hidden');
        resultsEl.querySelectorAll('[data-mk-imp-url]').forEach((btn) => {
          btn.onclick = () => importRemoteFile(btn.dataset.mkImpUrl, btn.dataset.mkImpName);
        });
        return;
      }

      statusEl.className = 'cat-status warn';
      statusEl.innerHTML = `
        <div class="cat-status-row">
          <div><b>${esc(d.title || q)}</b> — ${esc(d.message || 'Open the model page to download the STL/3MF/STEP, then drop it below.')}</div>
          ${d.page_url ? '<a class="tb-btn chip-btn sp-primary cat-ext-link" href="' + esc(d.page_url) + '" target="_blank" rel="noopener">Open Files ↗</a>' : ''}
        </div>
      `;
    }

    container.querySelectorAll('[data-mk-q]').forEach((btn) => {
      btn.onclick = () => {
        inputEl.value = btn.dataset.mkQ;
        doLookup(btn.dataset.mkQ);
      };
    });
    goBtn.onclick = () => doLookup(inputEl.value);
    inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') doLookup(inputEl.value); });

    wireDropzone(container.querySelector('#cat-mk-drop'), container.querySelector('#cat-mk-file'), statusEl, close);
  }

  // ---------------- 3. Onshape Tab ----------------
  function renderOnshape(container, close) {
    const hasKeys = Boolean(catalogSettings.onshape_access_key && catalogSettings.has_onshape_secret);
    container.innerHTML = `
      <div class="cat-pane" data-pane="onshape">
        <div class="cat-field-group">
          <label class="cc-field-label" for="cat-os-url">Onshape Document URL</label>
          <div class="cat-search-row">
            <input id="cat-os-url" class="sp-path-input cat-input" type="text" placeholder="https://cad.onshape.com/documents/<did>/w/<wid>/e/<eid>" autocomplete="off" />
            <select id="cat-os-fmt" class="cat-select" aria-label="Export format">
              <option value="step" selected>STEP (B-Rep Solid)</option>
              <option value="stl">STL (Mesh)</option>
            </select>
            <button type="button" id="cat-os-import" class="tb-btn chip-btn sp-primary">Import</button>
          </div>
          <div id="cat-os-parsed" class="cat-parsed hidden"></div>
        </div>

        <div class="cat-ext-bar">
          <span class="cat-key-badge ${hasKeys ? 'ok' : ''}">${hasKeys ? 'API Keys Saved Locally ✓' : 'No API Keys Saved'}</span>
          <button type="button" id="cat-os-key-toggle" class="cc-link-btn">${hasKeys ? 'Edit API Keys' : '+ Configure Onshape API Keys'}</button>
          <span class="cc-foot-spacer"></span>
          <a class="cc-link-btn cat-ext-link" href="https://dev-portal.onshape.com/keys" target="_blank" rel="noopener">Get Free API Keys ↗</a>
        </div>

        <div id="cat-os-keys" class="cat-key-box ${hasKeys ? 'hidden' : ''}">
          <div class="cat-key-hint">Stored locally on your computer (<code>catalog.json</code>) — never uploaded or committed.</div>
          <div class="cat-key-row">
            <input id="cat-os-ak" class="sp-path-input" type="text" value="${esc(catalogSettings.onshape_access_key)}" placeholder="Onshape Access Key" autocomplete="off" />
            <input id="cat-os-sk" class="sp-path-input" type="password" placeholder="${catalogSettings.has_onshape_secret ? ('Saved (' + esc(catalogSettings.onshape_secret_masked) + ')') : 'Onshape Secret Key'}" autocomplete="off" />
          </div>
          <div class="cat-key-actions">
            <button type="button" id="cat-os-save" class="tb-btn chip-btn sp-primary">Save Keys Locally</button>
            ${hasKeys ? '<button type="button" id="cat-os-clear" class="tb-btn chip-btn">Clear Keys</button>' : ''}
          </div>
        </div>

        <div id="cat-os-status" class="cat-status hidden"></div>

        <div class="cat-guide">
          <div class="cat-guide-title">Quick import without API keys (Public or Private Documents)</div>
          <ol class="cat-guide-list">
            <li>Open your document in Onshape and right-click the Part Studio or Assembly tab.</li>
            <li>Choose <b>Export…</b> → Format: <b>STEP</b> (for editable solids) or <b>STL</b>.</li>
            <li>Drop the exported file right into the box below.</li>
          </ol>
        </div>

        <div class="cat-dropzone" id="cat-os-drop">
          <div class="cat-drop-title">Drop exported Onshape STEP / STL here (or click to browse)</div>
          <div class="cat-drop-sub">Full B-Rep STEP solids import with Push/Pull, Fillet, Chamfer, and Hole support</div>
          <input type="file" id="cat-os-file" accept=".step,.stp,.STEP,.STP,.stl,.STL" hidden />
        </div>
      </div>
    `;

    const urlInput = container.querySelector('#cat-os-url');
    const fmtSelect = container.querySelector('#cat-os-fmt');
    const importBtn = container.querySelector('#cat-os-import');
    const parsedEl = container.querySelector('#cat-os-parsed');
    const statusEl = container.querySelector('#cat-os-status');
    const keysBox = container.querySelector('#cat-os-keys');

    container.querySelector('#cat-os-key-toggle').onclick = () => keysBox.classList.toggle('hidden');

    urlInput.addEventListener('input', () => {
      const p = parseOnshapeClient(urlInput.value);
      if (p) {
        const wvmLabel = p.wvm === 'w' ? 'Workspace' : p.wvm === 'v' ? 'Version' : 'Microversion';
        parsedEl.innerHTML = 'Document <code>' + esc(p.did.slice(0, 8)) + '…</code> · ' + wvmLabel + ' <code>' + esc(p.wvmid.slice(0, 8)) + '…</code> · Element <code>' + esc(p.eid.slice(0, 8)) + '…</code>';
        parsedEl.classList.remove('hidden');
      } else {
        parsedEl.classList.add('hidden');
      }
    });

    container.querySelector('#cat-os-save').onclick = async () => {
      const ak = container.querySelector('#cat-os-ak').value.trim();
      const sk = container.querySelector('#cat-os-sk').value.trim();
      const r = await apiJson('/api/catalog/settings', {
        method: 'POST',
        body: { onshape_access_key: ak, onshape_secret_key: sk || undefined },
      });
      if (r.ok) {
        catalogSettings = { ...catalogSettings, ...r.data };
        toast('Onshape API keys saved locally');
        renderOnshape(container, close);
      }
    };

    const clearBtn = container.querySelector('#cat-os-clear');
    if (clearBtn) {
      clearBtn.onclick = async () => {
        const r = await apiJson('/api/catalog/settings', { method: 'POST', body: { clear_onshape: true } });
        if (r.ok) {
          catalogSettings = { ...catalogSettings, ...r.data };
          toast('Onshape API keys cleared');
          renderOnshape(container, close);
        }
      };
    }

    async function doOnshapeImport() {
      const url = urlInput.value.trim();
      if (!url) { urlInput.focus(); return; }
      const fmt = fmtSelect.value;
      statusEl.className = 'cat-status info';
      statusEl.innerHTML = 'Exporting ' + fmt.toUpperCase() + ' from Onshape…';
      statusEl.classList.remove('hidden');

      const ak = container.querySelector('#cat-os-ak')?.value.trim() || undefined;
      const sk = container.querySelector('#cat-os-sk')?.value.trim() || undefined;

      const r = await apiJson('/api/catalog/onshape/export', {
        method: 'POST',
        body: { url, format: fmt, access_key: ak, secret_key: sk },
      });
      if (!r.ok) {
        statusEl.className = 'cat-status error';
        statusEl.innerHTML = esc(r.data?.error || 'Onshape export failed.');
        return;
      }
      if (r.data.needs_keys) {
        keysBox.classList.remove('hidden');
        statusEl.className = 'cat-status warn';
        statusEl.innerHTML = `
          <div class="cat-status-row">
            <div>${esc(r.data.message)}</div>
            ${r.data.doc_url ? '<a class="tb-btn chip-btn sp-primary cat-ext-link" href="' + esc(r.data.doc_url) + '" target="_blank" rel="noopener">Open in Onshape ↗</a>' : ''}
          </div>
        `;
        return;
      }
      applyImportedState(r.data.state, 'Imported Onshape ' + fmt.toUpperCase() + ' into ChipCAD');
      close();
    }

    importBtn.onclick = doOnshapeImport;
    urlInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') doOnshapeImport(); });

    wireDropzone(container.querySelector('#cat-os-drop'), container.querySelector('#cat-os-file'), statusEl, close);
  }

  // ---------------- 4. SketchUp (.skp) Tab ----------------
  function renderSketchUp(container, close) {
    container.innerHTML = `
      <div class="cat-pane" data-pane="sketchup">
        <div class="cat-dropzone cat-dropzone-hero" id="cat-skp-drop">
          <div class="cat-drop-title">Drop SketchUp (.skp) or COLLADA (.dae) file here — or click to browse</div>
          <div class="cat-drop-sub">Clean-room native reader for SketchUp 3–2020 binary &amp; SketchUp 2021–2026 ZIP .skp files (inches auto-converted to mm), plus .dae exports</div>
          <input type="file" id="cat-skp-file" accept=".skp,.SKP,.dae,.DAE" multiple hidden />
        </div>

        <div id="cat-skp-status" class="cat-status hidden"></div>

        <div class="cat-field-group">
          <label class="cc-field-label" for="cat-wh-query">3D Warehouse Search &amp; Helper</label>
          <div class="cat-search-row">
            <input id="cat-wh-query" class="sp-path-input cat-input" type="text" placeholder="Search 3D Warehouse (e.g. kitchen cabinet, drawer pull, sink)..." autocomplete="off" />
            <a id="cat-wh-go" class="tb-btn chip-btn sp-primary cat-ext-link" href="https://3dwarehouse.sketchup.com/" target="_blank" rel="noopener">Search 3D Warehouse ↗</a>
          </div>
        </div>

        <div class="cat-pills">
          <span class="cat-pill-label">Popular:</span>
          ${WAREHOUSE_SHORTCUTS.map((s) => '<a class="cat-pill cat-pill-link" href="https://3dwarehouse.sketchup.com/search/?q=' + encodeURIComponent(s) + '" target="_blank" rel="noopener">' + esc(s) + ' ↗</a>').join('')}
        </div>

        <div class="cat-guide">
          <div class="cat-guide-title">Tips for SketchUp &amp; 3D Warehouse models</div>
          <ul class="cat-guide-list">
            <li>Drop any <b>.skp</b> file directly onto this box or anywhere on ChipCAD's 3D viewport.</li>
            <li>For complex SketchUp models with nested dynamic components, exporting as <b>COLLADA (.dae)</b> or <b>STL</b> in SketchUp Free / 3D Warehouse also imports cleanly here.</li>
          </ul>
        </div>
      </div>
    `;

    const statusEl = container.querySelector('#cat-skp-status');
    const whInput = container.querySelector('#cat-wh-query');
    const whLink = container.querySelector('#cat-wh-go');

    whInput.addEventListener('input', () => {
      const q = whInput.value.trim();
      whLink.href = q
        ? ('https://3dwarehouse.sketchup.com/search/?q=' + encodeURIComponent(q))
        : 'https://3dwarehouse.sketchup.com/';
    });
    whInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const q = whInput.value.trim();
        const url = q ? ('https://3dwarehouse.sketchup.com/search/?q=' + encodeURIComponent(q)) : 'https://3dwarehouse.sketchup.com/';
        window.open(url, '_blank', 'noopener');
      }
    });

    wireDropzone(container.querySelector('#cat-skp-drop'), container.querySelector('#cat-skp-file'), statusEl, close);
  }

  window.openCatalogHub = openCatalogHub;

  document.addEventListener('DOMContentLoaded', () => {
    const menuBtn = document.getElementById('btn-catalog-hub');
    if (menuBtn) {
      menuBtn.addEventListener('click', () => openCatalogHub());
    }
    const tbBtn = document.getElementById('btn-tb-catalog');
    if (tbBtn) {
      tbBtn.addEventListener('click', () => openCatalogHub());
    }
  });
})();
