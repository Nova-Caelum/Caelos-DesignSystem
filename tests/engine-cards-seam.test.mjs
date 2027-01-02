// The whole path on the recorded job of the phone's chat screen: Diagnose, the pause, Integrate, Generate and what Finish
// reports. The model's answers are the two cards that Codex wrote for this screen on 2026-12-25, and one that is broken.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { cloneRepository, run } from './helpers/clone.mjs';
import { fakeModel, probe, sure } from './helpers/fake-model.mjs';
import { read, realJob, restoreRun6RowsInClone, root, write } from './helpers/real-job.mjs';

const POPOVER = 'overlays.shared.Popover';
const TAB = 'controls.shared.tabTrigger';
const LINK = 'controls.shared.Link';
const DRAFTED = [LINK, TAB, POPOVER];

test('the real screen goes from Match to the report, and no card with an open line lands', async (t) => {
  const { clone } = cloneRepository(t, restoreRun6RowsInClone);
  const { folder, parent } = await realJob(t);
  const model = fakeModel(parent);
  const { steps } = JSON.parse(readFileSync(path.join(root, 'atelier-engine/chains/apply.chain.json'), 'utf8'));
  write(folder, 'chain.json', { chain: 'apply', commit: run('git', ['rev-parse', 'HEAD'], clone), steps: steps.filter(({ step }) => step === 'integrate') });
  const step = (name, status = 0, more = { model: undefined }) => {
    const result = model.step(clone, name, folder, more);
    assert.equal(result.status, status, `${name}\n${result.stdout}${result.stderr}`);
    return result.stdout + result.stderr;
  };
  const confirm = (...answers) => run(process.execPath, ['atelier-engine/cli.mjs', 'confirm', '--job', folder, ...answers], clone);

  // The components that the design system does not have stop the run once, together.
  step('diagnose', 0, { model: null });
  const asked = step('kind-gate', 75, { model: null });
  assert.match(asked, /^INTEGRATE STEP: RUN PAUSED — CONFIRM NEW TEMPLATE ADDITION$/mu);
  assert.deepEqual(read(folder, 'card-needs.json').rows.filter(({ status }) => status === 'new').map(({ name }) => name).sort(), ['audio-player', 'heading', 'meter', 'slider']);
  confirm('1=not-now', '2=not-now', '3=not-now', '4=not-now');
  step('kind-gate', 0, { model: null });

  // Three of the known components without a card. The others would only make more calls to the stand-in.
  const decisions = read(folder, 'card-decisions.json');
  write(folder, 'card-decisions.json', { ...decisions, rows: decisions.rows.filter(({ id, status }) => status !== 'no-card' || DRAFTED.includes(id)) });
  const tab = { ...probe('tab'), confidence: sure(5) };
  const broken = { ...tab, card: tab.card.replace(`id: ${TAB}`, `id: ${LINK}`).replace(/^tier: .*$/mu, 'level: 2') };
  assert.notEqual(broken.card, tab.card);
  model.answer({ [POPOVER]: [{ ...probe('popover'), confidence: sure(7) }], [TAB]: [tab], [LINK]: [broken] });

  // The low card waits for values and for code, so no answer could land it, and the run goes on. Each card of the probe has
  // values that the format does not take since 2026-12-29, so it had its second call too. Nothing stops the run.
  step('integrate', 0, { model: 'fake-model' });
  assert.deepEqual(model.calls().map(({ id }) => id).sort(), [LINK, LINK, POPOVER, POPOVER, TAB, TAB].sort());

  // Neither card of the probe lands: both have values to decide and behavior that no test proves.
  step('generate', 0, { model: null });
  const made = read(folder, 'generated-components.json');
  assert.deepEqual(made.landed, []);
  assert.deepEqual(made.drafts.map(({ id }) => id).sort(), [TAB, POPOVER]);
  assert.deepEqual(readdirSync(path.join(folder, 'drafts')).sort(), [`${TAB}.yaml`, `${POPOVER}.yaml`]);
  assert.equal(run('git', ['status', '--porcelain', '--untracked-files=all'], clone), '');
  assert.equal(existsSync(path.join(clone, 'recipes', `${TAB}.yaml`)), false);
  // Every place of the real screen has a line, with a component or without.
  assert.deepEqual(new Set(made.needComponents.map(({ need }) => need)), new Set(read(folder, 'card-decisions.json').rows.flatMap(({ needs }) => needs)));

  // What a person reads at the end.
  const { cardsReport } = await import(path.join(clone, 'atelier-engine/lib/cards-report.mjs'));
  const report = cardsReport(folder).join('\n');
  assert.match(report, /^The platform is mobile\.$/mu);
  assert.doesNotMatch(report, /Cards that landed/u);
  assert.match(report, new RegExp(`^- ${POPOVER} waits for \\d+ values, \\d+ behaviors and 1 other thing\\. The card: drafts/${POPOVER}\\.yaml\\. In: usage-panel$`, 'mu'));
  assert.match(report, new RegExp(`^- ${TAB} waits for .+ In: .+, .+, .+, `, 'mu'));
  // The score of the low card is there once, and the card above the limit has none.
  assert.deepEqual(report.match(/The model's confidence is \d+ of 10/gu), ["The model's confidence is 5 of 10"]);
  assert.match(report, /^- controls\.shared\.Link has no card\. The model's card was wrong twice\. FORMAT .*"level" is not a line of a card\./mu);
  // The Button has a card, and the build leaves it out on the phone. The list of the build says what it waits for.
  assert.match(report, /^- controls\.shared\.button has a card that is not built for mobile yet: The keyboard shortcut .* In: chats-control, /mu);
  for (const name of ['audio-player', 'heading', 'meter', 'slider']) assert.match(report, new RegExp(`${name} is not in the design system, and the answer was not now`, 'u'));
  assert.doesNotMatch(report, /undefined|\[object|null/u);
});
