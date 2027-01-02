import assert from 'node:assert/strict';
import test from 'node:test';

import { copyEvidence, declaredCopyStates, groupCopies } from '../atelier-engine/lib/copy-states.mjs';

test('copy evidence retains both card words in precedence order and reports actual attributes', () => {
  const result = copyEvidence({
    'aria-current': 'page', 'aria-selected': 'true', 'aria-pressed': 'true',
    'aria-disabled': 'true', disabled: '', 'aria-checked': 'true', 'aria-expanded': 'true',
  }, []);
  assert.deepEqual(result, {
    as: ['disabled', 'selected'],
    evidence: ['disabled', 'aria-disabled', 'aria-current', 'aria-selected', 'aria-pressed'],
    unsupported: ['aria-checked', 'aria-expanded'],
  });
});

test('mixed is unsupported and data attributes require a matching declaration', () => {
  const attributes = {
    'aria-pressed': 'mixed', 'aria-current': 'false', 'aria-selected': 'false', 'aria-disabled': 'false',
    'data-current': '', 'data-selected': 'true', 'data-pressed': 'true', 'data-disabled': 'false',
  };
  assert.deepEqual(copyEvidence(attributes, []), { as: [], evidence: [], unsupported: ['aria-pressed'] });
  assert.deepEqual(copyEvidence(attributes, ['aria-current', 'aria-disabled']), {
    as: ['selected'], evidence: ['data-current'], unsupported: ['aria-pressed'],
  });
  assert.deepEqual(declaredCopyStates(['aria-current', 'aria-pressed', 'aria-expanded', 'aria-disabled']),
    ['disabled', 'selected']);
});

const sample = (text, width, color, attributes = {}) => ({
  measurement: { disabled: false, visible: true, box: [width, 24], text, style: { width: width + 'px', color } },
  ...copyEvidence(attributes, []),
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

test('groupCopies identifies unexplained and unsupported differences by copy', () => {
  const rest = sample('Chat', 50, 'black');
  assert.deepEqual(groupCopies([rest, sample('Apps', 50, 'blue')], { scoped: true }).difference, {
    first: 1, copy: 2, property: 'color', firstValue: 'black', otherValue: 'blue', unsupported: [],
  });
  assert.deepEqual(groupCopies([rest, sample('Apps', 50, 'blue', { 'aria-expanded': 'true' })],
    { scoped: true }).difference?.unsupported, ['aria-expanded']);
});

test('groupCopies names no state when an attribute without a word could explain the same difference', () => {
  const rest = sample('Chat', 50, 'black');
  const both = { 'aria-expanded': 'true', 'aria-current': 'page' };
  assert.deepEqual(groupCopies([rest, sample('Apps', 50, 'blue', both)], { scoped: true }).difference, {
    first: 1, copy: 2, property: 'color', firstValue: 'black', otherValue: 'blue', unsupported: ['aria-expanded'],
  });
  assert.deepEqual(groupCopies([rest, sample('Apps', 50, 'black', both)], { scoped: true }).observation.copies[0].as, ['selected']);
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
