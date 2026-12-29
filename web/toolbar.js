// ChipCAD v0.1.4 — Grouped Dropdown Flyout Toolbar & Per-Tool Pinning System
import { iconSvg, iconCategory } from '/icons.js';
import {
  DEFAULT_PINNED as FAMILY_DEFAULT_PINNED,
  TOOL_FAMILIES,
  familyOf,
  familyHead,
  familyVariants,
  migratePinnedTools,
} from '/tool-families.js';

export { TOOL_FAMILIES, familyOf, familyHead, familyVariants, migratePinnedTools };

export const PIN_STORAGE_KEY = 'chipcad_pinned_tools';

export const DEFAULT_PINNED = FAMILY_DEFAULT_PINNED;

export const TOOL_GROUPS = [
  {
    id: 'grp-select',
    label: 'Select',
    icon: 'select',
    tools: [
      { id: 'select', name: 'Select', key: 'Space', desc: 'Select parts, faces, or inspect properties' },
      { id: 'eraser', name: 'Eraser', key: 'E', desc: 'Click or drag-sweep to delete sketches, guides, dims, or parts' },
      { id: 'trim', name: 'Trim', key: '', desc: 'Click a line to cut it back to the nearest intersection on the clicked side' },
      { id: 'extend', name: 'Extend', key: '', desc: 'Click a line end to lengthen it to the next boundary' },
      { id: 'paint', name: 'Paint Bucket', key: 'B', desc: 'Apply colors and wood/metal materials to parts' },
    ],
  },
  {
    id: 'grp-draw2d',
    label: 'Draw',
    icon: 'line',
    columns: 2,
    tools: [
      { id: 'line', name: 'Line', key: 'L', desc: 'Draw straight edges with RGB axis lock & closed-loop detection', section: 'Lines & Shapes' },
      { id: 'rect', name: 'Corner Rectangle', key: 'R', desc: 'Click one corner, then the opposite corner, on ground or any planar face' },
      { id: 'center_rect', name: 'Center Rectangle', key: '', desc: 'Click the center, then drag out a corner — the rectangle stays symmetric' },
      { id: 'rot_rect', name: 'Rotated Rect', key: 'Shift+R', desc: '3-click angled rectangle at any orientation' },
      { id: 'rounded_rect', name: 'Rounded Rect', key: '', desc: 'Rectangle with parametric corner radius' },
      { id: 'circle', name: 'Center Circle', key: 'C', desc: 'Click the center, then size the radius' },
      { id: 'circle_2pt', name: '2-Point Circle', key: '', desc: 'Click both ends of the diameter' },
      { id: 'circle_3pt', name: '3-Point Circle', key: '', desc: 'Click three points on the circumference' },
      { id: 'polygon', name: 'Polygon', key: 'Shift+C', desc: 'Regular N-sided polygon (type 6s, 8s, etc.)' },
      { id: 'arc', name: 'Arc', key: 'A', desc: '2-Point, 3-Point, or Center-Point arc' },
      { id: 'spline', name: 'Spline', key: 'K', desc: 'Smooth Catmull-Rom cubic spline curve' },
      { id: 'slot', name: 'Slot', key: '', desc: 'Straight or arc stadium slot, extrudable via Push/Pull' },
      { id: 'ellipse', name: 'Ellipse', key: '', desc: 'Ellipse on ground or any face' },
      { id: 'offset', name: 'Offset', key: 'F', desc: 'Offset any sketch profile or face loop inward or outward', section: 'Edit & Constrain' },
      { id: 'sketch_fillet', name: 'Corner Fillet / Chamfer', key: '', desc: 'Round or bevel corners of a sketch profile' },
      { id: 'mirror_2d', name: 'Mirror Profile', key: '', desc: 'Mirror active sketch profile across U/V axis or line' },
      { id: 'sketch_pattern', name: 'Profile Pattern', key: '', desc: 'Linear grid or circular array of a sketch profile' },
      { id: 'construction_toggle', name: 'Construction Guide', key: '', desc: 'Toggle sketch between solid profile and dashed guide' },
      { id: 'constraints', name: 'Constraints', key: '', desc: 'Horizontal, Vertical, Equal, Parallel, Perpendicular, Concentric, Fix' },
      { id: 'project_intersect', name: 'Project Edge', key: '', desc: 'Project a part face boundary onto the active sketch plane' },
      { id: 'sketch_heal', name: 'Heal & Check', key: '', desc: 'Find open ends, hairline gaps, duplicates, and zero-length edges; heal gaps under a tolerance' },
    ],
  },
  {
    id: 'grp-create3d',
    label: 'Build',
    icon: 'push_pull',
    tools: [
      { id: 'push_pull', name: 'Push / Pull', key: 'P', desc: 'Extrude, Join, Cut, or create New Part from any face or sketch' },
      { id: 'follow_me', name: 'Follow Me / Sweep', key: 'Shift+F', desc: 'Sweep a profile along a line/arc/spline path' },
      { id: 'revolve', name: 'Revolve', key: '', desc: 'Revolve a closed profile around an axis (up to 360°)' },
      { id: 'loft', name: 'Loft', key: '', desc: 'Blend smoothly between 2 or more sketch profiles' },
      { id: 'artwork_vcarve', name: 'Artwork & V-Carve', key: '', desc: 'Add TTF Text & Vector linework with 3D V-Carve simulation on a face' },
    ],
  },
  {
    id: 'grp-solid-mod',
    label: 'Modify',
    icon: 'fillet',
    tools: [
      { id: 'fillet', name: 'Fillet', key: 'G', desc: 'Round real B-Rep edges with exact radius' },
      { id: 'chamfer', name: 'Chamfer', key: 'Shift+G', desc: 'Bevel real B-Rep edges with exact distance' },
      { id: 'shell', name: 'Shell / Thicken', key: '', desc: 'Hollow out a solid part to a specified wall thickness' },
      { id: 'hole_wizard', name: 'Hole Wizard', key: '', desc: 'Simple, Counterbore, Countersink, and Tapped standard holes' },
      { id: 'woodwork_joints', name: 'Woodwork Joints', key: '', desc: 'CNC Dogbone reliefs, Finger Joints, Tab & Slot, and interlocking Dovetails' },
      { id: 'boolean_combine', name: 'Boolean Combine', key: '', desc: 'Union, Subtract, or Intersect multiple B-Rep parts' },
      { id: 'split_body', name: 'Split Body / Face', key: '', desc: 'Slice a part cleanly along an X/Y/Z or custom plane' },
      { id: 'rib_emboss', name: 'Rib / Web / Emboss', key: '', desc: 'Add structural ribs or raised/recessed face emboss' },
      { id: 'draft', name: 'Draft', key: '', desc: 'Apply taper/draft angle to side faces along pull direction' },
      { id: 'thread', name: 'Thread', key: '', desc: 'Add modeled or cosmetic metric/imperial screw threads' },
      { id: 'direct_face', name: 'Direct Face Edit', key: '', desc: 'Offset, Move, Replace, or Delete faces directly on a B-Rep' },
    ],
  },
  {
    id: 'grp-transform',
    label: 'Transform',
    icon: 'move',
    tools: [
      { id: 'move', name: 'Move / Copy', key: 'M', desc: 'Magnetic RGB axis move, Ctrl Copy, linked replicas, 3x / /3 arrays' },
      { id: 'rotate', name: 'Rotate', key: 'Q', desc: '3-click protractor rotate with exact angle typing' },
      { id: 'scale', name: 'Scale / Mirror', key: 'S', desc: '26-handle scale cage, target dimension, or -1 mirror' },
      { id: 'mirror_3d', name: 'Mirror', key: '', desc: 'Mirror selected part(s) across X/Y/Z or custom plane' },
      { id: 'pattern_3d', name: 'Pattern', key: '', desc: 'Linear, Circular, or Path part arrays' },
      { id: 'align', name: 'Align', key: '', desc: 'Snap source face of Part A flush onto target face of Part B' },
      { id: 'assemblies', name: 'Parts & Mates', key: '', desc: 'Group parts & test Rigid, Revolute (hinge), and Slider mates' },
    ],
  },
  {
    id: 'grp-measure',
    label: 'Measure',
    icon: 'tape',
    tools: [
      { id: 'tape', name: 'Tape Measure', key: 'T', desc: 'Measure distances and pull persistent construction guide lines' },
      { id: 'dim', name: 'Dimension', key: 'D', desc: 'Place clickable linear, radius, and diameter callouts' },
      { id: 'text_tool', name: 'Leader Label', key: '', desc: 'Click a point, edge, face, vertex, or Part, drag a leader, and type a note' },
      { id: 'text_screen', name: 'Screen Text', key: '', desc: 'Place a text note on the screen with no leader' },
      { id: 'text_3d', name: '3D Text', key: '', desc: 'Extrude solid 3D text' },
      { id: 'protractor', name: 'Protractor', key: '', desc: '3-click angled construction guide lines with exact degree input' },
      { id: 'construction_geom', name: 'Construction Geom', key: '', desc: 'Create Offset Plane, Midplane, Angled Plane, Axis, and Point' },
      { id: 'section', name: 'Section Plane', key: 'X', desc: 'Live draggable cross-section cut plane' },
      { id: 'mass_props', name: 'Mass & Interference', key: '', desc: 'Volume, Surface Area, Weight, Center of Mass & Clearance check' },
    ],
  },
  {
    id: 'grp-io',
    label: 'I/O & Sheets',
    icon: 'drawings',
    tools: [
      { id: 'dxf_svg', name: 'DXF / SVG I/O', key: '', desc: 'Import DXF/SVG as sketches or export faces/projections for CNC' },
      { id: 'mesh_slicer', name: 'Mesh & Slicer', key: '', desc: 'Import STL/OBJ/3MF meshes or send 3MF/STL directly to your slicer' },
      { id: 'parameters', name: 'Parameters & Configs', key: '', desc: 'Named variables, math expressions, and switchable configurations' },
      { id: 'drawings', name: 'Shop Drawings', key: '', desc: 'Auto orthographic Top/Front/Right/Iso sheets, BOM & SVG/PDF print' },
      { id: 'part_labels', name: 'Part Labels', key: '', desc: 'Printable part labels from the cut list and balloon numbers' },
    ],
  },
];

