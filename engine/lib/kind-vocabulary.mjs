import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { roles: ariaRoles } = require('aria-query');

// Selectors Level 4 user-action pseudo-classes:
// https://www.w3.org/TR/selectors-4/#useraction-pseudos
const cssUserActionStates = ['hover', 'focus-visible', 'active'];
const compareCodeUnits = (left, right) => left < right ? -1 : left > right ? 1 : 0;

export class UnknownRoleError extends Error {
  constructor(role) {
    super(`Unknown ARIA role: ${JSON.stringify(role)}`);
    this.name = 'UnknownRoleError';
  }
}

function roleDefinition(role) {
  const definition = ariaRoles.get(role);
  if (!definition) throw new UnknownRoleError(role);
  return definition;
}

export function roles() {
  return [...ariaRoles.keys()].sort(compareCodeUnits);
}

export function statesFor(role) {
  const definition = roleDefinition(role);
  return [...new Set([...Object.keys(definition.props), ...cssUserActionStates])].sort(compareCodeUnits);
}

export function isWidget(role) {
  return roleDefinition(role).superClass.some((chain) => chain.includes('widget'));
}

export function partsVocabulary(templates) {
  return [...new Set([...templates.values()].flatMap((template) => template.contract.parts))].sort(compareCodeUnits);
}
