import { createRequire } from 'node:module'
import { join } from 'node:path'
import { endpointHash, installTransport } from './transport.js'

const root = process.env.DSH_INSTALL_DIR ?? (process.resourcesPath && join(process.resourcesPath, 'app.asar', 'dsh'))
const sdk = createRequire(root ? join(root, 'package.json') : process.argv[1] ?? import.meta.url)
const z = sdk('@deepseek-ai/schemastery')
export const name = 'responses-persistent'
import { installClocks } from './clock.js'
export const inject = ['agents', 'llm', 'settings', 'tools']
const routeFields = () => ({ provider: z.string().required(), model: z.string().required(), endpoint: z.string().required() })
export const Config = z.object({
  routes: z.array(z.object(routeFields())).default([]).volatile(),
  sessions: z.array(z.object({ ...routeFields(), sessionId: z.string().required() })).default([]).volatile(),
})

export function apply(ctx, config) {
  function selected({ sessionId, provider, model }) {
    const choice = config.sessions.get().find(x => x.sessionId === sessionId && x.provider === provider && x.model === model)
    if (!choice || !config.routes.get().some(x => x.provider === provider && x.model === model && x.endpoint === choice.endpoint)) return
    const current = ctx.agents.get(sessionId)?.model.current()
    if (current?.provider !== provider || current.model !== model) return
    const entry = ctx.llm.listConfigurableProviders().find(x => x.provider === provider)
    if (!entry) return
    const ns = ctx.settings.describe({ redactSecrets: true }).find(x => x.ns === entry.settingsNs)
    const at = obj => entry.settingsPath.reduce((p, k) => p?.[k], obj)
    const profile = at(ns?.value)
    if ((profile?.api ?? (provider === 'openai' ? 'openai-responses' : null)) !== 'openai-responses') return
    const url = profile?.baseURL ?? at(ns?.base)?.baseURL ?? entry.defaultBaseURL ?? (provider === 'openai' ? 'https://api.openai.com/v1' : '')
    if (url && endpointHash(url) === choice.endpoint) {
      try { new URL(url) } catch { return }
      return choice
    }
  }
  installClocks(ctx, sdk, selected)
  ctx.effect(() => ctx.settings.configure({ auto: false }), 'Use Responses model controls')
  installTransport(ctx, selected)
}
