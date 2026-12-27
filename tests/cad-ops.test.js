'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Ops = require('../web/cad-ops.js');

describe('axis inference snap tolerance', () => {
  it('captures only within about 2 degrees of an axis', () => {
    const on = Ops.inferAxisFromDelta([100, 2.5, 0]); // ~1.4 degrees
    const off = Ops.inferAxisFromDelta([100, 8, 0]);
    const far = Ops.inferAxisFromDelta([100, 25, 0]); // ~14 degrees, the old sticky cone
    assert.equal(on, 'x');
    assert.equal(off, null);
    assert.equal(far, null);
  });

  it('releases as soon as the cursor leaves the tight cone', () => {
    assert.equal(Ops.inferAxisFromDelta([50, 0.4, 0]), 'x');
    assert.equal(Ops.inferAxisFromDelta([50, 3.0, 0]), null);
  });

  it('Shift/force still locks to the nearest axis', () => {
    assert.equal(Ops.inferAxisFromDelta([100, 25, 0], { force: true }), 'x');
    assert.equal(Ops.inferAxisFromDelta([8, 100, 0], { force: true }), 'y');
  });
});

describe('endpoint welding and face creation', () => {
  it('welds coincident endpoints from separately drawn lines', () => {
    const segs = [
      { a: [0, 0, 0], b: [40, 0, 0] },
      { a: [40.1, 0.05, 0], b: [40, 30, 0] },
      { a: [40, 30, 0], b: [0, 30, 0] },
      { a: [0.05, 30, 0], b: [0, 0.1, 0] },
    ];
    const welded = Ops.weldSegments(segs);
    assert.equal(welded.verts.length, 4);
    assert.equal(welded.edges.length, 4);
    const loops = Ops.findClosedLoops(segs);
    assert.equal(loops.length, 1);
    assert.equal(loops[0].points.length, 4);
    assert.equal(loops[0].closed, true);
  });

  it('does not create zero-length segments', () => {
    const welded = Ops.weldSegments([
      { a: [0, 0, 0], b: [0.05, 0, 0] },
      { a: [0, 0, 0], b: [10, 0, 0] },
    ]);
    assert.equal(welded.edges.length, 1);
    assert.equal(Ops.isZeroLength([1, 1, 1], [1.05, 1, 1]), true);
  });

  it('snaps a new endpoint onto an existing vertex', () => {
    const snapped = Ops.snapToExisting([10.1, 0, 0], [[0, 0, 0], [10, 0, 0]]);
    assert.deepEqual(snapped, [10, 0, 0]);
  });

  it('finds a vertical face from a closed coplanar loop', () => {
    const faces = Ops.planarFacesAny([
      { a: [0, 0, 0], b: [24, 0, 0] },
      { a: [24, 0, 0], b: [24, 18, 0] },
      { a: [24, 18, 0], b: [0, 18, 0] },
      { a: [0, 18, 0], b: [0, 0, 0] },
      { a: [0, 0, 0], b: [0, 0, 30] },
      { a: [0, 0, 30], b: [24, 0, 30] },
      { a: [24, 0, 30], b: [24, 0, 0] },
    ]);
    assert.equal(faces.length, 2);
  });

  it('splits a rectangle when a line is drawn across the face', () => {
    const faces = Ops.planarFaces([
      { a: [0, 0, 0], b: [40, 0, 0] },
      { a: [40, 0, 0], b: [40, 30, 0] },
      { a: [40, 30, 0], b: [0, 30, 0] },
      { a: [0, 30, 0], b: [0, 0, 0] },
      { a: [0, 15, 0], b: [40, 15, 0] },
    ]);
    assert.equal(faces.length, 2);
    assert.equal(faces.every(f => f.points.length === 4 && f.holes.length === 0), true);
  });

  it('keeps an inner rectangle as its own face and records the hole', () => {
    const faces = Ops.planarFaces([
      { a: [0, 0, 0], b: [40, 0, 0] },
      { a: [40, 0, 0], b: [40, 30, 0] },
      { a: [40, 30, 0], b: [0, 30, 0] },
      { a: [0, 30, 0], b: [0, 0, 0] },
      { a: [10, 8, 0], b: [25, 8, 0] },
      { a: [25, 8, 0], b: [25, 20, 0] },
      { a: [25, 20, 0], b: [10, 20, 0] },
      { a: [10, 20, 0], b: [10, 8, 0] },
    ]);
    assert.equal(faces.length, 2);
    const outer = faces.find(f => f.holes.length === 1);
    const inner = faces.find(f => f.holes.length === 0);
    assert.ok(outer);
    assert.ok(inner);
  });
});

describe('Esc commits a line chain', () => {
  it('keeps completed segments and drops only the rubber band', () => {
    const pts = [[0, 0], [10, 0], [10, 8]];
    const esc = Ops.lineChainCommit(pts, 'escape');
    const enter = Ops.lineChainCommit(pts, 'enter');
    assert.equal(esc.commit, true);
    assert.equal(esc.exitTool, true);
    assert.equal(esc.dropRubberBand, true);
    assert.deepEqual(esc.keep, pts);
    assert.deepEqual(enter.keep, pts);
  });

  it('does not commit a chain with fewer than two points', () => {
    assert.equal(Ops.lineChainCommit([[0, 0]], 'escape').commit, false);
  });
});

