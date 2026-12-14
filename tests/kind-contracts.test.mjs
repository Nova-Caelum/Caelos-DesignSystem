import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkTemplate, contractRoleAt } from '../scripts/check-template.mjs';
import { loadTemplates } from '../scripts/generate-components.mjs';
import { extraRoles, isWidget, partsVocabulary, roles, statesFor } from '../atelier-engine/lib/kind-vocabulary.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const templates = await loadTemplates(path.join(root, 'templates'));
const require = createRequire(import.meta.url);
const { aria } = require('aria-query');
// Hand-authored kinds' recipes, plus the samples template-land recorded for the kinds it landed.
const handRecipes = JSON.parse(readFileSync(path.join(root, 'tests/fixtures/templates/recipes.json.fixture'), 'utf8'));
const engineSamplesFile = path.join(root, 'tests/fixtures/templates/engine-samples.json.fixture');
const engineSamples = existsSync(engineSamplesFile) ? JSON.parse(readFileSync(engineSamplesFile, 'utf8')) : {};
const sharedRecipes = JSON.parse(readFileSync(path.join(root, 'tests/fixtures/templates/shared-recipes.json.fixture'), 'utf8'));
const recipes = { ...handRecipes, ...sharedRecipes, ...engineSamples };
const stateTypes = new Set(['boolean', 'tristate', 'token', 'integer', 'number']);
const cssUserActionStates = new Set(['hover', 'focus-visible', 'active']);
// The hand-authored kinds. template-land adds new kinds, each with its sample recipe in the fixture.
const handAuthoredKinds = ['button', 'disclosure', 'input', 'menu', 'sheet', 'tabs'];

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

test('(a) every loaded template exports a kind contract', () => {
  assert.deepEqual([...templates.keys()].sort(), Object.keys(recipes).sort(), 'every template has a sample recipe in tests/fixtures/templates/recipes.json.fixture, and every sample recipe has a template');
  for (const kind of handAuthoredKinds) assert.ok(templates.has(kind), kind);
  assert.deepEqual(Object.keys(engineSamples).filter((kind) => Object.hasOwn(handRecipes, kind)), [], 'a kind has one sample, hand-authored or engine-landed');
  for (const [kind, template] of templates) {
    assert.ok(template.contract && typeof template.contract === 'object', kind);
    assert.ok(template.contract.roleAt === 'root' || Number.isInteger(template.contract.roleAt), `${kind} roleAt`);
    assert.ok(template.contract.layers === 'record' || template.contract.layers === 'fixed', `${kind} layers`);
    assert.ok(Array.isArray(template.contract.states), `${kind} states`);
    assert.ok(Array.isArray(template.contract.parts), `${kind} parts`);
    assert.ok(Array.isArray(template.contract.innerRoles), `${kind} innerRoles`);
    assert.equal(typeof template.contract.contentSlot, 'boolean', `${kind} contentSlot`);
    assert.equal(template.contract.parts.includes('children'), false, `${kind}: children is not a part`);
    assert.equal(template.contract.parts.includes('layers'), false, `${kind}: layers is not a part`);
  }
});

test('content slots match templates that directly render arbitrary children in a layer', () => {
  // Pinned for the hand-authored kinds; every template's contentSlot is also checked by rendering, in the shared checker below.
  assert.deepEqual(
    Object.fromEntries(handAuthoredKinds.map((kind) => [kind, templates.get(kind).contract.contentSlot])),
    {
      button: true,
      disclosure: true,
      input: false,
      menu: false,
      sheet: true,
      tabs: true,
    },
  );
});

test('(b) every contract role comes from aria-query', () => {
  const vocabulary = new Set(roles());
  for (const [kind, template] of templates) {
    assert.ok(vocabulary.has(template.contract.role), kind);
    for (const role of template.contract.innerRoles) assert.ok(vocabulary.has(role), `${kind}: ${role}`);
  }
});

test('composites declare only the roles rendered by their owned inner parts', () => {
  assert.deepEqual(templates.get('menu').contract.innerRoles, ['menuitem', 'menuitemcheckbox', 'separator']);
  assert.deepEqual(templates.get('tabs').contract.innerRoles, ['tab', 'tabpanel']);
  for (const kind of ['button', 'disclosure', 'input', 'sheet']) {
    assert.deepEqual(templates.get(kind).contract.innerRoles, [], kind);
  }
  assert.ok(templates.get('input').contract.states.includes('aria-multiline'));
  for (const state of cssUserActionStates) {
    assert.equal(templates.get('disclosure').contract.states.includes(state), false, state);
  }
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

test('visual is the sole extra role and has no widget states', () => {
  assert.deepEqual(extraRoles, ['visual']);
  assert.ok(roles().includes('visual'));
  assert.deepEqual(statesFor('visual'), []);
  assert.equal(isWidget('visual'), false);
});

test('(d) every contract role matches the rendered role at roleAt', () => {
  for (const [kind, template] of templates) {
    const model = sampleModel(kind);
    const output = template.render(model);
    assert.equal(contractRoleAt(output.tsx, template.contract, model), template.contract.role, kind);
  }
});

test('every template passes the shared checker, focus outline included', async () => {
  for (const [kind, template] of templates) {
    const failures = await checkTemplate(path.join(root, 'templates', template.file), recipes[kind]);
    assert.deepEqual(failures, [], kind);
  }
});

test('(e) role vocabulary is read from aria-query, not copied', () => {
  const source = readFileSync(path.join(root, 'atelier-engine/lib/kind-vocabulary.mjs'), 'utf8');
  assert.equal((source.match(/"switch"/gu) ?? []).length, 0);
});

test('parts vocabulary is exactly the union declared by loaded templates', () => {
  const expected = [...new Set([...templates.values()].flatMap((template) => template.contract.parts))].sort();
  assert.deepEqual(partsVocabulary(templates), expected);
});
