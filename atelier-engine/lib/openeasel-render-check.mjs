import {createRequire} from 'node:module'
import {dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {hash} from './openeasel-lint.mjs'
import {verifyDelivery} from './openeasel-package.mjs'
import {expand} from './openeasel.mjs'
import {activate} from './openeasel-cascade.mjs'
import {validRenderer} from './openeasel-receipt.mjs'

const require=createRequire(import.meta.url)

// Render exactly one observed winner for the controller-bound declaration.
// The caller cannot pass a selector, script, path or browser operation.
export async function renderCheck({palette,environment,canvas},interact,timeout,pointer) {
  const started=Date.now()
  const {output,request:{ir:{recipe}}}=palette
  if (recipe.version!==1 || verifyDelivery(palette)!==palette.tokens)
    throw Error('unverified delivery')
  const binding=canvas.ownership.find(row=>row.pointer===pointer)
  const winner=binding?.samples.find(row=>row.status==='winner' && row.visible)
  const sample=environment.samples.find(row=>row.id===winner?.sample)
  const {renderer}=canvas.comparison
  if (!sample || !validRenderer(renderer) || (environment.renderer && hash(environment.renderer)!==hash(renderer)))
    throw Error('missing observation')
  const {id,width,height,host,action}=sample
  const {deviceScaleFactor,colorScheme,reducedMotion}=renderer
  const nodes=expand(recipe,[host])
  const entry=output.files['components.js'].replace('export default function Practice','function Practice')
  const bundle=require('esbuild').buildSync({write:false,bundle:true,platform:'browser',
    stdin:{contents:entry+`
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
window.selected=[]
const root=createRoot(document.getElementById('host'))
window.mount=props=>flushSync(()=>root.render(h(Practice,{...props,onSelect:id=>window.selected.push(id)})))`,
      resolveDir:dirname(fileURLToPath(import.meta.url))},
    define:{'process.env.NODE_ENV':'"production"'}}).outputFiles[0].text
  const remaining=()=> {
    const ms=timeout-(Date.now()-started)
    if (!(ms>0)) throw Error('guide check deadline')
    return ms
  }
  const browser=await require('playwright').chromium.launch({timeout:remaining()})
  let timer
  try {
    timer=setTimeout(()=>browser.close().catch(()=>{}),remaining())
    if(browser.version()!==environment.browser) throw Error('browser revision changed')
    async function mount(props) {
      const page=await browser.newPage({offline:true,serviceWorkers:'block',viewport:{width,height},
        deviceScaleFactor,colorScheme,reducedMotion})
      page.setDefaultTimeout(Math.min(remaining(),3000))
      await page.route('**/*',route=>route.abort())
      await page.setContent('<!doctype html><main id="host"></main>')
      await page.addStyleTag({content:palette.tokens+output.files['components.css']})
      await page.addScriptTag({content:bundle})
      await page.evaluate(props=>window.mount(props),props)
      return page
    }

    const page=await mount({items:[host],label:host.name,active:host.current?host.id:''})
    await page.evaluate(nodes=>{
      const elements=[...document.querySelectorAll('#host *')]
      if (elements.length!==nodes.length || nodes.some((n,i)=>n.tag!==elements[i].localName))
        throw Error('generated hierarchy changed')
      window.parts=new Map(nodes.map(({node},i)=>[node,elements[i]]))
    },nodes)
    await activate(page,action)
    const observed=await page.evaluate(({part,property})=>{
      const node=window.parts.get(part)
      const {width,height}=node.getBoundingClientRect()
      return {viewport:[innerWidth,innerHeight],dpr:devicePixelRatio,dark:matchMedia('(prefers-color-scheme: dark)').matches,
        reduced:matchMedia('(prefers-reduced-motion: reduce)').matches,
        visible:width>0 && height>0 && node.checkVisibility({opacityProperty:true,visibilityProperty:true}),
        computed:getComputedStyle(node).getPropertyValue(property),calls:window.selected.length}
    },{part:binding.part,property:binding.property})
    const evidence={pointer,sample:id,action:action?.type??null,expected:winner.computed,...observed,artifact:hash(output)}
    if (observed.viewport[0]!==width || observed.viewport[1]!==height || observed.dpr!==deviceScaleFactor ||
        observed.dark!==(colorScheme==='dark') || !observed.reduced || !observed.visible ||
        observed.computed!==winner.computed || observed.calls!==0)
      return {...evidence,status:'failed',gaps:['generated sample differs from observation']}
    if(!interact) return {...evidence,status:'clean',payloads:[]}

    // Discard any held pointer without releasing it into the callback test.
    await page.close()
    const probe=await mount({items:[{id:'first',label:'Same',disabled:true},{id:'second',label:'Same',disabled:false}],
      label:'Choices',active:'first'})
    const controls=probe.getByRole('button',{name:'Same',exact:true})
    if(await controls.count()!==2 || !await controls.first().isDisabled() || await controls.last().isDisabled())
      return {...evidence,status:'failed',gaps:['expected disabled and active buttons']}
    const frames=await controls.evaluateAll(list=>list.map(n=>({label:n.innerText,color:getComputedStyle(n).color,
      disabled:n.disabled,width:n.getBoundingClientRect().width})))
    await controls.first().evaluate(n=>n.click())
    await controls.last().press('Enter')
    const payloads=await probe.evaluate(()=>window.selected)
    const pass=frames.every(x=>x.width>0) && hash(payloads)===hash(['second'])
    return {...evidence,status:pass?'clean':'failed',frames,payloads}
  } finally {clearTimeout(timer);await browser.close()}
}
