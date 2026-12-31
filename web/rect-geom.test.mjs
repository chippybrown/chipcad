import {
  rectFromCorners, rectFromCenter, rectSize, rectFromTypedCorner, rectFromTypedCenter,
  pointInRect, isRectTool, squareCenterCorner,
} from './rect-geom.js';

function assert(cond, label) {
  if (!cond) throw new Error(label);
}
function close(a, b) { return Math.abs(a - b) < 1e-9; }

let failed = 0;
function check(cond, label) {
  try { assert(cond, label); } catch (err) { failed++; console.error(err.message); }
}

const corner = rectFromCorners(10, 20, 50, 5);
check(close(corner.uMin, 10) && close(corner.uMax, 50) && close(corner.vMin, 5) && close(corner.vMax, 20), 'corner bounds');
const cs = rectSize(corner);
check(close(cs.w, 40) && close(cs.h, 15), 'corner size');

const center = rectFromCenter(0, 0, 20, 10);
check(close(center.uMin, -20) && close(center.uMax, 20) && close(center.vMin, -10) && close(center.vMax, 10), 'center bounds');
const zs = rectSize(center);
check(close(zs.w, 40) && close(zs.h, 20), 'center size is twice the drag');

const typedCorner = rectFromTypedCorner(0, 0, -1, 1, 40, 20);
check(close(typedCorner.uMin, -40) && close(typedCorner.uMax, 0) && close(typedCorner.vMin, 0) && close(typedCorner.vMax, 20), 'typed corner uses drag direction');

const typedCenter = rectFromTypedCenter(5, 7, 40, 20);
check(close(typedCenter.uMin, -15) && close(typedCenter.uMax, 25) && close(typedCenter.vMin, -3) && close(typedCenter.vMax, 17), 'typed center is symmetric');

check(pointInRect(0, 0, center), 'center point inside');
check(!pointInRect(21, 0, center), 'outside point');
check(isRectTool('rect') && isRectTool('center_rect') && !isRectTool('circle'), 'rect tool ids');

const sq = squareCenterCorner(0, 0, 12, 4);
check(close(sq.u1, 12) && close(sq.v1, 12), 'center square uses larger half-side');

if (failed) {
  console.error(failed + ' rectangle geometry tests failed');
  process.exit(1);
}
console.log('rectangle geometry tests passed');
