// Target only a disposable loopback daemon launched with DIFFREPLAY_HOME.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { model } from './opencode-model.mjs'
import { run } from '../plugins/paseo/server/bridge.mjs'
import { DaemonClient } from '../plugins/paseo/node_modules/@getpaseo/client/dist/daemon-client.js'

const host = process.env.DIFFREPLAY_PASEO_TEST_HOST
assert.match(host ?? '', /^127\.0\.0\.1:\d+$/)
assert.ok(process.env.DIFFREPLAY_HOME)
const execute = promisify(execFile)
const home = process.env.DIFFREPLAY_PASEO_TEST_HOME
assert.ok(home?.startsWith('/private/tmp/') && home.endsWith('/paseo-test'))
const dir = await mkdtemp(join(tmpdir(),'diff-paseo-'))
const cwd = join(dir, 'project')
await mkdir(cwd)
await execute('git',['init','-q'],{cwd})
const {env,close} = await model(dir,{plugin:false})
const configFile = join(home, 'config.json')
const config = JSON.parse(await readFile(configFile,'utf8'))
assert.equal(config.plugins['diffreplay'].enabled, true)
const settings = Object.fromEntries(Object.entries(env).filter(([k])=>k!=='PATH'))
config.agents = {providers: {opencode: {env: settings}}}
await writeFile(configFile,JSON.stringify(config,null,2))
try {
  console.log((await execute('paseo',['--host',host,'reload','--json'])).stdout.slice(0,280))
  console.log(cwd)
  const {stdout} = await execute('paseo',['--host',host,'run','--json',
    '--provider','opencode','--model','fixture/local','--cwd',cwd,'--title','Diff fixture',
    '--wait-timeout','25s','test'],{cwd,timeout:40000})
  console.log(stdout.slice(-400))
  for (let i=0; i<20; i++){
    const {turns} = await run(cwd,{op:'history'})
    if (turns[0]?.ended){
      assert.equal(turns[0].status,'completed')
      const log = await execute('paseo',['--host',host,'agent','logs',turns[0].agent,'--json'])
      const card = JSON.parse(log.stdout).items.find(item => item.kind==='diffreplay')
      if (card) {
        assert.equal(card.data.turnId,turns[0].id)
        const client = new DaemonClient({url:'ws://'+host+'/ws',clientId:'clid_test_'+Date.now(),
          appVersion:'0.22.4',webSocketFactory:url=>new WebSocket(url)})
        try {
          await client.connect()
          const diff = await client.invokePluginRpc('diffreplay','review',{
            workspaceId:card.data.workspaceId,agentId:turns[0].agent,request:{op:'diff',target:{turnId:card.data.turnId},detail:true}})
          console.log(turns[0],diff.files.map(f=>[f.path,f.source]))
          assert.equal(diff.files.find(f=>f.path==='shell.txt')?.source,'unknown')
          assert.equal(diff.files.find(f=>f.path==='written.txt')?.source,'agent')
        } finally { await client.close() }
        break
      }
    }
    if (i===19) assert.fail('Missing completed Paseo turn')
    await new Promise(resolve=>setTimeout(resolve,200))
  }
} finally {
  close()
}
