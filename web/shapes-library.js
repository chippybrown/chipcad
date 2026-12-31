// ChipCAD Direct Modeling Shapes library (web/shapes-library.js) — CC-110
// Tinkercad-style drop-in shapes for the Catalog, generated 100% procedurally inside ChipCAD.
// No third-party or Autodesk assets: every shape is built from ChipCAD's own kernel through the
// existing HTTP API (sketch extrude / revolve / loft, sketch Join/Cut steps, Boolean Combine),
// so each inserted shape is a real editable ChipCAD part with history steps and Undo support.
//
// Exposes window.ChipCADShapes = { SHAPES, renderTab(container, closeModal), buildMesh, insert, thumbnailSvg }

(() => {
  'use strict';

  // ------------------------------------------------------------------ units
  const C = () => window.ChipCAD || {};
  const units = () => (typeof C().getUnits === 'function' ? C().getUnits() : 'mm');
  const MM_PER_IN = 25.4;
  function toDisp(mm) { return units() === 'in' ? mm / MM_PER_IN : mm; }
  function fromDisp(v) { return units() === 'in' ? v * MM_PER_IN : v; }
  function unitSuffix() { return units() === 'in' ? 'in' : 'mm'; }
  function parseLen(str) {
    if (typeof C().parseLenMm === 'function') {
      const v = C().parseLenMm(String(str));
      if (Number.isFinite(v)) return v;
    }
    const s = String(str || '').trim();
    if (!s) return NaN;
    if (s.endsWith('"') || /in$/i.test(s)) return parseFloat(s) * MM_PER_IN;
    if (/mm$/i.test(s)) return parseFloat(s);
    const n = parseFloat(s);
    return Number.isFinite(n) ? fromDisp(n) : NaN;
  }
  function fmtDisp(mm) {
    const v = toDisp(mm);
    return String(Number(v.toFixed(units() === 'in' ? 4 : 3)));
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // ------------------------------------------------------------------ shape catalogue
  // param: { key, label, def (mm or count), type: 'len' | 'int' | 'choice', min, max, options }
  const L = (key, label, def, min) => ({ key, label, def, type: 'len', min: min == null ? 0.01 : min });
  const I = (key, label, def, min, max) => ({ key, label, def, type: 'int', min, max });
  const BASIC = 'Basic Shapes';
  const SHOP = 'Shop & Hardware';

  const SHAPES = [
    { id: 'rounded_box', name: 'Rounded Box', cat: BASIC, color: '#f28c28',
      params: [L('w', 'Width (X)', 40), L('d', 'Depth (Y)', 30), L('h', 'Height (Z)', 20), L('r', 'Corner radius', 5, 0)] },
    { id: 'tube', name: 'Tube / Hollow Cylinder', cat: BASIC, color: '#e2574c',
      params: [L('od', 'Outer diameter', 30), L('id', 'Inner diameter', 20, 0), L('h', 'Height', 25)] },
    { id: 'wedge', name: 'Wedge', cat: BASIC, color: '#f2c230',
      params: [L('w', 'Width (X)', 40), L('d', 'Depth (Y)', 30), L('h', 'Height (Z)', 25)] },
    { id: 'roof', name: 'Roof / Gable', cat: BASIC, color: '#d9534f',
      params: [L('w', 'Width (X)', 40), L('d', 'Depth (Y)', 30), L('h', 'Height (Z)', 20)] },
    { id: 'dome', name: 'Half-Sphere / Dome', cat: BASIC, color: '#5bc0de',
      params: [L('dia', 'Diameter', 30), L('h', 'Height', 15)] },
    { id: 'torus', name: 'Torus / Ring', cat: BASIC, color: '#9b59b6',
      params: [L('major', 'Major diameter (centre-line)', 36), L('tube', 'Tube diameter', 10)] },
    { id: 'polygon', name: 'Polygon / Hex Prism', cat: BASIC, color: '#4f86c6',
      params: [I('sides', 'Sides', 6, 3, 12), L('af', 'Size (across flats)', 25), L('h', 'Height', 15)] },
    { id: 'pyramid', name: 'Pyramid', cat: BASIC, color: '#e8a33d',
      params: [I('sides', 'Sides', 4, 3, 8), L('base', 'Base width (across flats)', 30), L('h', 'Height', 30)] },
    { id: 'cone', name: 'Cone / Frustum', cat: BASIC, color: '#f0ad4e',
      params: [L('bd', 'Bottom diameter', 30), L('td', 'Top diameter', 12, 0), L('h', 'Height', 30)] },
    { id: 'paraboloid', name: 'Paraboloid', cat: BASIC, color: '#7fb069',
      params: [L('dia', 'Base diameter', 30), L('h', 'Height', 25)] },
    { id: 'star', name: 'Star Prism', cat: BASIC, color: '#f5d142',
      params: [I('points', 'Points', 5, 4, 12), L('od', 'Outer diameter', 36), L('id', 'Inner diameter', 16), L('h', 'Height', 10)] },
    { id: 'slot', name: 'Slot / Stadium', cat: BASIC, color: '#6cc3a0',
      params: [L('len', 'Length', 50), L('w', 'Width', 16), L('h', 'Height', 10)] },
    { id: 'gear', name: 'Spur Gear', cat: SHOP, color: '#8d99ae',
      params: [I('teeth', 'Teeth', 18, 6, 120), L('pd', 'Pitch diameter', 36), L('th', 'Thickness', 8), L('bore', 'Bore diameter', 8, 0)] },
    { id: 'bolt', name: 'Hex Bolt / Socket Head', cat: SHOP, color: '#7d8794',
      params: [{ key: 'style', label: 'Head style', type: 'choice', def: 'hex', options: [['hex', 'Hex head'], ['socket', 'Socket head (cap)']] },
        L('dia', 'Shank / thread diameter', 8), L('len', 'Shank length', 30), L('hh', 'Head height', 5.5), L('af', 'Head size (across flats / head dia)', 13)] },
    { id: 'nut', name: 'Hex Nut', cat: SHOP, color: '#9aa3ad',
      params: [L('bore', 'Bore diameter', 8), L('af', 'Across flats', 13), L('th', 'Thickness', 6.5)] },
    { id: 'bracket', name: 'L-Bracket / Corner Gusset', cat: SHOP, color: '#5b8db8',
      params: [L('a', 'Leg A (vertical)', 50), L('b', 'Leg B (horizontal)', 50), L('w', 'Width', 25), L('t', 'Thickness', 4), L('hole', 'Mounting hole diameter', 5, 0)] },
    { id: 'pull', name: 'Drawer Pull / Knob', cat: SHOP, color: '#b08d57',
      params: [{ key: 'style', label: 'Style', type: 'choice', def: 'bar', options: [['bar', 'Bar pull'], ['knob', 'Round knob']] },
        L('len', 'Bar length / knob diameter', 110), L('proj', 'Projection', 28), L('space', 'Hole spacing (bar)', 96), L('dia', 'Bar / stem diameter', 10)] },
  ];

  function shapeById(id) { return SHAPES.find((s) => s.id === id) || null; }
  function defaultParams(shape) {
    const p = {};
    shape.params.forEach((q) => { p[q.key] = q.def; });
    return p;
  }

  // ------------------------------------------------------------------ mesh builder (for previews)
  // Triangles carry a colour; coordinates are local, mm, bottom at z = 0, centred on X/Y.
  function MB(color) { this.t = []; this.color = color; }
  MB.prototype.tri = function (a, b, c, col) { this.t.push({ v: [a, b, c], c: col || this.color }); };
  MB.prototype.quad = function (a, b, c, d, col) { this.tri(a, b, c, col); this.tri(a, c, d, col); };

  function area2(poly) {
    let a = 0;
    for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length]; a += p[0] * q[1] - q[0] * p[1]; }
    return a / 2;
  }
  function ccw(poly) { return area2(poly) < 0 ? poly.slice().reverse() : poly.slice(); }

  function ngon(n, R, rot) {
    const pts = [];
    for (let i = 0; i < n; i++) { const a = (rot || 0) + (i / n) * Math.PI * 2; pts.push([R * Math.cos(a), R * Math.sin(a)]); }
    return pts;
  }
  function circle(r, segs) { return ngon(segs || 48, r, 0); }
  function roundedRect(w, d, r, seg) {
    r = Math.max(0, Math.min(r, w / 2, d / 2));
    if (r < 1e-6) return [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]];
    seg = seg || 8;
    const pts = [];
    const corners = [[w / 2 - r, -d / 2 + r, -Math.PI / 2], [w / 2 - r, d / 2 - r, 0], [-w / 2 + r, d / 2 - r, Math.PI / 2], [-w / 2 + r, -d / 2 + r, Math.PI]];
    corners.forEach(([cx, cy, a0]) => {
      for (let i = 0; i <= seg; i++) { const a = a0 + (i / seg) * Math.PI / 2; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
    });
    return pts;
  }
  function stadium(len, w, seg) {
    const r = w / 2;
    const half = Math.max(0, len / 2 - r);
    seg = seg || 16;
    const pts = [];
    for (let i = 0; i <= seg; i++) { const a = -Math.PI / 2 + (i / seg) * Math.PI; pts.push([half + r * Math.cos(a), r * Math.sin(a)]); }
    for (let i = 0; i <= seg; i++) { const a = Math.PI / 2 + (i / seg) * Math.PI; pts.push([-half + r * Math.cos(a), r * Math.sin(a)]); }
    return pts;
  }
  function starPts(n, ro, ri) {
    const pts = [];
    for (let i = 0; i < n * 2; i++) {
      const a = Math.PI / 2 + (i / (n * 2)) * Math.PI * 2;
      const r = i % 2 === 0 ? ro : ri;
      pts.push([r * Math.cos(a), r * Math.sin(a)]);
    }
    return pts;
  }
  // Ear clipping triangulation for simple polygons (CCW). Returns index triples.
  function earClip(poly) {
    const n = poly.length;
    const idx = [];
    for (let i = 0; i < n; i++) idx.push(i);
    const out = [];
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const inTri = (p, a, b, c) => {
      const d1 = cross(a, b, p), d2 = cross(b, c, p), d3 = cross(c, a, p);
      const neg = d1 < -1e-12 || d2 < -1e-12 || d3 < -1e-12;
      const pos = d1 > 1e-12 || d2 > 1e-12 || d3 > 1e-12;
      return !(neg && pos);
    };
    let guard = 0;
    while (idx.length > 3 && guard++ < 5000) {
      let clipped = false;
      for (let i = 0; i < idx.length; i++) {
        const ia = idx[(i + idx.length - 1) % idx.length], ib = idx[i], ic = idx[(i + 1) % idx.length];
        const a = poly[ia], b = poly[ib], c = poly[ic];
        if (cross(a, b, c) <= 1e-12) continue;
        let ok = true;
        for (let k = 0; k < idx.length; k++) {
          const j = idx[k];
          if (j === ia || j === ib || j === ic) continue;
          if (inTri(poly[j], a, b, c)) { ok = false; break; }
        }
        if (!ok) continue;
        out.push([ia, ib, ic]);
        idx.splice(i, 1);
        clipped = true;
        break;
      }
      if (!clipped) break;
    }
    if (idx.length === 3) out.push([idx[0], idx[1], idx[2]]);
    return out;
  }

  // Extrude a profile (outer CCW, optional holes CW) from z0 to z1 along Z.
  function extrudeZ(m, outer, holes, z0, z1, col) {
    outer = ccw(outer);
    holes = (holes || []).map((h) => (area2(h) > 0 ? h.slice().reverse() : h.slice()));
    const ring = (poly, z) => poly.map((p) => [p[0], p[1], z]);
    const walls = (poly) => {
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i], q = poly[(i + 1) % poly.length];
        m.quad([p[0], p[1], z0], [q[0], q[1], z0], [q[0], q[1], z1], [p[0], p[1], z1], col);
      }
    };
    walls(outer);
    holes.forEach(walls);
    if (!holes.length) {
      const tris = earClip(outer);
      tris.forEach(([a, b, c]) => {
        m.tri([outer[a][0], outer[a][1], z1], [outer[b][0], outer[b][1], z1], [outer[c][0], outer[c][1], z1], col);
        m.tri([outer[a][0], outer[a][1], z0], [outer[c][0], outer[c][1], z0], [outer[b][0], outer[b][1], z0], col);
      });
    } else {
      // ring triangulation between outer and holes by angle (holes assumed star-shaped from centre — circles here)
      holes.forEach((h) => {
        const N = 96;
        const rayHit = (poly, ang) => {
          const dx = Math.cos(ang), dy = Math.sin(ang);
          let best = Infinity;
          for (let i = 0; i < poly.length; i++) {
            const a = poly[i], b = poly[(i + 1) % poly.length];
            const ex = b[0] - a[0], ey = b[1] - a[1];
            const den = dx * ey - dy * ex;
            if (Math.abs(den) < 1e-12) continue;
            const t = (a[0] * ey - a[1] * ex) / den;
            const u = (a[0] * dy - a[1] * dx) / den;
            if (t > 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) best = Math.min(best, t);
          }
          return [best * dx, best * dy];
        };
        const O = [], Hh = [];
        for (let k = 0; k < N; k++) { const ang = (k / N) * Math.PI * 2; O.push(rayHit(outer, ang)); Hh.push(rayHit(h, ang)); }
        for (let k = 0; k < N; k++) {
          const k1 = (k + 1) % N;
          m.quad([Hh[k][0], Hh[k][1], z1], [O[k][0], O[k][1], z1], [O[k1][0], O[k1][1], z1], [Hh[k1][0], Hh[k1][1], z1], col);
          m.quad([Hh[k][0], Hh[k][1], z0], [Hh[k1][0], Hh[k1][1], z0], [O[k1][0], O[k1][1], z0], [O[k][0], O[k][1], z0], col);
        }
      });
    }
  }

  // Extrude a polygon drawn in the XZ plane along Y (profile centred on Y).
  function extrudeY(m, prof, d, col) {
    prof = ccw(prof);
    const y0 = -d / 2, y1 = d / 2;
    for (let i = 0; i < prof.length; i++) {
      const p = prof[i], q = prof[(i + 1) % prof.length];
      m.quad([p[0], y1, p[1]], [q[0], y1, q[1]], [q[0], y0, q[1]], [p[0], y0, p[1]], col);
    }
    earClip(prof).forEach(([a, b, c]) => {
      m.tri([prof[a][0], y0, prof[a][1]], [prof[b][0], y0, prof[b][1]], [prof[c][0], y0, prof[c][1]], col);
      m.tri([prof[a][0], y1, prof[a][1]], [prof[c][0], y1, prof[c][1]], [prof[b][0], y1, prof[b][1]], col);
    });
  }

  // Revolve a closed (r, z) profile around Z.
  function revolve(m, prof, segs, col) {
    segs = segs || 48;
    const n = prof.length;
    const P = (p, k) => { const a = (k / segs) * Math.PI * 2; return [p[0] * Math.cos(a), p[0] * Math.sin(a), p[1]]; };
    for (let i = 0; i < n; i++) {
      const p0 = prof[i], p1 = prof[(i + 1) % n];
      if (p0[0] < 1e-9 && p1[0] < 1e-9) continue;
      for (let k = 0; k < segs; k++) {
        const a = P(p0, k), b = P(p1, k), c = P(p1, k + 1), d = P(p0, k + 1);
        if (p0[0] < 1e-9) m.tri(a, b, c, col);
        else if (p1[0] < 1e-9) m.tri(a, b, d, col);
        else m.quad(a, b, c, d, col);
      }
    }
  }

  function loftPolys(m, a, za, b, zb, col) {
    // a, b same vertex count
    const n = a.length;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      m.quad([a[i][0], a[i][1], za], [a[j][0], a[j][1], za], [b[j][0], b[j][1], zb], [b[i][0], b[i][1], zb], col);
    }
    earClip(ccw(a)).forEach(([i, j, k]) => m.tri([a[i][0], a[i][1], za], [a[k][0], a[k][1], za], [a[j][0], a[j][1], za], col));
    earClip(ccw(b)).forEach(([i, j, k]) => m.tri([b[i][0], b[i][1], zb], [b[j][0], b[j][1], zb], [b[k][0], b[k][1], zb], col));
  }

  function translate(m, dx, dy, dz) {
    m.t.forEach((tr) => tr.v.forEach((p) => { p[0] += dx; p[1] += dy; p[2] += dz; }));
    return m;
  }

  function gearOutline(teeth, pd) {
    const mod = pd / teeth;
    const rp = pd / 2;
    const ra = rp + mod;
    const rf = Math.max(mod * 0.8, rp - 1.25 * mod);
    const pitch = (Math.PI * 2) / teeth;
    const pts = [];
    for (let i = 0; i < teeth; i++) {
      const a = i * pitch;
      const halfRoot = pitch * 0.30, halfTip = pitch * 0.17;
      pts.push([rf * Math.cos(a - pitch / 2), rf * Math.sin(a - pitch / 2)]);
      pts.push([rf * Math.cos(a - halfRoot), rf * Math.sin(a - halfRoot)]);
      pts.push([ra * Math.cos(a - halfTip), ra * Math.sin(a - halfTip)]);
      pts.push([ra * Math.cos(a + halfTip), ra * Math.sin(a + halfTip)]);
      pts.push([rf * Math.cos(a + halfRoot), rf * Math.sin(a + halfRoot)]);
    }
    return pts;
  }

  function domeProfile(R, h, n) {
    const prof = [[0, 0], [R, 0]];
    n = n || 24;
    for (let i = 1; i <= n; i++) {
      const a = (i / n) * Math.PI / 2;
      prof.push([R * Math.cos(a), h * Math.sin(a)]);
    }
    return prof;
  }
  function paraboloidProfile(R, h, n) {
    const prof = [[0, 0], [R, 0]];
    n = n || 24;
    for (let i = 1; i <= n; i++) {
      const r = R * (1 - i / n);
      prof.push([r, h * (1 - (r / R) * (r / R))]);
    }
    return prof;
  }

  function boltHeadAF(p) { return p.af; }

  // Build preview mesh for a shape id + params (mm). Returns MB.
  function buildMesh(id, p) {
    const shape = shapeById(id);
    const m = new MB(shape ? shape.color : '#888');
    switch (id) {
      case 'rounded_box':
        extrudeZ(m, roundedRect(p.w, p.d, p.r), null, 0, p.h); break;
      case 'tube': {
        const ro = p.od / 2, ri = Math.min(p.id / 2, ro - 0.01);
        if (ri > 0.01) extrudeZ(m, circle(ro, 64), [circle(ri, 64)], 0, p.h);
        else extrudeZ(m, circle(ro, 64), null, 0, p.h);
        break;
      }
      case 'wedge':
        extrudeY(m, [[-p.w / 2, 0], [p.w / 2, 0], [-p.w / 2, p.h]], p.d); break;
      case 'roof':
        extrudeY(m, [[-p.w / 2, 0], [p.w / 2, 0], [0, p.h]], p.d); break;
      case 'dome':
        revolve(m, domeProfile(p.dia / 2, p.h), 48); break;
      case 'torus': {
        const R = p.major / 2, r = Math.min(p.tube / 2, R - 0.01);
        const prof = [];
        for (let i = 0; i < 32; i++) { const a = (i / 32) * Math.PI * 2; prof.push([R + r * Math.cos(a), r + r * Math.sin(a)]); }
        revolve(m, prof, 64); break;
      }
      case 'polygon': {
        const n = Math.round(p.sides);
        const R = p.af / 2 / Math.cos(Math.PI / n);
        extrudeZ(m, ngon(n, R, n % 2 === 0 ? Math.PI / n : Math.PI / 2), null, 0, p.h); break;
      }
      case 'pyramid': {
        const n = Math.round(p.sides);
        const R = p.base / 2 / Math.cos(Math.PI / n);
        const rot = n % 2 === 0 ? Math.PI / n : Math.PI / 2;
        loftPolys(m, ngon(n, R, rot), 0, ngon(n, R * 0.001, rot), p.h); break;
      }
      case 'cone':
        revolve(m, [[0, 0], [p.bd / 2, 0], [Math.max(p.td / 2, 0), p.h], [0, p.h]], 56); break;
      case 'paraboloid':
        revolve(m, paraboloidProfile(p.dia / 2, p.h), 56); break;
      case 'star':
        extrudeZ(m, starPts(Math.round(p.points), p.od / 2, Math.min(p.id, p.od * 0.98) / 2), null, 0, p.h); break;
      case 'slot':
        extrudeZ(m, stadium(Math.max(p.len, p.w), p.w), null, 0, p.h); break;
      case 'gear': {
        const outer = gearOutline(Math.round(p.teeth), p.pd);
        const rb = p.bore / 2;
        const rf = p.pd / 2 - 1.25 * (p.pd / p.teeth);
        if (rb > 0.01 && rb < rf) extrudeZ(m, outer, [circle(rb, 40)], 0, p.th);
        else extrudeZ(m, outer, null, 0, p.th);
        break;
      }
      case 'bolt': {
        if (p.style === 'socket') {
          extrudeZ(m, circle(p.af / 2, 48), null, p.len, p.len + p.hh);
        } else {
          extrudeZ(m, ngon(6, boltHeadAF(p) / Math.sqrt(3), Math.PI / 6), null, p.len, p.len + p.hh);
        }
        extrudeZ(m, circle(p.dia / 2, 40), null, 0, p.len);
        break;
      }
      case 'nut': {
        const rb = p.bore / 2;
        const outer = ngon(6, p.af / Math.sqrt(3), Math.PI / 6);
        if (rb > 0.01 && rb < p.af / 2) extrudeZ(m, outer, [circle(rb, 40)], 0, p.th);
        else extrudeZ(m, outer, null, 0, p.th);
        break;
      }
      case 'bracket': {
        extrudeY(m, [[-p.b / 2, 0], [p.b / 2, 0], [p.b / 2, p.t], [-p.b / 2 + p.t, p.t], [-p.b / 2 + p.t, p.a], [-p.b / 2, p.a]], p.w);
        break;
      }
      case 'pull': {
        if (p.style === 'knob') {
          const R = p.len / 2;
          const stem = Math.min(p.dia / 2, R * 0.6);
          const headH = Math.min(R * 1.1, p.proj * 0.6);
          extrudeZ(m, circle(stem, 32), null, 0, Math.max(0.1, p.proj - headH));
          const prof = [[0, p.proj - headH]];
          const n = 18;
          for (let i = 0; i <= n; i++) { const a = -Math.PI / 2 + (i / n) * Math.PI; prof.push([R * Math.cos(a) * (i === 0 || i === n ? 0.55 : 1), p.proj - headH / 2 + (headH / 2) * Math.sin(a)]); }
          prof.push([0, p.proj]);
          revolve(m, prof, 40);
        } else {
          const r = p.dia / 2;
          const postH = Math.max(0.1, p.proj - p.dia);
          const s = Math.min(p.space, p.len) / 2;
          const post = (x) => { const mm = new MB(m.color); extrudeZ(mm, circle(r * 0.9, 28), null, 0, postH + r); translate(mm, x, 0, 0); m.t.push(...mm.t); };
          post(-s); post(s);
          const bar = new MB(m.color);
          extrudeZ(bar, stadium(p.len, p.dia), null, 0, p.dia);
          translate(bar, 0, 0, postH);
          m.t.push(...bar.t);
        }
        break;
      }
      default: break;
    }
    return m;
  }

  // ------------------------------------------------------------------ thumbnail (painter's isometric SVG)
  function shade(hex, f) {
    const n = parseInt(hex.slice(1), 16);
    let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    if (f >= 1) { r += (255 - r) * (f - 1); g += (255 - g) * (f - 1); b += (255 - b) * (f - 1); }
    else { r *= f; g *= f; b *= f; }
    return 'rgb(' + Math.round(r) + ',' + Math.round(g) + ',' + Math.round(b) + ')';
  }
  function thumbnailSvg(id, p, w, h) {
    w = w || 160; h = h || 112;
    const m = buildMesh(id, p || defaultParams(shapeById(id)));
    const ca = Math.cos(Math.PI / 6), sa = 0.5;
    const proj = (q) => [(q[0] - q[1]) * ca, (q[0] + q[1]) * sa - q[2]];
    const light = [-0.35, -0.55, 0.76];
    const faces = [];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    m.t.forEach((tr) => {
      const [a, b, c] = tr.v;
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-12) return;
      nx /= len; ny /= len; nz /= len;
      // back-face cull: view direction from camera is roughly -(1,1,1) in this iso (+depth = x+y+z)
      if (nx + ny + nz <= 1e-6) return;
      const lam = Math.max(0, nx * light[0] + ny * light[1] + nz * light[2]);
      const f = 0.55 + 0.62 * lam;
      const pts = tr.v.map(proj);
      pts.forEach((q) => { minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]); minY = Math.min(minY, q[1]); maxY = Math.max(maxY, q[1]); });
      const depth = (a[0] + b[0] + c[0] + a[1] + b[1] + c[1] + a[2] + b[2] + c[2]) / 3;
      faces.push({ pts, depth, fill: shade(tr.c, Math.min(f, 1.25)) });
    });
    if (!faces.length) return '<svg viewBox="0 0 ' + w + ' ' + h + '"></svg>';
    faces.sort((x, y) => x.depth - y.depth);
    const pad = 10;
    const s = Math.min((w - pad * 2) / Math.max(1e-6, maxX - minX), (h - pad * 2) / Math.max(1e-6, maxY - minY));
    const ox = w / 2 - ((minX + maxX) / 2) * s, oy = h / 2 - ((minY + maxY) / 2) * s;
    const polys = faces.map((fc) => '<polygon points="' + fc.pts.map((q) => (q[0] * s + ox).toFixed(1) + ',' + (q[1] * s + oy).toFixed(1)).join(' ') +
      '" fill="' + fc.fill + '" stroke="' + fc.fill + '" stroke-width="0.6" stroke-linejoin="round"/>').join('');
    return '<svg class="shp-svg" viewBox="0 0 ' + w + ' ' + h + '" width="100%" height="100%" preserveAspectRatio="xMidYMid meet" aria-hidden="true">' + polys + '</svg>';
  }

  // ------------------------------------------------------------------ kernel operations
  async function api(path, body, method) {
    const res = await fetch(path, { method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    let data = {};
    try { data = await res.json(); } catch (_) {}
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status + ' on ' + path));
    return data;
  }
  async function getState() { return (await fetch('/api/state', { cache: 'no-store' })).json(); }

  const ZP = { u_axis: [1, 0, 0], v_axis: [0, 1, 0], normal: [0, 0, 1] };      // XY plane, extrude +Z
  const YP = { u_axis: [1, 0, 0], v_axis: [0, 0, 1], normal: [0, -1, 0] };     // XZ plane, extrude -Y when distance < 0

  async function extrude(shapeFields, plane, dist, mode, target, name) {
    const body = Object.assign({}, shapeFields, plane, { distance: dist, mode, target_part_id: target || null, through: false });
    if (name) body.name = name;
    const r = await api('/api/sketch/extrude', body);
    return r;
  }
  function polyShape(pts) { return { shape: 'polygon', points: pts }; }
  function profShape(segs) { return { shape: 'profile', segments: segs }; }

  async function revolveProfile(shapeObj, origin, name) {
    const body = {
      shape: shapeObj, plane_origin: origin, u_axis: [1, 0, 0], v_axis: [0, 0, 1], normal: [0, -1, 0],
      axis_origin: [0, 0], axis_dir: [0, 1], angle_deg: 360,
    };
    if (name) body.name = name;
    return api('/api/sketch/revolve', body);
  }
  function polyToSegs(pts) {
    const segs = [];
    for (let i = 0; i < pts.length; i++) segs.push({ kind: 'line', a: pts[i], b: pts[(i + 1) % pts.length] });
    return segs;
  }

  // Plan: returns { ops: [async fn], } executed sequentially; creates a new part whose id is returned.
  // P = position [x, y, z] of the bottom centre.
  function planNewPart(id, p, P, name) {
    const [X, Y, Z] = P;
    const ops = [];
    let pid = null;
    const created = (r) => { pid = r.id; return r; };
    const zPlane = (z) => Object.assign({ plane_origin: [0, 0, z] }, ZP);
    const yPlane = (y) => Object.assign({ plane_origin: [0, y, 0] }, YP);

    // vertical prism: outer profile (absolute XY coords), height h
    const prism = (fields, h, holes) => {
      ops.push(async () => created(await extrude(fields, zPlane(Z), h, 'new', null, name)));
      (holes || []).forEach((hf) => {
        ops.push(async () => { await extrude(hf, zPlane(Z + h + 0.5), -(h + 1), 'cut', pid); });
      });
    };
    const addFeat = (fields, z0, dist) => ops.push(async () => { await extrude(fields, zPlane(z0), dist, 'add', pid); });
    const circ = (cx, cy, r) => ({ shape: 'circle', u: cx, v: cy, radius: r });
    const abs = (pts) => pts.map((q) => [q[0] + X, q[1] + Y]);

    switch (id) {
      case 'rounded_box': {
        const r = Math.max(0, Math.min(p.r, p.w / 2 - 1e-6, p.d / 2 - 1e-6));
        if (r > 1e-6) prism({ shape: 'rounded_rect', u: X, v: Y, width: p.w, height: p.d, radius: r }, p.h);
        else prism(polyShape([[X - p.w / 2, Y - p.d / 2], [X + p.w / 2, Y - p.d / 2], [X + p.w / 2, Y + p.d / 2], [X - p.w / 2, Y + p.d / 2]]), p.h);
        break;
      }
      case 'tube': {
        const ro = p.od / 2, ri = p.id / 2;
        if (ri >= ro) throw new Error('Inner diameter must be smaller than the outer diameter.');
        prism(circ(X, Y, ro), p.h, ri > 1e-6 ? [circ(X, Y, ri)] : []);
        break;
      }
      case 'wedge':
        ops.push(async () => created(await extrude(polyShape([[X - p.w / 2, Z], [X + p.w / 2, Z], [X - p.w / 2, Z + p.h]]), yPlane(Y - p.d / 2), -p.d, 'new', null, name)));
        break;
      case 'roof':
        ops.push(async () => created(await extrude(polyShape([[X - p.w / 2, Z], [X + p.w / 2, Z], [X, Z + p.h]]), yPlane(Y - p.d / 2), -p.d, 'new', null, name)));
        break;
      case 'dome': {
        const prof = domeProfile(p.dia / 2, p.h, 32).map((q) => [Math.max(q[0], 0), q[1]]);
        ops.push(async () => created(await revolveProfile({ kind: 'polygon', points: prof }, [X, Y, Z], name)));
        break;
      }
      case 'torus': {
        const R = p.major / 2, r = p.tube / 2;
        if (r >= R) throw new Error('Tube diameter must be smaller than the major diameter.');
        const segs = [
          { kind: 'arc', center: [R, r], radius: r, start: 0, sweep: Math.PI },
          { kind: 'arc', center: [R, r], radius: r, start: Math.PI, sweep: Math.PI },
        ];
        ops.push(async () => created(await revolveProfile({ kind: 'profile', segments: segs }, [X, Y, Z], name)));
        break;
      }
      case 'polygon': {
        const n = Math.round(p.sides);
        const R = p.af / 2 / Math.cos(Math.PI / n);
        prism(polyShape(abs(ngon(n, R, n % 2 === 0 ? Math.PI / n : Math.PI / 2))), p.h);
        break;
      }
      case 'pyramid': {
        const n = Math.round(p.sides);
        const R = p.base / 2 / Math.cos(Math.PI / n);
        const rot = n % 2 === 0 ? Math.PI / n : Math.PI / 2;
        const base = abs(ngon(n, R, rot));
        const tip = abs(ngon(n, Math.max(R * 0.001, 0.002), rot));
        const sec = (pts, z) => ({ shape: { kind: 'polygon', points: pts }, plane_origin: [0, 0, z], u_axis: [1, 0, 0], v_axis: [0, 1, 0], normal: [0, 0, 1] });
        ops.push(async () => created(await api('/api/sketch/loft', { sections: [sec(base, Z), sec(tip, Z + p.h)], name })));
        break;
      }
      case 'cone': {
        const rb = p.bd / 2, rt = Math.max(0, p.td / 2);
        const prof = [[0, 0], [rb, 0]];
        if (rt > 1e-6) prof.push([rt, p.h]);
        prof.push([0, p.h]);
        ops.push(async () => created(await revolveProfile({ kind: 'polygon', points: prof }, [X, Y, Z], name)));
        break;
      }
      case 'paraboloid': {
        const prof = paraboloidProfile(p.dia / 2, p.h, 32);
        ops.push(async () => created(await revolveProfile({ kind: 'polygon', points: prof }, [X, Y, Z], name)));
        break;
      }
      case 'star': {
        if (p.id >= p.od) throw new Error('Inner diameter must be smaller than the outer diameter.');
        prism(polyShape(abs(starPts(Math.round(p.points), p.od / 2, p.id / 2))), p.h);
        break;
      }
      case 'slot': {
        if (p.len < p.w) throw new Error('Slot length must be at least its width.');
        prism({ shape: 'slot', u: X, v: Y, length: p.len, width: p.w, angle_deg: 0 }, p.h);
        break;
      }
      case 'gear': {
        const teeth = Math.round(p.teeth);
        const mod = p.pd / teeth;
        const rf = p.pd / 2 - 1.25 * mod;
        const rb = p.bore / 2;
        if (rb >= rf) throw new Error('Bore is too large for this gear (must be under the root diameter).');
        prism(polyShape(abs(gearOutline(teeth, p.pd))), p.th, rb > 1e-6 ? [circ(X, Y, rb)] : []);
        break;
      }
      case 'bolt': {
        if (p.style === 'socket') prism(circ(X, Y, p.dia / 2), p.len);
        else prism(circ(X, Y, p.dia / 2), p.len);
        if (p.style === 'socket') addFeat(circ(X, Y, p.af / 2), Z + p.len, p.hh);
        else addFeat(polyShape(abs(ngon(6, p.af / Math.sqrt(3), Math.PI / 6))), Z + p.len, p.hh);
        break;
      }
      case 'nut': {
        const rb = p.bore / 2;
        if (rb >= p.af / 2) throw new Error('Bore must be smaller than the across-flats size.');
        prism(polyShape(abs(ngon(6, p.af / Math.sqrt(3), Math.PI / 6))), p.th, rb > 1e-6 ? [circ(X, Y, rb)] : []);
        break;
      }
      case 'bracket': {
        if (p.t >= p.a || p.t >= p.b) throw new Error('Thickness must be smaller than both legs.');
        const x0 = X - p.b / 2;
        const prof = [[x0, Z], [x0 + p.b, Z], [x0 + p.b, Z + p.t], [x0 + p.t, Z + p.t], [x0 + p.t, Z + p.a], [x0, Z + p.a]];
        ops.push(async () => created(await extrude(polyShape(prof), yPlane(Y - p.w / 2), -p.w, 'new', null, name)));
        if (p.hole > 1e-6) {
          const hr = p.hole / 2;
          // hole through the horizontal leg (from above)
          const hx = x0 + p.t + (p.b - p.t) / 2;
          if (hr < (p.b - p.t) / 2 && hr < p.w / 2) {
            ops.push(async () => { await extrude(circ(hx, Y, hr), zPlane(Z + p.t + 0.5), -(p.t + 1), 'cut', pid); });
          }
          // hole through the vertical leg (along X, from the outside)
          const hz = Z + p.t + (p.a - p.t) / 2;
          if (hr < (p.a - p.t) / 2 && hr < p.w / 2) {
            ops.push(async () => {
              await extrude(circ(Y, hz, hr), { plane_origin: [x0 - 0.5, 0, 0], u_axis: [0, 1, 0], v_axis: [0, 0, 1], normal: [1, 0, 0] }, p.t + 1, 'cut', pid);
            });
          }
        }
        break;
      }
      case 'pull': {
        if (p.style === 'knob') {
          const R = p.len / 2;
          const stem = Math.min(p.dia / 2, R * 0.6);
          const headH = Math.min(R * 1.1, p.proj * 0.6);
          const z0 = Math.max(0.1, p.proj - headH);
          prism(circ(X, Y, stem), z0);
          const zb = z0, zc = z0 + headH / 2;
          const prof = [[0, zb]];
          const n = 20;
          for (let i = 0; i <= n; i++) {
            const a = -Math.PI / 2 + (i / n) * Math.PI;
            const rr = (i === 0 || i === n) ? R * 0.55 : R;
            prof.push([Math.max(0, rr * Math.cos(a)), zc + (headH / 2) * Math.sin(a)]);
          }
          prof.push([0, z0 + headH]);
          ops.push(async () => created(await revolveProfile({ kind: 'polygon', points: prof }, [X, Y, Z], name + ' head')));
          ops.push(async (ctx) => { ctx.unionLast = true; });
        } else {
          if (p.space > p.len) throw new Error('Hole spacing must not exceed the bar length.');
          const r = p.dia / 2;
          const postH = Math.max(0.1, p.proj - p.dia);
          const s = p.space / 2;
          prism(circ(X - s, Y, r * 0.9), postH + r * 0.5);
          addFeat(circ(X + s, Y, r * 0.9), Z, postH + r * 0.5);
          addFeat({ shape: 'slot', u: X, v: Y, length: Math.max(p.len, p.dia), width: p.dia, angle_deg: 0 }, Z + postH, p.dia);
        }
        break;
      }
      default:
        throw new Error('Unknown shape ' + id);
    }
    return { ops, getId: () => pid };
  }

  async function deletePart(id) {
    try { await fetch('/api/parts/' + encodeURIComponent(id), { method: 'DELETE' }); } catch (_) {}
  }

  /**
   * Insert a shape.
   * opts: { id, params (mm), position [x,y,z] mm, op: 'new'|'merge'|'cut', targetId }
   */
  async function insert(opts) {
    const shape = shapeById(opts.id);
    if (!shape) throw new Error('Unknown shape');
    const before = await getState();
    const beforeIds = new Set(before.parts.map((q) => q.id));
    const name = shape.name.replace(/ \/ .*$/, '');
    const plan = planNewPart(shape.id, opts.params, opts.position, name);
    let madeId = null;
    let extraIds = [];
    try {
      const ctx = {};
      for (const op of plan.ops) await op(ctx);
      madeId = plan.getId();
      const mid = await getState();
      extraIds = mid.parts.filter((q) => !beforeIds.has(q.id) && q.id !== madeId).map((q) => q.id);
      if (extraIds.length && madeId) {
        // knob: stem + head revolved separately -> union into one part
        await api('/api/parts/boolean', { target_id: madeId, tool_ids: extraIds, op: 'union', keep_tools: false });
        await api('/api/parts/' + encodeURIComponent(madeId), { name }, 'PATCH');
      }
      let resultId = madeId;
      if (opts.op === 'merge' || opts.op === 'cut') {
        if (!opts.targetId) throw new Error('Choose a target part for ' + (opts.op === 'merge' ? 'Merge' : 'Cut') + '.');
        const bop = opts.op === 'merge' ? 'union' : 'subtract';
        try {
          await api('/api/parts/boolean', { target_id: opts.targetId, tool_ids: [madeId], op: bop, keep_tools: false });
        } catch (e1) {
          // Coincident faces (shape sitting exactly on the target's face) can defeat the kernel.
          // Retry with a hair of overlap (0.01 mm), then give up with a clear message.
          let ok = false;
          for (const dz of [-0.01, 0.02]) {
            try {
              await api('/api/parts/' + encodeURIComponent(madeId) + '/transform', { dx: 0, dy: 0, dz, copy: false });
              await api('/api/parts/boolean', { target_id: opts.targetId, tool_ids: [madeId], op: bop, keep_tools: false });
              ok = true; break;
            } catch (_) {}
          }
          if (!ok) throw new Error('Boolean ' + bop + ' failed - the shape may not overlap the target, or faces are coincident; adjust Position Z.');
        }
        resultId = opts.targetId;
      }
      const after = await getState();
      const rp = after.parts.find((q) => q.id === resultId);
      if (rp && rp.error) throw new Error(rp.error);
      if (C().applyState) C().applyState(after);
      return { id: resultId, state: after };
    } catch (err) {
      // roll back anything this insert created
      const cur = await getState();
      for (const q of cur.parts) if (!beforeIds.has(q.id)) await deletePart(q.id);
      if (C().applyState) C().applyState(await getState());
      throw err;
    }
  }

  // ------------------------------------------------------------------ UI
  let uiState = { cat: 'All', q: '', sel: null, op: 'new', keepOpen: false, values: {} };

  function solidParts() {
    const st = C().getState ? C().getState() : null;
    return (st && st.parts ? st.parts : []).filter((p) => p.visible !== false && !p.error);
  }
  function shapeHeight(id, p) {
    switch (id) {
      case 'torus': return Math.min(p.tube, p.major);
      case 'gear': return p.th;
      case 'bolt': return p.len + p.hh;
      case 'nut': return p.th;
      case 'bracket': return p.a;
      case 'pull': return p.proj;
      default: return p.h;
    }
  }
  function defaultPosition(forOp, id) {
    const sel = C().getSelectedPartId ? C().getSelectedPartId() : null;
    const parts = solidParts();
    const part = sel ? parts.find((p) => p.id === sel) : null;
    if (!part || !part.bbox_min) return [0, 0, 0];
    const cx = (part.bbox_min[0] + part.bbox_max[0]) / 2, cy = (part.bbox_min[1] + part.bbox_max[1]) / 2;
    if (forOp === 'cut' && id) {
      // sink the shape into the target so a Cut actually removes material (1 mm proud of the top)
      const prm = Object.assign(defaultParams(shapeById(id)), uiState.values[id] || {});
      const h = shapeHeight(id, prm) || 0;
      return [cx, cy, part.bbox_max[2] - h + Math.min(1, h / 2)];
    }
    return [cx, cy, part.bbox_max[2]];
  }

  function renderTab(container, closeModal) {
    const u = unitSuffix();
    container.innerHTML =
      '<div class="shp-pane">' +
        '<div class="shp-toolbar">' +
          '<input type="search" class="sp-path-input cat-input shp-search" id="shp-search" placeholder="Search shapes (tube, gear, bracket…)" />' +
          '<div class="shp-cats" id="shp-cats">' +
            ['All', BASIC, SHOP].map((c) => '<button type="button" class="shp-cat' + (uiState.cat === c ? ' active' : '') + '" data-shp-cat="' + esc(c) + '">' + esc(c) + '</button>').join('') +
          '</div>' +
        '</div>' +
        '<div class="shp-intro">Direct-modeling shapes, generated inside ChipCAD. Click a shape to set its size (' + u + '), position and operation, then Insert.</div>' +
        '<div class="shp-layout">' +
          '<div class="shp-grid" id="shp-grid"></div>' +
          '<div class="shp-drawer hidden" id="shp-drawer"></div>' +
        '</div>' +
      '</div>';
    const grid = container.querySelector('#shp-grid');
    const drawer = container.querySelector('#shp-drawer');
    const search = container.querySelector('#shp-search');
    search.value = uiState.q;

    function drawGrid() {
      const q = uiState.q.trim().toLowerCase();
      const list = SHAPES.filter((s) => (uiState.cat === 'All' || s.cat === uiState.cat) &&
        (!q || (s.name + ' ' + s.cat + ' ' + s.id.replace('_', ' ')).toLowerCase().includes(q)));
      grid.innerHTML = list.length ? list.map((s) =>
        '<button type="button" class="shp-card' + (uiState.sel === s.id ? ' active' : '') + '" data-shp-id="' + s.id + '" title="' + esc(s.name) + '">' +
          '<span class="shp-pic">' + thumbnailSvg(s.id, uiState.values[s.id] || defaultParams(s)) + '</span>' +
          '<span class="shp-name">' + esc(s.name) + '</span>' +
          '<span class="shp-tag">' + (s.cat === BASIC ? 'Basic' : 'Shop') + '</span>' +
        '</button>').join('') : '<div class="shp-empty">No shapes match.</div>';
      grid.querySelectorAll('[data-shp-id]').forEach((b) => { b.onclick = () => selectShape(b.dataset.shpId); });
    }

    function selectShape(id) {
      uiState.sel = id;
      drawGrid();
      drawDrawer();
    }

    function readParams(shape) {
      const p = Object.assign(defaultParams(shape), uiState.values[shape.id] || {});
      return p;
    }

    function drawDrawer() {
      const shape = shapeById(uiState.sel);
      if (!shape) { drawer.classList.add('hidden'); container.querySelector('.shp-layout').classList.remove('has-drawer'); return; }
      drawer.classList.remove('hidden');
      container.querySelector('.shp-layout').classList.add('has-drawer');
      const p = readParams(shape);
      const parts = solidParts();
      const selId = C().getSelectedPartId ? C().getSelectedPartId() : null;
      const pos = defaultPosition(uiState.op, shape.id);
      const uu = unitSuffix();
      const rows = shape.params.map((q) => {
        if (q.type === 'choice') {
          return '<label class="shp-row"><span>' + esc(q.label) + '</span><select data-shp-param="' + q.key + '" class="shp-in">' +
            q.options.map(([v, l]) => '<option value="' + v + '"' + (p[q.key] === v ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + '</select></label>';
        }
        if (q.type === 'int') {
          return '<label class="shp-row"><span>' + esc(q.label) + '</span><input class="shp-in" type="text" inputmode="decimal" step="1" min="' + q.min + '" max="' + q.max + '" data-shp-param="' + q.key + '" value="' + p[q.key] + '" /></label>';
        }
        return '<label class="shp-row"><span>' + esc(q.label) + '</span><span class="shp-inwrap"><input class="shp-in" type="text" inputmode="decimal" data-shp-param="' + q.key + '" data-len="1" value="' + fmtDisp(p[q.key]) + '" /><em>' + uu + '</em></span></label>';
      }).join('');
      const tgtOpts = parts.map((q) => '<option value="' + q.id + '"' + (q.id === (uiState.target || selId) ? ' selected' : '') + '>' + esc(q.name) + '</option>').join('');
      drawer.innerHTML =
        '<div class="shp-dhead"><span class="shp-dprev">' + thumbnailSvg(shape.id, p, 120, 84) + '</span>' +
          '<div><div class="shp-dtitle">' + esc(shape.name) + '</div><div class="shp-dsub">' + esc(shape.cat) + '</div></div>' +
          '<button type="button" class="shp-dx" id="shp-dclose" title="Back to shapes">✕</button></div>' +
        '<div class="shp-fields">' + rows + '</div>' +
        '<div class="shp-sect">Position (bottom centre)</div>' +
        '<div class="shp-pos">' + ['X', 'Y', 'Z'].map((ax, i) =>
          '<label class="shp-row shp-posrow"><span>' + ax + '</span><span class="shp-inwrap"><input class="shp-in" type="text" inputmode="decimal" data-shp-pos="' + i + '" value="' + fmtDisp(pos[i]) + '" /><em>' + uu + '</em></span></label>').join('') +
        '</div>' +
        '<label class="shp-row"><span>Operation</span><select id="shp-op" class="shp-in">' +
          '<option value="new"' + (uiState.op === 'new' ? ' selected' : '') + '>New Part</option>' +
          '<option value="merge"' + (uiState.op === 'merge' ? ' selected' : '') + '>Merge</option>' +
          '<option value="cut"' + (uiState.op === 'cut' ? ' selected' : '') + '>Cut</option>' +
        '</select></label>' +
        '<label class="shp-row' + (uiState.op === 'new' ? ' hidden' : '') + '" id="shp-tgt-row"><span>Target Part</span><select id="shp-target" class="shp-in">' +
          (tgtOpts || '<option value="">(no parts)</option>') + '</select></label>' +
        '<label class="shp-keep"><input type="checkbox" id="shp-keep"' + (uiState.keepOpen ? ' checked' : '') + ' /> Keep open (rapid kitbashing)</label>' +
        '<div class="shp-actions"><button type="button" class="tb-btn chip-btn sp-primary shp-insert" id="shp-insert">Insert</button></div>' +
        '<div class="shp-status hidden" id="shp-status"></div>';

      drawer.querySelector('#shp-dclose').onclick = () => { uiState.sel = null; drawGrid(); drawDrawer(); };
      const collect = () => {
        const out = Object.assign({}, p);
        drawer.querySelectorAll('[data-shp-param]').forEach((el) => {
          const key = el.dataset.shpParam;
          const q = shape.params.find((x) => x.key === key);
          if (q.type === 'choice') out[key] = el.value;
          else if (q.type === 'int') { const n = window.ChipCADExpr?.evalNumberOrNaN ? window.ChipCADExpr.evalNumberOrNaN(el.value) : Number(el.value); out[key] = Math.max(q.min, Math.min(q.max, Math.round(Number.isFinite(n) ? n : q.def))); }
          else { const v = parseLen(el.value); if (Number.isFinite(v)) out[key] = v; }
        });
        uiState.values[shape.id] = out;
        return out;
      };
      drawer.querySelectorAll('[data-shp-param]').forEach((el) => {
        el.addEventListener('change', () => {
          const np = collect();
          const prev = drawer.querySelector('.shp-dprev');
          if (prev) prev.innerHTML = thumbnailSvg(shape.id, np, 120, 84);
          const card = grid.querySelector('[data-shp-id="' + shape.id + '"] .shp-pic');
          if (card) card.innerHTML = thumbnailSvg(shape.id, np);
        });
      });
      drawer.querySelector('#shp-op').onchange = (e) => {
        uiState.op = e.target.value;
        drawer.querySelector('#shp-tgt-row').classList.toggle('hidden', uiState.op === 'new');
        const np = defaultPosition(uiState.op, shape.id);
        if (solidParts().length && C().getSelectedPartId && C().getSelectedPartId()) {
          drawer.querySelector('[data-shp-pos="2"]').value = fmtDisp(np[2]);
        }
      };
      const tgt = drawer.querySelector('#shp-target');
      if (tgt) tgt.onchange = () => { uiState.target = tgt.value; };
      drawer.querySelector('#shp-keep').onchange = (e) => { uiState.keepOpen = e.target.checked; };
      drawer.querySelector('#shp-insert').onclick = async () => {
        const st = drawer.querySelector('#shp-status');
        const btn = drawer.querySelector('#shp-insert');
        const params = collect();
        const position = [0, 1, 2].map((i) => {
          const v = parseLen(drawer.querySelector('[data-shp-pos="' + i + '"]').value);
          return Number.isFinite(v) ? v : 0;
        });
        const op = drawer.querySelector('#shp-op').value;
        const targetId = tgt ? tgt.value : '';
        btn.disabled = true;
        st.className = 'shp-status';
        st.textContent = 'Inserting ' + shape.name + '…';
        try {
          await insert({ id: shape.id, params, position, op, targetId });
          const verb = op === 'new' ? 'Inserted' : op === 'merge' ? 'Merged' : 'Cut';
          if (C().showToast) C().showToast(verb + ' ' + shape.name + (op === 'new' ? '' : ' ' + (op === 'merge' ? 'into' : 'into') + ' target'));
          if (!uiState.keepOpen) { closeModal(); return; }
          st.className = 'shp-status ok';
          st.textContent = verb + ' ' + shape.name + '. Pick another shape or adjust and Insert again.';
          btn.disabled = false;
        } catch (err) {
          st.className = 'shp-status error';
          st.textContent = 'Could not insert: ' + (err && err.message ? err.message : err);
          btn.disabled = false;
        }
      };
    }

    search.oninput = () => { uiState.q = search.value; drawGrid(); };
    container.querySelectorAll('[data-shp-cat]').forEach((b) => {
      b.onclick = () => {
        uiState.cat = b.dataset.shpCat;
        container.querySelectorAll('[data-shp-cat]').forEach((x) => x.classList.toggle('active', x === b));
        drawGrid();
      };
    });
    drawGrid();
    drawDrawer();
  }

  window.ChipCADShapes = { SHAPES, renderTab, buildMesh, insert, thumbnailSvg, defaultParams, _ui: uiState };
})();
