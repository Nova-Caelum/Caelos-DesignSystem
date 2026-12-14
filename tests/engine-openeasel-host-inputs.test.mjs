import test from 'node:test';
import assert from 'node:assert/strict';
import { extract } from '../atelier-engine/lib/openeasel-closure.mjs';

const inspect = code => extract({
  entry: 'card.tsx', files: { 'card.tsx': code }, externals: ['react', 'other'],
});
const source = `
import { useRef as ref, type PointerEvent as Input } from "react";
function Card() {
  const saved = ref(null);
  window.history.pushState({ ...window.history.state, open: true }, "");
  const listeners = {
    onPointerDown: (event: Input) => {
      saved.current = { id: event.pointerId, x: event.clientX, y: event.clientY, t: event.timeStamp, moved: false };
    },
    onPointerUp: () => { if (saved.current) node.style.transform = ""; }
  };
  return <div {...listeners}><button {...listeners}/></div>;
}`;

test('history and pointer data retain source identity and do not project as style declarations', () => {
  const { places, gaps } = inspect(source);
  const hosts = places.filter(p => p.kind === 'host');
  assert.equal(hosts.filter(p => p.input === 'history').length, 2);
  assert.equal(hosts.filter(p => p.input === 'pointer' && !p.via.length).length, 5);
  assert.equal(hosts.filter(p => p.input === 'pointer' && p.via.length).length, 10);
  assert.equal(places.filter(p => p.kind === 'mutation').length, 1);
  assert.deepEqual(gaps.map(g => g.reason), ['unverified style mutation']);
  for (const p of hosts) assert.equal(source.slice(p.start, p.end), p.raw);
  assert.deepEqual(places.find(p => p.kind === 'mutation').condition, ['saved.current']);
});

test('shadowed or mixed input objects stay unresolved and style consumers still need evidence', () => {
  for (const code of [
    source.replace('Card()', 'Card(window)'),
    source.replace('history.state', 'history.other'),
    source.replace('open: true', 'open: data.color'),
  ]) assert(inspect(code).gaps.some(g => g.reason === 'dynamic spread'));
  for (const code of [
    source.replace('"react"', '"other"'),
    source.replace('Card()', 'Card(ref)'),
    source.replace('useRef as', 'type useRef as'),
    source.replace('event: Input', 'event: any'),
    source.replace('event.clientY', 'another.clientY'),
    source.replace('event.clientX', 'event.color'),
    source.replace('moved: false', 'color: theme.value'),
    source.replace('<div ', '<div style={saved.current} '),
  ]) assert(inspect(code).gaps.some(g => g.reason === 'dynamic style'), code);
});

test('imperative writes preserve exact target, guard, repeated writes, dynamic values and clears', () => {
  const code = '/* 🌱 */ if (active) { el.style.transform = `translateY(${dy}px)`; ' +
    'el["style"]["transition"] = "none"; el.style.transform = ""; el.style.transform = ""; }';
  const { places, gaps } = inspect(code);
  assert.deepEqual(places.map(p => [p.kind, p.part, p.property, p.value]), [
    ['mutation', 'el', 'transform', '`translateY(${dy}px)`'],
    ['mutation', 'el', 'transition', '"none"'],
    ['mutation', 'el', 'transform', '""'],
    ['mutation', 'el', 'transform', '""'],
  ]);
  assert.equal(new Set(places.map(p => p.occurrence)).size, 4);
  assert.equal(gaps.length, 4);
  for (const p of places) {
    assert.equal(p.raw, code.slice(p.start, p.end));
    assert.equal(p.value, code.slice(p.valueStart, p.valueEnd));
    assert.deepEqual(p.condition, ['active']);
    assert(gaps.some(g => g.start === p.start && g.end === p.end && g.reason === 'unverified style mutation'));
  }
});

test('opaque direct style writes fail closed, ordinary reads are not writes', () => {
  for (const line of ['el.style[name] = x', 'el.style.cssText = x', 'el.style = x',
    'el.style.setProperty(k,v)', 'el.style.removeProperty(k)', 'Object.assign(el.style, data)',
    'el.style.width += x', 'delete el.style.color', 'el.style.zIndex++']) {
    assert(inspect(line).gaps.some(g => g.reason === 'unsupported style mutation'), line);
  }
  assert.deepEqual(inspect('const x = el.style.transform; el.style.getPropertyValue("width"); if (el.style.color === color) draw();').gaps, []);
});
