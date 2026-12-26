// jsdom is used by the test harness only; the plugin has no browser dependency.
import { JSDOM } from 'jsdom'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import test from 'node:test'
import { register } from '../plugins/orca/worker.mjs'
import { recording, run } from '../plugins/orca/bridge.mjs'
import { messages as workerMessages } from '../plugins/orca/worker-i18n.mjs'

const html = readFileSync(new URL('../plugins/orca/panel.html',import.meta.url),'utf8')
const dir = mkdtempSync(join(tmpdir(),'diffreplay-dom-'))
process.env.DIFFREPLAY_HOME = join(dir,'history')

test('Orca panel and worker catalogs have matching keys and interpolation slots',()=>{
  const page=JSDOM.fragment(html)
  const messages=JSON.parse(page.querySelector('#diffreplay-i18n').textContent)
  const fields = value=>[...value.matchAll(/\{(\w+)\}/g)].map(m=>m[1]).sort()
  for (const {zh,en} of [messages,workerMessages]) {
    assert.deepEqual(Object.keys(zh).sort(),Object.keys(en).sort())
    for (const [key,english] of Object.entries(en)) {
      assert.match(key,/^[a-z][\w-]*(\.[a-z][\w-]*)+$/)
      assert.ok(english.trim() && zh[key].trim(),key)
      assert.deepEqual(fields(english),fields(zh[key]),key)
    }
  }
  const script=page.querySelector('script[type="module"]').textContent
  for (const [,key] of script.matchAll(/\bt\('([\w.-]+)'[,)]/g)) assert.ok(messages.en[key],key)
  assert.doesNotMatch(script,/\p{Script=Han}/u)
})

// Real HTML, worker panel handlers and embedded core. No real Orca profile,
// terminal, credential or config writes: only the host boundary is simulated.
function fixture(t,name,locale='zh-CN',web=false) {
  const root = join(dir,name)
  mkdirSync(root)
  const dom = new JSDOM(html,{runScripts:'outside-only',url:'https://diffreplay.invalid/'})
  const {window:w}=dom, {document:d}=w
  t.after(()=>w.close())
  const handlers = new Map(), events = new Map(), settings = new Map(), configured = new Set(), requests = []
  const on = (event,fn)=>events.set(event,fn)
  const prefs = {get:async k=>settings.get(k),set:async(k,v)=>settings.set(k,v)}
  const replies = {
    'workspace.list':{workspaces:[{name:'Demo',id:'test',hostId:'local',path:root}]},
    'workspace.readContext':{workspaceId:'test'},
    'terminal.list':{terminals:[{id:'term',title:'Sample terminal'}]}
  }
  register({
    host:{call:async key=>replies[key]}, panels:{handle:(n,f)=>handlers.set(n,f),post(){}},
    hooks:{on(){}}, events:{on(){}}, settings:prefs
  },(cwd,request)=>replies[request.op]?.(request) ?? run(cwd,request),async (backend,action,lang)=>{
    if (replies['capture.setup']) return replies['capture.setup']({backend,action,lang})
    if (action==='enable') configured.add(backend)
    if (action==='disable') configured.delete(backend)
    return {active:configured.has(backend),managed:configured.has(backend),message:lang==='zh'?'设置已读取':'Settings loaded'}
  })
  if (web) {
    const enabled = new Set()
    handlers.set('updates',input=>replies.updates(input))
    handlers.set('capture.setup',async ({backend,action,lang})=>{
      if (replies['capture.setup']) return replies['capture.setup']({backend,action,lang})
      if (action==='enable') {configured.add(backend); enabled.add(backend)}
      if (action==='disable') enabled.delete(backend)
      if (action==='uninstall') {configured.delete(backend); enabled.delete(backend)}
      const native=configured.has(backend),active=enabled.has(backend)
      return {native,nativeEnabled:active,active,canEnable:!active,canDisable:active,trusted:backend==='codex'?false:undefined,
        canUninstall:native,managed:native,message:'Settings loaded',version:native?'1.0.0':undefined}
    })
  }
  w.scrollTo = ()=>{}
  w.TextDecoder = TextDecoder
  const caller = {panel:{id:'panel',surface:'panel',contributionId:'review'},signal:new AbortController().signal}
  w.diffreplayWeb=web
  w.orca = {locale,settings:web?undefined:prefs,on,plugin:{on,request:(method,input)=>{
    requests.push({method,input})
    return handlers.get(method)(input,caller)
  }}}
  const mount = ()=>w.eval(d.querySelector('script').textContent)
  const all = selector=>[...d.querySelectorAll(selector)]
  const button = label=>all('button').find(b=>b.textContent===label && !b.disabled && !b.closest('[hidden]'))
  async function until(fn) {
    const start = Date.now()
    while (!fn()) {
      const message=d.getElementById('alert').textContent
      if (message || Date.now()-start>10000) throw Error(message || 'Timed out: '+fn.toString())
      await delay(15)
    }
  }
  async function click(label) {await until(()=>button(label));button(label).click()}
  return {root,mount,d,events,configured,settings,all,button,until,click,requests,replies}
}

test('Overview separates worktrees, opens recorded turns and resets pending file restores',async t=>{
  const {root,mount,d,all,until,click,button,requests,replies}=fixture(t,'overview','en')
  const next=join(dir,'other-repository')
  mkdirSync(next)
  replies['workspace.list'].workspaces.push(
    {name:'Replica',id:'another',hostId:'local',branch:'next',path:next},
    {name:'Private SSH',id:'remote',hostId:'ssh:remote',path:next})
  for (const [cwd,path] of [[root,'a.txt'],[next,'b.txt']]) {
    writeFileSync(join(cwd,path),'before\n')
    const turn=await run(cwd,{op:'begin',platform:'cli',backend:'codex',agent:'t',session:'shared',turn:'same'})
    writeFileSync(join(cwd,path),'after\n')
    await run(cwd,{op:'end',id:turn.id,status:'completed',paths:[path]})
  }
  mount()
  await click('Review · 1 file')
  assert.ok(button('Settings'))
  assert.equal(button('Backends'),undefined)
  assert.equal(button('Workspace'),undefined)
  await until(()=>d.querySelector('.file>summary'))
  assert.equal(button('Revert selection'),undefined)
  assert.ok(d.querySelector('.file[open]'))
  await click('Preview hunk undo')
  await until(()=>button('Confirm undo'))
  await click('Overview')
  await until(()=>all('.project').length===2)
  assert.deepEqual(all('.metrics dd').map(n=>n.textContent),['2','2','2','0'])
  assert.equal(button('Confirm undo'),undefined)
  assert.doesNotMatch(d.body.textContent,/Private SSH/)
  const search=d.querySelector('.directory-tools input')
  search.value='next'
  search.oninput()
  assert.equal(all('.project').length,1)
  assert.equal(all('.activity button').length,1)
  all('.activity button')[0].click()
  await until(()=>d.querySelector('.file>summary'))
  assert.equal(d.getElementById('projects').value,'another')
  assert.match(d.querySelector('.file>summary').textContent,/b\.txt/)
  assert.doesNotMatch(d.querySelector('main').textContent,/a\.txt/)
  d.querySelector('button[aria-label="Back"]').click()
  await until(()=>button('Latest turn'))
  assert.equal(button('Workspace diff'),undefined)
  await click('Latest turn')
  await until(()=>d.querySelector('.file>summary'))
  assert.equal(requests.at(-1).input.workspace,'another')
  assert.ok(requests.at(-1).input.request.target.turnId)
  assert.ok(!requests.some(r=>r.input?.request?.target?.workspace))
  assert.ok(!requests.some(r=>r.input?.request?.op==='apply'))
  assert.equal(readFileSync(join(root,'a.txt'),'utf8'),'after\n')
})

