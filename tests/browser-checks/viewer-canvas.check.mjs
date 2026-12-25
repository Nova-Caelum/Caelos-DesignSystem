import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { serveStatic } from '../../scripts/behaviour-check/run-behaviours.mjs';
import { answerForGithub } from '../../viewer/check-viewer.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
// One page for each tier of the catalog, then the page of the built recipe cards.
const tierFiles = [...(await readdir(path.join(root, 'token_catalog'))).filter((file) => file.endsWith('.tokens.json')).sort(), 'recipes'];
const tierIds = tierFiles.map((file) => `tier-${file.replace(/[^a-z0-9]+/giu, '-')}`);
let folder;
let browser;
let server;

async function buildRealViewer(directory) {
  const viewer = path.join(directory, 'viewer');
  const build = spawnSync(process.execPath, [
    path.join(root, 'viewer/build.mjs'),
    '--catalog', path.join(root, 'token_catalog'),
    '--generated', path.join(directory, 'generated/components'),
    '--out', viewer,
    '--now', '2026-11-26T00:00:00.000Z',
  ], { cwd: root, encoding: 'utf8' });
  assert.equal(build.status, 0, build.stderr || build.stdout);
  return viewer;
}

before(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'viewer-canvas-browser-'));
  server = await serveStatic(await buildRealViewer(folder));
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  await browser?.close();
  await server?.close();
  if (folder) await rm(folder, { recursive: true, force: true });
});

async function openPage(t, hash = '') {
  const page = await browser.newPage({ viewport: Object.fromEntries([['width', 1440], ['height', 900]]) });
  t.after(() => page.close());
  await answerForGithub(page);
  await page.goto(`${server.url}${hash}`, { waitUntil: 'load' });
  await page.waitForFunction(() => [...document.querySelectorAll('.react-flow__node')]
    .every((node) => node.style.visibility === 'visible'));
  return page;
}

async function assertSelected(page, id) {
  await page.waitForFunction((tierId) => document.getElementById(`tab-${tierId}`)?.getAttribute('aria-selected') === 'true', id);
  assert.equal(await page.locator('[role="tab"][aria-selected="true"]').count(), 1);
  for (const tierId of tierIds) {
    assert.equal(await page.locator(`#panel-${tierId}`).isVisible(), tierId === id);
    for (const node of await page.locator(`#panel-${tierId} .react-flow__node`).all()) {
      assert.equal(await node.isVisible(), tierId === id);
    }
  }
}

async function assertFrameInView(page, id) {
  const bounds = await page.evaluate((categoryId) => {
    const frame = document.getElementById(categoryId);
    if (!frame) return null;
    const board = frame.closest('.react-flow');
    const rect = frame.getBoundingClientRect();
    const boardRect = board.getBoundingClientRect();
    return {
      left: rect.left, top: rect.top, boardLeft: boardRect.left, boardTop: boardRect.top,
      boardRight: boardRect.right, boardBottom: boardRect.bottom,
      innerWidth, innerHeight, scrollTop: board.scrollTop, scrollLeft: board.scrollLeft,
      inset: Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sys-space-inset-default')),
    };
  }, id);
  assert.ok(bounds, `missing category frame ${id}`);
  assert.ok(bounds.left > bounds.boardLeft && bounds.left < Math.min(bounds.boardRight, bounds.innerWidth), JSON.stringify(bounds));
  assert.ok(bounds.top > bounds.boardTop && bounds.top < Math.min(bounds.boardBottom, bounds.innerHeight), JSON.stringify(bounds));
  assert.ok(Math.abs(bounds.left - bounds.boardLeft - bounds.inset) < 1, JSON.stringify(bounds));
  assert.ok(Math.abs(bounds.top - bounds.boardTop - bounds.inset) < 1, JSON.stringify(bounds));
  assert.equal(bounds.scrollTop, 0);
  assert.equal(bounds.scrollLeft, 0);
}

