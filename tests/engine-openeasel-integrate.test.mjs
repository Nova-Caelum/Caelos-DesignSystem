import assert from 'node:assert/strict';
import test from 'node:test';
import { extract } from '../atelier-engine/lib/openeasel-closure.mjs';
import { match } from '../atelier-engine/lib/openeasel-match.mjs';
import { integrate } from '../atelier-engine/lib/openeasel-integrate.mjs';

const place = { occurrence: 'u1', part: 'marker', purpose: 'marker spacing', property: 'gap', state: 'default', raw: '11px' };
function input(places = [place], catalog = {}) {
  const data = { platform: 'desktop', catalog, draft: { version: 1, places, gaps: [] } };
  return JSON.parse(JSON.stringify({ ...data, match: match(data) }));
}

test('a real unmatched value survives while a changed matcher result fails closed', () => {
  const job = input();
  const draft = integrate(job);
  assert.equal(draft.status, 'incomplete');
  assert.equal(draft.rows[0].value, '11px');
  assert.equal(draft.rows[0].draft, true);
  job.match.rows[0].raw = '12px';
  const altered = integrate(job);
  assert.equal(altered.status, 'failed');
  assert.deepEqual(altered.additions, []);
});

const alias = '{sys.desktop.ruler.eleven}';
const peer = 'spacing.desktop.badgeGap';
const owner = 'spacing.desktop.markerGap';
const addition = { occurrence: 'u1', path: owner, value: '11px', reference: alias,
  rationale: 'Marker spacing and badge spacing have separate responsibilities.' };

function dimension(value, info) {
  return { $type: 'dimension', $value: value, $extensions: { 'app.caelos': {
    platform: 'desktop', status: 'canon', ...info,
  } } };
}
function role(purpose, part = 'marker') {
  return dimension(alias, { tier: 1, purpose, part, property: 'gap', state: 'default' });
}
function catalog() {
  return {
    sys: { desktop: { ruler: { eleven: dimension({ value: 11, unit: 'px' }, { tier: 0 }) } } },
    spacing: { desktop: { badgeGap: role('badge spacing', 'badge') } },
  };
}

test('proposed addition preserves siblings and maps shared dependencies back to each use', () => {
  const places = [place, { ...place, occurrence: 'u2' },
    { ...place, part: 'badge', purpose: 'badge spacing', occurrence: 'u3' }];
  const data = input(places, catalog());
  const first = integrate(data);
  assert.equal(first.status, 'incomplete');
  assert.deepEqual(first.rows[0].siblings, [peer]);
  assert.deepEqual(first.rows[2].dependencies, [peer, 'sys.desktop.ruler.eleven']);
  data.additions = [addition];
  const before = structuredClone(data);
  const result = integrate(data);
  assert.deepEqual(data, before);
  assert.equal(result.status, 'review', JSON.stringify(result.gaps));
  assert.equal(result.additions[0].token.$extensions['app.caelos'].status, 'draft');
  assert.equal(result.additions[0].sibling, peer);
  assert.equal(result.additions[0].token.$value, alias);
  assert.deepEqual(result.rows.map(row => row.status), ['proposed', 'proposed', 'review']);
  assert.deepEqual(result.impact, [
    { path: peer, occurrences: ['u3'] }, { path: owner, occurrences: ['u1', 'u2'] },
    { path: 'sys.desktop.ruler.eleven', occurrences: ['u1', 'u2', 'u3'] },
  ]);
  assert.deepEqual(integrate(JSON.parse(JSON.stringify(data))), result);
});

