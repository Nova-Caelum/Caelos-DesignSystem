// Daniel's number rule (atelier-engine/number-rule/rule.mjs): one typed number in, one decision out.
// The tokens, fields and shapes are made up here, so that each limit is a round number. Only the last test reads the repository.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { parseYaml } from '../atelier-engine/lib/recipe-data.mjs';
import { decide, groupsOf } from '../atelier-engine/number-rule/rule.mjs';
import { readJobs } from '../atelier-engine/number-rule/worker.mjs';

const jobs = readJobs();
const field = (properties, takes) => ({ properties, takes });
const scopes = { scopes: [
  field(['width', 'max-height'], ['base.size', 'base.space', 'base.ratio']), field(['gap', 'padding'], ['base.space']),
  field(['font-size'], ['base.type.size']), field(['font-weight'], ['base.type.weight']), field(['line-height'], ['base.type.line']),
  field(['letter-spacing'], ['base.type.tracking']), field(['word-spacing'], ['base.type.word-spacing']), field(['opacity'], ['base.opacity']),
  field(['z-index'], ['base.stack']), field(['border-radius'], ['base.radius']), field(['border-width'], ['base.border']),
  field(['transition-duration'], ['base.motion.duration']), field(['color'], ['base.color', 'color-mix()']), field(['box-shadow'], ['base.blur', 'base.space']),
] };
const shapes = { shapes: {
  'sides-2': { slots: { block: ['base.space'], inline: ['base.space'] }, fields: ['padding'] },
  'share-of-box': { slots: { share: ['base.ratio'] }, fields: ['width', 'max-height'] },
  sum: { slots: { first: ['base.size', 'base.space'] }, fields: ['width'] },
  tint: { slots: { colour: ['base.color'], strength: ['base.opacity'] }, fields: ['color'] },
  wash: { slots: { angle: ['base.angle'], 'end-at': ['base.position'] }, fields: ['background-image'] },
  'glass-blur': { slots: { overlap: ['host'] }, fields: ['backdrop-filter'] },
  shadow: { slots: { x: ['base.space'] }, fields: ['box-shadow'] },
} };

const px = (value) => ({ value, unit: 'px' });
const ms = (value) => ({ value, unit: 'ms' });
const made = ($value, platform = 'shared', status = 'canon', lifecycle = status === 'draft' ? 'draft' : 'promoted') => (
  { $value, $extensions: { 'app.caelos': { status, lifecycle, ...(platform && { platform }) } } });
// One decision: `base` holds the tokens, and `log` the lines of the log.
const rule = (typed, place, platform, base, { log = [], data = jobs, ...more } = {}) => (
  decide({ typed, place, platform, ...more }, { jobs: data, scopes, shapes, foundations: { base }, log }));
// The parts of a decision that a test names.
const is = (found, wanted) => assert.deepEqual(Object.fromEntries(Object.keys(wanted).map((key) => [key, found[key]])), wanted);
const stops = (typed, place, reason, base = {}) => is(rule(typed, place, 'shared', base), { decision: 'stop', reason, token: null, nearest: null, distance: null, from: null });

test('up to and with 10% links, up to and with 25% adds, and further away is a draft', () => {
  const size = (number) => ({ size: { a: made(px(number)) } });
  is(rule('100px', 'width', 'desktop', size(100)), { decision: 'link', reason: null, token: 'base.size.a', nearest: 'base.size.a', distance: 0, from: null });
  is(rule('100px', 'width', 'desktop', size(90)), { decision: 'link', token: 'base.size.a', distance: 10 });
  is(rule('100px', 'width', 'desktop', size(110)), { decision: 'link', token: 'base.size.a', distance: 10 });
  is(rule('100px', 'width', 'desktop', size(89.999)), { decision: 'add', reason: null, token: 'base.size.px-100', nearest: 'base.size.a', distance: 10.001, from: null, number: 100, unit: 'px' });
  is(rule('100px', 'width', 'desktop', size(75)), { decision: 'add', distance: 25 });
  is(rule('100px', 'width', 'desktop', size(74.999)), { decision: 'draft', reason: null, token: 'base.size.px-100', nearest: 'base.size.a', distance: 25.001 });
  // The distance is a share of the number on the card, not of the token.
  is(rule('111px', 'width', 'desktop', size(100)), { decision: 'link' });
  is(rule('90px', 'width', 'desktop', size(100)), { decision: 'add' });
  is(rule('16px', 'border-radius', 'desktop', { radius: { md: made(px(12)), xl: made(px(18.23)) } }), { decision: 'add', token: 'base.radius.px-16', nearest: 'base.radius.xl', distance: 13.9375 });
  is(rule('100px', 'width', 'desktop', {}), { decision: 'draft', token: 'base.size.px-100', nearest: null, distance: null });
});