test('Standalone browser starts on overview and keeps the selected project for both modes',async t=>{
  const {root,mount,d,button,all,until,click,requests}=fixture(t,'browser','zh-CN',true)
  const turn=await run(root,{op:'begin',platform:'cli',backend:'codex',agent:'a',session:'s',turn:'t'})
  await run(root,{op:'recordStep',turnId:turn.id,phase:'point',key:'prompt',kind:'user',text:'Example'})
  await run(root,{op:'end',id:turn.id,status:'completed'})
  mount()
  await until(()=>d.querySelector('.overview h1'))
  assert.equal(d.querySelector('.overview h1').textContent,'项目总览')
  assert.ok(d.querySelector('#mast #settings svg'))
  assert.ok(!d.querySelector('.overview').textContent.includes('后端'))
  assert.ok(!d.querySelector('#tabs').textContent.includes('后端'))
  assert.equal(button('后端'),undefined)
  await click('查看历史')
  await until(()=>d.querySelector('.timeline'))
  assert.equal(all('.manual').length,0)
  assert.equal(all('.record-toggle').length,0)
  await click('Step · 步骤')
  await until(()=>d.querySelector('.step-feed'))
  assert.match(d.querySelector('.step-feed').textContent,/Example/)
  assert.equal(all('.record-toggle').length,0)
  await click('设置')
  await until(()=>button('仅记录 Turn'))
  assert.ok(d.getElementById('turnNav').hidden)
  assert.ok(d.getElementById('stepContent').hidden)
  assert.equal(all('#settingsBody .record-toggle').length,1)
  await click('返回')
  assert.equal(d.getElementById('projects').value,'test')
  assert.equal(d.getElementById('stepContent').hidden,false)
  assert.equal(d.getElementById('stepMode').getAttribute('aria-pressed'),'true')
  assert.equal(all('.record-toggle').length,0)
  await click('总览')
  await until(()=>d.querySelector('.directory-tools input'))
  const search=d.querySelector('.directory-tools input')
  search.value='Dem'
  search.oninput()
  await click('设置')
  await click('English')
  await until(()=>button('Install plugin'))
  assert.equal(d.querySelector('#settingsTitle').textContent,'Settings')
  assert.doesNotMatch(d.querySelector('#settingsBody').textContent,/Orca/)
  assert.equal(all('#settingsBody select option').length,8)
  await click('Install plugin')
  await click('Disable plugin')
  await click('Enable plugin')
  await click('Uninstall plugin')
  await click('Cancel')
  assert.ok(!requests.some(r=>r.input?.action==='uninstall'))
  await click('Uninstall plugin')
  await click('Confirm')
  await until(()=>button('Install plugin'))
  assert.equal(requests.filter(r=>r.input?.action==='uninstall').length,1)
  const backend=d.querySelector('#settingsBody select')
  backend.value='codex'
  await backend.onchange()
  await click('Install plugin')
  await until(()=>button('Uninstall plugin'))
  assert.match(d.querySelector('#settingsBody .caution').textContent,/\/hooks/)
  assert.ok(!requests.some(r=>r.method==='capture.manual'))
  await click('Back')
  await until(()=>d.querySelector('.overview h1')?.textContent==='Project overview')
  assert.equal(d.querySelector('.directory-tools input').value,'Dem')
  const picker=d.getElementById('projects')
  picker.value='test'
  await picker.onchange()
  await until(()=>d.querySelector('.timeline'))
  assert.equal(requests.at(-1).input.workspace,'test')
})

test('A file undo, redo or checkpoint restore leaves all other reviewed files alone',async t=>{
  const {root,mount,d,button,all,until,click,requests}=fixture(t,'multi-file-review','en',true)
  const a=join(root,'a.txt'),b=join(root,'b.txt')
  writeFileSync(a,'first\n')
  writeFileSync(b,'second\n')
  const turn=await run(root,{op:'begin',platform:'cli',backend:'codex',agent:'t',session:'s',turn:'1'})
  writeFileSync(a,'new a\n')
  writeFileSync(b,'new b\n')
  await run(root,{op:'end',id:turn.id,status:'completed',paths:['a.txt','b.txt']})
  mount()
  await click('Latest turn')
  await until(()=>all('.file>summary').length===2)
  assert.equal(button('Workspace'),undefined)
  assert.equal(d.querySelector('#content .danger'),null)
  const aRow=all('.file>summary').find(item=>item.textContent.includes('a.txt'))
  aRow.click()
  await until(()=>button('Preview file undo'))
  assert.ok(button('File history'))
  assert.ok(aRow.parentElement.contains(button('Preview file undo')))
  assert.equal(d.querySelector('.file .menu'),null)
  await click('Preview file undo')
  await until(()=>button('Confirm undo'))
  assert.equal(requests.at(-1).input.request.path,'a.txt')
  assert.equal(all('.file>summary').length,1)
  assert.equal(readFileSync(a,'utf8'),'new a\n')
  await click('Confirm undo')
  await until(()=>button('Preview redo'))
  assert.equal(readFileSync(a,'utf8'),'first\n')
  assert.equal(readFileSync(b,'utf8'),'new b\n')
  assert.match(d.querySelector('#content .card').textContent,/a\.txt/)
  await click('Preview redo')
  await click('Confirm redo')
  await until(()=>button('Preview redo'))
  assert.equal(readFileSync(a,'utf8'),'new a\n')
  await click('Checkpoints')
  await until(()=>button('View files'))
  assert.equal(d.querySelector('#content .danger'),null)
  writeFileSync(a,'later a\n')
  writeFileSync(b,'later b\n')
  await click('View files')
  await until(()=>all('.file>summary').length===2)
  assert.equal(d.querySelector('#content .danger'),null)
  all('.file>summary').find(item=>item.textContent.includes('b.txt')).click()
  await click('Preview file restore')
  await until(()=>button('Confirm restore'))
  assert.equal(requests.at(-1).input.request.path,'b.txt')
  await click('Confirm restore')
  await until(()=>button('Preview redo'))
  assert.equal(readFileSync(a,'utf8'),'later a\n')
  assert.equal(readFileSync(b,'utf8'),'new b\n')
})

