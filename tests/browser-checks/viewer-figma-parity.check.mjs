// Tier 0 against its Figma clean page (snapshot viewer/figma/tier-0.json): the organization
// and the words. Geometry is compared by done-proof against the generated reference page
// (scripts/figma-reference/checks.mjs); this check covers what that comparison cannot:
// membership, order, and the text of every block, including the collapsed ones.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readManifest } from '../../scripts/figma-reference/manifest.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = fileURLToPath(new URL('../..', import.meta.url));
const origin = 'http://viewer.figma-parity-check';
const types = new Map([['.html', 'text/html'], ['.js', 'text/javascript'], ['.css', 'text/css'], ['.woff2', 'font/woff2'], ['.svg', 'image/svg+xml'], ['.json', 'application/json']]);
let dist;
let folder;
let browser;
async function serve(route) {
  const { pathname } = new URL(route.request().url());
  const file = path.join(dist, pathname === '/' ? 'index.html' : decodeURIComponent(pathname));
  if (!file.startsWith(dist + path.sep)) return route.fulfill({ status: 404 });
  try {
    return await route.fulfill({ status: 200, contentType: types.get(path.extname(file)) ?? 'application/octet-stream', body: await readFile(file) });
  } catch {
    return route.fulfill({ status: 404 });
  }
}

function catalogTokens(document) {
  const tokens = new Map();
  (function visit(value, segments) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    if (Object.hasOwn(value, '$value')) { tokens.set(segments.join('.'), value); return; }
    for (const key of Object.keys(value).filter((key) => !key.startsWith('$'))) visit(value[key], [...segments, key]);
  })(document, []);
  return tokens;
}

function numeric(token) {
  if (!token) return Number.NaN;
  const value = token.$value;
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object' && typeof value.value === 'number') return value.value;
  return Number.NaN;
}

async function openPage(hash) {
  const page = await browser.newPage();
  await page.route(`${origin}/**`, serve);
  await page.route('https://api.github.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"sha":"figma-parity-check"}' }));
  await page.goto(`${origin}/${hash}`, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  return page;
}

test.before(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'viewer-figma-parity-'));
  dist = path.join(folder, 'viewer');
  const build = spawnSync(process.execPath, [path.join(root, 'viewer/build.mjs'), '--out', dist,
    '--generated', path.join(folder, 'generated/components')], { cwd: root, encoding: 'utf8' });
  assert.equal(build.status, 0, build.stderr || build.stdout);
  browser = await chromium.launch({ headless: true });
});

test.after(async () => {
  await browser?.close();
  if (folder) await rm(folder, { recursive: true, force: true });
});

