// Mobile recipes for Overline and Alert, written in the portable grammar with
// canon catalog roles only. They are accept cases for the mobile grammar and the
// inputs of the switch-on generation tests.
//
// Overline follows the prototype's FlowNavigation "overline" style
// (components/flow-nav/flow-nav.module.css): icon-only buttons in a list, the
// current one wears text-supporting, the others text-tertiary, and a bar marks the
// current item. Its icons, the bar's geometry (absolute inset, height, bottom
// corners only, scale and fade), the list's flex spacing and the slot sizes are not
// expressible: the grammar has no icon part and the generator emits paint and
// spacing properties only (layout is the separate option B row).
//
// Alert has no mobile design in canon: the catalog Alert is the dark desktop entry
// (overlays.shared.alert, platform desktop). The mobile recipe keeps its parts and
// binds only the two shared typography tones; every size, radius and padding is a
// placeholder until Daniel sets mobile values (K16).
export const overline = {
  version: 2, id: 'overline', platform: 'mobile', kind: 'navigation',
  props: {
    label: { type: 'string', default: 'Primary' },
    active: { type: 'string', optional: true },
    items: { type: 'list', fields: {
      id: { type: 'string' }, label: { type: 'string' }, disabled: { type: 'boolean', default: false },
    } },
  },
  actions: { onSelect: ['string'] },
  root: { id: 'nav', tag: 'nav', name: 'label', children: [
    { id: 'list', tag: 'ul', children: [
      { id: 'slot', tag: 'li', repeat: 'items', key: 'item.id', children: [
        { id: 'item', tag: 'button', name: 'item.label', current: { eq: ['active', 'item.id'] },
          disabled: 'item.disabled', activate: { action: 'onSelect', args: ['item.id'] }, children: [
            { id: 'bar', tag: 'span', when: { eq: ['active', 'item.id'] } },
          ] },
      ] },
    ] },
  ] },
};

export const overlineStyles = [
  { node: 'item', role: '{sys.color.text-tertiary}' },
  { node: 'item', role: '{sys.color.text-supporting}' },
  { node: 'bar', role: '{sys.color.text-supporting}' },
];

export const overlineBindings = [
  { part: 'item', state: 'default', property: 'color', pointer: '/styles/0/role' },
  { part: 'item', state: 'current', property: 'color', pointer: '/styles/1/role' },
  { part: 'bar', state: 'default', property: 'background-color', pointer: '/styles/2/role' },
];

export const alert = {
  version: 2, id: 'alert', platform: 'mobile', kind: 'alert',
  props: {
    title: { type: 'string' },
    body: { type: 'string' },
    pending: { type: 'boolean', default: false },
  },
  actions: { onAllow: [], onDeny: [] },
  root: { id: 'root', tag: 'section', name: 'title', children: [
    { id: 'title', tag: 'h2', text: 'title' },
    { id: 'body', tag: 'p', text: 'body' },
    { id: 'actions', tag: 'div', children: [
      { id: 'deny', tag: 'button', disabled: 'pending', text: { literal: 'Deny' },
        activate: { action: 'onDeny', args: [] } },
      { id: 'allow', tag: 'button', disabled: 'pending', text: { literal: 'Allow' },
        activate: { action: 'onAllow', args: [] } },
    ] },
  ] },
};

export const alertStyles = [
  { node: 'title', role: '{primitives.shared.typography.tone.default}' },
  { node: 'body', role: '{primitives.shared.typography.tone.muted}' },
];

export const alertBindings = [
  { part: 'title', state: 'default', property: 'color', pointer: '/styles/0/role' },
  { part: 'body', state: 'default', property: 'color', pointer: '/styles/1/role' },
];

// Values the mobile recipes need that have no canon mobile home. Each is a
// placeholder for Daniel's ruling, never an invented number.
export const placeholders = {
  overline: ['bar height (prototype: base.space.px-3)', 'bar corner radius (prototype: bottom corners, base.radius.px-22)',
    'item top padding (prototype: base.space.px-3)', 'indicator height (prototype: base.size.px-42)',
    'slot width', 'icon size', 'touch target min-height'],
  alert: ['title size', 'title weight', 'body size', 'line heights', 'root radius', 'root padding',
    'action gap', 'button height'],
};

const declared = { platform: 'shared', status: 'canon', lifecycle: 'promoted' };

// The two rulings the real catalog still lacks for these recipes: every token on a
// bound role's alias chain states its platform, and each binding names the catalog
// purpose it fills. This stands in for them so the tests can show the mobile path
// end to end. It is never written to disk.
export function withRulings(catalog, styles, bindings) {
  const copy = structuredClone(catalog);
  copy.purposes = {};
  for (let reference of styles.map(({ role }) => role)) {
    while (typeof reference === 'string' && /^\{[^{}]+\}$/.test(reference)) {
      const leaf = reference.slice(1, -1).split('.').reduce((node, key) => node?.[key], copy);
      leaf.$extensions = { ...leaf.$extensions, 'app.caelos': { ...leaf.$extensions?.['app.caelos'], ...declared } };
      reference = leaf.$value;
    }
  }
  const purposed = bindings.map((row, i) => {
    const key = [row.part, row.state, row.property].join('-');
    copy.purposes[key] = styles[i].role;
    return { ...row, purpose: '/purposes/' + key };
  });
  return { catalog: copy, bindings: purposed };
}
