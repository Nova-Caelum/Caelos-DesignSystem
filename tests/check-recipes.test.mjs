import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as recipes from '../scripts/check-recipes.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
// The commit hook names the folder of the commit's own index here. Each folder in these tests has an index of its own.
delete process.env.CAELOS_CATALOG_GIT_ROOT;
const checker = path.join(root, 'scripts/check-recipes.mjs');
const catalog = 'token_catalog';
const pattern = 'patterns.shared.notice';
// Built at run time so the palette scan does not read test data as a product colour.
const black = `#${'0'.repeat(6)}`;

function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.CI;
  return env;
}

function fixture(t, {
  baseFields = {}, basePaint = false, baseSchema = (schema) => schema,
  checkerPath = checker, commit = true, tier = 4,
} = {}) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'catalog-recipe-test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const write = (file, value) => {
    const destination = path.join(cwd, file);
    mkdirSync(path.dirname(destination), { recursive: true });
    writeFileSync(destination, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const tierFile = `${catalog}/0${tier}-${tier === 3 ? 'overlays' : 'patterns'}.tokens.json`;
  function entry(fields = {}, description, paint = basePaint, paintValue = '{base.shared.ink}', tokenName = 'ink') {
    const notice = { $extensions: { 'app.caelos': { lifecycle: 'promoted', ...fields } } };
    if (description) notice.$description = description;
    if (paint) {
      notice[tokenName] = {
        $type: 'color', $value: paintValue,
        $extensions: { 'app.caelos': { lifecycle: 'promoted' } },
      };
    }
    write(tierFile, { [tier === 3 ? 'overlays' : 'patterns']: { shared: { notice } } });
  }
  mkdirSync(path.join(cwd, catalog));
  for (const file of ['recipe.schema.json', 'paint-families.json']) {
    copyFileSync(path.join(root, catalog, file), path.join(cwd, catalog, file));
  }
  const schemaFile = `${catalog}/recipe.schema.json`;
  write(schemaFile, baseSchema(JSON.parse(readFileSync(path.join(cwd, schemaFile), 'utf8'))));
  write(`${catalog}/tier-line.exceptions.json`, basePaint ? [`${pattern}.ink`] : []);
  write(`${catalog}/00-foundations.tokens.json`, {
    base: { shared: {
      ink: {
        $type: 'color', $value: black,
        $extensions: { 'app.caelos': { lifecycle: 'promoted' } },
      },
      space: { 'px-4': {
        $type: 'dimension', $value: '4px',
        $extensions: { 'app.caelos': { lifecycle: 'promoted' } },
      } },
    } },
  });
  write(`${catalog}/01-primitives.tokens.json`, {
    primitives: { shared: { ink: {
      $extensions: { 'app.caelos': { lifecycle: 'promoted' } },
      default: {
        $type: 'color', $value: '{base.shared.ink}',
        $extensions: { 'app.caelos': { lifecycle: 'promoted' } },
      },
    } } },
  });
  entry(baseFields);
  git('init', '-q');
  git('config', 'user.email', 'catalog-test@example.invalid');
  git('config', 'user.name', 'Catalog test');
  let base;
  if (commit) {
    git('add', '.');
    git('commit', '-qm', 'base');
    base = git('rev-parse', 'HEAD^{tree}');
  }
  const run = (...args) => spawnSync(process.execPath, [
    checkerPath, '--base', base ?? 'none', '--candidate', cwd, '--git-root', cwd, ...args,
  ], { cwd: root, encoding: 'utf8', env: cleanEnv() });
  const runNone = (...args) => spawnSync(process.execPath, [
    checkerPath, '--base', 'none', '--git-root', cwd, ...args,
  ], { cwd, encoding: 'utf8', env: cleanEnv({ CAELOS_CATALOG_GIT_ROOT: cwd }) });
  return { base, cwd, entry, git, run, runNone, tierFile, write };
}

function refused(result, rule, name = pattern) {
  assert.equal(result.status, 1, `expected refusal for ${rule}, got ${result.stdout}${result.stderr}`);
  assert.match(result.stderr, new RegExp(`${name.replaceAll('.', '\\.')}.*${rule}`));
}

