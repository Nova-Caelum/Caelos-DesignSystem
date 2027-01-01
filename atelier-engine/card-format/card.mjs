// The rules of one card. Each rule name points to one sentence of recipes/README.md.
import { PLATFORMS } from '../lib/catalog-platform.mjs';
import { blank, EMPTY, entries, filled, get, itemsOf, listed, names, nearest, scalar, show, unreadable } from './document.mjs';
import { checkKinds } from './kinds.mjs';
import { BEFORE, emptyValues, lookLines, PIECE, undecided } from './pieces.mjs';
import { SHAPE } from './shapes.mjs';
import { NOT_VALUES } from './values.mjs';

const TOP = ['id', 'isVariantOf', 'description', 'tier', 'platform', 'lifecycle', 'slots', 'props', 'examples', 'fixed'];
const FIXED = ['anatomy', 'states', 'rules', 'behavior', 'accessibility', 'needs-from-host'];
const SLOT_LINES = ['part', 'accepts', 'min', 'max'];
const PROP_LINES = ['enum', 'type', 'default', 'required'];
const PART_LINES = ['component', 'layerStyle', 'contains', 'slots', 'props', 'textContent'];
// What the card that holds another card can set on it (README, "Which line wins", step 5). Rights go by the name of the card.
const PLACE = ['justify-self', 'align-self', 'margin-left', 'margin-top', 'grid-column'];
const RIGHTS = new Map([
  ['primitives.shared.icon', ['width', 'height', 'color', 'opacity']],
  ['controls.shared.button-menu-row', ['min-height', 'font-size', 'line-height']],
]);
const NEVER_INSIDE = new Set(['contains', 'layerStyle', 'textContent']);
const BASE_STATES = ['default', 'hover', 'focus', 'pressed'];
const ON_OFF = ['success', 'disabled', 'selected'];
const HOST_VALUE = /^\{host\.[\w-]+\}$/;
const WHEN_WORDS = ['state', 'container', 'first', 'last'];
// The words that the check reads one at a time, and the values that it knows by name.
const ONE = { when: 'when', order: 'precedence', confirming: 'confirming', role: 'role' };
const ACCEPT_WORDS = ['text', 'free-content'];
const PROP_TYPES = ['boolean', 'string'];
const COUNTED = ['aria-posinset', 'aria-setsize'];
// Each word of a card, a shared piece or the defaults that the check knows by itself. words.yaml has each one.
export const CARD_WORDS = new Set([TOP, FIXED, SLOT_LINES, PROP_LINES, PART_LINES, BASE_STATES, ON_OFF, WHEN_WORDS,
  Object.values(ONE), ACCEPT_WORDS, PROP_TYPES, COUNTED, PIECE, NOT_VALUES, [BEFORE, SHAPE]].flatMap((words) => [...words]));

const takes = (slot) => listed(get(slot, 'accepts')).map(scalar);
const takesFreeContent = (slot) => takes(slot).includes('free-content');
// A whole number, 0 or more, and null when the line is not there or holds another thing.
const whole = (node) => (Number.isInteger(scalar(node)) && node.value >= 0 ? node.value : null);
// The slots that live inside another slot.
const innerSlots = (slots) => new Set([...slots.values()].flatMap(takes).filter((name) => slots.has(name)));
const required = (prop) => scalar(get(prop, 'required')) === true;
// The slots or props of a card that another card holds, or null when one of them cannot be read: that fault has its
// own finding in its card, and a card that holds it is not judged by it.
function known(card, line) {
  const found = names(get(card, line));
  const readable = (entry) => entry.kind === 'map' && (line === 'props' || entry.entries.has('accepts'));
  return found && [...found.values()].every(readable) ? found : null;
}
// What a card cannot do without, or null when the card cannot say. A slot inside another slot is filled there.
function must(card) {
  const slots = known(card, 'slots');
  const props = known(card, 'props');
  if (!slots || !props) return null;
  // A `min` or a `required` that cannot be read has its own finding, and then what the card needs is not known.
  const unread = [...slots.values()].some((slot) => get(slot, 'min') && whole(get(slot, 'min')) === null)
    || [...props.values()].some((prop) => get(prop, 'required') && typeof scalar(get(prop, 'required')) !== 'boolean');
  if (unread) return null;
  const inner = innerSlots(slots);
  return [
    ...[...slots].filter(([name, slot]) => whole(get(slot, 'min')) > 0 && !inner.has(name)).map(([name]) => name),
    ...[...props].filter(([, prop]) => required(prop)).map(([name]) => name),
  ];
}
// The card that a slot takes, when it takes only one. An item does not say which of two cards it fills.
function onlyCard(slot, cards) {
  const named = takes(slot).filter((name) => String(name).startsWith('component:'));
  return named.length === 1 ? cards.get(named[0].slice('component:'.length)) : undefined;
}
const enumValues = (prop) => listed(get(prop, 'enum')).map(scalar);
// Without a list of plain values, none of them empty, no value is judged against it.
const inEnum = (prop, value) => {
  const list = get(prop, 'enum');
  return list?.kind !== 'list' || blank(list) || list.items.some((item) => item.kind !== 'value' || blank(item))
    || enumValues(prop).includes(scalar(value));
};

