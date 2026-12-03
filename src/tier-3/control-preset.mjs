import { resolveControlCatalog } from '../tier-2/control-catalog.mjs';
import catalog from '../../token_catalog/02-controls.tokens.json' with { type: 'json' };
const controls = resolveControlCatalog(catalog);
import dark from '../../token_catalog/00-semantic.dark.tokens.json' with { type: 'json' };
import { cloudStyle, tokenWriter, ref, writeCloudVars, materialPreset, materialRecipe } from '../material-preset.mjs';
const {input, button} = controls.controls.shared;
const fieldGroup = 'field';
const surface = button.$extensions['app.caelos'].surfaceTreatment;
const writer = tokenWriter(dark);
writeCloudVars(fieldGroup, input.cloud, writer);
for (const key of ['foreground','focus-foreground','disabled-foreground','bed','default','hover','pressed','success','disabled-bed','tint'])
  writer.add('button-' + key, button[key], key === 'tint');
// D85 primary material: Action Blue mix, Ready-to-Sage wash, Elevated 2 lens and label halo.
for (const key of ['rest-mix','engaged-mix','wash-start','wash-end','wash-angle','wash-clear-at','wash-rest-alpha','wash-engaged-alpha',
  'lens-ink','lens-rest-alpha','lens-engaged-alpha','lens-radius-x','lens-radius-y','halo-ink','halo-inner-blur','halo-outer-blur',
  'halo-rest-inner-alpha','halo-rest-outer-alpha','halo-engaged-inner-alpha','halo-engaged-outer-alpha'])
  writer.add('button-' + key, button[key], /mix$|alpha$|clear-at$|radius-[xy]$/.test(key));
writer.values['--caelos-material-button-wash-angle'] += 'deg';
const glow = group => {
  const role = key => ref(group + '-' + key);
  return [role('inset'), role('inset'), role('focus-glow-blur'),
    'color-mix(in srgb, ' + role('focus-glow-ink') + ' ' + role('focus-glow-opacity') + ', transparent)'].join(' ');
};
for (const [group, tokens] of [[fieldGroup,input],['button',button]]) {
  for (const key of ['focus-glow-blur','focus-glow-ink','focus-glow-opacity','foreground'])
    writer.add(group + '-' + key, tokens[key], key === 'focus-glow-opacity');
}
writer.add('field-hover-foreground', input['hover-foreground']);
writer.add('field-focus-foreground', input['focus-foreground']);
writer.add('button-inset', button['glow-offset']);
for (const [key, value] of Object.entries(surface)) {
  writer.add('button-surface-' + key, {$value:value}, key.endsWith('-alpha') || key === 'glow-opacity');
}
writer.values['--caelos-material-button-surface-angle'] += 'deg';
const finish = key => ref('button-surface-' + key);
const wash = 'linear-gradient(' + finish('angle') + ', ' + ['start','end'].map(end =>
  'color-mix(in srgb, ' + finish('wash-' + end) + ' ' + finish('wash-' + end + '-alpha') + ', transparent)').join(', ') + ')';
const restingGlow = [finish('glow-offset'), finish('glow-offset'), finish('glow-blur'),
  'color-mix(in srgb, ' + finish('glow-ink') + ' ' + finish('glow-opacity') + ', transparent)'].join(' ');
export const fieldSurfaceRecipe = { className: 'caelos-field-surface', base: {
  color: ref('field-foreground'),
  ...cloudStyle(fieldGroup, { color: ref('field-focus-foreground'), boxShadow: glow(fieldGroup) },
    { color: ref('field-hover-foreground') }),
} };
const buttonFill = state => 'color-mix(in srgb, ' + ref('button-' + state) + ' ' + ref('button-tint') + ', ' + ref('button-bed') + ')';
const primaryFill = (ink, mix) => 'color-mix(in srgb, ' + ref('button-' + ink) + ' ' + ref('button-' + mix) + ', ' + ref('button-bed') + ')';
const tinted = (ink, alpha) => 'color-mix(in srgb, ' + ref('button-' + ink) + ' ' + ref('button-' + alpha) + ', transparent)';
const primaryMaterial = state => [
  'radial-gradient(ellipse ' + ref('button-lens-radius-x') + ' ' + ref('button-lens-radius-y') + ' at 50% 50%, ' +
    tinted('lens-ink', 'lens-' + state + '-alpha') + ', transparent 100%)',
  'linear-gradient(' + ref('button-wash-angle') + ', ' + tinted('wash-start', 'wash-' + state + '-alpha') + ', transparent ' +
    ref('button-wash-clear-at') + ', ' + tinted('wash-end', 'wash-' + state + '-alpha') + ')',
].join(', ');
const labelHalo = state => ['inner', 'outer'].map(layer =>
  '0 0 ' + ref('button-halo-' + layer + '-blur') + ' ' + tinted('halo-ink', 'halo-' + state + '-' + layer + '-alpha')).join(', ');
