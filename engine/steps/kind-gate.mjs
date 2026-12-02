import {
  existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
const templateDirectory = path.join(repositoryRoot, 'templates');
const templates = existsSync(templateDirectory)
  ? await import('../../scripts/generate-components.mjs')
    .then(({ loadTemplates }) => loadTemplates(templateDirectory))
  : new Map();

const confirmationHeader = 'INTEGRATE STEP: RUN PAUSED — CONFIRM NEW TEMPLATE ADDITION';
const proposalOutcomes = new Set(['extend', 'new', 'confirm-tie']);
const kindNamePattern = /^[A-Za-z0-9][A-Za-z0-9_-]*$/u;
const imageExtension = /\.(?:gif|jpe?g|png|svg|webp)$/iu;

class KindGateError extends Error {
  constructor(message, exitCode = 2) {
    super(message);
    this.exitCode = exitCode;
  }
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readJson(file, label) {
  let value;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new KindGateError(`${label} could not be read as JSON: ${error.message}`);
  }
  return value;
}

function readMatches(jobFolder) {
  const matches = readJson(path.join(jobFolder, 'kind-matches.json'), 'kind-matches.json');
  if (!object(matches) || !Array.isArray(matches.needs)) {
    throw new KindGateError('kind-matches.json must contain a needs array');
  }
  for (const [index, match] of matches.needs.entries()) {
    if (!object(match) || typeof match.need !== 'string' || !match.need ||
        typeof match.role !== 'string' || !match.role || typeof match.outcome !== 'string' ||
        !Array.isArray(match.candidates)) {
      throw new KindGateError(`kind-matches.json need ${index + 1} is invalid`);
    }
  }
  return matches.needs;
}

function proposalsFor(needs) {
  return needs.filter(({ outcome }) => proposalOutcomes.has(outcome))
    .map((match, index) => ({ number: index + 1, match }));
}

function existingKinds(needs) {
  return new Set(needs.flatMap(({ candidates }) => candidates
    .map(({ kind }) => kind)
    .filter((kind) => typeof kind === 'string' && kind)));
}

function answerChoices({ match }) {
  const choices = ['new:<kindName>', 'reuse:<kind>'];
  if (match.outcome === 'extend') choices.push('extend');
  choices.push('not-now');
  return choices.join(' | ');
}

function invalidAnswer(proposal, answer) {
  return new KindGateError(
    `proposal ${proposal.number} answer ${JSON.stringify(answer)} is invalid; allowed answers: ${answerChoices(proposal)}`,
  );
}

function validateAnswer(proposal, answer, kinds) {
  if (typeof answer !== 'string' || !answer) throw invalidAnswer(proposal, answer);
  if (answer === 'not-now') return answer;
  if (answer === 'extend') {
    if (proposal.match.outcome !== 'extend') throw invalidAnswer(proposal, answer);
    return answer;
  }
  if (answer.startsWith('new:')) {
    const name = answer.slice('new:'.length);
    if (!kindNamePattern.test(name)) throw invalidAnswer(proposal, answer);
    return answer;
  }
  if (answer.startsWith('reuse:')) {
    const kind = answer.slice('reuse:'.length);
    if (!kinds.has(kind)) throw invalidAnswer(proposal, answer);
    return answer;
  }
  throw invalidAnswer(proposal, answer);
}

function confirmationAnswers(jobFolder, proposals, kinds) {
  const file = path.join(jobFolder, 'kind-confirm.json');
  if (!existsSync(file)) return {};
  const value = readJson(file, 'kind-confirm.json');
  if (!object(value)) throw new KindGateError('kind-confirm.json must be an object');
  const answers = object(value.answers) ? value.answers : value;
  const proposalByNumber = new Map(proposals.map((proposal) => [String(proposal.number), proposal]));
  const validated = {};
  for (const [number, answer] of Object.entries(answers)) {
    const proposal = proposalByNumber.get(number);
    if (!proposal) {
      throw new KindGateError(`proposal ${number} does not exist; answer only proposals 1-${proposals.length}`);
    }
    validated[number] = validateAnswer(proposal, answer, kinds);
  }
  return validated;
}

function extensionCandidate(match) {
  const candidate = match.candidates.find(({ failedGate }) => failedGate === 'states' || failedGate === 'parts');
  if (!candidate) throw new KindGateError(`need ${match.need} is EXTEND but names no extendable template`);
  return candidate;
}

function additions(candidate) {
  return [
    ...(candidate.missingStates ?? []).map((state) => `state ${state}`),
    ...(candidate.missingParts ?? []).map((part) => `part ${part}`),
  ];
}

function proposedKind(need) {
  const normalized = need.trim().toLowerCase().replace(/[^a-z0-9_-]+/gu, '-').replace(/^-+|-+$/gu, '');
  return kindNamePattern.test(normalized) ? normalized : 'new-kind';
}

function candidateReason(candidate, role) {
  if (candidate.failedGate === undefined) return `${candidate.kind}: all gates pass (tie)`;
  if (candidate.failedGate === 'role') {
    const templateRole = templates.get(candidate.kind)?.contract?.role ?? 'unknown';
    return `${candidate.kind}: role differs (${role} ≠ ${templateRole})`;
  }
  if (candidate.failedGate === 'states') {
    return `${candidate.kind}: states: missing ${(candidate.missingStates ?? []).join(', ')}`;
  }
  if (candidate.failedGate === 'parts') {
    return `${candidate.kind}: parts: missing ${(candidate.missingParts ?? []).join(', ')}`;
  }
  return `${candidate.kind}: ${candidate.failedGate} failed`;
}

function referenceImages(jobFolder) {
  const root = path.join(jobFolder, 'reference');
  if (!existsSync(root)) return [];
  if (statSync(root).isFile()) return ['reference'];
  const found = [];
  function visit(folder, relative) {
    for (const entry of readdirSync(folder, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name, 'en'))) {
      const nextRelative = path.join(relative, entry.name);
      if (entry.isDirectory()) visit(path.join(folder, entry.name), nextRelative);
      else if (entry.isFile() && imageExtension.test(entry.name)) found.push(nextRelative.split(path.sep).join('/'));
    }
  }
  visit(root, 'reference');
  return found;
}

