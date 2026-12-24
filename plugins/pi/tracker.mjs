import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { run } from './bridge.mjs'

// Pi fork headers contain a session file, OMP may use just the session ID.
function parentOf(ctx) {
  const parent = ctx.sessionManager.getHeader()?.parentSession
  if (parent) {
    const stem = basename(parent, '.jsonl')
    return stem.match(/_([\da-f-]{36})$/i)?.[1] ?? stem
  }
  return ctx.agent?.parentId
}

function pathsFor({ toolName, input, details, isError }, omp) {
  if (isError || details?.touchesNoFiles) return []
  const files = new Set()
  const add = path => {
    if (typeof path === 'string' && path && !/^\w+:\/\//.test(path)) files.add(path)
  }
  const record = (name, args, data) => {
    if (name === 'write') add(data?.resolvedPath ?? args?.path)
    if (name !== 'edit') return
    if (!omp) return add(args?.path)
    for (const file of data?.editedPaths ?? []) add(file)
    for (const item of data?.perFileResults ?? [data]) {
      if (item?.error) continue
      add(item?.path)
      add(item?.sourcePath)
      add(item?.move)
    }
    if (!data?.perFileResults && !data?.path) add(args?.path)
  }
  record(toolName, input, details)
  // OMP file-change cards are observations by the shell/eval sandbox. A
  // successful bare command, path listed in text or mtime is not such evidence.
  if (omp && ['bash', 'eval', 'python'].includes(toolName)) {
    for (const card of details?.changes ?? []) {
      if (card.mode === 'execute' && card.exitCode === 0) record(card.tool, card.args, card.inner)
    }
  }
  return [...files]
}

export function register(api, family) {
  const omp = family === 'omp'
  const platform = process.env.DIFFREPLAY_PLATFORM || family
  const backend = process.env.DIFFREPLAY_BACKEND || family
  const sample = process.env.DIFFREPLAY_SAMPLES !== '0'
  let current
  let tail = Promise.resolve()

  // A factory is bound to one session runtime. Serialize asynchronous, possibly
  // parallel tool results, including during OMP's in-process session changes.
  function on(name, handler) {
    api.on(name, (event, ctx) => {
      const session = ctx.sessionManager.getSessionId()
      const root = ctx.cwd
      const parent = parentOf(ctx)
      const agent = ctx.agent?.kind === 'sub' ? session : process.env.DIFFREPLAY_AGENT || session
      const leaf = ctx.sessionManager.getLeafId()
      const identity = { session, root, parent, agent, leaf }
      tail = tail.then(() => handler(event, ctx, identity))
        .catch(error => console.warn('[DiffReplay]', error.message))
      return tail
    })
  }

  async function begin({ root, session, agent, parent, leaf }) {
    if (current?.session === session) return
    if (current) await finish('interrupted')
    const turn = await run(root, { op: 'begin', backend, session, platform, agent, parent, turn: randomUUID() })
    current = { root, session, id: turn.id, leaf, user: false, status: 'completed' }
  }

  // The user entry isn't persisted until after message_end notifications. Read
  // its native key once it exists; don't reuse an older user entry on retries.
  function identify(ctx) {
    if (!current?.user || current.turn) return
    const manager = ctx.sessionManager
    let entry = manager.getLeafEntry()
    while (entry && entry.id !== current.leaf) {
      if (entry.type === 'message' && entry.message.role === 'user') {
        current.turn = entry.id
        return
      }
      entry = entry.parentId && manager.getEntry(entry.parentId)
    }
  }

  async function finish(status) {
    if (!current) return
    await run(current.root, { op: 'end', id: current.id, status, turn: current.turn })
    current = undefined
  }

  on('before_agent_start', (_, ctx, identity) => begin(identity))
  on('agent_start', (_, ctx, identity) => begin(identity))
  on('message_start', async ({ message }, ctx, identity) => {
    if (message.role !== 'user') {
      identify(ctx)
      return
    }
    if (current?.user) {
      identify(ctx)
      await finish(current.status)
    }
    await begin(identity)
    current.user = true
  })
  on('tool_call', (_, ctx) => { identify(ctx) })
  on('tool_result', async (event, ctx) => {
    if (!current) return
    identify(ctx)
    const paths = pathsFor(event, omp)
    if (paths.length || (sample && ['bash', 'eval', 'python', 'edit', 'write'].includes(event.toolName))) {
      await run(current.root, { op: 'evidence', id: current.id, paths, source: 'agent', sample })
    }
  })
  on('agent_end', async (event, ctx) => {
    if (!current) return
    identify(ctx)
    const last = event.messages.findLast(m => m.role === 'assistant')
    current.status = last?.stopReason === 'aborted' ? 'canceled' :
      last?.stopReason === 'error' ? 'failed' : 'completed'
    if (omp && !event.willContinue) await finish(current.status)
  })
  // Pi may retry or continue after agent_end. OMP instead flags willContinue.
  if (!omp) on('agent_settled', event => finish(event.aborted ? 'canceled' : current?.status))
  on('session_shutdown', () => finish('interrupted'))
}
