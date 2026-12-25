import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { practice } from './fixtures/openeasel.mjs';
import { formatLint, lint, objections, trace } from '../atelier-engine/lib/openeasel-lint.mjs';

const files = ['00-foundations', '00-semantic.dark', '01-primitives', '02-controls'];
const catalog = Object.assign({}, ...files.map(file => JSON.parse(
  readFileSync(new URL('../token_catalog/' + file + '.tokens.json', import.meta.url), 'utf8'))));
const selector = '.caelos-controls-shared-button[data-variant="tonal"][data-state="default"]';
const pointer = '/layers/root/foreground';
const paint = {
  component: 'controls.shared.button', layout: 'answerLayout', variant: 'tonal', state: 'default',
  part: 'root', field: 'foreground', selector, property: 'color', pointer,
};
const approved = '{primitives.shared.typography.tone.default}';
const swapped = '{primitives.shared.icon.ink}';
const cases = [
  ['ir', ref => ({ layers: { root: { foreground: ref } } }), { pointer }],
  ['source-css', token => selector + ' {\n  color: var(' + token + ');\n}', { line: 2, column: 14, endColumn: 42 }],
  ['emitted-css', token => selector + '{color:var(' + token + ')}', { line: 1, column: 86, endColumn: 114 }],
];

test('desktop dark tonal text and icon paths converge but only text is authorized', () => {
  const { typography, icon } = catalog.primitives.shared;
  assert.equal(typography.tone.default.$value, '{sys.color.text-primary}');
  assert.equal(icon.ink.$value, '{sys.color.text-primary}');
  assert.equal(catalog.sys.color['text-primary'].$value, '{base.color.text-primary}');
  assert.equal(catalog.base.color['text-primary'].$value.hex, '#EDE3CF');
});

for (const [type, artifactFor, location] of cases) {
  test(type + ' reports the wrong role exactly once at the use, then clears it on repair', () => {
    const audit = (ref, token) => lint({ type, artifact: artifactFor(type === 'ir' ? ref : token),
      catalog, platform: 'desktop', bindings: [paint] });
    const errors = report => report.findings.filter(item => item.rule === 'wrong-role');
    const bad = audit(swapped, '--primitives-shared-icon-ink');
    assert.equal(bad.status, 'failed');
    const wrong = errors(bad);
    assert.equal(wrong.length, 1);
    assert.equal(wrong[0].expected, approved);
    assert.deepEqual(wrong[0].location, location);
    assert.equal(wrong[0].actual, swapped);
    assert.equal(wrong[0].evidence.actualTrace.value, '#EDE3CF');
    assert.equal(wrong[0].evidence.expectedTrace.value, '#EDE3CF');
    assert.equal(wrong[0].evidence.role.paint, 'cloud-rest');
    const repaired = audit(approved, '--primitives-shared-typography-tone-default');
    assert.deepEqual(errors(repaired), []);
    // Every link of the text colour chain is declared shared from evidence of use on both
    // interfaces (CLS-177), so the repair is clean. The refusal of an undeclared link is
    // covered in engine-catalog-platform.test.mjs.
    assert.equal(repaired.status, 'clean');
    assert.deepEqual(repaired.missingChecks, []);
    assert.deepEqual(repaired.unresolved, []);
  });
}

const title = '{ink.shared.title}';
const other = '{ink.shared.symbol}';
// Every fixture value declares its platform: a path segment such as `shared` is a product area, not a platform.
const fixtureLeaf = ($value, status = 'canon', platform = 'shared') => ({
  $type: 'color', $value, $extensions: { 'app.caelos': { status, platform } } });
function sample() {
  return {
    type: 'ir', artifact: { styles: [{ node: 'title', role: title }] }, platform: 'desktop',
    catalog: { purposes: { title }, ink: { shared: { title: fixtureLeaf('#abc'), symbol: fixtureLeaf('#abc') } } },
    bindings: [{ part: 'title', state: 'default', pointer: '/styles/0/role',
      selector: '.title', property: 'color', purpose: '/purposes/title' }],
  };
}
const css = (artifact, type = 'source-css') => ({ ...sample(), artifact, type });
const valid = '.title{color:var(--ink-shared-title)}';
const rules = report => report.findings.map(item => item.rule);

