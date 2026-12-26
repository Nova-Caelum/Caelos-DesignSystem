// The engine has one way to make a component: a recipe card. A job that still names a generator is refused.
// The older OpenEasel steps are in no chain. Their files stay, and the tests below run them directly.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { platformOf } from '../atelier-engine/lib/catalog-platform.mjs';
import { readJob } from '../atelier-engine/lib/chain.mjs';
import { openeaselLand } from '../atelier-engine/steps/openeasel-land.mjs';
import { buildRequest, openeaselRequest } from '../atelier-engine/steps/openeasel-request.mjs';
import { openeaselTemplate } from '../atelier-engine/steps/openeasel-template.mjs';
import { overline, overlineBindings, overlineStyles } from './fixtures/openeasel-mobile.mjs';
import { scoped } from './fixtures/openeasel-scoped.mjs';
import { buildOlderButton } from './helpers/older-button.mjs';
import { readTiers, resolveChain, tokenIndex } from '../scripts/gap-repair.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

function folder(t, prefix) {
  const made = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(made, { recursive: true, force: true }));
  return made;
}

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

// A mobile practice list bound to the scoped catalog, whose every token states shared.
const practice = {
  name: 'Practice',
  recipe: { id: 'practice', version: 1, platform: 'mobile', root: { id: 'n1', tag: 'nav', bindings: ['name'], children: [
    { id: 'n2', tag: 'button', repeat: 'items', key: 'item.id', bindings: ['disabled', 'activate'], text: 'item.label', children: [] },
  ] } },
  styles: [{ node: 'n2', role: '{ink.shared.title}' }, { node: 'n2', role: '{ink.shared.title}' }],
  bindings: [
    { part: 'n2', state: 'default', property: 'color', pointer: '/styles/0/role', purpose: '/purposes/title' },
    { part: 'n2', state: 'pressed', property: 'color', pointer: '/styles/1/role', purpose: '/purposes/title' },
  ],
};

function job(t, settings, components = [practice]) {
  const jobFolder = folder(t, 'engine-switch-job-');
  writeJson(path.join(jobFolder, 'job.json'), { id: 'switch-test', chain: 'apply', ...settings });
  if (components) writeJson(path.join(jobFolder, 'openeasel.json'), { components });
  return jobFolder;
}

// A throwaway copy of this checkout as a Git repository, with the scoped catalog beside
// the real one, so the land step can build and commit into a package. It is built from
// the files on disk, so it works in the pre-commit hook's snapshot, which is not Git.
function packageCheckout(t, prepare = () => {}) {
  const checkout = path.join(folder(t, 'engine-switch-package-'), 'repo');
  cpSync(repository, checkout, { recursive: true, filter: (file) => !['node_modules', '.git'].includes(path.basename(file)) });
  writeJson(path.join(checkout, 'token_catalog', '01-scoped.tokens.json'), scoped().catalog);
  const modules = [path.join(repository, 'node_modules'), process.env.NODE_PATH].find((place) => place && existsSync(place));
  assert.ok(modules, 'no node_modules found next to the repository or in NODE_PATH');
  symlinkSync(modules, path.join(checkout, 'node_modules'), 'dir');
  prepare(checkout);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  for (const args of [['init', '--quiet'], ['config', 'user.name', 'switch-test'], ['config', 'user.email', 'switch-test@example.invalid'],
    ['config', 'gc.auto', '0'], ['config', 'maintenance.auto', 'false'], ['add', '--all'], ['commit', '--quiet', '--no-verify', '-m', 'package fixture']]) {
    const result = spawnSync('git', args, { cwd: checkout, env, encoding: 'utf8' });
    assert.equal(result.status, 0, `git ${args[0]}: ${result.stderr}`);
  }
  return checkout;
}

const git = (checkout, ...args) => spawnSync('git', args, { cwd: checkout, encoding: 'utf8' }).stdout.trim();
const installedFiles = (name) => [`openeasel/${name}.json`, ...['js', 'd.ts', 'css'].map((extension) => `generated/components/${name}.${extension}`)];

