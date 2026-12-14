export const requiredFields = ['members', 'slots', 'states', 'contents', 'behavior', 'implementation.component', 'host'];
export const contract = {
  role: 'group', roleAt: 'root', layers: 'fixed', parts: [], states: [], innerRoles: [], contentSlot: false,
};
export const shared = true;

export function validate({ record }) {
  if (record.implementation?.component !== 'Alert' || record.implementation.entry !== '' ||
      !['permission','question'].every(key => record.members?.[key] && record.contents?.[key])) {
    return { field: 'members', reason: 'Alert requires the shared Permission and Question bindings' };
  }
  return null;
}

export function render({ name, componentName, record }) {
  const source = JSON.stringify(record.implementation.name);
  return {
    tsx: `import { Alert as SharedAlert } from ${source};
import type { ComponentProps } from "react";
import "./${componentName}.css";

export const AlertMembers = ${JSON.stringify(record.members, null, 2)} as const;
export function ${componentName}(props: ComponentProps<typeof SharedAlert>) {
  return <SharedAlert {...props} data-entry="${name}" role="group" />;
}
`,
    css: `@import "${record.implementation.name}/styles.css";\n`,
  };
}