export const TOOL_MAP = new Map();
for (const g of TOOL_GROUPS) {
  for (const t of g.tools) {
    TOOL_MAP.set(t.id, { ...t, groupId: g.id });
  }
}

let pinnedTools = loadPinnedTools();
let openGroupId = null;

function loadPinnedTools() {
  try {
    const raw = localStorage.getItem(PIN_STORAGE_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length > 0) {
        const migrated = migratePinnedTools(arr, [...TOOL_MAP.keys()]);
        if (Object.keys(migrated.variantPatch).length) {
          const map = loadVariantMapSafe();
          Object.assign(map, migrated.variantPatch);
          try { localStorage.setItem('chipcad.toolVariants.v1', JSON.stringify(map)); } catch {}
        }
        if (JSON.stringify(migrated.pins) !== JSON.stringify(arr)) {
          try { localStorage.setItem(PIN_STORAGE_KEY, JSON.stringify(migrated.pins)); } catch {}
        }
        return migrated.pins;
      }
    }
  } catch {}
  return [...DEFAULT_PINNED];
}

function loadVariantMapSafe() {
  try {
    const raw = JSON.parse(localStorage.getItem('chipcad.toolVariants.v1') || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function savePinnedTools() {
  try {
    localStorage.setItem(PIN_STORAGE_KEY, JSON.stringify(pinnedTools));
  } catch {}
}

function refreshPinnedUi() {
  renderToolbar();
  renderLeftDock();
  renderTopRibbon();
}

export function resetPinnedTools() {
  pinnedTools = [...DEFAULT_PINNED];
  savePinnedTools();
  refreshPinnedUi();
}

export function togglePinTool(toolId) {
  if (!TOOL_MAP.has(toolId) && !TOOL_FAMILIES.some(f => f.id === toolId)) return;
  const head = familyHead(toolId);
  if (head !== toolId) saveVariantChoice(head, toolId);
  const idx = pinnedTools.indexOf(head);
  if (idx >= 0) pinnedTools.splice(idx, 1);
  else pinnedTools.push(head);
  savePinnedTools();
  refreshPinnedUi();
}

export function getPinnedTools() {
  return pinnedTools.slice();
}

export function closeAllGroupDropdowns() {
  openGroupId = null;
  document.querySelectorAll('.cad-dropdown-panel').forEach(p => p.classList.add('hidden'));
  document.querySelectorAll('.cad-group-btn').forEach(b => b.classList.remove('open'));
  const joinery = document.getElementById('cj-panel');
  if (joinery) joinery.style.visibility = '';
}

export function syncActiveToolInToolbar(activeTool) {
  document.querySelectorAll('[data-tool]').forEach(el => {
    el.classList.toggle('active', el.dataset.tool === activeTool);
  });
  for (const g of TOOL_GROUPS) {
    const btn = document.getElementById(g.id);
    if (!btn) continue;
    const activeInGroup = g.tools.some(t => t.id === activeTool);
    btn.classList.toggle('group-active', activeInGroup);
  }
}

export function renderToolbar() {
  const groupsHost = document.getElementById('cad-group-bar');
  const pinnedHost = document.getElementById('cad-pinned-bar');
  if (!groupsHost || !pinnedHost) return;

  const currentTool = window.ChipCAD?.getActiveTool?.() || 'push_pull';

  // 1. Render grouped dropdown buttons
  groupsHost.innerHTML = '';
  for (const g of TOOL_GROUPS) {
    const wrap = document.createElement('div');
    wrap.className = 'cad-group-wrap';

    const btn = document.createElement('button');
    btn.id = g.id;
    btn.className = 'cad-group-btn' + (g.tools.some(t => t.id === currentTool) ? ' group-active' : '');
    btn.title = g.label + ' tools';
    btn.innerHTML = `<span class="cad-ico">${iconSvg(g.icon, 16)}</span><span class="cad-grp-lbl">${g.label}</span><span class="cad-chev">${iconSvg('chevron', 11)}</span>`;

    const panel = document.createElement('div');
    panel.className = 'cad-dropdown-panel' + (openGroupId === g.id ? '' : ' hidden');
    panel.innerHTML = `<div class="cad-dd-head"><span>${g.label}</span><span class="cad-dd-hint">Click pin to dock</span></div>`;

    const list = document.createElement('div');
    list.className = 'cad-dd-list';

    if (g.columns === 2) {
      list.classList.add('cad-dd-list-cols');
      panel.classList.add('cad-dropdown-wide');
    }
    let curSection = null;
    let sectionList = list;
    const renderedHeads = new Set();
    for (const t of g.tools) {
      const head = familyHead(t.id);
      if (head !== t.id || renderedHeads.has(head)) continue;
      renderedHeads.add(head);
      const fam = familyOf(head);
      const shownId = rememberedTool(head, familyVariants(head));
      const shown = TOOL_MAP.get(shownId) || t;
      if (t.section && t.section !== curSection) {
        curSection = t.section;
        const sec = document.createElement('div');
        sec.className = 'cad-flyout-section';
        sec.textContent = t.section;
        list.appendChild(sec);
        if (g.columns === 2) {
          sectionList = document.createElement('div');
          sectionList.className = 'cad-dd-sublist';
          sectionList.dataset.section = t.section;
          list.appendChild(sectionList);
        }
      }
      const isPinned = pinnedTools.includes(head);
      const familyActive = fam ? fam.members.includes(currentTool) : currentTool === head;
      const row = document.createElement('div');
      row.className = 'cad-dd-item' + (familyActive ? ' active' : '');
      row.dataset.tool = shownId;
      row.dataset.family = head;
      row.title = tip(shown);

      const mainBtn = document.createElement('button');
      mainBtn.className = 'cad-dd-main';
      mainBtn.innerHTML = `
        <span class="cad-dd-ico">${iconSvg(shownId, 18)}</span>
        <span class="cad-dd-text">
          <span class="cad-dd-name">${fam ? fam.label : shown.name}${toolKey(shown) ? ` <kbd class="cad-kbd">${toolKey(shown)}</kbd>` : ''}</span>
          <span class="cad-dd-desc">${shown.desc}</span>
        </span>
      `;
      mainBtn.onclick = (e) => {
        e.stopPropagation();
        closeAllGroupDropdowns();
        window.ChipCAD?.setTool?.(shownId);
      };

      const variants = familyVariants(head);
      if (variants.length) {
        const expand = document.createElement('button');
        expand.type = 'button';
        expand.className = 'cad-dd-expand';
        expand.title = 'Show ' + (fam ? fam.label : head) + ' variants';
        expand.textContent = '▸';
        expand.onclick = (e) => {
          e.stopPropagation();
          const strip = row.nextElementSibling;
          if (strip && strip.classList.contains('cad-dd-variants')) {
            strip.classList.toggle('hidden');
            expand.textContent = strip.classList.contains('hidden') ? '▸' : '▾';
          }
        };
        row.appendChild(mainBtn);
        row.appendChild(expand);
      } else {
        row.appendChild(mainBtn);
      }

      const pinBtn = document.createElement('button');
      pinBtn.className = 'cad-pin-btn' + (isPinned ? ' pinned' : '');
      pinBtn.title = isPinned ? 'Unpin from toolbar' : 'Pin to toolbar';
      pinBtn.innerHTML = iconSvg(isPinned ? 'pin_filled' : 'pin', 14);
      pinBtn.onclick = (e) => {
        e.stopPropagation();
        togglePinTool(head);
      };

      row.appendChild(pinBtn);
      sectionList.appendChild(row);

      if (variants.length) {
        const strip = document.createElement('div');
        strip.className = 'cad-dd-variants hidden';
        for (const vid of [head, ...variants]) {
          const vt = TOOL_MAP.get(vid);
          if (!vt) continue;
          const vb = document.createElement('button');
          vb.type = 'button';
          vb.className = 'cad-dd-variant' + (vid === currentTool ? ' active' : '');
          vb.dataset.tool = vid;
          vb.title = tip(vt);
          vb.innerHTML = iconSvg(vid, 16) + '<span>' + vt.name + '</span>';
          vb.onclick = (e) => {
            e.stopPropagation();
            saveVariantChoice(head, vid);
            closeAllGroupDropdowns();
            window.ChipCAD?.setTool?.(vid);
            refreshPinnedUi();
          };
          strip.appendChild(vb);
        }
        sectionList.appendChild(strip);
      }
    }

    panel.appendChild(list);

    btn.onclick = (e) => {
      e.stopPropagation();
      const willOpen = openGroupId !== g.id;
      closeAllGroupDropdowns();
      if (willOpen) {
        openGroupId = g.id;
        btn.classList.add('open');
        panel.classList.remove('hidden');
        const joinery = document.getElementById('cj-panel');
        if (joinery && !joinery.classList.contains('hidden')) joinery.style.visibility = 'hidden';
        // Clamp panel horizontally so it never clips off-screen
        requestAnimationFrame(() => {
          const r = panel.getBoundingClientRect();
          if (r.right > window.innerWidth - 10) {
            panel.style.left = 'auto';
            panel.style.right = '0';
          } else {
            panel.style.left = '0';
            panel.style.right = 'auto';
          }
        });
      }
    };

    wrap.appendChild(btn);
    wrap.appendChild(panel);
    groupsHost.appendChild(wrap);
  }

  // Pinned tools live on the left dock. Keep the old pinned bar empty/hidden.
  pinnedHost.innerHTML = '';
}

export function initToolbar() {
  renderToolbar();
  window.addEventListener('chipcad-hotkeys-changed', () => {
    renderToolbar();
    renderLeftDock();
    renderTopRibbon();
  });
  initV015bUi();
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.cad-group-wrap')) closeAllGroupDropdowns();
  });
  document.getElementById('btn-reset-toolbar')?.addEventListener('click', () => {
    resetPinnedTools();
    window.ChipCAD?.showToast?.('Reset pinned toolbar to defaults');
  });
}

// ============================================================================
// ChipCAD v0.1.5b — Left icon dock, top icon ribbon, collapsible Parts panel,
// and context-sensitive floating action bar (Face / Edge / Part).
// ============================================================================
// (iconCategory imported at top)

export const LEFT_DOCK = [
  { id: 'select', variants: [] },
  { id: 'eraser', variants: [] },
  { id: 'trim', variants: [] },
  { id: 'extend', variants: [] },
  { id: 'paint', variants: [] },
  { sep: true },
  { id: 'line', variants: [] },
  { id: 'rect', variants: ['center_rect', 'rot_rect', 'rounded_rect'] },
  { id: 'circle', variants: ['circle_2pt', 'circle_3pt', 'polygon', 'ellipse'] },
  { id: 'arc', variants: [] },
  { id: 'offset', variants: [] },
  { sep: true },
  { id: 'push_pull', variants: [] },
  { sep: true },
  { id: 'polygon', variants: [] },
  { id: 'spline', variants: [] },
  { id: 'slot', variants: [] },
  { sep: true },
  { id: 'text_tool', variants: ['text_screen', 'text_3d'] },
];

export const TOP_RIBBON = [
  { label: 'Build', tools: [
    { id: 'push_pull', featured: true, shortLabel: 'Push/Pull' }, { id: 'follow_me' }, { id: 'revolve' }, { id: 'loft' },
  ] },
  { label: 'Modify', tools: [
    { id: 'fillet', variants: ['chamfer'] }, { id: 'shell' },
    { id: 'hole_wizard' }, { id: 'draft' }, { id: 'direct_face' }, { id: 'rib_emboss' }, { id: 'thread' },
  ] },
  { label: 'Cut', tools: [
    { id: 'boolean_combine' }, { id: 'split_body' },
  ] },
  { label: 'Transform', tools: [
    { id: 'move' }, { id: 'rotate' }, { id: 'scale', variants: ['mirror_3d'] },
    { id: 'pattern_3d' }, { id: 'align' }, { id: 'woodwork_joints' }, { id: 'assemblies' },
  ] },
  { label: 'Measure', tools: [
    { id: 'tape' }, { id: 'dim' }, { id: 'text_tool', variants: ['text_screen', 'text_3d'] }, { id: 'protractor' }, { id: 'construction_geom' }, { id: 'section' }, { id: 'mass_props' },
  ] },
];

export const CONTEXT_ACTIONS = {
  face: [
    { id: 'push_pull', label: 'Push/Pull' }, { id: 'offset', label: 'Offset' },
    { id: 'rect', label: 'Rect on Face' }, { id: 'circle', label: 'Circle on Face' },
    { id: 'line', label: 'Line on Face' }, { id: 'hole_wizard', label: 'Hole' },
    { id: 'shell', label: 'Shell' }, { id: 'draft', label: 'Draft' }, { id: 'paint', label: 'Paint' },
  ],
  edge: [
    { id: 'fillet', label: 'Fillet' }, { id: 'chamfer', label: 'Chamfer' },
    { id: 'dim', label: 'Measure / Dim', icon: 'dim' }, { id: 'cc66_select_loop', label: 'All Edges', icon: 'select' },
    { id: 'polypipe', label: 'Create PolyPipe', icon: 'polypipe' }, // CC-133
  ],
  corner: [
    { id: 'cc66_move_corner', label: 'Move from Corner', icon: 'move' }, { id: 'cc66_rotate_corner', label: 'Rotate here', icon: 'rotate' },
    { id: 'cc66_fillet_corner', label: 'Fillet Corner', icon: 'fillet' }, { id: 'cc66_chamfer_corner', label: 'Chamfer Corner', icon: 'chamfer' },
    { id: 'cc66_measure_corner', label: 'Measure', icon: 'tape' },
  ],
  dim: [
    { id: 'dim_edit', label: 'Edit value', icon: 'dim' },
    { id: 'dim_mode', label: 'Make driving/reference', icon: 'dim' },
    { id: 'dim_delete', label: 'Delete', icon: 'eraser' },
  ],
  part: [
    { id: 'move', label: 'Move' }, { id: 'rotate', label: 'Rotate' }, { id: 'scale', label: 'Scale' },
    { id: 'mirror_3d', label: 'Mirror' }, { id: 'pattern_3d', label: 'Pattern' }, { id: 'split_body', label: 'Split' },
    { id: 'boolean_combine', label: 'Combine' }, { id: 'woodwork_joints', label: 'Woodwork Joints' },
  ],
};

const PARTS_COLLAPSE_KEY = 'chipcad_parts_collapsed_v015b';

// CC-69: shortcut labels come from the live hotkey registry when available
function toolKey(t) {
  const hk = window.ChipCADHotkeys;
  if (hk && typeof hk.labelFor === 'function') return hk.labelFor(t.id) || '';
  return t.key || '';
}

function tip(t) {
  const k = toolKey(t);
  return t.name + (k ? ' (' + k + ')' : '') + ' — ' + t.desc;
}

const VARIANT_STORE_KEY = 'chipcad.toolVariants.v1';

function loadVariantMap() {
  try {
    const raw = JSON.parse(localStorage.getItem(VARIANT_STORE_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function saveVariantChoice(familyId, toolId) {
  const map = loadVariantMap();
  map[familyId] = toolId;
  try { localStorage.setItem(VARIANT_STORE_KEY, JSON.stringify(map)); } catch {}
}

function familyMembers(familyId, variants) {
  return [familyId, ...(variants || [])];
}

function rememberedTool(familyId, variants) {
  const saved = loadVariantMap()[familyId];
  const members = familyMembers(familyId, variants);
  return members.includes(saved) ? saved : familyId;
}

function closeFlyouts(except) {
  document.querySelectorAll('.cc-flyout').forEach(f => {
    if (f !== except) f.classList.add('hidden');
  });
}

function placeFlyout(fly, anchor, preferSide) {
  if (fly.parentElement !== document.body) document.body.appendChild(fly);
  fly.classList.remove('hidden');
  fly.style.position = 'fixed';
  fly.style.left = '0px';
  fly.style.top = '0px';
  const r = anchor.getBoundingClientRect();
  const fw = fly.offsetWidth || 190;
  const fh = fly.offsetHeight || 80;
  let left = preferSide ? r.right + 6 : r.left;
  let top = preferSide ? r.top : r.bottom + 4;
  if (left + fw > window.innerWidth - 8) left = Math.max(8, r.left - fw - 6);
  if (top + fh > window.innerHeight - 8) top = Math.max(8, window.innerHeight - fh - 8);
  fly.style.left = left + 'px';
  fly.style.top = top + 'px';
}

function makeToolButton(tid, cls, size, variants, shortLabel) {
  const familyId = tid;
  const shownId = rememberedTool(familyId, variants);
  const t = TOOL_MAP.get(shownId) || TOOL_MAP.get(tid);
  const wrap = document.createElement('div');
  wrap.className = 'cc-tool-wrap';
  wrap.dataset.family = familyId;
  const btn = document.createElement('button');
  btn.className = cls + (shortLabel ? ' cc-ribbon-featured' : '');
  btn.dataset.tool = shownId;
  btn.dataset.family = familyId;
  btn.dataset.cat = iconCategory(shownId);
  btn.title = t ? tip(t) : shownId;
  btn.setAttribute('aria-label', t ? t.name : shownId);
  btn.innerHTML = iconSvg(shownId, size) + (shortLabel ? '<span class="cc-ribbon-lbl">' + shortLabel + '</span>' : '');

  const hasVariants = !!(variants && variants.length);
  let fly = null;
  let holdTimer = null;
  let holdOpened = false;

  const openFamilyFlyout = () => {
    if (!fly) return;
    closeFlyouts(fly);
    closeAllGroupDropdowns();
    const preferSide = !!wrap.closest('.cad-left-dock');
    placeFlyout(fly, wrap, preferSide);
  };

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (holdOpened) { holdOpened = false; return; }
    closeFlyouts();
    closeAllGroupDropdowns();
    window.ChipCAD?.setTool?.(btn.dataset.tool || familyId);
  });
  if (hasVariants) {
    btn.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      holdOpened = false;
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => { holdOpened = true; openFamilyFlyout(); }, 420);
    });
    btn.addEventListener('pointerup', () => clearTimeout(holdTimer));
    btn.addEventListener('pointerleave', () => clearTimeout(holdTimer));
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openFamilyFlyout();
    });
  }
  wrap.appendChild(btn);

  if (hasVariants) {
    const chev = document.createElement('button');
    chev.type = 'button';
    chev.className = 'cc-variant-chev';
    chev.title = 'More ' + (TOOL_MAP.get(familyId)?.name || familyId) + ' variants';
    chev.setAttribute('aria-label', chev.title);
    chev.innerHTML = '<svg viewBox="0 0 8 8" width="7" height="7"><path d="M8 0v8H0z" fill="currentColor"/></svg>';
    fly = document.createElement('div');
    fly.className = 'cc-flyout hidden';
    fly.dataset.family = familyId;
    for (const vid of familyMembers(familyId, variants)) {
      const vt = TOOL_MAP.get(vid);
      if (!vt) continue;
      const vb = document.createElement('button');
      vb.type = 'button';
      vb.className = 'cc-flyout-item';
      vb.dataset.tool = vid;
      vb.dataset.cat = iconCategory(vid);
      vb.title = tip(vt);
      vb.innerHTML = iconSvg(vid, 18) + '<span>' + vt.name + '</span>' + (toolKey(vt) ? '<kbd class="cad-kbd">' + toolKey(vt) + '</kbd>' : '');
      vb.addEventListener('click', (e) => {
        e.stopPropagation();
        saveVariantChoice(familyId, vid);
        closeFlyouts();
        window.ChipCAD?.setTool?.(vid);
        renderLeftDock();
        renderTopRibbon();
      });
      fly.appendChild(vb);
    }
    const toggleFly = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const open = fly.classList.contains('hidden');
      if (open) openFamilyFlyout();
      else closeFlyouts();
    };
    chev.addEventListener('click', toggleFly);
    chev.addEventListener('contextmenu', toggleFly);
    wrap.appendChild(chev);
    wrap.appendChild(fly);
  } else {
    wrap.querySelector('.cc-variant-chev')?.remove();
  }
  return wrap;
}

