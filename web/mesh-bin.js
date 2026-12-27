// ChipCAD compact binary mesh decoder (CHMB / CHSC).
(function (root) {
  function readU32(view, off) {
    return { v: view.getUint32(off.i, true), i: off.i + 4 };
  }
  function readF32s(view, bytes, off) {
    const n = view.getUint32(off.i, true); off.i += 4;
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) { out[i] = view.getFloat32(off.i, true); off.i += 4; }
    return out;
  }
  function readU32s(view, off) {
    const n = view.getUint32(off.i, true); off.i += 4;
    const out = new Uint32Array(n);
    for (let i = 0; i < n; i++) { out[i] = view.getUint32(off.i, true); off.i += 4; }
    return out;
  }
  function unpackMesh(buffer) {
    const bytes = buffer instanceof ArrayBuffer ? buffer : buffer.buffer;
    const view = new DataView(bytes);
    const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
    if (magic !== 'CHMB') throw new Error('Not a ChipCAD binary mesh');
    const off = { i: 4 };
    const ver = view.getUint32(off.i, true); off.i += 4;
    if (ver !== 1) throw new Error('Unsupported mesh version');
    return {
      positions: Array.from(readF32s(view, bytes, off)),
      normals: Array.from(readF32s(view, bytes, off)),
      indices: Array.from(readU32s(view, off)),
      tri_faces: Array.from(readU32s(view, off)),
      edges: Array.from(readF32s(view, bytes, off)),
    };
  }
  function unpackScene(buffer) {
    const bytes = buffer instanceof ArrayBuffer ? buffer : buffer.buffer;
    const view = new DataView(bytes);
    const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
    if (magic !== 'CHSC') throw new Error('Not a ChipCAD scene binary');
    let i = 4;
    const ver = view.getUint32(i, true); i += 4;
    if (ver !== 1) throw new Error('Unsupported scene version');
    const n = view.getUint32(i, true); i += 4;
    const parts = [];
    const u8 = new Uint8Array(bytes);
    for (let p = 0; p < n; p++) {
      const idLen = view.getUint32(i, true); i += 4;
      const id = new TextDecoder().decode(u8.subarray(i, i + idLen)); i += idLen;
      const blobLen = view.getUint32(i, true); i += 4;
      const mesh = unpackMesh(bytes.slice(i, i + blobLen)); i += blobLen;
      parts.push({ id, mesh });
    }
    return parts;
  }
  function unpackMeshB64(text) {
    const bin = atob(text);
    const buf = new ArrayBuffer(bin.length);
    const u8 = new Uint8Array(buf);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return unpackMesh(buf);
  }
  function hydrateMesh(mesh) {
    if (!mesh) return mesh;
    if (mesh.mesh_bin && (!mesh.positions || !mesh.positions.length)) {
      const packed = unpackMeshB64(mesh.mesh_bin);
      mesh.positions = packed.positions;
      mesh.normals = packed.normals;
      mesh.indices = packed.indices;
      mesh.tri_faces = packed.tri_faces;
      mesh.edges = packed.edges;
    }
    return mesh;
  }
  function hydrateState(state) {
    if (!state || !Array.isArray(state.parts)) return state;
    for (const part of state.parts) hydrateMesh(part.mesh);
    return state;
  }
  async function hydrateStateFromScene(state) {
    hydrateState(state);
    const missing = (state.parts || []).some(p => p.visible !== false && (!p.mesh || !p.mesh.positions || !p.mesh.positions.length));
    if (!missing) return state;
    try {
      const res = await fetch('/api/scene.bin', { cache: 'no-store' });
      if (!res.ok) return state;
      const parts = unpackScene(await res.arrayBuffer());
      const byId = new Map(parts.map(p => [p.id, p.mesh]));
      for (const part of state.parts || []) {
        if (byId.has(part.id)) part.mesh = Object.assign({}, part.mesh || {}, byId.get(part.id));
      }
    } catch (_) {}
    return state;
  }
  function applyRigid(mesh, delta) {
    if (!mesh || !mesh.positions) return;
    const dx = Number(delta.dx) || 0, dy = Number(delta.dy) || 0, dz = Number(delta.dz) || 0;
    const rot = delta.rotate;
    const apply = (arr, isNormal) => {
      if (!arr) return;
      for (let i = 0; i + 2 < arr.length; i += 3) {
        let x = arr[i], y = arr[i + 1], z = arr[i + 2];
        if (rot && rot.axis && rot.pivot) {
          const px = isNormal ? 0 : rot.pivot[0], py = isNormal ? 0 : rot.pivot[1], pz = isNormal ? 0 : rot.pivot[2];
          x -= px; y -= py; z -= pz;
          const ax = rot.axis[0], ay = rot.axis[1], az = rot.axis[2];
          const len = Math.hypot(ax, ay, az) || 1;
          const ux = ax / len, uy = ay / len, uz = az / len;
          const a = (Number(rot.angle_deg) || 0) * Math.PI / 180;
          const c = Math.cos(a), s = Math.sin(a);
          const dot = ux * x + uy * y + uz * z;
          const cx = uy * z - uz * y, cy = uz * x - ux * z, cz = ux * y - uy * x;
          x = x * c + cx * s + ux * dot * (1 - c);
          y = y * c + cy * s + uy * dot * (1 - c);
          z = z * c + cz * s + uz * dot * (1 - c);
          x += px; y += py; z += pz;
        }
        if (!isNormal) { x += dx; y += dy; z += dz; }
        arr[i] = x; arr[i + 1] = y; arr[i + 2] = z;
      }
    };
    apply(mesh.positions, false);
    apply(mesh.normals, true);
    apply(mesh.edges, false);
  }
  root.ChipCADMeshBin = { unpackMesh, unpackScene, unpackMeshB64, hydrateMesh, hydrateState, hydrateStateFromScene, applyRigid };
})(window);
