import { t } from './worker-i18n.mjs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { mutationPaths, within } from './evidence.mjs'

const platform = 'orca'
const handle = terminal => 'orca:' + terminal
const finalStatus = {
  failure: 'failed', cancellation: 'canceled', interruption: 'interrupted',
  superseded: 'interrupted', unconfirmed: 'interrupted', success: 'completed'
}
const identity = (root, id) => JSON.stringify([root, id])
const fallback = name => !name || name === 'unknown'
const normalized = name => name?.trim().toLowerCase()
const isAgy = name => /^(antigravity|agy)$/.test(normalized(name))
const profile = id => isAgy(id) ? 'antigravity' : id === 'claude-agent-teams' ? 'claude' : id
const manual = t => t.backend === 'manual' && /^manual-[0-9a-f-]{36}$/.test(t.turn)

// Orca's tool.after is also fired for failed calls. A result body alone
// doesn't imply success, and the parent turn's outcome is not a tool verdict.
function outcome(output,paths) {
  const exitCode = [output?.exitCode,output?.exit_code,output?.returncode].find(Number.isInteger)
  const marker = String(output?.status ?? output?.resultType ?? '').toLowerCase()
  let status='unknown'
  if (output?.cancelled || output?.canceled || /^(cancelled|canceled|aborted)$/.test(marker)) status='canceled'
  else if (marker==='interrupted') status='interrupted'
  else if (output?.is_error || output?.isError || output?.error || output?.error_message ||
      output?.failed || output?.success===false || output?.ok===false ||
      /^(error|failed|failure|denied)$/.test(marker) || (exitCode!==undefined && exitCode!==0)) status='failed'
  else if (paths.length || exitCode===0 || output?.ok===true || output?.success===true ||
      /^(ok|success|succeeded|completed)$/.test(marker)) status='completed'
  return {status,exitCode}
}

const privateTool = name=>/^(thinking|reasoning|analysis|chain[_-]?of[_-]?thought|system[_-]?prompt|internal[_-]?reasoning)$/i.test(name)

function publicPrompt(text) {
  if (typeof text !== 'string') return ''
  // Automated launches can attach private host directives to a visible
  // request. Only retain the text outside explicitly marked sections.
  return text.replace(/<(system(?:-reminder|_prompt)?|developer|reasoning|thinking|analysis)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,'')
}

function callMetadata({tool,input}) {
  const command = input?.command ?? input?.cmd ?? input?.CommandLine ?? input?.commandLine ??
    input?.Command ?? input?.shellCommand ?? (/^(bash|shell|exec_command|run_command)$/i.test(tool)?input:undefined)
  const kind = /^(invoke_subagent|spawn_agent|subagent|task|agent)$/i.test(tool) ? 'subagent' : 'tool'
  return {kind,name:tool,args:input??undefined,
    command:typeof command==='string'?command:Array.isArray(command)?JSON.stringify(command):undefined}
}

function callIdentity(record,event,phase) {
  if (event.callId) return 'tool:'+event.callId
  // Missing IDs pair only for an unambiguous, single in-flight call. If
  // two calls overlap, leave both unpaired instead of inventing durations.
  const calls = record.anonymous ??= new Map()
  const open = calls.get(event.tool)
  const key = 'tool:'+randomUUID()
  if (phase==='before') {
    calls.set(event.tool,{count:(open?.count||0)+1,key:open?null:key})
    return key
  }
  if (!open) return key
  if (--open.count===0) calls.delete(event.tool)
  return open.key || key
}

// Long-running workers see many short-lived terminals. Do not grow stale
// lookup tables indefinitely; eviction must never discard an active turn.
function remember(map, key, value) {
  map.delete(key)
  map.set(key, value)
  if (map.size > 2048) map.delete(map.keys().next().value)
}

