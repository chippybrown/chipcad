import {
  migratePinnedTools, familyHead, DEFAULT_PINNED,
} from './tool-families.js';

let failed = 0;
function check(cond, label) {
  if (!cond) { failed++; console.error(label); }
}

check(familyHead('polygon') === 'circle', 'polygon belongs to circle family');
check(familyHead('center_rect') === 'rect', 'center rectangle belongs to rectangle family');
check(familyHead('arc') === 'line', 'arc belongs to line family');
check(familyHead('spline') === 'line', 'spline belongs to line family');
check(familyHead('slot') === 'circle', 'slot belongs to circle family');
check(familyHead('chamfer') === 'fillet', 'chamfer belongs to fillet family');
check(familyHead('sketch_pattern') === 'mirror_2d', 'pattern belongs to mirror family');
check(familyHead('project_intersect') === 'construction_toggle', 'project edge belongs to construction family');
check(familyHead('text_screen') === 'text_tool', 'screen text belongs to the Text family');
check(familyHead('text_3d') === 'text_tool', '3D text belongs to the Text family');
check(familyHead('artwork_vcarve') === 'artwork_vcarve', 'artwork stays its own tool');

const migrated = migratePinnedTools(['select', 'polygon', 'center_rect', 'arc', 'circle', 'rect']);
check(migrated.pins.join(',') === 'select,circle,rect,line,trim,extend', 'variant pins collapse to one family each, in first-seen order: ' + migrated.pins.join(','));
check(migrated.variantPatch.circle === 'polygon', 'pinning polygon remembers polygon as the circle default');
check(migrated.variantPatch.rect === 'center_rect', 'pinning center rect remembers that variant');
check(migrated.variantPatch.line === 'arc', 'pinning arc remembers arc as the line default');

const empty = migratePinnedTools([]);
check(empty.pins.join(',') === DEFAULT_PINNED.join(','), 'empty pin list falls back to defaults');

if (failed) {
  console.error(failed + ' toolbar family tests failed');
  process.exit(1);
}
console.log('toolbar family tests passed');
