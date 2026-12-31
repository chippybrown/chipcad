// ==== CC-69: Customizable Hotkeys (Settings > Hotkeys) ====
// Central hotkey registry. The keydown handler in app.js consults this
// dynamically, and toolbar tooltips / shortcut badges / the "?" help modal
// read labels from it so they always reflect the user's chosen keys.

const HK_STORAGE_KEY = 'chipcad_hotkeys_v1';

// [id, name, group, defaultPrimary, aliases(for search)]
const HK_DEFS = [
  ['select', 'Select', 'Select & Edit', 'space', 'pointer arrow'],
  ['eraser', 'Eraser', 'Select & Edit', 'e', 'erase delete remove'],
  ['paint', 'Paint Bucket', 'Select & Edit', 'b', 'color material'],
  ['line', 'Line', 'Draw', 'l', ''],
  ['rect', 'Corner Rectangle', 'Draw', 'r', ''],
  ['center_rect', 'Center Rectangle', 'Draw', '', 'center rectangle'],
  ['rot_rect', 'Rotated Rect', 'Draw', 'shift+r', 'angled rectangle'],
  ['rounded_rect', 'Rounded Rect', 'Draw', '', ''],
  ['circle', 'Center Circle', 'Draw', 'c', ''],
  ['circle_2pt', '2-Point Circle', 'Draw', '', 'diameter circle'],
  ['circle_3pt', '3-Point Circle', 'Draw', '', 'three point circle'],
  ['polygon', 'Polygon', 'Draw', 'shift+c', ''],
  ['arc', 'Arc', 'Draw', 'a', ''],
  ['spline', 'Spline', 'Draw', 'k', 'curve'],
  ['slot', 'Slot', 'Draw', '', ''],
  ['ellipse', 'Ellipse', 'Draw', '', ''],
  ['offset', 'Offset', 'Draw', 'f', ''],
  ['sketch_fillet', 'Corner Fillet / Chamfer', 'Draw', '', ''],
  ['mirror_2d', 'Mirror Profile', 'Draw', '', ''],
  ['sketch_pattern', 'Profile Pattern', 'Draw', '', ''],
  ['construction_toggle', 'Construction Guide', 'Draw', '', 'toggle construction'],
  ['constraints', 'Constraints', 'Draw', '', ''],
  ['project_intersect', 'Project Edge', 'Draw', '', ''],
  ['sketch_heal', 'Heal & Check', 'Draw', '', 'heal check gaps duplicates'],
  ['push_pull', 'Push / Pull', 'Build', 'p', 'extrude extrusion'],
  ['follow_me', 'Follow Me / Sweep', 'Build', 'shift+f', 'sweep'],
  ['revolve', 'Revolve', 'Build', '', ''],
  ['loft', 'Loft', 'Build', '', ''],
  ['text_tool', 'Leader Label', 'Measure', '', 'leader label note callout text'],
  ['text_screen', 'Screen Text', 'Measure', '', 'screen text note'],
  ['text_3d', '3D Text', 'Measure', '', 'extruded solid text'],
  ['fillet', 'Fillet', 'Modify', 'g', 'round edge'],
  ['chamfer', 'Chamfer', 'Modify', 'shift+g', 'bevel'],
  ['shell', 'Shell / Thicken', 'Modify', '', 'hollow'],
  ['hole_wizard', 'Hole Wizard', 'Modify', '', 'hole drill'],
  ['woodwork_joints', 'Woodwork Joints', 'Modify', '', 'dogbone finger'],
  ['boolean_combine', 'Boolean Combine', 'Modify', '', 'union subtract intersect'],
  ['split_body', 'Split Body / Face', 'Modify', '', ''],
  ['rib_emboss', 'Rib / Web / Emboss', 'Modify', '', ''],
  ['draft', 'Draft', 'Modify', '', 'taper'],
  ['thread', 'Thread', 'Modify', '', ''],
  ['direct_face', 'Direct Face Edit', 'Modify', '', ''],
  ['move', 'Move / Copy', 'Transform', 'm', ''],
  ['rotate', 'Rotate', 'Transform', 'q', ''],
  ['scale', 'Scale / Mirror', 'Transform', 's', ''],
  ['mirror_3d', 'Mirror', 'Transform', '', ''],
  ['pattern_3d', 'Pattern', 'Transform', '', 'array'],
  ['align', 'Align', 'Transform', '', ''],
  ['assemblies', 'Parts & Mates', 'Transform', '', ''],
  ['tape', 'Tape Measure', 'Measure & Inspect', 't', 'measure guide'],
  ['dim', 'Dimension', 'Measure & Inspect', 'd', ''],
  ['protractor', 'Protractor', 'Measure & Inspect', '', ''],
  ['construction_geom', 'Construction Geom', 'Measure & Inspect', '', 'plane axis point'],
  ['section', 'Section Plane', 'Measure & Inspect', 'x', 'cross section'],
  ['mass_props', 'Mass & Interference', 'Measure & Inspect', '', ''],
  ['dxf_svg', 'DXF / SVG I/O', 'I/O & Sheets', '', 'import export'],
  ['mesh_slicer', 'Mesh & Slicer', 'I/O & Sheets', '', 'stl 3mf obj'],
  ['parameters', 'Parameters & Configs', 'I/O & Sheets', '', ''],
  ['drawings', 'Shop Drawings', 'I/O & Sheets', '', ''],
  ['part_labels', 'Part Labels', 'I/O & Sheets', '', 'labels print qr'],
  ['view_home', 'Home View', 'View', 'h', 'iso'],
  ['view_fit', 'Fit All in View', 'View', 'shift+z', 'zoom extents'],
];

