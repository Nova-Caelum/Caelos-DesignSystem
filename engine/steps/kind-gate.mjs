import {
  existsSync, readFileSync, realpathSync, writeFileSync,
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
  const proposed = needs
    .map((match, index) => ({ match, index }))
    .filter(({ match }) => proposalOutcomes.has(match.outcome));
  const collect = (items, keyFor) => {
    const groups = new Map();
    for (const item of items) {
      const key = keyFor(item.match);
      const group = groups.get(key);
      if (group) group.members.push(item.match);
      else groups.set(key, { match: item.match, members: [item.match], firstIndex: item.index });
    }
    return [...groups.values()];
  };
  const additionsKey = (match) => {
    const candidate = extensionCandidate(match);
    return JSON.stringify([candidate.kind, candidate.missingStates ?? [], candidate.missingParts ?? []]);
  };
  const tieKey = (match) => JSON.stringify(match.candidates
    .filter(({ failedGate }) => failedGate === undefined)
    .map(({ kind }) => kind)
    .sort());
  const newest = collect(proposed.filter(({ match }) => match.outcome === 'new'), (match) =>
    match.role === 'visual'
      ? JSON.stringify([match.role, [...new Set(match.parts ?? [])].sort()])
      : match.role)
    .sort((left, right) => right.members.length - left.members.length || left.firstIndex - right.firstIndex);
  const extensions = collect(proposed.filter(({ match }) => match.outcome === 'extend'), additionsKey);
  const ties = collect(proposed.filter(({ match }) => match.outcome === 'confirm-tie'), tieKey);
  return [...newest, ...extensions, ...ties]
    .map((proposal, index) => ({ ...proposal, number: index + 1 }));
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
    `decision ${proposal.number} answer ${JSON.stringify(answer)} is invalid; allowed answers: ${answerChoices(proposal)}`,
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
      throw new KindGateError(`decision ${number} does not exist; answer only decisions 1-${proposals.length}`);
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
    return `${proposal.number}. proposed NEW kind "${match.role}" (ARIA role: ${match.role})`;
  }
  if (match.outcome === 'extend') {
    const candidate = extensionCandidate(match);
    const add = additions(candidate);
    return `${proposal.number}. proposed EXTEND "${candidate.kind}" (add: ${add.join(', ')}) (ARIA role: ${match.role})`;
  }
  const tied = match.candidates.filter(({ failedGate }) => failedGate === undefined).map(({ kind }) => `"${kind}"`);
  return `${proposal.number}. proposed TIE between ${tied.join(', ')} (ARIA role: ${match.role})`;
}

function confirmationMessage(jobFolder, job, needs, proposals, now) {
  const proposedComponents = proposals.reduce((total, { members }) => total + members.length, 0);
  const reused = needs.filter(({ outcome }) => outcome === 'reuse').length;
  const partOf = needs.filter(({ outcome }) => outcome === 'part-of').length;
  const informational = needs.filter(({ outcome }) =>
    outcome === 'part-of' || outcome === 'part-of-need' || outcome === 'markup');
  const lines = [
    confirmationHeader,
    `${proposals.length} decisions covering ${proposedComponents + informational.length} components (${reused} reused automatically, ${partOf} part of an existing kind)`,
    `Job: ${job.id ?? path.basename(jobFolder)} · Screen: ${screenName(jobFolder, job)} · Paused at: ${now.toISOString()}`,
    '',
  ];
  for (const proposal of proposals) {
    lines.push(proposalTitle(proposal));
    lines.push('   Members:', ...proposal.members.map(({ need }) => `   - ${need}`));
    const reasons = [...new Set(proposal.members.flatMap((match) => match.candidates
      .map((candidate) => candidateReason(candidate, match.role))))];
    lines.push(`   Why no reuse: ${reasons.join('; ')}`);
    for (const match of proposal.members) {
      if (typeof match.reference === 'string' && match.reference) {
        lines.push(`   Reference (${match.need}): ${match.reference}`);
      }
    }
    lines.push(`   Answer: ${answerChoices(proposal)}`, '');
  }
  if (informational.length) {
    lines.push('Information only (no answer needed):');
    const grouped = (matches, keyFor, labelFor) => {
      const groups = new Map();
      for (const match of matches) {
        const key = keyFor(match);
        const members = groups.get(key);
        if (members) members.push(match.need);
        else groups.set(key, [match.need]);
      }
      for (const [key, members] of groups) {
        lines.push(`${labelFor(key)} (${members.length}): ${members.join(', ')}`);
      }
    };
    grouped(informational.filter(({ outcome }) => outcome === 'part-of'),
      ({ kind }) => kind, (kind) => `Part of ${kind}`);
    grouped(informational.filter(({ outcome }) => outcome === 'part-of-need'),
      ({ partOf: owner }) => owner, (owner) => `Part of need ${owner}`);
    grouped(informational.filter(({ outcome }) => outcome === 'markup'),
      () => 'markup', () => 'Markup');
    lines.push('');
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
  if (match.outcome === 'part-of') return `part-of ${match.kind}`;
  if (match.outcome === 'part-of-need') return `part-of-need ${match.partOf}`;
  if (match.outcome === 'markup') return 'markup';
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
  const answerByNeed = new Map(proposals.flatMap((proposal) => proposal.members
    .map((match) => [match, answers[String(proposal.number)]])));
  writeFileSync(path.join(folder, 'kind-decisions.json'), `${JSON.stringify({
    needs: needs.map((match) => ({
      need: match.need,
      decision: decision(match, answerByNeed.get(match)),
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
    if (!proposal) throw new KindGateError(`decision ${number} does not exist; answer only decisions 1-${proposals.length}`);
    if (supplied.has(number)) throw new KindGateError(`decision ${number} was answered more than once`);
    supplied.add(number);
    answers[number] = validateAnswer(proposal, answer, kinds);
  }
  writeFileSync(path.join(folder, 'kind-confirm.json'), `${JSON.stringify({ answers }, null, 2)}\n`);
  const unanswered = proposals.filter(({ number }) => !Object.hasOwn(answers, String(number)))
    .map(({ number }) => number);
  return unanswered.length
    ? `Still unanswered decisions: ${unanswered.join(', ')}.\n`
    : 'All decisions answered.\n';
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
