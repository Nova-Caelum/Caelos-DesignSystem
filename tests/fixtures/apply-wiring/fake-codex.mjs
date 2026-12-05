#!/usr/bin/env node

import { copyFileSync, existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.argv[2] === '--version') {
  process.stdout.write('apply-wiring-fake-codex 1.0\n');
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
if (outputLine[1].split(', ').includes('integrate.json')) {
  const inputs = inputLine[1].split(', ');
  const requirements = inputs.find((input) => path.basename(input) === 'recipe-requirements.json');
  if (!requirements || !existsSync(requirements)) {
    process.stderr.write('integrate input is missing recipe-requirements.json\n');
    process.exit(67);
  }
  const kindMatches = inputs.find((input) => path.basename(input) === 'kind-matches.json');
  if (!kindMatches || !existsSync(kindMatches)) {
    process.stderr.write('integrate input is missing kind-matches.json\n');
    process.exit(68);
  }
  const kindDecisions = inputs.find((input) => path.basename(input) === 'kind-decisions.json');
  if (!kindDecisions || !existsSync(kindDecisions)) {
    process.stderr.write('integrate input is missing kind-decisions.json\n');
    process.exit(69);
  }
  const templateLand = inputs.find((input) => path.basename(input) === 'template-land.json');
  if (!templateLand || !existsSync(templateLand)) {
    process.stderr.write('integrate input is missing template-land.json\n');
    process.exit(70);
  }
  const dispositions = inputs.find((input) => path.basename(input) === 'dispositions.json');
  if (dispositions && !existsSync(dispositions)) {
    process.stderr.write('integrate input is missing dispositions.json\n');
    process.exit(71);
  }
}
if (outputLine[1].split(', ').includes('assemble.json')) {
  const expected = process.env.CAELOS_EXPECTED_GENERATED_COMPONENT;
  if (!expected || !existsSync(path.join(checkout, expected))) {
    process.stderr.write(`assemble checkout is missing generated component ${expected || '<unset>'}\n`);
    process.exit(66);
  }
}
for (const output of outputLine[1].split(', ')) {
  copyFileSync(path.join(fixtures, output), path.join(checkout, output));
}
writeFileSync(process.argv[messageIndex + 1], 'fixture outputs written\n');
process.stdout.write(`${JSON.stringify({ type: 'thread.started', thread_id: 'apply-wiring-fixture' })}\n`);
process.stdout.write(`${JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } })}\n`);
