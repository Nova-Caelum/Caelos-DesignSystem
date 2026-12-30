// The one reader of the recipe cards. The rules are in recipes/README.md.
// Pure reading: nothing here writes, runs or imports what it reads.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { PLATFORMS } from './catalog-platform.mjs';

// createRequire, not import: the commit hook runs a snapshot that finds packages through NODE_PATH.
const { isAlias, isMap, isSeq, LineCounter, parseDocument, visit } = createRequire(import.meta.url)('yaml');

const EXTENSION = 'app.caelos';
const LOOKS = 'primitives.shared.layerStyles.';
const README = 'README.md';
const LOOKS_FILE = 'layerStyles.yaml';
const DEFAULTS = 'defaults.yaml';
const ALLOWED = 'allowed.yaml';
const SCOPES = 'scopes.yaml';
const SCOPES_FILE = `recipes/${SCOPES}`;
// The named formulas. A recipe names one and gives a link for each slot; nobody types a formula in a recipe.
export const SHAPES = 'shapes.yaml';
// The words that a CSS field takes. It is data of atelier-engine/lib/typed-values.mjs, and no recipe.
export const WORD_LIST = 'field-words.yaml';
export const WORDS = 'words.yaml';
const PIECES = 'pieces.yaml';
export const ARIA_NAMES = 'aria-names.yaml';
export const CSS_NAMES = 'css-properties.yaml';
// The reference lists. A new list gets its name here and in recipes/README.md, and takes the layout of listFaults.
export const LISTS = [DEFAULTS, SHAPES, WORD_LIST, SCOPES, ALLOWED, PIECES, WORDS, ARIA_NAMES, CSS_NAMES];
// The lines a shared piece may hold. A piece is not a second way to write a component.
const PIECE = ['id', 'description', 'tier', 'styles', 'needs-from-host'];

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const has = (value, key) => isObject(value) && Object.hasOwn(value, key);
const get = (value, key) => (has(value, key) ? value[key] : undefined);
// An empty list or map counts as nothing, so that a message appears in the same cases as before.
const truthy = (value) => (Array.isArray(value) ? value.length > 0
  : isObject(value) ? Object.keys(value).length > 0 : Boolean(value));
const or = (value, fallback) => (truthy(value) ? value : fallback);
const list = (value) => (Array.isArray(value) ? value : [value]);
const without = (value, ...keys) => Object.fromEntries(Object.entries(value).filter(([name]) => !keys.includes(name)));

// How a value reads inside a message.
function show(value, quoted = false) {
  if (value === null || value === undefined) return 'None';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value === 'string') return quoted ? `'${value}'` : value;
  if (Array.isArray(value)) return `[${value.map((item) => show(item, true)).join(', ')}]`;
  if (isObject(value)) {
    return `{${Object.entries(value).map(([key, item]) => `'${key}': ${show(item, true)}`).join(', ')}}`;
  }
  return String(value);
}

export function parseYaml(text) {
  const lineCounter = new LineCounter();
  const document = parseDocument(text, { prettyErrors: false, lineCounter });
  const lineOf = (offset) => lineCounter.linePos(offset).line;
  const errors = [...document.errors, ...document.warnings];
  const problems = errors.map((error) => `not readable YAML at line ${lineOf(error.pos[0])}: ${error.message}`);
  // The line of each problem, in the same order.
  const problemLines = errors.map((error) => lineOf(error.pos[0]));
  let alias;
  let tag;
  visit(document, (_, node) => {
    if (isAlias(node)) alias ??= node.range[0];
    else if (node && typeof node === 'object' && node.tag) tag ??= node.range[0];
  });
  if (alias !== undefined) { problems.push('YAML aliases are not allowed. Write the value where it is used'); problemLines.push(lineOf(alias)); }
  if (tag !== undefined) { problems.push('YAML tags are not allowed. Write the plain value'); problemLines.push(lineOf(tag)); }
  // The line of the key or item at `steps`, or of the last step of it that the text has, and how many steps it has.
  // Inside a shape block, a link that `message` names is on the line of its slot.
  const locate = (steps, message = '') => {
    let node = document.contents;
    let at = node?.range?.[0] ?? 0;
    let found = 0;
    for (const step of steps) {
      if (isMap(node)) {
        const pair = node.items.find((item) => String(item.key?.value ?? item.key) === String(step));
        if (!pair) break;
        at = pair.key.range[0];
        node = pair.value;
      } else if (isSeq(node) && node.items[step]) {
        node = node.items[step];
        at = node.range[0];
      } else break;
      found += 1;
    }
    if (isMap(node) && node.has('shape')) {
      const slot = node.items.find((item) => {
        const link = /^\{([\w.-]+)\}$/.exec(item.value?.value)?.[1];
        return link && message.split(/[^\w.-]+/).includes(link);
      });
      if (slot) at = slot.key.range[0];
    }
    return { line: lineOf(at), found };
  };
  const lineAt = (steps) => locate(steps).line;
  return { data: problems.length ? undefined : document.toJS(), problems, problemLines, locate, lineAt, document, lineCounter };
}

// A refusal with no line of its own names line 1, or the line of the parent key, and says which.
export const WHOLE_FILE = { line: 1, near: 'no line of its own: line 1' };

function placeOf(parsed, steps, message) {
  const { line, found } = parsed.locate(steps, message);
  if (!found) return WHOLE_FILE;
  return found === steps.length ? { line } : { line, near: `no line of its own: the line of "${steps.slice(0, found).join(' > ')}"` };
}

// ---------------------------------------------------------------- the catalog

export function loadCatalog(directory) {
  const values = new Map();
  const groups = new Set();
  const glyphs = new Set();
  const problems = [];
  const walk = (node, name, type) => {
    if (!isObject(node)) return;
    const own = has(node, '$type') ? node.$type : type;
    if (has(node, '$value')) {
      values.set(name, { t: own ?? null, v: node.$value, s: node.$extensions?.[EXTENSION]?.status ?? null });
    } else if (name) groups.add(name);
    for (const [key, child] of Object.entries(node)) {
      if (!key.startsWith('$')) walk(child, name ? `${name}.${key}` : key, own);
    }
  };
  const addGlyphs = (node) => {
    if (has(node, 'glyph')) glyphs.add(node.glyph);
    if (node && typeof node === 'object') Object.values(node).forEach(addGlyphs);
  };
  try {
    for (const file of readdirSync(directory).filter((name) => name.endsWith('.tokens.json')).sort()) {
      const absolute = path.join(directory, file);
      if (lstatSync(absolute).isSymbolicLink()) throw new Error(`${file} is a symlink`);
      const data = JSON.parse(readFileSync(absolute, 'utf8'));
      walk(data, '', null);
      addGlyphs(data.primitives?.shared?.icon?.$extensions?.[EXTENSION]?.glossary);
    }
  } catch (error) {
    problems.push(`the catalog cannot be read: ${error.message}`);
  }
  return { values, groups, glyphs, problems };
}

// ---------------------------------------------------------------- one card

const PLACE = ['justify-self', 'align-self', 'margin-left', 'margin-top', 'grid-column'];
// An icon may also get its size and colour from the part around it.
const SIZE = ['width', 'height', 'flex-shrink', 'color', 'opacity'];
// The phone's size setting reaches a menu row.
const ROW = ['min-height', 'font-size', 'line-height'];
const TOP = ['id', 'isVariantOf', 'description', 'tier', 'platform', 'lifecycle', 'slots', 'props', 'examples', 'fixed'];
const FIXED = ['anatomy', 'states', 'rules', 'behavior', 'accessibility', 'needs-from-host'];
export const CARD_LINES = [...TOP, ...FIXED];
const ON_OFF = ['success', 'disabled', 'selected'];
const HOST = /\{host\.([\w-]+)\}/g;

const hostNames = (value) => [...new Set([...JSON.stringify(value).matchAll(HOST)].map((match) => match[1]))].sort();

// The steps to the first value that asks the host for `name`.
function hostSteps(value, name, steps = []) {
  if (typeof value === 'string') return value.includes(`{host.${name}}`) ? steps : null;
  if (!value || typeof value !== 'object') return null;
  for (const [key, item] of Object.entries(value)) {
    const found = hostSteps(item, name, [...steps, key]);
    if (found) return found;
  }
  return null;
}

