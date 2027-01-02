import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { craftAnchors, sourceElements } from '../atelier-engine/lib/craft-anchors.mjs';
import { readEvents } from '../atelier-engine/lib/events.mjs';
import { executeStep, runJob } from '../atelier-engine/lib/run.mjs';

const source = readFileSync(new URL('fixtures/engine-try/app-screen.tsx', import.meta.url), 'utf8');
const behaviours = readFileSync(new URL('fixtures/engine-try/behaviours.json', import.meta.url), 'utf8');
const sha = (text) => createHash('sha256').update(text).digest('hex');

function button(id) {
  return { id, what: 'Action button', purpose: 'Trigger action', role: 'button',
    states: [], parts: [], triggers: ['run-primary-action'] };
}

function frame(needs) {
  return { container: 'plain', arrangement: [{ region: 'main', needs: needs.map(({ id }) => id) }], needs };
}

// Replay fresh synthetic outputs at the actual Craft -> Match boundary. Neither model is called.
function replay(chain, needs) {
  const job = mkdtempSync(path.join(tmpdir(), 'craft-job-'));
  const origin = mkdtempSync(path.join(tmpdir(), 'craft-output-'));
  const recipe = new URL(`../atelier-engine/chains/${chain}.chain.json`, import.meta.url);
  const steps = JSON.parse(readFileSync(recipe, 'utf8')).steps.slice(0, 2);
  assert.deepEqual(steps.map(({ step }) => step), ['craft', 'match']);
  const snapshot = { chain, steps, commit: '9882cf29ac0bfa50688bfdaea4fbcc3a587e2b4a' };
  for (const dir of [job, origin]) writeFileSync(path.join(dir, 'chain.json'), JSON.stringify(snapshot));
  writeFileSync(path.join(job, 'job.json'), JSON.stringify({ chain }));
  writeFileSync(path.join(job, 'source-screen'), source);
  writeFileSync(path.join(job, 'behaviours.json'), behaviours);
  writeFileSync(path.join(origin, 'wireframe.json'), JSON.stringify(frame(needs)));
  const matches = needs.map(({ id }) => ({ need: id, match: 'controls.shared.button' }));
  writeFileSync(path.join(origin, 'match.json'), JSON.stringify({ matches }));
  const model = `replay:${origin}`;
  return { job, model, run: () => runJob(job, { model, catalogCheck() {} }) };
}

test('public source and behaviour inputs stay pinned independently', () => {
  assert.equal(sha(source), '141874bdedd8afc4ee714196f706f7080cd7d301eaf80f7209d97352d25f5f1d');
  assert.equal(sha(behaviours), '820cd07f4b3f2b5b165773d036288478aaeea7b20dbc19f24bf30e804442e2d9');
});

for (const chain of ['apply', 'apply-try']) {
  test(`${chain} reaches Match for the actual Run element`, () => {
    const { job, run } = replay(chain, [button('run')]);
    assert.equal(run().complete, true);
    assert.ok(existsSync(path.join(job, 'match.json')));
  });

  for (const ids of [['run', 'phantom-action'], ['phantom-action']]) {
    test(`${chain} rejects ${ids.join(' + ')} at Craft even with a valid trigger`, () => {
      const { job, run } = replay(chain, ids.map(button));
      assert.throws(run, /craft.*phantom-action/iu);
      const events = readEvents(job);
      assert.ok(events.some(e => e.node === 'craft' && e.kind === 'node.fail'));
      assert.ok(!events.some(e => e.node === 'match'));
      assert.ok(!existsSync(path.join(job, 'match.json')));
    });
  }
}

test('standalone Match also checks a replaced wireframe before dispatch', () => {
  const { job, model } = replay('apply', [button('run')]);
  executeStep('craft', job, { model });
  writeFileSync(path.join(job, 'wireframe.json'), JSON.stringify(frame([button('phantom-action')])));
  assert.throws(() => executeStep('match', job, { model }), /phantom-action/u);
  assert.ok(!existsSync(path.join(job, 'match.json')));
});

test('resuming Match checks the original source digest even when the element has not moved', () => {
  const { job, model, run } = replay('apply', [button('run')]);
  assert.throws(() => runJob(job, {
    model, catalogCheck() {},
    stepRunner({ row }) {
      if (row.step === 'match') throw new Error('intentional stop');
      return executeStep(row.step, job, { model });
    },
  }), /intentional stop/u);
  writeFileSync(path.join(job, 'source-screen'), source + '\n');
  assert.throws(run, /anchors changed/u);
  assert.ok(!existsSync(path.join(job, 'match.json')));
  writeFileSync(path.join(job, 'source-screen'), source);
  assert.equal(run().complete, true);
});

function receipt(job) {
  return readEvents(job).find(e => e.kind === 'node.exit' && e.node === 'craft').craft_anchors;
}

