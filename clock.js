const MAX_SLEEP = 43_200_000
const utc = () => new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC'
const failure = msg => new Error(`Responses Persistent: ${msg}`)

// These are ordinary local functions, never the Responses hosted clock type.
export function installClocks(ctx, sdk, selected) {
  const { defineTool } = sdk('@deepseek-ai/dsh-tools')
  const { AgentToolRegistry } = sdk('@deepseek-ai/dsh-tools/pipeline')
  const registry = new AgentToolRegistry()
  const waits = new Set()
  let stopped = false

  function route(agent) {
    if (stopped || !agent || ctx.agents.get(agent.id) !== agent) return
    const choice = agent.model.current()
    if (!choice) return
    const active = selected({ ...choice, sessionId: agent.id })
    if (active) return JSON.stringify([choice.provider, choice.model, active.endpoint])
  }
  function check({ agent, signal }) {
    signal?.throwIfAborted()
    const key = route(agent)
    if (!key) throw failure('local clock unavailable for this session or model')
    return key
  }
  function notify(agent, reason) {
    for (const w of waits) if (w.agent === agent) w.finish(reason)
  }
  async function sleep({ duration_ms: ms }, exec) {
    const key = check(exec)
    if (!Number.isInteger(ms) || ms < 1 || ms > MAX_SLEEP) throw failure('duration_ms must be an integer from 1 to 43200000')
    const { agent, signal } = exec
    const start = performance.now()
    const reason = await new Promise((resolve, reject) => {
      const onAbort = () => finish(signal.reason ?? failure('cancelled'))
      const w = { agent, key, finish }
      const timer = setTimeout(() => finish('elapsed'), ms)
      function finish(result) {
        if (!waits.delete(w)) return
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        if (result === 'elapsed' || result === 'new input') resolve(result)
        else reject(result)
      }
      waits.add(w)
      signal?.addEventListener('abort', onAbort, { once: true })
      if (agent.inbox?.nextStep?.length || agent.inbox?.nextTurn?.length) finish('new input')
    })
    if (check(exec) !== key) throw failure('clock route changed')
    return `${reason}; elapsed_ms=${Math.round(performance.now() - start)}; ${utc()}`
  }
  const output = { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] }
  const tools = [
    defineTool({ name: 'clock__curr_time', description: 'Return the current UTC time.', parameters: {}, output,
      async execute(_args, exec) { check(exec); return utc() } }),
    defineTool({ name: 'clock__sleep', description: 'Wait until the duration elapses or new input arrives. Return elapsed milliseconds and UTC time.',
      parameters: { duration_ms: { type: 'integer', required: true, description: 'Milliseconds to wait (1–43200000).' } },
      timeoutMs: MAX_SLEEP + 30_000, output, execute: sleep }),
  ]
  const names = tools.map(t => t.name)
  for (const tool of tools) ctx.effect(() => registry.register(tool), `Register ${tool.name}`)
  ctx.tools.include(registry)
  function refresh(agent) {
    if (!agent || stopped) return
    const key = route(agent)
    for (const w of waits) if (w.agent === agent && w.key !== key) w.finish(failure('clock route changed'))
    registry.set(agent, key ? names : [])
  }
  function refreshAll() {
    for (const agent of ctx.agents.list()) refresh(agent)
  }
  const on = (name, fn) => ctx.on(name, fn, { global: true })
  on('agent/created', ({ agent }) => refresh(agent))
  on('agent/inbox/claimed', ({ agent }) => refresh(agent))
  on('agent/inbox/inserted', ({ agent }) => notify(agent, 'new input'))
  on('agent/disposed', ({ agent }) => {
    notify(agent, failure('agent disposed'))
    registry.set(agent, [])
  })
  on('session/event', (session, event) => {
    if (['model/selection', 'request/header', 'agent-preset/selected'].includes(event.type)) refresh(ctx.agents.get(session.id))
  })
  on('loader/volatile-update', refreshAll)
  on('llm/adapters-updated', refreshAll)
  ctx.effect(() => () => {
    stopped = true
    for (const w of waits) w.finish(failure('clock plugin unloaded'))
  }, 'Stop local clock waits')
  refreshAll()
}