export function checkCard(card, context, report, { draft = false, alsoStyles = false } = {}) {
  const fixed = get(card, 'fixed');
  const slots = names(get(card, 'slots'));
  const props = names(get(card, 'props'));
  const read = {
    card, context, report, draft, alsoStyles, slots, props, fixed,
    anatomy: names(get(fixed, 'anatomy')),
    // The states of this card. Without its props, only the four that each card has are sure.
    states: [...BASE_STATES, ...[...(props ?? EMPTY).keys()].filter((name) => ON_OFF.includes(name)),
      ...(props?.has('confirm') ? [ONE.confirming] : [])],
  };
  // A state that the card can have: the name is not judged when the props cannot be read.
  read.isState = (name) => read.states.includes(name) || (!props && [...ON_OFF, ONE.confirming].includes(name));
  checkKinds(card, context.css ?? new Set(), report);
  emptyValues(card, report);
  if (!draft) undecided(card, context, report);
  for (const rules of [topLines, slotRules, propRules, partRules, stateRules, ruleRules, behaviorRules,
    accessibilityRules, hostRules, exampleRules]) rules(read);
}

// ---------------------------------------------------------------- the top lines

function topLines({ card, fixed, context, report, alsoStyles }) {
  for (const name of TOP) {
    if (!entries(card).has(name)) report('card-line-missing', [name], `The card has no "${name}" line.`, `Add the "${name}" line.`);
  }
  for (const name of entries(card).keys()) {
    // A card with `styles` has its own finding.
    if (!TOP.includes(name) && !(alsoStyles && name === 'styles')) report('card-line-unknown', [name], `"${name}" is not a line of a card.`, `${nearest(name, TOP)}A card has: ${TOP.join(', ')}.`);
  }
  for (const name of entries(fixed).keys()) {
    if (!FIXED.includes(name)) report('fixed-line-unknown', ['fixed', name], `"${name}" is not a line of "fixed".`, `${nearest(name, FIXED)}"fixed" takes: ${FIXED.join(', ')}.`);
  }
  const oneOf = (name, allowed, rule, fix) => {
    const node = get(card, name);
    if (filled(node) && !allowed.includes(node.value)) report(rule, [name], `"${show(node)}" is not a ${name}.`, `${nearest(show(node), allowed)}${fix}`);
  };
  oneOf('platform', PLATFORMS, 'platform', `Write one of: ${PLATFORMS.join(', ')}. If you do not know which, ask Daniel.`);
  oneOf('lifecycle', ['draft', 'promoted'], 'lifecycle', 'Write draft or promoted.');
  const family = scalar(get(card, 'isVariantOf'));
  if (family === undefined || family === 'none') return;
  if (family === scalar(get(card, 'id'))) report('family-is-itself', ['isVariantOf'], 'The card names itself as its family.', 'Write none, or name another card, shared piece or catalog entry.');
  else if (context.recipeIds && !context.recipeIds.has(family)) report('family-unknown', ['isVariantOf'], `There is no card, shared piece or catalog entry named "${family}".`, `${nearest(family, context.recipeIds)}Check the spelling, or write none.`);
}

// ---------------------------------------------------------------- slots and props

