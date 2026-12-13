// The preset resolves theme values. The token build keeps the same parts as live CSS references.
export function surfaceShadows(layers, read) {
  const ink = read?.('primitives.shared.surface.shadow.ink');
  const x = read?.('base.space.px-0');
  const values = {};
  for (const [layer, group] of Object.entries(layers)) {
    if (group === null) continue;
    values[layer] = read ? ['wide', 'close'].map(part => {
      const value = key => read(group + '.' + part + '-' + key);
      return `${x} ${value('offset-y')} ${value('blur')} color-mix(in srgb, ${ink} calc(${value('opacity')} * 100%), transparent)`;
    }).join(', ') : 'none';
  }
  return values;
}
