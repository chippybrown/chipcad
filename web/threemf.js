// ChipCAD v0.1.8 - 3MF (.3mf) import
// A .3mf is a ZIP (OPC) package whose 3D model XML lives at 3D/3dmodel.model
// (or wherever _rels/.rels points). Parsed fully in the browser: ZIP via the
// central directory + DecompressionStream('deflate-raw'), XML via a small
// tolerant tag scanner (handles namespace prefixes).
// Output: one triangle-soup mesh per build item / component, converted to
// millimetres, sent to /api/import/mesh as binary STL (same path as STL/OBJ).

const UNIT_TO_MM = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
};

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

// ---------------------------------------------------------------- ZIP ----
async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot unzip .3mf files. Please update Chrome, Brave, or Edge.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function normalizePath(pth) {
  let s = String(pth || '').replace(/\\/g, '/');
  try { s = decodeURIComponent(s); } catch (_) { /* keep */ }
  s = s.replace(/^\/+/, '');
  const parts = [];
  for (const seg of s.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop(); else parts.push(seg);
  }
  return parts.join('/');
}

export async function readZip(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  const minPos = Math.max(0, bytes.length - 22 - 65535);
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a valid .3mf file (ZIP end record not found).');
  let count = dv.getUint16(eocd + 10, true);
  let cdOff = dv.getUint32(eocd + 16, true);
  if ((count === 0xffff || cdOff === 0xffffffff) && eocd >= 20 && dv.getUint32(eocd - 20, true) === 0x07064b50) {
    const z64 = Number(dv.getBigUint64(eocd - 12, true));
    if (dv.getUint32(z64, true) === 0x06064b50) {
      count = Number(dv.getBigUint64(z64 + 32, true));
      cdOff = Number(dv.getBigUint64(z64 + 48, true));
    }
  }
  const entries = new Map();
  let p = cdOff;
  const dec = new TextDecoder('utf-8');
  for (let n = 0; n < count; n++) {
    if (p + 46 > bytes.length || dv.getUint32(p, true) !== 0x02014b50) break;
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    let csize = dv.getUint32(p + 20, true);
    let usize = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true);
    const xlen = dv.getUint16(p + 30, true);
    const clen = dv.getUint16(p + 32, true);
    let lho = dv.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nlen));
    if (csize === 0xffffffff || usize === 0xffffffff || lho === 0xffffffff) {
      let q = p + 46 + nlen;
      const qend = q + xlen;
      while (q + 4 <= qend) {
        const id = dv.getUint16(q, true), sz = dv.getUint16(q + 2, true);
        if (id === 0x0001) {
          let r = q + 4;
          if (usize === 0xffffffff) { usize = Number(dv.getBigUint64(r, true)); r += 8; }
          if (csize === 0xffffffff) { csize = Number(dv.getBigUint64(r, true)); r += 8; }
          if (lho === 0xffffffff) { lho = Number(dv.getBigUint64(r, true)); r += 8; }
          break;
        }
        q += 4 + sz;
      }
    }
    entries.set(normalizePath(name), { flags, method, csize, lho, name });
    p += 46 + nlen + xlen + clen;
  }
  const cache = new Map();
  async function get(path) {
    const key = normalizePath(path);
    if (cache.has(key)) return cache.get(key);
    let e = entries.get(key);
    if (!e) {
      for (const [k, v] of entries) if (k.toLowerCase() === key.toLowerCase()) { e = v; break; }
    }
    if (!e) return null;
    if (e.flags & 0x1) throw new Error('This .3mf file is encrypted/password-protected and cannot be imported.');
    const lh = e.lho;
    if (lh + 30 > bytes.length || dv.getUint32(lh, true) !== 0x04034b50) throw new Error('Corrupt .3mf (bad ZIP local header).');
    const nlen = dv.getUint16(lh + 26, true);
    const xlen = dv.getUint16(lh + 28, true);
    const start = lh + 30 + nlen + xlen;
    const raw = bytes.subarray(start, start + e.csize);
    let out;
    if (e.method === 0) out = raw;
    else if (e.method === 8) out = await inflateRaw(raw);
    else throw new Error('Unsupported ZIP compression method ' + e.method + ' in .3mf.');
    const text = dec.decode(out);
    cache.set(key, text);
    return text;
  }
  return { names: [...entries.keys()], get };
}

// ---------------------------------------------------------------- XML ----
function decodeEntities(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e] || m;
  });
}

function localName(n) {
  const i = n.indexOf(':');
  return (i >= 0 ? n.slice(i + 1) : n).toLowerCase();
}

