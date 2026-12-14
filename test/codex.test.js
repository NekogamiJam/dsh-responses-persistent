import test from 'node:test'
import assert from 'node:assert/strict'
import {budget,prepareCodex} from '../codex.js'
const start=Date.parse('2026-12-14T08:43:21Z')
const user={role:'user',content:'test'}
const req=(...items)=>({stream:true, input:[{type:'configuration_update'},user,...items], tools:[{type:'clock'},{type:'function',name:'clock__curr_time'}],reasoning:{effort:'max',experimental:{persistent:{deadline:'24h'}}}})
const tool=i=>({type:'function_call_output',call_id:`call_${i}`,output:'ok'})
test('Codex first request, local time, no hosted tools, no replay of max',()=>{
 const body=prepareCodex(req(),budget(start),start)
 assert.deepEqual(body.reasoning,{effort:'disabled',context:'all_turns'})
 assert.deepEqual(body.tools,[{type:'function',name:'clock__curr_time'}])
 assert.equal(body.input[0],user)
 assert.match(body.input[1].content[0].text,/The task deadline is 2026-12-15 08:43:21 UTC/)
 assert.match(body.input[2].content[0].text,/It is 2026-12-14 08:43:21 UTC/)
 assert.deepEqual(body.include,['reasoning.encrypted_content'])
})
test('one second reminder interval; 12h renewal changes only the visible 24h budget',()=>{
 const s=budget(start), first=prepareCodex(req(),s,start)
 const second=prepareCodex(req(tool(1)),s,start+999)
 assert.deepEqual(second.input.slice(0,3),first.input)
 assert.equal(second.input.length,4)
 const third=prepareCodex(req(tool(1),tool(2)),s,start+1000)
 assert.equal(third.input.length,6)
 assert.match(third.input.at(-1).content[0].text,/08:43:22 UTC/)
 prepareCodex(req(tool(1),tool(2),tool(3)),s,start+43199999)
 assert.equal(s.deadline,'2026-12-15 08:43:21 UTC')
 prepareCodex(req(tool(1),tool(2),tool(3),tool(4)),s,start+43200000)
 assert.equal(s.deadline,'2026-12-15 20:43:21 UTC')
})
