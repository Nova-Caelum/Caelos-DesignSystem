// The record of `ae lint-recipes`: one JSON line for each run, with counts and file names, never the text of a finding.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const FILES_SHOWN = 10;

// On the machine, not in the repository: there it would change in every pull request.
const recordFile = () => path.join(homedir(), '.caelos-local', 'recipe-lint', 'findings.jsonl');

// The only writer. `record` is the finished object: time, agent, session, commit, total, other, files.
export function writeRecord(record) {
  const file = recordFile();
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(record)}\n`);
}

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const count = (value) => Number.isInteger(value) && value >= 0;
const isRecord = (value) => object(value) && typeof value.time === 'string' && typeof value.agent === 'string'
  && count(value.total) && count(value.other) && object(value.files)
  && Object.values(value.files).every((found) => object(found) && count(found.format) && count(found.value));

function readRecords(text) {
  const lines = text.split('\n').filter(Boolean);
  const records = lines.flatMap((line) => {
    try {
      const value = JSON.parse(line);
      return isRecord(value) ? [value] : [];
    } catch {
      return [];
    }
  });
  return { records, skipped: lines.length - records.length };
}

export function report() {
  const file = recordFile();
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return `There is no findings record yet. ae lint-recipes writes it: ${file}`;
    throw error;
  }
  const { records, skipped } = readRecords(text);
  const worst = new Map();
  const agents = new Map();
  for (const { time, agent, total, other, files } of records) {
    for (const [name, { format, value }] of Object.entries(files)) {
      if (format + value > (worst.get(name)?.most ?? 0)) worst.set(name, { most: format + value, agent, time });
    }
    const sum = agents.get(agent) ?? { runs: 0, red: 0, findings: 0 };
    agents.set(agent, sum);
    sum.runs += 1;
    // The record has no field for a red run. A check that was red and said nothing is not counted here.
    if (total || other) sum.red += 1;
    sum.findings += total;
  }
  const cards = [...worst].sort(([, a], [, b]) => b.most - a.most);
  return [
    `${file}: ${records.length} runs. Lines that are not readable and were skipped: ${skipped}.`,
    `Card files with the most findings in one run (${Math.min(cards.length, FILES_SHOWN)} of ${cards.length}):`,
    ...cards.slice(0, FILES_SHOWN).map(([name, { most, agent, time }]) => `  ${name}: ${most} (${agent}, ${time})`),
    'Agents:',
    ...[...agents].sort(([, a], [, b]) => b.findings - a.findings)
      .map(([agent, { runs, red, findings }]) => `  ${agent}: ${runs} runs, ${red} red, ${findings} findings`),
  ].join('\n');
}
