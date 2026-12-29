// ChipCAD 0.1.60 Parallel/Perspective toggle and Create Sketch plane picker.
(function () {
  function cad() { return window.ChipCAD; }

  function boot() {
    const C = cad();
    if (!C || !C.setCameraProjection) { setTimeout(boot, 80); return; }
    const nav = document.querySelector('.nav-widget');
    if (nav && !document.getElementById('btn-projection')) {
      const btn = document.createElement('button');
      btn.id = 'btn-projection';
      btn.type = 'button';
      btn.className = 'nav-icon-btn';
      btn.style.cssText = 'width:auto;padding:0 8px;font:11px system-ui,sans-serif;margin-top:6px';
      const saved = localStorage.getItem('chipcad.cameraProjection') || 'perspective';
      const paint = () => {
        const mode = C.getCameraProjection();
        btn.textContent = mode === 'parallel' ? 'Parallel' : 'Perspective';
        btn.title = mode === 'parallel' ? 'Switch to Perspective' : 'Switch to Parallel';
      };
      btn.onclick = () => {
        const next = C.getCameraProjection() === 'parallel' ? 'perspective' : 'parallel';
        C.setCameraProjection(next);
        paint();
      };
      nav.appendChild(btn);
      if (saved === 'parallel') C.setCameraProjection('parallel');
      paint();
    }

    if (!document.getElementById('btn-create-sketch')) {
      const bar = document.querySelector('.toolbar') || document.body;
      const sketchBtn = document.createElement('button');
      sketchBtn.id = 'btn-create-sketch';
      sketchBtn.type = 'button';
      sketchBtn.className = 'cad-group-btn';
      sketchBtn.textContent = 'Create Sketch';
      sketchBtn.title = 'Pick a sketch plane';
      sketchBtn.onclick = () => openPlanePicker();
      const fileGroup = document.querySelector('.file-menu-group');
      if (fileGroup && fileGroup.parentElement) fileGroup.parentElement.insertBefore(sketchBtn, fileGroup.nextSibling);
      else bar.appendChild(sketchBtn);
    }
  }

  function openPlanePicker() {
    closePicker();
    const C = cad();
    const box = document.createElement('div');
    box.id = 'sketch-plane-picker';
    box.style.cssText = 'position:fixed;left:50%;top:72px;transform:translateX(-50%);z-index:80;background:#fff;border:1px solid #cbd5e1;border-radius:12px;box-shadow:0 12px 30px rgba(15,23,42,.18);padding:12px;display:flex;gap:8px;align-items:center;font:13px system-ui,sans-serif';
    box.innerHTML = '<strong>Create Sketch</strong>';
    const planes = [
      ['ground', 'Ground XY', [0, 0, 1]],
      ['front', 'Front XZ', [0, -1, 0]],
      ['side', 'Side YZ', [1, 0, 0]],
    ];
    for (const [mode, label, n] of planes) {
      const b = document.createElement('button');
      b.textContent = label;
      b.onclick = () => beginSketch(mode, n);
      box.appendChild(b);
    }
    const face = document.createElement('button');
    face.textContent = 'Planar Face';
    face.onclick = () => {
      C.setSketchPlaneMode('face');
      C.showToast('Click a planar face');
      armFacePick();
      closePicker();
    };
    box.appendChild(face);
    document.body.appendChild(box);
  }

  function armFacePick() {
    const onClick = (e) => {
      if (e.target && e.target.closest && e.target.closest('#sketch-plane-picker, #btn-create-sketch, #btn-finish-sketch, .toolbar, .nav-widget')) return;
      const C = cad();
      const hit = C.pickFaceAtEvent && C.pickFaceAtEvent(e);
      if (!hit) return;
      const locked = C.lockSketchPlaneFromFace(hit);
      if (!locked) return;
      const n = (hit.face && hit.face.normal) || (hit.triangleNormal ? [hit.triangleNormal.x, hit.triangleNormal.y, hit.triangleNormal.z] : [0, 0, 1]);
      C.setTool && C.setTool('line');
      const focus = hit.point || null;
      let radius = 40;
      try {
        const part = (C.getState().parts || []).find((p) => p.id === hit.partId);
        if (part && part.bbox_min && part.bbox_max) {
          const dx = part.bbox_max[0] - part.bbox_min[0];
          const dy = part.bbox_max[1] - part.bbox_min[1];
          const dz = part.bbox_max[2] - part.bbox_min[2];
          radius = Math.max(Math.hypot(dx, dy, dz) * 0.85, Math.max(dx, dy, dz) * 0.75, 20);
        }
      } catch (_) {}
      finishReady(n, focus, radius);
      window.removeEventListener('pointerdown', onClick, true);
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('pointerdown', onClick, true);
  }

  function beginSketch(mode, normal) {
    const C = cad();
    C.setSketchPlaneMode(mode);
    C.setTool && C.setTool('line');
    finishReady(normal, null, 80);
    closePicker();
  }

  function finishReady(normal, focus, radius) {
    const C = cad();
    const T = C.THREE;
    const n = Array.isArray(normal) ? new T.Vector3(normal[0], normal[1], normal[2]) : normal;
    C.snapSketchCamera(n, focus, radius);
    let finish = document.getElementById('btn-finish-sketch');
    if (!finish) {
      finish = document.createElement('button');
      finish.id = 'btn-finish-sketch';
      finish.type = 'button';
      finish.textContent = 'Finish Sketch';
      finish.style.cssText = 'position:fixed;right:168px;bottom:28px;z-index:70;padding:8px 12px;border-radius:8px;border:1px solid #2563eb;background:#2563eb;color:#fff;cursor:pointer';
      finish.onclick = () => {
        C.setTool && C.setTool('select');
        if (C.restoreSketchCamera) C.restoreSketchCamera();
        finish.remove();
      };
      document.body.appendChild(finish);
    }
  }

  function closePicker() {
    document.getElementById('sketch-plane-picker')?.remove();
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closePicker();
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