test('a typed 0 goes to a token that is 0 and to no other', () => {
  const space = { 'px-0': made(px(0)), 'px-1': made(px(1)) };
  for (const typed of ['0', '0px', '0.0', '-0', '-0px']) is(rule(typed, 'gap', 'desktop', { space }), { decision: 'link', token: 'base.space.px-0', distance: 0 });
  // The approved zero of the second group goes before the draft of the first.
  is(rule('0', 'width', 'mobile', { size: { 'px-0': made(px(0), 'mobile', 'draft') }, space }), { decision: 'link', token: 'base.space.px-0' });
  is(rule('0', 'border-radius', 'shared', { radius: { 'px-0': made(px(0), 'mobile', 'draft') } }), { decision: 'wait', token: 'base.radius.px-0' });
  is(rule('0', 'gap', 'desktop', { space: { 'px-1': made(px(1)) } }), { decision: 'draft', token: 'base.space.px-0', nearest: null, distance: null });
  is(rule('0', 'transition-duration', 'desktop', { motion: { duration: { 'ms-0': made(ms(0)) } } }), { decision: 'link', token: 'base.motion.duration.ms-0' });
  is(rule('0px', 'gap', 'desktop', { space: { 'px-1': made(px(1)) } }), { decision: 'draft', nearest: null });
  is(rule('0%', 'opacity', 'desktop', { opacity: { none: made(0) } }), { decision: 'link', token: 'base.opacity.none' });
  // A 0 with no unit is zero in every unit, so it looks in every group of the place and never stops for its unit.
  is(rule('0', 'width', 'desktop', { ratio: { none: made(0) } }), { decision: 'link', token: 'base.ratio.none' });
  is(rule('0', 'line-height', 'desktop', { type: { line: { none: made(0) } } }), { decision: 'link', token: 'base.type.line.none' });
  is(rule('0', 'line-height', 'desktop', {}), { decision: 'draft', token: 'base.type.line.px-0', number: 0, unit: 'px' });
  is(rule('0', 'letter-spacing', 'desktop', { type: { tracking: { none: made(0) } } }), { decision: 'link', token: 'base.type.tracking.none' });
  // A small number is not a zero.
  is(rule('1px', 'gap', 'desktop', { space: { 'px-0': made(px(0)) } }), { decision: 'draft', nearest: 'base.space.px-0', distance: 100 });
});

test('of two tokens that are as near, a text takes the larger one and everything else the smaller one', () => {
  const two = { small: made(px(16)), large: made(px(18)) };
  is(rule('17px', 'gap', 'desktop', { space: two }), { decision: 'link', token: 'base.space.small' });
  is(rule('17px', 'font-size', 'desktop', { type: { size: two } }), { decision: 'link', token: 'base.type.size.large' });
  // Also where the nearest token only decides between a new token and a draft.
  const far = { small: made(px(80)), large: made(px(120)) };
  is(rule('100px', 'gap', 'desktop', { space: far }), { decision: 'add', nearest: 'base.space.small', distance: 20 });
  is(rule('100px', 'font-size', 'desktop', { type: { size: far } }), { decision: 'add', nearest: 'base.type.size.large', distance: 20 });
});

test('the same number in two tokens: the one that serves the card, then the first group, then the order of the file', () => {
  const near = (size, space, platform = 'desktop') => rule('20px', 'width', platform, { space, size }).token;
  assert.equal(near({ a: made(px(20), 'desktop') }, { b: made(px(20)) }), 'base.size.a');
  assert.equal(near({ a: made(px(20), 'desktop') }, { b: made(px(20)) }, 'shared'), 'base.space.b');
  assert.equal(near({ a: made(px(20), 'mobile') }, { b: made(px(20), 'desktop') }), 'base.space.b');
  assert.equal(near({ a: made(px(20), 'mobile') }, { b: made(px(20), 'desktop') }, 'shared'), 'base.size.a');
  assert.equal(near({ a: made(px(20)) }, { b: made(px(20)) }), 'base.size.a');
  assert.equal(near({ a: made(px(20)), b: made(px(20)) }, {}), 'base.size.a');
});

