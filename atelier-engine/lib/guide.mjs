import { mkdirSync, readFileSync } from 'node:fs';
import { digest, initializeTarget, journal, reconcile } from './guide-store.mjs';

const instructions = 'Investigate one ownership question. Return one JSON proposal under the current grants. Never approve.';
const grants = {
  inspect: ['inspect', 'block'],
  review: ['ask', 'block'],
  answered: ['propose', 'block'],
};
const terminal = new Set(['cancelled', 'blocked', 'exhausted', 'complete']);
// Native telemetry changes between independent trials. Reserve a fixed ceiling per
// field without altering the native record replayed at the provider boundary.
const metadata = new Set(['timestamp', 'durationMs', 'request_timestamp', 'duration', 'run_id', 'conversation_id']);
const bytes = value => Buffer.byteLength(JSON.stringify(value, (key, data) =>
  metadata.has(key) ? ' '.repeat(Math.max(64, Buffer.byteLength(JSON.stringify(data) ?? ''))) : data));
const scriptDigest = path => digest(readFileSync(new URL(path, import.meta.url), 'utf8'));

export function runtime(adapter) {
  const files = adapter === 'pi'
    ? ['guide-pi.mjs', 'guide-runtime/pi-turn.mjs', 'guide-runtime/package-lock.json']
    : ['guide-pydantic.mjs', 'guide-runtime/pydantic_turn.py', 'guide-runtime/requirements.txt'];
  return digest([process.version, instructions, grants, scriptDigest('./guide.mjs'),
    scriptDigest('./guide-store.mjs'), ...files.map(name => scriptDigest('../adapters/' + name))]);
}

const nonblank = x => typeof x === 'string' && x.trim().length > 0;
const only = (o, keys) => o && typeof o === 'object' && !Array.isArray(o) &&
  Object.keys(o).every(key => keys.includes(key));

function allowed(job,phase) {
  if (job.scope && phase==='review') return [...grants.review,...job.scope.operations]
  return grants[phase] ?? []
}

function initialize(job) {
  const { run, revision, question, evidence, choices, caps, adapter = 'pydantic' } = job;
  if (![run, revision, question].every(nonblank) || !['pi', 'pydantic'].includes(adapter) ||
      !only(job, ['run', 'revision', 'question', 'evidence', 'choices', 'caps', 'adapter','scope']) ||
      !Array.isArray(choices) || choices.length < 2 || !choices.every(nonblank) || new Set(choices).size !== choices.length ||
      !Array.isArray(evidence) || !evidence.length || !evidence.every(nonblank)) throw Error('invalid job');
  const keys = ['requests', 'tools', 'retries', 'context', 'tokens', 'output', 'wallMs', 'cost'];
  if (!only(caps, keys) || !keys.every(k => Number.isSafeInteger(caps[k]) && caps[k] >= 0) ||
      !caps.output || caps.cost !== 0) throw Error('invalid scripted limits');
  return { seq: 0, run, adapter, identity: digest(job), runtime: runtime(adapter), started: Date.now(),
    phase: 'inspect', history: [], remaining: { ...caps }, events: [], grants: grants.inspect };
}

function status(state, restored) {
  const { run, seq, phase, remaining, events, receipt, reason, decision, grants } = state;
  return { run, seq, phase, restored, remaining: { ...remaining,
    wallMs: Math.max(0, state.started + remaining.wallMs - Date.now()) }, grants, receipt, reason, decision, events };
}

