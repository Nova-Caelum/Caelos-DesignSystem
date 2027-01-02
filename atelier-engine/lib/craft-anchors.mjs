import { compareHandlers, findActionHandlers } from '../../scripts/behaviour-check/count-handlers.mjs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isWidget } from './kind-vocabulary.mjs';

const require = createRequire(import.meta.url);
const key = value => (value ?? '').replace(/([a-z0-9])([A-Z])/gu, '$1-$2')
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/gu, '');
const tagRoles = new Map([['button', 'button'], ['Button', 'button'], ['textarea', 'textbox'],
  ['form', 'form'], ['nav', 'navigation'], ['option', 'option']]);
const inputRoles = new Map([['checkbox', 'checkbox'], ['radio', 'radio'], ['range', 'slider'],
  ['number', 'spinbutton'], ['search', 'searchbox']]);

function intrinsicRole(tag, attrs) {
  if (attrs.has('role')) return attrs.get('role');
  if (tag === 'a' && attrs.has('href')) return 'link';
  if (tag === 'select') return attrs.has('multiple') ? 'listbox' : 'combobox';
  if (tag === 'input') {
    const type = attrs.has('type') ? attrs.get('type') : 'text';
    if (['submit', 'button', 'reset', 'image'].includes(type)) return 'button';
    if (['text', 'email', 'tel', 'url'].includes(type)) return 'textbox';
    return inputRoles.get(type) ?? null;
  }
  return tagRoles.get(tag) ?? null;
}

function elements(source, filename = 'screen.tsx') {
  const ts = require('typescript');
  const file = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  if (file.parseDiagnostics.length) {
    throw new Error(`Craft cannot anchor invalid source-screen JSX: ${ts.flattenDiagnosticMessageText(file.parseDiagnostics[0].messageText, ' ')}`);
  }
  const entries = [];
  function literal(node) {
    if (node && ts.isJsxExpression(node)) node = node.expression;
    return node && ts.isStringLiteralLike(node) ? node.text : null;
  }
  function text(children, descend) {
    let result = '';
    for (const child of children) {
      if (ts.isJsxText(child)) result += child.text;
      else if (descend && (ts.isJsxElement(child) || ts.isJsxFragment(child))) {
        const nested = text(child.children, true);
        if (nested === null) return null;
        result += nested;
      } else if (ts.isJsxExpression(child) && child.expression) {
        const part = literal(child);
        if (part === null) return null;
        result += part;
      } else if (descend && ts.isJsxSelfClosingElement(child)) return null;
    }
    return result.replace(/\s+/gu, ' ').trim();
  }
  function inspect(node, context, container) {
    const opening = node.openingElement ?? node;
    const tag = opening.tagName.getText(file);
    const attrs = new Map();
    const events = [];
    const attributes = [];
    for (const attr of opening.attributes.properties) {
      const start = attr.getStart(file);
      const pos = file.getLineAndCharacterOfPosition(start);
      const at = `${pos.line + 1}:${pos.character + 1}`;
      const prop = ts.isJsxAttribute(attr) ? attr.name.getText(file) : '{...}';
      attributes.push({ prop, start, end: attr.end, at });
      if (!ts.isJsxAttribute(attr)) continue;
      attrs.set(prop, literal(attr.initializer));
      const expr = attr.initializer?.expression;
      if (!/^on[A-Z]/u.test(prop) || !expr) continue;
      const handler = ts.isIdentifier(expr) || ts.isPropertyAccessExpression(expr) ? expr.getText(file) : null;
      events.push({ prop, at, handler });
    }
    const role = intrinsicRole(tag, attrs);
    const part = attrs.get('data-part') ?? null;
    const content = text(node.children ?? [], role === 'button' || role === 'link');
    const label = ['aria-label', 'label', 'alt'].find(name => attrs.has(name));
    const name = label ? attrs.get(label) : content || null;
    const handlers = events.map(e => key(e.handler?.split('.').at(-1)).replace(/^(?:handle|on)-/u, ''));
    const keys = new Set([name, part, attrs.get('id'), attrs.get('name'), attrs.get('title'),
      attrs.get('placeholder'), ...handlers].map(key).filter(Boolean));
    if (!keys.size) keys.add(key(tag));
    // TypeScript positions are zero-based UTF-16 code units with an exclusive end.
    const anchor = { start: node.getStart(file), end: node.end, tag, part, role, name, events, context };
    entries.push({ anchor, attributes, container, keys, jsx: node.getText(file), parent: node.parent });
  }
  function visit(node, context = [], container = null) {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      inspect(node, context, container);
      container = node.getStart(file);
    }
    let kind;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && ['map', 'flatMap'].includes(node.expression.name.text)) kind = 'repeat';
    if (ts.isConditionalExpression(node) || ts.isIfStatement(node) ||
        (ts.isBinaryExpression(node) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind))) kind = 'conditional';
    if (kind) context = [...context, { kind, start: node.getStart(file), end: node.end }];
    ts.forEachChild(node, child => visit(child, context, container));
  }
  visit(file);
  return entries;
}

