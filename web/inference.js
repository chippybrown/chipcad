// ChipCAD v0.1.5a — Unified SketchUp Inference Engine
// Point inferences, RGB axis tracking, hover-to-wake From Point, Parallel/Perp,
// Square/Arc cues, Arrow & Shift locking, and Vertex > Edge > Face sub-entity picking.

(function (global) {
  'use strict';

  const AXIS_META = {
    x: { vec: [1, 0, 0], color: 0xef4444, hex: '#ef4444', label: 'On Red Axis' },
    y: { vec: [0, 1, 0], color: 0x22c55e, hex: '#22c55e', label: 'On Green Axis' },
    z: { vec: [0, 0, 1], color: 0x3b82f6, hex: '#3b82f6', label: 'On Blue Axis' },
  };

  const SNAP_COLORS = {
    origin:       { hex: '#f59e0b', num: 0xf59e0b },
    endpoint:     { hex: '#22c55e', num: 0x22c55e },
    midpoint:     { hex: '#06b6d4', num: 0x06b6d4 },
    center:       { hex: '#10b981', num: 0x10b981 },
    face_center:  { hex: '#10b981', num: 0x10b981 },
    intersection: { hex: '#ef4444', num: 0xef4444 },
    edge:         { hex: '#ef4444', num: 0xef4444 },
    face:         { hex: '#3b82f6', num: 0x3b82f6 },
    ground:       { hex: '#64748b', num: 0x64748b },
    guide_point:  { hex: '#d946ef', num: 0xd946ef },
    guide:        { hex: '#d946ef', num: 0xd946ef },
    axis:         { hex: '#ef4444', num: 0xef4444 },
    parallel:     { hex: '#d946ef', num: 0xd946ef },
    perp:         { hex: '#d946ef', num: 0xd946ef },
    from_point:   { hex: '#0ea5e9', num: 0x0ea5e9 },
  };

  function createEngine(ctx) {
    const {
      THREE,
      scene,
      camera,
      renderer,
      viewportEl,
      snapBadgeEl,
      raycaster,
      getPartMeshes,
      getAppState,
      getDrawnSketches,
      getFaceSplitLoops,
      getGuides,
      getPrefs,
      pickFaceAtEvent,
      uvToWorld,
      sampleSketchOutlineUV,
    } = ctx;

    const guideLineGroup = new THREE.Group();
    guideLineGroup.name = 'sketchup-inference-lines';
    guideLineGroup.renderOrder = 980;
    scene.add(guideLineGroup);

    const markerWrap = document.createElement('div');
    markerWrap.id = 'inference-marker';
    markerWrap.className = 'inference-marker hidden';
    markerWrap.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24"></svg>';
    const markerSvg = markerWrap.querySelector('svg');
    (viewportEl.parentElement || viewportEl).appendChild(markerWrap);

    const acquiredWrap = document.createElement('div');
    acquiredWrap.id = 'inference-acquired';
    acquiredWrap.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:18;';
    (viewportEl.parentElement || viewportEl).appendChild(acquiredWrap);

    let endpoints = [];
    let segments = [];
    let centers = [];
    let intersections = [];
    let faceEdgeMap = new Map();

    let axisLock = null;
    let shiftLock = null;
    let lastSnap = null;
    let lastEdgeRef = null;
    let lastFaceRef = null;

    let hoverCandidate = null;
    const wokenPoints = [];
    let wokenEdge = null;
    let wakeTimer = null;

    function acquireHoverCandidate() {
      if (!hoverCandidate) return;
      const now = performance.now();
      if (now - hoverCandidate.since < 250) return;
      if (hoverCandidate.pos) {
        const exists = wokenPoints.findIndex(w => w.key === hoverCandidate.key);
        if (exists >= 0) wokenPoints.splice(exists, 1);
        wokenPoints.unshift({ key: hoverCandidate.key, pos: hoverCandidate.pos.clone(), label: hoverCandidate.label, wokenAt: now });
        if (wokenPoints.length > 3) wokenPoints.pop();
        renderAcquired(lastSnap);
      } else if (hoverCandidate.seg) {
        wokenEdge = hoverCandidate.seg;
      }
    }

    function scheduleWake() {
      clearTimeout(wakeTimer);
      wakeTimer = setTimeout(acquireHoverCandidate, 260);
    }

    function clearGroup(g) {
      while (g.children.length) {
        const ch = g.children.pop();
        if (ch.geometry && ch.geometry.dispose) ch.geometry.dispose();
        if (ch.material && ch.material.dispose) ch.material.dispose();
      }
    }

    function ptKey(p, prefix) {
      return (prefix || '') + Math.round(p.x * 20) + ',' + Math.round(p.y * 20) + ',' + Math.round(p.z * 20);
    }

    function projectToScreen(vec3) {
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      const v = vec3.clone().project(camera);
      if (v.z > 1 || v.z < -1) return null;
      return {
        x: (v.x * 0.5 + 0.5) * rect.width,
        y: (-v.y * 0.5 + 0.5) * rect.height,
        ndcZ: v.z,
      };
    }

    function perspectiveLerp(a, b, t) {
      const za = -a.clone().applyMatrix4(camera.matrixWorldInverse).z;
      const zb = -b.clone().applyMatrix4(camera.matrixWorldInverse).z;
      if (!(za > 1e-6) || !(zb > 1e-6)) return a.clone().lerp(b, t);
      const denom = (1 - t) / za + t / zb; // note: za/zb here are view depths magnitudes (signs consistent)
      if (Math.abs(denom) < 1e-12) return a.clone().lerp(b, t);
      const tw = (t / zb) / denom;
      return a.clone().lerp(b, Math.max(0, Math.min(1, tw)));
    }

    function pointToSegmentScreenDist(mx, my, a, b) {
      const sa = projectToScreen(a);
      const sb = projectToScreen(b);
      if (!sa || !sb) return { dist: Infinity, t: 0 };
      const dx = sb.x - sa.x, dy = sb.y - sa.y;
      const l2 = dx * dx + dy * dy;
      let t = l2 > 1e-4 ? ((mx - sa.x) * dx + (my - sa.y) * dy) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      const px = sa.x + dx * t, py = sa.y + dy * t;
      return { dist: Math.hypot(mx - px, my - py), t };
    }

    function lineLineClosest(p1, d1, p2, d2, tol) {
      const tMax = tol == null ? 0.08 : tol;
      const w0 = p1.clone().sub(p2);
      const a = d1.dot(d1), b = d1.dot(d2), c = d2.dot(d2);
      const d = d1.dot(w0), e = d2.dot(w0);
      const den = a * c - b * b;
      if (Math.abs(den) < 1e-9) return null;
      const s = (b * e - c * d) / den;
      const t = (a * e - b * d) / den;
      const c1 = p1.clone().addScaledVector(d1, s);
      const c2 = p2.clone().addScaledVector(d2, t);
      if (c1.distanceTo(c2) > tMax) return null;
      return { pt: c1.add(c2).multiplyScalar(0.5), s, t };
    }

    function segmentSegmentIntersection(seg1, seg2) {
      const d1 = seg1.b.clone().sub(seg1.a);
      const d2 = seg2.b.clone().sub(seg2.a);
      const res = lineLineClosest(seg1.a, d1, seg2.a, d2, 0.05);
      if (!res) return null;
      if (res.s > 0.02 && res.s < 0.98 && res.t > 0.02 && res.t < 0.98) {
        return res.pt;
      }
      return null;
    }

    function rayIntersectPlane(e, planeOrigin, planeNormal) {
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      );
      raycaster.setFromCamera(ndc, camera);
      const pl = new THREE.Plane().setFromNormalAndCoplanarPoint(planeNormal, planeOrigin);
      const out = new THREE.Vector3();
      return raycaster.ray.intersectPlane(pl, out) ? out : null;
    }

    function rebuildCache() {
      endpoints = [];
      segments = [];
      centers = [];
      intersections = [];
      faceEdgeMap = new Map();

      const seenPt = new Set();
      const seenSeg = new Set();
      const partMeshes = getPartMeshes();
      const appState = getAppState();
      const drawnSketches = getDrawnSketches ? getDrawnSketches() : [];
      const faceSplitLoops = getFaceSplitLoops ? getFaceSplitLoops() : [];

      function addPt(pos, partId, extra) {
        const k = ptKey(pos, (partId || 'g') + ':');
        if (seenPt.has(k)) return;
        seenPt.add(k);
        endpoints.push(Object.assign({ pos: pos.clone(), partId: partId || null, key: k }, extra || {}));
      }

      function addSeg(a, b, partId, extra) {
        const len = a.distanceTo(b);
        if (len < 1e-3) return null;
        const ka = ptKey(a), kb = ptKey(b);
        const ek = (partId || 'g') + ':' + (ka < kb ? ka + '|' + kb : kb + '|' + ka);
        if (seenSeg.has(ek)) return null;
        seenSeg.add(ek);
        const mid = a.clone().add(b).multiplyScalar(0.5);
        const dir = b.clone().sub(a).divideScalar(len);
        const seg = Object.assign({ a: a.clone(), b: b.clone(), mid, dir, len, partId: partId || null, edgeKey: ek }, extra || {});
        segments.push(seg);
        addPt(a, partId, extra);
        addPt(b, partId, extra);
        return seg;
      }

      for (const [partId, entry] of partMeshes.entries()) {
        if (entry.edges && entry.edges.geometry) {
          const attr = entry.edges.geometry.getAttribute('position');
          const arr = attr && attr.array;
          if (arr) {
            for (let i = 0; i < arr.length; i += 6) {
              const a = new THREE.Vector3(arr[i], arr[i + 1], arr[i + 2]);
              const b = new THREE.Vector3(arr[i + 3], arr[i + 4], arr[i + 5]);
              addSeg(a, b, partId);
            }
          }
        }
      }

      if (appState && Array.isArray(appState.parts)) {
        for (const part of appState.parts) {
          if (!part.visible || !partMeshes.has(part.id)) continue;
          const partSegs = segments.filter(s => s.partId === part.id && !s.isSplitLoop);
          for (const f of (part.faces || [])) {
            if (!f.normal || !f.centroid) continue;
            const c = new THREE.Vector3(f.centroid[0], f.centroid[1], f.centroid[2]);
            const n = new THREE.Vector3(f.normal[0], f.normal[1], f.normal[2]).normalize();
            centers.push({
              pos: c,
              kind: 'face_center',
              label: 'Face Center',
              partId: part.id,
              faceIndex: f.index,
            });
            const fSegs = [];
            for (const s of partSegs) {
              const da = Math.abs(s.a.clone().sub(c).dot(n));
              const db = Math.abs(s.b.clone().sub(c).dot(n));
              if (da < 0.15 && db < 0.15) fSegs.push(s);
            }
            faceEdgeMap.set(part.id + ':' + f.index, fSegs);
          }
        }
      }

      for (const loop of faceSplitLoops) {
        if (!loop || !loop.innerPoints || loop.innerPoints.length < 3) continue;
        const pts3 = loop.innerPoints.map(([u, v]) =>
          loop.planeOrigin.clone().addScaledVector(loop.uAxis, u).addScaledVector(loop.vAxis, v)
        );
        for (let i = 0; i < pts3.length; i++) {
          const a = pts3[i], b = pts3[(i + 1) % pts3.length];
          addSeg(a, b, loop.partId, { isSplitLoop: true, splitId: loop.id, faceIndex: loop.faceIndex });
        }
        const cx = pts3.reduce((s, p) => s + p.x, 0) / pts3.length;
        const cy = pts3.reduce((s, p) => s + p.y, 0) / pts3.length;
        const cz = pts3.reduce((s, p) => s + p.z, 0) / pts3.length;
        centers.push({
          pos: new THREE.Vector3(cx, cy, cz),
          kind: 'center',
          label: 'Center',
          partId: loop.partId,
          faceIndex: loop.faceIndex,
          splitId: loop.id,
        });
      }

      for (const sk of drawnSketches) {
        if (!sk) continue;
        if (sk.kind === 'circle' && sk.planeOrigin && uvToWorld) {
          const c = uvToWorld(sk, sk.u || 0, sk.v || 0, 0);
          centers.push({ pos: c, kind: 'center', label: 'Center', partId: sk.targetPartId || null, sketchId: sk.id });
        }
        if (sk.closed && sampleSketchOutlineUV && uvToWorld) {
          const uv = sampleSketchOutlineUV(sk);
          if (uv && uv.length >= 3) {
            const pts3 = uv.map(([u, v]) => uvToWorld(sk, u, v, 0));
            for (let i = 0; i < pts3.length; i++) {
              addSeg(pts3[i], pts3[(i + 1) % pts3.length], sk.targetPartId || null, { sketchId: sk.id });
            }
          }
        } else if (sk.worldPoints && sk.worldPoints.length >= 2) {
          for (let i = 0; i < sk.worldPoints.length - 1; i++) {
            addSeg(sk.worldPoints[i], sk.worldPoints[i + 1], sk.targetPartId || null, { sketchId: sk.id });
          }
        }
      }

      const maxCheck = Math.min(segments.length, 160);
      const seenIx = new Set();
      for (let i = 0; i < maxCheck; i++) {
        for (let j = i + 1; j < maxCheck; j++) {
          const ix = segmentSegmentIntersection(segments[i], segments[j]);
          if (!ix) continue;
          const k = ptKey(ix);
          if (!seenIx.has(k)) {
            seenIx.add(k);
            intersections.push({ pos: ix, partId: segments[i].partId || segments[j].partId || null });
          }
        }
      }

      return { endpoints, segments, centers, intersections };
    }

    function getFaceEdges(partId, faceIndex) {
      return faceEdgeMap.get(partId + ':' + faceIndex) || [];
    }

    function getPartEdges(partId) {
      return segments.filter(s => s.partId === partId);
    }

    function recordHoverWake(snapObj) {
      const now = performance.now();
      if (!snapObj) {
        hoverCandidate = null;
        return;
      }
      const wakeable = snapObj.kind === 'origin' || snapObj.kind === 'endpoint' || snapObj.kind === 'midpoint' || snapObj.kind === 'center' || snapObj.kind === 'face_center';
      if (snapObj.kind === 'edge' && snapObj.seg) {
        lastEdgeRef = snapObj.seg;
      }
      if (snapObj.faceHit && snapObj.faceHit.face && snapObj.faceHit.face.normal) {
        lastFaceRef = {
          origin: snapObj.pos.clone(),
          normal: new THREE.Vector3(...snapObj.faceHit.face.normal).normalize(),
          partId: snapObj.faceHit.partId,
          faceIndex: snapObj.faceHit.faceIndex,
        };
      }
      if (wakeable) {
        const key = ptKey(snapObj.pos, snapObj.kind + ':');
        if (!hoverCandidate || hoverCandidate.key !== key) {
          hoverCandidate = { key, pos: snapObj.pos.clone(), kind: snapObj.kind, label: snapObj.label, since: now };
          scheduleWake();
        } else if (now - hoverCandidate.since >= 250) {
          const exists = wokenPoints.findIndex(w => w.key === key);
          if (exists >= 0) wokenPoints.splice(exists, 1);
          wokenPoints.unshift({ key, pos: snapObj.pos.clone(), label: snapObj.label, wokenAt: now });
          if (wokenPoints.length > 3) wokenPoints.pop();
        }
      } else if (snapObj.kind === 'edge' && snapObj.seg) {
        const key = 'edge:' + snapObj.seg.edgeKey;
        if (!hoverCandidate || hoverCandidate.key !== key) {
          hoverCandidate = { key, seg: snapObj.seg, since: now };
          scheduleWake();
        } else if (now - hoverCandidate.since >= 250) {
          wokenEdge = snapObj.seg;
        }
      } else {
        hoverCandidate = null;
        clearTimeout(wakeTimer);
      }
    }

    function handleArrowKey(key) {
      if (key === 'ArrowRight') {
        axisLock = axisLock === 'x' ? null : 'x';
        return axisLock;
      }
      if (key === 'ArrowLeft') {
        axisLock = axisLock === 'y' ? null : 'y';
        return axisLock;
      }
      if (key === 'ArrowUp') {
        axisLock = axisLock === 'z' ? null : 'z';
        return axisLock;
      }
      if (key === 'ArrowDown') {
        axisLock = axisLock === 'z' ? null : 'z';
        return axisLock;
      }
      return undefined;
    }

    function handleShiftKey(isDown, anchorPt) {
      if (!isDown) {
        shiftLock = null;
        return null;
      }
      if (shiftLock) return shiftLock;
      if (lastSnap) {
        if (lastSnap.axis && AXIS_META[lastSnap.axis]) {
          const m = AXIS_META[lastSnap.axis];
          shiftLock = {
            kind: 'axis',
            axis: lastSnap.axis,
            origin: (anchorPt || lastSnap.axisOrigin || lastSnap.pos).clone(),
            dir: new THREE.Vector3(...m.vec),
            color: m.color,
            label: m.label + ' (Locked)',
          };
          return shiftLock;
        }
        if (lastSnap.parallelDir) {
          shiftLock = {
            kind: lastSnap.kind === 'perp' ? 'perp' : 'parallel',
            origin: (anchorPt || lastSnap.pos).clone(),
            dir: lastSnap.parallelDir.clone().normalize(),
            color: 0xd946ef,
            label: (lastSnap.kind === 'perp' ? 'Perpendicular' : 'Parallel') + ' (Locked)',
          };
          return shiftLock;
        }
        if (lastSnap.kind === 'edge' && lastSnap.seg) {
          shiftLock = {
            kind: 'edge',
            origin: lastSnap.seg.a.clone(),
            dir: lastSnap.seg.dir.clone(),
            color: 0xef4444,
            label: 'On Edge (Locked)',
          };
          return shiftLock;
        }
        if (lastSnap.faceHit && lastSnap.faceHit.face && lastSnap.faceHit.face.normal) {
          shiftLock = {
            kind: 'plane',
            origin: lastSnap.pos.clone(),
            normal: new THREE.Vector3(...lastSnap.faceHit.face.normal).normalize(),
            color: 0x3b82f6,
            label: 'On Face (Locked)',
          };
          return shiftLock;
        }
      }
      return null;
    }

    function unlockAll() {
      axisLock = null;
      shiftLock = null;
    }

    function getLockState() {
      return { axisLock, shiftLock, wokenPoints: wokenPoints.slice(), wokenEdge };
    }

    function clearWoken() {
      wokenPoints.length = 0;
      wokenEdge = null;
      hoverCandidate = null;
    }

    function projectOntoLine(pt, origin, dir) {
      const t = pt.clone().sub(origin).dot(dir);
      return origin.clone().addScaledVector(dir, t);
    }

    function rayClosestPointOnLine(e, lineOrigin, lineDir) {
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      );
      raycaster.setFromCamera(ndc, camera);
      const rO = raycaster.ray.origin;
      const rD = raycaster.ray.direction;
      const w0 = lineOrigin.clone().sub(rO);
      const a = lineDir.dot(lineDir), b = lineDir.dot(rD), c = rD.dot(rD);
      const d = lineDir.dot(w0), eDot = rD.dot(w0);
      const den = a * c - b * b;
      if (Math.abs(den) < 1e-6) return null;
      let t = (b * eDot - c * d) / den;
      if (!Number.isFinite(t)) return null;
      const maxT = Math.max(1e5, (camera.position.distanceTo(lineOrigin) || 100) * 80);
      if (t > maxT) t = maxT;
      if (t < -maxT) t = -maxT;
      return lineOrigin.clone().addScaledVector(lineDir, t);
    }

    function ensureOriginAcquired() {
      const key = 'origin:0,0,0';
      if (wokenPoints.some((w) => w.key === key || w.label === 'Origin')) return;
      wokenPoints.unshift({
        key,
        pos: new THREE.Vector3(0, 0, 0),
        kind: 'origin',
        label: 'Origin',
        wokenAt: performance.now(),
      });
      if (wokenPoints.length > 4) wokenPoints.pop();
    }

    function snap(e, opts) {
      opts = opts || {};
      ensureOriginAcquired();
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const pxTol = opts.pxTol || 13;
      const excludePartId = opts.excludePartId || null;
      const anchorPt = opts.anchorPt ? opts.anchorPt.clone() : null;
      const guides = getGuides ? getGuides() : [];
      const prefs = getPrefs ? getPrefs() : { units: 'mm' };

      let planeOrigin = opts.planeOrigin || null;
      let planeNormal = opts.planeNormal || null;
      if (!planeOrigin && shiftLock && shiftLock.kind === 'plane') {
        planeOrigin = shiftLock.origin;
        planeNormal = shiftLock.normal;
      } else if (!planeOrigin && axisLock === 'face' && lastFaceRef) {
        planeOrigin = lastFaceRef.origin;
        planeNormal = lastFaceRef.normal;
      }

      function onPlane(pt) {
        if (!planeOrigin || !planeNormal) return true;
        return Math.abs(pt.clone().sub(planeOrigin).dot(planeNormal)) < 0.25;
      }

      let rawSnap = null;

      // 1a. Origin (0,0,0) — highest priority magnetic snap, always available
      const originPt = new THREE.Vector3(0, 0, 0);
      if (onPlane(originPt)) {
        const sc = projectToScreen(originPt);
        const originDist = sc ? Math.hypot(sc.x - mx, sc.y - my) : Infinity;
        if (originDist <= 12) {
          const fh0 = (!planeOrigin) ? pickFaceAtEvent(e) : null;
          rawSnap = {
            pos: originPt,
            kind: 'origin',
            label: 'Origin',
            color: SNAP_COLORS.origin.num,
            partId: null,
            screenDist: originDist,
            faceHit: (fh0 && (!excludePartId || fh0.partId !== excludePartId)) ? fh0 : null,
          };
        }
      }

      // 1b. Guide points & guide intersections
      if (!rawSnap && guides.length) {
        let bestDist = pxTol;
        for (let i = 0; i < guides.length; i++) {
          const g = guides[i];
          const pts = [{ pos: g.origin, label: 'Guide Point' }];
          if (g.refPt) pts.push({ pos: g.refPt, label: 'Guide Point' });
          for (let j = i + 1; j < guides.length; j++) {
            const ix = lineLineClosest(g.origin, g.dir, guides[j].origin, guides[j].dir, 0.05);
            if (ix) pts.push({ pos: ix.pt, label: 'Intersection' });
          }
          for (const gp of pts) {
            const sc = projectToScreen(gp.pos);
            if (!sc) continue;
            const d = Math.hypot(sc.x - mx, sc.y - my);
            if (d < bestDist) {
              bestDist = d;
              rawSnap = {
                pos: gp.pos.clone(),
                kind: gp.label === 'Intersection' ? 'intersection' : 'guide_point',
                label: gp.label,
                color: gp.label === 'Intersection' ? SNAP_COLORS.intersection.num : SNAP_COLORS.guide_point.num,
                partId: null,
              };
            }
          }
        }
      }

      // 1c. Endpoints. A closer endpoint beats the origin magnet.
      if (!rawSnap || rawSnap.kind === 'origin') {
        let bestDist = rawSnap && rawSnap.kind === 'origin' ? rawSnap.screenDist : pxTol;
        for (const ep of endpoints) {
          if (excludePartId && ep.partId === excludePartId) continue;
          const sc = projectToScreen(ep.pos);
          if (!sc) continue;
          const d = Math.hypot(sc.x - mx, sc.y - my);
          if (d < bestDist) {
            bestDist = d;
            rawSnap = {
              pos: ep.pos.clone(),
              kind: 'endpoint',
              label: 'Endpoint',
              color: SNAP_COLORS.endpoint.num,
              partId: ep.partId,
              isSplitLoop: !!ep.isSplitLoop,
            };
          }
        }
      }

      // 1d. Midpoints
      if (!rawSnap) {
        let bestDist = Math.max(pxTol - 1, 11);
        for (const seg of segments) {
          if (excludePartId && seg.partId === excludePartId) continue;
          const sc = projectToScreen(seg.mid);
          if (!sc) continue;
          const d = Math.hypot(sc.x - mx, sc.y - my);
          if (d < bestDist) {
            bestDist = d;
            rawSnap = {
              pos: seg.mid.clone(),
              kind: 'midpoint',
              label: 'Midpoint',
              color: SNAP_COLORS.midpoint.num,
              partId: seg.partId,
              seg,
            };
          }
        }
      }

      // 1e. Intersections
      if (!rawSnap && intersections.length) {
        let bestDist = pxTol;
        for (const ix of intersections) {
          if (excludePartId && ix.partId === excludePartId) continue;
          const sc = projectToScreen(ix.pos);
          if (!sc) continue;
          const d = Math.hypot(sc.x - mx, sc.y - my);
          if (d < bestDist) {
            bestDist = d;
            rawSnap = {
              pos: ix.pos.clone(),
              kind: 'intersection',
              label: 'Intersection',
              color: SNAP_COLORS.intersection.num,
              partId: ix.partId,
            };
          }
        }
      }

      // 1f. Centers
      if (!rawSnap) {
        const centerTol = opts.centerPxTol || Math.max(pxTol + 4, 17);
        let bestDist = centerTol;
        for (const c of centers) {
          if (excludePartId && c.partId === excludePartId) continue;
          const sc = projectToScreen(c.pos);
          if (!sc) continue;
          const d = Math.hypot(sc.x - mx, sc.y - my);
          if (d < bestDist) {
            bestDist = d;
            rawSnap = {
              pos: c.pos.clone(),
              kind: c.kind,
              label: c.label,
              color: SNAP_COLORS.center.num,
              partId: c.partId,
              faceIndex: c.faceIndex,
            };
          }
        }
      }

      // 2. Surface / Edge / Guide snaps
      let hitFace = null;
      let surfacePt = null;
      if (!rawSnap) {
        if (planeOrigin && planeNormal) {
          surfacePt = rayIntersectPlane(e, planeOrigin, planeNormal);
        } else {
          const fh = pickFaceAtEvent(e);
          if (fh && (!excludePartId || fh.partId !== excludePartId)) {
            hitFace = fh;
            surfacePt = fh.point.clone();
          } else {
            surfacePt = rayIntersectPlane(e, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 1));
          }
        }

        // 2a. On Edge
        let bestEdgeDist = Math.min(pxTol, 11);
        let bestSeg = null;
        let bestEdgePt = null;
        for (const seg of segments) {
          if (excludePartId && seg.partId === excludePartId) continue;
          const sd = pointToSegmentScreenDist(mx, my, seg.a, seg.b);
          if (sd.dist < bestEdgeDist) {
            bestEdgeDist = sd.dist;
            bestSeg = seg;
            bestEdgePt = seg.a.clone().lerp(seg.b, sd.t);
          }
        }
        if (bestSeg && bestEdgePt) {
          rawSnap = {
            pos: bestEdgePt,
            kind: 'edge',
            label: 'On Edge',
            color: SNAP_COLORS.edge.num,
            partId: bestSeg.partId,
            seg: bestSeg,
            faceHit: hitFace,
          };
        }

        // 2b. On Guide Line
        if (!rawSnap && surfacePt && guides.length) {
          for (const g of guides) {
            const t = surfacePt.clone().sub(g.origin).dot(g.dir);
            const cp = g.origin.clone().addScaledVector(g.dir, t);
            const sc = projectToScreen(cp);
            if (sc && Math.hypot(sc.x - mx, sc.y - my) < pxTol) {
              rawSnap = {
                pos: cp,
                kind: 'guide',
                label: 'On Guide',
                color: SNAP_COLORS.guide.num,
                partId: null,
                faceHit: hitFace,
              };
              break;
            }
          }
        }

        // 2c. World axes through the origin, on the active drawing plane
        if (!rawSnap && surfacePt) {
          let bestA = null, bestAD = 11;
          for (const key of ['x', 'y', 'z']) {
            const meta = AXIS_META[key];
            const dir = new THREE.Vector3(...meta.vec);
            if (planeNormal && Math.abs(dir.dot(planeNormal.clone().normalize())) > 0.98) continue;
            const cp = projectOntoLine(surfacePt, originPt, dir);
            if (!onPlane(cp)) continue;
            const sc = projectToScreen(cp);
            if (!sc) continue;
            const d = Math.hypot(sc.x - mx, sc.y - my);
            if (d < bestAD) {
              bestAD = d;
              bestA = { pos: cp, axis: key, label: meta.label, color: meta.color };
            }
          }
          if (bestA) {
            rawSnap = {
              pos: bestA.pos,
              kind: 'axis',
              axis: bestA.axis,
              axisOrigin: originPt.clone(),
              label: bestA.label,
              color: bestA.color,
              partId: null,
              faceHit: hitFace,
            };
          }
        }

        // 2d. On Face or Ground fallback
        if (!rawSnap && surfacePt) {
          const pt = surfacePt.clone();
          if (!e.altKey && !hitFace && !planeNormal) {
            const step = prefs.units === 'in' ? 3.175 : 1.0;
            pt.x = Math.round(pt.x / step) * step;
            pt.y = Math.round(pt.y / step) * step;
            pt.z = 0;
          }
          rawSnap = {
            pos: pt,
            kind: hitFace ? 'face' : 'ground',
            label: hitFace ? 'On Face' : 'Ground',
            color: hitFace ? SNAP_COLORS.face.num : SNAP_COLORS.ground.num,
            partId: hitFace ? hitFace.partId : null,
            faceHit: hitFace,
          };
        }
      }

      if (!rawSnap) {
        lastSnap = null;
        return null;
      }

      if (!rawSnap.faceHit && !planeOrigin && rawSnap.kind !== 'ground') {
        const fh = pickFaceAtEvent(e);
        if (fh && (!excludePartId || fh.partId !== excludePartId)) {
          rawSnap.faceHit = fh;
        }
      }

      // 3. Apply Locks (Arrow-Key Axis Lock or Shift-Lock)
      const lockBase = anchorPt || (shiftLock ? shiftLock.origin : null);
      const refIsGeometry = ['origin', 'endpoint', 'midpoint', 'center', 'face_center', 'intersection'].includes(rawSnap.kind);

      if (shiftLock && (shiftLock.kind === 'axis' || shiftLock.kind === 'edge' || shiftLock.kind === 'parallel' || shiftLock.kind === 'perp')) {
        const projected = refIsGeometry
          ? projectOntoLine(rawSnap.pos, shiftLock.origin, shiftLock.dir)
          : (rayClosestPointOnLine(e, shiftLock.origin, shiftLock.dir) || projectOntoLine(rawSnap.pos, shiftLock.origin, shiftLock.dir));
        if (refIsGeometry && rawSnap.pos.distanceTo(projected) > 0.05) {
          rawSnap.fromPointLine = { from: rawSnap.pos.clone(), to: projected.clone(), color: shiftLock.color, dashed: true };
        }
        rawSnap.pos = projected;
        rawSnap.locked = true;
        rawSnap.kind = refIsGeometry ? rawSnap.kind : 'axis';
        rawSnap.axis = shiftLock.axis || null;
        rawSnap.axisLine = { from: shiftLock.origin.clone(), to: projected.clone(), color: shiftLock.color, dashed: false, locked: true };
        rawSnap.label = refIsGeometry ? (rawSnap.label + ' · ' + shiftLock.label) : shiftLock.label;
        rawSnap.color = shiftLock.color;
      } else if (axisLock && lockBase) {
        if (AXIS_META[axisLock]) {
          const m = AXIS_META[axisLock];
          const dir = new THREE.Vector3(...m.vec);
          const projected = refIsGeometry
            ? projectOntoLine(rawSnap.pos, lockBase, dir)
            : (rayClosestPointOnLine(e, lockBase, dir) || lockBase.clone());
          if (refIsGeometry && rawSnap.pos.distanceTo(projected) > 0.05) {
            rawSnap.fromPointLine = { from: rawSnap.pos.clone(), to: projected.clone(), color: m.color, dashed: true };
          }
          rawSnap.pos = projected;
          rawSnap.locked = true;
          rawSnap.kind = refIsGeometry ? rawSnap.kind : 'axis';
          rawSnap.axis = axisLock;
          rawSnap.axisOrigin = lockBase.clone();
          rawSnap.axisLine = { from: lockBase.clone(), to: projected.clone(), color: m.color, dashed: true, locked: true };
          rawSnap.label = refIsGeometry ? ('From Point · ' + m.label + ' (Locked)') : (m.label + ' (Locked)');
          rawSnap.color = m.color;
        } else if ((axisLock === 'parallel' || axisLock === 'perp') && (wokenEdge || lastEdgeRef)) {
          const ref = wokenEdge || lastEdgeRef;
          let dir = ref.dir.clone();
          if (axisLock === 'perp') {
            const n = planeNormal ? planeNormal.clone().normalize() : new THREE.Vector3(0, 0, 1);
            dir = new THREE.Vector3().crossVectors(n, dir).normalize();
            if (dir.lengthSq() < 1e-4) dir = new THREE.Vector3(1, 0, 0);
          }
          const projected = rayClosestPointOnLine(e, lockBase, dir) || projectOntoLine(rawSnap.pos, lockBase, dir);
          rawSnap.pos = projected;
          rawSnap.locked = true;
          rawSnap.parallelDir = dir;
          rawSnap.axisLine = { from: lockBase.clone(), to: projected.clone(), color: 0xd946ef, dashed: false, locked: true };
          rawSnap.label = axisLock === 'perp' ? 'Perpendicular (Locked)' : 'Parallel (Locked)';
          rawSnap.color = 0xd946ef;
        }
      } else if (anchorPt && !e.altKey) {
        // 4. Automatic Linear Inferences from anchorPt (RGB Axes, Parallel/Perp)
        const delta = rawSnap.pos.clone().sub(anchorPt);
        const len = delta.length();
        if (len > 0.2) {
          let bestAx = null;
          let bestPx = 11;
          for (const key of ['x', 'y', 'z']) {
            const m = AXIS_META[key];
            const dir = new THREE.Vector3(...m.vec);
            const offPlane = !!(planeNormal && Math.abs(dir.dot(planeNormal.clone().normalize())) > 0.98);
            if (offPlane && !opts.allowOffPlaneAxes) continue;
            const proj = offPlane
              ? (rayClosestPointOnLine(e, anchorPt, dir) || projectOntoLine(rawSnap.pos, anchorPt, dir))
              : projectOntoLine(rawSnap.pos, anchorPt, dir);
            if (!proj) continue;
            const sc = projectToScreen(proj);
            if (!sc) continue;
            const px = Math.hypot(sc.x - mx, sc.y - my);
            let aligned = false;
            if (offPlane) {
              const s0 = projectToScreen(anchorPt);
              if (s0) {
                const mdx = mx - s0.x, mdy = my - s0.y;
                const adx = sc.x - s0.x, ady = sc.y - s0.y;
                const ml = Math.hypot(mdx, mdy), al = Math.hypot(adx, ady);
                aligned = ml > 8 && al > 4 && Math.abs((mdx * adx + mdy * ady) / (ml * al)) > 0.94;
              }
            } else {
              aligned = Math.abs(delta.clone().normalize().dot(dir)) > 0.93;
            }
            if (px < bestPx && aligned) {
              bestPx = px;
              bestAx = { key, proj, meta: m };
            }
          }
          if (bestAx) {
            if (!refIsGeometry) {
              rawSnap.pos = bestAx.proj;
              rawSnap.kind = 'axis';
              rawSnap.label = bestAx.meta.label;
              rawSnap.color = bestAx.meta.color;
            } else {
              rawSnap.label = rawSnap.label + ' · ' + bestAx.meta.label;
            }
            rawSnap.axis = bestAx.key;
            rawSnap.axisOrigin = anchorPt.clone();
            rawSnap.axisLine = { from: anchorPt.clone(), to: rawSnap.pos.clone(), color: bestAx.meta.color, dashed: true };
          } else if (wokenEdge || opts.refEdge) {
            const ref = opts.refEdge || wokenEdge;
            const n = planeNormal ? planeNormal.clone().normalize() : new THREE.Vector3(0, 0, 1);
            const parDir = ref.dir.clone().normalize();
            const perpDir = new THREE.Vector3().crossVectors(n, parDir).normalize();
            const cands = [{ kind: 'parallel', dir: parDir, label: 'Parallel to Edge' }];
            if (perpDir.lengthSq() > 0.5) cands.push({ kind: 'perp', dir: perpDir, label: 'Perpendicular to Edge' });
            for (const c of cands) {
              const proj = projectOntoLine(rawSnap.pos, anchorPt, c.dir);
              const sc = projectToScreen(proj);
              if (sc && Math.hypot(sc.x - mx, sc.y - my) < 10 && Math.abs(delta.clone().normalize().dot(c.dir)) > 0.96) {
                if (!refIsGeometry) {
                  rawSnap.pos = proj;
                  rawSnap.kind = c.kind;
                  rawSnap.label = c.label;
                  rawSnap.color = 0xd946ef;
                } else {
                  rawSnap.label = rawSnap.label + ' · ' + c.label;
                }
                rawSnap.parallelDir = c.dir;
                rawSnap.axisLine = { from: anchorPt.clone(), to: rawSnap.pos.clone(), color: 0xd946ef, dashed: false };
                break;
              }
            }
          }
        }
      }

      // 5. From Point: dotted axis lines from acquired points, including
      // the crossing of two acquired points and the crossing with the draw axis.
      if (wokenPoints.length && !rawSnap.locked) {
        const hardPoint = ['origin', 'endpoint', 'midpoint', 'center', 'face_center', 'intersection'].includes(rawSnap.kind);
        const axisLines = [];
        for (const wp of wokenPoints) {
          if (wp.pos.distanceTo(rawSnap.pos) < 0.35 && hardPoint) continue;
          for (const key of ['x', 'y', 'z']) {
            const m = AXIS_META[key];
            const dir = new THREE.Vector3(...m.vec);
            if (planeNormal && !opts.allowOffPlaneAxes && Math.abs(dir.dot(planeNormal)) > 0.98) continue;
            axisLines.push({ wp, key, dir, meta: m });
          }
        }
        let bestIx = null;
        let bestIxD = 14;
        for (let i = 0; i < axisLines.length; i++) {
          for (let j = i + 1; j < axisLines.length; j++) {
            if (axisLines[i].wp === axisLines[j].wp) continue;
            if (axisLines[i].key === axisLines[j].key) continue;
            const hit = lineLineClosest(axisLines[i].wp.pos, axisLines[i].dir, axisLines[j].wp.pos, axisLines[j].dir, 0.6);
            if (!hit) continue;
            const sc = projectToScreen(hit.pt);
            if (!sc) continue;
            const d = Math.hypot(sc.x - mx, sc.y - my);
            if (d < bestIxD) {
              bestIxD = d;
              bestIx = { pt: hit.pt, a: axisLines[i], b: axisLines[j] };
            }
          }
        }
        if (!bestIx && anchorPt) {
          for (const ln of axisLines) {
            for (const key of ['x', 'y', 'z']) {
              if (key === ln.key) continue;
              const dir = new THREE.Vector3(...AXIS_META[key].vec);
              if (planeNormal && Math.abs(dir.dot(planeNormal)) > 0.98) continue;
              const hit = lineLineClosest(anchorPt, dir, ln.wp.pos, ln.dir, 0.6);
              if (!hit) continue;
              const sc = projectToScreen(hit.pt);
              if (!sc) continue;
              const d = Math.hypot(sc.x - mx, sc.y - my);
              if (d < bestIxD) {
                bestIxD = d;
                bestIx = { pt: hit.pt, a: ln, b: { wp: { pos: anchorPt }, key, dir, meta: AXIS_META[key] } };
              }
            }
          }
        }
        if (bestIx && !hardPoint) {
          rawSnap.pos = bestIx.pt.clone();
          rawSnap.kind = 'from_point';
          rawSnap.label = 'From Point';
          rawSnap.color = bestIx.a.meta.color;
          rawSnap.fromPointLine = { from: bestIx.a.wp.pos.clone(), to: rawSnap.pos.clone(), color: bestIx.a.meta.color, dashed: true };
          rawSnap.fromPointLine2 = { from: bestIx.b.wp.pos.clone(), to: rawSnap.pos.clone(), color: bestIx.b.meta.color, dashed: true };
        } else if (!hardPoint) {
          let bestFp = null;
          let bestFpD = 12;
          for (const ln of axisLines) {
            const proj = projectOntoLine(rawSnap.pos, ln.wp.pos, ln.dir);
            const sc = projectToScreen(proj);
            if (!sc) continue;
            const d = Math.hypot(sc.x - mx, sc.y - my);
            if (d < bestFpD) {
              bestFpD = d;
              bestFp = { proj, ln };
            }
          }
          if (bestFp) {
            rawSnap.pos = bestFp.proj.clone();
            rawSnap.kind = 'from_point';
            rawSnap.label = 'From Point · ' + bestFp.ln.meta.label;
            rawSnap.color = bestFp.ln.meta.color;
            rawSnap.axis = bestFp.ln.key;
            rawSnap.fromPointLine = { from: bestFp.ln.wp.pos.clone(), to: rawSnap.pos.clone(), color: bestFp.ln.meta.color, dashed: true };
          }
        }
      }

      recordHoverWake(rawSnap);
      lastSnap = rawSnap;
      return rawSnap;
    }

    function checkSquare(u0, v0, u1, v1, planeOrigin, uAxis, vAxis, normal) {
      const du = u1 - u0;
      const dv = v1 - v0;
      const aw = Math.abs(du), ah = Math.abs(dv);
      const maxD = Math.max(aw, ah);
      if (maxD < 1.0) return { isSquare: false, u1, v1 };
      const diff = Math.abs(aw - ah);
      if (diff <= Math.max(1.5, maxD * 0.055)) {
        const s = (aw + ah) * 0.5;
        const nu1 = u0 + (du >= 0 ? s : -s);
        const nv1 = v0 + (dv >= 0 ? s : -s);
        const p0 = planeOrigin.clone().addScaledVector(uAxis, u0).addScaledVector(vAxis, v0).addScaledVector(normal, 0.22);
        const p1 = planeOrigin.clone().addScaledVector(uAxis, nu1).addScaledVector(vAxis, nv1).addScaledVector(normal, 0.22);
        return {
          isSquare: true,
          u1: nu1,
          v1: nv1,
          diagLine: { from: p0, to: p1, color: 0x0f172a, dashed: true },
        };
      }
      return { isSquare: false, u1, v1 };
    }

    function pickSubEntity(e, opts) {
      opts = opts || {};
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const vTol = opts.vertexTol || 9;
      const eTol = opts.edgeTol || 8;

      // Pre-check frontmost visible face world distance to ignore occluded back-side vertices/edges
      const fh = pickFaceAtEvent(e);
      const faceDist = (fh && fh.point) ? camera.position.distanceTo(fh.point) : Infinity;
      const pm = typeof getPartMeshes === 'function' ? getPartMeshes() : null;
      const secClip = window.ChipCADSection && window.ChipCADSection.isClipped;
      const isPartVisible = (pid) => {
        if (!pm || !pid) return true;
        const entry = pm.get(pid);
        if (!(entry && entry.mesh && entry.mesh.visible)) return false;
        if (window.ChipCAD && window.ChipCAD.partPickable && !window.ChipCAD.partPickable(pid)) return false;
        return true;
      };
      const maxBehindFor = (pid) => {
        if (!Number.isFinite(faceDist)) return Infinity;
        // Same part: tiny slack for edges on the front face without letting back faces of thin panels bleed through.
        // Different part: only allow edges truly in front of or flush with the hit face (never occluded parts behind it).
        return (fh && pid === fh.partId)
          ? Math.max(0.8, faceDist * 0.002)
          : Math.max(0.5, faceDist * 0.001);
      };

      // 1. Vertex (highest priority, visible)
      let bestV = null, bestVD = vTol;
      for (const ep of endpoints) {
        if (ep.sketchId) continue; // sketch curves are selected as whole entities
        if (!isPartVisible(ep.partId)) continue;
        if (secClip && secClip(ep.pos)) continue;
        const sc = projectToScreen(ep.pos);
        if (!sc) continue;
        if (camera.position.distanceTo(ep.pos) > faceDist + maxBehindFor(ep.partId)) continue;
        const d = Math.hypot(sc.x - mx, sc.y - my);
        if (d < bestVD) { bestVD = d; bestV = ep; }
      }
      if (bestV) {
        return { kind: 'vertex', pos: bestV.pos.clone(), partId: bestV.partId, key: bestV.key, isSplitLoop: !!bestV.isSplitLoop };
      }

      // 2. Edge (visible)
      let bestE = null, bestED = eTol;
      for (const seg of segments) {
        if (seg.sketchId) continue; // drawn curves are picked by sketch selection
        if (!isPartVisible(seg.partId)) continue;
        const sd = pointToSegmentScreenDist(mx, my, seg.a, seg.b);
        if (sd.dist < bestED) {
          // CC-66: screen-space t is not linear in world space under perspective; use
          // perspective-correct interpolation so the depth test samples the actual point under the cursor.
          const hitPt = perspectiveLerp(seg.a, seg.b, sd.t);
          if (secClip && secClip(hitPt)) continue;
          if (camera.position.distanceTo(hitPt) > faceDist + maxBehindFor(seg.partId)) continue;
          bestED = sd.dist;
          bestE = seg;
        }
      }
      if (bestE) {
        return {
          kind: 'edge',
          partId: bestE.partId,
          edgeKey: bestE.edgeKey,
          a: bestE.a.clone(),
          b: bestE.b.clone(),
          mid: bestE.mid.clone(),
          seg: bestE,
          isSplitLoop: !!bestE.isSplitLoop,
          splitId: bestE.splitId || null,
        };
      }

      // 3. Face
      if (fh) {
        return {
          kind: 'face',
          partId: fh.partId,
          faceIndex: fh.faceIndex,
          face: fh.face,
          point: fh.point,
        };
      }
      return null;
    }

    function addGuideLine(from, to, color, dashed, bold) {
      const geom = new THREE.BufferGeometry().setFromPoints([from, to]);
      let mat;
      if (dashed) {
        mat = new THREE.LineDashedMaterial({ color, dashSize: 3.5, gapSize: 2.5, depthTest: false, transparent: true, opacity: 0.92 });
      } else {
        mat = new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true, opacity: bold ? 1.0 : 0.9 });
      }
      const ln = new THREE.Line(geom, mat);
      if (dashed) ln.computeLineDistances();
      ln.renderOrder = 985;
      guideLineGroup.add(ln);
    }

    function renderMarkerSvg(kind, hex) {
      if (kind === 'origin') {
        return '<circle cx="12" cy="12" r="7" fill="#ffffff" stroke="#f59e0b" stroke-width="2.5"/><circle cx="12" cy="12" r="3" fill="#f59e0b"/>';
      }
      if (kind === 'endpoint') {
        return '<circle cx="12" cy="12" r="5" fill="#22c55e" stroke="#0f172a" stroke-width="1.8"/>';
      }
      if (kind === 'midpoint') {
        return '<circle cx="12" cy="12" r="5" fill="#06b6d4" stroke="#0f172a" stroke-width="1.8"/>';
      }
      if (kind === 'center' || kind === 'face_center') {
        return '<circle cx="12" cy="12" r="6" fill="none" stroke="#10b981" stroke-width="2"/><circle cx="12" cy="12" r="2.2" fill="#06b6d4"/>';
      }
      if (kind === 'intersection' || kind === 'guide_point') {
        return '<path d="M7 7L17 17M17 7L7 17" stroke="' + hex + '" stroke-width="2.5" stroke-linecap="round"/>';
      }
      if (kind === 'edge') {
        return '<rect x="7" y="7" width="10" height="10" fill="#ef4444" stroke="#0f172a" stroke-width="1.8"/>';
      }
      if (kind === 'face') {
        return '<polygon points="12,5 19,12 12,19 5,12" fill="#3b82f6" stroke="#0f172a" stroke-width="1.6"/>';
      }
      return '<circle cx="12" cy="12" r="4.5" fill="' + hex + '" stroke="#0f172a" stroke-width="1.5"/>';
    }

    function renderAcquired(snapObj, withLines) {
      acquiredWrap.innerHTML = '';
      const host = viewportEl.parentElement || viewportEl;
      const hostRect = host.getBoundingClientRect();
      for (const wp of wokenPoints) {
        const sc = projectToScreen(wp.pos);
        if (!sc) continue;
        const dot = document.createElement('div');
        dot.className = 'inference-acquired-dot';
        dot.title = 'Acquired ' + (wp.label || 'point');
        dot.style.cssText = 'position:absolute;width:8px;height:8px;margin:-4px 0 0 -4px;border-radius:50%;background:#f8fafc;border:1.5px solid #0f172a;box-shadow:0 0 0 1px #38bdf8;left:' + (sc.x + (viewportEl.getBoundingClientRect().left - hostRect.left)) + 'px;top:' + (sc.y + (viewportEl.getBoundingClientRect().top - hostRect.top)) + 'px;';
        acquiredWrap.appendChild(dot);
        if (withLines && snapObj && snapObj.pos) {
          for (const key of ['x', 'y', 'z']) {
            const m = AXIS_META[key];
            const dir = new THREE.Vector3(...m.vec);
            const proj = projectOntoLine(snapObj.pos, wp.pos, dir);
            if (proj.distanceTo(wp.pos) < 0.4) continue;
            addGuideLine(wp.pos, proj, m.color, true, false);
          }
        }
      }
    }

    function renderVisuals(snapObj, e, extra) {
      clearGroup(guideLineGroup);
      if (!snapObj) {
        markerWrap.classList.add('hidden');
        acquiredWrap.innerHTML = '';
        if (snapBadgeEl) snapBadgeEl.classList.add('hidden');
        return;
      }

      renderAcquired(snapObj, true);

      if (snapObj.axisLine) {
        addGuideLine(snapObj.axisLine.from, snapObj.axisLine.to, snapObj.axisLine.color, !!snapObj.axisLine.dashed, !!snapObj.axisLine.locked);
      }
      if (snapObj.fromPointLine) {
        addGuideLine(snapObj.fromPointLine.from, snapObj.fromPointLine.to, snapObj.fromPointLine.color, true, false);
      }
      if (snapObj.fromPointLine2) {
        addGuideLine(snapObj.fromPointLine2.from, snapObj.fromPointLine2.to, snapObj.fromPointLine2.color, true, false);
      }
      if (extra && extra.diagLine) {
        addGuideLine(extra.diagLine.from, extra.diagLine.to, extra.diagLine.color, true, false);
      }

      const sc = projectToScreen(snapObj.pos);
      const hex = '#' + (snapObj.color != null ? snapObj.color.toString(16).padStart(6, '0') : '3b82f6');
      if (sc && snapObj.kind !== 'ground') {
        markerSvg.innerHTML = renderMarkerSvg(snapObj.kind, hex);
        markerWrap.style.left = sc.x + 'px';
        markerWrap.style.top = sc.y + 'px';
        markerWrap.classList.remove('hidden');
      } else {
        markerWrap.classList.add('hidden');
      }

      if (snapBadgeEl) {
        const badgeText = (extra && extra.badgeOverride) ? extra.badgeOverride : snapObj.label;
        const showBadge = snapObj.kind !== 'ground' && badgeText && (e || sc);
        if (showBadge) {
          const rect = viewportEl.getBoundingClientRect();
          const bx = e ? (e.clientX - rect.left) : sc.x;
          const by = e ? (e.clientY - rect.top) : sc.y;
          snapBadgeEl.innerHTML = '<span class="snap-dot-pip" style="background:' + hex + '"></span>' + badgeText;
          snapBadgeEl.style.left = bx + 'px';
          snapBadgeEl.style.top = by + 'px';
          snapBadgeEl.classList.remove('hidden');
        } else {
          snapBadgeEl.classList.add('hidden');
        }
      }
    }

    function clearVisuals() {
      clearGroup(guideLineGroup);
      markerWrap.classList.add('hidden');
      acquiredWrap.innerHTML = '';
      if (snapBadgeEl) snapBadgeEl.classList.add('hidden');
    }

    return {
      rebuildCache,
      snap,
      pickSubEntity,
      checkSquare,
      renderVisuals,
      clearVisuals,
      handleArrowKey,
      handleShiftKey,
      unlockAll,
      clearWoken,
      getLockState,
      getLastSnap: () => lastSnap ? {
        kind: lastSnap.kind || null,
        label: lastSnap.label || lastSnap.kind || null,
        axis: lastSnap.axis || null,
        partId: lastSnap.partId || null,
      } : null,
      getFaceEdges,
      getPartEdges,
      getCache: () => ({ endpoints, segments, centers, intersections }),
      AXIS_META,
      SNAP_COLORS,
    };
  }

  global.SketchUpInference = { createEngine, AXIS_META, SNAP_COLORS };
})(window);
