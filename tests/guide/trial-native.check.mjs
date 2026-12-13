import { test } from 'node:test';
import { plan, hash, mocks } from './trial-fixture.mjs';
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
