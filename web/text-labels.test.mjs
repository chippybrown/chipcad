import { readFileSync } from 'node:fs';
import { createContext, runInNewContext } from 'node:vm';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const dir = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(dir, 'text-labels.js'), 'utf8');
const sandbox = { console, module: { exports: {} } };
sandbox.globalThis = sandbox;
createContext(sandbox);
runInNewContext(src, sandbox);
const Core = sandbox.ChipCADTextLabelsCore;
assert.ok(Core, 'core helpers exported');

assert.equal(Core.defaultLabelText({ kind: 'vertex', point: [10, 20, 30] }, 'mm'), '(10 mm, 20 mm, 30 mm)');
assert.equal(Core.defaultLabelText({ kind: 'edge', a: [0, 0, 0], b: [25.4, 0, 0] }, 'in'), '1"');
assert.equal(Core.defaultLabelText({ kind: 'face', area: 100 }, 'mm'), '100 mm²');
assert.equal(Core.defaultLabelText({ kind: 'part', name: 'Left Side' }, 'mm'), 'Left Side');

assert.equal(Core.ARROW_STYLES.join(','), 'none,closed,open,dot,slash,tick');
assert.equal(Core.normalizeArrow('OPEN'), 'open');
assert.equal(Core.normalizeArrow('nope'), 'closed');
assert.equal(Core.normalizeSettings({ fontSize: 99, arrow: 'dot' }).fontSize, 48);
assert.equal(Core.normalizeSettings({ fontSize: 2 }).fontSize, 8);

const saved = Core.serializeLabels([{
  id: 'tl_1', text: 'Start here\nsecond line', kind: 'edge', partId: 'part_1',
  anchor: [1, 2, 3], textPos: [4, 5, 6], leader: true, arrow: 'tick', pin: '3d', fontSize: 16,
}], Core.DEFAULT_SETTINGS);
assert.equal(saved.length, 1);
assert.equal(saved[0].text, 'Start here\nsecond line');
assert.equal(saved[0].arrow, 'tick');
assert.equal(saved[0].pin, '3d');

const state = {
  parts: [{
    id: 'part_1', name: 'Shelf',
    bbox_min: [0, 0, 0], bbox_max: [100, 40, 20],
    faces: [{ index: 2, area: 4000, centroid: [50, 20, 20] }],
  }],
};
const faceLabel = Core.normalizeLabel({
  id: 'f', kind: 'face', partId: 'part_1', faceIndex: 2, anchor: [0, 0, 0],
}, Core.DEFAULT_SETTINGS);
assert.equal(Core.resolveAnchor(faceLabel, state, null).join(','), '50,20,20');

const moved = {
  parts: [{
    id: 'part_1', name: 'Shelf',
    bbox_min: [10, 0, 0], bbox_max: [110, 40, 20],
    faces: [{ index: 2, area: 4000, centroid: [60, 20, 20] }],
  }],
};
assert.equal(Core.resolveAnchor(faceLabel, moved, null).join(','), '60,20,20');

const partLabel = Core.normalizeLabel({
  id: 'p', kind: 'part', partId: 'part_1', anchor: [0, 0, 0],
}, Core.DEFAULT_SETTINGS);
assert.equal(Core.resolveAnchor(partLabel, moved, null).join(','), '60,20,10');

const cache = {
  endpoints: [{ partId: 'part_1', key: 'v1', pos: { x: 10, y: 0, z: 20 } }],
  segments: [{ partId: 'part_1', edgeKey: 'e1', a: { x: 10, y: 0, z: 0 }, b: { x: 10, y: 40, z: 0 } }],
};
const vLabel = Core.normalizeLabel({
  id: 'v', kind: 'vertex', partId: 'part_1', vertexKey: 'v1', anchor: [0, 0, 0],
}, Core.DEFAULT_SETTINGS);
assert.equal(Core.resolveAnchor(vLabel, moved, cache).join(','), '10,0,20');

const eLabel = Core.normalizeLabel({
  id: 'e', kind: 'edge', partId: 'part_1', edgeKey: 'e1', edgeT: 0.25, anchor: [0, 0, 0],
}, Core.DEFAULT_SETTINGS);
assert.equal(Core.resolveAnchor(eLabel, moved, cache).join(','), '10,10,0');

const sheet = Core.projectLabelForSheet({ anchor: [10, 20, 30] }, 'front', { cx: 0, cy: 0, cz: 0 });
assert.equal(sheet.join(','), '10,30');

sandbox.document = { body: { classList: { contains: (c) => c === 'cv-hide-labels' } } };
assert.equal(Core.labelsVisible(), false);
sandbox.document.body.classList.contains = () => false;
sandbox.ChipCADViews = { getState: () => ({ labels: false }) };
assert.equal(Core.labelsVisible(), false);
sandbox.ChipCADViews.getState = () => ({ labels: true });
assert.equal(Core.labelsVisible(), true);

const toolbar = readFileSync(join(dir, 'toolbar.js'), 'utf8');
assert.match(toolbar, /id: 'text_tool', variants: \['text_screen', 'text_3d'\]/);
assert.match(toolbar, /name: 'Leader Label'/);
assert.match(toolbar, /name: 'Screen Text'/);
assert.match(toolbar, /name: '3D Text'/);

const icons = readFileSync(join(dir, 'icons.js'), 'utf8');
assert.match(icons, /text_tool: '.*callout|text_tool: '.*M9 4\.5h11\.2/);
assert.match(icons, /text_3d: '.*M5\.2 19\.2L11\.2 4\.8/);
assert.doesNotMatch(icons, /text_tool: '.*M4 6h16/);

console.log('text-labels tests passed');
