// Integrate: a recipe card for each component on the screen that has none.
//   node integrate.mjs integrate --job <folder> --model <id>   one model call for each row, at most four at the same time
//   node integrate.mjs integrate --job <folder>                 no source screen, so no call: each row is a gap
//   node integrate.mjs row --job <folder> --model <id> --id <component>   the calls for one row
// What each call gave stays in the job, in integrate/<component>/, so a run that goes on makes only the calls that are
// missing. The run stops for a person at a low confidence when the card could land, and integrate.json is written when
// every answer is there.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runCodexStep } from '../adapters/codex.mjs';
import { knownComponents } from '../lib/card-needs.mjs';
import { readChainSnapshot, repositoryRoot } from '../lib/chain.mjs';
import { assertNoUnexpectedJobFiles, snapshotFileList } from '../lib/clean-run.mjs';
import {
  LOW_CONFIDENCE, answerTo, askPerson, inWords, isLow, keptAnswers, readJson, runAskingStep,
} from '../lib/confirm.mjs';
import { checkDrafts, openBrowser, printLine } from '../lib/draft-check.mjs';
import { readEvents } from '../lib/events.mjs';

const AT_ONCE = 4;
const REDO = 'redo:';
const FOLDER = 'integrate';

const script = realpathSync(fileURLToPath(import.meta.url));
const checkScript = path.join(repositoryRoot, 'atelier-engine/lib/draft-check.mjs');
const hash = (parts) => createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 16);
const rowFolder = (jobFolder, { id }) => path.join(jobFolder, FOLDER, id);

const decisions = (jobFolder) => readJson(path.join(jobFolder, 'card-decisions.json'));
const drafted = (jobFolder) => decisions(jobFolder).rows.filter(({ status }) => status === 'no-card');

