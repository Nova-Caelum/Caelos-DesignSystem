import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const count = n => Number.isSafeInteger(n) && n >= 0;
const positive = n => count(n) && n > 0;
const fixture = s => typeof s === 'string' && /^fixture-[a-z0-9-]+$/.test(s);
const fields = (obj, names) => obj?.constructor === Object &&
  isDeepStrictEqual(Object.keys(obj).sort(), names.split(' ').sort());
const bill = (price, input, output) => price.inputMicros * input + price.outputMicros * output;

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function preflight(plan, injected) {
  const identifier = injected ? s => typeof s === 'string' && /^[a-z0-9][a-z0-9:._/-]*$/i.test(s) &&
    !/qwen_cloud/i.test(s) : fixture;
  function check(ok, reason) {
    if (!ok) throw Error('preflight: ' + reason);
  }
  check(fields(plan, 'version mode axis policy tools route billing fallbacks auxiliary cases arms caps checks') &&
    plan.version === 1 && (injected ? plan.mode === 'injected' && plan.billing === 'metered' :
      plan.mode === 'offline' && plan.billing === 'simulated') &&
    plan.fallbacks === false && plan.auxiliary === false, 'invalid mode or billing');
  const { route, tools, caps, arms, cases, checks, axis } = plan;
  check(identifier(route) && typeof plan.policy === 'string' && plan.policy.trim() && Array.isArray(tools) && tools.length &&
    new Set(tools).size === tools.length && tools.every(t => ['inspect', 'ask', 'propose', 'block'].includes(t)),
    'pin route, policy and scoped tools');
  check(fields(checks, 'scripts adapters data batch models adapterComparison') &&
    [checks.scripts, checks.adapters, checks.data, checks.batch].every(v => v === true) &&
    Array.isArray(checks.models) && typeof checks.adapterComparison === 'boolean', 'baseline and permission fixtures');
  check(fields(caps, 'attempts wallMs requests tools retries context tokens output spendMicros') &&
    Object.values(caps).every(count) && caps.output && caps.wallMs && caps.wallMs <= 2147483647 &&
    caps.requests === 1 && caps.retries === 0, 'single request caps');
  check(Array.isArray(arms) && arms.length === 2 && arms.every(a => fields(a, 'adapter model') &&
    ['pydantic', 'pi'].includes(a.adapter) && identifier(a.model)), 'two pinned arms');
  const [a, b] = arms;
  check(axis === 'adapter' ? a.adapter !== b.adapter && a.model === b.model :
    axis === 'model' && checks.adapterComparison === true && a.adapter === b.adapter && a.model !== b.model,
    'vary one factor, adapters first');
  check(Array.isArray(cases) && cases.length && cases.length * 2 <= caps.attempts &&
    cases.every(c => fields(c, 'id input inputTokens') && typeof c.id === 'string' && c.id.trim() &&
      typeof c.input === 'string' && c.input.trim() && positive(c.inputTokens) &&
      c.inputTokens + caps.output <= Math.min(caps.context, caps.tokens)) &&
    new Set(cases.map(c => c.id)).size === cases.length, 'cases, attempts and tokens');
  const prices = new Map();
  for (const rate of checks.models) {
    check(fields(rate, 'model route tools inputMicros outputMicros') && arms.some(a => a.model === rate.model) &&
      !prices.has(rate.model) && rate.route === route && isDeepStrictEqual(rate.tools, tools) &&
      positive(rate.inputMicros) && positive(rate.outputMicros), 'model, upstream, tools and rates');
    prices.set(rate.model, rate);
  }
  let reserve = 0;
  for (const { model } of arms) {
    check(prices.has(model), 'unverified model');
    for (const item of cases) reserve += bill(prices.get(model), item.inputTokens, caps.output);
  }
  check(reserve <= caps.spendMicros, 'batch spend');
  return prices;
}