export function renderLeftDock() {
  const dock = document.getElementById('cad-left-dock');
  if (!dock) return;
  const cur = window.ChipCAD?.getActiveTool?.() || 'select';
  document.querySelectorAll('body > .cc-flyout').forEach(f => f.remove());
  dock.querySelectorAll('.cc-dock-tools').forEach(n => n.remove());
  const host = document.createElement('div');
  host.className = 'cc-dock-tools';
  let lastGroup = null;
  for (const pinId of pinnedTools) {
    const head = familyHead(pinId);
    const tool = TOOL_MAP.get(head);
    if (!tool) continue;
    if (lastGroup && tool.groupId !== lastGroup) {
      const s = document.createElement('div');
      s.className = 'cc-dock-sep';
      host.appendChild(s);
    }
    lastGroup = tool.groupId;
    host.appendChild(makeToolButton(head, 'cc-dock-btn', 22, familyVariants(head)));
  }
  dock.insertBefore(host, dock.firstChild);
  syncDockActive(cur);
}

function syncDockActive(cur) {
  document.querySelectorAll('#cad-left-dock [data-tool], #cad-top-ribbon [data-tool], #cad-context-bar [data-tool]').forEach(el => {
    const family = el.dataset.family;
    const members = family ? familyMembers(family, familyVariants(family)) : [el.dataset.tool];
    el.classList.toggle('active', el.dataset.tool === cur || members.includes(cur));
  });
}

