// Isolated Cordis and real installed PiAiAdapter, no profile access or network.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { apply, Config } from '../index.js'
import { endpointHash } from '../transport.js'
const host = createRequire(join(process.env.DSH_INSTALL_DIR,'package.json'))
const { Context } = host('@deepseek-ai/cordis')
const { PiAiAdapter } = host('@deepseek-ai/dsh-llm-pi-ai')
const ctx = new Context()
const direct = process.argv.includes('direct')
const baseURL = direct ? 'https://api.openai.com/v1' : 'https://test.invalid/v1'
const profile = { api: 'openai-responses', baseURL, modelErrors: new Map(), streamIdleTimeoutMs: 3000 }
const selection = { provider: 'mock', model: 'gpt-6.3-astra' }
const route = { ...selection, endpoint: endpointHash(baseURL) }
const id = 'test-session'
for (const [k,v] of Object.entries({
  tools: {include(){}},
  agents: { list:()=>[], get: key => ({ id: key, model: { current: () => selection } }) },
  settings: { describe: () => [{ ns: 'mock', value: profile }], configure: () => () => {} },
  llm: { listConfigurableProviders: () => [{provider:'mock', settingsNs:'mock', settingsPath:[]}] },
})) { ctx.provide(k); ctx.set(k,v) }
const profiles = new Map([['mock',profile]])
const adapter = new PiAiAdapter({ profiles: () => profiles, resolveApiKey: () => 'offline',
  prepareHeaders: (r,h) => ctx.waterfall('llm-pi-ai/request-headers',r,h,()=>h) })
const model = { id: selection.model, name:'Test', provider:'mock', api:profile.api, baseUrl:baseURL,
  input:['text'], reasoning:true, contextWindow:100000, maxTokens:8192, cost:{input:0,output:0,cacheRead:0,cacheWrite:0} }