test('the legacy primary-action fixture and run bind to the same JSX across runs', () => {
  const original = replay('apply', [button('run')]);
  const legacy = replay('apply-try', [{ ...button('primary-action'),
    observedAs: { role: 'button', name: 'Run' } }]);
  original.run();
  legacy.run();
  const a = receipt(original.job);
  const b = receipt(legacy.job);
  assert.equal(a.file, 'source-screen');
  assert.equal(a.sha256, sha(source));
  assert.deepEqual(a.anchors, [{ need: 'run', triggers: ['run-primary-action'], start: 150, end: 200, tag: 'Button', part: null,
    role: 'button', name: 'Run', events: [{ prop: 'onClick', at: '5:18', handler: 'handlePrimaryAction' }], context: [] }]);
  assert.deepEqual(b, { ...a, anchors: [{ ...a.anchors[0], need: 'primary-action' }] });
});

test('a repeated label uses distinct source sites in source order, independent of need order', () => {
  const jsx = 'const view = <div>🚀<button>Run</button><button>Run</button></div>';
  const a = craftAnchors(jsx, frame([button('run-2'), button('run-1')]));
  const b = craftAnchors(jsx, frame([button('run-1'), button('run-2')]));
  assert.deepEqual(a, b);
  assert.deepEqual(a.anchors.map(e => [e.need, e.start, jsx.slice(e.start, e.end)]), [
    ['run-1', jsx.indexOf('<button>'), '<button>Run</button>'],
    ['run-2', jsx.lastIndexOf('<button>'), '<button>Run</button>'],
  ]);
  assert.throws(() => craftAnchors(jsx, frame([button('run')])), /anchor: run/u);
  assert.throws(() => craftAnchors(jsx, frame([button('run-3')])), /run-3/u);
  assert.throws(() => craftAnchors(source, frame([button('run'), button('primary-action')])), /primary-action/u);
});

test('observed static sibling groups retain every site and cannot absorb a different button', () => {
  const need = { ...button('copy-control'), observedAs: { role: 'button', name: 'Copy' } };
  const lines = [{ id: need.triggers[0], steps: [need.observedAs] }];
  const jsx = '<><button>Copy</button><button>Copy</button></>';
  const { anchors } = craftAnchors(jsx, frame([need]), { lines });
  assert.deepEqual(anchors.map(a => a.start), [jsx.indexOf('<button'), jsx.lastIndexOf('<button')]);
  assert.throws(() => craftAnchors(jsx.replace('<button>', '<button disabled>'), frame([need]), { lines }), /copy-control/u);
  assert.throws(() => craftAnchors(jsx, frame([need, button('copy-2')]), { lines }), /copy-2/u);
  assert.throws(() => craftAnchors(jsx, frame([{ ...need, id: 'phantom-control' }]), { lines }), /phantom-control/u);
});

test('passive text is not a widget and cannot compete with its enclosing button', () => {
  for (const jsx of ['<Badge>Run</Badge>', '<span onMouseEnter={hover}>Run</span>',
    '<input id="run" type="hidden" onChange={change}/>']) {
    assert.throws(() => craftAnchors(jsx, frame([button('run')])), /anchor: run/u);
  }
  const jsx = '<span>Run</span>';
  const need = { ...button('run'), triggers: ['none'] };
  assert.throws(() => craftAnchors(jsx, frame([need])), /anchor: run/u);
  assert.equal(craftAnchors(jsx, frame([{ ...need, role: 'visual' }])).anchors[0].tag, 'span');
  assert.equal(craftAnchors(`<button>${jsx}</button>`, frame([need])).anchors[0].tag, 'button');
});

test('only source evidence counts, even if prose and observedAs borrow the actual label', () => {
  for (const jsx of ['<button>Run{1}</button>', '<button aria-label={x ? "Quit" : "No"}>Run</button>']) {
    assert.throws(() => craftAnchors(jsx, frame([{ ...button('run'),
      observedAs: { name: 'Run' } }])), /anchor: run/u);
  }
  const injected = source + '\n// <Button>Phantom action</Button>\nconst unused = "Phantom action"';
  for (const need of [
    { ...button('phantom-action'), what: 'Run', purpose: 'Run', observedAs: { role: 'button', name: 'Run' } },
    { ...button('done'), observedAs: { role: 'button', name: 'Done' } },
    { ...button('run'), observedAs: { role: 'button', name: 'Done' } },
    { ...button('run'), role: 'link' },
  ]) {
    assert.throws(() => craftAnchors(injected, frame([need]), JSON.parse(behaviours)), new RegExp(need.id));
  }
});

test('trigger locations narrow a true match and uncovered claims cannot erase a declared action', () => {
  for (const triggers of [[], ['none'], ['fake']]) {
    assert.throws(() => craftAnchors(source, frame([{ ...button('run'), triggers }]), JSON.parse(behaviours)),
      /omitted.*onClick/u);
  }
  const jsx = '<><button onClick={a}>Go</button><button onClick={b}>Go</button></>';
  const at = `1:${jsx.lastIndexOf('onClick') + 1}`;
  const list = { lines: [{ id: 'run-primary-action', covers: [{ prop: 'onClick', at }] }] };
  const { anchors } = craftAnchors(jsx, frame([button('go')]), list);
  assert.equal(anchors[0].start, jsx.lastIndexOf('<button'));
  assert.throws(() => craftAnchors(jsx, frame([button('a')]), list), /anchor: a/u);
  assert.throws(() => craftAnchors(jsx, frame([{ ...button('a'), triggers: ['none'] }]), list), /omitted.*onClick/u);
});

