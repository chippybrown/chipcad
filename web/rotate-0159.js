// ChipCAD 0.1.59 SketchUp-style Move quick-rotate (+ handles + protractor) and Q protractor drawing.
(function () {
  const RED = 0xdc2626, GREEN = 0x16a34a, BLUE = 0x2563eb;
  const PLUS_PX = 13;          // total width of a + crosshair on screen
  const PROT_PX = 60;          // protractor radius on screen
  const HIT_PX = 16;

  let overlay = null;          // THREE.Group holding handles + protractor
  let handles = [];            // [{ pos, index }]
  let hoverFace = null;        // { center, normal, u, v, partId, handlePts: [] }
  let hoverHandle = -1;
  let session = null;          // active quick-rotate
  let typed = '';
  let suppressUp = false;
  let plusTex = null;

  function cad() { return window.ChipCAD; }

  function worldPerPx(at) {
    const C = cad();
    const cam = C.camera;
    const h = Math.max(1, C.renderer.domElement.clientHeight || 800);
    if (cam.isOrthographicCamera) return Math.abs(cam.top - cam.bottom) / (cam.zoom || 1) / h;
    const dist = Math.max(0.01, cam.position.distanceTo(at));
    return (2 * Math.tan(((cam.fov || 45) * Math.PI / 180) / 2) * dist) / h;
  }

  function axisColor(n) {
    const a = [Math.abs(n.x), Math.abs(n.y), Math.abs(n.z)];
    if (a[0] >= a[1] && a[0] >= a[2]) return RED;
    if (a[1] >= a[2]) return GREEN;
    return BLUE;
  }

  function ensureOverlay() {
    const C = cad();
    if (!overlay) {
      overlay = new C.THREE.Group();
      overlay.name = 'cc221QuickRotate';
      overlay.userData.cc221 = true;
      C.scene.add(overlay);
    }
    return overlay;
  }

  function clearOverlay() {
    if (!overlay) return;
    for (const ch of [...overlay.children]) {
      overlay.remove(ch);
      ch.geometry?.dispose?.();
      if (ch.material && !ch.userData.sharedMat) ch.material?.dispose?.();
    }
    handles = [];
  }

  function plusTexture() {
    if (plusTex) return plusTex;
    const S = 128;
    const cv = document.createElement('canvas');
    cv.width = S; cv.height = S;
    const g = cv.getContext('2d');
    const draw = (w, color) => {
      g.strokeStyle = color;
      g.lineWidth = w;
      g.lineCap = 'butt';
      g.beginPath();
      g.moveTo(S * 0.12, S / 2); g.lineTo(S * 0.88, S / 2);
      g.moveTo(S / 2, S * 0.12); g.lineTo(S / 2, S * 0.88);
      g.stroke();
    };
    draw(S * 0.30, 'rgba(255,255,255,0.95)');
    draw(S * 0.15, '#dc2626');
    plusTex = new (cad().THREE.CanvasTexture)(cv);
    plusTex.anisotropy = 4;
    return plusTex;
  }

  function addPlus(pos, hot) {
    const C = cad();
    const THREE = C.THREE;
    const mat = new THREE.SpriteMaterial({ map: plusTexture(), depthTest: false, depthWrite: false, transparent: true });
    const sp = new THREE.Sprite(mat);
    const px = hot ? PLUS_PX * 1.25 : PLUS_PX;
    const s = px * worldPerPx(pos) * (128 / 100); // texture has padding; ~PLUS_PX visible
    sp.scale.set(s, s, 1);
    sp.position.copy(pos);
    sp.renderOrder = 1200;
    sp.userData.sharedMat = false;
    ensureOverlay().add(sp);
    return sp;
  }

  // ---------- SketchUp protractor ----------
  function basisFor(n) {
    const THREE = cad().THREE;
    const nn = n.clone().normalize();
    let u;
    if (Math.abs(nn.z) > 0.999) u = new THREE.Vector3(1, 0, 0);
    else if (Math.abs(nn.x) > 0.999) u = new THREE.Vector3(0, 1, 0);
    else if (Math.abs(nn.y) > 0.999) u = new THREE.Vector3(1, 0, 0);
    else {
      const ref = Math.abs(nn.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
      u = new THREE.Vector3().crossVectors(ref, nn).normalize();
    }
    const v = new THREE.Vector3().crossVectors(nn, u).normalize();
    return { u, v, n: nn };
  }

  // Draw a SketchUp protractor into "group". refArm: direction of dashed reference arm (or null).
  // cursorArm: live arm direction (or null). angleDeg used for sector.
  function drawProtractor(group, pivot, axis, refArm, cursorArm, angleDeg, opts) {
    const C = cad();
    const THREE = C.THREE;
    const { u, v, n } = basisFor(axis);
    const R = PROT_PX * worldPerPx(pivot);
    const col = axisColor(n);
    const P = (dir, r) => pivot.clone().addScaledVector(dir, r);
    const dirAt = (a) => u.clone().multiplyScalar(Math.cos(a)).addScaledVector(v, Math.sin(a));
    const lift = n.clone().multiplyScalar(R * 0.002);
    const add = (obj, order) => { obj.renderOrder = order; obj.position.add(lift); group.add(obj); return obj; };

    // translucent disc
    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(R, 96),
      new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.12, depthTest: false, depthWrite: false, side: THREE.DoubleSide })
    );
    disc.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    add(disc, 1180);

    // shaded angle sector
    if (refArm && cursorArm && Math.abs(angleDeg) > 0.05) {
      const a0 = Math.atan2(refArm.dot(v), refArm.dot(u));
      const sweep = angleDeg * Math.PI / 180;
      const shape = new THREE.Shape();
      shape.moveTo(0, 0);
      const steps = Math.max(2, Math.ceil(Math.abs(angleDeg) / 4));
      for (let i = 0; i <= steps; i++) {
        const a = a0 + sweep * (i / steps);
        shape.lineTo(Math.cos(a) * R, Math.sin(a) * R);
      }
      shape.lineTo(0, 0);
      const sec = new THREE.Mesh(
        new THREE.ShapeGeometry(shape),
        new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.28, depthTest: false, depthWrite: false, side: THREE.DoubleSide })
      );
      const m = new THREE.Matrix4().makeBasis(u, v, n);
      sec.quaternion.setFromRotationMatrix(m);
      add(sec, 1182);
    }

    const circle = (r, opacity) => {
      const pts = [];
      for (let i = 0; i <= 128; i++) { const a = (i / 128) * Math.PI * 2; pts.push(P(dirAt(a), r)); }
      const ln = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({ color: col, transparent: true, opacity, depthTest: false, depthWrite: false }));
      add(ln, 1186);
    };
    circle(R, 1);
    circle(R * 0.80, 0.85);
    circle(R * 0.06, 1);

    // ticks every 15 degrees, drawn inward from outer rim to inner ring area
    const tickPts = [];
    for (let d = 0; d < 360; d += 15) {
      const a = d * Math.PI / 180;
      const dir = dirAt(a);
      let inner;
      if (d % 90 === 0) inner = R * 0.62;
      else if (d % 45 === 0) inner = R * 0.70;
      else inner = R * 0.80;
      tickPts.push(P(dir, R), P(dir, inner));
      if (d % 90 === 0) {
        // small outward tick beyond rim for cardinal marks
        tickPts.push(P(dir, R), P(dir, R * 1.07));
      }
    }
    // fine 5-degree ticks between, short, just inside rim
    for (let d = 0; d < 360; d += 5) {
      if (d % 15 === 0) continue;
      const dir = dirAt(d * Math.PI / 180);
      tickPts.push(P(dir, R), P(dir, R * 0.93));
    }
    const ticks = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(tickPts),
      new THREE.LineBasicMaterial({ color: col, depthTest: false, depthWrite: false }));
    add(ticks, 1187);

    const dash = R * 0.06;
    if (refArm) {
      const a = refArm.clone().normalize();
      const ln = new THREE.Line(new THREE.BufferGeometry().setFromPoints([pivot.clone(), P(a, R * 1.18)]),
        new THREE.LineDashedMaterial({ color: 0x334155, dashSize: dash, gapSize: dash * 0.7, depthTest: false, depthWrite: false }));
      ln.computeLineDistances();
      add(ln, 1189);
    }
    if (cursorArm) {
      const a = cursorArm.clone().normalize();
      const ln = new THREE.Line(new THREE.BufferGeometry().setFromPoints([pivot.clone(), P(a, R * 1.18)]),
        new THREE.LineBasicMaterial({ color: 0x111827, depthTest: false, depthWrite: false }));
      add(ln, 1190);
    }
    // center point
    const dot = new THREE.Sprite(new THREE.SpriteMaterial({ color: col, depthTest: false, depthWrite: false }));
    const ds = 5 * worldPerPx(pivot);
    dot.scale.set(ds, ds, 1);
    dot.position.copy(pivot);
    add(dot, 1191);
    return R;
  }

  // Exposed for Q Rotate in app.js
  window.ChipCADProtractor0159 = {
    draw(group, pivot, axis, refArm, angleDeg) {
      try {
        let cursorArm = null;
        if (refArm && Math.abs(angleDeg) > 0.001) cursorArm = refArm.clone().applyAxisAngle(axis.clone().normalize(), angleDeg * Math.PI / 180);
        else if (refArm) cursorArm = null;
        drawProtractor(group, pivot, axis, refArm, cursorArm, angleDeg || 0);
      } catch (err) { console.warn('protractor', err); }
    },
    axisLock: null,
  };

  // ---------- selection bounding box faces ----------
  function selectionBox(partId) {
    const C = cad();
    const box = C.selectionWorldBox(partId);
    return box && !box.isEmpty() ? box : null;
  }

  function rayFromEvent(e) {
    const C = cad();
    const rect = C.renderer.domElement.getBoundingClientRect();
    const ndc = new C.THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new C.THREE.Raycaster();
    ray.setFromCamera(ndc, C.camera);
    return { ray, rect };
  }

  function boxFaceUnderCursor(e, box) {
    const C = cad();
    const THREE = C.THREE;
    const { ray } = rayFromEvent(e);
    const r = ray.ray;
    let best = null;
    const axes = ['x', 'y', 'z'];
    for (let ai = 0; ai < 3; ai++) {
      for (const side of ['min', 'max']) {
        const ax = axes[ai];
        const planeVal = box[side][ax];
        const d = r.direction[ax];
        if (Math.abs(d) < 1e-9) continue;
        const t = (planeVal - r.origin[ax]) / d;
        if (t <= 0) continue;
        const p = r.origin.clone().addScaledVector(r.direction, t);
        let inside = true;
        for (let bi = 0; bi < 3; bi++) {
          if (bi === ai) continue;
          const b = axes[bi];
          const span = box.max[b] - box.min[b];
          const tol = Math.max(span * 0.001, 1e-4);
          if (p[b] < box.min[b] - tol || p[b] > box.max[b] + tol) inside = false;
        }
        if (!inside) continue;
        // front faces only: normal pointing toward camera
        const n = new THREE.Vector3();
        n[ax] = side === 'max' ? 1 : -1;
        const toCam = C.camera.position.clone().sub(p);
        if (n.dot(toCam) <= 0) continue;
        if (!best || t < best.t) best = { t, point: p, normal: n, ai };
      }
    }
    if (!best) return null;
    const center = box.getCenter(new THREE.Vector3());
    const ax = axes[best.ai];
    center[ax] = box[best.ai === 0 ? 'x' : best.ai === 1 ? 'y' : 'z'] && 0;
    center[ax] = best.normal[ax] > 0 ? box.max[ax] : box.min[ax];
    const size = box.getSize(new THREE.Vector3());
    const others = [0, 1, 2].filter(i => i !== best.ai).map(i => axes[i]);
    const u = new THREE.Vector3(); u[others[0]] = 1;
    const v = new THREE.Vector3(); v[others[1]] = 1;
    const hu = size[others[0]] / 2, hv = size[others[1]] / 2;
    // SketchUp: 4 red + marks at the middle of each edge of the bounding-box face, slightly inset.
    const inset = 0.80;
    const handlePts = [
      center.clone().addScaledVector(u, hu * inset),
      center.clone().addScaledVector(u, -hu * inset),
      center.clone().addScaledVector(v, hv * inset),
      center.clone().addScaledVector(v, -hv * inset),
    ];
    return { center, normal: best.normal, u, v, handlePts, hitPoint: best.point, t: best.t };
  }

  function project(p) {
    const C = cad();
    const rect = C.renderer.domElement.getBoundingClientRect();
    const q = p.clone().project(C.camera);
    if (q.z > 1) return null;
    return { x: rect.left + (q.x * 0.5 + 0.5) * rect.width, y: rect.top + (-q.y * 0.5 + 0.5) * rect.height };
  }

  function handleAtCursor(e) {
    if (!hoverFace || !handles.length) return -1;
    let best = -1, bestD = HIT_PX;
    hoverFace.handlePts.forEach((p, i) => {
      const s = project(p);
      if (!s) return;
      const d = Math.hypot(s.x - e.clientX, s.y - e.clientY);
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  }

  function selectedId() {
    const C = cad();
    return C.getSelectedPartId();
  }

  function selectionContains(pid) {
    const C = cad();
    const sel = selectedId();
    if (!sel || !pid) return false;
    if (pid === sel) return true;
    const ids = C.selectedMovePartIds(sel) || [];
    return ids.includes(pid);
  }

  function renderHover() {
    clearOverlay();
    if (!hoverFace) return;
    hoverFace.handlePts.forEach((p, i) => { addPlus(p, i === hoverHandle); handles.push(p); });
    if (hoverHandle >= 0) {
      const hp = hoverFace.handlePts[hoverHandle];
      const ref = hp.clone().sub(hoverFace.center);
      if (ref.lengthSq() > 1e-9) ref.normalize();
      drawProtractor(ensureOverlay(), hoverFace.center, hoverFace.normal, ref, null, 0);
    }
  }

  function renderSession() {
    clearOverlay();
    if (!session) return;
    const cur = session.refArm.clone().applyAxisAngle(session.axis, session.angle * Math.PI / 180);
    drawProtractor(ensureOverlay(), session.pivot, session.axis, session.refArm, Math.abs(session.angle) > 0.001 ? cur : session.refArm, session.angle);
  }

  // ---------- preview ----------
  function previewIds(partId) {
    const C = cad();
    return C.selectedMovePartIds(partId) || [partId];
  }
  function applyPreview(angle) {
    const C = cad();
    const THREE = C.THREE;
    const q = new THREE.Quaternion().setFromAxisAngle(session.axis, angle * Math.PI / 180);
    for (const id of previewIds(session.partId)) {
      const entry = C.getPartMeshes().get(id);
      if (!entry) continue;
      const offset = session.pivot.clone().negate().applyQuaternion(q).add(session.pivot);
      entry.mesh.quaternion.copy(q);
      entry.mesh.position.copy(offset);
      if (entry.edges) { entry.edges.quaternion.copy(q); entry.edges.position.copy(offset); }
    }
  }
  function resetPreview() {
    if (!session) return;
    const C = cad();
    for (const id of previewIds(session.partId)) {
      const entry = C.getPartMeshes().get(id);
      if (!entry) continue;
      entry.mesh.position.set(0, 0, 0);
      entry.mesh.quaternion.identity();
      if (entry.edges) { entry.edges.position.set(0, 0, 0); entry.edges.quaternion.identity(); }
    }
  }

  function angleFromEvent(e) {
    const C = cad();
    const THREE = C.THREE;
    const { ray } = rayFromEvent(e);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(session.axis, session.pivot);
    const pt = new THREE.Vector3();
    if (!ray.ray.intersectPlane(plane, pt)) return null;
    const arm = pt.clone().sub(session.pivot);
    if (arm.length() < 1e-6) return null;
    arm.normalize();
    const cross = new THREE.Vector3().crossVectors(session.refArm, arm);
    let deg = Math.atan2(cross.dot(session.axis), session.refArm.dot(arm)) * 180 / Math.PI;
    const c = project(session.pivot);
    const distPx = c ? Math.hypot(c.x - e.clientX, c.y - e.clientY) : 0;
    if (e.shiftKey || distPx <= PROT_PX * 1.3) deg = Math.round(deg / 15) * 15;
    else deg = Math.round(deg);
    session.curArm = arm;
    return deg;
  }

  function readout(deg) {
    const C = cad();
    const txt = 'Rotate ' + deg.toFixed(1) + '\u00b0';
    C.showToast(txt + (typed ? '  [' + typed + ']' : '') + ' \u2014 click or type angle + Enter, Esc cancels');
    const pill = document.getElementById('vcb-pill') || document.querySelector('.vcb-pill, #vcb');
    if (pill && typed) { pill.textContent = typed; pill.classList.remove('hidden'); }
  }

  function startSession(idx) {
    const C = cad();
    const face = hoverFace;
    const hp = face.handlePts[idx];
    const refArm = hp.clone().sub(face.center).normalize();
    session = {
      partId: selectedId(),
      pivot: face.center.clone(),
      axis: face.normal.clone().normalize(),
      refArm,
      angle: 0,
      downX: null, downY: null,
      dragged: false,
      waitingSecondClick: false,
    };
    typed = '';
    C.controls.enabled = false;
    renderSession();
    readout(0);
  }

  async function commitSession(deg) {
    const C = cad();
    const s = session;
    if (!s) return;
    resetPreview();
    session = null;
    typed = '';
    C.controls.enabled = true;
    clearOverlay();
    hoverFace = null;
    if (Math.abs(deg) >= 0.01) {
      await C.commitRotateAngle(deg, s.pivot, s.axis, s.partId);
    }
  }

  function cancelSession() {
    const C = cad();
    if (!session) return;
    resetPreview();
    session = null;
    typed = '';
    C.controls.enabled = true;
    clearOverlay();
    C.showToast('Rotate cancelled');
  }

  function updateFromMove(e) {
    const deg = angleFromEvent(e);
    if (deg == null) return;
    session.angle = deg;
    applyPreview(deg);
    renderSession();
    readout(deg);
  }

  function boot() {
    const C = cad();
    if (!C || !C.renderer) { setTimeout(boot, 80); return; }
    const canvas = C.renderer.domElement;

    canvas.addEventListener('pointermove', (e) => {
      if (session) {
        if (session.downActive) {
          if (Math.hypot(e.clientX - session.downX, e.clientY - session.downY) > 4) session.dragged = true;
          if (session.dragged) updateFromMove(e);
        } else if (session.waitingSecondClick) {
          updateFromMove(e);
        }
        return;
      }
      if (C.getActiveTool() !== 'move' || !selectedId() || e.buttons !== 0) {
        if (hoverFace) { hoverFace = null; hoverHandle = -1; clearOverlay(); }
        return;
      }
      // keep showing while hovering a handle
      const hh = handleAtCursor(e);
      if (hh >= 0) { if (hoverHandle !== hh) { hoverHandle = hh; renderHover(); } return; }
      const pid = selectedId();
      const box = selectionBox(pid);
      if (!box) { hoverFace = null; clearOverlay(); return; }
      const face = boxFaceUnderCursor(e, box);
      if (!face) { if (hoverFace) { hoverFace = null; hoverHandle = -1; clearOverlay(); } return; }
      // If another part is in front of this bounding-box face, don't show.
      let picked = null;
      try { picked = C.pickFaceAtEvent(e); } catch (_) {}
      if (picked && picked.partId && !selectionContains(picked.partId)) {
        // compare depths
        const pp = picked.point ? new C.THREE.Vector3(...(picked.point.toArray ? picked.point.toArray() : picked.point)) : null;
        if (!pp || C.camera.position.distanceTo(pp) < C.camera.position.distanceTo(face.hitPoint) - 0.5) {
          if (hoverFace) { hoverFace = null; hoverHandle = -1; clearOverlay(); }
          return;
        }
      }
      hoverFace = face;
      hoverHandle = -1;
      renderHover();
    });

    canvas.addEventListener('pointerleave', () => {
      if (!session && hoverFace) { hoverFace = null; hoverHandle = -1; clearOverlay(); }
    });
    // CC-221: Show 4 red + quick-rotate handles immediately when Move (M) is active on a selected part (zero in Select mode)
    let lastToolSync = '';
    let lastSelSync = '';
    setInterval(() => {
      const t = C.getActiveTool();
      const pid = selectedId() || '';
      if (t !== 'move' || !pid) {
        if (hoverFace || (overlay && overlay.children.length)) { hoverFace = null; hoverHandle = -1; clearOverlay(); }
        lastToolSync = t; lastSelSync = pid;
        return;
      }
      if (t !== lastToolSync || pid !== lastSelSync) {
        lastToolSync = t; lastSelSync = pid;
        if (!session && !hoverFace) {
          const box = selectionBox(pid);
          if (box) {
            const center = box.getCenter(new C.THREE.Vector3());
            center.z = box.max.z;
            const size = box.getSize(new C.THREE.Vector3());
            const u = new C.THREE.Vector3(1, 0, 0), v = new C.THREE.Vector3(0, 1, 0);
            const hu = size.x / 2, hv = size.y / 2, inset = 0.80;
            hoverFace = {
              center, normal: new C.THREE.Vector3(0, 0, 1), u, v,
              hitPoint: center.clone(), t: 1,
              handlePts: [
                center.clone().addScaledVector(u, hu * inset),
                center.clone().addScaledVector(u, -hu * inset),
                center.clone().addScaledVector(v, hv * inset),
                center.clone().addScaledVector(v, -hv * inset),
              ],
            };
            hoverHandle = -1;
            renderHover();
          }
        }
      }
    }, 120);

    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (session && session.waitingSecondClick) {
        e.stopImmediatePropagation();
        e.preventDefault();
        session.secondDown = true;
        suppressUp = true;
        return;
      }
      if (C.getActiveTool() !== 'move' || session) return;
      if (e.ctrlKey || (C.isMoveCopyArmed && C.isMoveCopyArmed())) return;
      const hh = handleAtCursor(e);
      if (hh < 0) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      startSession(hh);
      session.downActive = true;
      session.downX = e.clientX;
      session.downY = e.clientY;
      suppressUp = true;
    }, true);

    window.addEventListener('pointerup', (e) => {
      if (!session) { suppressUp = false; return; }
      if (e.button !== 0) return;
      if (session.secondDown) {
        session.secondDown = false;
        e.stopImmediatePropagation();
        commitSession(session.angle);
        return;
      }
      if (session.downActive) {
        session.downActive = false;
        e.stopImmediatePropagation();
        if (session.dragged && Math.abs(session.angle) >= 0.5) commitSession(session.angle);
        else { session.dragged = false; session.waitingSecondClick = true; }
      }
    }, true);

    window.addEventListener('keydown', async (e) => {
      const tool = C.getActiveTool();
      if (!session) {
        if (tool !== 'move' && hoverFace && overlay && overlay.children.length) { hoverFace = null; clearOverlay(); }
        return;
      }
      if (e.ctrlKey || e.metaKey) return;
      if (/^[0-9.]$/.test(e.key) || (e.key === '-' && typed === '')) {
        typed += e.key;
        e.preventDefault(); e.stopImmediatePropagation();
        readout(session.angle);
        return;
      }
      if (e.key === 'Backspace' && typed) {
        typed = typed.slice(0, -1);
        e.preventDefault(); e.stopImmediatePropagation();
        return;
      }
      if (e.key === 'Enter' && typed) {
        const deg = Number(typed);
        e.preventDefault(); e.stopImmediatePropagation();
        typed = '';
        if (Number.isFinite(deg)) await commitSession(deg);
        return;
      }
      if (e.key === 'Enter' && session.waitingSecondClick) {
        e.preventDefault(); e.stopImmediatePropagation();
        await commitSession(session.angle);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopImmediatePropagation();
        cancelSession();
        return;
      }
    }, true);

    // Hide handles whenever tool changes away from move.
    setInterval(() => {
      if (!session && overlay && overlay.children.length && cad().getActiveTool() !== 'move') {
        hoverFace = null; hoverHandle = -1; clearOverlay();
      }
      // keep screen size stable on zoom
    }, 200);

    window.ChipCADQuickRotate = {
      state: () => ({ tool: cad().getActiveTool(), handles: hoverFace ? hoverFace.handlePts.map(p => ({ world: p.toArray(), screen: project(p) })) : [], hoverHandle, session: session ? { angle: session.angle, waiting: session.waitingSecondClick, pivot: session.pivot.toArray(), axis: session.axis.toArray() } : null, overlayChildren: overlay ? overlay.children.length : 0 }),
    };
  }
  boot();
})();
