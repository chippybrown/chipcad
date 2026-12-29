// ChipCAD v0.1.30 — CC-84: Multi-Project Document Tabs.
// CC-106: a compact Active Drawing Switcher dropdown in the top bar next to Interact
// (replaces the full-width Fusion/Chrome-style project tab strip row under the top menu bar).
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

  let tabs = [];          // { id, name, file, project, cachedState, projectDirty, camera, client, dirty, untouched, edits, savedSig }
  let activeId = null;
  let seq = 1;
  let untitledSeq = 1;
  let busy = Promise.resolve();
  let pendingLocalOpen = null; // filename chosen via "Choose from computer…"
  let bar = null;
  // CC-159: instant tab-switch cache + coalesced background server sync
  let switchSeq = 0;            // monotonic counter incremented on every active-tab change
  let serverTabId = null;       // id of the tab currently loaded on the backend
  let serverSyncPromise = null; // non-null while background server sync loop is running
  let desiredSync = null;       // latest { seq, tab, project, file } to sync to backend

  const active = () => tabs.find((t) => t.id === activeId) || null;

  function lock(fn) {
    const run = busy.then(fn, fn);
    busy = run.catch(() => {});
    return run;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function stemOf(filename) {
    // CC-131: filename may be a full path when the project was saved outside the Projects Folder.
    const base = String(filename || '').split(/[\\/]/).pop();
    return base.replace(/\.chipcad\.json$/i, '').replace(/\.json$/i, '').replace(/\.chipcad$/i, '');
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
    const r = await origFetch('/api/project/load', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(proj),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || ('Error ' + r.status));
    return data.state ? data.state : data;
  }
  async function setCurrentFile(filename) {
    try {
      await origFetch('/api/projects/current', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename: filename || null }),
      });
    } catch (_) {}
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

  // ---------------- Cache & background server sync (CC-159) ----------------
  function currentClientState() {
    try {
      const st = window.ChipCAD && window.ChipCAD.getState && window.ChipCAD.getState();
      return st && Array.isArray(st.parts) ? st : null;
    } catch (_) { return null; }
  }
  function blankState() {
    return { project_name: 'Untitled', can_undo: false, can_redo: false, parts: [], scene_meta: null };
  }
  async function exitIsolateIfActive() {
    try {
      const cc = window.ChipCAD;
      if (cc && cc.getIsolateState && cc.getIsolateState().active && cc.unisolate) {
        await cc.unisolate();
      }
    } catch (_) {}
  }

  function scheduleServerSync(tab) {
    const mySeq = switchSeq;
    desiredSync = {
      seq: mySeq,
      tab,
      project: tab.project,
      file: tab.file || null,
    };
    if (serverSyncPromise) return serverSyncPromise;

    serverSyncPromise = (async () => {
      try {
        while (desiredSync) {
          const job = desiredSync;
          desiredSync = null;
          // Skip if superseded by a newer tab switch before starting.
          if (job.seq !== switchSeq) continue;
          // Skip if the tab was closed while queued.
          if (!tabs.includes(job.tab)) continue;
          // If backend already holds this tab and no newer switch is queued, just ensure current_file matches.
          if (serverTabId === job.tab.id && !desiredSync) {
            await setCurrentFile(job.file);
            continue;
          }
          try {
            const st = await loadProject(job.project);
            serverTabId = job.tab.id;
            // Never overwrite the UI if a newer switch superseded this load.
            if (job.seq === switchSeq && activeId === job.tab.id && !desiredSync) {
              await setCurrentFile(job.file);
              if (!job.tab.cachedState && st) job.tab.cachedState = st;
            }
          } catch (e) {
            if (job.seq === switchSeq && activeId === job.tab.id) {
              toast('Could not sync project to server: ' + e.message, true);
            }
          }
        }
      } finally {
        serverSyncPromise = null;
      }
    })();

    return serverSyncPromise;
  }

  async function waitForServerSync() {
    while (serverSyncPromise) {
      await serverSyncPromise;
    }
  }

  // ---------------- Snapshot / restore ----------------
  async function snapshotActive(opts = {}) {
    const t = active();
    if (!t) return;
    await exitIsolateIfActive();
    const host = H();
    const curSt = currentClientState();
    if (curSt) t.cachedState = curSt;
    if (host) {
      t.camera = host.getCamera();
      t.client = host.takeClientState();
    }
    // Only fetch project JSON from backend if we don't have one yet or it has unsynced mutations.
    if (opts.forceBackend || !t.project || t.projectDirty) {
      await waitForServerSync();
      try {
        t.project = await getProject();
        t.projectDirty = false;
      } catch (_) {}
      const cf = await backendCurrentFile();
      if (cf !== undefined) t.file = cf;
    }
    // Persist asynchronously so switching tabs never blocks on IndexedDB.
    persistTab(t).catch(() => {});
  }

  async function showTab(t, opts = {}) {
    const mySeq = ++switchSeq;
    const host = H();
    if (host) host.prepareForSwitch();
    if (host) host.clearHierarchyCache();

    let st = opts.state || null;
    let usedCache = false;

    if (!st && !opts.skipLoad && t.cachedState) {
      st = t.cachedState;
      usedCache = true;
    }

    if (!st && !opts.skipLoad && t.project) {
      // Cache miss (e.g. tab restored from IndexedDB before first visit): load from backend.
      await waitForServerSync();
      if (mySeq !== switchSeq) return;
      try {
        st = await loadProject(t.project);
        serverTabId = t.id;
      } catch (e) {
        toast('Could not switch project: ' + e.message, true);
      }
    }

    if (!st) {
      await waitForServerSync();
      if (mySeq !== switchSeq) return;
      st = await getState();
      serverTabId = t.id;
    }

    if (mySeq !== switchSeq) return;

    t.cachedState = st;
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

    if (usedCache && t.project) {
      // Sync backend in the background so rapid switching stays instant.
      scheduleServerSync(t);
    } else if (!usedCache) {
      serverTabId = t.id;
      setCurrentFile(t.file || null).catch(() => {});
    }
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
      cachedState: null,
      projectDirty: false,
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
      const t = makeTab({ name: nextUntitled(), project: await blankProject(), cachedState: blankState(), projectDirty: false });
      tabs.push(t);
      await showTab(t);
      toast('New project tab: ' + t.name);
      return t;
    });
  }

  function isBlankReusable(t) {
    return t && !t.file && t.untouched && partCount(t.project) === 0 && (!t.client || !(t.client.sketches || []).length);
  }

  // Called after the backend already loaded an opened project (Open from folder / computer / sample).
  async function openedInBackend(filename, displayName, loadedState) {
    const cur = active();
    const host = H();
    // The backend now holds the opened project; the scene may still carry the previous tab's client sketches.
    const leftover = host ? host.takeClientState() : null;
    let openedProj = null;
    try { openedProj = await getProject(); } catch (_) {}
    const existing = filename ? tabs.find((t) => t !== cur && t.file === filename) : null;
    if (existing) {
      // Already open in another tab: go back there (keep its unsaved edits), restore cur.
      const before = cur && cur._beforeOpen;
      if (cur && before) {
        cur.project = before.project;
        cur.cachedState = before.cachedState || cur.cachedState;
        cur.projectDirty = false;
        cur.client = before.client || leftover;
        cur.camera = before.camera;
      }
      if (cur) delete cur._beforeOpen;
      // Backend currently holds the re-opened file; mark serverTabId null so sync ensures existing tab loads.
      serverTabId = null;
      await showTab(existing);
      toast(stemOf(filename) + ' is already open');
      return;
    }
    const before = cur && cur._beforeOpen;
    if (cur) delete cur._beforeOpen;
    const reusable = cur && before && !before.file && before.untouched && partCount(before.project) === 0;
    const nm = filename ? stemOf(filename) : (displayName || nextUntitled());
    if (cur && (reusable || !before)) {
      cur.file = filename || null;
      cur.name = nm;
      cur.project = openedProj;
      cur.cachedState = loadedState || null;
      cur.projectDirty = false;
      cur.dirty = false;
      cur.untouched = false;
      cur.savedSig = sigOf(openedProj);
      cur.client = null;
      cur.camera = null;
      serverTabId = cur.id;
      await showTab(cur, { fit: true, skipLoad: true, state: loadedState || null });
      await persistTab(cur);
    } else {
      // restore outgoing tab's stored state, put opened project in a new tab
      if (cur && before) {
        cur.project = before.project;
        cur.cachedState = before.cachedState || cur.cachedState;
        cur.projectDirty = false;
        cur.client = before.client || leftover;
        cur.camera = before.camera;
        await persistTab(cur);
      }
      const t = makeTab({
        name: nm,
        file: filename || null,
        project: openedProj,
        cachedState: loadedState || null,
        projectDirty: false,
        untouched: false,
        savedSig: sigOf(openedProj),
      });
      tabs.push(t);
      serverTabId = t.id;
      await showTab(t, { fit: true, skipLoad: true, state: loadedState || null });
      await persistTab(t);
    }
  }

  async function rememberBeforeOpen() {
    const cur = active();
    if (!cur) return;
    await exitIsolateIfActive();
    const host = H();
    try {
      const proj = (!cur.project || cur.projectDirty) ? await getProject() : cur.project;
      cur._beforeOpen = {
        project: proj,
        cachedState: currentClientState() || cur.cachedState,
        camera: host ? host.getCamera() : null,
        client: cur.client,
        file: cur.file,
        untouched: cur.untouched,
      };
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
      const wasActive = (activeId === t.id);
      if (wasActive) {
        await exitIsolateIfActive();
      }
      // Immediately clear cached tessellated state so closed tabs never leak memory.
      t.cachedState = null;
      t.client = null;
      t.project = null;
      tabs.splice(idx, 1);
      idbDel(t.id);
      if (!tabs.length) {
        const nt = makeTab({ name: 'Untitled 1', project: await blankProject(), cachedState: blankState(), projectDirty: false });
        tabs.push(nt);
        await showTab(nt);
        return;
      }
      if (wasActive) {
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
      await waitForServerSync();
      const proj = await getProject();
      proj.name = nm;
      const st = await loadProject(proj);
      serverTabId = t.id;
      t.project = proj;
      t.cachedState = st;
      t.projectDirty = false;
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
      if (!t || serverSyncPromise) return;
      // Background /api/project/save serializes every imported STEP copy and can
      // hold the server lock for a long time, blocking Push/Pull commits.
      const st = currentClientState();
      const heavyImport = !!(st && Array.isArray(st.parts) && st.parts.length > 4 && st.parts.some(p => p.base && p.base.kind === 'imported_step'));
      if (heavyImport) return;
      getProject().then((p) => {
        if (active() !== t || serverSyncPromise) return;
        t.project = p;
        t.projectDirty = false;
        const curSt = currentClientState();
        if (curSt) t.cachedState = curSt;
        persistTab(t);
      }).catch(() => {});
    }, 800);
  }

  // ---------------- Render ----------------
  // CC-106: compact Active Drawing Switcher in the top bar (replaces the full-width tab strip row).
  let menuOpen = false;
  let menu = null;
  let clickTimer = null;

  function render() {
    if (!bar) return;
    if (!active() && tabs.length) activeId = tabs[0].id;
    const a = active();
    const btn = bar.querySelector('.ps-btn');
    if (a && btn) {
      btn.querySelector('.ps-name').textContent = a.name;
      btn.querySelector('.ps-dirty').classList.toggle('hidden', !a.dirty);
      const cnt = btn.querySelector('.ps-count');
      cnt.textContent = '(' + tabs.length + ')';
      cnt.classList.toggle('hidden', tabs.length < 2);
      const tip = a.name + ' — ' + (a.file ? a.file : 'Not saved yet') + (a.dirty ? ' — unsaved changes' : '') +
        '\n' + tabs.length + (tabs.length === 1 ? ' drawing open' : ' drawings open') + '. Click to switch, close, or start a new project (Ctrl+Tab / Ctrl+Shift+Tab).';
      btn.title = tip;
      btn.setAttribute('aria-label', 'Active drawing: ' + a.name + (a.dirty ? ' (unsaved changes)' : '') + ', ' + tabs.length + ' open');
      document.title = a.name + ' — ChipCAD';
    }
    if (menu) {
      menu.innerHTML = '<div class="ps-head">Open drawings <span class="ps-head-count">' + tabs.length + '</span></div>' +
        '<div class="ps-list" role="menu">' + tabs.map((t) => {
          const isA = t.id === activeId;
          const tip = (t.file ? t.file : 'Not saved yet') + (t.dirty ? ' — unsaved changes' : '');
          return '<div class="ps-item' + (isA ? ' active' : '') + '" role="menuitemradio" aria-checked="' + isA + '" tabindex="0" data-tab-id="' + esc(t.id) + '" title="' + esc(t.name) + ' · ' + esc(tip) + (isA ? '' : ' — click to switch') + '">' +
            '<span class="ps-check" aria-hidden="true">' + (isA ? '✓' : '') + '</span>' +
            '<span class="ps-item-name">' + esc(t.name) + '</span>' +
            (t.dirty ? '<span class="pt-dirty" title="Unsaved changes">•</span>' : '') +
            '<button type="button" class="pt-close ps-close" data-close-id="' + esc(t.id) + '" title="Close ' + esc(t.name) + '" aria-label="Close ' + esc(t.name) + '">×</button>' +
            '</div>';
        }).join('') + '</div>' +
        '<div class="ps-sep"></div>' +
        '<button type="button" class="ps-new" id="btn-project-new" role="menuitem" title="Open a new blank project in its own drawing"><span class="ps-new-plus">+</span> New Project</button>' +
        '<div class="ps-hint">Double-click a name to rename · Ctrl+Tab to switch</div>';
    }
  }

  function positionMenu() {
    if (!menu || !bar) return;
    const r = bar.getBoundingClientRect();
    menu.style.top = Math.round(r.bottom + 6) + 'px';
    let left = Math.round(r.left);
    const w = menu.offsetWidth || 260;
    if (left + w > window.innerWidth - 8) left = Math.max(8, window.innerWidth - 8 - w);
    menu.style.left = left + 'px';
  }
  function openMenu() {
    if (!menu) return;
    render();
    menu.classList.remove('hidden');
    menuOpen = true;
    bar.querySelector('.ps-btn').setAttribute('aria-expanded', 'true');
    bar.classList.add('open');
    positionMenu();
  }
  function closeMenu(focusBtn) {
    if (!menu || !menuOpen) return;
    menu.classList.add('hidden');
    menuOpen = false;
    bar.querySelector('.ps-btn').setAttribute('aria-expanded', 'false');
    bar.classList.remove('open');
    if (focusBtn) bar.querySelector('.ps-btn').focus();
  }

  function buildBar() {
    const header = document.querySelector('header.toolbar');
    if (!header) return null;
    bar = document.createElement('div');
    bar.id = 'project-switcher';
    bar.className = 'project-switcher tb-group';
    bar.innerHTML = '<button type="button" class="ps-btn" id="btn-project-switcher" aria-haspopup="menu" aria-expanded="false">' +
      '<svg class="ps-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>' +
      '<span class="ps-name"></span><span class="ps-dirty hidden" title="Unsaved changes">•</span><span class="ps-count hidden" title="Open drawings"></span>' +
      '<span class="ps-chev" aria-hidden="true">▾</span></button>';
    const interact = document.getElementById('btn-interact');
    const igroup = interact ? interact.closest('.tb-group') : null;
    if (igroup && igroup.parentElement === header) igroup.insertAdjacentElement('afterend', bar);
    else header.appendChild(bar);
    // Menu lives on <body> so no toolbar overflow/stacking rule can clip it.
    menu = document.createElement('div');
    menu.id = 'project-switcher-menu';
    menu.className = 'ps-menu hidden';
    menu.setAttribute('role', 'dialog');
    menu.setAttribute('aria-label', 'Open drawings');
    document.body.appendChild(menu);

    bar.querySelector('.ps-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      if (menuOpen) closeMenu(); else openMenu();
    });
    menu.addEventListener('click', (e) => {
      const c = e.target.closest('[data-close-id]');
      if (c) {
        e.stopPropagation();
        closeMenu();
        Promise.resolve(closeTab(c.dataset.closeId)).then(() => { render(); });
        return;
      }
      if (e.target.closest('.ps-new')) { closeMenu(); newTab(); return; }
      const it = e.target.closest('.ps-item');
      if (it) {
        const id = it.dataset.tabId;
        // Delay so a double-click (rename) can cancel the switch/close.
        clearTimeout(clickTimer);
        if (e.detail > 1) return;
        clickTimer = setTimeout(() => {
          closeMenu();
          if (id !== activeId) switchTo(id);
        }, 230);
      }
    });
    menu.addEventListener('dblclick', (e) => {
      const it = e.target.closest('.ps-item');
      if (it && !e.target.closest('.ps-close')) { e.preventDefault(); clearTimeout(clickTimer); closeMenu(); renameTab(it.dataset.tabId); }
    });
    menu.addEventListener('auxclick', (e) => {
      const it = e.target.closest('.ps-item');
      if (it && e.button === 1) { e.preventDefault(); closeMenu(); closeTab(it.dataset.tabId); }
    });
    menu.addEventListener('keydown', (e) => {
      const it = e.target.closest('.ps-item');
      if (it && (e.key === 'Enter' || e.key === ' ') && e.target === it) {
        e.preventDefault();
        const id = it.dataset.tabId;
        closeMenu(true);
        if (id !== activeId) switchTo(id);
      }
    });
    document.addEventListener('pointerdown', (e) => {
      if (!menuOpen) return;
      if (menu.contains(e.target) || bar.contains(e.target)) return;
      if (e.target.closest && e.target.closest('.cc-modal-backdrop')) return;
      closeMenu();
    }, true);
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && menuOpen && !document.querySelector('.cc-modal-backdrop')) {
        e.preventDefault(); e.stopPropagation(); closeMenu(true); return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === 'Tab' && tabs.length > 1) {
        e.preventDefault(); e.stopPropagation();
        const i = tabs.findIndex((t) => t.id === activeId);
        const n = tabs[e.shiftKey ? (i - 1 + tabs.length) % tabs.length : (i + 1) % tabs.length];
        if (n) switchTo(n.id);
      }
    }, true);
    window.addEventListener('resize', () => { if (menuOpen) positionMenu(); });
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
    if (/^\/api\/(settings|projects\/current|dialog\/|params\/eval|measure\/)/.test(p)) return false;
    if (p === '/api/undo' || p === '/api/redo') return false;
    if (p === '/api/projects/open' || p === '/api/projects/new' || p === '/api/projects/save') return false;
    if (p === '/api/import/sc' || p === '/api/import/step') return false;
    return true;
  }

  function needsServerSync(method, p) {
    if (!p.startsWith('/api/')) return false;
    if (/^\/api\/(settings|dialog\/|projects\/list|projects\/dir|samples)/.test(p)) return false;
    return true;
  }

  window.fetch = async function (input, init) {
    const p = pathOf(urlOf(input));
    const m = methodOf(input, init);
    if (!p.startsWith('/api/')) return origFetch(input, init);

    // CC-159: if a background tab sync is in flight, wait for it before sending any
    // project-scoped API request so mutations/saves/reads never hit the wrong tab on the server.
    if (serverSyncPromise && needsServerSync(m, p)) {
      await waitForServerSync();
    }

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
      if (res.ok && t) { t.dirty = true; t.untouched = false; t.projectDirty = true; render(); schedulePersist(); }
      return res;
    }
    if (m === 'POST' && p === '/api/redo') {
      const res = await origFetch(input, init);
      const t = active();
      if (res.ok && t) { t.edits = (t.edits || 0) + 1; t.dirty = true; t.projectDirty = true; render(); schedulePersist(); }
      return res;
    }

    // File → Open… from the Projects Folder
    if (m === 'POST' && p === '/api/projects/open') {
      let filename = null;
      try { const b = JSON.parse(init && init.body ? init.body : '{}'); filename = b.path || b.filename; } catch (_) {}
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
        let loadedState = null;
        try { const d = await res.clone().json(); loadedState = d && d.state ? d.state : d; } catch (_) {}
        await lock(() => openedInBackend(filename, null, loadedState));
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
      if (res.ok) {
        let loadedState = null;
        try { const d = await res.clone().json(); loadedState = d && d.state ? d.state : d; } catch (_) {}
        await lock(() => openedInBackend(/\.json$/i.test(filename) ? filename : null, stemOf(filename), loadedState));
      }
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
      let cleared = blankState();
      await lock(async () => {
        await snapshotActive();
        const blank = await blankProject();
        // Load the empty project before the next import, so File → New cannot
        // leave the previous parts on the server.
        cleared = await loadProject(blank);
        const t = makeTab({ name: nextUntitled(), project: blank, cachedState: cleared, projectDirty: false });
        tabs.push(t);
        await showTab(t, { state: cleared });
      });
      return new Response(JSON.stringify(cleared && cleared.parts ? cleared : blankState()), { status: 200, headers: { 'Content-Type': 'application/json' } });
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
          t.projectDirty = false;
          t.cachedState = currentClientState() || t.cachedState;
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
        t.projectDirty = true;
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
    if (tabs.length > 0) { render(); return; }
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
          act.cachedState = currentClientState();
          act.projectDirty = false;
          serverTabId = act.id;
          if (H() && act.camera) H().setCamera(act.camera);
          render();
        }
        persistMeta();
        restored = true;
      }
    }
    if (!restored) {
      const nm = serverFile ? stemOf(serverFile) : 'Untitled 1';
      const t = makeTab({
        name: nm,
        file: serverFile || null,
        project: serverProj,
        cachedState: currentClientState(),
        projectDirty: false,
        untouched: !(partCount(serverProj) > 0),
      });
      tabs = [t];
      activeId = t.id;
      serverTabId = t.id;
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
      if (t && !serverSyncPromise) {
        getProject().then((p) => {
          if (active() !== t || serverSyncPromise) return;
          t.project = p;
          t.projectDirty = false;
          persistTab(t);
        }).catch(() => {});
      }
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
    list: () => tabs.map((t) => ({ id: t.id, name: t.name, file: t.file, dirty: !!t.dirty, active: t.id === activeId, parts: partCount(t.project), cached: !!t.cachedState })),
    active: () => { const a = active(); return a ? { id: a.id, name: a.name, file: a.file, dirty: !!a.dirty, cached: !!a.cachedState } : null; },
    switchTo, newTab, closeTab, renameTab,
    waitForServerSync,
    isSyncing: () => !!serverSyncPromise,
    // CC-99: the next POST /api/project/load is treated like File > Open (new tab unless the current one is blank)
    markNextLoadAsOpen: (name) => { pendingLocalOpen = String(name || 'Sample'); },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startup);
  else startup();
})();