function trustedFixture(t, requiredFields) {
  const trusted = mkdtempSync(path.join(tmpdir(), 'catalog-trusted-test-'));
  t.after(() => rmSync(trusted, { recursive: true, force: true }));
  mkdirSync(path.join(trusted, 'scripts'), { recursive: true });
  mkdirSync(path.join(trusted, catalog), { recursive: true });
  mkdirSync(path.join(trusted, 'templates'), { recursive: true });
  symlinkSync(path.join(root, 'node_modules'), path.join(trusted, 'node_modules'), 'dir');
  copyFileSync(checker, path.join(trusted, 'scripts/check-recipes.mjs'));
  mkdirSync(path.join(trusted, 'atelier-engine/lib'), { recursive: true });
  copyFileSync(path.join(root, 'atelier-engine/lib/git-candidate.mjs'), path.join(trusted, 'atelier-engine/lib/git-candidate.mjs'));
  for (const file of ['recipe.schema.json', 'paint-families.json']) {
    copyFileSync(path.join(root, catalog, file), path.join(trusted, catalog, file));
  }
  const marker = path.join(trusted, 'template-executed');
  writeFileSync(path.join(trusted, 'templates/notice.mjs'), [
    "import { writeFileSync } from 'node:fs';",
    `writeFileSync(${JSON.stringify(marker)}, 'executed');`,
    `export const requiredFields = ${JSON.stringify(requiredFields)};`,
    "throw new Error('template executed');",
  ].join('\n'));
  return { checkerPath: path.join(trusted, 'scripts/check-recipes.mjs'), marker, trusted };
}

test('readRequiredFields accepts either quote style and refuses computed values', () => {
  assert.equal(typeof recipes.readRequiredFields, 'function');
  assert.deepEqual(recipes.readRequiredFields("export const requiredFields = ['kind', 'layerOrder'];"),
    ['kind', 'layerOrder']);
  assert.deepEqual(recipes.readRequiredFields('export const requiredFields = ["kind", "layerOrder"];'),
    ['kind', 'layerOrder']);
  assert.deepEqual(recipes.readRequiredFields('export const requiredFields = [`kind`, `layerOrder`];'),
    ['kind', 'layerOrder']);
  assert.equal(recipes.readRequiredFields("export const requiredFields = [...base, 'x'];"), undefined);
  assert.equal(recipes.readRequiredFields('export const requiredFields = fields;'), undefined);
});

test('check:catalog template reading accepts single-quoted requiredFields', (t) => {
  const trusted = trustedFixture(t, ['tone']);
  writeFileSync(path.join(trusted.trusted, 'templates/notice.mjs'),
    "export const requiredFields = ['tone'];\n");
  const { entry, run } = fixture(t, { checkerPath: trusted.checkerPath });
  entry({ kind: 'notice', madeOf: ['primitives.shared.ink'], tone: 'neutral' }, 'changed');
  const result = run();
  assert.equal(result.status, 0, result.stderr);
});

test('A1 reads tier data from an explicit candidate outside the trusted root', (t) => {
  const { entry, run } = fixture(t);
  entry({ kind: 'notice', madeOf: ['primitives.shared.ink'] }, undefined, true);
  refused(run(), 'sys.*theme role');
});

test('A2 reads trusted templates statically and never executes candidate or trusted modules', (t) => {
  const trusted = trustedFixture(t, ['tone']);
  const { cwd, entry, run } = fixture(t, { checkerPath: trusted.checkerPath });
  const candidateMarker = path.join(cwd, 'candidate-template-executed');
  mkdirSync(path.join(cwd, 'templates'));
  writeFileSync(path.join(cwd, 'templates/notice.mjs'), [
    "import { writeFileSync } from 'node:fs';",
    `writeFileSync(${JSON.stringify(candidateMarker)}, 'executed');`,
    'export const requiredFields = ["wrongField"];',
  ].join('\n'));
  entry({ kind: 'notice', madeOf: ['primitives.shared.ink'] }, 'changed');
  refused(run(), 'template requires tone');
  assert.equal(existsSync(trusted.marker), false);
  assert.equal(existsSync(candidateMarker), false);
  entry({ kind: 'notice', madeOf: ['primitives.shared.ink'], tone: 'neutral' }, 'changed');
  const result = run();
  assert.equal(result.status, 0, result.stderr);
});

test('A2 refuses a template declaration that is not an array of string literals', (t) => {
  const trusted = trustedFixture(t, ['tone']);
  writeFileSync(path.join(trusted.trusted, 'templates/notice.mjs'), 'export const requiredFields = getFields();\n');
  const { entry, run } = fixture(t, { checkerPath: trusted.checkerPath });
  entry({ kind: 'notice', madeOf: ['primitives.shared.ink'] }, 'changed');
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /export const requiredFields = \[<array of string literals>\];/);
});

