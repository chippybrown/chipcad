import * as THREE from '/vendor/three.module.min.js';
import { initToolbar, syncActiveToolInToolbar } from '/toolbar.js?v=0.1.46';
import { initV014, evalParamExpressionSync } from '/v014.js';
import { evalLengthMm, evalNumberOrNaN, installExprInputs, showExprHint, clearExprHint } from '/expr.js';
import { parse3mf, soupToBinaryStl, bytesToBase64, readZip } from '/threemf.js';
import {
  rectFromCorners, rectFromCenter, rectSize, rectFromTypedCorner, rectFromTypedCenter,
  pointInRect, isRectTool, squareCenterCorner,
} from '/rect-geom.js';
import { pickNiceStepMm, snapToStep } from '/wheel-step.js';
import { inferSketchConstraints, constraintStatus, renderConstraintGlyphs } from '/sketch-constraints.js';
import { createHudDims } from '/hud-dims.js?v=0.1.46';
import { resolvePushPullCommitMm, pushPullCommitReady } from '/push-pull-commit.js?v=0.1.58';
let v014Ctrl = null;
let lastFacePickV014 = null;
import { OrbitControls } from '/vendor/OrbitControls.js';
import * as WoodGrain from './wood-grain.js'; // CC-141: procedural wood grain + auto-length grain orientation
// [v0.1.5a inline fallback for pre-v0.1.5 chipcad.exe]
if (!window.SketchUpInference) {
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
      camera.updateMatrixWorld(true);
      camera.updateProjectionMatrix();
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
          if (!partShown(part) || !partMeshes.has(part.id)) continue;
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
      if (false && wakeable) {
        const key = ptKey(snapObj.pos, snapObj.kind + ':');
        if (!hoverCandidate || hoverCandidate.key !== key) {
          hoverCandidate = { key, pos: snapObj.pos.clone(), kind: snapObj.kind, label: snapObj.label, since: now };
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
        } else if (now - hoverCandidate.since >= 250) {
          wokenEdge = snapObj.seg;
        }
      } else {
        hoverCandidate = null;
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

    function snap(e, opts) {
      opts = opts || {};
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

      // 1a. Origin (0,0,0) — highest priority magnetic snap
      const originPt = new THREE.Vector3(0, 0, 0);
      if (onPlane(originPt)) {
        const sc = projectToScreen(originPt);
        const originDist = sc ? Math.hypot(sc.x - mx, sc.y - my) : Infinity;
        if (originDist <= 16) {
          const fh0 = (!planeOrigin) ? pickFaceAtEvent(e) : null;
          rawSnap = {
            pos: originPt,
            kind: 'origin',
            label: 'Origin',
            color: SNAP_COLORS.origin.num,
            partId: null,
            screenDist: originDist,
            faceHit: (fh0 && !snapPartExcluded(fh0.partId, opts)) ? fh0 : null,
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
          if (snapPartExcluded(ep.partId, opts)) continue;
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
          if (snapPartExcluded(seg.partId, opts)) continue;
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
          if (snapPartExcluded(ix.partId, opts)) continue;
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
          if (snapPartExcluded(c.partId, opts)) continue;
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
          if (fh && !snapPartExcluded(fh.partId, opts)) {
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
          if (snapPartExcluded(seg.partId, opts)) continue;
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

        // 2c. Ground X/Y axes when on Z=0 without anchor
        if (!rawSnap && surfacePt && !anchorPt && (!hitFace || Math.abs(surfacePt.z) < 0.05)) {
          const gp = rayIntersectPlane(e, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 1));
          if (gp) {
            const axCands = [
              { pos: new THREE.Vector3(gp.x, 0, 0), axis: 'x', label: 'On Red Axis', color: AXIS_META.x.color },
              { pos: new THREE.Vector3(0, gp.y, 0), axis: 'y', label: 'On Green Axis', color: AXIS_META.y.color },
            ];
            let bestA = null, bestAD = 10;
            for (const c of axCands) {
              const sc = projectToScreen(c.pos);
              if (!sc) continue;
              const d = Math.hypot(sc.x - mx, sc.y - my);
              if (d < bestAD) { bestAD = d; bestA = c; }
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
        if (fh && !snapPartExcluded(fh.partId, opts)) {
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

      // 5. Hover-to-Wake 'From Point' Dotted Alignment Lines
      if (false && !rawSnap.fromPointLine && wokenPoints.length && !rawSnap.locked) {
        for (const wp of wokenPoints) {
          if (wp.pos.distanceTo(rawSnap.pos) < 0.5) continue;
          for (const key of ['x', 'y', 'z']) {
            const m = AXIS_META[key];
            const dir = new THREE.Vector3(...m.vec);
            if (planeNormal && Math.abs(dir.dot(planeNormal)) > 0.98) continue;
            const proj = projectOntoLine(rawSnap.pos, wp.pos, dir);
            const sc = projectToScreen(proj);
            if (!sc) continue;
            if (Math.hypot(sc.x - mx, sc.y - my) < 9) {
              if (!refIsGeometry) {
                rawSnap.pos = proj;
                rawSnap.label = 'From Point · ' + m.label;
                rawSnap.color = m.color;
              }
              rawSnap.fromPointLine = { from: wp.pos.clone(), to: rawSnap.pos.clone(), color: m.color, dashed: true };
              break;
            }
          }
          if (rawSnap.fromPointLine) break;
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
        return !!(entry && entry.mesh && entry.mesh.visible);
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
        if (ep.sketchId) continue;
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
        if (seg.sketchId) continue;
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

    function renderVisuals(snapObj, e, extra) {
      clearGroup(guideLineGroup);
      if (!snapObj) {
        markerWrap.classList.add('hidden');
        if (snapBadgeEl) snapBadgeEl.classList.add('hidden');
        return;
      }

      if (snapObj.axisLine) {
        addGuideLine(snapObj.axisLine.from, snapObj.axisLine.to, snapObj.axisLine.color, !!snapObj.axisLine.dashed, !!snapObj.axisLine.locked);
      }
      // Hover-memory From-Point dashed lines are disabled.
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

}


const MM_PER_IN = 25.4;
const PREFS_KEY = 'chipcad.prefs.v3';
const NEUTRAL_GRAY = '#b8c2cc';

const CURATED_COLORS = [
  '#4f86c6', '#e07a5f', '#5fa777', '#d4a24c', '#8e7cc3', '#4ea8a8',
  '#c96b8b', '#7a8fa6', '#e63946', '#2a9d8f', '#f4a261', '#334155',
];

const defaultPrefs = {
  units: 'mm',           // 'mm' | 'in'
  mouseMode: 'sketchup', // 'sketchup' | 'fusion'
  displayMode: 'colors', // 'colors' | 'materials'
  showGrid: true,
  showEdges: true,
  showAxes: true,
  showLiveDims: false,   // auto W/D/H dims OFF by default (v0.1.2)
  autoDims: false,
  selectionTips: true,
  precision: 'decimal',  // CC-91: 'decimal' | 'frac16' | 'frac32' | 'frac64'
  bgBrightness: 65,      // 0 = dark (#161920) … 50 = studio gray (#7c8694) … 100 = light (#eef2f6)
  dimColorOverride: '',  // empty = auto contrast against the viewport background
};

function loadPrefs() {
  try {
    let raw = localStorage.getItem(PREFS_KEY);
    let migrated = false;
    if (!raw) { raw = localStorage.getItem('chipcad.prefs.v2'); migrated = !!raw; }
    if (!raw) return { ...defaultPrefs };
    const p = { ...defaultPrefs, ...JSON.parse(raw) };
    if (migrated) p.showLiveDims = false; // carry over old prefs but reset live dims to OFF
    try { p._savedRaw = JSON.parse(raw); } catch { p._savedRaw = {}; }
    return p;
  } catch {
    return { ...defaultPrefs };
  }
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {}
}

let prefs = loadPrefs();
let appState = null;
let selectedPartId = null;
// 'select' | 'rect' | 'circle' | 'push_pull' | 'move' | 'rotate' | 'tape' | 'dim' | 'paint'
let activeTool = 'push_pull';
let ppMode = 'auto';          // 'auto' | 'join' | 'cut' | 'new'
let ppBidirectional = false;  // CC-75: symmetric ±dist extrusion
let hoveredFace = null;       // { partId, faceIndex }
let selectedFace = null;      // { partId, faceIndex, face }
let activeSketch = null;      // placed 2D rect/circle awaiting push/pull
let selectedSketch = null;    // finished rectangle (or other closed sketch) face
let sketchDrawPlane = null;   // plane locked when drawing onto a selected sketch face
let sketchPlaneMode = 'auto'; // auto | ground | front | side | face
let sketchPlaneFacePending = false;
let sketchConstraints = [];
let selectedConstraintId = null;
let rectKind = 'corner';      // 'corner' | 'center'
try {
  const savedRectKind = localStorage.getItem('chipcad.rectKind');
  if (savedRectKind === 'center' || savedRectKind === 'corner') rectKind = savedRectKind;
} catch (_) {}
let hasFittedOnce = false;

// DOM refs
const viewportEl = document.getElementById('viewport');
const overlayLayer = document.getElementById('overlay-layer');
const snapBadgeEl = document.getElementById('snap-badge');
const dragReadoutEl = document.getElementById('drag-readout');
const vcbPillEl = document.getElementById('vcb-pill');
const partsListEl = document.getElementById('parts-list');
const partCountEl = document.getElementById('part-count');
const inspectorEl = document.getElementById('inspector');
const statusHintEl = document.getElementById('status-hint');
const statusMouseEl = document.getElementById('status-mouse');
const statusFaceEl = document.getElementById('status-face');
const toastEl = document.getElementById('toast');

const hudPushPull = document.getElementById('hud-pushpull');
const ppHudTitle = document.getElementById('pp-hud-title');
const ppNormalTag = document.getElementById('pp-normal-tag');
const ppDistInput = document.getElementById('pp-dist');
const ppThroughRow = document.getElementById('pp-through-row');
const ppThroughInput = document.getElementById('pp-through');

const hudPaint = document.getElementById('hud-paint');

// ---- Units & Smart Measurement Parser ----
function toDisplay(mm) {
  return prefs.units === 'in' ? mm / MM_PER_IN : mm;
}
function fromDisplay(val) {
  return prefs.units === 'in' ? val * MM_PER_IN : val;
}
// CC-91: fractional-inch display (Precision setting). Returns e.g. 12-3/8 or 3/8 or 12.
function fmtInchFraction(inches, denom) {
  const sign = inches < 0 ? '-' : '';
  const total = Math.round(Math.abs(inches) * denom);
  let whole = Math.floor(total / denom);
  let num = total - whole * denom;
  let den = denom;
  while (num > 0 && num % 2 === 0 && den % 2 === 0) { num /= 2; den /= 2; }
  if (num === 0) return sign + String(whole);
  return sign + (whole ? whole + '-' : '') + num + '/' + den;
}
function fmtLen(mm, digits = null) {
  const frac = { frac16: 16, frac32: 32, frac64: 64 }[prefs.precision];
  if (frac && prefs.units === 'in' && digits == null) return fmtInchFraction(toDisplay(mm), frac);
  const d = digits ?? (prefs.units === 'in' ? 3 : 2);
  return Number(toDisplay(mm).toFixed(d)).toString();
}
function fmtLenUnit(mm, digits = null) {
  return prefs.units === 'in' ? `${fmtLen(mm, digits)}"` : `${fmtLen(mm, digits)} mm`;
}
function parseDimNumber(t) {
  t = String(t || '').trim();
  let m = t.match(/^(-?\d+(?:\.\d+)?)?[\s-]*(\d+)\s*\/\s*(\d+)$/);
  if (m && (m[1] !== undefined || t.includes('/'))) {
    const whole = m[1] !== undefined ? parseFloat(m[1]) : 0;
    const frac = parseInt(m[2], 10) / parseInt(m[3], 10);
    return whole < 0 || /^-/.test(t) ? whole - frac : whole + frac;
  }
  const n = parseFloat(t);
  return Number.isFinite(n) && /^[-+]?\d*\.?\d+$/.test(t) ? n : NaN;
}
function currentParamVars() {
  const vars = {};
  try {
    const list = v014Ctrl?.getMeta?.()?.parameters || appState?.scene_meta?.v014?.parameters || [];
    for (const p of list) {
      if (p?.name && Number.isFinite(p.value)) vars[p.name] = p.value;
    }
  } catch (_) {}
  return vars;
}
function parseLenMm(str) {
  const r = evalLengthMm(str, { units: prefs.units, vars: currentParamVars() });
  return r.ok ? r.valueMm : NaN;
}
function parseNumberExpr(str) {
  return evalNumberOrNaN(str, { vars: currentParamVars() });
}
function fmtVol(mm3) {
  if (prefs.units === 'in') {
    const in3 = mm3 / (MM_PER_IN ** 3);
    return `${in3.toFixed(3)} in³`;
  }
  const cm3 = mm3 / 1000;
  return `${cm3.toFixed(2)} cm³ (${Math.round(mm3).toLocaleString()} mm³)`;
}

// ---- Toast ----
let toastTimer = null;
function showToast(msg, isError = false) {
  toastEl.textContent = msg;
  toastEl.classList.toggle('error', isError);
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), isError ? 4500 : 2600);
}

function clearToast() {
  clearTimeout(toastTimer);
  if (toastEl) toastEl.classList.add('hidden');
}


// ---- Three.js Scene (Z-up CAD space) ----
const scene = new THREE.Scene();
let camera = new THREE.PerspectiveCamera(38, 1, 0.5, 500000);
let cameraProjection = 'perspective';
camera.up.set(0, 0, 1);
camera.position.set(170, -170, 140);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.localClippingEnabled = true;
const activeClippingPlanes = [];
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.shadowMap.enabled = false;
viewportEl.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.screenSpacePanning = true;
controls.zoomToCursor = true;
controls.mouseButtons = {
  LEFT: THREE.MOUSE.PAN,
  MIDDLE: null,
  RIGHT: null,
};
controls.addEventListener('start', () => { camAnim = null; });

// Studio lighting
scene.add(new THREE.AmbientLight(0xffffff, 0.62));
const hemi = new THREE.HemisphereLight(0xf8fafc, 0xcbd5e1, 0.45);
hemi.position.set(0, 0, 400);
scene.add(hemi);
const keyLight = new THREE.DirectionalLight(0xffffff, 0.85);
keyLight.position.set(220, -260, 340);
scene.add(keyLight);
const fillLight = new THREE.DirectionalLight(0xe2e8f0, 0.45);
fillLight.position.set(-240, 220, 160);
scene.add(fillLight);

// ---- v0.1.6 Theme / Appearance (Settings gear: Light, Dark, Slate Blue, System) ----
const THEME_KEY = 'chipcad.theme';
const THEME_CHOICES = ['light', 'dark', 'slate-blue', 'system'];
const THEME_VIEWPORT = {
  dark:         { bg: '#1c2028', minor: '#343b48', major: '#4a5363', dim: 0xe6e9ef, dimHot: 0x7dd3fc },
  'slate-blue': { bg: '#182438', minor: '#33496b', major: '#4d6a94', dim: 0xe5eefb, dimHot: 0x60a5fa },
};
const themeMedia = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
function getThemePref() {
  try {
    const p = localStorage.getItem(THEME_KEY) || 'light';
    return THEME_CHOICES.includes(p) ? p : 'light';
  } catch { return 'light'; }
}
function resolveTheme(pref) {
  if (pref === 'system') return (themeMedia && themeMedia.matches) ? 'dark' : 'light';
  return pref;
}
function syncThemeButtons() {
  const pref = getThemePref();
  document.querySelectorAll('#theme-picker .sp-theme-btn').forEach(b => {
    const on = b.dataset.themeChoice === pref;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
  });
}
function applyTheme(pref, persist) {
  if (!THEME_CHOICES.includes(pref)) pref = 'light';
  if (persist) {
    try { localStorage.setItem(THEME_KEY, pref); } catch (_) {}
    if (prefs.bgThemeCustom) { prefs.bgThemeCustom = false; savePrefs(); } // picking a theme re-applies its viewport palette
  }
  const eff = resolveTheme(pref);
  const root = document.documentElement;
  root.setAttribute('data-theme', eff);
  root.setAttribute('data-theme-pref', pref);
  syncThemeButtons();
  // gridHelper is declared later (const); skip viewport refresh if called before it exists
  try { if (typeof gridHelper !== 'undefined' && gridHelper) applyBackgroundBrightness(); } catch (_) {}
  window.dispatchEvent(new CustomEvent('chipcad-theme', { detail: { pref, theme: eff } }));
}
window.chipcadTheme = { get: getThemePref, set: (p) => applyTheme(p, true), resolved: () => resolveTheme(getThemePref()) };
(function initThemePicker() {
  document.querySelectorAll('#theme-picker .sp-theme-btn').forEach(b => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      applyTheme(b.dataset.themeChoice, true);
    });
  });
  if (themeMedia) {
    const onChange = () => { if (getThemePref() === 'system') applyTheme('system', false); };
    if (themeMedia.addEventListener) themeMedia.addEventListener('change', onChange);
    else if (themeMedia.addListener) themeMedia.addListener(onChange);
  }
  window.addEventListener('storage', (e) => { if (e.key === THEME_KEY) applyTheme(getThemePref(), false); });
  syncThemeButtons();
})();

// ---- Viewport Background Brightness (Gear Settings slider) ----
function lerpHex(a, b, t) {
  const c = new THREE.Color(a).lerp(new THREE.Color(b), t);
  return '#' + c.getHexString();
}
function bgBrightnessValue() {
  const v = Number(prefs.bgBrightness);
  return Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 65;
}
function applyBackgroundBrightness() {
  const v = bgBrightnessValue();
  const bg = v <= 50 ? lerpHex('#161920', '#7c8694', v / 50) : lerpHex('#7c8694', '#eef2f6', (v - 50) / 50);
  const wrap = document.querySelector('.viewport-wrap');
  if (wrap) wrap.style.background = bg;
  scene.background = null;
  // grid: subtle on dark backgrounds, crisp medium gray on light backgrounds
  const gm = gridHelper.material;
  const col = gridHelper.geometry.getAttribute('color');
  if (col) {
    if (!gridHelper.userData.majorMask) {
      // detect the original center (major) lines by their distinct original color
      const mask = [];
      const r0 = col.getX(0), g0 = col.getY(0), b0 = col.getZ(0);
      let first = null;
      for (let i = 0; i < col.count; i += 2) {
        const key = col.getX(i).toFixed(3) + ',' + col.getY(i).toFixed(3) + ',' + col.getZ(i).toFixed(3);
        if (first === null) first = key;
        mask.push(key !== first);
      }
      // if first line wasn't major, mask marks majors; if no difference, all minor
      gridHelper.userData.majorMask = mask;
    }
    const minor = new THREE.Color(v < 50 ? lerpHex('#5b6472', '#8a94a3', v / 50) : lerpHex('#8a94a3', '#94a3b8', (v - 50) / 50));
    const major = new THREE.Color(v < 50 ? lerpHex('#8b95a3', '#a8b2bf', v / 50) : lerpHex('#7b8794', '#64748b', (v - 50) / 50));
    const mask = gridHelper.userData.majorMask;
    for (let i = 0; i < col.count; i += 2) {
      const c = mask[i / 2] ? major : minor;
      col.setXYZ(i, c.r, c.g, c.b);
      if (i + 1 < col.count) col.setXYZ(i + 1, c.r, c.g, c.b);
    }
    col.needsUpdate = true;
  }
  (Array.isArray(gm) ? gm : [gm]).forEach(m => { m.transparent = true; m.opacity = v < 35 ? 0.6 : 0.85; m.needsUpdate = true; });
  syncDimContrastColors();
  // v0.1.6: Dark / Slate Blue themes use their own viewport + grid palette unless the user moved the slider
  const themeEff = document.documentElement.getAttribute('data-theme') || 'light';
  const tv = THEME_VIEWPORT[themeEff];
  if (tv && !prefs.bgThemeCustom) {
    if (wrap) wrap.style.background = tv.bg;
    if (col) {
      const mn = new THREE.Color(tv.minor), mj = new THREE.Color(tv.major);
      const mask = gridHelper.userData.majorMask || [];
      for (let i = 0; i < col.count; i += 2) {
        const c = mask[i / 2] ? mj : mn;
        col.setXYZ(i, c.r, c.g, c.b);
        if (i + 1 < col.count) col.setXYZ(i + 1, c.r, c.g, c.b);
      }
      col.needsUpdate = true;
    }
    (Array.isArray(gm) ? gm : [gm]).forEach(m => { m.transparent = true; m.opacity = 0.7; m.needsUpdate = true; });
    syncDimContrastColors();
  } else if (tv && wrap) {
    // user-chosen slider value still wins; nothing else to do
  }
  const valEl = document.getElementById('bg-brightness-val');
  if (valEl) valEl.textContent = String(Math.round(v));
  const sl = document.getElementById('bg-brightness');
  if (sl && Number(sl.value) !== v) sl.value = String(v);
  if (typeof updateDimensionOverlays === 'function') {
    try { updateDimensionOverlays(); } catch (_) {}
  }
}

function viewportLuminance() {
  const wrap = document.querySelector('.viewport-wrap');
  const bg = wrap ? getComputedStyle(wrap).backgroundColor : '';
  const m = String(bg).match(/[\d.]+/g);
  if (!m || m.length < 3) return bgBrightnessValue() / 100;
  return (0.2126 * Number(m[0]) + 0.7152 * Number(m[1]) + 0.0722 * Number(m[2])) / 255;
}

function syncDimContrastColors() {
  const lightBg = viewportLuminance() >= 0.38;
  if (prefs.dimColorOverride) {
    DIM_COLOR = new THREE.Color(prefs.dimColorOverride).getHex();
  } else {
    DIM_COLOR = lightBg ? 0x0b1220 : 0xffffff;
  }
  DIM_COLOR_HOT = lightBg ? 0x1d4ed8 : 0x7dd3fc;
  DIM_REF_COLOR = lightBg ? 0x334155 : 0xe2e8f0;
}

let DIM_COLOR = 0x0b1220;
let DIM_COLOR_HOT = 0x1d4ed8;
let DIM_REF_COLOR = 0x334155;

// Ground grid on XY plane (Z = 0)
const gridHelper = new THREE.GridHelper(400, 40, 0x94a3b8, 0xd4dde7);
gridHelper.rotation.x = Math.PI / 2;
gridHelper.position.z = -0.02;
gridHelper.renderOrder = 0;
scene.add(gridHelper);

// SketchUp-style world origin axes to the horizon (solid +, dashed -)
const originAxes = new THREE.Group();
(function buildSketchUpOriginAxes() {
  const L = 8000;
  const specs = [
    { dir: [1, 0, 0], color: 0xef4444 }, // +X / -X Red
    { dir: [0, 1, 0], color: 0x22c55e }, // +Y / -Y Green
    { dir: [0, 0, 1], color: 0x3b82f6 }, // +Z / -Z Blue
  ];
  for (const { dir: [dx, dy, dz], color } of specs) {
    // Positive ray: solid
    const posGeom = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0.02),
      new THREE.Vector3(dx * L, dy * L, dz * L + 0.02),
    ]);
    originAxes.add(new THREE.Line(posGeom, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 })));

    // Negative ray: dashed
    const negGeom = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0.02),
      new THREE.Vector3(-dx * L, -dy * L, -dz * L + 0.02),
    ]);
    const negLine = new THREE.Line(
      negGeom,
      new THREE.LineDashedMaterial({ color, dashSize: 12, gapSize: 10, transparent: true, opacity: 0.65 })
    );
    negLine.computeLineDistances();
    originAxes.add(negLine);
  }
})();
scene.add(originAxes);

const partsGroup = new THREE.Group();
scene.add(partsGroup);

const highlightGroup = new THREE.Group();
scene.add(highlightGroup);

// Maps for fast picking
const partMeshes = new Map(); // partId -> { mesh, edges, triFaces, positions, indices }

function resizeRenderer() {
  const w = viewportEl.clientWidth || 1;
  const h = viewportEl.clientHeight || 1;
  camera.aspect = w / h;
  syncCameraClip();
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, true);
}
new ResizeObserver(resizeRenderer).observe(viewportEl);
resizeRenderer();

// ---- CC-91: Mouse & Navigation Controls (CAD presets + per-button mapping) ----
const NAV_SLOTS = ['left', 'middle', 'right', 'shiftMiddle', 'ctrlMiddle'];
const NAV_ALLOWED = {
  left: ['select', 'orbit', 'pan'],
  middle: ['orbit', 'pan', 'zoom', 'none'],
  right: ['context', 'orbit', 'pan', 'zoom'],
  shiftMiddle: ['pan', 'orbit', 'zoom', 'none'],
  ctrlMiddle: ['pan', 'orbit', 'zoom', 'none'],
};
const NAV_PRESETS = {
  fusion:     { left: 'select', middle: 'pan',   right: 'orbit',   shiftMiddle: 'orbit', ctrlMiddle: 'zoom' }, // CC-125: right-drag orbit, short right-click = menu
  sketchup:   { left: 'select', middle: 'orbit', right: 'context', shiftMiddle: 'pan',   ctrlMiddle: 'zoom' },
  onshape:    { left: 'select', middle: 'pan',   right: 'orbit',   shiftMiddle: 'orbit', ctrlMiddle: 'pan' },
  solidworks: { left: 'select', middle: 'orbit', right: 'context', shiftMiddle: 'zoom',  ctrlMiddle: 'pan' },
  blender:    { left: 'select', middle: 'orbit', right: 'context', shiftMiddle: 'pan',   ctrlMiddle: 'zoom' },
  freecad:    { left: 'select', middle: 'pan',   right: 'orbit',   shiftMiddle: 'orbit', ctrlMiddle: 'zoom' },
};
const NAV_PRESET_LABELS = {
  fusion: 'Fusion 360', sketchup: 'SketchUp', onshape: 'Onshape', solidworks: 'SolidWorks',
  blender: 'Blender', freecad: 'FreeCAD', custom: 'Custom',
};
// ChipCAD's classic feel (left-drag pan, right-drag orbit, Shift+Left orbit). Kept for anyone who
// never saved a SketchUp / Fusion mouse choice, so their mouse keeps working exactly as before.
const NAV_LEGACY_CLASSIC = { left: 'pan', middle: 'orbit', right: 'orbit', shiftMiddle: 'pan', ctrlMiddle: 'orbit' };
// Earlier releases saved mouseMode 'sketchup' | 'fusion'.
function migrateLegacyMouseMode(mode) {
  return mode === 'fusion'
    ? { ...NAV_PRESETS.fusion, right: 'orbit' }   // old Fusion mode kept right-drag orbit
    : { ...NAV_PRESETS.sketchup, right: 'orbit' }; // old SketchUp mode kept right-drag orbit
}
function navMapMatchesPreset(map, presetId) {
  const p = NAV_PRESETS[presetId];
  return !!p && NAV_SLOTS.every(s => p[s] === map[s]);
}
function detectNavPreset(map) {
  for (const id of Object.keys(NAV_PRESETS)) if (navMapMatchesPreset(map, id)) return id;
  return 'custom';
}
function sanitizeNavMap(m, fallback) {
  const out = { ...fallback };
  if (m && typeof m === 'object') {
    for (const s of NAV_SLOTS) if (NAV_ALLOWED[s].includes(m[s])) out[s] = m[s];
  }
  return out;
}
// CC-125: ChipCAD default = CAD-standard 3-button mouse: Left-drag Box Select, Middle-drag Pan,
// Right-drag Orbit (short right-click = context menu), Shift+Middle-drag Orbit, Scroll Zoom.
const NAV_CC125_DEFAULT = { left: 'select', middle: 'pan', right: 'orbit', shiftMiddle: 'orbit', ctrlMiddle: 'zoom' };
const NAV_OLD_FUSION_PRESET = { left: 'select', middle: 'pan', right: 'context', shiftMiddle: 'orbit', ctrlMiddle: 'zoom' };
function navMapEquals(a, b) { return !!a && !!b && NAV_SLOTS.every(k => a[k] === b[k]); }
function normalizeNavPrefs(p) {
  const raw = p._savedRaw || null;
  if (p.navMap && typeof p.navMap === 'object') {
    p.navMap = sanitizeNavMap(p.navMap, NAV_CC125_DEFAULT);
    // CC-125: the untouched classic default (left-drag Pan) and the old forced-left-Pan upgrades
    // move to Left-drag Box Select. Anyone who changed Left Drag by hand had the legacy flag cleared.
    if (navMapEquals(p.navMap, NAV_LEGACY_CLASSIC) && p.navLegacyShiftLeftOrbit !== false) {
      p.navMap = { ...NAV_CC125_DEFAULT };
      p.navLegacyShiftLeftOrbit = false;
    } else if (p.navLegacyShiftLeftOrbit === true && p.navMap.left === 'pan') {
      p.navMap = { ...p.navMap, left: 'select' };
      p.navLegacyShiftLeftOrbit = false;
    }
    // CC-125: saved Fusion 360 preset had right = Context Menu only; right-drag now orbits
    if (p.navPreset === 'fusion' && navMapEquals(p.navMap, NAV_OLD_FUSION_PRESET)) p.navMap = { ...NAV_PRESETS.fusion };
    p.navPreset = (p.navPreset && (p.navPreset === 'custom' || NAV_PRESETS[p.navPreset]) && (p.navPreset === 'custom' || navMapMatchesPreset(p.navMap, p.navPreset)))
      ? p.navPreset : detectNavPreset(p.navMap);
  } else if (raw && (raw.mouseMode === 'sketchup' || raw.mouseMode === 'fusion')) {
    // Upgrade of a saved SketchUp / Fusion mouse choice: keep its middle-button behaviour,
    // Left-drag = Box Select, Right-drag = Orbit.
    p.navMap = { ...migrateLegacyMouseMode(raw.mouseMode), left: 'select' };
    p.navPreset = detectNavPreset(p.navMap);
    p.navLegacyShiftLeftOrbit = false;
  } else {
    p.navMap = { ...NAV_CC125_DEFAULT };
    p.navPreset = detectNavPreset(p.navMap);
    p.navLegacyShiftLeftOrbit = false;
  }
  delete p._savedRaw;
  p.invertScroll = !!p.invertScroll;
  return p;
}

function navActionForEvent(e) {
  const m = prefs.navMap || NAV_LEGACY_CLASSIC;
  if (e.button === 0) {
    if (e.shiftKey && prefs.navLegacyShiftLeftOrbit && m.left === 'pan') return 'orbit';
    return m.left; // select | orbit | pan
  }
  if (e.button === 1) {
    if (e.ctrlKey || e.metaKey) return m.ctrlMiddle;
    if (e.shiftKey) return m.shiftMiddle;
    return m.middle;
  }
  if (e.button === 2) return m.right; // context | orbit | pan | zoom
  return null;
}

function isCustomOrbitEvent(e) {
  return navActionForEvent(e) === 'orbit';
}

function applyMouseButtons() {
  // All camera drags are handled by ChipCAD's own nav drag (orbit / pan / zoom) below.
  controls.mouseButtons.LEFT = null;
  controls.mouseButtons.MIDDLE = null;
  controls.mouseButtons.RIGHT = null;
}

prefs = normalizeNavPrefs(prefs); // CC-91: resolve CAD preset / per-button mapping (incl. legacy mouseMode)

// Visual pivot dot shown while orbiting around a clicked point / object
const pivotDotGeom = new THREE.SphereGeometry(1, 16, 12);
const pivotDotMat = new THREE.MeshBasicMaterial({ color: 0x10b981, depthTest: false, transparent: true, opacity: 0.65 });
const orbitPivotDot = new THREE.Mesh(pivotDotGeom, pivotDotMat);
orbitPivotDot.renderOrder = 999;
orbitPivotDot.visible = false;
scene.add(orbitPivotDot);

let customOrbit = null; // { pivot: Vector3, lastX, lastY, pointerId }

const _groundPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
const _viewPlane = new THREE.Plane();

function getOrbitPivotForEvent(e) {
  // 1. Exact surface/corner hit on any part
  const hit = pickFaceAtEvent(e);
  if (hit && hit.point) return hit.point.clone();

  // 2. Exact point under the mouse on the Z=0 ground/grid plane
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1
  );
  raycaster.setFromCamera(ndc, camera);
  const gridPt = new THREE.Vector3();
  const camDist = camera.position.distanceTo(controls.target);
  if (raycaster.ray.intersectPlane(_groundPlane, gridPt)) {
    if (gridPt.distanceTo(camera.position) < Math.max(camDist * 8, 4000)) {
      return gridPt;
    }
  }

  // 3. Aimed at open sky: intersect a plane at current target depth right under the mouse
  const viewDir = camera.getWorldDirection(new THREE.Vector3());
  _viewPlane.setFromNormalAndCoplanarPoint(viewDir, controls.target);
  const skyPt = new THREE.Vector3();
  if (raycaster.ray.intersectPlane(_viewPlane, skyPt)) {
    return skyPt;
  }
  return controls.target.clone();
}

// CC-91: screen-space pan identical to OrbitControls' pan (screenSpacePanning = true)
function navPanByPixels(dx, dy) {
  const el = renderer.domElement;
  const h = el.clientHeight || 1;
  let targetDistance = camera.position.distanceTo(controls.target);
  targetDistance *= Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  camera.updateMatrixWorld();
  const move = new THREE.Vector3();
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
  const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
  move.addScaledVector(right, -(2 * dx * targetDistance / h));
  move.addScaledVector(up, 2 * dy * targetDistance / h);
  camera.position.add(move);
  controls.target.add(move);
}

// CC-91: drag-zoom (drag up = zoom in, drag down = zoom out), centred on the view target
function navZoomByPixels(dy) {
  if (!dy) return;
  const scale = Math.pow(0.95, Math.abs(dy) * 0.01 * 1.6);
  const k = dy > 0 ? 1 / scale : scale;
  const off = camera.position.clone().sub(controls.target);
  const d = off.length() * k;
  if (d < 0.5 || d > 60000) return;
  camera.position.copy(controls.target).add(off.multiplyScalar(k));
  controls.update();
}

renderer.domElement.addEventListener('pointerdown', (e) => {
  const navAction = navActionForEvent(e);
  if ((navAction === 'pan' || navAction === 'zoom') && controls.enabled !== false) {
    camAnim = null;
    customOrbit = { mode: navAction, pivot: null, lastX: e.clientX, lastY: e.clientY, pointerId: e.pointerId };
    if (e.button === 1) e.preventDefault(); // no middle-click autoscroll
    return;
  }
  if (navAction === 'orbit' && controls.enabled !== false) {
    camAnim = null;
    const pivot = getOrbitPivotForEvent(e);
    customOrbit = { mode: 'orbit', pivot, lastX: e.clientX, lastY: e.clientY, pointerId: e.pointerId };
    orbitPivotDot.position.copy(pivot);
    const dist = camera.position.distanceTo(pivot);
    const r = Math.max(dist * 0.0042, 0.25);
    orbitPivotDot.scale.setScalar(r);
    orbitPivotDot.visible = true;
    renderer.domElement.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  }
}, true);

window.addEventListener('pointermove', (e) => {
  if (!customOrbit) return;
  const dx = e.clientX - customOrbit.lastX;
  const dy = e.clientY - customOrbit.lastY;
  customOrbit.lastX = e.clientX;
  customOrbit.lastY = e.clientY;
  if (dx === 0 && dy === 0) return;
  if (customOrbit.mode === 'pan') { navPanByPixels(dx, dy); return; }
  if (customOrbit.mode === 'zoom') { navZoomByPixels(dy); return; }

  const pivot = customOrbit.pivot;
  const yaw = -dx * 0.0065;
  const pitch = -dy * 0.0065;

  const camOff = camera.position.clone().sub(pivot);
  const tgtOff = controls.target.clone().sub(pivot);

  // World-Z yaw
  const qYaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), yaw);
  camOff.applyQuaternion(qYaw);
  tgtOff.applyQuaternion(qYaw);

  // Camera-right pitch (clamped away from Z poles so it never flips)
  const forward = controls.target.clone().sub(camera.position).normalize();
  let right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 0, 1));
  if (right.lengthSq() < 1e-4) right.set(1, 0, 0);
  right.normalize();

  const dist = Math.max(camOff.length(), 1e-3);
  const curEl = Math.asin(THREE.MathUtils.clamp(camOff.z / dist, -0.999, 0.999));
  const nextEl = THREE.MathUtils.clamp(curEl - pitch, -Math.PI * 0.492, Math.PI * 0.492);
  const actualPitch = -(nextEl - curEl);

  const qPitch = new THREE.Quaternion().setFromAxisAngle(right, actualPitch);
  camOff.applyQuaternion(qPitch);
  tgtOff.applyQuaternion(qPitch);

  camera.position.copy(pivot).add(camOff);
  controls.target.copy(pivot).add(tgtOff);
  camera.up.set(0, 0, 1);
  camera.lookAt(controls.target);
});

window.addEventListener('pointerup', (e) => {
  if (customOrbit && e.pointerId === customOrbit.pointerId) {
    renderer.domElement.releasePointerCapture?.(e.pointerId);
    customOrbit = null;
    orbitPivotDot.visible = false;
  }
});

renderer.domElement.addEventListener('contextmenu', (e) => e.preventDefault());

// ---- SketchUp-style zoom-to-cursor (pins exact 3D cursor point at same screen pixel) ----
controls.enableZoom = false;
camera.near = 0.2;
camera.updateProjectionMatrix();
controls.minDistance = 0.5;
renderer.domElement.addEventListener('wheel', (e) => {
  if (dimEditRec && dimEditRec.editing) return; // dimension editor owns the wheel
  if (typeof numericInputUnderPointer === 'function' && numericInputUnderPointer(e)) return; // hover over a number field nudges that field
  e.preventDefault();
  let notches = e.deltaY;
  if (prefs.invertScroll) notches = -notches; // CC-91 Invert Scroll Zoom
  if (e.deltaMode === 1) notches *= 16;
  else if (e.deltaMode === 2) notches *= 100;
  const steps = Math.max(-4, Math.min(4, notches / 100)) || Math.sign(notches);
  if (!steps) return;

  // Always read fresh canvas bounding rect (accounts for toolbars/side panels).
  const rect = renderer.domElement.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerNdc, camera);

  // 1. Part meshes first, 2. Z=0 ground plane (guarded against grazing horizon hits),
  // 3. Fallback to view-perpendicular plane through controls.target.
  const camToTargetDist = Math.max(camera.position.distanceTo(controls.target), 1.0);
  const meshes = Array.from(partMeshes.values()).map(v => v.mesh);
  const hits = raycaster.intersectObjects(meshes, false);
  let hitPt = hits.length ? hits[0].point.clone() : null;
  if (!hitPt && Math.abs(raycaster.ray.direction.z) > 0.08) {
    const gp = new THREE.Vector3();
    if (raycaster.ray.intersectPlane(_groundPlane, gp)) {
      const gpDist = gp.distanceTo(camera.position);
      if (gpDist > 0.1 && gpDist < Math.max(camToTargetDist * 6, 4000)) {
        hitPt = gp;
      }
    }
  }
  if (!hitPt) {
    const viewDir = new THREE.Vector3();
    camera.getWorldDirection(viewDir);
    const fallbackPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(viewDir, controls.target);
    const fp = new THREE.Vector3();
    if (raycaster.ray.intersectPlane(fallbackPlane, fp)) hitPt = fp;
    else hitPt = raycaster.ray.at(camToTargetDist, new THREE.Vector3());
  }

  // Uniform radial scale around hitPt for BOTH camera.position and controls.target:
  // preserves camera orientation identically so hitPt stays pinned at the exact same screen pixel.
  const zoomIn = steps < 0;
  let k = zoomIn ? Math.pow(0.84, Math.abs(steps)) : Math.pow(1 / 0.84, Math.abs(steps));
  const distToHit = camera.position.distanceTo(hitPt);
  const newDistToHit = distToHit * k;
  if (zoomIn && newDistToHit < 0.5) k = Math.max(0.5 / Math.max(distToHit, 1e-6), 0.1);
  if (!zoomIn && newDistToHit > 60000) k = Math.min(60000 / Math.max(distToHit, 1e-6), 1.0);
  if (Math.abs(k - 1) < 1e-5) return;

  camera.position.sub(hitPt).multiplyScalar(k).add(hitPt);
  controls.target.sub(hitPt).multiplyScalar(k).add(hitPt);
  controls.update();
}, { passive: false });


// ---- Chamfered 3D Three.js ViewCube (6 faces + 8 flattened corners) with integrated X/Y/Z axes ----
const vcCanvas = document.getElementById('viewcube-canvas');
const vcRenderer = new THREE.WebGLRenderer({ canvas: vcCanvas, antialias: true, alpha: true });
vcRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
const VC_SIZE = 110; // CC-100: larger canvas leaves room for the X/Y/Z axes attached to the cube
vcRenderer.setSize(VC_SIZE, VC_SIZE, false);

const vcScene = new THREE.Scene();
const vcCamera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
const VC_CAM_DIST = 9.6; // keeps the cube ~the same on-screen size as before while leaving margin for the axes
vcCamera.up.set(0, 0, 1);
vcScene.add(new THREE.AmbientLight(0xffffff, 0.85));
const vcDir = new THREE.DirectionalLight(0xffffff, 0.45);
vcDir.position.set(3, -4, 5);
vcScene.add(vcDir);

const vcClickables = [];
const vcRaycaster = new THREE.Raycaster();
let vcHovered = null;

function makeFaceTex(label, bg = '#f8fafc', fg = '#1e293b') {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = fg;
  ctx.font = '800 28px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 64, 66);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Build a watertight truncated cube (t = 0.34): 6 labeled octagon faces + 8 flat triangular corners
(function buildChamferedViewCube() {
  const t = 0.34;
  const s = 1 - t;
  const edgeMat = new THREE.LineBasicMaterial({ color: 0x64748b });

  // Each face: label, viewDir, normal, uAxis (right on face), vAxis (up on face)
  const faceSpecs = [
    { label: 'FRONT',  dir: [0, -1, 0],  u: [1, 0, 0],  v: [0, 0, 1] },
    { label: 'BACK',   dir: [0, 1, 0],   u: [-1, 0, 0], v: [0, 0, 1] },
    { label: 'RIGHT',  dir: [1, 0, 0],   u: [0, 1, 0],  v: [0, 0, 1] },
    { label: 'LEFT',   dir: [-1, 0, 0],  u: [0, -1, 0], v: [0, 0, 1] },
    { label: 'TOP',    dir: [0, 0, 1],   u: [1, 0, 0],  v: [0, 1, 0] },
    { label: 'BOT',    dir: [0, 0, -1],  u: [1, 0, 0],  v: [0, -1, 0] },
  ];

  // Octagon 2D corners in (u, v) order CCW
  const oct2D = [
    [s, -1], [1, -s], [1, s], [s, 1],
    [-s, 1], [-1, s], [-1, -s], [-s, -1],
  ];

  for (const f of faceSpecs) {
    const n = new THREE.Vector3(...f.dir);
    const u = new THREE.Vector3(...f.u);
    const v = new THREE.Vector3(...f.v);
    const pts = oct2D.map(([a, b]) => n.clone().addScaledVector(u, a).addScaledVector(v, b));

    const pos = [];
    const uvs = [];
    for (let i = 1; i < pts.length - 1; i++) {
      for (const idx of [0, i, i + 1]) {
        pos.push(pts[idx].x, pts[idx].y, pts[idx].z);
        uvs.push((oct2D[idx][0] + 1) * 0.5, (oct2D[idx][1] + 1) * 0.5);
      }
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geom.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      map: makeFaceTex(f.label),
      roughness: 0.75,
      metalness: 0.05,
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.userData = { viewDir: f.dir, isCorner: false, baseColor: 0xffffff };
    vcScene.add(mesh);
    vcClickables.push(mesh);

    const loopPts = [...pts, pts[0]];
    const lineGeom = new THREE.BufferGeometry().setFromPoints(loopPts);
    vcScene.add(new THREE.Line(lineGeom, edgeMat));
  }

  // 8 flattened triangular corners at (±1, ±1, ±1)
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const p1 = new THREE.Vector3(sx, sy * s, sz);
        const p2 = new THREE.Vector3(sx * s, sy, sz);
        const p3 = new THREE.Vector3(sx, sy, sz * s);
        const want = new THREE.Vector3(sx, sy, sz);
        const triN = new THREE.Vector3().subVectors(p2, p1).cross(new THREE.Vector3().subVectors(p3, p1));
        const verts = triN.dot(want) >= 0 ? [p1, p2, p3] : [p1, p3, p2];

        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.Float32BufferAttribute(
          verts.flatMap(p => [p.x, p.y, p.z]), 3
        ));
        geom.computeVertexNormals();

        const mat = new THREE.MeshStandardMaterial({
          color: 0xdbeafe,
          roughness: 0.65,
          metalness: 0.05,
        });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.userData = { viewDir: [sx, sy, sz], isCorner: true, baseColor: 0xdbeafe };
        vcScene.add(mesh);
        vcClickables.push(mesh);

        const lineGeom = new THREE.BufferGeometry().setFromPoints([verts[0], verts[1], verts[2], verts[0]]);
        vcScene.add(new THREE.Line(lineGeom, edgeMat));
      }
    }
  }
})();


// CC-100: X (red) / Y (green) / Z (blue) axes integrated onto the ViewCube, Fusion/Inventor style.
// They start at the cube's lower-left-front corner (-X, -Y, -Z) and run outward along the three edges,
// so they rotate live in 3D with the cube. Drawn on top (depthTest off) with a contrast halo so they stay
// legible from every angle and in light and dark themes.
const vcAxesGroup = new THREE.Group();
const vcAxisLabels = [];
(function buildViewCubeAxes() {
  const O = new THREE.Vector3(-1.1, -1.1, -1.1);
  const LEN = 1.75;       // shaft end
  const HEAD = 0.34;      // arrow head length
  const LBL = 2.42;       // label centre distance from origin
  const specs = [
    { name: 'X', dir: new THREE.Vector3(1, 0, 0), color: '#ef4444', dark: '#f87171' },
    { name: 'Y', dir: new THREE.Vector3(0, 1, 0), color: '#22a34a', dark: '#4ade80' },
    { name: 'Z', dir: new THREE.Vector3(0, 0, 1), color: '#2563eb', dark: '#60a5fa' },
  ];
  const up = new THREE.Vector3(0, 1, 0);
  // small origin ball where the three axes meet
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.085, 16, 12),
    new THREE.MeshBasicMaterial({ color: 0x64748b, depthTest: false, transparent: true }));
  ball.position.copy(O);
  ball.renderOrder = 20;
  vcAxesGroup.add(ball);
  for (const sp of specs) {
    const q = new THREE.Quaternion().setFromUnitVectors(up, sp.dir);
    const isY = sp.name === 'Y';
    const len = isY ? 0.5 : LEN;
    const lbl = isY ? 0.95 : LBL;
    const mat = new THREE.MeshBasicMaterial({ color: sp.color, depthTest: false, transparent: true });
    const haloMat = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.9 });
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, LEN, 12), mat);
    shaft.quaternion.copy(q);
    shaft.scale.y = len / LEN;
    shaft.position.copy(O).addScaledVector(sp.dir, len / 2);
    const halo = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, LEN + 0.04, 12), haloMat);
    halo.quaternion.copy(q);
    halo.scale.y = (len + 0.04) / (LEN + 0.04);
    halo.position.copy(shaft.position);
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.15, HEAD, 16), mat);
    cone.quaternion.copy(q);
    cone.position.copy(O).addScaledVector(sp.dir, len + HEAD / 2);
    const coneHalo = new THREE.Mesh(new THREE.ConeGeometry(0.2, HEAD + 0.1, 16), haloMat);
    coneHalo.quaternion.copy(q);
    coneHalo.position.copy(O).addScaledVector(sp.dir, len + HEAD / 2 + 0.01);
    halo.renderOrder = 21; coneHalo.renderOrder = 21;
    shaft.renderOrder = 22; cone.renderOrder = 22;
    vcAxesGroup.add(halo, coneHalo, shaft, cone);

    const label = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, transparent: true }));
    // Y runs along the hidden left-bottom edge, so from the home view its tip projects onto the FRONT face:
    // stop the Y arrow + label sooner so the Y label sits just past the arrow on the left side of FRONT.
    label.position.copy(O).addScaledVector(sp.dir, lbl);
    if (isY) label.position.z -= 0.42; // drop the Y label below the FRONT lettering
    label.scale.set(0.56, 0.56, 1);
    label.renderOrder = 23;
    label.userData = { spec: sp };
    vcAxisLabels.push(label);
    vcAxesGroup.add(label);
  }
  vcScene.add(vcAxesGroup);
  paintViewCubeAxisLabels();
})();

function paintViewCubeAxisLabels() {
  const th = document.documentElement.getAttribute('data-theme') || 'light';
  const dark = th === 'dark' || th === 'slate-blue';
  for (const label of vcAxisLabels) {
    const sp = label.userData.spec;
    const c = document.createElement('canvas');
    c.width = 96; c.height = 96;
    const ctx = c.getContext('2d');
    ctx.font = '900 74px system-ui, -apple-system, Segoe UI, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 12;
    ctx.strokeStyle = dark ? 'rgba(15, 23, 42, 0.92)' : 'rgba(255, 255, 255, 0.95)';
    ctx.strokeText(sp.name, 48, 52);
    ctx.fillStyle = dark ? sp.dark : sp.color;
    ctx.fillText(sp.name, 48, 52);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    if (label.material.map) label.material.map.dispose();
    label.material.map = tex;
    label.material.needsUpdate = true;
  }
}
window.addEventListener('chipcad-theme', () => { paintViewCubeAxisLabels(); updateNavWidget(); });

function snapToDirection(dirArr) {
  const { center, radius } = sceneBounds();
  const dist = radius * 2.8;
  const d = new THREE.Vector3(...dirArr).normalize();
  // Avoid exact Z-pole lock for top/bottom
  if (Math.abs(d.x) < 1e-4 && Math.abs(d.y) < 1e-4) {
    d.set(0, -0.001, d.z > 0 ? 1 : -1).normalize();
  }
  animateCameraTo(center.clone().addScaledVector(d, dist), center, new THREE.Vector3(0, 0, 1));
}

function vcHitAt(e) {
  const rect = vcCanvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1
  );
  vcRaycaster.setFromCamera(ndc, vcCamera);
  const hits = vcRaycaster.intersectObjects(vcClickables, false);
  return hits.length ? hits[0].object : null;
}

vcCanvas.addEventListener('pointermove', (e) => {
  const hit = vcHitAt(e);
  if (vcHovered && vcHovered !== hit) {
    vcHovered.material.color.setHex(vcHovered.userData.baseColor);
  }
  vcHovered = hit;
  if (vcHovered) {
    vcHovered.material.color.setHex(0x60a5fa);
  }
});

vcCanvas.addEventListener('pointerleave', () => {
  if (vcHovered) {
    vcHovered.material.color.setHex(vcHovered.userData.baseColor);
    vcHovered = null;
  }
});

vcCanvas.addEventListener('click', (e) => {
  const hit = vcHitAt(e);
  if (hit && hit.userData.viewDir) {
    snapToDirection(hit.userData.viewDir);
  }
});

// CC-119: Click-and-drag the ViewCube to orbit the viewport (Fusion / SolidWorks style).
// Left pointerdown captures the pointer; once movement reaches >= 5px the drag orbits the camera
// around controls.target with the same orbit math as the viewport (world-Z yaw + camera-right pitch,
// clamped away from the poles). A release that moved < 5px is still a normal snap click on the
// face / edge / corner under the pointer; after a drag the click is swallowed so the camera stays
// exactly where it was dragged. Release / cancel / lost capture always end the drag.
const VC_DRAG_PX = 5;
let vcDrag = null; // { pointerId, startX, startY, lastX, lastY, dragged }
let vcSuppressClick = false;

function vcOrbitByPixels(dx, dy) {
  const pivot = controls.target;
  const yaw = -dx * 0.0065;
  const pitch = -dy * 0.0065;
  const camOff = camera.position.clone().sub(pivot);
  camOff.applyQuaternion(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), yaw));

  const forward = controls.target.clone().sub(camera.position).normalize();
  let right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 0, 1));
  if (right.lengthSq() < 1e-4) right.set(1, 0, 0);
  right.normalize();
  const dist = Math.max(camOff.length(), 1e-3);
  const curEl = Math.asin(THREE.MathUtils.clamp(camOff.z / dist, -0.999, 0.999));
  const nextEl = THREE.MathUtils.clamp(curEl - pitch, -Math.PI * 0.492, Math.PI * 0.492);
  camOff.applyQuaternion(new THREE.Quaternion().setFromAxisAngle(right, -(nextEl - curEl)));

  camera.position.copy(pivot).add(camOff);
  camera.up.set(0, 0, 1);
  camera.lookAt(controls.target);
}

function vcEndDrag(e) {
  if (!vcDrag) return;
  if (e && e.pointerId !== undefined && e.pointerId !== vcDrag.pointerId) return;
  const pid = vcDrag.pointerId;
  if (vcDrag.dragged) vcSuppressClick = true;
  vcDrag = null;
  vcCanvas.classList.remove('vc-dragging');
  document.body.classList.remove('vc-orbiting');
  try { if (vcCanvas.hasPointerCapture && vcCanvas.hasPointerCapture(pid)) vcCanvas.releasePointerCapture(pid); } catch (_) {}
}

vcCanvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || e.isPrimary === false) return;
  vcEndDrag(null);
  vcSuppressClick = false;
  vcDrag = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, lastX: e.clientX, lastY: e.clientY, dragged: false };
  try { vcCanvas.setPointerCapture(e.pointerId); } catch (_) {}
  e.preventDefault();
});

function vcDragMove(e) {
  if (!vcDrag || e.pointerId !== vcDrag.pointerId) return;
  if (e.pointerType === 'mouse' && e.buttons !== undefined && (e.buttons & 1) === 0) { vcEndDrag(e); return; } // button released unseen
  if (!vcDrag.dragged) {
    if (Math.hypot(e.clientX - vcDrag.startX, e.clientY - vcDrag.startY) < VC_DRAG_PX) return;
    vcDrag.dragged = true;
    camAnim = null; // stop any running snap animation
    vcCanvas.classList.add('vc-dragging');
    document.body.classList.add('vc-orbiting');
    // start from the pointerdown point so the full travel is applied
    vcDrag.lastX = vcDrag.startX;
    vcDrag.lastY = vcDrag.startY;
  }
  const dx = e.clientX - vcDrag.lastX;
  const dy = e.clientY - vcDrag.lastY;
  vcDrag.lastX = e.clientX;
  vcDrag.lastY = e.clientY;
  if (dx === 0 && dy === 0) return;
  camAnim = null;
  vcOrbitByPixels(dx, dy);
  updateNavWidget(); // ViewCube rotates live with the viewport
}
vcCanvas.addEventListener('pointermove', vcDragMove);
window.addEventListener('pointermove', vcDragMove, true);
window.addEventListener('pointerup', vcEndDrag, true);
window.addEventListener('pointercancel', vcEndDrag, true);
vcCanvas.addEventListener('lostpointercapture', vcEndDrag);
window.addEventListener('blur', () => vcEndDrag(null));

vcCanvas.addEventListener('click', (e) => {
  if (vcSuppressClick) {
    vcSuppressClick = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }
}, true);


function updateNavWidget() {
  // Sync chamfered ViewCube camera to main camera direction
  const viewDir = camera.position.clone().sub(controls.target);
  if (viewDir.lengthSq() < 1e-6) viewDir.set(1, -1, 1);
  viewDir.normalize();
  vcCamera.position.copy(viewDir).multiplyScalar(VC_CAM_DIST);
  vcCamera.up.copy(camera.up);
  vcCamera.lookAt(0, 0, 0);
  vcRenderer.render(vcScene, vcCamera);

}

// Smooth camera snap
let camAnim = null;
function animateCameraTo(pos, target, upVec = new THREE.Vector3(0, 0, 1)) {
  camAnim = {
    startPos: camera.position.clone(),
    endPos: pos.clone(),
    startTarget: controls.target.clone(),
    endTarget: target.clone(),
    startUp: camera.up.clone(),
    endUp: upVec.clone().normalize(),
    t: 0,
  };
}

function sceneBounds() {
  const box = new THREE.Box3();
  const pt = new THREE.Vector3();
  for (const entry of partMeshes.values()) {
    if (!entry.mesh.visible) continue;
    if (entry.positions && entry.positions.length >= 3) {
      for (let i = 0; i < entry.positions.length; i += 3) {
        pt.set(entry.positions[i], entry.positions[i + 1], entry.positions[i + 2]);
        box.expandByPoint(pt);
      }
    } else {
      entry.mesh.updateWorldMatrix(true, false);
      box.expandByObject(entry.mesh);
    }
  }
  // Fit must frame loose sketch faces and tape guides, not only solid parts.
  if (typeof drawnSketches !== 'undefined') {
    for (const sk of drawnSketches) {
      if (!sk || sk.hidden) continue;
      if (sk.closed || sk.kind === 'rect' || sk.kind === 'circle' || sk.kind === 'polygon') {
        const uv = sampleSketchOutlineUV(sk) || [];
        for (const [u, v] of uv) box.expandByPoint(uvToWorld(sk, u, v, 0));
      } else if (Array.isArray(sk.worldPoints)) {
        for (const p of sk.worldPoints) box.expandByPoint(asVec3(p));
      }
    }
  }
  if (typeof constructionGuides !== 'undefined') {
    for (const g of constructionGuides) {
      if (g && g.origin) box.expandByPoint(g.origin);
    }
  }
  if (box.isEmpty()) {
    box.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(100, 60, 20));
  }
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);
  const radius = Math.max(size.length() * 0.5, 25);
  return { box, center, size, radius };
}

function fitDistanceForDirection(box, center, dirVec) {
  const dir = dirVec.clone().normalize();
  const worldUp = new THREE.Vector3(0, 0, 1);
  let right = new THREE.Vector3().crossVectors(worldUp, dir);
  if (right.lengthSq() < 1e-5) right.set(1, 0, 0);
  right.normalize();
  const camUp = new THREE.Vector3().crossVectors(dir, right).normalize();

  const corners = [
    new THREE.Vector3(box.min.x, box.min.y, box.min.z),
    new THREE.Vector3(box.min.x, box.min.y, box.max.z),
    new THREE.Vector3(box.min.x, box.max.y, box.min.z),
    new THREE.Vector3(box.min.x, box.max.y, box.max.z),
    new THREE.Vector3(box.max.x, box.min.y, box.min.z),
    new THREE.Vector3(box.max.x, box.min.y, box.max.z),
    new THREE.Vector3(box.max.x, box.max.y, box.min.z),
    new THREE.Vector3(box.max.x, box.max.y, box.max.z),
  ];

  let maxRight = 10, maxUp = 10, maxDepth = 0;
  for (const c of corners) {
    const rel = c.sub(center);
    maxRight = Math.max(maxRight, Math.abs(rel.dot(right)));
    maxUp = Math.max(maxUp, Math.abs(rel.dot(camUp)));
    maxDepth = Math.max(maxDepth, rel.dot(dir));
  }

  const vHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5);
  const aspect = Math.max(camera.aspect || 1, 0.25);
  const hHalf = vHalf * aspect;
  const fill = 0.78; // leave clean breathing room on every side
  return Math.max(maxUp / (vHalf * fill), maxRight / (hHalf * fill)) + maxDepth;
}

let customHome = null;
try {
  const raw = localStorage.getItem('chipcad_home_v1');
  if (raw) customHome = JSON.parse(raw);
} catch (_) {}

function saveCurrentAsHome() {
  customHome = {
    pos: camera.position.toArray(),
    target: controls.target.toArray(),
    up: camera.up.toArray(),
  };
  try { localStorage.setItem('chipcad_home_v1', JSON.stringify(customHome)); } catch (_) {}
  showToast('Home view saved!');
}

function resetCustomHome() {
  customHome = null;
  try { localStorage.removeItem('chipcad_home_v1'); } catch (_) {}
  showToast('Home view reset to default');
}

// CC-139: Home frames the full visible model from a front-right-above isometric (+X, -Y, +Z, Z up),
// centred on the model bounding box. A saved custom Home keeps its viewing direction, but is
// re-centred and re-fitted to the current model so it never lands in a corner or underneath.
function goHomeView() {
  const { box, center, radius } = sceneBounds();
  const upZ = new THREE.Vector3(0, 0, 1);
  let dir = new THREE.Vector3(0.72, -0.78, 0.62);
  if (customHome && customHome.pos && customHome.target) {
    const d = new THREE.Vector3(...customHome.pos).sub(new THREE.Vector3(...customHome.target));
    if (d.lengthSq() > 1e-6 && d.z > 0.05 * d.length() && d.y < 0 && d.x > 0) dir = d;
  }
  dir.normalize();
  let dist = radius * 2.8;
  try {
    const fd = fitDistanceForDirection(box, center, dir);
    if (Number.isFinite(fd) && fd > 0) dist = fd;
  } catch (_) {}
  animateCameraTo(center.clone().addScaledVector(dir, dist), center, upZ);
}

function snapView(kind) {
  const { center, radius } = sceneBounds();
  const dist = radius * 2.8;
  const upZ = new THREE.Vector3(0, 0, 1);
  switch (kind) {
    case 'home':
      if (isoState.active && isoBounds([...isoState.keep])) {
        isoZoomExtents(true); // Home while isolated: isometric Zoom Extents of the isolated part
      } else {
        goHomeView();
      }
      break;
    case 'front':
      animateCameraTo(center.clone().add(new THREE.Vector3(0, -dist, 0)), center, upZ);
      break;
    case 'back':
      animateCameraTo(center.clone().add(new THREE.Vector3(0, dist, 0)), center, upZ);
      break;
    case 'right':
      animateCameraTo(center.clone().add(new THREE.Vector3(dist, 0, 0)), center, upZ);
      break;
    case 'left':
      animateCameraTo(center.clone().add(new THREE.Vector3(-dist, 0, 0)), center, upZ);
      break;
    case 'top':
      animateCameraTo(center.clone().add(new THREE.Vector3(0, -0.001, dist)), center, upZ);
      break;
    case 'bottom':
      animateCameraTo(center.clone().add(new THREE.Vector3(0, -0.001, -dist)), center, upZ);
      break;
  }
}

let smartFitState = null; // { partKey, target: THREE.Vector3, dist: number }

function fitView() {
  smartFitState = null;
  if (isoState.active && isoBounds([...isoState.keep])) { isoZoomExtents(false); syncFitButtonTitle(); return; }
  const { box, center } = sceneBounds();
  const dir = camera.position.clone().sub(controls.target);
  if (dir.lengthSq() < 1e-4) dir.set(0.72, -0.78, 0.62);
  dir.normalize();
  const dist = fitDistanceForDirection(box, center, dir);
  syncCameraClip(box);
  animateCameraTo(center.clone().addScaledVector(dir, dist), center, new THREE.Vector3(0, 0, 1));
  syncFitButtonTitle();
}

function syncCameraClip(box) {
  let span = 1000;
  try {
    const b = box || sceneBounds().box;
    const size = new THREE.Vector3();
    b.getSize(size);
    span = Math.max(size.length(), 1000);
  } catch (_) {}
  const dist = camera.position.distanceTo(controls.target);
  const far = Math.max(500000, span * 12, dist * 12);
  if (Math.abs(camera.far - far) > 1) {
    camera.far = far;
    camera.near = Math.min(camera.near || 0.2, Math.max(0.05, far / 1e6));
    camera.updateProjectionMatrix();
  }
}

function setCameraProjection(mode) {
  const next = mode === 'parallel' ? 'parallel' : 'perspective';
  if (next === cameraProjection && ((next === 'parallel') === !!camera.isOrthographicCamera)) return cameraProjection;
  const aspect = Math.max(camera.aspect || (viewportEl.clientWidth / Math.max(1, viewportEl.clientHeight)) || 1, 0.25);
  const dist = Math.max(camera.position.distanceTo(controls.target), 10);
  const pos = camera.position.clone();
  const quat = camera.quaternion.clone();
  const up = camera.up.clone();
  if (next === 'parallel') {
    const halfH = Math.tan(THREE.MathUtils.degToRad(19)) * dist;
    const halfW = halfH * aspect;
    camera = new THREE.OrthographicCamera(-halfW, halfW, halfH, -halfH, 0.2, camera.far || 500000);
  } else {
    camera = new THREE.PerspectiveCamera(38, aspect, 0.2, camera.far || 500000);
  }
  camera.position.copy(pos);
  camera.quaternion.copy(quat);
  camera.up.copy(up);
  cameraProjection = next;
  controls.object = camera;
  syncCameraClip();
  camera.updateProjectionMatrix();
  try { localStorage.setItem('chipcad.cameraProjection', next); } catch (_) {}
  return cameraProjection;
}

function getSmartFitSelectedPartIds() {
  const isVis = (id) => {
    const en = partMeshes.get(id);
    return !!(en && en.mesh && en.mesh.visible);
  };
  if (hierGroupSel && hierGroupSel.size > 0) {
    const vis = [...hierGroupSel].filter(isVis);
    if (vis.length) return vis;
  }
  const cand =
    (selectedPartId && isVis(selectedPartId) && selectedPartId) ||
    (selectedFace?.partId && isVis(selectedFace.partId) && selectedFace.partId) ||
    (selectedFaces?.[0]?.partId && isVis(selectedFaces[0].partId) && selectedFaces[0].partId) ||
    (selectedEdges?.[0]?.partId && isVis(selectedEdges[0].partId) && selectedEdges[0].partId) ||
    (selectedVertex?.partId && isVis(selectedVertex.partId) && selectedVertex.partId) ||
    null;
  return cand ? [cand] : [];
}

function fitCameraToBoundingBox(box, want = 0.60, focus = null) {
  const size = new THREE.Vector3();
  box.getSize(size);
  const minExt = Math.max(size.length() * 0.08, 1);
  if (size.x < minExt) box.expandByVector(new THREE.Vector3((minExt - size.x) / 2, 0, 0));
  if (size.y < minExt) box.expandByVector(new THREE.Vector3(0, (minExt - size.y) / 2, 0));
  if (size.z < minExt) box.expandByVector(new THREE.Vector3(0, 0, (minExt - size.z) / 2));
  const center = new THREE.Vector3();
  box.getCenter(center);
  if (focus) center.lerp(focus, 0.35);
  const dir = camera.position.clone().sub(controls.target);
  if (dir.lengthSq() < 1e-4) dir.set(0.72, -0.78, 0.62);
  dir.normalize();
  const corners = [];
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) corners.push(new THREE.Vector3(x, y, z));
  const probe = camera.clone();
  const coverage = (dist) => {
    probe.position.copy(center).addScaledVector(dir, dist);
    probe.up.set(0, 0, 1);
    probe.lookAt(center);
    probe.updateMatrixWorld(true);
    probe.updateProjectionMatrix();
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const c of corners) {
      const v = c.clone().project(probe);
      minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x);
      minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y);
    }
    return Math.max((maxX - minX) / 2, (maxY - minY) / 2);
  };
  let lo = 0.5, hi = Math.max(1000, camera.position.distanceTo(center) * 4, size.length() * 40);
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2;
    if (coverage(mid) > want) lo = mid; else hi = mid;
  }
  const dist = Math.max((lo + hi) / 2, controls.minDistance + 0.1);
  animateCameraTo(center.clone().addScaledVector(dir, dist), center, new THREE.Vector3(0, 0, 1));
  return { center, dist };
}

function isSmartFitCurrentlyFramed(partKey, sizeLen) {
  if (!smartFitState || smartFitState.partKey !== partKey) return false;
  const curTarget = camAnim ? camAnim.toTarget : controls.target;
  const curPos = camAnim ? camAnim.toPos : camera.position;
  const curDist = curPos.distanceTo(curTarget);
  const tgtTol = Math.max(10, sizeLen * 0.18);
  const distRatio = curDist / Math.max(smartFitState.dist, 1e-3);
  return curTarget.distanceTo(smartFitState.target) <= tgtTol && distRatio >= 0.75 && distRatio <= 1.30;
}

function smartFitView() {
  const ids = getSmartFitSelectedPartIds();
  if (!ids.length) {
    fitView();
    return;
  }
  const box = new THREE.Box3();
  for (const id of ids) {
    const en = partMeshes.get(id);
    if (en && en.mesh) {
      en.mesh.updateWorldMatrix(true, false);
      box.expandByObject(en.mesh);
    }
  }
  if (box.isEmpty()) {
    fitView();
    return;
  }
  const partKey = ids.slice().sort().join(',');
  const size = new THREE.Vector3();
  box.getSize(size);
  if (isSmartFitCurrentlyFramed(partKey, size.length())) {
    fitView();
    return;
  }
  const res = fitCameraToBoundingBox(box, 0.60);
  smartFitState = { partKey, target: res.center.clone(), dist: res.dist };
  syncFitButtonTitle();
}

function syncFitButtonTitle() {
  const bf = document.getElementById('btn-fit');
  if (!bf) return;
  const hk = (window.ChipCADHotkeys && typeof window.ChipCADHotkeys.labelFor === 'function')
    ? window.ChipCADHotkeys.labelFor('view_fit')
    : 'Shift+Z';
  const hkSuffix = hk ? ' (' + hk + ')' : '';
  const ids = getSmartFitSelectedPartIds();
  if (!ids.length) {
    smartFitState = null;
    bf.title = 'Zoom to Fit All' + hkSuffix;
    return;
  }
  const partKey = ids.slice().sort().join(',');
  if (smartFitState && smartFitState.partKey !== partKey) {
    smartFitState = null;
  }
  if (ids.length === 1) {
    const part = appState?.parts?.find(p => p.id === ids[0]);
    const label = part?.name || ids[0];
    if (smartFitState && smartFitState.partKey === partKey) {
      bf.title = 'Zoom to Fit All' + hkSuffix + ' · Click to zoom back out from ' + label;
    } else {
      bf.title = 'Zoom to Selected (' + label + ')' + hkSuffix;
    }
  } else {
    if (smartFitState && smartFitState.partKey === partKey) {
      bf.title = 'Zoom to Fit All' + hkSuffix + ' · Click to zoom back out';
    } else {
      bf.title = 'Zoom to Selected (' + ids.length + ' parts)' + hkSuffix;
    }
  }
}


// ---- Interactive 3D Push/Pull Arrow Gizmo (Green = Pull Out, Red = Push In) ----
const ppGizmoGroup = new THREE.Group();
ppGizmoGroup.visible = false;
ppGizmoGroup.renderOrder = 950;
scene.add(ppGizmoGroup);

const ppGizmoHandles = [];


(function buildPushPullGizmo() {
  const mkMat = (hex, opacity = 0.92) => new THREE.MeshBasicMaterial({
    color: hex, depthTest: false, transparent: true, opacity,
  });

  function makeArrow(dirSign, hex) {
    const g = new THREE.Group();
    const mat = mkMat(hex);
    // CC-72: sleek precision CAD handles — slim shaft, small sharp cone
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.019, 0.62, 16), mat);
    shaft.position.y = dirSign * 0.34;
    shaft.renderOrder = 950;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.058, 0.24, 24), mat);
    cone.position.y = dirSign * 0.77;
    if (dirSign < 0) cone.rotation.x = Math.PI;
    cone.renderOrder = 951;
    const hitCyl = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.24, 1.15, 10),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    hitCyl.position.y = dirSign * 0.48;
    hitCyl.userData = { ppArrowDir: dirSign };
    shaft.userData = { ppArrowDir: dirSign };
    cone.userData = { ppArrowDir: dirSign };
    g.add(shaft, cone, hitCyl);
    ppGizmoHandles.push(shaft, cone, hitCyl);
    return g;
  }

  ppGizmoGroup.add(makeArrow(+1, 0x10b981));
  ppGizmoGroup.add(makeArrow(-1, 0xef4444));
})();

// ---- Procedural Material Library (Canvas Three.js Textures) ----
const MATERIAL_DEFS = [
  { id: 'cherry',        name: 'Red Cherry', kind: 'wood', base: '#9B4435', grain: '#5E2018', rough: 0.46, metal: 0.02 },
  { id: 'maple',         name: 'Maple',       kind: 'wood',    base: '#e5c69b', grain: '#c79d68', rough: 0.52, metal: 0.02 },
  { id: 'pine',          name: 'Pine',       kind: 'wood', base: '#E8C98E', grain: '#B07E3C', rough: 0.60, metal: 0.02 },
  { id: 'walnut',        name: 'Walnut',      kind: 'wood',    base: '#5c3c28', grain: '#3a2214', rough: 0.50, metal: 0.03 },
  { id: 'oak',           name: 'Oak',         kind: 'wood',    base: '#c5985b', grain: '#9b6e35', rough: 0.56, metal: 0.02 },
  { id: 'plywood',       name: 'Birch Ply',   kind: 'wood',    base: '#ebd8b7', grain: '#d3b88c', rough: 0.58, metal: 0.02 },
  { id: 'mdf',           name: 'MDF',         kind: 'speckle', base: '#bfa37c', grain: '#a48760', rough: 0.78, metal: 0.0 },
  { id: 'aluminum',      name: 'Aluminum',    kind: 'metal',   base: '#cfd6de', grain: '#aeb8c4', rough: 0.26, metal: 0.75 },
  { id: 'steel',         name: 'Steel',       kind: 'metal',   base: '#8d96a0', grain: '#6a737d', rough: 0.30, metal: 0.85 },
  { id: 'plastic_black', name: 'Black ABS',   kind: 'solid',   base: '#23272e', grain: '#1a1d22', rough: 0.42, metal: 0.06 },
  { id: 'acrylic_clear', name: 'Clear Acrylic', kind: 'acrylic', base: '#d8f1ff', grain: '#ffffff', rough: 0.08, metal: 0.1, opacity: 0.38 },
];

const materialTextureCache = new Map();
const materialPreviewDataUrls = new Map();

function buildProceduralTexture(def) {
  if (materialTextureCache.has(def.id)) return materialTextureCache.get(def.id);
  const c = document.createElement('canvas');
  c.width = 256; c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = def.base;
  ctx.fillRect(0, 0, 256, 256);

  if (def.kind === 'wood') {
    for (let y = 0; y < 256; y += 2) {
      const wave = Math.sin(y * 0.09) * 10 + Math.sin(y * 0.03) * 18;
      ctx.strokeStyle = def.grain;
      ctx.globalAlpha = 0.14 + 0.14 * Math.abs(Math.sin(y * 0.21));
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (let x = 0; x <= 256; x += 16) {
        const yy = y + Math.sin((x + wave) * 0.04) * 3.5;
        if (x === 0) ctx.moveTo(x, yy); else ctx.lineTo(x, yy);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  } else if (def.kind === 'metal') {
    for (let y = 0; y < 256; y += 1) {
      ctx.fillStyle = y % 2 === 0 ? def.grain : '#ffffff';
      ctx.globalAlpha = 0.06 + (Math.sin(y * 1.7) * 0.5 + 0.5) * 0.07;
      ctx.fillRect(0, y, 256, 1);
    }
    ctx.globalAlpha = 1;
  } else if (def.kind === 'speckle') {
    for (let i = 0; i < 1800; i++) {
      const x = (i * 73) % 256;
      const y = (i * 137) % 256;
      ctx.fillStyle = i % 3 === 0 ? def.grain : '#d2ba96';
      ctx.globalAlpha = 0.28;
      ctx.fillRect(x, y, 2, 2);
    }
    ctx.globalAlpha = 1;
  } else if (def.kind === 'acrylic') {
    const grad = ctx.createLinearGradient(0, 0, 256, 256);
    grad.addColorStop(0, '#eef9ff');
    grad.addColorStop(0.5, '#c4e8fb');
    grad.addColorStop(1, '#e6f7ff');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
  }

  materialPreviewDataUrls.set(def.id, c.toDataURL('image/png'));
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  materialTextureCache.set(def.id, tex);
  return tex;
}

MATERIAL_DEFS.forEach(buildProceduralTexture);

function featureEdgePositions(positions, indices) {
  if (!positions || !indices || indices.length < 3) return [];
  const weld = new Map();
  const remap = new Array(Math.floor(positions.length / 3));
  for (let i = 0; i < remap.length; i++) {
    const key = `${Math.round(positions[i * 3] * 1000)},${Math.round(positions[i * 3 + 1] * 1000)},${Math.round(positions[i * 3 + 2] * 1000)}`;
    if (!weld.has(key)) weld.set(key, i);
    remap[i] = weld.get(key);
  }
  const triCount = Math.floor(indices.length / 3);
  const normals = [];
  const edgeTris = new Map();
  const normalOf = (t) => {
    const ia = indices[t * 3], ib = indices[t * 3 + 1], ic = indices[t * 3 + 2];
    const ax = positions[ia * 3], ay = positions[ia * 3 + 1], az = positions[ia * 3 + 2];
    const bx = positions[ib * 3] - ax, by = positions[ib * 3 + 1] - ay, bz = positions[ib * 3 + 2] - az;
    const cx = positions[ic * 3] - ax, cy = positions[ic * 3 + 1] - ay, cz = positions[ic * 3 + 2] - az;
    const nx = by * cz - bz * cy, ny = bz * cx - bx * cz, nz = bx * cy - by * cx;
    const len = Math.hypot(nx, ny, nz) || 1;
    return [nx / len, ny / len, nz / len];
  };
  for (let t = 0; t < triCount; t++) {
    normals[t] = normalOf(t);
    const ids = [remap[indices[t * 3]], remap[indices[t * 3 + 1]], remap[indices[t * 3 + 2]]];
    for (let e = 0; e < 3; e++) {
      const a = ids[e], b = ids[(e + 1) % 3];
      const key = a < b ? a + ':' + b : b + ':' + a;
      if (!edgeTris.has(key)) edgeTris.set(key, []);
      edgeTris.get(key).push(t);
    }
  }
  const cosLimit = Math.cos(20 * Math.PI / 180);
  const out = [];
  for (const [key, tris] of edgeTris) {
    let keep = tris.length === 1;
    if (!keep) {
      const n0 = normals[tris[0]];
      keep = tris.slice(1).some((ti) => {
        const n1 = normals[ti];
        return Math.abs(n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2]) < cosLimit;
      });
    }
    if (!keep) continue;
    const [a, b] = key.split(':').map(Number);
    out.push(
      positions[a * 3], positions[a * 3 + 1], positions[a * 3 + 2],
      positions[b * 3], positions[b * 3 + 1], positions[b * 3 + 2],
    );
  }
  return out;
}

function makeFeatureEdgeLines(part, meshDto) {
  const edges = featureEdgePositions(meshDto.positions, meshDto.indices);
  if (edges.length < 6) return null;
  const eGeom = new THREE.BufferGeometry();
  eGeom.setAttribute('position', new THREE.Float32BufferAttribute(edges, 3));
  const eMat = new THREE.LineBasicMaterial({
    color: 0x0d1117,
    transparent: true,
    opacity: 0.92,
    depthTest: true,
    clippingPlanes: activeClippingPlanes,
  });
  const edgesObj = new THREE.LineSegments(eGeom, eMat);
  edgesObj.visible = prefs.showEdges;
  edgesObj.renderOrder = 3;
  return edgesObj;
}

function makePartMeshWithGroups(wgGeom, part, m) {
  const baseMat = makePartMaterial(part);
  if (m && Array.isArray(m.groups) && m.groups.length > 0) {
    wgGeom.clearGroups();
    const mats = [baseMat];
    for (const g of m.groups) {
      if (!g || !g.count) continue;
      if (!g.color) {
        wgGeom.addGroup(g.start, g.count, 0);
      } else {
        const inlayMat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(g.color),
          roughness: 0.55,
          metalness: 0.05,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
          clippingPlanes: activeClippingPlanes,
          side: THREE.DoubleSide,
        });
        const mi = mats.length;
        mats.push(inlayMat);
        wgGeom.addGroup(g.start, g.count, mi);
      }
    }
    return new THREE.Mesh(wgGeom, mats);
  }
  return new THREE.Mesh(wgGeom, baseMat);
}

function makePartMaterial(part) {
  // CC-141: wood grain finishes (explicit wood material, or auto grain on cabinet wood-tone colours)
  const wgFinish = WoodGrain.resolveWoodFinish(part, prefs.displayMode);
  if (wgFinish) {
    return WoodGrain.makeWoodMaterial(part, wgFinish, {
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
      clippingPlanes: activeClippingPlanes,
      side: THREE.DoubleSide,
    });
  }
  const matDef = prefs.displayMode === 'materials' && part.material
    ? MATERIAL_DEFS.find(m => m.id === part.material)
    : null;

  if (matDef) {
    const tex = buildProceduralTexture(matDef);
    const isTrans = matDef.opacity !== undefined && matDef.opacity < 1;
    return new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ffffff'),
      map: tex,
      roughness: matDef.rough,
      metalness: matDef.metal,
      transparent: isTrans,
      opacity: isTrans ? matDef.opacity : 1.0,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
      clippingPlanes: activeClippingPlanes,
      side: THREE.DoubleSide,
    });
  }

  return new THREE.MeshStandardMaterial({
    color: new THREE.Color(part.color || NEUTRAL_GRAY),
    roughness: 0.42,
    metalness: 0.08,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
    clippingPlanes: activeClippingPlanes,
    side: THREE.DoubleSide,
  });
}

// ---- CC-141: per-part grain direction ----
// The server's Part model has no grain field, so grain_direction is kept on the client part
// object AND mirrored into scene_meta.grainDirections ({partId: mode}) which is saved inside
// the .chipcad project. Missing / 'auto' = Auto (Length).
function cc141GrainStore() {
  const m = appState && appState.scene_meta && appState.scene_meta.grainDirections;
  return (m && typeof m === 'object') ? m : {};
}
function cc141GrainMode(part) {
  if (!part) return 'auto';
  const v = part.grain_direction || cc141GrainStore()[part.id] || 'auto';
  return WoodGrain.normalizeMode(v);
}
function cc141HydrateGrain() {
  if (!appState || !Array.isArray(appState.parts)) return;
  const store = cc141GrainStore();
  for (const p of appState.parts) p.grain_direction = WoodGrain.normalizeMode(p.grain_direction || store[p.id] || 'auto');
}
function cc141SaveGrainMeta() {
  if (!appState) return;
  const cur = (appState.scene_meta && typeof appState.scene_meta === 'object') ? { ...appState.scene_meta } : {};
  const out = {};
  for (const p of appState.parts) {
    const m = WoodGrain.normalizeMode(p.grain_direction);
    if (m !== 'auto') out[p.id] = m;
  }
  if (Object.keys(out).length) cur.grainDirections = out; else delete cur.grainDirections;
  appState.scene_meta = cur;
  fetch('/api/scene/meta', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cur) }).catch(() => {});
}

// Re-map grain UVs in place on a part's current mesh (and live previews of it).
function cc141RemapPartGrain(partId) {
  const part = appState?.parts.find(p => p.id === partId);
  if (!part) return;
  const mode = cc141GrainMode(part);
  const entry = partMeshes.get(partId);
  const meshes = [];
  if (entry && entry.mesh) meshes.push(entry.mesh);
  scene.traverse(o => { if (o.isMesh && o.geometry && o.geometry.userData && o.geometry.userData.grain && o.geometry.userData.grain.partId === partId && !meshes.includes(o)) meshes.push(o); });
  for (const mesh of meshes) {
    const g = mesh.geometry;
    if (g.userData.grain) { WoodGrain.mapGrainUVs(g, mode); continue; }
    if (!WoodGrain.resolveWoodFinish(part, prefs.displayMode)) continue;
    g.userData.triFaces = (entry && entry.triFaces) || null;
    const ng = WoodGrain.applyGrainUVs(g, part, mode);
    if (ng !== g) { mesh.geometry = ng; g.dispose(); }
  }
}

function cc141SetGrain(partId, mode) {
  const part = appState?.parts.find(p => p.id === partId);
  if (!part) return;
  part.grain_direction = WoodGrain.normalizeMode(mode);
  cc141SaveGrainMeta();
  const entry = partMeshes.get(partId);
  if (entry && entry.mesh && !WoodGrain.isWoodMaterialInstance(entry.mesh.material)) {
    // part had no wood look yet (e.g. preview) -> rebuild fully
    rebuildScene();
  } else {
    cc141RemapPartGrain(partId);
  }
  cc141SyncGrainUi();
}

function cc141GrainLabel(part) {
  const mode = cc141GrainMode(part);
  const entry = partMeshes.get(part.id);
  const ext = entry && entry.mesh && entry.mesh.geometry.userData.grain ? entry.mesh.geometry.userData.grain.extents.size : null;
  if (mode === 'auto' && ext) return 'Auto → Along ' + WoodGrain.autoAxisName(ext);
  const md = WoodGrain.GRAIN_MODES.find(m => m.id === mode);
  return md ? md.name : 'Auto (Length)';
}

function cc141SyncGrainUi() {
  const sel = document.getElementById('insp-grain');
  if (!sel) return;
  const part = appState?.parts.find(p => p.id === selectedPartId);
  if (!part) return;
  sel.value = cc141GrainMode(part);
  const hint = document.getElementById('insp-grain-hint');
  if (hint) hint.textContent = cc141GrainLabel(part);
}

function cc141InjectGrainControl() {
  const row = inspectorEl && inspectorEl.querySelector('.insp-mat-row');
  if (!row) return;
  const part = appState?.parts.find(p => p.id === selectedPartId);
  if (!part) return;
  const old = document.getElementById('insp-grain-row');
  if (old) old.remove();
  const finish = WoodGrain.resolveWoodFinish(part, prefs.displayMode);
  const wrap = document.createElement('div');
  wrap.id = 'insp-grain-row';
  wrap.style.cssText = 'display:flex;align-items:center;gap:8px;margin-top:6px;flex-wrap:wrap;';
  const lab = document.createElement('label');
  lab.htmlFor = 'insp-grain';
  lab.textContent = 'Grain';
  lab.style.cssText = 'font-size:12px;font-weight:600;min-width:44px;';
  const sel = document.createElement('select');
  sel.id = 'insp-grain';
  sel.title = 'Wood grain direction for this part';
  sel.style.cssText = 'flex:1 1 120px;min-width:0;max-width:100%;font-size:12px;padding:3px 6px;border-radius:6px;border:1px solid #cbd5e1;background:var(--panel-bg, #fff);color:inherit;';
  for (const m of WoodGrain.GRAIN_MODES) {
    const o = document.createElement('option');
    o.value = m.id; o.textContent = m.name; o.title = m.title;
    sel.appendChild(o);
  }
  sel.value = cc141GrainMode(part);
  sel.disabled = !finish;
  sel.onchange = () => cc141SetGrain(part.id, sel.value);
  const hint = document.createElement('span');
  hint.id = 'insp-grain-hint';
  hint.style.cssText = 'font-size:11px;color:#64748b;flex-basis:100%;padding-left:52px;';
  if (finish) {
    const sp = WoodGrain.WOOD_SPECIES[finish.species];
    hint.textContent = cc141GrainLabel(part) + (sp ? ' · ' + sp.name : '');
  } else {
    hint.textContent = 'No wood finish on this part';
    sel.title = 'Grain applies to wood finishes (assign a wood material or a wood-tone colour)';
  }
  wrap.append(lab, sel, hint);
  row.insertAdjacentElement('afterend', wrap);
}

// CC-141: for wood parts, convert to a triangle soup with grain-oriented UVs (+ end-grain attribute).
function cc141ApplyWoodUVs(geom, part, triFaces) {
  if (!part || !WoodGrain.resolveWoodFinish(part, prefs.displayMode)) return geom;
  try {
    geom.userData.triFaces = triFaces || null;
    const g = WoodGrain.applyGrainUVs(geom, part, cc141GrainMode(part));
    if (g !== geom) geom.dispose();
    return g;
  } catch (err) {
    console.warn('wood grain UV mapping failed', err);
    return geom;
  }
}

function computeBoxProjectUVs(posArr, normArr) {
  const count = posArr.length / 3;
  const uvs = new Float32Array(count * 2);
  const scale = 1 / 120;
  for (let i = 0; i < count; i++) {
    const x = posArr[i * 3], y = posArr[i * 3 + 1], z = posArr[i * 3 + 2];
    const nx = Math.abs(normArr[i * 3] || 0);
    const ny = Math.abs(normArr[i * 3 + 1] || 0);
    const nz = Math.abs(normArr[i * 3 + 2] || 1);
    if (nz >= nx && nz >= ny) {
      uvs[i * 2] = x * scale; uvs[i * 2 + 1] = y * scale;
    } else if (nx >= ny) {
      uvs[i * 2] = y * scale; uvs[i * 2 + 1] = z * scale;
    } else {
      uvs[i * 2] = x * scale; uvs[i * 2 + 1] = z * scale;
    }
  }
  return uvs;
}

// ---- Tool Visual Groups ----
const sketchGroup = new THREE.Group();
scene.add(sketchGroup);
const guidesGroup = new THREE.Group();
scene.add(guidesGroup);
const dimsGroup = new THREE.Group();
scene.add(dimsGroup);
const liveDrawDimGroup = new THREE.Group();
liveDrawDimGroup.name = 'live-draw-dims';
scene.add(liveDrawDimGroup);
const toolPreviewGroup = new THREE.Group();
scene.add(toolPreviewGroup);

const snapDotMesh = new THREE.Mesh(
  new THREE.SphereGeometry(1, 14, 14),
  new THREE.MeshBasicMaterial({ color: 0x22c55e, depthTest: false })
);
snapDotMesh.visible = false;
snapDotMesh.renderOrder = 990;
scene.add(snapDotMesh);

let constructionGuides = [];
let placedDims = [];
let nextLocalId = 1;

// ---- Snap / Inference Engine ----
let snapEndpoints = [];
let snapSegments = [];
let snapFaceCenters = []; // { pos, partId, faceIndex }

// ---- v0.1.5a: Unified Inference Engine, Sub-Entity Selection & Persistent Offset Split Loops ----
const faceSplitGroup = new THREE.Group();
faceSplitGroup.name = 'face-split-loops';
scene.add(faceSplitGroup);

let faceSplitLoops = [];       // [{ id, partId, faceIndex, planeOrigin, uAxis, vAxis, normal, outerPoints, innerPoints, distMm }]
let splitLoopUndoStack = [];
let splitLoopRedoStack = [];
let selectedEdges = [];        // [{ partId, edgeKey, a, b, isSplitLoop, splitId }]
let selectedVertex = null;     // CC-66: { partId, point: Vector3, key } corner selection
let selectedFaces = [];        // [{ partId, faceIndex, face, splitLoop?, splitRegion? }]
let hoveredSubEntity = null;   // { kind: 'vertex'|'edge'|'face', ... }
let lastSelectClick = null;    // { time, x, y, count, partId, faceIndex, edgeKey }
let inferenceEngine = null;

function ensureInferenceEngine() {
  if (inferenceEngine || !window.SketchUpInference) return inferenceEngine;
  inferenceEngine = window.SketchUpInference.createEngine({
    THREE,
    scene,
    camera,
    renderer,
    viewportEl,
    snapBadgeEl,
    raycaster,
    getPartMeshes: () => partMeshes,
    getAppState: () => appState,
    getDrawnSketches: () => (typeof drawnSketches !== 'undefined' ? drawnSketches : []),
    getFaceSplitLoops: () => faceSplitLoops,
    getGuides: () => (typeof constructionGuides !== 'undefined' ? constructionGuides : []),
    getPrefs: () => prefs,
    pickFaceAtEvent: (ev) => pickFaceAtEvent(ev),
    pickDrawnSketchAtEvent: (ev) => pickDrawnSketchAtEvent(ev), // CC-133
    uvToWorld: (sk, u, v, lift) => (typeof uvToWorld === 'function' ? uvToWorld(sk, u, v, lift) : sk.planeOrigin.clone().addScaledVector(sk.uAxis, u).addScaledVector(sk.vAxis, v)),
    sampleSketchOutlineUV: (sk) => sampleSketchOutlineUV(sk),
  });
  return inferenceEngine;
}

function pointInPoly2D(u, v, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect = ((yi > v) !== (yj > v)) && (u < ((xj - xi) * (v - yi)) / (yj - yi + 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function getSplitLoopsForFace(partId, faceIndex) {
  return faceSplitLoops.filter(l => l.partId === partId && l.faceIndex === faceIndex);
}

function pickSplitRegionOnFace(hit) {
  if (!hit || !hit.point) return null;
  const loops = getSplitLoopsForFace(hit.partId, hit.faceIndex);
  if (!loops.length) return null;
  const sorted = loops.slice().sort((a, b) => Math.abs(signedArea2D(a.innerPoints)) - Math.abs(signedArea2D(b.innerPoints)));
  for (const loop of sorted) {
    const rel = hit.point.clone().sub(loop.planeOrigin);
    const u = rel.dot(loop.uAxis);
    const v = rel.dot(loop.vAxis);
    if (pointInPoly2D(u, v, loop.innerPoints)) {
      return { region: 'inner', loop };
    }
  }
  return { region: 'outer', loop: sorted[sorted.length - 1] };
}

function renderFaceSplitLoops() {
  clearGroup(faceSplitGroup);
  for (const loop of faceSplitLoops) {
    if (!partMeshes.has(loop.partId)) continue;
    const pts3 = loop.innerPoints.map(([u, v]) =>
      loop.planeOrigin.clone()
        .addScaledVector(loop.uAxis, u)
        .addScaledVector(loop.vAxis, v)
        .addScaledVector(loop.normal, 0.16)
    );
    if (pts3.length >= 3) pts3.push(pts3[0].clone());
    const ln = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(pts3),
      new THREE.LineBasicMaterial({ color: 0x0f172a, depthTest: true })
    );
    ln.renderOrder = 915;
    ln.userData.splitId = loop.id;
    faceSplitGroup.add(ln);
  }
}

function cloneSplitLoops(arr) {
  return arr.map(l => ({
    ...l,
    planeOrigin: l.planeOrigin.clone(),
    uAxis: l.uAxis.clone(),
    vAxis: l.vAxis.clone(),
    normal: l.normal.clone(),
    outerPoints: l.outerPoints.map(p => [p[0], p[1]]),
    innerPoints: l.innerPoints.map(p => [p[0], p[1]]),
  }));
}

function commitOffsetSplitLoop(src, newPts, distMm) {
  splitLoopUndoStack.push(cloneSplitLoops(faceSplitLoops));
  if (splitLoopUndoStack.length > 40) splitLoopUndoStack.shift();
  splitLoopRedoStack = [];

  const outerPts = sampleSketchOutlineUV(src);
  const loop = {
    id: 'split_' + (nextLocalId++),
    partId: src.targetPartId || null,
    faceIndex: src.faceIndex != null ? src.faceIndex : null,
    planeOrigin: src.planeOrigin.clone(),
    uAxis: src.uAxis.clone(),
    vAxis: src.vAxis.clone(),
    normal: src.normal.clone(),
    outerPoints: outerPts.map(p => [p[0], p[1]]),
    innerPoints: newPts.map(p => [p[0], p[1]]),
    distMm,
  };
  faceSplitLoops.push(loop);
  // CC-221: Persist offset profile in drawnSketches & record Offset in Scene History
  drawnSketches.push({
    id: 'sk_' + (nextLocalId++),
    kind: 'polygon',
    closed: true,
    planeOrigin: src.planeOrigin.clone(),
    uAxis: src.uAxis.clone(),
    vAxis: src.vAxis.clone(),
    normal: src.normal.clone(),
    targetPartId: src.targetPartId || null,
    points: newPts.map(p => [p[0], p[1]]),
  });
  selectedFace = null;
  selectedFaces = [];
  renderFaceSplitLoops();
  renderDrawnSketches();
  rebuildSnapCache();
  refreshHighlights();
  if (window.ChipCADInteract) window.ChipCADInteract.applyAllTransforms();
  clearGroup(sketchGroup);
  clearGroup(toolPreviewGroup);
  setDragReadout(null);
  commitClientScene('offset', 'Offset');
  showToast('Offset profile created (' + (distMm >= 0 ? '+' : '') + fmtLenUnit(distMm) + ')');
  return loop;
}

function buildSplitRegionOverlay(loop, region, colorHex, opacity) {
  if (!loop) return null;
  const outer = loop.outerPoints;
  const inner = loop.innerPoints;
  if (!inner || inner.length < 3) return null;
  const shape = new THREE.Shape();
  if (region === 'inner') {
    shape.moveTo(inner[0][0], inner[0][1]);
    for (let i = 1; i < inner.length; i++) shape.lineTo(inner[i][0], inner[i][1]);
    shape.closePath();
  } else {
    if (!outer || outer.length < 3) return null;
    shape.moveTo(outer[0][0], outer[0][1]);
    for (let i = 1; i < outer.length; i++) shape.lineTo(outer[i][0], outer[i][1]);
    shape.closePath();
    const hole = new THREE.Path();
    hole.moveTo(inner[0][0], inner[0][1]);
    for (let i = 1; i < inner.length; i++) hole.lineTo(inner[i][0], inner[i][1]);
    hole.closePath();
    shape.holes.push(hole);
  }
  const geom2d = new THREE.ShapeGeometry(shape);
  const posAttr = geom2d.getAttribute('position');
  const pos3 = new Float32Array(posAttr.count * 3);
  for (let i = 0; i < posAttr.count; i++) {
    const u = posAttr.getX(i), v = posAttr.getY(i);
    const p = loop.planeOrigin.clone()
      .addScaledVector(loop.uAxis, u)
      .addScaledVector(loop.vAxis, v)
      .addScaledVector(loop.normal, 0.22);
    pos3[i * 3] = p.x; pos3[i * 3 + 1] = p.y; pos3[i * 3 + 2] = p.z;
  }
  geom2d.setAttribute('position', new THREE.BufferAttribute(pos3, 3));
  geom2d.computeVertexNormals();
  const mat = new THREE.MeshBasicMaterial({
    color: colorHex,
    transparent: true,
    opacity,
    side: THREE.DoubleSide,
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  return new THREE.Mesh(geom2d, mat);
}

function buildVertexMarker(p, colorHex, scale = 1) {
  // CC-72: crisp, precise corner dot (was ~2x larger and obscured nearby edges)
  const r = Math.max(camera.position.distanceTo(p) * 0.0036, 0.45) * scale;
  const m = new THREE.Mesh(
    new THREE.SphereGeometry(r, 18, 14),
    new THREE.MeshBasicMaterial({ color: colorHex, depthTest: false, transparent: true, opacity: 0.95 })
  );
  m.position.copy(p);
  m.renderOrder = 962;
  const ring = new THREE.Mesh(
    new THREE.SphereGeometry(r * 1.3, 18, 14),
    new THREE.MeshBasicMaterial({ color: 0x0f172a, depthTest: false, transparent: true, opacity: 0.55 })
  );
  ring.position.copy(p);
  ring.renderOrder = 961;
  const g = new THREE.Group();
  g.add(ring); g.add(m);
  return g;
}

function screenSpaceRadius(at, px) {
  const dist = camera.position.distanceTo(at);
  const vFov = (camera.fov || 45) * Math.PI / 180;
  const h = Math.max(1, renderer.domElement.clientHeight || 800);
  return Math.max(0.02, (2 * Math.tan(vFov / 2) * dist / h) * px);
}

function buildEdgeHighlight(a, b, colorHex, thick = 1) {
  const grp = new THREE.Group();
  const dir = b.clone().sub(a);
  const len = dir.length();
  if (len < 1e-4) return grp;
  const mid = a.clone().add(b).multiplyScalar(0.5);
  const rad = screenSpaceRadius(mid, 1.75 * thick);
  const cylGeom = new THREE.CylinderGeometry(rad, rad, len, 6, 1, false);
  const cylMat = new THREE.MeshBasicMaterial({ color: colorHex, depthTest: false, transparent: true, opacity: 0.92 });
  const mesh = new THREE.Mesh(cylGeom, cylMat);
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().divideScalar(len));
  mesh.renderOrder = 955;
  grp.add(mesh);
  return grp;
}

function rebuildSnapCache() {
  const eng = ensureInferenceEngine();
  if (eng) {
    const cache = eng.rebuildCache();
    snapEndpoints = cache.endpoints;
    snapSegments = cache.segments;
    snapFaceCenters = cache.centers.filter(c => c.kind === 'face_center');
    return;
  }
  snapEndpoints = [];
  snapSegments = [];
  snapFaceCenters = [];
  const seen = new Set();
  for (const [partId, entry] of partMeshes.entries()) {
    if (!entry.edges || !entry.edges.geometry) continue;
    const arr = entry.edges.geometry.getAttribute('position')?.array;
    if (!arr) continue;
    for (let i = 0; i < arr.length; i += 6) {
      const a = new THREE.Vector3(arr[i], arr[i + 1], arr[i + 2]);
      const b = new THREE.Vector3(arr[i + 3], arr[i + 4], arr[i + 5]);
      if (a.distanceToSquared(b) < 1e-4) continue;
      const mid = a.clone().add(b).multiplyScalar(0.5);
      snapSegments.push({ a, b, mid, partId });
      for (const p of [a, b]) {
        const k = `${partId}:${Math.round(p.x * 10)},${Math.round(p.y * 10)},${Math.round(p.z * 10)}`;
        if (!seen.has(k)) {
          seen.add(k);
          snapEndpoints.push({ pos: p, partId });
        }
      }
    }
  }
  // Face centers: centroid of each planar B-rep face (projected onto the face plane).
  if (appState) {
    for (const part of appState.parts) {
      if (!partShown(part) || !partMeshes.has(part.id)) continue;
      for (const f of part.faces || []) {
        if (!f.normal || !f.centroid) continue;
        snapFaceCenters.push({
          pos: new THREE.Vector3(f.centroid[0], f.centroid[1], f.centroid[2]),
          partId: part.id,
          faceIndex: f.index,
        });
      }
    }
  }
}

function projectToScreen(vec3) {
  const rect = renderer.domElement.getBoundingClientRect();
  const v = vec3.clone().project(camera);
  if (v.z > 1) return null;
  return {
    x: (v.x * 0.5 + 0.5) * rect.width,
    y: (-v.y * 0.5 + 0.5) * rect.height,
    ndcZ: v.z,
  };
}

// Closest point between two lines if they (nearly) intersect, else null.
function lineLineClosest(p1, d1, p2, d2) {
  const w0 = p1.clone().sub(p2);
  const a = d1.dot(d1), b = d1.dot(d2), c = d2.dot(d2);
  const d = d1.dot(w0), e = d2.dot(w0);
  const den = a * c - b * b;
  if (Math.abs(den) < 1e-9) return null;
  const s = (b * e - c * d) / den;
  const t = (a * e - b * d) / den;
  const c1 = p1.clone().addScaledVector(d1, s);
  const c2 = p2.clone().addScaledVector(d2, t);
  if (c1.distanceTo(c2) > 0.05) return null;
  return c1.add(c2).multiplyScalar(0.5);
}

function closestPointOnSegment(p, a, b) {
  const ab = b.clone().sub(a);
  const lenSq = ab.lengthSq();
  if (lenSq < 1e-8) return a.clone();
  const t = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / lenSq));
  return a.clone().addScaledVector(ab, t);
}

function rayIntersectPlane(e, planeOrigin, planeNormal) {
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1
  );
  raycaster.setFromCamera(ndc, camera);
  const pl = new THREE.Plane().setFromNormalAndCoplanarPoint(planeNormal, planeOrigin);
  const out = new THREE.Vector3();
  return raycaster.ray.intersectPlane(pl, out) ? out : null;
}

function makePlaneBasis(normalArr) {
  const n = new THREE.Vector3(normalArr[0], normalArr[1], normalArr[2]).normalize();
  const ref = Math.abs(n.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(ref, n).normalize();
  if (Math.abs(n.z) > 0.999) {
    u.set(1, 0, 0);
  }
  const v = new THREE.Vector3().crossVectors(n, u).normalize();
  return { u, v, n };
}

// v0.1.4c: magnetic world-Origin (0,0,0) snap + ground axis (X: y=0 / Y: x=0) inference.
const ORIGIN_SNAP_PX = 16;
const AXIS_SNAP_PX = 10;
function originAxisSnap(e, mx, my, planeOrigin, planeNormal, hitFace) {
  let pO = null, pN = null;
  if (planeOrigin && planeNormal) { pO = planeOrigin; pN = planeNormal; }
  else if (hitFace && hitFace.face && hitFace.face.normal) {
    pN = new THREE.Vector3(...hitFace.face.normal);
    pO = hitFace.point ? hitFace.point.clone() : new THREE.Vector3(...(hitFace.face.centroid || [0, 0, 0]));
  }
  const onPlane = (pt) => {
    if (!pO || !pN) return Math.abs(pt.z) < 1e-6;
    const n = pN.clone().normalize();
    return Math.abs(pt.clone().sub(pO).dot(n)) < 0.05;
  };
  const origin = new THREE.Vector3(0, 0, 0);
  if (onPlane(origin)) {
    const sc = projectToScreen(origin);
    if (sc && Math.hypot(sc.x - mx, sc.y - my) <= ORIGIN_SNAP_PX) {
      return { pos: origin, kind: 'origin', label: 'Origin', color: 0x111827, partId: null, faceHit: hitFace || null };
    }
  }
  const groundActive = (!pN) || (Math.abs(Math.abs(pN.clone().normalize().z) - 1) < 1e-3 && (!pO || Math.abs(pO.z) < 1e-6));
  if (!groundActive) return null;
  const gp = rayIntersectPlane(e, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 1));
  if (!gp) return null;
  const cands = [
    { pos: new THREE.Vector3(gp.x, 0, 0), label: 'On Red Axis', color: 0xef4444 },
    { pos: new THREE.Vector3(0, gp.y, 0), label: 'On Green Axis', color: 0x22c55e },
  ];
  let best = null, bd = AXIS_SNAP_PX;
  for (const c of cands) {
    const sc = projectToScreen(c.pos);
    if (!sc) continue;
    const d = Math.hypot(sc.x - mx, sc.y - my);
    if (d < bd) { bd = d; best = c; }
  }
  if (best) return { pos: best.pos, kind: 'axis', label: best.label, color: best.color, partId: null, faceHit: hitFace || null };
  return null;
}


function snapPartExcluded(partId, opts) {
  if (!partId || !opts) return false;
  if (opts.excludePartId && partId === opts.excludePartId) return true;
  const ids = opts.excludePartIds;
  if (!ids) return false;
  if (typeof ids.has === 'function') return ids.has(partId);
  return Array.isArray(ids) && ids.includes(partId);
}

function findSnap(e, opts = {}) {
  const eng = ensureInferenceEngine();
  if (eng) return eng.snap(e, opts);
  const rect = renderer.domElement.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  const pxTol = opts.pxTol || 13;
  const excludePartId = opts.excludePartId || null;

  {
    let hf = null;
    if (!(opts.planeOrigin && opts.planeNormal)) {
      const fh0 = pickFaceAtEvent(e);
      if (fh0 && !snapPartExcluded(fh0.partId, opts)) hf = fh0;
    }
    const o = originAxisSnap(e, mx, my, opts.planeOrigin, opts.planeNormal, hf);
    if (o && o.kind === 'origin') return o;
  }

  let best = null;
  let bestDist = pxTol;
  // Guide intersections and guide reference/origin points
  const guidePts = [];
  for (let i = 0; i < constructionGuides.length; i++) {
    const g = constructionGuides[i];
    guidePts.push({ pos: g.origin, label: 'Guide Point' });
    if (g.refPt) guidePts.push({ pos: g.refPt, label: 'Guide Point' });
    for (let j = i + 1; j < constructionGuides.length; j++) {
      const h = constructionGuides[j];
      const ix = lineLineClosest(g.origin, g.dir, h.origin, h.dir);
      if (ix) guidePts.push({ pos: ix, label: 'Guide Intersection' });
    }
  }
  for (const gp of guidePts) {
    const sc = projectToScreen(gp.pos);
    if (!sc) continue;
    const d = Math.hypot(sc.x - mx, sc.y - my);
    if (d < bestDist) {
      bestDist = d;
      best = { pos: gp.pos.clone(), kind: 'guide_point', label: gp.label === 'Guide Intersection' ? 'Guide Intersection' : 'Guide', color: 0xd946ef, partId: null };
    }
  }
  if (best) return best;

  bestDist = pxTol;
  for (const ep of snapEndpoints) {
    if (snapPartExcluded(ep.partId, opts)) continue;
    const sc = projectToScreen(ep.pos);
    if (!sc) continue;
    const d = Math.hypot(sc.x - mx, sc.y - my);
    if (d < bestDist) {
      bestDist = d;
      best = { pos: ep.pos.clone(), kind: 'endpoint', label: 'Endpoint', color: 0x22c55e, partId: ep.partId };
    }
  }
  if (best) return best;

  // Face Center: generous radius so hovering near the middle of a face locks to its center.
  const centerTol = opts.centerPxTol || Math.max(pxTol + 7, 20);
  bestDist = centerTol;
  for (const fc of snapFaceCenters) {
    if (snapPartExcluded(fc.partId, opts)) continue;
    const sc = projectToScreen(fc.pos);
    if (!sc) continue;
    const d = Math.hypot(sc.x - mx, sc.y - my);
    if (d < bestDist) {
      bestDist = d;
      best = { pos: fc.pos.clone(), kind: 'face_center', label: 'Face Center', color: 0xd946ef, partId: fc.partId, faceIndex: fc.faceIndex };
    }
  }
  if (best) return best;

  bestDist = pxTol;
  for (const seg of snapSegments) {
    if (snapPartExcluded(seg.partId, opts)) continue;
    const sc = projectToScreen(seg.mid);
    if (!sc) continue;
    const d = Math.hypot(sc.x - mx, sc.y - my);
    if (d < bestDist) {
      bestDist = d;
      best = { pos: seg.mid.clone(), kind: 'midpoint', label: 'Midpoint', color: 0x06b6d4, partId: seg.partId, seg };
    }
  }
  if (best) return best;

  let surfacePt = null;
  let hitFace = null;
  if (opts.planeOrigin && opts.planeNormal) {
    surfacePt = rayIntersectPlane(e, opts.planeOrigin, opts.planeNormal);
  } else {
    const faceHit = pickFaceAtEvent(e);
    if (faceHit && !snapPartExcluded(faceHit.partId, opts)) {
      hitFace = faceHit;
      surfacePt = faceHit.point.clone();
    } else {
      surfacePt = rayIntersectPlane(e, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 1));
    }
  }

  if (surfacePt) {
    let bestSegDist = Infinity;
    let bestSegPt = null;
    let bestSeg = null;
    for (const seg of snapSegments) {
      if (snapPartExcluded(seg.partId, opts)) continue;
      const cp = closestPointOnSegment(surfacePt, seg.a, seg.b);
      const sc = projectToScreen(cp);
      if (!sc) continue;
      const pd = Math.hypot(sc.x - mx, sc.y - my);
      if (pd < pxTol && pd < bestSegDist) {
        bestSegDist = pd;
        bestSegPt = cp;
        bestSeg = seg;
      }
    }
    if (bestSegPt) {
      return {
        pos: bestSegPt,
        kind: 'edge',
        label: 'On Edge',
        color: 0xef4444,
        partId: bestSeg.partId,
        seg: bestSeg,
        faceHit: hitFace,
      };
    }

    for (const g of constructionGuides) {
      const t = surfacePt.clone().sub(g.origin).dot(g.dir);
      const cp = g.origin.clone().addScaledVector(g.dir, t);
      const sc = projectToScreen(cp);
      if (sc && Math.hypot(sc.x - mx, sc.y - my) < pxTol) {
        return { pos: cp, kind: 'guide', label: 'On Guide', color: 0xd946ef, faceHit: hitFace };
      }
    }

    {
      const ax = originAxisSnap(e, mx, my, opts.planeOrigin, opts.planeNormal, hitFace);
      if (ax && ax.kind === 'axis') return ax;
    }

    if (!e.altKey) {
      const step = prefs.units === 'in' ? 3.175 : 1.0;
      if (!hitFace && !opts.planeNormal) {
        surfacePt.x = Math.round(surfacePt.x / step) * step;
        surfacePt.y = Math.round(surfacePt.y / step) * step;
        surfacePt.z = 0;
      }
    }
    return {
      pos: surfacePt,
      kind: hitFace ? 'face' : 'ground',
      label: hitFace ? 'On Face' : 'Ground',
      color: 0x3b82f6,
      partId: hitFace?.partId || null,
      faceHit: hitFace,
    };
  }
  return null;
}

function showSnapVisual(snap, e, extra = null) {
  const eng = ensureInferenceEngine();
  if (eng) {
    snapDotMesh.visible = false;
    eng.renderVisuals(snap, e, extra);
    return;
  }
  if (!snap) {
    snapDotMesh.visible = false;
    snapBadgeEl.classList.add('hidden');
    return;
  }
  snapDotMesh.position.copy(snap.pos);
  snapDotMesh.material.color.setHex(snap.color);
  const d = Math.max(camera.position.distanceTo(snap.pos), 20);
  snapDotMesh.scale.setScalar(d * 0.0085);
  snapDotMesh.visible = true;

  if (snap.kind !== 'ground' && snap.kind !== 'face' && e) {
    const rect = viewportEl.getBoundingClientRect();
    snapBadgeEl.textContent = snap.label;
    snapBadgeEl.style.left = `${e.clientX - rect.left}px`;
    snapBadgeEl.style.top = `${e.clientY - rect.top}px`;
    snapBadgeEl.classList.remove('hidden');
  } else {
    snapBadgeEl.classList.add('hidden');
  }
}

function setDragReadout(text, e, modeClass = '') {
  if (!text) {
    dragReadoutEl.classList.add('hidden');
    return;
  }
  dragReadoutEl.textContent = text;
  dragReadoutEl.className = 'drag-readout' + (modeClass ? ' ' + modeClass : '');
  if (e) {
    const rect = viewportEl.getBoundingClientRect();
    dragReadoutEl.style.left = `${e.clientX - rect.left}px`;
    dragReadoutEl.style.top = `${e.clientY - rect.top}px`;
  }
  dragReadoutEl.classList.remove('hidden');
}

// ---- Push / Pull Gizmo & Drag (Faces AND Drawn Sketches!) ----
const ppDragBadge = document.createElement('div');
ppDragBadge.style.cssText = 'position:fixed;pointer-events:none;z-index:100;padding:4px 9px;border-radius:999px;font-size:12px;font-weight:700;color:#fff;box-shadow:0 4px 14px rgba(0,0,0,0.28);display:none;';
document.body.appendChild(ppDragBadge);

let ppPreviewMesh = null;
let ppDrag = null;

function clearPpPreview() {
  if (ppPreviewMesh) {
    scene.remove(ppPreviewMesh);
    const disposeObj = (o) => {
      o.geometry?.dispose();
      if (Array.isArray(o.material)) o.material.forEach(m => m?.dispose());
      else o.material?.dispose();
    };
    disposeObj(ppPreviewMesh);
    ppPreviewMesh.traverse?.((o) => { if (o !== ppPreviewMesh) disposeObj(o); });
    ppPreviewMesh = null;
  }
  if (typeof clearPpBrepPreview === 'function') clearPpBrepPreview();
  ppDragBadge.style.display = 'none';
}

function sampleSketchOutlineUV(sk) {
  if (!sk) return [];
  if (sk.kind === 'rect') {
    return [[sk.uMin, sk.vMin], [sk.uMax, sk.vMin], [sk.uMax, sk.vMax], [sk.uMin, sk.vMax]];
  }
  if (sk.kind === 'circle') {
    const pts = [];
    const steps = 96;
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      pts.push([sk.u + Math.cos(a) * sk.radius, sk.v + Math.sin(a) * sk.radius]);
    }
    return pts;
  }
  if (sk.kind === 'arc') {
    const pts = [];
    const steps = 96;
    for (let i = 0; i <= steps; i++) {
      const a = sk.start + sk.sweep * (i / steps);
      pts.push([sk.center[0] + sk.radius * Math.cos(a), sk.center[1] + sk.radius * Math.sin(a)]);
    }
    return pts;
  }
  if (sk.kind === 'split_ring') {
    return (sk.outerPoints || []).slice();
  }
  if (sk.kind === 'polygon' || sk.kind === 'polyline') {
    return (sk.points || []).slice();
  }
  if (sk.kind === 'profile') {
    const pts = [];
    for (const seg of (sk.segments || [])) {
      if (seg.kind === 'line') {
        pts.push(seg.a);
      } else if (seg.kind === 'arc') {
        const steps = Math.max(12, Math.ceil(Math.abs(seg.sweep) / (Math.PI / 36)));
        for (let i = 0; i < steps; i++) {
          const a = seg.start + seg.sweep * (i / steps);
          pts.push([seg.center[0] + seg.radius * Math.cos(a), seg.center[1] + seg.radius * Math.sin(a)]);
        }
      } else if (seg.kind === 'cubic') {
        for (let i = 0; i < 24; i++) {
          const t = i / 24, u = 1 - t;
          pts.push([
            u*u*u*seg.p0[0] + 3*u*u*t*seg.p1[0] + 3*u*t*t*seg.p2[0] + t*t*t*seg.p3[0],
            u*u*u*seg.p0[1] + 3*u*u*t*seg.p1[1] + 3*u*t*t*seg.p2[1] + t*t*t*seg.p3[1],
          ]);
        }
      }
    }
    return pts;
  }
  return [];
}

function sketchCentroidUV(sk) {
  if (sk.kind === 'rect') return [(sk.uMin + sk.uMax) * 0.5, (sk.vMin + sk.vMax) * 0.5];
  if (sk.kind === 'circle') return [sk.u, sk.v];
  if (sk.kind === 'arc') return [sk.center[0], sk.center[1]];
  const pts = sampleSketchOutlineUV(sk);
  if (!pts.length) return [0, 0];
  let su = 0, sv = 0;
  for (const p of pts) { su += p[0]; sv += p[1]; }
  return [su / pts.length, sv / pts.length];
}

function pushPullFacePoint(partId, face, hitPoint) {
  const centroid = face && Array.isArray(face.centroid) ? face.centroid : null;
  if (!Array.isArray(hitPoint) || hitPoint.length < 3) return centroid;
  const part = appState?.parts?.find(p => p.id === partId);
  if (part && Array.isArray(part.bbox_min) && Array.isArray(part.bbox_max)) {
    const pad = 2;
    const inside = hitPoint[0] >= part.bbox_min[0] - pad && hitPoint[0] <= part.bbox_max[0] + pad
      && hitPoint[1] >= part.bbox_min[1] - pad && hitPoint[1] <= part.bbox_max[1] + pad
      && hitPoint[2] >= part.bbox_min[2] - pad && hitPoint[2] <= part.bbox_max[2] + pad;
    if (!inside && centroid) return centroid;
  }
  return hitPoint;
}

function faceNormalFromMesh(partId, faceIndex) {
  const entry = partMeshes.get(partId);
  if (!entry || !entry.triFaces || !entry.positions || !entry.indices) return null;
  for (let t = 0; t < entry.triFaces.length; t++) {
    if (entry.triFaces[t] !== faceIndex) continue;
    const ia = entry.indices[t * 3], ib = entry.indices[t * 3 + 1], ic = entry.indices[t * 3 + 2];
    const ax = entry.positions[ia * 3], ay = entry.positions[ia * 3 + 1], az = entry.positions[ia * 3 + 2];
    const bx = entry.positions[ib * 3] - ax, by = entry.positions[ib * 3 + 1] - ay, bz = entry.positions[ib * 3 + 2] - az;
    const cx = entry.positions[ic * 3] - ax, cy = entry.positions[ic * 3 + 1] - ay, cz = entry.positions[ic * 3 + 2] - az;
    const nx = by * cz - bz * cy, ny = bz * cx - bx * cz, nz = bx * cy - by * cx;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-8) return [nx / len, ny / len, nz / len];
  }
  return null;
}

function getActivePpTarget() {
  if (activeSketch) {
    const sk = activeSketch;
    const [cu, cv] = sketchCentroidUV(sk);
    const origin = sk.planeOrigin.clone()
      .addScaledVector(sk.uAxis, cu)
      .addScaledVector(sk.vAxis, cv);
    return { isSketch: true, origin, normal: sk.normal.clone(), sketch: sk };
  }
  if (activeTool === 'push_pull' && selectedFace && selectedFace.face) {
    if (!selectedFace.face.normal) selectedFace.face.normal = faceNormalFromMesh(selectedFace.partId, selectedFace.faceIndex);
    if (!selectedFace.face.normal) return null;
    const c = selectedFace.isRadialCylinder && selectedFace.hitPoint
      ? selectedFace.hitPoint
      : selectedFace.face.centroid;
    const n = selectedFace.face.normal;
    return {
      isSketch: false,
      origin: new THREE.Vector3(c[0], c[1], c[2]),
      normal: new THREE.Vector3(n[0], n[1], n[2]).normalize(),
      partId: selectedFace.partId,
      faceIndex: selectedFace.faceIndex,
      face: selectedFace.face,
      hitPoint: selectedFace.hitPoint || selectedFace.face.centroid,
      isRadialCylinder: !!selectedFace.isRadialCylinder,
      cylOrigin: selectedFace.cylOrigin || null,
      cylRadius: selectedFace.cylRadius || null,
    };
  }
  return null;
}

function updatePushPullGizmo() {
  const tgt = getActivePpTarget();
  if (tgt && (activeTool === 'push_pull' || activeSketch)) {
    ppGizmoGroup.position.copy(tgt.origin);
    if (ppDrag) {
      ppGizmoGroup.position.addScaledVector(tgt.normal, ppDrag.deltaMm);
    }
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), tgt.normal);
    ppGizmoGroup.quaternion.copy(q);
    const dist = Math.max(camera.position.distanceTo(ppGizmoGroup.position), 20);
    ppGizmoGroup.scale.setScalar(dist * 0.058); // CC-72: slightly smaller, refined handles
    ppGizmoGroup.visible = true;
  } else {
    ppGizmoGroup.visible = false;
  }
}

let ppDistPillEl = null;
let ppDistPillInput = null;
function ensurePpDistPill() {
  if (ppDistPillEl) return ppDistPillEl;
  ppDistPillEl = document.createElement('div');
  ppDistPillEl.id = 'pp-dist-pill';
  ppDistPillEl.className = 'pp-dist-pill hidden';
  ppDistPillInput = document.createElement('input');
  ppDistPillInput.id = 'pp-dist-pill-input';
  ppDistPillInput.type = 'text';
  ppDistPillInput.inputMode = 'decimal';
  ppDistPillInput.setAttribute('aria-label', 'Push/Pull distance');
  ppDistPillEl.appendChild(ppDistPillInput);
  (document.getElementById('overlay-layer') || document.body).appendChild(ppDistPillEl);
  ppDistPillEl.addEventListener('pointerdown', (e) => e.stopPropagation());
  ppDistPillInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      applyPpDistPill();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      ppCancelDrag(true);
    }
  });
  ppDistPillInput.addEventListener('input', () => {
    const d = parseLenMm(ppDistPillInput.value);
    if (!Number.isFinite(d)) return;
    if (!ppDrag) {
      const tgt = getActivePpTarget();
      if (tgt) ppStartWheelMode(tgt, null);
    }
    if (!ppDrag) return;
    ppDrag.deltaMm = d;
    ppDrag.wheelDeltaMm = d;
    ppDistInput.value = fmtLen(d);
    ppApplyDeltaToPreview(ppDrag, null, null);
  });
  return ppDistPillEl;
}

function hidePpDistPill() {
  if (ppDistPillEl) ppDistPillEl.classList.add('hidden');
}

function syncPpDistPill() {
  ensurePpDistPill();
  if (!ppDistPillInput) return;
  if (document.activeElement === ppDistPillInput) return;
  const mm = ppDrag ? ppDrag.deltaMm : 0;
  ppDistPillInput.value = fmtLen(mm);
}

function applyPpDistPill() {
  const raw = ppDistPillInput ? ppDistPillInput.value : '';
  const d = parseLenMm(raw);
  if (!Number.isFinite(d) || Math.abs(d) < 1e-4) {
    ppCancelDrag(true);
    showToast('Push/Pull cancelled. The face is unchanged.');
    return;
  }
  ppDistInput.value = raw;
  if (ppDrag) {
    ppDrag.deltaMm = d;
    ppDrag.wheelDeltaMm = d;
  }
  applyPushPull();
}

function updatePpDistPill() {
  hidePpDistPill();
  return;
  const tgt = getActivePpTarget();
  const show = !!(tgt && (activeTool === 'push_pull' || activeSketch || ppDrag || ppGizmoGroup.visible));
  if (!show) { hidePpDistPill(); return; }
  ensurePpDistPill();
  const origin = (ppDrag && ppDrag.origin) ? ppDrag.origin.clone().addScaledVector(ppDrag.normal, ppDrag.deltaMm || 0) : tgt.origin;
  const scr = projectToScreen(origin);
  if (!scr) { hidePpDistPill(); return; }
  const wrap = document.getElementById('viewport-wrap') || document.body;
  const wr = wrap.getBoundingClientRect();
  ppDistPillEl.style.left = (scr.x + 18) + 'px';
  ppDistPillEl.style.top = (scr.y - 14) + 'px';
  ppDistPillEl.classList.remove('hidden');
  syncPpDistPill();
}

let circleRadiusPillEl = null;
let circleRadiusPillInput = null;
function ensureCircleRadiusPill() {
  if (circleRadiusPillEl) return circleRadiusPillEl;
  circleRadiusPillEl = document.createElement('div');
  circleRadiusPillEl.id = 'circle-radius-pill';
  circleRadiusPillEl.className = 'pp-dist-pill hidden';
  circleRadiusPillInput = document.createElement('input');
  circleRadiusPillInput.id = 'circle-radius-pill-input';
  circleRadiusPillInput.type = 'text';
  circleRadiusPillInput.setAttribute('aria-label', 'Circle radius');
  circleRadiusPillEl.appendChild(circleRadiusPillInput);
  (document.getElementById('overlay-layer') || document.body).appendChild(circleRadiusPillEl);
  circleRadiusPillEl.addEventListener('pointerdown', (e) => e.stopPropagation());
  circleRadiusPillInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); circleConfirmSizing(); }
  });
  circleRadiusPillInput.addEventListener('input', () => {
    if (!circleSizingActive()) return;
    const r = parseLenMm(circleRadiusPillInput.value);
    if (Number.isFinite(r) && r > 0) circleSetRadius(r);
  });
  return circleRadiusPillEl;
}

function updateCircleRadiusPill() {
  // Radius and diameter stay on the dimension line. The cursor pill is not shown.
  circleRadiusPillEl?.classList.add('hidden');
}

function rayAxisParam(e, origin, normal) {
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1
  );
  raycaster.setFromCamera(ndc, camera);
  const r0 = raycaster.ray.origin;
  const rd = raycaster.ray.direction;
  const w0 = origin.clone().sub(r0);
  const b = normal.dot(rd);
  const d = normal.dot(w0);
  const f = rd.dot(w0);
  const denom = 1.0 - b * b;
  if (Math.abs(denom) < 1e-5) return 0;
  return (b * f - d) / denom;
}

function rayAxisParamStable(e, origin, normal) {
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1
  );
  raycaster.setFromCamera(ndc, camera);
  const rd = raycaster.ray.direction;
  const denom = 1.0 - normal.dot(rd) * normal.dot(rd);
  if (Math.abs(denom) < 1e-5) return NaN;
  return rayAxisParam(e, origin, normal);
}

function vKey(x, y, z) {
  return `${Math.round(x * 100)},${Math.round(y * 100)},${Math.round(z * 100)}`;
}

function setupLiveMeshStretch(partId, faceIndex, radialInfo = null) {
  const entry = partMeshes.get(partId);
  if (!entry) return null;
  if (radialInfo) {
    const { mesh, edges } = entry;
    const meshPosAttr = mesh.geometry.getAttribute('position');
    const meshOrig = new Float32Array(meshPosAttr.array);
    let edgePosAttr = null, edgeOrig = null;
    if (edges && edges.geometry) {
      edgePosAttr = edges.geometry.getAttribute('position');
      if (edgePosAttr) edgeOrig = new Float32Array(edgePosAttr.array);
    }
    return {
      isRadial: true,
      ox: radialInfo.cylOrigin[0],
      oy: radialInfo.cylOrigin[1],
      r0: Math.max(0.5, radialInfo.cylRadius || 1),
      meshPosAttr, meshOrig, edgePosAttr, edgeOrig,
    };
  }
  const { mesh, edges, triFaces, positions, indices } = entry;
  const faceKeys = new Set();
  for (let t = 0; t < triFaces.length; t++) {
    if (triFaces[t] !== faceIndex) continue;
    for (let k = 0; k < 3; k++) {
      const vi = indices[t * 3 + k] * 3;
      faceKeys.add(vKey(positions[vi], positions[vi + 1], positions[vi + 2]));
    }
  }
  const meshPosAttr = mesh.geometry.getAttribute('position');
  const meshOrig = new Float32Array(meshPosAttr.array);
  const meshMoveIdx = [];
  for (let i = 0; i < meshOrig.length; i += 3) {
    if (faceKeys.has(vKey(meshOrig[i], meshOrig[i + 1], meshOrig[i + 2]))) {
      meshMoveIdx.push(i);
    }
  }
  let edgePosAttr = null, edgeOrig = null, edgeMoveIdx = [];
  if (edges && edges.geometry) {
    edgePosAttr = edges.geometry.getAttribute('position');
    if (edgePosAttr) {
      edgeOrig = new Float32Array(edgePosAttr.array);
      for (let i = 0; i < edgeOrig.length; i += 3) {
        if (faceKeys.has(vKey(edgeOrig[i], edgeOrig[i + 1], edgeOrig[i + 2]))) {
          edgeMoveIdx.push(i);
        }
      }
    }
  }
  return { meshPosAttr, meshOrig, meshMoveIdx, edgePosAttr, edgeOrig, edgeMoveIdx };
}

function applyLiveMeshStretch(stretch, normal, deltaMm) {
  if (!stretch) return;
  if (stretch.isRadial) {
    const scale = Math.max(0.05, (stretch.r0 + deltaMm) / stretch.r0);
    const { ox, oy, meshOrig, meshPosAttr, edgeOrig, edgePosAttr } = stretch;
    const mArr = meshPosAttr.array;
    for (let i = 0; i < meshOrig.length; i += 3) {
      mArr[i] = ox + (meshOrig[i] - ox) * scale;
      mArr[i + 1] = oy + (meshOrig[i + 1] - oy) * scale;
      mArr[i + 2] = meshOrig[i + 2];
    }
    meshPosAttr.needsUpdate = true;
    if (edgePosAttr && edgeOrig) {
      const eArr = edgePosAttr.array;
      for (let i = 0; i < edgeOrig.length; i += 3) {
        eArr[i] = ox + (edgeOrig[i] - ox) * scale;
        eArr[i + 1] = oy + (edgeOrig[i + 1] - oy) * scale;
        eArr[i + 2] = edgeOrig[i + 2];
      }
      edgePosAttr.needsUpdate = true;
    }
    return;
  }
  const dx = normal.x * deltaMm, dy = normal.y * deltaMm, dz = normal.z * deltaMm;
  const mArr = stretch.meshPosAttr.array;
  for (const i of stretch.meshMoveIdx) {
    mArr[i] = stretch.meshOrig[i] + dx;
    mArr[i + 1] = stretch.meshOrig[i + 1] + dy;
    mArr[i + 2] = stretch.meshOrig[i + 2] + dz;
  }
  stretch.meshPosAttr.needsUpdate = true;
  if (stretch.edgePosAttr) {
    const eArr = stretch.edgePosAttr.array;
    for (const i of stretch.edgeMoveIdx) {
      eArr[i] = stretch.edgeOrig[i] + dx;
      eArr[i + 1] = stretch.edgeOrig[i + 1] + dy;
      eArr[i + 2] = stretch.edgeOrig[i + 2] + dz;
    }
    stretch.edgePosAttr.needsUpdate = true;
  }
}

function buildSketchExtrudePreview(sk, deltaMm, isNew) {
  clearPpPreview();
  if (Math.abs(deltaMm) < 0.05) return;
  let geom;
  const bi = !!ppBidirectional;
  const absD = Math.abs(deltaMm);
  const h = bi ? absD * 2 : absD;
  const [cu, cv] = sketchCentroidUV(sk);
  const isCut = (ppMode === 'cut' || (!bi && deltaMm < 0 && sk.targetPartId && ppMode === 'auto')) && !isNew && ppMode !== 'new' && ppMode !== 'join';
  const color = isCut ? 0xef4444 : (isNew || ppMode === 'new' ? 0x2563eb : 0x10b981);
  const mat = new THREE.MeshStandardMaterial({
    color,
    transparent: true,
    opacity: 0.42,
    depthTest: true,
    side: THREE.DoubleSide,
  });
  if (sk.kind === 'rect') {
    const w = Math.abs(sk.uMax - sk.uMin);
    const d = Math.abs(sk.vMax - sk.vMin);
    geom = new THREE.BoxGeometry(w, d, h);
    ppPreviewMesh = new THREE.Mesh(geom, mat);
    const m = new THREE.Matrix4().makeBasis(sk.uAxis, sk.vAxis, sk.normal);
    ppPreviewMesh.quaternion.setFromRotationMatrix(m);
    ppPreviewMesh.position.copy(sk.planeOrigin)
      .addScaledVector(sk.uAxis, cu)
      .addScaledVector(sk.vAxis, cv)
      .addScaledVector(sk.normal, bi ? 0 : deltaMm * 0.5);
  } else if (sk.kind === 'circle') {
    geom = new THREE.CylinderGeometry(sk.radius, sk.radius, h, 36);
    geom.rotateX(Math.PI / 2);
    ppPreviewMesh = new THREE.Mesh(geom, mat);
    const m = new THREE.Matrix4().makeBasis(sk.uAxis, sk.vAxis, sk.normal);
    ppPreviewMesh.quaternion.setFromRotationMatrix(m);
    ppPreviewMesh.position.copy(sk.planeOrigin)
      .addScaledVector(sk.uAxis, cu)
      .addScaledVector(sk.vAxis, cv)
      .addScaledVector(sk.normal, bi ? 0 : deltaMm * 0.5);
  } else {
    const uvPts = sampleSketchOutlineUV(sk);
    if (uvPts.length < 3) return;
    const shape2 = new THREE.Shape(uvPts.map(p => new THREE.Vector2(p[0], p[1])));
    geom = new THREE.ExtrudeGeometry(shape2, { depth: h, bevelEnabled: false });
    ppPreviewMesh = new THREE.Mesh(geom, mat);
    const m = new THREE.Matrix4().makeBasis(sk.uAxis, sk.vAxis, sk.normal);
    ppPreviewMesh.quaternion.setFromRotationMatrix(m);
    ppPreviewMesh.position.copy(sk.planeOrigin)
      .addScaledVector(sk.normal, bi ? -absD : (deltaMm < 0 ? deltaMm : 0));
  }
  ppPreviewMesh.userData.bidirectional = bi;
  ppPreviewMesh.renderOrder = 940;
  scene.add(ppPreviewMesh);
}

function ppFindOppositeFace(partId, normalArr) {
  const part = appState?.parts.find(p => p.id === partId);
  if (!part || !part.faces || !normalArr) return null;
  const n = new THREE.Vector3(normalArr[0], normalArr[1], normalArr[2]).normalize();
  let best = null, bestCoord = Infinity;
  for (let i = 0; i < part.faces.length; i++) {
    const f = part.faces[i];
    if (!f.normal || !f.centroid) continue;
    const fn = new THREE.Vector3(f.normal[0], f.normal[1], f.normal[2]).normalize();
    if (fn.dot(n) > -0.98) continue;
    const c = f.centroid[0] * n.x + f.centroid[1] * n.y + f.centroid[2] * n.z;
    if (c < bestCoord) { bestCoord = c; best = { faceIndex: i, face: f }; }
  }
  return best;
}

function buildBidirectionalFacePreview(partId, faceIndex, normal, deltaMm) {
  clearPpPreview();
  if (!Number.isFinite(deltaMm) || Math.abs(deltaMm) <= 0.01) return;
  const entry = partMeshes.get(partId);
  if (!entry) return;
  const group = new THREE.Group();
  group.name = 'ppBidirectionalPreview';
  group.userData.bidirectional = true;
  const addHalf = (fIdx, dir, dMm) => {
    const { triFaces, positions, indices } = entry;
    const tris = [], edgeMap = new Map();
    const ptKey = (x, y, z) => `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
    for (let t = 0; t < triFaces.length; t++) {
      if (triFaces[t] !== fIdx) continue;
      const v = [];
      for (let k = 0; k < 3; k++) {
        const vi = indices[t * 3 + k] * 3;
        v.push([positions[vi], positions[vi + 1], positions[vi + 2]]);
      }
      tris.push(v);
      for (let k = 0; k < 3; k++) {
        const a = v[k], b = v[(k + 1) % 3];
        const ka = ptKey(...a), kb = ptKey(...b);
        if (ka === kb) continue;
        const ek = ka < kb ? ka + '|' + kb : kb + '|' + ka;
        const rec = edgeMap.get(ek);
        if (rec) rec.count++; else edgeMap.set(ek, { count: 1, a, b });
      }
    }
    if (!tris.length) return;
    const dx = dir.x * dMm, dy = dir.y * dMm, dz = dir.z * dMm;
    const verts = [], lines = [];
    const push = (p, off) => verts.push(p[0] + (off ? dx : 0), p[1] + (off ? dy : 0), p[2] + (off ? dz : 0));
    const pushL = (p, q, op, oq) => {
      lines.push(p[0] + (op ? dx : 0), p[1] + (op ? dy : 0), p[2] + (op ? dz : 0));
      lines.push(q[0] + (oq ? dx : 0), q[1] + (oq ? dy : 0), q[2] + (oq ? dz : 0));
    };
    for (const [a, b, c] of tris) {
      push(a, false); push(b, false); push(c, false);
      push(a, true); push(c, true); push(b, true);
    }
    for (const rec of edgeMap.values()) {
      if (rec.count !== 1) continue;
      const { a, b } = rec;
      push(a, false); push(b, false); push(b, true);
      push(a, false); push(b, true); push(a, true);
      pushL(a, b, false, false); pushL(a, b, true, true);
      pushL(a, a, false, true); pushL(b, b, false, true);
    }
    const color = dMm >= 0 ? 0x10b981 : 0xef4444;
    const edgeColor = dMm >= 0 ? 0x065f46 : 0x991b1b;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    g.computeVertexNormals();
    const solid = new THREE.Mesh(g, new THREE.MeshStandardMaterial({
      color, transparent: true, opacity: 0.42, side: THREE.DoubleSide, depthWrite: false,
      roughness: 0.6, metalness: 0.0, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    }));
    solid.renderOrder = 940;
    group.add(solid);
    if (lines.length) {
      const lg = new THREE.BufferGeometry();
      lg.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
      const ls = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: edgeColor, transparent: true, opacity: 0.95, depthTest: false }));
      ls.renderOrder = 945;
      group.add(ls);
    }
  };
  addHalf(faceIndex, normal, deltaMm);
  const opp = ppFindOppositeFace(partId, [normal.x, normal.y, normal.z]);
  if (opp && opp.faceIndex !== faceIndex && opp.face && opp.face.normal) {
    const oppN = new THREE.Vector3(...opp.face.normal).normalize();
    addHalf(opp.faceIndex, oppN, deltaMm);
  } else {
    addHalf(faceIndex, normal, -deltaMm);
  }
  group.renderOrder = 940;
  ppPreviewMesh = group;
  scene.add(ppPreviewMesh);
}

function buildDragPreview(partId, faceIndex, normal, deltaMm) {
  clearPpPreview();
  // CC-68: full 3D extruded solid preview (base cap + shifted cap + side walls + crisp edges)
  if (!Number.isFinite(deltaMm) || Math.abs(deltaMm) <= 0.01) return;
  const entry = partMeshes.get(partId);
  if (!entry) return;
  const { triFaces, positions, indices } = entry;
  const tris = [];
  const edgeMap = new Map();
  const ptKey = (x, y, z) => `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
  for (let t = 0; t < triFaces.length; t++) {
    if (triFaces[t] !== faceIndex) continue;
    const v = [];
    for (let k = 0; k < 3; k++) {
      const vi = indices[t * 3 + k] * 3;
      v.push([positions[vi], positions[vi + 1], positions[vi + 2]]);
    }
    tris.push(v);
    for (let k = 0; k < 3; k++) {
      const a = v[k], b = v[(k + 1) % 3];
      const ka = ptKey(...a), kb = ptKey(...b);
      if (ka === kb) continue;
      const ek = ka < kb ? ka + '|' + kb : kb + '|' + ka;
      const rec = edgeMap.get(ek);
      if (rec) rec.count++;
      else edgeMap.set(ek, { count: 1, a, b });
    }
  }
  if (!tris.length) return;
  const dx = normal.x * deltaMm, dy = normal.y * deltaMm, dz = normal.z * deltaMm;
  const verts = [];
  const push = (p, off) => { verts.push(p[0] + (off ? dx : 0), p[1] + (off ? dy : 0), p[2] + (off ? dz : 0)); };
  const lines = [];
  const pushLine = (p, q, offP, offQ) => {
    lines.push(p[0] + (offP ? dx : 0), p[1] + (offP ? dy : 0), p[2] + (offP ? dz : 0));
    lines.push(q[0] + (offQ ? dx : 0), q[1] + (offQ ? dy : 0), q[2] + (offQ ? dz : 0));
  };
  for (const [a, b, c] of tris) {
    // Base cap (original face) and shifted top cap (reversed winding)
    push(a, false); push(b, false); push(c, false);
    push(a, true); push(c, true); push(b, true);
  }
  let sideEdges = 0;
  for (const rec of edgeMap.values()) {
    if (rec.count !== 1) continue; // interior triangulation edge
    sideEdges++;
    const { a, b } = rec;
    // Side wall quad a -> b -> b' -> a'
    push(a, false); push(b, false); push(b, true);
    push(a, false); push(b, true); push(a, true);
    // Crisp outline: base edge, shifted edge, and verticals at both ends
    pushLine(a, b, false, false);
    pushLine(a, b, true, true);
    pushLine(a, a, false, true);
    pushLine(b, b, false, true);
  }
  const isNew = !!(ppDrag && ppDrag.ctrlNew) || ppMode === 'new';
  const color = isNew ? 0x2563eb : (deltaMm >= 0 ? 0x10b981 : 0xef4444);
  const edgeColor = isNew ? 0x1e3a8a : (deltaMm >= 0 ? 0x065f46 : 0x991b1b);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  g.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({
    color,
    transparent: true,
    opacity: 0.42,
    side: THREE.DoubleSide,
    depthWrite: false,
    roughness: 0.6,
    metalness: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const group = new THREE.Group();
  group.name = 'ppSolidPreview';
  const solid = new THREE.Mesh(g, mat);
  solid.renderOrder = 940;
  solid.userData.ppPreviewPart = 'solid';
  group.add(solid);
  if (lines.length) {
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
    const lm = new THREE.LineBasicMaterial({ color: edgeColor, transparent: true, opacity: 0.95, depthTest: false });
    const ls = new THREE.LineSegments(lg, lm);
    ls.renderOrder = 945;
    ls.userData.ppPreviewPart = 'edges';
    group.add(ls);
  }
  group.userData.ppPreview3d = true;
  group.userData.deltaMm = deltaMm;
  group.userData.sideEdges = sideEdges;
  group.renderOrder = 940;
  ppPreviewMesh = group;
  scene.add(ppPreviewMesh);
}


// ==== CC-68: live REAL B-Rep Push/Pull preview (read-only server preview) ====
// While rolling the wheel / dragging, ask the kernel (POST .../push_pull_preview, which
// evaluates on a private clone: no undo entry, no state change) for the exact result and
// draw it in place of the original part, so the preview is identical to Apply.
const ppBrep = {
  seq: 0,
  timer: null,
  inflight: false,
  pending: null,
  group: null,
  hidden: [],
  partId: null,
  shownDelta: null,
  lastGood: null,   // { partId, facePoint, normal, deltaMm }
  failed: null,     // { partId, facePoint, normal, deltaMm, error }
  maxMm: null,
};

function ppBrepRestoreOriginals() {
  for (const o of ppBrep.hidden) o.visible = o._ppWasVisible !== false;
  ppBrep.hidden = [];
}

function clearPpBrepPreview() {
  ppBrep.seq++;
  if (ppBrep.timer) { clearTimeout(ppBrep.timer); ppBrep.timer = null; }
  ppBrep.pending = null;
  if (ppBrep.group) {
    scene.remove(ppBrep.group);
    ppBrep.group.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
    ppBrep.group = null;
  }
  ppBrepRestoreOriginals();
  if (ppBrep.hidHighlights && typeof highlightGroup !== 'undefined') { highlightGroup.visible = true; ppBrep.hidHighlights = false; }
  ppBrep.partId = null;
  ppBrep.shownDelta = null;
  ppHidePinchWarning();
}

function ppBrepBuildGroup(part, deltaMm) {
  const m = part.mesh;
  const group = new THREE.Group();
  group.name = 'ppSolidPreview';
  group.userData.ppBrepPreview = true;
  group.userData.partId = part.id;
  group.userData.deltaMm = deltaMm;
  const geom = new THREE.BufferGeometry();
  const posArr = new Float32Array(m.positions);
  const normArr = new Float32Array(m.normals || []);
  geom.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  if (normArr.length === posArr.length) geom.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
  else geom.computeVertexNormals();
  geom.setAttribute('uv', new THREE.BufferAttribute(computeBoxProjectUVs(posArr, geom.getAttribute('normal').array), 2));
  geom.setIndex(m.indices);
  const wgGeom = cc141ApplyWoodUVs(geom, part, m.tri_faces);
  const mat = makePartMaterial(part);
  const mesh = new THREE.Mesh(wgGeom, mat);
  mesh.userData.ppPreviewPart = 'solid';
  mesh.userData.ppBrepPreview = true;
  group.add(mesh);
  if (prefs.showEdges) {
    const edgesObj = makeFeatureEdgeLines(part, m);
    if (edgesObj) {
      edgesObj.userData.ppPreviewPart = 'edges';
      group.add(edgesObj);
    }
  }
  return group;
}

function ppBrepShow(part, partId, deltaMm) {
  const group = ppBrepBuildGroup(part, deltaMm);
  // Swap: remove old preview group, hide the original part mesh + edges (once)
  if (ppBrep.group) {
    scene.remove(ppBrep.group);
    ppBrep.group.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
  }
  if (ppBrep.partId !== partId) ppBrepRestoreOriginals();
  if (typeof highlightGroup !== 'undefined' && highlightGroup.visible) { highlightGroup.visible = false; ppBrep.hidHighlights = true; }
  const entry = partMeshes.get(partId);
  if (entry && !ppBrep.hidden.length) {
    for (const o of [entry.mesh, entry.edges]) {
      if (!o) continue;
      o._ppWasVisible = o.visible;
      o.visible = false;
      ppBrep.hidden.push(o);
    }
  }
  scene.add(group);
  ppBrep.group = group;
  ppBrep.partId = partId;
  ppBrep.shownDelta = deltaMm;
}

function ppIsPinchError(msg) {
  const s = String(msg || '');
  return /offset faces|closes to nothing|Invalid\(|TooLarge|cannot|Push\/Pull failed/i.test(s);
}

function ppFriendlyError(msg, deltaMm) {
  const s = String(msg || '');
  if (/closes to nothing|offset faces/i.test(s)) {
    return 'That distance pinches a neighboring edge to zero — try a smaller distance.';
  }
  if (/below 0\.5 mm/i.test(s)) return s;
  if (/Push\/Pull failed|Invalid\(/i.test(s)) {
    return 'Push/Pull can\'t build that distance (' + fmtLenUnit(deltaMm) + ') on this face — try a smaller distance.';
  }
  return s;
}

async function ppBrepRequest(partId, facePoint, normal, deltaMm) {
  const res = await fetch('/api/parts/' + encodeURIComponent(partId) + '/push_pull_preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ face_point: facePoint, normal, distance: deltaMm }),
  });
  let data = null;
  try { data = await res.json(); } catch (_) {}
  return { ok: res.ok, status: res.status, data };
}

function schedulePpBrepPreview(drag, deltaMm) {
  if (!drag || drag.isSketch) return;
  // Imported multi-body STEP previews re-evaluate on the server and hold the
  // request lock, so the commit POST sits behind them. Use the instant client
  // stretch for imported or heavy parts and do not call /push_pull_preview.
  const previewPart = appState?.parts?.find(p => p.id === drag.partId);
  const previewFaces = previewPart ? (previewPart.face_count || (previewPart.faces && previewPart.faces.length) || 0) : 0;
  if (previewPart && ((previewPart.base && previewPart.base.kind === 'imported_step') || previewFaces > 30)) {
    if (ppBrep.timer) { clearTimeout(ppBrep.timer); ppBrep.timer = null; }
    ppBrep.pending = null;
    clearPpBrepPreview();
    if (!Number.isFinite(deltaMm) || Math.abs(deltaMm) < 0.01) {
      if (drag.stretch) applyLiveMeshStretch(drag.stretch, drag.normal, 0);
      clearPpPreviewMeshOnly();
      return;
    }
    if (drag.stretch) applyLiveMeshStretch(drag.stretch, drag.normal, deltaMm);
    else buildDragPreview(drag.partId, drag.faceIndex, drag.normal, deltaMm);
    return;
  }
  // Make sure client-side live stretch never deforms the original underneath.
  if (drag.stretch) applyLiveMeshStretch(drag.stretch, drag.normal, 0);
  clearPpPreviewMeshOnly();
  if (!Number.isFinite(deltaMm) || Math.abs(deltaMm) < 0.01) {
    clearPpBrepPreview();
    return;
  }
  const facePoint = (drag.hitPoint || (drag.face && drag.face.centroid) || [drag.origin.x, drag.origin.y, drag.origin.z]);
  const normal = drag.face && drag.face.normal ? drag.face.normal : [drag.normal.x, drag.normal.y, drag.normal.z];
  ppBrep.pending = { partId: drag.partId, facePoint: [...facePoint], normal: [...normal], deltaMm, seq: ++ppBrep.seq };
  if (ppBrep.timer) clearTimeout(ppBrep.timer);
  ppBrep.timer = setTimeout(ppBrepFlush, ppBrep.inflight ? 45 : 20);
}

async function ppBrepFlush() {
  ppBrep.timer = null;
  if (ppBrep.inflight) { ppBrep.timer = setTimeout(ppBrepFlush, 30); return; }
  const job = ppBrep.pending;
  if (!job) return;
  ppBrep.pending = null;
  ppBrep.inflight = true;
  try {
    const r = await ppBrepRequest(job.partId, job.facePoint, job.normal, job.deltaMm);
    if (job.seq !== ppBrep.seq) return; // stale
    if (r.status === 404) {
      // Older server without preview endpoint: fall back to client prism preview
      ppBrep.unsupported = true;
      return;
    }
    if (r.ok && r.data && Array.isArray(r.data.parts)) {
      const part = r.data.parts.find(p => p.id === job.partId);
      if (part && part.mesh) ppBrepShow(part, job.partId, job.deltaMm);
      ppBrep.lastGood = { ...job };
      ppBrep.failed = null;
      ppHidePinchWarning();
    } else {
      const err = (r.data && r.data.error) || ('Error ' + r.status);
      ppBrep.failed = { ...job, error: err };
      ppBrep.maxMm = null;
      ppShowPinchWarning(ppFriendlyError(err, job.deltaMm), job);
    }
  } catch (err) {
    // network hiccup: keep whatever preview is showing
  } finally {
    ppBrep.inflight = false;
    if (ppBrep.pending && !ppBrep.timer) ppBrep.timer = setTimeout(ppBrepFlush, 15);
  }
}

// Largest |distance| in the same direction that the kernel can build (binary search via read-only previews).
async function ppFindMaxValidDistance(f) {
  const sign = f.deltaMm < 0 ? -1 : 1;
  const ok = async (d) => {
    try { const r = await ppBrepRequest(f.partId, f.facePoint, f.normal, d); return !!(r.ok && r.data && r.data.parts); }
    catch (_) { return false; }
  };
  let hi = Math.abs(f.deltaMm);
  let lo = 0;
  // make sure something small works; walk down if needed
  let probe = Math.min(hi, prefs.units === 'in' ? 0.79375 : 0.5);
  let found = false;
  for (let i = 0; i < 12; i++) {
    if (await ok(sign * probe)) { lo = probe; found = true; break; }
    probe *= 0.5;
    if (probe < 0.01) break;
  }
  if (!found) return null;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) * 0.5;
    if (hi - lo < 0.02) break;
    if (await ok(sign * mid)) lo = mid; else hi = mid;
  }
  // back off slightly so Apply is safely inside the limit
  const back = prefs.units === 'in' ? 0.005 * MM_PER_IN : 0.05;
  let v = lo - back;
  if (v <= 0) v = lo * 0.98;
  const q = prefs.units === 'in' ? MM_PER_IN / 1000 : 0.01;
  v = Math.floor(v / q) * q;
  if (v <= 0) v = lo;
  return sign * v;
}

let ppPinchEl = null;
function ppEnsurePinchEl() {
  if (ppPinchEl) return ppPinchEl;
  ppPinchEl = document.createElement('div');
  ppPinchEl.id = 'pp-pinch-warning';
  ppPinchEl.style.cssText = 'position:fixed;z-index:120;display:none;align-items:center;gap:8px;max-width:340px;padding:7px 10px;border-radius:8px;background:#fff7ed;color:#9a3412;border:1px solid #fdba74;box-shadow:0 6px 18px rgba(0,0,0,0.18);font-size:12px;font-weight:600;line-height:1.3;';
  const txt = document.createElement('span');
  txt.id = 'pp-pinch-text';
  const btn = document.createElement('button');
  btn.id = 'pp-use-max';
  btn.type = 'button';
  btn.textContent = 'Use Max';
  btn.style.cssText = 'flex:none;padding:3px 9px;border-radius:6px;border:1px solid #ea580c;background:#ea580c;color:#fff;font-weight:700;cursor:pointer;';
  btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); ppUseMax(); });
  ppPinchEl.appendChild(txt);
  ppPinchEl.appendChild(btn);
  document.body.appendChild(ppPinchEl);
  return ppPinchEl;
}

function ppShowPinchWarning(text, job, withApply = false) {
  const el = ppEnsurePinchEl();
  el.querySelector('#pp-pinch-text').textContent = text;
  const btn = el.querySelector('#pp-use-max');
  btn.textContent = 'Use Max';
  btn.disabled = false;
  el.dataset.apply = withApply ? '1' : '';
  el.style.display = 'flex';
  const hud = document.getElementById('hud-pushpull');
  let placed = false;
  if (hud && !hud.classList.contains('hidden')) {
    const r = hud.getBoundingClientRect();
    el.style.left = r.left + 'px';
    el.style.top = (r.bottom + 8) + 'px';
    placed = true;
  }
  if (!placed) {
    const vp = viewportEl.getBoundingClientRect();
    el.style.left = (vp.left + vp.width / 2 - 150) + 'px';
    el.style.top = (vp.bottom - 90) + 'px';
  }
  ppPinchEl._job = job;
}

function ppHidePinchWarning() {
  if (ppPinchEl) ppPinchEl.style.display = 'none';
}

async function ppUseMax() {
  const f = ppBrep.failed;
  if (!f) return;
  const btn = ppPinchEl?.querySelector('#pp-use-max');
  if (btn) { btn.textContent = 'Finding…'; btn.disabled = true; }
  const maxD = await ppFindMaxValidDistance(f);
  if (maxD == null) {
    if (btn) { btn.textContent = 'Use Max'; btn.disabled = false; }
    ppShowPinchWarning('No smaller distance works on this face.', f);
    return;
  }
  ppBrep.maxMm = maxD;
  const applyNow = ppPinchEl?.dataset.apply === '1' || !ppDrag;
  if (ppDrag) {
    ppDrag.deltaMm = maxD;
    ppDrag.wheelDeltaMm = maxD;
    ppDrag.upTo = null;
    ppDrag.upToRef = null;
    ppClearUpToVisual();
    ppApplyDeltaToPreview(ppDrag, null, null);
  } else {
    ppDistInput.value = fmtLen(maxD);
  }
  if (applyNow) {
    ppHidePinchWarning();
    const ok = await ppApplyFaceDistance(f, maxD);
    if (ok) {
      selectedFace = null;
      selectedFaces = [];
      hideHuds();
      refreshHighlights();
      showToast('Push / Pull ' + (maxD >= 0 ? '+' : '') + fmtLenUnit(maxD) + ' (max)');
    }
  } else {
    ppHidePinchWarning();
    showToast('Set to max valid distance ' + (maxD >= 0 ? '+' : '') + fmtLenUnit(maxD) + ' — press Enter or Apply');
  }
}

// Apply a face Push/Pull with friendly error handling. Returns response or null.
async function ppApplyFaceDistance(f, distMm) {
  let res, data = null;
  try {
    res = await fetch('/api/parts/' + encodeURIComponent(f.partId) + '/push_pull', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ face_point: f.facePoint, normal: f.normal, distance: distMm }),
    });
    data = await res.json();
  } catch (err) {
    showToast('Connection error: ' + err.message, true);
    return null;
  }
  if (!res.ok) {
    const err = (data && data.error) || ('Error ' + res.status);
    if (ppIsPinchError(err)) {
      ppBrep.failed = { partId: f.partId, facePoint: [...f.facePoint], normal: [...f.normal], deltaMm: distMm, error: err };
      ppShowPinchWarning(ppFriendlyError(err, distMm), ppBrep.failed, true);
    } else {
      showToast(err, true);
    }
    return null;
  }
  if (data.state) applyState(data.state, data.id || (data.ids && data.ids[0]) || null);
  else if (Array.isArray(data.parts_delta)) applyPushPullDelta(data);
  else if (data.parts) applyState(data);
  ppBrep.failed = null;
  ppHidePinchWarning();
  return data;
}

// Push/Pull returns only the edited part (and any linked replicas) so a large
// import does not resend every unchanged mesh. Merge that delta into appState.
function applyPushPullDelta(data) {
  const base = appState && Array.isArray(appState.parts) ? appState : { parts: [] };
  const parts = base.parts.slice();
  for (const updated of data.parts_delta) {
    const i = parts.findIndex(p => p.id === updated.id);
    if (i >= 0) parts[i] = updated;
    else parts.push(updated);
  }
  const merged = Object.assign({}, base, {
    parts,
    can_undo: typeof data.can_undo === 'boolean' ? data.can_undo : base.can_undo,
    can_redo: typeof data.can_redo === 'boolean' ? data.can_redo : base.can_redo,
  });
  if (data.project_name) merged.project_name = data.project_name;
  if (Array.isArray(data.history)) merged.history = data.history;

  // Fast path: when meshes are already built, replace only the edited part(s)
  // instead of rebuilding all 48 parts twice via applyState() -> rebuildScene().
  if (partMeshes.size > 0 && parts.length > 4) {
    const prevDimParts = snapshotPartsForDims();
    appState = merged;
    if (window.ChipCADHistory) window.ChipCADHistory.clearRollback(false);
    for (const updated of data.parts_delta) {
      if (updated.mesh && updated.mesh.positions && updated.mesh.positions.length) {
        isoMeshCache.set(updated.id, updated.mesh);
      }
      const oldEntry = partMeshes.get(updated.id);
      if (oldEntry) {
        for (const obj of [oldEntry.mesh, oldEntry.edges]) {
          if (!obj) continue;
          partsGroup.remove(obj);
          obj.traverse?.(o => { o.geometry?.dispose(); o.material?.dispose(); });
        }
        partMeshes.delete(updated.id);
      }
      if (partShown(updated) || isoIsContext(updated.id)) {
        cc153CreatePartMesh(updated);
      }
    }
    const fmUndo = document.getElementById('fm-undo');
    const fmRedo = document.getElementById('fm-redo');
    const healUndo = !!window.ChipCADSketchHeal?.canUndo?.();
    const healRedo = !!window.ChipCADSketchHeal?.canRedo?.();
    if (fmUndo) { fmUndo.disabled = !(appState.can_undo || healUndo); fmUndo.classList.toggle('fm-disabled', !(appState.can_undo || healUndo)); }
    if (fmRedo) { fmRedo.disabled = !(appState.can_redo || healRedo); fmRedo.classList.toggle('fm-disabled', !(appState.can_redo || healRedo)); }
    reconcileDimsForParts(prevDimParts);
    renderPartsList();
    renderInspector();
    updateDimensionOverlays();
    cc153ScheduleSnapCacheRefresh();
    setTimeout(() => { try { window.ChipCADHistoryOps?.renderSceneHistory?.(); } catch (_) {} }, 0);
    return;
  }
  applyState(merged);
}

function clearPpPreviewMeshOnly() {
  if (ppPreviewMesh) {
    scene.remove(ppPreviewMesh);
    const disposeObj = (o) => {
      o.geometry?.dispose();
      if (Array.isArray(o.material)) o.material.forEach(m => m?.dispose());
      else o.material?.dispose();
    };
    disposeObj(ppPreviewMesh);
    ppPreviewMesh.traverse?.((o) => { if (o !== ppPreviewMesh) disposeObj(o); });
    ppPreviewMesh = null;
  }
}

function estimateTargetThickness(partId, normal) {
  const part = appState?.parts.find(p => p.id === partId);
  if (!part) return 1000;
  const dx = part.bbox_max[0] - part.bbox_min[0];
  const dy = part.bbox_max[1] - part.bbox_min[1];
  const dz = part.bbox_max[2] - part.bbox_min[2];
  return Math.abs(normal.x) * dx + Math.abs(normal.y) * dy + Math.abs(normal.z) * dz;
}

function extractFaceRectSketch(partId, faceIndex, face) {
  const entry = partMeshes.get(partId);
  if (!entry || !face.normal) return null;
  const { triFaces, positions, indices } = entry;
  const basis = makePlaneBasis(face.normal);
  const origin = new THREE.Vector3(face.centroid[0], face.centroid[1], face.centroid[2]);
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (let t = 0; t < triFaces.length; t++) {
    if (triFaces[t] !== faceIndex) continue;
    for (let k = 0; k < 3; k++) {
      const vi = indices[t * 3 + k] * 3;
      const d = new THREE.Vector3(positions[vi] - origin.x, positions[vi + 1] - origin.y, positions[vi + 2] - origin.z);
      const u = d.dot(basis.u), v = d.dot(basis.v);
      if (u < uMin) uMin = u; if (u > uMax) uMax = u;
      if (v < vMin) vMin = v; if (v > vMax) vMax = v;
    }
  }
  if (!Number.isFinite(uMin) || uMax - uMin < 0.1 || vMax - vMin < 0.1) return null;
  return {
    kind: 'rect',
    planeOrigin: origin,
    uAxis: basis.u,
    vAxis: basis.v,
    normal: basis.n,
    uMin, uMax, vMin, vMax,
    targetPartId: partId,
  };
}

// Decide the backend extrude mode for a sketch from the HUD picker.
function resolveSketchExtrudeMode(sk, deltaMm, forceNew) {
  if (forceNew || ppMode === 'new') return 'new';
  if (ppMode === 'cut') return 'cut';
  if (ppMode === 'join') return 'add';
  // Auto
  if (sk.targetPartId) return deltaMm < 0 ? 'cut' : 'add';
  return 'auto';
}

async function commitSketchExtrude(sk, deltaMm, forceNew = false, forceThrough = false, skipSceneCommit = false) {
  if (sk && sk.kind === 'split_ring') {
    const mode = resolveSketchExtrudeMode(sk, deltaMm, forceNew);
    const outer = sk.outerPoints;
    const inner = sk.innerPoints;
    if (deltaMm > 0 || mode === 'add' || mode === 'new') {
      const ok1 = await commitSketchExtrude({
        kind: 'polygon', planeOrigin: sk.planeOrigin, uAxis: sk.uAxis, vAxis: sk.vAxis, normal: sk.normal,
        targetPartId: sk.targetPartId, points: outer,
      }, deltaMm, forceNew, false);
      if (!ok1) return false;
      const shiftedOrigin = sk.planeOrigin.clone().addScaledVector(sk.normal, deltaMm);
      return await commitSketchExtrude({
        kind: 'polygon', planeOrigin: shiftedOrigin, uAxis: sk.uAxis, vAxis: sk.vAxis, normal: sk.normal,
        targetPartId: sk.targetPartId, points: inner,
      }, -Math.abs(deltaMm), false, false);
    } else if (outer.length === inner.length && outer.length >= 3) {
      let okAll = true;
      for (let i = 0; i < outer.length; i++) {
        const j = (i + 1) % outer.length;
        const quad = [outer[i], outer[j], inner[j], inner[i]];
        const ok = await commitSketchExtrude({
          kind: 'polygon', planeOrigin: sk.planeOrigin, uAxis: sk.uAxis, vAxis: sk.vAxis, normal: sk.normal,
          targetPartId: sk.targetPartId, points: quad,
        }, deltaMm, false, forceThrough);
        if (!ok) okAll = false;
      }
      return okAll;
    }
  }
  let mode = resolveSketchExtrudeMode(sk, deltaMm, forceNew);
  let through = forceThrough;
  if ((mode === 'cut' || mode === 'auto') && sk.targetPartId && deltaMm < 0) {
    const thick = estimateTargetThickness(sk.targetPartId, sk.normal);
    if (Math.abs(deltaMm) >= thick - 0.25) through = true;
  }
  if (mode === 'cut' && ppThroughInput && ppThroughInput.checked) through = true;
  const bi = !!ppBidirectional && !through;
  let extrudeOrigin = sk.planeOrigin;
  let extrudeDist = deltaMm;
  if (bi) {
    const absD = Math.abs(deltaMm);
    extrudeOrigin = sk.planeOrigin.clone().addScaledVector(sk.normal, -absD);
    extrudeDist = absD * 2;
    if (mode === 'auto' && sk.targetPartId) mode = deltaMm < 0 ? 'cut' : 'add';
  }
  const body = {
    shape: sk.kind,
    plane_origin: [extrudeOrigin.x, extrudeOrigin.y, extrudeOrigin.z],
    u_axis: [sk.uAxis.x, sk.uAxis.y, sk.uAxis.z],
    v_axis: [sk.vAxis.x, sk.vAxis.y, sk.vAxis.z],
    normal: [sk.normal.x, sk.normal.y, sk.normal.z],
    distance: extrudeDist,
    mode,
    target_part_id: sk.targetPartId || null,
    through,
  };
  if (sk.kind === 'rect') {
    body.u_min = sk.uMin; body.u_max = sk.uMax;
    body.v_min = sk.vMin; body.v_max = sk.vMax;
  } else if (sk.kind === 'circle') {
    body.u = sk.u; body.v = sk.v; body.radius = sk.radius;
  } else if (sk.kind === 'polygon') {
    body.points = sk.points;
  } else if (sk.kind === 'profile' || sk.kind === 'arc') {
    body.shape = 'profile';
    body.segments = sk.segments;
  }
  const before = appState ? appState.parts.length : 0;
  if (sk.layerId && window.ChipCADLayers && window.ChipCADLayers.noteSketchLayer) {
    window.ChipCADLayers.noteSketchLayer(sk.layerId);
  }
  const sketchSnap = sk ? sketchPayloadLocal(sk, sk.tool || sk.kind || 'rect') : null;
  const dimSnap = sk && sk.id ? serializePlacedDims().filter(d => d.sketchId === sk.id) : [];
  const ok = await apiCall('/api/sketch/extrude', { method: 'POST', body });
  if (ok) {
    ppBidirectional = false;
    rememberSketchFeature(ok, sketchSnap, dimSnap, extrudeDist, body);
    if (sk && sk.id) {
      deleteSketchesById([sk.id]);
      if (selectedSketch && selectedSketch.id === sk.id) selectedSketch = null;
    }
    clearActiveSketch();
    hideHuds();
    hidePpDistPill();
    hidePushPullReadout();
    const after = appState ? appState.parts.length : 0;
    let verb;
    if (mode === 'new' || (mode === 'auto' && after > before)) verb = 'New part';
    else if (mode === 'cut' || mode === 'auto') verb = through ? 'Cut through' : 'Cut';
    else verb = 'Joined';
    showToast(bi ? `${verb} symmetric (±${fmtLenUnit(Math.abs(deltaMm))})` : `${verb} (${deltaMm >= 0 ? '+' : ''}${fmtLenUnit(deltaMm)})`);
    if (ppDistInput) ppDistInput.blur();
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    if (prefs.autoDims) keepAutoDimsOnLatestPart(deltaMm);
    if (!skipSceneCommit) await commitClientScene('push_pull', `Push/Pull ${fmtLenUnit(deltaMm)}`);
  }
  return ok;
}

// ==== CC-63: Wheel-first Push/Pull + Up-To Inference + Live Parametric Surface Links ====
const ppUpToGroup = new THREE.Group();
ppUpToGroup.renderOrder = 980;
scene.add(ppUpToGroup);
let ppSuppressNextClick = false;
let upToLinks = [];
let _upToPropagating = false;

function upToDot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function upToSameNormal(a, b) {
  return !!(a && b && upToDot(a, b) > 0.98);
}
function upToParallelNormal(a, b) {
  return !!(a && b && Math.abs(upToDot(a, b)) > 0.98);
}

function saveUpToLinksMeta() {
  const cur = (appState && appState.scene_meta && typeof appState.scene_meta === 'object') ? { ...appState.scene_meta } : {};
  cur.upToLinks = upToLinks.map(l => ({ ...l }));
  if (appState) appState.scene_meta = cur;
  fetch('/api/scene/meta', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(cur),
  }).catch(() => {});
}

function upToFindPartFace(partId, normalArr, hintCoord = null) {
  const part = appState?.parts?.find(p => p.id === partId);
  if (!part || !Array.isArray(part.faces)) return null;
  let best = null;
  let bestScore = -Infinity;
  for (const f of part.faces) {
    if (!f.normal || !f.centroid) continue;
    if (!upToSameNormal(f.normal, normalArr)) continue;
    const coord = upToDot(f.centroid, normalArr);
    const score = hintCoord != null ? -Math.abs(coord - hintCoord) : coord;
    if (score > bestScore) {
      bestScore = score;
      best = { part, face: f, coord };
    }
  }
  return best;
}

function upToWouldCycle(followerPartId, followerNormal, targetPartId) {
  if (followerPartId === targetPartId) return true;
  const visited = new Set([followerPartId]);
  const queue = [targetPartId];
  while (queue.length) {
    const cur = queue.shift();
    if (visited.has(cur)) return true;
    visited.add(cur);
    for (const l of upToLinks) {
      if (l.followerPartId === cur && upToParallelNormal(l.followerNormal, followerNormal)) {
        queue.push(l.targetPartId);
      }
    }
  }
  return false;
}

function upToResolveTargetFace(drag, ref) {
  if (!ref || !ref.partId || !drag || !drag.partId || ref.partId === drag.partId) return null;
  if (drag.isSketch || drag.isRadialCylinder || !drag.face || !drag.face.normal) return null;
  const fNorm = drag.face.normal;
  if (ref.faceNormal) {
    const tn = [ref.faceNormal.x, ref.faceNormal.y, ref.faceNormal.z];
    if (upToParallelNormal(tn, fNorm)) {
      return { targetPartId: ref.partId, targetNormal: tn };
    }
  }
  const tPart = appState?.parts?.find(p => p.id === ref.partId);
  if (tPart && Array.isArray(tPart.faces)) {
    const refCoord = ref.pos.x * fNorm[0] + ref.pos.y * fNorm[1] + ref.pos.z * fNorm[2];
    let best = null, bestErr = 0.2;
    for (const f of tPart.faces) {
      if (!f.normal || !f.centroid || !upToParallelNormal(f.normal, fNorm)) continue;
      const c = upToDot(f.centroid, fNorm);
      const err = Math.abs(c - refCoord);
      if (err < bestErr) {
        bestErr = err;
        best = { targetPartId: ref.partId, targetNormal: [...f.normal] };
      }
    }
    if (best) return best;
  }
  return null;
}

function recordUpToLink(followerPartId, followerNormal, targetPartId, targetNormal) {
  if (!followerPartId || !targetPartId || followerPartId === targetPartId) return false;
  if (upToWouldCycle(followerPartId, followerNormal, targetPartId)) return false;
  upToLinks = upToLinks.filter(l => !(l.followerPartId === followerPartId && upToSameNormal(l.followerNormal, followerNormal)));
  upToLinks.push({
    followerPartId,
    followerNormal: [...followerNormal],
    targetPartId,
    targetNormal: [...targetNormal],
    offset: 0,
  });
  saveUpToLinksMeta();
  const tPart = appState?.parts?.find(p => p.id === targetPartId);
  const tName = tPart?.name || 'Part';
  showToast(`Linked ${normalLabel(followerNormal)} face to ${tName} (${normalLabel(targetNormal)})`);
  return true;
}

function unlinkUpToFollower(followerPartId, followerNormal) {
  const before = upToLinks.length;
  upToLinks = upToLinks.filter(l => !(l.followerPartId === followerPartId && upToSameNormal(l.followerNormal, followerNormal)));
  if (upToLinks.length !== before) saveUpToLinksMeta();
}

async function propagateUpToLinks(changedPartId, changedNormal = null) {
  if (_upToPropagating || !upToLinks.length) return 0;
  _upToPropagating = true;
  let synced = 0;
  try {
    const queue = [{ partId: changedPartId, normal: changedNormal }];
    const visited = new Set();
    while (queue.length) {
      const item = queue.shift();
      const vKeyStr = item.partId + ':' + (item.normal ? normalLabel(item.normal) : '*');
      if (visited.has(vKeyStr)) continue;
      visited.add(vKeyStr);
      const matching = upToLinks.filter(l =>
        l.targetPartId === item.partId &&
        (!item.normal || upToParallelNormal(l.targetNormal, item.normal))
      );
      for (const link of matching) {
        const tInfo = upToFindPartFace(link.targetPartId, link.targetNormal);
        const fInfo = upToFindPartFace(link.followerPartId, link.followerNormal);
        if (!tInfo || !fInfo) continue;
        const fn = link.followerNormal;
        const tCoord = upToDot(tInfo.face.centroid, fn);
        const fCoord = upToDot(fInfo.face.centroid, fn);
        const delta = (tCoord + (link.offset || 0)) - fCoord;
        if (Math.abs(delta) < 0.02) continue;
        const ok = await apiCall('/api/parts/' + link.followerPartId + '/push_pull', {
          method: 'POST',
          body: {
            face_point: fInfo.face.centroid,
            normal: fInfo.face.normal,
            distance: delta,
          },
        });
        if (ok) {
          synced++;
          queue.push({ partId: link.followerPartId, normal: link.followerNormal });
        }
      }
    }
    if (synced > 0) {
      showToast(`Synced ${synced} linked face${synced === 1 ? '' : 's'}`);
    }
  } finally {
    _upToPropagating = false;
  }
  return synced;
}

function ppBeginDrag(tgt, e, wheelMode) {
  const startT = e ? rayAxisParam(e, tgt.origin, tgt.normal) : 0;
  const isNew = !tgt.isRadialCylinder && (ppMode === 'new' || !!(e && e.ctrlKey));
  const stretch = (!tgt.isSketch && !isNew)
    ? setupLiveMeshStretch(tgt.partId, tgt.faceIndex, tgt.isRadialCylinder ? { cylOrigin: tgt.cylOrigin, cylRadius: tgt.cylRadius } : null)
    : null;
  if (!wheelMode) clearHighlights();
  ppDrag = {
    isSketch: tgt.isSketch,
    sketch: tgt.sketch || null,
    origin: tgt.origin,
    normal: tgt.normal,
    startT,
    deltaMm: 0,
    wheelDeltaMm: 0,
    partId: tgt.partId || null,
    faceIndex: tgt.faceIndex ?? null,
    face: tgt.face || null,
    hitPoint: tgt.hitPoint || null,
    isRadialCylinder: !!tgt.isRadialCylinder,
    cylOrigin: tgt.cylOrigin || null,
    cylRadius: tgt.cylRadius || null,
    stretch,
    pointerId: e ? e.pointerId : null,
    ctrlNew: !tgt.isRadialCylinder && !!(e && e.ctrlKey),
    sticky: !!wheelMode,
    draggingArrow: !wheelMode,
    dragStartT: startT,
    dragBaseDeltaMm: 0,
    downX: e ? e.clientX : 0,
    downY: e ? e.clientY : 0,
    upTo: null,
    upToRef: null,
    refs: null,
  };
  ppSnapshotRefs(ppDrag);
  controls.enabled = !!wheelMode;
}

function ppSnapshotRefs(drag) {
  try { rebuildSnapCache(); } catch (_) {}
  const movingKeys = new Set();
  if (drag.stretch && !drag.stretch.isRadial && drag.stretch.meshMoveIdx) {
    const o = drag.stretch.meshOrig;
    for (const i of drag.stretch.meshMoveIdx) movingKeys.add(vKey(o[i], o[i + 1], o[i + 2]));
  }
  const samePartMovesAll = drag.isRadialCylinder || drag.isSketch;
  const eps = [], mids = [], segs = [];
  for (const ep of snapEndpoints) {
    if (drag.partId && ep.partId === drag.partId) {
      if (samePartMovesAll) continue;
      if (movingKeys.has(vKey(ep.pos.x, ep.pos.y, ep.pos.z))) continue;
    }
    eps.push({ pos: ep.pos.clone(), partId: ep.partId });
  }
  for (const s of snapSegments) {
    const onMovingFace = drag.partId && s.partId === drag.partId && (
      samePartMovesAll ||
      (movingKeys.has(vKey(s.a.x, s.a.y, s.a.z)) && movingKeys.has(vKey(s.b.x, s.b.y, s.b.z)))
    );
    if (onMovingFace) continue;
    segs.push({ a: s.a.clone(), b: s.b.clone(), mid: s.a.clone().add(s.b).multiplyScalar(0.5), partId: s.partId });
    if (!(drag.partId && s.partId === drag.partId && samePartMovesAll)) mids.push({ pos: s.a.clone().add(s.b).multiplyScalar(0.5), partId: s.partId });
  }
  drag.refs = { eps, mids, segs };
}

function ppScreenOf(p, rect) {
  const v = p.clone().project(camera);
  if (v.z > 1) return null;
  return { x: (v.x * 0.5 + 0.5) * rect.width, y: (-v.y * 0.5 + 0.5) * rect.height };
}

function ppSegScreenDist(mx, my, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((mx - a.x) * dx + (my - a.y) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return { dist: Math.hypot(mx - (a.x + dx * t), my - (a.y + dy * t)), t };
}

function ppWithOriginalGeometry(drag, fn) {
  const st = drag.stretch;
  if (!st) return fn();
  const mArr = st.meshPosAttr.array;
  const curM = new Float32Array(mArr);
  mArr.set(st.meshOrig);
  st.meshPosAttr.needsUpdate = true;
  let curE = null;
  if (st.edgePosAttr && st.edgeOrig) { curE = new Float32Array(st.edgePosAttr.array); st.edgePosAttr.array.set(st.edgeOrig); st.edgePosAttr.needsUpdate = true; }
  try { return fn(); }
  finally {
    mArr.set(curM); st.meshPosAttr.needsUpdate = true;
    if (curE) { st.edgePosAttr.array.set(curE); st.edgePosAttr.needsUpdate = true; }
  }
}

function ppFindUpToRef(e, drag) {
  if (!drag.refs) return null;
  const rect = renderer.domElement.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  if (mx < 0 || my < 0 || mx > rect.width || my > rect.height) return null;
  const refs = drag.refs;
  const pm = drag.pickMode || null; // null | 'surface' | 'point'
  if (pm !== 'surface') {
    let best = null, bd = pm === 'point' ? 18 : 12;
    for (const ep of refs.eps) {
      const sc = ppScreenOf(ep.pos, rect); if (!sc) continue;
      const d = Math.hypot(sc.x - mx, sc.y - my);
      if (d < bd) { bd = d; best = { kind: pm === 'point' ? 'Corner' : 'Vertex', pos: ep.pos.clone(), partId: ep.partId || null }; }
    }
    if (best) return best;
    bd = pm === 'point' ? 16 : 11;
    for (const mp of refs.mids) {
      const sc = ppScreenOf(mp.pos, rect); if (!sc) continue;
      const d = Math.hypot(sc.x - mx, sc.y - my);
      if (d < bd) { bd = d; best = { kind: 'Midpoint', pos: mp.pos.clone(), partId: mp.partId || null }; }
    }
    if (best) return best;
    if (pm === 'point') return null;
    bd = 8;
    for (const s of refs.segs) {
      const sa = ppScreenOf(s.a, rect), sb = ppScreenOf(s.b, rect); if (!sa || !sb) continue;
      const r = ppSegScreenDist(mx, my, sa, sb);
      if (r.dist < bd) { bd = r.dist; best = { kind: 'Edge', pos: s.a.clone().lerp(s.b, r.t), partId: s.partId || null }; }
    }
    if (best) return best;
  }
  const sketchFace = pickSketchFaceAtEvent(e);
  if (sketchFace && sketchFace.point) {
    return {
      kind: 'Face',
      pos: sketchFace.point.clone(),
      partId: sketchFace.sketch?.targetPartId || null,
      faceIndex: null,
      faceNormal: sketchFace.sketch?.normal ? asVec3(sketchFace.sketch.normal) : null,
    };
  }
  const fh = ppWithOriginalGeometry(drag, () => pickFaceAtEvent(e));
  if (fh && fh.point) {
    if (!drag.isSketch && fh.partId === drag.partId && fh.faceIndex === drag.faceIndex) return null;
    if (drag.isSketch && drag.sketch && drag.sketch.targetPartId === fh.partId && fh.face && fh.face.normal &&
        Math.abs(new THREE.Vector3(...fh.face.normal).dot(drag.normal)) > 0.999 &&
        Math.abs(fh.point.clone().sub(drag.origin).dot(drag.normal)) < 0.01) return null;
    const label = (fh.face && !fh.face.normal) ? 'Surface' : 'Face';
    return {
      kind: label,
      pos: fh.point.clone(),
      partId: fh.partId || null,
      faceIndex: fh.faceIndex ?? null,
      faceNormal: fh.face && fh.face.normal ? new THREE.Vector3(...fh.face.normal) : null,
    };
  }
  return null;
}

function ppUpToDistance(drag, ref) {
  if (drag.isRadialCylinder && drag.cylOrigin) {
    const r = Math.hypot(ref.pos.x - drag.cylOrigin[0], ref.pos.y - drag.cylOrigin[1]);
    return r - (drag.cylRadius || 0);
  }
  return ref.pos.clone().sub(drag.origin).dot(drag.normal);
}

function ppClearUpToVisual() {
  while (ppUpToGroup.children.length) {
    const ch = ppUpToGroup.children.pop();
    ch.geometry?.dispose(); ch.material?.dispose();
  }
}

function ppDrawUpToVisual(drag, ref) {
  ppClearUpToVisual();
  let anchor;
  if (drag.isRadialCylinder) {
    anchor = drag.origin.clone().addScaledVector(drag.normal, drag.deltaMm);
  } else {
    const moved = drag.origin.clone().addScaledVector(drag.normal, drag.deltaMm);
    const off = ref.pos.clone().sub(moved);
    anchor = ref.pos.clone().addScaledVector(drag.normal, -off.dot(drag.normal));
  }
  const g = new THREE.BufferGeometry().setFromPoints([anchor, ref.pos]);
  const line = new THREE.Line(g, new THREE.LineDashedMaterial({ color: 0xf59e0b, dashSize: 4, gapSize: 2.5, depthTest: false, transparent: true }));
  line.computeLineDistances();
  line.renderOrder = 980;
  ppUpToGroup.add(line);
  const dotR = Math.max(camera.position.distanceTo(ref.pos) * 0.009, 0.6);
  const dot = new THREE.Mesh(new THREE.SphereGeometry(dotR, 14, 10), new THREE.MeshBasicMaterial({ color: 0xf59e0b, depthTest: false }));
  dot.position.copy(ref.pos);
  dot.renderOrder = 981;
  ppUpToGroup.add(dot);
}

function ppFmtDelta(deltaMm) {
  const dispVal = toDisplay(deltaMm);
  return (deltaMm >= 0 ? '+' : '') + (prefs.units === 'in' ? dispVal.toFixed(3) : dispVal.toFixed(1));
}

function ppWheelStepInfo(e) {
  // CC-113: Shift = fine, Alt = coarse (Ctrl+wheel zooms the camera instead)
  // CC-130: step auto-scales to the visible view size (or the manual Step pill setting).
  const st = computeAutoWheelStep({ e });
  return { mm: st.mm, label: st.label };
}

function ppApplyDeltaToPreview(drag, e, labelPrefix) {
  const deltaMm = drag.deltaMm;
  if (Math.abs(deltaMm) < 1e-6 && !labelPrefix) {
    ppDistInput.value = fmtLen(0);
    if (drag.stretch && !drag.ctrlNew) applyLiveMeshStretch(drag.stretch, drag.normal, 0);
    clearPpPreview();
    updatePushPullGizmo();
    return;
  }
  const dispVal = toDisplay(deltaMm);
  const dispStr = prefs.units === 'in' ? dispVal.toFixed(3) : dispVal.toFixed(1);
  ppDistInput.value = dispStr;
  let tag = '';
  if (drag.isSketch) {
    buildSketchExtrudePreview(drag.sketch, deltaMm, drag.ctrlNew);
    if (drag.ctrlNew || ppMode === 'new') tag = ' · New Part';
    else if (ppMode === 'cut') tag = ' · Cut';
    else if (ppMode === 'join') tag = ' · Join';
    else if (!drag.sketch.targetPartId) tag = deltaMm < 0 ? ' · Auto' : ' · New Part';
    else if (deltaMm < 0) {
      const thick = estimateTargetThickness(drag.sketch.targetPartId, drag.normal);
      tag = Math.abs(deltaMm) >= thick - 0.25 ? ' · Cut Through' : ' · Cut';
    } else tag = ' · Join';
    ppDragBadge.style.background = (ppMode === 'cut' || (deltaMm < 0 && (drag.sketch.targetPartId || ppMode === 'auto'))) && !drag.ctrlNew && ppMode !== 'new' && ppMode !== 'join' ? '#ef4444' : (drag.ctrlNew ? '#2563eb' : '#10b981');
  } else {
    if (ppBidirectional && !drag.isRadialCylinder) {
      clearPpBrepPreview();
      buildBidirectionalFacePreview(drag.partId, drag.faceIndex, drag.normal, deltaMm);
    } else if ((drag.ctrlNew || drag.throughAll) && !drag.isRadialCylinder) {
      clearPpBrepPreview();
      buildDragPreview(drag.partId, drag.faceIndex, drag.normal, deltaMm);
    } else {
      schedulePpBrepPreview(drag, deltaMm);
    }
    tag = drag.isRadialCylinder ? ' · Radius' : (ppBidirectional ? ' · Bidirectional' : (drag.throughAll ? ' · Through All' : (drag.ctrlNew ? ' · New Part' : '')));
    ppDragBadge.style.background = drag.ctrlNew ? '#2563eb' : (drag.throughAll || ppMode === 'cut' ? '#ef4444' : (deltaMm >= 0 ? '#10b981' : '#ef4444'));
  }
  if (labelPrefix) {
    ppDragBadge.textContent = labelPrefix + ' (' + ppFmtDelta(deltaMm) + ' ' + prefs.units + ')';
    ppDragBadge.style.background = drag.throughAll ? '#ef4444' : '#d97706';
  } else if (ppBidirectional) {
    const absDisp = prefs.units === 'in' ? toDisplay(Math.abs(deltaMm)).toFixed(3) : toDisplay(Math.abs(deltaMm)).toFixed(1);
    ppDragBadge.textContent = '±' + absDisp + ' ' + prefs.units + (drag.isSketch ? tag + ' · Bidirectional' : tag);
  } else {
    ppDragBadge.textContent = ppFmtDelta(deltaMm) + ' ' + prefs.units + tag;
  }
  if (e && e.clientX != null) {
    ppDragBadge.style.left = (e.clientX + 14) + 'px';
    ppDragBadge.style.top = (e.clientY - 26) + 'px';
  }
  ppDragBadge.style.display = 'none';
  updatePushPullGizmo();
}

function ppStickyHint(drag) {
  const st = ppWheelStepInfo(null).label;
  const fine = ppWheelStepInfo({ shiftKey: true }).label;
  statusHintEl.textContent = 'Push/Pull: ' + ppFmtDelta(drag.deltaMm) + ' ' + prefs.units + (drag.upTo ? ' · ' + drag.upTo : '') +
    ' — Drag arrows, hover the distance pill and scroll ±' + st + ', or type a distance • Enter to apply · Esc cancels';
}

function ppEndOnScreenDelta(e, drag) {
  // CC-223: looking straight at a face (|normal . view| > 0.85) makes the ray/axis
  // projection blow up (small drag -> huge distance). Use screen-vertical drag instead.
  if (!e || e.clientY == null || !drag || !drag.normal) return null;
  const view = new THREE.Vector3();
  camera.getWorldDirection(view);
  const n = asVec3(drag.normal).clone().normalize();
  if (Math.abs(n.dot(view)) <= 0.85) return null;
  if (!Number.isFinite(drag.screenStartY)) drag.screenStartY = Number.isFinite(drag.downY) ? drag.downY : e.clientY;
  const dyPx = drag.screenStartY - e.clientY; // up = positive
  const wpp = dimWorldPerPx(asVec3(drag.origin));
  const towardCam = n.dot(camera.position.clone().sub(asVec3(drag.origin))) >= 0 ? 1 : -1;
  return dyPx * wpp * towardCam;
}

function ppUpdateFromArrowDrag(e) {
  const drag = ppDrag;
  if (!drag) return;
  const screenD = ppEndOnScreenDelta(e, drag);
  let t = 0;
  if (screenD == null) {
    t = rayAxisParamStable(e, drag.origin, drag.normal);
    if (!Number.isFinite(t)) return;
  }
  let delta = screenD != null ? (drag.dragBaseDeltaMm || 0) + screenD : (drag.dragBaseDeltaMm || 0) + (t - (drag.dragStartT || 0));
  const step = computeAutoWheelStep({ e, worldPt: drag.origin }).mm;
  if (!e.altKey && step > 0) delta = snapToStep(delta, step);
  drag.deltaMm = delta;
  drag.wheelDeltaMm = delta;
  drag.lastShownDeltaMm = delta;
  if (Math.abs(delta) >= 0.05) drag.lastNonZeroDeltaMm = delta;
  drag.upTo = null;
  drag.upToRef = null;
  ppClearUpToVisual();
  ppApplyDeltaToPreview(drag, e, null);
  syncPpDistPill();
  if (drag.sticky) ppStickyHint(drag);
  if (ppDragBadge.style.display !== 'none' && e && e.clientX != null) {
    ppDragBadge.style.left = (e.clientX + 14) + 'px';
    ppDragBadge.style.top = (e.clientY - 26) + 'px';
  }
}

function ppPointerOnUi(e) {
  const t = e && e.target;
  if (!t || !t.closest) return false;
  if (t === renderer.domElement) return false;
  return !!t.closest('.float-hud, .hud, button, input, select, textarea, .sidebar, .inspector, #parts-list, .modal, .dialog, .cc-flyout, .ctx-menu, .cc-ctx-menu, .cc-ctx-popover, #part-ctx-menu, .cad-dropdown-panel, .topbar, .toolbar, #status-bar, .status-bar, .view-panel, #view-panel');
}

function ppUpdateFromHover(e) {
  const drag = ppDrag;
  if (!drag || drag.freezeCommit) return;
  // CC-224: moving the cursor onto the Push/Pull HUD (e.g. to click New Part) must not change the distance.
  if (ppPointerOnUi(e)) return;
  const screenD = ppEndOnScreenDelta(e, drag);
  let t = 0;
  if (screenD == null) {
    t = rayAxisParamStable(e, drag.origin, drag.normal);
    if (!Number.isFinite(t)) return;
  }
  let delta = screenD != null ? (drag.dragBaseDeltaMm || 0) + screenD : (drag.dragBaseDeltaMm || 0) + (t - (drag.dragStartT ?? drag.startT ?? 0));
  const step = computeAutoWheelStep({ e, worldPt: drag.origin }).mm;
  if (!e.altKey && step > 0) delta = snapToStep(delta, step);
  drag.deltaMm = delta;
  drag.wheelDeltaMm = delta;
  drag.lastShownDeltaMm = delta;
  if (Math.abs(delta) >= 0.05) drag.lastNonZeroDeltaMm = delta;
  drag.upTo = null;
  drag.upToRef = null;
  ppClearUpToVisual();
  ppApplyDeltaToPreview(drag, e, null);
  syncPpDistPill();
  if (drag.sticky) ppStickyHint(drag);
  if (typeof syncHudDimsFromLive === 'function') syncHudDimsFromLive();
  if (ppDragBadge.style.display !== 'none' && e && e.clientX != null) {
    ppDragBadge.style.left = (e.clientX + 14) + 'px';
    ppDragBadge.style.top = (e.clientY - 26) + 'px';
  }
}

async function ppCommitDrag(drag) {
  ppDrag = null;
  controls.enabled = true;
  clearPpPreview();
  ppClearUpToVisual();
  hidePushPullReadout();
  ppSuppressNextClick = true;
  setTimeout(() => { ppSuppressNextClick = false; }, 180);
  const commitMm = resolvePushPullCommitMm({
    deltaMm: drag.deltaMm,
    lastNonZeroDeltaMm: drag.lastNonZeroDeltaMm,
    typedMm: parseLenMm(ppDistInput.value),
    hudMm: hudParseLen(hudDims.typedText?.('distance') || ''),
    shownMm: parseLenMm(ppDistInput.value),
  });
  if (pushPullCommitReady(commitMm)) drag.deltaMm = commitMm;
  if (Math.abs(drag.deltaMm) < 0.01 && !(drag.isSketch && ppThroughInput.checked)) {
    applyLiveMeshStretch(drag.stretch, drag.normal, 0);
    selectedFace = null;
    hideHuds();
    refreshHighlights();
    return true;
  }
  if (drag.isSketch) {
    await commitSketchExtrude(drag.sketch, drag.deltaMm, drag.ctrlNew || sketchExtrudeMakesNewPart(), ppThroughInput.checked);
    return true;
  }
  if (drag.ctrlNew) {
    const faceSk = extractFaceRectSketch(drag.partId, drag.faceIndex, drag.face);
    if (faceSk) {
      await commitSketchExtrude(faceSk, drag.deltaMm, true, false);
      selectedFace = null;
      return true;
    }
  }
  const resolvedLink = drag.upToRef ? upToResolveTargetFace(drag, drag.upToRef) : null;
  const bi = !!ppBidirectional && !drag.isRadialCylinder;
  const opp = bi && drag.face && drag.face.normal ? ppFindOppositeFace(drag.partId, drag.face.normal) : null;
  const dispVal = toDisplay(drag.deltaMm);
  const dispStr = prefs.units === 'in' ? dispVal.toFixed(3) : dispVal.toFixed(1);
  const pushDist = Math.abs(drag.deltaMm) >= 0.01 ? drag.deltaMm : parseLenMm(ppDistInput.value);
  const ok = await ppApplyFaceDistance({
    partId: drag.partId,
    facePoint: pushPullFacePoint(drag.partId, drag.face, drag.hitPoint),
    normal: (drag.face && drag.face.normal) || [drag.normal.x, drag.normal.y, drag.normal.z],
  }, pushDist);
  if (!ok) {
    // Keep the face selected so the inline Use Max button can finish the job.
    selectedFace = { partId: drag.partId, faceIndex: drag.faceIndex, face: drag.face, hitPoint: drag.hitPoint };
    selectedFaces = [selectedFace];
    ppDistInput.value = fmtLen(drag.deltaMm);
    if (drag.face) openPushPullHud(selectedFace);
  }
  if (ok) {
    let biApplied = false;
    if (bi && opp && opp.face && opp.face.normal) {
      biApplied = await ppApplyFaceDistance({
        partId: drag.partId,
        facePoint: opp.face.centroid,
        normal: opp.face.normal,
      }, drag.deltaMm);
    }
    ppBidirectional = false;
    selectedFace = null;
    hideHuds();
    hidePushPullReadout();
    showToast(biApplied
      ? 'Push / Pull symmetric ±' + Math.abs(dispVal).toFixed(prefs.units === 'in' ? 3 : 1) + ' ' + prefs.units
      : 'Push / Pull ' + (drag.deltaMm >= 0 ? '+' : '') + dispStr + ' ' + prefs.units + (drag.upTo ? ' · ' + drag.upTo : ''));
    statusHintEl.textContent = 'Push / Pull ' + (drag.deltaMm >= 0 ? '+' : '') + dispStr + ' ' + prefs.units + '. Click a face to Push / Pull again.';
    if (drag.face && drag.face.normal && !drag.isRadialCylinder) {
      if (resolvedLink) {
        recordUpToLink(drag.partId, drag.face.normal, resolvedLink.targetPartId, resolvedLink.targetNormal);
      } else {
        unlinkUpToFollower(drag.partId, drag.face.normal);
      }
      await propagateUpToLinks(drag.partId, drag.face.normal);
    }
    return true;
  } else {
    applyLiveMeshStretch(drag.stretch, drag.normal, 0);
    refreshHighlights();
    return false;
  }
}

function ppCancelDrag(clearSelection = false) {
  if (ppDrag) {
    const drag = ppDrag;
    ppDrag = null;
    controls.enabled = true;
    applyLiveMeshStretch(drag.stretch, drag.normal, 0);
    clearPpPreview();
    ppClearUpToVisual();
  }
  if (clearSelection) {
    ppBidirectional = false;
    hideHuds();
    clearPpPreview();
    hidePpDistPill();
    if (typeof ppHidePinchWarning === 'function') ppHidePinchWarning();
    ppBrep.failed = null;
    // Closing Push/Pull keeps the face; it only cancels the extrusion.
    if (activeSketch) {
      selectedSketch = activeSketch;
      activeSketch = null;
    }
  }
  refreshHighlights();
  updatePushPullGizmo();
}

function clearPushPullToast() {
  if (toastEl) toastEl.classList.add('hidden');
}

function ppStartWheelMode(tgt, e) {
  if (ppDrag) ppCancelDrag(false);
  clearPushPullToast();
  ppBeginDrag(tgt, e, true);
  ppDrag.deltaMm = 0;
  ppDrag.wheelDeltaMm = 0;
  ppDrag.sticky = true;
  ppDrag.draggingArrow = false;
  ppDrag.faceDrag = false;
  ppDistInput.value = fmtLen(0);
  ppStickyHint(ppDrag);
  updatePushPullGizmo();
  updatePpDistPill();
  syncHudDimsFromLive();
}

function ppTargetFromEvent(e) {
  const sketchHit = pickSketchFaceAtEvent(e, 8);
  const solidHit = pickFaceAtEvent(e);
  const sketchCloser = sketchHit && (!solidHit || camera.position.distanceTo(sketchHit.point) <= camera.position.distanceTo(solidHit.point) + 0.4);
  if (sketchCloser) {
    const sk = sketchHit.sketch;
    selectedSketch = sk;
    activeSketch = sk;
    const [cu, cv] = sketchCentroidUV(sk);
    const origin = sk.planeOrigin.clone().addScaledVector(sk.uAxis, cu).addScaledVector(sk.vAxis, cv);
    return { isSketch: true, origin, normal: sk.normal.clone(), sketch: sk };
  }
  if (solidHit && solidHit.face && solidHit.face.normal) {
    selectedPartId = solidHit.partId;
    selectedFace = { partId: solidHit.partId, faceIndex: solidHit.faceIndex, face: solidHit.face, hitPoint: [solidHit.point.x, solidHit.point.y, solidHit.point.z] };
    selectedFaces = [selectedFace];
    const c = solidHit.face.centroid || [solidHit.point.x, solidHit.point.y, solidHit.point.z];
    return {
      isSketch: false,
      origin: new THREE.Vector3(c[0], c[1], c[2]),
      normal: new THREE.Vector3(solidHit.face.normal[0], solidHit.face.normal[1], solidHit.face.normal[2]).normalize(),
      partId: solidHit.partId,
      faceIndex: solidHit.faceIndex,
      face: solidHit.face,
      hitPoint: selectedFace.hitPoint,
    };
  }
  return null;
}

renderer.domElement.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  if (ppDrag && ppDrag.sticky) {
    const frozen = resolvePushPullCommitMm({
      deltaMm: ppDrag.deltaMm,
      lastNonZeroDeltaMm: ppDrag.lastNonZeroDeltaMm,
      typedMm: parseLenMm(ppDistInput.value),
      hudMm: hudParseLen(document.querySelector('#hud-dim-fields input')?.value || ''),
      shownMm: parseLenMm(ppDistInput.value),
    });
    const kept = pushPullCommitReady(frozen) ? frozen : ppDrag.lastNonZeroDeltaMm;
    if (pushPullCommitReady(kept)) {
      ppDrag.freezeCommit = true;
      ppDrag.frozenCommitMm = kept;
      ppDrag.deltaMm = kept;
      ppDistInput.value = fmtLen(kept);
    }
  }
  if (ctxMenuEl) {
    // Clicking outside the open Push/Pull right-click menu dismisses it without committing/cancelling Push/Pull
    closePartContextMenu();
    e.stopImmediatePropagation();
    e.preventDefault();
    ppSuppressNextClick = true; setTimeout(() => { ppSuppressNextClick = false; }, 120);
    return;
  }
  const tgt = getActivePpTarget();
  if (ppGizmoGroup.visible && tgt) {
    const rect = renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(ppGizmoHandles, false);
    if (hits.length) {
      if (!ppDrag) {
        ppBeginDrag(tgt, e, false);
      } else {
        ppDrag.draggingArrow = true;
        ppDrag.dragStartT = rayAxisParam(e, ppDrag.origin, ppDrag.normal);
        ppDrag.dragBaseDeltaMm = ppDrag.deltaMm || 0;
        ppDrag.pointerId = e.pointerId;
        ppDrag.downX = e.clientX;
        ppDrag.downY = e.clientY;
        controls.enabled = false;
      }
      renderer.domElement.setPointerCapture?.(e.pointerId);
      e.stopImmediatePropagation();
      e.preventDefault();
      return;
    }
  }
  if (activeTool === 'push_pull' && !ppDrag) {
    const tgt = ppTargetFromEvent(e);
    if (tgt) {
      if (tgt.isSketch) openPushPullHudForSketch(tgt.sketch);
      else if (selectedFace) openPushPullHud(selectedFace);
      clearPushPullToast();
      customOrbit = null;
      ppBeginDrag(tgt, e, false);
      ppDrag.faceDrag = true;
      ppDrag.sticky = false;
      renderer.domElement.setPointerCapture?.(e.pointerId);
      e.stopImmediatePropagation();
      e.preventDefault();
      syncHudDimsFromLive();
    }
  }
}, true);

window.addEventListener('pointermove', (e) => {
  if (!ppDrag) return;
  if (ppDrag.draggingArrow || ppDrag.faceDrag) {
    ppUpdateFromArrowDrag(e);
  } else if (ppDrag.sticky) {
    ppUpdateFromHover(e);
  }
  syncHudDimsFromLive();
});

window.addEventListener('pointerup', async (e) => {
  if (!ppDrag) return;
  if (ppDrag.pointerId != null && e.pointerId !== ppDrag.pointerId && ppDrag.faceDrag) return;
  const drag = ppDrag;
  const movedPx = Math.hypot(e.clientX - (drag.downX ?? e.clientX), e.clientY - (drag.downY ?? e.clientY));
  if (drag.faceDrag && drag.draggingArrow) {
    renderer.domElement.releasePointerCapture?.(e.pointerId);
    drag.draggingArrow = false;
    drag.faceDrag = false;
    controls.enabled = true;
    const shownDist = resolvePushPullCommitMm({
      deltaMm: drag.deltaMm,
      lastNonZeroDeltaMm: drag.lastShownDeltaMm ?? drag.lastNonZeroDeltaMm,
      typedMm: parseLenMm(ppDistInput.value),
      hudMm: hudParseLen(document.querySelector('#hud-dim-fields input')?.value || hudDims.typedText?.('distance') || ''),
      shownMm: parseLenMm(ppDistInput.value),
    });
    const releaseMm = pushPullCommitReady(shownDist) ? shownDist : (movedPx >= 5 ? drag.lastNonZeroDeltaMm : 0);
    if (movedPx >= 5 && pushPullCommitReady(releaseMm)) {
      drag.deltaMm = releaseMm;
      await ppCommitDrag(drag);
      return;
    }
    drag.sticky = true;
    drag.dragStartT = rayAxisParam(e, drag.origin, drag.normal);
    drag.dragBaseDeltaMm = drag.deltaMm || 0;
    ppStickyHint(drag);
    syncPpDistPill();
    syncHudDimsFromLive();
    return;
  }
  if (drag.sticky) {
    // CC-224: a click on the Push/Pull HUD (mode buttons, close) is not a second click in the viewport.
    if (ppPointerOnUi(e)) return;
    const commitMm = pushPullCommitReady(drag.frozenCommitMm) ? drag.frozenCommitMm
      : (pushPullCommitReady(drag.deltaMm) ? drag.deltaMm : drag.lastNonZeroDeltaMm);
    drag.freezeCommit = false;
    if (pushPullCommitReady(commitMm)) {
      drag.deltaMm = commitMm;
      await ppCommitDrag(drag);
    }
  }
});

function isPpWheelActive() {
  // Wheel zooms everywhere; Push/Pull distance changes only when the cursor is over the distance pill.
  return false;
}

window.addEventListener('wheel', (e) => {
  if (!isPpWheelActive()) return;
  if (e.ctrlKey && !e.altKey) return; // CC-113: Ctrl+wheel still zooms the camera mid-Push/Pull
  const el = e.target;
  if (el && el.closest) {
    // Allow normal scrolling inside sidebars, inspector, modals, menus, and form inputs
    if (el.closest('.sidebar, .inspector, #parts-list, .modal, .dialog, .cc-flyout, .ctx-menu, .cc-ctx-menu, .cc-ctx-popover, #part-ctx-menu, #hist-edit-pop, .mat-popover')) return;
    if (el.closest('input, textarea, select')) return;
  }
  if (typeof isWheelScrubbableInput === 'function' && isWheelScrubbableInput(document.activeElement) && document.activeElement !== ppDistInput) {
    if (el === document.activeElement || (el && el.closest && el.closest('.sidebar, .inspector, .float-hud, .hud'))) return;
  }
  e.preventDefault();
  e.stopImmediatePropagation();
  if (!ppDrag) {
    const tgt = getActivePpTarget();
    if (!tgt) return;
    if (hudPushPull.classList.contains('hidden')) {
      if (tgt.isSketch) openPushPullHudForSketch(tgt.sketch);
      else if (selectedFace) openPushPullHud(selectedFace);
    }
    ppStartWheelMode(tgt, null);
  }
  let dy = e.deltaY;
  if (e.deltaMode === 1) dy *= 16; else if (e.deltaMode === 2) dy *= 100;
  if (!dy) return;
  const step = ppWheelStepInfo(e);
  const dir = dy < 0 ? 1 : -1;
  const base = (ppDrag.upTo ? ppDrag.deltaMm : (ppDrag.wheelDeltaMm ?? ppDrag.deltaMm)) || 0;
  const next = Math.round((base + dir * step.mm) * 1e6) / 1e6;
  ppDrag.wheelDeltaMm = next;
  ppDrag.deltaMm = next;
  ppDrag.upTo = null;
  ppDrag.upToRef = null;
  ppClearUpToVisual();
  ppApplyDeltaToPreview(ppDrag, e, null);
  const fine = ppWheelStepInfo({ shiftKey: true }).label;
  const coarse = ppWheelStepInfo({ altKey: true }).label;
  statusHintEl.textContent = 'Push/Pull: ' + ppFmtDelta(ppDrag.deltaMm) + ' ' + prefs.units + ' — Wheel: ' + step.label + ' · Shift: ' + fine + ' · Alt: ' + coarse + ' — type distance • Enter to apply · Esc cancels';
}, { passive: false, capture: true });

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && ctxMenuEl) {
    e.preventDefault(); e.stopImmediatePropagation();
    closePartContextMenu();
    document.getElementById('cad-context-bar')?.classList.add('hidden'); window.__cc221CtxClosed = true; // CC-221
    document.querySelectorAll('#ref-part-menu, #ref-ctx-menu').forEach((m) => { m.style.display = 'none'; }); // CC-221
    return;
  }
  const ppOpen = !!ppDrag || (ppGizmoGroup.visible && !!getActivePpTarget());
  if (!ppOpen) return;
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
  if (e.key === 'Escape') {
    e.preventDefault(); e.stopImmediatePropagation();
    if (ppDrag && ppDrag.pickMode) {
      ppDrag.pickMode = null;
      ppStickyHint(ppDrag);
      return;
    }
    ppCancelDrag(true);
    statusHintEl.textContent = 'Push/Pull cancelled.';
  } else if (e.key === 'Enter' && ppDrag && ppDrag.sticky && !vcbBuffer.length) {
    e.preventDefault(); e.stopImmediatePropagation();
    ppCommitDrag(ppDrag);
  }
}, true);

window.ChipCADPP = {
  isActive: () => !!ppDrag,
  isSticky: () => !!(ppDrag && ppDrag.sticky),
  isDraggingArrow: () => !!(ppDrag && ppDrag.draggingArrow),
  getDelta: () => (ppDrag ? ppDrag.deltaMm : null),
  getWheelDelta: () => (ppDrag ? ppDrag.wheelDeltaMm : null),
  getUpTo: () => (ppDrag ? ppDrag.upTo : null),
  getBadge: () => ppDragBadge.textContent,
  getUpToLinks: () => upToLinks.map(l => ({ ...l })),
  isBidirectional: () => !!ppBidirectional,
  isThroughAll: () => ppIsThroughAllActive(),
  getPickMode: () => (ppDrag ? ppDrag.pickMode || null : null),
  getMode: () => ppMode,
  getRefs: () => (ppDrag && ppDrag.refs ? { eps: ppDrag.refs.eps.length, mids: ppDrag.refs.mids.length } : null),
};
// ==== end CC-63 ====

// ---- Draw Rectangle (R) & Circle (C) State ----
let drawState = null;

function clearGroup(g) {
  if (typeof toolPreviewGroup !== 'undefined' && g === toolPreviewGroup) hideTapePreviewLabel();
  while (g.children.length) {
    const ch = g.children.pop();
    ch.traverse?.(o => { o.geometry?.dispose(); o.material?.dispose(); });
  }
}

function clearActiveSketch() {
  activeSketch = null;
  clearGroup(sketchGroup);
}

function isRectDrawTool(tool = activeTool) {
  return isRectTool(tool);
}

function currentRectKind(e) {
  if (activeTool === 'center_rect') return (e && (e.ctrlKey || e.metaKey)) ? 'corner' : 'center';
  if (e && (e.ctrlKey || e.metaKey)) return rectKind === 'center' ? 'corner' : 'center';
  return rectKind;
}

function setRectKind(kind, persist = true) {
  rectKind = kind === 'center' ? 'center' : 'corner';
  if (persist) {
    try { localStorage.setItem('chipcad.rectKind', rectKind); } catch (_) {}
  }
  syncRectHintBar();
}

function rectHintText() {
  if (rectKind === 'center') {
    return 'Center Rectangle: Click the center, then drag out a corner (or type W, H + Enter). Ctrl = Corner. Esc cancels.';
  }
  return 'Corner Rectangle (R): Click start corner, then opposite corner (or type W, H + Enter). Ctrl = Center. Esc cancels.';
}

function ensureRectHintBar() {
  let bar = document.getElementById('rect-hint-bar');
  if (bar) return bar;
  bar = document.createElement('div');
  bar.id = 'rect-hint-bar';
  bar.className = 'rect-hint-bar hidden';
  bar.innerHTML = '<span class="rect-hint-lbl">Rectangle</span>'
    + '<button type="button" data-rect-kind="corner">Corner</button>'
    + '<button type="button" data-rect-kind="center">Center</button>'
    + '<span class="rect-hint-mod">Plane</span>'
    + '<button type="button" data-sketch-plane="auto">Auto</button>'
    + '<button type="button" data-sketch-plane="ground">Ground</button>'
    + '<button type="button" data-sketch-plane="front">Front</button>'
    + '<button type="button" data-sketch-plane="side">Side</button>'
    + '<button type="button" data-sketch-plane="face">Face</button>'
    + '<span class="rect-hint-mod">Ctrl switches</span>';
  (document.getElementById('viewport-wrap') || document.body).appendChild(bar);
  bar.addEventListener('pointerdown', (e) => e.stopPropagation());
  bar.addEventListener('click', (e) => {
    const planeBtn = e.target.closest('[data-sketch-plane]');
    if (planeBtn) {
      setSketchPlaneMode(planeBtn.dataset.sketchPlane);
      return;
    }
    const btn = e.target.closest('[data-rect-kind]');
    if (!btn) return;
    setRectKind(btn.dataset.rectKind);
    if (btn.dataset.rectKind === 'center' && activeTool === 'rect') setTool('center_rect');
    else if (btn.dataset.rectKind === 'corner' && activeTool === 'center_rect') setTool('rect');
    else if (statusHintEl) statusHintEl.textContent = rectHintText();
  });
  return bar;
}

function syncRectHintBar() {
  const bar = ensureRectHintBar();
  const on = isRectDrawTool();
  bar.classList.toggle('hidden', !on);
  bar.querySelectorAll('[data-rect-kind]').forEach((b) => {
    b.classList.toggle('active', b.dataset.rectKind === rectKind);
  });
  bar.querySelectorAll('[data-sketch-plane]').forEach((b) => {
    b.classList.toggle('active', b.dataset.sketchPlane === sketchPlaneMode);
  });
}

function hideRectHintBar() {
  document.getElementById('rect-hint-bar')?.classList.add('hidden');
}

function rectBoundsFromDraw(ds) {
  const kind = ds.rectKind || 'corner';
  if (kind === 'center') return rectFromCenter(ds.u0, ds.v0, ds.u1, ds.v1);
  return rectFromCorners(ds.u0, ds.v0, ds.u1, ds.v1);
}

function circleFrom3Points(a, b, c) {
  const [ax, ay] = a, [bx, by] = b, [cx, cy] = c;
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
  const u = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const v = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  return { u, v, radius: Math.hypot(ax - u, ay - v) };
}

function finishCircleFace(sk) {
  drawState = null;
  setDragReadout(null);
  showSnapVisual(null);
  if (!sk.id) sk.id = 'sk_' + (nextLocalId++);
  sk.closed = true;
  sk.kind = 'circle';
  if (!drawnSketches.includes(sk)) drawnSketches.push(sk);
  selectedSketch = sk;
  activeSketch = null;
  clearGroup(sketchGroup);
  renderDrawnSketches();
  renderer.render(scene, camera);
  hideHuds();
  const hint = 'Circle placed as a flat face. Right-click the face for Push/Pull and more.';
  if (statusHintEl) statusHintEl.textContent = hint;
  maybeAutoDimensionSketch(sk);
  commitClientScene('circle', 'Circle');
}

function finishRectangleFace(sk) {
  drawState = null;
  setDragReadout(null);
  showSnapVisual(null);
  if (!sk.id) sk.id = 'sk_' + (nextLocalId++);
  sk.closed = true;
  sk.kind = 'rect';
  if (!drawnSketches.includes(sk)) drawnSketches.push(sk);
  healWeldedFaces();
  selectedSketch = sk;
  activeSketch = null;
  clearGroup(sketchGroup);
  clearLiveDrawDims();
  if (typeof hudDims !== 'undefined' && hudDims) hudDims.hide();
  maybeAutoDimensionSketch(sk);
  applyAutoSketchConstraints(sk);
  renderDrawnSketches();
  renderer.render(scene, camera);
  selectedFace = null;
  refreshHighlights();
  hideHuds();
  const hint = 'Rectangle placed as a flat face. Right-click or left-click the face for Push/Pull and more.';
  if (statusHintEl) statusHintEl.textContent = hint;
  showToast(hint);
  commitClientScene('rect', 'Rectangle');
  // CC-224: the typed "w,h" must not linger in the measurement box for the next tool.
  vcbBuffer = '';
  updateVcbPill();
}

function allPickableSketches() {
  const all = drawnSketches.slice();
  if (activeSketch && !all.includes(activeSketch)) all.push(activeSketch);
  return all;
}

function pointInSketchFace(sk, uv) {
  if (!sk || !uv) return false;
  const inHole = (holes) => (holes || []).some(hole => {
    if (!hole || hole.length < 3) return false;
    let insideHole = false;
    for (let i = 0, j = hole.length - 1; i < hole.length; j = i++) {
      const xi = hole[i][0], yi = hole[i][1], xj = hole[j][0], yj = hole[j][1];
      const hit = ((yi > uv[1]) !== (yj > uv[1])) && (uv[0] < (xj - xi) * (uv[1] - yi) / ((yj - yi) || 1e-12) + xi);
      if (hit) insideHole = !insideHole;
    }
    return insideHole;
  });
  if (sk.kind === 'rect') return pointInRect(uv[0], uv[1], sk) && !inHole(sk.holes);
  if (sk.kind === 'circle') return Math.hypot(uv[0] - sk.u, uv[1] - sk.v) <= (sk.radius || 0) + 0.05;
  const pts = sampleSketchOutlineUV(sk) || [];
  if (pts.length < 3) return false;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
    const intersect = ((yi > uv[1]) !== (yj > uv[1])) && (uv[0] < (xj - xi) * (uv[1] - yi) / ((yj - yi) || 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside && !inHole(sk.holes);
}

function sketchFaceScreenDistance(e, sk) {
  const uv = sampleSketchOutlineUV(sk) || [];
  if (uv.length < 3) return Infinity;
  const rect = renderer.domElement.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  const pts = [];
  for (const [u, v] of uv) {
    const sc = projectToScreen(uvToWorld(sk, u, v, 0));
    if (!sc) return Infinity;
    pts.push(sc);
  }
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const yi = pts[i].y, yj = pts[j].y;
    const hit = ((yi > my) !== (yj > my)) && (mx < (pts[j].x - pts[i].x) * (my - yi) / ((yj - yi) || 1e-12) + pts[i].x);
    if (hit) inside = !inside;
  }
  if (inside) return 0;
  let best = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 1e-6 ? ((mx - a.x) * dx + (my - a.y) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    best = Math.min(best, Math.hypot(mx - (a.x + dx * t), my - (a.y + dy * t)));
  }
  return best;
}

function pickSketchFaceAtEvent(e, tolPx = 0) {
  const sketches = allPickableSketches();
  let near = null;
  let nearD = tolPx > 0 ? tolPx : -1;
  for (let i = sketches.length - 1; i >= 0; i--) {
    const sk = sketches[i];
    if (!sk || !sk.closed || !sk.planeOrigin || !sk.normal) continue;
    const origin = asVec3(sk.planeOrigin);
    const normal = asVec3(sk.normal);
    const hit = rayIntersectPlane(e, origin, normal);
    if (!hit) continue;
    const uv = worldToUV({ ...sk, planeOrigin: origin, uAxis: asVec3(sk.uAxis), vAxis: asVec3(sk.vAxis) }, hit);
    if (pointInSketchFace(sk, uv)) return { sketch: sk, point: hit };
    if (tolPx > 0) {
      const d = sketchFaceScreenDistance(e, sk);
      if (d <= nearD) { nearD = d; near = { sketch: sk, point: hit }; }
    }
  }
  return near;
}

function selectSketchFace(sk) {
  selectedSketch = sk;
  selectedFace = null;
  selectedFaces = [];
  selectedEdges = [];
  selectedVertex = null;
  selectedPartId = sk.targetPartId || selectedPartId;
  if (window.ChipCADSketchSelect && sk && sk.id) {
    window.ChipCADSketchSelect.applyBox([sk.id], false);
  }
  renderDrawnSketches();
  refreshHighlights();
}

function selectedSketchList() {
  const ids = new Set();
  if (selectedSketch && selectedSketch.id) ids.add(selectedSketch.id);
  const sel = window.ChipCADSketchSelect && window.ChipCADSketchSelect.getSelection
    ? window.ChipCADSketchSelect.getSelection() : [];
  for (const s of sel) if (s && s.id) ids.add(s.id);
  return drawnSketches.filter(sk => ids.has(sk.id));
}

function cloneSketchTranslated(sk, delta) {
  const copy = JSON.parse(JSON.stringify(sk, (_k, val) => (val && val.isVector3) ? [val.x, val.y, val.z] : val));
  copy.id = 'sk_' + (nextLocalId++);
  const d = delta.isVector3 ? delta : new THREE.Vector3(delta.x || delta[0] || 0, delta.y || delta[1] || 0, delta.z || delta[2] || 0);
  if (copy.planeOrigin) copy.planeOrigin = asVec3(copy.planeOrigin).add(d);
  if (copy.uAxis) copy.uAxis = asVec3(copy.uAxis);
  if (copy.vAxis) copy.vAxis = asVec3(copy.vAxis);
  if (copy.normal) copy.normal = asVec3(copy.normal);
  if (Array.isArray(copy.worldPoints)) {
    copy.worldPoints = copy.worldPoints.map(p => asVec3(p).add(d));
  }
  return copy;
}

function translateSketchInPlace(sk, delta) {
  if (!sk) return;
  if (sk.planeOrigin) sk.planeOrigin = asVec3(sk.planeOrigin).add(delta);
  if (Array.isArray(sk.worldPoints)) sk.worldPoints = sk.worldPoints.map(p => asVec3(p).add(delta));
}

let faceCaddyEl = null;
function closeFaceCaddy() {
  if (faceCaddyEl) { faceCaddyEl.remove(); faceCaddyEl = null; }
}

function startPushPullOnSketch(sk) {
  if (!sk) return;
  selectedSketch = sk;
  activeSketch = sk;
  renderSketchShape(sk, 0x10b981);
  setTool('push_pull');
}

function startDrawOnSketch(sk, tool) {
  if (!sk) return;
  selectedSketch = sk;
  sketchDrawPlane = {
    planeOrigin: sk.planeOrigin.clone(),
    uAxis: sk.uAxis.clone(),
    vAxis: sk.vAxis.clone(),
    normal: sk.normal.clone(),
    targetPartId: sk.targetPartId || null,
  };
  setTool(tool);
  if (statusHintEl) statusHintEl.textContent = 'Drawing on the rectangle face — click to start.';
}

function addLooseEdge(a, b) {
  const start = asVec3(a);
  const end = asVec3(b);
  if (start.distanceTo(end) < 0.05) return;
  const exists = drawnSketches.some((sk) => {
    if (!sk || sk.closed) return false;
    const pts = (sk.worldPoints || []).map(asVec3);
    if (pts.length < 2) return false;
    const p0 = pts[0], p1 = pts[pts.length - 1];
    return (p0.distanceTo(start) < 1e-4 && p1.distanceTo(end) < 1e-4)
      || (p0.distanceTo(end) < 1e-4 && p1.distanceTo(start) < 1e-4);
  });
  if (exists) return;
  const basis = linePlaneBasis(start, end);
  drawnSketches.push({
    id: 'sk_' + (nextLocalId++),
    kind: 'polyline',
    closed: false,
    planeOrigin: start.clone(),
    uAxis: basis.uAxis,
    vAxis: basis.vAxis,
    normal: basis.normal,
    worldPoints: [start.clone(), end.clone()],
    pathSegs: [{ kind: 'line', a: [start.x, start.y, start.z], b: [end.x, end.y, end.z] }],
  });
}

function deleteSketchFace(sk) {
  if (!sk) return;
  const border = sketchWorldSegments(sk);
  const idx = drawnSketches.indexOf(sk);
  if (idx !== -1) drawnSketches.splice(idx, 1);
  for (const seg of border) addLooseEdge(seg.a, seg.b);
  dropDimsAttachedTo(sk && sk.id ? [sk.id] : [], [], border);
  dropOrphanDims();
  if (selectedSketch === sk) selectedSketch = null;
  if (activeSketch === sk) clearActiveSketch();
  renderDrawnSketches();
  closeFaceCaddy();
  showToast('Deleted face, kept edges');
  commitClientScene('eraser', 'Delete sketch face');
}

async function deleteSolidFace(faceRec) {
  if (!faceRec || !faceRec.partId) return;
  const eng = ensureInferenceEngine();
  const part = appState?.parts.find((p) => p.id === faceRec.partId);
  if (!part || !eng) return;
  const remaining = [];
  for (const face of part.faces || []) {
    if (face.index === faceRec.faceIndex) continue;
    const edges = eng.getFaceEdges(faceRec.partId, face.index) || [];
    if (edges.length < 3) continue;
    remaining.push(edges);
  }
  const border = eng.getFaceEdges(faceRec.partId, faceRec.faceIndex) || [];
  await apiCall('/api/parts/' + faceRec.partId, { method: 'DELETE' });
  for (const edges of remaining) {
    const pts = chainEdgePoints(edges);
    if (pts.length >= 3) {
      const made = faceFromWorldLoop(pts.map((p) => [p.x, p.y, p.z]));
      if (made) drawnSketches.push(made);
    }
  }
  for (const edge of border) addLooseEdge(edge.a, edge.b);
  selectedFace = null;
  selectedFaces = [];
  renderDrawnSketches();
  closeFaceCaddy();
  showToast('Deleted face, kept edges');
  await commitClientScene('eraser', 'Delete face', true);
}

function chainEdgePoints(edges) {
  if (!edges.length) return [];
  const unused = edges.map((e) => ({ a: asVec3(e.a), b: asVec3(e.b) }));
  const pts = [unused[0].a.clone(), unused[0].b.clone()];
  unused.splice(0, 1);
  let guard = 0;
  while (unused.length && guard++ < 64) {
    const tip = pts[pts.length - 1];
    const idx = unused.findIndex((e) => e.a.distanceTo(tip) < 1e-3 || e.b.distanceTo(tip) < 1e-3);
    if (idx < 0) break;
    const e = unused.splice(idx, 1)[0];
    pts.push(e.a.distanceTo(tip) < 1e-3 ? e.b.clone() : e.a.clone());
  }
  if (pts.length > 2 && pts[0].distanceTo(pts[pts.length - 1]) < 1e-3) pts.pop();
  return pts;
}

async function deleteCurrentSelection() {
  if (deleteSelectedConstraint()) return;
  if (await deleteSelectedDimensions()) return;
  if (lineState || drawState) return;
  const sketchApi = window.ChipCADSketchSelect;
  const sketchSel = sketchApi && sketchApi.getSelection ? sketchApi.getSelection() : [];
  const partIds = new Set();
  if (hierGroupSel && hierGroupSel.size) for (const id of hierGroupSel) partIds.add(id);
  else if (selectedPartId && (selectedFaces.length || selectedEdges.length || selectedVertex || !selectedSketch)) {
    if (selectedPartId && !selectedSketch) {
      for (const id of selectedSubtreePartIds(selectedPartId)) partIds.add(id);
    }
  }
  if (hierSelectedAsmKey) {
    for (const id of hierSubtreePartIds(hierSelectedAsmKey)) partIds.add(id);
  }
  const goneSketches = new Set();
  if (selectedSketch && selectedSketch.id) goneSketches.add(selectedSketch.id);
  if (sketchSel.length) {
    for (const s of sketchSel) if (s.id) goneSketches.add(s.id);
  }
  const goneSegs = segmentsOfSketches([...goneSketches]);
  const goneOpenSegs = [];
  for (const id of goneSketches) {
    const sk = drawnSketches.find((s) => s && s.id === id);
    if (sk && !sk.closed) goneOpenSegs.push(...sketchWorldSegments(sk));
  }
  const selectedSegs = sketchSel.filter((s) => s && s.mode === 'segment' && s.segIndex != null);
  if (selectedSketch) {
    const id = selectedSketch.id;
    drawnSketches.splice(0, drawnSketches.length, ...drawnSketches.filter(s => s.id !== id));
    selectedSketch = null;
  }
  if (sketchSel.length) {
    const ids = new Set(sketchSel.map(s => s.id));
    for (let i = drawnSketches.length - 1; i >= 0; i--) {
      if (ids.has(drawnSketches[i].id)) drawnSketches.splice(i, 1);
    }
    sketchApi.clear?.();
  }
  dropDimsAttachedTo([...goneSketches], [...partIds], goneSegs);
  dropOrphanDims();
  for (const id of partIds) {
    try { await apiCall('/api/parts/' + id, { method: 'DELETE' }); } catch (_) {}
  }
  selectedFace = null; selectedFaces = []; selectedEdges = []; selectedVertex = null;
  if (partIds.size) {
    selectedPartId = null;
    hierGroupSel = new Set();
  }
  if (!partIds.size) {
    for (const seg of goneOpenSegs) removeSketchEdgeAndMerge(seg);
    for (const sel of selectedSegs) {
      const sk = drawnSketches.find((s) => s && s.id === sel.id);
      if (!sk) continue;
      const segs = sketchWorldSegments(sk);
      if (segs[sel.segIndex]) removeSketchEdgeAndMerge(segs[sel.segIndex]);
    }
  }
  renderDrawnSketches();
  refreshHighlights();
  clearToolArtifacts();
  if (selectedSketch === null && (sketchSel.length || partIds.size)) {
    await commitClientScene('eraser', 'Delete selection');
  } else if (sketchSel.length || selectedSketch === null) {
    await commitClientScene('eraser', 'Delete selection');
  }
  showToast('Deleted selection');
}

function startOffsetOnSketch(sk) {
  if (!sk) return;
  selectedSketch = sk;
  setTool('offset');
  offsetState = { sourceSketch: sk, distMm: 0, previewSketch: null };
  statusHintEl.textContent = 'Offset: Move mouse inward/outward and click (or type distance + Enter).';
}

function startArtworkOnSketch(sk) {
  if (sk?.targetPartId) {
    selectedPartId = sk.targetPartId;
    setTool('artwork_vcarve');
    return;
  }
  showToast('Artwork / V-carve needs a solid part face. Push/Pull the rectangle first.', true);
}

// Shared action list for the left-click tool caddy and the right-click menu on a rectangle face.
function selectionTipsOn() {
  return prefs.selectionTips !== false;
}

function getSketchFaceActions(sk) {
  return [
    { id: 'push_pull', label: 'Push/Pull', tip: 'Try this: type a height and press Enter.', run: () => startPushPullOnSketch(sk) },
    { id: 'offset', label: 'Offset', tip: 'Try this: drag inward to make a border.', run: () => startOffsetOnSketch(sk) },
    { id: 'delete', label: 'Delete Face', tip: 'Removes the face and keeps the border edges.', danger: true, run: () => deleteSketchFace(sk) },
    { id: 'join', label: 'Join', tip: 'Push the face into a touching solid.', run: () => startPushPullOnSketch(sk) },
    { id: 'cut', label: 'Cut', tip: 'Push the other way to cut.', run: () => startPushPullOnSketch(sk) },
    { id: 'new_part', label: 'New Part', tip: 'Extrude this face as its own Part.', run: () => startPushPullOnSketch(sk) },
    { id: 'paint', label: 'Paint/Material', run: () => setTool('paint') },
    { id: 'more', label: 'More', run: () => openFaceCaddy(window.innerWidth / 2, 120, sk, true) },
    { id: 'line', label: 'Line', more: true, run: () => startDrawOnSketch(sk, 'line') },
    { id: 'rect', label: 'Rectangle', more: true, run: () => startDrawOnSketch(sk, 'rect') },
  ];
}

function getSolidFaceActions(partId) {
  const part = partId ? appState?.parts.find(p => p.id === partId) : null;
  const actions = [
    { id: 'push_pull', label: 'Push/Pull', run: () => cc71StartPushPull() },
    { id: 'offset', label: 'Offset', run: () => { if (!cc66HandleContextAction('face', 'offset')) setTool('offset'); } },
    { id: 'delete_face', label: 'Delete Face', run: () => deleteSolidFace(selectedFace) },
    { id: 'join', label: 'Join', run: () => cc71StartPushPull() },
    { id: 'cut', label: 'Cut', run: () => cc71StartPushPull() },
    { id: 'new_part', label: 'New Part', run: () => cc71StartPushPull() },
    { id: 'paint', label: 'Paint/Material', run: () => setTool('paint') },
    { id: 'more', label: 'More', run: () => {} },
    { id: 'line', label: 'Line', run: () => { setTool('line'); statusHintEl.textContent = 'Line on Face: click to start drawing on the selected face.'; } },
    { id: 'arc', label: 'Arc', run: () => setTool('arc') },
    { id: 'circle', label: 'Circle', run: () => setTool('circle') },
    { id: 'rect', label: 'Rectangle', run: () => setTool('rect') },
    { id: 'sep1', sep: true },
    { id: 'offset', label: 'Offset', run: () => { if (!cc66HandleContextAction('face', 'offset')) setTool('offset'); } },
    { id: 'shell', label: 'Shell', run: () => setTool('shell') },
    { id: 'hole', label: 'Hole', run: () => { if (!cc66HandleContextAction('face', 'hole_wizard')) setTool('hole_wizard'); } },
    { id: 'draft', label: 'Draft', run: () => { if (!cc66HandleContextAction('face', 'draft')) setTool('draft'); } },
    { id: 'artwork_vcarve', label: 'Artwork / V-Carve', run: () => setTool('artwork_vcarve') },
    { id: 'sketch', label: 'Sketch on Face', run: () => cc71SketchOnFace() },
    { id: 'sep2', sep: true },
    { id: 'zoom_sel', label: 'Zoom to Selection', run: () => zoomToSelection() },
    { id: 'duplicate', label: 'Duplicate', run: () => cc71DuplicatePart(partId) },
  ];
  if (part && isLinkedReplica(part)) {
    actions.push({ id: 'make_unique', label: 'Make Unique (Linked ×' + replicaCount(part) + ')', run: () => makePartUnique(part.id) });
  }
  actions.push(
    { id: 'rename', label: 'Rename', run: () => cc71RenamePart(partId) },
    { id: 'hide', label: 'Hide', run: () => cc71HidePart(partId) },
    { id: 'delete', label: 'Delete', danger: true, run: () => cc112RequestDelete(pk(partId)) },
  );
  return actions;
}

function openSolidFaceCaddy(clientX, clientY, faceRec) {
  if (!faceRec) return;
  closeFaceCaddy();
  closePartContextMenu();
  const menu = document.createElement('div');
  menu.className = 'ctx-menu cc71-menu face-caddy';
  menu.setAttribute('role', 'menu');
  const head = document.createElement('div');
  head.className = 'cc71-head';
  head.textContent = 'Face';
  menu.appendChild(head);
  for (const a of getSolidFaceActions(faceRec.partId)) {
    if (a.sep) {
      const d = document.createElement('div');
      d.className = 'cc71-sep';
      menu.appendChild(d);
      continue;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = a.label;
    b.dataset.action = a.id;
    if (a.danger) b.classList.add('cc71-danger');
    b.onclick = (ev) => { ev.stopPropagation(); closeFaceCaddy(); a.run(); };
    menu.appendChild(b);
  }
  document.body.appendChild(menu);
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = Math.max(4, Math.min(clientX, window.innerWidth - w - 6)) + 'px';
  menu.style.top = Math.max(4, Math.min(clientY, window.innerHeight - h - 6)) + 'px';
  faceCaddyEl = menu;
}

function openFaceCaddy(clientX, clientY, sk, full) {
  closeFaceCaddy();
  closePartContextMenu();
  const menu = document.createElement('div');
  menu.className = 'ctx-menu cc71-menu face-caddy';
  menu.setAttribute('role', 'menu');
  const head = document.createElement('div');
  head.className = 'cc71-head';
  head.textContent = sk && sk.kind === 'rect' ? 'Rectangle face' : 'Sketch face';
  menu.appendChild(head);
  for (const a of getSketchFaceActions(sk)) {
    if (a.more && !full) continue;
    if (a.sep) {
      const d = document.createElement('div');
      d.className = 'cc71-sep';
      menu.appendChild(d);
      continue;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = a.label;
    b.dataset.action = a.id;
    if (a.danger) b.classList.add('cc71-danger');
    b.onclick = (ev) => { ev.stopPropagation(); closeFaceCaddy(); a.run(); };
    menu.appendChild(b);
    if (selectionTipsOn() && a.tip && !full) {
      const tip = document.createElement('div');
      tip.className = 'face-caddy-tip';
      tip.textContent = a.tip;
      menu.appendChild(tip);
    }
  }
  document.body.appendChild(menu);
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = Math.max(4, Math.min(clientX, window.innerWidth - w - 6)) + 'px';
  menu.style.top = Math.max(4, Math.min(clientY, window.innerHeight - h - 6)) + 'px';
  faceCaddyEl = menu;
}

function worldSketchPlane(mode) {
  if (mode === 'ground') {
    return {
      planeOrigin: new THREE.Vector3(0, 0, 0),
      uAxis: new THREE.Vector3(1, 0, 0),
      vAxis: new THREE.Vector3(0, 1, 0),
      normal: new THREE.Vector3(0, 0, 1),
      targetPartId: null,
    };
  }
  if (mode === 'front') {
    return {
      planeOrigin: new THREE.Vector3(0, 0, 0),
      uAxis: new THREE.Vector3(1, 0, 0),
      vAxis: new THREE.Vector3(0, 0, 1),
      normal: new THREE.Vector3(0, -1, 0),
      targetPartId: null,
    };
  }
  if (mode === 'side') {
    return {
      planeOrigin: new THREE.Vector3(0, 0, 0),
      uAxis: new THREE.Vector3(0, 1, 0),
      vAxis: new THREE.Vector3(0, 0, 1),
      normal: new THREE.Vector3(1, 0, 0),
      targetPartId: null,
    };
  }
  return null;
}

function applyChosenSketchPlane() {
  if (sketchPlaneMode === 'ground' || sketchPlaneMode === 'front' || sketchPlaneMode === 'side') {
    sketchDrawPlane = worldSketchPlane(sketchPlaneMode);
    sketchPlaneFacePending = false;
    return;
  }
  if (sketchPlaneMode === 'face') {
    if (!sketchDrawPlane) sketchPlaneFacePending = true;
    return;
  }
  sketchPlaneFacePending = false;
}

let sketchCameraRestore = null;

function rememberSketchCamera() {
  if (sketchCameraRestore) return;
  sketchCameraRestore = {
    projection: cameraProjection,
    position: camera.position.clone(),
    target: controls.target.clone(),
    up: camera.up.clone(),
    quaternion: camera.quaternion.clone(),
  };
}

function restoreSketchCamera() {
  const saved = sketchCameraRestore;
  sketchCameraRestore = null;
  if (!saved) return;
  setCameraProjection(saved.projection === 'parallel' ? 'parallel' : 'perspective');
  camera.position.copy(saved.position);
  camera.up.copy(saved.up);
  camera.quaternion.copy(saved.quaternion);
  controls.target.copy(saved.target);
  controls.update();
  syncCameraClip();
}

function snapSketchCamera(normal, focus, fitRadius) {
  rememberSketchCamera();
  let n = normal && normal.isVector3 ? normal.clone() : new THREE.Vector3(0, 0, 1);
  if (Array.isArray(normal) && normal.length >= 3) n = new THREE.Vector3(+normal[0], +normal[1], +normal[2]);
  if (![n.x, n.y, n.z].every(Number.isFinite) || n.lengthSq() < 1e-12) n.set(0, 0, 1);
  n.normalize();
  setCameraProjection('parallel');
  const target = focus && focus.isVector3 ? focus.clone() : (sketchDrawPlane && sketchDrawPlane.planeOrigin ? sketchDrawPlane.planeOrigin.clone() : controls.target.clone());
  const viewRight = new THREE.Vector3().crossVectors(camera.up, n);
  if (viewRight.lengthSq() > 1e-8) target.addScaledVector(viewRight.normalize(), (Number.isFinite(fitRadius) ? fitRadius : 40) * 0.12);
  if (![target.x, target.y, target.z].every(Number.isFinite)) target.set(0, 0, 0);
  const radius = Number.isFinite(fitRadius) && fitRadius > 1 ? fitRadius : Math.max(camera.position.distanceTo(controls.target), 80);
  const dist = Math.max(radius * 2.2, 40);
  camera.position.copy(target).addScaledVector(n, dist);
  camera.up.set(0, 0, 1);
  if (Math.abs(n.z) > 0.9) camera.up.set(0, 1, 0);
  camera.lookAt(target);
  controls.target.copy(target);
  if (camera.isOrthographicCamera) {
    const half = Math.max(radius * 1.15, 20);
    const aspect = Math.max(camera.aspect || 1, 0.25);
    camera.top = half;
    camera.bottom = -half;
    camera.left = -half * aspect;
    camera.right = half * aspect;
  }
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  controls.update();
  syncCameraClip();
}

function setSketchPlaneMode(mode) {
  sketchPlaneMode = mode;
  sketchDrawPlane = null;
  sketchPlaneFacePending = mode === 'face';
  applyChosenSketchPlane();
  syncRectHintBar();
  const labels = { auto: 'Auto', ground: 'Ground', front: 'Front', side: 'Side', face: 'Face' };
  if (mode === 'face') showToast('Click a face to draw on that plane');
  else showToast('Sketch plane: ' + (labels[mode] || mode));
  if (statusHintEl) {
    statusHintEl.textContent = mode === 'face'
      ? 'Click a face, then draw the rectangle on that face.'
      : ('Drawing on the ' + (labels[mode] || mode) + ' plane. Click to start the rectangle.');
  }
}

function faceNormalFromHit(hit) {
  if (hit && hit.face && Array.isArray(hit.face.normal) && hit.face.normal.length >= 3) {
    const n = new THREE.Vector3(...hit.face.normal);
    if ([n.x, n.y, n.z].every(Number.isFinite) && n.lengthSq() > 1e-12) return n.normalize();
  }
  if (hit && hit.triangleNormal) {
    const n = hit.triangleNormal.clone ? hit.triangleNormal.clone() : new THREE.Vector3(...hit.triangleNormal);
    if ([n.x, n.y, n.z].every(Number.isFinite) && n.lengthSq() > 1e-12) return n.normalize();
  }
  return null;
}

function lockSketchPlaneFromFace(hit) {
  const n = faceNormalFromHit(hit);
  if (!hit || !n) return false;
  const basis = makePlaneBasis([n.x, n.y, n.z]);
  const origin = hit.point ? hit.point.clone() : new THREE.Vector3(...(hit.face.centroid || [0, 0, 0]));
  sketchDrawPlane = {
    planeOrigin: origin,
    uAxis: basis.u,
    vAxis: basis.v,
    normal: basis.n,
    targetPartId: hit.partId || null,
  };
  sketchPlaneMode = 'face';
  sketchPlaneFacePending = false;
  syncRectHintBar();
  showToast('Sketch plane: Face');
  if (statusHintEl) statusHintEl.textContent = 'Drawing on the picked face. Click to start the rectangle.';
  return true;
}

// CC-222: SketchUp-style Auto plane. Looking down at the ground (> ~25 deg) draws on Ground XY;
// looking mostly horizontally picks the vertical plane most facing the camera (Front XZ or Side YZ).
function autoWorldSketchPlane(origin) {
  const dir = new THREE.Vector3();
  camera.getWorldDirection(dir);
  const o = origin ? asVec3(origin).clone() : new THREE.Vector3(0, 0, 0);
  if (Math.abs(dir.z) >= 0.42) {
    return { planeOrigin: o, uAxis: new THREE.Vector3(1, 0, 0), vAxis: new THREE.Vector3(0, 1, 0), normal: new THREE.Vector3(0, 0, 1), targetPartId: null, label: 'Ground' };
  }
  if (Math.abs(dir.y) >= Math.abs(dir.x)) {
    return { planeOrigin: o, uAxis: new THREE.Vector3(1, 0, 0), vAxis: new THREE.Vector3(0, 0, 1), normal: new THREE.Vector3(0, dir.y >= 0 ? -1 : 1, 0), targetPartId: null, label: 'Front' };
  }
  return { planeOrigin: o, uAxis: new THREE.Vector3(0, 1, 0), vAxis: new THREE.Vector3(0, 0, 1), normal: new THREE.Vector3(dir.x >= 0 ? -1 : 1, 0, 0), targetPartId: null, label: 'Side' };
}

function isPlanarAutoTool(tool = activeTool) {
  return tool === 'rect' || tool === 'center_rect' || tool === 'circle' || tool === 'circle_2pt' || tool === 'circle_3pt'
    || tool === 'polygon' || tool === 'arc' || tool === 'rot_rect';
}

// CC-222: basis for a new planar sketch started with no locked sketch plane.
// Existing face under the cursor wins; otherwise Auto follows the camera (SketchUp).
function autoStartPlaneBasis(snap, e) {
  let fh = snap && snap.faceHit;
  if ((!fh || !fh.face || !fh.face.normal) && e && typeof pickFaceAtEvent === 'function') {
    try {
      const hit = pickFaceAtEvent(e);
      if (hit && hit.face && hit.face.normal) fh = hit;
    } catch (_) {}
  }
  if (fh && fh.face && fh.face.normal) return { basis: makePlaneBasis(fh.face.normal), fh };
  if (sketchPlaneMode === 'auto' && isPlanarAutoTool()) {
    const p = autoWorldSketchPlane(snap && snap.pos);
    return { basis: { u: p.uAxis.clone(), v: p.vAxis.clone(), n: p.normal.clone() }, fh: fh || null };
  }
  return { basis: makePlaneBasis((fh && fh.face && fh.face.normal) || [0, 0, 1]), fh: fh || null };
}

function sketchPlaneSnapOpts(e) {
  if (sketchDrawPlane) return { planeOrigin: sketchDrawPlane.planeOrigin, planeNormal: sketchDrawPlane.normal };
  if (sketchPlaneMode === 'auto' && isPlanarAutoTool()) {
    if (e && typeof pickFaceAtEvent === 'function') {
      try {
        const fh = pickFaceAtEvent(e);
        if (fh && fh.face && fh.face.normal) return {};
      } catch (_) {}
    }
    const p = autoWorldSketchPlane(new THREE.Vector3(0, 0, 0));
    return { planeOrigin: p.planeOrigin, planeNormal: p.normal };
  }
  return {};
}

function sketchExtrudeMakesNewPart() {
  return ppMode === 'new';
}

const hudDims = createHudDims(document.getElementById('viewport-wrap') || document.body);

function hudScreenNear(world) {
  const sc = projectToScreen(world);
  if (!sc) return { x: 24, y: 24 };
  return { x: sc.x + 16, y: sc.y + 16 };
}

function hudParseLen(text) {
  const cleaned = String(text || '').trim().replace(/^[rRØø]\s*/, '').replace(/^(dia|diam)\s*/i, '');
  const n = parseLenMm(cleaned);
  return Number.isFinite(n) ? n : NaN;
}

function hudParseAngle(text) {
  const n = parseNumberExpr(String(text || '').trim().replace(/°/g, ''));
  return Number.isFinite(n) ? n : NaN;
}

function clearLiveDrawDims() {
  clearGroup(liveDrawDimGroup);
}

function liveDimAnchor(p1, p2, offsetVec) {
  const mid = p1.clone().add(p2).multiplyScalar(0.5).add(offsetVec);
  const sc = projectToScreen(mid);
  const wrap = (document.getElementById('viewport-wrap') || document.body).getBoundingClientRect();
  const canvas = renderer.domElement.getBoundingClientRect();
  if (!sc) return { x: 40, y: 40 };
  return { x: canvas.left - wrap.left + sc.x, y: canvas.top - wrap.top + sc.y };
}

function drawLiveDim(p1, p2, offsetVec) {
  syncDimContrastColors();
  const span = p1.distanceTo(p2);
  if (span < 1e-6) return;
  const off = offsetVec && offsetVec.lengthSq() > 1e-8 ? offsetVec.clone() : new THREE.Vector3();
  const a = p1.clone().add(off);
  const b = p2.clone().add(off);
  const color = DIM_COLOR;
  const mat = new THREE.LineBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true, opacity: 1 });
  liveDrawDimGroup.add(dimLine(a, b, mat));
  const dir = b.clone().sub(a).normalize();
  let side = off.lengthSq() > 1e-8 ? off.clone().normalize() : new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 0, 1));
  if (side.lengthSq() < 1e-8) side = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(1, 0, 0));
  side.normalize();
  const cap = Math.max(dimWorldPerPx(a.clone().add(b).multiplyScalar(0.5)) * 7, 0.8);
  liveDrawDimGroup.add(dimLine(a.clone().addScaledVector(side, -cap), a.clone().addScaledVector(side, cap), mat));
  liveDrawDimGroup.add(dimLine(b.clone().addScaledVector(side, -cap), b.clone().addScaledVector(side, cap), mat));
}

function syncHudDimsFromLive() {
  clearLiveDrawDims();
  if (drawState && drawState.kind === 'rect') {
    const bounds = rectBoundsFromDraw(drawState);
    const size = rectSize(bounds);
    const a = uvToWorld(drawState, bounds.uMin, bounds.vMin, 0);
    const b = uvToWorld(drawState, bounds.uMax, bounds.vMin, 0);
    const c = uvToWorld(drawState, bounds.uMin, bounds.vMax, 0);
    const off = Math.max(12, Math.max(size.w, size.h) * 0.08);
    const wOff = drawState.vAxis.clone().multiplyScalar(-off);
    const hOff = drawState.uAxis.clone().multiplyScalar(-off);
    if (size.w > 0.2) drawLiveDim(a, b, wOff);
    if (size.h > 0.2) drawLiveDim(a, c, hOff);
    const wAt = liveDimAnchor(a, b, wOff);
    const hAt = liveDimAnchor(a, c, hOff);
    hudDims.show('rect', [
      { id: 'width', label: 'Width', text: hudDims.lockedText('width') || fmtLen(size.w), value: size.w, x: wAt.x, y: wAt.y },
      { id: 'height', label: 'Height', text: hudDims.lockedText('height') || fmtLen(size.h), value: size.h, x: hAt.x, y: hAt.y },
    ], wAt.x, wAt.y);
    renderer.render(scene, camera);
    return;
  }
  if ((drawState && drawState.kind === 'circle') || circleSizingActive()) {
    const r = drawState.radius || 0;
    const c = uvToWorld(drawState, drawState.u0, drawState.v0, 0);
    const edge = uvToWorld(drawState, drawState.u0 + r, drawState.v0, 0);
    const radial = edge.clone().sub(c);
    const mid = c.clone().add(edge).multiplyScalar(0.5);
    const labelOff = radial.lengthSq() > 1e-8
      ? new THREE.Vector3().crossVectors(asVec3(drawState.normal), radial).normalize().multiplyScalar(Math.max(8, r * 0.18))
      : asVec3(drawState.vAxis).multiplyScalar(8);
    const rAt = liveDimAnchor(c, edge, labelOff);
    const dAt = liveDimAnchor(mid, edge, labelOff.clone().multiplyScalar(1.6));
    hudDims.show('circle', [
      { id: 'radius', label: 'R', text: hudDims.lockedText('radius') || ('R ' + fmtLen(r)), value: r, x: rAt.x, y: rAt.y },
      { id: 'diameter', label: 'Ø', text: hudDims.lockedText('diameter') || ('Ø ' + fmtLen(r * 2)), value: r * 2, x: dAt.x, y: dAt.y },
    ], rAt.x, rAt.y);
    renderer.render(scene, camera);
    return;
  }
  if (lineState && lineState.ptsUV.length) {
    const a = lineAnchorWorld(lineState);
    const b = lineCurWorld(lineState) || a;
    const len = a && b ? a.distanceTo(b) : 0;
    const flat = b && a ? worldToUV(lineState, b) : [0, 0];
    const prevUv = a ? worldToUV(lineState, a) : [0, 0];
    const ang = Math.atan2(flat[1] - prevUv[1], flat[0] - prevUv[0]) * 180 / Math.PI;
    const dir = (a && b) ? b.clone().sub(a) : new THREE.Vector3();
    const n = lineState.normal ? asVec3(lineState.normal) : new THREE.Vector3(0, 0, 1);
    const perp = dir.lengthSq() > 1e-6
      ? new THREE.Vector3().crossVectors(n, dir).normalize().multiplyScalar(14)
      : lineState.vAxis.clone().multiplyScalar(14);
    if (len > 0.2) drawLiveDim(a, b, perp);
    const lAt = liveDimAnchor(a, b, perp);
    const angAt = projectToScreen(b);
    const wrap = (document.getElementById('viewport-wrap') || document.body).getBoundingClientRect();
    const canvas = renderer.domElement.getBoundingClientRect();
    hudDims.show('line', [
      { id: 'length', label: 'Length', text: hudDims.lockedText('length') || fmtLen(len), value: len, x: lAt.x, y: lAt.y },
      { id: 'angle', label: 'Angle', text: hudDims.lockedText('angle') || ang.toFixed(1), value: ang, x: angAt ? canvas.left - wrap.left + angAt.x + 28 : lAt.x, y: angAt ? canvas.top - wrap.top + angAt.y : lAt.y + 18 },
    ], lAt.x, lAt.y);
    renderer.render(scene, camera);
    return;
  }
  if (rotRectState) {
    const base = rotRectState.p1
      ? Math.hypot(rotRectState.p1[0] - rotRectState.p0[0], rotRectState.p1[1] - rotRectState.p0[1])
      : 0;
    const width = Math.abs(rotRectState.width || 0);
    const at = hudScreenNear(uvToWorld(rotRectState, rotRectState.p0[0], rotRectState.p0[1], 0));
    hudDims.show('rot_rect', [
      { id: 'width', label: 'Width', text: hudDims.lockedText('width') || fmtLen(base), value: base },
      { id: 'height', label: 'Height', text: hudDims.lockedText('height') || fmtLen(width), value: width },
    ], at.x, at.y);
    return;
  }
  if (activeTool === 'push_pull' && (activeSketch || selectedFace || ppDrag)) {
    const dist = ppDrag ? ppDrag.deltaMm : parseLenMm(ppDistInput.value);
    const origin = activeSketch
      ? activeSketch.planeOrigin
      : (selectedFace && selectedFace.face && selectedFace.face.centroid ? asVec3(selectedFace.face.centroid) : new THREE.Vector3());
    const at = hudScreenNear(origin);
    hudDims.show('extrude', [
      { id: 'distance', label: 'Distance', text: hudDims.lockedText('distance') || (Number.isFinite(dist) ? fmtLen(dist) : ''), value: dist },
    ], at.x, at.y);
    return;
  }
  if (hudDims.isActive()) hudDims.hide();
  clearLiveDrawDims();
}

function applyHudLocksToLive() {
  if (!hudDims.isActive()) return;
  if (drawState && drawState.kind === 'rect') {
    const w = hudDims.lockedText('width');
    const h = hudDims.lockedText('height');
    if (w != null) {
      const mm = Math.abs(hudParseLen(w));
      if (mm > 0.05) {
        const sign = (drawState.u1 ?? drawState.u0) >= drawState.u0 ? 1 : -1;
        drawState.u1 = drawState.u0 + sign * mm;
      }
    }
    if (h != null) {
      const mm = Math.abs(hudParseLen(h));
      if (mm > 0.05) {
        const sign = (drawState.v1 ?? drawState.v0) >= drawState.v0 ? 1 : -1;
        drawState.v1 = drawState.v0 + sign * mm;
      }
    }
  }
  if (lineState && lineState.ptsUV.length) {
    const prevW = lineAnchorWorld(lineState);
    const curW = lineCurWorld(lineState) || prevW;
    let len = prevW && curW ? prevW.distanceTo(curW) : 0;
    const lockedLen = hudDims.lockedText('length');
    if (lockedLen != null) {
      const mm = Math.abs(hudParseLen(lockedLen));
      if (mm > 0.05) len = mm;
    }
    if (lockedLen != null && prevW && curW) {
      const dir = curW.clone().sub(prevW);
      if (dir.lengthSq() < 1e-8) {
        const axis = lineAxisDir(lineState.axisLock || lineState.curAxis) || new THREE.Vector3(1, 0, 0);
        dir.copy(axis);
      }
      dir.normalize();
      lineState.curWorld = prevW.clone().addScaledVector(dir, len);
      lineState.curUV = worldToUV(lineState, lineState.curWorld);
    }
  }
  if (drawState && drawState.kind === 'circle') {
    const lockedR = hudDims.lockedText('radius');
    const lockedD = hudDims.lockedText('diameter');
    if (lockedR != null) {
      const mm = Math.abs(hudParseLen(lockedR));
      if (mm > 0.05) drawState.radius = mm;
    } else if (lockedD != null) {
      const mm = Math.abs(hudParseLen(lockedD));
      if (mm > 0.05) drawState.radius = mm / 2;
    }
  }
}

async function commitHudDims() {
  if (!hudDims.isActive()) return false;
  const kind = hudDims.kind();
  if (kind === 'rect' && drawState && drawState.kind === 'rect') {
    let wText = hudDims.lockedText('width') || hudDims.typedText('width');
    let hText = hudDims.lockedText('height') || hudDims.typedText('height');
    if (String(wText).includes(',') || String(hText).includes(',')) {
      const bits = String(wText).includes(',') ? String(wText).split(',') : String(hText).split(',');
      wText = bits[0];
      hText = bits[1];
    }
    const w = Math.abs(hudParseLen(wText));
    const h = Math.abs(hudParseLen(hText));
    if (!(w > 0.1 && h > 0.1)) { showToast('Invalid expression', true); return true; }
    const bounds = (drawState.rectKind || 'corner') === 'center'
      ? rectFromTypedCenter(drawState.u0, drawState.v0, w, h)
      : rectFromTypedCorner(drawState.u0, drawState.v0, drawState.u1, drawState.v1, w, h);
    hudDims.hide();
    finishRectangleFace({
      kind: 'rect',
      planeOrigin: drawState.planeOrigin, uAxis: drawState.uAxis, vAxis: drawState.vAxis, normal: drawState.normal,
      targetPartId: drawState.targetPartId,
      centered: (drawState.rectKind || 'corner') === 'center',
      uMin: bounds.uMin, uMax: bounds.uMax, vMin: bounds.vMin, vMax: bounds.vMax,
    });
    return true;
  }
  if (kind === 'line' && lineState) {
    let prevW = lineAnchorWorld(lineState);
    const curW = lineCurWorld(lineState) || prevW;
    let len = prevW && curW ? prevW.distanceTo(curW) : 0;
    const lenText = hudDims.lockedText('length') || hudDims.typedText('length');
    const angText = hudDims.lockedText('angle') || hudDims.typedText('angle');
    const typedLen = !!(lenText && hudDims.fields().find((f) => f.id === 'length' && (f.locked || f.dirty)));
    if (typedLen) {
      const mm = Math.abs(hudParseLen(lenText));
      if (mm > 0.05) len = mm;
    }
    let dir = curW && prevW ? curW.clone().sub(prevW) : new THREE.Vector3(1, 0, 0);
    const lockedAxis = lineState.axisLock || lineState.curAxis;
    const lockedDir = lineAxisDir(lockedAxis);
    if (lockedDir) dir = lockedDir;
    else if (dir.lengthSq() < 1e-8) dir = new THREE.Vector3(1, 0, 0);
    dir.normalize();
    if (prevW) prevW = exactSketchPoint(mergeCommittedPoint(weldPointToExisting(prevW.clone())));
    if (angText && hudDims.fields().find((f) => f.id === 'angle' && (f.locked || f.dirty)) && !lineState.axisLock) {
      const deg = hudParseAngle(angText);
      if (Number.isFinite(deg)) {
        const ang = deg * Math.PI / 180;
        dir = lineState.uAxis.clone().multiplyScalar(Math.cos(ang)).addScaledVector(lineState.vAxis, Math.sin(ang)).normalize();
      }
    }
    if (!(len >= 0.2) || !prevW) return true;
    const next = lockedAxis && typedLen
      ? axisTypedEndpoint(prevW, lockedAxis, len, curW)
      : exactSketchPoint(prevW.clone().addScaledVector(dir, len));
    hudDims.hide();
    vcbBuffer = '';
    updateVcbPill();
    await persistLineEdge(prevW, next);
    renderer.render(scene, camera);
    showToast('Line ' + fmtLenUnit(len) + ' — click next point or Esc to finish');
    return true;
  }
  if (kind === 'circle' && drawState) {
    applyHudLocksToLive();
    const rText = String(hudDims.lockedText('radius') || hudDims.typedText('radius') || '').trim();
    const dField = hudDims.fields().find((f) => f.id === 'diameter');
    const dText = (dField && (dField.locked || dField.dirty)) ? String(dField.text || '').trim() : '';
    if (/[sS]$/.test(rText) || /[sS]$/.test(dText)) {
      vcbPillEl.classList.remove('hidden');
      vcbPillEl.classList.add('expr-invalid');
      vcbPillEl.textContent = 'Invalid: ' + (rText || dText);
      showToast('Circle size is a radius, or a diameter with d', true);
      return true;
    }
    let r = NaN;
    if (dText) r = Math.abs(hudParseLen(dText)) / 2;
    else if (/[dD]$/.test(rText)) r = Math.abs(hudParseLen(rText.replace(/[dD]$/, ''))) / 2;
    else r = Math.abs(hudParseLen(rText));
    if (!(r > 0.05)) { showToast('Invalid expression', true); return true; }
    drawState.radius = r;
    vcbBuffer = '';
    updateVcbPill();
    hudDims.hide();
    if (circleSizingActive()) circleConfirmSizing();
    else finalizeSketch({
      kind: 'circle',
      planeOrigin: drawState.planeOrigin, uAxis: drawState.uAxis, vAxis: drawState.vAxis, normal: drawState.normal,
      targetPartId: drawState.targetPartId,
      u: drawState.u0, v: drawState.v0, radius: r,
    });
    return true;
  }
  if (kind === 'extrude') {
    const text = hudDims.lockedText('distance') || hudDims.typedText('distance');
    const typed = hudParseLen(document.querySelector('#hud-dim-fields input')?.value || text);
    const d = resolvePushPullCommitMm({
      deltaMm: ppDrag ? ppDrag.deltaMm : 0,
      lastNonZeroDeltaMm: ppDrag ? (ppDrag.frozenCommitMm ?? ppDrag.lastShownDeltaMm ?? ppDrag.lastNonZeroDeltaMm) : null,
      typedMm: parseLenMm(ppDistInput.value),
      hudMm: typed,
      shownMm: parseLenMm(ppDistInput.value),
    });
    if (!pushPullCommitReady(d)) { showToast('Invalid expression', true); return true; }
    ppDistInput.value = fmtLen(d);
    hudDims.hide();
    await applyPushPull(d);
    return true;
  }
  if (kind === 'offset' && offsetState) {
    const text = hudDims.lockedText('distance') || hudDims.typedText('distance');
    const d = hudParseLen(text);
    if (!Number.isFinite(d)) { showToast('Invalid expression', true); return true; }
    offsetState.distMm = d;
    const outline = sampleSketchOutlineUV(offsetState.sourceSketch);
    const newPts = offsetPolygonJS(outline, d);
    if (!newPts) { showToast('Offset too large inward', true); return true; }
    const src = offsetState.sourceSketch;
    const sk = {
      id: 'sk_' + (nextLocalId++),
      kind: 'polygon',
      closed: true,
      planeOrigin: src.planeOrigin,
      uAxis: src.uAxis,
      vAxis: src.vAxis,
      normal: src.normal,
      targetPartId: src.targetPartId || null,
      points: newPts,
    };
    offsetState = null;
    if (src.targetPartId != null && src.faceIndex != null) {
      commitOffsetSplitLoop(src, sk.points, d);
    } else {
      drawnSketches.push(sk);
      renderDrawnSketches();
      rebuildSnapCache();
      showToast('Offset profile created (' + (d >= 0 ? '+' : '') + fmtLenUnit(d) + ')');
      commitClientScene('offset', 'Offset');
    }
    hudDims.hide();
    return true;
  }
  if (kind === 'move' && moveState) {
    const text = hudDims.lockedText('distance') || hudDims.typedText('distance');
    const d = hudParseLen(text);
    if (!Number.isFinite(d)) { showToast('Invalid expression', true); return true; }
    const dir = moveState.curDelta.lengthSq() > 1e-8 ? moveState.curDelta.clone().normalize() : new THREE.Vector3(1, 0, 0);
    await commitMove(dir.multiplyScalar(d));
    hudDims.hide();
    return true;
  }
  if (kind === 'rotate' && rotState) {
    const text = hudDims.lockedText('angle') || hudDims.typedText('angle');
    const deg = hudParseAngle(text);
    if (!Number.isFinite(deg)) { showToast('Invalid expression', true); return true; }
    await commitRotate(deg);
    hudDims.hide();
    return true;
  }
  if (kind === 'tape' && tapeState) {
    hudDims.hide();
    return true;
  }
  if (kind === 'arc' && arcState) {
    hudDims.hide();
    return true;
  }
  return false;
}

function applyAutoSketchConstraints(sk) {
  if (!sk) return;
  if (!sk.id) sk.id = 'sk_' + (nextLocalId++);
  const others = drawnSketches.filter((s) => s && s.id !== sk.id);
  const added = inferSketchConstraints(sk, others, sketchConstraints);
  for (const c of added) {
    const dup = sketchConstraints.some((x) => x.type === c.type && x.sketchId === c.sketchId && x.edge === c.edge && x.otherSketchId === c.otherSketchId);
    if (!dup) sketchConstraints.push(c);
  }
  const live = new Set(drawnSketches.map((s) => s.id));
  sketchConstraints = sketchConstraints.filter((c) => live.has(c.sketchId));
  refreshConstraintGlyphs();
}

function cc223ConstraintAnchor(c) {
  const sk = drawnSketches.find((s) => s && s.id === c.sketchId);
  if (!sk || c.edge == null || c.type === 'coincident') return c.anchor;
  try {
    let a = null, b = null;
    if (sk.kind === 'rect') {
      const o = asVec3(sk.planeOrigin), u = asVec3(sk.uAxis), v = asVec3(sk.vAxis);
      const corner = (uu, vv) => o.clone().addScaledVector(u, uu).addScaledVector(v, vv);
      const cs = [corner(sk.uMin, sk.vMin), corner(sk.uMax, sk.vMin), corner(sk.uMax, sk.vMax), corner(sk.uMin, sk.vMax)];
      a = cs[c.edge % 4]; b = cs[(c.edge + 1) % 4];
    } else {
      const pts = (sk.worldPoints || []).map(asVec3);
      if (pts.length > c.edge + 1) { a = pts[c.edge]; b = pts[c.edge + 1]; }
      else if (sk.closed && pts.length > 2 && c.edge === pts.length - 1) { a = pts[pts.length - 1]; b = pts[0]; }
    }
    if (a && b) { const m = a.clone().add(b).multiplyScalar(0.5); return { x: m.x, y: m.y, z: m.z }; }
  } catch (_) {}
  return c.anchor;
}

let cc223GlyphCamSig = '';
function cc223SyncConstraintGlyphsToCamera() {
  if (!sketchConstraints.length) return;
  const sig = camera.matrixWorld.elements.map((v) => v.toFixed(4)).join(',') + '|' + camera.projectionMatrix.elements[5].toFixed(4) + '|' + renderer.domElement.clientWidth + 'x' + renderer.domElement.clientHeight;
  if (sig === cc223GlyphCamSig) return;
  cc223GlyphCamSig = sig;
  try { refreshConstraintGlyphs(); } catch (_) {}
}

function refreshConstraintGlyphs() {
  const host = document.getElementById('viewport-wrap') || document.getElementById('viewport');
  const driving = (typeof placedDims !== 'undefined' ? placedDims : []).filter((d) => d && d.sketchId && dimModeOf(d) === 'driving').length;
  renderConstraintGlyphs({
    host,
    constraints: sketchConstraints.filter((c) => drawnSketches.some((sk) => sk.id === c.sketchId && !sk.hidden)).map((c) => ({ ...c, anchor: cc223ConstraintAnchor(c) })),
    selectedId: selectedConstraintId,
    status: constraintStatus(drawnSketches, sketchConstraints, driving),
    interactive: activeTool === 'select',
    project: (pt) => {
      const sc = projectToScreen(new THREE.Vector3(pt.x, pt.y, pt.z));
      if (!sc) return null;
      const canvas = renderer.domElement.getBoundingClientRect();
      const wrap = host.getBoundingClientRect();
      return { x: canvas.left - wrap.left + sc.x, y: canvas.top - wrap.top + sc.y };
    },
    onSelect: (id) => {
      selectedConstraintId = id;
      if (window.ChipCADSketchSelect) window.ChipCADSketchSelect.clear();
      selectedSketch = null;
      refreshConstraintGlyphs();
      showToast('Constraint selected. Delete removes it.');
    },
    onDelete: (id) => {
      selectedConstraintId = id;
      deleteSelectedConstraint();
    },
  });
}

function deleteSelectedConstraint() {
  if (!selectedConstraintId) return false;
  const before = sketchConstraints.length;
  sketchConstraints = sketchConstraints.filter((c) => c.id !== selectedConstraintId);
  selectedConstraintId = null;
  refreshConstraintGlyphs();
  if (sketchConstraints.length !== before) showToast('Deleted constraint');
  return sketchConstraints.length !== before;
}

function applySketchDrawPlane(state, snap) {
  if (!sketchDrawPlane) return false;
  state.planeOrigin = sketchDrawPlane.planeOrigin.clone();
  state.uAxis = sketchDrawPlane.uAxis.clone();
  state.vAxis = sketchDrawPlane.vAxis.clone();
  state.normal = sketchDrawPlane.normal.clone();
  state.targetPartId = sketchDrawPlane.targetPartId;
  if (snap) {
    const rel = snap.pos.clone().sub(state.planeOrigin);
    state.u0 = rel.dot(state.uAxis);
    state.v0 = rel.dot(state.vAxis);
  }
  return true;
}

function renderSketchShape(sk, colorHex = 0x2563eb) {
  clearGroup(sketchGroup);
  if (!sk) return;
  const pts = [];
  if (sk.kind === 'rect') {
    const coords = [
      [sk.uMin, sk.vMin], [sk.uMax, sk.vMin],
      [sk.uMax, sk.vMax], [sk.uMin, sk.vMax],
      [sk.uMin, sk.vMin],
    ];
    for (const [u, v] of coords) {
      pts.push(sk.planeOrigin.clone().addScaledVector(sk.uAxis, u).addScaledVector(sk.vAxis, v).addScaledVector(sk.normal, 0.15));
    }
    const w = Math.abs(sk.uMax - sk.uMin);
    const h = Math.abs(sk.vMax - sk.vMin);
    if (w > 0.1 && h > 0.1) {
      const fill = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthTest: false })
      );
      const m = new THREE.Matrix4().makeBasis(sk.uAxis, sk.vAxis, sk.normal);
      fill.quaternion.setFromRotationMatrix(m);
      fill.position.copy(sk.planeOrigin)
        .addScaledVector(sk.uAxis, (sk.uMin + sk.uMax) * 0.5)
        .addScaledVector(sk.vAxis, (sk.vMin + sk.vMax) * 0.5)
        .addScaledVector(sk.normal, 0.12);
      fill.renderOrder = 920;
      sketchGroup.add(fill);
    }
  } else if (sk.kind === 'circle') {
    const segs = 72;
    for (let i = 0; i <= segs; i++) {
      const ang = (i / segs) * Math.PI * 2;
      const u = sk.u + Math.cos(ang) * sk.radius;
      const v = sk.v + Math.sin(ang) * sk.radius;
      pts.push(sk.planeOrigin.clone().addScaledVector(sk.uAxis, u).addScaledVector(sk.vAxis, v).addScaledVector(sk.normal, 0.15));
    }
    if (sk.radius > 0.1) {
      const fill = new THREE.Mesh(
        new THREE.CircleGeometry(sk.radius, 72),
        new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthTest: false })
      );
      const m = new THREE.Matrix4().makeBasis(sk.uAxis, sk.vAxis, sk.normal);
      fill.quaternion.setFromRotationMatrix(m);
      fill.position.copy(sk.planeOrigin)
        .addScaledVector(sk.uAxis, sk.u)
        .addScaledVector(sk.vAxis, sk.v)
        .addScaledVector(sk.normal, 0.12);
      fill.renderOrder = 920;
      sketchGroup.add(fill);
    }
  } else {
    const uvPts = sampleSketchOutlineUV(sk);
    for (const [u, v] of uvPts) {
      pts.push(sk.planeOrigin.clone().addScaledVector(sk.uAxis, u).addScaledVector(sk.vAxis, v).addScaledVector(sk.normal, 0.15));
    }
    if (uvPts.length >= 3) {
      pts.push(pts[0].clone());
      const shape2 = new THREE.Shape(uvPts.map(p => new THREE.Vector2(p[0], p[1])));
      const fill = new THREE.Mesh(
        new THREE.ShapeGeometry(shape2),
        new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthTest: false })
      );
      const m = new THREE.Matrix4().makeBasis(sk.uAxis, sk.vAxis, sk.normal);
      fill.quaternion.setFromRotationMatrix(m);
      fill.position.copy(sk.planeOrigin).addScaledVector(sk.normal, 0.12);
      fill.renderOrder = 920;
      sketchGroup.add(fill);
    }
  }
  const lineGeom = new THREE.BufferGeometry().setFromPoints(pts);
  const line = new THREE.Line(lineGeom, new THREE.LineBasicMaterial({ color: colorHex, depthTest: false }));
  line.renderOrder = 925;
  sketchGroup.add(line);
}

function safeComputeBoundingSphere(geom) {
  if (!geom) return;
  const pos = geom.getAttribute && geom.getAttribute('position');
  if (pos && pos.array) {
    for (let i = 0; i < pos.array.length; i++) {
      if (!Number.isFinite(pos.array[i])) pos.array[i] = 0;
    }
    pos.needsUpdate = true;
  }
  try { geom.computeBoundingSphere(); } catch (_) {}
  if (geom.boundingSphere && !Number.isFinite(geom.boundingSphere.radius)) {
    geom.boundingSphere.radius = 1;
    geom.boundingSphere.center.set(0, 0, 0);
  }
}

function asVec3(v) {
  if (!v) return new THREE.Vector3();
  if (v.isVector3) return v.clone();
  if (Array.isArray(v)) return new THREE.Vector3(+v[0] || 0, +v[1] || 0, +v[2] || 0);
  return new THREE.Vector3(+v.x || 0, +v.y || 0, +v.z || 0);
}

function hydrateSketchRecord(rec) {
  const src = rec && rec.data && typeof rec.data === 'object' ? rec.data : (rec || {});
  const sk = { ...src, id: rec.id || src.id, kind: rec.kind || src.kind, tool: rec.tool || src.tool };
  for (const k of ['planeOrigin', 'uAxis', 'vAxis', 'normal']) {
    if (sk[k]) sk[k] = asVec3(sk[k]);
  }
  if (Array.isArray(sk.worldPoints)) sk.worldPoints = sk.worldPoints.map(asVec3);
  return sk;
}

function hydrateDrawnSketches(records) {
  drawnSketches.splice(0, drawnSketches.length);
  for (const rec of records || []) drawnSketches.push(hydrateSketchRecord(rec));
  try { window.ChipCADSketchSelect?.clearSelectionVisuals?.(); } catch (_) {}
  try { ensureInferenceEngine()?.clearWoken?.(); } catch (_) {}
  try { ensureInferenceEngine()?.clearVisuals?.(); } catch (_) {}
  try { showSnapVisual(null); } catch (_) {}
  try { renderDrawnSketches(); } catch (_) {}
  try { rebuildSnapCache(); } catch (_) {}
  try { window.ChipCADSketchSelect?.pruneToLive?.(); } catch (_) {}
  document.querySelectorAll('.inference-acquired-dot').forEach((el) => el.remove());
}

function sketchPayloadLocal(sk, tool) {
  const data = {};
  for (const [k, v] of Object.entries(sk || {})) {
    if (k === 'mesh' || k === 'line' || typeof v === 'function') continue;
    try { data[k] = JSON.parse(JSON.stringify(v, (_k, val) => (val && val.isVector3) ? [val.x, val.y, val.z] : val)); }
    catch (_) {}
  }
  data.id = sk.id;
  data.kind = sk.kind || tool;
  data.tool = tool || sk.tool || sk.kind || 'line';
  return data;
}

function currentSnapRecord() {
  const eng = ensureInferenceEngine();
  const snap = eng && typeof eng.getLastSnap === 'function' ? eng.getLastSnap() : null;
  if (!snap) return null;
  let label = snap.label || snap.kind || null;
  if (snap.axis) {
    const axisName = snap.axis === 'x' ? 'Red Axis' : snap.axis === 'y' ? 'Green Axis' : snap.axis === 'z' ? 'Blue Axis' : String(snap.axis);
    if (label && !String(label).toLowerCase().includes('axis')) label = `${label} · ${axisName}`;
    else if (!label) label = axisName;
  }
  return {
    kind: snap.kind || null,
    label,
    axis: snap.axis || null,
    partId: snap.partId || null,
  };
}

function serializeGuides() {
  return (constructionGuides || []).map(g => ({
    id: g.id,
    origin: g.origin ? [g.origin.x, g.origin.y, g.origin.z] : [0, 0, 0],
    dir: g.dir ? [g.dir.x, g.dir.y, g.dir.z] : [1, 0, 0],
    refPt: g.refPt ? [g.refPt.x, g.refPt.y, g.refPt.z] : null,
    offset: g.offset || 0,
    perpDir: g.perpDir ? [g.perpDir.x, g.perpDir.y, g.perpDir.z] : null,
  }));
}

function hydrateGuides(records) {
  constructionGuides.splice(0, constructionGuides.length);
  for (const rec of records || []) {
    if (!rec || !rec.origin || !rec.dir) continue;
    constructionGuides.push({
      id: rec.id || ('g_' + (nextLocalId++)),
      origin: new THREE.Vector3().fromArray(rec.origin),
      dir: new THREE.Vector3().fromArray(rec.dir).normalize(),
      refPt: rec.refPt ? new THREE.Vector3().fromArray(rec.refPt) : null,
      offset: rec.offset || 0,
      perpDir: rec.perpDir ? new THREE.Vector3().fromArray(rec.perpDir) : null,
    });
  }
  try { renderGuides3D(); } catch (_) {}
}

let sceneCommitChain = Promise.resolve();
function commitClientScene(tool, label, collapsePrevious = false) {
  const run = sceneCommitChain.then(() => commitClientSceneNow(tool, label, collapsePrevious));
  sceneCommitChain = run.catch(() => {});
  return run;
}

async function commitClientSceneNow(tool, label, collapsePrevious = false) {
  if (appState && appState.parts && appState.parts.length) {
    for (let i = drawnSketches.length - 1; i >= 0; i--) {
      const sk = drawnSketches[i];
      if (!sk || sk.closed) continue;
      const pts = (sk.worldPoints || []).map(asVec3);
      if (pts.length >= 2 && !subtractExistingEdges(pts[0], pts[pts.length - 1], false).length) drawnSketches.splice(i, 1);
    }
  }
  const sketches = drawnSketches.map(sk => sketchPayloadLocal(sk, sk.tool || sk.kind || tool));
  const snap = currentSnapRecord();
  const snapLabel = snap && snap.label ? snap.label : '';
  try {
    const res = await fetch('/api/scene/commit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sketches,
        placedDims: serializePlacedDims(),
        guides: serializeGuides(),
        tool: tool || 'line',
        label: label || tool || 'Edit',
        snap,
        snapLabel,
        collapsePrevious: !!collapsePrevious,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.parts) applyState(data);
  } catch (err) {
    console.warn('Scene commit failed', err);
  }
}

function maybeAutoDimensionSketch(sk) {
  if (!prefs.autoDims || !sk) return;
  const addDim = (p1, p2, offset, sketchAxis) => {
    const d = {
      id: 'dim_' + (nextLocalId++),
      partId: null,
      sketchId: sk.id || null,
      sketchAxis: sketchAxis || null,
      mode: 'driving',
      p1: p1.clone(),
      p2: p2.clone(),
      offsetVec: offset.clone(),
    };
    const Ops = window.ChipCADOps;
    if (Ops) {
      const snapped = Ops.snapDimOffset(
        [d.offsetVec.x, d.offsetVec.y, d.offsetVec.z],
        placedDims.map(x => x.offsetVec ? [x.offsetVec.x, x.offsetVec.y, x.offsetVec.z] : [0, 0, 0]),
      );
      if (snapped.snapped) d.offsetVec.set(snapped.offset[0], snapped.offset[1], snapped.offset[2]);
    }
    placedDims.push(d);
  };
  if (sk.kind === 'rect') {
    const a = uvToWorld(sk, sk.uMin, sk.vMin, 0);
    const b = uvToWorld(sk, sk.uMax, sk.vMin, 0);
    const c = uvToWorld(sk, sk.uMin, sk.vMax, 0);
    // CC-222: offset auto dims clearly outside the edges (past the H/V constraint badges).
    // Dim endpoints are anchored on the uMin/vMin edges, so offsets are measured from those edges.
    // A vertical rectangle sitting near the ground would put its width dim below the ground (lost in the grid),
    // so push that dim past the TOP edge instead; likewise for a height dim that would fall below ground.
    const off = Math.max(22, Math.min(40, Math.max(Math.abs(sk.uMax - sk.uMin), Math.abs(sk.vMax - sk.vMin)) * 0.18));
    const uAx = asVec3(sk.uAxis).clone().normalize();
    const vAx = asVec3(sk.vAxis).clone().normalize();
    const vSpan = Math.abs(sk.vMax - sk.vMin);
    const uSpan = Math.abs(sk.uMax - sk.uMin);
    const vSign = sk.vMax >= sk.vMin ? 1 : -1;
    const uSign = sk.uMax >= sk.uMin ? 1 : -1;
    let offW = vAx.clone().multiplyScalar(-vSign * off);
    let offH = uAx.clone().multiplyScalar(-uSign * off);
    const n = sk.normal ? asVec3(sk.normal) : new THREE.Vector3(0, 0, 1);
    if (Math.abs(n.z) < 0.5) {
      const wMid = a.clone().add(b).multiplyScalar(0.5);
      if (offW.z < -0.3 && wMid.z - off < 1.0) offW = vAx.clone().multiplyScalar(vSign * (vSpan + off));
      const hMid = a.clone().add(c).multiplyScalar(0.5);
      if (offH.z < -0.3 && hMid.z - off < 1.0) offH = uAx.clone().multiplyScalar(uSign * (uSpan + off));
    }
    addDim(a, b, offW, 'u');
    addDim(a, c, offH, 'v');
    if (sk.centered) {
      const center = uvToWorld(sk, (sk.uMin + sk.uMax) * 0.5, (sk.vMin + sk.vMax) * 0.5, 0);
      sk.centerWorld = [center.x, center.y, center.z];
      if (center.length() < 0.6) sk.centerOnOrigin = true;
    }
  } else if (sk.kind === 'circle') {
    const c = uvToWorld(sk, sk.u, sk.v, 0);
    const p = uvToWorld(sk, sk.u + sk.radius, sk.v, 0);
    addDim(c, p, sk.vAxis.clone().multiplyScalar(sk.radius + 10), 'radius');
  } else if ((sk.kind === 'polygon' || sk.kind === 'polyline') && (sk.points || sk.worldPoints)) {
    const pts = sk.worldPoints && sk.worldPoints.length
      ? sk.worldPoints.map(asVec3)
      : (sk.points || []).map(([u, v]) => uvToWorld(sk, u, v, 0));
    for (let i = 0; i < pts.length - (sk.closed ? 0 : 1); i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      if (a.distanceTo(b) < 0.2) continue;
      const dir = b.clone().sub(a).normalize();
      const n = sk.normal ? asVec3(sk.normal) : new THREE.Vector3(0, 0, 1);
      const perp = new THREE.Vector3().crossVectors(n, dir).normalize().multiplyScalar(12);
      addDim(a, b, perp, null);
    }
  }
  updateDimensionOverlays();
}

function persistDrawnSketch(sk) {
  if (!sk) return sk;
  if (!sk.id) sk.id = 'sk_' + (nextLocalId++);
  if (window.ChipCADLayers && window.ChipCADLayers.getState && !sk.layerId) {
    sk.layerId = window.ChipCADLayers.getState().active || null;
  }
  if (!drawnSketches.includes(sk) && !drawnSketches.some(s => s.id === sk.id)) drawnSketches.push(sk);
  return sk;
}

function sketchWorldSegments(sk) {
  const segs = [];
  if (!sk) return segs;
  if (sk.closed) {
    const uv = sampleSketchOutlineUV(sk) || [];
    const pts = uv.map(([u, v]) => uvToWorld(sk, u, v, 0));
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      segs.push({ a: [a.x, a.y, a.z], b: [b.x, b.y, b.z], src: sk.id });
    }
    return segs;
  }
  const wp = sk.worldPoints || [];
  for (let i = 0; i < wp.length - 1; i++) {
    const a = asVec3(wp[i]), b = asVec3(wp[i + 1]);
    segs.push({ a: [a.x, a.y, a.z], b: [b.x, b.y, b.z], src: sk.id });
  }
  return segs;
}

function analyticSketchCoversLoop(points) {
  if (!points || points.length < 8) return false;
  for (const sk of drawnSketches) {
    if (!sk || (sk.kind !== 'circle' && sk.kind !== 'arc')) continue;
    const uv = points.map((p) => worldToUV(sk, new THREE.Vector3(p[0], p[1], p[2])));
    const onCurve = uv.every(([u, v]) => {
      if (sk.kind === 'circle') return Math.abs(Math.hypot(u - sk.u, v - sk.v) - sk.radius) < 0.6;
      const cu = sk.center[0], cv = sk.center[1];
      const onArc = Math.abs(Math.hypot(u - cu, v - cv) - sk.radius) < 0.6;
      const a = [sk.center[0] + sk.radius * Math.cos(sk.start), sk.center[1] + sk.radius * Math.sin(sk.start)];
      const b = [sk.center[0] + sk.radius * Math.cos(sk.start + sk.sweep), sk.center[1] + sk.radius * Math.sin(sk.start + sk.sweep)];
      const vx = b[0] - a[0], vy = b[1] - a[1];
      const len2 = vx * vx + vy * vy || 1;
      const t = Math.max(0, Math.min(1, ((u - a[0]) * vx + (v - a[1]) * vy) / len2));
      const onChord = Math.hypot(u - (a[0] + vx * t), v - (a[1] + vy * t)) < 0.6;
      return onArc || onChord;
    });
    if (onCurve) return true;
  }
  return false;
}

function loopAlreadyFaced(points) {
  const Ops = window.ChipCADOps;
  if (!Ops || !points || points.length < 3) return false;
  for (const sk of drawnSketches) {
    if (!sk.closed) continue;
    const uv = sampleSketchOutlineUV(sk) || [];
    if (uv.length !== points.length) continue;
    const world = uv.map(([u, v]) => uvToWorld(sk, u, v, 0));
    const hit = points.every(p => world.some(w => Ops.nearlyEqual(p, [w.x, w.y, w.z])));
    if (hit) return true;
  }
  return false;
}

function sketchFaceArea(sk) {
  const uv = sampleSketchOutlineUV(sk) || [];
  if (uv.length < 3) return 0;
  let a = 0;
  for (let i = 0; i < uv.length; i++) {
    const p = uv[i], q = uv[(i + 1) % uv.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a) * 0.5;
}

function faceFromWorldLoop(points, holes) {
  const p0 = asVec3(points[0]);
  const p1 = asVec3(points[1]);
  const p2 = asVec3(points[2]);
  const uAxis = p1.clone().sub(p0);
  if (uAxis.lengthSq() < 1e-8) return null;
  uAxis.normalize();
  const normal = new THREE.Vector3().crossVectors(uAxis, p2.clone().sub(p0));
  if (normal.lengthSq() < 1e-8) normal.set(0, 0, 1);
  else normal.normalize();
  const vAxis = new THREE.Vector3().crossVectors(normal, uAxis).normalize();
  const toUV = (p) => {
    const w = asVec3(p).sub(p0);
    return [w.dot(uAxis), w.dot(vAxis)];
  };
  return {
    id: 'sk_' + (nextLocalId++),
    kind: 'polygon',
    closed: true,
    planeOrigin: p0,
    uAxis, vAxis, normal,
    points: points.map(toUV),
    holes: (holes || []).map(h => h.map(toUV)),
  };
}

function healWeldedFaces() {
  const Ops = window.ChipCADOps;
  if (!Ops || typeof Ops.planarFaces !== 'function') return;
  const segs = [];
  for (const sk of drawnSketches) segs.push(...sketchWorldSegments(sk));
  if (segs.length < 3) return;
  const faces = (typeof Ops.planarFacesAny === 'function' ? Ops.planarFacesAny(segs) : Ops.planarFaces(segs));
  if (!faces.length) return;

  const closed = drawnSketches.filter(sk => sk && sk.closed);
  const removeIds = new Set();
  for (const sk of closed) {
    const area = sketchFaceArea(sk);
    if (area < 0.2) continue;
    const inside = faces.filter(f => {
      const c = f.points.reduce((acc, p) => [acc[0] + p[0], acc[1] + p[1], acc[2] + p[2]], [0, 0, 0]).map(v => v / f.points.length);
      const uv = worldToUV(sk, new THREE.Vector3(c[0], c[1], c[2]));
      return pointInSketchFace(sk, uv);
    });
    const childArea = inside.reduce((s, f) => {
      let a = 0;
      const uv = f.points.map(p => worldToUV(sk, new THREE.Vector3(p[0], p[1], p[2])));
      for (let i = 0; i < uv.length; i++) {
        const p = uv[i], q = uv[(i + 1) % uv.length];
        a += p[0] * q[1] - q[0] * p[1];
      }
      return s + Math.abs(a) * 0.5;
    }, 0);
    const exact = inside.length === 1 && Math.abs(childArea - area) < Math.max(1, area * 0.02) && !(inside[0].holes && inside[0].holes.length);
    if (exact) continue;
    if ((sk.kind === 'circle' || sk.kind === 'arc') && inside.length <= 1) continue;
    if (inside.length >= 2 && childArea > area * 0.85) removeIds.add(sk.id);
    else if (inside.some(f => f.holes && f.holes.length)) {
      const host = inside.find(f => f.holes && f.holes.length);
      if (host) {
        sk.holes = host.holes.map(h => h.map(p => worldToUV(sk, new THREE.Vector3(p[0], p[1], p[2]))));
      }
    }
  }
  for (let i = drawnSketches.length - 1; i >= 0; i--) {
    if (removeIds.has(drawnSketches[i].id)) drawnSketches.splice(i, 1);
  }
  for (const face of faces) {
    if (analyticSketchCoversLoop(face.points)) continue;
    if (loopAlreadyFaced(face.points)) {
      const existing = drawnSketches.find(sk => sk.closed && loopAlreadyFacedFor(sk, face.points));
      if (existing && face.holes && face.holes.length) {
        existing.holes = face.holes.map(h => h.map(p => worldToUV(existing, new THREE.Vector3(p[0], p[1], p[2]))));
      }
      continue;
    }
    const made = faceFromWorldLoop(face.points, face.holes);
    if (made) drawnSketches.push(made);
  }
}

function sketchSegsMatch(a, b, tol = 0.45) {
  if (!a || !b) return false;
  const aa = asVec3(a.a), ab = asVec3(a.b), ba = asVec3(b.a), bb = asVec3(b.b);
  return (aa.distanceTo(ba) <= tol && ab.distanceTo(bb) <= tol)
    || (aa.distanceTo(bb) <= tol && ab.distanceTo(ba) <= tol);
}

function hostPartForPoint(pt, normal) {
  if (!appState || !pt || !normal) return null;
  const p = asVec3(pt);
  const n = asVec3(normal).normalize();
  let best = null, bestD = Infinity;
  for (const part of appState.parts || []) {
    for (const f of part.faces || []) {
      if (!f.normal || !f.centroid) continue;
      const fn = new THREE.Vector3(f.normal[0], f.normal[1], f.normal[2]).normalize();
      if (fn.dot(n) < 0.97) continue;
      const fc = new THREE.Vector3(f.centroid[0], f.centroid[1], f.centroid[2]);
      if (Math.abs(p.clone().sub(fc).dot(fn)) > 0.85) continue;
      const d = p.distanceTo(fc);
      const reach = Math.sqrt(Math.max(Number(f.area) || 1, 1)) * 1.35;
      if (d <= reach && d < bestD) { bestD = d; best = part.id; }
    }
  }
  return best;
}

function ensureSketchHostPart(sk) {
  if (!sk || sk.targetPartId) return sk;
  const [cu, cv] = sketchCentroidUV(sk);
  const c = uvToWorld(sk, cu, cv, 0);
  const host = hostPartForPoint(c, sk.normal);
  if (host) sk.targetPartId = host;
  return sk;
}

function clearToolArtifacts() {
  try { ensureInferenceEngine()?.clearWoken?.(); } catch (_) {}
  try { ensureInferenceEngine()?.clearVisuals?.(); } catch (_) {}
  try { showSnapVisual(null); } catch (_) {}
  if (typeof snapDotMesh !== 'undefined' && snapDotMesh) snapDotMesh.visible = false;
  try { window.ChipCADSketchSelect?.pruneToLive?.(); } catch (_) {}
  document.querySelectorAll('.inference-acquired-dot').forEach((el) => el.remove());
}

function pickSketchEdgeSegAtEvent(e, tolPx = 10) {
  const rect = renderer.domElement.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  let best = null, bestD = tolPx;
  for (const sk of drawnSketches) {
    if (!sk || sk.hidden) continue;
    for (const seg of sketchWorldSegments(sk)) {
      const a = asVec3(seg.a).project(camera);
      const b = asVec3(seg.b).project(camera);
      const ax = (a.x * 0.5 + 0.5) * rect.width, ay = (-a.y * 0.5 + 0.5) * rect.height;
      const bx = (b.x * 0.5 + 0.5) * rect.width, by = (-b.y * 0.5 + 0.5) * rect.height;
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      let t = l2 > 1e-4 ? ((mx - ax) * dx + (my - ay) * dy) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(mx - (ax + t * dx), my - (ay + t * dy));
      if (d < bestD) { bestD = d; best = { a: seg.a, b: seg.b, src: sk.id, kind: sk.kind, closed: !!sk.closed }; }
    }
  }
  return best;
}

function removeOpenSegment(sk, seg) {
  if (!sk || sk.closed) return;
  const pts = (sk.worldPoints || []).map(asVec3);
  if (pts.length < 2) return;
  const keep = [];
  let run = [pts[0]];
  for (let i = 0; i < pts.length - 1; i++) {
    const cur = { a: pts[i], b: pts[i + 1] };
    if (sketchSegsMatch(cur, seg)) {
      if (run.length >= 2) keep.push(run);
      run = [pts[i + 1]];
    } else {
      run.push(pts[i + 1]);
    }
  }
  if (run.length >= 2) keep.push(run);
  const idx = drawnSketches.indexOf(sk);
  if (idx !== -1) drawnSketches.splice(idx, 1);
  for (const piece of keep) {
    addLooseEdge(piece[0], piece[piece.length - 1]);
    if (piece.length > 2) {
      const made = drawnSketches[drawnSketches.length - 1];
      if (made && !made.closed) {
        made.worldPoints = piece.map((p) => p.clone());
        made.pathSegs = piece.slice(0, -1).map((p, i) => ({ kind: 'line', a: [p.x, p.y, p.z], b: [piece[i + 1].x, piece[i + 1].y, piece[i + 1].z] }));
      }
    }
  }
}

function dropLooseEdgesCoveredByFaces() {
  const faceSegs = [];
  for (const sk of drawnSketches) {
    if (sk && sk.closed) faceSegs.push(...sketchWorldSegments(sk));
  }
  if (!faceSegs.length) return;
  for (let i = drawnSketches.length - 1; i >= 0; i--) {
    const sk = drawnSketches[i];
    if (!sk || sk.closed) continue;
    const segs = sketchWorldSegments(sk);
    if (segs.length && segs.every((s) => faceSegs.some((f) => sketchSegsMatch(f, s)))) {
      drawnSketches.splice(i, 1);
    }
  }
}

function removeSketchEdgeAndMerge(seg) {
  if (!seg) return false;
  const hosts = new Set();
  const survivors = [];
  for (const sk of drawnSketches.slice()) {
    if (!sk) continue;
    const segs = sketchWorldSegments(sk);
    if (!segs.some((s) => sketchSegsMatch(s, seg))) continue;
    if (sk.targetPartId) hosts.add(sk.targetPartId);
    if (sk.kind === 'circle' || sk.kind === 'arc') {
      const idx = drawnSketches.indexOf(sk);
      if (idx !== -1) drawnSketches.splice(idx, 1);
      continue;
    }
    if (sk.closed) {
      for (const s of segs) {
        if (!sketchSegsMatch(s, seg)) survivors.push(s);
      }
      const idx = drawnSketches.indexOf(sk);
      if (idx !== -1) drawnSketches.splice(idx, 1);
    } else {
      removeOpenSegment(sk, seg);
    }
  }
  for (const s of survivors) addLooseEdge(s.a, s.b);
  healWeldedFaces();
  dropLooseEdgesCoveredByFaces();
  if (hosts.size === 1) {
    const host = [...hosts][0];
    for (const sk of drawnSketches) {
      if (sk && sk.closed && !sk.targetPartId) sk.targetPartId = host;
    }
  }
  renderDrawnSketches();
  rebuildSnapCache();
  clearToolArtifacts();
  return true;
}

function keepAutoDimsOnLatestPart(distMm) {
  if (!prefs.autoDims || !appState || !appState.parts.length) return;
  const part = appState.parts[appState.parts.length - 1];
  const entry = partMeshes.get(part.id);
  if (!entry) return;
  const box = new THREE.Box3().setFromObject(entry.mesh);
  const add = (p1, p2, offset) => {
    placedDims.push({
      id: 'dim_' + (nextLocalId++),
      partId: part.id,
      mode: 'driving',
      p1: p1.clone(),
      p2: p2.clone(),
      offsetVec: offset.clone(),
      label: fmtLenUnit(p1.distanceTo(p2)),
    });
  };
  const a = new THREE.Vector3(box.min.x, box.min.y, box.min.z);
  add(a, new THREE.Vector3(box.max.x, box.min.y, box.min.z), new THREE.Vector3(0, -12, 0));
  add(a, new THREE.Vector3(box.min.x, box.max.y, box.min.z), new THREE.Vector3(-12, 0, 0));
  add(a, new THREE.Vector3(box.min.x, box.min.y, box.max.z), new THREE.Vector3(0, 0, 12));
  void distMm;
  updateDimensionOverlays();
}

function closedShellReady() {
  const faces = drawnSketches.filter((sk) => sk && sk.closed);
  if (faces.length < 4 || (appState && appState.parts && appState.parts.length)) return false;
  const edgeCount = new Map();
  const edgeKey = (a, b) => {
    const fmt = (v) => (Math.abs(v) < 5e-4 ? 0 : v).toFixed(3);
    const ka = [a.x, a.y, a.z].map(fmt).join(',');
    const kb = [b.x, b.y, b.z].map(fmt).join(',');
    return ka < kb ? ka + '|' + kb : kb + '|' + ka;
  };
  for (const sk of faces) {
    const uv = sampleSketchOutlineUV(sk) || [];
    if (uv.length < 3) return false;
    let pts = uv.map(([u, v]) => uvToWorld(sk, u, v, 0));
    pts = pts.filter((p, i) => i === 0 || p.distanceTo(pts[i - 1]) > 1e-4);
    if (pts.length > 2 && pts[0].distanceTo(pts[pts.length - 1]) <= 1e-4) pts.pop();
    if (pts.length < 3) return false;
    for (let i = 0; i < pts.length; i++) {
      const k = edgeKey(pts[i], pts[(i + 1) % pts.length]);
      edgeCount.set(k, (edgeCount.get(k) || 0) + 1);
    }
  }
  return [...edgeCount.values()].every((n) => n === 2);
}

async function maybeSolidifyClosedShell() {
  const faces = drawnSketches.filter((sk) => sk && sk.closed);
  if (faces.length < 4 || (appState && appState.parts && appState.parts.length)) return;
  const edgeCount = new Map();
  const edgeKey = (a, b) => {
    const fmt = (v) => (Math.abs(v) < 5e-4 ? 0 : v).toFixed(3);
    const ka = [a.x, a.y, a.z].map(fmt).join(',');
    const kb = [b.x, b.y, b.z].map(fmt).join(',');
    return ka < kb ? ka + '|' + kb : kb + '|' + ka;
  };
  const loops = [];
  for (const sk of faces) {
    const uv = sampleSketchOutlineUV(sk) || [];
    if (uv.length < 3) return;
    let pts = uv.map(([u, v]) => uvToWorld(sk, u, v, 0));
    pts = pts.filter((p, i) => i === 0 || p.distanceTo(pts[i - 1]) > 1e-4);
    if (pts.length > 2 && pts[0].distanceTo(pts[pts.length - 1]) <= 1e-4) pts.pop();
    if (pts.length < 3) return;
    loops.push({ sk, pts });
    for (let i = 0; i < pts.length; i++) {
      const k = edgeKey(pts[i], pts[(i + 1) % pts.length]);
      edgeCount.set(k, (edgeCount.get(k) || 0) + 1);
    }
  }
  if (![...edgeCount.values()].every((n) => n === 2)) return;
  const base = loops[0];
  const n0 = asVec3(base.sk.normal).normalize();
  let height = 0;
  for (const other of loops.slice(1)) {
    const n1 = asVec3(other.sk.normal).normalize();
    if (Math.abs(n0.dot(n1)) < 0.98) continue;
    const d = other.pts[0].clone().sub(base.pts[0]).dot(n0);
    if (Math.abs(d) > Math.abs(height)) height = d;
  }
  if (Math.abs(height) < 0.2) return;
  const ok = await commitSketchExtrude(base.sk, height, true, false, true);
  if (!ok) return;
  const faceIds = new Set(faces.map((f) => f.id));
  const shellEdges = [];
  for (const loop of loops) {
    for (let i = 0; i < loop.pts.length; i++) shellEdges.push([loop.pts[i], loop.pts[(i + 1) % loop.pts.length]]);
  }
  const onShell = (a, b) => shellEdges.some(([p, q]) =>
    (a.distanceTo(p) < 1e-3 && b.distanceTo(q) < 1e-3) || (a.distanceTo(q) < 1e-3 && b.distanceTo(p) < 1e-3));
  for (let i = drawnSketches.length - 1; i >= 0; i--) {
    const sk = drawnSketches[i];
    if (faceIds.has(sk.id)) { drawnSketches.splice(i, 1); continue; }
    if (sk.closed) continue;
    const pts = (sk.worldPoints || []).map(asVec3);
    const shellPts = loops.flatMap((loop) => loop.pts);
    const onVertex = (p) => shellPts.some((q) => p.distanceTo(q) < 1e-4);
    if (pts.length >= 2 && ((onShell(pts[0], pts[pts.length - 1])) || (onVertex(pts[0]) && onVertex(pts[pts.length - 1])))) drawnSketches.splice(i, 1);
  }
  renderDrawnSketches();
  await commitClientScene('solid', 'Closed shell', true);
  ignoreLineCommitsUntilEscape = true;
  lineState = null;
  showToast('Closed shell became a solid Part');
}

function loopAlreadyFacedFor(sk, points) {
  const Ops = window.ChipCADOps;
  if (!Ops || !sk || !sk.closed) return false;
  const uv = sampleSketchOutlineUV(sk) || [];
  if (uv.length !== points.length) return false;
  const world = uv.map(([u, v]) => uvToWorld(sk, u, v, 0));
  return points.every(p => world.some(w => Ops.nearlyEqual(p, [w.x, w.y, w.z])));
}

function existingEdgeSegments(includeSketches = true) {
  const segs = [];
  if (includeSketches) {
    for (const sk of drawnSketches) {
      for (const seg of sketchWorldSegments(sk)) segs.push([exactSketchPoint(seg.a), exactSketchPoint(seg.b)]);
    }
  }
  for (const part of appState?.parts || []) {
    const edges = part.mesh && part.mesh.edges;
    if (!edges) continue;
    for (let i = 0; i + 5 < edges.length; i += 6) {
      segs.push([
        exactSketchPoint(new THREE.Vector3(edges[i], edges[i + 1], edges[i + 2])),
        exactSketchPoint(new THREE.Vector3(edges[i + 3], edges[i + 4], edges[i + 5])),
      ]);
    }
  }
  return segs;
}

function subtractExistingEdges(start, end, includeSketches = true) {
  const a = exactSketchPoint(start);
  const b = exactSketchPoint(end);
  const dir = b.clone().sub(a);
  const len = dir.length();
  if (len < 1e-6) return [];
  dir.multiplyScalar(1 / len);
  const axis = Math.abs(dir.x) >= Math.abs(dir.y) && Math.abs(dir.x) >= Math.abs(dir.z) ? 'x' : (Math.abs(dir.y) >= Math.abs(dir.z) ? 'y' : 'z');
  let spans = [[0, len]];
  for (const [p, q] of existingEdgeSegments(includeSketches)) {
    const dp = q.clone().sub(p);
    if (dp.lengthSq() < 1e-12) continue;
    if (dir.clone().cross(dp).length() > 1e-5 * dp.length()) continue;
    if (p.clone().sub(a).cross(dir).length() > 1e-4) continue;
    let t0 = p.clone().sub(a).dot(dir);
    let t1 = q.clone().sub(a).dot(dir);
    if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
    const next = [];
    for (const [s0, s1] of spans) {
      if (t1 <= s0 + 1e-6 || t0 >= s1 - 1e-6) { next.push([s0, s1]); continue; }
      if (t0 > s0 + 1e-6) next.push([s0, Math.min(t0, s1)]);
      if (t1 < s1 - 1e-6) next.push([Math.max(t1, s0), s1]);
    }
    spans = next;
  }
  void axis;
  return spans.filter(([s0, s1]) => s1 - s0 > 0.2).map(([s0, s1]) => [
    exactSketchPoint(a.clone().addScaledVector(dir, s0)),
    exactSketchPoint(a.clone().addScaledVector(dir, s1)),
  ]);
}

function dedupeCollinearEdges() {
  const open = () => drawnSketches.filter((sk) => sk && !sk.closed && Array.isArray(sk.worldPoints) && sk.worldPoints.length >= 2);
  let changed = true;
  let guard = 0;
  while (changed && guard++ < 32) {
    changed = false;
    const edges = open();
    outer:
    for (let i = 0; i < edges.length; i++) {
      for (let j = i + 1; j < edges.length; j++) {
        const a0 = exactSketchPoint(edges[i].worldPoints[0]);
        const a1 = exactSketchPoint(edges[i].worldPoints[edges[i].worldPoints.length - 1]);
        const b0 = exactSketchPoint(edges[j].worldPoints[0]);
        const b1 = exactSketchPoint(edges[j].worldPoints[edges[j].worldPoints.length - 1]);
        const da = a1.clone().sub(a0);
        const db = b1.clone().sub(b0);
        if (da.lengthSq() < 1e-12 || db.lengthSq() < 1e-12) continue;
        const cross = da.clone().cross(db);
        if (cross.length() > 1e-6 * da.length() * db.length()) continue;
        const off = b0.clone().sub(a0).cross(da);
        if (off.length() > 1e-5 * da.length()) continue;
        const axis = Math.abs(da.x) >= Math.abs(da.y) && Math.abs(da.x) >= Math.abs(da.z) ? 'x' : (Math.abs(da.y) >= Math.abs(da.z) ? 'y' : 'z');
        const aMin = Math.min(a0[axis], a1[axis]);
        const aMax = Math.max(a0[axis], a1[axis]);
        const bMin = Math.min(b0[axis], b1[axis]);
        const bMax = Math.max(b0[axis], b1[axis]);
        if (bMax < aMin - 1e-6 || aMax < bMin - 1e-6) continue;
        const lo = Math.min(aMin, bMin);
        const hi = Math.max(aMax, bMax);
        const pLo = a0[axis] <= a1[axis] ? a0.clone() : a1.clone();
        const dir = da.clone().normalize();
        const start = pLo.clone();
        start[axis] = lo;
        const end = start.clone();
        end[axis] = hi;
        edges[i].worldPoints = [exactSketchPoint(start), exactSketchPoint(end)];
        edges[i].pathSegs = [{ kind: 'line', a: [edges[i].worldPoints[0].x, edges[i].worldPoints[0].y, edges[i].worldPoints[0].z], b: [edges[i].worldPoints[1].x, edges[i].worldPoints[1].y, edges[i].worldPoints[1].z] }];
        const idx = drawnSketches.indexOf(edges[j]);
        if (idx >= 0) drawnSketches.splice(idx, 1);
        changed = true;
        break outer;
      }
    }
  }
}

function exactMm(n) {
  return Math.round(Number(n) * 1e9) / 1e9;
}

function exactSketchPoint(pt) {
  const p = asVec3(pt);
  return new THREE.Vector3(exactMm(p.x), exactMm(p.y), exactMm(p.z));
}

function snapAxisValue(value, axis) {
  let best = value;
  let bestD = 0.6;
  for (const sk of drawnSketches) {
    for (const seg of sketchWorldSegments(sk)) {
      for (const q of [seg.a, seg.b]) {
        const v = asVec3(q)[axis];
        const d = Math.abs(v - value);
        if (d < bestD) { bestD = d; best = v; }
      }
    }
  }
  return exactMm(best);
}

function axisClickEndpoint(start, axis, click) {
  const p = exactSketchPoint(start);
  const c = exactSketchPoint(click);
  p[axis] = snapAxisValue(c[axis], axis);
  return p;
}

function axisTypedEndpoint(start, axis, length, toward) {
  const p = exactSketchPoint(start);
  const sign = toward && toward[axis] < p[axis] ? -1 : 1;
  p[axis] = exactMm(p[axis] + sign * Math.abs(length));
  return p;
}

function weldPointToExisting(pt) {
  const Ops = window.ChipCADOps;
  if (!Ops || !pt) return pt;
  const existing = [];
  const segs = [];
  for (const sk of drawnSketches) {
    for (const seg of sketchWorldSegments(sk)) {
      existing.push(seg.a, seg.b);
      segs.push(seg);
      if (seg.a && seg.b) {
        existing.push([(seg.a[0] + seg.b[0]) / 2, (seg.a[1] + seg.b[1]) / 2, (seg.a[2] + seg.b[2]) / 2]);
      }
    }
  }
  const snapped = Ops.snapToExisting([pt.x, pt.y, pt.z], existing);
  const snappedPt = new THREE.Vector3(snapped[0], snapped[1], snapped[2]);
  if (snappedPt.distanceTo(pt) > 1e-9) return snappedPt;
  let best = null, bestD = 0.35;
  for (const seg of segs) {
    const a = asVec3(seg.a), b = asVec3(seg.b);
    const ab = b.clone().sub(a);
    const len2 = ab.lengthSq();
    if (len2 < 1e-12) continue;
    let t = pt.clone().sub(a).dot(ab) / len2;
    t = Math.max(0, Math.min(1, t));
    const on = a.clone().addScaledVector(ab, t);
    const d = on.distanceTo(pt);
    if (d < bestD) { bestD = d; best = on; }
  }
  return best || pt;
}

function mergeCommittedPoint(pt) {
  const p = asVec3(pt);
  for (const sk of drawnSketches) {
    for (const seg of sketchWorldSegments(sk)) {
      for (const q of [seg.a, seg.b]) {
        const v = asVec3(q);
        if (v.distanceTo(p) <= 1e-4) return v.clone();
      }
    }
  }
  return p;
}

function splitEdgesAtPoint(pt) {
  const p = asVec3(pt);
  for (const sk of drawnSketches.slice()) {
    if (!sk || sk.closed || !Array.isArray(sk.worldPoints) || sk.worldPoints.length < 2) continue;
    const a = asVec3(sk.worldPoints[0]);
    const b = asVec3(sk.worldPoints[sk.worldPoints.length - 1]);
    if (p.distanceTo(a) <= 0.05 || p.distanceTo(b) <= 0.05) continue;
    const ab = b.clone().sub(a);
    const len2 = ab.lengthSq();
    if (len2 < 1e-12) continue;
    const t = p.clone().sub(a).dot(ab) / len2;
    if (t <= 0.02 || t >= 0.98) continue;
    const on = a.clone().addScaledVector(ab, t);
    if (on.distanceTo(p) > 1e-3) continue;
    sk.worldPoints = [a, p.clone()];
    sk.pathSegs = [{ kind: 'line', a: [a.x, a.y, a.z], b: [p.x, p.y, p.z] }];
    const basis = linePlaneBasis(p, b);
    drawnSketches.push({
      id: 'sk_' + (nextLocalId++),
      kind: 'polyline',
      closed: false,
      planeOrigin: p.clone(),
      uAxis: basis.uAxis,
      vAxis: basis.vAxis,
      normal: basis.normal,
      worldPoints: [p.clone(), b],
      pathSegs: [{ kind: 'line', a: [p.x, p.y, p.z], b: [b.x, b.y, b.z] }],
    });
  }
}

function dropDimsAttachedTo(sketchIds, partIds, goneSegs) {
  const sketches = new Set(sketchIds || []);
  const parts = new Set(partIds || []);
  const segs = goneSegs || [];
  const before = placedDims.length;
  const nearSeg = (pt, seg) => {
    const a = asVec3(seg.a), b = asVec3(seg.b);
    const ab = b.clone().sub(a);
    const len2 = ab.lengthSq();
    if (len2 < 1e-8) return pt.distanceTo(a) < 0.8;
    const t = Math.max(0, Math.min(1, pt.clone().sub(a).dot(ab) / len2));
    return pt.distanceTo(a.clone().addScaledVector(ab, t)) < 0.8;
  };
  placedDims = placedDims.filter((d) => {
    if (d.sketchId && sketches.has(d.sketchId)) return false;
    if (d.partId && parts.has(d.partId)) return false;
    if (segs.length && d.p1 && d.p2 && segs.some((seg) => nearSeg(d.p1, seg) && nearSeg(d.p2, seg))) return false;
    return true;
  });
  if (placedDims.length !== before) updateDimensionOverlays();
}

function dropOrphanDims() {
  const sketchIds = new Set(drawnSketches.map((s) => s && s.id).filter(Boolean));
  const partIds = new Set((appState?.parts || []).map((p) => p.id));
  const before = placedDims.length;
  placedDims = placedDims.filter((d) => {
    if (d.sketchId && !sketchIds.has(d.sketchId)) return false;
    if (d.partId && !partIds.has(d.partId)) return false;
    return true;
  });
  if (placedDims.length !== before) updateDimensionOverlays();
}

function segmentsOfSketches(ids) {
  const want = new Set(ids || []);
  const segs = [];
  for (const sk of drawnSketches) {
    if (!sk || !want.has(sk.id)) continue;
    for (const seg of sketchWorldSegments(sk)) segs.push(seg);
  }
  return segs;
}

function deleteSketchesById(ids) {
  const gone = new Set(ids || []);
  const segs = segmentsOfSketches([...gone]);
  for (let i = drawnSketches.length - 1; i >= 0; i--) {
    if (gone.has(drawnSketches[i].id)) drawnSketches.splice(i, 1);
  }
  dropDimsAttachedTo([...gone], [], segs);
  dropOrphanDims();
  if (activeSketch && gone.has(activeSketch.id)) clearActiveSketch();
  renderDrawnSketches();
  rebuildSnapCache();
  clearToolArtifacts();
}

function finalizeSketch(sk) {
  persistDrawnSketch(sk);
  if (sk && sk.closed) sk.closed = true;
  healWeldedFaces();
  drawState = null;
  setDragReadout(null);
  showSnapVisual(null);
  activeSketch = null;
  selectedSketch = sk;
  clearGroup(toolPreviewGroup);
  clearGroup(sketchGroup);
  clearLiveDrawDims();
  if (typeof hudDims !== 'undefined' && hudDims) hudDims.hide();
  renderDrawnSketches();
  renderer.render(scene, camera);
  selectedFace = null;
  refreshHighlights();
  hideHuds();
  const hint = 'Closed shape left as a flat face. Choose Push/Pull when you want to extrude it.';
  if (statusHintEl) statusHintEl.textContent = hint;
  showToast(hint);
  maybeAutoDimensionSketch(sk);
  const skHistLabel = (sk?.kind === 'arc' || activeTool === 'arc') ? 'Arc' : 'Closed sketch face';
  commitClientScene(activeTool || sk?.kind || 'rect', skHistLabel);
}

// ---- Move (M) State ----
// Heavy axis weighting for Tape (T) / Dimension (D) second point: snap near-axis measurements onto X/Y/Z.
function axisConstrainMeasure(start, pt) {
  const delta = pt.clone().sub(start);
  const key = inferMoveAxis(start, pt, delta);
  if (!key) return { pt: pt.clone(), axis: null };
  const out = pt.clone();
  if (key === 'x') { out.y = start.y; out.z = start.z; }
  else if (key === 'y') { out.x = start.x; out.z = start.z; }
  else { out.x = start.x; out.y = start.y; }
  return { pt: out, axis: key };
}

function moveSnapIsPrecise(snap) {
  return !!snap && ['endpoint', 'midpoint', 'center', 'bbox_corner', 'corner'].includes(snap.kind);
}

function screenDistToAxisPx(e, basePt, axisDir) {
  const s0 = projectToScreen(basePt);
  const s1 = projectToScreen(basePt.clone().add(axisDir));
  if (!s0 || !s1) return Infinity;
  const rect = renderer.domElement.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  const dx = s1.x - s0.x, dy = s1.y - s0.y;
  const len = Math.hypot(dx, dy);
  if (len < 2) return Infinity;
  return Math.abs((mx - s0.x) * dy - (my - s0.y) * dx) / len;
}

function closestPointOnAxisToMouseRay(e, lineOrigin, lineDir) {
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
  if (Math.abs(den) < 1e-8) return null;
  let t = (b * eDot - c * d) / den;
  if (!Number.isFinite(t)) return null;
  const maxT = Math.max(1e5, (camera.position.distanceTo(lineOrigin) || 100) * 80);
  if (t > maxT) t = maxT;
  if (t < -maxT) t = -maxT;
  return lineOrigin.clone().addScaledVector(lineDir, t);
}

function inferMoveAxisFromScreen(e, basePt, force = false) {
  const axes = [
    { key: 'x', v: new THREE.Vector3(1, 0, 0) },
    { key: 'y', v: new THREE.Vector3(0, 1, 0) },
    { key: 'z', v: new THREE.Vector3(0, 0, 1) },
  ];
  let best = null;
  for (const a of axes) {
    const d = screenDistToAxisPx(e, basePt, a.v);
    if (!best || d < best.d) best = { key: a.key, d };
  }
  if (best && (force || best.d <= 20)) return best.key;
  return null;
}

function cameraFacingPlaneNormal() {
  return camera.getWorldDirection(new THREE.Vector3()).normalize();
}

// Axis inference captures only within about 2°. Shift forces the nearest axis.
function inferMoveAxis(basePt, targetPt, delta, force = false) {
  const Ops = window.ChipCADOps;
  if (Ops) {
    const key = Ops.inferAxisFromDelta([delta.x, delta.y, delta.z], { force });
    if (key) return key;
    if (force) return Ops.inferAxisFromDelta([delta.x, delta.y, delta.z], { force: true });
  }
  const len = delta.length();
  if (len < 0.5 && !force) return null;
  const axes = [
    { key: 'x', v: new THREE.Vector3(1, 0, 0) },
    { key: 'y', v: new THREE.Vector3(0, 1, 0) },
    { key: 'z', v: new THREE.Vector3(0, 0, 1) },
  ];
  const dir = len > 1e-9 ? delta.clone().divideScalar(len) : new THREE.Vector3(1, 0, 0);
  const limit = Math.cos((2 * Math.PI) / 180);
  let best = null;
  for (const a of axes) {
    const c = Math.abs(dir.dot(a.v));
    if (!best || c > best.c) best = { key: a.key, c };
  }
  if (best && (force || best.c > limit)) return best.key;
  const s0 = projectToScreen(basePt);
  const s1 = projectToScreen(targetPt);
  if (!s0 || !s1) return force && best ? best.key : null;
  const dxs = s1.x - s0.x, dys = s1.y - s0.y;
  const dl = Math.hypot(dxs, dys);
  if (dl < 6 && !force) return null;
  let bestS = null;
  for (const a of axes) {
    const sa = projectToScreen(basePt.clone().addScaledVector(a.v, Math.max(len, 1)));
    if (!sa) continue;
    const ax = sa.x - s0.x, ay = sa.y - s0.y;
    const al = Math.hypot(ax, ay);
    if (al < 2) continue;
    const c = Math.abs((dxs * ax + dys * ay) / (dl * al));
    if (!bestS || c > bestS.c) bestS = { key: a.key, c };
  }
  if (bestS && (force || bestS.c > limit)) return bestS.key;
  return null;
}

const MOVE_AXIS_INFO = {
  x: { color: 0xef4444, label: 'On Red Axis' },
  y: { color: 0x22c55e, label: 'On Green Axis' },
  z: { color: 0x3b82f6, label: 'On Blue Axis' },
};

// ---- CC-221 (port of CC-220): SketchUp-style axis snap by screen distance + ray-to-axis closest point ----
function cc221MouseRay(e) {
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  return { origin: raycaster.ray.origin.clone(), dir: raycaster.ray.direction.clone().normalize() };
}
const CC221_AXES = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
function cc221ClosestOnAxis(e, base, key) {
  const A = new THREE.Vector3(...CC221_AXES[key]);
  const { origin: O, dir: D } = cc221MouseRay(e);
  const w0 = O.clone().sub(base);
  const b = D.dot(A), d = D.dot(w0), ee = A.dot(w0);
  const denom = 1 - b * b;
  if (denom < 1e-6) return null;
  const t = (ee - b * d) / denom;
  return { pt: base.clone().addScaledVector(A, t), t };
}
function cc221ScreenAxisNear(e, base, tolPx = 20) {
  const rect = renderer.domElement.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  const s0 = projectToScreen(base);
  if (!s0) return null;
  let best = null;
  for (const key of ['x', 'y', 'z']) {
    const A = new THREE.Vector3(...CC221_AXES[key]);
    let vx = 0, vy = 0;
    for (const sgn of [1, -1]) {
      const sp = projectToScreen(base.clone().addScaledVector(A, sgn * 50));
      if (!sp) continue;
      const dx = sp.x - s0.x, dy = sp.y - s0.y;
      if (Math.hypot(dx, dy) > Math.hypot(vx, vy)) { vx = dx; vy = dy; }
    }
    const len = Math.hypot(vx, vy);
    if (len < 4) continue;
    const wx = mx - s0.x, wy = my - s0.y;
    const dist = Math.abs(wx * vy - wy * vx) / len;
    // Only count the cursor as near the axis once it has moved along it (not while still at the base point).
    const along = (wx * vx + wy * vy) / len;
    if (dist <= tolPx && Math.abs(along) >= 3 && (!best || dist < best.dist)) best = { key, dist };
  }
  return best ? best.key : null;
}
function cc221PlaneTarget(e, base) {
  const { dir } = cc221MouseRay(e);
  let pt = null;
  if (Math.abs(dir.z) > 0.12) pt = rayIntersectPlane(e, base, new THREE.Vector3(0, 0, 1));
  if (!pt) {
    const camDir = new THREE.Vector3();
    camera.getWorldDirection(camDir);
    pt = rayIntersectPlane(e, base, camDir);
  }
  return pt;
}

function updateMoveFromEvent(e) {
  if (!moveState) return;
  // In Copy/Replica mode the original stays put, so it remains a valid inference target.
  const movingIds = new Set(moveState.sketchMove ? [] : selectedMovePartIds(moveState.partId));
  const snap = findSnap(e, moveState.copy ? {} : { excludePartIds: movingIds });
  const precise = moveSnapIsPrecise(snap) || !!(snap && (snap.kind === 'bbox_corner' || snap.label === 'Box Corner'));
  const engLock = ensureInferenceEngine()?.getLockState?.()?.axisLock;
  const lock = moveState.axisLock || ((engLock === 'x' || engLock === 'y' || engLock === 'z') ? engLock : null);
  // CC-221: axis snap decided in screen space against the R/G/B guides through the base point;
  // the 3D target is the closest point on that axis line to the mouse ray. Face hits never set depth.
  const inferred = lock || (e.shiftKey ? inferMoveAxisFromScreen(e, moveState.basePt, true) : cc221ScreenAxisNear(e, moveState.basePt, 20));
  let targetPt = null;
  let axisKey = null;
  if (inferred) {
    const A = new THREE.Vector3(...CC221_AXES[inferred]);
    let t = null;
    if (precise && snap && snap.pos) {
      const off = snap.pos.clone().sub(moveState.basePt);
      const ts = off.dot(A);
      const onAxis = off.clone().addScaledVector(A, -ts).length() < 0.05;
      if (onAxis) t = ts;
    }
    if (t == null) {
      const c = cc221ClosestOnAxis(e, moveState.basePt, inferred);
      t = c ? c.t : 0;
    }
    targetPt = moveState.basePt.clone().addScaledVector(A, t);
    axisKey = inferred;
  } else if (precise && snap) {
    targetPt = snap.pos.clone();
  } else {
    // Free move: ground plane through the clicked base point (camera plane fallback).
    targetPt = cc221PlaneTarget(e, moveState.basePt);
  }
  if (!targetPt) return;
  let delta = targetPt.clone().sub(moveState.basePt);
  if (axisKey) {
    if (axisKey === 'x') { delta.y = 0; delta.z = 0; }
    else if (axisKey === 'y') { delta.x = 0; delta.z = 0; }
    else { delta.x = 0; delta.y = 0; }
  } else if (!precise && !e.altKey) {
    const step = prefs.units === 'in' ? 3.175 : 1.0;
    delta.x = Math.round(delta.x / step) * step;
    delta.y = Math.round(delta.y / step) * step;
    delta.z = Math.round(delta.z / step) * step;
  }
  moveState.curDelta.copy(delta);
  if (moveState.stretch && window.ChipCADSketchSelect && moveState.stretchSnap) {
    window.ChipCADSketchSelect.restoreSelectionSketches(moveState.stretchSnap);
    const stretched = window.ChipCADSketchSelect.stretchSelected(delta);
    if (!stretched || !stretched.ok) {
      window.ChipCADSketchSelect.restoreSelectionSketches(moveState.stretchSnap);
    } else {
      refreshSketchDimsAfterEdit(moveState.sketchIds || []);
    }
  }
  moveState.axisKey = axisKey;
  moveState.alignLabel = (precise && snap && snap.partId && !movingIds.has(snap.partId))
    ? ('Aligned to ' + (snap.label || snap.kind))
    : null;
  const badge = axisKey ? MOVE_AXIS_INFO[axisKey].label : null;
  const visual = axisKey
    ? { pos: moveState.basePt.clone().add(delta), kind: 'axis', label: badge, color: MOVE_AXIS_INFO[axisKey].color, axisLine: { from: moveState.basePt.clone(), to: moveState.basePt.clone().add(delta), color: MOVE_AXIS_INFO[axisKey].color, dashed: false, locked: !!lock } }
    : snap;
  showSnapVisual(visual, e, badge ? { badgeOverride: badge } : null);
  const axisColor = axisKey ? MOVE_AXIS_INFO[axisKey].color : 0x94a3b8;
  renderMovePreview(moveState.basePt, delta, axisColor, axisKey);
  setDragReadout(null);
  clearLiveDrawDims();
  if (window.ChipCADMove0158) window.ChipCADMove0158.showDistance(delta.length());
}

let moveState = null;

let moveCopyPreview = null; // { mesh, edges } cloned preview used in Ctrl-copy mode

function disposeMoveCopyPreview() {
  if (!moveCopyPreview) return;
  for (const o of [moveCopyPreview.mesh, moveCopyPreview.edges]) {
    if (!o) continue;
    toolPreviewGroup.remove(o);
    o.geometry?.dispose();
    if (o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach(m => m.dispose());
    }
  }
  moveCopyPreview = null;
}

function ensureMoveCopyPreview() {
  if (moveCopyPreview || !moveState) return;
  const copies = [];
  for (const id of selectedMovePartIds(moveState.partId)) {
    const entry = partMeshes.get(id);
    if (!entry) continue;
    const srcMat = entry.mesh.material;
    const mats = (Array.isArray(srcMat) ? srcMat : [srcMat]).map(m => {
      const c = m.clone();
      c.transparent = true;
      c.opacity = 0.6;
      c.depthWrite = false;
      return c;
    });
    const mesh = new THREE.Mesh(entry.mesh.geometry.clone(), Array.isArray(srcMat) ? mats : mats[0]);
    mesh.renderOrder = 5;
    toolPreviewGroup.add(mesh);
    let edges = null;
    if (entry.edges) {
      edges = new THREE.LineSegments(entry.edges.geometry.clone(), new THREE.LineBasicMaterial({ color: 0x1d4ed8, transparent: true, opacity: 0.9 }));
      toolPreviewGroup.add(edges);
    }
    copies.push({ mesh, edges });
  }
  if (copies.length) moveCopyPreview = { mesh: copies[0].mesh, edges: copies[0].edges, copies };
}

function selectedSubtreePartIds(partId) {
  const ids = new Set();
  const addKey = (key) => {
    if (!key) return;
    for (const id of hierSubtreePartIds(key)) ids.add(id);
  };
  if (hierSelectedAsmKey) addKey(hierSelectedAsmKey);
  if (hierGroupSel && hierGroupSel.size && (!partId || hierGroupSel.has(partId) || hierSelectedAsmKey)) {
    for (const id of hierGroupSel) addKey(pk(id));
  }
  if (partId) addKey(pk(partId));
  if (!ids.size && partId) ids.add(partId);
  return [...ids];
}

function referencePartDisplayName(parts) {
  const list = (parts || []).filter(Boolean);
  const src = list.find(p => p.reference_source)?.reference_source || '';
  const stem = src ? String(src).split(/[\\/]/).pop().replace(/\.(step|stp|skp|sc|3mf|stl|chipcad\.json|chipcad)$/i, '') : '';
  // CC-221: name the Reference Part group that the given parts actually belong to
  // (their reference_group / tree parent), never simply the first assembly in the list.
  const hierName = (() => {
    const first = list[0];
    if (!first) return '';
    const ph = appState?.scene_meta?.partHierarchy;
    const assemblies = ph && Array.isArray(ph.assemblies) ? ph.assemblies : [];
    const byId = (id) => assemblies.find(a => a && String(a.id) === String(id));
    if (first.reference_group) {
      const a = byId(first.reference_group);
      if (a && a.name) return a.name;
    }
    try {
      let parent = hierParent(pk(first.id));
      let guard = 0;
      let topAsm = null;
      while (parent && isAsmKey(parent) && guard++ < 32) {
        topAsm = parent;
        const up = hierParent(parent);
        parent = up && isAsmKey(up) ? up : null;
      }
      if (topAsm) { const nm = hierName(topAsm); if (nm) return nm; }
    } catch (_) {}
    return '';
  })();
  const baseName = (list[0] && list[0].name) ? String(list[0].name).replace(/\s*\(\d+\)\s*$/, '') : '';
  return stem || hierName || baseName || 'Reference Part';
}

function referencePartTitle(parts) {
  const list = (parts || []).filter(Boolean);
  return `${referencePartDisplayName(list)} · REF (${list.length} subparts)`;
}

function referenceMemberIds(partId) {
  const part = appState?.parts?.find(p => p.id === partId);
  if (!part || !part.is_reference) return null;
  const group = part.reference_group;
  if (!group) return [partId];
  return (appState.parts || []).filter(p => p.is_reference && p.reference_group === group).map(p => p.id);
}

function selectedMovePartIds(partId) {
  const ids = new Set(selectedSubtreePartIds(partId));
  for (const id of [...ids]) {
    const members = referenceMemberIds(id);
    if (members) for (const m of members) ids.add(m);
  }
  return [...ids];
}

function referenceEditAllows(partId) {
  const part = appState?.parts?.find(p => p.id === partId);
  if (!part || !part.is_reference) return true;
  return window.ChipCADReferenceEdit && window.ChipCADReferenceEdit.group === part.reference_group;
}

function applyTransformDelta(data) {
  if (!data || !data.transform_delta) return false;
  const delta = data.transform_delta;
  const ids = delta.ids || data.ids || [];
  const metaById = new Map((data.parts_meta || []).map(p => [p.id, p]));
  if (appState && Array.isArray(appState.parts)) {
    for (const part of appState.parts) {
      if (!ids.includes(part.id)) continue;
      if (part.mesh && window.ChipCADMeshBin) window.ChipCADMeshBin.applyRigid(part.mesh, delta);
      const meta = metaById.get(part.id);
      if (meta) {
        part.bbox_min = meta.bbox_min;
        part.bbox_max = meta.bbox_max;
        part.faces = meta.faces;
        part.volume = meta.volume;
      }
      const entry = partMeshes.get(part.id);
      if (entry && part.mesh) {
        if (entry.mesh && entry.mesh.geometry) {
          entry.mesh.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(part.mesh.positions), 3));
          if (part.mesh.normals && part.mesh.normals.length) entry.mesh.geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(part.mesh.normals), 3));
          safeComputeBoundingSphere(entry.mesh.geometry);
        }
        entry.positions = part.mesh.positions;
        if (entry.edges && part.mesh.edges && part.mesh.edges.length) {
          entry.edges.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(part.mesh.edges), 3));
        }
        entry.mesh.position.set(0, 0, 0);
        entry.mesh.quaternion.identity();
        if (entry.edges) {
          entry.edges.position.set(0, 0, 0);
          entry.edges.quaternion.identity();
        }
      }
    }
  }
  if (typeof data.can_undo === 'boolean') appState.can_undo = data.can_undo;
  if (typeof data.can_redo === 'boolean') appState.can_redo = data.can_redo;
  if (Array.isArray(data.history)) appState.history = data.history;
  renderPartsList();
  renderInspector();
  updateDimensionOverlays();
  cc153ScheduleSnapCacheRefresh();
  return true;
}

function applyPartsDelta(data) {
  if (data && data.transform_delta) return applyTransformDelta(data);
  if (!data || !Array.isArray(data.parts_delta)) return false;
  const base = appState && Array.isArray(appState.parts) ? appState : { parts: [] };
  const parts = base.parts.slice();
  for (const updated of data.parts_delta) {
    const i = parts.findIndex(p => p.id === updated.id);
    if (i >= 0) parts[i] = updated;
    else parts.push(updated);
  }
  appState = Object.assign({}, base, {
    parts,
    can_undo: typeof data.can_undo === 'boolean' ? data.can_undo : base.can_undo,
    can_redo: typeof data.can_redo === 'boolean' ? data.can_redo : base.can_redo,
  });
  if (Array.isArray(data.history)) appState.history = data.history;
  if (partMeshes.size > 0) {
    for (const updated of data.parts_delta) {
      if (updated.mesh && updated.mesh.positions && updated.mesh.positions.length) isoMeshCache.set(updated.id, updated.mesh);
      const oldEntry = partMeshes.get(updated.id);
      if (oldEntry) {
        for (const obj of [oldEntry.mesh, oldEntry.edges]) {
          if (!obj) continue;
          partsGroup.remove(obj);
          obj.traverse?.(o => { o.geometry?.dispose(); o.material?.dispose(); });
        }
        partMeshes.delete(updated.id);
      }
      if (partShown(updated) || isoIsContext(updated.id)) cc153CreatePartMesh(updated);
    }
    renderPartsList();
    renderInspector();
    updateDimensionOverlays();
    cc153ScheduleSnapCacheRefresh();
    return true;
  }
  applyState(appState);
  return true;
}

function resetMovePreview() {
  if (!moveState) return;
  for (const id of selectedMovePartIds(moveState.partId)) {
    const entry = partMeshes.get(id);
    if (!entry) continue;
    entry.mesh.position.set(0, 0, 0);
    if (entry.edges) entry.edges.position.set(0, 0, 0);
  }
  disposeMoveCopyPreview();
  clearGroup(toolPreviewGroup);
  setDragReadout(null);
}

function addBoldTravelLine(a, b, color, dashed) {
  const len = a.distanceTo(b);
  if (len < 1e-6) return;
  const radius = Math.max(camera.position.distanceTo(a.clone().add(b).multiplyScalar(0.5)) * 0.0022, 0.25);
  const dir = b.clone().sub(a).normalize();
  if (!dashed) {
    const geo = new THREE.CylinderGeometry(radius, radius, len, 8, 1, true);
    const mat = new THREE.MeshBasicMaterial({ color, depthTest: false });
    const cyl = new THREE.Mesh(geo, mat);
    cyl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    cyl.position.copy(a).add(b).multiplyScalar(0.5);
    cyl.renderOrder = 970;
    toolPreviewGroup.add(cyl);
  } else {
    const ln = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([a, b]),
      new THREE.LineDashedMaterial({ color, dashSize: 5, gapSize: 3, depthTest: false })
    );
    ln.computeLineDistances();
    ln.renderOrder = 970;
    toolPreviewGroup.add(ln);
  }
}

function renderMovePreview(basePt, delta, axisColor, axisKey = null) {
  disposeMoveCopyPreview();
  clearGroup(toolPreviewGroup);
  const entry = partMeshes.get(moveState.partId);
  if (moveState.copy) {
    // Keep the original fully visible & snappable; glide a translucent replica preview.
    if (entry) {
      entry.mesh.position.set(0, 0, 0);
      if (entry.edges) entry.edges.position.set(0, 0, 0);
    }
    ensureMoveCopyPreview();
    if (moveCopyPreview) {
      const copies = moveCopyPreview.copies || [moveCopyPreview];
      for (const copy of copies) {
        copy.mesh.position.copy(delta);
        if (copy.edges) copy.edges.position.copy(delta);
      }
    }
  } else {
    for (const id of selectedMovePartIds(moveState.partId)) {
      const moved = partMeshes.get(id);
      if (!moved) continue;
      moved.mesh.position.copy(delta);
      if (moved.edges) moved.edges.position.copy(delta);
    }
  }
  const endPt = basePt.clone().add(delta);
  // Extend axis travel line through the start point so the axis reads clearly.
  if (axisKey && delta.length() > 1e-6) {
    const ext = delta.clone().normalize().multiplyScalar(-Math.max(delta.length() * 0.35, 40));
    const guide = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([basePt.clone().add(ext), endPt]),
      new THREE.LineBasicMaterial({ color: axisColor, depthTest: false })
    );
    guide.computeLineDistances();
    guide.renderOrder = 965;
    toolPreviewGroup.add(guide);
  }
  addBoldTravelLine(basePt, endPt, axisColor || 0x64748b, !axisKey);
}

async function applyLastMoveArray(arr) {
  if (!lastMoveCopy || !window.ChipCADOps) return;
  const offsets = window.ChipCADOps.moveArrayOffsets([lastMoveCopy.dx, lastMoveCopy.dy, lastMoveCopy.dz], arr);
  if (lastMoveCopy.kind === 'sketch') {
    const sources = drawnSketches.filter(sk => (lastMoveCopy.sourceIds || []).includes(sk.id));
    for (let i = 1; i < offsets.length; i++) {
      const d = new THREE.Vector3(offsets[i][0], offsets[i][1], offsets[i][2]);
      for (const sk of sources) drawnSketches.push(cloneSketchTranslated(sk, d));
    }
    renderDrawnSketches();
    rebuildSnapCache();
    await commitClientScene('copy', 'Sketch array');
  } else {
    const ids = (lastMoveCopy.ids && lastMoveCopy.ids.length) ? lastMoveCopy.ids : selectedMovePartIds(lastMoveCopy.partId);
    for (let i = 1; i < offsets.length; i++) {
      const res = await fetch('/api/parts/transform-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, dx: offsets[i][0], dy: offsets[i][1], dz: offsets[i][2], copy: true }),
      });
      const data = await res.json();
      if (!res.ok) { showToast(data.error || 'Array copy failed', true); return; }
      applyPartsDelta(data);
    }
  }
  showToast((arr.kind === 'internal' ? 'Internal' : 'External') + ' array ' + arr.count);
}

async function commitMove(delta) {
  if (!moveState) return;
  const st = moveState;
  resetMovePreview();
  moveState = null;
  if (delta.length() < 0.01 && !st.copy) return;
  if (st.sketchMove) {
    const ids = st.sketchIds && st.sketchIds.length ? st.sketchIds : selectedSketchList().map(s => s.id);
    const sources = drawnSketches.filter(sk => ids.includes(sk.id));
    if (st.stretch && window.ChipCADSketchSelect) {
      if (st.stretchSnap) window.ChipCADSketchSelect.restoreSelectionSketches(st.stretchSnap);
      const stretched = window.ChipCADSketchSelect.stretchSelected(delta);
      if (!stretched || !stretched.ok) {
        if (st.stretchSnap) window.ChipCADSketchSelect.restoreSelectionSketches(st.stretchSnap);
        refreshSketchDimsAfterEdit(ids);
        showToast((stretched && stretched.reason) || 'Move failed: the face could not stretch.', true);
        return;
      }
      const dimNote = refreshSketchDimsAfterEdit(ids, { skewed: !!stretched.skewed });
      renderDrawnSketches();
      rebuildSnapCache();
      updateDimensionOverlays();
      commitClientScene('move', 'Stretch sketch');
      showToast(dimNote || ('Moved ' + fmtLenUnit(delta.length())));
      return;
    }
    if (st.copy) {
      const copies = sources.map(sk => cloneSketchTranslated(sk, delta));
      for (const c of copies) drawnSketches.push(c);
      lastMoveCopy = { kind: 'sketch', sourceIds: sources.map(s => s.id), dx: delta.x, dy: delta.y, dz: delta.z };
      if (window.ChipCADSketchSelect) window.ChipCADSketchSelect.applyBox(copies.map(c => c.id), false);
      selectedSketch = copies[copies.length - 1] || selectedSketch;
    } else {
      for (const sk of sources) translateSketchInPlace(sk, delta);
      for (const d of placedDims) {
        if (!d.sketchId || !ids.includes(d.sketchId) || !d.p1 || !d.p2) continue;
        d.p1.add(delta);
        d.p2.add(delta);
      }
    }
    renderDrawnSketches();
    rebuildSnapCache();
    updateDimensionOverlays();
    commitClientScene('move', st.copy ? 'Copy sketch' : 'Move sketch');
    showToast((st.copy ? 'Copied ' : 'Moved ') + fmtLenUnit(delta.length()));
    return;
  }
  const moveIds = selectedMovePartIds(st.partId);
  const body = { ids: moveIds, dx: delta.x, dy: delta.y, dz: delta.z, copy: !!st.copy };
  if (st.rot) body.rotate = st.rot;
  const res = await fetch('/api/parts/transform-batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { showToast(data.error || 'Move failed', true); return; }
  applyPartsDelta(data);
  if (st.copy && v014Ctrl) {
    v014Ctrl.recordMoveCopy({ partId: st.partId, dx: delta.x, dy: delta.y, dz: delta.z });
  }
  if (st.copy) lastMoveCopy = { partId: st.partId, ids: moveIds.slice(), dx: delta.x, dy: delta.y, dz: delta.z };
  const snapNote = st.alignLabel ? (' · ' + st.alignLabel) : '';
  showToast(`${st.copy ? 'Copied' : 'Moved'} ${fmtLenUnit(delta.length())}${snapNote}`);
  if (!st.copy) {
    for (const id of moveIds) await propagateUpToLinks(id, null);
  }
}

// ---- Rotate (Q) State ----
let rotState = null;
let cc221RotateAxisLock = null; // CC-221
function cc221RotateAxisLockVec() {
  if (!cc221RotateAxisLock) return null;
  return cc221RotateAxisLock === 'x' ? new THREE.Vector3(1, 0, 0) : (cc221RotateAxisLock === 'y' ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1));
}

function buildProtractorVisual(pivot, axis, radius, refArm, angleDeg) {
  clearGroup(toolPreviewGroup);
  if (window.ChipCADProtractor0159 && typeof window.ChipCADProtractor0159.draw === 'function') {
    // CC-221: SketchUp tick-marked axis-colored protractor.
    window.ChipCADProtractor0159.draw(toolPreviewGroup, pivot, axis, refArm, angleDeg);
    return;
  }
  const basis = makePlaneBasis([axis.x, axis.y, axis.z]);
  const ringPts = [];
  for (let i = 0; i <= 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    ringPts.push(pivot.clone().addScaledVector(basis.u, Math.cos(a) * radius).addScaledVector(basis.v, Math.sin(a) * radius));
  }
  const col = Math.abs(axis.x) > 0.9 ? 0xe05252 : (Math.abs(axis.y) > 0.9 ? 0x42a85f : 0x3b82f6);
  const ring = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(ringPts),
    new THREE.LineBasicMaterial({ color: col, depthTest: false })
  );
  ring.renderOrder = 960;
  toolPreviewGroup.add(ring);

  if (refArm) {
    const p1 = pivot.clone().addScaledVector(refArm, radius * 1.25);
    const arm1 = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([pivot, p1]),
      new THREE.LineDashedMaterial({ color: 0x64748b, dashSize: 3, gapSize: 2, depthTest: false })
    );
    arm1.computeLineDistances();
    arm1.renderOrder = 961;
    toolPreviewGroup.add(arm1);

    const curArm = refArm.clone().applyAxisAngle(axis, (angleDeg * Math.PI) / 180);
    const p2 = pivot.clone().addScaledVector(curArm, radius * 1.25);
    const arm2 = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([pivot, p2]),
      new THREE.LineBasicMaterial({ color: col, depthTest: false })
    );
    arm2.renderOrder = 962;
    toolPreviewGroup.add(arm2);
  }
}

function resetRotatePreview() {
  if (rotState && rotState.sketchSnaps) {
    for (const snap of rotState.sketchSnaps) restoreSketchRotateSnapshot(snap);
    renderDrawnSketches();
  }
  if (rotState) {
    for (const id of selectedMovePartIds(rotState.partId)) {
      const entry = partMeshes.get(id);
      if (!entry) continue;
      entry.mesh.position.set(0, 0, 0);
      entry.mesh.quaternion.identity();
      if (entry.edges) {
        entry.edges.position.set(0, 0, 0);
        entry.edges.quaternion.identity();
      }
    }
  }
  clearGroup(toolPreviewGroup);
  setDragReadout(null);
}

function rotatePointAround(pt, pivot, axis, angleDeg) {
  const q = new THREE.Quaternion().setFromAxisAngle(axis, (angleDeg * Math.PI) / 180);
  return asVec3(pt).sub(pivot).applyQuaternion(q).add(pivot);
}

function snapshotSketchForRotate(sk) {
  return {
    id: sk.id,
    planeOrigin: asVec3(sk.planeOrigin),
    uAxis: asVec3(sk.uAxis),
    vAxis: asVec3(sk.vAxis),
    normal: asVec3(sk.normal),
    worldPoints: Array.isArray(sk.worldPoints) ? sk.worldPoints.map(asVec3) : null,
  };
}

function restoreSketchRotateSnapshot(snap) {
  const sk = drawnSketches.find((s) => s && s.id === snap.id);
  if (!sk) return;
  sk.planeOrigin = snap.planeOrigin.clone();
  sk.uAxis = snap.uAxis.clone();
  sk.vAxis = snap.vAxis.clone();
  sk.normal = snap.normal.clone();
  if (snap.worldPoints) sk.worldPoints = snap.worldPoints.map((p) => p.clone());
}

function rotateSketchFromSnapshot(snap, pivot, axis, angleDeg) {
  const sk = drawnSketches.find((s) => s && s.id === snap.id);
  if (!sk) return;
  const q = new THREE.Quaternion().setFromAxisAngle(axis, (angleDeg * Math.PI) / 180);
  sk.planeOrigin = rotatePointAround(snap.planeOrigin, pivot, axis, angleDeg);
  sk.uAxis = snap.uAxis.clone().applyQuaternion(q).normalize();
  sk.vAxis = snap.vAxis.clone().applyQuaternion(q).normalize();
  sk.normal = snap.normal.clone().applyQuaternion(q).normalize();
  if (snap.worldPoints) sk.worldPoints = snap.worldPoints.map((p) => rotatePointAround(p, pivot, axis, angleDeg));
}

function applyLiveRotatePreview(partId, pivot, axis, angleDeg) {
  if (rotState && rotState.sketchSnaps) {
    for (const snap of rotState.sketchSnaps) rotateSketchFromSnapshot(snap, pivot, axis, angleDeg);
    renderDrawnSketches();
    return;
  }
  const ids = selectedMovePartIds(partId);
  const q = new THREE.Quaternion().setFromAxisAngle(axis, (angleDeg * Math.PI) / 180);
  for (const id of ids) {
    const entry = partMeshes.get(id);
    if (!entry) continue;
    applyRotatePreviewEntry(entry, pivot, q);
  }
}
function applyRotatePreviewEntry(entry, pivot, q) {
  if (!entry) return;
  const offset = pivot.clone().negate().applyQuaternion(q).add(pivot);
  entry.mesh.quaternion.copy(q);
  entry.mesh.position.copy(offset);
  if (entry.edges) {
    entry.edges.quaternion.copy(q);
    entry.edges.position.copy(offset);
  }
}

async function commitRotate(angleDeg) {
  if (!rotState) return;
  const st = rotState;
  resetRotatePreview();
  rotState = null;
  if (Math.abs(angleDeg) < 0.01) return;
  if (st.sketchSnaps && st.sketchSnaps.length) {
    for (const snap of st.sketchSnaps) rotateSketchFromSnapshot(snap, st.pivot, st.axis, angleDeg);
    renderDrawnSketches();
    rebuildSnapCache();
    commitClientScene('rotate', 'Rotate sketch');
    showToast(`Rotated ${angleDeg.toFixed(1)}°`);
    if (typeof hudDims !== 'undefined' && hudDims) hudDims.hide();
    return;
  }
  const rotateIds = selectedMovePartIds(st.partId);
  const res = await fetch('/api/parts/transform-batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ids: rotateIds,
      dx: 0, dy: 0, dz: 0,
      rotate: {
        pivot: [st.pivot.x, st.pivot.y, st.pivot.z],
        axis: [st.axis.x, st.axis.y, st.axis.z],
        angle_deg: angleDeg,
      },
      copy: false,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { showToast(data.error || 'Rotate failed', true); return; }
  applyPartsDelta(data);
  showToast(`Rotated ${angleDeg.toFixed(1)}°`);
}

function selectionWorldBox(partId) {
  const ids = selectedMovePartIds(partId || selectedPartId);
  const box = new THREE.Box3();
  for (const id of ids) {
    const part = appState?.parts.find(p => p.id === id);
    if (!part || !part.bbox_min || !part.bbox_max) continue;
    box.expandByPoint(new THREE.Vector3(...part.bbox_min));
    box.expandByPoint(new THREE.Vector3(...part.bbox_max));
  }
  return box;
}

function bboxSnapCandidates(box) {
  if (!box || box.isEmpty()) return [];
  const min = box.min, max = box.max;
  const mid = min.clone().add(max).multiplyScalar(0.5);
  const pts = [];
  for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) {
    pts.push({ pos: new THREE.Vector3(x, y, z), kind: 'bbox_corner', label: 'Bounding Box Corner' });
  }
  const edges = [
    [new THREE.Vector3(min.x, min.y, min.z), new THREE.Vector3(max.x, min.y, min.z)],
    [new THREE.Vector3(min.x, max.y, min.z), new THREE.Vector3(max.x, max.y, min.z)],
    [new THREE.Vector3(min.x, min.y, max.z), new THREE.Vector3(max.x, min.y, max.z)],
    [new THREE.Vector3(min.x, max.y, max.z), new THREE.Vector3(max.x, max.y, max.z)],
    [new THREE.Vector3(min.x, min.y, min.z), new THREE.Vector3(min.x, max.y, min.z)],
    [new THREE.Vector3(max.x, min.y, min.z), new THREE.Vector3(max.x, max.y, min.z)],
    [new THREE.Vector3(min.x, min.y, max.z), new THREE.Vector3(min.x, max.y, max.z)],
    [new THREE.Vector3(max.x, min.y, max.z), new THREE.Vector3(max.x, max.y, max.z)],
    [new THREE.Vector3(min.x, min.y, min.z), new THREE.Vector3(min.x, min.y, max.z)],
    [new THREE.Vector3(max.x, min.y, min.z), new THREE.Vector3(max.x, min.y, max.z)],
    [new THREE.Vector3(min.x, max.y, min.z), new THREE.Vector3(min.x, max.y, max.z)],
    [new THREE.Vector3(max.x, max.y, min.z), new THREE.Vector3(max.x, max.y, max.z)],
  ];
  for (const [a, b] of edges) pts.push({ pos: a.clone().add(b).multiplyScalar(0.5), kind: 'midpoint', label: 'Bounding Box Midpoint' });
  pts.push({ pos: mid, kind: 'center', label: 'Bounding Box Center' });
  return pts;
}

let hoveredBoxCorner = null;

function screenSizedWorldRadius(px) {
  const dist = Math.max(1, camera.position.distanceTo(controls.target));
  const vFov = (camera.fov || 45) * Math.PI / 180;
  const worldH = 2 * Math.tan(vFov / 2) * dist;
  const h = Math.max(1, renderer.domElement.clientHeight || 800);
  return Math.max(0.6, worldH * (px / h) * 0.5);
}

function selectedBoxCorners() {
  if (!selectedPartId && !(hierGroupSel && hierGroupSel.size)) return [];
  const box = selectionWorldBox(selectedPartId);
  if (!box || box.isEmpty()) return [];
  const corners = [];
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) corners.push(new THREE.Vector3(x, y, z));
    }
  }
  return corners;
}

function pickSelectedBoxCorner(e, pxTol = 12) {
  const corners = selectedBoxCorners();
  if (!corners.length) return null;
  const rect = renderer.domElement.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  let best = null;
  let bestD = pxTol;
  for (const c of corners) {
    const scr = projectToScreen(c);
    if (!scr) continue;
    const d = Math.hypot(scr.x - mx, scr.y - my);
    if (d < bestD) { bestD = d; best = c; }
  }
  return best;
}

function addSelectionCornerHandles() {
  const tool = activeTool;
  if (tool !== 'select' && tool !== 'move' && tool !== 'rotate') return;
  const corners = selectedBoxCorners();
  if (!corners.length) return;
  const r = screenSizedWorldRadius(hoveredBoxCorner ? 13 : 10);
  for (const c of corners) {
    const hot = hoveredBoxCorner && hoveredBoxCorner.distanceTo(c) < 0.05;
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(hot ? r * 1.25 : r, 14, 10),
      new THREE.MeshBasicMaterial({ color: hot ? 0xfacc15 : 0xfde047, depthTest: true })
    );
    mesh.position.copy(c);
    mesh.userData.boxCorner = true;
    highlightGroup.add(mesh);
  }
}

function findRotatePivotSnap(e) {
  const hover = pickFaceAtEvent(e);
  const pid = selectedPartId || hover?.partId;
  const box = selectionWorldBox(pid);
  const rect = renderer.domElement.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  let best = null;
  let bestDist = 14;
  for (const cand of bboxSnapCandidates(box)) {
    const scr = projectToScreen(cand.pos);
    if (!scr) continue;
    const d = Math.hypot(scr.x - mx, scr.y - my);
    if (d < bestDist) {
      bestDist = d;
      best = { pos: cand.pos, kind: cand.kind, label: cand.label, partId: pid, faceHit: hover };
    }
  }
  return best || findSnap(e);
}

// ---- Tape Measure (T) State ----
let tapeState = null;
function axisColorForDir(v) {
  const a = [Math.abs(v.x), Math.abs(v.y), Math.abs(v.z)];
  if (a[0] > 0.999) return 0xef4444;
  if (a[1] > 0.999) return 0x22c55e;
  if (a[2] > 0.999) return 0x3b82f6;
  return 0xf59e0b;
}

function renderGuides3D() {
  clearGroup(guidesGroup);
  for (const g of constructionGuides) {
    const p1 = g.origin.clone().addScaledVector(g.dir, -2500);
    const p2 = g.origin.clone().addScaledVector(g.dir, 2500);
    const geom = new THREE.BufferGeometry().setFromPoints([p1, p2]);
    const mat = new THREE.LineDashedMaterial({
      color: 0xd946ef,
      dashSize: 6,
      gapSize: 4,
      transparent: true,
      opacity: 0.78,
    });
    const ln = new THREE.Line(geom, mat);
    ln.computeLineDistances();
    guidesGroup.add(ln);
    // Offset measurement line back to where the guide was generated from + distance label
    if (g.refPt) {
      const ml = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([g.refPt, g.origin]),
        new THREE.LineBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.85, depthTest: false })
      );
      ml.renderOrder = 905;
      guidesGroup.add(ml);
      for (const p of [g.refPt, g.origin]) {
        const dot = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 8), new THREE.MeshBasicMaterial({ color: 0xf59e0b, depthTest: false }));
        dot.position.copy(p);
        dot.scale.setScalar(Math.max(camera.position.distanceTo(p), 20) * 0.004);
        dot.renderOrder = 906;
        guidesGroup.add(dot);
      }
    }
  }
  syncGuideLabels();
}

const guideLabelEls = new Map();
function syncGuideLabels() {
  const live = new Set();
  for (const g of constructionGuides) {
    if (!g.refPt) continue;
    live.add(g.id);
    let el = guideLabelEls.get(g.id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'guide-offset-label';
      overlayLayer.appendChild(el);
      guideLabelEls.set(g.id, el);
    }
    el.textContent = fmtLenUnit(Math.abs(g.offset ?? g.refPt.distanceTo(g.origin)));
    const mid = g.refPt.clone().add(g.origin).multiplyScalar(0.5);
    const sc = projectToScreen(mid);
    if (!sc) { el.style.display = 'none'; continue; }
    el.style.display = '';
    el.style.left = `${sc.x}px`;
    el.style.top = `${sc.y}px`;
  }
  for (const [id, el] of guideLabelEls) {
    if (!live.has(id)) { el.remove(); guideLabelEls.delete(id); }
  }
}
let lastPlacedGuide = null;
let tapePreviewLabel = null;
function showTapePreviewLabel(mid, dist) {
  if (!tapePreviewLabel) {
    tapePreviewLabel = document.createElement('div');
    tapePreviewLabel.className = 'guide-offset-label preview';
    overlayLayer.appendChild(tapePreviewLabel);
  }
  const sc = projectToScreen(mid);
  if (!sc) { tapePreviewLabel.style.display = 'none'; return; }
  tapePreviewLabel.style.display = '';
  tapePreviewLabel.textContent = fmtLenUnit(Math.abs(dist));
  tapePreviewLabel.style.left = `${sc.x}px`;
  tapePreviewLabel.style.top = `${sc.y}px`;
}
function hideTapePreviewLabel() { if (tapePreviewLabel) tapePreviewLabel.style.display = 'none'; }

// ---- Anchor placed dimensions to their part's bounding box so they follow Push/Pull, Move, edits, Undo/Redo ----
function bboxNorm(p, part) {
  const out = [];
  for (let i = 0; i < 3; i++) {
    const span = part.bbox_max[i] - part.bbox_min[i];
    out.push(Math.abs(span) > 1e-9 ? (p.getComponent(i) - part.bbox_min[i]) / span : 0);
  }
  return out;
}
function bboxDenorm(n, part) {
  const v = new THREE.Vector3();
  for (let i = 0; i < 3; i++) v.setComponent(i, part.bbox_min[i] + n[i] * (part.bbox_max[i] - part.bbox_min[i]));
  return v;
}
function inferPartIdForDim(p1, p2) {
  if (!appState || !Array.isArray(appState.parts) || !p1 || !p2) return null;
  const tol = 0.5;
  const contains = (part, pt) => {
    if (!part?.bbox_min || !part?.bbox_max) return false;
    return pt.x >= part.bbox_min[0] - tol && pt.x <= part.bbox_max[0] + tol &&
           pt.y >= part.bbox_min[1] - tol && pt.y <= part.bbox_max[1] + tol &&
           pt.z >= part.bbox_min[2] - tol && pt.z <= part.bbox_max[2] + tol;
  };
  if (selectedPartId) {
    const sp = appState.parts.find(p => p.id === selectedPartId);
    if (sp && contains(sp, p1) && contains(sp, p2)) return sp.id;
  }
  for (const p of appState.parts) {
    if (contains(p, p1) && contains(p, p2)) return p.id;
  }
  return null;
}
function dimModeOf(d) {
  if (!d) return 'reference';
  if (d.mode === 'reference') return 'reference';
  if (d.mode === 'driving') return 'driving';
  if (d.partId || d.sketchId) return 'driving';
  return 'reference';
}
function bindDimToSketch(d) {
  if (!d || !d.p1 || !d.p2) return null;
  const tol = 0.6;
  for (const sk of drawnSketches) {
    if (!sk) continue;
    const segs = sketchWorldSegments(sk);
    for (const seg of segs) {
      const a = asVec3(seg.a), b = asVec3(seg.b);
      const match = (d.p1.distanceTo(a) < tol && d.p2.distanceTo(b) < tol) || (d.p1.distanceTo(b) < tol && d.p2.distanceTo(a) < tol);
      if (match) {
        d.sketchId = sk.id;
        d.sketchEdge = { a: [a.x, a.y, a.z], b: [b.x, b.y, b.z] };
        return sk;
      }
    }
  }
  return null;
}
function anchorDimToPart(d) {
  if (!d.partId && d.p1 && d.p2) d.partId = inferPartIdForDim(d.p1, d.p2);
  if (!d.sketchId) bindDimToSketch(d);
  const part = d.partId && appState?.parts.find(p => p.id === d.partId);
  if (!part) {
    d.a1n = null; d.a2n = null;
    if (d.sketchId) {
      if (!d.mode) d.mode = 'driving';
      return;
    }
    if (!d.mode) d.mode = 'reference';
    return;
  }
  d.a1n = bboxNorm(d.p1, part);
  d.a2n = bboxNorm(d.p2, part);
  if (d.radial && d.leaderEnd) d.leaderN = bboxNorm(d.leaderEnd, part);
  if (!d.mode) d.mode = 'driving';
}
let _dimMetaSaveTimer = null;
function scheduleSavePlacedDimsMeta() {
  clearTimeout(_dimMetaSaveTimer);
  _dimMetaSaveTimer = setTimeout(() => { saveSceneMetaToServer(); }, 180);
}
// ---- Keep placed dimensions glued to rotated parts (apply the part's rigid transforms instead of AABB re-anchoring) ----
let dimTrackParts = null; // Map partId -> { steps, bbox_min, bbox_max, base }
function partTransformSig(part) {
  return JSON.stringify((part.steps || []).filter(s => s.kind === 'transform').map(s => [s.id, s.dx, s.dy, s.dz, s.rotate_pivot, s.rotate_axis, s.rotate_angle_deg]));
}
function partHasRotation(part) {
  return (part?.steps || []).some(s => s.kind === 'transform' && Math.abs(s.rotate_angle_deg || 0) > 1e-6);
}
function snapshotPartsForDims() {
  const m = new Map();
  if (appState) for (const p of appState.parts) {
    m.set(p.id, { sig: partTransformSig(p), steps: (p.steps || []).filter(s => s.kind === 'transform').map(s => ({ ...s })), bbox_min: [...p.bbox_min], bbox_max: [...p.bbox_max], base: JSON.stringify(p.base), rotated: partHasRotation(p) });
  }
  return m;
}
function rotPt(p, s, inverse = false) {
  const ang = (s.rotate_angle_deg || 0) * Math.PI / 180 * (inverse ? -1 : 1);
  if (Math.abs(ang) < 1e-12) return p.clone();
  const piv = new THREE.Vector3(...(s.rotate_pivot || [0, 0, 0]));
  const ax = new THREE.Vector3(...(s.rotate_axis || [0, 0, 1])).normalize();
  return p.clone().sub(piv).applyAxisAngle(ax, ang).add(piv);
}
function applyStepToDim(d, s, inverse = false) {
  const t = new THREE.Vector3(s.dx || 0, s.dy || 0, s.dz || 0);
  const pts = ['p1', 'p2', 'leaderEnd'];
  for (const k of pts) {
    if (!d[k]) continue;
    if (!inverse) d[k] = rotPt(d[k], s, false).add(t);
    else d[k] = rotPt(d[k].clone().sub(t), s, true);
  }
  if (d.offsetVec) {
    const ang = (s.rotate_angle_deg || 0) * Math.PI / 180 * (inverse ? -1 : 1);
    if (Math.abs(ang) > 1e-12) {
      const ax = new THREE.Vector3(...(s.rotate_axis || [0, 0, 1])).normalize();
      d.offsetVec = d.offsetVec.clone().applyAxisAngle(ax, ang);
    }
  }
  if (d.normal) {
    const ang = (s.rotate_angle_deg || 0) * Math.PI / 180 * (inverse ? -1 : 1);
    if (Math.abs(ang) > 1e-12) d.normal = d.normal.clone().applyAxisAngle(new THREE.Vector3(...(s.rotate_axis || [0, 0, 1])).normalize(), ang);
  }
}
function translateDim(d, v) {
  for (const k of ['p1', 'p2', 'leaderEnd']) if (d[k]) d[k] = d[k].clone().add(v);
}
function reconcileDimsForParts(prev) {
  if (!prev || !appState) return;
  for (const np of appState.parts) {
    const op = prev.get(np.id);
    if (!op) continue;
    const dims = placedDims.filter(d => d.partId === np.id);
    const newSteps = (np.steps || []).filter(s => s.kind === 'transform');
    const oldSteps = op.steps;
    const rotatedNow = partHasRotation(np);
    if (dims.length) {
      const samePrefix = (a, b) => a.length <= b.length && a.every((s, i) => s.id === b[i].id);
      if (partTransformSig(np) !== op.sig) {
        if (samePrefix(oldSteps, newSteps)) {
          // appended transforms (rotate / move)
          for (const s of newSteps.slice(oldSteps.length)) for (const d of dims) applyStepToDim(d, s, false);
          // merged translation into last step?
          if (oldSteps.length && newSteps.length >= oldSteps.length) {
            const o = oldSteps[oldSteps.length - 1], n = newSteps[oldSteps.length - 1];
            if (o.id === n.id) {
              const dv = new THREE.Vector3((n.dx || 0) - (o.dx || 0), (n.dy || 0) - (o.dy || 0), (n.dz || 0) - (o.dz || 0));
              if (dv.lengthSq() > 1e-12 && (op.rotated || rotatedNow)) for (const d of dims) translateDim(d, dv);
            }
          }
        } else if (samePrefix(newSteps, oldSteps)) {
          // undone transforms
          for (const s of oldSteps.slice(newSteps.length).reverse()) for (const d of dims) applyStepToDim(d, s, true);
        }
      }
      // Translation via base origin change (clean box/cylinder move): follow if rotated.
      if ((op.rotated || rotatedNow)) {
        const sizeSame = [0, 1, 2].every(i => Math.abs((np.bbox_max[i] - np.bbox_min[i]) - (op.bbox_max[i] - op.bbox_min[i])) < 1e-6);
        const moved = new THREE.Vector3(np.bbox_min[0] - op.bbox_min[0], np.bbox_min[1] - op.bbox_min[1], np.bbox_min[2] - op.bbox_min[2]);
        if (sizeSame && moved.lengthSq() > 1e-12 && partTransformSig(np) === op.sig) {
          for (const d of dims) translateDim(d, moved);
        }
      }
    }
    for (const d of dims) d.oriented = rotatedNow;
  }
}

function refreshPlacedDimAnchors() {
  if (!appState) return;
  const byId = new Map(appState.parts.map(p => [p.id, p]));
  placedDims = placedDims.filter(d => !d.partId || byId.has(d.partId));
  const liveSketchIds = new Set(drawnSketches.map((s) => s && s.id).filter(Boolean));
  placedDims = placedDims.filter((d) => !d.sketchId || liveSketchIds.has(d.sketchId));
  for (const d of placedDims) {
    if (!d.partId && d.p1 && d.p2) d.partId = inferPartIdForDim(d.p1, d.p2);
    if (!d.sketchId) bindDimToSketch(d);
    const part = byId.get(d.partId);
    if (!part) {
      if (d.sketchId) { if (!d.mode) d.mode = 'driving'; }
      else if (!d.mode) d.mode = 'reference';
      continue;
    }
    if (!d.mode) d.mode = 'driving';
    if (!d.a1n || !d.a2n) { anchorDimToPart(d); if (partHasRotation(part)) d.oriented = true; continue; }
    if (d.paramName) continue; // CC-138: parameter-bound dims keep the endpoints written by the parametric rebuild
    if (d.oriented || partHasRotation(part)) continue; // rotated part: dims follow rigid transforms, not the world AABB
    const prevMesh = window.ChipCADHistory?.previewMeshFor?.(part.id);
    const boxPart = (prevMesh && prevMesh.bbox_min && prevMesh.bbox_max) ? prevMesh : part;
    d.p1.copy(bboxDenorm(d.a1n, boxPart));
    d.p2.copy(bboxDenorm(d.a2n, boxPart));
    if (d.radial && d.leaderN) d.leaderEnd = bboxDenorm(d.leaderN, boxPart);
  }
}

// ---- Dimension (D) Tool + Live W×D×H On-Model Dimensions (CAD drafting style, v0.1.2) ----
let dimState = null; // { phase: 'second'|'pull', p1, p2?, partId, offsetVec? }
let dimOffsetSnapGuide = null;
let lastPushPullDistance = null;
let lastMoveCopy = null;
let moveCopyArmed = false;
const liveDimEls = [];
const placedDimEls = new Map(); // placed dim object -> label record
const liveDimOffsets = new Map(); // "partId:axis" -> THREE.Vector3 custom offset
let hoveredDimKey = null;
let dimEditRec = null;
let dimPreviewLabel = null;
let selectedDimIds = new Set();

function dimScreenSegs(d) {
  if (!d || !d.p1 || !d.p2) return [];
  const off = offsetVecOf(d);
  const offLen = off.length() || 1;
  const dir = off.clone().multiplyScalar(1 / offLen);
  const gap = offLen * 0.025;
  const over = offLen * 0.18;
  const pts = [
    [d.p1.clone().addScaledVector(dir, gap), d.p1.clone().addScaledVector(dir, offLen + over)],
    [d.p2.clone().addScaledVector(dir, gap), d.p2.clone().addScaledVector(dir, offLen + over)],
    [d.p1.clone().add(off), d.p2.clone().add(off)],
  ];
  const segs = [];
  for (const [a, b] of pts) {
    const sa = projectToScreen(a), sb = projectToScreen(b);
    if (sa && sb) segs.push([sa, sb]);
  }
  return segs;
}

function distToScreenSeg(mx, my, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 < 1e-6 ? 0 : Math.max(0, Math.min(1, ((mx - a.x) * dx + (my - a.y) * dy) / len2));
  return Math.hypot(mx - (a.x + dx * t), my - (a.y + dy * t));
}

function pickDimensionAtEvent(e) {
  const rect = renderer.domElement.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  let best = null, bestD = 10;
  for (const d of placedDims) {
    const rec = placedDimEls.get(d);
    if (rec && rec.el && rec.el.style.display !== 'none') {
      const r = rec.el.getBoundingClientRect();
      if (e.clientX >= r.left - 2 && e.clientX <= r.right + 2 && e.clientY >= r.top - 2 && e.clientY <= r.bottom + 2) {
        return d;
      }
    }
    for (const [a, b] of dimScreenSegs(d)) {
      const dist = distToScreenSeg(mx, my, a, b);
      if (dist < bestD) { bestD = dist; best = d; }
    }
  }
  return best;
}

function selectDimensions(ids, additive) {
  if (!additive) selectedDimIds = new Set();
  for (const id of ids || []) if (id) selectedDimIds.add(id);
  if (!additive) {
    selectedPartId = null;
    selectedFace = null;
    selectedFaces = [];
    selectedEdges = [];
    selectedVertex = null;
    selectedSketch = null;
    if (window.ChipCADSketchSelect) window.ChipCADSketchSelect.clear();
  }
  updateDimensionOverlays();
  window.ChipCAD?.updateContextBar?.();
}

function clearDimSelection() {
  if (!selectedDimIds.size) return;
  selectedDimIds = new Set();
  updateDimensionOverlays();
}

function dimsInBox(b) {
  const rx0 = Math.min(b.x0, b.x1), rx1 = Math.max(b.x0, b.x1);
  const ry0 = Math.min(b.y0, b.y1), ry1 = Math.max(b.y0, b.y1);
  const crossing = b.x1 < b.x0;
  const inside = (p) => p.x >= rx0 && p.x <= rx1 && p.y >= ry0 && p.y <= ry1;
  const hits = [];
  for (const d of placedDims) {
    const segs = dimScreenSegs(d);
    const rec = placedDimEls.get(d);
    let badge = null;
    if (rec && rec.el && rec.el.style.display !== 'none') {
      const r = rec.el.getBoundingClientRect();
      badge = { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2, r };
    }
    if (!segs.length && !badge) continue;
    if (crossing) {
      const segHit = segs.some(([a, c]) => {
        const minX = Math.min(a.x, c.x), maxX = Math.max(a.x, c.x);
        const minY = Math.min(a.y, c.y), maxY = Math.max(a.y, c.y);
        return maxX >= rx0 && minX <= rx1 && maxY >= ry0 && minY <= ry1;
      });
      const badgeHit = badge && badge.r.right >= rx0 && badge.r.left <= rx1 && badge.r.bottom >= ry0 && badge.r.top <= ry1;
      if (segHit || badgeHit) hits.push(d.id);
    } else {
      const badgeInside = badge && badge.r.left >= rx0 && badge.r.right <= rx1 && badge.r.top >= ry0 && badge.r.bottom <= ry1;
      const pts = segs.flat();
      if (badgeInside || (pts.length && pts.every(inside))) hits.push(d.id);
    }
  }
  return hits;
}

async function deleteSelectedDimensions() {
  if (!selectedDimIds.size) return false;
  placedDims = placedDims.filter((d) => !selectedDimIds.has(d.id));
  selectedDimIds = new Set();
  updateDimensionOverlays();
  await commitClientScene('dim', 'Delete dimension');
  showToast('Deleted dimension');
  return true;
}

const AXIS_IDX = { x: 0, y: 1, z: 2 };

function dimWorldPerPx(pt) {
  const h = renderer.domElement.clientHeight || 800;
  if (camera.isOrthographicCamera) {
    const zoom = camera.zoom || 1;
    const world = Math.abs((camera.top - camera.bottom) / zoom);
    const per = world / h;
    return Number.isFinite(per) && per > 0 ? per : 1;
  }
  const dist = camera.position.distanceTo(pt);
  const fov = Number.isFinite(camera.fov) ? camera.fov : 38;
  const per = (2 * Math.tan(THREE.MathUtils.degToRad(fov * 0.5)) * dist) / h;
  return Number.isFinite(per) && per > 0 ? per : 1;
}

function dimLine(a, b, mat, order = 960) {
  const dashed = !!(mat && mat.userData && mat.userData.dashed);
  const color = mat && mat.color ? mat.color.getHex() : DIM_COLOR;
  const opacity = mat && mat.opacity != null ? mat.opacity : 1;
  const group = new THREE.Group();
  const span = a.distanceTo(b);
  if (span < 1e-6) return group;
  const pieces = [];
  if (!dashed) pieces.push([a, b]);
  else {
    const dir = b.clone().sub(a).normalize();
    const dash = Math.max(dimWorldPerPx(a) * 7, span / 18);
    const gap = dash * 0.55;
    let t = 0;
    while (t < span - 1e-4) {
      const t2 = Math.min(span, t + dash);
      pieces.push([a.clone().addScaledVector(dir, t), a.clone().addScaledVector(dir, t2)]);
      t = t2 + gap;
    }
  }
  for (const [p, q] of pieces) {
    const mid = p.clone().add(q).multiplyScalar(0.5);
    const dir = q.clone().sub(p).normalize();
    const view = camera.position.clone().sub(mid);
    let side = new THREE.Vector3().crossVectors(dir, view);
    if (side.lengthSq() < 1e-10) side = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 0, 1));
    const width = dimWorldPerPx(mid) * 0.45;
    side.normalize().multiplyScalar(Number.isFinite(width) ? width : 0.4); // CC-223: razor-thin drafting lines
    const geo = new THREE.BufferGeometry().setFromPoints([
      p.clone().add(side), q.clone().add(side), q.clone().sub(side),
      p.clone().add(side), q.clone().sub(side), p.clone().sub(side),
    ]);
    safeComputeBoundingSphere(geo);
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      color, depthTest: false, depthWrite: false, side: THREE.DoubleSide, transparent: opacity < 0.999, opacity,
    }));
    mesh.renderOrder = order;
    group.add(mesh);
  }
  return group;
}

// Witness lines + dimension line + arrowheads. Returns label anchor (dimension line midpoint).
function addCadDimension(group, p1, p2, offsetVec, hot, isRef = false) {
  const offLen = offsetVec.length();
  const span = p1.distanceTo(p2);
  if (offLen < 1e-6 || span < 1e-6) return p1.clone().add(p2).multiplyScalar(0.5);
  const dir = offsetVec.clone().multiplyScalar(1 / offLen);
  const gap = offLen * 0.025;
  const over = offLen * 0.18;
  const color = hot ? DIM_COLOR_HOT : (isRef ? DIM_REF_COLOR : DIM_COLOR);
  const mat = new THREE.LineBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true, opacity: 1 });
  mat.userData.dashed = !!isRef;
  group.add(dimLine(p1.clone().addScaledVector(dir, gap), p1.clone().addScaledVector(dir, offLen + over), mat));
  group.add(dimLine(p2.clone().addScaledVector(dir, gap), p2.clone().addScaledVector(dir, offLen + over), mat));
  const da = p1.clone().add(offsetVec);
  const db = p2.clone().add(offsetVec);
  group.add(dimLine(da, db, mat));

  const mid = da.clone().add(db).multiplyScalar(0.5);
  const wpp = dimWorldPerPx(mid);
  let arrowLen = Math.min(wpp * 13, span * 0.3);
  arrowLen = Math.max(arrowLen, Math.min(wpp * 6, span * 0.45));
  const arrowW = arrowLen * 0.34;
  const u = db.clone().sub(da).normalize();
  let side = new THREE.Vector3().crossVectors(u, dir);
  if (side.lengthSq() < 1e-10) side = new THREE.Vector3().crossVectors(u, new THREE.Vector3(0, 0, 1));
  if (side.lengthSq() < 1e-10) side = new THREE.Vector3().crossVectors(u, new THREE.Vector3(1, 0, 0));
  side.normalize();
  const outside = span < arrowLen * 2.6;
  const arrowMat = new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false, side: THREE.DoubleSide, transparent: false });
  const mkArrow = (tip, pointDir, extendOut) => {
    const base = tip.clone().addScaledVector(pointDir, -arrowLen);
    const geo = new THREE.BufferGeometry().setFromPoints([
      tip,
      base.clone().addScaledVector(side, arrowW * 0.5),
      base.clone().addScaledVector(side, -arrowW * 0.5),
    ]);
    const m = new THREE.Mesh(geo, arrowMat);
    m.renderOrder = 962;
    group.add(m);
    if (extendOut) group.add(dimLine(tip, tip.clone().addScaledVector(pointDir, arrowLen * 1.6), mat));
  };
  if (outside) {
    mkArrow(da, u.clone(), true);
    mkArrow(db, u.clone().negate(), true);
  } else {
    mkArrow(da, u.clone().negate(), false);
    mkArrow(db, u.clone(), false);
  }
  return mid;
}

function principalPerpAxes(u) {
  const out = [];
  for (const ax of [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)]) {
    const p = ax.clone().addScaledVector(u, -ax.dot(u));
    if (p.length() < 0.35) continue;
    p.normalize();
    if (!out.some(q => Math.abs(q.dot(p)) > 0.985)) out.push(p);
  }
  return out;
}

function defaultPerpOffset(u, len) {
  for (const c of [new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, -1, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0)]) {
    const p = c.clone().addScaledVector(u, -c.dot(u));
    if (p.length() > 0.3) return p.normalize().multiplyScalar(len);
  }
  return new THREE.Vector3(0, 0, len);
}

// SketchUp-style pull-out: offset follows the cursor (view plane), snapped to principal perpendicular axes.
function computeDimOffsetFromCursor(e, p1, p2) {
  const mid = p1.clone().add(p2).multiplyScalar(0.5);
  const u = p2.clone().sub(p1);
  const minOff = Math.max(dimWorldPerPx(mid) * 16, 2);
  if (u.lengthSq() < 1e-10) return new THREE.Vector3(0, 0, minOff);
  u.normalize();
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1
  );
  raycaster.setFromCamera(ndc, camera);
  const viewDir = new THREE.Vector3();
  camera.getWorldDirection(viewDir);
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(viewDir, mid);
  const hit = new THREE.Vector3();
  let v = null;
  if (raycaster.ray.intersectPlane(plane, hit)) {
    v = hit.sub(mid);
    v.addScaledVector(u, -v.dot(u));
  }
  if (!v || v.length() < 1e-6) return defaultPerpOffset(u, minOff);
  const vn = v.clone().normalize();
  let snap = null, best = Math.cos(THREE.MathUtils.degToRad(15));
  for (const p of principalPerpAxes(u)) {
    const d = Math.abs(vn.dot(p));
    if (d > best) { best = d; snap = p; }
  }
  let out = snap ? snap.clone().multiplyScalar(v.dot(snap)) : v.clone();
  if (out.length() < minOff) {
    if (out.lengthSq() < 1e-10) out = defaultPerpOffset(u, minOff);
    else out.setLength(minOff);
  }
  const Ops = window.ChipCADOps;
  if (Ops && placedDims.length) {
    const snapped = Ops.snapDimOffset(
      [out.x, out.y, out.z],
      placedDims.map(d => {
        const ov = offsetVecOf(d);
        return [ov.x, ov.y, ov.z];
      }),
    );
    if (snapped.snapped) {
      out.set(snapped.offset[0], snapped.offset[1], snapped.offset[2]);
      dimOffsetSnapGuide = out.clone();
    } else {
      dimOffsetSnapGuide = null;
    }
  }
  return out;
}

function describeOffset(off) {
  const n = off.clone().normalize();
  if (Math.abs(n.z) > 0.98) return n.z > 0 ? 'vertical up' : 'vertical down';
  if (Math.abs(n.z) < 0.05) return 'horizontal';
  return 'angled';
}

function offsetVecOf(d) {
  if (!d.offsetVec) {
    d.offsetVec = (d.offsetDir ? d.offsetDir.clone() : new THREE.Vector3(0, 0, 1)).multiplyScalar(d.offsetDist || 14);
  }
  return d.offsetVec;
}

function liveDimDefaultOffset(part, axis) {
  const size = new THREE.Vector3().fromArray(part.bbox_max).sub(new THREE.Vector3().fromArray(part.bbox_min));
  const off = Math.max(14, size.length() * 0.09);
  if (axis === 'x') return new THREE.Vector3(0, -off, 0);
  if (axis === 'y') return new THREE.Vector3(off, 0, 0);
  return new THREE.Vector3(1, -1, 0).normalize().multiplyScalar(off);
}

function liveDimSpan(part, axis) {
  const [x0, y0, z0] = part.bbox_min;
  const [x1, y1, z1] = part.bbox_max;
  if (axis === 'x') return { p1: new THREE.Vector3(x0, y0, z0), p2: new THREE.Vector3(x1, y0, z0) };
  if (axis === 'y') return { p1: new THREE.Vector3(x1, y0, z0), p2: new THREE.Vector3(x1, y1, z0) };
  return { p1: new THREE.Vector3(x1, y0, z0), p2: new THREE.Vector3(x1, y0, z1) };
}

function placedDimCoversAxis(partId, axis) {
  for (const d of placedDims) {
    if (d.partId !== partId) continue;
    const dir = d.p2.clone().sub(d.p1);
    if (dir.lengthSq() < 1e-10) continue;
    dir.normalize();
    if (Math.abs(dir.getComponent(AXIS_IDX[axis])) > 0.98) return true;
  }
  return false;
}

function getLiveDimItems() {
  const editingRecs = liveDimEls.filter(r => r.editing || r.drag);
  if (!prefs.showLiveDims && !editingRecs.length) return [];
  if (ppDrag || moveState || rotState || !appState) return [];
  const items = [];
  const part = (!selectedPartId) ? null : appState.parts.find(p => p.id === selectedPartId && partShown(p) && !p.error);
  if (part && prefs.showLiveDims) {
    for (const axis of ['x', 'y', 'z']) {
      const key = 'live:' + part.id + ':' + axis;
      const busy = liveDimEls.some(r => r.key === key && (r.editing || r.drag));
      if (!busy && placedDimCoversAxis(part.id, axis)) continue;
      const span = liveDimSpan(part, axis);
      if (span.p1.distanceTo(span.p2) < 1e-6) continue;
      const mapKey = part.id + ':' + axis;
      const off = liveDimOffsets.get(mapKey) || liveDimDefaultOffset(part, axis);
      items.push({ key, mapKey, partId: part.id, axis, p1: span.p1, p2: span.p2, offsetVec: off });
    }
  }
  return items;
}

function makeDimLabel(kind) {
  const el = document.createElement('div');
  el.className = kind === 'live' ? 'live-dim-pill' : 'placed-dim-badge';
  const valSpan = document.createElement('span');
  valSpan.className = 'dim-val';
  el.appendChild(valSpan);
  const rec = { el, valSpan, editing: false, drag: null, kind, key: null, ref: null };
  if (kind === 'placed') {
    const delBtn = document.createElement('button');
    delBtn.className = 'dim-del-btn';
    delBtn.textContent = '×';
    delBtn.title = 'Remove dimension';
    delBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    delBtn.onclick = (ev) => {
      ev.stopPropagation();
      placedDims = placedDims.filter(x => x !== rec.ref);
      selectedDimIds.delete(rec.ref && rec.ref.id);
      updateDimensionOverlays();
      commitClientScene('dim', 'Delete dimension');
    };
    el.appendChild(delBtn);
    rec.delBtn = delBtn;
  }
  el.title = 'Click to edit value • Drag to move (horizontal / vertical)';
  el.addEventListener('pointerenter', () => { hoveredDimKey = rec.key; });
  el.addEventListener('pointerleave', () => { if (hoveredDimKey === rec.key && !(rec.drag && rec.drag.moved)) hoveredDimKey = null; });
  el.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 || rec.editing) return;
    ev.stopPropagation();
    ev.preventDefault();
    rec.drag = { x: ev.clientX, y: ev.clientY, moved: false };
    try { el.setPointerCapture(ev.pointerId); } catch (_) {}
  });
  el.addEventListener('pointermove', (ev) => {
    if (!rec.drag) return;
    ev.stopPropagation();
    const dist = Math.hypot(ev.clientX - rec.drag.x, ev.clientY - rec.drag.y);
    if (!rec.drag.moved && dist < 5) return;
    rec.drag.moved = true;
    const g = currentDimGeometry(rec);
    if (!g) return;
    if (rec.kind === 'placed' && rec.ref?.radial) {
      rec.ref.leaderEnd = radialLeaderFromCursor(ev, rec.ref);
      const part = appState?.parts.find(p => p.id === rec.ref.partId);
      if (part) rec.ref.leaderN = bboxNorm(rec.ref.leaderEnd, part);
      return;
    }
    const off = computeDimOffsetFromCursor(ev, g.p1, g.p2);
    if (rec.kind === 'placed') {
      if (placedDims.includes(rec.ref)) rec.ref.offsetVec = off;
    } else {
      liveDimOffsets.set(rec.mapKey, off);
    }
  });
  const endDrag = (ev) => {
    if (!rec.drag) return;
    ev.stopPropagation();
    const moved = rec.drag.moved;
    rec.drag = null;
    try { el.releasePointerCapture(ev.pointerId); } catch (_) {}
    if (moved && rec.kind === 'placed') saveSceneMetaToServer();
    if (!moved && ev.type === 'pointerup' && rec.kind === 'placed' && rec.ref) selectDimensions([rec.ref.id], false);
    else if (!moved && ev.type === 'pointerup') startInlineDimEdit(rec);
  };
  el.addEventListener('pointerup', endDrag);
  el.addEventListener('pointercancel', endDrag);
  el.addEventListener('dblclick', (ev) => {
    ev.stopPropagation();
    ev.preventDefault();
    if (rec.kind === 'placed') startInlineDimEdit(rec);
  });
  el.addEventListener('click', (ev) => ev.stopPropagation());
  overlayLayer.appendChild(el);
  return rec;
}

function currentDimGeometry(rec) {
  if (rec.kind === 'placed') {
    const d = rec.ref;
    if (!d || !placedDims.includes(d)) return null;
    return { p1: d.p1, p2: d.p2 };
  }
  const part = appState?.parts.find(p => p.id === rec.partId);
  if (!part) return null;
  return liveDimSpan(part, rec.axis);
}

// True when a part mesh lies between the camera and `pt` (dimension is on the back side).
const _occRay = new THREE.Raycaster();
function isPointOccluded(pt) {
  if (!pt) return false;
  const dir = pt.clone().sub(camera.position);
  const dist = dir.length();
  if (dist < 1e-6) return false;
  dir.divideScalar(dist);
  _occRay.set(camera.position, dir);
  _occRay.near = 0;
  _occRay.far = dist - Math.max(0.05, dist * 0.002);
  const meshes = Array.from(partMeshes.values()).map(v => v.mesh);
  return _occRay.intersectObjects(meshes, false).length > 0;
}

function positionLabel(rec, mid) {
  const sc = mid ? projectToScreen(mid) : null;
  if (!sc) { rec.el.style.display = 'none'; return; }
  const active = rec.editing || hoveredDimKey === rec.key || !!(rec.drag && rec.drag.moved);
  if (!active && isPointOccluded(mid)) { rec.el.style.display = 'none'; return; }
  rec.el.style.display = rec.kind === 'placed' ? 'inline-flex' : 'block';
  rec.el.style.left = sc.x + 'px';
  rec.el.style.top = sc.y + 'px';
}

function renderPlacedDims3D() { /* graphics are drawn every frame by updateDimensionOverlays */ }
function syncPlacedDimBadges() { updateDimensionOverlays(); }
function updateLiveOnModelDims() { /* handled by updateDimensionOverlays */ }

function updateDimensionOverlays() {
  refreshPlacedDimAnchors();
  clearGroup(dimsGroup);

  // ---- placed D dimensions ----
  for (const [d, rec] of placedDimEls.entries()) {
    if (!placedDims.includes(d) && !rec.editing) {
      rec.el.remove();
      placedDimEls.delete(d);
    }
  }
  for (const d of placedDims) {
    let rec = placedDimEls.get(d);
    if (!rec) { rec = makeDimLabel('placed'); rec.ref = d; placedDimEls.set(d, rec); }
    rec.key = 'placed:' + d.id;
    const isRef = dimModeOf(d) === 'reference';
    const hot = hoveredDimKey === rec.key || !!(rec.drag && rec.drag.moved) || selectedDimIds.has(d.id);
    const cvStart = dimsGroup.children.length;
    const mid = d.radial ? addRadialDimension(dimsGroup, d, hot) : addCadDimension(dimsGroup, d.p1, d.p2, offsetVecOf(d), hot, isRef);
    // View panel: tag this dimension's 3D graphics so hidden-part dimensions can be hidden
    for (let ci = cvStart; ci < dimsGroup.children.length; ci++) dimsGroup.children[ci].userData.cvPlacedDim = d;
    rec.el._cvPlacedDim = d;
    rec.el.dataset.dimId = d.id;
    rec.el.dataset.dimMode = isRef ? 'reference' : 'driving';
    const len = d.p1.distanceTo(d.p2);
    if (!rec.editing) {
      const raw = d.radial ? radialLabelText(d) : (d.axis === 'dia' ? 'Ø ' + fmtLenUnit(len) : fmtLenUnit(len));
      const disp = isRef ? '(' + raw + ')' : raw;
      const label = (d.label || '').trim();
      const labelIsValue = !label || label === raw || label === disp || label === fmtLenUnit(len) || Number.isFinite(parseLenMm(label));
      rec.valSpan.textContent = labelIsValue ? disp : (label + ': ' + disp);
      if (d.paramName) rec.el.dataset.param = d.paramName;
      else delete rec.el.dataset.param;
    }
    if (!rec.ctxMenuBound) {
      rec.ctxMenuBound = true;
      rec.el.addEventListener('contextmenu', (ev) => {
        ev.preventDefault(); ev.stopPropagation();
        if (rec.ref) openDimContextMenu(ev.clientX, ev.clientY, rec);
      });
    }
    rec.el.title = isRef
      ? 'Reference dimension (read-only, tracks part live) • Click or right-click to switch to Driving • Drag to move'
      : (d.radial
        ? 'Driving dimension — click to edit (scroll to adjust) • Right-click for Reference / Ø-R • Drag to move leader'
        : 'Driving dimension — click to edit (scroll to adjust) • Right-click for Reference / options • Drag to move');
    rec.el.classList.toggle('dim-reference', isRef);
    rec.el.classList.toggle('dim-driving', !isRef);
    rec.el.classList.toggle('dim-hot', hot);
    rec.el.classList.toggle('dim-selected', selectedDimIds.has(d.id));
    positionLabel(rec, mid);
  }

  // ---- live W / D / H dimensions ----
  const items = getLiveDimItems();
  const keys = new Set(items.map(i => i.key));
  for (let i = liveDimEls.length - 1; i >= 0; i--) {
    const rec = liveDimEls[i];
    if (!keys.has(rec.key) && !rec.editing && !rec.drag) {
      rec.el.remove();
      liveDimEls.splice(i, 1);
      if (hoveredDimKey === rec.key) hoveredDimKey = null;
    }
  }
  for (const it of items) {
    let rec = liveDimEls.find(r => r.key === it.key);
    if (!rec) { rec = makeDimLabel('live'); rec.key = it.key; liveDimEls.push(rec); }
    rec.partId = it.partId; rec.axis = it.axis; rec.mapKey = it.mapKey;
    const hot = hoveredDimKey === rec.key || !!(rec.drag && rec.drag.moved);
    const cvStart = dimsGroup.children.length;
    const mid = addCadDimension(dimsGroup, it.p1, it.p2, it.offsetVec, hot);
    for (let ci = cvStart; ci < dimsGroup.children.length; ci++) dimsGroup.children[ci].userData.cvLivePartId = it.partId;
    rec.el._cvLivePartId = it.partId;
    if (!rec.editing) {
      const pfx = it.axis === 'x' ? 'W ' : it.axis === 'y' ? 'D ' : 'H ';
      rec.valSpan.textContent = pfx + fmtLenUnit(it.p1.distanceTo(it.p2));
    }
    rec.el.className = 'live-dim-pill axis-' + it.axis + (hot ? ' dim-hot' : '') + (rec.editing ? ' editing' : '');
    positionLabel(rec, mid);
  }

  // ---- D-tool pull-out preview ----
  if (dimState && dimState.phase === 'pull' && dimState.offsetVec) {
    if (!dimPreviewLabel) {
      dimPreviewLabel = document.createElement('div');
      dimPreviewLabel.className = 'placed-dim-badge dim-preview';
      overlayLayer.appendChild(dimPreviewLabel);
    }
    const mid = dimState.radial ? addRadialDimension(dimsGroup, dimState, true) : addCadDimension(dimsGroup, dimState.p1, dimState.p2, dimState.offsetVec, true);
    if (dimOffsetSnapGuide && !dimState.radial) {
      const a = dimState.p1.clone().add(dimOffsetSnapGuide);
      const b = dimState.p2.clone().add(dimOffsetSnapGuide);
      const guide = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([a, b]),
        new THREE.LineDashedMaterial({ color: 0xf59e0b, dashSize: 3, gapSize: 2, depthTest: false })
      );
      guide.computeLineDistances();
      guide.renderOrder = 980;
      dimsGroup.add(guide);
    }
    dimPreviewLabel.textContent = dimState.radial ? radialLabelText(dimState) : fmtLenUnit(dimState.p1.distanceTo(dimState.p2));
    const sc = projectToScreen(mid);
    dimPreviewLabel.style.display = sc ? 'inline-flex' : 'none';
    if (sc) { dimPreviewLabel.style.left = sc.x + 'px'; dimPreviewLabel.style.top = sc.y + 'px'; }
  } else if (dimPreviewLabel) {
    dimPreviewLabel.style.display = 'none';
  }
}

// ---- Inline editing + mouse-wheel adjust ----
function dimEditCurrentMm(rec) {
  if (rec.kind === 'placed' && rec.ref?.radial) {
    const r = rec.ref.p1.distanceTo(rec.ref.p2);
    return rec.ref.radialMode === 'rad' ? r : r * 2;
  }
  if (rec.kind === 'placed') return rec.ref.p1.distanceTo(rec.ref.p2);
  const g = currentDimGeometry(rec);
  return g ? g.p1.distanceTo(g.p2) : NaN;
}

function setPlacedDimMode(d, mode) {
  if (!d) return;
  if (mode === 'driving') {
    if (!d.partId && !d.sketchId) anchorDimToPart(d);
    if (!d.partId && !d.sketchId) {
      showToast('This dimension is not anchored to sketch geometry or a part and stays Reference.', true);
      return;
    }
    d.mode = 'driving';
    showToast('Dimension set to Driving (resizes part)');
  } else {
    d.mode = 'reference';
    showToast('Dimension set to Reference (read-only)');
  }
  updateDimensionOverlays();
  commitClientScene('dim', mode === 'driving' ? 'Make driving' : 'Make reference');
}

function openDimContextMenu(x, y, rec) {
  const d = rec?.ref;
  if (!d || !placedDims.includes(d)) return;
  closePartContextMenu();
  const isRef = dimModeOf(d) === 'reference';
  const menu = document.createElement('div');
  menu.className = 'ctx-menu dim-ctx-menu';
  const addItem = (label, fn, cls) => {
    const b = document.createElement('button');
    b.textContent = label;
    if (cls) b.className = cls;
    b.onclick = (e) => { e.stopPropagation(); closePartContextMenu(); fn(); };
    menu.appendChild(b);
  };
  addItem('Edit value', () => startInlineDimEdit(rec));
  if (isRef) addItem('Make driving', () => setPlacedDimMode(d, 'driving'));
  else addItem('Make reference', () => setPlacedDimMode(d, 'reference'));
  if (d.radial) {
    addItem(d.radialMode === 'rad' ? 'Show as Diameter (Ø)' : 'Show as Radius (R)', () => {
      d.radialMode = d.radialMode === 'rad' ? 'dia' : 'rad';
      updateDimensionOverlays();
      saveSceneMetaToServer();
    });
  }
  addItem('Delete', () => {
    placedDims = placedDims.filter(item => item !== d);
    selectedDimIds.delete(d.id);
    updateDimensionOverlays();
    commitClientScene('dim', 'Delete dimension');
  }, 'danger');
  document.body.appendChild(menu);
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = Math.max(6, Math.min(x, window.innerWidth - w - 6)) + 'px';
  menu.style.top = Math.max(6, Math.min(y, window.innerHeight - h - 6)) + 'px';
  ctxMenuEl = menu;
}

async function applyDimEditValue(rec, targetMm) {
  if (rec.kind === 'placed') {
    const ref = placedDims.includes(rec.ref)
      ? rec.ref
      : (rec.ref?.id ? placedDims.find(x => x.id === rec.ref.id) : null);
    if (ref) {
      rec.ref = ref;
      if (dimModeOf(ref) === 'reference') return;
      if (ref.radial) await applyRadialDimensionEdit(ref, targetMm);
      else await applyDrivingDimension(ref, targetMm);
    }
  } else {
    await applyLiveDimEdit(rec.partId, rec.axis, targetMm);
  }
}

async function applyLiveDimEdit(partId, axis, targetMm) {
  const part = appState?.parts.find(p => p.id === partId);
  if (!part) return;
  const i = AXIS_IDX[axis];
  const cur = part.bbox_max[i] - part.bbox_min[i];
  const delta = targetMm - cur;
  if (part.base.kind === 'box') {
    const nb = { ...part.base };
    const key = axis === 'x' ? 'width' : axis === 'y' ? 'depth' : 'height';
    nb[key] = nb[key] + delta;
    if (nb[key] < 0.1) { showToast('That size is too small.', true); return; }
    const ok = await apiCall('/api/parts/' + part.id, {
      method: 'PATCH',
      body: { base: { kind: 'box', width: nb.width, depth: nb.depth, height: nb.height, origin: nb.origin } },
    });
    if (ok) showToast((axis === 'x' ? 'Width' : axis === 'y' ? 'Depth' : 'Height') + ' set to ' + fmtLenUnit(targetMm));
    return;
  }
  if (part.base.kind === 'cylinder') {
    const nb = { ...part.base };
    if (axis === 'z') nb.height = nb.height + delta; else nb.diameter = nb.diameter + delta;
    const ok = await apiCall('/api/parts/' + part.id, {
      method: 'PATCH',
      body: { base: { kind: 'cylinder', diameter: nb.diameter, height: nb.height, origin: nb.origin } },
    });
    if (ok) showToast('Cylinder ' + (axis === 'z' ? 'height' : 'diameter') + ' set to ' + fmtLenUnit(targetMm));
    return;
  }
  const span = liveDimSpan(part, axis);
  await applyDrivingDimension({ partId, p1: span.p1, p2: span.p2 }, targetMm);
}

function startInlineDimEdit(rec) {
  if (rec.editing) return;
  if (rec.kind === 'placed' && dimModeOf(rec.ref) === 'reference') {
    const r = rec.el.getBoundingClientRect();
    openDimContextMenu(r.left, r.bottom + 4, rec);
    showToast('Reference dimension (read-only) — switch to Driving to resize');
    return;
  }
  if (dimEditRec && dimEditRec !== rec && dimEditRec.finish) dimEditRec.finish(true);
  rec.editing = true;
  dimEditRec = rec;
  const startMm = dimEditCurrentMm(rec);
  const inp = document.createElement('input');
  inp.className = 'placed-dim-input';
  inp.type = 'text';
  inp.autocomplete = 'off';
  inp.spellcheck = false;
  inp.value = fmtLen(startMm);
  rec.valSpan.innerHTML = '';
  rec.valSpan.appendChild(inp);
  let modeBtn = null;
  if (rec.kind === 'placed' && rec.ref) {
    modeBtn = document.createElement('button');
    modeBtn.type = 'button';
    modeBtn.className = 'dim-mode-toggle-btn';
    modeBtn.textContent = 'Drv';
    modeBtn.title = 'Driving dimension — click to switch to Reference (read-only)';
    modeBtn.addEventListener('pointerdown', (ev) => { ev.preventDefault(); ev.stopPropagation(); });
    modeBtn.addEventListener('click', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      const dRef = rec.ref;
      if (rec.finish) rec.finish(false);
      setPlacedDimMode(dRef, 'reference');
    });
    rec.valSpan.appendChild(modeBtn);
  }
  if (rec.delBtn) rec.delBtn.style.display = 'none';
  rec.el.classList.add('editing');
  inp.focus();
  inp.select();

  let done = false;
  let wheelTimer = null;
  let applying = false;
  let pendingMm = null;
  let lastAppliedMm = startMm;

  const flushWheel = async () => {
    if (applying || pendingMm == null) return;
    applying = true;
    while (pendingMm != null && !done) {
      const v = pendingMm;
      pendingMm = null;
      if (Math.abs(v - lastAppliedMm) > 1e-6) {
        lastAppliedMm = v;
        await applyDimEditValue(rec, v);
      }
    }
    applying = false;
    if (!done && document.activeElement !== inp) { inp.focus(); }
  };

  const finish = async (commit) => {
    if (done) return;
    const raw = inp.value;
    const inlineAssign = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/.exec(String(raw).trim());
    if (commit) {
      const probe = inlineAssign ? parseLenMm(inlineAssign[2]) : parseLenMm(raw);
      let radialOk = false;
      if (rec.kind === 'placed' && rec.ref?.radial) {
        const m = String(raw).trim().match(/^([rRØø]|dia|diam)?\s*(.+)$/);
        if (m && Number.isFinite(parseLenMm(m[2]))) radialOk = true;
      }
      if (!Number.isFinite(probe) && !radialOk) {
        showExprHint(inp, 'Invalid expression');
        done = false;
        return;
      }
      clearExprHint(inp);
    } else {
      clearExprHint(inp);
    }
    done = true;
    clearTimeout(wheelTimer);
    rec.editing = false;
    if (dimEditRec === rec) dimEditRec = null;
    rec.el.classList.remove('editing');
    if (rec.delBtn) rec.delBtn.style.display = '';
    rec.finish = null;
    while (applying) await new Promise(r => setTimeout(r, 30));
    if (commit) {
      let targetMm = inlineAssign ? parseLenMm(inlineAssign[2]) : parseLenMm(raw);
      if (rec.kind === 'placed' && rec.ref?.radial) {
        const m = String(raw).trim().match(/^([rRØø]|dia|diam)?\s*(.+)$/);
        if (m) {
          const pfx = (m[1] || '').toLowerCase();
          const v = parseLenMm(m[2]);
          if (Number.isFinite(v)) {
            if (pfx === 'r') { rec.ref.radialMode = 'rad'; targetMm = v; }
            else if (pfx) { rec.ref.radialMode = 'dia'; targetMm = v; }
            else targetMm = v;
          }
        }
      }
      if (Number.isFinite(targetMm) && targetMm >= 0.5 && Math.abs(targetMm - lastAppliedMm) > 0.005) {
        await applyDimEditValue(rec, targetMm);
      }
      if (inlineAssign && window.ChipCADFx && window.ChipCADFx.applyInlineDimension) {
        await window.ChipCADFx.applyInlineDimension(rec, raw);
        if (rec.ref) rec.ref.paramName = inlineAssign[1];
        saveSceneMetaToServer();
      }
    } else if (Math.abs(lastAppliedMm - startMm) > 1e-6) {
      await applyDimEditValue(rec, startMm); // Escape reverts wheel changes too
    }
    rec.valSpan.textContent = '';
    refreshPlacedDimAnchors();
    updateDimensionOverlays();
    if (rec.kind === 'placed' && Math.abs(lastAppliedMm - startMm) > 1e-6) {
      saveSceneMetaToServer();
    }
  };
  rec.finish = finish;

  inp.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  inp.addEventListener('keyup', (e) => e.stopPropagation());
  inp.addEventListener('pointerdown', (e) => e.stopPropagation());
  inp.addEventListener('blur', () => finish(true));

  const onWheel = (e) => {
    if (done) return;
    e.preventDefault();
    e.stopPropagation();
    const inches = prefs.units === 'in';
    // CC-130: view-aware step (Shift finer · Alt coarser)
    const stepMm = computeAutoWheelStep({ e }).mm;
    const dir = e.deltaY < 0 ? 1 : -1;
    let curMm = parseLenMm(inp.value);
    if (!Number.isFinite(curMm)) curMm = dimEditCurrentMm(rec);
    const minMm = inches ? 0.02 * MM_PER_IN : 0.5;
    let next = Math.round((curMm + dir * stepMm) / stepMm) * stepMm;
    next = Math.max(minMm, next);
    inp.value = fmtLen(next);
    inp.select();
    pendingMm = next;
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(flushWheel, 80);
  };
  inp.addEventListener('wheel', onWheel, { passive: false });
  rec.el.addEventListener('wheel', onWheel, { passive: false });
  rec.wheelHandler = onWheel;
}

window.addEventListener('wheel', (e) => {
  if (!dimEditRec || !dimEditRec.editing || !dimEditRec.wheelHandler) return;
  if (dimEditRec.el === e.target || dimEditRec.el.contains(e.target)) return;
  dimEditRec.wheelHandler(e); // block camera zoom and adjust value while editor is open
}, { passive: false, capture: true });

async function applyRadialDimensionEdit(d, targetMm) {
  if (d.mode === 'reference') { showToast('Reference dimension is read-only.', true); return; }
  const part = appState?.parts.find(p => p.id === d.partId);
  if (!part) return;
  const dia = d.radialMode === 'rad' ? targetMm * 2 : targetMm;
  if (dia < 0.5) { showToast('That size is too small.', true); return; }
  if (part.base.kind === 'cylinder') {
    const nb = { ...part.base };
    const curDia = d.p1.distanceTo(d.p2) * 2;
    nb.diameter = (part.steps && part.steps.length > 0) ? (nb.diameter + (dia - curDia)) : dia;
    if (nb.diameter < 0.5) { showToast('That size is too small.', true); return; }
    const ok = await apiCall('/api/parts/' + part.id, {
      method: 'PATCH',
      body: { base: { kind: 'cylinder', diameter: nb.diameter, height: nb.height, origin: nb.origin } },
    });
    if (ok) {
      refreshPlacedDimAnchors();
      updateDimensionOverlays();
      scheduleSavePlacedDimsMeta();
      showToast('Diameter set to ' + fmtLenUnit(dia));
    }
    return;
  }
  showToast('Only cylinder diameters can be driven from a radial dimension right now.', true);
}

function syncDimAfterDrive(d, edgeDir, targetMm) {
  const np = appState?.parts.find(p => p.id === d.partId);
  if (np && (d.oriented || partHasRotation(np))) {
    d.p2.copy(d.p1).addScaledVector(edgeDir, targetMm);
  } else {
    refreshPlacedDimAnchors();
  }
  updateDimensionOverlays();
  scheduleSavePlacedDimsMeta();
}

function refreshSketchDimsAfterEdit(ids, opts) {
  opts = opts || {};
  const idSet = new Set(ids || []);
  let conflict = '';
  for (const sk of drawnSketches) {
    if (idSet.size && !idSet.has(sk.id)) continue;
    if (sk.kind === 'rect') refreshRectSketchDims(sk);
    const dims = placedDims.filter(d => d.sketchId === sk.id);
    const driving = dims.filter(d => dimModeOf(d) === 'driving');
    if (sk.kind === 'rect') {
      const seen = { u: null, v: null };
      for (const d of driving) {
        if (d.sketchAxis !== 'u' && d.sketchAxis !== 'v') continue;
        const len = d.p1.distanceTo(d.p2);
        if (seen[d.sketchAxis] != null && Math.abs(seen[d.sketchAxis] - len) > 0.4) {
          conflict = 'Driving dimensions conflict on this rectangle.';
        }
        seen[d.sketchAxis] = len;
      }
      continue;
    }
    for (const d of dims) {
      if (!d.p1 || !d.p2) continue;
      const segs = sketchWorldSegments(sk);
      let best = null, bestD = 1e9;
      const mid = d.p1.clone().add(d.p2).multiplyScalar(0.5);
      for (const seg of segs) {
        const a = asVec3(seg.a), b = asVec3(seg.b);
        const dist = a.clone().add(b).multiplyScalar(0.5).distanceTo(mid);
        if (dist < bestD) { bestD = dist; best = { a, b }; }
      }
      if (best && bestD < 8) {
        d.p1.copy(best.a);
        d.p2.copy(best.b);
      } else if (dimModeOf(d) === 'driving') {
        placedDims = placedDims.filter((item) => item !== d);
        conflict = 'A driving dimension lost its geometry and was removed.';
      }
    }
  }
  updateDimensionOverlays();
  if (conflict) showToast(conflict, true);
  return conflict;
}

function refreshRectSketchDims(sk) {
  if (!sk || sk.kind !== 'rect') return;
  for (const d of placedDims) {
    if (d.sketchId !== sk.id || dimModeOf(d) !== 'driving') continue;
    if (d.sketchAxis === 'u') {
      d.p1.copy(uvToWorld(sk, sk.uMin, sk.vMin, 0));
      d.p2.copy(uvToWorld(sk, sk.uMax, sk.vMin, 0));
    } else if (d.sketchAxis === 'v') {
      d.p1.copy(uvToWorld(sk, sk.uMin, sk.vMin, 0));
      d.p2.copy(uvToWorld(sk, sk.uMin, sk.vMax, 0));
    }
    d.mode = 'driving';
  }
}

function applySketchDrivingDimension(d, targetMm) {
  const sk = drawnSketches.find(s => s.id === d.sketchId) || bindDimToSketch(d);
  if (!sk) { showToast('That dimension is not attached to sketch geometry.', true); return false; }
  const cur = d.p1.distanceTo(d.p2);
  if (cur < 0.05 || !(targetMm > 0.05)) { showToast('That size is too small.', true); return false; }
  const others = placedDims.filter(x => x !== d && x.sketchId === sk.id && dimModeOf(x) === 'driving');
  if (sk.kind === 'rect') {
    const u1 = worldToUV(sk, d.p1), u2 = worldToUV(sk, d.p2);
    const alongU = Math.abs(u1[1] - u2[1]) < 0.4;
    const alongV = Math.abs(u1[0] - u2[0]) < 0.4;
    const axis = alongU ? 'u' : alongV ? 'v' : null;
    const editingExisting = placedDims.includes(d) && dimModeOf(d) === 'driving';
    if (!editingExisting && axis && others.some(o => {
      const a = worldToUV(sk, o.p1), b = worldToUV(sk, o.p2);
      return axis === 'u' ? Math.abs(a[1] - b[1]) < 0.4 : Math.abs(a[0] - b[0]) < 0.4;
    })) {
      showToast('This sketch already has a driving dimension on that side.', true);
      return false;
    }
    if (alongU) {
      if (sk.centered) {
        const cu = (sk.uMin + sk.uMax) * 0.5;
        sk.uMin = cu - targetMm * 0.5;
        sk.uMax = cu + targetMm * 0.5;
      } else {
        const sign = sk.uMax >= sk.uMin ? 1 : -1;
        sk.uMax = sk.uMin + sign * targetMm;
      }
    } else if (alongV) {
      if (sk.centered) {
        const cv = (sk.vMin + sk.vMax) * 0.5;
        sk.vMin = cv - targetMm * 0.5;
        sk.vMax = cv + targetMm * 0.5;
      } else {
        const sign = sk.vMax >= sk.vMin ? 1 : -1;
        sk.vMax = sk.vMin + sign * targetMm;
      }
    } else {
      showToast('That dimension is not aligned to the rectangle.', true);
      return false;
    }
  } else {
    const dir = d.p2.clone().sub(d.p1).normalize();
    const delta = dir.multiplyScalar(targetMm - cur);
    const movePt = (p) => {
      const v = asVec3(p);
      if (v.distanceTo(d.p2) < 0.6) v.add(delta);
      return v;
    };
    if (sk.worldPoints) sk.worldPoints = sk.worldPoints.map(movePt);
    if (sk.points && sk.planeOrigin) {
      sk.points = sk.points.map(([u, v]) => {
        const w = uvToWorld(sk, u, v, 0);
        if (w.distanceTo(d.p2) < 0.6) w.add(delta);
        return worldToUV(sk, w);
      });
    }
    if (sk.kind === 'rect') { /* handled above */ }
  }
  d.p2.copy(d.p1).add(d.p2.clone().sub(d.p1).normalize().multiplyScalar(targetMm));
  if (sketchEditSession && d.sketchId === sketchEditSession.sketchId) {
    liveRebuildEditedSketch();
  }
  if (sk.kind === 'rect') {
    refreshRectSketchDims(sk);
    bindDimToSketch(d);
    const segs = sketchWorldSegments(sk);
    let best = null, bestD = 1e9;
    for (const seg of segs) {
      const a = asVec3(seg.a), b = asVec3(seg.b);
      const mid = a.clone().add(b).multiplyScalar(0.5);
      const want = d.p1.clone().add(d.p2).multiplyScalar(0.5);
      const dist = mid.distanceTo(want);
      if (dist < bestD) { bestD = dist; best = { a, b }; }
    }
    if (best) { d.p1.copy(best.a); d.p2.copy(best.b); }
  }
  renderDrawnSketches();
  rebuildSnapCache();
  updateDimensionOverlays();
  commitClientScene('dim', 'Driving dimension ' + fmtLenUnit(targetMm));
  showToast('Sketch resized to ' + fmtLenUnit(targetMm));
  return true;
}

async function applyDrivingDimension(d, targetMm) {
  if (d.mode === 'reference') { showToast('Reference dimension is read-only.', true); return; }
  if (d.sketchId || bindDimToSketch(d)) {
    const ok = applySketchDrivingDimension(d, targetMm);
    if (ok !== false && d.label && Number.isFinite(parseLenMm(String(d.label)))) d.label = null;
    return;
  }
  // CC-138: dimension pills bound to a global parameter drive the parametric rebuild.
  // A name typed onto a dimension that is not bound yet still has to resize the solid.
  if (d.paramName && window.ChipCADParametric?.driveDimension && window.ChipCADParametric.hasBindings?.()) {
    await window.ChipCADParametric.driveDimension(d, targetMm);
    return;
  }
  const part = appState?.parts.find(p => p.id === d.partId);
  if (!part) return;
  const curLen = d.p1.distanceTo(d.p2);
  const delta = targetMm - curLen;
  const edgeDir = d.p2.clone().sub(d.p1).normalize();

  if (part.base.kind === 'box') {
    const ax = Math.abs(edgeDir.x), ay = Math.abs(edgeDir.y), az = Math.abs(edgeDir.z);
    if (ax > 0.99 || ay > 0.99 || az > 0.99) {
      const nb = { ...part.base };
      const axis = ax > 0.99 ? 'x' : ay > 0.99 ? 'y' : 'z';
      const i = AXIS_IDX[axis];
      const key = axis === 'x' ? 'width' : axis === 'y' ? 'depth' : 'height';
      const bboxLen = part.bbox_max[i] - part.bbox_min[i];
      // CC-138 safety guard: a dimension whose anchors span beyond this single part's bounding box
      // (e.g. a cabinet-wide width pinned to one side panel) must not overwrite that panel's size.
      if (Array.isArray(d.a1n) && Array.isArray(d.a2n) && Math.abs((d.a2n[i] ?? 0) - (d.a1n[i] ?? 0)) > 1.01) {
        showToast('This dimension spans beyond its part, so it is treated as a reference dimension.', true);
        return;
      }
      if (Math.abs(bboxLen - curLen) < 0.01) nb[key] = nb[key] + delta;
      else nb[key] = targetMm;
      if (nb[key] < 0.1) { showToast('That size is too small.', true); return; }
      const ok = await apiCall('/api/parts/' + part.id, {
        method: 'PATCH',
        body: { base: { kind: 'box', width: nb.width, depth: nb.depth, height: nb.height, origin: nb.origin } },
      });
      if (ok) {
        syncDimAfterDrive(d, edgeDir, targetMm);
        showToast('Resized to ' + fmtLenUnit(targetMm));
      }
      return;
    }
  }

  if (part.base.kind === 'cylinder') {
    const nb = { ...part.base };
    const i = Math.abs(edgeDir.z) > 0.99 ? 2 : (Math.abs(edgeDir.x) >= Math.abs(edgeDir.y) ? 0 : 1);
    const bboxLen = part.bbox_max[i] - part.bbox_min[i];
    const useDelta = Math.abs(bboxLen - curLen) < 0.01;
    if (Math.abs(edgeDir.z) > 0.99) nb.height = useDelta ? nb.height + delta : targetMm;
    else nb.diameter = useDelta ? nb.diameter + delta : targetMm;
    if (nb.height < 0.1 || nb.diameter < 0.1) { showToast('That size is too small.', true); return; }
    const ok = await apiCall('/api/parts/' + part.id, {
      method: 'PATCH',
      body: { base: { kind: 'cylinder', diameter: nb.diameter, height: nb.height, origin: nb.origin } },
    });
    if (ok) {
      syncDimAfterDrive(d, edgeDir, targetMm);
      showToast('Resized cylinder to ' + fmtLenUnit(targetMm));
    }
    return;
  }

  let bestFace = null;
  let bestScore = -Infinity;
  for (const f of part.faces || []) {
    if (!f.normal) continue;
    const fn = new THREE.Vector3(f.normal[0], f.normal[1], f.normal[2]).normalize();
    const dot = fn.dot(edgeDir);
    if (dot > 0.92) {
      const dist = new THREE.Vector3(f.centroid[0], f.centroid[1], f.centroid[2]).distanceTo(d.p2);
      const score = dot * 100 - dist;
      if (score > bestScore) { bestScore = score; bestFace = f; }
    }
  }
  if (bestFace) {
    const ok = await apiCall('/api/parts/' + part.id + '/push_pull', {
      method: 'POST',
      body: { face_point: bestFace.centroid, normal: bestFace.normal, distance: delta },
    });
    if (ok) {
      syncDimAfterDrive(d, edgeDir, targetMm);
      showToast('Adjusted edge to ' + fmtLenUnit(targetMm));
    }
  } else {
    showToast('Could not find an end face aligned with this edge to resize.', true);
  }
}


// ---- Radial / diameter dimensions on circular edges (SketchUp-style leader) ----
function detectCircleFromSeg(seg) {
  if (!seg) return null;
  const segs = snapSegments.filter(s => s.partId === seg.partId);
  const key = (p) => `${Math.round(p.x * 20)},${Math.round(p.y * 20)},${Math.round(p.z * 20)}`;
  const adj = new Map();
  segs.forEach((s, i) => {
    for (const p of [s.a, s.b]) {
      const k = key(p);
      if (!adj.has(k)) adj.set(k, []);
      adj.get(k).push(i);
    }
  });
  const start = segs.indexOf(seg);
  if (start < 0) return null;
  const seen = new Set([start]);
  const stack = [start];
  while (stack.length) {
    const i = stack.pop();
    for (const p of [segs[i].a, segs[i].b]) {
      for (const j of adj.get(key(p)) || []) {
        if (!seen.has(j)) { seen.add(j); stack.push(j); }
      }
    }
  }
  if (seen.size < 8) return null;
  const pts = [];
  const pk = new Set();
  for (const i of seen) for (const p of [segs[i].a, segs[i].b]) { const k = key(p); if (!pk.has(k)) { pk.add(k); pts.push(p); } }
  const center = new THREE.Vector3();
  pts.forEach(p => center.add(p));
  center.multiplyScalar(1 / pts.length);
  // plane normal from first non-collinear triple
  let normal = null;
  for (let i = 2; i < pts.length && !normal; i++) {
    const n = new THREE.Vector3().crossVectors(pts[1].clone().sub(pts[0]), pts[i].clone().sub(pts[0]));
    if (n.length() > 1e-6) normal = n.normalize();
  }
  if (!normal) return null;
  const radii = pts.map(p => p.distanceTo(center));
  const r = radii.reduce((a, b) => a + b, 0) / radii.length;
  if (r < 0.2) return null;
  if (radii.some(x => Math.abs(x - r) > r * 0.03 + 0.05)) return null;
  if (pts.some(p => Math.abs(p.clone().sub(center).dot(normal)) > r * 0.03 + 0.05)) return null;
  // Must span a substantial arc (>= ~120 degrees) to be a circle/rim rather than a rounded corner chain
  const angles = pts.map(p => { const v = p.clone().sub(center); const b = makePlaneBasis([normal.x, normal.y, normal.z]); return Math.atan2(v.dot(b.v), v.dot(b.u)); }).sort((a, b) => a - b);
  let maxGap = (angles[0] + Math.PI * 2) - angles[angles.length - 1];
  for (let i = 1; i < angles.length; i++) maxGap = Math.max(maxGap, angles[i] - angles[i - 1]);
  if (Math.PI * 2 - maxGap < (Math.PI * 2) / 3) return null;
  return { center, normal, radius: r, partId: seg.partId };
}

function beginRadialPullOut(circ, rimPt) {
  const rim = rimPt.clone().sub(circ.center);
  rim.addScaledVector(circ.normal, -rim.dot(circ.normal));
  if (rim.lengthSq() < 1e-9) rim.copy(makePlaneBasis([circ.normal.x, circ.normal.y, circ.normal.z]).u);
  rim.normalize().multiplyScalar(circ.radius);
  const p2 = circ.center.clone().add(rim);
  dimState = { phase: 'pull', radial: true, radialMode: 'dia', normal: circ.normal.clone(), p1: circ.center.clone(), p2, partId: circ.partId, offsetVec: null, leaderEnd: null };
  clearGroup(toolPreviewGroup);
  statusHintEl.textContent = 'Radial dimension: move the mouse to pull the leader out, then click to place. Esc cancels.';
}

function radialLeaderFromCursor(e, d) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerNdc, camera);
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(d.normal, d.p1);
  const hit = new THREE.Vector3();
  const r = d.p1.distanceTo(d.p2);
  let dir = d.p2.clone().sub(d.p1).normalize();
  let len = r * 1.6;
  if (raycaster.ray.intersectPlane(plane, hit)) {
    const v = hit.sub(d.p1);
    if (v.length() > 1e-6) { dir = v.normalize(); len = Math.max(hit.distanceTo(d.p1) + r * 0.0, r * 1.15); }
  }
  return d.p1.clone().addScaledVector(dir, Math.max(len, r + dimWorldPerPx(d.p1) * 30));
}

function addRadialDimension(group, d, hot) {
  const color = hot ? DIM_COLOR_HOT : DIM_COLOR;
  const mat = new THREE.LineBasicMaterial({ color, depthTest: !hot, depthWrite: false, transparent: true, opacity: 0.95 });
  const center = d.p1, rim = d.p2;
  const r = center.distanceTo(rim);
  let end = d.leaderEnd ? d.leaderEnd.clone() : rim.clone().add(d.p2.clone().sub(center).normalize().multiplyScalar(r * 0.6));
  const dir = end.clone().sub(center);
  if (dir.lengthSq() < 1e-9) dir.copy(rim.clone().sub(center));
  dir.normalize();
  const rimOnLeader = center.clone().addScaledVector(dir, r);
  group.add(dimLine(center, end, mat));
  // small center cross
  const b = makePlaneBasis([d.normal.x, d.normal.y, d.normal.z]);
  const cs = Math.max(dimWorldPerPx(center) * 5, r * 0.08);
  group.add(dimLine(center.clone().addScaledVector(b.u, -cs), center.clone().addScaledVector(b.u, cs), mat));
  group.add(dimLine(center.clone().addScaledVector(b.v, -cs), center.clone().addScaledVector(b.v, cs), mat));
  const wpp = dimWorldPerPx(rimOnLeader);
  const arrowLen = Math.max(Math.min(wpp * 13, r * 0.5), wpp * 5);
  const arrowW = arrowLen * 0.34;
  let side = new THREE.Vector3().crossVectors(dir, d.normal);
  if (side.lengthSq() < 1e-10) side = b.v.clone();
  side.normalize();
  const outside = end.distanceTo(center) < r + arrowLen * 1.2;
  const tip = rimOnLeader;
  const base = outside ? tip.clone().addScaledVector(dir, arrowLen) : tip.clone().addScaledVector(dir, -arrowLen);
  const m = new THREE.Mesh(new THREE.BufferGeometry().setFromPoints([
    tip, base.clone().addScaledVector(side, arrowW * 0.5), base.clone().addScaledVector(side, -arrowW * 0.5),
  ]), new THREE.MeshBasicMaterial({ color, depthTest: !hot, depthWrite: false, side: THREE.DoubleSide, transparent: true }));
  m.renderOrder = 932;
  group.add(m);
  return end.clone().addScaledVector(dir, dimWorldPerPx(end) * 22);
}

function radialLabelText(d) {
  const r = d.p1.distanceTo(d.p2);
  return d.radialMode === 'rad' ? 'R ' + fmtLenUnit(r) : '\u00d8 ' + fmtLenUnit(r * 2);
}

function beginDimPullOut(p1, p2, partId) {
  dimState = { phase: 'pull', p1: p1.clone(), p2: p2.clone(), partId, offsetVec: null };
  clearGroup(toolPreviewGroup);
  statusHintEl.textContent = 'Dimension: Move the mouse to pull the dimension out (horizontal or vertical), then click to place. Esc cancels.';
}

// ---- Render Loop ----
function animate() {
  requestAnimationFrame(animate);
  syncGuideLabels();
  if (camAnim) {
    camAnim.t = Math.min(1, camAnim.t + 0.16);
    const s = 1 - Math.pow(1 - camAnim.t, 3);
    camera.position.lerpVectors(camAnim.startPos, camAnim.endPos, s);
    controls.target.lerpVectors(camAnim.startTarget, camAnim.endTarget, s);
    camera.up.lerpVectors(camAnim.startUp, camAnim.endUp, s).normalize();
    camera.lookAt(controls.target);
    if (camAnim.t >= 1) {
      camAnim = null;
      controls.update();
    }
  } else {
    controls.update();
  }
  updatePushPullGizmo();
  updatePpDistPill();
  updateCircleRadiusPill();
  updateNavWidget();
  updateDimensionOverlays();
  cc223SyncConstraintGlyphsToCamera();
  if (window.ChipCADInteract) window.ChipCADInteract.tick();
  renderer.render(scene, camera);
}
animate();

// ---- Face Highlighting ----
function clearHighlights() {
  while (highlightGroup.children.length) {
    const ch = highlightGroup.children.pop();
    ch.geometry?.dispose();
    ch.material?.dispose();
  }
}

function buildFaceOverlay(partId, faceIndex, colorHex, opacity) {
  const entry = partMeshes.get(partId);
  if (!entry) return null;
  const { triFaces, positions, indices } = entry;
  const verts = [];
  for (let t = 0; t < triFaces.length; t++) {
    if (triFaces[t] !== faceIndex) continue;
    for (let k = 0; k < 3; k++) {
      const vi = indices[t * 3 + k] * 3;
      verts.push(positions[vi], positions[vi + 1], positions[vi + 2]);
    }
  }
  if (!verts.length) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geom.computeVertexNormals();
  const mat = new THREE.MeshBasicMaterial({
    color: colorHex,
    transparent: true,
    opacity,
    side: THREE.DoubleSide,
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  return new THREE.Mesh(geom, mat);
}

function refreshHighlights() {
  clearHighlights();

  const selFaceList = selectedFaces.length ? selectedFaces : (selectedFace ? [selectedFace] : []);
  // CC-125: multi-part selection (box select / group) - tint every face of each selected part
  if (hierGroupSel && hierGroupSel.size > 1) {
    for (const pid of hierGroupSel) {
      const en = partMeshes.get(pid);
      if (!en || !en.mesh || !en.mesh.visible) continue;
      const part = appState?.parts.find(p => p.id === pid);
      for (const f of (part?.faces || [])) {
        if (selFaceList.some(sf => sf.partId === pid && sf.faceIndex === f.index)) continue;
        const ov = buildFaceOverlay(pid, f.index, 0x2563eb, pid === selectedPartId ? 0.30 : 0.22);
        if (ov) highlightGroup.add(ov);
      }
    }
  }
  for (const sf of selFaceList) {
    let ov = null;
    if (sf.splitLoop && sf.splitRegion) {
      ov = buildSplitRegionOverlay(sf.splitLoop, sf.splitRegion, 0x2563eb, 0.38);
    } else {
      ov = buildFaceOverlay(sf.partId, sf.faceIndex, 0x2563eb, 0.36);
    }
    if (ov) highlightGroup.add(ov);
  }

  for (const se of selectedEdges) {
    const eh = buildEdgeHighlight(se.a, se.b, 0xdb2777, 1.15);
    if (eh) highlightGroup.add(eh);
  }

  // CC-66: selected corner marker
  if (selectedVertex && selectedVertex.point) {
    highlightGroup.add(buildVertexMarker(selectedVertex.point, 0xf97316, 1.35));
  }

  if (hoveredSubEntity && hoveredSubEntity.kind === 'vertex' && activeTool === 'select') {
    // CC-66: subtle hover dot on the corner under the cursor
    const already = selectedVertex && selectedVertex.point.distanceTo(hoveredSubEntity.pos) < 1e-3;
    if (!already) highlightGroup.add(buildVertexMarker(hoveredSubEntity.pos, 0xfacc15, 1.0));
  } else if (hoveredSubEntity && hoveredSubEntity.kind === 'edge') {
    // CC-66/CC-72: slim, crisp hover highlight along the hovered edge
    const eh = buildEdgeHighlight(hoveredSubEntity.a, hoveredSubEntity.b, 0xf9a8d4, 0.85);
    if (eh) highlightGroup.add(eh);
  } else if (hoveredFace) {
    const alreadySelected = selFaceList.some(sf => sf.partId === hoveredFace.partId && sf.faceIndex === hoveredFace.faceIndex && sf.splitRegion === hoveredFace.splitRegion);
    if (!alreadySelected) {
      let ov = null;
      if (hoveredFace.splitLoop && hoveredFace.splitRegion) {
        ov = buildSplitRegionOverlay(hoveredFace.splitLoop, hoveredFace.splitRegion, 0x38bdf8, 0.30);
      } else {
        ov = buildFaceOverlay(hoveredFace.partId, hoveredFace.faceIndex, 0x38bdf8, 0.25);
      }
      if (ov) highlightGroup.add(ov);
    }
  }
  const boxIds = (hierGroupSel && hierGroupSel.size) ? [...hierGroupSel] : (selectedPartId ? selectedMovePartIds(selectedPartId) : []);
  if (boxIds.length) {
    const box = new THREE.Box3();
    for (const id of boxIds) {
      const part = appState?.parts.find(p => p.id === id);
      if (!part || !part.bbox_min || !part.bbox_max) continue;
      box.expandByPoint(new THREE.Vector3(...part.bbox_min));
      box.expandByPoint(new THREE.Vector3(...part.bbox_max));
    }
    if (!box.isEmpty()) {
      const size = box.getSize(new THREE.Vector3());
      const mid = box.getCenter(new THREE.Vector3());
      const geom = new THREE.EdgesGeometry(new THREE.BoxGeometry(Math.max(size.x, 0.1), Math.max(size.y, 0.1), Math.max(size.z, 0.1)));
      const line = new THREE.LineSegments(geom, new THREE.LineBasicMaterial({ color: 0x2563eb, depthTest: true, transparent: true, opacity: 0.95 }));
      line.position.copy(mid);
      highlightGroup.add(line);
    }
  }
  addSelectionCornerHandles();
  if (typeof syncFitButtonTitle === 'function') syncFitButtonTitle();
}

// ---- Raycasting for Hover & Click ----
const raycaster = new THREE.Raycaster();
const pointerNdc = new THREE.Vector2();
let pointerDownXY = null;

function pickFaceAtEvent(e) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  raycaster.setFromCamera(pointerNdc, camera);
  const meshes = Array.from(partMeshes.values()).filter(v => v.mesh && v.mesh.visible).map(v => v.mesh);
  const hits = raycaster.intersectObjects(meshes, false);
  if (!hits.length) return null;
  const secClip = window.ChipCADSection && window.ChipCADSection.isClipped;
  const visibleHits = secClip ? hits.filter(h => !secClip(h.point)) : hits;
  const selectedHit = selectedPartId ? visibleHits.find(h => h.object.userData.partId === selectedPartId) : null;
  const hit = selectedHit || visibleHits[0];
  if (!hit) return null;
  const partId = hit.object.userData.partId;
  const entry = partMeshes.get(partId);
  if (!entry || hit.faceIndex == null) return null;
  if (!partPickable(partId)) return null;
  if (window.ChipCADLayers && window.ChipCADLayers.faceVisible && hit.faceIndex != null) {
    const brepGuess = entry.triFaces ? entry.triFaces[hit.faceIndex] : hit.faceIndex;
    if (!window.ChipCADLayers.faceVisible(partId, brepGuess)) return null;
  }
  const brepFaceIndex = entry.triFaces ? entry.triFaces[hit.faceIndex] : hit.faceIndex;
  const part = appState?.parts.find(p => p.id === partId);
  const face = part?.faces.find(f => f.index === brepFaceIndex) || null;
  const triangleNormal = hit.face && hit.face.normal ? hit.face.normal.clone() : null;
  return { partId, faceIndex: brepFaceIndex, face, point: hit.point, triangleNormal };
}

// ---- Paint Bucket State & UI ----
let paintState = { tab: 'colors', color: CURATED_COLORS[0], material: 'maple', resetColor: false, clearMat: false };

function initPaintBucketUi() {
  const cGrid = document.getElementById('paint-color-grid');
  const mGrid = document.getElementById('paint-mat-grid');
  const customInp = document.getElementById('paint-custom-hex');

  cGrid.innerHTML = '';
  for (const hex of CURATED_COLORS) {
    const btn = document.createElement('button');
    btn.className = 'color-swatch-btn' + (paintState.color === hex ? ' active' : '');
    btn.style.background = hex;
    btn.title = hex;
    btn.onclick = () => {
      paintState.color = hex;
      paintState.resetColor = false;
      customInp.value = hex;
      cGrid.querySelectorAll('.color-swatch-btn').forEach(b => b.classList.toggle('active', b === btn));
    };
    cGrid.appendChild(btn);
  }

  customInp.oninput = () => {
    paintState.color = customInp.value;
    paintState.resetColor = false;
    cGrid.querySelectorAll('.color-swatch-btn').forEach(b => b.classList.remove('active'));
  };

  document.getElementById('paint-reset-color').onclick = () => {
    paintState.resetColor = true;
    cGrid.querySelectorAll('.color-swatch-btn').forEach(b => b.classList.remove('active'));
    showToast('Click any part to reset its color to default');
  };

  mGrid.innerHTML = '';
  for (const def of MATERIAL_DEFS) {
    const btn = document.createElement('button');
    btn.className = 'mat-swatch-btn' + (paintState.material === def.id ? ' active' : '');
    const chip = document.createElement('div');
    chip.className = 'mat-preview-chip';
    chip.style.backgroundImage = `url(${materialPreviewDataUrls.get(def.id)})`;
    const lbl = document.createElement('span');
    lbl.textContent = def.name;
    btn.append(chip, lbl);
    btn.dataset.matId = def.id;
    btn.onclick = () => {
      paintState.tab = 'materials';
      paintState.material = def.id;
      paintState.clearMat = false;
      document.getElementById('paint-tab-colors')?.classList.remove('active');
      document.getElementById('paint-tab-materials')?.classList.add('active');
      document.getElementById('paint-colors-pane')?.classList.add('hidden');
      document.getElementById('paint-materials-pane')?.classList.remove('hidden');
      mGrid.querySelectorAll('.mat-swatch-btn').forEach(b => b.classList.toggle('active', b === btn));
    };
    mGrid.appendChild(btn);
  }

  document.getElementById('paint-clear-mat').onclick = () => {
    paintState.clearMat = true;
    mGrid.querySelectorAll('.mat-swatch-btn').forEach(b => b.classList.remove('active'));
    showToast('Click any part to clear its material');
  };

  document.querySelectorAll('[data-ptab]').forEach(btn => {
    btn.onclick = () => {
      paintState.tab = btn.dataset.ptab;
      document.getElementById('paint-tab-colors').classList.toggle('active', paintState.tab === 'colors');
      document.getElementById('paint-tab-materials').classList.toggle('active', paintState.tab === 'materials');
      document.getElementById('paint-colors-pane').classList.toggle('hidden', paintState.tab !== 'colors');
      document.getElementById('paint-materials-pane').classList.toggle('hidden', paintState.tab !== 'materials');
    };
  });

  document.getElementById('paint-close').onclick = () => setTool('select');
}


// ==== CC-76: Wheel-only Circle sizing ====
// Click 1 places the center and starts at a clean default radius; moving the mouse never
// changes the radius. Only the mouse wheel (fine steps), Shift+wheel (ultra-fine),
// Alt+wheel (coarse) or typing a radius changes it. Click / Enter confirms.
let circleWheelAccum = 0;
let circleWheelLastT = 0;
let circleReadoutXY = null;
function circleSizingActive() { return !!drawState && drawState.kind === 'circle' && activeTool === 'circle'; }
function circleDefaultRadiusMm() { return prefs.units === 'in' ? 6.35 : 5.0; }
function circleMinRadiusMm() { return prefs.units === 'in' ? 25.4 / 64 : 0.5; }
function circleWheelStepMm(e) {
  // CC-130: view-aware step (Shift finer · Alt coarser)
  return computeAutoWheelStep({ e }).mm;
}
function circleFmtNum(mm) {
  if (prefs.units === 'in') {
    let t = (mm / 25.4).toFixed(5).replace(/0+$/, '');
    if (t.endsWith('.')) t += '0';
    const dot = t.indexOf('.');
    if (dot >= 0) while (t.length - dot - 1 < 3) t += '0';
    return t + '"';
  }
  let t = mm.toFixed(3).replace(/0+$/, '');
  if (t.endsWith('.')) t += '0';
  return t + ' mm';
}
function circleRadiusLabel(r) { return `R ${circleFmtNum(r)} (Ø ${circleFmtNum(r * 2)})`; }
function circleSizingReadoutText() {
  const r = drawState.radius;
  const typed = vcbBuffer ? ` · Typing R ${vcbBuffer}` : '';
  return `${circleRadiusLabel(r)}${typed} · Wheel to size · Click/Enter`;
}
function circleWorldToClient(pt) {
  const rect = renderer.domElement.getBoundingClientRect();
  const v = pt.clone().project(camera);
  return { clientX: rect.left + (v.x * 0.5 + 0.5) * rect.width, clientY: rect.top + (-v.y * 0.5 + 0.5) * rect.height };
}
function circleShowReadout(e) {
  if (!circleSizingActive()) return;
  if (e && Number.isFinite(e.clientX)) circleReadoutXY = { clientX: e.clientX, clientY: e.clientY };
  setDragReadout(null);
  syncHudDimsFromLive();
}
function circleRenderSizing() {
  if (!circleSizingActive()) return;
  clearGroup(toolPreviewGroup);
  renderSketchShape({
    kind: 'circle',
    planeOrigin: drawState.planeOrigin, uAxis: drawState.uAxis, vAxis: drawState.vAxis, normal: drawState.normal,
    u: drawState.u0, v: drawState.v0, radius: drawState.radius,
  });
  const c = uvToWorld(drawState, drawState.u0, drawState.v0, 0.16);
  const edge = uvToWorld(drawState, drawState.u0 + drawState.radius, drawState.v0, 0.16);
  const radiusLine = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([c, edge]),
    new THREE.LineBasicMaterial({ color: 0x0ea5e9, depthTest: false }),
  );
  radiusLine.name = 'circle-radius-guide';
  toolPreviewGroup.add(radiusLine);
}
function circleSetRadius(r) {
  drawState.radius = Math.max(circleMinRadiusMm(), Math.round(r * 1e6) / 1e6);
  drawState.wheelRadius = drawState.radius;
  circleRenderSizing();
  circleShowReadout(null);
}
function circleTypedRadiusMm(rawText) {
  const raw = String(rawText == null ? vcbBuffer : rawText).trim();
  if (!raw) return null;
  const dia = raw.match(/^(.*\S)\s*(?:[dD]|dia|diameter)$/);
  if (dia) {
    const d = parseLenMm(dia[1]);
    return Number.isFinite(d) && d > 0 ? d / 2 : null;
  }
  const sides = raw.match(/^(\d+)\s*[sS]$/);
  if (sides) {
    if (drawState) drawState.sides = Math.max(3, parseInt(sides[1], 10));
    return drawState && drawState.radius ? drawState.radius : null;
  }
  const r = parseLenMm(raw);
  return Number.isFinite(r) && r > 0 ? r : null;
}
function circleApplyTypedLive() {
  if (!circleSizingActive()) return;
  const r = circleTypedRadiusMm();
  if (r !== null) drawState.radius = Math.max(circleMinRadiusMm(), r);
  else if (!vcbBuffer.trim() && Number.isFinite(drawState.wheelRadius)) drawState.radius = drawState.wheelRadius;
  circleRenderSizing();
  circleShowReadout(null);
}
function circleConfirmSizing() {
  if (!circleSizingActive()) return;
  if (vcbBuffer.trim() && circleTypedRadiusMm() == null) {
    vcbPillEl.classList.add('expr-invalid');
    vcbPillEl.textContent = `Invalid: ${vcbBuffer.trim()}`;
    showToast('Circle size is a radius, or a diameter with d', true);
    return;
  }
  const typed = circleTypedRadiusMm();
  const r = typed !== null ? Math.max(circleMinRadiusMm(), typed) : drawState.radius;
  vcbBuffer = '';
  updateVcbPill();
  if (!(r >= circleMinRadiusMm() - 1e-9)) { showToast('Circle too small', true); return; }
  finalizeSketch({
    kind: 'circle',
    closed: true,
    sides: drawState.sides || null,
    planeOrigin: drawState.planeOrigin, uAxis: drawState.uAxis, vAxis: drawState.vAxis, normal: drawState.normal,
    targetPartId: drawState.targetPartId,
    u: drawState.u0, v: drawState.v0, radius: r,
  });
  if (typeof hudDims !== 'undefined' && hudDims) hudDims.hide();
}
// One step per wheel notch: a discrete notch (|delta| >= 40 px) is exactly one step;
// small trackpad deltas accumulate to 40 px per step.
function circleWheelNotches(e) {
  let dy = e.deltaY;
  if (!dy && e.shiftKey) dy = e.deltaX; // some platforms turn Shift+wheel into horizontal scroll
  if (e.deltaMode === 1) dy *= 33; else if (e.deltaMode === 2) dy *= 100;
  if (!dy) return 0;
  const now = performance.now();
  if (now - circleWheelLastT > 300) circleWheelAccum = 0;
  circleWheelLastT = now;
  if (Math.abs(dy) >= 40) { circleWheelAccum = 0; return dy < 0 ? 1 : -1; }
  if (circleWheelAccum !== 0 && Math.sign(circleWheelAccum) !== Math.sign(dy)) circleWheelAccum = 0;
  circleWheelAccum += dy;
  if (Math.abs(circleWheelAccum) < 40) return 0;
  const dir = circleWheelAccum < 0 ? 1 : -1;
  circleWheelAccum = 0;
  return dir;
}
window.addEventListener('wheel', (e) => {
  if (!circleSizingActive()) return;
  const overPill = !!(e.target && e.target.closest && e.target.closest('#circle-radius-pill, #circle-radius-pill-input'));
  if (!overPill) return; // wheel zooms unless the cursor is over the radius pill
  e.preventDefault();
  e.stopImmediatePropagation();
  const dir = circleWheelNotches(e);
  if (!dir) return;
  if (vcbBuffer) { vcbBuffer = ''; updateVcbPill(); if (Number.isFinite(drawState.wheelRadius)) drawState.radius = drawState.wheelRadius; }
  const step = circleWheelStepMm(e);
  // Snap onto the step grid so wheel sizes stay on clean fractions.
  let next = drawState.radius + dir * step;
  const snapped = Math.round(next / step) * step;
  if (Math.abs(snapped - next) < step * 0.02) next = snapped;
  if (dir < 0) next = Math.max(circleMinRadiusMm(), next);
  drawState.radius = Math.max(circleMinRadiusMm(), Math.round(next * 1e6) / 1e6);
  drawState.wheelRadius = drawState.radius;
  circleRenderSizing();
  circleShowReadout(null);
  statusHintEl.textContent = `Circle: ${circleRadiusLabel(drawState.radius)} — Wheel to size (Shift ultra-fine · Alt coarse) · type radius · Click/Enter confirms · Esc cancels`;
}, { passive: false, capture: true });

window.addEventListener('keydown', (e) => {
  if (!circleSizingActive()) return;
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    e.stopImmediatePropagation();
    circleConfirmSizing();
  }
}, true);

// ---- Pointer Move Handler for All Tools ----
renderer.domElement.addEventListener('pointermove', (e) => {
  if ((activeTool === 'select' || activeTool === 'move' || activeTool === 'rotate') && !moveState && !rotState) {
    const corner = pickSelectedBoxCorner(e);
    const changed = (!!corner !== !!hoveredBoxCorner) || (corner && hoveredBoxCorner && corner.distanceTo(hoveredBoxCorner) > 0.05);
    hoveredBoxCorner = corner;
    if (corner) {
      if (snapBadgeEl) {
        const rect = renderer.domElement.getBoundingClientRect();
        snapBadgeEl.innerHTML = '<span class="snap-dot-pip" style="background:#facc15"></span>Box Corner';
        snapBadgeEl.style.left = (e.clientX - rect.left) + 'px';
        snapBadgeEl.style.top = (e.clientY - rect.top) + 'px';
        snapBadgeEl.classList.remove('hidden');
      }
    }
    if (changed) refreshHighlights();
  } else if (hoveredBoxCorner) {
    hoveredBoxCorner = null;
    refreshHighlights();
  }
  if (window.ChipCADInteract && window.ChipCADInteract.handlePointerMove(e)) return;
  if (typeof handleV013PointerMove === 'function' && handleV013PointerMove(e)) return;
  const drawingLive = !!(drawState || lineState || (typeof rotRectState !== 'undefined' && rotRectState) || moveState || rotState || tapeState || offsetState);
  if ((e.buttons !== 0 && !drawingLive) || ppDrag) return;

  if (activeTool === 'eraser') {
    showSnapVisual(null);
    return;
  }

  if (circleSizingActive()) {
    const snap = findSnap(e, { planeOrigin: drawState.planeOrigin, planeNormal: drawState.normal });
    if (snap) {
      const rel = snap.pos.clone().sub(drawState.planeOrigin);
      const u1 = rel.dot(drawState.uAxis);
      const v1 = rel.dot(drawState.vAxis);
      const r = Math.hypot(u1 - drawState.u0, v1 - drawState.v0);
      if (r >= circleMinRadiusMm()) {
        drawState.radius = r;
        drawState.wheelRadius = r;
      }
      showSnapVisual(snap, e);
    }
    circleRenderSizing();
    circleShowReadout(e);
    return;
  }

  if ((activeTool === 'circle_2pt' || activeTool === 'circle_3pt') && drawState) {
    const snap = findSnap(e, { planeOrigin: drawState.planeOrigin, planeNormal: drawState.normal });
    if (!snap) { showSnapVisual(null); return; }
    const rel = snap.pos.clone().sub(drawState.planeOrigin);
    const u1 = rel.dot(drawState.uAxis);
    const v1 = rel.dot(drawState.vAxis);
    showSnapVisual(snap, e);
    if (activeTool === 'circle_2pt') {
      const cu = (drawState.u0 + u1) * 0.5, cv = (drawState.v0 + v1) * 0.5;
      const r = Math.hypot(u1 - drawState.u0, v1 - drawState.v0) * 0.5;
      renderSketchShape({ kind: 'circle', planeOrigin: drawState.planeOrigin, uAxis: drawState.uAxis, vAxis: drawState.vAxis, normal: drawState.normal, u: cu, v: cv, radius: r });
      setDragReadout(null);
    } else {
      const pts = drawState.pts || [];
      const preview = pts.concat([[u1, v1]]);
      if (preview.length >= 3) {
        const cc = circleFrom3Points(preview[0], preview[1], preview[2]);
        if (cc) renderSketchShape({ kind: 'circle', planeOrigin: drawState.planeOrigin, uAxis: drawState.uAxis, vAxis: drawState.vAxis, normal: drawState.normal, u: cc.u, v: cc.v, radius: cc.radius });
      }
    }
    return;
  }

  if ((isRectDrawTool() || activeTool === 'circle') && drawState) {
    const anchorPt = drawState.planeOrigin.clone().addScaledVector(drawState.uAxis, drawState.u0).addScaledVector(drawState.vAxis, drawState.v0);
    const snap = findSnap(e, { anchorPt, planeOrigin: drawState.planeOrigin, planeNormal: drawState.normal });
    if (!snap) { showSnapVisual(null); return; }
    const rel = snap.pos.clone().sub(drawState.planeOrigin);
    let u1 = rel.dot(drawState.uAxis);
    let v1 = rel.dot(drawState.vAxis);
    if (!e.altKey && !['endpoint', 'midpoint', 'face_center', 'origin', 'axis', 'from_point', 'intersection', 'edge', 'guide', 'guide_point', 'center', 'parallel', 'perp'].includes(snap.kind)) {
      const step = prefs.units === 'in' ? 3.175 : 1.0;
      u1 = Math.round(u1 / step) * step;
      v1 = Math.round(v1 / step) * step;
    }
    let sqInfo = null;
    if (drawState.kind === 'rect' && !e.altKey && inferenceEngine) {
      if ((drawState.rectKind || 'corner') === 'center') {
        const sq = squareCenterCorner(drawState.u0, drawState.v0, u1, v1);
        if (Math.abs(Math.abs(u1 - drawState.u0) - Math.abs(v1 - drawState.v0)) < Math.max(Math.abs(u1 - drawState.u0), Math.abs(v1 - drawState.v0)) * 0.08) {
          u1 = sq.u1; v1 = sq.v1; sqInfo = { isSquare: true };
        }
      } else {
        sqInfo = inferenceEngine.checkSquare(drawState.u0, drawState.v0, u1, v1, drawState.planeOrigin, drawState.uAxis, drawState.vAxis, drawState.normal);
        if (sqInfo.isSquare) { u1 = sqInfo.u1; v1 = sqInfo.v1; }
      }
    }
    showSnapVisual(snap, e, sqInfo && sqInfo.isSquare ? { diagLine: sqInfo.diagLine, badgeOverride: 'Square' } : null);
    drawState.u1 = u1; drawState.v1 = v1;
    applyHudLocksToLive();
    u1 = drawState.u1; v1 = drawState.v1;
    if (drawState.kind === 'rect') {
      const bounds = rectBoundsFromDraw(drawState);
      const size = rectSize(bounds);
      renderSketchShape({
        kind: 'rect',
        planeOrigin: drawState.planeOrigin, uAxis: drawState.uAxis, vAxis: drawState.vAxis, normal: drawState.normal,
        uMin: bounds.uMin, uMax: bounds.uMax, vMin: bounds.vMin, vMax: bounds.vMax,
      });
      setDragReadout(null);
      syncHudDimsFromLive();
    } else {
      const r = Math.hypot(u1 - drawState.u0, v1 - drawState.v0);
      renderSketchShape({
        kind: 'circle',
        planeOrigin: drawState.planeOrigin, uAxis: drawState.uAxis, vAxis: drawState.vAxis, normal: drawState.normal,
        u: drawState.u0, v: drawState.v0, radius: r,
      });
      setDragReadout(null);
      syncHudDimsFromLive();
    }
    return;
  }

  if (activeTool === 'move' && moveState) {
    updateMoveFromEvent(e);
    return;
  }

  if (activeTool === 'rotate') {
    if (!rotState) {
      const snap = findRotatePivotSnap(e);
      showSnapVisual(snap, e);
      if (snap) {
        const n = cc221RotateAxisLockVec() || (snap.faceHit?.face?.normal
          ? new THREE.Vector3(...snap.faceHit.face.normal).normalize()
          : new THREE.Vector3(0, 0, 1));
        const rad = Math.max(camera.position.distanceTo(snap.pos) * 0.08, 12);
        buildProtractorVisual(snap.pos, n, rad, null, 0);
      }
      return;
    }
    const pt = rayIntersectPlane(e, rotState.pivot, rotState.axis);
    if (!pt) return;
    const arm = pt.clone().sub(rotState.pivot);
    if (arm.length() < 1e-3) return;
    arm.normalize();
    const rad = Math.max(camera.position.distanceTo(rotState.pivot) * 0.09, 14);
    if (rotState.phase === 'arm') {
      buildProtractorVisual(rotState.pivot, rotState.axis, rad, arm, 0);
      setDragReadout(null);
    } else {
      const cross = new THREE.Vector3().crossVectors(rotState.refArm, arm);
      const sin = cross.dot(rotState.axis);
      const cos = rotState.refArm.dot(arm);
      let deg = (Math.atan2(sin, cos) * 180) / Math.PI;
      if (!e.altKey) deg = Math.round(deg / 5) * 5;
      rotState.angleDeg = deg;
      buildProtractorVisual(rotState.pivot, rotState.axis, rad, rotState.refArm, deg);
      applyLiveRotatePreview(rotState.partId, rotState.pivot, rotState.axis, deg);
      setDragReadout(null);
      const arcPt = rotState.pivot.clone().addScaledVector(rotState.refArm, rad);
      const rAt = projectToScreen(arcPt) || projectToScreen(rotState.pivot);
      const wrap = (document.getElementById('viewport-wrap') || document.body).getBoundingClientRect();
      const canvas = renderer.domElement.getBoundingClientRect();
      const rx = rAt ? canvas.left - wrap.left + rAt.x : 40;
      const ry = rAt ? canvas.top - wrap.top + rAt.y : 40;
      if (typeof hudDims !== 'undefined' && hudDims) hudDims.show('rotate', [{ id: 'angle', label: 'Angle', text: deg.toFixed(1) + '°', value: deg, x: rx, y: ry }], rx, ry);
    }
    return;
  }

  if (activeTool === 'tape' && tapeState) {
    clearGroup(toolPreviewGroup);
    if (tapeState.kind === 'guide') {
      const pt = rayIntersectPlane(e, tapeState.startPt, tapeState.planeNormal);
      if (!pt) return;
      let dist = pt.clone().sub(tapeState.startPt).dot(tapeState.perpDir);
      if (!e.altKey) {
        const step = prefs.units === 'in' ? 3.175 : 1.0;
        dist = Math.round(dist / step) * step;
      }
      tapeState.curDist = dist;
      const gOrigin = tapeState.startPt.clone().addScaledVector(tapeState.perpDir, dist);
      const p1 = gOrigin.clone().addScaledVector(tapeState.edgeDir, -2000);
      const p2 = gOrigin.clone().addScaledVector(tapeState.edgeDir, 2000);
      const ln = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([p1, p2]),
        new THREE.LineDashedMaterial({ color: 0xd946ef, dashSize: 6, gapSize: 4, depthTest: false })
      );
      ln.computeLineDistances();
      toolPreviewGroup.add(ln);
      const mcol = axisColorForDir(tapeState.perpDir);
      const mline = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([tapeState.startPt, gOrigin]),
        new THREE.LineBasicMaterial({ color: mcol, depthTest: false })
      );
      mline.renderOrder = 965;
      toolPreviewGroup.add(mline);
      showTapePreviewLabel(tapeState.startPt.clone().add(gOrigin).multiplyScalar(0.5), dist);
      setDragReadout(null);
    } else {
      const snap = findSnap(e);
      showSnapVisual(snap, e);
      if (!snap) return;
      const ac = e.altKey ? { pt: snap.pos.clone(), axis: null } : axisConstrainMeasure(tapeState.startPt, snap.pos);
      tapeState.curEnd = ac.pt.clone();
      const d = tapeState.startPt.distanceTo(ac.pt);
      const ln = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([tapeState.startPt, ac.pt]),
        new THREE.LineBasicMaterial({ color: ac.axis ? MOVE_AXIS_INFO[ac.axis].color : 0xd946ef, depthTest: false })
      );
      toolPreviewGroup.add(ln);
      setDragReadout(null);
      clearLiveDrawDims();
      const tDir = ac.pt.clone().sub(tapeState.startPt);
      const tOff = defaultPerpOffset(tDir.lengthSq() > 1e-8 ? tDir.normalize() : new THREE.Vector3(1, 0, 0), 14);
      if (d > 0.2) drawLiveDim(tapeState.startPt, ac.pt, tOff);
      const tAt = liveDimAnchor(tapeState.startPt, ac.pt, tOff);
      if (typeof hudDims !== 'undefined' && hudDims) hudDims.show('tape', [{ id: 'distance', label: 'Distance', text: fmtLen(d), value: d, x: tAt.x, y: tAt.y }], tAt.x, tAt.y);
      document.querySelectorAll('.constraint-glyph, .hv-badge, [data-constraint]').forEach((el) => { el.style.visibility = 'hidden'; });
    }
    return;
  }

  if (['rect', 'center_rect', 'circle', 'circle_2pt', 'circle_3pt', 'move', 'tape', 'dim', 'polygon', 'rot_rect'].includes(activeTool)) {
    const snap = findSnap(e, sketchPlaneSnapOpts(e));
    showSnapVisual(snap, e);
    if (activeTool === 'dim' && dimState) {
      clearGroup(toolPreviewGroup);
      if (dimState.phase === 'pull' && dimState.radial) {
        dimState.leaderEnd = radialLeaderFromCursor(e, dimState);
        dimState.offsetVec = dimState.leaderEnd.clone().sub(dimState.p2);
        showSnapVisual(null);
        setDragReadout('Pull leader out — ' + radialLabelText(dimState) + ' — click to place', e);
      } else if (dimState.phase === 'pull') {
        dimState.offsetVec = computeDimOffsetFromCursor(e, dimState.p1, dimState.p2);
        showSnapVisual(null);
        setDragReadout((dimOffsetSnapGuide ? 'Aligned · ' : '') + 'Pull out (' + describeOffset(dimState.offsetVec) + ') ' + fmtLenUnit(dimState.offsetVec.length()) + ' — click to place', e);
      } else if (dimState.phase === 'second' && snap) {
        const ac = e.altKey ? { pt: snap.pos.clone(), axis: null } : axisConstrainMeasure(dimState.p1, snap.pos);
        dimState.curEnd = ac.pt.clone();
        const ln = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([dimState.p1, ac.pt]),
          new THREE.LineBasicMaterial({ color: 0xe2e8f0, depthTest: false })
        );
        toolPreviewGroup.add(ln);
        ln.material.color.setHex(ac.axis ? MOVE_AXIS_INFO[ac.axis].color : 0xe2e8f0);
        setDragReadout('Dim: ' + fmtLenUnit(dimState.p1.distanceTo(ac.pt)) + (ac.axis ? ' · ' + MOVE_AXIS_INFO[ac.axis].label : ''), e);
      }
    }
    return;
  }

  // v0.1.5a: Sub-entity hover highlighting (Vertex > Edge > Face) + split-loop region hover
  if (activeTool === 'select') {
    if (window.ChipCADSketchSelect && window.ChipCADSketchSelect.handleHover(e)) {
      hoveredFace = null;
      hoveredSubEntity = null;
      showSnapVisual(null);
      statusFaceEl.textContent = 'Sketch';
      return;
    }
    const eng = ensureInferenceEngine();
    const sub = eng ? eng.pickSubEntity(e) : null;
    hoveredSubEntity = sub;
    if (sub && sub.kind === 'vertex') {
      hoveredFace = null;
      showSnapVisual({ pos: sub.pos, kind: 'endpoint', label: 'Endpoint', color: 0x22c55e, partId: sub.partId }, e);
      refreshHighlights();
      const part = appState?.parts.find(p => p.id === sub.partId);
      statusFaceEl.textContent = `${part?.name || ''} · Vertex`;
    } else if (sub && sub.kind === 'edge') {
      hoveredFace = null;
      showSnapVisual({ pos: sub.mid, kind: 'edge', label: sub.isSplitLoop ? 'Split Loop Edge' : 'On Edge', color: 0xef4444, partId: sub.partId, seg: sub.seg }, e);
      refreshHighlights();
      const part = appState?.parts.find(p => p.id === sub.partId);
      statusFaceEl.textContent = `${part?.name || ''} · Edge (${fmtLenUnit(sub.a.distanceTo(sub.b))})`;
    } else if (sub && sub.kind === 'face') {
      showSnapVisual(null);
      const splitHit = pickSplitRegionOnFace(sub);
      hoveredFace = {
        partId: sub.partId,
        faceIndex: sub.faceIndex,
        splitLoop: splitHit ? splitHit.loop : null,
        splitRegion: splitHit ? splitHit.region : null,
      };
      refreshHighlights();
      const part = appState?.parts.find(p => p.id === sub.partId);
      const kind = sub.face?.normal ? 'planar' : 'curved';
      const regTag = splitHit ? (splitHit.region === 'inner' ? ' · Inner Face' : ' · Outer Ring') : '';
      statusFaceEl.textContent = `${part?.name || ''} · Face #${sub.faceIndex} (${kind})${regTag}`;
    } else {
      const snap = findSnap(e);
      if (snap && snap.kind === 'origin') showSnapVisual(snap, e);
      else showSnapVisual(null);
      if (hoveredFace || hoveredSubEntity) {
        hoveredFace = null;
        hoveredSubEntity = null;
        refreshHighlights();
      }
      statusFaceEl.textContent = '';
    }
    return;
  }

  hoveredSubEntity = null;
  if (activeTool !== 'select' && activeTool !== 'paint' && activeTool !== 'push_pull') {
    const snap = findSnap(e, sketchPlaneSnapOpts(e));
    showSnapVisual(snap, e);
    return;
  }
  showSnapVisual(null);
  const hit = pickFaceAtEvent(e);
  if (hit) {
    const splitHit = activeTool === 'push_pull' ? pickSplitRegionOnFace(hit) : null;
    const nextHover = {
      partId: hit.partId,
      faceIndex: hit.faceIndex,
      splitLoop: splitHit ? splitHit.loop : null,
      splitRegion: splitHit ? splitHit.region : null,
    };
    if (!hoveredFace || hoveredFace.partId !== nextHover.partId || hoveredFace.faceIndex !== nextHover.faceIndex || hoveredFace.splitRegion !== nextHover.splitRegion) {
      hoveredFace = nextHover;
      refreshHighlights();
    }
    const part = appState?.parts.find(p => p.id === hit.partId);
    const kind = hit.face?.normal ? 'planar' : 'curved';
    const regTag = splitHit ? (splitHit.region === 'inner' ? ' · Inner Face' : ' · Outer Ring') : '';
    statusFaceEl.textContent = `${part?.name || ''} · Face #${hit.faceIndex} (${kind})${regTag}`;
  } else {
    if (hoveredFace) {
      hoveredFace = null;
      refreshHighlights();
    }
    statusFaceEl.textContent = '';
  }
});

renderer.domElement.addEventListener('pointerdown', (e) => {
  if (e.button === 0) {
    pointerDownXY = { x: e.clientX, y: e.clientY };
    if (typeof handleV013PointerDown === 'function') handleV013PointerDown(e);
  }
});

// CC-124: Shift / Ctrl / Cmd(Meta) + click all act as multi-select modifiers
function cc124IsMulti(e) {
  return !!(e && (e.shiftKey || e.ctrlKey || e.metaKey));
}
let cc124LeftCtrlDown = false; // a Ctrl/Cmd + LEFT press is in progress (macOS turns Ctrl+left into a contextmenu)
renderer.domElement.addEventListener('pointerdown', (e) => {
  if (e.button === 0) cc124LeftCtrlDown = !!(e.ctrlKey || e.metaKey);
  else if (e.button === 2) cc124LeftCtrlDown = false;
}, true);
let cc124TreeAnchor = null; // last plain-clicked Parts tree row (anchor for Shift+click range)
// CC-124: Parts tree multi-select. Ctrl/Cmd+click toggles one part; Shift+click selects the range from the anchor.
// Returns true when the click was handled as a multi-select.
function cc124TreeMultiClick(e, partId) {
  if (!cc124IsMulti(e)) return false;
  const cur = new Set(hierGroupSel);
  if (!cur.size && selectedPartId) cur.add(selectedPartId);
  if (e.shiftKey && !e.ctrlKey && !e.metaKey) {
    const order = hierVisibleOrder().map(p => p.id);
    const anchor = cc124TreeAnchor && order.includes(cc124TreeAnchor) ? cc124TreeAnchor : (selectedPartId && order.includes(selectedPartId) ? selectedPartId : partId);
    const ia = order.indexOf(anchor), ib = order.indexOf(partId);
    if (ia >= 0 && ib >= 0) for (let i = Math.min(ia, ib); i <= Math.max(ia, ib); i++) cur.add(order[i]);
    else cur.add(partId);
  } else {
    if (cur.has(partId)) cur.delete(partId); else cur.add(partId);
    cc124TreeAnchor = partId;
  }
  hierGroupSel = cur.size > 1 ? cur : new Set();
  if (cur.has(partId)) selectedPartId = partId;
  else if (!cur.has(selectedPartId)) selectedPartId = [...cur][0] || null;
  if (cur.size === 1) selectedPartId = [...cur][0];
  selectedFace = null; selectedFaces = []; selectedEdges = []; selectedVertex = null;
  renderPartsList();
  renderInspector();
  rebuildScene();
  return true;
}

function selectionModifierMode(e) {
  const shift = !!(e && e.shiftKey);
  const ctrl = !!(e && (e.ctrlKey || e.metaKey));
  if (shift && ctrl) return 'subtract';
  if (ctrl) return 'add';
  if (shift) return 'toggle';
  return 'replace';
}

function selectSubEntityAtEvent(e) {
  const dimHit = pickDimensionAtEvent(e);
  if (dimHit) {
    selectDimensions([dimHit.id], !!(e.shiftKey || e.ctrlKey || e.metaKey));
    closeFaceCaddy();
    hideHuds();
    refreshHighlights();
    return;
  }
  if (!(e.shiftKey || e.ctrlKey || e.metaKey)) clearDimSelection();
  const eng = ensureInferenceEngine();
  if (!(typeof cc124IsMulti === "function" ? cc124IsMulti(e) : (e.shiftKey || e.ctrlKey || e.metaKey)) && hierGroupSel && hierGroupSel.size) hierGroupSel = new Set(); // CC-125
  const sketchHit = pickSketchFaceAtEvent(e);
  const solidHit = pickFaceAtEvent(e);
  const sketchCloser = sketchHit && (!solidHit || camera.position.distanceTo(sketchHit.point) <= camera.position.distanceTo(solidHit.point) + 0.4);
  const curveEdgeHit = window.ChipCADSketchSelect && window.ChipCADSketchSelect.pickAtEvent
    ? window.ChipCADSketchSelect.pickAtEvent(e, { allowFace: false, preferVertex: true })
    : null;
  if (curveEdgeHit && (curveEdgeHit.kind === 'edge' || curveEdgeHit.kind === 'vertex') && window.ChipCADSketchSelect.handleSelectClick(e)) {
    closeFaceCaddy();
    hideHuds();
    refreshHighlights();
    return;
  }
  if (sketchCloser) {
    if (window.ChipCADSketchSelect && window.ChipCADSketchSelect.handleSelectClick(e)) {
      hideHuds();
      renderPartsList();
      renderInspector();
      refreshHighlights();
      return;
    }
    selectSketchFace(sketchHit.sketch);
    hideHuds();
    renderPartsList();
    renderInspector();
    if (statusHintEl) statusHintEl.textContent = 'Face selected. Use the tool menu, or right-click for Push/Pull and more.';
    return;
  }
  if (curveEdgeHit && window.ChipCADSketchSelect.handleSelectClick(e)) {
    closeFaceCaddy();
    hideHuds();
    refreshHighlights();
    return;
  }
  closeFaceCaddy();
  selectedSketch = null;
  if (window.ChipCADSketchSelect && window.ChipCADSketchSelect.handleSelectClick(e)) {
    hideHuds();
    refreshHighlights();
    return;
  }
  const sub = eng ? eng.pickSubEntity(e) : null;
  if (sub && sub.partId && !partPickable(sub.partId)) {
    return;
  }
  if (!sub) {
    if (!cc124IsMulti(e)) {
      selectedPartId = null;
      hierGroupSel = new Set();
      selectedFace = null;
      selectedFaces = [];
      selectedEdges = [];
      selectedVertex = null;
      smartFitState = null;
      if (window.ChipCADSketchSelect) window.ChipCADSketchSelect.clear();
    }
    hideHuds();
    renderPartsList();
    renderInspector();
    refreshHighlights();
    syncFitButtonTitle();
    return;
  }
  if (window.ChipCADSketchSelect) window.ChipCADSketchSelect.clear();

  const now = performance.now();
  const sameClick = lastSelectClick &&
    (now - lastSelectClick.time) < 480 &&
    Math.hypot(e.clientX - lastSelectClick.x, e.clientY - lastSelectClick.y) < 10 &&
    lastSelectClick.partId === sub.partId;
  const clickCount = sameClick ? Math.min(lastSelectClick.count + 1, 3) : 1;
  lastSelectClick = { time: now, x: e.clientX, y: e.clientY, count: clickCount, partId: sub.partId, faceIndex: sub.faceIndex ?? null, edgeKey: sub.edgeKey ?? null };

  selectedPartId = sub.partId;
  const refIds = referenceMemberIds(sub.partId);
  if (refIds && refIds.length && !(window.ChipCADReferenceEdit && window.ChipCADReferenceEdit.group)) {
    hierGroupSel = new Set(refIds);
    selectedPartId = refIds[0];
    if (clickCount === 2) {
      const part = appState?.parts?.find(p => p.id === sub.partId);
      window.ChipCADReferenceEdit = { group: part && part.reference_group };
      showToast('Editing Reference Part — use Done to return');
    }
  }
  hideHuds();

  if (sub.kind === 'vertex' && clickCount < 3) {
    // CC-66: corner selection
    selectedVertex = { partId: sub.partId, point: sub.pos.clone(), key: sub.key || null };
    selectedFace = null;
    selectedFaces = [];
    selectedEdges = [];
  } else if (clickCount === 3) {
    selectedVertex = null;
    const part = appState?.parts.find(p => p.id === sub.partId);
    selectedFaces = (part?.faces || []).map(f => ({ partId: sub.partId, faceIndex: f.index, face: f }));
    selectedFace = selectedFaces[0] || null;
    selectedEdges = eng ? eng.getPartEdges(sub.partId).map(s => ({ partId: s.partId, edgeKey: s.edgeKey, a: s.a.clone(), b: s.b.clone(), isSplitLoop: !!s.isSplitLoop, splitId: s.splitId || null })) : [];
    showToast(`Selected whole part: ${part?.name || sub.partId} (${selectedFaces.length} faces, ${selectedEdges.length} edges)`);
    } else if (sub.kind === 'edge') {
    selectedVertex = null;
    const edgeRec = { partId: sub.partId, edgeKey: sub.edgeKey, a: sub.a.clone(), b: sub.b.clone(), isSplitLoop: !!sub.isSplitLoop, splitId: sub.splitId || null };
    const edgeMode = selectionModifierMode(e);
    if (clickCount === 2) {
      selectedEdges = [edgeRec];
      const part = appState?.parts.find(p => p.id === sub.partId);
      selectedFaces = (part?.faces || []).filter(f => {
        const edges = eng ? eng.getFaceEdges(sub.partId, f.index) : [];
        return edges.some(ed => ed.edgeKey === sub.edgeKey);
      }).map(f => ({ partId: sub.partId, faceIndex: f.index, face: f }));
      selectedFace = selectedFaces[0] || null;
      showToast(`Selected edge + ${selectedFaces.length} connected face${selectedFaces.length === 1 ? '' : 's'}`);
    } else if (edgeMode !== 'replace') {
      selectedFace = null;
      selectedFaces = [];
      const idx = selectedEdges.findIndex(x => x.partId === edgeRec.partId && x.edgeKey === edgeRec.edgeKey);
      if (edgeMode === 'subtract') {
        if (idx >= 0) selectedEdges.splice(idx, 1);
      } else if (edgeMode === 'toggle') {
        if (idx >= 0) selectedEdges.splice(idx, 1);
        else selectedEdges.push(edgeRec);
      } else if (idx < 0) {
        selectedEdges.push(edgeRec);
      }
    } else {
      selectedFace = null;
      selectedFaces = [];
      selectedEdges = [edgeRec];
    }
  } else if (sub.kind === 'face') {
    selectedVertex = null;
    const splitHit = pickSplitRegionOnFace(sub);
    const faceRec = {
      partId: sub.partId,
      faceIndex: sub.faceIndex,
      face: sub.face,
      splitLoop: splitHit ? splitHit.loop : null,
      splitRegion: splitHit ? splitHit.region : null,
    };
    if (clickCount === 2) {
      selectedFace = faceRec;
      selectedFaces = [faceRec];
      const fEdges = eng ? eng.getFaceEdges(sub.partId, sub.faceIndex) : [];
      selectedEdges = fEdges.map(s => ({ partId: s.partId, edgeKey: s.edgeKey, a: s.a.clone(), b: s.b.clone() }));
      showToast(`Selected face + ${selectedEdges.length} bounding edges`);
    } else if (selectionModifierMode(e) !== 'replace') {
      const faceMode = selectionModifierMode(e);
      const idx = selectedFaces.findIndex(x => x.partId === faceRec.partId && x.faceIndex === faceRec.faceIndex && x.splitRegion === faceRec.splitRegion);
      if (faceMode === 'subtract') {
        if (idx >= 0) selectedFaces.splice(idx, 1);
      } else if (faceMode === 'toggle') {
        if (idx >= 0) selectedFaces.splice(idx, 1);
        else selectedFaces.push(faceRec);
      } else if (idx < 0) {
        selectedFaces.push(faceRec);
      }
      selectedFace = selectedFaces[selectedFaces.length - 1] || null;
    } else {
      selectedEdges = [];
      selectedFace = faceRec;
      selectedFaces = [faceRec];
    }
  }

  renderPartsList();
  renderInspector();
  refreshHighlights();
}

function openEdgeCaddy(clientX, clientY, edgeRec) {
  closeFaceCaddy();
  const menu = document.createElement('div');
  menu.className = 'ctx-menu cc71-menu face-caddy edge-caddy';
  menu.setAttribute('role', 'menu');
  const head = document.createElement('div');
  head.className = 'cc71-head';
  head.textContent = 'Edge';
  menu.appendChild(head);
  const actions = [
    { id: 'move', label: 'Move', tip: 'Try this: drag the edge, or type a distance.', run: () => setTool('move') },
    { id: 'divide', label: 'Divide', tip: 'Click the edge to split it.', run: () => setTool('line') },
    { id: 'offset', label: 'Offset', run: () => setTool('offset') },
    { id: 'fillet', label: 'Fillet/Chamfer', run: () => setTool('fillet') },
    { id: 'delete', label: 'Delete', danger: true, run: () => deleteCurrentSelection() },
  ];
  for (const a of actions) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = a.label;
    b.dataset.action = a.id;
    if (a.danger) b.classList.add('cc71-danger');
    b.onclick = (ev) => { ev.stopPropagation(); closeFaceCaddy(); a.run(); };
    menu.appendChild(b);
    if (selectionTipsOn() && a.tip) {
      const tip = document.createElement('div');
      tip.className = 'face-caddy-tip';
      tip.textContent = a.tip;
      menu.appendChild(tip);
    }
  }
  document.body.appendChild(menu);
  menu.style.left = Math.max(4, clientX) + 'px';
  menu.style.top = Math.max(4, clientY) + 'px';
  faceCaddyEl = menu;
  void edgeRec;
}

function openVertexCaddy(clientX, clientY, vertex) {
  closeFaceCaddy();
  const menu = document.createElement('div');
  menu.className = 'ctx-menu cc71-menu face-caddy vertex-caddy';
  const head = document.createElement('div');
  head.className = 'cc71-head';
  head.textContent = 'Corner';
  menu.appendChild(head);
  for (const a of [
    { id: 'move', label: 'Move', tip: 'Try this: drag the corner.', run: () => setTool('move') },
    { id: 'delete', label: 'Delete', danger: true, run: () => deleteCurrentSelection() },
  ]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = a.label;
    b.dataset.action = a.id;
    b.onclick = (ev) => { ev.stopPropagation(); closeFaceCaddy(); a.run(); };
    menu.appendChild(b);
    if (selectionTipsOn() && a.tip) {
      const tip = document.createElement('div');
      tip.className = 'face-caddy-tip';
      tip.textContent = a.tip;
      menu.appendChild(tip);
    }
  }
  document.body.appendChild(menu);
  menu.style.left = Math.max(4, clientX) + 'px';
  menu.style.top = Math.max(4, clientY) + 'px';
  faceCaddyEl = menu;
  void vertex;
}

let cc70AutoApplying = false;
// ==== Just Start Typing a Number (SketchUp / Fusion 360 style) across all 7 live-preview tools ====
function cc70GetActiveLiveNumberInput() {
  if (window.ChipCADShell?.isActive?.()) return document.getElementById('v-sh-t');
  if (cc66Live) {
    const hud = document.getElementById('cc66-live-hud');
    if (hud && !hud.classList.contains('hidden')) return document.getElementById('cc66-live-val');
  }
  const fcHud = document.getElementById('hud-fillet');
  if ((activeTool === 'fillet' || activeTool === 'chamfer') && fcHud && !fcHud.classList.contains('hidden')) {
    return document.getElementById('fc-val');
  }
  if (ppDrag || (hudPushPull && !hudPushPull.classList.contains('hidden'))) {
    return ppDistInput;
  }
  return null;
}

window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (dimEditRec && dimEditRec.editing) return;
  const isEditing = (el) => !!(el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable));
  if (isEditing(e.target) || isEditing(document.activeElement)) return;
  if (typeof hudDims !== 'undefined' && hudDims && hudDims.isActive()) return;
  if (!/^[0-9.\-]$/.test(e.key)) return;
  const inp = cc70GetActiveLiveNumberInput();
  if (!inp) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  inp.focus();
  inp.value = e.key;
  if (inp.setSelectionRange) {
    try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch {}
  }
  inp.dispatchEvent(new Event('input', { bubbles: true }));
}, true);

async function cc70HandleCanvasClickAway(e) {
  if (cc70AutoApplying) return true;

  // 1. Shell (v014.js live 3D shell preview)
  if (window.ChipCADShell?.isActive?.()) {
    const st = window.ChipCADShell.getState?.();
    cc70AutoApplying = true;
    try {
      if (st && Number.isFinite(st.thicknessMm) && st.thicknessMm > 0.05) {
        const ok = await window.ChipCADShell.commit();
        if (!ok) return true;
      } else {
        window.ChipCADShell.cancel();
      }
      if (activeTool !== 'select') setTool('select');
      selectSubEntityAtEvent(e);
      window.ChipCAD?.updateContextBar?.();
      return true;
    } finally {
      cc70AutoApplying = false;
    }
  }

  // 2. Offset / Hole / Draft live preview (cc66Live)
  if (cc66Live) {
    if (cc66Live.kind === 'hole') {
      const hit = pickFaceAtEvent(e);
      if (hit && hit.partId === cc66Live.partId && hit.faceIndex === cc66Live.faceIndex && hit.point) {
        cc66Live.center = hit.point.clone();
        cc66RenderLive();
        return true;
      }
    }
    cc70AutoApplying = true;
    try {
      let shouldCommit = false;
      if (cc66Live.kind === 'offset') {
        shouldCommit = Number.isFinite(cc66Live.distMm) && Math.abs(cc66Live.distMm) > 0.01 && !!cc66Live.previewPts;
      } else if (cc66Live.kind === 'hole') {
        shouldCommit = Number.isFinite(cc66Live.diaMm) && cc66Live.diaMm > 0.01;
      } else if (cc66Live.kind === 'draft') {
        shouldCommit = Number.isFinite(cc66Live.angle) && Math.abs(cc66Live.angle) > 0.01;
      }
      if (shouldCommit) {
        const ok = await cc66ApplyLive();
        if (!ok) return true;
      } else {
        cc66CancelLive();
      }
      if (activeTool !== 'select') setTool('select');
      selectSubEntityAtEvent(e);
      window.ChipCAD?.updateContextBar?.();
      return true;
    } finally {
      cc70AutoApplying = false;
    }
  }

  // 3. Fillet / Chamfer live preview
  // Ctrl+click / Shift+click / Cmd+click on an edge adds/removes edges; plain unmodified click away auto-applies!
  const fcHudEl = document.getElementById('hud-fillet');
  if ((activeTool === 'fillet' || activeTool === 'chamfer') && fcHudEl && !fcHudEl.classList.contains('hidden')) {
    const hasEdges = fcState.allEdges || fcState.edges.length > 0;
    const additive = !!(e.ctrlKey || e.shiftKey || e.metaKey);
    if (additive || !hasEdges) {
      const ed = pickPartEdgeAtEvent(e);
      if (ed) {
        // Ctrl/Shift/Cmd+click toggles edges in selection; or first-edge pick when no edges selected yet
        return false;
      }
    }
    // CC-115: plain click on an already-selected edge removes just that edge (chain stays otherwise)
    if (hasEdges && !fcState.allEdges) {
      const edSel = pickPartEdgeAtEvent(e);
      if (edSel && cc115FindSelectedIdx(edSel) >= 0) return false;
    }
    // CC-123: plain click on the interior of a face toggles that face's perimeter edges (no auto-apply)
    {
      const fh = cc123FaceAtInterior(e);
      if (fh && cc123FaceEdges(fh.partId, fh.faceIndex).length) return false;
    }
    cc70AutoApplying = true;
    try {
      const valMm = parseLenMm(document.getElementById('fc-val')?.value || '');
      if (hasEdges && Number.isFinite(valMm) && valMm > 0.01) {
        const ok = await applyFilletOrChamfer();
        if (!ok) return true;
      }
      setTool('select');
      selectSubEntityAtEvent(e);
      window.ChipCAD?.updateContextBar?.();
      return true;
    } finally {
      cc70AutoApplying = false;
    }
  }

  // 4. Push/Pull (active sticky wheel/Up To drag OR open Push/Pull HUD)
  if (ppDrag) {
    if (ppDrag.draggingArrow) return true;
    if (ppDrag.sticky) {
      if (Math.abs(ppDrag.deltaMm || 0) < 0.01 && !ppDrag.upTo) {
        // First click only starts Push/Pull. Distance comes from the next mouse move.
        return true;
      }
      const upToActive = !!ppDrag.upTo;
      if (upToActive) {
        const ref = ppDrag.upToRef || ppFindUpToRef(e, ppDrag);
        if (ref) {
          const d = ppUpToDistance(ppDrag, ref);
          if (Number.isFinite(d)) {
            ppDrag.deltaMm = Math.round(d * 1e6) / 1e6;
            ppDrag.upTo = 'Up to ' + ref.kind;
            ppDrag.upToRef = ref;
          }
          cc70AutoApplying = true;
          try {
            await ppCommitDrag(ppDrag);
          } finally {
            cc70AutoApplying = false;
          }
          return true;
        }
      }
      cc70AutoApplying = true;
      try {
        const drag = ppDrag;
        const commitMm = pushPullCommitReady(drag.frozenCommitMm) ? drag.frozenCommitMm : drag.deltaMm;
        if (pushPullCommitReady(commitMm)) drag.deltaMm = commitMm;
        const hasVal = Math.abs(drag.deltaMm || 0) >= 0.01 || (drag.isSketch && ppThroughInput.checked);
        if (hasVal) {
          const ok = await ppCommitDrag(drag);
          if (!ok) return true;
        } else {
          return true;
        }
        closeAllFaceActionMenus();
        ppSuppressNextClick = true;
        setTimeout(() => { ppSuppressNextClick = false; }, 220);
        window.ChipCAD?.updateContextBar?.();
        return true;
      } finally {
        cc70AutoApplying = false;
      }
    }
    return true;
  }

  if (activeTool === 'push_pull' && hudPushPull && !hudPushPull.classList.contains('hidden')) {
    cc70AutoApplying = true;
    try {
      const distMm = parseLenMm(ppDistInput.value);
      const hasVal = (Number.isFinite(distMm) && Math.abs(distMm) >= 0.01) || (activeSketch && ppThroughInput.checked);
      if (hasVal) {
        const ok = await applyPushPull();
        if (!ok) return true;
      } else {
        return true;
      }
      closeAllFaceActionMenus();
      ppSuppressNextClick = true;
      setTimeout(() => { ppSuppressNextClick = false; }, 220);
      window.ChipCAD?.updateContextBar?.();
      return true;
    } finally {
      cc70AutoApplying = false;
    }
  }

  return false;
}

renderer.domElement.addEventListener('pointerup', async (e) => {
  if (hudDims.contains(e.target)) return;
  if (e.button !== 0 || !pointerDownXY) return;
  const distPx = Math.hypot(e.clientX - pointerDownXY.x, e.clientY - pointerDownXY.y);
  pointerDownXY = null;
  if (ppSuppressNextClick) { ppSuppressNextClick = false; return; }
  if (distPx >= 5) return;

  if (window.ChipCADInteract && window.ChipCADInteract.handlePointerUp(e)) return;

  if ((activeTool === 'select' || activeTool === 'move') && !moveState) {
    const corner = pickSelectedBoxCorner(e);
    if (corner && selectedPartId) {
      if (activeTool !== 'move') setTool('move');
      moveState = { partId: selectedPartId, basePt: corner.clone(), curDelta: new THREE.Vector3(), axisLock: null, copy: !!(e.ctrlKey || moveCopyArmed) }; moveCopyArmed = false;
      if (statusHintEl) statusHintEl.textContent = 'Move: Click destination, type distance + Enter, Arrow keys lock X/Y/Z, Ctrl = Copy.';
      showToast('Point-to-Point Move from Box Corner');
      return;
    }
  }

  if (await cc70HandleCanvasClickAway(e)) return;
  if (ppDrag) {
    if (ppDrag.sticky && Math.abs(ppDrag.deltaMm) >= 0.05) {
      const drag = ppDrag;
      await ppCommitDrag(drag);
    }
    return;
  }

  if (typeof handleV013PointerUp === 'function' && await handleV013PointerUp(e)) return;

  if (activeTool === 'paint') {
    const hit = pickFaceAtEvent(e);
    if (!hit) return;
    selectedPartId = hit.partId;
    if (paintState.tab === 'colors') {
      const col = paintState.resetColor ? null : paintState.color;
      await apiCall(`/api/parts/${hit.partId}`, { method: 'PATCH', body: { color: col } });
      showToast(col ? `Painted ${col}` : 'Reset part color to default');
    } else {
      const mat = paintState.clearMat ? null : paintState.material;
      if (mat && prefs.displayMode !== 'materials') {
        prefs.displayMode = 'materials';
        savePrefs();
        syncPrefsUi();
      }
      await apiCall(`/api/parts/${hit.partId}`, { method: 'PATCH', body: { material: mat } });
      const def = MATERIAL_DEFS.find(m => m.id === mat);
      showToast(def ? `Applied ${def.name}` : 'Cleared material');
    }
    return;
  }

  if (activeTool === 'circle_2pt' || activeTool === 'circle_3pt') {
    const snap = findSnap(e, drawState ? { planeOrigin: drawState.planeOrigin, planeNormal: drawState.normal } : sketchPlaneSnapOpts(e));
    if (!snap) return;
    if (!drawState) {
      clearActiveSketch(); hideHuds();
      const fh = snap.faceHit;
      const basis = sketchDrawPlane
        ? { u: sketchDrawPlane.uAxis.clone(), v: sketchDrawPlane.vAxis.clone(), n: sketchDrawPlane.normal.clone() }
        : autoStartPlaneBasis(snap, e).basis;
      const planeOrigin = sketchDrawPlane ? sketchDrawPlane.planeOrigin.clone() : snap.pos.clone();
      const rel = snap.pos.clone().sub(planeOrigin);
      const u0 = sketchDrawPlane ? rel.dot(basis.u) : 0;
      const v0 = sketchDrawPlane ? rel.dot(basis.v) : 0;
      drawState = {
        kind: activeTool, planeOrigin, uAxis: basis.u, vAxis: basis.v, normal: basis.n,
        targetPartId: sketchDrawPlane ? (sketchDrawPlane.targetPartId || null) : (fh?.partId || null),
        u0, v0, u1: u0, v1: v0, pts: [[u0, v0]],
      };
      statusHintEl.textContent = activeTool === 'circle_2pt' ? 'Click the other end of the diameter.' : 'Click the second point on the circle.';
      return;
    }
    const rel = snap.pos.clone().sub(drawState.planeOrigin);
    const uv = [rel.dot(drawState.uAxis), rel.dot(drawState.vAxis)];
    if (activeTool === 'circle_2pt') {
      const cu = (drawState.u0 + uv[0]) * 0.5, cv = (drawState.v0 + uv[1]) * 0.5;
      const r = Math.hypot(uv[0] - drawState.u0, uv[1] - drawState.v0) * 0.5;
      if (r < 0.2) { showToast('Circle too small', true); return; }
      finalizeSketch({
        kind: 'circle', planeOrigin: drawState.planeOrigin, uAxis: drawState.uAxis, vAxis: drawState.vAxis, normal: drawState.normal,
        targetPartId: drawState.targetPartId, u: cu, v: cv, radius: r,
      });
      return;
    }
    drawState.pts.push(uv);
    if (drawState.pts.length < 3) {
      statusHintEl.textContent = 'Click the third point on the circle.';
      return;
    }
    const cc = circleFrom3Points(drawState.pts[0], drawState.pts[1], drawState.pts[2]);
    if (!cc || cc.radius < 0.2) { showToast('Those points do not make a circle', true); drawState.pts.pop(); return; }
    finalizeSketch({
      kind: 'circle', planeOrigin: drawState.planeOrigin, uAxis: drawState.uAxis, vAxis: drawState.vAxis, normal: drawState.normal,
      targetPartId: drawState.targetPartId, u: cc.u, v: cc.v, radius: cc.radius,
    });
    return;
  }

  if (sketchPlaneFacePending && (isRectDrawTool() || activeTool === 'circle' || activeTool === 'line')) {
    const hit = pickFaceAtEvent(e);
    if (!lockSketchPlaneFromFace(hit)) showToast('Click a face to set the sketch plane', true);
    return;
  }

  if (isRectDrawTool() || activeTool === 'circle') {
    if (!drawState) {
      // CC-223: no auto Push/Pull. Clicking inside an existing sketch face with the
      // Rectangle tool starts a new rectangle on that face (SketchUp behavior).
      clearActiveSketch();
      hideHuds();
      let snap = findSnap(e, sketchPlaneSnapOpts(e));
      if (!snap) return;
      // CC-224: in Auto, a midpoint/endpoint of a hidden edge (e.g. the bottom edge seen
      // through the top face in iso) must not pull the new shape off the face under the cursor.
      if (!sketchDrawPlane && sketchPlaneMode === 'auto' && snap.pos) {
        const hoverFace = pickFaceAtEvent(e);
        if (hoverFace && hoverFace.face && hoverFace.face.normal && hoverFace.point) {
          const fn = new THREE.Vector3(...hoverFace.face.normal).normalize();
          const offPlane = Math.abs(snap.pos.clone().sub(hoverFace.point).dot(fn));
          if (offPlane > 0.6) snap = { ...snap, pos: hoverFace.point.clone(), kind: 'on_face', label: 'On Face', faceHit: hoverFace };
        }
      }
      const autoPick = sketchDrawPlane ? null : autoStartPlaneBasis(snap, e);
      const fh = autoPick ? autoPick.fh : snap.faceHit;
      const basis = sketchDrawPlane
        ? { u: sketchDrawPlane.uAxis.clone(), v: sketchDrawPlane.vAxis.clone(), n: sketchDrawPlane.normal.clone() }
        : autoPick.basis;
      const planeOrigin = sketchDrawPlane ? sketchDrawPlane.planeOrigin.clone() : snap.pos.clone();
      const rel = snap.pos.clone().sub(planeOrigin);
      const uStart = sketchDrawPlane ? rel.dot(basis.u) : 0;
      const vStart = sketchDrawPlane ? rel.dot(basis.v) : 0;
      const kindNow = isRectDrawTool() ? currentRectKind(e) : 'corner';
      drawState = {
        kind: isRectDrawTool() ? 'rect' : activeTool,
        rectKind: kindNow,
        planeOrigin,
        uAxis: basis.u,
        vAxis: basis.v,
        normal: basis.n,
        targetPartId: sketchDrawPlane ? (sketchDrawPlane.targetPartId || null) : (fh?.partId || null),
        u0: uStart, v0: vStart, u1: uStart, v1: vStart,
      };
      syncHudDimsFromLive();
      statusHintEl.textContent = isRectDrawTool()
        ? (kindNow === 'center'
          ? 'Click a corner (or type W, H + Enter). Size is centered on the first click.'
          : 'Click opposite corner (or type W, H + Enter, e.g. 40, 20).')
        : 'Click edge for radius (or type radius + Enter, e.g. 15, or diameter 30d).';
      if (activeTool === 'circle') {
        // CC-76: start at a clean default radius (0.25" / 5 mm); wheel sizes it.
        drawState.radius = circleMinRadiusMm();
        drawState.wheelRadius = drawState.radius;
        drawState.sides = 24;
        circleWheelAccum = 0;
        circleReadoutXY = null;
        vcbBuffer = '';
        updateVcbPill();
        circleRenderSizing();
        circleShowReadout({ clientX: e.clientX, clientY: e.clientY });
        syncHudDimsFromLive();
        statusHintEl.textContent = 'Circle: Roll the mouse wheel to size (Shift = ultra-fine, Alt = coarse), or type a radius. Click or Enter confirms. Esc cancels.';
      }
    } else {
      if (hudDims.isActive() && (hudDims.fields().some((f) => f.locked || (f.text && f.text !== fmtLen(f.value))))) {
        await commitHudDims();
        return;
      }
      applyHudLocksToLive();
      if (drawState.kind === 'rect') {
        const bounds = rectBoundsFromDraw(drawState);
        const size = rectSize(bounds);
        if (size.w < 0.2 || size.h < 0.2) { showToast('Rectangle too small', true); return; }
        finishRectangleFace({
          kind: 'rect',
          planeOrigin: drawState.planeOrigin, uAxis: drawState.uAxis, vAxis: drawState.vAxis, normal: drawState.normal,
          targetPartId: drawState.targetPartId,
          centered: (drawState.rectKind || 'corner') === 'center',
          uMin: bounds.uMin, uMax: bounds.uMax, vMin: bounds.vMin, vMax: bounds.vMax,
        });
      } else {
        circleConfirmSizing();
      }
    }
    return;
  }

  if (activeTool === 'move') {
    if (!moveState) {
      const sketchSel = selectedSketchList();
      if (sketchSel.length || (window.ChipCADSketchSelect && window.ChipCADSketchSelect.hasSelection())) {
        const snap = findSnap(e);
        if (!snap) { showToast('Click a base point to move the selected sketch'); return; }
        const stretch = !!(window.ChipCADSketchSelect && window.ChipCADSketchSelect.selectionStretches && window.ChipCADSketchSelect.selectionStretches());
        moveState = {
          sketchMove: true,
          stretch,
          stretchSnap: stretch && window.ChipCADSketchSelect.snapshotSelectionSketches ? window.ChipCADSketchSelect.snapshotSelectionSketches() : null,
          sketchIds: sketchSel.map(s => s.id),
          basePt: snap.pos.clone(),
          curDelta: new THREE.Vector3(),
          axisLock: null,
          copy: !!(e.ctrlKey || moveCopyArmed),
        }; moveCopyArmed = false;
        statusHintEl.textContent = stretch
          ? 'Move: Stretch the selected edge or point. Click destination, or type a distance + Enter. Arrow keys lock an axis.'
          : 'Move: Click destination, type distance + Enter, Ctrl = Copy, then x5 for a row.';
        return;
      }
      const corner = pickSelectedBoxCorner(e);
      const snap = corner ? { pos: corner, partId: selectedPartId, kind: 'bbox_corner', label: 'Box Corner' } : findSnap(e);
      const picked = pickFaceAtEvent(e);
      const hoverSketch = pickDrawnSketchAtEvent(e) || pickSketchFaceAtEvent(e, 8)?.sketch || null;
      const pid = selectedPartId
        || (hierGroupSel && hierGroupSel.size ? [...hierGroupSel][0] : null)
        || (snap?.partId || picked?.partId || hoverSketch?.targetPartId || null);
      if (hoverSketch && !pid) {
        if (window.ChipCADSketchSelect) window.ChipCADSketchSelect.applyBox([hoverSketch.id], false);
        selectedSketch = hoverSketch;
        const base = snap ? snap.pos.clone() : (hoverSketch.planeOrigin ? asVec3(hoverSketch.planeOrigin) : null);
        if (!base) { showToast('Move failed: click the hovered sketch.', true); return; }
        moveState = {
          sketchMove: true,
          stretch: false,
          stretchSnap: null,
          sketchIds: [hoverSketch.id],
          basePt: base,
          curDelta: new THREE.Vector3(),
          axisLock: null,
          copy: !!(e.ctrlKey || moveCopyArmed),
        }; moveCopyArmed = false;
        statusHintEl.textContent = 'Move: Click destination, type distance + Enter, Ctrl = Copy.';
        return;
      }
      if (!pid || !snap) {
        showToast(selectedPartId ? 'Move failed: click the selected Part to start.' : 'Move failed: hover an edge, face, or part, then click.', true);
        return;
      }
      if (!(hierGroupSel && hierGroupSel.has(pid)) && !hierSelectedAsmKey) selectedPartId = pid;
      renderPartsList(); renderInspector();
      moveState = { partId: pid, basePt: snap.pos.clone(), curDelta: new THREE.Vector3(), axisLock: null, copy: !!(e.ctrlKey || moveCopyArmed) };
      moveCopyArmed = false;
      statusHintEl.textContent = 'Move: Click destination, type distance + Enter, Arrow keys lock X/Y/Z, Ctrl = Copy.';
    } else {
      await commitMove(moveState.curDelta.clone());
    }
    return;
  }

  if (activeTool === 'rotate') {
    if (!rotState) {
      const snap = findRotatePivotSnap(e);
      const sketchHit = pickDrawnSketchAtEvent(e) || pickSketchFaceAtEvent(e, 8)?.sketch || null;
      const selectedSketches = (window.ChipCADSketchSelect && window.ChipCADSketchSelect.getSelection)
        ? window.ChipCADSketchSelect.getSelection().map((s) => drawnSketches.find((sk) => sk && sk.id === s.id)).filter(Boolean)
        : [];
      const sketchTargets = selectedSketches.length ? selectedSketches : (sketchHit ? [sketchHit] : []);
      const pid = snap?.partId || pickFaceAtEvent(e)?.partId || selectedPartId;
      if ((!pid && !sketchTargets.length) || !snap) { showToast('Click a pivot point on a part or sketch'); return; }
      const refIds = pid ? referenceMemberIds(pid) : null;
      if (refIds && refIds.length && !(window.ChipCADReferenceEdit && window.ChipCADReferenceEdit.group)) {
        hierGroupSel = new Set(refIds);
        selectedPartId = refIds[0];
      }
      const axis = (!sketchTargets.length && cc221RotateAxisLockVec()) ? cc221RotateAxisLockVec() : sketchTargets.length
        ? asVec3(sketchTargets[0].normal || [0, 0, 1]).normalize()
        : (snap.faceHit?.face?.normal
          ? new THREE.Vector3(...snap.faceHit.face.normal).normalize()
          : new THREE.Vector3(0, 0, 1));
      if (pid && !sketchTargets.length) {
        if (!(hierGroupSel && hierGroupSel.has(pid)) && !hierSelectedAsmKey) selectedPartId = pid;
        renderPartsList(); renderInspector();
      }
      rotState = {
        phase: 'arm',
        partId: sketchTargets.length ? null : pid,
        sketchSnaps: sketchTargets.length ? sketchTargets.map(snapshotSketchForRotate) : null,
        pivot: snap.pos.clone(),
        axis,
        baseAxis: axis.clone(),
        refArm: null,
        angleDeg: 0,
      };
      statusHintEl.textContent = 'Rotate: Click to set reference arm direction.';
    } else if (rotState.phase === 'arm') {
      const pt = rayIntersectPlane(e, rotState.pivot, rotState.axis);
      if (!pt) return;
      const arm = pt.clone().sub(rotState.pivot);
      if (arm.length() < 0.5) return;
      rotState.refArm = arm.normalize();
      rotState.phase = 'angle';
      statusHintEl.textContent = 'Rotate: Click to finish or type exact degrees + Enter (e.g. 90).';
    } else {
      await commitRotate(rotState.angleDeg);
    }
    return;
  }

  if (activeTool === 'tape') {
    if (!tapeState) {
      const snap = findSnap(e);
      if (!snap) return;
      if (snap.kind === 'edge' && snap.seg) {
        const edgeDir = snap.seg.b.clone().sub(snap.seg.a).normalize();
        const planeNormal = snap.faceHit?.face?.normal
          ? new THREE.Vector3(...snap.faceHit.face.normal).normalize()
          : (Math.abs(edgeDir.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0));
        const perpDir = new THREE.Vector3().crossVectors(planeNormal, edgeDir).normalize();
        tapeState = { kind: 'guide', startPt: snap.pos.clone(), edgeDir, perpDir, planeNormal, curDist: 0 };
        statusHintEl.textContent = 'Tape Guide: Drag perpendicular to edge, click or type distance + Enter.';
      } else {
        tapeState = { kind: 'measure', startPt: snap.pos.clone() };
        statusHintEl.textContent = 'Tape Measure: Click second point to measure distance.';
      }
    } else {
      if (tapeState.kind === 'guide') {
        const gOrigin = tapeState.startPt.clone().addScaledVector(tapeState.perpDir, tapeState.curDist);
        const g = { id: `g_${nextLocalId++}`, origin: gOrigin, dir: tapeState.edgeDir.clone(), refPt: tapeState.startPt.clone(), offset: tapeState.curDist, perpDir: tapeState.perpDir.clone() };
        constructionGuides.push(g);
        lastPlacedGuide = { guide: g, sign: tapeState.curDist < 0 ? -1 : 1 };
        renderGuides3D();
        showToast(`Placed guide at ${fmtLenUnit(Math.abs(tapeState.curDist))} — type a distance + Enter to adjust`);
        commitClientScene('tape', `Tape guide ${fmtLenUnit(Math.abs(tapeState.curDist))}`);
      } else {
        const snap = findSnap(e);
        if (snap) {
          const endPt = (!e.altKey && tapeState.curEnd) ? tapeState.curEnd : snap.pos;
          showToast(`Distance: ${fmtLenUnit(tapeState.startPt.distanceTo(endPt))}`);
        }
      }
      tapeState = null;
      clearGroup(toolPreviewGroup);
      setDragReadout(null);
    }
    return;
  }

  if (activeTool === 'dim') {
    if (dimState && dimState.phase === 'pull') {
      if (dimState.radial) {
        const d = {
          id: 'dim_' + (nextLocalId++),
          partId: dimState.partId,
          radial: true,
          radialMode: dimState.radialMode || 'dia',
          normal: dimState.normal.clone(),
          p1: dimState.p1.clone(),
          p2: dimState.p2.clone(),
          leaderEnd: (dimState.leaderEnd || dimState.p2).clone(),
          offsetVec: new THREE.Vector3(),
        };
        anchorDimToPart(d);
        if (d.leaderEnd) d.leaderN = bboxNorm(d.leaderEnd, appState.parts.find(p => p.id === d.partId) || { bbox_min: [0,0,0], bbox_max: [0,0,0] });
        placedDims.push(d);
        dimState = null;
        clearGroup(toolPreviewGroup);
        setDragReadout(null);
        updateDimensionOverlays();
        saveSceneMetaToServer();
        showToast('Placed ' + (d.radialMode === 'rad' ? 'radius' : 'diameter') + ' dimension (' + radialLabelText(d) + ') — click label to edit, right-click label to switch Ø / R');
        return;
      }
      const off = computeDimOffsetFromCursor(e, dimState.p1, dimState.p2);
      const d = {
        id: 'dim_' + (nextLocalId++),
        partId: dimState.partId,
        sketchId: dimState.sketchId || null,
        p1: dimState.p1.clone(),
        p2: dimState.p2.clone(),
        offsetVec: off,
        mode: 'driving',
      };
      anchorDimToPart(d);
      if (!d.partId && !d.sketchId) d.mode = 'reference';
      placedDims.push(d);
      dimState = null;
      clearGroup(toolPreviewGroup);
      setDragReadout(null);
      updateDimensionOverlays();
      saveSceneMetaToServer();
      commitClientScene('dim', 'Dimension');
      showToast('Placed dimension (' + fmtLenUnit(d.p1.distanceTo(d.p2)) + ') — click label to edit, drag it to move');
      return;
    }
    const snap = findSnap(e);
    if (!snap) return;
    if (!dimState && (snap.kind === 'edge' || snap.kind === 'midpoint') && snap.seg) {
      const circ = detectCircleFromSeg(snap.seg);
      if (circ) { beginRadialPullOut(circ, snap.kind === 'edge' ? snap.pos : snap.seg.mid); return; }
      beginDimPullOut(snap.seg.a, snap.seg.b, snap.seg.partId);
      dimState.sketchId = snap.seg.sketchId || null;
      return;
    }
    if (!dimState) {
      const eng = ensureInferenceEngine();
      const cache = eng && eng.getCache ? eng.getCache() : null;
      let best = null, bestD = 10;
      if (cache) {
        const rect = renderer.domElement.getBoundingClientRect();
        const mx = e.clientX - rect.left, my = e.clientY - rect.top;
        for (const seg of cache.segments || []) {
          const sa = projectToScreen(seg.a), sb = projectToScreen(seg.b);
          if (!sa || !sb) continue;
          const dx = sb.x - sa.x, dy = sb.y - sa.y;
          const l2 = dx * dx + dy * dy;
          let t = l2 > 1e-4 ? ((mx - sa.x) * dx + (my - sa.y) * dy) / l2 : 0;
          t = Math.max(0, Math.min(1, t));
          const dist = Math.hypot(mx - (sa.x + dx * t), my - (sa.y + dy * t));
          const nearEnd = Math.hypot(mx - sa.x, my - sa.y) < 12 || Math.hypot(mx - sb.x, my - sb.y) < 12;
          if (!nearEnd && dist < bestD) { bestD = dist; best = seg; }
        }
      }
      if (best) {
        beginDimPullOut(best.a, best.b, best.partId);
        dimState.sketchId = best.sketchId || null;
        return;
      }
    }
    if (!dimState) {
      dimState = { phase: 'second', p1: snap.pos.clone(), partId: snap.partId || selectedPartId };
      statusHintEl.textContent = 'Dimension: Click second endpoint.';
    } else {
      const p1 = dimState.p1;
      const p2 = (!e.altKey ? (dimState.curEnd ? dimState.curEnd.clone() : axisConstrainMeasure(p1, snap.pos).pt) : snap.pos.clone());
      const pid = dimState.partId || snap.partId || selectedPartId;
      clearGroup(toolPreviewGroup);
      setDragReadout(null);
      if (p1.distanceTo(p2) < 0.2) { dimState = null; return; }
      beginDimPullOut(p1, p2, pid);
    }
    return;
  }

  if (activeTool === 'select') {
    selectSubEntityAtEvent(e);
    return;
  }

  if (activeTool === 'push_pull') {
    const solidHit = pickFaceAtEvent(e);
    if (solidHit && !referenceEditAllows(solidHit.partId)) {
      showToast('Reference Part — right-click or double-click to edit');
      return;
    }
    const sketchHit = pickSketchFaceAtEvent(e, 8);
    const sketchCloser = sketchHit && (!solidHit || camera.position.distanceTo(sketchHit.point) <= camera.position.distanceTo(solidHit.point) + 0.4);
    if (sketchCloser) {
      startPushPullOnSketch(sketchHit.sketch);
      return;
    }
  }

  const hit = pickFaceAtEvent(e);
  if (!hit) {
    selectedFace = null;
    selectedFaces = [];
    selectedEdges = [];
    clearActiveSketch();
    hideHuds();
    refreshHighlights();
    return;
  }

  clearActiveSketch();
  selectedPartId = hit.partId;
  const refIds = referenceMemberIds(hit.partId);
  if (refIds && refIds.length) {
    hierGroupSel = new Set(refIds);
    selectedPartId = refIds[0];
  }
  renderPartsList();
  renderInspector();

  if (!hit.face) {
    selectedFace = null;
    selectedFaces = [];
    hideHuds();
    refreshHighlights();
    return;
  }
  if (!hit.face.normal) {
    const part = appState?.parts.find(p => p.id === hit.partId);
    if (activeTool === 'push_pull' && part && part.base && part.base.kind === 'cylinder' && (!part.steps || part.steps.every(st => st.kind === 'push_pull'))) {
      const ox = part.base.origin[0], oy = part.base.origin[1];
      let rx = hit.point.x - ox, ry = hit.point.y - oy;
      const rLen = Math.hypot(rx, ry);
      if (rLen > 1e-4) { rx /= rLen; ry /= rLen; } else { rx = 1; ry = 0; }
      const radialNormal = [rx, ry, 0];
      selectedFace = {
        partId: hit.partId,
        faceIndex: hit.faceIndex,
        face: { ...hit.face, normal: radialNormal },
        hitPoint: [hit.point.x, hit.point.y, hit.point.z],
        isRadialCylinder: true,
        cylOrigin: [ox, oy, part.base.origin[2]],
        // CC-114: current radius from the picked point (Push/Pull steps may have changed the diameter).
        cylRadius: rLen > 1e-4 ? rLen : (part.base.diameter || 20) * 0.5,
      };
      selectedFaces = [selectedFace];
      selectedEdges = [];
      refreshHighlights();
      openPushPullHud(selectedFace);
      const tgt = getActivePpTarget();
      if (tgt) ppStartWheelMode(tgt, e);
      return;
    }
    showToast('Curved face: click a flat top/bottom face to Push/Pull height, or edit dimensions in Properties.');
    statusHintEl.textContent = 'Curved face — click a flat top/bottom face for Push/Pull, or edit Radius/Diameter in Properties.';
    selectedFace = null;
    selectedFaces = [];
    hideHuds();
    refreshHighlights();
    return;
  }

  if (activeTool === 'push_pull') {
    const splitHit = pickSplitRegionOnFace(hit);
    if (splitHit) {
      const loop = splitHit.loop;
      const sk = splitHit.region === 'inner'
        ? {
            id: 'pp_inner_' + loop.id,
            kind: 'polygon',
            closed: true,
            planeOrigin: loop.planeOrigin.clone(),
            uAxis: loop.uAxis.clone(),
            vAxis: loop.vAxis.clone(),
            normal: loop.normal.clone(),
            targetPartId: loop.partId,
            points: loop.innerPoints.map(p => [p[0], p[1]]),
          }
        : {
            id: 'pp_outer_' + loop.id,
            kind: 'split_ring',
            closed: true,
            planeOrigin: loop.planeOrigin.clone(),
            uAxis: loop.uAxis.clone(),
            vAxis: loop.vAxis.clone(),
            normal: loop.normal.clone(),
            targetPartId: loop.partId,
            outerPoints: loop.outerPoints.map(p => [p[0], p[1]]),
            innerPoints: loop.innerPoints.map(p => [p[0], p[1]]),
          };
      selectedFace = { partId: hit.partId, faceIndex: hit.faceIndex, face: hit.face, splitLoop: loop, splitRegion: splitHit.region };
      selectedFaces = [selectedFace];
      activeSketch = sk;
      refreshHighlights();
      openPushPullHudForSketch(sk);
      const splitTgt = getActivePpTarget();
      if (splitTgt) ppStartWheelMode(splitTgt, e);
      return;
    }
  }

  selectedFace = { partId: hit.partId, faceIndex: hit.faceIndex, face: hit.face, hitPoint: [hit.point.x, hit.point.y, hit.point.z] };
  selectedFaces = [selectedFace];
  selectedEdges = [];
  refreshHighlights();
  if (activeTool === 'push_pull') {
    openPushPullHud(selectedFace);
    const tgt = getActivePpTarget();
    if (tgt) ppStartWheelMode(tgt, e);
    syncHudDimsFromLive();
  }
});

function normalLabel(n) {
  if (!n) return 'curved';
  const [x, y, z] = n;
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  if (ax > 0.98) return x > 0 ? '+X' : '-X';
  if (ay > 0.98) return y > 0 ? '+Y' : '-Y';
  if (az > 0.98) return z > 0 ? '+Z' : '-Z';
  return `[${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)}]`;
}

// ---- Floating HUDs ----
function closeAllFaceActionMenus() {
  closeFaceCaddy();
  if (typeof closePartContextMenu === 'function') closePartContextMenu();
  document.querySelectorAll('.ctx-menu, .cc-ctx-menu, .cc71-menu, .face-caddy, .edge-caddy, .vertex-caddy, .selection-helper, [role="menu"].ctx-menu').forEach((el) => {
    if (el.id === 'file-dropdown' || el.closest('#file-dropdown, .dropdown-menu, .sidebar, .inspector')) return;
    el.remove();
  });
}

function hidePushPullReadout() {
  ppDragBadge.style.display = 'none';
  hidePpDistPill();
  if (typeof hudDims !== 'undefined' && hudDims && hudDims.kind && hudDims.kind() === 'extrude') hudDims.hide();
  clearLiveDrawDims();
  closeAllFaceActionMenus();
}

function hideHuds() {
  hudPushPull.classList.add('hidden');
  if (activeTool !== 'paint') hudPaint.classList.add('hidden');
  document.getElementById('hud-arc')?.classList.add('hidden');
  document.getElementById('hud-fillet')?.classList.toggle('hidden', activeTool !== 'fillet' && activeTool !== 'chamfer');
  document.getElementById('hud-followme')?.classList.toggle('hidden', activeTool !== 'follow_me');
  document.getElementById('hud-section')?.classList.toggle('hidden', activeTool !== 'section');
  if (activeTool !== 'push_pull') hidePpDistPill();
}

function syncPpModeUi() {
  document.querySelectorAll('[data-ppmode]').forEach(b => b.classList.toggle('active', b.dataset.ppmode === ppMode));
}

function ppSyncNormalTag() {
  if (!ppNormalTag) return;
  let base = '';
  if (activeSketch && activeSketch.normal) base = normalLabel([activeSketch.normal.x, activeSketch.normal.y, activeSketch.normal.z]);
  else if (selectedFace) base = selectedFace.isRadialCylinder ? 'Radius' : normalLabel(selectedFace.face.normal);
  else return;
  ppNormalTag.textContent = ppBidirectional ? base + ' · ±' : base;
}

function ppSetMode(mode) {
  ppMode = mode;
  syncPpModeUi();
  if (activeSketch && ppThroughRow) {
    if (activeSketch.targetPartId || ppMode === 'cut') ppThroughRow.classList.remove('hidden');
    else ppThroughRow.classList.add('hidden');
  }
  if (ppDrag) {
    ppDrag.ctrlNew = !ppDrag.isRadialCylinder && ppMode === 'new';
    if (ppMode !== 'cut') {
      ppDrag.throughAll = false;
      if (ppThroughInput) ppThroughInput.checked = false;
    }
    if (Math.abs(ppDrag.deltaMm) >= 0.05) ppApplyDeltaToPreview(ppDrag, null, null);
  }
}

function openPushPullHud(sel) {
  ppBidirectional = false;
  ppHudTitle.textContent = sel.isRadialCylinder ? 'Push / Pull Radius' : 'Push / Pull Face';
  ppNormalTag.textContent = sel.isRadialCylinder ? 'Radius' : normalLabel(sel.face.normal);
  ppDistInput.value = fmtLen(0);
  ppThroughRow.classList.add('hidden');
  ppThroughInput.checked = false;
  syncPpModeUi();
  hudPushPull.classList.remove('hidden');
  setTimeout(() => { try { ppDistInput.focus(); ppDistInput.select(); } catch (_) {} }, 0);
}

function openPushPullHudForSketch(sk) {
  ppBidirectional = false;
  ppHudTitle.textContent = sk.kind === 'rect' ? 'Push / Pull Rect' : sk.kind === 'circle' ? 'Push / Pull Circle' : 'Push / Pull Profile';
  ppNormalTag.textContent = normalLabel([sk.normal.x, sk.normal.y, sk.normal.z]);
  ppDistInput.value = fmtLen(0);
  ppThroughRow.classList.add('hidden');
  if (sk.targetPartId || ppMode === 'cut') ppThroughRow.classList.remove('hidden');
  ppThroughInput.checked = false;
  syncPpModeUi();
  hudPushPull.classList.remove('hidden');
}

document.querySelectorAll('[data-ppmode]').forEach(btn => {
  btn.onclick = () => { ppSetMode(btn.dataset.ppmode); };
});

ppDistInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); applyPushPull(); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); ppCancelDrag(true); setTool('select'); }
});

ppDistInput.addEventListener('input', () => {
  if (!ppDrag) {
    const tgt = getActivePpTarget();
    if (!tgt) return;
    ppStartWheelMode(tgt, null);
  }
  const d = parseLenMm(ppDistInput.value);
  if (Number.isFinite(d)) {
    ppDrag.deltaMm = d;
    ppDrag.wheelDeltaMm = d;
    if (Math.abs(d) >= 0.05) ppDrag.lastNonZeroDeltaMm = d;
    ppDrag.upTo = null;
    ppDrag.upToRef = null;
    ppClearUpToVisual();
    if (!ppDrag.isSketch) {
      if (ppDrag.ctrlNew && !ppDrag.isRadialCylinder) {
        clearPpBrepPreview();
        buildDragPreview(ppDrag.partId, ppDrag.faceIndex, ppDrag.normal, d);
      } else {
        schedulePpBrepPreview(ppDrag, d);
      }
    }
    else if (ppDrag.isSketch) buildSketchExtrudePreview(ppDrag.sketch, d, ppDrag.ctrlNew);
    updatePushPullGizmo();
  }
});

let ppApplyBusy = false;
async function applyPushPull(explicitMm) {
  // CC-113: two Enter handlers are bound to the distance box; ignore the duplicate call so Enter applies exactly once.
  if (ppApplyBusy) return false;
  ppApplyBusy = true;
  try { return await applyPushPullInner(explicitMm); } finally { ppApplyBusy = false; }
}
async function applyPushPullInner(explicitMm) {
  const hasExplicit = Number.isFinite(explicitMm) && Math.abs(explicitMm) >= 0.01;
  const distMm = hasExplicit ? explicitMm : parseLenMm(ppDistInput.value);
  const activeDrag = ppDrag;
  if (String(ppDistInput.value || '').trim() && !Number.isFinite(distMm)) {
    showExprHint(ppDistInput, 'Invalid expression');
    return false;
  }
  clearExprHint(ppDistInput);
  const sketchFaces = selectedSketchList().filter(sk => sk.closed);
  if (activeSketch || sketchFaces.length) {
    if (!ppThroughInput.checked && (!Number.isFinite(distMm) || Math.abs(distMm) < 1e-4)) {
      ppCancelDrag(true);
      showToast('Push/Pull cancelled. The face is unchanged.');
      return false;
    }
    if (ppDrag) { ppDrag = null; controls.enabled = true; clearPpPreview(); ppClearUpToVisual(); }
    const targets = sketchFaces.length ? sketchFaces : [activeSketch];
    let okAll = true;
    for (const sk of targets) {
      const ok = await commitSketchExtrude(sk, Number.isFinite(distMm) ? distMm : -10, sketchExtrudeMakesNewPart(), ppThroughInput.checked);
      if (!ok) okAll = false;
    }
    return okAll;
  }
  if (!selectedFace && ppDrag && ppDrag.partId && ppDrag.face) {
    selectedFace = { partId: ppDrag.partId, faceIndex: ppDrag.faceIndex, face: ppDrag.face, hitPoint: ppDrag.hitPoint };
    selectedFaces = [selectedFace];
  }
  if (!selectedFace) return false;
  const hudMm = hasExplicit ? explicitMm : (hudDims.kind?.() === 'extrude' ? hudParseLen(hudDims.typedText('distance') || '') : NaN);
  const commitMm = hasExplicit ? explicitMm : resolvePushPullCommitMm({
    deltaMm: ppDrag ? ppDrag.deltaMm : distMm,
    lastNonZeroDeltaMm: ppDrag ? ppDrag.lastNonZeroDeltaMm : null,
    typedMm: distMm,
    hudMm,
    shownMm: distMm,
  });
  if (!pushPullCommitReady(commitMm)) {
    ppCancelDrag(true);
    showToast('Push/Pull cancelled. The face is unchanged.');
    return false;
  }
  const faceSel = selectedFace;
  if (ppDrag) {
    const st = ppDrag.stretch, norm = ppDrag.normal;
    ppDrag = null;
    controls.enabled = true;
    applyLiveMeshStretch(st, norm, 0);
    clearPpPreview();
    ppClearUpToVisual();
  }
  if (ppMode === 'new' && !faceSel.isRadialCylinder) {
    const sk = extractFaceRectSketch(faceSel.partId, faceSel.faceIndex, faceSel.face);
    if (sk) {
      await commitSketchExtrude(sk, commitMm, true, false);
      selectedFace = null;
      return;
    }
  }
  const resolvedLink = (activeDrag && activeDrag.upToRef) ? upToResolveTargetFace(activeDrag, activeDrag.upToRef) : null;
  const bi = !!ppBidirectional && !faceSel.isRadialCylinder;
  const opp = bi && faceSel.face && faceSel.face.normal ? ppFindOppositeFace(faceSel.partId, faceSel.face.normal) : null;
  const ok = await ppApplyFaceDistance({
    partId: faceSel.partId,
    facePoint: pushPullFacePoint(faceSel.partId, faceSel.face, faceSel.hitPoint),
    normal: faceSel.face.normal || faceNormalFromMesh(faceSel.partId, faceSel.faceIndex),
  }, commitMm);
  if (ok) {
    let biApplied = false;
    if (bi && opp && opp.face && opp.face.normal) {
      biApplied = await ppApplyFaceDistance({
        partId: faceSel.partId,
        facePoint: opp.face.centroid,
        normal: opp.face.normal,
      }, commitMm);
    }
    ppBidirectional = false;
    selectedFace = null;
    hideHuds();
    showToast(biApplied ? `Push / Pull symmetric (±${fmtLenUnit(Math.abs(commitMm))})` : `Push / Pull ${commitMm > 0 ? '+' : ''}${fmtLenUnit(commitMm)}`);
    if (faceSel.face && faceSel.face.normal && !faceSel.isRadialCylinder) {
      if (resolvedLink) {
        recordUpToLink(faceSel.partId, faceSel.face.normal, resolvedLink.targetPartId, resolvedLink.targetNormal);
      } else {
        unlinkUpToFollower(faceSel.partId, faceSel.face.normal);
      }
      await propagateUpToLinks(faceSel.partId, faceSel.face.normal);
    }
    lastPushPullDistance = commitMm;
    statusHintEl.textContent = 'Push / Pull ' + (commitMm >= 0 ? '+' : '') + fmtLen(commitMm) + ' ' + prefs.units + '. Click a face to Push / Pull again.';
    if (prefs.autoDims && faceSel.face) {
      maybeAutoDimensionPushPull(faceSel, commitMm);
      keepAutoDimsOnLatestPart(commitMm);
      commitClientScene('dim', 'Push/Pull dimension');
    }
    return true;
  }
  return false;
}

// ---- Rebuild 3D Scene from State ----

// ---- Isolate Fade (View panel): surrounding parts Hidden / Skeleton / Ghost while isolated ----
// isoState.context = ids of parts hidden by the active Isolate. They stay visible:false in the
// project (so labels/measurements bound to them stay hidden) but are rendered as skeleton/ghost
// when the fade slider is above 0%.
const isoState = { preVisible: null, preHierHidden: null, preCam: null, name: '', active: false, keep: new Set(), context: new Set(), fade: 12 };
try {
  const f = Number(localStorage.getItem('chipcad.isolateFade'));
  if (Number.isFinite(f) && localStorage.getItem('chipcad.isolateFade') !== null) isoState.fade = Math.max(0, Math.min(100, f));
} catch (_) {}
const isoNoRaycast = function () {};
// The server omits mesh data for hidden parts, so remember each part's last mesh for skeleton/ghost rendering.
const isoMeshCache = new Map();

function isoIsContext(partId) {
  return isoState.active && isoState.context.has(partId);
}

function isoApplyFadeToEntry(entry) {
  const fade = isoState.fade;
  const mesh = entry.mesh, edges = entry.edges;
  if (!mesh.userData.cvIsoOrigRaycast) mesh.userData.cvIsoOrigRaycast = mesh.raycast;
  isoRememberSolid(entry); // CC-153: remember solid look so in-place Unisolate can restore it
  if (fade <= 0) {
    mesh.visible = false;
    if (edges) edges.visible = false;
    mesh.raycast = isoNoRaycast;
    return;
  }
  mesh.visible = true;
  mesh.raycast = isoNoRaycast; // clicks pass through to the isolated part
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  for (const m of mats) {
    if (!m) continue;
    m.transparent = true;
    m.depthWrite = false;
    if (fade <= 15) m.opacity = 0.02;
    else if (fade >= 100) { m.opacity = 1; m.transparent = false; m.depthWrite = true; mesh.raycast = mesh.userData.cvIsoOrigRaycast; }
    else m.opacity = 0.08 + (fade - 16) / (99 - 16) * (0.85 - 0.08);
    m.needsUpdate = true;
  }
  mesh.renderOrder = 2;
  if (edges) {
    edges.visible = fade >= 100 ? prefs.showEdges : true;
    edges.raycast = isoNoRaycast;
    if (edges.material) {
      edges.material.transparent = true;
      edges.material.opacity = fade <= 15 ? 0.38 : 0.92;
      edges.material.color.setHex(0x0d1117);
      edges.material.depthWrite = false;
    }
  }
}

// ---- CC-153: instant in-browser visibility (Isolate / Unisolate / Show All / eye toggles) ----
// Isolate used to download /api/project/save, POST the whole project to /api/project/load (server
// rebuilds every part) and then rebuildScene() recreated every Three.js mesh. Visibility is only a
// display flag, so flip it on the existing meshes in place instead.
function isoRememberSolid(entry) {
  const mesh = entry && entry.mesh;
  if (!mesh || mesh.userData.cvIsoSolidSaved) return;
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  mesh.userData.cvIsoSolidSaved = {
    mats: mats.map(m => m ? { transparent: m.transparent, opacity: m.opacity, depthWrite: m.depthWrite } : null),
    renderOrder: mesh.renderOrder,
    edges: entry.edges && entry.edges.material ? { transparent: entry.edges.material.transparent, opacity: entry.edges.material.opacity, depthWrite: entry.edges.material.depthWrite } : null,
    edgesRaycast: entry.edges ? entry.edges.raycast : null,
  };
}
// Turn a (possibly ghosted/hidden) entry back into a normal solid part, exactly as rebuildScene would make it.
function isoRestoreSolidEntry(entry, shown) {
  const mesh = entry.mesh, edges = entry.edges;
  const saved = mesh.userData.cvIsoSolidSaved;
  if (mesh.userData.cvIsoContext || saved) {
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    mats.forEach((m, i) => {
      if (!m) return;
      const o = saved && saved.mats[i];
      if (o) { m.transparent = o.transparent; m.opacity = o.opacity; m.depthWrite = o.depthWrite; }
      else { m.transparent = false; m.opacity = 1; m.depthWrite = true; }
      m.needsUpdate = true;
    });
    if (saved) mesh.renderOrder = saved.renderOrder;
    if (mesh.userData.cvIsoOrigRaycast) mesh.raycast = mesh.userData.cvIsoOrigRaycast;
    if (edges) {
      if (saved && saved.edges && edges.material) {
        edges.material.transparent = saved.edges.transparent;
        edges.material.opacity = saved.edges.opacity;
        edges.material.depthWrite = saved.edges.depthWrite;
      }
      if (saved && saved.edgesRaycast) edges.raycast = saved.edgesRaycast;
    }
  }
  delete mesh.userData.cvIsoContext;
  delete mesh.userData.cvIsoSolidSaved;
  mesh.visible = !!shown;
  if (edges) edges.visible = !!shown && prefs.showEdges;
}
// Build one part's mesh on demand (part was hidden on the server when the scene was last built).
function cc153CreatePartMesh(part) {
  const rbMesh = window.ChipCADHistory ? window.ChipCADHistory.previewMeshFor(part.id) : null;
  const m = rbMesh || part.mesh || isoMeshCache.get(part.id);
  if (!m || !m.positions || !m.positions.length) return null;
  const geom = new THREE.BufferGeometry();
  const posArr = new Float32Array(m.positions);
  for (let i = 0; i < posArr.length; i++) {
    if (!Number.isFinite(posArr[i])) posArr[i] = 0;
  }
  const normArr = new Float32Array(m.normals || []);
  geom.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  if (normArr.length === posArr.length) geom.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
  else geom.computeVertexNormals();
  const uvArr = computeBoxProjectUVs(posArr, geom.getAttribute('normal').array);
  geom.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
  geom.setIndex(m.indices);
  const wgGeom = cc141ApplyWoodUVs(geom, part, m.tri_faces);
  const mesh = makePartMeshWithGroups(wgGeom, part, m);
  mesh.userData.partId = part.id;
  partsGroup.add(mesh);
  let edgesObj = makeFeatureEdgeLines(part, m);
  if (edgesObj) partsGroup.add(edgesObj);
  const entry = { mesh, edges: edgesObj, triFaces: m.tri_faces, positions: m.positions, indices: m.indices };
  partMeshes.set(part.id, entry);
  return entry;
}
// Apply the current visibility (appState.parts[].visible + group eyes + active Isolate) to the
// existing Three.js meshes in place. Returns false if a part that must be drawn has no mesh data
// on the client (then the caller falls back to the server path).
let cc153SnapTimer = 0;
function cc153ScheduleSnapCacheRefresh() {
  if (cc153SnapTimer) return;
  const run = () => { cc153SnapTimer = 0; try { rebuildSnapCache(); } catch (_) {} };
  cc153SnapTimer = -1;
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(run, 0));
  else setTimeout(run, 0);
}
function applyVisibilityInstant() {
  if (!appState || !Array.isArray(appState.parts)) return false;
  if (isoState.active) {
    const ids = new Set(appState.parts.map(p => p.id));
    const stillIsolated = [...isoState.context].some(id => ids.has(id) && !appState.parts.find(p => p.id === id).visible);
    if (!stillIsolated || ![...isoState.keep].some(id => ids.has(id))) isoEnd();
  }
  for (const part of appState.parts) {
    if (part.mesh && part.mesh.positions && part.mesh.positions.length) isoMeshCache.set(part.id, part.mesh);
  }
  const plan = [];
  for (const part of appState.parts) {
    const isoCtx = isoIsContext(part.id);
    const want = partShown(part) || isoCtx;
    let entry = partMeshes.get(part.id) || null;
    if (!entry && want) {
      entry = cc153CreatePartMesh(part);
      if (!entry) return false;
    }
    if (entry) plan.push([entry, isoCtx, partShown(part)]);
  }
  for (const [entry, isoCtx, shown] of plan) {
    if (isoCtx) {
      entry.mesh.userData.cvIsoContext = true;
      isoApplyFadeToEntry(entry);
    } else {
      isoRestoreSolidEntry(entry, shown);
    }
  }
  // The inference snap cache rebuild costs ~100 ms on a cabinet; it is not visual, so refresh it
  // right after the browser paints the visibility change instead of blocking the click.
  cc153ScheduleSnapCacheRefresh();
  refreshHighlights();
  if (typeof refreshV013SceneOverlays === 'function') refreshV013SceneOverlays();
  return true;
}
// Persisted visibility (eye toggles, Show All): sync to the server in the background without
// reloading the project or re-applying server state (which would rebuild every mesh).
let cc153VisSync = Promise.resolve();
function cc153SyncVisibilityBg(want) {
  const entries = Object.entries(want);
  if (!entries.length) return;
  cc153VisSync = cc153VisSync.then(async () => {
    for (const [id, v] of entries) {
      try {
        await fetch('/api/parts/' + encodeURIComponent(id), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visible: !!v }) });
      } catch (_) {}
    }
  }).catch(() => {});
}
function cc153ServerVisible() {
  // What the server currently stores (isolate is client-only, so use the pre-isolate snapshot).
  const out = {};
  for (const p of (appState?.parts || [])) out[p.id] = (isoState.active && isoState.preVisible && isoState.preVisible[p.id] !== undefined) ? !!isoState.preVisible[p.id] : !!p.visible;
  return out;
}

function isoApplyFadeAll() {
  if (!isoState.active) return;
  for (const [id, entry] of partMeshes.entries()) if (isoState.context.has(id)) isoApplyFadeToEntry(entry);
}

function isoBounds(ids) {
  const box = new THREE.Box3();
  const pt = new THREE.Vector3();
  for (const id of ids) {
    const p = appState?.parts.find(q => q.id === id);
    if (p && Array.isArray(p.bbox_min) && Array.isArray(p.bbox_max)) {
      box.expandByPoint(new THREE.Vector3().fromArray(p.bbox_min));
      box.expandByPoint(new THREE.Vector3().fromArray(p.bbox_max));
      continue;
    }
    const entry = partMeshes.get(id);
    if (entry) { entry.mesh.updateWorldMatrix(true, false); box.expandByObject(entry.mesh); }
  }
  if (box.isEmpty()) return null;
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  return { box, center, size, radius: Math.max(size.length() * 0.5, 25) };
}

// Zoom Extents scoped to the isolated part(s), keeping the current view direction.
function isoZoomExtents(iso = false) {
  const b = isoBounds([...isoState.keep]);
  if (!b) { fitView(); return; }
  let dir = iso ? new THREE.Vector3(0.72, -0.78, 0.62) : camera.position.clone().sub(controls.target);
  if (dir.lengthSq() < 1e-4) dir.set(0.72, -0.78, 0.62);
  dir.normalize();
  const dist = fitDistanceForDirection(b.box, b.center, dir);
  animateCameraTo(b.center.clone().addScaledVector(dir, dist), b.center, new THREE.Vector3(0, 0, 1));
}

function isoEnd() {
  if (!isoState.active) return;
  isoState.active = false;
  isoState.keep = new Set();
  isoState.context = new Set();
  window.ChipCADViews?.onIsolateChanged?.();
}

function isoSelectAndShowSteps(ids) {
  const first = ids.find(id => appState?.parts.some(p => p.id === id));
  if (first == null) return;
  selectedPartId = first;
  selectedFace = null;
  if (window.ChipCADHistory) {
    const rb = window.ChipCADHistory.getRollback?.();
    if (rb && rb.partId !== first) window.ChipCADHistory.clearRollback(false);
  }
}

function rebuildScene() {
  // CC-72: part meshes are about to be recreated; drop any live Fillet/Chamfer preview that hid them
  if (typeof clearFcBrepPreview === 'function') { clearFcBrepPreview(); fcBrep.failedKey = null; }
  while (partsGroup.children.length) {
    const ch = partsGroup.children.pop();
    ch.traverse?.(obj => {
      obj.geometry?.dispose();
      obj.material?.dispose();
    });
  }
  partMeshes.clear();

  if (!appState) return;
  if (isoState.active) {
    // Leaving isolate by other means (parts re-shown, deleted, project switched) ends the fade.
    const ids = new Set(appState.parts.map(p => p.id));
    const stillIsolated = [...isoState.context].some(id => ids.has(id) && !appState.parts.find(p => p.id === id).visible);
    if (!stillIsolated || ![...isoState.keep].some(id => ids.has(id))) isoEnd();
  }
  for (const part of appState.parts) {
    if (part.mesh && part.mesh.positions && part.mesh.positions.length) isoMeshCache.set(part.id, part.mesh);
  }
  for (const part of appState.parts) {
    const isoCtx = isoIsContext(part.id);
    const partMeshData = part.mesh || (isoCtx ? isoMeshCache.get(part.id) : null);
    if ((!partShown(part) && !isoCtx) || !partMeshData) continue;
    const rbMesh = window.ChipCADHistory ? window.ChipCADHistory.previewMeshFor(part.id) : null;
    let m = rbMesh || partMeshData;
    if (!rbMesh && window.ChipCADLayers && window.ChipCADLayers.filterMeshForPart) {
      m = window.ChipCADLayers.filterMeshForPart(part.id, m) || m;
    }
    if (!m || !m.indices || m.indices.length < 3) continue;
    const geom = new THREE.BufferGeometry();
    const posArr = new Float32Array(m.positions);
    for (let i = 0; i < posArr.length; i++) {
      if (!Number.isFinite(posArr[i])) posArr[i] = 0;
    }
    const normArr = new Float32Array(m.normals);
    geom.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    if (normArr.length === posArr.length) {
      geom.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
    } else {
      geom.computeVertexNormals();
    }
    const uvArr = computeBoxProjectUVs(posArr, geom.getAttribute('normal').array);
    geom.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
    geom.setIndex(m.indices);
    const wgGeom = cc141ApplyWoodUVs(geom, part, m.tri_faces);

    const mesh = makePartMeshWithGroups(wgGeom, part, m);
    safeComputeBoundingSphere(mesh.geometry);
    mesh.userData.partId = part.id;
    partsGroup.add(mesh);

    let edgesObj = null;
    if (!window.__chipcadDeferEdges) {
      edgesObj = makeFeatureEdgeLines(part, m);
      if (edgesObj) partsGroup.add(edgesObj);
    }

    partMeshes.set(part.id, {
      mesh,
      edges: edgesObj,
      triFaces: m.tri_faces,
      positions: m.positions,
      indices: m.indices,
    });
    if (isoCtx) {
      mesh.userData.cvIsoContext = true;
      isoApplyFadeToEntry(partMeshes.get(part.id));
    }
  }

  if (window.__chipcadDeferEdges) scheduleDeferredSceneWork();
  else rebuildSnapCache();
  refreshHighlights();
  if (typeof refreshV013SceneOverlays === 'function') refreshV013SceneOverlays();
  if (!hasFittedOnce && appState.parts.length > 0) {
    hasFittedOnce = true;
    snapView('home');
  }
}

function scheduleDeferredSceneWork() {
  const parts = (appState && appState.parts) || [];
  let i = 0;
  const step = () => {
    const slice = parts.slice(i, i + 4);
    i += 4;
    for (const part of slice) {
      const entry = partMeshes.get(part.id);
      if (!entry || entry.edges || !part.mesh) continue;
      const edgesObj = makeFeatureEdgeLines(part, part.mesh);
      if (edgesObj) {
        partsGroup.add(edgesObj);
        entry.edges = edgesObj;
      }
    }
    if (i < parts.length) requestAnimationFrame(step);
    else {
      window.__chipcadDeferEdges = false;
      try { rebuildSnapCache(); } catch (_) {}
    }
  };
  requestAnimationFrame(step);
}

// ---- Sidebar UI (with Inline Rename!) ----
function startInlinePartRename(part, nameSpan) {
  const inp = document.createElement('input');
  inp.className = 'part-rename-input';
  inp.type = 'text';
  inp.value = part.name;
  nameSpan.replaceWith(inp);
  inp.focus();
  inp.select();

  let done = false;
  const finish = async (commit) => {
    if (done) return;
    done = true;
    const v = inp.value.trim();
    if (commit && v && v !== part.name) {
      await apiCall(`/api/parts/${part.id}`, { method: 'PATCH', body: { name: v } });
    } else {
      renderPartsList();
    }
  };
  inp.onclick = (e) => e.stopPropagation();
  inp.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  };
  inp.onblur = () => finish(true);
}

// ---- Linked replicas (SketchUp-style components) ----
function replicaCount(part) {
  if (!part?.replica_group || !appState) return 0;
  if (typeof part.replica_count === 'number' && part.replica_count > 0) return part.replica_count;
  return appState.parts.filter(p => p.replica_group === part.replica_group).length;
}
hierInitHeaderButton();
cc112InitHeaderButtons();

function isLinkedReplica(part) { return replicaCount(part) >= 2; }
async function makePartUnique(partId) {
  const ok = await apiCall(`/api/parts/${partId}/make_unique`, { method: 'POST', body: {} });
  if (ok) showToast('Made unique — edits no longer sync to the other replicas');
}
async function deletePartById(partId) {
  if (selectedPartId === partId) selectedPartId = null;
  if (selectedFace?.partId === partId) { selectedFace = null; hideHuds(); }
  placedDims = placedDims.filter(d => d.partId !== partId);
  renderPlacedDims3D();
  await apiCall(`/api/parts/${partId}`, { method: 'DELETE' });
}

// ==== CC-71: Compact geometry-aware right-click context menu ====
let ctxMenuEl = null;
function closePartContextMenu() {
  if (ctxMenuEl) { ctxMenuEl.remove(); ctxMenuEl = null; }
}

function cc71PartName(partId) {
  const p = appState?.parts.find(x => x.id === partId);
  return p ? p.name : 'Part';
}

function cc71RenamePart(partId) {
  const part = appState?.parts.find(p => p.id === partId);
  if (!part) return;
  selectedPartId = part.id;
  renderPartsList();
  const row = partsListEl.querySelector('.part-row[data-part-id="' + part.id + '"] .part-name');
  if (row) startInlinePartRename(part, row);
  else { const v = prompt('Rename part', part.name); if (v && v.trim()) apiCall('/api/parts/' + part.id, { method: 'PATCH', body: { name: v.trim() } }); }
}

async function cc71DuplicatePart(partId) {
  const ids = selectedSubtreePartIds(partId);
  let dx = 20;
  const box = new THREE.Box3();
  for (const id of ids) {
    const entry = partMeshes.get(id);
    if (entry) box.expandByObject(entry.mesh);
  }
  if (!box.isEmpty()) dx = Math.max(5, (box.max.x - box.min.x) * 1.15);
  let res = null;
  for (const id of ids) {
    res = await apiCall('/api/parts/' + id + '/transform', { method: 'POST', body: { dx, dy: 0, dz: 0, copy: true } });
  }
  if (res) showToast('Duplicated ' + (ids.length > 1 ? ids.length + ' Subparts' : cc71PartName(partId)));
}

// CC-160: single-part eye (Hide part / Show part) and viewport right-click Hide: flip visibility in
// memory, update the existing meshes in place (no 6-7 MB state download, no applyState/rebuildScene),
// and persist with a background PATCH whose response body is ignored.
async function cc160ToggleSinglePartVisible(partId, forceVisible) {
  const part = appState?.parts.find(p => p.id === partId);
  if (!part) return;
  if (hierChildren(pk(partId)).length) {
    await hierToggleEye(pk(partId));
    return;
  }
  if (isoState.active) {
    // Isolate is a temporary client-only view: the eye edits the saved (pre-isolate) visibility and the
    // server copy, while the isolate view itself stays as it is (same as the old path, whose applyState
    // re-imposed isolate). preVisible is updated so Unisolate restores the new choice.
    const saved = (isoState.preVisible && isoState.preVisible[partId] !== undefined) ? !!isoState.preVisible[partId] : !!part.visible;
    // Same value the old handler sent: !part.visible (the isolate-view state the eye icon reflects).
    const nextSaved = (forceVisible === undefined) ? !part.visible : !!forceVisible;
    if (isoState.preVisible) isoState.preVisible[partId] = nextSaved;
    if (nextSaved !== saved) cc153SyncVisibilityBg({ [partId]: nextSaved });
    return;
  }
  const nextVis = (forceVisible === undefined) ? !part.visible : !!forceVisible;
  if (!!part.visible === nextVis) return;
  part.visible = nextVis;
  if (!applyVisibilityInstant()) {
    // Mesh data for a part that must be drawn is not on the client: fall back to the server path.
    await apiCall('/api/parts/' + encodeURIComponent(partId), { method: 'PATCH', body: { visible: nextVis } });
    renderPartsList(); renderInspector();
    return;
  }
  cc153SyncVisibilityBg({ [partId]: nextVis });
  renderPartsList(); renderInspector();
}

function cc71HidePart(partId) {
  cc160ToggleSinglePartVisible(partId, false);
  if (selectedFace?.partId === partId) { selectedFace = null; selectedFaces = []; }
  selectedEdges = selectedEdges.filter(x => x.partId !== partId);
  if (selectedVertex?.partId === partId) selectedVertex = null;
  refreshHighlights();
  showToast('Hid ' + cc71PartName(partId) + ' — show it again from the Parts list');
}

function cc71StartPushPull() {
  if (!selectedFace) return;
  const sf = selectedFace;
  setTool('push_pull');
  selectedFace = sf;
  selectedFaces = [sf];
  refreshHighlights();
  openPushPullHud(sf);
  const tgt = getActivePpTarget();
  if (tgt && !ppDrag) ppStartWheelMode(tgt, null);
}

function cc71SketchOnFace() {
  setTool('line');
  statusHintEl.textContent = 'Sketch on Face: draw lines on the selected face (Line / Rect / Circle tools all sketch on faces).';
}

// Bounding box of the current selection (face / edge(s) / corner), falling back to the selected part.
function cc71SelectionBox() {
  const box = new THREE.Box3();
  const pt = new THREE.Vector3();
  if (selectedVertex && !selectedFaces.length && !selectedEdges.length) {
    // Corner: frame the part so the corner is in context, but focus on the corner
    const entry = partMeshes.get(selectedVertex.partId);
    if (entry) box.expandByObject(entry.mesh);
    if (box.isEmpty()) box.expandByPoint(selectedVertex.point);
    return { box, focus: selectedVertex.point.clone() };
  }
  if (selectedEdges.length && !selectedFaces.length) {
    for (const se of selectedEdges) { box.expandByPoint(se.a); box.expandByPoint(se.b); }
    return { box };
  }
  if (selectedFaces.length) {
    for (const sf of selectedFaces) {
      const entry = partMeshes.get(sf.partId);
      if (!entry || !entry.positions || !entry.triFaces) continue;
      const { positions, indices, triFaces } = entry;
      for (let t = 0; t < triFaces.length; t++) {
        if (triFaces[t] !== sf.faceIndex) continue;
        for (let k = 0; k < 3; k++) {
          const vi = (indices ? indices[t * 3 + k] : t * 3 + k) * 3;
          pt.set(positions[vi], positions[vi + 1], positions[vi + 2]);
          entry.mesh.localToWorld(pt);
          box.expandByPoint(pt);
        }
      }
    }
    if (!box.isEmpty()) return { box };
  }
  if (selectedPartId && partMeshes.get(selectedPartId)) {
    box.expandByObject(partMeshes.get(selectedPartId).mesh);
  }
  return { box };
}

function zoomToSelection() {
  let { box, focus } = cc71SelectionBox();
  if (box.isEmpty()) { fitView(); return; }
  const size = new THREE.Vector3();
  box.getSize(size);
  const minExt = Math.max(size.length() * 0.08, 1);
  if (size.x < minExt) box.expandByVector(new THREE.Vector3((minExt - size.x) / 2, 0, 0));
  if (size.y < minExt) box.expandByVector(new THREE.Vector3(0, (minExt - size.y) / 2, 0));
  if (size.z < minExt) box.expandByVector(new THREE.Vector3(0, 0, (minExt - size.z) / 2));
  const center = new THREE.Vector3();
  box.getCenter(center);
  if (focus) center.lerp(focus, 0.35);
  const dir = camera.position.clone().sub(controls.target);
  if (dir.lengthSq() < 1e-4) dir.set(0.72, -0.78, 0.62);
  dir.normalize();
  const corners = [];
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) corners.push(new THREE.Vector3(x, y, z));
  // Largest fraction of the viewport (width or height) covered by the box when viewed from `dist`.
  const probe = camera.clone();
  const coverage = (dist) => {
    probe.position.copy(center).addScaledVector(dir, dist);
    probe.up.set(0, 0, 1);
    probe.lookAt(center);
    probe.updateMatrixWorld(true);
    probe.updateProjectionMatrix();
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const c of corners) {
      const v = c.clone().project(probe);
      minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x);
      minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y);
    }
    return Math.max((maxX - minX) / 2, (maxY - minY) / 2);
  };
  const want = 0.60;
  let lo = 0.5, hi = Math.max(1000, camera.position.distanceTo(center) * 4, size.length() * 40);
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2;
    if (coverage(mid) > want) lo = mid; else hi = mid;
  }
  const dist = Math.max((lo + hi) / 2, controls.minDistance + 0.1);
  animateCameraTo(center.clone().addScaledVector(dir, dist), center, new THREE.Vector3(0, 0, 1));
}

// ==== CC-92: Viewport right-click Isolate / Unisolate / Show All ====
function cc92AnyPartHidden() {
  if (isoState.active) return true;
  if ((appState?.parts || []).some(p => p.visible === false)) return true;
  return Object.keys(hier.hidden || {}).length > 0;
}
function cc92AddIsolateItems(addItem, divider, partId) {
  const active = !!isoState.active;
  const isThis = active && partId != null && isoState.keep.has(partId);
  const anyHidden = cc92AnyPartHidden();
  if (!active && partId == null && !anyHidden) return;
  divider();
  if (active) addItem('Unisolate', () => isoUnisolate(), { id: 'unisolate' });
  if (partId != null && !isThis) addItem('Isolate', () => hierIsolate('p:' + partId), { id: 'isolate' });
  if (anyHidden) addItem('Show All', () => hierShowAll(), { id: 'show_all' });
}

function openContextMenu(clientX, clientY, kind, partId) {
  closePartContextMenu();
  const menu = document.createElement('div');
  menu.className = 'ctx-menu cc71-menu';
  menu.dataset.kind = kind;
  menu.setAttribute('role', 'menu');
  const header = (text) => {
    const h = document.createElement('div');
    h.className = 'cc71-head';
    h.textContent = text;
    menu.appendChild(h);
  };
  const divider = () => {
    const d = document.createElement('div');
    d.className = 'cc71-sep';
    menu.appendChild(d);
  };
  const addItem = (label, fn, opts = {}) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.dataset.action = opts.id || label;
    if (opts.danger) b.classList.add('cc71-danger');
    if (opts.disabled) { b.disabled = true; b.classList.add('cc71-disabled'); }
    b.onclick = (e) => { e.stopPropagation(); closePartContextMenu(); if (!opts.disabled) fn(); };
    menu.appendChild(b);
  };
  const part = partId ? appState?.parts.find(p => p.id === partId) : null;
  const pname = part ? part.name : '';

  if (kind === 'face') {
    header('Face · ' + pname);
    for (const a of getSolidFaceActions(partId)) {
      if (a.sep) { divider(); continue; }
      addItem(a.label, a.run, { id: a.id, danger: !!a.danger });
    }
    cc92AddIsolateItems(addItem, divider, partId);
  } else if (kind === 'sketch_face') {
    header('Rectangle face');
    const sk = selectedSketch;
    if (sk) {
      for (const a of getSketchFaceActions(sk)) {
        if (a.sep) { divider(); continue; }
        addItem(a.label, a.run, { id: a.id, danger: !!a.danger });
      }
    }
  } else if (kind === 'edge') {
    const n = selectedEdges.length;
    header((n > 1 ? n + ' Edges' : 'Edge') + ' · ' + pname);
    addItem('Fillet', () => cc66HandleContextAction('edge', 'fillet'), { id: 'fillet' });
    addItem('Chamfer', () => cc66HandleContextAction('edge', 'chamfer'), { id: 'chamfer' });
    addItem('Measure', () => cc66HandleContextAction('edge', 'dim'), { id: 'measure' });
    addItem('Select All Edges', () => cc66HandleContextAction('edge', 'cc66_select_loop'), { id: 'all_edges' });
    divider();
    addItem('Zoom to Selection', () => zoomToSelection(), { id: 'zoom_sel' });
    addItem('Rename Part', () => cc71RenamePart(partId), { id: 'rename' });
    cc92AddIsolateItems(addItem, divider, partId);
    addItem('Delete Part', () => cc112RequestDelete(pk(partId)), { id: 'delete', danger: true });
  } else if (kind === 'curve') {
    const api = window.ChipCADSketchSelect;
    const sk = api && api.primarySketch && api.primarySketch();
    const closed = !!(sk && sk.closed);
    header(closed ? 'Closed curve' : 'Curve');
    addItem('Move', () => api.runAction('move'), { id: 'sk_move' });
    addItem('Rotate', () => api.runAction('rotate'), { id: 'sk_rotate' });
    addItem('Copy', () => api.runAction('copy'), { id: 'sk_copy' });
    addItem('Offset', () => api.runAction('offset'), { id: 'sk_offset' });
    addItem('Edit points / handles', () => api.runAction('edit'), { id: 'sk_edit' });
    addItem('Add Point', () => api.runAction('add_point'), { id: 'sk_add_point' });
    addItem('Split', () => api.runAction('split'), { id: 'sk_split' });
    addItem('Explode Curve', () => api.runAction('explode'), { id: 'sk_explode' });
    addItem('Join Curve', () => api.runAction('join'), { id: 'sk_join' });
    addItem('Reverse', () => api.runAction('reverse'), { id: 'sk_reverse' });
    if (closed) addItem('Push / Pull', () => api.runAction('push_pull'), { id: 'sk_push_pull' });
    if (closed) addItem('Make Face', () => api.runAction('make_face'), { id: 'sk_make_face' });
    divider();
    addItem('Hide', () => api.runAction('hide'), { id: 'sk_hide' });
    addItem(sk && sk.locked ? 'Unlock' : 'Lock', () => api.runAction('lock'), { id: 'sk_lock' });
    addItem('Assign Layer', () => api.runAction('layer'), { id: 'sk_layer' });
    addItem('Delete', () => api.runAction('delete'), { id: 'sk_delete', danger: true });
  } else if (kind === 'corner') {
    header('Corner · ' + pname);
    addItem('Move from Corner', () => cc66HandleContextAction('corner', 'cc66_move_corner'), { id: 'move_corner' });
    addItem('Rotate Here', () => cc66HandleContextAction('corner', 'cc66_rotate_corner'), { id: 'rotate_corner' });
    addItem('Fillet Corner', () => cc66HandleContextAction('corner', 'cc66_fillet_corner'), { id: 'fillet_corner' });
    addItem('Chamfer Corner', () => cc66HandleContextAction('corner', 'cc66_chamfer_corner'), { id: 'chamfer_corner' });
    addItem('Measure', () => cc66HandleContextAction('corner', 'cc66_measure_corner'), { id: 'measure' });
    divider();
    addItem('Zoom to Selection', () => zoomToSelection(), { id: 'zoom_sel' });
    cc92AddIsolateItems(addItem, divider, partId);
  } else {
    if (isoState.active || cc92AnyPartHidden()) {
      if (isoState.active) addItem('Unisolate', () => isoUnisolate(), { id: 'unisolate' });
      if (cc92AnyPartHidden()) addItem('Show All', () => hierShowAll(), { id: 'show_all' });
      divider();
    }
    addItem('Zoom to Fit All', () => fitView(), { id: 'fit_all' });
    addItem('Reset View', () => snapView('home'), { id: 'reset_view' });
    addItem('Toggle Grid', () => document.getElementById('toggle-grid')?.click(), { id: 'toggle_grid' });
    divider();
    addItem('Undo', () => doUndo(), { id: 'undo', disabled: !appState?.can_undo });
    addItem('Redo', () => doRedo(), { id: 'redo', disabled: !appState?.can_redo });
  }

  document.body.appendChild(menu);
  const w = menu.offsetWidth, h = menu.offsetHeight;
  const x = Math.max(4, Math.min(clientX, window.innerWidth - w - 6));
  const y = Math.max(4, Math.min(clientY, window.innerHeight - h - 6));
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';
  ctxMenuEl = menu;
  window.ChipCAD?.updateContextBar?.();
}

function openSketchFaceContextMenu(clientX, clientY, sk) {
  selectedSketch = sk;
  openContextMenu(clientX, clientY, 'sketch_face', sk?.targetPartId || null);
}

// ==== CC-75: Compact Right-Click Options Menu during active Push/Pull ====
function isPushPullActiveForContextMenu() {
  if (ppDrag) return true;
  if (hudPushPull && !hudPushPull.classList.contains('hidden') && (activeSketch || selectedFace)) return true;
  return false;
}

function ensurePpDrag() {
  if (ppDrag) return ppDrag;
  const tgt = getActivePpTarget();
  if (tgt) ppStartWheelMode(tgt, null);
  return ppDrag;
}

function ppIsThroughAllActive() {
  return !!(ppThroughInput?.checked || ppDrag?.throughAll);
}

function ppActivateUpToMode(kind) {
  const drag = ensurePpDrag();
  if (!drag) return;
  if (!drag.refs) ppSnapshotRefs(drag);
  drag.sticky = true;
  drag.draggingArrow = false;
  drag.pickMode = (drag.pickMode === kind) ? null : kind;
  if (drag.pickMode === 'surface') {
    statusHintEl.textContent = 'Push/Pull · Up To Surface: click any reference face to snap & link parametrically · Esc cancels';
    showToast('Up To Surface: click any face to snap & link');
  } else if (drag.pickMode === 'point') {
    statusHintEl.textContent = 'Push/Pull · Up To Point: hover & click any corner or edge midpoint to snap distance · Esc cancels';
    showToast('Up To Point / Inference: click any corner or midpoint');
  } else {
    ppStickyHint(drag);
  }
}

function ppToggleThroughAll() {
  const drag = ensurePpDrag();
  if (!drag) return;
  const next = !ppIsThroughAllActive();
  if (next) {
    ppBidirectional = false;
    ppSyncNormalTag();
    ppSetMode('cut');
    drag.throughAll = true;
    drag.pickMode = null;
    drag.upTo = null;
    drag.upToRef = null;
    ppClearUpToVisual();
    if (drag.isSketch && drag.sketch) {
      if (ppThroughRow) ppThroughRow.classList.remove('hidden');
      if (ppThroughInput) ppThroughInput.checked = true;
      const thick = drag.sketch.targetPartId ? estimateTargetThickness(drag.sketch.targetPartId, drag.normal) : 20;
      const depth = -Math.max(thick + 1, 10);
      drag.deltaMm = depth;
      drag.wheelDeltaMm = depth;
    } else {
      const thick = estimateTargetThickness(drag.partId, drag.normal);
      const depth = -Math.max(thick, 1);
      drag.deltaMm = depth;
      drag.wheelDeltaMm = depth;
    }
    ppApplyDeltaToPreview(drag, null, 'Through All (Cut)');
    showToast('Through All (Cut): ' + ppFmtDelta(drag.deltaMm) + ' ' + prefs.units);
  } else {
    drag.throughAll = false;
    if (ppThroughInput) ppThroughInput.checked = false;
    ppApplyDeltaToPreview(drag, null, null);
    showToast('Through All off');
  }
}

function ppToggleBidirectional() {
  const drag = ensurePpDrag();
  if (!drag) return;
  ppBidirectional = !ppBidirectional;
  if (ppBidirectional) {
    drag.throughAll = false;
    if (ppThroughInput) ppThroughInput.checked = false;
    if (Math.abs(drag.deltaMm) < 0.05) {
      const def = prefs.units === 'in' ? 6.35 : 5;
      drag.deltaMm = def;
      drag.wheelDeltaMm = def;
    }
    ppSyncNormalTag();
    ppApplyDeltaToPreview(drag, null, null);
    showToast('Bidirectional (Symmetric): ±' + fmtLenUnit(Math.abs(drag.deltaMm)));
  } else {
    ppSyncNormalTag();
    ppApplyDeltaToPreview(drag, null, null);
    showToast('Bidirectional off');
  }
}

function openPushPullContextMenu(clientX, clientY) {
  closePartContextMenu();
  const menu = document.createElement('div');
  menu.className = 'ctx-menu cc71-menu cc75-pp-menu';
  menu.dataset.kind = 'push_pull';
  menu.setAttribute('role', 'menu');
  // Prevent clicks inside the menu from bubbling to canvas / click-away auto-apply listeners
  menu.addEventListener('pointerdown', (e) => e.stopPropagation());
  menu.addEventListener('mousedown', (e) => e.stopPropagation());

  const header = (text) => {
    const h = document.createElement('div');
    h.className = 'cc71-head';
    h.textContent = text;
    menu.appendChild(h);
  };
  const divider = () => {
    const d = document.createElement('div');
    d.className = 'cc71-sep';
    menu.appendChild(d);
  };
  const addItem = (label, fn, opts = {}) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.action = opts.id || label;
    const lbl = document.createElement('span');
    lbl.className = 'cc75-lbl';
    lbl.textContent = label;
    b.appendChild(lbl);
    if (opts.checked !== undefined) {
      const chk = document.createElement('span');
      chk.className = 'cc75-chk';
      chk.textContent = opts.checked ? '✓' : '';
      b.appendChild(chk);
      if (opts.checked) b.classList.add('cc75-active');
    }
    if (opts.danger) b.classList.add('cc71-danger');
    if (opts.primary) b.classList.add('cc75-primary');
    if (opts.disabled) { b.disabled = true; b.classList.add('cc71-disabled'); }
    b.onclick = (e) => {
      e.stopPropagation();
      e.preventDefault();
      closePartContextMenu();
      if (!opts.disabled) fn();
    };
    menu.appendChild(b);
  };

  const pm = ppDrag ? ppDrag.pickMode : null;
  const throughOn = ppIsThroughAllActive();

  header('Push / Pull Options');
  addItem('Up To Surface', () => ppActivateUpToMode('surface'), { id: 'pp_up_to_surface', checked: pm === 'surface' });
  addItem('Up To Point / Inference', () => ppActivateUpToMode('point'), { id: 'pp_up_to_point', checked: pm === 'point' });
  addItem('Through All (Cut)', () => ppToggleThroughAll(), { id: 'pp_through_all', checked: throughOn });
  addItem('Bidirectional (Symmetric)', () => ppToggleBidirectional(), { id: 'pp_bidirectional', checked: !!ppBidirectional });

  divider();
  addItem('Auto', () => ppSetMode('auto'), { id: 'pp_mode_auto', checked: ppMode === 'auto' });
  addItem('Join', () => ppSetMode('join'), { id: 'pp_mode_join', checked: ppMode === 'join' });
  addItem('Cut', () => ppSetMode('cut'), { id: 'pp_mode_cut', checked: ppMode === 'cut' });
  addItem('New Part', () => ppSetMode('new'), { id: 'pp_mode_new', checked: ppMode === 'new' });

  divider();
  addItem('Apply', () => applyPushPull(), { id: 'pp_apply', primary: true });
  addItem('Cancel', () => ppCancelDrag(true), { id: 'pp_cancel', danger: true });

  document.body.appendChild(menu);
  const w = menu.offsetWidth, h = menu.offsetHeight;
  const x = Math.max(4, Math.min(clientX, window.innerWidth - w - 6));
  const y = Math.max(4, Math.min(clientY, window.innerHeight - h - 6));
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';
  ctxMenuEl = menu;
}

// Right-click selection: same hit priority as left-click (corner > edge > face).
function cc71SelectForRightClick(e) {
  if (window.ChipCADSketchSelect && window.ChipCADSketchSelect.handleRightClick) {
    const curveHit = window.ChipCADSketchSelect.handleRightClick(e);
    if (curveHit) return curveHit;
  }
  const eng = ensureInferenceEngine();
  const sub = eng ? eng.pickSubEntity(e) : null;
  if (!sub) return { kind: 'empty', partId: null };
  selectedPartId = sub.partId;
  if (sub.kind === 'vertex') {
    const same = selectedVertex && selectedVertex.partId === sub.partId && selectedVertex.point.distanceTo(sub.pos) < 0.05;
    if (!same) {
      selectedVertex = { partId: sub.partId, point: sub.pos.clone(), key: sub.key || null };
      selectedFace = null; selectedFaces = []; selectedEdges = [];
    }
    return { kind: 'corner', partId: sub.partId };
  }
  if (sub.kind === 'edge') {
    const already = selectedFaces.length === 0 && selectedEdges.some(x => x.partId === sub.partId && x.edgeKey === sub.edgeKey);
    if (!already) {
      selectedVertex = null; selectedFace = null; selectedFaces = [];
      selectedEdges = [{ partId: sub.partId, edgeKey: sub.edgeKey, a: sub.a.clone(), b: sub.b.clone(), isSplitLoop: !!sub.isSplitLoop, splitId: sub.splitId || null }];
    }
    return { kind: 'edge', partId: sub.partId };
  }
  // face
  const splitHit = pickSplitRegionOnFace(sub);
  const region = splitHit ? splitHit.region : null;
  const already = !selectedVertex && selectedFace && selectedFace.partId === sub.partId && selectedFace.faceIndex === sub.faceIndex
    && (selectedFace.splitRegion || null) === region && selectedEdges.length === 0;
  if (!already) {
    selectedVertex = null; selectedEdges = [];
    selectedFace = { partId: sub.partId, faceIndex: sub.faceIndex, face: sub.face, splitLoop: splitHit ? splitHit.loop : null, splitRegion: region };
    selectedFaces = [selectedFace];
  }
  return { kind: 'face', partId: sub.partId };
}

(function setupPartContextMenu() {
  let down = null;
  const canvas = renderer.domElement;
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button === 2) down = { x: e.clientX, y: e.clientY, moved: 0 };
  }, true);
  canvas.addEventListener('pointermove', (e) => {
    if (down && (e.buttons & 2)) down.moved = Math.max(down.moved, Math.hypot(e.clientX - down.x, e.clientY - down.y));
  }, true);
  // Decide on release, so a right-drag orbit never opens the menu.
  // Windows/Linux-Firefox fire 'contextmenu' on release; Linux Chrome / macOS fire it on press,
  // so in that case wait for the matching pointerup before deciding.
  let pendingCtx = null; // press-time contextmenu waiting for release
  const finishRightClick = (e) => {
    const start = down;
    down = null;
    pendingCtx = null;
    const moved = start ? Math.max(start.moved, Math.hypot(e.clientX - start.x, e.clientY - start.y)) : 0;
    if (!start || moved >= 5) { closePartContextMenu(); return; } // right-drag orbit: never open
    if (isPushPullActiveForContextMenu()) {
      openPushPullContextMenu(e.clientX, e.clientY);
      return;
    }
    const dimHit = pickDimensionAtEvent(e);
    if (dimHit) {
      selectDimensions([dimHit.id], false);
      const rec = placedDimEls.get(dimHit);
      if (rec) openDimContextMenu(e.clientX, e.clientY, rec);
      return;
    }
    const curveEdge = window.ChipCADSketchSelect && window.ChipCADSketchSelect.pickAtEvent
      ? window.ChipCADSketchSelect.pickAtEvent(e, { allowFace: false, preferVertex: false })
      : null;
    const sketchHit = curveEdge ? null : pickSketchFaceAtEvent(e);
    if (sketchHit) {
      selectSketchFace(sketchHit.sketch);
      openSketchFaceContextMenu(e.clientX, e.clientY, sketchHit.sketch);
      return;
    }
    const sel = cc71SelectForRightClick(e);
    if (sel.kind !== 'empty') {
      renderPartsList(); renderInspector(); refreshHighlights();
    }
    openContextMenu(e.clientX, e.clientY, sel.kind, sel.partId);
  };
  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    // CC-124: Ctrl/Cmd + left-click is a multi-select click, never a right-click menu (macOS fires contextmenu for it)
    if (e.button === 0 || (cc124LeftCtrlDown && !(e.buttons & 2) && !down)) { cc124LeftCtrlDown = false; return; }
    if ((e.buttons & 2) && down) { pendingCtx = { x: e.clientX, y: e.clientY }; return; } // fired on press
    finishRightClick(e);
  });
  window.addEventListener('pointerup', (e) => {
    if (e.button !== 2 || !pendingCtx) return;
    finishRightClick(e);
  }, true);
  window.addEventListener('pointercancel', () => { pendingCtx = null; }, true);
  window.addEventListener('pointerdown', (e) => {
    if (ctxMenuEl && !ctxMenuEl.contains(e.target)) closePartContextMenu();
    if (faceCaddyEl && !faceCaddyEl.contains(e.target) && e.button === 0) {
      // Left-click outside the caddy dismisses it; a click on empty space also clears via select.
      if (!e.target.closest || !e.target.closest('#viewport')) closeFaceCaddy();
    }
  }, true);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closePartContextMenu(); closeFaceCaddy(); } });
  window.addEventListener('wheel', () => closePartContextMenu(), { passive: true });
  window.addEventListener('blur', () => closePartContextMenu());
})();



// ===================== CC-125: Left-drag Box Select (Window / Crossing) =====================
// Left-drag in Select mode draws a marquee instead of moving the camera.
//   Left -> right : Window   (solid blue)   - parts whose 8 projected bbox corners are ALL inside
//   Right -> left : Crossing (dashed green) - parts whose projected bbox touches the marquee
// Shift / Ctrl / Cmd on release adds to the current selection. Esc cancels.
let cc125Box = null;          // { x0, y0, x1, y1, pointerId, active, additiveAtDown }
let cc125SuppressClick = false;
const cc125MarqueeEl = (() => {
  const el = document.createElement('div');
  el.id = 'cc125-marquee';
  el.className = 'cc125-marquee hidden';
  (document.getElementById('viewport-wrap') || document.body).appendChild(el);
  return el;
})();

function cc125LeftIsSelect() {
  const m = prefs.navMap || NAV_CC125_DEFAULT;
  return m.left === 'select';
}
function cc125BoxSelectAllowed() {
  if (!cc125LeftIsSelect()) return false;
  if (activeTool !== 'select') return false;
  if (controls.enabled === false) return false;
  if (activeSketch || drawState || moveState || rotState || dimState || ppDrag || lineState || arcState) return false;
  if (typeof scaleState !== 'undefined' && scaleState && scaleState.dragging) return false;
  if (window.ChipCADShell?.isActive?.()) return false;
  if (window.ChipCADInteract?.isActive?.()) return false;
  if (window.ChipCADSection?.isDragging?.()) return false;
  if (window.ChipCADSketchSelect?.isDragging?.()) return false;
  const fcHud = document.getElementById('hud-fillet');
  if (fcHud && !fcHud.classList.contains('hidden')) return false;
  if (typeof cc66Live !== 'undefined' && cc66Live) return false;
  return true;
}
function cc125HideMarquee() { cc125MarqueeEl.classList.add('hidden'); }
function cc125DrawMarquee() {
  const b = cc125Box;
  const wrap = document.getElementById('viewport-wrap') || document.body;
  const wr = wrap.getBoundingClientRect();
  const x = Math.min(b.x0, b.x1), y = Math.min(b.y0, b.y1);
  cc125MarqueeEl.style.left = (x - wr.left) + 'px';
  cc125MarqueeEl.style.top = (y - wr.top) + 'px';
  cc125MarqueeEl.style.width = Math.abs(b.x1 - b.x0) + 'px';
  cc125MarqueeEl.style.height = Math.abs(b.y1 - b.y0) + 'px';
  const crossing = b.x1 < b.x0;
  cc125MarqueeEl.classList.toggle('crossing', crossing);
  cc125MarqueeEl.classList.toggle('window', !crossing);
  cc125MarqueeEl.classList.remove('hidden');
}
function cc125CancelBox() {
  if (!cc125Box) return;
  const wasActive = cc125Box.active;
  try { renderer.domElement.releasePointerCapture?.(cc125Box.pointerId); } catch {}
  cc125Box = null;
  cc125HideMarquee();
  if (wasActive) { cc125SuppressClick = true; pointerDownXY = null; }
}

// Project a part's world bounding box (mesh world matrix, so Exploded View offsets count) to screen.
function cc125PartScreenBox(partId) {
  const entry = partMeshes.get(partId);
  if (!entry || !entry.mesh || !entry.mesh.visible) return null;
  const mesh = entry.mesh;
  mesh.updateWorldMatrix(true, false);
  if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  const bb = mesh.geometry.boundingBox;
  if (!bb || bb.isEmpty()) return null;
  const rect = renderer.domElement.getBoundingClientRect();
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const pts = [];
  const camPos = camera.position;
  const fwd = camera.getWorldDirection(new THREE.Vector3());
  for (const cx of [bb.min.x, bb.max.x]) for (const cy of [bb.min.y, bb.max.y]) for (const cz of [bb.min.z, bb.max.z]) {
    const w = new THREE.Vector3(cx, cy, cz).applyMatrix4(mesh.matrixWorld);
    // corner behind the camera: projection would mirror; treat as not fully projectable
    const inFront = w.clone().sub(camPos).dot(fwd) > camera.near * 0.5;
    const v = w.clone().project(camera);
    const sx = rect.left + (v.x * 0.5 + 0.5) * rect.width;
    const sy = rect.top + (-v.y * 0.5 + 0.5) * rect.height;
    pts.push({ x: sx, y: sy, inFront });
    minX = Math.min(minX, sx); maxX = Math.max(maxX, sx);
    minY = Math.min(minY, sy); maxY = Math.max(maxY, sy);
  }
  return { pts, minX, minY, maxX, maxY };
}
function sketchesAndFacesInBox(b) {
  const Ops = window.ChipCADOps;
  const box = Ops ? Ops.normalizeBox(b.x0, b.y0, b.x1, b.y1) : null;
  const ids = [];
  const rect = renderer.domElement.getBoundingClientRect();
  for (const sk of drawnSketches) {
    if (!sk || sk.hidden) continue;
    let world = [];
    if (sk.closed) {
      world = (sampleSketchOutlineUV(sk) || []).map(([u, v]) => uvToWorld(sk, u, v, 0));
    } else if (sk.worldPoints) {
      world = sk.worldPoints.map(asVec3);
    }
    if (world.length < 2) continue;
    const screenPts = [];
    let ok = true;
    for (const p of world) {
      const v = p.clone().project(camera);
      if (v.z > 1) { ok = false; break; }
      screenPts.push({ x: rect.left + (v.x * 0.5 + 0.5) * rect.width, y: rect.top + (-v.y * 0.5 + 0.5) * rect.height });
    }
    if (!ok) continue;
    if (sk.closed && screenPts.length) screenPts.push(screenPts[0]);
    const entity = { screenPts, closed: !!sk.closed };
    const hit = Ops && box ? Ops.entityHitsBox(entity, box) : false;
    if (hit) ids.push(sk.id);
  }
  if (window.ChipCADSketchSelect && window.ChipCADSketchSelect.sketchesInBox) {
    for (const id of window.ChipCADSketchSelect.sketchesInBox(b.x0, b.y0, b.x1, b.y1)) {
      if (!ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

function cc125PartsInMarquee(b) {
  const rx0 = Math.min(b.x0, b.x1), rx1 = Math.max(b.x0, b.x1);
  const ry0 = Math.min(b.y0, b.y1), ry1 = Math.max(b.y0, b.y1);
  const crossing = b.x1 < b.x0;
  const out = [];
  for (const part of (appState?.parts || [])) {
    if (!partShown(part)) continue;
    const sb = cc125PartScreenBox(part.id);
    if (!sb) continue;
    if (crossing) {
      const hit = sb.maxX >= rx0 && sb.minX <= rx1 && sb.maxY >= ry0 && sb.minY <= ry1;
      if (hit) out.push(part.id);
    } else {
      const allIn = sb.pts.every(p => p.inFront && p.x >= rx0 && p.x <= rx1 && p.y >= ry0 && p.y <= ry1);
      if (allIn) out.push(part.id);
    }
  }
  return out;
}
function cc125CurrentSelectedPartIds() {
  const ids = new Set();
  if (hierGroupSel) for (const id of hierGroupSel) ids.add(id);
  if (selectedPartId) ids.add(selectedPartId);
  for (const f of (selectedFaces || [])) if (f?.partId) ids.add(f.partId);
  for (const e of (selectedEdges || [])) if (e?.partId) ids.add(e.partId);
  if (selectedVertex?.partId) ids.add(selectedVertex.partId);
  return ids;
}
function cc125ApplyPartSelection(ids) {
  const list = [...ids].filter(id => appState?.parts?.some(p => p.id === id));
  selectedFace = null; selectedFaces = []; selectedEdges = []; selectedVertex = null;
  smartFitState = null;
  clearActiveSketch();
  hideHuds();
  if (!list.length) {
    selectedPartId = null;
    hierGroupSel = new Set();
  } else if (list.length === 1) {
    selectedPartId = list[0];
    hierGroupSel = new Set();
  } else {
    hierGroupSel = new Set(list);
    selectedPartId = (selectedPartId && hierGroupSel.has(selectedPartId)) ? selectedPartId : list[0];
  }
  hierSelectedAsmKey = null;
  renderPartsList();
  renderInspector();
  rebuildScene();
  refreshHighlights();
  syncFitButtonTitle();
  window.ChipCAD?.updateContextBar?.();
  if (list.length > 1) showToast(`Selected ${list.length} parts`);
}

renderer.domElement.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !e.isPrimary) return;
  cc125SuppressClick = false;
  if (cc125Box) cc125CancelBox();
  if (!cc125BoxSelectAllowed()) return;
  cc125Box = { x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY, pointerId: e.pointerId, active: false };
});
window.addEventListener('pointermove', (e) => {
  const b = cc125Box;
  if (!b || e.pointerId !== b.pointerId) return;
  if (!(e.buttons & 1)) return;
  b.x1 = e.clientX; b.y1 = e.clientY;
  if (!b.active) {
    if (Math.hypot(b.x1 - b.x0, b.y1 - b.y0) < 5) return;
    if (window.ChipCADSketchSelect?.isDragging?.()) { cc125Box = null; return; }
    if (!cc125BoxSelectAllowed()) { cc125Box = null; return; }
    b.active = true;
    try { renderer.domElement.setPointerCapture?.(b.pointerId); } catch {}
  }
  cc125DrawMarquee();
}, true);
window.addEventListener('pointerup', (e) => {
  const b = cc125Box;
  if (!b || e.button !== 0 || e.pointerId !== b.pointerId) return;
  cc125Box = null;
  if (!b.active) return;
  b.x1 = e.clientX; b.y1 = e.clientY;
  try { renderer.domElement.releasePointerCapture?.(b.pointerId); } catch {}
  cc125HideMarquee();
  cc125SuppressClick = true;
  pointerDownXY = null;
  const hits = cc125PartsInMarquee(b);
  const dimHits = dimsInBox(b);
  const additive = !!(e.shiftKey || e.ctrlKey || e.metaKey);
  if (dimHits.length) selectDimensions(dimHits, additive);
  else if (!additive) clearDimSelection();
  const ids = additive ? cc125CurrentSelectedPartIds() : new Set();
  for (const id of hits) ids.add(id);
  window.__cc129BoxSelectAt = performance.now(); // CC-129: box selection has no click order
  cc125ApplyPartSelection(ids);
  const skIds = sketchesAndFacesInBox(b);
  if (window.ChipCADSketchSelect) {
    if (skIds.length) window.ChipCADSketchSelect.applyBox(skIds, additive);
    else if (!additive && !hits.length) window.ChipCADSketchSelect.clear();
  }
  if (skIds.length) {
    const sk = drawnSketches.find(s => s.id === skIds[skIds.length - 1]);
    if (sk && sk.closed) selectedSketch = sk;
    showToast(`Selected ${hits.length + skIds.length} item${hits.length + skIds.length === 1 ? '' : 's'}`);
  }
}, true);
window.addEventListener('pointercancel', () => { if (cc125Box) cc125CancelBox(); }, true);
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && cc125Box) {
    e.preventDefault();
    e.stopImmediatePropagation();
    cc125CancelBox();
  }
}, true);
// A finished marquee must never turn into a click selection.
renderer.domElement.addEventListener('pointerup', (e) => {
  if (cc125SuppressClick && e.button === 0) { cc125SuppressClick = false; e.stopImmediatePropagation(); }
});

// ===================== CC-73: Parts tree — nested assemblies & subparts =====================
// Hierarchy lives in scene_meta.partHierarchy (saved inside the .chipcad project) with a
// localStorage mirror as a fallback. Keys: "p:<partId>" for parts, "a:<assemblyId>" for assemblies.
const HIER_LS_KEY = 'chipcad.partHierarchy';
let hier = { parents: {}, assemblies: [], collapsed: {}, hidden: {} };
let hierLoadedFrom = null; // signature of last loaded meta to avoid re-parsing every applyState
let hierDragKey = null;
let hierGroupSel = new Set();
let hierSelectedAsmKey = null;

const pk = (id) => 'p:' + id;
const ak = (id) => 'a:' + id;
const isAsmKey = (k) => typeof k === 'string' && k.startsWith('a:');

function hierAsm(key) { return hier.assemblies.find(a => ak(a.id) === key) || null; }
function hierPartOf(key) { return appState?.parts.find(p => pk(p.id) === key) || null; }
function hierName(key) { const a = hierAsm(key); if (a) return a.name; const p = hierPartOf(key); return p ? p.name : ''; }
function hierExists(key) { return isAsmKey(key) ? !!hierAsm(key) : !!hierPartOf(key); }

function hierNormalize() {
  if (!hier || typeof hier !== 'object') hier = {};
  hier.parents = (hier.parents && typeof hier.parents === 'object') ? hier.parents : {};
  hier.assemblies = Array.isArray(hier.assemblies) ? hier.assemblies.filter(a => a && a.id) : [];
  hier.collapsed = (hier.collapsed && typeof hier.collapsed === 'object') ? hier.collapsed : {};
  hier.hidden = (hier.hidden && typeof hier.hidden === 'object') ? hier.hidden : {};
  for (const a of hier.assemblies) { if (a.parentId) hier.parents[ak(a.id)] = a.parentId; }
}

// Drop references to parts/assemblies that no longer exist, and break cycles.
function hierPrune() {
  hierNormalize();
  for (const k of Object.keys(hier.parents)) {
    const par = hier.parents[k];
    if (!hierExists(k) || !par || !hierExists(par) || par === k) { delete hier.parents[k]; continue; }
    let cur = par, guard = 0, bad = false;
    while (cur && guard++ < 1000) { if (cur === k) { bad = true; break; } cur = hier.parents[cur]; }
    if (bad || guard >= 1000) delete hier.parents[k];
  }
  for (const a of hier.assemblies) a.parentId = hier.parents[ak(a.id)] || null;
  for (const k of Object.keys(hier.collapsed)) if (!hierExists(k)) delete hier.collapsed[k];
  for (const k of Object.keys(hier.hidden)) if (!hierExists(k)) delete hier.hidden[k];
}

function hierParent(key) { return hier.parents[key] || null; }
function hierChildren(key) {
  const out = [];
  for (const a of hier.assemblies) if ((hier.parents[ak(a.id)] || null) === key) out.push(ak(a.id));
  for (const p of (appState?.parts || [])) if ((hier.parents[pk(p.id)] || null) === key) out.push(pk(p.id));
  return out;
}
function hierDescendants(key) {
  const out = [];
  const stack = [...hierChildren(key)];
  while (stack.length) { const k = stack.shift(); out.push(k); stack.unshift(...hierChildren(k)); }
  return out;
}
function hierSubtreePartIds(key) {
  const ids = [];
  if (!isAsmKey(key)) { const p = hierPartOf(key); if (p) ids.push(p.id); }
  for (const d of hierDescendants(key)) if (!isAsmKey(d)) { const p = hierPartOf(d); if (p) ids.push(p.id); }
  return ids;
}
function hierIsAncestorOrSelf(anc, key) {
  let cur = key, guard = 0;
  while (cur && guard++ < 1000) { if (cur === anc) return true; cur = hier.parents[cur]; }
  return false;
}
function hierDepth(key) { let d = 0, cur = hier.parents[key]; while (cur && d < 100) { d++; cur = hier.parents[cur]; } return d; }

// ---- group visibility (eye on a parent / assembly hides its whole subtree) ----
function hierHiddenByGroup(key) {
  let cur = key, guard = 0;
  while (cur && guard++ < 1000) { if (hier.hidden[cur]) return true; cur = hier.parents[cur]; }
  return false;
}
function partShown(part) {
  if (!part || !part.visible) return false;
  if (part.locked) return false;
  if (hier.hidden && Object.keys(hier.hidden).length && hierHiddenByGroup(pk(part.id))) return false;
  if (window.ChipCADLayers && window.ChipCADLayers.partLayerVisible && !window.ChipCADLayers.partLayerVisible(part.id)) return false;
  return true;
}
function partPickable(partId) {
  const part = appState?.parts.find(p => p.id === partId);
  return !!(part && partShown(part) && !part.locked);
}
function hierNodeShown(key) {
  if (hierHiddenByGroup(key)) return false;
  if (isAsmKey(key)) return hierSubtreePartIds(key).some(id => { const p = appState.parts.find(q => q.id === id); return p && p.visible; }) || hierSubtreePartIds(key).length === 0;
  const p = hierPartOf(key); return !!(p && p.visible);
}

// ---- persistence ----
function hierSerialize() {
  hierPrune();
  return {
    parents: { ...hier.parents },
    assemblies: hier.assemblies.map(a => ({ id: a.id, name: a.name, parentId: hier.parents[ak(a.id)] || null })),
    collapsed: { ...hier.collapsed },
    hidden: { ...hier.hidden },
  };
}
function hierSave() {
  const data = hierSerialize();
  try { localStorage.setItem(HIER_LS_KEY, JSON.stringify(data)); } catch (_) {}
  if (!appState) return Promise.resolve();
  const cur = (appState.scene_meta && typeof appState.scene_meta === 'object') ? { ...appState.scene_meta } : {};
  cur.partHierarchy = data;
  appState.scene_meta = cur;
  hierLoadedFrom = JSON.stringify(data);
  return fetch('/api/scene/meta', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cur) }).catch(() => {});
}
function hierLoadFromState() {
  if (!appState) return;
  const m = appState.scene_meta && appState.scene_meta.partHierarchy;
  if (m && typeof m === 'object') {
    const sig = JSON.stringify(m);
    if (sig !== hierLoadedFrom) { hier = JSON.parse(sig); hierLoadedFrom = sig; hierNormalize(); }
  } else if (hierLoadedFrom !== 'none') {
    // Server has no hierarchy for this scene: only fall back to localStorage if it matches existing parts.
    hierLoadedFrom = 'none';
    let ls = null;
    try { ls = JSON.parse(localStorage.getItem(HIER_LS_KEY) || 'null'); } catch (_) {}
    const ids = new Set((appState.parts || []).map(p => pk(p.id)));
    const asmIds = new Set(((ls && ls.assemblies) || []).map(a => ak(a.id)));
    const fits = ls && ls.parents && Object.keys(ls.parents).length &&
      Object.entries(ls.parents).every(([c, p]) => (ids.has(c) || asmIds.has(c)) && (ids.has(p) || asmIds.has(p)));
    hier = fits ? ls : { parents: {}, assemblies: [], collapsed: {}, hidden: {} };
    hierNormalize();
  }
  hierPrune();
}

// ---- mutations ----
function hierSetParent(key, parentKey) {
  if (!hierExists(key)) return false;
  if (parentKey) {
    if (!hierExists(parentKey)) return false;
    if (hierIsAncestorOrSelf(key, parentKey)) return false; // self or own descendant
    hier.parents[key] = parentKey;
    delete hier.collapsed[parentKey];
  } else {
    delete hier.parents[key];
  }
  const a = hierAsm(key); if (a) a.parentId = parentKey || null;
  hierSave();
  renderPartsList(); rebuildScene();
  return true;
}
function hierGroupSelectedParts() {
  const ids = [...(hierGroupSel || [])];
  if (selectedPartId && !ids.includes(selectedPartId)) ids.push(selectedPartId);
  if (ids.length < 2) { showToast('Select two or more Parts to group', true); return; }
  const parent = hierNewAssembly(null, 'Part ' + (hier.assemblies.length));
  for (const id of ids) hierSetParent(pk(id), ak(parent.id));
  hierSelectGroup(ak(parent.id));
  showToast('Grouped ' + ids.length + ' Subparts');
}

function hierNewAssembly(parentKey = null, name = null) {
  const n = hier.assemblies.length + 1;
  const id = 'asm' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
  const asm = { id, name: name || ((parentKey ? 'Subpart ' : 'Part ') + n), parentId: parentKey || null };
  hier.assemblies.push(asm);
  if (parentKey) { hier.parents[ak(id)] = parentKey; delete hier.collapsed[parentKey]; }
  hierSave(); renderPartsList();
  const row = partsListEl.querySelector('.asm-row[data-key="' + ak(id) + '"] .part-name');
  if (row) hierStartAsmRename(asm, row);
  return asm;
}
function hierDeleteAssembly(key) {
  const a = hierAsm(key); if (!a) return;
  const up = hier.parents[key] || null;
  for (const c of hierChildren(key)) { if (up) hier.parents[c] = up; else delete hier.parents[c]; const ca = hierAsm(c); if (ca) ca.parentId = up; }
  delete hier.parents[key]; delete hier.collapsed[key]; delete hier.hidden[key];
  hier.assemblies = hier.assemblies.filter(x => x !== a);
  if (hierSelectedAsmKey === key) hierSelectedAsmKey = null;
  hierSave(); renderPartsList(); rebuildScene();
}
// Bulk visibility: each PATCH /api/parts/:id returns the full ~2 MB state (all part meshes), and a
// long chain of those occasionally stalls in the browser, leaving Show All / Isolate half-done.
// Instead, update the saved project JSON once and reload it (one round trip, fully applied).
async function setPartsVisibleBulk(wantVisible) {
  // wantVisible: Map or object id -> bool
  const want = (id) => (wantVisible instanceof Map ? wantVisible.get(id) : wantVisible[id]);
  const ids = appState?.parts?.map(p => p.id) || [];
  const changes = ids.filter(id => {
    const w = want(id);
    if (w === undefined) return false;
    const p = appState.parts.find(q => q.id === id);
    return p && !!p.visible !== !!w;
  });
  if (!changes.length) return false;
  try {
    const proj = await (await fetch('/api/project/save', { cache: 'no-store' })).json();
    if (!proj || !Array.isArray(proj.parts)) throw new Error('bad project');
    for (const p of proj.parts) {
      const w = want(p.id);
      if (w !== undefined) p.visible = !!w;
    }
    const res = await fetch('/api/project/load', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(proj) });
    if (!res.ok) throw new Error('load failed ' + res.status);
    const st = await res.json();
    if (st && Array.isArray(st.parts)) { applyState(st); return true; }
  } catch (e) {
    console.warn('bulk visibility failed, falling back to per-part updates', e);
  }
  for (const id of changes) {
    await fetch('/api/parts/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visible: !!want(id) }) });
  }
  const st = await (await fetch('/api/state', { cache: 'no-store' })).json();
  applyState(st);
  return true;
}

async function hierSetVisibleMany(ids, visible) {
  const want = {};
  for (const id of ids) want[id] = !!visible;
  return setPartsVisibleBulk(want);
  /* legacy sequential path kept below for reference */
  let changed = false;
  for (const id of ids) {
    const p = appState?.parts.find(q => q.id === id);
    if (p && !!p.visible !== !!visible) {
      await fetch('/api/parts/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visible: !!visible }) });
      changed = true;
    }
  }
  if (changed) { const st = await (await fetch('/api/state')).json(); applyState(st); }
}
async function hierToggleEye(key) {
  const ids = hierSubtreePartIds(key);
  const shown = hierNodeShown(key);
  const before = cc153ServerVisible();
  if (shown) {
    if (hierChildren(key).length || isAsmKey(key)) hier.hidden[key] = true;
    else { const p = hierPartOf(key); if (p) p.visible = false; }
  } else {
    // show: clear group-hidden on this node and its ancestors, and make subtree parts visible
    let cur = key, guard = 0;
    while (cur && guard++ < 1000) { delete hier.hidden[cur]; cur = hier.parents[cur]; }
    for (const d of hierDescendants(key)) delete hier.hidden[d];
    for (const id of ids) { const p = appState?.parts.find(q => q.id === id); if (p) p.visible = true; }
  }
  // CC-153: show the change instantly in the browser, persist it in the background.
  if (!applyVisibilityInstant()) rebuildScene();
  const after = cc153ServerVisible();
  const want = {};
  for (const id of ids) if (before[id] !== undefined && before[id] !== after[id]) want[id] = after[id];
  if (isoState.active && isoState.preVisible) for (const id of ids) if (after[id] !== undefined) isoState.preVisible[id] = after[id];
  cc153SyncVisibilityBg(want);
  hierSave(); renderPartsList(); renderInspector();
}
async function hierIsolate(key) {
  const keep = new Set(hierSubtreePartIds(key));
  // Snapshot the pre-isolate visibility + camera so Unisolate can restore it exactly.
  if (!isoState.active) {
    isoState.preVisible = {};
    for (const p of appState.parts) isoState.preVisible[p.id] = !!p.visible;
    isoState.preHierHidden = { ...(hier.hidden || {}) };
    isoState.preCam = { pos: camera.position.toArray(), target: controls.target.toArray(), up: camera.up.toArray() };
  }
  isoState.name = hierName(key);
  let cur = key, guard = 0;
  while (cur && guard++ < 1000) { delete hier.hidden[cur]; cur = hier.parents[cur]; }
  for (const d of hierDescendants(key)) delete hier.hidden[d];
  const hide = appState.parts.filter(p => !keep.has(p.id)).map(p => p.id);
  // CC-153: Isolate is a temporary view state: flip visibility in memory only (no /api/project/save
  // or /api/project/load), and update the existing meshes in place.
  for (const p of appState.parts) p.visible = keep.has(p.id);
  // Isolate: select the isolated part, switch Part Steps/Rollback to it, fade surroundings, zoom extents to it
  isoState.active = true;
  isoState.keep = new Set(keep);
  isoState.context = new Set(hide);
  isoSelectAndShowSteps([...keep]);
  if (!applyVisibilityInstant()) {
    // A part that must be drawn has no mesh data on the client: fall back to the server path.
    const want = {};
    for (const p of appState.parts) want[p.id] = !!p.visible;
    await setPartsVisibleBulk(want);
    rebuildScene();
  }
  hierSave(); renderPartsList(); renderInspector();
  isoZoomExtents(true);
  window.ChipCADViews?.onIsolateChanged?.();
  showToast('Isolated ' + hierName(key) + ' — right-click → Show All to restore');
}
async function hierShowAll() {
  const before = cc153ServerVisible();
  isoEnd();
  hier.hidden = {};
  for (const p of appState.parts) p.visible = true;
  // CC-153: instant in-browser update first, server sync in the background.
  if (!applyVisibilityInstant()) {
    await hierSetVisibleMany(appState.parts.map(p => p.id), true);
    try { const st = await (await fetch('/api/state', { cache: 'no-store' })).json(); applyState(st); } catch (_) {}
    rebuildScene();
  } else {
    const want = {};
    for (const p of appState.parts) if (before[p.id] === false) want[p.id] = true;
    cc153SyncVisibilityBg(want);
  }
  hierSave(); renderPartsList(); renderInspector();
  window.ChipCADViews?.onIsolateChanged?.();
}

// Unisolate: restore the exact pre-isolate visibility (parts hidden before Isolate stay hidden),
// full solid materials, and the pre-isolate camera.
async function isoUnisolate() {
  if (!isoState.active) { await hierShowAll(); return; }
  const pre = isoState.preVisible;
  const preHidden = isoState.preHierHidden;
  const preCam = isoState.preCam;
  isoEnd();
  if (preHidden) { hier.hidden = { ...preHidden }; }
  for (const p of appState.parts) p.visible = pre ? (pre[p.id] !== undefined ? !!pre[p.id] : true) : true;
  // CC-153: isolate never touched the server, so restoring is purely client-side.
  if (!applyVisibilityInstant()) {
    const want = {};
    for (const p of appState.parts) want[p.id] = !!p.visible;
    await setPartsVisibleBulk(want);
    rebuildScene();
  }
  hierSave(); renderPartsList(); renderInspector();
  if (preCam) animateCameraTo(new THREE.Vector3(...preCam.pos), new THREE.Vector3(...preCam.target), new THREE.Vector3(...(preCam.up || [0, 0, 1])));
  isoState.preVisible = null; isoState.preHierHidden = null; isoState.preCam = null;
  window.ChipCADViews?.onIsolateChanged?.();
  showToast('Unisolated — restored previous visibility');
}
function hierSelectGroup(key) {
  const ids = hierSubtreePartIds(key);
  hierGroupSel = new Set(ids);
  hierSelectedAsmKey = isAsmKey(key) ? key : null;
  if (ids.length) selectedPartId = ids[0];
  renderPartsList(); renderInspector(); rebuildScene();
  showToast('Selected ' + ids.length + ' part' + (ids.length === 1 ? '' : 's') + ' in ' + hierName(key));
}

function hierStartAsmRename(asm, nameSpan) {
  const inp = document.createElement('input');
  inp.className = 'part-rename-input'; inp.type = 'text'; inp.value = asm.name;
  nameSpan.replaceWith(inp); inp.focus(); inp.select();
  let done = false;
  const finish = (commit) => { if (done) return; done = true; const v = inp.value.trim(); if (commit && v) asm.name = v; hierSave(); renderPartsList(); };
  inp.onclick = (e) => e.stopPropagation();
  inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); } };
  inp.onblur = () => finish(true);
}

// ---- rendering helpers (called from renderPartsList) ----
function hierVisibleOrder() {
  hierPrune();
  const out = [];
  const walk = (key) => {
    for (const c of hierChildren(key)) {
      if (!isAsmKey(c)) { const p = hierPartOf(c); if (p) out.push(p); }
      if (!hier.collapsed[c]) walk(c);
    }
  };
  walk(null);
  return out;
}

function hierMakeDropTarget(el, key) {
  el.addEventListener('dragover', (e) => {
    if (!hierDragKey) return;
    if (hierIsAncestorOrSelf(hierDragKey, key)) { e.dataTransfer.dropEffect = 'none'; return; }
    e.preventDefault(); e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    el.classList.add('hier-drop-target');
    el.title = 'Drop into ' + hierName(key);
  });
  el.addEventListener('dragleave', () => el.classList.remove('hier-drop-target'));
  el.addEventListener('drop', (e) => {
    el.classList.remove('hier-drop-target');
    if (!hierDragKey) return;
    e.preventDefault(); e.stopPropagation();
    const src = hierDragKey; hierDragKey = null;
    if (hierIsAncestorOrSelf(src, key)) { showToast('Can\'t move ' + hierName(src) + ' into itself', true); return; }
    if (hierSetParent(src, key)) showToast('Moved ' + hierName(src) + ' into ' + hierName(key));
  });
}
function hierMakeDraggable(el, key) {
  el.draggable = true;
  el.addEventListener('dragstart', (e) => {
    hierDragKey = key;
    try { e.dataTransfer.setData('text/chipcad-tree', key); e.dataTransfer.effectAllowed = 'move'; } catch (_) {}
    el.classList.add('hier-dragging');
    partsListEl.classList.add('hier-drag-active');
  });
  el.addEventListener('dragend', () => {
    hierDragKey = null;
    el.classList.remove('hier-dragging');
    partsListEl.classList.remove('hier-drag-active');
    partsListEl.querySelectorAll('.hier-drop-target').forEach(x => x.classList.remove('hier-drop-target'));
  });
}

function hierDecoratePartRow(row, part) {
  const key = pk(part.id);
  const kids = hierChildren(key);
  const depth = hierDepth(key);
  row.dataset.key = key;
  row.dataset.depth = String(depth);
  row.style.paddingLeft = (4 + depth * 14) + 'px';
  if (depth) row.classList.add('hier-child');
  if (!partShown(part)) row.classList.add('hidden-part');
  if (hierGroupSel.has(part.id)) row.classList.add('group-selected');
  const chev = document.createElement('span');
  chev.className = 'hier-chev' + (kids.length ? '' : ' empty');
  chev.textContent = kids.length ? (hier.collapsed[key] ? '▸' : '▾') : '';
  if (kids.length) {
    chev.title = hier.collapsed[key] ? 'Expand' : 'Collapse';
    chev.onclick = (e) => { e.stopPropagation(); if (hier.collapsed[key]) delete hier.collapsed[key]; else hier.collapsed[key] = true; hierSave(); renderPartsList(); };
  }
  row.prepend(chev);
  if (kids.length) {
    const cnt = document.createElement('span');
    cnt.className = 'hier-count'; cnt.textContent = String(hierDescendants(key).filter(k => !isAsmKey(k)).length);
    cnt.title = 'Nested parts';
    const nm = row.querySelector('.part-name'); nm.after(cnt);
    const vis = [...row.querySelectorAll('.part-icon-btn')].find(b => b.title === 'Hide part' || b.title === 'Show part');
    if (vis) {
      const shown = hierNodeShown(key);
      vis.textContent = shown ? '👁' : '🚫';
      vis.title = shown ? 'Hide part and subparts' : 'Show part and subparts';
      vis.onclick = (e) => { e.stopPropagation(); hierToggleEye(key); };
    }
  }
  hierMakeDraggable(row, key);
  hierMakeDropTarget(row, key);
  row.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); openTreeContextMenu(e.clientX, e.clientY, key); });
  // CC-124: plain click clears a multi-part selection; Shift/Ctrl/Cmd+click multi-select is handled in row.onclick
  row.addEventListener('click', (e) => { if (!cc124IsMulti(e) && hierGroupSel.size) { hierGroupSel = new Set(); renderPartsList(); } });
}
function hierReparentChildrenUp(key) {
  const up = hier.parents[key] || null;
  for (const c of hierChildren(key)) { if (up) hier.parents[c] = up; else delete hier.parents[c]; const ca = hierAsm(c); if (ca) ca.parentId = up; }
  delete hier.parents[key];
  hierSave();
}

function hierAsmRow(key) {
  const a = hierAsm(key);
  const kids = hierChildren(key);
  const depth = hierDepth(key);
  const row = document.createElement('div');
  row.className = 'part-row asm-row' + (hierSelectedAsmKey === key ? ' selected' : '') + (hierNodeShown(key) ? '' : ' hidden-part') + (depth ? ' hier-child' : '');
  row.dataset.key = key; row.dataset.asmId = a.id; row.dataset.depth = String(depth);
  row.style.paddingLeft = (4 + depth * 14) + 'px';
  const chev = document.createElement('span');
  chev.className = 'hier-chev' + (kids.length ? '' : ' empty');
  chev.textContent = kids.length ? (hier.collapsed[key] ? '▸' : '▾') : '';
  if (kids.length) chev.onclick = (e) => { e.stopPropagation(); if (hier.collapsed[key]) delete hier.collapsed[key]; else hier.collapsed[key] = true; hierSave(); renderPartsList(); };
  const icon = document.createElement('span'); icon.className = 'asm-icon'; icon.textContent = '▣';
  const nm = document.createElement('span'); nm.className = 'part-name asm-name'; nm.textContent = a.name; nm.title = a.name; // CC-102: full name on hover
  nm.ondblclick = (e) => { e.stopPropagation(); hierStartAsmRename(a, nm); };
  row.append(chev, icon, nm);
  if (kids.length) { const cnt = document.createElement('span'); cnt.className = 'hier-count'; cnt.textContent = String(hierDescendants(key).filter(k => !isAsmKey(k)).length); cnt.title = 'Subparts'; row.appendChild(cnt); }
  // CC-122: no inline rename/delete buttons in Parts tree rows; Rename + Delete live in the right-click menu (and double-click / Delete key)
  const vis = document.createElement('button'); vis.className = 'part-icon-btn';
  const shown = hierNodeShown(key);
  vis.title = (shown ? 'Hide ' : 'Show ') + (depth ? 'subpart' : 'part'); vis.textContent = shown ? '👁' : '🚫';
  vis.onclick = (e) => { e.stopPropagation(); hierToggleEye(key); };
  row.append(vis);
  row.onclick = () => hierSelectGroup(key);
  hierMakeDraggable(row, key);
  hierMakeDropTarget(row, key);
  row.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); openTreeContextMenu(e.clientX, e.clientY, key); });
  return row;
}

function hierTopZone(where) {
  const z = document.createElement('div');
  z.className = 'hier-top-zone'; z.dataset.where = where;
  z.textContent = '⤒ Drop here to move to Top Level';
  z.addEventListener('dragover', (e) => { if (!hierDragKey) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; z.classList.add('hier-drop-target'); });
  z.addEventListener('dragleave', () => z.classList.remove('hier-drop-target'));
  z.addEventListener('drop', (e) => {
    if (!hierDragKey) return; e.preventDefault(); e.stopPropagation();
    const src = hierDragKey; hierDragKey = null; z.classList.remove('hier-drop-target');
    hierSetParent(src, null); showToast('Moved ' + hierName(src) + ' to Top Level');
  });
  return z;
}

function hierAfterRender() {
  const rows = new Map();
  partsListEl.querySelectorAll('.part-row[data-key]').forEach(r => rows.set(r.dataset.key, r));
  const frag = document.createDocumentFragment();
  const walk = (parentKey) => {
    for (const c of hierChildren(parentKey)) {
      if (isAsmKey(c)) frag.appendChild(hierAsmRow(c));
      else if (rows.has(c)) frag.appendChild(rows.get(c));
      if (!hier.collapsed[c]) walk(c);
    }
  };
  partsListEl.innerHTML = '';
  walk(null);
  partsListEl.appendChild(frag);
  partsListEl.insertBefore(hierTopZone('top'), partsListEl.firstChild);
  partsListEl.appendChild(hierTopZone('bottom'));
  if (!partsListEl.querySelector('.part-row')) {
    const e = document.createElement('div'); e.className = 'parts-empty'; e.textContent = 'No parts yet';
    partsListEl.insertBefore(e, partsListEl.lastChild);
  }
  if (window.ChipCADInteract) window.ChipCADInteract.decoratePartsTree(partsListEl);
}

function openTreeContextMenu(x, y, key) {
  closePartContextMenu();
  if (key === null) {
    const menu = document.createElement('div'); menu.className = 'ctx-menu tree-ctx-menu';
    const topItems = [['New Top-Level Part', () => hierNewAssembly(null)], ['Auto-Detect Doors & Drawers', () => window.ChipCADInteract?.autoDetectDoorsAndDrawers()], ['Show All', () => hierShowAll()]];
    if (isoState.active) topItems.unshift(['Unisolate', () => isoUnisolate()]);
    for (const [label, fn] of topItems) {
      const b = document.createElement('button'); b.textContent = label; b.onclick = (e) => { e.stopPropagation(); closePartContextMenu(); fn(); }; menu.appendChild(b);
    }
    document.body.appendChild(menu); menu.style.left = x + 'px'; menu.style.top = y + 'px'; ctxMenuEl = menu;
    return;
  }
  const menu = document.createElement('div');
  menu.className = 'ctx-menu tree-ctx-menu';
  menu.dataset.key = key;
  const addItem = (label, fn, cls) => {
    const b = document.createElement('button'); b.textContent = label; if (cls) b.className = cls;
    b.onclick = (e) => { e.stopPropagation(); closePartContextMenu(); fn(); };
    menu.appendChild(b);
  };
  if (isoState.active) addItem('Unisolate', () => isoUnisolate(), 'unisolate-item');
  const nested = !!hier.parents[key];
  const part = hierPartOf(key);
  if (part && isLinkedReplica(part)) addItem('Make Unique (Linked ×' + replicaCount(part) + ')', () => makePartUnique(part.id));
  addItem('New Subpart', () => hierNewAssembly(key));
  addItem('New Top-Level Part', () => hierNewAssembly(null));
  addItem('Group into Parent Part', () => hierGroupSelectedParts());
  if (nested) addItem('Move to Top Level', () => { hierSetParent(key, null); showToast('Moved ' + hierName(key) + ' to Top Level'); });
  addItem('Isolate', () => hierIsolate(key));
  addItem('Show All', () => hierShowAll());
  addItem('Select All Subparts', () => hierSelectGroup(key));
  addItem('Motion / Joint…', () => window.ChipCADInteract?.focusMotionForKey(key));
  addItem('Auto-Detect Doors & Drawers', () => window.ChipCADInteract?.autoDetectDoorsAndDrawers());
  addItem('Rename', () => {
    if (part) {
      selectedPartId = part.id; renderPartsList();
      const row = partsListEl.querySelector('.part-row[data-part-id="' + part.id + '"] .part-name');
      if (row) startInlinePartRename(part, row);
    } else {
      const a = hierAsm(key);
      const row = partsListEl.querySelector('.asm-row[data-key="' + key + '"] .part-name');
      if (a && row) hierStartAsmRename(a, row);
    }
  });
  addItem(isAsmKey(key) ? (nested ? 'Delete Subpart' : 'Delete Part') : 'Delete', () => {
    cc112RequestDelete(key); // CC-112
  }, 'danger');
  document.body.appendChild(menu);
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = Math.min(x, window.innerWidth - w - 6) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - h - 6) + 'px';
  ctxMenuEl = menu;
}

function hierInitHeaderButton() {
  const hdr = document.querySelector('.sidebar .panel-header');
  if (!hdr || document.getElementById('btn-new-assembly')) return;
  const b = document.createElement('button');
  b.id = 'btn-new-assembly'; b.className = 'hier-add-asm'; b.type = 'button';
  b.textContent = '+ Part'; b.title = 'New top-level part — drag subparts into it';
  b.onclick = (e) => { e.stopPropagation(); hierNewAssembly(null); };
  const badge = document.getElementById('part-count');
  hdr.insertBefore(b, badge);
  partsListEl.addEventListener('dblclick', (e) => {
    const nameEl = e.target.closest('.part-name');
    const row = e.target.closest('.part-row[data-part-id]');
    if (!nameEl || !row) return;
    const part = appState?.parts.find((p) => p.id === row.dataset.partId);
    if (!part) return;
    e.preventDefault();
    e.stopPropagation();
    startInlinePartRename(part, nameEl);
  });
  partsListEl.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.part-row')) return;
    e.preventDefault(); openTreeContextMenu(e.clientX, e.clientY, null);
  });
}

function renderPartsList() {
  if (typeof syncFitButtonTitle === 'function') syncFitButtonTitle();
  if (!appState) return;
  partCountEl.textContent = String(appState.parts.length);
  partsListEl.innerHTML = '';

  const hierOrder = hierVisibleOrder();
  for (const part of hierOrder) {
    const row = document.createElement('div');
    row.className = 'part-row'
      + (part.id === selectedPartId ? ' selected' : '')
      + (!part.visible ? ' hidden-part' : '');

    const swatch = document.createElement('span');
    swatch.className = 'part-swatch';
    if (prefs.displayMode === 'materials' && part.material && materialPreviewDataUrls.has(part.material)) {
      swatch.style.backgroundImage = `url(${materialPreviewDataUrls.get(part.material)})`;
      swatch.style.backgroundSize = 'cover';
    } else {
      swatch.style.background = part.color || NEUTRAL_GRAY;
    }

    const nameSpan = document.createElement('span');
    nameSpan.className = 'part-name';
    nameSpan.textContent = part.name;
    nameSpan.title = part.name; // CC-102: full name on hover
    nameSpan.ondblclick = (e) => {
      e.stopPropagation();
      startInlinePartRename(part, nameSpan);
    };

    // CC-122: inline rename pencil + delete × removed from Parts tree rows (Rename/Delete via right-click menu, double-click, Delete key)

    const visBtn = document.createElement('button');
    visBtn.className = 'part-icon-btn';
    visBtn.title = part.visible ? 'Hide part' : 'Show part';
    visBtn.textContent = part.visible ? '👁' : '🚫';
    visBtn.onclick = (e) => {
      e.stopPropagation();
      cc160ToggleSinglePartVisible(part.id);
    };

    row.onclick = (e) => {
      hierSelectedAsmKey = null;
      if (cc124TreeMultiClick(e, part.id)) return; // CC-124: Shift/Ctrl/Cmd+click adds/toggles parts
      cc124TreeAnchor = part.id;
      if (hierChildren(pk(part.id)).length) {
        hierSelectGroup(pk(part.id));
        return;
      }
      hierGroupSel = new Set();
      selectedPartId = part.id;
      // Keep the row node alive so a double-click can open rename.
      partsListEl.querySelectorAll('.part-row').forEach((r) => r.classList.toggle('selected', r.dataset.partId === part.id));
      renderInspector();
      rebuildScene();
    };

    row.dataset.partId = part.id;
    if (isLinkedReplica(part)) {
      const lb = document.createElement('span');
      lb.className = 'linked-badge';
      lb.textContent = `Linked ×${replicaCount(part)}`;
      lb.title = 'Linked replica — geometry edits sync to all linked replicas';
      nameSpan.after(lb);
      const uq = document.createElement('button');
      uq.className = 'part-icon-btn uniq';
      uq.title = 'Make Unique (unlink this replica)';
      uq.textContent = '◇';
      uq.onclick = (e) => { e.stopPropagation(); makePartUnique(part.id); };
      row.append(swatch, nameSpan, lb, uq, visBtn);
    } else {
      row.append(swatch, nameSpan, visBtn);
    }
    hierDecoratePartRow(row, part);
    partsListEl.appendChild(row);
  }
  hierAfterRender();
}


// ---- CC-74: Visual Material Swatch Picker (Inspector) ----
const matSwatchUrlCache = new Map();

function materialSwatchUrl(matId, partColor) {
  const key = matId ? matId : '__none__' + (partColor || '');
  if (matSwatchUrlCache.has(key)) return matSwatchUrlCache.get(key);
  const W = 96, H = 64;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const def = matId ? MATERIAL_DEFS.find(m => m.id === matId) : null;
  if (!def) {
    ctx.fillStyle = partColor || '#4f86c6';
    ctx.fillRect(0, 0, W, H);
  } else if (def.kind === 'acrylic') {
    // checkerboard showing through translucent acrylic
    const s = 8;
    for (let y = 0; y < H; y += s) for (let x = 0; x < W; x += s) {
      ctx.fillStyle = ((x / s + y / s) % 2 === 0) ? '#f1f5f9' : '#94a3b8';
      ctx.fillRect(x, y, s, s);
    }
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, 'rgba(238,249,255,0.62)');
    g.addColorStop(0.5, 'rgba(170,220,245,0.5)');
    g.addColorStop(1, 'rgba(230,247,255,0.6)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    // glossy reflection streak
    ctx.save();
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(W * 0.12, 0); ctx.lineTo(W * 0.30, 0); ctx.lineTo(W * 0.10, H); ctx.lineTo(-W * 0.08, H);
    ctx.closePath(); ctx.fill();
    ctx.globalAlpha = 0.35;
    ctx.beginPath();
    ctx.moveTo(W * 0.36, 0); ctx.lineTo(W * 0.42, 0); ctx.lineTo(W * 0.22, H); ctx.lineTo(W * 0.16, H);
    ctx.closePath(); ctx.fill();
    ctx.restore();
  } else {
    // draw the same procedural texture the 3D material uses
    buildProceduralTexture(def);
    const src = materialPreviewDataUrls.get(def.id);
    // synchronous: use the cached canvas-less data url via an offscreen redraw is async; instead re-render pattern below
    ctx.fillStyle = def.base;
    ctx.fillRect(0, 0, W, H);
    if (def.kind === 'wood') {
      const k = H / 256 * 1.6;
      for (let y = 0; y < H; y += 2) {
        const yy0 = y / k;
        const wave = Math.sin(yy0 * 0.09) * 10 + Math.sin(yy0 * 0.03) * 18;
        ctx.strokeStyle = def.grain;
        ctx.globalAlpha = 0.14 + 0.14 * Math.abs(Math.sin(yy0 * 0.21));
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        for (let x = 0; x <= W; x += 8) {
          const yy = y + Math.sin((x / k + wave) * 0.04) * 3.5 * k;
          if (x === 0) ctx.moveTo(x, yy); else ctx.lineTo(x, yy);
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      if (def.id === 'plywood') {
        // plywood edge hints: a couple of slightly darker lamination bands along the bottom
        ctx.globalAlpha = 0.25; ctx.fillStyle = def.grain;
        ctx.fillRect(0, H - 5, W, 1.5); ctx.fillRect(0, H - 2, W, 1);
        ctx.globalAlpha = 1;
      }
    } else if (def.kind === 'metal') {
      for (let y = 0; y < H; y += 1) {
        ctx.fillStyle = y % 2 === 0 ? def.grain : '#ffffff';
        ctx.globalAlpha = 0.08 + (Math.sin(y * 2.3) * 0.5 + 0.5) * 0.10;
        ctx.fillRect(0, y, W, 1);
      }
      ctx.globalAlpha = 1;
      // brushed sheen band
      const g = ctx.createLinearGradient(0, 0, W, 0);
      g.addColorStop(0, 'rgba(255,255,255,0)');
      g.addColorStop(0.38, 'rgba(255,255,255,0.38)');
      g.addColorStop(0.55, 'rgba(255,255,255,0.05)');
      g.addColorStop(0.8, 'rgba(0,0,0,0.12)');
      g.addColorStop(1, 'rgba(255,255,255,0.1)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    } else if (def.kind === 'speckle') {
      for (let i = 0; i < 900; i++) {
        const x = (i * 37) % W, y = (i * 61) % H;
        ctx.fillStyle = i % 3 === 0 ? def.grain : '#d2ba96';
        ctx.globalAlpha = 0.3;
        ctx.fillRect(x, y, 1.5, 1.5);
      }
      ctx.globalAlpha = 1;
    } else {
      // matte satin plastic
      const g = ctx.createLinearGradient(0, 0, W * 0.6, H);
      g.addColorStop(0, 'rgba(255,255,255,0.16)');
      g.addColorStop(0.5, 'rgba(255,255,255,0.04)');
      g.addColorStop(1, 'rgba(0,0,0,0.25)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }
    void src;
  }
  // subtle inner shading so every tile reads as a physical sample
  const sh = ctx.createLinearGradient(0, 0, 0, H);
  sh.addColorStop(0, 'rgba(255,255,255,0.14)');
  sh.addColorStop(1, 'rgba(0,0,0,0.14)');
  ctx.fillStyle = sh;
  ctx.fillRect(0, 0, W, H);
  const url = c.toDataURL('image/png');
  matSwatchUrlCache.set(key, url);
  return url;
}

const matPicker = { pop: null, trigger: null, partId: null, orig: null, hoverId: undefined, committed: false };

function matPickerPart() {
  return appState?.parts.find(p => p.id === matPicker.partId) || null;
}

function matPickerSetMesh(partId, materialId, forceMaterialsMode) {
  const entry = partMeshes.get(partId);
  const part = appState?.parts.find(p => p.id === partId);
  if (!entry || !entry.mesh || !part) return;
  const fake = Object.assign({}, part, { material: materialId || null });
  const prevMode = prefs.displayMode;
  if (forceMaterialsMode) prefs.displayMode = materialId ? 'materials' : 'colors';
  let nm;
  try { nm = makePartMaterial(fake); } finally { prefs.displayMode = prevMode; }
  const old = entry.mesh.material;
  entry.mesh.material = nm;
  if (old && old.dispose) old.dispose();
}

function matPickerPreview(matId) {
  if (!matPicker.pop) return;
  if (matPicker.hoverId === matId) return;
  matPicker.hoverId = matId;
  // preview exactly what applying would show: a material switches the viewport to Materials mode
  matPickerSetMesh(matPicker.partId, matId, !!matId);
}

function matPickerRestore() {
  if (!matPicker.orig) return;
  const entry = partMeshes.get(matPicker.partId);
  const part = matPickerPart();
  if (!entry || !entry.mesh || !part) return;
  matPickerSetMesh(matPicker.partId, part.material || null, false);
  matPicker.hoverId = undefined;
}

function closeMaterialPicker(restore = true) {
  if (!matPicker.pop) return;
  if (restore && !matPicker.committed) matPickerRestore();
  matPicker.pop.remove();
  document.removeEventListener('pointerdown', matPickerOutside, true);
  document.removeEventListener('keydown', matPickerKey, true);
  window.removeEventListener('resize', matPickerReposition);
  if (matPicker.trigger) {
    matPicker.trigger.setAttribute('aria-expanded', 'false');
    matPicker.trigger.classList.remove('open');
  }
  matPicker.pop = null;
  matPicker.orig = null;
  matPicker.hoverId = undefined;
}

function matPickerOutside(e) {
  if (!matPicker.pop) return;
  if (matPicker.pop.contains(e.target) || (matPicker.trigger && matPicker.trigger.contains(e.target))) return;
  closeMaterialPicker(true);
}

function matPickerKey(e) {
  if (!matPicker.pop) return;
  if (e.key === 'Escape') {
    e.preventDefault(); e.stopPropagation();
    const t = matPicker.trigger;
    closeMaterialPicker(true);
    t?.focus?.();
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
    const items = Array.from(matPicker.pop.querySelectorAll('.insp-mat-card'));
    let i = items.indexOf(document.activeElement);
    const d = (e.key === 'ArrowDown') ? 2 : (e.key === 'ArrowUp') ? -2 : (e.key === 'ArrowRight') ? 1 : -1;
    i = Math.max(0, Math.min(items.length - 1, (i < 0 ? 0 : i + d)));
    items[i]?.focus();
    e.preventDefault(); e.stopPropagation();
  } else if (e.key === 'Enter' || e.key === ' ') {
    if (document.activeElement?.classList?.contains('insp-mat-card')) {
      e.preventDefault(); e.stopPropagation();
      document.activeElement.click();
    }
  }
}

function matPickerReposition() {
  const pop = matPicker.pop, trig = matPicker.trigger;
  if (!pop || !trig || !trig.isConnected) { closeMaterialPicker(true); return; }
  const r = trig.getBoundingClientRect();
  const pw = pop.offsetWidth, ph = pop.offsetHeight;
  let left = r.right - pw;
  if (left < 8) left = 8;
  if (left + pw > window.innerWidth - 8) left = window.innerWidth - pw - 8;
  let top = r.bottom + 5;
  if (top + ph > window.innerHeight - 8) top = Math.max(8, r.top - ph - 5);
  pop.style.left = Math.round(left) + 'px';
  pop.style.top = Math.round(top) + 'px';
}

async function applyInspectorMaterial(partId, val) {
  if (val && prefs.displayMode !== 'materials') {
    prefs.displayMode = 'materials';
    savePrefs();
    syncPrefsUi();
  }
  await apiCall('/api/parts/' + partId, { method: 'PATCH', body: { material: val } });
}

function openMaterialPicker(trigger, part) {
  if (matPicker.pop) { closeMaterialPicker(true); return; }
  const pop = document.createElement('div');
  pop.id = 'insp-mat-popover';
  pop.className = 'insp-mat-popover';
  pop.setAttribute('role', 'listbox');
  pop.setAttribute('aria-label', 'Part material');
  const items = [{ id: '', name: 'None (use color)' }].concat(MATERIAL_DEFS.map(m => ({ id: m.id, name: m.name })));
  const cur = part.material || '';
  pop.innerHTML = '<div class="insp-mat-pop-head">Material</div><div class="insp-mat-grid">' + items.map(it => {
    const active = it.id === cur;
    return '<button type="button" class="insp-mat-card' + (active ? ' active' : '') + '" role="option" aria-selected="' + active + '" data-mat="' + it.id + '" title="' + escapeHtml(it.name) + '">'
      + '<span class="insp-mat-tile" style="background-image:url(' + materialSwatchUrl(it.id || null, part.color || '#4f86c6') + ')"></span>'
      + '<span class="insp-mat-card-name">' + escapeHtml(it.name) + '</span>'
      + (active ? '<span class="insp-mat-check" aria-hidden="true">✓</span>' : '')
      + '</button>';
  }).join('') + '</div><div class="insp-mat-pop-foot">Hover to preview · click to apply</div>';
  document.body.appendChild(pop);
  matPicker.pop = pop;
  matPicker.trigger = trigger;
  matPicker.partId = part.id;
  matPicker.orig = { material: part.material || null, displayMode: prefs.displayMode };
  matPicker.hoverId = undefined;
  matPicker.committed = false;
  trigger.setAttribute('aria-expanded', 'true');
  trigger.classList.add('open');

  for (const card of pop.querySelectorAll('.insp-mat-card')) {
    const id = card.dataset.mat || null;
    card.addEventListener('pointerenter', () => matPickerPreview(id));
    card.addEventListener('focus', () => matPickerPreview(id));
    card.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      matPicker.committed = true;
      const pid = matPicker.partId;
      closeMaterialPicker(false);
      applyInspectorMaterial(pid, id);
    });
  }
  // leaving the grid (but staying in popover padding) restores the original look
  pop.querySelector('.insp-mat-grid').addEventListener('pointerleave', () => {
    if (matPicker.pop && !matPicker.committed) matPickerRestore();
  });
  pop.addEventListener('pointerleave', () => {
    if (matPicker.pop && !matPicker.committed) matPickerRestore();
  });

  matPickerReposition();
  setTimeout(() => {
    document.addEventListener('pointerdown', matPickerOutside, true);
    document.addEventListener('keydown', matPickerKey, true);
    window.addEventListener('resize', matPickerReposition);
  }, 0);
}

function wireMaterialPicker(part) {
  const trig = document.getElementById('insp-material');
  if (!trig) return;
  trig.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    openMaterialPicker(trig, appState.parts.find(p => p.id === part.id) || part);
  });
  trig.addEventListener('keydown', (e) => {
    if ((e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') && !matPicker.pop) {
      e.preventDefault();
      openMaterialPicker(trig, appState.parts.find(p => p.id === part.id) || part);
      matPicker.pop?.querySelector('.insp-mat-card.active')?.focus();
    }
  });
}

function renderInspector() {
  if (typeof matPicker !== 'undefined' && matPicker.pop) closeMaterialPicker(true);
  dimsPopoverSyncBeforeRender();
  const prevActive = document.activeElement;
  let restoreInspSel = null;
  if (prevActive && inspectorEl && inspectorEl.contains(prevActive) && prevActive.tagName === 'INPUT') {
    if (prevActive.dataset?.dim) restoreInspSel = `[data-dim="${prevActive.dataset.dim}"]`;
    else if (prevActive.dataset?.step && prevActive.dataset?.field) restoreInspSel = `.step-inp[data-step="${prevActive.dataset.step}"][data-field="${prevActive.dataset.field}"]`;
    else if (prevActive.id) restoreInspSel = `#${prevActive.id}`;
  }
  const part = appState?.parts.find(p => p.id === selectedPartId);
  if (window.ChipCADHistory) window.ChipCADHistory.onSelectionMaybeChanged();
  // CC-125: multi-part selection summary (box select)
  const cc125Multi = (hierGroupSel && hierGroupSel.size > 1)
    ? [...hierGroupSel].map(id => appState?.parts.find(p => p.id === id)).filter(Boolean) : [];
  if (!part) {
    closeDimsPopover();
    const sketchHtml = window.ChipCADSketchSelect && window.ChipCADSketchSelect.hasSelection()
      ? window.ChipCADSketchSelect.inspectorHtml()
      : '<div class="empty-inspector">Select a part to inspect or edit dimensions.</div>';
    inspectorEl.innerHTML = sketchHtml + '<div id="insp-motion-root"></div>';
    if (window.ChipCADSketchSelect && window.ChipCADSketchSelect.hasSelection()) window.ChipCADSketchSelect.bindInspector();
    if (window.ChipCADInteract) window.ChipCADInteract.renderInspectorSection(document.getElementById('insp-motion-root'));
    return;
  }

  const u = prefs.units;
  const dx = part.bbox_max[0] - part.bbox_min[0];
  const dy = part.bbox_max[1] - part.bbox_min[1];
  const dz = part.bbox_max[2] - part.bbox_min[2];

  let baseHtml = '';
  let cc125SummaryHtml = '';
  if (cc125Multi.length > 1) {
    const esc = (t) => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const refGroup = cc125Multi[0] && cc125Multi[0].reference_group;
    const allSameRef = !!(refGroup && cc125Multi.every(p => p.is_reference && p.reference_group === refGroup));
    if (allSameRef) {
      const name = referencePartDisplayName(cc125Multi);
      cc125SummaryHtml = `<div class="cc125-multi-summary cc125-ref-summary"><b>Reference Part · ${esc(name)} (${cc125Multi.length} subparts)</b><span class="cc-ref-badge">REF</span></div>`;
    } else {
      cc125SummaryHtml = `<div class="cc125-multi-summary"><b>${cc125Multi.length} parts selected</b>${cc125Multi.map(p => esc(p.name)).join(', ')}<br><span style="opacity:.75">Shown together in the viewport and Parts tree. Shift/Ctrl + box adds to the selection.</span></div>`;
    }
  }
  if (part.base.kind === 'box' || part.base.kind === 'cylinder') {
    // CC-118: compact single-line size summary; the full dimension inputs live in a floating pop-out editor
    const isCyl = part.base.kind === 'cylinder';
    const sizeTxt = isCyl
      ? `\u00d8 ${fmtLenUnit(part.base.diameter)} \u00d7 ${fmtLenUnit(part.base.height)}`
      : `${fmtLenUnit(part.base.width)} \u00d7 ${fmtLenUnit(part.base.depth)} \u00d7 ${fmtLenUnit(part.base.height)}`;
    const kindLbl = isCyl ? 'Cylinder dimensions' : 'Box dimensions';
    baseHtml = `
      <div class="insp-section insp-dims-compact" id="insp-dims-section">
        <button type="button" id="insp-dims-summary" class="insp-dims-summary" aria-haspopup="dialog" aria-expanded="${dimsPopover.pop ? 'true' : 'false'}" title="${kindLbl} (${u}) \u2014 click to edit size and origin">
          <span class="insp-dims-sum-label">Size</span>
          <span class="insp-dims-sum-value" id="insp-dims-sum-value">${sizeTxt}</span>
          <span class="insp-dims-sum-edit" aria-hidden="true">\u270e</span>
        </button>
      </div>`;
  } else if (part.base.kind === 'sketch_extrude') {
    baseHtml = `
      <div class="insp-section">
        <div class="insp-title"><span>Extruded Sketch</span></div>
        <div class="stat-row"><span>Extrude</span><span>${fmtLenUnit(part.base.distance)}</span></div>
      </div>`;
  } else {
    baseHtml = `
      <div class="insp-section">
        <div class="insp-title"><span>Solid Source</span></div>
        <div class="stat-row"><span>File</span><span>${escapeHtml(part.base.source_name || 'STEP')}</span></div>
      </div>`;
  }

  let stepsHtml = '';
  if (part.history_enabled) {
    {
      const stepCards = part.steps.map(st => {
        if (st.kind === 'push_pull') {
          return `
            <div class="step-card" data-step-id="${st.id}">
              <div class="step-head">
                <span class="step-name">Push/Pull (${normalLabel(st.normal)})</span>
                <button class="step-del" data-del-step="${st.id}" title="Delete step">×</button>
              </div>
              <div class="step-fields">
                <div class="dim-field"><label>Dist (${u})</label><input class="dim-input step-inp" data-step="${st.id}" data-field="distance" type="text" inputmode="decimal" value="${fmtLen(st.distance)}"/></div>
              </div>
            </div>`;
        } else if (st.kind === 'sketch_extrude') {
          const lbl = st.is_cut ? (st.through ? 'Sketch Cut (Thru)' : 'Sketch Cut') : 'Sketch Join';
          return `
            <div class="step-card" data-step-id="${st.id}">
              <div class="step-head">
                <span class="step-name">${lbl} (${st.shape.kind})</span>
                <button class="step-del" data-del-step="${st.id}" title="Delete step">×</button>
              </div>
              <div class="step-fields">
                <div class="dim-field"><label>Dist (${u})</label><input class="dim-input step-inp" data-step="${st.id}" data-field="distance" type="text" inputmode="decimal" value="${fmtLen(st.distance)}" ${st.through ? 'disabled' : ''}/></div>
              </div>
            </div>`;
        } else if (st.kind === 'transform') {
          const txt = Math.abs(st.rotate_angle_deg) > 0.01 ? `Rotate ${st.rotate_angle_deg.toFixed(1)}°` : `Move [${fmtLen(st.dx)}, ${fmtLen(st.dy)}, ${fmtLen(st.dz)}]`;
          return `
            <div class="step-card" data-step-id="${st.id}">
              <div class="step-head">
                <span class="step-name">${txt}</span>
                <button class="step-del" data-del-step="${st.id}" title="Delete step">×</button>
              </div>
            </div>`;
        } else if (st.kind === 'cut_hole') {
          return `
            <div class="step-card" data-step-id="${st.id}">
              <div class="step-head">
                <span class="step-name">Round Hole (${normalLabel(st.normal)})</span>
                <button class="step-del" data-del-step="${st.id}" title="Delete step">×</button>
              </div>
              <div class="step-fields">
                <div class="dim-field"><label>Dia (${u})</label><input class="dim-input step-inp" data-step="${st.id}" data-field="diameter" type="text" inputmode="decimal" value="${fmtLen(st.diameter)}"/></div>
                <div class="dim-field"><label>${st.through ? 'Through' : `Depth (${u})`}</label><input class="dim-input step-inp" data-step="${st.id}" data-field="depth" type="text" inputmode="decimal" value="${fmtLen(st.depth)}" ${st.through ? 'disabled' : ''}/></div>
              </div>
            </div>`;
        } else if (st.kind === 'shell') {
          return `
            <div class="step-card" data-step-id="${st.id}">
              <div class="step-head">
                <span class="step-name">Shell (${fmtLenUnit(st.thickness)})</span>
                <button class="step-del" data-del-step="${st.id}" title="Delete step">×</button>
              </div>
            </div>`;
        } else if (st.kind === 'cut_rect') {
          return `
            <div class="step-card" data-step-id="${st.id}">
              <div class="step-head">
                <span class="step-name">Rect Pocket (${normalLabel(st.normal)})</span>
                <button class="step-del" data-del-step="${st.id}" title="Delete step">×</button>
              </div>
              <div class="step-fields">
                <div class="dim-field"><label>W (${u})</label><input class="dim-input step-inp" data-step="${st.id}" data-field="width" type="text" inputmode="decimal" value="${fmtLen(st.width)}"/></div>
                <div class="dim-field"><label>H (${u})</label><input class="dim-input step-inp" data-step="${st.id}" data-field="height" type="text" inputmode="decimal" value="${fmtLen(st.height)}"/></div>
              </div>
            </div>`;
        } else {
          return `
            <div class="step-card" data-step-id="${st.id}">
              <div class="step-head">
                <span class="step-name">${escapeHtml(st.kind || 'Feature')}</span>
                <button class="step-del" data-del-step="${st.id}" title="Delete step">×</button>
              </div>
            </div>`;
        }
      });
      stepsHtml = window.ChipCADHistory ? window.ChipCADHistory.renderSteps(part, stepCards) : stepCards.join('');
    }
  } else {
    stepsHtml = window.ChipCADHistory ? window.ChipCADHistory.renderSteps(part, []) : '<div style="font-size:11.5px;color:#64748b">Direct solid mode (history off).</div>';
  }


  inspectorEl.innerHTML = cc125SummaryHtml + `
    <div class="insp-section">
      <div class="insp-title"><span>Selected Part</span></div>
      <input id="insp-name" class="insp-name-input" value="${escapeHtml(part.name)}" />
      ${isLinkedReplica(part) ? `<div class="insp-linked-row" style="margin-top:6px;display:flex;align-items:center"><span class="linked-badge">Linked ×${replicaCount(part)}</span><button id="insp-make-unique" class="make-unique-btn" title="Unlink this replica so edits only affect it">Make Unique</button></div>` : ''}
      <div class="insp-mat-row">
        <input id="insp-color" type="color" value="${part.color || '#4f86c6'}" class="color-picker-inp" title="Part color" />
        ${(() => { const md = MATERIAL_DEFS.find(m => m.id === part.material); const mid = md ? md.id : null; const mname = md ? md.name : 'None (use color)'; return `<button type="button" id="insp-material" class="insp-mat-trigger" data-mat="${mid || ''}" title="Part material: ${escapeHtml(mname)} — click to choose a material" aria-haspopup="listbox" aria-expanded="false"><span class="insp-mat-tile insp-mat-trigger-tile" style="background-image:url(${materialSwatchUrl(mid, part.color || '#4f86c6')})"></span><span class="insp-mat-trigger-name">${escapeHtml(mname)}</span><span class="insp-mat-chevron" aria-hidden="true"><svg viewBox="0 0 12 12" width="10" height="10"><path d="M2.5 4.5 L6 8 L9.5 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></span></button>`; })()}
      </div>
    </div>

    ${baseHtml}

    <div class="insp-section" id="hist-section">
      <div class="insp-title">
        <span>Part Steps</span>
        ${part.history_enabled ? `<button type="button" id="hist-sort-toggle" class="hist-sort-btn${(window.ChipCADHistory && window.ChipCADHistory.getStepsOrder && window.ChipCADHistory.getStepsOrder() === 'desc') ? ' desc' : ''}" title="${(window.ChipCADHistory && window.ChipCADHistory.getStepsOrder && window.ChipCADHistory.getStepsOrder() === 'desc') ? 'Showing newest steps first. Click to show oldest first.' : 'Showing oldest steps first. Click to show newest first.'}" aria-label="Toggle Part Steps display order">${(window.ChipCADHistory && window.ChipCADHistory.getStepsOrder && window.ChipCADHistory.getStepsOrder() === 'desc') ? '&#9660;' : '&#9650;'}</button>` : ''}
        <button id="btn-toggle-history" class="history-btn ${part.history_enabled ? 'hist-on' : 'hist-off'}" aria-pressed="${part.history_enabled ? 'true' : 'false'}" title="${part.history_enabled ? 'History is ON: every feature is recorded as an editable step. Click to turn history OFF (freezes this part into a plain solid and discards its recorded steps).' : 'History is OFF: this part is a plain frozen solid. Click to turn history ON so new features are recorded as editable steps.'}">
          <span class="hist-dot"></span>${part.history_enabled ? 'History: ON' : 'History: OFF'}
        </button>
      </div>
      ${stepsHtml}
    </div>

    <div id="insp-motion-root"></div>

    <div class="insp-section">
      <div class="insp-title"><span>Measurements</span></div>
      <div class="stat-row"><span>Size (W × D × H)</span><span>${fmtLen(dx)} × ${fmtLen(dy)} × ${fmtLen(dz)} ${u}</span></div>
      <div class="stat-row"><span>Volume</span><span>${fmtVol(part.volume)}</span></div>
      <div class="stat-row"><span>Faces</span><span>${part.face_count}</span></div>
      ${part.error ? `<div style="color:#dc2626;font-size:11.5px;margin-top:4px">${escapeHtml(part.error)}</div>` : ''}
    </div>
  `;

  const muBtn = document.getElementById('insp-make-unique');
  if (muBtn) muBtn.onclick = () => makePartUnique(part.id);
  const nameInput = document.getElementById('insp-name');
  const commitName = () => {
    const v = nameInput.value.trim();
    if (v && v !== part.name) apiCall(`/api/parts/${part.id}`, { method: 'PATCH', body: { name: v } });
  };
  nameInput.addEventListener('blur', commitName);
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameInput.blur(); });

  document.getElementById('insp-color').addEventListener('change', (e) => {
    apiCall(`/api/parts/${part.id}`, { method: 'PATCH', body: { color: e.target.value } });
  });
  wireMaterialPicker(part);
  cc141InjectGrainControl(); // CC-141

  wireDimsSummary(part);

  inspectorEl.querySelectorAll('.step-inp').forEach(inp => {
    inp.type = 'text';
    inp.inputMode = 'decimal';
    const applyStep = () => {
      const v = parseLenMm(inp.value);
      if (!Number.isFinite(v)) { showExprHint(inp, 'Invalid expression'); return; }
      clearExprHint(inp);
      apiCall(`/api/parts/${part.id}/steps/${inp.dataset.step}`, {
        method: 'PATCH',
        body: { [inp.dataset.field]: v },
      });
    };
    inp.addEventListener('change', applyStep);
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); applyStep(); }
      else if (e.key === 'Escape') { e.preventDefault(); inp.value = inp.dataset.exprOrig ?? inp.value; clearExprHint(inp); inp.blur(); }
    });
  });
  inspectorEl.querySelectorAll('[data-del-step]').forEach(btn => {
    btn.onclick = () => apiCall(`/api/parts/${part.id}/steps/${btn.dataset.delStep}`, { method: 'DELETE' });
  });

  if (window.ChipCADHistory) window.ChipCADHistory.wire(part);
  try { window.ChipCADHistoryOps?.renderSceneHistory?.(); } catch (_) {}
  if (window.ChipCADInteract) window.ChipCADInteract.renderInspectorSection(document.getElementById('insp-motion-root'));

  document.getElementById('btn-toggle-history').onclick = () => {
    apiCall(`/api/parts/${part.id}/freeze`, { method: 'POST', body: { history_enabled: !part.history_enabled } });
  };
  if (restoreInspSel) {
    const nextInp = inspectorEl.querySelector(restoreInspSel);
    if (nextInp && !nextInp.disabled) nextInp.focus({ preventScroll: true });
  }
  dimsPopoverSyncAfterRender(part);
}

// ---- CC-118: compact sidebar Size summary + floating dimensions pop-out editor ----
var dimsPopover = { pop: null, partId: null, kind: null, focusSel: null, focusRange: null };

function dimsFieldsHtml(part) {
  if (part.base.kind === 'box') {
    return `
      <div class="dim-grid cols-3">
        <div class="dim-field"><label>Width (X)</label><input class="dim-input" data-dim="width" type="text" inputmode="decimal" value="${fmtLen(part.base.width)}"/></div>
        <div class="dim-field"><label>Depth (Y)</label><input class="dim-input" data-dim="depth" type="text" inputmode="decimal" value="${fmtLen(part.base.depth)}"/></div>
        <div class="dim-field"><label>Height (Z)</label><input class="dim-input" data-dim="height" type="text" inputmode="decimal" value="${fmtLen(part.base.height)}"/></div>
      </div>
      <div class="dim-grid cols-3" style="margin-top:8px">
        <div class="dim-field"><label>Origin X</label><input class="dim-input" data-dim="ox" type="text" inputmode="decimal" value="${fmtLen(part.base.origin[0])}"/></div>
        <div class="dim-field"><label>Origin Y</label><input class="dim-input" data-dim="oy" type="text" inputmode="decimal" value="${fmtLen(part.base.origin[1])}"/></div>
        <div class="dim-field"><label>Origin Z</label><input class="dim-input" data-dim="oz" type="text" inputmode="decimal" value="${fmtLen(part.base.origin[2])}"/></div>
      </div>`;
  }
  return `
      <div class="dim-grid">
        <div class="dim-field"><label>Diameter</label><input class="dim-input" data-dim="diameter" type="text" inputmode="decimal" value="${fmtLen(part.base.diameter)}"/></div>
        <div class="dim-field"><label>Height (Z)</label><input class="dim-input" data-dim="height" type="text" inputmode="decimal" value="${fmtLen(part.base.height)}"/></div>
      </div>
      <div class="dim-grid cols-3" style="margin-top:8px">
        <div class="dim-field"><label>Origin X</label><input class="dim-input" data-dim="ox" type="text" inputmode="decimal" value="${fmtLen(part.base.origin[0])}"/></div>
        <div class="dim-field"><label>Origin Y</label><input class="dim-input" data-dim="oy" type="text" inputmode="decimal" value="${fmtLen(part.base.origin[1])}"/></div>
        <div class="dim-field"><label>Origin Z</label><input class="dim-input" data-dim="oz" type="text" inputmode="decimal" value="${fmtLen(part.base.origin[2])}"/></div>
      </div>`;
}

function dimsPopoverValues(part) {
  if (part.base.kind === 'box') return { width: part.base.width, depth: part.base.depth, height: part.base.height, ox: part.base.origin[0], oy: part.base.origin[1], oz: part.base.origin[2] };
  return { diameter: part.base.diameter, height: part.base.height, ox: part.base.origin[0], oy: part.base.origin[1], oz: part.base.origin[2] };
}

function makeDimsCommit(partId) {
  return () => {
    const dimRoot = dimsPopover.pop || inspectorEl;
    const cur = appState.parts.find(p => p.id === partId);
    if (!cur) return;
    const getVal = (k) => parseLenMm(dimRoot.querySelector(`[data-dim="${k}"]`)?.value);
    const ox = getVal('ox'), oy = getVal('oy'), oz = getVal('oz');
    if (cur.base.kind === 'box') {
      const width = getVal('width'), depth = getVal('depth'), height = getVal('height');
      if ([width, depth, height, ox, oy, oz].some(v => !Number.isFinite(v))) {
        dimRoot.querySelectorAll('[data-dim]').forEach(inp => { if (!Number.isFinite(parseLenMm(inp.value))) showExprHint(inp, 'Invalid expression'); });
        return;
      }
      apiCall(`/api/parts/${cur.id}`, { method: 'PATCH', body: { base: { kind: 'box', width, depth, height, origin: [ox, oy, oz] } } });
    } else if (cur.base.kind === 'cylinder') {
      const diameter = getVal('diameter'), height = getVal('height');
      if ([diameter, height, ox, oy, oz].some(v => !Number.isFinite(v))) {
        dimRoot.querySelectorAll('[data-dim]').forEach(inp => { if (!Number.isFinite(parseLenMm(inp.value))) showExprHint(inp, 'Invalid expression'); });
        return;
      }
      apiCall(`/api/parts/${cur.id}`, { method: 'PATCH', body: { base: { kind: 'cylinder', diameter, height, origin: [ox, oy, oz] } } });
    }
  };
}

function wireDimsPopoverInputs(pop) {
  const commit = makeDimsCommit(dimsPopover.partId);
  pop.querySelectorAll('[data-dim]').forEach(inp => {
    inp.addEventListener('change', commit);
    inp.type = 'text';
    inp.inputMode = 'decimal';
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      else if (e.key === 'Escape') { e.preventDefault(); inp.value = inp.dataset.exprOrig ?? inp.value; clearExprHint(inp); }
    });
  });
}

function closeDimsPopover(refocus = false) {
  if (!dimsPopover.pop) return;
  dimsPopover.pop.remove();
  dimsPopover.pop = null;
  dimsPopover.partId = null;
  dimsPopover.kind = null;
  document.removeEventListener('pointerdown', dimsPopoverOutside, true);
  document.removeEventListener('keydown', dimsPopoverKey, true);
  window.removeEventListener('resize', dimsPopoverReposition);
  const trig = document.getElementById('insp-dims-summary');
  if (trig) {
    trig.setAttribute('aria-expanded', 'false');
    trig.classList.remove('open');
    if (refocus) trig.focus({ preventScroll: true });
  }
}

function dimsPopoverOutside(e) {
  const pop = dimsPopover.pop;
  if (!pop) return;
  if (pop.contains(e.target)) return;
  if (e.target.closest && e.target.closest('#insp-dims-summary')) return; // the trigger toggles itself
  closeDimsPopover();
}

function dimsPopoverKey(e) {
  if (e.key === 'Escape' && dimsPopover.pop) {
    e.preventDefault(); e.stopPropagation();
    closeDimsPopover(true);
  }
}

function dimsPopoverReposition() {
  const pop = dimsPopover.pop;
  if (!pop) return;
  const trig = document.getElementById('insp-dims-summary');
  if (!trig) { closeDimsPopover(); return; }
  const sb = document.querySelector('.sidebar');
  const sr = (sb || trig).getBoundingClientRect();
  const tr = trig.getBoundingClientRect();
  const pw = pop.offsetWidth, ph = pop.offsetHeight;
  let left = sr.right + 8;
  if (left + pw > window.innerWidth - 8) left = Math.max(8, window.innerWidth - pw - 8);
  let top = tr.top - 6;
  if (top + ph > window.innerHeight - 8) top = window.innerHeight - ph - 8;
  if (top < 8) top = 8;
  pop.style.left = Math.round(left) + 'px';
  pop.style.top = Math.round(top) + 'px';
}

function fillDimsPopover(part, keepFocused) {
  const pop = dimsPopover.pop;
  if (!pop) return;
  const isCyl = part.base.kind === 'cylinder';
  const rebuild = dimsPopover.kind !== part.base.kind || dimsPopover.partId !== part.id || !pop.querySelector('[data-dim]');
  pop.querySelector('.dims-pop-title').textContent = `${isCyl ? 'Cylinder' : 'Box'} Dimensions (${prefs.units})`;
  pop.dataset.partId = String(part.id);
  dimsPopover.kind = part.base.kind;
  dimsPopover.partId = part.id;
  if (rebuild) {
    pop.querySelector('.dims-pop-body').innerHTML = dimsFieldsHtml(part);
    wireDimsPopoverInputs(pop);
  } else {
    const vals = dimsPopoverValues(part);
    pop.querySelectorAll('[data-dim]').forEach(inp => {
      if (keepFocused && document.activeElement === inp) return; // don't clobber what the user is typing
      const v = vals[inp.dataset.dim];
      if (v !== undefined) inp.value = fmtLen(v);
    });
  }
}

function openDimsPopover(part) {
  if (dimsPopover.pop) { closeDimsPopover(); return; }
  const pop = document.createElement('div');
  pop.id = 'insp-dims-popover';
  pop.className = 'insp-dims-popover';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Edit dimensions');
  pop.innerHTML = `<div class="dims-pop-head"><span class="dims-pop-title"></span><button type="button" class="dims-pop-close" title="Close (Esc)" aria-label="Close">\u00d7</button></div>
    <div class="dims-pop-body"></div>
    <div class="dims-pop-foot">Type a value, then Enter or Tab to apply</div>`;
  document.body.appendChild(pop);
  dimsPopover.pop = pop;
  dimsPopover.kind = null;
  dimsPopover.partId = null;
  fillDimsPopover(part, false);
  pop.querySelector('.dims-pop-close').addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); closeDimsPopover(true); });
  const trig = document.getElementById('insp-dims-summary');
  if (trig) { trig.setAttribute('aria-expanded', 'true'); trig.classList.add('open'); }
  dimsPopoverReposition();
  const first = pop.querySelector('[data-dim]');
  if (first) { first.focus({ preventScroll: true }); try { first.select(); } catch (e) {} }
  setTimeout(() => {
    if (!dimsPopover.pop) return;
    document.addEventListener('pointerdown', dimsPopoverOutside, true);
    document.addEventListener('keydown', dimsPopoverKey, true);
    window.addEventListener('resize', dimsPopoverReposition);
  }, 0);
}

function wireDimsSummary(part) {
  const trig = document.getElementById('insp-dims-summary');
  if (!trig) return;
  trig.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    const cur = appState.parts.find(p => p.id === part.id) || part;
    openDimsPopover(cur);
  });
}

function dimsPopoverSyncBeforeRender() {
  dimsPopover.focusSel = null;
  const a = document.activeElement;
  if (dimsPopover.pop && a && dimsPopover.pop.contains(a) && a.dataset?.dim) {
    dimsPopover.focusSel = `[data-dim="${a.dataset.dim}"]`;
    try { dimsPopover.focusRange = [a.selectionStart, a.selectionEnd]; } catch (e) { dimsPopover.focusRange = null; }
  }
}

function dimsPopoverSyncAfterRender(part) {
  if (!dimsPopover.pop) { dimsPopover.focusSel = null; return; }
  if (!part || (part.base.kind !== 'box' && part.base.kind !== 'cylinder')) { closeDimsPopover(); dimsPopover.focusSel = null; return; }
  fillDimsPopover(part, true);
  dimsPopoverReposition();
  const trig = document.getElementById('insp-dims-summary');
  if (trig) { trig.setAttribute('aria-expanded', 'true'); trig.classList.add('open'); }
  if (dimsPopover.focusSel) {
    const inp = dimsPopover.pop.querySelector(dimsPopover.focusSel);
    if (inp && document.activeElement !== inp) {
      inp.focus({ preventScroll: true });
      if (dimsPopover.focusRange && dimsPopover.focusRange[0] != null) {
        try { inp.setSelectionRange(dimsPopover.focusRange[0], dimsPopover.focusRange[1]); } catch (e) {}
      }
    }
  }
  dimsPopover.focusSel = null;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---- API Helper ----
async function apiCall(url, opts = {}) {
  try {
    const fetchOpts = { method: opts.method || 'GET', headers: { ...(opts.headers || {}) } };
    if (opts.body !== undefined) {
      fetchOpts.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
      if (!fetchOpts.headers['Content-Type']) fetchOpts.headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(url, fetchOpts);
    const data = await res.json();
    if (window.ChipCADMeshBin) {
      if (data.state) await window.ChipCADMeshBin.hydrateStateFromScene(data.state);
      else if (data.parts) await window.ChipCADMeshBin.hydrateStateFromScene(data);
    }
    if (!res.ok) {
      showToast(data.error || `Error ${res.status}`, true);
      return null;
    }
    if (data.state) {
      applyState(data.state, data.id || (data.ids && data.ids[0]) || null);
    } else if (data.parts) {
      applyState(data);
    }
    return data;
  } catch (err) {
    showToast(`Connection error: ${err.message}`, true);
    return null;
  }
}

function applyState(state, focusPartId = null) {
  if (window.ChipCADMeshBin) window.ChipCADMeshBin.hydrateState(state);
  if (window.ChipCADHistory) window.ChipCADHistory.clearRollback(false);
  const prevDimParts = snapshotPartsForDims();
  appState = state;
  // CC-153: Isolate is a temporary client-only view state (never written to the server), so a
  // server state refresh while isolated must not silently drop the isolation.
  if (isoState.active && isoState.keep && isoState.keep.size && Array.isArray(appState?.parts)) {
    const ids = new Set(appState.parts.map(p => p.id));
    if ([...isoState.keep].every(id => ids.has(id))) {
      for (const p of appState.parts) {
        if (isoState.keep.has(p.id)) p.visible = true;
        else if (isoState.context.has(p.id)) p.visible = false;
      }
    }
  }
  cc141HydrateGrain(); // CC-141
  const parametricDims = !!appState?.scene_meta?.v014?.parametricBindings;
  if (Array.isArray(appState?.scene_meta?.placedDims) && !(dimEditRec && dimEditRec.editing) && (placedDims.length === 0 || prevDimParts.size === 0 || parametricDims)) {
    hydratePlacedDims(appState.scene_meta.placedDims);
  } else {
    reconcileDimsForParts(prevDimParts);
  }
  if (appState?.scene_meta?.v014 && v014Ctrl) {
    v014Ctrl.loadMeta(appState.scene_meta.v014);
  }
  if (window.ChipCADTextLabels && window.ChipCADTextLabels.loadFromState) {
    try { window.ChipCADTextLabels.loadFromState(appState); } catch (_) {}
  }
  if (Array.isArray(appState?.scene_meta?.upToLinks)) {
    upToLinks = appState.scene_meta.upToLinks.map(l => ({ ...l }));
  }
  hierLoadFromState();
  if (window.ChipCADLayers && window.ChipCADLayers.onApplyState) window.ChipCADLayers.onApplyState(appState);
  if (window.ChipCADInteract) window.ChipCADInteract.syncFromState();
  if (focusPartId) {
    selectedPartId = focusPartId;
  } else if (!selectedPartId || !appState.parts.some(p => p.id === selectedPartId)) {
    selectedPartId = appState.parts[0]?.id || null;
  }
  // CC-89: Undo/Redo moved from the top toolbar into the File menu
  const fmUndo = document.getElementById('fm-undo');
  const fmRedo = document.getElementById('fm-redo');
  const healUndo = !!window.ChipCADSketchHeal?.canUndo?.();
  const healRedo = !!window.ChipCADSketchHeal?.canRedo?.();
  if (fmUndo) { fmUndo.disabled = !(appState.can_undo || healUndo); fmUndo.classList.toggle('fm-disabled', !(appState.can_undo || healUndo)); }
  if (fmRedo) { fmRedo.disabled = !(appState.can_redo || healRedo); fmRedo.classList.toggle('fm-disabled', !(appState.can_redo || healRedo)); }
  renderPartsList();
  renderInspector();
  rebuildScene();
  updateDimensionOverlays();
  // Empty sketch and dimension lists are omitted from the server JSON. A full
  // state response still has to clear the client copies, or Ctrl+Z leaves them on screen.
  const fullState = !!(state && Array.isArray(state.parts) && typeof state.can_undo === 'boolean');
  try {
    if (Array.isArray(state?.sketches)) hydrateDrawnSketches(state.sketches);
    else if (fullState) hydrateDrawnSketches([]);
    else window.ChipCADHistoryOps?.restoreSketches?.(state);
  } catch (_) {}
  const restoredDims = state?.scene_meta && Array.isArray(state.scene_meta.placedDims) ? state.scene_meta.placedDims : null;
  if (restoredDims) {
    try { hydratePlacedDims(restoredDims); } catch (_) {}
  } else if (fullState) {
    try { hydratePlacedDims([]); } catch (_) {}
  }
  selectedDimIds = new Set([...selectedDimIds].filter((id) => placedDims.some((d) => d.id === id)));
  try { refreshConstraintGlyphs(); } catch (_) {}
  if (Array.isArray(state?.scene_meta?.guides)) {
    try { hydrateGuides(state.scene_meta.guides); } catch (_) {}
  }
  try { renderDrawnSketches(); } catch (_) {}
  try { rebuildScene(); } catch (_) {}
  setTimeout(() => { try { window.ChipCADHistoryOps?.renderSceneHistory?.(); } catch (_) {} }, 0);
}

// ---- Prefs & Toolbar Wiring ----
function syncPrefsUi() {
  document.getElementById('mode-colors')?.classList.toggle('active', prefs.displayMode === 'colors');
  document.getElementById('mode-materials')?.classList.toggle('active', prefs.displayMode === 'materials');
  document.getElementById('toggle-grid')?.classList.toggle('active', prefs.showGrid);
  document.getElementById('toggle-edges')?.classList.toggle('active', prefs.showEdges);
  document.getElementById('toggle-axes')?.classList.toggle('active', prefs.showAxes !== false);
  document.getElementById('toggle-livedims')?.classList.toggle('active', !!prefs.showLiveDims);
  document.getElementById('toggle-autodims')?.classList.toggle('active', !!prefs.autoDims);
  const tips = document.getElementById('pref-selection-tips');
  if (tips) tips.checked = prefs.selectionTips !== false;
  document.getElementById('status-autodims')?.classList.toggle('active', !!prefs.autoDims);
  document.getElementById('status-livedims')?.classList.toggle('active', !!prefs.showLiveDims);
  document.getElementById('unit-mm')?.classList.toggle('active', prefs.units === 'mm');
  document.getElementById('unit-in')?.classList.toggle('active', prefs.units === 'in');
  syncNavUi();
  window.cc91SyncUnitsUi?.();

  document.querySelectorAll('.u-lbl').forEach(el => { el.textContent = prefs.units; });

  gridHelper.visible = prefs.showGrid;
  applyBackgroundBrightness();
  originAxes.visible = prefs.showAxes !== false;
  applyMouseButtons();

  if (statusMouseEl) statusMouseEl.textContent = navStatusText();

  rebuildScene();
  renderPartsList();
  renderInspector();
}

window.addEventListener('keyup', (e) => {
  if (e.key === 'Shift' && inferenceEngine) inferenceEngine.handleShiftKey(false);
});

function cancelActiveToolOp() {
  if (inferenceEngine) inferenceEngine.unlockAll();
  try { ensureInferenceEngine()?.clearWoken?.(); } catch (_) {}
  drawState = null;
  if (typeof cancelV013ToolState === 'function') cancelV013ToolState();
  if (typeof ppCancelDrag === 'function' && ppDrag) ppCancelDrag(false);
  if (moveState && moveState.stretch && moveState.stretchSnap && window.ChipCADSketchSelect && window.ChipCADSketchSelect.restoreSelectionSketches) {
    window.ChipCADSketchSelect.restoreSelectionSketches(moveState.stretchSnap);
    refreshSketchDimsAfterEdit(moveState.sketchIds || []);
  }
  resetMovePreview(); moveState = null;
  resetRotatePreview(); rotState = null;
  tapeState = null;
  dimState = null;
  clearGroup(toolPreviewGroup);
  setDragReadout(null);
  showSnapVisual(null);
  vcbBuffer = '';
  vcbPillEl.classList.add('hidden');
  if (typeof hudDims !== 'undefined' && hudDims) hudDims.hide();
  if (typeof clearLiveDrawDims === 'function') clearLiveDrawDims();
}

function setTool(tool) {
  clearToast();
  try { ensureInferenceEngine()?.clearWoken?.(); } catch (_) {}
  if (tool !== 'fillet' && tool !== 'chamfer' && typeof clearFcBrepPreview === 'function') clearFcBrepPreview();
  if (tool !== 'fillet' && tool !== 'chamfer' && typeof highlightGroup !== 'undefined' && fcBrep.hidHighlights) { highlightGroup.visible = true; fcBrep.hidHighlights = false; }
  cancelActiveToolOp();
  if (tool !== 'tape') lastPlacedGuide = null;
  if (tool !== 'push_pull') clearActiveSketch();
  if (tool !== 'line' && tool !== 'arc' && tool !== 'circle' && tool !== 'circle_2pt' && tool !== 'circle_3pt' && !isRectTool(tool) && tool !== 'spline') {
    sketchDrawPlane = null;
    sketchPlaneFacePending = false;
  } else {
    applyChosenSketchPlane();
  }
  closeFaceCaddy();
  activeTool = tool;
  if (typeof refreshConstraintGlyphs === 'function') refreshConstraintGlyphs();
  if (tool === 'rect') setRectKind('corner', false);
  if (tool === 'center_rect') setRectKind('center', false);
  syncRectHintBar();
  document.querySelectorAll('.tool-btn').forEach(b => b.classList.toggle('active', b.dataset.tool === tool));
  hideHuds();
  syncRectHintBar();
  syncActiveToolInToolbar(tool);
  if (v014Ctrl && v014Ctrl.onSetTool(tool)) {
    return;
  }
  if (typeof onSetToolV013 === 'function' && onSetToolV013(tool)) {
    return;
  }
  if (tool === 'paint') {
    hudPaint.classList.remove('hidden');
    window.paintHudVisible = true;
    statusHintEl.textContent = 'Paint Bucket: Pick a Color or Material, then click any part in 3D.';
  } else if (tool === 'rect' || tool === 'center_rect') {
    statusHintEl.textContent = rectHintText();
  } else if (tool === 'circle') {
    statusHintEl.textContent = 'Circle (C): Click the center on ground or any face, roll the mouse wheel to size (Shift = ultra-fine, Alt = coarse) or type a radius, then click or Enter to confirm.';
  } else if (tool === 'circle_2pt') {
    statusHintEl.textContent = '2-Point Circle: Click one end of the diameter, then the other end.';
  } else if (tool === 'circle_3pt') {
    statusHintEl.textContent = '3-Point Circle: Click three points on the circumference.';
  } else if (tool === 'push_pull') {
    if (!activeSketch && selectedSketch) {
      activeSketch = selectedSketch;
      renderSketchShape(selectedSketch, 0x10b981);
    }
    const tgt = getActivePpTarget();
    if (tgt) {
      if (tgt.isSketch) openPushPullHudForSketch(tgt.sketch);
      else if (selectedFace) openPushPullHud(selectedFace);
      refreshHighlights();
      ppStartWheelMode(tgt, null);
      syncHudDimsFromLive();
    } else {
      statusHintEl.textContent = 'Push / Pull (P): Click a face, move or drag, then click or type a distance + Enter.';
    }
  } else if (tool === 'move') {
    statusHintEl.textContent = selectedPartId
      ? 'Move (M): Click a base point on the Part, then a destination. Type a distance and Enter. Snap a face or corner onto another Part.'
      : ((window.ChipCADSketchSelect && window.ChipCADSketchSelect.hasSelection())
        ? 'Move (M): Click a base point on the selected sketch, then a destination or type a distance. An edge or vertex stretches the face.'
        : 'Move (M): Nothing selected. Click a Part to move it. A miss reports that nothing moved.');
  } else if (tool === 'rotate') {
    statusHintEl.textContent = 'Rotate (Q): Click pivot point on a part/face, click reference arm, then drag or type angle.';
  } else if (tool === 'tape') {
    statusHintEl.textContent = 'Tape Measure (T): Click an edge to pull a dashed guide line, or click two points to measure.';
  } else if (tool === 'dim') {
    statusHintEl.textContent = 'Dimension (D): Click any edge (or 2 endpoints) to place a callout. Click any badge to resize!';
  } else {
    statusHintEl.textContent = 'Select (Space): Click a part to inspect or edit dimensions.';
  }
}

document.querySelectorAll('.tool-btn').forEach(btn => {
  btn.onclick = () => setTool(btn.dataset.tool);
});

document.getElementById('btn-add-box') && (document.getElementById('btn-add-box').onclick = () => {
  const offset = (appState?.parts.length || 0) * 120;
  apiCall('/api/parts/box', { method: 'POST', body: { width: 80, depth: 60, height: 25, origin: [offset, 0, 0] } });
});

document.getElementById('btn-add-cyl') && (document.getElementById('btn-add-cyl').onclick = () => {
  const offset = (appState?.parts.length || 0) * 120;
  apiCall('/api/parts/cylinder', { method: 'POST', body: { diameter: 50, height: 40, origin: [offset + 25, 30, 0] } });
});

// CC-89: Undo/Redo live in the File menu (toolbar buttons removed); Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z unchanged
function doUndo() {
  return apiCall('/api/undo', { method: 'POST' });
}
function doRedo() {
  return apiCall('/api/redo', { method: 'POST' });
}

document.querySelectorAll('[data-dmode]').forEach(btn => {
  btn.onclick = () => { prefs.displayMode = btn.dataset.dmode; savePrefs(); syncPrefsUi(); };
});
document.getElementById('toggle-axes')?.addEventListener('click', () => {
  prefs.showAxes = !(prefs.showAxes !== false); savePrefs(); syncPrefsUi();
});
document.getElementById('toggle-grid').onclick = () => {
  prefs.showGrid = !prefs.showGrid; savePrefs(); syncPrefsUi();
};
document.getElementById('toggle-edges').onclick = () => {
  prefs.showEdges = !prefs.showEdges; savePrefs(); syncPrefsUi();
};
document.getElementById('bg-brightness')?.addEventListener('input', (e) => {
  prefs.bgBrightness = Number(e.target.value);
  prefs.bgThemeCustom = true; // v0.1.6: slider overrides theme viewport palette
  applyBackgroundBrightness();
  savePrefs();
});
document.getElementById('dim-color-override')?.addEventListener('input', (e) => {
  prefs.dimColorOverride = e.target.value || '';
  savePrefs();
  applyBackgroundBrightness();
});
document.getElementById('dim-color-auto')?.addEventListener('click', () => {
  prefs.dimColorOverride = '';
  savePrefs();
  applyBackgroundBrightness();
});
function toggleLiveDims() {
  prefs.showLiveDims = !prefs.showLiveDims; savePrefs(); syncPrefsUi();
}
document.getElementById('toggle-livedims')?.addEventListener('click', toggleLiveDims);
document.getElementById('status-livedims')?.addEventListener('click', toggleLiveDims);
function toggleAutoDims() {
  prefs.autoDims = !prefs.autoDims; savePrefs(); syncPrefsUi();
  showToast(prefs.autoDims ? 'Auto dimensions on' : 'Auto dimensions off');
}
document.getElementById('toggle-autodims')?.addEventListener('click', toggleAutoDims);
document.getElementById('status-autodims')?.addEventListener('click', toggleAutoDims);
document.getElementById('pref-selection-tips')?.addEventListener('change', (e) => {
  prefs.selectionTips = !!e.target.checked;
  savePrefs();
});
document.getElementById('btn-clear-guides')?.addEventListener('click', () => {
  constructionGuides = [];
  lastPlacedGuide = null;
  renderGuides3D();
  showToast('Cleared construction guides');
});
document.getElementById('btn-clear-dims')?.addEventListener('click', () => {
  placedDims = [];
  renderPlacedDims3D();
  syncPlacedDimBadges();
  showToast('Cleared placed dimensions');
});
document.querySelectorAll('[data-unit]').forEach(btn => {
  btn.onclick = () => { prefs.units = btn.dataset.unit; savePrefs(); syncPrefsUi(); fcSyncUnits(); if (activeTool === 'fillet' || activeTool === 'chamfer') renderFilletChamferOverlay(); v014Ctrl?.onUnitsChanged?.(); };
});
// ---- CC-91: Navigation preset + per-button mapping wiring ----
const NAV_ACTION_LABELS = { select: 'Box Select', orbit: 'Orbit', pan: 'Pan', zoom: 'Zoom', none: 'Disabled', context: 'Context Menu' };
function navStatusText() {
  const m = prefs.navMap || NAV_LEGACY_CLASSIC;
  const L = (a) => NAV_ACTION_LABELS[a] || a;
  return `${NAV_PRESET_LABELS[prefs.navPreset] || 'Custom'} mouse: Left ${L(m.left)} · Middle ${L(m.middle)} · Right ${m.right === 'context' ? 'Click' : 'Drag'} ${L(m.right)} · Shift+Middle ${L(m.shiftMiddle)} · Scroll Zoom`;
}
function syncNavUi() {
  const m = prefs.navMap || NAV_LEGACY_CLASSIC;
  const presetSel = document.getElementById('nav-preset');
  if (presetSel) presetSel.value = prefs.navPreset || 'custom';
  for (const slot of NAV_SLOTS) {
    const sel = document.getElementById('nav-' + slot);
    if (sel) sel.value = m[slot];
  }
  const inv = document.getElementById('nav-invert-scroll');
  if (inv) inv.checked = !!prefs.invertScroll;
  // live mouse diagram badges
  const LBL = { select: 'Box Select', orbit: 'Orbit', pan: 'Pan', zoom: 'Zoom', none: 'Disabled', context: 'Context Menu' };
  for (const slot of NAV_SLOTS) {
    const b = document.getElementById('mb-' + slot);
    if (b) b.textContent = LBL[m[slot]] || m[slot];
  }
  const w = document.getElementById('mb-wheel');
  if (w) w.textContent = prefs.invertScroll ? 'Zoom (inverted)' : 'Zoom';
  const dg = document.getElementById('nav-mouse-diagram');
  if (dg) {
    dg.querySelectorAll('[data-mb]').forEach(el => {
      const a = m[el.dataset.mb];
      el.setAttribute('data-act', a);
      el.classList.toggle('mb-idle', a === 'select' || a === 'context' || a === 'none');
    });
  }
}
function persistNavPrefs() {
  // Keep legacy mouseMode coherent for anything that still reads it
  prefs.mouseMode = prefs.navMap.middle === 'pan' ? 'fusion' : 'sketchup';
  savePrefs();
  syncPrefsUi();
}
document.getElementById('nav-preset')?.addEventListener('change', (e) => {
  const id = e.target.value;
  if (NAV_PRESETS[id]) {
    prefs.navMap = { ...NAV_PRESETS[id] };
    prefs.navPreset = id;
    prefs.navLegacyShiftLeftOrbit = false;
  } else {
    prefs.navPreset = 'custom';
  }
  persistNavPrefs();
});
document.querySelectorAll('[data-nav-slot]').forEach(sel => {
  sel.addEventListener('change', () => {
    const slot = sel.dataset.navSlot;
    if (!NAV_ALLOWED[slot].includes(sel.value)) return;
    prefs.navMap = { ...(prefs.navMap || NAV_LEGACY_CLASSIC), [slot]: sel.value };
    if (slot === 'left') prefs.navLegacyShiftLeftOrbit = false;
    prefs.navPreset = 'custom'; // any manual button change -> Custom
    persistNavPrefs();
  });
});
document.getElementById('nav-invert-scroll')?.addEventListener('change', (e) => {
  prefs.invertScroll = !!e.target.checked;
  savePrefs();
});

// ---- Home Button: Quick Click = Go Home · Long-Press or Right-Click = Options Menu ----
const btnHome = document.getElementById('btn-home');
const homeMenu = document.getElementById('home-menu');
let homeHoldTimer = null;
let homeDidHold = false;

function openHomeMenu() { homeMenu?.classList.remove('hidden'); }
function closeHomeMenu() { homeMenu?.classList.add('hidden'); }

btnHome.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  homeDidHold = false;
  homeHoldTimer = setTimeout(() => {
    homeDidHold = true;
    openHomeMenu();
  }, 450);
});
btnHome.addEventListener('pointerup', () => clearTimeout(homeHoldTimer));
btnHome.addEventListener('pointerleave', () => clearTimeout(homeHoldTimer));
btnHome.addEventListener('pointercancel', () => clearTimeout(homeHoldTimer));
btnHome.addEventListener('click', (e) => {
  e.stopPropagation();
  if (homeDidHold) { homeDidHold = false; return; }
  closeHomeMenu();
  snapView('home');
});
btnHome.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  e.stopPropagation();
  clearTimeout(homeHoldTimer);
  openHomeMenu();
});
document.getElementById('home-menu-set')?.addEventListener('click', (e) => {
  e.stopPropagation();
  closeHomeMenu();
  saveCurrentAsHome();
});
document.getElementById('home-menu-reset')?.addEventListener('click', (e) => {
  e.stopPropagation();
  closeHomeMenu();
  resetCustomHome();
});
window.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('.home-menu-wrap')) closeHomeMenu();
});

// ---- Orbit 90° step & Zoom step ----
function orbitStep(dYawDeg, dPitchDeg) {
  const offset = camera.position.clone().sub(controls.target);
  const r = offset.length();
  const curYaw = Math.atan2(offset.y, offset.x);
  const curPitch = Math.asin(Math.max(-0.999, Math.min(0.999, offset.z / r)));
  const nextYaw = curYaw + (dYawDeg * Math.PI) / 180;
  const nextPitch = Math.max(-1.48, Math.min(1.48, curPitch + (dPitchDeg * Math.PI) / 180));
  const nextPos = controls.target.clone().add(new THREE.Vector3(
    r * Math.cos(nextPitch) * Math.cos(nextYaw),
    r * Math.cos(nextPitch) * Math.sin(nextYaw),
    r * Math.sin(nextPitch)
  ));
  animateCameraTo(nextPos, controls.target.clone());
}

function zoomStep(factor) {
  const offset = camera.position.clone().sub(controls.target);
  const nextLen = Math.max(8, Math.min(5000, offset.length() * factor));
  offset.setLength(nextLen);
  animateCameraTo(controls.target.clone().add(offset), controls.target.clone());
}

document.getElementById('vc-left')?.addEventListener('click', () => orbitStep(-90, 0));
document.getElementById('vc-right')?.addEventListener('click', () => orbitStep(90, 0));
document.getElementById('vc-up')?.addEventListener('click', () => orbitStep(0, 45));
document.getElementById('vc-down')?.addEventListener('click', () => orbitStep(0, -45));
document.getElementById('btn-zoom-in')?.addEventListener('click', () => zoomStep(0.75));
document.getElementById('btn-zoom-out')?.addEventListener('click', () => zoomStep(1.33));
document.getElementById('btn-fit').onclick = () => smartFitView();

// HUD buttons
document.getElementById('pp-apply').onclick = applyPushPull;
document.getElementById('pp-cancel').onclick = () => { ppCancelDrag(true); };
ppDistInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') applyPushPull();
  if (e.key === 'Escape') { ppCancelDrag(true); }
});

// Export dropdown
const exportDd = document.getElementById('export-dropdown');
// v0.1.28: Export lives inside the File menu as a submenu (hover / click toggles it).
document.getElementById('btn-export-menu').onclick = (e) => {
  e.stopPropagation();
  exportDd.classList.toggle('hidden');
};
exportDd.querySelectorAll('.dd-item').forEach(item => {
  item.onclick = () => {
    const fmt = item.dataset.export;
    const scope = item.dataset.scope;
    let url = `/api/export/${fmt}`;
    if (scope === 'selected') {
      if (!selectedPartId) { showToast('Select a part first', true); return; }
      url += `?part_id=${encodeURIComponent(selectedPartId)}`;
    }
    window.location.href = url;
    exportDd.classList.add('hidden');
  };
});

// Import STEP
const fileImportStep = document.getElementById('file-import-step');
document.getElementById('btn-import-step').onclick = () => fileImportStep.click();
fileImportStep.onchange = async () => {
  const file = fileImportStep.files[0];
  fileImportStep.value = '';
  if (!file) return;
  await importCadFile(file);
};

// ---- v0.1.8: unified import for STEP / 3MF / STL / OBJ (picker + drag & drop) ----
async function importMeshBytes(name, bytes) {
  return apiCall('/api/import/mesh', {
    method: 'POST',
    body: { name, data_base64: bytesToBase64(bytes) },
  });
}

async function importCadFile(file) {
  const lower = file.name.toLowerCase();
  const stem = file.name.replace(/\.[^.]+$/, '');
  showToast(`Importing ${file.name}...`);
  try {
    if (lower.endsWith('.3mf')) {
      const parsed = await parse3mf(await file.arrayBuffer());
      let count = 0;
      for (const part of parsed.parts) {
        const nm = parsed.parts.length === 1 ? stem : `${stem} - ${part.name}`;
        const stl = soupToBinaryStl(part.positions, nm);
        const res = await importMeshBytes(`${nm}.stl`, stl);
        if (res) count++;
      }
      if (count) {
        const ids = (appState && appState.parts || []).slice(-count).map(p => p.id);
        if (ids.length > 1) {
          try {
            const grouped = await fetch('/api/parts/group-import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids, name: stem }) });
            const gst = await grouped.json();
            if (grouped.ok) applyState(gst);
          } catch (_) {}
        }
        const unitNote = parsed.unit !== 'millimeter' ? ` (${parsed.unit} converted to mm)` : '';
        showToast(`Imported ${count} part(s) from ${file.name}${unitNote}`);
        fitView();
      }
      return;
    }
    if (lower.endsWith('.skp') || lower.endsWith('.dae')) {
      if (typeof window.__chipcadImportSkpFile === 'function') {
        await window.__chipcadImportSkpFile(file);
        return;
      }
    }
    if (lower.endsWith('.stl') || lower.endsWith('.obj')) {
      const asSolid = localStorage.getItem('chipcad.importMeshesAsSolids') !== '0';
      const res = await apiCall('/api/import/mesh', {
        method: 'POST',
        body: { name: file.name, data_base64: bytesToBase64(new Uint8Array(await file.arrayBuffer())), as_solid: asSolid },
      });
      if (res) {
        showToast(`Imported mesh "${file.name}"`);
        fitView();
      }
      return;
    }
    if (lower.endsWith('.sc')) {
      const res = await apiCall('/api/import/sc', {
        method: 'POST',
        body: { name: file.name, data_base64: bytesToBase64(new Uint8Array(await file.arrayBuffer())) },
      });
      if (res) {
        showToast(`Imported ${res.ids?.length || 1} Subpart(s) from ${file.name}`);
        fitView();
      }
      return;
    }
    if (lower.endsWith('.dxf')) {
      const text = await file.text();
      const res = await apiCall('/api/import/dxf', { method: 'POST', body: { name: file.name, data: text } });
      if (res) showToast(`Imported DXF ${file.name}`);
      return;
    }
    if (!(lower.endsWith('.step') || lower.endsWith('.stp'))) {
      showToast(`Unsupported file type: ${file.name}. Use .step, .stp, .sc, .dxf, .3mf, .stl, .obj, .skp, or .dae.`, true);
      return;
    }
  } catch (err) {
    showToast(`Could not import ${file.name}: ${err.message}`, true);
    return;
  }
  const text = await file.text();
  const res = await apiCall(`/api/import/step?name=${encodeURIComponent(file.name)}`, {
    method: 'POST',
    body: text,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
  if (res) {
    showToast(`Imported ${res.ids?.length || 1} part(s) from ${file.name}`);
    fitView();
  }
}

window.__chipcadCatalogBridge = { applyState, fitView, showToast, importCadFile, readZip };

// Drag & drop CAD files onto the 3D viewport
(() => {
  const wrap = document.getElementById('viewport-wrap') || document.body;
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
  wrap.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  wrap.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files || []);
    for (const f of files) await importCadFile(f);
  });
  // Stop the browser from navigating away if a file is dropped elsewhere
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => { if (hasFiles(e)) e.preventDefault(); });
})();

// Save / Load Project JSON (v0.1.28: Save/Open moved into the File menu -> Projects Folder)
const fileLoadProj = document.getElementById('file-load-proj');
fileLoadProj.onchange = async () => {
  const file = fileLoadProj.files[0];
  fileLoadProj.value = '';
  if (!file) return;
  const text = await file.text();
  const res = await apiCall('/api/project/load', { method: 'POST', body: text, headers: { 'Content-Type': 'application/json' } });
  if (res) {
    showToast(`Loaded project from ${file.name}`);
    fitView();
  }
};

// ---- Value Control Box (VCB) + Keyboard Shortcuts ----
let vcbBuffer = '';

function updateVcbPill() {
  if (!vcbBuffer) {
    vcbPillEl.classList.add('hidden');
  } else {
    vcbPillEl.textContent = `Input: ${vcbBuffer}`;
    vcbPillEl.classList.remove('hidden');
  }
}

async function commitVcbBuffer() {
  const raw = vcbBuffer.trim();
  vcbBuffer = '';
  updateVcbPill();
  vcbPillEl.classList.remove('expr-invalid');
  if (!raw) return;
  const looksMath = /[+\-*/^()]/.test(raw) || /[a-zA-Z]/.test(raw);
  const looksArray = !!(window.ChipCADOps && window.ChipCADOps.parseMoveArray(raw));
  const circleTyped = (drawState && drawState.kind === 'circle') ? circleTypedRadiusMm(raw) : null;
  if (!looksArray && looksMath && circleTyped == null && !Number.isFinite(parseLenMm(raw)) && !Number.isFinite(parseNumberExpr(raw)) && !/^\d+\s*[sS]$/.test(raw) && !raw.includes(',')) {
    vcbBuffer = raw;
    updateVcbPill();
    vcbPillEl.classList.add('expr-invalid');
    vcbPillEl.textContent = `Invalid: ${raw}`;
    showToast('Invalid expression', true);
    return;
  }

  if (typeof handleV013Vcb === 'function' && await handleV013Vcb(raw)) return;

  if (drawState && drawState.kind === 'rect') {
    const rawParts = raw.split(/[,xX]/);
    const parts = rawParts.map(s => s.trim() === '' ? NaN : parseLenMm(s));
    if (raw.includes(',') && parts.length >= 2 && !(Number.isFinite(parts[0]) && Number.isFinite(parts[1]))) {
      const curW = Math.abs((drawState.u1 ?? drawState.u0) - drawState.u0);
      const curH = Math.abs((drawState.v1 ?? drawState.v0) - drawState.v0);
      const w = Number.isFinite(parts[0]) ? parts[0] : curW;
      const h = Number.isFinite(parts[1]) ? parts[1] : curH;
      if (w > 0.1 && h > 0.1) {
        const bounds = rectFromTypedCorner(drawState.u0, drawState.v0, drawState.u1, drawState.v1, w, h);
        finishRectangleFace({
          kind: 'rect',
          planeOrigin: drawState.planeOrigin, uAxis: drawState.uAxis, vAxis: drawState.vAxis, normal: drawState.normal,
          targetPartId: drawState.targetPartId,
          centered: (drawState.rectKind || 'corner') === 'center',
          uMin: bounds.uMin, uMax: bounds.uMax, vMin: bounds.vMin, vMax: bounds.vMax,
        });
      }
      return;
    }
    if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && parts[0] > 0.1 && parts[1] > 0.1) {
      const bounds = (drawState.rectKind || 'corner') === 'center'
        ? rectFromTypedCenter(drawState.u0, drawState.v0, parts[0], parts[1])
        : rectFromTypedCorner(drawState.u0, drawState.v0, drawState.u1, drawState.v1, parts[0], parts[1]);
      finishRectangleFace({
        kind: 'rect',
        planeOrigin: drawState.planeOrigin, uAxis: drawState.uAxis, vAxis: drawState.vAxis, normal: drawState.normal,
        targetPartId: drawState.targetPartId,
        centered: (drawState.rectKind || 'corner') === 'center',
        uMin: bounds.uMin, uMax: bounds.uMax, vMin: bounds.vMin, vMax: bounds.vMax,
      });
    } else {
      vcbBuffer = raw;
      updateVcbPill();
      vcbPillEl.classList.add('expr-invalid');
      vcbPillEl.textContent = `Invalid: ${raw}`;
      showToast('Invalid expression', true);
    }
    return;
  }

  if (drawState && drawState.kind === 'circle') {
    const r = circleTypedRadiusMm(raw);
    if (circleSizingActive()) {
      if (Number.isFinite(r) && r > 0) { drawState.radius = Math.max(circleMinRadiusMm(), r); circleConfirmSizing(); }
      else {
        vcbBuffer = raw;
        updateVcbPill();
        vcbPillEl.classList.add('expr-invalid');
        vcbPillEl.textContent = `Invalid: ${raw}`;
        showToast('Circle size is a radius, or a diameter with d', true);
      }
      return;
    }
    if (Number.isFinite(r) && r > 0.1) {
      finalizeSketch({
        kind: 'circle',
        planeOrigin: drawState.planeOrigin, uAxis: drawState.uAxis, vAxis: drawState.vAxis, normal: drawState.normal,
        targetPartId: drawState.targetPartId,
        u: drawState.u0, v: drawState.v0, radius: r,
      });
    }
    return;
  }

  if (activeSketch || (activeTool === 'push_pull' && selectedFace)) {
    const d = parseLenMm(raw);
    if (Number.isFinite(d) && Math.abs(d) > 1e-4) {
      ppDistInput.value = fmtLen(d);
      await applyPushPull();
    }
    return;
  }

  if (activeTool === 'move' && !moveState) {
    showToast('Move failed: nothing selected.', true);
    return;
  }

  if (moveState) {
    const Ops = window.ChipCADOps;
    const arr = Ops && moveState.copy ? Ops.parseMoveArray(raw) : null;
    if (arr && lastMoveCopy) {
      await applyLastMoveArray(arr);
      return;
    }
    const d = parseLenMm(raw);
    if (Number.isFinite(d)) {
      const dir = moveState.curDelta.length() > 1e-4
        ? moveState.curDelta.clone().normalize()
        : (moveState.axisLock === 'y' ? new THREE.Vector3(0, 1, 0) : moveState.axisLock === 'z' ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0));
      await commitMove(dir.multiplyScalar(d));
    }
    return;
  }
  if (!moveState && lastMoveCopy && window.ChipCADOps) {
    const arr = window.ChipCADOps.parseMoveArray(raw);
    if (arr) {
      await applyLastMoveArray(arr);
      return;
    }
  }

  if (rotState && rotState.phase === 'angle') {
    const deg = parseNumberExpr(raw);
    if (Number.isFinite(deg)) await commitRotate(deg);
    else {
      vcbPillEl.classList.add('expr-invalid');
      showToast('Invalid expression', true);
    }
    return;
  }

  if (!tapeState && lastPlacedGuide && constructionGuides.includes(lastPlacedGuide.guide)) {
    const d = parseLenMm(raw);
    if (Number.isFinite(d)) {
      const g = lastPlacedGuide.guide;
      const signed = lastPlacedGuide.sign * Math.abs(d);
      g.origin.copy(g.refPt).addScaledVector(g.perpDir, signed);
      g.offset = signed;
      renderGuides3D();
      showToast(`Guide offset set to ${fmtLenUnit(Math.abs(d))}`);
    }
    return;
  }

  if (tapeState && tapeState.kind === 'guide') {
    const d = parseLenMm(raw);
    if (Number.isFinite(d)) {
      const sign = tapeState.curDist < 0 ? -1 : 1;
      const gOrigin = tapeState.startPt.clone().addScaledVector(tapeState.perpDir, sign * Math.abs(d));
      const g = { id: `g_${nextLocalId++}`, origin: gOrigin, dir: tapeState.edgeDir.clone(), refPt: tapeState.startPt.clone(), offset: sign * Math.abs(d), perpDir: tapeState.perpDir.clone() };
      constructionGuides.push(g);
      lastPlacedGuide = { guide: g, sign };
      renderGuides3D();
      showToast(`Placed guide at ${fmtLenUnit(Math.abs(d))}`);
      commitClientScene('tape', `Tape guide ${fmtLenUnit(Math.abs(d))}`);
      tapeState = null;
      clearGroup(toolPreviewGroup);
      setDragReadout(null);
    }
  }
}

window.addEventListener('keydown', (e) => {
  if ((e.key === 'Delete' || e.key === 'Backspace') && selectedConstraintId && deleteSelectedConstraint()) {
    e.preventDefault();
    e.stopImmediatePropagation();
    return;
  }
  if (!hudDims.isActive() && moveState && /^[0-9.,\-"'\/+\-*/()a-zA-Z]$/.test(e.key) && !e.ctrlKey && !e.metaKey) {
    const len = moveState.curDelta ? moveState.curDelta.length() : 0;
    hudDims.show('move', [{ id: 'distance', label: 'Distance', text: '', value: len, x: 80, y: 80 }]);
  }
  if (!hudDims.isActive()) return;
  if (e.key === 'Tab') {
    e.preventDefault();
    e.stopImmediatePropagation();
    const field = hudDims.activeField();
    if (field && field.text.trim()) {
      const ok = field.id === 'angle' ? Number.isFinite(hudParseAngle(field.text)) : Number.isFinite(hudParseLen(field.text));
      if (!ok) { showToast('Invalid expression', true); return; }
    }
    if (!hudDims.isFocused()) hudDims.focusActive();
    else hudDims.lockAndMove(e.shiftKey ? -1 : 1);
    applyHudLocksToLive();
    syncHudDimsFromLive();
    hudDims.focusActive();
    return;
  }
  if (e.key === 'Escape') {
    if (lineState && (lineState.axisLock || ensureInferenceEngine()?.getLockState?.()?.axisLock)) {
      lineState.axisLock = null;
      ensureInferenceEngine()?.unlockAll?.();
      showToast('Inference lock cleared');
      return;
    }
    if (lineState) {
      endLineChain();
      return;
    }
    hudDims.hide();
    return;
  }
  const inHud = hudDims.contains(e.target);
  if (inHud && e.key === 'Enter') {
    e.preventDefault();
    e.stopImmediatePropagation();
    commitHudDims();
    return;
  }
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') && !hudDims.contains(e.target)) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    e.stopImmediatePropagation();
    commitHudDims();
    return;
  }
  if (e.key === 'Backspace') {
    e.preventDefault();
    e.stopImmediatePropagation();
    hudDims.backspace();
    const field = hudDims.activeField();
    vcbBuffer = field ? field.text : '';
    updateVcbPill();
    return;
  }
  if (/^[a-zA-Z]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !(hudDims.activeField() && hudDims.activeField().dirty)) {
    hudDims.hide();
    return;
  }
  if (/^[0-9.,\-"'\/+\-*/()^a-zA-Z°]$/.test(e.key) && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    e.stopImmediatePropagation();
    hudDims.typeChar(e.key);
    const activeInput = document.querySelector('#hud-dim-fields .hud-dim-field.active input');
    if (activeInput) activeInput.focus({ preventScroll: true });
    const field = hudDims.activeField();
    vcbBuffer = field ? field.text : '';
    updateVcbPill();
    if (activeTool === 'push_pull' && field && field.id === 'distance') {
      const typed = hudParseLen(field.text);
      if (Number.isFinite(typed)) {
        ppDistInput.value = fmtLen(typed);
        if (ppDrag) {
          ppDrag.deltaMm = typed;
          ppDrag.wheelDeltaMm = typed;
          ppDrag.lastShownDeltaMm = typed;
          if (Math.abs(typed) >= 0.05) ppDrag.lastNonZeroDeltaMm = typed;
        }
      }
    }
  }
}, true);

function chipcadNativeTextUndoTarget(el) {
  if (!el) return false;
  const tag = (el.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA' || el.isContentEditable) return true;
  if (tag !== 'INPUT') return false;
  const type = (el.type || 'text').toLowerCase();
  if (type === 'search' || type === 'password') return true;
  const key = `${el.id || ''} ${el.className || ''} ${el.getAttribute('placeholder') || ''}`;
  return /rename|search|save-name|open-path|open-dir|fx-name|fx-expr|fx-new|part-rename/i.test(key);
}

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'z' || e.key.toLowerCase() === 'y')) {
    if (!chipcadNativeTextUndoTarget(e.target)) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key.toLowerCase() === 'y' || e.shiftKey) apiCall('/api/redo', { method: 'POST' });
      else apiCall('/api/undo', { method: 'POST' });
      return;
    }
  }
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;

  const vcbActive = drawState || activeSketch || (activeTool === 'push_pull' && selectedFace) || moveState || activeTool === 'move' || lastMoveCopy || (rotState && rotState.phase === 'angle') || (tapeState && tapeState.kind === 'guide') || (activeTool === 'tape' && !tapeState && lastPlacedGuide) || (typeof isV013VcbActive === 'function' && isV013VcbActive());
  if (vcbActive) {
    const arrayStart = !!(lastMoveCopy && !vcbBuffer && /^[xX0-9/*]$/.test(e.key));
    const toolLetter = /^[a-zA-Z]$/.test(e.key) && !arrayStart && !(drawState && drawState.kind === 'rect');
    const invalidVcb = vcbPillEl.classList.contains('expr-invalid');
    const passThrough = (!vcbBuffer || invalidVcb) && (toolLetter || invalidVcb || e.key === ' ' || e.key === 'Escape' || e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta' || e.key.startsWith('Arrow'));
    if (passThrough) {
      // Empty or rejected measurement box: Space, Esc, Shift+Z, and letter keys still work, like SketchUp.
      if (invalidVcb && (/^[a-zA-Z]$/.test(e.key) || e.key === 'Escape')) {
        vcbBuffer = '';
        vcbPillEl.classList.remove('expr-invalid');
        updateVcbPill();
      }
    } else if (/^[0-9.,\-"'xXsSiImMnN/+\-*/()^a-zA-Z]$/.test(e.key) && !e.ctrlKey && !e.metaKey) {
      vcbBuffer += e.key;
      updateVcbPill();
      if (circleSizingActive()) circleApplyTypedLive();
      if (typeof lineState !== 'undefined' && lineState && typeof updateLineTypingReadout === 'function') updateLineTypingReadout();
      e.preventDefault();
      return;
    }
    if (e.key === 'Backspace' && vcbBuffer.length > 0) {
      vcbBuffer = vcbBuffer.slice(0, -1);
      updateVcbPill();
      if (circleSizingActive()) circleApplyTypedLive();
      if (typeof lineState !== 'undefined' && lineState && typeof updateLineTypingReadout === 'function') updateLineTypingReadout();
      e.preventDefault();
      return;
    }
    if (e.key === 'Enter' && vcbBuffer.length > 0) {
      e.preventDefault();
      commitVcbBuffer();
      return;
    }
  }

  // CC-221: Rotate (Q) arrow keys lock the protractor to Red/Green/Blue axes, like SketchUp.
  if (activeTool === 'rotate' && ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(e.key) && !(e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA'))) {
    e.preventDefault();
    const want = e.key === 'ArrowRight' ? 'x' : (e.key === 'ArrowLeft' ? 'y' : (e.key === 'ArrowUp' ? 'z' : null));
    cc221RotateAxisLock = (want && cc221RotateAxisLock !== want) ? want : null;
    if (rotState && rotState.phase === 'arm') {
      if (cc221RotateAxisLock) rotState.axis = cc221RotateAxisLockVec();
      else if (rotState.baseAxis) rotState.axis = rotState.baseAxis.clone();
    }
    const lbl = { x: 'Red Axis (X)', y: 'Green Axis (Y)', z: 'Blue Axis (Z)' };
    showToast(cc221RotateAxisLock ? ('Protractor locked: ' + lbl[cc221RotateAxisLock]) : 'Protractor unlocked');
    return;
  }

  // CC-222: SketchUp arrow-key plane locking for planar draw tools (before the first click).
  if (['ArrowRight', 'ArrowLeft', 'ArrowUp'].includes(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey
      && isPlanarAutoTool() && !drawState && !arcState && !rotRectState && !polyState
      && !(e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA'))) {
    e.preventDefault();
    const want = e.key === 'ArrowUp' ? 'ground' : (e.key === 'ArrowLeft' ? 'front' : 'side');
    const next = sketchPlaneMode === want ? 'auto' : want;
    setSketchPlaneMode(next);
    const lbl = { auto: 'Auto (follows the camera)', ground: 'Ground (Red + Green)', front: 'Front (Red + Blue)', side: 'Side (Green + Blue)' };
    if (statusHintEl) statusHintEl.textContent = 'Sketch plane: ' + lbl[next] + '. Arrow Up = Ground, Left = Front, Right = Side; press again for Auto.';
    return;
  }

  // v0.1.5a: Global SketchUp Arrow-key & Shift inference locking
  if (['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
    const eng = ensureInferenceEngine();
    if (eng) {
      e.preventDefault();
      const locked = eng.handleArrowKey(e.key);
      if (moveState) moveState.axisLock = (locked === 'x' || locked === 'y' || locked === 'z') ? locked : null;
      if (typeof lineState !== 'undefined' && lineState) lineState.axisLock = (locked === 'x' || locked === 'y' || locked === 'z') ? locked : null;
      if (typeof rotRectState !== 'undefined' && rotRectState) rotRectState.axisLock = (locked === 'x' || locked === 'y' || locked === 'z') ? locked : null;
      const lblMap = { x: 'Red Axis (X)', y: 'Green Axis (Y)', z: 'Blue Axis (Z)', parallel: 'Parallel to Edge', perp: 'Perpendicular to Edge', face: 'Face Plane' };
      showToast(locked ? ('Locked: ' + (lblMap[locked] || locked)) : 'Inference lock cleared');
      return;
    }
  }
  if (e.key === 'Shift') {
    const eng = ensureInferenceEngine();
    if (eng) {
      const lineAnchor = (typeof lineState !== 'undefined' && lineState && lineState.ptsUV.length)
        ? uvToWorld(lineState, lineState.ptsUV[lineState.ptsUV.length - 1][0], lineState.ptsUV[lineState.ptsUV.length - 1][1], 0)
        : null;
      const anchor = moveState?.basePt || tapeState?.startPt || dimState?.p1 || lineAnchor || null;
      eng.handleShiftKey(true, anchor);
    }
  }

  if (typeof handleV013KeyDown === 'function' && handleV013KeyDown(e)) return;

  if (e.key === 'Control' && (moveState || activeTool === 'move')) {
    if (moveState) {
      moveState.copy = !moveState.copy;
      showToast(moveState.copy ? '+ Copy / Replica ON (original stays)' : 'Copy / Replica OFF');
      renderMovePreview(moveState.basePt, moveState.curDelta, moveState.axisKey ? MOVE_AXIS_INFO[moveState.axisKey].color : 0x94a3b8, moveState.axisKey);
    } else {
      moveCopyArmed = !moveCopyArmed;
      showToast(moveCopyArmed ? '+ Copy / Replica ON (original stays)' : 'Copy / Replica OFF');
    }
    return;
  }

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) apiCall('/api/redo', { method: 'POST' });
    else apiCall('/api/undo', { method: 'POST' });
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    apiCall('/api/redo', { method: 'POST' });
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault();
    deleteCurrentSelection();
  } else   if (e.key === 'Escape') {
    if (faceCaddyEl) { closeFaceCaddy(); return; }
    if (lineState && (lineState.axisLock || ensureInferenceEngine()?.getLockState?.()?.axisLock)) {
      lineState.axisLock = null;
      ensureInferenceEngine()?.unlockAll?.();
      showToast('Inference lock cleared');
      return;
    }
    if (lineState) {
      endLineChain();
      return;
    }
    if (hudPushPull && !hudPushPull.classList.contains('hidden')) {
      ppCancelDrag(true);
      setTool('select');
      return;
    }
    selectedFace = null;
    selectedSketch = null;
    selectedPartId = null;
    hierGroupSel = new Set();
    selectedFaces = [];
    selectedEdges = [];
    selectedVertex = null;
    clearActiveSketch();
    cancelActiveToolOp();
    hideHuds();
    hideRectHintBar();
    renderPartsList();
    renderInspector();
    refreshHighlights();
    setTool('select');
  } else if (window.ChipCADHotkeys) {
    // CC-69: consult the user's active hotkey registry (Settings > Hotkeys)
    const hk = window.ChipCADHotkeys;
    const combo = hk.comboFromEvent(e);
    const action = combo ? hk.actionForCombo(combo) : null;
    if (action) {
      if (combo === 'space') e.preventDefault();
      if (action === 'view_home') snapView('home');
      else if (action === 'view_fit') smartFitView();
      else setTool(action);
    } else if (e.key === '?' && !hk.actionForCombo('?')) {
      e.preventDefault();
      if (hk.isHelpOpen()) hk.closeHelp(); else hk.openHelp();
    }
  } else {
    // Fallback: built-in defaults if hotkeys.js failed to load
    if (e.key === ' ') {
      e.preventDefault();
      setTool('select');
    } else if (e.key.toLowerCase() === 'e') {
      setTool('eraser');
    } else if (e.key.toLowerCase() === 'l') {
      setTool('line');
    } else if (e.key.toLowerCase() === 'r') {
      setTool(e.shiftKey ? 'rot_rect' : 'rect');
    } else if (e.key.toLowerCase() === 'c') {
      setTool(e.shiftKey ? 'polygon' : 'circle');
    } else if (e.key.toLowerCase() === 'a') {
      setTool('arc');
    } else if (e.key.toLowerCase() === 'k') {
      setTool('spline');
    } else if (e.key.toLowerCase() === 'p') {
      setTool('push_pull');
    } else if (e.key.toLowerCase() === 'f') {
      setTool(e.shiftKey ? 'follow_me' : 'offset');
    } else if (e.key.toLowerCase() === 'g') {
      setTool(e.shiftKey ? 'chamfer' : 'fillet');
    } else if (e.key.toLowerCase() === 'm') {
      setTool('move');
    } else if (e.key.toLowerCase() === 'q') {
      setTool('rotate');
    } else if (e.key.toLowerCase() === 's') {
      setTool('scale');
    } else if (e.key.toLowerCase() === 't') {
      setTool('tape');
    } else if (e.key.toLowerCase() === 'd') {
      setTool('dim');
    } else if (e.key.toLowerCase() === 'b') {
      setTool('paint');
    } else if (e.key.toLowerCase() === 'x') {
      setTool('section');
    } else if (e.key.toLowerCase() === 'h') {
      snapView('home');
    } else if (e.key.toLowerCase() === 'z' && e.shiftKey) {
      fitView();
    }
  }
});

// (Boot moved to the end of this module: setTool() touches v0.1.3 state declared later with let.)

// ---- Version pill + GitHub Releases one-click updater (CC-126) ----
(function initVersionRefreshButton() {
  const btn = document.getElementById('btn-refresh-ver');
  const lbl = document.getElementById('ver-btn-label');
  if (!btn) return;

  const state = { current: null, info: null, localReady: false, installing: false };

  async function hardRefresh() {
    if (lbl) lbl.textContent = 'Updating...';
    try {
      await Promise.all([
        fetch('/', { cache: 'reload' }),
        fetch('/style.css', { cache: 'reload' }),
        fetch('/app.js', { cache: 'reload' }),
      ]);
    } catch (_) {}
    window.location.replace(window.location.pathname + '?v=' + Date.now());
  }

  // Popover
  const pop = document.createElement('div');
  pop.id = 'cc126-update-pop';
  pop.className = 'cc126-update-pop hidden';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'ChipCAD updates');
  document.body.appendChild(pop);

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function notesSummary(md) {
    if (!md) return '';
    const lines = String(md).split(/\r?\n/).map(l => l.trim()).filter(Boolean)
      .filter(l => !/^```/.test(l))
      .map(l => l.replace(/^#+\s*/, '').replace(/\*\*/g, '').replace(/`/g, '').replace(/^[-*]\s+/, '\u2022 '));
    const out = [];
    let len = 0;
    for (const l of lines) {
      if (out.length >= 7 || len + l.length > 520) break;
      out.push(l.length > 140 ? l.slice(0, 137) + '\u2026' : l);
      len += l.length;
    }
    return out.join('\n');
  }

  function positionPop() {
    const r = btn.getBoundingClientRect();
    pop.style.top = Math.round(r.bottom + 6) + 'px';
    const w = pop.offsetWidth || 300;
    let left = Math.round(r.right - w);
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    pop.style.left = left + 'px';
  }

  function renderPop(msg) {
    const info = state.info || {};
    const cur = state.current || info.current_version || '';
    const latest = info.latest_version || '';
    const ghUrl = info.release_url || 'https://github.com/chippybrown/chipcad/releases/latest';
    let html = '<div class="cc126-head"><span class="cc126-title">ChipCAD Updates</span><button type="button" class="cc126-x" title="Close">&times;</button></div>';
    if (state.installing) {
      html += '<div class="cc126-status busy"><span class="cc126-spin"></span><span>' + esc(msg || ('Downloading & installing v' + latest + '\u2026 Restarting ChipCAD\u2026')) + '</span></div>';
      html += '<div class="cc126-note">Keep this tab open. It reloads automatically when the new version is running.</div>';
    } else if (info.update_available && latest) {
      html += '<div class="cc126-vers"><span class="cc126-v">v' + esc(cur) + '</span><span class="cc126-arrow">\u2192</span><span class="cc126-v new">v' + esc(latest) + '</span></div>';
      if (info.release_name) html += '<div class="cc126-rel">' + esc(info.release_name) + '</div>';
      const ns = notesSummary(info.release_notes);
      if (ns) html += '<pre class="cc126-notes">' + esc(ns) + '</pre>';
      if (msg) html += '<div class="cc126-status err">' + esc(msg) + '</div>';
      if (info.supported === false) {
        html += '<div class="cc126-note">One-click install is available in the Windows build.</div>';
        html += '<div class="cc126-actions"><a class="cc126-btn primary" target="_blank" rel="noopener" href="' + esc(info.asset_url && /^https:\/\/github\.com\/chippybrown\/chipcad\//.test(info.asset_url) ? info.asset_url : ghUrl) + '">Download from GitHub</a></div>';
      } else {
        html += '<div class="cc126-actions"><button type="button" class="cc126-btn primary" id="cc126-install">Install Update &amp; Restart</button></div>';
        html += '<div class="cc126-links"><a target="_blank" rel="noopener" href="' + esc(ghUrl) + '">Download from GitHub</a></div>';
      }
      html += '<div class="cc126-note">Save your work first. ChipCAD closes, swaps in the new files from GitHub, and restarts.</div>';
    } else {
      html += '<div class="cc126-status ok">' + (info.error ? 'Could not check GitHub for updates' : 'You\u2019re up to date' + (cur ? ' (v' + esc(cur) + ')' : '')) + '</div>';
      if (info.error) html += '<div class="cc126-note">' + esc(info.error) + '</div>';
      if (state.localReady) html += '<div class="cc126-status local">The ChipCAD files on this PC changed. Hard Refresh UI loads them.</div>';
      if (msg) html += '<div class="cc126-note">' + esc(msg) + '</div>';
      html += '<div class="cc126-actions"><button type="button" class="cc126-btn" id="cc126-check">Check Again</button><button type="button" class="cc126-btn" id="cc126-hard">Hard Refresh UI</button></div>';
      html += '<div class="cc126-links"><a target="_blank" rel="noopener" href="' + esc(ghUrl) + '">Releases on GitHub</a></div>';
    }
    pop.innerHTML = html;
    const x = pop.querySelector('.cc126-x');
    if (x) x.onclick = () => closePop();
    const inst = pop.querySelector('#cc126-install');
    if (inst) inst.onclick = () => install();
    const chk = pop.querySelector('#cc126-check');
    if (chk) chk.onclick = async () => { chk.disabled = true; chk.textContent = 'Checking\u2026'; await checkUpdate(true); renderPop(); };
    const hard = pop.querySelector('#cc126-hard');
    if (hard) hard.onclick = () => hardRefresh();
    positionPop();
  }

  function openPop() { pop.classList.remove('hidden'); renderPop(); }
  function closePop() { if (!state.installing) pop.classList.add('hidden'); }

  btn.onclick = (e) => {
    e.stopPropagation();
    if (pop.classList.contains('hidden')) openPop(); else closePop();
  };
  window.addEventListener('pointerdown', (e) => {
    if (!pop.classList.contains('hidden') && !pop.contains(e.target) && e.target !== btn && !btn.contains(e.target)) closePop();
  });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePop(); });
  window.addEventListener('resize', () => { if (!pop.classList.contains('hidden')) positionPop(); });

  function paintPill() {
    const info = state.info || {};
    const cur = state.current;
    btn.classList.remove('update-ready', 'gh-update');
    if (info.update_available && info.latest_version) {
      btn.classList.add('gh-update');
      if (lbl) lbl.textContent = 'Update v' + info.latest_version;
      btn.title = 'ChipCAD v' + info.latest_version + ' is available on GitHub - click to install';
    } else if (state.localReady) {
      btn.classList.add('update-ready');
      if (lbl) lbl.textContent = 'Update ready';
      btn.title = 'The ChipCAD files on this PC changed - click to reload';
    } else {
      if (lbl && cur) lbl.textContent = 'v' + cur;
      btn.title = 'ChipCAD ' + (cur ? 'v' + cur : '') + ' - click for updates (checks GitHub Releases)';
    }
    if (!pop.classList.contains('hidden') && !state.installing) renderPop();
  }

  async function loadHealth() {
    try {
      const h = await fetch('/api/health', { cache: 'no-store' }).then(r => r.json());
      if (h && h.version) { state.current = h.version; return h.version; }
    } catch (_) {}
    return null;
  }

  async function checkUpdate(force) {
    try {
      const r = await fetch('/api/update/check' + (force ? '?force=1' : ''), { cache: 'no-store' });
      if (!r.ok) return;
      const info = await r.json();
      state.info = info;
      if (info.current_version) state.current = info.current_version;
    } catch (_) {}
    paintPill();
  }

  async function install() {
    const info = state.info || {};
    const target = info.latest_version;
    state.installing = true;
    renderPop();
    let res;
    try {
      const r = await fetch('/api/update/install', { method: 'POST', cache: 'no-store' });
      res = await r.json().catch(() => ({}));
      if (!r.ok || !res.ok) throw new Error(res.error || ('Update failed (HTTP ' + r.status + ')'));
    } catch (e) {
      // The server may drop the connection while restarting; keep going and poll.
      if (e && /Failed to fetch|NetworkError|network/i.test(String(e.message || e))) {
        res = { ok: true };
      } else {
        state.installing = false;
        renderPop(String(e.message || e));
        return;
      }
    }
    const want = (res && res.updating_to) || target;
    renderPop('Downloading & installing v' + want + '\u2026 Restarting ChipCAD\u2026');
    const started = Date.now();
    let sawDown = false;
    const timer = setInterval(async () => {
      try {
        const r = await fetch('/api/health', { cache: 'no-store' });
        const h = await r.json();
        if (h && h.version && (h.version === want || (sawDown && Date.now() - started > 3000))) {
          clearInterval(timer);
          renderPop('Updated to v' + h.version + '. Reloading\u2026');
          setTimeout(() => window.location.replace(window.location.pathname + '?v=' + Date.now()), 500);
          return;
        }
      } catch (_) { sawDown = true; }
      if (Date.now() - started > 180000) {
        clearInterval(timer);
        state.installing = false;
        renderPop('ChipCAD has not come back yet. If it was closed, start it again with Start-ChipCAD.bat.');
      }
    }, 1000);
  }

  loadHealth().then(paintPill);
  setTimeout(() => checkUpdate(false), 3000);
  setInterval(() => { if (!state.installing) checkUpdate(false); }, 30 * 60 * 1000);

  // Local-file refresh detector (unchanged behaviour: lights up when files on this PC change)
  let baselineSig = null;
  async function getAssetSig() {
    const [a, b, c] = await Promise.all([
      fetch('/app.js', { cache: 'no-store' }).then(r => r.text()),
      fetch('/style.css', { cache: 'no-store' }).then(r => r.text()),
      fetch('/', { cache: 'no-store' }).then(r => r.text()),
    ]);
    return `${a.length}:${a.slice(-64)}|${b.length}:${b.slice(-64)}|${c.length}:${c.slice(-64)}`;
  }

  getAssetSig().then(sig => { baselineSig = sig; }).catch(() => {});

  setInterval(async () => {
    if (document.hidden || !baselineSig || state.installing) return;
    try {
      const sig = await getAssetSig();
      if (sig !== baselineSig && !state.localReady) {
        state.localReady = true;
        paintPill();
      }
    } catch (_) {}
  }, 5000);

  window.ChipCADUpdater = { check: checkUpdate, open: openPop, state };
})();

// ---- Gear Settings Popover ----
(function initSettingsPopover() {
  const btn = document.getElementById('btn-settings');
  const pop = document.getElementById('settings-popover');
  if (!btn || !pop) return;
  btn.onclick = (e) => {
    e.stopPropagation();
    pop.classList.toggle('hidden');
  };
  window.addEventListener('pointerdown', (e) => {
    if (!pop.classList.contains('hidden') && !e.target.closest('.settings-wrap') && !pop.contains(e.target)) {
      pop.classList.add('hidden');
    }
  });
})();

// ============================================================================
// ChipCAD v0.1.3 — SketchUp + SolidCraft 2D/3D Drawing & Modeling Suite
// Tools: Line (L), Arc (A), Spline (K), Rotated Rectangle (Shift+R),
//        Polygon (Shift+C), Offset (F), Follow Me (Shift+F),
//        Fillet (G) / Chamfer (Shift+G), Scale (S), Eraser (E), Section (X)
// ============================================================================

const drawnSketches = [];
const drawnSketchGroup = new THREE.Group();
scene.add(drawnSketchGroup);

const v013OverlayGroup = new THREE.Group();
scene.add(v013OverlayGroup);

let lineState = null;
let arcMode = '2pt';
let arcSegments = 64;
let arcState = null;
let splineState = null;
let rotRectState = null;
let polySides = 6;
let polyState = null;
let offsetState = null;
let followMeState = { profile: null, path: null, pathLabel: '' };
let fcState = { mode: 'fillet', partId: null, edges: [], allEdges: false };
let scaleState = { partId: null, handles: [], dragging: null };
let eraserDragging = false;
let erasedPartIdsThisDrag = new Set();

const sectionState = {
  enabled: false,
  showPlane: true,
  axis: 'z',
  origin: new THREE.Vector3(0, 0, 10),
  normal: new THREE.Vector3(0, 0, -1),
  threePlane: new THREE.Plane(new THREE.Vector3(0, 0, -1), 10),
  visualGroup: new THREE.Group(),
  draggingMove: null,
};
scene.add(sectionState.visualGroup);

// ---- Toolbar Dropdown Wiring ----
function closeAllToolbarMenus() {
  document.querySelectorAll('.tb-menu').forEach(m => m.classList.add('hidden'));
}
document.querySelectorAll('.tb-caret').forEach(btn => {
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const dd = document.getElementById(btn.dataset.dd);
    const menu = dd?.querySelector('.tb-menu');
    const wasHidden = menu?.classList.contains('hidden');
    closeAllToolbarMenus();
    if (wasHidden && menu) menu.classList.remove('hidden');
  });
});
document.querySelectorAll('.tb-menu-item').forEach(item => {
  item.addEventListener('click', (e) => {
    e.stopPropagation();
    closeAllToolbarMenus();
    if (item.dataset.arcmode) {
      arcMode = item.dataset.arcmode;
      syncArcHudUi();
    }
    if (item.dataset.tool) setTool(item.dataset.tool);
  });
});
window.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('.tb-dropdown')) closeAllToolbarMenus();
});

// ---- 2D Geometry Helpers ----
function uvToWorld(sk, u, v, lift = 0.16) {
  return sk.planeOrigin.clone()
    .addScaledVector(sk.uAxis, u)
    .addScaledVector(sk.vAxis, v)
    .addScaledVector(sk.normal, lift);
}

function worldToUV(sk, pt) {
  const rel = pt.clone().sub(sk.planeOrigin);
  return [rel.dot(sk.uAxis), rel.dot(sk.vAxis)];
}

function snapUVStep(u, v, e, snap) {
  if (!e.altKey && snap && !['endpoint', 'midpoint', 'face_center', 'origin', 'axis', 'from_point', 'intersection', 'edge', 'guide', 'guide_point', 'center', 'parallel', 'perp'].includes(snap.kind)) {
    const step = prefs.units === 'in' ? 3.175 : 1.0;
    return [Math.round(u / step) * step, Math.round(v / step) * step];
  }
  return [u, v];
}

function constrainUVToAxis(sk, prevUV, rawUV, axisLock, e) {
  const pPrev = uvToWorld(sk, prevUV[0], prevUV[1], 0);
  const pRaw = uvToWorld(sk, rawUV[0], rawUV[1], 0);
  const delta = pRaw.clone().sub(pPrev);
  let axisKey = axisLock;
  if (!axisKey && !e?.altKey) {
    axisKey = inferMoveAxis(pPrev, pRaw, delta, !!e?.shiftKey);
  }
  if (!axisKey) return { uv: rawUV, axis: null };
  const dir = axisKey === 'x' ? new THREE.Vector3(1, 0, 0) : axisKey === 'y' ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
  if (Math.abs(dir.dot(sk.normal)) > 0.85) return { uv: rawUV, axis: null };
  const proj = delta.dot(dir);
  const pSnap = pPrev.clone().addScaledVector(dir, proj);
  return { uv: worldToUV(sk, pSnap), axis: axisKey };
}

function signedArea2D(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a * 0.5;
}

function offsetPolygonJS(points, dist) {
  let pts = points.filter((p, i) => i === 0 || Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) > 1e-4);
  if (pts.length >= 2 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-4) pts.pop();
  if (pts.length < 3) return null;
  if (signedArea2D(pts) < 0) pts = pts.slice().reverse();
  if (Math.abs(dist) < 1e-5) return pts;
  const n = pts.length;
  const out = [];
  for (let i = 0; i < n; i++) {
    const prev = pts[(i + n - 1) % n], curr = pts[i], next = pts[(i + 1) % n];
    const e1 = [curr[0] - prev[0], curr[1] - prev[1]];
    const e2 = [next[0] - curr[0], next[1] - curr[1]];
    const l1 = Math.hypot(e1[0], e1[1]), l2 = Math.hypot(e2[0], e2[1]);
    if (l1 < 1e-7 || l2 < 1e-7) return null;
    const n1 = [e1[1] / l1, -e1[0] / l1];
    const n2 = [e2[1] / l2, -e2[0] / l2];
    const bx = n1[0] + n2[0], by = n1[1] + n2[1];
    const denom = n1[0] * n2[0] + n1[1] * n2[1] + 1;
    let sc = Math.abs(denom) < 1e-5 ? dist : dist / denom;
    const blen = Math.hypot(bx, by);
    if (blen * Math.abs(sc) > Math.abs(dist) * 4 && blen > 1e-6) sc = Math.sign(sc) * Math.abs(dist) * 4 / blen;
    out.push([curr[0] + bx * sc, curr[1] + by * sc]);
  }
  if (signedArea2D(out) <= 1e-4) return null;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const odx = pts[j][0] - pts[i][0], ody = pts[j][1] - pts[i][1];
    const ndx = out[j][0] - out[i][0], ndy = out[j][1] - out[i][1];
    if (odx * ndx + ody * ndy <= 1e-6) return null;
  }
  return out;
}

function computeCircleFrom3Pts(p0, p1, p2) {
  const ax = p0[0], ay = p0[1], bx = p1[0], by = p1[1], cx = p2[0], cy = p2[1];
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-6) return null;
  const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  const r = Math.hypot(ax - ux, ay - uy);
  const a0 = Math.atan2(ay - uy, ax - ux);
  const a1 = Math.atan2(by - uy, bx - ux);
  const a2ang = Math.atan2(cy - uy, cx - ux);
  let sweepCCW = (a2ang - a0 + Math.PI * 4) % (Math.PI * 2);
  let midCCW = (a1 - a0 + Math.PI * 4) % (Math.PI * 2);
  const sweep = midCCW <= sweepCCW ? sweepCCW : sweepCCW - Math.PI * 2;
  return { center: [ux, uy], radius: r, start: a0, sweep };
}

function catmullRomToCubics(pts, closed) {
  const n = pts.length;
  if (n < 2) return [];
  const segs = [];
  const count = closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const p0 = pts[closed ? (i - 1 + n) % n : Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[closed ? (i + 2) % n : Math.min(n - 1, i + 2)];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    segs.push({ kind: 'cubic', p0: p1, p1: c1, p2: c2, p3: p2 });
  }
  return segs;
}

// ---- Persistent Drawn Sketches Rendering & Persistence ----
function renderDrawnSketches() {
  try { window.ChipCADSketchSelect?.pruneToLive?.(); } catch (_) {}
  clearGroup(drawnSketchGroup);
  for (const sk of drawnSketches) {
    if (!sk.id) sk.id = 'sk_' + (nextLocalId++);
    if (window.ChipCADLayers && window.ChipCADLayers.getState && !sk.layerId) {
      sk.layerId = window.ChipCADLayers.getState().active || null;
    }
    if (sk.hidden) continue;
    if (sk.layerId && window.ChipCADLayers && window.ChipCADLayers.getState) {
      const layer = (window.ChipCADLayers.getState().items || []).find(l => l.id === sk.layerId);
      if (layer && layer.visible === false) continue;
    }
    const sketchSel = window.ChipCADSketchSelect ? window.ChipCADSketchSelect.getSelection() : [];
    const subOnly = sketchSel.some(s => s.id === sk.id) && !sketchSel.some(s => s.id === sk.id && (s.mode === 'face' || s.mode === 'curve'));
    const isSel = !subOnly && (selectedSketch === sk || (followMeState.profile && followMeState.profile.id === sk.id) || (followMeState.path && followMeState.path.id === sk.id)
      || sketchSel.some(s => s.id === sk.id && (s.mode === 'face' || s.mode === 'curve')));
    const col = isSel ? 0xf59e0b : (sk.closed ? 0x0ea5e9 : 0x6366f1);
    if (sk.kind === 'rect') {
      const w = Math.abs(sk.uMax - sk.uMin), h = Math.abs(sk.vMax - sk.vMin);
      if (w > 0.1 && h > 0.1) {
        const fill = new THREE.Mesh(
          new THREE.PlaneGeometry(w, h),
          new THREE.MeshBasicMaterial({ color: isSel ? 0xf59e0b : 0x38bdf8, transparent: true, opacity: isSel ? 0.28 : 0.18, side: THREE.DoubleSide, depthTest: false })
        );
        const m = new THREE.Matrix4().makeBasis(sk.uAxis, sk.vAxis, sk.normal);
        fill.quaternion.setFromRotationMatrix(m);
        fill.position.copy(sk.planeOrigin)
          .addScaledVector(sk.uAxis, (sk.uMin + sk.uMax) * 0.5)
          .addScaledVector(sk.vAxis, (sk.vMin + sk.vMax) * 0.5)
          .addScaledVector(sk.normal, 0.12);
        fill.renderOrder = 905;
        fill.userData.sketchId = sk.id;
        drawnSketchGroup.add(fill);
      }
    }
    let pts3 = [];
    if (sk.closed) {
      const uv = sampleSketchOutlineUV(sk);
      pts3 = uv.map(([u, v]) => uvToWorld(sk, u, v, 0.14));
      if (pts3.length >= 3) pts3.push(pts3[0].clone());
    } else if (sk.worldPoints && sk.worldPoints.length >= 2) {
      pts3 = sk.worldPoints.map(p => asVec3(p).addScaledVector(sk.normal || new THREE.Vector3(0, 0, 1), 0.14));
    } else if (Array.isArray(sk.points) && sk.points.length >= 2 && sk.planeOrigin && sk.uAxis && sk.vAxis) {
      pts3 = sk.points.map(([u, v]) => uvToWorld(sk, u, v, 0.14));
    }
    if (sk.kind === 'text' && sk.text) {
      const canvas = document.createElement('canvas');
      canvas.width = 512; canvas.height = 128;
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#1d4ed8';
      ctx.font = 'bold 64px sans-serif';
      ctx.fillText(String(sk.text), 8, 84);
      const tex = new THREE.CanvasTexture(canvas);
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
      const at = sk.worldPoints && sk.worldPoints[0] ? asVec3(sk.worldPoints[0]) : (sk.planeOrigin ? asVec3(sk.planeOrigin) : new THREE.Vector3());
      sprite.position.copy(at).addScaledVector(sk.normal || new THREE.Vector3(0, 0, 1), 0.4);
      sprite.scale.set(40, 10, 1);
      sprite.renderOrder = 920;
      sprite.userData.sketchId = sk.id;
      drawnSketchGroup.add(sprite);
    }
    if (sk.closed && sk.kind !== 'rect' && sk.kind !== 'circle' && pts3.length >= 3) {
      const shapePts = pts3.slice(0, -1);
      const shape = new THREE.Shape(shapePts.map(p => {
        const rel = p.clone().sub(sk.planeOrigin);
        return new THREE.Vector2(rel.dot(sk.uAxis), rel.dot(sk.vAxis));
      }));
      for (const hole of (sk.holes || [])) {
        if (hole.length >= 3) shape.holes.push(new THREE.Path(hole.map(([u, v]) => new THREE.Vector2(u, v))));
      }
      const fill = new THREE.Mesh(
        new THREE.ShapeGeometry(shape),
        new THREE.MeshBasicMaterial({ color: isSel ? 0xf59e0b : 0x38bdf8, transparent: true, opacity: isSel ? 0.28 : 0.18, side: THREE.DoubleSide, depthTest: false })
      );
      const basis = new THREE.Matrix4().makeBasis(sk.uAxis, sk.vAxis, sk.normal);
      fill.quaternion.setFromRotationMatrix(basis);
      fill.position.copy(sk.planeOrigin).addScaledVector(sk.normal, 0.12);
      fill.renderOrder = 905;
      fill.userData.sketchId = sk.id;
      drawnSketchGroup.add(fill);
    }
    if (pts3.length >= 2) {
      const ln = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(pts3),
        new THREE.LineBasicMaterial({ color: col, depthTest: false })
      );
      ln.renderOrder = 910;
      ln.userData.sketchId = sk.id;
      drawnSketchGroup.add(ln);
    }
  }
  try { refreshConstraintGlyphs(); } catch (_) {}
}

function serializePlacedDims() {
  refreshPlacedDimAnchors();
  return placedDims.map(d => ({
    id: d.id,
    partId: d.partId || null,
    sketchId: d.sketchId || null,
    label: d.label || null,
    mode: d.mode === 'reference' ? 'reference' : (d.mode === 'driving' ? 'driving' : dimModeOf(d)),
    p1: [d.p1.x, d.p1.y, d.p1.z],
    p2: [d.p2.x, d.p2.y, d.p2.z],
    a1n: Array.isArray(d.a1n) ? [...d.a1n] : null,
    a2n: Array.isArray(d.a2n) ? [...d.a2n] : null,
    leaderN: Array.isArray(d.leaderN) ? [...d.leaderN] : null,
    oriented: !!d.oriented,
    offsetVec: d.offsetVec ? [d.offsetVec.x, d.offsetVec.y, d.offsetVec.z] : [0, 0, 0],
    radial: !!d.radial,
    radialMode: d.radialMode || null,
    normal: d.normal ? [d.normal.x, d.normal.y, d.normal.z] : null,
    leaderEnd: d.leaderEnd ? [d.leaderEnd.x, d.leaderEnd.y, d.leaderEnd.z] : null,
    ...(d.paramName ? { paramName: d.paramName } : {}),
  }));
}

function hydratePlacedDims(arr) {
  if (!Array.isArray(arr)) return;
  const existingById = new Map();
  for (const prev of placedDims) {
    if (prev && prev.id && !existingById.has(prev.id)) existingById.set(prev.id, prev);
  }
  const usedIds = new Set();
  placedDims = arr.filter(x => x && Array.isArray(x.p1) && Array.isArray(x.p2)).map(x => {
    const id = x.id || ('dim_' + (nextLocalId++));
    const reuse = (!usedIds.has(id) && existingById.has(id)) ? existingById.get(id) : null;
    usedIds.add(id);
    const d = reuse || {
      id,
      p1: new THREE.Vector3(),
      p2: new THREE.Vector3(),
      offsetVec: new THREE.Vector3(),
    };
    d.id = id;
    d.partId = x.partId || null;
    d.sketchId = x.sketchId || null;
    d.label = x.label || null;
    d.mode = x.mode === 'reference' ? 'reference' : 'driving';
    d.p1.set(x.p1[0], x.p1[1], x.p1[2]);
    d.p2.set(x.p2[0], x.p2[1], x.p2[2]);
    d.a1n = Array.isArray(x.a1n) && x.a1n.length === 3 ? [...x.a1n] : null;
    d.a2n = Array.isArray(x.a2n) && x.a2n.length === 3 ? [...x.a2n] : null;
    d.leaderN = Array.isArray(x.leaderN) && x.leaderN.length === 3 ? [...x.leaderN] : null;
    d.oriented = !!x.oriented;
    if (Array.isArray(x.offsetVec)) d.offsetVec.set(x.offsetVec[0], x.offsetVec[1], x.offsetVec[2]);
    else d.offsetVec.set(0, 0, 0);
    d.radial = !!x.radial;
    d.radialMode = x.radialMode || 'dia';
    d.normal = Array.isArray(x.normal) ? new THREE.Vector3(x.normal[0], x.normal[1], x.normal[2]) : null;
    d.leaderEnd = Array.isArray(x.leaderEnd) ? new THREE.Vector3(x.leaderEnd[0], x.leaderEnd[1], x.leaderEnd[2]) : null;
    d.paramName = typeof x.paramName === 'string' && x.paramName ? x.paramName : null;
    if (!d.paramName && (!d.a1n || !d.a2n)) anchorDimToPart(d);
    return d;
  });
  refreshPlacedDimAnchors();
}

function saveSceneMetaToServer() {
  const cur = (appState && appState.scene_meta && typeof appState.scene_meta === 'object') ? { ...appState.scene_meta } : {};
  const meta = {
    ...cur,
    section: (() => {
      const cs = window.ChipCADSection?.getState?.();
      if (cs && cs.enabled) {
        return {
          enabled: true,
          showPlane: cs.showPlane !== false,
          axis: cs.axis || 'x',
          origin: Array.isArray(cs.anchor) ? cs.anchor : [0, 0, 0],
          normal: Array.isArray(cs.normal) ? cs.normal : [1, 0, 0],
        };
      }
      return {
        enabled: sectionState.enabled,
        showPlane: sectionState.showPlane,
        axis: sectionState.axis,
        origin: [sectionState.origin.x, sectionState.origin.y, sectionState.origin.z],
        normal: [sectionState.normal.x, sectionState.normal.y, sectionState.normal.z],
      };
    })(),
    drawnCount: drawnSketches.length,
    placedDims: serializePlacedDims(),
  };
  if (appState) appState.scene_meta = meta;
  fetch('/api/scene/meta', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(meta),
  }).catch(() => {});
}

// ---- Extract Planar Face Boundary Loop in Face Local (u,v) ----
function extractFaceBoundarySketch(hit) {
  if (!hit || !hit.face || !hit.face.normal) return null;
  const entry = partMeshes.get(hit.partId);
  if (!entry) return null;
  const { triFaces, positions, indices } = entry;
  const edgeCounts = new Map();
  const edgeVerts = new Map();
  const keyOf = (x, y, z) => Math.round(x * 100) + ',' + Math.round(y * 100) + ',' + Math.round(z * 100);
  for (let t = 0; t < triFaces.length; t++) {
    if (triFaces[t] !== hit.faceIndex) continue;
    const vs = [0, 1, 2].map(k => {
      const vi = indices[t * 3 + k] * 3;
      return [positions[vi], positions[vi + 1], positions[vi + 2]];
    });
    for (let k = 0; k < 3; k++) {
      const a = vs[k], b = vs[(k + 1) % 3];
      const ka = keyOf(a[0], a[1], a[2]), kb = keyOf(b[0], b[1], b[2]);
      const ek = ka < kb ? ka + '|' + kb : kb + '|' + ka;
      edgeCounts.set(ek, (edgeCounts.get(ek) || 0) + 1);
      edgeVerts.set(ek, [a, b]);
    }
  }
  const adj = new Map();
  const ptByKey = new Map();
  for (const [ek, cnt] of edgeCounts.entries()) {
    if (cnt !== 1) continue;
    const [a, b] = edgeVerts.get(ek);
    const ka = keyOf(a[0], a[1], a[2]), kb = keyOf(b[0], b[1], b[2]);
    ptByKey.set(ka, a); ptByKey.set(kb, b);
    if (!adj.has(ka)) adj.set(ka, []);
    if (!adj.has(kb)) adj.set(kb, []);
    adj.get(ka).push(kb);
    adj.get(kb).push(ka);
  }
  if (adj.size < 3) return null;
  const visited = new Set();
  let bestLoop = [];
  for (const start of adj.keys()) {
    if (visited.has(start)) continue;
    const loop = [];
    let cur = start, prev = null;
    while (cur && !visited.has(cur)) {
      visited.add(cur);
      loop.push(ptByKey.get(cur));
      const nbrs = adj.get(cur) || [];
      const next = nbrs.find(n => n !== prev && !visited.has(n));
      prev = cur; cur = next;
    }
    if (loop.length > bestLoop.length) bestLoop = loop;
  }
  if (bestLoop.length < 3) return null;
  const basis = makePlaneBasis(hit.face.normal);
  const c = hit.face.centroid;
  const planeOrigin = new THREE.Vector3(c[0], c[1], c[2]);
  const ptsUV = bestLoop.map(p => {
    const v = new THREE.Vector3(p[0], p[1], p[2]).sub(planeOrigin);
    return [v.dot(basis.u), v.dot(basis.v)];
  });
  return {
    id: 'face_' + hit.partId + '_' + hit.faceIndex,
    kind: 'polygon',
    closed: true,
    planeOrigin,
    uAxis: basis.u,
    vAxis: basis.v,
    normal: basis.n,
    targetPartId: hit.partId,
    points: ptsUV,
    worldPoints: bestLoop.map(p => new THREE.Vector3(p[0], p[1], p[2])),
  };
}

// ---- Pick Closest 2D Drawn Sketch Near Cursor ----
function pickDrawnSketchAtEvent(e, opts) {
  if (window.ChipCADSketchSelect && window.ChipCADSketchSelect.pickAtEvent) {
    const preferEdge = !!(opts && opts.preferEdge);
    if (preferEdge) {
      const edgeHit = window.ChipCADSketchSelect.pickAtEvent(e, { allowFace: false, tol: 10 });
      if (edgeHit) return edgeHit.curve.sk;
    }
    if (preferEdge) return null;
    const hit = window.ChipCADSketchSelect.pickAtEvent(e, { allowFace: true });
    return hit ? hit.curve.sk : null;
  }
  const rect = renderer.domElement.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  const tol = (window.ChipCADPick && window.ChipCADPick.PICK_TOL_PX) || 5;
  let best = null, bestDist = tol;
  const all = activeSketch ? [activeSketch, ...drawnSketches] : drawnSketches;
  for (const sk of all) {
    if (sk.hidden || sk.locked) continue;
    let pts3 = [];
    if (sk.closed || sk === activeSketch) {
      pts3 = sampleSketchOutlineUV(sk).map(([u, v]) => uvToWorld(sk, u, v, 0.14));
      if (pts3.length >= 3) pts3.push(pts3[0].clone());
    } else if (sk.worldPoints) {
      pts3 = sk.worldPoints;
    }
    for (let i = 0; i < pts3.length - 1; i++) {
      const a = pts3[i].clone().project(camera);
      const b = pts3[i + 1].clone().project(camera);
      const ax = (a.x * 0.5 + 0.5) * rect.width, ay = (-a.y * 0.5 + 0.5) * rect.height;
      const bx = (b.x * 0.5 + 0.5) * rect.width, by = (-b.y * 0.5 + 0.5) * rect.height;
      const dx = bx - ax, dy = by - ay;
      const l2 = dx * dx + dy * dy;
      let t = l2 > 1e-4 ? ((mx - ax) * dx + (my - ay) * dy) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(mx - (ax + t * dx), my - (ay + t * dy));
      if (d < bestDist) { bestDist = d; best = sk; }
    }
  }
  return best;
}

// ---- Pick Closest 3D Part Edge Near Cursor (for Fillet / Chamfer) ----
function pickPartEdgeAtEvent(e) {
  if (!appState) return null;
  const rect = renderer.domElement.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  let best = null, bestDist = 14;
  for (const part of appState.parts) {
    if (!partShown(part) || !part.mesh || !part.mesh.edges) continue;
    if (fcState.partId && part.id !== fcState.partId) continue;
    const edges = part.mesh.edges;
    for (let i = 0; i < edges.length; i += 6) {
      const va = new THREE.Vector3(edges[i], edges[i + 1], edges[i + 2]);
      const vb = new THREE.Vector3(edges[i + 3], edges[i + 4], edges[i + 5]);
      const pa = va.clone().project(camera);
      const pb = vb.clone().project(camera);
      if (pa.z > 1 || pb.z > 1) continue;
      const ax = (pa.x * 0.5 + 0.5) * rect.width, ay = (-pa.y * 0.5 + 0.5) * rect.height;
      const bx = (pb.x * 0.5 + 0.5) * rect.width, by = (-pb.y * 0.5 + 0.5) * rect.height;
      const dx = bx - ax, dy = by - ay;
      const l2 = dx * dx + dy * dy;
      let t = l2 > 1e-4 ? ((mx - ax) * dx + (my - ay) * dy) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(mx - (ax + t * dx), my - (ay + t * dy));
      if (d < bestDist) {
        bestDist = d;
        const mid = [(va.x + vb.x) * 0.5, (va.y + vb.y) * 0.5, (va.z + vb.z) * 0.5];
        best = { partId: part.id, a: [va.x, va.y, va.z], b: [vb.x, vb.y, vb.z], mid };
      }
    }
  }
  return best;
}

// ---- Render Fillet/Chamfer Picked Edges ----
// v0.1.10: unit-aware Fillet/Chamfer defaults, proportional preview, friendly TooLarge errors
const FC_DEFAULT_MM = 3.0;          // 3 mm
const FC_DEFAULT_IN_MM = 3.175;     // 0.125 in (1/8")
let fcValUnits = null;             // units the fc-val input is currently expressed in
let fcValEdited = false;           // user typed their own value
let fcTooLarge = null;             // { maxMm, reqMm, mode } after a backend TooLarge error
let fcKnownMax = null;             // { maxMm, mode, key } last max the backend reported for this edge selection

function fcSelKey() {
  return (fcState.partId || '') + '|' + (fcState.allEdges ? 'all' : fcState.edges.map(e => e.mid.map(v => v.toFixed(2)).join(',')).sort().join(';'));
}
function fcFmt(mm) {
  if (prefs.units === 'in') return (mm / MM_PER_IN).toFixed(2) + ' in';
  return mm.toFixed(2) + ' mm';
}

function fcDefaultMm() { return prefs.units === 'in' ? FC_DEFAULT_IN_MM : FC_DEFAULT_MM; }
function fcDefaultText() { return prefs.units === 'in' ? '0.125' : '3'; }

// CC-79: Estimate the largest safe Fillet/Chamfer size (in mm) that fits the selected edge(s)
// on the given part, accounting for narrow adjacent faces, thin walls / shelled cavities,
// multiple edges sharing a face (including All Edges), and any known backend max.
function fcEstimateSafeMaxMm(part, edges, allEdges) {
  let geoMax = Infinity;
  if (fcKnownMax && fcKnownMax.mode === fcState.mode && fcKnownMax.key === fcSelKey() && fcKnownMax.maxMm > 0) {
    geoMax = Math.min(geoMax, fcKnownMax.maxMm);
  }
  if (!part) return Number.isFinite(geoMax) ? geoMax * 0.85 : null;

  const minDim = fcPartMinDim(part);
  if (Number.isFinite(minDim) && minDim > 1e-4) {
    geoMax = Math.min(geoMax, allEdges ? minDim * 0.5 : minDim);
  }

  const list = edges && edges.length ? edges : [];
  if (!list.length) {
    return Number.isFinite(geoMax) ? geoMax * 0.85 : null;
  }

  // Build per-face vertex list and bounding box in one pass over the mesh
  const faceData = new Map();
  const mesh = part.mesh;
  if (mesh && mesh.positions && mesh.indices && mesh.tri_faces) {
    const pos = mesh.positions;
    const idx = mesh.indices;
    const tf = mesh.tri_faces;
    for (let t = 0; t < tf.length; t++) {
      const fi = tf[t];
      let fd = faceData.get(fi);
      if (!fd) {
        fd = {
          verts: [],
          seen: new Set(),
          min: [Infinity, Infinity, Infinity],
          max: [-Infinity, -Infinity, -Infinity],
        };
        faceData.set(fi, fd);
      }
      const base = t * 3;
      for (let k = 0; k < 3; k++) {
        const vi = idx[base + k];
        if (fd.seen.has(vi)) continue;
        fd.seen.add(vi);
        const x = pos[vi * 3], y = pos[vi * 3 + 1], z = pos[vi * 3 + 2];
        fd.verts.push([x, y, z]);
        if (x < fd.min[0]) fd.min[0] = x;
        if (y < fd.min[1]) fd.min[1] = y;
        if (z < fd.min[2]) fd.min[2] = z;
        if (x > fd.max[0]) fd.max[0] = x;
        if (y > fd.max[1]) fd.max[1] = y;
        if (z > fd.max[2]) fd.max[2] = z;
      }
    }
  }

  const faces = Array.isArray(part.faces) ? part.faces : [];
  const planarFaces = [];
  for (const f of faces) {
    if (!f || !f.normal || !f.centroid) continue;
    const nl = Math.hypot(f.normal[0], f.normal[1], f.normal[2]);
    if (nl < 1e-6) continue;
    planarFaces.push({
      index: f.index,
      n: [f.normal[0] / nl, f.normal[1] / nl, f.normal[2] / nl],
      c: f.centroid,
      fd: faceData.get(f.index) || null,
    });
  }

  // First pass: find adjacent faces per selected edge and count how many selected edges touch each face
  const edgeAdj = [];
  const faceEdgeCount = new Map();
  for (const ed of list) {
    const ax = ed.a[0], ay = ed.a[1], az = ed.a[2];
    const bx = ed.b[0], by = ed.b[1], bz = ed.b[2];
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const edgeLen = Math.hypot(dx, dy, dz);
    if (edgeLen < 1e-4) continue;
    const ux = dx / edgeLen, uy = dy / edgeLen, uz = dz / edgeLen;
    const mx = ed.mid[0], my = ed.mid[1], mz = ed.mid[2];

    const adj = [];
    for (const pf of planarFaces) {
      const [nx, ny, nz] = pf.n;
      if (Math.abs(nx * ux + ny * uy + nz * uz) > 0.05) continue;
      const [cx, cy, cz] = pf.c;
      const da = Math.abs(nx * (ax - cx) + ny * (ay - cy) + nz * (az - cz));
      const db = Math.abs(nx * (bx - cx) + ny * (by - cy) + nz * (bz - cz));
      if (da > 0.1 || db > 0.1) continue;
      if (pf.fd) {
        const tol = 0.5;
        if (mx < pf.fd.min[0] - tol || mx > pf.fd.max[0] + tol ||
            my < pf.fd.min[1] - tol || my > pf.fd.max[1] + tol ||
            mz < pf.fd.min[2] - tol || mz > pf.fd.max[2] + tol) {
          continue;
        }
      }
      adj.push(pf);
      faceEdgeCount.set(pf.index, (faceEdgeCount.get(pf.index) || 0) + 1);
    }
    edgeAdj.push({ ed, ax, ay, az, ux, uy, uz, edgeLen, mx, my, mz, adj });
  }

  // Second pass: compute adjacent-face width and opposite-face wall thickness bounds
  for (const item of edgeAdj) {
    const { ax, ay, az, ux, uy, uz, edgeLen, mx, my, mz, adj } = item;
    const wallDists = [];

    for (const pf of adj) {
      const [nx, ny, nz] = pf.n;
      // 1) Adjacent face perpendicular width from this edge
      if (pf.fd && pf.fd.verts.length) {
        let wx = ny * uz - nz * uy;
        let wy = nz * ux - nx * uz;
        let wz = nx * uy - ny * ux;
        const wl = Math.hypot(wx, wy, wz);
        if (wl > 1e-6) {
          wx /= wl; wy /= wl; wz /= wl;
          let minPerpSpan = Infinity;
          let minPerpAll = Infinity;
          for (const v of pf.fd.verts) {
            const vx = v[0] - ax, vy = v[1] - ay, vz = v[2] - az;
            const perp = Math.abs(vx * wx + vy * wy + vz * wz);
            if (perp <= 0.05) continue;
            if (perp < minPerpAll) minPerpAll = perp;
            const proj = vx * ux + vy * uy + vz * uz;
            if (proj >= -0.2 && proj <= edgeLen + 0.2 && perp < minPerpSpan) {
              minPerpSpan = perp;
            }
          }
          const faceWidth = Number.isFinite(minPerpSpan) ? minPerpSpan : minPerpAll;
          if (Number.isFinite(faceWidth) && faceWidth > 1e-4) {
            const shared = allEdges || (faceEdgeCount.get(pf.index) || 0) >= 2;
            geoMax = Math.min(geoMax, shared ? faceWidth * 0.5 : faceWidth);
          }
        }
      }

      // 2) Opposite-face wall thickness behind this adjacent face (catches shelled/hollow walls)
      let minWall = Infinity;
      for (const fo of planarFaces) {
        if (fo.index === pf.index) continue;
        const dotN = fo.n[0] * nx + fo.n[1] * ny + fo.n[2] * nz;
        if (dotN > -0.95) continue;
        const dist = (mx - fo.c[0]) * nx + (my - fo.c[1]) * ny + (mz - fo.c[2]) * nz;
        if (dist <= 0.05 || dist >= minWall) continue;
        if (fo.fd) {
          const pad = dist + 1.5;
          if (mx < fo.fd.min[0] - pad || mx > fo.fd.max[0] + pad ||
              my < fo.fd.min[1] - pad || my > fo.fd.max[1] + pad ||
              mz < fo.fd.min[2] - pad || mz > fo.fd.max[2] + pad) {
            continue;
          }
        }
        minWall = dist;
      }
      if (Number.isFinite(minWall)) wallDists.push(minWall);
    }

    // For a 90° outer corner with two opposite walls t1, t2 (e.g. shelled box), chamfer breaks
    // through the inner corner at d = t1 + t2; for a single wall, cap at t1.
    if (wallDists.length >= 2) {
      wallDists.sort((a, b) => a - b);
      geoMax = Math.min(geoMax, wallDists[0] + wallDists[1]);
    } else if (wallDists.length === 1) {
      geoMax = Math.min(geoMax, wallDists[0]);
    }
  }

  return Number.isFinite(geoMax) && geoMax > 1e-4 ? geoMax * 0.85 : null;
}

function fcFormatAutoFitValue(mm) {
  if (!(mm > 1e-5)) return fcDefaultText();
  const defMm = fcDefaultMm();
  if (mm >= defMm - 1e-6) return fcDefaultText();
  if (prefs.units === 'in') {
    const inVal = mm / MM_PER_IN;
    const f3 = Math.floor(inVal * 1000 + 1e-9) / 1000;
    if (f3 >= 0.001) return f3.toFixed(3);
    const f4 = Math.floor(inVal * 10000 + 1e-9) / 10000;
    return Math.max(0.0001, f4).toFixed(4);
  }
  if (mm >= 1.0) {
    const fHalf = Math.floor(mm * 2 + 1e-9) / 2;
    return Number.isInteger(fHalf) ? String(fHalf) : fHalf.toFixed(1);
  }
  if (mm >= 0.1) {
    return (Math.floor(mm * 10 + 1e-9) / 10).toFixed(1);
  }
  return Math.max(0.05, Math.floor(mm * 100 + 1e-9) / 100).toFixed(2);
}

// Auto-clamp the Fillet/Chamfer input to a safe size that fits the current edge selection
// whenever the user hasn't manually typed or scrolled a custom value yet.
function fcAutoFitSize(force = false) {
  const inp = document.getElementById('fc-val');
  if (!inp) return;
  if (!force && fcValEdited) return;
  const part = fcPartForPreview();
  const edges = fcEdgesForPreview();
  const safeMax = fcEstimateSafeMaxMm(part, edges, fcState.allEdges);
  const targetMm = (safeMax && safeMax > 1e-4) ? Math.min(fcDefaultMm(), safeMax) : fcDefaultMm();
  inp.value = fcFormatAutoFitValue(targetMm);
  fcValUnits = prefs.units;
  fcTooLarge = null;
}

function fcSyncUnits(forceDefault = false) {
  const inp = document.getElementById('fc-val');
  if (!inp) return;
  const prev = fcValUnits;
  if (forceDefault || !fcValEdited) {
    fcValEdited = false;
    fcAutoFitSize(true);
  } else if (prev && prev !== prefs.units) {
    // convert the user's custom value from the previous units to the new units
    const n = parseDimNumber(String(inp.value).trim());
    if (Number.isFinite(n)) {
      const mm = prev === 'in' ? n * MM_PER_IN : n;
      inp.value = fmtLen(mm);
    }
  }
  fcValUnits = prefs.units;
  fcUpdateHint();
}

function fcPartForPreview() {
  const pid = fcState.partId || selectedPartId || appState?.parts?.[0]?.id;
  return appState?.parts?.find(p => p.id === pid) || null;
}

function fcPartMinDim(part) {
  if (!part || !part.bbox_min || !part.bbox_max) return Infinity;
  const d = [0, 1, 2].map(i => Math.abs(part.bbox_max[i] - part.bbox_min[i])).filter(v => v > 1e-6);
  return d.length ? Math.min(...d) : Infinity;
}

function fcEdgesForPreview() {
  if (fcState.allEdges) {
    const part = fcPartForPreview();
    const e = part?.mesh?.edges;
    const out = [];
    if (e) for (let i = 0; i + 5 < e.length; i += 6) {
      out.push({ a: [e[i], e[i + 1], e[i + 2]], b: [e[i + 3], e[i + 4], e[i + 5]],
        mid: [(e[i] + e[i + 3]) / 2, (e[i + 1] + e[i + 4]) / 2, (e[i + 2] + e[i + 5]) / 2] });
    }
    return out;
  }
  return fcState.edges;
}

function fcRequestedMm() {
  const v = parseLenMm(document.getElementById('fc-val')?.value || '');
  return Number.isFinite(v) && v > 0 ? v : fcDefaultMm();
}

// Returns a warning string if the requested size is too big for the part, else null
function fcOversizeWarning() {
  const req = fcRequestedMm();
  const noun = fcState.mode === 'fillet' ? 'Fillet radius' : 'Chamfer distance';
  if (fcTooLarge && Math.abs(fcTooLarge.reqMm - req) < 1e-6 && fcTooLarge.mode === fcState.mode) {
    return fcTooLarge.maxMm
      ? noun + ' (' + fcFmt(req) + ') is too large — max that fits here is ' + fcFmt(fcTooLarge.maxMm) + '.'
      : noun + ' (' + fcFmt(req) + ') is too large for the selected edges.';
  }
  // If the backend already told us the max for this exact selection, trust it.
  if (fcKnownMax && fcKnownMax.mode === fcState.mode && fcKnownMax.key === fcSelKey() && fcKnownMax.maxMm) {
    if (req < fcKnownMax.maxMm) return null;
    return noun + ' (' + fcFmt(req) + ') is too large — max that fits here is ' + fcFmt(fcKnownMax.maxMm) + '.';
  }
  const minDim = fcPartMinDim(fcPartForPreview());
  if (Number.isFinite(minDim) && req >= minDim - 1e-6 && (fcState.edges.length || fcState.allEdges)) {
    return noun + ' (' + fcFmt(req) + ') is bigger than the part\'s thinnest side (' + fcFmt(minDim) + ').';
  }
  return null;
}


// CC-66: inward bisector arrow for Fillet/Chamfer direction
function cc66DrawFcArrow(ed, part, color, reqMm) {
  if (!part || !part.faces) return;
  const a = new THREE.Vector3(...ed.a), b = new THREE.Vector3(...ed.b);
  const dir = b.clone().sub(a);
  if (dir.length() < 1e-4) return;
  dir.normalize();
  const mid = a.clone().add(b).multiplyScalar(0.5);
  const adj = [];
  for (const f of part.faces) {
    if (!f.normal || !f.centroid) continue;
    const n = new THREE.Vector3(...f.normal).normalize();
    if (Math.abs(n.dot(dir)) > 0.05) continue; // edge must lie in the face plane
    const c = new THREE.Vector3(...f.centroid);
    if (Math.abs(n.dot(a.clone().sub(c))) > 0.05 || Math.abs(n.dot(b.clone().sub(c))) > 0.05) continue;
    adj.push({ n, c });
  }
  let inward;
  if (adj.length >= 2) {
    inward = adj[0].n.clone().add(adj[1].n).negate();
  } else if (adj.length === 1) {
    inward = adj[0].n.clone().negate();
  } else {
    const pc = new THREE.Vector3(...part.bbox_min).add(new THREE.Vector3(...part.bbox_max)).multiplyScalar(0.5);
    inward = pc.sub(mid);
  }
  inward.addScaledVector(dir, -inward.dot(dir));
  if (inward.length() < 1e-4) return;
  inward.normalize();
  const size = Math.max(camera.position.distanceTo(mid) * 0.13, 14);
  // Start outside the solid and point inward toward the edge (cut direction)
  const start = mid.clone().addScaledVector(inward, -size);
  const arrow = new THREE.ArrowHelper(inward.clone(), start, size * 0.92, color, size * 0.38, size * 0.22);
  arrow.traverse(o => { if (o.material) { o.material.depthTest = false; o.material.transparent = true; } o.renderOrder = 982; });
  if (arrow.line?.material) arrow.line.material.linewidth = 3;
  v013OverlayGroup.add(arrow);
}

function renderFilletChamferOverlay(hoverEdge = null) {
  if (activeTool !== 'fillet' && activeTool !== 'chamfer') { clearFcBrepPreview(); fcSyncSelectionHighlights(); return; }
  fcSyncSelectionHighlights();
  clearGroup(v013OverlayGroup);
  const warn = !!fcOversizeWarning();
  const baseCol = fcState.mode === 'fillet' ? 0x0891b2 : 0xd97706;
  // CC-72: crisp thin accent line on picked edges (no fat translucent tubes, no giant arrows)
  const drawEdge = (ed, col, hover = false) => {
    const pieces = (!hover && Array.isArray(ed.segs) && ed.segs.length) ? ed.segs : [{ a: ed.a, b: ed.b }];
    for (const pc of pieces) {
      const a = new THREE.Vector3(...pc.a), b = new THREE.Vector3(...pc.b);
      const eh = buildEdgeHighlight(a, b, col, hover ? 1.3 : 1.9);
      if (!eh) continue;
      eh.traverse(o => { if (o.material) { o.material.depthTest = false; o.renderOrder = hover ? 975 : 977; } });
      v013OverlayGroup.add(eh);
    }
  };
  const col = warn ? 0xef4444 : baseCol;
  // CC-72: once the real B-Rep preview is on screen the picked edges are consumed by the
  // round/bevel, so don't leave floating accent lines where the old sharp edges were.
  const previewShown = !!(fcBrep.group && fcBrep.shownKey);
  // CC-115: keep every picked edge accent visible even while the live B-Rep preview shows,
  // so a chained loop clearly shows exactly which edges are selected.
  for (const ed of fcEdgesForPreview()) drawEdge(ed, col);
  if (hoverEdge) drawEdge(hoverEdge, warn ? 0xf87171 : 0x38bdf8, true);
  // CC-123: face-interior hover previews the edges around that face
  else if (cc123HoverFaceEdges.length) for (const ed of cc123HoverFaceEdges) drawEdge(ed, warn ? 0xf87171 : 0x38bdf8, true);
  fcUpdateHint();
  if (!fcRedrawOverlayOnly) scheduleFcBrepPreview();
}

// ---- CC-72: live real B-Rep Fillet/Chamfer preview ----
// Asks the kernel (POST .../fillet_preview, evaluated on a private clone: no undo entry,
// no state change) for the exact filleted/chamfered solid and draws it in place of the
// original part, so rolling the wheel shows exactly what Apply will produce.
const fcBrep = {
  seq: 0,
  timer: null,
  inflight: false,
  pending: null,
  group: null,
  hidden: [],
  partId: null,
  shownKey: null,
  failedKey: null,
  unsupported: false,
};

function fcBrepRestoreOriginals() {
  for (const o of fcBrep.hidden) o.visible = o._fcWasVisible !== false;
  fcBrep.hidden = [];
}

// CC-72: while Fillet/Chamfer is active, the tool draws its own thin edge accents, so hide
// the orange/yellow selection + hover edge highlights (they float where the old edges were).
function fcSyncSelectionHighlights() {
  if (typeof highlightGroup === 'undefined') return;
  const active = activeTool === 'fillet' || activeTool === 'chamfer';
  if (active) {
    if (highlightGroup.visible) { highlightGroup.visible = false; fcBrep.hidHighlights = true; }
  } else if (fcBrep.hidHighlights) {
    highlightGroup.visible = true;
    fcBrep.hidHighlights = false;
  }
}

function fcBrepRemoveGroup() {
  if (fcBrep.group) {
    scene.remove(fcBrep.group);
    fcBrep.group.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
    fcBrep.group = null;
  }
}

function clearFcBrepPreview() {
  fcBrep.seq++;
  if (fcBrep.timer) { clearTimeout(fcBrep.timer); fcBrep.timer = null; }
  fcBrep.pending = null;
  fcBrepRemoveGroup();
  fcBrepRestoreOriginals();
  fcBrep.partId = null;
  fcBrep.shownKey = null;
}

function fcBrepBuildGroup(part) {
  const m = part.mesh;
  const group = new THREE.Group();
  group.name = 'fcSolidPreview';
  group.userData.fcBrepPreview = true;
  group.userData.partId = part.id;
  const geom = new THREE.BufferGeometry();
  const posArr = new Float32Array(m.positions);
  const normArr = new Float32Array(m.normals || []);
  geom.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  if (normArr.length === posArr.length) geom.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
  else geom.computeVertexNormals();
  geom.setAttribute('uv', new THREE.BufferAttribute(computeBoxProjectUVs(posArr, geom.getAttribute('normal').array), 2));
  geom.setIndex(m.indices);
  const wgGeom = cc141ApplyWoodUVs(geom, part, m.tri_faces);
  const mesh = makePartMeshWithGroups(wgGeom, part, m);
  mesh.userData.fcBrepPreview = true;
  group.add(mesh);
  if (prefs.showEdges) {
    const edgesObj = makeFeatureEdgeLines(part, m);
    if (edgesObj) group.add(edgesObj);
  }
  return group;
}

function fcBrepShow(part, partId, key) {
  const group = fcBrepBuildGroup(part);
  fcBrepRemoveGroup();
  if (fcBrep.partId !== partId) fcBrepRestoreOriginals();
  const entry = partMeshes.get(partId);
  if (entry && !fcBrep.hidden.length) {
    for (const o of [entry.mesh, entry.edges]) {
      if (!o) continue;
      o._fcWasVisible = o.visible;
      o.visible = false;
      fcBrep.hidden.push(o);
    }
  }
  scene.add(group);
  fcBrep.group = group;
  fcBrep.partId = partId;
  fcBrep.shownKey = key;
}

function fcBrepKey(pid, mode, req) {
  return mode + '|' + pid + '|' + fcSelKey() + '|' + req.toFixed(4);
}

function scheduleFcBrepPreview() {
  if (fcBrep.unsupported) return;
  const active = activeTool === 'fillet' || activeTool === 'chamfer';
  const pid = fcState.partId || selectedPartId || appState?.parts?.[0]?.id;
  const hasEdges = fcState.allEdges || fcState.edges.length > 0;
  const req = fcRequestedMm();
  if (!active || !pid || !hasEdges || !(req > 1e-4)) { clearFcBrepPreview(); return; }
  const mode = fcState.mode;
  const key = fcBrepKey(pid, mode, req);
  if (key === fcBrep.shownKey && fcBrep.group) return;
  if (key === fcBrep.failedKey) {
    // kernel can't build this value: show the original solid + thin red edge warning
    fcBrepRemoveGroup();
    fcBrepRestoreOriginals();
    fcBrep.shownKey = null;
    return;
  }
  fcBrep.pending = {
    partId: pid, mode, req, key, seq: ++fcBrep.seq,
    edge_points: fcState.edges.map(e => e.mid),
    all_edges: !!fcState.allEdges,
  };
  if (fcBrep.timer) clearTimeout(fcBrep.timer);
  fcBrep.timer = setTimeout(fcBrepFlush, fcBrep.inflight ? 50 : 30);
}

async function fcBrepFlush() {
  fcBrep.timer = null;
  if (fcBrep.inflight) { fcBrep.timer = setTimeout(fcBrepFlush, 30); return; }
  const job = fcBrep.pending;
  if (!job) return;
  fcBrep.pending = null;
  fcBrep.inflight = true;
  try {
    const res = await fetch('/api/parts/' + encodeURIComponent(job.partId) + '/fillet_preview', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: job.mode, edge_points: job.edge_points, all_edges: job.all_edges, value: job.req }),
    });
    let data = null;
    try { data = await res.json(); } catch (_) {}
    if (job.seq !== fcBrep.seq) return; // stale
    if (res.status === 404) { fcBrep.unsupported = true; clearFcBrepPreview(); return; }
    if (!(activeTool === 'fillet' || activeTool === 'chamfer')) return;
    if (res.ok && data && Array.isArray(data.parts)) {
      const part = data.parts.find(p => p.id === job.partId);
      if (part && part.mesh) fcBrepShow(part, job.partId, job.key);
      fcBrep.failedKey = null;
      if (fcTooLarge && fcTooLarge.mode === job.mode && Math.abs(fcTooLarge.reqMm - job.req) < 1e-6) fcTooLarge = null;
      fcRedrawOverlayOnly = true;
      renderFilletChamferOverlay();
      fcRedrawOverlayOnly = false;
    } else {
      const err = (data && data.error) || ('Error ' + res.status);
      fcBrep.failedKey = job.key;
      fcBrepRemoveGroup();
      fcBrepRestoreOriginals();
      fcBrep.shownKey = null;
      const friendly = fcFriendlyError(err, job.req);
      if (friendly && fcState.mode === job.mode) {
        if (friendly.maxMm) fcKnownMax = { maxMm: friendly.maxMm, mode: job.mode, key: fcSelKey() };
        if (!fcValEdited && friendly.maxMm && friendly.maxMm < job.req - 1e-4) {
          const inp = document.getElementById('fc-val');
          if (inp) {
            inp.value = fcFormatAutoFitValue(fcMaxUseMm(friendly.maxMm));
            fcValUnits = prefs.units;
            fcTooLarge = null;
            fcBrep.failedKey = null;
            renderFilletChamferOverlay();
            return;
          }
        }
        fcTooLarge = { maxMm: friendly.maxMm, reqMm: job.req, mode: job.mode };
      }
      fcRedrawOverlayOnly = true;
      renderFilletChamferOverlay();
      fcRedrawOverlayOnly = false;
    }
  } catch (_) {
    // network hiccup: keep whatever preview is showing
  } finally {
    fcBrep.inflight = false;
    if (fcBrep.pending && !fcBrep.timer) fcBrep.timer = setTimeout(fcBrepFlush, 15);
  }
}
let fcRedrawOverlayOnly = false;

// ---- Scale (S) 26-Handle Bounding-Box Cage ----
function rebuildScaleCage() {
  clearGroup(v013OverlayGroup);
  scaleState.handles = [];
  if (activeTool !== 'scale') return;
  const pid = selectedPartId || appState?.parts?.[0]?.id;
  const part = appState?.parts?.find(p => p.id === pid && partShown(p));
  if (!part) return;
  scaleState.partId = part.id;
  const min = new THREE.Vector3(...part.bbox_min);
  const max = new THREE.Vector3(...part.bbox_max);
  const mid = min.clone().add(max).multiplyScalar(0.5);
  const size = max.clone().sub(min);

  const boxGeom = new THREE.BoxGeometry(Math.max(size.x, 0.1), Math.max(size.y, 0.1), Math.max(size.z, 0.1));
  const wf = new THREE.LineSegments(
    new THREE.EdgesGeometry(boxGeom),
    new THREE.LineBasicMaterial({ color: 0xf59e0b, depthTest: false })
  );
  wf.position.copy(mid);
  wf.renderOrder = 960;
  v013OverlayGroup.add(wf);

  const handleSize = Math.max(size.length() * 0.028, 2.2);
  const hGeom = new THREE.BoxGeometry(handleSize, handleSize, handleSize);
  for (const ix of [-1, 0, 1]) {
    for (const iy of [-1, 0, 1]) {
      for (const iz of [-1, 0, 1]) {
        if (ix === 0 && iy === 0 && iz === 0) continue;
        const nonZero = Math.abs(ix) + Math.abs(iy) + Math.abs(iz);
        const kind = nonZero === 3 ? 'corner' : nonZero === 2 ? 'edge' : 'face';
        const pos = new THREE.Vector3(
          ix < 0 ? min.x : ix > 0 ? max.x : mid.x,
          iy < 0 ? min.y : iy > 0 ? max.y : mid.y,
          iz < 0 ? min.z : iz > 0 ? max.z : mid.z
        );
        const anchor = new THREE.Vector3(
          ix < 0 ? max.x : ix > 0 ? min.x : mid.x,
          iy < 0 ? max.y : iy > 0 ? min.y : mid.y,
          iz < 0 ? max.z : iz > 0 ? min.z : mid.z
        );
        const col = kind === 'corner' ? 0x10b981 : kind === 'face' ? 0x22c55e : 0x84cc16;
        const mesh = new THREE.Mesh(hGeom, new THREE.MeshBasicMaterial({ color: col, depthTest: false }));
        mesh.position.copy(pos);
        mesh.renderOrder = 980;
        mesh.userData.scaleHandle = { ix, iy, iz, kind, pos, anchor, size: size.clone() };
        v013OverlayGroup.add(mesh);
        scaleState.handles.push(mesh);
      }
    }
  }
}

async function commitScalePart(partId, origin, factors) {
  const ids = selectedSubtreePartIds(partId);
  let ok = null;
  for (const id of ids) {
    ok = await apiCall('/api/parts/' + id + '/scale', {
      method: 'POST',
      body: {
        origin: [origin.x, origin.y, origin.z],
        factors: [factors[0], factors[1], factors[2]],
      },
    });
  }
  if (ok) {
    const isMirror = factors.some(f => f < 0);
    showToast(isMirror ? 'Mirrored / Flipped part' : 'Scaled (' + factors.map(f => f.toFixed(2)).join(', ') + ')');
    rebuildScaleCage();
  }
}

// ---- Section Plane (X) ----
function syncSectionSliderRange(recenterIfOutOfBounds) {
  const sl = document.getElementById('sec-slider');
  if (!sl) return;
  const box = new THREE.Box3();
  for (const [, entry] of partMeshes.entries()) {
    if (!entry || !entry.mesh || !entry.mesh.visible) continue;
    entry.mesh.updateWorldMatrix(true, false);
    box.expandByObject(entry.mesh);
  }
  if (box.isEmpty()) {
    for (const [, entry] of partMeshes.entries()) {
      if (!entry || !entry.mesh) continue;
      entry.mesh.updateWorldMatrix(true, false);
      box.expandByObject(entry.mesh);
    }
  }
  let mn = -150, mx = 150;
  if (!box.isEmpty()) {
    const n = sectionState.normal.clone().normalize();
    let dMin = Infinity, dMax = -Infinity;
    for (const x of [box.min.x, box.max.x])
      for (const y of [box.min.y, box.max.y])
        for (const z of [box.min.z, box.max.z]) {
          // slider value v satisfies origin = -v * normal -> v = -p . normal
          const v = -(x * n.x + y * n.y + z * n.z);
          if (v < dMin) dMin = v;
          if (v > dMax) dMax = v;
        }
    const margin = Math.max(10, (dMax - dMin) * 0.02);
    mn = Math.floor(dMin - margin);
    mx = Math.ceil(dMax + margin);
  }
  sl.min = String(mn);
  sl.max = String(mx);
  const span = Math.max(1, mx - mn);
  sl.step = span > 500 ? '1' : '0.5';
  const cur = parseFloat(sl.value);
  if (recenterIfOutOfBounds || !Number.isFinite(cur) || cur < mn || cur > mx) {
    const mid = Math.round(((mn + mx) * 0.5) * 2) / 2;
    sl.value = String(mid);
  }
}

function applySectionPlane() {
  activeClippingPlanes.length = 0;
  if (sectionState.enabled) {
    sectionState.threePlane.setFromNormalAndCoplanarPoint(sectionState.normal, sectionState.origin);
    activeClippingPlanes.push(sectionState.threePlane);
  }
  for (const [, entry] of partMeshes.entries()) {
    if (entry.mesh?.material) {
      const mats = Array.isArray(entry.mesh.material) ? entry.mesh.material : [entry.mesh.material];
      for (const mt of mats) {
        if (mt) { mt.clippingPlanes = activeClippingPlanes; mt.needsUpdate = true; }
      }
    }
    if (entry.edges?.material) {
      entry.edges.material.clippingPlanes = activeClippingPlanes;
      entry.edges.material.needsUpdate = true;
    }
  }
  renderSectionPlaneVisual();
  saveSceneMetaToServer();
}

function renderSectionPlaneVisual() {
  clearGroup(sectionState.visualGroup);
  if (!sectionState.enabled || !sectionState.showPlane) return;
  const size = 220;
  const basis = makePlaneBasis([sectionState.normal.x, sectionState.normal.y, sectionState.normal.z]);
  const m = new THREE.Matrix4().makeBasis(basis.u, basis.v, basis.n);
  const planeMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(size, size),
    new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.14, side: THREE.DoubleSide, depthWrite: false })
  );
  planeMesh.quaternion.setFromRotationMatrix(m);
  planeMesh.position.copy(sectionState.origin);
  planeMesh.userData.isSectionPlane = true;
  sectionState.visualGroup.add(planeMesh);

  const half = size * 0.5;
  const corners = [
    [-half, -half], [half, -half], [half, half], [-half, half], [-half, -half]
  ].map(([u, v]) => sectionState.origin.clone().addScaledVector(basis.u, u).addScaledVector(basis.v, v));
  const border = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(corners),
    new THREE.LineBasicMaterial({ color: 0xf97316, depthTest: false })
  );
  border.renderOrder = 955;
  sectionState.visualGroup.add(border);

  const arrowEnd = sectionState.origin.clone().addScaledVector(sectionState.normal, 25);
  const arrowLine = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([sectionState.origin.clone(), arrowEnd]),
    new THREE.LineBasicMaterial({ color: 0xf97316, depthTest: false })
  );
  arrowLine.renderOrder = 956;
  sectionState.visualGroup.add(arrowLine);
}

// ---- HUD Event Wiring ----
function syncArcHudUi() {
  document.querySelectorAll('#hud-arc [data-arcmode]').forEach(b => b.classList.toggle('active', b.dataset.arcmode === arcMode));
  const inp = document.getElementById('arc-segs');
  if (inp) inp.value = String(arcSegments);
}
document.querySelectorAll('#hud-arc [data-arcmode]').forEach(b => {
  b.onclick = () => { arcMode = b.dataset.arcmode; arcState = null; clearGroup(toolPreviewGroup); syncArcHudUi(); };
});
document.getElementById('arc-segs')?.addEventListener('change', (e) => {
  const n = Math.round(parseNumberExpr(e.target.value));
  if (n >= 4 && n <= 128) arcSegments = n;
  else showExprHint(e.target, 'Invalid expression');
});
document.getElementById('arc-segs')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); e.target.dispatchEvent(new Event('change')); }
  else if (e.key === 'Escape') { e.preventDefault(); e.target.value = e.target.dataset.exprOrig ?? e.target.value; clearExprHint(e.target); }
});
document.getElementById('arc-close')?.addEventListener('click', () => setTool('select'));

// v0.1.10: inline hint + "Use Max" button inside the Fillet/Chamfer popover
function fcUpdateHint() {
  const box = document.getElementById('fc-hint');
  if (!box) return;
  const warn = (activeTool === 'fillet' || activeTool === 'chamfer') ? fcOversizeWarning() : null;
  const txt = document.getElementById('fc-hint-text');
  const btn = document.getElementById('fc-use-max');
  if (!warn) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  if (txt) txt.textContent = warn;
  const showMax = fcTooLarge && fcTooLarge.maxMm && Math.abs(fcTooLarge.reqMm - fcRequestedMm()) < 1e-6 && fcTooLarge.mode === fcState.mode;
  if (btn) {
    btn.classList.toggle('hidden', !showMax);
    if (showMax) btn.textContent = 'Use Max (' + fcMaxUseText(fcTooLarge.maxMm) + ')';
  }
}

// Max value to put in the input: slightly under the reported max (0.01 in display units,
// or 1% if that would reach zero) so Apply is guaranteed to succeed.
function fcMaxUseMm(maxMm) {
  const step = prefs.units === 'in' ? 0.01 * MM_PER_IN : 0.01;
  let v = maxMm - step;
  if (v <= 0 || v < maxMm * 0.5) v = maxMm * 0.99;
  return v;
}
function fcMaxUseText(maxMm) {
  const mm = fcMaxUseMm(maxMm);
  if (prefs.units === 'in') return (Math.floor(mm / MM_PER_IN * 1000 + 1e-9) / 1000).toFixed(3) + ' in';
  return (Math.floor(mm * 100 + 1e-9) / 100).toFixed(2) + ' mm';
}

// Turn raw backend errors like:
//   Chamfer failed (distance may be too large for selected edge): TooLarge("... it builds at a distance of 25.39 mm")
// into a friendly, unit-aware message. Returns null for unrelated errors.
function fcFriendlyError(errText, reqMm) {
  const t = String(errText || '');
  if (!/TooLarge|too large/i.test(t)) return null;
  const isFillet = fcState.mode === 'fillet';
  const noun = isFillet ? 'Fillet radius' : 'Chamfer distance';
  let maxMm = null;
  const m = t.match(/builds at a (?:distance|radius) of\s*([0-9]*\.?[0-9]+)\s*mm/i)
    || t.match(/(?:max(?:imum)?|limit)[^0-9]{0,30}([0-9]*\.?[0-9]+)\s*mm/i);
  if (m) maxMm = parseFloat(m[1]);
  if (!(maxMm > 0)) maxMm = null;
  if (maxMm && maxMm >= reqMm) maxMm = null; // nonsense guard
  const msg = maxMm
    ? noun + ' (' + fcFmt(reqMm) + ') is too large for the selected edges — max that fits here is ' + fcFmt(maxMm) + '.'
    : noun + ' (' + fcFmt(reqMm) + ') is too large for the selected edges — try a smaller value.';
  return { msg, maxMm };
}

// ---- CC-115: Tangent Chain edge selection (Fillet / Chamfer) ----
let cc115ChainOn = (() => { try { return localStorage.getItem('chipcad.fcTangentChain') !== '0'; } catch { return true; } })();
function cc115Part(pid) { return appState?.parts?.find(p => p.id === pid) || null; }
function cc115CurveOf(rec) {
  const TC = window.ChipCADTangentChain;
  const part = cc115Part(rec.partId || fcState.partId);
  if (!TC || !part) return null;
  const c = TC.curveOfRecord(part, rec);
  return c >= 0 ? c : null;
}
function cc115FindSelectedIdx(ed) {
  const cEd = cc115CurveOf(ed);
  return fcState.edges.findIndex(x => {
    if (x.partId && ed.partId && x.partId !== ed.partId) return false;
    if (cEd !== null) { const cx = cc115CurveOf(x); if (cx !== null) return cx === cEd; }
    return Math.hypot(x.mid[0] - ed.mid[0], x.mid[1] - ed.mid[1], x.mid[2] - ed.mid[2]) < 1.0;
  });
}
function cc115HandleEdgeClick(ed) {
  const TC = window.ChipCADTangentChain;
  const part = cc115Part(ed.partId);
  const idx = cc115FindSelectedIdx(ed);
  if (idx >= 0) {
    // Clicking a selected edge removes just that one edge (even in Tangent Chain mode)
    fcState.edges.splice(idx, 1);
    cc115LastChain = null;
  } else {
    let add, kind = 'single';
    if (TC && part && cc115ChainOn) {
      camera.getWorldDirection(_cc115Dir);
      const res = TC.chainFor(part, ed, [_cc115Dir.x, _cc115Dir.y, _cc115Dir.z]);
      add = res.edges; kind = res.kind;
    } else if (TC && part) {
      add = [TC.wholeEdge(part, ed)];
    } else {
      add = [ed];
    }
    for (const rec of add) {
      rec.partId = ed.partId;
      if (cc115FindSelectedIdx(rec) < 0) fcState.edges.push(rec);
    }
    cc115LastChain = add.length > 1 ? { kind, n: add.length } : null;
  }
  if (!fcState.edges.length) fcState.partId = null;
}
// ---- CC-123: Face-Click Fillet / Chamfer ----
// Clicking a face selects every boundary edge around that face (outer perimeter + holes).
function cc123FaceEdges(partId, faceIndex) {
  const TC = window.ChipCADTangentChain;
  const part = cc115Part(partId);
  if (!TC || !TC.facePerimeter || !part || faceIndex === undefined || faceIndex === null) return [];
  return TC.facePerimeter(part, faceIndex).map(r => { r.partId = partId; return r; });
}
// Toggle all perimeter edges of a face: if every one is already picked, remove them; otherwise add the missing ones.
function cc123ToggleFace(partId, faceIndex) {
  const recs = cc123FaceEdges(partId, faceIndex);
  if (!recs.length) return false;
  if (fcState.partId && fcState.partId !== partId) fcState.edges = [];
  fcState.allEdges = false;
  const allIn = recs.every(r => cc115FindSelectedIdx(r) >= 0);
  if (allIn) {
    for (const r of recs) { const i = cc115FindSelectedIdx(r); if (i >= 0) fcState.edges.splice(i, 1); }
  } else {
    for (const r of recs) if (cc115FindSelectedIdx(r) < 0) fcState.edges.push(r);
  }
  fcState.partId = fcState.edges.length ? partId : null;
  cc115LastChain = allIn ? null : { kind: 'face', n: recs.length };
  fcTooLarge = null;
  if (!fcValEdited) fcAutoFitSize();
  syncFilletHudUi();
  renderFilletChamferOverlay();
  const n = fcState.edges.length;
  statusHintEl.textContent = (fcState.mode === 'fillet' ? 'Fillet' : 'Chamfer') + ': ' +
    (allIn ? 'removed ' : 'selected ') + recs.length + ' edge' + (recs.length === 1 ? '' : 's') + ' around the clicked face — ' +
    n + ' edge' + (n === 1 ? '' : 's') + ' picked. Click more faces/edges, then Apply / Enter.';
  return true;
}
// Face under the pointer when it is NOT near an edge (edge picking keeps priority).
function cc123FaceAtInterior(e) {
  if (pickPartEdgeAtEvent(e)) return null;
  const hit = cc123PickFace(e);
  if (!hit || !hit.partId || hit.faceIndex === undefined || hit.faceIndex === null) return null;
  if (fcState.partId && hit.partId !== fcState.partId) return null;
  return hit;
}
let cc123HoverFaceEdges = [];
// Face pick that still sees the original solid while the live B-Rep preview hides it.
function cc123PickFace(e) {
  const hidden = (typeof fcBrep !== 'undefined' && fcBrep.hidden) ? fcBrep.hidden.filter(o => o && !o.visible) : [];
  if (!hidden.length) return pickFaceAtEvent(e);
  for (const o of hidden) o.visible = true;
  try { return pickFaceAtEvent(e); } finally { for (const o of hidden) o.visible = false; }
}
let cc115LastChain = null;
const _cc115Dir = new THREE.Vector3();
document.querySelectorAll('[data-fcchain]').forEach(b => {
  b.addEventListener('click', () => {
    cc115ChainOn = b.dataset.fcchain === '1';
    try { localStorage.setItem('chipcad.fcTangentChain', cc115ChainOn ? '1' : '0'); } catch {}
    syncFilletHudUi();
    statusHintEl.textContent = cc115ChainOn
      ? 'Tangent Chain on: click an edge to select its whole tangent chain or closed face loop; click a selected edge to remove just that edge.'
      : 'Single Edge: click edges one at a time; click a selected edge to remove it.';
  });
});

function syncFilletHudUi() {
  document.getElementById('fc-hud-title').textContent = fcState.mode === 'fillet' ? 'Fillet Edges' : 'Chamfer Edges';
  document.getElementById('fc-val-lbl').innerHTML = (fcState.mode === 'fillet' ? 'Radius' : 'Dist') + ' (<span class="u-lbl">' + prefs.units + '</span>)';
  document.getElementById('fc-mode-fillet')?.classList.toggle('active', fcState.mode === 'fillet');
  document.getElementById('fc-mode-chamfer')?.classList.toggle('active', fcState.mode === 'chamfer');
  const cnt = fcState.allEdges ? 'All edges selected' : fcState.edges.length + ' edge' + (fcState.edges.length === 1 ? '' : 's') + ' picked';
  const cntEl = document.getElementById('fc-count');
  if (cntEl) {
    cntEl.textContent = cnt;
    cntEl.classList.add('fc-count-badge');
    cntEl.classList.toggle('has-edges', fcState.allEdges || fcState.edges.length > 0);
  }
  document.getElementById('fc-chain-on')?.classList.toggle('active', cc115ChainOn);
  document.getElementById('fc-chain-off')?.classList.toggle('active', !cc115ChainOn);
}
document.querySelectorAll('[data-fcmode]').forEach(b => {
  b.onclick = () => {
    fcState.mode = b.dataset.fcmode;
    activeTool = fcState.mode;
    fcTooLarge = null;
    if (!fcValEdited) fcAutoFitSize();
    syncFilletHudUi();
    renderFilletChamferOverlay();
  };
});
document.getElementById('fc-all')?.addEventListener('click', () => {
  const pid = fcState.partId || selectedPartId || appState?.parts?.[0]?.id;
  if (!pid) { showToast('No part available', true); return; }
  fcState.partId = pid;
  fcState.allEdges = !fcState.allEdges;
  fcTooLarge = null;
  if (!fcValEdited) fcAutoFitSize();
  syncFilletHudUi();
  renderFilletChamferOverlay();
});
document.getElementById('fc-clear')?.addEventListener('click', () => {
  fcState.edges = []; fcState.allEdges = false; fcState.partId = null;
  fcTooLarge = null;
  if (!fcValEdited) fcAutoFitSize();
  syncFilletHudUi(); renderFilletChamferOverlay();
});
async function applyFilletOrChamfer() {
  const pid = fcState.partId || selectedPartId || appState?.parts?.[0]?.id;
  if (!pid) { showToast('Select a part or click edge(s) first', true); return false; }
  const fcInp = document.getElementById('fc-val');
  const valMm = parseLenMm(fcInp?.value || '');
  if (!Number.isFinite(valMm) || valMm <= 1e-3) {
    if (fcInp && String(fcInp.value || '').trim() && !Number.isFinite(valMm)) showExprHint(fcInp, 'Invalid expression');
    else showToast('Enter a positive radius/distance', true);
    return false;
  }
  if (fcInp) clearExprHint(fcInp);
  if (!fcState.allEdges && fcState.edges.length === 0) { showToast('Click one or more edges, or click All Edges', true); return false; }
  const ep = fcState.mode === 'fillet' ? '/api/parts/' + pid + '/fillet' : '/api/parts/' + pid + '/chamfer';
  const body = fcState.mode === 'fillet'
    ? { edge_points: fcState.edges.map(e => e.mid), all_edges: fcState.allEdges, radius: valMm }
    : { edge_points: fcState.edges.map(e => e.mid), all_edges: fcState.allEdges, distance: valMm };
  let ok = null, errText = null;
  try {
    const res = await fetch(ep, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) errText = data.error || ('Error ' + res.status);
    else {
      if (data.state) applyState(data.state, data.id || (data.ids && data.ids[0]) || null);
      else if (data.parts) applyState(data);
      ok = data;
    }
  } catch (err) {
    errText = 'Connection error: ' + err.message;
  }
  if (ok) {
    fcTooLarge = null;
    fcValEdited = false;
    showToast((fcState.mode === 'fillet' ? 'Fillet' : 'Chamfer') + ' (' + fmtLenUnit(valMm) + ') applied');
    fcState.edges = []; fcState.allEdges = false; fcState.partId = null;
    // CC-66: drop stale selection/hover highlights of the consumed sharp edges so no
    // ghost line hangs where the old edge used to be.
    selectedEdges = [];
    selectedVertex = null;
    hoveredSubEntity = null;
    hoveredFace = null;
    clearHighlights();
    syncFilletHudUi(); renderFilletChamferOverlay();
    refreshHighlights();
    return true;
  } else if (errText) {
    const friendly = fcFriendlyError(errText, valMm);
    if (friendly) {
      fcTooLarge = { maxMm: friendly.maxMm, reqMm: valMm, mode: fcState.mode };
      if (friendly.maxMm) fcKnownMax = { maxMm: friendly.maxMm, mode: fcState.mode, key: fcSelKey() };
      showToast(friendly.msg, true);
      renderFilletChamferOverlay();
    } else {
      showToast(errText, true);
    }
    return false;
  }
  return false;
}
document.getElementById('fc-apply')?.addEventListener('click', applyFilletOrChamfer);
document.getElementById('fc-val')?.addEventListener('input', () => {
  fcValEdited = true;
  fcValUnits = prefs.units;
  renderFilletChamferOverlay();
});
document.getElementById('fc-use-max')?.addEventListener('click', () => {
  if (!fcTooLarge || !fcTooLarge.maxMm) return;
  const inp = document.getElementById('fc-val');
  const txt = fcMaxUseText(fcTooLarge.maxMm);
  inp.value = txt.replace(/ (in|mm)$/, '');
  fcValEdited = true;
  fcValUnits = prefs.units;
  fcTooLarge = null;
  renderFilletChamferOverlay();
  inp.focus();
});
document.getElementById('fc-close')?.addEventListener('click', () => setTool('select'));
// CC-66: Enter in the Fillet/Chamfer value box applies
document.getElementById('fc-val')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); applyFilletOrChamfer(); }
});

function syncFollowMeHud() {
  const st = document.getElementById('fm-status');
  const btn = document.getElementById('fm-run');
  if (!followMeState.profile) {
    st.textContent = 'Step 1: Click a closed 2D profile (or any planar face).';
    btn.disabled = true;
  } else if (!followMeState.path) {
    st.textContent = 'Step 2: Click a path (drawn Line/Arc/Spline chain or face perimeter).';
    btn.disabled = true;
  } else {
    st.textContent = 'Ready: Profile + ' + followMeState.pathLabel;
    btn.disabled = false;
  }
  renderDrawnSketches();
}
document.getElementById('fm-reset')?.addEventListener('click', () => {
  followMeState = { profile: null, path: null, pathLabel: '' };
  syncFollowMeHud();
});
document.getElementById('fm-close')?.addEventListener('click', () => setTool('select'));
document.getElementById('fm-run')?.addEventListener('click', async () => {
  const prof = followMeState.profile;
  const path = followMeState.path;
  if (!prof || !path || !path.length) return;
  const body = {
    shape: prof.kind,
    plane_origin: [prof.planeOrigin.x, prof.planeOrigin.y, prof.planeOrigin.z],
    u_axis: [prof.uAxis.x, prof.uAxis.y, prof.uAxis.z],
    v_axis: [prof.vAxis.x, prof.vAxis.y, prof.vAxis.z],
    normal: [prof.normal.x, prof.normal.y, prof.normal.z],
    path,
  };
  if (prof.kind === 'rect') { body.u_min = prof.uMin; body.u_max = prof.uMax; body.v_min = prof.vMin; body.v_max = prof.vMax; }
  else if (prof.kind === 'circle') { body.u = prof.u; body.v = prof.v; body.radius = prof.radius; }
  else if (prof.kind === 'polygon') { body.points = prof.points; }
  else if (prof.kind === 'profile') { body.segments = prof.segments; }
  const ok = await apiCall('/api/sketch/sweep', { method: 'POST', body });
  if (ok) {
    showToast('Follow Me sweep created');
    followMeState = { profile: null, path: null, pathLabel: '' };
    syncFollowMeHud();
  }
});

// Section Plane HUD wiring
document.querySelectorAll('[data-secaxis]').forEach(b => {
  b.onclick = () => {
    const ax = b.dataset.secaxis;
    sectionState.axis = ax;
    document.querySelectorAll('[data-secaxis]').forEach(x => x.classList.toggle('active', x.dataset.secaxis === ax));
    if (ax === 'x') { sectionState.normal.set(-1, 0, 0); syncSectionSliderRange(true); sectionState.origin.set(parseFloat(document.getElementById('sec-slider').value) || 0, 0, 0); }
    else if (ax === 'y') { sectionState.normal.set(0, -1, 0); syncSectionSliderRange(true); sectionState.origin.set(0, parseFloat(document.getElementById('sec-slider').value) || 0, 0); }
    else if (ax === 'z') { sectionState.normal.set(0, 0, -1); syncSectionSliderRange(true); sectionState.origin.set(0, 0, parseFloat(document.getElementById('sec-slider').value) || 10); }
    else { showToast('Click any 3D face to align Section Plane'); return; }
    sectionState.enabled = true;
    document.getElementById('sec-active').checked = true;
    applySectionPlane();
  };
});
document.getElementById('sec-slider')?.addEventListener('input', (e) => {
  const v = parseFloat(e.target.value) || 0;
  sectionState.origin.copy(sectionState.normal).multiplyScalar(-v);
  sectionState.enabled = true;
  document.getElementById('sec-active').checked = true;
  applySectionPlane();
});
document.getElementById('sec-active')?.addEventListener('change', (e) => {
  sectionState.enabled = e.target.checked;
  applySectionPlane();
});
document.getElementById('sec-show')?.addEventListener('change', (e) => {
  sectionState.showPlane = e.target.checked;
  renderSectionPlaneVisual();
  saveSceneMetaToServer();
});
document.getElementById('sec-flip')?.addEventListener('click', () => {
  sectionState.normal.negate();
  syncSectionSliderRange(false);
  applySectionPlane();
});
document.getElementById('sec-move')?.addEventListener('click', () => {
  sectionState.enabled = true;
  sectionState.showPlane = true;
  applySectionPlane();
  setTool('move');
  showToast('Move (M): Click the orange Section Plane to drag it along its normal');
});
document.getElementById('sec-close')?.addEventListener('click', () => setTool('select'));

// ---- Hook Callbacks Called by Main app.js ----
function cancelV013ToolState() {
  lineState = null;
  arcState = null;
  splineState = null;
  rotRectState = null;
  polyState = null;
  offsetState = null;
  sectionState.draggingMove = null;
  if (scaleState.dragging) {
    const entry = partMeshes.get(scaleState.dragging.partId);
    if (entry?.mesh) { entry.mesh.scale.set(1, 1, 1); entry.mesh.position.set(0, 0, 0); }
    scaleState.dragging = null;
    controls.enabled = true;
  }
  eraserDragging = false;
  erasedPartIdsThisDrag.clear();
  clearGroup(v013OverlayGroup);
}

function refreshV013SceneOverlays() {
  renderDrawnSketches();
  if (activeTool === 'scale') rebuildScaleCage();
  if (activeTool === 'fillet' || activeTool === 'chamfer') renderFilletChamferOverlay();
  if (sectionState.enabled) renderSectionPlaneVisual();
}

function onSetToolV013(tool) {
  if (tool === 'line') {
    statusHintEl.textContent = 'Line (L): Click start point on ground or face. Arrow keys lock X/Y/Z, type length + Enter, close loop for Push/Pull.';
    return true;
  }
  if (tool === 'arc') {
    document.getElementById('hud-arc')?.classList.add('hidden');
    syncArcHudUi();
    statusHintEl.textContent = 'Arc (A): 2-Point default (start, end, bulge). True CAD arc. Type a radius, or a diameter with d.';
    return true;
  }
  if (tool === 'spline') {
    statusHintEl.textContent = 'Spline (K): Click control points on ground or face. Click first point to close profile, or press Enter for open curve.';
    return true;
  }
  if (tool === 'rot_rect') {
    statusHintEl.textContent = 'Rotated Rectangle (Shift+R): Click base start, base end/angle, then width (or type W, L + Enter).';
    return true;
  }
  if (tool === 'polygon') {
    statusHintEl.textContent = 'Polygon (Shift+C): ' + polySides + ' sides. Click center, drag radius (type 8s for sides or radius + Enter).';
    return true;
  }
  if (tool === 'offset') {
    statusHintEl.textContent = 'Offset (F): Click any closed sketch or planar face, drag inward/outward, click or type distance + Enter.';
    return true;
  }
  if (tool === 'follow_me') {
    document.getElementById('hud-followme')?.classList.remove('hidden');
    syncFollowMeHud();
    statusHintEl.textContent = 'Follow Me (Shift+F): Click a closed profile, then click a path (drawn curve or face perimeter).';
    return true;
  }
  if (tool === 'fillet' || tool === 'chamfer') {
    fcState.mode = tool;
    if (!fcState.edges.length && !fcState.allEdges) fcState.partId = null;
    // CC-123: a face selected beforehand -> start with all of that face's perimeter edges picked
    let cc123Seeded = 0;
    if (!fcState.edges.length && !fcState.allEdges && selectedFace && selectedFace.partId) {
      const recs = cc123FaceEdges(selectedFace.partId, selectedFace.faceIndex);
      if (recs.length) {
        fcState.partId = selectedFace.partId;
        fcState.edges = recs;
        cc123Seeded = recs.length;
      }
    }
    fcTooLarge = null;
    // Opening Fillet/Chamfer fresh auto-fits to the selected edge(s) or unit-aware default (3 mm / 0.125 in)
    fcSyncUnits(true);
    document.getElementById('hud-fillet')?.classList.remove('hidden');
    syncFilletHudUi();
    renderFilletChamferOverlay();
    statusHintEl.textContent = cc123Seeded
      ? (tool === 'fillet' ? 'Fillet (G)' : 'Chamfer (Shift+G)') + ': ' + cc123Seeded + ' edge' + (cc123Seeded === 1 ? '' : 's') + ' around the selected face picked — adjust size, then Apply / Enter. Click faces or edges to add/remove.'
      : (tool === 'fillet' ? 'Fillet (G)' : 'Chamfer (Shift+G)') + ': Click 3D edges or a face (all edges around it), or All Edges; type radius/distance + Enter.';
    return true;
  }
  if (tool === 'scale') {
    rebuildScaleCage();
    statusHintEl.textContent = 'Scale (S): Drag corner (uniform), face center (1-axis), or edge (2-axis). Type factor (2, -1 mirror) or length (12in, 100mm).';
    return true;
  }
  if (tool === 'eraser') {
    statusHintEl.textContent = 'Eraser (E): Click or drag-sweep over sketches, guides, dimensions, or parts to delete.';
    return true;
  }
  if (tool === 'trim') {
    statusHintEl.textContent = 'Trim: Click the side of a line to cut it back to the nearest intersection.';
    return true;
  }
  if (tool === 'extend') {
    statusHintEl.textContent = 'Extend: Click near a line end to lengthen it to the next boundary.';
    return true;
  }
  if (tool === 'section') {
    if (window.ChipCADSection && typeof window.ChipCADSection.setEnabled === 'function') {
      sectionState.enabled = false;
      const secChk = document.getElementById('sec-active');
      if (secChk) secChk.checked = false;
      document.getElementById('hud-section')?.classList.add('hidden');
      applySectionPlane();
      window.ChipCADSection.setEnabled(true);
      statusHintEl.textContent = 'Section Plane (X): Slide Depth or drag the orange gizmo. Click X/Y/Z or Pick Face to orient.';
      return true;
    }
    sectionState.enabled = true;
    const secChk = document.getElementById('sec-active');
    if (secChk) secChk.checked = true;
    document.getElementById('hud-section')?.classList.remove('hidden');
    syncSectionSliderRange(true);
    const sv = parseFloat(document.getElementById('sec-slider')?.value) || 0;
    sectionState.origin.copy(sectionState.normal).multiplyScalar(-sv);
    applySectionPlane();
    try { saveSceneMeta(); } catch (_) {}
    statusHintEl.textContent = 'Section Plane (X): Align to X/Y/Z or click any face. Use Move (M) or slider to slide cut.';
    return true;
  }
  return false;
}

function isV013VcbActive() {
  return !!(lineState || arcState || rotRectState || polyState || offsetState ||
    activeTool === 'polygon' || activeTool === 'arc' || activeTool === 'fillet' || activeTool === 'chamfer' ||
    (activeTool === 'scale' && (scaleState.dragging || scaleState.partId)));
}

function handleV013KeyDown(e) {
  if (lineState) {
    if (e.key === 'ArrowRight') { e.preventDefault(); lineState.axisLock = lineState.axisLock === 'x' ? null : 'x'; return true; }
    if (e.key === 'ArrowLeft')  { e.preventDefault(); lineState.axisLock = lineState.axisLock === 'y' ? null : 'y'; return true; }
    if (e.key === 'ArrowUp')    { e.preventDefault(); lineState.axisLock = lineState.axisLock === 'z' ? null : 'z'; return true; }
    if (e.key === 'Enter' && !vcbBuffer) {
      e.preventDefault();
      endLineChain();
      return true;
    }
  }
  if (splineState && e.key === 'Enter' && !vcbBuffer) {
    e.preventDefault();
    finishSpline(false);
    return true;
  }
  if (splineState && e.key.toLowerCase() === 'c' && splineState.ptsUV.length >= 3) {
    e.preventDefault();
    finishSpline(true);
    return true;
  }
  if (rotRectState) {
    if (e.key === 'ArrowRight') { e.preventDefault(); rotRectState.axisLock = rotRectState.axisLock === 'x' ? null : 'x'; return true; }
    if (e.key === 'ArrowLeft')  { e.preventDefault(); rotRectState.axisLock = rotRectState.axisLock === 'y' ? null : 'y'; return true; }
    if (e.key === 'ArrowUp')    { e.preventDefault(); rotRectState.axisLock = rotRectState.axisLock === 'z' ? null : 'z'; return true; }
  }
  return false;
}

function lineWorldPts(st) {
  if (st && st.ptsWorld && st.ptsWorld.length) return st.ptsWorld.map((p) => asVec3(p).clone());
  if (!st || !st.ptsUV) return [];
  return st.ptsUV.map(([u, v]) => uvToWorld(st, u, v, 0));
}

function lineAnchorWorld(st) {
  const pts = lineWorldPts(st);
  return pts.length ? pts[pts.length - 1].clone() : null;
}

function lineCurWorld(st) {
  if (st && st.curWorld) return asVec3(st.curWorld).clone();
  return lineAnchorWorld(st);
}

function lineAxisDir(axis) {
  if (axis === 'x') return new THREE.Vector3(1, 0, 0);
  if (axis === 'y') return new THREE.Vector3(0, 1, 0);
  if (axis === 'z') return new THREE.Vector3(0, 0, 1);
  return null;
}

function commitLineWorldPoint(world) {
  if (!lineState || !world) return;
  const pt = asVec3(world).clone();
  if (!lineState.ptsWorld) lineState.ptsWorld = lineWorldPts(lineState);
  lineState.ptsWorld.push(pt);
  lineState.ptsUV.push(worldToUV(lineState, pt));
  lineState.curUV = worldToUV(lineState, pt);
  lineState.curWorld = pt.clone();
  lineState.axisLock = null;
  lineState.curAxis = null;
  const eng = ensureInferenceEngine();
  if (eng && typeof eng.unlockAll === 'function') eng.unlockAll();
}

function renderLinePreview(st, opts = null) {
  clearGroup(toolPreviewGroup);
  if (!st || !st.ptsUV || !st.ptsUV.length) return;
  const committedPts = lineWorldPts(st).map((p) => p.clone().addScaledVector(asVec3(st.normal || [0, 0, 1]), 0.18));
  if (committedPts.length >= 2) {
    const committedLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(committedPts),
      new THREE.LineBasicMaterial({ color: 0x2563eb, depthTest: false })
    );
    committedLine.renderOrder = 965;
    committedLine.userData = {
      kind: 'line-committed',
      points: committedPts.map(p => [p.x, p.y, p.z]),
    };
    toolPreviewGroup.add(committedLine);
  }
  for (let i = 0; i < committedPts.length; i++) {
    const pt = committedPts[i];
    const isLast = i === committedPts.length - 1;
    const d = Math.max(camera.position.distanceTo(pt), 20);
    const dot = new THREE.Mesh(
      new THREE.SphereGeometry(1, 10, 8),
      new THREE.MeshBasicMaterial({ color: isLast ? 0x10b981 : 0x2563eb, depthTest: false })
    );
    dot.position.copy(pt);
    dot.scale.setScalar(d * (isLast ? 0.007 : 0.005));
    dot.renderOrder = 966;
    dot.userData = { kind: 'line-vertex', index: i, isLast };
    toolPreviewGroup.add(dot);
  }
  const rbUV = opts && opts.rubberBandUV;
  const rbWorld = (opts && opts.rubberBandWorld) || lineCurWorld(st);
  if (rbUV || rbWorld) {
    const fromPt = committedPts[committedPts.length - 1];
    const toPt = (rbWorld || uvToWorld(st, rbUV[0], rbUV[1], 0)).clone().addScaledVector(asVec3(st.normal || [0, 0, 1]), 0.18);
    if (fromPt && toPt && fromPt.distanceTo(toPt) > 1e-4) {
      const col = opts.axis ? MOVE_AXIS_INFO[opts.axis].color : 0x2563eb;
      const rbLine = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([fromPt, toPt]),
        new THREE.LineBasicMaterial({ color: col, depthTest: false })
      );
      rbLine.renderOrder = 965;
      rbLine.userData = {
        kind: 'line-rubberband',
        from: [fromPt.x, fromPt.y, fromPt.z],
        to: [toPt.x, toPt.y, toPt.z],
      };
      toolPreviewGroup.add(rbLine);
    }
  }
}

function updateLineTypingReadout() {
  if (!lineState || !lineState.ptsUV.length) return;
  const prevW = lineAnchorWorld(lineState);
  const curW = lineCurWorld(lineState) || prevW;
  const dist = prevW && curW ? prevW.distanceTo(curW) : 0;
  const axis = lineState.curAxis || lineState.axisLock || null;
  const closeHint = '';
  const typedHint = vcbBuffer ? ' · Typing: ' + vcbBuffer : '';
  setDragReadout(null);
}

function linePlaneBasis(a, b) {
  const dir = b.clone().sub(a);
  if (dir.lengthSq() < 1e-8) dir.set(1, 0, 0);
  dir.normalize();
  let normal = new THREE.Vector3(0, 0, 1);
  if (Math.abs(dir.dot(normal)) > 0.95) normal = new THREE.Vector3(0, 1, 0);
  const vAxis = new THREE.Vector3().crossVectors(normal, dir).normalize();
  normal = new THREE.Vector3().crossVectors(dir, vAxis).normalize();
  return { uAxis: dir, vAxis, normal };
}

function continueLineFrom(pt, template) {
  const p = asVec3(pt).clone();
  const basis = template || lineState || {};
  lineState = {
    planeOrigin: p.clone(),
    uAxis: basis.uAxis ? asVec3(basis.uAxis).clone() : new THREE.Vector3(1, 0, 0),
    vAxis: basis.vAxis ? asVec3(basis.vAxis).clone() : new THREE.Vector3(0, 1, 0),
    normal: basis.normal ? asVec3(basis.normal).clone() : new THREE.Vector3(0, 0, 1),
    targetPartId: basis.targetPartId || null,
    ptsUV: [[0, 0]],
    ptsWorld: [p.clone()],
    curUV: [0, 0],
    curWorld: p.clone(),
    axisLock: null,
    curAxis: null,
  };
}

let linePersistChain = Promise.resolve();
function persistLineEdge(a, b) {
  const run = linePersistChain.then(() => persistLineEdgeNow(a, b));
  linePersistChain = run.catch(() => {});
  return run;
}

let ignoreLineCommitsUntilEscape = false;

async function persistLineEdgeNow(a, b) {
  if (ignoreLineCommitsUntilEscape) return;
  let start = exactSketchPoint(mergeCommittedPoint(weldPointToExisting(asVec3(a))));
  let end = exactSketchPoint(mergeCommittedPoint(weldPointToExisting(asVec3(b))));
  // Split only when the committed point lies on an edge, not near an endpoint.
  splitEdgesAtPoint(start);
  splitEdgesAtPoint(end);
  start = exactSketchPoint(mergeCommittedPoint(start));
  end = exactSketchPoint(mergeCommittedPoint(end));
  dedupeCollinearEdges();
  if (start.distanceTo(end) < 0.2) return;
  const remainders = subtractExistingEdges(start, end);
  if (!remainders.length) {
    const eng = ensureInferenceEngine();
    if (eng && typeof eng.unlockAll === 'function') eng.unlockAll();
    healWeldedFaces();
    if (closedShellReady()) await maybeSolidifyClosedShell();
    continueLineFrom(end, lineState);
    renderLinePreview(lineState);
    syncHudDimsFromLive();
    return;
  }
  let sk = null;
  for (const piece of remainders) {
    const basis = linePlaneBasis(piece[0], piece[1]);
    sk = {
      id: 'sk_' + (nextLocalId++),
      kind: 'polyline',
      closed: false,
      planeOrigin: piece[0].clone(),
      uAxis: basis.uAxis,
      vAxis: basis.vAxis,
      normal: basis.normal,
      worldPoints: [piece[0], piece[1]],
      pathSegs: [{ kind: 'line', a: [piece[0].x, piece[0].y, piece[0].z], b: [piece[1].x, piece[1].y, piece[1].z] }],
    };
    drawnSketches.push(sk);
  }
  dedupeCollinearEdges();
  healWeldedFaces();
  renderDrawnSketches();
  rebuildSnapCache();
  const closing = closedShellReady();
  await commitClientScene('line', 'Line');
  if (closing) await maybeSolidifyClosedShell();
  else await maybeSolidifyClosedShell();
  const eng = ensureInferenceEngine();
  if (eng && typeof eng.unlockAll === 'function') eng.unlockAll();
  continueLineFrom(end, sk);
  renderLinePreview(lineState);
  syncHudDimsFromLive();
}

function endLineChain() {
  ignoreLineCommitsUntilEscape = false;
  lineState = null;
  clearGroup(toolPreviewGroup);
  setDragReadout(null);
  showSnapVisual(null);
  if (typeof hudDims !== 'undefined' && hudDims) hudDims.hide();
  if (typeof clearLiveDrawDims === 'function') clearLiveDrawDims();
}

function finishOpenLineChain() {
  endLineChain();
}

function finishClosedLineLoop() {
  if (!lineState || lineState.ptsUV.length < 3) return;
  const sk = {
    id: 'sk_' + (nextLocalId++),
    kind: 'polygon',
    closed: true,
    planeOrigin: lineState.planeOrigin, uAxis: lineState.uAxis, vAxis: lineState.vAxis, normal: lineState.normal,
    targetPartId: lineState.targetPartId,
    points: lineState.ptsUV.slice(),
  };
  drawnSketches.push(sk);
  lineState = null;
  clearGroup(toolPreviewGroup);
  renderDrawnSketches();
  finalizeSketch(sk);
}

function finishSpline(closed) {
  if (!splineState || splineState.ptsUV.length < (closed ? 3 : 2)) { splineState = null; clearGroup(toolPreviewGroup); return; }
  const segs = catmullRomToCubics(splineState.ptsUV, closed);
  if (closed) {
    const sk = {
      id: 'sk_' + (nextLocalId++),
      kind: 'profile',
      closed: true,
      planeOrigin: splineState.planeOrigin, uAxis: splineState.uAxis, vAxis: splineState.vAxis, normal: splineState.normal,
      targetPartId: splineState.targetPartId,
      segments: segs,
      ctrlUV: splineState.ptsUV.map(p => p.slice()),
    };
    drawnSketches.push(sk);
    splineState = null;
    clearGroup(toolPreviewGroup);
    renderDrawnSketches();
    finalizeSketch(sk);
  } else {
    const wp = [];
    for (const seg of segs) {
      for (let i = 0; i < 10; i++) {
        const t = i / 10, u = 1 - t;
        const cu = u*u*u*seg.p0[0] + 3*u*u*t*seg.p1[0] + 3*u*t*t*seg.p2[0] + t*t*t*seg.p3[0];
        const cv = u*u*u*seg.p0[1] + 3*u*u*t*seg.p1[1] + 3*u*t*t*seg.p2[1] + t*t*t*seg.p3[1];
        wp.push(uvToWorld(splineState, cu, cv, 0));
      }
    }
    const last = splineState.ptsUV[splineState.ptsUV.length - 1];
    wp.push(uvToWorld(splineState, last[0], last[1], 0));
    const pathSegs = [];
    for (let i = 0; i < wp.length - 1; i++) {
      pathSegs.push({ kind: 'line', a: [wp[i].x, wp[i].y, wp[i].z], b: [wp[i + 1].x, wp[i + 1].y, wp[i + 1].z] });
    }
    const splineSk = {
      id: 'sk_' + (nextLocalId++),
      kind: 'spline',
      closed: false,
      planeOrigin: splineState.planeOrigin, uAxis: splineState.uAxis, vAxis: splineState.vAxis, normal: splineState.normal,
      worldPoints: wp,
      pathSegs,
      ctrlUV: splineState.ptsUV.map(p => p.slice()),
    };
    drawnSketches.push(splineSk);
    try { window.ChipCADHistoryOps?.recordSketch?.(splineSk, 'spline'); } catch (_) {}
    splineState = null;
    clearGroup(toolPreviewGroup);
    setDragReadout(null);
    renderDrawnSketches();
    showToast('Saved open Spline path (usable for Follow Me)');
  }
}

function handleV013PointerDown(e) {
  if (activeTool === 'move' && sectionState.enabled && sectionState.showPlane) {
    const rect = renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(sectionState.visualGroup.children, true);
    if (hits.length) {
      const startT = rayAxisParam(e, sectionState.origin, sectionState.normal);
      sectionState.draggingMove = { startT, startOrigin: sectionState.origin.clone(), pointerId: e.pointerId };
      controls.enabled = false;
      e.stopImmediatePropagation();
      return;
    }
  }

  if (activeTool === 'scale' && scaleState.handles.length) {
    const rect = renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(scaleState.handles, false);
    if (hits.length) {
      const h = hits[0].object.userData.scaleHandle;
      const dir = h.pos.clone().sub(h.anchor);
      const baseDist = Math.max(dir.length(), 1e-3);
      const axisDir = dir.clone().normalize();
      const startT = rayAxisParam(e, h.anchor, axisDir);
      scaleState.dragging = {
        partId: scaleState.partId,
        handle: h,
        axisDir,
        baseDist,
        startT,
        factors: [1, 1, 1],
      };
      controls.enabled = false;
      e.stopImmediatePropagation();
      return;
    }
  }

  if (activeTool === 'eraser') {
    eraserDragging = true;
    erasedPartIdsThisDrag.clear();
    controls.enabled = false;
    eraseAtEvent(e);
  }
}

async function eraseAtEvent(e) {
  const edge = pickSketchEdgeSegAtEvent(e, 10);
  if (edge) {
    if (edge.src === (activeSketch && activeSketch.id)) clearActiveSketch();
    removeSketchEdgeAndMerge(edge);
    showToast('Erased edge');
    commitClientScene('eraser', 'Erase edge');
    return true;
  }
  const sk = pickDrawnSketchAtEvent(e, { preferEdge: true });
  if (sk && !sk.closed) {
    if (sk === activeSketch) clearActiveSketch();
    for (const seg of sketchWorldSegments(sk)) removeSketchEdgeAndMerge(seg);
    showToast('Erased sketch');
    commitClientScene('eraser', 'Erase sketch');
    return true;
  }
  const rect = renderer.domElement.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  for (let i = constructionGuides.length - 1; i >= 0; i--) {
    const g = constructionGuides[i];
    const p1 = g.origin.clone().addScaledVector(g.dir, -500).project(camera);
    const p2 = g.origin.clone().addScaledVector(g.dir, 500).project(camera);
    const ax = (p1.x * 0.5 + 0.5) * rect.width, ay = (-p1.y * 0.5 + 0.5) * rect.height;
    const bx = (p2.x * 0.5 + 0.5) * rect.width, by = (-p2.y * 0.5 + 0.5) * rect.height;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    let t = l2 > 1e-4 ? ((mx - ax) * dx + (my - ay) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    if (Math.hypot(mx - (ax + t * dx), my - (ay + t * dy)) < 12) {
      constructionGuides.splice(i, 1);
      renderGuides3D();
      showToast('Erased guide');
      return true;
    }
  }
  for (let i = placedDims.length - 1; i >= 0; i--) {
    const d = placedDims[i];
    const mid = d.p1.clone().add(d.p2).multiplyScalar(0.5).add(d.offsetVec || new THREE.Vector3()).project(camera);
    const sx = (mid.x * 0.5 + 0.5) * rect.width, sy = (-mid.y * 0.5 + 0.5) * rect.height;
    if (Math.hypot(mx - sx, my - sy) < 24) {
      placedDims.splice(i, 1);
      updateDimensionOverlays();
      saveSceneMetaToServer();
      showToast('Erased dimension');
      commitClientScene('dim', 'Erase dimension');
      return true;
    }
  }
  const hit = pickFaceAtEvent(e);
  if (hit && !erasedPartIdsThisDrag.has(hit.partId)) {
    erasedPartIdsThisDrag.add(hit.partId);
    await apiCall('/api/parts/' + hit.partId, { method: 'DELETE' });
    showToast('Erased part (Ctrl+Z to undo)');
    return true;
  }
  return false;
}

window.addEventListener('pointerup', async () => {
  if (sectionState.draggingMove) {
    sectionState.draggingMove = null;
    controls.enabled = true;
    saveSceneMetaToServer();
    return;
  }
  if (scaleState.dragging) {
    const d = scaleState.dragging;
    scaleState.dragging = null;
    controls.enabled = true;
    setDragReadout(null);
    const entry = partMeshes.get(d.partId);
    if (entry?.mesh) { entry.mesh.scale.set(1, 1, 1); entry.mesh.position.set(0, 0, 0); }
    const [sx, sy, sz] = d.factors;
    if (Math.abs(sx - 1) > 1e-3 || Math.abs(sy - 1) > 1e-3 || Math.abs(sz - 1) > 1e-3) {
      await commitScalePart(d.partId, d.handle.anchor, d.factors);
    }
    return;
  }
  if (eraserDragging) {
    eraserDragging = false;
    erasedPartIdsThisDrag.clear();
    controls.enabled = true;
  }
});

function handleV013PointerMove(e) {
  if (sectionState.draggingMove) {
    const t = rayAxisParam(e, sectionState.draggingMove.startOrigin, sectionState.normal);
    const delta = t - sectionState.draggingMove.startT;
    sectionState.origin.copy(sectionState.draggingMove.startOrigin).addScaledVector(sectionState.normal, delta);
    applySectionPlane();
    setDragReadout('Section: ' + fmtLenUnit(sectionState.origin.dot(sectionState.normal) * -1), e);
    return true;
  }

  if (scaleState.dragging) {
    const d = scaleState.dragging;
    const t = rayAxisParam(e, d.handle.anchor, d.axisDir);
    let factor = (t - d.startT + d.baseDist) / d.baseDist;
    if (!e.altKey) factor = Math.round(factor * 20) / 20;
    if (Math.abs(factor) < 0.05) factor = factor < 0 ? -0.05 : 0.05;
    const h = d.handle;
    const sx = h.kind === 'corner' || h.ix !== 0 ? factor : 1;
    const sy = h.kind === 'corner' || h.iy !== 0 ? factor : 1;
    const sz = h.kind === 'corner' || h.iz !== 0 ? factor : 1;
    d.factors = [sx, sy, sz];
    const entry = partMeshes.get(d.partId);
    if (entry?.mesh) {
      entry.mesh.scale.set(sx, sy, sz);
      entry.mesh.position.set(
        h.anchor.x * (1 - sx),
        h.anchor.y * (1 - sy),
        h.anchor.z * (1 - sz)
      );
    }
    setDragReadout((factor < 0 ? 'Mirror ' : 'Scale ') + factor.toFixed(2) + 'x', e);
    return true;
  }

  if (activeTool === 'eraser' && eraserDragging) {
    eraseAtEvent(e);
    return true;
  }

  if (ppDrag) return false;
  if (e.buttons !== 0 && !['offset', 'move', 'rotate', 'tape', 'eraser', 'line', 'arc', 'circle'].includes(activeTool)) return false;

  if (activeTool === 'line') {
    const anchorPt = lineState ? (lineAnchorWorld(lineState) || null) : null;
    const anchorOffPlane = !!(lineState && anchorPt && Math.abs(anchorPt.clone().sub(asVec3(lineState.planeOrigin)).dot(asVec3(lineState.normal))) > 0.2);
    const snap = lineState
      ? findSnap(e, anchorOffPlane
        ? { anchorPt, allowOffPlaneAxes: true }
        : { anchorPt, planeOrigin: lineState.planeOrigin, planeNormal: lineState.normal, allowOffPlaneAxes: true })
      : findSnap(e, { allowOffPlaneAxes: true });
    showSnapVisual(snap, e);
    if (!lineState || !snap) return true;
    const prevWorld = lineAnchorWorld(lineState);
    let world = snap.pos.clone();
    const lockAxis = lineState.axisLock || (snap.locked ? snap.axis : null);
    const lockDir = lineAxisDir(lockAxis);
    if (lockDir && prevWorld) {
      world = snap.pos.clone();
    } else {
      const raw = snapUVStep(...worldToUV(lineState, world), e, snap);
      const prev = lineState.ptsUV[lineState.ptsUV.length - 1];
      const offPlane = Math.abs(world.clone().sub(asVec3(lineState.planeOrigin)).dot(asVec3(lineState.normal))) > 0.2;
      const { uv, axis } = (snap.kind === 'origin' && !lineState.axisLock) || offPlane || snap.axis === 'z'
        ? { uv: raw, axis: snap.axis || null }
        : constrainUVToAxis(lineState, prev, raw, lineState.axisLock, e);
      if (!offPlane && snap.axis !== 'z' && axis) world = uvToWorld(lineState, uv[0], uv[1], 0);
      else if (!offPlane && !snap.axis && snap.kind !== 'endpoint' && snap.kind !== 'origin' && snap.kind !== 'midpoint') world = uvToWorld(lineState, uv[0], uv[1], 0);
      lineState.curAxis = axis || snap.axis || null;
    }
    lineState.curUV = worldToUV(lineState, world);
    lineState.curWorld = world.clone();
    if (lockAxis) lineState.curAxis = lockAxis;
    else if (!lineState.curAxis) lineState.curAxis = snap.axis || null;
    renderLinePreview(lineState, { rubberBandUV: lineState.curUV, rubberBandWorld: world, axis: lineState.curAxis });
    const dist = prevWorld ? prevWorld.distanceTo(world) : 0;
    const closeHint = lineState.ptsUV.length >= 3 && world.distanceTo(lineWorldPts(lineState)[0]) < 4 ? ' · Close Loop!' : '';
    const typedHint = vcbBuffer ? ' · Typing: ' + vcbBuffer : '';
    setDragReadout(null);
    applyHudLocksToLive();
    syncHudDimsFromLive();
    return true;
  }

  if (activeTool === 'arc') {
    const snap = arcState
      ? findSnap(e, { planeOrigin: arcState.planeOrigin, planeNormal: arcState.normal })
      : findSnap(e);
    showSnapVisual(snap, e);
    if (!arcState || !snap) return true;
    const uv = snapUVStep(...worldToUV(arcState, snap.pos), e, snap);
    clearGroup(toolPreviewGroup);
    if (arcState.phase === 1) {
      const p0 = uvToWorld(arcState, arcState.p0[0], arcState.p0[1], 0.18);
      const p1 = uvToWorld(arcState, uv[0], uv[1], 0.18);
      toolPreviewGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([p0, p1]), new THREE.LineBasicMaterial({ color: 0x0ea5e9, depthTest: false })));
      const d = Math.hypot(uv[0] - arcState.p0[0], uv[1] - arcState.p0[1]);
      setDragReadout(null);
    } else if (arcState.phase === 2) {
      let circ = null, badge = '';
      if (arcState.mode === '2pt') {
        const mid = [(arcState.p0[0] + arcState.p1[0]) * 0.5, (arcState.p0[1] + arcState.p1[1]) * 0.5];
        const chord = Math.hypot(arcState.p1[0] - arcState.p0[0], arcState.p1[1] - arcState.p0[1]);
        const perp = [-(arcState.p1[1] - arcState.p0[1]) / chord, (arcState.p1[0] - arcState.p0[0]) / chord];
        let bulge = (uv[0] - mid[0]) * perp[0] + (uv[1] - mid[1]) * perp[1];
        if (Math.abs(Math.abs(bulge) - chord * 0.5) < Math.max(2.0, chord * 0.05)) {
          bulge = Math.sign(bulge || 1) * chord * 0.5;
          badge = ' · Half-Circle';
        }
        const apex = [mid[0] + perp[0] * bulge, mid[1] + perp[1] * bulge];
        circ = computeCircleFrom3Pts(arcState.p0, apex, arcState.p1);
        if (circ) badge = 'R ' + fmtLenUnit(circ.radius) + ' · Bulge ' + fmtLenUnit(Math.abs(bulge)) + badge;
      } else if (arcState.mode === '3pt') {
        circ = computeCircleFrom3Pts(arcState.p0, arcState.p1, uv);
        if (circ) badge = '3-Pt Arc R ' + fmtLenUnit(circ.radius);
      } else {
        const r = Math.hypot(arcState.p1[0] - arcState.p0[0], arcState.p1[1] - arcState.p0[1]);
        const a0 = Math.atan2(arcState.p1[1] - arcState.p0[1], arcState.p1[0] - arcState.p0[0]);
        const a1 = Math.atan2(uv[1] - arcState.p0[1], uv[0] - arcState.p0[0]);
        let sweep = (a1 - a0 + Math.PI * 4) % (Math.PI * 2);
        if (sweep > Math.PI * 1.99) sweep = Math.PI * 2;
        circ = { center: arcState.p0, radius: r, start: a0, sweep };
        badge = 'Center Arc ' + (sweep * 180 / Math.PI).toFixed(1) + '° · R ' + fmtLenUnit(r);
      }
      arcState.curArc = circ;
      if (circ) {
        const pts3 = [];
        const previewSteps = 96;
        for (let i = 0; i <= previewSteps; i++) {
          const a = circ.start + circ.sweep * (i / previewSteps);
          pts3.push(uvToWorld(arcState, circ.center[0] + circ.radius * Math.cos(a), circ.center[1] + circ.radius * Math.sin(a), 0.18));
        }
        toolPreviewGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts3), new THREE.LineBasicMaterial({ color: 0x06b6d4, depthTest: false })));
        setDragReadout(null);
        const chord = arcState.p0 && arcState.p1 ? Math.hypot(arcState.p1[0] - arcState.p0[0], arcState.p1[1] - arcState.p0[1]) : 0;
        const a0 = uvToWorld(arcState, arcState.p0[0], arcState.p0[1], 0);
        const a1 = uvToWorld(arcState, (arcState.p1 || uv)[0], (arcState.p1 || uv)[1], 0);
        const chordDir = a1.clone().sub(a0);
        const aOff = chordDir.lengthSq() > 1e-8
          ? new THREE.Vector3().crossVectors(asVec3(arcState.normal || new THREE.Vector3(0, 0, 1)), chordDir).normalize().multiplyScalar(12)
          : (arcState.vAxis ? asVec3(arcState.vAxis).multiplyScalar(12) : new THREE.Vector3(0, 12, 0));
        clearLiveDrawDims();
        if (chord > 0.2) drawLiveDim(a0, a1, aOff);
        const aAt = liveDimAnchor(a0, a1, aOff);
        if (typeof hudDims !== 'undefined' && hudDims) {
          hudDims.show('arc', [
            { id: 'chord', label: 'Chord', text: fmtLen(chord), value: chord, x: aAt.x, y: aAt.y },
            { id: 'radius', label: 'R', text: 'R ' + fmtLen(circ.radius), value: circ.radius, x: aAt.x + 56, y: aAt.y + 22 },
          ], aAt.x, aAt.y);
        }
      }
    }
    return true;
  }

  if (activeTool === 'spline') {
    const snap = splineState
      ? findSnap(e, { planeOrigin: splineState.planeOrigin, planeNormal: splineState.normal })
      : findSnap(e);
    showSnapVisual(snap, e);
    if (!splineState || !snap) return true;
    const uv = snapUVStep(...worldToUV(splineState, snap.pos), e, snap);
    splineState.curUV = uv;
    const allPts = [...splineState.ptsUV, uv];
    const segs = catmullRomToCubics(allPts, false);
    const pts3 = [];
    for (const seg of segs) {
      for (let i = 0; i <= 10; i++) {
        const t = i / 10, u = 1 - t;
        const cu = u*u*u*seg.p0[0] + 3*u*u*t*seg.p1[0] + 3*u*t*t*seg.p2[0] + t*t*t*seg.p3[0];
        const cv = u*u*u*seg.p0[1] + 3*u*u*t*seg.p1[1] + 3*u*t*t*seg.p2[1] + t*t*t*seg.p3[1];
        pts3.push(uvToWorld(splineState, cu, cv, 0.18));
      }
    }
    clearGroup(toolPreviewGroup);
    if (pts3.length >= 2) {
      toolPreviewGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts3), new THREE.LineBasicMaterial({ color: 0x8b5cf6, depthTest: false })));
    }
    const closeHint = splineState.ptsUV.length >= 3 && Math.hypot(uv[0] - splineState.ptsUV[0][0], uv[1] - splineState.ptsUV[0][1]) < 4 ? ' · Click to Close Profile!' : '';
    setDragReadout('Spline (' + splineState.ptsUV.length + ' pts)' + closeHint, e);
    return true;
  }

  if (activeTool === 'rot_rect') {
    const snap = rotRectState
      ? findSnap(e, { planeOrigin: rotRectState.planeOrigin, planeNormal: rotRectState.normal })
      : findSnap(e);
    showSnapVisual(snap, e);
    if (!rotRectState || !snap) return true;
    const raw = snapUVStep(...worldToUV(rotRectState, snap.pos), e, snap);
    clearGroup(toolPreviewGroup);
    if (rotRectState.phase === 1) {
      const { uv, axis } = constrainUVToAxis(rotRectState, rotRectState.p0, raw, rotRectState.axisLock, e);
      rotRectState.p1 = uv;
      const len = Math.hypot(uv[0] - rotRectState.p0[0], uv[1] - rotRectState.p0[1]);
      const ang = Math.atan2(uv[1] - rotRectState.p0[1], uv[0] - rotRectState.p0[0]) * 180 / Math.PI;
      toolPreviewGroup.add(new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([uvToWorld(rotRectState, rotRectState.p0[0], rotRectState.p0[1], 0.18), uvToWorld(rotRectState, uv[0], uv[1], 0.18)]),
        new THREE.LineBasicMaterial({ color: axis ? MOVE_AXIS_INFO[axis].color : 0x2563eb, depthTest: false })
      ));
      setDragReadout('Base: ' + fmtLenUnit(len) + ' @ ' + ang.toFixed(1) + '°', e);
    } else if (rotRectState.phase === 2) {
      const dx = rotRectState.p1[0] - rotRectState.p0[0], dy = rotRectState.p1[1] - rotRectState.p0[1];
      const baseLen = Math.hypot(dx, dy);
      const perp = [-dy / baseLen, dx / baseLen];
      const w = (raw[0] - rotRectState.p0[0]) * perp[0] + (raw[1] - rotRectState.p0[1]) * perp[1];
      rotRectState.width = w;
      const p2 = [rotRectState.p1[0] + perp[0] * w, rotRectState.p1[1] + perp[1] * w];
      const p3 = [rotRectState.p0[0] + perp[0] * w, rotRectState.p0[1] + perp[1] * w];
      renderSketchShape({
        kind: 'polygon',
        planeOrigin: rotRectState.planeOrigin, uAxis: rotRectState.uAxis, vAxis: rotRectState.vAxis, normal: rotRectState.normal,
        points: [rotRectState.p0, rotRectState.p1, p2, p3],
      });
      setDragReadout('Rot Rect: ' + fmtLenUnit(baseLen) + ' × ' + fmtLenUnit(Math.abs(w)), e);
    }
    syncHudDimsFromLive();
    return true;
  }

  if (activeTool === 'polygon') {
    const snap = polyState
      ? findSnap(e, { planeOrigin: polyState.planeOrigin, planeNormal: polyState.normal })
      : findSnap(e);
    showSnapVisual(snap, e);
    if (!polyState || !snap) return true;
    const uv = snapUVStep(...worldToUV(polyState, snap.pos), e, snap);
    const r = Math.hypot(uv[0] - polyState.u0, uv[1] - polyState.v0);
    const ang = Math.atan2(uv[1] - polyState.v0, uv[0] - polyState.u0);
    polyState.radius = r;
    polyState.angle = ang;
    const pts = [];
    for (let i = 0; i < polySides; i++) {
      const a = ang + (i / polySides) * Math.PI * 2;
      pts.push([polyState.u0 + r * Math.cos(a), polyState.v0 + r * Math.sin(a)]);
    }
    renderSketchShape({
      kind: 'polygon',
      planeOrigin: polyState.planeOrigin, uAxis: polyState.uAxis, vAxis: polyState.vAxis, normal: polyState.normal,
      points: pts,
    });
    setDragReadout(polySides + '-gon · R ' + fmtLenUnit(r), e);
    return true;
  }

  if (activeTool === 'offset') {
    if (!offsetState) {
      showSnapVisual(null);
      return false;
    }
    const src = offsetState.sourceSketch;
    const pt = rayIntersectPlane(e, src.planeOrigin, src.normal);
    if (!pt) return true;
    const [u, v] = worldToUV(src, pt);
    const [cu, cv] = sketchCentroidUV(src);
    const outline = sampleSketchOutlineUV(src);
    let minD = Infinity;
    for (let i = 0; i < outline.length; i++) {
      const a = outline[i], b = outline[(i + 1) % outline.length];
      const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
      let t = l2 > 1e-6 ? ((u - a[0]) * dx + (v - a[1]) * dy) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(u - (a[0] + t * dx), v - (a[1] + t * dy));
      if (d < minD) minD = d;
    }
    const avgR = outline.reduce((s, p) => s + Math.hypot(p[0] - cu, p[1] - cv), 0) / Math.max(1, outline.length);
    const curR = Math.hypot(u - cu, v - cv);
    let dist = curR >= avgR ? minD : -minD;
    if (!e.altKey) {
      const step = prefs.units === 'in' ? 3.175 : 1.0;
      dist = Math.round(dist / step) * step;
    }
    offsetState.distMm = dist;
    const newPts = offsetPolygonJS(outline, dist);
    if (newPts) {
      offsetState.previewSketch = {
        id: 'sk_' + (nextLocalId++),
        kind: 'polygon',
        closed: true,
        planeOrigin: src.planeOrigin, uAxis: src.uAxis, vAxis: src.vAxis, normal: src.normal,
        targetPartId: src.targetPartId || null,
        points: newPts,
      };
      renderSketchShape(offsetState.previewSketch, 0x10b981);
      setDragReadout(null);
      clearLiveDrawDims();
      const srcUv = sampleSketchOutlineUV(src)[0] || [0, 0];
      const dstUv = sampleSketchOutlineUV(offsetState.previewSketch)[0] || srcUv;
      const a = uvToWorld(src, srcUv[0], srcUv[1], 0);
      const b = uvToWorld(offsetState.previewSketch, dstUv[0], dstUv[1], 0);
      const off = asVec3(src.normal).multiplyScalar(0);
      const perp = new THREE.Vector3().crossVectors(asVec3(src.normal), b.clone().sub(a));
      if (perp.lengthSq() > 1e-8) perp.normalize().multiplyScalar(10);
      if (a.distanceTo(b) > 0.2) drawLiveDim(a, b, perp);
      const oAt = liveDimAnchor(a, b, perp);
      if (typeof hudDims !== 'undefined' && hudDims) hudDims.show('offset', [{ id: 'distance', label: 'Offset', text: fmtLen(dist), value: dist, x: oAt.x, y: oAt.y }], oAt.x, oAt.y);
      void off;
    } else {
      offsetState.previewSketch = null;
      setDragReadout('Offset too large inward', e);
    }
    return true;
  }

  if (activeTool === 'fillet' || activeTool === 'chamfer') {
    const hover = pickPartEdgeAtEvent(e);
    // CC-123: hovering the interior of a face previews that face's perimeter edges
    const fh = hover ? null : cc123FaceAtInterior(e);
    cc123HoverFaceEdges = fh ? cc123FaceEdges(fh.partId, fh.faceIndex) : [];
    renderFilletChamferOverlay(hover);
    return true;
  }

  return false;
}

function maybeAutoDimensionOffset(src, sk, distMm) {
  if (!prefs.autoDims || !src || !sk) return;
  const a = uvToWorld(src, ...(sampleSketchOutlineUV(src)[0] || [0, 0]), 0);
  const b = uvToWorld(sk, ...(sampleSketchOutlineUV(sk)[0] || [0, 0]), 0);
  const d = {
    id: 'dim_' + (nextLocalId++),
    partId: src.targetPartId || null,
    p1: a, p2: b,
    offsetVec: (src.normal ? asVec3(src.normal) : new THREE.Vector3(0, 0, 1)).multiplyScalar(10),
    label: fmtLenUnit(Math.abs(distMm)),
  };
  placedDims.push(d);
  updateDimensionOverlays();
}

function maybeAutoDimensionPushPull(faceSel, distMm) {
  if (!faceSel || !faceSel.face) return;
  const c = faceSel.face.centroid ? asVec3(faceSel.face.centroid) : asVec3(faceSel.hitPoint);
  const n = faceSel.face.normal ? asVec3(faceSel.face.normal).normalize() : new THREE.Vector3(0, 0, 1);
  placedDims.push({
    id: 'dim_' + (nextLocalId++),
    partId: faceSel.partId,
    p1: c.clone(),
    p2: c.clone().addScaledVector(n, distMm),
    offsetVec: new THREE.Vector3(12, 0, 0),
  });
  updateDimensionOverlays();
}

function collectTrimCutters(skipId) {
  const segs = [];
  for (const sk of drawnSketches) {
    if (sk.id === skipId) continue;
    segs.push(...sketchWorldSegments(sk));
  }
  for (const part of appState?.parts || []) {
    const entry = partMeshes.get(part.id);
    const edges = entry?.mesh?.edges || part.mesh?.edges;
    if (!edges) continue;
    for (let i = 0; i < edges.length; i += 6) {
      segs.push({ a: [edges[i], edges[i + 1], edges[i + 2]], b: [edges[i + 3], edges[i + 4], edges[i + 5]] });
    }
  }
  return segs;
}

function applyTrimOrExtend(e, mode) {
  const Ops = window.ChipCADOps;
  if (!Ops) return false;
  const sk = pickDrawnSketchAtEvent(e);
  if (!sk) { showToast(mode === 'trim' ? 'Click a line to trim' : 'Click a line end to extend'); return true; }
  const segs = sketchWorldSegments(sk);
  if (!segs.length) return true;
  const hit = pickDrawnSketchAtEvent(e);
  void hit;
  const rect = renderer.domElement.getBoundingClientRect();
  const mx = e.clientX, my = e.clientY;
  let best = segs[0], bestD = Infinity, bestT = 0.5;
  for (const seg of segs) {
    const a = asVec3(seg.a).project(camera), b = asVec3(seg.b).project(camera);
    const ax = rect.left + (a.x * 0.5 + 0.5) * rect.width, ay = rect.top + (-a.y * 0.5 + 0.5) * rect.height;
    const bx = rect.left + (b.x * 0.5 + 0.5) * rect.width, by = rect.top + (-b.y * 0.5 + 0.5) * rect.height;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    let t = l2 > 1e-6 ? ((mx - ax) * dx + (my - ay) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(mx - (ax + t * dx), my - (ay + t * dy));
    if (d < bestD) { bestD = d; best = seg; bestT = t; }
  }
  const cutters = collectTrimCutters(sk.id);
  let result = null;
  if (mode === 'trim') result = Ops.trimSegment(best, bestT, cutters);
  else result = Ops.extendSegment(best, bestT < 0.5 ? 'a' : 'b', cutters);
  if (!result) { showToast(mode === 'trim' ? 'No intersection to trim to' : 'No boundary to extend to', true); return true; }
  const idx = drawnSketches.indexOf(sk);
  if (idx >= 0) drawnSketches.splice(idx, 1);
  const a = asVec3(result.a), b = asVec3(result.b);
  drawnSketches.push({
    id: 'sk_' + (nextLocalId++),
    kind: 'polyline',
    closed: false,
    planeOrigin: sk.planeOrigin ? asVec3(sk.planeOrigin) : a.clone(),
    uAxis: sk.uAxis ? asVec3(sk.uAxis) : new THREE.Vector3(1, 0, 0),
    vAxis: sk.vAxis ? asVec3(sk.vAxis) : new THREE.Vector3(0, 1, 0),
    normal: sk.normal ? asVec3(sk.normal) : new THREE.Vector3(0, 0, 1),
    worldPoints: [a, b],
  });
  healWeldedFaces();
  renderDrawnSketches();
  commitClientScene(mode, mode === 'trim' ? 'Trim' : 'Extend');
  showToast(mode === 'trim' ? 'Trimmed line' : 'Extended line');
  return true;
}

async function handleV013PointerUp(e) {
  if (activeTool === 'trim') return applyTrimOrExtend(e, 'trim');
  if (activeTool === 'extend') return applyTrimOrExtend(e, 'extend');
  if (activeTool === 'push_pull' && lastPushPullDistance != null) {
    const now = performance.now();
    handleV013PointerUp._ppClick = handleV013PointerUp._ppClick || { t: 0, x: 0, y: 0 };
    const prev = handleV013PointerUp._ppClick;
    const dbl = (now - prev.t) < 400 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 8;
    handleV013PointerUp._ppClick = { t: now, x: e.clientX, y: e.clientY };
    if (dbl) {
      const hit = pickFaceAtEvent(e) || pickSketchFaceAtEvent(e);
      if (hit) {
        const dist = lastPushPullDistance;
        if (hit.sketch) {
          await commitSketchExtrude(hit.sketch, dist, !!e.ctrlKey || sketchExtrudeMakesNewPart(), false);
        } else {
          if (e.ctrlKey) ppSetMode('new');
          selectedFace = { partId: hit.partId, faceIndex: hit.faceIndex, face: hit.face, hitPoint: [hit.point.x, hit.point.y, hit.point.z] };
          ppDistInput.value = fmtLen(dist);
          await applyPushPull();
        }
        return true;
      }
    }
  }
  if (activeTool === 'eraser') return true;

  if (activeTool === 'section' && sectionState.axis === 'face') {
    const hit = pickFaceAtEvent(e);
    if (hit && hit.face && hit.face.normal) {
      sectionState.origin.set(...hit.face.centroid);
      sectionState.normal.set(-hit.face.normal[0], -hit.face.normal[1], -hit.face.normal[2]).normalize();
      sectionState.enabled = true;
      document.getElementById('sec-active').checked = true;
      applySectionPlane();
      showToast('Section Plane aligned to clicked face');
    }
    return true;
  }

  if (activeTool === 'line') {
    if (!lineState) {
      clearActiveSketch(); hideHuds();
      const snap = findSnap(e, { ...sketchPlaneSnapOpts(e), allowOffPlaneAxes: true });
      if (!snap) return true;
      const fh = snap.faceHit;
      const basis = sketchDrawPlane
        ? { u: sketchDrawPlane.uAxis.clone(), v: sketchDrawPlane.vAxis.clone(), n: sketchDrawPlane.normal.clone() }
        : makePlaneBasis(fh?.face?.normal || [0, 0, 1]);
      const planeOrigin = sketchDrawPlane ? sketchDrawPlane.planeOrigin.clone() : snap.pos.clone();
      const rel = snap.pos.clone().sub(planeOrigin);
      const startUV = sketchDrawPlane ? [rel.dot(basis.u), rel.dot(basis.v)] : [0, 0];
      lineState = {
        planeOrigin,
        uAxis: basis.u, vAxis: basis.v, normal: basis.n,
        targetPartId: sketchDrawPlane ? (sketchDrawPlane.targetPartId || null) : (fh?.partId || null),
        ptsUV: [startUV],
        ptsWorld: [exactSketchPoint(snap.pos)],
        curUV: startUV.slice(),
        curWorld: snap.pos.clone(),
        axisLock: null,
        curAxis: null,
      };
      renderLinePreview(lineState);
      renderer.render(scene, camera);
      syncHudDimsFromLive();
      statusHintEl.textContent = 'Click next point (type length + Enter, Arrow keys lock X/Y/Z, click first point to close loop, Enter for open path).';
    } else {
      applyHudLocksToLive();
      const uv = lineState.curUV || [0, 0];
      const prevWorld = lineWorldPts(lineState).slice(-1)[0];
      const worldNow = lineCurWorld(lineState) || uvToWorld(lineState, uv[0], uv[1], 0);
      if (prevWorld && prevWorld.distanceTo(worldNow) < 0.2) return true;
      let welded = exactSketchPoint(mergeCommittedPoint(weldPointToExisting(worldNow)));
      const clickAxis = lineState.axisLock || lineState.curAxis;
      if (clickAxis && lineAxisDir(clickAxis)) {
        welded = axisClickEndpoint(prevWorld, clickAxis, welded);
      }
      if (welded.distanceTo(worldNow) > 1e-6) {
        const wuv = worldToUV(lineState, welded);
        uv[0] = wuv[0]; uv[1] = wuv[1];
      }
      const startWorld = lineWorldPts(lineState)[0];
      const closesOwn = lineState.ptsUV.length >= 3 && welded.distanceTo(startWorld) < 4.0;
      const closesOther = drawnSketches.some(sk => {
        if (sk.closed) return false;
        const ends = (sk.worldPoints || []).map(asVec3);
        if (ends.length < 2) return false;
        return welded.distanceTo(ends[0]) < 0.4 || welded.distanceTo(ends[ends.length - 1]) < 0.4;
      }) && lineState.ptsUV.length >= 2 && (welded.distanceTo(startWorld) < 0.4 || closesOwn);
      void closesOwn;
      void closesOther;
      void startWorld;
      await persistLineEdge(prevWorld, welded);
      renderer.render(scene, camera);
    }
    return true;
  }

  if (activeTool === 'arc') {
    const snap = arcState
      ? findSnap(e, { planeOrigin: arcState.planeOrigin, planeNormal: arcState.normal })
      : findSnap(e, sketchPlaneSnapOpts(e));
    if (!snap) return true;
    if (!arcState) {
      clearActiveSketch();
      const autoPick = sketchDrawPlane ? null : autoStartPlaneBasis(snap, e);
      const fh = autoPick ? autoPick.fh : snap.faceHit;
      const basis = sketchDrawPlane
        ? { u: sketchDrawPlane.uAxis.clone(), v: sketchDrawPlane.vAxis.clone(), n: sketchDrawPlane.normal.clone() }
        : autoPick.basis;
      const planeOrigin = sketchDrawPlane ? sketchDrawPlane.planeOrigin.clone() : snap.pos.clone();
      const rel = snap.pos.clone().sub(planeOrigin);
      const p0 = sketchDrawPlane ? [rel.dot(basis.u), rel.dot(basis.v)] : [0, 0];
      arcState = {
        mode: arcMode,
        planeOrigin,
        uAxis: basis.u, vAxis: basis.v, normal: basis.n,
        targetPartId: sketchDrawPlane ? (sketchDrawPlane.targetPartId || null) : (fh?.partId || null),
        phase: 1,
        p0, p1: null, curArc: null,
      };
    } else if (arcState.phase === 1) {
      arcState.p1 = snapUVStep(...worldToUV(arcState, snap.pos), e, snap);
      arcState.phase = 2;
    } else if (arcState.phase === 2 && arcState.curArc) {
      const c = arcState.curArc;
      const pStart = [c.center[0] + c.radius * Math.cos(c.start), c.center[1] + c.radius * Math.sin(c.start)];
      const pEnd = [c.center[0] + c.radius * Math.cos(c.start + c.sweep), c.center[1] + c.radius * Math.sin(c.start + c.sweep)];
      const fullCircle = Math.abs(Math.abs(c.sweep) - Math.PI * 2) < 1e-3;
      const sk = fullCircle ? {
        id: 'sk_' + (nextLocalId++),
        kind: 'circle',
        closed: true,
        planeOrigin: arcState.planeOrigin, uAxis: arcState.uAxis, vAxis: arcState.vAxis, normal: arcState.normal,
        targetPartId: arcState.targetPartId,
        u: c.center[0], v: c.center[1], radius: c.radius,
      } : {
        id: 'sk_' + (nextLocalId++),
        kind: 'arc',
        closed: true,
        planeOrigin: arcState.planeOrigin, uAxis: arcState.uAxis, vAxis: arcState.vAxis, normal: arcState.normal,
        targetPartId: arcState.targetPartId,
        center: [c.center[0], c.center[1]],
        radius: c.radius,
        start: c.start,
        sweep: c.sweep,
        segments: [
          { kind: 'arc', center: [c.center[0], c.center[1]], radius: c.radius, start: c.start, sweep: c.sweep },
          { kind: 'line', a: pEnd, b: pStart },
        ],
      };
      drawnSketches.push(sk);
      arcState = null;
      clearGroup(toolPreviewGroup);
      renderDrawnSketches();
      finalizeSketch(sk);
    }
    return true;
  }

  if (activeTool === 'spline') {
    const snap = splineState
      ? findSnap(e, { planeOrigin: splineState.planeOrigin, planeNormal: splineState.normal })
      : findSnap(e);
    if (!snap) return true;
    if (!splineState) {
      clearActiveSketch(); hideHuds();
      const fh = snap.faceHit;
      const basis = makePlaneBasis(fh?.face?.normal || [0, 0, 1]);
      splineState = {
        planeOrigin: snap.pos.clone(),
        uAxis: basis.u, vAxis: basis.v, normal: basis.n,
        targetPartId: fh?.partId || null,
        ptsUV: [[0, 0]],
        curUV: [0, 0],
      };
    } else {
      const uv = splineState.curUV || snapUVStep(...worldToUV(splineState, snap.pos), e, snap);
      if (splineState.ptsUV.length >= 3 && Math.hypot(uv[0] - splineState.ptsUV[0][0], uv[1] - splineState.ptsUV[0][1]) < 4.5) {
        finishSpline(true);
      } else {
        splineState.ptsUV.push(uv);
      }
    }
    return true;
  }

  if (activeTool === 'rot_rect') {
    const snap = rotRectState
      ? findSnap(e, { planeOrigin: rotRectState.planeOrigin, planeNormal: rotRectState.normal })
      : findSnap(e, sketchPlaneSnapOpts(e));
    if (!snap) return true;
    if (!rotRectState) {
      clearActiveSketch(); hideHuds();
      const lockedBasis = sketchDrawPlane
        ? { u: sketchDrawPlane.uAxis.clone(), v: sketchDrawPlane.vAxis.clone(), n: sketchDrawPlane.normal.clone() }
        : null;
      const autoPick = lockedBasis ? { fh: snap.faceHit } : autoStartPlaneBasis(snap, e);
      const fh = autoPick.fh;
      const basis = lockedBasis || autoPick.basis;
      rotRectState = {
        planeOrigin: snap.pos.clone(),
        uAxis: basis.u, vAxis: basis.v, normal: basis.n,
        targetPartId: fh?.partId || null,
        phase: 1, p0: [0, 0], p1: [0, 0], width: 0, axisLock: null,
      };
    } else if (rotRectState.phase === 1) {
      if (Math.hypot(rotRectState.p1[0] - rotRectState.p0[0], rotRectState.p1[1] - rotRectState.p0[1]) < 0.2) return true;
      rotRectState.phase = 2;
    } else if (rotRectState.phase === 2) {
      const dx = rotRectState.p1[0] - rotRectState.p0[0], dy = rotRectState.p1[1] - rotRectState.p0[1];
      const baseLen = Math.hypot(dx, dy);
      if (baseLen < 0.2 || Math.abs(rotRectState.width) < 0.2) { showToast('Rectangle too small', true); return true; }
      const perp = [-dy / baseLen, dx / baseLen];
      const p2 = [rotRectState.p1[0] + perp[0] * rotRectState.width, rotRectState.p1[1] + perp[1] * rotRectState.width];
      const p3 = [rotRectState.p0[0] + perp[0] * rotRectState.width, rotRectState.p0[1] + perp[1] * rotRectState.width];
      const sk = {
        id: 'sk_' + (nextLocalId++),
        kind: 'polygon',
        closed: true,
        planeOrigin: rotRectState.planeOrigin, uAxis: rotRectState.uAxis, vAxis: rotRectState.vAxis, normal: rotRectState.normal,
        targetPartId: rotRectState.targetPartId,
        points: [rotRectState.p0, rotRectState.p1, p2, p3],
      };
      drawnSketches.push(sk);
      rotRectState = null;
      clearGroup(toolPreviewGroup);
      renderDrawnSketches();
      finalizeSketch(sk);
    }
    return true;
  }

  if (activeTool === 'polygon') {
    const snap = polyState
      ? findSnap(e, { planeOrigin: polyState.planeOrigin, planeNormal: polyState.normal })
      : findSnap(e, sketchPlaneSnapOpts(e));
    if (!snap) return true;
    if (!polyState) {
      clearActiveSketch(); hideHuds();
      const lockedBasis = sketchDrawPlane
        ? { u: sketchDrawPlane.uAxis.clone(), v: sketchDrawPlane.vAxis.clone(), n: sketchDrawPlane.normal.clone() }
        : null;
      const autoPick = lockedBasis ? { fh: snap.faceHit } : autoStartPlaneBasis(snap, e);
      const fh = autoPick.fh;
      const basis = lockedBasis || autoPick.basis;
      polyState = {
        planeOrigin: snap.pos.clone(),
        uAxis: basis.u, vAxis: basis.v, normal: basis.n,
        targetPartId: fh?.partId || null,
        u0: 0, v0: 0, radius: 0, angle: 0,
      };
    } else {
      if (polyState.radius < 0.2) { showToast('Polygon too small', true); return true; }
      const pts = [];
      for (let i = 0; i < polySides; i++) {
        const a = polyState.angle + (i / polySides) * Math.PI * 2;
        pts.push([polyState.u0 + polyState.radius * Math.cos(a), polyState.v0 + polyState.radius * Math.sin(a)]);
      }
      const sk = {
        id: 'sk_' + (nextLocalId++),
        kind: 'polygon',
        closed: true,
        planeOrigin: polyState.planeOrigin, uAxis: polyState.uAxis, vAxis: polyState.vAxis, normal: polyState.normal,
        targetPartId: polyState.targetPartId,
        points: pts,
      };
      drawnSketches.push(sk);
      polyState = null;
      renderDrawnSketches();
      finalizeSketch(sk);
    }
    return true;
  }

  if (activeTool === 'offset') {
    if (!offsetState) {
      let src = pickDrawnSketchAtEvent(e);
      if (src && !src.closed && src !== activeSketch) src = null;
      if (!src) {
        const hit = pickFaceAtEvent(e);
        if (hit) {
          const splitHit = pickSplitRegionOnFace(hit);
          if (splitHit && splitHit.region === 'inner') {
            const l = splitHit.loop;
            src = {
              id: 'split_src_' + l.id,
              kind: 'polygon',
              closed: true,
              planeOrigin: l.planeOrigin.clone(),
              uAxis: l.uAxis.clone(),
              vAxis: l.vAxis.clone(),
              normal: l.normal.clone(),
              targetPartId: l.partId,
              faceIndex: l.faceIndex,
              points: l.innerPoints.map(p => [p[0], p[1]]),
            };
          } else {
            src = extractFaceBoundarySketch(hit);
            if (src) src.faceIndex = hit.faceIndex;
          }
        }
      }
      if (!src) { showToast('Click a closed 2D profile or planar face to offset', true); return true; }
      offsetState = { sourceSketch: src, distMm: 0, previewSketch: null };
      statusHintEl.textContent = 'Offset: Move mouse inward/outward and click (or type distance + Enter). Creates a persistent split loop.';
    } else if (offsetState.previewSketch) {
      const src = offsetState.sourceSketch;
      const sk = offsetState.previewSketch;
      const distMm = offsetState.distMm;
      offsetState = null;
      if (src.targetPartId != null && src.faceIndex != null) {
        commitOffsetSplitLoop(src, sk.points, distMm);
      } else {
        drawnSketches.push(sk);
        setDragReadout(null);
        clearGroup(sketchGroup);
        renderDrawnSketches();
        rebuildSnapCache();
        showToast('Offset profile created (' + (distMm >= 0 ? '+' : '') + fmtLenUnit(distMm) + ')');
        maybeAutoDimensionOffset(src, sk, distMm);
        commitClientScene('offset', 'Offset');
      }
    }
    return true;
  }

  if (activeTool === 'follow_me') {
    if (!followMeState.profile) {
      let prof = pickDrawnSketchAtEvent(e);
      if (prof && !prof.closed && prof !== activeSketch) prof = null;
      if (!prof) {
        const hit = pickFaceAtEvent(e);
        if (hit) prof = extractFaceBoundarySketch(hit);
      }
      if (!prof) { showToast('Click a closed 2D profile or planar face first', true); return true; }
      followMeState.profile = prof;
      syncFollowMeHud();
    } else {
      const sk = pickDrawnSketchAtEvent(e);
      if (sk && sk.pathSegs && sk.pathSegs.length) {
        followMeState.path = sk.pathSegs;
        followMeState.pathLabel = 'Drawn path (' + sk.pathSegs.length + ' segs)';
        syncFollowMeHud();
        return true;
      }
      const hit = pickFaceAtEvent(e);
      if (hit) {
        const fsk = extractFaceBoundarySketch(hit);
        if (fsk && fsk.worldPoints && fsk.worldPoints.length >= 3) {
          const segs = [];
          for (let i = 0; i < fsk.worldPoints.length; i++) {
            const a = fsk.worldPoints[i], b = fsk.worldPoints[(i + 1) % fsk.worldPoints.length];
            segs.push({ kind: 'line', a: [a.x, a.y, a.z], b: [b.x, b.y, b.z] });
          }
          followMeState.path = segs;
          followMeState.pathLabel = 'Face perimeter (' + segs.length + ' edges)';
          syncFollowMeHud();
          return true;
        }
      }
      showToast('Click a drawn Line/Arc/Spline path or a planar face perimeter', true);
    }
    return true;
  }

  if (activeTool === 'fillet' || activeTool === 'chamfer') {
    const ed = pickPartEdgeAtEvent(e);
    if (!ed) {
      // CC-123: interior of a face -> toggle all edges around that face
      const fh = cc123FaceAtInterior(e);
      if (fh) cc123ToggleFace(fh.partId, fh.faceIndex);
      return true;
    }
    if (fcState.partId && fcState.partId !== ed.partId) fcState.edges = [];
    fcState.partId = ed.partId;
    fcState.allEdges = false;
    cc115HandleEdgeClick(ed);
    fcTooLarge = null;
    if (!fcValEdited) fcAutoFitSize();
    syncFilletHudUi();
    renderFilletChamferOverlay();
    return true;
  }

  if (activeTool === 'scale') {
    const hit = pickFaceAtEvent(e);
    if (hit) {
      selectedPartId = hit.partId;
      renderPartsList();
      renderInspector();
      rebuildScaleCage();
    }
    return true;
  }

  return false;
}

async function handleV013Vcb(raw) {
  const segMatch = raw.match(/^(\d+)\s*[sS]$/);
  if (segMatch) {
    const n = parseInt(segMatch[1], 10);
    if (activeTool === 'polygon' && n >= 3 && n <= 64) {
      polySides = n;
      showToast('Polygon sides set to ' + n);
      return true;
    }
    if (activeTool === 'arc' || activeTool === 'circle') {
      showToast('Circles and arcs are true curves. Type a radius, or a diameter with d.', true);
      return true;
    }
  }

  if (lineState) {
    const coord = raw.trim().replace(/^<|>$/g, '').replace(/^\[|\]$/g, '');
    if (coord.includes(',')) {
      const bits = coord.split(',').map(s => parseLenMm(s.trim()));
      if (bits.length >= 2 && bits.every(n => Number.isFinite(n))) {
        const prev = lineState.ptsUV[lineState.ptsUV.length - 1];
        const absolute = raw.trim().startsWith('[');
        const next = absolute
          ? [bits[0], bits[1]]
          : [prev[0] + bits[0], prev[1] + bits[1]];
        if (lineState.ptsUV.length >= 3 && Math.hypot(next[0] - lineState.ptsUV[0][0], next[1] - lineState.ptsUV[0][1]) < 1.0) {
          finishClosedLineLoop();
        } else {
          lineState.ptsUV.push(next);
          lineState.curUV = next;
          renderLinePreview(lineState);
          showToast('Line point ' + fmtLenUnit(bits[0]) + ', ' + fmtLenUnit(bits[1]));
        }
        return true;
      }
    }
    const d = parseLenMm(raw);
    if (Number.isFinite(d) && d > 0.05) {
      const prevW = lineAnchorWorld(lineState);
      const curW = lineCurWorld(lineState) || prevW;
      let dir = prevW && curW ? curW.clone().sub(prevW) : new THREE.Vector3(1, 0, 0);
      const typedAxis = lineState.axisLock || lineState.curAxis;
      if (typedAxis && lineAxisDir(typedAxis)) dir = lineAxisDir(typedAxis);
      else if (dir.lengthSq() < 1e-8) dir = lineAxisDir(lineState.axisLock || lineState.curAxis) || new THREE.Vector3(1, 0, 0);
      dir.normalize();
      const startExact = exactSketchPoint(mergeCommittedPoint(weldPointToExisting(prevW.clone())));
      const nextWorld = typedAxis && lineAxisDir(typedAxis)
        ? axisTypedEndpoint(startExact, typedAxis, d, curW)
        : exactSketchPoint(startExact.clone().addScaledVector(dir, d));
      const next = worldToUV(lineState, nextWorld);
      const committedAxis = lineState.curAxis || lineState.axisLock || null;
      if (lineState.ptsUV.length >= 3 && nextWorld.distanceTo(lineWorldPts(lineState)[0]) < 1.0) {
        finishClosedLineLoop();
      } else {
        await persistLineEdge(startExact, nextWorld);
        lineState.axisLock = null;
        lineState.curAxis = null;
        const eng = ensureInferenceEngine();
        if (eng && typeof eng.unlockAll === 'function') eng.unlockAll();
        showSnapVisual(null);
        renderLinePreview(lineState);
        const placedWorld = nextWorld.clone().addScaledVector(asVec3(lineState.normal || [0, 0, 1]), 0.18);
        const sc = projectToScreen(placedWorld);
        let posEvt = null;
        if (sc) {
          const rect = viewportEl.getBoundingClientRect();
          const cx = Math.max(16, Math.min(rect.width - 240, sc.x + 14));
          const cy = Math.max(16, Math.min(rect.height - 44, sc.y - 14));
          posEvt = { clientX: rect.left + cx, clientY: rect.top + cy };
        }
        setDragReadout(
          'Line: ' + fmtLenUnit(d) + (committedAxis ? ' · ' + MOVE_AXIS_INFO[committedAxis].label : '') + ' placed — next point or Enter',
          posEvt
        );
        statusHintEl.textContent = `Line: ${fmtLenUnit(d)} placed — click next point, type length + Enter, or press Enter to finish open path.`;
        renderer.render(scene, camera);
      }
      return true;
    }
  }

  if (arcState && arcState.phase === 2 && arcState.curArc) {
    const val = parseLenMm(raw);
    if (Number.isFinite(val) && Math.abs(val) > 0.1 && arcState.mode === '2pt') {
      const mid = [(arcState.p0[0] + arcState.p1[0]) * 0.5, (arcState.p0[1] + arcState.p1[1]) * 0.5];
      const chord = Math.hypot(arcState.p1[0] - arcState.p0[0], arcState.p1[1] - arcState.p0[1]);
      const perp = [-(arcState.p1[1] - arcState.p0[1]) / chord, (arcState.p1[0] - arcState.p0[0]) / chord];
      const apex = [mid[0] + perp[0] * val, mid[1] + perp[1] * val];
      const circ = computeCircleFrom3Pts(arcState.p0, apex, arcState.p1);
      if (circ) {
        const sk = {
          id: 'sk_' + (nextLocalId++), kind: 'arc', tool: 'arc', closed: true,
          planeOrigin: arcState.planeOrigin, uAxis: arcState.uAxis, vAxis: arcState.vAxis, normal: arcState.normal,
          targetPartId: arcState.targetPartId,
          center: [circ.center[0], circ.center[1]],
          radius: circ.radius,
          start: circ.start,
          sweep: circ.sweep,
          segments: [
            { kind: 'arc', center: circ.center, radius: circ.radius, start: circ.start, sweep: circ.sweep },
            { kind: 'line', a: arcState.p1, b: arcState.p0 },
          ],
        };
        drawnSketches.push(sk);
        arcState = null; clearGroup(toolPreviewGroup); renderDrawnSketches();
        finalizeSketch(sk);
        return true;
      }
    }
  }

  if (rotRectState) {
    const parts = raw.split(/[,xX]+/).map(s => parseLenMm(s));
    if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && parts[0] > 0.1 && parts[1] > 0.1) {
      let dx = rotRectState.p1[0] - rotRectState.p0[0], dy = rotRectState.p1[1] - rotRectState.p0[1];
      let l = Math.hypot(dx, dy);
      if (l < 1e-5) { dx = 1; dy = 0; l = 1; }
      const ux = dx / l, uy = dy / l;
      const p1 = [rotRectState.p0[0] + ux * parts[0], rotRectState.p0[1] + uy * parts[0]];
      const sgn = rotRectState.width < 0 ? -1 : 1;
      const perp = [-uy * sgn, ux * sgn];
      const p2 = [p1[0] + perp[0] * parts[1], p1[1] + perp[1] * parts[1]];
      const p3 = [rotRectState.p0[0] + perp[0] * parts[1], rotRectState.p0[1] + perp[1] * parts[1]];
      const sk = {
        id: 'sk_' + (nextLocalId++), kind: 'polygon', closed: true,
        planeOrigin: rotRectState.planeOrigin, uAxis: rotRectState.uAxis, vAxis: rotRectState.vAxis, normal: rotRectState.normal,
        targetPartId: rotRectState.targetPartId,
        points: [rotRectState.p0, p1, p2, p3],
      };
      drawnSketches.push(sk);
      rotRectState = null; clearGroup(toolPreviewGroup); renderDrawnSketches();
      finalizeSketch(sk);
      return true;
    }
  }

  if (polyState) {
    const r = parseLenMm(raw);
    if (Number.isFinite(r) && r > 0.1) {
      const pts = [];
      for (let i = 0; i < polySides; i++) {
        const a = polyState.angle + (i / polySides) * Math.PI * 2;
        pts.push([polyState.u0 + r * Math.cos(a), polyState.v0 + r * Math.sin(a)]);
      }
      const sk = {
        id: 'sk_' + (nextLocalId++), kind: 'polygon', closed: true,
        planeOrigin: polyState.planeOrigin, uAxis: polyState.uAxis, vAxis: polyState.vAxis, normal: polyState.normal,
        targetPartId: polyState.targetPartId,
        points: pts,
      };
      drawnSketches.push(sk);
      polyState = null; clearGroup(toolPreviewGroup); renderDrawnSketches();
      finalizeSketch(sk);
      return true;
    }
  }

  if (offsetState) {
    let d = parseLenMm(raw);
    if (Number.isFinite(d) && Math.abs(d) > 1e-3) {
      if (!/^[+-]/.test(raw.trim()) && offsetState.distMm < 0) d = -Math.abs(d);
      const src = offsetState.sourceSketch;
      const newPts = offsetPolygonJS(sampleSketchOutlineUV(src), d);
      if (!newPts) { showToast('Offset distance too large inward', true); return true; }
      offsetState = null;
      if (src.targetPartId != null && src.faceIndex != null) {
        commitOffsetSplitLoop(src, newPts, d);
      } else {
        const sk = {
          id: 'sk_' + (nextLocalId++), kind: 'polygon', closed: true,
          planeOrigin: src.planeOrigin, uAxis: src.uAxis, vAxis: src.vAxis, normal: src.normal,
          targetPartId: src.targetPartId || null,
          points: newPts,
        };
        drawnSketches.push(sk);
        setDragReadout(null);
        clearGroup(sketchGroup);
        renderDrawnSketches();
        rebuildSnapCache();
        showToast('Offset profile created (' + (d >= 0 ? '+' : '') + fmtLenUnit(d) + ')');
        maybeAutoDimensionOffset(src, sk, d);
        commitClientScene('offset', 'Offset');
      }
      return true;
    }
  }

  if (activeTool === 'fillet' || activeTool === 'chamfer') {
    const v = parseLenMm(raw);
    if (Number.isFinite(v) && v > 1e-3) {
      document.getElementById('fc-val').value = fmtLen(v);
      fcValEdited = true;
      fcValUnits = prefs.units;
      await applyFilletOrChamfer();
      return true;
    }
  }

  if (activeTool === 'scale' && scaleState.partId) {
    const part = appState?.parts?.find(p => p.id === scaleState.partId);
    if (!part) return false;
    const min = new THREE.Vector3(...part.bbox_min);
    const max = new THREE.Vector3(...part.bbox_max);
    const mid = min.clone().add(max).multiplyScalar(0.5);
    const size = max.clone().sub(min);
    const hasUnit = /(in|mm|")$/i.test(raw);
    let factor;
    if (hasUnit) {
      const targetMm = parseLenMm(raw);
      const refDim = Math.max(size.x, size.y, size.z, 1e-3);
      factor = targetMm / refDim;
    } else {
      factor = parseFloat(raw);
    }
    if (Number.isFinite(factor) && Math.abs(factor) >= 1e-4) {
      await commitScalePart(scaleState.partId, mid, [factor, factor, factor]);
      return true;
    }
  }

  if (v014Ctrl && await v014Ctrl.onVcb(raw)) return true;
  return false;
}

// ============================================================================
// ChipCAD v0.1.4 Bridge, Custom SVG Toolbar & 31 Advanced Tools Init
// ============================================================================
// ==== CC-66: Edge / Corner selection action bars + instant live previews with mouse-wheel scrubbing ====
const cc66PreviewGroup = new THREE.Group();
scene.add(cc66PreviewGroup);
let cc66Live = null; // { kind: 'offset'|'hole'|'draft', ... }

function cc66LenStep(e) {
  // CC-130: view-aware step, capped relative to the selected part (Shift finer · Alt/Ctrl coarser)
  return cc130DetailStep(e).mm;
}
function cc66DefaultOffsetMm() { return prefs.units === 'in' ? 6.35 : 5; }   // 0.25" / 5 mm
function cc66DefaultHoleDiaMm() { return prefs.units === 'in' ? 6.35 : 6; }  // 0.25" / 6 mm

function cc66EdgesMeetingVertex(v) {
  const eng = ensureInferenceEngine();
  if (!eng || !v) return [];
  const tol = 0.05;
  return eng.getPartEdges(v.partId).filter(s => s.a.distanceTo(v.point) < tol || s.b.distanceTo(v.point) < tol);
}

function cc66EdgeToFc(se) {
  const a = se.a, b = se.b;
  return { partId: se.partId, a: [a.x, a.y, a.z], b: [b.x, b.y, b.z], mid: [(a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2] };
}

function cc66FocusInput(id) {
  const inp = document.getElementById(id);
  if (!inp) return;
  setTimeout(() => { try { inp.focus({ preventScroll: true }); inp.select?.(); } catch {} }, 30);
}

// Start Fillet / Chamfer immediately on the given edge records with live preview + wheel
function cc66StartFilletChamfer(mode, edgeRecs, partId, allEdges = false) {
  setTool(mode);
  fcState.mode = mode;
  fcState.partId = partId;
  fcState.allEdges = !!allEdges;
  fcState.edges = allEdges ? [] : edgeRecs.map(cc66EdgeToFc);
  fcSyncUnits(true);
  document.getElementById('hud-fillet')?.classList.remove('hidden');
  syncFilletHudUi();
  renderFilletChamferOverlay();
  cc66FocusInput('fc-val');
  statusHintEl.textContent = (mode === 'fillet' ? 'Fillet' : 'Chamfer') + ': live preview on ' +
    (allEdges ? 'all edges' : edgeRecs.length + ' edge' + (edgeRecs.length === 1 ? '' : 's')) +
    ' — roll the mouse wheel to change the ' + (mode === 'fillet' ? 'radius' : 'distance') + ', Apply / Enter commits, Esc cancels.';
}

function cc66SelectLoop() {
  if (!selectedEdges.length) return;
  const eng = ensureInferenceEngine();
  const pid = selectedEdges[0].partId;
  const all = eng ? eng.getPartEdges(pid) : [];
  selectedEdges = all.map(s => ({ partId: s.partId, edgeKey: s.edgeKey, a: s.a.clone(), b: s.b.clone(), isSplitLoop: !!s.isSplitLoop, splitId: s.splitId || null }));
  selectedFace = null; selectedFaces = []; selectedVertex = null;
  refreshHighlights();
  window.ChipCAD?.updateContextBar?.();
  showToast('Selected all ' + selectedEdges.length + ' edges on this part — click Fillet or Chamfer to round/bevel them all');
}

function cc66MeasureEdge() {
  if (!selectedEdges.length) return;
  const se = selectedEdges[0];
  setTool('dim');
  beginDimPullOut(se.a, se.b, se.partId);
}

function cc66MoveFromCorner() {
  const v = selectedVertex;
  if (!v) return;
  const pid = v.partId;
  const pt = v.point.clone();
  setTool('move');
  selectedPartId = pid;
  renderPartsList(); renderInspector();
  moveState = { partId: pid, basePt: pt, curDelta: new THREE.Vector3(), axisLock: null, copy: false };
  statusHintEl.textContent = 'Move from Corner: move the mouse to move the whole part from this corner (snaps + RGB axes), click to place, type distance + Enter. Esc cancels.';
}

function cc66RotateHere() {
  const v = selectedVertex;
  if (!v) return;
  const pid = v.partId;
  const pt = v.point.clone();
  setTool('rotate');
  selectedPartId = pid;
  renderPartsList(); renderInspector();
  rotState = { phase: 'arm', partId: pid, pivot: pt, axis: new THREE.Vector3(0, 0, 1), refArm: null, angleDeg: 0 };
  statusHintEl.textContent = 'Rotate here: pivot locked to this corner — click to set the reference arm, then move/click or type degrees + Enter.';
}

function cc66MeasureCorner() {
  const v = selectedVertex;
  if (!v) return;
  const pt = v.point.clone();
  setTool('tape');
  tapeState = { kind: 'measure', startPt: pt };
  statusHintEl.textContent = 'Tape Measure: anchored at this corner — click the second point to measure.';
}

function cc66CornerFillet(mode) {
  const v = selectedVertex;
  if (!v) return;
  const edges = cc66EdgesMeetingVertex(v);
  if (!edges.length) { showToast('No edges meet at this corner', true); return; }
  cc66StartFilletChamfer(mode, edges, v.partId);
}

// ---- Compact live-preview HUD (Offset / Hole / Draft) ----
function cc66EnsureLiveHud() {
  let hud = document.getElementById('cc66-live-hud');
  if (hud) return hud;
  hud = document.createElement('div');
  hud.id = 'cc66-live-hud';
  hud.className = 'float-hud hidden';
  hud.innerHTML = [
    '<div class="hud-title"><span id="cc66-live-title">Offset</span><button class="hud-close" id="cc66-live-close" title="Cancel (Esc)">×</button></div>',
    '<div class="hud-row" id="cc66-live-extra"></div>',
    '<div class="hud-row">',
    '<label class="hud-label" id="cc66-live-lbl">Distance</label>',
    '<input id="cc66-live-val" type="text" inputmode="decimal" class="hud-input" />',
    '<button id="cc66-live-apply" class="btn-primary">Apply</button>',
    '</div>',
    '<div class="hud-row" style="font-size:11px;opacity:.8;"><span id="cc66-live-hint">Wheel adjusts · Click away to apply · Esc cancels</span></div>',
  ].join('');
  (document.querySelector('.viewport-wrap') || document.body).appendChild(hud);
  hud.addEventListener('pointerdown', (e) => e.stopPropagation());
  document.getElementById('cc66-live-close').onclick = () => cc66CancelLive();
  document.getElementById('cc66-live-apply').onclick = () => cc66ApplyLive();
  const inp = document.getElementById('cc66-live-val');
  inp.addEventListener('input', () => {
    if (!cc66Live) return;
    const raw = inp.value.trim();
    if (cc66Live.kind === 'draft') {
      const a = parseFloat(raw);
      if (Number.isFinite(a)) { cc66Live.angle = Math.max(-45, Math.min(45, a)); cc66RenderLive(); }
      return;
    }
    const v = parseLenMm(raw);
    if (!Number.isFinite(v)) return;
    if (cc66Live.kind === 'offset') { cc66Live.distMm = raw.startsWith('+') ? Math.abs(v) : (raw.startsWith('-') ? -Math.abs(v) : (cc66Live.distMm < 0 ? -Math.abs(v) : v)); }
    else if (cc66Live.kind === 'hole') { if (v > 0) cc66Live.diaMm = v; }
    cc66RenderLive();
  });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); cc66ApplyLive(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cc66CancelLive(); }
  });
  return hud;
}

function cc66ShowLiveHud(title, label) {
  const hud = cc66EnsureLiveHud();
  document.getElementById('cc66-live-title').textContent = title;
  document.getElementById('cc66-live-lbl').textContent = label;
  document.getElementById('cc66-live-extra').style.display = 'none';
  const hintEl = document.getElementById('cc66-live-hint');
  if (hintEl) {
    hintEl.textContent = (cc66Live && cc66Live.kind === 'hole')
      ? 'Wheel adjusts · Click face to move · Click away to apply · Esc cancels'
      : 'Wheel adjusts · Click away to apply · Esc cancels';
  }
  hud.classList.remove('hidden');
}

function cc66SyncLiveInput() {
  const inp = document.getElementById('cc66-live-val');
  if (!inp || !cc66Live || document.activeElement === inp) return;
  if (cc66Live.kind === 'offset') inp.value = (cc66Live.distMm >= 0 ? '+' : '-') + fmtLen(Math.abs(cc66Live.distMm));
  else if (cc66Live.kind === 'hole') inp.value = fmtLen(cc66Live.diaMm);
  else if (cc66Live.kind === 'draft') inp.value = cc66Live.angle.toFixed(1);
}

function cc66CancelLive() {
  cc66Live = null;
  clearGroup(cc66PreviewGroup);
  document.getElementById('cc66-live-hud')?.classList.add('hidden');
  setDragReadout(null);
  if (activeTool !== 'select') setTool('select');
  refreshHighlights();
}

function cc66LineLoop(pts, color) {
  const g = new THREE.BufferGeometry().setFromPoints(pts.concat([pts[0]]));
  const ln = new THREE.Line(g, new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.98 }));
  ln.renderOrder = 978;
  return ln;
}

function cc66RenderLive() {
  clearGroup(cc66PreviewGroup);
  if (!cc66Live) return;
  if (cc66Live.kind === 'offset') {
    const src = cc66Live.src;
    const pts = offsetPolygonJS(sampleSketchOutlineUV(src), cc66Live.distMm);
    cc66Live.previewPts = pts;
    if (pts) {
      const wp = pts.map(([u, v]) => uvToWorld(src, u, v, 0.3));
      cc66PreviewGroup.add(cc66LineLoop(wp, 0x10b981));
      const shape = new THREE.Shape(pts.map(([u, v]) => new THREE.Vector2(u, v)));
      const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: 0x10b981, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false }));
      const m = new THREE.Matrix4().makeBasis(src.uAxis, src.vAxis, src.normal);
      mesh.quaternion.setFromRotationMatrix(m);
      mesh.position.copy(src.planeOrigin).addScaledVector(src.normal, 0.25);
      mesh.renderOrder = 977;
      cc66PreviewGroup.add(mesh);
    }
    const txt = pts ? 'Offset: ' + (cc66Live.distMm >= 0 ? '+' : '') + fmtLenUnit(cc66Live.distMm) + (cc66Live.distMm < 0 ? ' (inward)' : ' (outward)') : 'Offset too large inward';
    statusHintEl.textContent = txt + ' — roll the mouse wheel to grow/shrink, Apply / Enter commits, Esc cancels.';
  } else if (cc66Live.kind === 'hole') {
    const L = cc66Live;
    const r = Math.max(L.diaMm / 2, 0.05);
    const basis = makePlaneBasis([L.normal.x, L.normal.y, L.normal.z]);
    const pts = [];
    for (let i = 0; i < 64; i++) {
      const a = (i / 64) * Math.PI * 2;
      pts.push(L.center.clone().addScaledVector(basis.u, Math.cos(a) * r).addScaledVector(basis.v, Math.sin(a) * r).addScaledVector(L.normal, 0.3));
    }
    cc66PreviewGroup.add(cc66LineLoop(pts, 0xf43f5e));
    const depth = L.depthMm || 20;
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r, r, depth, 40, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false }));
    cyl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), L.normal.clone().negate());
    cyl.position.copy(L.center).addScaledVector(L.normal, -depth / 2);
    cyl.renderOrder = 977;
    cc66PreviewGroup.add(cyl);
    const dot = new THREE.Mesh(new THREE.SphereGeometry(Math.max(r * 0.12, 0.3), 12, 10), new THREE.MeshBasicMaterial({ color: 0xf43f5e, depthTest: false }));
    dot.position.copy(L.center).addScaledVector(L.normal, 0.3);
    dot.renderOrder = 979;
    cc66PreviewGroup.add(dot);
    statusHintEl.textContent = 'Hole Ø ' + fmtLenUnit(L.diaMm) + ' — roll the mouse wheel to change the diameter, click another spot on the face to move it, Apply / Enter cuts it, Esc cancels.';
  } else if (cc66Live.kind === 'draft') {
    const L = cc66Live;
    const part = appState?.parts?.find(p => p.id === L.partId);
    if (part) {
      const ov = buildFaceOverlay(part.id, L.faceIndex, 0xa855f7, 0.32);
      if (ov) cc66PreviewGroup.add(ov);
      const c = new THREE.Vector3(...L.centroid);
      const n = L.normal.clone();
      const up = Math.abs(n.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
      const lean = n.clone().multiplyScalar(Math.cos(L.angle * Math.PI / 180)).addScaledVector(up, Math.sin(L.angle * Math.PI / 180)).normalize();
      const len = 40;
      const straight = new THREE.Line(new THREE.BufferGeometry().setFromPoints([c, c.clone().addScaledVector(n, len)]),
        new THREE.LineDashedMaterial({ color: 0x94a3b8, dashSize: 3, gapSize: 2, depthTest: false }));
      straight.computeLineDistances(); straight.renderOrder = 978;
      cc66PreviewGroup.add(straight);
      const tilted = new THREE.ArrowHelper(lean, c, len, 0xa855f7, 8, 5);
      tilted.traverse(o => { if (o.material) { o.material.depthTest = false; } o.renderOrder = 979; });
      cc66PreviewGroup.add(tilted);
    }
    statusHintEl.textContent = 'Draft ' + L.angle.toFixed(1) + '° on the clicked face — roll the mouse wheel to change the angle, Apply / Enter commits, Esc cancels.';
  }
  cc66SyncLiveInput();
}

async function cc66ApplyLive() {
  const L = cc66Live;
  if (!L) return false;
  if (L.kind === 'offset') {
    if (!L.previewPts) { showToast('Offset too large inward', true); return false; }
    const src = L.src, pts = L.previewPts, d = L.distMm;
    cc66CancelLive();
    if (src.targetPartId != null && src.faceIndex != null) commitOffsetSplitLoop(src, pts, d);
    return true;
  }
  if (L.kind === 'hole') {
    const res = await apiCall('/api/parts/' + L.partId + '/hole-wizard', {
      method: 'POST',
      body: {
        hole_type: 'simple', face_point: [L.center.x, L.center.y, L.center.z], normal: [L.normal.x, L.normal.y, L.normal.z],
        diameter: L.diaMm, depth: L.depthMm || 15, through: true,
        cbore_dia: 0, cbore_depth: 0, csink_dia: 0, csink_angle: 0, thread_spec: null,
      },
    });
    if (res) { showToast('Placed hole Ø ' + fmtLenUnit(L.diaMm)); cc66CancelLive(); return true; }
    return false;
  }
  if (L.kind === 'draft') {
    const part = appState?.parts?.find(p => p.id === L.partId);
    if (!part) return false;
    const face = (part.faces || []).find(f => f.index === L.faceIndex);
    const pts = face ? [face.centroid] : [L.centroid];
    const pull = Math.abs(L.normal.z) > 0.7 ? [1, 0, 0] : [0, 0, 1];
    const res = await apiCall('/api/parts/' + L.partId + '/draft', {
      method: 'POST',
      body: { face_points: pts, neutral_origin: part.bbox_min, pull_dir: pull, angle_deg: L.angle },
    });
    if (res) { showToast('Draft ' + L.angle.toFixed(1) + '° applied'); cc66CancelLive(); return true; }
    return false;
  }
  return false;
}

function cc66FaceRecFromSelection() {
  const sf = selectedFace || (selectedFaces.length ? selectedFaces[selectedFaces.length - 1] : null);
  if (!sf || !sf.face) return null;
  return sf;
}

function cc66StartOffset() {
  const sf = cc66FaceRecFromSelection();
  if (!sf) return false;
  let src = null;
  if (sf.splitLoop && sf.splitRegion === 'inner') {
    const l = sf.splitLoop;
    src = { id: 'split_src_' + l.id, kind: 'polygon', closed: true, planeOrigin: l.planeOrigin.clone(), uAxis: l.uAxis.clone(), vAxis: l.vAxis.clone(), normal: l.normal.clone(), targetPartId: l.partId, faceIndex: l.faceIndex, points: l.innerPoints.map(p => [p[0], p[1]]) };
  } else {
    src = extractFaceBoundarySketch({ partId: sf.partId, faceIndex: sf.faceIndex, face: sf.face });
    if (src) src.faceIndex = sf.faceIndex;
  }
  if (!src) { showToast('Offset needs a flat face', true); return true; }
  setTool('offset');
  const d = -cc66DefaultOffsetMm();
  cc66Live = { kind: 'offset', src, distMm: d, previewPts: null };
  if (!offsetPolygonJS(sampleSketchOutlineUV(src), d)) cc66Live.distMm = d / 4;
  cc66ShowLiveHud('Offset Face', 'Distance (inward −)');
  cc66RenderLive();
  cc66FocusInput('cc66-live-val');
  return true;
}

function cc66StartHole() {
  const sf = cc66FaceRecFromSelection();
  if (!sf) return false;
  if (!sf.face.normal) { showToast('Hole needs a flat face', true); return true; }
  const partId = sf.partId, faceIndex = sf.faceIndex;
  const n = new THREE.Vector3(...sf.face.normal).normalize();
  const c = new THREE.Vector3(...sf.face.centroid);
  const part = appState?.parts?.find(p => p.id === partId);
  let depth = 15;
  if (part?.bbox_min && part?.bbox_max) depth = new THREE.Vector3(...part.bbox_max).sub(new THREE.Vector3(...part.bbox_min)).length();
  cc66Live = { kind: 'hole', partId, faceIndex, normal: n, center: c, diaMm: cc66DefaultHoleDiaMm(), depthMm: depth };
  cc66ShowLiveHud('Hole', 'Diameter (' + prefs.units + ')');
  cc66RenderLive();
  cc66FocusInput('cc66-live-val');
  return true;
}

function cc66StartDraft() {
  const sf = cc66FaceRecFromSelection();
  if (!sf) return false;
  if (!sf.face.normal) { showToast('Draft needs a flat face', true); return true; }
  cc66Live = { kind: 'draft', partId: sf.partId, faceIndex: sf.faceIndex, normal: new THREE.Vector3(...sf.face.normal).normalize(), centroid: [...sf.face.centroid], angle: 5 };
  cc66ShowLiveHud('Draft Face', 'Angle (°)');
  cc66RenderLive();
  cc66FocusInput('cc66-live-val');
  return true;
}

// Called by the bottom context bar. Returns true if handled instantly.
function cc66HandleContextAction(kind, id) {
  if (cc66Live) cc66CancelLive();
  if (kind === 'dim') {
    const dimId = [...selectedDimIds][0];
    const d = placedDims.find((item) => item.id === dimId);
    const rec = d ? placedDimEls.get(d) : null;
    if (!d || !rec) return false;
    if (id === 'dim_edit') { startInlineDimEdit(rec); return true; }
    if (id === 'dim_mode') { setPlacedDimMode(d, dimModeOf(d) === 'reference' ? 'driving' : 'reference'); return true; }
    if (id === 'dim_delete') { deleteSelectedDimensions(); return true; }
    return false;
  }
  if (kind === 'edge') {
    const edges = selectedEdges.slice();
    if (!edges.length) return false;
    if (id === 'fillet' || id === 'chamfer') { cc66StartFilletChamfer(id, edges, edges[0].partId); return true; }
    if (id === 'dim') { cc66MeasureEdge(); return true; }
    if (id === 'cc66_select_loop') { cc66SelectLoop(); return true; }
    return false;
  }
  if (kind === 'corner') {
    if (!selectedVertex) return false;
    if (id === 'cc66_move_corner') { cc66MoveFromCorner(); return true; }
    if (id === 'cc66_rotate_corner') { cc66RotateHere(); return true; }
    if (id === 'cc66_fillet_corner') { cc66CornerFillet('fillet'); return true; }
    if (id === 'cc66_chamfer_corner') { cc66CornerFillet('chamfer'); return true; }
    if (id === 'cc66_measure_corner') { cc66MeasureCorner(); return true; }
    return false;
  }
  if (kind === 'face') {
    if (id === 'offset') return cc66StartOffset();
    if (id === 'hole_wizard') return cc66StartHole();
    if (id === 'draft') return cc66StartDraft();
  }
  return false;
}

// Wheel: scrub the active live value instead of zooming the camera
window.addEventListener('wheel', (e) => {
  const fcActive = (activeTool === 'fillet' || activeTool === 'chamfer') && (fcState.edges.length > 0 || fcState.allEdges);
  if (!cc66Live && !fcActive) return;
  const overField = !!(e.target && e.target.closest && e.target.closest('#cc66-live-val, #fc-val, .hud-input'));
  if (!overField) return; // wheel zooms unless hovering the live number field
  if (e.target && e.target.closest && e.target.closest('textarea, select')) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  let dy = e.deltaY;
  if (e.deltaMode === 1) dy *= 16; else if (e.deltaMode === 2) dy *= 100;
  if (!dy) return;
  const dir = dy < 0 ? 1 : -1;
  if (cc66Live) {
    if (cc66Live.kind === 'draft') {
      const st = e.shiftKey ? 0.5 : 1;
      cc66Live.angle = Math.max(-45, Math.min(45, Math.round((cc66Live.angle + dir * st) * 10) / 10));
    } else {
      const st = cc66LenStep(e);
      if (cc66Live.kind === 'offset') {
        const next = Math.round((cc66Live.distMm + dir * st) * 1e6) / 1e6;
        if (next < 0 && !offsetPolygonJS(sampleSketchOutlineUV(cc66Live.src), next)) return;
        cc66Live.distMm = next;
      } else if (cc66Live.kind === 'hole') {
        cc66Live.diaMm = Math.max(st, Math.round((cc66Live.diaMm + dir * st) * 1e6) / 1e6);
      }
    }
    cc66RenderLive();
    return;
  }
  const inp = document.getElementById('fc-val');
  if (!inp) return;
  const st = cc66LenStep(e);
  const cur = fcRequestedMm();
  const next = Math.max(st, Math.round((cur + dir * st) * 1e6) / 1e6);
  inp.value = fmtLen(next);
  fcValEdited = true;
  fcValUnits = prefs.units;
  renderFilletChamferOverlay();
  statusHintEl.textContent = (fcState.mode === 'fillet' ? 'Fillet radius ' : 'Chamfer distance ') + fmtLenUnit(next) + ' — roll the wheel to adjust, Apply / Enter commits, Esc cancels.';
}, { passive: false, capture: true });

// Enter / Escape for live previews (capture so the global Escape handler doesn't race)
window.addEventListener('keydown', (e) => {
  if (!cc66Live) return;
  if (e.key === 'Enter') { e.preventDefault(); e.stopImmediatePropagation(); cc66ApplyLive(); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); cc66CancelLive(); }
}, true);

// Hole preview same-face repositioning & click-away auto-apply are handled in cc70HandleCanvasClickAway (< 5px click guard)

// Any tool switch cancels a live preview
{
  const origSetTool = setTool;
  setTool = function (tool) {
    if (cc66Live) { cc66Live = null; clearGroup(cc66PreviewGroup); document.getElementById('cc66-live-hud')?.classList.add('hidden'); }
    return origSetTool(tool);
  };
}

function rememberSketchFeature(res, sketch, dims, distance, body) {
  if (!sketch || !res) return;
  const partId = res.id || (res.ids && res.ids[0]);
  if (!partId) return;
  const part = (res.state && res.state.parts || appState?.parts || []).find(p => p.id === partId);
  const step = part && part.steps && part.steps.length ? part.steps[part.steps.length - 1] : null;
  const feat = {
    partId,
    stepId: step && step.kind === 'sketch_extrude' ? step.id : null,
    sketch,
    dims,
    distance,
    plane_origin: body.plane_origin,
    u_axis: body.u_axis,
    v_axis: body.v_axis,
    normal: body.normal,
  };
  const meta = (appState && appState.scene_meta && typeof appState.scene_meta === 'object') ? { ...appState.scene_meta } : {};
  const list = Array.isArray(meta.sketchFeatures) ? meta.sketchFeatures.filter(f => !(f.partId === partId && f.stepId === feat.stepId)) : [];
  list.push(feat);
  meta.sketchFeatures = list;
  if (appState) appState.scene_meta = meta;
  fetch('/api/scene/meta', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(meta) }).catch(() => {});
}

let sketchEditSession = null;
function beginSketchFeatureEdit(partId, stepId) {
  const feats = appState?.scene_meta?.sketchFeatures || [];
  const feat = feats.find(f => f.partId === partId && (stepId ? f.stepId === stepId : !f.stepId))
    || feats.find(f => f.partId === partId);
  if (!feat || !feat.sketch) { showToast('This step has no saved sketch to edit.', true); return false; }
  const sk = hydrateSketchRecord(feat.sketch);
  if (!drawnSketches.some(s => s.id === sk.id)) drawnSketches.push(sk);
  if (Array.isArray(feat.dims)) {
    for (const d of feat.dims) {
      if (!placedDims.some(x => x.id === d.id)) hydratePlacedDims([...(serializePlacedDims()), d]);
    }
    // Drop duplicate driving dims on the same sketch side so editing one value is allowed.
    const seen = new Set();
    placedDims = placedDims.filter((d) => {
      if (!d || d.sketchId !== sk.id || dimModeOf(d) !== 'driving') return true;
      const key = d.sketchAxis || d.id;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  sketchEditSession = { ...feat, sketchId: sk.id };
  selectedSketch = sk;
  renderDrawnSketches();
  rebuildSnapCache();
  updateDimensionOverlays();
  showSketchEditBar();
  showToast('Editing sketch — change driving dimensions, then Finish');
  return true;
}
function showSketchEditBar() {
  let bar = document.getElementById('sketch-edit-bar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'sketch-edit-bar';
    bar.style.cssText = 'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:40;display:flex;gap:8px;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:8px 10px;box-shadow:0 8px 24px rgba(15,23,42,.16)';
    bar.innerHTML = '<button type="button" id="sketch-edit-finish" class="tb-btn chip-btn">Finish</button><button type="button" id="sketch-edit-cancel" class="tb-btn chip-btn">Cancel</button>';
    document.body.appendChild(bar);
    bar.querySelector('#sketch-edit-finish').onclick = () => finishSketchFeatureEdit(true);
    bar.querySelector('#sketch-edit-cancel').onclick = () => finishSketchFeatureEdit(false);
  }
  bar.hidden = false;
}
async function finishSketchFeatureEdit(apply) {
  const session = sketchEditSession;
  const bar = document.getElementById('sketch-edit-bar');
  if (bar) bar.hidden = true;
  sketchEditSession = null;
  if (!session) return;
  const sk = drawnSketches.find(s => s.id === session.sketchId);
  if (apply && sk) {
    const body = {
      part_id: session.partId,
      step_id: session.stepId,
      shape: sk.kind === 'circle' ? 'circle' : (sk.kind === 'rect' ? 'rect' : 'polygon'),
      plane_origin: session.plane_origin,
      u_axis: session.u_axis,
      v_axis: session.v_axis,
      normal: session.normal,
      distance: session.distance,
    };
    if (sk.kind === 'rect') { body.u_min = sk.uMin; body.u_max = sk.uMax; body.v_min = sk.vMin; body.v_max = sk.vMax; }
    else if (sk.kind === 'circle') { body.u = sk.u; body.v = sk.v; body.radius = sk.radius; }
    else body.points = sk.points || [];
    const res = await apiCall('/api/sketch/reedit', { method: 'POST', body });
    if (res) {
      rememberSketchFeature({ id: session.partId, state: res }, sketchPayloadLocal(sk, sk.tool || sk.kind), serializePlacedDims().filter(d => d.sketchId === sk.id), session.distance, session);
      showToast('Sketch updated and downstream features rebuilt');
    }
  }
  if (sk) deleteSketchesById([sk.id]);
  renderDrawnSketches();
  updateDimensionOverlays();
}
async function liveRebuildEditedSketch() {
  if (!sketchEditSession) return;
  const sk = drawnSketches.find(s => s.id === sketchEditSession.sketchId);
  if (!sk) return;
  const session = sketchEditSession;
  const body = {
    part_id: session.partId,
    step_id: session.stepId,
    shape: sk.kind === 'circle' ? 'circle' : (sk.kind === 'rect' ? 'rect' : 'polygon'),
    plane_origin: session.plane_origin,
    u_axis: session.u_axis,
    v_axis: session.v_axis,
    normal: session.normal,
    distance: session.distance,
  };
  if (sk.kind === 'rect') { body.u_min = sk.uMin; body.u_max = sk.uMax; body.v_min = sk.vMin; body.v_max = sk.vMax; }
  else if (sk.kind === 'circle') { body.u = sk.u; body.v = sk.v; body.radius = sk.radius; }
  else body.points = sk.points || [];
  await apiCall('/api/sketch/reedit', { method: 'POST', body });
}

window.ChipCAD = {
  applyState: (st) => applyState(st),
  applyPartsDelta: (data) => applyPartsDelta(data),
  applyTransformDelta: (data) => applyTransformDelta(data),
  referencePartTitle: (parts) => referencePartTitle(parts),
  getActiveTool: () => activeTool,
  setTool: (tool) => setTool(tool),
  getAppState: () => appState,
  getSelectedPartId: () => selectedPartId,
  selectedMovePartIds: (id) => selectedMovePartIds(id),
  commitRotateAngle: async (angleDeg, pivot, axis, partId) => {
    rotState = { phase: 'angle', partId: partId || selectedPartId, sketchSnaps: null, pivot: asVec3(pivot), axis: asVec3(axis).normalize(), refArm: null, angleDeg };
    await commitRotate(angleDeg);
  },
  findRotatePivotSnap: (e) => findRotatePivotSnap(e),
  selectionWorldBox: (id) => selectionWorldBox(id),
  findSnap: (e, opts) => findSnap(e, opts),
  pickFaceAtEvent: (e) => pickFaceAtEvent(e),
  parseLenMm: (s) => parseLenMm(s),
  showToast: (msg, err) => showToast(msg, err),
  commitMoveDelta: async (delta, opts) => {
    const pid = selectedPartId || (hierGroupSel && [...hierGroupSel][0]);
    if (!pid) { showToast('Select a Part to move', true); return; }
    moveState = { partId: pid, basePt: new THREE.Vector3(), curDelta: delta.clone(), axisLock: null, copy: !!(opts && opts.copy), rot: opts && opts.rot };
    await commitMove(delta);
  },
  applyLastMoveArray: (arr) => applyLastMoveArray(arr),
  isMoveCopyArmed: () => !!moveCopyArmed,
  applyState: (st) => applyState(st),
  referenceEditAllows: (id) => referenceEditAllows(id),
  reloadPlacedDims: () => { if (Array.isArray(appState?.scene_meta?.placedDims)) hydratePlacedDims(appState.scene_meta.placedDims); },
  refreshDimensions: () => { try { refreshPlacedDimAnchors(); updateDimensionOverlays(); } catch (_) {} },
  getPlacedDims: () => placedDims.map(d => ({ id: d.id, paramName: d.paramName || null, partId: d.partId, sketchId: d.sketchId || null, mode: dimModeOf(d), p1: [d.p1.x, d.p1.y, d.p1.z], p2: [d.p2.x, d.p2.y, d.p2.z] })),
  setPlacedDimParam: (id, name) => {
    const d = placedDims.find(x => x.id === id);
    if (d) d.paramName = name || null;
  },
  rebuildScene: () => rebuildScene(),
  renderInspector: () => renderInspector(),
  THREE,
  importCadFile,
  beginSketchFeatureEdit,
  liveRebuildEditedSketch,
  isSketchFeatureEdit: () => !!sketchEditSession,
  scene,
  get camera() { return camera; },
  controls,
  setCameraProjection: (mode) => setCameraProjection(mode),
  getCameraProjection: () => cameraProjection,
  syncCameraClip: () => syncCameraClip(),
  setSketchPlaneMode: (mode) => setSketchPlaneMode(mode),
  lockSketchPlaneFromFace: (hit) => lockSketchPlaneFromFace(hit),
  snapSketchCamera: (normal, focus, radius) => snapSketchCamera(normal, focus, radius),
  restoreSketchCamera: () => restoreSketchCamera(),
  renderer,
  getPartMeshes: () => partMeshes,
  // CC-221: Section Plane HUD (X tool) state for section.js clipping + caps
  getHudSectionPlane: () => (sectionState.enabled ? sectionState.threePlane : null),
  getHudSectionVisual: () => sectionState.visualGroup,
  getSelectedAsmKey: () => hierSelectedAsmKey,
  setSelectedAsmKey: (k) => { hierSelectedAsmKey = k; },
  getHierarchy: () => ({ hier, pk, ak, isAsmKey, hierAsm, hierPartOf, hierName, hierSubtreePartIds, hierParent, hierSave, hierNewAssembly, hierSetParent, hierSelectGroup }),
  renderPartsList: () => renderPartsList(),
  fromDisplay: (v) => fromDisplay(v),
  fmtLenNum: (mm) => fmtLen(mm),
  clearSelection: () => { selectedPartId = null; hierGroupSel = new Set(); selectedFace = null; selectedFaces = []; selectedEdges = []; selectedVertex = null; smartFitState = null; if (window.ChipCADSketchSelect) window.ChipCADSketchSelect.clear(); hideHuds(); renderPartsList(); renderInspector(); refreshHighlights(); syncFitButtonTitle(); },
  saveSceneMeta: (patch) => {
    const cur = (appState && appState.scene_meta && typeof appState.scene_meta === 'object') ? { ...appState.scene_meta } : {};
    Object.assign(cur, patch || {});
    if (appState) appState.scene_meta = cur;
    return fetch('/api/scene/meta', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cur) }).catch(() => {});
  },
  getDimsGroup: () => dimsGroup,
  getIsolateState: () => ({ name: isoState.name, active: isoState.active, fade: isoState.fade, keep: [...isoState.keep], context: [...isoState.context] }),
  setIsolateFade: (v) => {
    isoState.fade = Math.max(0, Math.min(100, Number(v) || 0));
    try { localStorage.setItem('chipcad.isolateFade', String(isoState.fade)); } catch (_) {}
    rebuildScene();
  },
  unisolate: () => isoUnisolate(),
  showAllParts: () => hierShowAll(),
  getState: () => appState,
  getActiveTool: () => activeTool,
  getSelectedPartId: () => selectedPartId,
  smartFitView,
  homeView: () => { try { snapView('home'); } catch (_) {} },
  syncFitButtonTitle,
  getSelectedFace: () => selectedFace,
  getSelectedFaces: () => selectedFaces,
  getPartMeshEntry: (id) => partMeshes.get(id) || null,
  getPrefs: () => prefs,
  makePartMaterial: (part) => makePartMaterial(part),
  getActiveSketch: () => activeSketch,
  getDrawnSketches: () => drawnSketches,
  acquiredDots: () => (ensureInferenceEngine()?.getLockState?.()?.wokenPoints || []).length,
  getSketchConstraints: () => sketchConstraints.map((c) => ({ id: c.id, type: c.type, sketchId: c.sketchId })),
  getSelectedConstraintId: () => selectedConstraintId,
  getSketchPlaneMode: () => sketchPlaneMode,
  hydrateDrawnSketches: (records) => hydrateDrawnSketches(records),
  hydrateGuides: (records) => hydrateGuides(records),
  getConstructionGuides: () => constructionGuides,
  applySceneHistoryPreview: (preview) => {
    if (!preview) return;
    if (Array.isArray(preview.sketches)) hydrateDrawnSketches(preview.sketches);
    if (Array.isArray(preview.guides)) hydrateGuides(preview.guides);
    if (Array.isArray(preview.placedDims)) {
      try { hydratePlacedDims(preview.placedDims); } catch (_) {}
    }
    const keep = new Set(preview.partIds || []);
    for (const [id, entry] of partMeshes.entries()) {
      if (entry && entry.mesh) entry.mesh.visible = keep.size ? keep.has(id) : true;
    }
    try { renderer.render(scene, camera); } catch (_) {}
  },
  clearSceneHistoryPreview: () => {
    if (appState) applyState(appState);
  },
  sampleSketchOutlineUV: (sk) => sampleSketchOutlineUV(sk),
  uvToWorld: (sk, u, v, lift) => uvToWorld(sk, u, v, lift),
  worldToUV: (sk, pt) => worldToUV(sk, pt),
  catmullRomToCubics: (pts, closed) => catmullRomToCubics(pts, closed),
  computeCircleFrom3Pts: (p0, p1, p2) => computeCircleFrom3Pts(p0, p1, p2),
  renderDrawnSketches: () => renderDrawnSketches(),
  rebuildSnapCache: () => rebuildSnapCache(),
  deleteSketchesById: (ids) => deleteSketchesById(ids),
  sketchWorldSegments: (sk) => sketchWorldSegments(sk),
  removeSketchEdgeAndMerge: (seg) => removeSketchEdgeAndMerge(seg),
  clearToolArtifacts: () => clearToolArtifacts(),
  commitSketchHistory: (tool, label) => commitClientScene(tool, label),
  partPickable: (id) => partPickable(id),
  clearPartSelectionForSketch: () => {
    selectedPartId = null; hierGroupSel = new Set(); selectedFace = null; selectedFaces = []; selectedEdges = []; selectedVertex = null;
    renderPartsList(); refreshHighlights();
  },
  getLineState: () => lineState,
  // True when an active modeling tool owns ArrowUp/ArrowDown (axis locks, drawing, Move, etc.).
  arrowsOwnedByTool: () => {
    try {
      if (window.ChipCADWalkthrough?.isActive?.()) return true;
      if (window.ChipCADInteract?.isActive?.()) return true;
      if (lineState || rotRectState || moveState || drawState || tapeState || rotState) return true;
      if (typeof arcState !== 'undefined' && arcState) return true;
      if (typeof splineState !== 'undefined' && splineState) return true;
      if (typeof polyState !== 'undefined' && polyState) return true;
      if (typeof offsetState !== 'undefined' && offsetState) return true;
      if (activeSketch) return true;
      if (selectedFace && (activeTool === 'push_pull' || (hudPushPull && !hudPushPull.classList.contains('hidden')))) return true;
      const tool = activeTool;
      if (tool === 'line' || tool === 'arc' || tool === 'spline' || tool === 'rot_rect' || tool === 'polygon' || tool === 'offset' || tool === 'move' || tool === 'rotate' || tool === 'tape' || tool === 'follow_me' || tool === 'circle' || tool === 'rect' || tool === 'center_rect') return true;
      if (document.getElementById('insp-mat-popover')) return true;
    } catch (_) {}
    return false;
  },
  getToolPreviewChildren: () => toolPreviewGroup.children,
  getLatestDrawnSketch: () => drawnSketches.length ? drawnSketches[drawnSketches.length - 1] : null,
  getDrawnSketches: () => drawnSketches,
  replaceDrawnSketches: (list) => {
    drawnSketches.splice(0, drawnSketches.length);
    for (const sk of list || []) drawnSketches.push(sk);
    renderDrawnSketches();
    if (activeSketch) renderSketchShape(activeSketch);
  },
  addClosedPolygonSketch: (pts, faceCtx) => {
    const pArr = faceCtx?.point ? [...faceCtx.point] : [0, 0, 0];
    const nArr = faceCtx?.normal ? [...faceCtx.normal] : [0, 0, 1];
    const basis = makePlaneBasis(nArr);
    const planeOrigin = new THREE.Vector3(pArr[0], pArr[1], pArr[2]);
    const uAxis = faceCtx?.uAxis ? new THREE.Vector3(...faceCtx.uAxis) : basis.u.clone();
    const vAxis = faceCtx?.vAxis ? new THREE.Vector3(...faceCtx.vAxis) : basis.v.clone();
    const normal = basis.n.clone();
    const sk = {
      id: 'sk_' + (nextLocalId++),
      kind: 'polygon',
      closed: true,
      planeOrigin, uAxis, vAxis, normal,
      targetPartId: faceCtx?.partId || null,
      points: (pts || []).map((p) => [p[0], p[1]]),
      layerId: faceCtx?.layerId || null,
    };
    drawnSketches.push(sk);
    renderDrawnSketches();
    return sk;
  },
  addOpenPolylineSketch: (pts, faceCtx) => {
    const pArr = faceCtx?.point ? [...faceCtx.point] : [0, 0, 0];
    const nArr = faceCtx?.normal ? [...faceCtx.normal] : [0, 0, 1];
    const basis = makePlaneBasis(nArr);
    const planeOrigin = new THREE.Vector3(pArr[0], pArr[1], pArr[2]);
    const uAxis = faceCtx?.uAxis ? new THREE.Vector3(...faceCtx.uAxis) : basis.u.clone();
    const vAxis = faceCtx?.vAxis ? new THREE.Vector3(...faceCtx.vAxis) : basis.v.clone();
    const normal = basis.n.clone();
    const worldPoints = (pts || []).map(([u, v]) => uvToWorld({ planeOrigin, uAxis, vAxis, normal }, u, v, 0));
    const pathSegs = [];
    for (let i = 0; i < worldPoints.length - 1; i++) {
      const a = worldPoints[i], b = worldPoints[i + 1];
      pathSegs.push({ kind: 'line', a: [a.x, a.y, a.z], b: [b.x, b.y, b.z] });
    }
    const sk = {
      id: 'sk_' + (nextLocalId++),
      kind: 'polyline',
      closed: false,
      planeOrigin, uAxis, vAxis, normal,
      points: (pts || []).map((p) => [p[0], p[1]]),
      worldPoints,
      pathSegs,
      layerId: faceCtx?.layerId || null,
    };
    drawnSketches.push(sk);
    renderDrawnSketches();
    return sk;
  },
  getLastFacePick: () => lastFacePickV014,
  pickFaceAtEvent: (ev) => pickFaceAtEvent(ev),
  getUnits: () => prefs.units,
  setTool: (t) => setTool(t),
  activateSketchForPushPull: (sk) => { if (sk) finalizeSketch(sk); },
  setHint: (msg) => { if (statusHintEl) statusHintEl.textContent = msg; },
  showToast: (msg, err = false) => showToast(msg, err),
  fmtLen: (mm) => fmtLenUnit(mm),
  parseLenMm: (s) => parseLenMm(s),
  parseNumberExpr: (s) => parseNumberExpr(s),
  getParamVars: () => currentParamVars(),
  sampleSketchOutlineUV: (sk) => sampleSketchOutlineUV(sk),
  refreshSketches: () => { renderDrawnSketches(); if (activeSketch) renderSketchShape(activeSketch); },
  projectToScreen: (pt) => projectToScreen(new THREE.Vector3(pt[0], pt[1], pt[2])),
  addConstructionGuide: (origin, dir, label) => {
    const o = new THREE.Vector3(...origin);
    const d = new THREE.Vector3(...dir).normalize();
    constructionGuides.push({
      id: 'g_' + (nextLocalId++),
      a: o.clone().addScaledVector(d, -1000),
      b: o.clone().addScaledVector(d, 1000),
      label: label || '',
    });
    renderGuides3D();
    syncGuideLabels();
  },
  addPolygonSketch: (pts, faceCtx, opts) => {
    const pArr = faceCtx?.point ? [...faceCtx.point] : [0, 0, 0];
    const nArr = faceCtx?.normal ? [...faceCtx.normal] : [0, 0, 1];
    const basis = makePlaneBasis(nArr);
    const planeOrigin = new THREE.Vector3(pArr[0], pArr[1], pArr[2]);
    const uAxis = faceCtx?.uAxis ? new THREE.Vector3(...faceCtx.uAxis) : basis.u.clone();
    const vAxis = faceCtx?.vAxis ? new THREE.Vector3(...faceCtx.vAxis) : basis.v.clone();
    const normal = basis.n.clone();
    const sk = {
      id: 'sk_' + (nextLocalId++),
      kind: 'polygon',
      closed: true,
      planeOrigin, uAxis, vAxis, normal,
      targetPartId: faceCtx?.partId || null,
      points: pts,
      layerId: faceCtx?.layerId || null,
    };
    drawnSketches.push(sk);
    renderDrawnSketches();
    if (opts && opts.deferHeal) persistDrawnSketch(sk); else finalizeSketch(sk);
    return sk;
  },
  healSketches: () => { healWeldedFaces(); renderDrawnSketches(); rebuildSnapCache(); },
  getSelectedSketch: () => selectedSketch,
  addProfileSketch: (segments, faceCtx) => {
    const pArr = faceCtx?.point ? [...faceCtx.point] : [0, 0, 0];
    const nArr = faceCtx?.normal ? [...faceCtx.normal] : [0, 0, 1];
    const basis = makePlaneBasis(nArr);
    const planeOrigin = new THREE.Vector3(pArr[0], pArr[1], pArr[2]);
    const uAxis = faceCtx?.uAxis ? new THREE.Vector3(...faceCtx.uAxis) : basis.u.clone();
    const vAxis = faceCtx?.vAxis ? new THREE.Vector3(...faceCtx.vAxis) : basis.v.clone();
    const normal = basis.n.clone();
    const sk = {
      id: 'sk_' + (nextLocalId++),
      kind: 'profile',
      closed: true,
      planeOrigin, uAxis, vAxis, normal,
      targetPartId: faceCtx?.partId || null,
      segments,
    };
    drawnSketches.push(sk);
    renderDrawnSketches();
    finalizeSketch(sk);
    return sk;
  },
  previewPartMate: (partId, type, axis, val) => {
    const entry = partMeshes.get(partId);
    if (!entry) return;
    entry.mesh.position.set(0, 0, 0);
    entry.mesh.rotation.set(0, 0, 0);
    if (type === 'slider') {
      entry.mesh.position[axis] = val;
    } else if (type === 'revolute') {
      entry.mesh.rotation[axis] = (val * Math.PI) / 180;
    }
    if (entry.edges) {
      entry.edges.position.copy(entry.mesh.position);
      entry.edges.rotation.copy(entry.mesh.rotation);
    }
  },
  saveV014Meta: (v014Meta) => {
    const cur = (appState && appState.scene_meta) ? { ...appState.scene_meta } : {};
    cur.v014 = v014Meta;
    if (appState) appState.scene_meta = cur;
    fetch('/api/scene/meta', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cur),
    }).catch(() => {});
  },
  getInferenceEngine: () => ensureInferenceEngine(),
  findSnap: (e, opts) => findSnap(e, opts),
  getFaceSplitLoops: () => faceSplitLoops,
  getSelection: () => ({ partId: selectedPartId, faces: selectedFaces, edges: selectedEdges, vertex: selectedVertex, dimIds: [...selectedDimIds] }),
  getMultiSelectedPartIds: () => [...(hierGroupSel || [])], // CC-129
  handleContextAction: (kind, id) => cc66HandleContextAction(kind, id),
  getLivePreview: () => (cc66Live ? { kind: cc66Live.kind, distMm: cc66Live.distMm, diaMm: cc66Live.diaMm, angle: cc66Live.angle, previewChildren: cc66PreviewGroup.children.length } : null),
  getFilletState: () => ({ mode: fcState.mode, edges: fcState.edges.length, allEdges: fcState.allEdges, value: document.getElementById('fc-val')?.value, overlayChildren: v013OverlayGroup.children.length }),
  getMoveState: () => (moveState ? { partId: moveState.partId, basePt: [moveState.basePt.x, moveState.basePt.y, moveState.basePt.z] } : null),
  getSelectedVertexPoint: () => (selectedVertex ? [selectedVertex.point.x, selectedVertex.point.y, selectedVertex.point.z] : null),
  apiCall: async (url, opts = {}) => {
    if (opts.skipState) {
      try {
        const res = await fetch(url, {
          method: opts.method || 'GET',
          headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
          body: opts.body ? JSON.stringify(opts.body) : undefined,
        });
        const data = await res.json();
        if (!res.ok) { showToast(data.error || 'Request failed', true); return null; }
        return data;
      } catch (err) {
        showToast(String(err), true);
        return null;
      }
    }
    return await apiCall(url, opts);
  },
};

// Capture face picks & dispatch v0.1.4 viewport clicks (Align, Hole Wizard, Protractor)
renderer.domElement.addEventListener('pointerup', async (e) => {
  if (e.button !== 0) return;
  const hit = pickFaceAtEvent(e);
  if (hit && hit.partId && hit.face) {
    lastFacePickV014 = {
      partId: hit.partId,
      faceIndex: hit.face.index,
      point: hit.point ? [hit.point.x, hit.point.y, hit.point.z] : hit.face.centroid,
      normal: hit.face.normal || [0, 0, 1],
    };
  }
  if (v014Ctrl) {
    const snap = findSnap(e);
    const wpt = snap?.pos ? [snap.pos.x, snap.pos.y, snap.pos.z] : (lastFacePickV014?.point || null);
    await v014Ctrl.onViewportClick(activeTool, lastFacePickV014, wpt);
  }
});

// ==== Site-Wide Mouse Wheel Scrubbing on ANY Focused Dimension / Number Input ====
const WHEEL_NON_SCRUB_TYPES = new Set([
  'checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'color',
  'hidden', 'date', 'time', 'datetime-local', 'month', 'week',
  'password', 'email', 'url', 'search', 'range',
]);

function parseWheelScrubInput(el) {
  if (!el || el.tagName !== 'INPUT' || el.disabled || el.readOnly) return null;
  const type = (el.getAttribute('type') || 'text').toLowerCase();
  if (WHEEL_NON_SCRUB_TYPES.has(type)) return null;
  if (el.dataset?.noWheelScrub === '1') return null;

  const raw = String(el.value ?? '').trim();
  if (type === 'number') {
    const val = raw === '' ? 0 : parseFloat(raw);
    if (!Number.isFinite(val)) return null;
    return { value: val, space: '', unit: '', isNumberType: true };
  }

  // Text dimension inputs: match clean numeric + optional unit suffix (or fractional inches)
  if (!raw) return { value: 0, space: '', unit: prefs.units === 'in' ? '"' : '', isNumberType: false };
  const mixedMm = parseLenMm(raw);
  if (Number.isFinite(mixedMm) && /[a-zA-Z'"′″]|ft|in|mm|cm|\d\s*-\s*\d/.test(raw)) {
    const unit = prefs.units === 'in' ? '"' : '';
    return { value: toDisplay(mixedMm), space: '', unit, isNumberType: false, mixed: true };
  }
  const fracMatch = raw.match(/^\s*([+-]?(?:\d+\s+)?)(\d+)\s*\/\s*(\d+)(\s*)(in|"|mm)?\s*$/i);
  if (fracMatch) {
    const wholeStr = (fracMatch[1] || '').trim();
    const whole = wholeStr ? parseFloat(wholeStr) : 0;
    const num = parseInt(fracMatch[2], 10);
    const den = parseInt(fracMatch[3], 10);
    if (!den) return null;
    const frac = num / den;
    const signed = wholeStr.startsWith('-') ? whole - frac : whole + frac;
    const unit = fracMatch[5] || (prefs.units === 'in' ? '"' : '');
    return { value: signed, space: fracMatch[4] || '', unit, isNumberType: false };
  }

  const m = raw.match(/^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))(\s*)(mm|cm|m|in|"|'|ft|deg|°|%)?\s*$/i);
  if (!m) return null;
  const val = parseFloat(m[1]);
  if (!Number.isFinite(val)) return null;
  return { value: val, space: m[2] || '', unit: m[3] || '', isNumberType: false };
}

function isWheelScrubbableInput(el) {
  return !!parseWheelScrubInput(el);
}

function getInputContextText(el) {
  const parts = [el.id || '', el.name || '', el.dataset?.dim || '', el.dataset?.field || '', el.getAttribute('aria-label') || ''];
  const row = el.closest?.('.hud-row, .dim-field, .prop-row, label');
  if (row) parts.push(row.textContent || '');
  return parts.join(' ').toLowerCase();
}

function computeWheelScrubSpec(el, parsed, e) {
  const ctx = getInputContextText(el);
  const uLow = (parsed.unit || '').toLowerCase();
  const isShift = !!e.shiftKey;
  const isCoarse = !!(e.ctrlKey || e.altKey);

  // 1. Angle inputs
  if (uLow === 'deg' || uLow === '°' || /\b(angle|draft|rot|rotation|deg|tilt|bevel|sweep)\b/.test(ctx)) {
    return { step: isShift ? 0.5 : isCoarse ? 5 : 1, kind: 'angle', minFloor: null };
  }
  // 2. Integer / count inputs
  if (el.getAttribute('step') === '1' || /\b(count|sides|segs|segments|copies|teeth|qty|rows|cols|num)\b/.test(ctx)) {
    return { step: isCoarse ? 5 : 1, kind: 'int', minFloor: 1 };
  }
  // 3. Percentage
  if (uLow === '%') {
    return { step: isShift ? 0.5 : isCoarse ? 5 : 1, kind: 'pct', minFloor: null };
  }
  // 4. Explicit or app-unit inches
  const isInch = uLow === '"' || uLow === 'in' || (!uLow && prefs.units === 'in');
  if (isInch) {
    const nonNeg = /\b(thick|wall|rad|radius|dia|diameter|width|depth|height|size|len|length|fillet|chamfer|fc-val|v-sh-t)\b/.test(ctx);
    return {
      step: computeAutoWheelStep({ e, ctrlCoarse: true }).mm / MM_PER_IN, // CC-130
      kind: 'in',
      minFloor: nonNeg ? 0.03125 : null,
    };
  }
  // 5. Explicit cm / ft
  if (uLow === 'cm' || uLow === 'ft') {
    return { step: isShift ? 0.05 : isCoarse ? 1 : 0.1, kind: uLow, minFloor: null };
  }
  // 6. Length in mm (default)
  const nonNeg = /\b(thick|wall|rad|radius|dia|diameter|width|depth|height|size|len|length|fillet|chamfer|fc-val|v-sh-t)\b/.test(ctx);
  return {
    step: computeAutoWheelStep({ e, ctrlCoarse: true }).mm, // CC-130
    kind: 'mm',
    minFloor: nonNeg ? 0.1 : null,
  };
}

function numericInputUnderPointer(e) {
  if (!e || e.clientX == null) return null;
  const hit = document.elementFromPoint(e.clientX, e.clientY);
  if (!hit) return null;
  const el = hit.tagName === 'INPUT' ? hit : hit.closest?.('input');
  if (!el || el.tagName !== 'INPUT') return null;
  return parseWheelScrubInput(el) ? el : null;
}

window.addEventListener('wheel', (e) => {
  if (dimEditRec && dimEditRec.editing) return; // inline 3D dimension editor owns its wheel
  const el = numericInputUnderPointer(e);
  if (!el) return; // wheel zooms everywhere else
  if (window.ChipCADShell?.isActive?.() && el.id === 'v-sh-t') return; // Shell owns #v-sh-t with live clamping
  if (circleSizingActive() && el.id === 'circle-radius-pill-input') return; // circle pill has its own handler
  const parsed = parseWheelScrubInput(el);
  if (!parsed) return;

  e.preventDefault();
  e.stopImmediatePropagation();

  let dy = e.deltaY;
  if (e.deltaMode === 1) dy *= 16;
  else if (e.deltaMode === 2) dy *= 100;
  if (!dy) return;

  const dir = dy < 0 ? 1 : -1;
  const spec = computeWheelScrubSpec(el, parsed, e);
  let next = parsed.value + dir * spec.step;
  if (spec.kind === 'in' || spec.kind === 'mm' || spec.kind === 'cm' || spec.kind === 'ft') {
    next = snapToStep(next, spec.step);
  }

  const minAttr = el.getAttribute('min');
  const maxAttr = el.getAttribute('max');
  const minVal = minAttr !== null && minAttr !== '' ? parseFloat(minAttr) : NaN;
  const maxVal = maxAttr !== null && maxAttr !== '' ? parseFloat(maxAttr) : NaN;
  if (Number.isFinite(minVal)) next = Math.max(minVal, next);
  else if (spec.minFloor !== null && parsed.value >= 0) next = Math.max(spec.minFloor, next);
  if (Number.isFinite(maxVal)) next = Math.min(maxVal, next);

  const cleanNum = spec.kind === 'int'
    ? Math.round(next)
    : Number(next.toFixed(6));
  el.value = parsed.isNumberType
    ? String(cleanNum)
    : `${cleanNum}${parsed.space}${parsed.unit}`;

  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}, { passive: false, capture: true });

// Clicking empty 3D canvas blurs any focused input so normal camera zoom resumes immediately
renderer.domElement.addEventListener('pointerdown', () => {
  if (dimEditRec && dimEditRec.editing) return;
  const ae = document.activeElement;
  if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) {
    ae.blur();
  }
}, true);

// Pressing Escape while a numeric/dimension input is focused blurs it to restore camera zoom
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (dimEditRec && dimEditRec.editing) return;
  const ae = document.activeElement;
  if (!ae || ae.tagName !== 'INPUT') return;
  if (window.ChipCADShell?.isActive?.() && ae.id === 'v-sh-t') return; // Shell handles Esc
  if (isWheelScrubbableInput(ae)) {
    e.preventDefault();
    ae.blur();
  }
}, true);

// Initialize v0.1.4 toolbar and controllers
v014Ctrl = initV014(window.ChipCAD);
installExprInputs({ getUnits: () => prefs.units, getVars: () => currentParamVars() });
initToolbar();
syncActiveToolInToolbar(activeTool);

// Restore v0.14 metadata once initial state loads
setTimeout(() => {
  if (appState?.scene_meta?.v014 && v014Ctrl) {
    v014Ctrl.loadMeta(appState.scene_meta.v014);
  }
  if (window.ChipCADTextLabels && window.ChipCADTextLabels.loadFromState) {
    try { window.ChipCADTextLabels.loadFromState(appState); } catch (_) {}
  }
}, 400);

// Boot (moved here from mid-module in v0.1.4b: calling setTool() before the
// v0.1.3 'let lineState...' declarations threw a TDZ ReferenceError and aborted
// module evaluation, so the toolbar never initialised).
ensureInferenceEngine();
initPaintBucketUi();
syncPrefsUi();
setTool('select'); // v0.1.5a: clean slate starts in Select (SketchUp default)
window.__chipcadDeferEdges = true;
apiCall('/api/state?binary=1');

// ============================================================================
// ChipCAD v0.1.28 — File menu, Default Projects Folder (Documents/ChipCAD),
// Open picker from the Projects Folder, Save / Save As straight to disk.
// ============================================================================
const ChipCADFiles = (() => {
  const $ = (id) => document.getElementById(id);
  const fileMenuBtn = $('btn-file-menu');
  const fileMenu = $('file-dropdown');
  const exportDdEl = $('export-dropdown');
  let settings = null;          // last /api/settings payload
  let currentFile = null;       // filename inside the Projects Folder, full path if saved elsewhere (CC-131), or null
  let currentPath = null;       // CC-131: full absolute path of the saved file, or null
  let nativeDialogBusy = false;

  // CC-131 helpers
  const baseName = (pth) => String(pth || '').split(/[\\/]/).pop();
  const dirName = (pth) => { const s = String(pth || ''); const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')); return i > 0 ? s.slice(0, i) : s; };
  const isAbsPath = (pth) => /^([a-zA-Z]:[\\/]|[\\/]{1,2})/.test(String(pth || ''));
  function syncCurrentPath(d) {
    if (d && typeof d === 'object' && 'current_path' in d) currentPath = d.current_path || null;
    else if (d && d.path) currentPath = d.path;
    else if (currentFile && isAbsPath(currentFile)) currentPath = currentFile;
    else if (currentFile && settings && settings.projects_dir) currentPath = settings.projects_dir.replace(/[\\/]$/, '') + (settings.projects_dir.includes('\\') ? '\\' : '/') + currentFile;
    else currentPath = null;
    const rawName = (d && d.project_name) || (currentPath ? String(currentPath).split(/[\\/]/).pop() : (currentFile ? String(currentFile).split(/[\\/]/).pop() : ''));
    const cleanName = String(rawName || '').replace(/\.chipcad(\.json)?(\.gz)?$/i, '').replace(/\.json$/i, '').trim();
    if (cleanName && !/^untitled(\s+\d+)?(\s+project)?$/i.test(cleanName)) {
      if (appState) appState.project_name = cleanName;
      document.title = cleanName + ' — ChipCAD';
      try { window.ChipCADTabs?.renameActive?.(cleanName); } catch (_) {}
    }
    updateFileLocationUi();
  }
  function updateFileLocationUi() {
    const where = currentPath ? currentPath : 'Not saved yet';
    if (fileMenuBtn) fileMenuBtn.title = `File: New, Open, Save, Import, Export, Undo, Redo, Settings\nSaved: ${where}`;
    const sv = fileMenu && fileMenu.querySelector('[data-file-action="save"]');
    if (sv) sv.title = currentPath ? `Save to ${currentPath} (Ctrl+S)` : 'Save (Ctrl+S)';
    const sa = fileMenu && fileMenu.querySelector('[data-file-action="saveas"]');
    if (sa) sa.title = 'Save a copy anywhere on this PC (Ctrl+Shift+S)';
    let row = $('fm-saved-path');
    if (!row && fileMenu) {
      row = document.createElement('div');
      row.id = 'fm-saved-path';
      row.className = 'fm-saved-path';
      fileMenu.appendChild(row);
    }
    if (row) {
      row.textContent = currentPath ? `Saved: ${currentPath}` : 'Not saved yet';
      row.title = currentPath || 'Use Save As… (Ctrl+Shift+S) to save anywhere on this PC';
    }
  }

  async function jfetch(url, opts = {}) {
    const o = { method: opts.method || 'GET', headers: { 'Content-Type': 'application/json' }, cache: 'no-store' };
    if (opts.body !== undefined) o.body = JSON.stringify(opts.body);
    const res = await fetch(url, o);
    let data = null;
    try { data = await res.json(); } catch (_) { data = {}; }
    return { ok: res.ok, status: res.status, data: data || {} };
  }

  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  async function loadSettings() {
    const r = await jfetch('/api/settings');
    if (r.ok) {
      settings = r.data;
      currentFile = r.data.current_file || null;
      syncCurrentPath(r.data);
      fillSettingsInputs();
    }
    return settings;
  }

  function fillSettingsInputs() {
    const inp = $('projects-dir-input');
    if (inp && settings && document.activeElement !== inp) inp.value = settings.projects_dir || '';
    const note = $('projects-dir-note');
    if (note && settings) {
      note.textContent = settings.is_default
        ? 'Default location (Documents/ChipCAD). Save and Open use this folder.'
        : `Custom location. Default: ${settings.default_projects_dir}`;
    }
    const br = $('btn-projects-browse');
    if (br && settings && settings.browse_supported === false) {
      br.title = 'Folder picker not available here — type the path instead';
    }
  }

  // ---------------- File menu ----------------
  function closeFileMenu() {
    if (!fileMenu) return;
    fileMenu.classList.add('hidden');
    if (exportDdEl) exportDdEl.classList.add('hidden');
    if (fileMenuBtn) fileMenuBtn.setAttribute('aria-expanded', 'false');
  }
  function openFileMenu() {
    fileMenu.classList.remove('hidden');
    fileMenuBtn.setAttribute('aria-expanded', 'true');
    const sp = $('settings-popover');
    if (sp) sp.classList.add('hidden');
  }
  if (fileMenuBtn && fileMenu) {
    fileMenuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (fileMenu.classList.contains('hidden')) openFileMenu(); else closeFileMenu();
    });
    document.addEventListener('pointerdown', (e) => {
      if (!fileMenu.classList.contains('hidden') && !e.target.closest('.file-menu-wrap')) closeFileMenu();
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !fileMenu.classList.contains('hidden')) { closeFileMenu(); }
    });
    fileMenu.addEventListener('click', (e) => {
      const sub = e.target.closest('.fm-sub-toggle');
      if (sub) {
        e.stopPropagation();
        exportDdEl.classList.toggle('hidden');
        return;
      }
      const item = e.target.closest('[data-file-action]');
      if (item) {
        e.stopPropagation();
        closeFileMenu();
        const a = item.dataset.fileAction;
        if (a === 'new') newProject();
        else if (a === 'open') openProjectPicker();
        else if (a === 'save') saveProject(false);
        else if (a === 'saveas') saveProject(true);
        else if (a === 'savenewver') { window.__chipcadSaveNewVersion = true; saveProject(false); }
        else if (a === 'sheet') window.ChipCADSheets?.openDrawingSheet?.();
        else if (a === 'labels') window.ChipCADLabels?.openLabelsModal?.();
        else if (a === 'sharelan') window.ChipCADSheets?.openShareLan?.();
        else if (a === 'settings') openSettings();
        else if (a === 'undo') { if (!item.disabled) doUndo(); }
        else if (a === 'redo') { if (!item.disabled) doRedo(); }
        return;
      }
      if (e.target.closest('#export-dropdown .dd-item')) closeFileMenu();
      if (e.target.closest('#btn-import-step')) closeFileMenu();
      if (e.target.closest('#btn-catalog-hub')) closeFileMenu();
    });
    const subWrap = fileMenu.querySelector('.fm-sub-wrap');
    if (subWrap) {
      subWrap.addEventListener('mouseenter', () => exportDdEl.classList.remove('hidden'));
      subWrap.addEventListener('mouseleave', () => exportDdEl.classList.add('hidden'));
    }
  }

  function openSettings() {
    const sp = $('settings-popover');
    if (!sp) return;
    sp.classList.remove('hidden');
    const tab = sp.querySelector('.sp-tab[data-sp-tab="general"]');
    if (tab) tab.click();
    loadSettings().then(() => { const i = $('projects-dir-input'); if (i) { i.focus(); i.select(); } });
  }

  // ---------------- Modal helpers ----------------
  function makeModal(cls, inner) {
    closeModals();
    const back = document.createElement('div');
    back.className = 'cc-modal-backdrop';
    back.innerHTML = `<div class="cc-modal ${cls}" role="dialog" aria-modal="true">${inner}</div>`;
    document.body.appendChild(back);
    back.addEventListener('pointerdown', (e) => { if (e.target === back) closeModals(); });
    return back;
  }
  function closeModals() {
    document.querySelectorAll('.cc-modal-backdrop').forEach((m) => m.remove());
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.querySelector('.cc-modal-backdrop')) { e.stopPropagation(); closeModals(); }
  }, true);

  function fmtWhen(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    const t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return sameDay ? `Today ${t}` : `${d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' })} ${t}`;
  }
  function fmtSize(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }

  // ---------------- Open ----------------
  async function openProjectPicker() {
    await loadSettings();
    const r = await jfetch('/api/projects');
    const dir = (r.ok && r.data.projects_dir) || (settings && settings.projects_dir) || '';
    const list = (r.ok && r.data.projects) || [];
    const rows = list.length ? `<div class="cc-proj-grid">${list.map((p) => `
      <button type="button" class="cc-proj-card cc-proj-row${(p.filename === currentFile || (currentPath && !isAbsPath(currentFile || '') && p.filename === baseName(currentPath))) ? ' current' : ''}" data-filename="${escHtml(p.filename)}" data-path="${escHtml(p.path || '')}" title="Open ${escHtml(p.filename)}">
        ${(p.thumb_url || p.thumbnail) ? `<img class="cc-proj-thumb" alt="" src="${escHtml(p.thumb_url || p.thumbnail)}" />` : `<span class="cc-proj-thumb cc-proj-thumb-fallback">${escHtml((p.name || 'Part').slice(0, 1))}</span>`}
        <span class="cc-proj-main"><span class="cc-proj-name">${escHtml(p.name)}${p.version_badge ? ` <em class="cc-ver-badge">${escHtml(p.version_badge)}</em>` : ''}</span><span class="cc-proj-file">${escHtml(p.filename)}</span></span>
        <span class="cc-proj-meta"><span>${escHtml(fmtWhen(p.modified_ms))}</span><span>${p.parts} part${p.parts === 1 ? '' : 's'}</span></span>
      </button>`).join('')}</div>`
      : '<div class="cc-proj-empty">No saved projects in this folder yet.<br>Use <b>Save</b> (Ctrl+S) to save the current project here.</div>';
    const back = makeModal('cc-open-modal', `
      <div class="cc-modal-head"><span class="cc-modal-title">Open Project</span><button type="button" class="cc-modal-x" title="Close (Esc)">✕</button></div>
      <div class="cc-open-pathbar">
        <input id="cc-open-dir" class="sp-path-input" type="text" spellcheck="false" value="${escHtml(dir)}" title="Projects folder" />
        <button type="button" class="tb-btn chip-btn" data-act="browsepc">Browse…</button>
      </div>
      <div class="cc-proj-list">${rows}</div>
      <label class="cc-field-label" for="cc-open-path">Open a project by full path</label>
      <input id="cc-open-path" class="sp-path-input" type="text" spellcheck="false" autocomplete="off" placeholder="C:\\Users\\you\\Documents\\cabinet.chipcad.json" />
      <div class="cc-modal-foot">
        <button type="button" class="tb-btn chip-btn sp-primary" data-act="openpath" title="Open the project at the path above">Open path</button>
        <button type="button" class="tb-btn chip-btn" data-act="browsepc" title="Open a ChipCAD project from any folder on this PC">Browse PC…</button>
        <button type="button" class="tb-btn chip-btn" data-act="browse" title="Load a project file downloaded or copied from another computer">Choose from computer…</button>
        <span class="cc-foot-spacer"></span>
        <button type="button" class="tb-btn chip-btn" data-act="cancel">Cancel</button>
      </div>`);
    back.querySelector('.cc-modal-x').onclick = closeModals;
    back.querySelector('[data-act="cancel"]').onclick = closeModals;
    back.querySelector('[data-act="browse"]').onclick = () => { closeModals(); $('file-load-proj').click(); };
    back.querySelector('[data-act="browsepc"]').onclick = () => browsePcOpen();
    const openPath = async () => {
      const pth = (back.querySelector('#cc-open-path')?.value || '').trim();
      if (!pth) return;
      closeModals();
      await openFromPath(pth);
    };
    back.querySelector('[data-act="openpath"]').onclick = openPath;
    back.querySelector('#cc-open-path')?.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') openPath();
    });
    const settingsBtn = back.querySelector('[data-act="settings"]');
    if (settingsBtn) settingsBtn.onclick = () => { closeModals(); openSettings(); };
    back.querySelectorAll('.cc-proj-row').forEach((row) => {
      row.onclick = () => openFromFolder(row.dataset.filename, row.dataset.path);
    });
    const first = back.querySelector('.cc-proj-row');
    if (first) first.focus();
  }

  async function openFromFolder(filename, fullPath) {
    const body = fullPath ? { path: fullPath, filename } : { filename };
    const r = await jfetch('/api/projects/open', { method: 'POST', body });
    if (!r.ok) { showToast(r.data.error || 'Could not open project', true); return; }
    closeModals();
    if (r.data.state) applyState(r.data.state);
    currentFile = r.data.filename || filename;
    syncCurrentPath(r.data);
    showToast(`Opened ${r.data.path || filename}`);
    try { fitView(); } catch (_) {}
  }

  // ---------------- Save ----------------
  function suggestedName() {
    if (currentFile) return baseName(currentFile).replace(/.chipcad.json$/i, '').replace(/.json$/i, '').replace(/.chipcad$/i, '');
    const n = (appState && appState.project_name) || '';
    return (!n || /^untitled/i.test(n)) ? 'Untitled' : n;
  }

  function askName(title, initial, okLabel) {
    return new Promise((resolve) => {
      const dir = (settings && settings.projects_dir) || '';
      const back = makeModal('cc-save-modal', `
        <div class="cc-modal-head"><span class="cc-modal-title">${escHtml(title)}</span><button type="button" class="cc-modal-x" title="Close (Esc)">✕</button></div>
        <label class="cc-field-label" for="cc-save-name">Project name</label>
        <div class="cc-name-row"><input id="cc-save-name" class="sp-path-input" type="text" spellcheck="false" autocomplete="off" value="${escHtml(initial)}" /><span class="cc-name-ext">.chipcad.json</span></div>
        <div class="cc-modal-dir" title="${escHtml(dir)}">Saves to: <b>${escHtml(dir)}</b></div>
        <div class="cc-save-warn hidden"></div>
        <div class="cc-modal-foot"><span class="cc-foot-spacer"></span>
          <button type="button" class="tb-btn chip-btn" data-act="cancel">Cancel</button>
          <button type="button" class="tb-btn chip-btn sp-primary" data-act="ok">${escHtml(okLabel)}</button>
        </div>`);
      const inp = back.querySelector('#cc-save-name');
      const done = (v) => { closeModals(); resolve(v); };
      back.querySelector('.cc-modal-x').onclick = () => done(null);
      back.querySelector('[data-act="cancel"]').onclick = () => done(null);
      back.querySelector('[data-act="ok"]').onclick = () => done(inp.value.trim() || null);
      inp.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') done(inp.value.trim() || null);
        if (e.key === 'Escape') done(null);
      });
      setTimeout(() => { inp.focus(); inp.select(); }, 20);
    });
  }

  async function doSave(name, overwrite) {
    try { await hierSave(); } catch (_) {}
    try { await window.ChipCADHistoryOps?.syncSketches?.(); } catch (_) {}
    const body = {};
    if (name) body.name = name;
    if (overwrite) body.overwrite = true;
    if (window.__chipcadSaveNewVersion) body.new_version = true;
    window.__chipcadSaveNewVersion = false;
    return jfetch('/api/projects/save', { method: 'POST', body });
  }

  async function captureProjectThumbnail() {
    try {
      const canvas = renderer && renderer.domElement;
      if (!canvas || !canvas.toDataURL) return;
      try { renderer.render(scene, camera); } catch (_) {}
      const thumbnail = canvas.toDataURL('image/jpeg', 0.62);
      if (!thumbnail || thumbnail.length < 32) return;
      const cur = (appState && appState.scene_meta && typeof appState.scene_meta === 'object') ? { ...appState.scene_meta } : {};
      cur.thumbnail = thumbnail;
      if (appState) appState.scene_meta = cur;
      await fetch('/api/scene/meta', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cur) });
    } catch (_) {}
  }

  async function saveProject(saveAs) {
    await captureProjectThumbnail();
    await loadSettings();
    // CC-131: Save As (and the first Save of an unsaved project) opens the standard OS Save As dialog so it can go anywhere on the PC.
    if (saveAs || !currentFile) {
      await saveAsAnywhere(!!saveAs);
      return;
    }
    let r = await doSave(null, false);
    if (r.status === 409 && r.data.exists) {
      const ok = await confirmOverwrite(r.data.filename);
      if (!ok) return;
      r = await doSave(null, true);
    }
    if (!r.ok) { showToast(r.data.error || 'Could not save project', true); return; }
    currentFile = r.data.filename;
    syncCurrentPath(r.data);
    showToast(`Saved ${r.data.path}`);
  }

  async function saveToPath(pth, overwrite) {
    try { await hierSave(); } catch (_) {}
    return jfetch('/api/projects/save', { method: 'POST', body: { path: pth, overwrite: !!overwrite } });
  }

  async function finishPathSave(pth, overwrite) {
    let r = await saveToPath(pth, overwrite);
    if (r.status === 409 && r.data.exists) {
      const ok = await confirmOverwrite(r.data.path || pth);
      if (!ok) return false;
      r = await saveToPath(pth, true);
    }
    if (!r.ok) { showToast(r.data.error || 'Could not save project', true); return false; }
    currentFile = r.data.filename;
    syncCurrentPath(r.data);
    const full = r.data.path || pth;
    showToast(`Saved ${baseName(full)} to ${dirName(full)}`);
    return true;
  }

  async function saveAsAnywhere(isSaveAs) {
    if (nativeDialogBusy) return;
    const d = await jfetch('/api/dialog/save-defaults');
    const initialDir = (d.ok && d.data.initial_dir) || (settings && settings.projects_dir) || '';
    const defName = (isSaveAs && currentFile ? suggestedName() : suggestedName()) + '.chipcad.json';
    // In-app folder + name dialog. A native Windows Save window cannot be completed from the page,
    // and a failed native dialog was previously treated as Cancel, so the project never saved.
    const pick = await askFolderAndName(isSaveAs ? 'Save Project As' : 'Save Project', initialDir, defName);
    if (!pick) return;
    const sep = /[\\]/.test(pick.folder) ? '\\' : '/';
    const full = pick.folder.replace(/[\\/]$/, '') + sep + pick.name;
    await finishPathSave(full, false);
  }

  function askFolderAndName(title, folder, filename) {
    return new Promise((resolve) => {
      const back = makeModal('cc-save-modal cc-saveas-modal', `
        <div class="cc-modal-head"><span class="cc-modal-title">${escHtml(title)}</span><button type="button" class="cc-modal-x" title="Close (Esc)">✕</button></div>
        <label class="cc-field-label" for="cc-save-folder">Folder</label>
        <input id="cc-save-folder" class="sp-path-input" type="text" spellcheck="false" autocomplete="off" value="${escHtml(folder)}" />
        <label class="cc-field-label" for="cc-save-name">File name</label>
        <input id="cc-save-name" class="sp-path-input" type="text" spellcheck="false" autocomplete="off" value="${escHtml(filename)}" />
        <div class="cc-modal-dir">Type any folder on this PC. Adds .chipcad.json if no extension is given.</div>
        <div class="cc-modal-foot"><span class="cc-foot-spacer"></span>
          <button type="button" class="tb-btn chip-btn" data-act="cancel">Cancel</button>
          <button type="button" class="tb-btn chip-btn sp-primary" data-act="ok">Save</button>
        </div>`);
      const f = back.querySelector('#cc-save-folder');
      const n = back.querySelector('#cc-save-name');
      const done = (v) => { closeModals(); resolve(v); };
      const ok = () => { const folder = f.value.trim(); const name = n.value.trim(); done(folder && name ? { folder, name } : null); };
      back.querySelector('.cc-modal-x').onclick = () => done(null);
      back.querySelector('[data-act="cancel"]').onclick = () => done(null);
      back.querySelector('[data-act="ok"]').onclick = ok;
      [f, n].forEach((inp) => inp.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') ok();
        if (e.key === 'Escape') done(null);
      }));
      setTimeout(() => { n.focus(); n.select(); }, 20);
    });
  }

  async function browsePcOpen() {
    closeModals();
    if (nativeDialogBusy) return;
    nativeDialogBusy = true;
    let r;
    try {
      r = await jfetch('/api/dialog/open-file', { method: 'POST', body: { initial_dir: currentPath ? dirName(currentPath) : '' } });
    } finally { nativeDialogBusy = false; }
    if (r && r.ok && r.data.supported !== false) {
      if (r.data.cancelled || !r.data.path) return;
      await openFromPath(r.data.path);
      return;
    }
    // No native dialog here: fall back to the browser's file chooser.
    $('file-load-proj').click();
  }

  async function openFromPath(pth) {
    const r = await jfetch('/api/projects/open', { method: 'POST', body: { path: pth } });
    if (!r.ok) { showToast(r.data.error || 'Could not open project', true); return; }
    closeModals();
    if (r.data.state) applyState(r.data.state);
    currentFile = r.data.filename || pth;
    syncCurrentPath(r.data);
    showToast(`Opened ${r.data.path || pth}`);
    try { fitView(); } catch (_) {}
  }

  function confirmOverwrite(filename) {
    return new Promise((resolve) => {
      const back = makeModal('cc-save-modal', `
        <div class="cc-modal-head"><span class="cc-modal-title">Replace existing project?</span></div>
        <div class="cc-modal-dir"><b>${escHtml(filename)}</b> already exists in the Projects Folder.</div>
        <div class="cc-modal-foot"><span class="cc-foot-spacer"></span>
          <button type="button" class="tb-btn chip-btn" data-act="cancel">Cancel</button>
          <button type="button" class="tb-btn chip-btn sp-primary" data-act="ok">Replace</button>
        </div>`);
      back.querySelector('[data-act="cancel"]').onclick = () => { closeModals(); resolve(false); };
      back.querySelector('[data-act="ok"]').onclick = () => { closeModals(); resolve(true); };
    });
  }

  async function newProject() {
    const hasParts = appState && appState.parts && appState.parts.length;
    const hasSketches = (drawnSketches && drawnSketches.length) || (appState && appState.sketches && appState.sketches.length);
    if (hasParts || hasSketches) {
      const ok = await new Promise((resolve) => {
        const back = makeModal('cc-save-modal', `
          <div class="cc-modal-head"><span class="cc-modal-title">Start a new project?</span></div>
          <div class="cc-modal-dir">The current project will be cleared. Unsaved changes are lost (Undo can bring them back).</div>
          <div class="cc-modal-foot"><span class="cc-foot-spacer"></span>
            <button type="button" class="tb-btn chip-btn" data-act="save">Save first…</button>
            <button type="button" class="tb-btn chip-btn" data-act="cancel">Cancel</button>
            <button type="button" class="tb-btn chip-btn sp-primary" data-act="ok">New Project</button>
          </div>`);
        back.querySelector('[data-act="cancel"]').onclick = () => { closeModals(); resolve(false); };
        back.querySelector('[data-act="ok"]').onclick = () => { closeModals(); resolve(true); };
        back.querySelector('[data-act="save"]').onclick = async () => { closeModals(); await saveProject(false); resolve(false); };
      });
      if (!ok) return;
    }
    const r = await jfetch('/api/projects/new', { method: 'POST', body: {} });
    if (r.ok) {
      applyState(r.data.state || r.data);
      try { hydrateDrawnSketches([]); } catch (_) {}
      try { hydrateGuides([]); } catch (_) {}
      try { hydratePlacedDims([]); } catch (_) {}
      sketchConstraints = [];
      selectedConstraintId = null;
      if (window.ChipCADSketchSelect) window.ChipCADSketchSelect.clear();
      refreshConstraintGlyphs();
      lastMoveCopy = null;
      vcbBuffer = '';
      updateVcbPill();
      moveState = null;
      currentFile = null; currentPath = null; updateFileLocationUi(); showToast('New project');
    }
  }

  // "Choose from computer…" keeps the existing local-file load path; remember its name for Save.
  const fileLoadProjEl = $('file-load-proj');
  if (fileLoadProjEl) {
    fileLoadProjEl.addEventListener('change', () => {
      const f = fileLoadProjEl.files && fileLoadProjEl.files[0];
      if (f) {
        const fn = /.json$/i.test(f.name) ? f.name : null;
        currentFile = fn;
        currentPath = null; // browser uploads have no disk path; plain Save goes to the Projects Folder
        jfetch('/api/projects/current', { method: 'POST', body: { filename: fn } });
      }
    }, true);
  }

  // ---------------- Settings: Projects Folder ----------------
  async function saveProjectsDir(body, okMsg) {
    const r = await jfetch('/api/settings', { method: 'POST', body });
    const note = $('projects-dir-note');
    if (!r.ok) {
      if (note) { note.textContent = r.data.error || 'Could not save settings'; note.classList.add('error'); }
      showToast(r.data.error || 'Could not save Projects Folder', true);
      return;
    }
    settings = r.data;
    const inp = $('projects-dir-input');
    if (inp) inp.value = settings.projects_dir;
    if (note) note.classList.remove('error');
    fillSettingsInputs();
    showToast(okMsg || `Projects Folder: ${settings.projects_dir}`);
  }
  const btnSaveSet = $('btn-projects-save');
  if (btnSaveSet) btnSaveSet.onclick = (e) => { e.stopPropagation(); saveProjectsDir({ projects_dir: $('projects-dir-input').value }); };
  const btnReset = $('btn-projects-reset');
  if (btnReset) btnReset.onclick = (e) => { e.stopPropagation(); saveProjectsDir({ reset: true }, 'Projects Folder reset to Documents/ChipCAD'); };
  const btnBrowse = $('btn-projects-browse');
  if (btnBrowse) btnBrowse.onclick = async (e) => {
    e.stopPropagation();
    const note = $('projects-dir-note');
    if (note) note.textContent = 'Choose a folder in the picker window…';
    const r = await jfetch('/api/settings/browse_folder', { method: 'POST', body: {} });
    if (r.ok && r.data.ok && r.data.path) {
      $('projects-dir-input').value = r.data.path;
      if (note) note.textContent = 'Click Save Settings to use this folder.';
    } else if (r.ok && r.data.cancelled) {
      fillSettingsInputs();
    } else {
      if (note) note.textContent = (r.data && r.data.message) || 'Folder picker unavailable — type the folder path instead.';
    }
  };
  const dirInput = $('projects-dir-input');
  if (dirInput) {
    dirInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') saveProjectsDir({ projects_dir: dirInput.value });
    });
    dirInput.addEventListener('click', (e) => e.stopPropagation());
  }
  $('btn-settings')?.addEventListener('click', () => { setTimeout(loadSettings, 0); });

  // ---------------- Keyboard shortcuts ----------------
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 's') { e.preventDefault(); e.stopPropagation(); closeFileMenu(); saveProject(!!e.shiftKey); }
    else if (k === 'o') { e.preventDefault(); e.stopPropagation(); closeFileMenu(); openProjectPicker(); }
  }, true);

  loadSettings();
  return { openProjectPicker, saveProject, openSettings, newProject, browsePcOpen, getCurrentFile: () => currentFile, getCurrentPath: () => currentPath };
})();
window.ChipCADFiles = ChipCADFiles;

// ==== CC-78: Dock floating tool pop-ups upper-left of the 3D viewport, draggable by title bar, remembered ====
(function () {
  const KEY = 'chipcad.hudDockPos';
  const DEF_X = 14, DEF_Y = 14, EDGE = 4;
  const TIP = 'Drag to move · Double-click to reset';
  let dragging = false;

  const vpWrap = () => document.getElementById('viewport-wrap');
  function loadPos() {
    try {
      const p = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return { x: p.x, y: p.y };
    } catch (_) {}
    return { x: DEF_X, y: DEF_Y };
  }
  function savePos(x, y) { try { localStorage.setItem(KEY, JSON.stringify({ x: Math.round(x), y: Math.round(y) })); } catch (_) {} }
  function clearPos() { try { localStorage.removeItem(KEY); } catch (_) {} }

  // Coordinate frame: the HUD's offset parent (or the window for position:fixed HUDs such as Edit Step).
  function frame(hud) {
    const vp = vpWrap();
    if (!vp) return null;
    const vr = vp.getBoundingClientRect();
    const fixed = getComputedStyle(hud).position === 'fixed';
    let base = { left: 0, top: 0 };
    if (!fixed) {
      const op = hud.offsetParent;
      if (op && op !== document.body) {
        const or = op.getBoundingClientRect();
        base = { left: or.left + op.clientLeft, top: or.top + op.clientTop };
      }
    }
    return { x0: vr.left - base.left, y0: vr.top - base.top, w: vp.clientWidth, h: vp.clientHeight };
  }
  function clampPos(hud, x, y) {
    const f = frame(hud);
    if (!f) return { x, y };
    const hw = hud.offsetWidth || 280, hh = hud.offsetHeight || 120;
    const maxX = Math.max(EDGE, f.w - hw - EDGE);
    const maxY = Math.max(EDGE, f.h - hh - EDGE);
    return { x: Math.min(Math.max(EDGE, x), maxX), y: Math.min(Math.max(EDGE, y), maxY) };
  }
  function place(hud, x, y) {
    const f = frame(hud);
    if (!f) return;
    const c = clampPos(hud, x, y);
    hud.style.left = Math.round(f.x0 + c.x) + 'px';
    hud.style.top = Math.round(f.y0 + c.y) + 'px';
    hud.style.right = 'auto';
    hud.style.bottom = 'auto';
    hud.style.transform = 'none';
    hud.dataset.hudX = String(Math.round(c.x));
    hud.dataset.hudY = String(Math.round(c.y));
  }
  function isVisible(hud) {
    return hud.isConnected && !hud.classList.contains('hidden') && getComputedStyle(hud).display !== 'none';
  }
  function applyDock(hud) {
    if (!isVisible(hud) || dragging) return;
    const p = loadPos();
    place(hud, p.x, p.y);
  }
  function applyAll() {
    document.querySelectorAll('.float-hud').forEach((h) => applyDock(h));
  }

  function titleOf(hud, target, ev) {
    // Pointer capture during a title drag retargets click/dblclick to the HUD itself.
    if (target === hud && ev) {
      const tt = hud.querySelector('.hud-title');
      if (!tt) return null;
      const r = tt.getBoundingClientRect();
      return (ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) ? tt : null;
    }
    if (!(target instanceof Element)) return null;
    const t = target.closest('.hud-title');
    if (!t || !hud.contains(t)) return null;
    if (target.closest('button, input, select, textarea, a, label, [contenteditable="true"]')) return null;
    return t;
  }

  function makeHudDraggable(hud) {
    if (!hud || hud.dataset.hudDrag === '1') { if (hud) refreshTitle(hud); return; }
    hud.dataset.hudDrag = '1';
    hud.classList.add('hud-dockable');
    refreshTitle(hud);

    hud.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const title = titleOf(hud, e.target, e);
      if (!title) return;
      e.preventDefault();
      e.stopPropagation();
      const sx = e.clientX, sy = e.clientY;
      const ox = parseFloat(hud.dataset.hudX || String(DEF_X));
      const oy = parseFloat(hud.dataset.hudY || String(DEF_Y));
      let moved = false;
      dragging = true;
      title.classList.add('hud-dragging');
      document.body.classList.add('hud-drag-active');
      try { hud.setPointerCapture(e.pointerId); } catch (_) {}
      const sel = window.getSelection && window.getSelection();
      if (sel && sel.removeAllRanges) sel.removeAllRanges();

      const onMove = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const dx = ev.clientX - sx, dy = ev.clientY - sy;
        if (Math.hypot(dx, dy) > 2) moved = true;
        if (moved) place(hud, ox + dx, oy + dy);
      };
      const onUp = (ev) => {
        ev.stopPropagation();
        hud.removeEventListener('pointermove', onMove);
        hud.removeEventListener('pointerup', onUp);
        hud.removeEventListener('pointercancel', onUp);
        try { hud.releasePointerCapture(e.pointerId); } catch (_) {}
        title.classList.remove('hud-dragging');
        document.body.classList.remove('hud-drag-active');
        dragging = false;
        if (moved) savePos(parseFloat(hud.dataset.hudX), parseFloat(hud.dataset.hudY));
        const s = window.getSelection && window.getSelection();
        if (s && s.removeAllRanges) s.removeAllRanges();
        // Swallow the click that follows a drag so it never reaches tool / click-away logic.
        if (moved) {
          const swallow = (ce) => { ce.stopPropagation(); ce.preventDefault(); };
          window.addEventListener('click', swallow, { capture: true, once: true });
          setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
        }
      };
      hud.addEventListener('pointermove', onMove);
      hud.addEventListener('pointerup', onUp);
      hud.addEventListener('pointercancel', onUp);
    });
    // Block native text selection / drag while starting on the title.
    hud.addEventListener('mousedown', (e) => { if (titleOf(hud, e.target, e)) { e.preventDefault(); e.stopPropagation(); } });
    hud.addEventListener('dragstart', (e) => { if (e.target instanceof Element && e.target.closest('.hud-title')) e.preventDefault(); });

    hud.addEventListener('dblclick', (e) => {
      if (!titleOf(hud, e.target, e)) return;
      e.preventDefault();
      e.stopPropagation();
      clearPos();
      place(hud, DEF_X, DEF_Y);
      const s = window.getSelection && window.getSelection();
      if (s && s.removeAllRanges) s.removeAllRanges();
    });
  }
  function refreshTitle(hud) {
    const t = hud.querySelector('.hud-title');
    if (t && t.getAttribute('title') !== TIP) t.setAttribute('title', TIP);
  }

  function scan() {
    document.querySelectorAll('.float-hud').forEach((hud) => {
      makeHudDraggable(hud);
      applyDock(hud);
    });
  }

  function start() {
    scan();
    const mo = new MutationObserver((muts) => {
      let need = false;
      for (const m of muts) {
        if (m.type === 'childList') { need = true; break; }
        if (m.type === 'attributes' && m.target instanceof Element && m.target.classList.contains('float-hud')) { need = true; break; }
      }
      if (need) scan();
    });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    window.addEventListener('resize', () => applyAll());
    if (window.ResizeObserver && vpWrap()) new ResizeObserver(() => applyAll()).observe(vpWrap());
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();

  window.makeHudDraggable = makeHudDraggable;
  window.ChipCADHudDock = { applyAll, applyOne: (h) => { makeHudDraggable(h); applyDock(h); }, reset: () => { clearPos(); applyAll(); }, getPos: loadPos };
})();

// CC-83: Load Scaled 2D Drawing Sheets (PDF/SVG), Searchable Settings, and LAN Live View
import('./sheets.js?v=0.1.38').catch(err => console.error('Failed to load sheets.js:', err));
import('./labels.js?v=0.1.41-labels2').catch(err => console.error('Failed to load labels.js:', err));

// ==== CC-84: hooks for Multi-Project Document Tabs (web/tabs.js) ====
window.ChipCADDocHost = {
  // Cancel any live tool preview / selection so nothing leaks between project tabs.
  prepareForSwitch() {
    try { setTool('select'); } catch (_) {}
    try { cancelActiveToolOp(); } catch (_) {}
    try { clearActiveSketch(); } catch (_) {}
    try { if (typeof clearFcBrepPreview === 'function') clearFcBrepPreview(); } catch (_) {}
    selectedFace = null;
    selectedEdges = [];
    selectedPartId = null;
    try { hideHuds(); } catch (_) {}
    document.querySelectorAll('.float-hud, .ctx-menu, .context-menu, #cc-context-menu, .pp-rmb-menu').forEach((el) => el.classList.add('hidden'));
    document.querySelectorAll('.cc-modal-backdrop').forEach((m) => m.remove());
    camAnim = null;
    try { refreshHighlights(); } catch (_) {}
  },
  getCamera() {
    return {
      pos: camera.position.toArray(),
      target: controls.target.toArray(),
      up: camera.up.toArray(),
      zoom: camera.zoom,
    };
  },
  setCamera(c) {
    camAnim = null;
    if (!c || !Array.isArray(c.pos) || !Array.isArray(c.target)) {
      camera.up.set(0, 0, 1);
      camera.position.set(170, -170, 140);
      controls.target.set(0, 0, 0);
      camera.zoom = 1;
    } else {
      camera.position.fromArray(c.pos);
      controls.target.fromArray(c.target);
      if (Array.isArray(c.up)) camera.up.fromArray(c.up);
      camera.zoom = c.zoom || 1;
    }
    camera.updateProjectionMatrix();
    controls.update();
  },
  fitView: () => { try { fitView(); } catch (_) {} },
  // Client-only sketch geometry / guides / dims travel with their tab (kept by reference).
  takeClientState() {
    const s = {
      sketches: drawnSketches.splice(0, drawnSketches.length),
      guides: constructionGuides.splice(0, constructionGuides.length),
      dims: placedDims,
    };
    placedDims = [];
    return s;
  },
  putClientState(s) {
    drawnSketches.splice(0, drawnSketches.length);
    constructionGuides.splice(0, constructionGuides.length);
    if (s) {
      for (const sk of s.sketches || []) drawnSketches.push(sk);
      for (const g of s.guides || []) constructionGuides.push(g);
      placedDims = Array.isArray(s.dims) ? s.dims : [];
    } else {
      placedDims = [];
    }
    try { renderDrawnSketches(); } catch (_) {}
    try { renderGuides3D(); syncGuideLabels(); } catch (_) {}
    try { renderPlacedDims3D(); syncPlacedDimBadges(); } catch (_) {}
  },
  clearHierarchyCache() {
    try { localStorage.removeItem('chipcad.partHierarchy'); } catch (_) {}
  },
  applyState: (st) => applyState(st),
};
import('./sheets.js?v=0.1.38').catch(err => console.error('Failed to load sheets.js:', err));
import('./labels.js?v=0.1.41-labels2').catch(err => console.error('Failed to load labels.js:', err));

// ---- CC-91: Tabbed Settings modal (left category tabs, search across tabs, factory reset) ----
(function initTabbedSettings() {
  const pop = document.getElementById('settings-popover');
  if (!pop) return;
  // Move the modal to <body> so no toolbar stacking context can put the backdrop above it
  if (pop.parentElement !== document.body) document.body.appendChild(pop);
  const sideTabs = Array.from(pop.querySelectorAll('[data-sp-side]'));
  const panes = Array.from(pop.querySelectorAll('[data-sp-pane]'));
  const search = document.getElementById('sp-search');
  const emptyMsg = document.getElementById('sp-search-empty');
  let activeTab = 'units';

  // Backdrop behind the modal
  let backdrop = document.getElementById('settings-backdrop');
  if (!backdrop) {
    backdrop = document.createElement('div');
    backdrop.id = 'settings-backdrop';
    backdrop.className = 'settings-backdrop hidden';
    document.body.appendChild(backdrop);
  }
  const syncBackdrop = () => backdrop.classList.toggle('hidden', pop.classList.contains('hidden'));
  new MutationObserver(syncBackdrop).observe(pop, { attributes: true, attributeFilter: ['class'] });
  backdrop.addEventListener('pointerdown', (e) => { e.stopPropagation(); closeSettings(); });
  function closeSettings() {
    pop.classList.add('hidden');
    hideResetConfirm();
    syncBackdrop();
  }
  document.getElementById('sp-close')?.addEventListener('click', (e) => { e.stopPropagation(); closeSettings(); });
  document.getElementById('sp-done')?.addEventListener('click', (e) => { e.stopPropagation(); closeSettings(); });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !pop.classList.contains('hidden')) closeSettings();
  });

  function hotkeyTabClick(name) {
    const t = pop.querySelector('.sp-tab[data-sp-tab="' + name + '"]');
    if (t) t.click();
  }

  function applySearch() {
    const q = (search?.value || '').trim().toLowerCase();
    let any = false;
    for (const pane of panes) {
      let paneMatch = false;
      for (const cat of pane.querySelectorAll('.sp-cat-group')) {
        let catMatch = false;
        for (const item of cat.querySelectorAll('[data-sp-item]')) {
          const kw = ((item.dataset.spKw || '') + ' ' + item.textContent + ' ' + (cat.querySelector('.sp-cat-head')?.textContent || '')).toLowerCase();
          const m = !q || kw.includes(q);
          item.classList.toggle('sp-filtered-out', !m);
          if (m) catMatch = true;
        }
        cat.classList.toggle('sp-filtered-out', !catMatch);
        if (catMatch) paneMatch = true;
      }
      if (q) {
        pane.classList.toggle('hidden', !paneMatch);
        pane.classList.toggle('sp-search-hit', paneMatch);
      } else {
        pane.classList.remove('sp-search-hit');
        pane.classList.toggle('hidden', pane.dataset.spPane !== activeTab);
      }
      if (paneMatch) any = true;
    }
    pop.classList.toggle('sp-searching', !!q);
    if (emptyMsg) emptyMsg.classList.toggle('hidden', !q || any);
  }

  function setSideTab(name) {
    activeTab = name;
    sideTabs.forEach(b => {
      const on = b.dataset.spSide === name;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    hotkeyTabClick(name === 'hotkeys' ? 'hotkeys' : 'general');
    const hk = document.getElementById('hk-panel');
    if (hk && name !== 'hotkeys') hk.classList.add('hidden');
    if (search && search.value) { search.value = ''; }
    applySearch();
  }
  sideTabs.forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); setSideTab(b.dataset.spSide); }));

  // Search across all tabs (runs after sheets.js filter so it wins)
  if (search) {
    search.addEventListener('input', () => {
      if (search.value.trim() && activeTab === 'hotkeys') setSideTabKeepSearch();
      setTimeout(applySearch, 0);
    });
  }
  function setSideTabKeepSearch() {
    activeTab = 'units';
    sideTabs.forEach(b => b.classList.toggle('active', false));
    hotkeyTabClick('general');
  }

  // Every time Settings opens (gear or File -> Settings) start on Units
  function onOpen() {
    if (pop.classList.contains('hidden')) return;
    if (search) search.value = '';
    setSideTab('units');
    hideResetConfirm();
    syncBackdrop();
  }
  document.getElementById('btn-settings')?.addEventListener('click', () => setTimeout(onOpen, 0));
  document.querySelector('[data-file-action="settings"]')?.addEventListener('click', () => setTimeout(onOpen, 0));

  // Units: precision + live example
  const precSel = document.getElementById('unit-precision');
  precSel?.addEventListener('change', () => {
    prefs.precision = ['decimal', 'frac16', 'frac32', 'frac64'].includes(precSel.value) ? precSel.value : 'decimal';
    savePrefs();
    syncPrefsUi();
  });
  window.cc91SyncUnitsUi = function () {
    if (precSel) precSel.value = prefs.precision || 'decimal';
    const ex = document.getElementById('unit-example');
    if (ex) ex.textContent = fmtLenUnit(314.325);
    document.querySelectorAll('[data-tile-dmode]').forEach(t => t.classList.toggle('active', t.dataset.tileDmode === prefs.displayMode));
    document.querySelectorAll('[data-bg]').forEach(t => t.classList.toggle('active', Number(t.dataset.bg) === Number(prefs.bgBrightness)));
  };

  // Display tiles
  document.querySelectorAll('[data-tile-dmode]').forEach(t => t.addEventListener('click', (e) => {
    e.stopPropagation();
    document.querySelector(t.dataset.tileDmode === 'materials' ? '#mode-materials' : '#mode-colors')?.click();
    window.cc91SyncUnitsUi();
  }));
  document.querySelectorAll('[data-bg]').forEach(t => t.addEventListener('click', (e) => {
    e.stopPropagation();
    const sl = document.getElementById('bg-brightness');
    if (!sl) return;
    sl.value = t.dataset.bg;
    sl.dispatchEvent(new Event('input', { bubbles: true }));
    sl.dispatchEvent(new Event('change', { bubbles: true }));
    window.cc91SyncUnitsUi();
  }));
  document.getElementById('bg-brightness')?.addEventListener('input', () => window.cc91SyncUnitsUi());
  document.querySelectorAll('[data-dmode]').forEach(b => b.addEventListener('click', () => setTimeout(() => window.cc91SyncUnitsUi(), 0)));

  // Factory reset with inline confirmation
  const resetBtn = document.getElementById('sp-reset-defaults');
  const confirmEl = document.getElementById('sp-reset-confirm');
  function hideResetConfirm() {
    confirmEl?.classList.add('hidden');
    resetBtn?.classList.remove('hidden');
  }
  resetBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    resetBtn.classList.add('hidden');
    confirmEl?.classList.remove('hidden');
  });
  document.getElementById('sp-reset-no')?.addEventListener('click', (e) => { e.stopPropagation(); hideResetConfirm(); });
  document.getElementById('sp-reset-yes')?.addEventListener('click', async (e) => {
    e.stopPropagation();
    prefs = normalizeNavPrefs({ ...defaultPrefs });
    savePrefs();
    applyTheme('light', true);
    syncPrefsUi();
    document.getElementById('hk-reset')?.click();
    document.getElementById('btn-reset-toolbar')?.click();
    try {
      const r = await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reset: true }) });
      if (r.ok) {
        const data = await r.json();
        const inp = document.getElementById('projects-dir-input');
        if (inp && data.projects_dir) inp.value = data.projects_dir;
        const note = document.getElementById('projects-dir-note');
        if (note && data.is_default) note.textContent = 'Default location (Documents/ChipCAD). Save and Open use this folder.';
      }
    } catch (_) {}
    window.cc91SyncUnitsUi();
    window.applyUiScale?.(0.75);
    hideResetConfirm();
    showToast('Settings reset to factory defaults');
  });

  setSideTab('units');
  window.cc91SyncUnitsUi();
})();

// ===================== CC-112: Parts tree delete confirmation + Expand/Collapse All =====================
let cc112DelResolve = null;
let cc112DelPrevFocus = null;

function cc112SubpartCounts(key) {
  const desc = hierDescendants(key);
  return {
    nodes: desc.length,
    parts: desc.filter(k => !isAsmKey(k)).length,
    groups: desc.filter(k => isAsmKey(k)).length,
  };
}

function cc112CloseDeleteModal(result) {
  const bd = document.getElementById('cc112-del-backdrop');
  if (bd) bd.classList.add('hidden');
  const r = cc112DelResolve; cc112DelResolve = null;
  if (cc112DelPrevFocus && typeof cc112DelPrevFocus.focus === 'function') { try { cc112DelPrevFocus.focus({ preventScroll: true }); } catch (_) {} }
  cc112DelPrevFocus = null;
  if (r) r(!!result);
}

function cc112ConfirmDelete(key) {
  return new Promise((resolve) => {
    if (cc112DelResolve) cc112CloseDeleteModal(false);
    const bd = document.getElementById('cc112-del-backdrop');
    if (!bd || !hierExists(key)) { resolve(false); return; }
    const name = hierName(key) || 'Part';
    const c = cc112SubpartCounts(key);
    const nested = !!hier.parents[key];
    const kind = isAsmKey(key) ? (nested ? 'Subpart' : 'Part') : (nested ? 'Subpart' : 'Part');
    const title = document.getElementById('cc112-del-title');
    const msg = document.getElementById('cc112-del-msg');
    const list = document.getElementById('cc112-del-list');
    if (c.nodes > 0) {
      title.textContent = 'Delete "' + name + '" and its ' + c.nodes + ' subpart' + (c.nodes === 1 ? '' : 's') + '?';
      const bits = [];
      if (c.parts) bits.push(c.parts + ' part' + (c.parts === 1 ? '' : 's'));
      if (c.groups) bits.push(c.groups + ' subpart group' + (c.groups === 1 ? '' : 's'));
      msg.textContent = 'This ' + kind.toLowerCase() + ' and everything inside it (' + bits.join(', ') + ') will be removed.';
      const names = hierDescendants(key).map(k => hierName(k)).filter(Boolean);
      list.innerHTML = '';
      for (const n of names.slice(0, 6)) { const li = document.createElement('li'); li.textContent = n; list.appendChild(li); }
      if (names.length > 6) { const li = document.createElement('li'); li.className = 'cc112-more'; li.textContent = '… and ' + (names.length - 6) + ' more'; list.appendChild(li); }
      list.classList.remove('hidden');
    } else {
      title.textContent = 'Delete "' + name + '"?';
      msg.textContent = 'This ' + kind.toLowerCase() + ' will be removed from the drawing.';
      list.innerHTML = ''; list.classList.add('hidden');
    }
    cc112DelResolve = resolve;
    cc112DelPrevFocus = document.activeElement;
    bd.classList.remove('hidden');
    const cancel = document.getElementById('cc112-del-cancel');
    setTimeout(() => { try { cancel.focus({ preventScroll: true }); } catch (_) {} }, 0);
  });
}

document.addEventListener('keydown', (e) => {
  if (!cc112DelResolve) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); cc112CloseDeleteModal(false); }
  else if (e.key === 'Enter') { e.preventDefault(); e.stopImmediatePropagation(); cc112CloseDeleteModal(true); }
  else if (e.key === 'Tab') { e.stopImmediatePropagation(); }
  else if (!(e.ctrlKey || e.metaKey)) { e.stopImmediatePropagation(); if (e.key === ' ') e.preventDefault(); }
}, true);

function cc112InitDeleteModal() {
  const bd = document.getElementById('cc112-del-backdrop');
  if (!bd || bd.dataset.wired) return;
  bd.dataset.wired = '1';
  bd.addEventListener('mousedown', (e) => { if (e.target === bd) cc112CloseDeleteModal(false); });
  document.getElementById('cc112-del-cancel').onclick = () => cc112CloseDeleteModal(false);
  document.getElementById('cc112-del-x').onclick = () => cc112CloseDeleteModal(false);
  document.getElementById('cc112-del-confirm').onclick = () => cc112CloseDeleteModal(true);
}

// Delete a tree node. With descendants, the whole subtree (groups + parts) goes; one undo step.
async function cc112DeleteTreeNode(key) {
  if (!hierExists(key)) return;
  const name = hierName(key);
  const desc = hierDescendants(key);
  const partIds = new Set();
  if (!isAsmKey(key)) partIds.add(key.slice(2));
  for (const d of desc) if (!isAsmKey(d)) partIds.add(d.slice(2));
  const asmIds = new Set();
  if (isAsmKey(key)) asmIds.add(key.slice(2));
  for (const d of desc) if (isAsmKey(d)) asmIds.add(d.slice(2));
  const dropKeys = new Set([key, ...desc]);

  if (selectedPartId && partIds.has(selectedPartId)) { selectedPartId = null; }
  if (selectedFace && partIds.has(selectedFace.partId)) { selectedFace = null; selectedFaces = []; hideHuds(); }
  if (hierSelectedAsmKey && dropKeys.has(hierSelectedAsmKey)) hierSelectedAsmKey = null;
  for (const id of partIds) hierGroupSel.delete(id);
  placedDims = placedDims.filter(d => !partIds.has(d.partId));
  renderPlacedDims3D();

  if (!desc.length && !isAsmKey(key)) {
    await deletePartById(key.slice(2));
    showToast('Deleted "' + name + '" (Ctrl+Z to undo)');
    return;
  }
  if (!partIds.size) {
    // Empty group: just remove the group node(s)
    for (const id of asmIds) { const k = ak(id); delete hier.parents[k]; delete hier.collapsed[k]; delete hier.hidden[k]; }
    hier.assemblies = hier.assemblies.filter(a => !asmIds.has(a.id));
    hierSave(); renderPartsList(); rebuildScene();
    showToast('Deleted "' + name + '"');
    return;
  }
  try {
    const proj = await (await fetch('/api/project/save', { cache: 'no-store' })).json();
    if (!proj || !Array.isArray(proj.parts)) throw new Error('bad project');
    proj.parts = proj.parts.filter(p => !partIds.has(p.id));
    const meta = (proj.scene_meta && typeof proj.scene_meta === 'object') ? { ...proj.scene_meta } : {};
    const ph = hierSerialize();
    ph.assemblies = ph.assemblies.filter(a => !asmIds.has(a.id));
    for (const fld of ['parents', 'collapsed', 'hidden']) {
      const o = ph[fld] || {};
      for (const k of Object.keys(o)) if (dropKeys.has(k)) delete o[k];
      for (const [k, v] of Object.entries(o)) if (fld === 'parents' && dropKeys.has(v)) delete o[k];
      ph[fld] = o;
    }
    for (const a of ph.assemblies) a.parentId = ph.parents[ak(a.id)] || null;
    meta.partHierarchy = ph;
    if (Array.isArray(meta.placedDims)) meta.placedDims = meta.placedDims.filter(d => !partIds.has(d.partId));
    proj.scene_meta = meta;
    const res = await fetch('/api/project/load', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(proj) });
    if (!res.ok) throw new Error('load failed ' + res.status);
    hierLoadedFrom = null;
    try { localStorage.setItem(HIER_LS_KEY, JSON.stringify(ph)); } catch (_) {}
    const st = await res.json();
    applyState(st);
    rebuildScene();
    showToast('Deleted "' + name + '" and its subparts (Ctrl+Z to undo)');
  } catch (err) {
    console.warn('subtree delete via project load failed, falling back', err);
    for (const id of partIds) await fetch('/api/parts/' + id, { method: 'DELETE' });
    for (const id of asmIds) { const k = ak(id); delete hier.parents[k]; delete hier.collapsed[k]; delete hier.hidden[k]; }
    hier.assemblies = hier.assemblies.filter(a => !asmIds.has(a.id));
    hierSave();
    const st = await (await fetch('/api/state', { cache: 'no-store' })).json();
    applyState(st);
  }
}

async function cc112RequestDelete(key) {
  if (!key || !hierExists(key)) return false;
  const ok = await cc112ConfirmDelete(key);
  if (!ok) return false;
  await cc112DeleteTreeNode(key);
  return true;
}

function cc112ExpandCollapseAll(collapse) {
  hierPrune();
  const keys = [...hier.assemblies.map(a => ak(a.id)), ...(appState?.parts || []).map(p => pk(p.id))];
  let changed = 0;
  for (const k of keys) {
    if (!hierChildren(k).length) continue;
    if (collapse) { if (!hier.collapsed[k]) { hier.collapsed[k] = true; changed++; } }
    else if (hier.collapsed[k]) { delete hier.collapsed[k]; changed++; }
  }
  hierSave();
  renderPartsList();
  return changed;
}

function cc112InitHeaderButtons() {
  const hdr = document.querySelector('.sidebar .panel-header');
  if (!hdr || document.getElementById('btn-parts-expand-all')) return;
  const wrap = document.createElement('span');
  wrap.className = 'cc112-tree-toggle';
  const mk = (id, txt, tip, collapse) => {
    const b = document.createElement('button');
    b.id = id; b.type = 'button'; b.className = 'cc112-tree-btn';
    b.textContent = txt; b.title = tip; b.setAttribute('aria-label', tip);
    b.onclick = (e) => { e.stopPropagation(); cc112ExpandCollapseAll(collapse); };
    return b;
  };
  wrap.append(mk('btn-parts-expand-all', '+', 'Expand all parts', false), mk('btn-parts-collapse-all', '\u2212', 'Collapse all parts', true));
  const label = hdr.querySelector('span');
  if (label) label.after(wrap); else hdr.prepend(wrap);
  cc112InitDeleteModal();
}

// Delete / Backspace with a Part or Subpart selected in the Parts tree -> confirm, then delete.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Delete' && e.key !== 'Backspace') return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (cc112DelResolve) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  if (document.querySelector('.parts-list input, .parts-list [contenteditable="true"]')) return;
  let key = null;
  if (hierSelectedAsmKey && hierExists(hierSelectedAsmKey)) key = hierSelectedAsmKey;
  else if (selectedPartId && appState?.parts?.some(p => p.id === selectedPartId)) key = pk(selectedPartId);
  if (!key) return;
  if (typeof vcbBuffer !== 'undefined' && vcbBuffer && vcbBuffer.length) return;
  e.preventDefault(); e.stopImmediatePropagation();
  cc112RequestDelete(key);
}, true);

// ==== CC-130: View-aware auto-scaling mouse-wheel increments ====
// One normal wheel click moves ~1.2% of the visible viewport height, snapped to a clean
// unit ladder, so wheel steps feel right on a 2" bracket or a 30' building alike.
// Shift+wheel = 2 ladder rungs finer, Alt/Ctrl+wheel = 2 rungs coarser.
// The status-bar "Step" pill shows the live step and can pin a manual step (localStorage).
const CC130_LADDER = {
  in: [
    [1 / 32, '1/32"'], [1 / 16, '1/16"'], [1 / 8, '1/8"'], [1 / 4, '1/4"'], [1 / 2, '1/2"'],
    [1, '1"'], [2, '2"'], [3, '3"'], [6, '6"'], [12, "1'"], [24, "2'"], [48, "4'"], [60, "5'"], [120, "10'"],
  ],
  mm: [
    [0.1, '0.1mm'], [0.25, '0.25mm'], [0.5, '0.5mm'], [1, '1mm'], [2, '2mm'], [5, '5mm'], [10, '10mm'],
    [25, '25mm'], [50, '50mm'], [100, '100mm'], [250, '250mm'], [500, '500mm'], [1000, '1m'], [2500, '2.5m'], [5000, '5m'],
  ],
};
const CC130_TARGET_FRACTION = 0.0125;
const CC130_STEP_KEY = 'chipcad.wheelStep';
let cc130ManualMm = null; // pinned manual step (mm) or null = Auto
try {
  const raw = JSON.parse(localStorage.getItem(CC130_STEP_KEY) || 'null');
  if (raw && raw.mode === 'manual' && Number.isFinite(raw.mm) && raw.mm > 0) cc130ManualMm = raw.mm;
} catch (_) {}

function cc130Ladder(units) {
  const u = units || prefs.units;
  const src = u === 'in' ? CC130_LADDER.in : CC130_LADDER.mm;
  const k = u === 'in' ? MM_PER_IN : 1;
  return src.map(([v, label]) => ({ mm: v * k, label }));
}

function cc130VisibleHeightMm() {
  try {
    const cam = camera;
    if (cam.isOrthographicCamera) return Math.abs(cam.top - cam.bottom) / (cam.zoom || 1);
    const dist = cam.position.distanceTo(controls.target);
    return 2 * dist * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2);
  } catch (_) { return 0; }
}

function cc130NearestIdx(ladder, mm) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < ladder.length; i++) {
    const d = Math.abs(Math.log(ladder[i].mm / mm));
    if (d < bd - 1e-9) { bd = d; best = i; }
  }
  return best;
}
function cc130FloorIdx(ladder, mm) {
  let idx = 0;
  for (let i = 0; i < ladder.length; i++) if (ladder[i].mm <= mm * (1 + 1e-6)) idx = i;
  return idx;
}

// Base (unmodified) ladder index for the current view / manual pin.
function cc130PixelsPerMmAt(worldPt) {
  try {
    const origin = worldPt && worldPt.clone ? worldPt.clone() : (controls?.target ? controls.target.clone() : new THREE.Vector3());
    const p0 = projectToScreen(origin);
    if (!p0) return 0;
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize();
    const p1 = projectToScreen(origin.clone().add(right));
    if (!p1) return 0;
    return Math.hypot(p1.x - p0.x, p1.y - p0.y);
  } catch (_) { return 0; }
}

function ppWheelWorldPoint() {
  if (ppDrag && ppDrag.origin) return ppDrag.origin;
  if (selectedFace?.hitPoint) return new THREE.Vector3(selectedFace.hitPoint[0], selectedFace.hitPoint[1], selectedFace.hitPoint[2]);
  if (selectedFace?.face?.centroid) return new THREE.Vector3(...selectedFace.face.centroid);
  return controls?.target || new THREE.Vector3();
}

function cc130BaseIndex(ladder) {
  if (cc130ManualMm) return cc130NearestIdx(ladder, cc130ManualMm);
  const ppm = cc130PixelsPerMmAt(ppWheelWorldPoint());
  if (ppm > 1e-9) {
    const picked = pickNiceStepMm(ppm, prefs.units);
    return cc130NearestIdx(ladder, picked.mm);
  }
  const h = cc130VisibleHeightMm();
  const target = (h > 0 ? h : 500) * CC130_TARGET_FRACTION;
  return cc130NearestIdx(ladder, target);
}

/**
 * computeAutoWheelStep(opts) -> { mm, label, index, autoLabel, mode, visibleHeightMm }
 * opts.e: wheel event (Shift = finer, Alt/Ctrl = coarser)
 * opts.maxMm: safety cap (e.g. 15% of max safe shell thickness) - snapped down the ladder
 * opts.units: override units
 */
function computeAutoWheelStep(opts = {}) {
  const units = opts.units || prefs.units;
  const ladder = cc130Ladder(units);
  if (cc130ManualMm) {
    let i = cc130NearestIdx(ladder, cc130ManualMm);
    if (opts.e && opts.e.shiftKey) i = Math.max(0, i - 1);
    i = Math.max(0, Math.min(ladder.length - 1, i));
    return { mm: ladder[i].mm, label: ladder[i].label, index: i, mode: 'manual', visibleHeightMm: cc130VisibleHeightMm() };
  }
  const ppm = cc130PixelsPerMmAt(opts.worldPt || ppWheelWorldPoint());
  const picked = pickNiceStepMm(ppm > 1e-9 ? ppm : 0, units, {
    shift: !!(opts.e && opts.e.shiftKey),
    maxMm: opts.maxMm,
  });
  return {
    mm: picked.mm, label: picked.label, index: picked.index,
    mode: 'auto',
    visibleHeightMm: cc130VisibleHeightMm(),
  };
}

// Shell wall thickness: never let one wheel click exceed ~15% of the safe wall.
function cc130ShellStep(e, part) {
  let maxMm = Infinity;
  try {
    if (part && typeof maxSafeShellThicknessMm === 'function') maxMm = maxSafeShellThicknessMm(part) * 0.15;
  } catch (_) {}
  const st = computeAutoWheelStep({ e, maxMm, ctrlCoarse: true });
  // keep the legacy fine floor for thin shells
  return st;
}

// Fillet / Chamfer / Offset / Hole: keep one click reasonable vs the selected part size.
function cc130DetailStep(e) {
  let maxMm = Infinity;
  try {
    const pid = selectedPartId || (typeof fcState !== 'undefined' && fcState?.partId) || null;
    const p = pid && appState?.parts?.find(x => x.id === pid);
    if (p?.bbox_min && p?.bbox_max) {
      const dims = [0, 1, 2].map(k => Math.abs(p.bbox_max[k] - p.bbox_min[k])).filter(d => d > 1e-6);
      if (dims.length) maxMm = Math.min(...dims) * 0.5;
    }
  } catch (_) {}
  return computeAutoWheelStep({ e, maxMm, ctrlCoarse: true });
}

function cc130StepLabel() {
  const st = computeAutoWheelStep({});
  return (st.mode === 'manual' ? 'Manual (' : 'Auto (') + st.label + ')';
}

// ---- Status-bar pill + popover ----
let cc130Pill = null, cc130Pop = null, cc130PillLast = '';
function cc130RefreshPill(force) {
  if (!cc130Pill) return;
  const txt = 'Step: ' + cc130StepLabel();
  if (!force && txt === cc130PillLast) return;
  cc130PillLast = txt;
  cc130Pill.textContent = txt;
  const n = computeAutoWheelStep({}), f = computeAutoWheelStep({ e: { shiftKey: true } }), c = computeAutoWheelStep({ e: { altKey: true } });
  cc130Pill.title = 'Mouse-wheel step ' + (n.mode === 'manual' ? '(manual)' : 'auto-scaled to your zoom') +
    ': ' + n.label + ' · Shift ' + f.label + ' · Alt ' + c.label + ' — click to change';
  if (cc130Pop && !cc130Pop.classList.contains('hidden')) cc130RenderPop();
}

function cc130SetStep(manualMm) {
  cc130ManualMm = manualMm && manualMm > 0 ? manualMm : null;
  try {
    localStorage.setItem(CC130_STEP_KEY, JSON.stringify(cc130ManualMm ? { mode: 'manual', mm: cc130ManualMm } : { mode: 'auto' }));
  } catch (_) {}
  cc130RefreshPill(true);
  if (cc130Pop) cc130RenderPop();
}

function cc130RenderPop() {
  if (!cc130Pop) return;
  const ladder = cc130Ladder();
  const autoIdx = (() => { const save = cc130ManualMm; cc130ManualMm = null; const i = cc130BaseIndex(ladder); cc130ManualMm = save; return i; })();
  const manIdx = cc130ManualMm ? cc130NearestIdx(ladder, cc130ManualMm) : -1;
  let html = '<div class="cc130-pop-title">Mouse-wheel step</div>';
  html += '<button type="button" class="cc130-opt' + (!cc130ManualMm ? ' on' : '') + '" data-auto="1">Auto (by zoom)<span>' + ladder[autoIdx].label + '</span></button>';
  html += '<div class="cc130-pop-sub">Manual step</div><div class="cc130-grid">';
  ladder.forEach((s, i) => {
    html += '<button type="button" class="cc130-chip' + (i === manIdx ? ' on' : '') + '" data-mm="' + s.mm + '">' + s.label + '</button>';
  });
  html += '</div><div class="cc130-pop-foot">Shift+wheel finer · Alt+wheel coarser</div>';
  cc130Pop.innerHTML = html;
}

function cc130TogglePop(open) {
  if (!cc130Pop) return;
  const show = open ?? cc130Pop.classList.contains('hidden');
  if (show) {
    cc130RenderPop();
    cc130Pop.classList.remove('hidden');
    const r = cc130Pill.getBoundingClientRect();
    const pr = cc130Pop.getBoundingClientRect();
    cc130Pop.style.left = Math.max(6, Math.min(window.innerWidth - pr.width - 6, r.right - pr.width)) + 'px';
    cc130Pop.style.top = Math.max(6, r.top - pr.height - 6) + 'px';
  } else cc130Pop.classList.add('hidden');
}

function cc130InitStepPill() {
  const bar = document.querySelector('.statusbar');
  if (!bar || document.getElementById('cc130-step-pill')) return;
  cc130Pill = document.createElement('button');
  cc130Pill.type = 'button';
  cc130Pill.id = 'cc130-step-pill';
  cc130Pill.className = 'cc130-step-pill';
  const face = document.getElementById('status-face');
  if (face) bar.insertBefore(cc130Pill, face); else bar.appendChild(cc130Pill);
  cc130Pop = document.createElement('div');
  cc130Pop.id = 'cc130-step-pop';
  cc130Pop.className = 'cc130-step-pop hidden';
  document.body.appendChild(cc130Pop);
  for (const ev of ['pointerdown', 'mousedown', 'wheel', 'dblclick']) {
    cc130Pop.addEventListener(ev, (e) => e.stopPropagation());
    cc130Pill.addEventListener(ev, (e) => e.stopPropagation());
  }
  cc130Pill.addEventListener('click', (e) => { e.stopPropagation(); cc130TogglePop(); });
  cc130Pop.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.auto) cc130SetStep(null);
    else if (b.dataset.mm) cc130SetStep(parseFloat(b.dataset.mm));
    cc130TogglePop(false);
  });
  document.addEventListener('pointerdown', (e) => {
    if (!cc130Pop || cc130Pop.classList.contains('hidden')) return;
    if (cc130Pop.contains(e.target) || cc130Pill.contains(e.target)) return;
    cc130TogglePop(false);
  }, true);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && cc130Pop && !cc130Pop.classList.contains('hidden')) cc130TogglePop(false); });
  try { controls.addEventListener('change', () => cc130RefreshPill()); } catch (_) {}
  window.addEventListener('wheel', () => { requestAnimationFrame(() => cc130RefreshPill()); }, { passive: true, capture: true });
  window.addEventListener('resize', () => { cc130RefreshPill(); cc130TogglePop(false); });
  setInterval(() => cc130RefreshPill(), 250); // catches animated Fit / view-cube moves & unit changes
  cc130RefreshPill(true);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', cc130InitStepPill);
else setTimeout(cc130InitStepPill, 0);

// CC-130: expose the shared smart wheel-step engine
Object.assign(window.ChipCAD, {
  computeAutoWheelStep,
  getWheelStepMode: () => (cc130ManualMm ? 'manual' : 'auto'),
  setWheelStepManual: (mm) => cc130SetStep(mm),
  getWheelStepLadder: () => cc130Ladder(),
  getVisibleHeightMm: () => cc130VisibleHeightMm(),
});

// CC-155: clean up the viewport HUD during Watch It Build playback and Exploded View.
// - Watch It Build active: hide the bottom contextual action bar (PART / FACE / EDGE), hide the
//   top feature-inspect pill, and trim the keyboard/scroll hint line off the player bar.
// - Exploded View on (View -> Exploded View) or Isolate Explode > 0%: hide the bottom contextual
//   action bar, even when a part is clicked while exploded.
// Implemented purely as body-class + CSS overrides, so each bar's own show/hide state is untouched
// and everything comes back exactly as it was when the mode ends.
(function cc155HudCleanup() {
  const CSS_ID = 'cc155-hud-css';
  function injectCss() {
    if (document.getElementById(CSS_ID)) return;
    const css = document.createElement('style');
    css.id = CSS_ID;
    css.textContent = [
      'body.cc155-watch-on #cad-context-bar, body.cc155-exploded-on #cad-context-bar { display: none !important; }',
      'body.cc155-watch-on #cv-feat-pill { display: none !important; }',
      'body.cc155-watch-on #cc143-walkthrough-bar .cc143-hint { display: none !important; }',
      'body.cc155-watch-on #cc143-walkthrough-bar { gap: 5px; padding: 7px 12px; }',
    ].join('\n');
    document.head.appendChild(css);
  }

  function watchActive() {
    if (document.body.classList.contains('cc143-walkthrough-on')) return true;
    try { return !!window.ChipCADWalkthrough?.isActive?.(); } catch (_) { return false; }
  }

  function explodedActive() {
    const X = window.ChipCADExplode;
    if (!X) return false;
    try { if (X.getState && X.getState().enabled) return true; } catch (_) {}
    try {
      const iso = X.isolate;
      const isoActive = iso && iso.isActive ? iso.isActive() : (X.isIsolateActive ? X.isIsolateActive() : false);
      if (isoActive) {
        const f = X.getIsolateFactor ? Number(X.getIsolateFactor()) || 0 : 0;
        const playing = iso && iso.isPlaying ? !!iso.isPlaying() : false;
        if (f > 0.001 || playing) return true;
      }
    } catch (_) {}
    return false;
  }

  function sync() {
    injectCss();
    const b = document.body;
    const w = watchActive();
    const x = explodedActive();
    if (b.classList.contains('cc155-watch-on') !== w) b.classList.toggle('cc155-watch-on', w);
    if (b.classList.contains('cc155-exploded-on') !== x) b.classList.toggle('cc155-exploded-on', x);
  }

  function boot() {
    injectCss();
    sync();
    // Catch mode changes right after any user input (clicks, keys, slider drags).
    for (const ev of ['click', 'pointerup', 'keyup', 'input', 'change']) {
      document.addEventListener(ev, () => { sync(); requestAnimationFrame(sync); }, true);
    }
    // Catch programmatic / animated changes (play loops, scene restore, API calls).
    setInterval(sync, 150);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.ChipCADHudCleanup = { sync, watchActive, explodedActive };
})();

// CC-163: viewport HUD placement rule.
// - The bottom of the 3D viewport stays clear.
// - Floating tool pop-ups (Cabinet Joinery panel, contextual PART / FACE / EDGE tools stack,
//   PolyPipe sketch-line bar, tool HUDs, toasts) dock in the upper-left corner of the 3D viewport.
// - When a top horizontal mode pill (Isolate, Explode, Joinery, feature inspect, Watch It Build...)
//   is visible, the upper-left stack starts below that top row so they never collide.
// - Several upper-left pop-ups open at once are stacked vertically so they never overlap.
(function cc163UpperLeftHud() {
  const EDGE = 12, GAP = 8;
  const vpWrap = () => document.getElementById('viewport-wrap');
  function shown(el) {
    if (!el || !el.isConnected || el.classList.contains('hidden')) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  function topRowBottom(vr) {
    let bottom = 0;
    const bar = document.getElementById('cv-mode-bar');
    if (bar) {
      for (const c of bar.children) {
        if (!shown(c)) continue;
        bottom = Math.max(bottom, c.getBoundingClientRect().bottom - vr.top);
      }
    }
    const wb = document.getElementById('cc143-walkthrough-bar');
    if (shown(wb)) bottom = Math.max(bottom, wb.getBoundingClientRect().bottom - vr.top);
    return bottom;
  }
  function setPos(el, leftVp, topVp, vr) {
    const fixed = getComputedStyle(el).position === 'fixed';
    let base = { left: 0, top: 0 };
    if (!fixed) {
      const op = el.offsetParent;
      if (op && op !== document.body) {
        const or = op.getBoundingClientRect();
        base = { left: or.left + op.clientLeft, top: or.top + op.clientTop };
      }
    }
    const left = Math.round(vr.left + leftVp - base.left) + 'px';
    const top = Math.round(vr.top + topVp - base.top) + 'px';
    if (el.style.left !== left) el.style.left = left;
    if (el.style.top !== top) el.style.top = top;
    if (el.style.right !== 'auto') el.style.right = 'auto';
    if (el.style.bottom !== 'auto') el.style.bottom = 'auto';
    if (el.style.transform !== 'none') el.style.transform = 'none';
  }
  let running = false;
  function layout() {
    if (running) return;
    const vp = vpWrap();
    if (!vp) return;
    running = true;
    try {
      const vr = vp.getBoundingClientRect();
      const tb = topRowBottom(vr);
      let y = tb > 0 ? Math.max(EDGE, tb + GAP) : EDGE;
      const items = [];
      const cj = document.getElementById('cj-panel');
      if (shown(cj)) items.push(cj);
      document.querySelectorAll('.float-hud').forEach((h) => { if (shown(h)) items.push(h); });
      const cb = document.getElementById('cad-context-bar');
      if (shown(cb)) items.push(cb);
      const sb = document.getElementById('pp-sketch-bar');
      if (shown(sb)) items.push(sb);
      document.querySelectorAll('.toast').forEach((t) => { if (shown(t) && vp.contains(t)) items.push(t); });
      for (const el of items) {
        const woff = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--cc-wheel-offset')) || 0; // CC-170
        setPos(el, EDGE + woff, y, vr);
        y += el.getBoundingClientRect().height + GAP;
      }
    } finally {
      running = false;
    }
  }
  let queued = false;
  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; layout(); });
  }
  function boot() {
    layout();
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    window.addEventListener('resize', schedule);
    if (window.ResizeObserver) new ResizeObserver(schedule).observe(vpWrap() || document.body);
    for (const ev of ['click', 'pointerup', 'keyup', 'input', 'change']) document.addEventListener(ev, schedule, true);
    setInterval(layout, 250);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
  window.ChipCADUpperLeftHud = { layout };
})();

// CC-170: docked History Wheel. Persistent "History Wheel" checkbox in the PART STEPS header pops out a slim
// jog-wheel strip docked on the right edge of the sidebar; the PART STEPS list becomes a ~5-step window with a
// stationary orange rollback bar at its vertical center. Drives history.js through its existing controls/API.
(function cc170HistoryWheel() {
  'use strict';
  const H = () => window.ChipCADHistory;
  const C = () => window.ChipCAD;
  let on = false, wheel = null, jogPos = 0, queued = false;
  let autoDir = 0, autoSpeed = 0, autoTimer = null;
  const SPEEDS = [1, 2, 4];
  const selPart = () => { try { const st = C().getState(); return st.parts.find(p => p.id === C().getSelectedPartId()) || null; } catch (_) { return null; } };

  function stripHtml(kind) {
    return (kind === 'hist' ? '<button type="button" class="cc170-final" data-a="final" title="Show Final: keep showing the finished part in 3D while rolled back">Final</button>'
                            : '<div class="cc170-read" data-r></div>')
      + '<div class="cc170-jog" title="Hover here and roll the mouse wheel, or drag up/down, to scrub"><div class="cc170-ticks"></div></div>'
      + '<button type="button" data-a="up" title="Auto-roll backward (click again = faster: 1x, 2x, 4x)">&#9650;</button>'
      + '<button type="button" data-a="pause" title="Pause auto-roll">&#9208;</button>'
      + '<button type="button" data-a="down" title="Auto-roll forward (click again = faster: 1x, 2x, 4x)">&#9660;</button>'
      + (kind === 'hist' ? '<div class="cc170-read" data-r></div>' : '');
  }
  // Shared jog-wheel input: mouse wheel + vertical drag. cb(dir): +1 forward (wheel down), -1 backward (wheel up).
  // Wheel scrubbing is limited to the docked wheel itself so Part Steps / the viewport keep their normal scroll and zoom.
  function wireJog(root, cb) {
    const jog = root.querySelector('.cc170-jog');
    let acc = 0, lastT = 0;
    root.addEventListener('wheel', (e) => {
      e.preventDefault(); e.stopPropagation();
      const now = performance.now();
      if (now - lastT > 400 || (acc && Math.sign(acc) !== Math.sign(e.deltaY))) acc = 0;
      lastT = now;
      acc += e.deltaY * (e.deltaMode === 1 ? 33 : 1);
      if (Math.abs(acc) < 30) return;
      const dir = acc > 0 ? 1 : -1; acc = 0;
      cb(dir);
    }, { passive: false });
    let dragY = null, moved = 0;
    jog.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; dragY = e.clientY; moved = 0; try { jog.setPointerCapture(e.pointerId); } catch (_) {} e.preventDefault(); });
    jog.addEventListener('pointermove', (e) => {
      if (dragY == null) return;
      moved += e.clientY - dragY; dragY = e.clientY;
      while (Math.abs(moved) >= 14) { const dir = moved < 0 ? 1 : -1; moved -= dir * 14; cb(dir); }
    });
    const end = () => { dragY = null; };
    jog.addEventListener('pointerup', end); jog.addEventListener('pointercancel', end);
    root.__spin = (dir) => { jogPos += dir * 9; jog.style.setProperty('--cc-jog', jogPos + 'px'); };
  }
  window.ChipCADJogWheel = { stripHtml, wireJog };

  function ensureWheel() {
    if (wheel) return wheel;
    wheel = document.createElement('div');
    wheel.id = 'cc170-hist-wheel';
    wheel.className = 'cc170-wheel';
    wheel.setAttribute('aria-label', 'History Wheel');
    wheel.innerHTML = stripHtml('hist');
    wheel.hidden = true;
    document.body.appendChild(wheel);
    wireJog(wheel, (dir) => { stopAuto(); step(dir); });
    wheel.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      e.stopPropagation();
      const a = b.dataset.a;
      if (a === 'final') { const fb = document.getElementById('hist-show-final'); if (fb) fb.click(); schedule(); }
      else if (a === 'pause') stopAuto();
      else if (a === 'up') auto(-1);
      else if (a === 'down') auto(1);
    });
    return wheel;
  }

  function curInfo() {
    const p = selPart();
    if (!p || !p.history_enabled) return null;
    const total = 1 + (p.steps?.length || 0);
    const rb = H()?.getRollback?.();
    const cur = (rb && rb.partId === p.id) ? rb.index : total;
    return { p, total, cur };
  }
  function step(dir) {
    const i = curInfo(); if (!i) return false;
    const n = Math.max(1, Math.min(i.total, i.cur + dir));
    if (n === i.cur) return false;
    try { H().setIndex(n); } catch (_) {}
    if (wheel && wheel.__spin) wheel.__spin(dir);
    return true;
  }
  function stopAuto() { autoDir = 0; autoSpeed = 0; clearTimeout(autoTimer); autoTimer = null; paintAuto(); }
  function auto(dir) {
    if (autoDir === dir) autoSpeed = Math.min(autoSpeed + 1, SPEEDS.length - 1);
    else { autoDir = dir; autoSpeed = 0; }
    clearTimeout(autoTimer);
    const tick = () => {
      if (!on || !autoDir) return;
      if (!step(autoDir)) { stopAuto(); return; }
      autoTimer = setTimeout(tick, 1100 / SPEEDS[autoSpeed]);
    };
    autoTimer = setTimeout(tick, 350);
    paintAuto();
  }
  function paintAuto() {
    if (!wheel) return;
    const u = wheel.querySelector('[data-a="up"]'), d = wheel.querySelector('[data-a="down"]');
    u.classList.toggle('playing', autoDir === -1);
    d.classList.toggle('playing', autoDir === 1);
    u.textContent = autoDir === -1 && autoSpeed ? '\u25b2' + SPEEDS[autoSpeed] + '\u00d7' : '\u25b2';
    d.textContent = autoDir === 1 && autoSpeed ? '\u25bc' + SPEEDS[autoSpeed] + '\u00d7' : '\u25bc';
  }

  function setOffset() {
    const any = on || document.body.classList.contains('cc170-bw-on');
    const v = any ? '36px' : '0px';
    if (document.documentElement.style.getPropertyValue('--cc-wheel-offset') !== v) {
      document.documentElement.style.setProperty('--cc-wheel-offset', v);
      try { window.ChipCADUpperLeftHud?.layout?.(); } catch (_) {}
    }
  }

  function setOn(v) {
    on = !!v;
    stopAuto();
    ensureWheel();
    if (on) {
      const p = selPart();
      if (p && p.history_enabled && !H()?.isRollbackMode?.()) { const t = document.getElementById('hist-rb-toggle'); if (t) t.click(); }
    } else {
      try { if (H()?.isShowFinal?.()) document.getElementById('hist-show-final')?.click(); } catch (_) {}
      try { H()?.exitRollback?.(); } catch (_) {}
    }
    sync();
  }

  function centerList(sec) {
    const list = sec.querySelector('#hist-list');
    if (!list) return;
    let track = list.querySelector(':scope > .cc170-track');
    if (!track) {
      track = document.createElement('div'); track.className = 'cc170-track';
      while (list.firstChild) track.appendChild(list.firstChild);
      list.appendChild(track);
    }
    const i = curInfo();
    const rows = [...track.querySelectorAll('.hist-row')];
    if (!rows.length) return;
    const curN = i ? i.cur : rows.length;
    const row = rows.find(r => parseInt(r.dataset.histN, 10) === curN) || rows[rows.length - 1];
    const y = row.offsetTop + row.offsetHeight + 1;
    const tf = 'translateY(' + Math.round(list.clientHeight / 2 - y) + 'px)';
    if (track.style.transform !== tf) track.style.transform = tf;
  }

  function sync() {
    const sec = document.getElementById('hist-section');
    if (sec) {
      const title = sec.querySelector('.insp-title');
      if (title && !title.querySelector('.cc170-hw')) {
        const lab = document.createElement('label');
        lab.className = 'cc170-check cc170-hw';
        lab.title = "History Wheel: dock a slim jog wheel beside the sidebar. Hover the wheel and roll the mouse wheel to roll back and forward through this part's history";
        lab.innerHTML = '<input type="checkbox" id="cc170-hw-check"><span>History Wheel</span>';
        lab.querySelector('input').addEventListener('change', (e) => setOn(e.target.checked));
        title.appendChild(lab);
      }
      const cb = title && title.querySelector('#cc170-hw-check');
      if (cb && cb.checked !== on) cb.checked = on;
      if (cb) cb.parentElement.classList.toggle('on', on);
      const hasList = !!sec.querySelector('#hist-list');
      sec.classList.toggle('cc170-hw-on', on && hasList);
      if (on && hasList) {
        const p = selPart();
        if (p && p.history_enabled && !H()?.isRollbackMode?.()) {
          const t = document.getElementById('hist-rb-toggle');
          if (t && !sync.entering) { sync.entering = true; t.click(); setTimeout(() => { sync.entering = false; }, 50); }
        }
        centerList(sec);
      }
    }
    const w = ensureWheel();
    const show = on && !!sec && !!sec.querySelector('#hist-list');
    if (w.hidden === show) w.hidden = !show;
    if (show) {
      const sb = document.querySelector('.sidebar');
      const sr = sb.getBoundingClientRect();
      const lr = (sec.querySelector('#hist-list') || sec).getBoundingClientRect();
      w.style.left = Math.round(sr.right) + 'px';
      const h = w.offsetHeight || 250;
      let top = lr.top + lr.height / 2 - h / 2;
      top = Math.max(sr.top + 4, Math.min(top, window.innerHeight - h - 4));
      w.style.top = Math.round(top) + 'px';
      const i = curInfo();
      const rt = i ? i.cur + '/' + i.total : '';
      const rd = w.querySelector('[data-r]'); if (rd.textContent !== rt) rd.textContent = rt;
      const fb = w.querySelector('[data-a="final"]');
      const sf = !!H()?.isShowFinal?.();
      fb.classList.toggle('on', sf);
    }
    setOffset();
  }
  function schedule() { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; sync(); }); }

  function boot() {
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    setInterval(sync, 400);
    schedule();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
  window.ChipCADHistoryWheel = { setOn, isOn: () => on, step };
})();