function parseAttrs(s) {
  const attrs = {};
  const re = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(s))) {
    const raw = m[1];
    const val = decodeEntities(m[3] !== undefined ? m[3] : m[4]);
    attrs[raw.toLowerCase()] = val;
    const ln = localName(raw);
    if (!(ln in attrs)) attrs[ln] = val;
    if (raw.toLowerCase().endsWith(':path')) attrs['p:path'] = val;
  }
  return attrs;
}

function parseTransform(s) {
  if (!s) return IDENTITY.slice();
  const v = s.trim().split(/[\s,]+/).map(Number);
  if (v.length !== 12 || v.some((x) => !Number.isFinite(x))) return IDENTITY.slice();
  return v;
}

// Row-vector convention (3MF spec 3.3): [x y z 1] * M.
// compose(a, b) = apply a first, then b.
function compose(a, b) {
  const out = new Array(12);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 3; c++) {
      let sum = r === 3 ? b[9 + c] : 0;
      for (let k = 0; k < 3; k++) sum += a[r * 3 + k] * b[k * 3 + c];
      out[r * 3 + c] = sum;
    }
  }
  return out;
}

function applyT(t, x, y, z) {
  return [
    x * t[0] + y * t[3] + z * t[6] + t[9],
    x * t[1] + y * t[4] + z * t[7] + t[10],
    x * t[2] + y * t[5] + z * t[8] + t[11],
  ];
}

function det3(t) {
  return t[0] * (t[4] * t[8] - t[5] * t[7]) - t[1] * (t[3] * t[8] - t[5] * t[6]) + t[2] * (t[3] * t[7] - t[4] * t[6]);
}

function parseModelXml(xml) {
  const model = { unit: 'millimeter', objects: new Map(), build: [] };
  const tagRe = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<\/?\s*([^\s/>]+)([^>]*?)(\/?)\s*>/g;
  let curObj = null;
  let inVertices = false, inTriangles = false;
  let m;
  while ((m = tagRe.exec(xml))) {
    if (!m[1]) continue;
    const full = m[0];
    const closing = full[1] === '/';
    const selfClose = m[3] === '/';
    const tag = localName(m[1]);
    if (closing) {
      if (tag === 'object') curObj = null;
      else if (tag === 'vertices') inVertices = false;
      else if (tag === 'triangles') inTriangles = false;
      continue;
    }
    const a = parseAttrs(m[2] || '');
    switch (tag) {
      case 'model':
        if (a.unit) model.unit = a.unit.trim().toLowerCase();
        break;
      case 'object': {
        const id = a.id;
        curObj = { id, name: a.name || '', type: (a.type || 'model').toLowerCase(), verts: [], tris: [], comps: [] };
        if (id !== undefined) model.objects.set(String(id), curObj);
        if (selfClose) curObj = null;
        break;
      }
      case 'vertices': inVertices = !selfClose; break;
      case 'triangles': inTriangles = !selfClose; break;
      case 'vertex':
        if (curObj && inVertices) curObj.verts.push(+a.x || 0, +a.y || 0, +a.z || 0);
        break;
      case 'triangle':
        if (curObj && inTriangles) curObj.tris.push(parseInt(a.v1, 10), parseInt(a.v2, 10), parseInt(a.v3, 10));
        break;
      case 'component':
        if (curObj) curObj.comps.push({ objectid: String(a.objectid), transform: parseTransform(a.transform), path: a['p:path'] || null });
        break;
      case 'item':
        model.build.push({ objectid: String(a.objectid), transform: parseTransform(a.transform), path: a['p:path'] || null, partnumber: a.partnumber || '' });
        break;
      default: break;
    }
  }
  return model;
}

