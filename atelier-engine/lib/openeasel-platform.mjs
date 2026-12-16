// What a recipe may hold on each platform it is generated for. Every recipe check
// (practice and portable grammar, style targets, sample actions) reads this one table.
//
// Mobile and desktop are two interfaces (Daniel, 2026-12-08), so the engine always
// knows which one it generates. A touch screen has no pointer resting on a part: a
// mobile recipe has no hover state, no hover-only hint (the title attribute), and its
// samples press by touch or focus by keyboard. A shared recipe is generated once per
// platform, so generation asks for desktop or mobile.
export const grammar = Object.freeze({
  desktop: Object.freeze({
    states: Object.freeze(['default', 'hover', 'focus', 'pressed', 'disabled', 'current', 'selected']),
    actions: Object.freeze(['hover', 'focus', 'press']),
    hoverOnly: Object.freeze([]),
  }),
  mobile: Object.freeze({
    states: Object.freeze(['default', 'focus', 'pressed', 'disabled', 'current', 'selected']),
    actions: Object.freeze(['focus', 'press']),
    hoverOnly: Object.freeze(['title']),
  }),
});

const touch = 'a touch screen has no pointer resting on a part';

// Each check returns null when the grammar allows the item, or the reason it does not.
export function platformRefusal(platform) {
  if (Object.hasOwn(grammar, platform)) return null;
  if (platform === 'shared') {
    return 'platform shared cannot be generated; a shared recipe is generated once per platform, so declare desktop or mobile';
  }
  return `platform ${JSON.stringify(platform)} is not a generation platform; declare desktop or mobile`;
}

export function stateRefusal(platform, state) {
  const refusal = platformRefusal(platform);
  if (refusal) return refusal;
  if (grammar[platform].states.includes(state)) return null;
  if (state === 'hover') return `hover is not a ${platform} state; ${touch}, so bind pressed or focus`;
  return `${JSON.stringify(state)} is not a ${platform} state; use one of ${grammar[platform].states.join(', ')}`;
}

export function actionRefusal(platform, type) {
  const refusal = platformRefusal(platform);
  if (refusal) return refusal;
  if (grammar[platform].actions.includes(type)) return null;
  if (type === 'hover') return `hover is not a ${platform} sample action; ${touch}, so sample press or focus`;
  return `${JSON.stringify(type)} is not a ${platform} sample action; use one of ${grammar[platform].actions.join(', ')}`;
}

export function fieldRefusal(platform, field) {
  if (!grammar[platform]?.hoverOnly.includes(field)) return null;
  return `${field} shows only on hover and ${touch}; a ${platform} recipe shows its hint as text`;
}
