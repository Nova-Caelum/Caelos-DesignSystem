import {sourceElements} from './craft-anchors.mjs'

// A ledger of authored JSX, independent of the requested behaviours, host copy,
// render order and number of samples. Retain both losing and projected actions.
export function projectElements(replay, source) {
  const bySite = new Map(), actions = new Map()
  for (const item of replay.closure.inventory.occurrences) {
    if (!item.via.length) bySite.set(item.id,item)
    if (item.role!=='action' || item.path.length!==2) continue
    const site = item.via[0] ?? item.id
    if (!actions.has(site)) actions.set(site,[])
    actions.get(site).push({prop:item.path[1],occurrence:item.id,winner:item.winner})
  }
  return replay.runtime.files.filter(f=>/\.[cm]?[jt]sx?$/.test(f)).flatMap(file=>
    sourceElements(source.files[file],file).map(({attributes,...anchor})=>{
      const id = file+':'+anchor.start
      return {file,id,...anchor,attributes:attributes.map(attr=>{
        const key = file+':'+attr.start+':'+attr.end
        const item = bySite.get(key)
        if (item?.usage!=='jsx' || item.path[0]!==anchor.tag ||
            item.path[1]!== (attr.prop==='{...}'?'...':attr.prop))
          throw Error('missing JSX occurrence '+key)
        return {...attr,occurrence:key,winner:item.winner,actions:actions.get(key)??[]}
      })}
    }))
}