// ------------------------------------------------------------- 3MF ----
export async function parse3mf(buf) {
  const zip = await readZip(buf);
  let rootPath = null;
  const rels = await zip.get('_rels/.rels');
  if (rels) {
    const re = /<Relationship\b([^>]*)>/gi;
    let m;
    while ((m = re.exec(rels))) {
      const a = parseAttrs(m[1]);
      if (a.type && /3dmodel/i.test(a.type) && a.target) { rootPath = normalizePath(a.target); break; }
    }
  }
  if (!rootPath || !(await zip.get(rootPath))) {
    rootPath = zip.names.find((n) => n.toLowerCase() === '3d/3dmodel.model') || zip.names.find((n) => n.toLowerCase().endsWith('.model'));
  }
  if (!rootPath) throw new Error('No 3D model found inside the .3mf file.');
  const root = parseModelXml(await zip.get(rootPath));
  const unit = root.unit in UNIT_TO_MM ? root.unit : 'millimeter';
  const scale = UNIT_TO_MM[unit];

  const models = new Map();
  models.set(normalizePath(rootPath).toLowerCase(), root);
  async function modelAt(path) {
    const key = normalizePath(path || rootPath).toLowerCase();
    if (models.has(key)) return models.get(key);
    const real = zip.names.find((n) => n.toLowerCase() === key);
    const xml = real ? await zip.get(real) : null;
    if (xml == null) throw new Error('Missing sub-model "' + path + '" inside the .3mf file.');
    const mdl = parseModelXml(xml);
    models.set(key, mdl);
    return mdl;
  }

  async function collect(modelPath, objId, t, out, depth) {
    if (depth > 32) throw new Error('3MF components nested too deeply (possible circular reference).');
    const mdl = await modelAt(modelPath);
    const obj = mdl.objects.get(String(objId));
    if (!obj) throw new Error('3MF references missing object id ' + objId + '.');
    const flip = det3(t) < 0;
    const v = obj.verts, tr = obj.tris;
    for (let i = 0; i + 2 < tr.length; i += 3) {
      const idx = flip ? [tr[i], tr[i + 2], tr[i + 1]] : [tr[i], tr[i + 1], tr[i + 2]];
      const pts = [];
      let ok = true;
      for (const vi of idx) {
        if (!(vi >= 0) || vi * 3 + 2 >= v.length) { ok = false; break; }
        const q = applyT(t, v[vi * 3], v[vi * 3 + 1], v[vi * 3 + 2]);
        pts.push(q[0] * scale, q[1] * scale, q[2] * scale);
      }
      if (ok) out.push(...pts);
    }
    for (const c of obj.comps) {
      const childPath = c.path ? c.path : modelPath;
      await collect(childPath, c.objectid, compose(c.transform, t), out, depth + 1);
    }
    return obj;
  }

  const parts = [];
  const stemName = (o, fallback) => (o && o.name && o.name.trim()) || fallback;
  const push = (name, arr) => { if (arr.length) parts.push({ name, positions: Float32Array.from(arr), triangles: arr.length / 9 }); };

  if (root.build.length) {
    for (const item of root.build) {
      const mp = item.path ? item.path : rootPath;
      const mdl = await modelAt(mp);
      const obj = mdl.objects.get(String(item.objectid));
      if (obj && obj.comps.length > 1 && obj.tris.length === 0) {
        // Multi-part assembly: one ChipCAD part per component
        let k = 0;
        for (const c of obj.comps) {
          k++;
          const sub = [];
          const childPath = c.path ? c.path : mp;
          const child = await collect(childPath, c.objectid, compose(c.transform, item.transform), sub, 1);
          push(stemName(child, stemName(obj, 'Object ' + item.objectid) + ' (' + k + ')'), sub);
        }
      } else {
        const out = [];
        await collect(mp, item.objectid, item.transform, out, 0);
        push(stemName(obj, item.partnumber || ('Object ' + item.objectid)), out);
      }
    }
  } else {
    const referenced = new Set();
    for (const o of root.objects.values()) for (const c of o.comps) if (!c.path) referenced.add(c.objectid);
    for (const [id, obj] of root.objects) {
      if (referenced.has(id)) continue;
      const out = [];
      await collect(rootPath, id, IDENTITY, out, 0);
      push(stemName(obj, 'Object ' + id), out);
    }
  }
  if (!parts.length) throw new Error('The .3mf file contains no mesh triangles.');
  return { unit, scale, parts };
}

// Write a triangle soup as binary STL (accepted by /api/import/mesh).
export function soupToBinaryStl(positions, name = '3mf') {
  const nTri = Math.floor(positions.length / 9);
  const buf = new ArrayBuffer(84 + nTri * 50);
  const dv = new DataView(buf);
  const hdr = new TextEncoder().encode(('ChipCAD 3MF import ' + name).slice(0, 79));
  new Uint8Array(buf, 0, hdr.length).set(hdr);
  dv.setUint32(80, nTri, true);
  let o = 84;
  for (let t = 0; t < nTri; t++) {
    const b = t * 9;
    const ax = positions[b], ay = positions[b + 1], az = positions[b + 2];
    const ux = positions[b + 3] - ax, uy = positions[b + 4] - ay, uz = positions[b + 5] - az;
    const vx = positions[b + 6] - ax, vy = positions[b + 7] - ay, vz = positions[b + 8] - az;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    dv.setFloat32(o, nx / l, true); dv.setFloat32(o + 4, ny / l, true); dv.setFloat32(o + 8, nz / l, true);
    o += 12;
    for (let k = 0; k < 9; k++) { dv.setFloat32(o, positions[b + k], true); o += 4; }
    dv.setUint16(o, 0, true); o += 2;
  }
  return new Uint8Array(buf);
}

export function bytesToBase64(bytes) {
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(bin);
}