test('A3 refuses an unsupported keyword in the candidate schema', (t) => {
  const { cwd, run, write } = fixture(t);
  const schema = JSON.parse(readFileSync(path.join(cwd, catalog, 'recipe.schema.json')));
  schema.properties.lifecycle.maxLength = 20;
  write(`${catalog}/recipe.schema.json`, schema);
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /maxLength.*lifecycle.*does not implement/);
});

test('A3 refuses a candidate schema required-list shrink', (t) => {
  const { cwd, run, write } = fixture(t);
  const schema = JSON.parse(readFileSync(path.join(cwd, catalog, 'recipe.schema.json')));
  schema.required = [];
  write(`${catalog}/recipe.schema.json`, schema);
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /required.*lifecycle.*restore/);
});

test('a schema marker loosened by a candidate is refused', (t) => {
  const cases = [
    ['madeOf', 'x-caelos-required-from-tier', (rule) => { delete rule['x-caelos-required-from-tier']; }],
    ['madeOf', 'x-caelos-required-from-tier', (rule) => { rule['x-caelos-required-from-tier'] += 1; }],
    ['kind', 'x-caelos-required-on-active-recipe', (rule) => { delete rule['x-caelos-required-on-active-recipe']; }],
    ['madeOf', 'x-caelos-ignore-for-change', (rule) => { rule['x-caelos-ignore-for-change'] = true; }],
    ['madeOf', 'x-caelos-ignore-for-change', (rule) => { rule['x-caelos-ignore-for-change'] = 1; }],
    ['kind', 'x-caelos-ignore-for-change', (rule) => { rule['x-caelos-ignore-for-change'] = 'yes'; }],
    ['kind', 'x-caelos-required-on-active-recipe', (rule) => { rule['x-caelos-required-on-active-recipe'] = 1; }],
    ['contents', 'x-caelos-recipe-tier', (rule) => { delete rule['x-caelos-recipe-tier']; }],
  ];
  for (const [property, marker, mutate] of cases) {
    const current = fixture(t);
    const schema = JSON.parse(readFileSync(path.join(current.cwd, catalog, 'recipe.schema.json')));
    mutate(schema.properties[property]);
    current.write(`${catalog}/recipe.schema.json`, schema);
    const result = current.run();
    assert.equal(result.status, 1, `expected ${property}.${marker} refusal, got ${result.stdout}${result.stderr}`);
    assert.match(result.stderr, new RegExp(`properties\\.${property}.*${marker}`));
  }
});

const loosenedKeywordCases = [
  ['enum', undefined, (schema) => { schema.properties.lifecycle.enum.push('retired'); }, 'lifecycle'],
  ['minItems', undefined, (schema) => { schema.properties.madeOf.minItems = 0; }, 'madeOf'],
  ['pattern', undefined, (schema) => { delete schema.properties.kind.pattern; }, 'kind'],
  ['minLength', undefined, (schema) => { schema.properties.draftedBy.minLength = 0; }, 'draftedBy'],
  ['maxItems', (schema) => { schema.properties.madeOf.maxItems = 4; },
    (schema) => { schema.properties.madeOf.maxItems = 5; }, 'madeOf'],
  ['const', (schema) => { schema.properties.draftedBy.const = 'catalog'; },
    (schema) => { delete schema.properties.draftedBy.const; }, 'draftedBy'],
  ['additionalProperties', (schema) => { schema.additionalProperties = false; },
    (schema) => { schema.additionalProperties = true; }, '<schema>'],
];

for (const [keyword, establish, loosen, property] of loosenedKeywordCases) {
  test(`a candidate cannot loosen schema keyword ${keyword}`, (t) => {
    const current = fixture(t, { baseSchema: (schema) => {
      establish?.(schema);
      return schema;
    } });
    const schema = JSON.parse(readFileSync(path.join(current.cwd, catalog, 'recipe.schema.json')));
    loosen(schema);
    current.write(`${catalog}/recipe.schema.json`, schema);
    const result = current.run();
    assert.equal(result.status, 1, `expected ${keyword} refusal, got ${result.stdout}${result.stderr}`);
    assert.match(result.stderr, new RegExp(`${property.replaceAll('.', '\\.')}.*${keyword}`));
  });
}

test('candidate schema tightening and a marked new property pass', (t) => {
  const current = fixture(t);
  const schema = JSON.parse(readFileSync(path.join(current.cwd, catalog, 'recipe.schema.json')));
  schema.properties.lifecycle.enum = ['draft', 'promoted'];
  schema.properties.draftedBy.minLength = 2;
  schema.properties.madeOf.minItems = 2;
  schema.properties.madeOf.maxItems = 8;
  schema.properties.madeOf['x-caelos-required-from-tier'] = 2;
  schema.additionalProperties = false;
  schema.properties.futureField = {
    type: 'string',
    const: 'future',
    'x-caelos-required-on-active-recipe': true,
  };
  current.write(`${catalog}/recipe.schema.json`, schema);
  const result = current.run();
  assert.equal(result.status, 0, result.stderr);
});