const HK_ACTIONS = HK_DEFS.map(([id, name, group, def, aliases]) => ({ id, name, group, def, aliases }));
const HK_BY_ID = new Map(HK_ACTIONS.map(a => [a.id, a]));

const HK_PRESETS = {
  chipcad: {
    label: 'ChipCAD Default',
    desc: 'P = Push/Pull, E = Eraser, F = Offset, G = Fillet',
    over: {},
  },
  fusion: {
    label: 'Fusion 360 / Classic CAD',
    desc: 'E = Extrude (Push/Pull), X / Delete = Erase, F = Fillet, O = Offset, H = Hole',
    over: {
      push_pull: ['e'],
      eraser: ['x', 'delete'],
      fillet: ['f'],
      move: ['m'],
      line: ['l'],
      rect: ['r'],
      circle: ['c'],
      offset: ['o'],
      hole_wizard: ['h'],
    },
  },
  sketchup: {
    label: 'SketchUp Style',
    desc: 'Space = Select, P = Push/Pull, E = Erase, O = Offset, T = Tape Measure',
    over: {
      select: ['space'],
      push_pull: ['p'],
      eraser: ['e'],
      rect: ['r'],
      line: ['l'],
      circle: ['c'],
      move: ['m'],
      offset: ['o'],
      tape: ['t'],
    },
  },
};

function hkDefaults() {
  const m = {};
  for (const a of HK_ACTIONS) m[a.id] = a.def ? [a.def] : [];
  return m;
}

function hkPresetMap(presetId) {
  const m = hkDefaults();
  const p = HK_PRESETS[presetId] || HK_PRESETS.chipcad;
  for (const [id, keys] of Object.entries(p.over)) {
    for (const k of keys) {
      for (const other of Object.keys(m)) {
        if (other !== id) m[other] = m[other].filter(x => x !== k);
      }
    }
    m[id] = keys.slice(0, 2);
  }
  return m;
}

const hkState = { preset: 'chipcad', map: hkDefaults() };