async function apply(state, job, raw, id, checks) {
  const { phase, remaining } = state;
  let proposal;
  try { proposal = JSON.parse(raw); } catch { /* malformed responses are rejected below */ }
  const { op, reason, owner, request } = proposal ?? {};
  const detail = job.scope && ['ask','propose'].includes(op)
  const {confidence,evidence,kind} = proposal ?? {}
  if (!only(proposal, ['op', 'request', 'reason', 'owner', ...(detail?['confidence','evidence','kind']:[])]) ||
      (detail && (evidence!==job.scope.evidence || !Number.isFinite(confidence) || confidence<0 || confidence>1 ||
        !['mapping','role','draft-delta','missing-capability'].includes(kind) ||
        (op==='propose' && kind!==state.decision.kind))) || !state.grants.includes(op) ||
      request !== id || !nonblank(reason) ||
      (['ask', 'propose'].includes(op) ? !job.choices.includes(owner) : owner !== undefined) ||
      (op === 'propose' && owner !== state.answer)) {
    state.events.push({ kind: 'rejected', request: id, response: digest(raw) });
    if (!remaining.retries || state.previousRejection === digest([op, reason, owner])) {
      state.phase = 'blocked';
      state.reason = 'unsupported or repeated rejected proposal';
    } else {
      remaining.retries--;
      state.previousRejection = digest([op, reason, owner]);
    }
    return;
  }
  state.events.push({ kind: op, request, reason, owner });
  state.previousRejection = null;
  if (checks && Object.hasOwn(checks,op)) {
    const timeout=Math.min(state.started+remaining.wallMs-Date.now(),15000)
    if (timeout<=0) {state.phase='exhausted';state.reason='wall time';return}
    let report
    try {report=await checks[op](timeout)}
    catch {report={status:'incomplete',gaps:['controller check unavailable']}}
    const fingerprint=digest([op,report])
    state.events.at(-1).result={...report,digest:fingerprint}
    if (state.results?.[op]?.digest===fingerprint) {
      state.phase='blocked'
      state.reason='no new evidence'
    }
    state.results={...state.results,[op]:state.events.at(-1).result}
  }
  if (op === 'block') { state.phase = 'blocked'; state.reason = reason; }
  if (phase === 'inspect' && op === 'inspect') state.phase = 'review';
  if (op === 'ask') {
    state.phase = 'waiting';
    state.decision = { id, question: job.question, alternatives: job.choices, recommendation: owner,
      evidence: job.evidence, reason, ...(detail && {confidence,kind,scope:job.scope,results:state.results}) };
  }
  if (op === 'propose') {
    const payload = { run: job.run, revision: job.revision, question: job.question, owner, reason,
      evidence: job.evidence, status: 'draft', ...(detail && {confidence,kind,scope:job.scope,
        alternatives:job.choices,results:state.results,decision:state.decision.id,events:digest(state.events)}) };
    state.intent = { id, digest: digest(payload), payload };
    state.phase = 'writing';
  }
}

