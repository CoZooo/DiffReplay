import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { model } from './opencode-model.mjs'
import { run as paseo } from '../plugins/paseo/server/bridge.mjs'
import { run as orca } from '../plugins/orca/bridge.mjs'

const execute = promisify(execFile)
test('OpenCode: the installed plugin exposes one read-only MCP and its skill', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'diffreplay-oc-mcp-'))
  const cwd = join(dir, 'project with spaces')
  await mkdir(cwd)
  const calls = []
  const {env, close} = await model(dir, {respond({tools, messages, number}) {
    if (!tools?.length || number) return
    const names = tools.map(item => item.function.name).filter(name => name.includes('diffreplay_'))
    const search = names.find(name => name.endsWith('diffreplay_search'))
    calls.push({names, skill: JSON.stringify(messages).includes('Trace agent history')})
    if (search) return [search, {file:'sample.ts'}]
  }})
  t.after(close)
  process.env.DIFFREPLAY_HOME = env.DIFFREPLAY_HOME
  await execute('opencode', [
    'run', '--standalone', '--model', 'fixture/local', '--auto', '--format', 'json', 'test',
  ], {cwd,env,timeout:50000})
  assert.equal(calls.length,1)
  assert.ok(calls[0].skill)
  assert.equal(calls[0].names.length,3)
  const audit = await orca(cwd, {op:'audit'})
  assert.deepEqual(audit.items.map(item=>[item.tool,item.status]), [['search','ok']])
})

async function capture(t, platform, run, turnOnly) {
  const dir = await mkdtemp(join(tmpdir(), 'diffreplay-oc-'))
  const cwd = join(dir, 'repo')
  await mkdir(cwd)
  await execute('git', ['init', '-q'], { cwd })
  const { env, close } = await model(dir)
  t.after(close)
  env.DIFFREPLAY_PLATFORM = platform
  env.DIFFREPLAY_AGENT = platform + ':test'
  process.env.DIFFREPLAY_HOME = env.DIFFREPLAY_HOME
  // A setting saved from either platform must apply to the next backend launch.
  if (turnOnly) await (platform === 'paseo' ? orca : paseo)(cwd, { op: 'recording', turnOnly })
  const { stdout, stderr } = await execute('opencode', [
    'run', '--standalone', '--model', 'fixture/local', '--auto', '--format', 'json', 'test',
  ], { cwd, env, timeout: 50000 })
  const { turns, checkpoints } = await run(cwd, { op: 'history' })
  assert.equal(turns.length, 1, stderr + stdout)
  assert.equal(turns[0].status, 'completed', stderr + stdout)
  assert.equal(turns[0].backend, 'opencode')
  assert.equal(turns[0].platform, platform)
  assert.equal(turns[0].agent, env.DIFFREPLAY_AGENT)
  assert.match(turns[0].session, /^ses_/)
  assert.match(turns[0].turn, /^msg_/)
  const { files } = await run(cwd, { op: 'diff', target: { turnId: turns[0].id }, detail: true })
  assert.deepEqual(Object.fromEntries(files.map(f => [f.path, f.source])), {
    'shell.txt': 'unknown', 'written.txt': 'agent',
  }, stderr + stdout)
  for (const file of files) assert.equal(file.after, await readFile(join(cwd, file.path), 'utf8'))
  const { steps } = await run(cwd, { op: 'steps', turnId: turns[0].id })
  assert.equal(turns[0].turnOnly, turnOnly)
  if (turnOnly) {
    assert.deepEqual(steps, [])
    assert.deepEqual(checkpoints.map(c => c.kind).sort(), ['after', 'before', 'session'])
    return files
  }
  assert.deepEqual(steps.map(s => s.name).sort(), ['assistant', 'shell', 'user', 'write'], stderr + stdout)
  const detail = name => run(cwd, { op: 'step', id: steps.find(s => s.name === name).id })
  assert.equal((await detail('user')).text, 'test')
  assert.equal((await detail('assistant')).text, 'Done.')
  const shell = await detail('shell')
  assert.match(shell.command, /shell\.txt/)
  assert.equal(shell.args.command, shell.command)
  assert.equal(shell.exitCode, 0)
  const write = await detail('write')
  assert.equal(write.args.content, 'from write\n')
  assert.match(JSON.stringify(write.result), /written\.txt/)
  for (const [step, path] of [[shell, 'shell.txt'], [write, 'written.txt']]) {
    assert.equal(step.status, 'completed')
    assert.ok(step.started && step.ended >= step.started)
    assert.ok(step.before && step.after)
    const delta = await run(cwd, { op: 'diff', target: { stepId: step.id } })
    assert.deepEqual(delta.files.map(f => f.path), [path])
  }
  return files
}

for (const turnOnly of [false, true]) {
  test('OpenCode v2 → shell and write → identical review through both built bridges, turnOnly=' + turnOnly,
    { timeout: 110000 }, async t => {
    const previous = process.env.DIFFREPLAY_HOME
    t.after(() => {
      if (previous === undefined) delete process.env.DIFFREPLAY_HOME
      else process.env.DIFFREPLAY_HOME = previous
    })
    const first = await capture(t, 'paseo', paseo, turnOnly)
    const second = await capture(t, 'orca', orca, turnOnly)
    assert.deepEqual(first, second)
  })
}
