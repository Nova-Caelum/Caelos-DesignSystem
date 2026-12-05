export const requiredFields = ['kind'];
export const contract = {
  role: 'button',
  roleAt: 'root',
  layers: 'record',
  states: [],
  parts: [],
  innerRoles: ['tab'],
  contentSlot: false,
};
export function validate() { return null; }
export function render() {
  return {
    tsx: '<button data-entry="fixture">Fixture</button>',
    css: '',
  };
}
