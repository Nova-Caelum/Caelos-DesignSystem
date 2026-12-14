import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync, readdirSync,
  cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseJsonSchema, validateJsonOutput } from '../../atelier-engine/lib/clean-run.mjs';
import { classify } from '../../atelier-engine/steps/classify.mjs';
import { countHandlers } from '../../atelier-engine/steps/count-handlers.mjs';
import { diagnose } from '../../atelier-engine/steps/diagnose.mjs';
import { kindGate } from '../../atelier-engine/steps/kind-gate.mjs';
import { land } from '../../atelier-engine/steps/land.mjs';
import { templateLand } from '../../atelier-engine/steps/template-land.mjs';
import { loadTemplates } from '../../scripts/generate-components.mjs';

const repositoryRoot = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
const fixtureRoot = path.join(repositoryRoot, 'tests/fixtures/adversarial-seams');
const run6 = path.join(fixtureRoot, 'run6');
const contracts = path.join(repositoryRoot, 'atelier-engine/contracts');
const variantManifest = json(path.join(fixtureRoot, 'variants.json'));
const run6Kinds = json(path.join(run6, 'kinds-at-recording.json')).kinds;
const contractFiles = {
  craft: ['craft.schema.json', 'wireframe.json'],
  match: ['match.schema.json', 'match.json'],
  template: ['template.schema.json', 'template-drafts.json'],
  integrate: ['integrate.schema.json', 'integrate.json'],
  assemble: ['assemble.schema.json', 'assemble.json'],
};
const guardedJsonFixtures = ['dispositions', 'observed-rebuilt', 'observed', 'recipe-requirements'];

