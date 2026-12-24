import { assert, test, mountWorker, mockHost } from 'orca/testing'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import * as worker from './worker.mjs'
import { terminals } from './backends.mjs'
import { mutationPaths } from './evidence.mjs'

const workspace = 'identity:test'
const terminalId = 'terminal-a'
const base = mkdtempSync(join(tmpdir(), 'diffreplay-orca-'))
const root = join(base, 'work')
mkdirSync(root)
process.env.DIFFREPLAY_HOME = join(base, 'history')
const event = {
  workspaceId: 'raw', workspaceListId: workspace, terminalId, paneKey: 'tab:pane',
  sessionId: 'session-a', receivedAt: 100
}
const row = { id: workspace, kind:'worktree', name:'sandbox', path:root, branch:'test', hostId:'local' }
const remote = { ...row, hostId:'ssh:remote', id:'remote' }
function mount(precise = false, module = worker, backendAgents = '') {
  const host = mockHost({
    capabilities:['workspace:read','agent:read','settings:own'],
    settings: { openCodeBackend:precise,backendAgents },
    results:{
      'workspace.list': { workspaces:[row,remote], truncated:false },
      'workspace.readContext': {
        workspaceId:workspace, branch:'test', displayName:'sandbox', terminals:[{id:terminalId}]
      },
      'terminal.list': {terminals:[{id:terminalId,title:'Local task'}],truncated:false},
      'agents.list': { agents:[{
        terminalId, sessionId:event.sessionId, title:'test', agent:'opencode', stateStartedAt:1, state:'working'
      }] }
    }
  })
  return mountWorker(module,{host})
}
async function review(w,request) {
  const r = await w.request('review',{workspace,request})
  return JSON.parse(r.json)
}

test('Orca worker, real Python core: shell, editor, interruption, restart, revert and redo', async () => {
  let w = await mount()
  assert.equal((await w.request('projects',{})).rows.length,1)
  const file = join(root,'script.txt')
  writeFileSync(file,'before\n')
  await w.hooks.fire('agent.prompt.before',{agent:'opencode',terminalId,prompt:'change',inputKind:'launch'})
  await w.emit('agent.status.changed',{...event,state:'working'})
  execFileSync('sh',['-c','printf "after\\n" > script.txt'],{cwd:root})
  await w.hooks.fire('editor.save.before',{workspaceId:'raw',path:'manual.txt',text:'user',languageId:'txt'})
  writeFileSync(join(root,'manual.txt'),'user')
  await w.emit('agent.status.changed',{...event,state:'waiting',receivedAt:120})
  assert.deepEqual(w.logs,[])
  const active = await review(w,{op:'history'})
  assert.equal(active.turns.length,1)
  assert.equal(active.turns[0].status,'active')
  await w.deactivate()
  w = await mount()
  await w.emit('agent.status.changed',{...event,state:'done',receivedAt:220,
    mainAgent:{state:'done',stateStartedAt:210,outcome:'interruption'}})
  assert.deepEqual(w.logs,[])
  const {turns} = await review(w,{op:'history'})
  assert.equal(turns.length,1)
  assert.equal(turns[0].status,'interrupted')
  assert.equal(turns[0].session,event.sessionId)
  const target = {turnId:turns[0].id}
  const d = await review(w,{op:'diff',target,detail:true})
  assert.equal(d.files.find(f=>f.path==='script.txt').source,'unknown')
  assert.equal(d.files.find(f=>f.path==='manual.txt').source,'user')
  const s = await review(w,{op:'diff',target:{session:event.sessionId}})
  assert.deepEqual(s.files.map(f=>f.path),['script.txt'])
  const p = await review(w,{op:'preview',action:'revert',target,path:'script.txt',hunk:0})
  assert.deepEqual(p.conflicts,[])
  const result = await review(w,{op:'apply',token:p.token,confirm:true})
  assert.equal(readFileSync(file,'utf8'),'before\n')
  const redo = await review(w,{op:'preview',action:'redo',operation:result.operation})
  await review(w,{op:'apply',token:redo.token,confirm:true})
  assert.equal(readFileSync(file,'utf8'),'after\n')
  assert.equal(readFileSync(join(root,'manual.txt'),'utf8'),'user')
  assert.deepEqual(w.refusals,[])
  await w.deactivate()
})