test('Multi-file undo and checkpoint restore require explicit selection and retain unselected changes',async t=>{
  const {root,mount,d,button,all,until,click,requests}=fixture(t,'multi-select','en',true)
  const files=['a.txt','b.txt','c.txt']
  const write=version=>files.forEach(path=>writeFileSync(join(root,path),version+' '+path+'\n'))
  const read=()=>files.map(path=>readFileSync(join(root,path),'utf8').trim())
  write('original')
  const turn=await run(root,{op:'begin',platform:'cli',backend:'codex',agent:'a',session:'s',turn:'T'})
  write('edited')
  await run(root,{op:'end',id:turn.id,status:'completed',paths:files})
  const boxes=()=>all('.file input.pick:not([hidden])')
  const pick=path=>boxes().find(box=>box.value===path).click()
  mount()
  await click('Latest turn')
  await until(()=>boxes().length===3)
  assert.ok(all('.file-pick button').some(b=>b.disabled && b.textContent==='Preview undo'))
  assert.doesNotMatch(d.querySelector('#content').textContent,/Preview changes|Select all/)
  assert.equal(button('Preview undo'),undefined)
  assert.equal(boxes().length,3)
  assert.ok(boxes().every(box=>!box.checked))
  pick('a.txt')
  await click('Clear selection')
  assert.ok(boxes().every(box=>!box.checked))
  const reads=requests.length
  d.querySelector('.file>summary').click()
  await until(()=>d.querySelector('.file .plus'))
  assert.match(d.querySelector('.minus').textContent,/original a/)
  assert.match(d.querySelector('.plus').textContent,/edited a/)
  pick('a.txt')
  const filter=d.querySelector('.file-pick input')
  filter.value='b.txt'
  filter.oninput()
  pick('b.txt')
  assert.equal(all('.file[open]').length,0)
  d.querySelector('.file>summary').click()
  await until(()=>d.querySelector('.file .plus'))
  assert.ok(requests.slice(reads).every(r=>r.input.request.op==='diff'))
  assert.ok(d.querySelector('.file-pick').textContent.includes('2 selected'))
  assert.equal(button('Confirm undo'),undefined)
  await click('Preview undo')
  await until(()=>button('Confirm undo'))
  assert.deepEqual([...requests.at(-1).input.request.paths],['a.txt','b.txt'])
  assert.equal(all('.file>summary').length,2)
  assert.equal(all('.file input.pick').length,0)
  assert.equal(button('Preview file undo'),undefined)
  await click('Cancel')
  await until(()=>button('Preview undo') && d.querySelector('.file[open] .plus'))
  assert.equal(d.querySelector('.file-pick input').value,'b.txt')
  assert.equal(all('.pick:checked').length,1)
  await click('Preview undo')
  await until(()=>button('Confirm undo'))
  assert.deepEqual([...requests.at(-1).input.request.paths],['a.txt','b.txt'])
  assert.equal(all('.file>summary').length,2)
  await until(()=>d.querySelector('.file .plus'))
  assert.match(d.querySelector('.minus').textContent,/edited a/)
  assert.match(d.querySelector('.plus').textContent,/original a/)
  assert.deepEqual(read(),['edited a.txt','edited b.txt','edited c.txt'])
  await click('Confirm undo')
  await until(()=>button('Preview redo'))
  assert.deepEqual(read(),['original a.txt','original b.txt','edited c.txt'])
  await click('Preview redo')
  await click('Confirm redo')
  await until(()=>button('Preview redo'))
  assert.deepEqual(read(),['edited a.txt','edited b.txt','edited c.txt'])
  write('latest')
  await click('Checkpoints')
  await click('View files')
  await until(()=>boxes().length===3)
  assert.ok(boxes().every(box=>!box.checked))
  assert.equal(button('Preview restore'),undefined)
  assert.equal(button('Preview files'),undefined)
  pick('b.txt');pick('c.txt')
  const snapshots=requests.length
  for (const box of boxes().filter(box=>box.checked)) box.closest('details').open=true
  await until(()=>all('.file .viewer').length===2)
  assert.match(d.querySelector('.file .viewer').textContent,/edited b/)
  assert.doesNotMatch(d.querySelector('#content').textContent,/latest|undo|apply|confirm/i)
  assert.ok(requests.slice(snapshots).every(r=>r.input.request.op==='state'))
  await click('Preview restore')
  await until(()=>button('Confirm restore'))
  assert.equal(requests.at(-1).input.request.action,'restore')
  assert.deepEqual(all('.file').map(n=>n.dataset.file),['b.txt','c.txt'])
  await click('Confirm restore')
  await until(()=>button('Preview redo'))
  assert.deepEqual(read(),['latest a.txt','edited b.txt','edited c.txt'])
})

test('Binary files have a visible undo; read-only files stay inspectable but cannot join a write',async t=>{
  const {mount,d,button,all,until,click,requests,replies}=fixture(t,'binary-readonly','en')
  const files=[
    {path:'art.bin',binary:true,status:'modified',beforeSize:10,afterSize:20,source:'agent'},
    {path:'notes.txt',status:'modified',additions:1,deletions:0,source:'user'},
  ]
  replies.history=()=>({turns:[{id:'abc',turn:'1',session:'s',agent:'a',platform:'orca',backend:'codex',
    status:'completed',started:1,ended:2,count:2,additions:1,deletions:0}],checkpoints:[],operations:[]})
  replies.diff=()=>({files,count:2,additions:1,deletions:0})
  mount()
  await click('Review · 2 files')
  await until(()=>all('.pick').length===2)
  for (const entry of all('details.file')) entry.open=true
  await until(()=>all('.file-tools').length===2)
  assert.ok(d.querySelector('[data-file="art.bin"]').contains(button('Preview file undo')))
  assert.equal(d.querySelector('[data-file="notes.txt"] .undo'),null)
  for (const box of all('.pick')) box.click()
  assert.equal(button('Preview undo'),undefined)
  assert.match(d.querySelector('.file-pick .warning').textContent,/notes\.txt/)
  all('.pick')[1].click()
  assert.ok(button('Preview undo'))
  assert.ok(!requests.some(r=>['preview','apply'].includes(r.input?.request?.op)))
})

test('A conflicting file prevents applying the entire selection and cancellation retains the selection',async t=>{
  const {root,mount,d,button,all,until,click}=fixture(t,'conflict-selection','en')
  const a=join(root,'a.txt'),b=join(root,'b.txt')
  writeFileSync(a,'before\n')
  writeFileSync(b,'before\n')
  const turn=await run(root,{op:'begin',platform:'orca',backend:'codex',agent:'a',session:'s',turn:'T'})
  writeFileSync(a,'after\n')
  writeFileSync(b,'after\n')
  await run(root,{op:'end',id:turn.id,paths:['a.txt','b.txt'],status:'completed'})
  writeFileSync(b,'later\n')
  mount()
  await click('Review · 2 files')
  await until(()=>all('.file input.pick').length===2)
  for (const box of all('.file input.pick')) box.click()
  await click('Preview undo')
  await until(()=>d.querySelector('.warning')?.textContent.includes('b.txt'))
  assert.equal(button('Confirm undo'),undefined)
  await click('Cancel')
  await until(()=>button('Preview undo'))
  assert.equal(all('.pick:checked').length,2)
  assert.equal(readFileSync(a,'utf8'),'after\n')
  assert.equal(readFileSync(b,'utf8'),'later\n')
})