test('a job that names a generator is refused with a plain message, also with the older default', (t) => {
  for (const generator of ['openeasel', 'templates', null]) {
    const jobFolder = folder(t, 'engine-switch-refused-');
    writeJson(path.join(jobFolder, 'job.json'), { id: 'old', chain: 'apply', generator });
    assert.throws(() => readJob(jobFolder),
      new RegExp(`names the generator ${JSON.stringify(generator)}, and the engine has one way to make a component now: a recipe card\\. Remove "generator" from job\\.json and start a new job`, 'u'));
    const run = spawnSync(process.execPath, [path.join(repository, 'atelier-engine/cli.mjs'), 'run', '--job', jobFolder, '--model', 'fixture-model'], { encoding: 'utf8' });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /names the generator/u);
    assert.equal(existsSync(path.join(jobFolder, 'chain.json')), false, 'nothing of the job starts');
  }
});

// The Run 7 records, cut to the declarations of the occurrences the committed sign-off
// names (tests/fixtures/openeasel-seam, verbatim, with the source file's sha256).
const seamRecords = new URL('./fixtures/openeasel-seam/chat-list-sheet.records.json', import.meta.url);
const signoff = JSON.parse(readFileSync(path.join(repository, 'token_catalog', 'gap-repair.signoff.json'), 'utf8'));

test('the request joins each sign-off role with the state its records state, and a purpose only where the catalog signs one off', () => {
  const records = { scopes: [{ frame: { declarations: [
    { occurrence: 'a', selectors: ['.item'], state: [], condition: [] },
    { occurrence: 'b', selectors: ['.item:active'], state: [':active'], condition: ['@media (min-width: 600px)'] },
    { occurrence: 'c', selectors: ['.item:not(.x)'], state: [':not'], condition: [] },
  ] } }] };
  const gaps = [
    { occurrence: 'a', component: 'Row', part: 'item', property: 'color', bindings: [{ role: 'ink.a' }, { role: null }] },
    { occurrence: 'b', component: 'Row', part: 'item', property: 'color', bindings: [{ role: 'ink.b' }] },
    { occurrence: 'c', component: 'Row', part: 'item', property: 'color', bindings: [{ role: 'ink.c' }] },
    { occurrence: 'd', component: 'Row', part: 'item', property: 'color', bindings: [{ role: 'ink.d' }] },
    { occurrence: 'a', component: null, part: 'item', property: 'color', bindings: [{ role: 'ink.e' }] },
  ];
  const request = buildRequest({ platform: 'mobile', signoff: { gaps }, records,
    catalog: { purposes: { Row: { 'item-pressed-color': '{ink.b}' } } } });
  assert.deepEqual(request.components, [{ name: 'Row', styles: [{ node: 'item', role: '{ink.a}' }, { node: 'item', role: '{ink.b}' }], bindings: [
    { part: 'item', state: 'default', property: 'color', selector: '.item', pointer: '/styles/0/role' },
    { part: 'item', state: 'pressed', property: 'color', selector: '.item:active', condition: ['@media (min-width: 600px)'],
      pointer: '/styles/1/role', purpose: '/purposes/Row/item-pressed-color' },
  ] }]);
  assert.deepEqual(request.unplaced, [
    { occurrence: 'c', reason: 'its selector [".item:not(.x)"] states no generation state' },
    { occurrence: 'd', reason: 'the records hold no declaration for it' },
    { occurrence: 'a', reason: 'the sign-off names no component' },
  ]);
});

