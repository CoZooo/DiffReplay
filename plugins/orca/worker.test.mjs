import { assert, test, mountWorker, mockHost } from 'orca/testing'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import * as worker from './worker.mjs'
import { recording, run } from './bridge.mjs'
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
  const shell={agent:'opencode',terminalId,workspaceId:'raw',tool:'bash',
    input:{command:'printf "after\\n" > script.txt'},callId:'shell-1'}
  await w.hooks.fire('agent.tool.before',shell)
  execFileSync('sh',['-c',shell.input.command],{cwd:root})
  await w.hooks.fire('agent.tool.after',{...shell,output:{exitCode:0,stdout:''}})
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
  const { steps } = await review(w,{op:'steps',...target})
  assert.equal(steps.length,2)
  const step = await review(w,{op:'step',id:steps.find(s=>s.kind==='tool').id})
  assert.equal(step.status,'completed')
  assert.equal(step.exitCode,0)
  assert.equal(step.command,shell.input.command)
  assert.equal(step.result.stdout,'')
  assert.ok(step.duration>=0 && step.before && step.after)
  const change = await review(w,{op:'diff',target:{stepId:step.id},detail:true})
  assert.deepEqual(change.files.map(f=>[f.path,f.after]),[['script.txt','after\n']])
  const input = await review(w,{op:'step',id:steps.find(s=>s.kind==='user').id})
  assert.equal(input.text,'change')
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

test('Overview limits roots to local IDs and groups worktrees without exposing paths',async()=>{
  const other = join(base,'second')
  const w = await mount(false,{default:api=>worker.register(api,async(_,request)=>{
    assert.equal(request.op,'overview')
    assert.deepEqual(request.roots,[root,other])
    return {projects:request.roots.map(path=>({root:path,project:root,name:'Project',available:true,recent:[]}))}
  })})
  w.host.respond('workspace.list',{workspaces:[row,{...row,id:'second',name:'second',path:other},remote,
    {...row,id:'conflict',path:'/not-allowed'},{...remote,id:'conflict'}],truncated:true})
  const overview=data=>w.request('overview',data,{panel:'review'})
  await assert.rejects(overview({roots:[other]}))
  await assert.rejects(review(w,{op:'overview',roots:[other]}))
  const response=await overview({lang:'en'})
  const {projects,truncated}=JSON.parse(response.json)
  assert.equal(truncated,true)
  assert.deepEqual(projects.map(p=>p.id),[workspace,'second'])
  assert.equal(projects[0].group,projects[1].group)
  assert.equal(response.json.includes(root),false)
  w.host.respond('workspace.list',{workspaces:[remote],truncated:false})
  assert.deepEqual(JSON.parse((await overview({})).json).projects,[])
  await w.deactivate()
})