test('Web updates are explicit, name dependent upgrades and recheck after a failure',async t=>{
  const {mount,d,button,until,click,replies,requests}=fixture(t,'web-updates','zh-CN',true)
  const calls=()=>requests.filter(r=>r.method==='updates').map(r=>r.input)
  const section=d.getElementById('updates')
  const pick=label=>section.querySelector('[aria-label="'+label+'"]')
  const version='1.0.3', latest='1.1.0'
  const cli={id:'cli',name:'CLI',state:'available',canUpdate:true,version,latest}
  const codex={id:'codex',name:'Codex',state:'available',canUpdate:true,version,latest}
  const other={id:'gemini',name:'Gemini',state:'external',canUpdate:false,version,latest}
  const agy={...codex,id:'antigravity',name:'Antigravity'}
  let report={version,latest,items:[cli,codex,other,agy],message:''}
  replies.updates=async()=>structuredClone(report)
  mount()
  await until(()=>d.querySelector('.overview h1'))
  assert.equal(button('检查更新'),undefined)
  await click('设置')
  await until(()=>button('检查更新'))
  assert.equal(calls().length,0)
  await click('检查更新')
  await until(()=>button('全部更新'))
  assert.deepEqual({...calls()[0]},{action:'check',lang:'zh'})
  assert.ok(section.textContent.includes('v1.0.3 → v1.1.0'))
  assert.equal(pick('更新 Gemini'),null)
  assert.ok(pick('更新 Antigravity'))
  pick('更新 Codex').click()
  assert.match(section.textContent,/更新 Codex.*将一并更新/)
  await click('取消')
  assert.equal(calls().length,1)
  await click('全部更新')
  assert.match(section.textContent,/Diff Replay CLI.*Codex/)
  assert.ok([...section.querySelectorAll('.prompt .row')].some(row=>row.textContent.includes('Antigravity')))
  assert.doesNotMatch(section.textContent,/Gemini/)
  await click('English')
  await until(()=>button('Update all'))
  assert.equal(button('Confirm update'),undefined)
  assert.equal(calls().length,1)
  pick('Update Codex').click()
  report={version,latest,items:[
    {...cli,state:'failed',canUpdate:false,message:'Offline'},
    {...codex,message:'Resolve the CLI update failure first.'},
  ],message:''}
  await click('Confirm update')
  await until(()=>button('Check for updates again'))
  assert.deepEqual({...calls().at(-1)},{action:'update',target:'codex',lang:'en'})
  assert.match(section.textContent,/Offline/)
  assert.ok(section.textContent.includes('Gemini'))
  assert.equal(pick('Update Codex'),null)
  replies.updates=async()=>{throw Error('Cannot reach the registry')}
  await click('Check for updates again')
  await until(()=>section.querySelector('.warning'))
  assert.match(section.textContent,/Cannot reach the registry/)
  assert.equal(button('Confirm update'),undefined)
  assert.equal(calls().at(-1).action,'check')
  const pi={...codex,id:'pi',name:'Pi'}
  report={version:latest,latest,items:[{...cli,state:'current',version:latest,canUpdate:false},codex,pi]}
  replies.updates=async()=>structuredClone(report)
  await click('Check for updates again')
  await until(()=>button('Update all'))
  pick('Update Codex').click()
  assert.match(section.textContent,/Only the plugin/)
  await click('Cancel')
  await click('Update all')
  let complete
  replies.updates=()=>new Promise(resolve=>{complete=resolve})
  await click('Confirm update')
  await until(()=>complete)
  assert.deepEqual({...calls().at(-1)},{action:'update',lang:'en'})
  assert.equal(button('Confirm update'),undefined)
  await click('Back')
  await click('Settings')
  assert.match(section.textContent,/Installing updates/)
  complete({version:latest,latest,items:[
    {...cli,state:'updated',canUpdate:false,previousVersion:version,version:latest},
    {...pi,version:latest,canUpdate:false,state:'updated'},
  ]})
  await until(()=>section.querySelector('.release code'))
  assert.match(section.textContent,/Ctrl\+C/)
  assert.equal(section.querySelector('.release code').textContent,'v1.0.3 → v1.1.0')
  assert.equal(button('Check for updates'),undefined)
  assert.equal(button('Update all'),undefined)
  assert.match(section.textContent,/Restart the agents/)
  assert.equal(calls().length,5)
})

test('Web merges duplicate Codex hooks without upgrading the CLI and preserves trust instructions',async t=>{
  const {mount,d,button,until,click,replies,requests}=fixture(t,'web-merge-only','zh-CN',true)
  const section=d.getElementById('updates')
  const calls=()=>requests.filter(r=>r.method==='updates').map(r=>r.input)
  const version='1.1.2',latest='1.1.3'
  const cli={id:'cli',name:'CLI',state:'available',canUpdate:true,version,latest}
  const codex={id:'codex',name:'Codex',state:'external',canUpdate:false,version,latest,
    hookStatus:'duplicate',message:'Run diffreplay install codex'}
  let duplicate=true
  replies['capture.setup']=({backend})=>backend==='codex'
    ? {native:true,nativeEnabled:true,active:true,trusted:true,duplicate,canMigrate:duplicate}
    : {native:false,active:false,canEnable:true}
  let complete
  replies.updates=async input=>input.action==='check' ? {version,latest,items:[cli,codex]}
    : new Promise(resolve=>{complete=resolve})
  mount()
  await click('设置')
  await until(()=>d.querySelector('#settingsBody select'))
  const picker=d.querySelector('#settingsBody select')
  picker.value='codex'
  await picker.onchange()
  assert.ok(button('合并重复钩子'))
  await click('检查更新')
  await until(()=>button('全部更新'))
  assert.doesNotMatch(section.textContent,/diffreplay install codex/)
  await click('全部更新')
  assert.match(section.textContent,/Diff Replay CLI.*合并重复的 Diff Replay 钩子/)
  await click('取消')
  section.querySelector('[aria-label="合并重复钩子"]').click()
  const prompt=section.querySelector('.prompt')
  assert.match(prompt.textContent,/Codex.*合并重复的 Diff Replay 钩子/)
  assert.doesNotMatch(prompt.textContent,/更新|CLI|→/)
  assert.equal(calls().length,1)
  await click('确认合并')
  await until(()=>complete)
  assert.deepEqual({...calls().at(-1)},{action:'update',target:'codex',lang:'zh'})
  assert.match(section.textContent,/正在合并 Codex 钩子/)
  assert.doesNotMatch(section.textContent,/安装更新/)
  duplicate=false
  complete({version,latest,items:[cli,{...codex,hookStatus:'merged',message:'请核对 /hooks'}]})
  await until(()=>button('检查更新'))
  assert.match(section.textContent,/已合并.*重启 Codex.*\/hooks/)
  assert.doesNotMatch(section.textContent,/已更新|Ctrl\+C/)
  assert.equal(button('合并重复钩子'),undefined)
  assert.ok(section.querySelector('[aria-label="更新 Diff Replay CLI"]'))
})

test('Web offers combined update and hook repair only for a confirmed duplicate',async t=>{
  const {mount,d,button,until,click,replies,requests}=fixture(t,'web-merge-and-upgrade','en',true)
  const section=d.getElementById('updates')
  const version='1.1.2',latest='1.1.3'
  const cli={id:'cli',name:'CLI',state:'available',canUpdate:true,version,latest}
  const codex={id:'codex',name:'Codex',state:'available',canUpdate:true,version,latest,hookStatus:'duplicate'}
  let report={version,latest,items:[cli,codex]}
  replies.updates=async()=>structuredClone(report)
  mount()
  await click('Settings')
  await click('Check for updates')
  await click('Update and combine hooks')
  assert.match(section.textContent,/Update Codex.*Diff Replay CLI.*v1.1.2 → v1.1.3.*hooks will be combined.*Both will be updated/)
  await click('Cancel')
  await click('Update all')
  assert.match(section.textContent,/hooks will be combined/)
  report={version:latest,latest,items:[
    {...cli,state:'updated',version:latest,previousVersion:version,canUpdate:false},
    {...codex,state:'updated',canUpdate:false,version:latest,previousVersion:version,hookStatus:'merged'},
  ]}
  await click('Confirm update and merge')
  await until(()=>section.textContent.includes('Restart Codex'))
  assert.deepEqual({...requests.filter(r=>r.method==='updates').at(-1).input},{action:'update',lang:'en'})
  assert.match(section.textContent,/Ctrl\+C.*Codex.*v1.1.2 → v1.1.3.*hooks combined.*Updated/)
  assert.equal(button('Update and combine hooks'),undefined)
})