// The seam: the switch-on rows after the model Integrate step, on the Run 7 records and
// the committed sign-off. The request row writes openeasel.json; the sheet has no
// reviewed recipe and no signed-off purpose, so generation refuses it with every reason
// named, and nothing is installed.
test('seam: on the Run 7 records the request row writes openeasel.json and generation refuses the sheet with named reasons', (t) => {
  const jobFolder = job(t, { platform: 'mobile' }, null);
  writeJson(path.join(jobFolder, 'integrate.json'), { jobId: 'switch-test', drafts: [], gaps: [] });
  writeFileSync(path.join(jobFolder, 'semantic-scopes.json'), readFileSync(seamRecords));
  openeaselRequest({ jobFolder });
  const request = JSON.parse(readFileSync(path.join(jobFolder, 'openeasel.json'), 'utf8'));
  assert.equal(request.platform, 'mobile');
  assert.deepEqual(request.pins, { integrate: sha(path.join(jobFolder, 'integrate.json')), records: sha(seamRecords),
    signoff: sha(path.join(repository, 'token_catalog', 'gap-repair.signoff.json')) });
  const [sheet] = request.components;
  assert.deepEqual(request.components.map(({ name }) => name), ['ChatListSheet']);
  // Every sign-off occurrence is placed or listed. A selector the generation grammar
  // cannot state (a descendant, a group, an attribute, :not) is listed, not guessed.
  const placed = new Set(signoff.gaps.map(({ occurrence }) => occurrence));
  for (const { occurrence } of request.unplaced) placed.delete(occurrence);
  const roles = signoff.gaps.filter(({ occurrence }) => placed.has(occurrence)).flatMap(({ bindings }) => bindings).filter(({ role }) => role);
  assert.equal(sheet.bindings.length, roles.length);
  assert.ok(sheet.bindings.length > 50, String(sheet.bindings.length));
  assert.ok(sheet.bindings.every(({ purpose }) => purpose === undefined), 'the real catalog signs off no purpose yet');
  assert.equal(request.unplaced.filter(({ reason }) => reason === 'the sign-off names no component').length, 1);
  const selectors = request.unplaced.filter(({ reason }) => reason !== 'the sign-off names no component');
  assert.ok(selectors.length > 0);
  for (const { reason } of selectors) assert.match(reason, /^its selector \[".+"\] states no generation state$/s);

  assert.throws(() => openeaselTemplate({ jobFolder }),
    /OpenEasel refused 1 of 1 component\(s\): ChatListSheet: no recipe JSON: \d+ bound value\(s\) but nothing states the parts to generate/);
  const [drafted] = JSON.parse(readFileSync(path.join(jobFolder, 'template-drafts.json'), 'utf8')).components;
  assert.equal(drafted.status, 'refused');
  assert.ok(drafted.reasons.includes('missing-purpose backdrop (review)'));
  // A value's platform is known only from a declaration (CLS-177). Lint refuses exactly
  // the links of these chains that the real catalog leaves undeclared, and no others.
  const tiers = readTiers(repository);
  const tokens = tokenIndex(tiers);
  const undeclared = [...new Set(sheet.styles.flatMap(({ role }) => resolveChain(tokens, role.slice(1, -1)).chain)
    .filter((link) => platformOf(Object.values(tiers), link) === null))].sort();
  assert.ok(undeclared.length > 0);
  assert.deepEqual(drafted.reasons.filter((reason) => reason.startsWith('unknown-platform')).sort(),
    undeclared.map((link) => `unknown-platform {${link}} (incomplete)`));
  assert.equal(existsSync(path.join(jobFolder, 'template-land.json')), false);
});

test('the older OpenEasel steps: land installs a clean component where template-land installs, commits it, and the build reproduces it byte for byte', (t) => {
  const checkout = packageCheckout(t, buildOlderButton);
  const base = git(checkout, 'rev-parse', 'HEAD');
  const jobFolder = job(t, { platform: 'mobile' });
  const drafts = openeaselTemplate({ jobFolder, checkout });
  assert.equal(drafts.components[0].status, 'clean');
  const landed = openeaselLand({ jobFolder, checkout });
  assert.deepEqual(landed, { generator: 'openeasel', platform: 'mobile', landed: [], components: [{ name: 'Practice',
    source: 'openeasel/Practice.json', installed: installedFiles('Practice').slice(1) }] });
  assert.equal(git(checkout, 'log', '-1', '--format=%s'), 'engine: switch-test openeasel Practice');
  assert.deepEqual(git(checkout, 'diff', '--name-only', base, 'HEAD').split('\n').sort(),
    [...installedFiles('Practice'), 'generated/components/index.ts'].sort());
  assert.equal(git(checkout, 'status', '--porcelain'), '');
  for (const extension of ['js', 'd.ts', 'css']) {
    assert.equal(readFileSync(path.join(checkout, 'generated', 'components', `Practice.${extension}`), 'utf8'),
      drafts.components[0].files[`components.${extension}`]);
  }
  assert.match(readFileSync(path.join(checkout, 'generated', 'components', 'index.ts'), 'utf8'),
    /export \{ Button \} from '\.\/Button';\nimport '\.\/Practice\.css';\nexport \{ default as Practice \} from '\.\/Practice';\n/);
  // check:generated rebuilds from the committed sources: a second build changes nothing.
  assert.equal(spawnSync('npm', ['run', 'build:components'], { cwd: checkout, encoding: 'utf8' }).status, 0);
  assert.equal(git(checkout, 'status', '--porcelain'), '');
});

