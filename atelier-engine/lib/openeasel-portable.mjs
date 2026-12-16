// Closed recipe grammar. Source, raw attributes and styling are never evaluated.
// What each platform may hold comes from openeasel-platform.mjs.
import { fieldRefusal, platformRefusal } from './openeasel-platform.mjs';
const tags = new Set(['div', 'nav', 'section', 'header', 'footer', 'aside', 'article',
  'h1', 'h2', 'h3', 'h4', 'kbd', 'p', 'ol', 'ul', 'li', 'span', 'small', 'strong', 'em', 'code', 'button']);
const defaultSlotTags = ['span', 'small', 'strong', 'em', 'code'];
const inline = [...defaultSlotTags, 'kbd'];
const controls = ['disabled', 'activate', 'selected'];
const primitives = ['string', 'number', 'boolean'];
const base = ['id', 'version', 'platform', 'kind'];
const host = { state: 'controlled', focus: 'native', keyboard: 'native', actions: 'host' };

function check(ok, path) {
  if (!ok) throw new Error('portable: ' + path);
}
function record(value, path) {
  check(value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype, path);
}
function fields(value, allowed, path) {
  record(value, path);
  for (const key of Object.keys(value)) check(allowed.includes(key), path + '.' + key);
}
function identifier(name, path, item = false) {
  check(typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,95}$/.test(name) &&
    !Object.hasOwn(Object.prototype, name) && name !== 'prototype' && (item || !['key', 'ref'].includes(name)), path);
}
function stableId(id, path) {
  check(typeof id === 'string' && /^[A-Za-z][A-Za-z0-9_.:-]{0,127}$/.test(id), path);
}
function unique(values, path) {
  check(Array.isArray(values) && new Set(values).size === values.length, path);
}
function plain(value, depth = 0) {
  check(depth < 128, 'excessive nesting or cycle');
  if (value === null || typeof value !== 'object') {
    check(['string', 'boolean'].includes(typeof value) || Number.isFinite(value), 'non-JSON value');
    return value;
  }
  const array = Array.isArray(value);
  if (!array) record(value, 'expected plain JSON');
  const entries = [];
  for (const key of Reflect.ownKeys(value)) {
    if (array && key === 'length') continue;
    const desc = Object.getOwnPropertyDescriptor(value, key);
    check(typeof key === 'string' && desc.enumerable && 'value' in desc && key !== '__proto__', 'unsafe JSON field');
    if (array) check(String(entries.length) === key, 'invalid array member');
    entries.push([key, plain(desc.value, depth + 1)]);
  }
  if (array) {
    check(entries.length === value.length, 'sparse array');
    return entries.map(([, entry]) => entry);
  }
  return Object.fromEntries(entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

function scalar(value, spec, path) {
  check(spec.type === 'enum' ? spec.values.includes(value) :
    spec.type === 'number' ? Number.isFinite(value) : typeof value === spec.type, path);
  return value;
}

function validateProp(spec, path, nested = false) {
  record(spec, path);
  if (!nested && spec.type === 'list') {
    fields(spec, ['type', 'fields'], path);
    record(spec.fields, path + '.fields');
    for (const [name, field] of Object.entries(spec.fields)) {
      identifier(name, path + '.' + name, true);
      validateProp(field, path + '.' + name, true);
    }
    check(Object.keys(spec.fields).length > 0, path + '.fields');
  } else if (!nested && spec.type === 'slot') {
    fields(spec, ['type', 'min', 'max', 'tags'], path);
    check(Number.isSafeInteger(spec.min) && Number.isSafeInteger(spec.max) &&
      spec.min >= 0 && spec.max >= 1 && spec.min <= spec.max, path + '.cardinality');
    spec.tags ??= defaultSlotTags.slice();
    unique(spec.tags, path + '.tags');
    check(spec.tags.length && spec.tags.every(tag => inline.includes(tag)), path + '.tags');
  } else {
    check(primitives.includes(spec.type) || spec.type === 'enum', path + '.type');
    const keys = ['type', 'default', 'optional'];
    if (spec.type === 'enum') {
      keys.push('values');
      unique(spec.values, path + '.values');
      check(spec.values.length && spec.values.every(v => typeof v === 'string' && v.trim()), path + '.values');
    }
    fields(spec, keys, path);
    if ('optional' in spec) check(typeof spec.optional === 'boolean', path + '.optional');
    if ('default' in spec) scalar(spec.default, spec, path + '.default');
  }
}

function applyDelta(recipe, delta) {
  fields(delta, ['variant', 'defaults'], 'delta');
  if ('variant' in delta) {
    check(recipe.variants?.includes(delta.variant), 'delta.variant');
    recipe.variant = delta.variant;
  }
  if ('defaults' in delta) {
    record(delta.defaults, 'delta.defaults');
    for (const [key, value] of Object.entries(delta.defaults)) {
      check(recipe.overrides.includes(key), 'forbidden default ' + key);
      recipe.props[key].default = scalar(value, recipe.props[key], 'delta.defaults.' + key);
    }
  }
}

function validateSchema(recipe) {
  fields(recipe, [...base, 'props', 'actions', 'root', 'variants', 'variant', 'overrides', 'host'], 'recipe');
  recipe.actions ??= {};
  recipe.host ??= { ...host };
  fields(recipe.host, Object.keys(host), 'host');
  for (const [key, expected] of Object.entries(host)) check(recipe.host[key] === expected, 'host.' + key);
  record(recipe.props, 'props');
  record(recipe.actions, 'actions');
  for (const [key, spec] of Object.entries(recipe.props)) {
    identifier(key, 'prop ' + key);
    validateProp(spec, 'props.' + key);
  }
  for (const [key, types] of Object.entries(recipe.actions)) {
    identifier(key, 'action ' + key);
    check(!Object.hasOwn(recipe.props, key) && Array.isArray(types) &&
      types.every(type => primitives.includes(type)), 'actions.' + key);
  }
  if ('variant' in recipe || 'variants' in recipe) {
    unique(recipe.variants, 'variants');
    for (const variant of recipe.variants) stableId(variant, 'variant');
    check(recipe.variants.includes(recipe.variant), 'variant');
  }
  recipe.overrides ??= [];
  unique(recipe.overrides, 'overrides');
  for (const name of recipe.overrides) {
    check(typeof name === 'string' && Object.hasOwn(recipe.props, name) &&
      'default' in recipe.props[name], 'overrides.' + name);
  }
}

const typeOf = spec => spec.type === 'enum' ? 'string' : spec.type;
const absent = spec => spec.optional && !('default' in spec);

function validateTree({ platform, props, actions, root }) {
  const ids = new Set();
  const slots = new Set();
  function expression(expr, item, path, allowMissing = false) {
    if (typeof expr === 'string') {
      const local = expr.startsWith('item.');
      const name = local ? expr.slice(5) : expr;
      const env = local ? item : props;
      check(env && Object.hasOwn(env, name), path + ': unbound ' + expr);
      const spec = env[name];
      check(primitives.includes(typeOf(spec)) && (allowMissing || !absent(spec)), path + ': unsafe ' + expr);
      return typeOf(spec);
    }
    if (expr && Object.hasOwn(expr, 'literal')) {
      fields(expr, ['literal'], path);
      check(primitives.includes(typeof expr.literal), path + '.literal');
      return typeof expr.literal;
    }
    fields(expr, ['eq'], path);
    check(Array.isArray(expr.eq) && expr.eq.length === 2, path + '.eq');
    const left = expression(expr.eq[0], item, path, true);
    const right = expression(expr.eq[1], item, path);
    check(left === right, path + ': incompatible comparison');
    return 'boolean';
  }

  function visit(node, item, parent, insideButton) {
    fields(node, ['id', 'tag', 'repeat', 'key', 'children', 'when', 'slot', 'text',
      'title', 'name', 'current', 'role', 'decorative', ...controls], 'node');
    const { id, tag, repeat, key, activate } = node;
    stableId(id, 'node.id');
    check(!ids.has(id), 'duplicate node ' + id);
    ids.add(id);
    check(tags.has(tag), id + '.tag');
    const list = ['ul', 'ol'].includes(tag);
    check((tag === 'li') === ['ul', 'ol'].includes(parent), id + ': list structure');
    if ([...inline, 'button', 'p', 'h1', 'h2', 'h3', 'h4'].includes(parent)) {
      check(inline.includes(tag) || tag === 'button', id + ': invalid child');
    }
    if (repeat !== undefined) {
      check(parent && !item && typeof repeat === 'string' && props[repeat]?.type === 'list', id + '.repeat');
      item = props[repeat].fields;
      check(typeof key === 'string' && key.startsWith('item.') && Object.hasOwn(item, key.slice(5)), id + '.key');
      const spec = item[key.slice(5)];
      check(['string', 'number'].includes(spec.type) && !spec.optional && !('default' in spec), id + '.key');
    } else check(key === undefined, id + '.key');
    const kind = (expr, field, missing) => expression(expr, item, id + '.' + field, missing);
    const accessible = (expr, field) => {
      check(kind(expr, field) === 'string', id + '.' + field);
      if (typeof expr === 'object') label(expr.literal, id);
    };
    if ('when' in node) check(parent && kind(node.when, 'when') === 'boolean', id + '.when');
    if ('title' in node) {
      check(!fieldRefusal(platform, 'title'), id + '.title: ' + fieldRefusal(platform, 'title'));
      check(kind(node.title, 'title', true) === 'string', id + '.title');
    }
    if ('name' in node) accessible(node.name, 'name');
    if ('role' in node) check(tag === 'div' && node.role === 'group' && 'name' in node, id + '.role');
    // Only a static, noninteractive leaf may disappear from the accessibility tree.
    if ('decorative' in node) {
      fields(node, ['id', 'tag', 'text', 'decorative', 'children'], id);
      check(tag === 'span' && node.decorative === true && typeof node.text?.literal === 'string' &&
        node.text.literal.trim() && (!('children' in node) || node.children?.length === 0), id + '.decorative');
    }
    if (tag === 'nav') check('name' in node, id + ': nav name');
    if ('current' in node) check(kind(node.current, 'current') === 'boolean', id + '.current');
    if (tag === 'button') {
      check(!insideButton && kind(node.disabled, 'disabled') === 'boolean', id + '.disabled');
      if (!('name' in node)) accessible(node.text, 'text');
      if ('selected' in node) check(kind(node.selected, 'selected') === 'boolean', id + '.selected');
      fields(activate, ['action', 'args'], id + '.activate');
      const { action, args } = activate;
      check(typeof action === 'string' && Object.hasOwn(actions, action) &&
        Array.isArray(args) && args.length === actions[action].length &&
        args.every((arg, i) => kind(arg, 'args') === actions[action][i]), id + '.activate');
    } else check(!controls.some(key => key in node), id + ': button required');

    node.children ??= [];
    check(Array.isArray(node.children) &&
      [node.children.length, 'text' in node, 'slot' in node].filter(Boolean).length <= 1, id + '.children');
    if ('text' in node) check(!list && ['string', 'number'].includes(kind(node.text, 'text', true)), id + '.text');
    if ('slot' in node) {
      check(!list && !item && typeof node.slot === 'string' && props[node.slot]?.type === 'slot' &&
        !slots.has(node.slot), id + '.slot');
      slots.add(node.slot);
    }
    // Only count content that must exist whenever its parent renders.
    // Slots can be empty. A repeated list may have no members.
    let exposed = typeof node.text === 'string'
      ? !absent(node.text.startsWith('item.') ? item[node.text.slice(5)] : props[node.text])
      : Number.isFinite(node.text?.literal) || Boolean(node.text?.literal?.trim());
    for (const child of node.children) {
      if (visit(child, item, tag, insideButton || tag === 'button')) exposed = true;
    }
    if (/^h[1-4]$/.test(tag)) check('name' in node || exposed, id + ': heading name');
    return !node.decorative && !node.repeat && (!node.when || node.when.literal === true) &&
      (exposed || (tag === 'button' && 'name' in node));
  }
  visit(root, undefined, undefined, false);
  for (const [key, value] of Object.entries(props)) {
    if (value.type === 'slot') check(slots.has(key), 'unbound slot ' + key);
  }
  return ids;
}

function resolveTree(input, parents) {
  const seen = new Set();
  const chain = [];
  let recipe = plain(input);
  const { platform } = recipe;
  for (;;) {
    stableId(recipe.id, 'recipe.id');
    if (Object.hasOwn(recipe, 'kind')) check(typeof recipe.kind === 'string', 'recipe.kind');
    check(recipe.version === 2, 'version');
    check(!platformRefusal(recipe.platform), platformRefusal(recipe.platform));
    check(recipe.platform === platform, 'parent ' + recipe.id + ' has platform ' + recipe.platform + '; a ' + platform + ' recipe cannot reuse it');
    check(!seen.has(recipe.id), 'parent cycle ' + recipe.id);
    seen.add(recipe.id);
    if (!('parent' in recipe)) break;
    fields(recipe, [...base, 'parent', 'delta'], 'child');
    stableId(recipe.parent, 'parent');
    chain.push(recipe);
    const ref = recipe.parent;
    check(parents.has(ref), 'missing parent ' + ref);
    recipe = plain(parents.get(ref));
    check(recipe.id === ref, 'parent id ' + ref);
  }
  validateSchema(recipe);
  for (const child of chain.reverse()) {
    if ('delta' in child) applyDelta(recipe, child.delta);
    recipe.id = child.id;
    // A descriptive label belongs to this recipe, independent of its parent.
    if (Object.hasOwn(child, 'kind')) recipe.kind = child.kind;
    else delete recipe.kind;
  }
  return { recipe, ids: validateTree(recipe) };
}

export function resolveV2(recipe, parents = new Map()) {
  return resolveTree(recipe, parents).recipe;
}

// Standalone React runtime. These helpers are included as source, never built from user code.
function label(value, path) {
  check(typeof value === 'string' && value.trim(), path + ': empty accessible name');
  return value;
}

function slotValue(value, spec, path) {
  const nodes = value == null ? [] : Array.isArray(value) ? value : [value];
  check(nodes.length >= spec.min && nodes.length <= spec.max, path + ': cardinality');
  const seen = new Set();
  for (const element of nodes) {
    check(isValidElement(element) && spec.tags.includes(element.type), path + ': invalid slot element');
    if (nodes.length > 1) {
      check(element.key?.trim() && !seen.has(element.key), path + ': missing or duplicate slot key');
      seen.add(element.key);
    }
    const content = element.props.children;
    check(Object.keys(element.props).every(key => key === 'children') &&
      (typeof content === 'string' || Number.isFinite(content)), path + ': invalid slot content');
  }
  return nodes.length > 1 ? nodes : nodes[0];
}

function normalize(input, props, actions) {
  record(input, 'host props');
  const out = {};
  for (const key of Object.keys(input)) {
    check(Object.hasOwn(props, key) || Object.hasOwn(actions, key), 'unexpected host field ' + key);
  }
  for (const [name, spec] of Object.entries(props)) {
    const value = input[name] === undefined ? spec.default : input[name];
    if (spec.type === 'list') {
      check(Array.isArray(value), name + ': expected array');
      out[name] = Array.from(value, row => normalize(row, spec.fields, {}));
    } else if (spec.type === 'slot') {
      out[name] = slotValue(value, spec, name);
    } else if (value !== undefined || !spec.optional) {
      out[name] = scalar(value, spec, name);
    }
  }
  for (const name of Object.keys(actions)) {
    check(typeof input[name] === 'function', 'missing action ' + name);
    out[name] = input[name];
  }
  return out;
}

function keyed(items, key, render) {
  const seen = new Set();
  return items.map(item => {
    const value = String(item[key]);
    check(value.trim() && !seen.has(value), 'invalid or duplicate key ' + key);
    seen.add(value);
    return render(item);
  });
}

const quote = value => JSON.stringify(value).replaceAll('<', '\\u003c');
function expressionCode(expr) {
  if (typeof expr === 'string') {
    return expr.startsWith('item.') ? 'item[' + quote(expr.slice(5)) + ']' : 'p[' + quote(expr) + ']';
  }
  if ('literal' in expr) return quote(expr.literal);
  return '(' + expr.eq.map(expressionCode).join(' === ') + ')';
}

function elementCode(node, classes, props, variant, heading = false, item) {
  if (node.repeat) item = props[node.repeat].fields;
  if (/^h[1-4]$/.test(node.tag)) heading = !node.name;
  const { id, tag, activate, children } = node;
  const attrs = [];
  function attr(name, code) { attrs.push(quote(name) + ': ' + code); }
  if (variant) attr('data-variant', quote(variant));
  if (classes.has(id)) attr('className', quote(classes.get(id)));
  if (node.repeat) attr('key', expressionCode(node.key));
  if (node.role) attr('role', quote(node.role));
  if (node.decorative) attr('aria-hidden', 'true');
  if (node.name) attr('aria-label', 'label(' + expressionCode(node.name) + ', ' + quote(id) + ')');
  if (node.title) attr('title', expressionCode(node.title));
  if (node.current) attr('aria-current', expressionCode(node.current) + ' ? "page" : undefined');
  if (tag === 'button') {
    attr('type', '"button"');
    const disabled = expressionCode(node.disabled);
    attr('disabled', disabled);
    if (node.selected) attr('aria-pressed', expressionCode(node.selected));
    const args = activate.args.map(expressionCode).join(', ');
    attr('onClick', disabled + ' ? undefined : () => p[' + quote(activate.action) + '](' + args + ')');
  }
  const args = [quote(tag), '{' + attrs.join(', ') + '}'];
  if (node.text) {
    const text = expressionCode(node.text);
    const field = heading && typeof node.text === 'string'
      ? (node.text.startsWith('item.') ? item[node.text.slice(5)] : props[node.text]) : undefined;
    const guard = field && !absent(field) && typeOf(field) === 'string';
    args.push(guard || (tag === 'button' && !node.name) ? 'label(' + text + ', ' + quote(id) + ')' : text);
  } else if (node.slot) args.push(expressionCode(node.slot));
  else for (const child of children) args.push(elementCode(child, classes, props, undefined, heading, item));
  let result = 'h(' + args.join(', ') + ')';
  if (node.when) result = '(' + expressionCode(node.when) + ' ? ' + result + ' : null)';
  if (node.repeat) result = 'keyed(' + expressionCode(node.repeat) + ', ' + quote(node.key.slice(5)) +
    ', item => ' + result + ')';
  return result;
}

function declaration(name, spec) {
  let type = spec.type;
  if (type === 'enum') type = spec.values.map(quote).join(' | ');
  if (type === 'list') {
    type = 'readonly { ' + Object.entries(spec.fields).map(([key, value]) => declaration(key, value)).join(' ') + ' }[]';
  }
  if (type === 'slot') type = spec.max === 1 ? 'ReactElement' : 'ReactElement | readonly ReactElement[]';
  const optional = spec.optional || 'default' in spec || spec.min === 0;
  return quote(name) + (optional ? '?' : '') + ': ' + type + ';';
}

export function emitV2(input, parents = new Map(), { classes = new Map() } = {}) {
  const { recipe, ids } = resolveTree(input, parents);
  check(classes instanceof Map, 'classes');
  for (const [id, value] of classes) {
    check(ids.has(id) && typeof value === 'string' && /^oe-[a-z0-9-]+$/.test(value), 'class ' + id);
  }
  const { root, variant, props, actions } = recipe;
  const js = [
    'import { createElement as h, isValidElement } from "react";',
    ...[check, record, scalar, label, slotValue, normalize, keyed].map(fn => fn.toString()),
    'const props = ' + quote(props) + ';',
    'const actions = ' + quote(actions) + ';',
    'export default function Component(input) {',
    '  const p = normalize(input, props, actions);',
    '  return ' + elementCode(root, classes, props, variant) + ';',
    '}', '',
  ].join('\n');
  const types = [
    'import type { ReactElement } from "react";',
    '/** Host supplies controlled state, action results and feedback. Buttons use native keyboard and focus. */',
    'export interface Props {',
    ...Object.entries(props).map(([name, spec]) => '  ' + declaration(name, spec)),
    ...Object.entries(actions).map(([name, types]) => '  ' + quote(name) + ': (' +
      types.map((type, i) => 'arg' + i + ': ' + type).join(', ') + ') => void;'),
    '}',
    'export default function Component(props: Props): ReactElement;', '',
  ].join('\n');
  return { js, types };
}
