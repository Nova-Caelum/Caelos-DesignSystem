import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { aria, roles: ariaRoles } = require('aria-query');

// Selectors Level 4 user-action pseudo-classes:
// https://www.w3.org/TR/selectors-4/#useraction-pseudos
const cssUserActionStates = ['hover', 'focus-visible', 'active'];
const ariaStateTypes = new Set(['boolean', 'tristate', 'token', 'integer', 'number']);
const compareCodeUnits = (left, right) => left < right ? -1 : left > right ? 1 : 0;

export const deferredRoleFamilies = ['graphics-', 'doc-'];
export const extraRoles = ['visual'];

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
  return [...ariaRoles.keys(), ...extraRoles].sort(compareCodeUnits);
}

export function statesFor(role) {
  if (extraRoles.includes(role)) return [];
  const definition = roleDefinition(role);
  const ariaStates = Object.keys(definition.props)
    .filter((attribute) => ariaStateTypes.has(aria.get(attribute).type));
  return [...new Set([...ariaStates, ...cssUserActionStates])].sort(compareCodeUnits);
}

export function isWidget(role) {
  if (extraRoles.includes(role)) return false;
  return roleDefinition(role).superClass.some((chain) => chain.includes('widget'));
}

export function partsVocabulary(templates) {
  return [...new Set([...templates.values()].flatMap((template) => template.contract.parts))].sort(compareCodeUnits);
}

export function roleCoverage({ templates, catalog }) {
  const entriesByKind = new Map();
  for (const entry of catalog.entries) {
    const kind = entry.node?.$extensions?.['app.caelos']?.kind;
    if (typeof kind !== 'string') continue;
    if (!entriesByKind.has(kind)) entriesByKind.set(kind, []);
    entriesByKind.get(kind).push(entry);
  }

  const kindsByRole = new Map();
  for (const [kind, template] of templates) {
    const role = template.contract.role;
    if (!kindsByRole.has(role)) kindsByRole.set(role, []);
    kindsByRole.get(role).push({
      kind,
      template: template.file,
      entries: entriesByKind.get(kind) ?? [],
    });
  }
  for (const kinds of kindsByRole.values()) {
    kinds.sort((left, right) => compareCodeUnits(left.kind, right.kind));
  }

  return roles().map((role) => {
    const definition = ariaRoles.get(role);
    const kinds = kindsByRole.get(role) ?? [];
    const status = definition?.abstract ? 'abstract'
      : deferredRoleFamilies.some((prefix) => role.startsWith(prefix)) ? 'deferred'
        : kinds.length ? 'covered'
          : 'open';
    return { role, status, kinds };
  });
}
