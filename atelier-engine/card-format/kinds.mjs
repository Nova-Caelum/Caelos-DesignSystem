// What kind each line of a card, a shared piece, a look and the defaults is. A node of another kind gives one finding, and the rules go on without it.
// An empty node is not judged here: it has one fault, and the empty-value rule names it.
import { blank, get } from './document.mjs';

export const KIND_NAMES = { map: 'a map', list: 'a list', value: 'one value' };

const of = (kinds, inside = {}) => ({ kinds, ...inside });
const value = of(['value']);
const map = (lines) => of(['map'], { lines: new Map(Object.entries(lines)) });
const mapOf = (each) => of(['map'], { each });
const listOf = (each) => of(['list'], { each });
// `none` is judged by the rule that reads the line.
const noneOrMapOf = (each) => of(['map'], { each, none: true });

const slot = map({ part: value, accepts: listOf(value), min: value, max: value });
const prop = map({ enum: of(['value', 'list'], { each: value }), type: value, default: value, required: value });

// One line of a part. `css` says which names are CSS names.
const partLine = (css) => (name) => {
  if (name === 'contains') return listOf(value);
  if (name === 'component' || name === 'textContent') return value;
  if (name === 'layerStyle') return of(['value', 'list'], { each: value });
  if (name === 'slots') return mapOf(of(['value', 'list'], { each: of(['value', 'map']) }));
  if (name === 'props') return mapOf(value);
  if (name === 'when') return mapOf(of(['value', 'map']));
  // A CSS field holds one link, one shape or one word. Inside a shape belongs to the shapes rules.
  if (css.has(name)) return of(['value', 'map'], { shapeOnly: true });
  return undefined;
};

// `oneRow` says that `states` is one row of looks, and not rows of them.
const cardShape = (css, oneRow) => {
  const part = of(['map'], { pick: partLine(css) });
  const look = of(['map'], { pick: (line) => (line === 'layerStyle' ? value : partLine(css)(line)) });
  const row = of(['map'], { pick: (name) => (name === 'precedence' ? listOf(value) : look) });
  const when = map({ state: value, first: value, last: value, container: map({ min: value, max: value }) });
  const rule = of(['map'], { pick: (name) => (name === 'id' ? value : name === 'when' ? when : part) });
  return map({
    id: value, isVariantOf: value, description: value, tier: value, platform: value, lifecycle: value,
    slots: noneOrMapOf(slot),
    props: noneOrMapOf(prop),
    fixed: map({
      anatomy: mapOf(part),
      states: oneRow ? row : mapOf(row),
      rules: listOf(rule),
      behavior: mapOf(of(['value', 'map'])),
      accessibility: mapOf(of(['value', 'map'])),
      'needs-from-host': mapOf(of(['value', 'map'])),
    }),
  });
};

// The lines of a look, of the `styles` of a piece, and of a group of the defaults. A name that is no CSS name has its
// own rule, and so has a `::before`, `@media` or `@supports` that is not a map.
const lines = (css) => {
  const shape = of(['map'], {
    pick: (name, item) => {
      if (name === 'layerStyle') return of(['value', 'list'], { each: value });
      if (css.has(name)) return of(['value', 'map'], { shapeOnly: true });
      return item.kind === 'map' ? shape : undefined;
    },
  });
  return shape;
};

const pieceShape = (css) => of(['map'], {
  pick: (name, item) => {
    if (name === 'styles') return lines(css);
    if (name === 'needs-from-host') return mapOf(of(['value', 'map']));
    return ['id', 'description', 'tier'].includes(name) ? value : undefined;
  },
});

// `motion` is left open, or holds CSS lines. `rules` is a list. Each other heading holds a map.
const defaultsShape = (css) => {
  const group = lines(css);
  const states = of(['map'], { pick: (name) => (name === 'precedence' ? listOf(value) : mapOf(value)) });
  const rule = of(['map'], { pick: (name) => (name === 'id' ? value : name === 'when' ? mapOf(value) : group) });
  return of(['map'], {
    pick: (name, item) => {
      if (name === 'rules') return listOf(rule);
      if (name === 'motion') return item.value === 'undecided' ? value : of(['map'], { pick: group.pick, wanted: 'undecided or a map of CSS lines' });
      if (name === 'states') return states;
      return name === 'behavior' ? mapOf(of(['value', 'map'])) : group;
    },
  });
};

function judgeKinds(root, rootShape, report) {
  const judge = (node, shape) => {
    if (!shape || blank(node)) return;
    if (shape.none && node.kind === 'value' && node.value === 'none') return;
    const name = node.steps.join(' > ') || 'the card';
    if (!shape.kinds.includes(node.kind) || (shape.shapeOnly && node.kind === 'map' && !node.entries.has('shape'))) {
      const wanted = shape.wanted ?? (shape.shapeOnly ? 'one link, one shape or one word'
        : [...shape.kinds.map((kind) => KIND_NAMES[kind]), ...(shape.none ? ['none'] : [])].join(' or '));
      report('wrong-kind', node.steps, `${name} is ${KIND_NAMES[node.kind]}, and another kind belongs here.`, `Write ${wanted} here.`);
      return;
    }
    if (shape.shapeOnly) return;
    if (node.kind === 'list') node.items.forEach((item) => judge(item, shape.each));
    else if (node.kind === 'map') {
      for (const [key, item] of node.entries) {
        judge(item, shape.lines ? shape.lines.get(key) : shape.pick ? shape.pick(key, item) : shape.each);
      }
    }
  };
  judge(root, rootShape);
}

export const checkKinds = (root, css, report) => judgeKinds(root, cardShape(css, Boolean(get(get(get(root, 'fixed'), 'states'), 'default'))), report);
export const checkPieceKinds = (root, css, report) => judgeKinds(root, pieceShape(css), report);
export const checkLookKinds = (look, css, report) => judgeKinds(look, lines(css), report);
export const checkDefaultsKinds = (root, css, report) => judgeKinds(root, defaultsShape(css), report);