function slotRules({ slots, props, anatomy, context, report }) {
  for (const [name, slot] of slots ?? EMPTY) {
    const at = ['slots', name];
    if (slot.kind !== 'map') continue;
    const part = String(scalar(get(slot, 'part')));
    if (anatomy && !anatomy.has(part)) report('slot-part-unknown', [...at, 'part'], `Slot "${name}" names a part that the card does not have.`, `${nearest(part, anatomy.keys())}Name a part of this card.`);
    for (const key of entries(slot).keys()) {
      if (!SLOT_LINES.includes(key)) report('slot-line-unknown', [...at, key], `"${key}" is not a line of a slot.`, `${nearest(key, SLOT_LINES)}A slot takes only part, accepts, min and max.`);
    }
    for (const key of ['min', 'max']) {
      const node = get(slot, key);
      if (scalar(node) !== undefined && whole(node) === null) report('slot-count-not-whole', [...at, key], `The "${key}" of slot "${name}" is not a whole number of 0 or more.`, 'Write a whole number, 0 or more.');
    }
    const [min, max] = [whole(get(slot, 'min')), whole(get(slot, 'max'))];
    if (min !== null && max !== null && max < min) report('slot-max-below-min', [...at, 'max'], `The "max" of slot "${name}" is below its "min".`, 'Write a "max" that is not below "min".');
    if (!get(slot, 'accepts')) report('slot-accepts', [...at, 'accepts'], `Slot "${name}" does not say what it accepts.`, 'Add the "accepts" line.');
    listed(get(slot, 'accepts')).forEach((item, index) => {
      const word = String(scalar(item));
      if (item.kind === 'empty' || ACCEPT_WORDS.includes(word) || (slots.has(word) && word !== name)) return;
      const steps = [...at, 'accepts', index];
      if (word.startsWith('component:')) {
        const id = word.slice('component:'.length);
        if (!context.cards.has(id)) report('component-unknown', steps, `Slot "${name}" accepts the card "${id}": ${context.whyNot(id)}`, 'Name a card that can be read.');
      } else report('slot-accepts', steps, `Slot "${name}" accepts "${show(item)}", which it cannot take.`, `${nearest(word, [...ACCEPT_WORDS, ...slots.keys()])}Write text, free-content, component: with a card, or another slot of this card.`);
    });
    if (takesFreeContent(slot)) {
      if (takes(slot).length > 1) report('free-content-alone', [...at, 'accepts'], `Slot "${name}" accepts free-content and something else.`, 'Let free-content be the only thing that this slot accepts.');
      if (filled(get(anatomy?.get(part), 'component'))) report('free-content-own-part', [...at, 'part'], `Slot "${name}" puts free content in a part that is another card.`, 'Name a part of this card that is not another card.');
    }
  }
  if (!context.words || !context.aria) return;
  for (const [group, those] of [['slots', slots], ['props', props]]) {
    for (const name of (those ?? EMPTY).keys()) {
      if (!context.words.has(name) && !context.aria.has(name)) report('name-unknown', [group, name], `"${name}" is not a word in our list.`, `${nearest(name, context.words)}Use a word of recipes/words.yaml.`);
    }
  }
}

function propRules({ props, report, draft }) {
  for (const [name, prop] of props ?? EMPTY) {
    for (const key of entries(prop).keys()) {
      if (!PROP_LINES.includes(key)) report('prop-line-unknown', ['props', name, key], `"${key}" is not a line of a prop.`, `${nearest(key, PROP_LINES)}A prop takes only enum, type, default and required.`);
    }
    const type = get(prop, 'type');
    if (scalar(type) !== undefined && !PROP_TYPES.includes(type.value)) report('prop-type', ['props', name, 'type'], `"${show(type)}" is not a type of a prop.`, `${nearest(show(type), PROP_TYPES)}Write boolean or string.`);
    const needed = get(prop, 'required');
    if (scalar(needed) !== undefined && typeof needed.value !== 'boolean') report('prop-required-not-boolean', ['props', name, 'required'], `The "required" of "${name}" is not true or false.`, 'Write true or false.');
    const values = get(prop, 'enum');
    // A word names a group of the catalog. Any other single value is no list of values.
    if (scalar(values) !== undefined && typeof values.value !== 'string') report('wrong-kind', ['props', name, 'enum'], `The "enum" of "${name}" is not a list or a name.`, 'Write a list of values.');
    const value = get(prop, 'default');
    // A draft of the engine can leave its default open.
    if (scalar(value) === undefined || (draft && value.value === 'undecided')) continue;
    if (!inEnum(prop, value)) report('default-not-in-enum', ['props', name, 'default'], `The default of "${name}" is not one of its values.`, `${nearest(show(value), enumValues(prop))}Write one of the values of "enum".`);
    if (scalar(type) === 'boolean' && typeof value.value !== 'boolean') report('default-not-boolean', ['props', name, 'default'], `The default of "${name}" is not true or false.`, 'Write true or false.');
  }
}

