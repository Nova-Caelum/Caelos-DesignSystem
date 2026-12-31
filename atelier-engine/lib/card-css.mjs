// The style sheet of a card. The order of the lines is the only precedence: every line of a part weighs one class,
// and its conditions sit inside :where(). A card that holds another one writes the class twice.
import { surfaceShadows } from '../../src/tier-1/surface-shadows.mjs';
import { goneWith, isMap, kebab, classOf, elementOf, list, POINTED } from './card-parts.mjs';
import { tokenName } from './openeasel-lint.mjs';
import { cssValue, foundation } from './recipe.mjs';

// The words on a part that are not CSS.
const NOT_CSS = ['component', 'layerStyle', 'contains', 'slots', 'props', 'textContent', 'when'];
const BEFORE = '::before';
// The short names that set more than one line, and the lines they set.
const SHORT = Object.entries({
  background: 'attachment clip color image origin position repeat size', border: 'top right bottom left color style width',
  flex: 'basis grow shrink', font: 'family size stretch style variant weight', margin: 'top right bottom left',
  outline: 'color style width', overflow: 'x y', padding: 'top right bottom left', 'text-decoration': 'color line style thickness',
}).map(([name, ends]) => [name, ends.split(' ').map((end) => `${name}-${end}`)]);
const sets = (short, name) => SHORT.some(([own, lines]) => own === short && lines.includes(name));

