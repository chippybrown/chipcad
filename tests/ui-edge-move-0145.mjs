/**
 * Real-UI sketch edge selection and Move stretch for ChipCAD 0.1.45.
 * Mouse and keyboard only.
 */
import { chromium } from '/tmp/pw/node_modules/playwright/index.mjs';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.CHIPCARD_URL || 'http://127.0.0.1:7843';
const ART = process.env.ARTIFACT_DIR || '/opt/cursor/artifacts';
const IN = 25.4;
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

async function hoverWorld(page, x, y, z = 0) {
  const p = await worldToScreen(page, x, y, z);
  await page.mouse.move(p.x, p.y, { steps: 8 });
  await page.waitForTimeout(80);
  return p;
}

async function clickWorld(page, x, y, z = 0) {
  const p = await hoverWorld(page, x, y, z);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(140);
}

async function newProject(page) {
  await page.keyboard.press('Escape');
  await page.click('#btn-file-menu');
  await page.click('[data-file-action="new"]');
  await page.waitForTimeout(250);
  const confirm = page.getByRole('button', { name: 'New Project', exact: true });
  if (await confirm.count()) await confirm.click();
  await page.waitForTimeout(350);
  const left = await page.evaluate(() => (window.ChipCAD.getDrawnSketches() || []).length);
  if (left) throw new Error('New Project left ' + left + ' sketches');
}

async function fit(page) {
  await page.keyboard.press('Shift+Z');
  await page.waitForTimeout(280);
}

async function rectSize(page) {
  return page.evaluate(() => {
    const sk = window.ChipCAD.getDrawnSketches().slice(-1)[0];
    if (!sk) return null;
    if (sk.kind === 'rect') {
      return { kind: 'rect', w: Math.abs(sk.uMax - sk.uMin), h: Math.abs(sk.vMax - sk.vMin), uMin: sk.uMin, vMin: sk.vMin };
    }
    return { kind: sk.kind, points: sk.points || null };
  });
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewport canvas', { timeout: 20000 });
  await page.waitForTimeout(700);
  await page.click('#viewport canvas, #viewport');
  await newProject(page);

  const autoOn = await page.evaluate(() => document.getElementById('status-autodims')?.classList.contains('active'));
  if (!autoOn) await page.click('#status-autodims');
  await page.waitForTimeout(120);

  await page.keyboard.press('r');
  await clickWorld(page, 0, 0, 0);
  await page.keyboard.type('4.25",4.25"', { delay: 12 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  await fit(page);

  const side = 4.25 * IN;
  await page.keyboard.press(' ');
  await clickWorld(page, side, side / 2, 0);
  const sel = await page.evaluate(() => window.ChipCADSketchSelect.getSelection());
  const onlyEdge = sel.length === 1 && sel[0].mode === 'segment';
  record('click one edge selects only that edge', onlyEdge, JSON.stringify(sel));
  await page.screenshot({ path: path.join(ART, 'edge-select-0145.png') });

  await page.keyboard.press('m');
  await clickWorld(page, side, side / 2, 0);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(80);
  await page.keyboard.type('2"', { delay: 20 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(350);
  const stretched = await rectSize(page);
  const sizeOk = stretched && stretched.kind === 'rect'
    && Math.abs(stretched.w - 6.25 * IN) < 0.8
    && Math.abs(stretched.h - 4.25 * IN) < 0.8;
  record('move selected edge 2 in along red makes 6.25 x 4.25', sizeOk, JSON.stringify(stretched));

  const dims = await page.evaluate(() => window.ChipCAD.getPlacedDims());
  const widthDim = (dims || []).find((d) => d.mode === 'driving' && Math.abs(Math.hypot(d.p2[0] - d.p1[0], d.p2[1] - d.p1[1], d.p2[2] - d.p1[2]) - 6.25 * IN) < 1.2);
  const heightDim = (dims || []).find((d) => d.mode === 'driving' && Math.abs(Math.hypot(d.p2[0] - d.p1[0], d.p2[1] - d.p1[1], d.p2[2] - d.p1[2]) - 4.25 * IN) < 1.2);
  record('driving width dim updates to 6.25 in', !!widthDim, JSON.stringify((dims || []).map((d) => ({
    mode: d.mode,
    len: Math.hypot(d.p2[0] - d.p1[0], d.p2[1] - d.p1[1], d.p2[2] - d.p1[2]),
  }))));
  record('driving height dim stays 4.25 in', !!heightDim, heightDim ? 'ok' : 'missing');
  await page.screenshot({ path: path.join(ART, 'edge-move-0145.png') });

  // Whole rectangle move.
  await newProject(page);
  if (!(await page.evaluate(() => document.getElementById('status-autodims')?.classList.contains('active')))) {
    await page.click('#status-autodims');
  }
  await page.keyboard.press('r');
  await clickWorld(page, 0, 0, 0);
  await page.keyboard.type('4.25",4.25"', { delay: 12 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  await fit(page);
  await page.keyboard.press(' ');
  const face = await worldToScreen(page, side / 2, side / 2, 0);
  await page.mouse.dblclick(face.x, face.y);
  await page.waitForTimeout(200);
  const faceSel = await page.evaluate(() => window.ChipCADSketchSelect.getSelection());
  record('double-click selects the rectangle face', faceSel.some((s) => s.mode === 'face' || s.mode === 'curve' || s.mode === 'segment'), JSON.stringify(faceSel));
  await page.keyboard.press('m');
  await clickWorld(page, side / 2, side / 2, 0);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('2"', { delay: 20 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  const moved = await page.evaluate(() => {
    const sk = window.ChipCAD.getDrawnSketches().slice(-1)[0];
    if (!sk || sk.kind !== 'rect') return null;
    const c = sk.planeOrigin.clone().addScaledVector(sk.uAxis, sk.uMin).addScaledVector(sk.vAxis, sk.vMin);
    return { w: Math.abs(sk.uMax - sk.uMin), h: Math.abs(sk.vMax - sk.vMin), x: c.x, y: c.y, z: c.z };
  });
  const movedOk = moved
    && Math.abs(moved.w - side) < 0.8
    && Math.abs(moved.h - side) < 0.8
    && Math.abs(moved.x - 2 * IN) < 1.2
    && Math.abs(moved.y) < 1.2;
  record('move whole rectangle 2 in along red keeps 4.25 x 4.25', movedOk, JSON.stringify(moved));
  await page.screenshot({ path: path.join(ART, 'face-move-0145.png') });

  // Vertex stretch.
  await newProject(page);
  await page.keyboard.press('r');
  await clickWorld(page, 0, 0, 0);
  await page.keyboard.type('4.25",4.25"', { delay: 12 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  await fit(page);
  await page.keyboard.press(' ');
  await clickWorld(page, side, side, 0);
  const vertSel = await page.evaluate(() => window.ChipCADSketchSelect.getSelection());
  record('click a corner selects one vertex', vertSel.length === 1 && vertSel[0].mode === 'vertex', JSON.stringify(vertSel));
  await page.keyboard.press('m');
  await clickWorld(page, side, side, 0);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('1"', { delay: 20 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  const skewed = await rectSize(page);
  const skewOk = skewed && (skewed.kind === 'polygon' || (skewed.kind === 'rect' && Math.abs(skewed.w - side) > 1));
  record('move one vertex stretches the connected face', !!skewOk, JSON.stringify(skewed));

  await browser.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(JSON.stringify({ passed: results.length - failed, failed, results }, null, 2));
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