export function track(orca, invoke, list, managedActive = async () => false, locale = () => 'en',
  turnOnly = () => false, canRouteCodex = async () => false) {
  const run = (path,request)=>invoke(path,{lang:locale(),...request})
  const active = new Map()
  const launched = new Map()
  const launchModes = new Map()
  const rawIds = new Map()
  const panes = new Map()
  const lastStatus = new Map()
  const toolOwners = new Map()
  const lanes = new Map()
  let fence = Promise.resolve()
  async function delegated(agent, terminalId, launching = false) {
    const id = normalized(agent)
    if (!id || id === 'unknown' || id === '*') return false
    const config = profile(id)
    const launch = launchModes.get(terminalId)
    if (!launching && launch?.config === config) return launch.delegated
    // Non-agy managed commands are only armed by the env on a new launch.
    // Codex must be trusted in /hooks and explicitly delegated afterwards.
    if (isAgy(id)) return managedActive(config)
    if (launching && config !== 'codex' && await managedActive(config)) return true
    if (/^opencode2?$/.test(id) && await orca.settings.get('openCodeBackend')) return true
    const ids = await orca.settings.get('backendAgents')
    return typeof ids === 'string' && ids.split(',').some(item => normalized(item) === id)
  }

  async function codexLaunch(event) {
    if (!event.workspaceId || !event.terminalId) return false
    const profileDir = event.env.CODEX_HOME
    const current = resolve(process.env.CODEX_HOME || join(homedir(),'.codex'))
    if (profileDir !== undefined && (!isAbsolute(profileDir) || resolve(profileDir)!==current)) return false
    if (!profileDir && event.env.HOME && resolve(event.env.HOME)!==homedir()) return false
    // 当前选中的工作树不一定是后台终端的启动目录。
    try {
      const id = rawIds.get(event.workspaceId) || event.workspaceId
      const rows = await list()
      const row = rows.find(item=>item.id===id)
      if (row) return await canRouteCodex(row.path)
      // 新终端首次启动时，工作树 ID 可能还没有对应的 workspaceListId。
      const matches = rows.filter(item=>item.projectId && event.workspaceId===item.projectId+'::'+item.path)
      if (matches.length!==1) return false
      remember(rawIds,event.workspaceId,matches[0].id)
      return await canRouteCodex(matches[0].path)
    } catch {
      return false
    }
  }

  // Keep delivery order per terminal. Events without terminal IDs, including
  // manual editor saves, delimit all streams; unrelated terminals run in parallel.
  function queue(terminalId, fn, reply = false) {
    const prior = terminalId ? lanes.get(terminalId) || fence : Promise.all([fence,...lanes.values()])
    const result = prior.then(fn)
    const task = result.catch(error => {
      if (reply) return
      orca.log(t(locale(),'worker.log',{error:error.message}))
      orca.panels.post('tracking.error', { message: error.message })
    }).finally(() => {
      if (lanes.get(terminalId) === task) lanes.delete(terminalId)
    })
    if (terminalId) lanes.set(terminalId,task)
    else {
      fence = task
      lanes.clear()
    }
    return reply ? result : task
  }

  // An uninstrumented CLI can still be bracketed explicitly. The panel
  // provides neither a path nor the identity of a provider-created turn.
  orca.panels.handle('capture.manual', async (input,{panel,signal}) => {
    const lang=locale(input?.lang)
    const {action,workspace,terminalId,turnId} = input || {}
    if (panel.contributionId !== 'review' || panel.surface !== 'panel' ||
        !['list','start','end'].includes(action) ||
        (action !== 'list' && (typeof terminalId !== 'string' || !terminalId))) throw new Error(t(lang,'worker.unsupported'))
    const row = (await list()).find(w=>w.id===workspace)
    if (!row) throw new Error(t(lang,'manual.workspace'))
    const terminals = ()=>orca.host.call('terminal.list',{workspaceId:row.id})
    if (action === 'list') {
      const {turns} = await run(row.path,{op:'history',lang,platform,backend:'manual',status:'active',limit:500})
      const current = turns.filter(manual).map(t=>({terminalId:t.agent.slice(5),turnId:t.id,started:t.started}))
      const result = await terminals().catch(()=>({terminals:[],truncated:true}))
      return {...result,current}
    }
    return queue(terminalId,async()=>{
      const agent = handle(terminalId)
      const { turns } = await run(row.path,{op:'history',lang,platform,agent,status:'active'})
      if (signal.aborted) throw new Error(t(lang,'worker.canceled'))
      let turn
      if (action === 'start') {
        if (turns.length || active.has(identity(row.path,agent)) || launchModes.get(terminalId)?.delegated) {
          throw new Error(t(lang,'manual.tracked'))
        }
        if (!(await terminals()).terminals.some(t=>t.id===terminalId)) throw new Error(t(lang,'manual.terminal'))
        turn = await run(row.path,{op:'begin',lang,platform,backend:'manual',agent,
          session:agent,turn:'manual-'+randomUUID()})
      } else {
        const pending = turns.find(t=>manual(t) && t.id===turnId && t.agent===agent)
        if (!pending) throw new Error(t(lang,'manual.ended'))
        turn = await run(row.path,{op:'end',lang,id:pending.id,status:'completed'})
      }
      orca.panels.post('turn.changed',{workspace,id:turn.id})
      return {id:turn.id}
    },true)
  })

  async function locate(event) {
    const id = event.workspaceListId ?? rawIds.get(event.workspaceId) ?? event.workspaceId
    const match = [...active.values()].find(t =>
      id ? t.workspace === id : event.terminalId && t.terminalId === event.terminalId)
    if (match) return { id: match.workspace, path: match.path }
    const rows = await list()
    const direct = rows.find(w => w.id === id)
    if (direct || event.workspaceListId || !event.terminalId) return direct
    // prompt.before has no workspace. Do not assume the focused workspace:
    // prompts may be sent to a terminal in a background worktree.
    const focused = await orca.host.call('workspace.readContext', {}).catch(() => null)
    if (focused?.terminals.some(t => t.id === event.terminalId)) {
      return rows.find(w => w.id === focused.workspaceId)
    }
    const launchedId = launched.get(event.terminalId)?.workspace
    if (launchedId) {
      const found = rows.find(w => w.id === launchedId)
      if (found) return found
    }
    // Bound the host calls inside Orca's 2 s hook budget. Wait for an
    // authoritative status event instead of guessing an ambiguous root.
    if (rows.length <= 8) {
      const hits = await Promise.all(rows.map(async w => {
        const result = await orca.host.call('terminal.list', { workspaceId: w.id })
        return result.terminals.some(t => t.id === event.terminalId) ? w : null
      }))
      if (hits.filter(Boolean).length === 1) return hits.find(Boolean)
    }
  }

  async function close(record, status) {
    const { path, id, backend, session, agent } = record
    const turn = await run(path, { op:'end', id, status, session, backend, agent })
    active.delete(record.key)
    orca.panels.post('turn.changed', { workspace: record.workspace, id: turn.id })
  }

  async function capture(event, phase) {
    const row = await locate(event)
    if (!row) return
    if (event.workspaceId) remember(rawIds,event.workspaceId,row.id)
    const pane = event.paneKey && identity(row.id,event.paneKey)
    const priorTerminal = pane && panes.get(pane)
    let terminalId = event.terminalId || priorTerminal || (pane && 'pane:' + event.paneKey)
    const callKey = event.callId && JSON.stringify([row.id,event.agent,event.callId])
    if (!terminalId && callKey) terminalId = toolOwners.get(callKey)?.terminalId
    if (!terminalId) return
    if (pane) remember(panes,pane,terminalId)
    const agent = handle(terminalId)
    const key = identity(row.path,agent)
    const provisional = pane && handle('pane:' + event.paneKey)
    let current = active.get(key) || (provisional && active.get(identity(row.path,provisional)))
    let backend = launched.get(terminalId)?.backend || event.agent
    if (fallback(backend) && !fallback(current?.backend)) backend = current.backend
    let session = event.sessionId
    const needSession = !session && (!current || current.session === current.agent)
    if (fallback(backend) || (needSession && phase === 'prompt')) {
      // agents.list may be truncated, temporarily unavailable, or return a stale
      // session. An unrecognized provider must still get a provisional baseline.
      const inventory = await orca.host.call('agents.list',{workspaceId:row.id}).catch(() => null)
      const owner = inventory?.agents.find(a => a.terminalId === terminalId ||
        (!a.terminalId && session && a.sessionId === session))
      if (fallback(backend)) backend = owner?.agent || backend
      if (needSession && owner?.state === 'working' && (!owner.agent || owner.agent === backend)) {
        session = owner.sessionId
      }
    }

    if (!current) {
      // Recover native terminal rows only; never close an independently
      // captured hook/ACP turn merely because its provider session matches.
      const { turns } = await run(row.path,{op:'history',platform,status:'active',limit:500})
      if (turns.some(t => manual(t) && t.agent === agent)) return
      const rows = turns.filter(t => /^orca-[0-9a-f-]{36}$/.test(t.turn))
      const prior = rows.find(t => t.agent === agent || t.agent === provisional)
      if (prior) current = { ...prior }
      // A dedicated hook may already have taken the baseline before Orca
      // learned the provider identity. Never interrupt or duplicate that turn.
      else if (turns.some(t => t.agent === agent && (!session || t.session === session))) return
    }
    if (current) {
      if (current.key !== key) active.delete(current.key)
      if (current.session === current.agent) current.session = agent
      Object.assign(current,{key,terminalId,agent,workspace:row.id,path:row.path})
      if (fallback(current.backend) && !fallback(backend)) current.backend = backend
      active.set(key,current)
      if (session && current.session !== session && current.session !== agent) {
        // A late end for session A must not terminate a newer session B.
        if (phase !== 'working' && phase !== 'prompt') return
        await close(current,'interrupted')
        current = undefined
      }
    }
    if (phase === 'done') {
      if (current) {
        if (session) current.session = session
        await close(current,finalStatus[event.mainAgent?.outcome] || 'completed')
      }
      launched.delete(terminalId)
      if (pane) panes.delete(pane)
      return
    }
    if (!current) {
      if (phase === 'after' || phase === 'waiting' || phase === 'blocked' || await delegated(backend,terminalId)) return
      const turn = await run(row.path,{
        op:'begin',platform,backend:backend || 'unknown',agent,
        session:session || agent,turn:'orca-' + randomUUID()
      })
      current = { ...turn,key,workspace:row.id,path:row.path,terminalId }
      active.set(key,current)
      orca.panels.post('turn.changed',{workspace:row.id,id:turn.id})
    }
    if (session) current.session = session
    // Once paused, this entire turn remains paused even when a different ADE
    // turns collection back on. Only start a new Step in a new turn.
    if (!current.turnOnly && turnOnly()) current.turnOnly=true
    const save = async step => {
      const result = await run(row.path,{op:'recordStep',turnId:current.id,...step})
      if (result?.turnOnly) current.turnOnly=true
      if (result?.id) orca.panels.post('step.changed',{workspace:row.id,id:result.id,turnId:current.id})
    }
    const prompt=!current.turnOnly && phase==='prompt'?publicPrompt(event.prompt):''
    if (prompt.trim()) {
      await save({phase:'point',kind:'user',key:'prompt:'+randomUUID(),name:'user',
        text:prompt,started:event.observed,ended:event.observed,status:'completed'})
    }
    if (phase === 'before') {
      if (callKey) {
        if (toolOwners.get(callKey)?.id===current.id) return
        remember(toolOwners,callKey,{terminalId,id:current.id})
      }
      if (current.turnOnly) return
      await save({phase:'start',key:callIdentity(current,event,phase),started:event.observed,
        ...callMetadata(event),status:'running'})
    }
    if (phase === 'after') {
      if (callKey) {
        const pending = toolOwners.get(callKey)
        if (pending && (pending.id !== current.id || pending.consumed)) return
        remember(toolOwners,callKey,{terminalId,id:current.id,consumed:true})
      }
      const paths = mutationPaths(row.path,event)
      if (current.turnOnly) {
        if (paths.length) await run(row.path,{op:'evidence',id:current.id,source:'agent',paths,sample:false})
        return
      }
      await save({phase:'finish',key:callIdentity(current,event,phase),ended:event.observed,
        ...callMetadata(event),...outcome(event.output,paths),paths,artifacts:paths,result:event.output})
    }
  }

  orca.hooks.on('agent.launch.before', async (event,next) => {
    const config = profile(normalized(event.agent))
    const alternate = config === 'antigravity' && (/(?:^|\s)--?gemini-dir(?:\s|=|$)/.test(event.command) ||
      event.env.GEMINI_HOME)
    const enabled = !alternate && await delegated(event.agent,event.terminalId,true) &&
      (config!=='codex' || await codexLaunch(event))
    if (event.terminalId) {
      const { terminalId, agent, workspaceId } = event
      await queue(terminalId,async () => {
        const previous = [...active.values()].find(t=>t.terminalId===terminalId)
        if (previous) await close(previous,'interrupted')
        remember(launched,terminalId,{backend:agent,workspace:workspaceId})
        remember(launchModes,terminalId,{config,delegated:enabled})
      })
    }
    if (enabled) {
      return next({ ...event, env: {
        ...event.env,
        ...(config==='codex' ? {
          DIFFREPLAY_HOST_CAPTURE:'0',
          DIFFREPLAY_HOME:resolve(process.env.DIFFREPLAY_HOME || join(homedir(),'.diffreplay'))
        } : {}),
        DIFFREPLAY_PLATFORM:platform, DIFFREPLAY_BACKEND:event.agent,
        DIFFREPLAY_AGENT:handle(event.terminalId || randomUUID())
      } })
    }
    // Freeze the owner when launching. A later plugin installation must
    // not start a second recorder for a terminal already tracked by Orca.
    if (event.terminalId && config && config !== 'unknown') {
      return next({...event,env:{...event.env,DIFFREPLAY_HOST_CAPTURE:'1'}})
    }
  })
  orca.hooks.on('agent.prompt.before', ({terminalId,agent,prompt}) => {
    const observed=Date.now()
    return queue(terminalId,() => capture({terminalId,agent,prompt,observed},'prompt'))
  })
  orca.hooks.on('agent.tool.before', event => {
    if (privateTool(event.tool)) return
    const observed=Date.now()
    if (event.terminalId) return queue(event.terminalId,() => capture({...event,observed},'before'))
  })
  orca.hooks.on('agent.tool.after', event => {
    if (privateTool(event.tool)) return
    const observed=Date.now()
    if (event.terminalId || event.callId) return queue(event.terminalId,() => capture({...event,observed},'after'))
  })
  orca.hooks.on('editor.save.before', ({workspaceId,path}) => queue(null,async () => {
    if (!workspaceId) return
    for (const record of active.values()) {
      if ((rawIds.get(workspaceId) || workspaceId) !== record.workspace) continue
      const paths = within(record.path,path)
      if (paths.length) await run(record.path,{op:'evidence',id:record.id,source:'user',paths})
    }
  }))
  orca.events.on('agent.status.changed', event => queue(event.terminalId,async () => {
    const key = identity(event.workspaceId,event.paneKey)
    const last = lastStatus.get(key)
    if (last && (last.receivedAt > event.receivedAt ||
        (last.receivedAt === event.receivedAt && last.state === event.state && last.sessionId === event.sessionId &&
          last.terminalId === event.terminalId))) return
    await capture(event,event.state)
    remember(lastStatus,key,{receivedAt:event.receivedAt,state:event.state,sessionId:event.sessionId,terminalId:event.terminalId})
  }))
  return () => { for (const record of active.values()) record.turnOnly=true }
}