// ---------------------------------------------------------------- parts

// A value of a prop in a `when` line is one that the prop can take.
function whenValue({ props, report }, name, value, steps) {
  const prop = props.get(name);
  const wrongBoolean = scalar(get(prop, 'type')) === 'boolean' && typeof scalar(value) !== 'boolean';
  if (value.kind !== 'empty' && (wrongBoolean || !inEnum(prop, value))) {
    report('when-value', steps, `"${show(value)}" is not a value of "${name}".`, `Write a value that "${name}" can take.`);
  }
}

// The lines that a part, or a rule for a part, gives. `inside` is the card that the part holds, and `held` the name that the part links it by.
function partLines(read, part, inside, held) {
  const { context, report, props } = read;
  const open = inside && [...PLACE, ...(RIGHTS.get(held) ?? [])];
  for (const [key, value] of entries(part)) {
    const at = [...part.steps, key];
    if (inside && NEVER_INSIDE.has(key)) report('set-on-card-inside', at, `"${key}" cannot be set on a card inside this card.`, 'Take the line out.');
    if (key === 'textContent') {
      for (const [, counted] of String(scalar(value) ?? '').matchAll(/\{([^}]*)\}/g)) {
        if (!COUNTED.includes(counted)) report('card-cannot-count', at, `The card cannot count {${counted}}.`, 'A card counts only {aria-posinset} and {aria-setsize}.');
      }
    }
    if (PART_LINES.includes(key)) continue;
    if (key === ONE.when) {
      for (const [name, item] of props ? entries(value) : EMPTY) {
        if (!props.has(name)) report('part-when-not-prop', [...at, name], `"when" names "${name}", which is not a prop of the card.`, `${nearest(name, props.keys())}On a part, "when" names props only.`);
        else whenValue(read, name, item, [...at, name]);
      }
      continue;
    }
    if (!context.css) continue;
    if (!context.css.has(key)) report('not-a-css-name', at, `"${key}" is not a CSS name.`, `${nearest(key, context.css)}Use a CSS name, or take the line out.`);
    else if (inside && !open.includes(key)) report('set-on-card-inside', at, `"${key}" is fixed on ${held}.`, `On this card you can set only: ${open.join(', ')}.`);
  }
  const look = get(part, 'layerStyle');
  itemsOf(look).forEach((item, index) => context.look(report, item, [...part.steps, 'layerStyle', ...(look.kind === 'list' ? [index] : [])]));
}

// What the screen puts in a slot that takes free content is not on a card. A plain word stands for it.
function standIn(report, name, value, steps) {
  if (!itemsOf(value).every((item) => ['string', 'number'].includes(typeof scalar(item)))) {
    report('free-content-word', steps, `"${name}" takes whatever the screen gives, but it gets more than plain words.`, 'Write one plain word for each thing.');
  }
}

const glyph = ({ context, report }, value, steps) => {
  if (!context.glyphs.has(scalar(value))) report('glyph-unknown', steps, `"${show(value)}" is not in the icon list.`, `${nearest(show(value), context.glyphs)}Use a name from the icon list.`);
};
// A slot whose word stands for an icon: it is there, can be read, takes no words and no free content.
// A word that the slot cannot take has its own finding in its card, and says nothing about icons.
const takesGlyph = (slot) => takes(slot).length > 0 && !takesFreeContent(slot)
  && takes(slot).every((word) => String(word).startsWith('component:'));

