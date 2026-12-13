import { standard } from './fixtures/openeasel-views.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { observeCascade } from '../atelier-engine/lib/openeasel-cascade.mjs';
import { draft } from '../atelier-engine/lib/openeasel-draft.mjs';

const meter = { tag: 'button', part: 'dial', attrs: { id: 'meter', class: 'dial' }, text: '12' };
const sample = (id, width = standard.width, root = meter) => ({ id, width, height: standard.height, root });
const input = css => ({ platform: 'desktop', files: { 'dial.css': css },
  order: ['dial.css'], samples: [sample('idle')] });

test('equal colors still have distinct authored winners and losers', async () => {
  const source = input('#meter { color: red; } .dial { color: red; }');
  const [first, last] = draft({ files: source.files, entry: 'dial.css' }).places;
  const result = await observeCascade(source);
  assert.deepEqual(result.gaps, []);
  const expected = [[first.occurrence, 'winner', first.occurrence, 'rgb(255, 0, 0)'],
    [last.occurrence, 'loser', first.occurrence, 'rgb(255, 0, 0)']];
  const observed = result.rows.map(r => [r.occurrence, r.status, r.winner, r.computed]);
  assert.deepEqual(observed, expected);
  const fault = observed.map(([id, , , color]) =>
    [id, id === last.occurrence ? 'winner' : 'loser', last.occurrence, color]);
  assert.throws(() => assert.deepEqual(fault, expected), assert.AssertionError);
});

test('conditional rules retain source order, independently measured actions and hidden descendants', async () => {
  const root = { tag: 'div', part: 'instrument', children: [
    meter, { tag: 'span', part: 'unit', attrs: { class: 'unit' }, text: 'rpm' }
  ] };
  const source = input([
    '.dial { color: red; color: blue; }',
    '.dial:hover { color: green !important; }',
    '.dial:active { color: orange !important; }',
    '.dial:focus-visible { color: teal; }',
    '.unit { color: purple; }',
    '@media (max-width: 360px) { .unit { display: none; } }',
  ].join('\n'));
  source.order.unshift('base.css');
  source.files['base.css'] = '.dial { color: olive }';
  source.samples = [sample('idle', 400, root), sample('narrow', 320, root),
    ...['hover', 'press', 'focus'].map(type =>
      ({ ...sample(type, 400, root), action: { type, part: 'dial' } }))];
  const result = await observeCascade(source);
  assert.deepEqual(result.gaps, []);
  assert.deepEqual(result.sources.map(s => s.file), source.order);
  const wins = result.rows.filter(r => r.status === 'winner' && r.part === 'dial');
  assert.deepEqual(wins.map(r => [r.sample, r.value, r.computed]), [
    ['idle', 'blue', 'rgb(0, 0, 255)'], ['narrow', 'blue', 'rgb(0, 0, 255)'],
    ['hover', 'green !important', 'rgb(0, 128, 0)'], ['press', 'orange !important', 'rgb(255, 165, 0)'],
    ['focus', 'teal', 'rgb(0, 128, 128)'],
  ]);
  for (const row of result.rows) {
    assert.equal(row.raw, source.files[row.file].slice(row.start, row.end));
    if (row.status === 'loser') assert.equal(row.winner, wins.find(w => w.sample === row.sample).occurrence);
    if (row.value === 'purple') assert.equal(row.visible, row.sample !== 'narrow');
    if (row.property === 'display') {
      assert.equal(row.status, row.sample === 'narrow' ? 'winner' : 'inactive');
      assert.deepEqual(row.condition, ['@media (max-width: 360px)']);
    }
  }
});

test('never matched, missing actions and invalid CSS do not become clean evidence', async () => {
  const source = input('.dial { color: blue } .unused { color: yellow }');
  source.samples.push({ ...sample('disabled', 400, { ...meter, attrs: { disabled: '' } }),
    action: { type: 'focus', part: 'dial' } });
  const result = await observeCascade(source);
  assert.equal(result.rows.length, 2);
  const unused = result.rows.find(r => r.value === 'yellow');
  assert.equal(unused.status, 'inactive');
  assert.equal(unused.winner, null);
  assert.ok(result.gaps.some(g => g.sample === 'disabled'));
  assert.ok(result.gaps.some(g => g.occurrence === unused.occurrence));
  const invalid = await observeCascade(input('.dial { color: blue; color: nope; }'));
  assert.equal(invalid.rows.length, 0);
  assert.equal(invalid.gaps[0].reason, 'Invalid declaration');
});

test('refuse unsupported cascade slots and unsafe or ambiguous fixture inputs', async () => {
  for (const css of ['.dial { padding: 10px }', '.dial::after { color:red }',
    '.dial { color: revert }', '.dial { --oe-hit-2: yes }', '@import "remote.css";',
    '.dial { background-color: url(example) }']) {
    const result = await observeCascade(input(css));
    assert.equal(result.browser, null);
    assert.ok(result.gaps.length);
    assert.deepEqual(result.rows, []);
  }
  const request = input('.dial { color: red }');
  for (const delta of [{ platform: undefined }, { order: [] }, { samples: [] },
    { samples: [sample('a'), sample('a')] }, { samples: [sample('huge', 5000)] },
    { samples: [sample('script', 400, { tag: 'script', part: 'x' })] },
    { samples: [sample('handler', 400, { ...meter, attrs: { onclick: 'x' } })] }]) {
    await assert.rejects(observeCascade({ ...request, ...delta }), /Invalid/);
  }
});

test('custom properties cascade across sheets, with no false matches on inheriting parts', async () => {
  const source = input('.dial { color: var(--ink); } nav { --ink: rebeccapurple }');
  source.order.unshift('palette.css');
  source.files['palette.css'] = 'nav { --ink: red }';
  source.samples = [sample('wide', 600, { tag: 'nav', part: 'wheel', attrs: { title: 'Dial' },
    children: [meter, { tag: 'span', part: 'left', attrs: { class: 'dial' }, text: '11' }] })];
  const result = await observeCascade(source);
  assert.deepEqual(result.gaps, []);
  const trace = result.rows.map(r => [r.part, r.property, r.status, r.computed]);
  assert.deepEqual(trace, [
    ['wheel', '--ink', 'loser', 'rebeccapurple'],
    ['dial', 'color', 'winner', 'rgb(102, 51, 153)'],
    ['left', 'color', 'winner', 'rgb(102, 51, 153)'],
    ['wheel', '--ink', 'winner', 'rebeccapurple'],
  ]);
  assert.equal(result.rows[0].winner, result.rows.at(-1).occurrence);
  const { tag, part, attrs, children } = source.samples[0].root;
  source.samples[0].root = { children, attrs, part, tag };
  assert.deepEqual(await observeCascade(source), result);
});

test('a missing variable cannot pass as a clean win via the default color', async () => {
  const source = input('.dial { color: var(--missing); }');
  const unresolved = await observeCascade(source);
  assert.equal(unresolved.gaps[0].reason, 'Unresolved or invalid variable substitution');
  assert.ok(unresolved.gaps[0].occurrence);
  assert.deepEqual(unresolved.rows, []);
  const missingDisplay = await observeCascade(input('.dial { display: var(--missing); }'));
  assert.equal(missingDisplay.gaps[0].reason, 'Unresolved or invalid variable substitution');
  const valid = await observeCascade(input('.dial { color: var(--missing, red); }'));
  assert.deepEqual(valid.gaps, []);
  assert.equal(valid.rows[0].computed, 'rgb(255, 0, 0)');
});
