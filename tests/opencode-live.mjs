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
async function capture(t, platform, run) {
  const dir = await mkdtemp(join(tmpdir(), 'diffreplay-oc-'))
  const cwd = join(dir, 'repo')
  await mkdir(cwd)
  await execute('git', ['init', '-q'], { cwd })
  const { env, close } = await model(dir)
  t.after(close)
  env.DIFFREPLAY_PLATFORM = platform
  env.DIFFREPLAY_AGENT = platform + ':test'
  process.env.DIFFREPLAY_HOME = env.DIFFREPLAY_HOME
  const { stdout, stderr } = await execute('opencode', [
    'run', '--standalone', '--model', 'fixture/local', '--auto', '--format', 'json', 'test',
  ], { cwd, env, timeout: 50000 })
  const { turns } = await run(cwd, { op: 'history' })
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
  return files
}

test('OpenCode v2 → shell and write → identical review through both built bridges', { timeout: 110000 }, async t => {
  const previous = process.env.DIFFREPLAY_HOME
  t.after(() => {
    if (previous === undefined) delete process.env.DIFFREPLAY_HOME
    else process.env.DIFFREPLAY_HOME = previous
  })
  const first = await capture(t, 'paseo', paseo)
  const second = await capture(t, 'orca', orca)
  assert.deepEqual(first, second)
})
