// ChipCAD — Scaled 2D Drawing Sheets (Vector PDF & SVG), Searchable Settings, and One-Link LAN Live View
// 100% clean-room implementation for ChipCAD.

(function () {
  'use strict';

  const MM_TO_PT = 72 / 25.4;
  const PAPER_SIZES = {
    letter:  { label: 'Letter (8.5 × 11 in)',  w: 215.9, h: 279.4 },
    tabloid: { label: 'Tabloid (11 × 17 in)',  w: 279.4, h: 431.8 },
    a4:      { label: 'A4 (210 × 297 mm)',     w: 210.0, h: 297.0 },
    a3:      { label: 'A3 (297 × 420 mm)',     w: 297.0, h: 420.0 },
  };
  const STANDARD_SCALES = [1, 2, 4, 5, 8, 10, 12, 16, 20, 25, 40, 50, 100];

  // =========================================================================
  // 1. PURE-JS VECTOR PDF 1.4 WRITER (zero external dependencies)
  // =========================================================================
  function hexToRgb01(hex) {
    const h = String(hex || '#111827').replace('#', '').trim();
    let r = 17, g = 24, b = 39;
    if (h.length === 3) {
      r = parseInt(h[0] + h[0], 16);
      g = parseInt(h[1] + h[1], 16);
      b = parseInt(h[2] + h[2], 16);
    } else if (h.length >= 6) {
      r = parseInt(h.slice(0, 2), 16);
      g = parseInt(h.slice(2, 4), 16);
      b = parseInt(h.slice(4, 6), 16);
    }
    if (Number.isNaN(r)) r = 17;
    if (Number.isNaN(g)) g = 24;
    if (Number.isNaN(b)) b = 39;
    return [r / 255, g / 255, b / 255];
  }

  function pdfSanitize(str) {
    return String(str == null ? '' : str)
      .replace(/\u00d7/g, 'x')
      .replace(/\u2014|\u2013/g, '-')
      .replace(/\u2026/g, '...')
      .replace(/\u00b0/g, ' deg')
      .replace(/\u2033|\u201c|\u201d/g, '"')
      .replace(/\u2032|\u2018|\u2019/g, "'")
      .replace(/[^\x20-\x7e]/g, ' ');
  }

  function pdfEsc(str) {
    return pdfSanitize(str)
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)');
  }

  function estTextWidthPt(str, sizePt, bold) {
    const s = pdfSanitize(str);
    let w = 0;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if ('ilI.,:;!| '.includes(ch)) w += 0.28;
      else if ('fjrt()[]'.includes(ch)) w += 0.34;
      else if ('mwMW'.includes(ch)) w += 0.82;
      else if (ch >= 'A' && ch <= 'Z') w += 0.66;
      else if (ch >= '0' && ch <= '9') w += 0.56;
      else w += 0.53;
    }
    return w * sizePt * (bold ? 1.05 : 1.0);
  }

  function fmtNum(n) {
    if (!Number.isFinite(n)) return '0';
    return (Math.round(n * 1000) / 1000).toString();
  }

  class PdfRenderer {
    constructor(pageWmm, pageHmm) {
      this.pageWmm = pageWmm;
      this.pageHmm = pageHmm;
      this.wPt = pageWmm * MM_TO_PT;
      this.hPt = pageHmm * MM_TO_PT;
      this.ops = [];
      this.ops.push('1 J 1 j'); // round line cap & join for crisp CAD corners
    }

    _x(xMm) { return fmtNum(xMm * MM_TO_PT); }
    _y(yMm) { return fmtNum((this.pageHmm - yMm) * MM_TO_PT); }

    _setStroke(color, widthMm, dashMm) {
      const [r, g, b] = hexToRgb01(color);
      this.ops.push(`${fmtNum(r)} ${fmtNum(g)} ${fmtNum(b)} RG ${fmtNum((widthMm || 0.25) * MM_TO_PT)} w`);
      if (dashMm && dashMm.length) {
        this.ops.push(`[${dashMm.map(d => fmtNum(d * MM_TO_PT)).join(' ')}] 0 d`);
      } else {
        this.ops.push('[] 0 d');
      }
    }

    _setFill(color) {
      const [r, g, b] = hexToRgb01(color);
      this.ops.push(`${fmtNum(r)} ${fmtNum(g)} ${fmtNum(b)} rg`);
    }

    rect(x, y, w, h, opts = {}) {
      const xPt = x * MM_TO_PT;
      const yPt = (this.pageHmm - (y + h)) * MM_TO_PT;
      const wPt = w * MM_TO_PT;
      const hPt = h * MM_TO_PT;
      if (opts.fill) this._setFill(opts.fill);
      if (opts.stroke) this._setStroke(opts.stroke, opts.strokeWidth || 0.25, opts.dash);
      const op = opts.fill && opts.stroke ? 'B' : (opts.fill ? 'f' : 'S');
      this.ops.push(`${fmtNum(xPt)} ${fmtNum(yPt)} ${fmtNum(wPt)} ${fmtNum(hPt)} re ${op}`);
    }

    line(x1, y1, x2, y2, opts = {}) {
      this._setStroke(opts.stroke || '#111827', opts.strokeWidth || 0.25, opts.dash);
      this.ops.push(`${this._x(x1)} ${this._y(y1)} m ${this._x(x2)} ${this._y(y2)} l S`);
    }

    segments(segs, opts = {}) {
      if (!segs.length) return;
      this._setStroke(opts.stroke || '#111827', opts.strokeWidth || 0.22, opts.dash);
      const buf = [];
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        buf.push(`${this._x(s[0])} ${this._y(s[1])} m ${this._x(s[2])} ${this._y(s[3])} l`);
        if (buf.length >= 250) {
          this.ops.push(buf.join(' ') + ' S');
          buf.length = 0;
        }
      }
      if (buf.length) this.ops.push(buf.join(' ') + ' S');
    }

    polygon(pts, opts = {}) {
      if (!pts || pts.length < 3) return;
      if (opts.fill) this._setFill(opts.fill);
      if (opts.stroke) this._setStroke(opts.stroke, opts.strokeWidth || 0.2, opts.dash);
      let cmd = `${this._x(pts[0][0])} ${this._y(pts[0][1])} m`;
      for (let i = 1; i < pts.length; i++) {
        cmd += ` ${this._x(pts[i][0])} ${this._y(pts[i][1])} l`;
      }
      const op = opts.fill && opts.stroke ? 'b' : (opts.fill ? 'f' : 's');
      this.ops.push(`${cmd} h ${op}`);
    }

    pushClip(x, y, w, h) {
      const xPt = x * MM_TO_PT;
      const yPt = (this.pageHmm - (y + h)) * MM_TO_PT;
      this.ops.push(`q ${fmtNum(xPt)} ${fmtNum(yPt)} ${fmtNum(w * MM_TO_PT)} ${fmtNum(h * MM_TO_PT)} re W n`);
    }

    popClip() {
      this.ops.push('Q');
    }

    text(str, x, y, opts = {}) {
      const s = String(str == null ? '' : str);
      if (!s) return;
      const sizePt = opts.sizePt || 8;
      const bold = !!opts.bold;
      const font = bold ? '/F2' : '/F1';
      const color = opts.color || '#111827';
      const align = opts.align || 'left';
      const rotate = opts.rotate || 0;
      const wPt = estTextWidthPt(s, sizePt, bold);

      this._setFill(color);
      let xPt = x * MM_TO_PT;
      let yPt = (this.pageHmm - y) * MM_TO_PT;

      if (rotate === -90) {
        // Bottom-to-top vertical text
        let dy = 0;
        if (align === 'center') dy = -wPt / 2;
        else if (align === 'right') dy = -wPt;
        this.ops.push(`BT ${font} ${fmtNum(sizePt)} Tf 0 1 -1 0 ${fmtNum(xPt)} ${fmtNum(yPt + dy)} Tm (${pdfEsc(s)}) Tj ET`);
      } else {
        if (align === 'center') xPt -= wPt / 2;
        else if (align === 'right') xPt -= wPt;
        this.ops.push(`BT ${font} ${fmtNum(sizePt)} Tf 1 0 0 1 ${fmtNum(xPt)} ${fmtNum(yPt)} Tm (${pdfEsc(s)}) Tj ET`);
      }
    }

    buildBytes() {
      const enc = new TextEncoder();
      const streamText = this.ops.join('\n') + '\n';
      const streamBytes = enc.encode(streamText);

      const objs = [
        '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
        '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
        `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmtNum(this.wPt)} ${fmtNum(this.hPt)}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n`,
        '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
        '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
      ];

      const chunks = [];
      let offset = 0;
      const pushStr = (s) => {
        const b = enc.encode(s);
        chunks.push(b);
        offset += b.length;
      };
      const pushBytes = (b) => {
        chunks.push(b);
        offset += b.length;
      };

      pushStr('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
      const offsets = [0];
      for (const o of objs) {
        offsets.push(offset);
        pushStr(o);
      }
      offsets.push(offset);
      pushStr(`6 0 obj\n<< /Length ${streamBytes.length} >>\nstream\n`);
      pushBytes(streamBytes);
      pushStr('endstream\nendobj\n');

      const xrefOffset = offset;
      pushStr(`xref\n0 ${offsets.length}\n`);
      pushStr('0000000000 65535 f \n');
      for (let i = 1; i < offsets.length; i++) {
        pushStr(String(offsets[i]).padStart(10, '0') + ' 00000 n \n');
      }
      pushStr(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

      const out = new Uint8Array(offset);
      let pos = 0;
      for (const c of chunks) {
        out.set(c, pos);
        pos += c.length;
      }
      return out;
    }
  }

  // =========================================================================
  // 2. SVG RENDERER (shares exact same drawing API & mm coordinates as PDF)
  // =========================================================================
  function xmlEsc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  class SvgRenderer {
    constructor(pageWmm, pageHmm) {
      this.pageWmm = pageWmm;
      this.pageHmm = pageHmm;
      this.defs = [];
      this.els = [];
      this.clipSeq = 0;
    }

    rect(x, y, w, h, opts = {}) {
      const fill = opts.fill || 'none';
      const stroke = opts.stroke || 'none';
      const sw = opts.strokeWidth || 0.25;
      const dash = opts.dash && opts.dash.length ? ` stroke-dasharray="${opts.dash.join(' ')}"` : '';
      this.els.push(`<rect x="${fmtNum(x)}" y="${fmtNum(y)}" width="${fmtNum(w)}" height="${fmtNum(h)}" fill="${fill}" stroke="${stroke}" stroke-width="${fmtNum(sw)}"${dash}/>`);
    }

    line(x1, y1, x2, y2, opts = {}) {
      const stroke = opts.stroke || '#111827';
      const sw = opts.strokeWidth || 0.25;
      const dash = opts.dash && opts.dash.length ? ` stroke-dasharray="${opts.dash.join(' ')}"` : '';
      this.els.push(`<line x1="${fmtNum(x1)}" y1="${fmtNum(y1)}" x2="${fmtNum(x2)}" y2="${fmtNum(y2)}" stroke="${stroke}" stroke-width="${fmtNum(sw)}" stroke-linecap="round"${dash}/>`);
    }

    segments(segs, opts = {}) {
      if (!segs.length) return;
      const stroke = opts.stroke || '#111827';
      const sw = opts.strokeWidth || 0.22;
      const dash = opts.dash && opts.dash.length ? ` stroke-dasharray="${opts.dash.join(' ')}"` : '';
      const d = segs.map(s => `M${fmtNum(s[0])} ${fmtNum(s[1])}L${fmtNum(s[2])} ${fmtNum(s[3])}`).join('');
      this.els.push(`<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${fmtNum(sw)}" stroke-linecap="round" stroke-linejoin="round"${dash}/>`);
    }

    polygon(pts, opts = {}) {
      if (!pts || pts.length < 3) return;
      const fill = opts.fill || 'none';
      const stroke = opts.stroke || 'none';
      const sw = opts.strokeWidth || 0.2;
      const p = pts.map(pt => `${fmtNum(pt[0])},${fmtNum(pt[1])}`).join(' ');
      this.els.push(`<polygon points="${p}" fill="${fill}" stroke="${stroke}" stroke-width="${fmtNum(sw)}" stroke-linejoin="round"/>`);
    }

    pushClip(x, y, w, h) {
      const id = 'cc_clip_' + (++this.clipSeq);
      this.defs.push(`<clipPath id="${id}"><rect x="${fmtNum(x)}" y="${fmtNum(y)}" width="${fmtNum(w)}" height="${fmtNum(h)}"/></clipPath>`);
      this.els.push(`<g clip-path="url(#${id})">`);
    }

    popClip() {
      this.els.push('</g>');
    }

    text(str, x, y, opts = {}) {
      const s = String(str == null ? '' : str);
      if (!s) return;
      const sizeMm = (opts.sizePt || 8) / MM_TO_PT;
      const anchor = opts.align === 'center' ? 'middle' : (opts.align === 'right' ? 'end' : 'start');
      const weight = opts.bold ? '700' : '400';
      const fill = opts.color || '#111827';
      const rot = opts.rotate ? ` transform="rotate(${opts.rotate} ${fmtNum(x)} ${fmtNum(y)})"` : '';
      this.els.push(`<text x="${fmtNum(x)}" y="${fmtNum(y)}" font-family="Helvetica, Arial, sans-serif" font-size="${fmtNum(sizeMm)}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${rot}>${xmlEsc(s)}</text>`);
    }

    buildString() {
      return [
        `<svg xmlns="http://www.w3.org/2000/svg" width="${fmtNum(this.pageWmm)}mm" height="${fmtNum(this.pageHmm)}mm" viewBox="0 0 ${fmtNum(this.pageWmm)} ${fmtNum(this.pageHmm)}">`,
        this.defs.length ? `<defs>${this.defs.join('')}</defs>` : '',
        this.els.join('\n'),
        '</svg>',
      ].join('\n');
    }
  }

  // =========================================================================
  // 3. 3D → 2D PROJECTION & FEATURE EDGE EXTRACTION
  // =========================================================================
  function formatDim(mm, units) {
    if (units === 'in') {
      const val = mm / 25.4;
      const rounded = Math.round(val * 1000) / 1000;
      return rounded.toFixed(Math.abs(rounded - Math.round(rounded * 100) / 100) < 0.0005 ? 2 : 3) + '"';
    }
    const rounded = Math.round(mm * 10) / 10;
    return (Math.abs(rounded - Math.round(rounded)) < 0.05 ? String(Math.round(rounded)) : rounded.toFixed(1)) + ' mm';
  }

  function extractFallbackEdges(positions, indices) {
    if (!positions || !indices || indices.length < 3) return [];
    const edgeMap = new Map();
    const triNormals = [];
    for (let t = 0; t < indices.length; t += 3) {
      const i0 = indices[t] * 3, i1 = indices[t + 1] * 3, i2 = indices[t + 2] * 3;
      const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
      const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2];
      const cx = positions[i2], cy = positions[i2 + 1], cz = positions[i2 + 2];
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      const triIdx = t / 3;
      triNormals.push([nx, ny, nz]);
      const pairs = [[indices[t], indices[t + 1]], [indices[t + 1], indices[t + 2]], [indices[t + 2], indices[t]]];
      for (const [a, b] of pairs) {
        const key = a < b ? a + '_' + b : b + '_' + a;
        let rec = edgeMap.get(key);
        if (!rec) { rec = { a, b, tris: [] }; edgeMap.set(key, rec); }
        rec.tris.push(triIdx);
      }
    }
    const out = [];
    const cosThresh = Math.cos((22 * Math.PI) / 180);
    for (const rec of edgeMap.values()) {
      let keep = rec.tris.length === 1;
      if (!keep && rec.tris.length >= 2) {
        const n1 = triNormals[rec.tris[0]], n2 = triNormals[rec.tris[1]];
        const dot = n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2];
        if (dot < cosThresh) keep = true;
      }
      if (keep) {
        const ia = rec.a * 3, ib = rec.b * 3;
        out.push(
          positions[ia], positions[ia + 1], positions[ia + 2],
          positions[ib], positions[ib + 1], positions[ib + 2]
        );
      }
    }
    return out;
  }

  function gatherModelData(scope) {
    const api = window.ChipCAD;
    const st = api?.getState?.();
    const selId = api?.getSelectedPartId?.();
    const allVisible = (st?.parts || []).filter(p => p && p.visible !== false && p.mesh && p.mesh.positions && p.mesh.positions.length >= 9);
    let parts = allVisible;
    if (scope === 'selected' && selId) {
      const hit = allVisible.filter(p => p.id === selId);
      if (hit.length) parts = hit;
    }
    if (!parts.length) return null;

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const cutList = [];
    const rawEdges = []; // flat [ax,ay,az,bx,by,bz,...]
    const tris = []; // for shaded iso: { a,b,c, normal, color }

    for (const part of parts) {
      const pos = part.mesh.positions;
      let px0 = Infinity, py0 = Infinity, pz0 = Infinity;
      let px1 = -Infinity, py1 = -Infinity, pz1 = -Infinity;
      for (let i = 0; i < pos.length; i += 3) {
        const x = pos[i], y = pos[i + 1], z = pos[i + 2];
        if (x < px0) px0 = x; if (x > px1) px1 = x;
        if (y < py0) py0 = y; if (y > py1) py1 = y;
        if (z < pz0) pz0 = z; if (z > pz1) pz1 = z;
      }
      if (px0 < minX) minX = px0; if (px1 > maxX) maxX = px1;
      if (py0 < minY) minY = py0; if (py1 > maxY) maxY = py1;
      if (pz0 < minZ) minZ = pz0; if (pz1 > maxZ) maxZ = pz1;

      cutList.push({
        id: part.id,
        name: part.name || 'Part',
        material: part.material || '',
        color: part.color || '#cbd5e1',
        w: Math.max(0, px1 - px0),
        d: Math.max(0, py1 - py0),
        h: Math.max(0, pz1 - pz0),
      });

      const edges = (part.mesh.edges && part.mesh.edges.length >= 6)
        ? part.mesh.edges
        : extractFallbackEdges(pos, part.mesh.indices);
      for (let i = 0; i < edges.length; i++) rawEdges.push(edges[i]);

      // Collect triangles for shaded isometric (cap at ~18k tris for crisp fast PDFs)
      const idx = part.mesh.indices || [];
      const stride = idx.length > 54000 ? Math.ceil(idx.length / 54000) * 3 : 3;
      for (let t = 0; t + 2 < idx.length; t += stride) {
        const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
        const a = [pos[i0], pos[i0 + 1], pos[i0 + 2]];
        const b = [pos[i1], pos[i1 + 1], pos[i1 + 2]];
        const c = [pos[i2], pos[i2 + 1], pos[i2 + 2]];
        const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
        const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const len = Math.hypot(nx, ny, nz);
        if (len < 1e-6) continue;
        nx /= len; ny /= len; nz /= len;
        tris.push({ a, b, c, n: [nx, ny, nz], color: part.color || '#cbd5e1' });
      }
    }

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const cz = (minZ + maxZ) / 2;
    const W = Math.max(0.1, maxX - minX);
    const D = Math.max(0.1, maxY - minY);
    const H = Math.max(0.1, maxZ - minZ);

    // Iso basis: camera at (+1, -1, +1) normalized, Z-up
    const INV_SQRT2 = 1 / Math.SQRT2;
    const INV_SQRT6 = 1 / Math.sqrt(6);
    const INV_SQRT3 = 1 / Math.sqrt(3);
    const isoProj = (x, y, z) => {
      const dx = x - cx, dy = y - cy, dz = z - cz;
      const u = (dx + dy) * INV_SQRT2;
      const v = (-dx + dy + 2 * dz) * INV_SQRT6;
      const depth = (dx - dy + dz) * INV_SQRT3;
      return [u, v, depth];
    };

    // Deduplicate 2D projected segments for each view
    function projectEdges(fn) {
      const seen = new Set();
      const out = [];
      let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
      const q = (n) => Math.round(n * 20); // 0.05 mm quantization
      for (let i = 0; i + 5 < rawEdges.length; i += 6) {
        const p1 = fn(rawEdges[i], rawEdges[i + 1], rawEdges[i + 2]);
        const p2 = fn(rawEdges[i + 3], rawEdges[i + 4], rawEdges[i + 5]);
        if (Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) < 0.05) continue;
        const a0 = q(p1[0]), a1 = q(p1[1]), b0 = q(p2[0]), b1 = q(p2[1]);
        const key = (a0 < b0 || (a0 === b0 && a1 <= b1))
          ? `${a0},${a1},${b0},${b1}`
          : `${b0},${b1},${a0},${a1}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push([p1[0], p1[1], p2[0], p2[1]]);
        if (p1[0] < uMin) uMin = p1[0]; if (p1[0] > uMax) uMax = p1[0];
        if (p2[0] < uMin) uMin = p2[0]; if (p2[0] > uMax) uMax = p2[0];
        if (p1[1] < vMin) vMin = p1[1]; if (p1[1] > vMax) vMax = p1[1];
        if (p2[1] < vMin) vMin = p2[1]; if (p2[1] > vMax) vMax = p2[1];
      }
      if (!out.length) { uMin = -1; uMax = 1; vMin = -1; vMax = 1; }
      return { segs: out, uMin, uMax, vMin, vMax, uw: uMax - uMin, vh: vMax - vMin };
    }

    const front = projectEdges((x, y, z) => [x - cx, z - cz]);
    const top   = projectEdges((x, y, z) => [x - cx, y - cy]);
    const right = projectEdges((x, y, z) => [y - cy, z - cz]);
    const iso   = projectEdges((x, y, z) => { const p = isoProj(x, y, z); return [p[0], p[1]]; });

    // Shaded iso triangles (front-facing only, sorted back-to-front)
    const isoTris = [];
    const viewDir = [INV_SQRT3, -INV_SQRT3, INV_SQRT3];
    const lightDir = [0.45, -0.55, 0.70];
    const lLen = Math.hypot(lightDir[0], lightDir[1], lightDir[2]);
    lightDir[0] /= lLen; lightDir[1] /= lLen; lightDir[2] /= lLen;

    for (const tri of tris) {
      const facing = tri.n[0] * viewDir[0] + tri.n[1] * viewDir[1] + tri.n[2] * viewDir[2];
      if (facing <= 0.001) continue;
      const pa = isoProj(tri.a[0], tri.a[1], tri.a[2]);
      const pb = isoProj(tri.b[0], tri.b[1], tri.b[2]);
      const pc = isoProj(tri.c[0], tri.c[1], tri.c[2]);
      const depth = (pa[2] + pb[2] + pc[2]) / 3;
      const ndl = Math.max(0, tri.n[0] * lightDir[0] + tri.n[1] * lightDir[1] + tri.n[2] * lightDir[2]);
      const shade = 0.74 + 0.24 * ndl;
      const [r, g, b] = hexToRgb01(tri.color);
      // Soft architectural pastel tint so edges pop sharply on white paper
      const rr = Math.round(Math.min(1, (0.38 + 0.62 * r) * shade) * 255);
      const gg = Math.round(Math.min(1, (0.38 + 0.62 * g) * shade) * 255);
      const bb = Math.round(Math.min(1, (0.38 + 0.62 * b) * shade) * 255);
      const hex = '#' + [rr, gg, bb].map(v => v.toString(16).padStart(2, '0')).join('');
      isoTris.push({ pts: [[pa[0], pa[1]], [pb[0], pb[1]], [pc[0], pc[1]]], depth, fill: hex });
    }
    isoTris.sort((a, b) => a.depth - b.depth);

    return {
      projectName: st?.name || window.ChipCADFiles?.getCurrentFile?.()?.replace(/\.chipcad\.json$/i, '') || 'Untitled Project',
      partCount: parts.length,
      selectedName: parts.length === 1 ? parts[0].name : (st?.name || 'Part'),
      W, D, H,
      cutList,
      views: { front, top, right, iso },
      isoTris,
    };
  }

  // =========================================================================
  // 4. SHEET LAYOUT & RENDERING (shared by SVG preview and Vector PDF)
  // =========================================================================
  function computeScaleDenom(model, cfg, drawW, drawH) {
    if (cfg.scale !== 'auto') {
      const n = parseFloat(cfg.scale);
      if (Number.isFinite(n) && n > 0) return n;
    }
    // Need to fit:
    //   Horizontal: Front(W) + gap(26mm) + Right(D) + margins(32mm)
    //   Vertical:   Top(D) + gap(24mm) + Front(H) + margins(30mm)
    //   Also Iso fits in top-right quadrant
    const availW = Math.max(40, drawW - 58);
    const availH = Math.max(40, drawH - 54);
    const reqHoriz = (model.W + model.D) / availW;
    const reqVert  = (model.D + model.H) / availH;
    const isoW = model.views.iso.uw / Math.max(25, drawW * 0.42 - 14);
    const isoH = model.views.iso.vh / Math.max(25, drawH * 0.46 - 14);
    const minDenom = Math.max(reqHoriz, reqVert, isoW, isoH, 0.25);

    for (const s of STANDARD_SCALES) {
      if (s >= minDenom) return s;
    }
    return Math.ceil(minDenom / 10) * 10;
  }

  function drawArrowHead(ctx, tipX, tipY, dirX, dirY, len, halfW, color) {
    const bx = tipX - dirX * len;
    const by = tipY - dirY * len;
    const px = -dirY * halfW;
    const py = dirX * halfW;
    ctx.polygon([
      [tipX, tipY],
      [bx + px, by + py],
      [bx - px, by - py],
    ], { fill: color });
  }

  function drawHorizDim(ctx, x1, x2, yRef, yLine, label) {
    const col = '#1d4ed8';
    const extSign = yLine >= yRef ? 1 : -1;
    // Extension lines
    ctx.line(x1, yRef + extSign * 1.4, x1, yLine + extSign * 1.8, { stroke: '#64748b', strokeWidth: 0.16 });
    ctx.line(x2, yRef + extSign * 1.4, x2, yLine + extSign * 1.8, { stroke: '#64748b', strokeWidth: 0.16 });
    // Dimension line
    ctx.line(x1, yLine, x2, yLine, { stroke: col, strokeWidth: 0.22 });
    const span = Math.abs(x2 - x1);
    const aLen = Math.min(2.6, span * 0.22);
    const aW = aLen * 0.34;
    if (span >= 3) {
      drawArrowHead(ctx, x1, yLine, -1, 0, aLen, aW, col);
      drawArrowHead(ctx, x2, yLine,  1, 0, aLen, aW, col);
    }
    const midX = (x1 + x2) / 2;
    ctx.text(label, midX, yLine - 1.3, { sizePt: 7.5, bold: true, align: 'center', color: col });
  }

  function drawVertDim(ctx, xRef, xLine, y1, y2, label) {
    const col = '#1d4ed8';
    const extSign = xLine >= xRef ? 1 : -1;
    ctx.line(xRef + extSign * 1.4, y1, xLine + extSign * 1.8, y1, { stroke: '#64748b', strokeWidth: 0.16 });
    ctx.line(xRef + extSign * 1.4, y2, xLine + extSign * 1.8, y2, { stroke: '#64748b', strokeWidth: 0.16 });
    ctx.line(xLine, y1, xLine, y2, { stroke: col, strokeWidth: 0.22 });
    const span = Math.abs(y2 - y1);
    const aLen = Math.min(2.6, span * 0.22);
    const aW = aLen * 0.34;
    if (span >= 3) {
      drawArrowHead(ctx, xLine, y1, 0, -1, aLen, aW, col);
      drawArrowHead(ctx, xLine, y2, 0,  1, aLen, aW, col);
    }
    const midY = (y1 + y2) / 2;
    ctx.text(label, xLine - 1.5, midY, { sizePt: 7.5, bold: true, align: 'center', color: col, rotate: -90 });
  }

  function renderDrawingSheet(ctx, model, cfg) {
    const basePaper = PAPER_SIZES[cfg.paper] || PAPER_SIZES.letter;
    const W = cfg.orientation === 'landscape' ? Math.max(basePaper.w, basePaper.h) : Math.min(basePaper.w, basePaper.h);
    const H = cfg.orientation === 'landscape' ? Math.min(basePaper.w, basePaper.h) : Math.max(basePaper.w, basePaper.h);

    // Paper background
    ctx.rect(0, 0, W, H, { fill: '#ffffff' });

    // Outer & inner engineering border
    const m = 8.5;
    ctx.rect(m, m, W - 2 * m, H - 2 * m, { stroke: '#0f172a', strokeWidth: 0.45 });
    ctx.rect(m + 1.4, m + 1.4, W - 2 * (m + 1.4), H - 2 * (m + 1.4), { stroke: '#475569', strokeWidth: 0.18 });

    const innerX = m + 1.4;
    const innerY = m + 1.4;
    const innerW = W - 2 * (m + 1.4);
    const innerH = H - 2 * (m + 1.4);

    // Title block geometry (bottom-right)
    const tbW = Math.min(96, innerW * 0.38);
    const tbH = 26;
    const tbX = innerX + innerW - tbW;
    const tbY = innerY + innerH - tbH;

    // Optional Cut List table (sits above title block on the right if enabled)
    const showCutList = !!cfg.showCutList && model.cutList.length > 0;
    const cutListW = showCutList ? tbW : 0;
    const drawAreaW = innerW - (showCutList && W > 260 ? cutListW + 4 : 0);
    const drawAreaH = innerH - tbH - 2;

    const scaleDenom = computeScaleDenom(model, cfg, drawAreaW, drawAreaH);
    const k = 1 / scaleDenom; // sheet mm per model mm

    // Third-angle projection layout:
    //   TOP   (W x D)   |  ISOMETRIC
    //   FRONT (W x H)   |  RIGHT (D x H)
    const fw = model.W * k;
    const fh = model.H * k;
    const td = model.D * k;
    const rd = model.D * k;

    const gapX = Math.max(20, Math.min(34, (drawAreaW - fw - rd) * 0.32));
    const gapY = Math.max(18, Math.min(30, (drawAreaH - fh - td) * 0.34));

    const totalOrthoW = fw + gapX + rd;
    const totalOrthoH = td + gapY + fh;
    const startX = innerX + Math.max(16, (drawAreaW - totalOrthoW) * 0.42);
    const startY = innerY + Math.max(12, (drawAreaH - totalOrthoH) * 0.45);

    const topCx   = startX + fw / 2;
    const topCy   = startY + td / 2;
    const frontCx = startX + fw / 2;
    const frontCy = startY + td + gapY + fh / 2;
    const rightCx = startX + fw + gapX + rd / 2;
    const rightCy = frontCy;

    // Helper to draw a projected 2D view centered at (cx, cy)
    function drawOrthoView(view, cx, cy, label, boxW, boxH) {
      const segs = view.segs.map(s => [
        cx + s[0] * k,
        cy - s[1] * k,
        cx + s[2] * k,
        cy - s[3] * k,
      ]);
      ctx.pushClip(innerX + 1, innerY + 1, innerW - 2, innerH - 2);
      if (cfg.showCenterlines) {
        const pad = 3.5;
        ctx.line(cx - boxW / 2 - pad, cy, cx + boxW / 2 + pad, cy, { stroke: '#94a3b8', strokeWidth: 0.14, dash: [3, 1.2, 0.8, 1.2] });
        ctx.line(cx, cy - boxH / 2 - pad, cx, cy + boxH / 2 + pad, { stroke: '#94a3b8', strokeWidth: 0.14, dash: [3, 1.2, 0.8, 1.2] });
      }
      ctx.segments(segs, { stroke: '#0f172a', strokeWidth: 0.28 });
      ctx.popClip();

      // View title badge below view
      const labelY = cy + boxH / 2 + (cfg.showDims && (label === 'FRONT' || label === 'RIGHT') ? 11.5 : 5.5);
      ctx.text(label, cx, labelY, { sizePt: 7, bold: true, align: 'center', color: '#475569' });
    }

    drawOrthoView(model.views.top,   topCx,   topCy,   'TOP',   fw, td);
    drawOrthoView(model.views.front, frontCx, frontCy, 'FRONT', fw, fh);
    drawOrthoView(model.views.right, rightCx, rightCy, 'RIGHT', rd, fh);

    // Subtle projection alignment guides between Top↔Front and Front↔Right
    ctx.line(frontCx - fw / 2, topCy + td / 2 + 2.5, frontCx - fw / 2, frontCy - fh / 2 - 2.5, { stroke: '#cbd5e1', strokeWidth: 0.12, dash: [1.5, 1.5] });
    ctx.line(frontCx + fw / 2, topCy + td / 2 + 2.5, frontCx + fw / 2, frontCy - fh / 2 - 2.5, { stroke: '#cbd5e1', strokeWidth: 0.12, dash: [1.5, 1.5] });

    // Overall Dimensions (W x D x H)
    if (cfg.showDims) {
      const u = cfg.units || 'mm';
      // Front Width (bottom)
      drawHorizDim(ctx, frontCx - fw / 2, frontCx + fw / 2, frontCy + fh / 2, frontCy + fh / 2 + 6.5, formatDim(model.W, u));
      // Front Height (left)
      drawVertDim(ctx, frontCx - fw / 2, frontCx - fw / 2 - 6.5, frontCy - fh / 2, frontCy + fh / 2, formatDim(model.H, u));
      // Top Depth (left)
      drawVertDim(ctx, topCx - fw / 2, topCx - fw / 2 - 6.5, topCy - td / 2, topCy + td / 2, formatDim(model.D, u));
      // Right Depth (bottom)
      drawHorizDim(ctx, rightCx - rd / 2, rightCx + rd / 2, rightCy + fh / 2, rightCy + fh / 2 + 6.5, formatDim(model.D, u));
    }

    // ISOMETRIC VIEW in upper-right quadrant
    const isoBoxX = Math.max(topCx + fw / 2 + 12, innerX + drawAreaW * 0.54);
    const isoBoxY = innerY + 6;
    const isoBoxW = Math.max(36, (innerX + drawAreaW - 4) - isoBoxX);
    const isoBoxH = Math.max(36, Math.min(td + gapY - 6, drawAreaH * 0.52));
    const isoCx = isoBoxX + isoBoxW / 2;
    const isoCy = isoBoxY + isoBoxH / 2;
    const isoK = Math.min(
      k,
      (isoBoxW - 10) / Math.max(1, model.views.iso.uw),
      (isoBoxH - 14) / Math.max(1, model.views.iso.vh)
    );
    const isoMidU = (model.views.iso.uMin + model.views.iso.uMax) / 2;
    const isoMidV = (model.views.iso.vMin + model.views.iso.vMax) / 2;

    ctx.pushClip(isoBoxX, isoBoxY, isoBoxW, isoBoxH);
    if (cfg.shadedIso && model.isoTris.length) {
      for (const t of model.isoTris) {
        const pts = t.pts.map(p => [isoCx + (p[0] - isoMidU) * isoK, isoCy - (p[1] - isoMidV) * isoK]);
        ctx.polygon(pts, { fill: t.fill });
      }
    }
    const isoSegs = model.views.iso.segs.map(s => [
      isoCx + (s[0] - isoMidU) * isoK,
      isoCy - (s[1] - isoMidV) * isoK,
      isoCx + (s[2] - isoMidU) * isoK,
      isoCy - (s[3] - isoMidV) * isoK,
    ]);
    ctx.segments(isoSegs, { stroke: '#0f172a', strokeWidth: 0.24 });
    ctx.popClip();
    ctx.text('ISOMETRIC', isoCx, isoBoxY + isoBoxH + 3.2, { sizePt: 7, bold: true, align: 'center', color: '#475569' });

    // Optional Cut List / Part Dimensions table
    if (showCutList) {
      const rowH = 4.6;
      const maxRows = Math.min(model.cutList.length, Math.max(4, Math.floor((tbY - innerY - 18) / rowH)));
      const hasMore = model.cutList.length > maxRows;
      const totalRows = maxRows + (hasMore ? 1 : 0);
      const tblH = 5.4 + totalRows * rowH;
      const tblX = tbX;
      const tblY = Math.max(innerY + 4, tbY - tblH - 3);
      const u = cfg.units || 'mm';

      ctx.rect(tblX, tblY, tbW, tblH, { fill: '#ffffff', stroke: '#334155', strokeWidth: 0.3 });
      ctx.rect(tblX, tblY, tbW, 5.4, { fill: '#f1f5f9', stroke: '#334155', strokeWidth: 0.25 });
      ctx.text('#', tblX + 3, tblY + 3.7, { sizePt: 6.5, bold: true, color: '#0f172a' });
      ctx.text('PART NAME', tblX + 10, tblY + 3.7, { sizePt: 6.5, bold: true, color: '#0f172a' });
      ctx.text('W × D × H', tblX + tbW - 2.5, tblY + 3.7, { sizePt: 6.5, bold: true, align: 'right', color: '#0f172a' });

      for (let i = 0; i < maxRows; i++) {
        const p = model.cutList[i];
        const ry = tblY + 5.4 + i * rowH;
        if (i % 2 === 1) ctx.rect(tblX + 0.2, ry, tbW - 0.4, rowH, { fill: '#f8fafc' });
        ctx.line(tblX, ry, tblX + tbW, ry, { stroke: '#e2e8f0', strokeWidth: 0.14 });
        ctx.text(String(i + 1), tblX + 3, ry + 3.2, { sizePt: 6.2, color: '#475569' });
        const nm = p.name.length > 22 ? p.name.slice(0, 21) + '…' : p.name;
        ctx.text(nm, tblX + 10, ry + 3.2, { sizePt: 6.2, color: '#0f172a' });
        const dims = `${formatDim(p.w, u)} × ${formatDim(p.d, u)} × ${formatDim(p.h, u)}`;
        ctx.text(dims, tblX + tbW - 2.5, ry + 3.2, { sizePt: 6.0, align: 'right', color: '#334155' });
      }
      if (hasMore) {
        const ry = tblY + 5.4 + maxRows * rowH;
        ctx.line(tblX, ry, tblX + tbW, ry, { stroke: '#cbd5e1', strokeWidth: 0.16 });
        ctx.text(`+ ${model.cutList.length - maxRows} more parts (${model.cutList.length} total)`, tblX + tbW / 2, ry + 3.2, { sizePt: 6.0, align: 'center', color: '#64748b' });
      }
    }

    // Engineering Title Block (bottom-right)
    ctx.rect(tbX, tbY, tbW, tbH, { fill: '#ffffff', stroke: '#0f172a', strokeWidth: 0.4 });
    // Horizontal dividers
    ctx.line(tbX, tbY + 9.5, tbX + tbW, tbY + 9.5, { stroke: '#334155', strokeWidth: 0.22 });
    ctx.line(tbX, tbY + 18, tbX + tbW, tbY + 18, { stroke: '#334155', strokeWidth: 0.22 });
    // Vertical dividers on bottom row
    const c1 = tbX + tbW * 0.34;
    const c2 = tbX + tbW * 0.67;
    ctx.line(c1, tbY + 18, c1, tbY + tbH, { stroke: '#334155', strokeWidth: 0.22 });
    ctx.line(c2, tbY + 18, c2, tbY + tbH, { stroke: '#334155', strokeWidth: 0.22 });

    // Row 1: Project Name
    ctx.text('PROJECT', tbX + 2.2, tbY + 3.1, { sizePt: 5.5, bold: true, color: '#64748b' });
    const projTitle = (cfg.projectTitle || model.projectName || 'ChipCAD Project').slice(0, 42);
    ctx.text(projTitle, tbX + 2.2, tbY + 7.6, { sizePt: 9.5, bold: true, color: '#0f172a' });

    // Row 2: Part / Drawing Title & Drawn By
    ctx.text('PART / VIEW', tbX + 2.2, tbY + 12.3, { sizePt: 5.5, bold: true, color: '#64748b' });
    const partTitle = (cfg.partTitle || model.selectedName || 'Part').slice(0, 32);
    ctx.text(partTitle, tbX + 2.2, tbY + 16.3, { sizePt: 7.8, bold: true, color: '#1e293b' });
    ctx.text('DRAWN BY', tbX + tbW - 2.2, tbY + 12.3, { sizePt: 5.5, bold: true, align: 'right', color: '#64748b' });
    ctx.text((cfg.drawnBy || 'ChipCAD').slice(0, 16), tbX + tbW - 2.2, tbY + 16.3, { sizePt: 7.2, align: 'right', color: '#334155' });

    // Row 3: Scale | Units | Date
    const scaleLabel = `1:${scaleDenom}${cfg.scale === 'auto' ? ' (Auto)' : ''}`;
    ctx.text('SCALE', tbX + 2.2, tbY + 20.8, { sizePt: 5.5, bold: true, color: '#64748b' });
    ctx.text(scaleLabel, tbX + 2.2, tbY + 24.4, { sizePt: 7.6, bold: true, color: '#0f172a' });

    ctx.text('UNITS', c1 + 2.2, tbY + 20.8, { sizePt: 5.5, bold: true, color: '#64748b' });
    ctx.text(cfg.units === 'in' ? 'Inches (in)' : 'Millimeters (mm)', c1 + 2.2, tbY + 24.4, { sizePt: 7.2, bold: true, color: '#0f172a' });

    ctx.text('DATE', c2 + 2.2, tbY + 20.8, { sizePt: 5.5, bold: true, color: '#64748b' });
    ctx.text(cfg.date || new Date().toISOString().slice(0, 10), c2 + 2.2, tbY + 24.4, { sizePt: 7.2, color: '#0f172a' });

    // Projection note bottom-left
    ctx.text(`THIRD-ANGLE PROJECTION · OVERALL: ${formatDim(model.W, cfg.units)} W × ${formatDim(model.D, cfg.units)} D × ${formatDim(model.H, cfg.units)} H · ChipCAD`,
      innerX + 3, innerY + innerH - 3, { sizePt: 6.2, color: '#64748b' });

    return { W, H, scaleDenom };
  }

  // =========================================================================
  // 5. DRAWING SHEET COMPOSER MODAL
  // =========================================================================
  let sheetModalEl = null;

  function closeSheetModal() {
    if (sheetModalEl) {
      sheetModalEl.remove();
      sheetModalEl = null;
    }
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 500);
  }

  function safeFilename(name, ext) {
    const clean = String(name || 'chipcad-drawing').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'chipcad-drawing';
    return clean + '.' + ext;
  }

  // =========================================================================
  // CC-99: Saved Drawing Sheets (persisted in scene_meta.drawingSheets inside the project file)
  // =========================================================================
  const SHEET_CFG_KEYS = ['scope', 'paper', 'orientation', 'scale', 'units', 'showDims', 'showCutList', 'shadedIso', 'showCenterlines', 'projectTitle', 'partTitle', 'drawnBy', 'date'];
  function savedSheets() {
    const st = window.ChipCAD?.getState?.();
    const arr = st?.scene_meta?.drawingSheets;
    return Array.isArray(arr) ? arr.filter(x => x && typeof x === 'object' && x.cfg).map(x => ({ id: String(x.id), name: String(x.name || 'Sheet'), cfg: { ...x.cfg }, selectedPartId: x.selectedPartId || null })) : [];
  }
  async function writeSavedSheets(list) {
    const api = window.ChipCAD;
    const st = api?.getState?.();
    if (!st) return false;
    const cur = (st.scene_meta && typeof st.scene_meta === 'object') ? { ...st.scene_meta } : {};
    cur.drawingSheets = list;
    st.scene_meta = cur;
    try {
      const r = await fetch('/api/scene/meta', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cur) });
      return r.ok;
    } catch (_) { return false; }
  }
  function pickCfg(cfg) { const o = {}; for (const k of SHEET_CFG_KEYS) if (cfg[k] !== undefined) o[k] = cfg[k]; return o; }

  function openDrawingSheetModal(saved) {
    closeSheetModal();
    const initialUnits = window.ChipCAD?.getUnits?.() || 'mm';
    const initialModel = gatherModelData('all');
    if (!initialModel) {
      window.ChipCAD?.showToast?.('Add or show at least one 3D part before creating a Drawing Sheet.', true);
      return;
    }

    let cfg = {
      scope: 'all',
      paper: 'letter',
      orientation: 'landscape',
      scale: 'auto',
      units: initialUnits,
      showDims: true,
      showCutList: initialModel.partCount > 1,
      shadedIso: true,
      showCenterlines: false,
      projectTitle: initialModel.projectName,
      partTitle: initialModel.selectedName,
      drawnBy: localStorage.getItem('chipcad.sheetDrawnBy') || 'ChipCAD',
      date: new Date().toISOString().slice(0, 10),
    };
    let currentSheetId = null;
    if (saved && saved.cfg) {
      cfg = { ...cfg, ...pickCfg(saved.cfg) };
      currentSheetId = saved.id || null;
    }

    const back = document.createElement('div');
    back.className = 'cc-sheet-backdrop';
    back.id = 'cc-sheet-backdrop';
    back.innerHTML = `
      <div class="cc-sheet-modal" role="dialog" aria-modal="true" aria-label="2D Drawing Sheet Composer">
        <div class="cc-sheet-head">
          <div class="cc-sheet-head-left">
            <span class="cc-sheet-title">2D Drawing Sheet</span>
            <span id="cc-sheet-scale-badge" class="cc-sheet-badge">1:1</span>
          </div>
          <div class="cc-sheet-head-actions">
            <button type="button" id="cc-sheet-save-proj" class="tb-btn chip-btn" title="Save this sheet setup into the project so it comes back when the project is opened">Save Sheet to Project</button>
            <button type="button" id="cc-sheet-dl-svg" class="tb-btn chip-btn" title="Download vector SVG">Download SVG</button>
            <button type="button" id="cc-sheet-dl-pdf" class="tb-btn chip-btn sp-primary" title="Download true-to-scale vector PDF">Download Vector PDF</button>
            <button type="button" id="cc-sheet-close" class="cc-modal-x" title="Close (Esc)">✕</button>
          </div>
        </div>
        <div class="cc-sheet-body">
          <aside class="cc-sheet-sidebar">
            <div class="cc-sh-sec">Project Sheets</div>
            <div id="cc-sh-saved" class="cc-sh-saved"></div>
            <div class="cc-sh-sec">Sheet Setup</div>
            <label class="cc-sh-field"><span>Parts Scope</span>
              <select id="cc-sh-scope">
                <option value="all">All Visible Parts (${initialModel.partCount})</option>
                <option value="selected">Selected Part Only</option>
              </select>
            </label>
            <label class="cc-sh-field"><span>Paper Size</span>
              <select id="cc-sh-paper">
                <option value="letter">Letter (8.5 × 11 in)</option>
                <option value="tabloid">Tabloid (11 × 17 in)</option>
                <option value="a4">A4 (210 × 297 mm)</option>
                <option value="a3">A3 (297 × 420 mm)</option>
              </select>
            </label>
            <div class="cc-sh-row2">
              <label class="cc-sh-field"><span>Orientation</span>
                <select id="cc-sh-orient">
                  <option value="landscape">Landscape</option>
                  <option value="portrait">Portrait</option>
                </select>
              </label>
              <label class="cc-sh-field"><span>Units</span>
                <select id="cc-sh-units">
                  <option value="in"${cfg.units === 'in' ? ' selected' : ''}>Inches (in)</option>
                  <option value="mm"${cfg.units === 'mm' ? ' selected' : ''}>Millimeters (mm)</option>
                </select>
              </label>
            </div>
            <label class="cc-sh-field"><span>Engineering Scale</span>
              <select id="cc-sh-scale">
                <option value="auto">Auto Fit</option>
                <option value="1">1:1 (Full Size)</option>
                <option value="2">1:2</option>
                <option value="4">1:4</option>
                <option value="8">1:8</option>
                <option value="10">1:10</option>
                <option value="20">1:20</option>
              </select>
            </label>

            <div class="cc-sh-sec">Annotations</div>
            <label class="cc-sh-chk"><input type="checkbox" id="cc-sh-dims" checked /> Overall Dimensions (W × D × H)</label>
            <label class="cc-sh-chk"><input type="checkbox" id="cc-sh-cutlist"${cfg.showCutList ? ' checked' : ''} /> Cut List / Part Dimensions Table</label>
            <label class="cc-sh-chk"><input type="checkbox" id="cc-sh-iso" checked /> Shaded Isometric View</label>
            <label class="cc-sh-chk"><input type="checkbox" id="cc-sh-center" /> View Centerlines</label>

            <div class="cc-sh-sec">Title Block</div>
            <label class="cc-sh-field"><span>Project Name</span>
              <input type="text" id="cc-sh-proj" value="${xmlEsc(cfg.projectTitle)}" />
            </label>
            <label class="cc-sh-field"><span>Part / Drawing Title</span>
              <input type="text" id="cc-sh-part" value="${xmlEsc(cfg.partTitle)}" />
            </label>
            <div class="cc-sh-row2">
              <label class="cc-sh-field"><span>Drawn By</span>
                <input type="text" id="cc-sh-by" value="${xmlEsc(cfg.drawnBy)}" />
              </label>
              <label class="cc-sh-field"><span>Date</span>
                <input type="text" id="cc-sh-date" value="${xmlEsc(cfg.date)}" />
              </label>
            </div>
          </aside>
          <div class="cc-sheet-stage">
            <div id="cc-sheet-preview" class="cc-sheet-paper"></div>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(back);
    sheetModalEl = back;

    const $id = (id) => back.querySelector('#' + id);
    let currentModel = initialModel;

    function refreshPreview() {
      currentModel = gatherModelData(cfg.scope) || initialModel;
      const basePaper = PAPER_SIZES[cfg.paper] || PAPER_SIZES.letter;
      const W = cfg.orientation === 'landscape' ? Math.max(basePaper.w, basePaper.h) : Math.min(basePaper.w, basePaper.h);
      const H = cfg.orientation === 'landscape' ? Math.min(basePaper.w, basePaper.h) : Math.max(basePaper.w, basePaper.h);
      const svg = new SvgRenderer(W, H);
      const info = renderDrawingSheet(svg, currentModel, cfg);
      const previewEl = $id('cc-sheet-preview');
      previewEl.innerHTML = svg.buildString();
      const svgEl = previewEl.querySelector('svg');
      if (svgEl) {
        svgEl.style.width = '100%';
        svgEl.style.height = 'auto';
        svgEl.style.display = 'block';
      }
      previewEl.style.aspectRatio = `${W} / ${H}`;
      const badge = $id('cc-sheet-scale-badge');
      if (badge) badge.textContent = `Scale 1:${info.scaleDenom}${cfg.scale === 'auto' ? ' (Auto)' : ''} · ${cfg.paper.toUpperCase()}`;
    }

    function generatePdfBytes() {
      const m = gatherModelData(cfg.scope) || initialModel;
      const basePaper = PAPER_SIZES[cfg.paper] || PAPER_SIZES.letter;
      const W = cfg.orientation === 'landscape' ? Math.max(basePaper.w, basePaper.h) : Math.min(basePaper.w, basePaper.h);
      const H = cfg.orientation === 'landscape' ? Math.min(basePaper.w, basePaper.h) : Math.max(basePaper.w, basePaper.h);
      const pdf = new PdfRenderer(W, H);
      renderDrawingSheet(pdf, m, cfg);
      return pdf.buildBytes();
    }

    function generateSvgString() {
      const m = gatherModelData(cfg.scope) || initialModel;
      const basePaper = PAPER_SIZES[cfg.paper] || PAPER_SIZES.letter;
      const W = cfg.orientation === 'landscape' ? Math.max(basePaper.w, basePaper.h) : Math.min(basePaper.w, basePaper.h);
      const H = cfg.orientation === 'landscape' ? Math.min(basePaper.w, basePaper.h) : Math.max(basePaper.w, basePaper.h);
      const svg = new SvgRenderer(W, H);
      renderDrawingSheet(svg, m, cfg);
      return svg.buildString();
    }

    // Wire inputs
    $id('cc-sh-scope').onchange = (e) => {
      cfg.scope = e.target.value;
      const m = gatherModelData(cfg.scope);
      if (m) {
        cfg.partTitle = m.selectedName;
        $id('cc-sh-part').value = cfg.partTitle;
      }
      refreshPreview();
    };
    $id('cc-sh-paper').onchange = (e) => { cfg.paper = e.target.value; refreshPreview(); };
    $id('cc-sh-orient').onchange = (e) => { cfg.orientation = e.target.value; refreshPreview(); };
    $id('cc-sh-units').onchange = (e) => { cfg.units = e.target.value; refreshPreview(); };
    $id('cc-sh-scale').onchange = (e) => { cfg.scale = e.target.value; refreshPreview(); };
    $id('cc-sh-dims').onchange = (e) => { cfg.showDims = e.target.checked; refreshPreview(); };
    $id('cc-sh-cutlist').onchange = (e) => { cfg.showCutList = e.target.checked; refreshPreview(); };
    $id('cc-sh-iso').onchange = (e) => { cfg.shadedIso = e.target.checked; refreshPreview(); };
    $id('cc-sh-center').onchange = (e) => { cfg.showCenterlines = e.target.checked; refreshPreview(); };
    $id('cc-sh-proj').oninput = (e) => { cfg.projectTitle = e.target.value; refreshPreview(); };
    $id('cc-sh-part').oninput = (e) => { cfg.partTitle = e.target.value; refreshPreview(); };
    $id('cc-sh-by').oninput = (e) => {
      cfg.drawnBy = e.target.value;
      try { localStorage.setItem('chipcad.sheetDrawnBy', cfg.drawnBy); } catch (_) {}
      refreshPreview();
    };
    $id('cc-sh-date').oninput = (e) => { cfg.date = e.target.value; refreshPreview(); };

    $id('cc-sheet-dl-pdf').onclick = () => {
      const bytes = generatePdfBytes();
      const blob = new Blob([bytes], { type: 'application/pdf' });
      const fname = safeFilename(cfg.projectTitle + '-sheet', 'pdf');
      triggerDownload(blob, fname);
      window.ChipCAD?.showToast?.(`Downloaded vector PDF (${fname}, ${Math.round(bytes.length / 1024)} KB)`);
    };
    $id('cc-sheet-dl-svg').onclick = () => {
      const text = generateSvgString();
      const blob = new Blob([text], { type: 'image/svg+xml;charset=utf-8' });
      const fname = safeFilename(cfg.projectTitle + '-sheet', 'svg');
      triggerDownload(blob, fname);
      window.ChipCAD?.showToast?.(`Downloaded vector SVG (${fname})`);
    };

    // CC-99: saved sheets list + persistence
    function syncControlsFromCfg() {
      const set = (id, v) => { const el = $id(id); if (el) el.value = v; };
      const chk = (id, v) => { const el = $id(id); if (el) el.checked = !!v; };
      set('cc-sh-scope', cfg.scope); set('cc-sh-paper', cfg.paper); set('cc-sh-orient', cfg.orientation);
      set('cc-sh-units', cfg.units); set('cc-sh-scale', String(cfg.scale));
      chk('cc-sh-dims', cfg.showDims); chk('cc-sh-cutlist', cfg.showCutList); chk('cc-sh-iso', cfg.shadedIso); chk('cc-sh-center', cfg.showCenterlines);
      set('cc-sh-proj', cfg.projectTitle); set('cc-sh-part', cfg.partTitle); set('cc-sh-by', cfg.drawnBy); set('cc-sh-date', cfg.date);
    }
    syncControlsFromCfg();
    const headTitle = back.querySelector('.cc-sheet-title');
    function renderSavedList() {
      const host = $id('cc-sh-saved');
      if (!host) return;
      const list = savedSheets();
      const cur = list.find(x => x.id === currentSheetId);
      if (headTitle) headTitle.textContent = cur ? '2D Drawing Sheet \u00b7 ' + cur.name : '2D Drawing Sheet';
      let h = '';
      if (!list.length) h += '<div class="cc-sh-saved-empty">No saved sheets yet. Set up this sheet, then click \u201cSave Sheet to Project\u201d.</div>';
      for (const sh of list) {
        h += '<div class="cc-sh-saved-row' + (sh.id === currentSheetId ? ' active' : '') + '">' +
          '<button type="button" class="cc-sh-saved-open" data-sheet-open="' + xmlEsc(sh.id) + '" title="Open this saved sheet">' + xmlEsc(sh.name) + '</button>' +
          '<button type="button" class="cc-sh-saved-del" data-sheet-del="' + xmlEsc(sh.id) + '" title="Remove this saved sheet from the project">&times;</button></div>';
      }
      h += '<div class="cc-sh-saved-actions">' +
        (cur ? '<button type="button" class="tb-btn chip-btn" data-sheet-act="update" title="Overwrite the open saved sheet with the current setup">Update This Sheet</button>' : '') +
        '<button type="button" class="tb-btn chip-btn" data-sheet-act="new" title="Save the current setup as a new sheet in this project">+ Save as New Sheet</button></div>';
      host.innerHTML = h;
    }
    async function saveSheetAsNew() {
      const list = savedSheets();
      const base = cfg.partTitle || cfg.projectTitle || 'Sheet';
      const name = window.prompt('Sheet name', list.length ? base + ' ' + (list.length + 1) : base);
      if (name == null) return;
      const nm = String(name).trim() || ('Sheet ' + (list.length + 1));
      const id = 'sh_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      list.push({ id, name: nm, cfg: pickCfg(cfg), selectedPartId: window.ChipCAD?.getSelectedPartId?.() || null });
      if (await writeSavedSheets(list)) { currentSheetId = id; window.ChipCAD?.showToast?.('Saved sheet \u201c' + nm + '\u201d in this project'); }
      renderSavedList();
    }
    async function updateCurrentSheet() {
      const list = savedSheets();
      const i = list.findIndex(x => x.id === currentSheetId);
      if (i < 0) return saveSheetAsNew();
      list[i] = { ...list[i], cfg: pickCfg(cfg) };
      if (await writeSavedSheets(list)) window.ChipCAD?.showToast?.('Updated sheet \u201c' + list[i].name + '\u201d');
      renderSavedList();
    }
    $id('cc-sh-saved').addEventListener('click', async (e) => {
      const t = e.target.closest('button');
      if (!t) return;
      if (t.dataset.sheetOpen) {
        const sh = savedSheets().find(x => x.id === t.dataset.sheetOpen);
        if (!sh) return;
        cfg = { ...cfg, ...pickCfg(sh.cfg) };
        currentSheetId = sh.id;
        syncControlsFromCfg();
        refreshPreview();
        renderSavedList();
      } else if (t.dataset.sheetDel) {
        const list = savedSheets();
        const sh = list.find(x => x.id === t.dataset.sheetDel);
        if (!sh || !window.confirm('Remove saved sheet \u201c' + sh.name + '\u201d from this project?')) return;
        await writeSavedSheets(list.filter(x => x.id !== sh.id));
        if (currentSheetId === sh.id) currentSheetId = null;
        renderSavedList();
      } else if (t.dataset.sheetAct === 'new') {
        await saveSheetAsNew();
      } else if (t.dataset.sheetAct === 'update') {
        await updateCurrentSheet();
      }
    });
    $id('cc-sheet-save-proj').onclick = () => { if (currentSheetId && savedSheets().some(x => x.id === currentSheetId)) updateCurrentSheet(); else saveSheetAsNew(); };
    renderSavedList();

    $id('cc-sheet-close').onclick = closeSheetModal;
    back.addEventListener('pointerdown', (e) => { if (e.target === back) closeSheetModal(); });
    const onKey = (e) => {
      if (e.key === 'Escape' && sheetModalEl) {
        e.stopPropagation();
        closeSheetModal();
        window.removeEventListener('keydown', onKey, true);
      }
    };
    window.addEventListener('keydown', onKey, true);

    // Expose programmatic test helper for automated verification
    window.ChipCADSheets._lastGenerator = { generatePdfBytes, generateSvgString, refreshPreview };
    refreshPreview();
  }

  // =========================================================================
  // 6. SEARCHABLE, INSTANT-APPLY PREFERENCES (inside #settings-popover)
  // =========================================================================
  function initSearchableSettings() {
    const search = document.getElementById('sp-search');
    const pop = document.getElementById('settings-popover');
    if (!search || !pop) return;

    const emptyMsg = document.getElementById('sp-search-empty');

    function applyFilter() {
      const q = search.value.trim().toLowerCase();
      const pane = document.getElementById('sp-pane-general') || pop;
      const cats = Array.from(pane.querySelectorAll('.sp-cat-group'));
      let anyVisible = false;

      for (const cat of cats) {
        const items = Array.from(cat.querySelectorAll('[data-sp-item]'));
        let catHasMatch = false;
        for (const item of items) {
          const kw = ((item.dataset.spKw || '') + ' ' + item.textContent).toLowerCase();
          const match = !q || kw.includes(q);
          item.classList.toggle('sp-filtered-out', !match);
          if (match) { catHasMatch = true; anyVisible = true; }
        }
        cat.classList.toggle('sp-filtered-out', !catHasMatch);
      }
      if (emptyMsg) emptyMsg.classList.toggle('hidden', anyVisible || !q);
    }

    search.addEventListener('input', applyFilter);
    search.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape' && search.value) {
        search.value = '';
        applyFilter();
      }
    });
    search.addEventListener('click', (e) => e.stopPropagation());

    // Reset filter when reopening settings
    document.getElementById('btn-settings')?.addEventListener('click', () => {
      search.value = '';
      applyFilter();
    });
  }

  // =========================================================================
  // 7. ONE-LINK LAN LIVE VIEW (?view=live) & SHARE MODAL
  // =========================================================================
  let shareModalEl = null;

  function closeShareModal() {
    if (shareModalEl) {
      shareModalEl.remove();
      shareModalEl = null;
    }
  }

  function openShareLanModal() {
    closeShareModal();
    const loc = window.location;
    const isLoopback = loc.hostname === '127.0.0.1' || loc.hostname === 'localhost' || loc.hostname === '::1';
    const port = loc.port || (loc.protocol === 'https:' ? '443' : '80');
    const savedHost = localStorage.getItem('chipcad.lanHost') || '';
    const defaultHost = isLoopback && savedHost ? savedHost : loc.hostname;

    const buildUrl = (host) => {
      const h = (host || loc.hostname).trim() || loc.hostname;
      const proto = loc.protocol || 'http:';
      return `${proto}//${h}${port ? ':' + port : ''}/?view=live`;
    };

    const back = document.createElement('div');
    back.className = 'cc-modal-backdrop';
    back.id = 'cc-lan-backdrop';
    back.innerHTML = `
      <div class="cc-modal cc-lan-modal" role="dialog" aria-modal="true" aria-label="Share LAN Live View">
        <div class="cc-modal-head">
          <div class="cc-modal-title">Share LAN Live View</div>
          <button type="button" class="cc-modal-x" id="cc-lan-close" title="Close">✕</button>
        </div>
        <div class="cc-lan-desc">
          Share a read-only 3D Live Viewer link on your shop Wi-Fi. Viewers can orbit, zoom, and toggle parts while seeing your edits update automatically every 2.5 seconds — with zero risk of accidental changes.
        </div>
        ${isLoopback ? `
        <label class="cc-sh-field" style="margin-top:4px">
          <span>Shop PC LAN IP or Hostname (optional)</span>
          <input type="text" id="cc-lan-host" placeholder="e.g. 192.168.1.50 or littlefoot" value="${xmlEsc(savedHost)}" />
        </label>
        ` : ''}
        <div class="cc-lan-url-row">
          <input type="text" id="cc-lan-url" class="cc-lan-url-input" readonly value="${xmlEsc(buildUrl(defaultHost))}" />
          <button type="button" id="cc-lan-copy" class="tb-btn chip-btn sp-primary">Copy Link</button>
        </div>
        ${isLoopback ? `
        <div class="cc-lan-note">
          <b>Heads-up:</b> ChipCAD is currently on <code>${xmlEsc(loc.hostname)}:${xmlEsc(port)}</code>. To open this link from another shop device (tablet, phone, or CNC PC), make sure ChipCAD is started with LAN access (<code>--host 0.0.0.0</code> or port-forwarded) and use this computer's LAN IP above.
        </div>
        ` : `
        <div class="cc-lan-note">
          Anyone on your local network can open this URL in a browser to follow along live.
        </div>
        `}
        <div class="cc-modal-foot" style="justify-content:flex-end;margin-top:6px">
          <button type="button" id="cc-lan-open" class="tb-btn chip-btn">Open Live View ↗</button>
          <button type="button" id="cc-lan-done" class="tb-btn chip-btn">Close</button>
        </div>
      </div>
    `;
    document.body.appendChild(back);
    shareModalEl = back;

    const urlInput = back.querySelector('#cc-lan-url');
    const hostInput = back.querySelector('#cc-lan-host');
    const copyBtn = back.querySelector('#cc-lan-copy');

    if (hostInput) {
      hostInput.addEventListener('input', () => {
        const v = hostInput.value.trim();
        try { localStorage.setItem('chipcad.lanHost', v); } catch (_) {}
        urlInput.value = buildUrl(v || loc.hostname);
      });
    }

    copyBtn.onclick = async () => {
      const text = urlInput.value;
      try {
        await navigator.clipboard.writeText(text);
      } catch (_) {
        urlInput.select();
        document.execCommand('copy');
      }
      copyBtn.textContent = 'Copied!';
      window.ChipCAD?.showToast?.('Live View URL copied to clipboard');
      setTimeout(() => { if (copyBtn) copyBtn.textContent = 'Copy Link'; }, 1800);
    };

    back.querySelector('#cc-lan-open').onclick = () => {
      window.open(loc.origin + '/?view=live', '_blank', 'noopener');
    };
    back.querySelector('#cc-lan-close').onclick = closeShareModal;
    back.querySelector('#cc-lan-done').onclick = closeShareModal;
    back.addEventListener('pointerdown', (e) => { if (e.target === back) closeShareModal(); });
  }

  function stateSignature(st) {
    if (!st || !Array.isArray(st.parts)) return 'empty';
    return (st.name || '') + '|' + st.parts.map(p => {
      const posLen = p.mesh?.positions?.length || 0;
      const edgeLen = p.mesh?.edges?.length || 0;
      const p0 = posLen >= 3 ? Math.round(p.mesh.positions[0] * 10) : 0;
      const pN = posLen >= 3 ? Math.round(p.mesh.positions[posLen - 1] * 10) : 0;
      return `${p.id}:${p.name}:${p.visible !== false}:${p.color}:${posLen}:${edgeLen}:${p0}:${pN}`;
    }).join(';');
  }

  function initLiveViewMode() {
    const params = new URLSearchParams(window.location.search);
    if (params.get('view') !== 'live') return;

    document.documentElement.setAttribute('data-live-view', 'true');
    document.title = 'ChipCAD — Live Viewer';

    const localHidden = new Set();
    let lastSig = '';
    let pollTimer = null;

    const hud = document.createElement('div');
    hud.id = 'cc-live-hud';
    hud.className = 'cc-live-hud';
    hud.innerHTML = `
      <div class="cc-live-pill">
        <span class="cc-live-dot" title="Auto-syncing with ChipCAD"></span>
        <span class="cc-live-tag">LIVE</span>
        <span id="cc-live-title" class="cc-live-title">Connecting…</span>
        <span id="cc-live-meta" class="cc-live-meta"></span>
        <div class="cc-live-actions">
          <button type="button" id="cc-live-parts-btn" class="cc-live-btn" title="Show/hide parts locally">Parts</button>
          <button type="button" id="cc-live-fit-btn" class="cc-live-btn" title="Fit model in view">Fit</button>
          <button type="button" id="cc-live-theme-btn" class="cc-live-btn" title="Switch Light / Dark theme">Theme</button>
          <a href="/" class="cc-live-btn cc-live-exit" title="Open full ChipCAD editor">Editor</a>
        </div>
      </div>
      <div id="cc-live-parts-drawer" class="cc-live-parts-drawer hidden"></div>
    `;
    document.body.appendChild(hud);

    const titleEl = hud.querySelector('#cc-live-title');
    const metaEl = hud.querySelector('#cc-live-meta');
    const drawer = hud.querySelector('#cc-live-parts-drawer');

    function applyLocalVisibility() {
      const api = window.ChipCAD;
      if (!api) return;
      const st = api.getState?.();
      if (!st || !Array.isArray(st.parts)) return;
      for (const p of st.parts) {
        const entry = api.getPartMeshEntry?.(p.id);
        if (!entry) continue;
        const show = !localHidden.has(p.id);
        if (entry.mesh) entry.mesh.visible = show;
        if (entry.edges) entry.edges.visible = show;
      }
    }

    function renderLivePartsDrawer(st) {
      if (!st || !Array.isArray(st.parts) || !st.parts.length) {
        drawer.innerHTML = '<div class="cc-live-empty">No parts in scene yet.</div>';
        return;
      }
      drawer.innerHTML = st.parts.map(p => {
        const vis = !localHidden.has(p.id);
        return `<label class="cc-live-part-row">
          <input type="checkbox" data-part-id="${xmlEsc(p.id)}"${vis ? ' checked' : ''} />
          <span class="cc-live-swatch" style="background:${xmlEsc(p.color || '#94a3b8')}"></span>
          <span class="cc-live-pname">${xmlEsc(p.name || p.id)}</span>
        </label>`;
      }).join('');
    }

    drawer.addEventListener('change', (e) => {
      const cb = e.target.closest('input[data-part-id]');
      if (!cb) return;
      const id = cb.dataset.partId;
      if (cb.checked) localHidden.delete(id);
      else localHidden.add(id);
      applyLocalVisibility();
    });

    hud.querySelector('#cc-live-parts-btn').onclick = () => {
      drawer.classList.toggle('hidden');
      renderLivePartsDrawer(window.ChipCAD?.getState?.());
    };

    hud.querySelector('#cc-live-fit-btn').onclick = () => {
      document.getElementById('nav-fit')?.click() || document.getElementById('nav-home')?.click();
    };

    hud.querySelector('#cc-live-theme-btn').onclick = () => {
      if (!window.chipcadTheme) return;
      const cur = window.chipcadTheme.resolved();
      window.chipcadTheme.set(cur === 'dark' ? 'light' : 'dark');
    };

    async function pollState() {
      try {
        const res = await fetch('/api/state', { cache: 'no-store' });
        if (!res.ok) return;
        const st = await res.json();
        const sig = stateSignature(st);
        const nowStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        titleEl.textContent = st.name || 'ChipCAD Model';
        metaEl.textContent = `${(st.parts || []).length} parts · synced ${nowStr}`;

        if (sig !== lastSig) {
          lastSig = sig;
          if (window.ChipCAD?.applyState) {
            window.ChipCAD.applyState(st);
            applyLocalVisibility();
            if (!drawer.classList.contains('hidden')) renderLivePartsDrawer(st);
          }
        }
      } catch (_) {
        metaEl.textContent = 'reconnecting…';
      }
    }

    // Trigger resize so Three.js fills the full-screen live viewport cleanly
    setTimeout(() => {
      window.dispatchEvent(new Event('resize'));
      pollState();
      pollTimer = setInterval(pollState, 2500);
    }, 350);

    window.addEventListener('beforeunload', () => { if (pollTimer) clearInterval(pollTimer); });
  }

  // =========================================================================
  // 8. BOOTSTRAP & PUBLIC API
  // =========================================================================
  window.ChipCADSheets = {
    openDrawingSheet: (saved) => openDrawingSheetModal(saved && saved.cfg ? saved : undefined),
    getSavedSheets: savedSheets,
    openSavedSheet: (id) => { const sh = savedSheets().find(x => x.id === id || x.name === id); if (sh) openDrawingSheetModal(sh); return !!sh; },
    closeDrawingSheet: closeSheetModal,
    openShareLan: openShareLanModal,
    closeShareLan: closeShareModal,
    gatherModelData,
    PdfRenderer,
    SvgRenderer,
    renderDrawingSheet,
  };

  function boot() {
    initSearchableSettings();
    initLiveViewMode();

    // Wire top-bar quick buttons if present
    document.getElementById('btn-drawing-sheet')?.addEventListener('click', (e) => {
      e.stopPropagation();
      openDrawingSheetModal();
    });
    document.getElementById('btn-share-lan')?.addEventListener('click', (e) => {
      e.stopPropagation();
      openShareLanModal();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