describe('box select window and crossing', () => {
  const big = {
    id: 'big',
    closed: true,
    screenPts: [{ x: 10, y: 10 }, { x: 200, y: 10 }, { x: 200, y: 120 }, { x: 10, y: 120 }],
  };
  const small = {
    id: 'small',
    closed: true,
    screenPts: [{ x: 80, y: 40 }, { x: 110, y: 40 }, { x: 110, y: 70 }, { x: 80, y: 70 }],
  };
  const line = {
    id: 'ln',
    closed: false,
    screenPts: [{ x: 5, y: 50 }, { x: 40, y: 50 }],
  };

  it('left-to-right window selects only fully enclosed entities', () => {
    const box = Ops.normalizeBox(0, 0, 220, 140);
    assert.equal(box.mode, 'window');
    assert.equal(Ops.entityHitsBox(big, box), true);
    assert.equal(Ops.entityHitsBox(small, box), true);
    const tight = Ops.normalizeBox(70, 30, 120, 80);
    assert.equal(Ops.entityHitsBox(small, tight), true);
    assert.equal(Ops.entityHitsBox(big, tight), false);
  });

  it('right-to-left crossing selects anything the marquee touches', () => {
    const box = Ops.normalizeBox(120, 80, 70, 30);
    assert.equal(box.mode, 'crossing');
    assert.equal(Ops.entityHitsBox(small, box), true);
    assert.equal(Ops.entityHitsBox(big, box), true);
    assert.equal(Ops.entityHitsBox(line, box), false);
  });
});

describe('dimension offset snapping', () => {
  it('snaps a pulled offset onto a neighboring dimension offset', () => {
    const hit = Ops.snapDimOffset([0, -15.2, 0], [[0, -14, 0], [12, 0, 0]]);
    assert.equal(hit.snapped, true);
    assert.ok(Math.abs(hit.offset[1] + 14) < 1e-6);
  });

  it('leaves the offset free when nothing is close', () => {
    const miss = Ops.snapDimOffset([0, -30, 0], [[0, -14, 0]]);
    assert.equal(miss.snapped, false);
  });
});

describe('trim and extend', () => {
  it('trims a line back to the nearest intersection on the clicked side', () => {
    const line = { a: [0, 0, 0], b: [40, 0, 0] };
    const cutters = [{ a: [20, -10, 0], b: [20, 10, 0] }];
    const trimmed = Ops.trimSegment(line, 0.8, cutters);
    assert.ok(trimmed);
    assert.ok(Math.abs(trimmed.b[0] - 20) < 1e-6);
    assert.ok(Math.abs(trimmed.a[0] - 0) < 1e-6);
  });

  it('extends a line to the next boundary', () => {
    const line = { a: [0, 0, 0], b: [10, 0, 0] };
    const bounds = [{ a: [25, -8, 0], b: [25, 8, 0] }];
    const ext = Ops.extendSegment(line, 'b', bounds);
    assert.ok(ext);
    assert.ok(Math.abs(ext.b[0] - 25) < 1e-4);
  });
});

describe('SketchUp-style selection, arrays, and push/pull repeat', () => {
  it('maps click counts to face, edge, and whole-part selection', () => {
    assert.equal(Ops.selectionFromClick('face', 1), 'face');
    assert.equal(Ops.selectionFromClick('face', 2), 'face-and-bounding-edges');
    assert.equal(Ops.selectionFromClick('edge', 2), 'edge-and-connected-faces');
    assert.equal(Ops.selectionFromClick('face', 3), 'all-connected');
  });

  it('parses external x3 and internal /3 move arrays', () => {
    assert.deepEqual(Ops.parseMoveArray('x3'), { kind: 'external', count: 3 });
    assert.deepEqual(Ops.parseMoveArray('3x'), { kind: 'external', count: 3 });
    assert.deepEqual(Ops.parseMoveArray('/3'), { kind: 'internal', count: 3 });
    assert.deepEqual(Ops.parseMoveArray('3/'), { kind: 'internal', count: 3 });
    const ext = Ops.moveArrayOffsets([10, 0, 0], { kind: 'external', count: 3 });
    assert.deepEqual(ext, [[10, 0, 0], [20, 0, 0], [30, 0, 0]]);
    const inn = Ops.moveArrayOffsets([30, 0, 0], { kind: 'internal', count: 3 });
    assert.deepEqual(inn, [[10, 0, 0], [20, 0, 0], [30, 0, 0]]);
  });

  it('repeats the last push/pull distance and can start a new face with Ctrl', () => {
    assert.deepEqual(Ops.pushPullRepeat(26, {}), { distance: 26, newStartFace: false });
    assert.deepEqual(Ops.pushPullRepeat(26, { ctrl: true }), { distance: 26, newStartFace: true });
    assert.equal(Ops.pushPullRepeat(0, {}), null);
  });
});

describe('no auto push/pull contract', () => {
  it('treats a newly closed loop as a flat face, not an extrusion request', () => {
    const loops = Ops.findClosedLoops([
      { a: [0, 0, 0], b: [10, 0, 0] },
      { a: [10, 0, 0], b: [10, 6, 0] },
      { a: [10, 6, 0], b: [0, 6, 0] },
      { a: [0, 6, 0], b: [0, 0, 0] },
    ]);
    assert.equal(loops.length, 1);
    assert.equal(loops[0].closed, true);
    // The UI must leave this as a sketch face; extrusion starts only from Push/Pull.
    assert.equal(loops[0].extrude, undefined);
  });
});
