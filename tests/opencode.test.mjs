import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { on, EventEmitter } from 'node:events'
import plugin from '../plugins/opencode/index.mjs'
import { recording, run } from '../plugins/opencode/bridge.mjs'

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
  const release = await plugin.setup({
    location: { directory: root },
    session: {
      hook, get: async ({ sessionID }) => sessionID === 'child' ? { parentID: 'primary' } : {},
      context: async () => [{ id: 'resumed', type: 'user', text: 'resumed prompt' }],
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
  const deliver = async (session, inboxID, tool) => {
    await send(session, 'inbox.enqueued', { inboxID, item: {
      type: 'user', payload: { text: inboxID + ' prompt', metadata: { private: 'not-public' } },
    } })
    await send(session, 'inbox.delivered', { inboxID })
    const data = { assistantMessageID: tool.messageID, id: tool.id }
    await send(session, 'tool.input.started', { ...data, name: tool.tool })
    await send(session, 'tool.called', { ...data, input: tool.input, executed: false })
    await callbacks['execute.before'](tool)
  }
  const first = { sessionID: 'primary', messageID: 'a', id: 'c1', tool: 'write', input: { path: 'file' } }
  await deliver('primary', 'first', first)
  await send('primary', 'inbox.enqueued', { inboxID: 'never', item: { type: 'user' } })
  await send('primary', 'inbox.cancelled', { inboxID: 'never' })
  await writeFile(join(root, 'file'), '1')
  await callbacks['execute.after']({ ...first, status: 'error', error: {
    message: 'write failed', metadata: { hidden: 'not-public' },
  } })
  await send('primary', 'tool.failed', { assistantMessageID: 'a', id: 'c1', executed: false })
  const edit = { sessionID: 'primary', messageID: 'b', id: 'c2', tool: 'edit', input: { path: 'file' } }
  await deliver('primary', 'second', edit)
  await writeFile(join(root, 'file'), '2')
  await callbacks['execute.after']({
    ...edit, status: 'completed', result: { output: 'edited', metadata: { files: [{ file: 'file' }] } },
  })
  await send('primary', 'tool.success', { assistantMessageID: 'b', id: 'c2', executed: false })
  await send('primary', 'text.ended', {
    assistantMessageID: 'b', ordinal: 0, text: 'succeeded', native: { private: 'not-public' },
  })
  const hosted = { assistantMessageID: 'b', id: 'hosted', executed: true }
  await send('primary', 'tool.input.started', { ...hosted, name: 'search' })
  await send('primary', 'tool.called', { ...hosted, input: { query: 'public' } })
  await send('primary', 'tool.success', { ...hosted, content: [{ type: 'text', text: 'found' }] })
  await send('primary', 'execution.failed')
  // Flush this session's asynchronous terminal callback before simulating a
  // later child. An idle after failure must not turn a failed turn into success.
  await callbacks['experimental.idle']({ sessionID: 'primary' })
  // No enqueue event after a simulated server restart. The tool hook waits for
  // the restored user message's checkpoint, even with no preceding stream data.
  await callbacks['execute.before']({ sessionID: 'child', id: 'cc', messageID: 'c', tool: 'shell',
    input: { command: 'long-running command' } })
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
  const { steps } = await run(root, { op: 'steps' })
  assert.equal(steps.length, 8)
  const details = []
  for (const step of steps) details.push(await run(root, { op: 'step', id: step.id }))
  assert.doesNotMatch(JSON.stringify(details), /not-public/)
  assert.deepEqual(details.filter(s => s.kind === 'user').map(s => s.text).sort(),
    ['first prompt', 'resumed prompt', 'second prompt'])
  assert.equal(details.find(s => s.kind === 'assistant').text, 'succeeded')
  const failed = details.find(s => s.name === 'write')
  assert.deepEqual([failed.status, failed.result], ['failed', 'write failed'])
  const search = details.find(s => s.name === 'search')
  assert.deepEqual([search.args.query, search.result, search.before], ['public', 'found', null])
  const child = details.find(s => s.name === 'shell')
  assert.equal(child.session, 'child')
  assert.notEqual(child.status, 'running')
})

test('OpenCode: Turn only leaves private fields unread and resumes on the next prompt', async t => {
  const base = await mkdtemp(join(tmpdir(), 'diffreplay-oc-policy-'))
  const root = join(base, 'repo')
  await mkdir(root)
  execFileSync('git', ['init', '-q'], { cwd: root })
  const previous = process.env.DIFFREPLAY_HOME
  process.env.DIFFREPLAY_HOME = join(base, 'vault')
  t.after(() => {
    if (previous === undefined) delete process.env.DIFFREPLAY_HOME
    else process.env.DIFFREPLAY_HOME = previous
  })
  await recording(true)
  const callbacks = {}
  const hook = (name, fn) => { callbacks[name] = fn }
  let seen = 0
  let user = { id: 'restricted', type: 'user', get text() { seen++; return 'private' } }
  const release = await plugin.setup({
    location: { directory: root },
    session: { hook, get: async () => ({}), context: async () => [user] },
    tool: { hook }, event: { async *subscribe() {} },
  })
  const call = { sessionID: 's', id: 'x', messageID: 'first', tool: 'write',
    input: { path: 'file', get content() { seen++; return 'private' } } }
  await callbacks['execute.before'](call)
  await recording(false)
  await writeFile(join(root, 'file'), 'new')
  await callbacks['execute.after']({ ...call, status: 'completed',
    result: { get output() { seen++; return 'private' } } })
  await callbacks['experimental.idle'](call)
  assert.equal(seen, 0)
  const { turns, checkpoints } = await run(root, { op: 'history' })
  assert.equal(turns[0].turnOnly, true)
  assert.deepEqual(checkpoints.map(c => c.kind).sort(), ['after', 'before', 'session'])
  assert.equal((await run(root, { op: 'steps' })).total, 0)
  const diff = await run(root, { op: 'diff', target: { turnId: turns[0].id } })
  assert.deepEqual(diff.files.map(f => [f.path, f.source]), [['file', 'agent']])
  user = { id: 'next', type: 'user', text: 'next prompt' }
  const next = { ...call, tool: 'read', input: { path: 'file' } }
  await callbacks['execute.before'](next)
  await callbacks['execute.after']({ ...next, status: 'completed', result: { output: 'public' } })
  await callbacks['experimental.idle'](next)
  await release()
  assert.deepEqual((await run(root, { op: 'steps' })).steps.map(s => s.turn), ['next', 'next'])
})