test('Backend mode injects identity and suppresses duplicate OpenCode rows', async () => {
  const w = await mount(true)
  const decision = await w.hooks.fire('agent.launch.before',{
    agent:'opencode',workspaceId:'raw',workspaceKind:'worktree',terminalId,command:'opencode',env:{KEEP:'yes'}
  })
  assert.equal(decision.kind,'continue')
  assert.deepEqual(decision.event.env,{KEEP:'yes',DIFFREPLAY_PLATFORM:'orca',
    DIFFREPLAY_AGENT:'orca:'+terminalId,DIFFREPLAY_BACKEND:'opencode'})
  const before = await review(w,{op:'history'})
  await w.emit('agent.status.changed',{...event,state:'working'})
  await w.emit('agent.status.changed',{...event,state:'done',receivedAt:200})
  assert.deepEqual((await review(w,{op:'history'})).turns,before.turns)
  assert.deepEqual(w.logs,[])
  await w.deactivate()
})

test('New session with late terminal identity: explicit tool output vs incidental read',async()=>{
  const w = await mount()
  const early = {workspaceId:'raw',workspaceListId:workspace,paneKey:'tab:late',state:'working',receivedAt:320}
  await w.emit('agent.status.changed',early)
  const late = {...early,terminalId:'terminal-b',sessionId:'late',receivedAt:330}
  await w.emit('agent.status.changed',late)
  for (const [tool,path] of [['Write','written.txt'],['Read','read.txt']]) {
    const call = {agent:'claude',workspaceId:'raw',terminalId:late.terminalId,tool,input:{file_path:path}}
    await w.hooks.fire('agent.tool.before',call)
    writeFileSync(join(root,path),'changed')
    await w.hooks.fire('agent.tool.after',{...call,output:{filePath:path}})
  }
  await w.emit('agent.status.changed',{...late,receivedAt:350,state:'done',
    mainAgent:{state:'done',stateStartedAt:340,outcome:'cancellation'}})
  assert.deepEqual(w.logs,[])
  const {turns} = await review(w,{op:'history',session:'late'})
  assert.equal(turns.length,1)
  assert.equal(turns[0].status,'canceled')
  assert.equal(turns[0].backend,'claude')
  assert.equal(turns[0].agent,'orca:terminal-b')
  const d = await review(w,{op:'diff',target:{turnId:turns[0].id}})
  assert.equal(d.files.find(f=>f.path==='written.txt').source,'agent')
  assert.equal(d.files.find(f=>f.path==='read.txt').source,'unknown')
  assert.deepEqual((await review(w,{op:'history',status:'active'})).turns,[])
  await w.deactivate()
})

test('RPC refuses untrusted roots/lifecycle actions and requires panel-bound preview + extra confirmation',async()=>{
  const w = await mount()
  await assert.rejects(w.request('review',{workspace:'remote',request:{op:'history'}}))
  await assert.rejects(review(w,{op:'begin'}))
  await assert.rejects(review(w,{op:'apply',token:'tampered',confirm:true}))
  const p = await review(w,{op:'preview',action:'revert',target:{workspace:true,layer:'untracked'}})
  assert.ok(p.untrackedDeletes.length)
  await assert.rejects(review(w,{op:'apply',token:p.token,confirm:true}))
  assert.equal(readFileSync(join(root,'manual.txt'),'utf8'),'user')
  await w.deactivate()
})

test('Multi-part response preserves split UTF-8 bytes over 1 MiB',async()=>{
  const payload = {text:'路径🧩'.repeat(140001)}
  const w = await mount(false,{default:orca=>worker.register(orca,async()=>payload)})
  let r = await w.request('review',{workspace,request:{op:'state'}})
  const chunks = []
  assert.ok(r.more)
  while (r) {
    chunks.push(Buffer.from(r.data,'base64'))
    r = r.more ? await w.request('review.more',r.more) : null
  }
  assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()),payload)
  await w.deactivate()
})

test('An index write needs its own confirmation even if an untracked deletion was approved',async()=>{
  const applied = []
  const w = await mount(false,{default:api=>worker.register(api,async (_,request)=>{
    if (request.op==='preview') return {
      token:'mix', conflicts:[], indexWrites:['staged.js'], untrackedDeletes:['new.js']
    }
    applied.push(request)
    return {operation:'safe',count:2}
  })})
  const preview = await review(w,{op:'preview',action:'restore',checkpoint:'historical'})
  const request = {op:'apply',token:preview.token,confirm:true}
  await assert.rejects(review(w,{...request,confirmUntracked:true}))
  await assert.rejects(review(w,{...request,confirmIndex:true}))
  assert.equal(applied.length,0)
  await review(w,{...request,confirmIndex:true,confirmUntracked:true})
  assert.equal(applied.length,1)
  await w.deactivate()
})