test('Tier 0 matches the Figma clean page in membership, order and text', async (t) => {
  const manifest = await readManifest('tier-0');
  const exceptions = JSON.parse(await readFile(path.join(root, 'viewer/figma/tier-0.text-exceptions.json'), 'utf8')).entries;
  const tokens = catalogTokens(JSON.parse(await readFile(path.join(root, 'token_catalog/00-foundations.tokens.json'), 'utf8')));
  let page;
  try {
    page = await openPage('#tier-00-foundations-tokens-json');
    const board = `[data-figma-page="${manifest.page.id}"]`;
    await page.waitForSelector(`${board} [data-figma-card]`, { state: 'attached', timeout: 10_000 });

    const seen = await page.evaluate((selector) => {
      const root = document.querySelector(selector);
      const details = [...root.querySelectorAll('details')];
      const closedByDefault = details.every((element) => !element.open);
      for (const element of details) element.open = true;
      const read = (scope, block) => scope.querySelector(`[data-block="${block}"]`)?.innerText ?? null;
      const guide = root.querySelector('[data-figma-guide]');
      const result = {
        closedByDefault,
        details: details.length,
        guide: guide && ['guide-title', 'guide-summary', 'guide-reading'].map((block) => read(guide, block)),
        categories: [...root.querySelectorAll('[data-figma-category]')].map((category) => ({
          name: category.dataset.figmaCategory,
          column: Number(category.closest('[data-figma-column]')?.dataset.figmaColumn),
          heading: read(category, 'heading'), description: read(category, 'description'), status: read(category, 'status'),
          families: [...category.querySelectorAll('[data-figma-family]')].map((family) => ({
            name: family.dataset.figmaFamily,
            identityName: read(family, 'identity-name'), identityLines: read(family, 'identity-lines'),
            lines: [...family.querySelectorAll('[data-line]')].map((line) => ({
              line: Number(line.dataset.line),
              slots: [...line.querySelectorAll(':scope > [data-slot]')].map((slot) => ({
                slot: Number(slot.dataset.slot),
                key: (slot.matches('[data-figma-card]') ? slot : slot.querySelector('[data-figma-card]'))?.dataset.figmaCard,
              })),
            })),
          })),
        })),
        cards: Object.fromEntries([...root.querySelectorAll('[data-figma-card]')].map((card) => [card.dataset.figmaCard,
          Object.fromEntries(['title', 'readout', 'status', 'source', 'evidence', 'used-by', 'former'].map((block) => [block, read(card, block)]))])),
        fontLoaded: document.fonts.check('16px "Caelum Sans"') && [...document.fonts].some((face) => face.family.replaceAll('"', '') === 'Caelum Sans' && face.status === 'loaded'),
      };
      for (const element of details) element.open = false;
      // Figma's spacing system, measured with provenance collapsed: 108 between categories in
      // a column and between columns, 36 inside a category frame, 28 between its rows, 24
      // between identity and variants, 12 between variant lines, 20 between cards.
      const box = (element) => element.getBoundingClientRect();
      const gaps = [];
      const record = (rule, expected, actual, where) => { if (Math.abs(actual - expected) > 0.5) gaps.push({ rule, expected, actual: Math.round(actual * 100) / 100, where }); };
      const categories = [...root.querySelectorAll('[data-figma-category]')];
      const byColumn = Map.groupBy(categories, (category) => category.closest('[data-figma-column]')?.dataset.figmaColumn);
      const columnLefts = [...byColumn.values()].map((column) => box(column[0]).left);
      columnLefts.slice(1).forEach((left, index) => record('column pitch', 1836, left - columnLefts[index], `column ${index + 1}`));
      for (const column of byColumn.values()) column.slice(1).forEach((category, index) => record('category gap', 108, box(category).top - box(column[index]).bottom, category.dataset.figmaCategory));
      for (const category of categories) {
        const frame = box(category);
        const rows = [...category.children];
        record('frame padding top', 36, box(rows[0]).top - frame.top, category.dataset.figmaCategory);
        record('frame padding left', 36, box(rows[0]).left - frame.left, category.dataset.figmaCategory);
        record('frame padding bottom', 36, frame.bottom - box(rows.at(-1)).bottom, category.dataset.figmaCategory);
        rows.slice(1).forEach((row, index) => record('frame row gap', 28, box(row).top - box(rows[index]).bottom, category.dataset.figmaCategory));
      }
      for (const family of root.querySelectorAll('[data-figma-family]')) {
        const name = family.dataset.figmaFamily;
        record('identity to variants', 24, box(family.querySelector('[data-block="variants"]')).left - box(family.querySelector('[data-block="identity"]')).right, name);
        const lines = [...family.querySelectorAll('[data-line]')];
        lines.slice(1).forEach((line, index) => record('line gap', 12, box(line).top - box(lines[index]).bottom, `${name} line ${index + 2}`));
        for (const line of lines) {
          const slots = [...line.querySelectorAll(':scope > [data-slot]')];
          slots.slice(1).forEach((slot, index) => record('card gap', 20, box(slot).left - box(slots[index]).right, `${name} line ${line.dataset.line}`));
        }
      }
      result.gaps = gaps;
      return result;
    }, board);

    // Membership: every Tier 0 catalog token sits on the board exactly once.
    const onBoard = seen.categories.flatMap((category) => category.families.flatMap((family) => family.lines.flatMap((line) => line.slots.map((slot) => slot.key))));
    assert.deepEqual([...onBoard].sort(), [...tokens.keys()].sort(), 'the board holds every Tier 0 catalog token exactly once');

    // Organization: Figma's categories, columns, order and families.
    assert.deepEqual(seen.categories.map(({ name, column }) => [name, column]), manifest.categories.map(({ name, column }) => [name, column]),
      'categories appear in Figma\'s columns and order');
    const figmaOnly = [];
    for (const [index, category] of manifest.categories.entries()) {
      const viewer = seen.categories[index];
      assert.deepEqual([viewer.heading, viewer.description, viewer.status], [category.heading, category.description, category.status], `${category.name}: header text`);
      assert.deepEqual(viewer.families.map((family) => family.name), category.families.map((family) => family.name), `${category.name}: families`);
      for (const [familyIndex, family] of category.families.entries()) {
        const shown = viewer.families[familyIndex];
        const order = shown.lines.flatMap((line) => line.slots.map((slot) => slot.key));
        // Lines hold five cards, numbered from 1; slots run 1..5 in each line.
        assert.deepEqual(shown.lines.map((line) => [line.line, line.slots.map((slot) => slot.slot)]),
          shown.lines.map((line, lineIndex) => [lineIndex + 1, line.slots.map((_, slotIndex) => slotIndex + 1)]), `${family.name}: line and slot numbering`);
        assert.ok(shown.lines.slice(0, -1).every((line) => line.slots.length === 5) && shown.lines.at(-1).slots.length <= 5, `${family.name}: five cards per line`);
        const figma = family.lines.flatMap((line) => line.cards.map((card) => card.key));
        let cursor = 0;
        for (const key of order) if (key === figma[cursor]) cursor++;
        assert.equal(cursor, figma.length, `${family.name}: Figma's card order is kept (${figma.slice(cursor, cursor + 3).join(', ')} out of order)`);
        // Catalog-only entries slot in by value (Daniel 2026-12-03: "they slot into the appropriate positions").
        for (const [position, key] of order.entries()) {
          if (figma.includes(key)) continue;
          figmaOnly.push(key);
          if (key === 'base.color.peach-gold-ink') {
            assert.equal(tokens.get(key).$type, 'color');
            assert.ok(figma.includes('base.color.peach-gold'));
            assert.equal(order[position - 1], 'base.color.peach-gold', 'the ink follows its swatch');
            continue;
          }
          const value = numeric(tokens.get(key));
          assert.ok(Number.isFinite(value), `${key}: catalog-only entry without a numeric value has no slot rule`);
          const before = order.slice(0, position).filter((entry) => figma.includes(entry)).at(-1);
          const after = order.slice(position + 1).find((entry) => figma.includes(entry));
          assert.ok((before === undefined || numeric(tokens.get(before)) <= value) && (after === undefined || value <= numeric(tokens.get(after))),
            `${key} (${value}) sits between ${before} and ${after}`);
        }
        const count = order.length;
        const [, ...rest] = family.identity.lines[0].split('\n');
        assert.equal(shown.identityName, family.identity.name, `${family.name}: identity name`);
        assert.equal(shown.identityLines, [`${count} variant${count === 1 ? '' : 's'}`, ...rest].join('\n'), `${family.name}: identity lines`);
      }
    }
    t.diagnostic(`catalog-only entries on the board: ${figmaOnly.length} (${figmaOnly.join(', ')})`);
    assert.equal(figmaOnly.length, tokens.size - manifest.categories.reduce((sum, category) => sum + category.families.reduce((inner, family) => inner + family.lines.reduce((lines, line) => lines + line.cards.length, 0), 0), 0));

    // Words: every Figma block reads as in Figma, unless the exceptions file records why not.
    const excepted = new Map(exceptions.map((entry) => [`${entry.card}/${entry.block}`, entry]));
    let compared = 0;
    for (const category of manifest.categories) for (const family of category.families) for (const line of family.lines) for (const card of line.cards) {
      for (const block of ['title', 'readout', 'status', 'source', 'evidence', 'used-by', 'former']) {
        const exception = excepted.get(`${card.key}/${block}`);
        const expected = exception ? exception.viewer : card.blocks[block]?.text ?? null;
        assert.equal(seen.cards[card.key]?.[block] ?? null, expected, `${card.key} ${block}`);
        compared++;
      }
    }
    t.diagnostic(`${compared} card blocks compared; ${exceptions.length} recorded exceptions`);

    // The guide: same title and reading notes; the counts are the board's own.
    const families = seen.categories.reduce((sum, category) => sum + category.families.length, 0);
    const [title, summary, reading] = await readGuide();
    assert.deepEqual(seen.guide, [title, summary.replace(/^\d+ raw values · \d+ families · \d+ categories/u, `${tokens.size} raw values · ${families} families · ${seen.categories.length} categories`), reading]);

    assert.deepEqual(seen.gaps, [], 'Figma\'s spacing system holds');
    assert.equal(seen.closedByDefault, true, 'provenance starts collapsed');
    assert.ok(seen.details >= tokens.size, 'every card carries a collapsible provenance block');
    assert.equal(seen.fontLoaded, true, 'Caelum Sans is served with the viewer and loaded');
  } finally {
    await page?.close();
  }
});

