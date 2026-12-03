export const requiredFields = ['kind', 'layerOrder'];
export const contract = {
  role: 'img',
  roleAt: 'root',
  layers: 'fixed',
  states: [],
  parts: [],
  innerRoles: [],
  contentSlot: false,
};

export function validate() {
  return null;
}

export function render({ className, name, record }) {
  return {
    tsx: `export function Fixture() { return <span role="img" className="${className}" data-entry="${name}"><span data-layer="${record.layerOrder[0]}" /></span>; }`,
    css: '',
  };
}
