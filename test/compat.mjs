// Run with DSH_INSTALL_DIR anchored inside an isolated set of published DSH components.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { runInThisContext } from 'node:vm'

const version = process.argv[2]
const host = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const { satisfies } = host('semver')
// DSH opts into prerelease matching when evaluating engines.dsh.
const admits = candidate => satisfies(candidate, manifest.engines.dsh, { includePrerelease: true })
assert.ok(admits(version), `expected the gate to admit DSH ${version}`)
for (const [candidate, expected] of [['0.2.99', false], ['0.3.0-0', true], ['0.4.99-alpha.1', true], ['0.4.99', true], ['0.5.0-0', false]]) {
  assert.equal(admits(candidate), expected, `unexpected gate result for DSH ${candidate}`)
}
const directoryPackage = '@deepseek-ai/dsh-client-ui-model-selection'
assert.equal(host(`${directoryPackage}/package.json`).version, version)
assert.equal(host('@deepseek-ai/dsh-llm-pi-ai/package.json').version, version)

const cordis = host('@deepseek-ai/cordis')
const { Context, Service } = cordis
function loadClient(file, modules) {
  let factory
  const window = { __ModuleLoader__: { load(entry) { factory = entry.factory } } }
  runInThisContext(`(window) => {\n${readFileSync(file, 'utf8')}\n}`, { filename: String(file) })(window)
  return factory(name => {
    assert.ok(Object.hasOwn(modules, name), `Unexpected client dependency: ${name}`)
    return modules[name]
  })
}
function snapshotStore(value) {
  const listeners = new Set()
  const set = next => { value = next; for (const listener of listeners) listener() }
  return { getSnapshot: () => value, set, update(change) { const next = { ...value }; change(next); set(next) },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) } }
}
const label = 'responses-persistent'
const virtual = 'dsh-responses-persistent:24h'
const selection = { provider: 'custom', model: 'alias', reasoningEffort: 'medium' }
const reasoning = { defaultEffort: 'medium', efforts: [{ id: 'medium', name: 'Medium' }, { id: 'max', name: 'Max' }] }
const groups = [{ id: 'custom', models: [{ id: 'alias', reasoning }] }]
const catalog = { store: snapshotStore({ status: 'ready', value: { default: selection, groups } }), reasoningFor: () => reasoning }
const projected = snapshotStore({ next: selection })
const mounts = []
const react = { createElement: (type, props) => ({ type, props }), useSyncExternalStore: (_subscribe, get) => get(),
  useLayoutEffect(fn) { const cleanup = fn(); if (cleanup) mounts.push(cleanup) } }
const { ModelDirectory, ModelDirectoryResolver } = loadClient(host.resolve(`${directoryPackage}/client`), {
  '@deepseek-ai/cordis': cordis, '@deepseek-ai/dsh-client-store': { createSnapshotStore: snapshotStore },
  '@deepseek-ai/dsh-client-ui-primitives/client': {}, react, 'react/jsx-runtime': {},
})
const separator = ModelDirectoryResolver.inject.includes('remote:session') ? ':' : '.'
const sent = []
const directory = new ModelDirectory(async next => {
  assert.ok(['medium', 'max'].includes(next.reasoningEffort), 'never send the synthetic effort to DSH')
  sent.push(next.reasoningEffort)
  projected.set({ next })
  return { ok: true, value: next }
}, 'compat-session', () => undefined, catalog, projected, () => true)
const plugin = loadClient(new URL('../client.js', import.meta.url), { '@deepseek-ai/cordis': cordis, react, 'react-dom': {} })
assert.ok(plugin.inject.includes(`remote${separator}settings`))
assert.ok(plugin.inject.includes(`remote${separator}llm`))
const ctx = new Context()
const slots = new Map()
const provide = (key, value) => { ctx.provide(key); ctx.set(key, value) }
const own = { ns: label, value: { routes: [], sessions: [] }, revision: 1 }
const adapter = { ns: 'mock', value: { api: 'openai-responses', baseURL: 'https://test.invalid/v1', models: [{ id: 'alias' }] } }
class Remote extends Service {
  $on() { return () => {} }
}
new Remote(ctx, 'remote')
provide(`remote${separator}settings`, {
  describe: async () => ({ ok: true, value: { writable: true, namespaces: [own, adapter] } }),
  async mutate(ns, ops, revision) {
    assert.equal(ns, own.ns)
    assert.equal(revision, own.revision++)
    for (const op of ops) own.value[op.path[0]] = op.value
    return { ok: true }
  },
})
provide(`remote${separator}llm`, {
  listConfigurableProviders: async () => ({ ok: true, value: [{ provider: 'custom', settingsNs: 'mock', settingsPath: [] }] }),
})
provide('locale', { bind: () => text => text, register: () => () => {} })
provide('slots', { inject: (_name, fn) => fn(), register: ({ name }, render) => slots.set(name, render) })
provide('modelDirectories', { directoryFor: () => directory })
try {
  await ctx.plugin(plugin)
  const { store } = slots.get('settings.models.footer')().props
  await store.refresh()
  const route = store.peek().entries[0].models[0]
  await store.save([{ route, value: true }])
  const slot = slots.get('conversation.input.left')({ sessionId: 'compat-session', directory,
    useSession: fn => fn({ running: false, subagent: null }) })
  assert.equal(slot.type(slot.props), null)
  const effort = () => directory.store.getSnapshot().current.reasoningEffort
  const ids = () => directory.store.getSnapshot().groups[0].models[0].reasoning.efforts.map(level => level.id)
  assert.deepEqual(ids(), ['medium', 'max', virtual])
  assert.ok((await directory.select({ ...selection, reasoningEffort: virtual })).ok)
  assert.equal(effort(), virtual)
  assert.deepEqual(sent, [])
  assert.equal(own.value.sessions[0].sessionId, 'compat-session')
  assert.ok((await directory.select({ ...selection, reasoningEffort: 'max' })).ok)
  assert.equal(effort(), 'max')
  assert.deepEqual(sent, ['max'])
  assert.deepEqual(own.value.sessions, [])
  console.log(`PASS ${version}: compatibility gate, Cordis client injection and native ModelDirectory selection`)
} finally {
  for (const cleanup of mounts.reverse()) cleanup()
  directory.dispose()
  await ctx.fiber.dispose()
}