test('the older OpenEasel steps: a refused or unsourced component lands nothing, and a literal in an installed source is refused by the build', (t) => {
  const checkout = packageCheckout(t);
  const base = git(checkout, 'rev-parse', 'HEAD');
  const hover = structuredClone(practice);
  hover.bindings[1].state = 'hover';
  const desktop = { ...structuredClone(practice), name: 'Desktop' };
  desktop.recipe.platform = 'desktop';
  const jobFolder = job(t, { platform: 'mobile' }, [hover, desktop, { name: 'Missing', bindings: [{}] }]);
  assert.throws(() => openeaselTemplate({ jobFolder, checkout }), (error) => {
    assert.match(error.message, /^OpenEasel refused 3 of 3 component\(s\): /);
    assert.match(error.message, /Practice: unsupported binding 1: hover is not a mobile state/);
    assert.match(error.message, /Desktop: recipe platform "desktop" is not the job's mobile/);
    assert.match(error.message, /Missing: no recipe JSON: 1 bound value\(s\) but nothing states the parts to generate/);
    return true;
  });
  assert.throws(() => openeaselLand({ jobFolder, checkout }), /Practice was refused at generation; there is nothing to land/);
  const clean = job(t, { platform: 'mobile' });
  openeaselTemplate({ jobFolder: clean, checkout });
  writeJson(path.join(clean, 'openeasel.json'), { components: [] });
  assert.throws(() => openeaselLand({ jobFolder: clean, checkout }), /openeasel\.json has no source for Practice/);
  writeJson(path.join(jobFolder, 'template-drafts.json'), { generator: 'openeasel', components: [{ name: '../escape', status: 'clean' }] });
  assert.throws(() => openeaselLand({ jobFolder, checkout }), /component name "\.\.\/escape" is not PascalCase/);
  assert.equal(git(checkout, 'rev-parse', 'HEAD'), base);
  assert.equal(git(checkout, 'status', '--porcelain'), '');

  // The catalog is the one source of values: a literal in openeasel/<Name>.json is refused.
  const literal = { ...structuredClone(practice), name: 'Literal' };
  literal.styles[0].role = '#51369a';
  mkdirSync(path.join(checkout, 'openeasel'));
  writeJson(path.join(checkout, 'openeasel', 'Literal.json'), literal);
  const build = spawnSync('node', ['scripts/generate-components.mjs'], { cwd: checkout, encoding: 'utf8' });
  assert.equal(build.status, 0, build.stderr);
  assert.match(build.stdout, /- openeasel\/Literal\.json: literal n2 \(error\)/);
  assert.equal(existsSync(path.join(checkout, 'generated', 'components', 'Literal.js')), false);
});

test('the older OpenEasel steps: the job must declare a generation platform', (t) => {
  assert.throws(() => openeaselTemplate({ jobFolder: job(t, {}) }), /job\.json declares no platform/);
  assert.throws(() => openeaselTemplate({ jobFolder: job(t, { platform: 'shared' }) }),
    /job\.json platform: platform shared cannot be generated/);
});

test('the older OpenEasel step runs on the real catalog and names its refusal', (t) => {
  const jobFolder = job(t, { platform: 'mobile' },
    [{ name: 'Overline', recipe: overline, styles: overlineStyles, bindings: overlineBindings }]);
  assert.throws(() => openeaselTemplate({ jobFolder }),
    /OpenEasel refused 1 of 1 component\(s\): Overline: missing-purpose item \(review\); missing-purpose bar \(review\)/);
  const drafts = JSON.parse(readFileSync(path.join(jobFolder, 'template-drafts.json'), 'utf8'));
  assert.equal(drafts.generator, 'openeasel');
  assert.equal(drafts.components[0].status, 'refused');
});
