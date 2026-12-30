// What kind each line of a card is. A node of another kind gives one finding, and the rules go on without it.
// An empty node is not judged here: the empty-value rule names it.
import { get } from './document.mjs';

const KIND_NAMES = { map: 'a map', list: 'a list', value: 'one value' };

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

export function checkKinds(root, css, report) {
  const judge = (node, shape) => {
    if (!shape || node.kind === 'empty') return;
    if (shape.none && node.kind === 'value' && node.value === 'none') return;
    const name = node.steps.join(' > ') || 'the card';
    if (!shape.kinds.includes(node.kind) || (shape.shapeOnly && node.kind === 'map' && !node.entries.has('shape'))) {
      const wanted = shape.shapeOnly ? 'one link, one shape or one word'
        : [...shape.kinds.map((kind) => KIND_NAMES[kind]), ...(shape.none ? ['none'] : [])].join(' or ');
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
  judge(root, cardShape(css, Boolean(get(get(get(root, 'fixed'), 'states'), 'default'))));
}