// A slot that takes whatever the screen puts in it.
const takesFreeContent = (slot) => Array.isArray(slot.accepts) && slot.accepts.includes('free-content');
// The slots that live inside another slot.
const innerSlots = (slots) => new Set(Object.values(slots).flatMap((slot) => or(slot.accepts, []).filter((name) => has(slots, name))));
// What a card cannot do without. A slot inside another slot is filled there.
const must = (card) => [
  ...Object.entries(isObject(card.slots) ? card.slots : {}).filter(([name, slot]) => truthy(slot.min) && !innerSlots(card.slots).has(name)).map(([name]) => name),
  ...Object.entries(isObject(card.props) ? card.props : {}).filter(([, prop]) => truthy(prop.required)).map(([name]) => name),
];

// `place` also gets each message and the steps in the card to the thing that it names.
export function checkCard(card, context, place = () => {}) {
  const { cards, styles, recipeIds, words, css, aria, glyphs } = context;
  const bad = [];
  const say = (message, steps = []) => { bad.push(message); place(message, steps); };
  const fixed = or(card.fixed, {});
  const anatomy = or(fixed.anatomy, {});
  const slots = isObject(card.slots) ? card.slots : {};
  const props = isObject(card.props) ? card.props : {};
  const part = (name) => has(anatomy, name);

  const missing = TOP.filter((name) => !has(card, name));
  if (missing.length) say(`${missing.join(', ')}: missing`);
  for (const key of Object.keys(card)) if (!TOP.includes(key)) say(`${key}: not a word in our list`, [key]);
  for (const key of Object.keys(fixed)) if (!FIXED.includes(key)) say(`${key}: not a word in our list`, ['fixed', key]);
  const oneOf = (key, allowed) => {
    if (truthy(card[key]) && !allowed.includes(card[key])) say(`${key}: ${show(card[key])} is not one of ${allowed.join(', ')}`, [key]);
  };
  if (truthy(card.platform) && !PLATFORMS.includes(card.platform)) {
    say(`platform: ${show(card.platform)} is not a platform. platform: write desktop, mobile or shared. If you do not know which, ask Daniel`, ['platform']);
  }
  oneOf('lifecycle', ['draft', 'promoted']);
  const sibling = card.isVariantOf ?? null;
  if (sibling !== null && sibling !== 'none' && !recipeIds.has(sibling)) say(`isVariantOf: no recipe named ${show(sibling)}`, ['isVariantOf']);

  const blank = (value, where, steps) => {
    if (value === null) say(`${where}: empty. Write a value or none`, steps);
    else if (Array.isArray(value)) value.forEach((item, index) => blank(item, where, [...steps, index]));
    else if (isObject(value)) Object.entries(value).forEach(([key, item]) => blank(item, `${where}.${key}`, [...steps, key]));
  };
  blank(without(card, 'fixed'), 'card', []);
  blank(without(fixed, 'anatomy'), 'fixed', ['fixed']);
  // A part with nothing at all has its own message, below.
  for (const [name, object] of Object.entries(anatomy)) if (object !== null) blank(object, name, ['fixed', 'anatomy', name]);

  // Two values multiplied outside calc() is not CSS. An icon line in px does not follow the frame.
  const math = (value, property, steps) => {
    if (Array.isArray(value)) value.forEach((item, index) => math(item, property, [...steps, index]));
    else if (isObject(value)) {
      Object.entries(value).forEach(([key, item]) => { if (key !== 'description' && key !== 'behavior') math(item, key, [...steps, key]); });
    } else if (typeof value === 'string') {
      if (/ [*/] /.test(value.replace(/calc\((?:[^()]|\([^()]*\))*\)/g, ''))) say(`${property}: ${value} needs calc()`, steps);
      if (property === 'stroke-width' && !value.includes('%')) say(`${property}: ${value} does not follow the size of the icon`, steps);
    }
  };
  math(fixed, '', ['fixed']);

  const filled = new Set(Object.values(slots).filter((slot) => truthy(slot.part)).map((slot) => slot.part));
  for (const [name, slot] of Object.entries(slots)) {
    if (!part(slot.part)) say(`slot ${name}: no part called ${show(slot.part)}`, ['slots', name, 'part']);
    for (const key of Object.keys(slot)) {
      if (!['part', 'accepts', 'min', 'max'].includes(key)) say(`slot ${name}: ${key} is not a word in our list`, ['slots', name, key]);
    }
    const accepts = or(slot.accepts, []);
    for (const [index, accepted] of [...accepts].entries()) {
      if (!(accepted === 'text' || accepted === 'free-content' || has(slots, accepted) || (accepted.startsWith('component:') && cards.has(accepted.slice(10))))) {
        say(`slot ${name}: accepts ${accepted}, which is not text, free-content, a component or a slot`, ['slots', name, 'accepts', index]);
      }
    }
    if (takesFreeContent(slot)) {
      if (accepts.length > 1) say(`slot ${name}: free-content takes whatever the screen gives, so it must be the only thing that the slot accepts`, ['slots', name, 'accepts']);
      if (truthy(get(get(anatomy, slot.part), 'component'))) say(`slot ${name}: ${slot.part} is another card, and free-content needs a part of this card`, ['slots', name, 'part']);
    }
  }
  for (const name of [...Object.keys(slots), ...Object.keys(props)]) {
    if (!words.has(name) && !aria.has(name)) say(`${name}: not a word in our list`, [has(slots, name) ? 'slots' : 'props', name]);
  }
  for (const [name, prop] of Object.entries(props)) {
    for (const key of Object.keys(prop)) {
      if (!['enum', 'type', 'default', 'required'].includes(key)) say(`prop ${name}: ${key} is not a word in our list`, ['props', name, key]);
    }
  }

  const lines = (where, object, steps, isPart = false) => {
    const target = isPart ? cards.get(object.component) : undefined;
    for (const [key, value] of Object.entries(object)) {
      if (key === 'textContent') {
        for (const [, counted] of show(value).matchAll(/\{([^}]*)\}/g)) {
          if (counted !== 'aria-posinset' && counted !== 'aria-setsize') say(`${where}: {${counted}} is not something the card can count`, [...steps, key]);
        }
      }
      if (['component', 'layerStyle', 'contains', 'slots', 'props', 'textContent'].includes(key)) continue;
      if (key === 'when') {
        for (const name of Object.keys(value)) if (!has(props, name)) say(`${where}: when ${name} is not a prop`, [...steps, key, name]);
        continue;
      }
      if (!css.has(key)) { say(`${where}: ${key} is not a CSS name`, [...steps, key]); continue; }
      if (target) {
        const open = [...PLACE, ...(target.tier === 1 ? SIZE : target.id.endsWith('menu-row') ? ROW : [])];
        if (!open.includes(key)) say(`${where}: ${key} is fixed on ${target.id}`, [...steps, key]);
      }
    }
    for (const [index, look] of list(or(object.layerStyle, [])).entries()) {
      if (!styles.has(look)) say(`${where}: no recipe named ${show(look)}`, [...steps, 'layerStyle', ...(Array.isArray(object.layerStyle) ? [index] : [])]);
    }
  };

  // What the screen puts in a slot that takes free content is not on a card. A plain word stands for it.
  const standIn = (where, name, value, steps) => {
    if (!list(value).every((item) => ['string', 'number'].includes(typeof item))) {
      say(`${where}: ${name} takes whatever the screen gives. Write one plain word for each thing`, steps);
    }
  };

  const fill = (where, object, target, steps) => {
    for (const [key, value] of Object.entries(or(object.props, {}))) {
      const prop = get(target.props, key);
      if (prop === undefined) { say(`${where}: ${key} is not a prop`, [...steps, 'props', key]); continue; }
      if (Array.isArray(prop.enum) && !prop.enum.includes(value) && !/^\{host\.[\w-]+\}$/.test(show(value))) {
        say(`${where}: ${key} ${show(value)} is not one of ${show(prop.enum)}`, [...steps, 'props', key]);
      }
      if (prop.type === 'boolean' && typeof value !== 'boolean') say(`${where}: ${key} must be true or false`, [...steps, 'props', key]);
      if (key === 'glyph' && !glyphs.has(value)) say(`${where}: glyph ${show(value)} is not in the catalog`, [...steps, 'props', key]);
    }
    for (const [key, value] of Object.entries(or(object.slots, {}))) {
      const slot = get(target.slots, key);
      if (slot === undefined) { say(`${where}: ${key} is not a slot`, [...steps, 'slots', key]); continue; }
      if (takesFreeContent(slot)) standIn(where, key, value, [...steps, 'slots', key]);
      else if (!slot.accepts.includes('text') && value !== 'none') {
        for (const glyph of list(value)) if (!glyphs.has(glyph)) say(`${where}: glyph ${show(glyph)} is not in the catalog`, [...steps, 'slots', key]);
      }
    }
    // A Button shows its icon then, and a text field its placeholder.
    const instead = has(target.slots, 'placeholder') ? 'placeholder' : 'icon';
    if (object.props?.isLabelHidden === true && !truthy(object.slots?.[instead])) say(`${where}: the words are hidden and there is no ${instead}`, [...steps, 'props', 'isLabelHidden']);
    if (part(where) && !filled.has(where)) {
      for (const [name, slot] of Object.entries(isObject(target.slots) ? target.slots : {})) {
        if (truthy(slot.min) && !has(or(object.slots, {}), name)) say(`${where}: slot ${name} needs content`, [...steps, 'slots', name]);
      }
      for (const [name, prop] of Object.entries(isObject(target.props) ? target.props : {})) {
        if (truthy(prop.required) && !has(or(object.props, {}), name)) say(`${where}: ${name} must be given`, [...steps, 'props', name]);
      }
    }
  };

  for (const [name, object] of Object.entries(anatomy)) {
    const steps = ['fixed', 'anatomy', name];
    if (object === null) { say(`${name}: empty part`, steps); continue; }
    if (!words.has(name) && !has(slots, name)) say(`part ${name}: not a word in our list`, steps);
    for (const [index, child] of [...or(object.contains, [])].entries()) {
      if (!part(child)) say(`${name}: contains ${child}, which is not a part`, [...steps, 'contains', index]);
    }
    if (truthy(object.component)) {
      const target = cards.get(object.component);
      if (!target) say(`${name}: no recipe named ${show(object.component)}`, [...steps, 'component']);
      else { lines(name, object, steps, true); fill(name, object, target, steps); }
    } else lines(name, object, steps);
  }
  const children = Object.values(anatomy).flatMap((object) => (truthy(object) ? or(object.contains, []) : []));
  for (const name of Object.keys(anatomy)) {
    if (name !== 'root' && children.filter((child) => child === name).length !== 1) say(`part ${name}: in no other part`, ['fixed', 'anatomy', name]);
  }

  const states = or(fixed.states, {});
  const needed = ['default', 'hover', 'focus', 'pressed', ...Object.keys(props).filter((name) => ON_OFF.includes(name)),
    ...(has(props, 'confirm') ? ['confirming'] : [])];
  const variants = get(get(props, 'variant'), 'enum') ?? [];
  for (const [variant, row] of Object.entries(has(states, 'default') ? { '': states } : states)) {
    const steps = ['fixed', 'states', ...(variant ? [variant] : [])];
    if (variant && !variants.includes(variant) && !has(props, variant)) say(`states: ${variant} is not a variant or a prop`, steps);
    for (const state of needed) if (!has(row, state)) say(`states ${variant}: ${state} is missing`, [...steps, state]);
    for (const state of Object.keys(row)) {
      if (!needed.includes(state) && state !== 'precedence') say(`states ${variant}: ${state} is not a state of this card`, [...steps, state]);
    }
    for (const [state, look] of Object.entries(row)) {
      if (state !== 'precedence' && !styles.has(look.layerStyle)) say(`states ${variant} ${state}: no recipe named ${show(look.layerStyle)}`, [...steps, state, 'layerStyle']);
    }
    if (has(row, 'precedence') && [...row.precedence].sort().join() !== [...needed].sort().join()) {
      say(`states ${variant}: precedence must name each state once`, [...steps, 'precedence']);
    }
  }

  for (const [index, rule] of [...or(fixed.rules, [])].entries()) {
    const id = show(rule.id);
    const steps = ['fixed', 'rules', index];
    for (const [key, value] of Object.entries(rule)) {
      if (key === 'id') continue;
      if (key === 'when') {
        for (const name of Object.keys(value)) {
          if (!has(props, name) && !['state', 'container', 'first', 'last'].includes(name)) say(`rule ${id}: ${name} is not a prop, state or container`, [...steps, key, name]);
        }
        for (const name of ['first', 'last']) if (has(value, name) && !part(value[name])) say(`rule ${id}: no part called ${show(value[name])}`, [...steps, key, name]);
        if (has(value, 'state') && !needed.includes(value.state)) say(`rule ${id}: ${show(value.state)} is not a state of this card`, [...steps, key, 'state']);
        continue;
      }
      if (!part(key)) { say(`rule ${id}: no part called ${key}`, [...steps, key]); continue; }
      lines(`rule ${id}`, value, [...steps, key]);
      if (truthy(anatomy[key]) && truthy(anatomy[key].component)) {
        const target = cards.get(anatomy[key].component);
        if (target) fill(`rule ${id}`, value, target, [...steps, key]);
      }
    }
  }
  for (const key of Object.keys(or(fixed.behavior, {}))) {
    if (!part(key) && !has(props, key) && !words.has(key)) say(`behavior: ${key} is not a part, a prop or a word in our list`, ['fixed', 'behavior', key]);
  }
  const access = (object, steps) => {
    for (const [key, value] of Object.entries(object)) {
      if (isObject(value)) {
        if (part(key)) access(value, [...steps, key]);
        else say(`accessibility: no part called ${key}`, [...steps, key]);
      } else if (key === 'role') {
        if (!aria.has(`role ${show(value)}`)) say(`accessibility: ${show(value)} is not a W3C role`, [...steps, key]);
      } else if (!aria.has(key)) say(`accessibility: ${key} is not a W3C ARIA name`, [...steps, key]);
    }
  };
  access(or(fixed.accessibility, {}), ['fixed', 'accessibility']);
  const given = or(fixed['needs-from-host'], {});
  for (const name of hostNames(fixed)) if (!has(given, name)) say(`{host.${name}}: not listed under needs-from-host`, ['fixed', ...hostSteps(fixed, name) ?? []]);

  const inner = innerSlots(slots);
  const example = (where, object, names, steps) => {
    if (!isObject(object)) { say(`${where}: write the name of each thing`, steps); return; }
    for (const key of Object.keys(object)) {
      if (!names.includes(key) && !(where.split(' ').length === 2 && has(props, key))) say(`${where}: ${key} is not a slot or a prop`, [...steps, key]);
    }
    for (const key of names) {
      const slot = slots[key];
      const value = get(object, key) ?? null;
      if (value === null) {
        if (truthy(slot.min)) say(`${where}: ${key} is missing`, [...steps, key]);
        continue;
      }
      const many = list(value);
      if (many.length < (slot.min ?? 0) || many.length > (slot.max ?? 99)) say(`${where}: wrong number of ${key}`, [...steps, key]);
      if (takesFreeContent(slot)) standIn(where, key, value, [...steps, key]);
      const nested = or(slot.accepts, []).filter((name) => has(slots, name));
      // An item does not say which of two cards it fills, so it is tested only when the slot takes one card. The writer
      // refuses a slot that takes more.
      const named = or(slot.accepts, []).filter((accepted) => accepted.startsWith('component:'));
      const target = named.length === 1 ? cards.get(named[0].slice(10)) : undefined;
      const itemSteps = (index) => [...steps, key, ...(Array.isArray(value) ? [index] : [])];
      for (const [index, item] of (target ? many : []).entries()) {
        if (!isObject(item) && must(target).length !== 1) {
          say(`${where}: ${key} ${show(item)} fills one thing, and ${target.id} needs ${show(must(target))}`, itemSteps(index));
        }
        if (isObject(item)) for (const need of must(target)) if (!has(item, need)) say(`${where}: ${key} needs ${need}`, itemSteps(index));
      }
      if (nested.length) many.forEach((item, index) => example(`${where}, ${key} ${index + 1}`, item, nested, itemSteps(index)));
    }
  };
  if (truthy(card.examples) && !isObject(card.examples)) say(`examples: ${show(card.examples)} is not a map. Write each example under a name, such as default: {}`, ['examples']);
  for (const [name, object] of Object.entries(isObject(card.examples) ? card.examples : {})) {
    example(`example ${name}`, object, Object.keys(slots).filter((slot) => !inner.has(slot)), ['examples', name]);
    for (const [key, prop] of Object.entries(props)) {
      if (truthy(prop.required) && !has(object, key)) say(`example ${name}: ${key} must be given`, ['examples', name, key]);
    }
    for (const [key, prop] of Object.entries(props)) {
      if (has(object, key) && Array.isArray(prop.enum) && !prop.enum.includes(object[key])) {
        say(`example ${name}: ${key} ${show(object[key])} is not one of ${show(prop.enum)}`, ['examples', name, key]);
      }
    }
  }
  return bad;
}

