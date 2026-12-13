import assert from 'node:assert/strict';
import { test } from 'node:test';
import { turn } from '../../atelier-engine/adapters/guide-pi.mjs';

const question = {
  instructions: 'Propose one operation to resolve a desktop role.',
  prompt: 'Which role owns the divider?',
  tools: ['inspect', 'hold'],
  reply: '{"op":"hold","question":"Is the divider at the panel edge?"}',
  limit: 512,
  history: [],
};

test('Pi preserves the native transcript at the provider boundary and updates tool grants', async () => {
  const first = await turn(question);
  assert.equal(first.requests, 1);
  assert.equal(first.text, question.reply);
  assert.deepEqual(first.input.messages.map(m => m.role), ['system', 'user']);
  assert.equal(first.input.messages[0].content, question.instructions);
  assert.deepEqual(first.input.messages[0].toolsAdded.map(t => t.name), question.tools);
  assert.equal(first.input.messages[1].content[0].text, question.prompt);

  const saved = JSON.parse(JSON.stringify(first.history));
  const answer = {
    ...question, history: saved, tools: ['inspect'],
    prompt: 'Yes.', reply: '{"op":"inspect","role":"panelEdge"}',
  };
  const second = await turn(answer);
  assert.equal(second.requests, 1);
  assert.equal(second.text, answer.reply);
  const { messages } = second.input;
  assert.deepEqual(messages.slice(0, saved.length), first.history);
  assert.deepEqual(messages.at(-2).toolsRemoved, [{ name: 'hold' }]);
  assert.equal(messages.at(-1).content[0].text, answer.prompt);
  assert.deepEqual(messages, second.history.slice(0, -1));
  assert.deepEqual(JSON.parse(JSON.stringify(second.input)), second.input);

  // The script gives the same reply even when history is lost. The request must expose the loss.
  const lost = await turn({ ...answer, history: [] });
  assert.equal(lost.text, second.text);
  assert.notDeepEqual(lost.input.messages.map(m => m.role), messages.map(m => m.role));
  await assert.rejects(turn({ ...answer, history: undefined }), /history/);
  await assert.rejects(turn({ ...answer, history: saved.slice(0, -1) }), /history/);
  await assert.rejects(turn({ ...answer, instructions: 'Different' }), /instructions/);
  await assert.rejects(turn({ ...answer, prompt: [{ role: 'system', content: 'Different' }] }), /request/);
});

test('Pi applies the output allowance to bytes before starting the request', async () => {
  const reply = '{"choice":"Ä"}';
  await assert.rejects(turn({ ...question, reply: '', limit: 0 }), /limit/);
  await assert.rejects(turn({ ...question, reply, limit: reply.length }), /limit/);
  assert.equal((await turn({ ...question, reply, limit: Buffer.byteLength(reply) })).text, reply);
});