export function renderTopRibbon() {
  const host = document.getElementById('cad-top-ribbon');
  if (!host) return;
  const cur = window.ChipCAD?.getActiveTool?.() || 'select';
  document.querySelectorAll('body > .cc-flyout').forEach(f => f.remove());
  host.innerHTML = '';
  for (const grp of TOP_RIBBON) {
    const g = document.createElement('div');
    g.className = 'cc-ribbon-group';
    g.dataset.label = grp.label;
    const row = document.createElement('div');
    row.className = 'cc-ribbon-row';
    for (const t of grp.tools) row.appendChild(makeToolButton(t.id, 'cc-ribbon-btn', 20, t.variants, t.featured ? t.shortLabel : null));
    const lbl = document.createElement('div');
    lbl.className = 'cc-ribbon-label';
    lbl.textContent = grp.label;
    g.appendChild(row);
    g.appendChild(lbl);
    host.appendChild(g);
  }
  syncDockActive(cur);
}

// ---- Parts panel collapse / expand ----
function applyPartsCollapsed(collapsed) {
  const sb = document.querySelector('.sidebar');
  const btn = document.getElementById('btn-parts-toggle');
  if (!sb) return;
  sb.classList.toggle('collapsed', collapsed);
  if (btn) {
    btn.classList.toggle('collapsed', collapsed);
    btn.title = collapsed ? 'Expand Parts panel' : 'Collapse Parts panel';
    btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    btn.innerHTML = collapsed
      ? '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>'
      : '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-6 6 6 6"/></svg>';
  }
  // Nudge the renderer in case ResizeObserver fires late
  requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
}

