import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { observeCascade } from '../atelier-engine/lib/openeasel-cascade.mjs';
import { checkWinners } from '../atelier-engine/lib/openeasel-winners.mjs';
import { standard } from './fixtures/openeasel-views.mjs';

const binding = { part: 'meter', property: 'color', selector: '.meter', state: 'default' };
const terminal = { token: '--meter-ink', css: '#234567' };
const samples = ['first', 'second'].map(id => ({ id, ...standard,
  root: { tag: 'span', part: 'meter', attrs: { class: 'meter' }, text: '12' } }));
let observation;
before(async () => {
  const files = { 'tokens.css': '.meter { --meter-ink: #234567 }',
    'source.css': '.meter { color: var(--meter-ink) }' };
  observation = await observeCascade({ platform: 'desktop', files, order: Object.keys(files), samples });
  assert.deepEqual(observation.gaps, []);
  assert.equal(observation.rows.filter(row => row.file === 'source.css').length, samples.length);
});

const check = result => checkWinners(result, observation.browser, samples, [binding], [terminal]);
const first = result => result.rows.find(r => r.sample === 'first' && r.file === 'source.css');

test('the same authored winner can be observed once per sample, never twice in a sample', () => {
  const before = structuredClone(observation);
  assert.equal(check(observation).status, 'clean');
  const reused = checkWinners(observation, observation.browser, samples,
    [binding, binding], [terminal, terminal]);
  assert.equal(reused.status, 'incomplete');
  assert.deepEqual(reused.gaps.map(g => g.id), ['first', 'second']);
  const duplicate = structuredClone(observation);
  duplicate.rows.push(first(duplicate));
  assert.equal(check(duplicate).status, 'incomplete');
  assert.deepEqual(observation, before);
});

test('one incorrect field in a browser winner invalidates that sample', () => {
  for (const fault of [
    { winner: 'other' }, { file: 'tokens.css' }, { state: [':hover'] }, { condition: ['@media print'] },
    { selectors: ['.other'] }, { value: 'var(--other)' }, { resolved: '#abcdef' }, { visible: false },
    { part: 'other' }, { occurrence: undefined, winner: undefined },
  ]) {
    const altered = structuredClone(observation);
    Object.assign(first(altered), fault);
    const result = check(altered);
    assert.equal(result.status, 'incomplete', Object.keys(fault).join(', '));
    assert.deepEqual(result.gaps.map(g => g.id), ['first']);
    assert.deepEqual(altered.gaps, []);
  }
});

test('browser revision and existing gaps remain independent blockers', () => {
  const stale = checkWinners(observation, 'other', samples, [binding], [terminal]);
  assert.deepEqual(stale.gaps, [{ reason: 'browser revision mismatch' }]);
  const gaps = [{ reason: 'prior observation gap' }];
  const unresolved = check({ ...observation, gaps });
  assert.equal(unresolved.status, 'incomplete');
  assert.deepEqual(unresolved.gaps, gaps);
  assert.deepEqual(observation.gaps, []);
});
