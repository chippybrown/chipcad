// ChipCAD CC-99 / CC-167: Sample Projects library with category tabs and a GitHub-backed on-demand catalog.
// File > Sample Projects... shows category tabs (Cabinetry & Woodwork, Mechanical & CNC Milling,
// Architecture & Site). Core samples ship with the install (bundled); larger / newer samples live in the
// GitHub repo (samples-library/) and download on first open, then stay in the browser Cache API so later
// opens are instant. The installer therefore stays lean while the library can keep growing.
// Each sample was built through the ChipCAD UI and saved as a normal project file, so opening one
// restores Parts/Subparts, catalog hardware, Drawing Sheets, Scenes, dimensions, labels, Interact
// motion and History exactly as saved.
(function () {
  'use strict';

  const CACHE_NAME = 'chipcad-samples-v1';
  const CATALOG_URL = '/samples/catalog.json';
  const GH_RAW = 'https://raw.githubusercontent.com/chippybrown/chipcad/main/';

  // Built-in fallback catalog (mirrors web/samples/catalog.json) so the gallery still works if
  // catalog.json is missing or fails to load.
  const FALLBACK_CATALOG = {"categories":[{"id":"cabinetry","label":"Cabinetry & Woodwork"},{"id":"mechanical","label":"Mechanical & CNC Milling"},{"id":"architecture","label":"Architecture & Site"}],"roadmap":[{"id":"electronics","label":"Electronics / PCB","note":"Coming Soon"}],"samples":[{"id":"base-cabinet","category":"cabinetry","title":"Base Cabinet (2-Drawer, 2-Door)","badge":"Woodworking & CNC Joinery","summary":"Inset face-frame base cabinet: 1x2 red-cherry face frame 1/4 in proud of a birch plywood box, recessed toe kick, flush inset 5-piece raised-panel doors & drawer fronts (3/32 in reveal), adjustable shelf with cherry edge banding & shelf pins, 90° inset Euro cup hinges, parametric resizing, Interact door swing and drawer pull-out.","file":"base-cabinet-2drawer-2door.chipcad.json.gz","thumb":"base-cabinet-2drawer-2door.png","bundled":true,"githubUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/base-cabinet-2drawer-2door.chipcad.json.gz","githubThumbUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/base-cabinet-2drawer-2door.png"},{"id":"upper-cabinet","category":"cabinetry","title":"Upper Cabinet (30×36×12)","badge":"Face-Frame Inset Cabinetry","summary":"Wall cabinet with a 1×2 red-cherry face frame 1/4\" proud of the birch plywood box, flush inset 5-piece raised-panel doors, 1/2\" back with hanging nailers, 2 adjustable shelves with cherry edge banding on shelf pins in 32 mm hole columns, 90° inset Euro cup hinges, Interact door swing & parametric resizing.","file":"upper-cabinet-30x36x12.chipcad.json.gz","thumb":"upper-cabinet-30x36x12.png","bundled":true,"githubUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/upper-cabinet-30x36x12.chipcad.json.gz","githubThumbUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/upper-cabinet-30x36x12.png"},{"id":"woodwork-joinery","category":"cabinetry","title":"Woodwork Joinery Showcase","badge":"Woodwork Joinery Guide","summary":"How-to gallery of 5 joinery corners: dado & rabbet, hidden-dogbone corner, 5-finger box joint, interlocking 5-pin dovetail (tails and pins both cut, CNC 14°) & cope-and-stick raised panel, with 0.010 in glue gaps, exploded dovetail, and a slide-apart Interact joint.","file":"woodwork-joinery-showcase.chipcad.json.gz","thumb":"woodwork-joinery-showcase.png","bundled":true,"githubUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/woodwork-joinery-showcase.chipcad.json.gz","githubThumbUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/woodwork-joinery-showcase.png"},{"id":"oscillating-air-engine","category":"mechanical","title":"Oscillating Air Engine (\"Wobbler\")","badge":"Moving Mechanism","summary":"Classic billet oscillating-cylinder steam/air engine: turned flywheel & crankshaft, pivoting cylinder with port face, connecting rod and base plate, with Interact crank rotation.","file":"oscillating-air-engine.chipcad.json.gz","thumb":"oscillating-air-engine.png","bundled":true,"githubUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/oscillating-air-engine.chipcad.json.gz","githubThumbUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/oscillating-air-engine.png"},{"id":"cnc-milling-vise","category":"mechanical","title":"CNC Precision Milling Vise","badge":"Workholding","summary":"Precision machinist vise milled from billet: fixed & moving jaws, hardened jaw plates, lead screw and handle, with Interact jaw travel.","file":"cnc-milling-vise.chipcad.json.gz","thumb":"cnc-milling-vise.png","bundled":true,"githubUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/cnc-milling-vise.chipcad.json.gz","githubThumbUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/cnc-milling-vise.png"},{"id":"billet-gearbox","category":"mechanical","title":"Open-Frame Billet Gearbox","badge":"Gears & Bearings","summary":"Open-frame billet gearbox with meshing spur gears on bearing-supported shafts, side plates, standoffs and fasteners, with Interact gear rotation.","file":"billet-gearbox.chipcad.json.gz","thumb":"billet-gearbox.png","bundled":true,"githubUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/billet-gearbox.chipcad.json.gz","githubThumbUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/billet-gearbox.png"},{"id":"cross-slide-table","category":"mechanical","title":"2-Axis Compound Cross-Slide Table","badge":"Linear Motion","summary":"Two-axis compound slide table with dovetail ways, lead screws, handwheels and dials, with Interact X/Y slide travel.","file":"cross-slide-table.chipcad.json.gz","thumb":"cross-slide-table.png","bundled":true,"githubUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/cross-slide-table.chipcad.json.gz","githubThumbUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/cross-slide-table.png"},{"id":"billet-housing","category":"mechanical","title":"CNC Billet Aluminum Machined Housing","badge":"Milling & Solid Modeling","summary":"Shelled pocket, mounting bosses, bolt holes, face-click fillets & chamfers, scrubbable Push/Pull History, McMaster-Carr socket head cap screws & dowel pins.","file":"billet-aluminum-housing.chipcad.json.gz","thumb":"billet-aluminum-housing.png","bundled":true,"githubUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/billet-aluminum-housing.chipcad.json.gz","githubThumbUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/billet-aluminum-housing.png"},{"id":"shaft-drive","category":"mechanical","title":"Turned & Milled Shaft-and-Bearing Drive","badge":"Mechanical Subparts","summary":"Revolved stepped shaft & collars in pillow-block brackets, nested Subparts with Interact rotation, McMaster-Carr ball bearings, retaining rings & fasteners.","file":"shaft-bearing-drive.chipcad.json.gz","thumb":"shaft-bearing-drive.png","bundled":true,"githubUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/shaft-bearing-drive.chipcad.json.gz","githubThumbUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/shaft-bearing-drive.png"},{"id":"polypipe-manifold","category":"mechanical","title":"PolyPipe Manifold","badge":"Tubular Sweep Modeling","summary":"A gallery of 8 PolyPipe examples inspired by Eldon's PolyPipeX demos: hollow manifold, twisted ribbon, helical coil, twisted hex column, square & round U-bends, S-bend, wire bundles, and O-ring groove / part-edge details. PolyPipe by Eldon Brown, WA0UWH.","file":"polypipe-manifold.chipcad.json.gz","thumb":"polypipe-manifold.png","bundled":true,"credit":"PolyPipe by Eldon Brown, WA0UWH","githubUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/polypipe-manifold.chipcad.json.gz","githubThumbUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/polypipe-manifold.png"},{"id":"pavers-v1","category":"architecture","title":"Pavers v1 (0.1.43)","badge":"Acceptance run with full history","summary":"Mouse-and-keyboard paver layout with full Scene History.","file":"pavers-v1-0.1.43.chipcad","thumb":"pavers-v1-0.1.43.png","bundled":true,"githubUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/pavers-v1-0.1.43.chipcad","githubThumbUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/pavers-v1-0.1.43.png"},{"id":"cabinet-base-plan-v1","category":"cabinetry","title":"Cabinet base plan v1 (0.1.43)","badge":"Acceptance run with full history","summary":"Mouse-and-keyboard cabinet base plan with full Scene History.","file":"cabinet-base-plan-v1-0.1.43.chipcad","thumb":"cabinet-base-plan-v1-0.1.43.png","bundled":true,"githubUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/cabinet-base-plan-v1-0.1.43.chipcad","githubThumbUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/cabinet-base-plan-v1-0.1.43.png"},{"id":"streetscape-campus","category":"architecture","title":"Streetscape & Shop Studio","badge":"Buildings & Landscaping","summary":"SketchUp-style site scene: shop studio building exterior, sidewalks, street, street lamps, trees and landscaping — showing ChipCAD at full campus scale.","file":"streetscape-campus.chipcad.json.gz","thumb":"streetscape-campus.png","bundled":true,"githubUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/streetscape-campus.chipcad.json.gz","githubThumbUrl":"https://raw.githubusercontent.com/chippybrown/chipcad/main/web/samples/streetscape-campus.png"}]};
  let catalog = normalizeCatalog(FALLBACK_CATALOG);
  let catalogPromise = null;
  const localProbe = new Map();   // file -> Promise<boolean>
  const thumbState = new Map();   // sample id -> resolved <img src>

  function normalizeCatalog(c) {
    const cats = Array.isArray(c && c.categories) && c.categories.length ? c.categories : FALLBACK_CATALOG.categories;
    const samples = (Array.isArray(c && c.samples) ? c.samples : FALLBACK_CATALOG.samples)
      .filter((s) => s && s.id && s.file)
      .map((s) => {
        const o = Object.assign({}, s);
        o.category = o.category || cats[0].id;
        o.bundled = !!o.bundled;
        if (!o.githubUrl) o.githubUrl = GH_RAW + (o.bundled ? 'web/samples/' : 'samples-library/') + o.file;
        if (!o.githubThumbUrl && o.thumb) o.githubThumbUrl = GH_RAW + (o.bundled ? 'web/samples/' : 'samples-library/') + o.thumb;
        return o;
      });
    return { categories: cats, roadmap: Array.isArray(c && c.roadmap) ? c.roadmap : [], samples };
  }

  function loadCatalog() {
    if (catalogPromise) return catalogPromise;
    catalogPromise = fetch(CATALOG_URL, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((c) => { if (c && Array.isArray(c.samples) && c.samples.length) catalog = normalizeCatalog(c); return catalog; })
      .catch(() => catalog);
    return catalogPromise;
  }

  function countWord(n) {
    const words = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
    return words[n] || String(n);
  }

  // CC-151: compact 3-wide showcase. Thumbnails are tightly framed 16:10 presenter-mode renders.
  const LAYOUT_CSS = `
.cc99-backdrop { align-items: center !important; padding: 12px 0 !important; }
.cc99-modal { width: min(1180px, calc(100vw - 32px)) !important; max-height: calc(100vh - 24px) !important; display: flex !important; flex-direction: column !important; overflow: hidden !important; }
.cc99-head { flex: 0 0 auto !important; padding: 10px 16px 8px !important; }
.cc99-sub { font-size: 12px !important; }
.cc99-grid { flex: 1 1 auto !important; min-height: 0 !important; display: grid !important; grid-template-columns: repeat(3, minmax(0, 1fr)) !important; gap: 12px !important; padding: 12px 14px 14px !important; overflow-x: hidden !important; overflow-y: auto !important; grid-auto-rows: max-content !important; align-content: start !important; align-items: start !important; }
@media (max-width: 760px) { .cc99-grid { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; overflow-y: auto !important; } }
/* CC-167: tabs with 7+ cards (Mechanical) use 3 rows; shrink thumbnails so every card fits without scrolling. */
.cc99-grid.cc167-dense { gap: 9px !important; padding: 9px 14px 10px !important; }
.cc99-grid.cc167-dense .cc99-thumb { max-height: clamp(70px, 14.5vh, 140px) !important; }
.cc99-grid.cc167-dense .cc99-card-body { padding: 6px 10px 8px !important; }
.cc99-grid.cc167-dense .cc99-card-sum { -webkit-line-clamp: 2; }
.cc99-card { flex-shrink: 0 !important; min-height: 0 !important; height: auto !important; border-radius: 9px !important; }
.cc99-thumb { position: relative !important; flex: 0 0 auto !important; width: 100% !important; height: auto !important; min-height: 0 !important; aspect-ratio: 16 / 10 !important; max-height: clamp(120px, 25vh, 240px) !important; background: #f1f5f9 !important; }
.cc99-thumb img { width: 100% !important; height: 100% !important; object-fit: contain !important; object-position: center !important; }
.cc99-card-body { flex: 0 0 auto !important; gap: 4px !important; padding: 8px 12px 10px !important; }
.cc99-card-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
.cc99-badge { font-size: 10px !important; padding: 2px 7px !important; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.cc99-card-title { margin: 1px 0 0 !important; font-size: 14px !important; line-height: 1.25 !important; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cc99-card-sum { margin: 0 !important; font-size: 11.5px !important; line-height: 1.35 !important; display: -webkit-box !important; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden !important; min-height: calc(2 * 1.35 * 11.5px); }
.cc99-card-top .cc99-open { flex: 0 0 auto; padding: 3px 10px !important; font-size: 12px !important; line-height: 1.3 !important; }
.cc99-status { flex: 0 0 auto !important; display: flex; align-items: center; gap: 8px; }
.cc99-status.hidden { display: none !important; }
`;

  // CC-167: category tabs, source pills, loading spinner (scoped; injected here so style.css is untouched).
  const TABS_CSS = `
#cc99-samples-modal .cc167-tabs { flex: 0 0 auto; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 8px 14px 2px; border-bottom: 1px solid var(--border, #d1d5db); min-width: 0; }
#cc99-samples-modal .cc167-tab { appearance: none; border: 1px solid transparent; border-bottom: none; background: transparent; color: inherit; font: inherit; font-size: 12.5px; font-weight: 600; padding: 6px 12px 7px; border-radius: 8px 8px 0 0; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; opacity: .72; white-space: nowrap; position: relative; top: 1px; }
#cc99-samples-modal .cc167-tab:hover { opacity: 1; background: color-mix(in srgb, var(--accent, #2563eb) 8%, transparent); }
#cc99-samples-modal .cc167-tab[aria-selected="true"] { opacity: 1; color: var(--accent, #2563eb); background: var(--panel, #fff); border-color: var(--border, #d1d5db); box-shadow: inset 0 2px 0 var(--accent, #2563eb); }
#cc99-samples-modal .cc167-tab:focus-visible { outline: 2px solid var(--accent, #2563eb); outline-offset: -2px; }
#cc99-samples-modal .cc167-count { font-size: 10px; font-weight: 700; padding: 0 6px; border-radius: 999px; background: color-mix(in srgb, currentColor 12%, transparent); line-height: 16px; }
#cc99-samples-modal .cc167-soon { margin-left: auto; font-size: 10.5px; padding: 2px 9px; border-radius: 999px; border: 1px dashed var(--border, #cbd5e1); opacity: .6; white-space: nowrap; cursor: default; }
#cc99-samples-modal .cc167-src { position: absolute; top: 6px; right: 6px; z-index: 1; font-size: 9.5px; font-weight: 700; letter-spacing: .03em; text-transform: uppercase; padding: 1px 7px; border-radius: 999px; line-height: 15px; background: rgba(255,255,255,.92); border: 1px solid rgba(15,23,42,.14); color: #334155; box-shadow: 0 1px 3px rgba(0,0,0,.12); }
#cc99-samples-modal .cc167-src[data-src="included"] { color: #166534; border-color: rgba(22,101,52,.3); background: rgba(240,253,244,.94); }
#cc99-samples-modal .cc167-src[data-src="cached"] { color: #1e40af; border-color: rgba(30,64,175,.3); background: rgba(239,246,255,.94); }
#cc99-samples-modal .cc167-src[data-src="github"] { color: #334155; }
#cc99-samples-modal .cc167-empty { grid-column: 1 / -1; padding: 30px 10px; text-align: center; opacity: .7; font-size: 12.5px; }
#cc99-samples-modal .cc99-card.cc99-loading .cc99-thumb::after { content: ''; position: absolute; inset: 0; background: rgba(255,255,255,.55); }
#cc99-samples-modal .cc167-spin { width: 13px; height: 13px; border-radius: 50%; border: 2px solid color-mix(in srgb, var(--accent, #2563eb) 25%, transparent); border-top-color: var(--accent, #2563eb); animation: cc167-rot .8s linear infinite; flex: 0 0 auto; }
#cc99-samples-modal .cc167-spin.hidden { display: none; }
@keyframes cc167-rot { to { transform: rotate(360deg); } }
`;

  function installCss() {
    if (!document.getElementById('cc151-samples-layout')) {
      const st = document.createElement('style');
      st.id = 'cc151-samples-layout';
      st.textContent = LAYOUT_CSS;
      document.head.appendChild(st);
    }
    if (!document.getElementById('cc-samples-tabs-style')) {
      const st = document.createElement('style');
      st.id = 'cc-samples-tabs-style';
      st.textContent = TABS_CSS;
      document.head.appendChild(st);
    }
  }
  installCss();

  let modal = null;
  let loadingId = null;
  let activeCat = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function toast(msg, err) { try { window.ChipCAD?.showToast?.(msg, !!err); } catch (_) {} }

  function close(force) {
    if (loadingId && !force) return;
    if (modal) { modal.remove(); modal = null; }
    document.removeEventListener('keydown', onKey, true);
  }
  function onKey(e) {
    if (!modal) return;
    if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
    if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && e.target && e.target.classList && e.target.classList.contains('cc167-tab')) {
      const tabs = [...modal.querySelectorAll('.cc167-tab')];
      const i = tabs.indexOf(e.target);
      const n = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      if (n) { e.preventDefault(); n.focus(); selectTab(n.dataset.cat); }
    }
  }

  // ---------- availability probes ----------
  function probeLocal(file) {
    if (!localProbe.has(file)) {
      localProbe.set(file, fetch('/samples/' + encodeURIComponent(file).replace(/%2F/g, '/'), { cache: 'no-store' })
        .then((r) => r.ok)
        .catch(() => false));
    }
    return localProbe.get(file);
  }

  function friendlyLoadError(title, status, detail) {
    const name = title ? ('“' + title + '”') : 'this sample';
    const raw = String(detail || '').trim();
    if (raw) {
      if (/not a valid ChipCAD project/i.test(raw) || /Invalid JSON/i.test(raw)) {
        return 'Could not open ' + name + '. The sample file is not a valid ChipCAD project.';
      }
      if (/missing from this ChipCAD install/i.test(raw) || /could not find the Sample Projects folder/i.test(raw)) {
        return 'Could not open ' + name + '. ' + raw;
      }
      if (/no sample named/i.test(raw)) {
        return 'Could not open ' + name + '. That sample is not in the catalog.';
      }
      return 'Could not open ' + name + '. ' + raw;
    }
    if (status === 404) return 'Could not open ' + name + '. The sample file was not found.';
    if (status === 400) return 'Could not open ' + name + '. ChipCAD could not read this sample project.';
    return 'Could not open ' + name + '. ChipCAD could not load this sample project.';
  }

  async function cacheMatch(url) {
    try {
      if (!('caches' in window)) return null;
      const c = await caches.open(CACHE_NAME);
      const hit = await c.match(url);
      return hit || null;
    } catch (_) { return null; }
  }
  async function cachePut(url, res) {
    try {
      if (!('caches' in window)) return;
      const c = await caches.open(CACHE_NAME);
      await c.put(url, res);
    } catch (_) {}
  }

  async function sourceOf(s) {
    if (s.bundled || (await probeLocal(s.file))) return 'included';
    if (await cacheMatch(s.githubUrl)) return 'cached';
    return 'github';
  }

  const SRC_LABEL = { included: 'Included', cached: 'Cached', github: 'GitHub' };
  const SRC_TITLE = {
    included: 'Included with ChipCAD — opens instantly',
    cached: 'Downloaded from GitHub earlier and cached on this computer — opens instantly',
    github: 'Downloads from the ChipCAD GitHub sample library the first time you open it',
  };

  async function refreshPills() {
    if (!modal) return;
    const cards = [...modal.querySelectorAll('.cc99-card')];
    for (const card of cards) {
      const s = catalog.samples.find((x) => x.id === card.dataset.sample);
      const pill = card.querySelector('.cc167-src');
      if (!s || !pill) continue;
      const src = await sourceOf(s);
      pill.dataset.src = src;
      pill.textContent = SRC_LABEL[src];
      pill.title = SRC_TITLE[src];
    }
  }

  // ---------- thumbnails: local -> GitHub -> category placeholder (never a broken image) ----------
  function placeholderSvg(s) {
    const cat = (catalog.categories.find((c) => c.id === s.category) || {}).label || '';
    const icon = s.category === 'architecture'
      ? '<path d="M30 78V40l20-14 20 14v38M42 78V58h16v20M78 78V52h26v26M104 60l8 6M20 84h110" /><circle cx="118" cy="40" r="12"/><path d="M118 52v32"/>'
      : s.category === 'mechanical'
        ? '<circle cx="75" cy="52" r="20"/><circle cx="75" cy="52" r="7"/><path d="M75 24v10M75 70v10M47 52h10M93 52h10M55 32l7 7M88 65l7 7M55 72l7-7M88 39l7-7"/>'
        : '<rect x="40" y="24" width="70" height="60" rx="2"/><path d="M40 50h70M75 24v26M75 50v34M48 37h6M96 37h6M68 66h4M80 66h4"/>';
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 150 94" width="480" height="300">' +
      '<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f8fafc"/><stop offset="1" stop-color="#e2e8f0"/></linearGradient></defs>' +
      '<rect width="150" height="94" fill="url(#g)"/>' +
      '<g fill="none" stroke="#64748b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" transform="translate(0,-6)">' + icon + '</g>' +
      '<text x="75" y="89" font-family="Segoe UI, Arial, sans-serif" font-size="7" fill="#64748b" text-anchor="middle">' + esc(cat) + '</text></svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  function thumbSources(s) {
    const list = [];
    if (s.thumb) list.push('/samples/' + encodeURIComponent(s.thumb));
    if (s.githubThumbUrl) list.push(s.githubThumbUrl);
    list.push(placeholderSvg(s));
    return list;
  }

  function wireThumb(img, s) {
    const srcs = thumbSources(s);
    let i = thumbState.has(s.id) ? Math.max(0, srcs.indexOf(thumbState.get(s.id))) : 0;
    const advance = () => {
      i += 1;
      if (i >= srcs.length) { img.onerror = null; return; }
      img.src = srcs[i];
    };
    img.onerror = advance;
    img.onload = () => {
      if (img.naturalWidth === 0) { advance(); return; }
      thumbState.set(s.id, img.getAttribute('src'));
    };
    img.src = srcs[i];
    if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) advance();
  }

  // ---------- rendering ----------
  function cardHtml(s) {
    return '<article class="cc99-card" data-sample="' + esc(s.id) + '">' +
      '<div class="cc99-thumb"><img alt="' + esc(s.title) + ' preview" draggable="false" />' +
      '<span class="cc167-src" data-src="' + (s.bundled ? 'included' : 'github') + '">' + (s.bundled ? 'Included' : 'GitHub') + '</span></div>' +
      '<div class="cc99-card-body">' +
        '<div class="cc99-card-top"><span class="cc99-badge">' + esc(s.badge || '') + '</span>' +
        '<button type="button" class="tb-btn chip-btn sp-primary cc99-open" data-sample-open="' + esc(s.id) + '">Open Sample</button></div>' +
        '<h3 class="cc99-card-title" title="' + esc(s.title) + '">' + esc(s.title) + '</h3>' +
        '<p class="cc99-card-sum" title="' + esc(s.summary || '') + '">' + esc(s.summary || '') + '</p>' +
      '</div>' +
    '</article>';
  }

  function tabsHtml() {
    return catalog.categories.map((c) => {
      const n = catalog.samples.filter((s) => s.category === c.id).length;
      return '<button type="button" class="cc167-tab" role="tab" data-cat="' + esc(c.id) + '" aria-selected="false">' +
        esc(c.label) + '<span class="cc167-count">' + n + '</span></button>';
    }).join('') + catalog.roadmap.map((r) =>
      '<span class="cc167-soon" aria-disabled="true" title="Planned for a future release">' + esc(r.label) + ' — ' + esc(r.note || 'Coming Soon') + '</span>').join('');
  }

  function selectTab(catId) {
    if (!modal) return;
    if (!catalog.categories.some((c) => c.id === catId)) catId = catalog.categories[0].id;
    activeCat = catId;
    modal.querySelectorAll('.cc167-tab').forEach((t) => {
      const on = t.dataset.cat === catId;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
    });
    const grid = modal.querySelector('.cc99-grid');
    const items = catalog.samples.filter((s) => s.category === catId);
    grid.dataset.cat = catId;
    grid.classList.toggle('cc167-dense', items.length > 6);
    grid.innerHTML = items.length ? items.map(cardHtml).join('') : '<div class="cc167-empty">More samples for this category are on the way.</div>';
    grid.querySelectorAll('.cc99-card').forEach((card) => {
      const s = catalog.samples.find((x) => x.id === card.dataset.sample);
      if (s) wireThumb(card.querySelector('img'), s);
    });
    grid.scrollTop = 0;
    refreshPills();
  }

  async function open() {
    close();
    const back = document.createElement('div');
    back.className = 'cc-modal-backdrop cc99-backdrop';
    back.id = 'cc99-samples-modal';
    back.innerHTML =
      '<div class="cc-modal cc99-modal" role="dialog" aria-modal="true" aria-label="Sample Projects">' +
        '<div class="cc-modal-head cc99-head">' +
          '<div><div class="cc-modal-title">Sample Projects</div>' +
          '<div class="cc99-sub" id="cc167-sub">Showcase models by category. Each opens in its own project tab, so your current work stays untouched. <b>Included</b> samples ship with ChipCAD; <b>GitHub</b> samples download once and are then cached.</div></div>' +
          '<button type="button" class="cc-modal-x" id="cc99-close" title="Close (Esc)" aria-label="Close">\u2715</button>' +
        '</div>' +
        '<div class="cc167-tabs" role="tablist" aria-label="Sample categories"></div>' +
        '<div class="cc99-grid" role="tabpanel"></div>' +
        '<div class="cc99-status hidden" id="cc99-status" role="status"><span class="cc167-spin hidden" id="cc167-spin"></span><span id="cc167-status-text"></span></div>' +
      '</div>';
    document.body.appendChild(back);
    modal = back;
    back.querySelector('#cc99-close').onclick = close;
    back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
    back.addEventListener('click', (e) => {
      const tab = e.target.closest('.cc167-tab');
      if (tab) { selectTab(tab.dataset.cat); return; }
      const btn = e.target.closest('[data-sample-open]');
      const card = e.target.closest('.cc99-card');
      const id = btn ? btn.dataset.sampleOpen : (card && !e.target.closest('button') ? card.dataset.sample : null);
      if (id) openSample(id);
    });
    document.addEventListener('keydown', onKey, true);
    await loadCatalog();
    if (modal !== back) return;
    back.querySelector('.cc167-tabs').innerHTML = tabsHtml();
    selectTab(activeCat && catalog.categories.some((c) => c.id === activeCat) ? activeCat : catalog.categories[0].id);
    setTimeout(() => back.querySelector('.cc167-tab[aria-selected="true"]')?.focus(), 30);
  }

  function setStatus(msg, isErr, spin) {
    const el = modal && modal.querySelector('#cc99-status');
    if (!el) return;
    el.querySelector('#cc167-status-text').textContent = msg || '';
    el.querySelector('#cc167-spin').classList.toggle('hidden', !spin);
    el.classList.toggle('hidden', !msg);
    el.classList.toggle('error', !!isErr);
  }

  function setLoadingUi(id, label) {
    if (!modal) return;
    modal.querySelectorAll('.cc99-open').forEach((b) => {
      const isTarget = id && b.dataset.sampleOpen === id;
      b.disabled = !!id;
      b.textContent = isTarget ? (label || 'Loading\u2026') : 'Open Sample';
    });
    modal.querySelectorAll('.cc99-card').forEach((c) => {
      c.classList.toggle('cc99-loading', !!id && c.dataset.sample === id);
      c.style.pointerEvents = id ? 'none' : '';
    });
    modal.querySelectorAll('.cc167-tab').forEach((t) => { t.disabled = !!id; });
    const xBtn = modal.querySelector('#cc99-close');
    if (xBtn) xBtn.disabled = !!id;
  }

  async function decodeProject(buf, file) {
    const bytes = new Uint8Array(buf);
    const isGz = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
    let txt;
    if (isGz) txt = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
    else txt = new TextDecoder().decode(bytes);
    let proj;
    try { proj = JSON.parse(txt); } catch (_) { throw new Error('This sample file is not a ChipCAD project.'); }
    if (!proj || !Array.isArray(proj.parts)) throw new Error('This sample file is not a ChipCAD project.');
    return proj;
  }

  // Returns { buf, source } or throws a friendly Error.
  async function fetchSampleBytes(s) {
    // 1) Ask the local ChipCAD server for decompressed project JSON. This avoids
    // gzip/content-type problems and works even when the browser would mishandle .gz.
    try {
      const api = await fetch('/api/samples/project?id=' + encodeURIComponent(s.id), { cache: 'no-store' });
      if (api.ok) return { buf: await api.arrayBuffer(), source: 'local' };
    } catch (_) {}
    // 2) bundled or present on local disk -> instant
    if (s.bundled || (await probeLocal(s.file))) {
      try {
        const res = await fetch('/samples/' + encodeURIComponent(s.file), { cache: 'no-store' });
        if (res.ok) return { buf: await res.arrayBuffer(), source: 'local' };
      } catch (_) {}
      localProbe.set(s.file, Promise.resolve(false));
    }
    // 2) previously downloaded -> Cache API
    const hit = await cacheMatch(s.githubUrl);
    if (hit) {
      try { return { buf: await hit.arrayBuffer(), source: 'cached' }; } catch (_) {}
    }
    // 3) GitHub on-demand
    setLoadingUi(s.id, 'Downloading\u2026');
    setStatus('Downloading from GitHub\u2026 ' + s.title, false, true);
    let res;
    try {
      res = await fetch(s.githubUrl, { cache: 'no-store' });
    } catch (_) {
      throw new Error('\u201c' + s.title + '\u201d could not be downloaded from GitHub. Check your internet connection and try again.');
    }
    if (!res.ok) {
      throw new Error('\u201c' + s.title + '\u201d isn\u2019t available yet \u2014 it hasn\u2019t been published to the GitHub sample library. Please check back soon.');
    }
    const buf = await res.arrayBuffer();
    const b = new Uint8Array(buf);
    if (!(b.length > 2 && ((b[0] === 0x1f && b[1] === 0x8b) || b[0] === 0x7b))) {
      throw new Error('\u201c' + s.title + '\u201d isn\u2019t available yet \u2014 it hasn\u2019t been published to the GitHub sample library. Please check back soon.');
    }
    await cachePut(s.githubUrl, new Response(buf.slice(0), { headers: { 'Content-Type': 'application/octet-stream' } }));
    return { buf, source: 'github' };
  }

  async function openSample(id) {
    if (loadingId) return false;
    await loadCatalog();
    const s = catalog.samples.find((x) => x.id === id);
    if (!s) return false;
    loadingId = id;
    setLoadingUi(id);
    setStatus('Loading ' + s.title + '\u2026');
    try {
      const got = await fetchSampleBytes(s);
      setStatus('Loading ' + s.title + '\u2026 (building 3D geometry)', false, got.source === 'github');
      const proj = await decodeProject(got.buf, s.file);
      window.ChipCADTabs?.markNextLoadAsOpen?.(s.title);
      const r = await fetch('/api/project/load', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(proj) });
      if (!r.ok) {
        let detail = '';
        try {
          const errBody = await r.json();
          if (errBody && errBody.error) detail = String(errBody.error);
        } catch (_) {}
        throw new Error(friendlyLoadError(s.title, r.status, detail));
      }
      try { await window.ChipCADHistoryOps?.recordOp?.('sample', { sample_id: s.id, title: s.title, file: s.file }, { label: 'Sample ' + s.title }); } catch (_) {}
      const st = await r.json();
      loadingId = null;
      close(true);
      if (!window.ChipCADTabs && window.ChipCAD?.applyState) window.ChipCAD.applyState(st);
      setTimeout(() => {
        try { if (window.ChipCAD?.homeView) window.ChipCAD.homeView(); else window.ChipCAD?.smartFitView?.(); } catch (_) {}
        const n = (window.ChipCAD?.getState?.()?.parts || []).length;
        toast('Opened sample: ' + s.title + ' (' + n + ' parts)' + (got.source === 'github' ? ' \u2014 downloaded from GitHub and cached' : got.source === 'cached' ? ' \u2014 from cache' : ''));
      }, 150);
      return true;
    } catch (e) {
      loadingId = null;
      setLoadingUi(null);
      const msg = String((e && e.message) || e);
      setStatus(msg, true);
      toast(msg, true);
      refreshPills();
      return false;
    }
  }

  function installMenuItem() {
    const menu = document.getElementById('file-dropdown');
    if (!menu || document.getElementById('fm-samples')) return;
    const btn = document.createElement('button');
    btn.className = 'dd-item fm-item';
    btn.id = 'fm-samples';
    btn.setAttribute('role', 'menuitem');
    btn.dataset.fileAction = 'samples';
    btn.title = 'Open a showcase sample project';
    btn.innerHTML = '<span>Sample Projects\u2026</span>';
    const openItem = menu.querySelector('[data-file-action="open"]');
    if (openItem && openItem.nextSibling) menu.insertBefore(btn, openItem.nextSibling);
    else menu.appendChild(btn);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      menu.classList.add('hidden');
      document.getElementById('btn-file-menu')?.setAttribute('aria-expanded', 'false');
      open();
    });
  }

  window.ChipCADSamples = {
    open, close, openSample, selectTab,
    list: () => catalog.samples.map((s) => ({ ...s })),
    categories: () => catalog.categories.map((c) => ({ ...c })),
    reloadCatalog: () => { catalogPromise = null; localProbe.clear(); return loadCatalog(); },
  };

  loadCatalog();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installMenuItem);
  else installMenuItem();
})();
