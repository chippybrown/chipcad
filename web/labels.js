// ChipCAD printable part labels.
// Built from the drawing-sheet cut list and balloon numbers. Clean-room implementation.

(function (root) {
  'use strict';

  const MM_PER_IN = 25.4;
  const MM_TO_PT = 72 / 25.4;

  const MATERIAL_NAMES = {
    cherry: 'Red Cherry', maple: 'Maple', pine: 'Pine', walnut: 'Walnut', oak: 'Oak',
    plywood: 'Birch Ply', birch: 'Birch Ply', mdf: 'MDF', aluminum: 'Aluminum',
    steel: 'Steel', plastic_black: 'Black ABS', acrylic_clear: 'Clear Acrylic',
  };

  const LAYOUTS = {
    avery5160: {
      id: 'avery5160',
      label: 'Avery 5160 (30-up Letter)',
      pageW: 8.5 * MM_PER_IN,
      pageH: 11 * MM_PER_IN,
      labelW: 2.625 * MM_PER_IN,
      labelH: 1.0 * MM_PER_IN,
      cols: 3,
      rows: 10,
      originX: 0.1875 * MM_PER_IN,
      originY: 0.5 * MM_PER_IN,
      pitchX: 2.75 * MM_PER_IN,
      pitchY: 1.0 * MM_PER_IN,
      perPage: 30,
    },
    '4x6': {
      id: '4x6',
      label: 'Single label 4 × 6 in',
      pageW: 6 * MM_PER_IN,
      pageH: 4 * MM_PER_IN,
      labelW: 6 * MM_PER_IN,
      labelH: 4 * MM_PER_IN,
      cols: 1, rows: 1,
      originX: 0, originY: 0,
      pitchX: 6 * MM_PER_IN, pitchY: 4 * MM_PER_IN,
      perPage: 1,
    },
    '2x4': {
      id: '2x4',
      label: 'Single label 2 × 4 in',
      pageW: 4 * MM_PER_IN,
      pageH: 2 * MM_PER_IN,
      labelW: 4 * MM_PER_IN,
      labelH: 2 * MM_PER_IN,
      cols: 1, rows: 1,
      originX: 0, originY: 0,
      pitchX: 4 * MM_PER_IN, pitchY: 2 * MM_PER_IN,
      perPage: 1,
    },
  };

  // -------------------------------------------------------------------------
  // Units
  // -------------------------------------------------------------------------
  function gcd(a, b) {
    a = Math.abs(a | 0); b = Math.abs(b | 0);
    while (b) { const t = b; b = a % b; a = t; }
    return a || 1;
  }

  function formatInchFraction(mm, denom) {
    const d = denom || 32;
    const inches = mm / MM_PER_IN;
    const sign = inches < 0 ? '-' : '';
    const total = Math.round(Math.abs(inches) * d);
    let whole = Math.floor(total / d);
    let num = total - whole * d;
    let den = d;
    if (num === 0) return sign + String(whole) + '"';
    const g = gcd(num, den);
    num /= g; den /= g;
    if (whole === 0) return sign + num + '/' + den + '"';
    return sign + whole + '-' + num + '/' + den + '"';
  }

  function formatMm(mm) {
    const rounded = Math.round(mm * 10) / 10;
    return (Math.abs(rounded - Math.round(rounded)) < 0.05 ? String(Math.round(rounded)) : rounded.toFixed(1)) + ' mm';
  }

  function formatDim(mm, units, fracDenom) {
    return units === 'in' ? formatInchFraction(mm, fracDenom || 32) : formatMm(mm);
  }

  function formatLwt(L, W, T, units, fracDenom) {
    return formatDim(L, units, fracDenom) + ' x ' + formatDim(W, units, fracDenom) + ' x ' + formatDim(T, units, fracDenom);
  }

  // -------------------------------------------------------------------------
  // Geometry helpers: L x W x T and grain
  // -------------------------------------------------------------------------
  function axesByLength(size) {
    return [0, 1, 2].sort((a, b) => (size[b] - size[a]) || (a - b));
  }

  function lwtFromBBox(w, d, h) {
    const size = [Math.max(0, w || 0), Math.max(0, d || 0), Math.max(0, h || 0)];
    const order = axesByLength(size);
    return {
      L: size[order[0]],
      W: size[order[1]],
      T: size[order[2]],
      lengthAxis: order[0],
      widthAxis: order[1],
      thickAxis: order[2],
      size,
    };
  }

  function normalizeGrainMode(m) {
    const v = String(m || 'auto').toLowerCase();
    return (v === 'x' || v === 'y' || v === 'z' || v === 'cross' || v === 'auto') ? v : 'auto';
  }

  function resolveGrainAxis(mode, size) {
    mode = normalizeGrainMode(mode);
    if (mode === 'x') return 0;
    if (mode === 'y') return 1;
    if (mode === 'z') return 2;
    const order = axesByLength(size);
    if (mode === 'cross') return order[1];
    return order[0];
  }

  function grainArrowKind(mode, w, d, h) {
    const lwt = lwtFromBBox(w, d, h);
    const axis = resolveGrainAxis(mode, lwt.size);
    if (axis === lwt.lengthAxis) return { kind: 'length', axis, label: 'Grain along length' };
    if (axis === lwt.widthAxis) return { kind: 'width', axis, label: 'Grain along width' };
    return { kind: 'thickness', axis, label: 'Grain through thickness' };
  }

  // -------------------------------------------------------------------------
  // Edge banding
  // -------------------------------------------------------------------------
  function normalizeEdgeBanding(raw) {
    if (raw == null || raw === '' || raw === false) return { sides: [], text: 'None' };
    if (typeof raw === 'string') {
      const t = raw.trim();
      if (!t || /^none$/i.test(t)) return { sides: [], text: 'None' };
      const sides = t.split(/[,;/|]+/).map(s => s.trim()).filter(Boolean);
      return { sides, text: sides.join(', ') };
    }
    if (Array.isArray(raw)) {
      const sides = raw.map(s => String(s).trim()).filter(Boolean);
      return { sides, text: sides.length ? sides.join(', ') : 'None' };
    }
    if (typeof raw === 'object') {
      const sides = [];
      const map = [
        ['l1', 'L1'], ['l2', 'L2'], ['w1', 'W1'], ['w2', 'W2'],
        ['length1', 'L1'], ['length2', 'L2'], ['width1', 'W1'], ['width2', 'W2'],
        ['front', 'Front'], ['back', 'Back'], ['left', 'Left'], ['right', 'Right'],
        ['top', 'Top'], ['bottom', 'Bottom'],
      ];
      for (const [k, lab] of map) {
        if (raw[k] === true || raw[k] === 1 || raw[k] === 'yes') sides.push(lab);
      }
      if (Array.isArray(raw.sides)) {
        for (const s of raw.sides) if (s) sides.push(String(s));
      }
      const uniq = [];
      for (const s of sides) if (!uniq.includes(s)) uniq.push(s);
      return { sides: uniq, text: uniq.length ? uniq.join(', ') : 'None' };
    }
    return { sides: [], text: 'None' };
  }

  function inferEdgeBandingFromName(name) {
    const n = String(name || '');
    if (!/edge\s*band/i.test(n)) return null;
    const sides = [];
    if (/\ball\b/i.test(n)) return { sides: ['All'], text: 'All' };
    if (/\bfront\b/i.test(n)) sides.push('Front');
    if (/\bback\b/i.test(n)) sides.push('Back');
    if (/\bleft\b/i.test(n)) sides.push('Left');
    if (/\bright\b/i.test(n)) sides.push('Right');
    if (/\blong\b/i.test(n)) sides.push('L1', 'L2');
    if (!sides.length) sides.push('Front');
    return { sides, text: sides.join(', ') };
  }

  const COLOR_MATERIALS = {
    '#8C382B': 'Red Cherry', '#9B4435': 'Red Cherry',
    '#DFC79C': 'Birch Ply', '#D5BA8C': 'Birch Ply', '#E5D2AE': 'Birch Ply',
    '#C9A46E': 'Oak', '#C5985B': 'Oak',
    '#5C3C28': 'Walnut', '#5c3c28': 'Walnut',
    '#E5C69B': 'Maple', '#e5c69b': 'Maple',
    '#E8C98E': 'Pine',
    '#B4BCC6': 'Hardware', '#9EA6B0': 'Hardware', '#9AA4B0': 'Hardware',
  };

  function materialName(id) {
    if (!id) return 'None';
    return MATERIAL_NAMES[id] || String(id);
  }

  function materialFromPart(id, color) {
    if (id) return materialName(id);
    const hex = String(color || '').trim().toUpperCase();
    if (COLOR_MATERIALS[hex]) return COLOR_MATERIALS[hex];
    const raw = String(color || '').trim();
    if (COLOR_MATERIALS[raw]) return COLOR_MATERIALS[raw];
    return 'None';
  }

  // -------------------------------------------------------------------------
  // Balloon numbers matching drawing sheets
  // -------------------------------------------------------------------------
  function balloonIdsFromCutList(cutList) {
    const map = new Map();
    (cutList || []).forEach((p, i) => map.set(String(p.id), String(i + 1)));
    return map;
  }

  function balloonIdsFromPacket(packet) {
    const map = new Map();
    if (!packet || !packet.P) return map;
    const pages = packet.pages || packet.P.plan || [];
    for (const pg of pages) {
      if (pg && pg.numOf && typeof pg.numOf.forEach === 'function') {
        pg.numOf.forEach((n, id) => map.set(String(id), String(n)));
      }
    }
    if (packet.P.balloons && Array.isArray(packet.P.balloons)) {
      packet.P.balloons.forEach((g, gi) => {
        for (const p of g.parts || []) {
          const id = String(p.id);
          if (!map.has(id)) map.set(id, String(gi + 1));
        }
      });
    }
    return map;
  }

  function mergeBalloonIds(cutList, packet) {
    const map = balloonIdsFromCutList(cutList);
    const packed = balloonIdsFromPacket(packet);
    packed.forEach((n, id) => { if (n) map.set(id, n); });
    return map;
  }

  // -------------------------------------------------------------------------
  // Label records: one per part instance
  // -------------------------------------------------------------------------
  function selectedIdSet(opts) {
    const ids = new Set();
    if (opts && Array.isArray(opts.selectedIds)) {
      for (const id of opts.selectedIds) if (id != null && id !== '') ids.add(String(id));
      return ids;
    }
    if (opts && opts.selectedId) ids.add(String(opts.selectedId));
    return ids;
  }

  function partExtras(part, sceneMeta) {
    const id = part && part.id;
    const grainStore = (sceneMeta && sceneMeta.grainDirections) || {};
    const bandStore = (sceneMeta && sceneMeta.edgeBanding) || {};
    const grain = (part && (part.grain_direction || part.grainDirection)) || grainStore[id] || 'auto';
    const bandRaw = (part && (part.edge_banding || part.edgeBanding || part.edge_band)) || bandStore[id] || null;
    return { grain: normalizeGrainMode(grain), banding: bandRaw };
  }

  function buildLabels(input) {
    const cutList = (input && input.cutList) || [];
    const units = (input && input.units) === 'in' ? 'in' : 'mm';
    const fracDenom = (input && input.fracDenom) || 32;
    const projectName = (input && input.projectName) || 'Untitled Project';
    const includeQr = !!(input && input.includeQr);
    const onlySelected = !!(input && input.onlySelected);
    const selected = selectedIdSet(input || {});
    const extrasById = (input && input.extrasById) || {};
    const balloons = (input && input.balloons) || mergeBalloonIds(cutList, input && input.packet);
    const sceneMeta = (input && input.sceneMeta) || {};

    const labels = [];
    for (let i = 0; i < cutList.length; i++) {
      const row = cutList[i] || {};
      const id = String(row.id);
      if (onlySelected && !selected.has(id)) continue;
      const extra = extrasById[id] || {};
      const live = extra.part || {};
      const fromMeta = partExtras({ id, grain_direction: extra.grain || live.grain_direction, edge_banding: extra.edgeBanding || live.edge_banding }, sceneMeta);
      const w = row.w != null ? row.w : (extra.w || 0);
      const d = row.d != null ? row.d : (extra.d || 0);
      const h = row.h != null ? row.h : (extra.h || 0);
      const lwt = lwtFromBBox(w, d, h);
      const grainMode = extra.grain || fromMeta.grain;
      const grain = grainArrowKind(grainMode, w, d, h);
      let banding = normalizeEdgeBanding(extra.edgeBanding != null ? extra.edgeBanding : fromMeta.banding);
      if (banding.text === 'None') {
        const inferred = inferEdgeBandingFromName(row.name || live.name);
        if (inferred) banding = inferred;
      }
      const balloon = balloons.get ? (balloons.get(id) || String(i + 1)) : (balloons[id] || String(i + 1));
      const matId = row.material || live.material || extra.material || '';
      const color = row.color || live.color || extra.color || '';
      labels.push({
        id,
        balloon: String(balloon),
        name: row.name || live.name || 'Part',
        L: lwt.L, W: lwt.W, T: lwt.T,
        lwtText: formatLwt(lwt.L, lwt.W, lwt.T, units, fracDenom),
        units,
        material: materialFromPart(matId, color),
        materialId: matId,
        edgeBanding: banding.text,
        edgeSides: banding.sides,
        grainKind: grain.kind,
        grainLabel: grain.label,
        grainMode: normalizeGrainMode(grainMode),
        projectName,
        qrPayload: includeQr ? id : '',
        includeQr,
        subpart: extra.subpart || live.subpart || '',
      });
    }
    return labels;
  }

  function filterSelected(labels, selectedIds) {
    const set = new Set((selectedIds || []).map(String));
    if (!set.size) return [];
    return (labels || []).filter(l => set.has(String(l.id)));
  }

  // -------------------------------------------------------------------------
  // QR Code (byte mode, ECC M) — versions 1–10
  // -------------------------------------------------------------------------
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGf() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  })();

  function gfMul(a, b) {
    if (!a || !b) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGenerator(nsym) {
    let g = [1];
    for (let i = 0; i < nsym; i++) {
      const next = new Array(g.length + 1).fill(0);
      for (let j = 0; j < g.length; j++) {
        next[j] ^= g[j];
        next[j + 1] ^= gfMul(g[j], GF_EXP[i]);
      }
      g = next;
    }
    return g;
  }

  function rsEncode(data, nsym) {
    const gen = rsGenerator(nsym);
    const res = data.slice();
    for (let i = 0; i < nsym; i++) res.push(0);
    for (let i = 0; i < data.length; i++) {
      const coef = res[i];
      if (!coef) continue;
      for (let j = 0; j < gen.length; j++) res[i + j] ^= gfMul(gen[j], coef);
    }
    return res.slice(data.length);
  }

  // [totalCw, eccPerBlock, blocks] for ECC M
  const QR_M = {
    1: [26, 10, 1],
    2: [44, 16, 1],
    3: [70, 26, 1],
    4: [100, 18, 2],
    5: [134, 24, 2],
    6: [172, 16, 4],
    7: [196, 18, 4],
    8: [242, 22, 4],
    9: [292, 22, 5],
    10: [346, 26, 5],
  };

  function qrDataCapacity(ver) {
    const [total, ecc, blocks] = QR_M[ver];
    return total - ecc * blocks;
  }

  function qrByteCapacity(ver) {
    const dataCw = qrDataCapacity(ver);
    const countBits = ver >= 10 ? 16 : 8;
    const bits = 4 + countBits + 4; // mode + count + terminator room
    return Math.floor((dataCw * 8 - bits) / 8);
  }

  function chooseQrVersion(nbytes) {
    for (let v = 1; v <= 10; v++) if (nbytes <= qrByteCapacity(v)) return v;
    return 10;
  }

  function bitsToBytes(bits) {
    while (bits.length % 8) bits.push(0);
    const out = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      out.push(b);
    }
    return out;
  }

  function encodeQrData(text, ver) {
    const bytes = [];
    const s = String(text == null ? '' : text);
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 128) bytes.push(c);
      else {
        const enc = unescape(encodeURIComponent(s[i]));
        for (let k = 0; k < enc.length; k++) bytes.push(enc.charCodeAt(k));
      }
    }
    const cap = qrByteCapacity(ver);
    const payload = bytes.slice(0, cap);
    const bits = [];
    const push = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1); };
    push(0b0100, 4);
    push(payload.length, ver >= 10 ? 16 : 8);
    for (const b of payload) push(b, 8);
    const dataCw = qrDataCapacity(ver);
    const maxBits = dataCw * 8;
    const term = Math.min(4, maxBits - bits.length);
    for (let i = 0; i < term; i++) bits.push(0);
    while (bits.length % 8) bits.push(0);
    const data = bitsToBytes(bits);
    const pads = [0xec, 0x11];
    let pi = 0;
    while (data.length < dataCw) data.push(pads[pi++ % 2]);
    return data;
  }

  function interleaveQr(data, ver) {
    const [, eccLen, blocks] = QR_M[ver];
    const dataCw = qrDataCapacity(ver);
    const shortLen = Math.floor(dataCw / blocks);
    const longBlocks = dataCw % blocks;
    const shortBlocks = blocks - longBlocks;
    const dataBlocks = [];
    const eccBlocks = [];
    let offset = 0;
    for (let b = 0; b < blocks; b++) {
      const len = b < shortBlocks ? shortLen : shortLen + 1;
      const block = data.slice(offset, offset + len);
      offset += len;
      dataBlocks.push(block);
      eccBlocks.push(rsEncode(block, eccLen));
    }
    const out = [];
    const maxData = shortLen + (longBlocks ? 1 : 0);
    for (let i = 0; i < maxData; i++) {
      for (let b = 0; b < blocks; b++) if (i < dataBlocks[b].length) out.push(dataBlocks[b][i]);
    }
    for (let i = 0; i < eccLen; i++) {
      for (let b = 0; b < blocks; b++) out.push(eccBlocks[b][i]);
    }
    return out;
  }

  function qrSize(ver) { return 21 + 4 * (ver - 1); }

  function alignmentPositions(ver) {
    if (ver === 1) return [];
    const table = {
      2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
      6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
    };
    return table[ver] || [];
  }

  function makeMatrix(n) {
    const m = [];
    for (let y = 0; y < n; y++) m.push(new Array(n).fill(null));
    return m;
  }

  function setFinder(m, x, y) {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const xx = x + dx, yy = y + dy;
        if (yy < 0 || xx < 0 || yy >= m.length || xx >= m.length) continue;
        const on = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6 &&
          (dx === 0 || dx === 6 || dy === 0 || dy === 6 || (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
        m[yy][xx] = on ? 1 : 0;
      }
    }
  }

  function setAlignment(m, cx, cy) {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const on = Math.max(Math.abs(dx), Math.abs(dy)) !== 1;
        m[cy + dy][cx + dx] = on ? 1 : 0;
      }
    }
  }

  function reserveFormat(m) {
    const n = m.length;
    for (let i = 0; i < 9; i++) {
      if (m[8][i] == null) m[8][i] = 0;
      if (m[i][8] == null) m[i][8] = 0;
    }
    for (let i = 0; i < 8; i++) {
      if (m[8][n - 1 - i] == null) m[8][n - 1 - i] = 0;
      if (m[n - 1 - i][8] == null) m[n - 1 - i][8] = 0;
    }
    m[n - 8][8] = 1;
  }

  function placeFunctionPatterns(ver) {
    const n = qrSize(ver);
    const m = makeMatrix(n);
    setFinder(m, 0, 0);
    setFinder(m, n - 7, 0);
    setFinder(m, 0, n - 7);
    for (let i = 8; i < n - 8; i++) {
      m[6][i] = i % 2 === 0 ? 1 : 0;
      m[i][6] = i % 2 === 0 ? 1 : 0;
    }
    const aligns = alignmentPositions(ver);
    for (const y of aligns) {
      for (const x of aligns) {
        if ((x === 6 && y === 6) || (x === 6 && y === n - 7) || (x === n - 7 && y === 6)) continue;
        setAlignment(m, x, y);
      }
    }
    if (ver >= 7) {
      // version info reserved later; keep cells occupied
      for (let i = 0; i < 6; i++) {
        for (let j = 0; j < 3; j++) {
          m[i][n - 11 + j] = 0;
          m[n - 11 + j][i] = 0;
        }
      }
    }
    reserveFormat(m);
    return m;
  }

  function maskBit(mask, x, y) {
    switch (mask) {
      case 0: return (x + y) % 2 === 0;
      case 1: return y % 2 === 0;
      case 2: return x % 3 === 0;
      case 3: return (x + y) % 3 === 0;
      case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
      case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
      case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
      default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
    }
  }

  function placeData(m, codewords, mask) {
    const n = m.length;
    const bits = [];
    for (const cw of codewords) for (let i = 7; i >= 0; i--) bits.push((cw >> i) & 1);
    let bi = 0;
    let upward = true;
    for (let x = n - 1; x > 0; x -= 2) {
      if (x === 6) x--;
      for (let i = 0; i < n; i++) {
        const y = upward ? (n - 1 - i) : i;
        for (let dx = 0; dx < 2; dx++) {
          const xx = x - dx;
          if (m[y][xx] != null) continue;
          let bit = bi < bits.length ? bits[bi++] : 0;
          if (maskBit(mask, xx, y)) bit ^= 1;
          m[y][xx] = bit;
        }
      }
      upward = !upward;
    }
  }

  function bchFormat(data) {
    let d = data << 10;
    const gen = 0b10100110111;
    for (let i = 14; i >= 10; i--) {
      if ((d >> i) & 1) d ^= gen << (i - 10);
    }
    return ((data << 10) | d) ^ 0b101010000010010;
  }

  function placeFormat(m, mask) {
    const bits = bchFormat((0b00 << 3) | mask); // ECC M = 00
    const n = m.length;
    const get = (i) => (bits >> (14 - i)) & 1;
    for (let i = 0; i <= 5; i++) m[8][i] = get(i);
    m[8][7] = get(6);
    m[8][8] = get(7);
    m[7][8] = get(8);
    for (let i = 9; i <= 14; i++) m[14 - i][8] = get(i);
    for (let i = 0; i <= 7; i++) m[n - 1 - i][8] = get(i);
    for (let i = 7; i <= 14; i++) m[8][n - 15 + i] = get(i);
    m[n - 8][8] = 1;
  }

  function bchVersion(ver) {
    let d = ver << 12;
    const gen = 0b1111100100101;
    for (let i = 17; i >= 12; i--) {
      if ((d >> i) & 1) d ^= gen << (i - 12);
    }
    return (ver << 12) | d;
  }

  function placeVersion(m, ver) {
    if (ver < 7) return;
    const bits = bchVersion(ver);
    const n = m.length;
    for (let i = 0; i < 18; i++) {
      const bit = (bits >> i) & 1;
      const a = Math.floor(i / 3);
      const b = i % 3;
      m[a][n - 11 + b] = bit;
      m[n - 11 + b][a] = bit;
    }
  }

  function penalty(m) {
    const n = m.length;
    let p = 0;
    const runScore = (run) => (run >= 5 ? 3 + (run - 5) : 0);
    for (let y = 0; y < n; y++) {
      let run = 1;
      for (let x = 1; x < n; x++) {
        if (m[y][x] === m[y][x - 1]) run++;
        else { p += runScore(run); run = 1; }
      }
      p += runScore(run);
    }
    for (let x = 0; x < n; x++) {
      let run = 1;
      for (let y = 1; y < n; y++) {
        if (m[y][x] === m[y - 1][x]) run++;
        else { p += runScore(run); run = 1; }
      }
      p += runScore(run);
    }
    for (let y = 0; y < n - 1; y++) {
      for (let x = 0; x < n - 1; x++) {
        const v = m[y][x];
        if (v === m[y][x + 1] && v === m[y + 1][x] && v === m[y + 1][x + 1]) p += 3;
      }
    }
    const finder = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    const match = (arr, i, pat) => {
      for (let k = 0; k < pat.length; k++) if (arr[i + k] !== pat[k]) return false;
      return true;
    };
    for (let y = 0; y < n; y++) {
      for (let x = 0; x <= n - 11; x++) {
        if (match(m[y], x, finder) || match(m[y], x, finder.slice().reverse())) p += 40;
      }
    }
    for (let x = 0; x < n; x++) {
      const col = [];
      for (let y = 0; y < n; y++) col.push(m[y][x]);
      for (let y = 0; y <= n - 11; y++) {
        if (match(col, y, finder) || match(col, y, finder.slice().reverse())) p += 40;
      }
    }
    let dark = 0;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (m[y][x]) dark++;
    const pct = (dark * 100) / (n * n);
    p += Math.floor(Math.abs(pct - 50) / 5) * 10;
    return p;
  }

  function encodeQr(text) {
    const raw = String(text == null ? '' : text);
    let nbytes = 0;
    for (let i = 0; i < raw.length; i++) nbytes += raw.charCodeAt(i) < 128 ? 1 : unescape(encodeURIComponent(raw[i])).length;
    const ver = chooseQrVersion(Math.max(1, nbytes));
    const data = encodeQrData(raw, ver);
    const codewords = interleaveQr(data, ver);
    let best = null, bestScore = Infinity, bestMask = 0;
    for (let mask = 0; mask < 8; mask++) {
      const m = placeFunctionPatterns(ver);
      placeData(m, codewords, mask);
      placeFormat(m, mask);
      placeVersion(m, ver);
      const score = penalty(m);
      if (score < bestScore) { bestScore = score; best = m; bestMask = mask; }
    }
    return { version: ver, size: best.length, modules: best, mask: bestMask, text: raw };
  }

  function qrIsDark(qr, x, y) {
    return !!(qr && qr.modules && qr.modules[y] && qr.modules[y][x]);
  }

  // -------------------------------------------------------------------------
  // PDF / SVG drawing surface
  // -------------------------------------------------------------------------
  function hexToRgb01(hex) {
    const h = String(hex || '#111827').replace('#', '').trim();
    let r = 17, g = 24, b = 39;
    if (h.length === 3) {
      r = parseInt(h[0] + h[0], 16); g = parseInt(h[1] + h[1], 16); b = parseInt(h[2] + h[2], 16);
    } else if (h.length >= 6) {
      r = parseInt(h.slice(0, 2), 16); g = parseInt(h.slice(2, 4), 16); b = parseInt(h.slice(4, 6), 16);
    }
    if (Number.isNaN(r)) r = 17; if (Number.isNaN(g)) g = 24; if (Number.isNaN(b)) b = 39;
    return [r / 255, g / 255, b / 255];
  }

  function pdfSanitize(str) {
    return String(str == null ? '' : str)
      .replace(/\u00d7/g, 'x')
      .replace(/\u2014|\u2013/g, '-')
      .replace(/\u2026/g, '...')
      .replace(/[^\x20-\x7e]/g, ' ');
  }

  function pdfEsc(str) {
    return pdfSanitize(str).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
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

  function xmlEsc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  class PdfPage {
    constructor(pageWmm, pageHmm) {
      this.pageWmm = pageWmm;
      this.pageHmm = pageHmm;
      this.wPt = pageWmm * MM_TO_PT;
      this.hPt = pageHmm * MM_TO_PT;
      this.ops = ['1 J 1 j'];
    }
    _x(x) { return fmtNum(x * MM_TO_PT); }
    _y(y) { return fmtNum((this.pageHmm - y) * MM_TO_PT); }
    _stroke(color, widthMm) {
      const [r, g, b] = hexToRgb01(color);
      this.ops.push(`${fmtNum(r)} ${fmtNum(g)} ${fmtNum(b)} RG ${fmtNum((widthMm || 0.25) * MM_TO_PT)} w [] 0 d`);
    }
    _fill(color) {
      const [r, g, b] = hexToRgb01(color);
      this.ops.push(`${fmtNum(r)} ${fmtNum(g)} ${fmtNum(b)} rg`);
    }
    rect(x, y, w, h, opts = {}) {
      const xPt = x * MM_TO_PT;
      const yPt = (this.pageHmm - (y + h)) * MM_TO_PT;
      if (opts.fill) this._fill(opts.fill);
      if (opts.stroke) this._stroke(opts.stroke, opts.strokeWidth || 0.25);
      const op = opts.fill && opts.stroke ? 'B' : (opts.fill ? 'f' : 'S');
      this.ops.push(`${fmtNum(xPt)} ${fmtNum(yPt)} ${fmtNum(w * MM_TO_PT)} ${fmtNum(h * MM_TO_PT)} re ${op}`);
    }
    line(x1, y1, x2, y2, opts = {}) {
      this._stroke(opts.stroke || '#111827', opts.strokeWidth || 0.25);
      this.ops.push(`${this._x(x1)} ${this._y(y1)} m ${this._x(x2)} ${this._y(y2)} l S`);
    }
    polygon(pts, opts = {}) {
      if (!pts || pts.length < 3) return;
      if (opts.fill) this._fill(opts.fill);
      if (opts.stroke) this._stroke(opts.stroke, opts.strokeWidth || 0.2);
      let cmd = `${this._x(pts[0][0])} ${this._y(pts[0][1])} m`;
      for (let i = 1; i < pts.length; i++) cmd += ` ${this._x(pts[i][0])} ${this._y(pts[i][1])} l`;
      const op = opts.fill && opts.stroke ? 'b' : (opts.fill ? 'f' : 's');
      this.ops.push(`${cmd} h ${op}`);
    }
    text(str, x, y, opts = {}) {
      const s = String(str == null ? '' : str);
      if (!s) return;
      const sizePt = opts.sizePt || 8;
      const bold = !!opts.bold;
      const font = bold ? '/F2' : '/F1';
      this._fill(opts.color || '#111827');
      let xPt = x * MM_TO_PT;
      const yPt = (this.pageHmm - y) * MM_TO_PT;
      const wPt = estTextWidthPt(s, sizePt, bold);
      if (opts.align === 'center') xPt -= wPt / 2;
      else if (opts.align === 'right') xPt -= wPt;
      this.ops.push(`BT ${font} ${fmtNum(sizePt)} Tf 1 0 0 1 ${fmtNum(xPt)} ${fmtNum(yPt)} Tm (${pdfEsc(s)}) Tj ET`);
    }
  }

  class SvgPage {
    constructor(pageWmm, pageHmm) {
      this.pageWmm = pageWmm;
      this.pageHmm = pageHmm;
      this.parts = [];
    }
    rect(x, y, w, h, opts = {}) {
      const fill = opts.fill || 'none';
      const stroke = opts.stroke || 'none';
      const sw = opts.stroke ? (opts.strokeWidth || 0.25) : 0;
      this.parts.push(`<rect x="${fmtNum(x)}" y="${fmtNum(y)}" width="${fmtNum(w)}" height="${fmtNum(h)}" fill="${fill}" stroke="${stroke}" stroke-width="${fmtNum(sw)}"/>`);
    }
    line(x1, y1, x2, y2, opts = {}) {
      this.parts.push(`<line x1="${fmtNum(x1)}" y1="${fmtNum(y1)}" x2="${fmtNum(x2)}" y2="${fmtNum(y2)}" stroke="${opts.stroke || '#111827'}" stroke-width="${fmtNum(opts.strokeWidth || 0.25)}" stroke-linecap="round"/>`);
    }
    polygon(pts, opts = {}) {
      const p = pts.map(pt => fmtNum(pt[0]) + ',' + fmtNum(pt[1])).join(' ');
      this.parts.push(`<polygon points="${p}" fill="${opts.fill || 'none'}" stroke="${opts.stroke || 'none'}" stroke-width="${fmtNum(opts.strokeWidth || 0.2)}"/>`);
    }
    text(str, x, y, opts = {}) {
      const s = String(str == null ? '' : str);
      if (!s) return;
      const sizeMm = (opts.sizePt || 8) * 25.4 / 72;
      const anchor = opts.align === 'center' ? 'middle' : (opts.align === 'right' ? 'end' : 'start');
      const weight = opts.bold ? '700' : '400';
      this.parts.push(`<text x="${fmtNum(x)}" y="${fmtNum(y)}" font-family="Helvetica, Arial, sans-serif" font-size="${fmtNum(sizeMm)}" font-weight="${weight}" fill="${opts.color || '#111827'}" text-anchor="${anchor}">${xmlEsc(s)}</text>`);
    }
    toSvg() {
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${fmtNum(this.pageWmm)} ${fmtNum(this.pageHmm)}" width="${fmtNum(this.pageWmm)}" height="${fmtNum(this.pageHmm)}">${this.parts.join('')}</svg>`;
    }
  }

  function buildMultiPagePdf(pages) {
    const enc = new TextEncoder();
    const objs = [];
    objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
    objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
    objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>';
    let next = 5;
    const kids = [];
    const streams = {};
    for (const page of pages) {
      const pid = next++, cid = next++;
      kids.push(pid + ' 0 R');
      objs[pid] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + fmtNum(page.wPt) + ' ' + fmtNum(page.hPt) + '] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ' + cid + ' 0 R >>';
      streams[cid] = enc.encode(page.ops.join('\n') + '\n');
    }
    objs[2] = '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + pages.length + ' >>';
    const chunks = [];
    let offset = 0;
    const pushStr = (s) => { const b = enc.encode(s); chunks.push(b); offset += b.length; };
    pushStr('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
    const total = next - 1;
    const offsets = [0];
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

  // -------------------------------------------------------------------------
  // Label drawing
  // -------------------------------------------------------------------------
  function fitText(ctxMeasure, str, sizePt, bold, maxMm) {
    let s = String(str == null ? '' : str);
    const width = (t, sz) => estTextWidthPt(t, sz, bold) * 25.4 / 72;
    if (width(s, sizePt) <= maxMm) return { text: s, sizePt };
    let sz = sizePt;
    while (sz > 4.5 && width(s, sz) > maxMm) sz -= 0.4;
    if (width(s, sz) <= maxMm) return { text: s, sizePt: sz };
    while (s.length > 1 && width(s + '...', sz) > maxMm) s = s.slice(0, -1);
    return { text: s + '...', sizePt: sz };
  }

  function drawQr(ctx, qr, x, y, size) {
    if (!qr) return;
    const n = qr.size;
    const quiet = 1;
    const cell = size / (n + quiet * 2);
    ctx.rect(x, y, size, size, { fill: '#ffffff' });
    for (let row = 0; row < n; row++) {
      for (let col = 0; col < n; col++) {
        if (!qr.modules[row][col]) continue;
        ctx.rect(x + (col + quiet) * cell, y + (row + quiet) * cell, cell + 0.02, cell + 0.02, { fill: '#0f172a' });
      }
    }
  }

  function drawGrainArrow(ctx, kind, x, y, w, h) {
    const cx = x + w / 2, cy = y + h / 2;
    ctx.rect(x, y, w, h, { fill: '#f8fafc', stroke: '#94a3b8', strokeWidth: 0.18 });
    if (kind === 'length') {
      ctx.line(x + 1.2, cy, x + w - 1.6, cy, { stroke: '#0f172a', strokeWidth: 0.35 });
      ctx.polygon([[x + w - 1.2, cy], [x + w - 2.6, cy - 0.9], [x + w - 2.6, cy + 0.9]], { fill: '#0f172a' });
      ctx.polygon([[x + 1.0, cy], [x + 2.4, cy - 0.9], [x + 2.4, cy + 0.9]], { fill: '#0f172a' });
    } else if (kind === 'width') {
      ctx.line(cx, y + 1.2, cx, y + h - 1.6, { stroke: '#0f172a', strokeWidth: 0.35 });
      ctx.polygon([[cx, y + 1.0], [cx - 0.9, y + 2.4], [cx + 0.9, y + 2.4]], { fill: '#0f172a' });
      ctx.polygon([[cx, y + h - 1.0], [cx - 0.9, y + h - 2.4], [cx + 0.9, y + h - 2.4]], { fill: '#0f172a' });
    } else {
      ctx.polygon(circlePts(cx, cy, Math.min(w, h) * 0.28), { fill: 'none', stroke: '#0f172a', strokeWidth: 0.3 });
      ctx.polygon(circlePts(cx, cy, Math.min(w, h) * 0.08), { fill: '#0f172a' });
    }
  }

  function circlePts(cx, cy, r, n = 20) {
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    return pts;
  }

  function drawOneLabel(ctx, label, x, y, w, h, layoutId) {
    const compact = layoutId === 'avery5160' || h < 30;
    const pad = compact ? 1.3 : 3.2;
    ctx.rect(x, y, w, h, { fill: '#ffffff', stroke: '#0f172a', strokeWidth: compact ? 0.22 : 0.4 });

    const balloonR = compact ? 3.1 : 7.2;
    const bx = x + pad + balloonR;
    const by = y + pad + balloonR;
    ctx.polygon(circlePts(bx, by, balloonR), { fill: '#ffffff', stroke: '#0f172a', strokeWidth: compact ? 0.28 : 0.45 });
    const bFit = fitText(null, String(label.balloon), compact ? 7.6 : 16, true, balloonR * 1.6);
    ctx.text(bFit.text, bx, by + (compact ? 1.1 : 2.2), { sizePt: bFit.sizePt, bold: true, align: 'center', color: '#0f172a' });

    const qrSize = label.includeQr ? (compact ? 13.6 : Math.min(28, h * 0.42)) : 0;
    const qrX = x + w - pad - qrSize;
    const qrY = compact ? y + (h - qrSize) / 2 : y + pad;
    if (label.includeQr && label.qrPayload) {
      const qr = encodeQr(label.qrPayload);
      drawQr(ctx, qr, qrX, qrY, qrSize);
    }

    const textLeft = bx + balloonR + (compact ? 1.3 : 3);
    const textRight = label.includeQr ? qrX - 1.2 : x + w - pad;
    const textW = Math.max(8, textRight - textLeft);

    const nameFit = fitText(null, label.name, compact ? 7.2 : 14, true, textW);
    ctx.text(nameFit.text, textLeft, y + pad + (compact ? 3.1 : 7.2), { sizePt: nameFit.sizePt, bold: true, color: '#0f172a' });

    const dimFit = fitText(null, 'L x W x T  ' + label.lwtText, compact ? 5.8 : 11, false, textW);
    ctx.text(dimFit.text, textLeft, y + pad + (compact ? 6.3 : 13.2), { sizePt: dimFit.sizePt, color: '#1e293b' });

    const matFit = fitText(null, (compact ? '' : 'Material: ') + label.material, compact ? 5.5 : 10, false, textW);
    ctx.text(matFit.text, textLeft, y + pad + (compact ? 9.2 : 18.4), { sizePt: matFit.sizePt, color: '#334155' });

    const edgeFit = fitText(null, 'Edges: ' + label.edgeBanding, compact ? 5.4 : 10, false, compact ? textW : w - pad * 2);
    ctx.text(edgeFit.text, compact ? textLeft : x + pad, compact ? (y + pad + 12.1) : (y + pad + 26), { sizePt: edgeFit.sizePt, color: '#334155' });

    const arrowW = compact ? 13.5 : 28;
    const arrowH = compact ? 4.6 : 10;
    const arrowX = x + pad;
    const arrowY = y + h - pad - arrowH;
    drawGrainArrow(ctx, label.grainKind, arrowX, arrowY, arrowW, arrowH);

    const projFit = fitText(null, label.projectName, compact ? 5.1 : 9, false, Math.max(8, textRight - (arrowX + arrowW + 1.4)));
    ctx.text(projFit.text, arrowX + arrowW + 1.4, arrowY + arrowH - (compact ? 1.15 : 2.6), { sizePt: projFit.sizePt, color: '#475569' });

    if (!compact) {
      ctx.text(label.grainLabel, x + pad, y + h - pad - 1.2, { sizePt: 8, color: '#64748b' });
      if (label.subpart) {
        const subFit = fitText(null, 'Subpart: ' + label.subpart, 9, false, w - pad * 2);
        ctx.text(subFit.text, x + pad, y + pad + 32, { sizePt: 9, color: '#334155' });
      }
      ctx.text('Part ' + label.balloon, x + w - pad, y + h - pad - 1.2, { sizePt: 8, align: 'right', color: '#64748b' });
    }
  }

  function layoutOf(id) {
    return LAYOUTS[id] || LAYOUTS.avery5160;
  }

  function paginateLabels(labels, layoutId) {
    const layout = layoutOf(layoutId);
    const pages = [];
    const list = labels || [];
    if (!list.length) {
      pages.push([]);
      return pages;
    }
    for (let i = 0; i < list.length; i += layout.perPage) pages.push(list.slice(i, i + layout.perPage));
    return pages;
  }

  function renderPage(ctx, pageLabels, layoutId) {
    const layout = layoutOf(layoutId);
    ctx.rect(0, 0, layout.pageW, layout.pageH, { fill: '#ffffff' });
    pageLabels.forEach((label, i) => {
      const col = i % layout.cols;
      const row = Math.floor(i / layout.cols);
      const x = layout.originX + col * layout.pitchX;
      const y = layout.originY + row * layout.pitchY;
      drawOneLabel(ctx, label, x, y, layout.labelW, layout.labelH, layout.id);
    });
  }

  function renderPdf(labels, layoutId) {
    const layout = layoutOf(layoutId);
    const groups = paginateLabels(labels, layout.id);
    const pages = groups.map((group) => {
      const page = new PdfPage(layout.pageW, layout.pageH);
      renderPage(page, group, layout.id);
      return page;
    });
    return buildMultiPagePdf(pages);
  }

  function renderSvgPages(labels, layoutId) {
    const layout = layoutOf(layoutId);
    return paginateLabels(labels, layout.id).map((group) => {
      const page = new SvgPage(layout.pageW, layout.pageH);
      renderPage(page, group, layout.id);
      return page.toSvg();
    });
  }

  function pdfPageCount(bytes) {
    const s = typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes);
    const m = s.match(/\/Count\s+(\d+)/);
    return m ? parseInt(m[1], 10) : 0;
  }

  function pdfMediaBoxes(bytes) {
    const s = typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes);
    const boxes = [];
    const re = /\/MediaBox\s*\[\s*0\s+0\s+([0-9.]+)\s+([0-9.]+)\s*\]/g;
    let m;
    while ((m = re.exec(s))) boxes.push({ wPt: parseFloat(m[1]), hPt: parseFloat(m[2]) });
    return boxes;
  }

  // -------------------------------------------------------------------------
  // Collect live ChipCAD cut list + balloons
  // -------------------------------------------------------------------------
  function liveProjectName(st) {
    const cands = [];
    try { cands.push(st && st.project_name, st && st.name); } catch (_) {}
    try { cands.push(String(document.title || '').replace(/\s+[—-]\s+ChipCAD.*$/i, '')); } catch (_) {}
    for (const c of cands) {
      const n = String(c || '').trim();
      if (n && !/^untitled(\s+\d+)?(\s+project)?$/i.test(n)) return n.replace(/\.chipcad\.json$/i, '');
    }
    return 'Untitled Project';
  }

  function collectLiveInput(opts) {
    opts = opts || {};
    const api = root.ChipCAD;
    const sheets = root.ChipCADSheets;
    const st = api && api.getState ? api.getState() : null;
    const units = (opts.units || (api && api.getUnits && api.getUnits()) || 'mm') === 'in' ? 'in' : 'mm';
    let model = null;
    try { model = sheets && sheets.gatherModelData ? sheets.gatherModelData('all') : null; } catch (_) { model = null; }
    const cutList = (model && model.cutList) ? model.cutList.slice() : [];
    if (!cutList.length && st && Array.isArray(st.parts)) {
      for (const p of st.parts) {
        if (!p || p.visible === false || p.is_reference) continue;
        const bb0 = p.bbox_min || [0, 0, 0];
        const bb1 = p.bbox_max || [0, 0, 0];
        cutList.push({
          id: p.id, name: p.name || 'Part', material: p.material || '',
          w: Math.max(0, bb1[0] - bb0[0]), d: Math.max(0, bb1[1] - bb0[1]), h: Math.max(0, bb1[2] - bb0[2]),
        });
      }
    }
    let packet = null;
    try {
      if (sheets && sheets.makePacket && model) {
        packet = sheets.makePacket(model, { scope: 'all', paper: 'letter', orientation: 'landscape', units, explodedView: true });
      }
    } catch (_) { packet = null; }
    const extrasById = {};
    const sceneMeta = (st && st.scene_meta) || {};
    const liveParts = (st && st.parts) || [];
    for (const p of liveParts) {
      extrasById[String(p.id)] = {
        part: p,
        grain: p.grain_direction || (sceneMeta.grainDirections && sceneMeta.grainDirections[p.id]) || 'auto',
        edgeBanding: p.edge_banding || p.edgeBanding || (sceneMeta.edgeBanding && sceneMeta.edgeBanding[p.id]) || null,
        material: p.material || '',
        color: p.color || '',
        subpart: p.subpart || '',
      };
    }
    const selectedIds = [];
    try {
      const multi = api && api.getMultiSelectedPartIds ? api.getMultiSelectedPartIds() : [];
      if (multi && multi.length) selectedIds.push(...multi);
      else if (api && api.getSelectedPartId && api.getSelectedPartId()) selectedIds.push(api.getSelectedPartId());
    } catch (_) {}
    return {
      cutList,
      packet,
      balloons: mergeBalloonIds(cutList, packet),
      extrasById,
      sceneMeta,
      projectName: (model && model.projectName) || liveProjectName(st),
      units,
      selectedIds,
      selectedId: selectedIds[0] || null,
    };
  }

  // -------------------------------------------------------------------------
  // UI
  // -------------------------------------------------------------------------
  let modalEl = null;

  function closeModal() {
    if (modalEl) { modalEl.remove(); modalEl = null; }
  }

  function downloadBytes(bytes, filename) {
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 400);
  }

  function safeFilename(name) {
    return String(name || 'chipcad-part-labels').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'chipcad-part-labels';
  }

  function injectStyles() {
    if (document.getElementById('cc-lbl-styles')) return;
    const st = document.createElement('style');
    st.id = 'cc-lbl-styles';
    st.textContent = [
      '.cc-lbl-backdrop{position:fixed;inset:0;z-index:270;background:rgba(15,23,42,.62);display:flex;align-items:center;justify-content:center;padding:16px}',
      '.cc-lbl-modal{width:min(1180px,96vw);height:min(840px,92vh);background:var(--panel,#fff);color:var(--text,#0f172a);border:1px solid var(--border,#cbd5e1);border-radius:12px;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 20px 55px rgba(0,0,0,.35)}',
      '.cc-lbl-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;border-bottom:1px solid var(--border,#cbd5e1);background:var(--surface,#f8fafc)}',
      '.cc-lbl-title{font-size:14px;font-weight:700}',
      '.cc-lbl-body{flex:1;display:flex;min-height:0}',
      '.cc-lbl-side{width:280px;flex:0 0 280px;padding:12px 14px;overflow:auto;border-right:1px solid var(--border,#cbd5e1);background:var(--surface,#f8fafc);display:flex;flex-direction:column;gap:8px}',
      '.cc-lbl-sec{font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--muted,#64748b);margin-top:4px}',
      '.cc-lbl-field{display:flex;flex-direction:column;gap:3px;font-size:11.5px;color:var(--muted,#64748b)}',
      '.cc-lbl-field select,.cc-lbl-field input[type=text]{padding:5px 7px;font-size:12px;border-radius:6px;border:1px solid var(--border,#cbd5e1);background:var(--bg,#fff);color:var(--text,#0f172a)}',
      '.cc-lbl-chk{display:flex;align-items:center;gap:7px;font-size:12px;color:var(--text,#0f172a);cursor:pointer}',
      '.cc-lbl-parts{display:flex;flex-direction:column;gap:3px;max-height:240px;overflow:auto;border:1px solid var(--border,#cbd5e1);border-radius:6px;padding:6px;background:var(--bg,#fff)}',
      '.cc-lbl-part{display:flex;align-items:center;gap:6px;font-size:12px}',
      '.cc-lbl-stage{flex:1;min-width:0;overflow:auto;padding:16px;background:#cbd5e1;display:flex;flex-direction:column;align-items:center;gap:10px}',
      'html:is([data-theme="dark"],[data-theme="slate-blue"]) .cc-lbl-stage{background:#0f172a}',
      '.cc-lbl-paper{width:min(760px,100%);max-height:calc(100% - 8px);background:#fff;box-shadow:0 10px 30px rgba(15,23,42,.28);border-radius:3px;overflow:auto}',
      '.cc-lbl-paper svg{display:block;width:100%;height:auto}',
      '.cc-lbl-nav{display:flex;gap:8px;align-items:center;color:#0f172a}',
      '.cc-lbl-empty{padding:24px;color:#475569}',
    ].join('\n');
    document.head.appendChild(st);
  }

  function openLabelsModal() {
    closeModal();
    injectStyles();
    const live = collectLiveInput();
    if (!live.cutList.length) {
      root.ChipCAD && root.ChipCAD.showToast && root.ChipCAD.showToast('Add or show at least one 3D part before printing part labels.', true);
      return;
    }

    const state = {
      layout: 'avery5160',
      includeQr: true,
      onlySelected: live.selectedIds.length > 0,
      units: live.units,
      page: 0,
      checked: new Set(live.cutList.map(p => String(p.id))),
    };
    if (state.onlySelected) {
      state.checked = new Set(live.selectedIds.map(String));
    }

    const back = document.createElement('div');
    back.className = 'cc-lbl-backdrop';
    back.id = 'cc-lbl-backdrop';
    back.innerHTML = `
      <div class="cc-lbl-modal" role="dialog" aria-modal="true" aria-label="Printable Part Labels">
        <div class="cc-lbl-head">
          <div class="cc-lbl-title">Part Labels</div>
          <div style="display:flex;gap:6px;align-items:center">
            <button type="button" id="cc-lbl-print" class="tb-btn chip-btn">Print</button>
            <button type="button" id="cc-lbl-pdf" class="tb-btn chip-btn sp-primary">Download PDF</button>
            <button type="button" id="cc-lbl-close" class="cc-modal-x" title="Close (Esc)">✕</button>
          </div>
        </div>
        <div class="cc-lbl-body">
          <aside class="cc-lbl-side">
            <div class="cc-lbl-sec">Layout</div>
            <label class="cc-lbl-field"><span>Printer / sheet</span>
              <select id="cc-lbl-layout">
                <option value="avery5160">Avery 5160 / 30-up Letter</option>
                <option value="4x6">Single label 4 × 6 in</option>
                <option value="2x4">Single label 2 × 4 in</option>
              </select>
            </label>
            <label class="cc-lbl-field"><span>Units</span>
              <select id="cc-lbl-units">
                <option value="in">Inches (fractions)</option>
                <option value="mm">Millimeters (mm)</option>
              </select>
            </label>
            <label class="cc-lbl-chk"><input type="checkbox" id="cc-lbl-qr" checked /> QR code with Part ID</label>
            <label class="cc-lbl-chk"><input type="checkbox" id="cc-lbl-selected" /> Print only selected parts</label>
            <div class="cc-lbl-sec">Parts</div>
            <div style="display:flex;gap:6px">
              <button type="button" id="cc-lbl-all" class="tb-btn chip-btn">All</button>
              <button type="button" id="cc-lbl-none" class="tb-btn chip-btn">None</button>
            </div>
            <div id="cc-lbl-parts" class="cc-lbl-parts"></div>
            <div class="cc-lbl-sec">Project</div>
            <label class="cc-lbl-field"><span>Project name</span>
              <input type="text" id="cc-lbl-proj" />
            </label>
          </aside>
          <div class="cc-lbl-stage">
            <div class="cc-lbl-nav">
              <button type="button" id="cc-lbl-prev" class="tb-btn chip-btn">Prev</button>
              <span id="cc-lbl-page">Page 1</span>
              <button type="button" id="cc-lbl-next" class="tb-btn chip-btn">Next</button>
            </div>
            <div id="cc-lbl-preview" class="cc-lbl-paper"></div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(back);
    modalEl = back;

    const $id = (id) => back.querySelector('#' + id);
    $id('cc-lbl-units').value = state.units;
    $id('cc-lbl-proj').value = live.projectName;
    $id('cc-lbl-selected').checked = state.onlySelected;

    function currentLabels() {
      const onlySelected = $id('cc-lbl-selected').checked;
      const checked = [...state.checked];
      const input = collectLiveInput({ units: $id('cc-lbl-units').value });
      input.includeQr = $id('cc-lbl-qr').checked;
      input.projectName = $id('cc-lbl-proj').value || input.projectName;
      input.units = $id('cc-lbl-units').value;
      input.onlySelected = true;
      input.selectedIds = onlySelected
        ? (input.selectedIds.length ? input.selectedIds.filter(id => state.checked.has(String(id))) : checked)
        : checked;
      if (!input.selectedIds.length) input.selectedIds = ['__none__'];
      return buildLabels(input);
    }

    function renderPartList() {
      const wrap = $id('cc-lbl-parts');
      const balloons = live.balloons;
      wrap.innerHTML = live.cutList.map((p) => {
        const id = String(p.id);
        const num = balloons.get(id) || '';
        const on = state.checked.has(id) ? ' checked' : '';
        return `<label class="cc-lbl-part"><input type="checkbox" data-part-id="${xmlEsc(id)}"${on} /> <b>${xmlEsc(num)}</b> ${xmlEsc(p.name || 'Part')}</label>`;
      }).join('');
      wrap.querySelectorAll('input[data-part-id]').forEach((el) => {
        el.onchange = () => {
          if (el.checked) state.checked.add(el.dataset.partId);
          else state.checked.delete(el.dataset.partId);
          refresh();
        };
      });
    }

    function refresh() {
      const labels = currentLabels();
      const layout = $id('cc-lbl-layout').value;
      const pages = renderSvgPages(labels, layout);
      if (state.page >= pages.length) state.page = Math.max(0, pages.length - 1);
      $id('cc-lbl-page').textContent = labels.length
        ? ('Page ' + (state.page + 1) + ' / ' + pages.length + '  ·  ' + labels.length + ' label' + (labels.length === 1 ? '' : 's'))
        : 'No parts selected';
      $id('cc-lbl-preview').innerHTML = labels.length ? pages[state.page] : '<div class="cc-lbl-empty">Select at least one part to preview labels.</div>';
    }

    renderPartList();
    refresh();

    $id('cc-lbl-layout').onchange = () => { state.page = 0; refresh(); };
    $id('cc-lbl-units').onchange = refresh;
    $id('cc-lbl-qr').onchange = refresh;
    $id('cc-lbl-selected').onchange = () => {
      if ($id('cc-lbl-selected').checked) {
        const ids = collectLiveInput().selectedIds;
        if (ids.length) {
          state.checked = new Set(ids.map(String));
          renderPartList();
        }
      }
      refresh();
    };
    $id('cc-lbl-proj').oninput = refresh;
    $id('cc-lbl-all').onclick = () => { state.checked = new Set(live.cutList.map(p => String(p.id))); renderPartList(); refresh(); };
    $id('cc-lbl-none').onclick = () => { state.checked = new Set(); renderPartList(); refresh(); };
    $id('cc-lbl-prev').onclick = () => { state.page = Math.max(0, state.page - 1); refresh(); };
    $id('cc-lbl-next').onclick = () => { state.page += 1; refresh(); };
    $id('cc-lbl-close').onclick = closeModal;
    back.addEventListener('pointerdown', (e) => { if (e.target === back) closeModal(); });
    $id('cc-lbl-pdf').onclick = () => {
      const labels = currentLabels();
      if (!labels.length) { root.ChipCAD && root.ChipCAD.showToast && root.ChipCAD.showToast('Select at least one part to print labels.', true); return; }
      const bytes = renderPdf(labels, $id('cc-lbl-layout').value);
      downloadBytes(bytes, safeFilename(($id('cc-lbl-proj').value || 'part-labels') + '-labels') + '.pdf');
    };
    $id('cc-lbl-print').onclick = () => {
      const labels = currentLabels();
      if (!labels.length) return;
      const pages = renderSvgPages(labels, $id('cc-lbl-layout').value);
      const w = window.open('', '_blank');
      if (!w) return;
      w.document.write('<!doctype html><title>Part Labels</title><style>@page{margin:0} body{margin:0} .p{page-break-after:always} svg{width:100%;height:auto;display:block}</style>');
      pages.forEach(svg => w.document.write('<div class="p">' + svg + '</div>'));
      w.document.close();
      w.focus();
      w.print();
    };

    const onKey = (e) => {
      if (e.key === 'Escape' && modalEl) {
        e.stopPropagation();
        closeModal();
        window.removeEventListener('keydown', onKey, true);
      }
    };
    window.addEventListener('keydown', onKey, true);

    root.ChipCADLabels._last = { currentLabels, refresh, state, renderPdf, renderSvgPages };
  }

  function bootUi() {
    if (typeof document === 'undefined') return;
    injectStyles();
    document.getElementById('btn-part-labels')?.addEventListener('click', (e) => {
      e.stopPropagation();
      openLabelsModal();
    });
  }

  const api = {
    LAYOUTS,
    formatDim,
    formatInchFraction,
    formatLwt,
    lwtFromBBox,
    resolveGrainAxis,
    grainArrowKind,
    normalizeEdgeBanding,
    balloonIdsFromCutList,
    balloonIdsFromPacket,
    mergeBalloonIds,
    buildLabels,
    filterSelected,
    encodeQr,
    qrIsDark,
    renderPdf,
    renderSvgPages,
    paginateLabels,
    pdfPageCount,
    pdfMediaBoxes,
    collectLiveInput,
    openLabelsModal,
    closeModal,
  };

  root.ChipCADLabels = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootUi);
    else bootUi();
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
