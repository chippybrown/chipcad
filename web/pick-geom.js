// ChipCAD screen-space pick math. Shared by the viewport and Node tests.
// Tolerance is in CSS pixels so thin lines stay hittable at any zoom.
(function (root) {
  'use strict';

  const PICK_TOL_PX = 5;
  const VERTEX_TOL_PX = 7;

  function distPointToSegment(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const l2 = dx * dx + dy * dy;
    let t = l2 > 1e-8 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    const qx = ax + t * dx, qy = ay + t * dy;
    return { dist: Math.hypot(px - qx, py - qy), t, x: qx, y: qy };
  }

  function distPointToPolyline(px, py, pts) {
    let best = { dist: Infinity, t: 0, index: -1, x: px, y: py };
    if (!pts || pts.length < 2) return best;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const hit = distPointToSegment(px, py, a.x, a.y, b.x, b.y);
      if (hit.dist < best.dist) best = { dist: hit.dist, t: hit.t, index: i, x: hit.x, y: hit.y };
    }
    return best;
  }

  function closestVertex(px, py, verts, tol) {
    const limit = tol == null ? VERTEX_TOL_PX : tol;
    let best = null, bestD = limit;
    for (let i = 0; i < (verts || []).length; i++) {
      const v = verts[i];
      const d = Math.hypot(px - v.x, py - v.y);
      if (d < bestD) { bestD = d; best = { index: i, dist: d, x: v.x, y: v.y }; }
    }
    return best;
  }

  function pointInPolygon(px, py, pts) {
    if (!pts || pts.length < 3) return false;
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
      const denom = (yj - yi) || 1e-12;
      const intersect = ((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / denom + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function boxMode(x0, x1) {
    return x1 < x0 ? 'crossing' : 'window';
  }

  function normalizeBox(x0, y0, x1, y1) {
    return {
      minX: Math.min(x0, x1), maxX: Math.max(x0, x1),
      minY: Math.min(y0, y1), maxY: Math.max(y0, y1),
      mode: boxMode(x0, x1),
    };
  }

  function pointInBox(x, y, box) {
    return x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY;
  }

  function segmentsIntersect(a, b, c, d) {
    const cross = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
    const d1 = cross(a, b, c), d2 = cross(a, b, d), d3 = cross(c, d, a), d4 = cross(c, d, b);
    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
    const onSeg = (p, q, r) => Math.min(p.x, q.x) - 1e-9 <= r.x && r.x <= Math.max(p.x, q.x) + 1e-9
      && Math.min(p.y, q.y) - 1e-9 <= r.y && r.y <= Math.max(p.y, q.y) + 1e-9;
    if (Math.abs(d1) < 1e-9 && onSeg(a, b, c)) return true;
    if (Math.abs(d2) < 1e-9 && onSeg(a, b, d)) return true;
    if (Math.abs(d3) < 1e-9 && onSeg(c, d, a)) return true;
    if (Math.abs(d4) < 1e-9 && onSeg(c, d, b)) return true;
    return false;
  }

  function polylineHitsBox(pts, box) {
    if (!pts || !pts.length) return false;
    if (box.mode === 'window') return pts.every(p => pointInBox(p.x, p.y, box));
    if (pts.some(p => pointInBox(p.x, p.y, box))) return true;
    const corners = [
      { x: box.minX, y: box.minY }, { x: box.maxX, y: box.minY },
      { x: box.maxX, y: box.maxY }, { x: box.minX, y: box.maxY },
    ];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      for (let k = 0; k < 4; k++) {
        if (segmentsIntersect(a, b, corners[k], corners[(k + 1) % 4])) return true;
      }
    }
    return false;
  }

  function isPickable(entity, vis) {
    if (!entity) return false;
    if (entity.hidden || entity.locked) return false;
    if (entity.visible === false) return false;
    if (vis && typeof vis === 'function' && !vis(entity)) return false;
    return true;
  }

  function pickClosestCurve(mx, my, curves, opts) {
    opts = opts || {};
    const tol = opts.tol == null ? PICK_TOL_PX : opts.tol;
    const vTol = opts.vertexTol == null ? VERTEX_TOL_PX : opts.vertexTol;
    let bestV = null, bestVD = vTol;
    let bestE = null, bestED = tol;
    for (const curve of curves || []) {
      if (!isPickable(curve, opts.isVisible)) continue;
      const vHit = closestVertex(mx, my, curve.screenVerts || curve.screenPts, vTol);
      if (vHit && vHit.dist < bestVD) {
        bestVD = vHit.dist;
        bestV = { kind: 'vertex', curve, index: vHit.index, dist: vHit.dist };
      }
      const eHit = distPointToPolyline(mx, my, curve.screenPts);
      if (eHit.dist < bestED) {
        bestED = eHit.dist;
        bestE = { kind: 'edge', curve, index: eHit.index, dist: eHit.dist, t: eHit.t };
      }
    }
    if (bestV && opts.preferVertex !== false) return bestV;
    if (bestE) return bestE;
    if (bestV) return bestV;
    if (opts.allowFace) {
      for (const curve of curves || []) {
        if (!isPickable(curve, opts.isVisible)) continue;
        if (!curve.closed) continue;
        if (pointInPolygon(mx, my, curve.screenPts)) {
          return { kind: 'face', curve, dist: 0 };
        }
      }
    }
    return null;
  }

  function curvesInBox(curves, box, opts) {
    opts = opts || {};
    const out = [];
    for (const curve of curves || []) {
      if (!isPickable(curve, opts.isVisible)) continue;
      if (polylineHitsBox(curve.screenPts, box)) out.push(curve);
    }
    return out;
  }

  const api = {
    PICK_TOL_PX,
    VERTEX_TOL_PX,
    distPointToSegment,
    distPointToPolyline,
    closestVertex,
    pointInPolygon,
    boxMode,
    normalizeBox,
    pointInBox,
    polylineHitsBox,
    isPickable,
    pickClosestCurve,
    curvesInBox,
  };

  root.ChipCADPick = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this));
