'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Edit = require('../web/curve-edit.js');

describe('ChipCAD curve edit', () => {
  it('builds tangent handles for each spline fit point', () => {
    const ctrl = [[0, 0], [10, 8], [20, 0]];
    const tans = Edit.catmullTangents(ctrl, false);
    assert.equal(tans.length, 3);
    assert.ok(Math.hypot(tans[1].out[0] - tans[1].in[0], tans[1].out[1] - tans[1].in[1]) > 0.1);
  });

  it('rebuilds cubics from fit points and tangent handles', () => {
    const ctrl = [[0, 0], [10, 0]];
    const tans = [
      { in: [-2, 0], out: [2, 3] },
      { in: [8, 3], out: [12, 0] },
    ];
    const segs = Edit.cubicsFromFitTangents(ctrl, tans, false);
    assert.equal(segs.length, 1);
    assert.deepEqual(segs[0].p1, [2, 3]);
    assert.deepEqual(segs[0].p2, [8, 3]);
  });

  it('inserts a fit point and can delete it again', () => {
    const ctrl = [[0, 0], [10, 0], [20, 0]];
    const inserted = Edit.insertFitPoint(ctrl, null, 1, [5, 4]);
    assert.equal(inserted.ctrl.length, 4);
    assert.deepEqual(inserted.ctrl[1], [5, 4]);
    const deleted = Edit.deleteFitPoint(inserted.ctrl, 1, false);
    assert.equal(deleted.length, 3);
    assert.equal(Edit.deleteFitPoint([[0, 0], [1, 0]], 0, false), null);
  });

  it('extracts ellipse fit points and tangent handles from cubics', () => {
    const k = 0.5522847498;
    const segs = [
      { kind: 'cubic', p0: [10, 0], p1: [10, 5 * k], p2: [5 * k, 5], p3: [0, 5] },
      { kind: 'cubic', p0: [0, 5], p1: [-5 * k, 5], p2: [-10, 5 * k], p3: [-10, 0] },
      { kind: 'cubic', p0: [-10, 0], p1: [-10, -5 * k], p2: [-5 * k, -5], p3: [0, -5] },
      { kind: 'cubic', p0: [0, -5], p1: [5 * k, -5], p2: [10, -5 * k], p3: [10, 0] },
    ];
    const fit = Edit.fitFromCubics(segs);
    assert.equal(fit.closed, true);
    assert.equal(fit.ctrl.length, 4);
    assert.equal(fit.tangents.length, 4);
  });

  it('returns arc start, bulge, end, and center fit points', () => {
    const fit = Edit.arcFitPoints({ kind: 'arc', center: [0, 0], radius: 10, start: 0, sweep: Math.PI });
    assert.ok(Math.abs(fit.start[0] - 10) < 1e-6);
    assert.ok(Math.abs(fit.mid[1] - 10) < 1e-6);
    assert.ok(Math.abs(fit.end[0] + 10) < 1e-6);
    assert.deepEqual(fit.center, [0, 0]);
  });
});
