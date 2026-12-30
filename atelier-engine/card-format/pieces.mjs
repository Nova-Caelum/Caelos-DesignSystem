// The lines of looks, shared pieces and the defaults, and the two rules that hold for every document.
import { get, listed, names, nearest, scalar, show } from './document.mjs';

const PIECE = ['id', 'description', 'tier', 'styles', 'needs-from-host'];
const PIECE_NEEDS = ['id', 'description', 'tier', 'styles'];
const GROUPS = ['text', 'surface', 'spacing'];

// The CSS names of a look, of the `styles` of a piece, and of a look in a state of a card.
export function lookLines(node, context, report) {
  if (node?.kind !== 'map') return;
  for (const [name, item] of node.entries) {
    if (name === '::before' || name.startsWith('@media (') || name.startsWith('@supports ')) {
      if (item.kind === 'map') lookLines(item, context, report);
      else if (item.kind !== 'empty') report('wrong-kind', item.steps, `${name} is not a map.`, 'Write the CSS lines under it.');
    } else if (name === 'layerStyle') {
      for (const look of item.kind === 'list' ? item.items : [item]) if (look.kind !== 'empty') context.look(report, look, look.steps);
    } else if (context.css && !context.css.has(name)) {
      report('not-a-css-name', item.steps, `"${name}" is not a CSS name.`, `${nearest(name, context.css)}Use a CSS name, or take the line out.`);
    }
  }
}

// No value, "", only spaces and [] are empty. `{}` on a part is not, and no value on a part has its own finding.
export function emptyValues(node, report) {
  const walk = (at) => {
    const { steps } = at;
    const isPart = steps.length === 3 && steps[0] === 'fixed' && steps[1] === 'anatomy';
    const blank = at.kind === 'empty' || (at.kind === 'value' && typeof at.value === 'string' && !at.value.trim())
      || (at.kind === 'list' && !at.items.length);
    if (blank) {
      if (!(isPart && at.kind === 'empty')) report('empty-value', steps, `${steps.join(' > ') || 'The file'} is empty.`, 'Write a value, or none.');
    } else if (at.kind === 'list') at.items.forEach(walk);
    else if (at.kind === 'map') at.entries.forEach(walk);
  };
  walk(node);
}

// `undecided` is for motion only: a CSS field whose name starts with transition or animation, and the `motion` line
// of the defaults. The `platform` line has its own rule, and the slots of a shape have theirs.
export function undecided(node, { css, defaults = false }, report) {
  if (!css) return;
  const walk = (at, field) => {
    const { steps } = at;
    if (at.kind === 'list') at.items.forEach((item) => walk(item, field));
    else if (at.kind === 'map') {
      if (field && at.entries.has('shape')) return;
      for (const [name, item] of at.entries) walk(item, css?.has(name) ? name : field);
    } else if (at.value === 'undecided' && !/^(transition|animation)/.test(field ?? '') && steps.join() !== 'platform'
      && !(defaults && steps.join() === 'motion')) {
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
  const styles = get(root, 'styles');
  if (styles && styles.kind !== 'map' && styles.kind !== 'empty') report('wrong-kind', ['styles'], 'styles is not a map.', 'Write CSS lines here.');
  lookLines(styles, context, report);
}

export function checkLook(look, context, report) {
  if (look.kind !== 'map') {
    report('wrong-kind', look.steps, `The look ${look.steps.join(' > ')} is not a map.`, 'Write CSS lines here.');
    return;
  }
  if (!look.entries.has('color')) report('look-no-color', [...look.steps, 'color'], `The look ${look.steps.join(' > ')} does not say its colour.`, 'Add the "color" line.');
  lookLines(look, context, report);
}

// The defaults have no props and no states, so a rule of theirs can ask one thing: the platform of the card.
export function checkDefaults(root, context, report) {
  const rules = get(root, 'rules');
  if (rules && rules.kind !== 'list' && rules.kind !== 'empty') report('wrong-kind', ['rules'], 'rules is not a list.', 'Write a list of rules.');
  for (const rule of listed(rules)) {
    const id = show(get(rule, 'id'));
    const when = names(get(rule, 'when'));
    const platform = String(scalar(when?.get('platform')));
    if (!when || [...when.keys()].join() !== 'platform' || !['mobile', 'desktop'].includes(platform)) {
      report('defaults-rule-when', [...rule.steps, 'when'], `Rule "${id}" does not say "when: { platform: mobile }" or "desktop".`, 'A rule of the defaults asks the platform, and nothing else.');
    }
    if (rule.kind !== 'map') continue;
    for (const [group, lines] of rule.entries) {
      if (group === 'id' || group === 'when') continue;
      if (lines.kind !== 'map') {
        report('defaults-rule-line', lines.steps, `Rule "${id}" changes "${group}", which is not lines of the defaults.`, 'Change only lines that the defaults have.');
        continue;
      }
      for (const [name, item] of lines.entries) {
        if (!GROUPS.includes(group) || !names(get(root, group))?.has(name)) report('defaults-rule-line', item.steps, `Rule "${id}" changes "${group} ${name}", which is not a line of the defaults.`, 'Change only lines that the defaults have.');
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
export function listedLines({ id, node, prefix = '' }, { lists, css, inList }, report) {
  if (node.kind !== 'map') return;
  const entry = lists.get(id);
  if (!entry) {
    report('pieces-entry-missing', node.steps, `pieces.yaml has no lines for ${id}.`, `Add "${id}" with its lines to pieces.yaml.`);
    return;
  }
  // An entry that cannot be read is named in pieces.yaml, and no line is compared with it.
  const unread = entry.kind !== 'list' ? entry : entry.items.find((item) => typeof scalar(item) !== 'string');
  if (unread) {
    inList(unread.steps, `An entry under "${id}" is not the name of a line.`);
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
