import test from 'node:test'
import assert from 'node:assert/strict'
import { budget, prepareCodex } from '../codex.js'

const start = Date.UTC(2026, 11, 14)
const user = content => ({role:'user', content})
const pair = id => [{type:'function_call',name:'echo',arguments:'{}',call_id:id},
  {type:'function_call_output',call_id:id,output:'ok'}]
const run = (input,state,ms) => prepareCodex({input,stream:true},state,start+ms).input
const prefix = (prev,next) => assert.deepEqual(next.slice(0,prev.length),prev)
const deadlines = x => x.filter(i=>i.role==='developer' && i.content[0]?.text?.includes('The task deadline is'))

test('135 steps: role=user reminders, media, parallel tools and mid-turn steering preserve prior input',()=>{
  const state=budget(start), raw=[user('task'),user('runtime-context')]
  let prev=run(raw,state,0)
  for(let i=2;i<=135;i++) {
    raw.push(...pair('call'+i))
    if (i%7===0) raw.push(...pair('parallel'+i))
    if([14,15,17,43,44,50,66,85,86,123,124].includes(i)) raw.push(user('runtime reminder'))
    if([112,113].includes(i)) raw.push(user([{type:'input_image',image_url:'data:image/jpeg;base64,AAAA'}]))
    if(i===90) raw.push(user('steer'))
    const next=run(raw,state,i*5000)
    prefix(prev,next)
    assert.equal(deadlines(next).length,1)
    prev=next
  }
  assert.doesNotMatch(JSON.stringify(state),/runtime reminder|data:image|steer|task|call_id/)
  assert.deepEqual(run(raw,state,900000),prev)
})

test('new turn keeps prior history but starts its own budget; renewal appends even on identical input',()=>{
  const a=budget(start), raw=[user('first')]
  const initial=run(raw,a,0)
  const renewed=run(raw,a,43200000)
  prefix(initial,renewed)
  assert.equal(deadlines(renewed).length,2)
  const b=budget(start+50000000,a.marks)
  const next=run([...raw,{role:'assistant',content:'done'},user('follow up')],b,50000000)
  prefix(renewed,next)
  assert.equal(deadlines(next).length,3)
  assert.notEqual(a.deadline,b.deadline)
})

test('compaction, changed user and rollbacks drop invalid suffix but never reset the active deadline',()=>{
  const state=budget(start), first=run([user('first')],state,0)
  run([user('first'),...pair('a')],state,4000)
  const changed=run([user('first'),...pair('b')],state,8000)
  prefix(first,changed)
  assert.doesNotMatch(JSON.stringify(changed),/00:00:04 UTC/)
  const compact=run([{role:'developer',content:'summary'}],state,9000)
  assert.equal(deadlines(compact).length,1)
  assert.equal(state.marks.length,1)
  assert.equal(state.deadline,'2026-12-15 00:00:00 UTC')
  const next=run([user('new branch')],budget(start+11000,state.marks),11000)
  assert.equal(deadlines(next).length,1)
  assert.doesNotMatch(JSON.stringify(next),/summary|00:00:09 UTC/)
})
