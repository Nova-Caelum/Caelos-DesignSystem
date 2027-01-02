// These are the supported words in the precedence order of recipes/defaults.yaml.
const precedence = ['disabled', 'selected'];
const attributes = {
  disabled: { word: 'disabled', presence: true },
  'aria-disabled': { word: 'disabled', data: 'data-disabled' },
  'aria-current': { word: 'selected', data: 'data-current', presence: true },
  'aria-selected': { word: 'selected', data: 'data-selected' },
  'aria-pressed': { word: 'selected', data: 'data-pressed' },
  'aria-checked': { word: null },
  'aria-expanded': { word: null },
};
const rules = Object.entries(attributes);
export const copyAttributes = rules.flatMap(([name, rule]) => rule.data ? [name, rule.data] : [name]);

export function declaredCopyStates(declarations = []) {
  return precedence.filter(word => rules.some(([name, rule]) =>
    name.startsWith('aria-') && rule.word === word && declarations.includes(name)));
}

export function copyEvidence(values, declarations = []) {
  const words = new Set();
  const evidence = [];
  const unsupported = [];
  for (const [name, rule] of rules) {
    const names = rule.data && declarations.includes(name) ? [name, rule.data] : [name];
    for (const attribute of names) {
      const value = values[attribute]?.toLowerCase();
      if (value === undefined) continue;
      const native = name === 'disabled';
      if (!native && (value === 'mixed' || (!rule.word && value === 'true'))) {
        unsupported.push(attribute);
      } else if (native || (rule.presence || attribute !== name ? value !== 'false' : value === 'true')) {
        words.add(rule.word);
        evidence.push(attribute);
      }
    }
  }
  return { as: precedence.filter(word => words.has(word)), evidence, unsupported };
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

// How two copies differ, and which attributes without a word could be the cause.
function differenceOf(first, copy) {
  const difference = firstDifference(first.measurement, copy.measurement);
  if (!difference) return;
  const [property, firstValue, otherValue] = difference;
  const unsupported = [...new Set([...first.unsupported, ...copy.unsupported])].filter(attribute =>
    first.unsupported.includes(attribute) !== copy.unsupported.includes(attribute)
    || first.attributes?.[attribute] !== copy.attributes?.[attribute]);
  return { first: first.number, copy: copy.number, property, firstValue, otherValue, unsupported };
}

function groupsDiffer(first, other) {
  if (firstDifference(first.first.measurement, other.first.measurement)) return true;
  for (const [text, a] of first.byText) {
    const b = other.byText.get(text);
    if (b && widthsDiffer(a.measurement, b.measurement)) return true;
  }
  return false;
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
    if (!groups.has(key)) groups.set(key, { first: copy, byText: new Map(), evidence: new Set(), instances: 0 });
    const group = groups.get(key);
    const text = copy.measurement.text;
    for (const first of new Set([group.first, group.byText.get(text)].filter(Boolean))) {
      const difference = differenceOf(first, copy);
      if (difference) return { difference };
    }
    if (!group.byText.has(text)) group.byText.set(text, copy);
    for (const attribute of copy.evidence) group.evidence.add(attribute);
    group.instances += 1;
  }
  const ordered = [...groups.values()];
  // A state explains the look of its group only when no attribute without a word could explain it too.
  for (const [index, group] of ordered.entries()) for (const other of ordered.slice(index + 1)) {
    const difference = differenceOf(group.first, other.first);
    if (difference?.unsupported.length) return { difference };
  }
  const withGroups = scoped || ordered.some((group, index) =>
    ordered.slice(index + 1).some(other => groupsDiffer(group, other)));
  const representative = withGroups ? (groups.get('') ?? ordered[0]).first : samples[0];
  const observation = { ...representative.measurement };
  if (samples.length > 1 || withGroups) observation.instances = samples.length;
  if (withGroups) {
    observation.copies = ordered.filter(group => group.first.as.length).map(group => ({
      as: group.first.as, evidence: [...group.evidence], instances: group.instances,
      ...group.first.measurement,
    }));
  }
  const widths = contentWidths(samples);
  if (widths) observation.widths = widths;
  return { observation };
}