test('all groups of the place count, and a new token goes into the first one that may get it', () => {
  const base = { size: { 'px-32': made(px(32)) }, space: { 'px-30': made(px(30)), 'px-9': made(px(9)) } };
  is(rule('31px', 'width', 'desktop', base), { decision: 'link', token: 'base.space.px-30' });
  is(rule('9.5px', 'width', 'desktop', base), { decision: 'link', token: 'base.space.px-9' });
  is(rule('11px', 'width', 'desktop', base), { decision: 'add', token: 'base.size.px-11', nearest: 'base.space.px-9' });
  is(rule('19.5px', 'width.first', 'desktop', base), { decision: 'draft', token: 'base.size.px-19-5' });
  const closed = structuredClone(jobs);
  closed.groups.find(({ group }) => group === 'base.size').add = false;
  is(rule('11px', 'width', 'desktop', base, { data: closed }), { decision: 'add', token: 'base.space.px-11' });
});

test('each number that the rule does not place has its reason, and the first reason counts', () => {
  for (const typed of ['8px 12px', 'calc(8px + 12px)', '[8px, 12px]', 'linear-gradient(90deg, red, blue)', '1px solid red']) stops(typed, 'padding', 'needs-shape');
  stops('50%', 'width', 'needs-shape');
  stops('0 1px 2px red', 'box-shadow', 'needs-shape');
  stops('2px', 'box-shadow', 'shadow');
  stops('-2px', 'box-shadow.x', 'shadow');
  stops('0', 'text-shadow', 'shadow');
  stops('-8px', 'gap', 'negative', { space: { 'px-8': made(px(8)) } });
  stops('-1', 'z-index', 'negative', { stack: { below: made(-1) } });
  stops('-1rem', 'gap', 'negative');
  for (const typed of ['1rem', '1em', '5vw', '5vh', '12pt', '1fr', '0rem', '12', '5%']) stops(typed, 'gap', 'unit');
  for (const [typed, place] of [['13', 'font-size'], ['1.5em', 'line-height'], ['0.02', 'letter-spacing'], ['1', 'width'], ['135', 'background-image.angle'], ['200', 'transition-duration']]) stops(typed, place, 'unit');
  // A place that takes no number has no group. A number with a unit stops at its unit there, because that reason is looked at first.
  for (const place of ['flex-grow', 'color', 'color.colour', 'backdrop-filter.overlap', 'gap.block', 'order', 'needs-from-host.text-size']) {
    for (const typed of ['3', '0.5', '0']) stops(typed, place, 'no-job');
    for (const typed of ['3px', '2rem', '0px', '5%']) stops(typed, place, 'unit');
  }
});

test('a unit is changed only where the look stays the same', () => {
  is(rule('0.18s', 'transition-duration', 'desktop', { motion: { duration: { 'ms-180': made(ms(180)) } } }), { decision: 'link', token: 'base.motion.duration.ms-180', distance: 0 });
  is(rule('0.18s', 'transition-duration', 'desktop', {}), { decision: 'draft', token: 'base.motion.duration.ms-180', number: 180, unit: 'ms' });
  is(rule('23%', 'opacity', 'desktop', { opacity: { a: made(0.23) } }), { decision: 'link', token: 'base.opacity.a', distance: 0 });
  // 57 * 0.01 is 0.5700000000000001 for a computer, and 0.57 is what the name and the token have to say.
  is(rule('57%', 'opacity', 'desktop', {}), { decision: 'draft', token: 'base.opacity.fraction-0-57', number: 0.57, unit: 'none' });
  is(rule('23.137254901960785%', 'opacity', 'desktop', { opacity: { a: made(0.23137254901960785) } }), { decision: 'link', distance: 0 });
  is(rule('50%', 'width.share', 'desktop', { ratio: { half: made(0.5) } }), { decision: 'link', token: 'base.ratio.half' });
  is(rule('72%', 'background-image.end-at', 'desktop', { position: { a: made(0.72) } }), { decision: 'link', token: 'base.position.a' });
  is(rule('135deg', 'background-image.angle', 'desktop', { angle: { a: made(135) } }), { decision: 'link', token: 'base.angle.a' });
  is(rule('0.02em', 'letter-spacing', 'desktop', { type: { tracking: { ui: made(0.019) } } }), { decision: 'link', token: 'base.type.tracking.ui', distance: 5 });
  is(rule('1e2px', 'gap', 'desktop', { space: { a: made(px(100)) } }), { decision: 'link', token: 'base.space.a', distance: 0 });
  is(rule('13PX', 'font-size', 'desktop', { type: { size: { a: made(px(13)) } } }), { decision: 'link', token: 'base.type.size.a' });
  // One group with two kinds of numbers: a line height in px is not measured from a factor.
  const line = { type: { line: { 'px-20': made(px(20)), 'ratio-1-5': made(1.5) } } };
  is(rule('1.6', 'line-height', 'desktop', line), { decision: 'link', token: 'base.type.line.ratio-1-5' });
  is(rule('1.5px', 'line-height', 'desktop', line), { decision: 'draft', token: 'base.type.line.px-1-5', nearest: 'base.type.line.px-20' });
  is(rule('1.8', 'line-height', 'desktop', line), { decision: 'add', token: 'base.type.line.ratio-1-8' });
  is(rule('24px', 'line-height', 'desktop', line), { decision: 'add', token: 'base.type.line.px-24', nearest: 'base.type.line.px-20' });
});

