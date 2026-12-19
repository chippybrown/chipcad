// ChipCAD Interact Mode — Clickable Hinges & Drawer Slides (clean-room Three.js implementation)
(function () {
  'use strict';

  const LS_JOINTS_KEY = 'chipcad.joints';
  const ANIM_DURATION_MS = 420;

  let active = false;
  let joints = {}; // { [targetKey]: { type: 'hinge'|'slide', side?, angleDeg?, flip?, dir?, distanceMm? } }
  let jointsLoadedSig = null;

  // Per-joint runtime animation state: { open: bool, t: 0..1, lastMs: number }
  const animState = new Map();
  let hoveredKey = null;
  const savedEmissive = new Map(); // partId -> { colorHex, intensity }

  let bannerEl = null;
  let tooltipEl = null;
  let raycaster = null;

  function cc() { return window.ChipCAD || null; }

  function easeInOutCubic(x) {
    const t = Math.max(0, Math.min(1, x));
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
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
    const metaJoints = st.scene_meta && st.scene_meta.joints;
    if (metaJoints && typeof metaJoints === 'object') {
      const sig = JSON.stringify(metaJoints);
      if (sig !== jointsLoadedSig) {
        joints = JSON.parse(sig);
        jointsLoadedSig = sig;
      }
    } else if (jointsLoadedSig !== 'none') {
      jointsLoadedSig = 'none';
      joints = {};
      animState.clear();
    }
    pruneJoints();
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
        }
      : {
          type: 'slide',
          dir: ['-y', '+y', '+x', '-x', '+z', '-z'].includes(cfg.dir) ? cfg.dir : '-y',
          distanceMm: Number.isFinite(Number(cfg.distanceMm)) && Number(cfg.distanceMm) > 0
            ? Number(cfg.distanceMm)
            : defaultSlideDistanceMm(targetKey, cfg.dir || '-y'),
        };
    joints[targetKey] = clean;
    if (!animState.has(targetKey)) {
      animState.set(targetKey, { open: false, t: 0, lastMs: performance.now() });
    }
    saveJoints();
    applyJointTransform(targetKey, animState.get(targetKey).t);
    cc()?.renderPartsList?.();
    updateBannerCounts();
  }

  function removeJoint(targetKey) {
    if (!joints[targetKey]) return;
    applyJointTransform(targetKey, 0);
    delete joints[targetKey];
    animState.delete(targetKey);
    saveJoints();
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

  function applyJointTransform(targetKey, rawT) {
    const api = cc();
    if (!api) return;
    const THREE = api.THREE;
    const partMeshes = api.getPartMeshes ? api.getPartMeshes() : null;
    if (!partMeshes) return;

    const partIds = getTargetPartIds(targetKey);
    if (!partIds.length) return;

    const cfg = joints[targetKey];
    const t = easeInOutCubic(rawT);

    if (!cfg || t <= 0.0001) {
      for (const id of partIds) {
        const entry = partMeshes.get(id);
        if (!entry) continue;
        entry.mesh.position.set(0, 0, 0);
        entry.mesh.quaternion.identity();
        if (entry.edges) {
          entry.edges.position.set(0, 0, 0);
          entry.edges.quaternion.identity();
        }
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
        if (entry.edges) {
          entry.edges.position.copy(v);
          entry.edges.quaternion.identity();
        }
      }
      return;
    }

    if (cfg.type === 'hinge') {
      const bbox = computeCombinedBBox(partIds);
      if (!bbox) return;
      const sceneBox = computeSceneBBox();
      // Determine whether this door faces -Y (standard front) or +Y (back)
      const facesBack = sceneBox && (bbox.cy > sceneBox.cy + sceneBox.dy * 0.25);
      const hingeY = facesBack ? bbox.minY : bbox.maxY;

      let pivot, axis, sign;
      const side = cfg.side || 'left';
      if (side === 'left') {
        pivot = new THREE.Vector3(bbox.minX, hingeY, bbox.cz);
        axis = new THREE.Vector3(0, 0, 1);
        sign = facesBack ? 1 : -1; // -Z rotation swings +X edge outward toward -Y
      } else if (side === 'right') {
        pivot = new THREE.Vector3(bbox.maxX, hingeY, bbox.cz);
        axis = new THREE.Vector3(0, 0, 1);
        sign = facesBack ? -1 : 1; // +Z rotation swings -X edge outward toward -Y
      } else if (side === 'top') {
        pivot = new THREE.Vector3(bbox.cx, hingeY, bbox.maxZ);
        axis = new THREE.Vector3(1, 0, 0);
        sign = facesBack ? 1 : -1; // swings bottom edge outward toward -Y and up
      } else {
        // bottom
        pivot = new THREE.Vector3(bbox.cx, hingeY, bbox.minZ);
        axis = new THREE.Vector3(1, 0, 0);
        sign = facesBack ? -1 : 1; // swings top edge outward toward -Y and down
      }

      if (cfg.flip) sign = -sign;
      const angleRad = sign * ((cfg.angleDeg || 95) * Math.PI / 180) * t;
      const q = new THREE.Quaternion().setFromAxisAngle(axis, angleRad);
      // Rigid rotation around pivot P: v' = q * v + (P - q * P)
      const pos = pivot.clone().sub(pivot.clone().applyQuaternion(q));

      for (const id of partIds) {
        const entry = partMeshes.get(id);
        if (!entry) continue;
        entry.mesh.quaternion.copy(q);
        entry.mesh.position.copy(pos);
        if (entry.edges) {
          entry.edges.quaternion.copy(q);
          entry.edges.position.copy(pos);
        }
      }
    }
  }

  function applyAllTransforms() {
    for (const k of Object.keys(joints)) {
      const st = animState.get(k);
      applyJointTransform(k, st ? st.t : 0);
    }
  }

  function tick() {
    if (!animState.size) return;
    const now = performance.now();
    for (const [k, st] of animState.entries()) {
      const target = st.open ? 1 : 0;
      const dt = Math.min(80, Math.max(0, now - (st.lastMs || now)));
      st.lastMs = now;
      if (Math.abs(st.t - target) > 0.0005) {
        const step = dt / ANIM_DURATION_MS;
        if (st.t < target) st.t = Math.min(target, st.t + step);
        else st.t = Math.max(target, st.t - step);
        applyJointTransform(k, st.t);
      } else if (st.t !== target) {
        st.t = target;
        applyJointTransform(k, st.t);
      }
    }
  }

  function setJointOpen(targetKey, open) {
    if (!joints[targetKey]) return false;
    let st = animState.get(targetKey);
    if (!st) {
      st = { open: !!open, t: 0, lastMs: performance.now() };
      animState.set(targetKey, st);
    } else {
      st.open = !!open;
      st.lastMs = performance.now();
    }
    return true;
  }

  function toggleJointOpen(targetKey) {
    if (!joints[targetKey]) return false;
    const st = animState.get(targetKey);
    const nextOpen = !(st && st.open);
    setJointOpen(targetKey, nextOpen);
    return nextOpen;
  }

  function openAll() {
    for (const k of Object.keys(joints)) setJointOpen(k, true);
  }

  function closeAll() {
    for (const k of Object.keys(joints)) setJointOpen(k, false);
  }

  function getJointProgress(targetKey) {
    const st = animState.get(targetKey);
    return st ? st.t : 0;
  }

  // ---- Hover Highlighting & Tooltip ----
  function clearHoverHighlight() {
    const partMeshes = cc()?.getPartMeshes?.();
    if (partMeshes) {
      for (const [id, prev] of savedEmissive.entries()) {
        const entry = partMeshes.get(id);
        if (entry && entry.mesh?.material?.emissive) {
          entry.mesh.material.emissive.setHex(prev.hex);
          entry.mesh.material.emissiveIntensity = prev.intensity;
        }
      }
    }
    savedEmissive.clear();
    hoveredKey = null;
    if (tooltipEl) tooltipEl.classList.add('hidden');
    const dom = cc()?.renderer?.domElement;
    if (dom) dom.style.cursor = '';
  }

  function setHoverHighlight(targetKey, clientX, clientY) {
    if (hoveredKey !== targetKey) {
      clearHoverHighlight();
      hoveredKey = targetKey;
      const partMeshes = cc()?.getPartMeshes?.();
      if (partMeshes && targetKey) {
        const ids = getTargetPartIds(targetKey);
        for (const id of ids) {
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
    if (dom) dom.style.cursor = targetKey ? 'pointer' : '';
    if (targetKey && tooltipEl) {
      const st = animState.get(targetKey);
      const isOpen = !!(st && st.open);
      const cfg = joints[targetKey];
      const kindLbl = cfg?.type === 'hinge' ? 'Hinge' : 'Drawer';
      const name = getTargetName(targetKey);
      tooltipEl.innerHTML = '<strong>' + escapeHtml(name) + '</strong> <span class="it-kind">' + kindLbl + '</span> · Click to ' + (isOpen ? 'close' : 'open');
      tooltipEl.classList.remove('hidden');
      const wrap = document.getElementById('viewport-wrap');
      if (wrap) {
        const rect = wrap.getBoundingClientRect();
        const x = Math.min(rect.width - 180, Math.max(12, clientX - rect.left + 14));
        const y = Math.min(rect.height - 40, Math.max(12, clientY - rect.top - 34));
        tooltipEl.style.left = x + 'px';
        tooltipEl.style.top = y + 'px';
      }
    }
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

  function pickJointAtEvent(e) {
    const api = cc();
    if (!api || !api.renderer || !api.camera || !api.THREE) return null;
    const partMeshes = api.getPartMeshes ? api.getPartMeshes() : null;
    if (!partMeshes || !partMeshes.size) return null;
    if (!raycaster) raycaster = new api.THREE.Raycaster();
    const dom = api.renderer.domElement;
    const rect = dom.getBoundingClientRect();
    const ndc = new api.THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    raycaster.setFromCamera(ndc, api.camera);
    const meshes = [];
    for (const entry of partMeshes.values()) {
      if (entry.mesh && entry.mesh.visible) meshes.push(entry.mesh);
    }
    const hits = raycaster.intersectObjects(meshes, false);
    if (!hits.length) return null;
    for (const hit of hits) {
      const pid = hit.object?.userData?.partId;
      const jk = findJointKeyForPartId(pid);
      if (jk) return jk;
    }
    return null;
  }

  function handlePointerMove(e) {
    if (!active) return false;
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
    const jk = pickJointAtEvent(e);
    if (jk) {
      const opened = toggleJointOpen(jk);
      setHoverHighlight(jk, e.clientX, e.clientY);
      const name = getTargetName(jk);
      cc()?.setHint?.((opened ? 'Opened ' : 'Closed ') + name + ' · Click again to ' + (opened ? 'close' : 'open') + ' · Esc to exit Interact');
    }
    return true;
  }

  // ---- Banner & Button UI ----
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
        '<button type="button" id="ib-open-all" class="ib-btn">Open All</button>' +
        '<button type="button" id="ib-close-all" class="ib-btn">Close All</button>' +
        '<button type="button" id="ib-autodetect" class="ib-btn">Auto-Detect</button>' +
        '<button type="button" id="ib-exit" class="ib-btn ib-exit">Exit</button>';
      wrap.appendChild(bannerEl);
      bannerEl.addEventListener('pointerdown', (e) => e.stopPropagation());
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
    const btn = document.getElementById('btn-interact');
    if (btn) {
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (bannerEl) bannerEl.classList.toggle('hidden', !active);
    updateBannerCounts();

    if (active) {
      cc()?.clearSelection?.();
      const count = Object.keys(joints).length;
      if (count === 0) {
        cc()?.setHint?.('Interact Mode: No joints yet — click Auto-Detect above or add a Hinge/Drawer in the Inspector.');
      } else {
        cc()?.setHint?.('Interact Mode: Click any hinged door or sliding drawer to open/close · Esc to exit.');
      }
    } else {
      clearHoverHighlight();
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
      if (!animState.has(targetKey)) animState.set(targetKey, { open: false, t: 0, lastMs: performance.now() });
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
      if (!animState.has(targetKey)) animState.set(targetKey, { open: false, t: 0, lastMs: performance.now() });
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
    openAll,
    closeAll,
    getJointProgress,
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
