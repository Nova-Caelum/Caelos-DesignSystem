// The rules of one card. Each rule name points to one sentence of recipes/README.md.
import { PLATFORMS } from '../lib/catalog-platform.mjs';
import { EMPTY, entries, filled, get, itemsOf, scalar, show } from './document.mjs';
import { checkKinds } from './kinds.mjs';

const TOP = ['id', 'isVariantOf', 'description', 'tier', 'platform', 'lifecycle', 'slots', 'props', 'examples', 'fixed'];
const FIXED = ['anatomy', 'states', 'rules', 'behavior', 'accessibility', 'needs-from-host'];
const PART_LINES = ['component', 'layerStyle', 'contains', 'slots', 'props', 'textContent'];
// What the card that holds another card can set on it (README, "Which line wins", step 5). Rights go by the name of the card.
const PLACE = ['justify-self', 'align-self', 'margin-left', 'margin-top', 'grid-column'];
const RIGHTS = new Map([
  ['primitives.shared.icon', ['width', 'height', 'color', 'opacity']],
  ['controls.shared.button-menu-row', ['min-height', 'font-size', 'line-height']],
]);
const NEVER_INSIDE = new Set(['contains', 'layerStyle', 'textContent']);
const ON_OFF = ['success', 'disabled', 'selected'];
const HOST_VALUE = /^\{host\.[\w-]+\}$/;
const WHEN_WORDS = ['state', 'container', 'first', 'last'];

const takesFreeContent = (slot) => get(slot, 'accepts')?.kind === 'list' && get(slot, 'accepts').items.some((item) => item.value === 'free-content');
const accepted = (slot) => itemsOf(get(slot, 'accepts')).map((item) => scalar(item));
// The slots that live inside another slot.
const innerSlots = (slots) => new Set([...slots.values()].flatMap(accepted).filter((name) => slots.has(name)));
const required = (prop) => filled(get(prop, 'required'));
// What a card cannot do without. A slot inside another slot is filled there.
function must(card) {
  const slots = entries(get(card, 'slots'));
  const inner = innerSlots(slots);
  return [
    ...[...slots].filter(([name, slot]) => filled(get(slot, 'min')) && !inner.has(name)).map(([name]) => name),
    ...[...entries(get(card, 'props'))].filter(([, prop]) => required(prop)).map(([name]) => name),
  ];
}
// The card that a slot takes, when it takes only one. An item does not say which of two cards it fills.
function onlyCard(slot, cards) {
  const named = accepted(slot).filter((name) => String(name).startsWith('component:'));
  return named.length === 1 ? cards.get(named[0].slice('component:'.length)) : undefined;
}
const inEnum = (prop, value) => {
  const allowed = get(prop, 'enum');
  return allowed?.kind !== 'list' || allowed.items.some((item) => item.value === scalar(value));
};

export function checkCard(card, context, report, { draft = false } = {}) {
  const fixed = get(card, 'fixed');
  const slots = entries(get(card, 'slots'));
  const props = entries(get(card, 'props'));
  const read = {
    card, context, report, draft, slots, props, fixed,
    anatomy: entries(get(fixed, 'anatomy')),
    // The states of this card.
    states: ['default', 'hover', 'focus', 'pressed', ...[...props.keys()].filter((name) => ON_OFF.includes(name)),
      ...(props.has('confirm') ? ['confirming'] : [])],
  };
  checkKinds(card, context.css, report);
  for (const rules of [topLines, emptyValues, undecided, slotRules, propRules, partRules, stateRules, ruleRules,
    behaviorRules, accessibilityRules, hostRules, exampleRules]) rules(read);
}

// ---------------------------------------------------------------- the top lines