// A single ae operation per call. The caller supplies a scripted provider reply, never a tool implementation.
// No remote inference, automatic approval or direct catalog writes are available on this transport.
export async function guide(folder, job, command, observe = () => {}, checks) {
  if (job.scope && (!checks || digest(Object.keys(checks))!==digest(job.scope.operations))) throw Error('missing scoped controller')
  const fresh = command.action === 'start';
  if (fresh) {
    const state = initialize(job);
    mkdirSync(folder, { mode: 0o700 });
    initializeTarget(folder, state.identity);
    const log = journal(folder, true);
    try {
      log.lock();
      log.save('start', state);
      return status(state, false);
    } finally { log.close(); }
  }
  let log;
  try {
    log = journal(folder, false);
    log.lock();
    const state = log.read();
    const { phase, adapter, remaining } = state;
    if (state.identity !== digest(job) || state.runtime !== runtime(adapter)) throw Error('job or runtime changed');
    if (command.action === 'status') return status(state, true);
    if (command.seq !== state.seq) throw Error('stale or replayed command');
    if (terminal.has(phase)) throw Error('conversation closed');
    const save = event => {
      state.grants = allowed(job,state.phase);
      log.save(event, state);
      return status(state, true);
    };
    const expired = () => Date.now() < state.started || Date.now() - state.started >= remaining.wallMs;
    const exhaust = reason => {
      state.phase = 'exhausted';
      state.reason = reason;
      return save('limit');
    };
    if (phase === 'requesting') throw Error('unsettled provider request');
    if (phase === 'writing') {
      if (command.action !== 'resume') throw Error('pending receipt');
      const effect = reconcile(folder, state.identity, state.intent, expired);
      if (!effect) return exhaust('wall time');
      state.receipt = effect.receipt;
      observe(effect.reused ? 'reuse' : 'effect', state.receipt);
      state.phase = 'complete';
      return save('receipt');
    }
    if (command.action === 'cancel') { state.phase = 'cancelled'; return save('cancel'); }
    if (expired()) return exhaust('wall time');
    if (phase === 'waiting') {
      if (command.action !== 'answer' || command.id !== state.decision.id ||
          !job.choices.includes(command.owner)) throw Error('expected scoped answer');
      state.answer = command.owner;
      state.events.push({ kind: 'answer', id: command.id, owner: command.owner });
      state.phase = 'answered';
      return save('answer');
    }
    if (command.action !== 'turn' || !grants[phase]) throw Error('expected turn');
    if (!remaining.requests || !remaining.tools) return exhaust('request or tool limit');
    const id = digest([state.identity, state.seq, phase]);
    const { wallMs: wallLimitMs, ...allowances } = remaining;
    const prompt = JSON.stringify({ run: job.run, revision: job.revision, request: id, checkpoint: state.seq, stage: phase,
      question: job.question, grants: state.grants, remaining: allowances, wallLimitMs,
      ...(job.scope && {scope:job.scope,results:state.results,proposalSchema:{
        kind:['mapping','role','draft-delta','missing-capability'],confidence:'0..1',evidence:job.scope.evidence,
        owner:'one alternative',reason:'required',request:id}, decisionKind:state.decision?.kind}),
      ...(phase !== 'inspect' && { evidence: job.evidence, choices: job.choices }),
      ...(state.answer && { answer: state.answer }), ...(state.previousRejection && { rejected: true }) });
    const reply = JSON.stringify({ request: id, ...command.reply });
    // Conservative byte ceilings for offline scripts. Never infer a live model's usage from this proxy.
    // Allow room for the pinned SDK envelope and tool schemas. Both transports also
    // verify the assembled native input against this allowance before replying.
    const envelope = job.scope ? 6144 : 2048;
    const inputLimit = Math.ceil(bytes([instructions, state.history, prompt, state.grants]) / 1024) * 1024 + envelope;
    const reserve = inputLimit + remaining.output;
    if (reserve > remaining.context || reserve > remaining.tokens || Buffer.byteLength(reply) > remaining.output)
      return exhaust('context, output or cumulative token limit');
    const { turn } = adapter === 'pi' ? await import('../adapters/guide-pi.mjs') : await import('../adapters/guide-pydantic.mjs');
    if (expired()) return exhaust('wall time');
    remaining.requests--;
    remaining.tools--;
    remaining.tokens -= reserve;
    state.pending = { id, phase, prompt, reserve };
    state.phase = 'requesting';
    save('reserve');
    // Another writer can observe this reservation, but cannot replay an uncertain request.
    log.lock();
    if (log.read().seq !== state.seq) throw Error('concurrent continuation');
    const result = await turn({ history: state.history, prompt, instructions, tools: allowed(job,phase),
      reply, inputLimit, limit: remaining.output, timeout: Math.max(1, state.started + remaining.wallMs - Date.now()) });
    observe('provider', result.input);
    if (result.requests !== 1 || !Array.isArray(result.history) || result.history.length <= state.history.length)
      throw Error('unsettled native history');
    state.history = result.history;
    delete state.pending;
    state.phase = phase;
    state.grants = allowed(job,phase);
    if (expired()) return exhaust('wall time');
    await apply(state, job, result.text, id,checks);
    if (expired() && state.phase!=='writing') return exhaust('wall time')
    return save('response');
  } catch (error) {
    return { phase: 'held', reason: error.message, restored: false };
  } finally { log?.close(); }
}