test('A3 refuses removed candidate paint families', (t) => {
  const { run, write } = fixture(t);
  write(`${catalog}/paint-families.json`, {
    type: { tokenTypes: ['fontFamily'], pathFamilies: ['type'] },
  });
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /paint family color.*restore/);
});

test('a removed paint tokenType is refused', (t) => {
  const { cwd, run, write } = fixture(t);
  const paint = JSON.parse(readFileSync(path.join(cwd, catalog, 'paint-families.json')));
  paint.type.tokenTypes = paint.type.tokenTypes.slice(1);
  write(`${catalog}/paint-families.json`, paint);
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /tokenType fontFamily was removed from type/);
});

test('a removed paint pathFamily is refused', (t) => {
  const { cwd, run, write } = fixture(t);
  const paint = JSON.parse(readFileSync(path.join(cwd, catalog, 'paint-families.json')));
  paint.color.pathFamilies = paint.color.pathFamilies.slice(1);
  write(`${catalog}/paint-families.json`, paint);
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /pathFamily color was removed from color/);
});

test('A4 refuses a symlinked candidate tier file without following it', (t) => {
  const { cwd, run, tierFile } = fixture(t);
  const outside = path.join(path.dirname(cwd), `${path.basename(cwd)}-tier.json`);
  t.after(() => rmSync(outside, { force: true }));
  writeFileSync(outside, '{}');
  unlinkSync(path.join(cwd, tierFile));
  symlinkSync(outside, path.join(cwd, tierFile));
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /symlink.*replace the symlink with a regular file/i);
});

test('A2 uses the trusted paint families when candidate rules try to redefine paint', (t) => {
  const { entry, runNone, write } = fixture(t, { commit: false });
  write(`${catalog}/paint-families.json`, {
    neutral: { tokenTypes: [], pathFamilies: ['neutral'] },
  });
  entry({}, undefined, true);
  refused(runNone(), 'sys.*theme role');
});

test('A2 uses the trusted schema when the candidate schema omits recipe rules', (t) => {
  const { runNone, write } = fixture(t, { commit: false });
  write(`${catalog}/recipe.schema.json`, {
    type: 'object', required: ['lifecycle'], properties: { lifecycle: { type: 'string' } },
  });
  write('match.json', { notice: pattern });
  refused(runNone('--paired', 'match.json'), 'requires madeOf');
});

test('B adding layerOrder makes an incomplete entry changed', (t) => {
  const { entry, run } = fixture(t);
  entry({ layerOrder: ['surface'] });
  refused(run(), 'requires madeOf');
});

test('B deleting madeOf makes an incomplete entry changed', (t) => {
  const { entry, run } = fixture(t, { baseFields: { madeOf: ['primitives.shared.ink'] } });
  entry();
  refused(run(), 'requires madeOf');
});

test('B adding gapFill makes an incomplete entry changed', (t) => {
  const { entry, run } = fixture(t);
  entry({ gapFill: 'reference' });
  refused(run(), 'requires madeOf');
});

test('B adding siblings makes an incomplete entry changed', (t) => {
  const { entry, run } = fixture(t);
  entry({ siblings: ['notice-alt'] });
  refused(run(), 'requires madeOf');
});

test('B changing only the description makes an incomplete entry changed', (t) => {
  const { entry, run } = fixture(t);
  entry({}, 'Changed recipe');
  refused(run(), 'requires madeOf');
});

test('B lifecycle, draftedBy and draftedAt alone do not make an entry changed', (t) => {
  const { entry, run } = fixture(t);
  entry({ lifecycle: 'draft', draftedBy: 'catalog', draftedAt: '2026-02-28T00:00:00Z' });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
});

test('C refuses tier 4 madeOf that names tier 0 paint', (t) => {
  const { entry, run } = fixture(t);
  entry({ kind: 'notice', madeOf: ['base.shared.ink'] });
  refused(run(), 'madeOf names base.shared.ink.*list a tier 1 or 2 entry instead');
});

test('C preserves exact exception references in madeOf', (t) => {
  const { entry, run, write } = fixture(t);
  entry({ kind: 'notice', madeOf: ['base.shared.ink'] }, undefined, true);
  write(`${catalog}/tier-line.exceptions.json`, [`${pattern}.ink`]);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
});