export function togglePartsPanel(force) {
  const sb = document.querySelector('.sidebar');
  if (!sb) return;
  const collapsed = typeof force === 'boolean' ? force : !sb.classList.contains('collapsed');
  applyPartsCollapsed(collapsed);
  try { localStorage.setItem(PARTS_COLLAPSE_KEY, collapsed ? '1' : '0'); } catch {}
}

// ---- CC-102: resizable left Parts sidebar (drag right edge, 180-480px, saved in localStorage) ----
const SIDEBAR_WIDTH_KEY = 'chipcad_sidebar_width_v1';
const SIDEBAR_MIN_W = 180, SIDEBAR_MAX_W = 480, SIDEBAR_DEFAULT_W = 232;
function clampSidebarWidth(w) { return Math.max(SIDEBAR_MIN_W, Math.min(SIDEBAR_MAX_W, Math.round(w))); }
function applySidebarWidth(w) {
  const sb = document.querySelector('.sidebar');
  if (!sb || !w) return;
  sb.style.width = w + 'px';
  sb.style.minWidth = w + 'px';
}
function nudgeRenderer() { requestAnimationFrame(() => window.dispatchEvent(new Event('resize'))); }
export function initSidebarResizer() {
  const sb = document.querySelector('.sidebar');
  const handle = document.getElementById('sidebar-resizer');
  if (!sb || !handle || handle.dataset.wired) return;
  handle.dataset.wired = '1';
  let saved = 0;
  try { saved = parseInt(localStorage.getItem(SIDEBAR_WIDTH_KEY) || '', 10) || 0; } catch {}
  if (saved) applySidebarWidth(clampSidebarWidth(saved));
  let drag = null;
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    drag = { x: e.clientX, w: sb.getBoundingClientRect().width, id: e.pointerId };
    try { handle.setPointerCapture(e.pointerId); } catch {}
    handle.classList.add('dragging'); sb.classList.add('sb-resizing'); document.body.classList.add('sb-resizing-active');
  });
  handle.addEventListener('pointermove', (e) => {
    if (!drag) return;
    applySidebarWidth(clampSidebarWidth(drag.w + (e.clientX - drag.x)));
    nudgeRenderer();
  });
  const end = (e) => {
    if (!drag) return;
    drag = null;
    handle.classList.remove('dragging'); sb.classList.remove('sb-resizing'); document.body.classList.remove('sb-resizing-active');
    try { handle.releasePointerCapture(e.pointerId); } catch {}
    try { localStorage.setItem(SIDEBAR_WIDTH_KEY, String(clampSidebarWidth(sb.getBoundingClientRect().width))); } catch {}
    nudgeRenderer();
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
  handle.addEventListener('dblclick', (e) => {
    e.preventDefault(); e.stopPropagation();
    applySidebarWidth(SIDEBAR_DEFAULT_W);
    try { localStorage.setItem(SIDEBAR_WIDTH_KEY, String(SIDEBAR_DEFAULT_W)); } catch {}
    nudgeRenderer();
  });
}