// ---------------------------------------------------------------- the links

const TIER = { base: 0, sys: 0, primitives: 1, controls: 2, overlays: 3, patterns: 4, units: 5, regions: 6 };
const LINK = /\{([\w.-]+)\}/g;
const links = (text) => [...text.matchAll(LINK)].map((match) => match[1]);

// Follow one catalog value down to a real number or colour.
function end(link, values, seen = []) {
  if (seen.includes(link)) return `${link} links back to itself`;
  if (!values.has(link)) return `no value named ${link}`;
  for (const next of links(JSON.stringify(values.get(link).v) ?? '')) {
    const problem = end(next, values, [...seen, link]);
    if (problem) return `${link} -> ${problem}`;
  }
  return null;
}

// Where the bracket closes that opens just before `start`, or -1.
function closing(text, start) {
  let depth = 1;
  for (let at = start; at < text.length; at += 1) {
    if (text[at] === '(') depth += 1;
    if (text[at] === ')') depth -= 1;
    if (!depth) return at;
  }
  return -1;
}

// ---------------------------------------------------------------- the scopes (recipes/scopes.yaml)

// What stands inside these is in the same place as they are.
const SAME_PLACE = ['', 'calc', 'min', 'max', 'clamp', 'minmax', 'repeat', 'fit-content'];
const within = (name, group) => name.startsWith(`${group}.`);

