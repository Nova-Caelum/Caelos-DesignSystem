import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export const plan = {
  version: 1, mode: 'injected', axis: 'adapter', policy: 'Propose one owner.', tools: ['inspect'],
  route: 'fixture-upstream', billing: 'metered', fallbacks: false, auxiliary: false,
  cases: [{ id: '01', input: 'Which role owns the marker?', inputTokens: 512 }],
  arms: [{ adapter: 'pi', model: 'fixture-a' }, { adapter: 'pydantic', model: 'fixture-a' }],
  caps: { attempts: 2, wallMs: 30000, requests: 1, tools: 1, retries: 0,
    context: 640, tokens: 640, output: 128, spendMicros: 1536 },
  checks: { scripts: true, adapters: true, data: true, batch: true, adapterComparison: false,
    models: [{ model: 'fixture-a', route: 'fixture-upstream', tools: ['inspect'], inputMicros: 1, outputMicros: 2 }] },
};
export const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
export function mocks() {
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