const laterTiers = [
  {
    tier: 'tier-1', file: '01-primitives.tokens.json', hash: '#tier-01-primitives-tokens-json',
    catalogOnlyFamilies: new Map([['Typography', ['typography / weight and ink']], ['Surfaces', ['canvas']],
      ['Materials', ['menuFeather']], ['Icons', ['Text-only actions', 'Status references']]]),
    // New glyphs join the existing glyph family; words and statuses have separate families.
    glossaryIds: (document) => {
      const { glossary } = document.primitives.shared.icon.$extensions['app.caelos'];
      return [...Object.values(glossary).filter(Array.isArray).flat().filter((entry) => entry.profileSources)
        .map(({ glyph }) => `Glyph / Default + Comfortable / Glyph=${glyph}`), ...glossary.textOnly.map((word) => `Text-only actions / ${word}`),
        ...glossary.statusReferences.map(({ component }) => `Status references / ${component}`)];
    },
  },
  {
    tier: 'tier-2', file: '02-controls.tokens.json', hash: '#tier-02-controls-tokens-json',
    catalogOnlyFamilies: new Map([['Buttons', ['button']], ['Chips', ['chip']], ['Badges', ['badge']], ['Indicators', ['nova-horizonloader']]]),
  },
];

function catalogRecordsWithoutTokens(document) {
  const records = [];
  for (const [rootName, rootNode] of catalogEntries(document)) {
    for (const [categoryName, categoryNode] of catalogEntries(rootNode)) {
      for (const [recordName, recordNode] of catalogEntries(categoryNode)) {
        if (catalogTokens(recordNode).size === 0) records.push(`${rootName}.${categoryName}.${recordName}`);
      }
    }
  }
  return records;
}

function catalogEntries(node) {
  return Object.entries(node).filter(([key, value]) => !key.startsWith('$') && value && typeof value === 'object' && !Array.isArray(value));
}

function figmaCards(manifest) {
  return manifest.categories.flatMap((category) => category.families.flatMap((family) => (family.items ?? []).flatMap((item) =>
    item.kind === 'line' ? item.cards : item.kind === 'card' ? [item.card] : [])));
}

