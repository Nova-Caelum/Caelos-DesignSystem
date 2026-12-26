import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = fileURLToPath(new URL('../..', import.meta.url));
let dist;
// Served through request interception, not a port, so the check also runs
// where opening a local port is not allowed.
const origin = 'http://viewer.layout-check';
const types = new Map([['.html', 'text/html'], ['.js', 'text/javascript'], ['.css', 'text/css'], ['.woff2', 'font/woff2'], ['.svg', 'image/svg+xml'], ['.json', 'application/json']]);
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

// Every invariant is enforced. I7 (card sections aligned across a row) follows Daniel's
// 2026-12-03 ruling: "every block is uniform and aligned, but blocks that go over can be
// expanded. And collapsed." Each tab is measured with every card's provenance collapsed,
// with the first card of each family opened, and with all of them opened.
const reportOnly = new Set();
const disclosureStates = ['collapsed', 'first-open', 'all-open'];
// The same text is not equally wide everywhere: Chromium on Linux gives each letter a whole number of pixels. So the
// built components are also measured in a much wider font. The Figma pages are drawn for their own font only.
const cases = [[1600], [1600, 'monospace', 'tab-tier-recipes']];

// Builds the viewer from the current source into a temporary folder, so the
// check never depends on an earlier build (CI runs no build first).
test('FC-4 every tab has uniform rows, aligned drawings and sections, and unbroken, contained text', async (t) => {
  let browser;
  const folder = await mkdtemp(path.join(tmpdir(), 'viewer-layout-'));
  try {
    dist = path.join(folder, 'viewer');
    const build = spawnSync(process.execPath, [path.join(root, 'viewer/build.mjs'), '--out', dist,
      '--generated', path.join(folder, 'generated/components')], { cwd: root, encoding: 'utf8' });
    assert.equal(build.status, 0, build.stderr || build.stdout);
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.route(`${origin}/**`, serve);
    await page.route('https://api.github.com/**', (route) => route.fulfill({
      status: 200, contentType: 'application/json', body: '{"sha":"layout-check"}',
    }));
    const failures = [];
    for (const [width, font, only] of cases) {
      await page.setViewportSize(Object.fromEntries([['width', width], ['height', 1200]]));
      await page.goto(`${origin}/`, { waitUntil: 'load' });
      if (font) await page.addStyleTag({ content: `:root { --base-type-family-ui: ${font}; }` });
      await page.evaluate(() => document.fonts.ready);
      const tabs = (await page.locator('[role="tab"]').evaluateAll((nodes) => nodes.map((node) => node.id)))
        .filter((id) => !only || id === only);
      assert.ok(tabs.length > 0, 'the build must contain tabs');
      const counts = Object.fromEntries(['I1', 'I2', 'I3', 'I4', 'I5', 'I6', 'I7'].map((key) => [key, 0]));
      let rows = 0, multiCardRows = 0, cards = 0, families = 0;
      const layouts = new Set();
      for (const tab of tabs) {
        await page.locator(`[id="${tab}"]`).click();
        await page.waitForFunction((id) => {
          const panel = document.querySelector(`[aria-labelledby="${id}"]`);
          return panel && !panel.hasAttribute('data-inactive') &&
            [...panel.querySelectorAll('.react-flow__node')].every((node) => node.style.visibility === 'visible');
        }, tab);
        for (const disclosure of disclosureStates) {
          await page.evaluate(({ id, disclosure }) => {
            const panel = document.querySelector(`[aria-labelledby="${id}"]`);
            for (const family of panel.querySelectorAll('[data-family]')) {
              family.querySelectorAll('.state-card details').forEach((element, index) => {
                element.open = disclosure === 'all-open' || (disclosure === 'first-open' && index === 0);
              });
            }
          }, { id: tab, disclosure });
          // Allow React measurements and the canvas layout to settle before reading.
          await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          const result = await page.evaluate((id) => {
            const panel = document.querySelector(`[aria-labelledby="${id}"]`);
            const spread = (values) => Math.max(...values) - Math.min(...values);
            const out = [];
            const segmenter = new Intl.Segmenter('en', { granularity: 'word' });
            const contentBox = (element) => {
              const rect = element.getBoundingClientRect();
              const style = getComputedStyle(element);
              return {
                left: rect.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
                right: rect.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight),
                top: rect.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop),
                bottom: rect.bottom - parseFloat(style.borderBottomWidth) - parseFloat(style.paddingBottom),
              };
            };
            for (const family of panel.querySelectorAll('[data-family]')) {
              const grouped = new Map();
              const widths = [];
              for (const card of family.querySelectorAll('.state-card')) {
                const box = card.getBoundingClientRect();
                if (!box.height) continue;
                const content = contentBox(card);
                widths.push(box.width);
                const top = Math.round(box.top);
                const live = card.querySelector('.live-component');
                const liveContent = live && contentBox(live);
                const drawing = live?.querySelector('[data-specimen], svg, button, figure') ?? live;
                const broken = [];
                // A word can span several text nodes when <wbr> splits it, so
                // words are read across each run of text nodes and <wbr>.
                const runs = [];
                for (const element of [card, ...card.querySelectorAll('*')]) {
                  let run = [];
                  for (const child of element.childNodes) {
                    if (child.nodeType === Node.TEXT_NODE) run.push(child);
                    else if (child.nodeName !== 'WBR') { if (run.length) runs.push(run); run = []; }
                  }
                  if (run.length) runs.push(run);
                }
                for (const nodes of runs) {
                  let text = '';
                  const starts = nodes.map((node) => { const start = text.length; text += node.textContent; return start; });
                  const at = (offset) => { let i = starts.length - 1; while (i > 0 && starts[i] > offset) i--; return [nodes[i], offset - starts[i]]; };
                  const tops = (from, to) => {
                    const range = document.createRange();
                    range.setStart(...at(from));
                    range.setEnd(...at(to));
                    return [...range.getClientRects()].filter((rect) => rect.height && rect.width).map((rect) => rect.top);
                  };
                  for (const word of segmenter.segment(text)) {
                    if (!word.isWordLike) continue;
                    const whole = tops(word.index, word.index + word.segment.length);
                    if (!whole.length || spread(whole) <= 1) continue;
                    // A word may change line only at a code-identifier boundary:
                    // before . - _ / (never a . between digits), after - or /,
                    // or at a lower-to-upper camel-case step.
                    const s = word.segment;
                    let line = tops(word.index, word.index + 1)[0];
                    for (let k = 1; k < s.length; k++) {
                      const top = tops(word.index + k, word.index + k + 1)[0];
                      if (top === undefined || Math.abs(top - line) <= 1) continue;
                      const allowed = '-_/'.includes(s[k]) || '-/'.includes(s[k - 1]) ||
                        (s[k] === '.' && !(/\d/.test(s[k - 1]) && /\d/.test(s[k + 1] ?? ''))) ||
                        (/[a-z]/.test(s[k - 1]) && /[A-Z]/.test(s[k]));
                      if (!allowed) { broken.push({ word: s, at: k }); break; }
                      line = top;
                    }
                  }
                }
                // FC-3b's four-edge containment check, against the content box
                // and applied to every descendant.
                // Respect existing specimen viewports (e.g. a deliberately clipped
                // size sample); never use the card itself to conceal overflow.
                // Content a closed <details> hides is not rendered, so it cannot overflow.
                const overflow = [...card.querySelectorAll('*')].flatMap((node) => {
                  if (!node.checkVisibility({ contentVisibilityAuto: true })) return [];
                  const rect = node.getBoundingClientRect();
                  if (!rect.width || !rect.height) return [];
                  let { left, right, top, bottom } = rect;
                  for (let parent = node.parentElement; parent && parent !== card; parent = parent.parentElement) {
                    const style = getComputedStyle(parent);
                    const clip = parent.getBoundingClientRect();
                    if (['hidden', 'clip', 'auto', 'scroll'].includes(style.overflowX)) {
                      left = Math.max(left, clip.left);
                      right = Math.min(right, clip.right);
                    }
                    if (['hidden', 'clip', 'auto', 'scroll'].includes(style.overflowY)) {
                      top = Math.max(top, clip.top);
                      bottom = Math.min(bottom, clip.bottom);
                    }
                  }
                  if (left >= right || top >= bottom) return [];
                  // What sits in the drawing box stays inside that box's content box.
                  const bounds = live && node !== live && live.contains(node) ? liveContent : content;
                  return left < bounds.left - 1 || right > bounds.right + 1 || top < bounds.top - 1 || bottom > bounds.bottom + 1
                    ? [{ element: node.tagName + '.' + node.getAttribute('class'), rect: { left, right, top, bottom } }] : [];
                });
                // A Figma specimen bed is a fixed Figma height; it must hold its whole drawing,
                // never clip it (a sample's own viewport may still clip deliberately).
                if (live && card.closest('.tier-page--figma') && (live.scrollHeight > live.clientHeight + 1 || live.scrollWidth > live.clientWidth + 1)) {
                  overflow.push({ element: 'specimen bed clips its drawing', rect: { width: live.scrollWidth, height: live.scrollHeight, bedWidth: live.clientWidth, bedHeight: live.clientHeight } });
                }
                const profiles = [...card.querySelectorAll('[data-glyph-profile]')].map((figure) => {
                  const tile = figure.querySelector('.glyph-tile').getBoundingClientRect();
                  return { top: tile.top, height: tile.height, textTop: figure.querySelector('figcaption').getBoundingClientRect().top };
                });
                const measurement = {
                  state: card.dataset.stateCard, top: box.top, height: box.height, width: box.width,
                  drawing: drawing ? drawing.getBoundingClientRect().top - box.top : null,
                  heading: card.querySelector('.card-heading').getBoundingClientRect().height,
                  // Each section of the card, keyed by its class or data attribute.
                  sections: Object.fromEntries([...card.children].map((child) => [
                    child.classList[0] ?? `${child.tagName}${Object.keys(child.dataset).map((key) => `[${key}]`).join('')}`,
                    child.getBoundingClientRect().top - box.top,
                  ])),
                  liveHeight: live ? live.getBoundingClientRect().height : null,
                  broken, overflow, profiles,
                };
                grouped.set(top, [...(grouped.get(top) ?? []), measurement]);
              }
              const familyRows = [...grouped.values()];
              // An artwork family, or one of only review blocks (Figma's Waveforms), has no cards
              // to measure; a family whose cards exist but measure nothing is a fault, never a skip.
              const cardless = !family.querySelector('.state-card');
              if (cardless && (family.classList.contains('family-row--artwork') || family.querySelector('[data-figma-block]'))) continue;
              // A component that is not built yet declares no states, and gives its reason instead.
              if (cardless && family.dataset.states === '[]' && family.querySelector('.family-identity .unavailable')) continue;
              if (!familyRows.length) throw new Error(`family ${family.dataset.family} has no measurable cards`);
              const capacity = getComputedStyle(family.querySelector('.state-cards')).gridTemplateColumns.split(' ').length;
              for (const [index, row] of familyRows.entries()) {
                const failed = [];
                if (spread(widths) > 1 || spread(row.map((card) => card.top)) > 1 || spread(row.map((card) => card.height)) > 1 ||
                    (index < familyRows.length - 1 && row.length !== capacity)) failed.push('I1');
                // A row is uniform when every card draws, aligned, or no card draws (a Figma line of
                // records or studies with no specimen). A row that mixes the two is not.
                const unevenPresence = (values) => values.some((value) => value === null) && values.some((value) => value !== null);
                const present = (values) => values.filter((value) => value !== null);
                const drawings = row.map((card) => card.drawing);
                if (unevenPresence(drawings) || spread(present(drawings)) > 1) failed.push('I2');
                if (spread(row.map((card) => card.heading)) > 1) failed.push('I3');
                if (row.some((card) => card.broken.length)) failed.push('I4');
                if (row.some((card) => card.profiles.length && ['top', 'height', 'textTop'].some((key) => spread(card.profiles.map((profile) => profile[key])) > 1))) failed.push('I5');
                if (row.some((card) => card.overflow.length)) failed.push('I6');
                const sectionKeys = new Set(row.flatMap((card) => Object.keys(card.sections)));
                const liveHeights = row.map((card) => card.liveHeight ?? null);
                if ([...sectionKeys].some((key) => spread(row.flatMap((card) => key in card.sections ? [card.sections[key]] : [])) > 1) ||
                    unevenPresence(liveHeights) || spread(present(liveHeights)) > 1) failed.push('I7');
                out.push({ family: family.dataset.family, index, capacity, failed, row });
              }
            }
            return { rows: out, page: { scrollWidth: document.documentElement.scrollWidth, innerWidth } };
          }, tab);
          assert.ok(result.rows.length > 0, `${width}px / ${tab}: no rows measured`);
          families += new Set(result.rows.map((row) => row.family)).size;
          const tabFailures = [];
          for (const row of result.rows) {
            rows++;
            cards += row.row.length;
            if (row.row.length > 1) multiCardRows++;
            layouts.add(`${row.capacity} columns / ${row.row[0].width.toFixed(2)}px`);
            for (const invariant of row.failed) counts[invariant]++;
            if (row.failed.some((invariant) => !reportOnly.has(invariant))) tabFailures.push({ width, font, tab, disclosure, ...row });
          }
          if (result.page.scrollWidth > result.page.innerWidth) {
            counts.I6++;
            tabFailures.push({ width, font, tab, disclosure, family: 'document', failed: ['I6'], ...result.page });
          }
          // First five offending rows per tab, with bounded text/overflow samples.
          for (const failure of tabFailures.slice(0, 5)) t.diagnostic(JSON.stringify(failure, (key, value) =>
            ['broken', 'overflow'].includes(key) ? value.slice(0, 5) : value));
          failures.push(...tabFailures.map(({ family, index, failed }) => ({ width, font, tab, disclosure, family, index, failed })));
        }
      }
      t.diagnostic(`${width}px${font ? `, ${font}` : ''}, summed over ${disclosureStates.length} disclosure states: ${families} families, ${rows} rows (${multiCardRows} multi-card), ${cards} cards; failing rows ${JSON.stringify(counts)} (report only: ${[...reportOnly].join(', ')}); ${[...layouts].join('; ')}`);
    }
    assert.equal(failures.length, 0, `${failures.length} offending rows/pages; ${JSON.stringify(failures.slice(0, 5))}`);
  } finally {
    await browser?.close();
    await rm(folder, { recursive: true, force: true });
  }
});
