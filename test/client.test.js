import test from 'node:test'
import assert from 'node:assert/strict'
import { endpointHash } from '../transport.js'

test('native effort list, same-effort exit, different effort, refresh, session isolation and disposal', async () => {
  const slots = new Map(), cleanups = []
  const React = {createElement: (type,props)=>({type,props}), useSyncExternalStore:(sub,get)=>get(),
    useRef:current=>({current}), useLayoutEffect:fn=>{const dispose=fn(); if(dispose) cleanups.push(dispose)}}
  let plugin
  globalThis.window = {__ModuleLoader__:{load:({factory})=>{plugin=factory(name=>name==='react'?React:{})}}}
  try { await import('../client.js') } finally { delete globalThis.window }
  const own = {ns:'responses-persistent',value:{routes:[],sessions:[]},revision:1}
  const entry = {provider:'custom',settingsNs:'adapter',settingsPath:['custom']}
  const baseURL='https://mock.invalid/v1/'
  const adapter = {ns:'adapter',value:{custom:{api:'openai-responses',baseURL,models:[{id:'alias'}]}}}
  const remote = {$on:()=>()=>{},llm:{listConfigurableProviders:async()=>({ok:true,value:[entry]})},settings:{
    describe:async()=>({ok:true,value:{writable:true,namespaces:[own,adapter]}}),
    mutate:async (ns,ops,rev)=>{assert.equal(ns,own.ns);assert.equal(rev,own.revision++); for(const op of ops) own.value[op.path[0]]=op.value; return {ok:true}}}}
  plugin.apply({ remote, on:()=>()=>{},effect:fn=>cleanups.push(fn()), locale:{bind:()=>x=>x,register:()=>()=>{}},
    slots:{inject:(_,fn)=>fn(),register:({name},render)=>slots.set(name,render)} })
  assert.equal(slots.has('conversation.input.model.options'),false)
  const {store}=slots.get('settings.models.footer')().props
  await store.refresh()
  const route=store.use().entries[0].models[0]
  assert.equal(route.endpoint,endpointHash(baseURL))
  await store.save([{route,value:true}])
  const selection={provider:'custom',model:'alias',reasoningEffort:'medium'}
  const groups=[{id:'custom',models:[{id:'alias',reasoning:{efforts:[{id:'medium',name:'Medium'},{id:'max',name:'Max'}]}}]}]
  function mount(sessionId){
    let snap={current:selection,groups}
    const listeners=new Set()
    const directory={store:{getSnapshot:()=>snap,set:s=>{snap=s;for(const f of listeners)f()},subscribe:f=>{listeners.add(f);return()=>listeners.delete(f)}},
      select:async s=>{assert.ok(['medium','max'].includes(s.reasoningEffort));directory.store.set({current:s,groups});return {ok:true}}}
    const el=slots.get('conversation.input.left')({sessionId,directory,useSession:f=>f({running:false,subagent:null})})
    assert.equal(el.type(el.props),null)
    return directory
  }
  const a=mount('a'),b=mount('b')
  const rows=()=>a.store.getSnapshot().groups[0].models[0].reasoning.efforts
  assert.deepEqual(rows().map(x=>x.name),['Medium','Max','Persistent'])
  const pick={...selection,reasoningEffort:rows().at(-1).id}
  assert.ok((await a.select(pick)).ok)
  assert.deepEqual(a.store.getSnapshot().current,pick)
  assert.deepEqual(b.store.getSnapshot().current,selection)
  a.store.set({current:selection,groups})
  assert.deepEqual(a.store.getSnapshot().current,pick)
  assert.equal(rows().length,3)
  await a.select(selection)
  assert.deepEqual(own.value.sessions,[])
  await a.select(pick)
  await a.select({...selection,reasoningEffort:'max'})
  assert.equal(a.store.getSnapshot().current.reasoningEffort,'max')
  assert.deepEqual(own.value.sessions,[])
  await a.select(pick)
  for(const cleanup of cleanups.reverse()) cleanup()
  assert.equal(rows().length,2)
  assert.equal(a.store.getSnapshot().current.reasoningEffort,'max')
})
