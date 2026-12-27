#!/usr/bin/env node
// Logs that Daniel signed a component off, or that he takes a sign-off back. It adds an entry for each card to
// token_catalog/signoffs.json and changes the `lifecycle` line of the card. It does all of it or nothing, and never commits.
//
//   npm run signoff -- --card <id> --platform <desktop or mobile> --words-file <file> --agent <name> --session <id>
//     --commit <commit> --pull-request <address> --evidence "<address or path> <what it shows>"
//
// --card and --evidence can come more than once. --date is the day of his answer, when that was not today. --withdraw takes
// the sign-off back. An entry on main never changes: when one is wrong, withdraw it and sign off again.
// The entry is about the component as it was at --commit, because that is what he saw.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

import { changesSince, componentFolders, fingerprintOf, lastSignoffs, readComponents, signoffsFile } from '../atelier-engine/lib/card-signoffs.mjs';
import { withTree } from './check-landing.mjs';
import { FIELDS, PLATFORMS, checkSignoffs, wrongComponent } from './check-signoffs.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const recipe = (id) => `recipes/${id}.yaml`;
const at = (file) => path.join(root, file);
const read = (file) => readFileSync(at(file), 'utf8');

class Refused extends Error { constructor(...lines) { super(lines.join('\n')); this.lines = lines; } }

// ---------------------------------------------------------------- what the person gives

// Each option, the field of the entry that it fills, and what it has to be when the field says something else.
const OPTIONS = {
  card: ['card'],
  platform: ['platform'],
  'words-file': ['words', 'a file with what Daniel said, letter for letter'],
  agent: ['agent'],
  session: ['session'],
  commit: ['commit', 'the design system commit that he saw'],
  'pull-request': ['pull_request'],
  evidence: ['evidence', '"<an address or a path> <a few plain words of what it shows>", once for each'],
};
const many = ['card', 'evidence'];
// Daniel's day, not the day of the server.
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

function given() {
  let values;
  try {
    ({ values } = parseArgs({ options: {
      ...Object.fromEntries(Object.keys(OPTIONS).map((name) => [name, { type: 'string', multiple: many.includes(name) }])), date: { type: 'string', default: today }, withdraw: { type: 'boolean' },
    } }));
  } catch (error) { throw new Refused(error.message); }
  const fields = {
    platform: values.platform, date: values.date, agent: values.agent, session: values.session, pull_request: values['pull-request'],
    card: values.card?.find((id) => !id.trim()) ?? values.card?.[0],
    evidence: values.evidence?.map((item) => { const [where, ...shows] = item.trim().split(/\s+/); return { where, shows: shows.join(' ') }; }),
  };
  // Letter for letter: only the end of the last line, which an editor adds, goes.
  const file = values['words-file'];
  if (file !== undefined) fields.words = existsSync(file) ? readFileSync(file, 'utf8').replace(/\r?\n$/, '') : '';
  const wrong = Object.entries(OPTIONS).flatMap(([option, [field, says = FIELDS[field][1]]]) => {
    if (values[option] === undefined) return [`--${option} is missing. It has to be ${says}.`];
    // Git knows a commit better than a pattern.
    return option === 'commit' || FIELDS[field][0](fields[field]) ? [] : [`--${option} is not right. It has to be ${says}.`];
  });
  if (!FIELDS.date[0](values.date) || values.date > today) wrong.push('--date is not right. It has to be the day of his answer, YYYY-MM-DD, and not after today.');
  if (wrong.length) throw new Refused(...wrong);
  try {
    fields.commit = execFileSync('git', ['-C', root, 'rev-parse', '--verify', '--end-of-options', `${values.commit}^{commit}`], { encoding: 'utf8', stdio: 'pipe' }).trim();
  } catch { throw new Refused(`--commit ${values.commit} is not a commit of this checkout. Correct it, or get it with git fetch origin ${values.commit}.`); }
  return { ids: [...new Set(values.card)], fields, asked: values.commit, withdraw: values.withdraw === true };
}

// ---------------------------------------------------------------- the entries

