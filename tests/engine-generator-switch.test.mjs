// The one switch: job.json "generator": "openeasel" runs the Apply chain's Template
// and Template-land steps through OpenEasel generation; absent, the template path
// runs exactly as before.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { platformOf } from '../atelier-engine/lib/catalog-platform.mjs';
import { chainSteps, jobGenerator, materializeChain, validateChain } from '../atelier-engine/lib/chain.mjs';
import { executeStep } from '../atelier-engine/lib/run.mjs';
import { openeaselLand } from '../atelier-engine/steps/openeasel-land.mjs';
import { openeaselTemplate } from '../atelier-engine/steps/openeasel-template.mjs';
import { overline, overlineBindings, overlineStyles } from './fixtures/openeasel-mobile.mjs';
import { scoped } from './fixtures/openeasel-scoped.mjs';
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
  writeJson(path.join(jobFolder, 'openeasel.json'), { components });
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

test('switch off: the Apply chain resolves to today\'s rows, with no OpenEasel row', () => {
  for (const name of ['apply', 'apply-try']) {
    const steps = chainSteps(source(name), jobGenerator({ chain: name }));
    assert.deepEqual(steps, source(name).steps.map(({ openeasel, ...row }) => row));
    assert.equal(steps.find(({ step }) => step === 'template').kind, 'model');
    assert.deepEqual(chainSteps(source(name), jobGenerator({ chain: name, generator: 'templates' })), steps);
  }
});

