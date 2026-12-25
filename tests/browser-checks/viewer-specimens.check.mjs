import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { serveStatic } from '../../scripts/behaviour-check/run-behaviours.mjs';
import { answerForGithub } from '../../viewer/check-viewer.mjs';
import { readManifest } from '../../scripts/figma-reference/manifest.mjs';
import { materialPreset, materialRecipe } from '../../src/material-preset.mjs';
import { tonalButtonInkRecipe } from '../../src/tier-3/control-preset.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const glyphManifest = JSON.parse(await readFile(path.join(root, 'assets/icons/manifest.json'), 'utf8'));
const tierOneManifest = await readManifest('tier-1');
const tierOneFamilies = tierOneManifest.categories.flatMap((category) => category.families);
const glyphFigmaFamily = tierOneFamilies.find((family) => family.name === 'Glyph / Default + Comfortable');
const tierOneCards = (family) => family.items.flatMap((item) => item.kind === 'line' ? item.cards : item.kind === 'card' ? [item.card] : []);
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
const tierFiles = (await readdir(path.join(root, 'token_catalog'))).filter((f) => /^0.*\.tokens\.json$/u.test(f)).sort();
for (const file of tierFiles) {
  visit(JSON.parse(await readFile(path.join(root, 'token_catalog', file), 'utf8')), [], file);
}
function resolved(token) {
  const seen = new Set();
  while (typeof token.raw === 'string' && /^\{[^{}]+\}$/u.test(token.raw)) {
    const target = token.raw.slice(1, -1);
    assert.ok(!seen.has(target), `cyclic alias: ${token.path} → ${target}`);
    seen.add(target);
    const next = tokens.find((t) => t.path === target);
    assert.ok(next, `unresolved alias: ${token.path} → ${target}`);
    token = next;
  }
  return token;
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
  await answerForGithub(page);
  await page.goto(server.url, { waitUntil: 'load' });
  await page.waitForFunction(() => [...document.querySelectorAll('.react-flow__node')].every((n) => n.style.visibility === 'visible'));
  return page;
}
test('viewer hydrates its server-rendered spring curves without errors', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await answerForGithub(page);
  const errors = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(server.url, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => [...document.querySelectorAll('.react-flow__node')].every(node => node.style.visibility === 'visible'));
  assert.ok(await page.locator('[data-specimen="spring"] path').count() > 0);
  assert.deepEqual(errors, []);
});
const properties = { gap: 'gap', radius: 'borderTopLeftRadius', size: 'inlineSize', border: 'strokeWidth', opacity: 'opacity', 'font-size': 'fontSize', blur: 'backdropFilter', duration: 'animationDuration' };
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
      const drawing = specimen.matches('[data-specimen-drawing], [data-specimen-mark]')
        ? specimen
        : specimen.querySelector('[data-specimen-drawing], [data-specimen-mark]');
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

const primitivesPanel = '#panel-tier-01-primitives-tokens-json';
async function assembledPage(t) {
  const page = await open(t);
  await page.locator('#tab-tier-01-primitives-tokens-json').click();
  return page;
}
test('FC-1d (c) button rest-mix opacity equals its resolved catalog value through its own variable', async (t) => {
  const token = tokens.find((token) => token.path === 'primitives.shared.surface.button.rest-mix');
  const target = resolved(token);
  const page = await assembledPage(t);
  const specimen = page.locator(`${primitivesPanel} [data-specimen="opacity"][data-token-path="${token.path}"]`);
  assert.equal(await specimen.count(), 1);
  const variable = `--${token.path.replaceAll('.', '-')}`;
  assert.equal(await specimen.getAttribute('data-specimen-var'), variable);
  const drawing = specimen.locator('[data-specimen-drawing]');
  assert.equal(await drawing.count(), 1);
  assert.equal(await drawing.evaluate((element) => getComputedStyle(element).opacity), String(target.raw));
  assert.equal(await drawing.evaluate((element) => element.style.opacity), `var(${variable})`);
  assert.equal(await specimen.locator('code').textContent(), String(target.raw));
});

