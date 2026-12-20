// CC-141: Procedural wood grain finishes with automatic longest-dimension grain orientation.
// - Tileable canvas textures per species (face grain + end grain), with subtle bump maps.
// - Grain runs along the part's longest bounding-box axis by default ("Auto (Length)"),
//   with per-part overrides Along X / Y / Z and Cross-Grain (90 degrees).
// - Per-triangle box mapping: long faces get grain flowing along the grain axis,
//   faces perpendicular to the grain axis get an authentic end-grain look.
import * as THREE from '/vendor/three.module.min.js';

export const GRAIN_MODES = [
  { id: 'auto',  name: 'Auto (Length)',    title: 'Grain follows the longest dimension of the part (default)' },
  { id: 'x',     name: 'Along X',          title: 'Grain runs along the red X axis' },
  { id: 'y',     name: 'Along Y',          title: 'Grain runs along the green Y axis' },
  { id: 'z',     name: 'Along Z',          title: 'Grain runs along the blue Z axis' },
  { id: 'cross', name: 'Cross-Grain (90°)', title: 'Grain runs across the length, along the second-longest dimension' },
];
const MODE_IDS = new Set(GRAIN_MODES.map(m => m.id));

// Species. "tint: true" textures are near-white modulation maps multiplied by the part colour,
// so an auto-grained cabinet part keeps exactly its own colour.
export const WOOD_SPECIES = {
  cherry: { name: 'Red Cherry',   base: '#9B4435', dark: '#5E2018', light: '#B85A48', rough: 0.46, contrast: 0.34, rings: 7,  cathedral: 0.55, pores: 0.10, wave: 0.6 },
  birch:  { name: 'Birch Plywood', base: '#DFC79C', dark: '#B08F5E', light: '#F0E2C4', rough: 0.56, contrast: 0.22, rings: 5,  cathedral: 0.35, pores: 0.05, wave: 0.9 },
  oak:    { name: 'White Oak',    base: '#C9A46E', dark: '#8A6636', light: '#E0C494', rough: 0.56, contrast: 0.40, rings: 9,  cathedral: 0.45, pores: 0.30, wave: 0.5, fleck: true },
  walnut: { name: 'Black Walnut', base: '#5C3C28', dark: '#2E1B10', light: '#7A5438', rough: 0.50, contrast: 0.42, rings: 7,  cathedral: 0.70, pores: 0.18, wave: 0.8 },
  maple:  { name: 'Hard Maple',   base: '#E5C69B', dark: '#C29A66', light: '#F2DCB8', rough: 0.50, contrast: 0.18, rings: 6,  cathedral: 0.25, pores: 0.04, wave: 0.5 },
  pine:   { name: 'Pine',         base: '#E8C98E', dark: '#B07E3C', light: '#F4DEB0', rough: 0.60, contrast: 0.46, rings: 10, cathedral: 0.80, pores: 0.06, wave: 0.7, knots: true },
};

// Material ids (existing MATERIAL_DEFS ids + new ones) -> species
const MATERIAL_SPECIES = { cherry: 'cherry', red_cherry: 'cherry', plywood: 'birch', birch: 'birch', oak: 'oak', walnut: 'walnut', maple: 'maple', pine: 'pine' };
const NON_WOOD_MATERIALS = new Set(['mdf', 'aluminum', 'steel', 'plastic_black', 'acrylic_clear']);

// Cabinet wood-tone colours that get matching grain automatically in Colors mode.
const AUTO_COLOR_SPECIES = {
  '#8C382B': 'cherry', '#9B4435': 'cherry',
  '#DFC79C': 'birch', '#D5BA8C': 'birch', '#E5D2AE': 'birch',
};

