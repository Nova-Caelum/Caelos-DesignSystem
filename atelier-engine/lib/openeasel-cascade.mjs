import { createRequire } from 'node:module';
import {validRenderer} from './openeasel-receipt.mjs'
import { draft } from './openeasel-draft.mjs';
import { hash } from './openeasel-lint.mjs';
import { actionRefusal } from './openeasel-platform.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');

// Only declarations with a single, unambiguous author cascade slot. A shorthand
// can win on one side and lose on another. Logical aliases can share a slot.
const longhand = /^(?:color|background-color|display|visibility|opacity|width|height|min-width|max-width|min-height|max-height|font-size|font-weight|line-height|letter-spacing|box-shadow|row-gap|column-gap|(?:margin|padding)-(?:top|right|bottom|left)|--[\w-]+)$/;
const name = value => typeof value === 'string' && /^[\w-]{1,64}$/.test(value);
const defaultRenderer = { deviceScaleFactor: 1, colorScheme: 'light', reducedMotion: 'reduce' };
const dimension = n => Number.isInteger(n) && n >= 1 && n <= 4096;
const record = v => v && typeof v === 'object' && !Array.isArray(v);

function validateSample({ id, width, height, root, action }, platform) {
  if (!name(id) || !dimension(width) || !dimension(height)) throw Error('Invalid sample or viewport');
  const parts = new Set();
  function visit({ tag, part, attrs = {}, text = '', children = [] }) {
    if (!['div', 'span', 'section', 'nav', 'p', 'ul', 'li', 'button', 'strong'].includes(tag) ||
        !name(part) || parts.has(part) || parts.size >= 32 || typeof text !== 'string' ||
        text.length > 1024 || !record(attrs) || !Array.isArray(children)) throw Error('Invalid fixture part');
    parts.add(part);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'type' && tag === 'button' && value === 'button') continue;
      if (!/^(?:id|class|title|role|disabled|hidden|tabindex|(?:aria|data)-[\w-]+)$/.test(key) ||
          typeof value !== 'string' || value.length > 256) throw Error('Invalid fixture attribute');
    }
    children.forEach(visit);
  }
  visit(root);
  if (action === undefined) return;
  if (!parts.has(action?.part)) throw Error('Unsupported sample action: unknown part');
  const refusal = actionRefusal(platform, action.type);
  if (refusal) throw Error('Unsupported sample action: ' + refusal);
}

// Headless Chromium does not hold :active for an emulated touch: a CDP touchStart,
// a held synthesized tap and touch-from-mouse all left it unmatched (159.0.8154.6,
// 2026-12-15), and a pointer press also matches :hover. A mobile press therefore
// forces the part's :active state through DevTools, the state a touch press holds,
// and checks that a probe rule on :active applies to that part alone. The forced
// state lasts as long as its DevTools session, so the session stays open until the
// page closes.
async function touchPress(page, part) {
  const session = await page.context().newCDPSession(page);
  await session.send('DOM.enable');
  await session.send('CSS.enable');
  await session.send('DOM.getDocument', { depth: 0 });
  const { result } = await session.send('Runtime.evaluate', { expression: 'window.parts.get(' + JSON.stringify(part) + ')' });
  const { nodeId } = await session.send('DOM.requestNode', { objectId: result.objectId });
  await session.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['active'] });
  return page.evaluate(part => {
    const probe = new CSSStyleSheet();
    probe.replaceSync(':active{--oe-pressed:yes}:hover{--oe-hovered:yes}');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, probe];
    const css = getComputedStyle(window.parts.get(part));
    const pressed = css.getPropertyValue('--oe-pressed') === 'yes' && css.getPropertyValue('--oe-hovered') !== 'yes';
    document.adoptedStyleSheets = document.adoptedStyleSheets.slice(0, -1);
    return pressed;
  }, part);
}

// Runs inside a fresh offline document. Never interpret fixture text as markup.
function mount({ root, sheets }) {
  window.parts = new Map();
  function build({ tag, part, attrs = {}, text = '', children = [] }) {
    const node = document.createElement(tag);
    window.parts.set(part, node);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    node.textContent = text;
    node.append(...children.map(build));
    return node;
  }
  document.body.append(build(root));
  document.adoptedStyleSheets = sheets.map(({ text }) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(text);
    return sheet;
  });
}