// What a part, or a rule for a part, gives to the card that the part holds.
function fill(read, object, target) {
  const { report } = read;
  const { steps } = object;
  const theirProps = known(target, 'props');
  const theirSlots = known(target, 'slots');
  for (const [key, value] of theirProps ? entries(get(object, 'props')) : EMPTY) {
    const at = [...steps, 'props', key];
    const prop = theirProps.get(key);
    if (!prop) { report('prop-unknown', at, `"${key}" is not a prop of the card inside.`, `${nearest(key, theirProps.keys())}Give only props that the card has.`); continue; }
    if (!inEnum(prop, value) && !HOST_VALUE.test(show(value))) report('prop-value-not-in-enum', at, `"${show(value)}" is not a value of "${key}".`, `${nearest(show(value), enumValues(prop))}Write one of the values of "enum".`);
    if (scalar(get(prop, 'type')) === 'boolean' && typeof scalar(value) !== 'boolean') report('prop-value-not-boolean', at, `"${key}" is not true or false.`, 'Write true or false.');
    if (key === 'glyph') glyph(read, value, at);
  }
  for (const [key, value] of theirSlots ? entries(get(object, 'slots')) : EMPTY) {
    const at = [...steps, 'slots', key];
    const slot = theirSlots.get(key);
    if (!slot) report('slot-unknown', at, `"${key}" is not a slot of the card inside.`, `${nearest(key, theirSlots.keys())}Give only slots that the card has.`);
    else if (takesFreeContent(slot)) standIn(report, key, value, at);
    else if (takesGlyph(slot) && scalar(value) !== 'none') for (const item of itemsOf(value)) glyph(read, item, at);
  }
  if (!theirSlots || unreadable(get(object, 'slots'))) return;
  const instead = theirSlots.has('placeholder') ? 'placeholder' : 'icon';
  if (scalar(get(get(object, 'props'), 'isLabelHidden')) === true && !filled(get(get(object, 'slots'), instead))) {
    report('hidden-label-needs-other', [...steps, 'props', 'isLabelHidden'], `The words are hidden and there is no ${instead}.`, `Give the card inside a ${instead}.`);
  }
}

// A part that holds another card gives each slot with a `min` and each required prop, unless a slot fills the part.
function fillsAll({ report }, object, target) {
  if (!unreadable(get(object, 'slots'))) {
    for (const [name, slot] of entries(get(target, 'slots'))) {
      if (whole(get(slot, 'min')) > 0 && !entries(get(object, 'slots')).has(name)) report('slot-needs-content', [...object.steps, 'slots', name], `The card inside needs something in "${name}".`, `Give "${name}" under "slots".`);
    }
  }
  if (unreadable(get(object, 'props'))) return;
  for (const [name, prop] of entries(get(target, 'props'))) {
    if (required(prop) && !entries(get(object, 'props')).has(name)) report('prop-required', [...object.steps, 'props', name], `The card inside needs "${name}".`, `Give "${name}" under "props".`);
  }
}

function partRules(read) {
  const { anatomy, slots, context, report, fixed } = read;
  const slotParts = slots && new Set([...slots.values()].map((slot) => scalar(get(slot, 'part'))));
  const holders = new Map();
  // Set when a part, a `contains` or a name in it cannot be read: then no part is known to be in no other part.
  let unsure = false;
  for (const [name, object] of anatomy ?? EMPTY) {
    const { steps } = object;
    if (object.kind !== 'map') {
      unsure = true;
      if (object.kind === 'empty') report('part-empty', steps, `Part "${name}" is empty.`, 'Write {} when the defaults are enough, or take the part out.');
      continue;
    }
    if (context.words && slots && !context.words.has(name) && !slots.has(name)) report('part-name-unknown', steps, `Part "${name}" is not a word in our list.`, `${nearest(name, context.words)}Use a word of recipes/words.yaml, or the name of a slot.`);
    const contains = get(object, 'contains');
    if (contains && contains.kind !== 'list') unsure = true;
    listed(contains).forEach((item, index) => {
      const child = String(scalar(item));
      if (!anatomy.has(child)) {
        unsure = true;
        report('contains-unknown-part', [...steps, 'contains', index], `Part "${name}" contains "${show(item)}", which is not a part.`, `${nearest(child, anatomy.keys())}Name parts of this card.`);
      }
      holders.set(child, [...(holders.get(child) ?? []), [...steps, 'contains', index]]);
    });
    const component = get(object, 'component');
    if (!filled(component)) { partLines(read, object); continue; }
    const target = context.cards.get(scalar(component));
    if (!target) {
      report('component-unknown', [...steps, 'component'], `Part "${name}" holds the card "${show(component)}": ${context.whyNot(scalar(component))}`, 'Name a card that can be read.');
      continue;
    }
    partLines(read, object, target, scalar(component));
    fill(read, object, target);
    if (slotParts && !slotParts.has(name)) fillsAll(read, object, target);
  }
  // A `fixed` or an `anatomy` of another kind has its own finding.
  if (fixed?.kind === 'map' && (get(fixed, 'anatomy')?.kind ?? 'map') === 'map') partTree(anatomy ?? EMPTY, holders, report, unsure);
}

