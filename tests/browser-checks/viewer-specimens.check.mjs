import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { serveStatic } from '../../scripts/behaviour-check/run-behaviours.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { outputFiles } = await require('esbuild').build({ entryPoints: [path.join(root, 'viewer/src/specimenKind.ts')], bundle: true, platform: 'node', format: 'esm', write: false });
const { specimenKind } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
const tokens = [];
function visit(node, segments, file) {
  if (!node || typeof node !== 'object') return;
  if ('$value' in node) tokens.push({ path: segments.join('.'), type: node.$type, raw: node.$value, file });
  else for (const [key, child] of Object.entries(node)) if (!key.startsWith('$')) visit(child, [...segments, key], file);
}
for (const file of (await readdir(path.join(root, 'token_catalog'))).filter((f) => /^0.*\.tokens\.json$/u.test(f)).sort()) {
  visit(JSON.parse(await readFile(path.join(root, 'token_catalog', file), 'utf8')), [], file);
}
function resolved(token) {
  return typeof token.raw === 'string' && /^\{.*\}$/u.test(token.raw)
    ? resolved(tokens.find((t) => t.path === token.raw.slice(1, -1))) : token;
}
let folder, browser, server;
before(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'viewer-specimens-'));
  const build = spawnSync(process.execPath, [path.join(root, 'viewer/build.mjs'), '--generated', path.join(folder, 'generated'), '--out', path.join(folder, 'viewer')], { cwd: root, encoding: 'utf8' });
  assert.equal(build.status, 0, build.stderr || build.stdout);
  server = await serveStatic(path.join(folder, 'viewer'));
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser?.close();
  await server?.close();
  if (folder) await rm(folder, { recursive: true, force: true });
});
async function open(t) {
  const page = await browser.newPage({ viewport: Object.fromEntries([['width', 1440], ['height', 900]]) });
  t.after(() => page.close());
  await page.goto(server.url, { waitUntil: 'load' });
  await page.waitForFunction(() => [...document.querySelectorAll('.react-flow__node')].every((n) => n.style.visibility === 'visible'));
  return page;
}
const properties = { gap: 'gap', radius: 'borderTopLeftRadius', size: 'inlineSize', border: 'borderTopWidth', opacity: 'opacity', 'font-size': 'fontSize', blur: 'backdropFilter', duration: 'animationDuration' };
for (const [kind, property] of Object.entries(properties)) {
  test(`FC-1b ${kind}: catalog value equals specimen and var probe, differs from control`, async (t) => {
    const token = tokens.find((token) => token.path.startsWith('base.') && specimenKind(token) === kind && ![0, 1].includes(token.raw?.value ?? token.raw));
    assert.ok(token, `missing non-default ${kind}`);
    const raw = token.raw;
    let expected = typeof raw === 'object' ? `${raw.value}${raw.unit}` : String(raw);
    if (kind === 'duration') expected = `${raw.unit === 'ms' ? raw.value / 1000 : raw.value}s`;
    if (kind === 'blur') expected = `blur(${expected})`;
    const page = await open(t);
    const selector = `[data-specimen="${kind}"][data-token-path="${token.path}"]`;
    assert.equal(await page.locator(selector).count(), 1, selector);
    const actual = await page.locator(selector).evaluate((specimen, { property, kind }) => {
      const variable = specimen.dataset.specimenVar;
      const drawing = specimen.matches('[data-specimen-drawing]') ? specimen : specimen.querySelector('[data-specimen-drawing]');
      const probe = document.createElement('div');
      const control = document.createElement('div');
      // Same context, with the variable as the sole difference.
      for (const element of [probe, control]) {
        element.style.borderStyle = 'solid';
        document.body.append(element);
      }
      probe.style[property] = kind === 'blur' ? `blur(var(${variable}))` : `var(${variable})`;
      const result = [getComputedStyle(drawing)[property], getComputedStyle(probe)[property], getComputedStyle(control)[property]];
      probe.remove(); control.remove();
      return result;
    }, { property, kind });
    assert.equal(actual[0], expected, token.path);
    assert.equal(actual[1], expected, 'probe');
    assert.ok(actual[1]);
    assert.notEqual(actual[2], expected, 'control');
    if (kind === 'size') {
      const clipped = await page.locator(selector).evaluate((node) => {
        const viewport = node.querySelector('.specimen-viewport');
        return viewport.firstElementChild.offsetWidth > viewport.clientWidth;
      });
      assert.equal(await page.locator(selector).getByText('clipped', { exact: true }).count(), Number(clipped));
    }
  });
}
test('FC-1b light semantic gap reads its resolved base value', async (t) => {
  const token = tokens.find((token) => token.file.includes('semantic.light') && token.path.startsWith('sys.space.'));
  const target = resolved(token);
  const page = await open(t);
  const id = `tier-${token.file.replace(/[^a-z0-9]+/giu, '-')}`;
  await page.locator(`#tab-${id}`).click();
  const drawing = page.locator(`#panel-${id} [data-token-path="${token.path}"][data-specimen] [data-specimen-drawing]`);
  assert.equal(await drawing.count(), 1);
  assert.equal(await drawing.evaluate((el) => getComputedStyle(el).gap), `${target.raw.value}${target.raw.unit}`);
});
test('FC-1b a light semantic colour paints its light base, not the dark :root value', async (t) => {
  const token = tokens.find((token) => token.file.includes('semantic.light') && token.type === 'color'
    && resolved(token).path !== resolved(tokens.find((dark) => dark.file.includes('semantic.dark') && dark.path === token.path) ?? token).path);
  assert.ok(token, 'no light colour token whose base differs from dark');
  const page = await open(t);
  const id = `tier-${token.file.replace(/[^a-z0-9]+/giu, '-')}`;
  await page.locator(`#tab-${id}`).click();
  const swatch = page.locator(`#panel-${id} [data-specimen][data-token-path="${token.path}"] [data-swatch]`);
  assert.equal(await swatch.count(), 1);
  const [painted, light, dark] = await swatch.evaluate((el, [lightVar, darkVar]) => {
    const probe = (value) => { const node = document.createElement('div'); node.style.background = value; document.body.append(node); const out = getComputedStyle(node).backgroundColor; node.remove(); return out; };
    return [getComputedStyle(el).backgroundColor, probe(`var(${lightVar})`), probe(`var(${darkVar})`)];
  }, [`--${resolved(token).path.replaceAll('.', '-')}`, `--${token.path.replaceAll('.', '-')}`]);
  assert.equal(painted, light);
  assert.notEqual(painted, dark);
});
test('FC-1b easing plots encode catalog control points and every specimen stays inside its card', async (t) => {
  const page = await open(t);
  const plots = await page.locator('[data-specimen="easing"]').evaluateAll((nodes) => nodes.map((node) => ({ path: node.dataset.tokenPath, points: node.querySelector('svg')?.dataset.controlPoints, curve: node.querySelector('path')?.getAttribute('d') })));
  assert.ok(plots.length > 0);
  for (const plot of plots) {
    const points = resolved(tokens.find((token) => token.path === plot.path)).raw;
    assert.deepEqual(JSON.parse(plot.points), points, plot.path);
    assert.equal(plot.curve, `M 0 1 C ${points[0]} ${1 - points[1]} ${points[2]} ${1 - points[3]} 1 0`);
  }
  const overflow = await page.locator('[data-specimen]').evaluateAll((nodes) => nodes.flatMap((node) => {
    const box = node.getBoundingClientRect(), card = node.closest('.state-card').getBoundingClientRect();
    return box.left < card.left - 0.1 || box.top < card.top - 0.1 || box.right > card.right + 0.1 || box.bottom > card.bottom + 0.1 ? [{ path: node.dataset.tokenPath, box: box.toJSON(), card: card.toJSON() }] : [];
  }));
  assert.deepEqual(overflow, []);
});
test('FC-1b reduced motion stops duration and easing dots at the end', async (t) => {
  const page = await open(t);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const dots = await page.locator('.specimen-motion-dot').evaluateAll((nodes) => nodes.map((node) => ({ animation: getComputedStyle(node).animationName, left: node.offsetLeft, track: node.parentElement.clientWidth, width: node.offsetWidth })));
  assert.ok(dots.length > 0);
  for (const dot of dots) { assert.equal(dot.animation, 'none'); assert.equal(dot.left + dot.width, dot.track); }
});