test('a conditional repeated template retains context without pretending to count rendered rows', () => {
  const jsx = 'const rows = ready && items.map(x => <button data-part="pin" aria-label={"Pin item"} />)';
  const { anchors } = craftAnchors(jsx, frame([{ ...button('pin'), observedAs: { part: 'pin' } }]));
  assert.deepEqual(anchors[0].context.map(c => c.kind), ['conditional', 'repeat']);
  assert.equal(anchors[0].name, 'Pin item');
  assert.equal(anchors[0].part, 'pin');
});

test('source inventory counts lexical sites once and preserves explicit spread coordinates', () => {
  const jsx = 'const v = <>🚀<header data-part="bar" icon={<Mark />} {...handlers}>' +
    '{ready && items.map(item => <span>{item}</span>)}</header></>';
  const at = '1:' + (jsx.indexOf('{...') + 1);
  const bar = { ...button('bar'), role: 'visual', triggers: ['drag'] };
  const line = { id: 'drag', handler: 'spread', covers: [{ prop: '{...}', at }] };
  const receipt = craftAnchors(jsx, frame([bar]), { lines: [line] });
  const { inventory } = receipt;
  assert.deepEqual(inventory, sourceElements(jsx));
  assert.deepEqual(inventory.map(e => [e.tag, e.container]), [
    ['header', null], ['Mark', jsx.indexOf('<header')], ['span', jsx.indexOf('<header')],
  ]);
  assert.deepEqual(inventory[2].context.map(c => c.kind), ['conditional', 'repeat']);
  assert.deepEqual(inventory[0].events, []);
  const spread = inventory[0].attributes.at(-1);
  assert.equal(jsx.slice(spread.start, spread.end), '{...handlers}');
  assert.equal(spread.at, at);
  assert.throws(() => craftAnchors(jsx, frame([{ ...bar, triggers: [] }]), { lines: [line] }), /omitted/);
  assert.throws(() => craftAnchors(jsx, frame([bar]), { lines: [line, line] }), /duplicate/);
  assert.throws(() => craftAnchors(' ' + jsx, frame([bar]), { lines: [line] }), /stale/);
  assert.deepEqual(sourceElements('const value = <T> input', 'value.ts'), []);
});

test('a tied action needs a source binding even without explicit covers', () => {
  const jsx = '<><button onClick={run}>Run</button><button>Other</button></>';
  const list = JSON.parse(behaviours);
  const line = list.lines[0];
  delete line.covers;
  line.handler = 'run';
  const run = button('run');
  const other = { ...button('other'), triggers: ['none'] };
  const { inventory } = craftAnchors(jsx, frame([run]), list);
  assert.deepEqual(inventory, craftAnchors(jsx, frame([run, other]), list).inventory);
  assert.throws(() => craftAnchors(jsx, frame([other]), list), /omitted.*onClick/);
  assert.throws(() => craftAnchors(jsx, frame([button('other')]), list), /omitted.*onClick/);
  // The same scenario may also assert a sibling with no action.
  assert.deepEqual(inventory, craftAnchors(jsx, frame([run, button('other')]), list).inventory);
});

test('a loop has one anchor, even if Craft names only its first numbered copy', () => {
  const jsx = 'items.map(item => <button data-part="flow" aria-label={item.label} />)';
  assert.throws(() => craftAnchors(jsx, frame([button('flow-1'), button('flow-2')])), /flow-1.*flow-2/u);
  assert.throws(() => craftAnchors(jsx, frame([button('flow-1')])), /flow-1/u);
  assert.equal(craftAnchors(jsx, frame([button('flow')])).anchors[0].tag, 'button');
});

test('Craft grounds within owners in JSX and inside children in an owning need', () => {
  const jsx = '<nav aria-label="Flows">{items.map(item => <button data-part="flow"><svg/></button>)}</nav>';
  const owner = { ...button('flow'), observedAs: { role: 'button', within: { role: 'navigation', name: 'Flows' } } };
  const child = { ...button('svg'), role: 'visual', observedAs: { tag: 'svg', inside: 'flow' } };
  assert.deepEqual(craftAnchors(jsx, frame([child, owner])).anchors.map(a => a.need), ['flow', 'svg']);
  assert.throws(() => craftAnchors(jsx, frame([{ ...owner, observedAs: {
    ...owner.observedAs, within: { role: 'navigation', name: 'Elsewhere' },
  } }])), /flow.*Elsewhere/u);
  assert.throws(() => craftAnchors(jsx, frame([child])), /svg.*inside.*flow/u);
  assert.throws(() => craftAnchors(jsx, frame([child, button('flow')])), /svg.*inside.*flow.*within/u);
});