test('Web does not offer hook repair if Codex needs trust or is missing hooks',async t=>{
  const {mount,d,button,until,click,replies}=fixture(t,'web-hook-reminders','en',true)
  const section=d.getElementById('updates')
  const version='1.1.2'
  const codex={id:'codex',name:'Codex',state:'current',canUpdate:false,version,latest:version}
  let hookStatus='untrusted'
  replies.updates=async()=>({version,latest:version,items:[{...codex,hookStatus,message:'Check /hooks: '+hookStatus}]})
  mount()
  await click('Settings')
  for (const status of ['untrusted','incomplete']) {
    hookStatus=status
    await click('Check for updates')
    await until(()=>section.textContent.includes('Check /hooks: '+status))
    assert.equal(button('Combine duplicate hooks'),undefined)
    assert.equal(button('Update all'),undefined)
  }
  await click('中文')
  await until(()=>button('检查更新'))
  assert.match(section.textContent,/Codex 钩子不完整/)
  assert.doesNotMatch(section.textContent,/Check \/hooks/)
  assert.equal(button('合并重复钩子'),undefined)
})

test('Web reports shared hooks once and never treats unavailable plugin checks as successful changes',async t=>{
  const {mount,d,button,until,click,replies,requests}=fixture(t,'browser-capture','en',true)
  let status={native:false,blocked:true,shared:true}
  replies['capture.setup']=({backend,lang})=>backend==='codex' ? {
    ...status,message:lang==='zh'?'由 Paseo 管理。':'Managed by Paseo.',
  } : {native:false,blocked:false}
  mount()
  await click('Settings')
  await until(()=>button('Install plugin'))
  const body=d.querySelector('#settingsBody')
  const picker=body.querySelector('select')
  picker.value='codex'
  await picker.onchange()
  assert.match(body.textContent,/Hooks enabled/)
  assert.equal(body.querySelector('.agent-settings .note').textContent,'Managed by Paseo.')
  assert.equal(body.querySelector('.caution, .warning'),null)
  assert.equal(button('Install plugin'),undefined)
  status={native:false,blocked:false,shared:true,canEnable:true}
  await click('Check again')
  await until(()=>button('Install plugin'))
  assert.match(body.textContent,/Not installed/)
  assert.equal(body.querySelector('.agent-settings .note'),null)
  assert.equal(button('Disable hooks'),undefined)
  status={native:false,blocked:true,unknown:true,shared:true,changed:false}
  await click('Install plugin')
  await until(()=>body.textContent.includes('Status unavailable'))
  assert.doesNotMatch(body.textContent,/Hooks enabled|Restart|Check configuration/)
  t.after(()=>recording(false))
  await click('Record turns only')
  await until(()=>d.getElementById('notice').textContent.includes('Recording turns only'))
  await click('中文')
  await until(()=>button('重新检查'))
  assert.equal(d.getElementById('notice').textContent,'')
  assert.match(body.textContent,/无法获取状态/)
  assert.equal(body.querySelector('.caution').textContent,'由 Paseo 管理。')
  assert.equal(requests.filter(r=>r.input?.action==='enable').length,1)
  status={native:true,nativeEnabled:true,blocked:true,conflict:true,active:true}
  await click('重新检查')
  await until(()=>body.textContent.includes('请检查配置'))
  assert.doesNotMatch(body.textContent,/已启用|信任|重启/)
  assert.equal(button('卸载插件'),undefined)
})

test('Web only consolidates existing Codex host hooks after confirmation',async t=>{
  const {mount,d,button,until,click,replies,requests}=fixture(t,'web-shared-codex','en',true)
  let duplicate=true
  replies['capture.setup']=({backend,action})=>{
    if (backend!=='codex') return {native:false,active:false,canEnable:true}
    if (action==='migrate') duplicate=false
    return {native:true,nativeEnabled:true,trusted:true,active:true,shared:true,blocked:true,
      canUninstall:true,canMigrate:duplicate,duplicate,changed:action==='migrate'}
  }
  mount()
  await click('Settings')
  await until(()=>button('Install plugin'))
  const picker=d.querySelector('#settingsBody select')
  picker.value='codex'
  await picker.onchange()
  replies.updates=()=>({version:'1.1.2',latest:'1.1.2',items:[
    {id:'codex',name:'Codex',state:'current',version:'1.1.2',latest:'1.1.2',canUpdate:false,hookStatus:'duplicate'}
  ]})
  await click('Check for updates')
  await until(()=>d.querySelector('#updates .release button'))
  assert.equal(button('Update all'),undefined)
  await click('Combine duplicate hooks')
  await click('Cancel')
  assert.equal(duplicate,true)
  await click('Combine duplicate hooks')
  await click('Confirm')
  await until(()=>!button('Combine duplicate hooks') && button('Uninstall plugin'))
  assert.equal(duplicate,false)
  assert.deepEqual(requests.filter(r=>r.method==='capture.setup'&&r.input.action!=='status')
    .map(r=>r.input.action),['migrate'])
})

test('Search accepts combined local time and content filters, pages and opens the matching step and turn',async t=>{
  const {mount,d,button,root,replies,requests,until,click}=fixture(t,'search','en',true)
  const turn=await run(root,{op:'begin',platform:'cli',backend:'codex',agent:'a',session:'s',turn:'T'})
  const item={key:'edit',kind:'tool',name:'Edit',turnId:turn.id,op:'recordStep',command:'edit app.ts'}
  await run(root,{...item,phase:'start'})
  writeFileSync(join(root,'app.ts'),'hello\n')
  const completed=await run(root,{...item,phase:'finish',paths:['app.ts'],status:'completed',result:'done'})
  await run(root,{op:'end',id:turn.id,paths:['app.ts'],status:'completed'})
  const match={...completed,type:'step',name:'Edit',turnId:turn.id,turn:'T',platform:'cli',backend:'codex',
    agent:'a',session:'s',paths:['app.ts'],summary:'done <script>alert(1)</script>'}
  replies.search=q=>({items:[match],total:q.command?1:51})
  mount()
  await click('View history')
  await click('Search')
  await until(()=>button('Next'))
  await click('Next')
  await until(()=>button('Previous'))
  assert.equal(requests.at(-1).input.request.offset,50)
  const fields=d.querySelector('.query')
  fields.querySelector('details').open=true
  fields.querySelector('.query-text').value='needle'
  const filters={since:'2026-12-25T11:59',until:'2026-12-25T11:58',file:'.ts',command:'edit',result:'done',
    kind:'tool',status:'completed',agent:'a',backend:'codex',session:'s',platform:'cli',turnId:turn.id}
  for (const [key,value] of Object.entries(filters)) fields.elements.namedItem(key).value=value
  fields.querySelector('[type=submit]').click()
  await until(()=>d.getElementById('alert').textContent.includes('End time'))
  assert.equal(requests.at(-1).input.request.offset,50)
  filters.until='2026-12-25T12:00'
  fields.elements.namedItem('until').value=filters.until
  fields.querySelector('[type=submit]').click()
  await until(()=>button('Step details') && !button('Previous'))
  assert.deepEqual(structuredClone(requests.at(-1).input.request),{
    op:'search',limit:50,offset:0,lang:'en',search:'needle',...filters,
    since:new Date(filters.since).getTime(),until:new Date(filters.until).getTime()+59999
  })
  assert.equal(d.querySelector('.result script'),null)
  await click('Step details')
  await until(()=>button('Back to results'))
  assert.equal(requests.at(-1).input.request.id,completed.id)
  await click('Back to results')
  await until(()=>button('Step details'))
  assert.equal(d.querySelector('.query [name=command]').value,'edit')
  await click('Turn changes')
  await until(()=>d.querySelector('.file>summary'))
  assert.equal(requests.at(-1).input.request.target.turnId,turn.id)
  d.querySelector('button[aria-label="Back"]').click()
  await until(()=>button('Clear'))
  await click('Clear')
  await until(()=>button('Next'))
  assert.equal(requests.at(-1).input.request.command,undefined)
  await click('app.ts')
  await until(()=>d.querySelector('.version-picker'))
  assert.equal(d.querySelector('.search input').value,'app.ts')
})

