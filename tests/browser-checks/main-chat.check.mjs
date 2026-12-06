import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';

const root = new URL('../../', import.meta.url);
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('generated/icons/MainChatIcon.tsx', root))],
  bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic', write: false,
  plugins: [{ name: 'css-tested-in-browser', setup(builder) {
    builder.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' }));
  } }],
});
// Resolve the JSX runtime before importing the bundled component from a data URL.
const compiled = outputFiles[0].text.replaceAll('"react/jsx-runtime"', JSON.stringify(import.meta.resolve('react/jsx-runtime')));
const { MainChatIcon } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
const tokens = await readFile(new URL('generated/tokens.css', root), 'utf8');
const css = await readFile(new URL('assets/icons/main-chat/main-chat.css', root), 'utf8');
const light = JSON.parse(await readFile(new URL('token_catalog/00-semantic.light.tokens.json', root), 'utf8'));
const lightColors = Object.entries(light.sys.color).map(([role, token]) =>
  `--sys-color-${role}: var(--${token.$value.slice(1, -1).replaceAll('.', '-')});`).join('\n');
const parentPaint = 'body { color: var(--sys-color-action-blue-hover); background: var(--sys-color-ground); }';

test('Main Chat uses live tokens in both themes, densities and optical variants', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    for (const theme of ['dark', 'light']) for (const density of ['default', 'comfortable']) {
      const markup = ['large', 'small'].map((opticalVariant) => renderToStaticMarkup(createElement(MainChatIcon,
        { opticalVariant, density, label: opticalVariant === 'small' ? 'Main Chat' : undefined }))).join('');
      await page.setContent(`<html><head><style>${tokens}\n${css}\n${parentPaint}\n:root { ${theme === 'light' ? lightColors : ''} }</style></head><body>${markup}</body></html>`);
      const actual = await page.locator('.caelos-main-chat-icon').evaluateAll((icons) => icons.map((icon) => ({
        frame: [getComputedStyle(icon).inlineSize, getComputedStyle(icon).blockSize],
        strokes: [...icon.querySelectorAll('path')].map((p) => getComputedStyle(p).strokeWidth),
        fillRule: getComputedStyle(icon.querySelector('path[fill-rule]')).fillRule,
        fill: getComputedStyle(icon.querySelector('path[fill-rule]')).fill,
        ink: getComputedStyle(icon).color,
        role: icon.getAttribute('role'), hidden: icon.getAttribute('aria-hidden'), label: icon.getAttribute('aria-label'),
      })));
      assert.deepEqual(actual.map(({ frame }) => frame), Array(2).fill(Array(2).fill(density === 'default' ? '20px' : '24px')));
      assert.deepEqual(actual[0].strokes.filter((_, i) => i !== 1), ['1px', '1px']);
      assert.deepEqual(actual[1].strokes, ['1.667px', '0.45px', '1.667px']);
      for (const icon of actual) {
        assert.equal(icon.fillRule, 'evenodd');
        assert.equal(icon.fill, icon.ink);
      }
      assert.equal(actual[0].hidden, 'true');
      assert.equal(actual[0].role, null);
      assert.equal(actual[1].role, 'img');
      assert.equal(actual[1].label, 'Main Chat');
      assert.equal(actual[1].hidden, null);
      await page.addStyleTag({ content: 'body { color: var(--sys-color-text-primary); }' });
      const recolored = await page.locator('[data-optical-variant="small"] path[fill-rule]').evaluate((p) => getComputedStyle(p).fill);
      assert.notEqual(recolored, actual[1].fill);
      // A token change must reach both Small outline paths, without changing the alpha contour.
      await page.addStyleTag({ content: ':root { --base-border-px-1-667: var(--base-border-px-2); }' });
      assert.deepEqual(await page.locator('[data-optical-variant="small"] path').evaluateAll((paths) =>
        paths.map((p) => getComputedStyle(p).strokeWidth)), ['2px', '0.45px', '2px']);
    }
  } finally {
    await browser.close();
  }
});