// The parts are one tree from `root`.
function partTree(anatomy, holders, report, unsure) {
  if (!anatomy.has('root')) report('parts-tree', ['fixed', 'anatomy'], 'The card has no part named "root".', 'Name the outer part "root".');
  for (const steps of holders.get('root') ?? []) report('parts-tree', steps, '"root" is inside another part.', 'Take "root" out of "contains".');
  // The one part that holds `name`, when there is exactly one.
  const holder = (name) => (name !== 'root' && holders.get(name)?.length === 1 ? holders.get(name)[0][2] : undefined);
  for (const name of anatomy.keys()) {
    if (name === 'root') continue;
    const at = ['fixed', 'anatomy', name];
    const count = holders.get(name)?.length ?? 0;
    if (count !== 1) {
      if (count || (!unsure && anatomy.has('root'))) report('parts-tree', at, `Part "${name}" is in ${count} parts.`, 'Put each part in the "contains" of exactly one part.');
      continue;
    }
    // Parts that hold each other in a ring are not in the tree.
    const seen = new Set();
    let above = name;
    while (above !== undefined && !seen.has(above)) { seen.add(above); above = holder(above); }
    if (above === name) report('parts-tree', at, `Part "${name}" is inside itself.`, 'Put the parts in one tree that starts at "root".');
  }
}

// ---------------------------------------------------------------- states and rules

function stateRules(read) {
  const { fixed, props, states: needed, isState, context, report } = read;
  const states = names(get(fixed, 'states')) ?? EMPTY;
  // Without the props, or the values of `variant`, a row name cannot be judged.
  const variant = props?.get('variant');
  const list = get(variant, 'enum');
  const rows = states.has('default') ? [['', get(fixed, 'states')]] : [...states];
  // Rows of looks take the values of `variant` from a list. A name in its place is one fault, not one for each row.
  if (typeof list?.value === 'string' && !blank(list) && rows.some(([name]) => name && !props.has(name))) report('wrong-kind', ['props', 'variant', 'enum'], 'The "enum" of "variant" is not a list, and "states" has rows for its values.', 'Write the list of variants.');
  const variants = !props || (list && (list.kind !== 'list' || blank(list))) ? null : enumValues(variant);
  for (const [name, row] of rows) {
    if (row.kind !== 'map') continue;
    const { steps } = row;
    const where = name ? ` of "${name}"` : '';
    if (name && variants && !variants.includes(name) && !props.has(name)) report('states-row-unknown', steps, `"${name}" is not a variant or a prop.`, `${nearest(name, [...variants, ...props.keys()])}Name each row of looks after a variant or a prop.`);
    for (const state of needed) {
      if (!row.entries.has(state)) report('state-missing', [...steps, state], `The looks${where} have no "${state}".`, `Add a look for "${state}".`);
    }
    for (const [state, look] of row.entries) {
      if (state === ONE.order) continue;
      if (!isState(state)) report('state-unknown', [...steps, state], `"${state}" is not a state of this card.`, `${nearest(state, needed)}Use only: ${needed.join(', ')}.`);
      if (look.kind !== 'map') continue;
      if (!look.entries.has('layerStyle')) report('look-unknown', [...steps, state, 'layerStyle'], `The look of "${state}"${where} names no look.`, 'Name a look in "layerStyle".');
      lookLines(look, context, report);
    }
    const order = row.entries.get(ONE.order);
    if (props && order?.kind === 'list' && order.items.every((item) => item.kind === 'value' && !blank(item)) && order.items.map(scalar).sort().join() !== [...needed].sort().join()) {
      report('precedence', [...steps, 'precedence'], `"precedence"${where} does not name each state one time.`, `Name each of these one time: ${needed.join(', ')}.`);
    }
  }
}

