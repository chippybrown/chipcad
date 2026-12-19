// ChipCAD Part History rollback (mouse-wheel scrubbing through a part's construction steps).
// Non-destructive: the 3D view shows a server-evaluated prefix of the part's steps via
// GET /api/parts/:id/history_preview?upto=N; the project itself is never modified.
(function () {
  const C = () => window.ChipCAD;
  // rb = { partId, index, total, preview, stepsSig }
  // index = number of history rows shown (1 = base only ... total = base + all steps)
  let rb = null;
  let reqSeq = 0;
  let wheelAccum = 0;
  let wheelLastT = 0;

  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (mm) => { try { return C().fmtLen(mm); } catch { return String(mm); } };
  const units = () => { try { return C().getUnits(); } catch { return 'mm'; } };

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
    return 'Base Solid' + (part.base?.source_name ? ' (' + part.base.source_name + ')' : '');
  }

  function stepLabel(st) {
    const u = units();
    switch (st.kind) {
      case 'push_pull': return 'Push/Pull (' + normalLabel(st.normal) + ') ' + fmt(st.distance);
      case 'sketch_extrude': {
        const lbl = st.is_cut ? (st.through ? 'Sketch Cut (Thru)' : 'Sketch Cut') : 'Sketch Join';
        return lbl + (st.shape?.kind ? ' (' + st.shape.kind + ')' : '');
      }
      case 'transform':
        return Math.abs(st.rotate_angle_deg || 0) > 0.01
          ? 'Rotate ' + (st.rotate_angle_deg || 0).toFixed(1) + '°'
          : 'Move [' + fmt(st.dx) + ', ' + fmt(st.dy) + ', ' + fmt(st.dz) + ']';
      case 'cut_hole': return 'Round Hole ⌀' + fmt(st.diameter);
      case 'cut_pocket': return 'Rect Pocket (' + normalLabel(st.normal) + ')';
      case 'fillet': return 'Fillet R' + fmt(st.radius);
      case 'chamfer': return 'Chamfer ' + fmt(st.distance);
      case 'shell': return 'Shell ' + fmt(st.thickness);
      case 'hole_wizard': return ('Hole ' + (st.hole_type ? '(' + st.hole_type + ') ' : '') + (st.diameter != null ? '⌀' + fmt(st.diameter) : '')).trim();
      case 'draft': return ('Draft ' + (st.angle_deg != null ? st.angle_deg.toFixed(1) + '°' : '')).trim();
      case 'direct_face_edit': return 'Face Edit';
      case 'mirror': return 'Mirror';
      case 'thread': return 'Thread';
      case 'rib_emboss': return 'Rib / Emboss';
      case 'scale': return 'Scale';
      default: return String(st.kind || 'Step').replace(/_/g, ' ');
    }
  }

  function stepsSig(part) {
    return JSON.stringify([part.base, (part.steps || []).map(s => s.id), part.history_enabled]);
  }

  function isActiveFor(part) {
    return !!(rb && part && rb.partId === part.id && rb.index < rb.total);
  }

  function previewMeshFor(partId) {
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

  function renderSteps(part, existingCards) {
    if (!part.history_enabled) {
      return '<div style="font-size:11.5px;color:#64748b">Direct solid mode (history off). Turn History ON to record new steps.</div>';
    }
    const steps = part.steps || [];
    const total = 1 + steps.length;
    if (rb && (rb.partId !== part.id || rb.stepsSig !== stepsSig(part) || rb.total !== total)) {
      rb = null; reqSeq++; setTimeout(() => C().rebuildScene(), 0);
    }
    const active = isActiveFor(part);
    const cur = active ? rb.index : total;

    const rows = [];
    const rowHtml = (n, label, stepId, inner) => {
      const rolled = n > cur;
      const isCur = n === cur;
      return '<div class="hist-row' + (rolled ? ' hist-rolled' : '') + (isCur ? ' hist-current' : '') + '" data-hist-n="' + n + '" ' + (stepId ? 'data-step-id="' + esc(stepId) + '"' : '') + ' title="Click to show the part at step ' + n + '">'
        + '<div class="hist-row-head"><span class="hist-num">' + n + '</span><span class="hist-label">' + esc(label) + '</span>' + (rolled ? '<span class="hist-rolled-tag">rolled back</span>' : '') + '</div>'
        + (inner || '')
        + '</div>';
    };
    const divider = () => '<div class="hist-divider' + (active ? ' active' : '') + '" title="Rollback bar"><span></span><em>' + (active ? '▲ later steps rolled back' : 'end of history') + '</em><span></span></div>';

    rows.push(rowHtml(1, baseLabel(part), null, ''));
    if (cur === 1) rows.push(divider());
    const cards = existingCards || [];
    steps.forEach((st, i) => {
      const n = i + 2;
      rows.push(rowHtml(n, stepLabel(st), st.id, cards[i] || ''));
      if (cur === n) rows.push(divider());
    });
    if (steps.length === 0) rows.push('<div style="font-size:11.5px;color:#64748b;margin-top:4px">No extra feature steps yet.</div>');

    const badge = active
      ? '<span class="hist-badge rolled" id="hist-badge">Showing Step ' + cur + ' of ' + total + ' — Rollback active</span>'
      : '<span class="hist-badge" id="hist-badge">Step ' + total + ' / ' + total + '</span>';
    return ''
      + '<div class="hist-toolbar">'
      + badge
      + '<span class="hist-nav">'
      + '<button type="button" class="hist-nav-btn" id="hist-prev" title="Step back in history" ' + (cur <= 1 ? 'disabled' : '') + '>◀</button>'
      + '<button type="button" class="hist-nav-btn" id="hist-next" title="Step forward in history" ' + (cur >= total ? 'disabled' : '') + '>▶</button>'
      + '<button type="button" class="hist-latest" id="hist-latest" title="Return to the latest step (all steps kept)" ' + (active ? '' : 'disabled') + '>Latest</button>'
      + '</span>'
      + '</div>'
      + '<div class="hist-list" id="hist-list" title="Hover here and roll the mouse wheel: up = earlier steps, down = later steps">'
      + rows.join('')
      + '</div>'
      + '<div class="hist-hint">Hover + roll wheel to scrub history · click a step to jump · Esc = Latest</div>';
  }

  function wire(part) {
    const sec = document.getElementById('hist-section');
    if (!sec || !part || !part.history_enabled) return;
    const total = 1 + (part.steps?.length || 0);
    const curIdx = () => (rb && rb.partId === part.id ? rb.index : total);
    const live = () => C().getState()?.parts.find(x => x.id === part.id) || part;

    // Window-level capture listener registered at load (before app.js) so hovering Part Steps
    // owns the wheel even when a dimension input is focused (site-wide input wheel scrubbing).
    if (!window.__chipcadHistWheel) {
      window.__chipcadHistWheel = true;
      window.addEventListener('wheel', (e) => {
        const secNow = document.getElementById('hist-section');
        if (!secNow || !e.target || !secNow.contains(e.target) || !secNow.__histWheel) return;
        secNow.__histWheel(e);
      }, { passive: false, capture: true });
    }
    sec.__histWheel = (e) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (total <= 1) return;
      const now = performance.now();
      if (now - wheelLastT > 400) wheelAccum = 0;
      wheelLastT = now;
      if (wheelAccum !== 0 && Math.sign(wheelAccum) !== Math.sign(e.deltaY)) wheelAccum = 0;
      wheelAccum += e.deltaY * (e.deltaMode === 1 ? 33 : 1);
      const THRESH = 40;
      if (Math.abs(wheelAccum) < THRESH) return;
      const dir = wheelAccum < 0 ? -1 : 1; // wheel up (negative deltaY) = backward
      wheelAccum = 0;
      setIndex(live(), curIdx() + dir);
    };

    sec.querySelectorAll('.hist-row').forEach(row => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('input, button, select, label')) return;
        const n = parseInt(row.dataset.histN, 10);
        setIndex(live(), n);
      });
    });
    const prev = document.getElementById('hist-prev');
    const next = document.getElementById('hist-next');
    const latest = document.getElementById('hist-latest');
    if (prev) prev.onclick = () => setIndex(live(), curIdx() - 1);
    if (next) next.onclick = () => setIndex(live(), curIdx() + 1);
    if (latest) latest.onclick = () => clearRollback(true);
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && rb) clearRollback(true);
  }, true);

  function onSelectionMaybeChanged() {
    if (rb && C().getSelectedPartId() !== rb.partId) clearRollback(true);
  }

  window.ChipCADHistory = {
    renderSteps, wire, previewMeshFor, clearRollback, isActiveFor, onSelectionMaybeChanged,
    getRollback: () => rb ? { partId: rb.partId, index: rb.index, total: rb.total, hasPreview: !!rb.preview } : null,
    setIndex: (idx) => {
      const p = C().getState()?.parts.find(x => x.id === C().getSelectedPartId());
      return p ? setIndex(p, idx) : null;
    },
  };
})();
