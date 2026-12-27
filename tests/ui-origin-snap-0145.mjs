/**
 * Real-UI origin inference checks for ChipCAD 0.1.45.
 * Mouse and keyboard only.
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

async function hoverWorld(page, x, y, z = 0) {
  const p = await worldToScreen(page, x, y, z);
  await page.mouse.move(p.x, p.y, { steps: 8 });
  await page.waitForTimeout(90);
  return p;
}

async function clickWorld(page, x, y, z = 0) {
  const p = await hoverWorld(page, x, y, z);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(120);
}

async function badge(page) {
  return page.evaluate(() => {
    const el = document.getElementById('snap-badge');
    if (!el || el.classList.contains('hidden')) return '';
    return el.textContent || '';
  });
}

async function newProject(page) {
  await page.keyboard.press('Escape');
  await page.click('#btn-file-menu');
  await page.click('[data-file-action="new"]');
  await page.waitForTimeout(250);
  const confirm = page.getByRole('button', { name: 'New Project', exact: true });
  if (await confirm.count()) await confirm.click();
  await page.waitForTimeout(350);
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewport canvas', { timeout: 20000 });
  await page.waitForTimeout(700);
  await page.click('#viewport canvas, #viewport');
  await newProject(page);

  await page.keyboard.press('r');
  await page.click('#rect-hint-bar [data-rect-kind="center"]');
  await page.waitForTimeout(80);
  await hoverWorld(page, 0, 0, 0);
  const centerBadge = await badge(page);
  record('center rectangle hover shows Origin', /Origin/.test(centerBadge), centerBadge);
  await clickWorld(page, 0, 0, 0);
  await page.keyboard.type('4",2"', { delay: 12 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  const centerRect = await page.evaluate(() => {
    const sk = window.ChipCAD.getDrawnSketches().slice(-1)[0];
    if (!sk || sk.kind !== 'rect') return null;
    const cu = (sk.uMin + sk.uMax) / 2;
    const cv = (sk.vMin + sk.vMax) / 2;
    const c = sk.planeOrigin.clone().addScaledVector(sk.uAxis, cu).addScaledVector(sk.vAxis, cv);
    return { x: c.x, y: c.y, z: c.z };
  });
  record('center box snapped on origin', !!centerRect && Math.hypot(centerRect.x, centerRect.y, centerRect.z) < 0.6, JSON.stringify(centerRect));
  await page.screenshot({ path: path.join(ART, 'origin-center-box-0145.png') });

  await newProject(page);
  await page.keyboard.press('r');
  await hoverWorld(page, 0, 0, 0);
  const cornerBadge = await badge(page);
  record('rectangle corner hover shows Origin', /Origin/.test(cornerBadge), cornerBadge);
  await clickWorld(page, 0, 0, 0);
  await page.keyboard.type('3",2"', { delay: 12 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  const corner = await page.evaluate(() => {
    const sk = window.ChipCAD.getDrawnSketches().slice(-1)[0];
    if (!sk) return null;
    const p = sk.planeOrigin.clone().addScaledVector(sk.uAxis, sk.uMin).addScaledVector(sk.vAxis, sk.vMin);
    return { x: p.x, y: p.y, z: p.z, uMin: sk.uMin, vMin: sk.vMin };
  });
  record('rectangle corner snapped to origin', !!corner && Math.hypot(corner.x, corner.y, corner.z) < 0.6, JSON.stringify(corner));

  await newProject(page);
  await page.keyboard.press('l');
  await clickWorld(page, 0, 0, 0);
  await hoverWorld(page, 0, 40, 0);
  const axisBadge = await badge(page);
  record('line from origin snaps on green axis', /Green Axis/.test(axisBadge), axisBadge);
  await clickWorld(page, 0, 40, 0);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  const line = await page.evaluate(() => {
    const sk = window.ChipCAD.getDrawnSketches().slice(-1)[0];
    const pts = (sk && sk.worldPoints) ? sk.worldPoints.map((p) => [p.x, p.y, p.z]) : [];
    return pts;
  });
  const alongGreen = line.length >= 2 && line.every((p) => Math.abs(p[0]) < 0.8 && Math.abs(p[2]) < 0.8) && Math.abs(line[0][1]) < 0.8;
  record('line runs along green axis from origin', alongGreen, JSON.stringify(line));

  await hoverWorld(page, 30, 0, 0);
  const redBadge = await badge(page);
  record('hover on red axis shows On Red Axis', /Red Axis/.test(redBadge), redBadge);

  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  await browser.close();
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
