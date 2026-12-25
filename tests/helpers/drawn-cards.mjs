// What the browser checks of the written cards share: a real browser, and a page with some cards on it.
import { createRequire } from 'node:module';

import { bundle, cssOf, folder, tokens } from './written-cards.mjs';

const { chromium, webkit } = createRequire(import.meta.url)('playwright');
const still = '*, *::before { transition: none !important; animation: none !important; }';
const WINDOW = [1000, 800];

export const chrome = () => chromium.launch();

// CI installs the WebKit that this Playwright wants. A machine with another build names it.
export async function safari() {
  try {
    return await webkit.launch({ executablePath: process.env.CAELOS_WEBKIT_EXECUTABLE || undefined });
  } catch (error) {
    throw new Error(`WebKit does not start. Run "npx playwright install webkit", or set CAELOS_WEBKIT_EXECUTABLE to the pw_run.sh of an installed build. ${error.message}`);
  }
}

// A page with some JSX drawn on it by React, from the written `files` of `platform`. C holds the components,
// `app` is code of the page itself, and page.messages is what the browser and React had to say.
export async function draw(browser, files, platform, jsx, { css = '', html = '', app = '', size: [width, height] = WINDOW } = {}) {
  const page = await browser.newPage({ viewport: { width, height } });
  page.messages = [];
  page.on('console', (message) => { if (['error', 'warning'].includes(message.type())) page.messages.push(message.text()); });
  page.on('pageerror', (error) => page.messages.push(error.message));
  const script = await bundle(files, `
    import { useRef, useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import * as C from '${folder(platform)}index';
    ${app}
    flushSync(() => createRoot(document.getElementById('app')!).render(<>${jsx}</>));
  `, { format: 'iife' });
  await page.setContent(`<!doctype html><style>${tokens}\n${still}\n${css}\n${cssOf(files)}</style><div id="app"></div>${html}`);
  await page.addScriptTag({ content: script });
  return page;
}

export const computed = (page, selector, names, pseudo) => page.$eval(selector, (element, [keys, layer]) => {
  const style = getComputedStyle(element, layer);
  return Object.fromEntries(keys.map((key) => [key, style[key]]));
}, [names, pseudo]);
