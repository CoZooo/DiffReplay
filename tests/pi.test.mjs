import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { run } from '../plugins/pi/bridge.mjs'
import { observe } from '../plugins/pi/prime.mjs'
import { register } from '../plugins/pi/tracker.mjs'

async function repo(t) {
  const dir = await mkdtemp(join(tmpdir(), 'diffreplay-pi-'))
  const root = join(dir, 'work')
  await mkdir(root)
  execFileSync('git', ['init', '-q'], { cwd: root })
  const old = process.env.DIFFREPLAY_HOME
  process.env.DIFFREPLAY_HOME = join(dir, 'vault')
  t.after(() => {
    if (old === undefined) delete process.env.DIFFREPLAY_HOME
    else process.env.DIFFREPLAY_HOME = old
  })
  return root
}

test('OMP: retain shell file cards across continuation, mark cancellation and subagent', async t => {
  const root = await repo(t)
  const ctx = {
    cwd: root, agent: { kind: 'sub', parentId: 'Main' },
    sessionManager: { getSessionId: () => 'child', getHeader: () => ({}), getLeafId: () => null },
  }
  const hooks = {}
  register({ on(name, callback) { hooks[name] = event => callback(event, ctx) } }, 'omp')
  await hooks.before_agent_start({})
  await hooks.agent_start({})
  await writeFile(join(root, 'generated.txt'), 'output')
  await hooks.tool_result({ toolName: 'bash', isError: false, details: {
    changes: [{ tool: 'write', mode: 'execute', exitCode: 0, inner: { resolvedPath: join(root, 'generated.txt') } }],
  } })
  await hooks.agent_end({ messages: [], willContinue: true })
  await hooks.agent_start({})
  await writeFile(join(root, 'undeclared'), 'other')
  await hooks.agent_end({ messages: [{ role: 'assistant', stopReason: 'aborted' }] })
  const { turns } = await run(root, { op: 'history' })
  assert.equal(turns.length, 1)
  assert.equal(turns[0].status, 'canceled')
  assert.equal(turns[0].agent, 'child')
  assert.equal(turns[0].parent, 'Main')
  const diff = await run(root, { op: 'diff', target: { turnId: turns[0].id } })
  assert.deepEqual(diff.files.map(file => file.source), ['agent', 'unknown'])
})

test('Prime v7 attach: ignore replays and unrelated sessions; close on disconnect', async t => {
  const root = await repo(t)
  const hello = { type: 'daemon_hello', protocol: { name: 'prime-agent.daemon', version: 7 },
    schemaId: 'protocol-7-schema-31-8a8a7105aeeb' }
  const event = (sequence, type, fields = {}, session = 'active') => JSON.stringify({
    type: 'session_event', activeSessionId: session, event: { type, ...fields },
    meta: { sequence, id: 'active:' + sequence, replayed: sequence === 1 },
  })
  async function* frames() {
    yield JSON.stringify(hello)
    yield JSON.stringify({ type: 'response', id: 'diffreplay', success: true,
      data: { activeSessionId: 'active', snapshot: { summary: { sessionId: 'saved', cwd: root } } } })
    yield event(1, 'agent_start')
    yield event(2, 'agent_start', {}, 'other')
    yield event(3, 'agent_start', { clientAdmissionId: 'request-id' })
    await writeFile(join(root, 'output'), 'a')
    yield event(4, 'tool_execution_end', { toolName: 'python_repl' })
    yield event(5, 'agent_end', { aborted: true })
    yield event(6, 'agent_start')
    await writeFile(join(root, 'output'), 'b')
  }
  const commands = []
  const options = { root, session: 'active', send: frame => commands.push(frame.command), notify() {} }
  await assert.rejects(observe([JSON.stringify({ ...hello, schemaId: 'different' })], options), /schema/)
  await observe(frames(), options)
  assert.deepEqual(commands, [{ type: 'attach', activeSessionId: 'active' }])
  const { turns } = await run(root, { op: 'history' })
  assert.deepEqual(turns.map(turn => [turn.turn, turn.status, turn.count, turn.session]), [
    ['active:6', 'interrupted', 1, 'saved'], ['request-id', 'canceled', 1, 'saved'],
  ])
})