export async function activate(page, action, platform = 'desktop') {
  await page.mouse.move(-1, -1);
  if (!action) return;
  const node = await page.evaluateHandle(part => window.parts.get(part), action.part);
  if (platform === 'mobile' && action.type === 'press') {
    if (await touchPress(page, action.part)) return;
  } else if (action.type === 'focus') {
    for (let i = 0; i < 32; i++) {
      await page.keyboard.press('Tab');
      if (await node.evaluate(el => el.matches(':focus-visible'))) return;
    }
  } else {
    await node.hover({ timeout: 1500 });
    if (action.type === 'press') await page.mouse.down();
    const pseudo = action.type === 'press' ? ':active' : ':hover';
    if (await node.evaluate((el, pseudo) => el.matches(pseudo), pseudo)) return;
  }
  throw Error('Action was not observed');
}

// Compare the unmodified source with a second pass that adds non-inheriting
// witnesses at the original offsets. One proves this exact occurrence matched,
// another competes under the same selector, order, media and !important.
function measure(sheets) {
  const places = sheets.flatMap(sheet => sheet.places);
  const properties = [...new Set(places.map(p => p.property))];
  const parts = [...window.parts];
  const capture = () => parts.map(([, el]) => {
    const css = getComputedStyle(el);
    const { width, height, x, y } = el.getBoundingClientRect();
    const visible = width > 0 && height > 0 &&
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    return { visible, box: { x, y, width, height },
      computed: properties.map(key => css.getPropertyValue(key)) };
  });
  const baseline = capture();
  if (baseline.some(part => part.computed.some(value => value.length > 4096))) {
    return { reason: 'Excessive computed value' };
  }
  const register = name => CSS.registerProperty({ name, inherits: false, syntax: '*' });
  properties.forEach((_, i) => register('--oe-win-' + i));
  const probe = document.createElement('div').style;
  const substitutions = new Map();
  let n = 0;
  for (const [i, { text, places }] of sheets.entries()) {
    let from = 0, traced = '';
    for (const place of places) {
      const { end, raw, property } = place;
      probe.cssText = raw;
      if (probe.length !== 1 || probe[0] !== property) return { reason: 'Invalid declaration', index: n };
      const priority = probe.getPropertyPriority(property) ? ' !important' : '';
      register('--oe-hit-' + n);
      traced += text.slice(from, end) + ';--oe-hit-' + n + ':yes;--oe-win-' +
        properties.indexOf(property) + ':d' + n + priority + ';';
      // A declaration can win yet fail substitution. Let the browser resolve
      // nested variables and fallbacks at the same element before reporting it.
      const value = probe.getPropertyValue(property);
      if (/\bvar\(/i.test(value)) {
        const token = '--oe-value-' + n;
        register(token);
        substitutions.set(n, token);
        traced += token + ':' + value + ';';
      }
      from = end;
      n++;
    }
    document.adoptedStyleSheets[i].replaceSync(traced + text.slice(from));
  }
  if (JSON.stringify(capture()) !== JSON.stringify(baseline)) return { reason: 'Probe changed rendering' };
  const rows = [];
  for (const [index, place] of places.entries()) {
    const key = properties.indexOf(place.property);
    const before = rows.length;
    for (const [i, [part, el]] of parts.entries()) {
      const css = getComputedStyle(el);
      if (css.getPropertyValue('--oe-hit-' + index) !== 'yes') continue;
      const marker = css.getPropertyValue('--oe-win-' + key);
      const winner = places[Number(marker.slice(1))];
      if (winner?.property !== place.property) return { reason: 'Unresolved winner', index };
      let resolved;
      if (winner === place && substitutions.has(index)) {
        resolved = css.getPropertyValue(substitutions.get(index)).trim();
        if (!resolved.trim() || !CSS.supports(place.property, resolved)) {
          return { reason: 'Unresolved or invalid variable substitution', index };
        }
      }
      const { visible, box, computed } = baseline[i];
      rows.push({ index, part, status: winner === place ? 'winner' : 'loser',
        winner: winner.occurrence, visible, box, computed: computed[key], ...(resolved && {resolved}) });
    }
    if (before === rows.length) rows.push({ index, part: null, status: 'inactive', winner: null, visible: null, computed: null });
  }
  return { rows };
}

async function observe(browser, platform, { width, height, root, action }, sheets, renderer) {
  const mobile = platform === 'mobile';
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block', viewport: { width, height },
    isMobile: mobile, hasTouch: mobile, ...renderer });
  try {
    await page.setContent('<!doctype html><meta name="viewport" content="width=device-width">' +
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\';style-src \'unsafe-inline\'"><body>');
    await page.evaluate(mount, { root, sheets });
    await activate(page, action, platform);
    return await page.evaluate(measure, sheets);
  } finally {
    await page.close();
  }
}

