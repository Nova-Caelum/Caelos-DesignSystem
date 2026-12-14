import {hash} from './openeasel-hash.mjs';

const ext = node => node?.$extensions?.['app.caelos'];
const get = (catalog, path) => path.split('.').reduce((node, k) =>
  node && Object.hasOwn(node, k) ? node[k] : undefined, catalog);
const check = (ok, reason) => { if (!ok) throw Error(reason); };
const alias = text => typeof text === 'string' && /^\{([\w.-]+)\}$/.exec(text)?.[1];

// This inventory lives outside the catalog so deleting a recipe never makes
// its checks disappear. It records the reviewed public API, not token values.
export const requiredShared = Object.freeze({
  Alert: {
    path: 'overlays.shared.alert', kind: 'alert', platform: 'desktop',
    entry: '', selector: '.caelos-alert__root', host: 'regions.chat.alertStage',
    members: ['permission', 'question'],
    parts: ['root','head','icon','title','kicker','pager','body','lede','command','actions','choices'],
    states: ['active','open'],
    behavior: {
      host: ['stacking','type','requestId','draftFocus','visibleRequestOnly','preventRepeatedOrComposingEnter'],
      held: {inputs:['pointer','Space','touch'],release:'restoreInteractionState',cancel:'restoreInteractionState',
        disabled:'retainSharedDisabled',controlSkin:'preserve',reducedMotion:'sameFeedback'},
      permission: {allow:'confirmVisibleRequest',shortcut:'Meta+Enter',clarify:'focusDraftKeepPending',deny:'rejectVisibleRequest'},
      question: {identity:['questionId','choiceId'],selection:'aria-pressed',persistence:['reorder','pageChange'],
        other:'focusDraft',pager:'retainDisabledEndpoints'},
    },
    companions: ['AlertStage', 'Button', 'IconButton', 'Card', 'Surface', 'CaelosProvider'],
    slots: {
      'permission.actions.deny': ['text', null, 'dangerText'],
      'permission.actions.clarify': ['tonal', null],
      'permission.actions.allow': ['primary', null],
      'question.pager.previous': ['text', null, 'pager'],
      'question.pager.next': ['text', null, 'pager'],
      'question.choices.answer': ['tonal', 'answerLayout'],
      'question.choices.other': ['tonal', 'answerLayout'],
    },
  },
  FlowNavigation: {
    path: 'patterns.mobile.flowNavigation', kind: 'flowNavigation', platform: 'mobile',
    entry: 'mobile', selector: '.nc-flow', members: ['tonal', 'overline'],
    parts: ['root','destination','glyph','indicator'],
    states: ['default','current','disabled','inert','focus','pressed','cloudFocus','keyboard','reducedMotion'],
    behavior: {
      host: ['kit','density','icons','preference','active','onSelect'],
      items: {count:4,identity:'id',required:['id','label','icon'],unique:true},
      navigation:'Flows',current:'aria-current=page',disabledLabel:{text:'coming soon'},
      inert:'navigation',activation:'onSelect(id)',keyboard:'main[data-keyboard]',
      wash:{ancestor:'body',cloud:'.kit-cloud',focus:['input:focus','textarea:focus']},
    },
    companions: [], slots: {destination: ['text', null]},
  },
});

// Match requires an explicit platform at every edge. Unknown scope can
// inform a draft review, but cannot support a released package. Recompute
// from the current catalog instead of trusting a submitted gap list.
export function unknownSharedPlatforms(catalog, recipe) {
  return recipe.references.filter(key => {
    const node = get(catalog,key);
    // Plain folders have no scope of their own. Discovery already traversed
    // every child, and will refuse an empty or missing folder.
    if (node && !ext(node) && !Object.hasOwn(node,'$value')) return false;
    return ![recipe.platform, 'shared'].includes(ext(node)?.platform);
  });
}

