import assert from 'node:assert/strict';
import { test } from 'node:test';
import { turn } from '../../atelier-engine/adapters/guide-pydantic.mjs';

test('Pydantic AI restores the provider conversation and uses only the current grants', async () => {
  const instructions = 'Return one proposal. The controller owns execution.';
  const first = {
    history: [], instructions, limit: 128, tools: ['inspect', 'pause'],
    prompt: 'Desktop panel edge and grid have equal opacity. Which purpose applies?',
    reply: '{"op":"pause","reason":"Need the owner"}',
  };
  const held = await turn(first);
  assert.equal(held.requests, 1);
  assert.equal(held.text, first.reply);
  assert.deepEqual(held.input.tools.map(tool => tool.name), first.tools);
  const next = {
    ...first, tools: ['propose'], prompt: 'The edge belongs to the panel.',
    reply: '{"op":"propose","owner":"panel"}',
  };
  const resumed = await turn({ ...next, history: held.history });
  assert.equal(resumed.requests, 1);
  assert.equal(resumed.text, next.reply);
  assert.equal(resumed.input.instructions, instructions);
  assert.deepEqual(resumed.input.tools.map(tool => tool.name), next.tools);
  const checkTrace = ({ input }) => {
    assert.deepEqual(input.messages.map(message => message.parts[0].content),
      [first.prompt, first.reply, next.prompt]);
    assert.deepEqual(input.messages.slice(0, 2), held.history);
    assert.equal(input.messages[2].conversation_id, held.history[0].conversation_id);
  };
  checkTrace(resumed);
  assert.equal(resumed.history.length, 4);

  // An empty history can repeat the right answer from the script while losing the decision.
  const lost = await turn(next);
  assert.equal(lost.text, resumed.text);
  assert.throws(() => checkTrace(lost), assert.AssertionError);
  for (const history of [undefined, held.history.slice(0, 1), [...held.history, ...lost.history]]) {
    await assert.rejects(turn({ ...next, history }), /incomplete Pydantic history/);
  }
  await assert.rejects(turn({ ...next, reply: 'é', limit: 1 }), /byte limit/);
});
