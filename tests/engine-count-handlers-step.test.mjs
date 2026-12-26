import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { executeStep } from '../atelier-engine/lib/run.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const fixtures = path.join(repository, 'tests', 'fixtures', 'count-handlers-step');
const adapter = path.join(repository, 'atelier-engine', 'steps', 'count-handlers.mjs');

function makeJob(t, { assemble = 'assemble.json', behaviours = 'behaviours.json' } = {}) {
  const job = mkdtempSync(path.join(tmpdir(), 'engine-count-handlers-step-'));
  t.after(() => rmSync(job, { recursive: true, force: true }));
  copyFileSync(path.join(fixtures, assemble), path.join(job, 'assemble.json'));
  if (behaviours === 'behaviours-invalid.json') {
    const { contents } = JSON.parse(readFileSync(path.join(fixtures, behaviours), 'utf8'));
    writeFileSync(path.join(job, 'behaviours.json'), contents);
  } else {
    copyFileSync(path.join(fixtures, behaviours), path.join(job, 'behaviours.json'));
  }
  return job;
}

function runAdapter(job) {
  return spawnSync(process.execPath, [adapter, 'count-handlers', '--job', job], {
    cwd: repository,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function readResult(job) {
  return JSON.parse(readFileSync(path.join(job, 'handler-count.json'), 'utf8'));
}

function assertNoTemporaryScreen(job, expected) {
  assert.deepEqual(readdirSync(job).sort(), [...expected].sort());
}

test('(a) writes the passing handler result from Assemble source', (t) => {
  const job = makeJob(t);
  const result = runAdapter(job);

  assert.equal(result.status, 0, result.stderr);
  const output = readResult(job);
  assert.equal(output.passed, true);
  assert.deepEqual(output.missing, []);
  assert.deepEqual(output.problems, []);
  assert.deepEqual(output.declared, []);
  assert.deepEqual(output.entries.map(({ handler }) => handler), ['handleSave', 'handleCancel']);
  assertNoTemporaryScreen(job, ['assemble.json', 'behaviours.json', 'handler-count.json']);
});

test('(a2) a component of the design system says its own role, and the prop that its name comes from', (t) => {
  const job = makeJob(t);
  const source = (props) => `import { Button } from 'caelos-design-system-catalog/components/desktop';
export default function Page() {
  function handleSave() {}
  return <Button ${props} onClick={handleSave} />;
}
`;
  const write = (name, value) => writeFileSync(path.join(job, name), JSON.stringify(value));
  const assemble = (props) => write('assemble.json', { path: 'app/page.tsx', source: source(props), handlers: ['handleSave'], slotStylesheets: [] });
  write('behaviours.json', { screen: 'source-screen', lines: [{ id: 'save', kind: 'action', handler: 'handleSave',
    steps: [{ do: 'click', role: 'button', name: 'Save' }, { do: 'expect', role: 'status', name: 'Saved', expect: 'visible' }] }] });
  assemble('label="Save"');
  assert.match(runAdapter(job).stderr, /on Button \(role unknown/u, 'nothing says what a Button is');
  write('generated-components.json', { components: [{ id: 'controls.shared.button', component: 'Button', role: 'button', nameFrom: 'label' }] });
  assert.equal(runAdapter(job).status, 0, runAdapter(job).stderr);
  assert.deepEqual(readResult(job).covered.map(({ element: { role, name } }) => [role, name]), [['button', 'Save']]);
  // Words that the page puts together are no name that a check can know. An aria-label on the page wins.
  assemble('label={title}');
  assert.match(runAdapter(job).stderr, /name unknown/u);
  assemble('label="Go" aria-label="Save"');
  assert.equal(runAdapter(job).status, 0);
});

test('(a3) a component with behavior gets it from the page, or the page says what the app has to give', (t) => {
  const job = makeJob(t);
  const write = (name, value) => writeFileSync(path.join(job, name), JSON.stringify(value));
  const assemble = (element, keptMarkup = []) => write('assemble.json', { path: 'app/page.tsx', source: `export default () => ${element};\n`, handlers: [], slotStylesheets: [], keptMarkup });
  const id = 'overlays.shared.alert-permission';
  write('behaviours.json', { screen: 'source-screen', lines: [] });
  write('generated-components.json', {
    components: [{ id, component: 'AlertPermission', behavior: `src/behavior/${id}.ts` }, { id: 'primitives.shared.icon', component: 'Icon' }],
    needComponents: [{ need: 'permission', id, component: 'AlertPermission' }, { need: 'glyph', id: 'primitives.shared.icon', component: 'Icon' }],
  });
  assemble('<AlertPermission title="Send it" behavior={permission} />');
  assert.equal(runAdapter(job).status, 0);
  for (const element of ['<AlertPermission title="Send it" />', '<AlertPermission {...rest} />']) {
    assemble(element);
    const result = runAdapter(job);
    assert.equal(result.status, 1, element);
    assert.match(result.stderr, /AlertPermission at 1:\d+ has no behavior.*BehaviorProps in src\/behavior\/overlays\.shared\.alert-permission\.ts.*keptMarkup/u);
    assert.equal(readResult(job).passed, false);
  }
  // Left out: the page has to say why, for each place. A component without behavior is no question here.
  assemble('<main />');
  assert.match(runAdapter(job).stderr, /permission has AlertPermission, and the page neither uses it nor says in keptMarkup why/u);
  assemble('<main />', [{ need: 'permission', reason: 'The app has to give messageBox first.' }]);
  assert.equal(runAdapter(job).status, 0, runAdapter(job).stderr);
});

test('(b) writes the refusal result and lets the runner report the missing handler', (t) => {
  const job = makeJob(t, { behaviours: 'behaviours-missing.json' });
  const result = runAdapter(job);

  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /handleCancel/);
  const output = readResult(job);
  assert.equal(output.passed, false);
  assert.deepEqual(output.missing.map(({ handler }) => handler), ['handleCancel']);
  assertNoTemporaryScreen(job, ['assemble.json', 'behaviours.json', 'handler-count.json']);

  writeFileSync(path.join(job, 'chain.json'), `${JSON.stringify({
    chain: 'count-handlers-fixture',
    commit: '0'.repeat(40),
    steps: [{
      step: 'count-handlers',
      kind: 'script',
      script: 'atelier-engine/steps/count-handlers.mjs',
      inputs: ['assemble.json', 'behaviours.json'],
      outputs: ['handler-count.json'],
      check: 'npm run check:catalog',
    }],
  }, null, 2)}\n`);
  assert.throws(() => executeStep('count-handlers', job), /step count-handlers exited 1:.*handleCancel/s);
  assertNoTemporaryScreen(job, ['assemble.json', 'behaviours.json', 'chain.json', 'handler-count.json']);
});

test('(c) malformed Assemble and behaviour inputs exit 2 with the file and fix', async (t) => {
  const cases = [
    { assemble: 'assemble-no-source.json', pattern: /assemble\.json.*source.*(?:fix|add)/is },
    { behaviours: 'behaviours-invalid.json', pattern: /behaviours\.json.*(?:invalid JSON|parse).*(?:fix|correct)/is },
  ];

  for (const fixtureCase of cases) {
    await t.test(JSON.stringify(fixtureCase), (inner) => {
      const job = makeJob(inner, fixtureCase);
      const result = runAdapter(job);
      assert.equal(result.status, 2, `${result.stdout}${result.stderr}`);
      assert.match(result.stderr, fixtureCase.pattern);
      assertNoTemporaryScreen(job, ['assemble.json', 'behaviours.json']);
    });
  }
});

test('(d) removes the temporary screen after pass, refusal, and input errors', (t) => {
  const cases = [
    {},
    { behaviours: 'behaviours-missing.json' },
    { assemble: 'assemble-no-source.json' },
    { behaviours: 'behaviours-invalid.json' },
  ];

  for (const fixtureCase of cases) {
    const job = makeJob(t, fixtureCase);
    runAdapter(job);
    const expected = ['assemble.json', 'behaviours.json'];
    if (fixtureCase.assemble !== 'assemble-no-source.json' && fixtureCase.behaviours !== 'behaviours-invalid.json') {
      expected.push('handler-count.json');
    }
    assertNoTemporaryScreen(job, expected);
  }
});
