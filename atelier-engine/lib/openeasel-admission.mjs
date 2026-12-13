// Catalog entries may be approved for a narrower use than compiled delivery.
export function admit(recipe) {
  if (recipe?.version === 1 || recipe?.version === 2) return null;
  const gaps = new Set(['missing supported portable recipe version']);
  function inspect(node) {
    if (!node || typeof node !== 'object') return;
    const declaration = node.$extensions?.['app.caelos'];
    if (declaration?.status === 'partial') {
      gaps.add('partial declaration requires a complete reviewed structure and behavior contract');
      if (declaration.madeOf?.length) gaps.add('supply the pinned dependency closure');
    }
    for (const [key, value] of Object.entries(node)) if (!key.startsWith('$')) inspect(value);
  }
  inspect(recipe);
  return { status: 'incomplete', gaps: [...gaps] };
}
