import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run as paseo } from '../plugins/paseo/server/bridge.mjs'
import { run as orca } from '../plugins/orca/bridge.mjs'
import { run as opencode } from '../plugins/opencode/bridge.mjs'

const fixture = mkdtempSync(join(tmpdir(), 'diffreplay-cross-'))
process.env.DIFFREPLAY_HOME = join(fixture, 'storage')
const root = join(fixture, 'repo')
mkdirSync(root)
execFileSync('git', ['-C',root,'init','-q'])
const file = join(root, 'file')
writeFileSync(file, 'uncommitted baseline\n')
const identity = {op:'begin', platform:'opencode', agent:'a', backend:'opencode', session:'s', turn:'message'}

test('two ADE processes and the backend share identities, blobs and single-use previews', async () => {
  const clients = [orca, paseo, opencode]
  const turns = await Promise.all(clients.map(run => run(root,identity)))
  const id = turns[0].id
  assert.ok(turns.every(t => t.id===id))
  writeFileSync(file, 'first version\n')
  const closed = await Promise.all(clients.map(run => run(root,{op:'end',id,status:'completed',paths:['file']})))
  assert.ok(closed.every(t => t.after===closed[0].after && t.count===1))
  const stats = await orca(root,{op:'stats'})
  assert.equal(stats.blobs,2)
  assert.equal(stats.turns,1)
  const request = {op:'diff',target:{turnId:id},detail:true}
  const views = await Promise.all(clients.map(run => run(root,request)))
  assert.deepEqual(views[0],views[1])
  assert.deepEqual(views[0],views[2])
  await assert.rejects(paseo(root,{op:'preview',action:'revert',target:request.target}))
  await assert.rejects(orca(root,{op:'diff',target:{workspace:true}}))
  const {token} = await paseo(root,{op:'preview',action:'revert',target:request.target,path:'file'})
  const result = await Promise.allSettled([orca,paseo].map(run => run(root,{op:'apply',token,confirm:true})))
  assert.equal(result.filter(r => r.status==='fulfilled').length,1)
  assert.equal(readFileSync(file,'utf8'),'uncommitted baseline\n')
  const {operations} = await orca(root,{op:'history'})
  const redo = await orca(root,{op:'preview',action:'redo',operation:operations[0].id})
  await paseo(root,{op:'apply',token:redo.token,confirm:true})
  assert.equal(readFileSync(file,'utf8'),'first version\n')
})
