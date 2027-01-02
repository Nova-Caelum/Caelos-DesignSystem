#!/usr/bin/env node

import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { copyAttributes, copyEvidence, declaredCopyStates, groupCopies, unnamedReason } from '../lib/copy-states.mjs';
import { isScopedLocator, observedLocatorKind, scopedLocatorProblem } from '../lib/craft-anchors.mjs';

const require = createRequire(import.meta.url);

const styleProperties = [
  'background-color',
  'color',
  'border-top-color',
  'border-top-width',
  'border-top-left-radius',
  'width',
  'height',
  'padding-top',
  'padding-left',
  'font-size',
  'font-weight',
  'line-height',
  'opacity',
];

class ObserveError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ObserveError';
  }
}

export async function requireHttp200(url, label) {
  if (typeof url !== 'string' || url.length === 0) {
    throw new ObserveError(`observe ${label}Url is missing. Next: set observe.json field "${label}Url" to the running ${label}.`);
  }
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
  } catch {
    throw new ObserveError(`start the ${label} app at ${url}, then resume with ae try --resume`);
  }
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function locatorLabel(observedAs) {
  if (observedAs.within) return `(${observedAs.role} within ${locatorLabel(observedAs.within)})`;
  if (observedAs.inside) {
    const child = observedAs.tag ?? `part ${JSON.stringify(observedAs.part)}`;
    return `(${child} inside ${JSON.stringify(observedAs.inside)})`;
  }
  if (typeof observedAs.part === 'string') return `(part ${JSON.stringify(observedAs.part)})`;
  return `(${observedAs.role}, ${JSON.stringify(observedAs.name)})`;
}

function validateInputs({ url, wireframe, pageStates }) {
  if (typeof url !== 'string' || url.length === 0) {
    throw new ObserveError('observe url is missing. Next: set observe.json field "url" to the running original.');
  }
  if (!object(wireframe) || !Array.isArray(wireframe.needs)) {
    throw new ObserveError('wireframe field "needs" must be an array. Next: fix wireframe.json and rerun Observe.');
  }
  if (!Array.isArray(pageStates) || pageStates.length === 0) {
    throw new ObserveError('observe pageStates must be a non-empty array. Next: add at least one named page state.');
  }

  const needsById = new Map();
  for (const [index, need] of wireframe.needs.entries()) {
    if (!object(need) || typeof need.id !== 'string' || need.id.length === 0) {
      throw new ObserveError(`wireframe need ${index + 1} has no id. Next: fix wireframe.json and rerun Observe.`);
    }
    if (needsById.has(need.id)) {
      throw new ObserveError(`wireframe repeats need ${JSON.stringify(need.id)}. Next: give every need a unique id.`);
    }
    needsById.set(need.id, need);
    if (need.observedAs !== undefined && !observedLocatorKind(need.observedAs)) {
      throw new ObserveError(
        `need ${JSON.stringify(need.id)} has an invalid observedAs. Next: give it non-empty role and name strings, a part matching ^[a-z][a-z0-9-]*$, a within or inside locator, or remove observedAs.`,
      );
    }
  }
  for (const need of needsById.values()) {
    const problem = scopedLocatorProblem(need, needsById);
    if (problem) throw new ObserveError(`need ${JSON.stringify(need.id)} ${problem}. Next: fix wireframe.json and rerun Observe.`);
  }

  const stateNames = new Set();
  for (const [index, state] of pageStates.entries()) {
    if (!object(state) || typeof state.name !== 'string' || state.name.length === 0) {
      throw new ObserveError(`page state ${index + 1} has no name. Next: give every page state a non-empty name.`);
    }
    if (stateNames.has(state.name)) {
      throw new ObserveError(`page state ${JSON.stringify(state.name)} is repeated. Next: give every page state a unique name.`);
    }
    stateNames.add(state.name);
    if (!Array.isArray(state.before)) {
      throw new ObserveError(
        `page state ${JSON.stringify(state.name)} field "before" must be an array. Next: list its setup actions, or use an empty array.`,
      );
    }
  }
  return needsById;
}

async function loadChromium() {
  try {
    // The pre-commit hook tests a staged snapshot without its own node_modules.
    // CommonJS resolution honors the NODE_PATH that the hook exports for that snapshot.
    const { chromium } = require('playwright');
    return chromium;
  } catch (error) {
    throw new ObserveError(
      `Playwright is unavailable: ${error.message}. Next: restore the design-system checkout dependencies and rerun Observe.`,
    );
  }
}

function locatorTarget(target) {
  return object(target)
    && typeof target.role === 'string' && target.role.length > 0
    && typeof target.name === 'string' && target.name.length > 0;
}

