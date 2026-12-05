export const requiredFields = ['kind', 'layerOrder'];

export const contract = {
  role: 'status',
  roleAt: 'root',
  layers: 'record',
  states: ['aria-atomic', 'aria-live'],
  parts: ['detail', 'message', 'title'],
  innerRoles: [],
  contentSlot: true,
};

const quote = (value) => JSON.stringify(String(value));

function nestedLayers(layerOrder, entryName, content) {
  let result = content;
  for (let index = layerOrder.length - 1; index >= 0; index -= 1) {
    const layer = layerOrder[index];
    result =
      '<span data-entry=' + quote(entryName) + ' data-layer=' + quote(layer) + '>\n' +
      result +
      '\n</span>';
  }
  return result;
}

function indent(text, spaces) {
  const pad = ' '.repeat(spaces);
  return text
    .split('\n')
    .map((line) => pad + line)
    .join('\n');
}

export function validate({ record }) {
  if (!Array.isArray(record.layerOrder) || record.layerOrder.length === 0) {
    return { field: 'layerOrder', reason: 'status.layerOrder must be a non-empty array.' };
  }
  return null;
}

export function render({ className, componentName, name, record }) {
  const layers = nestedLayers(record.layerOrder, name, '{children}');
  const source = [
    "import type { HTMLAttributes, ReactNode } from 'react';",
    '',
    'export type ' + componentName + "Props = Omit<HTMLAttributes<HTMLDivElement>, 'children'> & {",
    "  live?: 'off' | 'polite' | 'assertive';",
    '  atomic?: boolean;',
    '  children?: ReactNode;',
    '};',
    '',
    'export function ' + componentName + '({ live = "polite", atomic = true, children, ...props }: ' + componentName + 'Props) {',
    '  return (',
    '    <div',
    '      {...props}',
    '      aria-atomic={atomic}',
    '      aria-live={live}',
    "      className={[" + quote(className) + ", props.className].filter(Boolean).join(' ')}",
    '      data-entry=' + quote(name),
    '      role="status"',
    '    >',
    indent(layers, 6),
    '    </div>',
    '  );',
    '}',
  ].join('\n');

  return {
    tsx: source + '\n',
    css: '/* Status paint is supplied by catalog layer variables. */\n',
  };
}