// Lexical containment includes JSX passed as a prop. It does not imply a DOM
// parent. A repeated template has one site regardless of its mounted count.
function inventory(entries) {
  return entries.map(({ anchor, attributes, container }) => ({ ...anchor, attributes, container }));
}

export function sourceElements(source, filename) {
  return inventory(elements(source, filename));
}

const nonempty = value => typeof value === 'string' && value.length > 0;
const isLocatorWord = value => typeof value === 'string' && /^[a-z][a-z0-9-]*$/u.test(value);

function closed(value, ...keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function namedLocatorShape(locator) {
  return closed(locator, 'role', 'name') && nonempty(locator.role) && nonempty(locator.name);
}

export function observedLocatorKind(locator) {
  if (namedLocatorShape(locator)) return 'named';
  if (closed(locator, 'part') && isLocatorWord(locator.part)) return 'part';
  if (closed(locator, 'role', 'within') && nonempty(locator.role)
      && namedLocatorShape(locator.within)) return 'within';
  if (nonempty(locator?.inside) && ['tag', 'part'].some(key =>
    closed(locator, key, 'inside') && isLocatorWord(locator[key]))) return 'inside';
  return null;
}

export const isScopedLocator = locator => locator?.within !== undefined || locator?.inside !== undefined;

export function scopedLocatorProblem(need, needsById) {
  const locator = need.observedAs;
  if (!isScopedLocator(locator)) return;
  const kind = observedLocatorKind(locator);
  if (kind === 'within') {
    if (locator.role !== need.role) return `observedAs.role must equal the need's role ${JSON.stringify(need.role)}`;
  } else if (kind === 'inside') {
    const owner = needsById.get(locator.inside);
    if (!owner) return `observedAs.inside names no need ${JSON.stringify(locator.inside)}`;
    if (observedLocatorKind(owner.observedAs) !== 'within') {
      return `observedAs.inside names ${JSON.stringify(locator.inside)}, which must use observedAs.within`;
    }
  } else return 'has an invalid observedAs.within or observedAs.inside locator';
}

// Descriptions, expectations and trigger words cannot establish identity. A declared
// event occurrence can only narrow a match already supported by the source.
function resolveNeed(need, entries, covers, lines) {
  const id = key(need.id);
  const observed = need.observedAs;
  const role = key(need.role);
  const widget = isWidget(need.role);
  const compatible = entries.filter(({ anchor }) =>
    (anchor.role ? anchor.role === need.role : !widget) &&
    (!observed?.role || observed.role === need.role) &&
    (!observed?.name || key(observed.name) === key(anchor.name)) &&
    (!observed?.part || observed.part === anchor.part));
  function matches(value) {
    const exact = compatible.filter(({ keys }) => keys.has(value));
    if (exact.length) return exact;
    const suffix = value.endsWith(`-${role}`);
    if (!suffix && !value.startsWith(`${role}-`)) return [];
    const base = suffix ? value.slice(0, -role.length - 1) : value.slice(role.length + 1);
    return compatible.filter(({ keys }) => keys.has(base));
  }
  let options = matches(id);
  // Legacy named controls may use a role synonym after the exact source label.
  const suffix = new Map([['button', 'control'], ['menuitem', 'item'], ['textbox', 'editor']]).get(role);
  const observedStep = observed?.role === need.role && observed.name && lines.some(line =>
    need.triggers.includes(line.id) && line.steps?.some(step =>
      step.role === need.role && step.name === observed.name));
  if (!options.length && suffix && observedStep && id === key(observed.name) + '-' + suffix) {
    options = compatible.filter(({ anchor }) => anchor.name === observed.name);
  }
  const ordinal = /-([1-9]\d*)$/u.exec(id);
  if (!options.length && ordinal) {
    const repeat = matches(id.slice(0, ordinal.index));
    const instance = repeat[Number(ordinal[1]) - 1];
    if (repeat.length > 1 && instance) options = [instance];
  }
  for (const trigger of need.triggers) {
    const sites = covers.get(trigger);
    if (sites?.length) options = options.filter(entry => sites.some(site => hasSite(entry, site)));
  }
  if (options.length === 1) return [options[0].anchor];
  // A single observed step can describe an identical group of static siblings.
  // Ambiguous handlers, different attributes or distinct parents require ordinals.
  if (observedStep && !ordinal && options.every(({ anchor, jsx, parent }) =>
    anchor.name === observed.name && !anchor.events.length && jsx === options[0].jsx &&
    parent === options[0].parent)) return options.map(e => e.anchor);
  return [];
}

function hasSite({ anchor, attributes }, site) {
  // A spread is a source location only. Inventory separately resolves its
  // members, shadowing and gaps. Never manufacture an event for a spread.
  if (site.prop === '{...}') return attributes.some(a => a.prop === site.prop && a.at === site.at);
  return anchor.events.some(e => e.prop === site.prop && e.at === site.at);
}

export function craftAnchors(source, wireframe, behaviours = {}) {
  const entries = elements(source);
  const needs = wireframe?.needs;
  if (!Array.isArray(needs) || !needs.length) throw new Error('Craft needs a nonempty wireframe.json needs array');
  const needsById = new Map(needs.map(need => [need.id, need]));
  for (const need of needs) {
    const problem = scopedLocatorProblem(need, needsById);
    if (problem) throw new Error(`Craft need ${JSON.stringify(need.id)} ${problem}`);
    const owner = need.observedAs?.within;
    if (owner && !entries.some(({ anchor }) => anchor.role === owner.role && anchor.name === owner.name)) {
      throw new Error(`Craft need ${JSON.stringify(need.id)} observedAs.within owner (${owner.role}, ${JSON.stringify(owner.name)}) is absent from source-screen`);
    }
  }
  const covers = new Map();
  const declared = new Map();
  const handlers = behaviours.screen && findActionHandlers(source, 'screen.tsx', { componentRoles: behaviours.componentRoles });
  for (const line of behaviours.lines ?? []) {
    if (covers.has(line.id)) throw new Error(`Craft duplicate behaviour ${line.id}`);
    // The existing coverage checker also resolves directly named actions
    // without explicit coordinates. An inferred action must be present, but
    // the same scenario can also assert unrelated elements. Only declared
    // coordinates may narrow the candidates for an individual need.
    const tied = handlers ? compareHandlers(handlers, { ...behaviours, lines: [line] }).covered : [];
    declared.set(line.id, line.covers ?? []);
    covers.set(line.id, [...(line.covers ?? []), ...tied]);
  }
  for (const sites of covers.values()) for (const site of sites) {
    if (!entries.some(entry => hasSite(entry, site))) throw new Error(`Craft stale source-screen site ${site.prop} at ${site.at}`);
  }
  const bindings = new Map();
  const unmatched = [];
  const ids = new Set();
  for (const need of needs) {
    const anchors = resolveNeed(need, entries, declared, behaviours.lines ?? []);
    if (!anchors.length || anchors.some(anchor => bindings.has(anchor)) || ids.has(need.id)) unmatched.push(need.id);
    else for (const anchor of anchors) bindings.set(anchor, need);
    ids.add(need.id);
  }
  if (unmatched.length) {
    throw new Error(`Craft needs without a distinct source-screen anchor: ${unmatched.join(', ')}. Use the JSX label, id, data-part or handler as the need id and rerun Craft.`);
  }
  for (const entry of entries) {
    const { anchor } = entry;
    for (const [id, sites] of covers) {
      if (bindings.get(anchor)?.triggers.includes(id)) continue;
      const omitted = sites.find(site => hasSite(entry, site));
      if (omitted) throw new Error(`Craft omitted source-screen ${omitted.prop} at ${omitted.at}; rerun Craft.`);
    }
  }
  return {
    file: 'source-screen', sha256: createHash('sha256').update(source).digest('hex'),
    inventory: inventory(entries),
    anchors: entries.filter(e => bindings.has(e.anchor)).map(({ anchor }) => ({
      need: bindings.get(anchor).id, triggers: [...bindings.get(anchor).triggers].sort(), ...anchor })),
  };
}

export function checkCraftAnchors(chain, folder, previous) {
  if (chain !== 'apply' && chain !== 'apply-try') return undefined;
  const read = file => readFileSync(path.join(folder, file), 'utf8');
  const receipt = craftAnchors(read('source-screen'), JSON.parse(read('wireframe.json')), JSON.parse(read('behaviours.json')));
  if (previous && !isDeepStrictEqual(receipt, previous)) {
    throw new Error('Craft source-screen anchors changed before Match. Rewind to Craft and rerun.');
  }
  return receipt;
}