test('a card for both platforms is measured from the tokens of every platform', () => {
  const size = { 'px-192': made(px(192), 'desktop'), 'px-54': made(px(54)) };
  is(rule('190px', 'width', 'shared', { size }), { decision: 'open', token: 'base.size.px-192', nearest: 'base.size.px-192', distance: 1.052631579, from: 'desktop' });
  // The nearest decides, also when a shared token is within 10% too.
  is(rule('13.2px', 'font-size', 'shared', { type: { size: { 'px-12': made(px(12)), 'px-13': made(px(13), 'desktop') } } }), { decision: 'open', token: 'base.type.size.px-13' });
  is(rule('230px', 'width', 'shared', { size }), { decision: 'add', token: 'base.size.px-230', nearest: 'base.size.px-192' });
});

test('a card for one platform takes a token of the other platform only for exactly the same number', () => {
  const line = (more) => ({ type: { line: { 'ratio-1-5': made(1.5, 'desktop'), ...more } } });
  is(rule('1.5', 'line-height', 'mobile', line()), { decision: 'open', token: 'base.type.line.ratio-1-5', distance: 0, from: 'desktop' });
  is(rule('1.51', 'line-height', 'mobile', line()), { decision: 'draft', token: 'base.type.line.ratio-1-51', nearest: null });
  // Its own tokens within 10% go first, and the other platform does not count for the 25%.
  is(rule('1.5', 'line-height', 'mobile', line({ own: made(1.6) })), { decision: 'link', token: 'base.type.line.own' });
  is(rule('1.7', 'line-height', 'mobile', line({ own: made(2.05) })), { decision: 'add', nearest: 'base.type.line.own' });
});

test('a number near a token that waits, waits too', () => {
  const opacity = { 'fraction-0-396': made(0.396), 'fraction-0-34': made(0.34, 'mobile', 'draft') };
  is(rule('0.35', 'opacity', 'mobile', { opacity }), { decision: 'wait', reason: null, token: 'base.opacity.fraction-0-34', nearest: 'base.opacity.fraction-0-34', distance: 2.857142857, from: null });
  is(rule('0.34', 'opacity', 'desktop', { opacity }), { decision: 'wait', token: 'base.opacity.fraction-0-34' });
  is(rule('0.35', 'opacity', 'desktop', { opacity }), { decision: 'add', nearest: 'base.opacity.fraction-0-396' });
  // An approved token within 10% goes before a draft that is nearer.
  is(rule('0.35', 'opacity', 'mobile', { opacity: { ...opacity, near: made(0.32) } }), { decision: 'link', token: 'base.opacity.near' });
  // Canon with the lifecycle draft is not approved.
  is(rule('8px', 'gap', 'desktop', { space: { a: made(px(8), 'shared', 'canon', 'draft') } }), { decision: 'wait' });
});