function paintFixture(t) {
  const { write, run, tierFile } = fixture(t);
  const $extensions = { 'app.caelos': { lifecycle: 'promoted' } };
  const paintNode = ($type, $value) => ({ $type, $value, $extensions });
  const ref = (type, name) => paintNode(type, '{' + name + '}');
  write(`${catalog}/00-paint.tokens.json`, {
    base: {
      radius: { md: paintNode('dimension', '12px') },
      type: { size: { md: paintNode('dimension', '12px') } },
      opacity: { faint: paintNode('number', 0.07) },
    },
    sys: { color: { ink: ref('color', 'base.shared.ink'), text: ref('color', 'base.shared.ink') } },
  });
  write(`${catalog}/00-paint.light.tokens.json`, { sys: { color: { ink: ref('color', 'base.shared.ink') } } });
  const recipe = (kind) => ({ 'app.caelos': { lifecycle: 'promoted', kind } });
  const graph = { $extensions: recipe('graph'), opacity: ref('number', 'base.opacity.faint') };
  const typography = { $extensions: recipe('typography'), tone: { muted: ref('color', 'sys.color.text') } };
  const primitives = (other = {}) => write(`${catalog}/01-primitives.tokens.json`, {
    primitives: { shared: { graph, typography, ...other } },
  });
  primitives();
  write(`${catalog}/02-controls.tokens.json`, {
    controls: { shared: { label: { $extensions: recipe('label'), text: ref('color', 'primitives.shared.typography.tone.muted') } } },
  });
  function check(name, value, madeOf) {
    write(tierFile, { patterns: { shared: { notice: {
      $extensions: { 'app.caelos': { lifecycle: 'draft', kind: 'notice', madeOf } },
      [name]: value,
    } } } });
    return run();
  }
  return { check, primitives, ref, paintNode, recipe };
}

test('theme roles stay distinct even with equal rendered colors and multiple modes', (t) => {
  const { check, ref } = paintFixture(t);
  const result = check('ink', ref('color', 'sys.color.ink'), ['sys.color.ink']);
  assert.equal(result.status, 0, result.stderr);
  refused(check('ink', ref('color', 'sys.color.ink'), ['primitives.shared.graph']), 'list the direct reference');
});

test('refuses literals, missing references and direct foundation colours', (t) => {
  const { check, ref, paintNode } = paintFixture(t);
  const madeOf = ['primitives.shared.typography'];
  refused(check('ink', paintNode('color', black), madeOf), 'single resolved paint reference');
  refused(check('ink', ref('color', 'sys.color.missing'), madeOf), 'single resolved paint reference');
  refused(check('ink', ref('color', 'base.shared.ink'), ['base.shared.ink']), 'sys.*theme role');
});

test('equal numbers do not let a font size stand in for a radius or vice versa', (t) => {
  const { check, ref } = paintFixture(t);
  const size = 'base.type.size.md';
  const radius = 'base.radius.md';
  const result = check('radius', ref('dimension', radius), [radius]);
  assert.equal(result.status, 0, result.stderr);
  refused(check('radius', ref('dimension', size), [size]), 'wrong paint property');
  refused(check('font-size', ref('dimension', radius), [radius]), 'wrong paint property');
});

test('lists every owner through aliases and refuses direct rebuilds even with madeOf', (t) => {
  const { check, ref } = paintFixture(t);
  const role = 'sys.color.text';
  const typography = 'primitives.shared.typography';
  const result = check('ink', ref('color', role), [role, typography]);
  refused(result, 'controls.shared.label.text.*primitives.shared.typography.tone.muted');
  assert.match(result.stderr, /madeOf.*different job.*Tier 1.*Review ambiguous/);
  const muted = ref('color', typography + '.tone.muted');
  refused(check('tone-muted', muted, ['controls.shared.label']), 'list the owner');
  const reuse = check('tone-muted', muted, [typography]);
  assert.equal(reuse.status, 0, reuse.stderr);
});

test('a grid opacity is not an edge strength. A distinct named Tier 1 role can share the value', (t) => {
  const { check, primitives, ref, recipe } = paintFixture(t);
  const opacity = ref('number', 'base.opacity.faint');
  refused(check('edge-strength', opacity, ['base.opacity.faint']), 'primitives.shared.graph.opacity');
  const grid = ref('number', 'primitives.shared.graph.opacity');
  refused(check('edge-strength', grid, ['primitives.shared.graph']), 'wrong-purpose');
  refused(check('opacity', grid, ['primitives.shared.graph']), 'review ambiguous');
  primitives({ edge: { $extensions: recipe('edge'), strength: opacity } });
  const reuse = check('edge-strength', ref('number', 'primitives.shared.edge.strength'), ['primitives.shared.edge']);
  assert.equal(reuse.status, 0, reuse.stderr);
});