test('A local manual window survives worker restart and never claims edits or accepts an automatic Stop',async()=>{
  let w = await mount()
  const action = (action,data={})=>w.request('capture.manual',{workspace,action,terminalId,...data},{panel:'review'})
  await assert.rejects(action('start',{workspace:'remote'}))
  await assert.rejects(action('start',{terminalId:'outside'}))
  const {id} = await action('start')
  await assert.rejects(action('start'))
  await w.emit('agent.status.changed',{...event,state:'working'})
  writeFileSync(join(root,'manual-window.txt'),'observation\n')
  await w.emit('agent.status.changed',{...event,state:'done',receivedAt:150})
  const records = await review(w,{op:'history',agent:'orca:'+terminalId,status:'active'})
  assert.deepEqual(records.turns.map(t=>t.id),[id])
  await w.deactivate()
  w = await mount()
  w.host.respond('terminal.list',{terminals:[],truncated:false})
  const list = await action('list')
  assert.equal(list.current[0].turnId,id)
  await assert.rejects(action('end',{turnId:'foreign'}))
  await action('end',{turnId:id})
  await assert.rejects(action('end',{turnId:id}))
  const diff = await review(w,{op:'diff',target:{turnId:id}})
  assert.deepEqual(diff.files.map(f=>[f.path,f.source]),[['manual-window.txt','unknown']])
  assert.deepEqual(w.logs,[])
  await w.deactivate()
})

function recordingWorker(log,manage = async () => ({active:false,managed:false,message:'test'})) {
  return { default: api => worker.register(api,async (path,q) => {
    assert.equal(path,root)
    if (q.op === 'history') return {turns:[]}
    log.push(q)
    if (q.op === 'begin') return {...q,id:'record-' + log.length}
    return {id:q.id}
  },manage) }
}

// Exercise Orca's own event validator and worker bridge for all catalog entries,
// even those without managed tool hooks. These are event replays, not CLI runs.
for (const backend of [...terminals,'custom-agent']) {
  test('Orca terminal status: ' + backend,async () => {
    const log = []
    const w = await mount(false,recordingWorker(log))
    const launch = {agent:backend,workspaceId:workspace,workspaceKind:'worktree',terminalId,command:backend,env:{}}
    await w.hooks.fire('agent.launch.before',launch)
    await w.hooks.fire('agent.prompt.before',{agent:backend,terminalId,prompt:'private',inputKind:'launch'})
    for (const [i,state] of ['working','blocked','working','done'].entries()) {
      await w.emit('agent.status.changed',{...event,state,receivedAt:100+i})
    }
    assert.deepEqual(w.logs,[])
    assert.deepEqual(log.map(q=>q.op),['begin','end'])
    assert.deepEqual(log.map(q=>q.backend),[backend,backend])
    assert.equal(log[1].session,event.sessionId)
    assert.equal(log[1].status,'completed')
    assert.ok(!JSON.stringify(log).includes('private'))
    await w.deactivate()
  })
}

test('Delegation is explicit, preserves env and never suppresses unidentified providers', async () => {
  const log = []
  const w = await mount(true,recordingWorker(log),'codex, claude, *,gemini')
  w.host.respond('agents.list',{agents:[]})
  const opts = {workspaceId:workspace,workspaceKind:'worktree',terminalId,command:'claude',env:{LANG:'C'}}
  const decision = await w.hooks.fire('agent.launch.before',{...opts,agent:'claude'})
  assert.equal(decision.event.env.DIFFREPLAY_BACKEND,'claude')
  assert.equal(decision.event.env.LANG,'C')
  await w.emit('agent.status.changed',{...event,state:'working'})
  await w.emit('agent.status.changed',{...event,state:'done',receivedAt:110})
  assert.deepEqual(log,[])
  const unknown = {...event,terminalId:'new',paneKey:'new:0'}
  await w.emit('agent.status.changed',{...unknown,state:'working'})
  await w.hooks.fire('agent.tool.before',{agent:'custom',terminalId:'new',workspaceId:'raw',tool:'Write',input:{path:'f'},callId:'c'})
  const result = {agent:'custom',workspaceId:'raw',tool:'Write',input:{path:'f'},output:{success:true},callId:'c'}
  await w.hooks.fire('agent.tool.after',result)
  await w.hooks.fire('agent.tool.after',result)
  await w.emit('agent.status.changed',{...unknown,state:'done',receivedAt:120})
  assert.deepEqual(w.logs,[])
  assert.deepEqual(log.map(q=>q.op),['begin','evidence','end'])
  assert.deepEqual(log[1].paths,['f'])
  assert.equal(log[0].backend,'unknown')
  assert.equal(log[2].backend,'custom')
  await w.deactivate()
})

