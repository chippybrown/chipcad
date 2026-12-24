// Tool families and pin migration. Kept free of DOM so node tests can import it.

export const DEFAULT_PINNED = [
  'select', 'line', 'rect', 'circle',
  'push_pull', 'offset', 'move', 'rotate', 'scale',
  'tape', 'dim', 'text_tool', 'eraser', 'trim', 'extend',
];

export const TOOL_FAMILIES = [
  { id: 'line', label: 'Line / Curve', members: ['line', 'arc', 'spline'] },
  { id: 'rect', label: 'Rectangle', members: ['rect', 'center_rect', 'rot_rect', 'rounded_rect'] },
  { id: 'circle', label: 'Circle', members: ['circle', 'circle_2pt', 'circle_3pt', 'polygon', 'ellipse', 'slot'] },
  { id: 'fillet', label: 'Fillet', members: ['fillet', 'chamfer'] },
  { id: 'sketch_fillet', label: 'Corner Fillet / Chamfer', members: ['sketch_fillet'] },
  { id: 'mirror_2d', label: 'Mirror Profile', members: ['mirror_2d', 'sketch_pattern'] },
  { id: 'construction_toggle', label: 'Construction', members: ['construction_toggle', 'project_intersect'] },
  { id: 'scale', label: 'Scale', members: ['scale', 'mirror_3d'] },
  { id: 'text_tool', label: 'Text', members: ['text_tool', 'text_screen', 'text_3d'] },
];

export function familyOf(toolId) {
  return TOOL_FAMILIES.find(f => f.members.includes(toolId)) || null;
}

export function familyHead(toolId) {
  const fam = familyOf(toolId);
  return fam ? fam.id : toolId;
}

export function familyVariants(familyId) {
  const fam = TOOL_FAMILIES.find(f => f.id === familyId);
  return fam ? fam.members.filter(id => id !== familyId) : [];
}

export function migratePinnedTools(arr, knownIds) {
  const known = knownIds ? new Set(knownIds) : null;
  const out = [];
  const variantPatch = {};
  for (const id of arr || []) {
    const head = familyHead(id);
    if (known && !known.has(head) && !known.has(id)) continue;
    if (!out.includes(head)) out.push(head);
    if (head !== id) variantPatch[head] = id;
  }
  if (out.length && (!out.includes('trim') || !out.includes('extend'))) {
    const at = out.indexOf('eraser');
    let insertAt = at >= 0 ? at + 1 : out.length;
    if (!out.includes('trim')) { out.splice(insertAt, 0, 'trim'); insertAt += 1; }
    if (!out.includes('extend')) out.splice(insertAt, 0, 'extend');
  }
  return { pins: out.length ? out : [...DEFAULT_PINNED], variantPatch };
}
