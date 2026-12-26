// The questions that stop a run for a person. One pause at a time: the message is kind-confirm.md, the answers are
// kept in the job's kind-confirm.json, and an answer that holds for other jobs too is in the file job.kindAnswers names.
//
// A step that asks exports `questions(jobFolder)`: every question it has, answered or not, in a fixed order.
// { keys, text, choices, check, shared }: `keys` name what the answer is about, `text` is its lines in the message,
// `check(answer, kept)` says what is wrong with an answer, a new one or a kept one, and `shared(answer)` says that it
// holds for other jobs.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const NEW_COMPONENT = 'INTEGRATE STEP: RUN PAUSED — CONFIRM NEW TEMPLATE ADDITION';
export const LOW_CONFIDENCE = 'INTEGRATE STEP: RUN PAUSED — LOW CONFIDENCE';
export const MESSAGE = 'kind-confirm.md';
const ANSWERS = 'kind-confirm.json';
const ASKS = {
  'kind-gate': '../steps/kind-gate.mjs',
  integrate: '../steps/integrate.mjs',
  'faithful-copy': '../steps/faithful-copy.mjs',
};

export const asks = (step) => Object.hasOwn(ASKS, step ?? '');

// Daniel, 2026-12-25: at 6 out of 10 or lower, or without a number, a person reads the card before it lands.
export const LIMIT = 6;
const scored = (score) => Number.isInteger(score) && score >= 0 && score <= 10;
export const isLow = (confidence) => !(scored(confidence?.score) && confidence.score > LIMIT);
// The model's score and its own reason, in words.
export function inWords(confidence) {
  const score = scored(confidence?.score) ? `${confidence.score} of 10` : 'no whole number from 0 to 10';
  const reason = confidence?.reason ? String(confidence.reason).replace(/\s+/gu, ' ') : 'The model gave no reason.';
  return { score, reason, sentence: `The model's confidence is ${score}: ${reason}` };
}

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function readJson(file, label = path.basename(file)) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${label} could not be read as JSON: ${error.message}`);
  }
}

// Written whole or not at all, because two jobs can write the shared file.
function writeJson(file, value) {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, file);
}

function readStore(file) {
  if (!file || !existsSync(file)) return { answers: {} };
  const store = readJson(file);
  const valid = object(store) && object(store.answers) && Object.values(store.answers).every((entry) => (
    object(entry) && typeof entry.answer === 'string' && typeof entry.at === 'string' && !Number.isNaN(Date.parse(entry.at))));
  if (!valid) throw new Error(`${file} must hold { "answers": { "<key>": { "answer", "at" } } }; repair it and try again`);
  return store;
}

function stores(jobFolder) {
  const job = readJson(path.join(jobFolder, 'job.json'));
  const own = path.join(jobFolder, ANSWERS);
  // An answer file from before the questions had keys says nothing about the questions of today.
  const recorded = existsSync(own) ? readJson(own) : {};
  return {
    job,
    own: { file: own, store: typeof recorded.step === 'string' ? readStore(own) : { answers: {} } },
    shared: typeof job.kindAnswers === 'string' ? { file: job.kindAnswers, store: readStore(job.kindAnswers) } : undefined,
  };
}

// The kept answer of each key: what this job was told, or else what an earlier job was told.
function eachKept(jobFolder, take) {
  const { own, shared } = stores(jobFolder);
  return new Map([...Object.entries(shared?.store.answers ?? {}), ...Object.entries(own.store.answers)]
    .map(([key, entry]) => [key, take(entry)]));
}
export const keptAnswers = (jobFolder) => eachKept(jobFolder, ({ answer }) => answer);
// The day of each kept answer, as YYYY-MM-DD.
export const keptDays = (jobFolder) => eachKept(jobFolder, ({ at }) => new Date(at).toISOString().slice(0, 10));

// The answer of a question, or undefined when a person still has to give it, for one of its keys or for all.
export function answerTo(question, kept) {
  const answers = question.keys.map((key) => kept.get(key));
  return answers.every((answer) => answer !== undefined && !question.check(answer, true)) ? answers[0] : undefined;
}

// Writes the message with every question that has no answer. Undefined when there is none.
export function askPerson(jobFolder, step, header, questions, now = new Date()) {
  const folder = path.resolve(jobFolder);
  const { job, own } = stores(folder);
  const kept = keptAnswers(folder);
  const open = questions.map((question, index) => ({ ...question, number: index + 1 })).filter((question) => answerTo(question, kept) === undefined);
  writeJson(own.file, { step, answers: own.store.answers });
  if (!open.length) {
    writeFileSync(path.join(folder, MESSAGE), '');
    return undefined;
  }
  const message = `${[
    header,
    `Job: ${job.id ?? path.basename(folder)} · Questions: ${open.length} · Paused at: ${now.toISOString()}`,
    '',
    ...open.flatMap(({ number, text: [title, ...lines], choices }) => [
      `${number}. ${title}`, ...lines.map((line) => `   ${line}`), `   Answer: ${choices}`, '']),
    `Answer with: ae confirm --job ${folder} ${open.map(({ number }) => `${number}='<answer>'`).join(' ')}`,
    'Then run the job again. It goes on from here, and it does not ask an answered question twice.',
  ].join('\n')}\n`;
  writeFileSync(path.join(folder, MESSAGE), message);
  return message;
}

export async function confirmAnswers(jobFolder, assignments) {
  const folder = path.resolve(jobFolder);
  const { job, own, shared } = stores(folder);
  const step = existsSync(own.file) ? readJson(own.file).step : undefined;
  if (!asks(step)) throw new Error(`job ${folder} has asked nothing yet; run it first`);
  const { questions: ask } = await import(ASKS[step]);
  const questions = ask(folder);
  const at = new Date().toISOString();
  const seen = new Set();
  for (const assignment of assignments) {
    const [, number, answer] = /^(\d+)=([\s\S]+)$/u.exec(assignment) ?? [];
    if (!number) throw new Error(`invalid confirmation ${JSON.stringify(assignment)}; use <n>=<answer>`);
    const question = questions[number - 1];
    if (!question) throw new Error(`question ${number} does not exist; answer only questions 1-${questions.length}`);
    if (seen.has(number)) throw new Error(`question ${number} was answered more than once`);
    seen.add(number);
    const wrong = question.check(answer);
    if (wrong) throw new Error(`question ${number} answer ${JSON.stringify(answer)} is invalid: ${wrong}; allowed answers: ${question.choices}`);
    for (const key of question.keys) {
      own.store.answers[key] = { answer, at };
      if (shared && question.shared(answer)) shared.store.answers[key] = { answer, job: job.id ?? path.basename(folder), at };
    }
  }
  writeJson(own.file, { step, answers: own.store.answers });
  if (shared) writeJson(shared.file, shared.store);
  const kept = keptAnswers(folder);
  const open = ask(folder).flatMap((question, index) => (answerTo(question, kept) === undefined ? [index + 1] : []));
  return open.length ? `Questions without an answer: ${open.join(', ')}.\n` : 'All questions answered.\n';
}

// Runs a step that can ask: 75 means that the run waits for a person.
export async function runAskingStep(step, ask, argv = process.argv.slice(2)) {
  try {
    const flag = argv.indexOf('--job');
    if (argv[0] !== step || flag < 0 || !argv[flag + 1]) throw new Error(`arguments are invalid; use ${step} --job <folder>`);
    const { message } = await ask(path.resolve(argv[flag + 1]), argv);
    if (message) {
      process.stdout.write(message);
      process.exitCode = 75;
    }
  } catch (error) {
    process.stderr.write(`${step}: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