test('clean requires positive coverage and the audited inputs remain unchanged', () => {
  for (const { recipe } of practice()) {
    const input = sample();
    Object.assign(input.artifact, recipe, { source: { sha256: 'ad'.repeat(32) } });
    const copy = structuredClone(input);
    const report = lint(input);
    assert.equal(report.status, 'clean');
    assert.deepEqual(report.coverage, { uses: 1, matched: 1, required: 1 });
    assert.deepEqual(input, copy);
    assert.equal(lint({ ...input, artifact: recipe }).status, 'incomplete');
  }
  for (const type of ['source-css', 'emitted-css']) {
    assert.equal(lint(css(valid, type)).status, 'clean');
    assert.equal(lint(css('', type)).status, 'incomplete');
    assert.equal(lint(css(valid + '.other{color:var(--ink-shared-symbol)}', type)).status, 'incomplete');
    assert.equal(lint(css(valid + '.broken{ color }', type)).status, 'incomplete');
    assert.equal(lint(css(valid + '.other{color:var(--ink-shared-symbol)', type)).status, 'incomplete');
    assert.equal(lint(css(valid.replace('title)', 'title,#fff)'), type)).status, 'incomplete');
  }
});

test('missing purpose is a review even if the caller claims the approved value', () => {
  const input = sample();
  input.bindings[0].purpose = '/purposes/unknown';
  input.bindings[0].expected = title;
  const result = lint(input);
  assert.equal(result.status, 'incomplete');
  assert.deepEqual(result.missingChecks, ['missing-purpose']);
  assert.equal(result.unresolved[0].severity, 'review');
  assert.equal(result.unresolved[0].expected, null);
  input.catalog.purposes.unknown = other;
  assert.deepEqual(rules(lint(input)), ['wrong-role']);
});

test('only the string label at recipe.kind is excluded from style discovery', () => {
  const input = sample();
  input.artifact.recipe = { kind: '#abc' };
  assert.equal(lint(input).status, 'clean');
  input.artifact.recipe.root = { kind: '#abc' };
  assert.equal(lint(input).status, 'failed');
  input.artifact.recipe = { kind: { value: '#abc' } };
  assert.equal(lint(input).status, 'failed');
  input.artifact.recipe = { kind: '#abc' };
  input.bindings.push({...input.bindings[0], pointer:'/recipe/kind'});
  assert.equal(lint(input).status, 'failed');
});

test('a repair cannot clear another declaration or IR field violation', () => {
  const input = sample();
  input.artifact.styles.push({ node: 'subtitle', role: '#abc' });
  input.artifact.styles[0].role = other;
  const before = lint(input);
  assert.deepEqual(rules(before).sort(), ['literal', 'missing-purpose', 'wrong-role']);
  input.artifact.styles[0].role = title;
  const after = lint(input);
  assert.deepEqual(rules(after).sort(), ['literal', 'missing-purpose']);
  assert.equal(after.status, 'failed');
  assert.notEqual(after.artifactHash, before.artifactHash);
  assert.equal(after.catalogPin, before.catalogPin);

  const second = '\n.title{color:var(--ink-shared-symbol)}';
  for (const type of ['source-css', 'emitted-css']) {
    const first = valid.replace('shared-title', 'shared-symbol');
    const wrong = lint(css(first + second, type));
    assert.deepEqual(rules(wrong), ['wrong-role', 'wrong-role']);
    const repaired = lint(css(valid + second, type));
    assert.deepEqual(rules(repaired), ['wrong-role']);
    assert.deepEqual(repaired.findings[0].location, wrong.findings[1].location);
    assert.equal(repaired.findings[0].location.line, 2);
    assert.equal(lint(css(valid + '\n.title{color:#abc}', type)).status, 'failed');
  }
});

