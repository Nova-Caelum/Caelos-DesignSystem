// Practice grammar. The recipe contains only data. Target code comes from this table.
// What each platform may hold comes from openeasel-platform.mjs.
import { fieldRefusal, platformRefusal } from './openeasel-platform.mjs';

const expressions = new Map([
  ['name', ['"aria-label"', 'label']],
  ['title', ['title', 'item.hint']],
  ['current', ['"aria-current"', 'active === item.id ? "page" : undefined']],
  ['disabled', ['disabled', 'item.disabled']],
  ['activate', ['onClick', '() => onSelect(item.id)']],
]);
const tags = new Set(['nav', 'div', 'ul', 'li', 'span', 'button']);

function check(condition, diagnostic) {
  if (!condition) throw new Error(diagnostic);
}

function fields(object, allowed, path) {
  check(object && typeof object === 'object' && !Array.isArray(object), path);
  for (const key of Object.keys(object)) check(allowed.includes(key), path + '.' + key);
}

// A parent reference reuses a complete recipe. Overrides are outside this experiment.
export function resolve(recipe, parents = new Map()) {
  const seen = new Set();
  const platform = recipe?.platform;
  while (recipe) {
    fields(recipe, ['id', 'version', 'platform', 'parent', 'root', 'kind'], 'recipe');
    if (Object.hasOwn(recipe, 'kind')) check(typeof recipe.kind === 'string', 'invalid label');
    check(typeof recipe.id === 'string' && recipe.id.trim(), 'recipe.id');
    check(recipe.version === 1, 'unsupported version');
    check(!platformRefusal(recipe.platform), platformRefusal(recipe.platform));
    check(recipe.platform === platform, 'parent ' + recipe.id + ' has platform ' + recipe.platform + '; a ' + platform + ' recipe cannot reuse it');
    check(!seen.has(recipe.id), 'parent cycle: ' + [...seen, recipe.id].join(' -> '));
    seen.add(recipe.id);
    if (!Object.hasOwn(recipe, 'parent')) break;
    check(!Object.hasOwn(recipe, 'root'), 'parent override');
    const ref = recipe.parent;
    recipe = parents.get(ref);
    check(recipe && recipe.id === ref, 'missing parent: ' + ref);
  }

  const nodes = new Set();
  function visit(node, insideRepeat, insideButton) {
    fields(node, ['id', 'tag', 'repeat', 'key', 'bindings', 'children', 'text'], 'node');
    const { id, tag, repeat, bindings, children } = node;
    check(typeof id === 'string' && id.trim() && !nodes.has(id), 'invalid node id');
    nodes.add(id);
    check(tags.has(tag), id + ': missing capability');
    if (Object.hasOwn(node, 'repeat')) {
      check(!insideRepeat && repeat === 'items' && node.key === 'item.id', id + ': invalid repeat key');
    } else check(!Object.hasOwn(node, 'key'), id + ': unexpected key');
    const scoped = insideRepeat || repeat === 'items';
    check(Array.isArray(bindings) && new Set(bindings).size === bindings.length, id + ': bindings');
    for (const binding of bindings) {
      check(expressions.has(binding), id + ': unknown binding');
      check(!fieldRefusal(platform, binding), id + ': ' + fieldRefusal(platform, binding));
      check(binding === 'name' || scoped, id + ': unbound item');
      check(!['activate', 'disabled'].includes(binding) || tag === 'button', id + ': button required');
    }
    if (tag === 'button') {
      check(!insideButton && bindings.includes('activate') && bindings.includes('disabled'),
        id + ': expected one action and disabled binding');
    }
    check(Array.isArray(children), id + ': children');
    if (Object.hasOwn(node, 'text')) {
      check(scoped && node.text === 'item.label' && !children.length, id + ': invalid text');
    }
    for (const child of children) visit(child, scoped, insideButton || tag === 'button');
  }
  check(!recipe?.root?.repeat, 'root repeat');
  visit(recipe?.root, false, false);
  return recipe.root;
}

export function validateItems(items) {
  const keys = new Set();
  check(Array.isArray(items), 'expected items');
  for (const item of items) {
    check(typeof item?.id === 'string' && item.id.trim() && !keys.has(item.id), 'invalid item key');
    keys.add(item.id);
    check(typeof item.label === 'string' && typeof item.disabled === 'boolean' &&
      (item.hint === undefined || typeof item.hint === 'string'), 'invalid item fields');
  }
}

export function expand(recipe, items, parents) {
  const root = resolve(recipe, parents);
  validateItems(items);
  const trace = [];
  function visit(node, current) {
    for (const item of node.repeat ? items : [current]) {
      trace.push({ node: node.id, tag: node.tag, key: item?.id ?? null });
      for (const child of node.children) visit(child, item);
    }
  }
  visit(root);
  return trace;
}

// Emit only validated constants. Neither source strings nor recipe IDs enter the program.
export function emitReact(recipe, parents, { standalone = false, classes = new Map() } = {}) {
  const root = resolve(recipe, parents);
  const required = new Set();
  function emit(node) {
    const props = [];
    const name = classes.get(node.id);
    if (name !== undefined) {
      check(/^oe-[a-z0-9-]+$/.test(name), 'invalid class');
      props.push('className: ' + JSON.stringify(name));
    }
    if (node.bindings.includes('activate')) required.add('typeof onSelect === "function"');
    if (node.bindings.includes('name')) required.add('typeof label === "string"');
    if (node.bindings.includes('current')) required.add('typeof active === "string"');
    if (node.tag === 'button') props.push('type: "button"');
    if (node.repeat) props.push('key: item.id');
    for (const binding of node.bindings) props.push(expressions.get(binding).join(': '));
    const children = node.text ? ['item.label'] : node.children.map(emit);
    const args = [JSON.stringify(node.tag), '{' + props.join(', ') + '}', ...children];
    const element = 'h(' + args.join(', ') + ')';
    return node.repeat ? 'items.map(item => ' + element + ')' : element;
  }
  const body = emit(root);
  return [
    'import { createElement as h } from "react";',
    ...(standalone ? [check.toString(), validateItems.toString()] :
      ['import { validateItems } from "./openeasel.mjs";']),
    'export default function Practice({ items, active, label, onSelect }) {',
    '  validateItems(items);',
    ...[...required].map(test => '  if (!(' + test + ')) throw new Error("invalid host binding");'),
    '  return ' + body + ';',
    '}', '',
  ].join('\n');
}