test('Changing worktree invalidates a pending preview, even when using the original workspace ID again',async()=>{
  let finish
  const w = await mount(false,{default:api=>worker.register(api,async(_,request)=>{
    if (request.op==='preview') return new Promise(resolve=>{finish=resolve})
    if (request.op==='apply') return {count:1}
    return {turns:[]}
  })})
  w.host.respond('workspace.list',{workspaces:[row,{...row,id:'second',name:'second',path:join(base,'other')}],truncated:false})
  const pending=review(w,{op:'preview',action:'revert',target:{workspace:true}})
  while (!finish) await new Promise(resolve=>setTimeout(resolve,1))
  await assert.rejects(review(w,{op:'apply',confirm:true}))
  await w.request('review',{workspace:'second',request:{op:'history'}})
  finish({token:'old',conflicts:[],untrackedDeletes:[]})
  await pending
  await assert.rejects(review(w,{op:'apply',token:'old',confirm:true}))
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
    await w.hooks.fire('agent.prompt.before',{agent:backend,terminalId,prompt:'review file',inputKind:'launch'})
    for (const [i,state] of ['working','blocked','working','done'].entries()) {
      await w.emit('agent.status.changed',{...event,state,receivedAt:100+i})
    }
    assert.deepEqual(w.logs,[])
    assert.deepEqual(log.map(q=>q.op),['begin','recordStep','end'])
    assert.deepEqual([log[0].backend,log[2].backend],[backend,backend])
    assert.deepEqual([log[1].kind,log[1].text],['user','review file'])
    assert.equal(log[2].session,event.sessionId)
    assert.equal(log[2].status,'completed')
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
  assert.deepEqual(log.map(q=>q.op),['begin','recordStep','recordStep','end'])
  assert.deepEqual(log[2].paths,['f'])
  assert.equal(log[1].key,log[2].key)
  assert.equal(log[0].backend,'unknown')
  assert.equal(log[3].backend,'custom')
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
  assert.deepEqual(prior.event.env,{DIFFREPLAY_HOST_CAPTURE:'1'})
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
  assert.deepEqual(isolated.event.env,{DIFFREPLAY_HOST_CAPTURE:'1'})
  assert.equal((await setup('disable')).active,false)
  assert.deepEqual((await w.hooks.fire('agent.launch.before',opts)).event.env,{DIFFREPLAY_HOST_CAPTURE:'1'})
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
  assert.deepEqual((await launch(w,'codex')).event.env,{LANG:'C',DIFFREPLAY_HOST_CAPTURE:'1'})
  await w.deactivate()
  const trusted = await mount(false,recordingWorker([],manage),'codex')
  assert.equal((await launch(trusted,'codex')).event.env.DIFFREPLAY_BACKEND,'codex')
  await trusted.request('capture.setup',{backend:'codex',action:'enable'},{panel:'review'})
  assert.deepEqual((await launch(trusted,'codex')).event.env,{LANG:'C',DIFFREPLAY_HOST_CAPTURE:'1'})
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

test('Call keys pair concurrent tools; missing or inconclusive outcomes stay unknown',async()=>{
  const log=[]
  const w=await mount(false,recordingWorker(log))
  w.host.respond('agents.list',{agents:[]})
  await w.emit('agent.status.changed',{...event,state:'working'})
  await w.hooks.fire('agent.prompt.before',{agent:'custom',terminalId,inputKind:'launch',
    prompt:'<system-reminder>host metadata</system-reminder>visible request'})
  await w.hooks.fire('agent.tool.before',{workspaceId:'raw',terminalId,agent:'custom',tool:'thinking',input:{}})
  await w.hooks.fire('agent.tool.after',{workspaceId:'raw',terminalId,agent:'custom',tool:'thinking',input:{},output:'private'})
  const tool={workspaceId:'raw',terminalId,agent:'custom',tool:'exec_command',input:{cmd:'task'}}
  for (const callId of ['a','b']) await w.hooks.fire('agent.tool.before',{...tool,callId})
  await w.hooks.fire('agent.tool.after',{...tool,callId:'b',output:{exitCode:13,stderr:'failed'}})
  await w.hooks.fire('agent.tool.after',{...tool,callId:'a'})
  await w.hooks.fire('agent.tool.before',tool)
  await w.hooks.fire('agent.tool.before',tool)
  await w.hooks.fire('agent.tool.after',{...tool,output:'ok'})
  await w.hooks.fire('agent.tool.after',{...tool,output:{canceled:true}})
  const calls=log.filter(q=>q.op==='recordStep' && q.kind==='tool')
  assert.equal(log.find(q=>q.kind==='user').text,'visible request')
  assert.ok(!JSON.stringify(log).includes('private'))
  assert.deepEqual(calls.slice(0,4).map(q=>[q.key,q.status]),[
    ['tool:a','running'],['tool:b','running'],['tool:b','failed'],['tool:a','unknown']
  ])
  assert.equal(calls[2].exitCode,13)
  assert.equal(calls[2].command,'task')
  assert.equal(new Set(calls.slice(4).map(q=>q.key)).size,4)
  assert.deepEqual(calls.slice(-2).map(q=>q.status),['unknown','canceled'])
  await assert.rejects(review(w,{op:'recordStep',turnId:'unauthorized'}))
  assert.deepEqual(w.logs,[])
  await w.deactivate()
})

test('Shared turn-only recording stops payloads immediately, preserves evidence and resumes on the next turn',async()=>{
  const requests=[]
  const w=await mount(false,{default:api=>worker.register(api,async (path,q)=>{
    requests.push(q)
    return run(path,q)
  })})
  const policy=input=>w.request('capture.recording',input,{panel:'review'})
  const status={...event,terminalId:'policy-agent',paneKey:'policy',sessionId:'policy-session'}
  const task={workspaceId:'raw',terminalId:status.terminalId,agent:'custom',tool:'Write',input:{path:'policy.txt'},callId:'policy-1'}
  const file=join(root,'policy.txt')
  try {
    assert.equal((await policy({})).turnOnly,false)
    await assert.rejects(policy({turnOnly:'on'}))
    await assert.rejects(policy({turnOnly:true,root:'/tmp'}))
    await assert.rejects(w.request('capture.recording',{turnOnly:true},{panel:'unknown'}))
    await w.emit('agent.status.changed',{...status,state:'working'})
    await w.hooks.fire('agent.tool.before',task)
    await recording(true)
    const boundary=requests.length
    writeFileSync(file,'visible\n')
    await w.hooks.fire('agent.tool.after',{...task,output:{success:true,text:'private-output'}})
    await policy({turnOnly:false})
    const second={...task,callId:'policy-2',input:{path:'policy.txt',content:'private-input'}}
    await w.hooks.fire('agent.tool.before',second)
    await w.hooks.fire('agent.tool.after',{...second,output:{success:true}})
    await w.emit('agent.status.changed',{...status,state:'done',receivedAt:200})
    const after=requests.slice(boundary)
    assert.ok(!after.some(q=>q.op==='recordStep'||q.sample))
    assert.ok(!JSON.stringify(after).includes('private-'))
    const {turns}=await review(w,{op:'history',session:status.sessionId})
    assert.equal(turns[0].turnOnly,true)
    const diff=await review(w,{op:'diff',target:{turnId:turns[0].id}})
    assert.equal(diff.files.find(f=>f.path==='policy.txt').source,'agent')
    await w.emit('agent.status.changed',{...status,state:'working',receivedAt:300})
    await w.hooks.fire('agent.tool.before',{...task,callId:'policy-3'})
    await w.hooks.fire('agent.tool.after',{...task,callId:'policy-3',output:{success:true}})
    await w.emit('agent.status.changed',{...status,state:'done',receivedAt:400})
    const {steps}=await review(w,{op:'steps',session:status.sessionId})
    assert.equal(steps.length,2)
    assert.equal(steps[0].status,'completed')
    assert.equal(steps[1].turnId,turns[0].id)
    assert.deepEqual(w.logs,[])
  } finally {
    await recording(false)
    await w.deactivate()
  }
})