function hkSanitize(map) {
  const out = hkDefaults();
  if (!map || typeof map !== 'object') return out;
  const seen = new Set();
  for (const a of HK_ACTIONS) {
    if (!Array.isArray(map[a.id])) continue;
    const keys = [];
    for (const k of map[a.id]) {
      if (typeof k !== 'string' || !k || seen.has(k) || keys.length >= 2) continue;
      keys.push(k); seen.add(k);
    }
    out[a.id] = keys;
  }
  return out;
}

function hkLoad() {
  try {
    const raw = localStorage.getItem(HK_STORAGE_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (data && typeof data === 'object') {
      hkState.preset = ['chipcad', 'fusion', 'sketchup', 'custom'].includes(data.preset) ? data.preset : 'custom';
      hkState.map = hkSanitize(data.map);
    }
  } catch (_) {}
}
hkLoad();

function hkSave() {
  try {
    localStorage.setItem(HK_STORAGE_KEY, JSON.stringify({ version: 1, preset: hkState.preset, map: hkState.map }));
  } catch (_) {}
}

const HK_KEY_NAMES = {
  space: 'Space', delete: 'Del', insert: 'Ins', home: 'Home', end: 'End',
  pageup: 'PgUp', pagedown: 'PgDn',
};
function hkLabel(combo) {
  if (!combo) return '';
  return combo.split('+').map(p => {
    if (p === 'shift') return 'Shift';
    if (HK_KEY_NAMES[p]) return HK_KEY_NAMES[p];
    if (p.length === 1) return p.toUpperCase();
    return p.charAt(0).toUpperCase() + p.slice(1);
  }).join('+');
}

function hkKeysFor(id) {
  return (hkState.map[id] || []).slice();
}
function hkLabelFor(id) {
  return hkKeysFor(id).map(hkLabel).join(' / ');
}
function hkPreset() { return hkState.preset; }

function hkComboFromEvent(e) {
  const raw = e.key;
  if (!raw) return null;
  if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Dead', 'NumLock', 'ScrollLock', 'Fn', 'ContextMenu', 'OS', 'AltGraph'].includes(raw)) return null;
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  let key;
  if (raw === ' ') key = 'space';
  else if (raw.length === 1) key = raw.toLowerCase();
  else key = raw.toLowerCase();
  if (e.shiftKey && /^[a-z0-9]$/.test(key)) key = 'shift+' + key;
  else if (e.shiftKey && (key === 'space' || key === 'delete')) key = 'shift+' + key;
  return key;
}

function hkActionForCombo(combo) {
  if (!combo) return null;
  for (const a of HK_ACTIONS) {
    if ((hkState.map[a.id] || []).includes(combo)) return a.id;
  }
  return null;
}

function hkNotify() {
  window.dispatchEvent(new CustomEvent('chipcad-hotkeys-changed'));
}

function hkApplyPreset(presetId) {
  if (!HK_PRESETS[presetId]) return;
  hkState.preset = presetId;
  hkState.map = hkPresetMap(presetId);
  hkSave(); hkNotify();
}

function hkResetDefaults() { hkApplyPreset('chipcad'); }

// Assign combo to action slot (0 primary, 1 secondary). combo null clears.
// Returns a note describing any conflict resolution.
function hkAssign(actionId, slot, combo) {
  const a = HK_BY_ID.get(actionId);
  if (!a) return '';
  const keys = (hkState.map[actionId] || []).slice();
  const old = keys[slot] || null;
  let note = '';
  if (combo) {
    // If this action already holds combo in its other slot, move it.
    const otherSlot = slot === 0 ? 1 : 0;
    if (keys[otherSlot] === combo) keys[otherSlot] = null;
    const ownerId = hkActionForCombo(combo);
    if (ownerId && ownerId !== actionId) {
      const owner = HK_BY_ID.get(ownerId);
      const ok = hkState.map[ownerId].slice();
      const idx = ok.indexOf(combo);
      if (old && old !== combo) {
        ok[idx] = old; // swap
        note = hkLabel(combo) + ' was used by ' + owner.name + ' — swapped: ' + owner.name + ' is now ' + hkLabel(old) + '.';
      } else {
        ok.splice(idx, 1); // unbind
        note = hkLabel(combo) + ' was used by ' + owner.name + ' — ' + owner.name + ' is now ' + (ok.length ? ok.map(hkLabel).join(' / ') : 'unbound') + '.';
      }
      hkState.map[ownerId] = ok.filter(Boolean);
    }
    if (slot === 1 && !keys[0]) { keys[0] = combo; keys[1] = null; }
    else keys[slot] = combo;
  } else {
    keys[slot] = null;
  }
  hkState.map[actionId] = keys.filter(Boolean).slice(0, 2);
  hkState.preset = 'custom';
  hkSave(); hkNotify();
  return note;
}

// ---------- Live tooltip / badge sync ----------
function hkSyncTitles() {
  const home = hkLabelFor('view_home');
  const fit = hkLabelFor('view_fit');
  const bh = document.getElementById('btn-home');
  if (bh) bh.title = 'Click: Home view' + (home ? ' (' + home + ')' : '') + ' · Hold or right-click: Home options';
  if (window.ChipCAD && typeof window.ChipCAD.syncFitButtonTitle === 'function') {
    window.ChipCAD.syncFitButtonTitle();
  } else {
    const bf = document.getElementById('btn-fit');
    if (bf) bf.title = 'Zoom to Fit All' + (fit ? ' (' + fit + ')' : '');
  }
  renderHelp();
}
window.addEventListener('chipcad-hotkeys-changed', hkSyncTitles);

// ---------- "?" Shortcuts Help modal ----------
let helpEl = null;
function ensureHelp() {
  if (helpEl) return helpEl;
  helpEl = document.createElement('div');
  helpEl.id = 'hk-help-modal';
  helpEl.className = 'hk-help-modal hidden';
  helpEl.innerHTML = '<div class="hk-help-card" role="dialog" aria-label="Keyboard shortcuts">'
    + '<div class="hk-help-head"><span>Keyboard Shortcuts</span><button type="button" class="hk-help-close" title="Close (Esc)">×</button></div>'
    + '<div class="hk-help-sub"></div><div class="hk-help-body"></div>'
    + '<div class="hk-help-foot">Fixed: <kbd>Ctrl+Z</kbd> Undo · <kbd>Ctrl+Y</kbd> Redo · <kbd>Esc</kbd> Cancel / Select · <kbd>?</kbd> This help</div>'
    + '</div>';
  document.body.appendChild(helpEl);
  helpEl.addEventListener('pointerdown', (e) => { if (e.target === helpEl) closeHelp(); });
  helpEl.querySelector('.hk-help-close').onclick = closeHelp;
  return helpEl;
}
function renderHelp() {
  if (!helpEl) return;
  const preset = hkState.preset === 'custom' ? 'Custom' : (HK_PRESETS[hkState.preset]?.label || 'Custom');
  helpEl.querySelector('.hk-help-sub').textContent = 'Keymap: ' + preset + ' — change keys in Settings (gear) → Hotkeys';
  const body = helpEl.querySelector('.hk-help-body');
  body.innerHTML = '';
  const groups = [];
  for (const a of HK_ACTIONS) if (!groups.includes(a.group)) groups.push(a.group);
  for (const g of groups) {
    const items = HK_ACTIONS.filter(a => a.group === g && hkKeysFor(a.id).length);
    if (!items.length) continue;
    const col = document.createElement('div');
    col.className = 'hk-help-group';
    col.innerHTML = '<div class="hk-group-title">' + g + '</div>' + items.map(a =>
      '<div class="hk-help-row" data-action="' + a.id + '"><span>' + a.name + '</span><span class="hk-help-keys">'
      + hkKeysFor(a.id).map(k => '<kbd>' + hkLabel(k) + '</kbd>').join(' ') + '</span></div>').join('');
    body.appendChild(col);
  }
}
function openHelp() { ensureHelp(); renderHelp(); helpEl.classList.remove('hidden'); }
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && isHelpOpen() && !capture) closeHelp();
});
function closeHelp() { if (helpEl) helpEl.classList.add('hidden'); }
function isHelpOpen() { return !!helpEl && !helpEl.classList.contains('hidden'); }

