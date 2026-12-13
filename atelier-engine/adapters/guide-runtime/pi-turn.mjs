import { Agent } from '@earendil-works/pi-agent-core';
import { createFauxCore, fauxAssistantMessage } from '@earendil-works/pi-ai';
import { readFileSync } from 'node:fs';

const manifest = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
for (const [name, version] of Object.entries(manifest('./package.json').dependencies)) {
  if (manifest('./node_modules/' + name + '/package.json').version !== version)
    throw Error('Pi dependency version mismatch');
}

function declaration(name) {
  return {
    name,
    description: 'Propose ' + name + ' to the controller as JSON text.',
    parameters: { type: 'object', properties: {} },
    execute() { throw new Error('only the controller can execute operations'); },
  };
}

// One isolated provider, one text response, no global provider registration.
export async function turn({ history, prompt, instructions, tools, reply, respond, limit, inputLimit, timeout = 30_000 }) {
  // Agent.prompt also accepts arrays of native messages. Only the checkpoint may supply these.
  if (typeof prompt !== 'string' || typeof instructions !== 'string' ||
      !Array.isArray(tools) || tools.some(name => typeof name !== 'string')) {
    throw new Error('invalid Pi request');
  }
  if (!Array.isArray(history) || (history.length && history.at(-1)?.role !== 'assistant')) {
    throw new Error('missing or incomplete Pi history');
  }
  const valid = text => typeof text === 'string' && Buffer.byteLength(text) <= limit;
  if (!Number.isSafeInteger(limit) || limit <= 0 || (respond === undefined ? !valid(reply) :
    reply !== undefined || typeof respond !== 'function' || !Number.isSafeInteger(inputLimit) || inputLimit <= 0 ||
    !Number.isSafeInteger(timeout) || timeout <= 0)) {
    throw new Error('invalid Pi reply or output limit exceeded');
  }

  const provider = createFauxCore({ api: 'scripted', provider: 'openeasel' });
  let input;
  provider.setResponses([async context => {
    input = structuredClone(context);
    if (Buffer.byteLength(JSON.stringify(input)) > inputLimit) throw Error('native input exceeds reservation');
    if (respond) {
      let timer;
      try {
        const expiry = new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Pi callback expired')), Math.min(timeout, 30_000));
        });
        reply = await Promise.race([respond(structuredClone(input)), expiry]);
        if (!valid(reply)) throw Error('invalid Pi response');
      } finally { clearTimeout(timer); }
    }
    return fauxAssistantMessage(reply);
  }]);
  const agent = new Agent({
    initialState: {
      model: provider.getModel(),
      messages: history,
      systemPrompt: instructions,
      tools: tools.map(declaration),
    },
    streamFn: provider.streamSimple,
  });
  if (agent.state.systemPrompt !== instructions) throw new Error('Pi instructions changed');
  await agent.prompt(prompt);
  const messages = agent.state.messages;
  const last = messages.at(-1);
  const requests = provider.state.callCount;
  if (requests !== 1 || !input || last?.role !== 'assistant' || last.stopReason !== 'stop' ||
      last.content.length !== 1 || last.content[0].type !== 'text') {
    throw new Error('expected one completed Pi text response');
  }
  return { history: messages, input, text: last.content[0].text, requests };
}
