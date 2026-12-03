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

const switchTemplate = `export const requiredFields = ["kind","layerOrder"];
export const contract = {
  role: 'switch',
  roleAt: 'root',
  layers: 'record',
  states: ['focus-visible'],
  parts: [],
  innerRoles: [],
  contentSlot: false,
};

export function validate() {
  return null;
}

export function render({ className, name }) {
  return {
    tsx: \`export function Switch() { return <button type="button" role="switch" aria-checked="false" className="\${className}" data-entry="\${name}" />; }\`,
    css: \`.\${className}:focus-visible { outline: none; color: var(--fixture-color); }\`,
  };
}
`;

if (output === 'wireframe.json') {
  writeJson(output, {
    container: 'plain',
    arrangement: [{ region: 'main', needs: ['switch-control'] }],
    needs: [{
      id: 'switch-control', what: 'A switch control', purpose: 'Toggle the setting', role: 'switch',
      states: ['focus-visible'], parts: [], observedAs: { role: 'switch', name: 'Enable' }, triggers: ['toggle-setting'],
    }],
  });
} else if (output === 'match.json') {
  writeJson(output, { matches: [{ need: 'switch-control', match: 'none, new kind', kind: 'switch' }] });
} else if (output === 'template-drafts.json') {
  const decision = readJson('kind-decisions.json').needs[0].decision;
  writeJson(output, {
    drafts: decision === 'new switch' ? [{
      kind: 'switch', action: 'new', file: 'templates/switch.mjs', source: switchTemplate,
      sample: { kind: 'switch', layerOrder: ['control'] },
    }] : [],
  });
} else if (output === 'integrate.json') {
  if (!input('template-land.json') || !existsSync(input('template-land.json'))) process.exit(67);
  const job = readJson('job.json');
  const landed = readJson('template-land.json').landed.some(({ kind }) => kind === 'switch');
  writeJson(output, landed ? {
    jobId: job.id,
    drafts: [{
      need: 'switch-control', entry: 'controls.shared.switch', tier: 2, case: 'complete-existing',
      recipe: { lifecycle: 'draft', draftedBy: job.id, kind: 'switch', gapFill: 'reference', layerOrder: ['control'] },
    }],
    gaps: [],
  } : {
    jobId: job.id,
    drafts: [],
    gaps: [{
      need: 'switch-control', entry: 'controls.shared.switch', gapFill: 'placeholder', flagged: true,
      detail: 'The switch kind was deferred', neededKind: 'switch',
    }],
  });
} else if (output === 'assemble.json') {
  const generated = existsSync(path.join(checkout, 'generated/components/Switch.tsx'));
  writeJson(output, generated ? {
    path: 'app/new-kind/page.tsx',
    source: "import { Switch } from 'caelos-design-system-catalog/components';\n\nexport default function Page() {\n  function handleToggle() {}\n  return <div onClick={handleToggle} role=\"switch\" aria-label=\"Enable\"><Switch /></div>;\n}\n",
    importedEntries: ['controls.shared.switch'],
    slotStylesheets: [],
    handlers: ['handleToggle'],
    keptMarkup: [],
  } : {
    path: 'app/new-kind/page.tsx',
    source: "import { Button } from 'caelos-design-system-catalog/components';\n\nexport default function Page() {\n  function handleToggle() {}\n  return <div><Button>Deferred</Button><div onClick={handleToggle} role=\"switch\" aria-label=\"Enable\" /></div>;\n}\n",
    importedEntries: ['controls.shared.button'],
    slotStylesheets: [],
    handlers: ['handleToggle'],
    keptMarkup: [{ need: 'switch-control', reason: 'No catalog component was generated for the deferred switch.' }],
  });
} else {
  process.stderr.write(`unexpected output ${output}\n`);
  process.exit(65);
}

writeFileSync(process.argv[messageIndex + 1], 'fixture outputs written\n');
process.stdout.write(`${JSON.stringify({ type: 'thread.started', thread_id: 'new-kind-wiring-fixture' })}\n`);
process.stdout.write(`${JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } })}\n`);
