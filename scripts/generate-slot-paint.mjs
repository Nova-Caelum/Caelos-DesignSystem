#!/usr/bin/env node

import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tokenName } from '../style-dictionary.config.mjs';
import { APPLICABLE_CATALOG_STATUSES } from './design-system-enforcer-gate/lib/tokens.mjs';

const appExtension = 'app.caelos';
const eligibleStatuses = new Set(APPLICABLE_CATALOG_STATUSES);
const compareCodeUnits = (left, right) => left < right ? -1 : left > right ? 1 : 0;
const rolePaints = [
  { suffix: 'controlSize', properties: ['height', 'min-height'], iconProperties: ['width', 'min-width'] },
  { suffix: 'Foreground', properties: ['color'] },
  { suffix: 'disabled', properties: ['color'], state: ':is([aria-disabled="true"], :disabled)' },
  { suffix: 'lineHeight', properties: ['line-height'] },
  { suffix: 'corner', properties: ['border-radius'] },
  { suffix: 'radius', properties: ['border-radius'] },
  { suffix: 'inset', properties: ['padding-inline'] },
  { suffix: 'supporting', properties: ['color'] },
  { suffix: 'size', properties: ['font-size'] },
  { suffix: 'Fill', properties: ['background-color'] },
  { suffix: 'fill', properties: ['background-color'] },
  { suffix: 'text', properties: ['color'] },
  { suffix: 'ink', properties: ['color'] },
];

