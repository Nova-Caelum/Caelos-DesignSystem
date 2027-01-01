// The lines of looks, shared pieces and the defaults, and the two rules that hold for every document.
import { PLATFORMS } from '../lib/catalog-platform.mjs';
import { isLineGroup } from '../lib/recipe-data.mjs';
import { blank, entries, get, listed, names, nearest, scalar, show } from './document.mjs';

export const PIECE = ['id', 'description', 'tier', 'styles', 'needs-from-host'];
const PIECE_NEEDS = ['id', 'description', 'tier', 'styles'];
export const BEFORE = '::before';

// The CSS names of a look, of the `styles` of a piece, and of a look in a state of a card.
export function lookLines(node, context, report) {
  if (node?.kind !== 'map') return;
  for (const [name, item] of node.entries) {
    if (name === BEFORE || name.startsWith('@media (') || name.startsWith('@supports ')) {
      if (item.kind === 'map') lookLines(item, context, report);
      else if (!blank(item)) report('wrong-kind', item.steps, `${name} is not a map.`, 'Write the CSS lines under it.');
    } else if (name === 'layerStyle') {
      for (const look of item.kind === 'list' ? item.items : [item]) if (look.kind !== 'empty') context.look(report, look, look.steps);
    } else if (context.css && !context.css.has(name)) {
      report('not-a-css-name', item.steps, `"${name}" is not a CSS name.`, `${nearest(name, context.css)}Use a CSS name, or take the line out.`);
    }
  }
}

// An empty value is a mistake. `{}` on a part is not empty, and no value on a part has its own finding.
export function emptyValues(node, report) {
  const walk = (at) => {
    const { steps } = at;
    const isPart = steps.length === 3 && steps[0] === 'fixed' && steps[1] === 'anatomy';
    if (blank(at)) {
      if (!(isPart && at.kind === 'empty')) report('empty-value', steps, `${steps.join(' > ') || 'The file'} is empty.`, 'Write a value, or none.');
    } else if (at.kind === 'list') at.items.forEach(walk);
    else if (at.kind === 'map') at.entries.forEach(walk);
  };
  walk(node);
}

// `undecided` is for motion only: a CSS field that has the word in field-words.yaml, and the `motion` line of the
// defaults. The `platform` line has its own rule, and the slots of a shape have theirs.
export function undecided(node, { css, openFields }, report, openLine) {
  if (!css || !openFields) return;
  const walk = (at, field) => {
    const { steps } = at;
    if (at.kind === 'list') at.items.forEach((item) => walk(item, field));
    else if (at.kind === 'map') {
      if (field && at.entries.has('shape')) return;
      for (const [name, item] of at.entries) walk(item, css.has(name) ? name : field);
    } else if (at.value === 'undecided' && !openFields.has(field) && !['platform', openLine].includes(steps.join())) {
      report('undecided-outside-motion', steps, `${steps.join(' > ')} is left open.`, 'Only motion can be left open. Ask Daniel for the value.');
    }
  };
  walk(node, null);
}

export function checkPiece(root, context, report) {
  for (const name of root.entries.keys()) {
    if (!PIECE.includes(name)) report('piece-line-unknown', [name], `"${name}" is not a line of a shared piece.`, `${nearest(name, PIECE)}A shared piece has: ${PIECE.join(', ')}.`);
  }
  for (const name of PIECE_NEEDS) if (!root.entries.has(name)) report('piece-line-missing', [name], `The shared piece has no "${name}" line.`, `Add the "${name}" line.`);
  lookLines(get(root, 'styles'), context, report);
}

export function checkLook(look, context, report) {
  // A look that is no map has its finding from its kind, or as an empty value.
  if (look.kind !== 'map') return;
  if (!look.entries.has('color')) report('look-no-color', [...look.steps, 'color'], `The look ${look.steps.join(' > ')} does not say its colour.`, 'Add the "color" line.');
  lookLines(look, context, report);
}

// The platforms that a rule can ask for. `shared` is no platform to ask for: it is the line without a rule.
const ASKED = PLATFORMS.filter((name) => name !== 'shared');