function json(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

async function run6Templates(templatesDirectory = path.join(repositoryRoot, 'templates')) {
  const templates = await loadTemplates(templatesDirectory);
  const recorded = new Map();
  for (const kind of run6Kinds) {
    if (!templates.has(kind)) throw new Error(`Run 6 recorded template kind ${JSON.stringify(kind)} is missing`);
    recorded.set(kind, templates.get(kind));
  }
  return recorded;
}

function copyRun6To(folder) {
  cpSync(run6, folder, { recursive: true });
  for (const name of guardedJsonFixtures) {
    cpSync(path.join(folder, `${name}.fixture`), path.join(folder, `${name}.json`));
  }
}

function copyRun6() {
  const folder = mkdtempSync(path.join(tmpdir(), 'caelos-u25-job-'));
  copyRun6To(folder);
  return folder;
}

function validator(contract) {
  const [schema] = contractFiles[contract];
  const file = path.join(contracts, schema);
  return parseJsonSchema(readFileSync(file, 'utf8'), schema);
}

function mutateVariant(id) {
  const variant = variantManifest.find((item) => item.id === id);
  assert.ok(variant, `unknown fixture variant ${id}`);
  const [, sourceName] = contractFiles[variant.contract];
  const value = structuredClone(json(path.join(run6, sourceName)));

  switch (id) {
    case 'craft-duplicate-need':
      value.needs.push({ ...structuredClone(value.needs[1]), what: 'Repeated chats control' });
      break;
    case 'craft-observed-name-whitespace':
      value.needs[1].observedAs.name += ' ';
      break;
    case 'match-missing-need-row':
      value.matches.pop();
      break;
    case 'match-cross-slot-role': {
      const row = value.matches.find(({ need }) => need === 'open-commands-control');
      row.roles.default['font-size'] = 'picker.modelSize';
      break;
    }
    case 'match-unpainted-role-property': {
      const row = value.matches.find(({ need }) => need === 'composer-file-item');
      row.roles.default.height = 'picker.height';
      break;
    }
    case 'template-empty-drafts':
      value.drafts = [];
      break;
    case 'integrate-empty-results':
      value.drafts = [];
      value.gaps = [];
      break;
    case 'integrate-optional-fields-absent': {
      const recipe = value.drafts[0].recipe;
      value.drafts[0].recipe = {
        lifecycle: recipe.lifecycle,
        draftedBy: recipe.draftedBy,
        gapFill: recipe.gapFill,
      };
      break;
    }
    case 'assemble-empty-handlers':
      value.handlers = [];
      break;
    case 'assemble-empty-slot-stylesheets':
      value.slotStylesheets = [];
      break;
    case 'assemble-partial-repeated-mark': {
      const complete = 'data-caelos-slot={command.name === "test" ? "units.chat.composer-root/picker.testCommand" : command.name === "review" ? "units.chat.composer-root/picker.reviewCommand" : undefined}';
      const partial = 'data-caelos-slot={command.name === "test" ? "units.chat.composer-root/picker.testCommand" : undefined}';
      assert.ok(value.source.includes(complete), 'Run 6 repeated command expression changed');
      value.source = value.source.replace(complete, partial);
      break;
    }
    case 'assemble-whitespace-slot-name':
      value.slotStylesheets = ['units.chat.composer-root '];
      break;
    default:
      assert.fail(`no mutator for ${id}`);
  }
  return { variant, value, sourceName };
}

function validatedVariant(id) {
  const { variant, value, sourceName } = mutateVariant(id);
  const folder = mkdtempSync(path.join(tmpdir(), 'caelos-u25-schema-'));
  try {
    const file = path.join(folder, sourceName);
    writeJson(file, value);
    return validateJsonOutput(file, validator(variant.contract));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function putVariant(job, id) {
  const { sourceName } = mutateVariant(id);
  writeJson(path.join(job, sourceName), validatedVariant(id));
}

function run(command, args, cwd, env = process.env) {
  return spawnSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 32 * 1024 * 1024,
  });
}

function resultText(result) {
  return [result.stdout, result.stderr].map((part) => String(part || '').trim()).filter(Boolean).join('\n');
}

function initialiseDisposableRepository() {
  const root = mkdtempSync(path.join(tmpdir(), 'caelos-u25-repo-'));
  const clone = path.join(root, 'catalog');
  cpSync(repositoryRoot, clone, {
    recursive: true,
    filter(source) {
      const relative = path.relative(repositoryRoot, source);
      return relative !== '.git' && relative !== 'node_modules' && !relative.startsWith(`.git${path.sep}`);
    },
  });
  // The pre-commit hook runs from a snapshot with no node_modules; it exports NODE_PATH instead.
  const modules = [path.join(repositoryRoot, 'node_modules'), process.env.NODE_PATH].find((candidate) => candidate && existsSync(candidate));
  assert.ok(modules, 'no node_modules found next to the repository or in NODE_PATH');
  symlinkSync(realpathSync(modules), path.join(clone, 'node_modules'), 'dir');
  const recordedKinds = new Set(run6Kinds);
  const clonedTemplates = path.join(clone, 'templates');
  for (const file of readdirSync(clonedTemplates)) {
    if (file.endsWith('.mjs') && !recordedKinds.has(path.basename(file, '.mjs'))) {
      rmSync(path.join(clonedTemplates, file));
    }
  }
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'U25 fixture',
    GIT_AUTHOR_EMAIL: 'u25@example.invalid',
    GIT_COMMITTER_NAME: 'U25 fixture',
    GIT_COMMITTER_EMAIL: 'u25@example.invalid',
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'user.name',
    GIT_CONFIG_VALUE_0: 'U25 fixture',
    GIT_CONFIG_KEY_1: 'user.email',
    GIT_CONFIG_VALUE_1: 'u25@example.invalid',
  };
  for (const [command, args] of [
    ['git', ['init', '-q']],
    ['git', ['add', '--all']],
    ['git', ['commit', '-q', '-m', 'fixture baseline']],
  ]) {
    const result = run(command, args, clone, env);
    assert.equal(result.status, 0, `${command} ${args.join(' ')} failed: ${resultText(result)}`);
  }
  return { root, clone, env };
}

function runClonedStep(clone, env, step, job) {
  const file = path.join(clone, 'atelier-engine/steps', `${step}.mjs`);
  return run(process.execPath, [file, step, '--job', job], clone, env);
}

test('schema gate: Run 6 model outputs and all twelve variants are legal', () => {
  for (const [contract, [schema, output]] of Object.entries(contractFiles)) {
    const value = validateJsonOutput(path.join(run6, output), validator(contract));
    assert.ok(value, `${output} did not pass ${schema}`);
  }
  for (const { id } of variantManifest) assert.ok(validatedVariant(id), id);
});

test('baseline: real Run 6 drives diagnose, classify, kind-gate, and count-handlers', async (t) => {
  const job = copyRun6();
  t.after(() => rmSync(job, { recursive: true, force: true }));
  await diagnose({ jobFolder: job, templates: await run6Templates() });
  const dispositions = classify({ jobFolder: job });
  assert.ok(dispositions.rows.length > 0);
  assert.equal(kindGate(job).paused, false);
  const coverage = await countHandlers({ jobFolder: job });
  assert.equal(coverage.missing.length, 0);
  assert.equal(coverage.problems.length, 0);
});

