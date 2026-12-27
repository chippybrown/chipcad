// ChipCAD 0.1.59 SketchUp-style quick-rotate handles on the selected bounding box.
(function () {
  let handles = [];
  let drag = null;
  let typed = '';

  function cad() { return window.ChipCAD; }

  function clearHandles() {
    const C = cad();
    if (!C || !C.scene) return;
    for (const h of handles) {
      C.scene.remove(h);
      h.geometry?.dispose();
      h.material?.dispose();
    }
    handles = [];
  }

  function faceBasis(normal) {
    const n = normal.clone().normalize();
    const up = Math.abs(n.z) < 0.9 ? new (cad().THREE.Vector3)(0, 0, 1) : new (cad().THREE.Vector3)(1, 0, 0);
    const u = new (cad().THREE.Vector3)().crossVectors(up, n).normalize();
    const v = new (cad().THREE.Vector3)().crossVectors(n, u).normalize();
    return { n, u, v };
  }

  function showHandles(hit) {
    clearHandles();
    const C = cad();
    if (!C || !hit || C.getActiveTool() !== 'select') return;
    const THREE = C.THREE;
    const box = C.selectionWorldBox(hit.partId);
    if (!box || box.isEmpty()) return;
    const n = hit.face && hit.face.normal ? new THREE.Vector3(...hit.face.normal).normalize() : new THREE.Vector3(0, 0, 1);
    const { u, v } = faceBasis(n);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const reach = Math.max(size.length() * 0.18, 8);
    const corners = [
      center.clone().addScaledVector(u, reach).addScaledVector(v, reach),
      center.clone().addScaledVector(u, -reach).addScaledVector(v, reach),
      center.clone().addScaledVector(u, reach).addScaledVector(v, -reach),
      center.clone().addScaledVector(u, -reach).addScaledVector(v, -reach),
    ];
    for (const pos of corners) {
      const mesh = new THREE.Mesh(
        new THREE.TorusGeometry(Math.max(reach * 0.18, 2.2), 0.45, 8, 18),
        new THREE.MeshBasicMaterial({ color: 0xdc2626, depthTest: true })
      );
      mesh.position.copy(pos);
      mesh.lookAt(pos.clone().add(n));
      mesh.userData.quickRotate = { partId: hit.partId, pivot: center.clone(), axis: n.clone(), start: pos.clone() };
      C.scene.add(mesh);
      handles.push(mesh);
    }
  }

  function hitHandle(e) {
    const C = cad();
    if (!C || !handles.length) return null;
    const rect = C.renderer.domElement.getBoundingClientRect();
    const ndc = new C.THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new C.THREE.Raycaster();
    ray.setFromCamera(ndc, C.camera);
    const hits = ray.intersectObjects(handles, false);
    return hits[0] ? hits[0].object : null;
  }

  function boot() {
    const C = cad();
    if (!C || !C.renderer) { setTimeout(boot, 80); return; }
    const canvas = C.renderer.domElement;
    canvas.addEventListener('pointermove', (e) => {
      if (drag) {
        const THREE = C.THREE;
        const pivot = drag.pivot;
        const axis = drag.axis;
        const camDir = C.camera.getWorldDirection(new THREE.Vector3());
        const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(axis, pivot);
        const rect = canvas.getBoundingClientRect();
        const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
        const ray = new THREE.Raycaster();
        ray.setFromCamera(ndc, C.camera);
        const pt = new THREE.Vector3();
        if (!ray.ray.intersectPlane(plane, pt)) return;
        const arm = pt.clone().sub(pivot);
        if (arm.length() < 0.4) return;
        arm.normalize();
        const cross = new THREE.Vector3().crossVectors(drag.refArm, arm);
        let deg = Math.atan2(cross.dot(axis), drag.refArm.dot(arm)) * 180 / Math.PI;
        if (!e.altKey) deg = Math.round(deg / 5) * 5;
        drag.angle = deg;
        C.showToast('Rotate ' + deg.toFixed(1) + '° — release or type angle + Enter');
        void camDir;
        return;
      }
      if (C.getActiveTool() !== 'select') { clearHandles(); return; }
      if (hitHandle(e)) return;
      const face = C.pickFaceAtEvent(e);
      if (face && (face.partId === C.getSelectedPartId() || (C.selectedMovePartIds(C.getSelectedPartId()) || []).includes(face.partId))) {
        showHandles(face);
      } else if (!drag) {
        clearHandles();
      }
    });
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || C.getActiveTool() !== 'select') return;
      const handle = hitHandle(e);
      if (!handle) return;
      e.stopPropagation();
      e.preventDefault();
      const info = handle.userData.quickRotate;
      const refArm = info.start.clone().sub(info.pivot).normalize();
      drag = { ...info, refArm, angle: 0 };
      typed = '';
      C.controls.enabled = false;
    }, true);
    window.addEventListener('pointerup', async () => {
      if (!drag) return;
      const cur = drag;
      drag = null;
      C.controls.enabled = true;
      if (Math.abs(cur.angle) >= 0.5) {
        await C.commitRotateAngle(cur.angle, cur.pivot, cur.axis, cur.partId);
      }
      clearHandles();
    });
    window.addEventListener('keydown', async (e) => {
      if (!drag && C.getActiveTool() !== 'select') return;
      if (!handles.length && !drag) return;
      if (/^[0-9.\-]$/.test(e.key)) { typed += e.key; e.preventDefault(); return; }
      if (e.key === 'Enter' && typed) {
        const deg = Number(typed);
        typed = '';
        if (!Number.isFinite(deg)) return;
        const info = (drag || handles[0]?.userData.quickRotate);
        if (!info) return;
        drag = null;
        C.controls.enabled = true;
        await C.commitRotateAngle(deg, info.pivot, info.axis, info.partId);
        clearHandles();
      }
      if (e.key === 'Escape') { drag = null; typed = ''; C.controls.enabled = true; clearHandles(); }
    });
  }
  boot();
})();
