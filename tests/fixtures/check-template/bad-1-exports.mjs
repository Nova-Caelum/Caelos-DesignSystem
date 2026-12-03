export const requiredFields = [];
export const contract = {
  role: 'button',
  roleAt: 'root',
  layers: 'record',
  states: [],
  parts: [],
  innerRoles: [],
};

export function render({ name }) {
  return { tsx: `<button data-entry="${name}" />`, css: '' };
}
