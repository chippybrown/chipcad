// ChipCAD — non-destructive Exploded View.
// Visually offsets part meshes outward from the model centre (Parts & Subparts fan out as
// cohesive groups first, then individual panels), optional dashed assembly trails, per-part
// custom explode offsets, and Scene capture/restore. Never touches backend CAD coordinates
// or Undo history: only Three.js object transforms are changed, and they return to the exact
// assembled transform when Exploded View is off or at 0%.
(function () {
  'use strict';

  const LS_KEY = 'chipcad.explode';
  const EYE_ON = '<svg class="cvp-eye" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg class="cvp-eye cvp-eye-off" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
  const DEFAULT_PCT = 60;
  const GROUP_GAIN = 1.15;   // top-level subparts separate as cohesive groups
  const PANEL_GAIN = 0.55;   // then panels inside a group separate a bit further
  const SCENE_ANIM_MS = 420; // matches the View panel camera tween feel

  function boot() {
    const C = window.ChipCAD;
    if (!C || !C.THREE || !C.scene || !C.getPartMeshes) { setTimeout(boot, 60); return; }
    if (!document.getElementById('cv-view-panel') || !document.getElementById('cv-mode-bar')) { setTimeout(boot, 60); return; }
    try { init(C); } catch (e) { console.error('Exploded View init failed', e); }
  }

  function loadLocal() { try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {}; } catch (_) { return {}; } }

  function init(C) {
    const THREE = C.THREE;
    const scene = C.scene, camera = C.camera, controls = C.controls, renderer = C.renderer;
    const canvas = renderer.domElement;
    const saved = loadLocal();

    const S = {
      enabled: false,
      pct: clampPct(saved.pct, DEFAULT_PCT) || DEFAULT_PCT, // remembered explode percentage
      trails: !!saved.trails,
      custom: {},            // partId -> [dx, dy, dz] world mm
      disp: 0,               // displayed factor 0..1 (animated)
      anim: null,
    };
    function clampPct(v, dflt) { v = Number(v); return Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : dflt; }
    function persist() { try { localStorage.setItem(LS_KEY, JSON.stringify({ pct: S.pct, trails: S.trails })); } catch (_) {} }

    // ---------------- View panel row (single eyeball row) ----------------
    const panel = document.getElementById('cv-view-panel');
    const row = document.createElement('div');
    row.className = 'cvp-row cvx-row';
    row.id = 'cvx-row';
    row.setAttribute('role', 'switch');
    row.tabIndex = 0;
    row.title = 'Exploded View: visually fan the parts apart (non-destructive). Controls appear in the top pill.';
    row.innerHTML = '<span class="cvp-name">Exploded View</span><span class="cvp-eye-wrap"></span>';
    const sec = document.getElementById('ccs-section');
    const scenesHead = panel.querySelector('.cvp-saved-head');
    const sep = scenesHead && scenesHead.previousElementSibling && scenesHead.previousElementSibling.classList.contains('cvp-sep') ? scenesHead.previousElementSibling : scenesHead;
    if (sec && sec.parentElement) sec.insertAdjacentElement('afterend', row);
    else if (sep) sep.insertAdjacentElement('beforebegin', row);
    else (panel.querySelector('.cvp-body') || panel).appendChild(row);
    row.addEventListener('click', () => setEnabled(!S.enabled));
    row.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); setEnabled(!S.enabled); } });

    // ---------------- Top pill (single line in #cv-mode-bar) ----------------
    const bar = document.getElementById('cv-mode-bar');
    const pill = document.createElement('div');
    pill.id = 'cv-explode-pill';
    pill.className = 'cv-explode-pill hidden';
    pill.setAttribute('role', 'group');
    pill.setAttribute('aria-label', 'Exploded View controls');
    pill.innerHTML = '<span class="cvx-pill-lbl">Explode:</span>'
      + '<input type="range" id="cvx-slider" min="0" max="100" step="1" value="' + S.pct + '" aria-label="Explode amount" title="Explode amount: 0% assembled, 100% fully exploded">'
      + '<span class="cvx-pill-val" id="cvx-val">' + Math.round(S.pct) + '%</span>'
      + '<button type="button" id="cvx-trails" title="Trails: show dashed assembly lines from each part back to its assembled position">Trails</button>'
      + '<button type="button" id="cvx-reset" title="Reset: clear custom per-part explode offsets (Shift-drag or arrow keys on the selected part) and return to the default explode">Reset</button>'
      + '<button type="button" id="cvx-off" class="cvx-off" title="Turn Exploded View off (remembers the explode % and custom offsets)">Off</button>';
    bar.appendChild(pill);
    for (const ev of ['pointerdown', 'mousedown', 'pointermove', 'mousemove', 'wheel', 'dblclick', 'click', 'contextmenu', 'keydown', 'keyup']) {
      pill.addEventListener(ev, (e) => e.stopPropagation());
    }
    const slider = pill.querySelector('#cvx-slider');
    slider.addEventListener('input', () => { S.anim = null; setPct(Number(slider.value)); });
    pill.querySelector('#cvx-trails').addEventListener('click', () => setTrails(!S.trails));
    pill.querySelector('#cvx-reset').addEventListener('click', () => resetCustom());
    pill.querySelector('#cvx-off').addEventListener('click', () => setEnabled(false));

    function syncUi() {
      row.classList.toggle('off', !S.enabled);
      row.setAttribute('aria-checked', S.enabled ? 'true' : 'false');
      const w = row.querySelector('.cvp-eye-wrap');
      const want = S.enabled ? 'on' : 'off';
      if (w.dataset.state !== want) { w.innerHTML = S.enabled ? EYE_ON : EYE_OFF; w.dataset.state = want; }
      pill.classList.toggle('hidden', !S.enabled);
      if (document.activeElement !== slider) slider.value = String(Math.round(S.pct));
      pill.querySelector('#cvx-val').textContent = Math.round(S.pct) + '%';
      const tb = pill.querySelector('#cvx-trails');
      tb.classList.toggle('active', S.trails);
      tb.setAttribute('aria-pressed', S.trails ? 'true' : 'false');
      const n = Object.keys(S.custom).length;
      pill.querySelector('#cvx-reset').classList.toggle('has-custom', n > 0);
      pill.querySelector('#cvx-reset').title = n > 0
        ? 'Reset: clear ' + n + ' custom per-part explode offset' + (n === 1 ? '' : 's') + ' and return to the default explode'
        : 'Reset: clear custom per-part explode offsets (Shift-drag or arrow keys on the selected part) and return to the default explode';
    }

    // ---------------- Layout: part centres, hierarchy ----------------
    let layout = { sig: '', parts: new Map(), modelCenter: new THREE.Vector3(), radius: 100, diag: 200 };

    function partBox(p, entry) {
      if (Array.isArray(p.bbox_min) && Array.isArray(p.bbox_max)) {
        return new THREE.Box3(new THREE.Vector3().fromArray(p.bbox_min), new THREE.Vector3().fromArray(p.bbox_max));
      }
      const pos = entry && entry.positions;
      const b = new THREE.Box3();
      if (pos) for (let i = 0; i + 2 < pos.length; i += 3) b.expandByPoint(new THREE.Vector3(pos[i], pos[i + 1], pos[i + 2]));
      return b;
    }

    function hierarchy() {
      const st = C.getState();
      const ph = st && st.scene_meta && st.scene_meta.partHierarchy;
      if (!ph || typeof ph !== 'object') return { parents: {}, assemblies: [] };
      const parents = Object.assign({}, ph.parents || {});
      const assemblies = Array.isArray(ph.assemblies) ? ph.assemblies.filter(a => a && a.id) : [];
      for (const a of assemblies) if (a.parentId && !parents['a:' + a.id]) parents['a:' + a.id] = a.parentId;
      return { parents, assemblies };
    }

    function computeLayout() {
      const st = C.getState();
      const parts = (st && st.parts) || [];
      const pm = C.getPartMeshes();
      const H = hierarchy();
      const sig = parts.map(p => p.id + ':' + (pm.has(p.id) ? 1 : 0)).join(',') + '|' + JSON.stringify(H.parents) + '|' + H.assemblies.map(a => a.id).join(',');
      if (sig === layout.sig) return layout;
      const info = new Map();
      const model = new THREE.Box3();
      for (const p of parts) {
        const e = pm.get(p.id);
        if (!e || !e.mesh) continue;
        const b = partBox(p, e);
        if (b.isEmpty()) continue;
        info.set(String(p.id), { id: String(p.id), box: b, center: b.getCenter(new THREE.Vector3()) });
        model.union(b);
      }
      const mc = model.isEmpty() ? new THREE.Vector3() : model.getCenter(new THREE.Vector3());
      const size = model.isEmpty() ? new THREE.Vector3(100, 100, 100) : model.getSize(new THREE.Vector3());
      const diag = Math.max(1, size.length());
      const radius = Math.max(1, diag * 0.5);

      // Group boxes (assemblies) = union of descendant part boxes.
      const asmIds = new Set(H.assemblies.map(a => 'a:' + a.id));
      const parentOf = (key) => { const p = H.parents[key]; return p && (asmIds.has(p) || info.has(p.slice(2))) ? p : null; };
      const groupBox = new Map();
      for (const [id, inf] of info) {
        let k = parentOf('p:' + id), guard = 0;
        while (k && guard++ < 64) {
          let gb = groupBox.get(k); if (!gb) { gb = new THREE.Box3(); groupBox.set(k, gb); }
          gb.union(inf.box);
          k = parentOf(k);
        }
      }
      const centerOfKey = (k) => {
        if (!k) return mc;
        if (k.startsWith('p:')) { const i = info.get(k.slice(2)); return i ? i.center : mc; }
        const gb = groupBox.get(k); return gb && !gb.isEmpty() ? gb.getCenter(new THREE.Vector3()) : mc;
      };
      // Sibling index for coincident-centre fallback directions.
      const sibIndex = new Map();
      const countSibs = (k) => { const par = parentOf(k) || ''; const n = sibIndex.get(par) || 0; sibIndex.set(par, n + 1); return n; };
      const order = {};
      for (const a of H.assemblies) order['a:' + a.id] = countSibs('a:' + a.id);
      for (const id of info.keys()) order['p:' + id] = countSibs('p:' + id);

      for (const [id, inf] of info) {
        // chain from top-level node down to the part
        const chain = ['p:' + id];
        let k = parentOf('p:' + id), guard = 0;
        while (k && guard++ < 64) { chain.unshift(k); k = parentOf(k); if (chain.includes(k)) break; }
        const off = new THREE.Vector3();
        let parentCenter = mc;
        chain.forEach((node, depth) => {
          const c = centerOfKey(node);
          let d = c.clone().sub(parentCenter);
          const gain = depth === 0 ? GROUP_GAIN : PANEL_GAIN;
          if (d.length() < diag * 0.01) {
            // centred node: fan siblings out in a ring on the horizontal plane (up for a lone one)
            const n = sibIndex.get(parentOf(node) || '') || 1;
            if (n <= 1 && depth === 0) d.set(0, 0, 0);
            else { const a = (order[node] || 0) / n * Math.PI * 2; d.set(Math.cos(a), Math.sin(a), 0).multiplyScalar(diag * 0.12); }
            off.addScaledVector(d, gain);
          } else {
            off.addScaledVector(d, gain);
          }
          parentCenter = c;
        });
        inf.dir = off; // offset at 100%
      }
      layout = { sig, parts: info, modelCenter: mc, radius, diag };
      return layout;
    }

    // ---------------- Applying offsets to meshes (compose with Interact) ----------------
    const track = new WeakMap(); // object3D -> { applied: Vector3, written: Vector3 }
    const appliedParts = new Map(); // partId -> Vector3 currently applied visual offset

    function applyObj(obj, off) {
      if (!obj) return;
      let t = track.get(obj);
      if (!t) { t = { applied: new THREE.Vector3(), written: obj.position.clone() }; track.set(obj, t); }
      if (t.applied.lengthSq() === 0 && off.lengthSq() === 0 && obj.position.equals(t.written)) return;
      if (obj.position.distanceToSquared(t.written) > 1e-12) t.applied.set(0, 0, 0); // Interact / mate preview rewrote it
      obj.position.sub(t.applied).add(off);
      t.applied.copy(off);
      t.written.copy(obj.position);
    }

    function baseOf(obj) {
      const t = track.get(obj);
      if (!t) return obj.position.clone();
      if (obj.position.distanceToSquared(t.written) > 1e-12) return obj.position.clone();
      return obj.position.clone().sub(t.applied);
    }

    function targetFactor() { return S.enabled ? S.pct / 100 : 0; }

    function stepAnim(now) {
      if (!S.anim) return;
      const t = Math.min(1, (now - S.anim.t0) / S.anim.dur);
      const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      S.disp = S.anim.from + (S.anim.to - S.anim.from) * e;
      if (t >= 1) { S.disp = S.anim.to; S.anim = null; }
    }

    function partOffset(id, f) {
      const inf = layout.parts.get(String(id));
      const v = new THREE.Vector3();
      if (!inf || f <= 0) return v;
      v.copy(inf.dir).multiplyScalar(f);
      const c = S.custom[String(id)];
      if (Array.isArray(c)) v.add(new THREE.Vector3(Number(c[0]) || 0, Number(c[1]) || 0, Number(c[2]) || 0).multiplyScalar(Math.min(1, f * 4)));
      return v;
    }

    // Highlight overlays (selected / hovered faces) are built in assembled coordinates; follow the part.
    const hlOwner = new WeakMap();
    function ownerOfOverlay(obj) {
      if (hlOwner.has(obj)) return hlOwner.get(obj);
      let owner = null;
      const g = obj.geometry;
      const pos = g && g.getAttribute && g.getAttribute('position');
      if (pos && pos.count) {
        const p = new THREE.Vector3(pos.getX(0), pos.getY(0), pos.getZ(0));
        const pm = C.getPartMeshes();
        let best = Infinity;
        for (const [id, e] of pm) {
          const arr = e.positions; if (!arr) continue;
          for (let i = 0; i + 2 < arr.length; i += 3) {
            const d = (arr[i] - p.x) ** 2 + (arr[i + 1] - p.y) ** 2 + (arr[i + 2] - p.z) ** 2;
            if (d < best) { best = d; owner = String(id); if (d < 1e-8) break; }
          }
          if (best < 1e-8) break;
        }
      }
      hlOwner.set(obj, owner);
      return owner;
    }

    let highlightGroup = null, overlayGroupVS = null;

    // ---------------- Trails ----------------
    const trailGroup = new THREE.Group();
    trailGroup.name = 'cvx-trails';
    trailGroup.raycast = function () {};
    scene.add(trailGroup);
    const trails = new Map(); // partId -> line
    const trailMat = new THREE.LineDashedMaterial({ color: 0x0ea5e9, dashSize: 12, gapSize: 8, transparent: true, opacity: 0.75, depthTest: false, depthWrite: false });
    const trailDotMat = new THREE.MeshBasicMaterial({ color: 0x0ea5e9, transparent: true, opacity: 0.8, depthTest: false, depthWrite: false });
    const dotGeo = new THREE.SphereGeometry(1, 10, 8);

    function clearTrails() {
      for (const t of trails.values()) { trailGroup.remove(t.line); trailGroup.remove(t.dot); t.line.geometry.dispose(); }
      trails.clear();
    }

    function updateTrails(f) {
      const show = S.enabled && S.trails && f > 0.001;
      trailGroup.visible = show;
      if (!show) { if (trails.size) clearTrails(); return; }
      const pm = C.getPartMeshes();
      const live = new Set();
      for (const [id, e] of pm) {
        if (!e.mesh || !e.mesh.visible) continue;
        const off = appliedParts.get(String(id));
        if (!off || off.lengthSq() < 1e-6) continue;
        live.add(String(id));
        let t = trails.get(String(id));
        if (!t) {
          const g = new THREE.BufferGeometry();
          g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0], 3));
          const line = new THREE.Line(g, trailMat);
          line.frustumCulled = false; line.renderOrder = 9990; line.raycast = function () {};
          const dot = new THREE.Mesh(dotGeo, trailDotMat);
          dot.renderOrder = 9990; dot.raycast = function () {};
          trailGroup.add(line); trailGroup.add(dot);
          t = { line, dot }; trails.set(String(id), t);
        }
        const inf = layout.parts.get(String(id));
        if (!inf) continue;
        // assembled centre follows Interact base transform (rotation + translation)
        const base = baseOf(e.mesh);
        const a = inf.center.clone().applyQuaternion(e.mesh.quaternion).add(base);
        const b = a.clone().add(off);
        const arr = t.line.geometry.getAttribute('position');
        arr.setXYZ(0, a.x, a.y, a.z); arr.setXYZ(1, b.x, b.y, b.z); arr.needsUpdate = true;
        t.line.computeLineDistances();
        t.dot.position.copy(a);
        const r = Math.max(2, layout.diag * 0.004) * (camera.isPerspectiveCamera ? camera.position.distanceTo(a) / Math.max(1, layout.diag * 1.6) : 1);
        t.dot.scale.setScalar(Math.max(1.5, r));
      }
      for (const [id, t] of trails) if (!live.has(id)) { trailGroup.remove(t.line); trailGroup.remove(t.dot); t.line.geometry.dispose(); trails.delete(id); }
      // dash size scales with model
      trailMat.dashSize = Math.max(4, layout.diag * 0.012); trailMat.gapSize = trailMat.dashSize * 0.65;
    }

    // ---------------- Frame update ----------------
    let wasActive = false;
    function update() {
      const now = performance.now();
      stepAnim(now);
      if (!S.anim) S.disp = targetFactor();
      const f = Math.max(0, Math.min(1, S.disp));
      const pm = C.getPartMeshes();
      if (f > 0) computeLayout();
      appliedParts.clear();
      for (const [id, e] of pm) {
        const off = partOffset(id, f);
        applyObj(e.mesh, off);
        if (e.edges) applyObj(e.edges, off);
        appliedParts.set(String(id), off);
      }
      const active = f > 0;
      if (active || wasActive) {
        if (!highlightGroup || !highlightGroup.parent) {
          const pm0 = C.getPartMeshes();
          const first = pm0.size ? pm0.values().next().value : null;
          const partsGrp = first && first.mesh ? first.mesh.parent : null;
          // The selection highlight group is the unnamed Group created right after the parts group.
          const gi = partsGrp ? scene.children.indexOf(partsGrp) : -1;
          const cand = gi >= 0 ? scene.children[gi + 1] : null;
          highlightGroup = cand && cand.isGroup && cand !== trailGroup ? cand : null;
        }
        if (highlightGroup) {
          const partObjs = new Set();
          for (const e of pm.values()) { partObjs.add(e.mesh); if (e.edges) partObjs.add(e.edges); }
          for (const ch of highlightGroup.children) {
            if (partObjs.has(ch)) continue;
            const pid = ownerOfOverlay(ch);
            const off = pid ? appliedParts.get(pid) : null;
            applyObj(ch, off || ZERO);
          }
        }
        // History feature locator markers: keep on their parts
      }
      wasActive = active;
      updateTrails(f);
      syncUi();
    }
    const ZERO = new THREE.Vector3();

    // Run right before every render so Interact, Visual Styles overlays and highlights are current.
    const origRender = renderer.render;
    renderer.render = function () { try { update(); } catch (e) { if (!update.warned) { update.warned = true; console.error('Exploded View update failed', e); } } return origRender.apply(this, arguments); };

    // ---------------- Public actions ----------------
    function animateTo(to, dur) {
      if (Math.abs(S.disp - to) < 1e-4) { S.disp = to; S.anim = null; return; }
      S.anim = { from: S.disp, to, t0: performance.now(), dur: dur || SCENE_ANIM_MS };
    }
    function setEnabled(on, opts) {
      on = !!on;
      if (on && S.pct <= 0) S.pct = DEFAULT_PCT;
      S.enabled = on;
      if (opts && opts.animate) animateTo(targetFactor());
      else { S.anim = null; S.disp = targetFactor(); }
      syncUi();
      if (C.setHint && on) C.setHint('Exploded View: drag the top slider to fan parts apart. Shift-drag or arrow keys nudge the selected part; Reset clears custom offsets.');
    }
    function setPct(v) { S.pct = clampPct(v, S.pct); S.anim = null; S.disp = targetFactor(); persist(); syncUi(); }
    function setTrails(on) { S.trails = !!on; persist(); syncUi(); }
    function setPartOffset(partId, dx, dy, dz) {
      const k = String(partId);
      dx = Number(dx) || 0; dy = Number(dy) || 0; dz = Number(dz) || 0;
      if (!dx && !dy && !dz) delete S.custom[k]; else S.custom[k] = [dx, dy, dz];
      syncUi();
    }
    function nudgePart(partId, dx, dy, dz) {
      const c = S.custom[String(partId)] || [0, 0, 0];
      setPartOffset(partId, c[0] + dx, c[1] + dy, c[2] + dz);
    }
    function resetCustom() { S.custom = {}; syncUi(); }

    function capture() {
      return { enabled: S.enabled, factor: Math.round(S.pct) / 100, trails: S.trails, customOffsets: JSON.parse(JSON.stringify(S.custom)) };
    }
    function restore(st, opts) {
      const animate = !opts || opts.animate !== false;
      if (!st || typeof st !== 'object') {
        // Scenes saved before Exploded View existed are assembled views.
        S.enabled = false;
      } else {
        S.enabled = !!st.enabled;
        if (typeof st.factor === 'number' && Number.isFinite(st.factor)) S.pct = clampPct(st.factor <= 1 ? st.factor * 100 : st.factor, S.pct);
        else if (typeof st.pct === 'number') S.pct = clampPct(st.pct, S.pct);
        S.trails = !!st.trails;
        S.custom = {};
        if (st.customOffsets && typeof st.customOffsets === 'object') {
          for (const [k, v] of Object.entries(st.customOffsets)) if (Array.isArray(v) && v.length >= 3) S.custom[k] = [Number(v[0]) || 0, Number(v[1]) || 0, Number(v[2]) || 0];
        }
      }
      if (animate) animateTo(targetFactor()); else { S.anim = null; S.disp = targetFactor(); }
      syncUi();
      return true;
    }

    // ---------------- Shift-drag / arrow-key per-part nudge ----------------
    const raycaster = new THREE.Raycaster();
    let drag = null;
    function pickPart(ev) {
      const rect = canvas.getBoundingClientRect();
      const ndc = new THREE.Vector2(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const pm = C.getPartMeshes();
      const meshes = [];
      for (const e of pm.values()) if (e.mesh && e.mesh.visible) meshes.push(e.mesh);
      const hits = raycaster.intersectObjects(meshes, false);
      return hits.length ? String(hits[0].object.userData.partId) : null;
    }
    function worldPerPixel(at) {
      const h = canvas.clientHeight || 1;
      if (camera.isPerspectiveCamera) return 2 * camera.position.distanceTo(at) * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / h;
      return (camera.top - camera.bottom) / (camera.zoom || 1) / h;
    }
    canvas.addEventListener('pointerdown', (ev) => {
      if (!S.enabled || !ev.shiftKey || ev.button !== 0) return;
      const id = pickPart(ev);
      if (!id) return;
      ev.preventDefault(); ev.stopPropagation();
      const e = C.getPartMeshes().get(isNaN(Number(id)) ? id : (C.getPartMeshes().has(id) ? id : Number(id)));
      const at = e && e.mesh ? e.mesh.getWorldPosition(new THREE.Vector3()) : controls.target.clone();
      drag = { id, x: ev.clientX, y: ev.clientY, wpp: worldPerPixel(at), enabled: controls.enabled };
      controls.enabled = false;
      try { canvas.setPointerCapture(ev.pointerId); } catch (_) {}
    }, true);
    canvas.addEventListener('pointermove', (ev) => {
      if (!drag) return;
      ev.preventDefault(); ev.stopPropagation();
      const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
      drag.x = ev.clientX; drag.y = ev.clientY;
      const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1).normalize();
      const d = right.multiplyScalar(dx * drag.wpp).addScaledVector(up, -dy * drag.wpp);
      const key = resolveId(drag.id);
      nudgePart(key, d.x, d.y, d.z);
    }, true);
    function endDrag(ev) {
      if (!drag) return;
      ev.stopPropagation();
      controls.enabled = drag.enabled;
      drag = null;
    }
    canvas.addEventListener('pointerup', endDrag, true);
    canvas.addEventListener('pointercancel', endDrag, true);
    function resolveId(id) {
      const pm = C.getPartMeshes();
      if (pm.has(id)) return id;
      for (const k of pm.keys()) if (String(k) === String(id)) return k;
      return id;
    }
    window.addEventListener('keydown', (ev) => {
      if (!S.enabled || !ev.key || !ev.key.startsWith('Arrow')) return;
      const t = ev.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const sel = C.getSelectedPartId ? C.getSelectedPartId() : null;
      if (sel == null) return;
      ev.preventDefault(); ev.stopPropagation();
      computeLayout();
      const step = layout.diag * (ev.shiftKey ? 0.06 : 0.015);
      const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1).normalize();
      const d = new THREE.Vector3();
      if (ev.key === 'ArrowLeft') d.addScaledVector(right, -step);
      if (ev.key === 'ArrowRight') d.addScaledVector(right, step);
      if (ev.key === 'ArrowUp') d.addScaledVector(up, ev.ctrlKey || ev.altKey ? 0 : step).add(ev.ctrlKey || ev.altKey ? new THREE.Vector3(0, 0, step) : new THREE.Vector3());
      if (ev.key === 'ArrowDown') d.addScaledVector(up, ev.ctrlKey || ev.altKey ? 0 : -step).add(ev.ctrlKey || ev.altKey ? new THREE.Vector3(0, 0, -step) : new THREE.Vector3());
      nudgePart(sel, d.x, d.y, d.z);
    }, true);

    syncUi();

    window.ChipCADExplode = {
      getState: () => ({ enabled: S.enabled, factor: S.pct / 100, pct: S.pct, trails: S.trails, customOffsets: JSON.parse(JSON.stringify(S.custom)), displayed: S.disp, animating: !!S.anim }),
      setEnabled,
      setFactor: (f) => setPct(Number(f) <= 1 ? Number(f) * 100 : Number(f)),
      setPercent: setPct,
      setTrails,
      setPartOffset,
      getPartOffset: (id) => (S.custom[String(id)] || [0, 0, 0]).slice(),
      nudgePart,
      reset: resetCustom,
      capture,
      restore,
      offsets: () => { const o = {}; for (const [id, v] of appliedParts) o[id] = v.toArray(); return o; },
      meshPositions: () => { const o = {}; for (const [id, e] of C.getPartMeshes()) o[id] = { mesh: e.mesh.position.toArray(), edges: e.edges ? e.edges.position.toArray() : null }; return o; },
      trailCount: () => trails.size,
      layoutInfo: () => { computeLayout(); const o = {}; for (const [id, i] of layout.parts) o[id] = i.dir.toArray().map(v => +v.toFixed(2)); return { center: layout.modelCenter.toArray(), diag: layout.diag, dirs: o }; },
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
