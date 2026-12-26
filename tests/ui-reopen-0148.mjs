/**
 * 0.1.48: circle has no cursor radius pill; Open list opens a .chipcad file;
 * a reopened flat rectangle can be push/pulled into a solid.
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
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(140);
}

async function newProject(page) {
  await page.keyboard.press('Escape');
  await page.click('#btn-file-menu');
  await page.click('[data-file-action="new"]');
  await page.waitForTimeout(200);
  const confirm = page.getByRole('button', { name: 'New Project', exact: true });
  if (await confirm.count()) await confirm.click();
  await page.waitForTimeout(350);
}

async function state(page) {
  return page.evaluate(async () => (await fetch('/api/state')).json());
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewport canvas');
  await page.waitForTimeout(600);
  await page.click('#viewport canvas');
  await newProject(page);

  await page.keyboard.press('c');
  await clickWorld(page, 0, 0, 0);
  const edge = await worldToScreen(page, 18, 0, 0);
  await page.mouse.move(edge.x, edge.y, { steps: 8 });
  await page.waitForTimeout(150);
  const pill = await page.evaluate(() => {
    const el = document.getElementById('circle-radius-pill');
    return { present: !!el, hidden: !el || el.classList.contains('hidden') || getComputedStyle(el).display === 'none' };
  });
  const hud = await page.locator('.hud-dim-field').count();
  record('circle radius stays off the cursor', pill.hidden && hud >= 1, JSON.stringify({ pill, hud }));
  await page.screenshot({ path: path.join(ART, 'circle-no-radius-pill-0148.png') });
  await page.keyboard.press('Escape');

  const projectsDir = await page.evaluate(async () => (await (await fetch('/api/dialog/save-defaults')).json()).projects_dir);
  const fileName = 'verify-save-test-v1.chipcad';
  const fullPath = path.join(projectsDir, fileName);
  fs.mkdirSync(projectsDir, { recursive: true });

  await newProject(page);
  await page.keyboard.press('r');
  await clickWorld(page, 0, 0, 0);
  await page.keyboard.type('30,20');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  await page.keyboard.press('Control+Shift+S');
  await page.waitForSelector('#cc-save-folder');
  await page.locator('#cc-save-folder').fill(projectsDir);
  await page.locator('#cc-save-name').fill(fileName);
  await page.locator('.cc-saveas-modal [data-act="ok"]').click();
  await page.waitForTimeout(600);
  record('saved rectangle project', fs.existsSync(fullPath), fullPath);

  await newProject(page);
  await page.keyboard.press('Control+O');
  await page.waitForSelector('.cc-proj-row');
  const row = page.locator('.cc-proj-row[data-filename="' + fileName + '"]');
  record('saved file is listed', await row.count() === 1, 'rows=' + await row.count());
  await row.click();
  await page.waitForTimeout(700);
  const toast = await page.locator('#toast').textContent().catch(() => '');
  const opened = await page.evaluate(() => window.ChipCAD.getDrawnSketches().some((s) => s.kind === 'rect' && s.closed));
  record('clicking the saved list entry opens it', opened && !/Invalid project filename/.test(toast || ''), toast || 'opened');
  await page.screenshot({ path: path.join(ART, 'open-list-chipcad-0148.png') });

  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+Z');
  await page.waitForTimeout(400);
  await page.keyboard.press('p');
  await clickWorld(page, 15, 10, 0);
  await page.keyboard.type('12');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
  let st = await state(page);
  record('reopened rectangle push/pull 12 makes a solid', (st.parts || []).length === 1, 'parts=' + (st.parts || []).length);
  await page.screenshot({ path: path.join(ART, 'reopen-push-pull-0148.png') });

  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  await browser.close();
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
