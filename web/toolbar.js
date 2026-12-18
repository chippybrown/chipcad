// ChipCAD v0.1.4 — Grouped Dropdown Flyout Toolbar & Per-Tool Pinning System
import { iconSvg } from '/icons.js';

export const PIN_STORAGE_KEY = 'chipcad_pinned_tools';

export const DEFAULT_PINNED = [
  'select', 'line', 'rect', 'circle', 'arc',
  'push_pull', 'offset', 'move', 'rotate', 'scale',
  'tape', 'dim', 'eraser',
];

export const TOOL_GROUPS = [
  {
    id: 'grp-select',
    label: 'Select',
    icon: 'select',
    tools: [
      { id: 'select', name: 'Select', key: 'Space', desc: 'Select parts, faces, or inspect properties' },
      { id: 'eraser', name: 'Eraser', key: 'E', desc: 'Click or drag-sweep to delete sketches, guides, dims, or parts' },
      { id: 'paint', name: 'Paint Bucket', key: 'B', desc: 'Apply colors and wood/metal materials to parts' },
    ],
  },
  {
    id: 'grp-draw2d',
    label: 'Draw 2D',
    icon: 'line',
    tools: [
      { id: 'line', name: 'Line', key: 'L', desc: 'Draw straight edges with RGB axis lock & closed-loop detection' },
      { id: 'rect', name: 'Rectangle', key: 'R', desc: '2-corner rectangle on ground or any planar face' },
      { id: 'rot_rect', name: 'Rotated Rect', key: 'Shift+R', desc: '3-click angled rectangle at any orientation' },
      { id: 'circle', name: 'Circle', key: 'C', desc: 'Center + radius circle on ground or any face' },
      { id: 'polygon', name: 'Polygon', key: 'Shift+C', desc: 'Regular N-sided polygon (type 6s, 8s, etc.)' },
      { id: 'arc', name: 'Arc', key: 'A', desc: '2-Point, 3-Point, or Center-Point arc' },
      { id: 'spline', name: 'Spline', key: 'K', desc: 'Smooth Catmull-Rom cubic spline curve' },
      { id: 'slot', name: 'Slot', key: '', desc: 'Straight or arc stadium slot, extrudable via Push/Pull' },
      { id: 'ellipse', name: 'Ellipse', key: '', desc: 'Interactive 2D ellipse sketch' },
      { id: 'rounded_rect', name: 'Rounded Rect', key: '', desc: 'Rectangle with parametric corner radius' },
    ],
  },
  {
    id: 'grp-sketch-mod',
    label: 'Sketch',
    icon: 'offset',
    tools: [
      { id: 'offset', name: 'Offset', key: 'F', desc: 'Offset any 2D sketch or face loop inward or outward' },
      { id: 'sketch_fillet', name: '2D Fillet / Chamfer', key: '', desc: 'Round or bevel corners of a 2D sketch loop' },
      { id: 'mirror_2d', name: 'Mirror 2D', key: '', desc: 'Mirror active 2D sketch across U/V axis or line' },
      { id: 'sketch_pattern', name: 'Sketch Pattern', key: '', desc: 'Linear grid or circular array of a 2D sketch' },
      { id: 'construction_toggle', name: 'Construction Toggle', key: '', desc: 'Toggle sketch between solid profile and dashed guide' },
      { id: 'constraints', name: 'Sketch Constraints', key: '', desc: 'Horizontal, Vertical, Equal, Parallel, Perpendicular, Concentric, Fix' },
      { id: 'project_intersect', name: 'Project / Intersect', key: '', desc: 'Project 3D part face boundary onto active sketch plane' },
    ],
  },
  {
    id: 'grp-create3d',
    label: 'Create 3D',
    icon: 'push_pull',
    tools: [
      { id: 'push_pull', name: 'Push / Pull', key: 'P', desc: 'Extrude, Join, Cut, or create New Part from any face or sketch' },
      { id: 'follow_me', name: 'Follow Me / Sweep', key: 'Shift+F', desc: 'Sweep a 2D profile along a 3D line/arc/spline path' },
      { id: 'revolve', name: 'Revolve', key: '', desc: 'Revolve a closed 2D profile around an axis (up to 360°)' },
      { id: 'loft', name: 'Loft', key: '', desc: 'Blend smoothly between 2 or more 2D sketch profiles' },
      { id: 'text_tool', name: 'Text / 3D Text', key: '', desc: 'Place 2D callout labels or extruded 3D text geometry' },
    ],
  },
  {
    id: 'grp-solid-mod',
    label: 'Modify 3D',
    icon: 'fillet',
    tools: [
      { id: 'fillet', name: 'Fillet', key: 'G', desc: 'Round real B-Rep edges with exact radius' },
      { id: 'chamfer', name: 'Chamfer', key: 'Shift+G', desc: 'Bevel real B-Rep edges with exact distance' },
      { id: 'shell', name: 'Shell / Thicken', key: '', desc: 'Hollow out a solid part to a specified wall thickness' },
      { id: 'hole_wizard', name: 'Hole Wizard', key: '', desc: 'Simple, Counterbore, Countersink, and Tapped standard holes' },
      { id: 'woodwork_joints', name: 'Woodwork Joints', key: '', desc: 'CNC Dogbone reliefs, Finger Joints, and Tab & Slot joinery' },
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
      { id: 'scale', name: 'Scale / Mirror', key: 'S', desc: '26-handle 3D cage, target dimension, or -1 mirror' },
      { id: 'mirror_3d', name: 'Mirror 3D', key: '', desc: 'Mirror selected part(s) across X/Y/Z or custom plane' },
      { id: 'pattern_3d', name: 'Pattern 3D', key: '', desc: 'Linear, Circular, or Path 3D part arrays' },
      { id: 'align', name: 'Align', key: '', desc: 'Snap source face of Part A flush onto target face of Part B' },
      { id: 'assemblies', name: 'Assemblies & Mates', key: '', desc: 'Group parts & test Rigid, Revolute (hinge), and Slider mates' },
    ],
  },
  {
    id: 'grp-measure',
    label: 'Measure',
    icon: 'tape',
    tools: [
      { id: 'tape', name: 'Tape Measure', key: 'T', desc: 'Measure distances and pull persistent construction guide lines' },
      { id: 'dim', name: 'Dimension', key: 'D', desc: 'Place clickable linear, radius, and diameter callouts' },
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
      { id: 'dxf_svg', name: 'DXF / SVG I/O', key: '', desc: 'Import 2D DXF/SVG as sketches or export faces/projections for CNC' },
      { id: 'mesh_slicer', name: 'Mesh & Slicer', key: '', desc: 'Import STL/OBJ meshes or send 3MF/STL directly to your slicer' },
      { id: 'parameters', name: 'Parameters & Configs', key: '', desc: 'Named variables, math expressions, and switchable configurations' },
      { id: 'drawings', name: '2D Shop Drawings', key: '', desc: 'Auto orthographic Top/Front/Right/Iso sheets, BOM & SVG/PDF print' },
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
        return arr.filter(id => TOOL_MAP.has(id));
      }
    }
  } catch {}
  return [...DEFAULT_PINNED];
}

