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
  const STANDARD_SCALES = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32, 40, 50, 100]; // CC-149 finer ladder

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
      const mk = opts.mark ? ` class="${opts.mark}"` + (opts.markAttrs || '') : '';
      this.els.push(`<rect${mk} x="${fmtNum(x)}" y="${fmtNum(y)}" width="${fmtNum(w)}" height="${fmtNum(h)}" fill="${fill}" stroke="${stroke}" stroke-width="${fmtNum(sw)}"${dash}/>`);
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
    const sheetParts = []; // CC-149: per-part geometry for the Exploded Isometric View

    for (const part of parts) {
      if (part.is_reference) continue;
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
      sheetParts.push({ id: part.id, name: part.name || 'Part', color: part.color || '#cbd5e1',
        edges: Array.from(edges), tris: [],
        center: [(px0 + px1) / 2, (py0 + py1) / 2, (pz0 + pz1) / 2],
        bbox: [px0, py0, pz0, px1, py1, pz1], material: part.material || '' }); // CC-164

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
        sheetParts[sheetParts.length - 1].tris.push([a, b, c, [nx, ny, nz]]);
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
      projectName: sheetProjectName(st),
      partCount: parts.length,
      selectedName: sheetIsolateName() || (parts.length === 1 ? parts[0].name : (sheetProjectName(st) !== 'Untitled Project' ? sheetProjectName(st) : 'All Parts')),
      W, D, H,
      cutList,
      views: { front, top, right, iso },
      isoTris,
      parts: sheetParts,
      cx, cy, cz,
      textLabels: Array.isArray(st?.scene_meta?.textLabels) ? st.scene_meta.textLabels : [],
    };
  }

  function sheetLabels() {
    const api = window.ChipCAD;
    const st = api?.getState?.();
    const list = (window.ChipCADTextLabels && window.ChipCADTextLabels.getLabels)
      ? window.ChipCADTextLabels.getLabels()
      : (Array.isArray(st?.scene_meta?.textLabels) ? st.scene_meta.textLabels : []);
    return (list || []).filter(l => l && l.text);
  }

  function projectSheetLabel(label, viewName, model) {
    const core = window.ChipCADTextLabelsCore;
    if (core && core.projectLabelForSheet) return core.projectLabelForSheet(label, viewName, model);
    const p = label.anchor || [0, 0, 0];
    if (viewName === 'front') return [p[0] - (model.cx || 0), p[2] - (model.cz || 0)];
    if (viewName === 'top') return [p[0] - (model.cx || 0), p[1] - (model.cy || 0)];
    if (viewName === 'right') return [p[1] - (model.cy || 0), p[2] - (model.cz || 0)];
    return [p[0] - (model.cx || 0), p[2] - (model.cz || 0)];
  }

  function drawSheetTextLabels(ctx, model, viewName, cx, cy, k) {
    const labels = sheetLabels();
    if (!labels.length) return;
    let screenSlot = 0;
    for (const lab of labels) {
      const screenOnly = lab.kind === 'screen' || lab.leader === false;
      if (screenOnly && viewName !== 'top') continue;
      const uv = projectSheetLabel(lab, viewName, model);
      const ax = cx + uv[0] * k;
      const ay = cy - uv[1] * k;
      const lines = String(lab.text || '').split(/\n/);
      let tx = screenOnly ? (cx - 28) : (ax + 8);
      let ty = screenOnly ? (cy - 18 + screenSlot * 4) : (ay - 8);
      if (screenOnly) screenSlot += 1;
      if (lab.leader !== false && lab.kind !== 'screen') {
        ctx.line(ax, ay, tx, ty, { stroke: '#0f172a', strokeWidth: 0.22 });
        const arrow = lab.arrow || 'closed';
        if (arrow === 'dot') ctx.rect(ax - 0.6, ay - 0.6, 1.2, 1.2, { fill: '#0f172a' });
        else if (arrow !== 'none') {
          ctx.line(ax, ay, ax + 2.2, ay - 1.1, { stroke: '#0f172a', strokeWidth: 0.22 });
          ctx.line(ax, ay, ax + 2.2, ay + 1.1, { stroke: '#0f172a', strokeWidth: 0.22 });
        }
      } else {
        tx = ax; ty = ay;
      }
      lines.forEach((line, i) => {
        ctx.text(line, tx + 1.2, ty + i * 3.1, { sizePt: 7, color: '#0f172a' });
      });
    }
  }

  // =========================================================================
  // CC-149: project / isolated-group naming + exploded isometric geometry
  // =========================================================================
  function isUntitledName(n) { return !n || /^untitled(\s+\d+)?(\s+project)?$/i.test(String(n).trim()); }
  function sheetProjectName(st) {
    const cands = [];
    try { cands.push(st?.project_name, st?.name, window.ChipCAD?.getState?.()?.project_name); } catch (_) {}
    try { const t = window.ChipCADTabs?.active?.(); if (t) { cands.push(t.name); if (t.file) cands.push(String(t.file).split(/[\\/]/).pop()); } } catch (_) {}
    try { const cf = window.ChipCADFiles?.getCurrentFile?.(); if (cf) cands.push(String(cf).split(/[\\/]/).pop()); } catch (_) {}
    try { cands.push(String(document.title || '').replace(/\s+[—-]\s+ChipCAD.*$/i, '')); } catch (_) {}
    for (let c of cands) {
      if (!c) continue;
      c = String(c).replace(/\.chipcad(\.json)?(\.gz)?$/i, '').replace(/\.json$/i, '').trim();
      if (!isUntitledName(c) && !/^chipcad$/i.test(c)) return c;
    }
    return 'Untitled Project';
  }
  function sheetIsolateName() {
    try { const iso = window.ChipCAD?.getIsolateState?.(); if (iso && iso.active && iso.name) return String(iso.name); } catch (_) {}
    return '';
  }

  function buildExplodedIso(model, pct) {
    const parts = model.parts || [];
    if (parts.length < 2) return null;
    const f = Math.max(0, Math.min(1, (pct == null ? 75 : pct) / 100));
    let offs = {};
    try { if (window.ChipCADExplode?.getOffsets) offs = window.ChipCADExplode.getOffsets(parts.map(p => p.id), 1) || {}; } catch (_) {}
    const INV_SQRT2 = 1 / Math.SQRT2, INV_SQRT6 = 1 / Math.sqrt(6), INV_SQRT3 = 1 / Math.sqrt(3);
    const P = (x, y, z) => [(x + y) * INV_SQRT2, (-x + y + 2 * z) * INV_SQRT6, (x - y + z) * INV_SQRT3];
    const viewDir = [INV_SQRT3, -INV_SQRT3, INV_SQRT3];
    const L = [0.45, -0.55, 0.70]; const ll = Math.hypot(L[0], L[1], L[2]);
    const light = L.map(v => v / ll);
    const out = { tris: [], segs: [], labels: [], uMin: Infinity, uMax: -Infinity, vMin: Infinity, vMax: -Infinity };
    const grow = (u, v) => { if (u < out.uMin) out.uMin = u; if (u > out.uMax) out.uMax = u; if (v < out.vMin) out.vMin = v; if (v > out.vMax) out.vMax = v; };
    parts.forEach((p, i) => {
      const o = offs[String(p.id)] || [0, 0, 0];
      const ox = o[0] * f, oy = o[1] * f, oz = o[2] * f;
      for (const t of p.tris) {
        const n = t[3];
        if (n[0] * viewDir[0] + n[1] * viewDir[1] + n[2] * viewDir[2] <= 0.001) continue;
        const pa = P(t[0][0] + ox, t[0][1] + oy, t[0][2] + oz);
        const pb = P(t[1][0] + ox, t[1][1] + oy, t[1][2] + oz);
        const pc = P(t[2][0] + ox, t[2][1] + oy, t[2][2] + oz);
        const ndl = Math.max(0, n[0] * light[0] + n[1] * light[1] + n[2] * light[2]);
        const shade = 0.74 + 0.24 * ndl;
        const [r, g, b] = hexToRgb01(p.color);
        const hex = '#' + [r, g, b].map(v => Math.round(Math.min(1, (0.38 + 0.62 * v) * shade) * 255).toString(16).padStart(2, '0')).join('');
        out.tris.push({ pts: [[pa[0], pa[1]], [pb[0], pb[1]], [pc[0], pc[1]]], depth: (pa[2] + pb[2] + pc[2]) / 3, fill: hex });
      }
      const e = p.edges;
      for (let k = 0; k + 5 < e.length; k += 6) {
        const a = P(e[k] + ox, e[k + 1] + oy, e[k + 2] + oz);
        const b = P(e[k + 3] + ox, e[k + 4] + oy, e[k + 5] + oz);
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.05) continue;
        out.segs.push([a[0], a[1], b[0], b[1]]);
        grow(a[0], a[1]); grow(b[0], b[1]);
      }
      const c = P(p.center[0] + ox, p.center[1] + oy, p.center[2] + oz);
      out.labels.push({ num: i + 1, u: c[0], v: c[1], name: p.name });
    });
    out.tris.sort((a, b) => a.depth - b.depth);
    if (!isFinite(out.uMin)) { out.uMin = -1; out.uMax = 1; out.vMin = -1; out.vMax = 1; }
    return out;
  }

  // =========================================================================
  // 4. SHEET LAYOUT & RENDERING (shared by SVG preview and Vector PDF)
  // =========================================================================
  // CC-149: compact third-angle layout. Returns the view gaps / dimension margins and the
  // largest clean scale (smallest ladder denominator) that lets TOP + FRONT + RIGHT fill the
  // orthographic region (left of the Isometric / Exploded view column).
  const LAY = { gapX: 16, gapY: 14, mL: 15, mB: 15, mT: 3, mR: 4, lbl: 6 };
  function orthoNeed(model, cfg) {
    const dims = cfg.showDims !== false;
    const mL = dims ? LAY.mL : 4;
    const mB = (dims ? LAY.mB : 3) + LAY.lbl;
    return {
      w: mL + model.W + LAY.gapX + model.D + LAY.mR,
      h: LAY.mT + model.D + LAY.lbl + LAY.gapY + model.H + mB,
      mL, mB,
    };
  }
  function pickScale(minDenom) {
    for (const sc of STANDARD_SCALES) if (sc >= minDenom - 1e-9) return sc;
    return Math.ceil(minDenom / 10) * 10;
  }
  function computeScaleDenom(model, cfg, drawW, drawH) {
    if (cfg.scale !== 'auto') {
      const n = parseFloat(cfg.scale);
      if (Number.isFinite(n) && n > 0) return n;
    }
    const need = orthoNeed(model, cfg);
    const minDenom = Math.max(need.w / Math.max(30, drawW), need.h / Math.max(30, drawH), 0.25);
    return pickScale(minDenom);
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

  // CC-149: numbered callout balloons around the exploded view with leader lines.
  function circlePts(cx, cy, r, n = 24) {
    const pts = [];
    for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
    return pts;
  }
  function drawBalloons(ctx, labels, box, cx, cy) {
    if (!labels.length) return;
    const R = 2.7;
    const left = [], right = [];
    for (const l of labels) (l.x < cx ? left : right).push(l);
    const place = (arr, side) => {
      if (!arr.length) return;
      arr.sort((a, b) => a.y - b.y);
      const top = box.y0 + R + 0.5, bot = box.y1 - R - 0.5;
      const gap = Math.min(R * 2 + 1.2, (bot - top) / Math.max(1, arr.length - 1 || 1));
      // spread evenly if crowded, otherwise keep near the part height
      const ys = arr.map(l => Math.max(top, Math.min(bot, l.y)));
      for (let i = 1; i < ys.length; i++) if (ys[i] < ys[i - 1] + gap) ys[i] = ys[i - 1] + gap;
      if (ys.length && ys[ys.length - 1] > bot) {
        ys[ys.length - 1] = bot;
        for (let i = ys.length - 2; i >= 0; i--) if (ys[i] > ys[i + 1] - gap) ys[i] = ys[i + 1] - gap;
      }
      if (arr.length > 1 && (bot - top) < gap * (arr.length - 1)) {
        for (let i = 0; i < ys.length; i++) ys[i] = top + (bot - top) * i / (ys.length - 1);
      }
      const bx = side < 0 ? box.x0 + R + 0.5 : box.x1 - R - 0.5;
      arr.forEach((l, i) => {
        const by = ys[i];
        const dx = l.x - bx, dy = l.y - by;
        const d = Math.hypot(dx, dy) || 1;
        if (d > R + 1) ctx.line(bx + dx / d * R, by + dy / d * R, l.x, l.y, { stroke: '#475569', strokeWidth: 0.16 });
        ctx.polygon(circlePts(l.x, l.y, 0.45, 10), { fill: '#475569' });
        ctx.polygon(circlePts(bx, by, R), { fill: '#ffffff', stroke: '#0f172a', strokeWidth: 0.25 });
        ctx.text(String(l.num), bx, by + 0.95, { sizePt: 6.4, bold: true, align: 'center', color: '#0f172a' });
      });
    };
    place(left, -1);
    place(right, 1);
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
    // CC-149: BOM width sized so full part names fit beside the W x D x H column.
    const PT2MM = 25.4 / 72;
    let bomW = tbW;
    if (showCutList) {
      let nameW = estTextWidthPt('PART NAME', 6.5, true) * PT2MM;
      let dimW = estTextWidthPt('W × D × H', 6.5, true) * PT2MM;
      const uu = cfg.units || 'mm';
      for (const cp of model.cutList) {
        nameW = Math.max(nameW, estTextWidthPt(cp.name, 6.2, false) * PT2MM);
        dimW = Math.max(dimW, estTextWidthPt(`${formatDim(cp.w, uu)} × ${formatDim(cp.d, uu)} × ${formatDim(cp.h, uu)}`, 6.0, false) * PT2MM);
      }
      bomW = Math.max(tbW, Math.min(nameW + dimW + 17, innerW * 0.42));
    }
    const sideBom = showCutList && W > 260;
    const cutListW = sideBom ? bomW : 0;
    const drawAreaW = innerW - (sideBom ? cutListW + 4 : 0);
    const drawAreaH = innerH - tbH - 2;

    // CC-149: split the drawing region into the orthographic block (left) and a generous
    // Isometric / Exploded View column (right). Auto scale fits the ortho block snugly.
    const multiPart = (model.parts || []).length > 1;
    const exploded = multiPart && cfg.explodedView !== false;
    const need = orthoNeed(model, cfg);
    // FRONT + RIGHT span the bottom row, so the ortho block may use the whole width left of the BOM.
    const orthoRegionW = drawAreaW;
    const scaleDenom = computeScaleDenom(model, cfg, orthoRegionW, drawAreaH);
    const k = 1 / scaleDenom; // sheet mm per model mm

    // Third-angle projection layout:
    //   TOP   (W x D)   |  ISOMETRIC
    //   FRONT (W x H)   |  RIGHT (D x H)
    const fw = model.W * k;
    const fh = model.H * k;
    const td = model.D * k;
    const rd = model.D * k;

    const gapX = LAY.gapX;
    const gapY = LAY.gapY + LAY.lbl;

    const totalOrthoW = fw + gapX + rd;
    const totalOrthoH = td + gapY + fh;
    // Centre the ortho block (with its dimension margins) inside the left region.
    const blockW = need.mL + totalOrthoW + LAY.mR;
    const blockX = innerX + Math.max(1, (orthoRegionW - blockW) * 0.5);
    const startX = blockX + need.mL;
    const blockH = LAY.mT + td + gapY + fh + need.mB;
    const startY = innerY + LAY.mT + Math.max(0, (drawAreaH - blockH) * 0.5);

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
      const viewKey = label === 'TOP' ? 'top' : (label === 'RIGHT' ? 'right' : 'front');
      drawSheetTextLabels(ctx, model, viewKey, cx, cy, k);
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

    // ISOMETRIC / EXPLODED VIEW: fills the right column above the BOM / title block.
    const rightEdge = innerX + innerW;
    // The iso column starts just right of the (narrow) TOP view, filling the open area above RIGHT.
    let colX = topCx + fw / 2 + 12;
    let colBottom = innerY + innerH - 8;
    if (sideBom) {
      const rowH0 = 4.6;
      const maxRows0 = Math.min(model.cutList.length, Math.max(4, Math.floor((tbY - innerY - 18) / rowH0)));
      const rows0 = maxRows0 + (model.cutList.length > maxRows0 ? 1 : 0);
      colBottom = Math.max(innerY + 4, tbY - (5.4 + rows0 * rowH0) - 3) - 7;
    } else {
      colBottom = tbY - 4;
    }
    // ...and may extend down to just above the RIGHT view (its depth dimension sits below it).
    colBottom = Math.max(colBottom, rightCy - fh / 2 - 5);
    const isoBoxX = colX;
    const isoBoxY = innerY + 3;
    const isoBoxW = Math.max(36, rightEdge - 3 - isoBoxX);
    const isoBoxH = Math.max(30, colBottom - isoBoxY - 4);
    const isoCx = isoBoxX + isoBoxW / 2;
    const isoCy = isoBoxY + isoBoxH / 2 + (exploded ? 2 : 0);
    const exPct = cfg.explodePct == null ? 75 : cfg.explodePct;

    if (exploded) {
      const ex = buildExplodedIso(model, exPct);
      if (ex) {
        const pad = 9;
        const capH = 4;
        const exK = Math.min((isoBoxW - 2 * pad) / Math.max(1, ex.uMax - ex.uMin), (isoBoxH - 2 * pad - capH) / Math.max(1, ex.vMax - ex.vMin));
        const midU = (ex.uMin + ex.uMax) / 2, midV = (ex.vMin + ex.vMax) / 2;
        const MX = (u) => isoCx + (u - midU) * exK;
        const MY = (v) => isoCy - (v - midV) * exK;
        if (cfg.shadedIso !== false) {
          for (const t of ex.tris) ctx.polygon(t.pts.map(p => [MX(p[0]), MY(p[1])]), { fill: t.fill });
        }
        ctx.segments(ex.segs.map(g => [MX(g[0]), MY(g[1]), MX(g[2]), MY(g[3])]), { stroke: '#0f172a', strokeWidth: 0.22 });
        drawBalloons(ctx, ex.labels.map(l => ({ num: l.num, x: MX(l.u), y: MY(l.v) })),
          { x0: isoBoxX + 1, y0: isoBoxY + 1, x1: isoBoxX + isoBoxW - 1, y1: isoBoxY + isoBoxH - 1 }, isoCx, isoCy);
      }
      ctx.text(`EXPLODED ISOMETRIC VIEW (${Math.round(exPct)}%)  ·  balloons match the parts list #`, isoBoxX + 1, isoBoxY + 3.2, { sizePt: 7, bold: true, align: 'left', color: '#475569' });
    } else {
      const isoK = Math.min(
        (isoBoxW - 10) / Math.max(1, model.views.iso.uw),
        (isoBoxH - 12) / Math.max(1, model.views.iso.vh)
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
      const isoSegs = model.views.iso.segs.map(g => [
        isoCx + (g[0] - isoMidU) * isoK,
        isoCy - (g[1] - isoMidV) * isoK,
        isoCx + (g[2] - isoMidU) * isoK,
        isoCy - (g[3] - isoMidV) * isoK,
      ]);
      ctx.segments(isoSegs, { stroke: '#0f172a', strokeWidth: 0.24 });
      drawSheetTextLabels(ctx, model, 'iso', isoCx - isoMidU * isoK, isoCy + isoMidV * isoK, isoK);
      ctx.popClip();
      ctx.text('ISOMETRIC', isoCx, isoBoxY + isoBoxH + 3.4, { sizePt: 7, bold: true, align: 'center', color: '#475569' });
    }

    // Optional Cut List / Part Dimensions table
    if (showCutList) {
      const rowH = 4.6;
      const maxRows = Math.min(model.cutList.length, Math.max(4, Math.floor((tbY - innerY - 18) / rowH)));
      const hasMore = model.cutList.length > maxRows;
      const totalRows = maxRows + (hasMore ? 1 : 0);
      const tblH = 5.4 + totalRows * rowH;
      const tblX = tbX + tbW - bomW;
      const tblY = Math.max(innerY + 4, tbY - tblH - 3);
      const u = cfg.units || 'mm';

      ctx.rect(tblX, tblY, bomW, tblH, { fill: '#ffffff', stroke: '#334155', strokeWidth: 0.3 });
      ctx.rect(tblX, tblY, bomW, 5.4, { fill: '#f1f5f9', stroke: '#334155', strokeWidth: 0.25 });
      ctx.text('#', tblX + 3, tblY + 3.7, { sizePt: 6.5, bold: true, color: '#0f172a' });
      ctx.text('PART NAME', tblX + 10, tblY + 3.7, { sizePt: 6.5, bold: true, color: '#0f172a' });
      ctx.text('W × D × H', tblX + bomW - 2.5, tblY + 3.7, { sizePt: 6.5, bold: true, align: 'right', color: '#0f172a' });

      for (let i = 0; i < maxRows; i++) {
        const p = model.cutList[i];
        const ry = tblY + 5.4 + i * rowH;
        if (i % 2 === 1) ctx.rect(tblX + 0.2, ry, bomW - 0.4, rowH, { fill: '#f8fafc' });
        ctx.line(tblX, ry, tblX + bomW, ry, { stroke: '#e2e8f0', strokeWidth: 0.14 });
        ctx.text(String(i + 1), tblX + 3, ry + 3.2, { sizePt: 6.2, color: '#475569' });
        const dimsW = estTextWidthPt(`${formatDim(p.w, u)} × ${formatDim(p.d, u)} × ${formatDim(p.h, u)}`, 6.0, false) * PT2MM;
        const nameAvail = bomW - 10 - dimsW - 6;
        let nm = p.name;
        if (estTextWidthPt(nm, 6.2, false) * PT2MM > nameAvail) {
          while (nm.length > 3 && estTextWidthPt(nm + '…', 6.2, false) * PT2MM > nameAvail) nm = nm.slice(0, -1);
          nm += '…';
        }
        ctx.text(nm, tblX + 10, ry + 3.2, { sizePt: 6.2, color: '#0f172a' });
        const dims = `${formatDim(p.w, u)} × ${formatDim(p.d, u)} × ${formatDim(p.h, u)}`;
        ctx.text(dims, tblX + bomW - 2.5, ry + 3.2, { sizePt: 6.0, align: 'right', color: '#334155' });
      }
      if (hasMore) {
        const ry = tblY + 5.4 + maxRows * rowH;
        ctx.line(tblX, ry, tblX + bomW, ry, { stroke: '#cbd5e1', strokeWidth: 0.16 });
        ctx.text(`+ ${model.cutList.length - maxRows} more parts (${model.cutList.length} total)`, tblX + bomW / 2, ry + 3.2, { sizePt: 6.0, align: 'center', color: '#64748b' });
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
  // CC-164: MULTI-PAGE SHOP DRAWING PACKET
  // Overview & Sheet Index -> one sheet per Subpart (full cut list, clean balloons)
  // -> Purchased Hardware / McMaster-Carr BOM. Self-contained viewer + print CSS.
  // =========================================================================
  const PT2MM_ = 25.4 / 72;
  const PK_HW_RE = /\b(pulls?|handles?|knobs?|slides?|hinges?|shelf\s*pins?|pins?|bolts?|screws?|nuts?|washers?|fasteners?|brackets?|cast(?:er|ers)|latche?s?|catche?s?|magnets?|levelers?|glides?)\b/i;
  const PK_WOOD_RE = /\b(spacer|blocking|filler|nailer|cleat|stretcher)\b/i;

  function pkTextW(str, sizePt, bold) { return estTextWidthPt(str, sizePt, bold) * PT2MM_; }
  function pkFit(str, sizePt, bold, maxW) {
    let s = String(str == null ? '' : str);
    if (pkTextW(s, sizePt, bold) <= maxW) return s;
    while (s.length > 1 && pkTextW(s + '\u2026', sizePt, bold) > maxW) s = s.slice(0, -1);
    return s + '\u2026';
  }
  function pkRound(v) { return Math.round(v * 10) / 10; }

  // ---- hierarchy: top-level Subparts from scene_meta.partHierarchy -------------
  function pkHierarchy(st, parts) {
    const h = st && st.scene_meta && st.scene_meta.partHierarchy;
    if (!h || !Array.isArray(h.assemblies) || !h.assemblies.length) return [];
    const asm = new Map(h.assemblies.map(a => [String(a.id), a]));
    const parents = h.parents || {};
    const out = [];
    const byId = new Map();
    for (const p of parts) {
      let cur = parents['p:' + p.id] ? String(parents['p:' + p.id]) : null;
      const chain = [];
      let guard = 0;
      while (cur && cur.startsWith('a:') && guard++ < 32) {
        const a = asm.get(cur.slice(2));
        if (!a) break;
        chain.push(a);
        cur = a.parentId ? String(a.parentId) : null;
      }
      if (!chain.length) continue;
      // chain[0] = direct parent, chain[last] = root. Top-level subpart = child of root.
      const top = chain.length >= 2 ? chain[chain.length - 2] : null;
      const direct = chain[0];
      const key = top ? String(top.id) : '__root__';
      const name = top ? String(top.name || 'Subpart') : 'Loose Parts';
      let g = byId.get(key);
      if (!g) { g = { key, name, parts: [], order: out.length }; byId.set(key, g); out.push(g); }
      p.subpart = name;
      p.subpartDirect = String(direct.name || name);
      g.parts.push(p);
    }
    const orderIdx = new Map(h.assemblies.map((a, i) => [String(a.id), i]));
    out.sort((a, b) => (orderIdx.has(a.key) ? orderIdx.get(a.key) : 1e9) - (orderIdx.has(b.key) ? orderIdx.get(b.key) : 1e9));
    return out;
  }

  function pkIsHardware(p) {
    const nm = String(p.name || '');
    if (p.hardware === true || p.purchased === true) return true;
    const tagStr = [p.catalog, p.kind, p.category, Array.isArray(p.tags) ? p.tags.join(' ') : p.tags].filter(Boolean).join(' ');
    if (/hardware|mcmaster|purchased|catalog/i.test(tagStr)) return true;
    if (/mcmaster/i.test(nm)) return true;
    if (PK_WOOD_RE.test(nm)) return false; // wood slide spacers etc. are shop-made
    if (PK_HW_RE.test(nm)) return true;
    return false;
  }

  function pkNormName(n) {
    return String(n || 'Part').replace(/\b(left|right)\b/gi, ' ').replace(/\s+/g, ' ').replace(/\s+([()])/g, ' $1').trim() || String(n || 'Part');
  }
  function pkPlural(s) {
    if (/s$/i.test(s)) return s;
    if (/[^aeiou]y$/i.test(s)) return s.slice(0, -1) + 'ies';
    return s + 's';
  }

  function pkBBox(parts) {
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const p of parts) {
      const q = p.bbox; if (!q) continue;
      for (let i = 0; i < 3; i++) { if (q[i] < b[i]) b[i] = q[i]; if (q[i + 3] > b[i + 3]) b[i + 3] = q[i + 3]; }
    }
    if (!isFinite(b[0])) return { W: 0, D: 0, H: 0 };
    return { W: Math.max(0, b[3] - b[0]), D: Math.max(0, b[4] - b[1]), H: Math.max(0, b[5] - b[2]) };
  }

  // Build a standalone model (views + iso) from a subset of sheet parts.
  function pkSubsetModel(parts, projectName) {
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const p of parts) {
      const b = p.bbox; if (!b) continue;
      minX = Math.min(minX, b[0]); minY = Math.min(minY, b[1]); minZ = Math.min(minZ, b[2]);
      maxX = Math.max(maxX, b[3]); maxY = Math.max(maxY, b[4]); maxZ = Math.max(maxZ, b[5]);
    }
    if (!isFinite(minX)) { minX = minY = minZ = 0; maxX = maxY = maxZ = 1; }
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
    const INV_SQRT2 = 1 / Math.SQRT2, INV_SQRT6 = 1 / Math.sqrt(6), INV_SQRT3 = 1 / Math.sqrt(3);
    const isoProj = (x, y, z) => { const dx = x - cx, dy = y - cy, dz = z - cz; return [(dx + dy) * INV_SQRT2, (-dx + dy + 2 * dz) * INV_SQRT6]; };
    const raw = [];
    for (const p of parts) for (let i = 0; i < p.edges.length; i++) raw.push(p.edges[i]);
    function project(fn) {
      const seen = new Set(); const out = [];
      let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
      const q = (n) => Math.round(n * 20);
      for (let i = 0; i + 5 < raw.length; i += 6) {
        const p1 = fn(raw[i], raw[i + 1], raw[i + 2]);
        const p2 = fn(raw[i + 3], raw[i + 4], raw[i + 5]);
        if (Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) < 0.05) continue;
        const a0 = q(p1[0]), a1 = q(p1[1]), b0 = q(p2[0]), b1 = q(p2[1]);
        const key = (a0 < b0 || (a0 === b0 && a1 <= b1)) ? a0 + ',' + a1 + ',' + b0 + ',' + b1 : b0 + ',' + b1 + ',' + a0 + ',' + a1;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push([p1[0], p1[1], p2[0], p2[1]]);
        uMin = Math.min(uMin, p1[0], p2[0]); uMax = Math.max(uMax, p1[0], p2[0]);
        vMin = Math.min(vMin, p1[1], p2[1]); vMax = Math.max(vMax, p1[1], p2[1]);
      }
      if (!out.length) { uMin = -1; uMax = 1; vMin = -1; vMax = 1; }
      return { segs: out, uMin, uMax, vMin, vMax, uw: uMax - uMin, vh: vMax - vMin };
    }
    const viewDir = [INV_SQRT3, -INV_SQRT3, INV_SQRT3];
    const L = [0.45, -0.55, 0.70]; const ll = Math.hypot(L[0], L[1], L[2]);
    const light = L.map(v => v / ll);
    const isoTris = [];
    for (const p of parts) {
      for (const t of p.tris) {
        const n = t[3];
        if (n[0] * viewDir[0] + n[1] * viewDir[1] + n[2] * viewDir[2] <= 0.001) continue;
        const pa = isoProj(t[0][0], t[0][1], t[0][2]), pb = isoProj(t[1][0], t[1][1], t[1][2]), pc = isoProj(t[2][0], t[2][1], t[2][2]);
        const d3 = (x) => (x[0] - cx) * INV_SQRT3 - (x[1] - cy) * INV_SQRT3 + (x[2] - cz) * INV_SQRT3;
        const ndl = Math.max(0, n[0] * light[0] + n[1] * light[1] + n[2] * light[2]);
        const shade = 0.74 + 0.24 * ndl;
        const [r, g, b] = hexToRgb01(p.color);
        const hex = '#' + [r, g, b].map(v => Math.round(Math.min(1, (0.38 + 0.62 * v) * shade) * 255).toString(16).padStart(2, '0')).join('');
        isoTris.push({ pts: [pa, pb, pc], depth: (d3(t[0]) + d3(t[1]) + d3(t[2])) / 3, fill: hex });
      }
    }
    isoTris.sort((a, b) => a.depth - b.depth);
    const bb = pkBBox(parts);
    return {
      projectName, partCount: parts.length, selectedName: projectName,
      W: Math.max(0.1, bb.W), D: Math.max(0.1, bb.D), H: Math.max(0.1, bb.H),
      views: {
        front: project((x, y, z) => [x - cx, z - cz]),
        top: project((x, y, z) => [x - cx, y - cy]),
        right: project((x, y, z) => [y - cy, z - cz]),
        iso: project(isoProj),
      },
      isoTris, parts,
      cutList: parts.map(p => ({ id: p.id, name: p.name, w: p.bbox[3] - p.bbox[0], d: p.bbox[4] - p.bbox[1], h: p.bbox[5] - p.bbox[2] })),
    };
  }

  // ---- packet planning --------------------------------------------------------
  function pkBuildPlan(model, cfg) {
    const st = window.ChipCAD?.getState?.();
    const parts = (model.parts || []).map(p => Object.assign({}, p));
    if (cfg.scope === 'selected') return null;
    const groups = pkHierarchy(st, parts);
    const multiSub = groups.filter(g => g.parts.length).length >= 2;
    if (!multiSub && parts.length <= 12) return null;

    for (const p of parts) p.hw = pkIsHardware(p);
    const hardware = parts.filter(p => p.hw);

    let sheets = [];
    if (multiSub) {
      for (const g of groups) {
        const wood = g.parts.filter(p => !p.hw);
        if (!wood.length) continue;
        let nm = g.name;
        if (/^hardware$/i.test(nm)) nm = wood.every(p => /spacer/i.test(p.name)) ? 'Drawer Slide Spacers' : 'Shop-Made Hardware';
        sheets.push({ name: nm, key: g.key, wood, all: g.parts.slice() });
      }
      const loose = parts.filter(p => !p.hw && !p.subpart);
      if (loose.length) sheets.push({ name: 'Other Parts', key: '__loose__', wood: loose, all: loose });
    } else {
      const wood = parts.filter(p => !p.hw);
      if (wood.length) sheets.push({ name: 'Parts', key: '__all__', wood, all: parts.slice() });
    }
    // Merge symmetric Left/Right twins (Left Door + Right Door -> Doors)
    const merged = [];
    const used = new Set();
    for (let i = 0; i < sheets.length; i++) {
      if (used.has(i)) continue;
      const a = sheets[i];
      const m = /^(left|right)\s+(.+)$/i.exec(a.name);
      if (m) {
        const base = m[2].trim();
        const re = new RegExp('^(left|right)\\s+' + base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i');
        const j = sheets.findIndex((b, k) => k !== i && !used.has(k) && re.test(b.name) && b.name.toLowerCase() !== a.name.toLowerCase());
        if (j >= 0) {
          used.add(i); used.add(j);
          merged.push({ name: pkPlural(base), key: a.key, wood: a.wood.concat(sheets[j].wood), all: a.all.concat(sheets[j].all), members: [a.name, sheets[j].name] });
          continue;
        }
      }
      used.add(i);
      merged.push(a);
    }
    sheets = merged;

    // Wood parts that sat in a hardware-only group (e.g. slide spacers): attach to Cabinet Box / first sheet
    if (!sheets.length && !hardware.length) return null;

    const balloons = [];
    if (multiSub) {
      for (const g of groups) if (g.parts.length) balloons.push({ name: g.name, parts: g.parts });
    } else {
      for (const s of sheets) balloons.push({ name: s.name, parts: s.all });
      if (hardware.length) balloons.push({ name: 'Hardware', parts: hardware });
    }

    const rollup = (list, nameFn) => {
      const rows = [];
      const idx = new Map();
      for (const p of list) {
        const b = p.bbox;
        const dims = [b[3] - b[0], b[4] - b[1], b[5] - b[2]].map(pkRound).sort((x, y) => y - x).join('x');
        const nm = nameFn(p);
        const key = nm.toLowerCase() + '|' + dims;
        let r = idx.get(key);
        if (!r) {
          r = { num: rows.length + 1, name: nm, qty: 0, w: b[3] - b[0], d: b[4] - b[1], h: b[5] - b[2], ids: [], material: p.material || '', usedIn: new Set() };
          idx.set(key, r); rows.push(r);
        }
        r.qty++; r.ids.push(String(p.id));
        r.usedIn.add(p.subpartDirect || p.subpart || '');
      }
      const numOf = new Map();
      for (const r of rows) for (const id of r.ids) numOf.set(id, r.num);
      return { rows, numOf };
    };

    const plan = [];
    plan.push({ kind: 'overview', title: 'Overview & Sheet Index', short: 'Overview' });
    for (const s of sheets) {
      const ru = rollup(s.wood, p => pkNormName(p.name));
      plan.push({ kind: 'subpart', title: s.name, short: s.name, sheet: s, rows: ru.rows, numOf: ru.numOf });
    }
    if (hardware.length) {
      const ru = rollup(hardware, p => pkNormName(p.name).replace(/\s*\(mcmaster(?:-carr)?\)\s*/i, ' ').trim());
      plan.push({ kind: 'hardware', title: 'Purchased Hardware / McMaster-Carr BOM', short: 'Hardware BOM', rows: ru.rows });
    }
    return { plan, groups, sheets, hardware, balloons, multiSub, parts };
  }

  function pkPaginate(plan, rowsPerPage, hwRowsPerPage) {
    const out = [];
    for (const pg of plan) {
      if (pg.kind === 'overview') { out.push(pg); continue; }
      const per = pg.kind === 'hardware' ? hwRowsPerPage : rowsPerPage;
      const rows = pg.rows;
      if (rows.length <= per) { out.push(pg); continue; }
      let i = 0, c = 0;
      while (i < rows.length) {
        const chunk = rows.slice(i, i + per);
        out.push(Object.assign({}, pg, { rows: chunk, cont: c > 0, title: c > 0 ? pg.title + ' (cont.)' : pg.title, short: c > 0 ? pg.short + ' (cont.)' : pg.short, contIdx: c }));
        i += per; c++;
      }
    }
    let n = 0;
    let lastBase = '';
    for (const pg of out) {
      if (pg.cont) pg.label = lastBase + String.fromCharCode(65 + pg.contIdx);
      else { n++; pg.label = String(n); lastBase = String(n); }
    }
    out.forEach((pg, i) => { pg.index = i; });
    return out;
  }

  // ---- balloons: anti-collision perimeter placement ---------------------------
  // Balloons sit on the left/right/top/bottom edges of `box`. Each label goes to the side it
  // faces (bounded by side capacity), is sorted by its projected position along that side, and
  // is spaced at least 2.2 x balloon radius from its neighbours.
  function pkPlaceBalloons(ctx, labels, box, geo, R) {
    if (!labels.length) return [];
    const placed = [];
    const minGap = 2.2 * R;
    const inset = R + 0.8;
    const sides = {
      left:   { vert: true,  fixed: box.x0 + inset, a0: box.y0 + inset + 5, a1: box.y1 - inset },
      right:  { vert: true,  fixed: box.x1 - inset, a0: box.y0 + inset + 5, a1: box.y1 - inset },
      top:    { vert: false, fixed: box.y0 + inset + 5, a0: box.x0 + inset + 2 * R + 3, a1: box.x1 - inset - 2 * R - 3 },
      bottom: { vert: false, fixed: box.y1 - inset, a0: box.x0 + inset + 2 * R + 3, a1: box.x1 - inset - 2 * R - 3 },
    };
    const cap = {};
    for (const k in sides) cap[k] = Math.max(0, Math.floor((sides[k].a1 - sides[k].a0) / minGap) + 1);
    // spread balloons around the perimeter instead of piling them on one edge
    if (labels.length >= 3) {
      const spread = Math.max(2, Math.ceil(labels.length / 3));
      for (const k in cap) cap[k] = Math.min(cap[k], spread);
    }
    const gcx = (geo.x0 + geo.x1) / 2, gcy = (geo.y0 + geo.y1) / 2;
    const gw = Math.max(1, geo.x1 - geo.x0), gh = Math.max(1, geo.y1 - geo.y0);
    const prefs = labels.map(l => {
      const dx = (l.x - gcx) / (gw / 2), dy = (l.y - gcy) / (gh / 2);
      return { l, s: { left: -dx, right: dx, top: -dy * 0.9, bottom: dy * 0.9 } };
    });
    const assign = { left: [], right: [], top: [], bottom: [] };
    const order = prefs.slice().sort((a, b) => Math.max(...Object.values(b.s)) - Math.max(...Object.values(a.s)));
    for (const p of order) {
      const ranked = Object.keys(p.s).sort((a, b) => p.s[b] - p.s[a]);
      let chosen = ranked.find(k => assign[k].length < cap[k]);
      if (!chosen) chosen = Object.keys(cap).sort((a, b) => (cap[b] - assign[b].length) - (cap[a] - assign[a].length))[0];
      assign[chosen].push(p.l);
    }
    const drawOne = (l, bx, by) => {
      const dx = l.x - bx, dy = l.y - by;
      const d = Math.hypot(dx, dy) || 1;
      if (d > R + 1.2) ctx.line(bx + dx / d * R, by + dy / d * R, l.x, l.y, { stroke: '#475569', strokeWidth: 0.16 });
      ctx.polygon(circlePts(l.x, l.y, 0.45, 10), { fill: '#475569' });
      ctx.polygon(circlePts(bx, by, R), { fill: '#ffffff', stroke: '#0f172a', strokeWidth: 0.25 });
      const txt = String(l.num);
      ctx.text(txt, bx, by + (txt.length > 2 ? 0.75 : 0.95), { sizePt: txt.length > 2 ? 5.2 : 6.4, bold: true, align: 'center', color: '#0f172a' });
      ctx.rect(bx - R, by - R, 2 * R, 2 * R, { mark: 'cc-pk-balloon', markAttrs: ' data-num="' + xmlEsc(txt) + '" data-cx="' + fmtNum(bx) + '" data-cy="' + fmtNum(by) + '" data-r="' + fmtNum(R) + '"', fill: 'none', stroke: 'none' });
      placed.push({ x: bx, y: by, r: R, num: txt });
    };
    for (const k of Object.keys(assign)) {
      const arr = assign[k];
      if (!arr.length) continue;
      const sd = sides[k];
      const vert = sd.vert;
      arr.sort((a, b) => (vert ? a.y - b.y : a.x - b.x));
      const a0 = sd.a0, a1 = Math.max(sd.a0, sd.a1);
      const n = arr.length;
      const even = n > 1 ? (a1 - a0) / (n - 1) : minGap;
      const gap = Math.max(Math.min(minGap, even), Math.min(minGap * 1.6, even));
      const pos = arr.map(l => Math.max(a0, Math.min(a1, vert ? l.y : l.x)));
      for (let i = 1; i < n; i++) if (pos[i] < pos[i - 1] + gap) pos[i] = pos[i - 1] + gap;
      if (n && pos[n - 1] > a1) {
        pos[n - 1] = a1;
        for (let i = n - 2; i >= 0; i--) if (pos[i] > pos[i + 1] - gap) pos[i] = pos[i + 1] - gap;
      }
      if (n && pos[0] < a0 - 1e-6) {
        for (let i = 0; i < n; i++) pos[i] = n === 1 ? (a0 + a1) / 2 : a0 + (a1 - a0) * i / (n - 1);
      }
      arr.forEach((l, i) => drawOne(l, vert ? sd.fixed : pos[i], vert ? pos[i] : sd.fixed));
    }
    return placed;
  }

  // ---- drawing helpers ---------------------------------------------------------
  function pkPaper(cfg) {
    const basePaper = PAPER_SIZES[cfg.paper] || PAPER_SIZES.letter;
    const W = cfg.orientation === 'landscape' ? Math.max(basePaper.w, basePaper.h) : Math.min(basePaper.w, basePaper.h);
    const H = cfg.orientation === 'landscape' ? Math.min(basePaper.w, basePaper.h) : Math.max(basePaper.w, basePaper.h);
    return { W, H };
  }

  function pkFrame(ctx, W, H) {
    ctx.rect(0, 0, W, H, { fill: '#ffffff' });
    const m = 8.5;
    ctx.rect(m, m, W - 2 * m, H - 2 * m, { stroke: '#0f172a', strokeWidth: 0.45 });
    ctx.rect(m + 1.4, m + 1.4, W - 2 * (m + 1.4), H - 2 * (m + 1.4), { stroke: '#475569', strokeWidth: 0.18 });
    const innerX = m + 1.4, innerY = m + 1.4;
    const innerW = W - 2 * (m + 1.4), innerH = H - 2 * (m + 1.4);
    const tbW = Math.min(104, innerW * 0.40), tbH = 26;
    return { innerX, innerY, innerW, innerH, tbW, tbH, tbX: innerX + innerW - tbW, tbY: innerY + innerH - tbH };
  }

  function pkTitleBlock(ctx, F, cfg, model, info) {
    const { tbX, tbY, tbW, tbH } = F;
    ctx.rect(tbX, tbY, tbW, tbH, { fill: '#ffffff', stroke: '#0f172a', strokeWidth: 0.4 });
    ctx.line(tbX, tbY + 9.5, tbX + tbW, tbY + 9.5, { stroke: '#334155', strokeWidth: 0.22 });
    ctx.line(tbX, tbY + 18, tbX + tbW, tbY + 18, { stroke: '#334155', strokeWidth: 0.22 });
    const c1 = tbX + tbW * 0.27, c2 = tbX + tbW * 0.52, c3 = tbX + tbW * 0.75;
    for (const c of [c1, c2, c3]) ctx.line(c, tbY + 18, c, tbY + tbH, { stroke: '#334155', strokeWidth: 0.22 });
    ctx.text('PROJECT', tbX + 2.2, tbY + 3.1, { sizePt: 5.5, bold: true, color: '#64748b' });
    ctx.text(pkFit(cfg.projectTitle || model.projectName || 'ChipCAD Project', 9.5, true, tbW - 4.4), tbX + 2.2, tbY + 7.6, { sizePt: 9.5, bold: true, color: '#0f172a' });
    ctx.text('SHEET TITLE', tbX + 2.2, tbY + 12.3, { sizePt: 5.5, bold: true, color: '#64748b' });
    ctx.text(pkFit(info.title, 8, true, tbW - 26), tbX + 2.2, tbY + 16.3, { sizePt: 8, bold: true, color: '#1e293b' });
    ctx.text('DRAWN BY', tbX + tbW - 2.2, tbY + 12.3, { sizePt: 5.5, bold: true, align: 'right', color: '#64748b' });
    ctx.text(pkFit(cfg.drawnBy || 'ChipCAD', 6.6, false, 21), tbX + tbW - 2.2, tbY + 16.3, { sizePt: 6.6, align: 'right', color: '#334155' });
    const scaleLabel = info.scaleDenom ? ('1:' + info.scaleDenom + (cfg.scale === 'auto' ? ' (Auto)' : '')) : 'NTS';
    ctx.text('SCALE', tbX + 2.2, tbY + 20.8, { sizePt: 5.5, bold: true, color: '#64748b' });
    ctx.text(scaleLabel, tbX + 2.2, tbY + 24.4, { sizePt: 7.2, bold: true, color: '#0f172a' });
    ctx.text('UNITS', c1 + 2.2, tbY + 20.8, { sizePt: 5.5, bold: true, color: '#64748b' });
    ctx.text(cfg.units === 'in' ? 'Inches (in)' : 'Millimeters (mm)', c1 + 2.2, tbY + 24.4, { sizePt: 7.0, bold: true, color: '#0f172a' });
    ctx.text('DATE', c2 + 2.2, tbY + 20.8, { sizePt: 5.5, bold: true, color: '#64748b' });
    ctx.text(cfg.date || new Date().toISOString().slice(0, 10), c2 + 2.2, tbY + 24.4, { sizePt: 7.0, color: '#0f172a' });
    ctx.text('SHEET', c3 + 2.2, tbY + 20.8, { sizePt: 5.5, bold: true, color: '#64748b' });
    ctx.text(info.label + ' OF ' + info.total, c3 + 2.2, tbY + 24.4, { sizePt: 7.6, bold: true, color: '#0f172a' });
  }

  // Third-angle TOP / FRONT / RIGHT block inside region; returns scale denom.
  function pkOrthoBlock(ctx, model, cfg, region) {
    const need = orthoNeed(model, cfg);
    // CC-164: exact fit — view gaps and dimension margins are sheet mm, so evaluate each
    // ladder scale in sheet space instead of mixing them with model mm.
    let scaleDenom;
    if (cfg.scale !== 'auto' && Number.isFinite(parseFloat(cfg.scale)) && parseFloat(cfg.scale) > 0) {
      scaleDenom = parseFloat(cfg.scale);
    } else {
      const fits = (sc) => {
        const kk = 1 / sc;
        const w = need.mL + model.W * kk + LAY.gapX + model.D * kk + LAY.mR;
        const h = LAY.mT + model.D * kk + LAY.lbl + LAY.gapY + model.H * kk + need.mB;
        return w <= region.w && h <= region.h;
      };
      scaleDenom = STANDARD_SCALES.find(fits);
      if (!scaleDenom) { scaleDenom = STANDARD_SCALES[STANDARD_SCALES.length - 1]; while (!fits(scaleDenom) && scaleDenom < 2000) scaleDenom += 10; }
    }
    const k = 1 / scaleDenom;
    const fw = model.W * k, fh = model.H * k, td = model.D * k, rd = model.D * k;
    const gapX = LAY.gapX, gapY = LAY.gapY + LAY.lbl;
    const blockW = need.mL + fw + gapX + rd + LAY.mR;
    const blockH = LAY.mT + td + gapY + fh + need.mB;
    const blockX = region.x + Math.max(0, (region.w - blockW) * 0.5);
    const startX = blockX + need.mL;
    const startY = region.y + Math.max(0, (region.h - blockH) * 0.5) + LAY.mT;
    const topCx = startX + fw / 2, topCy = startY + td / 2;
    const frontCx = topCx, frontCy = startY + td + gapY + fh / 2;
    const rightCx = startX + fw + gapX + rd / 2, rightCy = frontCy;
    const view = (v, cx, cy, label, bw, bh) => {
      const segs = v.segs.map(s => [cx + s[0] * k, cy - s[1] * k, cx + s[2] * k, cy - s[3] * k]);
      if (cfg.showCenterlines) {
        const pad = 3.5;
        ctx.line(cx - bw / 2 - pad, cy, cx + bw / 2 + pad, cy, { stroke: '#94a3b8', strokeWidth: 0.14, dash: [3, 1.2, 0.8, 1.2] });
        ctx.line(cx, cy - bh / 2 - pad, cx, cy + bh / 2 + pad, { stroke: '#94a3b8', strokeWidth: 0.14, dash: [3, 1.2, 0.8, 1.2] });
      }
      ctx.segments(segs, { stroke: '#0f172a', strokeWidth: 0.28 });
      const labelY = cy + bh / 2 + (cfg.showDims && (label === 'FRONT' || label === 'RIGHT') ? 11.5 : 5.5);
      ctx.text(label, cx, labelY, { sizePt: 7, bold: true, align: 'center', color: '#475569' });
      const viewKey = label === 'TOP' ? 'top' : (label === 'RIGHT' ? 'right' : 'front');
      drawSheetTextLabels(ctx, model, viewKey, cx, cy, k);
    };
    ctx.pushClip(region.x, region.y, region.w, region.h);
    view(model.views.top, topCx, topCy, 'TOP', fw, td);
    view(model.views.front, frontCx, frontCy, 'FRONT', fw, fh);
    view(model.views.right, rightCx, rightCy, 'RIGHT', rd, fh);
    ctx.line(frontCx - fw / 2, topCy + td / 2 + 2.5, frontCx - fw / 2, frontCy - fh / 2 - 2.5, { stroke: '#cbd5e1', strokeWidth: 0.12, dash: [1.5, 1.5] });
    ctx.line(frontCx + fw / 2, topCy + td / 2 + 2.5, frontCx + fw / 2, frontCy - fh / 2 - 2.5, { stroke: '#cbd5e1', strokeWidth: 0.12, dash: [1.5, 1.5] });
    if (cfg.showDims) {
      const u = cfg.units || 'mm';
      drawHorizDim(ctx, frontCx - fw / 2, frontCx + fw / 2, frontCy + fh / 2, frontCy + fh / 2 + 6.5, formatDim(model.W, u));
      drawVertDim(ctx, frontCx - fw / 2, frontCx - fw / 2 - 6.5, frontCy - fh / 2, frontCy + fh / 2, formatDim(model.H, u));
      drawVertDim(ctx, topCx - fw / 2, topCx - fw / 2 - 6.5, topCy - td / 2, topCy + td / 2, formatDim(model.D, u));
      drawHorizDim(ctx, rightCx - rd / 2, rightCx + rd / 2, rightCy + fh / 2, rightCy + fh / 2 + 6.5, formatDim(model.D, u));
    }
    ctx.popClip();
    return scaleDenom;
  }

  function pkExploded(ctx, model, cfg, quad, opts) {
    ctx.rect(quad.x, quad.y, quad.w, quad.h, { mark: 'cc-pk-exploded', fill: 'none', stroke: 'none' });
    const pct = cfg.explodePct == null ? 75 : cfg.explodePct;
    const parts = model.parts || [];
    let ex = null;
    if (parts.length >= 2 && cfg.explodedView !== false) ex = buildExplodedIso(model, pct);
    ctx.text(opts.caption, quad.x + 1.5, quad.y + 3.6, { sizePt: 6.8, bold: true, align: 'left', color: '#475569' });
    const R = opts.balloonR || 2.8;
    const margin = 2 * R + 3.2;
    const inner = { x0: quad.x + margin, y0: quad.y + margin + 3, x1: quad.x + quad.w - margin, y1: quad.y + quad.h - margin };
    if (!ex) {
      const v = model.views.iso;
      const isoK = Math.min((inner.x1 - inner.x0) / Math.max(1, v.uw), (inner.y1 - inner.y0) / Math.max(1, v.vh));
      const mu = (v.uMin + v.uMax) / 2, mv = (v.vMin + v.vMax) / 2;
      const cx = (inner.x0 + inner.x1) / 2, cy = (inner.y0 + inner.y1) / 2;
      if (cfg.shadedIso !== false) for (const t of model.isoTris) ctx.polygon(t.pts.map(p => [cx + (p[0] - mu) * isoK, cy - (p[1] - mv) * isoK]), { fill: t.fill });
      ctx.segments(v.segs.map(g => [cx + (g[0] - mu) * isoK, cy - (g[1] - mv) * isoK, cx + (g[2] - mu) * isoK, cy - (g[3] - mv) * isoK]), { stroke: '#0f172a', strokeWidth: 0.24 });
      drawSheetTextLabels(ctx, model, 'iso', cx - mu * isoK, cy + mv * isoK, isoK);
      return;
    }
    const exK = Math.min((inner.x1 - inner.x0) / Math.max(1, ex.uMax - ex.uMin), (inner.y1 - inner.y0) / Math.max(1, ex.vMax - ex.vMin));
    const midU = (ex.uMin + ex.uMax) / 2, midV = (ex.vMin + ex.vMax) / 2;
    const cx = (inner.x0 + inner.x1) / 2, cy = (inner.y0 + inner.y1) / 2;
    const MX = (u) => cx + (u - midU) * exK;
    const MY = (v) => cy - (v - midV) * exK;
    ctx.pushClip(quad.x, quad.y, quad.w, quad.h);
    if (cfg.shadedIso !== false) for (const t of ex.tris) ctx.polygon(t.pts.map(p => [MX(p[0]), MY(p[1])]), { fill: t.fill });
    ctx.segments(ex.segs.map(g => [MX(g[0]), MY(g[1]), MX(g[2]), MY(g[3])]), { stroke: '#0f172a', strokeWidth: 0.22 });
    ctx.popClip();
    const geo = { x0: MX(ex.uMin), x1: MX(ex.uMax), y0: MY(ex.vMax), y1: MY(ex.vMin) };
    const labels = [];
    if (opts.groups) {
      opts.groups.forEach((g, gi) => {
        const ids = new Set(g.parts.map(p => String(p.id)));
        let sx = 0, sy = 0, n = 0;
        parts.forEach((p, i) => { if (ids.has(String(p.id)) && ex.labels[i]) { sx += MX(ex.labels[i].u); sy += MY(ex.labels[i].v); n++; } });
        if (n) labels.push({ num: gi + 1, x: sx / n, y: sy / n });
      });
    } else if (opts.numOf) {
      // one balloon per rolled-up cut-list row (identical twins share a number)
      const byNum = new Map();
      parts.forEach((p, i) => {
        const num = opts.numOf.get(String(p.id));
        if (num == null || !ex.labels[i]) return;
        if (!byNum.has(num)) byNum.set(num, []);
        byNum.get(num).push({ x: MX(ex.labels[i].u), y: MY(ex.labels[i].v) });
      });
      for (const [num, pts] of byNum) labels.push({ num, x: pts[0].x, y: pts[0].y });
    }
    pkPlaceBalloons(ctx, labels, { x0: quad.x, y0: quad.y, x1: quad.x + quad.w, y1: quad.y + quad.h }, geo, R);
  }

  function pkDimsStr(w, d, h, u) { return formatDim(w, u) + ' \u00d7 ' + formatDim(d, u) + ' \u00d7 ' + formatDim(h, u); }

  function pkTable(ctx, x, y, w, cols, rows, o = {}) {
    const rowH = o.rowH || 5.0, headH = o.headH || 5.8;
    const h = headH + rows.length * rowH;
    ctx.rect(x, y, w, h, { mark: o.mark || 'cc-pk-table', fill: '#ffffff', stroke: '#334155', strokeWidth: 0.3 });
    ctx.rect(x, y, w, headH, { fill: '#f1f5f9', stroke: '#334155', strokeWidth: 0.25 });
    const xs = []; let acc = x;
    for (const c of cols) { xs.push(acc); acc += c.w * w; }
    cols.forEach((c, i) => {
      const cw = c.w * w;
      const tx = c.align === 'right' ? xs[i] + cw - 2 : (c.align === 'center' ? xs[i] + cw / 2 : xs[i] + 2);
      ctx.text(c.title, tx, y + headH - 1.8, { sizePt: 6.4, bold: true, align: c.align || 'left', color: '#0f172a' });
    });
    rows.forEach((r, ri) => {
      const ry = y + headH + ri * rowH;
      if (ri % 2 === 1) ctx.rect(x + 0.2, ry, w - 0.4, rowH, { fill: '#f8fafc' });
      if (ri > 0) ctx.line(x, ry, x + w, ry, { stroke: '#e2e8f0', strokeWidth: 0.14 });
      cols.forEach((c, i) => {
        const cw = c.w * w;
        const tx = c.align === 'right' ? xs[i] + cw - 2 : (c.align === 'center' ? xs[i] + cw / 2 : xs[i] + 2);
        const val = r[c.key] == null ? '' : String(r[c.key]);
        ctx.text(pkFit(val, c.size || 6.2, !!c.bold, cw - 3.4), tx, ry + rowH - 1.55, { sizePt: c.size || 6.2, bold: !!c.bold, align: c.align || 'left', color: c.color || '#0f172a' });
      });
      if (r._jump != null) ctx.rect(x, ry, w, rowH, { mark: 'cc-pk-jump', markAttrs: ' data-jump="' + r._jump + '" style="cursor:pointer" pointer-events="all"', fill: 'none', stroke: 'none' });
    });
    for (let i = 1; i < cols.length; i++) ctx.line(xs[i], y, xs[i], y + h, { stroke: '#e2e8f0', strokeWidth: 0.14 });
    return h;
  }

  function pkFooter(ctx, F, text) {
    ctx.text(text, F.innerX + 3, F.innerY + F.innerH - 3, { sizePt: 6.2, color: '#64748b' });
  }

  // ---- page renderers ------------------------------------------------------------
  function pkRightCol(F) {
    const rightW = Math.min(102, F.innerW * 0.37);
    const rightX = F.tbX + F.tbW - rightW;
    return { rightW, rightX, contentRight: rightX - 4 };
  }

  function pkRenderOverview(ctx, model, cfg, P, pages, pg, F) {
    const u = cfg.units || 'mm';
    const RC = pkRightCol(F);
    const top = F.innerY + 2;
    const bottom = F.innerY + F.innerH - 7;
    const contentW = RC.contentRight - F.innerX;
    const orthoW = contentW * 0.53;
    const scaleDenom = pkOrthoBlock(ctx, model, cfg, { x: F.innerX + 1, y: top, w: orthoW - 2, h: bottom - top });
    const qx = F.innerX + orthoW + 1;
    const quad = { x: qx, y: top, w: RC.contentRight - qx, h: bottom - top };
    pkExploded(ctx, model, cfg, quad, { caption: 'EXPLODED ISOMETRIC VIEW \u00b7 SUBPART BALLOONS', groups: P.balloons, balloonR: 3.2 });

    const rows = [];
    pages.forEach((p) => {
      if (p.kind === 'overview') return;
      let count = '', size = '';
      if (p.kind === 'subpart') {
        if (!p.cont) {
          count = String(p.sheet.wood.length);
          const bb = pkBBox(p.sheet.all);
          size = pkDimsStr(bb.W, bb.D, bb.H, u);
        } else { size = '(continued)'; }
      } else if (!p.cont) {
        count = String(P.hardware.length);
        size = (pages.find(q => q.kind === 'hardware' && !q.cont) || p).rows.length + ' line items';
      } else { size = '(continued)'; }
      rows.push({ sheet: p.label, name: p.kind === 'hardware' && !p.cont ? 'Purchased Hardware BOM' : p.title, count, size, _jump: p.index });
    });
    const idxTop = F.innerY + 3;
    ctx.text('SHEET INDEX', RC.rightX, idxTop + 3, { sizePt: 8, bold: true, color: '#0f172a' });
    ctx.text('click a row to open', RC.rightX + RC.rightW, idxTop + 3, { sizePt: 5.6, align: 'right', color: '#94a3b8' });
    const avail = F.tbY - 3 - (idxTop + 5.5);
    const rowH = Math.max(4.2, Math.min(6.2, (avail - 6) / Math.max(1, rows.length)));
    const tY = idxTop + 5.5;
    pkTable(ctx, RC.rightX, tY, RC.rightW, [
      { title: 'SHEET', w: 0.12, align: 'center', key: 'sheet', bold: true },
      { title: 'SUBPART / SHEET', w: 0.36, key: 'name' },
      { title: 'PARTS', w: 0.11, align: 'center', key: 'count' },
      { title: 'OVERALL SIZE (W \u00d7 D \u00d7 H)', w: 0.41, align: 'right', key: 'size', size: 5.7 },
    ], rows, { rowH, mark: 'cc-pk-table cc-pk-index' });
    const keyY = tY + 5.8 + rows.length * rowH + 8;
    if (P.balloons.length && keyY + P.balloons.length * 4.8 < F.tbY - 2) {
      ctx.text('EXPLODED VIEW BALLOON KEY', RC.rightX, keyY, { sizePt: 6.6, bold: true, color: '#475569' });
      P.balloons.forEach((b, i) => {
        const y = keyY + 5.4 + i * 4.8;
        ctx.polygon(circlePts(RC.rightX + 2.6, y - 0.9, 2.1), { fill: '#ffffff', stroke: '#0f172a', strokeWidth: 0.22 });
        ctx.text(String(i + 1), RC.rightX + 2.6, y, { sizePt: 5.8, bold: true, align: 'center', color: '#0f172a' });
        ctx.text(b.name + '  (' + b.parts.length + ' parts)', RC.rightX + 7, y, { sizePt: 6.4, color: '#0f172a' });
      });
    }
    pkTitleBlock(ctx, F, cfg, model, { title: pg.title, label: pg.label, total: pages.length, scaleDenom });
    pkFooter(ctx, F, 'THIRD-ANGLE PROJECTION \u00b7 OVERALL: ' + formatDim(model.W, u) + ' W \u00d7 ' + formatDim(model.D, u) + ' D \u00d7 ' + formatDim(model.H, u) + ' H \u00b7 ' + model.partCount + ' PARTS \u00b7 ChipCAD');
    return scaleDenom;
  }

  function pkRenderSubpart(ctx, model, cfg, P, pages, pg, F) {
    const u = cfg.units || 'mm';
    const s = pg.sheet;
    const sub = pkSubsetModel(s.all, s.name);
    const RC = pkRightCol(F);
    const top = F.innerY + 2;
    const bottom = F.innerY + F.innerH - 7;
    const contentW = RC.contentRight - F.innerX;
    const orthoW = contentW * 0.52;
    const scaleDenom = pkOrthoBlock(ctx, sub, cfg, { x: F.innerX + 1, y: top, w: orthoW - 2, h: bottom - top });
    const qx = F.innerX + orthoW + 1;
    const quad = { x: qx, y: top, w: RC.contentRight - qx, h: bottom - top };
    const woodIds = new Set(s.wood.map(p => String(p.id)));
    const numOf = new Map();
    for (const [id, n] of pg.numOf) if (woodIds.has(id)) numOf.set(id, n);
    pkExploded(ctx, sub, cfg, quad, { caption: pkFit('EXPLODED ISOMETRIC VIEW \u00b7 balloons = cut list #', 6.8, true, quad.w - 3), numOf, balloonR: 2.8 });

    const bb = pkBBox(s.all);
    const tblTop = F.innerY + 3;
    ctx.text(pkFit(s.name.toUpperCase() + ' \u2014 CUT LIST', 8, true, RC.rightW - 22), RC.rightX, tblTop + 3, { sizePt: 8, bold: true, color: '#0f172a' });
    const totalQty = s.wood.length;
    ctx.text(pg.cont ? 'continued' : (totalQty + ' pcs'), RC.rightX + RC.rightW, tblTop + 3, { sizePt: 6.2, align: 'right', color: '#475569' });
    const showMat = pg.rows.some(r => r.material);
    const cols = [
      { title: '#', w: 0.08, align: 'center', key: 'num', bold: true },
      { title: 'QTY', w: 0.09, align: 'center', key: 'qty', bold: true },
      { title: 'PART NAME', w: showMat ? 0.40 : 0.46, key: 'name' },
    ];
    if (showMat) cols.push({ title: 'MATERIAL', w: 0.15, key: 'material', size: 5.8 });
    cols.push({ title: 'W \u00d7 D \u00d7 H', w: showMat ? 0.28 : 0.37, align: 'right', key: 'dims', size: 5.8 });
    const rows = pg.rows.map(r => ({ num: r.num, qty: r.qty, name: r.name, material: r.material, dims: pkDimsStr(r.w, r.d, r.h, u) }));
    const tH = pkTable(ctx, RC.rightX, tblTop + 5.5, RC.rightW, cols, rows, { rowH: 5.0, mark: 'cc-pk-table cc-pk-cutlist' });
    const hwHere = s.all.filter(p => p.hw).length;
    const noteY = tblTop + 5.5 + tH + 5;
    if (hwHere && noteY < F.tbY - 2) {
      ctx.text(hwHere + ' purchased hardware part' + (hwHere === 1 ? '' : 's') + ' in this subpart \u2192 see Hardware BOM', RC.rightX, noteY, { sizePt: 6, color: '#64748b' });
    }
    pkTitleBlock(ctx, F, cfg, model, { title: pg.title, label: pg.label, total: pages.length, scaleDenom });
    pkFooter(ctx, F, s.name.toUpperCase() + ' \u00b7 OVERALL: ' + formatDim(bb.W, u) + ' W \u00d7 ' + formatDim(bb.D, u) + ' D \u00d7 ' + formatDim(bb.H, u) + ' H \u00b7 THIRD-ANGLE PROJECTION \u00b7 ChipCAD');
    return scaleDenom;
  }

  function pkRenderHardware(ctx, model, cfg, P, pages, pg, F) {
    const u = cfg.units || 'mm';
    const x = F.innerX + 6;
    const w = F.tbX - 6 - x > 0 ? (F.innerX + F.innerW - 6 - x) : F.innerW - 12;
    let y = F.innerY + 5;
    ctx.text('PURCHASED HARDWARE / McMASTER-CARR BOM', x, y + 4, { sizePt: 11, bold: true, color: '#0f172a' });
    const tot = pg.rows.reduce((a, r) => a + r.qty, 0);
    ctx.text(pg.rows.length + ' line items \u00b7 ' + tot + ' pieces' + (pg.cont ? ' (continued)' : ' to order / pull'), x + w, y + 4, { sizePt: 7.5, align: 'right', color: '#475569' });
    y += 8;
    const rows = pg.rows.map(r => ({
      num: r.num, qty: r.qty + ' \u00d7', name: r.name,
      spec: pkDimsStr(r.w, r.d, r.h, u),
      used: Array.from(r.usedIn).filter(Boolean).sort().join(', ') || '\u2014',
    }));
    pkTable(ctx, x, y, w, [
      { title: '#', w: 0.05, align: 'center', key: 'num', bold: true },
      { title: 'QTY', w: 0.07, align: 'center', key: 'qty', bold: true },
      { title: 'HARDWARE ITEM', w: 0.36, key: 'name', size: 7 },
      { title: 'SIZE / SPEC (W \u00d7 D \u00d7 H)', w: 0.24, key: 'spec', size: 6.8 },
      { title: 'USED IN', w: 0.28, key: 'used', size: 6.8 },
    ], rows, { rowH: 5.6, headH: 6.2, mark: 'cc-pk-table cc-pk-hardware' });
    pkTitleBlock(ctx, F, cfg, model, { title: pg.title, label: pg.label, total: pages.length, scaleDenom: null });
    pkFooter(ctx, F, 'PURCHASED HARDWARE \u00b7 SIZES ARE OVERALL ENVELOPE DIMENSIONS \u00b7 ChipCAD');
    return null;
  }

  // Returns { pages, P } or null when the project should stay a single sheet.
  function pkMakePacket(model, cfg) {
    let P = null;
    try { P = pkBuildPlan(model, cfg); } catch (e) { console.warn('ChipCAD packet plan failed', e); P = null; }
    if (!P) return null;
    const pp = pkPaper(cfg);
    const F = pkFrame({ rect() {}, line() {} }, pp.W, pp.H);
    const rowsPerPage = Math.max(4, Math.floor((F.tbY - 3 - (F.innerY + 3 + 5.5) - 5.8) / 5.0));
    const hwRows = Math.max(4, Math.floor((F.tbY - 3 - (F.innerY + 13) - 6.2) / 5.6));
    const pages = pkPaginate(P.plan, rowsPerPage, hwRows);
    return { pages, P };
  }

  function pkRenderPage(ctx, model, cfg, packet, i) {
    const { W, H } = pkPaper(cfg);
    const F = pkFrame(ctx, W, H);
    const pg = packet.pages[Math.max(0, Math.min(packet.pages.length - 1, i | 0))];
    let scaleDenom = null;
    if (pg.kind === 'overview') scaleDenom = pkRenderOverview(ctx, model, cfg, packet.P, packet.pages, pg, F);
    else if (pg.kind === 'subpart') scaleDenom = pkRenderSubpart(ctx, model, cfg, packet.P, packet.pages, pg, F);
    else scaleDenom = pkRenderHardware(ctx, model, cfg, packet.P, packet.pages, pg, F);
    return { W, H, scaleDenom, page: pg };
  }

  function pkMultiPagePdf(pageRenderers) {
    const enc = new TextEncoder();
    const objs = [];
    const n = pageRenderers.length;
    const kids = [];
    let next = 5;
    const pageObjs = [];
    pageRenderers.forEach((r) => {
      const pid = next++, cid = next++;
      kids.push(pid + ' 0 R');
      pageObjs.push({ pid, cid, r });
    });
    objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
    objs[2] = '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + n + ' >>';
    objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
    objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>';
    const streams = {};
    for (const po of pageObjs) {
      objs[po.pid] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + fmtNum(po.r.wPt) + ' ' + fmtNum(po.r.hPt) + '] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ' + po.cid + ' 0 R >>';
      streams[po.cid] = enc.encode(po.r.ops.join('\n') + '\n');
    }
    const chunks = [];
    let offset = 0;
    const pushStr = (s) => { const b = enc.encode(s); chunks.push(b); offset += b.length; };
    pushStr('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
    const offsets = [0];
    const total = next - 1;
    for (let i = 1; i <= total; i++) {
      offsets[i] = offset;
      if (streams[i]) {
        pushStr(i + ' 0 obj\n<< /Length ' + streams[i].length + ' >>\nstream\n');
        chunks.push(streams[i]); offset += streams[i].length;
        pushStr('\nendstream\nendobj\n');
      } else {
        pushStr(i + ' 0 obj\n' + objs[i] + '\nendobj\n');
      }
    }
    const xrefOffset = offset;
    pushStr('xref\n0 ' + (total + 1) + '\n0000000000 65535 f \n');
    for (let i = 1; i <= total; i++) pushStr(String(offsets[i]).padStart(10, '0') + ' 00000 n \n');
    pushStr('trailer\n<< /Size ' + (total + 1) + ' /Root 1 0 R >>\nstartxref\n' + xrefOffset + '\n%%EOF\n');
    const out = new Uint8Array(offset);
    let pos = 0;
    for (const c of chunks) { out.set(c, pos); pos += c.length; }
    return out;
  }

  function pkInjectStyles() {
    if (document.getElementById('cc-pk-styles')) return;
    const st = document.createElement('style');
    st.id = 'cc-pk-styles';
    st.textContent = [
      '.cc-pk-bar{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 12px;border-bottom:1px solid rgba(100,116,139,.35);background:rgba(148,163,184,.08)}',
      '.cc-pk-bar button{font:inherit;font-size:12px;line-height:1;padding:5px 9px;border-radius:999px;border:1px solid rgba(100,116,139,.45);background:transparent;color:inherit;cursor:pointer;white-space:nowrap}',
      '.cc-pk-bar button:disabled{opacity:.4;cursor:default}',
      '.cc-pk-bar button.cc-pk-active{background:#1d4ed8;border-color:#1d4ed8;color:#fff;font-weight:600}',
      '.cc-pk-bar .cc-pk-pills{display:flex;flex-wrap:wrap;gap:4px;flex:1 1 auto;min-width:0}',
      '.cc-pk-bar .cc-pk-print{border-radius:6px !important}',
      '.cc-pk-bar .cc-pk-print-all{background:#0f766e !important;border-color:#0f766e !important;color:#fff !important}',
      '#cc-pk-print-root{display:none}',
      '@page cc-pk-land { size: landscape; margin: 0; }',
      '@media print{',
      ' html:has(body.cc-pk-printing), body.cc-pk-printing{height:auto !important;min-height:0 !important;max-height:none !important;overflow:visible !important;display:block !important;margin:0 !important;padding:0 !important}',
      ' body.cc-pk-printing > *:not(#cc-pk-print-root){display:none !important}',
      ' body.cc-pk-printing #cc-pk-print-root{display:block !important;position:static !important}',
      ' #cc-pk-print-root .cc-pk-print-page{display:block;width:100%;page-break-after:always;break-after:page;overflow:hidden;page:cc-pk-land;height:auto !important}',
      ' #cc-pk-print-root .cc-pk-print-page:last-child{page-break-after:auto;break-after:auto}',
      ' #cc-pk-print-root svg{display:block;width:100%;height:auto;max-height:100vh}',
      '}',
    ].join('\n');
    document.head.appendChild(st);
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
  const SHEET_CFG_KEYS = ['scope', 'paper', 'orientation', 'scale', 'units', 'showDims', 'showCutList', 'shadedIso', 'showCenterlines', 'explodedView', 'explodePct', 'projectTitle', 'partTitle', 'drawnBy', 'date'];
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

    // CC-164: if the project itself is untitled, borrow the project title saved on its drawing sheets
    try {
      if (isUntitledName(initialModel.projectName)) {
        const sv = savedSheets().find(x => x.cfg && x.cfg.projectTitle && !isUntitledName(x.cfg.projectTitle));
        if (sv) initialModel.projectName = sv.cfg.projectTitle;
      }
    } catch (_) {}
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
      explodedView: true,
      explodePct: 75,
      projectTitle: initialModel.projectName,
      partTitle: initialModel.selectedName,
      drawnBy: localStorage.getItem('chipcad.sheetDrawnBy') || 'ChipCAD',
      date: new Date().toISOString().slice(0, 10),
    };
    let currentSheetId = null;
    if (saved && saved.cfg) {
      cfg = { ...cfg, ...pickCfg(saved.cfg) };
      if (isUntitledName(cfg.projectTitle)) cfg.projectTitle = initialModel.projectName;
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
        <div id="cc-pk-bar" class="cc-pk-bar" hidden></div>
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
            <label class="cc-sh-chk" title="Show the parts flown apart in an exploded isometric view with numbered balloons matching the parts list"><input type="checkbox" id="cc-sh-exploded" checked /> Exploded View (isometric + balloons)</label>
            <label class="cc-sh-field" id="cc-sh-explode-amt-wrap"><span>Explode Amount <b id="cc-sh-explode-val">75%</b></span>
              <input type="range" id="cc-sh-explode-amt" min="0" max="100" step="5" value="75" />
            </label>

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

    let pkPage = 0;
    let pkPacket = null;
    const pkBar = $id('cc-pk-bar');

    function pkSvgFor(m, packet, i) {
      const { W, H } = pkPaper(cfg);
      const svg = new SvgRenderer(W, H);
      const info = pkRenderPage(svg, m, cfg, packet, i);
      return { str: svg.buildString(), info, W, H };
    }

    function pkRenderBar() {
      if (!pkBar) return;
      if (!pkPacket) { pkBar.hidden = true; pkBar.innerHTML = ''; return; }
      pkBar.hidden = false;
      const pages = pkPacket.pages;
      let h = '<button type="button" data-pk="prev" title="Previous sheet"' + (pkPage <= 0 ? ' disabled' : '') + '>◀ Prev</button>';
      h += '<button type="button" data-pk="next" title="Next sheet"' + (pkPage >= pages.length - 1 ? ' disabled' : '') + '>Next ▶</button>';
      h += '<span class="cc-pk-pills">';
      pages.forEach((p, i) => {
        h += '<button type="button" data-pk-page="' + i + '" class="' + (i === pkPage ? 'cc-pk-active' : '') + '" title="' + xmlEsc('Sheet ' + p.label + ' — ' + p.title) + '">' + xmlEsc(p.label + ' ' + p.short) + '</button>';
      });
      h += '</span>';
      h += '<button type="button" class="cc-pk-print cc-pk-print-all" data-pk="print-all" title="Print or save the whole packet as PDF — one landscape page per sheet">Print All Sheets</button>';
      h += '<button type="button" class="cc-pk-print" data-pk="print-cur" title="Print only the sheet shown now">Print Current Sheet</button>';
      pkBar.innerHTML = h;
    }

    function pkGoTo(i) {
      if (!pkPacket) return;
      pkPage = Math.max(0, Math.min(pkPacket.pages.length - 1, i));
      refreshPreview();
    }

    function pkPrint(all) {
      const m = gatherModelData(cfg.scope) || initialModel;
      const packet = pkMakePacket(m, cfg);
      let root = document.getElementById('cc-pk-print-root');
      if (!root) { root = document.createElement('div'); root.id = 'cc-pk-print-root'; document.body.appendChild(root); }
      const { W, H } = pkPaper(cfg);
      let html = '';
      if (packet) {
        const idxs = all ? packet.pages.map((_, i) => i) : [Math.min(pkPage, packet.pages.length - 1)];
        for (const i of idxs) html += '<div class="cc-pk-print-page">' + pkSvgFor(m, packet, i).str + '</div>';
      } else {
        const svg = new SvgRenderer(W, H);
        renderDrawingSheet(svg, m, cfg);
        html = '<div class="cc-pk-print-page">' + svg.buildString() + '</div>';
      }
      root.innerHTML = html;
      let pg = document.getElementById('cc-pk-page-style');
      if (!pg) { pg = document.createElement('style'); pg.id = 'cc-pk-page-style'; document.head.appendChild(pg); }
      pg.textContent = '@media print { @page { size: ' + (W >= H ? 'landscape' : 'portrait') + '; margin: 0; } }';
      document.body.classList.add('cc-pk-printing');
      const cleanup = () => { document.body.classList.remove('cc-pk-printing'); window.removeEventListener('afterprint', cleanup); };
      window.addEventListener('afterprint', cleanup);
      setTimeout(() => { window.print(); }, 50);
    }

    if (pkBar) pkBar.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.pkPage != null) pkGoTo(Number(b.dataset.pkPage));
      else if (b.dataset.pk === 'prev') pkGoTo(pkPage - 1);
      else if (b.dataset.pk === 'next') pkGoTo(pkPage + 1);
      else if (b.dataset.pk === 'print-all') pkPrint(true);
      else if (b.dataset.pk === 'print-cur') pkPrint(false);
    });

    function refreshPreview() {
      currentModel = gatherModelData(cfg.scope) || initialModel;
      const basePaper = PAPER_SIZES[cfg.paper] || PAPER_SIZES.letter;
      const W = cfg.orientation === 'landscape' ? Math.max(basePaper.w, basePaper.h) : Math.min(basePaper.w, basePaper.h);
      const H = cfg.orientation === 'landscape' ? Math.min(basePaper.w, basePaper.h) : Math.max(basePaper.w, basePaper.h);
      pkPacket = pkMakePacket(currentModel, cfg);
      let svgStr, info;
      if (pkPacket) {
        if (pkPage >= pkPacket.pages.length) pkPage = pkPacket.pages.length - 1;
        const r = pkSvgFor(currentModel, pkPacket, pkPage);
        svgStr = r.str; info = r.info;
      } else {
        pkPage = 0;
        const svg = new SvgRenderer(W, H);
        info = renderDrawingSheet(svg, currentModel, cfg);
        svgStr = svg.buildString();
      }
      pkRenderBar();
      const previewEl = $id('cc-sheet-preview');
      previewEl.innerHTML = svgStr;
      const svgEl = previewEl.querySelector('svg');
      if (svgEl) {
        svgEl.style.width = '100%';
        svgEl.style.height = 'auto';
        svgEl.style.display = 'block';
      }
      previewEl.querySelectorAll('.cc-pk-jump').forEach(el => {
        el.addEventListener('click', () => pkGoTo(Number(el.getAttribute('data-jump'))));
      });
      previewEl.style.aspectRatio = `${W} / ${H}`;
      const badge = $id('cc-sheet-scale-badge');
      if (badge) {
        const pgTxt = pkPacket ? ` · Sheet ${pkPacket.pages[pkPage].label} of ${pkPacket.pages.length}: ${pkPacket.pages[pkPage].title}` : '';
        badge.textContent = (info.scaleDenom ? `Scale 1:${info.scaleDenom}${cfg.scale === 'auto' ? ' (Auto)' : ''} · ` : '') + `${cfg.paper.toUpperCase()}${pgTxt}`;
      }
    }

    function generatePdfBytes() {
      const m = gatherModelData(cfg.scope) || initialModel;
      const { W, H } = pkPaper(cfg);
      const packet = pkMakePacket(m, cfg);
      if (packet) {
        const rs = packet.pages.map((_, i) => { const pdf = new PdfRenderer(W, H); pkRenderPage(pdf, m, cfg, packet, i); return pdf; });
        return pkMultiPagePdf(rs);
      }
      const pdf = new PdfRenderer(W, H);
      renderDrawingSheet(pdf, m, cfg);
      return pdf.buildBytes();
    }

    function generateSvgString() {
      const m = gatherModelData(cfg.scope) || initialModel;
      const { W, H } = pkPaper(cfg);
      const packet = pkMakePacket(m, cfg);
      if (packet) return pkSvgFor(m, packet, Math.min(pkPage, packet.pages.length - 1)).str;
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
    $id('cc-sh-exploded').onchange = (e) => { cfg.explodedView = e.target.checked; refreshPreview(); };
    $id('cc-sh-explode-amt').oninput = (e) => { cfg.explodePct = Number(e.target.value); const v = $id('cc-sh-explode-val'); if (v) v.textContent = cfg.explodePct + '%'; refreshPreview(); };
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
      chk('cc-sh-dims', cfg.showDims); chk('cc-sh-cutlist', cfg.showCutList); chk('cc-sh-iso', cfg.shadedIso); chk('cc-sh-center', cfg.showCenterlines); chk('cc-sh-exploded', cfg.explodedView !== false);
      set('cc-sh-explode-amt', cfg.explodePct == null ? 75 : cfg.explodePct); const evx = $id('cc-sh-explode-val'); if (evx) evx.textContent = (cfg.explodePct == null ? 75 : cfg.explodePct) + '%';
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
    window.ChipCADSheets._lastGenerator = { generatePdfBytes, generateSvgString, refreshPreview, packet: () => pkPacket, goTo: pkGoTo, page: () => pkPage, print: pkPrint, svgFor: (i) => { const m = gatherModelData(cfg.scope) || initialModel; const pk = pkMakePacket(m, cfg); return pk ? pkSvgFor(m, pk, i).str : null; } };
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
    makePacket: pkMakePacket,
    renderPacketPage: pkRenderPage,
  };

  function boot() {
    pkInjectStyles();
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
