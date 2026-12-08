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
  'template-drafts.json': { drafts: [] },
};

if (outputs.includes('integrate.json')) {
  const kindMatchesFile = inputs.find((input) => path.basename(input) === 'kind-matches.json');
  if (!kindMatchesFile || !existsSync(kindMatchesFile)) {
    process.stderr.write('integrate input is missing kind-matches.json\n');
    process.exit(67);
  }
  const kindDecisionsFile = inputs.find((input) => path.basename(input) === 'kind-decisions.json');
  if (!kindDecisionsFile || !existsSync(kindDecisionsFile)) {
    process.stderr.write('integrate input is missing kind-decisions.json\n');
    process.exit(68);
  }
  const templateLandFile = inputs.find((input) => path.basename(input) === 'template-land.json');
  if (!templateLandFile || !existsSync(templateLandFile)) {
    process.stderr.write('integrate input is missing template-land.json\n');
    process.exit(69);
  }
  const jobFile = inputs.find((input) => path.basename(input) === 'job.json');
  const job = JSON.parse(readFileSync(jobFile, 'utf8'));
  if (job.chain === 'apply-try' && !inputs.some((input) => path.basename(input) === 'dispositions.json')) {
    process.stderr.write('integrate input is missing dispositions.json\n');
    process.exit(71);
  }
  values['integrate.json'] = {
    jobId: job.id,
    drafts: [{
      need: 'primary-action',
      entry: 'controls.shared.button',
      tier: 2,
      case: 'complete-existing',
      recipe: {
        lifecycle: 'draft',
        draftedBy: job.id,
        kind: 'button',
        gapFill: 'reference',
        layerOrder: ['fixture-root'],
      },
    }],
    gaps: [],
  };
}

if (outputs.includes('assemble.json')) {
  const behavioursFile = inputs.find((input) => path.basename(input) === 'behaviours.json');
  const behaviours = JSON.parse(readFileSync(behavioursFile, 'utf8'));
  const verified = behaviours.lines.length > 0;
  values['assemble.json'] = {
    path: 'app/engine-try/page.tsx',
    source: `${process.env.CAELOS_FAKE_ASSEMBLE_MARKER ? `// ${process.env.CAELOS_FAKE_ASSEMBLE_MARKER}\n` : ''}${verified
      ? "import { Button } from 'caelos-design-system-catalog/components';\n\nexport default function Page() {\n  function handlePrimaryAction() {}\n  return <Button onClick={handlePrimaryAction}>Run</Button>;\n}\n"
      : "import { Button } from 'caelos-design-system-catalog/components';\n\nexport default function Page() {\n  return <Button>Run</Button>;\n}\n"}`,
    importedEntries: ['controls.shared.button'],
    slotStylesheets: [],
    handlers: verified ? ['handlePrimaryAction'] : [],
    keptMarkup: [],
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
