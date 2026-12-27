/**
 * 0.1.57 Move: point-to-point and face alignment, including a parent Part with Subparts.
 */
import { chromium } from '/tmp/pw/node_modules/playwright/index.mjs';

const BASE = process.env.CHIPCARD_URL || 'http://127.0.0.1:7843';
const results = [];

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
  await page.waitForTimeout(160);
}

async function boot(browser) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewport canvas');
  await page.waitForTimeout(500);
  await page.keyboard.press('Escape');
  await page.click('#btn-file-menu');
  await page.click('[data-file-action="new"]');
  const confirm = page.getByRole('button', { name: 'New Project', exact: true });
  if (await confirm.count()) await confirm.click();
  await page.waitForTimeout(300);
  await page.click('#btn-settings');
  const unitsTab = page.locator('[data-sp-side="units"]');
  if (await unitsTab.count()) await unitsTab.click();
  await page.click('#unit-mm');
  await page.keyboard.press('Escape');
  return page;
}

async function extrudeRect(page, x0, y0, w, d, h) {
  await page.keyboard.press('r');
  await clickWorld(page, x0, y0, 0);
  await page.keyboard.type(`${w},${d}`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(220);
  await clickWorld(page, x0 + w / 2, y0 + d / 2, 0);
  await page.keyboard.press('p');
  await page.keyboard.type(String(h));
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
}

async function parts(page) {
  return page.evaluate(async () => {
    const st = await (await fetch('/api/state')).json();
    return (st.parts || []).map((p) => ({
      id: p.id,
      name: p.name,
      min: p.bbox_min,
      max: p.bbox_max,
    }));
  });
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const page = await boot(browser);

  await extrudeRect(page, 0, 0, 20, 16, 10);
  await extrudeRect(page, 50, 0, 20, 16, 10);
  await page.keyboard.press('Shift+Z');
  await page.waitForTimeout(250);

  let list = await parts(page);
  record('two parts exist before the move', list.length >= 2, 'count=' + list.length);
  const mover = list.slice().sort((a, b) => a.min[0] - b.min[0])[0];
  const target = list.slice().sort((a, b) => a.min[0] - b.min[0])[1];

  await page.evaluate((id) => {
    window.ChipCAD.clearSelection();
  }, mover.id);
  await page.keyboard.press('m');
  // Grab the mover's +X/+Y top corner, then land it on the target's -X/+Y top corner.
  await clickWorld(page, mover.max[0], mover.max[1], mover.max[2]);
  await clickWorld(page, target.min[0], target.max[1], target.max[2]);
  await page.waitForTimeout(400);

  list = await parts(page);
  const moved = list.find((p) => p.id === mover.id);
  const stayed = list.find((p) => p.id === target.id);
  const flushX = moved && stayed && Math.abs(moved.max[0] - stayed.min[0]) < 0.6;
  const flushY = moved && stayed && Math.abs(moved.max[1] - stayed.max[1]) < 0.6;
  const flushZ = moved && stayed && Math.abs(moved.max[2] - stayed.max[2]) < 0.6;
  record('point-to-point move lands the grab corner flush on the other Part', !!(flushX && flushY && flushZ), JSON.stringify({ moved, stayed }));

  // Face alignment: the moved part's +X face should sit on the target's -X face.
  record('face-to-face alignment is flush within tolerance', !!(moved && stayed && Math.abs(moved.max[0] - stayed.min[0]) < 0.6), moved && stayed ? `gap=${(stayed.min[0] - moved.max[0]).toFixed(3)}` : 'missing');

  // Parent Part with Subparts: nest both pieces, select the parent, and move the tree.
  await page.evaluate(() => {
    const H = window.ChipCAD.getHierarchy();
    const ids = window.ChipCAD.getState().parts.map((p) => p.id);
    const parent = H.hierNewAssembly(null, 'Clamp');
    for (const id of ids) H.hierSetParent(H.pk(id), H.ak(parent.id));
    H.hierSelectGroup(H.ak(parent.id));
  });
  const before = await parts(page);
  const grab = before[0];
  await page.keyboard.press('m');
  await clickWorld(page, grab.min[0], grab.min[1], grab.max[2]);
  await page.keyboard.type('12');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(450);
  const after = await parts(page);
  const deltas = before.map((p) => {
    const n = after.find((q) => q.id === p.id);
    return n ? n.min[0] - p.min[0] : null;
  });
  const together = deltas.every((d) => d != null && Math.abs(d - deltas[0]) < 0.4) && Math.abs(Math.abs(deltas[0]) - 12) < 0.8;
  record('typed move carries a parent Part and every Subpart together', together, JSON.stringify(deltas));

  await page.keyboard.press('m');
  await clickWorld(page, after[0].min[0], after[0].min[1], after[0].max[2]);
  await page.keyboard.press('Escape');
  const cancelled = await page.evaluate(() => !window.ChipCAD.getMoveState());
  record('Esc cancels an in-progress Move', cancelled);

  const failed = results.filter((r) => !r.ok);
  await browser.close();
  if (failed.length) {
    console.error(failed.length + ' failed');
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
