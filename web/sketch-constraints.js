// Sketch geometric constraints for ChipCAD.
// Driving dimensions stay separate. This module records H/V/parallel/
// perpendicular/coincident constraints, draws clickable glyphs, and reports
// a simple fully-constrained status.

const GLYPH = {
  horizontal: 'H',
  vertical: 'V',
  parallel: '//',
  perpendicular: '⊥',
  coincident: '●',
};

function asPoint(p) {
  if (!p) return null;
  if (Array.isArray(p)) return { x: p[0], y: p[1], z: p[2] };
  return { x: p.x, y: p.y, z: p.z };
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function sub(a, b) {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function len(v) {
  return Math.hypot(v.x, v.y, v.z);
}

function norm(v) {
  const l = len(v) || 1;
  return { x: v.x / l, y: v.y / l, z: v.z / l };
}

function dot(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function rectCorners(sk) {
  const o = asPoint(sk.planeOrigin);
  const u = asPoint(sk.uAxis);
  const v = asPoint(sk.vAxis);
  const corner = (uu, vv) => ({
    x: o.x + u.x * uu + v.x * vv,
    y: o.y + u.y * uu + v.y * vv,
    z: o.z + u.z * uu + v.z * vv,
  });
  return [
    corner(sk.uMin, sk.vMin),
    corner(sk.uMax, sk.vMin),
    corner(sk.uMax, sk.vMax),
    corner(sk.uMin, sk.vMax),
  ];
}

function sketchEdges(sk) {
  if (!sk) return [];
  if (sk.kind === 'rect') {
    const c = rectCorners(sk);
    return c.map((a, i) => ({ a, b: c[(i + 1) % 4], index: i }));
  }
  const pts = (sk.worldPoints || []).map(asPoint).filter(Boolean);
  const edges = [];
  for (let i = 0; i < pts.length - 1; i++) edges.push({ a: pts[i], b: pts[i + 1], index: i });
  if (sk.closed && pts.length > 2) edges.push({ a: pts[pts.length - 1], b: pts[0], index: pts.length - 1 });
  return edges;
}

function axisKind(dir) {
  const d = norm(dir);
  const ax = Math.abs(d.x), ay = Math.abs(d.y), az = Math.abs(d.z);
  if (az < 0.04 && ay < 0.04 && ax > 0.96) return 'horizontal';
  if (az < 0.04 && ax < 0.04 && ay > 0.96) return 'vertical';
  if (ay < 0.04 && ax < 0.04 && az > 0.96) return 'vertical';
  if (ax < 0.04 && ay > 0.96) return 'horizontal';
  return null;
}

function nearlyParallel(a, b) {
  return Math.abs(dot(norm(a), norm(b))) > 0.996;
}

function nearlyPerp(a, b) {
  return Math.abs(dot(norm(a), norm(b))) < 0.04;
}

export function inferSketchConstraints(sk, others, existing) {
  const added = [];
  const edges = sketchEdges(sk);
  const have = existing || [];
  const already = (type, sketchId, edge) => have.some((c) => c.type === type && c.sketchId === sketchId && c.edge === edge)
    || added.some((c) => c.type === type && c.sketchId === sketchId && c.edge === edge);

  for (const edge of edges) {
    const dir = sub(edge.b, edge.a);
    const kind = axisKind(dir);
    if (kind && !already(kind, sk.id, edge.index)) {
      added.push({
        id: 'con_' + Math.random().toString(36).slice(2, 9),
        type: kind,
        sketchId: sk.id,
        edge: edge.index,
        anchor: { x: (edge.a.x + edge.b.x) / 2, y: (edge.a.y + edge.b.y) / 2, z: (edge.a.z + edge.b.z) / 2 },
      });
    }
  }

  for (const other of others || []) {
    if (!other || other.id === sk.id) continue;
    const otherEdges = sketchEdges(other);
    for (const edge of edges) {
      const dir = sub(edge.b, edge.a);
      for (const oe of otherEdges) {
        const odir = sub(oe.b, oe.a);
        const near = Math.min(dist(edge.a, oe.a), dist(edge.a, oe.b), dist(edge.b, oe.a), dist(edge.b, oe.b)) < 8;
        if (!near) continue;
        if (nearlyParallel(dir, odir) && !axisKind(dir) && !already('parallel', sk.id, edge.index)) {
          added.push({
            id: 'con_' + Math.random().toString(36).slice(2, 9),
            type: 'parallel',
            sketchId: sk.id,
            edge: edge.index,
            otherSketchId: other.id,
            otherEdge: oe.index,
            anchor: { x: (edge.a.x + edge.b.x) / 2, y: (edge.a.y + edge.b.y) / 2, z: (edge.a.z + edge.b.z) / 2 },
          });
        } else if (nearlyPerp(dir, odir) && !axisKind(dir) && !already('perpendicular', sk.id, edge.index)) {
          added.push({
            id: 'con_' + Math.random().toString(36).slice(2, 9),
            type: 'perpendicular',
            sketchId: sk.id,
            edge: edge.index,
            otherSketchId: other.id,
            otherEdge: oe.index,
            anchor: { x: (edge.a.x + edge.b.x) / 2, y: (edge.a.y + edge.b.y) / 2, z: (edge.a.z + edge.b.z) / 2 },
          });
        }
      }
    }
    const corners = sk.kind === 'rect' ? rectCorners(sk) : (sk.worldPoints || []).map(asPoint);
    const otherCorners = other.kind === 'rect' ? rectCorners(other) : (other.worldPoints || []).map(asPoint);
    for (const p of corners) {
      for (const q of otherCorners) {
        if (p && q && dist(p, q) < 0.8) {
          const dup = have.concat(added).some((c) => c.type === 'coincident' && c.sketchId === sk.id && c.otherSketchId === other.id && dist(c.anchor, p) < 0.8);
          if (!dup) {
            added.push({
              id: 'con_' + Math.random().toString(36).slice(2, 9),
              type: 'coincident',
              sketchId: sk.id,
              otherSketchId: other.id,
              anchor: { x: p.x, y: p.y, z: p.z },
            });
          }
        }
      }
    }
  }
  return added;
}

export function constraintStatus(sketches, constraints, drivingDimCount) {
  const list = sketches || [];
  if (!list.length) return { label: 'No sketch', fully: false, dof: 0 };
  let dof = 0;
  for (const sk of list) {
    if (sk.kind === 'rect') dof += 4;
    else dof += Math.max(2, ((sk.worldPoints || []).length) * 2);
  }
  for (const c of constraints || []) {
    if (c.type === 'coincident') dof -= 2;
    else dof -= 1;
  }
  dof -= drivingDimCount || 0;
  const fully = dof <= 0;
  return {
    label: fully ? 'Fully constrained' : 'Under constrained',
    fully,
    dof: Math.max(0, dof),
  };
}

export function renderConstraintGlyphs(opts) {
  const host = opts.host;
  if (!host) return;
  let layer = host.querySelector('#constraint-glyph-layer');
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'constraint-glyph-layer';
    host.appendChild(layer);
  }
  layer.innerHTML = '';
  layer.classList.toggle('pass-through', opts.interactive === false);
  const project = opts.project;
  for (const c of opts.constraints || []) {
    if (!c.anchor || !project) continue;
    const scr = project(c.anchor);
    if (!scr) continue;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'constraint-glyph' + (c.id === opts.selectedId ? ' selected' : '');
    btn.dataset.constraintId = c.id;
    btn.textContent = GLYPH[c.type] || '?';
    btn.title = c.type + ' — click to select, Delete to remove';
    // Sit beside the edge or corner so a click on the geometry still selects it.
    btn.style.left = (scr.x + 16) + 'px';
    btn.style.top = (scr.y - 16) + 'px';
    btn.addEventListener('pointerdown', (e) => e.stopPropagation());
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (opts.interactive === false) return;
      if (opts.onSelect) opts.onSelect(c.id);
      btn.focus({ preventScroll: true });
    });
    btn.addEventListener('keydown', (e) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      e.preventDefault();
      e.stopPropagation();
      if (opts.onDelete) opts.onDelete(c.id);
    });
    layer.appendChild(btn);
  }
  let status = host.querySelector('#constraint-status');
  if (!status) {
    status = document.createElement('div');
    status.id = 'constraint-status';
    host.appendChild(status);
  }
  const st = opts.status;
  status.textContent = st ? st.label : '';
  status.classList.toggle('fully', !!(st && st.fully));
  status.hidden = !st || st.label === 'No sketch';
}
