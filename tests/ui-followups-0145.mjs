/**
 * Remaining 0.1.45 follow-up checks: side plane, blue axis, View toggles,
 * dimension contrast on four backgrounds, and parallel/coincident constraints.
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
  await page.mouse.move(p.x, p.y, { steps: 6 });
  await page.waitForTimeout(60);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(100);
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

async function dimColors(page) {
  return page.evaluate(() => {
    const colors = [];
    const scene = window.ChipCAD.scene || window.ChipCAD.getScene?.();
    if (!scene) return colors;
    scene.traverse((obj) => {
      const mat = obj.material;
      if (mat && mat.color && obj.renderOrder >= 900 && obj.type === 'Line') colors.push(mat.color.getHex());
      if (mat && mat.color && obj.type === 'Mesh' && obj.renderOrder >= 900) colors.push(mat.color.getHex());
    });
    return colors;
  });
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewport canvas');
  await page.waitForTimeout(700);
  await page.click('#viewport canvas, #viewport');
  await newProject(page);

  await page.keyboard.press('l');
  await clickWorld(page, 30, 30, 0);
  await page.mouse.move((await worldToScreen(page, 70, 70, 0)).x, (await worldToScreen(page, 70, 70, 0)).y, { steps: 4 });
  await page.keyboard.type('40', { delay: 10 });
  await page.keyboard.press('Tab');
  await page.keyboard.type('45', { delay: 10 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(80);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  const end = await page.evaluate(() => {
    const sk = window.ChipCAD.getDrawnSketches().slice(-1)[0];
    const p = sk && sk.worldPoints && sk.worldPoints[sk.worldPoints.length - 1];
    return p ? { x: p.x, y: p.y, z: p.z } : null;
  });
  await page.keyboard.press('l');
  if (end) await clickWorld(page, end.x, end.y, end.z);
  const away = await worldToScreen(page, (end?.x || 60) + 30, (end?.y || 60) - 30, 0);
  await page.mouse.move(away.x, away.y, { steps: 4 });
  await page.keyboard.type('40', { delay: 10 });
  await page.keyboard.press('Tab');
  await page.keyboard.type('-45', { delay: 10 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(80);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  const perp = await page.evaluate(() => ({
    types: window.ChipCAD.getSketchConstraints().map((c) => c.type),
    lines: window.ChipCAD.getDrawnSketches().map((s) => (s.worldPoints || []).map((p) => [p.x, p.y])),
  }));
  const dirs = perp.lines.filter((ln) => ln.length >= 2).map((ln) => [ln[1][0] - ln[0][0], ln[1][1] - ln[0][1]]);
  const dot = dirs.length >= 2 ? dirs[0][0] * dirs[1][0] + dirs[0][1] * dirs[1][1] : 1;
  record('perpendicular constraint is inferred at a shared corner', perp.types.includes('perpendicular') && Math.abs(dot) < 2, JSON.stringify({ ...perp, dot }));

  await page.keyboard.press('r');
  await page.click('#rect-hint-bar [data-sketch-plane="side"]');
  await clickWorld(page, 0, 0, 0);
  await page.keyboard.type('4",3"', { delay: 10 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  const side = await page.evaluate(() => {
    const sk = window.ChipCAD.getDrawnSketches().slice(-1)[0];
    return sk ? { n: [sk.normal.x, sk.normal.y, sk.normal.z], mode: window.ChipCAD.getSketchPlaneMode() } : null;
  });
  record('Side plane draws a rectangle on the side plane', !!side && Math.abs(side.n[0]) > 0.9, JSON.stringify(side));

  await newProject(page);
  await page.keyboard.press('l');
  await clickWorld(page, 0, 0, 0);
  const blue = await worldToScreen(page, 0, 0, 30);
  await page.mouse.move(blue.x, blue.y, { steps: 8 });
  await page.waitForTimeout(120);
  const badge = await page.evaluate(() => document.getElementById('snap-badge')?.textContent || '');
  record('hover on blue axis shows On Blue Axis', /Blue Axis/.test(badge), badge);

  const viewAuto = page.locator('#cv-view-panel [data-cv-toggle="autoDims"]');
  const viewLive = page.locator('#cv-view-panel [data-cv-toggle="liveDims"]');
  record('View panel has Auto Dims and Live Dims rows', await viewAuto.count() === 1 && await viewLive.count() === 1, 'rows');
  const autoBefore = await page.locator('#status-autodims').evaluate((el) => el.classList.contains('active'));
  await viewAuto.click();
  await page.waitForTimeout(80);
  const autoAfter = await page.locator('#status-autodims').evaluate((el) => el.classList.contains('active'));
  record('View Auto Dims toggle syncs with the status bar', autoBefore !== autoAfter, autoBefore + ' -> ' + autoAfter);
  await viewAuto.click();
  const liveBefore = await page.locator('#status-livedims').evaluate((el) => el.classList.contains('active'));
  await viewLive.click();
  await page.waitForTimeout(80);
  const liveAfter = await page.locator('#status-livedims').evaluate((el) => el.classList.contains('active'));
  record('View Live Dims toggle syncs with the status bar', liveBefore !== liveAfter, liveBefore + ' -> ' + liveAfter);
  await viewLive.click();

  await newProject(page);
  if (!(await page.locator('#status-autodims').evaluate((el) => el.classList.contains('active')))) {
    await page.click('#status-autodims');
  }
  await page.keyboard.press('r');
  await clickWorld(page, 20, 20, 0);
  await page.keyboard.type('4",3"', { delay: 10 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  const backgrounds = [
    ['Dark', '12', true],
    ['Dim', '45', false],
    ['Studio', '65', false],
    ['Light', '95', false],
  ];
  for (const [name, value, dark] of backgrounds) {
    await page.click('#btn-settings');
    await page.waitForTimeout(120);
    await page.click('[data-sp-side="display"]');
    await page.waitForTimeout(80);
    await page.click('#sp-bg-tiles [data-bg="' + value + '"]');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    await page.waitForTimeout(200);
    const colors = await dimColors(page);
    const want = dark ? 0xffffff : 0x0b1220;
    const ok = colors.includes(want);
    record(name + ' background uses contrasting dimension color', ok, colors.map((c) => c.toString(16)).join(','));
    await page.screenshot({ path: path.join(ART, 'dims-' + name.toLowerCase() + '-0145.png') });
  }

  await newProject(page);
  await page.keyboard.press('l');
  await clickWorld(page, 0, 0, 0);
  await clickWorld(page, 40, 40, 0);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  await page.keyboard.press('l');
  await clickWorld(page, 0, 4, 0);
  await clickWorld(page, 40, 44, 0);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  let cons = await page.evaluate(() => window.ChipCAD.getSketchConstraints().map((c) => c.type));
  record('parallel constraint is inferred for matching angled edges', cons.includes('parallel'), cons.join(','));

  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  await browser.close();
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