function promotions({ ids, fields, asked }, design, last) {
  const { platform, commit } = fields;
  const wrong = ids.flatMap((card) => {
    if (!design.cards.has(card)) return [`${card} is not a card: ${recipe(card)} is not there. Correct the id.`];
    return wrongComponent({ card, platform }, design) ? [`${card} is not built for ${platform}. Build it first, then show it to Daniel.`] : [];
  });
  if (wrong.length) throw new Refused(...wrong);
  const { status, stdout, stderr } = spawnSync(process.execPath, [at('scripts/check-generated.mjs'), '--candidate', root], { cwd: root, encoding: 'utf8' });
  if (status !== 0) throw new Refused(`The built files are not what the cards make. Run npm run build:all, and show Daniel the result.\n${stdout}${stderr}`.trimEnd());

  const seen = withTree(`${commit}^{tree}`, componentFolders, { gitRoot: root }, (folder) => {
    const then = readComponents(folder);
    return ids.map((card) => (wrongComponent({ card, platform }, then) ? undefined : then.parts(card, platform)));
  });
  const entries = ids.map((card, index) => {
    const name = `${card} on ${platform}`;
    if (!seen[index]) { wrong.push(`${name} is not built at ${asked}, so Daniel did not see it there. Give the commit that he saw.`); return undefined; }
    const fingerprint = fingerprintOf(seen[index]);
    const changes = changesSince(fingerprint, design.parts(card, platform), seen[index]);
    const before = last.get(name);
    if (changes.length) {
      wrong.push(`${name} is not what Daniel saw at ${asked}. It has changed since then: ${changes.join('; ')}. Show him this one, or give the commit that he saw.`);
    } else if (before?.lifecycle === 'promoted' && isDeepStrictEqual(before.fingerprint, fingerprint)) {
      wrong.push(`${name} is signed off as it is now, on ${before.date}. Take it out of the command.`);
    }
    return { card, lifecycle: 'promoted', fingerprint };
  });
  if (wrong.length) throw new Refused(...wrong);
  return entries;
}

function withdrawals({ ids, fields: { platform } }, last) {
  const wrong = ids.filter((card) => last.get(`${card} on ${platform}`)?.lifecycle !== 'promoted');
  if (wrong.length) throw new Refused(...wrong.map((card) => `${card} on ${platform} is not signed off, so there is nothing to take back.`));
  return ids.map((card) => ({ card, lifecycle: 'draft', fingerprint: last.get(`${card} on ${platform}`).fingerprint }));
}

// ---------------------------------------------------------------- the files

// The check on the design system as it will be, before a file changes here. What was wrong before this sign-off, such as
// another component that waits for his answer, does not stop it. That comes back as what is still open.
function check(files) {
  const values = { base: 'HEAD', gitRoot: root };
  const before = checkSignoffs({ ...values, candidate: root });
  const stage = mkdtempSync(path.join(tmpdir(), 'sign-off-'));
  try {
    for (const folder of componentFolders) cpSync(at(folder), path.join(stage, folder), { recursive: true });
    for (const [file, text] of files) writeFileSync(path.join(stage, file), text);
    const { errors, signed } = checkSignoffs({ ...values, candidate: stage });
    // Without `signed`, the check stopped at the log itself.
    const own = signed === undefined ? errors : errors.filter((error) => !before.errors.includes(error));
    if (own.length) throw new Refused(...own);
    return errors;
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

function write(files) {
  const old = new Map([...files.keys()].map((file) => [file, readFileSync(at(file))]));
  try {
    for (const [file, text] of files) writeFileSync(at(file), text);
  } catch (error) {
    for (const [file, bytes] of old) writeFileSync(at(file), bytes);
    throw error;
  }
}

function signOff() {
  const asked = given();
  const { platform, date, words, agent, session, commit, pull_request, evidence } = asked.fields;
  const design = readComponents(root);
  const log = JSON.parse(read(signoffsFile));
  const last = lastSignoffs(log);
  const entries = (asked.withdraw ? withdrawals(asked, last) : promotions(asked, design, last))
    .map(({ card, lifecycle, fingerprint }) => ({ card, platform, lifecycle, date, words, agent, session, commit, pull_request, evidence, fingerprint }));

  const all = [...log, ...entries];
  const files = new Map([[signoffsFile, `${JSON.stringify(all, null, 2)}\n`]]);
  const now = lastSignoffs(all);
  const said = entries.map(({ card, lifecycle }) => {
    const done = `${recipe(card)}: ${lifecycle === 'promoted' ? `signed off for ${platform} on ${date}` : `the sign-off for ${platform} is taken back`}.`;
    if (!design.cards.has(card)) return `${done} The card is not there.`;
    const open = PLATFORMS.filter((name) => design.isBuilt(card, name) && now.get(`${card} on ${name}`)?.lifecycle !== 'promoted');
    const says = open.length ? 'draft' : 'promoted';
    const text = read(recipe(card));
    const next = text.replace(/^(lifecycle:[ \t]*)[^\s#]+/m, `$1${says}`);
    if (next !== text) files.set(recipe(card), next);
    return lifecycle === 'promoted' && open.length ? `${done} The card stays lifecycle: draft until ${open.join(' and ')} is signed off too.` : `${done} The card says lifecycle: ${says}.`;
  });
  const open = check(files);
  write(files);
  console.log([...said, `${signoffsFile}: ${entries.length} new ${entries.length === 1 ? 'entry' : 'entries'}. Commit it with the cards.`,
    ...(open.length ? ['Still open:', ...open.map((line) => `- ${line}`)] : [])].join('\n'));
}

try {
  signOff();
} catch (error) {
  console.error(['signoff: nothing is written.', ...(error.lines ?? [error.message]).map((line) => `- ${line}`)].join('\n'));
  process.exitCode = 1;
}