function beforeActionKind(action) {
  if (!object(action)) return null;
  if (
    locatorTarget(action.fill)
    && typeof action.value === 'string'
    && action.click === undefined
    && action.select === undefined
  ) return 'fill';
  if (
    locatorTarget(action.click)
    && action.fill === undefined
    && action.select === undefined
    && action.value === undefined
  ) return 'click';
  if (
    locatorTarget(action.select)
    && typeof action.value === 'string'
    && action.fill === undefined
    && action.click === undefined
  ) return 'select';
  return null;
}

async function applyBeforeActions(page, state) {
  for (const [index, action] of state.before.entries()) {
    const label = `page state ${JSON.stringify(state.name)} before action ${index + 1}`;
    const kind = beforeActionKind(action);
    if (kind === null) {
      throw new ObserveError(
        `${label} is not a fill, click, or select action. Next: use {"fill":{"role":"...","name":"..."},"value":"..."}, {"click":{"role":"...","name":"..."}}, or {"select":{"role":"...","name":"..."},"value":"..."}.`,
      );
    }
    const target = action[kind];
    const locator = namedLocator(page, target);
    const count = await locator.count();
    if (count !== 1) {
      throw new ObserveError(
        `${label} locator ${locatorLabel(target)} matched ${count} elements. Next: correct the action locator so it matches exactly one element.`,
      );
    }
    try {
      if (kind === 'fill') await locator.fill(action.value);
      else if (kind === 'select') await locator.selectOption(action.value);
      else await locator.click();
    } catch (error) {
      throw new ObserveError(
        `${label} could not ${kind} ${locatorLabel(target)}: ${error.message.split('\n')[0]}. Next: check that the element is visible and not covered at this point, or add the action that reveals it first.`,
      );
    }
  }
}

const readyLimitMs = 15000;

// A page that is still inert after load (an app splash) is not ready for a person
// either: wait for it to release before acting or reading, and refuse by name if it never does.
async function waitForReady(page, state) {
  try {
    await page.waitForFunction(() => document.querySelector('[inert]') === null, null, { timeout: readyLimitMs });
  } catch {
    throw new ObserveError(
      `page state ${JSON.stringify(state.name)}: the page was still inert ${readyLimitMs}ms after loading (a splash screen or a modal open at load). Next: make the page interactive at load, or give the state a before action that closes what holds it, then rerun Observe.`,
    );
  }
}

const settleLimitMs = 5000;

// Read a state only after its finite animations and transitions end; an opening menu
// read mid-fade records values the page never rests at. Infinite animations are skipped.
async function settleAnimations(page, state) {
  const running = await page.evaluate(async (limit) => {
    const frames = () => new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    });
    const finite = () => document.getAnimations().filter((animation) => {
      const end = animation.effect?.getComputedTiming().endTime;
      return animation.playState === 'running' && Number.isFinite(end);
    });
    const deadline = Date.now() + limit;
    // Transitions often start a frame or two after the action; one may also start
    // when another ends. Wait frames, then settle, until a pass finds none running.
    for (;;) {
      await frames();
      const current = finite();
      if (current.length === 0) return [];
      const remaining = deadline - Date.now();
      const timedOut = new Promise((resolve) => { setTimeout(resolve, Math.max(remaining, 0), 'timeout'); });
      const settled = Promise.all(current.map((animation) => animation.finished.catch(() => null)));
      if (await Promise.race([settled, timedOut]) === 'timeout') {
        return finite().map((animation) => {
          const target = animation.effect?.target;
          const label = target?.getAttribute?.('aria-label') || target?.getAttribute?.('role') || target?.tagName || 'unknown';
          return `${label} (${animation.transitionProperty ?? animation.animationName ?? 'animation'})`;
        });
      }
    }
  }, settleLimitMs);
  if (running.length > 0) {
    throw new ObserveError(
      `page state ${JSON.stringify(state.name)} still had animations running after ${settleLimitMs}ms: ${running.join(', ')}. Next: give the page state a before action that ends them, or check the page for a stuck transition, then rerun Observe.`,
    );
  }
}

async function readElement(locator, attributeNames = []) {
  const visible = await locator.isVisible();
  return locator.evaluate((node, { properties, visible: isVisible, attributeNames }) => {
    const computed = getComputedStyle(node);
    const rectangle = node.getBoundingClientRect();
    return {
      measurement: {
        disabled: node.hasAttribute('disabled') || node.getAttribute('aria-disabled') === 'true',
        visible: isVisible,
        box: [rectangle.width, rectangle.height],
        text: (node.textContent ?? '').trim(),
        style: Object.fromEntries(properties.map(property => [property, computed.getPropertyValue(property).trim()])),
      },
      attributes: Object.fromEntries(attributeNames.map(name => [name, node.getAttribute(name)])),
    };
  }, { properties: styleProperties, visible, attributeNames });
}

