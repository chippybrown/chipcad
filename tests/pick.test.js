'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Pick = require('../web/pick-geom.js');

function lineCurve(id, pts, extra) {
  return Object.assign({ id, screenPts: pts, screenVerts: [pts[0], pts[pts.length - 1]], closed: false }, extra || {});
}

describe('ChipCAD pick geometry', () => {
  it('hits a thin line within about 5 px and misses beyond that', () => {
    const pts = [{ x: 10, y: 10 }, { x: 110, y: 10 }];
    const on = Pick.distPointToPolyline(60, 14, pts);
    const off = Pick.distPointToPolyline(60, 16.1, pts);
    assert.ok(on.dist <= Pick.PICK_TOL_PX);
    assert.ok(off.dist > Pick.PICK_TOL_PX);
    const hit = Pick.pickClosestCurve(60, 14, [lineCurve('ln', pts)]);
    assert.equal(hit.kind, 'edge');
    assert.equal(hit.curve.id, 'ln');
    assert.equal(Pick.pickClosestCurve(60, 16.1, [lineCurve('ln', pts)]), null);
  });

  it('prefers a vertex over the nearby edge', () => {
    const pts = [{ x: 0, y: 0 }, { x: 40, y: 0 }];
    const hit = Pick.pickClosestCurve(1, 1, [lineCurve('ln', pts)]);
    assert.equal(hit.kind, 'vertex');
    assert.equal(hit.index, 0);
  });

  it('selects the whole curve when preferVertex is off, even near an endpoint', () => {
    const pts = [{ x: 0, y: 0 }, { x: 40, y: 0 }];
    const hit = Pick.pickClosestCurve(1, 1, [lineCurve('ln', pts)], { preferVertex: false });
    assert.equal(hit.kind, 'edge');
    assert.equal(hit.curve.id, 'ln');
  });

  it('still hits the curve body away from endpoints so snap points cannot block selection', () => {
    const pts = [];
    for (let i = 0; i <= 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      pts.push({ x: 80 + Math.cos(a) * 30, y: 50 + Math.sin(a) * 18 });
    }
    pts.push(pts[0]);
    const curve = { id: 'ellipse', closed: true, screenPts: pts, screenVerts: [pts[0], pts[6], pts[12], pts[18]] };
    const body = Pick.pickClosestCurve(pts[3].x, pts[3].y, [curve], { preferVertex: false, allowFace: true });
    assert.equal(body.kind, 'edge');
    assert.equal(body.curve.id, 'ellipse');
  });

  it('selects a closed profile face when the click is inside and away from edges', () => {
    const pts = [
      { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 30 }, { x: 0, y: 30 }, { x: 0, y: 0 },
    ];
    const curve = { id: 'face', closed: true, screenPts: pts, screenVerts: pts.slice(0, 4) };
    const hit = Pick.pickClosestCurve(20, 15, [curve], { allowFace: true });
    assert.equal(hit.kind, 'face');
    const edge = Pick.pickClosestCurve(20, 1, [curve], { allowFace: true });
    assert.equal(edge.kind, 'edge');
  });

  it('uses window select left-to-right and crossing select right-to-left', () => {
    const inside = lineCurve('in', [{ x: 20, y: 20 }, { x: 30, y: 20 }]);
    const straddling = lineCurve('cross', [{ x: 5, y: 25 }, { x: 50, y: 25 }]);
    const windowBox = Pick.normalizeBox(10, 10, 40, 40);
    const crossingBox = Pick.normalizeBox(40, 10, 10, 40);
    assert.equal(windowBox.mode, 'window');
    assert.equal(crossingBox.mode, 'crossing');
    const winHits = Pick.curvesInBox([inside, straddling], windowBox).map(c => c.id);
    const crossHits = Pick.curvesInBox([inside, straddling], crossingBox).map(c => c.id);
    assert.deepEqual(winHits, ['in']);
    assert.deepEqual(crossHits.sort(), ['cross', 'in']);
  });

  it('does not pick hidden or locked curves', () => {
    const pts = [{ x: 0, y: 0 }, { x: 20, y: 0 }];
    const hidden = lineCurve('hid', pts, { hidden: true });
    const locked = lineCurve('lok', pts, { locked: true });
    const open = lineCurve('ok', pts);
    assert.equal(Pick.pickClosestCurve(10, 0, [hidden, locked]), null);
    assert.equal(Pick.pickClosestCurve(10, 0, [hidden, locked, open]).curve.id, 'ok');
    const box = Pick.normalizeBox(0, 0, 30, 10);
    assert.deepEqual(Pick.curvesInBox([hidden, locked, open], box).map(c => c.id), ['ok']);
  });

  it('honors an external visibility predicate for hidden layers', () => {
    const pts = [{ x: 0, y: 0 }, { x: 20, y: 0 }];
    const a = lineCurve('a', pts, { layerId: 'off' });
    const b = lineCurve('b', pts, { layerId: 'on' });
    const vis = (c) => c.layerId !== 'off';
    assert.equal(Pick.pickClosestCurve(10, 0, [a], { isVisible: vis }), null);
    assert.equal(Pick.pickClosestCurve(10, 0, [a, b], { isVisible: vis }).curve.id, 'b');
  });

  it('picks sampled curve segments so arcs and splines are hittable', () => {
    const pts = [];
    for (let i = 0; i <= 16; i++) {
      const a = (i / 16) * Math.PI;
      pts.push({ x: 50 + Math.cos(a) * 20, y: 50 + Math.sin(a) * 20 });
    }
    const curve = { id: 'arc', screenPts: pts, screenVerts: [pts[0], pts[pts.length - 1]], closed: false };
    const mid = pts[8];
    const hit = Pick.pickClosestCurve(mid.x, mid.y + 3, [curve]);
    assert.equal(hit.curve.id, 'arc');
    assert.equal(Pick.pickClosestCurve(mid.x, mid.y + 12, [curve]), null);
  });
});
