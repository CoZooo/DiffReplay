// Only public message text and the individual tool's input/result cross the bridge.
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { run, turnOnly } from './bridge.mjs'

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
  const files = result?.metadata?.files
  // 2.4.5's write returns only a status string; newer versions include files.
  const paths = Array.isArray(files) ? files.map(file => file.file) :
    tool === 'write' ? [input?.path] : []
  // A machine-qualified resource isn't necessarily on the plugin host.
  return paths.filter(path => typeof path === 'string' && path && !/^[^/\\]+:/.test(path))
}

function stepKey(value) {
  return value.length <= 512 ? value : createHash('sha256').update(value).digest('hex')
}

async function step(current, fields) {
  const result = await run(current.root, { op: 'recordStep', turnId: current.id, ...fields })
  if (result?.turnOnly) disableSteps(current)
}

function disableSteps(current) {
  current.turnOnly = true
  current.calls.clear()
  current.textStarted.clear()
}

function onlyTurns(current) {
  if (!current.turnOnly && turnOnly()) disableSteps(current)
  return current.turnOnly
}

function publicResult({ result, error }) {
  if (error) return error.message
  if (result?.output !== undefined) return result.output
  if (typeof result?.content === 'string') return result.content
  return result?.content?.filter(block => block.type === 'text').map(block => block.text).join('\n')
}

// Local tools await execute.before/after. Provider-hosted tools emit only
// session.tool events; their checks cannot open a local filesystem baseline.
async function recordTool(current, event, phase, time, hosted = false) {
  const key = stepKey('tool:' + event.messageID + ':' + (event.id || randomUUID()))
  const call = current.calls.get(key) || {}
  if (call.finished || (phase === 'start' && call.started)) return
  const name = event.tool || call.name
  const args = event.input ?? call.args
  current.calls.set(key, call)
  if (phase === 'name' || phase === 'input') {
    call.name = name
    call.args = args
    return
  }
  if (!name) return
  const kind = ['subagent', 'task'].includes(name) ? 'subagent' : 'tool'
  const command = typeof args?.command === 'string' ? args.command :
    name === 'execute' && typeof args?.code === 'string' ? args.code : undefined
  const capture = !hosted && process.env.DIFFREPLAY_SAMPLES !== '0'
  const fields = { key, phase, name, kind, command, args, capture }
  if (phase === 'start') {
    await step(current, { ...fields, started: time })
    Object.assign(call, { started: true, name, args })
    return
  }
  const paths = hosted ? [] : mutationPaths({ ...event, tool: name, input: args })
  const result = publicResult(event)
  const exitCode = name === 'shell' ? result?.exitCode : undefined
  const status = event.error?.type === 'aborted' ? 'canceled' :
    event.status === 'error' || exitCode || event.result?.metadata?.error || event.result?.metadata?.status === 'timeout' ? 'failed' :
    event.result?.metadata?.status === 'running' ? 'unknown' : 'completed'
  const files = Array.isArray(event.result?.content) ? event.result.content
    .filter(block => block.type === 'file' && block.name).map(block => block.name) : []
  await step(current, { ...fields, result, status, ended: time, paths, artifacts: [...paths, ...files], exitCode })
  current.calls.set(key, { finished: true })
}

async function agentAccess(ctx, root) {
  if (ctx.mcp?.transform) {
    const server = fileURLToPath(new URL('./mcp.mjs', import.meta.url))
    await ctx.mcp.transform(editor => {
      if (editor.get('diffreplay') || editor.get('diffreplay_paseo')) return
      editor.set('diffreplay', {
        type: 'local', command: ['node', server, '--project', root], cwd: root, codemode: false,
      })
    })
  }
  if (ctx.skill?.transform) {
    const path = fileURLToPath(new URL('./skills/diffreplay/SKILL.md', import.meta.url))
    const text = await readFile(path, 'utf8')
    const description = text.match(/^description: (.+)$/m)?.[1]
    const content = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
    await ctx.skill.transform(editor => {
      if (!editor.get('diffreplay')) editor.add({
        id: 'diffreplay', name: 'diffreplay', path, description, content,
      })
    })
  }
}