test('MCP log is read-only, scoped to the selected project and distinct from redo',async t=>{
  const {mount,d,requests,button,replies,click,until}=fixture(t,'audit','zh-CN')
  replies.audit=()=>({items:[{id:'audit',client:'test-client',tool:'undo',time:1,
    status:'denied',paths:['src/lib.ts','src/view.ts'],reason:'regression',explanation:'Revert the layout bug'}],total:1})
  mount()
  await click('操作')
  await click('MCP 记录')
  await until(()=>d.querySelector('.result'))
  const result=d.querySelector('.result')
  assert.match(result.textContent,/预览撤销/)
  assert.match(result.textContent,/功能回归/)
  assert.match(result.textContent,/拒绝/)
  assert.match(result.textContent,/test-client/)
  assert.match(result.textContent,/src\/lib\.ts/)
  assert.match(result.textContent,/src\/view\.ts/)
  assert.equal(result.querySelector('details').open,false)
  assert.match(result.querySelector('details').textContent,/Revert the layout bug/)
  assert.equal(result.querySelector('button'),null)
  assert.equal(requests.at(-1).input.workspace,'test')
  assert.equal(requests.at(-1).input.request.op,'audit')
  await click('English')
  await until(()=>button('MCP log') && d.querySelector('.result')?.textContent.includes('Denied'))
  await click('Redo')
  await until(()=>d.getElementById('content').textContent.includes('No operations'))
  assert.ok(!requests.some(r=>['preview','apply','mcp'].includes(r.input?.request?.op)))
})

test('Web keeps project details and confines recording preferences to Settings',async t=>{
  const {root,mount,d,button,until,click,requests}=fixture(t,'browser-project','en',true)
  const file=join(root,'a.txt')
  writeFileSync(file,'before\n')
  const turn=await run(root,{op:'begin',platform:'cli',backend:'codex',agent:'a',session:'s',turn:'1'})
  writeFileSync(file,'after\n')
  await run(root,{op:'end',id:turn.id,status:'completed',paths:['a.txt']})
  mount()
  try {
    await click('View history')
    await click('Settings')
    await click('Record turns only')
    await until(()=>button('Record turns only')?.getAttribute('aria-checked')==='true')
    await click('Back')
    await until(()=>d.getElementById('settingsView').hidden)
    assert.equal(d.querySelector('#content .policy-help'),null)
    assert.ok(!button('Record turns only') && !button('Backends'))
    assert.equal(d.getElementById('projects').value,'test')
    await click('Review · 1 file')
    await until(()=>d.querySelector('.file>summary'))
    const current=d.querySelector('.file>summary')
  assert.ok(current.parentElement.open)
    await until(()=>d.querySelector('.hunk'))
    await click('Settings')
    await until(()=>button('Back'))
    await click('Back')
    assert.equal(d.querySelector('.file>summary'),current)
    assert.ok(d.querySelector('.file[open]'))
    assert.equal(requests.filter(r=>r.method==='capture.recording'&&'turnOnly' in r.input).length,1)
    assert.ok(!requests.some(r=>r.input?.request?.op==='apply'))
  } finally { await recording(false) }
})

test('Orca distinguishes shared capture from an unavailable plugin check',async t=>{
  const {mount,d,button,until,click,replies}=fixture(t,'orca-shared','zh-CN')
  let status={managed:true,active:false,message:'由 Paseo 管理。'}
  replies['capture.setup']=()=>status
  mount()
  await click('设置')
  await until(()=>button('为 Orca 启用增强记录'))
  assert.equal(button('检查更新'),undefined)
  const main=d.getElementById('settingsBody')
  assert.match(main.textContent,/由 Orca 记录/)
  assert.match(main.textContent,/由 Paseo 管理/)
  assert.equal(main.querySelector('.caution'),null)
  status={unknown:true,blocked:true,managed:true,active:true,message:'无法获取插件列表。'}
  await click('重新检查')
  await until(()=>main.textContent.includes('无法获取状态'))
  assert.doesNotMatch(main.textContent,/增强记录已启用|等待信任/)
  assert.equal(button('为 Orca 启用增强记录'),undefined)
})

test('Manual fallback and explicit backend settings',async t=>{
  const {root,mount,d,configured,settings,button,until,click}=fixture(t,'manual')
  mount()
  await until(()=>d.querySelector('.manual summary'))
  d.querySelector('.manual summary').click()
  await click('开始观察')
  await until(()=>button('结束观察'))
  writeFileSync(join(root,'observed.txt'),'manual\n')
  await click('结束观察')
  await until(()=>d.querySelector('summary.file, .file>summary'))
  const {turns}=await run(root,{op:'history'})
  const diff=await run(root,{op:'diff',target:{turnId:turns[0].id}})
  assert.equal(diff.files[0].source,'unknown')
  await click('设置')
  await until(()=>button('启用增强记录'))
  assert.equal(configured.size,0)
  await click('启用增强记录')
  await until(()=>button('停用增强记录'))
  assert.ok(configured.has('antigravity'))
  await click('停用增强记录')
  await until(()=>button('启用增强记录'))
  assert.equal(configured.size,0)
  const pick = d.querySelector('[aria-label="配置后端"]')
  pick.value='codex'
  await pick.onchange()
  await click('启用增强记录')
  await click('已在 /hooks 信任，切换到增强记录')
  await until(()=>settings.get('backendAgents')==='codex')
})

test('Native reveal, folding, file hunk undo and redo leave the Git index untouched',async t=>{
  const {root,mount,d,events,all,button,until,click}=fixture(t,'index')
  const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'})
  git('init','-q')
  const file=join(root,'same.js')
  const initial=Array.from({length:20},(_,i)=>'const line'+(i+1)+' = '+i+';\n').join('')
  const staged=initial.replace('line8','staged')
  const disk=initial.replace('line8','working')
  writeFileSync(file,initial)
  git('add','same.js')
  const turn=await run(root,{op:'begin',platform:'orca',backend:'test',agent:'terminal',session:'S',turn:'abc'})
  writeFileSync(file,staged)
  git('add','same.js')
  writeFileSync(file,disk)
  await run(root,{op:'end',id:turn.id,status:'completed',paths:['same.js']})
  mount()
  events.get('review.turn')({ids:['missing','abc']})
  await until(()=>all('.file>summary').length===1)
  assert.doesNotMatch(d.getElementById('content').textContent,/暂存|撤销此范围|撤销本轮/)
  await until(()=>button('预览撤销此片段'))
  assert.ok(d.querySelector('.plus').textContent.includes('working'))
  const nums=selector=>[...d.querySelector(selector).querySelectorAll('.gutter span')].map(s=>s.textContent)
  assert.deepEqual(nums('.minus'),['8',''])
  assert.deepEqual(nums('.plus'),['','8'])
  const gap=d.querySelector('button.gap')
  gap.click()
  await until(()=>d.querySelector('.gutter').textContent==='11')
  gap.click()
  const mode=d.querySelector('[aria-label="显示方式"]')
  mode.value='split'
  await mode.onchange()
  assert.equal(d.querySelector('.minus').nextSibling.className,'line plus')
  await click('预览撤销此片段')
  await until(()=>button('确认撤销'))
  assert.equal(git('show',':same.js'),staged)
  await click('确认撤销')
  await until(()=>button('预览重做'))
  assert.equal(git('show',':same.js'),staged)
  assert.equal(readFileSync(file,'utf8'),initial)
  await click('预览重做')
  await click('确认重做')
  await until(()=>button('预览重做'))
  assert.equal(git('show',':same.js'),staged)
  assert.equal(readFileSync(file,'utf8'),disk)
  await click('检查点')
  await click('查看文件')
  await until(()=>d.querySelector('.file>summary'))
  assert.equal(d.querySelector('[aria-label="文件来源"]'),null)
  assert.doesNotMatch(d.getElementById('content').textContent,/恢复工作树|恢复到此版本|暂存区/)
  d.querySelector('.file>summary').click()
  await until(()=>button('预览恢复此文件'))
})

