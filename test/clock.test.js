import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { installClocks } from '../clock.js'

function fixture(t, actual = false) {
  const make = id => ({ id, model: { current: () => ({ provider: 'mock', model: 'astra' }) }, inbox: { nextStep: [], nextTurn: [] } })
  const a = make('a'), b = make('b')
  const agents = new Map([[a.id, a], [b.id, b]])
  const routes = new Map([[a.id, { endpoint: '1' }]])
  const listeners = {}, effects = []
  let registry
  const ctx = { agents: { list: () => agents.values(), get: id => agents.get(id) }, tools: { include: r => { registry = r } },
    effect(fn) { effects.push(fn()) }, on(name, fn) { listeners[name] = fn } }
  class Registry {
    tools = new Map(); names = new Map()
    register(tool) { this.tools.set(tool.name, tool); return () => this.tools.delete(tool.name) }
    set(agent, names) { this.names.set(agent, names) }
    get(name, agent) { if (this.names.get(agent)?.includes(name)) return this.tools.get(name) }
  }
  const sdk = actual ? createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json')) : () => ({ AgentToolRegistry: Registry, defineTool: t => t })
  installClocks(ctx, sdk, s => routes.get(s.sessionId))
  const unload = () => { while (effects.length) effects.pop()() }
  t.after(unload)
  const get = (agent, key = 'sleep') => registry.get(`clock__${key}`, agent)
  const sleep = (agent, ms, signal = new AbortController().signal) => get(agent).execute({ duration_ms: ms }, { agent, signal })
  return { a, b, routes, listeners, unload, get, sleep }
}

test('clock tools are scoped to active Persistent selections and validate the duration', async t => {
  const {a,b,get,sleep,routes,listeners} = fixture(t)
  assert.equal(get(b), undefined)
  const curr = get(a,'curr_time')
  assert.match(await curr.execute({}, {agent:a}), /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC$/)
  for (const ms of [0, -1, 1.5, '1', 43200001]) await assert.rejects(sleep(a,ms), /duration_ms/)
  assert.match(await sleep(a,1), /^elapsed; elapsed_ms=\d+; .* UTC$/)
  routes.delete(a.id)
  listeners['loader/volatile-update']()
  assert.equal(get(a), undefined)
  await assert.rejects(curr.execute({}, {agent:a}), /unavailable/)
})

test('sleep wakes only for the same inbox, including already pending input', async t => {
  const {a,b,sleep,listeners} = fixture(t)
  const pending = sleep(a,43200000)
  listeners['agent/inbox/inserted']({agent:b})
  listeners['agent/inbox/inserted']({agent:a})
  assert.match(await pending,/^new input;/)
  a.inbox.nextStep.push({})
  assert.match(await sleep(a,43200000),/^new input;/)
})

test('abort, route replacement, disposal and unloading clear outstanding waits', async t => {
  const {a,sleep,listeners,routes,unload,get} = fixture(t)
  const ctl = new AbortController()
  const first = sleep(a,43200000,ctl.signal)
  ctl.abort(new Error('stopped'))
  await assert.rejects(first,/stopped/)
  await assert.rejects(sleep(a,1,ctl.signal),/stopped/)
  const second = sleep(a,43200000)
  routes.get(a.id).endpoint = '3'
  listeners['loader/volatile-update']()
  await assert.rejects(second,/route changed/)
  const third = sleep(a,43200000)
  listeners['agent/disposed']({agent:a})
  await assert.rejects(third,/disposed/)
  assert.equal(get(a),undefined)
  listeners['agent/created']({agent:a})
  const fourth = sleep(a,43200000)
  unload()
  await assert.rejects(fourth,/unloaded/)
})

if (process.env.DSH_INSTALL_DIR && (process.versions.electron || process.env.DSH_TEST_COMPONENTS === '1')) test('installed SDK schema, per-agent registry and execution', async t => {
  const {a,b,sleep,get} = fixture(t,true)
  assert.equal(get(b),undefined)
  assert.equal(get(a).parameters.properties.duration_ms.type,'integer')
  assert.match(await sleep(a,1), / UTC$/)
  assert.match(await get(a,'curr_time').execute({}, {agent:a, signal:new AbortController().signal}), / UTC$/)
})
