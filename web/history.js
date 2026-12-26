// ChipCAD Part History: compact single-line Part Steps, Edit Step pop-up, and an explicit
// Rollback mode with mouse-wheel history scrubbing.
// Non-destructive rollback: the 3D view shows a server-evaluated prefix of the part's steps via
// GET /api/parts/:id/history_preview?upto=N; the project itself is never modified by rollback.
(function () {
  const C = () => window.ChipCAD;
  // rb = { partId, index, total, preview, stepsSig }
  // index = number of history rows shown (1 = base only ... total = base + all steps)
  let rb = null;
  let reqSeq = 0;
  let rbMode = false;       // explicit Rollback toggle
  let rbModePart = null;    // part id the rollback mode belongs to
  let editor = null;        // { partId, stepId|null, n }
  let showFinal = false;    // Onshape-style Show Final: keep showing the finished part while rolled back / editing earlier steps
  const STEPS_ORDER_KEY = 'chipcad.histStepsOrder';
  let stepsOrder = 'asc';   // display only: 'asc' = oldest first, 'desc' = newest first. Build order never changes.
  try {
    const saved = localStorage.getItem(STEPS_ORDER_KEY);
    if (saved === 'desc' || saved === 'asc') stepsOrder = saved;
  } catch (_) {}

  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (mm) => { try { return C().fmtLen(mm); } catch { return String(mm); } };
  const units = () => { try { return C().getUnits(); } catch { return 'mm'; } };
  const unitLbl = () => (units() === 'in' ? 'in' : 'mm');
  const toMm = (v) => (units() === 'in' ? v * 25.4 : v);
  const state = () => C().getState();
  const getPart = (id) => state()?.parts.find(p => p.id === id) || null;
  const selPart = () => getPart(C().getSelectedPartId());

  function normalLabel(n) {
    if (!n) return '';
    const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
    if (az >= ax && az >= ay) return n[2] >= 0 ? 'Top' : 'Bottom';
    if (ax >= ay) return n[0] >= 0 ? 'Right' : 'Left';
    return n[1] >= 0 ? 'Back' : 'Front';
  }

  function baseLabel(part) {
    const k = part.base?.kind;
    if (k === 'box') return 'Base Box ' + fmt(part.base.width) + ' × ' + fmt(part.base.depth) + ' × ' + fmt(part.base.height);
    if (k === 'cylinder') return 'Base Cylinder ⌀' + fmt(part.base.diameter) + ' × ' + fmt(part.base.height);
    if (k === 'sketch_extrude') return 'Base Sketch Extrude';
    if (k === 'mesh') return 'Base Mesh';
    if (k === 'polypipe') return 'PolyPipe ' + (part.base.shape || 'Circle') + (part.base.hollow ? ' Hollow' : '') + ' ⌀' + fmt(part.base.diameter);
    if (k === 'text3d') return 'Text' + (part.base.text ? ' ' + part.base.text : '');
    return 'Base Solid' + (part.base?.source_name ? ' (' + part.base.source_name + ')' : '');
  }

  function stepLabel(st) {
    switch (st.kind) {
      case 'push_pull': {
        // CC-114: show the face and the signed distance with units, e.g. Push/Pull (Top) +0.5"
        const dv = Number(st.distance) || 0;
        const txt = fmt(dv);
        const signed = dv > 0 && !txt.startsWith('+') && !txt.startsWith('-') ? '+' + txt : txt;
        // ChipCAD.fmtLen already appends the unit (" or  mm).
        return 'Push/Pull (' + normalLabel(st.normal) + ') ' + signed;
      }
      case 'sketch_extrude': {
        // CC-109: a primitive converted to Merge/Cut from History Edit is labelled as that primitive.
        const rec = state()?.scene_meta?.histPrimOps?.[st.id];
        if (rec && rec.prim) {
          const P = rec.prim;
          const nm = P.type === 'cyl' ? 'Cylinder ⌀' + fmt(P.diameter) : P.type === 'box' ? 'Box ' + fmt(P.width) + ' × ' + fmt(P.depth) : 'Extrude';
          return nm + (st.is_cut ? ' Cut' : ' Merge');
        }
        const lbl = st.is_cut ? (st.through ? 'Sketch Cut (Thru)' : 'Sketch Cut') : 'Sketch Join';
        return lbl + (st.shape?.kind ? ' (' + st.shape.kind + ')' : '');
      }
      case 'transform':
        return Math.abs(st.rotate_angle_deg || 0) > 0.01
          ? 'Rotate ' + (st.rotate_angle_deg || 0).toFixed(1) + '°'
          : 'Move [' + fmt(st.dx) + ', ' + fmt(st.dy) + ', ' + fmt(st.dz) + ']';
      case 'cut_hole': return 'Round Hole ⌀' + fmt(st.diameter);
      case 'cut_pocket': case 'cut_rect': return 'Rect Pocket (' + normalLabel(st.normal) + ')';
      case 'fillet': return 'Fillet R' + fmt(st.radius);
      case 'chamfer': return 'Chamfer ' + fmt(st.distance);
      case 'shell': return 'Shell ' + fmt(st.thickness);
      case 'hole_wizard': return ('Hole ' + (st.hole_type ? '(' + st.hole_type + ') ' : '') + (st.diameter != null ? '⌀' + fmt(st.diameter) : '')).trim();
      case 'draft': return ('Draft ' + (st.angle_deg != null ? st.angle_deg.toFixed(1) + '°' : '')).trim();
      case 'direct_face_edit': return 'Face Edit';
      case 'mirror': return 'Mirror';
      case 'thread': return 'Thread';
      case 'rib_emboss': return 'Rib / Emboss';
      case 'joinery': return (st.label || 'Joinery') + (st.role ? ' (' + (st.role === 'host' ? 'Host' : 'Mating') + ')' : '') + (st.dogbones ? ' + dogbones' : '');
      case 'artwork': return 'Artwork' + (st.label ? ': ' + st.label : ' (V-Carve ' + (st.v_angle_deg || 90) + '°)');
      case 'scale': return 'Scale';
      case 'poly_pipe':
      case 'polypipe': {
        const req = st.req || {};
        const shape = req.profile?.shape || 'circle';
        const dia = req.profile?.diameter;
        return 'PolyPipe ' + shape + (req.hollow ? ' Hollow' : '') + (dia != null ? ' ⌀' + fmt(dia) : '');
      }
      case 'boolean': return 'Boolean ' + (st.op || '');
      case 'woodwork': return 'Woodwork ' + (st.joint_type || '');
      case 'split': return 'Split Body';
      default: return String(st.kind || 'Step').replace(/_/g, ' ');
    }
  }

  function deleteBtnHtml(inner) {
    if (!inner) return '';
    const m = String(inner).match(/<button class="step-del"[\s\S]*?<\/button>/);
    return m ? m[0].replace('class="step-del"', 'class="step-del hist-del"') : '';
  }

  function stepsSig(part) {
    return JSON.stringify([part.base, (part.steps || []).map(s => s.id), part.history_enabled]);
  }

  function isActiveFor(part) {
    return !!(rb && part && rb.partId === part.id && rb.index < rb.total);
  }

  function previewMeshFor(partId) {
    if (showFinal) return null; // Show Final ON: always draw the finished part
    if (rb && rb.partId === partId && rb.index < rb.total && rb.preview && rb.preview.mesh) return rb.preview.mesh;
    return null;
  }

  function clearRollback(rerender = true) {
    if (!rb) return;
    rb = null;
    reqSeq++;
    if (rerender && C()) {
      C().rebuildScene();
      C().renderInspector();
    }
    if (editor) setTimeout(syncEditorToRollback, 0);
  }

  async function setIndex(part, idx) {
    const total = 1 + (part.steps?.length || 0);
    idx = Math.max(1, Math.min(total, idx));
    if (idx >= total) {
      if (rb) clearRollback(true);
      return;
    }
    const same = rb && rb.partId === part.id;
    if (same && rb.index === idx && rb.preview) return;
    rb = { partId: part.id, index: idx, total, preview: same ? rb.preview : null, stepsSig: stepsSig(part) };
    const my = ++reqSeq;
    C().renderInspector();
    try {
      const res = await fetch('/api/parts/' + encodeURIComponent(part.id) + '/history_preview?upto=' + (idx - 1), { cache: 'no-store' });
      const data = await res.json();
      if (my !== reqSeq || !rb) return;
      if (!res.ok) throw new Error(data.error || ('Error ' + res.status));
      if (data.error || !data.mesh) {
        C().showToast('Can\'t show Step ' + idx + ': ' + (data.error || 'no geometry'), true);
        return;
      }
      rb.preview = data;
      C().rebuildScene();
      C().renderInspector();
    } catch (err) {
      if (my === reqSeq) C().showToast('History preview failed: ' + err.message, true);
    }
  }

  // ---------------- Rollback mode ----------------
  function isRollbackMode(part) {
    return rbMode && (!part || rbModePart === part.id);
  }

  function enterRollback(part, fromWheel) {
    if (!part || !part.history_enabled) return;
    if (!fromWheel || !editor) closeEditor();
    rbMode = true;
    rbModePart = part.id;
    C().renderInspector();
    C().showToast('Rollback mode ON: hover the History Wheel and roll the mouse wheel, or use Up/Down arrows · Esc exits');
  }

  function exitRollback() {
    if (!rbMode && !rb) return;
    rbMode = false;
    rbModePart = null;
    if (rb) clearRollback(true);
    else C().renderInspector();
  }

  function toggleRollback(part) {
    if (isRollbackMode(part)) exitRollback();
    else enterRollback(part);
  }

  // ---------------- Rendering ----------------
  function renderSteps(part, existingCards) {
    if (!part.history_enabled) {
      return '<div style="font-size:11.5px;color:#64748b">Direct solid mode (history off). Turn History ON to record new steps.</div>';
    }
    const steps = part.steps || [];
    const total = 1 + steps.length;
    if (rb && (rb.partId !== part.id || rb.stepsSig !== stepsSig(part) || rb.total !== total)) {
      rb = null; reqSeq++; setTimeout(() => C().rebuildScene(), 0);
    }
    if (rbMode && rbModePart !== part.id) { rbMode = false; rbModePart = null; }
    const mode = isRollbackMode(part);
    const active = isActiveFor(part);
    const cur = active ? rb.index : total;

    const rows = [];
    const rowHtml = (n, label, stepId, inner) => {
      const rolled = n > cur;
      const isCur = mode && n === cur;
      const tip = mode ? 'Rollback: click to show the part at step ' + n + ' · Right-click for options' : 'Click to edit step ' + n + ' · Right-click for options';
      return '<div class="hist-row' + (rolled ? ' hist-rolled' : '') + (isCur ? ' hist-current' : '') + '" data-hist-n="' + n + '" ' + (stepId ? 'data-step-id="' + esc(stepId) + '"' : '') + ' title="' + tip + '">'
        + '<div class="hist-row-head"><span class="hist-num">' + n + '</span><span class="hist-label">' + esc(label) + '</span>'
        + (rolled ? '<span class="hist-rolled-tag" title="Rolled back">&#8630;</span>' : '')
        + deleteBtnHtml(inner)
        + '</div>'
        + '</div>';
    };
    const divider = () => '<div class="hist-divider' + (active ? ' active' : '') + '" title="Rollback bar"><span></span><em>' + (active ? '&#9650; later steps rolled back' : 'end of history') + '</em><span></span></div>';

    const cards = existingCards || [];
    const logical = [{ n: 1, html: rowHtml(1, baseLabel(part), null, '') }];
    steps.forEach((st, i) => {
      logical.push({ n: i + 2, html: rowHtml(i + 2, stepLabel(st), st.id, cards[i] || '') });
    });
    const display = stepsOrder === 'desc' ? logical.slice().reverse() : logical;
    display.forEach((item) => {
      rows.push(item.html);
      // Divider stays next to the current logical step even when the list is shown newest-first.
      if (mode && item.n === cur && cur !== total) rows.push(divider());
    });
    if (steps.length === 0) rows.push('<div style="font-size:11.5px;color:#64748b;margin-top:4px">No extra feature steps yet.</div>');

    const finalBtn = '<button type="button" id="hist-show-final" class="hist-rb-toggle hist-show-final' + (showFinal ? ' on' : '') + '" aria-pressed="' + (showFinal ? 'true' : 'false') + '" title="'
      + (showFinal ? 'Show Final is ON: the 3D view keeps showing the finished part (all steps) even while you are rolled back to or editing an earlier step. Click to turn OFF.' : 'Show Final: keep showing the finished part (all steps) in 3D while you roll back to or edit an earlier step, so you see how the change affects the final part.')
      + '">&#9673; ' + (showFinal ? 'Show Final: ON' : 'Show Final') + '</button>';
    const toggle = '<button type="button" id="hist-rb-toggle" class="hist-rb-toggle' + (mode ? ' on' : '') + '" aria-pressed="' + (mode ? 'true' : 'false') + '" title="'
      + (mode ? 'Rollback mode is ON: hover the History Wheel and roll the mouse wheel, or use Up/Down arrows. Click to exit and restore the full part.' : 'Turn on Rollback mode: hover the History Wheel and roll the mouse wheel, or use Up/Down arrows, to step through this part\'s history live in 3D.')
      + '">&#9194; ' + (mode ? 'Rollback: ON' : 'Rollback') + '</button>';

    let banner = '';
    if (mode) {
      const badge = active
        ? '<span class="hist-badge rolled" id="hist-badge">Showing Step ' + cur + ' of ' + total + ' — Rollback active</span>'
        : '<span class="hist-badge" id="hist-badge">Step ' + total + ' / ' + total + '</span>';
      banner = '<div class="hist-rb-banner" id="hist-rb-banner">'
        + '<div class="hist-rb-banner-top">' + badge
        + '<span class="hist-nav">'
        + '<button type="button" class="hist-nav-btn" id="hist-prev" title="Step back in history" ' + (cur <= 1 ? 'disabled' : '') + '>&#9664;</button>'
        + '<button type="button" class="hist-nav-btn" id="hist-next" title="Step forward in history" ' + (cur >= total ? 'disabled' : '') + '>&#9654;</button>'
        + '<button type="button" class="hist-latest hist-done" id="hist-done" title="Exit Rollback mode and restore the full part (all steps kept)">Done</button>'
        + '</span></div>'
        + '<div class="hist-rb-banner-sub">History Wheel or Up/Down arrows scrub history · Esc or Done exits</div>'
        + '</div>';
    } else {
      banner = '<div class="hist-toolbar"><span class="hist-badge" id="hist-badge">Step ' + total + ' / ' + total + '</span></div>';
    }

    return ''
      + '<div class="hist-mode-row">' + finalBtn + toggle + '</div>'
      + banner
      + '<div class="hist-list' + (mode ? ' rb-mode' : '') + '" id="hist-list" title="' + (mode ? 'Rollback mode: hover the History Wheel to scrub, click a step to jump there' : 'Click a step to edit it · hover the History Wheel and roll the mouse wheel to scrub history') + '">'
      + rows.join('')
      + '</div>'
      + (mode ? '' : '<div class="hist-hint">Click a step to edit · Hover the History Wheel to scrub history · Up/Down arrows step when the pointer is off the wheel</div>');
  }

  function wire(part) {
    const sec = document.getElementById('hist-section');
    if (!sec || !part || !part.history_enabled) return;
    const live = () => getPart(part.id) || part;

    const sfb = document.getElementById('hist-show-final');
    if (sfb) sfb.onclick = (e) => {
      e.stopPropagation();
      showFinal = !showFinal;
      // Keep the rollback place and the docked Edit Step pop-up exactly as they are.
      C().rebuildScene();
      C().renderInspector();
    };
    const tgl = document.getElementById('hist-rb-toggle');
    if (tgl) tgl.onclick = (e) => { e.stopPropagation(); toggleRollback(live()); };

    const sortBtn = document.getElementById('hist-sort-toggle');
    if (sortBtn) sortBtn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      setStepsOrder(stepsOrder === 'desc' ? 'asc' : 'desc');
    };

    // Mouse-wheel history scrubbing lives only on the docked History Wheel (app.js wireJog).
    // Part Steps and the rest of the UI keep normal list scrolling / viewport zoom.

    if (editor) setTimeout(syncEditorToRollback, 0);

    sec.querySelectorAll('.hist-row').forEach(row => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        const n = parseInt(row.dataset.histN, 10);
        if (isRollbackMode(live())) {
          setIndex(live(), n);
        } else {
          triggerEditForRow(live(), n);
        }
      });
      row.addEventListener('dblclick', (e) => {
        const n = parseInt(row.dataset.histN, 10);
        const p = live();
        if (!p || !Number.isFinite(n)) return;
        const step = n > 1 ? (p.steps || [])[n - 2] : null;
        const sketchy = n === 1 ? (p.base?.kind === 'box' || p.base?.kind === 'cylinder' || p.base?.kind === 'sketch_extrude') : step?.kind === 'sketch_extrude';
        if (sketchy && window.ChipCAD?.beginSketchFeatureEdit) {
          e.preventDefault();
          e.stopPropagation();
          window.ChipCAD.beginSketchFeatureEdit(p.id, step && step.kind === 'sketch_extrude' ? step.id : null);
        }
      });
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const n = parseInt(row.dataset.histN, 10);
        if (Number.isFinite(n)) openHistContextMenu(e.clientX, e.clientY, live(), n, row);
      });
      const delBtn = row.querySelector('.hist-del, [data-del-step]');
      if (delBtn) {
        delBtn.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          const n = parseInt(row.dataset.histN, 10);
          if (Number.isFinite(n)) openDeleteConfirm(live(), n);
        };
      }
    });
    const prev = document.getElementById('hist-prev');
    const next = document.getElementById('hist-next');
    const done = document.getElementById('hist-done');
    const total = 1 + (part.steps?.length || 0);
    const curIdx = () => (rb && rb.partId === part.id ? rb.index : total);
    if (prev) prev.onclick = () => setIndex(live(), curIdx() - 1);
    if (next) next.onclick = () => setIndex(live(), curIdx() + 1);
    if (done) done.onclick = () => exitRollback();
  }

  // ---------------- Edit Step pop-up ----------------
  // Field descriptors: { key, label, value (display units), kind: 'len'|'deg', patch: 'step'|'base'|'project' }
  function fieldsFor(part, n) {
    const u = unitLbl();
    // Numeric (unit-less) display value; ChipCAD.fmtLen includes the unit suffix, which a number input rejects.
    const num = (mm) => { const v = units() === 'in' ? mm / 25.4 : mm; return String(Number(v.toFixed(units() === 'in' ? 4 : 3))); };
    if (n === 1) {
      const b = part.base || {};
      if (b.kind === 'box') return [
        { key: 'width', label: 'Width (' + u + ')', value: num(b.width), kind: 'len', via: 'base' },
        { key: 'depth', label: 'Depth (' + u + ')', value: num(b.depth), kind: 'len', via: 'base' },
        { key: 'height', label: 'Height (' + u + ')', value: num(b.height), kind: 'len', via: 'base' },
      ];
      if (b.kind === 'cylinder') return [
        { key: 'diameter', label: 'Diameter (' + u + ')', value: num(b.diameter), kind: 'len', via: 'base' },
        { key: 'height', label: 'Height (' + u + ')', value: num(b.height), kind: 'len', via: 'base' },
      ];
      if (b.kind === 'sketch_extrude' && b.distance != null) return [
        { key: 'distance', label: 'Extrude (' + u + ')', value: num(b.distance), kind: 'len', via: 'project_base' },
      ];
      return [];
    }
    const st = part.steps[n - 2];
    if (!st) return [];
    switch (st.kind) {
      case 'push_pull': return [{ key: 'distance', label: 'Dist (' + u + ')', value: num(st.distance), kind: 'len', via: 'step' }];
      case 'sketch_extrude': return st.through ? [] : [{ key: 'distance', label: 'Dist (' + u + ')', value: num(st.distance), kind: 'len', via: 'step' }];
      case 'cut_hole': {
        const f = [{ key: 'diameter', label: 'Dia (' + u + ')', value: num(st.diameter), kind: 'len', via: 'step' }];
        if (!st.through) f.push({ key: 'depth', label: 'Depth (' + u + ')', value: num(st.depth), kind: 'len', via: 'step' });
        return f;
      }
      case 'cut_pocket': case 'cut_rect': return [
        { key: 'width', label: 'W (' + u + ')', value: num(st.width), kind: 'len', via: 'step' },
        { key: 'height', label: 'H (' + u + ')', value: num(st.height), kind: 'len', via: 'step' },
      ];
      case 'fillet': return [{ key: 'radius', label: 'Radius (' + u + ')', value: num(st.radius), kind: 'len', via: 'step' }];
      case 'chamfer': return [{ key: 'distance', label: 'Dist (' + u + ')', value: num(st.distance), kind: 'len', via: 'step' }];
      // These step kinds are ignored by PATCH /steps; edit them through a project round-trip.
      case 'shell': return [{ key: 'thickness', label: 'Wall Thick (' + u + ')', value: num(st.thickness), kind: 'len', via: 'project' }];
      case 'hole_wizard': {
        const f = [{ key: 'diameter', label: 'Dia (' + u + ')', value: num(st.diameter), kind: 'len', via: 'project' }];
        if (!st.through && st.depth != null) f.push({ key: 'depth', label: 'Depth (' + u + ')', value: num(st.depth), kind: 'len', via: 'project' });
        return f;
      }
      case 'draft': return [{ key: 'angle_deg', label: 'Angle (°)', value: String(+(st.angle_deg || 0).toFixed(2)), kind: 'deg', via: 'project' }];
      default: return [];
    }
  }

  function closeEditor() {
    const el = document.getElementById('hist-edit-pop');
    if (el) el.remove();
    editor = null;
  }

  // True when the user explicitly clicked/tabbed into a field of the open Edit Step pop-up.
  function editorEngaged() {
    if (!editor) return false;
    const ae = document.activeElement;
    return !!(ae && ae.classList && ae.classList.contains('hist-edit-inp') && ae.closest('#hist-edit-pop'));
  }

  // Dock the pop-up in the top-left of the 3D viewport: just under the top toolbar, just right of the left sidebar.
  function dockEditor(pop) {
    // CC-78: share the remembered draggable dock position used by every floating tool pop-up.
    if (window.ChipCADHudDock && window.ChipCADHudDock.applyOne) { window.ChipCADHudDock.applyOne(pop); return; }
    const tb = document.querySelector('header.toolbar, .toolbar');
    const sb = document.querySelector('.sidebar');
    const vp = document.getElementById('viewport');
    const tbB = tb ? tb.getBoundingClientRect().bottom : 46;
    let leftBase = 0;
    if (sb) { const r = sb.getBoundingClientRect(); if (r.width > 0 && r.right > 0) leftBase = r.right; }
    if (vp) { const r = vp.getBoundingClientRect(); if (r.left > leftBase) leftBase = r.left; }
    const topBase = vp ? Math.max(tbB, vp.getBoundingClientRect().top) : tbB;
    pop.style.position = 'fixed';
    pop.style.left = Math.round(leftBase + 12) + 'px';
    pop.style.top = Math.round(topBase + 10) + 'px';
    pop.style.right = 'auto';
    pop.style.bottom = 'auto';
    pop.style.transform = 'none';
  }

  function editorBodyHtml(part, n) {
    const st = n > 1 ? part.steps[n - 2] : null;
    const title = n === 1 ? baseLabel(part) : stepLabel(st);
    const fields = fieldsFor(part, n);
    return { st, fields, html: '<div class="hud-title"><span>Edit Step ' + n + ': ' + esc(title) + '</span><button type="button" class="hud-close" id="hist-edit-x" title="Cancel (Esc)">×</button></div>'
      + (fields.length
        ? fields.map(f => '<div class="hud-row"><label class="hud-label">' + esc(f.label) + '</label><input class="hud-input hist-edit-inp" type="text" inputmode="decimal" data-key="' + f.key + '" data-kind="' + f.kind + '" value="' + esc(f.value) + '" /></div>').join('')
          + '<div class="hist-edit-hint">Click a value to edit it · roll the wheel on a clicked value to scrub it</div>'
        : '<div class="hist-edit-hint">This step has no editable values.</div>')
      + '<div class="hud-row hist-edit-actions"><button type="button" class="tb-btn chip-btn" id="hist-edit-cancel">Cancel</button>'
      + (fields.length ? '<button type="button" class="btn-primary" id="hist-edit-apply">Apply</button>' : '') + '</div>' };
  }

  function wireEditorButtons(pop, fields) {
    pop.querySelector('#hist-edit-x').onclick = closeEditor;
    pop.querySelector('#hist-edit-cancel').onclick = closeEditor;
    const ap = pop.querySelector('#hist-edit-apply');
    if (ap) ap.onclick = () => applyEditor(fields);
  }

  // Live-sync: while the pop-up is open and no field has been clicked into, follow the rollback position.
  function syncEditorToRollback() {
    if (!editor || editorEngaged()) return;
    const pop = document.getElementById('hist-edit-pop');
    const part = getPart(editor.partId);
    if (!pop || !part) return;
    const total = 1 + (part.steps?.length || 0);
    if ((rb && rb.partId === part.id) || (rbMode && rbModePart === part.id)) editor.followed = true;
    const n = (rb && rb.partId === part.id) ? Math.min(rb.index, total) : (editor.followed ? total : editor.n);
    if (n === editor.n && !editor.stale) return;
    const b = editorBodyHtml(part, n);
    editor.n = n;
    editor.stepId = b.st ? b.st.id : null;
    editor.stale = false;
    pop.innerHTML = b.html;
    wireEditorButtons(pop, b.fields);
    dockEditor(pop);
  }

  function openEditor(part, n, anchorEl) {
    const step = n > 1 ? (part.steps || [])[n - 2] : null;
    if ((n === 1 && (part.base?.kind === 'polypipe' || part.base?.kind === 'poly_pipe' || isPolyPipePart(part))) || step?.kind === 'polypipe' || step?.kind === 'poly_pipe') {
      if (window.ChipCADPolyPipe?.openEdit) { window.ChipCADPolyPipe.openEdit(part.id, step?.id || null); return; }
    }
    closeEditor();
    editor = { partId: part.id, stepId: null, n };
    const b = editorBodyHtml(part, n);
    editor.stepId = b.st ? b.st.id : null;
    const pop = document.createElement('div');
    pop.id = 'hist-edit-pop';
    pop.className = 'float-hud hist-edit-pop';
    pop.tabIndex = -1;
    pop.innerHTML = b.html;
    document.body.appendChild(pop);
    dockEditor(pop);
    // NEVER auto-focus an input: keep focus off the fields so the wheel scrubs history, not a dimension.
    try { pop.focus({ preventScroll: true }); } catch { pop.focus(); }
    wireEditorButtons(pop, b.fields);
    pop.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (pop.querySelector('.hist-edit-inp')) applyEditor(fieldsFor(getPart(editor.partId) || part, editor.n)); else closeEditor(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeEditor(); }
    });
  }

  window.addEventListener('resize', () => { const pop = document.getElementById('hist-edit-pop'); if (pop) dockEditor(pop); });

  async function applyEditor(fields) {
    if (!editor) return;
    const part = getPart(editor.partId);
    if (!part) { closeEditor(); return; }
    const pop = document.getElementById('hist-edit-pop');
    const vals = {};
    for (const f of fields) {
      const inp = pop.querySelector('.hist-edit-inp[data-key="' + f.key + '"]');
      let v;
      if (f.kind === 'len') {
        const mm = C().parseLenMm(inp?.value);
        if (!Number.isFinite(mm)) {
          window.ChipCADExpr?.showExprHint?.(inp, 'Invalid expression');
          C().showToast('Enter a valid expression for ' + f.label, true);
          return;
        }
        vals[f.key] = mm;
        continue;
      }
      v = window.ChipCADExpr?.evalNumberOrNaN ? window.ChipCADExpr.evalNumberOrNaN(inp?.value) : parseFloat(inp?.value);
      if (!Number.isFinite(v)) {
        window.ChipCADExpr?.showExprHint?.(inp, 'Invalid expression');
        C().showToast('Enter a valid expression for ' + f.label, true);
        return;
      }
      vals[f.key] = v;
    }
    const via = fields[0].via;
    const ed = editor;
    closeEditor();
    try {
      if (via === 'base') {
        const b = part.base;
        let base;
        if (b.kind === 'box') base = { kind: 'box', width: vals.width ?? b.width, depth: vals.depth ?? b.depth, height: vals.height ?? b.height, origin: [...b.origin] };
        else if (b.kind === 'cylinder') base = { kind: 'cylinder', diameter: vals.diameter ?? b.diameter, height: vals.height ?? b.height, origin: [...b.origin] };
        else base = { ...b, ...vals };
        const res = await fetch('/api/parts/' + part.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base }) });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || ('Error ' + res.status));
        applyServerState(data);
      } else if (via === 'step') {
        const res = await fetch('/api/parts/' + part.id + '/steps/' + ed.stepId, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(vals) });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || ('Error ' + res.status));
        applyServerState(data);
      } else if (via === 'project' || via === 'project_base') {
        const proj = await (await fetch('/api/project/save', { cache: 'no-store' })).json();
        const pp = (proj.parts || []).find(p => p.id === part.id);
        if (via === 'project_base') {
          if (!pp || !pp.base) throw new Error('Part not found');
          Object.assign(pp.base, vals);
        } else {
          const stp = pp && (pp.steps || []).find(s => s.id === ed.stepId);
          if (!stp) throw new Error('Step not found');
          Object.assign(stp, vals);
        }
        const res = await fetch('/api/project/load', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(proj) });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || ('Error ' + res.status));
        applyServerState(data);
      }
    } catch (err) {
      C().showToast('Could not update step: ' + err.message, true);
    }
  }

  function applyServerState(data) {
    const st = data && data.state ? data.state : data;
    if (st && st.parts && (window.ChipCADHistory._applyState || (window.ChipCAD && window.ChipCAD.applyState))) (window.ChipCADHistory._applyState || (window.ChipCAD && window.ChipCAD.applyState))(st);
    else {
      // Fall back to reloading state.
      fetch('/api/state').then(r => r.json()).then(s => { if ((window.ChipCADHistory._applyState || (window.ChipCAD && window.ChipCAD.applyState))) (window.ChipCADHistory._applyState || (window.ChipCAD && window.ChipCAD.applyState))(s); });
    }
  }

  // ---------------- CC-134: History right-click context menu & delete confirmation ----------------
  let histCtxEl = null;
  let histCtxRow = null;
  let delModalEl = null;
  let delModalBusy = false;

  const EDITABLE_STEP_KINDS = new Set([
    'push_pull', 'sketch_extrude', 'cut_hole', 'cut_pocket', 'cut_rect',
    'fillet', 'chamfer', 'shell', 'hole_wizard', 'draft',
    'transform', 'scale', 'mirror', 'thread', 'rib_emboss', 'direct_face_edit', 'polypipe',
    'boolean', 'woodwork', 'split', 'artwork', 'joinery', 'poly_pipe',
  ]);

  function isPolyPipePart(part) {
    if (!part) return false;
    if (window.ChipCADPolyPipe?.isPolyPipePart?.(part)) return true;
    if (window.ChipCADPolyPipe?.canEditPart?.(part)) return true;
    const meta = state()?.scene_meta;
    if (meta && ((meta.polypipe && meta.polypipe[part.id]) || (meta.polypipes && meta.polypipes[part.id]))) return true;
    const src = String(part.base?.source_name || part.name || '');
    return /^polypipe/i.test(src);
  }

  function editabilityFor(part, n) {
    if (!part) return { editable: false, reason: 'Part not found' };
    if (n === 1) {
      const k = part.base?.kind;
      if (k === 'box' || k === 'cylinder' || k === 'sketch_extrude' || k === 'polypipe' || k === 'text3d') return { editable: true, reason: '' };
      if (isPolyPipePart(part)) return { editable: true, reason: '' };
      if (fieldsFor(part, 1).length > 0) return { editable: true, reason: '' };
      return { editable: false, reason: 'This imported solid has no editable parameters' };
    }
    const st = (part.steps || [])[n - 2];
    if (!st) return { editable: false, reason: 'Step not found' };
    if (EDITABLE_STEP_KINDS.has(st.kind) || fieldsFor(part, n).length > 0) return { editable: true, reason: '' };
    return { editable: false, reason: 'This step has no editable parameters' };
  }

  function closeHistContextMenu() {
    if (histCtxEl) { histCtxEl.remove(); histCtxEl = null; }
    if (histCtxRow) { histCtxRow.classList.remove('hist-ctx-active'); histCtxRow = null; }
  }

  function triggerEditForRow(part, n) {
    if (!part) return;
    if (isRollbackMode(part)) exitRollback();
    const row = document.querySelector('#hist-section .hist-row[data-hist-n="' + n + '"]');
    const step = n > 1 ? (part.steps || [])[n - 2] : null;
    if ((n === 1 && (part.base?.kind === 'polypipe' || part.base?.kind === 'poly_pipe' || isPolyPipePart(part))) || step?.kind === 'polypipe' || step?.kind === 'poly_pipe') {
      if (window.ChipCADPolyPipe?.openEdit) { window.ChipCADPolyPipe.openEdit(part.id, step?.id || null); return; }
      if (row) {
        row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
        return;
      }
    }
    openEditor(part, n, row || null);
  }

  function openHistContextMenu(x, y, part, n, rowEl) {
    closeHistContextMenu();
    // Dismiss any other open context menu in the app.
    document.querySelectorAll('.ctx-menu').forEach(el => el.remove());
    if (!part) return;

    const st = n > 1 ? (part.steps || [])[n - 2] : null;
    if (n > 1 && !st) return;

    if (rowEl) {
      rowEl.classList.add('hist-ctx-active');
      histCtxRow = rowEl;
    }

    const menu = document.createElement('div');
    menu.id = 'hist-ctx-menu';
    menu.className = 'ctx-menu hist-ctx-menu';
    menu.setAttribute('role', 'menu');
    menu.dataset.partId = part.id;
    menu.dataset.histN = String(n);

    const ed = editabilityFor(part, n);
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'hist-ctx-edit';
    editBtn.setAttribute('role', 'menuitem');
    editBtn.innerHTML = '<span class="hist-ctx-ico" aria-hidden="true">&#9998;</span><span>Edit</span>';
    if (!ed.editable) {
      editBtn.disabled = true;
      editBtn.title = ed.reason;
    } else {
      editBtn.title = 'Edit step ' + n;
      editBtn.onclick = (e) => {
        e.stopPropagation();
        closeHistContextMenu();
        triggerEditForRow(getPart(part.id) || part, n);
      };
    }
    menu.appendChild(editBtn);

    const sketchBtn = document.createElement('button');
    sketchBtn.type = 'button';
    sketchBtn.className = 'hist-ctx-edit-sketch';
    sketchBtn.setAttribute('role', 'menuitem');
    sketchBtn.innerHTML = '<span>Edit Sketch</span>';
    sketchBtn.onclick = (e) => {
      e.stopPropagation();
      closeHistContextMenu();
      const step = n > 1 ? (part.steps || [])[n - 2] : null;
      if (window.ChipCAD && window.ChipCAD.beginSketchFeatureEdit) {
        window.ChipCAD.beginSketchFeatureEdit(part.id, step && step.kind === 'sketch_extrude' ? step.id : null);
      }
    };
    menu.appendChild(sketchBtn);

    const sep = document.createElement('div');
    sep.className = 'hist-ctx-sep';
    sep.setAttribute('role', 'separator');
    menu.appendChild(sep);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'hist-ctx-delete danger';
    delBtn.setAttribute('role', 'menuitem');
    delBtn.innerHTML = '<span class="hist-ctx-ico" aria-hidden="true">&#128465;</span><span>Delete…</span>';
    delBtn.title = n === 1 ? 'Delete base step and part' : 'Delete step ' + n;
    delBtn.onclick = (e) => {
      e.stopPropagation();
      closeHistContextMenu();
      openDeleteConfirm(getPart(part.id) || part, n);
    };
    menu.appendChild(delBtn);

    document.body.appendChild(menu);
    const w = menu.offsetWidth || 156;
    const h = menu.offsetHeight || 76;
    menu.style.left = Math.max(6, Math.min(x, window.innerWidth - w - 6)) + 'px';
    menu.style.top = Math.max(6, Math.min(y, window.innerHeight - h - 6)) + 'px';
    histCtxEl = menu;
  }

  // Close History context menu on outside click, scroll, or resize.
  window.addEventListener('pointerdown', (e) => {
    if (histCtxEl && !(e.target && e.target.closest && e.target.closest('#hist-ctx-menu'))) {
      closeHistContextMenu();
    }
  }, true);
  window.addEventListener('scroll', closeHistContextMenu, true);
  window.addEventListener('resize', closeHistContextMenu);

  function closeDeleteConfirm() {
    if (delModalEl) { delModalEl.remove(); delModalEl = null; }
    delModalBusy = false;
  }

  function openDeleteConfirm(part, n) {
    closeHistContextMenu();
    closeDeleteConfirm();
    if (!part) return;
    const steps = part.steps || [];
    const isBase = n === 1;
    const st = isBase ? null : steps[n - 2];
    if (!isBase && !st) return;

    const label = isBase ? baseLabel(part) : stepLabel(st);
    const downstream = isBase
      ? steps.map((s, i) => ({ n: i + 2, id: s.id, label: stepLabel(s) }))
      : steps.slice(n - 1).map((s, i) => ({ n: n + 1 + i, id: s.id, label: stepLabel(s) }));

    const back = document.createElement('div');
    back.id = 'hist-del-backdrop';
    back.className = 'cc112-del-backdrop hist-del-backdrop';
    back.setAttribute('role', 'presentation');

    const titleText = isBase
      ? 'Delete Step 1 (Base): ' + label + '?'
      : 'Delete Step ' + n + ': ' + label + '?';

    let initMsg = '';
    if (isBase) {
      initMsg = 'Deleting the base step removes the entire part "' + part.name + '"'
        + (downstream.length ? ' and its ' + downstream.length + ' downstream ' + (downstream.length === 1 ? 'step' : 'steps') : '')
        + '. You can undo with Ctrl+Z.';
    } else if (downstream.length === 0) {
      initMsg = 'This is the last step in "' + part.name + '" and has no downstream steps. You can undo with Ctrl+Z.';
    } else {
      initMsg = 'Deleting this step will replay the ' + downstream.length + ' downstream ' + (downstream.length === 1 ? 'step' : 'steps') + ' below it. Checking downstream impact…';
    }

    const listHtml = downstream.length
      ? '<ul id="hist-del-list" class="cc112-del-list hist-del-list">'
        + downstream.map(d =>
            '<li data-ds-id="' + esc(d.id) + '">'
            + '<span class="hist-del-item-label">Step ' + d.n + ': ' + esc(d.label) + '</span>'
            + '<span class="hist-del-badge ' + (isBase ? 'drop' : 'checking') + '">' + (isBase ? 'Will be removed' : 'Checking…') + '</span>'
            + '</li>'
          ).join('')
        + '</ul>'
      : '';

    back.innerHTML =
      '<div class="cc112-del-card hist-del-card" role="alertdialog" aria-modal="true" aria-labelledby="hist-del-title" aria-describedby="hist-del-msg">'
      + '<div class="cc112-del-head">'
      + '<span class="cc112-del-icon" aria-hidden="true">&#9888;</span>'
      + '<div id="hist-del-title" class="cc112-del-title">' + esc(titleText) + '</div>'
      + '<button type="button" id="hist-del-x" class="cc112-del-x" title="Cancel (Esc)" aria-label="Cancel">&times;</button>'
      + '</div>'
      + '<div id="hist-del-msg" class="cc112-del-msg">' + esc(initMsg) + '</div>'
      + listHtml
      + '<div class="cc112-del-foot">'
      + '<span class="cc112-del-hint"><kbd>Enter</kbd> delete &middot; <kbd>Esc</kbd> cancel &middot; <kbd>Ctrl+Z</kbd> undo</span>'
      + '<button type="button" id="hist-del-cancel" class="cc112-del-btn">Cancel</button>'
      + '<button type="button" id="hist-del-confirm" class="cc112-del-btn cc112-del-danger">Delete</button>'
      + '</div>'
      + '</div>';

    document.body.appendChild(back);
    delModalEl = back;
    delModalBusy = false;

    const confirmBtn = back.querySelector('#hist-del-confirm');
    const cancelBtn = back.querySelector('#hist-del-cancel');
    const xBtn = back.querySelector('#hist-del-x');

    cancelBtn.onclick = closeDeleteConfirm;
    xBtn.onclick = closeDeleteConfirm;
    back.addEventListener('pointerdown', (e) => { if (e.target === back && !delModalBusy) closeDeleteConfirm(); });

    const doDelete = async () => {
      if (delModalBusy) return;
      delModalBusy = true;
      confirmBtn.disabled = true;
      confirmBtn.textContent = 'Deleting…';
      try {
        closeEditor();
        if (rbMode || rb) exitRollback();
        if (isBase) {
          const res = await fetch('/api/parts/' + encodeURIComponent(part.id), { method: 'DELETE' });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || ('Error ' + res.status));
          closeDeleteConfirm();
          applyServerState(data);
          C().showToast('Deleted "' + part.name + '" — Ctrl+Z to undo');
        } else {
          const res = await fetch('/api/parts/' + encodeURIComponent(part.id) + '/steps/' + encodeURIComponent(st.id) + '?drop_failing=1', { method: 'DELETE' });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || ('Error ' + res.status));
          closeDeleteConfirm();
          applyServerState(data);
          const dropped = Array.isArray(data.dropped_steps) ? data.dropped_steps : [];
          if (dropped.length > 0) {
            const names = dropped.map(d => {
              const found = downstream.find(x => x.id === d.id);
              return found ? ('Step ' + found.n + ' (' + found.label + ')') : ('Step ' + d.index);
            }).join(', ');
            C().showToast('Deleted Step ' + n + ' · ' + dropped.length + ' dependent ' + (dropped.length === 1 ? 'step' : 'steps') + ' removed: ' + names + ' — Ctrl+Z to undo', true);
          } else {
            C().showToast('Deleted Step ' + n + ': ' + label + ' — Ctrl+Z to undo');
          }
        }
      } catch (err) {
        delModalBusy = false;
        if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = 'Delete'; }
        C().showToast('Could not delete step: ' + err.message, true);
      }
    };

    confirmBtn.onclick = doDelete;
    back.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); doDelete(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!delModalBusy) closeDeleteConfirm(); }
    });
    try { confirmBtn.focus({ preventScroll: true }); } catch { confirmBtn.focus(); }

    // Non-destructive live preview of downstream replay for feature steps with downstream items.
    if (!isBase && downstream.length > 0) {
      fetch('/api/parts/' + encodeURIComponent(part.id) + '/steps/' + encodeURIComponent(st.id) + '/delete_preview', { cache: 'no-store' })
        .then(r => r.json().then(d => ({ ok: r.ok, d })))
        .then(({ ok, d }) => {
          if (delModalEl !== back) return;
          const msgEl = back.querySelector('#hist-del-msg');
          if (!ok) {
            if (msgEl) msgEl.textContent = 'Deleting this step will replay the ' + downstream.length + ' downstream ' + (downstream.length === 1 ? 'step' : 'steps') + ' below it. Any step that cannot replay will be removed cleanly (Ctrl+Z to undo).';
            back.querySelectorAll('.hist-del-badge').forEach(b => { b.className = 'hist-del-badge'; b.textContent = 'Downstream'; });
            return;
          }
          const failMap = new Map((d.failing_downstream || []).map(f => [f.id, f.error]));
          back.querySelectorAll('#hist-del-list li').forEach(li => {
            const id = li.dataset.dsId;
            const badge = li.querySelector('.hist-del-badge');
            if (!badge) return;
            if (failMap.has(id)) {
              badge.className = 'hist-del-badge drop';
              badge.textContent = 'Will be removed';
              badge.title = failMap.get(id) || 'Cannot replay without this step';
            } else {
              badge.className = 'hist-del-badge ok';
              badge.textContent = 'Will replay';
              badge.title = 'Replays cleanly after deletion';
            }
          });
          if (msgEl) {
            const fc = failMap.size;
            if (fc > 0) {
              msgEl.textContent = 'Warning: ' + fc + ' downstream ' + (fc === 1 ? 'step depends' : 'steps depend') + ' on this feature and will also be removed in the same undoable action. You can restore everything with Ctrl+Z.';
            } else {
              msgEl.textContent = 'All ' + downstream.length + ' downstream ' + (downstream.length === 1 ? 'step' : 'steps') + ' will replay cleanly after deletion. You can undo with Ctrl+Z.';
            }
          }
        })
        .catch(() => {
          if (delModalEl !== back) return;
          back.querySelectorAll('.hist-del-badge').forEach(b => { b.className = 'hist-del-badge'; b.textContent = 'Downstream'; });
        });
    }
  }

  function typingInField(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!el.isContentEditable;
  }

  function pointerOverHistoryWheel() {
    const w = document.getElementById('cc170-hist-wheel');
    if (!w || w.hidden) return false;
    try { return w.matches(':hover'); } catch (_) { return false; }
  }

  function stepHistoryLogical(dir) {
    // dir: -1 = earlier step, +1 = later step. Independent of Part Steps display order.
    if (window.ChipCADHistoryWheel?.isOn?.() && typeof window.ChipCADHistoryWheel.step === 'function') {
      window.ChipCADHistoryWheel.step(dir);
      return;
    }
    const p = selPart();
    if (!p || !p.history_enabled) return;
    const total = 1 + (p.steps?.length || 0);
    if (total <= 1) return;
    const cur = (rb && rb.partId === p.id) ? rb.index : total;
    const n = Math.max(1, Math.min(total, cur + dir));
    if (n === cur) return;
    if (!rbMode) enterRollback(p, true);
    setIndex(p, n);
  }

  function setStepsOrder(next) {
    stepsOrder = next === 'desc' ? 'desc' : 'asc';
    try { localStorage.setItem(STEPS_ORDER_KEY, stepsOrder); } catch (_) {}
    try { C().renderInspector(); } catch (_) {}
  }

  // ---------------- Global keys ----------------
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (delModalEl) { if (!delModalBusy) closeDeleteConfirm(); e.stopPropagation(); return; }
    if (histCtxEl) { closeHistContextMenu(); e.stopPropagation(); return; }
    if (editor) { closeEditor(); e.stopPropagation(); return; }
    if (rbMode || rb) { exitRollback(); }
  }, true);

  // ArrowUp / ArrowDown step history when the pointer is not over the History Wheel.
  // Capture phase so this wins over idle inference locking, but yields to focused fields and active tools.
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (typingInField(e.target) || typingInField(document.activeElement)) return;
    if (pointerOverHistoryWheel()) return;
    if (delModalEl || histCtxEl) return;
    if (editorEngaged()) return;
    try { if (C().arrowsOwnedByTool?.()) return; } catch (_) {}
    const p = selPart();
    if (!p || !p.history_enabled) return;
    const total = 1 + (p.steps?.length || 0);
    if (total <= 1) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    stepHistoryLogical(e.key === 'ArrowUp' ? -1 : 1);
  }, true);

  function onSelectionMaybeChanged() {
    const sel = C().getSelectedPartId();
    closeHistContextMenu();
    if (rb && sel !== rb.partId) { rbMode = false; rbModePart = null; clearRollback(true); return; }
    if (rbMode && sel !== rbModePart) { rbMode = false; rbModePart = null; setTimeout(() => C().renderInspector(), 0); }
    if (editor && sel !== editor.partId) closeEditor();
  }

  window.ChipCADHistory = {
    renderSteps, wire, previewMeshFor, clearRollback, isActiveFor, onSelectionMaybeChanged,
    isRollbackMode: () => rbMode,
    isShowFinal: () => showFinal,
    exitRollback,
    // CC-108: open the existing Edit Step pop-up for history row n (1 = base) of the selected part.
    openEditor: (n) => { const p = selPart(); if (p) openEditor(p, n); return !!p; },
    // CC-109: which part/row the Edit Step pop-up is showing (history-params.js extends the pop-up).
    getEditor: () => editor ? { partId: editor.partId, n: editor.n, stepId: editor.stepId } : null,
    _cc109: true,
    closeEditor: () => closeEditor(),
    // CC-134: right-click context menu & delete confirmation
    openContextMenu: (x, y, n) => { const p = selPart(); const r = document.querySelector('#hist-section .hist-row[data-hist-n="' + n + '"]'); if (p) openHistContextMenu(x, y, p, n, r); return !!p; },
    closeContextMenu: () => closeHistContextMenu(),
    openDeleteConfirm: (n) => { const p = selPart(); if (p) openDeleteConfirm(p, n); return !!p; },
    closeDeleteConfirm: () => closeDeleteConfirm(),
    stepLabel: (st) => stepLabel(st),
    baseLabel: (part) => baseLabel(part),
    getRollback: () => rb ? { partId: rb.partId, index: rb.index, total: rb.total, hasPreview: !!rb.preview } : null,
    getStepsOrder: () => stepsOrder,
    setStepsOrder,
    setIndex: (idx) => {
      const p = selPart();
      return p ? setIndex(p, idx) : null;
    },
  };
})();
