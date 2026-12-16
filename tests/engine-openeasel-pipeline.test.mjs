import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { convert } from '../atelier-engine/lib/openeasel-convert.mjs';
import { generate } from '../atelier-engine/lib/openeasel-generate.mjs';
import { lint } from '../atelier-engine/lib/openeasel-lint.mjs';
import { scoped } from './fixtures/openeasel-scoped.mjs';

const cli = fileURLToPath(new URL('../atelier-engine/cli.mjs', import.meta.url));
function run(args, request, expected) {
  const result = spawnSync(process.execPath, [cli, ...args], { input: JSON.stringify(request), encoding: 'utf8' });
  assert.equal(result.status, expected, result.stderr || result.stdout);
  return args.includes('--human') ? result.stdout : JSON.parse(result.stdout);
}

test('convert, lint and generate preserve the same role through a source-free target', () => {
  const input = scoped();
  const { catalog, bindings } = input;
  const first = convert(input);
  assert.equal(first.status, 'clean', JSON.stringify(first));
  assert.deepEqual(run(['convert'], input, 0), first);
  const request = { ir: first.ir, catalog, bindings, policy: { catalogPin: first.manifest.catalog } };
  const audit = { type: 'ir', artifact: first.ir, catalog, bindings, platform: 'desktop' };
  assert.deepEqual(run(['lint'], audit, 0), first.irAudit);
  const generated = generate(request);
  assert.equal(generated.status, 'clean', JSON.stringify(generated));
  assert.deepEqual(run(['generate'], request, 0), generated);
  const css = generated.files['components.css'];
  assert.match(css, /^\.oe-[a-f0-9]{16}-1\{color:var\(--ink-shared-title\)\}\n$/);
  const rename = structuredClone(request);
  rename.ir.recipe.kind = 'alternative';
  assert.deepEqual(generate(rename).files, generated.files);
  rename.ir.recipe.id = 'different';
  assert.notEqual(generate(rename).files['components.css'], css);
  rename.ir.extra = 'not allowed';
  assert.throws(() => generate(rename), /unexpected IR field/);
  assert.doesNotMatch(generated.files['components.js'], /openeasel|\.jsx/);
  const changed = css.replace('title', 'icon');
  const fault = { ...audit, bindings: generated.bindings, type: 'emitted-css', artifact: changed };
  assert.equal(lint(fault).status, 'failed');
  assert.match(run(['lint', '--human'], fault, 1), /wrong-role/);
  assert.equal(run(['lint'], { ...fault, bindings: [] }, 2).status, 'incomplete');
});

test('ambiguous source, lost binding, invalid action or wrong owner cannot generate a clean candidate', () => {
  const input = scoped();
  const { catalog, bindings, source, css } = input;
  const { ir } = convert(input);
  assert.equal(convert({ ...input, css: css + css }).status, 'incomplete');
  assert.equal(convert({ ...input, source: source.replace('title', 'other') }).status, 'incomplete');
  assert.equal(convert({ ...input, css: css.replace('shared-title', 'shared-icon') }).status, 'failed');
  assert.throws(() => generate({ ir, catalog, bindings: [{ ...bindings[0], property: '}body{' }] }), /unsupported binding/);
  const bad = structuredClone(ir);
  bad.recipe.root.children[0].bindings = ['activate'];
  assert.throws(() => generate({ ir: bad, catalog, bindings }), /disabled/);
  ir.styles[0].role = '{ink.shared.icon}';
  const held = generate({ ir, catalog, bindings });
  assert.equal(held.status, 'failed');
  assert.equal(held.files, undefined);
});

test('source holds survive serialization and a later caller cannot switch purpose, state or platform', () => {
  const input = scoped();
  const { catalog, bindings, css, source } = input;
  const request = props => ({ catalog, bindings, ir: JSON.parse(JSON.stringify(convert({ ...input, ...props }).ir)) });
  for (const props of [{ css: css + '.other{color:red}' }, { source: source.replace('title', 'other') },
    { region: { ...input.region, platform: 'mobile' } }]) {
    assert.equal(generate(request(props)).files, undefined);
  }
  // Convert reads the platform from the job: a mobile job converts a mobile recipe,
  // and no later caller can switch the converted platform.
  assert.equal(request({ platform: 'mobile' }).ir.recipe.platform, 'mobile');
  assert.throws(() => convert({ ...input, platform: undefined }), /convert needs the job platform: desktop or mobile/);
  const switched = request({});
  switched.ir.recipe.platform = 'mobile';
  assert.deepEqual(generate(switched).gaps, ['converted platform changed']);
  const clean = request({});
  for (const edit of [{ state: 'hover' }, { property: 'gap' }, { selector: '.other' }]) {
    assert.equal(generate({ ...clean, bindings: [{ ...bindings[0], ...edit }] }).status, 'failed');
  }
  const gap = { ...input, css: css.replace('color', 'gap'), bindings: [{ ...bindings[0], property: 'gap' }] };
  assert.equal(convert(gap).status, 'failed');
  delete clean.ir.gate;
  assert.equal(generate(clean).status, 'incomplete');
  const facts = run(['inventory'], { files: { 'source.jsx': source }, entry: 'source.jsx' }, 0);
  assert.equal(facts.replay.ok, true);
  assert.deepEqual(facts.occurrences, convert(input).facts.occurrences);
  assert.equal(run(['inventory'], { files: {}, entry: 'missing' }, 2).status, 'incomplete');
});