test('FC-1d (d) cloud underlay stack square reads its own variable and matches its probe', async (t) => {
  const token = tokens.find((token) => token.path === 'primitives.shared.cloud.underlay');
  const page = await assembledPage(t);
  const specimen = page.locator(`${primitivesPanel} [data-specimen="stack"][data-token-path="${token.path}"]`);
  assert.equal(await specimen.count(), 1);
  const variable = `--${token.path.replaceAll('.', '-')}`;
  assert.equal(await specimen.getAttribute('data-specimen-var'), variable);
  const drawing = specimen.locator('.specimen-square[data-specimen-drawing]');
  assert.equal(await drawing.count(), 1);
  const actual = await drawing.evaluate((element, variable) => {
    const probe = document.createElement('div');
    probe.style.zIndex = `var(${variable})`;
    element.parentElement.append(probe);
    const result = [getComputedStyle(element).zIndex, getComputedStyle(probe).zIndex, element.style.zIndex];
    probe.remove();
    return result;
  }, variable);
  assert.equal(actual[0], actual[1]);
  assert.equal(actual[1], String(resolved(token).raw));
  assert.equal(actual[2], `var(${variable})`);
});

test('FC-1d (e) every specimen stays inside its card on every visible tier', async (t) => {
  const page = await open(t);
  const tabs = await page.locator('[role="tab"]').evaluateAll((nodes) => nodes.map((node) => ({ id: node.id, panel: node.getAttribute('aria-controls') })));
  const tokenFiles = new Set(tokens.map((token) => token.file));
  assert.deepEqual(tierFiles.filter((file) => !tokenFiles.has(file)), ['04-patterns.tokens.json', '06-regions.tokens.json']);
  assert.equal(tabs.length, tierFiles.length + 1, 'includes every tier without tokens, and the built recipe cards');
  for (const tab of tabs) {
    await page.locator(`#${tab.id}`).click();
    const specimens = page.locator(`#${tab.panel} [data-specimen]`);
    const overflow = await specimens.evaluateAll((nodes) => nodes.flatMap((node) => {
      const box = node.getBoundingClientRect(), card = node.closest('.state-card').getBoundingClientRect();
      return box.left < card.left - 0.1 || box.top < card.top - 0.1 || box.right > card.right + 0.1 || box.bottom > card.bottom + 0.1
        ? [{ path: node.dataset.tokenPath, kind: node.dataset.specimen, box: box.toJSON(), card: card.toJSON() }] : [];
    }));
    assert.deepEqual(overflow, [], tab.panel);
  }
});

async function paintProbe(locator, property, expression, pseudo) {
  assert.equal(await locator.count(), 1, 'one assembled specimen');
  return locator.evaluate((element, { property, expression, pseudo }) => {
    const probe = document.createElement('div');
    probe.style[property] = expression;
    element.append(probe);
    const result = [getComputedStyle(element, pseudo)[property], getComputedStyle(probe)[property]];
    probe.remove();
    return result;
  }, { property, expression, pseudo });
}
test('raised material shadows can extend past the Figma specimen bed without opening other viewports', async (t) => {
  const page = await assembledPage(t);
  const specimens = page.locator(`${primitivesPanel} [data-specimen="material"]`);
  const surfaces = await specimens.evaluateAll((nodes) => nodes.map((node) => {
    const clipped = [];
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      if (getComputedStyle(parent).overflow !== 'visible') clipped.push(parent.className);
      if (parent.matches('.state-card')) break;
    }
    return { texture: node.dataset.texture, clipped, shadow: getComputedStyle(node).boxShadow };
  }));
  for (const texture of ['plain', 'graph', 'glass']) {
    assert.ok(surfaces.some((surface) => surface.texture === texture), texture);
  }
  for (const { texture, clipped, shadow } of surfaces) {
    assert.notEqual(shadow, 'none', texture);
    assert.deepEqual(clipped, [], texture);
  }
  const token = page.locator(`${primitivesPanel} [data-preview="specimen"] .live-component`).first();
  assert.equal(await token.evaluate((node) => getComputedStyle(node).overflow), 'hidden');
});