test('D1 refuses a stale paint exception', (t) => {
  const { run, write } = fixture(t);
  write(`${catalog}/tier-line.exceptions.json`, [`${pattern}.missing`]);
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /stale exception patterns\.shared\.notice\.missing.*remove it from token_catalog\/tier-line\.exceptions\.json/);
});

test('D2 refuses changing the paint of an excepted token', (t) => {
  const { entry, run } = fixture(t, { baseFields: { kind: 'notice', madeOf: ['base.shared.ink'] }, basePaint: true });
  entry({ kind: 'notice', madeOf: ['base.shared.ink'] }, undefined, true, '{primitives.shared.ink.default}');
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /excepted token may not change its paint; move it to tier 1 or 2/);
});

const schemaCases = [
  ['type', { lifecycle: 3 }, /lifecycle violates its schema; expected string/],
  ['enum', { lifecycle: 'unknown' }, /lifecycle violates its schema; use one of/],
  ['minLength', { draftedBy: '' }, /draftedBy violates its schema; supply a non-empty string/],
  ['pattern', { kind: '123', madeOf: ['primitives.shared.ink'] }, /kind violates its schema; supply a structured identifier/],
  ['date-time format', { draftedAt: 'yesterday' }, /draftedAt violates its schema; supply a date and time with a timezone/],
  ['impossible calendar date', { draftedAt: '2026-02-30T00:00:00Z' }, /draftedAt violates its schema; supply a real calendar date/],
  ['minItems', { madeOf: [] }, /madeOf violates its schema; list at least one lower-tier entry/],
  ['uniqueItems', { madeOf: ['primitives.shared.ink', 'primitives.shared.ink'] }, /madeOf violates its schema; remove duplicate items/],
  ['items', { madeOf: [3] }, /madeOf violates its schema; expected string/],
  ['platform enum', { platform: 'tablet' }, /platform violates its schema; use one of/],
];

for (const [keyword, fields, message] of schemaCases) {
  test(`E enforces ${keyword}`, (t) => {
    const { entry, run } = fixture(t);
    entry(fields, 'changed');
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
  });
}

test('E enforces minProperties', (t) => {
  const { entry, run } = fixture(t, { tier: 3 });
  entry({ contents: {} }, 'changed');
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /contents violates its schema; describe the accepted contents as structured data/);
});

