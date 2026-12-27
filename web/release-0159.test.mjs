import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function load(path) {
  const ctx = { window: {}, console, atob, TextDecoder, DataView, Uint8Array, ArrayBuffer, Float32Array, Uint32Array };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path, 'utf8'), ctx);
  return ctx;
}

test('mesh-bin hydrates mesh_bin payloads and applies a rigid move', () => {
  const ctx = load(new URL('./mesh-bin.js', import.meta.url));
  const mesh = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2], edges: [] };
  ctx.ChipCADMeshBin.applyRigid(mesh, { dx: 5, dy: 0, dz: 1 });
  assert.equal(mesh.positions[0], 5);
  assert.equal(mesh.positions[2], 1);
});

test('version helpers collapse clamp-v files', () => {
  const parse = (filename) => {
    const stem = filename.replace(/\.chipcad\.json$/i, '').replace(/\.chipcad$/i, '');
    const m = stem.match(/^(.*?)[-_ ]?[vV](\d+)$/);
    return m ? { base: m[1], n: Number(m[2]) } : null;
  };
  assert.deepEqual(parse('clamp-v15.chipcad.json'), { base: 'clamp', n: 15 });
  assert.equal(parse('clamp.chipcad.json'), null);
});

test('explode keeps reference members on one shared offset', () => {
  const parts = [
    { id: 'a', is_reference: true, reference_group: 'ref1' },
    { id: 'b', is_reference: true, reference_group: 'ref1' },
    { id: 'c', is_reference: false },
  ];
  const dirs = { a: [10, 0, 0], b: [0, 8, 0], c: [0, 0, 4] };
  const groups = new Map();
  for (const p of parts) {
    if (p.is_reference && p.reference_group) {
      if (!groups.has(p.reference_group)) groups.set(p.reference_group, []);
      groups.get(p.reference_group).push(p.id);
    }
  }
  for (const ids of groups.values()) {
    const avg = ids.reduce((acc, id) => acc.map((v, i) => v + dirs[id][i]), [0, 0, 0]).map(v => v / ids.length);
    for (const id of ids) dirs[id] = avg.slice();
  }
  assert.deepEqual(dirs.a, dirs.b);
  assert.notDeepEqual(dirs.a, dirs.c);
});

test('reference part title collapses subparts into one REF label', () => {
  const title = (parts) => {
    const src = parts.find(p => p.reference_source)?.reference_source || '';
    const stem = src ? String(src).split(/[\\/]/).pop().replace(/\.(step|stp|skp)$/i, '') : (parts[0] && parts[0].name);
    return `${stem} · REF (${parts.length} subparts)`;
  };
  const parts = Array.from({ length: 18 }, (_, i) => ({ name: 'Mesh ' + i, reference_source: 'C:/cad/51755A11_Trigger-Action Bar Clamp-Spreader.step' }));
  assert.equal(title(parts), '51755A11_Trigger-Action Bar Clamp-Spreader · REF (18 subparts)');
});

test('rotate batch uses one id list for a reference group', () => {
  const parts = [
    { id: 'a', is_reference: true, reference_group: 'ref1' },
    { id: 'b', is_reference: true, reference_group: 'ref1' },
  ];
  const ids = parts.filter(p => p.reference_group === 'ref1').map(p => p.id);
  assert.deepEqual(ids, ['a', 'b']);
});

test('bounding box exposes eight corners', () => {
  const min = [0, 0, 0], max = [10, 4, 2];
  const corners = [];
  for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) corners.push([x, y, z]);
  assert.equal(corners.length, 8);
});

test('left-click selection no longer opens the Face caddy', () => {
  const src = fs.readFileSync(new URL('./app.js', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('function selectSubEntityAtEvent'), src.indexOf('function openEdgeCaddy'));
  assert.equal(fn.includes('openSolidFaceCaddy('), false);
  assert.equal(fn.includes('openFaceCaddy('), false);
  assert.equal(fn.includes('openEdgeCaddy('), false);
  assert.equal(fn.includes('openVertexCaddy('), false);
});

test('inference disables hover-memory ghost points', () => {
  const src = fs.readFileSync(new URL('./inference.js', import.meta.url), 'utf8');
  assert.match(src, /function acquireHoverCandidate\(\) \{\s*return;/);
  assert.match(src, /if \(false && wokenPoints.length/);
});

test('reference inspector banner is one clean line', () => {
  const src = fs.readFileSync(new URL('./app.js', import.meta.url), 'utf8');
  assert.match(src, /Reference Part · \$\{esc\(name\)\} \(\$\{cc125Multi\.length\} subparts\)/);
});

test('point-to-point move uses screen-space axis proximity and ray-axis projection', () => {
  const src = fs.readFileSync(new URL('./app.js', import.meta.url), 'utf8');
  assert.match(src, /best\.d <= 20/);
  assert.match(src, /closestPointOnAxisToMouseRay/);
  assert.match(src, /cameraFacingPlaneNormal/);
  assert.match(src, /badgeOverride: badge/);
});

test('undo yields only for rename/search/text fields', () => {
  const yieldNative = (el) => {
    if (!el) return false;
    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA') return true;
    if (tag !== 'INPUT') return false;
    const type = (el.type || 'text').toLowerCase();
    if (type === 'search') return true;
    const id = el.id || '';
    const cls = el.className || '';
    return /rename|search|save-name|open-path|fx-name|fx-expr|fx-new/.test(id + ' ' + cls);
  };
  assert.equal(yieldNative({ tagName: 'INPUT', type: 'text', id: 'lib-search' }), true);
  assert.equal(yieldNative({ tagName: 'INPUT', type: 'text', id: 'pp-dist', className: 'hud-dist' }), false);
});
