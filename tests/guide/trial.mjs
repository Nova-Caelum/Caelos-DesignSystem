import { guide } from '../../atelier-engine/lib/guide.mjs';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const { folder, job, actions, kill } = JSON.parse(readFileSync(0, 'utf8'));
let state;
function record(type, data) {
  appendFileSync(join(folder, 'observations.jsonl'), JSON.stringify({ type, data }) + '\n');
  if (kill === type) process.kill(process.pid, 'SIGKILL');
}
for (const command of actions) {
  if (command.action === 'answer' && !command.id) {
    if (state.phase !== 'waiting') throw Error('Expected decision, got ' + state.phase + ' ' + state.reason);
    command.id = state.decision.id;
  }
  state = await guide(join(folder, 'guide'), job, { seq: state?.seq, ...command }, record);
  record(state.phase, state);
}
console.log(JSON.stringify(state));
