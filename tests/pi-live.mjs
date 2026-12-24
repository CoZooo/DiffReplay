import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { run } from '../plugins/pi/bridge.mjs'

const execute = promisify(execFile)
async function capture(t, backend) {
  const omp = backend === 'omp'
  const dir = await mkdtemp(join(tmpdir(), 'diffreplay-pi-'))
  const cwd = join(dir, 'repo')
  await mkdir(cwd)
  await execute('git', ['init', '-q'], { cwd })
  const env = {
    PATH: process.env.PATH, SHELL: '/bin/sh', PI_CODING_AGENT_DIR: join(dir, 'pi'),
    PI_SKIP_VERSION_CHECK: '1', DIFFREPLAY_HOME: join(dir, 'vault'),
    DIFFREPLAY_PLATFORM: 'paseo', DIFFREPLAY_AGENT: 'paseo:test',
    XDG_CONFIG_HOME: join(dir, 'config'), XDG_CACHE_HOME: join(dir, 'cache'),
    XDG_DATA_HOME: join(dir, 'data'), XDG_STATE_HOME: join(dir, 'state'),
  }
  const previous = process.env.DIFFREPLAY_HOME
  t.after(() => {
    if (previous === undefined) delete process.env.DIFFREPLAY_HOME
    else process.env.DIFFREPLAY_HOME = previous
  })
  process.env.DIFFREPLAY_HOME = env.DIFFREPLAY_HOME
  const sessionFile = join(dir, 'session.jsonl')
  const pi = execute(backend, [
    '--no-extensions', '--no-skills', '--no-context-files',
    ...omp ? ['--offline', '--no-lsp', '--no-pty', '--no-session', '--no-title', '--mode', 'json'] :
      ['--no-mcp', '--no-prompt-templates', '--session', sessionFile],
    '--tools', omp ? 'write' : 'bash,write',
    '-e', fileURLToPath(new URL(omp ? '../plugins/pi/omp.ts' : '../plugins/pi/index.ts', import.meta.url)),
    '-e', fileURLToPath(new URL(omp ? './pi-omp-provider.ts' : './pi-provider.ts', import.meta.url)),
    '--model', omp ? 'diff-fixture/local' : 'faux/faux-1', '-p', 'test',
  ], { cwd, env, timeout: 30000 })
  pi.child.stdin.end()
  const { stdout, stderr } = await pi
  const { turns } = await run(cwd, { op: 'history' })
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
}

test('Pi CLI: one user prompt, two tools, one stable user-entry diff', t => capture(t, 'pi'))
test('OMP CLI: offline custom stream, real write and terminal state', t => capture(t, 'omp'))
