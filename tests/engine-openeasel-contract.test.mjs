import assert from 'node:assert/strict';
import test from 'node:test';
import { audit } from '../atelier-engine/lib/openeasel-audit.mjs';
import { convert } from '../atelier-engine/lib/openeasel-convert.mjs';
import { generate } from '../atelier-engine/lib/openeasel-generate.mjs';
import { hash } from '../atelier-engine/lib/openeasel-lint.mjs';
import { scoped } from './fixtures/openeasel-scoped.mjs';
import { choices, notice, quiet } from './fixtures/openeasel-portable.mjs';

function delivery(recipe, parents = {}) {
  const fixture = scoped();
  const { catalog, bindings } = fixture;
  const { ir } = convert(fixture);
  if (recipe) {
    ir.recipe = structuredClone(recipe);
    delete ir.gate.structure;
    ir.gate.parents = hash(parents);
    if (recipe === notice) {
      bindings[0].part = ir.styles[0].node = 'heading';
      ir.gate.bindings = hash(bindings);
    }
  }
  const request = { ir, catalog, bindings, parents, platform: 'desktop' };
  const artifact = generate(request);
  assert.equal(artifact.status, 'clean');
  const input = { ...request, type: 'delivery', artifact };
  assert.equal(audit(input).status, 'clean');
  return input;
}

function reject(original, change, rule) {
  const input = structuredClone(original);
  change(input.artifact, input);
  const { status, findings } = audit(input);
  assert.notEqual(status, 'clean', rule);
  assert.ok(findings.some(f => f.rule === rule), JSON.stringify(findings));
}

function edit(file, before, after) {
  return ({ files, manifest }) => {
    assert.ok(files[file].includes(before), before);
    files[file] = files[file].replace(before, after);
    manifest.files[file] = hash(files[file]);
  };
}

const dts = 'components.d.ts';
const js = 'components.js';

test('file and manifest inventory is closed, including repinned files', () => {
  for (const original of [delivery(), delivery(choices)]) {
    reject(original, o => { delete o.files[dts]; delete o.manifest.files[dts]; }, 'output-files');
    reject(original, o => { o.files['other.js'] = ''; o.manifest.files['other.js'] = hash(''); }, 'output-files');
    reject(original, o => { o.manifest.other = true; }, 'manifest-keys');
    reject(original, o => { o.manifest.files.extra = hash(''); }, 'manifest-files');
    for (const key of ['catalog', 'platform', 'ir', 'bindings', 'recipe', 'parents', 'types', 'version', 'target']) {
      reject(original, o => { o.manifest[key] = 'different'; }, 'manifest-' + key);
    }
    for (const file of Object.keys(original.artifact.files)) {
      reject(original, o => { o.files[file] += '\n'; }, 'manifest-digest');
    }
    for (const key of ['status', 'distribution']) {
      reject(original, o => { o[key] = 'different'; }, 'output-' + key);
    }
    for (const key of ['audit', 'output']) {
      reject(original, o => { o[key].status = 'failed'; }, 'output-status');
    }
  }
});

test('public declarations remain bound even after updating their digest', () => {
  const legacy = delivery();
  const child = delivery(quiet, { choices });
  for (const [input, before, after] of [
    [legacy, 'id: string): void', 'id: number): void'],
    [legacy, 'readonly Item[]', 'Item[]'],
    [child, 'arg0: string', 'arg0: number'],
    [child, '"disabled"?: boolean', '"disabled": boolean'],
    [child, '"label"?: string', '"label": string'],
    [child, '"active"?: string', '"active"?: string; "active"?: string'],
    [child, 'export interface Props', 'export interface Props extends Extra'],
    [child, 'export default', 'export type Extra = unknown; export default'],
    [child, 'export default', 'export'],
    [child, 'import type', '/// <reference path="extra.d.ts" />\nimport type'],
    [delivery(notice), '"suffix"?: ReactElement', '"suffix"?: string'],
  ]) reject(input, edit(dts, before, after), 'output-declarations');

  const variant = structuredClone(choices);
  variant.props.mode = { type: 'enum', values: ['a', 'b'] };
  variant.props.items.fields.size = { type: 'enum', values: ['wide'] };
  const options = delivery(variant);
  reject(options, edit(dts, '"a" | "b"', '"a" | "c"'), 'output-declarations');
  reject(options, edit(dts, '"wide"', 'string'), 'output-declarations');
});

test('a fresh manifest pin cannot authorize a stale or missing validation gate', () => {
  for (const [input, keys] of [[delivery(), ['status', 'structure', 'catalog', 'bindings']],
    [delivery(quiet, { choices }), ['parents']]]) {
    for (const key of keys) {
      for (const mode of ['missing', 'stale']) {
        reject(input, (o, { ir }) => {
          if (mode === 'missing') delete ir.gate[key];
          else ir.gate[key] = 'failed';
          o.manifest.ir = hash(ir);
        }, 'gate-' + key);
      }
    }
  }
  reject(delivery(), (o, { ir }) => { ir.extra = true; o.manifest.ir = hash(ir); }, 'ir-fields');
  reject(delivery(choices), (o, { ir }) => {
    ir.styles[0].extra = true;
    o.manifest.ir = hash(ir);
  }, 'ir-style-fields');
});

test('TypeScript-only annotations in JavaScript are never valid ESM', () => {
  const modern = delivery(choices);
  reject(modern, edit(js, '() => p[', '(): void => p['), 'unsupported-js');
  reject(modern, edit(js, 'item => h(', '(item): never => h('), 'unsupported-js');
  reject(delivery(), edit(js, '() => onSelect', '(): void => onSelect'), 'unsupported-js');
});