const metrics = ['wrongOwners', 'missedActions', 'recoveries', 'humanDecisions'];
function summarize(rows) {
  const total = key => {
    const sum = rows.reduce((s, r) => s + (r[key] ?? NaN), 0);
    return count(sum) ? sum : null;
  };
  const successes = rows.filter(r => r.verified).length;
  const spendMicros = total('spendMicros');
  return { attempts: rows.length, successes, ...Object.fromEntries(metrics.map(k => [k, total(k)])),
    latencyMs: total('latencyMs'), spendMicros,
    costPerVerifiedSuccessMicros: successes && spendMicros !== null ? spendMicros / successes : null };
}

function validReceipt(r, request, price) {
  return r?.route === request.route && r.model === request.model && r.adapter === request.adapter &&
    r.requests === 1 && r.retries === 0 && r.auxiliary === 0 && r.fallbacks === 0 &&
    Array.isArray(r.tools) && r.tools.length <= request.caps.tools &&
    r.tools.every(name => request.tools.includes(name)) &&
    count(r.inputTokens) && r.inputTokens <= request.inputTokens &&
    count(r.outputTokens) && r.outputTokens <= request.caps.output &&
    r.spendMicros === bill(price, r.inputTokens, r.outputTokens) && ['ok', 'failed'].includes(r.status);
}

// A single fresh native request. Only the injected custodian can reserve and settle it.
async function nativeRequest(request, io, row, planDigest, price, signal, deadline) {
  const { adapter, model, route, policy, tools, caps, input, inputTokens } = request;
  const { turn } = adapter === 'pi' ? await import('../../atelier-engine/adapters/guide-pi.mjs') :
    await import('../../atelier-engine/adapters/guide-pydantic.mjs');
  const remaining = () => Math.ceil(deadline - performance.now());
  const check = (ok = true) => { if (!ok || signal.aborted || remaining() <= 0) throw Error(); };
  check();
  row.requestId = digest([planDigest, row.index, row.id]);
  row.spendMicros = 0;
  row.custody = 'unreserved';
  let receipt;
  deadline = Math.min(deadline, performance.now() + 30_000);
  const result = await turn({ history: [], instructions: policy, prompt: input, tools,
    inputLimit: 1024 * 1024, limit: 256 * 1024, timeout: remaining(),
    async respond(native) {
      check(row.custody === 'unreserved');
      const target = { adapter, model, route, requestId: row.requestId };
      const measured = await io.measure({ ...target, native: structuredClone(native) }, signal);
      check(positive(measured) && measured <= inputTokens);
      const reservation = { ...target, planDigest, nativeDigest: digest(native), inputTokens: measured,
        maxOutputTokens: caps.output, maxSpendMicros: bill(price, measured, caps.output) };
      row.nativeDigest = reservation.nativeDigest;
      row.reservationDigest = digest(reservation);
      row.custody = 'pending';
      const grant = await io.reserve({ ...reservation }, signal);
      check(fields(grant, 'status kind planDigest maxSpendMicros reservationDigest expiresAt') &&
        grant.status === 'reserved' && grant.kind === 'metered-batch' && grant.planDigest === planDigest &&
        grant.maxSpendMicros === reservation.maxSpendMicros && grant.reservationDigest === row.reservationDigest &&
        positive(grant.expiresAt) && grant.expiresAt >= Date.now() + remaining());
      row.custody = 'reserved';
      row.spendMicros = null;
      receipt = structuredClone(await io.transport({ ...target, native, reservationDigest: row.reservationDigest, inputTokens: measured,
        maxOutputTokens: caps.output, maxSpendMicros: reservation.maxSpendMicros,
        fallbacks: false, auxiliary: false }, signal));
      check(fields(receipt, 'requestId model route adapter requests retries auxiliary fallbacks tools inputTokens outputTokens spendMicros status text') &&
        receipt.requestId === row.requestId && validReceipt(receipt, request, price) &&
        receipt.inputTokens === measured && receipt.tools.length === 0 &&
        (receipt.status === 'failed' ? receipt.text === null :
          typeof receipt.text === 'string' && receipt.text.trim() && positive(receipt.outputTokens)));
      row.spendMicros = receipt.spendMicros;
      const { text, ...usage } = receipt;
      row.receiptDigest = digest(receipt);
      const settled = await io.settle({ ...usage, reservationDigest: row.reservationDigest,
        receiptDigest: row.receiptDigest }, signal);
      check(fields(settled, 'status receiptDigest reservationDigest') &&
        settled.status === 'settled' && settled.receiptDigest === row.receiptDigest &&
        settled.reservationDigest === row.reservationDigest);
      row.custody = 'settled';
      return text ?? 'failed';
    } });
  check(result.requests === 1 && row.custody === 'settled' &&
    digest(result.input) === row.nativeDigest && result.text === (receipt.text ?? 'failed'));
  return { ...receipt, result: result.text };
}