test('A late end cannot terminate a newer session in a reused terminal',async()=>{
  const log = []
  const w = await mount(false,recordingWorker(log))
  w.host.respond('agents.list',{agents:[]})
  await w.emit('agent.status.changed',{...event,state:'working'})
  await w.emit('agent.status.changed',{...event,state:'working',sessionId:'session-b',receivedAt:110})
  await w.emit('agent.status.changed',{...event,state:'done',receivedAt:120})
  await w.emit('agent.status.changed',{...event,state:'working',receivedAt:105})
  await w.emit('agent.status.changed',{...event,state:'done',sessionId:'session-b',receivedAt:140,
    mainAgent:{state:'done',stateStartedAt:140,outcome:'failure'}})
  assert.deepEqual(w.logs,[])
  assert.deepEqual(log.map(q=>[q.op,q.session,q.status]),[
    ['begin','session-a',undefined],['end','session-a','interrupted'],
    ['begin','session-b',undefined],['end','session-b','failed']
  ])
  await w.deactivate()
})

test('Provisional terminal events leave an independent active hook untouched',async()=>{
  const calls = []
  const delegated = {agent:'orca:'+terminalId,session:event.sessionId,turn:'native-message',backend:'codex'}
  const w = await mount(false,{default:api=>worker.register(api,async (_,q)=>{
    if (q.op === 'history') return {turns:[delegated]}
    calls.push(q)
    return {id:'unexpected'}
  })})
  w.host.respond('agents.list',{agents:[]})
  await w.emit('agent.status.changed',{...event,state:'working'})
  await w.emit('agent.status.changed',{...event,state:'done',receivedAt:120})
  assert.deepEqual(w.logs,[])
  assert.deepEqual(calls,[])
  await w.deactivate()
})

test('Only confirmed changes in the local tree provide mutation evidence',()=>{
  const patch = '*** Begin Patch\n*** Update File: file.js\n@@\n-a\n+b\n*** End Patch'
  const result = 'Success. Updated the following files:\nM file.js\nM unrelated.js'
  const parse = (tool,input,output) => mutationPaths(root,{tool,input,output})
  assert.deepEqual(parse('apply_patch',{patch},result),['file.js'])
  assert.deepEqual(parse('apply_patch',patch,{success:true}),['file.js'])
  assert.deepEqual(parse('exec_command',{cmd:patch},result),[])
  assert.deepEqual(parse('str_replace',{path:'a'},{success:true}),['a'])
  assert.deepEqual(parse('replace_file_content',{TargetFile:'b'},{ok:true}),['b'])
  assert.deepEqual(parse('edit_file',{Path:'c'},{status:'completed'}),['c'])
  assert.deepEqual(parse('Edit',{file_path:'d'},{editPatch:{filePath:'d'}}),['d'])
  assert.deepEqual(parse('Write',{file_path:'d'},{filePath:'e'}),[])
  assert.deepEqual(parse('Write',{file_path:'d'},{filePath:'d',status:'failed'}),[])
  assert.deepEqual(parse('Write',{file_path:'../other'},{success:true}),[])
  assert.deepEqual(parse('patch',{patch},{success:false}),[])
  assert.deepEqual(parse('Read',{file_path:'e'},{filePath:'e'}),[])
  const agy = {agent:'antigravity',tool:'write_file',input:{Path:join(root,'note.txt')}}
  assert.deepEqual(mutationPaths(root,{...agy,output:'ok'}),['note.txt'])
  assert.deepEqual(mutationPaths(root,{...agy,output:'permission denied'}),[])
  assert.deepEqual(mutationPaths(root,{...agy,tool:'read_file',output:'ok'}),[])
  assert.deepEqual(mutationPaths(root,{...agy,tool:'run_command',output:'ok'}),[])
})

