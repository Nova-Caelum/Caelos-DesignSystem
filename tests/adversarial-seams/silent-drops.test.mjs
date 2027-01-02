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
import { confirmAnswers } from '../../atelier-engine/lib/confirm.mjs';
import { classify } from '../../atelier-engine/steps/classify.mjs';
import { countHandlers } from '../../atelier-engine/steps/count-handlers.mjs';
import { diagnose } from '../../atelier-engine/steps/diagnose.mjs';
import { generate } from '../../atelier-engine/steps/generate.mjs';
import { kindGate } from '../../atelier-engine/steps/kind-gate.mjs';
import { land } from '../../atelier-engine/steps/land.mjs';
import { templateLand } from '../../atelier-engine/steps/template-land.mjs';
import { loadTemplates } from '../../scripts/generate-components.mjs';
import { catalogOfThatDay, designOfThatDay } from '../helpers/real-job.mjs';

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
  integrate: ['integrate.schema.json', 'popover.integrate.json'],
  assemble: ['assemble.schema.json', 'assemble.json'],
};
const guardedJsonFixtures = ['dispositions', 'observed-rebuilt', 'observed', 'recipe-requirements'];

// The recorded job has Integrate's older output. What the model answers now is in the probe of 2026-12-25, on the same job.
const recorded = (name) => path.join(name === 'popover.integrate.json' ? path.join(repositoryRoot, 'tests/fixtures/engine-cards') : run6, name);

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
  const value = structuredClone(json(recorded(sourceName)));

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
    case 'integrate-other-component':
      value.cards[0].id = 'controls.shared.badge';
      break;
    case 'integrate-optional-fields-absent':
      value.cards = value.cards.map(({ id, card }) => ({ id, card }));
      value.gaps = value.gaps.map(({ id, line, detail }) => ({ id, line, detail }));
      break;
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
    const value = validateJsonOutput(recorded(output), validator(contract));
    assert.ok(value, `${output} did not pass ${schema}`);
  }
  for (const { id } of variantManifest) assert.ok(validatedVariant(id), id);
});

// Diagnose, Classify and the pause on the recorded job. The four components that the design system does not have are
// answered with not-now, so the job goes on without them.
async function toDecisions(job, templates) {
  await diagnose({ jobFolder: job, templates, catalog: catalogOfThatDay(), design: designOfThatDay() });
  const dispositions = classify({ jobFolder: job });
  assert.ok(dispositions.rows.length > 0);
  assert.match(kindGate(job).message ?? '', /RUN PAUSED — CONFIRM NEW TEMPLATE ADDITION/u);
  await confirmAnswers(job, [1, 2, 3, 4].map((number) => `${number}=not-now`));
  assert.equal(kindGate(job).message, undefined);
  return json(path.join(job, 'card-decisions.json'));
}

test('baseline: real Run 6 drives diagnose, classify, kind-gate, and count-handlers', async (t) => {
  const job = copyRun6();
  t.after(() => rmSync(job, { recursive: true, force: true }));
  const { rows } = await toDecisions(job, await run6Templates());
  assert.deepEqual(rows.filter(({ status }) => status === 'new').map(({ name }) => name).sort(), ['audio-player', 'heading', 'meter', 'slider']);
  const coverage = await countHandlers({ jobFolder: job });
  assert.equal(coverage.missing.length, 0);
  assert.equal(coverage.problems.length, 0);
});

test('a branch that adds a template changes no question and no row', async (t) => {
  const templatesDirectory = mkdtempSync(path.join(tmpdir(), 'caelos-u25-templates-'));
  cpSync(path.join(repositoryRoot, 'templates'), templatesDirectory, { recursive: true });
  cpSync(path.join(templatesDirectory, 'button.mjs'), path.join(templatesDirectory, 'status.mjs'));
  t.after(() => rmSync(templatesDirectory, { recursive: true, force: true }));
  const [recorded, extended] = [copyRun6(), copyRun6()];
  for (const job of [recorded, extended]) t.after(() => rmSync(job, { recursive: true, force: true }));
  assert.deepEqual(
    await toDecisions(extended, await loadTemplates(templatesDirectory)),
    await toDecisions(recorded, await run6Templates()),
  );
});

test('baseline: real Run 6 drives template-land in an isolated repository', { timeout: 180_000 }, (t) => {
  const disposable = initialiseDisposableRepository();
  const job = path.join(disposable.root, 'job');
  copyRun6To(job);
  t.after(() => rmSync(disposable.root, { recursive: true, force: true }));

  const template = runClonedStep(disposable.clone, disposable.env, 'template-land', job);
  assert.equal(template.status, 0, `template-land failed: ${resultText(template)}`);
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

test('generate — a component that needs a card and has no answer is refused before build [silent drop]', async (t) => {
  const job = copyRun6();
  t.after(() => rmSync(job, { recursive: true, force: true }));
  const { jobId, platform, rows } = await toDecisions(job);
  const open = rows.filter(({ status }) => status === 'no-card').map(({ id }) => id);
  const answered = open.slice(2).map((id) => ({ id, card: null, gaps: [], confidence: null, problem: 'No card was drafted.' }));
  writeJson(path.join(job, 'integrate.json'), { jobId, platform, rows: answered });
  await assert.rejects(generate(job), new RegExp(`integrate\\.json has no answer for ${open[0]}, ${open[1]}; run Integrate again`, 'u'));
});

test('integrate — the optional fields of an answer may be absent', () => {
  const value = validatedVariant('integrate-optional-fields-absent');
  assert.deepEqual(Object.keys(value.cards[0]), ['id', 'card']);
  assert.ok(value.gaps.every((gap) => Object.keys(gap).join() === 'id,line,detail'));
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
