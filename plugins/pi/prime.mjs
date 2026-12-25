// Prime Agent's Rust daemon is not a Pi extension host. Subscribe as an
// observer to the documented local JSONL protocol, never to a remote endpoint.
import { realpathSync } from 'node:fs'
import { createConnection } from 'node:net'
import { isAbsolute, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { run, tr } from './bridge.mjs'
import { stepsFor } from './tracker.mjs'

const schema = 'protocol-7-schema-31-8a8a7105aeeb'
const agentStatus = messages => messages?.findLast(m => m.role === 'assistant')?.stopReason

export async function observe(lines, { root, session, send, notify }) {
  const cwd = realpathSync(root)
  let current, summary, ready = false, user = false
  let lastSequence = 0
  async function finish(status) {
    if (!current) return
    const result = await run(cwd, { op: 'end', id: current.id, status, paths: [...current.steps.paths] })
    current = undefined
    notify({ status: result.status, id: result.id, count: result.count })
  }
  async function begin(turn) {
    const record = await run(cwd, {
      op: 'begin', platform: process.env.DIFFREPLAY_PLATFORM || 'prime-agent', backend: 'prime-agent',
      agent: process.env.DIFFREPLAY_AGENT || session, parent: summary.parentSessionId,
      session: summary.sessionId || session, turn,
    })
    user = false
    if (record.status === 'active') {
      current = { ...record, steps: stepsFor(cwd, record.id, 'prime-agent', record.turnOnly) }
      notify({ status: 'active', id: record.id })
    }
  }
  try {
    for await (const line of lines) {
      const frame = JSON.parse(line)
      if (!ready) {
        if (frame.type !== 'daemon_hello' || frame.protocol?.name !== 'prime-agent.daemon' ||
          frame.protocol.version !== 7 || frame.schemaId !== schema) {
          throw new Error(tr('prime.schema'))
        }
        ready = true
        const command = session ? { type: 'attach', activeSessionId: session } :
          { type: 'list', includeClientOwned: true }
        send({ type: 'command', id: 'diffreplay', protocol: frame.protocol, command })
        continue
      }
      if (frame.type === 'response' && frame.id === 'diffreplay') {
        if (!frame.success) throw new Error(tr('prime.request',{command:frame.command}))
        if (!session) {
          for (const item of frame.data.sessions) {
            if (item.activeSessionId && isAbsolute(item.cwd) && (resolve(item.cwd) === cwd ||
              resolve(item.cwd) === resolve(root))) {
              notify({ activeSessionId: item.activeSessionId, sessionId: item.sessionId })
            }
          }
          return
        }
        summary = frame.data.snapshot?.summary
        if (frame.data.activeSessionId !== session || !summary?.cwd || realpathSync(summary.cwd) !== cwd) {
          throw new Error(tr('prime.folder'))
        }
        lastSequence = frame.data.lastEventSequence ?? 0
        notify({ status: 'attached', activeSessionId: session })
        continue
      }
      if (!summary) continue
      if (frame.type === 'session_binding' && frame.previousActiveSessionId === session) {
        throw new Error(tr('prime.moved'))
      }
      if (frame.activeSessionId !== session) continue
      if (['session_replaced', 'session_closed', 'session_detached'].includes(frame.type)) break
      if (frame.type !== 'session_event' || frame.meta?.replayed) continue
      const { sequence, id } = frame.meta ?? {}
      if (!id || (sequence !== undefined && sequence <= lastSequence)) continue
      if (sequence !== undefined) lastSequence = sequence
      const event = frame.event
      const at = Date.parse(frame.meta.emittedAt) || Date.now()
      if (event.type === 'agent_start') {
        await finish('interrupted')
        await begin(event.clientAdmissionId || id)
      } else if (current && event.type === 'turn_start') {
        current.steps.nextRequest()
      } else if (current && event.type === 'message_start' && event.message.role === 'user') {
        if (user) {
          await finish('completed')
          await begin(id)
        }
        user = true
        await current?.steps.message(event.message, 'start', at)
      } else if (current && event.message?.role === 'assistant' &&
        ['message_start', 'message_end'].includes(event.type)) {
        await current.steps.message(event.message, event.type === 'message_start' ? 'start' : 'finish', at)
      } else if (current && ['tool_execution_start', 'tool_execution_end'].includes(event.type)) {
        await current.steps.tool(event, event.type === 'tool_execution_start' ? 'start' : 'finish', at)
      } else if (event.type === 'agent_end') {
        const reason = agentStatus(event.messages)
        await finish(event.aborted || reason === 'aborted' ? 'canceled' : reason === 'error' ? 'failed' : 'completed')
      }
    }
  } finally {
    await finish('interrupted')
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    socket: { type: 'string', default: process.env.PRIME_AGENT_DAEMON_SOCKET },
    session: { type: 'string' }, root: { type: 'string', default: process.cwd() },
  } })
  if (!values.socket) throw new Error(tr('prime.socket'))
  const input = values.socket === '-' ? process.stdin : createConnection({ path: values.socket })
  const lines = createInterface({ input, crlfDelay: Infinity })
  const stop = () => lines.close()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    await observe(lines, {
      ...values, send: frame => { if (input !== process.stdin) input.write(JSON.stringify(frame) + '\n') },
      notify: event => console.log(JSON.stringify(event)),
    })
  } finally {
    lines.close()
    input.destroy()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error('[Diff Replay]', error.message)
    process.exitCode = 1
  })
}
