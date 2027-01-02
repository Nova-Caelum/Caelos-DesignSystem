import assert from 'node:assert/strict';
import test from 'node:test';

import { copyEvidence, declaredCopyStates, groupCopies, unnamedReason } from '../atelier-engine/lib/copy-states.mjs';

const declared = ['aria-current', 'aria-selected', 'aria-pressed', 'aria-disabled'];

test('copy evidence retains both card words in precedence order and reports actual attributes', () => {
  const result = copyEvidence({
    'aria-current': 'page', 'aria-selected': 'true', 'aria-pressed': 'true',
    'aria-disabled': 'true', disabled: '', 'aria-checked': 'true', 'aria-expanded': 'true',
  }, declared);
  assert.deepEqual(result, {
    as: ['disabled', 'selected'],
    evidence: ['disabled', 'aria-disabled', 'aria-current', 'aria-selected', 'aria-pressed'],
    unnamed: ['aria-checked', 'aria-expanded'],
  });
});

test('mixed names no state and data attributes require a matching declaration', () => {
  const attributes = {
    'aria-pressed': 'mixed', 'aria-current': 'false', 'aria-selected': 'false', 'aria-disabled': 'false',
    'data-current': '', 'data-selected': 'true', 'data-pressed': 'mixed', 'data-disabled': 'false',
  };
  assert.deepEqual(copyEvidence(attributes, []), { as: [], evidence: [], unnamed: ['aria-pressed'] });
  assert.deepEqual(copyEvidence(attributes, ['aria-current', 'aria-pressed', 'aria-disabled']), {
    as: ['selected'], evidence: ['data-current'], unnamed: ['aria-pressed', 'data-pressed'],
  });
  assert.deepEqual(declaredCopyStates(['aria-current', 'aria-pressed', 'aria-expanded', 'aria-disabled']),
    ['disabled', 'selected']);
});

test('an attribute that the need does not declare names no state', () => {
  const attributes = { 'aria-pressed': 'true', 'aria-current': '', disabled: '' };
  assert.deepEqual(copyEvidence(attributes, ['aria-current']), { as: [], evidence: [], unnamed: ['disabled', 'aria-pressed'] });
  for (const word of ['disabled', 'aria-disabled']) {
    assert.deepEqual(copyEvidence({ disabled: '' }, [word]), { as: ['disabled'], evidence: ['disabled'], unnamed: [] });
  }
});

test('the reason of a stop says why an attribute names no state', () => {
  assert.equal(unnamedReason('aria-expanded', { id: 'flow', states: ['aria-expanded'] }), 'the card format has no word for aria-expanded');
  assert.equal(unnamedReason('aria-pressed', { id: 'flow', states: ['aria-current'] }), 'aria-pressed is not in the states of the need "flow"');
  assert.equal(unnamedReason('data-pressed', { id: 'flow', states: ['aria-pressed'] }), 'the card format has no word for data-pressed="mixed"');
});

const sample = (text, width, color, attributes = {}) => ({
  measurement: { disabled: false, visible: true, box: [width, 24], text, style: { width: width + 'px', color } },
  ...copyEvidence(attributes, declared),
});

test('groupCopies picks a rest representative and preserves the variant measurement', () => {
  const current = sample('Chat', 50, 'blue', { 'aria-current': 'page' });
  const rest = ['Graph', 'Files', 'Apps'].map(text => sample(text, 50, 'black'));
  const result = groupCopies([current, ...rest], { scoped: true });
  assert.deepEqual(result, { observation: {
    ...rest[0].measurement,
    instances: 4,
    copies: [{ as: ['selected'], evidence: ['aria-current'], instances: 1, ...current.measurement }],
  } });
});

test('groupCopies identifies unexplained and unnamed differences by copy', () => {
  const rest = sample('Chat', 50, 'black');
  assert.deepEqual(groupCopies([rest, sample('Apps', 50, 'blue')], { scoped: true }).difference, {
    first: 1, copy: 2, property: 'color', firstValue: 'black', otherValue: 'blue', unnamed: [],
  });
  assert.deepEqual(groupCopies([rest, sample('Apps', 50, 'blue', { 'aria-expanded': 'true' })],
    { scoped: true }).difference?.unnamed, ['aria-expanded']);
});

test('groupCopies names no state when an attribute without a word could explain the same difference', () => {
  const rest = sample('Chat', 50, 'black');
  const both = { 'aria-expanded': 'true', 'aria-current': 'page' };
  assert.deepEqual(groupCopies([rest, sample('Apps', 50, 'blue', both)], { scoped: true }).difference, {
    first: 1, copy: 2, property: 'color', firstValue: 'black', otherValue: 'blue', unnamed: ['aria-expanded'],
  });
  const { observation } = groupCopies([rest, sample('Apps', 50, 'black', both)], { scoped: true });
  assert.deepEqual(observation.copies[0].as, ['selected']);
  assert.deepEqual(observation.unnamed, ['aria-expanded']);
});

test('groupCopies trusts a state when another copy proves that the other attribute changes nothing, in any order', () => {
  const copies = [
    sample('Chat', 50, 'blue', { 'aria-current': 'page' }),
    sample('Graph', 50, 'black', { 'aria-checked': 'true' }),
    sample('Files', 50, 'black'),
  ];
  for (const order of [[0, 1, 2], [0, 2, 1], [1, 2, 0], [2, 1, 0]]) {
    const { observation } = groupCopies(order.map(index => copies[index]), { scoped: true });
    assert.deepEqual(observation.copies.map(copy => copy.as), [['selected']]);
    assert.deepEqual(observation.unnamed, ['aria-checked']);
  }
  assert.deepEqual(groupCopies(copies.slice(0, 2), { scoped: true }).difference.unnamed, ['aria-checked']);
});

test('groupCopies lists an attribute that names no state in a scoped observation and leaves the other form as it was', () => {
  const open = sample('Chat', 50, 'black', { 'aria-expanded': 'true' });
  const rest = sample('Apps', 50, 'black');
  assert.deepEqual(groupCopies([rest, open], { scoped: true }).observation,
    { ...rest.measurement, instances: 2, copies: [], unnamed: ['aria-expanded'] });
  assert.deepEqual(groupCopies([rest, open]).observation, { ...rest.measurement, instances: 2 });
});

test('groupCopies ignores label-dependent widths and still compares height and equal labels', () => {
  const a = sample('Chat', 40, 'black');
  const b = sample('Task graph', 80, 'black');
  for (const scoped of [true, false]) assert.deepEqual(groupCopies([a, b], { scoped }).observation.widths, [40, 80]);
  assert.equal(groupCopies([a, sample('Chat', 80, 'black')], { scoped: true }).difference.property, 'box width');
  assert.equal(groupCopies([a, b, sample('Task graph', 90, 'black')], { scoped: true }).difference.first, 2);
  b.measurement.box[1] = 25;
  assert.equal(groupCopies([a, b], { scoped: true }).difference.property, 'box height');
});

test('groupCopies adds legacy groups only when evidence explains a visible difference', () => {
  const a = sample('Flow', 40, 'black');
  const current = { 'aria-current': 'page' };
  assert.deepEqual(groupCopies([a, sample('Flow', 40, 'black', current)]).observation,
    { ...a.measurement, instances: 2 });
  assert.deepEqual(groupCopies([a, sample('Flow', 40, 'blue', current)]).observation.copies[0].as,
    ['selected']);
});