// The defaults have no props and no states, so a rule of theirs can ask one thing: the platform of the card.
export function checkDefaults(root, context, report) {
  // Each group says which platform it is for.
  for (const [heading, group] of entries(root)) {
    if (!isLineGroup(heading) || group.kind !== 'map') continue;
    const mark = get(group, 'platform');
    if (!mark) report('platform', group.steps, `The group "${heading}" has no "platform" line.`, `Add the "platform" line with one of: ${PLATFORMS.join(', ')}.`);
    else if (!blank(mark) && !PLATFORMS.includes(scalar(mark))) {
      report('platform', mark.steps, `"${show(mark)}" is not a platform.`, `${nearest(show(mark), PLATFORMS)}Write one of: ${PLATFORMS.join(', ')}.`);
    }
  }
  for (const rule of listed(get(root, 'rules'))) {
    const id = show(get(rule, 'id'));
    const when = names(get(rule, 'when'));
    const platform = when?.get('platform');
    // An empty platform has its own finding.
    if (!when || [...when.keys()].join() !== 'platform' || (!blank(platform) && !ASKED.includes(String(scalar(platform))))) {
      report('defaults-rule-when', [...rule.steps, 'when'], `Rule "${id}" does not ask only for the platform.`, `Write "when: { platform: ... }" with one of: ${ASKED.join(', ')}.`);
    }
    if (rule.kind !== 'map') continue;
    for (const [group, lines] of rule.entries) {
      if (group === 'id' || group === 'when') continue;
      const own = isLineGroup(group) ? get(root, group) : undefined;
      // A heading that cannot be read has its own finding, and then its lines are not known.
      if (own && own.kind !== 'map') continue;
      if (lines.kind !== 'map') {
        report('defaults-rule-line', lines.steps, `Rule "${id}" changes "${group}", which is not lines of the defaults.`, 'Change only lines that the defaults have.');
        continue;
      }
      const [only, asked] = [get(own, 'platform'), platform].map(scalar);
      if (ASKED.includes(only) && ASKED.includes(asked) && only !== asked) {
        report('defaults-rule-line', lines.steps, `Rule "${id}" is for ${asked}, and the group "${group}" is only for ${only}.`, 'Change only lines that the defaults have.');
        continue;
      }
      const known = new Map(own && lineNames(own, group, context.css));
      for (const [line, steps] of lineNames(lines, group, context.css)) {
        // The platform of a group is no line that a rule changes.
        if (!known.has(line) || line === `${group} > platform`) report('defaults-rule-line', steps, `Rule "${id}" changes "${line.replaceAll(' > ', ' ')}", which is not a line of the defaults.`, 'Change only lines that the defaults have.');
      }
    }
  }
}

// The name of every line in a look, a piece or the defaults, as pieces.yaml writes it, with its steps in the file.
// A shape block in a CSS field is one line.
function* lineNames(node, prefix, css) {
  for (const [name, item] of node.entries) {
    const line = prefix ? `${prefix} > ${name}` : name;
    const block = item.kind === 'map' && item.entries.has('shape') && css?.has(name);
    if (item.kind === 'map' && item.entries.size && !block) yield* lineNames(item, line, css);
    else yield [line, item.steps];
  }
}

// pieces.yaml names each line of the pieces, the looks and the defaults. `lists` is the map under `pieces`.
export function listedLines({ id, node, prefix = '' }, { lists, css }, report) {
  if (node.kind !== 'map') return;
  const entry = lists.get(id);
  if (!entry) {
    report('pieces-entry-missing', node.steps, `pieces.yaml has no lines for ${id}.`, `Add "${id}" with its lines to pieces.yaml.`);
    return;
  }
  const approved = new Set(entry.items.map((item) => String(scalar(item))));
  const now = new Map(lineNames(node, prefix, css));
  for (const line of approved) {
    if (now.has(line)) continue;
    const inFile = line.split(' > ').slice(prefix ? 1 : 0);
    const steps = [...node.steps, ...inFile];
    report('pieces-line-gone', steps, `The line "${line}" of ${id} is gone, and pieces.yaml still names it.`, 'Put the line back, or take it out of pieces.yaml too.');
  }
  for (const [line, steps] of now) {
    if (!approved.has(line)) report('pieces-line-new', steps, `The line "${line}" of ${id} is not in pieces.yaml.`, `${nearest(line, approved)}Add it to pieces.yaml too, or take it out.`);
  }
}
