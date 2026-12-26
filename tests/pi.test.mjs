import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { recording, run } from '../plugins/pi/bridge.mjs'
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

function runtime(family, env = {}, existing = []) {
  const hooks = {}, commands = {}, registered = new Map(), messages = []
  const original = process.env
  process.env = { ...original, DIFFREPLAY_PLATFORM: family, DIFFREPLAY_HOST_CAPTURE: '0',
    DIFFREPLAY_MCP_WRITE: '0', ...env }
  try {
    register({
      on(event, fn) { hooks[event] = fn },
      getMcpServers: () => existing,
      registerMcpServer(name, config) { registered.set(name, config) },
      registerCommand(name, config) { commands[name] = config },
      sendUserMessage(text) { messages.push(text) },
      typebox: { Type: { Unsafe: schema => schema } },
      getAllTools: () => existing,
      registerTool(item) { registered.set(item.name, item) },
    }, family)
  } finally {
    process.env = original
  }
  hooks.session_start?.()
  return { hooks, commands, registered, messages }
}

test('Pi and OMP expose one skill, only read tools by default and defer to existing hosts', async () => {
  const pi = runtime('pi')
  const config = pi.registered.get('diffreplay')
  assert.equal(config.cwd, '.')
  assert.equal(config.args.at(-1), '--read-only')
  assert.equal(runtime('pi', { DIFFREPLAY_MCP_WRITE: '1' }).registered.get('diffreplay').args.at(-1), '--allow-write')
  assert.equal(runtime('pi', {}, [{ name: 'diffreplay' }]).registered.size, 0)
  const omp = runtime('omp')
  assert.deepEqual([...omp.registered.keys()].sort(), ['diffreplay_audit', 'diffreplay_search', 'diffreplay_view'])
  assert.equal(runtime('omp', {}, [{ mcpToolName: 'diffreplay_search' }]).registered.size, 0)
  for (const family of ['pi', 'omp']) {
    const { skillPaths } = runtime(family).hooks.resources_discover()
    assert.equal(skillPaths.length, 1)
    assert.match(await readFile(skillPaths[0], 'utf8'), /name: diffreplay/)
    for (const platform of ['paseo', 'orca']) {
      const delegated = runtime(family, { DIFFREPLAY_PLATFORM: platform })
      assert.equal(delegated.registered.size, 0)
      assert.equal(delegated.hooks.resources_discover, undefined)
      assert.ok(delegated.hooks.agent_start)
    }
    assert.equal(Object.keys(runtime(family, { DIFFREPLAY_HOST_CAPTURE: '1' }).hooks).length, 0)
  }
})

test('OMP: isolate undo previews across sessions, skill requests and history records', async t => {
  const root = await repo(t)
  const paths = ['test.ts', 'demo.ts']
  for (const path of paths) await writeFile(join(root, path), 'before')
  const { id } = await run(root, { op: 'begin', platform: 'omp', backend: 'omp', session: 'a', agent: 'a', turn: '1' })
  for (const path of paths) await writeFile(join(root, path), 'after')
  await run(root, { op: 'end', id, status: 'completed', paths })
  const { registered, hooks, commands, messages } = runtime('omp', { DIFFREPLAY_MCP_WRITE: '1' })
  const ctx = { cwd: root, agent: { id: 'test' }, sessionManager: {
    getSessionId: () => 'one', getHeader: () => ({}), getLeafId: () => null,
  } }
  const invoke = async (name, args) => {
    const { content } = await registered.get('diffreplay_' + name).execute('call', args, undefined, undefined, ctx)
    return JSON.parse(content[0].text)
  }
  assert.deepEqual(registered.get('diffreplay_apply').approval, { tier: 'write', override: true })
  const plan = { paths, turnId: id, reason: 'user_request', explanation: 'Undo these edits' }
  const first = await invoke('undo', plan)
  assert.equal(first.count, 2)
  hooks.session_switch()
  await assert.rejects(invoke('apply', { token: first.token, confirm: true }))
  assert.equal(await readFile(join(root, paths[0]), 'utf8'), 'after')
  const second = await invoke('undo', plan)
  await invoke('apply', { token: second.token, confirm: true })
  for (const path of paths) assert.equal(await readFile(join(root, path), 'utf8'), 'before')
  const entries = (await run(root, { op: 'audit' })).items
  assert.ok(entries.some(item => item.tool === 'apply' && item.status === 'denied' && item.client === 'omp'))
  const prompt = 'Find files'
  await commands.diffreplay.handler(prompt, ctx)
  assert.deepEqual(messages, [prompt])
  const start = { prompt, systemPrompt: ['existing'] }
  const firstPrompt = await hooks.before_agent_start(start, ctx)
  assert.equal(firstPrompt.systemPrompt[0], 'existing')
  assert.match(firstPrompt.systemPrompt[1], /diffreplay_search/)
  const next = await hooks.before_agent_start(start, ctx)
  assert.match(next.systemPrompt[1], /SKILL\.md/)
  assert.doesNotMatch(next.systemPrompt[1], /diffreplay_search/)
  await hooks.session_shutdown({}, ctx)
})