// ---------- Settings > Hotkeys editor ----------
let ui = null;
let capture = null; // { actionId, slot, btn }
let noteTimer = null;

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function showNote(msg, kind) {
  if (!ui) return;
  ui.note.textContent = msg || '';
  ui.note.classList.toggle('hidden', !msg);
  ui.note.classList.toggle('warn', kind === 'warn');
  clearTimeout(noteTimer);
  if (msg) noteTimer = setTimeout(() => ui.note.classList.add('hidden'), 5000);
}

function pillHtml(actionId, slot) {
  const keys = hkKeysFor(actionId);
  const k = keys[slot];
  const capturing = capture && capture.actionId === actionId && capture.slot === slot;
  if (capturing) return '<button type="button" class="hk-pill capturing" data-action="' + actionId + '" data-slot="' + slot + '">Press any key…</button>';
  if (k) return '<button type="button" class="hk-pill" data-action="' + actionId + '" data-slot="' + slot + '" title="Click to change · Backspace clears"><kbd>' + esc(hkLabel(k)) + '</kbd></button>';
  if (slot === 1) {
    if (!keys[0]) return '<span class="hk-pill-spacer"></span>';
    return '<button type="button" class="hk-pill empty alias" data-action="' + actionId + '" data-slot="1" title="Add a second (alias) key">+ alt</button>';
  }
  return '<button type="button" class="hk-pill empty" data-action="' + actionId + '" data-slot="0" title="Click to assign a key">—</button>';
}

