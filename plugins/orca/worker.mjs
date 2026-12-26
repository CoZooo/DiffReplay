import { t } from './worker-i18n.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { basename, isAbsolute } from 'node:path'
import { locale as hostLocale, recording, run, turnOnly } from './bridge.mjs'
import { track } from './tracking.mjs'

const methods = new Set(['history', 'search', 'audit', 'steps', 'step', 'diff', 'state', 'checkpoint', 'preview', 'apply'])
function explicitSelection(request) {
  const { action, path, paths, hunk } = request
  if (action==='redo') return typeof request.operation==='string' && !paths
  if (path !== undefined) return typeof path==='string' && !!path.trim() && paths===undefined
  return (action==='restore' || action==='revert') && hunk===undefined &&
    Array.isArray(paths) && paths.length>0 && paths.length<=100 &&
    paths.every(p=>typeof p==='string' && p.trim()) && new Set(paths).size===paths.length
}

function matchesSelection(request,result) {
  if (result.indexWrites?.length) return false
  const expected=request.paths
  const max=request.action==='redo' ? 100 : expected?.length || 1
  if (result.count>max || result.files?.length>max) return false
  if (!expected) return true
  // 旧版本可能忽略文件列表，必须核对预览范围。
  if (!Array.isArray(result.selectedPaths) || result.selectedPaths.length!==expected.length ||
      !expected.every((path,index)=>result.selectedPaths[index]===path)) return false
  const chosen=new Set(expected)
  return Array.isArray(result.files) && result.files.every(file=>
    chosen.has(file.path) || (file.oldPath && chosen.has(file.oldPath)))
}

async function workspaceList(orca) {
  const { workspaces, truncated } = await orca.host.call('workspace.list', {})
  // Never treat a remote path as a local checkout. Refuse ambiguous host IDs too.
  const ids = new Map()
  for (const w of workspaces) ids.set(w.id,(ids.get(w.id) || 0)+1)
  const rows = workspaces.filter(w => (w.hostId === 'local' || w.hostId === null) &&
    typeof w.path === 'string' && isAbsolute(w.path) && !w.path.startsWith('\\\\') &&
    w.id && ids.get(w.id)===1)
  return {rows,truncated:!!truncated}
}

function labelsFor(rows) {
  const counts = new Map(), labels = new Map()
  for (const w of rows) {
    const parts = [w.project,w.name,w.branch].filter(Boolean).map(v=>isAbsolute(v)?basename(v):v)
    const label = [...new Set(parts)].join(' / ') || basename(w.path)
    labels.set(w.id,label)
    counts.set(label,(counts.get(label) || 0)+1)
  }
  // Show the path only to distinguish two identically named worktrees.
  return w => {
    const label = labels.get(w.id)
    return counts.get(label)>1 ? label+' · '+w.path : label
  }
}

// Orca limits plugin.request responses to 1 MiB and 10,000 objects. Slice encoded
// JSON, not diff lines (one generated line can exceed both the display and IPC limits).
function pages(orca, text) {
  const pending = new Map()
  const size = 480 * 1024
  function next(id, owner) {
    const part = pending.get(id)
    if (!part || part.owner !== owner) throw new Error(text('worker.expired'))
    const data = part.bytes.subarray(part.position, part.position + size).toString('base64')
    part.position += size
    if (part.position < part.bytes.length) return { data, more: id }
    clearTimeout(part.timer)
    pending.delete(id)
    return { data }
  }
  orca.panels.handle('review.more', (id, { panel }) => next(id, panel.id))
  return (value, owner) => {
    const bytes = Buffer.from(JSON.stringify(value))
    // Plain text sidesteps the host's object-count limit even for long histories.
    if (bytes.length <= 128 * 1024) return { json: bytes.toString() }
    const id = randomUUID()
    if (pending.size >= 4) throw new Error(text('worker.busy'))
    const timer = setTimeout(() => pending.delete(id), 120000)
    timer.unref()
    pending.set(id, { bytes, position: 0, owner, timer })
    return next(id, owner)
  }
}

