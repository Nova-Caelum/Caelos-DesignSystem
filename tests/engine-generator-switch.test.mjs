// The one switch: job.json "generator": "openeasel" runs Integrate before generation,
// writes openeasel.json from Integrate's script row, generates through OpenEasel and
// installs the output into the package; absent, the template path runs exactly as before.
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
import { chainSteps, jobGenerator, materializeChain, validateChain } from '../atelier-engine/lib/chain.mjs';
import { captureEngineOutputHashes } from '../atelier-engine/lib/evidence.mjs';
import { executeStep } from '../atelier-engine/lib/run.mjs';
import { openeaselLand } from '../atelier-engine/steps/openeasel-land.mjs';
import { buildRequest, openeaselRequest } from '../atelier-engine/steps/openeasel-request.mjs';
import { openeaselTemplate } from '../atelier-engine/steps/openeasel-template.mjs';
import { overline, overlineBindings, overlineStyles } from './fixtures/openeasel-mobile.mjs';
import { scoped } from './fixtures/openeasel-scoped.mjs';
import { buildOlderButton } from './helpers/older-button.mjs';
import { readTiers, resolveChain, tokenIndex } from '../scripts/gap-repair.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const source = (name) => JSON.parse(readFileSync(path.join(repository, 'atelier-engine', 'chains', `${name}.chain.json`), 'utf8'));
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
// The pre-commit snapshot is not a Git checkout, so tests record chain.json themselves.
const fixtureCommit = '1234567890abcdef1234567890abcdef12345678';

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

// Records the job's chain.json as ae run would, with the switch resolved.
function record(jobFolder) {
  const settings = JSON.parse(readFileSync(path.join(jobFolder, 'job.json'), 'utf8'));
  const generator = jobGenerator(settings);
  writeJson(path.join(jobFolder, 'chain.json'), { chain: settings.chain, commit: fixtureCommit,
    ...(generator === 'openeasel' && { generator }), steps: chainSteps(source(settings.chain), generator) });
}