function topLines({ card, fixed, context, report }) {
  for (const name of TOP) {
    if (!entries(card).has(name)) report('card-line-missing', [name], `The card has no "${name}" line.`, `Add the "${name}" line.`);
  }
  for (const name of entries(card).keys()) {
    if (!TOP.includes(name)) report('card-line-unknown', [name], `"${name}" is not a line of a card.`, `Take the line out. A card has: ${TOP.join(', ')}.`);
  }
  for (const name of entries(fixed).keys()) {
    if (!FIXED.includes(name)) report('fixed-line-unknown', ['fixed', name], `"${name}" is not a line of "fixed".`, `Take the line out. "fixed" takes: ${FIXED.join(', ')}.`);
  }
  const oneOf = (name, allowed, rule, fix) => {
    const node = get(card, name);
    if (filled(node) && !allowed.includes(node.value)) report(rule, [name], `"${show(node)}" is not a ${name}.`, fix);
  };
  oneOf('platform', PLATFORMS, 'platform', 'Write desktop, mobile or shared. If you do not know which, ask Daniel.');
  oneOf('lifecycle', ['draft', 'promoted'], 'lifecycle', 'Write draft or promoted.');
  const family = scalar(get(card, 'isVariantOf'));
  if (family === undefined || family === 'none') return;
  if (family === scalar(get(card, 'id'))) report('family-is-itself', ['isVariantOf'], 'The card names itself as its family.', 'Write none, or name another card, shared piece or catalog entry.');
  else if (!context.recipeIds.has(family)) report('family-unknown', ['isVariantOf'], `There is no card, shared piece or catalog entry named "${family}".`, 'Check the spelling, or write none.');
}

// No value, "", only spaces and [] are all empty. An empty part has its own rule.
function emptyValues({ card, report }) {
  const walk = (node) => {
    const { steps } = node;
    const isPart = steps.length === 3 && steps[0] === 'fixed' && steps[1] === 'anatomy';
    const blank = node.kind === 'empty' || (node.kind === 'value' && typeof node.value === 'string' && !node.value.trim())
      || (node.kind === 'list' && !node.items.length);
    if (blank) {
      if (!(isPart && node.kind === 'empty')) report('empty-value', steps, `${steps.join(' > ') || 'The card'} is empty.`, 'Write a value, or none.');
    } else if (node.kind === 'list') node.items.forEach(walk);
    else if (node.kind === 'map') node.entries.forEach(walk);
  };
  walk(card);
}

// `undecided` is for motion only. A CSS field is judged by the value checker.
// How many steps lead to a CSS field, under each line of `fixed` that has them.
const CSS_DEPTHS = new Map([['anatomy', [4]], ['rules', [5]], ['states', [4, 5]]]);
function isCssField(steps, css) {
  return steps[0] === 'fixed' && Boolean(CSS_DEPTHS.get(steps[1])?.includes(steps.length)) && css.has(steps.at(-1));
}

function undecided({ card, context, report, draft }) {
  if (draft) return;
  const walk = (node) => {
    if (isCssField(node.steps, context.css)) return;
    if (node.kind === 'list') node.items.forEach(walk);
    else if (node.kind === 'map') node.entries.forEach(walk);
    else if (node.value === 'undecided' && node.steps.join() !== 'platform') {
      report('undecided-outside-motion', node.steps, `${node.steps.join(' > ')} is left open.`, 'Only motion can be left open. Ask Daniel for the value.');
    }
  };
  walk(card);
}

// ---------------------------------------------------------------- slots and props

function slotRules({ slots, props, anatomy, context, report }) {
  for (const [name, slot] of slots) {
    const at = ['slots', name];
    const part = scalar(get(slot, 'part'));
    if (!anatomy.has(String(part))) report('slot-part-unknown', [...at, 'part'], `Slot "${name}" names a part that the card does not have.`, 'Name a part of this card.');
    for (const key of entries(slot).keys()) {
      if (!['part', 'accepts', 'min', 'max'].includes(key)) report('slot-line-unknown', [...at, key], `"${key}" is not a line of a slot.`, 'A slot takes only part, accepts, min and max.');
    }
    const takes = get(slot, 'accepts');
    (takes?.kind === 'list' ? takes.items : []).forEach((item, index) => {
      const word = String(scalar(item));
      if (word === 'text' || word === 'free-content' || (slots.has(word) && word !== name)
        || (word.startsWith('component:') && context.cards.has(word.slice('component:'.length)))) return;
      report('slot-accepts', [...at, 'accepts', index], `Slot "${name}" accepts "${show(item)}", which it cannot take.`, 'Write text, free-content, component: with a card, or another slot of this card.');
    });
    if (takesFreeContent(slot)) {
      if (takes.items.length > 1) report('free-content-alone', [...at, 'accepts'], `Slot "${name}" accepts free-content and something else.`, 'Let free-content be the only thing that this slot accepts.');
      if (filled(get(anatomy.get(String(part)), 'component'))) report('free-content-own-part', [...at, 'part'], `Slot "${name}" puts free content in a part that is another card.`, 'Name a part of this card that is not another card.');
    }
  }
  for (const [group, names] of [['slots', slots], ['props', props]]) {
    for (const name of names.keys()) {
      if (!context.words.has(name) && !context.aria.has(name)) report('name-unknown', [group, name], `"${name}" is not a word in our list.`, 'Use a word of recipes/words.yaml.');
    }
  }
}

