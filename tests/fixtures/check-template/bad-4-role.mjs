export const requiredFields = ['kind'];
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
  return null;
}

export function render({ name }) {
  return { tsx: `<div data-entry="${name}" />`, css: '' };
}
