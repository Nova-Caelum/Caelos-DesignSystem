export const requiredFields = ['kind'];
export const contract = {
  role: 'button',
  roleAt: 'root',
  layers: 'record',
  states: ['focus-visible'],
  parts: [],
  innerRoles: [],
  contentSlot: false,
};

export function validate() {
  return null;
}

export function render({ className, name }) {
  return {
    tsx: `<button className="${className}" data-entry="${name}" />`,
    css: `.${className}:focus-visible { color: var(--fixture-color); }`,
  };
}