// Author declarations on named parts only. Visibility is CSS visibility with a
// nonempty box, not pixel coverage, occlusion, or proof of semantic ownership.
export async function observeCascade({ platform, files, order, samples, renderer = defaultRenderer }) {
  renderer = structuredClone(renderer);
  if (!validRenderer(renderer)) throw Error('Invalid observation renderer');
  if (!['desktop', 'mobile'].includes(platform) || !record(files) ||
      !Array.isArray(order) || !order.length || order.length > 8 ||
      new Set(order).size !== order.length || Object.keys(files).length !== order.length ||
      !order.every(file => typeof file === 'string' && file.endsWith('.css') &&
        Object.hasOwn(files, file) && typeof files[file] === 'string' && files[file].length <= 32768) ||
      !Array.isArray(samples) || !samples.length || samples.length > 12 ||
      new Set(samples.map(s => s.id)).size !== samples.length || JSON.stringify(samples).length > 131072) {
    throw Error('Invalid or excessive cascade request');
  }
  // Keep the validated tree and recorded hash together across async browser work.
  samples = structuredClone(samples);
  for (const sample of samples) validateSample(sample, platform);
  const matrix = samples.map(({ id, width, height, root, action = null }) => ({
    id, width, height, action, fixture: hash(root),
  }));
  const result = { version: 1, platform, browser: null, renderer: { ...renderer },
    samples: matrix, sources: [], rows: [], gaps: [] };
  const { sources, rows, gaps } = result;
  const sheets = order.map(file => {
    const text = files[file];
    const source = draft({ entry: file, files: { [file]: text } });
    sources.push(...source.inventory.files);
    gaps.push(...source.gaps);
    if (/--oe-|\\|url\s*\(|@(?!media\b|supports\b|layer\b)/i.test(text)) gaps.push({ file, reason: 'Unsupported stylesheet' });
    for (const p of source.places) {
      if (!longhand.test(p.property) || p.selectors.length !== 1 ||
          /::|:(?:before|after|visited|first-line|first-letter)\b/i.test(p.selectors[0]) ||
          /\brevert(?:-layer)?\b/i.test(p.value)) {
        gaps.push({ occurrence: p.occurrence, reason: 'Unsupported declaration or selector' });
      }
    }
    return { text, places: source.places };
  });
  const places = sheets.flatMap(sheet => sheet.places);
  if (!places.length || places.length > 128) gaps.push({ reason: 'Missing or excessive declarations' });
  if (gaps.length) return result;
  const browser = await chromium.launch({ timeout: 10000 }).catch(() => null);
  if (!browser) {
    gaps.push({ reason: 'Chromium unavailable' });
    return result;
  }
  result.browser = browser.version();
  const observationBudgetMs = 20000;
  const deadline = AbortSignal.timeout(observationBudgetMs);
  const abort = () => { void browser.close().catch(() => {}); };
  deadline.addEventListener('abort', abort, {once:true});
  const seen = new Set();
  try {
    for (const sample of samples) {
      const observation = await observe(browser, platform, sample, sheets, renderer).catch(() => ({
        reason: browser.isConnected() ? 'Sample could not be observed' : 'Browser closed or time limit exceeded',
      }));
      if (observation.reason) {
        gaps.push({ sample: sample.id, occurrence: places[observation.index]?.occurrence ?? null, reason: observation.reason });
        continue;
      }
      for (const { index, ...row } of observation.rows) {
        const place = places[index];
        if (row.part !== null) seen.add(place.occurrence);
        rows.push({ ...place, sample: sample.id, ...row });
      }
    }
  } finally {
    deadline.removeEventListener('abort', abort);
    await browser.close();
  }
  for (const { occurrence } of places) {
    if (!seen.has(occurrence)) gaps.push({ occurrence, reason: 'No matched part across samples' });
  }
  return result;
}