test('unknown dependencies remain incomplete, cycles, drafts and cross-platform aliases fail', () => {
  const input = sample();
  input.catalog.ink.shared.title.$value = '{ink.shared.missing}';
  assert.deepEqual(lint(input).missingChecks, ['missing-dependency']);
  input.catalog.ink.shared.title.$value = other;
  input.catalog.ink.shared.symbol.$value = title;
  assert.deepEqual(rules(lint(input)), ['alias-cycle']);
  input.catalog.ink.shared.symbol = fixtureLeaf('#abc', 'draft');
  assert.deepEqual(rules(lint(input)), ['draft']);
  input.catalog.ink.shared.title.$value = '{ink.mobile.label}';
  input.catalog.ink.mobile = { label: fixtureLeaf('#abc', 'canon', 'mobile') };
  assert.deepEqual(rules(lint(input)), ['platform-mismatch']);
  assert.equal(lint({ ...input, platform: 'mobile' }).status, 'clean');
  assert.equal(lint({ ...input, platform: 'shared' }).status, 'failed');
  assert.equal(lint({ ...sample(), platform: null }).status, 'incomplete');
  assert.equal(lint(css(valid.replace('shared-title', 'shared-missing'))).status, 'incomplete');
});

test('selector, variable name, catalog collision and exact CSS span are independent of the expected role', () => {
  const artifact = '.title { color: /* --ink-shared-symbol */var( --ink-shared-symbol ); }';
  const result = lint(css(artifact));
  const { line, column, endColumn } = result.findings[0].location;
  assert.equal(line, 1);
  assert.equal(column, artifact.lastIndexOf('--ink-shared-symbol') + 1);
  assert.equal(artifact.slice(column - 1, endColumn - 1), '--ink-shared-symbol');
  const collision = css(valid);
  collision.catalog.ink['shared-title'] = fixtureLeaf('#abc');
  assert.deepEqual(lint(collision).missingChecks, ['ambiguous-variable']);
  assert.equal(lint(css(valid.replace('.title', '.other'))).status, 'incomplete');
});

test('machine and human findings are deterministic, scoped and pinned', () => {
  const input = css(valid.replace('shared-title', 'shared-symbol'));
  const first = lint(input);
  const reversed = Object.fromEntries(Object.entries(input.catalog).reverse());
  const again = lint({ ...input, catalog: reversed });
  assert.deepEqual(first, again);
  const [item] = first.findings;
  for (const key of ['artifactHash', 'catalogPin']) {
    assert.match(item[key], /^[a-f0-9]{64}$/);
    assert.equal(item[key], first[key]);
  }
  assert.equal(item.part, 'title');
  assert.equal(item.state, 'default');
  assert.equal(item.platform, 'desktop');
  assert.equal(item.rule, 'wrong-role');
  assert.equal(item.severity, 'error');
  assert.ok(item.remedy.includes(title));
  assert.equal(formatLint(first), formatLint(JSON.parse(JSON.stringify(again))));
  for (const text of [item.rule, item.part, item.state, title, other, item.remedy, item.catalogPin]) {
    assert.ok(formatLint(first).includes(text));
  }
  const pinned = { ...sample(), policy: { catalogPin: first.catalogPin } };
  assert.equal(lint(pinned).status, 'clean');
  pinned.catalog.ink.shared.title.$value = '#fff';
  assert.deepEqual(rules(lint(pinned)), ['catalog-pin-mismatch']);
});

test('an omitted style role, malformed metadata or missing input never yields clean', () => {
  const input = sample();
  for (const dangling of [{ node: 'subtitle' }, { node: 'subtitle', role: {} }, { node: 'subtitle', role: [] }]) {
    input.artifact.styles[1] = dangling;
    assert.equal(lint(input).status, 'incomplete');
  }
  assert.equal(lint({ ...sample(), bindings: null }).status, 'incomplete');
  assert.equal(lint({ ...sample(), bindings: [null] }).status, 'incomplete');
  assert.equal(lint({ ...sample(), catalog: null }).status, 'incomplete');
  assert.equal(lint({ ...sample(), artifact: null }).status, 'incomplete');
});

test('converted style ownership and platform are checked independently of its array index', () => {
  const input = sample();
  input.artifact.recipe = { platform: 'mobile' };
  assert.deepEqual(rules(lint(input)), ['platform-mismatch']);
  input.artifact.recipe.platform = 'desktop';
  input.artifact.styles[0].node = 'other';
  assert.deepEqual(rules(lint(input)), ['part-mismatch']);
  input.artifact.styles[0] = { node: 'title', role: null };
  assert.equal(lint(input).status, 'incomplete');
});

