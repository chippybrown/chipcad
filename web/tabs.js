// ChipCAD v0.1.30 — CC-84: Multi-Project Document Tabs.
// A compact Fusion/Chrome-style project tab strip under the top menu bar.
// Each tab keeps its own full project (parts, steps, scene_meta), camera, filename,
// client-side sketches/guides/dims. Switching snapshots the outgoing tab through the
// existing /api/project/save and restores the incoming tab through /api/project/load,
// so no backend change is needed. Pure web/.
(function () {
  'use strict';
  const H = () => window.ChipCADDocHost;
  const LS_META = 'chipcad.projectTabs.v1';
  const IDB_NAME = 'chipcad-tabs';
  const IDB_STORE = 'projects';
  const origFetch = window.fetch.bind(window);

  let tabs = [];          // { id, name, file, project, camera, client, dirty, untouched, edits, savedSig }
  let activeId = null;
  let seq = 1;
  let untitledSeq = 1;
  let busy = Promise.resolve();
  let internal = 0;       // >0 while tabs.js itself talks to the backend
  let pendingLocalOpen = null; // filename chosen via "Choose from computer…"
  let bar = null;

  const active = () => tabs.find((t) => t.id === activeId) || null;

  function lock(fn) {
    const run = busy.then(fn, fn);
    return run;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function stemOf(filename) {
    return String(filename || '').replace(/\.chipcad\.json$/i, '').replace(/\.json$/i, '');
  }
  function toast(msg, err) {
    try { window.ChipCAD && window.ChipCAD.showToast(msg, !!err); } catch (_) {}
  }
  function nextUntitled() {
    const used = new Set(tabs.map((t) => t.name));
    let n = 1;
    while (used.has('Untitled ' + n)) n++;
    untitledSeq = n + 1;
    return 'Untitled ' + n;
  }

  // ---------------- IndexedDB (project snapshots survive refresh) ----------------
  function idb() {
    return new Promise((resolve) => {
      try {
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => { req.result.createObjectStore(IDB_STORE); };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (_) { resolve(null); }
    });
  }
  async function idbPut(key, val) {
    const db = await idb();
    if (!db) return;
    return new Promise((res) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(val, key);
        tx.oncomplete = () => res();
        tx.onerror = () => res();
      } catch (_) { res(); }
    });
  }
  async function idbGet(key) {
    const db = await idb();
    if (!db) return null;
    return new Promise((res) => {
      try {
        const rq = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(key);
        rq.onsuccess = () => res(rq.result || null);
        rq.onerror = () => res(null);
      } catch (_) { res(null); }
    });
  }
  async function idbDel(key) {
    const db = await idb();
    if (!db) return;
    return new Promise((res) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(key);
        tx.oncomplete = () => res();
        tx.onerror = () => res();
      } catch (_) { res(); }
    });
  }

  // ---------------- Backend helpers ----------------
  async function getProject() {
    const r = await origFetch('/api/project/save', { cache: 'no-store' });
    return r.json();
  }
  async function getState() {
    const r = await origFetch('/api/state', { cache: 'no-store' });
    return r.json();
  }
  async function loadProject(proj) {
    internal++;
    try {
      const r = await origFetch('/api/project/load', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(proj),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || ('Error ' + r.status));
      return data.state ? data.state : data;
    } finally { internal--; }
  }
  async function setCurrentFile(filename) {
    internal++;
    try {
      await origFetch('/api/projects/current', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename: filename || null }),
      });
    } catch (_) {} finally { internal--; }
  }
  async function backendCurrentFile() {
    try {
      const r = await origFetch('/api/projects/current', { cache: 'no-store' });
      if (!r.ok) return undefined;
      const d = await r.json();
      return d.current_file || null;
    } catch (_) { return undefined; }
  }

  function sigOf(proj) {
    try { return JSON.stringify(proj); } catch (_) { return ''; }
  }
  function partCount(proj) {
    return proj && Array.isArray(proj.parts) ? proj.parts.length : 0;
  }

  // ---------------- Snapshot / restore ----------------
  async function snapshotActive() {
    const t = active();
    if (!t) return;
    const host = H();
    try { t.project = await getProject(); } catch (_) {}
    if (host) {
      t.camera = host.getCamera();
      if (t.client) { /* previous client state already restored into scene? no: scene holds current */ }
      t.client = host.takeClientState();
    }
    const cf = await backendCurrentFile();
    if (cf !== undefined) t.file = cf;
    if (t.project && t.project.name && !/^untitled/i.test(t.project.name) && !t.file && !t.renamed) {
      // project got a real name some other way
    }
    await persistTab(t);
  }

  async function showTab(t, opts = {}) {
    const host = H();
    if (host) host.prepareForSwitch();
    if (host) host.clearHierarchyCache();
    let st = null;
    if (t.project) {
      try { st = await loadProject(t.project); } catch (e) { toast('Could not switch project: ' + e.message, true); }
    }
    if (!st) st = await getState();
    await setCurrentFile(t.file || null);
    activeId = t.id;
    if (host) {
      host.putClientState(t.client || null);
      host.applyState(st);
      // applyState may re-hydrate dims from scene_meta; client dims kept by reference win if present.
      if (t.client && Array.isArray(t.client.dims) && t.client.dims.length) {
        host.putClientState(t.client);
      }
      if (opts.fit) host.fitView();
      else host.setCamera(t.camera || null);
    }
    t.edits = 0;
    render();
    persistMeta();
  }

  async function switchTo(id) {
    if (id === activeId) return;
    const t = tabs.find((x) => x.id === id);
    if (!t) return;
    return lock(async () => {
      if (id === activeId) return;
      await snapshotActive();
      await showTab(t);
    });
  }

  function makeTab(props) {
    const t = Object.assign({
      id: 'tab_' + Date.now().toString(36) + '_' + (seq++),
      name: 'Untitled ' + (untitledSeq++),
      file: null,
      project: null,
      camera: null,
      client: null,
      dirty: false,
      untouched: true,
      edits: 0,
      savedSig: null,
    }, props || {});
    return t;
  }

  async function blankProject() {
    return { name: 'Untitled', parts: [], next_id: 1, scene_meta: null };
  }

  async function newTab() {
    return lock(async () => {
      await snapshotActive();
      const t = makeTab({ name: nextUntitled(), project: await blankProject() });
      tabs.push(t);
      await showTab(t);
      toast('New project tab: ' + t.name);
      return t;
    });
  }

  function isBlankReusable(t) {
    return t && !t.file && t.untouched && partCount(t.project) === 0 && (!t.client || !(t.client.sketches || []).length);
  }

  // Called after the backend already loaded an opened project (Open from folder / computer).
  async function openedInBackend(filename, displayName) {
    const cur = active();
    const host = H();
    // The backend now holds the opened project; the scene may still carry the previous tab's client sketches.
    const leftover = host ? host.takeClientState() : null;
    let openedProj = null;
    try { openedProj = await getProject(); } catch (_) {}
    const existing = filename ? tabs.find((t) => t !== cur && t.file === filename) : null;
    if (existing) {
      // Already open in another tab: go back there (keep its unsaved edits), restore cur? cur currently holds opened project.
      // Put cur back to what it was before opening.
      const before = cur._beforeOpen;
      if (before) { cur.project = before.project; cur.client = before.client || leftover; cur.camera = before.camera; }
      delete cur._beforeOpen;
      await showTab(existing);
      toast(stemOf(filename) + ' is already open');
      return;
    }
    const before = cur._beforeOpen;
    delete cur._beforeOpen;
    const reusable = before && !before.file && before.untouched && partCount(before.project) === 0;
    const nm = filename ? stemOf(filename) : (displayName || nextUntitled());
    if (reusable || !before) {
      cur.file = filename || null;
      cur.name = nm;
      cur.project = openedProj;
      cur.dirty = false;
      cur.untouched = false;
      cur.savedSig = sigOf(openedProj);
      cur.client = null;
      cur.camera = null;
      await showTab(cur, { fit: true });
    } else {
      // restore outgoing tab's stored state, put opened project in a new tab
      cur.project = before.project;
      cur.client = before.client || leftover;
      cur.camera = before.camera;
      const t = makeTab({ name: nm, file: filename || null, project: openedProj, untouched: false, savedSig: sigOf(openedProj) });
      tabs.push(t);
      await showTab(t, { fit: true });
    }
  }

  async function rememberBeforeOpen() {
    const cur = active();
    if (!cur) return;
    const host = H();
    try {
      cur._beforeOpen = { project: await getProject(), camera: host ? host.getCamera() : null, client: cur.client, file: cur.file, untouched: cur.untouched };
      // client sketches currently live in the scene; keep a shallow copy of arrays
      if (host) {
        const c = host.takeClientState();
        cur._beforeOpen.client = c;
        host.putClientState(c);
      }
      cur._beforeOpen.file = cur.file;
      cur._beforeOpen.untouched = cur.untouched;
    } catch (_) {}
  }

  // ---------------- Close / rename ----------------
  function askClose(t) {
    return new Promise((resolve) => {
      const back = document.createElement('div');
      back.className = 'cc-modal-backdrop';
      back.innerHTML = '<div class="cc-modal cc-save-modal" role="dialog" aria-modal="true">' +
        '<div class="cc-modal-head"><span class="cc-modal-title">Save changes to ' + esc(t.name) + '?</span></div>' +
        '<div class="cc-modal-dir">This project has unsaved changes.</div>' +
        '<div class="cc-modal-foot"><span class="cc-foot-spacer"></span>' +
        '<button type="button" class="tb-btn chip-btn" data-act="cancel">Cancel</button>' +
        '<button type="button" class="tb-btn chip-btn" data-act="discard">Don\'t Save</button>' +
        '<button type="button" class="tb-btn chip-btn sp-primary" data-act="save">Save</button>' +
        '</div></div>';
      document.body.appendChild(back);
      const done = (v) => { back.remove(); resolve(v); };
      back.querySelector('[data-act="cancel"]').onclick = () => done('cancel');
      back.querySelector('[data-act="discard"]').onclick = () => done('discard');
      back.querySelector('[data-act="save"]').onclick = () => done('save');
      back.addEventListener('pointerdown', (e) => { if (e.target === back) done('cancel'); });
    });
  }

  async function closeTab(id) {
    const t = tabs.find((x) => x.id === id);
    if (!t) return;
    if (t.id !== activeId) await switchTo(t.id);
    if (t.dirty) {
      const ans = await askClose(t);
      if (ans === 'cancel') return;
      if (ans === 'save') {
        if (window.ChipCADFiles) await window.ChipCADFiles.saveProject(false);
        await new Promise((r) => setTimeout(r, 50));
        if (t.dirty && !t.file) return; // save cancelled
      }
    }
    return lock(async () => {
      const idx = tabs.indexOf(t);
      if (idx < 0) return;
      tabs.splice(idx, 1);
      idbDel(t.id);
      if (!tabs.length) {
        const nt = makeTab({ name: 'Untitled 1', project: await blankProject() });
        tabs.push(nt);
        await showTab(nt);
        return;
      }
      if (activeId === t.id) {
        const next = tabs[Math.min(idx, tabs.length - 1)];
        await showTab(next);
      } else {
        render();
        persistMeta();
      }
    });
  }

  function askRename(initial) {
    return new Promise((resolve) => {
      const back = document.createElement('div');
      back.className = 'cc-modal-backdrop';
      back.innerHTML = '<div class="cc-modal cc-save-modal" role="dialog" aria-modal="true">' +
        '<div class="cc-modal-head"><span class="cc-modal-title">Rename Project</span><button type="button" class="cc-modal-x" title="Close (Esc)">✕</button></div>' +
        '<label class="cc-field-label" for="cc-tab-rename">Project name</label>' +
        '<div class="cc-name-row"><input id="cc-tab-rename" class="sp-path-input" type="text" spellcheck="false" autocomplete="off" value="' + esc(initial) + '" /></div>' +
        '<div class="cc-modal-dir">Renames this tab. Use <b>File → Save</b> to write it to the Projects Folder under this name.</div>' +
        '<div class="cc-modal-foot"><span class="cc-foot-spacer"></span>' +
        '<button type="button" class="tb-btn chip-btn" data-act="cancel">Cancel</button>' +
        '<button type="button" class="tb-btn chip-btn sp-primary" data-act="ok">Rename</button>' +
        '</div></div>';
      document.body.appendChild(back);
      const inp = back.querySelector('#cc-tab-rename');
      const done = (v) => { back.remove(); resolve(v); };
      back.querySelector('.cc-modal-x').onclick = () => done(null);
      back.querySelector('[data-act="cancel"]').onclick = () => done(null);
      back.querySelector('[data-act="ok"]').onclick = () => done(inp.value.trim() || null);
      inp.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') done(inp.value.trim() || null);
        if (e.key === 'Escape') done(null);
      });
      setTimeout(() => { inp.focus(); inp.select(); }, 20);
    });
  }

  async function renameTab(id) {
    const t = tabs.find((x) => x.id === id);
    if (!t) return;
    if (t.id !== activeId) await switchTo(t.id);
    const nm = await askRename(t.name);
    if (!nm || nm === t.name) return;
    return lock(async () => {
      const proj = await getProject();
      proj.name = nm;
      const st = await loadProject(proj);
      t.project = proj;
      t.name = nm;
      t.renamed = true;
      t.dirty = true;
      t.untouched = false;
      if (H()) H().applyState(st);
      render();
      persistTab(t);
    });
  }

  // ---------------- Persistence ----------------
  function persistMeta() {
    try {
      localStorage.setItem(LS_META, JSON.stringify({
        activeId,
        tabs: tabs.map((t) => ({ id: t.id, name: t.name, file: t.file, dirty: !!t.dirty, untouched: !!t.untouched, camera: t.camera || null, savedSig: t.savedSig || null, renamed: !!t.renamed })),
      }));
    } catch (_) {}
  }
  async function persistTab(t) {
    persistMeta();
    if (t && t.project) await idbPut(t.id, t.project);
  }
  let persistTimer = null;
  function schedulePersist() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      const t = active();
      if (!t) return;
      getProject().then((p) => { t.project = p; persistTab(t); }).catch(() => {});
    }, 800);
  }

  // ---------------- Render ----------------
  function render() {
    if (!bar) return;
    const list = bar.querySelector('.pt-list');
    list.innerHTML = tabs.map((t) => {
      const isA = t.id === activeId;
      const tip = (t.file ? t.file : 'Not saved yet') + (t.dirty ? ' — unsaved changes' : '');
      return '<div class="pt-tab' + (isA ? ' active' : '') + '" role="tab" aria-selected="' + isA + '" data-tab-id="' + esc(t.id) + '" title="' + esc(t.name) + ' · ' + esc(tip) + '">' +
        '<span class="pt-name">' + esc(t.name) + '</span>' +
        (t.dirty ? '<span class="pt-dirty" title="Unsaved changes">•</span>' : '') +
        '<button type="button" class="pt-close" data-close-id="' + esc(t.id) + '" title="Close ' + esc(t.name) + '" aria-label="Close">×</button>' +
        '</div>';
    }).join('');
    const a = active();
    if (a) {
      document.title = a.name + ' — ChipCAD';
      const el = list.querySelector('.pt-tab.active');
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function buildBar() {
    const header = document.querySelector('header.toolbar');
    if (!header) return null;
    bar = document.createElement('div');
    bar.id = 'project-tabs';
    bar.className = 'project-tabs';
    bar.setAttribute('role', 'tablist');
    bar.innerHTML = '<div class="pt-list"></div><button type="button" class="pt-add" id="btn-project-tab-add" title="New project tab">+</button>';
    header.insertAdjacentElement('afterend', bar);
    bar.addEventListener('click', (e) => {
      const c = e.target.closest('[data-close-id]');
      if (c) { e.stopPropagation(); closeTab(c.dataset.closeId); return; }
      if (e.target.closest('.pt-add')) { newTab(); return; }
      const tb = e.target.closest('.pt-tab');
      if (tb) switchTo(tb.dataset.tabId);
    });
    bar.addEventListener('dblclick', (e) => {
      const tb = e.target.closest('.pt-tab');
      if (tb && !e.target.closest('.pt-close')) { e.preventDefault(); renameTab(tb.dataset.tabId); }
    });
    bar.addEventListener('auxclick', (e) => {
      const tb = e.target.closest('.pt-tab');
      if (tb && e.button === 1) { e.preventDefault(); closeTab(tb.dataset.tabId); }
    });
    bar.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { bar.querySelector('.pt-list').scrollLeft += e.deltaY; }
    }, { passive: true });
    return bar;
  }

  // ---------------- Fetch interception ----------------
  function urlOf(input) {
    try { return typeof input === 'string' ? input : (input && input.url) || ''; } catch (_) { return ''; }
  }
  function pathOf(u) {
    try { return new URL(u, location.href).pathname; } catch (_) { return String(u).split('?')[0]; }
  }
  function methodOf(input, init) {
    return String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
  }
  function isMutation(method, p) {
    if (!p.startsWith('/api/')) return false;
    if (method === 'GET' || method === 'HEAD') return false;
    if (/_preview$|\/history_preview$/.test(p)) return false;
    if (/^\/api\/(settings|projects\/current|params\/eval|measure\/)/.test(p)) return false;
    if (p === '/api/undo' || p === '/api/redo') return false;
    if (p === '/api/projects/open' || p === '/api/projects/new' || p === '/api/projects/save') return false;
    return true;
  }

  window.fetch = async function (input, init) {
    const p = pathOf(urlOf(input));
    const m = methodOf(input, init);
    if (internal > 0 || !p.startsWith('/api/')) return origFetch(input, init);

    // Undo isolation: never let Undo jump back into another tab's project.
    if (m === 'POST' && p === '/api/undo') {
      const t = active();
      if (t && tabs.length >= 1 && (t.edits || 0) <= 0 && t.undoIsolated) {
        const st = await getState();
        st.can_undo = false;
        return new Response(JSON.stringify(st), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      const res = await origFetch(input, init);
      if (res.ok && t) t.edits = Math.max(0, (t.edits || 0) - 1);
      if (res.ok && t) { t.dirty = true; t.untouched = false; render(); schedulePersist(); }
      return res;
    }
    if (m === 'POST' && p === '/api/redo') {
      const res = await origFetch(input, init);
      const t = active();
      if (res.ok && t) { t.edits = (t.edits || 0) + 1; t.dirty = true; render(); schedulePersist(); }
      return res;
    }

    // File → Open… from the Projects Folder
    if (m === 'POST' && p === '/api/projects/open') {
      let filename = null;
      try { filename = JSON.parse(init && init.body ? init.body : '{}').filename; } catch (_) {}
      const existing = filename ? tabs.find((t) => t.file === filename) : null;
      if (existing) {
        // Already open: just switch (keep unsaved edits in that tab). Close the picker.
        document.querySelectorAll('.cc-modal-backdrop').forEach((mm) => mm.remove());
        if (existing.id !== activeId) await switchTo(existing.id);
        toast(stemOf(filename) + ' is already open');
        const st = await getState();
        return new Response(JSON.stringify({ ok: true, filename, state: st }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      await rememberBeforeOpen();
      const res = await origFetch(input, init);
      if (res.ok) {
        await lock(() => openedInBackend(filename));
      } else {
        const cur = active(); if (cur) delete cur._beforeOpen;
      }
      return res;
    }

    // "Choose from computer…" project JSON
    if (m === 'POST' && p === '/api/project/load' && pendingLocalOpen) {
      const filename = pendingLocalOpen;
      pendingLocalOpen = null;
      await rememberBeforeOpen();
      const res = await origFetch(input, init);
      if (res.ok) await lock(() => openedInBackend(/\.json$/i.test(filename) ? filename : null, stemOf(filename)));
      else { const cur = active(); if (cur) delete cur._beforeOpen; }
      return res;
    }

    // File → New Project: open a fresh tab instead of clearing the current project.
    if (m === 'POST' && p === '/api/projects/new') {
      const cur = active();
      if (isBlankReusable(cur)) {
        const res = await origFetch(input, init);
        return res;
      }
      await lock(async () => {
        await snapshotActive();
        const t = makeTab({ name: nextUntitled(), project: await blankProject() });
        tabs.push(t);
        await showTab(t);
      });
      const st = await getState();
      return new Response(JSON.stringify(st), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    const res = await origFetch(input, init);

    if (res.ok && m === 'POST' && p === '/api/projects/save') {
      try {
        const d = await res.clone().json();
        const t = active();
        if (t && d.filename) {
          t.file = d.filename;
          t.name = stemOf(d.filename);
          t.dirty = false;
          t.untouched = false;
          t.project = await getProject();
          t.savedSig = sigOf(t.project);
          render();
          persistTab(t);
        }
      } catch (_) {}
      return res;
    }
    if (res.ok && m === 'POST' && p === '/api/projects/current') {
      try {
        const body = JSON.parse(init && init.body ? init.body : '{}');
        const t = active();
        if (t) {
          t.file = body.filename || null;
          if (t.file) t.name = stemOf(t.file);
          render();
          persistMeta();
        }
      } catch (_) {}
      return res;
    }

    if (res.ok && isMutation(m, p)) {
      const t = active();
      if (t) {
        t.edits = (t.edits || 0) + 1;
        t.dirty = true;
        t.untouched = false;
        render();
        schedulePersist();
      }
    }
    return res;
  };

  // Track local file opens (Choose from computer…)
  const fl = document.getElementById('file-load-proj');
  if (fl) {
    fl.addEventListener('change', () => {
      const f = fl.files && fl.files[0];
      if (f) pendingLocalOpen = f.name;
    }, true);
  }

  // ---------------- Startup / restore ----------------
  async function startup() {
    buildBar();
    // wait for the app's initial state
    for (let i = 0; i < 50 && !(window.ChipCAD && window.ChipCAD.getState && window.ChipCAD.getState()); i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    const serverProj = await getProject().catch(() => null);
    const serverFile = await backendCurrentFile();
    let meta = null;
    try { meta = JSON.parse(localStorage.getItem(LS_META) || 'null'); } catch (_) {}
    let restored = false;
    if (meta && Array.isArray(meta.tabs) && meta.tabs.length) {
      const list = [];
      for (const m of meta.tabs) {
        const proj = await idbGet(m.id);
        if (!proj) continue;
        list.push(makeTab({ id: m.id, name: m.name, file: m.file || null, dirty: !!m.dirty, untouched: !!m.untouched, camera: m.camera || null, savedSig: m.savedSig || null, renamed: !!m.renamed, project: proj }));
      }
      if (list.length) {
        tabs = list;
        let act = tabs.find((t) => t.id === meta.activeId) || tabs[0];
        activeId = act.id;
        // The backend kept the active project across a page refresh: trust it for the active tab.
        // If the backend restarted empty while the saved tab had content, restore the saved tab.
        const serverEmpty = partCount(serverProj) === 0 && (!serverProj || /^untitled/i.test(serverProj.name || 'Untitled')) && !serverFile;
        if (serverEmpty && partCount(act.project) > 0) {
          act.undoIsolated = true;
          await showTab(act);
        } else {
          act.project = serverProj;
          if (serverFile !== undefined) act.file = serverFile;
          if (act.file && !act.renamed) act.name = stemOf(act.file);
          if (H() && act.camera) H().setCamera(act.camera);
          render();
        }
        persistMeta();
        restored = true;
      }
    }
    if (!restored) {
      const nm = serverFile ? stemOf(serverFile) : 'Untitled 1';
      const t = makeTab({ name: nm, file: serverFile || null, project: serverProj, untouched: !(partCount(serverProj) > 0) });
      tabs = [t];
    activeId = t.id;
      render();
      persistTab(t);
    }
  }

  window.addEventListener('pagehide', () => {
    const t = active();
    if (t && H()) { t.camera = H().getCamera(); persistMeta(); }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      const t = active();
      if (t && H()) { t.camera = H().getCamera(); }
      if (t) getProject().then((p) => { t.project = p; persistTab(t); }).catch(() => {});
    }
  });

  // Mark undo isolation whenever the backend project is swapped by tab operations.
  const _showTab = showTab;
  showTab = async function (t, opts) {
    tabs.forEach((x) => { if (x !== t) x.undoIsolated = true; });
    if (t.id !== activeId) t.undoIsolated = true;
    return _showTab(t, opts);
  };

  window.ChipCADTabs = {
    list: () => tabs.map((t) => ({ id: t.id, name: t.name, file: t.file, dirty: !!t.dirty, active: t.id === activeId, parts: partCount(t.project) })),
    active: () => { const a = active(); return a ? { id: a.id, name: a.name, file: a.file, dirty: !!a.dirty } : null; },
    switchTo, newTab, closeTab, renameTab,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startup);
  else startup();
})();
