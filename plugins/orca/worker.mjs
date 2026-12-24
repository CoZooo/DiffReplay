import { t } from './worker-i18n.mjs'
import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { run } from './bridge.mjs'
import { track } from './tracking.mjs'

const methods = new Set(['history', 'diff', 'state', 'checkpoint', 'preview', 'apply'])

async function localWorkspaces(orca) {
  const { workspaces } = await orca.host.call('workspace.list', {})
  // Never treat a remote path as a local checkout. Refuse ambiguous host IDs too.
  const local = workspaces.filter(w => (w.hostId === 'local' || w.hostId === null) &&
    isAbsolute(w.path) && !w.path.startsWith('\\\\') &&
    workspaces.filter(other => other.id === w.id).length === 1)
  return local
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

export function register(orca, invoke, manage = manageCapture) {
  const list = () => localWorkspaces(orca)
  // Orca workers do not expose a locale. Follow the last panel language for
  // background notices, and use the requesting panel's locale for each RPC.
  let language = 'en'
  function locale(lang) {
    if (lang==='zh' || lang==='en') language=lang
    return language
  }
  const page = pages(orca,key=>t(language,key))
  const previews = new Map()
  // Only the named sidebar can opt in. Never accept a config path, a script,
  // a command or an arbitrary settings document from the frame.
  orca.panels.handle('capture.setup', async (input, { panel, signal }) => {
    const { backend, action } = input || {}
    const lang=locale(input?.lang)
    if (panel.contributionId !== 'review' || panel.surface !== 'panel' ||
        !configurable.has(backend) || Object.keys(input).some(k=>!['backend','action','lang'].includes(k)) ||
        !['status','enable','disable'].includes(action)) throw new Error(t(lang,'worker.unsupported'))
    if (signal.aborted) throw new Error(t(lang,'worker.canceled'))
    const { active, managed, message } = await manage(backend,action,lang)
    if ((action === 'disable' && !active) || (action === 'enable' && backend === 'codex')) {
      // Don't inherit trust from a previous Codex command or leave the
      // worker disabled by a stale manual override after removal.
      const ids = await orca.settings.get('backendAgents')
      if (typeof ids === 'string' && ids) {
        const rest = ids.split(',').filter(id => id.trim().toLowerCase() !== backend).join(',')
        if (rest !== ids) await orca.settings.set('backendAgents',rest)
      }
    }
    return { active, managed, message }
  })
  orca.panels.handle('projects', async input => {
    locale(input?.lang)
    const [rows, context] = await Promise.all([list(), orca.host.call('workspace.readContext', {})])
    return {
      focused: context?.workspaceId ?? null,
      rows: rows.map(({ id, project, name, branch }) => ({ id, label: [project, name, branch].filter(Boolean).join(' / ') }))
    }
  })
  orca.panels.handle('review', async ({ workspace, request }, { panel, signal }) => {
    const lang=locale(request?.lang)
    if (!methods.has(request?.op)) throw new Error(t(lang,'worker.unsupported'))
    const row = (await list()).find(w => w.id === workspace)
    if (!row) throw new Error(t(lang,'worker.workspace'))
    if (signal.aborted) throw new Error(t(lang,'worker.canceled'))
    if (request.op === 'apply') {
      const preview = previews.get(panel.id)
      if (!preview || preview.token !== request.token || preview.path !== row.path ||
          request.confirm !== true || (preview.extra && request.confirmUntracked !== true) ||
          (preview.index && request.confirmIndex !== true)) {
        throw new Error(t(lang,'worker.confirm'))
      }
      previews.delete(panel.id)
    }
    const result = await invoke(row.path,{...request,lang})
    if (request.op === 'preview') {
      previews.delete(panel.id)
      if (result.token && !result.conflicts.length) {
        if (previews.size >= 16) previews.delete(previews.keys().next().value)
        previews.set(panel.id, { token: result.token, path: row.path,
          extra: result.untrackedDeletes.length > 0, index: !!result.indexWrites?.length })
      }
    }
    return page(result, panel.id)
  })
  track(orca, invoke, list, async backend => {
    if (!configurable.has(backend)) return false
    try {
      return (await manage(backend,'status',language)).active === true
    } catch (error) {
      orca.log(t(language,'worker.fallback',{backend,error:error.message}))
      return false
    }
  },locale)
}

export default function activate(orca) {
  register(orca, run)
}
