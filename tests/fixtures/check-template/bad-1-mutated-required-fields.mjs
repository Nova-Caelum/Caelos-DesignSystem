export const requiredFields = ['kind'];
requiredFields.push('layerOrder');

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
    tsx: `export function Fixture() { return <button className="${className}" data-entry="${name}" />; }`,
    css: `.${className}:focus-visible { outline: none; color: var(--fixture-color); }`,
  };
}
