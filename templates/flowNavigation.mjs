export const requiredFields = ['members', 'slots', 'states', 'composition', 'behavior', 'implementation.component'];
export const contract = {
  role: 'navigation', roleAt: 'root', layers: 'fixed', parts: [], states: [], innerRoles: [], contentSlot: false,
};
export const shared = true;

export function validate({ record }) {
  if (record.implementation?.component !== 'FlowNavigation' || record.implementation.entry !== 'mobile' ||
      !['overline','tonal'].every(key => record.members?.[key]?.variant === key && record.composition?.[key])) {
    return { field: 'members', reason: 'FlowNavigation requires the shared Overline and Tonal bindings' };
  }
  return null;
}

export function render({ name, componentName, record }) {
  const { name: pkg, entry } = record.implementation;
  return {
    tsx: `import { FlowNavigation as Navigation } from "${pkg}/${entry}";
import type { ComponentProps, ComponentType } from "react";
import "./${componentName}.css";

export const FlowNavigationMembers = ${JSON.stringify(record.members, null, 2)} as const;
type Props = ComponentProps<typeof Navigation>;
// Navigation is a native nav. No additional host or interactive layer.
const SharedNavigation: ComponentType<Props & { role: "navigation" }> = Navigation;
export function ${componentName}(props: Props) {
  return <SharedNavigation {...props} data-entry="${name}" role="navigation" />;
}
`,
    css: `@import "${pkg}/styles.css";\n@import "${pkg}/${entry}.css";\n`,
  };
}
