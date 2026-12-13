import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { plan, mocks, hash } from './trial-fixture.mjs';
import { createTrial, compareDurable, trialBalance } from './trial-ledger.mjs';

function fresh() {
  const cache = resolve('node_modules/.cache/guide-evidence');
  mkdirSync(cache, { recursive: true });
  return join(mkdtempSync(join(cache, 'trial-budget-')), 'budget.sqlite');
}

const racer = `
  import { writeSync } from 'node:fs';
  import { plan, mocks } from './tests/guide/trial-fixture.mjs';
  import { compareDurable } from './tests/guide/trial-ledger.mjs';
  const io = { route: plan.route, measure: mocks().measure, transport() {
    writeSync(1, 'dispatch');
    process.kill(process.pid, 'SIGKILL');
  }};
  process.send('ready');
  await new Promise(resolve => process.once('message', resolve));
  const report = await compareDurable(process.argv[1], plan, io, mocks().score);
  writeSync(1, report.blocked ?? 'unexpected');
`;

test('competing processes and a crash at dispatch leave exactly one full hold after restart', async () => {
  const file = fresh();
  createTrial(file, plan);
  const workers = [0, 1].map(() => fork(file, [], {
    execArgv: ['--input-type=module', '-e', racer], env: { PATH: process.env.PATH }, timeout: 30000, silent: true,
  }));
  const outcomes = workers.map(async child => {
    let log = '';
    child.stdout.on('data', chunk => log += chunk);
    const [code, signal] = await once(child, 'close');
    return [log, code, signal];
  });
  await Promise.all(workers.map(child => once(child, 'message')));
  workers.forEach(child => child.send('go'));
  assert.deepEqual((await Promise.all(outcomes)).sort(), [['dispatch', null, 'SIGKILL'], ['transport', 0, null]]);
  const expected = { attempts: 1, pendingRequestId: hash([hash(plan), 0, '01']),
    spentMicros: 0, heldMicros: 456, availableMicros: 1080 };
  assert.deepEqual(trialBalance(file, plan), expected);
  assert.throws(() => createTrial(file, plan), /EEXIST/);
  let calls = 0;
  const replay = await compareDurable(file, plan, { route: plan.route, measure: () => 200, transport: () => calls++ }, mocks().score);
  assert.equal(calls, 0);
  assert.equal(replay.blocked, 'transport');
  assert.deepEqual(replay.balance, expected);
});

test('an independent owner key rejects false success, counts settled costs and survives replay', async () => {
  const file = fresh();
  createTrial(file, plan);
  const { measure, transport } = mocks();
  const expected = new Map([['01', 'grid']]);
  const score = (id, text) => {
    const reply = JSON.parse(text);
    const wrong = reply.owner !== expected.get(id);
    return { verified: !wrong, wrongOwners: Number(wrong), missedActions: 0, recoveries: 0, humanDecisions: 0 };
  };
  let calls = 0;
  const io = { route: plan.route, measure, transport(request) {
    calls++;
    assert.equal('score' in request || 'id' in request, false);
    const receipt = transport(request);
    if (request.adapter === 'pi') receipt.text = '{"owner":"panel","success":true}';
    return receipt;
  }};
  const result = await compareDurable(file, plan, io, score);
  assert.equal(result.blocked, null);
  assert.equal(result.custody, 'local-rehearsal');
  assert.equal(result.wrongOwners, 1);
  assert.equal(result.successes, 1);
  assert.equal(result.costPerVerifiedSuccessMicros, 432);
  assert.deepEqual(result.balance, {
    attempts: 2, pendingRequestId: null, spentMicros: 432, heldMicros: 0, availableMicros: 1104,
  });
  const replay = await compareDurable(file, plan, io, score);
  assert.equal(calls, 2);
  assert.equal(replay.blocked, 'transport');
  assert.deepEqual(replay.balance, result.balance);
  assert.doesNotMatch(readFileSync(file, 'latin1'), /Which role|grid|panel/);
});

test('invalid batch, route or rate blocks dispatch and an invalid receipt never releases funds', async () => {
  const file = fresh();
  const io = { ...mocks(), route: plan.route };
  let calls = 0;
  io.transport = request => {
    calls++;
    return { ...mocks().transport(request), spendMicros: 0.5 };
  };
  const run = (p, transport = io) => compareDurable(file, p, transport, mocks().score);
  await assert.rejects(run(plan), /ENOENT/);
  for (const spendMicros of [1535, 1536.1, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => createTrial(file, { ...plan, caps: { ...plan.caps, spendMicros } }), /preflight/);
  }
  createTrial(file, plan);
  await assert.rejects(run(plan, { ...io, route: 'other' }), /refused/);
  await assert.rejects(run({ ...plan, policy: 'different' }), /refused/);
  const changed = structuredClone(plan);
  changed.route = changed.checks.models[0].route = 'other';
  await assert.rejects(run(changed, { ...io, route: 'other' }), /refused/);
  await assert.rejects(run({ ...plan, caps: { ...plan.caps, spendMicros: 2000 } }), /refused/);
  assert.equal(calls, 0);
  const fault = await run(plan);
  assert.equal(fault.spendMicros, null);
  assert.equal(fault.blocked, 'transport');
  assert.equal(fault.balance.heldMicros, 456);
  assert.equal(calls, 1);
});

test('full-price failures exhaust the batch without rounding or fallback', async () => {
  const file = fresh();
  createTrial(file, plan);
  let calls = 0;
  const io = { route: plan.route, measure: () => 512, transport(request) {
    calls++;
    const { requestId, adapter, model, route, inputTokens, maxOutputTokens, maxSpendMicros } = request;
    assert.deepEqual([inputTokens, maxOutputTokens, maxSpendMicros], [512, 128, 768]);
    return { requestId, adapter, model, route, requests: 1, retries: 0, fallbacks: 0, auxiliary: 0,
      tools: [], status: 'failed', text: null, inputTokens, outputTokens: 128, spendMicros: 768 };
  }};
  const report = await compareDurable(file, plan, io, mocks().score);
  assert.equal(report.blocked, null);
  assert.equal(report.costPerVerifiedSuccessMicros, null);
  assert.equal(report.balance.spentMicros, plan.caps.spendMicros);
  assert.equal(report.balance.availableMicros, 0);
  assert.equal((await compareDurable(file, plan, io, mocks().score)).blocked, 'transport');
  assert.equal(calls, 2);
});
