#!/usr/bin/env node

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

if (process.argv[2] === '--version') {
  process.stdout.write('new-kind-wiring-fake-codex 1.0\n');
  process.exit(0);
}

const checkoutIndex = process.argv.indexOf('--cd');
const messageIndex = process.argv.indexOf('--output-last-message');
const prompt = process.argv.at(-1);
const inputLine = /^Read these inputs: (.+)\.$/mu.exec(prompt);
const outputLine = /^Write only these outputs in the checkout: (.+)\.$/mu.exec(prompt);
if (process.argv[2] !== 'exec' || checkoutIndex < 0 || messageIndex < 0 || !inputLine || !outputLine) process.exit(64);

const checkout = process.argv[checkoutIndex + 1];
const inputs = inputLine[1].split(', ');
const output = outputLine[1].split(', ')[0];
const input = (name) => inputs.find((file) => path.basename(file) === name);
const readJson = (name) => JSON.parse(readFileSync(input(name), 'utf8'));
const writeJson = (name, value) => writeFileSync(path.join(checkout, name), `${JSON.stringify(value, null, 2)}\n`);

if (output === 'wireframe.json') {
  writeJson(output, {
    container: 'plain',
    arrangement: [{ region: 'main', needs: ['saved-notice', 'save-action'] }],
    needs: [{
      id: 'saved-notice', what: 'One line that says that the note is saved', purpose: 'Say that the note is saved', role: 'status',
      states: [], parts: [], observedAs: { role: 'status', name: 'Saved' }, triggers: ['save-note'],
    }, {
      id: 'save-action', what: 'A control that saves the note', purpose: 'Save the note', role: 'button',
      states: ['active'], parts: [], observedAs: { role: 'button', name: 'Save' }, triggers: ['save-note'],
    }],
  });
} else if (output === 'match.json') {
  writeJson(output, { matches: [
    { need: 'saved-notice', match: 'none, new kind', kind: 'notice-line' },
    { need: 'save-action', match: 'controls.shared.button' },
  ] });
} else if (output === 'integrate.json') {
  const { id } = readJson('card-needs.json');
  writeJson(output, {
    jobId: 'the-model-does-not-know',
    cards: [{
      id, card: process.env.CAELOS_FAKE_CARD,
      confidence: { score: 9, reason: 'Every value has a catalog value.', unsure: [] },
    }],
    gaps: [],
  });
} else if (output === 'assemble.json') {
  // The page uses what generated-components.json says that this platform has.
  const { platform, needComponents } = readJson('generated-components.json');
  const { component } = needComponents.find(({ need }) => need === 'saved-notice');
  const names = ['Button', ...(component ? [component] : [])];
  if (names.some((name) => !existsSync(path.join(checkout, `generated/components/${platform}/${name}.tsx`)))) process.exit(68);
  writeJson(output, {
    path: 'app/new-kind/page.tsx',
    source: `import { ${names.join(', ')} } from 'caelos-design-system-catalog/components/${platform}';\n\nexport default function Page() {\n  function handleSave() {}\n  return <main>${component
      ? `<${component} title="Saved" />` : '<p role="status" aria-label="Saved">Saved</p>'}<Button label="Save" onClick={handleSave} /></main>;\n}\n`,
    importedEntries: ['controls.shared.button', ...(component ? ['patterns.shared.notice-line'] : [])],
    slotStylesheets: [],
    handlers: ['handleSave'],
    keptMarkup: component ? [] : [{ need: 'saved-notice', reason: 'There is no component for this line yet.' }],
  });
} else {
  process.stderr.write(`unexpected output ${output}\n`);
  process.exit(65);
}

writeFileSync(process.argv[messageIndex + 1], 'fixture outputs written\n');
process.stdout.write(`${JSON.stringify({ type: 'thread.started', thread_id: 'new-kind-wiring-fixture' })}\n`);
process.stdout.write(`${JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } })}\n`);