const partSelector = part => `[data-part="${part}"]`;

function namedLocator(scope, { role, name }) {
  return scope.getByRole(role, { name, exact: true });
}

async function readCopies(locator, declarations) {
  const copies = [];
  const count = await locator.count();
  for (let index = 0; index < count; index += 1) {
    const element = locator.nth(index);
    const sample = await readElement(element, copyAttributes);
    copies.push({ locator: element, ...sample, ...copyEvidence(sample.attributes, declarations) });
  }
  return copies;
}

function pageCopies(page, state, needsById) {
  const owners = new Map();
  async function withinCopies(need) {
    if (owners.has(need.id)) return owners.get(need.id);
    const { role, within } = need.observedAs;
    const owner = namedLocator(page, within);
    const count = await owner.count();
    if (count !== 1) {
      throw new ObserveError(
        `need ${JSON.stringify(need.id)} within owner ${locatorLabel(within)} matched ${count} elements in page state ${JSON.stringify(state.name)}. Next: the owner must match exactly one element.`,
      );
    }
    const copies = await readCopies(owner.getByRole(role, { includeHidden: true }), need.states);
    owners.set(need.id, copies);
    return copies;
  }

  return async function copiesFor(need) {
    const locator = need.observedAs;
    if (locator.within) return withinCopies(need);
    if (!locator.inside) {
      const matches = locator.part === undefined ? namedLocator(page, locator) : page.locator(partSelector(locator.part));
      return readCopies(matches, need.states);
    }
    const owner = needsById.get(locator.inside);
    const copies = await withinCopies(owner);
    const owners = await Promise.all(copies.map(copy => copy.locator.elementHandle()));
    const children = namedLocator(page, owner.observedAs.within).locator(locator.tag ?? partSelector(locator.part));
    const output = [];
    const filled = new Set();
    for (const child of await children.all()) {
      // A copy can hold another copy, so a child belongs to the nearest one.
      const index = await child.evaluate((node, elements) => {
        let parent = node.parentElement;
        while (parent && !elements.includes(parent)) parent = parent.parentElement;
        return elements.indexOf(parent);
      }, owners);
      if (index === -1) continue;
      filled.add(index);
      output.push({ ...copies[index], measurement: (await readElement(child)).measurement });
    }
    const empty = copies.findIndex((_, index) => !filled.has(index));
    if (empty !== -1) {
      throw new ObserveError(
        `need ${JSON.stringify(need.id)} locator ${locatorLabel(locator)} in copy ${empty + 1} matched 0 elements in page state ${JSON.stringify(state.name)}. Next: match at least one child in each copy.`,
      );
    }
    return output;
  };
}

// `owner` is the need that declares the states: the one that an `inside` need points to, or the need itself.
function observeCopies(need, state, copies, owner) {
  if (!copies.length) return { present: false };
  const { observation, difference } = groupCopies(copies, { scoped: isScopedLocator(need.observedAs) });
  if (difference) {
    const { property, first, copy, firstValue, otherValue, unnamed } = difference;
    const guidance = unnamed.length
      ? `No state can explain it: ${unnamed.map(name => unnamedReason(name, owner)).join('; ')}.`
      : 'Next: give the differing elements distinct accessible names and needs, or make them identical.';
    throw new ObserveError(
      `need ${JSON.stringify(need.id)} locator ${locatorLabel(need.observedAs)} matched ${copies.length} elements in page state ${JSON.stringify(state.name)} that differ in ${property}: instance ${first} has ${firstValue}, instance ${copy} has ${otherValue}. ${guidance}`,
    );
  }
  return observation;
}

