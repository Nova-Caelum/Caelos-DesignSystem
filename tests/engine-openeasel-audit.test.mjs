import assert from 'node:assert/strict';
import test from 'node:test';
import { generate } from '../atelier-engine/lib/openeasel-generate.mjs';
import { hash } from '../atelier-engine/lib/openeasel-lint.mjs';
import { audit, formatLint } from '../atelier-engine/lib/openeasel-audit.mjs';

const ink = { $type: 'color', $value: '#334455', $extensions: { 'app.caelos': { status: 'canon', platform: 'desktop' } } };
const catalog = { tones: { desktop: { caption: ink, border: ink } }, purposes: { caption: '{tones.desktop.caption}' } };
const bindings = [{ part: 'note', state: 'default', property: 'color', pointer: '/styles/0/role', purpose: '/purposes/caption' }];
const tag = { id: 'Footnote', version: 2, platform: 'desktop', props: { text: { type: 'string' } },
  root: { id: 'note', tag: 'small', text: 'text' } };

function request(recipe = tag, parents = {}) {
  return { platform: 'desktop', catalog, parents, bindings, ir: { recipe,
    styles: [{ node: 'note', role: catalog.purposes.caption }],
    gate: { status: 'clean', catalog: hash(catalog), bindings: hash(bindings), parents: hash(parents),
      ...(recipe.version===1 && recipe.root && {structure:hash(recipe.root),platform:recipe.platform}) } } };
}

function delivery(...args) {
  const input = request(...args);
  const artifact = generate(input);
  assert.equal(artifact.status, 'clean');
  return { ...input, type: 'delivery', artifact };
}

// Recompute the edited file digest. The digest and the publisher's clean verdict are both insufficient evidence.
function change({ artifact }, before, after, file = 'components.js') {
  const text = artifact.files[file];
  assert.ok(text.includes(before), before);
  artifact.files[file] = text.replace(before, after);
  artifact.manifest.files[file] = hash(artifact.files[file]);
}

test('same recipe, CSS, manifest trace and clean verdict, different emitted element', () => {
  const input = delivery();
  assert.equal(audit(input).status, 'clean');
  change(input, 'h("small",', 'h("strong",');
  const result = audit(input);
  assert.equal(result.status, 'failed');
  assert.match(formatLint(result), /output-tag note/);
  const finding = result.findings.find(f => f.rule === 'output-tag');
  assert.equal(finding.actual, 'strong');
  assert.equal(finding.expected, 'small');
  assert.ok(finding.location.line && finding.location.column);
  assert.deepEqual(audit(input), result);
});

const sorter = { id: 'SortChoices', version: 2, platform: 'desktop',
  props: { options: { type: 'list', fields: { uid: { type: 'string' }, caption: { type: 'string' },
    locked: { type: 'boolean' }, visible: { type: 'boolean' } } }, chosen: { type: 'string' } },
  actions: { apply: ['string'], clear: ['string'] },
  root: { id: 'note', tag: 'section', children: [
    { id: 'choice', tag: 'button', repeat: 'options', key: 'item.uid', text: 'item.caption',
      selected: { eq: ['chosen', 'item.uid'] }, when: 'item.visible', disabled: 'item.locked',
      activate: { action: 'apply', args: ['item.uid'] } },
  ] } };

test('portable list guard, handler, argument, key and class are checked against input', () => {
  const original = delivery(sorter);
  assert.equal(audit(original).status, 'clean');
  for (const [before, after, rule] of [
    ['item["locked"] ? undefined : ', '', 'output-onClick'],
    ['item["locked"] ? undefined', 'item["visible"] ? undefined', 'output-onClick'],
    ['p["apply"]', 'p["clear"]', 'output-onClick'],
    ['(item["uid"])', '(item["caption"])', 'output-onClick'],
    ['"key": item["uid"]', '"key": item["caption"]', 'output-key'],
    ['"uid", item =>', '"caption", item =>', 'output-repeat-key'],
    ['item["visible"] ?', 'item["locked"] ?', 'output-when'],
    ['"disabled": item["locked"]', '"disabled": false', 'output-disabled'],
    ['p["chosen"] === item["uid"]', 'p["chosen"] === item["caption"]', 'output-aria-pressed'],
    ['"oe-', '"wrong-', 'output-className'],
    ['"apply":["string"]', '"apply":[]', 'output-actions'],
  ]) {
    const input = structuredClone(original);
    change(input, before, after);
    const result = audit(input);
    assert.equal(result.status, 'failed', formatLint(result));
    assert.deepEqual(result.findings.map(f => f.rule), [rule], before);
  }
});

