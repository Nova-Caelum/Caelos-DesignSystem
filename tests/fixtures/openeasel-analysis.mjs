import {idle} from './openeasel-views.mjs'
import {scoped} from './openeasel-scoped.mjs'
import {hash} from '../../atelier-engine/lib/openeasel-lint.mjs'

export function practice() {
  const entry='view.jsx',stylesheet='view.css'
  const {source:fragment,bindings,revision,region,catalog:fixture}=scoped()
  const source="import './view.css'; export const View=({label,items,onSelect})=> "+fragment
  region.offset=source.indexOf('<nav')
  const ink=fixture.ink.shared.title.$value
  const css=`.title{color:${ink}}`
  const platform='desktop'
  const environment={browser:'159.0.8154.6',fonts:'browser-default',order:[stylesheet],samples:[
    {id:'idle',...idle,host:{id:'a',label:'Alpha',disabled:false,name:'Letters'}}
  ]}
  const fixtureRole=($value,info)=>({$value,$type:'color',$extensions:{'app.caelos':{platform,status:'canon',...info}}})
  const reference='{sys.desktop.ink}'
  const catalog={purposes:{},sys:{desktop:{ink:fixtureRole(ink,{tier:0})}},
    paint:{desktop:{other:fixtureRole(reference,{tier:1,part:'other',property:'color',state:[]})}}}
  const additions=[{occurrence:'css:view.css:7:20',path:'paint.desktop.title',reference,value:ink,
    rationale:'The title needs a separate role from its sibling.'}]
  const analysis={source:{entry,files:{[entry]:source,[stylesheet]:css}},revision,region,
    environment,platform,catalog,catalogPin:hash(catalog),additions}
  // An isolated, independently constructed snapshot for testing authorization.
  const snapshot=structuredClone(catalog)
  snapshot.paint.desktop.title=fixtureRole(reference,{tier:1,part:'.title',property:'color',state:[],variant:['.title'],condition:[]})
  snapshot.purposes.title='{paint.desktop.title}'
  const input={source,entry,stylesheet,css:'.title{color:var(--paint-desktop-title)}',platform,bindings,
    revision,region,catalog:snapshot,policy:{catalogPin:hash(snapshot)}}
  return {run:'imported',name:'Choices',input,environment,analysis,additions,deferrals:[]}
}
