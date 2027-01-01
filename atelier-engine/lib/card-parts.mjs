// What a checked card says, in the shape that both halves of the card writer need: its styles and its component.
import { serves } from './catalog-platform.mjs';
import { isLineGroup } from './recipe-data.mjs';

export const isMap = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
export const entries = (value) => (isMap(value) ? Object.entries(value) : []);
export const list = (value) => (Array.isArray(value) ? value : [value]);

const words = (name) => name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').split(/[^A-Za-z0-9]+/).filter(Boolean);
const upper = (word) => word[0].toUpperCase() + word.slice(1);
export const kebab = (name) => words(name).join('-').toLowerCase();
export const pascal = (name) => words(name).map(upper).join('');
export const camel = (name) => words(name).map((word, index) => (index ? upper(word) : word)).join('');
export const nameOf = (card) => pascal(card.id.split('.').at(-1));
export const classOf = (card, platform) => `caelos-${platform}-${kebab(card.id.split('.').at(-1))}`;

// The states that a mouse, a finger or a keyboard makes. Only CSS knows them.
export const POINTED = { hover: ':hover', focus: ':focus-visible', pressed: ':active' };
const ELEMENTS = { button: 'button', menuitem: 'button', switch: 'button', textbox: 'input' };
export const elementOf = (role) => ELEMENTS[role];

// What a card cannot do without. One plain word fills it when there is only one (README, "Parts and slots").
// A slot inside another slot is filled there.
export const must = (card) => [
  ...entries(card.slots).filter(([name, slot]) => slot.min && !entries(card.slots).some(([, other]) => heldSlots(card, other).includes(name))).map(([name]) => name),
  ...entries(card.props).filter(([, prop]) => prop.required).map(([name]) => name),
];
export const takesOne = (slot) => slot.max === 1;
export const takesFreeContent = (slot) => Boolean(slot?.accepts.includes('free-content'));
// The cards that a slot takes, the one that is drawn in it, and the slots that a slot holds.
const cardsIn = (slot) => slot?.accepts.filter((accepted) => accepted.startsWith('component:')).map((accepted) => accepted.slice(10)) ?? [];
export const cardIn = (slot) => cardsIn(slot)[0];
export const heldSlots = (card, slot) => slot.accepts.filter((name) => Object.hasOwn(card.slots, name));
// A list that the catalog keeps, such as the icon list, is named instead of written out.
export const listOf = (prop) => (typeof prop?.enum === 'string' ? prop.enum : undefined);

// One value for each setting of the app, such as the size setting of the phone.
export const settingsOf = (card) => {
  const maps = entries(card.fixed['needs-from-host']).filter(([, given]) => isMap(given));
  return maps.length ? { names: Object.keys(maps[0][1]), maps: Object.fromEntries(maps) } : null;
};

// Lines with the changes of a rule: each line that it names, at any depth, and no other. The loader has already written
// each shape block as one text, so each map here holds lines.
const changedBy = (lines, rule) => ({ ...lines, ...Object.fromEntries(entries(rule).map(([name, value]) => (
  [name, isMap(value) ? changedBy(lines[name], value) : value]))) });

// The defaults on one platform. A group for the other platform has no lines here, and a group that names none is for both.
// A rule changes the value of a line and keeps its place.
function defaultsOn(platform, { rules = [], ...defaults }) {
  const mine = rules.filter(({ when }) => when.platform === platform);
  return Object.fromEntries(entries(defaults).map(([name, group]) => {
    if (!isLineGroup(name)) return [name, group];
    const { platform: only = 'shared', ...lines } = group ?? {};
    return [name, serves(only, platform) ? mine.map((rule) => rule[name]).reduce(changedBy, lines) : {}];
  }));
}

// What the root gets from the defaults when the card names no look: groups of lines, and one row of looks for its states.
// From the overlays up a card is a box, and an overlay floats over the page. A button is never a box, and one that says its
// own states gets nothing.
const OVERLAY = 3;
function defaultLook({ fixed, tier, props }, element, { shell, filling, floating, press, 'press-looks': looks }) {
  const none = { groups: [], rows: [] };
  const says = (line) => Object.hasOwn(fixed.anatomy.root, line);
  if (says('layerStyle')) return none;
  if (element !== 'button') {
    if (tier < OVERLAY) return none;
    // A card with its own width does not fill its space, so nothing holds it in the middle either.
    return { groups: [shell, ...(says('width') ? [] : [filling]), ...(tier === OVERLAY ? [floating] : [])], rows: [] };
  }
  if (entries(fixed.states).length) return none;
  const has = (state) => state === 'default' || Object.hasOwn(POINTED, state) || entries(props).some(([name]) => name === state);
  return { groups: [press], rows: [['', Object.fromEntries(entries(looks).filter(([state]) => has(state)))]] };
}