// ---- Context-sensitive floating action bar ----
let ctxState = { kind: null, dismissedSig: null, lastSig: null, partFromList: false, wholePart: false, lastWholeSig: null, rightClick: false }; // CC-221: bar opens only on right-click
let ctxBar = null;

function selectionSignature(sel) {
  if (!sel) return '';
  const f = (sel.faces || []).map(x => x.partId + ':' + x.faceIndex + ':' + (x.splitRegion ?? '')).join(',');
  const e = (sel.edges || []).map(x => x.partId + ':' + x.edgeKey).join(',');
  const v = sel.vertex ? 'V:' + sel.vertex.partId + ':' + [sel.vertex.point.x, sel.vertex.point.y, sel.vertex.point.z].map(n => n.toFixed(2)).join(',') : '';
  const dims = (sel.dimIds || []).join(',');
  return (sel.partId || '') + '|' + f + '|' + e + '|' + v + '|' + dims + '|' + (ctxState.partFromList ? 'L' : '') + (ctxState.wholePart ? 'W' : '');
}

export function classifySelection(sel) {
  if (!sel) return null;
  const faces = sel.faces || [];
  const edges = sel.edges || [];
  if ((sel.dimIds || []).length && faces.length === 0 && edges.length === 0 && !sel.vertex) return 'dim';
  if (sel.vertex && faces.length === 0 && edges.length === 0) return 'corner';
  if ((ctxState.wholePart || ctxState.partFromList) && sel.partId) return 'part';
  if (faces.length === 0 && edges.length === 0) return null;
  if (edges.length > 0 && faces.length === 0) return 'edge';
  if (faces.length === 1) return 'face';
  if (faces.length > 1) return 'part';
  return null;
}

