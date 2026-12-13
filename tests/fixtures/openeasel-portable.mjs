// Synthetic examples built from the public desktop grammar.
export const choices = {
  version: 2, id: 'choices', platform: 'desktop',
  props: {
    label: { type: 'string', default: 'Choices' },
    active: { type: 'string', optional: true },
    items: { type: 'list', fields: {
      id: { type: 'string' }, name: { type: 'string' }, hint: { type: 'string', optional: true },
      disabled: { type: 'boolean', default: false },
    } },
  },
  actions: { onSelect: ['string'] },
  variants: ['standard', 'quiet'], variant: 'standard', overrides: ['label'],
  root: { id: 'n1', tag: 'nav', name: 'label', children: [
    { id: 'n2', tag: 'button', repeat: 'items', key: 'item.id', text: 'item.name',
      title: 'item.hint', disabled: 'item.disabled', selected: { eq: ['active', 'item.id'] },
      activate: { action: 'onSelect', args: ['item.id'] } },
  ] },
};

export const quiet = {
  version: 2, id: 'quiet', platform: 'desktop', parent: 'choices',
  delta: { variant: 'quiet', defaults: { label: 'More choices' } },
};

export const notice = {
  version: 2, id: 'notice', platform: 'desktop',
  props: {
    title: { type: 'string' },
    show: { type: 'boolean', default: true },
    suffix: { type: 'slot', min: 0, max: 1, tags: ['span', 'strong'] },
    count: { type: 'number' },
    pending: { type: 'boolean' },
  },
  actions: { onDismiss: ['number'] },
  root: { id: 'notice', tag: 'section', name: 'title', children: [
    { id: 'heading', tag: 'h2', text: 'title' },
    { id: 'trailing', tag: 'span', slot: 'suffix' },
    { id: 'dismiss', tag: 'button', when: 'show', disabled: 'pending',
      text: { literal: 'Dismiss' }, activate: { action: 'onDismiss', args: ['count'] } },
  ] },
};