// ---------------------------------------------------------------- noise helpers
function hashInt(x, y, seed) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}
function fade(t) { return t * t * (3 - 2 * t); }
// Periodic value noise; px/py = period in lattice cells.
function pnoise(x, y, px, py, seed) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const wrap = (v, p) => ((v % p) + p) % p;
  const x0 = wrap(xi, px), x1 = wrap(xi + 1, px);
  const y0 = wrap(yi, py), y1 = wrap(yi + 1, py);
  const a = hashInt(x0, y0, seed), b = hashInt(x1, y0, seed);
  const c = hashInt(x0, y1, seed), d = hashInt(x1, y1, seed);
  const u = fade(xf), v = fade(yf);
  return (a + (b - a) * u) + ((c + (d - c) * u) - (a + (b - a) * u)) * v;
}
function pfbm(x, y, px, py, seed, oct = 3) {
  let s = 0, amp = 0.5, f = 1, norm = 0;
  for (let o = 0; o < oct; o++) {
    s += amp * pnoise(x * f, y * f, px * f, py * f, seed + o * 17);
    norm += amp; amp *= 0.5; f *= 2;
  }
  return s / norm;
}
export function hashString(str) {
  let h = 2166136261;
  str = String(str || '');
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function hexRgb(hex) {
  const c = new THREE.Color(hex);
  // THREE.Color is linear when colour management is on; convert to sRGB bytes for canvas.
  const s = c.clone().convertLinearToSRGB();
  return [s.r * 255, s.g * 255, s.b * 255];
}

// ---------------------------------------------------------------- textures
const SIZE = 512;
const texCache = new Map();

function makeCanvas() { const c = document.createElement('canvas'); c.width = SIZE; c.height = SIZE; return c; }
function toTexture(canvas, srgb) {
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

// Face grain. Canvas X = along the grain, canvas Y = across the grain.
function buildFaceGrain(sp, tint) {
  const col = makeCanvas(), bmp = makeCanvas();
  const cc = col.getContext('2d'), bc = bmp.getContext('2d');
  const ci = cc.createImageData(SIZE, SIZE), bi = bc.createImageData(SIZE, SIZE);
  const base = hexRgb(sp.base), dark = hexRgb(sp.dark), light = hexRgb(sp.light);
  const seed = hashString(sp.name) & 0xffff;
  for (let y = 0; y < SIZE; y++) {
    const v = y / SIZE;
    for (let x = 0; x < SIZE; x++) {
      const u = x / SIZE;
      // slow wander of the growth rings along the length
      const wander = (pfbm(u * 2, v * 2, 2, 2, seed, 3) - 0.5) * sp.wave;
      // cathedral / flat-sawn arches: periodic bulges along the length
      const cath = sp.cathedral * 0.55 * Math.sin(2 * Math.PI * (u * 1 + 0.15)) * (0.5 + 0.5 * Math.sin(2 * Math.PI * v * 1));
      const ringPos = v * sp.rings + wander * 1.6 + cath;
      const frac = ringPos - Math.floor(ringPos);
      // late-wood band: narrow dark line at the end of each ring
      let band = Math.pow(frac, 5.0);
      band = Math.min(1, band * 1.15);
      // fine straight fibres
      const fibre = pfbm(u * 3, v * 96, 3, 96, seed + 5, 2) - 0.5;
      const fine = pfbm(u * 6, v * 220, 6, 220, seed + 9, 1) - 0.5;
      let d = band * 0.85 + fibre * 0.55 + fine * 0.35;
      if (sp.pores) {
        const p = hashInt(x, y, seed + 3);
        if (p > 1 - sp.pores * 0.10) d += 0.55;
      }
      if (sp.fleck && Math.abs(fibre) > 0.30 && hashInt(Math.floor(x / 3), Math.floor(y / 9), seed + 11) > 0.93) d -= 0.35;
      if (sp.knots) {
        // occasional small knot distorting nearby rings (tileable)
        const kx = 0.37, ky = 0.62;
        let dx = u - kx; dx -= Math.round(dx);
        let dy = v - ky; dy -= Math.round(dy);
        const r = Math.sqrt(dx * dx * 0.35 + dy * dy * 3.0);
        if (r < 0.07) d += (1 - r / 0.07) * 0.9;
      }
      d = Math.max(-0.6, Math.min(1.2, d));
      const k = (y * SIZE + x) * 4;
      if (tint) {
        // modulation around ~0.95 so the part colour stays true
        const m = 1 - sp.contrast * 0.62 * Math.max(0, d) + sp.contrast * 0.18 * Math.max(0, -d);
        const val = Math.max(0, Math.min(1, m)) * 255;
        ci.data[k] = val; ci.data[k + 1] = val; ci.data[k + 2] = val;
      } else {
        for (let ch = 0; ch < 3; ch++) {
          let c0 = base[ch];
          if (d >= 0) c0 = c0 + (dark[ch] - c0) * Math.min(1, d * sp.contrast * 1.9);
          else c0 = c0 + (light[ch] - c0) * Math.min(1, -d * 1.2);
          ci.data[k + ch] = c0;
        }
      }
      ci.data[k + 3] = 255;
      const hgt = 255 - Math.max(0, Math.min(1, 0.35 + d * 0.45)) * 255;
      bi.data[k] = hgt; bi.data[k + 1] = hgt; bi.data[k + 2] = hgt; bi.data[k + 3] = 255;
    }
  }
  cc.putImageData(ci, 0, 0); bc.putImageData(bi, 0, 0);
  return { map: toTexture(col, true), bump: toTexture(bmp, false), preview: col.toDataURL('image/png') };
}

// End grain: growth-ring arcs seen on the cut end, plus pores.
function buildEndGrain(sp, tint) {
  const col = makeCanvas();
  const cc = col.getContext('2d');
  const ci = cc.createImageData(SIZE, SIZE);
  const base = hexRgb(sp.base), dark = hexRgb(sp.dark), light = hexRgb(sp.light);
  const seed = (hashString(sp.name) & 0xffff) + 101;
  const cx = -0.9, cy = 0.45; // pith well outside the tile -> gentle arcs
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const u = x / SIZE, v = y / SIZE;
      const wob = (pfbm(u * 4, v * 4, 4, 4, seed, 3) - 0.5) * 0.35;
      const r = Math.sqrt((u - cx) * (u - cx) + (v - cy) * (v - cy)) * sp.rings * 1.6 + wob;
      const frac = r - Math.floor(r);
      const band = Math.pow(frac, 4.0);
      const rays = (pfbm(u * 60, v * 60, 60, 60, seed + 2, 1) - 0.5) * 0.3;
      let d = band * 0.8 + rays;
      d = Math.max(-0.6, Math.min(1.2, d));
      const k = (y * SIZE + x) * 4;
      if (tint) {
        // end grain is a touch darker overall
        const m = 0.93 - sp.contrast * 0.6 * Math.max(0, d) + sp.contrast * 0.15 * Math.max(0, -d);
        const val = Math.max(0, Math.min(1, m)) * 255;
        ci.data[k] = val; ci.data[k + 1] = val; ci.data[k + 2] = val;
      } else {
        for (let ch = 0; ch < 3; ch++) {
          let c0 = base[ch] * 0.92;
          if (d >= 0) c0 = c0 + (dark[ch] - c0) * Math.min(1, d * sp.contrast * 1.9);
          else c0 = c0 + (light[ch] - c0) * Math.min(1, -d * 1.2);
          ci.data[k + ch] = c0;
        }
      }
      ci.data[k + 3] = 255;
    }
  }
  cc.putImageData(ci, 0, 0);
  return { map: toTexture(col, true) };
}

