// The React component of a card: its props, its element, its parts in order, and what a screen reader hears.
import { createRequire } from 'node:module';

import { camel, cardIn, elementOf, entries, heldSlots, isMap, kebab, list, listOf, must, nameOf, pascal, settingsOf, takesFreeContent, takesOne, toProps } from './card-parts.mjs';
import { serves } from './catalog-platform.mjs';

const { aria } = createRequire(import.meta.url)('aria-query');

const quote = (text) => `'${String(text).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;
const plainKey = (name) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : quote(name));
// A plain value as code.
function code(value) {
  if (typeof value === 'string') return quote(value);
  if (Array.isArray(value)) return `[${value.map(code).join(', ')}]`;
  if (isMap(value)) return `{ ${Object.entries(value).map(([key, item]) => `${plainKey(key)}: ${code(item)}`).join(', ')} }`;
  return String(value);
}
const attribute = (name, expression) => {
  const text = /^'([^'"&\\{}<>]*)'$/.exec(expression)?.[1];
  if (text !== undefined) return `${name}="${text}"`;
  return expression === 'true' && !name.includes('-') ? name : `${name}={${expression}}`;
};
const indent = (lines, by = 2) => lines.map((line) => ' '.repeat(by) + line);
function tag(name, attributes, children = []) {
  const open = [name, ...attributes].join(' ');
  const end = children.length ? '>' : ' />';
  const first = open.length <= 110 ? [`<${open}${end}`] : [`<${name}`, ...indent(attributes), end.trim()];
  return children.length ? [...first, ...indent(children), `</${name}>`] : first;
}
const when = (condition, lines) => (condition ? [`{${condition} ? (`, ...indent(lines), ') : null}'] : lines);

// The role that an element has by itself.
const OWN_ROLE = { button: 'button', input: 'textbox' };

// Names that a prop or a slot cannot have: JavaScript keeps them, React keeps them, or the component uses them.
const TAKEN = new Set(`arguments await break case catch class const continue debugger default delete do else enum eval export
  extends false finally for function if implements import in instanceof interface let new null package private protected public
  return static super switch this throw true try typeof var void while with yield
  key ref className style children dangerouslySetInnerHTML type
  props held behavior rest id parts state host box lines drawings hasContent useId useBehavior`.split(/\s+/));

export function writeReact(model) {
  const {
    card, recipes, platform, audit, say, slots, props, parts, className, element, field, placeholder, holder, accessOf, roleOf, rules,
    codeStates, settings, behaves, name,
  } = model;
  const local = (key) => camel(key);
  const cards = new Map();
  const shortForms = new Set();
  const shown = new Set();
  const hostMaps = new Set();
  const held = (target) => { cards.set(nameOf(target), target); return nameOf(target); };
  // One plain word is enough for a held card that needs one thing. With a behavior file, it needs `behavior` too.
  const takesWord = (target) => must(target).length === 1 && !audit.behavior(target.id);

  // ---- the drawings of a named list. A name with no drawing that this platform may use is not offered.
  const refusedGlyphs = new Map();
  const drawable = (listName) => [...audit.drawings(listName)].filter(([glyph, drawing]) => {
    const reason = drawing.missing ? `no drawing at ${drawing.missing}` : drawing.links.flatMap((link) => audit.value(link, platform))[0];
    if (reason) refusedGlyphs.set(glyph, reason);
    return !reason;
  });
  const checkGlyphs = (target, values) => {
    for (const [key, value] of entries(values)) {
      const listName = listOf(target.props?.[key]);
      if (listName) {
        drawable(listName);
        if (refusedGlyphs.has(value)) say(`glyph ${value}: ${refusedGlyphs.get(value)}`);
        continue;
      }
      const slot = target.slots?.[key];
      if (!slot || value === 'none') continue;
      const inner = recipes.cards.get(cardIn(slot));
      for (const item of list(value)) {
        if (isMap(item)) checkGlyphs(inner ?? target, item);
        else if (inner && must(inner).length === 1) checkGlyphs(inner, { [must(inner)[0]]: item });
      }
    }
  };
  for (const example of Object.values(card.examples ?? {})) checkGlyphs(card, example);

  // ---- where a value comes from. `scope` names the copies that the code is inside of.
  const item = (part) => `${local(part)}Item`;
  const index = (part) => `${local(part)}Index`;
  const all = (part) => `${local(part)}List`;
  const at = (part, scope) => {
    if (scope.includes(part.name)) return index(part.name);
    // From outside, a part means the copy that shows. Only the behavior code hides a copy.
    if (!behaves || part.copies.length > 1) return '0';
    shown.add(part.name);
    return `shown${pascal(part.name)}`;
  };
  function slotValue(slotName, scope) {
    const outer = holder(slotName);
    if (!outer) return local(slotName);
    const part = parts.get(slots[outer].part);
    if (!part.many) return `${slotValue(outer, scope)}${slots[outer].min ? '' : '?'}.${local(slotName)}`;
    return scope.includes(part.name) ? `${item(part.name)}.${local(slotName)}`
      : `${slotValue(outer, scope)}${slots[outer].min ? '' : '?.'}[${at(part, scope)}]?.${local(slotName)}`;
  }
  const count = (part, scope) => (scope.includes(part.name) ? all(part.name) : `${slotValue(part.slotName, scope)}${part.slot.min ? '' : '?'}`) + '.length';
  const own = (part, scope) => (part.many && scope.includes(part.name) ? item(part.name) : slotValue(part.slotName, scope));

  // ---- conditions that React can answer
  const answer = ({ kind, name: key, value, part }, scope) => {
    if (kind === 'code') return behaves ? `state.${camel(key)}` : 'false';
    if (kind === 'copy') {
      const copied = parts.get(part);
      return `${at(copied, scope)} === ${key === 'first' ? '0' : `${count(copied, scope)} - 1`}`;
    }
    if (typeof value === 'boolean') return value ? local(key) : `!${local(key)}`;
    return `${local(key)} === ${code(value)}`;
  };
  const answers = (conditions, scope) => {
    const found = conditions.map((condition) => answer(condition, scope));
    return found.includes('false') ? 'false' : found.join(' && ') || 'true';
  };
  // What the rules change on a part in React: later rules first, because a later rule beats an earlier one.
  const changes = (part) => rules.flatMap(({ id, when: conditions, lines }) => lines.filter(([key]) => key === part.name).map(([, object]) => {
    const only = conditions.find(({ kind }) => kind === 'container' || kind === 'pointed');
    const react = Object.fromEntries(['props', 'slots', 'textContent'].filter((line) => Object.hasOwn(object, line)).map((line) => [line, object[line]]));
    if (only) {
      // The one line that CSS can do: a slot that gets nothing when there is less space (card-css.mjs).
      if (only.kind === 'container' && isMap(react.slots) && Object.values(react.slots).every((value) => value === 'none')) delete react.slots;
      for (const line of Object.keys(react)) say(`rule ${id}: ${part.name}: ${line} changes with ${only.name}, and only CSS can see that`);
      return null;
    }
    return Object.keys(react).length ? { conditions, ...react } : null;
  })).filter(Boolean).reverse();
  const choose = (choices, last) => choices.filter(([condition]) => condition !== 'false')
    .reduceRight((rest, [condition, value]) => (condition === 'true' ? value : `${condition} ? ${value} : ${rest}`), last);

  // ---- the words of a part, and whether the part is there
  const counted = (text, part, scope) => {
    if (!/\{aria-/.test(text)) return quote(text);
    const copied = part.copies.at(-1);
    if (!copied) { say(`${part.name}: it counts copies, and it is in no copy`); return quote(text); }
    return `\`${String(text).replace(/[`\\$]/g, '\\$&').replace('{aria-posinset}', `\${${at(parts.get(copied), scope)} + 1}`).replace('{aria-setsize}', `\${${count(parts.get(copied), scope)}}`)}\``;
  };
  function wordsOf(part, scope) {
    const base = takesFreeContent(part.slot) || part.slot?.accepts.includes('text') ? own(part, scope) : Object.hasOwn(part.object, 'textContent') ? counted(part.object.textContent, part, scope) : null;
    const changed = changes(part).filter((change) => change.textContent !== undefined)
      .map((change) => [answers(change.conditions, scope), counted(change.textContent, part, scope)]);
    return changed.length ? choose(changed, base ?? 'undefined') : base;
  }
  let asksContent = false;
  // Null when the part is always there.
  function presence(part, scope) {
    if (isMap(part.object.when)) return answers(model.conditions(part.object.when), scope);
    // A text field with no placeholder is still a text field.
    if (part === field) return null;
    if (part.slot) {
      if (part.slot.min) return null;
      if (part.many) return `${slotValue(part.slotName, scope)}?.length`;
      const given = wordsOf(part, scope) ?? own(part, scope);
      if (!takesFreeContent(part.slot)) return given;
      asksContent = true;
      return `hasContent(${given})`;
    }
    if (!part.children.length || part.target || Object.hasOwn(part.object, 'textContent')) return null;
    const inside = part.children.map((child) => (parts.get(child).object.when ? null : presence(parts.get(child), scope)));
    return inside.includes(null) ? null : inside.join(' || ');
  }

  // ---- what a screen reader hears
  const isId = (key) => ['id', 'idlist'].includes(aria.get(key)?.type);
  const identified = new Set([...parts.keys()].flatMap(accessOf).filter(([key, value]) => isId(key) && parts.has(value)).map(([, value]) => value));
  // A press on the words that name a text field goes to the field, as HTML does it.
  const label = field && accessOf(field.name).find(([key]) => key === 'aria-labelledby')?.[1];
  if (label) identified.add(field.name);
  const idOf = (part, scope) => `\`\${id}-${kebab(part.name)}${part.copies.map((copied) => at(parts.get(copied), scope)).map((place) => (/^\d+$/.test(place) ? `-${place}` : `-\${${place}}`)).join('')}\``;
  const identity = (part, scope) => (identified.has(part.name) ? [attribute('id', idOf(part, scope))] : []);
  const sentences = [];
  function heard(part, scope) {
    return accessOf(part.name).filter(([, value]) => !isMap(value)).map(([key, value]) => {
      if (key === 'role') return OWN_ROLE[elementOf(value)] === value ? null : ['role', quote(value)];
      const { type, values = [] } = aria.get(key) ?? {};
      if (typeof value !== 'string') return [key, String(value)];
      const named = parts.get(value);
      const prop = Object.hasOwn(props, value) ? local(value) : undefined;
      if (isId(key)) {
        if (!named) { say(`accessibility ${key}: no part called ${value}`); return null; }
        const there = presence(named, scope);
        return [key, there ? `${there} ? ${idOf(named, scope)} : undefined` : idOf(named, scope)];
      }
      if (type === 'string') {
        if (!named) return [key, prop ?? quote(value)];
        if (takesFreeContent(named.slot)) say(`accessibility ${key}: ${value} takes whatever the screen gives, so it may have no words. Use aria-labelledby`);
        const spoken = wordsOf(named, scope);
        if (!spoken) say(`accessibility ${key}: ${value} has no words of its own`);
        return [key, spoken];
      }
      if (prop) return [key, prop];
      if (values.map(String).includes(value) || (['integer', 'number'].includes(type) && Number.isFinite(Number(value)))) return [key, quote(value)];
      // A sentence, such as "true while you write". Only the behavior code can say it.
      sentences.push({ part: part.name, key, value });
      return null;
    }).filter(Boolean).map(([key, value]) => attribute(key, value));
  }

  // ---- another card in a part
  const asShort = (target) => { shortForms.add(held(target)); return `as${nameOf(target)}`; };
  const literal = (target, group, key, value) => {
    const [, hostName] = /^\{host\.([\w-]+)\}$/.exec(value) ?? [];
    if (hostName) {
      if (!settings || !Object.hasOwn(settings.maps, hostName)) { say(`{host.${hostName}}: a prop needs one value for each setting`); return 'undefined'; }
      model.findOpen(model.place('card'), settings.maps[hostName], `needs-from-host.${hostName}`);
      hostMaps.add(hostName);
      return `${camel(`host-${hostName}`)}[host]`;
    }
    checkGlyphs(target, { [key]: value });
    return value === 'none' && group === 'slots' ? 'undefined' : code(Object.values(toProps(target, { [key]: value }, recipes))[0]);
  };
  // The app gives a slot its behavior with the rest of it. A part that the card fills gets it from the card's behavior file.
  const needsBehavior = (part) => part.target && !part.slot && audit.behavior(part.target.id);
  function heldPart(part, scope, first) {
    const { target } = part;
    if (settingsOf(target) && serves(target.platform, platform)) say(`${part.name}: ${target.id} needs a setting from the app, and this card has no place for it`);
    if (needsBehavior(part) && !behaves) say(`${part.name}: ${target.id} has a behavior file, so ${card.id} needs one that gives it its behavior`);
    const given = part.slot ? (takesWord(target) ? `${asShort(target)}(${own(part, scope)})` : own(part, scope)) : null;
    const changed = changes(part);
    const set = new Map();
    for (const group of ['slots', 'props']) {
      for (const key of new Set([part.object, ...changed].flatMap((object) => Object.keys(object[group] ?? {})))) {
        const start = Object.hasOwn(part.object[group] ?? {}, key) ? literal(target, group, key, part.object[group][key]) : given ? `${given}.${local(key)}` : 'undefined';
        const choices = changed.filter((change) => Object.hasOwn(change[group] ?? {}, key)).map((change) => [answers(change.conditions, scope), literal(target, group, key, change[group][key])]);
        const value = choose(choices, start).replace(/^([^?]+) \? true : undefined$/, '$1 || undefined');
        if (value !== 'undefined') set.set(local(key), value);
      }
    }
    return tag(`${held(target)}Part`, [
      ...first, ...identity(part, scope), ...(given ? [`{...${given}}`] : []), ...[...set].map(([key, value]) => attribute(key, value)),
      ...heard(part, scope), ...fromCode(part, scope), attribute('held', quote(part.className)),
    ]);
  }

  // ---- one part, and everything in it
  const fromCode = (part, scope) => (behaves
    ? [`{...parts.${plainKey(camel(part.name))}${part.copies.length ? `?.(${part.copies.map((copied) => at(parts.get(copied), scope)).join(', ')})` : ''}}`] : []);
  const marked = (part) => ['first', 'last'].filter((edge) => rules.some(({ when: conditions, lines }) => (
    conditions.some((one) => one.kind === 'copy' && one.name === edge && one.part === part.name)
      && lines.some(([, object]) => Object.keys(object).some((key) => !['props', 'slots', 'textContent'].includes(key))))));
  const tagOf = (part) => (part.name === 'root' ? element : part.name === label ? 'label'
    : elementOf(roleOf(part.name)) ?? (['button', 'span'].includes(tagOf(parts.get(part.parent))) ? 'span' : 'div'));

  function draw(part, outer) {
    const scope = part.many ? [...outer, part.name] : outer;
    const first = [
      ...(part.many ? [`key={${index(part.name)}}`] : []),
      ...(part.many ? marked(part).map((edge) => attribute(`data-${edge}`, `${answer({ kind: 'copy', name: edge, part: part.name }, scope)} || undefined`)) : []),
    ];
    const lines = part.target ? heldPart(part, scope, first) : plainPart(part, scope, first);
    if (!part.many) return when(presence(part, outer), lines);
    const body = lines.join('\n');
    const names = [item(part.name), index(part.name), all(part.name)];
    const last = names.findLastIndex((word) => new RegExp(`\\b${word}\\b`).test(body));
    return [`{${slotValue(part.slotName, outer)}${part.slot.min ? '' : '?'}.map((${names.slice(0, last + 1).join(', ')}) => (`, ...indent(lines), '))}'];
  }
  const inside = (part, scope) => {
    const words = wordsOf(part, scope);
    const said = /^'([\w][\w ,.]*[\w.])'$/.exec(words ?? '')?.[1] ?? (words && `{${words}}`);
    return [...(said ? [said] : []), ...part.children.filter((child) => !parts.get(child).layer).flatMap((child) => draw(parts.get(child), scope))];
  };
  const switched = props.disabled ? ['disabled={disabled}'] : [];
  function plainPart(part, scope, first) {
    const kind = tagOf(part);
    return tag(kind, [
      ...first, ...identity(part, scope), ...heard(part, scope),
      ...(part.name === label ? [`htmlFor={rest.id ?? ${idOf(field, scope)}}`] : []),
      ...(part === field ? ['{...rest}'] : []), ...fromCode(part, scope), ...(kind === 'button' ? ['type="button"'] : []),
      ...(part === field ? ['type="text"', ...switched, ...(placeholder ? [attribute('placeholder', wordsOf(placeholder, scope))] : [])] : []),
      attribute('className', quote(part.className)),
    ], inside(part, scope));
  }

  // ---- the root
  // What a rule or a look can ask for is on the element, so that the style sheet can see it.
  const asked = new Set(rules.flatMap(({ when: conditions }) => conditions.filter(({ kind }) => kind === 'prop').map(({ name: prop }) => prop)));
  const choice = Object.entries(props).filter(([key, prop]) => prop.type === 'boolean' || Array.isArray(prop.enum) || asked.has(key));
  const listed = Object.entries(props).find(([, prop]) => listOf(prop));
  const glyphs = listed ? drawable(listOf(listed[1])) : [];
  const outermost = model.space ? `${className}--space` : className;
  const classes = `held ? \`${outermost} \${held}\` : '${outermost}'`;
  const root = parts.get('root');
  const children = inside(root, []);
  const drawnAs = () => {
    const profiles = [...new Set(glyphs.flatMap(([, { profiles: own }]) => Object.keys(own)))].filter((profile) => profile !== 'default');
    const [sized] = Object.entries(props).find(([, prop]) => Array.isArray(prop.enum) && profiles.some((profile) => prop.enum.includes(profile))) ?? [];
    const profile = sized ? choose(profiles.filter((one) => props[sized].enum.includes(one)).map((one) => [`${local(sized)} === ${quote(one)}`, quote(one)]), quote('default')) : quote('default');
    return `const [box, lines] = drawings[${local(listed[0])}][${profile}];`;
  };
  const body = tag(element, [
    ...Object.keys(props).filter((key) => key.startsWith('aria-')).map((key) => attribute(key, local(key))),
    // A text field gets the attributes of the app. When the app hides it, its label and its box go too.
    ...identity(root, []), ...heard(root, []), field ? 'hidden={rest.hidden}' : '{...rest}', ...fromCode(root, []),
    ...(element === 'button' ? ['type="button"', ...switched] : []),
    ...(listed ? ['viewBox={box}', 'dangerouslySetInnerHTML={{ __html: lines }}'] : []),
    attribute('className', model.space ? quote(className) : classes),
    ...choice.filter(([key]) => !(key === 'disabled' && (field || element === 'button'))).map(([key, prop]) => (
      attribute(`data-${kebab(key)}`, prop.type === 'boolean' ? `${local(key)} || undefined` : local(key)))),
    ...(behaves ? codeStates.map((state) => attribute(`data-${kebab(state)}`, `state.${camel(state)} || undefined`)) : []),
    ...(settings ? ['data-host={host}'] : []),
  ], children);
  const tree = model.space ? tag('div', [attribute('className', classes)], body) : body;

  // ---- the types
  const optional = (needed) => (needed ? '' : '?');
  const slotType = (slotName, slot) => {
    const { target } = parts.get(slot.part);
    const nested = heldSlots(card, slot);
    let type = takesFreeContent(slot) ? 'ReactNode' : slot.accepts.includes('text') ? 'string' : '';
    if (nested.length) type = `{ ${nested.map((inner) => `${plainKey(local(inner))}${optional(slots[inner].min)}: ${slotType(inner, slots[inner])}`).join('; ')} }`;
    if (target) type = [type, `${held(target)}${takesWord(target) ? 'OrWord' : 'Props'}`].filter(Boolean).join(' | ');
    return takesOne(slot) ? type : `${type.includes(' | ') && !nested.length ? `(${type})` : type}[]`;
  };
  const nestedSlots = Object.values(slots).flatMap((slot) => heldSlots(card, slot));
  const ownSlots = Object.entries(slots).filter(([key]) => !nestedSlots.includes(key));
  const keyOf = (key) => (key.startsWith('aria-') ? key : local(key));
  const given = [...ownSlots.map(([key]) => key), ...Object.keys(props)];
  for (const [place, key] of given.entries()) {
    if (TAKEN.has(local(key))) say(`${key}: a component cannot have a prop with this name`);
    if (given.findIndex((other) => local(other) === local(key)) < place) say(`${key}: another name on the card also becomes ${local(key)}`);
  }
  const ownTypes = [
    ...ownSlots.map(([key, slot]) => [keyOf(key), slot.min, slotType(key, slot)]),
    ...Object.entries(props).map(([key, prop]) => [keyOf(key), prop.required,
      listOf(prop) ? 'keyof typeof drawings' : Array.isArray(prop.enum) ? prop.enum.map(code).join(' | ') : prop.type]),
    ...(settings ? [['host', true, settings.names.map(quote).join(' | ')]] : []),
    ...(behaves ? [['behavior', true, 'BehaviorProps']] : []),
  ];
  const attributesOf = field ? tagOf(field) : element;
  const refused = ['className', 'style', 'children', 'dangerouslySetInnerHTML', ...(OWN_ROLE[attributesOf] ? ['type'] : [])];
  const taken = [
    ...ownSlots.map(([key]) => [keyOf(key), local(key)]),
    ...Object.entries(props).map(([key, prop]) => [keyOf(key), local(key), prop.default]),
    ...(settings ? [['host', 'host']] : []), ...(behaves ? [['behavior', 'behavior']] : []), ['held', 'held'],
  ].map(([key, variable, start]) => `${key === variable ? key : `${quote(key)}: ${variable}`}${start === undefined ? '' : ` = ${code(start)}`}`);
  const elementType = (kind) => `ComponentPropsWithRef<'${kind}'>`;
  const partType = (part) => {
    if (!part.target) return elementType(tagOf(part));
    const own = `${nameOf(part.target)}Props`;
    return `Partial<${own}>${needsBehavior(part) ? ` & Pick<${own}, 'behavior'>` : ''}`;
  };
  const behaviorType = !behaves ? [] : [
    `/** What src/behavior/${card.id}.ts gives back: attributes and handlers for each part${codeStates.length ? ', and the states that only code knows' : ''}. */`,
    `export type ${name}Behavior = {`, '  parts: {',
    ...[...parts.values()].filter(({ layer }) => !layer).map((part) => {
      const type = partType(part);
      return `    ${plainKey(camel(part.name))}${optional(needsBehavior(part))}: ${part.copies.length ? `(${part.copies.map((copied) => `${index(copied)}: number`).join(', ')}) => ${type}` : type};`;
    }), '  };', ...(codeStates.length ? [`  state: { ${codeStates.map((state) => `${camel(state)}?: boolean`).join('; ')} };`] : []), '};', '',
  ];

  // ---- the file
  const fromReact = [...(asksContent ? ['Children'] : []), ...(identified.size ? ['useId'] : [])];
  const reactTypes = ['ComponentPropsWithRef', ...(Object.values(slots).some(takesFreeContent) ? ['ReactNode'] : [])];
  const helpers = [
    ...(asksContent ? ["// React draws nothing for null, true, false, '' and an empty list. The number 0 is content.",
      "const hasContent = (given: ReactNode) => Children.toArray(given).some((one) => one !== '');", ''] : []),
    ...[...shortForms].flatMap((held) => {
      const [only] = must(cards.get(held));
      return [`// One plain word fills the one thing that ${held} must have.`,
        `type ${held}OrWord = ${held}Props | Extract<${held}Props['${local(only)}'], string>;`,
        `const as${held} = (given: ${held}OrWord): ${held}Props => (typeof given === 'string' ? { ${local(only)}: given } : given);`, ''];
    }),
    ...[...hostMaps].flatMap((hostName) => [`const ${camel(`host-${hostName}`)} = ${code(settings.maps[hostName])} as const;`, '']),
    ...(listed ? ['// Each glyph: the size of its frame and its lines, once for each drawing.', 'const drawings = {',
      ...glyphs.map(([glyph, { profiles }]) => `  ${plainKey(glyph)}: ${code(Object.fromEntries(Object.entries(profiles).map(([key, { box, lines }]) => [key, [box, lines]])))},`), '};', ''] : []),
  ];
  const text = [
    `// Written by the engine from recipes/${card.id}.yaml. Do not edit it: change the card.`,
    "'use client';", '',
    fromReact.length ? `import { ${[...fromReact, ...reactTypes.map((type) => `type ${type}`)].join(', ')} } from 'react';` : `import type { ${reactTypes.join(', ')} } from 'react';`,
    ...(behaves ? [`import { useBehavior, type BehaviorProps } from '../../../src/behavior/${card.id}';`] : []),
    ...[...cards.keys()].sort().map((held) => `import { ${held}Part, type ${held}Props } from './${held}';`),
    `import './${name}.css';`, '', ...helpers,
    'type Own = {', ...ownTypes.map(([key, needed, type]) => `  ${plainKey(key)}${optional(needed)}: ${type};`), '};',
    '/** A different look is a rule on the card, so these are refused. */',
    `type Refused = ${refused.map(quote).join(' | ')};`,
    `export type ${name}Props = Own & Omit<${elementType(attributesOf)}, keyof Own | Refused> & Partial<Record<Refused, never>>;`, '',
    ...behaviorType,
    `/** ${String(card.description).replaceAll('*/', '* /')} */`,
    `export function ${name}(props: ${name}Props) {`, `  return <${name}Part {...props} />;`, '}', '',
    '/** For a card that holds this one: `held` is the class of its part. index.ts does not offer it. */',
    `export function ${name}Part(props: ${name}Props & { held?: string }) {`,
    `  const { ${[...taken, '...rest'].join(', ')} } = props;`,
    ...(identified.size ? ['  const id = useId();'] : []),
    ...(behaves ? [`  const { parts${codeStates.length ? ', state' : ''} }: ${name}Behavior = useBehavior(props);`] : []),
    ...[...shown].map((part) => `  const ${at(parts.get(part), [])} = Math.max(0, ${slotValue(parts.get(part).slotName, [])}${parts.get(part).slot.min ? '' : '?'}.findIndex((_, at) => !parts.${plainKey(camel(part))}?.(at)?.hidden)${parts.get(part).slot.min ? '' : ' ?? 0'});`),
    ...(listed ? [`  ${drawnAs()}`] : []),
    '  return (', ...indent(tree, 4), '  );', '}', '',
  ].join('\n');
  return { text, held: [...cards.values()], glyphsLeftOut: listed ? [...refusedGlyphs].map(([glyph, reason]) => ({ glyph, reason })) : [], sentences };
}