test('One-click setup is panel-scoped, explicit, and changes only subsequent agy launches',async()=>{
  const calls = [], log = []
  let enabled = false
  const manage = async (backend,action) => {
    calls.push([backend,action])
    if (action==='enable') enabled = true
    if (action==='disable') enabled = false
    return {active:enabled,managed:enabled,message:'test'}
  }
  const w = await mount(false,recordingWorker(log,manage))
  w.host.respond('agents.list',{agents:[]})
  const backend = 'antigravity'
  const opts = {agent:backend,terminalId,workspaceId:workspace,workspaceKind:'worktree',command:'agy',env:{}}
  const panel = {panel:'review'}
  const setup = action=>w.request('capture.setup',{backend,action},panel)
  await assert.rejects(w.request('capture.setup',{backend,action:'enable'},{panel:'foreign'}))
  await assert.rejects(w.request('capture.setup',{backend,action:'enable',path:'/tmp'},panel))
  await assert.rejects(w.request('capture.setup',{backend:'unlisted',action:'enable'},panel))
  await assert.rejects(setup('invalid'))
  assert.deepEqual(calls,[])
  const prior = await w.hooks.fire('agent.launch.before',opts)
  assert.deepEqual(prior.event.env,{})
  assert.deepEqual(calls,[[backend,'status']])
  assert.equal((await setup('enable')).active,true)
  // This old terminal did not load the new bundle. Keep Orca's status fallback.
  await w.emit('agent.status.changed',{...event,state:'working'})
  await w.emit('agent.status.changed',{...event,state:'done',receivedAt:110})
  assert.deepEqual(log.map(r=>r.op),['begin','end'])
  const fresh = await w.hooks.fire('agent.launch.before',opts)
  assert.deepEqual(fresh.event.env,{DIFFREPLAY_AGENT:'orca:'+terminalId,DIFFREPLAY_PLATFORM:'orca',DIFFREPLAY_BACKEND:backend})
  await w.emit('agent.status.changed',{...event,state:'working',receivedAt:120})
  await w.emit('agent.status.changed',{...event,state:'done',receivedAt:130})
  assert.equal(log.length,2)
  const isolated = await w.hooks.fire('agent.launch.before',{...opts,command:'agy --gemini-dir /isolated'})
  assert.deepEqual(isolated.event.env,{})
  assert.equal((await setup('disable')).active,false)
  assert.deepEqual((await w.hooks.fire('agent.launch.before',opts)).event.env,{})
  assert.deepEqual(w.logs,[])
  await w.deactivate()
})

test('Managed registration preserves custom env; Codex requires separate trust',async()=>{
  const manage = async () => ({active:true,managed:true,message:'test'})
  const w = await mount(false,recordingWorker([],manage))
  const launch = (target,agent) => target.hooks.fire('agent.launch.before',{
    agent,terminalId,workspaceId:workspace,workspaceKind:'worktree',command:agent,env:{LANG:'C'}
  })
  for (const agent of ['claude','gemini','qwen-code']) {
    const decision = await launch(w,agent)
    assert.equal(decision.event.env.DIFFREPLAY_BACKEND,agent)
    assert.equal(decision.event.env.LANG,'C')
  }
  assert.deepEqual((await launch(w,'codex')).event.env,{LANG:'C'})
  await w.deactivate()
  const trusted = await mount(false,recordingWorker([],manage),'codex')
  assert.equal((await launch(trusted,'codex')).event.env.DIFFREPLAY_BACKEND,'codex')
  await trusted.request('capture.setup',{backend:'codex',action:'enable'},{panel:'review'})
  assert.deepEqual((await launch(trusted,'codex')).event.env,{LANG:'C'})
  await trusted.deactivate()
})

test('English and Chinese reach the worker, backend setup and review boundary',async()=>{
  const calls=[]
  const w=await mount(false,{default:api=>worker.register(api,
    async (_,req)=>({lang:req.lang}),
    async (backend,action,lang)=>{
      calls.push({backend,action,lang})
      return {active:false,managed:false,message:lang}
    }
  )})
  for (const [lang,message] of [['zh',/不支持此操作/],['en',/Unsupported action/]]) {
    await assert.rejects(review(w,{lang,op:'begin'}),message)
    assert.equal((await review(w,{op:'history',lang})).lang,lang)
    const payload={backend:'antigravity',action:'status',lang}
    await w.request('capture.setup',payload,{panel:'review'})
    assert.deepEqual(calls.at(-1),payload)
  }
  await w.deactivate()
})