// `takes` is by place: a property, or a part of a CSS function, in the words of the messages.
const PARTS = { first: 'the first part of', colour: 'the colour in', number: 'the number in' };
function readScopes(data) {
  const takes = new Map();
  for (const row of list(or(data?.scopes, []))) for (const property of list(or(row?.properties, []))) takes.set(property, list(row.takes));
  for (const [name, parts] of Object.entries(or(data?.functions, {}))) {
    for (const [part, words] of Object.entries(PARTS)) if (has(parts, part)) takes.set(`${words} ${name}`, list(parts[part]));
  }
  return { made: new Map(Object.entries(or(data?.['made-for'], {}))), takes };
}

// ---------------------------------------------------------------- the reference lists

const LAYOUT = 'A list starts with a comment that says what it is for and who can change it: Daniel, or anyone. ' +
  'Then come the entries, under named headings, such as words:';

// The one layout of a list. `parsed` is its text from parseYaml.
function listFaults(text, parsed) {
  const top = /^(?:#.*(?:\n|$))*/.exec(text)[0];
  const faults = [];
  if (!top) faults.push(`the list does not start with a comment. ${LAYOUT}`);
  else if (!/\b(?:Daniel|anyone)\b/i.test(top)) faults.push(`the comment at the top does not say who can change the list. ${LAYOUT}`);
  if (!isObject(parsed.data) || !Object.keys(parsed.data).length) faults.push(`the entries are not under named headings. ${LAYOUT}`);
  return faults;
}

const lineList = (text) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
// The four lists that are not YAML on main yet: the older file of each, and what it holds in the layout of the new one.
export const OLDER_LISTS = new Map([
  [WORDS, { file: 'words.csv', read: (text) => {
    const words = {};
    // A word on two rows is ours when one of them says so. In YAML the same word twice cannot be read.
    for (const row of csvRows(text).slice(1)) {
      if (!/^\s*ours/i.test(words[row[0]]?.status)) words[row[0]] = { where: row[1], source: row[2], status: row.at(-1) };
    }
    return { words };
  } }],
  [PIECES, { file: 'pieces.csv', read: (text) => {
    const pieces = {};
    for (const [piece, line] of csvRows(text).slice(1)) (pieces[piece] ??= []).push(line);
    return { pieces };
  } }],
  [ARIA_NAMES, { file: 'aria-names.txt', read: (text) => ({
    names: lineList(text).filter((line) => !line.startsWith('role ')),
    roles: lineList(text).filter((line) => line.startsWith('role ')).map((line) => line.slice('role '.length)),
  }) }],
  [CSS_NAMES, { file: 'css-properties.txt', read: (text) => ({ properties: lineList(text) }) }],
]);

// One of those four lists, from its YAML file or else from the older one. `textOf` gives the text of a file, or nothing.
export function readList(name, textOf) {
  const text = textOf(name);
  if (typeof text === 'string') {
    const parsed = parseYaml(text);
    return { file: name, text, parsed, data: parsed.data };
  }
  const older = OLDER_LISTS.get(name);
  const olderText = textOf(older.file);
  return typeof olderText === 'string' ? { file: older.file, text: olderText, data: older.read(olderText) } : undefined;
}
const plainFile = (folder) => (name) => {
  const file = path.join(folder, name);
  return lstatSync(file, { throwIfNoEntry: false })?.isFile() ? readFileSync(file, 'utf8') : undefined;
};
export const cssNames = (folder) => new Set(list(or(readList(CSS_NAMES, plainFile(folder))?.data?.properties, [])));

// Follow a link to the foundation value that it stands for. Null when it is more than one link, or has a number of its own.
export function foundation(link, values) {
  if (link.startsWith('base.')) return link;
  const next = /^\{([\w.-]+)\}$/.exec(values.get(link)?.v)?.[1];
  return next ? foundation(next, values) : null;
}

// Refuses each link in `text` that is not made for its place. `outside` says if the use is an allowed exception.
function checkScope(text, place, source, outside, say) {
  const { values, context } = source;
  const { made, takes } = context.scopes;
  const taken = takes.get(place);
  if (!taken) { say(`${SCOPES_FILE} does not say which values ${place} takes`); return; }
  const wanted = () => {
    const names = taken.map((group) => (made.has(group) ? `${made.get(group)} (${group})` : group));
    return names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : names[0];
  };
  const judge = (link) => {
    if (/^(host\.|aria-)/.test(link) || taken.some((group) => within(link, group)) || outside(link)) return;
    if (!values.has(link)) {
      // A name that is nowhere has its own message.
      if (context.groups.has(link)) say(`${link} is a group of values, and ${place} takes ${wanted()}`);
      return;
    }
    if (end(link, values)) return;
    const base = foundation(link, values);
    const [type, baseType] = [link, base].map((name) => values.get(name)?.t);
    if (!base) say(`${link} has a value of its own and no foundation, and ${place} takes ${wanted()}`);
    else if (type !== baseType) say(`${link} is a ${type} in the catalog, and ${base}, which it stands for, is a ${baseType}`);
    else if (!taken.some((group) => within(base, group))) {
      const purpose = [...made].find(([group]) => within(base, group))?.[1] ?? 'another place';
      say(`${link} is ${base === link ? '' : `${base}, `}made for ${purpose}, and ${place} takes ${wanted()}`);
    }
  };
  const next = /\{([\w.-]+)\}|([\w-]*)\(/g;
  for (let match = next.exec(text); match; match = next.exec(text)) {
    const [, link, name] = match;
    if (link) { judge(link); continue; }
    const close = closing(text, next.lastIndex);
    const inside = text.slice(next.lastIndex, close < 0 ? undefined : close);
    next.lastIndex += inside.length;
    if (!inside.includes('{')) continue;
    if (SAME_PLACE.includes(name)) checkScope(inside, place, source, outside, say);
    else if (!taken.includes(`${name}()`)) say(`${place} does not take ${name}(). It takes ${wanted()}`);
    else {
      splitOutsideBrackets(inside, ',').forEach((argument, position) => {
        splitOutsideBrackets(argument.trim(), ' ').filter(Boolean).forEach((word, at) => {
          const part = !position ? PARTS.first : at ? PARTS.number : PARTS.colour;
          if (word.includes('{')) checkScope(word, `${part} ${name}()`, source, outside, say);
        });
      });
    }
  }
}

// A formula in a recipe is a block in a CSS field: `shape: <name>` and one link for each slot of that shape.
// This checks the block and writes the formula of recipes/shapes.yaml in its place, so that every later check and the builder read one text.
const SLOT = /\{([a-z][a-z0-9-]*)\}/g;
export const ONE_LINK = /^\{(?:[\w-]+\.[\w.-]+|aria-[\w-]+)\}$/;
const slotsOf = (text) => [...new Set([...text.matchAll(SLOT)].map(([, name]) => name).filter((name) => !name.startsWith('aria-')))];

// Each fault of one shape block. `slot` is the line of the block that is wrong, or null when it is the block itself.
export function shapeFaults(data, book, field) {
  const shape = book.shapes.get(data.shape);
  if (!shape) return [{ slot: 'shape', message: `no shape named ${show(data.shape)} in recipes/${SHAPES}. The shapes are: ${[...book.shapes.keys()].join(', ')}` }];
  const faults = [];
  const say = (slot, message) => faults.push({ slot, message });
  if (!list(shape.fields).includes(field)) say(null, `${field} does not take the shape ${data.shape}. recipes/${SHAPES} gives it: ${list(shape.fields).join(', ')}`);
  const slots = Object.keys(shape.slots);
  for (const slot of slots) {
    const link = data[slot];
    if (!has(data, slot)) say(null, `the shape ${data.shape} needs ${slot}`);
    else if (typeof link !== 'string' || !ONE_LINK.test(link)) say(slot, `${slot} of the shape ${data.shape} takes one link, and ${show(link, true)} is typed by hand${link === 'undecided' ? '. Ask Daniel for the value' : ''}`);
    else {
      const kind = book.kindOf(link.slice(1, -1));
      if (kind && !list(shape.slots[slot]).some((group) => kind === group || kind.startsWith(`${group}.`))) {
        say(slot, `${slot} of the shape ${data.shape} takes ${shape.slots[slot].join(' or ')}, and ${link} is ${kind}`);
      }
    }
  }
  for (const name of Object.keys(data)) if (name !== 'shape' && !slots.includes(name)) say(name, `the shape ${data.shape} has no slot named ${name}`);
  return faults;
}

// A wrong block is named and becomes `undecided`, so that the rest of its file is still read.
export function expandShapes(data, book, say, path = [], key = null) {
  if (Array.isArray(data)) return data.map((item, index) => expandShapes(item, book, say, [...path, index], key));
  if (!isObject(data)) return data;
  // `shape` is also a prop name of the format. It names a formula only as the value of a CSS field.
  if (!has(data, 'shape') || !book.css.has(key)) {
    return Object.fromEntries(Object.entries(data).map(([name, item]) => [name, expandShapes(item, book, say, [...path, name], name)]));
  }
  const faults = shapeFaults(data, book, key);
  const where = path.filter((step) => typeof step === 'string').join(' > ');
  for (const { slot, message } of faults) say(`${where}: ${message}`, slot === null ? path : [...path, slot]);
  if (faults.length) return 'undecided';
  book.used.add(data.shape);
  const shape = book.shapes.get(data.shape);
  return shape.text.replace(SLOT, (whole, name) => (Object.hasOwn(shape.slots, name) ? data[name] : whole));
}

// The text of a shape holds no design value: these numbers are layout, and a zero has its own message.
const LAYOUT_NUMBERS = new Set(['0', '1', '-1', '50%', '100%', '100vh']);
const COLOUR_CODE = /#[0-9a-f]{3,8}\b|(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i;
// The named colours of CSS. `transparent` and `currentColor` hold no colour of their own.
const COLOUR_NAMES = new Set(('aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood '
  + 'cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey '
  + 'darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey '
  + 'darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite '
  + 'gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon '
  + 'lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue '
  + 'lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid '
  + 'mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin '
  + 'navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff '
  + 'peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver '
  + 'skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen').split(' '));
function typedInShape(bare) {
  const numbers = bare.match(/(?<![\w.#])-?\d*\.?\d+(?:%|[a-z]+)?/gi) ?? [];
  return [
    ...numbers.filter((number) => !LAYOUT_NUMBERS.has(number)),
    ...[COLOUR_CODE.exec(bare)?.[0]].filter(Boolean),
    ...(bare.match(/(?<![\w#-])[a-z]+(?![\w(-])/gi) ?? []).filter((word) => COLOUR_NAMES.has(word.toLowerCase())),
  ];
}

// The shapes file: a ceiling that Daniel sets, and the shapes. Each fault of the file has its own message.
// `say` also gets the name of the shape, when the fault is in one. `isKind` says if a slot can take that kind.
export function readShapes(data, say, isKind, css) {
  const shapes = new Map();
  const ceiling = data?.ceiling;
  if (!Number.isInteger(ceiling)) say('ceiling is missing. It is the largest number of shapes, and Daniel sets it');
  const seen = new Map();
  for (const [name, shape] of Object.entries(or(data?.shapes, {}))) {
    const fault = (message) => say(`${name}: ${message}`, name);
    if (typeof shape?.text !== 'string' || !isObject(shape.slots) || typeof shape['made-for'] !== 'string') { fault('a shape has made-for, text and slots'); continue; }
    // Neither fault stops the other checks of the shape.
    if (!Array.isArray(shape.fields) || !shape.fields.length) fault('the shape does not list its fields. Write fields: [the CSS fields that take it]');
    else for (const field of shape.fields) if (!css.has(field)) fault(`fields holds ${show(field)}, which is not a CSS name`);
    if (/\bvar\s*\(/i.test(shape.text)) fault('var() is typed in the text. It takes a value from outside the catalog, also with a fallback. A value is a slot');
    const inText = slotsOf(shape.text);
    for (const slot of inText) if (!Array.isArray(shape.slots[slot]) || !shape.slots[slot].length) fault(`the slot ${slot} does not say which kind of token it takes`);
    for (const [slot, kinds] of Object.entries(shape.slots)) {
      if (!inText.includes(slot)) fault(`the slot ${slot} is not in the text`);
      for (const kind of list(or(kinds, []))) if (!isKind(kind)) fault(`the slot ${slot} takes ${show(kind)}, which is not a group of the catalog or host`);
    }
    if (!inText.length) fault('a shape with no slot is a fixed value. It belongs in the catalog or in the words of a field');
    const bare = shape.text.replace(SLOT, '{}');
    if (/(?<![\w.%-])0(?![\w.%])/.test(bare)) fault('a zero is typed in the text. A zero is a slot that takes {base.space.px-0}');
    for (const value of typedInShape(bare)) fault(`${value} is typed in the text. A design value is a slot`);
    if (seen.has(bare)) fault(`the same formula as ${seen.get(bare)}`); else seen.set(bare, name);
    shapes.set(name, shape);
  }
  if (Number.isInteger(ceiling) && shapes.size > ceiling) say(`${shapes.size} shapes, and the ceiling is ${ceiling}. Only Daniel raises the ceiling`);
  return shapes;
}

// What a shape block is judged by: the CSS names, the shapes of `file` and the catalog. `say` gets each fault of the file and its line.
export function shapeBook(folder, { catalog, file = path.join(folder, SHAPES), say }) {
  const read = (name) => (lstatSync(name, { throwIfNoEntry: false })?.isFile() ? readFileSync(name, 'utf8') : null);
  const book = {
    css: cssNames(folder),
    shapes: new Map(),
    used: new Set(),
    kindOf: (link) => (link.startsWith('host.') ? 'host'
      : catalog.groups.has(link) && !catalog.values.has(link) ? link : foundation(link, catalog.values)),
  };
  const text = read(file);
  if (text === null) return book;
  const parsed = parseYaml(text);
  parsed.problems.forEach((message, index) => say(message, parsed.problemLines[index]));
  book.lineOf = (name) => parsed.lineAt(['shapes', name]);
  if (!parsed.problems.length) {
    // A fault that is in no one shape is about the ceiling.
    const fault = (message, name) => {
      const { line, near } = name === undefined ? placeOf(parsed, ['ceiling']) : { line: book.lineOf(name) };
      say(message, line, near);
    };
    book.shapes = readShapes(parsed.data, fault,
      (kind) => kind === 'host' || catalog.groups.has(kind), book.css);
  }
  return book;
}

// Every written value in a card, look or piece, with the name of its line. With `css`, a value inside a CSS field
// that holds a map, such as a slot of a wrong block, keeps the name of the field.
function* written(object, key = null, css = null, steps = []) {
  if (Array.isArray(object)) {
    for (const [index, item] of object.entries()) yield* written(item, key, css, [...steps, index]);
  } else if (isObject(object)) {
    for (const [name, item] of Object.entries(object)) {
      // The sentence, not the part with that name.
      if (name === 'description' && typeof item === 'string') continue;
      // `max` of the space around the card is a max-width.
      if (key === 'when' && name === 'container' && isObject(item)) {
        for (const [edge, size] of Object.entries(item)) yield* written(size, `${edge}-width`, css, [...steps, name, edge]);
      } else if (!['id', 'textContent', 'props', 'slots', 'contains', 'component', 'layerStyle', 'trigger'].includes(name)) {
        yield* written(item, css?.has(key) && !css.has(name) ? key : name, css, [...steps, name]);
      }
    }
  } else if (typeof object === 'string' || typeof object === 'number') yield [key, String(object), steps];
}

// Every card or look that this one links to, with the steps to the link.
function* targets(object, steps = []) {
  if (Array.isArray(object)) {
    for (const [index, item] of object.entries()) yield* targets(item, [...steps, index]);
  } else if (isObject(object)) {
    for (const [name, item] of Object.entries(object)) {
      if (name === 'component' || name === 'layerStyle') {
        for (const [index, target] of list(item).entries()) yield [target, [...steps, name, ...(Array.isArray(item) ? [index] : [])]];
      } else if (name !== 'examples') yield* targets(item, [...steps, name]);
    }
  }
}

// The name of every line in a look, a piece or the defaults, as the list of the pieces writes it.
function* lineNames(object, prefix = '', steps = []) {
  for (const [name, item] of Object.entries(object)) {
    const line = `${prefix} > ${name}`.replace(/^[ >]+/, '');
    if (isObject(item)) yield* lineNames(item, line, [...steps, name]);
    else yield [line, [...steps, name]];
  }
}

const bodyOf = (object) => without(object, 'examples', 'slots', 'props');

// The defaults have no props and no states, so their rules can ask one thing: the platform that a card is written for.
function checkDefaultRules(defaults, say) {
  for (const [index, { id, when, ...groups }] of [...or(defaults.rules, [])].entries()) {
    if (!isObject(when) || Object.keys(when).join() !== 'platform' || !['mobile', 'desktop'].includes(when.platform)) {
      say(`rule ${show(id)}: when must say platform: mobile or platform: desktop`, ['rules', index, 'when']);
    }
    for (const [group, lines] of Object.entries(groups)) {
      for (const name of Object.keys(lines)) {
        if (!['text', 'surface', 'spacing'].includes(group) || !has(defaults[group], name)) say(`rule ${show(id)}: ${group} ${name} is not a line of the defaults`, ['rules', index, group, name]);
      }
    }
  }
}

// `at` says, for each message, which recipe holds the thing that it names and the steps to it. `from` is the link that led here.
function follow(id, source, opened, out, at, from) {
  if (opened.has(id)) return;
  opened.add(id);
  const { lib, values, context } = source;
  const object = lib.get(id);
  const note = (message, place) => { if (place && !at.has(message)) at.set(message, place); };
  if (object === undefined) {
    const message = `no recipe named ${show(id)}`;
    out.push(message);
    note(message, from);
    return;
  }
  const say = (message, steps = []) => {
    const text = `${id}: ${message}`;
    out.push(text);
    note(text, { id, steps });
  };
  if (context.cards.has(id)) checkCard(object, context, (message, steps) => note(`${id}: ${message}`, { id, steps })).forEach((message) => out.push(`${id}: ${message}`));
  else {
    const blank = (value, where, steps) => {
      if (value === null) say(`${where} is empty`, steps);
      else if (Array.isArray(value)) value.forEach((item, index) => blank(item, where, [...steps, index]));
      else if (isObject(value)) Object.entries(value).forEach(([key, item]) => blank(item, `${where}.${key}`.replace(/^\.+/, ''), [...steps, key]));
    };
    blank(object, '', []);
    const now = new Map(lineNames(object));
    const approved = context.pieceLines.get(id) ?? new Set();
    for (const line of [...approved].filter((name) => !now.has(name)).sort()) say(`the line "${line}" is gone`, line.split(' > '));
    for (const line of [...now.keys()].filter((name) => !approved.has(name)).sort()) say(`the line "${line}" is new, and is not in pieces.csv`, now.get(line));
    if (has(object, 'look')) {
      if (!has(or(object.look, {}), 'color')) say('the look does not say its colour', ['look', 'color']);
    } else if (id !== 'defaults') {
      for (const key of Object.keys(object)) if (!PIECE.includes(key)) say(`${key}: not a word in our list`, [key]);
      for (const key of ['id', 'description', 'tier', 'styles']) if (!has(object, key)) say(`${key} is missing`, [key]);
      if (has(object, 'id') && object.id !== null && object.id !== id) say(`the file calls itself ${show(object.id)}`, ['id']);
    }
    const css = (rules, steps) => {
      for (const [name, value] of Object.entries(or(rules, {}))) {
        if (name === '::before' || name.startsWith('@media (') || name.startsWith('@supports ')) css(value, [...steps, name]);
        else if (name !== 'layerStyle' && !context.css.has(name)) say(`${name} is not a CSS name`, [...steps, name]);
      }
    };
    const given = or(object['needs-from-host'], {});
    for (const name of hostNames(or(object.styles, {}))) if (!has(given, name)) say(`{host.${name}} is not listed under needs-from-host`, ['styles', ...hostSteps(object.styles, name) ?? []]);
    if (id === 'defaults') checkDefaultRules(object, say);
    css(id === 'defaults' ? null : object.styles, ['styles']);
    css(object.look, ['look']);
  }
  const tier = has(object, 'tier') ? object.tier : has(object, 'look') ? 1 : 0;
  const body = bodyOf(object);
  for (const [key, value, steps] of written(body)) {
    for (const link of links(value)) {
      if (link.startsWith('host.') || link.startsWith('aria-')) continue;
      if (context.groups.has(link) && !values.has(link)) {
        for (const name of values.keys()) {
          const problem = name.startsWith(`${link}.`) ? end(name, values) : null;
          if (problem) say(problem, steps);
        }
        continue;
      }
      const problem = end(link, values);
      if (problem) { say(problem, steps); continue; }
      if (id !== 'defaults' && TIER[link.split('.')[0]] > tier && !context.owed.has(`${id} ${link}`)) say(`${show(key)} links up a tier, to ${link}`, steps);
    }
  }
  if (context.scopes) {
    // Behavior and accessibility are sentences, not properties.
    const { 'needs-from-host': given, ...looks } = without(or(object.fixed, object), 'behavior', 'accessibility');
    for (const [key, value, inLooks] of written(looks, null, context.css)) {
      const steps = object.fixed ? ['fixed', ...inLooks] : inLooks;
      const broken = /\{[^{}]*\}?/.exec(value.replace(LINK, ''))?.[0];
      if (broken) say(`${key}: ${broken} is not a link`, steps);
      const outside = (link) => context.outside.has(`${id} ${key} ${link}`);
      const host = /^\{host\.([\w-]+)\}$/.exec(value)?.[1];
      if (host) {
        // What our app gives today stands in the place of the whole value.
        for (const [, today] of written({ [host]: given?.[host] })) {
          if (links(today).length) {
            const hostLine = [...(object.fixed ? ['fixed'] : []), 'needs-from-host', host];
            checkScope(today, key, source, outside, (message) => say(`${key}, needs-from-host ${host}: ${message}`, hostLine));
          }
        }
      } else if (links(value).length) checkScope(value, key, source, outside, (message) => say(`${key}: ${message}`, steps));
    }
  }
  for (const [target, steps] of targets(body)) follow(target, source, opened, out, at, { id, steps, root: from?.root ?? { id, steps } });
}

// `source` is { lib, values, context }: everything that can be linked to, the catalog values, and the card context.
export function followLinks(id, source) {
  const problems = [];
  const opened = new Set();
  const at = new Map();
  follow(id, source, opened, problems, at);
  follow('defaults', source, opened, problems, at);
  return { problems, opened, at };
}

// A value that the catalog gives a linked group, that no card uses and that has no written reason.
export function unusedValues(source) {
  const { lib, values, context } = source;
  const opened = new Set();
  for (const id of context.cards.keys()) for (const name of followLinks(id, source).opened) if (lib.has(name)) opened.add(name);
  const used = new Set();
  for (const id of opened) {
    for (const [, value] of written(without(lib.get(id), 'examples'))) links(value).forEach((link) => used.add(link));
  }
  const problems = [];
  for (const [family, reasons] of context.families) {
    for (const name of values.keys()) {
      const short = name.slice(family.length + 1);
      if (name.startsWith(`${family}.`) && !used.has(name) && !has(reasons, short)) {
        problems.push(`${family}: the catalog value ${short} is not used`);
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------- the folder

export function csvRows(text) {
  const rows = [[]];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character !== '"') cell += character;
      else if (text[index + 1] === '"') { cell += '"'; index += 1; } else quoted = false;
    } else if (character === '"') quoted = true;
    else if (character === ',') { rows.at(-1).push(cell); cell = ''; } else if (character === '\n') {
      rows.at(-1).push(cell);
      rows.push([]);
      cell = '';
    } else if (character !== '\r') cell += character;
  }
  if (cell || rows.at(-1).length) rows.at(-1).push(cell);
  return rows.filter((row) => row.length);
}

// A card has `fixed` and a shared piece has `styles`. Anything else is read as a card, so that its faults are named.
export function kindOf(file, data) {
  if (file === DEFAULTS) return 'defaults';
  if (file === ALLOWED) return 'allowed';
  if (file === SCOPES) return 'scopes';
  if (!isObject(data) || has(data, 'fixed')) return 'card';
  if (has(data, 'styles')) return 'piece';
  if (file === LOOKS_FILE && Object.keys(data).length && Object.values(data).every(isObject)) return 'looks';
  return 'card';
}

export function loadRecipes(folder, { catalog = loadCatalog(path.join(folder, '..', 'token_catalog')) } = {}) {
  const problems = [];
  // `near` says that the message has no line of its own. `byLine` keeps the same message on two lines as two problems.
  const report = (file, message, { line, near } = {}, byLine = false) => {
    if (!problems.some((problem) => problem.file === file && problem.message === message && (!byLine || problem.line === line))) {
      problems.push({ file, message, ...(line !== undefined && { line }), ...(near && { near }) });
    }
  };
  const texts = new Map();
  const cards = new Map();
  const looks = new Map();
  const pieces = new Map();
  const files = new Map();
  const owed = new Set();
  const outside = new Set();
  const byHand = new Map();
  const families = new Map();
  let scopes;
  let defaults;
  catalog.problems?.forEach((message) => report('token_catalog', message));

  let entries = [];
  try {
    if (!lstatSync(folder).isDirectory()) throw new Error('not a folder');
    entries = readdirSync(folder, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  } catch {
    report('', 'no recipes folder here (a folder, not a symlink)');
  }
  const add = (map, id, file, value, what, steps = ['id']) => {
    if (cards.has(id) || pieces.has(id) || looks.has(id)) report(file, `two ${what} have the id ${id}: this file and ${files.get(id)}`, placeOf(texts.get(file), steps));
    else { map.set(id, value); files.set(id, file); }
  };
  const allow = (file, data) => {
    const wrong = (message, ...steps) => report(file, message, placeOf(texts.get(file), steps));
    for (const [index, row] of [...or(data?.owed, [])].entries()) {
      if (truthy(row?.card) && truthy(row.link) && truthy(row.reason)) owed.add(`${row.card} ${row.link}`);
      else wrong('each owed link needs a card, a link and a reason', 'owed', index);
    }
    for (const [index, row] of [...or(data?.scopes, [])].entries()) {
      if (['card', 'property', 'link', 'reason'].every((line) => truthy(row?.[line]))) outside.add(`${row.card} ${row.property} ${row.link}`);
      else wrong('each use outside its scope needs a card, a property, a link and a reason', 'scopes', index);
    }
    for (const [index, row] of [...or(data?.['written-by-hand'], [])].entries()) {
      if (['card', 'line', 'reason'].every((name) => truthy(row?.[name]))) byHand.set(row.card, [...(byHand.get(row.card) ?? []), row.line]);
      else wrong('each value written by hand needs a card, a line and a reason', 'written-by-hand', index);
    }
    for (const [family, reasons] of Object.entries(or(data?.families, {}))) {
      if (!isObject(reasons) || !Object.values(reasons).every(truthy)) {
        const unexplained = isObject(reasons) ? Object.keys(reasons).find((name) => !truthy(reasons[name])) : undefined;
        wrong(`${family}: each value that no card uses needs a reason`, 'families', family, ...(unexplained === undefined ? [] : [unexplained]));
      }
      families.set(family, reasons);
    }
  };
  // The shapes and the CSS names come first: every other file may use them.
  const book = shapeBook(folder, { catalog, say: (message, line, near) => report(SHAPES, message, { line, near }, true) });
  for (const entry of entries) {
    const file = entry.name;
    if (file === '.DS_Store' || file === README) continue;
    if (!entry.isFile()) { report(file, `${entry.isSymbolicLink() ? 'a symlink' : 'a folder'} is not allowed in the recipes folder`); continue; }
    if ([...OLDER_LISTS.values()].some((older) => older.file === file)) continue;
    if (!file.endsWith('.yaml')) {
      report(file, `not part of the recipe format; a card is one YAML file named <id>.yaml, and a list is YAML too. ${LAYOUT}`, WHOLE_FILE);
      continue;
    }
    const text = readFileSync(path.join(folder, file), 'utf8');
    const parsed = parseYaml(text);
    if (LISTS.includes(file) && !parsed.problems.length) listFaults(text, parsed).forEach((message) => report(file, message, WHOLE_FILE));
    // The book of shapes and the value checker name what is wrong inside these two.
    if (file === SHAPES || file === WORD_LIST) continue;
    if (parsed.problems.length) { parsed.problems.forEach((message, index) => report(file, message, { line: parsed.problemLines[index] })); continue; }
    if (OLDER_LISTS.has(file)) continue;
    texts.set(file, parsed);
    const data = expandShapes(parsed.data, book, (message, steps) => report(file, message, { line: parsed.lineAt(steps) }, true));
    const kind = kindOf(file, data);
    if (kind === 'defaults') { defaults = data; files.set('defaults', file); } else if (kind === 'allowed') allow(file, data);
    else if (kind === 'scopes') scopes = readScopes(data);
    else if (kind === 'looks') {
      for (const [name, look] of Object.entries(data)) add(looks, `${LOOKS}${name}`, file, { look }, 'looks', [name]);
    } else if (typeof data?.id !== 'string') {
      const isList = kind === 'card' && !has(data, 'fixed');
      report(file, `no id. A ${kind} is a map with an id${isList ? '. A new list needs its name in LISTS of atelier-engine/lib/recipe.mjs and in recipes/README.md' : ''}`,
        placeOf(parsed, ['id']));
    } else if (kind === 'piece') add(pieces, data.id, file, data, 'pieces');
    else {
      if (file !== `${data.id}.yaml`) report(file, `the file must be named ${data.id}.yaml, after the id on the card`, placeOf(parsed, ['id']));
      add(cards, data.id, file, data, 'cards');
    }
  }
  for (const name of book.shapes.keys()) if (!book.used.has(name) && !problems.length) report(SHAPES, `${name}: no recipe uses this shape`, { line: book.lineOf(name) });
  if (entries.length) {
    const present = (name) => entries.some((entry) => entry.name === name);
    for (const file of [README, DEFAULTS, ALLOWED, SCOPES]) if (!present(file)) report(file, 'this file of the format is missing');
    for (const [file, older] of OLDER_LISTS) {
      if (present(file) && present(older.file)) report(older.file, `the same list is in ${file}. Take this file away`, WHOLE_FILE);
      if (!present(file) && !present(older.file)) report(older.file, 'this file of the format is missing');
    }
  }

  const listed = (name) => or(readList(name, plainFile(folder))?.data, {});
  const aria = listed(ARIA_NAMES);
  const entryIds = [...catalog.groups].filter((name) => name.split('.').length === 3);
  const context = {
    cards,
    styles: new Set([...looks.keys(), ...pieces.keys()]),
    recipeIds: new Set([...cards.keys(), ...pieces.keys(), ...entryIds]),
    words: new Set(Object.keys(or(listed(WORDS).words, {}))),
    css: book.css,
    aria: new Set([...list(or(aria.names, [])), ...list(or(aria.roles, [])).map((role) => `role ${role}`)]),
    glyphs: catalog.glyphs,
    groups: catalog.groups,
    pieceLines: new Map(Object.entries(or(listed(PIECES).pieces, {})).map(([piece, lines]) => [piece, new Set(list(lines))])),
    owed,
    outside,
    byHand,
    scopes,
    families,
  };
  const lib = new Map([...cards, ...pieces, ...looks, ['defaults', defaults ?? {}]]);
  const source = { lib, values: catalog.values, context };
  const result = { cards, looks, pieces, defaults, lib, files, context, catalog, problems };
  if (!entries.length) return result;

  // A file that is not shaped like a card can stop a check. That is a problem with the file, not a crash.
  let broken = false;
  const guarded = (file, run) => {
    try {
      run();
    } catch (error) {
      broken = true;
      report(file, `cannot be checked, it is not shaped like a card or a piece: ${error.message}`, WHOLE_FILE);
    }
  };
  // The line of a thing in the file of the recipe `id`. A look stands in its file under its own name, not under `look`.
  const placeIn = (id, steps, message) => {
    const text = texts.get(files.get(id));
    if (!text) return {};
    const inFile = looks.has(id) ? [id.slice(LOOKS.length), ...(steps[0] === 'look' ? steps.slice(1) : steps)] : steps;
    return placeOf(text, inFile, message);
  };
  // A message that names a recipe of another file is given the line of the link that leads there.
  const placeFor = (place, file, message) => {
    // A recipe that has no file, such as a missing defaults.yaml, has no line anywhere.
    if (!place || !files.has(place.id)) return {};
    if (files.get(place.id) === file) return placeIn(place.id, place.steps, message);
    if (!place.root || files.get(place.root.id) !== file) return WHOLE_FILE;
    return { line: placeIn(place.root.id, place.root.steps, message).line, near: 'no line of its own: the line of the link that leads there' };
  };
  // Every card, look and piece is followed, linked or not.
  for (const id of lib.keys()) {
    guarded(files.get(id) ?? DEFAULTS, () => {
      const { problems: found, at } = followLinks(id, source);
      for (const message of found) {
        const named = message.slice(0, message.indexOf(': '));
        const file = files.get(named) ?? files.get(id) ?? '';
        report(file, message, placeFor(at.get(message), file, message));
      }
    });
  }
  // README: a card links only to its own tier or lower. That holds for links to cards too.
  for (const [id, card] of cards) {
    const file = files.get(id);
    if (card.tier !== null && !(Number.isInteger(card.tier) && card.tier >= 0 && card.tier <= 6)) {
      report(file, `tier must be a number from 0 to 6, not ${show(card.tier)}`, placeIn(id, ['tier']));
    }
    guarded(file, () => {
      for (const [target, steps] of targets(bodyOf(card))) {
        if (cards.get(target)?.tier > card.tier) report(file, `${id}: links up a tier, to the card ${target}`, placeIn(id, steps));
      }
    });
  }
  if (!broken) {
    guarded(ALLOWED, () => unusedValues(source).forEach((message) => {
      const [, family, name] = /^(.*?): the catalog value (.*) is not used$/.exec(message);
      report(ALLOWED, message, placeOf(texts.get(ALLOWED), ['families', family, name]));
    }));
  }
  return result;
}

// ---------------------------------------------------------------- numbers

// A catalog number has no unit. The place where it is used decides the unit (README, "Numbers").
const plain = (number) => String(Number(Number(number.toFixed(6)).toPrecision(6)));

function splitOutsideBrackets(text, separator) {
  const out = [];
  let depth = 0;
  let item = '';
  for (const character of text) {
    if (character === '(') depth += 1;
    if (character === ')') depth -= 1;
    if (character === separator && !depth) { out.push(item); item = ''; } else item += character;
  }
  out.push(item);
  return out;
}

// The numbers multiplied, as one figure with its unit. Null when one of them is not a number.
function workedOut(factors, unit, raw) {
  let number = 1;
  for (const factor of factors) {
    const text = factor.startsWith('{') ? raw(factor.slice(1, -1)) : factor;
    if (!/^-?[\d.]+(e-?\d+)?$/.test(text)) return null;
    number *= Number(text);
  }
  return `${plain(unit === '%' ? number * 100 : number)}${unit}`;
}

// One catalog number, or a multiplication of catalog numbers, in a place that has a unit.
function withUnit(word, unit, raw, number) {
  const match = /^(?:calc\()?((?:\{[\w.-]+\}|[\d.]+)(?: \* (?:\{[\w.-]+\}|[\d.]+))*)\)?$/.exec(word);
  return match && word.includes('{') ? number(match[1].split(' * '), unit, raw) : null;
}

function insideFunctions(text, raw, number) {
  let out = '';
  let index = 0;
  const opening = /(color-mix|linear-gradient|radial-gradient)\(/y;
  while (index < text.length) {
    opening.lastIndex = index;
    const match = opening.exec(text);
    if (!match) { out += text[index]; index += 1; continue; }
    const start = opening.lastIndex;
    const close = closing(text, start);
    if (close < 0) throw new Error(`unclosed bracket in ${text}`);
    const name = match[1];
    const inside = splitOutsideBrackets(text.slice(start, close), ',').map((argument, position) => {
      const words = splitOutsideBrackets(argument.trim(), ' ').filter(Boolean);
      const mix = name === 'color-mix';
      const unit = name === 'linear-gradient' && !position ? 'deg' : '%';
      // Kept as written: the first word of a later argument (its colour) and the colour space of a mix.
      const keep = (at) => (position ? at === 0 : mix);
      const converted = words.map((word, at) => (keep(at) ? word : withUnit(word, unit, raw, number) ?? word));
      return insideFunctions(converted.join(' '), raw, number);
    });
    out += `${name}(${inside.join(', ')})`;
    index = close + 1;
  }
  return out;
}

// The CSS text for one line of a card. `raw` gives the text of one catalog link, for one mode.
// `number` writes the numbers of a place that has a unit: worked out here, or kept live by the card writer.
export function cssValue(property, value, raw, number = workedOut) {
  const text = String(value);
  if (property === 'letter-spacing' || property === 'word-spacing') {
    const spaced = withUnit(text, 'em', raw, number);
    if (spaced !== null) return spaced;
  }
  const out = insideFunctions(text, raw, number).replace(/\{(?!host\.|aria-)([\w.-]+)\}/g, (_, link) => raw(link));
  if (out.replace(HOST, '').includes('{')) throw new Error(`left over in ${property}: ${out}`);
  return out;
}