export function writeCss(model) {
  const { card, recipes, defaults, platform, parts, className, element, field, settings, place } = model;
  const used = new Set();
  const usedSettings = new Set();

  // ---- values: a link stays a live variable, and a number gets its unit in calc()
  const raw = (link) => {
    if (!recipes.catalog.values.has(link) && recipes.context.groups.has(link)) return surfaceShadows({ whole: link }, raw).whole;
    used.add(link);
    return `var(${tokenName(link.split('.'))})`;
  };
  // CSS reads no variable in a condition, so there the link becomes its number. After a change of the value, check:generated
  // asks for a new build.
  const asNumber = (where) => (link) => {
    used.add(link);
    const { value, unit } = recipes.catalog.values.get(foundation(link, recipes.catalog.values))?.v ?? {};
    if (!unit) model.say(`${where}: {${link}} is not one size in the catalog. Link a size there, such as {base.size.px-240}`);
    return `${value}${unit}`;
  };
  const number = (factors, unit) => {
    const types = factors.filter((factor) => factor.startsWith('{')).map((factor) => recipes.catalog.values.get(factor.slice(1, -1))?.t);
    if (!types.every((type) => type === 'number' || type === 'fontWeight')) return null;
    const live = factors.map((factor) => (factor.startsWith('{') ? raw(factor.slice(1, -1)) : factor));
    return `calc(${[...live, unit === '%' ? '100%' : `1${unit}`].join(' * ')})`;
  };
  // What the app supplies, with what it gives today. A range falls back to its far end, so that an effect that
  // nobody measures is full. A sentence is not a value, so it gives nothing to fall back to.
  const host = (name, given) => {
    model.findOpen(place('card'), given, `needs-from-host.${name}`);
    if (isMap(given)) { usedSettings.add(name); return `var(--host-${name})`; }
    const today = /^from \{[\w.-]+\} to (\{[\w.-]+\})/.exec(given)?.[1] ?? (/\s/.test(given) ? null : String(given));
    return `var(--host-${name}${today === null ? '' : `, ${cssValue(name, today, raw, number)}`})`;
  };
  const text = (name, { value, given }) => cssValue(name, value, raw, number)
    .replace(/\{host\.([\w-]+)\}/g, (_, wanted) => host(wanted, given[wanted]));

  // ---- lines: { from, around, layer, name, value, given }, in the order in which the card says them. `from` is where
  // the line is written, and `given` is what the app gives to the card or the piece that it is written on.
  const givenHere = card.fixed['needs-from-host'];
  function* lines(object, from, given = givenHere, around = [], layer = '') {
    for (const id of list(object.layerStyle ?? [])) {
      const style = recipes.lib.get(id);
      yield* lines(style.look ?? style.styles, id, style.look ? given : style['needs-from-host'], around, layer);
    }
    for (const [name, value] of Object.entries(object)) {
      if (NOT_CSS.includes(name)) continue;
      if (name.startsWith('@')) yield* lines(value, from, given, [...around, name], layer);
      else if (name === BEFORE) yield* lines(value, from, given, around, name);
      else yield { from, around, layer, name, value, given };
    }
  }

  // ---- the sheet: rule blocks in order. Neighbours with the same selector are one block.
  const sheet = [];
  const put = (selector, line, around = []) => {
    // `selector` is one selector or a list of them. A layer goes on each one.
    // An open line counts also when a later line beats it.
    if (/\bundecided\b/.test(line.value)) model.sayOpen(line.from, [...(line.around ?? []), line.layer, line.name].filter(Boolean).join(' '));
    const where = [...around, ...(line.around ?? [])];
    const whole = [selector].flat().map((one) => one + (line.layer ?? '')).join(',\n');
    let block = sheet.at(-1);
    if (!block || block.selector !== whole || block.around.join() !== where.join()) {
      block = { selector: whole, around: where, lines: new Map() };
      sheet.push(block);
    }
    block.lines.delete(line.name);
    block.lines.set(line.name, line);
  };
  const written = (name, value) => ({ from: 'defaults', around: [], layer: '', name, value, given: givenHere });

  // ---- selectors
  // The mouse, the keyboard and the switch of a card with a text field are the ones of that field. WebKit does not paint
  // again for an :is() inside :has(), so there the states are a list.
  const here = (...states) => {
    if (field) return `:has(${states.map((state) => `.${field.className}${state}`).join(', ')})`;
    return states.length > 1 ? `:is(${states.join(', ')})` : states[0];
  };
  const off = here(field || element === 'button' ? ':disabled' : '[data-disabled]');
  const test = ({ kind, name, value }) => {
    if (kind === 'pointed') return `${here(POINTED[name], `[data-state="${name}"]`)}${name === 'focus' ? '' : `:not(${off})`}`;
    if (kind === 'code') return `[data-${kebab(name)}]`;
    if (typeof value !== 'boolean') return `[data-${kebab(name)}=${JSON.stringify(String(value))}]`;
    const own = name === 'disabled' ? off : `[data-${kebab(name)}]`;
    return value ? own : `:not(${own})`;
  };
  // One part, under conditions on the card and on the copy that the part is in.
  const select = (part, groups = [], copy = []) => {
    const own = `.${part.className}`.repeat(part.target ? 2 : 1);
    const self = part.name === 'root' ? groups.filter(Boolean) : copy.filter(({ part: name }) => name === part.name).map(({ name }) => `[data-${name}]`);
    const outer = part.name === 'root' ? [] : [
      ...(groups.some(Boolean) ? [`.${className}${groups.join('')}`] : []),
      ...copy.filter(({ part: name }) => name !== part.name).map(({ part: name, name: at }) => `.${parts.get(name).className}[data-${at}]`),
    ];
    return `${outer.length ? `:where(${outer.join(' ')}) ` : ''}${own}${self.map((one) => `:where(${one})`).join('')}${part.layer ?? ''}`;
  };

  // ---- the looks of the states, on a root that has the lines `onRoot`. Each look sets every line that a look in its row can set.
  // What a line is when no look sets it. When a short name on the part covers it, that whole family comes back.
  const without = (name, from, state) => {
    const short = [...from.keys()].find((key) => sets(key, name));
    const family = [...from.values()].filter((line) => line.name === name || sets(name, line.name)
      || (short && (line.name === short || sets(short, line.name))));
    return short || from.has(name) ? family : [name === 'cursor' && element === 'button' ? cursor(state) : written(name, 'unset'), ...family];
  };
  const putStates = (states, onRoot) => {
    const base = Object.fromEntries(['', BEFORE].map((layer) => {
      const found = new Map();
      for (const line of onRoot.filter((one) => one.layer === layer)) {
        // A line that says the name again also beats the conditions of the one before it.
        if (!line.around.length) { found.delete(line.name); found.set(line.name, { ...line, conditions: [] }); }
        else found.get(line.name)?.conditions.push(line);
      }
      return [layer, found];
    }));
    const propRows = states.map(({ row }) => row).filter((row) => Object.hasOwn(model.props, row));
    for (const { row, looks } of states) {
      // A row named after a prop is used when the prop is true, whatever the variant is.
      const later = propRows.slice(propRows.indexOf(row) + 1);
      const choice = Object.entries(model.props).find(([, prop]) => Array.isArray(prop.enum) && prop.enum.includes(row))?.[0];
      const rowTest = row && [propRows.includes(row) ? test({ name: row, value: true }) : test({ name: choice, value: row }),
        ...later.map((other) => test({ name: other, value: false }))].join('');
      const said = looks.map(({ state, look }) => ({ state, all: [...lines(look, place(`states ${row} ${state}`.replace('  ', ' ')))] }));
      for (const { state, all } of said) {
        const [when] = model.conditions({ state });
        const selector = select(root, [rowTest, when && test(when)]);
        for (const layer of ['', BEFORE]) {
          const names = new Set(said.flatMap((other) => other.all.filter((line) => line.layer === layer).map((line) => line.name)));
          const mine = all.filter((line) => line.layer === layer);
          const from = base[layer];
          const plain = mine.filter(({ around }) => !around.length);
          // A layer that this look does not have, and that the part does not have, is not there.
          if (layer && names.size && !mine.length && !from.size) { put(selector, { ...written('content', 'none'), layer }); continue; }
          const set = (name) => plain.some((line) => line.name === name || sets(line.name, name));
          const back = [...names].filter((name) => !set(name)).flatMap((name) => without(name, from, state));
          for (const line of [...back.map((one) => ({ ...one, layer })), ...plain]) put(selector, line);
          // A line that comes back brings its conditions, such as the solid fill for a browser that cannot blur.
          const conditions = back.flatMap((line) => line.conditions ?? []);
          for (const line of onRoot) if (conditions.includes(line)) put(selector, line);
        }
        for (const line of all.filter(({ around }) => around.length)) put(selector, line);
      }
    }
  };

  // ---- 1. the defaults, 2. the part
  const own = [...parts.values()].filter(({ target, layer }) => !target && !layer);
  const root = parts.get('root');
  if (model.space) {
    put(`.${className}--space`, written('container-type', 'inline-size'));
    put(`.${className}--space`, written('container-name', className));
    // The space is what the app gives, not what the card needs: in a row, this element would be 0 wide.
    put(`.${className}--space`, written('width', '100%'));
  }
  // Nothing of the browser's own button or text field is left (README, "What the values mean"). The cursor is the one in
  // defaults.yaml.
  const cursor = (state) => written('cursor', state === 'disabled' ? 'not-allowed' : 'pointer');
  for (const part of own) {
    const kind = part === root ? element : elementOf(model.roleOf(part.name));
    if (!['button', 'input'].includes(kind)) continue;
    put(select(part), written('all', 'unset'));
    put(select(part), kind === 'input' ? written('cursor', 'auto') : cursor());
    put(`${select(part)}:where(:disabled)`, cursor('disabled'));
  }
  const everyPart = own.map((part) => select(part));
  // Each group on its own: two groups can have a block with the same name.
  const linesOf = (...groups) => groups.flatMap((group) => [...lines(group ?? {}, 'defaults')]);
  const boxLines = linesOf(defaults.surface, defaults.spacing);
  const textLines = linesOf(defaults.text);
  for (const line of boxLines) put(everyPart, line);
  for (const line of textLines) put(select(root), line);
  // The look of a card that names none is a default too, with the looks of its states. So each line of the card beats it.
  const lookLines = model.look.groups.flatMap((group) => [...lines(group, 'defaults')]);
  for (const line of lookLines) put(select(root), line);
  const defaultLines = [...textLines, ...boxLines, ...lookLines];
  putStates(model.look.states, defaultLines);
  for (const part of parts.values()) for (const line of lines(part.object, place(part.name))) put(select(part), line);

  // ---- 3. the look of the state
  putStates(model.states, [...defaultLines, ...lines(root.object, place('root'))]);

  // ---- 4. the rules, from top to bottom
  for (const { id, when, lines: changed } of model.rules) {
    const around = when.filter(({ kind }) => kind === 'container').map(({ space }) => (
      `@container ${className} ${Object.entries(space).map(([edge, size]) => `(${edge}-width: ${cssValue(`${edge}-width`, size, asNumber(`rule ${id}`))})`).join(' and ')}`));
    const copy = when.filter(({ kind }) => kind === 'copy');
    const onCard = when.filter(({ kind }) => kind !== 'copy' && kind !== 'container').map(test).join('');
    for (const [name, object] of changed) {
      const part = parts.get(name);
      const selector = select(part, [onCard], copy);
      for (const line of lines(object, place(`rule ${id}: ${name}`))) put(selector, line, around);
      // A slot that gets nothing when there is less space: the part inside the other card is hidden.
      if (!around.length || !part.target) continue;
      for (const [slot, value] of Object.entries(object.slots ?? {})) {
        if (value === 'none') put(`${selector} :where(.${classOf(part.target, platform)}__${kebab(goneWith(part.target, slot))})`, written('display', 'none'), around);
      }
    }
  }
  // A part that code hides is hidden, whatever its display is.
  const hidden = own.map((part) => `.${part.className}:where([hidden])`).join(',\n');
  put(hidden, written('display', 'none'));

  // ---- the text
  const print = ({ selector, around, lines: body }) => {
    const inside = [...body.values()].map((line) => `  ${line.name}: ${text(line.name, line)};`);
    let block = [`${selector} {`, ...inside, '}'];
    for (const condition of [...around].reverse()) block = [`${condition} {`, ...block.map((line) => `  ${line}`), '}'];
    return block.join('\n');
  };
  const printed = sheet.map(print);
  const given = usedSettings.size ? settings.names.map((setting) => [
    `.${className}:where([data-host="${setting}"]) {`,
    ...[...usedSettings].map((name) => `  --host-${name}: ${cssValue(name, settings.maps[name][setting], raw, number)};`), '}'].join('\n')) : [];
  return {
    css: `/* Written by the engine from recipes/${card.id}.yaml. Do not edit it: change the card. */\n${[...given, ...printed].join('\n')}\n`,
    used,
  };
}