function ensureCtxBar() {
  if (ctxBar) return ctxBar;
  const wrap = document.querySelector('.viewport-wrap');
  if (!wrap) return null;
  ctxBar = document.createElement('div');
  ctxBar.id = 'cad-context-bar';
  ctxBar.className = 'cad-context-bar hidden';
  ctxBar.setAttribute('role', 'toolbar');
  wrap.appendChild(ctxBar);
  return ctxBar;
}

function renderCtxBar(kind) {
  const bar = ensureCtxBar();
  if (!bar) return;
  if (!kind) {
    bar.classList.add('hidden');
    bar.dataset.kind = '';
    return;
  }
  if (bar.dataset.kind !== kind) {
    bar.dataset.kind = kind;
    bar.innerHTML = '';
    const tag = document.createElement('span');
    tag.className = 'cc-ctx-tag cc-ctx-' + kind;
    tag.textContent = kind === 'face' ? 'Face' : kind === 'edge' ? 'Edge' : kind === 'dim' ? 'Dimension' : 'Part';
    bar.appendChild(tag);
    for (const a of CONTEXT_ACTIONS[kind]) {
      const t = TOOL_MAP.get(a.id);
      const b = document.createElement('button');
      b.className = 'cc-ctx-btn';
      b.dataset.tool = a.id;
      b.dataset.cat = iconCategory(a.id);
      b.title = t ? tip(t) : a.label;
      b.dataset.kind = kind;
      b.innerHTML = iconSvg(a.icon || a.id, 18) + '<span>' + a.label + '</span>';
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        // CC-66: edge/corner/face actions run instantly (live preview + wheel) when handled.
        // CC-133: Create PolyPipe from the selected edge(s) - replaces any stale previous path.
        if (a.id === 'polypipe') {
          window.ChipCADPolyPipe?.openFromSelection?.();
          bar.classList.add('hidden');
          ctxState.dismissedSig = ctxState.lastSig;
          return;
        }
        const handled = window.ChipCAD?.handleContextAction?.(kind, a.id);
        // Switch straight into the tool; selection arrays are untouched by setTool.
        if (!handled) window.ChipCAD?.setTool?.(a.id);
        bar.classList.add('hidden');
        ctxState.dismissedSig = ctxState.lastSig;
      });
      bar.appendChild(b);
    }
  }
  // CC-66: badge text reflects multi-selection ("2 EDGES")
  const tagEl = bar.querySelector('.cc-ctx-tag');
  if (tagEl) {
    const sel = window.ChipCAD?.getSelection?.();
    const n = (sel?.edges || []).length;
    tagEl.textContent = kind === 'face' ? 'Face' : kind === 'edge' ? (n > 1 ? n + ' Edges' : 'Edge') : kind === 'corner' ? 'Corner' : kind === 'dim' ? 'Dimension' : 'Part';
  }
  bar.classList.remove('hidden');
  const cur = window.ChipCAD?.getActiveTool?.();
  bar.querySelectorAll('[data-tool]').forEach(el => el.classList.toggle('active', el.dataset.tool === cur));
}

