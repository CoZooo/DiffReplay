import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { recording, run } from '../plugins/pi/bridge.mjs'

const execute = promisify(execFile)
async function capture(t, backend, turnOnly = false, history = false) {
  const omp = backend === 'omp'
  const dir = await mkdtemp(join(tmpdir(), 'diffreplay-pi-'))
  const cwd = join(dir, 'repo')
  await mkdir(cwd)
  await execute('git', ['init', '-q'], { cwd })
  const env = {
    PATH: process.env.PATH, SHELL: '/bin/sh', PI_CODING_AGENT_DIR: join(dir, 'pi'),
    PI_SKIP_VERSION_CHECK: '1', DIFFREPLAY_HOME: join(dir, 'vault'),
    ...(history ? { DIFFREPLAY_TEST_HISTORY: '1' } : { DIFFREPLAY_PLATFORM: 'paseo', DIFFREPLAY_AGENT: 'paseo:test' }),
    XDG_CONFIG_HOME: join(dir, 'config'), XDG_CACHE_HOME: join(dir, 'cache'),
    XDG_DATA_HOME: join(dir, 'data'), XDG_STATE_HOME: join(dir, 'state'),
  }
  const previous = process.env.DIFFREPLAY_HOME
  t.after(() => {
    if (previous === undefined) delete process.env.DIFFREPLAY_HOME
    else process.env.DIFFREPLAY_HOME = previous
  })
  process.env.DIFFREPLAY_HOME = env.DIFFREPLAY_HOME
  if (turnOnly) await recording(true)
  if (history) {
    const turn = await run(cwd, { op: 'begin', backend, agent: 'demo', session: 'example', turn: 'one', platform: backend })
    await writeFile(join(cwd, 'example.ts'), 'export const test = true;')
    await run(cwd, { op: 'end', id: turn.id, paths: ['example.ts'], status: 'completed' })
  }
  const sessionFile = join(dir, 'session.jsonl')
  const pi = execute(backend, [
    '--no-extensions', '--no-context-files',
    ...(history ? [] : ['--no-skills']),
    ...omp ? ['--offline', '--no-lsp', '--no-pty', '--no-session', '--no-title', '--mode', 'json'] :
      [...(history ? ['-e', 'builtin:mcp'] : ['--no-mcp']), '--no-prompt-templates', '--session', sessionFile],
    ...(history ? [] : ['--tools', omp ? 'write' : 'bash,write']),
    '-e', fileURLToPath(new URL(omp ? '../plugins/pi/omp.ts' : '../plugins/pi/index.ts', import.meta.url)),
    '-e', fileURLToPath(new URL(omp ? './pi-omp-provider.ts' : './pi-provider.ts', import.meta.url)),
    '--model', omp ? 'diff-fixture/local' : 'faux/faux-1', '-p', 'test',
  ], { cwd, env, timeout: 30000 })
  pi.child.stdin.end()
  const { stdout, stderr } = await pi
  const { turns, checkpoints } = await run(cwd, { op: 'history' })
  if (history) {
    if (!omp) {
      const entries = (await readFile(sessionFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
      const system = entries.find(e => e.message?.role === 'system').message
      assert.match(system.sections.skills, /diffreplay\/SKILL\.md/)
      assert.ok(system.toolsAdded.some(tool => tool.name === 'mcp__diffreplay__diffreplay_search'))
      assert.ok(!system.toolsAdded.some(tool => tool.name.endsWith('diffreplay_apply')))
    }
    const log = await run(cwd, { op: 'audit' })
    assert.deepEqual(log.items.map(item => [item.tool, item.status]), [['search', 'ok']], stderr + stdout.slice(-800))
    assert.equal(turns.length, 2)
    const { steps } = await run(cwd, { op: 'steps', turnId: turns[0].id })
    const lookup = steps.find(s => s.name.endsWith('diffreplay_search'))
    assert.ok(lookup, stderr + stdout.slice(-800))
    const content = await run(cwd, { op: 'step', id: lookup.id })
    assert.equal(content.status, 'completed')
    assert.equal(content.result, null)
    return
  }
  assert.equal(turns.length, 1, stderr + stdout)
  const [turn] = turns
  if (!omp) {
    const entries = (await readFile(sessionFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    assert.equal(turn.session, entries[0].id)
    assert.equal(turn.turn, entries.find(e => e.message?.role === 'user').id)
  }
  assert.equal(turn.status, 'completed')
  assert.equal(turn.backend, backend)
  assert.equal(turn.agent, 'paseo:test')
  const diff = await run(cwd, { op: 'diff', target: { turnId: turn.id }, detail: true })
  assert.deepEqual(diff.files.map(f => [f.path, f.after, f.source]), [
    ...omp ? [] : [['shell.txt', 'shell\n', 'unknown']], ['written.txt', 'written\n', 'agent'],
  ], stderr + stdout.slice(-1800))
  const { steps } = await run(cwd, { op: 'steps', turnId: turn.id })
  if (turnOnly) {
    assert.equal(turn.turnOnly, true)
    assert.deepEqual(steps, [])
    assert.deepEqual(checkpoints.map(c => c.kind).sort(), ['after', 'before', 'session'])
    return
  }
  assert.deepEqual(steps.map(s => s.name).sort(), [
    'assistant', ...(omp ? [] : ['bash']), 'user', 'write',
  ], stderr + stdout.slice(-1800))
  const detail = name => run(cwd, { op: 'step', id: steps.find(s => s.name === name).id })
  assert.equal((await detail('user')).text, 'test')
  assert.equal((await detail('assistant')).text, omp ? 'Done' : 'Finished.')
  const write = await detail('write')
  assert.equal(write.args.content, 'written\n')
  assert.equal(write.status, 'completed')
  assert.ok(write.result)
  assert.ok(write.started && write.ended >= write.started && write.before && write.after)
  const target = { stepId: write.id }
  const file = await run(cwd, { op: 'diff', target, detail: true })
  assert.deepEqual(file.files.map(f => [f.path, f.after]), [['written.txt', 'written\n']])
  if (!omp) {
    const shell = await detail('bash')
    assert.match(shell.command, /shell\.txt/)
    assert.equal(shell.command, shell.args.command)
    assert.equal(shell.exitCode, 0)
    const changed = await run(cwd, { op: 'diff', target: { stepId: shell.id } })
    assert.deepEqual(changed.files.map(f => f.path), ['shell.txt'])
  }
}

test('Pi CLI: one user prompt, two tools, one stable user-entry diff', t => capture(t, 'pi'))
test('OMP CLI: offline custom stream, real write and terminal state', t => capture(t, 'omp'))
for (const backend of ['pi', 'omp']) {
  test(backend + ' CLI: offline provider calls the bundled history search', t => capture(t, backend, false, true))
  test(backend + ' CLI: Turn only keeps file provenance without tool or message records',
    t => capture(t, backend, true))
}