function scopedCheckout(t) {
  const checkout = folder(t, 'engine-switch-checkout-');
  mkdirSync(path.join(checkout, 'token_catalog'));
  writeJson(path.join(checkout, 'token_catalog', '01-scoped.tokens.json'), scoped().catalog);
  return checkout;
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

// sha256 of JSON.stringify(steps) of each chain file on main at a7a5540, before the
// switch rows existed. The switch-off rows must stay byte-for-byte today's rows.
const mainRows = {
  apply: '71e7b5a116e760ab413a2d40ba38f1527e30e8298770f7e7bc82e4fbea9747db',
  'apply-try': '9a6ba60f54f9c448e2d81adab8882ea3579c072093a3cfaaef49144b6cbac35d',
};

test('switch off: the Apply chain resolves to today\'s rows, with no OpenEasel row', () => {
  for (const name of ['apply', 'apply-try']) {
    const off = chainSteps(source(name), 'templates');
    assert.equal(createHash('sha256').update(JSON.stringify(off)).digest('hex'), mainRows[name], name);
    const steps = chainSteps(source(name), jobGenerator({ chain: name }));
    assert.deepEqual(steps, source(name).steps.filter(({ generator }) => !generator).map(({ openeasel, ...row }) => row));
    assert.equal(steps.find(({ step }) => step === 'template').kind, 'model');
    assert.deepEqual(chainSteps(source(name), jobGenerator({ chain: name, generator: 'templates' })), steps);
  }
});

test('switch on: Integrate runs before generation, its script row writes openeasel.json, and Template and Template-land run OpenEasel', () => {
  for (const name of ['apply', 'apply-try']) {
    const steps = chainSteps(source(name), 'openeasel');
    const off = chainSteps(source(name), 'templates');
    const at = (step) => steps.findIndex((row) => row.step === step);
    assert.ok(at('integrate') < at('openeasel-request') && at('openeasel-request') < at('template') &&
      at('template') < at('template-land') && at('template-land') < at('generate'), name);
    assert.deepEqual(steps[at('openeasel-request')], { step: 'openeasel-request', kind: 'script',
      script: 'atelier-engine/steps/openeasel-request.mjs', inputs: ['job.json', 'integrate.json', 'semantic-scopes.json'],
      outputs: ['openeasel.json'], check: 'npm run check:catalog' });
    assert.deepEqual(steps[at('template')], { step: 'template', kind: 'script', script: 'atelier-engine/steps/openeasel-template.mjs',
      inputs: ['job.json', 'openeasel.json'], outputs: ['template-drafts.json'], check: 'npm run check:catalog' });
    assert.deepEqual(steps[at('template-land')], { step: 'template-land', kind: 'script', script: 'atelier-engine/steps/openeasel-land.mjs',
      inputs: ['job.json', 'template-drafts.json', 'openeasel.json'], outputs: ['template-land.json'], check: 'npm run check:catalog' });
    // Integrate is still the model step; it no longer reads template-land.json, which is now written after it.
    const integrate = off.find(({ step }) => step === 'integrate');
    assert.deepEqual(steps[at('integrate')], { ...integrate, inputs: integrate.inputs.filter((input) => input !== 'template-land.json') });
    const moved = new Set(['integrate', 'openeasel-request', 'template', 'template-land']);
    assert.deepEqual(steps.filter(({ step }) => !moved.has(step)), off.filter(({ step }) => !moved.has(step)));
    assert.doesNotThrow(() => validateChain({ chain: name, commit: fixtureCommit, generator: 'openeasel', steps }, 'chain.json'));
  }
});

test('the switch is read once per job and refuses an unknown value or a chain without OpenEasel', (t) => {
  const jobFolder = folder(t, 'engine-switch-once-');
  writeJson(path.join(jobFolder, 'job.json'), { chain: 'apply' });
  record(jobFolder);
  assert.throws(() => materializeChain(jobFolder, { chain: 'apply', generator: 'openeasel' }),
    /chain\.json was recorded for generator templates, but job\.json selects openeasel/);
  assert.throws(() => materializeChain(folder(t, 'engine-switch-bad-'), { chain: 'apply', generator: 'model' }),
    /job\.json generator "model" is not "templates" or "openeasel"/);
  assert.throws(() => materializeChain(folder(t, 'engine-switch-none-'), { chain: 'propagate', generator: 'openeasel' }),
    /chain propagate has no OpenEasel generation/);
  assert.throws(() => chainSteps(source('propagate'), 'openeasel'), /chain propagate has no OpenEasel generation/);
});

test('a switch row is checked: its fields, its place, and that no row reads a file a later row writes', () => {
  const broken = (change) => {
    const chain = structuredClone(source('apply'));
    change(chain.steps, (step) => chain.steps.find((row) => row.step === step));
    return () => validateChain(chain, 'apply');
  };
  assert.throws(broken((_, row) => { row('template').openeasel.outputs = ['other.json']; }), /must write the step's outputs \(template-drafts\.json\)/);
  assert.throws(broken((_, row) => { row('template').openeasel.check = 'npm test'; }), /openeasel row has unknown field check/);
  assert.throws(broken((_, row) => { row('template').openeasel.after = 'nowhere'; }), /after must name another step of the chain/);
  // A row may run after a moved row only when that row is placed first.
  assert.throws(broken((steps, row) => { row('template').openeasel.after = 'template-land'; }),
    /step template runs after template-land, which is not placed before it; list template-land first/);
  assert.throws(broken((_, row) => { row('template').openeasel.script = 'steps/x.js'; }), /with the switch on step \d+ script must name an \.mjs file/);
  assert.throws(broken((_, row) => { row('openeasel-request').generator = 'templates'; }), /generator must be openeasel/);
  assert.throws(broken((_, row) => { row('openeasel-request').openeasel = { inputs: [] }; }), /runs only with the switch on; write that row whole/);
  // Integrate must not read template-land.json once generation moves after it.
  assert.throws(broken((_, row) => { delete row('integrate').openeasel; }),
    /with the switch on: step integrate reads template-land\.json, which step template-land writes later/);
  assert.throws(broken((_, row) => { delete row('template').openeasel.after; }),
    /with the switch on: step template reads openeasel\.json, which step openeasel-request writes later/);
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
  const jobFolder = job(t, { platform: 'mobile', generator: 'openeasel' }, null);
  writeJson(path.join(jobFolder, 'integrate.json'), { jobId: 'switch-test', drafts: [], gaps: [] });
  writeFileSync(path.join(jobFolder, 'semantic-scopes.json'), readFileSync(seamRecords));
  record(jobFolder);
  executeStep('openeasel-request', jobFolder);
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

  assert.throws(() => executeStep('template', jobFolder),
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

test('switch on: land installs a clean component where template-land installs, commits it, and the build reproduces it byte for byte', (t) => {
  const checkout = packageCheckout(t, buildOlderButton);
  const base = git(checkout, 'rev-parse', 'HEAD');
  const jobFolder = job(t, { platform: 'mobile', generator: 'openeasel' });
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
  // The installed files are engine output: the edit check hashes them with the declared outputs.
  const finish = { designSystem: { folder: checkout, outputs: [] } };
  assert.deepEqual(captureEngineOutputHashes(finish, jobFolder).designSystem, Object.fromEntries(installedFiles('Practice')
    .map((file) => [file, { hash: sha(path.join(checkout, file)), tierFile: false }])));
  writeJson(path.join(jobFolder, 'template-land.json'), { landed: [], refused: [] });
  assert.deepEqual(captureEngineOutputHashes(finish, jobFolder).designSystem, {});
});

test('switch on: a refused or unsourced component lands nothing, and a literal in an installed source is refused by the build', (t) => {
  const checkout = packageCheckout(t);
  const base = git(checkout, 'rev-parse', 'HEAD');
  const hover = structuredClone(practice);
  hover.bindings[1].state = 'hover';
  const desktop = { ...structuredClone(practice), name: 'Desktop' };
  desktop.recipe.platform = 'desktop';
  const jobFolder = job(t, { platform: 'mobile', generator: 'openeasel' }, [hover, desktop, { name: 'Missing', bindings: [{}] }]);
  assert.throws(() => openeaselTemplate({ jobFolder, checkout }), (error) => {
    assert.match(error.message, /^OpenEasel refused 3 of 3 component\(s\): /);
    assert.match(error.message, /Practice: unsupported binding 1: hover is not a mobile state/);
    assert.match(error.message, /Desktop: recipe platform "desktop" is not the job's mobile/);
    assert.match(error.message, /Missing: no recipe JSON: 1 bound value\(s\) but nothing states the parts to generate/);
    return true;
  });
  assert.throws(() => openeaselLand({ jobFolder, checkout }), /Practice was refused at generation; there is nothing to land/);
  const clean = job(t, { platform: 'mobile', generator: 'openeasel' });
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

test('switch on: the job must declare a generation platform', (t) => {
  assert.throws(() => openeaselTemplate({ jobFolder: job(t, { generator: 'openeasel' }) }), /job\.json declares no platform/);
  assert.throws(() => openeaselTemplate({ jobFolder: job(t, { platform: 'shared', generator: 'openeasel' }) }),
    /job\.json platform: platform shared cannot be generated/);
});

test('switch on through the chain: the recorded Template row runs OpenEasel on the real catalog and names its refusal', (t) => {
  const jobFolder = job(t, { platform: 'mobile', generator: 'openeasel' },
    [{ name: 'Overline', recipe: overline, styles: overlineStyles, bindings: overlineBindings }]);
  record(jobFolder);
  assert.throws(() => executeStep('template', jobFolder),
    /OpenEasel refused 1 of 1 component\(s\): Overline: missing-purpose item \(review\); missing-purpose bar \(review\)/);
  const drafts = JSON.parse(readFileSync(path.join(jobFolder, 'template-drafts.json'), 'utf8'));
  assert.equal(drafts.generator, 'openeasel');
  assert.equal(drafts.components[0].status, 'refused');
});