async function optionalExceptions(tier) {
  try {
    return JSON.parse(await readFile(path.join(root, 'viewer/figma', `${tier}.text-exceptions.json`), 'utf8')).entries;
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function inspectLaterTier(page, board, variantsGaps) {
  return page.evaluate(({ selector, expectedGaps }) => {
    const root = document.querySelector(selector);
    const read = (scope, block) => scope?.querySelector(`[data-block="${block}"]`)?.innerText ?? null;
    const details = [...root.querySelectorAll('details')];
    const closedByDefault = details.every((element) => !element.open);
    for (const element of details) element.open = true;
    const item = (element) => {
      if (element.matches('[data-line]')) return {
        kind: 'line', line: Number(element.dataset.line),
        cards: [...element.querySelectorAll(':scope > [data-slot]')].map((slot) => ({
          slot: Number(slot.dataset.slot), id: (slot.matches('[data-figma-card]') ? slot : slot.querySelector('[data-figma-card]'))?.dataset.figmaCard,
        })),
      };
      if (element.matches('[data-figma-card]')) return { kind: 'card', id: element.dataset.figmaCard };
      if (element.matches('[data-figma-label]')) return { kind: 'label', index: Number(element.dataset.figmaLabel), text: element.innerText };
      if (element.matches('[data-figma-block]')) return {
        kind: 'block', index: Number(element.dataset.figmaBlock),
        texts: [...element.querySelectorAll('[data-block^="block-text-"]')].map((text) => text.innerText),
        textRoles: [...element.querySelectorAll('[data-block^="block-text-"]')].map((text) => text.dataset.block),
      };
      return { kind: 'unknown', html: element.outerHTML.slice(0, 200) };
    };
    const categories = [...root.querySelectorAll('[data-figma-category]')].map((category) => ({
      name: category.dataset.figmaCategory,
      column: Number(category.closest('[data-figma-column]')?.dataset.figmaColumn),
      heading: read(category, 'heading'), description: read(category, 'description'), status: read(category, 'status'),
      families: [...category.querySelectorAll(':scope > [data-figma-family]')].map((family) => {
        const variants = family.querySelector(':scope > [data-block="variants"]');
        return {
          name: family.dataset.figmaFamily,
          identityName: read(family, 'identity-name'), identityLines: read(family, 'identity-lines'),
          kind: variants ? 'standard' : 'artwork',
          items: variants ? [...variants.children].map(item) : [],
        };
      }),
    }));
    const roles = ['title', 'readout', 'status', 'source', 'construction', 'evidence', 'used-by', 'former'];
    const cards = [...root.querySelectorAll('[data-figma-card]')].map((card) => ({
      id: card.dataset.figmaCard,
      blocks: Object.fromEntries(roles.map((role) => [role, read(card, role)])),
    }));
    const guide = root.querySelector('[data-figma-guide]');
    const result = {
      closedByDefault, details: details.length, categories, cards,
      guide: guide && ['guide-title', 'guide-summary', 'guide-reading'].map((block) => read(guide, block)),
      fontLoaded: document.fonts.check('16px "Caelum Sans"') && [...document.fonts].some((face) => face.family.replaceAll('"', '') === 'Caelum Sans' && face.status === 'loaded'),
    };
    for (const element of details) element.open = false;

    const box = (element) => element.getBoundingClientRect();
    const gaps = [];
    const record = (rule, expected, actual, where) => { if (Math.abs(actual - expected) > 0.5) gaps.push({ rule, expected, actual: Math.round(actual * 100) / 100, where }); };
    const categoryElements = [...root.querySelectorAll('[data-figma-category]')];
    const byColumn = Map.groupBy(categoryElements, (category) => category.closest('[data-figma-column]')?.dataset.figmaColumn);
    const columnLefts = [...byColumn.values()].map((column) => box(column[0]).left);
    columnLefts.slice(1).forEach((left, index) => record('column pitch', 1836, left - columnLefts[index], `column ${index + 1}`));
    for (const column of byColumn.values()) column.slice(1).forEach((category, index) => record('category gap', 108, box(category).top - box(column[index]).bottom, category.dataset.figmaCategory));
    for (const category of categoryElements) {
      const frame = box(category);
      const rows = [...category.children];
      record('frame padding top', 36, box(rows[0]).top - frame.top, category.dataset.figmaCategory);
      record('frame padding left', 36, box(rows[0]).left - frame.left, category.dataset.figmaCategory);
      record('frame padding bottom', 36, frame.bottom - box(rows.at(-1)).bottom, category.dataset.figmaCategory);
      rows.slice(1).forEach((row, index) => record('frame row gap', 28, box(row).top - box(rows[index]).bottom, category.dataset.figmaCategory));
    }
    for (const family of root.querySelectorAll('[data-figma-family]')) {
      const name = family.dataset.figmaFamily;
      const variants = family.querySelector(':scope > [data-block="variants"]');
      const identity = family.querySelector(':scope > [data-block="identity"]');
      if (!variants || !identity) continue;
      record('identity to variants', 24, box(variants).left - box(identity).right, name);
      const items = [...variants.children];
      items.slice(1).forEach((entry, index) => {
        const previous = items[index];
        const expected = entry.matches('[data-line]') && previous.matches('[data-line]') ? 12 : expectedGaps[name];
        record('variants item gap', expected, box(entry).top - box(previous).bottom, `${name} item ${index + 2}`);
      });
      for (const line of variants.querySelectorAll(':scope > [data-line]')) {
        const slots = [...line.querySelectorAll(':scope > [data-slot]')];
        slots.slice(1).forEach((slot, index) => record('card gap', 20, box(slot).left - box(slots[index]).right, `${name} line ${line.dataset.line}`));
      }
    }
    result.gaps = gaps;
    return result;
  }, { selector: board, expectedGaps: variantsGaps });
}

for (const config of laterTiers) test(`${config.tier.replace('-', ' ').replace('t', 'T')} matches the Figma clean page in membership, order and text`, async (t) => {
  const manifest = await readManifest(config.tier);
  const snapshot = JSON.parse(await readFile(path.join(root, 'viewer/figma', `${config.tier}.json`), 'utf8'));
  const document = JSON.parse(await readFile(path.join(root, 'token_catalog', config.file), 'utf8'));
  const tokens = catalogTokens(document);
  const records = catalogRecordsWithoutTokens(document);
  const catalogRoot = catalogEntries(document)[0][0];
  const exceptions = await optionalExceptions(config.tier);
  const cards = figmaCards(manifest);
  const figmaIds = new Set(cards.map((card) => card.id));
  const catalogOnly = [...tokens.keys()].filter((id) => !figmaIds.has(id));
  t.diagnostic(`catalog-only entries on the board: ${catalogOnly.length} (${catalogOnly.join(', ')})`);
  const variantsGaps = Object.fromEntries(manifest.categories.flatMap((category) => category.families
    .filter((family) => family.kind === 'standard').map((family) => [family.name, snapshot.nodes.find((node) => node.id === family.variantsFigmaId).L.g])));
  const unusualGaps = Object.entries(variantsGaps).filter(([, gap]) => gap !== 12);
  t.diagnostic(`Variants gaps other than 12: ${unusualGaps.length}${unusualGaps.length ? ` (${unusualGaps.map(([name, gap]) => `${name}=${gap}`).join(', ')})` : ''}`);
  const page = await openPage(config.hash);
  try {
    const board = `[data-figma-page="${manifest.page.id}"]`;
    assert.equal(await page.locator(board).count(), 1, `Board: ${config.tier} Figma board exists on ${config.hash}`);

    const seen = await inspectLaterTier(page, board, variantsGaps);
    const glyphLayouts = await page.evaluate(() => ['MainChat', 'Plus', 'ArrowDown', 'QwenCloud', 'PydanticGraph', 'Claude'].map((name) => {
      const card = document.querySelector(`[aria-label="${name} · Default"]`).closest('.state-card');
      const bed = card.querySelector('.live-component');
      const origin = bed.getBoundingClientRect();
      const scale = origin.width / bed.offsetWidth;
      const relative = (element) => {
        const rect = element.getBoundingClientRect();
        return [rect.x - origin.x, rect.y - origin.y, rect.width, rect.height]
          .map((value) => Math.round(value / scale * 100) / 100);
      };
      const [detailsX, detailsY, detailsWidth, detailsHeight] = relative(card.querySelector('details'));
      return {
        family: card.closest('[data-figma-family]').getAttribute('data-figma-family'),
        source: card.querySelector('[data-block="source"]').textContent,
        details: [detailsX, detailsY - bed.offsetHeight, detailsWidth, detailsHeight],
        cardSize: [card.offsetWidth, card.offsetHeight], bedSize: [bed.offsetWidth, bed.offsetHeight],
        rowSizes: [...card.parentElement.querySelectorAll(':scope > [data-figma-card]')].map((peer) => {
          const peerBed = peer.querySelector('.live-component');
          return { card: [peer.offsetWidth, peer.offsetHeight], bed: [peerBed.offsetWidth, peerBed.offsetHeight] };
        }),
        minimumBedHeight: getComputedStyle(bed).minHeight,
        profiles: [...bed.querySelectorAll('figure')].map((figure) => ({
          label: figure.querySelector('figcaption').textContent,
          caption: relative(figure.querySelector('figcaption')),
          glyph: relative(figure.querySelector('[data-specimen="glyph"]')),
        })),
      };
    }));
    assert.equal(glyphLayouts[0].family, 'Glyph / Default + Comfortable');
    // Repacking sibling insertions can place a taller Figma bed in MainChat's row.
    // The shared subgrid stretches every bed in that row; icon positions stay unchanged,
    // and details keep their distance from the bed's bottom edge.
    const recipe = ({ cardSize, bedSize, rowSizes, ...layout }) => layout;
    assert.deepEqual(recipe(glyphLayouts[0]), recipe(glyphLayouts[1]), 'Main Chat uses the same minimum bed, labels, frames and offsets as Plus');
    assert.deepEqual(recipe(glyphLayouts[0]), recipe(glyphLayouts[2]), 'Main Chat uses the same minimum bed, labels, frames and offsets as ArrowDown');
    assert.ok(glyphLayouts[0].rowSizes.length > 1, 'Main Chat has actual row peers');
    for (const peer of glyphLayouts[0].rowSizes) {
      assert.deepEqual(glyphLayouts[0].cardSize, peer.card, 'Main Chat shares its row card dimensions');
      assert.deepEqual(glyphLayouts[0].bedSize, peer.bed, 'Main Chat shares its row specimen dimensions');
    }
    assert.deepEqual(glyphLayouts[0].profiles.map(({ label, glyph }) => [label, glyph.slice(2)]),
      [['Default', [20, 20]], ['Comfortable', [24, 24]]]);
    assert.deepEqual(glyphLayouts[3], glyphLayouts[4], 'Qwen Cloud reuses the neighboring Pydantic Graph card geometry');
    assert.deepEqual(glyphLayouts[3], glyphLayouts[5], 'Qwen Cloud matches a peer in a different grid row');
    assert.equal(await page.locator('[aria-label="PydanticAgent · Default"]').count(), 0, 'retired duplicate is absent');
    assert.equal(await page.locator('[aria-label="QwenCloud · Default"]').count(), 1, 'replacement appears once');
    const providerOrder = await page.locator('[data-glyph-profile="default"] [role="img"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')));
    const qwenIndex = providerOrder.indexOf('QwenCloud · Default');
    assert.deepEqual(providerOrder.slice(qwenIndex - 1, qwenIndex + 2), ['PydanticGraph · Default', 'QwenCloud · Default', 'GitHub · Default']);
    const expectedArtwork = (await readFile(path.join(root, 'assets/brands/qwencloud.svg'), 'utf8')).trim();
    const normalizedArtwork = await page.evaluate((markup) => { const element = document.createElement('div'); element.innerHTML = markup; return element.innerHTML; }, expectedArtwork);
    const originalPaths = await page.evaluate((markup) => { const element = document.createElement('div'); element.innerHTML = markup; return [...element.querySelectorAll('path')].map(path => path.getAttribute('d')); }, normalizedArtwork);
    for (const profile of ['Default', 'Comfortable']) {
      const glyph = page.locator(`[aria-label="QwenCloud · ${profile}"]`);
      assert.deepEqual(await glyph.locator('path').evaluateAll(paths => paths.map(path => path.getAttribute('d'))), originalPaths, 'uniform fitting preserves the supplied paths');
      const [qwen, peer] = await Promise.all([glyph, page.locator(`[aria-label="Claude · ${profile}"]`)].map(locator => locator.evaluate(element => {
        const frame = element.getBoundingClientRect();
        const art = element.querySelector('path').getBoundingClientRect();
        return Math.max(art.width, art.height) / frame.width;
      })));
      assert.ok(Math.abs(qwen - peer) < 0.001, `${profile}: Qwen artwork uses the shared coverage`);
    }
    const boardIds = seen.cards.map((card) => card.id);
    const membership = new Set([...tokens.keys(), ...records, ...figmaIds, ...(config.glossaryIds?.(document) ?? [])]);
    for (const id of membership) assert.equal(boardIds.filter((candidate) => candidate === id).length, 1, `${id}: appears exactly once on the board`);
    assert.deepEqual([...new Set(boardIds)].sort(), [...membership].sort(), 'the board has exactly the tier catalog and Figma cards');

    assert.deepEqual(seen.categories.map(({ name, column }) => [name, column]), manifest.categories.map(({ name, column }) => [name, column]),
      'categories appear in Figma\'s columns and order');
    const catalogOrder = new Map([...tokens.keys()].map((id, index) => [id, index]));
    for (const [categoryIndex, category] of manifest.categories.entries()) {
      const shownCategory = seen.categories[categoryIndex];
      assert.deepEqual([shownCategory.heading, shownCategory.description, shownCategory.status], [category.heading, category.description, category.status], `${category.name}: header text`);
      const extraFamilies = config.catalogOnlyFamilies.get(category.name) ?? [];
      assert.deepEqual(shownCategory.families.map((family) => family.name), [...category.families.map((family) => family.name), ...extraFamilies], `${category.name}: families`);
      for (const [familyIndex, family] of category.families.entries()) {
        const shown = shownCategory.families[familyIndex];
        assert.equal(shown.kind, family.kind, `${family.name}: family kind`);
        if (family.kind === 'artwork') continue;
        const shownLines = shown.items.filter((item) => item.kind === 'line');
        assert.deepEqual(shownLines.map((line) => [line.line, line.cards.map((card) => card.slot)]),
          shownLines.map((line, lineIndex) => [lineIndex + 1, line.cards.map((_, slotIndex) => slotIndex + 1)]), `${family.name}: line and slot numbering`);
        // Five cards per line within each run of consecutive lines (labels and blocks start a new run: Tabs).
        const runs = shown.items.reduce((all, item) => {
          if (item.kind !== 'line') return [...all, []];
          all.at(-1).push(item);
          return all;
        }, [[]]).filter((run) => run.length);
        assert.ok(runs.every((run) => run.slice(0, -1).every((line) => line.cards.length === 5) && run.at(-1).cards.length <= 5), `${family.name}: five cards per line`);
        const figma = family.items.flatMap((item) => item.kind === 'line' ? item.cards.map((card) => card.id) : item.kind === 'card' ? [item.card.id] : []);
        const order = shown.items.flatMap((item) => item.kind === 'line' ? item.cards.map((card) => card.id) : item.kind === 'card' ? [item.id] : []);
        const figmaSet = new Set(figma);
        const normalizedItems = shown.items.map((item) => {
          if (item.kind === 'line') {
            const itemCards = item.cards.map((card) => card.id).filter((id) => figmaSet.has(id));
            return itemCards.length ? { kind: 'line', cards: itemCards } : null;
          }
          if (item.kind === 'card') return figmaSet.has(item.id) ? { kind: 'card', id: item.id } : null;
          if (item.kind === 'label') return { kind: 'label', text: item.text };
          if (item.kind === 'block') return { kind: 'block', texts: item.texts };
          return { kind: item.kind };
        }).filter(Boolean);
        const expectedItems = family.items.map((item) => {
          if (item.kind === 'line') return { kind: 'line', cards: item.cards.map((card) => card.id) };
          if (item.kind === 'card') return { kind: 'card', id: item.card.id };
          if (item.kind === 'label') return { kind: 'label', text: item.text };
          return { kind: 'block', texts: item.texts.map((text) => text.text) };
        });
        if (family.name === 'Glyph / Default + Comfortable') {
          // Approved catalog additions sit beside their semantic siblings; the imported
          // sequence stays intact while the same five-card rows are repacked.
          assert.deepEqual(normalizedItems.flatMap((item) => item.cards), expectedItems.flatMap((item) => item.cards), `${family.name}: imported card order`);
        } else assert.deepEqual(normalizedItems, expectedItems, `${family.name}: Figma item kinds, counts and order`);
        let cursor = 0;
        for (const id of order) if (id === figma[cursor]) cursor++;
        assert.equal(cursor, figma.length, `${family.name}: Figma's card order is kept (${figma.slice(cursor, cursor + 3).join(', ')} out of order)`);
        const structuralKinds = shown.items.filter((item) => item.kind !== 'line' && item.kind !== 'card').map((item) => item.kind);
        assert.deepEqual(structuralKinds, family.items.filter((item) => item.kind !== 'line' && item.kind !== 'card').map((item) => item.kind), `${family.name}: labelled and artwork item kinds`);
        assert.equal(shown.items.filter((item) => item.kind === 'card').length,
          family.items.filter((item) => item.kind === 'card').length, `${family.name}: standalone card count`);
        // Tiers 1 and 2: a family is a record's member list, not a value scale, so catalog-only
        // cards keep catalog order. Glyph additions use semantic sibling placement; other families append.
        const extras = order.filter((id) => !figma.includes(id));
        assert.deepEqual(extras, [...extras].sort((left, right) => catalogOrder.get(left) - catalogOrder.get(right)), `${family.name}: catalog-only cards keep catalog order`);
        if (family.name === 'Glyph / Default + Comfortable') {
          const glossary = document.primitives.shared.icon.$extensions['app.caelos'].glossary;
          for (const entries of Object.values(glossary).filter(Array.isArray)) {
            entries.forEach((entry, index) => {
              if (!entry.profileSources) return;
              const id = `${family.name} / Glyph=${entry.glyph}`;
              if (!index) {
                assert.ok(order.indexOf(id) > Math.max(...figma.map((item) => order.indexOf(item))), `${entry.glyph}: unanchored additions follow imported cards`);
                return;
              }
              const previous = `${family.name} / Glyph=${entries[index - 1].glyph}`;
              assert.equal(order.indexOf(id), order.indexOf(previous) + 1, `${entry.glyph}: directly follows its glossary sibling`);
            });
          }
        } else if (extras.length) assert.ok(order.indexOf(extras[0]) > Math.max(...figma.map((id) => order.indexOf(id))), `${family.name}: catalog-only cards follow Figma cards`);
        const count = order.length;
        const [identityCount, ...identityRest] = family.identity.lines[0].split('\n');
        assert.equal(shown.identityName, family.identity.name, `${family.name}: identity name`);
        assert.equal(shown.identityLines, [identityCount.replace(/^\d+/u, String(count)), ...identityRest].join('\n'), `${family.name}: identity lines`);
      }
      for (const [extraIndex, familyName] of extraFamilies.entries()) {
        const shown = shownCategory.families[category.families.length + extraIndex];
        const prefix = `${catalogRoot}.shared.${familyName}`;
        // The weight-and-ink family claims named paths; the two mobile weights are gap-repair drafts (CLS-192).
        const weightAndInk = ['primitives.shared.typography.weight.reading', 'primitives.shared.typography.weight.mobile-title',
          'primitives.shared.typography.weight.mobile-secondary', 'primitives.shared.typography.on-attention-alpha'];
        const expected = familyName === 'typography / weight and ink'
          ? [...tokens.keys()].filter((id) => weightAndInk.includes(id))
          : [...tokens.keys(), ...records].filter((id) => id === prefix || id.startsWith(`${prefix}.`));
        const order = shown.items.flatMap((item) => item.kind === 'line' ? item.cards.map((card) => card.id) : item.kind === 'card' ? [item.id] : []);
        assert.equal(shown.kind, 'standard', `${category.name}/${familyName}: catalog-only family kind`);
        const glossary = (config.glossaryIds?.(document) ?? []).filter((id) => id.startsWith(`${familyName} / `));
        assert.deepEqual(order, glossary.length ? glossary : expected, `${category.name}/${familyName}: catalog-only cards keep catalog order`);
      }
    }
    const seenCards = new Map(seen.cards.map((card) => [card.id, card]));
    const excepted = new Map(exceptions.map((entry) => [`${entry.card}/${entry.block}`, entry]));
    let compared = 0;
    let snapshotSourced = 0;
    for (const card of cards) for (const [role, block] of Object.entries(card.blocks).filter(([, value]) => Object.hasOwn(value, 'text'))) {
      const exception = excepted.get(`${card.id}/${role}`);
      assert.equal(seenCards.get(card.id)?.blocks[role] ?? null, exception ? exception.viewer : block.text, `${card.id} ${role}`);
      compared++;
      if (card.path === null) snapshotSourced++;
    }
    for (const [categoryIndex, category] of manifest.categories.entries()) for (const [familyIndex, family] of category.families.entries()) {
      if (family.kind === 'artwork') continue;
      const shown = seen.categories[categoryIndex].families[familyIndex];
      const labels = shown.items.filter((item) => item.kind === 'label');
      const blocks = shown.items.filter((item) => item.kind === 'block');
      const expectedLabels = family.items.filter((item) => item.kind === 'label');
      const expectedBlocks = family.items.filter((item) => item.kind === 'block');
      assert.deepEqual(labels.map((item) => item.text), expectedLabels.map((item) => item.text), `${family.name}: label text`);
      assert.deepEqual(blocks.map((item) => item.texts), expectedBlocks.map((item) => item.texts.map((text) => text.text)), `${family.name}: block text`);
      // The checks address labels, blocks and block texts by their 1-based place among their own kind.
      assert.deepEqual(labels.map((item) => item.index), expectedLabels.map((_, index) => index + 1), `${family.name}: label numbering`);
      assert.deepEqual(blocks.map((item) => item.index), expectedBlocks.map((_, index) => index + 1), `${family.name}: block numbering`);
      assert.deepEqual(blocks.map((item) => item.textRoles), expectedBlocks.map((item) => item.texts.map((_, index) => `block-text-${index + 1}`)), `${family.name}: block text numbering`);
      compared += expectedLabels.length + expectedBlocks.reduce((sum, item) => sum + item.texts.length, 0);
      snapshotSourced += expectedLabels.length + expectedBlocks.reduce((sum, item) => sum + item.texts.length, 0);
    }
    t.diagnostic(`${compared} blocks compared; ${snapshotSourced} snapshot-sourced blocks; ${exceptions.length} recorded exceptions`);

    assert.deepEqual(seen.gaps, [], 'Figma\'s spacing system holds');
    assert.equal(seen.closedByDefault, true, 'provenance starts collapsed');
    assert.ok(seen.details >= boardIds.length, 'every card carries a collapsible provenance block');
    assert.equal(seen.fontLoaded, true, 'Caelum Sans is served with the viewer and loaded');
  } finally {
    await page.close();
  }
});