test('(1) every tier tab selects its board and hides all other nodes', async (t) => {
  const page = await openPage(t);
  assert.equal(await page.getByRole('tab').count(), tierFiles.length);
  for (const [index, id] of tierIds.entries()) {
    assert.ok((await page.locator(`#tab-${id}`).innerText()).includes(tierFiles[index]));
    await page.locator(`#tab-${id}`).click();
    await assertSelected(page, id);
  }
});

test('(2) a third-tier address selects its tab on load', async (t) => {
  const page = await openPage(t, `#${tierIds[2]}`);
  await assertSelected(page, tierIds[2]);
});

test('(3) one real canvas board exists per tier file', async (t) => {
  const page = await openPage(t);
  assert.equal(await page.locator('.react-flow').count(), tierFiles.length);
  for (const file of tierFiles) assert.equal(await page.locator(`[data-tier-file="${file}"]`).count(), 1);
});

test('(4) the last Contents link selects its tier and jumps within 600 ms without native scrolling', async (t) => {
  const page = await openPage(t);
  const links = page.getByRole('navigation', { name: 'Contents', exact: true }).locator('a');
  const sections = page.locator('.category-section');
  assert.equal(await links.count(), await sections.count());
  const ids = await sections.evaluateAll((frames) => frames.map((frame) => frame.id));
  assert.deepEqual((await links.evaluateAll((anchors) => anchors.map((a) => a.getAttribute('href').slice(1)))).sort(), ids.sort());
  const last = links.last();
  const id = (await last.getAttribute('href')).slice(1);
  await last.click();
  await page.waitForTimeout(600);
  assert.equal(new URL(page.url()).hash, `#${id}`);
  await assertFrameInView(page, id);
  await assertSelected(page, id.split('--')[0]);
});

