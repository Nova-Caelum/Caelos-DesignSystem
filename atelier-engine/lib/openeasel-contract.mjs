import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { hash } from './openeasel-lint.mjs';

const ts = createRequire(import.meta.url)('typescript');
const declarations = 'components.d.ts';
const moduleFile = 'components.js';
const names = ['components.css', declarations, moduleFile];
const keys = value => Object.keys(value ?? {}).sort();

// V1 has a single fixed React contract (Item, Props and default Practice).
const practiceTypes = '0f3b59596804166582202f2d6cfac324889786351ad84c625a9aeee5584a2da9';

function expectedProps(props) {
  return Object.entries(props).map(([name, spec]) => {
    const optional = !!spec.optional || Object.hasOwn(spec, 'default') || spec.min === 0;
    let type = spec.type;
    if (type === 'enum') type = { values: spec.values };
    if (type === 'list') type = { fields: expectedProps(spec.fields) };
    if (type === 'slot') type = spec.max === 1 ? 'ReactElement' : 'ReactElement | readonly ReactElement[]';
    return [name, optional, type];
  });
}

// Keep ordered tuples so a duplicate property or overload cannot shadow an earlier one.
function membersOf(node) {
  return node.members.map(member => {
    if (!ts.isPropertySignature(member) || member.modifiers || !ts.isStringLiteral(member.name) ||
        !member.type || member.initializer) return null;
    const { type } = member;
    const choices = ts.isUnionTypeNode(type) ? type.types : [type];
    let value = type.getText();
    if (choices.every(t => ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal))) {
      value = { values: choices.map(t => t.literal.text) };
    } else if (ts.isTypeOperatorNode(type) && type.operator === ts.SyntaxKind.ReadonlyKeyword &&
        ts.isArrayTypeNode(type.type) && ts.isTypeLiteralNode(type.type.elementType)) {
      value = { fields: membersOf(type.type.elementType) };
    }
    return [member.name.text, !!member.questionToken, value];
  });
}

function publicProps(text) {
  const file = ts.createSourceFile(declarations, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const [react, props, component] = file.statements;
  if (file.parseDiagnostics.length || file.statements.length !== 3 || file.referencedFiles.length ||
      file.typeReferenceDirectives.length || file.libReferenceDirectives.length || file.hasNoDefaultLib ||
      file.amdDependencies.length || file.moduleName ||
      react.getText() !== 'import type { ReactElement } from "react";' ||
      !ts.isInterfaceDeclaration(props) || props.name.text !== 'Props' || props.typeParameters ||
      props.heritageClauses || props.modifiers?.length !== 1 || props.modifiers[0].kind !== ts.SyntaxKind.ExportKeyword ||
      component.getText() !== 'export default function Component(props: Props): ReactElement;') return null;
  return membersOf(props);
}

export function checkContract({ artifact, ir, bindings, catalog, parents = {}, resolved }, compare, gap) {
  const { files, manifest } = artifact ?? {};
  const { gate, recipe } = ir;
  const legacy = recipe.version === 1;
  const check = (rule, actual, expected, pointer) => compare(rule, actual, expected, { pointer }, recipe.id);
  const pins = { catalog: hash(catalog), bindings: hash(bindings) };
  const parentPin = hash(parents);
  const required = { ...pins, status: 'clean' };
  if (legacy || gate?.structure !== undefined) required.structure = hash(recipe.root);
  if (recipe.parent || keys(parents).length || gate?.parents !== undefined) required.parents = parentPin;
  for (const [key, value] of Object.entries(required)) check('gate-' + key, gate?.[key], value, '/gate/' + key);
  check('ir-fields', keys(ir), ['gate', 'recipe', 'styles'], '/');
  check('ir-style-count', ir.styles.length, bindings.length, '/styles');
  ir.styles.forEach((style, index) => {
    check('ir-style-fields', keys(style).filter(key => key !== 'condition'), ['node', 'role'], '/styles/' + index);
  });

  check('output-status', artifact?.status, 'clean', '/status');
  check('output-distribution', artifact?.distribution, 'draft', '/distribution');
  for (const key of ['audit', 'output']) check('output-status', artifact?.[key]?.status, 'clean', '/' + key + '/status');
  const metadata = { ...pins, version: 1, target: 'react', platform: recipe.platform, recipe: hash(recipe),
    parents: parentPin, ir: hash(ir), types: legacy ? ['Props', 'Item'] : ['Props'] };
  // The behavior audit checks each trace entry against the resolved tree.
  check('manifest-keys', keys(manifest), [...keys(metadata), 'files', 'trace'].sort(), '/manifest');
  for (const [key, value] of Object.entries(metadata)) {
    check('manifest-' + key, manifest?.[key], value, '/manifest/' + key);
  }
  check('output-files', keys(files), names, '/files');
  check('manifest-files', keys(manifest?.files), names, '/manifest/files');
  for (const name of names) {
    const content = files?.[name];
    check('manifest-digest', manifest?.files?.[name], typeof content === 'string' ? hash(content) : null,
      '/manifest/files/' + name);
  }

  const types = files?.[declarations];
  const expected = legacy ? practiceTypes : [...expectedProps(resolved.props),
    ...Object.entries(resolved.actions).map(([name, args]) => [name, false,
      '(' + args.map((type, i) => 'arg' + i + ': ' + type).join(', ') + ') => void'])];
  const actual = typeof types !== 'string' ? null : legacy ? hash(types) : publicProps(types);
  compare('output-declarations', actual, expected, { file: declarations }, recipe.id);

  // TypeScript's JS parser accepts some type annotations. Ask Node to parse the
  // actual ESM bytes from stdin without evaluating code or loading imports.
  const input = files?.[moduleFile];
  if (typeof input === 'string' && input) {
    const result = spawnSync(process.execPath, ['--input-type=module', '--check'], { input, env: {}, timeout: 5000 });
    if (result.status !== 0) gap('unsupported-js', 'Supply a valid JavaScript module.', { file: moduleFile }, recipe.id);
  }
}