test('FC-1c (e) Glass uses blur and Reduced uses the recipe fallback fill without blur', async (t) => {
  const page = await assembledPage(t);
  const glass = page.locator(`${primitivesPanel} [data-specimen="material"][data-texture="glass"]:not([data-reduced])`);
  const reduced = page.locator(`${primitivesPanel} [data-specimen="material"][data-texture="glass"][data-reduced]`);
  assert.equal(await glass.count(), 1);
  assert.equal(await reduced.count(), 1);
  assert.match(await glass.evaluate((el) => getComputedStyle(el).backdropFilter), /blur\(/u);
  assert.equal(await reduced.evaluate((el) => getComputedStyle(el).backdropFilter), 'none');
  const [actual, expected] = await paintProbe(reduced, 'backgroundColor', materialRecipe.variants.texture.glass['@media (prefers-reduced-transparency: reduce)'].backgroundColor);
  assert.equal(actual, expected);
  // The reduced-transparency fill must be visible: its alpha is above zero.
  const channels = expected.match(/[\d.]+/gu).map(Number);
  const alpha = channels.length > 3 ? channels[3] : 1;
  assert.ok(alpha > 0, `reduced fill ${expected} is transparent`);
});
test('FC-1c (f) Graph uses the recipe dots and catalog pitch on both axes', async (t) => {
  const page = await assembledPage(t);
  const graphFamily = tierOneFamilies.find((family) => family.name === 'Surface finish / Graph');
  const graphCard = tierOneCards(graphFamily).find(({ key }) => key === 'Finish=Graph, Transparency=Standard');
  const graph = page.locator(`${primitivesPanel} [data-figma-card="${graphCard.id}"] [data-specimen="material"][data-texture="graph"]`);
  assert.equal(await graph.count(), 1);
  assert.match(await graph.evaluate((el) => getComputedStyle(el).backgroundImage), /radial-gradient/u);
  const pitch = '--caelos-material-graph-pitch';
  const [actual, expected] = await paintProbe(graph, 'backgroundSize', `var(${pitch}) var(${pitch})`);
  assert.equal(actual, expected);
  assert.notEqual(expected, 'auto');
  assert.match(await graph.textContent(), /Quiet canvas · Readable content/u);
});
test('FC-1c (g) Cloud Rest, Hover and Focus wash opacities match catalog probes', async (t) => {
  const page = await assembledPage(t);
  const actual = {};
  for (const state of ['rest', 'hover', 'focus']) {
    const cloud = page.locator(`${primitivesPanel} [data-specimen="cloud"][data-state="${state}"]`);
    const variable = `--caelos-material-cloud-wash-${state}`;
    const [painted, expected] = await paintProbe(cloud, 'opacity', `var(${variable})`, '::before');
    assert.equal(painted, expected, state);
    assert.equal(expected, materialPreset.globalCss[':root, [data-theme="dark"]'][variable], state);
    actual[state] = painted;
  }
  const vars = materialPreset.globalCss[':root, [data-theme="dark"]'];
  if (vars['--caelos-material-cloud-wash-rest'] !== vars['--caelos-material-cloud-wash-hover']) assert.notEqual(actual.rest, actual.hover);
  assert.notEqual(actual.rest, actual.focus);
});
test('FC-1c (h) tonal Focus study uses the exported glow and blue ink, distinct from Rest', async (t) => {
  const page = await assembledPage(t);
  const focus = page.locator(`${primitivesPanel} [data-specimen="focus"][data-state="focus"]`);
  const rest = page.locator(`${primitivesPanel} [data-specimen="focus"][data-state="rest"]`);
  const engaged = Object.entries(tonalButtonInkRecipe.base).find(([selector]) => selector.startsWith('&:is(:hover, :focus-visible)'))[1];
  const [painted, expected] = await paintProbe(focus, 'boxShadow', engaged.boxShadow);
  assert.notEqual(painted, 'none');
  assert.equal(painted, expected);
  assert.notEqual(await rest.evaluate((el) => getComputedStyle(el).boxShadow), painted);
  const glowInk = engaged.boxShadow.slice(engaged.boxShadow.indexOf('color-mix('));
  const [, expectedInk] = await paintProbe(focus, 'color', glowInk);
  assert.ok(painted.includes(expectedInk), `${painted} must contain ${expectedInk}`);
  const glow = await focus.evaluate((element, ink) => {
    const tile = element.closest('.assembled-ground');
    const ground = getComputedStyle(tile);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    context.fillStyle = ink;
    context.fillRect(0, 0, 1, 1);
    const alpha = context.getImageData(0, 0, 1, 1).data[3];
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = ground.backgroundColor;
    context.fillRect(0, 0, 1, 1);
    const background = [...context.getImageData(0, 0, 1, 1).data];
    context.fillStyle = ink;
    context.fillRect(0, 0, 1, 1);
    return { alpha, background, composite: [...context.getImageData(0, 0, 1, 1).data], image: ground.backgroundImage };
  }, expectedInk);
  assert.ok(glow.alpha > 0, `transparent focus glow: ${expectedInk}`);
  assert.equal(glow.image, 'none', 'focus glow is rendered over the plain tile');
  assert.notDeepEqual(glow.composite, glow.background, 'glow changes the tile colour');
  const [ink, expectedForeground] = await paintProbe(focus, 'color', engaged.color);
  assert.equal(ink, expectedForeground);
  assert.notEqual(await rest.evaluate((el) => getComputedStyle(el).color), ink);
  assert.equal(await focus.textContent(), 'Model settings');
});
test('FC-1c (i) semantic light panel scopes material variables and plain finish', async (t) => {
  const page = await open(t);
  const darkVars = materialPreset.globalCss[':root, [data-theme="dark"]'];
  const lightVars = materialPreset.globalCss['[data-theme="light"]'];
  const variable = darkVars['--caelos-material-body'] !== lightVars['--caelos-material-body']
    ? '--caelos-material-body' : Object.keys(lightVars).find((key) => lightVars[key] !== darkVars[key]);
  assert.ok(variable, 'a material variable differs by theme');
  t.diagnostic(`Theme comparison: ${variable}`);
  const paints = [];
  for (const theme of ['dark', 'light']) {
    const id = `tier-00-semantic-${theme}-tokens-json`;
    await page.locator(`#tab-${id}`).click();
    const panel = page.locator(`#panel-${id}`);
    if (theme === 'light') assert.equal(await panel.getAttribute('data-theme'), 'light');
    const plain = panel.locator('[data-specimen="material"][data-texture="plain"]');
    const [painted, expected] = await paintProbe(plain, 'backgroundColor', `var(${variable})`);
    assert.equal(painted, expected, theme);
    paints.push(painted);
  }
  assert.notEqual(paints[0], paints[1]);
});
async function assertUniformFamilyRows(page, families) {
  const layouts = await families.evaluateAll((nodes) => nodes.map((family) => {
    const grid = family.querySelector('.state-cards');
    const cards = [...grid.querySelectorAll('.state-card')].map((card) => {
      const bounds = card.getBoundingClientRect();
      return { top: Math.round(bounds.top), extent: bounds.width };
    });
    const rows = new Map();
    for (const card of cards) rows.set(card.top, (rows.get(card.top) ?? 0) + 1);
    return {
      family: family.dataset.family,
      widths: cards.map((card) => card.extent),
      capacity: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
      rows: [...rows.values()],
    };
  }));
  assert.ok(layouts.length > 0, 'must exercise families');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways page scroll');
  for (const layout of layouts) {
    assert.ok(Math.max(...layout.widths) - Math.min(...layout.widths) <= 1, `${layout.family}: uniform card widths`);
    for (const count of layout.rows.slice(0, -1)) assert.equal(count, layout.capacity, `${layout.family}: full non-final row`);
  }
  return layouts;
}

test('FC-1c (j) every assembled specimen stays in its card with uniform widths and full non-final lines', async (t) => {
  const page = await assembledPage(t);
  const specimens = page.locator('[data-preview="assembled"] [data-specimen]');
  assert.ok(await specimens.count() > 0);
  const overflow = await specimens.evaluateAll((nodes) => nodes.flatMap((node) => {
    const box = node.getBoundingClientRect(), card = node.closest('.state-card').getBoundingClientRect();
    return box.left < card.left - 0.1 || box.top < card.top - 0.1 || box.right > card.right + 0.1 || box.bottom > card.bottom + 0.1
      ? [{ kind: node.dataset.specimen, box: box.toJSON(), card: card.toJSON() }] : [];
  }));
  assert.deepEqual(overflow, []);
  const layouts = await assertUniformFamilyRows(page,
    page.locator(`${primitivesPanel} .family-row`).filter({ has: page.locator('[data-specimen="material"]') }));
  t.diagnostic(`Uniform surface rows: ${JSON.stringify(layouts)}`);
  const surfaces = await page.locator('.family-row').filter({ has: page.locator('[data-specimen="material"]') })
    .evaluateAll((rows) => rows.map((row) => ({ tier: row.closest('.tier-panel').id, height: row.offsetHeight })));
  t.diagnostic(`Surface finish row heights (layout px): ${JSON.stringify(surfaces)}`);
  const reads = await page.locator('[data-preview="assembled"]').evaluateAll((cards) => cards.map((card) => ({
    tier: card.closest('.tier-panel').id,
    family: card.closest('.family-row').dataset.figmaFamily ?? card.closest('.family-row').querySelector('h3')?.textContent,
    card: card.dataset.stateCard,
    reads: card.querySelectorAll('[aria-label="Reads"] li').length,
  })));
  t.diagnostic(`Reads counts: ${JSON.stringify(reads)}`);
});

test('FC-1c.1 (e) assembled grounds use the plain token-specimen tile', async (t) => {
  const page = await assembledPage(t);
  const tokenTile = await page.locator(`${primitivesPanel} [data-preview="specimen"] .live-component`).first()
    .evaluate((element) => getComputedStyle(element).backgroundColor);
  const grounds = await page.locator('.assembled-ground').evaluateAll((elements) => elements.map((element) => {
    const style = getComputedStyle(element);
    return { image: style.backgroundImage, colour: style.backgroundColor };
  }));
  assert.ok(grounds.length > 0);
  for (const ground of grounds) {
    assert.equal(ground.image, 'none');
    assert.equal(ground.colour, tokenTile);
  }
});

const glyphFamily = `${primitivesPanel} [data-figma-family="${glyphFigmaFamily.name}"]`;
async function glyphPage(t) {
  const page = await assembledPage(t);
  assert.equal(await page.locator(glyphFamily).count(), 1, 'glyph family exists');
  return page;
}
function glyphSelector(glyph, profile) {
  const card = tierOneCards(glyphFigmaFamily).find(({ key }) => key === `Glyph=${glyph}`);
  assert.ok(card, `${glyph} exists in the Tier 1 Figma manifest`);
  return `${glyphFamily} [data-figma-card="${card.id}"] [data-specimen="glyph"][data-profile="${profile}"]`;
}
test('FC-3b (g h i n) Plus frame, ink and distinct stroke weights equal token probes', async (t) => {
  const page = await glyphPage(t);
  const plus = glyphManifest.find(({ glyph }) => glyph === 'Plus');
  for (const profile of ['default', 'comfortable']) {
    const framePath = profile === 'default' ? 'primitives.shared.icon.size' : 'base.space.px-24';
    const strokePath = `primitives.shared.icon.stroke-weight.${profile}`;
    const variable = (path) => `--${path.replaceAll('.', '-')}`;
    const actual = await page.locator(glyphSelector(plus.glyph, profile)).evaluate((drawing, variables) => {
      const svg = drawing.querySelector('svg');
      const probe = document.createElement('div');
      probe.style.inlineSize = `var(${variables.frame})`;
      probe.style.color = `var(${variables.ink})`;
      probe.style.strokeWidth = `var(${variables.stroke})`;
      document.body.append(probe);
      const computed = getComputedStyle(svg), target = getComputedStyle(probe);
      const result = { frame: getComputedStyle(drawing).inlineSize, probeFrame: target.inlineSize, ink: computed.color, probeInk: target.color, stroke: computed.strokeWidth, probeStroke: target.strokeWidth };
      probe.remove();
      return result;
    }, { frame: variable(framePath), ink: variable('primitives.shared.icon.ink'), stroke: variable(strokePath) });
    assert.equal(actual.frame, `${plus[profile].frame[0]}px`);
    assert.equal(actual.frame, actual.probeFrame);
    assert.equal(actual.ink, actual.probeInk);
    assert.equal(actual.stroke, actual.probeStroke);
    const expected = resolved(tokens.find(({ path }) => path === strokePath)).raw;
    assert.equal(actual.stroke, `${expected.value}${expected.unit}`);
    assert.equal(actual.stroke, profile === 'default' ? '1.667px' : '2px');
  }
});
test('FC-3b (j) Plus Default painted path union matches manifest art within 0.05 px', async (t) => {
  const page = await glyphPage(t);
  const plus = glyphManifest.find(({ glyph }) => glyph === 'Plus');
  const painted = await page.locator(`${glyphSelector(plus.glyph, 'default')} svg`).evaluate((svg) => {
    const points = [...svg.querySelectorAll('path')].flatMap((path) => {
      const box = path.getBBox(), matrix = path.getCTM();
      return [new DOMPoint(box.x, box.y), new DOMPoint(box.x + box.width, box.y + box.height)].map((point) => point.matrixTransform(matrix));
    });
    const stroke = parseFloat(getComputedStyle(svg).strokeWidth);
    return ['x', 'y'].map((axis) => Math.max(...points.map((p) => p[axis])) - Math.min(...points.map((p) => p[axis])) + stroke);
  });
  painted.forEach((extent, axis) => assert.ok(Math.abs(extent - plus.default.art[axis]) <= 0.05, `${extent} vs ${plus.default.art[axis]}`));
});
test('FC-3b (k) intrinsic Dot frame comes from manifest data', async (t) => {
  const page = await glyphPage(t);
  const dot = glyphManifest.find(({ glyph }) => glyph === 'Dot');
  for (const profile of ['default', 'comfortable']) {
    const actual = await page.locator(glyphSelector(dot.glyph, profile)).evaluate((node) => parseFloat(getComputedStyle(node).inlineSize));
    assert.ok(Math.abs(actual - dot[profile].frame[0]) < 0.02, `${actual} vs ${dot[profile].frame[0]}`);
  }
});
test('FC-3b (o) every SVG receives a profile stroke token, never the browser default', async (t) => {
  const page = await glyphPage(t);
  const strokes = await page.locator(`${glyphFamily} [data-specimen="glyph"]`).evaluateAll((drawings) => drawings.map((drawing) => ({ profile: drawing.dataset.profile, stroke: getComputedStyle(drawing.querySelector('svg')).strokeWidth })));
  assert.ok(strokes.length > 0);
  for (const { profile, stroke } of strokes) {
    assert.notEqual(stroke, '1px');
    const expected = resolved(tokens.find(({ path }) => path === `primitives.shared.icon.stroke-weight.${profile}`)).raw;
    assert.equal(stroke, `${expected.value}${expected.unit}`);
  }
  assert.equal(new Set(strokes.map(({ stroke }) => stroke)).size, 2);
});
test('FC-3b (l m) drawings and text fit their cards with uniform widths and full non-final lines', async (t) => {
  const page = await glyphPage(t);
  const result = await page.locator(`${glyphFamily} .state-card`).evaluateAll((cards) => cards.map((card) => {
    const bounds = card.getBoundingClientRect();
    const overflow = [...card.querySelectorAll('[data-specimen="glyph"], .glyph-content figcaption, .glyph-content small')].filter((node) => {
      const rect = node.getBoundingClientRect();
      return rect.left < bounds.left || rect.right > bounds.right || rect.top < bounds.top || rect.bottom > bounds.bottom;
    }).map((node) => node.textContent);
    return { glyph: card.dataset.stateCard, top: card.offsetTop, extent: bounds.width, overflow };
  }));
  assert.ok(result.length > 0);
  for (const card of result) assert.deepEqual(card.overflow, [], `${card.glyph}: card ${card.extent}px`);
  const layouts = await assertUniformFamilyRows(page, page.locator(glyphFamily));
  t.diagnostic(`${result.length} glyph cards; ${JSON.stringify(layouts)}; no drawing/text overflow or sideways page scroll`);
});
test('FC-3d (a) each glyph card shows its profiles side by side, in manifest order', async (t) => {
  const page = await glyphPage(t);
  const result = await page.locator(`${glyphFamily} .state-card`).evaluateAll((cards) => cards.map((card) => ({
    glyph: card.dataset.stateCard,
    figures: [...card.querySelectorAll('figure[data-glyph-profile]')].map((figure) => {
      const rect = figure.getBoundingClientRect();
      return { profile: figure.dataset.glyphProfile, top: rect.top, left: rect.left, right: rect.right };
    }),
  })));
  assert.ok(result.length > 5);
  for (const { glyph, figures } of result) {
    assert.ok(figures.length > 1, glyph);
    for (let index = 1; index < figures.length; index++) {
      assert.ok(Math.abs(figures[index].top - figures[0].top) < 1, `${glyph} ${figures[index].profile}: not on the first figure's row`);
      assert.ok(figures[index].left >= figures[index - 1].right, `${glyph} ${figures[index].profile}: not to the right of ${figures[index - 1].profile}`);
    }
  }
  t.diagnostic(`${result.length} glyph cards with profiles in one row`);
});
test('FC-3d (b) profile captions break only between words', async (t) => {
  const page = await glyphPage(t);
  const captions = await page.locator(`${glyphFamily} figure[data-glyph-profile] figcaption`).evaluateAll((nodes) => nodes.map((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return { text: node.textContent, lines: new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size, words: node.textContent.trim().split(/\s+/u).length };
  }));
  assert.ok(captions.length > 5);
  for (const caption of captions) assert.ok(caption.lines <= caption.words, `${caption.text}: ${caption.lines} lines for ${caption.words} words`);
});
