import {createRequire} from 'node:module'
import {dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {hash} from './openeasel-lint.mjs'
import {verifyDelivery} from './openeasel-package.mjs'

const require=createRequire(import.meta.url)
// Only rebuild controller-verified output. No job-supplied script, path,
// network destination, selector or arbitrary browser action.
export async function renderCheck({palette,environment},interact,timeout) {
  const {output}=palette
  if (palette.request.ir.recipe.version!==1 || verifyDelivery(palette)!==palette.tokens)
    throw Error('unverified delivery')
  const entry=output.files['components.js'].replace('export default function Practice','function Practice')
  const bundle=require('esbuild').buildSync({write:false,bundle:true,platform:'browser',
    stdin:{contents:entry+`
import { createRoot } from 'react-dom/client'
window.selected=[]
const items=[{id:'first',label:'Same',disabled:true},{id:'second',label:'Same',disabled:false}]
createRoot(document.getElementById('host')).render(h(Practice,{items,label:'Choices',active:'first',
  onSelect:id=>window.selected.push(id)}))`,resolveDir:dirname(fileURLToPath(import.meta.url))},
    define:{'process.env.NODE_ENV':'"production"'}}).outputFiles[0].text
  const browser=await require('playwright').chromium.launch({timeout})
  const timer=setTimeout(()=>browser.close().catch(()=>{}),timeout)
  try {
    if(browser.version()!==environment.browser) throw Error('browser revision changed')
    const page=await browser.newPage({offline:true,serviceWorkers:'block',javaScriptEnabled:true})
    page.setDefaultTimeout(Math.min(timeout,3000))
    await page.route('**/*',route=>route.abort())
    await page.setContent('<main id="host"></main>')
    await page.addStyleTag({content:palette.tokens+output.files['components.css']})
    await page.addScriptTag({content:bundle})
    const controls=page.getByRole('button',{name:'Same',exact:true})
    await controls.first().waitFor()
    if(await controls.count()!==2 || !await controls.first().isDisabled() || await controls.last().isDisabled())
      return {status:'failed',gaps:['expected disabled and active buttons']}
    const frames=await controls.evaluateAll(list=>list.map(n=>({label:n.innerText,color:getComputedStyle(n).color,
      disabled:n.disabled,width:n.getBoundingClientRect().width})))
    if(interact) {
      await controls.first().evaluate(n=>n.click())
      await controls.last().press('Enter')
    }
    const payloads=await page.evaluate(()=>window.selected)
    const pass=frames.every(x=>x.width>0) && hash(payloads)===hash(interact?['second']:[])
    return {status:pass?'clean':'failed',frames,payloads,artifact:hash(output)}
  } finally {clearTimeout(timer);await browser.close()}
}
