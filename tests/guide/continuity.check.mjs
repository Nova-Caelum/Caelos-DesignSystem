import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { guide } from '../../atelier-engine/lib/guide.mjs';
import { digest } from '../../atelier-engine/lib/guide-store.mjs';

const caps = { requests: 4, tools: 4, retries: 1, context: 32768, tokens: 65536, output: 512, wallMs: 120000, cost: 0 };
const fixture = { run: 'public-edge', revision: 'desktop-v1', question: 'What owns the edge?',
  choices: ['panel', 'grid'], evidence: ['Same opacity. Purpose unknown.'], caps };
const start = { action: 'start' };
const status = { action: 'status' };
const resume = { action: 'resume' };
const turn = (op, reason, owner) => ({ action: 'turn', reply: { op, reason, owner } });
const before = [start, turn('shell', 'not permitted'), turn('inspect', 'read scoped evidence'),
  turn('ask', 'panel fits an edge, confirm purpose', 'panel')];
const after = [{ action: 'answer', owner: 'panel' }, turn('propose', 'confirmed panel purpose', 'panel')];
const root = resolve('node_modules/.cache/guide-evidence');
mkdirSync(root, { recursive: true });
const fresh = () => mkdtempSync(join(root, 'trial-'));
const rows = folder => readFileSync(join(folder, 'observations.jsonl'), 'utf8').trim().split('\n').map(row => JSON.parse(row));
function run(folder, job, actions, kill) {
  const result = spawnSync(process.execPath, ['tests/guide/trial.mjs'], {
    encoding: 'utf8', timeout: caps.wallMs, input: JSON.stringify({ folder, job, actions, kill }) });
  if (kill) {
    assert.equal(result.signal, 'SIGKILL', result.stderr || result.stdout);
    assert.equal(rows(folder).at(-1).type, kill);
    return;
  }
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function query(folder, name, sql, readonly = true) {
  const db = new DatabaseSync(join(folder, 'guide', name + '.sqlite'), { readOnly: readonly });
  try { return db.prepare(sql).all(); } finally { db.close(); }
}
const effects = folder => query(folder, 'draft', 'SELECT * FROM proposals');
const inputs = folder => rows(folder).filter(row => row.type === 'provider').map(row => row.data);
const metadata = new Set(['timestamp', 'durationMs', 'request_timestamp', 'duration', 'run_id', 'conversation_id']);
const normalized = data => JSON.parse(JSON.stringify(data, (k, v) => metadata.has(k) ? undefined : v));
const meter = ({ wallMs, ...usage }) => usage;

for (const adapter of ['pi', 'pydantic']) {
  test(adapter + ' resumes one decision after kill and reconciles the independent target after a second kill', () => {
    const job = { ...fixture, adapter };
    const uninterrupted = fresh();
    const restart = fresh();
    console.log({ adapter, uninterrupted, restart });
    const reference = run(uninterrupted, job, [...before, ...after, resume]);
    assert.equal(reference.phase, 'complete', reference.reason);
    run(restart, job, before, 'waiting');
    const waiting = rows(restart).at(-1).data;
    assert.equal(waiting.remaining.requests, 1);
    assert.equal(waiting.remaining.retries, 0);
    const restored = run(restart, job, [status]);
    assert.equal(restored.phase, 'waiting');
    assert.deepEqual(restored.decision, waiting.decision);
    assert.ok(restored.remaining.wallMs <= waiting.remaining.wallMs);
    assert.deepEqual(meter(restored.remaining), meter(waiting.remaining));
    assert.equal(run(restart, job, [status, { action: 'answer', id: 'wrong', owner: 'panel' }]).phase, 'held');
    assert.equal(run(restart, { ...job, revision: 'changed' }, [status]).phase, 'held');
    assert.equal(run(restart, { ...job, adapter: adapter === 'pi' ? 'pydantic' : 'pi' }, [status]).phase, 'held');
    assert.equal(inputs(restart).length, 3);
    run(restart, job, [status, ...after, resume], 'effect');
    assert.equal(effects(restart).length, 1);
    const writing = run(restart, job, [status]);
    assert.equal(writing.phase, 'writing');
    assert.equal(writing.receipt, undefined);
    query(restart, 'draft', "CREATE TRIGGER no_replay BEFORE INSERT ON proposals BEGIN SELECT RAISE(ABORT,'duplicate attempt'); END", false);
    const result = run(restart, job, [status, resume]);
    assert.equal(result.phase, 'complete', result.reason);
    assert.deepEqual(result.receipt, reference.receipt);
    assert.deepEqual(result.events.map(e => e.kind), ['rejected', 'inspect', 'ask', 'answer', 'propose']);
    assert.deepEqual(result.events, reference.events);
    assert.equal(result.remaining.requests, 0);
    assert.deepEqual(meter(result.remaining), meter(reference.remaining));
    assert.deepEqual(effects(restart), effects(uninterrupted));
    assert.equal(JSON.parse(effects(restart)[0].body).owner, 'panel');
    assert.equal(run(restart, job, [status, resume]).phase, 'held');
    assert.equal(inputs(restart).length, 4);
    assert.deepEqual(rows(restart).filter(r => ['effect', 'reuse'].includes(r.type)).map(r => r.type), ['effect', 'reuse']);
    assert.deepEqual(normalized(inputs(restart)), normalized(inputs(uninterrupted)));
    const snapshots = query(restart, 'guide', "SELECT body FROM checkpoints WHERE event='response'").map(row => JSON.parse(row.body));
    const reservations = query(restart, 'guide', "SELECT body FROM checkpoints WHERE event='reserve' ORDER BY seq");
    for (const [index, row] of reservations.entries()) {
      const { pending } = JSON.parse(row.body);
      assert.ok(Buffer.byteLength(JSON.stringify(inputs(restart)[index])) + caps.output <= pending.reserve);
    }
    for (const [i, state] of snapshots.slice(0, -1).entries()) {
      assert.deepEqual(inputs(restart)[i + 1].messages.slice(0, state.history.length), state.history);
    }
    assert.notDeepEqual(normalized(inputs(restart).slice(1)), normalized(inputs(uninterrupted)));
    console.log({ provider: digest(normalized(inputs(restart))), effects: digest(effects(restart)), remaining: result.remaining });
  });
}

test('a bare prompt fitting the budget cannot crowd out SDK tool declarations', () => {
  for (const adapter of ['pi', 'pydantic']) {
    const folder = fresh();
    const job = { ...fixture, adapter, question: 'x'.repeat(528), caps: { ...caps, context: 1536, tokens: 1536 } };
    const state = run(folder, job, [start, turn('inspect', 'y'.repeat(400))]);
    assert.equal(state.phase, 'exhausted');
    assert.equal(inputs(folder).length, 0);
    assert.equal(state.remaining.requests, caps.requests);
  }
});

test('unreceipted provider request, conflict and damage all hold outstanding work', () => {
  const job = { ...fixture, adapter: 'pi' };
  const unknown = fresh();
  run(unknown, job, before, 'provider');
  assert.match(run(unknown, job, [status, before[1]]).reason, /unsettled/);
  assert.equal(inputs(unknown).length, 1);
  query(unknown, 'guide', "DELETE FROM checkpoints WHERE event='reserve'", false);
  assert.match(run(unknown, job, [status]).reason, /missing checkpoint/);
  const conflict = fresh();
  run(conflict, job, [...before, ...after, resume], 'effect');
  query(conflict, 'draft', "UPDATE proposals SET body='wrong'", false);
  assert.match(run(conflict, job, [status, resume]).reason, /conflict/);
  assert.equal(effects(conflict)[0].body, 'wrong');
  query(conflict, 'guide', "UPDATE checkpoints SET hash='wrong'", false);
  assert.match(run(conflict, job, [status]).reason, /checkpoint/);
  assert.match(run(fresh(), job, [status]).reason, /missing/);
});

test('expired intent cannot create a new effect, but a committed one remains recoverable', async t => {
  const job = { ...fixture, adapter: 'pi' };
  const pending = fresh(), committed = fresh();
  const intent = run(pending, job, [...before, ...after]);
  assert.equal(intent.phase, 'writing');
  run(committed, job, [...before, ...after, resume], 'effect');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + caps.wallMs + 1 });
  const finish = folder => guide(join(folder, 'guide'), job, { ...resume, seq: intent.seq });
  assert.equal((await finish(pending)).phase, 'exhausted');
  assert.equal(effects(pending).length, 0);
  assert.equal((await finish(committed)).phase, 'complete');
  assert.equal(effects(committed).length, 1);
});

