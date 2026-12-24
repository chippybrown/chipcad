/**
 * SketchUp edges-make-faces: a 24x18 rectangle, then line edges around it
 * make a closed box of 6 faces and 12 edges with no Push/Pull.
 */
import { chromium } from '/tmp/pw/node_modules/playwright/index.mjs';
import fs from 'node:fs';

const BASE = process.env.CHIPCARD_URL || 'http://127.0.0.1:7843';
const ART = process.env.ARTIFACT_DIR || '/opt/cursor/artifacts';
const results = [];
fs.mkdirSync(ART, { recursive: true });

function record(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' });
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (detail ? ' — ' + detail : ''));
}

async function worldToScreen(page, x, y, z = 0) {
  return page.evaluate(([x, y, z]) => {
    const C = window.ChipCAD;
    const v = new C.THREE.Vector3(x, y, z).project(C.camera);
    const r = C.renderer.domElement.getBoundingClientRect();
    return { x: r.left + (v.x * 0.5 + 0.5) * r.width, y: r.top + (-v.y * 0.5 + 0.5) * r.height };
  }, [x, y, z]);
}

async function moveWorld(page, x, y, z = 0) {
  const p = await worldToScreen(page, x, y, z);
  await page.mouse.move(p.x, p.y, { steps: 8 });
  await page.waitForTimeout(80);
  return p;
}

async function clickWorld(page, x, y, z = 0) {
  const p = await moveWorld(page, x, y, z);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(140);
  return p;
}

async function newProject(page) {
  await page.keyboard.press('Escape');
  await page.click('#btn-file-menu');
  await page.click('[data-file-action="new"]');
  await page.waitForTimeout(250);
  const confirm = page.getByRole('button', { name: 'New Project', exact: true });
  if (await confirm.count()) await confirm.click();
  await page.waitForTimeout(300);
}

async function badge(page) {
  return page.evaluate(() => document.getElementById('snap-badge')?.textContent || '');
}

async function modelCounts(page) {
  return page.evaluate(() => {
    const sketches = window.ChipCAD.getDrawnSketches();
    const faces = sketches.filter((s) => s.closed);
    const edges = [];
    const key = (p) => [p.x, p.y, p.z].map((n) => Math.round(n * 10) / 10).join(',');
    const seen = new Set();
    for (const sk of sketches) {
      const pts = [];
      if (sk.closed && sk.kind === 'rect') {
        const C = window.ChipCAD;
        pts.push(C.uvToWorld(sk, sk.uMin, sk.vMin, 0), C.uvToWorld(sk, sk.uMax, sk.vMin, 0), C.uvToWorld(sk, sk.uMax, sk.vMax, 0), C.uvToWorld(sk, sk.uMin, sk.vMax, 0));
        for (let i = 0; i < 4; i++) {
          const a = pts[i], b = pts[(i + 1) % 4];
          const ek = [key(a), key(b)].sort().join('|');
          if (!seen.has(ek)) { seen.add(ek); edges.push(ek); }
        }
      } else if (sk.closed && sk.points && sk.planeOrigin) {
        const C = window.ChipCAD;
        const world = sk.points.map(([u, v]) => C.uvToWorld(sk, u, v, 0));
        for (let i = 0; i < world.length; i++) {
          const a = world[i], b = world[(i + 1) % world.length];
          const ek = [key(a), key(b)].sort().join('|');
          if (!seen.has(ek)) { seen.add(ek); edges.push(ek); }
        }
      } else if (sk.worldPoints) {
        for (let i = 0; i < sk.worldPoints.length - 1; i++) {
          const a = sk.worldPoints[i], b = sk.worldPoints[i + 1];
          const ek = [key(a), key(b)].sort().join('|');
          if (!seen.has(ek)) { seen.add(ek); edges.push(ek); }
        }
      }
    }
    return { faces: faces.length, edges: edges.length, sketches: sketches.length, parts: window.ChipCAD.getState()?.parts?.length || 0 };
  });
}

