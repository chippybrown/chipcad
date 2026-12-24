// Chip's 6x6 paver layout, SketchUp-style: one 24" square, Move+Ctrl copy,
// then x5 arrays. Shared by the viewport workflow checks and Node tests.
(function (root) {
  'use strict';

  const IN = 25.4;

  function cloneSketch(sk) {
    return JSON.parse(JSON.stringify(sk));
  }

  function translateSketch(sk, dx, dy, dz) {
    const out = cloneSketch(sk);
    out.id = sk.id + '_c' + Math.random().toString(36).slice(2, 7);
    if (Array.isArray(out.planeOrigin)) {
      out.planeOrigin = [out.planeOrigin[0] + dx, out.planeOrigin[1] + dy, out.planeOrigin[2] + (dz || 0)];
    }
    return out;
  }

  function makeSquare(sizeMm, origin) {
    const o = origin || [0, 0, 0];
    return {
      id: 'paver_0_0',
      kind: 'rect',
      closed: true,
      planeOrigin: o.slice(),
      uAxis: [1, 0, 0],
      vAxis: [0, 1, 0],
      normal: [0, 0, 1],
      uMin: 0,
      uMax: sizeMm,
      vMin: 0,
      vMax: sizeMm,
    };
  }

  function rectCorners(sk) {
    const o = sk.planeOrigin;
    return [
      [o[0] + sk.uMin, o[1] + sk.vMin, o[2]],
      [o[0] + sk.uMax, o[1] + sk.vMin, o[2]],
      [o[0] + sk.uMax, o[1] + sk.vMax, o[2]],
      [o[0] + sk.uMin, o[1] + sk.vMax, o[2]],
    ];
  }

  function keyOf(p, tol) {
    const t = tol || 0.35;
    return Math.round(p[0] / t) + ':' + Math.round(p[1] / t) + ':' + Math.round(p[2] / t);
  }

  function sharedEdgeCount(sketches, tol) {
    const edges = new Map();
    for (const sk of sketches) {
      const c = rectCorners(sk);
      for (let i = 0; i < 4; i++) {
        const a = keyOf(c[i], tol), b = keyOf(c[(i + 1) % 4], tol);
        const k = a < b ? a + '|' + b : b + '|' + a;
        edges.set(k, (edges.get(k) || 0) + 1);
      }
    }
    let shared = 0;
    for (const n of edges.values()) if (n >= 2) shared += 1;
    return shared;
  }

  function boundsOf(sketches) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const sk of sketches) {
      for (const p of rectCorners(sk)) {
        minX = Math.min(minX, p[0]); minY = Math.min(minY, p[1]);
        maxX = Math.max(maxX, p[0]); maxY = Math.max(maxY, p[1]);
      }
    }
    return { minX, minY, maxX, maxY, width: maxX - minX, depth: maxY - minY };
  }

  // x5 after the first copy: original + 5 copies = 6.
  function arrayExternal(sources, dx, dy, count) {
    const out = [];
    for (let i = 2; i <= count; i++) {
      for (const sk of sources) out.push(translateSketch(sk, dx * i, dy * i, 0));
    }
    return out;
  }

  function buildPaverGrid(opts) {
    opts = opts || {};
    const sizeMm = opts.sizeMm || (24 * IN);
    const undo = [];
    const snapshot = (sketches, label) => undo.push({ label, sketches: sketches.map(cloneSketch) });

    let sketches = [makeSquare(sizeMm)];
    snapshot(sketches, 'rectangle');

    const original = sketches[0];
    const firstCopy = translateSketch(original, sizeMm, 0, 0);
    sketches = sketches.concat([firstCopy]);
    snapshot(sketches, 'copy-x');

    sketches = sketches.concat(arrayExternal([original], sizeMm, 0, 5));
    snapshot(sketches, 'array-x5');

    const row = sketches.slice();
    const firstRowCopy = row.map(sk => translateSketch(sk, 0, sizeMm, 0));
    sketches = sketches.concat(firstRowCopy);
    snapshot(sketches, 'copy-y');

    sketches = sketches.concat(arrayExternal(row, 0, sizeMm, 5));
    snapshot(sketches, 'array-y5');

    return {
      sizeMm,
      sketches,
      undo,
      sharedEdges: sharedEdgeCount(sketches),
      bounds: boundsOf(sketches),
    };
  }

  const api = {
    IN,
    makeSquare,
    translateSketch,
    arrayExternal,
    sharedEdgeCount,
    boundsOf,
    buildPaverGrid,
    rectCorners,
  };
  root.ChipCADPaver = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this));
