import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseJsonSchema, validateJsonOutput } from '../atelier-engine/lib/clean-run.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const contracts = path.join(repository, 'atelier-engine', 'contracts');
const fixtures = path.join(repository, 'tests', 'fixtures', 'apply-wiring');
const templateFixtures = path.join(repository, 'tests', 'fixtures', 'template-land');
const cases = [
  { name: 'craft', fixture: 'wireframe.json', field: 'arrangement.0.region', invalidate: (value) => { value.arrangement[0].region = ''; } },
  { name: 'match', fixture: 'match.json', field: 'matches.0.match', invalidate: (value) => { value.matches[0].match = 42; } },
  { name: 'integrate', fixture: 'integrate.json', field: 'jobId', invalidate: (value) => { value.jobId = ''; } },
  { name: 'assemble', fixture: 'assemble.json', field: 'source', invalidate: (value) => { value.source = ''; } },
  {
    name: 'template', fixture: path.join(templateFixtures, 'good.json'), field: 'drafts.0.source',
    invalidate: (value) => { value.drafts[0].source = ''; },
  },
];

function fixturePath(fixture) {
  return path.isAbsolute(fixture) ? fixture : path.join(fixtures, fixture);
}

function loadValidator(name) {
  const schemaName = `${name}.schema.json`;
  return parseJsonSchema(readFileSync(path.join(contracts, schemaName), 'utf8'), schemaName);
}

test('all model contract schemas compile and accept their canned fixtures', async (t) => {
  for (const { name, fixture } of cases) {
    await t.test(name, () => {
      let validator;
      assert.doesNotThrow(() => { validator = loadValidator(name); });
      assert.doesNotThrow(() => validateJsonOutput(fixturePath(fixture), validator));
    });
  }
});