function ruleRules(read) {
  const { fixed, anatomy, props, states, isState, context, report } = read;
  const ids = new Set();
  listed(get(fixed, 'rules')).forEach((rule, index) => {
    const at = ['fixed', 'rules', index];
    const id = show(get(rule, 'id'));
    if (scalar(get(rule, 'id')) !== undefined) {
      if (ids.has(id)) report('rule-id-twice', [...at, 'id'], `Two rules have the id "${id}".`, 'Give each rule its own id.');
      ids.add(id);
    }
    for (const [key, value] of entries(rule)) {
      if (key === 'id') continue;
      if (key === ONE.when) {
        for (const [name, item] of entries(value)) {
          if (props?.has(name)) whenValue(read, name, item, [...at, key, name]);
          else if (props && !WHEN_WORDS.includes(name)) report('rule-when-unknown', [...at, key, name], `Rule "${id}" looks at "${name}", which is not a prop, state or container.`, `${nearest(name, [...props.keys(), ...WHEN_WORDS])}Use a prop, ${WHEN_WORDS.join(', ')}.`);
        }
        for (const name of ['first', 'last']) {
          const part = get(value, name);
          if (anatomy && scalar(part) !== undefined && !anatomy.has(String(part.value))) report('rule-part-unknown', [...at, key, name], `Rule "${id}" names a part that the card does not have.`, `${nearest(part.value, anatomy.keys())}Name a part of this card.`);
        }
        const state = get(value, 'state');
        if (scalar(state) !== undefined && !isState(state.value)) report('rule-state-unknown', [...at, key, 'state'], `"${show(state)}" is not a state of this card.`, `${nearest(state.value, states)}Use one of: ${states.join(', ')}.`);
        continue;
      }
      if (!anatomy) continue;
      if (!anatomy.has(key)) { report('rule-part-unknown', [...at, key], `Rule "${id}" changes "${key}", which is not a part.`, `${nearest(key, anatomy.keys())}A rule takes only id, when and the parts that it changes.`); continue; }
      const component = get(anatomy.get(key), 'component');
      const target = filled(component) ? context.cards.get(scalar(component)) : undefined;
      partLines(read, value, target, target && scalar(component));
      if (target) fill(read, value, target);
    }
  });
}

// ---------------------------------------------------------------- behavior, accessibility and the app

function behaviorRules({ fixed, anatomy, props, context, report }) {
  if (!anatomy || !props || !context.words) return;
  for (const key of entries(get(fixed, 'behavior')).keys()) {
    if (!anatomy.has(key) && !props.has(key) && !context.words.has(key)) report('behavior-name', ['fixed', 'behavior', key], `"${key}" is not a part, a prop or a word in our list.`, `${nearest(key, [...anatomy.keys(), ...props.keys()])}Put each sentence under a part, a prop or a word of recipes/words.yaml.`);
  }
}

function accessibilityRules({ fixed, anatomy, context, report }) {
  const walk = (object) => {
    for (const [key, value] of entries(object)) {
      const { steps } = value;
      if (value.kind === 'map') {
        if (anatomy?.has(key)) walk(value);
        else if (anatomy) report('accessibility-part', steps, `There is no part called "${key}".`, `${nearest(key, anatomy.keys())}Name a part of this card.`);
      } else if (!context.aria) continue;
      else if (key === ONE.role) {
        if (value.kind !== 'empty' && !context.aria.has(`role ${value.value}`)) report('aria-role', steps, `"${show(value)}" is not a W3C role.`, `${nearest(`role ${value.value}`, context.aria)}Use a role of W3C ARIA.`);
      } else if (!context.aria.has(key)) report('aria-name', steps, `"${key}" is not a W3C ARIA name.`, `${nearest(key, context.aria)}Use a name of W3C ARIA.`);
    }
  };
  walk(get(fixed, 'accessibility'));
}

// Each {host.name} of the card is listed under needs-from-host.
function hostRules({ fixed, report }) {
  if (unreadable(get(fixed, 'needs-from-host'))) return;
  if (fixed?.kind === 'map') hostNames(fixed, entries(get(fixed, 'needs-from-host')), report);
}

export function hostNames(node, given, report) {
  const seen = new Set();
  const walk = (at) => {
    if (at.kind === 'list') at.items.forEach(walk);
    else if (at.kind === 'map') at.entries.forEach(walk);
    else {
      for (const [, name] of String(at.value).matchAll(/\{host\.([\w-]+)\}/g)) {
        if (!given.has(name) && !seen.has(name)) report('host-not-listed', at.steps, `{host.${name}} is not listed under needs-from-host.`, `Add "${name}" under needs-from-host, with what our app gives today.`);
        seen.add(name);
      }
    }
  };
  walk(node);
}

// ---------------------------------------------------------------- examples

function exampleRules(read) {
  const { card, slots, props, report } = read;
  const examples = get(card, 'examples');
  if (filled(examples) && examples.kind !== 'map') report('examples-not-a-map', ['examples'], '"examples" is not a map.', 'Write each example under a name, such as default: {}');
  const inner = innerSlots(slots ?? EMPTY);
  const outer = [...(slots ?? EMPTY).keys()].filter((name) => !inner.has(name));
  for (const [name, object] of entries(examples)) {
    oneExample(read, `Example "${name}"`, object, outer, ['examples', name], props);
    for (const [key, prop] of props ?? EMPTY) {
      const at = ['examples', name, key];
      const value = get(object, key);
      if (!value) {
        if (object.kind === 'map' && required(prop)) report('example-prop-required', at, `Example "${name}" does not give "${key}".`, `Give "${key}" in the example.`);
        continue;
      }
      exampleValue(read, key, prop, value, at);
    }
  }
}

