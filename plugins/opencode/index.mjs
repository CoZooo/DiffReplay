// OpenCode 2.x instance plugin. No prompt, tool command, or model output is persisted.
import { run } from './bridge.mjs'

const terminal = {
  'session.execution.succeeded': 'completed',
  'session.execution.failed': 'failed',
  'session.execution.interrupted': 'interrupted',
  'session.deleted': 'interrupted',
  'session.moved': 'interrupted',
}

function mutationPaths(event) {
  const { tool, status, result, input } = event
  if (status !== 'completed' || !['write', 'edit', 'patch'].includes(tool)) return []
  const files = result.metadata?.files
  // 2.4.5's write returns only a status string; newer versions include files.
  const paths = Array.isArray(files) ? files.map(file => file.file) :
    tool === 'write' ? [input?.path] : []
  // A machine-qualified resource isn't necessarily on the plugin host.
  return paths.filter(path => typeof path === 'string' && path && !/^[^/\\]+:/.test(path))
}

export default {
  id: 'diffreplay',
  setup(ctx) {
    const root = ctx.location.directory
    const platform = process.env.DIFFREPLAY_PLATFORM || 'opencode'
    const sample = process.env.DIFFREPLAY_SAMPLES !== '0'
    const active = new Map()
    const pending = new Map()
    const queue = new Map()
    const controller = new AbortController()
    const report = error => console.warn('[DiffReplay]', error.message)

    // Hook callbacks and event subscribers run independently. A tool must wait
    // for its own baseline and the preceding turn's end, not for other agents.
    function serial(session, fn) {
      const task = (queue.get(session) || Promise.resolve()).then(fn).catch(report)
      queue.set(session, task)
      return task.finally(() => {
        if (queue.get(session) === task) queue.delete(session)
      })
    }

    async function finish(session, status) {
      const current = active.get(session)
      if (!current) return
      await run(root, { op: 'end', id: current.id, status })
      active.delete(session)
    }

    async function begin(session, turn) {
      if (!turn || active.get(session)?.turn === turn) return
      // A queued or steering message may be delivered within one execution.
      await finish(session, 'completed')
      const { parentID } = await ctx.session.get({ sessionID: session })
      const agent = parentID ? session : process.env.DIFFREPLAY_AGENT || session
      const current = await run(root, {
        op: 'begin', platform, agent, backend: process.env.DIFFREPLAY_BACKEND || 'opencode', session, turn, parent: parentID,
      })
      if (current.status === 'active') active.set(session, current)
    }

    async function delivered(session, inboxID) {
      const known = pending.get(inboxID)
      pending.delete(inboxID)
      // After a server reload there may be no matching enqueue event.
      if (known === 'user' || (known === undefined &&
        (await ctx.session.context({ sessionID: session })).some(m => m.id === inboxID && m.type === 'user'))) {
        await begin(session, inboxID)
      }
    }

    async function observe() {
      const types = ['session.inbox.enqueued', 'session.inbox.delivered', 'session.inbox.cancelled',
        ...Object.keys(terminal)]
      for await (const { type, data } of ctx.event.subscribe({ types, signal: controller.signal })) {
        const { sessionID, inboxID } = data
        if (type === 'session.inbox.enqueued') pending.set(inboxID, data.item.type)
        else if (type === 'session.inbox.cancelled') pending.delete(inboxID)
        else if (type === 'session.inbox.delivered') {
          void serial(sessionID, () => delivered(sessionID, inboxID))
        } else if (terminal[type]) {
          void serial(sessionID, () => finish(sessionID, data.reason === 'user' ? 'canceled' : terminal[type]))
        }
      }
    }

    void observe().catch(report)
    ctx.tool.hook('execute.before', ({ sessionID }) => serial(sessionID, async () => {
      if (!active.has(sessionID)) {
        const messages = await ctx.session.context({ sessionID })
        await begin(sessionID, messages.findLast(m => m.type === 'user')?.id)
      }
    }))
    ctx.tool.hook('execute.after', event => serial(event.sessionID, async () => {
      const current = active.get(event.sessionID)
      if (!current) return
      const paths = mutationPaths(event)
      if (paths.length || (sample && ['shell', 'execute', 'write', 'edit', 'patch'].includes(event.tool))) {
        await run(root, { op: 'evidence', id: current.id, source: 'agent', paths, sample })
      }
    }))
    // The standalone CLI may exit before asynchronous terminal observers drain.
    ctx.session.hook('experimental.idle', ({ sessionID }) => serial(sessionID, () => finish(sessionID, 'completed')))
    return async () => {
      controller.abort()
      await Promise.all([...queue.values()])
      await Promise.all([...active.keys()].map(session => finish(session, 'interrupted').catch(report)))
    }
  },
}