function referenceFor(images, need) {
  if (!images.length) return null;
  const needle = need.toLowerCase().replace(/[^a-z0-9]+/gu, '');
  return images.find((file) => file.toLowerCase().replace(/[^a-z0-9]+/gu, '').includes(needle)) ?? images[0];
}

function screenName(jobFolder, job) {
  if (typeof job.screen === 'string' && job.screen) return job.screen;
  if (typeof job.source === 'string' && job.source) return job.source;
  if (existsSync(path.join(jobFolder, 'source-screen'))) return 'source-screen';
  if (existsSync(path.join(jobFolder, 'brief.md'))) return 'brief.md';
  return 'brief';
}

function proposalTitle(proposal) {
  const { match } = proposal;
  if (match.outcome === 'new') {
    return `${proposal.number}. ${match.need} — proposed NEW kind "${proposedKind(match.need)}" (ARIA role: ${match.role})`;
  }
  if (match.outcome === 'extend') {
    const candidate = extensionCandidate(match);
    const add = additions(candidate);
    return `${proposal.number}. ${match.need} — proposed EXTEND "${candidate.kind}" (add: ${add.join(', ')}) (ARIA role: ${match.role})`;
  }
  const tied = match.candidates.filter(({ failedGate }) => failedGate === undefined).map(({ kind }) => `"${kind}"`);
  return `${proposal.number}. ${match.need} — proposed TIE between ${tied.join(', ')} (ARIA role: ${match.role})`;
}

function confirmationMessage(jobFolder, job, needs, proposals, now) {
  const images = referenceImages(jobFolder);
  const lines = [
    confirmationHeader,
    `Job: ${job.id ?? path.basename(jobFolder)} · Screen: ${screenName(jobFolder, job)} · Paused at: ${now.toISOString()}`,
    '',
  ];
  for (const proposal of proposals) {
    const reference = referenceFor(images, proposal.match.need);
    lines.push(proposalTitle(proposal));
    lines.push(`   Why no reuse: ${proposal.match.candidates.map((candidate) => candidateReason(candidate, proposal.match.role)).join('; ')}`);
    if (reference) lines.push(`   Reference: ${reference}`);
    lines.push(`   Answer: ${answerChoices(proposal)}`, '');
  }
  const refused = needs.filter(({ outcome }) => outcome === 'refused');
  if (refused.length) {
    lines.push('Refused needs (information only; no answer needed):');
    for (const match of refused) {
      lines.push(`- ${match.need} — REFUSED (ARIA role: ${match.role}; status: ${match.roleStatus ?? 'refused'})`);
    }
    lines.push('');
  }
  lines.push(
    `Reply in kind-confirm.json, or run: engine confirm --job ${jobFolder} 1=new:<kindName> 2=reuse:<kind>`,
    'The run resumes on your answers. Nothing is built until you answer.',
  );
  return `${lines.join('\n')}\n`;
}