test('v1 preserves native disabled behavior and sibling order', () => {
  const input = delivery({ version: 1, platform: 'desktop', id: 'QuickLinks',
    root: { id: 'note', tag: 'nav', bindings: ['name'], children: [
      { id: 'one', tag: 'span', bindings: [], children: [] },
      { id: 'two', tag: 'div', bindings: [], children: [] },
      { id: 'pick', tag: 'button', repeat: 'items', key: 'item.id', bindings: ['title', 'current', 'activate', 'disabled'],
        text: 'item.label', children: [] },
    ] } });
  const ok = audit(input);
  assert.equal(ok.status, 'clean', formatLint(ok));
  change(input, 'h("span", {}), h("div", {})', 'h("div", {}), h("span", {})');
  change(input, 'disabled: item.disabled', 'disabled: false');
  change(input, 'onSelect(item.id)', 'onSelect(item.label)');
  change(input, 'key: item.id', 'key: item.label');
  assert.deepEqual(audit(input).findings.map(f => [f.rule, f.part]), [
    ['output-tag', 'one'], ['output-tag', 'two'], ['output-key', 'pick'],
    ['output-onClick', 'pick'], ['output-disabled', 'pick'],
  ]);
});

test('resolved parent variant and allowed default remain bound to the complete recipe', () => {
  const base = { ...tag, variants: ['quiet', 'loud'], variant: 'quiet',
    props: { text: { type: 'string', default: 'Info' } }, overrides: ['text'] };
  const recipe = { version: 2, platform: 'desktop', id: 'Credit', parent: base.id,
    delta: { variant: 'loud', defaults: { text: 'Credit' } } };
  const policy = { requiredParent: base.id };
  const input = { ...delivery(recipe, { Footnote: base }), policy };
  assert.equal(audit(input).status, 'clean');
  change(input, '"data-variant": "loud"', '"data-variant": "quiet"');
  change(input, '"default":"Credit"', '"default":"Info"');
  assert.deepEqual(audit(input).findings.map(f => f.rule), ['output-props', 'output-data-variant']);
  const check = artifact => audit({ ...input, type: 'recipe', artifact });
  assert.equal(check(input.ir).status, 'clean');
  assert.equal(check(request().ir).findings[0].rule, 'whole-recipe-required');
  assert.equal(check({ ...input.ir, recipe: { ...recipe, root: base.root } }).status, 'failed');
  assert.deepEqual(audit({ ...input, type: 'recipe', artifact: input.ir, parents: {} }).missingChecks, ['missing-parent']);
});

test('roles, behavior and missing evidence survive independently', () => {
  const input = delivery();
  change(input, 'p["text"]', '"changed"');
  change(input, '--tones-desktop-caption', '--tones-desktop-border', 'components.css');
  const wrong = audit(input);
  assert.deepEqual(wrong.findings.map(f => f.rule), ['wrong-role', 'output-content']);
  const missing = audit({ ...input, catalog: { ...catalog, tones: { desktop: { caption: ink } } } });
  assert.equal(missing.status, 'failed');
  assert.deepEqual(missing.missingChecks, ['missing-dependency']);
  change(input, '--tones-desktop-border', '--tones-desktop-caption', 'components.css');
  assert.deepEqual(audit(input).findings.map(f => f.rule), ['output-content']);
});

test('extra code, changed helpers, unsupported syntax or missing input cannot certify delivery', () => {
  for (const [before, after] of [
    ['p["text"]', '(() => { throw Error("do not run"); })()'],
    ['return render(item);', 'return null;'],
    ['return h(', 'return h(('],
    ['return h(', 'globalThis.__unexpected = 1; return h('],
  ]) {
    const input = delivery();
    change(input, before, after);
    const result = audit(input);
    assert.equal(result.status, 'incomplete', formatLint(result));
    assert.deepEqual(result.missingChecks, ['unsupported-js']);
  }
  const input = delivery();
  delete input.artifact.files['components.js'];
  assert.deepEqual(audit(input).missingChecks, ['missing-js']);
  assert.equal(audit({ ...input, ir: undefined }).status, 'incomplete');
});

test('the event handoff cannot silently disagree with the verified module', () => {
  const input = delivery(sorter);
  input.artifact.manifest.trace[1].action = { action: 'clear', args: ['item.uid'] };
  input.artifact.bindings[0].selector = '.other';
  const report = audit(input);
  assert.equal(report.status, 'failed');
  assert.deepEqual(report.findings.map(f => f.rule), ['output-bindings', 'trace-node']);
  assert.equal(report.findings[1].location.pointer, '/manifest/trace/1');
});
