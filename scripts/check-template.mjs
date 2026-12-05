#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { roles, statesFor } from '../atelier-engine/lib/kind-vocabulary.mjs';
import { readRequiredFields } from './check-recipes.mjs';

const require = createRequire(import.meta.url);
const { elementRoles, roles: ariaRoles } = require('aria-query');
const ts = require('typescript');
const roleVocabulary = new Set(roles());

function jsxAttribute(opening, name) {
  return opening.attributes.properties.find((property) =>
    ts.isJsxAttribute(property) && property.name.text === name);
}

function attribute(opening, name) {
  const found = jsxAttribute(opening, name);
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
  if (elementName === 'Control') return implicitRole(model.parts[0]?.interactiveElement);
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

function explicitRoles(opening) {
  const found = jsxAttribute(opening, 'role');
  if (!found?.initializer) return [];
  if (ts.isStringLiteral(found.initializer)) return [found.initializer.text];
  function values(node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
    if (ts.isJsxExpression(node)) return node.expression ? values(node.expression) : [];
    if (ts.isParenthesizedExpression(node)) return values(node.expression);
    if (ts.isConditionalExpression(node)) return [...values(node.whenTrue), ...values(node.whenFalse)];
    return [];
  }
  return values(found.initializer).filter((role) => roleVocabulary.has(role));
}

function renderedRoles(source, model) {
  const parsed = ts.createSourceFile('template-check.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = new Set();
  for (const opening of openingsBelow(parsed)) {
    const explicit = explicitRoles(opening);
    if (explicit.length > 0) {
      for (const role of explicit) found.add(role);
    } else {
      const implicit = roleOf(opening, model);
      if (implicit) found.add(implicit);
    }
  }
  return found;
}

function openContentExpression(node) {
  if (ts.isIdentifier(node)) return node.text === 'children' || node.text === 'contents';
  if (ts.isPropertyAccessExpression(node)) return ['children', 'contents', 'content'].includes(node.name.text);
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) {
    return openContentExpression(node.expression);
  }
  if (ts.isBinaryExpression(node) &&
    [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(node.operatorToken.kind)) {
    return openContentExpression(node.left) || openContentExpression(node.right);
  }
  if (ts.isConditionalExpression(node)) {
    return openContentExpression(node.whenTrue) || openContentExpression(node.whenFalse);
  }
  return false;
}

function rendersOpenContentInLayer(source) {
  const parsed = ts.createSourceFile('template-check.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found = false;
  function visit(node, insideLayer = false) {
    if (found) return;
    const opening = ts.isJsxElement(node) ? node.openingElement
      : ts.isJsxSelfClosingElement(node) ? node
        : undefined;
    const nextInsideLayer = insideLayer || (opening !== undefined && jsxAttribute(opening, 'data-layer') !== undefined);
    if (insideLayer && ts.isJsxExpression(node) && node.expression && openContentExpression(node.expression)) {
      found = true;
      return;
    }
    ts.forEachChild(node, (child) => visit(child, nextInsideLayer));
  }
  visit(parsed);
  return found;
}

function rendersSvg(source) {
  const parsed = ts.createSourceFile('template-check.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  return openingsBelow(parsed).some((opening) => tagName(opening) === 'svg');
}

/** Return the explicit or implicit role at contract.roleAt, including its first role-bearing descendant. */
export function renderedContractRole(source, contract, model) {
  const parsed = ts.createSourceFile('template-check.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const openings = openingsBelow(parsed);
  const target = openingAtRole(openings, contract, model);
  if (!target) return undefined;
  const direct = roleOf(target, model);
  if (direct) return direct;
  return openingsBelow(target.parent)
    .filter((opening) => opening !== target)
    .map((opening) => roleOf(opening, model))
    .find(Boolean);
}

/** The role the checker accepts at roleAt: a passive element counts as visual for a visual contract. */
export function contractRoleAt(source, contract, model) {
  if (contract.role === 'visual' && passiveVisualAtRole(source, contract, model)) return 'visual';
  return renderedContractRole(source, contract, model);
}

function openingAtRole(openings, contract, model) {
  return contract.roleAt === 'root'
    ? openings.find((opening) => attribute(opening, 'data-entry') && attribute(opening, 'data-layer') === undefined)
    : openings.find((opening) => attribute(opening, 'data-layer') === model.record.layerOrder[contract.roleAt]);
}

function passiveVisualAtRole(source, contract, model) {
  const parsed = ts.createSourceFile('template-check.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const target = openingAtRole(openingsBelow(parsed), contract, model);
  if (!target) return false;
  const elementName = tagName(target);
  if (!/^[a-z][a-z0-9-]*$/u.test(elementName)) return false;
  const explicitRole = jsxAttribute(target, 'role');
  if (explicitRole && attribute(target, 'role') !== 'generic') return false;
  if (['button', 'input', 'select', 'summary', 'textarea'].includes(elementName)) return false;
  if (['a', 'area'].includes(elementName) && jsxAttribute(target, 'href')) return false;
  if (['audio', 'video'].includes(elementName) && jsxAttribute(target, 'controls')) return false;
  return true;
}

function declarations(css) {
  return [...css.matchAll(/(?:^|[;{])\s*([a-z-]+)\s*:\s*([^;{}]+?)\s*(?=;|[}])/gmu)]
    .map((match) => ({ property: match[1], value: match[2].trim() }));
}

/** Return CSS declarations whose values are neither a token variable nor the focus-ring reset. */
export function cssDeclarationFailures(css) {
  return declarations(css).filter(({ property, value }) =>
    !(property === 'outline' && value === 'none') && !/^var\(--[a-z0-9-]+\)$/u.test(value));
}

/** Focus rules (:focus-visible or data-state focus) that do not turn the browser outline off. */
export function focusRuleFailures(css) {
  const failures = [];
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/gmu)) {
    const selector = match[1].trim();
    if (!/:focus-visible|\[data-state\s*=\s*["']focus["']\]/u.test(selector)) continue;
    const hasReset = declarations(`{${match[2]}}`)
      .some(({ property, value }) => property === 'outline' && value === 'none');
    if (!hasReset) failures.push(selector);
  }
  return failures;
}

function identifier(value) {
  const words = value.split(/[^A-Za-z0-9]+/u).filter(Boolean);
  const result = words.map((word) => word[0].toUpperCase() + word.slice(1)).join('') || 'Fixture';
  return /^\d/u.test(result) ? `Fixture${result}` : result;
}

function hasField(record, field) {
  if (typeof field !== 'string' || field.length === 0) return false;
  let value = record;
  for (const segment of field.split('.')) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, segment)) return false;
    value = value[segment];
  }
  return value !== undefined;
}

/**
 * The sample recipe the checker uses: a wrapped recipe as given, or a bare record wrapped with fixture defaults.
 * template-land records this same shape in tests/fixtures/templates/recipes.json.fixture for a new kind,
 * so the catalog's template tests check the new template against the sample it was accepted with.
 */
export function wrappedSample(sample, fallbackKind) {
  if (sample?.record && typeof sample.record === 'object') return sample;
  const record = sample;
  const kind = typeof record?.kind === 'string' ? record.kind : fallbackKind;
  const madeOf = Array.isArray(record?.madeOf) ? record.madeOf : [];
  return {
    tier: madeOf.length ? 3 : 2,
    name: `fixtures.shared.${kind}`,
    componentName: `Fixture${identifier(kind)}`,
    className: `fixture-${kind}`,
    record,
  };
}

function sampleModel(templateFile, sample) {
  const wrapped = wrappedSample(sample, path.basename(templateFile, '.mjs'));
  const { record } = wrapped;
  const kind = typeof record?.kind === 'string' ? record.kind : path.basename(templateFile, '.mjs');
  const madeOf = Array.isArray(record?.madeOf) ? record.madeOf : [];
  return {
    tier: wrapped.tier ?? (madeOf.length ? 3 : 2),
    name: wrapped.name ?? `fixtures.shared.${kind}`,
    componentName: wrapped.componentName ?? `Fixture${identifier(kind)}`,
    className: wrapped.className ?? `fixture-${kind}`,
    node: sample?.record ? (sample.node ?? {}) : {},
    record,
    parts: sample?.record && Array.isArray(sample.parts) ? sample.parts : madeOf.map((name) => ({
      name,
      componentName: identifier(name.split('.').at(-1)),
      interactiveElement: 'button',
    })),
    variable(reference) {
      const inner = /^\{([^{}]+)\}$/u.exec(reference)?.[1] ?? String(reference);
      return `var(--fixture-${inner.replaceAll(/[^a-zA-Z0-9]+/gu, '-').toLowerCase()})`;
    },
  };
}

function add(failures, check, message, fix) {
  failures.push({ check, message, fix });
}

/** Check one template against a JSON sample path or an already-parsed sample recipe/model. */
export async function checkTemplate(templateFile, sampleInput) {
  const resolvedTemplate = path.resolve(templateFile);
  const sample = typeof sampleInput === 'string'
    ? JSON.parse(await readFile(path.resolve(sampleInput), 'utf8'))
    : structuredClone(sampleInput);
  const model = sampleModel(resolvedTemplate, sample);
  const failures = [];
  let source;
  try {
    source = await readFile(resolvedTemplate, 'utf8');
  } catch (error) {
    add(failures, 1, `the template source could not be read: ${error.message}`,
      'Provide a readable template file containing an exported requiredFields declaration.');
    return failures;
  }
  let template;
  try {
    template = await import(pathToFileURL(resolvedTemplate).href);
  } catch (error) {
    add(failures, 1, `the template module could not be imported: ${error.message}`,
      'Fix the module syntax and imports so Node can import the template.');
    return failures;
  }

  const declaredRequiredFields = readRequiredFields(source);
  if (declaredRequiredFields === undefined) {
    add(failures, 1, 'requiredFields must be declared as an array of string literals',
      'Declare export const requiredFields = [<array of string literals>] without computed values.');
  } else if (!isDeepStrictEqual(declaredRequiredFields, template.requiredFields)) {
    add(failures, 1, 'the requiredFields declaration differs from the imported requiredFields value',
      'Keep requiredFields unchanged after declaring its array of string literals.');
  }
  if (!Array.isArray(template.requiredFields) || template.requiredFields.length === 0) {
    add(failures, 1, 'requiredFields must be a non-empty array',
      'Export requiredFields with every recipe field the template reads.');
  }
  if (!template.contract || typeof template.contract !== 'object' || Array.isArray(template.contract)) {
    add(failures, 1, 'contract must be exported as an object',
      'Export a contract object with role, roleAt, layers, states, and parts.');
  }
  for (const name of ['validate', 'render']) {
    if (typeof template[name] !== 'function') {
      add(failures, 1, `${name} must be exported as a function`, `Export function ${name}(model) from the template.`);
    }
  }

  const contract = template.contract;
  if (contract && typeof contract === 'object' && !Array.isArray(contract)) {
    if (!roleVocabulary.has(contract.role)) {
      add(failures, 2, `contract.role ${JSON.stringify(contract.role)} is not in roles()`,
        'Choose a concrete ARIA role returned by roles().');
    } else if (ariaRoles.get(contract.role)?.abstract) {
      add(failures, 2, `contract.role ${JSON.stringify(contract.role)} is abstract`,
        'Choose a non-abstract ARIA role that the rendered element can carry.');
    }
    if (!(contract.roleAt === 'root' || (Number.isInteger(contract.roleAt) && contract.roleAt >= 0))) {
      add(failures, 2, 'contract.roleAt must be "root" or a non-negative integer',
        'Set roleAt to "root" or the zero-based index of a layerOrder entry.');
    }
    if (contract.layers !== 'record' && contract.layers !== 'fixed') {
      add(failures, 2, 'contract.layers must be "record" or "fixed"',
        'Declare whether layers come from the recipe record or are fixed by the template.');
    }
    if (typeof contract.contentSlot !== 'boolean') {
      add(failures, 2, 'contract.contentSlot must be true or false',
        'Set contentSlot to true only when render places arbitrary children or contents in a data-layer element; otherwise set it to false.');
    }
    if (!Array.isArray(contract.states)) {
      add(failures, 2, 'contract.states must be an array',
        'Export contract.states as an array containing only states supported by the role.');
    } else if (roleVocabulary.has(contract.role)) {
      const supported = new Set(statesFor(contract.role));
      for (const state of contract.states) {
        if (!supported.has(state)) {
          add(failures, 2, `contract state ${JSON.stringify(state)} is not in statesFor(${JSON.stringify(contract.role)})`,
            `Remove ${JSON.stringify(state)} or choose a state returned by statesFor(${JSON.stringify(contract.role)}).`);
        }
      }
    }
    if (!Array.isArray(contract.parts) || contract.parts.some((part) => typeof part !== 'string')) {
      add(failures, 2, 'contract.parts must be an array of strings',
        'Export contract.parts as string names for the template parts.');
    }
    if (!Array.isArray(contract.innerRoles) || contract.innerRoles.some((role) => typeof role !== 'string')) {
      add(failures, 2, 'contract.innerRoles must be an array of strings',
        'Export contract.innerRoles as the ARIA roles rendered by owned inner parts, or an empty array.');
    } else {
      for (const role of contract.innerRoles) {
        if (!roleVocabulary.has(role)) {
          add(failures, 2, `contract.innerRoles entry ${JSON.stringify(role)} is not in roles()`,
            `Remove ${JSON.stringify(role)} or choose a role returned by roles().`);
        }
      }
    }
  }

  if (Array.isArray(template.requiredFields)) {
    for (const field of template.requiredFields) {
      if (!hasField(model.record, field)) {
        add(failures, 3, `sample recipe is missing required field ${JSON.stringify(field)}`,
          `Add ${JSON.stringify(field)} to the sample recipe, or remove it from requiredFields if the template does not read it.`);
      }
    }
  }
  if (typeof template.validate === 'function') {
    try {
      const gap = await template.validate(model);
      if (gap) {
        const reason = typeof gap === 'object' && gap.reason ? gap.reason : JSON.stringify(gap);
        add(failures, 3, `sample recipe failed validate: ${reason}`,
          `Change the sample${gap.field ? ` field ${JSON.stringify(gap.field)}` : ''} so validate returns null.`);
      }
    } catch (error) {
      add(failures, 3, `validate threw for the sample recipe: ${error.message}`,
        'Make validate return a gap object for invalid recipes and null for this valid sample.');
    }
  }

  let output;
  if (typeof template.render === 'function') {
    try {
      output = await template.render(model);
      if (!output || typeof output.tsx !== 'string' || typeof output.css !== 'string') {
        add(failures, 4, 'render must return string tsx and css source',
          'Return an object shaped like { tsx: string, css: string }.');
        output = undefined;
      }
    } catch (error) {
      add(failures, 4, `render threw for the sample recipe: ${error.message}`,
        'Update render or the sample so this valid recipe renders successfully.');
    }
  }

  if (output && contract && roleVocabulary.has(contract.role) &&
    (contract.roleAt === 'root' || (Number.isInteger(contract.roleAt) && contract.roleAt >= 0))) {
    const actualRole = contractRoleAt(output.tsx, contract, model);
    if (actualRole !== contract.role) {
      add(failures, 4,
        actualRole
          ? `role-bearing element at roleAt has role ${JSON.stringify(actualRole)}, not ${JSON.stringify(contract.role)}`
          : `no role-bearing element was found at contract.roleAt ${JSON.stringify(contract.roleAt)}`,
        `Render ${JSON.stringify(contract.role)} on that element or its first role-bearing/native interactive descendant.`);
    }
  }

  if (output && Array.isArray(contract?.innerRoles)) {
    const actualRoles = renderedRoles(output.tsx, model);
    for (const role of contract.innerRoles) {
      if (roleVocabulary.has(role) && !actualRoles.has(role)) {
        add(failures, 4, `contract.innerRoles entry ${JSON.stringify(role)} does not appear in the rendered sample`,
          `Render ${JSON.stringify(role)} explicitly or with a native element whose implicit role is ${JSON.stringify(role)}, or remove it from innerRoles.`);
      }
    }
  }

  if (output && contract?.contentSlot === true && !rendersOpenContentInLayer(output.tsx)) {
    add(failures, 4, 'contract.contentSlot is true but rendering the sample with an extra child would not show that child in a layer',
      'Render children or contents directly in a data-layer element, or set contentSlot to false.');
  }

  if (output && contract?.role === 'img' && !rendersOpenContentInLayer(output.tsx) && !rendersSvg(output.tsx)) {
    add(failures, 4, 'an img template must render an open content slot or an <svg>',
      'Render children or contents directly in a data-layer element and set contentSlot to true, or render an <svg>.');
  }

  if (output) {
    for (const selector of focusRuleFailures(output.css)) {
      add(failures, 5, `focus CSS rule ${JSON.stringify(selector)} does not include outline: none`,
        'Add outline: none; to this focus rule; catalog token declarations must paint the visible focus state.');
    }
    for (const { property, value } of cssDeclarationFailures(output.css)) {
      add(failures, 6, `CSS declaration ${property}: ${value} is not token-only`,
        `Replace ${JSON.stringify(value)} with one var(--…) value; only outline: none is exempt.`);
    }
  }

  return failures;
}

function parseArguments(argv) {
  if (argv.length !== 3 || argv[1] !== '--sample') {
    throw new Error('Usage: node scripts/check-template.mjs <templateFile> --sample <recipe.json>');
  }
  return { templateFile: argv[0], sampleFile: argv[2] };
}

async function main() {
  try {
    const { templateFile, sampleFile } = parseArguments(process.argv.slice(2));
    const failures = await checkTemplate(templateFile, sampleFile);
    if (failures.length === 0) {
      process.stdout.write(`PASS ${templateFile}: checks 1-6\n`);
      return;
    }
    for (const failure of failures) {
      process.stderr.write(`FAIL check ${failure.check}: ${failure.message}\nFix: ${failure.fix}\n`);
    }
    process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) await main();
