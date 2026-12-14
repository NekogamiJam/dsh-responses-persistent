import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { budget, prepareCodex } from './codex.js'

const base = url => String(url ?? '').trim().split(/[?#]/, 1)[0].replace(/\/+$/, '')
export const endpointHash = url => createHash('sha256').update(base(url)).digest('hex')
const fail = message => new Error(`Responses Persistent: ${message}`)
const same = (a, b) => a && b && a.provider === b.provider && a.model === b.model && a.sessionId === b.sessionId

export function installTransport(ctx, selected) {
  const scope = new AsyncLocalStorage()
  const turns = new Map()
  const histories = new Map()
  let enabled = true
  function release(id, boundary = false) {
    const turn = turns.get(id)
    turns.delete(id)
    if (!boundary) histories.delete(id)
    else if (turn) {
      histories.delete(id)
      const marks = turn.state.marks
      if (marks.length && marks.length <= 2048) {
        histories.set(id, { route: turn.route, marks })
        if (histories.size > 32) histories.delete(histories.keys().next().value)
      }
    }
    turn?.stop.abort(fail('turn ended or selection changed'))
  }
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/end' || event.type === 'turn/start') release(session.id, true)
    if (event.type === 'model/selection') histories.delete(session.id)
  }, { global: true })
  ctx.on('agent/disposed', ({ agent }) => release(agent.id), { global: true })
  ctx.on('loader/volatile-update', () => {
    for (const [id, h] of histories) if (selected(h.route)?.endpoint !== h.route.endpoint) histories.delete(id)
    for (const [id, t] of turns) if (selected(t.route)?.endpoint !== t.route.endpoint) release(id)
  }, { global: true })

  // Only persist timing changes when the SDK accepts this attempt.
  async function* dispatch(options, route, next) {
    const id = route.sessionId
    let turn = turns.get(id)
    if (turn && (!same(turn.route, route) || route.endpoint !== turn.route.endpoint)) {
      release(id)
      throw fail('route changed during a turn; start a new turn')
    }
    if (!turn) {
      const last = options.messages.findLast(m => ['user', 'assistant', 'tool'].includes(m.role))
      if (last?.role === 'tool') throw fail('no in-memory deadline for pending tool results; start a new user turn')
      const h = histories.get(id)
      histories.delete(id)
      const history = same(h?.route, route) && h.route.endpoint === route.endpoint ? h.marks : []
      turn = { route, state: budget(Date.now(), history), stop: new AbortController() }
      turns.set(id, turn)
    }
    if (turn.busy) throw fail('concurrent requests in one session are unsupported')
    turn.busy = true
    const call = { turn, options }
    let iterator
    try {
      iterator = scope.run(call, () => next()[Symbol.asyncIterator]())
      while (true) {
        const result = await scope.run(call, () => iterator.next())
        if (call.error) throw call.error
        if (result.done) break
        const chunk = result.value
        if (!['aborted', 'error'].includes(chunk.reason?.kind)) {
          turn.stop.signal.throwIfAborted()
          if (!call.attempt && chunk.type !== 'usage') throw fail('no matching pi-ai HTTP Responses request')
          if (chunk.type === 'finish') {
            turn.state = call.attempt
          }
        }
        yield chunk
      }
    } finally {
      call.closed = true
      try { await scope.run(call, () => iterator?.return?.()) } finally { turn.busy = false }
    }
  }
  ctx.on('llm/stream', (options, next) => {
    if (!options.sessionId || options.purpose || !options.messages) return next()
    const route = selected(options)
    if (!route) {
      release(options.sessionId)
      return next()
    }
    return dispatch(options, route, next)
  }, { global: true })
  ctx.on('llm-pi-ai/request-headers', (request, _headers, next) => {
    const call = scope.getStore()
    if (call && !request.purpose && same(call.turn.route, request)) {
      if (endpointHash(request.baseURL) !== call.turn.route.endpoint) throw (call.error = fail('endpoint mismatch'))
      call.url = new URL(`${base(request.baseURL)}/responses`)
    }
    return next()
  }, { global: true })

  ctx.effect(() => {
    const previous = globalThis.fetch
    async function persistentFetch(input, init) {
      const call = enabled && scope.getStore()
      if (!call?.url || call.closed) return previous(input, init)
      const req = input instanceof Request ? input : undefined
      const url = new URL(req?.url ?? input)
      if ((init?.method ?? req?.method)?.toUpperCase() !== 'POST' || url.origin !== call.url.origin || url.pathname !== call.url.pathname) return previous(input, init)
      const { turn } = call
      let headers, body
      try {
        const raw = init?.body ?? await req?.clone().text()
        if (typeof raw !== 'string') throw fail('expected a JSON request')
        body = JSON.parse(raw)
        if (body.model !== turn.route.model || selected(turn.route)?.endpoint !== turn.route.endpoint) throw fail('model or endpoint changed')
        turn.stop.signal.throwIfAborted()
        const attempt = structuredClone(turn.state)
        prepareCodex(body, attempt)
        call.attempt = attempt
        headers = new Headers(init?.headers ?? req?.headers)
        headers.delete('content-length')
      } catch (error) { call.error = error; throw error }
      const signal = AbortSignal.any([turn.stop.signal, init?.signal ?? req?.signal, call.options.signal].filter(Boolean))
      return previous(input, { ...init, signal, headers, body: JSON.stringify(body), redirect: 'error' })
    }
    globalThis.fetch = persistentFetch
    return () => {
      enabled = false
      for (const id of turns.keys()) release(id)
      if (globalThis.fetch === persistentFetch) globalThis.fetch = previous
      histories.clear()
      scope.disable()
    }
  }, 'Scope Persistent to selected Responses streams')
}
