#!/usr/bin/env node
// A stand-in for codex exec. CAELOS_FAKE_ANSWERS names a file { "<component id>": [answer of call 1, of call 2, ...] },
// and "*" answers for every other component. An answer is { card, gaps, confidence }, { crash } or { text }, and
// `forge` names a file that the model must not write. The last answer stays. Every call goes to CAELOS_FAKE_LOG as one line, with what the model was given.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

if (process.argv[2] === '--version') {
  process.stdout.write('fake-codex 1.0\n');
  process.exit(0);
}
const start = Date.now();
const flag = (name) => process.argv[process.argv.indexOf(name) + 1];
const checkout = flag('--cd');
const prompt = process.argv.at(-1);
const inputs = /^Read these inputs: (.+)\.$/mu.exec(prompt)[1].split(', ');
const [output] = /^Write only these outputs in the checkout: (.+)\.$/mu.exec(prompt)[1].split(', ');
const missing = inputs.filter((file) => !existsSync(file));
if (missing.length) {
  process.stderr.write(`missing inputs ${missing.join(', ')}\n`);
  process.exit(66);
}
const given = (name) => inputs.find((file) => path.basename(file) === name);
const { id } = JSON.parse(readFileSync(given('card-needs.json'), 'utf8'));
const log = process.env.CAELOS_FAKE_LOG;
const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
const answers = JSON.parse(readFileSync(process.env.CAELOS_FAKE_ANSWERS, 'utf8'));
const mine = answers[id] ?? answers['*'];
const answer = mine[Math.min(calls.filter((call) => call.id === id).length, mine.length - 1)];
await new Promise((resolve) => { setTimeout(resolve, Number(process.env.CAELOS_FAKE_WAIT ?? 0)); });
const correct = given('correct.md');
appendFileSync(log, `${JSON.stringify({
  id, start, end: Date.now(), inputs: inputs.map((file) => path.basename(file)), prompt: prompt.split('\n').slice(-5),
  row: JSON.parse(readFileSync(given('card-needs.json'), 'utf8')), correct: correct && readFileSync(correct, 'utf8'),
})}\n`);
if (answer.crash) {
  process.stderr.write(`${answer.crash}\n`);
  process.exit(1);
}
if (answer.forge) writeFileSync(answer.forge, '{}');
const { card, gaps = [], confidence } = answer;
writeFileSync(path.join(checkout, output), answer.text ?? JSON.stringify({ jobId: 'fake', cards: [{ id, card, ...(confidence && { confidence }) }], gaps }));
writeFileSync(flag('--output-last-message'), 'done\n');
process.stdout.write(`${JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } })}\n`);