test('Switching to an empty Step view preserves the Turn selection and supports language changes',async t=>{
  const {root,mount,d,events,requests,settings,configured,all,button,until,click}=fixture(t,'en','en-GB')
  const file=join(root,'readme.txt')
  writeFileSync(file,'before\n')
  const turn=await run(root,{op:'begin',platform:'orca',backend:'claude',agent:'t',session:'S',turn:'xyz'})
  writeFileSync(file,'after\n')
  await run(root,{op:'end',id:turn.id,status:'completed',paths:['readme.txt']})
  mount()
  await until(()=>button('Review · 1 file'))
  assert.equal(d.title,'Diff Replay')
  assert.equal(d.documentElement.lang,'en')
  assert.deepEqual(all('#tabs button').map(n=>n.textContent),['History','Search','Checkpoints','Operations'])
  assert.equal(requests.at(-1).input.request.lang,'en')
  assert.doesNotMatch(d.getElementById('content').textContent,/\p{Script=Han}/u)
  await click('Review · 1 file')
  await until(()=>d.querySelector('summary'))
  await until(()=>button('Preview hunk undo'))
  const entry=d.querySelector('.file[open]')
  const count=requests.length
  await click('Step')
  assert.equal(d.getElementById('stepMode').getAttribute('aria-pressed'),'true')
  assert.equal(d.getElementById('turnContent').hidden,true)
  await until(()=>d.getElementById('stepContent').textContent.includes('No steps recorded'))
  await click('Turn')
  assert.equal(d.querySelector('.file[open]'),entry)
  assert.deepEqual(requests.slice(count).map(r=>r.input.request.op),['steps'])
  await click('Step')
  await click('中文')
  assert.equal(d.title,'Diff Replay')
  assert.equal(d.documentElement.lang,'zh-CN')
  await until(()=>d.getElementById('stepContent').textContent.includes('暂无步骤记录'))
  assert.ok(button('Step · 步骤'))
  assert.ok(requests.slice(count).every(r=>r.input.request.op==='steps'))
  await click('Turn · 轮次')
  await until(()=>button('预览撤销此片段'))
  assert.equal(d.getElementById('turnMode').getAttribute('aria-pressed'),'true')
  assert.equal(requests.at(-1).input.request.lang,'zh')
  await click('预览撤销此片段')
  await until(()=>button('确认撤销'))
  const previewCount=requests.length
  await click('English')
  await until(()=>button('Confirm undo'))
  assert.equal(requests.length,previewCount)
  assert.equal(readFileSync(file,'utf8'),'after\n')
  assert.equal(settings.size,0)
  await click('Cancel')
  await click('Settings')
  await until(()=>button('Enable enhanced capture'))
  assert.equal(requests.findLast(r=>r.method==='capture.setup').input.lang,'en')
  assert.equal(requests.findLast(r=>r.method==='capture.recording').input.lang,'en')
  assert.match(d.getElementById('settingsBody').textContent,/Recorded by Orca/)
  assert.doesNotMatch(d.getElementById('settingsBody').textContent,/Settings loaded|hooks\.json/)
  assert.doesNotMatch(d.getElementById('settingsBody').textContent,/\p{Script=Han}/u)
  assert.equal(configured.size,0)
  await click('Back')
  await click('Step')
  events.get('review.turn')({ids:['xyz']})
  await until(()=>d.querySelector('#content .file>summary') && !d.getElementById('turnContent').hidden)
  assert.equal(d.getElementById('stepContent').hidden,true)
})

test('Step timeline: nested results, safe rendering, search and a real historical hunk undo',async t=>{
  const {root,mount,d,all,button,until,click,requests}=fixture(t,'steps','en')
  const file=join(root,'task.md')
  const original='one\nb\nc\nd\ne\nf\ng\nh\ni\nlast\n'
  writeFileSync(file,original)
  const turn=await run(root,{op:'begin',platform:'orca',backend:'test',session:'test',turn:'work',agent:'t'})
  const add=entry=>run(root,{op:'recordStep',turnId:turn.id,...entry})
  await add({phase:'point',key:'u',kind:'user',text:'Please edit the file'})
  await add({phase:'point',key:'a',kind:'assistant',text:'This is a **public response**.'})
  const tool={key:'c',kind:'tool',name:'edit_file',parentKey:'a',command:'edit task.md',args:{path:'task.md',password:'never show'}}
  await add({...tool,phase:'start',started:1000})
  writeFileSync(file,original.replace('one','two'))
  const step=await add({...tool,phase:'finish',ended:2250,status:'completed',exitCode:0,
    paths:['task.md'],result:{message:'**Updated** <img src=x onerror=bad()>',stdout:'done'}})
  await run(root,{op:'end',id:turn.id,status:'completed'})
  writeFileSync(file,original.replace('one','two').replace('last','later'))
  mount()
  await until(()=>button('Review · 1 file'))
  await click('Step')
  await until(()=>d.querySelector('.step-item.kind-tool'))
  assert.equal(all('.signal').length,3)
  assert.equal(all('.step-group').length,1)
  const row=d.querySelector('.step-item.kind-tool')
  assert.equal(row.style.getPropertyValue('--indent'),'12px')
  row.click()
  await until(()=>button('View changes'))
  assert.equal(button('Revert step'),undefined)
  const details=d.querySelector('.step-inspector')
  assert.equal(details.querySelector('.step-command').textContent,'edit task.md')
  assert.match(details.textContent,/1\.25 s/)
  assert.match(details.textContent,/task\.md/)
  assert.doesNotMatch(details.textContent,/never show/)
  assert.ok(details.querySelector('.safe-render strong'))
  assert.equal(details.querySelectorAll('img').length,0)
  await click('Raw')
  assert.match(details.querySelector('.raw-step').textContent,/\*\*Updated\*\*/)
  await click('Rendered')
  details.querySelector('.step-artifact summary').click()
  await until(()=>details.querySelector('.step-artifact .safe-render'))
  const artifact=details.querySelector('.step-artifact')
  assert.match(artifact.textContent,/two/)
  assert.doesNotMatch(artifact.textContent,/later/)
  const version=artifact.querySelector('[aria-label="Artifact version"]')
  version.value=step.before
  await version.onchange()
  assert.match(artifact.querySelector('.safe-render').textContent,/one/)
  assert.equal(details.querySelector('[aria-label="Restore full checkpoint"]'),null)
  await click('Preview file restore')
  await until(()=>button('Confirm restore'))
  assert.equal(requests.at(-1).input.request.checkpoint,step.before)
  assert.equal(requests.at(-1).input.request.path,'task.md')
  await click('Cancel')
  await until(()=>button('View changes'))
  assert.match(readFileSync(file,'utf8'),/later/)
  await click('View changes')
  await until(()=>d.querySelector('#stepContent .file>summary'))
  assert.ok(d.querySelector('#stepContent .file[open]'))
  await click('Preview hunk undo')
  await until(()=>button('Confirm undo'))
  const preview=requests.at(-1).input.request
  assert.equal(preview.target.stepId,step.id)
  assert.equal(preview.path,'task.md')
  assert.equal(preview.hunk,0)
  await click('Confirm undo')
  await until(()=>button('Preview redo'))
  assert.equal(readFileSync(file,'utf8'),original.replace('last','later'))
  await click('Preview redo')
  await click('Confirm redo')
  await until(()=>button('Preview redo'))
  assert.equal(readFileSync(file,'utf8'),original.replace('one','two').replace('last','later'))
  await click('Steps')
  await until(()=>d.querySelector('#stepContent [type=search]'))
  const query=d.querySelector('#stepContent [type=search]')
  query.value='public response'
  d.querySelector('.step-toolbar [aria-label="Search"]').click()
  await until(()=>all('.step-item').length===1)
  assert.ok(d.querySelector('.step-item.kind-assistant'))
  await click('中文')
  await until(()=>d.querySelector('#stepContent [aria-label="步骤详情"]'))
  assert.equal(all('.step-item').length,1)
})

