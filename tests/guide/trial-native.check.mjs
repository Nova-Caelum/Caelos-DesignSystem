import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { comparePinned } from './trial-plan.mjs';
import assert from 'node:assert/strict';
import { turn as pi } from '../../atelier-engine/adapters/guide-pi.mjs';
import { turn as pydantic } from '../../atelier-engine/adapters/guide-pydantic.mjs';

for (const turn of [pi, pydantic]) {
  const adapter = turn === pi ? 'pi' : 'pydantic';
  test(adapter + ' permits exactly one bounded native callback instead of a script', async () => {
    const request = { history: [], instructions: 'Propose only', prompt: 'Which marker?',
      tools: ['inspect'], limit: 256, inputLimit: 2048, timeout: 30000 };
    const observed = [];
    const respond = async input => {
      observed.push(structuredClone(input));
      input.messages.length = 0;
      return '{"owner":"grid"}';
    };
    const first = await turn({ ...request, respond });
    assert.deepEqual(observed, [first.input]);
    assert.equal(first.requests, 1);
    assert.equal(first.text, '{"owner":"grid"}');
    assert.ok(first.history.length >= 2);
    await assert.rejects(turn({ ...request, reply: 'script', respond }));
    await assert.rejects(turn({ ...request, inputLimit: 1, respond }));
    assert.equal(observed.length, 1);
    await assert.rejects(turn({ ...request, limit: 1, respond }));
    assert.equal(observed.length, 2);
  });
}

const plan = {
  version: 1, mode: 'injected', axis: 'adapter', policy: 'Propose one owner.', tools: ['inspect'],
  route: 'fixture-upstream', billing: 'metered', fallbacks: false, auxiliary: false,
  cases: [{ id: '01', input: 'Which role owns the marker?', inputTokens: 512 }],
  arms: [{ adapter: 'pi', model: 'fixture-a' }, { adapter: 'pydantic', model: 'fixture-a' }],
  caps: { attempts: 2, wallMs: 30000, requests: 1, tools: 1, retries: 0,
    context: 640, tokens: 640, output: 128, spendMicros: 1536 },
  checks: { scripts: true, adapters: true, data: true, batch: true, adapterComparison: false,
    models: [{ model: 'fixture-a', route: 'fixture-upstream', tools: ['inspect'], inputMicros: 1, outputMicros: 2 }] },
};
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
function mocks() {
  const seen = new Set();
  return {
    measure: () => 200,
    reserve(reservation) {
      assert.equal(reservation.planDigest, hash(plan));
      if (seen.has(reservation.requestId)) return null;
      seen.add(reservation.requestId);
      return { status: 'reserved', kind: 'metered-batch', planDigest: hash(plan),
        maxSpendMicros: reservation.maxSpendMicros, reservationDigest: hash(reservation), expiresAt: Date.now() + 60000 };
    },
    transport({ requestId, native, adapter, model, route, maxOutputTokens, maxSpendMicros, fallbacks, auxiliary }) {
      assert.deepEqual([maxOutputTokens, maxSpendMicros, fallbacks, auxiliary], [128, 456, false, false]);
      const grants = adapter === 'pi' ? native.messages[0].toolsAdded : native.tools;
      assert.deepEqual(grants.map(t => t.name), ['inspect']);
      const prompt = adapter === 'pi' ? native.messages[1].content[0].text : native.messages[0].parts[0].content;
      assert.equal(prompt, plan.cases[0].input);
      return { requestId, adapter, model, route, requests: 1, retries: 0, fallbacks: 0, auxiliary: 0,
        inputTokens: 200, outputTokens: 8, spendMicros: 216, tools: [], status: 'ok', text: '{"owner":"grid"}' };
    },
    settle({ reservationDigest, receiptDigest }) { return { status: 'settled', reservationDigest, receiptDigest }; },
    score(id, text) {
      return { verified: id === '01' && text === '{"owner":"grid"}', wrongOwners: 0, missedActions: 0,
        recoveries: 0, humanDecisions: 0 };
    },
  };
}

test('one pinned request through each real adapter requires a new reservation and settled receipt', async () => {
  const io = mocks();
  const report = await comparePinned(plan, io);
  assert.equal(report.blocked, null);
  assert.equal(report.successes, 2);
  assert.equal(report.spendMicros, 432);
  assert.deepEqual(report.rows.map(r => r.custody), ['settled', 'settled']);
  assert.equal(new Set(report.rows.map(r => r.requestId)).size, 2);
  assert.doesNotMatch(JSON.stringify(report), /grid|Which role/);
  const replay = await comparePinned(plan, io);
  assert.equal(replay.blocked, 'transport');
  assert.equal(replay.spendMicros, 0);
});

test('custody, token and route faults fail closed before scoring or another attempt', async () => {
  await assert.rejects(comparePinned(plan, {}), /preflight/);
  for (const route of ['qwen_cloud', '*']) {
    await assert.rejects(comparePinned({ ...plan, route }, mocks()), /preflight/);
  }
  for (const [fault, value, expectedCalls] of [
    ['measure', 513, 0], ['reserve', null, 0], ['expiresAt', 1, 0], ['kind', 'subscription', 0],
    ['planDigest', 'stale', 0], ['reservationDigest', 'stale', 0], ['maxSpendMicros', 455, 0],
    ['route', 'other', 1], ['requestId', 'stale', 1], ['inputTokens', 199, 1], ['spendMicros', 455, 1],
    ['settle', null, 1],
  ]) {
    let calls = 0, scores = 0;
    const io = mocks();
    const { transport, reserve } = io;
    io.reserve = request => {
      const grant = reserve(request);
      if (fault in grant) grant[fault] = value;
      return grant;
    };
    io.transport = request => {
      calls++;
      const receipt = transport(request);
      if (fault in receipt) receipt[fault] = value;
      return receipt;
    };
    if (['reserve', 'measure', 'settle'].includes(fault)) io[fault] = () => value;
    io.score = () => scores++;
    const r = await comparePinned(plan, io);
    assert.equal(r.blocked, 'transport', fault);
    assert.equal(r.attempts, 1);
    assert.equal(calls, expectedCalls, fault);
    assert.equal(scores, 0);
    assert.equal(r.spendMicros, !calls ? 0 : fault === 'settle' ? 216 : null);
  }
});

test('a settled failure counts toward spend and never earns verification', async () => {
  const io = mocks();
  const { transport } = io;
  io.transport = request => ({ ...transport(request), status: 'failed', text: null });
  io.score = (id, text) => {
    assert.equal(text, null);
    return { verified: true, wrongOwners: 0, missedActions: 0, recoveries: 0, humanDecisions: 1 };
  };
  const report = await comparePinned(plan, io);
  assert.equal(report.blocked, null);
  assert.equal(report.successes, 0);
  assert.equal(report.spendMicros, 432);
  assert.equal(report.humanDecisions, 2);
  assert.equal(report.costPerVerifiedSuccessMicros, null);
});

test('late reservation cannot dispatch after the batch stops', async () => {
  const io = mocks();
  let release, calls = 0;
  const p = { ...plan, caps: { ...plan.caps, wallMs: 100 } };
  io.reserve = req => new Promise(resolve => {
    release = () => resolve({ status: 'reserved', kind: 'metered-batch', planDigest: hash(p),
      maxSpendMicros: req.maxSpendMicros, reservationDigest: hash(req), expiresAt: Date.now() + 60000 });
  });
  io.transport = () => calls++;
  const report = await comparePinned(p, io);
  assert.equal(report.blocked, 'deadline');
  assert.equal(report.rows[0].custody, 'pending');
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 0);
});
