import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTemplates } from '../scripts/generate-components.mjs';
import { isWidget, partsVocabulary, roles, statesFor } from '../engine/lib/kind-vocabulary.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const templates = await loadTemplates(path.join(root, 'templates'));
const require = createRequire(import.meta.url);
const { aria, elementRoles } = require('aria-query');
const ts = require('typescript');
const recipes = JSON.parse(readFileSync(path.join(root, 'tests/fixtures/templates/recipes.json.fixture'), 'utf8'));
const stateTypes = new Set(['boolean', 'tristate', 'token', 'integer', 'number']);
const cssUserActionStates = new Set(['hover', 'focus-visible', 'active']);

function sampleModel(kind) {
  const fixture = structuredClone(recipes[kind]);
  const button = recipes.button;
  return {
    ...fixture,
    parts: [{
      componentName: button.componentName,
      interactiveElement: templates.get('button').interactiveElement,
    }],
    variable: (reference) => `var(--fixture-${reference.slice(1, -1).replaceAll('.', '-')})`,
  };
}

function attribute(opening, name) {
  const found = opening.attributes.properties.find((property) =>
    ts.isJsxAttribute(property) && property.name.text === name);
  return found && ts.isStringLiteral(found.initializer) ? found.initializer.text : undefined;
}

function tagName(opening) {
  return opening.tagName.getText();
}

function implicitRole(elementName) {
  for (const [concept, roleSet] of elementRoles) {
    if (concept.name !== elementName || concept.attributes?.length) continue;
    const role = [...roleSet][0];
    if (role !== 'generic') return role;
  }
  return undefined;
}

function roleOf(opening, model) {
  const explicit = attribute(opening, 'role');
  if (explicit) return explicit;
  const elementName = tagName(opening);
  if (elementName === 'Control') return implicitRole(model.parts[0].interactiveElement);
  return implicitRole(elementName);
}

function openingsBelow(node) {
  const found = [];
  function visit(child) {
    if (ts.isJsxElement(child)) found.push(child.openingElement);
    else if (ts.isJsxSelfClosingElement(child)) found.push(child);
    ts.forEachChild(child, visit);
  }
  visit(node);
  return found;
}

function contractOpening(source, contract, model) {
  const parsed = ts.createSourceFile('fixture.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const openings = openingsBelow(parsed);
  if (contract.roleAt === 'root') {
    return openings.find((opening) => attribute(opening, 'data-entry') && attribute(opening, 'data-layer') === undefined);
  }
  const layer = model.record.layerOrder[contract.roleAt];
  const layerOpening = openings.find((opening) => attribute(opening, 'data-layer') === layer);
  if (!layerOpening) return undefined;
  if (roleOf(layerOpening, model)) return layerOpening;
  const layerNode = layerOpening.parent;
  return openingsBelow(layerNode).find((opening) => opening !== layerOpening && roleOf(opening, model));
}

test('(a) every loaded template exports a kind contract', () => {
  assert.equal(templates.size, 6);
  for (const [kind, template] of templates) {
    assert.ok(template.contract && typeof template.contract === 'object', kind);
    assert.ok(template.contract.roleAt === 'root' || Number.isInteger(template.contract.roleAt), `${kind} roleAt`);
    assert.ok(template.contract.layers === 'record' || template.contract.layers === 'fixed', `${kind} layers`);
    assert.ok(Array.isArray(template.contract.states), `${kind} states`);
    assert.ok(Array.isArray(template.contract.parts), `${kind} parts`);
    assert.equal(template.contract.parts.includes('children'), false, `${kind}: children is not a part`);
    assert.equal(template.contract.parts.includes('layers'), false, `${kind}: layers is not a part`);
  }
});

test('(b) every contract role comes from aria-query', () => {
  const vocabulary = new Set(roles());
  for (const [kind, template] of templates) assert.ok(vocabulary.has(template.contract.role), kind);
});

test('(c) every contract state is supported by its declared role', () => {
  assert.equal(statesFor('menu').includes('aria-label'), false);
  for (const [kind, template] of templates) {
    const vocabulary = new Set(statesFor(template.contract.role));
    for (const state of template.contract.states) {
      assert.ok(vocabulary.has(state), `${kind}: ${state}`);
      if (cssUserActionStates.has(state)) continue;
      const definition = aria.get(state);
      assert.ok(definition, `${kind}: ${state} has no aria-query definition`);
      assert.ok(stateTypes.has(definition.type), `${kind}: ${state} has non-state type ${definition.type}`);
    }
  }
  assert.equal(isWidget('button'), true);
  assert.equal(isWidget('dialog'), false);
  assert.throws(() => statesFor('not-an-aria-role'), { name: 'UnknownRoleError' });
  assert.throws(() => isWidget('not-an-aria-role'), { name: 'UnknownRoleError' });
});

test('(d) every contract role matches the rendered role at roleAt', () => {
  for (const [kind, template] of templates) {
    const model = sampleModel(kind);
    const output = template.render(model);
    const opening = contractOpening(output.tsx, template.contract, model);
    assert.ok(opening, `${kind}: no role-bearing element at ${template.contract.roleAt}`);
    assert.equal(roleOf(opening, model), template.contract.role, kind);
  }
});

test('(e) role vocabulary is read from aria-query, not copied', () => {
  const source = readFileSync(path.join(root, 'engine/lib/kind-vocabulary.mjs'), 'utf8');
  assert.equal((source.match(/"switch"/gu) ?? []).length, 0);
});

test('parts vocabulary is exactly the union declared by loaded templates', () => {
  const expected = [...new Set([...templates.values()].flatMap((template) => template.contract.parts))].sort();
  assert.deepEqual(partsVocabulary(templates), expected);
});
