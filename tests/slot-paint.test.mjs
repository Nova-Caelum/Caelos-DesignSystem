import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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

test('toolbar.sendFill generates token-only slot paint and records unknown suffixes', (t) => {
  const out = generate(t);
  const css = readFileSync(path.join(out, 'units.chat.fixture-composer.css'), 'utf8');
  const readme = readFileSync(path.join(out, 'README.md'), 'utf8');

  assert.match(css, /\[data-caelos-slot="units\.chat\.fixture-composer\/toolbar\.send"\][^{]*\{[^}]*background-color:\s*var\(--units-chat-fixture-composer-send-fill\);/su);
  assert.doesNotMatch(css, /(?:#[\da-f]{3,8}|(?:rgb|hsl)a?\()/iu);
  assert.match(readme, /units\.chat\.fixture-composer.*toolbar\.mysteryGlow.*not painted/iu);
});

test('slot paint beats later app-kit class state rules without important or app-class names', async (t) => {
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
      .kit-button--primary { background-color: rgb(194, 91, 98); color: rgb(237, 227, 207); }
      .kit-button--primary:hover { background-color: rgb(201, 133, 137); }
      .kit-button--primary:is([aria-disabled="true"], :disabled) { color: rgb(155, 149, 139); }
    </style>
    <button class="kit-button--primary" data-caelos-slot="units.chat.fixture-composer/toolbar.send">Send</button>
  `);

  const button = page.locator('button');
  const computed = (property) => button.evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property);
  assert.equal(await computed('background-color'), 'rgb(103, 139, 236)');
  await button.hover();
  assert.equal(await computed('background-color'), 'rgb(103, 139, 236)');
  await button.evaluate((element) => element.setAttribute('aria-disabled', 'true'));
  assert.equal(await computed('color'), 'rgb(83, 84, 110)');
  await button.evaluate((element) => {
    element.removeAttribute('aria-disabled');
    element.setAttribute('disabled', '');
  });
  assert.equal(await computed('color'), 'rgb(83, 84, 110)');
});

test('the real catalog generates composer slot paint', (t) => {
  const out = generate(t, path.join(root, 'token_catalog'));
  const css = readFileSync(path.join(out, 'units.chat.composer-root.css'), 'utf8');
  assert.match(css, /background-color:\s*var\(--units-chat-composer-root-send-fill\);/u);
});