// A value that an example gives to a prop.
function exampleValue(read, key, prop, value, at) {
  const { report } = read;
  if (!inEnum(prop, value)) report('example-value-not-in-enum', at, `"${show(value)}" is not a value of "${key}".`, `${nearest(show(value), enumValues(prop))}Write one of the values of "enum".`);
  if (scalar(get(prop, 'type')) === 'boolean' && typeof scalar(value) !== 'boolean') report('example-value-not-boolean', at, `"${key}" is not true or false.`, 'Write true or false.');
  if (key === 'glyph') glyph(read, value, at);
}

// A thing that fills a card inside gives only slots and props that the card has, and only values that they take.
function filling(read, where, item, target, needs, at) {
  const { report } = read;
  if (item.kind !== 'map') {
    if (needs.length === 1 && needs[0] === 'glyph') glyph(read, item, at);
    return;
  }
  const theirProps = known(target, 'props');
  const theirSlots = known(target, 'slots');
  for (const [name, value] of item.entries) {
    const here = [...at, name];
    const prop = theirProps.get(name);
    const slot = theirSlots.get(name);
    if (prop) exampleValue(read, name, prop, value, here);
    else if (!slot) report('example-name-unknown', here, `${where}: "${name}" is not a slot or a prop of the card inside.`, `${nearest(name, [...theirSlots.keys(), ...theirProps.keys()])}Give only slots and props that the card has.`);
    else if (takesGlyph(slot) && scalar(value) !== 'none') for (const item of itemsOf(value)) glyph(read, item, here);
  }
}

// `slotNames` are the slots that this level of the example can give, and `extra` the props that it can give.
function oneExample(read, where, object, slotNames, steps, extra = EMPTY) {
  const { slots, context, report } = read;
  if (object.kind !== 'map') {
    if (object.kind !== 'empty') report('example-not-named', steps, `${where} does not name what it gives.`, 'Write the name of each thing.');
    return;
  }
  if (!slots) return;
  for (const key of extra ? object.entries.keys() : []) {
    if (!slotNames.includes(key) && !extra.has(key)) report('example-name-unknown', [...steps, key], `${where}: "${key}" is not a slot or a prop.`, `${nearest(key, [...slotNames, ...extra.keys()])}Give only slots and props that the card has.`);
  }
  for (const key of slotNames) {
    const slot = slots.get(key);
    if (slot.kind !== 'map') continue;
    const at = [...steps, key];
    const value = object.entries.get(key);
    const min = whole(get(slot, 'min'));
    if (!value) {
      if (min > 0) report('example-slot-missing', at, `${where} gives nothing in "${key}".`, `Give "${key}" in the example.`);
      continue;
    }
    if (value.kind === 'empty') continue;
    const many = itemsOf(value);
    // The count is not judged when `min` is not a number, and a `max` below `min` has its own finding.
    const max = whole(get(slot, 'max'));
    const sure = (get(slot, 'min') === undefined || min !== null) && !(max !== null && max < min);
    if (sure && (many.length < (min ?? 0) || many.length > (max ?? Infinity))) {
      report('example-slot-count', at, `${where} puts the wrong number of things in "${key}".`, 'Give from "min" to "max" things.');
    }
    if (takesFreeContent(slot)) standIn(report, key, value, at);
    const nested = takes(slot).filter((name) => slots.has(name));
    const target = onlyCard(slot, context.cards);
    const needs = target ? must(target) : null;
    many.forEach((item, index) => {
      const here = value.kind === 'list' ? [...at, index] : at;
      if (needs) {
        if (item.kind !== 'map' && needs.length !== 1) report('example-item-needs', here, `${where}: one word in "${key}" cannot fill a card that needs ${needs.join(', ') || 'no one thing'}.`, 'Write the name of each thing that the card needs.');
        if (item.kind === 'map') {
          for (const need of needs) if (!item.entries.has(need)) report('example-item-needs', here, `${where}: a thing in "${key}" has no "${need}".`, `Give "${need}".`);
        }
        filling(read, where, item, target, needs, here);
      }
      if (nested.length) oneExample(read, `${where}, ${key} ${index + 1}`, item, nested, here);
    });
  }
}