// What an answer is an answer to. It changes with the row, with what the screen says of it, and with a rewind to Integrate.
function requestOf(jobFolder, row) {
  const text = (name) => (existsSync(path.join(jobFolder, name)) ? readFileSync(path.join(jobFolder, name), 'utf8') : '');
  const { needs } = readJson(path.join(jobFolder, 'wireframe.json'));
  const rewinds = readEvents(jobFolder).filter(({ kind, step }) => kind === 'run.rewind' && step === 'integrate').length;
  return hash([
    JSON.stringify(row), JSON.stringify(needs.filter(({ id }) => row.needs.includes(id))), text('source-screen'), text('behaviours.json'), String(rewinds),
  ]);
}
function recordOf(jobFolder, row) {
  const file = path.join(rowFolder(jobFolder, row), 'row.json');
  const record = existsSync(file) ? readJson(file) : undefined;
  return record?.request === requestOf(jobFolder, row) ? record : undefined;
}
function writeRecord(jobFolder, row, record) {
  const folder = rowFolder(jobFolder, row);
  mkdirSync(folder, { recursive: true });
  if (record.card) writeFileSync(path.join(folder, 'card.yaml'), record.card);
  const file = path.join(folder, 'row.json');
  writeFileSync(`${file}.tmp`, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

const low = ({ card, confidence }) => card !== null && isLow(confidence);

function questionFor(jobFolder, row, { card, confidence, redone }) {
  const unsure = [confidence?.unsure ?? []].flat();
  const { score, reason } = inWords(confidence);
  return {
    // The answer is about this card, after these changes. A new card is a new question.
    keys: [JSON.stringify(['confidence', row.id, hash([card, ...redone])])],
    text: [
      `${row.id}: ${score}`,
      reason,
      `Not sure of: ${unsure.length ? unsure.join('; ') : 'it names no line'}`,
      `The card: ${path.join(rowFolder(jobFolder, row), 'card.yaml')}`,
    ],
    choices: `land | draft, it stays in drafts/ | ${REDO}<what to change>`,
    check: (answer) => (answer === 'land' || answer === 'draft' || (answer.startsWith(REDO) && answer.slice(REDO.length).trim())
      ? undefined : 'it is none of the three answers'),
    shared: (answer) => !answer.startsWith(REDO),
  };
}
// A card that waits is no question, because no answer could land it.
export function questions(jobFolder) {
  return drafted(jobFolder).flatMap((row) => {
    const record = recordOf(jobFolder, row);
    return record && low(record) && !record.waits ? [questionFor(jobFolder, row, record)] : [];
  });
}
// The answer of a person about this card, or undefined. It stays with the card, also while the card waits.
const answerFor = (jobFolder, row, record, kept) => (record && low(record) ? answerTo(questionFor(jobFolder, row, record), kept) : undefined);

// One row: a call, the engine's own check of the answer, and one more call when the answer is wrong.
async function draftRow(jobFolder, id, model) {
  const { platform } = decisions(jobFolder);
  const row = drafted(jobFolder).find((item) => item.id === id);
  if (!row) throw new Error(`card-decisions.json has no component ${id} that needs a card`);
  const request = requestOf(jobFolder, row);
  const before = recordOf(jobFolder, row);
  const change = answerFor(jobFolder, row, before, keptAnswers(jobFolder))?.slice(REDO.length);
  const redone = change === undefined ? [] : [...before.redone, change];
  const folder = rowFolder(jobFolder, row);
  mkdirSync(folder, { recursive: true });
  const { status, yes, ...given } = row;
  const file = (name) => path.join(folder, name);
  writeFileSync(file('card-needs.json'), `${JSON.stringify(given, null, 2)}\n`);
  const { instructions, schema, inputs } = readChainSnapshot(jobFolder).steps.find(({ step }) => step === 'integrate');
  const app = readJson(path.join(jobFolder, 'job.json')).app?.folder;

  // What to put right, with the answer that it is about.
  const correct = (messages, answer) => {
    writeFileSync(file('correct.md'), `# Correct your answer\n\n${messages.map((message) => `- ${message}`).join('\n')}\n`);
    if (answer) writeFileSync(file('previous.json'), `${JSON.stringify(answer, null, 2)}\n`);
    else rmSync(file('previous.json'), { force: true });
  };
  if (change === undefined) for (const name of ['correct.md', 'previous.json']) rmSync(file(name), { force: true });
  else correct([change], { cards: [{ id, card: before.card, confidence: before.confidence }], gaps: before.gaps });

  const browser = await openBrowser();
  try {
    for (const last of [false, true]) {
      const more = ['correct.md', 'previous.json'].filter((name) => existsSync(file(name)));
      let answer;
      let messages;
      let typed = false;
      try {
        runCodexStep({
          gitRoot: repositoryRoot, baseCommit: 'HEAD', jobFolder: folder, model, command: process.env.CAELOS_CODEX_COMMAND || 'codex',
          step: {
            step: `integrate ${id}`, instructions, schema, outputs: ['integrate.json'],
            inputs: ['card-needs.json', ...inputs.filter((name) => name !== 'card-decisions.json').map((name) => path.join('../..', name)), ...more],
          },
          notes: [
            ...(app ? [`The app that the source screen comes from, with its style sheets and the other files it imports, is ${app} (read only).`] : []),
            `The card check is: node ${checkScript} . integrate.json ${platform}`,
            ...(more.length ? [`${more[0]} says what to change in your last answer${more[1] ? `, ${more[1]}` : ''}. Change that and nothing else.`] : []),
          ],
        });
        answer = readJson(file('integrate.json'));
        ({ messages, typed } = await wrongIn(answer, row, browser, jobFolder));
      } catch (error) {
        // A call that gave no answer at all is not a wrong answer. The next run makes it.
        if (!error.wrongAnswer) throw error;
        messages = [error.message];
      }
      // A card that only has a typed value left is a card: Generate keeps it as a draft, with the reason.
      if (!messages.length || (last && typed)) {
        const { card, confidence = null } = answer.cards[0];
        writeRecord(jobFolder, row, { request, card, gaps: answer.gaps, confidence, redone });
        return;
      }
      if (last) {
        writeRecord(jobFolder, row, {
          request, card: null, gaps: [], confidence: null, redone, problem: `The model's card was wrong twice. ${messages.join(' ')}`,
        });
        return;
      }
      correct(messages, answer);
    }
  } finally { await browser.close(); }
}

// What the engine's own check says of the card of one row, beside the cards that the other rows draft.
async function linesOf(jobFolder, { id, tier }, card, browser) {
  const beside = drafted(jobFolder).map((row) => row.id).filter((other) => other !== id);
  return (await checkDrafts({ root: repositoryRoot, platform: decisions(jobFolder).platform, drafts: [{ id, tier, card }], browser, beside })).lines;
}

// What the model has to put right, and whether that is only a value that it typed. A card that another row is still
// drafting is not its mistake.
async function wrongIn({ cards }, row, browser, jobFolder) {
  if (cards.length !== 1 || cards[0].id !== row.id) {
    return { messages: [`Your answer has ${cards.map((card) => card.id).join(', ')}, and this call is for one card, ${row.id}.`], typed: false };
  }
  const lines = (await linesOf(jobFolder, row, cards[0].card, browser)).filter(({ wrong }) => wrong);
  return { messages: lines.map((line) => `${printLine(line)}.`.replace(/\.\.$/u, '.')), typed: lines.every(({ kind }) => kind === 'RAW') };
}

// Does a low card wait for a person or for code? A card that waits only for another card can land in the same run. The
// checkout can change after the call, so each run of the step checks again. The result stays with the card, because
// ae confirm counts the questions without a check.
async function checkLowCards(jobFolder, rows) {
  const lowRows = rows.map((row) => ({ row, record: recordOf(jobFolder, row) })).filter(({ record }) => low(record));
  if (!lowRows.length) return;
  const browser = await openBrowser();
  try {
    for (const { row, record } of lowRows) {
      const lines = await linesOf(jobFolder, row, record.card, browser);
      writeRecord(jobFolder, row, { ...record, waits: lines.some(({ waitsFor }) => waitsFor !== 'card') });
    }
  } finally { await browser.close(); }
}

const runRow = (jobFolder, id, model) => new Promise((resolve) => {
  const child = spawn(process.execPath, [script, 'row', '--job', jobFolder, '--id', id, '--model', model], {
    cwd: repositoryRoot, stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (data) => { stderr += data; });
  child.on('error', (error) => resolve({ id, problem: error.message }));
  child.on('close', (code) => resolve(code === 0 ? undefined : { id, problem: stderr.trim() || `stopped with ${code}` }));
});

async function draftAll(jobFolder, rows, model) {
  const files = snapshotFileList(jobFolder);
  const waiting = [...rows];
  const failures = [];
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, rows.length) }, async () => {
    for (let row = waiting.shift(); row; row = waiting.shift()) failures.push(await runRow(jobFolder, row.id, model));
  }));
  const own = [...snapshotFileList(jobFolder)].filter((name) => name.startsWith(`${FOLDER}/`));
  assertNoUnexpectedJobFiles({ before: files, after: snapshotFileList(jobFolder), outputs: own });
  const stopped = failures.filter(Boolean);
  if (stopped.length) {
    throw new Error([
      `no answer for ${stopped.length} of ${rows.length} components. Run the job again: it makes only these calls.`,
      ...stopped.map(({ id, problem }) => `${id}: ${problem}`),
    ].join('\n'));
  }
}

