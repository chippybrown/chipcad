// ChipCAD CC-99: Built-in Sample Projects gallery.
// File > Sample Projects... shows the flagship showcase projects bundled under web/samples/.
// Each sample was built through the ChipCAD UI and saved as a normal project file, so opening one
// restores Parts/Subparts, catalog hardware, Drawing Sheets, Scenes, dimensions, labels, Interact
// motion and History exactly as saved.
(function () {
  'use strict';

  const SAMPLES = [
    {
      id: 'base-cabinet',
      title: '2-Drawer, 2-Door Base Cabinet',
      badge: 'Woodworking & CNC Joinery',
      summary: 'Inset face-frame base cabinet: 1x2 red-cherry face frame 1/4 in proud of a birch plywood box, recessed toe kick, flush inset 5-piece raised-panel doors & drawer fronts (3/32 in reveal), adjustable shelf with cherry edge banding & shelf pins, 90° inset Euro cup hinges, parametric resizing, Interact door swing and drawer pull-out.',
      file: 'samples/base-cabinet-2drawer-2door.chipcad.json.gz',
      thumb: 'samples/base-cabinet-2drawer-2door.png',
    },
    {
      id: 'upper-cabinet',
      title: 'Upper Cabinet (30×36×12)',
      badge: 'Face-Frame Inset Cabinetry',
      summary: 'Wall cabinet with a 1×2 red-cherry face frame 1/4" proud of the birch plywood box, flush inset 5-piece raised-panel doors, 1/2" back with hanging nailers, 2 adjustable shelves with cherry edge banding on shelf pins in 32 mm hole columns, 90° inset Euro cup hinges, Interact door swing & parametric resizing.',
      file: 'samples/upper-cabinet-30x36x12.chipcad.json.gz',
      thumb: 'samples/upper-cabinet-30x36x12.png',
    },
    {
      id: 'billet-housing',
      title: 'CNC Billet Aluminum Machined Housing',
      badge: 'Milling & Solid Modeling',
      summary: 'Shelled pocket, mounting bosses, bolt holes, face-click fillets & chamfers, scrubbable Push/Pull History, McMaster-Carr socket head cap screws & dowel pins.',
      file: 'samples/billet-aluminum-housing.chipcad.json.gz',
      thumb: 'samples/billet-aluminum-housing.png',
    },
    {
      id: 'shaft-drive',
      title: 'Turned & Milled Shaft-and-Bearing Drive',
      badge: 'Mechanical Subparts',
      summary: 'Revolved stepped shaft & collars in pillow-block brackets, nested Subparts with Interact rotation, McMaster-Carr ball bearings, retaining rings & fasteners.',
      file: 'samples/shaft-bearing-drive.chipcad.json.gz',
      thumb: 'samples/shaft-bearing-drive.png',
    },
    {
      id: 'polypipe-manifold',
      title: 'PolyPipe Showcase',
      badge: 'Tubular Sweep Modeling',
      summary: "A gallery of 8 PolyPipe examples inspired by Eldon's PolyPipeX demos: hollow manifold, twisted ribbon, helical coil, twisted hex column, square & round U-bends, S-bend, wire bundles, and O-ring groove / part-edge details. PolyPipe by Eldon Brown, WA0UWH.",
      file: 'samples/polypipe-manifold.chipcad.json.gz',
      thumb: 'samples/polypipe-manifold.png',
      credit: 'PolyPipe by Eldon Brown, WA0UWH',
    },
    {
      id: 'woodwork-joinery',
      title: 'CNC Woodwork Joinery Showcase',
      badge: 'WOODWORK JOINERY GUIDE',
      summary: 'How-to gallery of 5 joinery corners: dado & rabbet, hidden-dogbone corner, 5-finger box joint, 5-pin dovetail & cope-and-stick raised panel, with 0.010 in glue gaps, how-to labels, X-Ray, Exploded & Close-Up scenes.',
      file: 'samples/woodwork-joinery-showcase.chipcad.json.gz',
      thumb: 'samples/woodwork-joinery-showcase.png',
    },
  ];

  function countWord(n) {
    const words = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
    return words[n] || String(n);
  }

  // CC-151: compact 3-wide x 2-tall showcase. All cards (up to 6) fit with zero scrolling; thumbnails are
  // tightly framed 16:10 presenter-mode renders.
  const LAYOUT_CSS = `
.cc99-backdrop { align-items: center !important; padding: 12px 0 !important; }
.cc99-modal { width: min(1180px, calc(100vw - 32px)) !important; max-height: calc(100vh - 24px) !important; display: flex !important; flex-direction: column !important; overflow: hidden !important; }
.cc99-head { flex: 0 0 auto !important; padding: 10px 16px 8px !important; }
.cc99-sub { font-size: 12px !important; }
.cc99-grid { flex: 1 1 auto !important; min-height: 0 !important; display: grid !important; grid-template-columns: repeat(3, minmax(0, 1fr)) !important; gap: 12px !important; padding: 12px 14px 14px !important; overflow: hidden !important; grid-auto-rows: max-content !important; align-content: start !important; align-items: start !important; }
@media (max-width: 760px) { .cc99-grid { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; overflow-y: auto !important; } }
.cc99-card { flex-shrink: 0 !important; min-height: 0 !important; height: auto !important; border-radius: 9px !important; }
.cc99-thumb { flex: 0 0 auto !important; width: 100% !important; height: auto !important; min-height: 0 !important; aspect-ratio: 16 / 10 !important; max-height: clamp(120px, 25vh, 240px) !important; background: #f1f5f9 !important; }
.cc99-thumb img { width: 100% !important; height: 100% !important; object-fit: contain !important; object-position: center !important; }
.cc99-card-body { flex: 0 0 auto !important; gap: 4px !important; padding: 8px 12px 10px !important; }
.cc99-card-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
.cc99-badge { font-size: 10px !important; padding: 2px 7px !important; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.cc99-card-title { margin: 1px 0 0 !important; font-size: 14px !important; line-height: 1.25 !important; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cc99-card-sum { margin: 0 !important; font-size: 11.5px !important; line-height: 1.35 !important; display: -webkit-box !important; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden !important; min-height: calc(2 * 1.35 * 11.5px); }
.cc99-card-top .cc99-open { flex: 0 0 auto; padding: 3px 10px !important; font-size: 12px !important; line-height: 1.3 !important; }
.cc99-status { flex: 0 0 auto !important; }
`;
  function installLayoutCss() {
    if (document.getElementById('cc151-samples-layout')) return;
    const st = document.createElement('style');
    st.id = 'cc151-samples-layout';
    st.textContent = LAYOUT_CSS;
    document.head.appendChild(st);
  }
  installLayoutCss();

  let modal = null;
  let loadingId = null;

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
    if (e.key === 'Escape' && modal) { e.stopPropagation(); close(); }
  }

  function cardHtml(s) {
    return '<article class="cc99-card" data-sample="' + esc(s.id) + '">' +
      '<div class="cc99-thumb"><img src="/' + esc(s.thumb) + '?v=2" alt="' + esc(s.title) + ' preview" loading="lazy" draggable="false" /></div>' +
      '<div class="cc99-card-body">' +
        '<div class="cc99-card-top"><span class="cc99-badge">' + esc(s.badge) + '</span>' +
        '<button type="button" class="tb-btn chip-btn sp-primary cc99-open" data-sample-open="' + esc(s.id) + '">Open Sample</button></div>' +
        '<h3 class="cc99-card-title" title="' + esc(s.title) + '">' + esc(s.title) + '</h3>' +
        '<p class="cc99-card-sum" title="' + esc(s.summary) + '">' + esc(s.summary) + '</p>' +
      '</div>' +
    '</article>';
  }

  function open() {
    close();
    const back = document.createElement('div');
    back.className = 'cc-modal-backdrop cc99-backdrop';
    back.id = 'cc99-samples-modal';
    back.innerHTML =
      '<div class="cc-modal cc99-modal" role="dialog" aria-modal="true" aria-label="Sample Projects">' +
        '<div class="cc-modal-head cc99-head">' +
          '<div><div class="cc-modal-title">Sample Projects</div>' +
          '<div class="cc99-sub">' + countWord(SAMPLES.length) + ' flagship showcase models. Each opens in its own project tab, so your current work stays untouched.</div></div>' +
          '<button type="button" class="cc-modal-x" id="cc99-close" title="Close (Esc)" aria-label="Close">\u2715</button>' +
        '</div>' +
        '<div class="cc99-grid">' + SAMPLES.map(cardHtml).join('') + '</div>' +
        '<div class="cc99-status hidden" id="cc99-status" role="status"></div>' +
      '</div>';
    document.body.appendChild(back);
    modal = back;
    back.querySelector('#cc99-close').onclick = close;
    back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
    back.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-sample-open]');
      const card = e.target.closest('.cc99-card');
      const id = btn ? btn.dataset.sampleOpen : (card && !e.target.closest('button') ? card.dataset.sample : null);
      if (id) openSample(id);
    });
    document.addEventListener('keydown', onKey, true);
    setTimeout(() => back.querySelector('.cc99-open')?.focus(), 30);
  }

  function setStatus(msg, isErr) {
    const el = modal && modal.querySelector('#cc99-status');
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('hidden', !msg);
    el.classList.toggle('error', !!isErr);
  }

  function setLoadingUi(id) {
    if (!modal) return;
    modal.querySelectorAll('.cc99-open').forEach((b) => {
      const isTarget = id && b.dataset.sampleOpen === id;
      b.disabled = !!id;
      b.textContent = isTarget ? 'Loading\u2026' : 'Open Sample';
    });
    modal.querySelectorAll('.cc99-card').forEach((c) => {
      c.classList.toggle('cc99-loading', !!id && c.dataset.sample === id);
      c.style.pointerEvents = id ? 'none' : '';
    });
    const xBtn = modal.querySelector('#cc99-close');
    if (xBtn) xBtn.disabled = !!id;
  }

  async function openSample(id) {
    if (loadingId) return false;
    const s = SAMPLES.find((x) => x.id === id);
    if (!s) return false;
    loadingId = id;
    setLoadingUi(id);
    setStatus('Loading ' + s.title + '\u2026 (building 3D geometry)');
    try {
      const res = await fetch('/' + s.file, { cache: 'no-store' });
      if (!res.ok) throw new Error('Sample file not found (' + res.status + ')');
      let proj;
      if (s.file.endsWith('.gz')) {
        const buf = await res.arrayBuffer();
        const txt = await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
        proj = JSON.parse(txt);
      } else {
        proj = await res.json();
      }
      if (!proj || !Array.isArray(proj.parts)) throw new Error('Sample file is not a ChipCAD project');
      window.ChipCADTabs?.markNextLoadAsOpen?.(s.title);
      const r = await fetch('/api/project/load', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(proj) });
      if (!r.ok) throw new Error('Could not load sample (' + r.status + ')');
      const st = await r.json();
      loadingId = null;
      close(true);
      if (!window.ChipCADTabs && window.ChipCAD?.applyState) window.ChipCAD.applyState(st);
      setTimeout(() => {
        try { if (window.ChipCAD?.homeView) window.ChipCAD.homeView(); else window.ChipCAD?.smartFitView?.(); } catch (_) {}
        const n = (window.ChipCAD?.getState?.()?.parts || []).length;
        toast('Opened sample: ' + s.title + ' (' + n + ' parts)');
      }, 150);
      return true;
    } catch (e) {
      loadingId = null;
      setLoadingUi(null);
      setStatus(String(e && e.message || e), true);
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
    btn.title = 'Open a built-in showcase sample project';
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

  window.ChipCADSamples = { open, close, openSample, list: () => SAMPLES.map((s) => ({ ...s })) };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installMenuItem);
  else installMenuItem();
})();
