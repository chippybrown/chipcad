// ChipCAD Catalog & External Import Hub (web/catalog.js)
// Tabbed modal for importing parts from:
// 1. McMaster-Carr (part lookup, curated shop hardware, STEP fetch + 1-click browser fallback & dropzone)
// 2. Thingiverse / Printables (URL / Thing ID / direct CAD URL lookup & import + quick search)
// 3. Onshape (document URL parser, local API keys, live STEP / STL export + public doc guide)
// 4. SketchUp (.skp & .dae direct import for SketchUp 2017–2027 + 3D Warehouse search helper)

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

  function importHttpError(url, result, fileName) {
    const serverMsg = result.data && result.data.error ? String(result.data.error) : '';
    if (result.status === 404 || serverMsg === 'Not found') {
      return 'ChipCAD could not find the SketchUp import service (' + url + '). Restart ChipCAD and try again. If it still fails, export the model as COLLADA (.dae), OBJ, or 3MF and import that instead.';
    }
    if (serverMsg) return serverMsg;
    return 'Could not import ' + fileName + ' (HTTP ' + result.status + ').';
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
    const uploadBytes = new Uint8Array(buf);

    // Send the original .skp bytes. SketchUp 2021+ files start with a UTF-16
    // header and only then a ZIP of model.dat — they do not start with PK.
    toast('Importing ' + file.name + '...');
    const r = await apiJson('/api/import/skp', {
      method: 'POST',
      body: { name: file.name, data_base64: bytesToBase64(uploadBytes) },
    });
    if (!r.ok) {
      throw new Error(importHttpError('/api/import/skp', r, file.name));
    }
    const info = r.data.info || {};
    const parts = info.part_count ? (info.part_count + ' part' + (info.part_count === 1 ? '' : 's')) : '';
    const tris = info.triangle_count ? (info.triangle_count + ' triangles') : '';
    const extra = [parts, tris].filter(Boolean).join(', ');
    applyImportedState(r.data.state, 'Imported SketchUp model "' + file.name + '"' + (extra ? ' (' + extra + ')' : ''));
    const tags = (r.data.info && r.data.info.tags) || [];
    if (window.ChipCADLayers && window.ChipCADLayers.ingestImportedTags) {
      await window.ChipCADLayers.ingestImportedTags(tags, r.data.part_ids || r.data.id);
    }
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
          <button type="button" class="cat-tab cat-tab-shapes" data-cat-tab="shapes" role="tab">◆ Shapes (Direct Modeling)</button>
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
      if (tab === 'shapes' && window.ChipCADShapes) window.ChipCADShapes.renderTab(bodyEl, close);
      else if (tab === 'mcmaster') renderMcMaster(bodyEl, close);
      else if (tab === 'maker') renderMaker(bodyEl, close);
      else if (tab === 'onshape') renderOnshape(bodyEl, close);
      else if (tab === 'sketchup') renderSketchUp(bodyEl, close);
    }

    back.querySelectorAll('.cat-tab').forEach((btn) => {
      btn.onclick = () => setTab(btn.dataset.catTab);
    });

    setTab(activeTab);
  }


  // ================= CC-90 Visual Hardware Browser =================
  // Shaded SVG picture cards (viewBox 0 0 160 120) for categories and sub-types,
  // plus a client-side parametric mesh generator that inserts STL parts.

  let visCat = null;
  let visSub = null;
  let visSize = null;

  const SVG_DEFS = `
    <defs>
      <linearGradient id="vzSteel" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="#6b7785"/><stop offset="0.28" stop-color="#e3e9ef"/>
        <stop offset="0.55" stop-color="#aab5c1"/><stop offset="1" stop-color="#4f5a67"/>
      </linearGradient>
      <linearGradient id="vzSteelV" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#eef2f6"/><stop offset="0.5" stop-color="#b3bdc8"/><stop offset="1" stop-color="#5b6672"/>
      </linearGradient>
      <linearGradient id="vzDark" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="#1f242b"/><stop offset="0.3" stop-color="#5a6470"/>
        <stop offset="0.6" stop-color="#343b44"/><stop offset="1" stop-color="#14181d"/>
      </linearGradient>
      <linearGradient id="vzBrass" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="#8a6420"/><stop offset="0.3" stop-color="#f6dc8a"/>
        <stop offset="0.6" stop-color="#d4a948"/><stop offset="1" stop-color="#6e4d14"/>
      </linearGradient>
      <linearGradient id="vzAlu" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#f2f5f8"/><stop offset="0.5" stop-color="#c3ccd6"/><stop offset="1" stop-color="#8b97a4"/>
      </linearGradient>
      <linearGradient id="vzChrome" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#ffffff"/><stop offset="0.45" stop-color="#cfd8e1"/><stop offset="1" stop-color="#6d7a88"/>
      </linearGradient>
      <radialGradient id="vzBall" cx="0.35" cy="0.3" r="0.8">
        <stop offset="0" stop-color="#ffffff"/><stop offset="0.5" stop-color="#c5ced7"/><stop offset="1" stop-color="#5a6571"/>
      </radialGradient>
      <radialGradient id="vzHole" cx="0.5" cy="0.5" r="0.5">
        <stop offset="0" stop-color="#0c1014"/><stop offset="0.8" stop-color="#1d242c"/><stop offset="1" stop-color="#3b4652"/>
      </radialGradient>
      <linearGradient id="vzWood" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#d9a96a"/><stop offset="1" stop-color="#9c6b36"/>
      </linearGradient>
    </defs>`;

  const ST = 'stroke="#2b3440" stroke-width="1.1" stroke-linejoin="round"';

  function shank(cx, y0, y1, hw, pitch, opts = {}) {
    const fill = opts.fill || 'url(#vzSteel)';
    const tip = opts.tip || 'flat';
    const tipH = tip === 'point' ? hw * 1.8 : hw * 0.35;
    const yb = y1 - tipH;
    let s = '<path d="M' + (cx - hw) + ' ' + y0 + ' L' + (cx + hw) + ' ' + y0 + ' L' + (cx + hw) + ' ' + yb + ' ' +
      (tip === 'flat' ? ('L' + (cx + hw * 0.8) + ' ' + y1 + ' L' + (cx - hw * 0.8) + ' ' + y1 + ' ') : ('L' + cx + ' ' + y1 + ' ')) +
      'L' + (cx - hw) + ' ' + yb + ' Z" fill="' + fill + '" ' + ST + '/>';
    const lines = [];
    for (let y = y0 + pitch * 0.6; y < yb - 0.5; y += pitch) {
      lines.push('<path d="M' + (cx - hw) + ' ' + y + ' L' + (cx + hw) + ' ' + (y + pitch * 0.45) + '" stroke="#3a4450" stroke-width="' + (opts.coarse ? 1.3 : 0.9) + '" opacity="0.85"/>');
      lines.push('<path d="M' + (cx - hw) + ' ' + (y + pitch * 0.2) + ' L' + (cx - hw * 0.2) + ' ' + (y + pitch * 0.55) + '" stroke="#ffffff" stroke-width="0.6" opacity="0.55"/>');
    }
    if (tip !== 'flat') {
      lines.push('<path d="M' + (cx - hw) + ' ' + yb + ' L' + (cx + hw * 0.4) + ' ' + (yb + tipH * 0.55) + '" stroke="#3a4450" stroke-width="0.9"/>');
    }
    return s + lines.join('');
  }

  function hexHeadSide(cx, top, w, h, fill) {
    fill = fill || 'url(#vzSteel)';
    const x0 = cx - w / 2, x1 = cx + w / 2;
    const q = w / 4;
    return '<rect x="' + x0 + '" y="' + top + '" width="' + w + '" height="' + h + '" rx="1.5" fill="' + fill + '" ' + ST + '/>' +
      '<line x1="' + (x0 + q) + '" y1="' + top + '" x2="' + (x0 + q) + '" y2="' + (top + h) + '" stroke="#2b3440" stroke-width="0.9"/>' +
      '<line x1="' + (x1 - q) + '" y1="' + top + '" x2="' + (x1 - q) + '" y2="' + (top + h) + '" stroke="#2b3440" stroke-width="0.9"/>' +
      '<path d="M' + (x0 + q) + ' ' + top + ' L' + (x1 - q) + ' ' + top + ' L' + (x1 - q) + ' ' + (top + h) + ' L' + (x0 + q) + ' ' + (top + h) + ' Z" fill="#ffffff" opacity="0.18"/>' +
      '<line x1="' + x0 + '" y1="' + (top + h - 2) + '" x2="' + x1 + '" y2="' + (top + h - 2) + '" stroke="#2b3440" stroke-width="0.7" opacity="0.6"/>';
  }

  function hexTop(cx, cy, R, fill) {
    const pts = [];
    for (let i = 0; i < 6; i++) {
      const a = Math.PI / 6 + i * Math.PI / 3;
      pts.push((cx + R * Math.cos(a)).toFixed(1) + ',' + (cy + R * 0.55 * Math.sin(a)).toFixed(1));
    }
    return '<polygon points="' + pts.join(' ') + '" fill="' + (fill || 'url(#vzSteelV)') + '" ' + ST + '/>';
  }

  const ART = {};

  ART.hex_bolt = () =>
    hexHeadSide(80, 12, 50, 20) +
    '<ellipse cx="80" cy="33" rx="22" ry="3" fill="#8d99a6" ' + ST + '/>' +
    shank(80, 34, 112, 11, 6);

  ART.socket_cap = () =>
    '<rect x="56" y="10" width="48" height="30" rx="3" fill="url(#vzDark)" ' + ST + '/>' +
    Array.from({ length: 11 }, (_, i) => '<line x1="' + (59 + i * 4.2) + '" y1="22" x2="' + (59 + i * 4.2) + '" y2="38" stroke="#0b0e12" stroke-width="0.8" opacity="0.8"/>').join('') +
    '<ellipse cx="80" cy="11" rx="24" ry="5.5" fill="#4a5460" ' + ST + '/>' +
    '<polygon points="80,6.8 84.2,9 84.2,13 80,15.2 75.8,13 75.8,9" fill="#05070a" stroke="#7c8794" stroke-width="0.6"/>' +
    shank(80, 40, 112, 10, 5.5, { fill: 'url(#vzDark)' });

  ART.flat_head = () =>
    '<path d="M50 12 L110 12 L91 34 L69 34 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    '<ellipse cx="80" cy="12" rx="30" ry="4.5" fill="#dfe5eb" ' + ST + '/>' +
    '<rect x="66" y="10.6" width="28" height="2.8" rx="1" fill="#2b3440"/>' +
    shank(80, 34, 112, 10, 5.5);

  ART.pan_head = () =>
    '<path d="M52 30 C52 10 108 10 108 30 L108 33 L52 33 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    '<ellipse cx="80" cy="33" rx="28" ry="3.5" fill="#8d99a6" ' + ST + '/>' +
    '<path d="M70 15 L90 15 M80 12 L80 19" stroke="#2b3440" stroke-width="2.2" stroke-linecap="round"/>' +
    shank(80, 35, 112, 10, 5.5);

  ART.carriage_bolt = () =>
    '<path d="M52 30 C52 8 108 8 108 30 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    '<path d="M66 30 L94 30 L94 42 L66 42 Z" fill="url(#vzSteelV)" ' + ST + '/>' +
    '<line x1="80" y1="30" x2="80" y2="42" stroke="#2b3440" stroke-width="0.8"/>' +
    shank(80, 42, 112, 10, 6);

  ART.wood_screw = () =>
    '<path d="M52 12 L108 12 L90 32 L70 32 Z" fill="url(#vzBrass)" ' + ST + '/>' +
    '<ellipse cx="80" cy="12" rx="28" ry="4" fill="#f3dd97" ' + ST + '/>' +
    '<rect x="67" y="10.6" width="26" height="2.8" rx="1" fill="#3a2a08"/>' +
    '<rect x="73" y="32" width="14" height="14" fill="url(#vzBrass)" ' + ST + '/>' +
    shank(80, 46, 114, 8, 9, { fill: 'url(#vzBrass)', tip: 'point', coarse: true });

  ART.lag_bolt = () =>
    hexHeadSide(80, 10, 48, 20) +
    '<rect x="70" y="30" width="20" height="12" fill="url(#vzSteel)" ' + ST + '/>' +
    shank(80, 42, 114, 10, 9, { tip: 'point', coarse: true });

  ART.threaded_rod = () => shank(80, 8, 112, 11, 6) +
    '<ellipse cx="80" cy="8" rx="11" ry="3" fill="#dfe5eb" ' + ST + '/>';

  function hexNut(cx, cy, R, h) {
    const x0 = cx - R, x1 = cx + R, q = R / 2;
    return '<rect x="' + x0 + '" y="' + cy + '" width="' + (R * 2) + '" height="' + h + '" fill="url(#vzSteel)" ' + ST + '/>' +
      '<line x1="' + (x0 + q) + '" y1="' + (cy + R * 0.45) + '" x2="' + (x0 + q) + '" y2="' + (cy + h) + '" stroke="#2b3440" stroke-width="0.9"/>' +
      '<line x1="' + (x1 - q) + '" y1="' + (cy + R * 0.45) + '" x2="' + (x1 - q) + '" y2="' + (cy + h) + '" stroke="#2b3440" stroke-width="0.9"/>' +
      hexTop(cx, cy, R) +
      '<ellipse cx="' + cx + '" cy="' + cy + '" rx="' + (R * 0.42) + '" ry="' + (R * 0.24) + '" fill="url(#vzHole)" stroke="#2b3440" stroke-width="0.8"/>';
  }

  ART.hex_nut = () => hexNut(80, 44, 36, 30);

  ART.lock_nut = () => hexNut(80, 52, 34, 28) +
    '<path d="M50 46 C52 32 108 32 110 46 L110 52 C108 40 52 40 50 52 Z" fill="#c9d1d9" ' + ST + '/>' +
    '<ellipse cx="80" cy="41" rx="20" ry="7" fill="#2f5fa8" stroke="#1d3d70" stroke-width="0.9"/>' +
    '<ellipse cx="80" cy="41" rx="11" ry="4" fill="url(#vzHole)"/>';

  ART.flat_washer = () =>
    '<path d="M22 62 L22 72 C22 82 138 82 138 72 L138 62 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    '<ellipse cx="80" cy="62" rx="58" ry="20" fill="url(#vzSteelV)" ' + ST + '/>' +
    '<ellipse cx="80" cy="62" rx="22" ry="7.5" fill="url(#vzHole)" stroke="#2b3440" stroke-width="0.9"/>';

  ART.lock_washer = () =>
    '<path d="M24 58 L24 68 C24 80 136 80 136 68 L136 58 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    '<ellipse cx="80" cy="58" rx="56" ry="20" fill="url(#vzSteelV)" ' + ST + '/>' +
    '<ellipse cx="80" cy="58" rx="26" ry="9" fill="url(#vzHole)" stroke="#2b3440" stroke-width="0.9"/>' +
    '<path d="M118 44 L136 36 L136 52 L120 60 Z" fill="#d5dce3" ' + ST + '/>';

  ART.wing_nut = () =>
    '<path d="M60 70 C40 70 18 60 14 40 C12 30 26 30 34 40 C44 52 54 52 62 50 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    '<path d="M100 70 C120 70 142 60 146 40 C148 30 134 30 126 40 C116 52 106 52 98 50 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    '<path d="M58 50 L102 50 L98 84 L62 84 Z" fill="url(#vzSteelV)" ' + ST + '/>' +
    '<ellipse cx="80" cy="50" rx="22" ry="7" fill="#dfe5eb" ' + ST + '/>' +
    '<ellipse cx="80" cy="50" rx="9" ry="3" fill="url(#vzHole)"/>';

  ART.euro_hinge = () =>
    '<ellipse cx="50" cy="72" rx="36" ry="18" fill="url(#vzSteel)" ' + ST + '/>' +
    '<ellipse cx="50" cy="68" rx="36" ry="18" fill="url(#vzSteelV)" ' + ST + '/>' +
    '<ellipse cx="50" cy="68" rx="27" ry="13" fill="#8e9aa7" stroke="#2b3440" stroke-width="0.8"/>' +
    '<circle cx="30" cy="66" r="3" fill="url(#vzHole)"/><circle cx="70" cy="70" r="3" fill="url(#vzHole)"/>' +
    '<path d="M62 58 L118 40 L140 50 L136 70 L84 78 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    '<path d="M118 40 L140 50 L142 36 L122 28 Z" fill="url(#vzSteelV)" ' + ST + '/>' +
    '<circle cx="104" cy="56" r="3.2" fill="url(#vzHole)"/><circle cx="124" cy="58" r="3.2" fill="url(#vzHole)"/>' +
    '<path d="M96 62 L128 52" stroke="#ffffff" stroke-width="1.2" opacity="0.6"/>';

  ART.soft_close_hinge = () => ART.euro_hinge() +
    '<rect x="92" y="44" width="34" height="12" rx="5" fill="url(#vzDark)" ' + ST + '/>' +
    '<circle cx="132" cy="22" r="9" fill="#2f8f4e" stroke="#1c5c31" stroke-width="1"/>' +
    '<path d="M128 22 L131 25 L137 18" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round"/>';

  ART.butt_hinge = () =>
    '<path d="M18 26 L72 26 L72 100 L18 100 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    '<path d="M88 26 L142 26 L142 100 L88 100 Z" fill="url(#vzSteelV)" ' + ST + '/>' +
    '<rect x="72" y="22" width="16" height="82" rx="7" fill="url(#vzChrome)" ' + ST + '/>' +
    '<line x1="72" y1="40" x2="88" y2="40" stroke="#2b3440" stroke-width="0.9"/>' +
    '<line x1="72" y1="62" x2="88" y2="62" stroke="#2b3440" stroke-width="0.9"/>' +
    '<line x1="72" y1="84" x2="88" y2="84" stroke="#2b3440" stroke-width="0.9"/>' +
    '<ellipse cx="80" cy="22" rx="8" ry="3" fill="#eef2f6" ' + ST + '/>' +
    [[36, 42], [54, 62], [36, 84], [106, 42], [124, 62], [106, 84]].map(([x, y]) => '<circle cx="' + x + '" cy="' + y + '" r="4.2" fill="url(#vzHole)" stroke="#2b3440" stroke-width="0.7"/>').join('');

  ART.piano_hinge = () =>
    '<path d="M12 30 L148 30 L148 58 L12 58 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    '<path d="M12 66 L148 66 L148 94 L12 94 Z" fill="url(#vzSteelV)" ' + ST + '/>' +
    Array.from({ length: 12 }, (_, i) => '<rect x="' + (12 + i * 11.4) + '" y="56" width="11.4" height="12" fill="' + (i % 2 ? 'url(#vzChrome)' : '#9aa6b3') + '" stroke="#2b3440" stroke-width="0.7"/>').join('') +
    [26, 56, 86, 116, 140].map((x) => '<circle cx="' + x + '" cy="44" r="3.2" fill="url(#vzHole)"/><circle cx="' + (x + 12 > 146 ? x - 8 : x + 12) + '" cy="80" r="3.2" fill="url(#vzHole)"/>').join('');

  ART.lift_off_hinge = () =>
    '<path d="M22 24 L72 24 L72 100 L22 100 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    '<path d="M88 40 L140 40 L140 100 L88 100 Z" fill="url(#vzSteelV)" ' + ST + '/>' +
    '<rect x="72" y="36" width="16" height="64" rx="6" fill="url(#vzChrome)" ' + ST + '/>' +
    '<rect x="75" y="14" width="10" height="26" rx="3" fill="url(#vzChrome)" ' + ST + '/>' +
    '<ellipse cx="80" cy="14" rx="7" ry="3" fill="#eef2f6" ' + ST + '/>' +
    [[40, 44], [52, 80], [104, 58], [122, 84]].map(([x, y]) => '<circle cx="' + x + '" cy="' + y + '" r="4" fill="url(#vzHole)"/>').join('');

  function slideRails(extra) {
    return '<path d="M10 44 L146 36 L150 50 L14 60 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    '<path d="M18 56 L138 49 L141 64 L21 72 Z" fill="url(#vzSteelV)" ' + ST + '/>' +
    '<path d="M28 70 L124 64 L126 78 L30 84 Z" fill="url(#vzChrome)" ' + ST + '/>' +
    [34, 52, 70, 88, 106].map((x, i) => '<circle cx="' + x + '" cy="' + (60 - i * 1.1) + '" r="3.4" fill="url(#vzBall)" stroke="#2b3440" stroke-width="0.6"/>').join('') +
    [40, 80, 120].map((x, i) => '<circle cx="' + x + '" cy="' + (51 - i * 0.6) + '" r="2.6" fill="url(#vzHole)"/>').join('') +
    (extra || '');
  }
  ART.side_slide = () => slideRails();
  ART.heavy_slide = () => slideRails(
    '<rect x="104" y="82" width="34" height="13" rx="2" fill="#3b82c4" ' + ST + '/>' +
    '<text x="121" y="92" font-size="9" fill="#fff" text-anchor="middle" font-family="sans-serif" font-weight="700">HD</text>');
  ART.undermount_slide = () =>
    '<path d="M14 26 L146 26 L146 50 L14 50 Z" fill="url(#vzWood)" ' + ST + '/>' +
    '<path d="M22 50 L138 50 L134 86 L26 86 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    '<path d="M34 57 L126 57 L123 79 L37 79 Z" fill="url(#vzSteelV)" ' + ST + '/>' +
    '<rect x="60" y="62" width="40" height="12" rx="5" fill="url(#vzDark)" ' + ST + '/>' +
    [44, 116].map((x) => '<circle cx="' + x + '" cy="68" r="3" fill="url(#vzBall)" stroke="#2b3440" stroke-width="0.6"/>').join('');

  ART.bar_pull = () =>
    '<rect x="30" y="70" width="12" height="26" rx="2" fill="url(#vzSteel)" ' + ST + '/>' +
    '<rect x="118" y="70" width="12" height="26" rx="2" fill="url(#vzSteel)" ' + ST + '/>' +
    '<rect x="18" y="46" width="124" height="24" rx="6" fill="url(#vzChrome)" ' + ST + '/>' +
    '<rect x="26" y="50" width="108" height="4" rx="2" fill="#ffffff" opacity="0.7"/>';
  ART.cup_pull = () =>
    '<path d="M18 46 L142 46 C142 92 18 92 18 46 Z" fill="url(#vzBrass)" ' + ST + '/>' +
    '<ellipse cx="80" cy="46" rx="62" ry="10" fill="#f3dd97" ' + ST + '/>' +
    '<path d="M28 48 C30 70 130 70 132 48 C128 62 32 62 28 48 Z" fill="#5a3f0d" opacity="0.55"/>' +
    '<circle cx="30" cy="46" r="2.6" fill="url(#vzHole)"/><circle cx="130" cy="46" r="2.6" fill="url(#vzHole)"/>';
  ART.round_knob = () =>
    '<ellipse cx="80" cy="98" rx="26" ry="6" fill="url(#vzSteel)" ' + ST + '/>' +
    '<path d="M72 70 L88 70 L86 96 L74 96 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    '<circle cx="80" cy="46" r="30" fill="url(#vzBall)" ' + ST + '/>' +
    '<ellipse cx="68" cy="34" rx="9" ry="5" fill="#ffffff" opacity="0.7" transform="rotate(-30 68 34)"/>';
  ART.t_bar_pull = () =>
    '<rect x="70" y="62" width="20" height="34" rx="3" fill="url(#vzSteel)" ' + ST + '/>' +
    '<ellipse cx="80" cy="98" rx="22" ry="6" fill="url(#vzSteelV)" ' + ST + '/>' +
    '<rect x="22" y="36" width="116" height="26" rx="13" fill="url(#vzChrome)" ' + ST + '/>' +
    '<rect x="34" y="41" width="92" height="4" rx="2" fill="#ffffff" opacity="0.7"/>';

  ART.l_bracket = () =>
    '<path d="M34 14 L58 14 L58 84 L128 84 L128 106 L34 106 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    '<path d="M58 84 L128 84 L128 92 L58 92 Z" fill="#6b7785" opacity="0.6"/>' +
    '<path d="M34 14 L42 8 L66 8 L58 14 Z" fill="url(#vzSteelV)" ' + ST + '/>' +
    '<path d="M128 84 L136 78 L136 100 L128 106 Z" fill="#7c8896" ' + ST + '/>' +
    '<ellipse cx="46" cy="34" rx="5" ry="7" fill="url(#vzHole)"/>' +
    '<ellipse cx="46" cy="64" rx="5" ry="7" fill="url(#vzHole)"/>' +
    '<ellipse cx="84" cy="95" rx="7" ry="4.5" fill="url(#vzHole)"/>' +
    '<ellipse cx="112" cy="95" rx="7" ry="4.5" fill="url(#vzHole)"/>';
  ART.t_plate = () =>
    '<path d="M16 22 L144 22 L144 46 L16 46 Z" fill="url(#vzSteelV)" ' + ST + '/>' +
    '<path d="M66 46 L94 46 L94 108 L66 108 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    [[34, 34], [126, 34], [80, 64], [80, 92]].map(([x, y]) => '<circle cx="' + x + '" cy="' + y + '" r="5" fill="url(#vzHole)"/>').join('');
  ART.corner_gusset = () =>
    '<path d="M22 18 L50 18 L50 78 L130 78 L130 104 L22 104 Z" fill="url(#vzAlu)" ' + ST + '/>' +
    '<path d="M50 34 L50 78 L112 78 Z" fill="#98a4b1" ' + ST + '/>' +
    '<path d="M50 34 L60 30 L120 74 L112 78 Z" fill="#d5dce3" ' + ST + '/>' +
    '<ellipse cx="36" cy="30" rx="5" ry="6" fill="url(#vzHole)"/>' +
    '<ellipse cx="36" cy="62" rx="5" ry="6" fill="url(#vzHole)"/>' +
    '<ellipse cx="92" cy="91" rx="6" ry="4.5" fill="url(#vzHole)"/>' +
    '<ellipse cx="118" cy="91" rx="6" ry="4.5" fill="url(#vzHole)"/>';
  ART.flat_plate = () =>
    '<path d="M30 30 L120 18 L134 30 L44 44 Z" fill="url(#vzSteelV)" ' + ST + '/>' +
    '<path d="M30 30 L44 44 L44 96 L30 84 Z" fill="#7c8896" ' + ST + '/>' +
    '<path d="M44 44 L134 30 L134 84 L44 96 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    [[58, 60], [88, 56], [118, 52], [58, 82], [88, 78], [118, 74]].map(([x, y]) => '<circle cx="' + x + '" cy="' + y + '" r="4.2" fill="url(#vzHole)"/>').join('');
  ART.t_slot_nut = () =>
    '<path d="M34 44 L112 30 L128 44 L50 60 Z" fill="url(#vzSteelV)" ' + ST + '/>' +
    '<path d="M34 44 L50 60 L50 78 L34 62 Z" fill="#6b7785" ' + ST + '/>' +
    '<path d="M50 60 L128 44 L128 62 L50 78 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    '<ellipse cx="82" cy="44" rx="14" ry="6" fill="url(#vzHole)"/>' +
    '<circle cx="112" cy="40" r="4.5" fill="url(#vzBall)" stroke="#2b3440" stroke-width="0.7"/>';

  function bearingRing(cx, cy, R, flange) {
    const balls = [];
    for (let i = 0; i < 8; i++) {
      const a = i * Math.PI / 4 + 0.3;
      const rr = R * 0.68;
      balls.push('<circle cx="' + (cx + rr * Math.cos(a)).toFixed(1) + '" cy="' + (cy + rr * 0.62 * Math.sin(a)).toFixed(1) + '" r="' + (R * 0.13).toFixed(1) + '" fill="url(#vzBall)" stroke="#2b3440" stroke-width="0.6"/>');
    }
    return (flange ? '<ellipse cx="' + cx + '" cy="' + (cy + 4) + '" rx="' + (R * 1.28) + '" ry="' + (R * 0.8) + '" fill="url(#vzSteel)" ' + ST + '/>' : '') +
      '<path d="M' + (cx - R) + ' ' + cy + ' L' + (cx - R) + ' ' + (cy + R * 0.42) + ' A' + R + ' ' + (R * 0.62) + ' 0 0 0 ' + (cx + R) + ' ' + (cy + R * 0.42) + ' L' + (cx + R) + ' ' + cy + ' Z" fill="url(#vzSteel)" ' + ST + '/>' +
      '<ellipse cx="' + cx + '" cy="' + cy + '" rx="' + R + '" ry="' + (R * 0.62) + '" fill="url(#vzSteelV)" ' + ST + '/>' +
      '<ellipse cx="' + cx + '" cy="' + cy + '" rx="' + (R * 0.84) + '" ry="' + (R * 0.52) + '" fill="#7d8996" stroke="#2b3440" stroke-width="0.7"/>' +
      balls.join('') +
      '<ellipse cx="' + cx + '" cy="' + cy + '" rx="' + (R * 0.5) + '" ry="' + (R * 0.31) + '" fill="url(#vzSteelV)" ' + ST + '/>' +
      '<ellipse cx="' + cx + '" cy="' + cy + '" rx="' + (R * 0.3) + '" ry="' + (R * 0.19) + '" fill="url(#vzHole)" stroke="#2b3440" stroke-width="0.7"/>';
  }
  ART.ball_bearing = () => bearingRing(80, 52, 50);
  ART.flange_bearing = () => bearingRing(80, 50, 42, true) +
    '<circle cx="30" cy="66" r="3" fill="url(#vzHole)"/><circle cx="130" cy="66" r="3" fill="url(#vzHole)"/>';
  ART.pillow_block = () =>
    '<path d="M12 80 L148 80 L148 100 L12 100 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    '<path d="M28 80 C30 34 130 34 132 80 Z" fill="url(#vzAlu)" ' + ST + '/>' +
    bearingRing(80, 60, 28) +
    '<ellipse cx="24" cy="90" rx="7" ry="4" fill="url(#vzHole)"/><ellipse cx="136" cy="90" rx="7" ry="4" fill="url(#vzHole)"/>';
  ART.sleeve_bearing = () =>
    '<path d="M40 30 L40 92 A40 16 0 0 0 120 92 L120 30 Z" fill="url(#vzBrass)" ' + ST + '/>' +
    '<ellipse cx="80" cy="30" rx="40" ry="16" fill="#f3dd97" ' + ST + '/>' +
    '<ellipse cx="80" cy="30" rx="22" ry="9" fill="url(#vzHole)" stroke="#2b3440" stroke-width="0.8"/>';
  ART.linear_shaft = () =>
    '<path d="M14 56 L128 34 L146 44 L32 68 Z" fill="url(#vzChrome)" ' + ST + '/>' +
    '<ellipse cx="137" cy="39" rx="6" ry="11" fill="#eef2f6" ' + ST + ' transform="rotate(20 137 39)"/>' +
    '<path d="M30 56 L120 39" stroke="#ffffff" stroke-width="2.5" opacity="0.75"/>' +
    '<path d="M40 82 L130 82 L130 100 L40 100 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    '<path d="M40 82 L52 74 L142 74 L130 82 Z" fill="url(#vzSteelV)" ' + ST + '/>';

  function tslotProfile(x, y, w, h, cols, rows) {
    const dx = 34, dy = -20;
    let s =
      '<path d="M' + x + ' ' + y + ' L' + (x + dx) + ' ' + (y + dy) + ' L' + (x + w + dx) + ' ' + (y + dy) + ' L' + (x + w) + ' ' + y + ' Z" fill="url(#vzAlu)" ' + ST + '/>' +
      '<path d="M' + (x + w) + ' ' + y + ' L' + (x + w + dx) + ' ' + (y + dy) + ' L' + (x + w + dx) + ' ' + (y + h + dy) + ' L' + (x + w) + ' ' + (y + h) + ' Z" fill="#8b97a4" ' + ST + '/>' +
      '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" fill="url(#vzAlu)" ' + ST + '/>';
    const cw = w / cols, ch = h / rows;
    const slot = (cx, cy, dir) => {
      const sw = cw * 0.13, lip = ch * 0.1, wide = cw * 0.3, depth = ch * 0.3;
      const e = dir < 0 ? cy - ch / 2 : cy + ch / 2; // edge
      const a = e - dir * lip, b = e - dir * (lip + depth);
      return '<path d="M' + (cx - sw) + ' ' + e + ' L' + (cx + sw) + ' ' + e + ' L' + (cx + sw) + ' ' + a + ' L' + (cx + wide) + ' ' + a +
        ' L' + (cx + wide) + ' ' + b + ' L' + (cx - wide) + ' ' + b + ' L' + (cx - wide) + ' ' + a + ' L' + (cx - sw) + ' ' + a + ' Z" fill="#3a4450" stroke="#2b3440" stroke-width="0.7"/>';
    };
    for (let c = 0; c < cols; c++) {
      const cx = x + cw * (c + 0.5);
      s += slot(cx, y + ch * 0.5, -1);
      s += slot(cx, y + ch * (rows - 0.5), 1);
    }
    for (let r = 1; r < rows; r++) {
      // horizontal grooves between rows are skipped for clarity
    }
    // side slot on right face
    s += '<path d="M' + (x + w + dx * 0.45) + ' ' + (y + dy * 0.45 + h * 0.3) + ' l6 -3 l0 ' + (h * 0.4) + ' l-6 3 Z" fill="#3a4450" opacity="0.8"/>';
    s += '<circle cx="' + (x + w / 2) + '" cy="' + (y + h / 2) + '" r="' + (Math.min(cw, ch) * 0.12) + '" fill="url(#vzHole)"/>';
    return s;
  }
  ART.tslot_2020 = () => tslotProfile(36, 44, 58, 58, 1, 1);
  ART.tslot_2040 = () => tslotProfile(18, 46, 100, 52, 2, 1);
  ART.tslot_4040 = () => tslotProfile(30, 52, 72, 62, 2, 2);
  ART.pipe_round = () =>
    '<path d="M26 40 L126 26 L126 84 L26 98 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    '<ellipse cx="26" cy="69" rx="12" ry="29" fill="#7c8896" ' + ST + '/>' +
    '<ellipse cx="126" cy="55" rx="12" ry="29" fill="url(#vzSteelV)" ' + ST + '/>' +
    '<ellipse cx="126" cy="55" rx="7.5" ry="22" fill="url(#vzHole)" stroke="#2b3440" stroke-width="0.8"/>' +
    '<path d="M34 52 L118 40" stroke="#ffffff" stroke-width="3" opacity="0.6"/>';
  ART.square_tube = () =>
    '<path d="M22 48 L100 48 L100 100 L22 100 Z" fill="url(#vzSteel)" ' + ST + '/>' +
    '<path d="M22 48 L50 26 L128 26 L100 48 Z" fill="url(#vzSteelV)" ' + ST + '/>' +
    '<path d="M100 48 L128 26 L128 78 L100 100 Z" fill="#7c8896" ' + ST + '/>' +
    '<path d="M30 56 L92 56 L92 92 L30 92 Z" fill="#8d99a6" stroke="#2b3440" stroke-width="0.8"/>' +
    '<path d="M36 62 L86 62 L86 86 L36 86 Z" fill="url(#vzHole)"/>';

  const CAT_ART = {
    bolts: () => '<g transform="translate(-30 6) scale(0.82)">' + ART.hex_bolt() + '</g><g transform="translate(50 4) scale(0.86)">' + ART.socket_cap() + '</g>',
    nuts: () => '<g transform="translate(-34 8) scale(0.8)">' + ART.hex_nut() + '</g><g transform="translate(36 40) scale(0.66)">' + ART.flat_washer() + '</g><g transform="translate(62 -14) scale(0.55)">' + ART.lock_nut() + '</g>',
    hinges: () => '<g transform="translate(-30 0) scale(0.8)">' + ART.euro_hinge() + '</g><g transform="translate(58 10) scale(0.66)">' + ART.butt_hinge() + '</g>',
    slides: () => ART.side_slide(),
    knobs: () => '<g transform="translate(-26 -4) scale(0.78)">' + ART.bar_pull() + '</g><g transform="translate(62 6) scale(0.66)">' + ART.round_knob() + '</g>',
    brackets: () => '<g transform="translate(-28 0) scale(0.82)">' + ART.l_bracket() + '</g><g transform="translate(56 8) scale(0.68)">' + ART.corner_gusset() + '</g>',
    bearings: () => '<g transform="translate(-30 0) scale(0.78)">' + ART.ball_bearing() + '</g><g transform="translate(58 30) scale(0.66)">' + ART.linear_shaft() + '</g>',
    extrusions: () => '<g transform="translate(-26 0) scale(0.78)">' + ART.tslot_2020() + '</g><g transform="translate(56 12) scale(0.7)">' + ART.pipe_round() + '</g>',
  };

  function artSvg(inner) {
    return '<svg class="vz-svg" viewBox="0 0 160 120" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' + SVG_DEFS + inner + '</svg>';
  }

  const IN = 25.4;
  // Size entries: label, d (nominal dia mm), L (length mm) or extra dims, pn optional
  const BOLT_SIZES = [
    { label: '#8-32 × 3/4"', d: 4.17, L: 19.05 },
    { label: '#10-24 × 1"', d: 4.83, L: 25.4 },
    { label: '1/4"-20 × 1"', d: 6.35, L: 25.4 },
    { label: '1/4"-20 × 1-1/2"', d: 6.35, L: 38.1 },
    { label: '5/16"-18 × 1-1/2"', d: 7.94, L: 38.1 },
    { label: '3/8"-16 × 2"', d: 9.53, L: 50.8 },
    { label: '1/2"-13 × 2-1/2"', d: 12.7, L: 63.5 },
    { label: 'M4 × 16 mm', d: 4, L: 16 },
    { label: 'M5 × 20 mm', d: 5, L: 20 },
    { label: 'M6 × 20 mm', d: 6, L: 20 },
    { label: 'M8 × 30 mm', d: 8, L: 30 },
    { label: 'M10 × 40 mm', d: 10, L: 40 },
  ];
  const WOOD_SIZES = [
    { label: '#6 × 3/4"', d: 3.5, L: 19.05 },
    { label: '#8 × 1-1/4"', d: 4.2, L: 31.75 },
    { label: '#8 × 1-5/8"', d: 4.2, L: 41.3 },
    { label: '#10 × 2"', d: 4.8, L: 50.8 },
    { label: '#10 × 2-1/2"', d: 4.8, L: 63.5 },
    { label: '5 × 40 mm', d: 5, L: 40 },
    { label: '6 × 60 mm', d: 6, L: 60 },
  ];
  const LAG_SIZES = [
    { label: '1/4" × 2"', d: 6.35, L: 50.8 },
    { label: '5/16" × 3"', d: 7.94, L: 76.2 },
    { label: '3/8" × 4"', d: 9.53, L: 101.6 },
    { label: '1/2" × 6"', d: 12.7, L: 152.4 },
    { label: 'M8 × 60 mm', d: 8, L: 60 },
    { label: 'M10 × 80 mm', d: 10, L: 80 },
  ];
  const ROD_SIZES = [
    { label: '1/4"-20 × 12"', d: 6.35, L: 304.8 },
    { label: '3/8"-16 × 36"', d: 9.53, L: 914.4 },
    { label: '1/2"-13 × 36"', d: 12.7, L: 914.4 },
    { label: 'M6 × 1 m', d: 6, L: 1000 },
    { label: 'M8 × 1 m', d: 8, L: 1000 },
    { label: 'M10 × 1 m', d: 10, L: 1000 },
  ];
  const NUT_SIZES = [
    { label: '#10-24', d: 4.83 }, { label: '1/4"-20', d: 6.35 }, { label: '5/16"-18', d: 7.94 },
    { label: '3/8"-16', d: 9.53 }, { label: '1/2"-13', d: 12.7 },
    { label: 'M4', d: 4 }, { label: 'M5', d: 5 }, { label: 'M6', d: 6 }, { label: 'M8', d: 8 }, { label: 'M10', d: 10 },
  ];
  const WASHER_SIZES = [
    { label: '#10', d: 4.83 }, { label: '1/4"', d: 6.35 }, { label: '5/16"', d: 7.94 },
    { label: '3/8"', d: 9.53 }, { label: '1/2"', d: 12.7 },
    { label: 'M5', d: 5 }, { label: 'M6', d: 6 }, { label: 'M8', d: 8 }, { label: 'M10', d: 10 },
  ];
  const HINGE_SIZES = [
    { label: '35 mm Cup · Full Overlay', d: 35, kind: 'full' },
    { label: '35 mm Cup · Half Overlay', d: 35, kind: 'half' },
    { label: '35 mm Cup · Inset', d: 35, kind: 'inset' },
  ];
  const BUTT_SIZES = [
    { label: '2" × 2"', w: 50.8, h: 50.8 }, { label: '2-1/2" × 2-1/2"', w: 63.5, h: 63.5 },
    { label: '3" × 3"', w: 76.2, h: 76.2 }, { label: '3-1/2" × 3-1/2"', w: 88.9, h: 88.9 },
    { label: '4" × 4"', w: 101.6, h: 101.6 },
  ];
  const PIANO_SIZES = [
    { label: '1-1/16" Open × 12"', w: 27, L: 304.8 }, { label: '1-1/2" Open × 24"', w: 38.1, L: 609.6 },
    { label: '1-1/2" Open × 36"', w: 38.1, L: 914.4 }, { label: '2" Open × 48"', w: 50.8, L: 1219.2 },
  ];
  const SLIDE_SIZES = [10, 12, 14, 16, 18, 20, 22, 24].map((n) => ({ label: n + '" (' + (n * IN).toFixed(0) + ' mm)', L: n * IN }));
  const PULL_SIZES = [
    { label: '3" (76 mm) centers', cc: 76.2 }, { label: '3-3/4" (96 mm) centers', cc: 96 },
    { label: '5" (128 mm) centers', cc: 128 }, { label: '6-5/16" (160 mm) centers', cc: 160 },
    { label: '7-9/16" (192 mm) centers', cc: 192 }, { label: '8-13/16" (224 mm) centers', cc: 224 },
  ];
  const KNOB_SIZES = [
    { label: '1" (25 mm) dia.', d: 25.4 }, { label: '1-1/4" (32 mm) dia.', d: 31.75 },
    { label: '1-1/2" (38 mm) dia.', d: 38.1 }, { label: '30 mm dia.', d: 30 },
  ];
  const BRACKET_SIZES = [
    { label: '1-1/2" × 1-1/2"', a: 38.1 }, { label: '2" × 2"', a: 50.8 }, { label: '3" × 3"', a: 76.2 },
    { label: '4" × 4"', a: 101.6 }, { label: '40 × 40 mm', a: 40 }, { label: '60 × 60 mm', a: 60 },
  ];
  const BEARING_SIZES = [
    { label: '608 · 8 × 22 × 7 mm', id: 8, od: 22, w: 7 },
    { label: '6000 · 10 × 26 × 8 mm', id: 10, od: 26, w: 8 },
    { label: '6001 · 12 × 28 × 8 mm', id: 12, od: 28, w: 8 },
    { label: '6203 · 17 × 40 × 12 mm', id: 17, od: 40, w: 12 },
    { label: '6204 · 20 × 47 × 14 mm', id: 20, od: 47, w: 14 },
    { label: 'R4 · 1/4" × 5/8" × 0.196"', id: 6.35, od: 15.875, w: 4.98 },
    { label: 'R8 · 1/2" × 1-1/8" × 5/16"', id: 12.7, od: 28.575, w: 7.94 },
  ];
  const SHAFT_SIZES = [
    { label: '8 mm × 300 mm', d: 8, L: 300 }, { label: '12 mm × 500 mm', d: 12, L: 500 },
    { label: '1/4" × 12"', d: 6.35, L: 304.8 }, { label: '1/2" × 24"', d: 12.7, L: 609.6 },
    { label: '3/4" × 24"', d: 19.05, L: 609.6 },
  ];
  const TSLOT_SIZES = [
    { label: '300 mm long', L: 300 }, { label: '500 mm long', L: 500 }, { label: '1000 mm long', L: 1000 },
    { label: '24" long', L: 609.6 }, { label: '48" long', L: 1219.2 },
  ];
  const PIPE_SIZES = [
    { label: '1/2" Sch 40 · 12"', od: 21.3, wall: 2.77, L: 304.8 },
    { label: '3/4" Sch 40 · 12"', od: 26.7, wall: 2.87, L: 304.8 },
    { label: '1" Sch 40 · 24"', od: 33.4, wall: 3.38, L: 609.6 },
    { label: '1-1/4" Sch 40 · 24"', od: 42.2, wall: 3.56, L: 609.6 },
    { label: '1-1/2" Sch 40 · 36"', od: 48.3, wall: 3.68, L: 914.4 },
  ];
  const SQUARE_SIZES = [
    { label: '1" × 1" × 24"', a: 25.4, wall: 1.65, L: 609.6 },
    { label: '1-1/2" × 1-1/2" × 36"', a: 38.1, wall: 1.65, L: 914.4 },
    { label: '2" × 2" × 48"', a: 50.8, wall: 3.05, L: 1219.2 },
    { label: '25 × 25 mm × 1000 mm', a: 25, wall: 1.5, L: 1000 },
  ];

  const VIS_CATS = [
    { id: 'bolts', name: 'Bolts & Screws', keys: 'bolt screw fastener cap hex socket lag carriage wood threaded rod stud', subs: [
      { id: 'hex_bolt', name: 'Hex Head Bolt', art: 'hex_bolt', shape: 'hex_bolt', sizes: BOLT_SIZES, dims: 'dl', mc: 'hex head screws' },
      { id: 'socket_cap', name: 'Socket Head Cap Screw', art: 'socket_cap', shape: 'socket_cap', sizes: BOLT_SIZES, dims: 'dl', mc: 'socket head screws' },
      { id: 'flat_head', name: 'Flat Head Countersunk', art: 'flat_head', shape: 'flat_head', sizes: BOLT_SIZES, dims: 'dl', mc: 'flat head screws' },
      { id: 'pan_head', name: 'Pan / Button Head', art: 'pan_head', shape: 'pan_head', sizes: BOLT_SIZES, dims: 'dl', mc: 'pan head screws' },
      { id: 'carriage_bolt', name: 'Carriage Bolt', art: 'carriage_bolt', shape: 'carriage_bolt', sizes: BOLT_SIZES, dims: 'dl', mc: 'carriage bolts' },
      { id: 'wood_screw', name: 'Wood / Cabinet Screw', art: 'wood_screw', shape: 'wood_screw', sizes: WOOD_SIZES, dims: 'dl', mc: 'wood screws' },
      { id: 'lag_bolt', name: 'Lag Bolt', art: 'lag_bolt', shape: 'lag_bolt', sizes: LAG_SIZES, dims: 'dl', mc: 'lag screws' },
      { id: 'threaded_rod', name: 'Threaded Rod / Stud', art: 'threaded_rod', shape: 'threaded_rod', sizes: ROD_SIZES, dims: 'dl', mc: 'threaded rods' },
    ] },
    { id: 'nuts', name: 'Nuts & Washers', keys: 'nut washer lock wing', subs: [
      { id: 'hex_nut', name: 'Hex Nut', art: 'hex_nut', shape: 'hex_nut', sizes: NUT_SIZES, dims: 'd', mc: 'hex nuts' },
      { id: 'lock_nut', name: 'Nylon-Insert Lock Nut', art: 'lock_nut', shape: 'lock_nut', sizes: NUT_SIZES, dims: 'd', mc: 'nylon insert locknuts' },
      { id: 'wing_nut', name: 'Wing Nut', art: 'wing_nut', shape: 'wing_nut', sizes: NUT_SIZES, dims: 'd', mc: 'wing nuts' },
      { id: 'flat_washer', name: 'Flat Washer', art: 'flat_washer', shape: 'flat_washer', sizes: WASHER_SIZES, dims: 'd', mc: 'flat washers' },
      { id: 'lock_washer', name: 'Split Lock Washer', art: 'lock_washer', shape: 'lock_washer', sizes: WASHER_SIZES, dims: 'd', mc: 'lock washers' },
    ] },
    { id: 'hinges', name: 'Cabinet Hinges', keys: 'hinge cabinet euro concealed butt piano lift', subs: [
      { id: 'euro_hinge', name: 'Euro Concealed Hinge', art: 'euro_hinge', shape: 'euro_hinge', sizes: HINGE_SIZES, dims: 'none', mc: 'concealed cabinet hinges' },
      { id: 'soft_close_hinge', name: 'Soft-Close Overlay Hinge', art: 'soft_close_hinge', shape: 'euro_hinge', sizes: HINGE_SIZES, dims: 'none', mc: 'soft close cabinet hinges' },
      { id: 'butt_hinge', name: 'Butt Hinge', art: 'butt_hinge', shape: 'butt_hinge', sizes: BUTT_SIZES, dims: 'none', mc: 'butt hinges' },
      { id: 'piano_hinge', name: 'Piano Hinge', art: 'piano_hinge', shape: 'piano_hinge', sizes: PIANO_SIZES, dims: 'none', mc: 'continuous hinges' },
      { id: 'lift_off_hinge', name: 'Lift-Off Hinge', art: 'lift_off_hinge', shape: 'butt_hinge', sizes: BUTT_SIZES, dims: 'none', mc: 'lift off hinges' },
    ] },
    { id: 'slides', name: 'Drawer Slides', keys: 'drawer slide undermount ball bearing', subs: [
      { id: 'side_slide', name: 'Side-Mount Ball-Bearing Slide', art: 'side_slide', shape: 'side_slide', sizes: SLIDE_SIZES, dims: 'L', mc: 'drawer slides' },
      { id: 'undermount_slide', name: 'Undermount Soft-Close Slide', art: 'undermount_slide', shape: 'undermount_slide', sizes: SLIDE_SIZES, dims: 'L', mc: 'undermount drawer slides' },
      { id: 'heavy_slide', name: 'Heavy-Duty Full-Extension Slide', art: 'heavy_slide', shape: 'side_slide', sizes: SLIDE_SIZES, dims: 'L', mc: 'heavy duty drawer slides' },
    ] },
    { id: 'knobs', name: 'Knobs & Pulls', keys: 'knob pull handle bar cup', subs: [
      { id: 'bar_pull', name: 'Bar Pull', art: 'bar_pull', shape: 'bar_pull', sizes: PULL_SIZES, dims: 'none', mc: 'cabinet pulls' },
      { id: 'cup_pull', name: 'Cup Pull', art: 'cup_pull', shape: 'cup_pull', sizes: PULL_SIZES.filter((s) => s.cc <= 128), dims: 'none', mc: 'cup pulls' },
      { id: 'round_knob', name: 'Round Knob', art: 'round_knob', shape: 'round_knob', sizes: KNOB_SIZES, dims: 'none', mc: 'cabinet knobs' },
      { id: 't_bar_pull', name: 'T-Bar Pull', art: 't_bar_pull', shape: 't_bar_pull', sizes: PULL_SIZES.filter((s) => s.cc <= 160), dims: 'none', mc: 't bar pulls' },
    ] },
    { id: 'brackets', name: 'Brackets & Angles', keys: 'bracket angle gusset plate corner t-nut', subs: [
      { id: 'l_bracket', name: 'L-Bracket / Angle', art: 'l_bracket', shape: 'l_bracket', sizes: BRACKET_SIZES, dims: 'none', mc: 'corner brackets' },
      { id: 't_plate', name: 'T-Plate', art: 't_plate', shape: 't_plate', sizes: BRACKET_SIZES, dims: 'none', mc: 't plates' },
      { id: 'corner_gusset', name: 'Corner Gusset', art: 'corner_gusset', shape: 'corner_gusset', sizes: BRACKET_SIZES, dims: 'none', mc: 'gusset brackets' },
      { id: 'flat_plate', name: 'Flat Mending Plate', art: 'flat_plate', shape: 'flat_plate', sizes: BRACKET_SIZES, dims: 'none', mc: 'mending plates' },
      { id: 't_slot_nut', name: 'Drop-In T-Slot Nut', art: 't_slot_nut', shape: 't_slot_nut', sizes: [{ label: '1" / 25 mm rail · 1/4"-20', d: 6.35 }, { label: '20 mm rail · M5', d: 5 }], dims: 'none', mc: 't slot nuts' },
    ] },
    { id: 'bearings', name: 'Bearings & Shafts', keys: 'bearing shaft linear sleeve pillow flange', subs: [
      { id: 'ball_bearing', name: 'Deep-Groove Ball Bearing', art: 'ball_bearing', shape: 'ball_bearing', sizes: BEARING_SIZES, dims: 'none', mc: 'ball bearings' },
      { id: 'flange_bearing', name: 'Flanged Bearing', art: 'flange_bearing', shape: 'flange_bearing', sizes: BEARING_SIZES, dims: 'none', mc: 'flanged ball bearings' },
      { id: 'pillow_block', name: 'Pillow Block Bearing', art: 'pillow_block', shape: 'pillow_block', sizes: BEARING_SIZES.filter((s) => s.id >= 8), dims: 'none', mc: 'mounted bearings' },
      { id: 'sleeve_bearing', name: 'Bronze Sleeve Bearing', art: 'sleeve_bearing', shape: 'sleeve_bearing', sizes: [
        { label: '1/4" ID × 3/8" OD × 1/2"', id: 6.35, od: 9.53, w: 12.7 }, { label: '3/8" ID × 1/2" OD × 3/4"', id: 9.53, od: 12.7, w: 19.05 },
        { label: '1/2" ID × 5/8" OD × 3/4"', id: 12.7, od: 15.88, w: 19.05 }, { label: '8 × 12 × 12 mm', id: 8, od: 12, w: 12 }], dims: 'none', mc: 'sleeve bearings' },
      { id: 'linear_shaft', name: 'Linear / Precision Shaft', art: 'linear_shaft', shape: 'linear_shaft', sizes: SHAFT_SIZES, dims: 'dl', mc: 'rotary shafts' },
    ] },
    { id: 'extrusions', name: 'Extrusions & Pipe', keys: 'extrusion t-slot 8020 80/20 pipe tube square aluminum', subs: [
      { id: 'tslot_2020', name: '20 × 20 mm T-Slot (2020)', art: 'tslot_2020', shape: 'tslot', prof: [20, 20], sizes: TSLOT_SIZES, dims: 'L', mc: 't slotted framing' },
      { id: 'tslot_2040', name: '20 × 40 mm T-Slot (2040)', art: 'tslot_2040', shape: 'tslot', prof: [20, 40], sizes: TSLOT_SIZES, dims: 'L', mc: 't slotted framing' },
      { id: 'tslot_4040', name: '40 × 40 mm T-Slot (4040)', art: 'tslot_4040', shape: 'tslot', prof: [40, 40], sizes: TSLOT_SIZES, dims: 'L', mc: 't slotted framing' },
      { id: 'tslot_1010', name: '1" × 1" T-Slot (1010)', art: 'tslot_2020', shape: 'tslot', prof: [25.4, 25.4], sizes: TSLOT_SIZES, dims: 'L', mc: 't slotted framing' },
      { id: 'pipe_round', name: 'Schedule 40 Pipe', art: 'pipe_round', shape: 'pipe_round', sizes: PIPE_SIZES, dims: 'L', mc: 'pipe' },
      { id: 'square_tube', name: 'Square Tube', art: 'square_tube', shape: 'square_tube', sizes: SQUARE_SIZES, dims: 'L', mc: 'square tubing' },
    ] },
  ];

  function findVisCat(id) { return VIS_CATS.find((c) => c.id === id) || null; }
  function findVisSub(cat, id) { return cat ? (cat.subs.find((s) => s.id === id) || null) : null; }

  // ---- Parametric mesh generation (mm) ----
  function MeshBuf() { this.t = []; }
  MeshBuf.prototype.tri = function (a, b, c) { this.t.push(a, b, c); };
  MeshBuf.prototype.quad = function (a, b, c, d) { this.tri(a, b, c); this.tri(a, c, d); };

  // Revolve a closed profile [[r, z], ...] (r >= 0) around Z.
  function revolve(m, prof, segs, cx, cy) {
    segs = segs || 40; cx = cx || 0; cy = cy || 0;
    const n = prof.length;
    const P = (i, k) => {
      const a = (k / segs) * Math.PI * 2;
      const p = prof[i % n];
      return [cx + p[0] * Math.cos(a), cy + p[1] * Math.sin(a), p[1 + 1] ];
    };
    const Q = (i, k) => { const a = (k / segs) * Math.PI * 2; const p = prof[i % n]; return [cx + p[0] * Math.cos(a), cy + p[0] * Math.sin(a), p[1]]; };
    for (let i = 0; i < n; i++) {
      const p0 = prof[i], p1 = prof[(i + 1) % n];
      if (p0[0] === 0 && p1[0] === 0) continue;
      for (let k = 0; k < segs; k++) {
        const k1 = (k + 1) % segs;
        const a = Q(i, k), b = Q(i + 1, k), c = Q(i + 1, k1), d = Q(i, k1);
        if (p0[0] === 0) m.tri(a, b, c);
        else if (p1[0] === 0) m.tri(a, b, d);
        else m.quad(a, b, c, d);
      }
    }
  }

  // Extrude a polygon [[x, y], ...] (CCW) from z0 to z1, with optional caps.
  function extrudePoly(m, poly, z0, z1, caps) {
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const p = poly[i], q = poly[(i + 1) % n];
      m.quad([p[0], p[1], z0], [q[0], q[1], z0], [q[0], q[1], z1], [p[0], p[1], z1]);
    }
    if (caps !== false) {
      // fan triangulation (works for convex polygons)
      for (let i = 1; i < n - 1; i++) {
        m.tri([poly[0][0], poly[0][1], z1], [poly[i][0], poly[i][1], z1], [poly[i + 1][0], poly[i + 1][1], z1]);
        m.tri([poly[0][0], poly[0][1], z0], [poly[i + 1][0], poly[i + 1][1], z0], [poly[i][0], poly[i][1], z0]);
      }
    }
  }

  function ngon(n, R, rot, cx, cy) {
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = (rot || 0) + (i / n) * Math.PI * 2;
      pts.push([(cx || 0) + R * Math.cos(a), (cy || 0) + R * Math.sin(a)]);
    }
    return pts;
  }
  function circlePts(r, segs, cx, cy) { return ngon(segs || 40, r, 0, cx, cy); }
  function rectPts(x0, y0, x1, y1) { return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]; }

  function box(m, x0, y0, z0, x1, y1, z1) { extrudePoly(m, rectPts(x0, y0, x1, y1), z0, z1); }

  // Cylinder / tube along Z
  function cyl(m, r, z0, z1, segs) {
    revolve(m, [[0, z0], [r, z0], [r, z1], [0, z1]], segs || 40);
  }
  function tube(m, ro, ri, z0, z1, segs) {
    // profile traced so solid is between ri and ro
    revolve(m, [[ri, z0], [ro, z0], [ro, z1], [ri, z1]], segs || 48);
  }

  // Threaded shank: stacked rings with sawtooth profile (visual threads)
  function threadedShank(m, r, z0, z1, pitch, tip) {
    pitch = pitch || r * 0.32;
    const root = r * 0.82;
    const prof = [[0, z0], [r, z0]];
    let z = z0;
    const zend = tip === 'point' ? z1 - r * 1.6 : z1;
    while (z + pitch < zend) {
      prof.push([root, z + pitch * 0.45]);
      prof.push([r, z + pitch]);
      z += pitch;
    }
    if (tip === 'point') {
      prof.push([root, zend]);
      prof.push([0, z1]);
    } else {
      prof.push([r * 0.85, z1]);
      prof.push([0, z1]);
    }
    revolve(m, prof, 32);
  }

  function hexPrism(m, acrossFlats, z0, z1) {
    extrudePoly(m, ngon(6, acrossFlats / Math.sqrt(3), Math.PI / 6), z0, z1);
  }

  // Ring / annulus plate in XY extruded z0..z1 (for washers)
  function ring(m, ro, ri, z0, z1, segs) { tube(m, ro, ri, z0, z1, segs || 48); }

  function buildHardwareMesh(sub, size) {
    const m = new MeshBuf();
    const shape = sub.shape;
    const d = size.d || 6;
    const r = d / 2;
    const L = size.L || 20;
    switch (shape) {
      case 'hex_bolt': {
        const hh = d * 0.65, af = d * 1.5;
        hexPrism(m, af, L, L + hh);
        threadedShank(m, r, 0, L, d * 0.2);
        break;
      }
      case 'lag_bolt': {
        const hh = d * 0.65, af = d * 1.5;
        hexPrism(m, af, L, L + hh);
        cyl(m, r, L * 0.6, L);
        threadedShank(m, r, 0, L * 0.6, d * 0.42, 'point');
        break;
      }
      case 'socket_cap': {
        const hd = d * 1.5, hh = d;
        cyl(m, hd / 2, L, L + hh, 48);
        // hex socket recess indicated by shallow hex pocket walls (visual)
        const sr = d * 0.45, depth = hh * 0.5;
        extrudePoly(m, ngon(6, sr, 0).reverse(), L + hh - depth, L + hh, false);
        threadedShank(m, r, 0, L, d * 0.2);
        break;
      }
      case 'flat_head': {
        const hd = d * 1.9;
        const hh = (hd / 2 - r) / Math.tan((82 / 2) * Math.PI / 180);
        revolve(m, [[0, L], [r, L], [hd / 2, L + hh], [0, L + hh]], 40);
        threadedShank(m, r, 0, L, d * 0.22);
        break;
      }
      case 'wood_screw': {
        const hd = d * 2.0;
        const hh = (hd / 2 - r * 0.8) / Math.tan((82 / 2) * Math.PI / 180);
        revolve(m, [[0, L], [r * 0.8, L], [hd / 2, L + hh], [0, L + hh]], 40);
        threadedShank(m, r, 0, L, d * 0.6, 'point');
        break;
      }
      case 'pan_head': {
        const hd = d * 1.9, hh = d * 0.6;
        revolve(m, [[0, L], [hd / 2, L], [hd / 2, L + hh * 0.45], [hd * 0.4, L + hh * 0.85], [hd * 0.22, L + hh], [0, L + hh]], 40);
        threadedShank(m, r, 0, L, d * 0.22);
        break;
      }
      case 'carriage_bolt': {
        const hd = d * 2.1, hh = d * 0.55;
        revolve(m, [[0, L + d * 0.8], [hd / 2, L + d * 0.8], [hd * 0.46, L + d * 0.8 + hh * 0.5], [hd * 0.3, L + d * 0.8 + hh * 0.9], [0, L + d * 0.8 + hh]], 40);
        box(m, -r * 1.05, -r * 1.05, L, r * 1.05, r * 1.05, L + d * 0.8);
        threadedShank(m, r, 0, L, d * 0.25);
        break;
      }
      case 'threaded_rod':
        threadedShank(m, r, 0, L, d * 0.2);
        break;
      case 'linear_shaft':
        cyl(m, r, 0, L, 48);
        break;
      case 'hex_nut':
      case 'wing_nut':
      case 'lock_nut': {
        const af = d * 1.6, h = d * 0.85;
        // hex ring: outer hex + inner hole
        const outer = ngon(6, af / Math.sqrt(3), Math.PI / 6);
        const inner = circlePts(r * 0.85, 36).reverse();
        const top = shape === 'lock_nut' ? h * 1.35 : h;
        for (let i = 0; i < 6; i++) {
          // outer wall
        }
        extrudePoly(m, outer, 0, top, false);
        extrudePoly(m, inner, 0, top, false);
        // annular caps via segments between outer hex and inner circle: approximate with fan strips by angle
        const segs = 36;
        for (let k = 0; k < segs; k++) {
          const a0 = (k / segs) * Math.PI * 2, a1 = ((k + 1) / segs) * Math.PI * 2;
          const hexR = (a) => {
            // distance from centre to hex boundary along angle a (flat-to-flat af)
            const seg = Math.PI / 3;
            const loc = ((a - Math.PI / 6) % seg + seg) % seg - seg / 2;
            return (af / 2) / Math.cos(loc);
          };
          const o0 = [hexR(a0) * Math.cos(a0), hexR(a0) * Math.sin(a0)], o1 = [hexR(a1) * Math.cos(a1), hexR(a1) * Math.sin(a1)];
          const i0 = [r * 0.85 * Math.cos(a0), r * 0.85 * Math.sin(a0)], i1 = [r * 0.85 * Math.cos(a1), r * 0.85 * Math.sin(a1)];
          m.quad([o0[0], o0[1], top], [o1[0], o1[1], top], [i1[0], i1[1], top], [i0[0], i0[1], top]);
          m.quad([o0[0], o0[1], 0], [i0[0], i0[1], 0], [i1[0], i1[1], 0], [o1[0], o1[1], 0]);
        }
        if (shape === 'lock_nut') tube(m, r * 1.25, r * 0.8, h, top, 36);
        if (shape === 'wing_nut') {
          box(m, af * 0.45, -d * 0.18, h * 0.2, af * 1.5, d * 0.18, h * 1.9);
          box(m, -af * 1.5, -d * 0.18, h * 0.2, -af * 0.45, d * 0.18, h * 1.9);
        }
        break;
      }
      case 'flat_washer':
      case 'lock_washer': {
        const t = Math.max(0.8, d * 0.25);
        ring(m, d * 1.05, r * 1.06, 0, t);
        break;
      }
      case 'euro_hinge': {
        // 35 mm cup + arm + mounting plate
        tube(m, 17.5, 16, 0, 12, 48);
        cyl(m, 17.5, 0, 1.2, 48);
        box(m, -8, 14, 8, 8, 52, 20);
        box(m, -18, 50, 0, 18, 74, 3);
        break;
      }
      case 'butt_hinge': {
        const w = size.w || 50.8, h = size.h || 50.8, t = 2;
        const kr = 3;
        box(m, -w / 2, 0, 0, -kr, h, t);
        box(m, kr, 0, 0, w / 2, h, t);
        cyl(m, kr, 0, h, 24);
        break;
      }
      case 'piano_hinge': {
        const w = size.w || 38.1, Lp = size.L || 609.6, t = 1.2, kr = 2;
        box(m, -w / 2, 0, 0, -kr, Lp, t);
        box(m, kr, 0, 0, w / 2, Lp, t);
        cyl(m, kr, 0, Lp, 20);
        break;
      }
      case 'side_slide': {
        const Ls = size.L || 457;
        box(m, 0, 0, 0, 12.7, Ls, 45.5);
        box(m, 1.5, 0, 2, 11, Ls * 0.97, 43.5);
        box(m, 3, 0, 5, 12.7 + 1.2, Ls * 0.94, 40.5);
        break;
      }
      case 'undermount_slide': {
        const Ls = size.L || 457;
        for (const sx of [0, 1]) {
          const x0 = sx * 400;
          box(m, x0, 0, 0, x0 + 22, Ls, 28);
        }
        break;
      }
      case 'bar_pull': {
        const cc = size.cc || 96, bar = 10;
        const total = cc + 30;
        box(m, -total / 2, -bar / 2, 25, total / 2, bar / 2, 25 + bar);
        box(m, -cc / 2 - 4, -4, 0, -cc / 2 + 4, 4, 25);
        box(m, cc / 2 - 4, -4, 0, cc / 2 + 4, 4, 25);
        break;
      }
      case 't_bar_pull': {
        const cc = size.cc || 96;
        cyl(m, 6, 0, 30, 24);
        // horizontal bar along X: build as rotated box approximation via extrusion along X
        const hb = new MeshBuf();
        box(hb, -cc / 2 - 25, -6, 30, cc / 2 + 25, 6, 42);
        m.t.push(...hb.t);
        break;
      }
      case 'cup_pull': {
        const cc = size.cc || 76, w = cc + 40;
        box(m, -w / 2, -17, 0, w / 2, 17, 2.5);
        box(m, -w / 2, 14, 2.5, w / 2, 17, 30);
        box(m, -w / 2, -17, 2.5, -w / 2 + 2.5, 17, 22);
        box(m, w / 2 - 2.5, -17, 2.5, w / 2, 17, 22);
        box(m, -w / 2, -17, 2.5, w / 2, -14.5, 16);
        break;
      }
      case 'round_knob': {
        const R = (size.d || 32) / 2;
        cyl(m, 5, 0, 16, 24);
        const prof = [[0, 16]];
        for (let i = 0; i <= 16; i++) {
          const a = -Math.PI / 2 + (i / 16) * Math.PI;
          prof.push([R * Math.cos(a), 16 + R + R * Math.sin(a)]);
        }
        prof.push([0, 16 + 2 * R]);
        revolve(m, prof, 40);
        break;
      }
      case 'l_bracket':
      case 'corner_gusset': {
        const a = size.a || 50.8, w = Math.max(16, a * 0.4), t = Math.max(2, a * 0.06);
        box(m, 0, 0, 0, t, w, a);
        box(m, 0, 0, 0, a, w, t);
        if (shape === 'corner_gusset') {
          // triangular gusset in the middle
          const g = [[t, t], [a * 0.85, t], [t, a * 0.85]];
          const gm = new MeshBuf();
          extrudePoly(gm, g, w / 2 - 1.5, w / 2 + 1.5);
          m.t.push(...gm.t);
        }
        break;
      }
      case 't_plate': {
        const a = size.a || 50.8, w = Math.max(14, a * 0.36), t = 2;
        box(m, -a / 2, 0, 0, a / 2, w, t);
        box(m, -w / 2, 0, 0, w / 2, -a + w, t);
        break;
      }
      case 'flat_plate': {
        const a = size.a || 50.8, t = 2;
        box(m, -a, -a * 0.3, 0, a, a * 0.3, t);
        break;
      }
      case 't_slot_nut': {
        box(m, -10, -5, 0, 10, 5, 4.5);
        box(m, -5.5, -5, 4.5, 5.5, 5, 6.5);
        break;
      }
      case 'ball_bearing':
      case 'flange_bearing': {
        const ri = size.id / 2, ro = size.od / 2, w = size.w;
        tube(m, ro, ro - (ro - ri) * 0.28, 0, w, 64);
        tube(m, ri + (ro - ri) * 0.28, ri, 0, w, 64);
        tube(m, ro - (ro - ri) * 0.28, ri + (ro - ri) * 0.28, w * 0.12, w * 0.88, 64);
        if (shape === 'flange_bearing') ring(m, ro * 1.25, ro - 0.5, w - Math.max(1, w * 0.18), w, 64);
        break;
      }
      case 'sleeve_bearing':
        tube(m, size.od / 2, size.id / 2, 0, size.w, 48);
        break;
      case 'pillow_block': {
        const ri = size.id / 2, ro = size.od / 2, w = size.w;
        const base = ro * 3.4, bh = ro * 2.3, t = Math.max(6, w);
        box(m, -base / 2, -t * 1.3, 0, base / 2, t * 1.3, t * 0.45);
        // housing: cylinder shell around bearing axis Y... simplify: block with bore along Y
        const hb = new MeshBuf();
        tube(hb, ro * 1.45, ro, -t * 0.7, t * 0.7, 48);
        // rotate hb: Z axis -> Y axis
        for (let i = 0; i < hb.t.length; i++) {
          const p = hb.t[i];
          m.t.push([p[0], -p[2], p[1] + bh * 0.55]);
        }
        box(m, -ro * 1.3, -t * 0.7, t * 0.45, ro * 1.3, t * 0.7, bh * 0.55);
        const bb = new MeshBuf();
        tube(bb, ro, ro - (ro - ri) * 0.3, -w / 2, w / 2, 48);
        tube(bb, ri + (ro - ri) * 0.3, ri, -w / 2, w / 2, 48);
        for (let i = 0; i < bb.t.length; i++) { const p = bb.t[i]; m.t.push([p[0], -p[2], p[1] + bh * 0.55]); }
        break;
      }
      case 'tslot': {
        const [pw, ph] = sub.prof || [20, 20];
        const Lt = size.L || 500;
        const cols = Math.max(1, Math.round(pw / 20)), rows = Math.max(1, Math.round(ph / 20));
        const cw = pw / cols, ch = ph / rows;
        const slotOpen = Math.min(cw, ch) * 0.3;
        const slotWide = Math.min(cw, ch) * 0.55;
        const lip = Math.min(cw, ch) * 0.09;
        const depth = Math.min(cw, ch) * 0.3;
        box(m, -pw / 2 + depth, -ph / 2 + depth, 0, pw / 2 - depth, ph / 2 - depth, Lt);
        const sideStrips = (horiz, sign, span, other) => {
          const n = horiz ? cols : rows;
          const cellW = span / n;
          for (let i = 0; i < n; i++) {
            const c = -span / 2 + cellW * (i + 0.5);
            for (const dir of [-1, 1]) {
              const a = c + dir * slotOpen / 2, b = c + dir * cellW / 2;
              const lo = Math.min(a, b), hi = Math.max(a, b);
              if (horiz) {
                const y0 = sign > 0 ? other / 2 - lip : -other / 2;
                box(m, lo, y0, 0, hi, y0 + lip, Lt);
              } else {
                const x0 = sign > 0 ? other / 2 - lip : -other / 2;
                box(m, x0, lo, 0, x0 + lip, hi, Lt);
              }
            }
            for (const dir of [-1, 1]) {
              const a = c + dir * slotWide / 2, b = c + dir * cellW / 2;
              const lo = Math.min(a, b), hi = Math.max(a, b);
              if (horiz) {
                const y0 = sign > 0 ? other / 2 - depth : -other / 2 + lip;
                box(m, lo, y0, 0, hi, y0 + depth - lip, Lt);
              } else {
                const x0 = sign > 0 ? other / 2 - depth : -other / 2 + lip;
                box(m, x0, lo, 0, x0 + depth - lip, hi, Lt);
              }
            }
          }
        };
        sideStrips(true, 1, pw, ph);
        sideStrips(true, -1, pw, ph);
        sideStrips(false, 1, ph, pw);
        sideStrips(false, -1, ph, pw);
        for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
          box(m, sx > 0 ? pw / 2 - lip : -pw / 2, sy > 0 ? ph / 2 - depth : -ph / 2, 0, sx > 0 ? pw / 2 : -pw / 2 + lip, sy > 0 ? ph / 2 : -ph / 2 + depth, Lt);
        }
        break;
      }
      case 'pipe_round':
        tube(m, size.od / 2, size.od / 2 - size.wall, 0, size.L, 56);
        break;
      case 'square_tube': {
        const a = size.a, t = size.wall, Ls = size.L;
        box(m, -a / 2, -a / 2, 0, a / 2, -a / 2 + t, Ls);
        box(m, -a / 2, a / 2 - t, 0, a / 2, a / 2, Ls);
        box(m, -a / 2, -a / 2 + t, 0, -a / 2 + t, a / 2 - t, Ls);
        box(m, a / 2 - t, -a / 2 + t, 0, a / 2, a / 2 - t, Ls);
        break;
      }
      default:
        box(m, -10, -10, 0, 10, 10, 10);
    }
    return m;
  }

  function meshToBinaryStl(m, name) {
    const n = m.t.length / 3;
    const buf = new ArrayBuffer(84 + n * 50);
    const dv = new DataView(buf);
    const hdr = 'ChipCAD catalog ' + (name || '');
    for (let i = 0; i < 80; i++) dv.setUint8(i, i < hdr.length ? hdr.charCodeAt(i) & 0x7f : 0);
    dv.setUint32(80, n, true);
    let off = 84;
    for (let i = 0; i < m.t.length; i += 3) {
      const a = m.t[i], b = m.t[i + 1], c = m.t[i + 2];
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      dv.setFloat32(off, nx, true); dv.setFloat32(off + 4, ny, true); dv.setFloat32(off + 8, nz, true);
      [a, b, c].forEach((p, k) => {
        dv.setFloat32(off + 12 + k * 12, p[0], true);
        dv.setFloat32(off + 16 + k * 12, p[1], true);
        dv.setFloat32(off + 20 + k * 12, p[2], true);
      });
      dv.setUint16(off + 48, 0, true);
      off += 50;
    }
    return new Uint8Array(buf);
  }

  // ---- Visual browser UI ----
  function mcSearchUrl(q) {
    return 'https://www.mcmaster.com/' + encodeURIComponent(String(q || '').trim().replace(/\s+/g, '-')) + '/';
  }

  function picCard(opts) {
    return '<button type="button" class="vz-card" ' + opts.attrs + ' title="' + esc(opts.name) + '">' +
      '<span class="vz-pic">' + artSvg(opts.art) + '</span>' +
      '<span class="vz-name">' + esc(opts.name) + '</span>' +
      (opts.sub ? '<span class="vz-sub">' + esc(opts.sub) + '</span>' : '') +
      '</button>';
  }

  function breadcrumbHtml() {
    const cat = findVisCat(visCat);
    const sub = findVisSub(cat, visSub);
    let h = '<nav class="vz-crumbs" aria-label="Catalog location">';
    h += cat ? '<button type="button" class="vz-crumb" data-vz-go="root">All Hardware</button>' : '<span class="vz-crumb current">All Hardware</span>';
    if (cat) {
      h += '<span class="vz-sep">›</span>';
      h += sub ? '<button type="button" class="vz-crumb" data-vz-go="cat">' + esc(cat.name) + '</button>' : '<span class="vz-crumb current">' + esc(cat.name) + '</span>';
    }
    if (sub) h += '<span class="vz-sep">›</span><span class="vz-crumb current">' + esc(sub.name) + '</span>';
    return h + '</nav>';
  }

  function renderMcMaster(container, close) {
    container.innerHTML =
      '<div class="cat-pane vz-pane" data-pane="mcmaster">' +
        '<div class="cat-search-row">' +
          '<input id="cat-mc-query" class="sp-path-input cat-input" type="text" placeholder="Search by picture: bolt, hinge, slide, knob… or type a McMaster part # (e.g. 91251A194)" autocomplete="off" />' +
          '<button type="button" id="cat-mc-fetch" class="tb-btn chip-btn sp-primary" title="Look up this McMaster-Carr part number and import its STEP">Go to Part #</button>' +
          '<a id="cat-mc-web-search" class="tb-btn chip-btn cat-ext-link" href="https://www.mcmaster.com/" target="_blank" rel="noopener">McMaster ↗</a>' +
        '</div>' +
        '<div id="vz-crumbs-wrap"></div>' +
        '<div id="cat-mc-status" class="cat-status hidden"></div>' +
        '<div id="vz-view"></div>' +
        '<details class="vz-more">' +
          '<summary>Shop favorites list &amp; drop a downloaded STEP / STL file</summary>' +
          '<div class="cat-grid vz-favs" id="cat-mc-grid"></div>' +
          '<div class="cat-dropzone" id="cat-mc-drop">' +
            '<div class="cat-drop-title">Drop downloaded McMaster STEP / STL here (or click to browse)</div>' +
            '<div class="cat-drop-sub">Imports straight into your active scene as an editable 3D solid</div>' +
            '<input type="file" id="cat-mc-file" accept=".step,.stp,.STEP,.STP,.stl,.STL,.3mf,.obj" hidden />' +
          '</div>' +
        '</details>' +
      '</div>';

    const qInput = container.querySelector('#cat-mc-query');
    const fetchBtn = container.querySelector('#cat-mc-fetch');
    const webSearchLink = container.querySelector('#cat-mc-web-search');
    const statusEl = container.querySelector('#cat-mc-status');
    const viewEl = container.querySelector('#vz-view');
    const crumbsEl = container.querySelector('#vz-crumbs-wrap');
    const gridEl = container.querySelector('#cat-mc-grid');

    async function fetchMcMasterPart(partNumber) {
      const pn = String(partNumber || '').trim();
      if (!pn) { qInput.focus(); return; }
      statusEl.className = 'cat-status info';
      statusEl.innerHTML = 'Looking up McMaster-Carr part <b>' + esc(pn) + '</b>…';
      statusEl.classList.remove('hidden');
      const r = await apiJson('/api/catalog/mcmaster/fetch', { method: 'POST', body: { part_number: pn } });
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
      statusEl.innerHTML =
        '<div class="cat-status-row">' +
          '<div><b>' + esc(r.data.part_number || pn) + '</b> — ' + esc(r.data.message || 'Open on McMaster-Carr, click 3-D STEP → Save, then drop the file in the box at the bottom.') + '</div>' +
          '<a class="tb-btn chip-btn sp-primary cat-ext-link" href="' + esc(partUrl) + '" target="_blank" rel="noopener">Open Part Page ↗</a>' +
        '</div>';
      const more = container.querySelector('.vz-more');
      if (more) more.open = true;
    }

    function wireCrumbs() {
      crumbsEl.querySelectorAll('[data-vz-go]').forEach((b) => {
        b.onclick = () => {
          if (b.dataset.vzGo === 'root') { visCat = null; visSub = null; }
          else if (b.dataset.vzGo === 'cat') { visSub = null; }
          visSize = null;
          qInput.value = '';
          draw();
        };
      });
    }

    function drawRoot(filter) {
      const q = (filter || '').toLowerCase();
      if (q) {
        // Search across categories + sub-types, showing picture cards
        const hits = [];
        VIS_CATS.forEach((c) => {
          if (c.name.toLowerCase().includes(q) || c.keys.includes(q)) hits.push({ cat: c, sub: null });
          c.subs.forEach((s) => {
            if (s.name.toLowerCase().includes(q) || c.name.toLowerCase().includes(q)) hits.push({ cat: c, sub: s });
          });
        });
        if (!hits.length) {
          viewEl.innerHTML = '<div class="cat-empty">No picture match for "<b>' + esc(filter) + '</b>". If that is a McMaster part number, click <b>Go to Part #</b>.</div>';
          return;
        }
        viewEl.innerHTML = '<div class="vz-grid">' + hits.map((h) => h.sub
          ? picCard({ attrs: 'data-vz-cat="' + h.cat.id + '" data-vz-sub="' + h.sub.id + '"', art: ART[h.sub.art](), name: h.sub.name, sub: h.cat.name })
          : picCard({ attrs: 'data-vz-cat="' + h.cat.id + '"', art: CAT_ART[h.cat.id](), name: h.cat.name, sub: h.cat.subs.length + ' types' })
        ).join('') + '</div>';
      } else {
        viewEl.innerHTML = '<div class="vz-grid vz-grid-cats">' + VIS_CATS.map((c) =>
          picCard({ attrs: 'data-vz-cat="' + c.id + '"', art: CAT_ART[c.id](), name: c.name, sub: c.subs.length + ' types' })
        ).join('') + '</div>';
      }
      viewEl.querySelectorAll('[data-vz-cat]').forEach((b) => {
        b.onclick = () => {
          visCat = b.dataset.vzCat;
          visSub = b.dataset.vzSub || null;
          visSize = null;
          qInput.value = '';
          draw();
        };
      });
    }

    function drawSubs(cat) {
      viewEl.innerHTML = '<div class="vz-grid">' + cat.subs.map((s) =>
        picCard({ attrs: 'data-vz-sub="' + s.id + '"', art: ART[s.art](), name: s.name })
      ).join('') + '</div>';
      viewEl.querySelectorAll('[data-vz-sub]').forEach((b) => {
        b.onclick = () => { visSub = b.dataset.vzSub; visSize = null; draw(); };
      });
    }

    function sizeFromCustom(sub) {
      const dEl = viewEl.querySelector('#vz-custom-d');
      const lEl = viewEl.querySelector('#vz-custom-l');
      const base = Object.assign({}, sub.sizes[visSize || 0] || {});
      const d = dEl ? (window.ChipCADExpr?.evalNumberOrNaN ? window.ChipCADExpr.evalNumberOrNaN(dEl.value) : parseFloat(dEl.value)) : NaN;
      const l = lEl ? (window.ChipCAD?.parseLenMm ? window.ChipCAD.parseLenMm(lEl.value) : parseFloat(lEl.value)) : NaN;
      const unit = (viewEl.querySelector('#vz-custom-unit') || {}).value || 'mm';
      const k = unit === 'in' ? 25.4 : 1;
      if (isFinite(d) && d > 0) { base.d = d * k; base.label = 'Custom Ø' + d + (unit === 'in' ? '"' : ' mm'); }
      if (isFinite(l) && l > 0) { base.L = l * k; base.label = (base.label || 'Custom') + ' × ' + l + (unit === 'in' ? '"' : ' mm'); }
      return base;
    }

    function drawSpec(cat, sub) {
      if (visSize == null || visSize >= sub.sizes.length) visSize = Math.min(2, sub.sizes.length - 1);
      const custom = [];
      if (sub.dims === 'dl' || sub.dims === 'd') custom.push('<label>Diameter <input id="vz-custom-d" type="text" inputmode="decimal" min="0" placeholder="e.g. 6" /></label>');
      if (sub.dims === 'dl' || sub.dims === 'L') custom.push('<label>Length <input id="vz-custom-l" type="text" inputmode="decimal" min="0" placeholder="e.g. 25" /></label>');
      if (custom.length) custom.push('<select id="vz-custom-unit" class="vz-unit"><option value="mm">mm</option><option value="in">inch</option></select>');
      const mcQ = sub.mc || sub.name;
      viewEl.innerHTML =
        '<div class="vz-spec">' +
          '<div class="vz-spec-pic"><span class="vz-pic vz-pic-big">' + artSvg(ART[sub.art]()) + '</span><div class="vz-spec-title">' + esc(sub.name) + '</div></div>' +
          '<div class="vz-spec-main">' +
            '<div class="vz-spec-label">Pick a size</div>' +
            '<div class="vz-sizes">' + sub.sizes.map((s, i) =>
              '<button type="button" class="vz-size' + (i === visSize ? ' active' : '') + '" data-vz-size="' + i + '">' + esc(s.label) + '</button>').join('') +
            '</div>' +
            (custom.length ? '<div class="vz-custom"><span class="vz-spec-label">Custom</span>' + custom.join('') + '</div>' : '') +
            '<div class="vz-actions">' +
              '<button type="button" id="vz-insert" class="tb-btn chip-btn sp-primary vz-big-btn">Insert 3D Model into Scene</button>' +
              '<a id="vz-mc-open" class="tb-btn chip-btn cat-ext-link vz-big-btn" href="' + esc(mcSearchUrl(mcQ)) + '" target="_blank" rel="noopener">Open on McMaster-Carr ↗</a>' +
            '</div>' +
            '<div class="vz-hint">Inserted parts are sized in millimetres and land in your active project as a new part. For the official McMaster STEP file, open McMaster-Carr, save the 3-D STEP, then drop it in the box below.</div>' +
            '<div id="vz-insert-status" class="cat-status hidden"></div>' +
          '</div>' +
        '</div>';

      viewEl.querySelectorAll('[data-vz-size]').forEach((b) => {
        b.onclick = () => {
          visSize = Number(b.dataset.vzSize);
          viewEl.querySelectorAll('[data-vz-size]').forEach((x) => x.classList.toggle('active', x === b));
          ['#vz-custom-d', '#vz-custom-l'].forEach((sel) => { const el = viewEl.querySelector(sel); if (el) el.value = ''; });
        };
      });

      viewEl.querySelector('#vz-insert').onclick = async () => {
        const st = viewEl.querySelector('#vz-insert-status');
        const size = sizeFromCustom(sub);
        const name = sub.name + ' ' + (size.label || '');
        try {
          const mesh = buildHardwareMesh(sub, size);
          const stl = meshToBinaryStl(mesh, name);
          const b = bridge();
          if (typeof b.importCadFile !== 'function') throw new Error('Scene import is not available.');
          await b.importCadFile(new File([stl], name.replace(/(\d)\/(\d)/g, '$1-$2').replace(/"/g, 'in').replace(/[\\/:*?<>|]/g, '-') + '.stl'));
          toast('Inserted ' + name);
          close();
        } catch (err) {
          st.className = 'cat-status error';
          st.textContent = 'Could not insert: ' + (err && err.message ? err.message : err);
        }
      };
    }

    function draw() {
      const cat = findVisCat(visCat);
      const sub = findVisSub(cat, visSub);
      crumbsEl.innerHTML = breadcrumbHtml();
      wireCrumbs();
      if (sub) drawSpec(cat, sub);
      else if (cat) drawSubs(cat);
      else drawRoot(qInput.value.trim());
      renderFavs();
    }

    function renderFavs() {
      gridEl.innerHTML = MCMASTER_CATALOG.map((it) =>
        '<div class="cat-card">' +
          '<div class="cat-card-top"><span class="cat-pn">' + esc(it.pn) + '</span><span class="cat-badge">' + esc(it.cat) + '</span></div>' +
          '<div class="cat-card-name">' + esc(it.name) + '</div>' +
          '<div class="cat-card-spec">' + esc(it.spec) + '</div>' +
          '<div class="cat-card-actions">' +
            '<button type="button" class="tb-btn chip-btn sp-primary" data-mc-import="' + esc(it.pn) + '">Import STEP</button>' +
            '<a class="tb-btn chip-btn cat-ext-link" href="https://www.mcmaster.com/' + esc(it.pn) + '/" target="_blank" rel="noopener">Part Page ↗</a>' +
          '</div>' +
        '</div>').join('');
      gridEl.querySelectorAll('[data-mc-import]').forEach((btn) => {
        btn.onclick = () => fetchMcMasterPart(btn.dataset.mcImport);
      });
    }

    const looksLikePn = (s) => /^\d{3,}[a-z]\d+$/i.test(s.trim());
    qInput.addEventListener('input', () => {
      const q = qInput.value.trim();
      webSearchLink.href = q ? mcSearchUrl(q) : 'https://www.mcmaster.com/';
      if (!visCat) drawRoot(q);
    });
    qInput.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const q = qInput.value.trim();
      if (looksLikePn(q)) fetchMcMasterPart(q);
      else {
        const first = viewEl.querySelector('.vz-card');
        if (first && !visCat) first.click();
      }
    });
    fetchBtn.onclick = () => {
      const q = qInput.value.trim();
      if (looksLikePn(q)) fetchMcMasterPart(q);
      else if (q) window.open(mcSearchUrl(q), '_blank', 'noopener');
      else qInput.focus();
    };

    wireDropzone(container.querySelector('#cat-mc-drop'), container.querySelector('#cat-mc-file'), statusEl, close);
    draw();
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
          resultsEl.className = 'vz-thumb-grid';
          resultsEl.innerHTML = sr.data.items.map((it) => {
            const thumb = it.thumbnail_url || it.thumbnail || it.image || it.preview || '';
            return '<div class="vz-thumb-card">' +
              '<div class="vz-thumb-pic">' +
                (thumb ? '<img src="' + esc(thumb) + '" alt="" loading="lazy" referrerpolicy="no-referrer" />' : '') +
                '<div class="vz-thumb-fallback' + (thumb ? ' hidden' : '') + '"><span>3D</span><small>' + esc(it.name) + '</small></div>' +
              '</div>' +
              '<div class="vz-thumb-name">' + esc(it.name) + '</div>' +
              '<div class="cat-file-sub">by ' + esc(it.creator || 'maker') + ' · Thing #' + esc(it.id) + '</div>' +
              '<div class="vz-thumb-actions">' +
                '<button type="button" class="tb-btn chip-btn sp-primary" data-mk-open-id="thing:' + esc(it.id) + '">Load Files</button>' +
                '<a class="tb-btn chip-btn cat-ext-link" href="' + esc(it.url) + '" target="_blank" rel="noopener">Open ↗</a>' +
              '</div>' +
            '</div>';
          }).join('');
          resultsEl.querySelectorAll('.vz-thumb-pic img').forEach((img) => {
            img.addEventListener('error', () => {
              img.classList.add('hidden');
              const fb = img.parentElement.querySelector('.vz-thumb-fallback');
              if (fb) fb.classList.remove('hidden');
            });
          });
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
        resultsEl.className = 'cat-file-list';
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
          <div class="cat-drop-sub">Native reader for SketchUp 2017–2027 .skp files, including groups, components, materials, and tags (inches auto-converted to mm), plus .dae exports</div>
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
            <li>Groups and components come in as Parts with Subparts. Face colours become part colours, and SketchUp tags become layers.</li>
            <li>If a file cannot be read, save it from SketchUp as SketchUp 2017, or export COLLADA (.dae), OBJ, or 3MF and import that instead.</li>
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