async function readGuide() {
  const snapshot = JSON.parse(await readFile(path.join(root, 'viewer/figma/tier-0.json'), 'utf8'));
  const guide = snapshot.nodes.findIndex((node) => node.parent === -1 && /Review guide/u.test(node.n));
  return snapshot.nodes.filter((node) => node.parent === guide && node.t === 'TEXT').map((node) => node.s);
}


test('Authored glyphs inherit the complete shared card and both profile recipes', async () => {
  const page = await openPage('#tier-01-primitives-tokens-json');
  try {
    const catalog = JSON.parse(await readFile(path.join(root, 'token_catalog/01-primitives.tokens.json'), 'utf8'));
    const names = [...new Set(Object.values(catalog.primitives.shared.icon.$extensions['app.caelos'].glossary)
      .filter(Array.isArray).flat().filter((entry) => entry.profileSources).map((entry) => entry.glyph))];
    const cards = await page.evaluate((names) => {
      const read = (name) => {
        const card = [...document.querySelectorAll('[data-figma-card]')].find((el) => el.getAttribute('data-figma-card').endsWith(`Glyph=${name}`));
        if (!card) throw new Error(`Missing glyph card: ${name}`);
        const box = card.getBoundingClientRect();
        const bed = card.querySelector('[data-block="specimen"]');
        const bedBox = bed.getBoundingClientRect();
        const profiles = [...card.querySelectorAll('[data-glyph-profile]')].map((figure) => {
          const svg = figure.querySelector('svg');
          const rect = svg.getBoundingClientRect();
          const label = figure.querySelector('figcaption');
          return { label: label.textContent, width: rect.width, height: rect.height,
            x: rect.x - box.x, y: rect.y - box.y, stroke: getComputedStyle(svg).strokeWidth,
            color: getComputedStyle(svg).color, labelFont: getComputedStyle(label).font,
            paths: [...svg.querySelectorAll('path')].map((path) => path.getAttribute('d')),
            fill: getComputedStyle(svg).fill, outline: getComputedStyle(svg).stroke };
        });
        return { width: box.width, height: box.height, bedWidth: bedBox.width, bedHeight: bedBox.height,
          rowSizes: [...card.parentElement.querySelectorAll(':scope > [data-figma-card]')].map((peer) => {
            const box = peer.getBoundingClientRect(), bed = peer.querySelector('[data-block="specimen"]').getBoundingClientRect();
            return [box.width, box.height, bed.width, bed.height];
          }), bedFill: getComputedStyle(bed).backgroundColor, profiles };
      };
      return Object.fromEntries([...new Set(['Plus', ...names])].map((name) => [name, read(name)]));
    }, names);
    for (const name of names) {
      const { profiles, rowSizes, height, bedHeight, ...shape } = cards[name];
      const { profiles: reference, rowSizes: peerRows, height: peerHeight, bedHeight: peerBedHeight, ...peerShape } = cards.Plus;
      assert.deepEqual(shape, peerShape, `${name}: shared card width and background`);
      assert.ok(rowSizes.length > 1, `${name}: actual row peers exist`);
      for (const size of rowSizes) assert.deepEqual(size, [shape.width, height, shape.bedWidth, bedHeight], `${name}: complete geometry matches every card in its row`);
      assert.equal(profiles.length, 2, `${name}: both profiles are present`);
      for (const [i, profile] of profiles.entries()) {
        const { paths, fill, outline, ...layout } = profile;
        const { paths: peerPaths, fill: peerFill, outline: peerOutline, ...peerLayout } = reference[i];
        assert.deepEqual(layout, peerLayout, `${name}: ${profile.label} spacing, label and token paints`);
        assert.equal(profile.width, i ? 24 : 20);
        assert.equal(profile.height, i ? 24 : 20);
        assert.equal(profile.label, i ? 'Comfortable' : 'Default');
      }
    }
    for (const profile of cards.LeftEdgeTab.profiles) {
      assert.equal(profile.paths.length, 2);
      assert.match(profile.paths[0], /^M[\d.]+ [\d.]+V[\d.]+$/);
      assert.match(profile.paths[1], /^M[\d.]+ [\d.]+H/);
      assert.match(profile.paths[1], /H[\d.]+$/);
      assert.equal(profile.fill, 'none');
    }
    for (const profile of cards.Obsidian.profiles) {
      assert.equal(profile.paths.length, 4);
      assert.equal(profile.fill, profile.color);
      assert.equal(profile.outline, 'none');
    }
  } finally { await page.close(); }
});