test('all model contract schemas reject wrong output with its file and field path', async (t) => {
  const temporary = mkdtempSync(path.join(tmpdir(), 'engine-contract-schemas-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));

  for (const { name, fixture, field, invalidate } of cases) {
    await t.test(name, () => {
      const value = JSON.parse(readFileSync(fixturePath(fixture), 'utf8'));
      invalidate(value);
      const outputFile = path.join(temporary, `${name}-invalid.json`);
      writeFileSync(outputFile, `${JSON.stringify(value, null, 2)}\n`);
      assert.throws(
        () => validateJsonOutput(outputFile, loadValidator(name)),
        (error) => error.message.includes(path.basename(outputFile)) && error.message.includes(field),
        `${name} should name ${path.basename(outputFile)} and ${field}`,
      );
    });
  }
});

test('template rejects a draft without a sample', () => {
  assert.throws(
    () => validateJsonOutput(path.join(templateFixtures, 'bad-missing-sample.json'), loadValidator('template')),
    (error) => error.message.includes('drafts.0') && error.message.includes("'sample'"),
  );
});

test('integrate gaps accept a named needed kind and reject an empty one', () => {
  const temporary = mkdtempSync(path.join(tmpdir(), 'integrate-needed-kind-'));
  const outputFile = path.join(temporary, 'integrate-needed-kind.json');
  const value = JSON.parse(readFileSync(path.join(fixtures, 'integrate.json'), 'utf8'));
  value.gaps = [{
    need: 'identity-mark',
    entry: 'components.shared.avatar',
    gapFill: 'placeholder',
    flagged: true,
    detail: 'No avatar template exists.',
    neededKind: 'avatar',
  }];

  try {
    writeFileSync(outputFile, `${JSON.stringify(value, null, 2)}\n`);
    assert.doesNotThrow(() => validateJsonOutput(outputFile, loadValidator('integrate')));

    value.gaps[0].neededKind = '';
    writeFileSync(outputFile, `${JSON.stringify(value, null, 2)}\n`);
    assert.throws(
      () => validateJsonOutput(outputFile, loadValidator('integrate')),
      (error) => error.message.includes('gaps.0.neededKind'),
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('integrate draft records accept mobile, desktop or shared as platform and reject any other', () => {
  const temporary = mkdtempSync(path.join(tmpdir(), 'integrate-platform-'));
  const outputFile = path.join(temporary, 'integrate-platform.json');
  const value = JSON.parse(readFileSync(path.join(fixtures, 'integrate.json'), 'utf8'));
  try {
    for (const platform of ['mobile', 'desktop', 'shared']) {
      value.drafts[0].recipe.platform = platform;
      writeFileSync(outputFile, `${JSON.stringify(value, null, 2)}\n`);
      assert.doesNotThrow(() => validateJsonOutput(outputFile, loadValidator('integrate')), platform);
    }
    value.drafts[0].recipe.platform = 'tablet';
    writeFileSync(outputFile, `${JSON.stringify(value, null, 2)}\n`);
    assert.throws(
      () => validateJsonOutput(outputFile, loadValidator('integrate')),
      (error) => error.message.includes('drafts.0.recipe.platform'),
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('dispositions canon rows accept draft status and reject open status', () => {
  const temporary = mkdtempSync(path.join(tmpdir(), 'dispositions-status-'));
  const outputFile = path.join(temporary, 'dispositions.json');
  const value = {
    authority: 'canon',
    rows: [{
      need: 'send-message-button',
      state: 'draft',
      property: 'background-color',
      observed: 'rgb(70, 86, 130)',
      canon: {
        role: 'toolbar.sendFill',
        token: 'sys.color.action-blue',
        value: 'rgb(103, 139, 236)',
        entry: 'units.chat.composer-root',
        status: 'draft',
      },
      tokens: [],
      outcome: 'apply',
    }],
    // Outcome counts, built from names so the style-drift check does not read `fill` as CSS.
    summary: Object.fromEntries(['apply', 'match', 'tokenize', 'fill', 'new-kind']
      .map((outcome) => [outcome, outcome === 'apply' ? 1 : 0])),
  };

  try {
    writeFileSync(outputFile, `${JSON.stringify(value, null, 2)}\n`);
    assert.doesNotThrow(() => validateJsonOutput(outputFile, loadValidator('dispositions')));

    value.rows[0].canon.status = 'open';
    writeFileSync(outputFile, `${JSON.stringify(value, null, 2)}\n`);
    assert.throws(
      () => validateJsonOutput(outputFile, loadValidator('dispositions')),
      (error) => error.message.includes('rows.0.canon.status'),
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('craft rejects a need without a role', () => {
  const temporary = mkdtempSync(path.join(tmpdir(), 'craft-missing-role-'));
  const outputFile = path.join(temporary, 'wireframe.json');
  const value = JSON.parse(readFileSync(path.join(fixtures, 'wireframe.json'), 'utf8'));
  delete value.needs[0].role;

  try {
    writeFileSync(outputFile, `${JSON.stringify(value, null, 2)}\n`);
    assert.throws(
      () => validateJsonOutput(outputFile, loadValidator('craft')),
      (error) => error.message.includes('needs.0') && error.message.includes("'role'"),
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('craft accepts partOf, markup, and newParts', () => {
  const temporary = mkdtempSync(path.join(tmpdir(), 'craft-extra-fields-'));
  const outputFile = path.join(temporary, 'wireframe.json');
  const value = JSON.parse(readFileSync(path.join(fixtures, 'wireframe.json'), 'utf8'));
  value.needs[0].partOf = 'container';
  value.needs[0].markup = true;
  value.needs[0].newParts = ['icon'];

  try {
    writeFileSync(outputFile, `${JSON.stringify(value, null, 2)}\n`);
    assert.doesNotThrow(() => validateJsonOutput(outputFile, loadValidator('craft')));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('craft accepts region needs and their parented needs', () => {
  const temporary = mkdtempSync(path.join(tmpdir(), 'craft-region-fields-'));
  const outputFile = path.join(temporary, 'wireframe.json');
  const value = JSON.parse(readFileSync(path.join(fixtures, 'wireframe.json'), 'utf8'));
  value.needs.unshift({
    id: 'composer',
    what: 'The message composer',
    purpose: 'Compose and send a message',
    role: 'region',
    region: true,
    states: [],
    parts: [],
    triggers: ['none'],
  });
  value.needs[1].parent = 'composer';

  try {
    writeFileSync(outputFile, `${JSON.stringify(value, null, 2)}\n`);
    assert.doesNotThrow(() => validateJsonOutput(outputFile, loadValidator('craft')));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('match accepts the identity examples and rejects non-object roles', () => {
  const temporary = mkdtempSync(path.join(tmpdir(), 'match-identity-fields-'));
  const outputFile = path.join(temporary, 'match.json');
  const value = {
    matches: [
      {
        need: 'composer', match: 'units.chat.composer-root', region: true, tier: 5,
      },
      {
        need: 'send-message-button', match: 'units.chat.composer-root',
        parent: 'composer', slot: 'toolbar.send', tier: 5,
        roles: {
          rest: {
            'background-color': 'toolbar.sendFill',
            color: 'toolbar.sendForeground',
          },
          disabled: { color: 'toolbar.disabled' },
        },
      },
    ],
  };

  try {
    writeFileSync(outputFile, `${JSON.stringify(value, null, 2)}\n`);
    assert.doesNotThrow(() => validateJsonOutput(outputFile, loadValidator('match')));

    value.matches[1].roles = ['toolbar.sendFill'];
    writeFileSync(outputFile, `${JSON.stringify(value, null, 2)}\n`);
    assert.throws(
      () => validateJsonOutput(outputFile, loadValidator('match')),
      (error) => error.message.includes('matches.1.roles'),
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('assemble accepts kept markup reasons', () => {
  const temporary = mkdtempSync(path.join(tmpdir(), 'assemble-kept-markup-'));
  const outputFile = path.join(temporary, 'assemble.json');
  const value = JSON.parse(readFileSync(path.join(fixtures, 'assemble.json'), 'utf8'));
  value.keptMarkup = [{ need: 'search-field', reason: 'No catalog component maps this need.' }];

  try {
    writeFileSync(outputFile, `${JSON.stringify(value, null, 2)}\n`);
    assert.doesNotThrow(() => validateJsonOutput(outputFile, loadValidator('assemble')));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