export function getSpeciesTextures(species, tint) {
  const key = species + (tint ? '|tint' : '|full');
  if (texCache.has(key)) return texCache.get(key);
  const sp = WOOD_SPECIES[species] || WOOD_SPECIES.cherry;
  const face = buildFaceGrain(sp, tint);
  const end = buildEndGrain(sp, tint);
  const out = { face: face.map, bump: face.bump, end: end.map, preview: face.preview, rough: sp.rough };
  texCache.set(key, out);
  return out;
}

// ---------------------------------------------------------------- finish resolution
function normHex(c) { return typeof c === 'string' ? c.trim().toUpperCase() : ''; }

// Returns { species, tint, source } or null when the part should not get wood grain.
export function resolveWoodFinish(part, displayMode) {
  if (!part) return null;
  const mat = part.material || null;
  if (mat) {
    if (NON_WOOD_MATERIALS.has(mat)) return null;
    const sp = MATERIAL_SPECIES[mat];
    if (!sp) return null;
    if (displayMode !== 'materials') return null; // explicit materials only show in Materials mode (existing behaviour)
    return { species: sp, tint: false, source: 'material' };
  }
  const sp = AUTO_COLOR_SPECIES[normHex(part.color)];
  if (sp) return { species: sp, tint: true, source: 'color' };
  return null;
}

