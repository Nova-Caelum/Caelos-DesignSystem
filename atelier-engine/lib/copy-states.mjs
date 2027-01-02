// These are the supported words in the precedence order of recipes/defaults.yaml.
const precedence = ['disabled', 'selected'];
// The word of each attribute, as the cards write it: aria-pressed is selected on the Answer Button, which Daniel signed.
// An attribute with no word cannot name a state. `also` is another attribute that says the same thing.
const attributes = {
  disabled: { word: 'disabled', also: 'aria-disabled' },
  'aria-disabled': { word: 'disabled', also: 'disabled', data: 'data-disabled' },
  'aria-current': { word: 'selected', data: 'data-current' },
  'aria-selected': { word: 'selected', data: 'data-selected' },
  'aria-pressed': { word: 'selected', data: 'data-pressed' },
  'aria-checked': {},
  'aria-expanded': {},
};
const rules = Object.entries(attributes);
export const copyAttributes = rules.flatMap(([name, rule]) => rule.data ? [name, rule.data] : [name]);
const declares = (declarations, name) => declarations.includes(name) || declarations.includes(attributes[name].also);

// Whether an attribute says that the copy is in its state. An empty aria-current means false (WAI-ARIA 1.2).
function isOn(attribute, value) {
  if (value === undefined || value === null) return false;
  if (attribute === 'disabled') return true;
  const text = value.toLowerCase();
  if (attribute === 'aria-current') return text !== '' && text !== 'false';
  return attribute.startsWith('data-') ? text !== 'false' : ['true', 'mixed'].includes(text);
}

export function declaredCopyStates(declarations = []) {
  return precedence.filter(word => rules.some(([name, rule]) =>
    name.startsWith('aria-') && rule.word === word && declarations.includes(name)));
}

// The states that a copy shows. An attribute names no state when it has no word, when the need does not declare it, or
// when it is half on ("mixed").
export function copyEvidence(values, declarations = []) {
  const words = new Set();
  const evidence = [];
  const unnamed = [];
  for (const [name, { word, data }] of rules) {
    const declared = declares(declarations, name);
    for (const attribute of data && declared ? [name, data] : [name]) {
      const value = values[attribute];
      if (!isOn(attribute, value)) continue;
      if (word && declared && value.toLowerCase() !== 'mixed') {
        evidence.push(attribute);
        words.add(word);
      } else unnamed.push(attribute);
    }
  }
  return { as: precedence.filter(word => words.has(word)), evidence, unnamed };
}

// Why an attribute names no state, for the message of a stop.
export function unnamedReason(attribute, { id, states }) {
  const rule = attributes[attribute];
  if (rule && !rule.word) return `the card format has no word for ${attribute}`;
  if (rule && !declares(states, attribute)) return `${attribute} is not in the states of the need ${JSON.stringify(id)}`;
  return `the card format has no word for ${attribute}="mixed"`;
}

const boxTolerance = 0.5;

function widthsDiffer(first, other) {
  return Math.abs(first.box[0] - other.box[0]) > boxTolerance || first.style.width !== other.style.width;
}

function firstDifference(first, other) {
  if (first.disabled !== other.disabled) return ['disabled', first.disabled, other.disabled];
  if (first.visible !== other.visible) return ['visible', first.visible, other.visible];
  const sameText = first.text === other.text;
  if (sameText && Math.abs(first.box[0] - other.box[0]) > boxTolerance) {
    return ['box width', first.box[0], other.box[0]];
  }
  if (Math.abs(first.box[1] - other.box[1]) > boxTolerance) return ['box height', first.box[1], other.box[1]];
  for (const [property, value] of Object.entries(first.style)) {
    if ((property !== 'width' || sameText) && value !== other.style[property]) {
      return [property, value, other.style[property]];
    }
  }
}

// How two copies differ, and which attributes that name no state could be the cause.
function differenceOf(first, copy) {
  const difference = firstDifference(first.measurement, copy.measurement);
  if (!difference) return;
  const [property, firstValue, otherValue] = difference;
  const unnamed = [...new Set([...first.unnamed, ...copy.unnamed])].filter(attribute =>
    first.unnamed.includes(attribute) !== copy.unnamed.includes(attribute)
    || first.attributes?.[attribute] !== copy.attributes?.[attribute]);
  return { first: first.number, copy: copy.number, property, firstValue, otherValue, unnamed };
}

function contentWidths(samples) {
  const first = samples[0].measurement;
  const differentText = samples.find(sample => sample.measurement.text !== first.text)?.measurement;
  if (!differentText) return;
  if (samples.some(({ measurement }) => widthsDiffer(
    measurement.text === first.text ? differentText : first, measurement,
  ))) return samples.map(({ measurement }) => measurement.box[0]);
}

export function groupCopies(samples, { scoped = false } = {}) {
  const groups = new Map();
  for (const [index, sample] of samples.entries()) {
    const copy = { ...sample, number: index + 1 };
    const key = copy.as.join('+');
    if (!groups.has(key)) groups.set(key, []);
    for (const other of groups.get(key)) {
      const difference = differenceOf(other, copy);
      if (difference) return { difference };
    }
    groups.get(key).push(copy);
  }
  const ordered = [...groups.values()];
  let withGroups = scoped;
  for (const [index, group] of ordered.entries()) for (const other of ordered.slice(index + 1)) {
    const differences = group.flatMap(copy => other.map(item => differenceOf(copy, item))).filter(Boolean);
    if (!differences.length) continue;
    // A state explains the look when two copies differ in nothing else. Without such a pair, an attribute that names no
    // state could be the cause.
    if (differences.every(({ unnamed }) => unnamed.length)) return { difference: differences[0] };
    withGroups = true;
  }
  const representative = withGroups ? (groups.get('') ?? ordered[0])[0] : samples[0];
  const observation = { ...representative.measurement };
  if (samples.length > 1 || withGroups) observation.instances = samples.length;
  if (withGroups) {
    observation.copies = ordered.filter(([first]) => first.as.length).map(group => ({
      as: group[0].as, evidence: [...new Set(group.flatMap(copy => copy.evidence))], instances: group.length,
      ...group[0].measurement,
    }));
    const unnamed = copyAttributes.filter(attribute => samples.some(sample => sample.unnamed.includes(attribute)));
    if (unnamed.length) observation.unnamed = unnamed;
  }
  const widths = contentWidths(samples);
  if (widths) observation.widths = widths;
  return { observation };
}
