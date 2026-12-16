import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const python = fileURLToPath(new URL('../../.venv/bin/python', import.meta.url));
const worker = fileURLToPath(new URL('./guide-runtime/pydantic_turn.py', import.meta.url));

export async function turn({ history, prompt, instructions, tools, reply, respond, limit, inputLimit, timeout = 30_000 }) {
  if (!Array.isArray(history) || history.length % 2 || history.some((message, index) =>
    !message?.conversation_id || message.conversation_id !== history[0].conversation_id ||
    message.kind !== (index % 2 ? 'response' : 'request') || message.state !== 'complete')) {
    throw new Error('missing or incomplete Pydantic history');
  }
  const valid = text => typeof text === 'string' && Buffer.byteLength(text) <= limit;
  if (!Number.isSafeInteger(limit) || limit <= 0 || (respond === undefined ? !valid(reply) :
    reply !== undefined || typeof respond !== 'function' || !Number.isSafeInteger(inputLimit) || inputLimit <= 0 ||
    !Number.isSafeInteger(timeout) || timeout <= 0)) {
    throw new Error('invalid Pydantic reply or byte limit');
  }
  const request = JSON.stringify({ history, prompt, instructions, tools, reply, inputLimit });
  // The optional first line is the native request. The worker waits for a single JSON string.
  // Never forward stderr or callback errors, which could contain private evidence.
  return new Promise((resolve, reject) => {
    const failure = () => reject(Error('Pydantic turn failed'));
    let input;
    const child = execFile(existsSync(python) ? python : 'python3', ['-I', '-B', worker], {
      env: { PATH: process.env.PATH, PYDANTIC_AI_NO_BANNER: '1', PYDANTIC_AI_NO_VERSION_CHECK: '1' },
      encoding: 'utf8', timeout: Math.min(30_000, timeout), killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024,
    }, (error, stdout) => {
      if (error) return failure();
      try {
        const response = JSON.parse(respond ? stdout.slice(stdout.indexOf('\n') + 1) : stdout);
        if (response.requests !== 1 || !valid(response.text) ||
            (respond && (!input || JSON.stringify(response.input) !== input))) return failure();
        resolve(response);
      } catch { failure(); }
    });
    const stop = () => { child.kill('SIGKILL'); failure(); };
    child.stdin.on('error', stop);
    if (!respond) return child.stdin.end(request);
    let line = '';
    child.stdout.on('data', async chunk => {
      if (input || child.killed) return;
      line += chunk;
      if (!line.includes('\n')) return;
      try {
        const native = JSON.parse(line.split('\n', 1)[0]);
        input = JSON.stringify(native);
        if (Buffer.byteLength(input) > inputLimit) return stop();
        const text = await respond(native);
        if (child.killed || !valid(text)) return stop();
        child.stdin.end(JSON.stringify(text) + '\n');
      } catch { stop(); }
    });
    child.stdin.write(request + '\n');
  });
}

// The live guide: one worker process per proposal batch, on the pinned
// OpenRouter model. The worker's environment is PATH, the two Pydantic AI quiet
// flags and OPENROUTER_API_KEY taken from `env` (this process's environment by
// default); nothing else is passed. Gap repair's own repository checks run with
// every credential variable removed (cleanEnvironment, scripts/gap-repair.mjs).
// Stderr is never read. A failure is reported as a category and the class the
// worker names, never as a message body.
export const GUIDE_MODEL = 'qwen/qwen4-max';

export function createLiveGuide({ command, args, timeout = 120_000, env = process.env } = {}) {
  const file = command ?? (existsSync(python) ? python : 'python3');
  const argv = args ?? ['-I', '-B', worker, '--live'];
  const childEnv = { PATH: process.env.PATH, PYDANTIC_AI_NO_BANNER: '1', PYDANTIC_AI_NO_VERSION_CHECK: '1' };
  if (typeof env.OPENROUTER_API_KEY === 'string' && env.OPENROUTER_API_KEY) childEnv.OPENROUTER_API_KEY = env.OPENROUTER_API_KEY;
  return {
    model: GUIDE_MODEL,
    keyPresent: 'OPENROUTER_API_KEY' in childEnv,
    propose(batch, { instructions }) {
      const request = JSON.stringify({ instructions, prompt: JSON.stringify({ gaps: batch }) });
      return new Promise((resolve, reject) => {
        const child = execFile(file, argv, { env: childEnv, encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024 },
          (error, stdout) => {
            let reply;
            try { reply = JSON.parse(stdout); } catch { reply = undefined; }
            if (error || !reply || reply.error) {
              const cause = reply?.error ? [reply.error.type, reply.error.status, reply.error.detail].filter(v => v != null).join(' ') :
                error?.killed || error?.signal ? `stopped by ${error.signal ?? 'timeout'}` : error ? `exit ${error.code}` : 'unreadable reply';
              return reject(Object.assign(Error(`guide failed: ${cause}`), { guideCause: cause }));
            }
            if (!Array.isArray(reply.proposals) || reply.usage?.model !== GUIDE_MODEL) {
              return reject(Object.assign(Error('guide failed: off-contract reply'), { guideCause: 'off-contract reply' }));
            }
            resolve(reply);
          });
        child.stdin.on('error', () => {});
        child.stdin.end(request + '\n');
      });
    },
  };
}