function renderList() {
  if (!ui) return;
  const q = (ui.search.value || '').trim().toLowerCase();
  const list = ui.list;
  list.innerHTML = '';
  let shown = 0;
  const groups = [];
  for (const a of HK_ACTIONS) if (!groups.includes(a.group)) groups.push(a.group);
  for (const g of groups) {
    const items = HK_ACTIONS.filter(a => a.group === g && (!q
      || a.name.toLowerCase().includes(q) || a.id.includes(q) || (a.aliases || '').includes(q)
      || g.toLowerCase().includes(q)
      || hkKeysFor(a.id).some(k => hkLabel(k).toLowerCase() === q || k === q)));
    if (!items.length) continue;
    const h = document.createElement('div');
    h.className = 'hk-group-title';
    h.textContent = g;
    list.appendChild(h);
    for (const a of items) {
      shown++;
      const row = document.createElement('div');
      row.className = 'hk-row';
      row.dataset.action = a.id;
      row.innerHTML = '<span class="hk-name" title="' + esc(a.name) + '">' + esc(a.name) + '</span>'
        + '<span class="hk-keys">' + pillHtml(a.id, 0) + pillHtml(a.id, 1) + '</span>';
      list.appendChild(row);
    }
  }
  if (!shown) {
    const e = document.createElement('div');
    e.className = 'hk-empty';
    e.textContent = 'No tools match "' + q + '"';
    list.appendChild(e);
  }
  ui.presetBtns.forEach(b => {
    const on = b.dataset.hkPreset === hkState.preset;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  ui.presetState.textContent = hkState.preset === 'custom' ? 'Custom keymap' : ('Active: ' + HK_PRESETS[hkState.preset].label);
}

function endCapture(rerender = true) {
  capture = null;
  if (rerender) renderList();
}

function startCapture(btn) {
  capture = { actionId: btn.dataset.action, slot: Number(btn.dataset.slot) || 0 };
  renderList();
  const again = ui.list.querySelector('.hk-pill.capturing');
  if (again) again.focus();
}

// Capture-phase listener so the pressed key never reaches tool shortcuts.
window.addEventListener('keydown', (e) => {
  if (!capture) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  e.stopPropagation();
  if (e.key === 'Escape') { endCapture(); showNote('Key change cancelled.'); return; }
  const { actionId, slot } = capture;
  const name = HK_BY_ID.get(actionId)?.name || actionId;
  if (e.key === 'Backspace' || e.key === 'Delete') {
    capture = null;
    hkAssign(actionId, slot, null);
    showNote(name + (slot === 1 ? ' alias' : '') + ' key cleared.');
    return;
  }
  if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return; // wait for the real key
  if (e.ctrlKey || e.metaKey || e.altKey) { showNote('Use a key without Ctrl / Alt (those are reserved for Undo/Redo and browser shortcuts).', 'warn'); return; }
  if (['Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
    showNote(e.key === 'Enter' ? 'Enter is reserved for confirming operations.' : (e.key + ' is reserved.'), 'warn');
    return;
  }
  const combo = hkComboFromEvent(e);
  if (!combo) return;
  if (/^[0-9]$/.test(combo)) { showNote('Number keys are reserved for typing exact dimensions.', 'warn'); return; }
  capture = null;
  const note = hkAssign(actionId, slot, combo);
  showNote(name + ' → ' + hkLabel(combo) + (note ? '. ' + note : ''));
}, true);

function buildUi() {
  const pop = document.getElementById('settings-popover');
  if (!pop || document.getElementById('hk-panel')) return;
  const tabs = document.createElement('div');
  tabs.className = 'sp-tabs';
  tabs.setAttribute('role', 'tablist');
  tabs.innerHTML = '<button type="button" class="sp-tab active" data-sp-tab="general" role="tab">General</button>'
    + '<button type="button" class="sp-tab" data-sp-tab="hotkeys" role="tab" id="sp-tab-hotkeys">Hotkeys</button>';
  const headRow = pop.querySelector('.sp-head-row') || pop.querySelector('.sp-title');
  headRow.after(tabs);

  const general = document.createElement('div');
  general.className = 'sp-pane';
  general.id = 'sp-pane-general';
  const body = pop.querySelector('.sp-body');
  const footer = pop.querySelector('.sp-footer');
  if (body) {
    // CC-91: tabbed Settings modal - keep header, search, side tabs and footer in place
    // side tabs stay visible on every tab: lift them out of the General pane
    const side = body.querySelector('.sp-side');
    const panesEl = body.querySelector('.sp-panes');
    if (side) body.before(side);
    if (panesEl) general.appendChild(panesEl);
    body.remove();
    const row = document.createElement('div');
    row.className = 'sp-body';
    if (side) row.appendChild(side);
    row.appendChild(general);
    pop.insertBefore(row, footer || null);
    pop._cc91Row = row;
  } else {
    while (tabs.nextSibling) general.appendChild(tabs.nextSibling);
    pop.appendChild(general);
  }

  const panel = document.createElement('div');
  panel.className = 'sp-pane hk-panel hidden';
  panel.id = 'hk-panel';
  panel.innerHTML = ''
    + '<div class="hk-presets-label">Keymap preset</div>'
    + '<div class="hk-presets" role="group" aria-label="Keymap presets">'
    + Object.entries(HK_PRESETS).map(([id, p]) => '<button type="button" class="hk-preset-btn" data-hk-preset="' + id + '" title="' + esc(p.desc) + '">' + esc(p.label) + '</button>').join('')
    + '</div>'
    + '<div class="hk-preset-state" id="hk-preset-state"></div>'
    + '<input type="search" id="hk-search" class="hk-search" placeholder="Search tools (push, extrude, erase, fillet…)" autocomplete="off" />'
    + '<div class="hk-note hidden" id="hk-note" role="status"></div>'
    + '<div class="hk-cols-head"><span>Tool</span><span>Key</span><span>Alt key</span></div>'
    + '<div class="hk-list" id="hk-list"></div>'
    + '<div class="hk-hint">Click a key to rebind · <kbd>Esc</kbd> cancel · <kbd>Backspace</kbd> clear</div>'
    + '<div class="hk-actions"><button type="button" id="hk-reset" class="tb-btn chip-btn">Reset to Defaults</button>'
    + '<button type="button" id="hk-help-btn" class="tb-btn chip-btn" title="Show keyboard shortcuts (?)">Shortcuts Help (?)</button></div>';
  if (pop._cc91Row) pop._cc91Row.appendChild(panel); else pop.appendChild(panel);

  ui = {
    pop, tabs, general, panel,
    list: panel.querySelector('#hk-list'),
    search: panel.querySelector('#hk-search'),
    note: panel.querySelector('#hk-note'),
    presetBtns: Array.from(panel.querySelectorAll('.hk-preset-btn')),
    presetState: panel.querySelector('#hk-preset-state'),
  };

  const setTab = (name) => {
    tabs.querySelectorAll('.sp-tab').forEach(t => t.classList.toggle('active', t.dataset.spTab === name));
    general.classList.toggle('hidden', name !== 'general');
    panel.classList.toggle('hidden', name !== 'hotkeys');
    pop.classList.toggle('hk-wide', name === 'hotkeys');
    if (name !== 'hotkeys') endCapture(false);
    if (name === 'hotkeys') { renderList(); setTimeout(() => ui.search.focus(), 30); }
  };
  tabs.addEventListener('click', (e) => {
    const b = e.target.closest('.sp-tab');
    if (b) { e.stopPropagation(); setTab(b.dataset.spTab); }
  });
  // Opening the gear always starts on General
  document.getElementById('btn-settings')?.addEventListener('click', () => { if (!pop.classList.contains('hidden')) setTab('general'); }, true);

  panel.querySelector('.hk-presets').addEventListener('click', (e) => {
    const b = e.target.closest('.hk-preset-btn');
    if (!b) return;
    capture = null;
    hkApplyPreset(b.dataset.hkPreset);
    showNote('Applied ' + HK_PRESETS[b.dataset.hkPreset].label + ' keymap.');
  });
  ui.search.addEventListener('input', () => renderList());
  ui.search.addEventListener('keydown', (e) => { if (e.key === 'Escape' && ui.search.value) { e.stopPropagation(); ui.search.value = ''; renderList(); } });
  ui.list.addEventListener('click', (e) => {
    const b = e.target.closest('.hk-pill');
    if (!b) return;
    e.stopPropagation();
    if (capture && capture.actionId === b.dataset.action && capture.slot === (Number(b.dataset.slot) || 0)) { endCapture(); return; }
    startCapture(b);
  });
  panel.querySelector('#hk-reset').onclick = () => {
    capture = null;
    hkResetDefaults();
    showNote('Hotkeys reset to ChipCAD Default.');
  };
  panel.querySelector('#hk-help-btn').onclick = () => { pop.classList.add('hidden'); openHelp(); };
  window.addEventListener('chipcad-hotkeys-changed', () => renderList());
  // Leaving the popover cancels a pending capture
  window.addEventListener('pointerdown', (e) => {
    if (capture && !e.target.closest('.hk-pill')) endCapture();
  }, true);
}

function initHotkeys() {
  buildUi();
  hkSyncTitles();
}

initHotkeys();

window.ChipCADHotkeys = {
  labelFor: hkLabelFor,
  keysFor: hkKeysFor,
  labelFor: hkLabelFor,
  preset: hkPreset,
  applyPreset: hkApplyPreset,
  reset: hkResetDefaults,
  actionForCombo: hkActionForCombo,
  comboFromEvent: hkComboFromEvent,
  openHelp,
  isHelpOpen,
  closeHelp,
  map: () => JSON.parse(JSON.stringify(hkState.map)),
};
