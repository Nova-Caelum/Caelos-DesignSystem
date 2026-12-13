import {selectorState} from './openeasel-states.mjs'

// Pure validation shared by the observer and the catalog-only process.
// A valid receipt still needs independent pins and a trusted observation run.
const digest = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
const text = s => typeof s === 'string' && !!s.trim()
const dimension = n => Number.isInteger(n) && n >= 1 && n <= 4096

export function coverage(frames) {
  if (frames.some(f => f.status === 'winner' && f.visible)) return 'visible-winner'
  return !frames.some(f => f.status === 'winner') && frames.some(f => f.status === 'loser')
    ? 'overridden' : 'unresolved'
}

export function validRenderer(value) {
  return value && Object.keys(value).length === 3 && [1,2].includes(value.deviceScaleFactor) &&
    ['light','dark'].includes(value.colorScheme) && value.reducedMotion === 'reduce'
}

export function validSurvey(draft, platform) {
  const {files,entry,order,renderer,recipe,samples,places} = draft
  if (draft.kind !== 'survey' || draft.version !== 1 || draft.platform !== platform ||
      !Array.isArray(draft.gaps) || draft.gaps.length || !text(draft.revision) || !digest(draft.requestPin) ||
      !Array.isArray(order) || order.length !== 1 || !text(entry) || !order[0]?.endsWith('.css') ||
      entry === order[0] || !Array.isArray(files) || files.length !== 2 ||
      ![entry,order[0]].every(name => files.some(f => f.file === name && digest(f.sha256))) ||
      !text(draft.browser) || draft.fonts !== 'browser-default' || !validRenderer(renderer) ||
      !Array.isArray(draft.context) || !Array.isArray(draft.structure) || !draft.structure.length ||
      recipe?.platform !== platform || !Array.isArray(places) || !places.length ||
      !Array.isArray(samples) || !samples.length || samples.length > 12) return false

  const parts = new Map()
  function add(node) {
    if (!text(node?.id) || parts.has(node.id) || parts.size >= 32) return false
    parts.set(node.id,node.tag)
    return Array.isArray(node.children) && node.children.every(add)
  }
  if (!add(recipe.root)) return false
  const ids = new Map()
  for (const {id,width,height,fixture,action} of samples) {
    if (!text(id) || ids.has(id) || !dimension(width) || !dimension(height) || !digest(fixture) ||
        (action !== null && (!parts.has(action?.part) || !['hover','focus','press'].includes(action.type)))) return false
    ids.set(id,action)
  }
  const winners = new Map(), active = [], seen = new Set()
  for (const {occurrence,property,file,frames,coverage:label,part,state,sourceState,selectors,variant} of places) {
    if (!Array.isArray(selectors) || selectors.length !== 1 || !text(selectors[0])) return false
    const parsed = selectorState(selectors[0])
    if (!parsed && sourceState !== undefined) return false
    const single = (list,value) => Array.isArray(list) && list.length === 1 && list[0] === value
    if (parsed && (part !== parsed.base || !single(variant,parsed.base) ||
        (parsed.raw ? !single(sourceState,parsed.raw) || !single(state,parsed.state) :
          sourceState !== undefined || !Array.isArray(state) || state.length))) return false
    if (seen.has(occurrence) || !text(occurrence) || !text(property) || file !== order[0] ||
        !Array.isArray(frames) || label === 'unresolved' || coverage(frames) !== label) return false
    seen.add(occurrence)
    const bySample = new Map()
    for (const f of frames) {
      if (!ids.has(f.sample)) return false
      const targets = bySample.get(f.sample) ?? new Set()
      if (targets.has(f.part) || targets.has(null) || (f.part === null && targets.size)) return false
      targets.add(f.part)
      bySample.set(f.sample,targets)
      if (f.part === null) {
        if (f.status !== 'inactive' || f.winner !== null || f.visible !== null ||
            f.computed !== null || f.box !== undefined) return false
        continue
      }
      const action = ids.get(f.sample)
      if (['hover','focus','pressed'].includes(parsed?.state)) {
        const allowed = parsed.state === 'hover' ? ['hover','press'] : [parsed.state === 'focus' ? 'focus' : 'press']
        if (!allowed.includes(action?.type) || (parts.get(f.part) === 'button' && action.part !== f.part)) return false
      }
      if (!parts.has(f.part) || typeof f.visible !== 'boolean' || typeof f.computed !== 'string' ||
          !['x','y','width','height'].every(k => Number.isFinite(f.box?.[k])) ||
          (f.visible && !(f.box.width > 0 && f.box.height > 0)) ||
          f.status !== (f.winner === occurrence ? 'winner' : 'loser')) return false
      const key = JSON.stringify([f.sample,f.part,property])
      if (f.status === 'winner') {
        if (winners.has(key)) return false
        winners.set(key,f)
      }
      active.push([key,f])
    }
    if (bySample.size !== ids.size) return false
  }
  return active.every(([key,f]) => {
    const w = winners.get(key)
    return w && w.winner === f.winner && w.visible === f.visible && w.computed === f.computed &&
      ['x','y','width','height'].every(k => w.box[k] === f.box[k])
  })
}
