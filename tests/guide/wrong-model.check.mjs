// S2 review (PR #195): the live guide worker refuses a reply from any model but
// the pinned one, and gap repair shows that refusal as the visible flag. The
// OpenRouter model is replaced by a scripted Pydantic AI FunctionModel, so no
// live call is made; the key is a dummy.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { GUIDE_MODEL, createLiveGuide } from '../../atelier-engine/adapters/guide-pydantic.mjs';
import { runGapRepair } from '../../scripts/gap-repair.mjs';

const venv = fileURLToPath(new URL('../../.venv/bin/python', import.meta.url));
const python = process.env.GUIDE_PYTHON ?? (existsSync(venv) ? venv : 'python3');
const worker = fileURLToPath(new URL('../../atelier-engine/adapters/guide-runtime/pydantic_turn.py', import.meta.url));

// Runs the real worker's --live path with OpenRouterModel replaced by a scripted
// model that answers under the given model name.
const driver = (modelName) => `
import runpy, sys
import pydantic_ai.models.openrouter as openrouter
from pydantic_ai.messages import ModelResponse, ToolCallPart
from pydantic_ai.models.function import FunctionModel

def reply(messages, info):
    tool = info.output_tools[0]
    gap = __import__("json").loads(messages[0].parts[-1].content)["gaps"][0]
    return ModelResponse(parts=[ToolCallPart(tool.name, {"proposals": [{"gap": gap["gap"], "owner": "overlays.shared.sheet",
        "part": gap["part"], "bindings": [{"ingredient": 0, "role": "sheet-corner"}]}]})])

openrouter.OpenRouterModel = lambda *args, **kwargs: FunctionModel(reply, model_name=${JSON.stringify(modelName)})
worker = sys.argv[1]
sys.argv = [worker, "--live"]
runpy.run_path(worker, run_name="__main__")
`;

const at = '2026-12-15T12:00:00Z';
const canon = (type, value) => ({ $type: type, $value: value, $extensions: { 'app.caelos': { lifecycle: 'promoted', status: 'canon' } } });
const hosts = { colour: 'primitives.shared.surface', radius: 'primitives.shared.surface', shadow: 'primitives.shared.surface',
  type: null, spacing: null, motion: null, icon: 'primitives.shared.surface' };

function checkout() {
  const root = mkdtempSync(join(tmpdir(), 'guide-wrong-model-'));
  mkdirSync(join(root, 'token_catalog'));
  const tiers = {
    '00-foundations.tokens.json': { base: { radius: { md: canon('dimension', { value: 12, unit: 'px' }) } } },
    '01-primitives.tokens.json': { primitives: { shared: {
      surface: { $extensions: { 'app.caelos': { lifecycle: 'promoted', status: 'canon', kind: 'surface' } } },
    } } },
  };
  for (const [file, value] of Object.entries(tiers)) writeFileSync(join(root, 'token_catalog', file), JSON.stringify(value, null, 2) + '\n');
  return root;
}

const occurrence = 'css:components/chat/sheet.module.css:0:40';
const records = {
  scopes: { scopes: [{ frame: { platform: 'mobile', declarations: [
    { occurrence, property: 'border-radius', value: 'var(--base-radius-md)', raw: 'border-radius: var(--base-radius-md)' },
  ] } }] },
  predictions: [{ results: [{ occurrence, assignment: {
    component: 'Sheet', target: 'dialog', role: 'shape', property: 'border-radius', platform: 'mobile', aliases: [],
  } }] }],
};

async function repair(modelName) {
  const out = mkdtempSync(join(tmpdir(), 'guide-wrong-model-run-'));
  const guide = createLiveGuide({
    command: python, args: ['-I', '-B', '-c', driver(modelName), worker], timeout: 60_000,
    env: { OPENROUTER_API_KEY: 'fixture-not-a-key' },
  });
  const run = await runGapRepair({ checkout: checkout(), records, hosts, guide, out, now: at });
  const flagFile = join(out, 'GUIDE_FLAG.json');
  return { run, flag: existsSync(flagFile) ? JSON.parse(readFileSync(flagFile, 'utf8')) : null };
}

test('control: a reply from the pinned model is used, so the scripted model path works', async () => {
  const { run, flag } = await repair(GUIDE_MODEL);
  assert.equal(flag, null);
  assert.equal(run.signoff.gaps[0].proposedBy, GUIDE_MODEL);
  assert.equal(run.signoff.gaps[0].bindings[0].role, 'primitives.shared.surface.sheet.sheet-corner');
});

test('a reply naming another model is refused by the worker and shown as the visible flag', async () => {
  const { run, flag } = await repair('qwen/qwen3-max');
  assert.deepEqual([flag?.flag, flag?.model, flag?.detail],
    ['guide-unavailable', GUIDE_MODEL, 'RuntimeError model mismatch: qwen/qwen3-max']);
  assert.equal(run.signoff.gaps[0].proposedBy, 'engine-fallback');
  assert.equal(run.signoff.flags[0].flag, 'guide-unavailable');
});