function parseArguments(argv) {
  const options = {
    catalog: path.resolve('token_catalog'),
    out: path.resolve('generated/slots'),
  };
  const flags = new Map([
    ['--catalog', 'catalog'],
    ['--out', 'out'],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const option = flags.get(argv[index]);
    if (!option || index + 1 >= argv.length) {
      throw new Error(`Unknown or incomplete argument: ${argv[index]}`);
    }
    options[option] = path.resolve(argv[index + 1]);
    index += 1;
  }
  return options;
}

function extension(node) {
  return node?.$extensions?.[appExtension];
}

function cssString(value) {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

function rolePaint(role) {
  return rolePaints.find(({ suffix }) => role.endsWith(suffix));
}

function repeatedAttribute(attribute) {
  return `${attribute}${attribute}${attribute}`;
}

function selectorsFor(entry, slot, part, state = '', shape = '') {
  const identity = `${entry.id}/${slot}${part ? `.${part}` : ''}`;
  const exact = repeatedAttribute(`[data-caelos-slot="${cssString(identity)}"]`);
  if (part) return `${exact}${shape}${state}`;
  const prefix = repeatedAttribute(`[data-caelos-slot^="${cssString(`${entry.id}/${slot}.`)}"]`);
  return [`${exact}${shape}${state}`, `${prefix}${shape}${state}`].join(',\n');
}

function addDeclarations(rules, selector, properties, variable, entryId, identity) {
  const declarations = rules.get(selector) ?? new Map();
  for (const property of properties) {
    const existing = declarations.get(property);
    if (existing && existing !== variable) {
      throw new Error(`${entryId} assigns both ${existing} and ${variable} to ${property} on ${identity}`);
    }
    declarations.set(property, variable);
  }
  rules.set(selector, declarations);
}

function addToken(index, key, token) {
  if (!key) return;
  const existing = index.get(key);
  if (existing === null) return;
  if (existing && existing.path !== token.path) {
    index.set(key, null);
    return;
  }
  index.set(key, token);
}

async function loadCatalog(directory) {
  const files = (await readdir(directory))
    .filter((file) => /^0[0-5]-.*\.tokens\.json$/u.test(file))
    .sort(compareCodeUnits);
  const entries = [];
  const tokens = new Map();

  for (const file of files) {
    const parsed = JSON.parse(await readFile(path.join(directory, file), 'utf8'));
    function visit(node, segments = []) {
      if (!node || typeof node !== 'object' || Array.isArray(node)) return;
      const record = extension(node);
      const fullPath = segments.join('.');
      if (Object.hasOwn(node, '$value')) {
        const token = { path: fullPath, variable: `var(--${tokenName(segments)})` };
        addToken(tokens, fullPath, token);
        addToken(tokens, segments.join('/'), token);
        addToken(tokens, record?.figmaName, token);
      }
      if (eligibleStatuses.has(record?.status) && record?.slotRoles && typeof record.slotRoles === 'object') {
        entries.push({ id: fullPath, slotRoles: record.slotRoles });
      }
      for (const key of Object.keys(node).filter((key) => !key.startsWith('$')).sort(compareCodeUnits)) {
        visit(node[key], [...segments, key]);
      }
    }
    visit(parsed);
  }

  entries.sort((left, right) => compareCodeUnits(left.id, right.id));
  return { entries, tokens };
}

function renderEntry(entry, tokens, notPainted) {
  const rules = new Map();
  for (const slot of Object.keys(entry.slotRoles).sort(compareCodeUnits)) {
    const roles = entry.slotRoles[slot];
    if (!roles || typeof roles !== 'object' || Array.isArray(roles)) continue;
    const orderedRoles = Object.keys(roles)
      .map((role) => {
        const paint = rolePaint(role);
        return { role, paint, part: paint ? role.slice(0, -paint.suffix.length) : undefined };
      })
      .sort((left, right) => {
        const leftOrder = left.paint && left.part === '' ? 0 : 1;
        const rightOrder = right.paint && right.part === '' ? 0 : 1;
        return leftOrder - rightOrder || compareCodeUnits(left.role, right.role);
      });
    for (const { role, paint, part } of orderedRoles) {
      if (!paint) {
        notPainted.push({ entry: entry.id, role: `${slot}.${role}`, reason: 'unknown role suffix' });
        continue;
      }
      const reference = roles[role];
      const token = typeof reference === 'string'
        ? tokens.get(reference) ?? tokens.get(reference.replaceAll('/', '.'))
        : undefined;
      if (!token) {
        notPainted.push({ entry: entry.id, role: `${slot}.${role}`, reason: `unresolved token ${JSON.stringify(reference)}` });
        continue;
      }
      const identity = `${entry.id}/${slot}${part ? `.${part}` : ''}`;
      addDeclarations(
        rules,
        selectorsFor(entry, slot, part, paint.state),
        paint.properties,
        token.variable,
        entry.id,
        identity,
      );
      if (paint.iconProperties) {
        addDeclarations(
          rules,
          selectorsFor(entry, slot, part, paint.state, '[data-caelos-shape="icon"]'),
          paint.iconProperties,
          token.variable,
          entry.id,
          identity,
        );
      }
    }
  }

  const lines = ['/* Generated by scripts/generate-slot-paint.mjs. Do not edit. */'];
  for (const [selector, declarations] of rules) {
    lines.push('', `${selector} {`);
    for (const [property, variable] of declarations) lines.push(`  ${property}: ${variable};`);
    lines.push('}');
  }
  lines.push('');
  return lines.join('\n');
}

function renderReadme(notPainted) {
  const lines = [
    '# Generated slot paint',
    '',
    'These stylesheets are generated from eligible catalog entries and their canonical `slotRoles`.',
    '',
    '## Not painted',
    '',
  ];
  if (notPainted.length === 0) {
    lines.push('None.', '');
  } else {
    for (const item of notPainted) {
      lines.push(`- \`${item.entry}\` \`${item.role}\` — not painted: ${item.reason}.`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export async function generateSlotPaint(options) {
  const { entries, tokens } = await loadCatalog(options.catalog);
  const notPainted = [];
  await mkdir(options.out, { recursive: true });
  const outputs = new Map(entries.map((entry) => [
    `${entry.id}.css`,
    renderEntry(entry, tokens, notPainted),
  ]));

  for (const item of await readdir(options.out, { withFileTypes: true })) {
    if (item.isFile() && item.name.endsWith('.css') && !outputs.has(item.name)) {
      await unlink(path.join(options.out, item.name));
    }
  }
  for (const [file, content] of outputs) await writeFile(path.join(options.out, file), content);
  notPainted.sort((left, right) => compareCodeUnits(left.entry, right.entry) || compareCodeUnits(left.role, right.role));
  await writeFile(path.join(options.out, 'README.md'), renderReadme(notPainted));
  return { generated: [...outputs.keys()], notPainted };
}

try {
  const result = await generateSlotPaint(parseArguments(process.argv.slice(2)));
  process.stdout.write(`Generated slot stylesheets: ${result.generated.length}; not painted: ${result.notPainted.length}\n`);
} catch (error) {
  process.stderr.write(`Slot paint generation failed: ${error.message}\n`);
  process.exitCode = 1;
}