test('a branch that adds a template kind', async (t) => {
  const templatesDirectory = mkdtempSync(path.join(tmpdir(), 'caelos-u25-templates-'));
  cpSync(path.join(repositoryRoot, 'templates'), templatesDirectory, { recursive: true });
  cpSync(path.join(templatesDirectory, 'button.mjs'), path.join(templatesDirectory, 'status.mjs'));
  t.after(() => rmSync(templatesDirectory, { recursive: true, force: true }));

  const unpinnedJob = copyRun6();
  t.after(() => rmSync(unpinnedJob, { recursive: true, force: true }));
  await diagnose({ jobFolder: unpinnedJob, templates: await loadTemplates(templatesDirectory) });
  classify({ jobFolder: unpinnedJob });
  let unpinnedGate;
  let unpinnedError;
  try {
    unpinnedGate = kindGate(unpinnedJob);
  } catch (error) {
    unpinnedError = error;
  }
  assert.ok(unpinnedError || unpinnedGate.paused, 'an unpinned replay unexpectedly passed the kind gate');

  const templates = await run6Templates(templatesDirectory);
  assert.deepEqual([...templates.keys()], ['button', 'disclosure', 'input', 'menu', 'sheet', 'tabs']);
  const pinnedJob = copyRun6();
  t.after(() => rmSync(pinnedJob, { recursive: true, force: true }));
  await diagnose({ jobFolder: pinnedJob, templates });
  const dispositions = classify({ jobFolder: pinnedJob });
  assert.ok(dispositions.rows.length > 0);
  assert.equal(kindGate(pinnedJob).paused, false);
  const coverage = await countHandlers({ jobFolder: pinnedJob });
  assert.equal(coverage.missing.length, 0);
  assert.equal(coverage.problems.length, 0);
});

test('baseline: real Run 6 drives template-land then generate in an isolated repository', { timeout: 180_000 }, (t) => {
  const disposable = initialiseDisposableRepository();
  const job = path.join(disposable.root, 'job');
  copyRun6To(job);
  t.after(() => rmSync(disposable.root, { recursive: true, force: true }));

  const template = runClonedStep(disposable.clone, disposable.env, 'template-land', job);
  assert.equal(template.status, 0, `template-land failed: ${resultText(template)}`);
  const generate = runClonedStep(disposable.clone, disposable.env, 'generate', job);
  assert.notEqual(generate.status, 0, 'generate accepted new kinds with no catalog entries');
  const output = resultText(generate);
  for (const kind of ['toolbar', 'heading', 'bubble', 'slider', 'region', 'searchbox']) {
    assert.match(output, new RegExp(`approved new kind "${kind}" has no catalog entry`, 'u'));
  }
  for (const kind of ['status']) {
    assert.doesNotMatch(output, new RegExp(`approved new kind "${kind}" has no catalog entry`, 'u'));
  }
});

test('baseline: real Run 6 generate protects Alert and accepts the distinct status entry after deferrals', { timeout: 180_000 }, (t) => {
  const disposable = initialiseDisposableRepository();
  const job = path.join(disposable.root, 'job');
  copyRun6To(job);
  t.after(() => rmSync(disposable.root, { recursive: true, force: true }));

  const template = runClonedStep(disposable.clone, disposable.env, 'template-land', job);
  assert.equal(template.status, 0, `template-land failed: ${resultText(template)}`);
  const decisionsFile = path.join(job, 'kind-decisions.json');
  const decisions = json(decisionsFile);
  const deferred = new Set(['new toolbar', 'new heading', 'new bubble', 'new slider', 'new region', 'new searchbox']);
  for (const item of decisions.needs) {
    if (deferred.has(item.decision)) item.decision = 'not-now';
  }
  writeJson(decisionsFile, decisions);

  // Run 6 used a then-vacant Alert entry for its status draft. Preserve
  // the historical input and prove it cannot overwrite the bound recipe.
  const collision = runClonedStep(disposable.clone, disposable.env, 'generate', job);
  assert.notEqual(collision.status, 0);
  assert.match(resultText(collision), /misrouted shared binding overlays\.shared\.alert/u);
  const draftPath = path.join(job, 'integrate.json');
  const drafts = json(draftPath);
  const status = drafts.drafts.find(draft => draft.entry === 'overlays.shared.alert');
  assert.equal(status.recipe.kind, 'status');
  status.entry = 'overlays.shared.notification';
  status.recipe.madeOf = ['primitives.shared.typography', 'controls.shared.button'];
  for (const gap of drafts.gaps) if (gap.need === status.need) gap.entry = status.entry;
  writeJson(draftPath, drafts);
  const matchPath = path.join(job, 'match.json');
  const matches = json(matchPath);
  const notice = matches.matches.find(row => row.need === status.need);
  assert.equal(notice.match, 'overlays.shared.alert');
  notice.match = status.entry;
  writeJson(matchPath, matches);

  const generate = runClonedStep(disposable.clone, disposable.env, 'generate', job);
  assert.equal(generate.status, 0, `generate failed: ${resultText(generate)}`);
});