function savePinnedTools() {
  try {
    localStorage.setItem(PIN_STORAGE_KEY, JSON.stringify(pinnedTools));
  } catch {}
}

export function resetPinnedTools() {
  pinnedTools = [...DEFAULT_PINNED];
  savePinnedTools();
  renderToolbar();
}

export function togglePinTool(toolId) {
  if (!TOOL_MAP.has(toolId)) return;
  const idx = pinnedTools.indexOf(toolId);
  if (idx >= 0) {
    pinnedTools.splice(idx, 1);
  } else {
    pinnedTools.push(toolId);
  }
  savePinnedTools();
  renderToolbar();
}

export function closeAllGroupDropdowns() {
  openGroupId = null;
  document.querySelectorAll('.cad-dropdown-panel').forEach(p => p.classList.add('hidden'));
  document.querySelectorAll('.cad-group-btn').forEach(b => b.classList.remove('open'));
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

    for (const t of g.tools) {
      const isPinned = pinnedTools.includes(t.id);
      const row = document.createElement('div');
      row.className = 'cad-dd-item' + (t.id === currentTool ? ' active' : '');
      row.dataset.tool = t.id;
      row.title = t.desc;

      const mainBtn = document.createElement('button');
      mainBtn.className = 'cad-dd-main';
      mainBtn.innerHTML = `
        <span class="cad-dd-ico">${iconSvg(t.id, 18)}</span>
        <span class="cad-dd-text">
          <span class="cad-dd-name">${t.name}${t.key ? ` <kbd class="cad-kbd">${t.key}</kbd>` : ''}</span>
          <span class="cad-dd-desc">${t.desc}</span>
        </span>
      `;
      mainBtn.onclick = (e) => {
        e.stopPropagation();
        closeAllGroupDropdowns();
        window.ChipCAD?.setTool?.(t.id);
      };

      const pinBtn = document.createElement('button');
      pinBtn.className = 'cad-pin-btn' + (isPinned ? ' pinned' : '');
      pinBtn.title = isPinned ? 'Unpin from quick bar' : 'Pin to quick bar';
      pinBtn.innerHTML = iconSvg(isPinned ? 'pin_filled' : 'pin', 14);
      pinBtn.onclick = (e) => {
        e.stopPropagation();
        togglePinTool(t.id);
      };

      row.appendChild(mainBtn);
      row.appendChild(pinBtn);
      list.appendChild(row);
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

  // 2. Render Pinned Quick-Access Bar
  pinnedHost.innerHTML = '';
  for (const tid of pinnedTools) {
    const t = TOOL_MAP.get(tid);
    if (!t) continue;
    const btn = document.createElement('button');
    btn.className = 'cad-pin-tool' + (tid === currentTool ? ' active' : '');
    btn.dataset.tool = tid;
    btn.title = `${t.name}${t.key ? ' (' + t.key + ')' : ''} — ${t.desc}`;
    btn.innerHTML = `<span class="cad-ico">${iconSvg(tid, 17)}</span><span class="cad-pin-lbl">${t.name.split(' ')[0]}</span>`;
    btn.onclick = () => {
      closeAllGroupDropdowns();
      window.ChipCAD?.setTool?.(tid);
    };
    pinnedHost.appendChild(btn);
  }
}

export function initToolbar() {
  renderToolbar();
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.cad-group-wrap')) closeAllGroupDropdowns();
  });
  document.getElementById('btn-reset-toolbar')?.addEventListener('click', () => {
    resetPinnedTools();
    window.ChipCAD?.showToast?.('Reset pinned toolbar to defaults');
  });
}
