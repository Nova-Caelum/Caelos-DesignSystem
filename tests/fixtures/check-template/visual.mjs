export const requiredFields = ['kind', 'layerOrder'];
export const contract = {
  role: 'visual',
  roleAt: 'root',
  layers: 'record',
  states: [],
  parts: [],
  innerRoles: [],
  contentSlot: false,
};

export function validate() {
  return null;
}

export function render({ className, name }) {
  return {
    tsx: `export function Fixture() { return <span className="${className}" data-entry="${name}" />; }`,
    css: `.${className} { color: var(--fixture-color); }`,
  };
}