test('(4b) a native scroll into a clipped board pans the canvas, so the element stays in view', async (t) => {
  const primitives = tierIds.find((id) => id.includes('primitives'));
  const page = await openPage(t, `#${primitives}`);
  const card = page.locator(`#panel-${primitives} [data-figma-card]`).last();
  await card.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  const result = await card.evaluate((element) => {
    const board = element.closest('.react-flow');
    const rect = element.getBoundingClientRect();
    return { scroll: [board.scrollLeft, board.scrollTop], rect: [rect.left, rect.top, rect.right, rect.bottom], viewport: [innerWidth, innerHeight] };
  });
  assert.deepEqual(result.scroll, [0, 0], 'the clipped DOM keeps its scroll origin');
  assert.ok(result.rect[0] >= 0 && result.rect[1] >= 0 && result.rect[2] <= result.viewport[0] && result.rect[3] <= result.viewport[1],
    `the scrolled-to card is in the viewport: ${JSON.stringify(result)}`);
});
test('(4c) a reveal event brings a card into view from any pan, including above and left of it', async (t) => {
  const primitives = tierIds.find((id) => id.includes('primitives'));
  const page = await openPage(t, `#${primitives}`);
  const cards = page.locator(`#panel-${primitives} [data-figma-card]`);
  await cards.last().scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  const result = await cards.first().evaluate(async (element) => {
    const board = element.closest('.react-flow');
    const before = element.getBoundingClientRect().top;
    element.dispatchEvent(new CustomEvent('reveal', { bubbles: true }));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const rect = element.getBoundingClientRect();
    const frame = board.getBoundingClientRect();
    return { before, rect: [rect.left, rect.top, rect.right, rect.bottom], board: [frame.left, frame.top, frame.right, frame.bottom] };
  });
  assert.ok(result.before < result.board[1], `the first card starts above the board: ${JSON.stringify(result)}`);
  assert.ok(result.rect[0] >= result.board[0] && result.rect[1] >= result.board[1] && result.rect[2] <= result.board[2] && result.rect[3] <= result.board[3],
    `the revealed card is inside the board: ${JSON.stringify(result)}`);
});
test('(5) wheel pans vertically and horizontally, while Meta-wheel changes zoom', async (t) => {
  const page = await openPage(t);
  const board = page.locator('.tier-panel:not([data-inactive]) .react-flow');
  const article = board.locator('.tier-page');
  const rect = await board.boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  const start = await article.boundingBox();
  await page.mouse.wheel(0, 180);
  await page.waitForFunction((top) => document.querySelector('.tier-panel:not([data-inactive]) .tier-page').getBoundingClientRect().top < top, start.y);
  const vertical = await article.boundingBox();
  assert.ok(vertical.y < start.y);
  await page.mouse.wheel(180, 0);
  await page.waitForFunction((left) => document.querySelector('.tier-panel:not([data-inactive]) .tier-page').getBoundingClientRect().left < left, vertical.x);
  assert.ok((await article.boundingBox()).x < vertical.x);
  const zoom = await board.locator('.react-flow__viewport').evaluate((node) => new DOMMatrixReadOnly(getComputedStyle(node).transform).a);
  await page.keyboard.down('Meta');
  await page.mouse.wheel(0, -180);
  await page.waitForFunction((previous) => new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.tier-panel:not([data-inactive]) .react-flow__viewport')).transform).a !== previous, zoom);
  await page.keyboard.up('Meta');
  const changedZoom = await board.locator('.react-flow__viewport').evaluate((node) => new DOMMatrixReadOnly(getComputedStyle(node).transform).a);
  assert.notEqual(changedZoom, zoom);
  const link = page.getByRole('navigation', { name: 'Contents', exact: true }).locator(`a[href^="#${tierIds[0]}--"]`).last();
  const id = (await link.getAttribute('href')).slice(1);
  await link.click();
  await page.waitForTimeout(600);
  await assertFrameInView(page, id);
  assert.equal(await board.locator('.react-flow__viewport').evaluate((node) => new DOMMatrixReadOnly(getComputedStyle(node).transform).a), changedZoom);
});

test('(6) a category address selects its tier and jumps on load', async (t) => {
  const page = await openPage(t);
  const category = await page.locator(`[data-tier-file="${tierFiles.at(-1)}"] .category-title`).last().textContent();
  const id = `${tierIds.at(-1)}--${category.toLowerCase().replace(/[^a-z0-9]+/gu, '-')}`;
  await page.goto(`${server.url}#${id}`, { waitUntil: 'load' });
  await page.reload({ waitUntil: 'load' });
  // On load the jump waits for the board to initialise, which can take seconds
  // on a slow machine; the 600 ms bound in (4) and (7) is for an initialised board.
  await page.waitForFunction((categoryId) => {
    const frame = document.getElementById(categoryId);
    const board = frame?.closest('.react-flow');
    if (!frame || !board) return false;
    const inset = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sys-space-inset-default'));
    const rect = frame.getBoundingClientRect();
    const boardRect = board.getBoundingClientRect();
    return Math.abs(rect.left - boardRect.left - inset) < 1 && Math.abs(rect.top - boardRect.top - inset) < 1;
  }, id);
  await assertFrameInView(page, id);
  await assertSelected(page, tierIds.at(-1));
});

test('(7) back, forward, and hash changes restore category destinations', async (t) => {
  const page = await openPage(t);
  const links = page.getByRole('navigation', { name: 'Contents', exact: true }).locator('a');
  const firstId = (await links.first().getAttribute('href')).slice(1);
  const lastId = (await links.last().getAttribute('href')).slice(1);
  await links.last().click();
  await links.first().click();
  await page.goBack();
  await page.waitForTimeout(600);
  await assertFrameInView(page, lastId);
  await assertSelected(page, lastId.split('--')[0]);
  await page.goForward();
  await page.waitForTimeout(600);
  await assertFrameInView(page, firstId);
  await assertSelected(page, firstId.split('--')[0]);
  await page.evaluate((id) => { window.location.hash = id; }, lastId);
  await page.waitForTimeout(600);
  await assertFrameInView(page, lastId);
  await assertSelected(page, lastId.split('--')[0]);
});
