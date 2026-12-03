export const requiredFields = ['kind', 'layerOrder'];
export const contract = {
  role: 'button',
  roleAt: 'root',
  layers: 'record',
  states: [],
  parts: [],
  innerRoles: [],
  contentSlot: true,
};

export function validate() {
  return null;
}

export function render({ className, name, record }) {
  return {
    tsx: `export function Fixture({ selected }) { return <button className="${className}" data-entry="${name}"><span data-layer="${record.layerOrder[0]}">{selected.content}</span></button>; }`,
    css: '',
  };
}