test('OMP: retain shell file cards across continuation, mark cancellation and subagent', async t => {
  const root = await repo(t)
  const ctx = {
    cwd: root, agent: { kind: 'sub', parentId: 'Main' },
    sessionManager: { getSessionId: () => 'child', getHeader: () => ({}), getLeafId: () => null,
      getLeafEntry: () => ({ type: 'message', id: 'entry', message: { role: 'user' } }) },
  }
  const hooks = {}
  register({ on(name, callback) { hooks[name] = event => callback(event, ctx) } }, 'omp')
  await hooks.before_agent_start({ prompt: 'run', systemPrompt: 'not-public' })
  await hooks.agent_start({})
  await hooks.message_start({ message: { role: 'user', content: 'run' } })
  const outer = { toolName: 'task', toolCallId: 'spawn', input: { prompt: 'public task' } }
  const shell = { toolName: 'bash', toolCallId: 'call', parentToolCallId: 'spawn' }
  const args = { command: 'generate' }
  await hooks.tool_call(outer)
  await hooks.tool_execution_start({ ...shell, args })
  await hooks.tool_call({ ...shell, input: args })
  await writeFile(join(root, 'generated.txt'), 'output')
  await hooks.tool_result({ ...shell, isError: false, content: [{ type: 'text', text: 'created' }], details: {
    internal: 'not-public',
    changes: [{ tool: 'write', mode: 'execute', exitCode: 0, inner: { resolvedPath: join(root, 'generated.txt') } }],
  } })
  await hooks.tool_execution_end({ ...shell, isError: false, result: { content: 'duplicate' } })
  await hooks.tool_result({ ...outer, isError: false, content: 'finished' })
  await hooks.agent_end({ messages: [], willContinue: true })
  await hooks.agent_start({})
  await writeFile(join(root, 'undeclared'), 'other')
  await hooks.message_end({ message: { role: 'assistant', content: [
    { type: 'thinking', thinking: 'not-public' }, { type: 'text', text: 'stopping' },
  ] } })
  await hooks.agent_end({ messages: [{ role: 'assistant', stopReason: 'aborted' }] })
  const { turns } = await run(root, { op: 'history' })
  assert.equal(turns.length, 1)
  assert.equal(turns[0].status, 'canceled')
  assert.equal(turns[0].agent, 'child')
  assert.equal(turns[0].parent, 'Main')
  const diff = await run(root, { op: 'diff', target: { turnId: turns[0].id } })
  assert.deepEqual(diff.files.map(file => file.source), ['agent', 'unknown'])
  const { steps } = await run(root, { op: 'steps', turnId: turns[0].id })
  assert.equal(steps.length, 4)
  const details = []
  for (const s of steps) details.push(await run(root, { op: 'step', id: s.id }))
  assert.doesNotMatch(JSON.stringify(details), /not-public|duplicate/)
  assert.equal(details.find(s => s.kind === 'assistant').text, 'stopping')
  const child = details.find(s => s.name === 'bash')
  assert.equal(child.parentKey, details.find(s => s.kind === 'subagent').key)
  assert.deepEqual([child.command, child.args.command, child.result], ['generate', 'generate', 'created'])
  assert.equal(child.count, 1)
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
    yield event(4, 'message_start', { message: { role: 'user', content: 'run python' } })
    const tool = { toolCallId: 'python', toolName: 'python_repl' }
    yield event(5, 'tool_execution_start', { ...tool, args: { code: 'print(123)' } })
    await writeFile(join(root, 'output'), 'a')
    yield event(6, 'tool_execution_end', { ...tool, result: { content: [{ type: 'text', text: '123' }] } })
    yield event(6, 'tool_execution_end', { ...tool, result: { content: 'duplicate' } })
    yield event(7, 'message_end', { message: { role: 'assistant', content: [{ type: 'text', text: 'partial' }] } })
    yield event(8, 'agent_end', { aborted: true })
    await recording(true)
    yield event(9, 'agent_start')
    yield event(10, 'message_start', { message: { role: 'user', content: 'not saved' } })
    yield event(11, 'tool_execution_start', { ...tool, args: { code: 'not saved' } })
    await recording(false)
    await writeFile(join(root, 'output'), 'b')
    yield event(12, 'tool_execution_end', { ...tool, result: { content: 'not saved' } })
  }
  const commands = []
  const options = { root, session: 'active', send: frame => commands.push(frame.command), notify() {} }
  await assert.rejects(observe([JSON.stringify({ ...hello, schemaId: 'different' })], options), /schema/)
  await observe(frames(), options)
  assert.deepEqual(commands, [{ type: 'attach', activeSessionId: 'active' }])
  const { turns } = await run(root, { op: 'history' })
  assert.deepEqual(turns.map(turn => [turn.turn, turn.status, turn.count, turn.session]), [
    ['active:9', 'interrupted', 1, 'saved'], ['request-id', 'canceled', 1, 'saved'],
  ])
  assert.equal((await run(root, { op: 'steps', turnId: turns[0].id })).total, 0)
  const { steps } = await run(root, { op: 'steps', turnId: turns[1].id })
  assert.equal(steps.length, 3)
  const id = steps.find(s => s.name === 'python_repl').id
  const step = await run(root, { op: 'step', id })
  assert.deepEqual([step.args.code, step.result, step.count], ['print(123)', '123', 1])
  const change = await run(root, { op: 'diff', target: { stepId: id }, detail: true })
  assert.equal(change.files[0].after, 'a')
})