export async function observe({ url, wireframe, pageStates }) {
  const needsById = validateInputs({ url, wireframe, pageStates });
  const chromium = await loadChromium();
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (error) {
    throw new ObserveError(
      `Chromium could not start: ${error.message}. Next: install the configured Playwright Chromium browser and rerun Observe.`,
    );
  }

  const needs = Object.fromEntries(wireframe.needs.map((need) => [
    need.id,
    need.observedAs === undefined
      ? { found: false, reason: 'no observedAs' }
      : { found: true, states: {} },
  ]));
  const unobserved = [];
  const observedWords = new Map(wireframe.needs.map(({ id }) => [id, new Set()]));
  try {
    for (const state of pageStates) {
      // A fresh context per state: storage, cookies and history written by one
      // state's actions must not change what a later state sees.
      const context = await browser.newContext();
      context.setDefaultTimeout(5_000);
      context.setDefaultNavigationTimeout(15_000);
      const page = await context.newPage();
      try {
        let response;
        try {
          response = await page.goto(url, { waitUntil: 'load' });
        } catch (error) {
          throw new ObserveError(
            `page state ${JSON.stringify(state.name)} could not load ${url}: ${error.message}. Next: make the running original reachable and rerun Observe.`,
          );
        }
        const status = response?.status() ?? 'no response';
        if (!response || status >= 400) {
          throw new ObserveError(
            `page state ${JSON.stringify(state.name)} load returned ${status}. Next: make ${url} return a successful page and rerun Observe.`,
          );
        }
        await waitForReady(page, state);
        await settleAnimations(page, state);
        await applyBeforeActions(page, state);
        await settleAnimations(page, state);

        const copiesFor = pageCopies(page, state, needsById);
        for (const need of wireframe.needs) {
          if (need.observedAs === undefined) continue;
          const copies = await copiesFor(need);
          const words = observedWords.get(need.id);
          for (const copy of copies) for (const word of copy.as) words.add(word);
          needs[need.id].states[state.name] = observeCopies(need, state, copies, needsById.get(need.observedAs.inside) ?? need);
        }
      } finally {
        await context.close();
      }
    }

    for (const need of wireframe.needs) {
      if (need.observedAs === undefined) continue;
      const states = Object.values(needs[need.id].states);
      const foundInAnyState = states.some(state => state.present !== false);
      if (!foundInAnyState) {
        needs[need.id] = { found: false, reason: 'absent in every page state' };
        unobserved.push(need.id);
      }
      if (isScopedLocator(need.observedAs) || states.some(state => state.copies)) {
        const notObserved = declaredCopyStates(need.states).filter(word => !observedWords.get(need.id).has(word));
        if (notObserved.length) needs[need.id].notObserved = notObserved;
      }
    }
  } finally {
    await browser.close();
  }

  return {
    url,
    pageStates: pageStates.map(({ name }) => name),
    needs,
    unobserved,
  };
}

async function readJson(file, name) {
  let source;
  try {
    source = await readFile(file, 'utf8');
  } catch (error) {
    throw new ObserveError(`${name} could not be read: ${error.message}. Next: restore ${name} in the job folder.`);
  }
  try {
    return JSON.parse(source);
  } catch (error) {
    throw new ObserveError(`${name} is not valid JSON: ${error.message}. Next: fix ${name} and rerun Observe.`);
  }
}

function jobArgument(argv) {
  const args = argv[0] === 'observe' ? argv.slice(1) : argv;
  if (args.length !== 2 || args[0] !== '--job' || !args[1] || args[1].startsWith('--')) {
    throw new ObserveError('invalid arguments. Next: use node atelier-engine/steps/observe.mjs --job <folder>.');
  }
  return path.resolve(args[1]);
}

export async function runCli(argv, io = console) {
  try {
    const job = jobArgument(argv);
    const [wireframe, config] = await Promise.all([
      readJson(path.join(job, 'wireframe.json'), 'wireframe.json'),
      readJson(path.join(job, 'observe.json'), 'observe.json'),
    ]);
    if (!object(config) || typeof config.commit !== 'string' || config.commit.length === 0) {
      throw new ObserveError('observe.json field "commit" is missing. Next: record the original commit and rerun Observe.');
    }
    await requireHttp200(config.originalUrl, 'original');
    const result = await observe({
      url: config.originalUrl,
      wireframe,
      pageStates: config.pageStates,
    });
    const output = {
      url: result.url,
      commit: config.commit,
      pageStates: result.pageStates,
      needs: result.needs,
      unobserved: result.unobserved,
    };
    const outputFile = path.join(job, 'observed.json');
    await writeFile(outputFile, `${JSON.stringify(output, null, 2)}\n`);
    io.log(`Observe wrote ${outputFile}`);
    const measured = Object.values(result.needs).filter((need) => need.found === true).length;
    const total = Object.keys(result.needs).length;
    io.log(`measured ${measured} of ${total} needs`);
    if (result.unobserved.length) {
      const noun = result.unobserved.length === 1 ? 'need' : 'needs';
      io.log(`${result.unobserved.length} ${noun} unobserved: ${result.unobserved.join(', ')} (absent in every page state; add a page state that shows them to observe them)`);
    }
    if (measured === 0 && total > 0) {
      io.error(`Observe failed: measured 0 of ${total} needs. Next: give needs an observedAs, or check the page states.`);
      return 2;
    }
    return 0;
  } catch (error) {
    io.error(`Observe failed: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = await runCli(process.argv.slice(2));
}