test('diagnose — duplicate legal Craft need is refused at diagnose [silent drop]', async (t) => {
  const job = copyRun6();
  t.after(() => rmSync(job, { recursive: true, force: true }));
  putVariant(job, 'craft-duplicate-need');
  await assert.rejects(
    diagnose({ jobFolder: job, templates: await run6Templates() }),
    /duplicate need|need id.+more than once/iu,
  );
});

test('kind-gate seam — duplicate legal Craft need is refused first by diagnose [silent drop]', async (t) => {
  const job = copyRun6();
  t.after(() => rmSync(job, { recursive: true, force: true }));
  putVariant(job, 'craft-duplicate-need');
  await assert.rejects(
    diagnose({ jobFolder: job, templates: await run6Templates() }),
    /duplicate need|need id.+more than once/iu,
  );
});

test('diagnose — observedAs whitespace is refused with its cause', async (t) => {
  const job = copyRun6();
  t.after(() => rmSync(job, { recursive: true, force: true }));
  putVariant(job, 'craft-observed-name-whitespace');
  await assert.rejects(
    diagnose({ jobFolder: job, templates: await run6Templates() }),
    /observedAs.+absent from behaviours\.json/iu,
  );
});

test('diagnose — missing legal Match row is refused at diagnose [silent drop]', async (t) => {
  const job = copyRun6();
  t.after(() => rmSync(job, { recursive: true, force: true }));
  putVariant(job, 'match-missing-need-row');
  await assert.rejects(
    diagnose({ jobFolder: job, templates: await run6Templates() }),
    /match row.+every need|missing match/iu,
  );
});

test('template-land — empty legal drafts are refused when decisions require templates [silent drop]', (t) => {
  const job = copyRun6();
  t.after(() => rmSync(job, { recursive: true, force: true }));
  putVariant(job, 'template-empty-drafts');
  assert.throws(() => templateLand(job), /missing.+(?:new|extend).+decision|drafts.+required/iu);
});

test('generate — empty legal Integrate result is refused before build [silent drop]', { timeout: 180_000 }, (t) => {
  const disposable = initialiseDisposableRepository();
  const job = path.join(disposable.root, 'job');
  copyRun6To(job);
  putVariant(job, 'integrate-empty-results');
  t.after(() => rmSync(disposable.root, { recursive: true, force: true }));

  const result = runClonedStep(disposable.clone, disposable.env, 'generate', job);
  assert.notEqual(result.status, 0, 'generate accepted empty drafts and gaps for nonempty fill dispositions');
  assert.match(resultText(result), /empty.+(?:drafts|gaps)|missing.+(?:fill|disposition)/iu);
});

test('generate — optional Integrate recipe fields may be absent', () => {
  const value = validatedVariant('integrate-optional-fields-absent');
  assert.deepEqual(Object.keys(value.drafts[0].recipe).sort(), ['draftedBy', 'gapFill', 'lifecycle']);
});

test('count-handlers — empty legal handler manifest is refused [silent drop]', async (t) => {
  const job = copyRun6();
  t.after(() => rmSync(job, { recursive: true, force: true }));
  putVariant(job, 'assemble-empty-handlers');
  await assert.rejects(countHandlers({ jobFolder: job }), /assemble\.handlers.+source|declared handlers/iu);
});

test('land — whitespace slot stylesheet is refused at land with its cause', (t) => {
  const job = copyRun6();
  t.after(() => rmSync(job, { recursive: true, force: true }));
  putVariant(job, 'assemble-whitespace-slot-name');
  assert.throws(() => land({ jobFolder: job }), /slotStylesheets\[0\].+safe generated slot entry name/iu);
});

test('count-handlers — empty slot stylesheet manifest is refused at its earliest reader [silent drop]', async (t) => {
  const job = copyRun6();
  t.after(() => rmSync(job, { recursive: true, force: true }));
  putVariant(job, 'assemble-empty-slot-stylesheets');
  await assert.rejects(
    countHandlers({ jobFolder: job }),
    /data-caelos-slot.+slotStylesheets|slot stylesheet.+required/iu,
  );
});
