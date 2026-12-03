export function templateSample(kind, recipes = {}) {
  if (recipes[kind]) return structuredClone(recipes[kind]);
  return {
    tier: 2,
    name: `controls.shared.fixture-${kind}`,
    componentName: `Fixture${kind[0].toUpperCase()}${kind.slice(1)}`,
    className: `fixture-${kind}`,
    record: {
      kind,
      contents: ['content'],
      layerOrder: ['content'],
      madeOf: ['controls.shared.fixture-button'],
      variants: { variant: ['default'] },
      defaultVariants: { variant: 'default' },
      states: [],
      statePaints: {
        default: {
          default: { foreground: '{tone.default.foreground}' },
        },
      },
    },
  };
}
