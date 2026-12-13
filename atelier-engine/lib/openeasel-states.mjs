// Only this subset has an observable source action and a matching target.
// The portable generator also supports controlled current and selected states.
const suffixes = Object.freeze({
  default:'', hover:':hover', focus:':focus-visible', pressed:':active', disabled:':disabled'
})

export function selectorState(selector) {
  if (typeof selector !== 'string') return null
  const match = /^(\.[a-zA-Z][\w-]*)(:[a-z-]+)?$/.exec(selector)
  if (!match) return null
  const [,base,raw=''] = match
  const state = Object.keys(suffixes).find(key => suffixes[key] === raw)
  return state ? {base,raw,state} : null
}

export function rawSelector(row) {
  const result = row.selectors?.length === 1 && selectorState(row.selectors[0])
  if (!result || !Array.isArray(row.state)) return null
  return (result.raw ? row.state.length === 1 && row.state[0] === result.raw : !row.state.length) ? result : null
}

// A held mouse press also hovers its target. Keyboard focus is observed
// separately. Parent states and compound selectors are outside this subset.
export function applies({part,state}, {host,action}) {
  if (state === 'default') return true
  if (state === 'disabled') return host?.disabled === true
  if (part !== action?.part) return false
  return action.type === 'press' ? ['hover','pressed'].includes(state) : state === action.type
}
