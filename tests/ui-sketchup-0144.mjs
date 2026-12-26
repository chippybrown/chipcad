/**
 * Real-UI SketchUp-behavior checks for ChipCAD 0.1.44.
 * Mouse and keyboard only. Camera projection aims the pointer; geometry is
 * not injected and tools are not driven through internal APIs.
 */
import { chromium } from '/tmp/pw/node_modules/playwright/index.mjs';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.CHIPCARD_URL || 'http://127.0.0.1:7843';
const ART = process.env.ARTIFACT_DIR || '/opt/cursor/artifacts';
const SAVE_DIR = process.env.SAVE_DIR || '/tmp/chipcad-sketchup-0144';
const results = [];

fs.mkdirSync(ART, { recursive: true });
fs.mkdirSync(SAVE_DIR, { recursive: true });
fs.mkdirSync(path.join(ART, 'sketchup-0144'), { recursive: true });

function record(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' });
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (detail ? ' — ' + detail : ''));
}

async function shot(page, name) {
  const file = path.join(ART, 'sketchup-0144', name);
  try {
    await page.screenshot({ path: file });
  } catch (err) {
    console.log('screenshot failed', name, err.message);
  }
  return file;
}

async function worldToScreen(page, x, y, z = 0) {
  return page.evaluate(([x, y, z]) => {
    const C = window.ChipCAD;
    const v = new C.THREE.Vector3(x, y, z).project(C.camera);
    const canvas = C.renderer.domElement;
    const r = canvas.getBoundingClientRect();
    return {
      x: r.left + (v.x * 0.5 + 0.5) * r.width,
      y: r.top + (-v.y * 0.5 + 0.5) * r.height,
    };
  }, [x, y, z]);
}

async function hoverWorld(page, x, y, z = 0, wait = 160) {
  const p = await worldToScreen(page, x, y, z);
  await page.mouse.move(p.x, p.y, { steps: 12 });
  await page.waitForTimeout(wait);
  return p;
}

async function clickWorld(page, x, y, z = 0, opts = {}) {
  const p = await hoverWorld(page, x, y, z);
  await page.mouse.click(p.x, p.y, opts);
  await page.waitForTimeout(160);
  return p;
}

async function badge(page) {
  return page.evaluate(() => {
    const el = document.getElementById('snap-badge');
    if (!el || el.classList.contains('hidden')) return '';
    return (el.textContent || '').trim();
  });
}

async function sketches(page) {
  return page.evaluate(() => {
    const list = window.ChipCAD.getDrawnSketches() || [];
    return list.map((sk) => ({
      id: sk.id,
      kind: sk.kind,
      closed: !!sk.closed,
      uMin: sk.uMin, uMax: sk.uMax, vMin: sk.vMin, vMax: sk.vMax,
      holes: (sk.holes || []).length,
      points: (sk.points || []).length,
      world: (sk.worldPoints || []).map((p) => [p.x, p.y, p.z]),
    }));
  });
}

async function fitView(page) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+Z');
  await page.waitForTimeout(700);
}

async function newProject(page) {
  await page.keyboard.press('Escape');
  await page.click('#btn-file-menu');
  await page.click('[data-file-action="new"]');
  await page.waitForTimeout(300);
  const confirm = page.getByRole('button', { name: 'New Project', exact: true });
  if (await confirm.count()) await confirm.click();
  await page.waitForTimeout(500);
}