export const primaryButtonInkRecipe = { className: 'caelos-primary-button-ink', base: {
  color: ref('button-foreground'), backgroundColor: primaryFill('default', 'rest-mix'),
  backgroundImage: primaryMaterial('rest'), boxShadow: restingGlow, textShadow: labelHalo('rest'),
  // D85: Hover and Focus keep the cream label on a brighter fill; the blue-label treatment belongs to Tonal and Text.
  '&:is(:hover, :focus-visible):not(:active, :disabled, [data-state=success])': {
    backgroundColor: primaryFill('hover', 'engaged-mix'), backgroundImage: primaryMaterial('engaged'),
    boxShadow: glow('button'), textShadow: labelHalo('engaged'),
  },
  '&:active:not(:disabled)': {backgroundColor: buttonFill('pressed'), backgroundImage: wash, textShadow: 'none'},
  '&[data-state=success]:not(:active, :disabled)': {backgroundColor: buttonFill('success'), backgroundImage: 'none', boxShadow: 'none', textShadow: 'none'},
  '&:disabled': { color: ref('button-disabled-foreground'), backgroundColor: ref('button-disabled-bed'), backgroundImage: 'none', boxShadow: 'none', textShadow: 'none' },
} };
// Each paint parameter comes directly from the catalog's lower-tier references.
const statePaints = button.$extensions['app.caelos'].statePaints;
for (const style of ['tonal', 'text']) for (const [state, paint] of Object.entries(statePaints[style])) {
  for (const [key, value] of Object.entries(paint)) {
    const name = style + '-' + state + '-' + key;
    writer.add(name, {$value: value}, /Opacity$|Alpha$|^falloffAt$/.test(key));
    if (key === 'angle') writer.values['--caelos-material-' + name] += 'deg';
  }
}
const stateRole = (style, state) => key => ref(style + '-' + state + '-' + key);
function textGlow(state) {
  const role = stateRole('text', state);
  return [role('glowOffset'), role('glowOffset'), role('glowBlur'),
    'color-mix(in srgb, ' + role('glowInk') + ' ' + role('glowOpacity') + ', transparent)'].join(' ');
}
function tonalWash(state) {
  const role = stateRole('tonal', state);
  return {
    backgroundColor: 'color-mix(in srgb, ' + role('fill') + ' ' + role('fillOpacity') + ', transparent)',
    backgroundImage: 'linear-gradient(' + role('angle') + ', ' + ['Start','End'].map(end =>
      'color-mix(in srgb, ' + role('wash' + end) + ' ' + role('wash' + end + 'Alpha') + ', transparent)').join(', ') + ')',
  };
}
const engaged = '&:is(:hover, :focus-visible):not(:active, :disabled, [data-state=success])';
const pressed = '&:active:not(:disabled, [data-state=success])';
const succeeded = '&[data-state=success]:not(:disabled)';
export const tonalButtonInkRecipe = { className: 'caelos-tonal-button-ink', base: {
  ...materialRecipe.base,
  color: stateRole('tonal','default')('foreground'), ...tonalWash('default'), boxShadow: 'none',
  [engaged]: {color: ref('button-focus-foreground'), boxShadow: glow('button')},
  [pressed]: {...materialRecipe.variants.texture.glass, color: stateRole('tonal','pressed')('foreground'), boxShadow: 'none'},
  [succeeded]: {...tonalWash('success'), color: stateRole('tonal','success')('foreground'), boxShadow: 'none', backdropFilter: 'none'},
  '&:disabled': {color: stateRole('tonal','disabled')('foreground'), backgroundColor: stateRole('tonal','disabled')('fill'), backgroundImage: 'none', boxShadow: 'none', backdropFilter: 'none'},
} };
export const textButtonInkRecipe = { className: 'caelos-text-button-ink', base: {
  color: stateRole('text','default')('foreground'), background: 'transparent', boxShadow: 'none', textShadow: 'none',
  [engaged]: {color: stateRole('text','hover')('foreground'), textShadow: textGlow('hover')},
  [pressed]: {color: stateRole('text','pressed')('foreground'), textShadow: 'none', textDecorationLine: button.$extensions['app.caelos'].stateDecorations.text.pressed},
  [succeeded]: {color: stateRole('text','success')('foreground'), textShadow: 'none'},
  '&:disabled': {color: stateRole('text','disabled')('foreground'), textShadow: 'none'},
} };
export const controlPreset = {
  name: 'caelos-controls', presets: [materialPreset],
  globalCss: { ...materialPreset.globalCss, ':root, [data-theme="dark"]': { ...materialPreset.globalCss[':root, [data-theme="dark"]'], ...writer.values } },
  theme: { extend: { recipes: { fieldSurface: fieldSurfaceRecipe, primaryButtonInk: primaryButtonInkRecipe, tonalButtonInk: tonalButtonInkRecipe, textButtonInk: textButtonInkRecipe } } },
};