test('conflicting roles, paths and unauthorized values reject the entire batch', () => {
  const data = input([place, { ...place, occurrence: 'u2' }], catalog());
  for (const edits of [
    [{ path: peer }], [{ path: 'spacing.desktop.badge-gap' }], [{ path: 'sys.desktop.ruler.markerGap' }],
    [{ path: 'spacing.desktop.__proto__' }], [{ reference: '{sys.desktop.ruler.absent}' }],
    [{ reference: '{' + peer + '}' }], [{ reference: '11px' }], [{ value: '12px' }], [{ rationale: '' }], [{ approved: true }],
    [{ occurrence: 'missing' }], [{}, { occurrence: 'u2', path: 'spacing.desktop.other' }],
  ]) {
    const result = integrate({ ...data, additions: edits.map(edit => ({ ...addition, ...edit })) });
    assert.equal(result.status, 'failed', JSON.stringify(edits));
    assert.deepEqual(result.additions, []);
  }
  assert.equal(integrate(input([place, place])).status, 'failed');
});

test('ambiguous, unsupported, unequal and unapproved owners remain unresolved', () => {
  const many = catalog();
  many.spacing.desktop.a = role(place.purpose);
  many.spacing.desktop.b = role(place.purpose);
  const data = input([place, { ...place, occurrence: 'u2', purpose: 'caption', raw: 'var(--space)' }], many);
  const unclear = integrate(data);
  assert.equal(unclear.status, 'incomplete');
  assert.deepEqual(unclear.rows.map(row => row.status), ['ambiguous', 'unsupported']);
  assert.equal(unclear.rows[0].alternatives.length, 2);
  assert.equal(unclear.rows[1].value, 'var(--space)');
  assert.equal(integrate({ ...data, additions: [addition] }).status, 'failed');

  const one = catalog();
  one.spacing.desktop.a = role(place.purpose);
  const unequal = input([{ ...place, raw: '12px' }], one);
  assert.equal(integrate(unequal).rows[0].alternatives[0].sameValue, false);
  assert.equal(integrate({ ...unequal, additions: [{ ...addition, value: '12px' }] }).status, 'failed');
  one.sys.desktop.ruler.eleven.$extensions['app.caelos'].status = 'draft';
  assert.equal(integrate(input([place], one)).rows[0].status, 'unsupported');
});

test('incorrect references and stale or altered evidence cannot authorize a proposal', () => {
  const data = input([place], catalog());
  const preview = integrate(data);
  data.catalogPin = preview.catalogPin;
  data.draftPin = preview.draftPin;
  data.catalog.extra = {};
  assert.equal(integrate(data).status, 'failed');
  for (const change of [
    token => { token.$value.value = 12; },
    token => { token.$value = alias; },
    token => { token.$extensions['app.caelos'].platform = 'mobile'; },
    token => { token.$extensions['app.caelos'].status = 'draft'; },
    token => { token.$extensions['app.caelos'].tier = 1; },
  ]) {
    const modified = catalog();
    change(modified.sys.desktop.ruler.eleven);
    const result = integrate({ ...input([place], modified), additions: [addition] });
    assert.equal(result.status, 'failed');
    assert.deepEqual(result.additions, []);
  }
});

test('a single role cannot silently acquire inconsistent usage or a claimed owner', () => {
  const conflict = input([place, { ...place, occurrence: 'u2', raw: '21px' }], catalog());
  assert.equal(integrate({ ...conflict, additions: [addition] }).status, 'failed');
  const claimed = input([{ ...place, owner, dependencies: [peer] }], catalog());
  assert.equal(integrate(claimed).rows[0].owner, null);
  assert.deepEqual(integrate(claimed).rows[0].dependencies, []);
});

test('extracted CSS can use the exact part and qualifiers without inventing a purpose', () => {
  const draft = extract({ entry: 'sample.css', files: { 'sample.css': '.marker:hover { gap: 11px; }' } });
  const data = { draft, catalog: catalog(), platform: 'desktop' };
  const delta = { ...addition, occurrence: draft.places[0].occurrence };
  const result = integrate({ ...data, match: match(data), additions: [delta] });
  assert.equal(result.status, 'review', JSON.stringify(result.gaps));
  const info = result.additions[0].token.$extensions['app.caelos'];
  assert.equal(info.part, '.marker:hover');
  assert.equal(Object.hasOwn(info, 'purpose'), false);
  assert.deepEqual(info.state, [':hover']);
  assert.deepEqual(info.variant, ['.marker']);
});