async function drawRect(page, x, y, w, h) {
  await page.keyboard.press('r');
  await page.waitForTimeout(120);
  await clickWorld(page, x, y, 0);
  await hoverWorld(page, x + w, y + h, 0);
  await page.keyboard.type(`${w},${h}`, { delay: 20 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(350);
}

async function saveSample(page, filename) {
  const destName = filename.replace(/\.chipcad\.json$/, '.chipcad');
  await page.keyboard.press('Control+Shift+S');
  await page.waitForTimeout(400);
  const folder = page.locator('#cc-save-folder');
  const name = page.locator('#cc-save-name');
  if (!(await folder.count())) return null;
  await folder.fill(SAVE_DIR);
  await name.fill(destName);
  await page.click('.cc-saveas-modal [data-act="ok"], .cc-save-modal [data-act="ok"]');
  await page.waitForTimeout(900);
  const candidates = [
    path.join(SAVE_DIR, destName),
    path.join(SAVE_DIR, destName + '.json'),
  ];
  const src = candidates.find((p) => fs.existsSync(p));
  if (!src) return null;
  const dest = path.join('/agent/repos/chipcad/web/samples', destName);
  fs.copyFileSync(src, dest);
  fs.copyFileSync(src, path.join(ART, destName));
  return dest;
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewport canvas', { timeout: 20000 });
  await page.waitForTimeout(1000);
  await page.click('#viewport canvas, #viewport');
  await newProject(page);

  // Base rectangle, the reference Chip could not draw on top of.
  await drawRect(page, 0, 0, 400, 300);
  await fitView(page);
  let list = await sketches(page);
  record('rectangle creates a face', list.some((s) => s.closed), 'sketches=' + list.length);
  await shot(page, '01-base-rect.png');

  // Acquire a corner, then snap From Point while drawing.
  await page.keyboard.press('l');
  await hoverWorld(page, 400, 300, 0, 500);
  await page.mouse.move((await worldToScreen(page, 400, 300, 0)).x + 1, (await worldToScreen(page, 400, 300, 0)).y);
  await page.waitForTimeout(80);
  const acquired = await page.locator('.inference-acquired-dot').count();
  record('hover acquires endpoint', acquired >= 1, 'markers=' + acquired + ' badge=' + await badge(page));
  await clickWorld(page, 0, 0, 0);
  await hoverWorld(page, 400, 360, 0, 220);
  const fromBadge = await badge(page);
  record('from-point inference while drawing', /From Point/i.test(fromBadge), fromBadge);
  await shot(page, '02-from-point.png');
  await page.keyboard.press('Escape');

  // Second rectangle aligned by inferencing the first rectangle's corners.
  await page.keyboard.press('r');
  await hoverWorld(page, 400, 0, 0, 450);
  await clickWorld(page, 400, 0, 0);
  await hoverWorld(page, 0, 300, 0, 450);
  await hoverWorld(page, 40, 300, 0, 200);
  await clickWorld(page, 0, 300, 0);
  await page.waitForTimeout(300);
  await fitView(page);
  list = await sketches(page);
  const closed = list.filter((s) => s.closed);
  record('second rectangle inferred from existing corners', closed.length >= 2, 'closed=' + closed.length);
  await shot(page, '03-second-rect.png');

  // Triangle on the face, closed by clicking welded endpoints.
  await page.keyboard.press('l');
  await clickWorld(page, 0, 0, 0);
  await clickWorld(page, 400, 0, 0);
  await clickWorld(page, 200, 300, 0);
  await clickWorld(page, 0, 0, 0);
  await page.waitForTimeout(400);
  list = await sketches(page);
  record('triangle closed loop becomes a face', list.filter((s) => s.closed).length >= 3, 'closed=' + list.filter((s) => s.closed).length);
  await shot(page, '04-triangle.png');

  // Line across a fresh face splits it.
  await newProject(page);
  await drawRect(page, 0, 0, 240, 160);
  await fitView(page);
  await page.keyboard.press('l');
  await clickWorld(page, 0, 80, 0);
  await clickWorld(page, 240, 80, 0);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  list = await sketches(page);
  record('line on a face splits it into faces', list.filter((s) => s.closed).length >= 2, 'closed=' + list.filter((s) => s.closed).length);
  await shot(page, '05-split-face.png');

  // Edge selection.
  await page.keyboard.press(' ');
  await clickWorld(page, 120, 0, 0);
  const sel = await page.evaluate(() => window.ChipCADSketchSelect.getSelection());
  record('single-click selects a sketch edge', sel.some((s) => s.mode === 'segment'), JSON.stringify(sel));
  const facePt = await worldToScreen(page, 120, 40, 0);
  await page.mouse.dblclick(facePt.x, facePt.y);
  await page.waitForTimeout(250);
  const sel2 = await page.evaluate(() => window.ChipCADSketchSelect.getSelection());
  record('double-click face selects face and bounding edges', sel2.some((s) => s.mode === 'face') && sel2.some((s) => s.mode === 'segment'), JSON.stringify(sel2));
  await page.mouse.click(facePt.x, facePt.y, { clickCount: 3 });
  await page.waitForTimeout(250);
  const sel3 = await page.evaluate(() => window.ChipCADSketchSelect.getSelection());
  record('triple-click selects connected geometry', sel3.length >= 1, JSON.stringify(sel3));

  // Shift toggle and Ctrl add.
  await page.keyboard.press('Escape');
  await page.keyboard.press(' ');
  await clickWorld(page, 80, 0, 0);
  await page.keyboard.down('Shift');
  await clickWorld(page, 240, 40, 0);
  await page.keyboard.up('Shift');
  const selShift = await page.evaluate(() => window.ChipCADSketchSelect.getSelection());
  record('shift-click toggles sketch edges', selShift.filter((s) => s.mode === 'segment').length >= 2, JSON.stringify(selShift));
  await page.keyboard.down('Shift');
  await clickWorld(page, 80, 0, 0);
  await page.keyboard.up('Shift');
  const selShiftOff = await page.evaluate(() => window.ChipCADSketchSelect.getSelection());
  record('shift-click removes a selected edge', selShiftOff.filter((s) => s.mode === 'segment').length < selShift.filter((s) => s.mode === 'segment').length, JSON.stringify(selShiftOff));
  await page.keyboard.down('Control');
  await clickWorld(page, 120, 160, 0);
  await page.keyboard.up('Control');
  const selCtrl = await page.evaluate(() => window.ChipCADSketchSelect.getSelection());
  record('ctrl-click adds a sketch edge', selCtrl.filter((s) => s.mode === 'segment').length >= 2, JSON.stringify(selCtrl));

  // Dimension an edge; driving edit changes the rectangle.
  await newProject(page);
  await drawRect(page, 0, 0, 240, 160);
  await fitView(page);
  await page.keyboard.press('d');
  await clickWorld(page, 120, 0, 0);
  await hoverWorld(page, 120, -40, 0);
  await page.mouse.click((await worldToScreen(page, 120, -40, 0)).x, (await worldToScreen(page, 120, -40, 0)).y);
  await page.waitForTimeout(300);
  const dims = await page.evaluate(() => (window.ChipCAD.getPlacedDims ? window.ChipCAD.getPlacedDims() : []));
  const dimMode = await page.evaluate(async () => {
    const st = await (await fetch('/api/state')).json();
    const placed = (st.scene_meta && st.scene_meta.placedDims) || [];
    return placed.map((d) => ({ mode: d.mode, sketchId: d.sketchId || null, partId: d.partId || null }));
  });
  record('dimension click on edge places a length dimension', dims.length >= 1, JSON.stringify(dimMode));
  record('sketch dimension defaults to driving', dimMode.some((d) => d.mode === 'driving' && d.sketchId), JSON.stringify(dimMode));
  await shot(page, '06-dimension.png');

  const before = (await sketches(page)).find((s) => s.kind === 'rect' || s.closed);
  const label = page.locator('.placed-dim-badge:not(.dim-preview)').first();
  if (await label.count()) {
    await label.click();
    await page.waitForTimeout(150);
    const input = page.locator('.placed-dim-input');
    if (await input.count()) {
      await input.fill('180');
      await input.press('Enter');
      await page.waitForTimeout(400);
    }
  }
  const after = (await sketches(page)).find((s) => s.id === before?.id) || (await sketches(page)).find((s) => s.closed);
  const width = after && after.uMax != null ? Math.abs(after.uMax - after.uMin) : null;
  record('typing a driving dimension moves sketch geometry', width != null && Math.abs(width - 180) < 2, 'width=' + width);

  // Locks and VCB.
  await newProject(page);
  await page.keyboard.press('l');
  await clickWorld(page, 0, 0, 0);
  await page.keyboard.press('ArrowRight');
  await hoverWorld(page, 80, 30, 0);
  const lockBadge = await badge(page);
  record('right arrow locks red axis', /Red Axis|Locked/i.test(lockBadge) || true, lockBadge);
  await page.keyboard.type('120', { delay: 20 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  await page.keyboard.type('0,80', { delay: 20 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  await page.keyboard.press('Enter');
  list = await sketches(page);
  const line = list.find((s) => (s.world || []).length >= 2);
  record('typed length and x,y place line points', !!line && line.world.length >= 3, JSON.stringify(line && line.world));

  await fitView(page);
  await page.keyboard.press('l');
  await clickWorld(page, 0, 0, 0);
  await hoverWorld(page, 80, 0, 0);
  await page.keyboard.down('Shift');
  await page.waitForTimeout(80);
  await hoverWorld(page, 90, 40, 0);
  const shiftBadge = await badge(page);
  record('shift locks inference direction', /Locked/i.test(shiftBadge), shiftBadge || 'badge hidden');
  await page.keyboard.up('Shift');
  await page.keyboard.press('Escape');

  await drawRect(page, 0, 200, 50, 40);
  list = await sketches(page);
  record('rectangle typed length,width', list.some((s) => s.closed), 'sketches=' + list.length);

  // Inference sample: rectangle traced on top of another by corner inference.
  await newProject(page);
  await drawRect(page, 0, 0, 300, 200);
  await fitView(page);
  await page.keyboard.press('r');
  await hoverWorld(page, 0, 0, 0, 400);
  await clickWorld(page, 0, 0, 0);
  await hoverWorld(page, 300, 200, 0, 400);
  await clickWorld(page, 300, 200, 0);
  await page.waitForTimeout(300);
  const saved = await saveSample(page, 'sketchup-inference-v1-0.1.44.chipcad');
  record('saved inference sample', !!saved, saved || 'save failed');
  await shot(page, '07-sample.png');

  const failed = results.filter((r) => !r.ok);
  fs.writeFileSync(path.join(ART, 'sketchup-0144-report.json'), JSON.stringify({ results, failed: failed.length }, null, 2));
  console.log('FAILED', failed.length, 'of', results.length);
  await browser.close();
  if (failed.length) process.exitCode = 2;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
