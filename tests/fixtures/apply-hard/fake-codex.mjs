#!/usr/bin/env node

import { copyFileSync, existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.argv[2] === '--version') {
  process.stdout.write('apply-hard-fake-codex 1.0\n');
  process.exit(0);
}

const checkoutIndex = process.argv.indexOf('--cd');
const messageIndex = process.argv.indexOf('--output-last-message');
if (process.argv[2] !== 'exec' || checkoutIndex < 0 || messageIndex < 0) process.exit(64);

const prompt = process.argv.at(-1);
const inputLine = /^Read these inputs: (.+)\.$/mu.exec(prompt);
const outputLine = /^Write only these outputs in the checkout: (.+)\.$/mu.exec(prompt);
if (!inputLine || !outputLine) {
  process.stderr.write('missing declared input or output line\n');
  process.exit(65);
}

const fixtures = path.dirname(fileURLToPath(import.meta.url));
const checkout = process.argv[checkoutIndex + 1];
const outputs = outputLine[1].split(', ');
if (outputs.includes('integrate.json')) {
  for (const required of ['recipe-requirements.json', 'kind-matches.json', 'kind-decisions.json', 'template-land.json', 'dispositions.json']) {
    const input = inputLine[1].split(', ').find((candidate) => path.basename(candidate) === required);
    if (!input || !existsSync(input)) {
      process.stderr.write(`integrate input is missing ${required}\n`);
      process.exit(67);
    }
  }
}
if (outputs.includes('assemble.json') && !existsSync(path.join(checkout, 'generated', 'components', 'Button.tsx'))) {
  process.stderr.write('assemble checkout is missing generated/components/Button.tsx\n');
  process.exit(68);
}
for (const output of outputs) copyFileSync(path.join(fixtures, output), path.join(checkout, output));
writeFileSync(process.argv[messageIndex + 1], 'fixture outputs written\n');
process.stdout.write(`${JSON.stringify({ type: 'thread.started', thread_id: 'apply-hard-fixture' })}\n`);
process.stdout.write(`${JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } })}\n`);