test('an opened token counts for its old platform until his yes is in the log', () => {
  const base = { type: { size: { 'px-13': made(px(13), 'shared') } } };
  const open = { token: 'base.type.size.px-13', decision: 'open', from: 'desktop' };
  const approve = { token: 'base.type.size.px-13', decision: 'approve' };
  is(rule('13px', 'font-size', 'desktop', base, { log: [open] }), { decision: 'link', from: null });
  is(rule('13px', 'font-size', 'shared', base, { log: [open] }), { decision: 'open', from: 'desktop' });
  is(rule('13.5px', 'font-size', 'mobile', base, { log: [open] }), { decision: 'draft', nearest: null });
  is(rule('13px', 'font-size', 'shared', base, { log: [open, approve] }), { decision: 'link', from: null });
  is(rule('13px', 'font-size', 'shared', base, { log: [approve, open] }), { decision: 'open' });
});

test('a token with no platform stops the number, and it is named', () => {
  const space = (more) => ({ space: { 'px-7': made(px(7), null), ...more } });
  for (const platform of ['desktop', 'shared']) {
    is(rule('7px', 'gap', platform, space()), { decision: 'stop', reason: 'blank-platform', token: 'base.space.px-7', nearest: 'base.space.px-7', distance: 0 });
    is(rule('7.2px', 'gap', platform, space()), { decision: 'stop', reason: 'blank-platform', token: 'base.space.px-7' });
  }
  is(rule('7px', 'gap', 'desktop', space({ own: made(px(7.5)) })), { decision: 'link', token: 'base.space.own' });
  // Nobody knows whom it serves, so no new token is measured from it.
  is(rule('8px', 'gap', 'shared', space()), { decision: 'draft', nearest: null });
  is(rule('8px', 'gap', 'desktop', { space: { $extensions: { 'app.caelos': { platform: 'desktop' } }, a: made(px(8), null) } }), { decision: 'link' }, 'the group says it');
});

test('a token that the rule added is linked, and nothing is measured from it before his yes', () => {
  const base = { size: { 'px-54': made(px(54)), 'px-70': made(px(70)) } };
  const line = (decision) => ({ token: 'base.size.px-70', decision, from: decision === 'open' ? 'desktop' : null });
  is(rule('72px', 'width', 'desktop', base, { log: [line('add')] }), { decision: 'link', token: 'base.size.px-70' });
  is(rule('90px', 'width', 'desktop', base, { log: [line('add')] }), { decision: 'draft', nearest: 'base.size.px-54', distance: 40 });
  is(rule('90px', 'width', 'desktop', base, { log: [line('add'), line('approve')] }), { decision: 'add', nearest: 'base.size.px-70' });
  // Opened after it was added: still no yes.
  is(rule('90px', 'width', 'desktop', base, { log: [line('add'), line('open')] }), { decision: 'draft', nearest: 'base.size.px-54' });
});

test('a group with words for names links within 10% and gets no new token', () => {
  const base = { type: { weight: { medium: made(500) }, tracking: { ui: made(0.019) }, 'word-spacing': { ui: made(0.055) } }, stack: { menu: made(40) } };
  is(rule('505', 'font-weight', 'desktop', base), { decision: 'link', token: 'base.type.weight.medium' });
  is(rule('41', 'z-index', 'desktop', base), { decision: 'link', token: 'base.stack.menu' });
  for (const [typed, place] of [['700', 'font-weight'], ['99', 'z-index'], ['0', 'z-index'], ['0.05em', 'letter-spacing'], ['0.07em', 'word-spacing']]) stops(typed, place, 'named-group', base);
});

test('a changed line of jobs.yaml changes the decision', () => {
  const base = { size: { a: made(px(88)) }, type: { weight: { medium: made(500) } } };
  const changed = (edit) => { const data = structuredClone(jobs); edit(data); return data; };
  const entry = (data, name) => data.groups.find(({ group }) => group === name);
  is(rule('100px', 'width', 'desktop', base), { decision: 'add' });
  is(rule('100px', 'width', 'desktop', base, { data: changed((data) => { data.link = 12; }) }), { decision: 'link' });
  is(rule('100px', 'width', 'desktop', base, { data: changed((data) => { data.add = 11; }) }), { decision: 'draft' });
  is(rule('10rem', 'width', 'desktop', base, { data: changed((data) => { entry(data, 'base.size').takes.rem = 16; }) }), { decision: 'draft', token: 'base.size.px-160' });
  is(rule('600', 'font-weight', 'desktop', base, { data: changed((data) => { entry(data, 'base.type.weight').add = true; }) }), { decision: 'add', token: 'base.type.weight.weight-600' });
  is(rule('505', 'font-weight', 'desktop', base, { data: changed((data) => { data.groups = data.groups.filter(({ group }) => group !== 'base.type.weight'); }) }), { decision: 'stop', reason: 'no-job' });
  is(rule('17px', 'gap', 'desktop', { space: { a: made(px(16)), b: made(px(18)) } }, { data: changed((data) => { entry(data, 'base.space').tie = 'larger'; }) }), { token: 'base.space.b' });
});

