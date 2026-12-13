import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const python = fileURLToPath(new URL('../../.venv/bin/python', import.meta.url));
const worker = fileURLToPath(new URL('./guide-runtime/pydantic_turn.py', import.meta.url));

export async function turn({ history, prompt, instructions, tools, reply, limit, inputLimit, timeout = 30_000 }) {
  if (!Array.isArray(history) || history.length % 2 || history.some((message, index) =>
    !message?.conversation_id || message.conversation_id !== history[0].conversation_id ||
    message.kind !== (index % 2 ? 'response' : 'request') || message.state !== 'complete')) {
    throw new Error('missing or incomplete Pydantic history');
  }
  if (typeof reply !== 'string' || !Number.isSafeInteger(limit) || limit <= 0 || Buffer.byteLength(reply) > limit) {
    throw new Error('Pydantic reply exceeds byte limit');
  }
  const result = spawnSync(existsSync(python) ? python : 'python3', ['-I', '-B', worker], {
    env: { PATH: process.env.PATH, PYDANTIC_AI_NO_BANNER: '1', PYDANTIC_AI_NO_VERSION_CHECK: '1' },
    input: JSON.stringify({ history, prompt, instructions, tools, reply, inputLimit }),
    encoding: 'utf8',
    timeout: Math.min(30_000, timeout),
    killSignal: 'SIGKILL',
    maxBuffer: 8 * 1024 * 1024,
  });
  // Tracebacks can include prompts or private evidence. Never relay them to callers.
  if (result.error || result.status !== 0) {
    throw new Error('Pydantic turn failed: ' + (result.error?.code ?? result.signal ?? result.status));
  }
  const response = JSON.parse(result.stdout);
  if (response.requests !== 1 || Buffer.byteLength(response.text) > limit) {
    throw new Error('unexpected Pydantic response');
  }
  return response;
}