export default {
  id: 'diffreplay',
  async setup(ctx) {
    if (process.env.DIFFREPLAY_HOST_CAPTURE === '1') return
    const root = ctx.location.directory
    const platform = process.env.DIFFREPLAY_PLATFORM || 'opencode'
    const active = new Map()
    const pending = new Map()
    const queue = new Map()
    const controller = new AbortController()
    const report = error => console.warn('[Diff Replay]', error.message)
    if (!['paseo', 'orca'].includes(platform)) await agentAccess(ctx, root).catch(report)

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
      await run(root, { op: 'end', id: current.id, status, paths: [...current.paths] })
      active.delete(session)
    }

    async function begin(session, turn, message) {
      if (!turn || active.get(session)?.turn === turn) return
      // A queued or steering message may be delivered within one execution.
      await finish(session, 'completed')
      const { parentID } = await ctx.session.get({ sessionID: session })
      const agent = parentID ? session : process.env.DIFFREPLAY_AGENT || session
      const current = await run(root, {
        op: 'begin', platform, agent, backend: process.env.DIFFREPLAY_BACKEND || 'opencode', session, turn, parent: parentID,
      })
      if (current.status !== 'active') return
      Object.assign(current, { root, calls: new Map(), textStarted: new Map(), paths: new Set() })
      active.set(session, current)
      if (onlyTurns(current)) return
      const text = message.text
      const time = message.time?.created
      if (text) await step(current, {
        key: stepKey('user:' + turn), phase: 'point', kind: 'user', name: 'user',
        text, started: time, ended: time,
      })
    }

    async function delivered(session, inboxID) {
      const known = pending.get(inboxID)
      pending.delete(inboxID)
      // After a server reload there may be no matching enqueue event.
      const message = known ?? (await ctx.session.context({ sessionID: session })).find(m => m.id === inboxID)
      if (message?.type === 'user') {
        await begin(session, inboxID, message)
      }
    }

    async function output(type, data, time) {
      const current = active.get(data.sessionID)
      if (!current || onlyTurns(current)) return
      if (type.startsWith('session.text.')) {
        const key = stepKey('assistant:' + data.assistantMessageID + ':' + data.ordinal)
        if (type === 'session.text.started') {
          current.textStarted.set(key, time)
          return
        }
        if (data.text) await step(current, { key, phase: 'point', kind: 'assistant', name: 'assistant',
          text: data.text, started: current.textStarted.get(key) ?? time, ended: time })
        current.textStarted.delete(key)
        return
      }
      const event = { messageID: data.assistantMessageID, id: data.id, tool: data.name, input: data.input }
      if (type === 'session.tool.input.started') return recordTool(current, event, 'name', time)
      if (type === 'session.tool.called') return recordTool(current, event, data.executed ? 'start' : 'input', time, true)
      // A blocked or malformed local call may not have reached either hook.
      const result = { content: data.content }
      const status = type === 'session.tool.failed' ? 'error' : 'completed'
      await recordTool(current, { ...event, result, status, error: data.error }, 'finish', time, true)
    }

    async function observe() {
      const types = ['session.inbox.enqueued', 'session.inbox.delivered', 'session.inbox.cancelled',
        'session.text.started', 'session.text.ended', 'session.tool.input.started',
        'session.tool.called', 'session.tool.success', 'session.tool.failed',
        ...Object.keys(terminal)]
      for await (const { type, data, created } of ctx.event.subscribe({ types, signal: controller.signal })) {
        const { sessionID, inboxID } = data
        if (type === 'session.inbox.enqueued') pending.set(inboxID, {
          type: data.item.type, text: data.item.type === 'user' && !turnOnly() ? data.item.payload?.text : undefined,
          time: { created },
        })
        else if (type === 'session.inbox.cancelled') pending.delete(inboxID)
        else if (type === 'session.inbox.delivered') {
          void serial(sessionID, () => delivered(sessionID, inboxID))
        } else if (terminal[type]) {
          void serial(sessionID, () => finish(sessionID, data.reason === 'user' ? 'canceled' : terminal[type]))
        } else {
          void serial(sessionID, () => output(type, data, created))
        }
      }
    }

    void observe().catch(report)
    for (const [hook, phase] of [['execute.before', 'start'], ['execute.after', 'finish']]) {
      ctx.tool.hook(hook, event => {
        const { sessionID } = event
        const time = Date.now()
        return serial(sessionID, async () => {
          if (!active.has(sessionID) && phase === 'start') {
            const messages = await ctx.session.context({ sessionID })
            const user = messages.findLast(m => m.type === 'user')
            if (user) await begin(sessionID, user.id, user)
          }
          const current = active.get(sessionID)
          if (!current || !event.tool) return
          if (onlyTurns(current)) {
            if (phase === 'finish') {
              for (const path of mutationPaths(event)) current.paths.add(path)
            }
            return
          }
          await recordTool(current, event, phase, time)
        })
      })
    }
    // The standalone CLI may exit before asynchronous terminal observers drain.
    ctx.session.hook('experimental.idle', ({ sessionID }) => serial(sessionID, () => finish(sessionID, 'completed')))
    return async () => {
      controller.abort()
      await Promise.all([...queue.values()])
      await Promise.all([...active.keys()].map(session => finish(session, 'interrupted').catch(report)))
    }
  },
}
