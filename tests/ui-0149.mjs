/**
 * 0.1.49: session isolation, closed-shell solid, weld, auto dims,
 * face actions, and selected-edge highlight.
 */
import { chromium } from '/tmp/pw/node_modules/playwright/index.mjs';
import fs from 'node:fs';
import path from 'node:path';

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

async function clickWorld(page, x, y, z = 0) {
  const p = await worldToScreen(page, x, y, z);
  await page.mouse.move(p.x, p.y, { steps: 5 });
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(280);
}

async function boot(browser) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewport canvas');
  await page.waitForTimeout(400);
  await page.click('#viewport canvas');
  await page.keyboard.press('Escape');
  await page.click('#btn-file-menu');
  await page.click('[data-file-action="new"]');
  const confirm = page.getByRole('button', { name: 'New Project', exact: true });
  if (await confirm.count()) await confirm.click();
  await page.waitForTimeout(300);
  return page;
}

async function state(page) {
  return page.evaluate(async () => (await fetch('/api/state')).json());
}

async function drawRect(page, size) {
  await page.keyboard.press('r');
  await clickWorld(page, 0, 0, 0);
  await page.keyboard.type(size);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(220);
}

async function main() {
  const browser = await chromium.launch({ headless: true });

  const a = await boot(browser);
  const b = await boot(browser);
  await drawRect(a, '24,18');
  const aBefore = await a.evaluate(() => window.ChipCAD.getDrawnSketches().length);
  await b.click('#btn-file-menu');
  await b.click('[data-file-action="new"]');
  const confirm = b.getByRole('button', { name: 'New Project', exact: true });
  if (await confirm.count()) await confirm.click();
  await b.waitForTimeout(400);
  const aAfter = await a.evaluate(() => window.ChipCAD.getDrawnSketches().length);
  const bCount = await b.evaluate(() => window.ChipCAD.getDrawnSketches().length);
  const aState = await state(a);
  const bState = await state(b);
  record('second client New does not clear the first scene', aBefore === 1 && aAfter === 1 && bCount === 0 && (aState.sketches || []).length === 1 && (bState.sketches || []).length === 0, JSON.stringify({ aBefore, aAfter, bCount, aSk: (aState.sketches || []).length, bSk: (bState.sketches || []).length }));
  await a.screenshot({ path: path.join(ART, 'session-isolation-0149.png') });

  const box = await boot(browser);
  await drawRect(box, '24,18');
  const corners = [[0, 0], [24, 0], [24, 18], [0, 18]];
  await box.keyboard.press('l');
  await clickWorld(box, 0, 0, 0);
  await box.keyboard.press('ArrowUp');
  let p = await worldToScreen(box, 0, 0, 16);
  await box.mouse.move(p.x, p.y, { steps: 4 });
  await box.keyboard.type('30');
  await box.keyboard.press('Enter');
  await box.waitForTimeout(160);
  await clickWorld(box, 24, 0, 30);
  await box.waitForTimeout(200);
  await clickWorld(box, 24, 0, 0);
  await box.waitForTimeout(200);
  await box.keyboard.press('Escape');
  for (let i = 1; i < 4; i++) {
    const c0 = corners[i], c1 = corners[(i + 1) % 4];
    await box.keyboard.press('l');
    await clickWorld(box, c0[0], c0[1], 0);
    await box.keyboard.press('ArrowUp');
    p = await worldToScreen(box, c0[0], c0[1], 16);
    await box.mouse.move(p.x, p.y, { steps: 4 });
    await box.keyboard.type('30');
    await box.keyboard.press('Enter');
    await box.waitForTimeout(140);
    await clickWorld(box, c1[0], c1[1], 30);
    await box.waitForTimeout(200);
    await clickWorld(box, c1[0], c1[1], 0);
    await box.waitForTimeout(200);
    await box.keyboard.press('Escape');
    await box.waitForTimeout(120);
  }
  await box.waitForTimeout(500);
  const boxState = await state(box);
  record('closed line shell becomes a solid Part', (boxState.parts || []).length === 1, 'parts=' + (boxState.parts || []).length);
  await box.screenshot({ path: path.join(ART, 'closed-shell-solid-0149.png') });

  const weld = await boot(browser);
  await drawRect(weld, '40,20');
  await weld.keyboard.press('l');
  await clickWorld(weld, 40, 0, 0);
  await clickWorld(weld, 40, 20, 0);
  await weld.waitForTimeout(200);
  const gap = await weld.evaluate(() => {
    const sk = window.ChipCAD.getDrawnSketches().find((s) => s.kind === 'polyline' && (s.worldPoints || []).length >= 2);
    if (!sk) return null;
    const end = sk.worldPoints[sk.worldPoints.length - 1];
    return Math.hypot(end.x - 40, end.y - 20, end.z - 0);
  });
  record('snapped line end uses the exact corner', gap != null && gap < 1e-4, 'gap=' + gap);

  const dims = await boot(browser);
  await dims.keyboard.press('Escape');
  await dims.click('#status-autodims');
  await drawRect(dims, '30,20');
  await clickWorld(dims, 15, 10, 0);
  await dims.keyboard.press('p');
  await dims.keyboard.type('12');
  await dims.keyboard.press('Enter');
  await dims.waitForTimeout(500);
  await dims.mouse.click(700, 200);
  await dims.waitForTimeout(200);
  const dimCount = await dims.evaluate(() => (window.ChipCAD.getPlacedDims ? window.ChipCAD.getPlacedDims().length : document.querySelectorAll('.placed-dim-badge').length));
  const dimState = await state(dims);
  const savedDims = dimState.scene_meta && dimState.scene_meta.placedDims ? dimState.scene_meta.placedDims.length : 0;
  record('auto dims stay after Push/Pull', dimCount >= 1 && savedDims >= 1, JSON.stringify({ dimCount, savedDims }));
  await dims.screenshot({ path: path.join(ART, 'autodims-persist-0149.png') });

  const face = await boot(browser);
  await drawRect(face, '30,20');
  await face.keyboard.press(' ');
  await clickWorld(face, 15, 10, 0);
  await face.waitForTimeout(150);
  const actions = await face.locator('.face-caddy [data-action]').allTextContents();
  const tips = await face.locator('.face-caddy-tip').count();
  record('face click shows the action list and tips', actions.includes('Push/Pull') && actions.includes('Offset') && actions.includes('Delete Face') && actions.includes('More') && tips >= 1, actions.join(','));
  await face.screenshot({ path: path.join(ART, 'face-actions-0149.png') });

  const edge = await boot(browser);
  await drawRect(edge, '30,20');
  await clickWorld(edge, 15, 10, 0);
  await edge.keyboard.press('p');
  await edge.keyboard.type('12');
  await edge.keyboard.press('Enter');
  await edge.waitForTimeout(450);
  await edge.keyboard.press(' ');
  await edge.keyboard.press('Shift+Z');
  await edge.waitForTimeout(300);
  let edgeUi = { menu: false, edges: 0 };
  for (const pt of [[15, 0, 12], [15, 0, 6], [0, 10, 12], [15, 20, 12]]) {
    await clickWorld(edge, pt[0], pt[1], pt[2]);
    await edge.waitForTimeout(120);
    edgeUi = await edge.evaluate(() => ({
      menu: !!document.querySelector('.edge-caddy'),
      edges: window.ChipCAD.getSelection().edges.length,
    }));
    if (edgeUi.menu && edgeUi.edges >= 1) break;
  }
  record('selected edge shows actions', edgeUi.menu && edgeUi.edges >= 1, JSON.stringify(edgeUi));
  await edge.screenshot({ path: path.join(ART, 'selected-edge-0149.png') });

  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  await browser.close();
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