// ---------------------------------------------------------------- grain axis
export function partExtents(positions) {
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      const p = positions[i + a];
      if (p < mn[a]) mn[a] = p;
      if (p > mx[a]) mx[a] = p;
    }
  }
  return { min: mn, max: mx, size: [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]] };
}

export function normalizeMode(m) { return MODE_IDS.has(m) ? m : 'auto'; }

// Longest axis; ties broken Z > X > Y? Use X > Y > Z for stability except prefer vertical? Keep X > Z > Y.
function axesByLength(size) {
  return [0, 1, 2].sort((a, b) => (size[b] - size[a]) || (a - b));
}

export function resolveGrainAxis(mode, size) {
  mode = normalizeMode(mode);
  if (mode === 'x') return 0;
  if (mode === 'y') return 1;
  if (mode === 'z') return 2;
  const order = axesByLength(size);
  if (mode === 'cross') return order[1];
  return order[0];
}

export function autoAxisName(size) { return ['X', 'Y', 'Z'][axesByLength(size)[0]]; }

// ---------------------------------------------------------------- UV mapping
const TILE_ALONG = 420;  // mm of board length per texture repeat along the grain
const TILE_ACROSS = 150; // mm across the grain per repeat

// Build a triangle list (non-indexed) with grain UVs, and remember the mapping so the
// geometry can be re-mapped in place when the grain direction changes.
export function applyGrainUVs(geom, part, mode) {
  const idxAttr = geom.getIndex();
  let g = geom;
  if (idxAttr) {
    g = geom.toNonIndexed();
    // toNonIndexed keeps triangle order, so per-triangle face ids stay valid.
  }
  const pos = g.getAttribute('position');
  if (!g.getAttribute('normal')) g.computeVertexNormals();
  const nrm = g.getAttribute('normal');
  const triCount = Math.floor(pos.count / 3);
  const grp = new Float32Array(triCount);
  const srcFaces = geom.userData.triFaces || null;
  if (srcFaces && srcFaces.length >= triCount) grp.set(srcFaces.slice(0, triCount));
  else {
    // derive planar groups from face normals
    const keyMap = new Map();
    for (let t = 0; t < triCount; t++) {
      const n = triNormal(pos, t);
      const key = n.map(v => Math.round(v * 50)).join(',');
      if (!keyMap.has(key)) keyMap.set(key, keyMap.size);
      grp[t] = keyMap.get(key);
    }
  }
  const ext = partExtents(pos.array);
  g.userData.grain = { groups: grp, extents: ext, partId: part.id, seedKey: part.id };
  g.userData.triFaces = grp;
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2));
  g.setAttribute('grainEnd', new THREE.BufferAttribute(new Float32Array(pos.count), 1));
  mapGrainUVs(g, mode);
  return g;
}

function triNormal(pos, t) {
  const i = t * 3;
  const ax = pos.getX(i), ay = pos.getY(i), az = pos.getZ(i);
  const bx = pos.getX(i + 1), by = pos.getY(i + 1), bz = pos.getZ(i + 1);
  const cx = pos.getX(i + 2), cy = pos.getY(i + 2), cz = pos.getZ(i + 2);
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const vx = cx - ax, vy = cy - ay, vz = cz - az;
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz) || 1;
  return [nx / l, ny / l, nz / l];
}