function decision(match, answer) {
  if (match.outcome === 'reuse') return `reuse ${match.kind}`;
  if (match.outcome === 'refused') return 'not-now';
  if (answer === 'not-now') return answer;
  if (answer === 'extend') return `extend ${extensionCandidate(match).kind}`;
  const separator = answer.indexOf(':');
  return `${answer.slice(0, separator)} ${answer.slice(separator + 1)}`;
}

function ensureConfirmationFiles(jobFolder, answers, { clearMessage = false } = {}) {
  const markdown = path.join(jobFolder, 'kind-confirm.md');
  if (clearMessage || !existsSync(markdown)) writeFileSync(markdown, '');
  const json = path.join(jobFolder, 'kind-confirm.json');
  if (!existsSync(json)) writeFileSync(json, `${JSON.stringify({ answers }, null, 2)}\n`);
}

export function kindGate(jobFolder, options = {}) {
  const folder = path.resolve(jobFolder);
  const needs = readMatches(folder);
  const proposals = proposalsFor(needs);
  const kinds = existingKinds(needs);
  const answers = confirmationAnswers(folder, proposals, kinds);
  const unanswered = proposals.filter(({ number }) => !Object.hasOwn(answers, String(number)));
  if (unanswered.length) {
    ensureConfirmationFiles(folder, answers);
    const job = readJson(path.join(folder, 'job.json'), 'job.json');
    if (!object(job)) throw new KindGateError('job.json must be an object');
    const message = confirmationMessage(folder, job, needs, proposals, options.now ?? new Date());
    writeFileSync(path.join(folder, 'kind-confirm.md'), message);
    return { paused: true, message };
  }

  ensureConfirmationFiles(folder, answers, { clearMessage: proposals.length === 0 });
  writeFileSync(path.join(folder, 'kind-decisions.json'), `${JSON.stringify({
    needs: needs.map((match) => ({
      need: match.need,
      decision: decision(match, answers[String(proposals.find(({ match: item }) => item === match)?.number)]),
    })),
  }, null, 2)}\n`);
  return { paused: false };
}

export function confirmKindAnswers(jobFolder, assignments) {
  const folder = path.resolve(jobFolder);
  const needs = readMatches(folder);
  const proposals = proposalsFor(needs);
  const kinds = existingKinds(needs);
  const answers = confirmationAnswers(folder, proposals, kinds);
  const proposalByNumber = new Map(proposals.map((proposal) => [String(proposal.number), proposal]));
  const supplied = new Set();
  for (const assignment of assignments) {
    const parsed = /^(\d+)=(.+)$/u.exec(assignment);
    if (!parsed) throw new KindGateError(`invalid confirmation ${JSON.stringify(assignment)}; use <n>=<answer>`);
    const [, number, answer] = parsed;
    const proposal = proposalByNumber.get(number);
    if (!proposal) throw new KindGateError(`proposal ${number} does not exist; answer only proposals 1-${proposals.length}`);
    if (supplied.has(number)) throw new KindGateError(`proposal ${number} was answered more than once`);
    supplied.add(number);
    answers[number] = validateAnswer(proposal, answer, kinds);
  }
  writeFileSync(path.join(folder, 'kind-confirm.json'), `${JSON.stringify({ answers }, null, 2)}\n`);
  const unanswered = proposals.filter(({ number }) => !Object.hasOwn(answers, String(number)))
    .map(({ number }) => number);
  return unanswered.length
    ? `Still unanswered: ${unanswered.join(', ')}.\n`
    : 'All proposals answered.\n';
}

function runAsStep(args) {
  const flag = args.indexOf('--job');
  const jobFolder = flag < 0 ? null : args[flag + 1];
  if (args[0] !== 'kind-gate' || !jobFolder) {
    throw new KindGateError('arguments are invalid; use kind-gate --job <folder>');
  }
  const result = kindGate(jobFolder);
  if (result.paused) {
    process.stdout.write(result.message);
    process.exitCode = 75;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    runAsStep(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`kind-gate: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = error.exitCode ?? 2;
  }
}
