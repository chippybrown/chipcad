// ChipCAD Picture → 3D Relief (CNC height-map carving).
(function () {
  'use strict';

  const HUD_ID = 'hud-relief';
  let hud = null;
  let previewMesh = null;
  let previewTimer = 0;
  let imageB64 = '';
  let sourceName = '';
  let imagePx = [0, 0];
  let editingId = null;
  let savedPlacement = null;
  let depthStatus = null;

  function cad() { return window.ChipCAD || null; }

  function ensureHud() {
    if (hud) return hud;
    hud = document.createElement('div');
    hud.id = HUD_ID;
    hud.className = 'float-hud v014-hud relief-hud hidden';
    document.getElementById('viewport-wrap')?.appendChild(hud);
    return hud;
  }

  function hide() {
    clearPreview();
    hud?.classList.add('hidden');
    editingId = null;
    savedPlacement = null;
  }

  function clearPreview() {
    const c = cad();
    if (previewMesh && c?.scene) {
      c.scene.remove(previewMesh);
      previewMesh.geometry?.dispose?.();
      previewMesh.material?.dispose?.();
    }
    previewMesh = null;
    if (editingId) {
      const entry = c?.getPartMeshEntry?.(editingId);
      if (entry?.mesh) entry.mesh.visible = true;
    }
  }

  function selectedFacePlacement() {
    const c = cad();
    const face = c?.getSelectedFace?.() || c?.getLastFacePick?.();
    if (!face || !face.point) return null;
    const n = face.normal || [0, 0, 1];
    const THREE = c.THREE;
    const nn = new THREE.Vector3(n[0], n[1], n[2]).normalize();
    const ref = Math.abs(nn.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const u = new THREE.Vector3().crossVectors(ref, nn).normalize();
    if (u.lengthSq() < 1e-8) u.set(1, 0, 0);
    const v = new THREE.Vector3().crossVectors(nn, u).normalize();
    return {
      point: face.point,
      normal: [nn.x, nn.y, nn.z],
      u_axis: [u.x, u.y, u.z],
      v_axis: [v.x, v.y, v.z],
      partId: face.partId || null,
    };
  }

  function readSettings() {
    const g = (id) => document.getElementById(id);
    const width = parseFloat(g('rf-width')?.value || '120');
    let height = parseFloat(g('rf-height')?.value || '120');
    const keep = !!g('rf-aspect')?.checked;
    if (keep && imagePx[0] > 0 && imagePx[1] > 0) {
      height = width * imagePx[1] / imagePx[0];
      if (g('rf-height')) g('rf-height').value = height.toFixed(2);
    }
    const place = g('rf-place')?.value || 'part';
    const settings = {
      source_kind: g('rf-kind')?.value || 'heightmap',
      depth_method: (g('rf-kind')?.value === 'photo') ? 'luminance_edge_aware' : 'heightmap',
      width_mm: width,
      height_mm: height,
      keep_aspect: keep,
      max_depth_mm: parseFloat(g('rf-depth')?.value || '6'),
      base_thickness_mm: parseFloat(g('rf-base')?.value || '8'),
      mode: g('rf-mode')?.value || 'raised',
      invert: !!g('rf-invert')?.checked,
      blur: parseFloat(g('rf-blur')?.value || '0.6'),
      resolution: parseInt(g('rf-res')?.value || '128', 10),
      origin: [0, 0, 0],
      u_axis: [1, 0, 0],
      v_axis: [0, 1, 0],
      normal: [0, 0, 1],
    };
    if (place === 'keep' && savedPlacement) {
      settings.origin = savedPlacement.origin.slice();
      settings.u_axis = savedPlacement.u_axis.slice();
      settings.v_axis = savedPlacement.v_axis.slice();
      settings.normal = savedPlacement.normal.slice();
    } else if (place === 'face') {
      const fp = selectedFacePlacement();
      if (fp) {
        const ox = fp.point[0] - fp.u_axis[0] * width * 0.5 - fp.v_axis[0] * height * 0.5;
        const oy = fp.point[1] - fp.u_axis[1] * width * 0.5 - fp.v_axis[1] * height * 0.5;
        const oz = fp.point[2] - fp.u_axis[2] * width * 0.5 - fp.v_axis[2] * height * 0.5;
        settings.origin = [ox, oy, oz];
        settings.u_axis = fp.u_axis;
        settings.v_axis = fp.v_axis;
        settings.normal = fp.normal;
      }
    }
    return settings;
  }

  function showPreviewMesh(meshDto) {
    const c = cad();
    if (!c?.THREE || !c.scene || !meshDto) return;
    clearPreview();
    const THREE = c.THREE;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(meshDto.positions, 3));
    if (meshDto.normals && meshDto.normals.length) {
      geom.setAttribute('normal', new THREE.Float32BufferAttribute(meshDto.normals, 3));
    } else {
      geom.computeVertexNormals();
    }
    geom.setIndex(meshDto.indices);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xc4a574,
      roughness: 0.55,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });
    previewMesh = new THREE.Mesh(geom, mat);
    previewMesh.name = 'relief-preview';
    c.scene.add(previewMesh);
    if (editingId) {
      const entry = c.getPartMeshEntry?.(editingId);
      if (entry?.mesh) entry.mesh.visible = false;
    }
  }

  async function api(path, opts) {
    const res = await fetch(path, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('Request failed: ' + path));
    return data;
  }

  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(runPreview, 90);
  }

  async function runPreview() {
    if (!imageB64) return;
    const status = document.getElementById('rf-status');
    try {
      if (status) status.textContent = 'Updating preview…';
      const data = await api('/api/relief/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image_base64: imageB64, settings: readSettings() }),
      });
      imagePx = data.image_px || imagePx;
      showPreviewMesh(data.mesh);
      const bits = data.bit_depth ? (data.bit_depth + '-bit') : '';
      const grid = data.grid ? (data.grid[0] + '×' + data.grid[1]) : '';
      if (status) status.textContent = bits + '  ·  grid ' + grid;
      const hEl = document.getElementById('rf-height');
      if (hEl && data.settings) hEl.value = Number(data.settings.height_mm).toFixed(2);
    } catch (err) {
      if (status) status.textContent = err.message || String(err);
      cad()?.showToast?.(err.message || String(err), true);
    }
  }

  async function loadFile(file) {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    imageB64 = btoa(bin);
    sourceName = file.name || 'relief.png';
    const thumb = document.getElementById('rf-thumb');
    if (thumb) {
      thumb.src = URL.createObjectURL(file);
      thumb.classList.remove('hidden');
    }
    const nameEl = document.getElementById('rf-file-name');
    if (nameEl) nameEl.textContent = sourceName;
    schedulePreview();
  }

  async function applyRelief() {
    if (!imageB64) {
      cad()?.showToast?.('Pick a picture first', true);
      return;
    }
    const settings = readSettings();
    try {
      let data;
      if (editingId) {
        data = await api('/api/parts/' + editingId + '/relief', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ settings, image_base64: imageB64, source_name: sourceName }),
        });
      } else {
        data = await api('/api/relief/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            image_base64: imageB64,
            source_name: sourceName,
            settings,
          }),
        });
      }
      clearPreview();
      if (data.state && cad()?.applyState) cad().applyState(data.state);
      cad()?.showToast?.(editingId ? 'Relief updated' : 'Relief added');
      hide();
      cad()?.setTool?.('select');
    } catch (err) {
      cad()?.showToast?.(err.message || String(err), true);
    }
  }

  function fillFromPart(part) {
    const b = part.base || {};
    const set = (id, v) => { const el = document.getElementById(id); if (el && v != null) el.value = v; };
    set('rf-width', b.width_mm);
    set('rf-height', b.height_mm);
    set('rf-depth', b.max_depth_mm);
    set('rf-base', b.base_thickness_mm);
    set('rf-mode', b.mode || 'raised');
    set('rf-blur', b.blur);
    set('rf-res', b.resolution);
    set('rf-kind', b.source_kind || 'heightmap');
    const inv = document.getElementById('rf-invert');
    if (inv) inv.checked = !!b.invert;
    const asp = document.getElementById('rf-aspect');
    if (asp) asp.checked = b.keep_aspect !== false;
  }

  async function open(opts) {
    const c = cad();
    ensureHud();
    editingId = null;
    savedPlacement = null;
    imageB64 = '';
    sourceName = '';
    imagePx = [0, 0];
    try {
      depthStatus = await api('/api/relief/depth-status');
    } catch (_) {
      depthStatus = { label: 'Luminance depth (offline fallback)', notes: '' };
    }

    const selId = c?.getSelectedPartId?.();
    const part = (c?.getState?.()?.parts || []).find((p) => p.id === selId);
    const editing = !!(opts && opts.edit) || (part && part.base && part.base.kind === 'relief');
    if (editing && part && part.base.kind === 'relief') editingId = part.id;

    const face = selectedFacePlacement();
    const photoNote = depthStatus.label || 'Luminance depth (offline fallback)';

    hud.innerHTML = `
      <div class="hud-title">
        <span>Picture to Relief</span>
        <button class="hud-close" id="rf-close" title="Close">×</button>
      </div>
      <div class="v014-hud-body relief-body">
        <div class="relief-pick">
          <img id="rf-thumb" class="relief-thumb hidden" alt="Source picture" />
          <label class="tb-btn relief-file-btn">Choose picture…
            <input id="rf-file" type="file" accept=".png,.jpg,.jpeg,.bmp,.PNG,.JPG,.JPEG,.BMP,image/png,image/jpeg,image/bmp" hidden />
          </label>
          <div id="rf-file-name" class="v-muted">PNG, JPG, or BMP · 8 or 16 bit</div>
        </div>
        <div class="hud-row"><label>Use as</label>
          <select id="rf-kind" class="v-in">
            <option value="heightmap">Height map (white = high)</option>
            <option value="photo">Photo to depth</option>
          </select>
        </div>
        <div id="rf-photo-note" class="relief-note hidden">${photoNote}. Darker / lighter tones become carving depth after edge-aware smoothing.</div>
        <div class="hud-row"><label>Width</label><input id="rf-width" class="v-in" type="number" min="1" step="1" value="120" /></div>
        <div class="hud-row"><label>Height</label><input id="rf-height" class="v-in" type="number" min="1" step="1" value="120" /></div>
        <label class="relief-check"><input id="rf-aspect" type="checkbox" checked /> Keep aspect ratio</label>
        <div class="hud-row"><label>Max depth</label><input id="rf-depth" class="v-in" type="number" min="0.1" step="0.25" value="6" /></div>
        <div class="hud-row"><label>Base</label><input id="rf-base" class="v-in" type="number" min="0.4" step="0.25" value="8" /></div>
        <div class="hud-row"><label>Style</label>
          <select id="rf-mode" class="v-in">
            <option value="raised">Raised (proud)</option>
            <option value="recessed">Recessed (carved in)</option>
          </select>
        </div>
        <label class="relief-check"><input id="rf-invert" type="checkbox" /> Invert (black = high)</label>
        <div class="hud-row"><label>Smooth</label><input id="rf-blur" class="v-in" type="range" min="0" max="6" step="0.1" value="0.6" /></div>
        <div class="hud-row"><label>Detail</label><input id="rf-res" class="v-in" type="range" min="32" max="256" step="8" value="128" /></div>
        <div class="hud-row"><label>Place</label>
          <select id="rf-place" class="v-in">
            ${editingId ? '<option value="keep" selected>Keep current placement</option>' : ''}
            <option value="part"${editingId ? '' : (!face ? ' selected' : '')}>Own part on the ground</option>
            <option value="face"${!editingId && face ? ' selected' : ''}>On selected face</option>
          </select>
        </div>
        <div id="rf-status" class="v-muted">Pick a picture to preview the relief.</div>
        <div class="hud-row relief-actions">
          <button id="rf-apply" class="tb-btn primary" style="flex:1">${editingId ? 'Update Relief' : 'Add Relief'}</button>
          <button id="rf-cancel" class="tb-btn">Close</button>
        </div>
      </div>
    `;
    hud.classList.remove('hidden');
    c?.setHint?.('Picture to Relief: choose a height map or photo, adjust depth, then Add Relief. ChipCAM can read the height map.');

    const kind = document.getElementById('rf-kind');
    const note = document.getElementById('rf-photo-note');
    const syncKind = () => {
      if (note) note.classList.toggle('hidden', kind.value !== 'photo');
    };
    kind?.addEventListener('change', () => { syncKind(); schedulePreview(); });
    syncKind();

    document.getElementById('rf-close')?.addEventListener('click', () => { hide(); c?.setTool?.('select'); });
    document.getElementById('rf-cancel')?.addEventListener('click', () => { hide(); c?.setTool?.('select'); });
    document.getElementById('rf-file')?.addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) loadFile(f);
    });
    ['rf-width', 'rf-height', 'rf-depth', 'rf-base', 'rf-mode', 'rf-blur', 'rf-res', 'rf-place'].forEach((id) => {
      document.getElementById(id)?.addEventListener('input', schedulePreview);
      document.getElementById(id)?.addEventListener('change', schedulePreview);
    });
    document.getElementById('rf-aspect')?.addEventListener('change', schedulePreview);
    document.getElementById('rf-invert')?.addEventListener('change', schedulePreview);
    document.getElementById('rf-apply')?.addEventListener('click', applyRelief);

    if (editingId && part) {
      fillFromPart(part);
      savedPlacement = {
        origin: (part.base.origin || [0, 0, 0]).slice(),
        u_axis: (part.base.u_axis || [1, 0, 0]).slice(),
        v_axis: (part.base.v_axis || [0, 1, 0]).slice(),
        normal: (part.base.normal || [0, 0, 1]).slice(),
      };
      try {
        const img = await api('/api/relief/' + editingId + '/image');
        imageB64 = img.image_base64 || '';
        sourceName = part.base.source_name || part.name;
        const nameEl = document.getElementById('rf-file-name');
        if (nameEl) nameEl.textContent = sourceName;
        if (imageB64) {
          const thumb = document.getElementById('rf-thumb');
          if (thumb) {
            thumb.src = 'data:image/png;base64,' + imageB64;
            thumb.classList.remove('hidden');
          }
          schedulePreview();
        }
      } catch (err) {
        cad()?.showToast?.(err.message || String(err), true);
      }
    }
  }

  window.ChipCADRelief = { open, hide, clearPreview };
})();
