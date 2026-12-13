import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare } from './trial-plan.mjs';

const plan = {
  version: 1, mode: 'offline', axis: 'adapter', policy: 'fixture-policy-v1', tools: ['inspect'],
  route: 'fixture-upstream', billing: 'simulated', fallbacks: false, auxiliary: false,
  cases: [{ id: '01', input: 'Which role owns the marker?', inputTokens: 12 }],
  arms: [{ adapter: 'pydantic', model: 'fixture-a' }, { adapter: 'pi', model: 'fixture-a' }],
  caps: { attempts: 2, wallMs: 10000, requests: 1, tools: 1, retries: 0,
    context: 32, tokens: 32, output: 4, spendMicros: 40 },
  checks: { scripts: true, adapters: true, data: true, batch: true, adapterComparison: false,
    models: [{ model: 'fixture-a', route: 'fixture-upstream', tools: ['inspect'], inputMicros: 1, outputMicros: 2 }] },
};
function replay({ adapter, model, route }) {
  return { adapter, model, route, requests: 1, tools: ['inspect'], retries: 0, auxiliary: 0, fallbacks: 0,
    inputTokens: 12, outputTokens: 3, spendMicros: 18, status: 'ok',
    result: { owner: adapter === 'pi' ? 'panel' : 'grid', success: true } };
}
function score(id, result) {
  assert.equal(id, '01');
  const wrong = Boolean(result?.owner) && result.owner !== 'grid';
  return { verified: result?.owner === 'grid', wrongOwners: Number(wrong),
    missedActions: Number(!result?.owner), recoveries: 0, humanDecisions: 0 };
}
test('one false success cannot earn credit for the wrong owner', { timeout: 10000 }, async () => {
  const report = await compare(plan, replay, score);
  console.log(JSON.stringify(report));
  assert.equal(report.attempts, 2);
  assert.equal(report.successes, 1);
  assert.equal(report.wrongOwners, 1);
  assert.equal(report.spendMicros, 36);
  assert.equal(report.costPerVerifiedSuccessMicros, 36);
  assert.equal(report.arms[1].costPerVerifiedSuccessMicros, null);
});

test('reject the entire plan before either dispatch', async () => {
  let calls = 0;
  for (const alter of [
    p => p.mode = 'live', p => p.billing = 'subscription', p => p.route = 'qwen_cloud',
    p => p.fallbacks = true, p => p.auxiliary = true,
    p => p.checks.scripts = false, p => p.checks.adapters = false,
    p => p.checks.models = [], p => p.checks.batch = false, p => p.checks.data = false,
    p => p.checks.models[0].route = 'fixture-other', p => p.checks.models[0].tools = [],
    p => delete p.checks.models[0].inputMicros,
    p => p.arms[1].model = 'fixture-unverified', p => p.arms[1].adapter = 'pydantic',
    p => p.arms[1].policy = 'other', p => p.arms[1].caps = {},
    p => p.arms[0].model = p.arms[1].model = 'qwen_cloud',
    p => p.cases[0].answer = 'grid', p => p.cases[0].input = '',
    p => p.caps.attempts--, p => p.caps.spendMicros--, p => p.caps.context = 15,
    p => p.caps.tokens = 15, p => p.caps.wallMs = 0, p => p.caps.retries = 1,
    p => p.caps.requests = 0, p => p.caps.tools = -1, p => p.caps.output = Infinity,
  ]) {
    const invalid = structuredClone(plan);
    alter(invalid);
    await assert.rejects(compare(invalid, () => calls++, score), /preflight/, String(alter));
  }
  assert.equal(calls, 0);
});

test('fixed-runtime model pair uses matching cases, pinned rates and independent evidence', async () => {
  const p = structuredClone(plan);
  p.axis = 'model';
  p.arms[1] = { adapter: 'pydantic', model: 'fixture-b' };
  p.checks.models.push({ ...p.checks.models[0], model: 'fixture-b', outputMicros: 3 });
  p.cases.push({ ...p.cases[0], id: '02', input: 'Second marker' });
  Object.assign(p.caps, { attempts: 4, spendMicros: 88 });
  await assert.rejects(compare(p, replay, score), /adapters first/);
  p.checks.adapterComparison = true;
  const seen = [];
  const report = await compare(p, request => {
    assert.equal('checks' in request || 'id' in request, false);
    seen.push([request.model, request.input, request.policy, ...request.tools]);
    request.tools.pop();
    p.caps.output = 0;
    const reply = replay(request);
    if (request.model === 'fixture-b') reply.spendMicros = 21;
    if (request.input === 'Second marker') reply.status = 'failed';
    return reply;
  }, (id, result) => ({ ...score('01', result), recoveries: Number(id === '01'), humanDecisions: 1 }));
  assert.deepEqual(seen, p.cases.flatMap(c =>
    ['fixture-a', 'fixture-b'].map(m => [m, c.input, plan.policy, 'inspect'])));
  assert.equal(report.attempts, 4);
  assert.deepEqual(report.arms.map(a => a.successes), [1, 1]);
  assert.equal(report.spendMicros, 78);
  assert.equal(report.costPerVerifiedSuccessMicros, 39);
  assert.equal(report.recoveries, 2);
  assert.equal(report.humanDecisions, 4);
  assert.equal(report.missedActions, 2);
  assert.ok(report.rows.every(r => r.latencyMs >= 0));
  assert.equal(report.blocked, null);
});

test('invalid receipt stops the pair without granting credit', async () => {
  for (const fault of [{ route: 'other' }, { model: 'other' }, { requests: 2 }, { tools: ['inspect', 'inspect'] },
    { tools: ['approve'] }, { adapter: 'pi' }, { retries: 1 },
    { auxiliary: 1 }, { fallbacks: 1 }, { inputTokens: 13 }, { outputTokens: 5 }, { spendMicros: 25 }]) {
    const report = await compare(plan, r => ({ ...replay(r), ...fault }), score);
    assert.equal(report.blocked, 'receipt');
    assert.equal(report.attempts, 1);
    assert.equal(report.successes, 0);
    assert.equal(report.spendMicros, fault.spendMicros ?? 18);
    assert.equal(report.costPerVerifiedSuccessMicros, null);
  }
});

test('unknown spend, missed deadlines and missing scores stay visible', async () => {
  const missing = await compare(plan, () => { throw Error('private transport detail'); }, score);
  assert.equal(missing.blocked, 'transport');
  assert.equal(missing.spendMicros, null);
  assert.equal(missing.missedActions, null);
  assert.doesNotMatch(JSON.stringify(missing), /private transport detail/);
  const unverified = await compare(plan, replay, () => ({ verified: true }));
  assert.equal(unverified.blocked, 'score');
  assert.equal(unverified.spendMicros, 18);
  assert.equal(unverified.successes, 0);
  const partial = await compare(plan, request => {
    if (request.adapter === 'pi') throw Error();
    return replay(request);
  }, score);
  assert.equal(partial.successes, 1);
  assert.equal(partial.spendMicros, null);
  assert.equal(partial.costPerVerifiedSuccessMicros, null);
  assert.equal(partial.rows[0].spendMicros, 18);
  const timed = await compare({ ...plan, caps: { ...plan.caps, wallMs: 20 } }, () => new Promise(() => {}), score);
  assert.equal(timed.blocked, 'deadline');
  assert.equal(timed.attempts, 1);
  assert.equal(timed.spendMicros, null);
});