adapter.modelOf = () => model
const collection = adapter.current().models
collection.setProvider({ id:'mock', ...host('../../@earendil-works/pi-ai/dist/api/openai-responses.js') })
collection.getAuth = async () => ({auth:{apiKey:'offline'}})
const bodies = []
const fn = {type:'function_call',name:'echo',arguments:'{}',id:'fc_123',call_id:'call_demo',status:'completed'}
const saved = globalThis.fetch
const mock = globalThis.fetch = async (input,init) => {
  const body = JSON.parse(init?.body ?? await input.clone().text())
  bodies.push(body)
  const ev = [{type:'response.created',response:{id:'resp_1',status:'in_progress',output:[]}},
    {type:'response.output_item.added',output_index:0,item:{...fn,arguments:'',status:'in_progress'}},
    {type:'response.function_call_arguments.delta',output_index:0,delta:'{}',item_id:fn.id},
    {type:'response.output_item.done',output_index:0,item:fn},
    {type:'response.completed',response:{id:'resp_1',status:'completed',output:[fn],usage:{input_tokens:10,output_tokens:5,total_tokens:15}}}]
  return new Response(ev.map(e=>`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('')+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}})
}
const order = process.argv.find(arg=>arg==='before'||arg==='after')
const media = order && await import('../../dsh-responses-media/transport.js')
function installMedia() {
  media.installTransport(ctx, options => ({ handles:new Map([['demo',{error:'media-mapped'}]]),results:new Map(),
    session:{sessionId:options.sessionId},route,signal:new AbortController().signal }),()=>true)
}
if (order==='before') installMedia()
apply(ctx,Config({routes:[route],sessions:[{...route,sessionId:id}]}))
if (order==='after') installMedia()
const messages = [{role:'user',id:'user-1',source:{kind:'user'},content:[{type:'text',text:'demo'}]}]
async function run(sessionId,extra={}) {
  const opts = {...selection,sessionId,messages,tools:[{name:'echo',description:'echo',parameters:{type:'object',properties:{}}}],...extra}
  const chunks = []
  for await (const chunk of ctx.waterfall('llm/stream',opts,()=>adapter.stream(opts))) chunks.push(chunk)
  const end = chunks.at(-1)
  assert.equal(end.reason.kind,'tool-calls',JSON.stringify(end.reason))
  return chunks.find(x=>x.type==='block-end' && x.block.type==='tool-call').block
}
try {
  const block = await run(id)
  if (order) assert.match(JSON.stringify(bodies[0].input),/media-mapped/)
  assert.deepEqual(bodies[0].reasoning,{effort:'disabled',context:'all_turns'})
  assert.ok(!bodies[0].tools.some(t=>t.type==='clock'))
  assert.match(JSON.stringify(bodies[0].input),/The task deadline is/)
  messages.push({role:'assistant',id:'a',source:{kind:'model',...selection},content:[block]},
    {role:'tool',id:'t',source:{kind:'tool',callId:block.id},toolCallId:block.id,isError:false,content:[{type:'text',text:'ok'}]})
  await run(id)
  const budget = b=>b.input.find(x=>JSON.stringify(x).includes('The task deadline is'))
  assert.deepEqual(budget(bodies[1]),budget(bodies[0]))
  assert.deepEqual(bodies[1].reasoning, bodies[0].reasoning)
  assert.ok(!bodies[1].tools.some(t=>t.type==='clock'))
  assert.ok(bodies[1].input.some(x=>x.type==='function_call_output'))
  assert.deepEqual(bodies[1].input.slice(0,bodies[0].input.length),bodies[0].input)
  messages.push({role:'user',id:'runtime',source:{kind:'time-context'},content:[{type:'text',text:'runtime reminder'}]})
  await run(id)
  assert.deepEqual(bodies[2].input.slice(0,bodies[1].input.length),bodies[1].input)
  ctx.emit('session/event',{id},{type:'turn/end'})
  messages.pop()
  await assert.rejects(run(id),/no in-memory deadline/)
  assert.equal(bodies.length,3)
  messages.push({role:'user',id:'runtime',source:{kind:'time-context'},content:[{type:'text',text:'runtime reminder'}]},
    {role:'user',id:'user-2',source:{kind:'user'},content:[{type:'text',text:'follow up'}]})
  ctx.emit('session/event',{id},{type:'turn/start'})
  await Promise.all([run('other'),run(id,{purpose:'title'}),run(id)])
  const active = bodies.slice(3).filter(x=>x.reasoning?.effort==='disabled')
  assert.equal(active.length,1)
  assert.deepEqual(active[0].input.slice(0,bodies[2].input.length),bodies[2].input)
  assert.equal(active[0].input.filter(i=>JSON.stringify(i).includes('The task deadline is')).length,2)
  assert.ok(bodies.slice(3).every(x=>!x.input.some(i=>i.type==='reasoning_deadline')))
  // Pressure compaction can replace the answered prefix mid-turn while retaining
  // a tool call and its unread result. Do not replay stale markers or reset time.
  const retained = await run(id)
  const deadline = JSON.stringify(bodies.at(-1).input).match(/The task deadline is ([^.]+)\./g).at(-1)
  await run(id, { messages: [
    {role:'user',id:'checkpoint',source:{kind:'compaction'},content:[{type:'text',text:'<compacted-summary>Summary</compacted-summary>'}]},
    {role:'assistant',id:'retained-call',source:{kind:'model',...selection},content:[retained]},
    {role:'tool',id:'retained-result',source:{kind:'tool',callId:retained.id},toolCallId:retained.id,isError:false,content:[{type:'text',text:'unread result'}]},
  ] })
  const compacted = bodies.at(-1).input
  const wire = JSON.stringify(compacted)
  assert.deepEqual(wire.match(/The task deadline is ([^.]+)\./g), [deadline])
  assert.match(wire, /<compacted-summary>Summary<\/compacted-summary>/)
  assert.doesNotMatch(wire, /runtime reminder|follow up/)
  assert.ok(compacted.some(x=>x.type==='function_call_output' && x.output.includes('unread result')))
  console.log('PASS: real Cordis + pi-ai, tool continuation, cross-turn prefixes, auxiliary bypass and pressure compaction')
} finally { await ctx.fiber.dispose(); assert.equal(globalThis.fetch,mock); globalThis.fetch=saved }