test('F refuses base none in a repository with commits', (t) => {
  const { cwd } = fixture(t);
  const result = spawnSync(process.execPath, [checker, '--base', 'none', '--git-root', cwd], {
    cwd, encoding: 'utf8', env: cleanEnv({ CAELOS_CATALOG_GIT_ROOT: cwd }),
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--base none is only for a repository's first commit; pass --base <ref>/);
});

test('F reads base HEAD from CAELOS_CATALOG_GIT_ROOT for a checkout snapshot', (t) => {
  const { cwd } = fixture(t);
  const snapshot = mkdtempSync(path.join(tmpdir(), 'catalog-recipe-snapshot-'));
  t.after(() => rmSync(snapshot, { recursive: true, force: true }));
  mkdirSync(path.join(snapshot, catalog));
  for (const file of [
    'recipe.schema.json', 'paint-families.json', 'tier-line.exceptions.json',
    '00-foundations.tokens.json', '01-primitives.tokens.json', '04-patterns.tokens.json',
  ]) {
    copyFileSync(path.join(cwd, catalog, file), path.join(snapshot, catalog, file));
  }
  const result = spawnSync(process.execPath, [checker, '--base', 'HEAD'], {
    cwd: snapshot, encoding: 'utf8', env: cleanEnv({ CAELOS_CATALOG_GIT_ROOT: cwd }),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Recipe schema and paint line passed/);
});

// The tier proof commits the first commit of a new repository through the hook on a CI runner,
// so CI alone does not refuse base none; a CI checkout always has commits.
test('F accepts base none on a repository with no commits when CI is set', (t) => {
  const { cwd } = fixture(t, { commit: false });
  const result = spawnSync(process.execPath, [checker, '--base', 'none', '--git-root', cwd], {
    cwd, encoding: 'utf8', env: { ...cleanEnv({ CAELOS_CATALOG_GIT_ROOT: cwd }), CI: '1' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /no base given: changed-entry rule skipped/);
});

test('F refuses base none without the hook marker', (t) => {
  const { cwd } = fixture(t, { commit: false });
  const result = spawnSync(process.execPath, [checker, '--base', 'none', '--git-root', cwd], {
    cwd, encoding: 'utf8', env: cleanEnv(),
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--base none is only for a repository's first commit/);
});

test('F accepts base none in a marked repository with no commits', (t) => {
  const { runNone } = fixture(t, { commit: false });
  const result = runNone();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /no base given: changed-entry rule skipped/);
});

test('F refuses base none with a candidate different from cwd', (t) => {
  const { cwd } = fixture(t, { commit: false });
  const result = spawnSync(process.execPath, [
    checker, '--base', 'none', '--candidate', cwd, '--git-root', cwd,
  ], { cwd: root, encoding: 'utf8', env: cleanEnv({ CAELOS_CATALOG_GIT_ROOT: cwd }) });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--base none is only for a repository's first commit/);
});

test('J1 does not split camelCase paint-family substrings', (t) => {
  const { entry, run, write } = fixture(t);
  entry({ kind: 'notice', madeOf: ['primitives.shared.ink'] }, 'changed', false);
  write(`${catalog}/04-patterns.tokens.json`, { patterns: { shared: { notice: {
    $extensions: { 'app.caelos': { lifecycle: 'promoted', kind: 'notice', madeOf: ['primitives.shared.ink'] } },
    inputType: {
      $type: 'dimension', $value: '{base.shared.space.px-4}',
      $extensions: { 'app.caelos': { lifecycle: 'promoted' } },
    },
  } } } });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
});

for (const name of ['fill-opacity', 'backdrop-blur', 'shell-radius']) {
  test(`J1 treats ${name} as a whole-word paint family`, (t) => {
    const { run, write } = fixture(t);
    write(`${catalog}/04-patterns.tokens.json`, { patterns: { shared: { notice: {
      $extensions: { 'app.caelos': { lifecycle: 'promoted', kind: 'notice', madeOf: ['primitives.shared.ink'] } },
      [name]: {
        $type: 'dimension', $value: '{base.shared.space.px-4}',
        $extensions: { 'app.caelos': { lifecycle: 'promoted' } },
      },
    } } } });
    refused(run(), 'single resolved paint reference');
  });
}

test('J2 permits display text keys but refuses prose sources and prose field names', (t) => {
  const trusted = trustedFixture(t, ['label', 'spec']);
  const { entry, run } = fixture(t, { checkerPath: trusted.checkerPath });
  const complete = { kind: 'notice', madeOf: ['primitives.shared.ink'], label: 'Visible label' };
  entry({ ...complete, spec: { label: 'Visible label', text: 'Visible text', title: 'Visible title', placeholder: 'Type here' } }, 'changed');
  let result = run();
  assert.equal(result.status, 0, result.stderr);
  entry({ ...complete, spec: { source: 'unstructured prose' } }, 'changed');
  refused(run(), 'uses prose as a source');
  entry({ ...complete, spec: { description: 'neutral' } }, 'changed');
  refused(run(), 'uses prose as a source');
});

test('K requires contents only when the kind template requires it', (t) => {
  const noContents = trustedFixture(t, ['tone']);
  const first = fixture(t, { checkerPath: noContents.checkerPath, tier: 3 });
  first.entry({ kind: 'notice', madeOf: ['primitives.shared.ink'], tone: 'neutral' }, 'changed');
  let result = first.run();
  assert.equal(result.status, 0, result.stderr);

  const withContents = trustedFixture(t, ['contents']);
  const second = fixture(t, { checkerPath: withContents.checkerPath, tier: 3 });
  second.entry({ kind: 'notice', madeOf: ['primitives.shared.ink'] }, 'changed');
  refused(second.run(), 'template requires contents', 'overlays.shared.notice');
});

test('F4 refuses a missing recipe record', (t) => {
  const { run, write } = fixture(t);
  write(`${catalog}/04-patterns.tokens.json`, { patterns: { shared: { notice: {
    ink: { $type: 'dimension', $value: '{base.shared.space.px-4}' },
  } } } });
  refused(run(), 'missing recipe record');
});

test('F4 follows paint through an untyped neutral alias chain', (t) => {
  const { run, write } = fixture(t);
  write(`${catalog}/02-controls.tokens.json`, { controls: { shared: { neutral: {
    $value: '{base.shared.ink}',
    $extensions: { 'app.caelos': { lifecycle: 'promoted' } },
  } } } });
  // The tier 4 token has no $type and a neutral name: only the reference chain makes it paint.
  write(`${catalog}/04-patterns.tokens.json`, { patterns: { shared: { notice: {
    $description: 'changed',
    $extensions: { 'app.caelos': { lifecycle: 'promoted', kind: 'notice', madeOf: ['primitives.shared.ink'] } },
    ground: { $value: '{controls.shared.neutral}', $extensions: { 'app.caelos': { lifecycle: 'promoted' } } },
  } } } });
  refused(run(), 'declares paint token patterns\\.shared\\.notice\\.ground');
});

test('F4 requires kind on an active recipe', (t) => {
  const { entry, run } = fixture(t);
  entry({ madeOf: ['primitives.shared.ink'] }, 'changed');
  refused(run(), 'requires kind');
});

test('an entry with a recipe card may lose its kind, and an entry with another file in recipes/ may not', (t) => {
  const madeOf = ['primitives.shared.ink'];
  const { cwd, entry, run, write } = fixture(t, { baseFields: { kind: 'notice', madeOf } });
  cpSync(path.join(root, 'recipes'), path.join(cwd, 'recipes'), { recursive: true });
  entry({ madeOf });
  refused(run(), 'requires kind');
  write(`recipes/${pattern}.yaml`, `id: ${pattern}\nstyles: {}\n`);
  refused(run(), 'requires kind');
  write(`recipes/${pattern}.yaml`, readFileSync(path.join(root, 'recipes/controls.shared.button-answer.yaml'), 'utf8')
    .replaceAll('controls.shared.button-answer', pattern));
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  entry({});
  refused(run(), 'requires madeOf');
});

test('an unpaired partial recipe may keep its missing kind while its contents change', (t) => {
  const partial = { status: 'partial', madeOf: ['primitives.shared.ink'] };
  const { entry, run, write } = fixture(t, { baseFields: partial, tier: 3 });
  const name = 'overlays.shared.notice';
  entry({ ...partial, contents: { slot: 'body' } });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  write('match.json', [name]);
  refused(run('--paired', 'match.json'), 'requires kind', name);
  entry({ ...partial, kind: '123' });
  refused(run(), 'kind violates its schema', name);
  entry({ status: 'partial' }, 'changed');
  refused(run(), 'requires madeOf', name);
  entry({ ...partial, madeOf: ['primitives.shared.missing'] });
  refused(run(), 'not a lower-tier entry', name);
});

test('changing status alone cannot activate a kindless partial recipe', (t) => {
  const madeOf = ['primitives.shared.ink'];
  const { entry, run } = fixture(t, { baseFields: { status: 'partial', madeOf } });
  entry({ status: 'canon', madeOf });
  refused(run(), 'requires kind');
  entry({ madeOf });
  refused(run(), 'requires kind');
});

test('partial status cannot grant a new exception to a kindless recipe', (t) => {
  const madeOf = ['primitives.shared.ink'];
  const { entry, run, write, tierFile } = fixture(t, { baseFields: { status: 'canon', madeOf } });
  entry({ status: 'partial', madeOf });
  refused(run(), 'requires kind');
  write(tierFile, { patterns: { shared: { added: {
    $extensions: { 'app.caelos': { lifecycle: 'promoted', status: 'partial', madeOf } },
  } } } });
  refused(run(), 'requires kind', 'patterns.shared.added');
});

test('claiming partial cannot remove a kind or exempt a previously active recipe', (t) => {
  const madeOf = ['primitives.shared.ink'];
  for (const baseFields of [{ status: 'partial', kind: 'notice' }, { status: 'canon' }, {}]) {
    const { entry, run } = fixture(t, { baseFields: { ...baseFields, madeOf } });
    entry({ status: 'partial', madeOf }, 'changed');
    refused(run(), 'requires kind');
  }
});

test('refuses a madeOf name that is not a lower-tier entry', (t) => {
  const { entry, run } = fixture(t);
  entry({ kind: 'notice', madeOf: ['primitives.shared.missing'] }, 'changed');
  refused(run(), 'madeOf names primitives\\.shared\\.missing, which is not a lower-tier entry');
});

test('refuses a tier file that exists at the base but not in the candidate', (t) => {
  const { cwd, run } = fixture(t);
  unlinkSync(path.join(cwd, catalog, '01-primitives.tokens.json'));
  const result = run();
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /01-primitives\.tokens\.json: missing tier input; restore the catalog file/);
});

test('refuses contents on an entry that is not a tier 3 group', (t) => {
  const { entry, run } = fixture(t);
  entry({ kind: 'notice', madeOf: ['primitives.shared.ink'], contents: { slot: 'body' } }, 'changed');
  refused(run(), 'contents belongs on a tier 3 shell');
});
