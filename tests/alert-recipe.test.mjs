// Version A, in dark mode. The preview host and button behaviour remain outside this recipe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const catalog = Object.assign({}, ...[
  '00-foundations', '00-semantic.dark', '01-primitives', '02-controls', '03-overlays',
].map(name => JSON.parse(readFileSync(new URL('../token_catalog/' + name + '.tokens.json', import.meta.url)))));
const entry = path => path.split('.').reduce((o, key) => o?.[key], catalog);
const record = path => entry(path).$extensions['app.caelos'];
const alert = record('overlays.shared.alert');
const { common, permission, question } = alert.contents;

function resolve(path) {
  const token = entry(path.replace(/^\{|\}$/g, ''));
  assert.ok(token && '$value' in token, path);
  const value = token.$value;
  if (typeof value === 'string' && value.startsWith('{')) return resolve(value);
  return value.hex ?? (value.unit ? value.value + value.unit : value);
}

test('Alert covers only the two approved members and declares the owners of all dark references', () => {
  assert.equal(alert.integration, 'bound');
  assert.equal(alert.status, 'draft');
  assert.equal(alert.kind, 'alert');
  assert.deepEqual(alert.variants.member, ['permission', 'question']);
  assert.deepEqual(alert.modes, ['dark']);
  assert.ok(!alert.slots.includes('stage'));
  assert.deepEqual(Object.keys(alert.contents).sort(), ['common', 'permission', 'question']);
  function check(node) {
    if (typeof node === 'object') return Object.values(node).forEach(check);
    if (typeof node !== 'string' || !node.includes('.')) return;
    const target = entry(node);
    assert.ok(target, node);
    if (node.startsWith('overlays.shared.alert.')) return resolve(node);
    const owner = node.startsWith('base.') ? node : node.split('.').slice(0, 3).join('.');
    assert.ok(alert.madeOf.includes(owner), node);
    if ('$value' in target) resolve(node);
  }
  check(alert.contents);
  assert.equal(common.buttons, 'controls.shared.button');
  assert.equal(alert.evidence.hostLayout.row, 99);
  assert.deepEqual(alert.evidence.goldInk.rows, [52, 75]);
  assert.match(alert.evidence.goldInk.palette, /peach-gold-ink/u);
});

test('both members use the neutral hairline and the complete Elevated shadow', () => {
  assert.equal(common.root.edge.color, 'primitives.shared.surface.hairline.color');
  assert.equal(resolve(common.root.edge.alpha), 0.07);
  for (const member of [permission, question]) {
    assert.equal(member.layer, 'elevated');
    assert.equal(member.shadow, 'primitives.shared.surface.shadow.elevated');
    for (const lobe of ['wide', 'close']) {
      for (const part of ['offset-y', 'blur', 'opacity']) resolve(member.shadow + '.' + lobe + '-' + part);
    }
  }
  assert.equal(question.material, 'glass');
  assert.equal(question.texture, 'primitives.shared.glass');
  assert.equal(resolve(question.texture + '.saturation'), 1.25);
  assert.equal(resolve(question.texture + '.blur'), '19px');
  assert.equal(question.tone, 'none');
  assert.ok(!question.glow);
});

test('permission keeps the progress wash, centred glow and independently approved kicker ink', () => {
  assert.equal(permission.material, 'tonal');
  assert.equal(permission.tone, 'progress');
  assert.equal(entry(permission.fill.color).$value, '{sys.color.peach-gold}');
  assert.equal(entry(permission.kicker.ink).$value, '{sys.color.peach-gold-ink}');
  assert.equal(resolve(permission.kicker.ink), '#F1D3AD');
  assert.equal(resolve(permission.kicker.alpha), 0.9);
  assert.equal(resolve(permission.fill.mixAlpha), 0.05);
  assert.equal(resolve(permission.fill.washAlpha), 36 / 255);
  assert.equal(permission.glow.color, permission.fill.color);
  assert.equal(resolve(permission.glow.alpha), 59 / 255);
  assert.equal(permission.glow.offset, 'center');
  assert.equal(resolve(permission.glow.blur), '18px');
});

test('the title and kicker retain ratios while question leading stays a fixed dimension', () => {
  assert.deepEqual([common.title.size, common.title.weight, common.title.lineHeight].map(resolve), ['15px', 550, 1.45]);
  assert.deepEqual([common.kicker.size, common.kicker.lineHeight].map(resolve), ['11px', 1.5]);
  assert.deepEqual([question.text.size, question.text.lineHeight, question.text.weight].map(resolve), ['13px', '19.5px', 500]);
  assert.equal(resolve(permission.lede.size), '13px');
  assert.equal(resolve(permission.command.size), '12px');
  assert.equal(resolve(permission.command.family), 'Caelum Mono');
  assert.equal(resolve(permission.shortcut.size), '11px');
  assert.equal(resolve(permission.shortcut.opacity), 0.7);
  assert.equal(permission.shortcut.narrow, 'hidden');
});

test('the shared answer layout owns the restored auto height and selected ink', () => {
  const { owner, layout } = question.choices.answer;
  assert.equal(owner, common.buttons);
  const answer = record(owner)[layout];
  assert.equal(answer.variant, 'tonal');
  assert.equal(answer.geometry.height, 'auto');
  assert.equal(answer.geometry.wrap, 'normal');
  assert.equal(resolve(answer.geometry.minimumHeight), '36px');
  assert.equal(resolve(answer.geometry.paddingBlock), '8px');
  assert.equal(resolve(answer.geometry.paddingInlineStart), '24px');
  assert.equal(resolve(answer.selectedInk), resolve(question.text.ink));
  assert.deepEqual(alert.evidence.reactivated, { answerHeight: 17, selectedAnswerInk: 25 });
});
