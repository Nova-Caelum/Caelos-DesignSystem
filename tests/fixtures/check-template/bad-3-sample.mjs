export const requiredFields = ['kind', 'missingField'];
export const contract = {
  role: 'button',
  roleAt: 'root',
  layers: 'record',
  states: [],
  parts: [],
  innerRoles: [],
  contentSlot: false,
};

export function validate() {
  return { field: 'kind', reason: 'fixture validator rejected the recipe' };
}

export function render({ name }) {
  return { tsx: `<button data-entry="${name}" />`, css: '' };
}
