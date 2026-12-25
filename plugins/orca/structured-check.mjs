// Source-tree integration check for the opt-in native-chat patch (Node >=22.13).
import assert from 'node:assert/strict'
import { stripTypeScriptTypes } from 'node:module'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { structured } from './backends.mjs'
import { run } from './bridge.mjs'

const patch = readFileSync(new URL('../../patches/orca-structured-turn.patch',import.meta.url),'utf8')
const source = patch.split('@@ -0,0 +1,').at(-1).split('\n').slice(1).map(line=>line.slice(1)).join('\n')
const js = stripTypeScriptTypes(source)
const { diffReplayBaseline } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))
const base = mkdtempSync(join(tmpdir(),'diffreplay-native-'))
const root = join(base,'local')
mkdirSync(root)
process.env.DIFFREPLAY_HOME = join(base,'history')
process.env.DIFFREPLAY_ORCA_HOOK = fileURLToPath(new URL('../hooks/hook.mjs',import.meta.url))
const file = join(root,'edit.txt')
writeFileSync(file,'initial\n')
let listener
const alerts = [], seen = [], previous = []
const deps = {
  observeCommittedRows: session=>previous.push(session),
  logger: {warn: (...args)=>alerts.push(args)},
  store: { getRecord: session => ({
    provider:session,location:{executionHostId:session==='remote'?'ssh:test':'local',wslDistro:null},
    launchDirectory:root
  }) }
}
const capture = diffReplayBaseline(deps, {subscribeTurnCompletions: hook=>{ listener=hook }},
async session => {
  if (session==='broken') throw new Error('native restore fence failed')
  seen.push(session)
}, id=>'orca:'+id)
await assert.rejects(capture('broken','1'),/native restore fence failed/)
await capture('remote','2')
await capture('steer','3',undefined,true)
await capture('aborted','4',AbortSignal.abort())
assert.equal((await run(root,{op:'history'})).turns.length,0)
const outcomes = {success:'completed',failure:'failed',cancellation:'canceled',superseded:'interrupted'}
for (const [i,backend] of structured.entries()) {
  await capture(backend,'send-'+i)
  if (i<2) {
    // One direct submission key and one provider echo confirmed by a receipt.
    const key='send-'+i
    const turn={itemId:'turn',body:{kind:'turn',state:'running',userItemId:i?'echo':'orca:'+key}}
    const tool={itemId:'call',observedAt:1000,turnScope:{kind:'turn',turnItemId:'turn'},
      body:{kind:'tool-call',name:'bash',state:'running',input:{command:'pwd',secret:'do-not-copy'}}}
    const result={...tool,body:{...tool.body,state:i?'failed':'completed',exitCode:i,durationMs:91,
      output:{head:'done',byteLength:4,truncated:false}}}
    const publish=(items,receipts=[],other={})=>deps.observeCommittedRows(backend,{},{
      publication:{items,receipts},...other
    })
    publish([turn,tool],i?[{clientMessageId:key,providerItemId:'echo'}]:[])
    publish([
      {...result,itemId:'other',turnScope:{kind:'turn',turnItemId:'unknown'}},
      {...result,itemId:'short',shortened:true},
      {...result,itemId:'stale',recovered:true},
      {...result,itemId:'child',agentId:'child'},
      {...result,itemId:'hidden',body:{...result.body,name:'thinking'}},
      {...result,itemId:'message',body:{kind:'message',role:'system'}},
      result
    ])
    publish([result])
    publish([{...result,itemId:'recovery'}],[],{openRecovery:{}})
  }
  writeFileSync(file,backend+'\n')
  const outcome = Object.keys(outcomes)[i%4]
  if (i===0) listener.onClosed(backend)
  else listener.emit({type:'completion',completion:{sessionId:backend,turnId:'provider-'+i,outcome}})
  let turn
  for (let j=0;j<15;j++) {
    await delay(50)
    const d = await run(root,{op:'history',platform:'orca',backend,turnKeys:['orca:send-'+i]})
    assert.equal(d.turns.length,1,backend)
    turn = d.turns[0]
    if (turn.status !== 'active') break
  }
  assert.deepEqual(alerts,[])
  assert.equal(turn.status,i===0?'interrupted':outcomes[outcome],backend)
  assert.equal(turn.agent,'orca:chat:'+backend)
  assert.equal(turn.count,1)
  if (i<2) {
    let records
    for (let n=0;n<16;n++) {
      records=await run(root,{op:'steps',turnId:turn.id})
      if (records.total) break
      await delay(60)
    }
    assert.equal(records.total,1,backend)
    const step=await run(root,{op:'step',id:records.steps[0].id})
    assert.equal(step.turnId,turn.id)
    assert.equal(step.command,'pwd')
    assert.deepEqual(step.args,{command:'pwd'})
    assert.equal(step.status,i?'failed':'completed')
    assert.equal(step.exitCode,i)
    assert.equal(step.duration,91)
    assert.equal(step.started,1000)
    assert.equal(step.ended,null)
    assert.equal(step.result,'done')
    assert.equal(step.before,null)
    assert.equal(step.after,null)
  }
}
assert.equal(previous.length,8)
assert.equal((await run(root,{op:'steps'})).total,2)
assert.deepEqual(seen,['remote','steer','aborted',...structured])
assert.equal((await run(root,{op:'history'})).turns.length,structured.length)
console.log('Orca native callback + real hook: ' + structured.length + ' structured provider replays passed')
