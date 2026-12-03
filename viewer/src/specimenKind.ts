import type { CatalogToken } from './catalog';

const rules = [
  ['swatch', 'color'],
  ['gap', 'dimension', ['space', 'gap', 'inset', 'pad', 'padding', 'stack', 'cluster', 'field-group', 'pitch', 'offset']],
  ['radius', 'dimension', ['radius']],
  ['border', 'dimension', ['border', 'edge', 'thickness', 'stroke']],
  ['blur', 'dimension', ['blur']],
  ['font-size', 'dimension', ['type.size', 'type-size', 'initials-size', 'optical']],
  ['line-height', 'dimension', ['type.line', 'type-line', 'line']],
  ['distance', 'dimension', ['distance']],
  ['size', 'dimension'],
  ['font-family', 'fontFamily'],
  ['font-weight', 'fontWeight'],
  ['duration', 'duration'],
  ['easing', 'cubicBezier'],
  ['opacity', 'number', ['opacity', 'alpha']],
  ['saturation', 'number', ['saturation']],
  ['angle', 'number', ['angle', 'degrees']],
  ['fraction', 'number', ['ratio', 'fraction', 'position', 'coverage', 'falloff', 'at']],
  ['scale', 'number', ['scale', 'factor']],
  ['stack', 'number', ['stack']],
  ['spring', 'number', ['spring']],
  ['tracking', 'number', ['tracking']],
  ['word-spacing', 'number', ['word-spacing']],
  ['feature', 'number', ['feature']],
] as const;

type KindToken = Pick<CatalogToken, 'path' | 'type'>;

function matchedKind(token: KindToken, family: string) {
  const words = `${family}.${token.path}`.replace(/([a-z])([A-Z])/gu, '$1-$2').toLowerCase();
  return rules.find((rule) => rule[1] === token.type &&
    (rule.length === 2 || rule[2].some((word) => new RegExp(`(?:^|[.-])${word.replaceAll('.', '\\.')}(?:[.-]|$)`, 'u').test(words))))?.[0];
}

export function specimenKind(token: KindToken, family = '', resolvedBase?: KindToken) {
  return matchedKind(token, family) ?? (resolvedBase && matchedKind(resolvedBase, '')) ?? 'value';
}