test('switch on: Template and Template-land run OpenEasel scripts with the same outputs; nothing else changes', () => {
  const snapshot = { chain: 'apply', commit: fixtureCommit, generator: 'openeasel', steps: chainSteps(source('apply'), 'openeasel') };
  const off = source('apply').steps.map(({ openeasel, ...row }) => row);
  for (const [index, row] of snapshot.steps.entries()) {
    if (row.step === 'template') {
      assert.deepEqual(row, { step: 'template', kind: 'script', script: 'atelier-engine/steps/openeasel-template.mjs',
        inputs: ['job.json', 'openeasel.json'], outputs: ['template-drafts.json'], check: 'npm run check:catalog' });
    } else if (row.step === 'template-land') {
      assert.deepEqual(row, { step: 'template-land', kind: 'script', script: 'atelier-engine/steps/openeasel-land.mjs',
        inputs: ['template-drafts.json'], outputs: ['template-land.json'], check: 'npm run check:catalog' });
    } else assert.deepEqual(row, off[index]);
  }
  assert.doesNotThrow(() => validateChain(snapshot, 'chain.json'));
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

test('an OpenEasel row must be a script that writes the step\'s own outputs', () => {
  const chain = source('apply');
  const template = chain.steps.find(({ step }) => step === 'template');
  for (const [change, message] of [
    [{ outputs: ['other.json'] }, /must write the step's outputs \(template-drafts\.json\)/],
    [{ kind: 'model' }, /openeasel row kind must be script/],
    [{ script: 'steps/x.js' }, /openeasel row script must name an \.mjs file/],
    [{ schema: 'x.json' }, /openeasel row has unknown field schema/],
  ]) {
    const broken = structuredClone(chain);
    Object.assign(broken.steps.find(({ step }) => step === 'template').openeasel, change);
    assert.throws(() => validateChain(broken, 'apply'), message);
  }
  assert.ok(template.openeasel);
});

test('switch on: a mobile component generates and lands with its manifest, and a repeat build is byte-identical', (t) => {
  const checkout = scopedCheckout(t);
  const hashes = [];
  for (let build = 0; build < 2; build += 1) {
    const jobFolder = job(t, { platform: 'mobile', generator: 'openeasel' });
    const drafts = openeaselTemplate({ jobFolder, checkout });
    assert.equal(drafts.components[0].status, 'clean');
    const landed = openeaselLand({ jobFolder });
    assert.deepEqual(landed.landed, []);
    assert.equal(landed.components[0].folder, path.join('openeasel', 'Practice'));
    const css = readFileSync(path.join(jobFolder, 'openeasel', 'Practice', 'components.css'), 'utf8');
    assert.match(css, /:active\{color:var\(--ink-shared-title\)\}/);
    hashes.push(['template-drafts.json', 'template-land.json', ...['components.js', 'components.d.ts', 'components.css', 'manifest.json']
      .map((file) => path.join('openeasel', 'Practice', file))].map((file) => sha(path.join(jobFolder, file))));
  }
  assert.deepEqual(hashes[0], hashes[1]);
});

test('switch on: a component is refused with every reason named, and nothing lands', (t) => {
  const checkout = scopedCheckout(t);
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
  assert.equal(JSON.parse(readFileSync(path.join(jobFolder, 'template-drafts.json'), 'utf8')).components.length, 3);
  assert.throws(() => openeaselLand({ jobFolder }), /Practice was refused at generation; there is nothing to land/);
  writeJson(path.join(jobFolder, 'template-drafts.json'), { generator: 'openeasel', components: [{ name: '../escape', status: 'clean' }] });
  assert.throws(() => openeaselLand({ jobFolder }), /component name "\.\.\/escape" is not PascalCase/);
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

// The seam: the switch-on Template step fed the real Match and Integrate output for
// the chat-list sheet (the S2 sign-off). Integrate settles a catalog role per part
// and property but no recipe, so the step must refuse and name every reason.
test('seam: the S2 chat-list sheet sign-off reaches the switch-on Template step and is refused with named reasons', (t) => {
  const { gaps } = JSON.parse(readFileSync(new URL('./fixtures/openeasel-seam/chat-list-sheet.signoff.json', import.meta.url), 'utf8'));
  const styles = [];
  const bindings = [];
  for (const gap of gaps) {
    for (const { role } of gap.bindings) {
      if (!role) continue;
      bindings.push({ part: gap.part, state: 'default', property: gap.property, pointer: `/styles/${styles.length}/role` });
      styles.push({ node: gap.part, role: `{${role}}` });
    }
  }
  assert.ok(bindings.length > 50);
  const jobFolder = job(t, { platform: 'mobile', generator: 'openeasel' }, [{ name: 'ChatListSheet', styles, bindings }]);
  record(jobFolder);
  assert.throws(() => executeStep('template', jobFolder), /OpenEasel refused 1 of 1 component\(s\): ChatListSheet: no recipe JSON: \d+ bound value\(s\) but nothing states the parts to generate/);
  const [sheet] = JSON.parse(readFileSync(path.join(jobFolder, 'template-drafts.json'), 'utf8')).components;
  assert.equal(sheet.status, 'refused');
  for (const reason of [
    'draft {primitives.shared.surface.chat-list-sheet.subtle-border-ink} (error)',
    'missing-purpose backdrop (review)',
  ]) assert.ok(sheet.reasons.includes(reason), reason);
  // A value's platform is known only from a declaration (CLS-177). Lint refuses exactly
  // the links of these chains that the real catalog leaves undeclared, and no others;
  // the three surface layers wait for Daniel's ruling.
  const tiers = readTiers(repository);
  const tokens = tokenIndex(tiers);
  const undeclared = [...new Set(gaps.flatMap(({ bindings: bound }) => bound.filter(({ role }) => role)
    .flatMap(({ role }) => resolveChain(tokens, role).chain)
    .filter((link) => platformOf(Object.values(tiers), link) === null)))].sort();
  for (const layer of ['chrome', 'elevated', 'ground']) assert.ok(undeclared.includes(`primitives.shared.surface.layer.${layer}`), layer);
  assert.deepEqual(sheet.reasons.filter((reason) => reason.startsWith('unknown-platform')).sort(),
    undeclared.map((link) => `unknown-platform {${link}} (incomplete)`));
});
