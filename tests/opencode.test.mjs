import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { on, EventEmitter } from 'node:events'
import plugin from '../plugins/opencode/index.mjs'
import { run } from '../plugins/opencode/bridge.mjs'

// Only the public callbacks are simulated. Use the same SQLite store, worktree
// scanner and provenance rules as live clients. No timers or network services.
test('OpenCode queues, canceled input, interrupted child and failed tools', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'diffreplay-queue-'))
  const root = join(dir, 'repo')
  await mkdir(root)
  execFileSync('git', ['init', '-q'], { cwd: root })
  const previous = process.env.DIFFREPLAY_HOME
  process.env.DIFFREPLAY_HOME = join(dir, 'vault')
  t.after(() => {
    if (previous === undefined) delete process.env.DIFFREPLAY_HOME
    else process.env.DIFFREPLAY_HOME = previous
  })

  const callbacks = {}
  const hook = (name, callback) => { callbacks[name] = callback }
  const events = new EventEmitter()
  const release = plugin.setup({
    location: { directory: root },
    session: {
      hook, get: async ({ sessionID }) => sessionID === 'child' ? { parentID: 'primary' } : {},
      context: async () => [{ id: 'resumed', type: 'user' }],
    },
    tool: { hook },
    event: {
      async *subscribe({ types, signal }) {
        for await (const [event] of on(events, 'next', { close: ['close'] })) {
          assert(types.includes(event.type))
          yield event
          event.ack()
          if (signal.aborted) break
        }
      },
    },
  })
  t.after(() => events.emit('close'))
  const send = (sessionID, type, data) => new Promise(ack =>
    events.emit('next', { type: 'session.' + type, data: { sessionID, ...data }, ack }))
  const deliver = async (session, inboxID) => {
    await send(session, 'inbox.enqueued', { inboxID, item: { type: 'user' } })
    await send(session, 'inbox.delivered', { inboxID })
    await callbacks['execute.before']({ sessionID: session })
  }
  await deliver('primary', 'first')
  await send('primary', 'inbox.enqueued', { inboxID: 'never', item: { type: 'user' } })
  await send('primary', 'inbox.cancelled', { inboxID: 'never' })
  await writeFile(join(root, 'file'), '1')
  await callbacks['execute.after']({
    sessionID: 'primary', tool: 'write', status: 'error', input: { path: 'file' },
  })
  await deliver('primary', 'second')
  await writeFile(join(root, 'file'), '2')
  await callbacks['execute.after']({
    sessionID: 'primary', tool: 'edit', status: 'completed', result: { metadata: { files: [{ file: 'file' }] } },
  })
  await send('primary', 'execution.failed')
  // Flush this session's asynchronous terminal callback before simulating a
  // later child. An idle after failure must not turn a failed turn into success.
  await callbacks['experimental.idle']({ sessionID: 'primary' })
  // No enqueue event after a simulated server restart. The tool hook waits for
  // the restored user message's checkpoint, even with no preceding stream data.
  await callbacks['execute.before']({ sessionID: 'child' })
  await writeFile(join(root, 'child.txt'), 'partial')
  await send('child', 'execution.interrupted', { reason: 'user' })
  await release()

  const { turns } = await run(root, { op: 'history' })
  assert.equal(turns.length, 3)
  const byMessage = Object.fromEntries(turns.map(turn => [turn.turn, turn]))
  assert.equal(byMessage.first.status, 'completed')
  assert.equal(byMessage.second.status, 'failed')
  assert.equal(byMessage.resumed.status, 'canceled')
  assert.equal(byMessage.resumed.parent, 'primary')
  assert.equal(byMessage.resumed.agent, 'child')
  const file = async id => (await run(root, {
    op: 'diff', target: { turnId: byMessage[id].id }, detail: true,
  })).files[0]
  assert.equal((await file('first')).source, 'unknown')
  const second = await file('second')
  assert.deepEqual([second.before, second.after, second.source], ['1', '2', 'agent'])
  assert.equal((await file('resumed')).after, 'partial')
})