test('trace accepts a font: one name, or a list of names', () => {
  const font = value => ({ $type: 'fontFamily', $value: value });
  const catalog = { a: { ui: font('{a.end}'), end: font('Caelum Sans'), stack: font(['A', 'B']), none: font(''), odd: font([4]), empty: font([]) } };
  assert.equal(trace(catalog, '{a.ui}').value, 'Caelum Sans');
  assert.deepEqual(trace(catalog, '{a.stack}').value, ['A', 'B']);
  for (const name of ['none', 'odd', 'empty']) assert.equal(trace(catalog, `{a.${name}}`).unsupported, `{a.${name}}`);
});

test('objections name every reason why a value may not serve a platform', () => {
  const rules = (token, platform) => objections({ reference: '{a.b}', ...token }, platform).map(({ rule }) => rule);
  const good = { platform: 'shared', status: 'canon', lifecycle: 'promoted' };
  assert.deepEqual(rules(good, 'mobile'), []);
  assert.deepEqual(rules({ ...good, platform: 'desktop' }, 'desktop'), []);
  assert.deepEqual(rules({ ...good, platform: 'desktop' }, 'mobile'), ['platform-mismatch']);
  assert.deepEqual(rules({ ...good, platform: null }, 'mobile'), ['unknown-platform']);
  assert.deepEqual(rules({ ...good, platform: 'desktop', status: 'draft' }, 'mobile'), ['platform-mismatch', 'draft']);
  assert.deepEqual(rules({ ...good, lifecycle: 'draft' }, 'mobile'), ['draft']);
  assert.deepEqual(rules({ ...good, status: 'reviewed' }, 'mobile'), ['unverified-status']);
  assert.deepEqual(rules({ platform: 'shared' }, 'mobile'), ['unverified-status']);
  assert.deepEqual(rules({ ...good, declaration: 'desktop' }, 'mobile'), ['platform-mismatch', 'conflicting-platform']);
});

test('unsupported catalog expressions cannot masquerade as resolved direct references', () => {
  const input = sample();
  for (const value of [{ hex: '{ink.mobile.unknown}' }, { value: 1, unit: '{unknown.path}' },
    { hex: '#fff', nested: '{ink.mobile.unknown}' }, 'bad', true]) {
    input.catalog.ink.shared.title.$value = value;
    assert.deepEqual(lint(input).missingChecks, ['unsupported-value']);
  }
  input.catalog.ink.shared.title.$value = '{missing.alias} fallback';
  assert.deepEqual(lint(input).missingChecks, ['unsupported-value']);
  input.catalog.ink.shared.title.$value = { ink: '{unknown.path}' };
  assert.deepEqual(lint(input).missingChecks, ['unsupported-value']);
});

test('outstanding findings sort by source location and remain stable after serialization', () => {
  const input = css(valid.replace('shared-title', 'shared-symbol') + '\n'.repeat(9) + '.title{color:#abc}');
  const report = lint(input);
  assert.deepEqual(report.findings.map(item => item.location.line), [1, 10]);
  assert.deepEqual(report, JSON.parse(JSON.stringify(report)));
});

test('conflicting metadata cannot grant approval or erase a platform restriction', () => {
  const input = sample();
  const leaf = input.catalog.ink.shared.title;
  const entry = leaf.$extensions['app.caelos'];
  leaf.platform = 'mobile';
  entry.platform = 'shared';
  assert.equal(lint(input).status, 'failed');
  delete leaf.platform;
  entry.status = false;
  entry.lifecycle = 'promoted';
  assert.equal(lint(input).status, 'incomplete');
  entry.status = 'canon';
  input.catalog.ink.shared.proxy = fixtureLeaf(title);
  input.bindings[0].purpose = '/ink/shared/proxy/$value';
  assert.equal(lint(input).status, 'incomplete');
  input.bindings[0].purpose = '/purposes/title';
  entry.lifecycle = 'retired';
  assert.equal(lint(input).status, 'incomplete');
  entry.lifecycle = 'promoted';
  entry.platform = null;
  assert.deepEqual(lint(input).missingChecks, ['unknown-platform']);
  entry.platform = 'shared';
  const mobileTitle = structuredClone(leaf);
  mobileTitle.$extensions['app.caelos'].platform = 'mobile';
  input.catalog.ink.mobile = { title: mobileTitle };
  leaf.$value = '{ink.mobile.title}';
  assert.deepEqual(rules(lint(input)), ['platform-mismatch']);
});
