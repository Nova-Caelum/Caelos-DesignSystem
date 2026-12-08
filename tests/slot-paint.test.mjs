import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = path.join(root, 'tests/fixtures/slot-paint');
const generator = path.join(root, 'scripts/generate-slot-paint.mjs');
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

function generate(t, catalog) {
  const folder = mkdtempSync(path.join(tmpdir(), 'caelos-slot-paint-'));
  const out = path.join(folder, 'slots');
  t.after(() => rmSync(folder, { force: true, recursive: true }));
  let source = catalog;
  if (!source) {
    source = path.join(folder, 'token_catalog');
    mkdirSync(source);
    copyFileSync(
      path.join(fixture, 'token_catalog/05-product-units.fixture.json'),
      path.join(source, '05-product-units.tokens.json'),
    );
  }
  const result = spawnSync(process.execPath, [generator, '--catalog', source, '--out', out], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return out;
}

function ruleDeclarations(css, selector) {
  const start = css.indexOf(`${selector} {`);
  assert.notEqual(start, -1, `missing selector:\n${selector}\n\n${css}`);
  const end = css.indexOf('}', start);
  assert.notEqual(end, -1, `unterminated rule for ${selector}`);
  return css.slice(start + selector.length + 2, end);
}

test('slot paint paints a draft entry role on bare and part selectors before named parts', (t) => {
  const out = generate(t);
  const css = readFileSync(path.join(out, 'units.chat.fixture-composer.css'), 'utf8');
  const readme = readFileSync(path.join(out, 'README.md'), 'utf8');

  const toolbarBare = '[data-caelos-slot="units.chat.fixture-composer/toolbar"]'.repeat(3);
  const toolbarParts = '[data-caelos-slot^="units.chat.fixture-composer/toolbar."]'.repeat(3);
  const slotWideRule = ruleDeclarations(css, `${toolbarBare},\n${toolbarParts}`);
  assert.match(slotWideRule, /height:\s*var\(--units-chat-fixture-composer-control-size\);/u);
  assert.match(slotWideRule, /border-radius:\s*var\(--units-chat-fixture-composer-control-radius\);/u);
  assert.match(slotWideRule, /color:\s*var\(--units-chat-fixture-composer-supporting\);/u);
  assert.doesNotMatch(slotWideRule, /width|font-size/u);

  assert.match(css, /\[data-caelos-slot="units\.chat\.fixture-composer\/toolbar\.send"\][^{]*\{[^}]*background-color:\s*var\(--units-chat-fixture-composer-send-fill\);/su);
  assert.ok(css.indexOf(toolbarParts) < css.indexOf('[data-caelos-slot="units.chat.fixture-composer/toolbar.send"]'));
  assert.doesNotMatch(css, /(?:#[\da-f]{3,8}|(?:rgb|hsl)a?\()/iu);
  assert.match(readme, /units\.chat\.fixture-composer.*toolbar\.mysteryGlow.*not painted/iu);
  assert.match(readme, /units\.chat\.fixture-composer.*toolbar\.modelSize.*not painted/iu);
  assert.match(readme, /units\.chat\.fixture-composer.*toolbar\.replySize.*not painted/iu);
});

test('controlSize sets height slot-wide and width only on icon shapes', (t) => {
  const out = generate(t);
  const css = readFileSync(path.join(out, 'units.chat.fixture-composer.css'), 'utf8');
  const toolbarBare = '[data-caelos-slot="units.chat.fixture-composer/toolbar"]'.repeat(3);
  const toolbarParts = '[data-caelos-slot^="units.chat.fixture-composer/toolbar."]'.repeat(3);
  const slotWideRule = ruleDeclarations(css, `${toolbarBare},\n${toolbarParts}`);
  const widthRules = [...css.matchAll(/(\[data-caelos-slot[^{}]+)\s*\{([^{}]*)\}/gu)]
    .filter((match) => /\bwidth:/u.test(match[2]));

  assert.match(slotWideRule, /height:\s*var\(--units-chat-fixture-composer-control-size\);/u);
  assert.match(slotWideRule, /min-height:\s*var\(--units-chat-fixture-composer-control-size\);/u);
  assert.equal(widthRules.length, 1, css);
  assert.match(widthRules[0][2], /width:\s*var\(--units-chat-fixture-composer-control-size\);/u);
  assert.match(widthRules[0][2], /min-width:\s*var\(--units-chat-fixture-composer-control-size\);/u);
  for (const selector of widthRules[0][1].split(',')) {
    assert.match(selector, /\[data-caelos-shape="icon"\]\s*$/u);
  }
  assert.doesNotMatch(css, /font-size:\s*var\(--units-chat-fixture-composer-control-size\)/u);
});

test('lowercase size, lineHeight, and inset paint editor typography and spacing', (t) => {
  const out = generate(t);
  const css = readFileSync(path.join(out, 'units.chat.fixture-composer.css'), 'utf8');
  const editorBare = '[data-caelos-slot="units.chat.fixture-composer/editor"]'.repeat(3);
  const editorParts = '[data-caelos-slot^="units.chat.fixture-composer/editor."]'.repeat(3);
  const editorRule = ruleDeclarations(css, `${editorBare},\n${editorParts}`);

  assert.match(editorRule, /font-size:\s*var\(--units-chat-fixture-composer-editor-size\);/u);
  assert.match(editorRule, /line-height:\s*var\(--units-chat-fixture-composer-editor-line\);/u);
  assert.match(editorRule, /padding-inline:\s*var\(--units-chat-fixture-composer-editor-inset\);/u);
});

test('slot paint sizes icon-only controls and part paint beats later app-kit and slot-wide rules', async (t) => {
  const out = generate(t);
  const css = readFileSync(path.join(out, 'units.chat.fixture-composer.css'), 'utf8');
  const tokens = [
    readFileSync(path.join(root, 'generated/tokens.css'), 'utf8'),
    readFileSync(path.join(fixture, 'tokens.css'), 'utf8'),
  ].join('\n');
  assert.doesNotMatch(css, /!important|kit-button/iu);

  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.setContent(`
    <style>
      ${tokens}
      ${css}
      .kit-button { width: 48px; height: 48px; border-radius: 50%; color: rgb(1, 2, 3); }
      .kit-button--primary { background-color: rgb(194, 91, 98); }
    </style>
    <i id="control-size" style="width: var(--units-chat-fixture-composer-control-size)"></i>
    <i id="control-radius" style="border-radius: var(--units-chat-fixture-composer-control-radius)"></i>
    <i id="send-fill" style="background-color: var(--units-chat-fixture-composer-send-fill)"></i>
    <i id="send-foreground" style="color: var(--units-chat-fixture-composer-send-foreground)"></i>
    <i id="disabled" style="color: var(--units-chat-fixture-composer-disabled)"></i>
    <button id="commands" class="kit-button" data-caelos-slot="units.chat.fixture-composer/toolbar.commands" data-caelos-shape="icon" aria-label="Commands"></button>
    <button id="model" class="kit-button" data-caelos-slot="units.chat.fixture-composer/toolbar.model">Sonnet 5</button>
    <button id="send" class="kit-button kit-button--primary" data-caelos-slot="units.chat.fixture-composer/toolbar.send" data-caelos-shape="icon" aria-label="Send"></button>
    <button id="live" class="kit-button" data-caelos-slot="units.chat.fixture-composer/toolbar.live" data-caelos-shape="icon" aria-label="Live" disabled></button>
  `);

  const computed = (selector, property) => page.locator(selector).evaluate(
    (element, name) => getComputedStyle(element).getPropertyValue(name),
    property,
  );
  const controlSize = await computed('#control-size', 'width');
  const controlRadius = await computed('#control-radius', 'border-top-left-radius');
  assert.equal(controlSize, '34px');
  assert.equal(controlRadius, '12px');
  assert.equal(await computed('#commands', 'width'), controlSize);
  assert.equal(await computed('#commands', 'height'), controlSize);
  assert.equal(await computed('#commands', 'border-top-left-radius'), controlRadius);
  assert.ok(Number.parseFloat(await computed('#model', 'width')) > Number.parseFloat(controlSize));
  assert.equal(await computed('#model', 'height'), controlSize);
  assert.equal(await computed('#send', 'background-color'), await computed('#send-fill', 'background-color'));
  assert.equal(await computed('#send', 'color'), await computed('#send-foreground', 'color'));
  assert.equal(await computed('#live', 'color'), await computed('#disabled', 'color'));
});

test('two slot-wide roles that assign one property still fail generation', (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), 'caelos-slot-paint-conflict-'));
  t.after(() => rmSync(folder, { force: true, recursive: true }));
  const catalog = path.join(folder, 'token_catalog');
  const out = path.join(folder, 'slots');
  mkdirSync(catalog);
  const fixtureCatalog = JSON.parse(readFileSync(path.join(fixture, 'token_catalog/05-product-units.fixture.json'), 'utf8'));
  fixtureCatalog.units.chat['fixture-composer'].$extensions['app.caelos'].slotRoles.toolbar.text = 'fixture/send-fill';
  writeFileSync(path.join(catalog, '05-product-units.tokens.json'), `${JSON.stringify(fixtureCatalog, null, 2)}\n`);

  const result = spawnSync(process.execPath, [generator, '--catalog', catalog, '--out', out], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /assigns both .* and .* to color on units\.chat\.fixture-composer\/toolbar/u);
});

test('the real catalog generates composer slot paint', (t) => {
  const out = generate(t, path.join(root, 'token_catalog'));
  const css = readFileSync(path.join(out, 'units.chat.composer-root.css'), 'utf8');
  assert.match(css, /background-color:\s*var\(--units-chat-composer-root-send-fill\);/u);
  assert.match(css, /font-size:\s*var\(--units-chat-composer-root-editor-size\);/u);
  assert.match(css, /\[data-caelos-slot\^="units\.chat\.composer-root\/toolbar\."\]/u);
});
