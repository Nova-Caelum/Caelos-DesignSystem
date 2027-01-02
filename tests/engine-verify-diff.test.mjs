import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { observe } from '../atelier-engine/steps/observe.mjs';
import { verifyDiff } from '../atelier-engine/steps/verify-diff.mjs';
import { serveStatic } from '../scripts/behaviour-check/run-behaviours.mjs';

const pageStates = [
  { name: 'rest', before: [] },
  { name: 'draft', before: [{ fill: { role: 'textbox', name: 'Message' }, value: 'hello' }] },
];

const wireframe = {
  container: 'plain',
  arrangement: [{ region: 'main', needs: ['send-message-button', 'alpha-glyph'] }],
  needs: [
    {
      id: 'send-message-button', what: 'Send', purpose: 'Send the draft', role: 'button',
      states: ['rest', 'draft'], parts: [], observedAs: { role: 'button', name: 'Compose' }, triggers: ['send'],
    },
    {
      id: 'alpha-glyph', what: 'Alpha glyph', purpose: 'Show identity', role: 'img',
      states: ['rest'], parts: [], observedAs: { role: 'img', name: 'Alpha' }, triggers: ['none'],
    },
  ],
};

function page({ draft = 'rgb(103, 139, 236)', padding = '4px', glyph = '12px' } = {}) {
  return `<!doctype html>
<html><body>
  <input aria-label="Message" />
  <button aria-label="Compose">Send</button>
  <span role="img" aria-label="Alpha"></span>
  <script>
    const input = document.querySelector('input');
    const button = document.querySelector('button');
    const glyph = document.querySelector('[role="img"]');
    Object.assign(button.style, {
      boxSizing: 'border-box', width: '34px', height: '34px', paddingTop: ${JSON.stringify(padding)},
      paddingLeft: '6px', border: '1px solid rgb(70, 70, 80)', borderRadius: '8px',
      backgroundColor: 'rgb(37, 37, 46)', color: 'rgb(230, 230, 235)', fontSize: '14px',
      fontWeight: '600', lineHeight: '20px', opacity: '1'
    });
    Object.assign(glyph.style, { display: 'inline-block', width: ${JSON.stringify(glyph)}, height: ${JSON.stringify(glyph)} });
    input.addEventListener('input', () => { button.style.backgroundColor = input.value ? ${JSON.stringify(draft)} : 'rgb(37, 37, 46)'; });
  </script>
</body></html>`;
}

