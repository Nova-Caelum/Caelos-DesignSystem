#!/usr/bin/env node

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

if (process.argv[2] === '--version') {
  process.stdout.write('engine-try-fake-codex 1.0\n');
  process.exit(0);
}

const checkoutIndex = process.argv.indexOf('--cd');
const messageIndex = process.argv.indexOf('--output-last-message');
if (process.argv[2] !== 'exec' || checkoutIndex < 0 || messageIndex < 0) process.exit(64);

const prompt = process.argv.at(-1);
const inputLine = /^Read these inputs: (.+)\.$/mu.exec(prompt);
const outputLine = /^Write only these outputs in the checkout: (.+)\.$/mu.exec(prompt);
if (!inputLine || !outputLine) process.exit(65);

const inputs = inputLine[1].split(', ');
const outputs = outputLine[1].split(', ');
const checkout = process.argv[checkoutIndex + 1];
const step = path.basename(outputs[0], '.json');
if (process.env.CAELOS_FAKE_FAIL_STEP === step) {
  process.stderr.write(`intentional ${step} failure\n`);
  process.exit(70);
}

// Craft writes observedAs only for an element that behaviours.json names (craft.instructions.md).
const behavioursFile = inputs.find((input) => path.basename(input) === 'behaviours.json');
const runInBehaviours = Boolean(behavioursFile && existsSync(behavioursFile)
  && /"role":\s*"button",\s*"name":\s*"Run"/u.test(readFileSync(behavioursFile, 'utf8')));

const values = {
  'wireframe.json': {
    container: 'plain',
    arrangement: [{ region: 'main', needs: ['primary-action'] }],
    needs: [process.env.CAELOS_FAKE_PAUSE ? {
      id: 'primary-action',
      what: 'A switch that runs the primary action',
      purpose: 'Run the primary action',
      role: 'switch',
      states: ['focus-visible'],
      parts: [],
      triggers: ['run-primary-action'],
    } : {
      id: 'primary-action',
      what: 'A control that runs the primary action',
      purpose: 'Run the primary action',
      role: 'button',
      states: ['active'],
      parts: [],
      triggers: ['run-primary-action'],
      ...(runInBehaviours ? { observedAs: { role: 'button', name: 'Run' } } : {}),
    }],
  },
  'match.json': {
    matches: [{
      need: 'primary-action',
      match: process.env.CAELOS_FAKE_PAUSE ? 'none, new kind' : 'controls.shared.button',
      ...(process.env.CAELOS_FAKE_PAUSE ? { kind: 'switch' } : {}),
    }],
  },
};

if (outputs.includes('assemble.json')) {
  const behavioursFile = inputs.find((input) => path.basename(input) === 'behaviours.json');
  const behaviours = JSON.parse(readFileSync(behavioursFile, 'utf8'));
  const verified = behaviours.lines.length > 0;
  // The page takes the Button of the design system where this platform has one, and else keeps its own markup.
  const generatedFile = inputs.find((input) => path.basename(input) === 'generated-components.json');
  const { platform, needComponents } = JSON.parse(readFileSync(generatedFile, 'utf8'));
  const { component } = needComponents.find(({ need }) => need === 'primary-action');
  const press = verified ? ' onClick={handlePrimaryAction}' : '';
  const lines = [
    ...(process.env.CAELOS_FAKE_ASSEMBLE_MARKER ? [`// ${process.env.CAELOS_FAKE_ASSEMBLE_MARKER}`] : []),
    ...(component ? [`import { ${component} } from 'caelos-design-system-catalog/components/${platform}';`, ''] : []),
    'export default function Page() {',
    ...(verified ? ['  function handlePrimaryAction() {}'] : []),
    `  return ${component ? `<${component} label="Run"${press} />` : `<button${press}>Run</button>`};`,
    '}',
    '',
  ];
  values['assemble.json'] = {
    path: 'app/engine-try/page.tsx',
    source: lines.join('\n'),
    importedEntries: component ? ['controls.shared.button'] : [],
    slotStylesheets: [],
    handlers: verified ? ['handlePrimaryAction'] : [],
    keptMarkup: component ? [] : [{ need: 'primary-action', reason: `${platform} has no component for it yet.` }],
  };
}

for (const output of outputs) {
  if (!Object.hasOwn(values, output)) process.exit(66);
  writeFileSync(path.join(checkout, output), `${JSON.stringify(values[output], null, 2)}\n`);
}
if (!existsSync(process.argv[messageIndex + 1])) {
  writeFileSync(process.argv[messageIndex + 1], 'fixture outputs written\n');
}
process.stdout.write(`${JSON.stringify({ type: 'thread.started', thread_id: 'engine-try-fixture' })}\n`);
process.stdout.write(`${JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } })}\n`);