test('a number that Daniel wants exactly takes no near token', () => {
  const exact = (typed, place, platform, base, log) => rule(typed, place, platform, base, { log, exact: true });
  is(exact('45px', 'width', 'desktop', { size: { 'px-44': made(px(44)) } }), { decision: 'add', token: 'base.size.px-45', nearest: 'base.size.px-44', distance: 2.222222222 });
  is(exact('900px', 'width', 'desktop', { size: { 'px-44': made(px(44)) } }), { decision: 'add', token: 'base.size.px-900' });
  is(exact('13px', 'font-size', 'shared', { type: { size: { 'px-13': made(px(13), 'desktop') } } }), { decision: 'open', token: 'base.type.size.px-13', from: 'desktop' });
  is(exact('44px', 'width', 'desktop', { size: { 'px-44': made(px(44), 'desktop', 'draft') } }), { decision: 'link', token: 'base.size.px-44' });
  // What stops a number stops it here too.
  is(exact('520', 'font-weight', 'desktop', { type: { weight: { medium: made(500) } } }), { decision: 'stop', reason: 'named-group' });
  is(exact('1rem', 'gap', 'desktop', {}), { decision: 'stop', reason: 'unit' });
  is(exact('7px', 'gap', 'desktop', { space: { a: made(px(7), null) } }), { decision: 'stop', reason: 'blank-platform', token: 'base.space.a' });
});

test('a name that stands for another number is a fault, not a new token', () => {
  assert.throws(() => rule('80px', 'width', 'desktop', { size: { 'px-80': made(px(40)) } }), /base\.size\.px-80 is there already and is not 80px/);
});

// ---------------------------------------------------------------- the files of this repository

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const real = {
  jobs, scopes: parseYaml(read('recipes/scopes.yaml')).data, shapes: parseYaml(read('recipes/shapes.yaml')).data,
  foundations: JSON.parse(read('token_catalog/00-foundations.tokens.json')), log: [],
};

test('jobs.yaml knows each group with numbers that a field or a slot of this repository takes', () => {
  const taken = new Set([...real.scopes.scopes.flatMap(({ takes }) => takes), ...Object.values(real.shapes.shapes).flatMap(({ slots }) => Object.values(slots).flat())]);
  for (const group of [...taken].filter((name) => name.startsWith('base.'))) {
    for (const [name, { $value } = {}] of Object.entries(group.split('.').reduce((node, key) => node[key], real.foundations))) {
      if (name.startsWith('$') || (typeof $value !== 'number' && typeof $value?.value !== 'number')) continue;
      assert.ok(jobs.groups.some((job) => job.group === group && job.unit === ($value.unit ?? 'none')), `${group}.${name} has a unit that jobs.yaml does not have`);
    }
  }
  // A line of the log names a slot as <field>.<slot>. So one slot name in one field takes the same groups in every shape.
  for (const { fields, slots } of Object.values(real.shapes.shapes)) {
    for (const name of fields) for (const [slot, groups] of Object.entries(slots)) assert.deepEqual(groupsOf(`${name}.${slot}`, real), groups, `${name}.${slot}`);
  }
});

test('the zero and the double 15px of the catalog go where the contract says', () => {
  const found = (typed, place, platform) => { const { decision, token: name } = decide({ typed, place, platform }, real); return [decision, name]; };
  for (const platform of ['desktop', 'mobile', 'shared']) {
    assert.deepEqual(found('0', 'gap', platform), ['link', 'base.space.px-0']);
    assert.deepEqual(found('0', 'min-width', platform), ['link', 'base.space.px-0']);
    // The zero corner waits for Daniel today. After his yes, the same zero is a link or opens the token.
    const corner = decide({ typed: '0', place: 'border-radius', platform }, real);
    assert.deepEqual([corner.token, corner.distance, ['wait', 'link', 'open'].includes(corner.decision)], ['base.radius.px-0', 0, true], corner.decision);
  }
  assert.deepEqual(found('15px', 'width', 'desktop'), ['link', 'base.size.px-15']);
  assert.deepEqual(found('15px', 'width', 'shared'), ['link', 'base.space.px-15']);
});