async function fixture(t, rebuiltOptions = {}, testWireframe = wireframe) {
  const root = mkdtempSync(path.join(tmpdir(), 'verify-diff-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const originalFolder = path.join(root, 'original');
  const rebuiltFolder = path.join(root, 'rebuilt');
  const jobFolder = path.join(root, 'job');
  for (const folder of [originalFolder, rebuiltFolder, jobFolder]) mkdirSync(folder);
  writeFileSync(path.join(originalFolder, 'index.html'), page({ draft: 'rgb(45, 45, 55)' }));
  writeFileSync(path.join(rebuiltFolder, 'index.html'), page(rebuiltOptions));
  const originalServer = await serveStatic(originalFolder);
  const rebuiltServer = await serveStatic(rebuiltFolder);
  t.after(async () => {
    await originalServer.close();
    await rebuiltServer.close();
  });
  const observed = await observe({ url: originalServer.url, wireframe: testWireframe, pageStates });
  writeFileSync(path.join(jobFolder, 'wireframe.json'), `${JSON.stringify(testWireframe, null, 2)}\n`);
  writeFileSync(path.join(jobFolder, 'observe.json'), `${JSON.stringify({
    originalUrl: originalServer.url,
    rebuiltUrl: rebuiltServer.url,
    commit: '0123456789abcdef0123456789abcdef01234567',
    pageStates,
  }, null, 2)}\n`);
  writeFileSync(path.join(jobFolder, 'observed.json'), `${JSON.stringify({
    ...observed,
    commit: '0123456789abcdef0123456789abcdef01234567',
  }, null, 2)}\n`);
  const dispositionRows = [{
    need: 'send-message-button', state: 'draft', property: 'background-color',
    observed: 'rgb(45, 45, 55)',
    canon: {
      role: 'toolbar.sendFill', token: 'sys.color.action-blue',
      value: 'rgb(103, 139, 236)', entry: 'units.chat.composer-root',
    },
    tokens: [], outcome: 'apply',
  }];
  const none = [].length;
  writeFileSync(path.join(jobFolder, 'dispositions.json'), `${JSON.stringify({
    authority: 'canon',
    rows: dispositionRows,
    summary: { apply: dispositionRows.length, match: none, tokenize: none, fill: none, 'new-kind': none },
  }, null, 2)}\n`);
  writeFileSync(path.join(jobFolder, 'identity-match.json'), `${JSON.stringify({
    send_button: {
      need: 'send-message-button', entry: 'units.chat.composer-root',
      slot: 'toolbar.send', outcomes: ['apply'],
    },
  }, null, 2)}\n`);
  writeFileSync(path.join(jobFolder, 'assemble.json'), `${JSON.stringify({
    keptMarkup: [{ need: 'alpha-glyph', reason: 'kept' }],
  }, null, 2)}\n`);
  writeFileSync(path.join(jobFolder, 'land.json'), `${JSON.stringify({
    commit: 'fedcba9876543210fedcba9876543210fedcba98',
  }, null, 2)}\n`);
  return jobFolder;
}

test('verify-diff accepts a canon apply difference and records corrected send evidence', async (t) => {
  const jobFolder = await fixture(t);
  const result = await verifyDiff({ jobFolder });
  assert.deepEqual(result, {
    explained: 1,
    unexplained: 0,
    vanished: 0,
    unrealised: 0,
    changedUnmeasured: 0,
    neverMeasured: 0,
    neverMeasuredRebuilt: 0,
    needs: 2,
    differences: [],
  });
  assert.deepEqual(JSON.parse(readFileSync(path.join(jobFolder, 'verify-diff.json'), 'utf8')), result);
  assert.equal(
    JSON.parse(readFileSync(path.join(jobFolder, 'observed-rebuilt.json'), 'utf8')).commit,
    'fedcba9876543210fedcba9876543210fedcba98',
  );
  assert.equal(JSON.parse(readFileSync(path.join(jobFolder, 'identity-match.json'), 'utf8')).send_button_corrected, true);
});

test('verify-diff rejects an apply row the rebuilt app did not realise', async (t) => {
  const jobFolder = await fixture(t, { draft: 'rgb(45, 45, 55)' });
  await assert.rejects(
    verifyDiff({ jobFolder }),
    /unrealised apply rows:[\s\S]*send-message-button[\s\S]*draft[\s\S]*background-color[\s\S]*Next: the slot paint did not reach this element\. Check its data-caelos-slot mark and generated\/slots, then rerun from assemble\./u,
  );
  assert.deepEqual(JSON.parse(readFileSync(path.join(jobFolder, 'verify-diff.json'), 'utf8')), {
    explained: 0,
    unexplained: 0,
    vanished: 0,
    unrealised: 1,
    changedUnmeasured: 0,
    neverMeasured: 0,
    neverMeasuredRebuilt: 0,
    needs: 2,
    differences: [],
  });
});

test('verify-diff rejects a changed need with no observedAs as never measured', async (t) => {
  const testWireframe = structuredClone(wireframe);
  testWireframe.needs.push({
    id: 'unlocated-control', what: 'Unlocated control', purpose: 'Exercise missing measurement', role: 'button',
    states: ['rest'], parts: [], triggers: ['none'],
  });
  const jobFolder = await fixture(t, {}, testWireframe);

  await assert.rejects(
    verifyDiff({ jobFolder }),
    /unlocated-control.*never measured/isu,
  );
  assert.equal(
    JSON.parse(readFileSync(path.join(jobFolder, 'verify-diff.json'), 'utf8')).changedUnmeasured,
    1,
  );
});

test('verify-diff rejects a changed need absent in every listed page state', async (t) => {
  const testWireframe = structuredClone(wireframe);
  testWireframe.needs.push({
    id: 'absent-control', what: 'Absent control', purpose: 'Exercise absent measurement', role: 'button',
    states: ['rest'], parts: [], observedAs: { role: 'button', name: 'Absent' }, triggers: ['none'],
  });
  const jobFolder = await fixture(t, {}, testWireframe);

  await assert.rejects(
    verifyDiff({ jobFolder }),
    /absent-control.*never measured.*absent in every page state/isu,
  );
});

test('verify-diff allows a kept need with no observedAs and counts it as never measured', async (t) => {
  const testWireframe = structuredClone(wireframe);
  delete testWireframe.needs.find((need) => need.id === 'alpha-glyph').observedAs;
  const jobFolder = await fixture(t, {}, testWireframe);

  const result = await verifyDiff({ jobFolder });
  assert.equal(result.changedUnmeasured, 0);
  assert.equal(result.neverMeasured, 1);
});

test('verify-diff rejects an apply row whose need and state were not measured in the rebuilt page', async (t) => {
  const jobFolder = await fixture(t, { draft: 'rgb(45, 45, 55)' });
  const dispositionsFile = path.join(jobFolder, 'dispositions.json');
  const dispositions = JSON.parse(readFileSync(dispositionsFile, 'utf8'));
  dispositions.rows[0].state = 'unlisted';
  writeFileSync(dispositionsFile, `${JSON.stringify(dispositions, null, 2)}\n`);

  await assert.rejects(
    verifyDiff({ jobFolder }),
    /send-message-button.*unlisted.*not measured in the rebuilt page/isu,
  );
});

test('verify-diff writes all measurement count keys for a passing run', async (t) => {
  const jobFolder = await fixture(t);
  await verifyDiff({ jobFolder });
  const result = JSON.parse(readFileSync(path.join(jobFolder, 'verify-diff.json'), 'utf8'));

  assert.deepEqual({
    changedUnmeasured: result.changedUnmeasured,
    neverMeasured: result.neverMeasured,
    neverMeasuredRebuilt: result.neverMeasuredRebuilt,
    needs: result.needs,
  }, {
    changedUnmeasured: 0,
    neverMeasured: 0,
    neverMeasuredRebuilt: 0,
    needs: 2,
  });
});

test('verify-diff records each unexplained difference for the pause, and does not fail for that alone', async (t) => {
  const jobFolder = await fixture(t, { padding: String(5) + 'px' });
  const result = await verifyDiff({ jobFolder });
  assert.equal(result.unexplained, pageStates.length);
  assert.deepEqual(result.differences, pageStates.map(({ name: state }) => ({
    need: 'send-message-button', state, property: 'padding-top', category: 'spacing',
    original: String(4) + 'px', rebuilt: String(5) + 'px',
  })));
  assert.deepEqual(JSON.parse(readFileSync(path.join(jobFolder, 'verify-diff.json'), 'utf8')), result);
});

test('verify-diff fails with both in the message when something else is wrong beside an unexplained difference', async (t) => {
  const jobFolder = await fixture(t, { padding: String(5) + 'px', glyph: '0' + 'px' });
  await assert.rejects(verifyDiff({ jobFolder }), /unexplained differences:[\s\S]*padding-top[\s\S]*vanished needs:[\s\S]*alpha-glyph/u);
  assert.equal(JSON.parse(readFileSync(path.join(jobFolder, 'verify-diff.json'), 'utf8')).differences.length > 0, true);
});

test('verify-diff rejects a visible original glyph that becomes a zero box', async (t) => {
  const jobFolder = await fixture(t, { glyph: '0' + 'px' });
  await assert.rejects(verifyDiff({ jobFolder }), /alpha-glyph.*vanished/iu);
  assert.equal(JSON.parse(readFileSync(path.join(jobFolder, 'verify-diff.json'), 'utf8')).vanished, 1);
});

test('verify-diff records false send evidence when rejecting a rebuilt draft that does not equal canon', async (t) => {
  const jobFolder = await fixture(t, { draft: 'rgb(45, 45, 55)' });
  await assert.rejects(verifyDiff({ jobFolder }), /unrealised apply rows:/u);
  const identity = JSON.parse(readFileSync(path.join(jobFolder, 'identity-match.json'), 'utf8'));
  assert.equal(identity.send_button_corrected, false);
  assert.deepEqual(identity.send_button_values, {
    rebuilt: 'rgb(45, 45, 55)',
    canon: 'rgb(103, 139, 236)',
  });
  assert.equal(JSON.parse(readFileSync(path.join(jobFolder, 'verify-diff.json'), 'utf8')).unrealised, 1);
});

test('verify-diff refuses a rebuilt URL without HTTP 200 and gives the resume command', async (t) => {
  const jobFolder = await fixture(t);
  const configFile = path.join(jobFolder, 'observe.json');
  const config = JSON.parse(readFileSync(configFile, 'utf8'));
  config.rebuiltUrl = 'http://127.0.0.1:1';
  writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);
  await assert.rejects(
    verifyDiff({ jobFolder }),
    /start the rebuilt app at http:\/\/127\.0\.0\.1:1, then resume with ae try --resume/iu,
  );
});

test('verify-diff compares the selected group and reports its loss', async () => {
  const { compareMeasurements } = await import('../atelier-engine/steps/verify-diff.mjs');
  const look = color => ({ visible: true, disabled: false, text: 'Files', box: [28, 28], style: { color } });
  const rest = look('black');
  const copy = { ...look('blue'), as: ['selected'], evidence: ['aria-current'], instances: 1 };
  const observation = copies => ({ needs: { flow: { found: true, states: { rest: { ...rest, copies } } } } });
  const original = observation([copy]);
  const rebuilt = observation([{ ...copy, ...look('red') }]);
  const rows = [{ need: 'flow', state: 'rest', property: 'color', outcome: 'apply', canon: { value: 'red' } }];
  assert.deepEqual(compareMeasurements(original, rebuilt, rows).unexplained, [{
    need: 'flow', state: 'rest', as: ['selected'], property: 'color', category: 'colour',
    original: 'blue', rebuilt: 'red',
  }]);
  assert.deepEqual(compareMeasurements(original, observation([]), rows).vanished, [{
    need: 'flow', state: 'rest', as: ['selected'], reason: 'copy group is missing',
  }]);
});