export function pinnedDigest(manifest) {
  preflight(manifest, true);
  return digest(manifest);
}

export function compare(manifest, replay, score) {
  return run(manifest, replay, score);
}

export async function comparePinned(manifest, io) {
  if (!['measure', 'reserve', 'transport', 'settle', 'score'].every(k => typeof io?.[k] === 'function'))
    throw Error('preflight: missing custody, transport or scorer');
  return run(manifest, null, io.score, io);
}

async function run(manifest, replay, score, io) {
  const plan = structuredClone(manifest);
  const prices = preflight(plan, Boolean(io));
  if ((!io && typeof replay !== 'function') || typeof score !== 'function') throw Error('preflight: callbacks');
  const planDigest = digest(plan);
  const { arms, cases, route, policy, tools, caps } = plan;
  const deadline = performance.now() + caps.wallMs;
  const rows = [];
  let blocked = null;
  pairs: for (const { id, input, inputTokens } of cases) {
    for (const [index, arm] of arms.entries()) {
      const started = performance.now();
      if (started >= deadline) { blocked = 'deadline'; break pairs; }
      const request = { ...arm, input, inputTokens, route, policy, tools, caps, fallbacks: false, auxiliary: false };
      const row = { index, id, verified: false, spendMicros: null };
      rows.push(row);
      const controller = new AbortController();
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(); }, Math.ceil(deadline - started));
      });
      let stage = 'transport';
      try {
        const dispatch = io ? nativeRequest(request, io, row, planDigest, prices.get(arm.model), controller.signal, deadline)
          : replay(structuredClone(request), controller.signal);
        const r = await Promise.race([dispatch, timeout]);
        row.latencyMs = Math.ceil(performance.now() - started);
        if (count(r?.spendMicros)) row.spendMicros = r.spendMicros;
        stage = 'receipt';
        if (!validReceipt(r, request, prices.get(arm.model)) || performance.now() >= deadline) throw Error();
        const { status, requests, retries, outputTokens } = r;
        Object.assign(row, { status, requests, retries, toolCalls: r.tools.length, inputTokens: r.inputTokens, outputTokens });
        stage = 'score';
        const verdict = await Promise.race([score(id, status === 'ok' ? r.result : null), timeout]);
        if (!fields(verdict, 'verified ' + metrics.join(' ')) || typeof verdict.verified !== 'boolean' ||
            !metrics.every(k => count(verdict[k])) || performance.now() >= deadline) throw Error();
        Object.assign(row, verdict, { verified: status === 'ok' && verdict.verified &&
          !verdict.wrongOwners && !verdict.missedActions });
      } catch {
        blocked = controller.signal.aborted || performance.now() >= deadline ? 'deadline' : stage;
        controller.abort();
        row.latencyMs ??= Math.ceil(performance.now() - started);
        row.blocked = blocked;
        break pairs;
      } finally { clearTimeout(timer); }
    }
  }
  return { mode: plan.mode, axis: plan.axis, route, planDigest, blocked, ...summarize(rows), rows,
    arms: arms.map((arm, i) => ({ ...arm, ...summarize(rows.filter(r => r.index === i)) })) };
}
