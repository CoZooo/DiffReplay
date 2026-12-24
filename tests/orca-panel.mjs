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
import { run } from '../plugins/orca/bridge.mjs'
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
function fixture(t,name,locale='zh-CN') {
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
    if (action==='enable') configured.add(backend)
    if (action==='disable') configured.delete(backend)
    return {active:configured.has(backend),managed:configured.has(backend),message:lang==='zh'?'设置已读取':'Settings loaded'}
  })
  w.scrollTo = ()=>{}
  w.TextDecoder = TextDecoder
  const caller = {panel:{id:'panel',surface:'panel',contributionId:'review'},signal:new AbortController().signal}
  w.orca = {locale,settings:prefs,on,plugin:{on,request:(method,input)=>{
    requests.push({method,input})
    return handlers.get(method)(input,caller)
  }}}
  const mount = ()=>w.eval(d.querySelector('script').textContent)
  const all = selector=>[...d.querySelectorAll(selector)]
  const button = label=>all('button').find(b=>b.textContent===label && !b.disabled)
  async function until(fn) {
    const start = Date.now()
    while (!fn()) {
      const message=d.getElementById('alert').textContent
      if (message || Date.now()-start>10000) throw Error(message || 'Timed out: '+fn.toString())
      await delay(15)
    }
  }
  async function click(label) {await until(()=>button(label));button(label).click()}
  return {root,mount,d,events,configured,settings,all,button,until,click,requests}
}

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

test('Step is a reversible entry only; language follows Orca and can be changed in either mode',async t=>{
  const {root,mount,d,events,requests,settings,configured,all,button,until,click}=fixture(t,'en','en-GB')
  const file=join(root,'readme.txt')
  writeFileSync(file,'before\n')
  const turn=await run(root,{op:'begin',platform:'orca',backend:'claude',agent:'t',session:'S',turn:'xyz'})
  writeFileSync(file,'after\n')
  await run(root,{op:'end',id:turn.id,status:'completed',paths:['readme.txt']})
  mount()
  await until(()=>button('Review · 1 file'))
  assert.equal(d.title,'DiffReplay')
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
  assert.match(d.getElementById('stepContent').textContent,/Coming soon/)
  assert.equal(all('#stepContent button').length,1)
  await click('Back to Turn')
  assert.equal(d.querySelector('.file[open]'),entry)
  assert.equal(requests.length,count)
  await click('Step')
  await click('中文')
  assert.equal(d.title,'DiffReplay')
  assert.equal(d.documentElement.lang,'zh-CN')
  assert.match(d.getElementById('stepContent').textContent,/即将开放/)
  assert.ok(button('Step · 步骤'))
  assert.equal(requests.length,count)
  await click('返回 Turn · 轮次')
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
  await until(()=>d.querySelector('.file>summary'))
  assert.equal(d.getElementById('stepContent').hidden,true)
})
