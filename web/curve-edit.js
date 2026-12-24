// UV curve editing helpers for spline / Bezier / ellipse / arc handles.
(function (root) {
  'use strict';

  function clonePts(pts) {
    return (pts || []).map(p => [p[0], p[1]]);
  }

  function catmullTangents(ctrl, closed) {
    const n = (ctrl || []).length;
    const out = [];
    if (n < 2) return out;
    for (let i = 0; i < n; i++) {
      const prev = ctrl[closed ? (i - 1 + n) % n : Math.max(0, i - 1)];
      const next = ctrl[closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
      const tx = (next[0] - prev[0]) / 6;
      const ty = (next[1] - prev[1]) / 6;
      out.push({
        in: [ctrl[i][0] - tx, ctrl[i][1] - ty],
        out: [ctrl[i][0] + tx, ctrl[i][1] + ty],
      });
    }
    return out;
  }

  function cubicsFromFitTangents(ctrl, tangents, closed) {
    const n = (ctrl || []).length;
    if (n < 2) return [];
    const tans = tangents && tangents.length === n ? tangents : catmullTangents(ctrl, closed);
    const segs = [];
    const count = closed ? n : n - 1;
    for (let i = 0; i < count; i++) {
      const j = (i + 1) % n;
      segs.push({
        kind: 'cubic',
        p0: [ctrl[i][0], ctrl[i][1]],
        p1: [tans[i].out[0], tans[i].out[1]],
        p2: [tans[j].in[0], tans[j].in[1]],
        p3: [ctrl[j][0], ctrl[j][1]],
      });
    }
    return segs;
  }

  function insertFitPoint(ctrl, tangents, index, uv) {
    const next = clonePts(ctrl);
    const i = Math.max(0, Math.min(next.length, index));
    next.splice(i, 0, [uv[0], uv[1]]);
    return { ctrl: next, tangents: null };
  }

  function deleteFitPoint(ctrl, index, closed) {
    const next = clonePts(ctrl);
    const min = closed ? 3 : 2;
    if (next.length <= min) return null;
    if (index < 0 || index >= next.length) return null;
    next.splice(index, 1);
    return next;
  }

  function closestSegIndex(ctrl, uv, closed) {
    const n = (ctrl || []).length;
    if (n < 2) return 0;
    let best = 0, bestD = Infinity;
    const count = closed ? n : n - 1;
    for (let i = 0; i < count; i++) {
      const a = ctrl[i], b = ctrl[(i + 1) % n];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const l2 = dx * dx + dy * dy;
      let t = l2 > 1e-12 ? ((uv[0] - a[0]) * dx + (uv[1] - a[1]) * dy) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(uv[0] - (a[0] + t * dx), uv[1] - (a[1] + t * dy));
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  function fitFromCubics(segments) {
    const cubics = (segments || []).filter(s => s && s.kind === 'cubic');
    if (!cubics.length) return null;
    const ctrl = [];
    const tangents = [];
    for (let i = 0; i < cubics.length; i++) {
      const s = cubics[i];
      ctrl.push([s.p0[0], s.p0[1]]);
      tangents.push({
        out: [s.p1[0], s.p1[1]],
        in: i === 0 ? [s.p0[0], s.p0[1]] : [cubics[i - 1].p2[0], cubics[i - 1].p2[1]],
      });
    }
    const last = cubics[cubics.length - 1];
    const closed = Math.hypot(last.p3[0] - cubics[0].p0[0], last.p3[1] - cubics[0].p0[1]) < 1e-4;
    if (!closed) {
      ctrl.push([last.p3[0], last.p3[1]]);
      tangents.push({
        in: [last.p2[0], last.p2[1]],
        out: [last.p3[0], last.p3[1]],
      });
    } else {
      tangents[0].in = [last.p2[0], last.p2[1]];
    }
    return { ctrl, tangents, closed };
  }

  function arcFitPoints(seg) {
    if (!seg || seg.kind !== 'arc') return null;
    const midA = seg.start + seg.sweep * 0.5;
    return {
      start: [seg.center[0] + seg.radius * Math.cos(seg.start), seg.center[1] + seg.radius * Math.sin(seg.start)],
      mid: [seg.center[0] + seg.radius * Math.cos(midA), seg.center[1] + seg.radius * Math.sin(midA)],
      end: [seg.center[0] + seg.radius * Math.cos(seg.start + seg.sweep), seg.center[1] + seg.radius * Math.sin(seg.start + seg.sweep)],
      center: [seg.center[0], seg.center[1]],
    };
  }

  const api = {
    clonePts,
    catmullTangents,
    cubicsFromFitTangents,
    insertFitPoint,
    deleteFitPoint,
    closestSegIndex,
    fitFromCubics,
    arcFitPoints,
  };
  root.ChipCADCurveEdit = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this));