const configurable = new Set(['antigravity','claude','gemini','qwen-code','codex'])

async function manageCapture(backend,action,lang) {
  const { setup } = await import('./antigravity.mjs')
  return setup(backend,action,lang)
}

async function codexReady(cwd) {
  const { codexRoute } = await import('./antigravity.mjs')
  return codexRoute(cwd)
}

export function register(orca, invoke, manage = manageCapture, canRouteCodex = codexReady) {
  const list = async () => (await workspaceList(orca)).rows
  // Orca workers do not expose a locale. Follow the last panel language for
  // background notices, and use the requesting panel's locale for each RPC.
  let language = 'en'
  function locale(lang) {
    if (lang==='zh' || lang==='en') language=lang
    return language
  }
  const page = pages(orca,key=>t(language,key))
  const previews = new Map()
  // This is the shared history-home policy, independent of the selected
  // workspace, the two viewing modes, and Orca's per-plugin settings.
  orca.panels.handle('capture.recording', async (input, { panel, signal }) => {
    const lang=locale(input?.lang)
    if (panel.contributionId !== 'review' || panel.surface !== 'panel' ||
        !input || typeof input!=='object' || Array.isArray(input) ||
        Object.keys(input).some(k=>!['lang','turnOnly'].includes(k)) ||
        ('turnOnly' in input && typeof input.turnOnly!=='boolean')) throw new Error(t(lang,'worker.unsupported'))
    if (signal.aborted) throw new Error(t(lang,'worker.canceled'))
    const result=await recording(input.turnOnly,lang)
    if ('turnOnly' in input) {
      if (result.turnOnly) pauseActiveSteps()
      orca.panels.post('recording.changed',{turnOnly:result.turnOnly})
    }
    return {turnOnly:result.turnOnly}
  })
  // Only the named sidebar can opt in. Never accept a config path, a script,
  // a command or an arbitrary settings document from the frame.
  orca.panels.handle('capture.setup', async (input, { panel, signal }) => {
    const { backend, action } = input || {}
    const lang=locale(input?.lang)
    if (panel.contributionId !== 'review' || panel.surface !== 'panel' ||
        !configurable.has(backend) || Object.keys(input).some(k=>!['backend','action','lang'].includes(k)) ||
        !['status','enable','disable'].includes(action)) throw new Error(t(lang,'worker.unsupported'))
    if (signal.aborted) throw new Error(t(lang,'worker.canceled'))
    const { active, managed, message, native, nativeEnabled, blocked, verified, unknown, conflict, manual,
      canShare, nativeShared, trusted } =
      await manage(backend,action,lang)
    if ((action === 'disable' && !active) || (action === 'enable' && backend === 'codex')) {
      // Don't inherit trust from a previous Codex command or leave the
      // worker disabled by a stale manual override after removal.
      const ids = await orca.settings.get('backendAgents')
      if (typeof ids === 'string' && ids) {
        const rest = ids.split(',').filter(id => id.trim().toLowerCase() !== backend).join(',')
        if (rest !== ids) await orca.settings.set('backendAgents',rest)
      }
    }
    return { active, managed, message, native, nativeEnabled, blocked, verified, unknown, conflict, manual,
      canShare, nativeShared, trusted }
  })
  orca.panels.handle('projects', async input => {
    locale(input?.lang)
    const [rows, context] = await Promise.all([list(), orca.host.call('workspace.readContext', {})])
    const label = labelsFor(rows)
    return {
      focused: context?.workspaceId ?? null,
      rows: rows.map(w => ({ id:w.id, label:label(w) }))
    }
  })
  orca.panels.handle('overview', async (input, { panel, signal }) => {
    const lang = locale(input?.lang)
    if (panel.contributionId !== 'review' || panel.surface !== 'panel' ||
        Object.keys(input || {}).some(key=>key!=='lang')) throw new Error(t(lang,'worker.unsupported'))
    previews.delete(panel.id)
    const { rows, truncated } = await workspaceList(orca)
    if (signal.aborted) throw new Error(t(lang,'worker.canceled'))
    // The caller supplies no paths. Query only worktrees exposed by this
    // host, once per directory, and never send the Git common dir to the UI.
    const local = new Map(rows.map(w=>[w.path,w]))
    const roots = [...local.keys()]
    if (!roots.length) return page({projects:[],truncated},panel.id)
    const result = await invoke(roots[0],{op:'overview',roots,lang})
    const label = labelsFor(rows)
    const seen = new Set()
    const projects = result.projects.map(r=>{
      const w = local.get(r.root)
      const key = r.worktree || r.root
      if (!w || seen.has(key)) return null
      seen.add(key)
      const group = createHash('sha256').update(r.project || r.root).digest('hex')
      const { turns, sessions, agents, steps, latest, available, recent } = r
      return { id:w.id,label:label(w),group,name:basename(w.project || r.name || w.name),
        turns,sessions,agents,steps,latest,available,recent }
    }).filter(Boolean)
    return page({projects,truncated},panel.id)
  })
  orca.panels.handle('review', async ({ workspace, request }, { panel, signal }) => {
    const lang=locale(request?.lang)
    if (!methods.has(request?.op) || request.target?.workspace || request.target?.layer ||
        request.layer || request.confirmIndex ||
        (request.op==='preview' && !explicitSelection(request))) {
      throw new Error(t(lang,'worker.unsupported'))
    }
    const row = (await list()).find(w => w.id === workspace)
    if (!row) throw new Error(t(lang,'worker.workspace'))
    if (signal.aborted) throw new Error(t(lang,'worker.canceled'))
    const active = previews.get(panel.id)
    if (active && (active.workspace !== workspace || active.path !== row.path)) previews.delete(panel.id)
    if (request.op === 'apply') {
      const preview = previews.get(panel.id)
      if (!preview?.token || preview.token !== request.token || preview.path !== row.path || preview.workspace !== workspace ||
          request.confirm !== true || (preview.extra && request.confirmUntracked !== true)) {
        throw new Error(t(lang,'worker.confirm'))
      }
      previews.delete(panel.id)
    }
    // Reserve the slot before the async scan. An older preview finishing
    // after a project change must never replace the new project's token.
    const slot = {path:row.path,workspace}
    if (request.op === 'preview') {
      previews.delete(panel.id)
      if (previews.size >= 16) previews.delete(previews.keys().next().value)
      previews.set(panel.id,slot)
    }
    const result = await invoke(row.path,{...request,lang})
    if (request.op === 'preview' && previews.get(panel.id)===slot) {
      if (!matchesSelection(request,result)) {
        previews.delete(panel.id)
        throw new Error(t(lang,'worker.unsupported'))
      }
      if (result.token && !result.conflicts.length && !signal.aborted) {
        Object.assign(slot, { token:result.token, extra:result.untrackedDeletes.length>0 })
      } else previews.delete(panel.id)
    }
    return page(result, panel.id)
  })
  const pauseActiveSteps = track(orca, invoke, list, async backend => {
    if (!configurable.has(backend)) return false
    try {
      const state = await manage(backend,'status',language)
      return state.active === true || (backend === 'antigravity' && state.nativeEnabled && state.verified)
    } catch (error) {
      orca.log(t(language,'worker.fallback',{backend,error:error.message}))
      return false
    }
  },locale,turnOnly,canRouteCodex)
}

export default async function activate(orca) {
  register(orca, run)
  // 带钩子的插件会随 Orca 预热，MCP 则由 Agent 在自己的工作目录单独启动。
  const lang = hostLocale()
  try {
    if (process.env.DIFFREPLAY_HOME && !isAbsolute(process.env.DIFFREPLAY_HOME)) {
      throw new Error(t(lang,'worker.historyPath'))
    }
    const { materializeAgent } = await import('./antigravity.mjs')
    await materializeAgent()
  } catch (error) {
    orca.log(t(lang,'worker.mcp',{error:error.message}))
  }
}