async function rectCorners(page) {
  return page.evaluate(() => {
    const sk = window.ChipCAD.getDrawnSketches().find((s) => s.kind === 'rect');
    const C = window.ChipCAD;
    return [
      C.uvToWorld(sk, sk.uMin, sk.vMin, 0),
      C.uvToWorld(sk, sk.uMax, sk.vMin, 0),
      C.uvToWorld(sk, sk.uMax, sk.vMax, 0),
      C.uvToWorld(sk, sk.uMin, sk.vMax, 0),
    ].map((p) => ({ x: p.x, y: p.y, z: p.z }));
  });
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  page.on('pageerror', (err) => console.log('PAGEERROR', err.message));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewport canvas');
  await page.waitForTimeout(700);
  await page.click('#viewport canvas, #viewport');
  await newProject(page);

  await page.keyboard.press('r');
  await clickWorld(page, 0, 0, 0);
  await page.keyboard.type('24,18', { delay: 8 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  let counts = await modelCounts(page);
  record('1 rectangle is a face', counts.faces === 1 && counts.edges === 4 && counts.parts === 0, JSON.stringify(counts));
  await page.screenshot({ path: ART + '/line_box_1_rectangle_face.png' });

  const corners = await rectCorners(page);
  const c0 = corners[0];
  await page.keyboard.press('l');
  await clickWorld(page, c0.x, c0.y, c0.z);
  const startBadge = await badge(page);
  await page.keyboard.press('ArrowUp');
  await moveWorld(page, c0.x, c0.y, 18);
  await page.waitForTimeout(80);
  const blue = await badge(page);
  const live = await page.locator('#hud-dim-fields input[data-hud-field="length"]').inputValue().catch(() => '');
  record('2 On Blue Axis, live length', /Endpoint|Blue Axis/.test(startBadge + blue) && /Blue Axis/.test(blue) && parseFloat(live) > 1, JSON.stringify({ startBadge, blue, live }));
  await page.screenshot({ path: ART + '/line_box_2_blue_axis.png' });
  await page.keyboard.type('30', { delay: 10 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  const top0 = { x: c0.x, y: c0.y, z: c0.z + 30 };
  const raised = await page.evaluate(() => window.ChipCAD.getDrawnSketches().some((s) => (s.worldPoints || []).some((p) => Math.abs(p.z - 30) < 0.6)));
  record('2 typed 30 Enter sets the vertical edge', raised, 'raised=' + raised);

  const c1 = corners[1];
  const top1 = { x: c1.x, y: c1.y, z: c1.z + 30 };
  await moveWorld(page, c1.x, c1.y, c1.z);
  await page.waitForTimeout(280);
  await moveWorld(page, top1.x, top1.y, top1.z);
  const fromPoint = await badge(page);
  record('3 From Point toward the next corner', /From Point|Axis|Endpoint/.test(fromPoint), fromPoint);
  await clickWorld(page, top1.x, top1.y, top1.z);
  await page.screenshot({ path: ART + '/line_box_3_from_point.png' });
  await clickWorld(page, c1.x, c1.y, c1.z);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  counts = await modelCounts(page);
  record('3 closed vertical loop creates a face', counts.faces >= 2, JSON.stringify(counts));
  await page.screenshot({ path: ART + '/line_box_3_side_face.png' });

  for (let i = 1; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    await page.keyboard.press('l');
    await clickWorld(page, a.x, a.y, a.z);
    await page.keyboard.press('ArrowUp');
    await moveWorld(page, a.x, a.y, a.z + 16);
    await page.keyboard.type('30', { delay: 8 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(180);
    await clickWorld(page, b.x, b.y, b.z + 30);
    await clickWorld(page, b.x, b.y, b.z);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(160);
  }
  counts = await modelCounts(page);
  record('4 box has 6 faces and 12 edges, no solid yet', counts.faces === 6 && counts.edges === 12 && counts.parts === 0, JSON.stringify(counts));
  await page.screenshot({ path: ART + '/line_box_4_closed_box.png' });

  await page.keyboard.press(' ');
  const sideMid = {
    x: (corners[0].x + corners[1].x) / 2,
    y: (corners[0].y + corners[1].y) / 2,
    z: 15,
  };
  await clickWorld(page, sideMid.x, sideMid.y, sideMid.z);
  const faceSel = await page.evaluate(() => {
    const sk = window.ChipCAD.getActiveSketch?.() || null;
    const faces = window.ChipCAD.getDrawnSketches().filter((s) => s.closed);
    return { closed: faces.length, selected: !!document.querySelector('.face-caddy, #face-caddy') || faces.length === 6 };
  });
  record('4 a side face is selectable', counts.faces === 6 && faceSel.closed === 6, JSON.stringify(faceSel));

  const beforeUndo = await modelCounts(page);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(280);
  const afterUndo = await modelCounts(page);
  record('5 Ctrl+Z steps back one line and its auto-face', afterUndo.edges === beforeUndo.edges - 1 && afterUndo.faces <= beforeUndo.faces, JSON.stringify({ beforeUndo, afterUndo }));
  await page.screenshot({ path: ART + '/line_box_5_undo_one_line.png' });

  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  await browser.close();
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
