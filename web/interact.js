// ChipCAD Interact Mode — Clickable & Draggable Hinges & Drawer Slides + Live Collision Alerts
(function () {
  'use strict';

  const LS_JOINTS_KEY = 'chipcad.joints';
  const ANIM_DURATION_MS = 420;
  const DRAG_THRESHOLD_PX = 5;
  const COLLISION_TOL_MM = 0.5;

  let active = false;
  let joints = {}; // { [targetKey]: { type: 'hinge'|'slide', side?, angleDeg?, flip?, dir?, distanceMm? } }
  let jointsLoadedSig = null;

  // Per-joint runtime animation state:
  // { open: bool, t: 0..1 (physical linear fraction), targetT: 0..1, animating: bool,
  //   animFrom: 0..1, animTo: 0..1, animStartMs: number, animDurMs: number, stoppedByCollision: bool }
  const animState = new Map();
  // Tracks which THREE.Mesh instances currently have transforms applied (detects rebuildScene resets)
  const appliedMeshRefs = new Map(); // partId -> { mesh, t }

  let hoveredKey = null;
  const savedEmissive = new Map(); // partId -> { hex, intensity }

  // Collision state
  let stopAtContact = false;
  let activeCollisions = []; // [{ jointKey, jointName, movingPartId, obstaclePartId, obstacleName, reading }]
  const collidingPartIds = new Set();
  const savedCollisionMat = new Map(); // partId -> { colorHex, emissiveHex, emissiveIntensity }

  // Active direct click-and-drag state
  let dragState = null;

  let bannerEl = null;
  let tooltipEl = null;
  let raycaster = null;

  function cc() { return window.ChipCAD || null; }

  function easeInOutCubic(x) {
    const t = Math.max(0, Math.min(1, x));
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function clamp01(v) {
    return v < 0 ? 0 : (v > 1 ? 1 : v);
  }

  function ensureAnimState(targetKey) {
    let st = animState.get(targetKey);
    if (!st) {
      st = {
        open: false,
        t: 0,
        targetT: 0,
        animating: false,
        animFrom: 0,
        animTo: 0,
        animStartMs: performance.now(),
        animDurMs: ANIM_DURATION_MS,
        stoppedByCollision: false,
      };
      animState.set(targetKey, st);
    }
    return st;
  }

  function getTargetPartIds(targetKey) {
    const api = cc();
    if (!api) return [];
    const h = api.getHierarchy ? api.getHierarchy() : null;
    if (h && h.hierSubtreePartIds) {
      return h.hierSubtreePartIds(targetKey);
    }
    if (typeof targetKey === 'string' && targetKey.startsWith('p:')) {
      return [targetKey.slice(2)];
    }
    return [];
  }

  function getTargetName(targetKey) {
    const api = cc();
    const h = api?.getHierarchy?.();
    if (h && h.hierName) {
      const n = h.hierName(targetKey);
      if (n) return n;
    }
    const st = api?.getState?.();
    if (st && typeof targetKey === 'string' && targetKey.startsWith('p:')) {
      const p = st.parts.find(x => x.id === targetKey.slice(2));
      if (p) return p.name;
    }
    return targetKey || '';
  }

  function getPartName(partId) {
    const st = cc()?.getState?.();
    const p = st?.parts?.find(x => x.id === partId);
    return p ? p.name : String(partId || '');
  }

  function keyExists(targetKey) {
    const api = cc();
    const h = api?.getHierarchy?.();
    if (h && h.isAsmKey && h.isAsmKey(targetKey)) return !!h.hierAsm(targetKey);
    const st = api?.getState?.();
    if (st && typeof targetKey === 'string' && targetKey.startsWith('p:')) {
      const id = targetKey.slice(2);
      return st.parts.some(p => p.id === id);
    }
    return false;
  }

  function computeCombinedBBox(partIds) {
    const st = cc()?.getState?.();
    if (!st || !partIds.length) return null;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let count = 0;
    for (const id of partIds) {
      const p = st.parts.find(x => x.id === id);
      if (!p || !p.bbox_min || !p.bbox_max) continue;
      minX = Math.min(minX, p.bbox_min[0]);
      minY = Math.min(minY, p.bbox_min[1]);
      minZ = Math.min(minZ, p.bbox_min[2]);
      maxX = Math.max(maxX, p.bbox_max[0]);
      maxY = Math.max(maxY, p.bbox_max[1]);
      maxZ = Math.max(maxZ, p.bbox_max[2]);
      count++;
    }
    if (!count) return null;
    return {
      minX, minY, minZ, maxX, maxY, maxZ,
      dx: maxX - minX, dy: maxY - minY, dz: maxZ - minZ,
      cx: (minX + maxX) * 0.5, cy: (minY + maxY) * 0.5, cz: (minZ + maxZ) * 0.5,
    };
  }

  // Hardware parts (knobs, pulls, handles, hinge arms/plates/cups) should not inflate
  // the door wood panel bounding box used to locate the hinge edge/face.
  const HARDWARE_PART_RE = /\b(knob|pull|handle|hinge|cup|arm|plate|mount|screw|catch|magnet|bumper|hardware)\b/i;
  // Hinge arms and mounting plates stay fixed on the cabinet side/stile when an inset door opens.
  const STATIONARY_HINGE_PART_RE = /\bhinge\b.*\b(arm|plate|mount)\b/i;

  function isStationaryHingePart(partId) {
    return STATIONARY_HINGE_PART_RE.test(getPartName(partId));
  }

  function computeDoorPanelBBox(partIds) {
    if (!partIds || !partIds.length) return null;
    const panelIds = partIds.filter(id => !HARDWARE_PART_RE.test(getPartName(id)));
    return computeCombinedBBox(panelIds.length ? panelIds : partIds);
  }

  // Analytical 4-bar linkage kinematics for a Blum CLIP top 110° Inset concealed cup hinge.
  // Local 2D cross-section (u, v) at door front-hinge corner (0, 0) when closed (theta = 0):
  //   +u points outward from the door's hinge-side edge toward the face frame stile,
  //   +v points outward from the cabinet front face into the room.
  // Reference pin geometry normalized to 3/4" (19.05 mm) door thickness and scaled linearly by T/19.05:
  //   M1_0, M2_0: coupler pins inside the 35 mm cup bored in the back of the door,
  //   F1, F2:     fixed pins on the cranked inset hinge arm behind the face frame.
  // Verified across 0°..120° against a 2.40 mm (3/32") closed reveal:
  //   - Exact (0, 0) flush closed at 0° (2.40 mm clearance)
  //   - Global minimum clearance 2.40 mm (zero stile interference across 0°..115°)
  //   - Tight 3.54 mm (~9/64") front-face gap at 90° and 4.00 mm (~5/32") at 110°.
  const EURO_INSET_4BAR_REF_T = 19.05;
  const EURO_INSET_4BAR = {
    M1: [-14.0, -14.0],
    M2: [-27.0, -9.0],
    F1: [0.9065, 1.7435],
    F2: [1.7161, 1.7804],
    branch: -1,
  };

  function solveEuroInset4Bar(thetaRad, doorThicknessMm) {
    if (!Number.isFinite(thetaRad) || Math.abs(thetaRad) < 1e-6) {
      return { du: 0, dv: 0 };
    }
    const s = (Number.isFinite(doorThicknessMm) && doorThicknessMm > 0 ? doorThicknessMm : EURO_INSET_4BAR_REF_T) / EURO_INSET_4BAR_REF_T;
    const M1u = EURO_INSET_4BAR.M1[0] * s, M1v = EURO_INSET_4BAR.M1[1] * s;
    const M2u = EURO_INSET_4BAR.M2[0] * s, M2v = EURO_INSET_4BAR.M2[1] * s;
    const F1u = EURO_INSET_4BAR.F1[0] * s, F1v = EURO_INSET_4BAR.F1[1] * s;
    const F2u = EURO_INSET_4BAR.F2[0] * s, F2v = EURO_INSET_4BAR.F2[1] * s;

    const L1 = Math.hypot(M1u - F1u, M1v - F1v);
    const L2 = Math.hypot(M2u - F2u, M2v - F2v);

    // Clamp solver angle to linkage's valid range (0..125°) for safety on extreme manual angles
    const th = Math.max(0, Math.min((125 * Math.PI) / 180, Math.abs(thetaRad)));
    const c = Math.cos(th), sn = Math.sin(th);

    // Clockwise rotation in (u, v): R(th) * (u, v) = (u*c + v*sn, -u*sn + v*c)
    const dM0u = M2u - M1u, dM0v = M2v - M1v;
    const dMu = dM0u * c + dM0v * sn;
    const dMv = -dM0u * sn + dM0v * c;

    // Intersect Circle(F1, L1) with Circle(F2 - dM, L2) for moving pin M1(th)
    const C2u = F2u - dMu, C2v = F2v - dMv;
    const dx = C2u - F1u, dy = C2v - F1v;
    const d = Math.hypot(dx, dy);
    if (d < 1e-9 || d > L1 + L2 - 1e-9 || d < Math.abs(L1 - L2) + 1e-9) {
      return { du: 0, dv: 0 };
    }
    const a = (L1 * L1 - L2 * L2 + d * d) / (2 * d);
    const h2 = L1 * L1 - a * a;
    if (h2 < 0) return { du: 0, dv: 0 };
    const h = Math.sqrt(h2);
    const pu = F1u + (a * dx) / d;
    const pv = F1v + (a * dy) / d;
    const m1u = pu - (dy * h * EURO_INSET_4BAR.branch) / d;
    const m1v = pv + (dx * h * EURO_INSET_4BAR.branch) / d;

    const rM1u = M1u * c + M1v * sn;
    const rM1v = -M1u * sn + M1v * c;
    return { du: m1u - rM1u, dv: m1v - rM1v };
  }

  function computeSceneBBox() {
    const st = cc()?.getState?.();
    if (!st || !st.parts || !st.parts.length) return null;
    return computeCombinedBBox(st.parts.map(p => p.id));
  }

  function defaultSlideDistanceMm(targetKey, dir) {
    const bbox = computeCombinedBBox(getTargetPartIds(targetKey));
    if (!bbox) return 300;
    let span = bbox.dy;
    if (dir === '+x' || dir === '-x') span = bbox.dx;
    else if (dir === '+z' || dir === '-z') span = bbox.dz;
    const d = Math.round(span * 0.75);
    return Math.max(20, d || 300);
  }

  function formatJointReading(targetKey, t) {
    const cfg = joints[targetKey];
    if (!cfg) return '';
    const frac = clamp01(t);
    if (cfg.type === 'hinge') {
      const deg = (cfg.angleDeg || 95) * frac;
      return Math.round(deg) + '°';
    }
    const mm = (cfg.distanceMm || 300) * frac;
    const api = cc();
    const u = api?.getUnits ? api.getUnits() : 'mm';
    if (u === 'in') {
      const inches = mm / 25.4;
      return inches.toFixed(2) + '"';
    }
    return Math.round(mm) + ' mm';
  }

  function pruneJoints() {
    let changed = false;
    for (const k of Object.keys(joints)) {
      if (!keyExists(k)) {
        delete joints[k];
        animState.delete(k);
        changed = true;
      }
    }
    return changed;
  }

  function saveJoints() {
    const api = cc();
    try { localStorage.setItem(LS_JOINTS_KEY, JSON.stringify(joints)); } catch (_) {}
    jointsLoadedSig = JSON.stringify(joints);
    if (api && api.saveSceneMeta) {
      api.saveSceneMeta({ joints: JSON.parse(jointsLoadedSig) });
    }
  }

  function syncFromState() {
    const api = cc();
    const st = api?.getState?.();
    if (!st) return;
    wireCanvasPointerEvents();
    const metaJoints = st.scene_meta && st.scene_meta.joints;
    if (metaJoints && typeof metaJoints === 'object') {
      const sig = JSON.stringify(metaJoints);
      if (sig !== jointsLoadedSig) {
        joints = JSON.parse(sig);
        jointsLoadedSig = sig;
        for (const k of [...animState.keys()]) {
          if (!joints[k]) animState.delete(k);
        }
      }
    } else if (jointsLoadedSig !== 'none') {
      jointsLoadedSig = 'none';
      joints = {};
      animState.clear();
      clearCollisionHighlights();
    }
    pruneJoints();
    applyAllTransforms();
    updateBannerCounts();
  }

  function getJoint(targetKey) {
    return joints[targetKey] || null;
  }

  function setJoint(targetKey, cfg) {
    if (!targetKey) return;
    if (!cfg || cfg.type === 'none') {
      removeJoint(targetKey);
      return;
    }
    const clean = cfg.type === 'hinge'
      ? {
          type: 'hinge',
          side: ['left', 'right', 'top', 'bottom'].includes(cfg.side) ? cfg.side : 'left',
          angleDeg: Number.isFinite(Number(cfg.angleDeg)) ? Math.max(5, Math.min(180, Number(cfg.angleDeg))) : 95,
          flip: !!cfg.flip,
          ...(cfg.pivot === 'front' ? { pivot: 'front' } : {}),
        }
      : {
          type: 'slide',
          dir: ['-y', '+y', '+x', '-x', '+z', '-z'].includes(cfg.dir) ? cfg.dir : '-y',
          distanceMm: Number.isFinite(Number(cfg.distanceMm)) && Number(cfg.distanceMm) > 0
            ? Number(cfg.distanceMm)
            : defaultSlideDistanceMm(targetKey, cfg.dir || '-y'),
        };
    joints[targetKey] = clean;
    const st = ensureAnimState(targetKey);
    saveJoints();
    applyJointTransform(targetKey, st.t);
    cc()?.renderPartsList?.();
    updateBannerCounts();
  }

  function removeJoint(targetKey) {
    if (!joints[targetKey]) return;
    applyJointTransform(targetKey, 0);
    delete joints[targetKey];
    animState.delete(targetKey);
    saveJoints();
    if (active) updateCollisions();
    cc()?.renderPartsList?.();
    updateBannerCounts();
  }

  function dirVector(dir) {
    const THREE = cc().THREE;
    switch (dir) {
      case '+y': return new THREE.Vector3(0, 1, 0);
      case '-y': return new THREE.Vector3(0, -1, 0);
      case '+x': return new THREE.Vector3(1, 0, 0);
      case '-x': return new THREE.Vector3(-1, 0, 0);
      case '+z': return new THREE.Vector3(0, 0, 1);
      case '-z': return new THREE.Vector3(0, 0, -1);
      default:   return new THREE.Vector3(0, -1, 0);
    }
  }

  function getHingeParams(targetKey, partIds) {
    const api = cc();
    const THREE = api?.THREE;
    const cfg = joints[targetKey];
    if (!THREE || !cfg || cfg.type !== 'hinge') return null;
    const ids = partIds || getTargetPartIds(targetKey);
    // Use wood door panel bounds (excluding protruding knobs/pulls/hinge arms)
    // so the hinge edge and front face match the actual door slab.
    const bbox = computeDoorPanelBBox(ids);
    if (!bbox) return null;
    const sceneBox = computeSceneBBox();
    const facesBack = !!(sceneBox && (bbox.cy > sceneBox.cy + sceneBox.dy * 0.25));
    const side = cfg.side || 'left';
    const isEuroInset = cfg.pivot === 'front' && (side === 'left' || side === 'right');
    let hingeY = facesBack ? bbox.minY : bbox.maxY;
    if (isEuroInset) {
      hingeY = facesBack ? bbox.maxY : bbox.minY;
    }

    let pivot, axis, sign;
    if (side === 'left') {
      pivot = new THREE.Vector3(bbox.minX, hingeY, bbox.cz);
      axis = new THREE.Vector3(0, 0, 1);
      sign = facesBack ? 1 : -1;
    } else if (side === 'right') {
      pivot = new THREE.Vector3(bbox.maxX, hingeY, bbox.cz);
      axis = new THREE.Vector3(0, 0, 1);
      sign = facesBack ? -1 : 1;
    } else if (side === 'top') {
      pivot = new THREE.Vector3(bbox.cx, hingeY, bbox.maxZ);
      axis = new THREE.Vector3(1, 0, 0);
      sign = facesBack ? 1 : -1;
    } else {
      pivot = new THREE.Vector3(bbox.cx, hingeY, bbox.minZ);
      axis = new THREE.Vector3(1, 0, 0);
      sign = facesBack ? -1 : 1;
    }
    if (cfg.flip) sign = -sign;
    const maxAngleRad = ((cfg.angleDeg || 95) * Math.PI) / 180;
    const uDirX = side === 'right' ? 1 : -1;
    const vDirY = facesBack ? 1 : -1;
    const doorThicknessMm = Math.max(8, Math.min(40, bbox.dy || EURO_INSET_4BAR_REF_T));
    return { pivot, axis, sign, maxAngleRad, bbox, isEuroInset, uDirX, vDirY, doorThicknessMm };
  }

  function applyJointTransform(targetKey, rawT) {
    const api = cc();
    if (!api) return;
    const THREE = api.THREE;
    const partMeshes = api.getPartMeshes ? api.getPartMeshes() : null;
    if (!partMeshes) return;

    const partIds = getTargetPartIds(targetKey);
    if (!partIds.length) return;

    const cfg = joints[targetKey];
    const t = clamp01(rawT);

    if (!cfg || t <= 0.0001) {
      for (const id of partIds) {
        const entry = partMeshes.get(id);
        if (!entry) continue;
        entry.mesh.position.set(0, 0, 0);
        entry.mesh.quaternion.identity();
        entry.mesh.updateMatrixWorld(true);
        if (entry.edges) {
          entry.edges.position.set(0, 0, 0);
          entry.edges.quaternion.identity();
        }
        appliedMeshRefs.set(id, { mesh: entry.mesh, t: 0 });
      }
      return;
    }

    if (cfg.type === 'slide') {
      const v = dirVector(cfg.dir || '-y').multiplyScalar((cfg.distanceMm || 300) * t);
      for (const id of partIds) {
        const entry = partMeshes.get(id);
        if (!entry) continue;
        entry.mesh.position.copy(v);
        entry.mesh.quaternion.identity();
        entry.mesh.updateMatrixWorld(true);
        if (entry.edges) {
          entry.edges.position.copy(v);
          entry.edges.quaternion.identity();
        }
        appliedMeshRefs.set(id, { mesh: entry.mesh, t });
      }
      return;
    }

    if (cfg.type === 'hinge') {
      const hp = getHingeParams(targetKey, partIds);
      if (!hp) return;
      const thetaAbs = hp.maxAngleRad * t;
      const angleRad = hp.sign * thetaAbs;
      const q = new THREE.Quaternion().setFromAxisAngle(hp.axis, angleRad);
      // Rigid rotation around pivot P: v' = q * v + (P - q * P)
      const pos = hp.pivot.clone().sub(hp.pivot.clone().applyQuaternion(q));
      // CC-147: 4-bar European concealed inset hinge translation (Blum CLIP top 110° Inset)
      if (hp.isEuroInset && !cfg.flip) {
        const tr = solveEuroInset4Bar(thetaAbs, hp.doorThicknessMm);
        pos.x += tr.du * hp.uDirX;
        pos.y += tr.dv * hp.vDirY;
      }

      for (const id of partIds) {
        const entry = partMeshes.get(id);
        if (!entry) continue;
        if (hp.isEuroInset && isStationaryHingePart(id)) {
          // Keep hinge arms / mounting plates fixed on the cabinet side/stile
          entry.mesh.position.set(0, 0, 0);
          entry.mesh.quaternion.identity();
          entry.mesh.updateMatrixWorld(true);
          if (entry.edges) {
            entry.edges.position.set(0, 0, 0);
            entry.edges.quaternion.identity();
          }
          appliedMeshRefs.set(id, { mesh: entry.mesh, t });
          continue;
        }
        entry.mesh.quaternion.copy(q);
        entry.mesh.position.copy(pos);
        entry.mesh.updateMatrixWorld(true);
        if (entry.edges) {
          entry.edges.quaternion.copy(q);
          entry.edges.position.copy(pos);
        }
        appliedMeshRefs.set(id, { mesh: entry.mesh, t });
      }
    }
  }

  function applyAllTransforms() {
    for (const k of Object.keys(joints)) {
      const st = animState.get(k);
      applyJointTransform(k, st ? st.t : 0);
    }
  }

  // ---- Live Collision / Interference Detection (OBB SAT + Narrow-Phase Triangle Check) ----
  function getPartLocalBBox(partId, entry) {
    const st = cc()?.getState?.();
    const p = st?.parts?.find(x => x.id === partId);
    if (p && Array.isArray(p.bbox_min) && Array.isArray(p.bbox_max)) {
      const mn = p.bbox_min, mx = p.bbox_max;
      return {
        minX: mn[0], minY: mn[1], minZ: mn[2],
        maxX: mx[0], maxY: mx[1], maxZ: mx[2],
        cx: (mn[0] + mx[0]) * 0.5, cy: (mn[1] + mx[1]) * 0.5, cz: (mn[2] + mx[2]) * 0.5,
        hx: (mx[0] - mn[0]) * 0.5, hy: (mx[1] - mn[1]) * 0.5, hz: (mx[2] - mn[2]) * 0.5,
      };
    }
    const geom = entry?.mesh?.geometry;
    if (!geom) return null;
    if (!geom.boundingBox) geom.computeBoundingBox();
    const b = geom.boundingBox;
    if (!b) return null;
    return {
      minX: b.min.x, minY: b.min.y, minZ: b.min.z,
      maxX: b.max.x, maxY: b.max.y, maxZ: b.max.z,
      cx: (b.min.x + b.max.x) * 0.5, cy: (b.min.y + b.max.y) * 0.5, cz: (b.min.z + b.max.z) * 0.5,
      hx: (b.max.x - b.min.x) * 0.5, hy: (b.max.y - b.min.y) * 0.5, hz: (b.max.z - b.min.z) * 0.5,
    };
  }

  function buildWorldOBB(partId, entry) {
    const lb = getPartLocalBBox(partId, entry);
    if (!lb) return null;
    const m = entry.mesh;
    const q = m.quaternion;
    const p = m.position;

    const x = q.x, y = q.y, z = q.z, w = q.w;
    const x2 = x + x, y2 = y + y, z2 = z + z;
    const xx = x * x2, xy = x * y2, xz = x * z2;
    const yy = y * y2, yz = y * z2, zz = z * z2;
    const wx = w * x2, wy = w * y2, wz = w * z2;

    const a0x = 1 - (yy + zz), a0y = xy + wz,       a0z = xz - wy;
    const a1x = xy - wz,       a1y = 1 - (xx + zz), a1z = yz + wx;
    const a2x = xz + wy,       a2y = yz - wx,       a2z = 1 - (xx + yy);

    const cx = a0x * lb.cx + a1x * lb.cy + a2x * lb.cz + p.x;
    const cy = a0y * lb.cx + a1y * lb.cy + a2y * lb.cz + p.y;
    const cz = a0z * lb.cx + a1z * lb.cy + a2z * lb.cz + p.z;

    const ex = Math.abs(a0x) * lb.hx + Math.abs(a1x) * lb.hy + Math.abs(a2x) * lb.hz;
    const ey = Math.abs(a0y) * lb.hx + Math.abs(a1y) * lb.hy + Math.abs(a2y) * lb.hz;
    const ez = Math.abs(a0z) * lb.hx + Math.abs(a1z) * lb.hy + Math.abs(a2z) * lb.hz;

    return {
      partId,
      entry,
      cx, cy, cz,
      hx: lb.hx, hy: lb.hy, hz: lb.hz,
      axes: [
        [a0x, a0y, a0z],
        [a1x, a1y, a1z],
        [a2x, a2y, a2z],
      ],
      aabbMinX: cx - ex, aabbMaxX: cx + ex,
      aabbMinY: cy - ey, aabbMaxY: cy + ey,
      aabbMinZ: cz - ez, aabbMaxZ: cz + ez,
    };
  }

  function obbOverlapPenetration(a, b, tol) {
    if (Math.min(a.aabbMaxX, b.aabbMaxX) - Math.max(a.aabbMinX, b.aabbMinX) <= tol) return 0;
    if (Math.min(a.aabbMaxY, b.aabbMaxY) - Math.max(a.aabbMinY, b.aabbMinY) <= tol) return 0;
    if (Math.min(a.aabbMaxZ, b.aabbMaxZ) - Math.max(a.aabbMinZ, b.aabbMinZ) <= tol) return 0;

    const tx = b.cx - a.cx;
    const ty = b.cy - a.cy;
    const tz = b.cz - a.cz;
    const ah = [a.hx, a.hy, a.hz];
    const bh = [b.hx, b.hy, b.hz];

    let minPen = Infinity;

    function testAxis(lx, ly, lz) {
      const lenSq = lx * lx + ly * ly + lz * lz;
      if (lenSq < 1e-10) return true;
      const invLen = 1 / Math.sqrt(lenSq);
      const nx = lx * invLen, ny = ly * invLen, nz = lz * invLen;
      const dist = Math.abs(tx * nx + ty * ny + tz * nz);
      const rA =
        Math.abs(a.axes[0][0] * nx + a.axes[0][1] * ny + a.axes[0][2] * nz) * ah[0] +
        Math.abs(a.axes[1][0] * nx + a.axes[1][1] * ny + a.axes[1][2] * nz) * ah[1] +
        Math.abs(a.axes[2][0] * nx + a.axes[2][1] * ny + a.axes[2][2] * nz) * ah[2];
      const rB =
        Math.abs(b.axes[0][0] * nx + b.axes[0][1] * ny + b.axes[0][2] * nz) * bh[0] +
        Math.abs(b.axes[1][0] * nx + b.axes[1][1] * ny + b.axes[1][2] * nz) * bh[1] +
        Math.abs(b.axes[2][0] * nx + b.axes[2][1] * ny + b.axes[2][2] * nz) * bh[2];
      const pen = rA + rB - dist;
      if (pen <= tol) return false;
      if (pen < minPen) minPen = pen;
      return true;
    }

    for (let i = 0; i < 3; i++) {
      if (!testAxis(a.axes[i][0], a.axes[i][1], a.axes[i][2])) return 0;
    }
    for (let j = 0; j < 3; j++) {
      if (!testAxis(b.axes[j][0], b.axes[j][1], b.axes[j][2])) return 0;
    }
    for (let i = 0; i < 3; i++) {
      const ax = a.axes[i][0], ay = a.axes[i][1], az = a.axes[i][2];
      for (let j = 0; j < 3; j++) {
        const bx = b.axes[j][0], by = b.axes[j][1], bz = b.axes[j][2];
        if (!testAxis(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx)) return 0;
      }
    }
    return minPen === Infinity ? 0 : minPen;
  }

  function triangleCount(mesh) {
    const g = mesh?.geometry;
    if (!g) return 0;
    if (g.index) return Math.floor(g.index.count / 3);
    const pos = g.attributes?.position;
    return pos ? Math.floor(pos.count / 3) : 0;
  }

  function triIntersectsOriginAABB(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, hx, hy, hz) {
    if (Math.min(v0x, v1x, v2x) > hx || Math.max(v0x, v1x, v2x) < -hx) return false;
    if (Math.min(v0y, v1y, v2y) > hy || Math.max(v0y, v1y, v2y) < -hy) return false;
    if (Math.min(v0z, v1z, v2z) > hz || Math.max(v0z, v1z, v2z) < -hz) return false;

    const e0x = v1x - v0x, e0y = v1y - v0y, e0z = v1z - v0z;
    const e1x = v2x - v1x, e1y = v2y - v1y, e1z = v2z - v1z;
    const e2x = v0x - v2x, e2y = v0y - v2y, e2z = v0z - v2z;

    const nx = e0y * e1z - e0z * e1y;
    const ny = e0z * e1x - e0x * e1z;
    const nz = e0x * e1y - e0y * e1x;
    const d = nx * v0x + ny * v0y + nz * v0z;
    const r = Math.abs(nx) * hx + Math.abs(ny) * hy + Math.abs(nz) * hz;
    if (Math.abs(d) > r) return false;

    function axisTest(ax, ay, az) {
      const p0 = ax * v0x + ay * v0y + az * v0z;
      const p1 = ax * v1x + ay * v1y + az * v1z;
      const p2 = ax * v2x + ay * v2y + az * v2z;
      const rad = Math.abs(ax) * hx + Math.abs(ay) * hy + Math.abs(az) * hz;
      if (Math.min(p0, p1, p2) > rad || Math.max(p0, p1, p2) < -rad) return false;
      return true;
    }
    const edges = [[e0x, e0y, e0z], [e1x, e1y, e1z], [e2x, e2y, e2z]];
    for (let i = 0; i < 3; i++) {
      const ex = edges[i][0], ey = edges[i][1], ez = edges[i][2];
      if (!axisTest(0, -ez, ey)) return false;
      if (!axisTest(ez, 0, -ex)) return false;
      if (!axisTest(-ey, ex, 0)) return false;
    }
    return true;
  }

  // Narrow-phase: check if any triangle of complexOBB.entry.mesh intersects targetOBB shrunk by tol
  function meshIntersectsShrunkOBB(complexOBB, targetOBB, tol) {
    const mesh = complexOBB.entry.mesh;
    const geom = mesh?.geometry;
    const posAttr = geom?.attributes?.position;
    if (!posAttr) return true;

    const hx = targetOBB.hx - tol;
    const hy = targetOBB.hy - tol;
    const hz = targetOBB.hz - tol;
    if (hx <= 0 || hy <= 0 || hz <= 0) return false;

    const mq = mesh.quaternion;
    const mp = mesh.position;
    const x = mq.x, y = mq.y, z = mq.z, w = mq.w;
    const x2 = x + x, y2 = y + y, z2 = z + z;
    const xx = x * x2, xy = x * y2, xz = x * z2;
    const yy = y * y2, yz = y * z2, zz = z * z2;
    const wx = w * x2, wy = w * y2, wz = w * z2;
    const m00 = 1 - (yy + zz), m01 = xy - wz,       m02 = xz + wy;
    const m10 = xy + wz,       m11 = 1 - (xx + zz), m12 = yz - wx;
    const m20 = xz - wy,       m21 = yz + wx,       m22 = 1 - (xx + yy);

    const ta0 = targetOBB.axes[0], ta1 = targetOBB.axes[1], ta2 = targetOBB.axes[2];
    const tcx = targetOBB.cx, tcy = targetOBB.cy, tcz = targetOBB.cz;

    function toTargetLocal(idx, out) {
      const lx = posAttr.getX(idx), ly = posAttr.getY(idx), lz = posAttr.getZ(idx);
      const wxp = m00 * lx + m01 * ly + m02 * lz + mp.x - tcx;
      const wyp = m10 * lx + m11 * ly + m12 * lz + mp.y - tcy;
      const wzp = m20 * lx + m21 * ly + m22 * lz + mp.z - tcz;
      out[0] = wxp * ta0[0] + wyp * ta0[1] + wzp * ta0[2];
      out[1] = wxp * ta1[0] + wyp * ta1[1] + wzp * ta1[2];
      out[2] = wxp * ta2[0] + wyp * ta2[1] + wzp * ta2[2];
    }

    const indexAttr = geom.index;
    const count = indexAttr ? indexAttr.count : posAttr.count;
    const stepTris = count > 24000 ? Math.max(1, Math.floor(count / 24000)) : 1;
    const p0 = [0, 0, 0], p1 = [0, 0, 0], p2 = [0, 0, 0];

    for (let i = 0; i + 2 < count; i += 3 * stepTris) {
      const i0 = indexAttr ? indexAttr.getX(i) : i;
      const i1 = indexAttr ? indexAttr.getX(i + 1) : i + 1;
      const i2 = indexAttr ? indexAttr.getX(i + 2) : i + 2;
      toTargetLocal(i0, p0);
      toTargetLocal(i1, p1);
      toTargetLocal(i2, p2);
      if (triIntersectsOriginAABB(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], hx, hy, hz)) {
        return true;
      }
    }
    return false;
  }

  function obbPairCollides(a, b, tol) {
    const pen = obbOverlapPenetration(a, b, tol);
    if (pen <= tol) return false;
    const tA = triangleCount(a.entry.mesh);
    const tB = triangleCount(b.entry.mesh);
    if (tA <= 24 && tB <= 24) return true;
    if (tB > 24 && tA <= 24) return meshIntersectsShrunkOBB(b, a, tol);
    if (tA > 24 && tB <= 24) return meshIntersectsShrunkOBB(a, b, tol);
    return meshIntersectsShrunkOBB(a, b, tol) || meshIntersectsShrunkOBB(b, a, tol);
  }

  function findCollisionsForJoint(targetKey, obbCache) {
    const api = cc();
    const partMeshes = api?.getPartMeshes?.();
    if (!partMeshes) return [];
    const st = animState.get(targetKey);
    if (!st || st.t <= 0.001) return [];

    const jCfg = joints[targetKey];
    const skipStatHinge = !!(jCfg && jCfg.type === 'hinge' && jCfg.pivot === 'front');
    const movingIds = getTargetPartIds(targetKey).filter(id => {
      if (skipStatHinge && isStationaryHingePart(id)) return false;
      const e = partMeshes.get(id);
      return e && e.mesh && e.mesh.visible;
    });
    if (!movingIds.length) return [];

    const movingSet = new Set(movingIds);
    const getOBB = (id) => {
      if (obbCache && obbCache.has(id)) return obbCache.get(id);
      const e = partMeshes.get(id);
      if (!e || !e.mesh || !e.mesh.visible) return null;
      const o = buildWorldOBB(id, e);
      if (obbCache) obbCache.set(id, o);
      return o;
    };

    const hits = [];
    const seenPairs = new Set();
    const jointName = getTargetName(targetKey);
    const reading = formatJointReading(targetKey, st.t);

    for (const mid of movingIds) {
      const mOBB = getOBB(mid);
      if (!mOBB) continue;
      for (const [oid, oEntry] of partMeshes.entries()) {
        if (movingSet.has(oid)) continue;
        if (!oEntry || !oEntry.mesh || !oEntry.mesh.visible) continue;
        const oOBB = getOBB(oid);
        if (!oOBB) continue;
        if (obbPairCollides(mOBB, oOBB, COLLISION_TOL_MM)) {
          const pairKey = mid + '|' + oid;
          if (!seenPairs.has(pairKey)) {
            seenPairs.add(pairKey);
            hits.push({
              jointKey: targetKey,
              jointName,
              movingPartId: mid,
              obstaclePartId: oid,
              obstacleName: getPartName(oid),
              reading,
            });
          }
        }
      }
    }
    return hits;
  }

  function clearCollisionHighlights() {
    const partMeshes = cc()?.getPartMeshes?.();
    if (partMeshes) {
      for (const [id, prev] of savedCollisionMat.entries()) {
        const entry = partMeshes.get(id);
        const mat = entry?.mesh?.material;
        if (mat) {
          if (mat.color) mat.color.setHex(prev.colorHex);
          if (mat.emissive) {
            mat.emissive.setHex(prev.emissiveHex);
            mat.emissiveIntensity = prev.emissiveIntensity;
          }
        }
      }
    }
    savedCollisionMat.clear();
    collidingPartIds.clear();
    activeCollisions = [];
    renderCollisionBanner();
  }

  function applyCollisionHighlights(newHitIds) {
    const partMeshes = cc()?.getPartMeshes?.();
    if (!partMeshes) return;

    for (const id of [...collidingPartIds]) {
      if (!newHitIds.has(id)) {
        const prev = savedCollisionMat.get(id);
        const entry = partMeshes.get(id);
        const mat = entry?.mesh?.material;
        if (prev && mat) {
          if (mat.color) mat.color.setHex(prev.colorHex);
          if (mat.emissive) {
            mat.emissive.setHex(prev.emissiveHex);
            mat.emissiveIntensity = prev.emissiveIntensity;
          }
        }
        savedCollisionMat.delete(id);
        collidingPartIds.delete(id);
      }
    }

    for (const id of newHitIds) {
      const entry = partMeshes.get(id);
      const mat = entry?.mesh?.material;
      if (!mat) continue;
      if (savedEmissive.has(id)) {
        const prevHov = savedEmissive.get(id);
        if (mat.emissive) {
          mat.emissive.setHex(prevHov.hex);
          mat.emissiveIntensity = prevHov.intensity;
        }
        savedEmissive.delete(id);
      }
      if (!savedCollisionMat.has(id)) {
        savedCollisionMat.set(id, {
          colorHex: mat.color ? mat.color.getHex() : 0xcccccc,
          emissiveHex: mat.emissive ? mat.emissive.getHex() : 0x000000,
          emissiveIntensity: mat.emissiveIntensity ?? 1,
        });
      }
      if (mat.color) mat.color.setHex(0xef4444);
      if (mat.emissive) {
        mat.emissive.setHex(0xdc2626);
        mat.emissiveIntensity = 0.45;
      }
      collidingPartIds.add(id);
    }
  }

  function renderCollisionBanner() {
    const el = document.getElementById('ib-collision');
    if (bannerEl) bannerEl.classList.toggle('has-collision', activeCollisions.length > 0);
    if (!el) return;
    if (!activeCollisions.length) {
      el.classList.add('hidden');
      el.textContent = '';
      el.title = '';
      return;
    }
    const first = activeCollisions[0];
    const uniq = [];
    const seen = new Set();
    for (const c of activeCollisions) {
      const key = c.jointName + '↔' + c.obstacleName;
      if (!seen.has(key)) { seen.add(key); uniq.push(c); }
    }
    const extra = uniq.length > 1 ? (' +' + (uniq.length - 1)) : '';
    const txt = 'Collision: ' + first.jointName + ' \u2194 ' + first.obstacleName + ' @ ' + first.reading + extra;
    el.textContent = txt;
    el.title = uniq.map(c => c.jointName + ' \u2194 ' + c.obstacleName + ' @ ' + c.reading).join('\n');
    el.classList.remove('hidden');
  }

  function updateCollisions() {
    if (!active) {
      if (collidingPartIds.size || activeCollisions.length) clearCollisionHighlights();
      return [];
    }
    const obbCache = new Map();
    const allHits = [];
    const hitPartIds = new Set();
    for (const k of Object.keys(joints)) {
      const st = animState.get(k);
      if (!st || st.t <= 0.001) continue;
      const hits = findCollisionsForJoint(k, obbCache);
      for (const h of hits) {
        allHits.push(h);
        hitPartIds.add(h.movingPartId);
        hitPartIds.add(h.obstaclePartId);
      }
    }
    activeCollisions = allHits;
    applyCollisionHighlights(hitPartIds);
    renderCollisionBanner();
    return allHits;
  }

  function findContactStopT(targetKey, safeT, collidingT) {
    let lo = safeT;
    let hi = collidingT;
    const st = ensureAnimState(targetKey);
    for (let i = 0; i < 6; i++) {
      const mid = (lo + hi) * 0.5;
      st.t = mid;
      applyJointTransform(targetKey, mid);
      const hits = findCollisionsForJoint(targetKey, null);
      if (hits.length) hi = mid;
      else lo = mid;
    }
    const stopT = clamp01(hi);
    st.t = stopT;
    applyJointTransform(targetKey, stopT);
    return stopT;
  }

  // ---- Animation Tick & Joint Control ----
  function tick() {
    const partMeshes = cc()?.getPartMeshes?.();
    const now = performance.now();
    let anyChanged = false;

    for (const k of Object.keys(joints)) {
      const st = animState.get(k);
      if (!st) continue;

      // Detect if rebuildScene() replaced mesh instances underneath us and re-apply transform!
      if (partMeshes && st.t > 0.0005) {
        const pids = getTargetPartIds(k);
        for (const id of pids) {
          const entry = partMeshes.get(id);
          const rec = appliedMeshRefs.get(id);
          if (entry && entry.mesh && (!rec || rec.mesh !== entry.mesh)) {
            applyJointTransform(k, st.t);
            anyChanged = true;
            break;
          }
        }
      }

      if (!st.animating) continue;

      const dur = Math.max(1, st.animDurMs || ANIM_DURATION_MS);
      const u = Math.min(1, Math.max(0, (now - st.animStartMs) / dur));
      const prevT = st.t;
      const nextT = clamp01(st.animFrom + (st.animTo - st.animFrom) * easeInOutCubic(u));

      st.t = nextT;
      applyJointTransform(k, nextT);
      anyChanged = true;

      if (stopAtContact && active && nextT > 0.001) {
        const movingOutward = Math.abs(st.animTo - prevT) > 0.0005 && (
          (st.animTo > st.animFrom) || (nextT > 0.002)
        );
        if (movingOutward) {
          const hits = findCollisionsForJoint(k, null);
          if (hits.length) {
            const prevWasClear = (() => {
              st.t = prevT;
              applyJointTransform(k, prevT);
              const prevHits = findCollisionsForJoint(k, null);
              st.t = nextT;
              applyJointTransform(k, nextT);
              return prevHits.length === 0;
            })();
            if (prevWasClear) {
              const stopT = findContactStopT(k, prevT, nextT);
              st.t = stopT;
              st.targetT = stopT;
              st.animating = false;
              st.open = stopT > 0.5;
              st.stoppedByCollision = true;
              continue;
            }
          }
        }
      }

      if (u >= 1) {
        st.t = st.animTo;
        st.animating = false;
        applyJointTransform(k, st.t);
      }
    }

    if (anyChanged && active) {
      updateCollisions();
    }
  }

  function setJointOpen(targetKey, open, forceApply) {
    if (!joints[targetKey]) return false;
    const st = ensureAnimState(targetKey);
    const target = open ? 1 : 0;
    st.open = !!open;
    st.targetT = target;
    st.stoppedByCollision = false;
    const delta = Math.abs(target - st.t);
    if (delta > 0.0005) {
      st.animFrom = st.t;
      st.animTo = target;
      st.animStartMs = performance.now();
      st.animDurMs = Math.max(120, Math.round(ANIM_DURATION_MS * Math.min(1, delta)));
      st.animating = true;
    } else {
      st.t = target;
      st.animating = false;
      if (forceApply) applyJointTransform(targetKey, target);
    }
    return true;
  }

  function setJointProgress(targetKey, t) {
    if (!joints[targetKey]) return false;
    const st = ensureAnimState(targetKey);
    const clamped = clamp01(Number(t) || 0);
    st.t = clamped;
    st.targetT = clamped;
    st.open = clamped > 0.5;
    st.animating = false;
    st.stoppedByCollision = false;
    applyJointTransform(targetKey, clamped);
    if (active) updateCollisions();
    return true;
  }

  function toggleJointOpen(targetKey) {
    if (!joints[targetKey]) return false;
    const st = ensureAnimState(targetKey);
    const nextOpen = st.animating ? !st.open : !(st.t > 0.5);
    setJointOpen(targetKey, nextOpen, true);
    return nextOpen;
  }

  function openAll() {
    if (!Object.keys(joints).length) syncFromState();
    cancelActiveDrag();
    for (const k of Object.keys(joints)) {
      setJointOpen(k, true, true);
    }
    if (active) updateCollisions();
  }

  function closeAll() {
    cancelActiveDrag();
    for (const k of Object.keys(joints)) {
      setJointOpen(k, false, true);
    }
    if (active) updateCollisions();
  }

  function getJointProgress(targetKey) {
    const st = animState.get(targetKey);
    return st ? st.t : 0;
  }

  // ---- CC-166: Scene capture / restore of joint positions ----
  // Snapshot shape: { joints: { [targetKey]: t } } with t = normalized 0..1 progress
  // (hinge open fraction, drawer slide extension). Keys are the stable joint keys
  // ("a:<assemblyId>" / "p:<partId>") used by scene_meta.joints.
  function ensureJointsSynced() {
    if (!Object.keys(joints).length) { try { syncFromState(); } catch (_) {} }
  }

  function captureJoints() {
    ensureJointsSynced();
    const out = {};
    for (const k of Object.keys(joints)) {
      const st = animState.get(k);
      // If a joint is mid-animation, record where it is heading (the user's intent).
      let t = st ? (st.animating ? st.animTo : st.t) : 0;
      t = clamp01(Number(t) || 0);
      if (t < 0.0005) t = 0;
      out[k] = Math.round(t * 1e6) / 1e6;
    }
    return { joints: out };
  }

  function jointValueOf(v) {
    if (typeof v === 'number' && Number.isFinite(v)) return clamp01(v);
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (v && typeof v === 'object') {
      for (const f of ['t', 'value', 'progress']) {
        if (typeof v[f] === 'number' && Number.isFinite(v[f])) return clamp01(v[f]);
      }
      if (typeof v.open === 'boolean') return v.open ? 1 : 0;
    }
    return null;
  }

  // Accepts null / undefined / {} (= everything closed), { joints: {...} },
  // { values: {...} }, or a flat { [key]: t | {t} } map. Definition objects from
  // scene_meta.joints (which carry a "type") are ignored, never read as positions.
  function normalizeJointSnapshot(snapshot) {
    const out = {};
    if (!snapshot || typeof snapshot !== 'object') return out;
    let src = snapshot;
    if (snapshot.joints && typeof snapshot.joints === 'object') src = snapshot.joints;
    else if (snapshot.values && typeof snapshot.values === 'object') src = snapshot.values;
    for (const [k, v] of Object.entries(src)) {
      if (v && typeof v === 'object' && typeof v.type === 'string' && v.t === undefined && v.value === undefined && v.progress === undefined) continue;
      const t = jointValueOf(v);
      if (t != null) out[k] = t;
    }
    return out;
  }

  function driveJointTo(targetKey, target, immediate) {
    const st = ensureAnimState(targetKey);
    target = clamp01(target);
    st.targetT = target;
    st.open = target > 0.5;
    st.stoppedByCollision = false;
    if (immediate || Math.abs(target - st.t) <= 0.0005) {
      st.t = target;
      st.animating = false;
      applyJointTransform(targetKey, target);
    } else {
      st.animFrom = st.t;
      st.animTo = target;
      st.animStartMs = performance.now();
      st.animDurMs = Math.max(120, Math.round(ANIM_DURATION_MS * Math.min(1, Math.abs(target - st.t))));
      st.animating = true;
    }
  }

  // Restore a saved joint snapshot. Joints missing from the snapshot (or every joint
  // when the snapshot is null/empty) go back to 0 = closed / home. Works whether
  // Interact mode is ON or OFF. opts.immediate applies instantly instead of gliding.
  function restoreJoints(snapshot, opts) {
    ensureJointsSynced();
    try { cancelActiveDrag(); } catch (_) {}
    const immediate = !!(opts && opts.immediate);
    const map = normalizeJointSnapshot(snapshot);
    for (const k of Object.keys(joints)) {
      const want = Object.prototype.hasOwnProperty.call(map, k) ? map[k] : 0;
      driveJointTo(k, want, immediate);
    }
    if (immediate) {
      applyAllTransforms();
      if (active) updateCollisions();
    }
    return captureJoints();
  }

  function jointsSettled() {
    for (const k of Object.keys(joints)) {
      const st = animState.get(k);
      if (st && st.animating) return false;
    }
    return true;
  }

  // ---- Hover Highlighting & Tooltip ----
  function clearHoverHighlight() {
    const partMeshes = cc()?.getPartMeshes?.();
    if (partMeshes) {
      for (const [id, prev] of savedEmissive.entries()) {
        if (collidingPartIds.has(id)) continue;
        const entry = partMeshes.get(id);
        if (entry && entry.mesh?.material?.emissive) {
          entry.mesh.material.emissive.setHex(prev.hex);
          entry.mesh.material.emissiveIntensity = prev.intensity;
        }
      }
    }
    savedEmissive.clear();
    hoveredKey = null;
    if (tooltipEl && !dragState) tooltipEl.classList.add('hidden');
    const dom = cc()?.renderer?.domElement;
    if (dom && !dragState) dom.style.cursor = '';
  }

  function positionTooltip(clientX, clientY) {
    if (!tooltipEl) return;
    const wrap = document.getElementById('viewport-wrap');
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const x = Math.min(rect.width - 200, Math.max(12, clientX - rect.left + 14));
    const y = Math.min(rect.height - 42, Math.max(12, clientY - rect.top - 36));
    tooltipEl.style.left = x + 'px';
    tooltipEl.style.top = y + 'px';
  }

  function setHoverHighlight(targetKey, clientX, clientY) {
    if (hoveredKey !== targetKey) {
      clearHoverHighlight();
      hoveredKey = targetKey;
      const partMeshes = cc()?.getPartMeshes?.();
      if (partMeshes && targetKey) {
        const ids = getTargetPartIds(targetKey);
        for (const id of ids) {
          if (collidingPartIds.has(id)) continue;
          const entry = partMeshes.get(id);
          const mat = entry?.mesh?.material;
          if (mat && mat.emissive) {
            savedEmissive.set(id, { hex: mat.emissive.getHex(), intensity: mat.emissiveIntensity ?? 1 });
            mat.emissive.setHex(0x2563eb);
            mat.emissiveIntensity = 0.28;
          }
        }
      }
    }
    const dom = cc()?.renderer?.domElement;
    if (dom && !dragState) dom.style.cursor = targetKey ? 'grab' : '';
    if (targetKey && tooltipEl) {
      const st = animState.get(targetKey);
      const isOpen = !!(st && st.t > 0.5);
      const cfg = joints[targetKey];
      const kindLbl = cfg?.type === 'hinge' ? 'Hinge' : 'Drawer';
      const name = getTargetName(targetKey);
      const reading = st && st.t > 0.005 ? (' · ' + formatJointReading(targetKey, st.t)) : '';
      tooltipEl.classList.remove('it-dragging', 'it-colliding');
      tooltipEl.innerHTML =
        '<strong>' + escapeHtml(name) + '</strong> ' +
        '<span class="it-kind">' + kindLbl + escapeHtml(reading) + '</span>' +
        ' · Drag or click to ' + (isOpen ? 'close' : 'open');
      tooltipEl.classList.remove('hidden');
      positionTooltip(clientX, clientY);
    }
  }

  function updateDragTooltip(clientX, clientY, targetKey, t) {
    if (!tooltipEl) return;
    const name = getTargetName(targetKey);
    const reading = formatJointReading(targetKey, t);
    const jointHits = activeCollisions.filter(c => c.jointKey === targetKey);
    const isHit = jointHits.length > 0;
    tooltipEl.classList.add('it-dragging');
    tooltipEl.classList.toggle('it-colliding', isHit);
    tooltipEl.innerHTML =
      '<strong>' + escapeHtml(name) + '</strong> ' +
      '<span class="it-val">' + escapeHtml(reading) + '</span>' +
      (isHit ? (' <span class="it-hit">Collision: ' + escapeHtml(jointHits[0].obstacleName) + '</span>') : '');
    tooltipEl.classList.remove('hidden');
    positionTooltip(clientX, clientY);
  }

  function findJointKeyForPartId(partId) {
    if (!partId) return null;
    const h = cc()?.getHierarchy?.();
    let cur = 'p:' + partId;
    let guard = 0;
    while (cur && guard++ < 50) {
      if (joints[cur]) return cur;
      cur = h && h.hierParent ? h.hierParent(cur) : null;
    }
    return null;
  }

  function getPointerRay(e) {
    const api = cc();
    if (!api || !api.renderer || !api.camera || !api.THREE) return null;
    if (!raycaster) raycaster = new api.THREE.Raycaster();
    const dom = api.renderer.domElement;
    const rect = dom.getBoundingClientRect();
    const ndc = new api.THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    raycaster.setFromCamera(ndc, api.camera);
    return raycaster;
  }

  function pickJointHitAtEvent(e) {
    const api = cc();
    if (!api || !api.renderer || !api.camera || !api.THREE) return null;
    const partMeshes = api.getPartMeshes ? api.getPartMeshes() : null;
    if (!partMeshes || !partMeshes.size) return null;
    const rc = getPointerRay(e);
    if (!rc) return null;
    const meshes = [];
    for (const entry of partMeshes.values()) {
      if (entry.mesh && entry.mesh.visible) meshes.push(entry.mesh);
    }
    const hits = rc.intersectObjects(meshes, false);
    if (!hits.length) return null;
    for (const hit of hits) {
      const pid = hit.object?.userData?.partId;
      const jk = findJointKeyForPartId(pid);
      if (jk) return { targetKey: jk, point: hit.point.clone(), partId: pid };
    }
    return null;
  }

  function pickJointAtEvent(e) {
    const hit = pickJointHitAtEvent(e);
    return hit ? hit.targetKey : null;
  }

  function projectWorldToClient(pt) {
    const api = cc();
    if (!api || !api.camera || !api.renderer) return null;
    const rect = api.renderer.domElement.getBoundingClientRect();
    const v = pt.clone().project(api.camera);
    return {
      x: rect.left + (v.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-v.y * 0.5 + 0.5) * rect.height,
    };
  }

  // ---- Direct Click-and-Drag Motion ----
  function cancelActiveDrag() {
    if (!dragState) return;
    const api = cc();
    if (api?.controls) api.controls.enabled = dragState.prevControlsEnabled;
    const dom = api?.renderer?.domElement;
    if (dom) {
      dom.style.cursor = '';
      try { dom.releasePointerCapture(dragState.pointerId); } catch (_) {}
    }
    window.removeEventListener('pointermove', onDragPointerMove, true);
    window.removeEventListener('pointerup', onDragPointerUp, true);
    window.removeEventListener('pointercancel', onDragPointerUp, true);
    dragState = null;
    if (tooltipEl) {
      tooltipEl.classList.remove('it-dragging', 'it-colliding');
      tooltipEl.classList.add('hidden');
    }
  }

  function onCanvasPointerDown(e) {
    if (!active || e.button !== 0) return;
    const dom = cc()?.renderer?.domElement;
    if (!dom || e.target !== dom) return;
    const hit = pickJointHitAtEvent(e);
    if (!hit) return;

    const api = cc();
    const THREE = api?.THREE;
    const cfg = joints[hit.targetKey];
    if (!THREE || !cfg) return;

    e.stopPropagation();
    e.stopImmediatePropagation();
    e.preventDefault();

    const prevControlsEnabled = api.controls ? api.controls.enabled : true;
    if (api.controls) api.controls.enabled = false;

    const st = ensureAnimState(hit.targetKey);
    st.animating = false;

    const camDir = new THREE.Vector3();
    api.camera.getWorldDirection(camDir);
    const p0 = hit.point.clone();

    const ds = {
      targetKey: hit.targetKey,
      cfg,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startT: st.t,
      lastSafeT: st.t,
      moved: false,
      prevControlsEnabled,
      p0,
      useScreenFallback: false,
      screenDirX: 0,
      screenDirY: 0,
    };

    if (cfg.type === 'slide') {
      const dir = dirVector(cfg.dir || '-y').normalize();
      ds.dir = dir;
      ds.distanceMm = cfg.distanceMm || 300;
      const binormal = new THREE.Vector3().crossVectors(dir, camDir);
      if (binormal.lengthSq() > 0.0025) {
        const planeNormal = new THREE.Vector3().crossVectors(binormal, dir).normalize();
        ds.dragPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(planeNormal, p0);
      } else {
        ds.useScreenFallback = true;
      }
      const s0 = projectWorldToClient(p0);
      const s1 = projectWorldToClient(p0.clone().addScaledVector(dir, 100));
      if (s0 && s1) {
        ds.screenDirX = (s1.x - s0.x) / 100;
        ds.screenDirY = (s1.y - s0.y) / 100;
      }
    } else if (cfg.type === 'hinge') {
      const hp = getHingeParams(hit.targetKey);
      if (!hp) {
        if (api.controls) api.controls.enabled = prevControlsEnabled;
        return;
      }
      ds.pivot = hp.pivot;
      ds.axis = hp.axis;
      ds.sign = hp.sign;
      ds.maxAngleRad = hp.maxAngleRad;
      const projScalar = p0.clone().sub(hp.pivot).dot(hp.axis);
      ds.pivotProj = hp.pivot.clone().addScaledVector(hp.axis, projScalar);
      ds.r0 = p0.clone().sub(ds.pivotProj);
      ds.lastR = ds.r0.clone();
      ds.accumSignedRad = 0;

      const axisDotCam = Math.abs(camDir.dot(hp.axis));
      if (axisDotCam >= 0.18 && ds.r0.length() > 15) {
        ds.rotPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(hp.axis, p0);
      } else {
        ds.useScreenFallback = true;
      }
      const radVec = ds.r0.length() > 15 ? ds.r0.clone() : new THREE.Vector3(hp.bbox.cx, hp.bbox.cy, hp.bbox.cz).sub(hp.pivot);
      const radLen = Math.max(radVec.length(), 150);
      const tangent = new THREE.Vector3().crossVectors(hp.axis, radVec).normalize().multiplyScalar(hp.sign);
      const s0 = projectWorldToClient(p0);
      const s1 = projectWorldToClient(p0.clone().addScaledVector(tangent, 100));
      ds.radiusMm = radLen;
      if (s0 && s1) {
        ds.screenDirX = (s1.x - s0.x) / 100;
        ds.screenDirY = (s1.y - s0.y) / 100;
      }
    }

    dragState = ds;
    if (dom) {
      dom.style.cursor = 'grabbing';
      try { dom.setPointerCapture(e.pointerId); } catch (_) {}
    }

    window.addEventListener('pointermove', onDragPointerMove, true);
    window.addEventListener('pointerup', onDragPointerUp, true);
    window.addEventListener('pointercancel', onDragPointerUp, true);
  }

  function computeDragCandidateT(e, ds) {
    const api = cc();
    const THREE = api?.THREE;
    if (!THREE) return ds.startT;
    const dx = e.clientX - ds.startClientX;
    const dy = e.clientY - ds.startClientY;

    if (ds.cfg.type === 'slide') {
      let deltaMm = null;
      if (!ds.useScreenFallback && ds.dragPlane) {
        const rc = getPointerRay(e);
        const hitPt = new THREE.Vector3();
        if (rc && rc.ray.intersectPlane(ds.dragPlane, hitPt)) {
          deltaMm = hitPt.sub(ds.p0).dot(ds.dir);
        }
      }
      if (deltaMm === null || !Number.isFinite(deltaMm)) {
        const lenSq = ds.screenDirX * ds.screenDirX + ds.screenDirY * ds.screenDirY;
        deltaMm = lenSq > 1e-6 ? ((dx * ds.screenDirX + dy * ds.screenDirY) / lenSq) : (dy * 1.5);
      }
      return clamp01(ds.startT + deltaMm / ds.distanceMm);
    }

    if (ds.cfg.type === 'hinge') {
      if (!ds.useScreenFallback && ds.rotPlane) {
        const rc = getPointerRay(e);
        const hitPt = new THREE.Vector3();
        if (rc && rc.ray.intersectPlane(ds.rotPlane, hitPt)) {
          const rCur = hitPt.sub(ds.pivotProj);
          if (rCur.lengthSq() > 25) {
            const cross = new THREE.Vector3().crossVectors(ds.lastR, rCur);
            const sinA = cross.dot(ds.axis);
            const cosA = ds.lastR.dot(rCur);
            const stepRad = Math.atan2(sinA, cosA);
            if (Math.abs(stepRad) < 1.2) {
              ds.accumSignedRad += stepRad * ds.sign;
              ds.lastR.copy(rCur);
            }
            return clamp01(ds.startT + ds.accumSignedRad / ds.maxAngleRad);
          }
        }
      }
      const lenSq = ds.screenDirX * ds.screenDirX + ds.screenDirY * ds.screenDirY;
      const arcMm = lenSq > 1e-6 ? ((dx * ds.screenDirX + dy * ds.screenDirY) / lenSq) : (dx * 1.5);
      const deltaRad = arcMm / (ds.radiusMm || 200);
      return clamp01(ds.startT + deltaRad / ds.maxAngleRad);
    }

    return ds.startT;
  }

  function onDragPointerMove(e) {
    if (!dragState) return;
    const ds = dragState;
    const distPx = Math.hypot(e.clientX - ds.startClientX, e.clientY - ds.startClientY);
    if (!ds.moved && distPx < DRAG_THRESHOLD_PX) return;

    ds.moved = true;
    const st = ensureAnimState(ds.targetKey);
    st.animating = false;

    let candT = computeDragCandidateT(e, ds);
    const prevT = st.t;

    st.t = candT;
    applyJointTransform(ds.targetKey, candT);

    if (stopAtContact && candT > 0.001) {
      const hits = findCollisionsForJoint(ds.targetKey, null);
      if (hits.length) {
        const movingAway = Math.abs(candT - ds.lastSafeT) < Math.abs(prevT - ds.lastSafeT);
        if (!movingAway) {
          candT = findContactStopT(ds.targetKey, ds.lastSafeT, candT);
        }
      } else {
        ds.lastSafeT = candT;
      }
    } else if (candT <= 0.001) {
      ds.lastSafeT = candT;
    }

    st.t = candT;
    st.targetT = candT;
    st.open = candT > 0.5;
    updateCollisions();
    updateDragTooltip(e.clientX, e.clientY, ds.targetKey, st.t);

    const name = getTargetName(ds.targetKey);
    const reading = formatJointReading(ds.targetKey, st.t);
    const hitNote = activeCollisions.some(c => c.jointKey === ds.targetKey) ? ' · COLLISION' : '';
    cc()?.setHint?.('Dragging ' + name + ': ' + reading + hitNote + ' · Release to stop here · Esc to exit Interact');
  }

  function onDragPointerUp(e) {
    if (!dragState) return;
    const ds = dragState;
    const wasMoved = ds.moved;
    const jk = ds.targetKey;
    cancelActiveDrag();

    if (!wasMoved) {
      const opened = toggleJointOpen(jk);
      setHoverHighlight(jk, e.clientX, e.clientY);
      const name = getTargetName(jk);
      cc()?.setHint?.((opened ? 'Opened ' : 'Closed ') + name + ' · Drag to position or click to ' + (opened ? 'close' : 'open') + ' · Esc to exit Interact');
    } else {
      const st = animState.get(jk);
      const name = getTargetName(jk);
      const reading = formatJointReading(jk, st ? st.t : 0);
      setHoverHighlight(jk, e.clientX, e.clientY);
      cc()?.setHint?.(name + ' at ' + reading + ' · Drag to adjust or click to ' + (st && st.t > 0.5 ? 'close' : 'open') + ' · Esc to exit Interact');
    }
  }

  let windowDragWired = false;
  function wireCanvasPointerEvents() {
    if (!windowDragWired) {
      windowDragWired = true;
      window.addEventListener('pointerdown', onCanvasPointerDown, true);
    }
  }

  function handlePointerMove(e) {
    if (!active) return false;
    if (dragState) return true;
    if (e.buttons !== 0) {
      clearHoverHighlight();
      return true;
    }
    const jk = pickJointAtEvent(e);
    if (jk) setHoverHighlight(jk, e.clientX, e.clientY);
    else clearHoverHighlight();
    return true;
  }

  function handlePointerUp(e) {
    if (!active) return false;
    if (dragState) return true;
    const jk = pickJointAtEvent(e);
    if (jk) {
      const opened = toggleJointOpen(jk);
      setHoverHighlight(jk, e.clientX, e.clientY);
      const name = getTargetName(jk);
      cc()?.setHint?.((opened ? 'Opened ' : 'Closed ') + name + ' · Drag to position or click to ' + (opened ? 'close' : 'open') + ' · Esc to exit Interact');
    }
    return true;
  }

  // ---- Banner & Button UI ----
  function setStopAtContact(val) {
    stopAtContact = !!val;
    const btn = document.getElementById('ib-stop-contact');
    if (btn) {
      btn.classList.toggle('active', stopAtContact);
      btn.setAttribute('aria-pressed', stopAtContact ? 'true' : 'false');
    }
  }

  function ensureViewportOverlay() {
    const wrap = document.getElementById('viewport-wrap');
    if (!wrap) return;
    if (!bannerEl) {
      bannerEl = document.createElement('div');
      bannerEl.id = 'interact-banner';
      bannerEl.className = 'interact-banner hidden';
      bannerEl.innerHTML =
        '<span class="ib-dot"></span>' +
        '<span class="ib-text">Interact Mode</span>' +
        '<span id="ib-count" class="ib-count">0 joints</span>' +
        '<span id="ib-collision" class="ib-collision hidden" title=""></span>' +
        '<button type="button" id="ib-stop-contact" class="ib-btn ib-toggle" aria-pressed="false" title="Stop at contact: halt doors and drawers when they collide with another part">Stop</button>' +
        '<button type="button" id="ib-open-all" class="ib-btn">Open All</button>' +
        '<button type="button" id="ib-close-all" class="ib-btn">Close All</button>' +
        '<button type="button" id="ib-autodetect" class="ib-btn">Auto-Detect</button>' +
        '<button type="button" id="ib-exit" class="ib-btn ib-exit">Exit</button>';
      const modeBar = document.getElementById('cv-mode-bar');
      (modeBar || wrap).appendChild(bannerEl);
      bannerEl.addEventListener('pointerdown', (e) => e.stopPropagation());
      bannerEl.querySelector('#ib-stop-contact').onclick = () => setStopAtContact(!stopAtContact);
      bannerEl.querySelector('#ib-open-all').onclick = () => openAll();
      bannerEl.querySelector('#ib-close-all').onclick = () => closeAll();
      bannerEl.querySelector('#ib-autodetect').onclick = () => autoDetectDoorsAndDrawers();
      bannerEl.querySelector('#ib-exit').onclick = () => setActive(false);
    }
    if (!tooltipEl) {
      tooltipEl = document.createElement('div');
      tooltipEl.id = 'interact-tooltip';
      tooltipEl.className = 'interact-tooltip hidden';
      wrap.appendChild(tooltipEl);
    }
  }

  function updateBannerCounts() {
    const el = document.getElementById('ib-count');
    if (!el) return;
    const n = Object.keys(joints).length;
    el.textContent = n === 1 ? '1 joint' : (n + ' joints');
  }

  function setActive(val) {
    const next = !!val;
    if (next === active) return;
    active = next;
    ensureViewportOverlay();
    wireCanvasPointerEvents();
    const btn = document.getElementById('btn-interact');
    if (btn) {
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (bannerEl) bannerEl.classList.toggle('hidden', !active);
    updateBannerCounts();

    if (active) {
      cc()?.clearSelection?.();
      updateCollisions();
      const count = Object.keys(joints).length;
      if (count === 0) {
        cc()?.setHint?.('Interact Mode: No joints yet — click Auto-Detect above or add a Hinge/Drawer in the Inspector.');
      } else {
        cc()?.setHint?.('Interact Mode: Drag any door or drawer by hand, or click to toggle open/close · Esc to exit.');
      }
    } else {
      cancelActiveDrag();
      clearHoverHighlight();
      clearCollisionHighlights();
      closeAll();
      cc()?.setHint?.('Exited Interact Mode — parts returned to CAD rest position.');
    }
  }

  function toggle() { setActive(!active); }
  function isActive() { return active; }

  // ---- Auto-Detect Doors & Drawers ----
  function normalizeDrawerPrefix(name) {
    let s = String(name || '').trim();
    // Strip " - Left Side", " - Right Side", " - Front Box", " - Back Box", " - Bottom (6mm)", etc.
    s = s.replace(/\s*[-–—]\s*(left\s*side|right\s*side|front\s*box|back\s*box|bottom.*|side.*|back.*|front.*|pull|handle|knob|face)$/i, '');
    // Strip trailing " Front", " Pull", " Handle", " Knob", " Box", " Face"
    s = s.replace(/\s+(front|pull|handle|knob|box|face|back|bottom)$/i, '');
    return s.trim();
  }

  function normalizeDoorPrefix(name) {
    let s = String(name || '').trim();
    s = s.replace(/\s*[-–—]?\s*(swing\s*door|cabinet\s*door|door\s*pull|door\s*handle|door\s*knob|door|pull|handle|knob|lid|flap)$/i, '');
    return s.trim();
  }

  function inferHingeSide(name, bbox, sceneBox) {
    const low = String(name || '').toLowerCase();
    if (/\b(lid|flap|top\s*hinge|lift)\b/.test(low)) return 'top';
    if (/\b(drop|bottom\s*hinge|tilt)\b/.test(low)) return 'bottom';
    if (/\bleft\b/.test(low)) return 'left';
    if (/\bright\b/.test(low)) return 'right';
    if (bbox && sceneBox) {
      return bbox.cx < sceneBox.cx ? 'left' : 'right';
    }
    return 'left';
  }

  function autoDetectDoorsAndDrawers() {
    const api = cc();
    const st = api?.getState?.();
    const h = api?.getHierarchy?.();
    if (!st || !st.parts || !st.parts.length || !h) {
      api?.showToast?.('No parts in scene to detect.', true);
      return { hinges: 0, slides: 0 };
    }

    const sceneBox = computeSceneBBox();
    let hingesAdded = 0;
    let slidesAdded = 0;
    const assignedPartIds = new Set();

    // 1. Check existing assemblies named Door / Lid / Flap / Drawer
    for (const asm of (h.hier.assemblies || [])) {
      const aKey = h.ak(asm.id);
      const ids = h.hierSubtreePartIds(aKey);
      if (!ids.length) continue;
      if (/drawer/i.test(asm.name)) {
        const bbox = computeCombinedBBox(ids);
        const dir = (sceneBox && bbox && bbox.cy > sceneBox.cy + sceneBox.dy * 0.25) ? '+y' : '-y';
        const dist = defaultSlideDistanceMm(aKey, dir);
        joints[aKey] = { type: 'slide', dir, distanceMm: dist };
        if (!animState.has(aKey)) animState.set(aKey, { open: false, t: 0, lastMs: performance.now() });
        ids.forEach(id => assignedPartIds.add(id));
        slidesAdded++;
      } else if (/door|lid|flap/i.test(asm.name)) {
        const bbox = computeCombinedBBox(ids);
        const side = inferHingeSide(asm.name, bbox, sceneBox);
        joints[aKey] = { type: 'hinge', side, angleDeg: 95, flip: false };
        if (!animState.has(aKey)) animState.set(aKey, { open: false, t: 0, lastMs: performance.now() });
        ids.forEach(id => assignedPartIds.add(id));
        hingesAdded++;
      }
    }

    // Helper to create an assembly silently (without opening inline rename)
    function createAssemblySilent(name, memberPartIds) {
      // Reuse existing assembly with same name if present
      let asm = (h.hier.assemblies || []).find(a => a.name.toLowerCase() === name.toLowerCase());
      if (!asm) {
        const id = 'asm' + Date.now().toString(36) + Math.floor(Math.random() * 1e5).toString(36);
        asm = { id, name, parentId: null };
        h.hier.assemblies.push(asm);
      }
      const aKey = h.ak(asm.id);
      for (const pid of memberPartIds) {
        h.hier.parents[h.pk(pid)] = aKey;
      }
      return aKey;
    }

    // 2. Group remaining drawer parts by normalized drawer prefix
    const drawerGroups = new Map(); // normPrefix -> { label, partIds[] }
    for (const p of st.parts) {
      if (assignedPartIds.has(p.id)) continue;
      if (!/drawer/i.test(p.name)) continue;
      const prefix = normalizeDrawerPrefix(p.name) || p.name;
      const norm = prefix.toLowerCase();
      if (!drawerGroups.has(norm)) drawerGroups.set(norm, { label: prefix, partIds: [] });
      drawerGroups.get(norm).partIds.push(p.id);
    }

    for (const grp of drawerGroups.values()) {
      let targetKey;
      if (grp.partIds.length > 1) {
        targetKey = createAssemblySilent(grp.label, grp.partIds);
      } else {
        targetKey = h.pk(grp.partIds[0]);
      }
      const bbox = computeCombinedBBox(grp.partIds);
      const dir = (sceneBox && bbox && bbox.cy > sceneBox.cy + sceneBox.dy * 0.25) ? '+y' : '-y';
      const dist = defaultSlideDistanceMm(targetKey, dir);
      joints[targetKey] = { type: 'slide', dir, distanceMm: dist };
      ensureAnimState(targetKey);
      grp.partIds.forEach(id => assignedPartIds.add(id));
      slidesAdded++;
    }

    // 3. Detect remaining door / lid / flap parts (+ companion pulls/handles/knobs)
    const doorLeaves = [];
    const doorHardware = [];
    for (const p of st.parts) {
      if (assignedPartIds.has(p.id)) continue;
      if (/door|lid|flap/i.test(p.name)) {
        if (/(pull|handle|knob)/i.test(p.name)) doorHardware.push(p);
        else doorLeaves.push(p);
      }
    }

    for (const leaf of doorLeaves) {
      if (assignedPartIds.has(leaf.id)) continue;
      const prefix = normalizeDoorPrefix(leaf.name);
      const members = [leaf.id];
      // Match companion pull/handle/knob by prefix or X/Z overlap
      for (const hw of doorHardware) {
        if (assignedPartIds.has(hw.id)) continue;
        const hwPrefix = normalizeDoorPrefix(hw.name);
        const prefixMatch = prefix && hwPrefix && prefix.toLowerCase() === hwPrefix.toLowerCase();
        let spatialMatch = false;
        if (!prefixMatch && leaf.bbox_min && leaf.bbox_max && hw.bbox_min && hw.bbox_max) {
          const hwCx = (hw.bbox_min[0] + hw.bbox_max[0]) * 0.5;
          const hwCz = (hw.bbox_min[2] + hw.bbox_max[2]) * 0.5;
          const pad = 25;
          spatialMatch =
            hwCx >= leaf.bbox_min[0] - pad && hwCx <= leaf.bbox_max[0] + pad &&
            hwCz >= leaf.bbox_min[2] - pad && hwCz <= leaf.bbox_max[2] + pad;
        }
        if (prefixMatch || spatialMatch) {
          members.push(hw.id);
          assignedPartIds.add(hw.id);
        }
      }
      assignedPartIds.add(leaf.id);

      let targetKey;
      if (members.length > 1) {
        const asmName = prefix ? (prefix + ' Door') : leaf.name;
        targetKey = createAssemblySilent(asmName, members);
      } else {
        targetKey = h.pk(leaf.id);
      }
      const bbox = computeCombinedBBox(members);
      const side = inferHingeSide(leaf.name, bbox, sceneBox);
      joints[targetKey] = { type: 'hinge', side, angleDeg: 95, flip: false };
      ensureAnimState(targetKey);
      hingesAdded++;
    }

    if (hingesAdded === 0 && slidesAdded === 0) {
      api.showToast?.('No parts or subparts named Door / Drawer / Lid found.', true);
      return { hinges: 0, slides: 0 };
    }

    h.hierSave();
    saveJoints();
    api.renderPartsList?.();
    api.renderInspector?.();
    updateBannerCounts();

    const partsMsg = [];
    if (hingesAdded) partsMsg.push(hingesAdded + ' hinge' + (hingesAdded === 1 ? '' : 's'));
    if (slidesAdded) partsMsg.push(slidesAdded + ' drawer slide' + (slidesAdded === 1 ? '' : 's'));
    api.showToast?.('Auto-detected ' + partsMsg.join(' & ') + ' — click Interact to test!');
    return { hinges: hingesAdded, slides: slidesAdded };
  }

  // ---- Inspector Motion / Joint Section ----
  function activeTargetKey() {
    const api = cc();
    if (!api) return null;
    const asmKey = api.getSelectedAsmKey ? api.getSelectedAsmKey() : null;
    if (asmKey && keyExists(asmKey)) return asmKey;
    const pid = api.getSelectedPartId ? api.getSelectedPartId() : null;
    if (pid) {
      // If this part is a child of an assembly that has a joint, still let user inspect the part
      // unless they clicked the assembly row itself.
      return 'p:' + pid;
    }
    return null;
  }

  function renderInspectorSection(container) {
    if (!container) return;
    const api = cc();
    if (!api) return;
    const targetKey = activeTargetKey();
    const u = api.getUnits ? api.getUnits() : 'mm';
    const fmtNum = api.fmtLenNum || ((v) => String(Math.round(v * 100) / 100));
    const fromDisp = api.fromDisplay || ((v) => v);

    if (!targetKey) {
      container.innerHTML =
        '<div class="insp-section motion-section">' +
          '<div class="insp-title"><span>Motion / Joint</span>' +
            '<button type="button" id="btn-motion-autodetect" class="motion-mini-btn" title="Auto-detect Door &amp; Drawer parts/subparts">Auto-Detect</button>' +
          '</div>' +
          '<div class="motion-hint">Select a part or subpart to attach a Hinge or Drawer Slide, or click Auto-Detect.</div>' +
        '</div>';
      const ad = container.querySelector('#btn-motion-autodetect');
      if (ad) ad.onclick = () => autoDetectDoorsAndDrawers();
      return;
    }

    const h = api.getHierarchy ? api.getHierarchy() : null;
    const isAsm = h && h.isAsmKey ? h.isAsmKey(targetKey) : false;
    const targetName = getTargetName(targetKey);
    const cfg = joints[targetKey] || null;
    const kind = cfg ? cfg.type : 'none';

    // Check if part belongs to an ancestor assembly that has a joint
    let parentJointKey = null;
    if (!cfg && h && h.hierParent) {
      let cur = h.hierParent(targetKey);
      let guard = 0;
      while (cur && guard++ < 20) {
        if (joints[cur]) { parentJointKey = cur; break; }
        cur = h.hierParent(cur);
      }
    }

    let bodyHtml = '';
    if (kind === 'hinge') {
      const side = cfg.side || 'left';
      const angle = cfg.angleDeg ?? 95;
      const flip = !!cfg.flip;
      bodyHtml =
        '<div class="motion-row">' +
          '<label class="motion-lbl">Hinge Side</label>' +
          '<div class="seg-toggle motion-seg">' +
            '<button type="button" class="seg-btn' + (side === 'left' ? ' active' : '') + '" data-hside="left">Left</button>' +
            '<button type="button" class="seg-btn' + (side === 'right' ? ' active' : '') + '" data-hside="right">Right</button>' +
            '<button type="button" class="seg-btn' + (side === 'top' ? ' active' : '') + '" data-hside="top">Top</button>' +
            '<button type="button" class="seg-btn' + (side === 'bottom' ? ' active' : '') + '" data-hside="bottom">Bottom</button>' +
          '</div>' +
        '</div>' +
        '<div class="motion-row motion-grid2">' +
          '<div class="dim-field"><label>Swing Angle (°)</label><input id="motion-angle" class="dim-input" type="number" min="5" max="180" step="5" value="' + angle + '"/></div>' +
          '<label class="motion-check"><input id="motion-flip" type="checkbox"' + (flip ? ' checked' : '') + '/> Flip direction</label>' +
        '</div>';
    } else if (kind === 'slide') {
      const dir = cfg.dir || '-y';
      const distMm = cfg.distanceMm || defaultSlideDistanceMm(targetKey, dir);
      const opts = [
        ['-y', '-Y (Front)'],
        ['+y', '+Y (Back)'],
        ['+x', '+X (Right)'],
        ['-x', '-X (Left)'],
        ['+z', '+Z (Up)'],
        ['-z', '-Z (Down)'],
      ].map(([v, lbl]) => '<option value="' + v + '"' + (dir === v ? ' selected' : '') + '>' + lbl + '</option>').join('');
      bodyHtml =
        '<div class="motion-row">' +
          '<label class="motion-lbl">Pull Direction</label>' +
          '<select id="motion-dir" class="motion-select">' + opts + '</select>' +
        '</div>' +
        '<div class="motion-row motion-grid2">' +
          '<div class="dim-field"><label>Travel (' + escapeHtml(u) + ')</label><input id="motion-dist" class="dim-input" type="number" step="any" min="0.1" value="' + fmtNum(distMm) + '"/></div>' +
          '<button type="button" id="motion-dist-75" class="tb-btn chip-btn motion-75-btn" title="Set to 75% of part depth">75% Depth</button>' +
        '</div>';
    } else if (parentJointKey) {
      const pCfg = joints[parentJointKey];
      const pName = getTargetName(parentJointKey);
      bodyHtml =
        '<div class="motion-inherited">' +
          'Moves with <strong>' + escapeHtml(pName) + '</strong> (' + (pCfg.type === 'hinge' ? 'Hinge' : 'Drawer Slide') + ')' +
          ' <button type="button" id="motion-select-parent" class="motion-link-btn">Edit parent part</button>' +
        '</div>';
    }

    const testHtml = kind !== 'none'
      ? '<div class="motion-actions">' +
          '<button type="button" id="motion-test-btn" class="tb-btn chip-btn" style="flex:1">' +
            ((animState.get(targetKey)?.open) ? 'Close Preview' : 'Test Open') +
          '</button>' +
          '<button type="button" id="motion-enter-interact" class="tb-btn chip-btn" style="flex:1">' +
            (active ? 'Exit Interact' : 'Interact Mode') +
          '</button>' +
        '</div>'
      : '';

    container.innerHTML =
      '<div class="insp-section motion-section">' +
        '<div class="insp-title">' +
          '<span>Motion / Joint</span>' +
          '<button type="button" id="btn-motion-autodetect" class="motion-mini-btn" title="Auto-detect Door &amp; Drawer parts/subparts">Auto-Detect</button>' +
        '</div>' +
        '<div class="motion-target">' +
          '<span class="motion-target-pill">' + (isAsm && h.hierParent && h.hierParent(targetKey) ? 'Subpart' : 'Part') + '</span>' +
          '<span class="motion-target-name" title="' + escapeHtml(targetName) + '">' + escapeHtml(targetName) + '</span>' +
        '</div>' +
        '<div class="seg-toggle full-width motion-type-seg">' +
          '<button type="button" class="seg-btn' + (kind === 'none' ? ' active' : '') + '" data-jtype="none">None</button>' +
          '<button type="button" class="seg-btn' + (kind === 'hinge' ? ' active' : '') + '" data-jtype="hinge">Hinge</button>' +
          '<button type="button" class="seg-btn' + (kind === 'slide' ? ' active' : '') + '" data-jtype="slide">Drawer</button>' +
        '</div>' +
        bodyHtml +
        testHtml +
      '</div>';

    // Wire events
    const adBtn = container.querySelector('#btn-motion-autodetect');
    if (adBtn) adBtn.onclick = () => autoDetectDoorsAndDrawers();

    container.querySelectorAll('[data-jtype]').forEach(btn => {
      btn.onclick = () => {
        const nextType = btn.dataset.jtype;
        if (nextType === 'none') {
          removeJoint(targetKey);
        } else if (nextType === 'hinge') {
          const bbox = computeCombinedBBox(getTargetPartIds(targetKey));
          const side = (cfg && cfg.side) || inferHingeSide(targetName, bbox, computeSceneBBox());
          setJoint(targetKey, { type: 'hinge', side, angleDeg: cfg?.angleDeg ?? 95, flip: !!cfg?.flip });
        } else if (nextType === 'slide') {
          const dir = (cfg && cfg.dir) || '-y';
          const dist = (cfg && cfg.distanceMm) || defaultSlideDistanceMm(targetKey, dir);
          setJoint(targetKey, { type: 'slide', dir, distanceMm: dist });
        }
        renderInspectorSection(container);
      };
    });

    container.querySelectorAll('[data-hside]').forEach(btn => {
      btn.onclick = () => {
        if (!joints[targetKey]) return;
        setJoint(targetKey, { ...joints[targetKey], side: btn.dataset.hside });
        renderInspectorSection(container);
      };
    });

    const angleInp = container.querySelector('#motion-angle');
    if (angleInp) {
      angleInp.addEventListener('change', () => {
        const v = parseFloat(angleInp.value);
        if (!Number.isFinite(v) || !joints[targetKey]) return;
        setJoint(targetKey, { ...joints[targetKey], angleDeg: v });
      });
    }

    const flipInp = container.querySelector('#motion-flip');
    if (flipInp) {
      flipInp.addEventListener('change', () => {
        if (!joints[targetKey]) return;
        setJoint(targetKey, { ...joints[targetKey], flip: flipInp.checked });
      });
    }

    const dirSel = container.querySelector('#motion-dir');
    if (dirSel) {
      dirSel.addEventListener('change', () => {
        if (!joints[targetKey]) return;
        setJoint(targetKey, { ...joints[targetKey], dir: dirSel.value });
      });
    }

    const distInp = container.querySelector('#motion-dist');
    if (distInp) {
      distInp.addEventListener('change', () => {
        const v = parseFloat(distInp.value);
        if (!Number.isFinite(v) || v <= 0 || !joints[targetKey]) return;
        setJoint(targetKey, { ...joints[targetKey], distanceMm: fromDisp(v) });
      });
    }

    const btn75 = container.querySelector('#motion-dist-75');
    if (btn75) {
      btn75.onclick = () => {
        if (!joints[targetKey]) return;
        const d = defaultSlideDistanceMm(targetKey, joints[targetKey].dir || '-y');
        setJoint(targetKey, { ...joints[targetKey], distanceMm: d });
        renderInspectorSection(container);
      };
    }

    const selPar = container.querySelector('#motion-select-parent');
    if (selPar && parentJointKey && h?.hierSelectGroup) {
      selPar.onclick = () => h.hierSelectGroup(parentJointKey);
    }

    const testBtn = container.querySelector('#motion-test-btn');
    if (testBtn) {
      testBtn.onclick = () => {
        const opened = toggleJointOpen(targetKey);
        testBtn.textContent = opened ? 'Close Preview' : 'Test Open';
      };
    }

    const intBtn = container.querySelector('#motion-enter-interact');
    if (intBtn) {
      intBtn.onclick = () => {
        toggle();
        renderInspectorSection(container);
      };
    }
  }

  // CC-102: compact inline icons for Parts-tree motion badges
  const MOTION_ICON_SLIDE = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 8h11"/><path d="M5 5.5 2.5 8 5 10.5"/><path d="M11 5.5 13.5 8 11 10.5"/></svg>';
  const MOTION_ICON_HINGE = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 2.5v11"/><path d="M4 4.5h7.5v7H4"/><circle cx="4" cy="5.5" r="0.9" fill="currentColor" stroke="none"/><circle cx="4" cy="10.5" r="0.9" fill="currentColor" stroke="none"/><path d="M11.5 11.5a7.5 7.5 0 0 0 2.2-3" stroke-dasharray="1.4 1.4"/></svg>';

  function decoratePartsTree(listEl) {
    if (!listEl) return;
    listEl.querySelectorAll('.part-row[data-key]').forEach(row => {
      const k = row.dataset.key;
      const cfg = joints[k];
      const existing = row.querySelector('.motion-tree-badge');
      if (existing) existing.remove();
      if (!cfg) return;
      const b = document.createElement('span');
      b.className = 'motion-tree-badge ' + (cfg.type === 'hinge' ? 'is-hinge' : 'is-slide');
      b.innerHTML = cfg.type === 'hinge' ? MOTION_ICON_HINGE : MOTION_ICON_SLIDE; // CC-102: tiny icon instead of text pill
      b.setAttribute('aria-label', cfg.type === 'hinge' ? 'Door Hinge' : 'Drawer Slide');
      b.title = cfg.type === 'hinge'
        ? ('Door Hinge (' + cfg.side + ', ' + cfg.angleDeg + '°) — click in Interact mode to swing')
        : ('Drawer Slide (' + cfg.dir.toUpperCase() + ') — click in Interact mode to pull');
      const nameEl = row.querySelector('.part-name');
      if (nameEl) nameEl.after(b);
    });
  }

  function focusMotionForKey(key) {
    const api = cc();
    const h = api?.getHierarchy?.();
    if (!api || !h) return;
    if (h.isAsmKey(key)) {
      h.hierSelectGroup(key);
    } else if (key.startsWith('p:')) {
      api.setSelectedAsmKey?.(null);
      const pid = key.slice(2);
      const row = document.querySelector('.part-row[data-part-id="' + pid + '"]');
      if (row) row.click();
    }
    const sec = document.getElementById('insp-motion-root');
    if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function wireTopBarButton() {
    const btn = document.getElementById('btn-interact');
    if (btn && !btn.dataset.interactWired) {
      btn.dataset.interactWired = '1';
      btn.addEventListener('click', () => toggle());
    }
    wireCanvasPointerEvents();
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && active) {
      e.preventDefault();
      e.stopPropagation();
      setActive(false);
    }
  }, true);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wireTopBarButton);
  } else {
    wireTopBarButton();
  }

  window.ChipCADInteract = {
    isActive,
    setActive,
    toggle,
    getJoints: () => ({ ...joints }),
    getJoint,
    setJoint,
    removeJoint,
    autoDetectDoorsAndDrawers,
    toggleJointOpen,
    setJointOpen,
    setJointProgress,
    openAll,
    closeAll,
    getJointProgress,
    // CC-166: Saved Scenes joint capture / restore.
    captureJoints,
    restoreJoints,
    capture: captureJoints,
    restore: restoreJoints,
    jointsSettled,
    getCollisions: () => activeCollisions.map(c => ({ ...c })),
    getStopAtContact: () => stopAtContact,
    setStopAtContact,
    updateCollisions,
    syncFromState,
    tick,
    applyAllTransforms,
    renderInspectorSection,
    decoratePartsTree,
    handlePointerMove,
    handlePointerUp,
    focusMotionForKey,
  };
})();
