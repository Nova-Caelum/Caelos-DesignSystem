// Integrate in a clone, with the stand-in for Codex of tests/fixtures/engine-cards/.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { cleanEnv } from './clone.mjs';
import { root } from './real-job.mjs';

// What Codex wrote in the probe of 2026-12-25, on this job.
export const probe = (name) => {
  const { cards: [{ id, card }], gaps } = JSON.parse(readFileSync(path.join(root, `tests/fixtures/engine-cards/${name}.integrate.json`), 'utf8'));
  return { id, card, gaps };
};
// The same answer without the values that the format does not take since 2026-12-29: a formula, a share and a word that no list has.
export const corrected = (name) => {
  const answer = probe(name);
  return { ...answer, card: answer.card
    .replace(/^ +(?:top: "calc|flex: |place-items: |border-radius: 50%).*\n/gmu, '')
    .replace(/(border|box-shadow): "(?:\{base\.border\.px-1\} solid|0 0) .*"$/gmu, '$1: none') };
};
// A small card for the phone that builds. `line` is its gap, and `more` are lines for `fixed`.
export const small = (id, tier, { line = '"{base.space.px-2}"', accepts = 'free-content', more = '' } = {}) => ({ id, gaps: [], card: `id: ${id}
isVariantOf: none
description: One place for what the screen puts in it.
tier: ${tier}
platform: mobile
lifecycle: draft
slots:
  body: { part: root, accepts: ["${accepts}"], min: 1 }
props: none
examples:
  default: { body: Usage }
fixed:
  anatomy:
    root: { display: grid, gap: ${line} }
${more}` });
export const sure = (score = 9) => ({ score, reason: 'Every value has a catalog value.', unsure: [] });

export function fakeModel(parent) {
  const [answers, log] = ['answers.json', 'calls.jsonl'].map((name) => path.join(parent, name));
  const env = (wait = 0) => ({
    ...cleanEnv, CAELOS_CODEX_COMMAND: path.join(root, 'tests/fixtures/engine-cards/fake-codex.mjs'),
    CAELOS_FAKE_ANSWERS: answers, CAELOS_FAKE_LOG: log, CAELOS_FAKE_WAIT: String(wait),
  });
  return {
    env,
    answer: (byId) => writeFileSync(answers, JSON.stringify(byId)),
    calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []),
    step: (clone, name, jobFolder, { model = 'fake-model', wait } = {}) => spawnSync(process.execPath, [
      path.join(clone, `atelier-engine/steps/${name}.mjs`), name, '--job', jobFolder, ...(model ? ['--model', model] : []),
    ], { cwd: clone, env: env(wait), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }),
  };
}