// The name of each line in a value that the card leaves open.
function* openLines(value, name) {
  if (value === 'undecided') yield name;
  else if (Array.isArray(value)) for (const item of value) yield* openLines(item, name);
  else for (const [key, item] of entries(value)) yield* openLines(item, name ? `${name}.${key}` : key);
}

// `holders` are the cards around this one. A reason names the card only when it is inside another.
export function readCard(card, { recipes, platform, audit, say, holders = [] }) {
  const { anatomy } = card.fixed;
  const defaults = defaultsOn(platform, recipes.defaults);
  const place = (name) => (holders.length ? `${card.id}, ${name}` : name);
  const sayOpen = (where, line) => say(`${where}: ${line} is undecided. Decide it, then build the card.`);
  const findOpen = (where, value, name) => { for (const line of openLines(value, name)) sayOpen(where, line); };
  const slots = isMap(card.slots) ? card.slots : {};
  const props = isMap(card.props) ? card.props : {};
  const className = classOf(card, platform);
  const parts = new Map();
  const slotOf = (part) => Object.entries(slots).find(([, slot]) => slot.part === part);

  const add = (name, parent, copies) => {
    const object = anatomy[name];
    const [slotName, slot] = slotOf(name) ?? [];
    const target = recipes.cards.get(object.component ?? cardIn(slot));
    const many = Boolean(slot) && !takesOne(slot);
    const part = {
      name, object, parent, slotName, slot, target, many,
      className: name === 'root' ? className : `${className}__${kebab(name)}`,
      copies: many ? [...copies, name] : copies,
      children: list(object.contains ?? []),
    };
    parts.set(name, part);
    part.children.forEach((child) => add(child, name, part.copies));
  };
  add('root', null, []);
  const holder = (slotName) => Object.keys(slots).find((name) => heldSlots(card, slots[name]).includes(slotName));

  const access = isMap(card.fixed.accessibility) ? card.fixed.accessibility : {};
  const accessOf = (name) => (name === 'root' ? entries(access).filter(([, value]) => !isMap(value)) : entries(access[name]));
  const roleOf = (name) => Object.fromEntries(accessOf(name)).role;
  const drawn = Object.keys(props).find((name) => listOf(props[name]));
  const element = drawn ? 'svg' : elementOf(roleOf('root')) ?? 'div';

  // The part that a person types in. The app's own attributes go there, and the states of the card are its states. The one
  // part inside it is its placeholder: words that the browser draws, so it has no element.
  const fields = [...parts.keys()].filter((name) => elementOf(roleOf(name)) === 'input');
  if (fields.includes('root')) say('root: a text field is a part inside the card, next to its label');
  if (fields.length > 1) say(`${fields.join(' and ')}: a card has one text field`);
  const field = parts.get(fields[0]);
  const [placeholder, ...others] = field?.children.map((name) => parts.get(name)) ?? [];
  if (others.length || placeholder?.target || placeholder?.children.length) say(`${field.name}: a text field holds only its placeholder`);
  if (placeholder) Object.assign(placeholder, { layer: '::placeholder', className: field.className });

  // One `when`, as a list. CSS can answer all of them. React cannot answer the space, the mouse or the keyboard.
  const conditions = (when) => entries(when).map(([key, value]) => {
    if (key === 'container') return { kind: 'container', name: 'the container', space: value };
    if (key === 'first' || key === 'last') return { kind: 'copy', name: key, part: value };
    if (key !== 'state') return { kind: 'prop', name: key, value };
    if (value === 'default') return null;
    if (Object.hasOwn(POINTED, value)) return { kind: 'pointed', name: value };
    return Object.hasOwn(props, value) ? { kind: 'prop', name: value, value: true } : { kind: 'code', name: value };
  }).filter(Boolean);
  const leftOut = [];
  // A phone has no hover, so a line that only hover shows is not written there.
  const absent = (state, line) => {
    if (platform !== 'mobile' || state !== 'hover') return false;
    if (!leftOut.includes(line)) leftOut.push(line);
    return true;
  };
  for (const [name, slot] of Object.entries(slots)) {
    const named = cardsIn(slot);
    if (named.length > 1) say(`${place(`slot ${name}`)}: it takes ${named.join(' or ')}, and a slot draws only one component today`);
  }
  findOpen(place('card'), { slots: card.slots, props: card.props, accessibility: card.fixed.accessibility });
  for (const part of parts.values()) findOpen(place(part.name), part.object);
  const rules = list(card.fixed.rules ?? []).filter(isMap).map(({ id, when, ...changed }) => {
    const conditionsOf = conditions(when);
    const outside = (name) => conditionsOf.find(({ kind, part }) => kind === 'copy' && !parts.get(name).copies.includes(part));
    for (const name of Object.keys(changed)) if (outside(name)) say(`rule ${id}: ${name} is not inside a copy of ${outside(name).part}`);
    return { id, asks: when, when: conditionsOf, lines: Object.entries(changed).filter(([name]) => !outside(name)) };
  }).filter((rule) => !rule.when.some(({ name }) => absent(name, `rule ${rule.id}`)));
  for (const { id, asks, lines } of rules) {
    findOpen(place(`rule ${id}`), asks, 'when');
    for (const [name, object] of lines) findOpen(place(`rule ${id}: ${name}`), object);
  }
  const rowOf = ([row, own]) => {
    const order = own.precedence ?? defaults.states.precedence;
    const names = Object.keys(own).filter((name) => name !== 'precedence' && !absent(name, `states ${row} ${name}`.replace('  ', ' ')));
    for (const name of names) if (!order.includes(name)) say(`states ${row}: precedence does not name ${name}`);
    // From the weakest to the strongest: in CSS, the later line wins.
    return { row, looks: order.filter((name) => names.includes(name)).reverse().map((state) => ({ state, look: own[state] })) };
  };
  const rows = entries(card.fixed.states);
  const states = (rows.some(([name]) => name === 'default') ? [['', card.fixed.states]] : rows).map(rowOf);
  const look = defaultLook(card, element, defaults);
  // The states that only the behavior code knows, such as a row that asks "Are you sure?".
  const known = [...states.flatMap(({ looks }) => looks.map(({ state }) => state)).filter((state) => state !== 'default')
    .map((state) => conditions({ state })[0]), ...rules.flatMap(({ when }) => when)];
  const codeStates = [...new Set(known.filter(({ kind }) => kind === 'code').map(({ name }) => name))];
  const settings = settingsOf(card);
  if (settings && Object.values(settings.maps).some((map) => Object.keys(map).join() !== settings.names.join())) {
    say('needs-from-host: each value must name the same settings');
  }
  if (parts.get('root').target) say('root: it is another card, so there is no element to write');

  return {
    card, recipes, defaults, platform, audit, say, place, sayOpen, findOpen, slots, props, parts, className, element, field, placeholder,
    holder, accessOf, roleOf, conditions, rules, states, codeStates, look: { groups: look.groups, states: look.rows.map(rowOf) }, leftOut, settings, name: nameOf(card),
    // A rule on the space needs an element around the card: `container` is the space that the app gives.
    space: rules.some(({ when }) => when.some(({ kind }) => kind === 'container')),
    behaves: audit.behavior(card.id),
  };
}

// The part that is gone when one slot gets nothing: the slot's own part, or the part that holds only that.
export function goneWith(card, slotName) {
  const { anatomy } = card.fixed;
  let gone = card.slots[slotName].part;
  for (;;) {
    const parent = Object.keys(anatomy).find((name) => list(anatomy[name].contains ?? []).includes(gone));
    if (!parent || parent === 'root' || anatomy[parent].contains.length > 1) return gone;
    gone = parent;
  }
}

// The values of a card in the words of its component: camelCase names, and a list where the slot takes a list.
export function toProps(card, values, recipes) {
  const name = (key) => (key.startsWith('aria-') ? key : camel(key));
  return Object.fromEntries(entries(values).filter(([, value]) => value !== 'none').map(([key, value]) => {
    const slot = isMap(card.slots) ? card.slots[key] : undefined;
    if (!slot) return [name(key), value];
    const target = recipes.cards.get(cardIn(slot));
    const one = (item) => (isMap(item) ? toProps(target ?? card, item, recipes) : item);
    return [name(key), takesOne(slot) ? one(value) : list(value).map(one)];
  }));
}