// Look up a complete implementation, never a visually similar leaf. The caller
// specifies only the public API and context. Derive every routing field afresh.
export function discoverSharedRecipe(catalog, {component, platform, mode, member}) {
  const matches = [];
  for (const [tier, groups] of Object.entries(catalog)) {
    for (const [group, entries] of Object.entries(groups)) {
      if (group.startsWith('$')) continue;
      for (const [name, entry] of Object.entries(entries)) {
        const meta = ext(entry);
        if (meta?.implementation?.component === component && meta.platform === platform &&
            meta.modes?.includes(mode) && meta.members) matches.push([tier+'.'+group+'.'+name, meta]);
      }
    }
  }
  check(matches.length === 1, 'missing or ambiguous shared recipe for '+component);
  const [path, meta] = matches[0];
  const {implementation, members, madeOf, behavior, kind, slots, states} = meta;
  const content = meta.contents ?? meta.composition;
  check(kind && slots?.length && states?.length && madeOf?.length && content && behavior &&
    meta.integration === 'bound' && ['draft', 'canon'].includes(meta.status) && Object.keys(members).length &&
    (!member || Object.hasOwn(members, member)), 'incomplete shared recipe '+path);
  check(implementation.name === '@nova-caelum/ui' && /^[a-f0-9]{40}$/.test(implementation.commit) &&
    implementation.companions.every(name => /^[A-Z]\w*$/.test(name)) &&
    new Set([component,...implementation.companions]).size === implementation.companions.length+1,
    'invalid shared implementation '+path);
  const expected = requiredShared[component];
  check(expected && expected.path === path && expected.host === meta.host && expected.kind === kind &&
    expected.entry === implementation.entry && expected.selector === implementation.selector &&
    implementation.source === 'Nova-Caelum/Caelos_staging' && platform === expected.platform &&
    hash(expected.companions) === hash(implementation.companions) &&
    behavior.unavailable === 'retainSharedDisabled' && mode === 'dark' &&
    expected.parts.every(part => slots.includes(part)) &&
    expected.states.every(state => states.includes(state)) &&
    Object.entries(expected.behavior).every(([key,value]) => Object.hasOwn(behavior,key) && hash(behavior[key]) === hash(value)) &&
    Object.keys(members).length === expected.members.length &&
    expected.members.every(m => members[m] && content[m] &&
      (component === 'Alert' ? members[m].material === content[m].material &&
        members[m].tone === content[m].tone && members[m].edge === 'system' &&
        members[m].glow === true : members[m].variant === m && content[m].variant === m)),
    'incomplete or misrouted shared binding '+path);
  const pending = new Set(), references = new Set(), visiting = new Set();
  function visit(key) {
    check(!visiting.has(key), 'cyclic reference '+key);
    if (references.has(key)) return;
    const node = get(catalog,key);
    const record = ext(node);
    check(node && typeof node === 'object' && record?.lifecycle !== 'placeholder', 'unresolved '+key);
    check(!record?.platform || [platform, 'shared'].includes(record.platform), 'wrong platform '+key);
    check(!record?.modes || record.modes.includes(mode), 'wrong mode '+key);
    if (!record && !Object.hasOwn(node,'$value')) {
      const children = Object.keys(node).filter(name => !name.startsWith('$'));
      check(children.length, 'empty dependency '+key);
      visiting.add(key);
      for (const child of children) visit(key+'.'+child);
    } else if (record?.lifecycle !== 'promoted' || record.status !== 'canon') pending.add(key);
    visiting.add(key);
    const target = alias(node.$value);
    if (target) visit(target);
    for (const ref of record?.madeOf ?? []) visit(ref);
    references.add(key);
    visiting.delete(key);
  }
  function scan(value, owned = false) {
    if (typeof value === 'object' && value !== null) {
      for (const v of Object.values(value)) scan(v,owned);
      return;
    }
    if (typeof value !== 'string') return;
    const key = alias(value) || value;
    if (!/^(base|sys|primitives|controls|overlays|patterns|regions)\./.test(key)) return;
    if (owned) check([path,...madeOf].some(p => key === p || key.startsWith(p+'.')), 'undeclared owner '+key);
    visit(key);
  }
  visit(path);
  scan(content,true);
  if (meta.host) {
    visit(meta.host);
    const host = ext(get(catalog,meta.host));
    check(host.madeOf?.includes(path) && host.implementation?.name === implementation.name &&
      host.implementation.version === implementation.version && host.implementation.commit === implementation.commit &&
      implementation.companions.includes(host.implementation.component), 'unbound host '+meta.host);
  }
  // The source of a control dependency is the actual slot in the owning
  // composition. Layout and interaction contracts follow each owner edge.
  const controls = [];
  function bindSlots(node, slot, inheritedVariant) {
    if (!node || typeof node !== 'object') return;
    const variant = node.variant ?? inheritedVariant;
    if (node.owner) {
      const key = node.owner;
      const control = ext(get(catalog,key));
      check(madeOf.includes(key) && control?.kind && control.variants?.variant?.includes(variant),
        'invalid shared control '+slot);
      const common = ext(catalog[key.split('.')[0]]).sharedConstruction;
      check(['default','hover','pressed','focus','disabled'].every(state => control.states?.includes(state)) && control.statePaints?.[variant], 'missing states '+slot);
      for (const state of control.states) {
        const paint = control.statePaints[variant][state];
        check(common.paints[paint], 'unknown paint '+slot+' '+state);
        scan(common.paints[paint]);
      }
      check(Object.keys(control.construction ?? {}).length, 'missing construction '+slot);
      for (const field of Object.values(control.construction)) {
        const [group, name] = field.split('/');
        check(common.parameters[group]?.[name], 'unknown construction '+field);
        scan(common.parameters[group][name]);
      }
      if (node.layout != null) {
        const layout = control[node.layout];
        check(/Layout$/.test(node.layout) && layout?.variant === variant && layout.geometry && layout.selectedInk &&
          [platform,'shared'].includes(layout.platform), 'invalid layout '+slot);
        scan(layout);
      }
      const binding = {slot,owner:key,variant,layout:node.layout ?? null,states:control.states};
      if (node.press != null) {
        // These are named variants of the installed Text button. Only the
        // shared owner knows the paint and its platform. Slots select it.
        const role = node.press, path = key+'.press.'+role;
        const press = ext(get(catalog,path));
        const danger = role === 'dangerText';
        const held = {shadow:'none',glow:'--sys-press-glow-opacity',glowOpacity:'{base.opacity.fraction-0}'};
        const treatment = danger
          ? {...held,foreground:'--nc-danger-control-ink',source:'--sys-sem-danger-text',decoration:'underline'}
          : {...held,foreground:'--nc-ready',source:'--sys-sem-ready',ink:'{sys.color.ready}',decoration:'none'};
        check((danger || role === 'pager') && variant === 'text' && press?.variant === variant &&
          press.platform === platform && press.modes?.includes(mode) && press.held &&
          press.context === (danger ? 'action' : 'pager') && hash(press.held) === hash(treatment) &&
          (danger ? node.danger === true && !node.iconOnly : node.iconOnly === true && !node.danger),
          'invalid held treatment '+slot);
        visit(path);
        scan(press.held);
        binding.press = role;
        binding.held = press.held;
        if (danger) {
          // Desktop approval is scoped to the shared UI. A lifecycle change
          // alone cannot reconcile a missing entry in the master palette.
          const master = get(catalog,'base.color.danger-text');
          const resolved = alias(get(catalog,'sys.color.danger-text')?.$value) === 'base.color.danger-text' &&
            master?.$type === 'color' && ext(master)?.paletteRole === 'danger-text';
          binding.masterPalette = {role:'danger-text',resolved};
          if (resolved) visit('sys.color.danger-text');
          else pending.add(path);
        }
      }
      controls.push(binding);
    }
    for (const [key, child] of Object.entries(node)) bindSlots(child,slot+'.'+key,variant);
  }
  bindSlots(content,path);
  for (const key of madeOf) {
    if (ext(get(catalog,key))?.statePaints) {
      check(controls.some(binding => binding.owner === key), 'control without slot '+key);
    }
  }
  const actual = Object.fromEntries(controls.map(({slot,variant,layout,owner,press}) => {
    check(owner === 'controls.shared.button', 'wrong shared owner '+slot);
    return [slot.slice(path.length+1), press ? [variant,layout,press] : [variant,layout]];
  }));
  check(hash(expected.slots) === hash(actual), 'missing or incorrect control binding '+path);
  return {...implementation,path,platform,mode,members,kind,slots,states,behavior,
    content,host:meta.host ?? null,
    controls,references:[...references].sort(),pending:[...pending].sort(),catalogPin:hash(catalog)};
}