test('stale writers and repeated unsupported requests cannot spend beyond their grant', async () => {
  const job = { ...fixture, adapter: 'pi', caps: { ...caps, retries: 3 } };
  const folder = join(fresh(), 'guide');
  const { seq } = await guide(folder, job, start);
  let calls = 0;
  const request = n => guide(folder, job, { ...before[1], seq: n }, type => { if (type === 'provider') calls++; });
  const outcomes = await Promise.all([request(seq), request(seq)]);
  assert.equal(calls, 1);
  assert.equal(outcomes.filter(o => o.phase === 'held').length, 1);
  const current = outcomes.find(o => o.phase === 'inspect');
  const repeated = await request(current.seq);
  assert.equal(repeated.phase, 'blocked');
  assert.equal(calls, 2);
  assert.equal(repeated.remaining.retries, 2);
  assert.match((await guide(folder, { ...job, run: 'other' }, status)).reason, /changed/);
});

test('ae CLI and controller stop before crossing a limit, replaying a decision or continuing a cancellation', async () => {
  for (const cap of ['tools', 'requests', 'tokens', 'context', 'wallMs', 'output']) {
    const job = { ...fixture, caps: { ...caps, [cap]: cap === 'output' ? 1 : 0 } };
    const folder = fresh();
    const cli = command => spawnSync(process.execPath, ['atelier-engine/cli.mjs', 'guide', '--job', folder],
      { encoding: 'utf8', input: JSON.stringify({ job, command }) });
    const initial = cli(start);
    assert.equal(initial.status, 0, initial.stderr);
    const end = cli({ ...before[1], seq: JSON.parse(initial.stdout).seq });
    assert.equal(end.status, 1);
    assert.equal(JSON.parse(end.stdout).phase, 'exhausted');
    assert.equal(effects(folder).length, 0);
  }
  const folder = join(fresh(), 'guide');
  const initial = await guide(folder, fixture, start);
  const cancelled = await guide(folder, fixture, { action: 'cancel', seq: initial.seq });
  assert.equal(cancelled.phase, 'cancelled');
  assert.match((await guide(folder, fixture, { action: 'cancel', seq: initial.seq })).reason, /replayed/);
  assert.match((await guide(folder, fixture, { ...before[1], seq: cancelled.seq })).reason, /closed/);
});
