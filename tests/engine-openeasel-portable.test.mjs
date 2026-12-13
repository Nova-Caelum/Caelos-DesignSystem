import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { emitV2, resolveV2 } from '../atelier-engine/lib/openeasel-portable.mjs';
import { choices, notice, quiet } from './fixtures/openeasel-portable.mjs';

const req = createRequire(process.env.OE_TEST_ANCHOR ?? import.meta.url);
const React = req('react');
const { renderToStaticMarkup } = req('react-dom/server');
async function load(js) {
  const src = js.replace('from "react"', 'from "' + pathToFileURL(req.resolve('react')) + '"');
  return (await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'))).default;
}
const tiny = {
  id: 'text', version: 2, platform: 'desktop', props: { label: { type: 'string' } }, actions: {},
  root: { id: 'n1', tag: 'span', text: 'label' },
};
test('tiny generated React output and intentional missing label', async () => {
  const { js } = emitV2(tiny);
  const Component = await load(js);
  const render = () => renderToStaticMarkup(React.createElement(Component, { label: 'A & B' }));
  assert.equal(render(), '<span>A &amp; B</span>');
  const broken = await load(js.replace('p["label"]', 'p["broken"]'));
  assert.equal(renderToStaticMarkup(React.createElement(broken, { label: 'A & B' })), '<span></span>');
  const altered = structuredClone(tiny);
  altered.root.text = 'missing';
  assert.throws(() => emitV2(altered));
});

const parents = new Map([[choices.id, choices], [quiet.id, quiet]]);
const buttons = { items: [
  { id: 'a', name: 'First', hint: 'Help' }, { id: 'b', name: 'Second', disabled: true },
], active: 'b', onSelect() {} };
const message = { title: 'Read', pending: false, count: 3, onDismiss() {} };
const render = (component, props) => renderToStaticMarkup(React.createElement(component, props));
const compile = (recipe, classes) => load(emitV2(recipe, parents, { classes }).js);
const slot = (key, name = 'strong', extra = {}) => React.createElement(name, { key, ...extra }, 'New');

test('dynamic heading text cannot be whitespace, even inside a wrapper', async () => {
  const heading = structuredClone(notice);
  heading.root.children[0] = {tag:'h4',id:'topic',children:[{tag:'span',id:'text',text:'caption'}]};
  heading.props.caption = {type:'string'};
  const Component = await compile(heading);
  assert.throws(()=>render(Component,{...message,caption:'  '}), /empty accessible name/);
  assert.match(render(Component,{...message,caption:'Next'}), /<h4><span>Next<\/span><\/h4>/);
});

test('keyed native controls, host-owned actions and optional values', async () => {
  const Component = await compile(choices, new Map([['n2', 'oe-test-1']]));
  const args = [];
  const result = Component({ ...buttons, onSelect: (...values) => args.push(values) });
  const [first, second] = result.props.children;
  assert.deepEqual([first.key, second.key], ['a', 'b']);
  assert.equal(first.props.type, 'button');
  assert.equal(first.props.disabled, false);
  assert.equal(first.props['aria-pressed'], false);
  first.props.onClick();
  assert.deepEqual(args, [['a']]);
  assert.equal(second.props.disabled, true);
  assert.equal(second.props.onClick, undefined);
  assert.equal(second.props['aria-pressed'], true);
  assert.equal(render(Component, buttons),
    '<nav data-variant="standard" aria-label="Choices">' +
    '<button class="oe-test-1" title="Help" type="button" aria-pressed="false">First</button>' +
    '<button class="oe-test-1" type="button" disabled="" aria-pressed="true">Second</button></nav>');
  const reordered = Component({ ...buttons, items: buttons.items.toReversed(), active: 'a' }).props.children;
  assert.deepEqual(reordered.map(el => el.key), ['b', 'a']);
  assert.equal(reordered[1].props['aria-pressed'], true);
  assert.equal(Component({ ...buttons, active: undefined }).props.children[1].props['aria-pressed'], false);
});

test('transitive inheritance is restricted, deterministic and isolated', async () => {
  const leaf = { id: 'leaf', version: 2, platform: 'desktop', parent: 'quiet',
    delta: { defaults: { label: 'Other choices' } } };
  const recipe = resolveV2(leaf, parents);
  assert.equal(recipe.id, 'leaf');
  assert.equal(recipe.props.label.default, 'Other choices');
  assert.equal(recipe.variant, 'quiet');
  assert.equal(recipe.host.keyboard, 'native');
  assert.deepEqual(emitV2(leaf, parents), emitV2(recipe));
  assert.match(render(await compile(leaf), buttons), /data-variant="quiet" aria-label="Other choices"/);
  assert.equal(choices.props.label.default, 'Choices');
  assert.equal(quiet.delta.defaults.label, 'More choices');
  for (const delta of [{ defaults: { active: 'x' } }, { defaults: { label: 4 } },
    { root: choices.root }, { variant: 'injected' }, { styles: {} }]) {
    assert.throws(() => resolveV2({ ...leaf, delta }, parents), /portable/);
  }
  assert.throws(() => resolveV2({ ...leaf, root: choices.root }, parents), /child.root/);
  assert.throws(() => resolveV2(leaf), /missing parent/);
  assert.throws(() => resolveV2(leaf, new Map([['quiet', choices]])), /parent id/);
  assert.throws(() => resolveV2(leaf, new Map([['leaf', leaf], ['quiet', { ...quiet, parent: 'leaf' }]])), /cycle/);
  assert.throws(() => resolveV2(leaf, new Map([...parents, ['choices', { ...choices, platform: 'mobile' }]])), /platform/);
});

test('different composition, optional passive slot, ordering and conditions', async () => {
  const Component = await compile(notice);
  assert.equal(render(Component, { ...message, suffix: slot('x'), show: false }),
    '<section aria-label="Read"><h2>Read</h2><span><strong>New</strong></span></section>');
  let dismissed;
  const button = Component({ ...message, onDismiss: count => dismissed = count }).props.children[2];
  button.props.onClick();
  assert.equal(dismissed, 3);
  assert.equal(Component({ ...message, pending: true }).props.children[2].props.onClick, undefined);
  for (const suffix of [[slot('a'), slot('b')], slot('x', 'button'), 'oops', slot('x', 'span', { style: {} }),
    slot('x', 'strong', { onClick() {} }), React.createElement('span', null, slot('fake', 'button'))]) {
    assert.throws(() => Component({ ...message, suffix }), /suffix/);
  }
  const multi = structuredClone(notice);
  Object.assign(multi.props.suffix, { min: 2, max: 3 });
  const Group = await compile(multi);
  assert.match(render(Group, { ...message, suffix: [slot('x'), slot('y', 'span')] }), /<strong>New<\/strong><span>New<\/span>/);
  for (const suffix of [undefined, slot('x'), [slot('a'), slot('a')], [slot('b'), slot(undefined)]]) {
    assert.throws(() => Group({ ...message, suffix }), /suffix/);
  }
});

test('ordered nested wrappers, literal enum condition, current and item scope', async () => {
  const recipe = structuredClone(choices);
  recipe.props.mode = { type: 'enum', values: ['pages', 'inactive'], default: 'pages' };
  const [button] = recipe.root.children;
  const { repeat, key, selected, ...rest } = button;
  recipe.root.children = [{ id: 'list', tag: 'ul', when: { eq: ['mode', { literal: 'pages' }] },
    children: [{ id: 'row', tag: 'li', repeat, key, children: [{ ...rest, current: selected }] }] }];
  const Component = await compile(recipe);
  assert.match(render(Component, buttons), /<ul><li><button.*<li><button aria-current="page".*<\/li><\/ul>/);
  assert.doesNotMatch(render(Component, { ...buttons, mode: 'inactive' }), /<ul/);
  assert.throws(() => Component({ ...buttons, mode: 'other' }), /mode/);
});

test('runtime rejects malformed fields, blank labels, duplicate keys and missing callbacks', async () => {
  const Component = await compile(choices);
  const row = buttons.items[0];
  for (const bad of [{ label: ' ' }, { items: {} }, { items: [row, row] }, { items: [{ ...row, id: ' ' }] },
    { items: [{ ...row, name: '' }] }, { items: [{ ...row, disabled: 0 }] }, { items: [{ ...row, extra: 1 }] },
    { active: true }, { onSelect: undefined }, { style: {} }]) {
    assert.throws(() => Component({ ...buttons, ...bad }), /portable/);
  }
});

test('closed grammar rejects invalid nodes, state, host responsibilities, references, classes and source', () => {
  for (const changes of [
    { id: 'n1' }, { tag: 'script' }, { key: 'item.hint' }, { key: 'active' }, { disabled: 'item.name' },
    { name: 'item.hint' }, { selected: { eq: ['active', 'item.disabled'] } }, { style: {} },
    { onClick: 'code()' }, { when: 'item.name' }, { text: 'item.id; alert(1)' },
    { activate: { action: 'onSelect', args: ['item.disabled'] } }, { activate: { action: 'toString', args: [] } },
    { activate: { action: 'onSelect', args: ['item.hint'] } }, { text: { literal: '' }, slot: 'active' },
  ]) {
    const copy = structuredClone(choices);
    Object.assign(copy.root.children[0], changes);
    assert.throws(() => emitV2(copy), /portable/);
  }
  const nested = structuredClone(choices);
  const { text, ...outer } = nested.root.children[0];
  const inner = { ...outer, id: 'inner', name: text };
  delete inner.repeat;
  delete inner.key;
  nested.root.children[0] = { ...outer, name: text, children: [inner] };
  assert.throws(() => emitV2(nested), /portable/);
  for (const recipe of [
    { ...tiny, root: { ...tiny.root, text: 'item.name' } },
    { ...tiny, host: { keyboard: 'custom' } }, { ...tiny, version: 1 }, { ...tiny, platform: 'shared' },
    { ...tiny, root: { ...tiny.root, repeat: 'items' } }, { ...tiny, root: { ...tiny.root, disabled: 'label' } },
    { ...tiny, root: { ...tiny.root, get arbitrary() { throw Error('getter invoked'); } } },
    { ...tiny, bindings: [] }, { ...tiny, actions: { label: [] } },
    { ...tiny, props: { label: { type: 'string', default: () => 0 } } },
    { ...tiny, props: JSON.parse('{"__proto__":{"type":"string"}}') },
  ]) assert.throws(() => emitV2(recipe), /portable/);
  for (const entry of [['n1', 'oe-foo bar'], ['unknown', 'oe-ok'], ['n1', 'oe-x; bad']]) {
    assert.throws(() => emitV2(tiny, parents, { classes: new Map([entry]) }), /class/);
  }
});

test('hostile strings remain escaped data and order of object keys does not affect output', async () => {
  const literal = '</script><script>throw new Error("x")</script>';
  const recipe = { ...tiny, root: { ...tiny.root, text: { literal } }, props: {} };
  const { js } = emitV2(recipe);
  assert.doesNotMatch(js, /<script>|eval\(|new Function/);
  assert.match(render(await load(js), {}), /&lt;script&gt;/);
  const reversed = { ...choices, props: Object.fromEntries(Object.entries(choices.props).reverse()) };
  assert.deepEqual(emitV2(reversed), emitV2(choices));
});

test('TypeScript checks required props, callback signature and optional defaults against a ReactElement stub', () => {
  const ts = req('typescript');
  const source = [
    'import Choices from "./choices";',
    'import Notice from "./notice";',
    'Choices({ items: [{id:"a",name:"A"}], onSelect(id) { id.toLowerCase(); } });',
    'Notice({title:"x",count:1,pending:false,onDismiss(n) { n.toFixed(2); }});',
    '// @ts-expect-error callback needs a string',
    'Choices({ items: [], onSelect(id: number) {} });',
    '// @ts-expect-error item lacks name',
    'Choices({items:[{id:"a"}],onSelect() {}});',
    '// @ts-expect-error callback required',
    'Notice({title:"x",count:1,pending:false});',
    '// @ts-expect-error suffix needs a React element',
    'Notice({title:"x",count:1,pending:false,suffix:4,onDismiss() {}});',
  ].join('\n');
  const files = new Map([
    ['/choices.d.ts', emitV2(choices).types],
    ['/notice.d.ts', emitV2(notice).types],
    ['/react.d.ts', 'declare module "react" { export interface ReactElement { type: unknown; props: unknown } }'],
    ['/consumer.ts', source],
  ]);
  const options = { strict: true, noEmit: true, types: [], target: ts.ScriptTarget.ES2022,
    moduleResolution: ts.ModuleResolutionKind.Node10, module: ts.ModuleKind.ESNext, lib: ['lib.es2022.d.ts'] };
  const host = ts.createCompilerHost(options);
  const { readFile, fileExists, getSourceFile } = host;
  host.readFile = file => files.get(file) ?? readFile(file);
  host.fileExists = file => files.has(file) || fileExists(file);
  host.getSourceFile = (file, target) => files.has(file) ?
    ts.createSourceFile(file, files.get(file), target) : getSourceFile(file, target);
  const program = ts.createProgram([...files.keys()], options, host);
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')), []);
});