test('Turn-only capture is independent of the active mode and keeps historical steps',async t=>{
  const {root,mount,d,until,click}=fixture(t,'policy','en-US')
  const begin=turn=>run(root,{op:'begin',platform:'orca',backend:'test',session:'demo',turn,agent:'test'})
  const record=(turn,text)=>run(root,{op:'recordStep',phase:'point',key:'p',turnId:turn.id,kind:'user',text})
  const saved=await begin('previous')
  await record(saved,'Saved request')
  await run(root,{op:'end',id:saved.id,status:'completed'})
  mount()
  const toggle=()=>d.querySelector('#settingsView:not([hidden]) .record-toggle')
  try {
    await until(()=>d.querySelector('.timeline'))
    assert.equal(d.querySelector('.record-toggle'),null)
    await click('Settings')
    await until(()=>toggle())
    assert.equal(toggle().getAttribute('aria-checked'),'false')
    await click('Record turns only')
    await until(()=>toggle().getAttribute('aria-checked')==='true')
    assert.equal((await recording()).turnOnly,true)
    const active=await begin('turn-only')
    await record(active,'not retained')
    await click('Back')
    await click('Step')
    await until(()=>d.querySelector('#stepContent .step-item'))
    assert.equal(d.querySelector('.record-toggle'),null)
    assert.match(d.getElementById('stepContent').textContent,/Saved request/)
    assert.doesNotMatch(d.getElementById('stepContent').textContent,/not retained/)
    assert.equal((await recording()).turnOnly,true)
    await click('Settings')
    await until(()=>toggle()?.getAttribute('aria-checked')==='true')
    await click('Record turns only')
    await until(()=>toggle().getAttribute('aria-checked')==='false')
    assert.equal((await recording()).turnOnly,false)
    await record(active,'still not retained')
    await run(root,{op:'end',id:active.id,status:'completed'})
    const resumed=await begin('resumed')
    await record(resumed,'next')
    assert.deepEqual((await run(root,{op:'steps'})).steps.map(s=>s.summary),['next','Saved request'])
  } finally { await recording(false) }
})

test('File history restores only the chosen file and leaves unrelated work and the index untouched',async t=>{
  const {root,mount,d,button,until,click,requests}=fixture(t,'versions','en-US')
  const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'})
  git('init','-q')
  const path='changes.txt'
  const file=join(root,path)
  const unrelated=join(root,'other.txt')
  const turns=[]
  writeFileSync(file,'baseline\n')
  git('add',path)
  for (const n of [1,2,3]) {
    const turn=await run(root,{op:'begin',platform:'orca',backend:'test',session:'S',turn:'version-'+n,agent:'t'})
    writeFileSync(file,'staged-'+n+'\n')
    git('add',path)
    writeFileSync(file,'disk-'+n+'\n')
    writeFileSync(unrelated,'other-'+n+'\n')
    turns.push(await run(root,{op:'end',id:turn.id,status:'completed',paths:[path]}))
  }
  mount()
  await until(()=>d.querySelector('.search input'))
  d.querySelector('.search input').value=path
  d.querySelector('.search button').click()
  const version=()=>d.querySelector('.version-picker .viewer')?.textContent
  await until(()=>version()?.includes('disk-2'))
  assert.ok(requests.some(r=>r.input.request?.followRenames===true))
  await click('Older turn')
  await until(()=>version()?.includes('disk-1'))
  await click('After turn')
  await until(()=>version()?.includes('disk-2'))
  assert.equal(d.querySelector('[aria-label="Version source"]'),null)
  await click('Preview file restore')
  await until(()=>button('Confirm restore'))
  assert.deepEqual(structuredClone(requests.at(-1).input.request),{
    op:'preview',action:'restoreFile',path,side:'after',turnId:turns[1].id,lang:'en'
  })
  assert.equal(git('show',':'+path),'staged-3\n')
  await click('Confirm restore')
  await until(()=>version()?.includes('disk-1'))
  assert.equal(git('show',':'+path),'staged-3\n')
  assert.equal(readFileSync(file,'utf8'),'disk-2\n')
  assert.equal(readFileSync(unrelated,'utf8'),'other-3\n')
  await click('Preview redo')
  await click('Confirm redo')
  await until(()=>button('Preview redo'))
  assert.equal(git('show',':'+path),'staged-3\n')
  assert.equal(readFileSync(file,'utf8'),'disk-3\n')
  await click('History')
  await until(()=>d.querySelector('[aria-label="Turn actions"]'))
  d.querySelector('[aria-label="Turn actions"]').click()
  assert.doesNotMatch(d.getElementById('content').textContent,/Restore workspace|Preview turn revert|Preview restore to before/)
  assert.ok(requests.every(r=>!r.input.request?.layer && !r.input.request?.target?.layer))
  assert.equal(readFileSync(unrelated,'utf8'),'other-3\n')
})

test('Restoring an absent historical file does not bypass untracked deletion confirmation',async t=>{
  const {root,mount,d,until,click}=fixture(t,'before-create')
  const turn=await run(root,{op:'begin',platform:'orca',backend:'test',session:'S',turn:'new',agent:'t'})
  const file=join(root,'new.txt')
  writeFileSync(file,'new\n')
  await run(root,{op:'end',id:turn.id,status:'completed'})
  mount()
  await until(()=>d.querySelector('.search input'))
  d.querySelector('.search input').value='new.txt'
  d.querySelector('.search button').click()
  await click('预览恢复此文件')
  await until(()=>d.querySelector('input[type=checkbox]'))
  assert.equal(d.querySelector('#content button.primary').disabled,true)
  await click('取消')
  assert.equal(readFileSync(file,'utf8'),'new\n')
})