function copyRecords(jobFolder, rows, source) {
  for (const row of rows) {
    const file = path.join(rowFolder(source, row), 'row.json');
    if (!existsSync(file)) throw new Error(`source job ${source} has no answer for ${row.id}; run this step with a real model or pick another source`);
    writeRecord(jobFolder, row, { ...readJson(file), request: requestOf(jobFolder, row) });
  }
}

export async function integrate(jobFolder, model) {
  const { platform, rows } = decisions(jobFolder);
  const { pieces } = knownComponents();
  const problemOf = ({ id }) => {
    if (pieces.has(id)) return `${id} is a shared piece that other cards use, not a component. Match this place to one of those cards.`;
    return model ? undefined : 'No card was drafted: this job has no source screen to read its values from.';
  };
  const all = rows.filter(({ status }) => status === 'no-card');
  const callable = all.filter((row) => !problemOf(row));
  const kept = () => keptAnswers(jobFolder);
  const missing = callable.filter((row) => {
    const record = recordOf(jobFolder, row);
    return !record || answerFor(jobFolder, row, record, kept())?.startsWith(REDO);
  });
  if (missing.length && model.startsWith('replay:')) copyRecords(jobFolder, missing, path.resolve(model.slice('replay:'.length)));
  else if (missing.length) await draftAll(jobFolder, missing, model);
  await checkLowCards(jobFolder, callable);

  const message = askPerson(jobFolder, 'integrate', LOW_CONFIDENCE, questions(jobFolder));
  if (message) return { message };
  const answers = kept();
  const joined = all.map((row) => {
    const problem = problemOf(row);
    if (problem) return { id: row.id, card: null, gaps: [], confidence: null, problem };
    const { request, redone, waits, ...record } = recordOf(jobFolder, row);
    const answer = answerFor(jobFolder, row, { ...record, redone }, answers);
    return { id: row.id, ...record, ...(answer && { answer }) };
  });
  writeFileSync(path.join(jobFolder, 'integrate.json'), `${JSON.stringify({ jobId: readJson(path.join(jobFolder, 'job.json')).id, platform, rows: joined }, null, 2)}\n`);
  return {};
}

if (process.argv[1] && realpathSync(process.argv[1]) === script) {
  const flag = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
  if (process.argv[2] === 'row') {
    try {
      await draftRow(flag('--job'), flag('--id'), flag('--model'));
    } catch (error) {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    }
  } else await runAskingStep('integrate', (jobFolder) => integrate(jobFolder, flag('--model')));
}
