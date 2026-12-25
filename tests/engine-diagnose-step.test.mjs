import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { diagnose } from '../atelier-engine/steps/diagnose.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const diagnoseStep = path.join(repository, 'atelier-engine', 'steps', 'diagnose.mjs');

function jobWithMatches(t, matches, {
  need = {
    id: 'primary-action',
    what: 'A control that runs the primary action',
    purpose: 'Run the primary action',
    role: 'button',
    states: ['aria-pressed'],
    parts: [],
    triggers: ['run-primary-action'],
  },
  behaviours = {
    screen: 'source-screen',
    lines: [{
      id: 'run-primary-action',
      kind: 'action',
      handler: 'handlePrimaryAction',
      steps: [{ do: 'click', role: 'button', name: 'Run' }],
    }],
  },
  needs,
} = {}) {
  const job = mkdtempSync(path.join(tmpdir(), 'engine-diagnose-step-'));
  t.after(() => rmSync(job, { recursive: true, force: true }));
  const jobNeeds = needs ?? [need];
  writeFileSync(path.join(job, 'match.json'), `${JSON.stringify({ matches }, null, 2)}\n`);
  writeFileSync(path.join(job, 'wireframe.json'), `${JSON.stringify({
    container: 'plain',
    arrangement: [{ region: 'main', needs: jobNeeds.map(({ id }) => id) }],
    needs: jobNeeds,
  }, null, 2)}\n`);
  if (behaviours !== null) {
    writeFileSync(path.join(job, 'behaviours.json'), `${JSON.stringify(behaviours, null, 2)}\n`);
  }
  return job;
}

const composerNeeds = [
  {
    id: 'composer', what: 'The message composer', purpose: 'Compose and send a message',
    role: 'region', region: true, states: [], parts: [], triggers: ['none'],
  },
  {
    id: 'send-message-button', what: 'The send control', purpose: 'Send the draft message',
    role: 'button', parent: 'composer', states: [], parts: [], triggers: ['none'],
  },
];

function composerCatalog(slotRoles) {
  return [{
    tier: 5,
    value: {
      units: {
        chat: {
          'composer-root': {
            $extensions: {
              'app.caelos': slotRoles === undefined ? {} : { slotRoles },
            },
          },
        },
      },
    },
  }];
}

function composerMatches(part = {}) {
  return [
    { need: 'composer', match: 'units.chat.composer-root', region: true, tier: 5 },
    {
      need: 'send-message-button', match: 'units.chat.composer-root', parent: 'composer',
      slot: 'toolbar.send', tier: 5,
      roles: { rest: { 'background-color': 'toolbar.sendFill' } },
      ...part,
    },
  ];
}