export function mapGrainUVs(geom, mode) {
  const info = geom.userData.grain;
  if (!info) return null;
  const pos = geom.getAttribute('position');
  const uv = geom.getAttribute('uv');
  const endAttr = geom.getAttribute('grainEnd');
  const axis = resolveGrainAxis(mode, info.extents.size);
  const h = hashString(info.seedKey);
  const offU = ((h & 0xffff) / 65535) * TILE_ALONG;
  const offV = (((h >>> 16) & 0xffff) / 65535) * TILE_ACROSS;
  const triCount = Math.floor(pos.count / 3);
  const grp = info.groups;
  // area-weighted average normal per planar group (stable classification of whole faces)
  const acc = new Map();
  for (let t = 0; t < triCount; t++) {
    const i = t * 3;
    const ax = pos.getX(i), ay = pos.getY(i), az = pos.getZ(i);
    const bx = pos.getX(i + 1), by = pos.getY(i + 1), bz = pos.getZ(i + 1);
    const cx = pos.getX(i + 2), cy = pos.getY(i + 2), cz = pos.getZ(i + 2);
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const k = grp[t];
    const a = acc.get(k) || [0, 0, 0];
    a[0] += n[0]; a[1] += n[1]; a[2] += n[2];
    acc.set(k, a);
  }
  const endGroup = new Map();
  for (const [k, n] of acc) {
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    endGroup.set(k, Math.abs(n[axis]) / l > 0.85);
  }
  const others = [0, 1, 2].filter(a => a !== axis);
  const P = [0, 0, 0];
  for (let t = 0; t < triCount; t++) {
    const isEnd = !!endGroup.get(grp[t]);
    for (let j = 0; j < 3; j++) {
      const vi = t * 3 + j;
      P[0] = pos.getX(vi); P[1] = pos.getY(vi); P[2] = pos.getZ(vi);
      if (isEnd) {
        uv.setXY(vi, (P[others[0]] + offV) / TILE_ACROSS, (P[others[1]] + offU) / TILE_ACROSS);
      } else {
        const tn = triNormal(pos, t);
        // across-grain direction within the face: normalize(n x g)
        const g = [0, 0, 0]; g[axis] = 1;
        let cx = tn[1] * g[2] - tn[2] * g[1];
        let cy = tn[2] * g[0] - tn[0] * g[2];
        let cz = tn[0] * g[1] - tn[1] * g[0];
        const l = Math.hypot(cx, cy, cz);
        if (l < 1e-6) { cx = 0; cy = 0; cz = 0; }
        else { cx /= l; cy /= l; cz /= l; }
        const across = cx * P[0] + cy * P[1] + cz * P[2];
        uv.setXY(vi, (P[axis] + offU) / TILE_ALONG, (across + offV) / TILE_ACROSS);
      }
      endAttr.setX(vi, isEnd ? 1 : 0);
    }
  }
  uv.needsUpdate = true;
  endAttr.needsUpdate = true;
  info.axis = axis;
  info.mode = normalizeMode(mode);
  return axis;
}

// ---------------------------------------------------------------- material
export function makeWoodMaterial(part, finish, baseOpts) {
  const tx = getSpeciesTextures(finish.species, finish.tint);
  const mat = new THREE.MeshStandardMaterial(Object.assign({}, baseOpts, {
    color: finish.tint ? new THREE.Color(part.color || '#cccccc') : new THREE.Color('#ffffff'),
    map: tx.face,
    bumpMap: tx.bump,
    bumpScale: 0.12,
    roughness: tx.rough,
    metalness: 0.0,
  }));
  mat.userData.woodGrain = { species: finish.species, tint: finish.tint, endMap: tx.end, faceMap: tx.face };
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.grainEndMap = { value: tx.end };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float grainEnd;\nvarying float vGrainEnd;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvGrainEnd = grainEnd;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D grainEndMap;\nvarying float vGrainEnd;')
      .replace('#include <map_fragment>',
        '#ifdef USE_MAP\n\tvec4 sampledDiffuseColor = mix( texture2D( map, vMapUv ), texture2D( grainEndMap, vMapUv ), vGrainEnd );\n\tdiffuseColor *= sampledDiffuseColor;\n#endif');
  };
  mat.customProgramCacheKey = () => 'cc141-wood-grain';
  return mat;
}

export function isWoodMaterialInstance(m) { return !!(m && m.userData && m.userData.woodGrain); }
