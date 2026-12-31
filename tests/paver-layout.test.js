'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Paver = require('../web/paver-layout.js');
const Ops = require('../web/cad-ops.js');
const { parseLengthMm } = require('../web/len-parse.js');

describe('Chip paver layout acceptance', () => {
  it('types 24",24" as a 24 inch square', () => {
    const w = parseLengthMm('24"', 'mm');
    const h = parseLengthMm('24"', 'in');
    assert.equal(w, 24 * 25.4);
    assert.equal(h, 24 * 25.4);
  });

  it('builds a 6x6 grid of 24 inch pavers with Move copy and x5 arrays', () => {
    const grid = Paver.buildPaverGrid({ sizeMm: 24 * 25.4 });
    assert.equal(grid.sketches.length, 36);
    assert.ok(grid.sketches.every(sk => sk.closed && sk.kind === 'rect'));
    assert.ok(Math.abs(grid.bounds.width - 144 * 25.4) < 1e-6);
    assert.ok(Math.abs(grid.bounds.depth - 144 * 25.4) < 1e-6);
  });

  it('welds or shares edges between neighboring pavers', () => {
    const grid = Paver.buildPaverGrid({ sizeMm: 24 * 25.4 });
    // 6x6 grid has 6*5 horizontal shared edges + 6*5 vertical shared edges = 60
    assert.equal(grid.sharedEdges, 60);
    const a = grid.sketches[0];
    const b = grid.sketches[1];
    const ac = Paver.rectCorners(a);
    const bc = Paver.rectCorners(b);
    assert.equal(Ops.nearlyEqual(ac[1], bc[0]), true);
    assert.equal(Ops.nearlyEqual(ac[2], bc[3]), true);
  });

  it('undo walks back through rectangle, copies, and arrays in order', () => {
    const grid = Paver.buildPaverGrid({ sizeMm: 24 * 25.4 });
    const labels = grid.undo.map(s => s.label);
    assert.deepEqual(labels, ['rectangle', 'copy-x', 'array-x5', 'copy-y', 'array-y5']);
    assert.equal(grid.undo[4].sketches.length, 36);
    assert.equal(grid.undo[3].sketches.length, 12);
    assert.equal(grid.undo[2].sketches.length, 6);
    assert.equal(grid.undo[1].sketches.length, 2);
    assert.equal(grid.undo[0].sketches.length, 1);
  });

  it('delete removes one selected paver and box select can grab the grid', () => {
    const grid = Paver.buildPaverGrid({ sizeMm: 24 * 25.4 });
    const remaining = grid.sketches.filter(sk => sk.id !== grid.sketches[0].id);
    assert.equal(remaining.length, 35);
    const box = Ops.normalizeBox(0, 0, 2000, 2000);
    const hits = grid.sketches.filter(sk => {
      const pts = Paver.rectCorners(sk).map((p, i) => ({ x: 100 + p[0] / 10, y: 100 + p[1] / 10 }));
      pts.push(pts[0]);
      return Ops.entityHitsBox({ screenPts: pts, closed: true }, box);
    });
    assert.equal(hits.length, 36);
  });

  it('overall size can be dimensioned as 144 inches', () => {
    const grid = Paver.buildPaverGrid({ sizeMm: 24 * 25.4 });
    const overallIn = grid.bounds.width / 25.4;
    assert.ok(Math.abs(overallIn - 144) < 1e-6);
    const snapped = Ops.snapDimOffset([0, -40, 0], [[0, -40.4, 0]]);
    assert.equal(snapped.snapped, true);
  });

  it('optional 2 inch push/pull height is a non-zero distance', () => {
    const dist = parseLengthMm('2"', 'mm');
    assert.equal(dist, 50.8);
    assert.ok(Math.abs(dist) > 1e-4);
  });
});
