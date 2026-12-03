import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { serveStatic } from '../../scripts/behaviour-check/run-behaviours.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
let folder;
let viewer;
let browser;
let server;

async function buildRealViewer(directory) {
  const output = path.join(directory, 'viewer');
  const build = spawnSync(process.execPath, [
    path.join(root, 'viewer/build.mjs'),
    '--catalog', path.join(root, 'token_catalog'),
    '--generated', path.join(directory, 'generated/components'),
    '--out', output,
    '--now', '2026-11-26T00:00:00.000Z',
  ], { cwd: root, encoding: 'utf8' });
  assert.equal(build.status, 0, build.stderr || build.stdout);
  return output;
}

before(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'viewer-stale-banner-'));
  viewer = await buildRealViewer(folder);
});

after(async () => {
  await browser?.close();
  await server?.close();
  if (folder) await rm(folder, { recursive: true, force: true });
});

async function openPage(t) {
  server ??= await serveStatic(viewer);
  browser ??= await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: Object.fromEntries([['width', 1440], ['height', 900]]) });
  t.after(() => page.close());
  const requests = [];
  let release;
  const answer = new Promise((resolve) => { release = resolve; });
  await page.route('https://api.github.com/**', async (route) => {
    requests.push(route.request());
    const reply = await answer;
    if (reply === 'abort') await route.abort();
    else await route.fulfill(reply);
  });
  await page.goto(server.url, { waitUntil: 'load' });
  const commit = await page.locator('main[data-build-commit]').getAttribute('data-build-commit');
  assert.match(commit, /^[a-f0-9]{40}$/u);
  await page.waitForFunction(() => [...document.querySelectorAll('.react-flow__node')]
    .every((node) => node.style.visibility === 'visible'));
  assert.equal(await page.locator('[data-stale-banner]').count(), 0, 'no banner while the request is pending');
  const source = await page.locator('a[href^="https://github.com/"][href*="/blob/"]').first().getAttribute('href');
  const repository = new URL(source).pathname.split('/').slice(1, 3).join('/');
  return { page, commit, release, requests, repository };
}

async function assertLayout(page) {
  const measured = await page.evaluate(() => {
    const board = document.querySelector('.tier-panel:not([data-inactive]) .react-flow');
    const banner = document.querySelector('[data-stale-banner]');
    const tabs = document.querySelector('.tier-tabs');
    const rect = board.getBoundingClientRect();
    const bannerRect = banner.getBoundingClientRect();
    const shellRect = document.querySelector('main.viewer-shell').getBoundingClientRect();
    return {
      board: rect.toJSON(),
      coversPoints: [450, 500].every((vertical) => board.contains(document.elementFromPoint(720, vertical))),
      noScroll: document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight
        && document.body.scrollWidth <= innerWidth && document.body.scrollHeight <= innerHeight,
      aboveTabs: bannerRect.bottom <= tabs.getBoundingClientRect().top,
      fullWidth: bannerRect.left === shellRect.left && bannerRect.right === shellRect.right,
    };
  });
  assert.equal(measured.coversPoints, true, JSON.stringify(measured));
  assert.equal(measured.noScroll, true, JSON.stringify(measured));
  assert.equal(measured.aboveTabs, true, JSON.stringify(measured));
  assert.equal(measured.fullWidth, true, JSON.stringify(measured));
}

test('(a) static HTML identifies its build and has no freshness banner', async () => {
  const html = await readFile(path.join(viewer, 'index.html'), 'utf8');
  assert.match(html, /<main\b[^>]*data-build-commit="[a-f0-9]{40}"/u);
  assert.doesNotMatch(html, /data-stale-banner/u);
});

for (const scenario of ['equal', 'different', 'abort', 'http-error']) {
  test(`freshness: ${scenario}; unauthenticated main request and stable layout`, async (t) => {
    const { page, commit, release, requests, repository } = await openPage(t);
    const mainCommit = `${commit[0] === 'a' ? 'b' : 'a'}${commit.slice(1)}`;
    const finished = scenario === 'abort'
      ? page.waitForEvent('requestfailed', (request) => request.url().startsWith('https://api.github.com/'))
      : page.waitForResponse((response) => response.url().startsWith('https://api.github.com/'));
    release(scenario === 'abort' ? 'abort' : {
      status: scenario === 'http-error' ? 500 : 200,
      contentType: 'text/plain',
      body: `  ${scenario === 'equal' ? commit : mainCommit}\n`,
    });
    await finished;
    if (scenario === 'equal') {
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.locator('[data-stale-banner]').count(), 0);
    } else {
      const state = scenario === 'different' ? 'stale' : 'unknown';
      const banner = page.locator(`[role="status"][data-stale-banner="${state}"]`);
      await banner.waitFor({ state: 'visible' });
      const message = await banner.innerText();
      assert.ok(message.includes(commit.slice(0, 7)), message);
      if (scenario === 'different') {
        assert.match(message, /stale/iu);
        assert.ok(message.indexOf(commit.slice(0, 7)) < message.indexOf(mainCommit.slice(0, 7)), message);
      } else {
        assert.match(message, /freshness.*unknown/iu);
        assert.match(message, /check.*repository.*latest Workers build/iu);
        assert.match(message, scenario === 'abort' ? /GitHub did not answer/iu : /status 500/iu);
      }
      await assertLayout(page);
    }
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url(), `https://api.github.com/repos/${repository}/commits/main`);
    const headers = await requests[0].allHeaders();
    assert.equal(headers.authorization, undefined);
    assert.equal(headers.accept, 'application/vnd.github.sha');
  });
}
