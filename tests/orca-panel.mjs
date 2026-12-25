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
  },run,async (backend,action,lang)=>{
    if (replies['capture.setup']) return replies['capture.setup']({backend,action,lang})
    if (action==='enable') configured.add(backend)
    if (action==='disable') configured.delete(backend)
    return {active:configured.has(backend),managed:configured.has(backend),message:lang==='zh'?'设置已读取':'Settings loaded'}
  })
  if (web) {
    const enabled = new Set()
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

test('Overview separates worktrees, opens recent and workspace diffs and resets pending restores',async t=>{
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
  assert.equal(button('Settings'),undefined)
  assert.ok(button('Backends'))
  await click('Revert selection')
  await until(()=>button('Apply changes'))
  await click('Overview')
  await until(()=>all('.project').length===2)
  assert.deepEqual(all('.metrics dd').map(n=>n.textContent),['2','2','2','0'])
  assert.equal(button('Apply changes'),undefined)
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
  await click('Workspace diff')
  await until(()=>d.querySelector('.file>summary'))
  assert.equal(requests.at(-1).input.workspace,'another')
  assert.equal(requests.at(-1).input.request.target.workspace,true)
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
  await until(()=>d.getElementById('notice').textContent.includes('Turn-only'))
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

test('Web keeps project details and a read-only recording hint after returning from Settings',async t=>{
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
    await until(()=>d.querySelector('#content .policy-help:not([hidden])'))
    assert.ok(!button('Record turns only') && !button('Backends'))
    assert.equal(d.getElementById('projects').value,'test')
    await click('Review · 1 file')
    await until(()=>d.querySelector('.file>summary'))
    const current=d.querySelector('.file>summary')
    current.click()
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
  await click('后端')
  await until(()=>button('为 Orca 启用增强记录'))
  const main=d.getElementById('content')
  assert.match(main.textContent,/使用 Orca 事件/)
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
  await click('后端')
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

test('Native reveal, folding, staged-only hunk revert and redo preserve disk edits',async t=>{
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
  await until(()=>all('.file>summary').length===2)
  d.querySelector('.file .tag.staged').closest('summary').click()
  await until(()=>button('撤销片段'))
  assert.ok(d.querySelector('.plus').textContent.includes('staged'))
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
  await click('撤销片段')
  await until(()=>button('确认应用并修改暂存区'))
  assert.match(d.querySelector('.caution').textContent,/Git 暂存区/)
  assert.equal(git('show',':same.js'),staged)
  await click('确认应用并修改暂存区')
  await until(()=>button('预览重做'))
  assert.equal(git('show',':same.js'),initial)
  assert.equal(readFileSync(file,'utf8'),disk)
  await click('预览重做')
  await click('确认应用并修改暂存区')
  await until(()=>button('预览重做'))
  assert.equal(git('show',':same.js'),staged)
  assert.equal(readFileSync(file,'utf8'),disk)
  await click('检查点')
  await click('查看文件')
  await until(()=>d.querySelector('[aria-label="文件来源"]'))
  const source=d.querySelector('[aria-label="文件来源"]')
  source.value='staged'
  await source.onchange()
  await until(()=>button('恢复暂存区'))
  d.querySelector('.file>summary').click()
  await until(()=>button('恢复文件'))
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
  assert.deepEqual(all('#tabs button').map(n=>n.textContent),['History','Workspace','Checkpoints','Redo','Backends'])
  assert.equal(requests.at(-1).input.request.lang,'en')
  assert.doesNotMatch(d.getElementById('content').textContent,/\p{Script=Han}/u)
  await click('Review · 1 file')
  await until(()=>d.querySelector('summary'))
  d.querySelector('summary').click()
  await until(()=>button('Revert hunk'))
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
  await until(()=>button('撤销片段'))
  assert.equal(d.getElementById('turnMode').getAttribute('aria-pressed'),'true')
  assert.equal(requests.at(-1).input.request.lang,'zh')
  await click('撤销片段')
  await until(()=>button('确认应用'))
  const previewCount=requests.length
  await click('English')
  await until(()=>button('Apply changes'))
  assert.equal(requests.length,previewCount)
  assert.equal(readFileSync(file,'utf8'),'after\n')
  assert.equal(settings.size,0)
  await click('Cancel')
  await click('Backends')
  await until(()=>button('Enable enhanced capture'))
  assert.equal(requests.at(-1).input.lang,'en')
  assert.match(d.getElementById('content').textContent,/Settings loaded/)
  assert.doesNotMatch(d.getElementById('content').textContent,/\p{Script=Han}/u)
  assert.equal(configured.size,0)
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
  await until(()=>button('Revert step'))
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
  details.querySelector('[aria-label="Restore full checkpoint"]').click()
  await click('Preview restore to before')
  await until(()=>button('Apply changes'))
  assert.equal(requests.at(-1).input.request.checkpoint,step.before)
  await click('Cancel')
  await until(()=>button('Revert step'))
  assert.match(readFileSync(file,'utf8'),/later/)
  await click('View changes')
  await until(()=>d.querySelector('#stepContent .file>summary'))
  d.querySelector('#stepContent .file>summary').click()
  await click('Revert hunk')
  await until(()=>button('Apply changes'))
  const preview=requests.at(-1).input.request
  assert.equal(preview.target.stepId,step.id)
  assert.equal(preview.path,'task.md')
  assert.equal(preview.hunk,0)
  await click('Apply changes')
  await until(()=>button('Preview redo'))
  assert.equal(readFileSync(file,'utf8'),original.replace('last','later'))
  await click('Preview redo')
  await click('Apply changes')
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
  const toggle=()=>d.querySelector('main:not([hidden]) .record-toggle:not([hidden])')
  try {
    await until(()=>toggle())
    assert.equal(toggle().getAttribute('aria-checked'),'false')
    await click('Record turns only')
    await until(()=>toggle().getAttribute('aria-checked')==='true')
    assert.equal((await recording()).turnOnly,true)
    const active=await begin('turn-only')
    await record(active,'not retained')
    await click('Step')
    await until(()=>d.querySelector('#stepContent .step-item'))
    assert.match(d.getElementById('stepContent').textContent,/Saved request/)
    assert.doesNotMatch(d.getElementById('stepContent').textContent,/not retained/)
    assert.equal((await recording()).turnOnly,true)
    await click('Backends')
    await until(()=>d.querySelector('#stepContent .policy .record-toggle'))
    await click('Record turns only')
    await until(()=>d.querySelector('#stepContent .policy .record-toggle').getAttribute('aria-checked')==='false')
    assert.equal((await recording()).turnOnly,false)
    await record(active,'still not retained')
    await run(root,{op:'end',id:active.id,status:'completed'})
    const resumed=await begin('resumed')
    await record(resumed,'next')
    assert.deepEqual((await run(root,{op:'steps'})).steps.map(s=>s.summary),['next','Saved request'])
  } finally { await recording(false) }
})

test('File history moves between turns, restores one layer only and offers redo',async t=>{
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
  const layer=d.querySelector('[aria-label="Version source"]')
  layer.value='staged'
  await layer.onchange()
  await until(()=>version()?.includes('staged-2'))
  await click('Preview file restore')
  await until(()=>button('Apply and update Git index'))
  assert.deepEqual(structuredClone(requests.at(-1).input.request),{
    op:'preview',action:'restoreFile',path,side:'after',layer:'staged',turnId:turns[1].id,lang:'en',skip:[]
  })
  assert.equal(git('show',':'+path),'staged-3\n')
  await click('Apply and update Git index')
  await until(()=>version()?.includes('staged-1'))
  assert.equal(git('show',':'+path),'staged-2\n')
  assert.equal(readFileSync(file,'utf8'),'disk-3\n')
  assert.equal(readFileSync(unrelated,'utf8'),'other-3\n')
  await click('Preview redo')
  await click('Apply and update Git index')
  await until(()=>button('Preview redo'))
  assert.equal(git('show',':'+path),'staged-3\n')
  await click('History')
  await until(()=>d.querySelector('[aria-label="Turn actions"]'))
  d.querySelector('[aria-label="Turn actions"]').click()
  await click('Restore workspace to before this turn')
  await until(()=>button('Apply and update Git index'))
  assert.equal(requests.at(-1).input.request.action,'restore')
  assert.equal(requests.at(-1).input.request.checkpoint,turns[2].before)
  assert.match(d.getElementById('content').textContent,/entire workspace/)
  await click('Cancel')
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
