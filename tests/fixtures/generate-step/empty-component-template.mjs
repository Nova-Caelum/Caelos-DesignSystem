export const requiredFields = ['kind'];

export const contract = {
  role: 'status',
  roleAt: 'root',
  layers: 'fixed',
  states: [],
  parts: [],
  innerRoles: [],
  contentSlot: false,
};

export function render({ className, componentName, name }) {
  return {
    tsx: `import type { HTMLAttributes } from 'react';
import './${componentName}.css';

export type ${componentName}Props = HTMLAttributes<HTMLDivElement>;

export function ${componentName}(props: ${componentName}Props) {
  return <div {...props} className={[${JSON.stringify(className)}, props.className].filter(Boolean).join(' ')} data-entry=${JSON.stringify(name)} role="status" />;
}
`,
    css: `/* ${name} intentionally has no generated paint. */\n`,
  };
}