function runDiagnose(job) {
  const result = spawnSync(process.execPath, [diagnoseStep, 'diagnose', '--job', job], {
    cwd: repository,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  return JSON.parse(readFileSync(path.join(job, 'recipe-requirements.json'), 'utf8'));
}

function diagnoseFailure(job) {
  const result = spawnSync(process.execPath, [diagnoseStep, 'diagnose', '--job', job], {
    cwd: repository,
    encoding: 'utf8',
  });
  assert.equal(result.status, 2, `${result.stdout}${result.stderr}`);
  return result.stderr;
}

test('diagnose accepts a valid need signature', (t) => {
  const job = jobWithMatches(t, [
    { need: 'primary-action', match: 'controls.shared.button' },
  ], {
    need: {
      id: 'primary-action',
      what: 'A control that runs the primary action',
      purpose: 'Run the primary action',
      role: 'button',
      states: ['aria-pressed'],
      parts: [],
      observedAs: { role: 'button', name: 'Run' },
      triggers: ['run-primary-action'],
    },
  });

  assert.doesNotThrow(() => runDiagnose(job));
});

test('diagnose refuses an unknown role and names the allowed values', (t) => {
  const job = jobWithMatches(t, [], {
    need: {
      id: 'mystery-control', what: 'A mystery control', purpose: 'Test an unknown role',
      role: 'not-an-aria-role', states: [], parts: [], triggers: ['none'],
    },
  });

  const error = diagnoseFailure(job);
  assert.match(error, /need "mystery-control" field "role"/u);
  assert.match(error, /not-an-aria-role/u);
  assert.match(error, /allowed values:/u);
});

test('diagnose refuses generic and names the four valid alternatives', (t) => {
  const job = jobWithMatches(t, [], {
    need: {
      id: 'passive-card', what: 'A passive card', purpose: 'Test generic refusal',
      role: 'generic', states: [], parts: [], triggers: ['none'],
    },
  });

  const error = diagnoseFailure(job);
  assert.match(error, /role.*"generic"/u);
  assert.match(error, /visual/u);
  assert.match(error, /semantic role/u);
  assert.match(error, /partOf/u);
  assert.match(error, /markup/u);
});

test('diagnose refuses prose in parts and directs it to newParts', (t) => {
  const job = jobWithMatches(t, [], {
    need: {
      id: 'message', what: 'A message', purpose: 'Test closed parts',
      role: 'visual', states: [], parts: ['messages icon'], triggers: ['none'],
    },
  });

  const error = diagnoseFailure(job);
  assert.match(error, /need "message" field "parts"/u);
  assert.match(error, /messages icon/u);
  assert.match(error, /newParts/u);
});

for (const [partOf, expected] of [['missing', /names no need/u], ['self-piece', /cannot name itself/u]]) {
  test(`diagnose refuses invalid partOf ${partOf}`, (t) => {
    const job = jobWithMatches(t, [], {
      need: {
        id: 'self-piece', what: 'A piece', purpose: 'Test an invalid owner',
        role: 'visual', states: [], parts: [], partOf, triggers: ['none'],
      },
    });
    assert.match(diagnoseFailure(job), expected);
  });
}

test('diagnose refuses an abstract role and names the fix', (t) => {
  const job = jobWithMatches(t, [], {
    need: {
      id: 'abstract-control', what: 'An abstract control', purpose: 'Test an abstract role',
      role: 'widget', states: [], parts: [], triggers: ['none'],
    },
  });

  const error = diagnoseFailure(job);
  assert.match(error, /need "abstract-control" field "role"/u);
  assert.match(error, /widget/u);
  assert.match(error, /choose a concrete WAI-ARIA role/u);
});

test('diagnose refuses a state outside statesFor(role)', (t) => {
  const job = jobWithMatches(t, [], {
    need: {
      id: 'primary-action', what: 'A button', purpose: 'Test an invalid state',
      role: 'button', states: ['checked'], parts: [], triggers: ['none'],
    },
  });

  const error = diagnoseFailure(job);
  assert.match(error, /need "primary-action" field "states"/u);
  assert.match(error, /checked/u);
  assert.match(error, /allowed values:/u);
});

test('diagnose refuses observedAs.role when it differs from role', (t) => {
  const job = jobWithMatches(t, [], {
    need: {
      id: 'primary-action', what: 'A button', purpose: 'Test an observed role mismatch',
      role: 'button', states: [], parts: [],
      observedAs: { role: 'link', name: 'Run' }, triggers: ['none'],
    },
  });

  const error = diagnoseFailure(job);
  assert.match(error, /need "primary-action" field "observedAs\.role"/u);
  assert.match(error, /set observedAs\.role to "button"/u);
});

test('diagnose refuses observedAs absent from the behaviour list', (t) => {
  const job = jobWithMatches(t, [], {
    need: {
      id: 'primary-action', what: 'A button', purpose: 'Test a missing observed element',
      role: 'button', states: [], parts: [],
      observedAs: { role: 'button', name: 'Missing' }, triggers: ['none'],
    },
  });

  const error = diagnoseFailure(job);
  assert.match(error, /need "primary-action" field "observedAs"/u);
  assert.match(error, /\(button, "Missing"\)/u);
  assert.match(error, /use a pair present in behaviours\.json/u);
});

test('d. diagnose accepts a part locator listed in behaviours regardless of the need role', (t) => {
  const job = jobWithMatches(t, [], {
    need: {
      id: 'sheet-grabber', what: 'A sheet grabber', purpose: 'Indicate the sheet can move',
      role: 'visual', states: [], parts: [],
      observedAs: { part: 'grabber' }, triggers: ['none'],
    },
    behaviours: {
      screen: 'source-screen',
      parts: ['grabber'],
      lines: [{
        id: 'open-sheet', kind: 'state', handler: null,
        steps: [{ do: 'expect', role: 'dialog', name: 'Chats', expect: 'visible' }],
      }],
    },
  });

  assert.doesNotThrow(() => runDiagnose(job));
});

test('e. diagnose refuses a part locator absent from behaviours parts', (t) => {
  const job = jobWithMatches(t, [], {
    need: {
      id: 'sheet-grabber', what: 'A sheet grabber', purpose: 'Indicate the sheet can move',
      role: 'visual', states: [], parts: [],
      observedAs: { part: 'grabber' }, triggers: ['none'],
    },
  });

  const error = diagnoseFailure(job);
  assert.match(error, /need "sheet-grabber"/u);
  assert.match(error, /part "grabber"/u);
  assert.match(error, /absent from behaviours\.json parts/u);
});

test('diagnose reports required fields for an entry with a known kind', async (t) => {
  const job = jobWithMatches(t, [
    { need: 'primary-action', match: 'controls.shared.button' },
  ]);

  // The Button has a card, and no kind any more. This is its record as the older route needs it.
  const controls = JSON.parse(readFileSync(path.join(repository, 'token_catalog/02-controls.tokens.json'), 'utf8'));
  controls.controls.shared.button.$extensions['app.caelos'].kind = 'button';
  const requirements = await diagnose({ jobFolder: job, catalog: [{ tier: 2, value: controls }] });
  const { requiredFields: buttonRequiredFields } = await import('../templates/button.mjs');
  assert.deepEqual(requirements.templates.button, buttonRequiredFields);
  assert.deepEqual(requirements.entries[0], {
    entry: 'controls.shared.button',
    tier: 2,
    kind: 'button',
    requiredFields: buttonRequiredFields,
    missingFields: [],
    needsKind: false,
    currentRecipe: requirements.entries[0].currentRecipe,
  });
  assert.equal(requirements.entries[0].currentRecipe.kind, 'button');
});

test('diagnose reports that a kindless entry needs a kind', (t) => {
  const job = jobWithMatches(t, [
    { need: 'menu', match: 'overlays.shared.menu' },
  ], {
    need: {
      id: 'menu', what: 'A menu', purpose: 'Exercise a kindless entry',
      role: 'menu', states: [], parts: [], triggers: ['none'],
    },
  });

  const requirements = runDiagnose(job);
  assert.deepEqual(requirements.entries[0], {
    entry: 'overlays.shared.menu',
    tier: 3,
    kind: null,
    requiredFields: null,
    missingFields: null,
    needsKind: true,
    currentRecipe: requirements.entries[0].currentRecipe,
  });
  assert.equal(Object.hasOwn(requirements.entries[0].currentRecipe, 'kind'), false);
});

test('diagnose reports an unknown kind without throwing', async (t) => {
  const job = jobWithMatches(t, [
    { need: 'mystery', match: 'controls.shared.mystery' },
  ], {
    need: {
      id: 'mystery', what: 'A mystery control', purpose: 'Exercise an unknown kind',
      role: 'button', states: [], parts: [], triggers: ['none'],
    },
  });
  const catalog = [{
    tier: 2,
    value: {
      controls: {
        shared: {
          mystery: {
            $extensions: {
              'app.caelos': { kind: 'foo' },
            },
          },
        },
      },
    },
  }];

  const requirements = await diagnose({ jobFolder: job, catalog });
  assert.deepEqual(requirements.entries[0], {
    entry: 'controls.shared.mystery',
    tier: 2,
    kind: 'foo',
    requiredFields: null,
    missingFields: null,
    needsKind: false,
    unknownKind: true,
    currentRecipe: { kind: 'foo' },
  });
});

test('diagnose fails when a composer part names a missing parent slot', async (t) => {
  const job = jobWithMatches(t, composerMatches({ slot: 'footer.send' }), {
    needs: composerNeeds,
    behaviours: null,
  });

  await assert.rejects(
    diagnose({
      jobFolder: job,
      catalog: composerCatalog({ toolbar: { sendFill: 'composer/send-fill' } }),
    }),
    (error) => error.message.includes('composer')
      && error.message.includes('send-message-button')
      && error.message.includes('footer'),
  );
});

test('diagnose fails when a composer part names a missing role path', async (t) => {
  const job = jobWithMatches(t, composerMatches({
    roles: { rest: { 'background-color': 'toolbar.missing' } },
  }), {
    needs: composerNeeds,
    behaviours: null,
  });

  await assert.rejects(
    diagnose({
      jobFolder: job,
      catalog: composerCatalog({ toolbar: { sendFill: 'composer/send-fill' } }),
    }),
    (error) => error.message.includes('composer')
      && error.message.includes('send-message-button')
      && error.message.includes('toolbar.missing'),
  );
});

test('diagnose passes a composer whose slots and role paths are covered', async (t) => {
  const job = jobWithMatches(t, composerMatches(), { needs: composerNeeds, behaviours: null });

  await assert.doesNotReject(diagnose({
    jobFolder: job,
    catalog: composerCatalog({ toolbar: { sendFill: 'composer/send-fill' } }),
  }));
});

test('diagnose marks a region without slotRoles as identity unverified', async (t) => {
  const job = jobWithMatches(t, composerMatches(), { needs: composerNeeds, behaviours: null });

  const requirements = await diagnose({ jobFolder: job, catalog: composerCatalog() });

  assert.equal(requirements.entries[0].identity, 'unverified');
});
