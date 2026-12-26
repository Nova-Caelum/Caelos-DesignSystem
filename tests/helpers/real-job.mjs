// A job folder with the real outputs of Craft and Match for the phone's chat screen (the recorded run try-apply-chat-6).
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { diagnose } from '../../atelier-engine/steps/diagnose.mjs';

export const root = fileURLToPath(new URL('../..', import.meta.url));
export const run6 = path.join(root, 'tests/fixtures/adversarial-seams/run6');
export const write = (folder, name, value) => writeFileSync(path.join(folder, name), `${JSON.stringify(value, null, 2)}\n`);
export const read = (folder, name) => JSON.parse(readFileSync(path.join(folder, name), 'utf8'));

// `change` edits the needs and the matches of the copy. `store` shares the answers with the other jobs of `parent`.
export async function realJob(t, { id = 'try-apply-chat-6', parent, store = false, change, job = {} } = {}) {
  const home = parent ?? mkdtempSync(path.join(tmpdir(), 'real-job-'));
  if (!parent) t.after(() => rmSync(home, { recursive: true, force: true }));
  const folder = path.join(home, id);
  mkdirSync(folder);
  for (const name of ['wireframe.json', 'match.json', 'behaviours.json', 'source-screen']) cpSync(path.join(run6, name), path.join(folder, name));
  write(folder, 'job.json', { ...read(run6, 'job.json'), id, ...(store && { kindAnswers: path.join(home, 'kind-answers.json') }), ...job });
  if (change) {
    const [wireframe, match] = ['wireframe.json', 'match.json'].map((name) => read(folder, name));
    change({ needs: wireframe.needs, matches: match.matches });
    write(folder, 'wireframe.json', wireframe);
    write(folder, 'match.json', match);
  }
  await diagnose({ jobFolder: folder });
  return { folder, parent: home };
}
