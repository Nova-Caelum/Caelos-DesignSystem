// The shapes: recipes/shapes.yaml, and each shape block of a recipe.
import { ONE_LINK, typedInShape } from '../lib/recipe-data.mjs';
import { entries, get, names, nearest, scalar, show } from './document.mjs';

const SLOT = /\{([a-z][a-z0-9-]*)\}/g;
const LINES = ['made-for', 'text', 'slots'];
export const SHAPE_LINES = [...LINES, 'fields'];
// The line of a card that makes a block a shape.
export const SHAPE = 'shape';
export const needsCalc = (text) => / [*/] /.test(text.replace(/calc\((?:[^()]|\([^()]*\))*\)/g, ''));

// The shapes by name. A shape with a fault is marked `bad`: its own file names it, and no block of it is judged.
export function checkShapes(root, { css, groups }, report) {
  const shapes = new Map();
  const ceiling = scalar(get(root, 'ceiling'));
  if (!Number.isInteger(ceiling)) report('shapes-ceiling', ['ceiling'], 'The ceiling is missing, or it is not a whole number.', 'Daniel sets the ceiling. Write it back.');
  const list = names(get(root, 'shapes'));
  if (!list) {
    report('list-heading-missing', ['shapes'], 'shapes.yaml has no map under "shapes".', 'Write the shapes under "shapes:".');
    return null;
  }
  const seen = new Map();
  for (const [name, shape] of list) {
    const found = { text: undefined, fields: new Set(), slots: new Map(), bad: false };
    shapes.set(name, found);
    const fault = (rule, steps, what, fix) => { found.bad = true; report(rule, steps, `${name}: ${what}`, fix); };
    const text = scalar(get(shape, 'text'));
    const slots = get(shape, 'slots');
    const lines = [typeof scalar(get(shape, 'made-for')) === 'string', typeof text === 'string', slots?.kind === 'map'];
    if (lines.includes(false)) {
      const line = LINES[lines.indexOf(false)];
      fault('shape-line-missing', [...shape.steps, line], `the shape has no readable "${line}".`, 'A shape has made-for, text, slots and fields.');
      continue;
    }
    found.text = text;
    const fields = get(shape, 'fields');
    if (fields?.kind !== 'list' || !fields.items.length) fault('shape-no-fields', [...shape.steps, 'fields'], 'the shape does not list its fields.', 'Write fields: [the CSS fields that take it].');
    else {
      for (const field of fields.items) {
        found.fields.add(String(scalar(field)));
        if (css && !css.has(scalar(field))) fault('shape-field-not-css', field.steps, `fields holds "${show(field)}", which is not a CSS name.`, `${nearest(show(field), css)}Write a CSS name.`);
      }
    }
    const inText = new Set([...text.matchAll(SLOT)].map(([, slot]) => slot).filter((slot) => !slot.startsWith('aria-')));
    const textAt = [...shape.steps, 'text'];
    if (/\bvar\s*\(/i.test(text)) fault('shape-var', textAt, 'var() is typed in the text.', 'A value from outside the catalog is a slot.');
    // One finding for the slots of a shape that do not match its text: one wrong line makes all of them.
    const unnamed = [...inText].filter((slot) => !slots.entries.has(slot));
    const unused = [...slots.entries.keys()].filter((slot) => !inText.has(slot));
    if (unnamed.length) fault('shape-slot-without-kind', textAt, `no kind of token is named for: ${unnamed.join(', ')}.`, `${nearest(unnamed[0], slots.entries.keys())}Name each slot of the text under "slots".`);
    if (unused.length) fault('shape-slot-not-in-text', slots.entries.get(unused[0]).steps, `not in the text: ${unused.join(', ')}.`, `${nearest(unused[0], inText)}Put it in the text, or take it out.`);
    for (const [slot, kinds] of slots.entries) {
      found.slots.set(slot, kinds.kind === 'list' ? kinds.items.map(scalar) : []);
      if (!inText.has(slot)) continue;
      if (kinds.kind !== 'list' || !kinds.items.length) fault('shape-slot-without-kind', kinds.steps, `the slot ${slot} does not say which kind of token it takes.`, 'Write a list of groups of the catalog.');
      else {
        for (const kind of kinds.items) {
          if (kind.value !== 'host' && !groups.has(kind.value)) fault('shape-slot-kind-unknown', kind.steps, `the slot ${slot} takes "${show(kind)}", which is not a group of the catalog or host.`, `${nearest(show(kind), [...groups, 'host'])}Write a group of the catalog.`);
        }
      }
    }
    if (!inText.size && !slots.entries.size) fault('shape-no-slot', textAt, 'a shape with no slot is a fixed value.', 'It belongs in the catalog or in the words of a field.');
    const bare = text.replace(SLOT, '{}');
    if (/(?<![\w.%-])0(?![\w.%])/.test(bare)) fault('shape-typed-value', textAt, 'a zero is typed in the text.', 'A zero is a slot that takes {base.space.px-0}.');
    for (const value of typedInShape(bare)) fault('shape-typed-value', textAt, `${value} is typed in the text.`, 'A design value is a slot.');
    if (needsCalc(bare)) fault('needs-calc', textAt, 'the text multiplies or divides outside calc().', 'Put it inside calc().');
    if (seen.has(bare)) fault('shape-twice', textAt, `the same formula as ${seen.get(bare)}.`, 'A formula is written one time. Use one shape.');
    else seen.set(bare, name);
  }
  if (Number.isInteger(ceiling) && shapes.size > ceiling) report('shapes-over-ceiling', ['ceiling'], `There are ${shapes.size} shapes, and the ceiling is ${ceiling}.`, 'Only Daniel raises the ceiling.');
  return shapes;
}

// One block in the CSS field `field`. Gives the formula with its links in place, or null when it cannot be judged.
export function checkBlock(block, field, { shapes, kindOf }, report) {
  const name = scalar(get(block, SHAPE));
  const shape = shapes?.get(name);
  if (!shapes || shape?.bad) return null;
  if (!shape) {
    report('shape-unknown', [...block.steps, SHAPE], `There is no shape named "${show(get(block, SHAPE))}".`, `${nearest(name, shapes.keys())}Use a shape of recipes/shapes.yaml.`);
    return null;
  }
  let sound = true;
  const fault = (rule, steps, what, fix) => { sound = false; report(rule, steps, what, fix); };
  if (!shape.fields.has(field)) fault('shape-field-refused', block.steps, `${field} does not take the shape ${name}.`, `The shape goes in: ${[...shape.fields].join(', ')}.`);
  for (const [slot, kinds] of shape.slots) {
    const item = entries(block).get(slot);
    if (!item) { fault('shape-slot-missing', block.steps, `The shape ${name} needs "${slot}".`, `Give "${slot}" one link.`); continue; }
    const link = scalar(item);
    if (typeof link !== 'string' || !ONE_LINK.test(link)) {
      fault('shape-slot-not-link', item.steps, `"${slot}" of the shape ${name} takes one link, and "${show(item)}" is typed by hand.`, link === 'undecided' ? 'Ask Daniel for the value.' : 'Write one link.');
      continue;
    }
    const kind = kindOf(link.slice(1, -1));
    if (kind && !kinds.some((group) => kind === group || kind.startsWith(`${group}.`))) fault('shape-slot-kind', item.steps, `"${slot}" of the shape ${name} takes ${kinds.join(' or ')}, and ${link} is ${kind}.`, 'Link a value of that kind.');
  }
  for (const [key, item] of entries(block)) {
    if (key !== SHAPE && !shape.slots.has(key)) fault('shape-slot-unknown', item.steps, `The shape ${name} has no slot named "${key}".`, `${nearest(key, shape.slots.keys())}Take the line out.`);
  }
  if (!sound) return null;
  return shape.text.replace(SLOT, (whole, slot) => (shape.slots.has(slot) ? String(scalar(get(block, slot))) : whole));
}
