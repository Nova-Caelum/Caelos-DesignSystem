// The links of a document: each names a value, goes down a tier or stays, and stands in a place that is made for it.
import { closing, end, foundation, splitOutsideBrackets } from '../lib/recipe-data.mjs';
import { entries, get, names, nearest, scalar, show } from './document.mjs';
import { checkBlock, needsCalc } from './shapes.mjs';

export const TIER = new Map([['base', 0], ['sys', 0], ['primitives', 1], ['controls', 2], ['overlays', 3], ['patterns', 4], ['units', 5], ['regions', 6]]);
export const rankOf = (id) => TIER.get(String(id).split('.')[0]);
export const LINK = /\{([\w.-]+)\}/g;
const linksIn = (text) => [...text.matchAll(LINK)].map(([, link]) => link);
// Lines whose text is a name or words for the screen, and no value.
export const NOT_VALUES = new Set(['id', 'textContent', 'props', 'slots', 'contains', 'component', 'layerStyle', 'trigger']);
// Lines of sentences, and needs-from-host, which is judged where the card uses it: no scope is judged on them.
const QUIET = new Set(['behavior', 'accessibility', 'needs-from-host']);
const SAME_PLACE = ['', 'calc', 'min', 'max', 'clamp', 'minmax', 'repeat', 'fit-content'];
const PARTS = { first: 'the first part of', colour: 'the colour in', number: 'the number in' };
export const FUNCTION_PARTS = Object.keys(PARTS);
export const SCOPE_ROW = ['properties', 'takes'];

// Which groups of values each place takes, from recipes/scopes.yaml. Null when the list cannot be read in full: then
// its own file names the fault, and no value is judged against it.
export function readScopes(root, groups, report) {
  const rows = get(root, 'scopes');
  if (rows?.kind !== 'list') {
    report('list-heading-missing', ['scopes'], 'scopes.yaml has no list under "scopes".', 'Write the rows under "scopes:".');
    return null;
  }
  let sound = true;
  const strings = (node, steps, known = () => true) => {
    const items = node?.kind === 'list' ? node.items : [];
    const bad = items.find((item) => typeof scalar(item) !== 'string' || !known(item.value));
    if (bad || !items.length) {
      sound = false;
      report('list-entry', bad?.steps ?? steps, 'This line of scopes.yaml does not hold a list of names that are there.', 'Write a property, a group of the catalog or a function.');
    }
    return items.map(scalar);
  };
  const group = (name) => groups.has(name) || name.endsWith('()');
  const takes = new Map();
  for (const row of rows.items) {
    const names = strings(get(row, 'takes'), [...row.steps, 'takes'], group);
    for (const property of strings(get(row, 'properties'), [...row.steps, 'properties'])) takes.set(property, names);
  }
  for (const [name, parts] of entries(get(root, 'functions'))) {
    for (const [part, words] of Object.entries(PARTS)) if (entries(parts).has(part)) takes.set(`${words} ${name}`, strings(get(parts, part), [...parts.steps, part], group));
  }
  return sound ? { takes, rows: rows.items.length, made: new Map([...entries(get(root, 'made-for'))].map(([name, words]) => [name, show(words)])) } : null;
}

// Each written value under `node`, with the CSS field or the line that it stands in.
export function* written(node, key, css) {
  if (!node) return;
  if (node.kind === 'list') for (const item of node.items) yield* written(item, key, css);
  else if (node.kind === 'map') {
    if (node.entries.has('shape') && css?.has(key)) { yield { key, block: node }; return; }
    for (const [name, item] of node.entries) {
      // The sentence, not the part with that name.
      if (name === 'description' && typeof scalar(item) === 'string') continue;
      // `max` of the space around the card is a max-width.
      if (key === 'when' && name === 'container' && item.kind === 'map') {
        for (const [edge, size] of item.entries) yield* written(size, `${edge}-width`, css);
      } else if (!NOT_VALUES.has(name)) yield* written(item, css?.has(key) && !css.has(name) ? key : name, css);
    }
  } else if (typeof node.value === 'string' || typeof node.value === 'number') yield { key, node, text: String(node.value) };
}

