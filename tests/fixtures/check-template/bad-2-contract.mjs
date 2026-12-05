export const requiredFields = ['kind'];
export const contract = {
  role: 'command',
  roleAt: -1,
  layers: 'paint',
  states: ['not-a-state'],
  parts: ['control', 42],
  innerRoles: [],
  contentSlot: false,
};

export function validate() {
  return null;
}

export function render({ name }) {
  return { tsx: `<button data-entry="${name}" />`, css: '' };
}