function propRules({ props, report, draft }) {
  for (const [name, prop] of props) {
    for (const key of entries(prop).keys()) {
      if (!['enum', 'type', 'default', 'required'].includes(key)) report('prop-line-unknown', ['props', name, key], `"${key}" is not a line of a prop.`, 'A prop takes only enum, type, default and required.');
    }
    const value = get(prop, 'default');
    // A draft of the engine can leave its default open.
    if (scalar(value) === undefined || (draft && value.value === 'undecided')) continue;
    if (!inEnum(prop, value)) report('default-not-in-enum', ['props', name, 'default'], `The default of "${name}" is not one of its values.`, 'Write one of the values of "enum".');
    if (scalar(get(prop, 'type')) === 'boolean' && typeof value.value !== 'boolean') report('default-not-boolean', ['props', name, 'default'], `The default of "${name}" is not true or false.`, 'Write true or false.');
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

// The lines that a part, or a rule for a part, gives. `inside` is the card that the part holds.
function partLines(read, part, inside) {
  const { context, report, props } = read;
  const open = inside && [...PLACE, ...(RIGHTS.get(scalar(get(inside, 'id'))) ?? [])];
  for (const [key, value] of entries(part)) {
    const at = [...part.steps, key];
    if (inside && NEVER_INSIDE.has(key)) report('set-on-card-inside', at, `"${key}" cannot be set on a card inside this card.`, 'Take the line out.');
    if (key === 'textContent') {
      for (const [, counted] of String(scalar(value) ?? '').matchAll(/\{([^}]*)\}/g)) {
        if (counted !== 'aria-posinset' && counted !== 'aria-setsize') report('card-cannot-count', at, `The card cannot count {${counted}}.`, 'A card counts only {aria-posinset} and {aria-setsize}.');
      }
    }
    if (PART_LINES.includes(key)) continue;
    if (key === 'when') {
      for (const [name, item] of entries(value)) {
        if (!props.has(name)) report('part-when-not-prop', [...at, name], `"when" names "${name}", which is not a prop of the card.`, 'On a part, "when" names props only.');
        else whenValue(read, name, item, [...at, name]);
      }
      continue;
    }
    if (!context.css.has(key)) report('not-a-css-name', at, `"${key}" is not a CSS name.`, 'Use a CSS name, or take the line out.');
    else if (inside && !open.includes(key)) report('set-on-card-inside', at, `"${key}" is fixed on ${show(get(inside, 'id'))}.`, `On this card you can set only: ${open.join(', ')}.`);
  }
  itemsOf(get(part, 'layerStyle')).forEach((look, index) => {
    if (!context.styles.has(scalar(look))) {
      report('look-unknown', [...part.steps, 'layerStyle', ...(get(part, 'layerStyle').kind === 'list' ? [index] : [])], `There is no look named "${show(look)}".`, 'Check the spelling of the look.');
    }
  });
}

// What the screen puts in a slot that takes free content is not on a card. A plain word stands for it.
function standIn(report, name, value, steps) {
  if (!itemsOf(value).every((item) => ['string', 'number'].includes(typeof scalar(item)))) {
    report('free-content-word', steps, `"${name}" takes whatever the screen gives, but it gets more than plain words.`, 'Write one plain word for each thing.');
  }
}

// What a part, or a rule for a part, gives to the card that the part holds.
function fill(read, object, target) {
  const { context, report } = read;
  const { steps } = object;
  const theirProps = entries(get(target, 'props'));
  const theirSlots = entries(get(target, 'slots'));
  for (const [key, value] of entries(get(object, 'props'))) {
    const at = [...steps, 'props', key];
    const prop = theirProps.get(key);
    if (!prop) { report('prop-unknown', at, `"${key}" is not a prop of the card inside.`, 'Give only props that the card has.'); continue; }
    const given = scalar(value);
    if (!inEnum(prop, value) && !HOST_VALUE.test(show(value))) report('prop-value-not-in-enum', at, `"${show(value)}" is not a value of "${key}".`, 'Write one of the values of "enum".');
    if (scalar(get(prop, 'type')) === 'boolean' && typeof given !== 'boolean') report('prop-value-not-boolean', at, `"${key}" is not true or false.`, 'Write true or false.');
    if (key === 'glyph' && !context.glyphs.has(given)) report('glyph-unknown', at, `"${show(value)}" is not in the icon list.`, 'Use a name from the icon list.');
  }
  for (const [key, value] of entries(get(object, 'slots'))) {
    const at = [...steps, 'slots', key];
    const slot = theirSlots.get(key);
    if (!slot) report('slot-unknown', at, `"${key}" is not a slot of the card inside.`, 'Give only slots that the card has.');
    else if (takesFreeContent(slot)) standIn(report, key, value, at);
    else if (!accepted(slot).includes('text') && scalar(value) !== 'none') {
      for (const item of itemsOf(value)) {
        if (!context.glyphs.has(scalar(item))) report('glyph-unknown', at, `"${show(item)}" is not in the icon list.`, 'Use a name from the icon list.');
      }
    }
  }
  const instead = theirSlots.has('placeholder') ? 'placeholder' : 'icon';
  if (scalar(get(get(object, 'props'), 'isLabelHidden')) === true && !filled(get(get(object, 'slots'), instead))) {
    report('hidden-label-needs-other', [...steps, 'props', 'isLabelHidden'], `The words are hidden and there is no ${instead}.`, `Give the card inside a ${instead}.`);
  }
}

// A part that holds another card gives each slot with a `min` and each required prop, unless a slot fills the part.
function fillsAll({ report }, object, target) {
  for (const [name, slot] of entries(get(target, 'slots'))) {
    if (filled(get(slot, 'min')) && !entries(get(object, 'slots')).has(name)) report('slot-needs-content', [...object.steps, 'slots', name], `The card inside needs something in "${name}".`, `Give "${name}" under "slots".`);
  }
  for (const [name, prop] of entries(get(target, 'props'))) {
    if (required(prop) && !entries(get(object, 'props')).has(name)) report('prop-required', [...object.steps, 'props', name], `The card inside needs "${name}".`, `Give "${name}" under "props".`);
  }
}

function partRules(read) {
  const { anatomy, slots, context, report, fixed } = read;
  const slotParts = new Set([...slots.values()].filter((slot) => filled(get(slot, 'part'))).map((slot) => scalar(get(slot, 'part'))));
  const holders = new Map();
  for (const [name, object] of anatomy) {
    const { steps } = object;
    if (object.kind === 'empty') { report('part-empty', steps, `Part "${name}" is empty.`, 'Write {} when the defaults are enough, or take the part out.'); continue; }
    if (!context.words.has(name) && !slots.has(name)) report('part-name-unknown', steps, `Part "${name}" is not a word in our list.`, 'Use a word of recipes/words.yaml, or the name of a slot.');
    itemsOf(get(object, 'contains')).forEach((item, index) => {
      const child = String(scalar(item));
      if (!anatomy.has(child)) report('contains-unknown-part', [...steps, 'contains', index], `Part "${name}" contains "${show(item)}", which is not a part.`, 'Name parts of this card.');
      holders.set(child, [...(holders.get(child) ?? []), [...steps, 'contains', index]]);
    });
    const component = get(object, 'component');
    if (!filled(component)) { partLines(read, object); continue; }
    const target = context.cards.get(scalar(component));
    if (!target) { report('component-unknown', [...steps, 'component'], `There is no card named "${show(component)}".`, 'Check the spelling of the card.'); continue; }
    partLines(read, object, target);
    fill(read, object, target);
    if (!slotParts.has(name)) fillsAll(read, object, target);
  }
  // A `fixed` or an `anatomy` of another kind has its own finding.
  if (fixed?.kind === 'map' && (get(fixed, 'anatomy')?.kind ?? 'map') === 'map') partTree(anatomy, holders, report);
}

// The parts are one tree from `root`.
function partTree(anatomy, holders, report) {
  if (!anatomy.has('root')) report('parts-tree', ['fixed', 'anatomy'], 'The card has no part named "root".', 'Name the outer part "root".');
  for (const steps of holders.get('root') ?? []) report('parts-tree', steps, '"root" is inside another part.', 'Take "root" out of "contains".');
  // The one part that holds `name`, when there is exactly one.
  const holder = (name) => (name !== 'root' && holders.get(name)?.length === 1 ? holders.get(name)[0][2] : undefined);
  for (const name of anatomy.keys()) {
    if (name === 'root') continue;
    const at = ['fixed', 'anatomy', name];
    const count = holders.get(name)?.length ?? 0;
    if (count !== 1) { report('parts-tree', at, `Part "${name}" is in ${count} parts.`, 'Put each part in the "contains" of exactly one part.'); continue; }
    // Parts that hold each other in a ring are not in the tree.
    const seen = new Set();
    let above = name;
    while (above !== undefined && !seen.has(above)) { seen.add(above); above = holder(above); }
    if (above === name) report('parts-tree', at, `Part "${name}" is inside itself.`, 'Put the parts in one tree that starts at "root".');
  }
}

// ---------------------------------------------------------------- states and rules

function stateRules({ fixed, props, states: needed, context, report }) {
  const states = get(fixed, 'states');
  const variants = itemsOf(get(props.get('variant'), 'enum')).map(scalar);
  const rows = entries(states).has('default') ? [['', states]] : [...entries(states)];
  for (const [variant, row] of rows) {
    const { steps } = row;
    const where = variant ? ` of "${variant}"` : '';
    if (variant && !variants.includes(variant) && !props.has(variant)) report('states-row-unknown', steps, `"${variant}" is not a variant or a prop.`, 'Name each row of looks after a variant or a prop.');
    for (const state of needed) {
      if (!entries(row).has(state)) report('state-missing', [...steps, state], `The looks${where} have no "${state}".`, `Add a look for "${state}".`);
    }
    for (const [state, look] of entries(row)) {
      if (state === 'precedence') continue;
      if (!needed.includes(state)) report('state-unknown', [...steps, state], `"${state}" is not a state of this card.`, `Use only: ${needed.join(', ')}.`);
      if (!context.styles.has(scalar(get(look, 'layerStyle')))) report('look-unknown', [...steps, state, 'layerStyle'], `The look of "${state}"${where} names no look that we have.`, 'Name a look in "layerStyle".');
    }
    const order = get(row, 'precedence');
    if (order && itemsOf(order).map(scalar).sort().join() !== [...needed].sort().join()) {
      report('precedence', [...steps, 'precedence'], `"precedence"${where} does not name each state one time.`, `Name each of these one time: ${needed.join(', ')}.`);
    }
  }
}

function ruleRules(read) {
  const { fixed, anatomy, props, states, context, report } = read;
  const ids = new Set();
  itemsOf(get(fixed, 'rules')).forEach((rule, index) => {
    const at = ['fixed', 'rules', index];
    const id = show(get(rule, 'id'));
    if (scalar(get(rule, 'id')) !== undefined) {
      if (ids.has(id)) report('rule-id-twice', [...at, 'id'], `Two rules have the id "${id}".`, 'Give each rule its own id.');
      ids.add(id);
    }
    for (const [key, value] of entries(rule)) {
      if (key === 'id') continue;
      if (key === 'when') {
        for (const [name, item] of entries(value)) {
          if (props.has(name)) whenValue(read, name, item, [...at, key, name]);
          else if (!WHEN_WORDS.includes(name)) report('rule-when-unknown', [...at, key, name], `Rule "${id}" looks at "${name}", which is not a prop, state or container.`, `Use a prop, ${WHEN_WORDS.join(', ')}.`);
        }
        for (const name of ['first', 'last']) {
          const part = get(value, name);
          if (part && !anatomy.has(String(scalar(part)))) report('rule-part-unknown', [...at, key, name], `Rule "${id}" names a part that the card does not have.`, 'Name a part of this card.');
        }
        const state = get(value, 'state');
        if (state && !states.includes(scalar(state))) report('rule-state-unknown', [...at, key, 'state'], `"${show(state)}" is not a state of this card.`, `Use one of: ${states.join(', ')}.`);
        continue;
      }
      if (!anatomy.has(key)) { report('rule-part-unknown', [...at, key], `Rule "${id}" changes "${key}", which is not a part.`, 'A rule takes only id, when and the parts that it changes.'); continue; }
      const component = get(anatomy.get(key), 'component');
      const target = filled(component) ? context.cards.get(scalar(component)) : undefined;
      partLines(read, value, target);
      if (target) fill(read, value, target);
    }
  });
}

// ---------------------------------------------------------------- behavior, accessibility and the app

function behaviorRules({ fixed, anatomy, props, context, report }) {
  for (const key of entries(get(fixed, 'behavior')).keys()) {
    if (!anatomy.has(key) && !props.has(key) && !context.words.has(key)) report('behavior-name', ['fixed', 'behavior', key], `"${key}" is not a part, a prop or a word in our list.`, 'Put each sentence under a part, a prop or a word of recipes/words.yaml.');
  }
}

function accessibilityRules({ fixed, anatomy, context, report }) {
  const walk = (object) => {
    for (const [key, value] of entries(object)) {
      const { steps } = value;
      if (value.kind === 'map') {
        if (anatomy.has(key)) walk(value);
        else report('accessibility-part', steps, `There is no part called "${key}".`, 'Name a part of this card.');
      } else if (key === 'role') {
        if (!context.aria.has(`role ${show(value)}`)) report('aria-role', steps, `"${show(value)}" is not a W3C role.`, 'Use a role of W3C ARIA.');
      } else if (!context.aria.has(key)) report('aria-name', steps, `"${key}" is not a W3C ARIA name.`, 'Use a name of W3C ARIA.');
    }
  };
  walk(get(fixed, 'accessibility'));
}

// Each {host.name} of the card is listed under needs-from-host.
function hostRules({ fixed, report }) {
  const given = entries(get(fixed, 'needs-from-host'));
  const seen = new Set();
  const walk = (node) => {
    if (node.kind === 'list') node.items.forEach(walk);
    else if (node.kind === 'map') node.entries.forEach(walk);
    else {
      for (const [, name] of String(node.value).matchAll(/\{host\.([\w-]+)\}/g)) {
        if (!given.has(name) && !seen.has(name)) report('host-not-listed', node.steps, `{host.${name}} is not listed under needs-from-host.`, `Add "${name}" under needs-from-host, with what our app gives today.`);
        seen.add(name);
      }
    }
  };
  if (fixed) walk(fixed);
}

// ---------------------------------------------------------------- examples

function exampleRules(read) {
  const { card, slots, props, context, report } = read;
  const examples = get(card, 'examples');
  if (filled(examples) && examples.kind !== 'map') report('examples-not-a-map', ['examples'], '"examples" is not a map.', 'Write each example under a name, such as default: {}');
  const inner = innerSlots(slots);
  const outer = [...slots.keys()].filter((name) => !inner.has(name));
  for (const [name, object] of entries(examples)) {
    oneExample(read, `Example "${name}"`, object, outer, ['examples', name], props);
    for (const [key, prop] of props) {
      const at = ['examples', name, key];
      const value = get(object, key);
      if (!value) {
        if (required(prop)) report('example-prop-required', at, `Example "${name}" does not give "${key}".`, `Give "${key}" in the example.`);
        continue;
      }
      exampleValue(read, key, prop, value, at);
    }
  }
}

// A value that an example gives to a prop.
function exampleValue({ context, report }, key, prop, value, at) {
  if (!inEnum(prop, value)) report('example-value-not-in-enum', at, `"${show(value)}" is not a value of "${key}".`, 'Write one of the values of "enum".');
  if (scalar(get(prop, 'type')) === 'boolean' && typeof scalar(value) !== 'boolean') report('example-value-not-boolean', at, `"${key}" is not true or false.`, 'Write true or false.');
  if (key === 'glyph' && !context.glyphs.has(scalar(value))) report('glyph-unknown', at, `"${show(value)}" is not in the icon list.`, 'Use a name from the icon list.');
}

// A thing that fills a card inside gives only slots and props that the card has, and only values that they take.
function filling(read, where, item, target, at) {
  const { context, report } = read;
  if (item.kind !== 'map') {
    const needs = must(target);
    if (needs.length === 1 && needs[0] === 'glyph' && !context.glyphs.has(scalar(item))) report('glyph-unknown', at, `"${show(item)}" is not in the icon list.`, 'Use a name from the icon list.');
    return;
  }
  for (const [name, value] of item.entries) {
    const here = [...at, name];
    const prop = entries(get(target, 'props')).get(name);
    const slot = entries(get(target, 'slots')).get(name);
    if (prop) exampleValue(read, name, prop, value, here);
    else if (!slot) report('example-name-unknown', here, `${where}: "${name}" is not a slot or a prop of the card inside.`, 'Give only slots and props that the card has.');
    else if (!takesFreeContent(slot) && !accepted(slot).includes('text') && scalar(value) !== 'none') {
      for (const glyph of itemsOf(value)) {
        if (!context.glyphs.has(scalar(glyph))) report('glyph-unknown', here, `"${show(glyph)}" is not in the icon list.`, 'Use a name from the icon list.');
      }
    }
  }
}

// `names` are the slots that this level of the example can give, and `extra` the props that it can give.
function oneExample(read, where, object, names, steps, extra = EMPTY) {
  const { slots, context, report } = read;
  if (object.kind !== 'map') { report('example-not-named', steps, `${where} does not name what it gives.`, 'Write the name of each thing.'); return; }
  for (const key of object.entries.keys()) {
    if (!names.includes(key) && !extra.has(key)) report('example-name-unknown', [...steps, key], `${where}: "${key}" is not a slot or a prop.`, 'Give only slots and props that the card has.');
  }
  for (const key of names) {
    const slot = slots.get(key);
    const at = [...steps, key];
    const value = object.entries.get(key);
    if (!value || value.kind === 'empty') {
      if (filled(get(slot, 'min'))) report('example-slot-missing', at, `${where} gives nothing in "${key}".`, `Give "${key}" in the example.`);
      continue;
    }
    const many = itemsOf(value);
    if (many.length < (scalar(get(slot, 'min')) ?? 0) || many.length > (scalar(get(slot, 'max')) ?? 99)) {
      report('example-slot-count', at, `${where} puts the wrong number of things in "${key}".`, 'Give from "min" to "max" things.');
    }
    if (takesFreeContent(slot)) standIn(report, key, value, at);
    const nested = accepted(slot).filter((name) => slots.has(name));
    const target = onlyCard(slot, context.cards);
    const needs = target ? must(target) : [];
    many.forEach((item, index) => {
      const here = value.kind === 'list' ? [...at, index] : at;
      if (target && item.kind !== 'map' && needs.length !== 1) report('example-item-needs', here, `${where}: one word in "${key}" cannot fill a card that needs ${needs.join(', ') || 'no one thing'}.`, 'Write the name of each thing that the card needs.');
      if (target && item.kind === 'map') {
        for (const need of needs) if (!item.entries.has(need)) report('example-item-needs', here, `${where}: a thing in "${key}" has no "${need}".`, `Give "${need}".`);
      }
      if (target) filling(read, where, item, target, here);
      if (nested.length) oneExample(read, `${where}, ${key} ${index + 1}`, item, nested, here);
    });
  }
}