// The value with the nearest number in the groups that a place takes, copied from the card check before V2. Nothing
// when no number is within a quarter of it.
function nearNumber(link, groups, { values }) {
  const number = (name) => {
    const { t, v } = values.get(name);
    return t === 'dimension' ? { size: v.value, unit: v.unit } : { size: v, unit: t };
  };
  const base = foundation(link, values);
  const wrong = number(base ?? link);
  if (typeof wrong.size !== 'number') return '';
  const [near] = groups.flatMap((group) => [...values.keys()].filter((name) => name.startsWith(`${group}.`)))
    .map((name) => ({ name, ...number(name) }))
    .filter(({ size, unit }) => unit === wrong.unit && Math.abs(size - wrong.size) <= Math.abs(wrong.size) / 4)
    .sort((a, b) => Math.abs(a.size - wrong.size) - Math.abs(b.size - wrong.size));
  if (!near) return '';
  return near.size === wrong.size ? ` ${near.name} has the same number.` : ` The nearest number is ${near.name}.`;
}

// `say(steps, what)` gets each link of `text` that is not made for `place`.
function scope(text, place, where, context, outside) {
  const { values, groups, scopes, report } = context;
  const { made, takes } = scopes;
  const say = (what, name) => {
    const near = name && values.has(name) ? nearNumber(name, taken, context) : '';
    if (!context.exceptions) return;
    for (const at of where(name)) report('scope', at, what, `Link a value that is made for this place. recipes/scopes.yaml has the list.${near}`);
  };
  const taken = takes.get(place);
  if (!taken) { say(`recipes/scopes.yaml does not say which values ${place} takes.`); return; }
  const wanted = () => {
    const all = taken.map((group) => (made.has(group) ? `${made.get(group)} (${group})` : group));
    return all.length > 1 ? `${all.slice(0, -1).join(', ')} or ${all.at(-1)}` : all[0];
  };
  const judge = (link) => {
    if (/^(host\.|aria-)/.test(link) || taken.some((group) => link.startsWith(`${group}.`)) || outside(link)) return;
    if (!values.has(link)) {
      if (groups.has(link)) say(`${link} is a group of values, and ${place} takes ${wanted()}.`, link);
      return;
    }
    if (end(link, values)) return;
    const base = foundation(link, values);
    const [type, baseType] = [link, base].map((name) => values.get(name)?.t);
    if (!base) say(`${link} has a value of its own and no foundation, and ${place} takes ${wanted()}.`, link);
    else if (type !== baseType) say(`${link} is a ${type} in the catalog, and ${base}, which it stands for, is a ${baseType}.`, link);
    else if (!taken.some((group) => base.startsWith(`${group}.`))) {
      const purpose = [...made].find(([group]) => base.startsWith(`${group}.`))?.[1] ?? 'another place';
      say(`${link} is ${base === link ? '' : `${base}, `}made for ${purpose}, and ${place} takes ${wanted()}.`, link);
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
    if (SAME_PLACE.includes(name)) scope(inside, place, where, context, outside);
    else if (!taken.includes(`${name}()`)) say(`${place} does not take ${name}(). It takes ${wanted()}.`);
    else {
      splitOutsideBrackets(inside, ',').forEach((argument, position) => {
        splitOutsideBrackets(argument.trim(), ' ').filter(Boolean).forEach((word, at) => {
          const part = !position ? PARTS.first : at ? PARTS.number : PARTS.colour;
          if (word.includes('{')) scope(word, `${part} ${name}()`, where, context, outside);
        });
      });
    }
  }
}

// A link names a value of the catalog, which ends in a number or a colour, and does not go up a tier.
function link(name, key, steps, { id, stem, rank }, context) {
  const { values, groups, owed, report } = context;
  if (name.startsWith('host.') || name.startsWith('aria-')) return;
  if (groups.has(name) && !values.has(name)) {
    for (const value of values.keys()) {
      const problem = value.startsWith(`${name}.`) && end(value, values);
      if (problem) report('link-broken', steps, `${problem}.`, 'Correct the token catalog.');
    }
    return;
  }
  const problem = end(name, values);
  if (problem) report('link-broken', steps, `${problem}.`, `${values.has(name) ? '' : nearest(name, values.keys())}Link a value of the token catalog.`);
  else if (rank !== undefined && TIER.get(name.split('.')[0]) > rank && context.exceptions && !owed.has(`${id} ${name}`) && !owed.has(`${stem} ${name}`)) {
    report('link-up-tier', steps, `"${key}" links up a tier, to ${name}.`, 'Link a value of your own tier or lower.');
  }
}

// The links of one document. `node` holds its lines; `rank` is its tier, or undefined when it is not judged.
export function checkValues({ id, stem = id, rank, node, card = false }, context) {
  if (node?.kind !== 'map') return;
  const { css, outside, scopes, report } = context;
  const document = { id, stem, rank };
  // A card keeps its values under `fixed`. Its examples, slots and props hold no value of the design.
  const fixed = card ? get(node, 'fixed') : undefined;
  const host = names(get(card ? fixed : node, 'needs-from-host'));
  const visit = (item, key, { quiet = false, strict = false } = {}) => {
    for (const found of written(item, key, css)) {
      let { text } = found;
      let steps = found.node?.steps;
      // The lines that give one link: each slot of a block that holds it.
      let linesOf = () => [steps];
      if (found.block) {
        text = checkBlock(found.block, found.key, context, report);
        if (text === null) continue;
        steps = found.block.steps;
        const slots = [...found.block.entries.values()];
        linesOf = (name) => {
          const given = slots.filter((slot) => scalar(slot) === `{${name}}`).map((slot) => slot.steps);
          return given.length ? given : [steps];
        };
      }
      // Two values multiplied outside calc() is not CSS. An icon line in px does not follow the frame.
      if (strict) {
        if (!found.block && needsCalc(text)) report('needs-calc', steps, `"${text}" multiplies or divides outside calc().`, 'Use a shape: only the text of a shape can hold this.');
        if (found.key === 'stroke-width' && !text.includes('%')) report('stroke-width', steps, `"${text}" does not follow the size of the icon.`, 'Write a share of the icon frame.');
      }
      for (const name of linksIn(text)) for (const at of linesOf(name)) link(name, found.key, at, document, context);
      if (quiet || !scopes) continue;
      const broken = /\{[^{}]*\}?/.exec(text.replace(LINK, ''))?.[0];
      if (broken && !found.block) report('link-braces', steps, `"${broken}" is not a link.`, 'Write one link between braces, such as {base.space.px-8}.');
      const allowed = (name) => outside.has(`${id} ${found.key} ${name}`) || outside.has(`${stem} ${found.key} ${name}`);
      const given = /^\{host\.([\w-]+)\}$/.exec(text)?.[1];
      if (given) {
        // What our app gives today stands in the place of the whole value.
        for (const today of written(host?.get(given), given, null)) {
          if (today.text !== undefined && linksIn(today.text).length) scope(today.text, found.key, () => [today.node.steps], context, allowed);
        }
      } else if (linksIn(text).length) scope(text, found.key, (name) => (name ? linesOf(name) : [steps]), context, allowed);
    }
  };
  for (const [name, item] of node.entries) {
    if (name === 'description' || NOT_VALUES.has(name) || (card && (name === 'fixed' || name === 'examples'))) continue;
    visit(item, name, { quiet: QUIET.has(name) });
  }
  if (fixed?.kind !== 'map') return;
  for (const [name, item] of fixed.entries) {
    if (name === 'description' || NOT_VALUES.has(name)) continue;
    visit(item, name, { quiet: QUIET.has(name), strict: name !== 'behavior' });
  }
}
