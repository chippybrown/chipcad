// ChipCAD 0.1.58 Move triad, face align, and Reference Part controls.
(function () {
  const MODES = ['triad', 'point', 'align'];
  let mode = 'point';
  let triad = null;
  let drag = null;
  let align = { from: null, to: null, flip: false };
  let copyOn = false;

  function cad() { return window.ChipCAD; }
  function THREE() { return cad() && cad().THREE; }

  function ensureHud() {
    let hud = document.getElementById('move-0158-hud');
    if (hud) return hud;
    hud = document.createElement('div');
    hud.id = 'move-0158-hud';
    hud.style.cssText = 'position:fixed;left:50%;bottom:72px;transform:translateX(-50%);z-index:40;display:none;gap:6px;align-items:center;background:#0f172a;color:#f8fafc;padding:6px 8px;border-radius:999px;font:12px/1.2 system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.28)';
    hud.innerHTML = '<button data-mode="triad">Triad (Free/Axis)</button><button data-mode="point">Point-to-Point</button><button data-mode="align">Align Faces</button><button id="move-0158-align-btn">Align</button><input id="move-0158-dist" placeholder="6&quot;" style="width:72px;border-radius:8px;border:0;padding:4px 6px"><span id="move-0158-copy" style="display:none;background:#2563eb;border-radius:999px;padding:2px 6px">+</span><button id="move-0158-flip" style="display:none">Flip</button><input id="move-0158-offset" placeholder="0" style="display:none;width:64px;border-radius:8px;border:0;padding:4px 6px"><button id="move-0158-ok" style="display:none">OK</button>';
    hud.querySelectorAll('button').forEach((b) => { b.style.cssText = 'border:0;border-radius:999px;padding:4px 8px;background:#1e293b;color:#f8fafc;cursor:pointer'; });
    document.body.appendChild(hud);
    hud.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.dataset.mode) setMode(btn.dataset.mode);
      if (btn.id === 'move-0158-align-btn') { setMode('align'); cad().setTool('move'); }
      if (btn.id === 'move-0158-flip') { align.flip = !align.flip; previewAlign(); }
      if (btn.id === 'move-0158-ok') commitAlign();
    });
    hud.querySelector('#move-0158-dist').addEventListener('keydown', async (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const raw = e.target.value.trim();
      const Ops = window.ChipCADOps;
      const arr = Ops && Ops.parseMoveArray(raw);
      if (arr) {
        if (cad() && typeof cad().applyLastMoveArray === 'function') {
          await cad().applyLastMoveArray(arr);
        }
        e.target.value = '';
        return;
      }
      const mm = cad().parseLenMm(raw);
      if (!Number.isFinite(mm)) return;
      const axis = drag && drag.axis ? drag.axis : new (THREE().Vector3)(1, 0, 0);
      await cad().commitMoveDelta(axis.clone().multiplyScalar(mm), { copy: copyOn });
      e.target.value = '';
    });
    hud.querySelector('#move-0158-offset').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commitAlign(); }
    });
    return hud;
  }

  function setMode(next) {
    mode = next;
    align = { from: null, to: null, flip: false };
    const hud = ensureHud();
    hud.querySelectorAll('[data-mode]').forEach((b) => {
      b.style.background = b.dataset.mode === mode ? '#2563eb' : '#1e293b';
    });
    const alignOn = mode === 'align';
    hud.querySelector('#move-0158-flip').style.display = alignOn ? '' : 'none';
    hud.querySelector('#move-0158-offset').style.display = alignOn ? '' : 'none';
    hud.querySelector('#move-0158-ok').style.display = alignOn ? '' : 'none';
    if (cad()) cad().showToast(mode === 'align' ? 'Align Faces: click the From face, then the To face' : (mode === 'point' ? 'Point-to-Point: click origin, then target' : 'Triad: drag an axis or plane handle'));
  }

  window.ChipCADMove0158 = {
    showDistance(mm) {
      const hud = ensureHud();
      if (!cad() || cad().getActiveTool() !== 'move') { hud.style.display = 'none'; return; }
      hud.style.display = 'flex';
      const input = hud.querySelector('#move-0158-dist');
      if (document.activeElement !== input) input.value = cad().fmtLenNum ? cad().fmtLenNum(mm) : String(Math.round(mm * 100) / 100);
    },
  };

  function selectionCenter() {
    const c = cad();
    const id = c.getSelectedPartId();
    if (!id) return null;
    const ids = c.selectedMovePartIds(id);
    const parts = (c.getAppState()?.parts || []).filter((p) => ids.includes(p.id) && p.bbox_min);
    if (!parts.length) return null;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const p of parts) {
      for (let i = 0; i < 3; i++) {
        min[i] = Math.min(min[i], p.bbox_min[i]);
        max[i] = Math.max(max[i], p.bbox_max[i]);
      }
    }
    return new (THREE().Vector3)((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
  }

  function clearTriad() {
    if (!triad || !cad()) return;
    cad().scene.remove(triad);
    triad.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
    triad = null;
  }

  function makeTriad() {
    const T = THREE();
    const g = new T.Group();
    g.name = 'move-triad';
    const axes = [
      { key: 'x', color: 0xef4444, dir: new T.Vector3(1, 0, 0) },
      { key: 'y', color: 0x22c55e, dir: new T.Vector3(0, 1, 0) },
      { key: 'z', color: 0x3b82f6, dir: new T.Vector3(0, 0, 1) },
    ];
    for (const ax of axes) {
      const shaft = new T.Mesh(new T.CylinderGeometry(1.1, 1.1, 46, 10), new T.MeshBasicMaterial({ color: ax.color, depthTest: false }));
      shaft.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), ax.dir);
      shaft.position.copy(ax.dir).multiplyScalar(28);
      shaft.userData = { triad: 'axis', axis: ax.key, dir: ax.dir };
      shaft.renderOrder = 980;
      const head = new T.Mesh(new T.ConeGeometry(3.2, 10, 12), new T.MeshBasicMaterial({ color: ax.color, depthTest: false }));
      head.quaternion.copy(shaft.quaternion);
      head.position.copy(ax.dir).multiplyScalar(56);
      head.userData = shaft.userData;
      head.renderOrder = 981;
      g.add(shaft, head);
    }
    const planes = [
      { key: 'xy', color: 0x3b82f6, pos: [16, 16, 0], rot: [0, 0, 0] },
      { key: 'yz', color: 0xef4444, pos: [0, 16, 16], rot: [0, Math.PI / 2, 0] },
      { key: 'xz', color: 0x22c55e, pos: [16, 0, 16], rot: [Math.PI / 2, 0, 0] },
    ];
    for (const pl of planes) {
      const sq = new T.Mesh(new T.PlaneGeometry(14, 14), new T.MeshBasicMaterial({ color: pl.color, transparent: true, opacity: 0.35, side: T.DoubleSide, depthTest: false }));
      sq.position.set(pl.pos[0], pl.pos[1], pl.pos[2]);
      sq.rotation.set(pl.rot[0], pl.rot[1], pl.rot[2]);
      sq.userData = { triad: 'plane', plane: pl.key };
      sq.renderOrder = 979;
      g.add(sq);
    }
    return g;
  }

  function syncTriad() {
    const c = cad();
    if (!c || c.getActiveTool() !== 'move' || mode !== 'triad') { clearTriad(); return; }
    const center = selectionCenter();
    if (!center) { clearTriad(); return; }
    if (!triad) { triad = makeTriad(); c.scene.add(triad); }
    const dist = c.camera.position.distanceTo(center);
    const s = Math.max(dist * 0.012, 0.35);
    triad.scale.setScalar(s);
    triad.position.copy(center);
  }

  function pointerRay(e) {
    const c = cad();
    const T = THREE();
    const rect = c.renderer.domElement.getBoundingClientRect();
    const ndc = new T.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new T.Raycaster();
    ray.setFromCamera(ndc, c.camera);
    return ray;
  }

  function hitTriad(e) {
    if (!triad) return null;
    const hits = pointerRay(e).intersectObjects(triad.children, false);
    return hits[0] || null;
  }

  function axisDragDelta(e, axisDir, origin) {
    const T = THREE();
    const ray = pointerRay(e).ray;
    const camDir = new T.Vector3();
    cad().camera.getWorldDirection(camDir);
    const planeN = camDir.clone().cross(axisDir).cross(axisDir).normalize();
    if (planeN.lengthSq() < 1e-8) planeN.copy(camDir);
    const plane = new T.Plane().setFromNormalAndCoplanarPoint(planeN, origin);
    const hit = new T.Vector3();
    if (!ray.intersectPlane(plane, hit)) return new T.Vector3();
    return axisDir.clone().multiplyScalar(hit.clone().sub(origin).dot(axisDir));
  }

  function planeNormal(key) {
    const T = THREE();
    if (key === 'xy') return new T.Vector3(0, 0, 1);
    if (key === 'yz') return new T.Vector3(1, 0, 0);
    return new T.Vector3(0, 1, 0);
  }

  function planeDragDelta(e, key, origin) {
    const T = THREE();
    const plane = new T.Plane().setFromNormalAndCoplanarPoint(planeNormal(key), origin);
    const hit = new T.Vector3();
    if (!pointerRay(e).ray.intersectPlane(plane, hit)) return new T.Vector3();
    return hit.sub(origin);
  }

  function faceInfo(hit) {
    if (!hit || !hit.face) return null;
    const n = hit.face.normal;
    const c = hit.face.centroid || hit.point;
    const T = THREE();
    const normal = Array.isArray(n) ? new T.Vector3(n[0], n[1], n[2]).normalize() : new T.Vector3(n.x, n.y, n.z).normalize();
    const centroid = Array.isArray(c) ? new T.Vector3(c[0], c[1], c[2]) : (c.isVector3 ? c.clone() : hit.point.clone());
    return { partId: hit.partId, normal, centroid };
  }

  function alignRotation(fromN, toN, flip) {
    const T = THREE();
    const target = toN.clone().multiplyScalar(flip ? 1 : -1).normalize();
    const q = new T.Quaternion().setFromUnitVectors(fromN.clone().normalize(), target);
    const axis = new T.Vector3();
    let angle = 0;
    const w = Math.min(1, Math.max(-1, q.w));
    angle = 2 * Math.acos(w);
    const s = Math.sqrt(Math.max(0, 1 - w * w));
    if (s < 1e-6) axis.set(1, 0, 0);
    else axis.set(q.x / s, q.y / s, q.z / s);
    return { axis: [axis.x, axis.y, axis.z], angle_deg: angle * 180 / Math.PI, pivot: null };
  }

  async function previewAlign() {
    if (!align.from || !align.to) return;
  }

  async function commitAlign() {
    const c = cad();
    if (!align.from || !align.to) { c.showToast('Align Faces: click the From face, then the To face', true); return; }
    const offsetRaw = document.getElementById('move-0158-offset')?.value || '0';
    const offset = offsetRaw.trim() ? c.parseLenMm(offsetRaw) : 0;
    const rot = alignRotation(align.from.normal, align.to.normal, align.flip);
    rot.pivot = [align.from.centroid.x, align.from.centroid.y, align.from.centroid.z];
    const ids = c.selectedMovePartIds(align.from.partId);
    const target = align.to.centroid.clone().add(align.to.normal.clone().multiplyScalar(Number.isFinite(offset) ? offset : 0));
    if (ids.length === 1) {
      const resA = await fetch('/api/parts/align', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source_id: ids[0],
          source_point: [align.from.centroid.x, align.from.centroid.y, align.from.centroid.z],
          source_normal: [align.from.normal.x, align.from.normal.y, align.from.normal.z],
          target_point: [target.x, target.y, target.z],
          target_normal: [align.to.normal.x, align.to.normal.y, align.to.normal.z],
          flip: !!align.flip,
        }),
      });
      const dataA = await resA.json().catch(() => ({}));
      if (!resA.ok) { c.showToast(dataA.error || 'Align failed', true); return; }
      if (typeof c.applyState === 'function') c.applyState(dataA);
      else c.applyPartsDelta(dataA);
      c.showToast('Aligned faces');
      align = { from: null, to: null, flip: align.flip };
      return;
    }
    // Rotation is applied about the From centroid; translation then seats that centroid on the To face.
    const res = await fetch('/api/parts/transform-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids, dx: 0, dy: 0, dz: 0, rotate: rot, copy: false }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { c.showToast(data.error || 'Align failed', true); return; }
    c.applyPartsDelta(data);
    const moved = (c.getAppState()?.parts || []).find((p) => p.id === align.from.partId);
    const fromNow = moved && moved.faces ? moved.faces.find((f) => f.centroid) : null;
    const centroid = fromNow ? fromNow.centroid : [align.from.centroid.x, align.from.centroid.y, align.from.centroid.z];
    const dx = target.x - centroid[0];
    const dy = target.y - centroid[1];
    const dz = target.z - centroid[2];
    const res2 = await fetch('/api/parts/transform-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids, dx, dy, dz, copy: false, skip_undo: true }),
    });
    const data2 = await res2.json().catch(() => ({}));
    if (!res2.ok) { c.showToast(data2.error || 'Align failed', true); return; }
    c.applyPartsDelta(data2);
    c.showToast('Aligned faces');
    align = { from: null, to: null, flip: align.flip };
  }

  function ensureBanner() {
    let bar = document.getElementById('ref-edit-banner');
    if (bar) return bar;
    bar = document.createElement('div');
    bar.id = 'ref-edit-banner';
    bar.style.cssText = 'display:none;position:fixed;top:52px;left:50%;transform:translateX(-50%);z-index:45;background:#fef3c7;color:#78350f;padding:6px 10px;border-radius:8px;font:12px system-ui;gap:8px;align-items:center';
    bar.innerHTML = '<span>Editing Reference Part — Done</span><button id="ref-edit-done">Done</button><button id="ref-edit-reload">Reload from source file</button>';
    document.body.appendChild(bar);
    bar.querySelector('#ref-edit-done').onclick = () => {
      window.ChipCADReferenceEdit = null;
      bar.style.display = 'none';
    };
    bar.querySelector('#ref-edit-reload').onclick = async () => {
      const c = cad();
      const id = c.getSelectedPartId();
      const part = (c.getAppState()?.parts || []).find((p) => p.id === id);
      if (!part || !part.reference_source) { c.showToast('This Reference Part has no source file', true); return; }
      const res = await fetch('/api/library/insert', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: part.reference_source, as_reference: true }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { c.showToast(data.error || 'Reload failed', true); return; }
      c.applyPartsDelta(data);
      c.showToast('Reloaded Reference Part');
    };
    return bar;
  }

  function ensureRefMenu() {
    let menu = document.getElementById('ref-part-menu');
    if (menu) return menu;
    menu = document.createElement('div');
    menu.id = 'ref-part-menu';
    menu.style.cssText = 'display:none;position:fixed;z-index:50;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:4px;font:12px system-ui;box-shadow:0 8px 20px rgba(0,0,0,.16)';
    menu.innerHTML = '<button data-act="toggle" style="display:block;width:100%;text-align:left;border:0;background:transparent;padding:6px 8px;cursor:pointer">Reference Part (rigid prop — stays intact in Exploded View & excluded from cut list)</button><button data-act="edit" style="display:block;width:100%;text-align:left;border:0;background:transparent;padding:6px 8px;cursor:pointer">Edit Reference Part</button>';
    document.body.appendChild(menu);
    menu.addEventListener('click', async (e) => {
      const act = e.target.closest('button')?.dataset.act;
      menu.style.display = 'none';
      const c = cad();
      const id = c.getSelectedPartId();
      if (!id) return;
      const ids = c.selectedMovePartIds(id);
      const part = (c.getAppState()?.parts || []).find((p) => p.id === id);
      if (act === 'edit') {
        window.ChipCADReferenceEdit = { group: part && part.reference_group };
        const bar = ensureBanner();
        bar.style.display = 'flex';
        return;
      }
      const res = await fetch('/api/parts/reference', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, is_reference: !(part && part.is_reference) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { c.showToast(data.error || 'Could not update Reference Part', true); return; }
      c.applyPartsDelta(data);
      c.showToast(part && part.is_reference ? 'Reference Part turned off' : 'Reference Part');
    });
    return menu;
  }

  function syncInspector() {
    const c = cad();
    const host = document.getElementById('inspector') || document.querySelector('.inspector');
    if (!c || !host) return;
    let row = document.getElementById('ref-inspector-toggle');
    if (!row) {
      row = document.createElement('label');
      row.id = 'ref-inspector-toggle';
      row.style.cssText = 'display:flex;gap:6px;align-items:center;margin:8px 0;font:12px system-ui';
      row.innerHTML = '<input type="checkbox" id="ref-inspector-check"> Reference Part (rigid prop — stays intact in Exploded View & excluded from cut list)';
      host.appendChild(row);
      row.querySelector('input').onchange = async (e) => {
        const id = c.getSelectedPartId();
        if (!id) return;
        const ids = c.selectedMovePartIds(id);
        const res = await fetch('/api/parts/reference', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids, is_reference: e.target.checked }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) { c.showToast(data.error || 'Could not update Reference Part', true); return; }
        c.applyPartsDelta(data);
      };
    }
    const id = c.getSelectedPartId();
    const part = (c.getAppState()?.parts || []).find((p) => p.id === id);
    row.style.display = part ? 'flex' : 'none';
    const box = row.querySelector('input');
    if (document.activeElement !== box) box.checked = !!(part && part.is_reference);
  }

  function boot() {
    const c = cad();
    if (!c || !c.renderer) { setTimeout(boot, 200); return; }
    ensureHud();
    setMode('point');
    ensureBanner();
    ensureRefMenu();
    const canvas = c.renderer.domElement;
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || c.getActiveTool() !== 'move') return;
      if (mode === 'align') {
        const hit = faceInfo(c.pickFaceAtEvent(e));
        if (!hit) return;
        e.stopPropagation();
        e.preventDefault();
        if (!align.from) { align.from = hit; c.showToast('Align Faces: click the To face'); }
        else { align.to = hit; commitAlign(); }
        return;
      }
      if (mode !== 'triad') return;
      syncTriad();
      const hit = hitTriad(e);
      if (!hit) return;
      e.stopPropagation();
      e.preventDefault();
      const origin = triad.position.clone();
      drag = { origin, axis: hit.object.userData.dir || null, plane: hit.object.userData.plane || null, last: new (THREE().Vector3)() };
      c.controls.enabled = false;
    }, true);
    window.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const delta = drag.axis ? axisDragDelta(e, drag.axis, drag.origin) : planeDragDelta(e, drag.plane, drag.origin);
      drag.last.copy(delta);
      const ids = c.selectedMovePartIds(c.getSelectedPartId());
      for (const id of ids) {
        const entry = c.getPartMeshes().get(id);
        if (!entry) continue;
        entry.mesh.position.copy(delta);
        if (entry.edges) entry.edges.position.copy(delta);
      }
      window.ChipCADMove0158.showDistance(delta.length());
    });
    window.addEventListener('pointerup', async () => {
      if (!drag) return;
      const delta = drag.last.clone();
      drag = null;
      c.controls.enabled = true;
      const ids = c.selectedMovePartIds(c.getSelectedPartId());
      for (const id of ids) {
        const entry = c.getPartMeshes().get(id);
        if (!entry) continue;
        entry.mesh.position.set(0, 0, 0);
        if (entry.edges) entry.edges.position.set(0, 0, 0);
      }
      if (delta.length() > 0.01) await c.commitMoveDelta(delta, { copy: copyOn });
    });
    canvas.addEventListener('contextmenu', (e) => {
      if (e.button !== 2) return;
      const hit = c.pickFaceAtEvent(e);
      if (!hit) return;
      const menu = ensureRefMenu();
      menu.style.display = 'block';
      menu.style.left = e.clientX + 'px';
      menu.style.top = e.clientY + 'px';
    });
    window.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      document.querySelectorAll('#ref-part-menu, #ref-ctx-menu').forEach((menu) => { if (!menu.contains(e.target)) menu.style.display = 'none'; }); // CC-221
    }, true);
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.querySelectorAll('#ref-part-menu, #ref-ctx-menu').forEach((menu) => { menu.style.display = 'none'; }); // CC-221
      }
    }, true);
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Control') { copyOn = true; const badge = document.getElementById('move-0158-copy'); if (badge) badge.style.display = ''; }
      if (e.key === 'm' || e.key === 'M') setTimeout(() => { ensureHud().style.display = 'flex'; syncTriad(); }, 0);
    });
    window.addEventListener('keyup', (e) => {
      if (e.key === 'Control') { copyOn = false; const badge = document.getElementById('move-0158-copy'); if (badge) badge.style.display = 'none'; }
    });
    setInterval(() => {
      const hud = ensureHud();
      const on = c.getActiveTool() === 'move';
      hud.style.display = on ? 'flex' : 'none';
      if (on) syncTriad();
      else clearTriad();
      const bar = ensureBanner();
      bar.style.display = window.ChipCADReferenceEdit ? 'flex' : 'none';
      syncInspector();
    }, 250);
  }
  boot();
})();
