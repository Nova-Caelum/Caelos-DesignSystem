import {installedFamilies} from './openeasel-match.mjs'

// Inventory all installed mounts, including those which have no local CSS.
// Class agreement identifies candidates only. Never infer a site from labels,
// DOM order, or a platform from the presence of a shared-looking class.
export function inspectControls(replay, scopes, catalog) {
  const occurrences = replay.closure.inventory.occurrences
  const files = new Set(replay.runtime.files)
  const parts = new Map()
  for (const item of occurrences) {
    if (item.role!=='class' || item.id!==item.winner) continue
    const parent = item.via[0]
    if (!parts.has(parent)) parts.set(parent,[])
    parts.get(parent).push(item.moduleRef?.compiled ?? (!item.moduleRef ? item.raw : null))
  }
  const signatures = new Map()
  for (const item of occurrences) {
    if (item.role!=='className' || item.id!==item.winner || !files.has(item.file)) continue
    const tokens = parts.get(item.id)
    if (!tokens?.length || tokens.includes(null)) continue
    const key = JSON.stringify([item.path[0],tokens])
    if (!signatures.has(key)) signatures.set(key,[])
    signatures.get(key).push(item.id)
  }

  const families = installedFamilies(catalog,replay.platform)
  return scopes.flatMap(({frame,facts})=>{
    const mounts = []
    const {sample,controls} = frame
    for (const [ordinal,element] of frame.elements.entries()) {
      const tokens = element.classes?.split(/\s+/) ?? []
      const names = tokens.filter(t=>t.startsWith('kit-'))
      if (!names.length) continue
      const control = controls?.[mounts.length]
      if (controls!==undefined && (control?.ordinal!==ordinal ||
          JSON.stringify(control.names)!==JSON.stringify(names))) throw Error('installed mount mismatch')
      const sites = signatures.get(JSON.stringify([element.tag,tokens])) ?? []
      const candidates = families(element)
      const missing = names.filter(name=>!control?.roots.some(r=>r.selector==='.'+name))
      const overrides = new Map()
      const unknown = []
      for (const root of control?.roots ?? []) {
        if (!names.some(name=>root.selector==='.'+name)) throw Error('foreign installed selector')
        for (const slot of root.slots) {
          const {key,winningKey,file,occurrence} = slot
          if (!file || !winningKey || (!occurrence && files.has(file))) unknown.push({index:root.index,key})
          if (!occurrence) continue
          const index = frame.rows.findIndex(row=>row.ordinal===ordinal && row.occurrence===occurrence)
          if (index<0) throw Error('foreign installed winner')
          if (!facts[index]) {
            unknown.push({index:root.index,key})
            continue
          }
          if (!facts[index].slots.some(s=>s.key===winningKey && s.wins && s.file===file &&
              s.winnerOccurrence===occurrence && s.winner===slot.winner))
            throw Error('inconsistent installed winner')
          const id = JSON.stringify([winningKey,occurrence])
          if (!overrides.has(id)) overrides.set(id,{winningKey,occurrence,roots:[]})
          overrides.get(id).roots.push({index:root.index,key})
        }
      }
      const reasons = []
      if (!control) reasons.push('missing observation')
      if (missing.length) reasons.push('unverified installed class')
      if (unknown.length) reasons.push('unknown cascade')
      if (sites.length!==1) reasons.push(sites.length?'ambiguous site':'unknown site')
      if (candidates.length!==1 || candidates[0].variants.length!==1) reasons.push('unresolved recipe')
      if (candidates.some(c=>![replay.platform,'shared'].includes(c.platform))) reasons.push('recipe platform')
      if (overrides.size) reasons.push('local override')
      reasons.push('whole component review')
      mounts.push({sample,ordinal,names,sites,candidates,missing,unknown,
        interaction:{current:element.current,disabled:element.disabled,visible:element.visible,
          state:control?.state??null,pseudo:control?.pseudo??null},
        overrides:[...overrides.values()],reasons})
    }
    if (controls!==undefined && mounts.length!==controls.length) throw Error('extra installed mount')
    return mounts
  })
}