export function updateContextBar() {
  const api = window.ChipCAD;
  if (!api?.getSelection) return;
  const sel = api.getSelection();
  const sig = selectionSignature(sel);
  ctxState.lastSig = sig;
  const tool = api.getActiveTool?.();
  let kind = classifySelection(sel);
  if (tool !== 'select') kind = null;
  if (!ctxState.rightClick || window.__cc221CtxClosed) kind = null; // CC-221: left-click never opens the FACE/EDGE/CORNER/PART bar
  if (ctxState.dismissedSig && ctxState.dismissedSig === sig) kind = null;
  renderCtxBar(kind);
}

function scheduleCtxUpdate(delay = 30) {
  setTimeout(updateContextBar, delay);
}

export function initV015bUi() {
  renderLeftDock();
  renderTopRibbon();

  let collapsed = false;
  try { collapsed = localStorage.getItem(PARTS_COLLAPSE_KEY) === '1'; } catch {}
  applyPartsCollapsed(collapsed);
  initSidebarResizer();
  document.getElementById('btn-parts-toggle')?.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePartsPanel();
  });

  document.addEventListener('click', () => closeFlyouts());

  const canvas = document.querySelector('#viewport canvas');
  if (canvas) {
    // Track click multiplicity on the same part to detect triple-click (whole part)
    let lastClick = null;
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      canvas._ccDown = { x: e.clientX, y: e.clientY };
    }, true);
    canvas.addEventListener('pointerup', (e) => {
      if (e.button !== 0) return;
      const d = canvas._ccDown;
      if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return;
      ctxState.rightClick = false; // CC-221
      ctxState.partFromList = false;
      const now = performance.now();
      const count = lastClick && (now - lastClick.t) < 500 && Math.hypot(e.clientX - lastClick.x, e.clientY - lastClick.y) < 10 ? lastClick.n + 1 : 1;
      lastClick = { t: now, x: e.clientX, y: e.clientY, n: count };
      setTimeout(() => {
        const sel = window.ChipCAD?.getSelection?.();
        if (count >= 3 && sel?.partId && (sel.faces || []).length > 1) ctxState.wholePart = true;
        else if (count === 1) ctxState.wholePart = false;
        if (!sel || ((sel.faces || []).length === 0 && (sel.edges || []).length === 0)) ctxState.wholePart = false;
        ctxState.dismissedSig = null;
        updateContextBar();
      }, 40);
    }, true);
  }

  if (canvas) {
    // CC-221: the floating FACE/EDGE/CORNER/PART bar opens only for an intentional right-click.
    canvas.addEventListener('contextmenu', (e) => {
      if (e.button !== 2 || e.ctrlKey || e.metaKey) return;
      setTimeout(() => {
        window.__cc221CtxClosed = false;
        ctxState.rightClick = true;
        ctxState.dismissedSig = null;
        updateContextBar();
      }, 60);
    });
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button === 0 && ctxState.rightClick) {
        ctxState.rightClick = false;
        renderCtxBar(null);
      }
    }, true);
  }

  const partsList = document.getElementById('parts-list');
  if (partsList) {
    partsList.addEventListener('click', (e) => {
      if (e.target.closest('.part-icon-btn')) return;
      if (!e.target.closest('.part-row')) return;
      setTimeout(() => {
        ctxState.rightClick = false; // CC-221
        ctxState.partFromList = true;
        ctxState.wholePart = false;
        ctxState.dismissedSig = null;
        updateContextBar();
      }, 40);
    });
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      ctxState.rightClick = false; // CC-221
      renderCtxBar(null); // CC-221: hide immediately
      ctxState.dismissedSig = '__esc__';
      ctxState.wholePart = false;
      ctxState.partFromList = false;
      setTimeout(() => {
        ctxState.dismissedSig = selectionSignature(window.ChipCAD?.getSelection?.());
        renderCtxBar(null);
        closeFlyouts();
      }, 10);
    } else {
      scheduleCtxUpdate(60);
    }
  }, true);

  // Keep dock/ribbon highlight in sync when tools change from anywhere
  const syncAll = () => {
    const cur = window.ChipCAD?.getActiveTool?.();
    if (cur) syncDockActive(cur);
  };
  document.addEventListener('click', () => setTimeout(syncAll, 20), true);
  window.addEventListener('keydown', () => setTimeout(syncAll, 20));

  if (window.ChipCAD) {
    window.ChipCAD.getContextKind = () => (ctxBar && !ctxBar.classList.contains('hidden')) ? ctxBar.dataset.kind : null;
    window.ChipCAD.togglePartsPanel = togglePartsPanel;
    window.ChipCAD.updateContextBar = updateContextBar;
  }
  ensureCtxBar();
}
