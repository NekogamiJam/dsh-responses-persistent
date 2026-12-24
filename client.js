window.__ModuleLoader__.load({
  id: 'dsh-responses-persistent',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    // Cordis 4.2.1 uses dotted associated keys. On newer Cordis, ask the
    // runtime for its canonical spelling without changing ctx.remote.* access.
    const serviceKey = require('@deepseek-ai/cordis').normalizeServiceName ?? (key => key)
    const h = React.createElement
    const ns = 'responses-persistent'
    const protocol = 'openai-responses'
    const copy = {
      zh: {
        add: '添加 Persistent', remove: '移除 Persistent',
        failedSave: 'Persistent 未能确认保存，请重新展开模型检查。',
        selectionFailed: '无法切换 Persistent，请等待本轮结束并检查模型设置。', fixed: '固定时限 24 小时，不是推理强度。',
      },
      en: {
        add: 'Add Persistent', remove: 'Remove Persistent',
        failedSave: 'Could not confirm the save. Reopen the model to check Persistent.',
        selectionFailed: 'Cannot switch Persistent. Wait until the turn ends and check model settings.', fixed: 'Fixed 24-hour deadline, not a reasoning effort.',
      },
    }
    const normalize = url => String(url ?? '').trim().split(/[?#]/, 1)[0].replace(/\/+$/, '')
    const matches = (a, b) => a.provider === b.provider && a.model === b.model && a.endpoint === b.endpoint
    const enabled = (view, route) => view.routes.some(r => matches(r, route))
    const button = { font: 'inherit', color: 'inherit', background: 'transparent', padding: '5px 10px',
      border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 9, cursor: 'pointer' }
    const subtle = { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' }

    async function digest(url) {
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url))
      return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
    }

    // Keep only routing metadata; never put the provider document or URL in plugin settings.
    async function read(remote) {
      const [response, directory] = await Promise.all([remote.settings.describe(), remote.llm.listConfigurableProviders()])
      if (!response.ok || !directory.ok) throw new Error('Persistent: directory unavailable')
      const views = new Map(response.value.namespaces.map(v => [v.ns, v]))
      const own = views.get(ns)
      if (!own) throw new Error('Persistent: settings unavailable')
      const routes = own.value?.routes ?? []
      const sessions = own.value?.sessions ?? []
      if (!Array.isArray(routes) || !Array.isArray(sessions)) throw new Error('Persistent: invalid settings')
      const entries = await Promise.all(directory.value.map(async entry => {
        const view = views.get(entry.settingsNs)
        const at = obj => entry.settingsPath.reduce((v, key) => v?.[key], obj)
        const profile = at(view?.value)
        const openai = entry.provider === 'openai'
        if (!profile || (profile.api ?? (openai ? protocol : null)) !== protocol) return
        const base = at(view?.base)?.baseURL ?? entry.defaultBaseURL ?? (openai ? 'https://api.openai.com/v1' : '')
        const url = normalize(profile.baseURL ?? base)
        if (!url || !Array.isArray(profile.models)) return
        const endpoint = await digest(url)
        const { provider, displayName } = entry
        const models = profile.models.filter(m => m?.id).map(m => ({ provider, model: m.id, endpoint }))
        return { provider, displayName, models, url, base }
      }))
      return { routes, sessions, entries: entries.filter(e => e?.models.length), revision: own.revision, writable: response.value.writable }
    }

    function createStore(remote) {
      let snapshot = null
      let epoch = 0
      let stopped = false
      const subscribers = new Set()
      const notify = () => { for (const fn of subscribers) fn() }
      const refresh = async () => {
        const ticket = ++epoch
        const next = await read(remote).catch(() => ({ failed: true }))
        if (stopped || ticket !== epoch) return
        snapshot = next
        notify()
      }
      const subscribe = fn => {
        subscribers.add(fn)
        if (subscribers.size === 1) void refresh()
        return () => subscribers.delete(fn)
      }
      async function change(changes, sessionId) {
        const current = await read(remote)
        if (!current.writable || stopped) throw new Error('Persistent: read only')
        let { routes, sessions } = current
        for (const { route, value } of changes) {
          if (!current.entries.some(e => e.models.some(r => matches(r, route)))) throw new Error('Persistent: route changed')
          if (sessionId !== undefined) {
            if (!sessionId || !enabled(current, route)) throw new Error('Persistent: unavailable')
            sessions = sessions.filter(s => s.sessionId !== sessionId)
            if (value) sessions.push({ ...route, sessionId })
          } else {
            routes = routes.filter(r => !matches(r, route))
            if (value) routes.push(route)
            else sessions = sessions.filter(s => !matches(s, route))
          }
        }
        const ops = []
        if (routes !== current.routes) ops.push({ op: 'set', path: ['routes'], value: routes })
        if (sessions !== current.sessions) ops.push({ op: 'set', path: ['sessions'], value: sessions })
        const result = await remote.settings.mutate(ns, ops, current.revision)
        if (!result.ok) throw new Error('Persistent: save failed')
      }
      return {
        peek: () => snapshot, use: () => React.useSyncExternalStore(subscribe, () => snapshot), refresh,
        save: (changes, sessionId) => change(changes, sessionId).finally(refresh),
        stop() { stopped = true; subscribers.clear(); snapshot = null },
      }
    }

    // The provider-card slot is keyed, not additive. Stay in an independent list slot
    // and only portal into a positively identified, saved native model editor.
    function useEditors(anchor, view, native, commit, warn) {
      const [rows, setRows] = React.useState([])
      const [drafts, setDrafts] = React.useState(new Map())
      const latest = React.useRef()
      latest.current = { view, commit, warn, drafts }
      React.useEffect(() => {
        let section = anchor.current?.parentElement
        for (let depth = 0; section && depth < 4 && !section.querySelector(':scope > ul'); depth++) section = section.parentElement
        const list = section?.querySelector(':scope > ul')
        if (!list) return
        let editor
        let pending
        let timer
        const reset = () => { clearTimeout(timer); pending = undefined }
        const field = (el, label) => Array.from(el.querySelectorAll('[aria-label]')).find(n => n.getAttribute('aria-label') === native(label))
        const find = () => {
          const found = []
          let current
          const entries = latest.current.view?.entries ?? []
          for (const card of list.children) {
            const identity = card.querySelector(':scope > div:first-child > span:first-child')
            if (!identity) continue
            const candidates = entries.filter(e => identity.children[0]?.textContent === e.displayName &&
              (e.provider === e.displayName || identity.children[1]?.textContent === e.provider))
            if (candidates.length !== 1) continue
            const entry = candidates[0]
            const api = field(card, 'customApi')
            const base = field(card, 'baseUrl')
            if ((api && api.value !== protocol) || (base && normalize(base.value || entry.base) !== entry.url)) continue
            const apply = Array.from(card.querySelectorAll('button')).find(b => [native('apply'), native('applying')].includes(b.textContent.trim()))
            if (!apply) continue
            current = { card, entry, apply, off: new Map() }
            for (const row of card.querySelectorAll('[data-row-key]')) {
              const id = Array.from(row.querySelectorAll('input[type="text"]')).find(n => n.getAttribute('aria-label')?.startsWith(`${native('modelId')} `))
              const route = entry.models.find(m => m.model === id?.value.trim())
              const add = Array.from(row.querySelectorAll('button')).find(b => b.textContent.trim() === native('modelReasoningAdd'))
              const group = Array.from(row.querySelectorAll('[role="group"]')).find(g => field(g, 'modelReasoningHelp'))
              if (route && group && !add && group.querySelector('[aria-checked="false"]')) current.off.set(row.dataset.rowKey, route)
              if (route && add) found.push({ target: add.parentElement, route, key: row.dataset.rowKey, disabled: id.disabled })
            }
          }
          if (editor?.apply !== current?.apply) setDrafts(new Map())
          editor = current
          setRows(prev => prev.length === found.length && found.every((r, i) => r.target === prev[i].target &&
            r.key === prev[i].key && r.disabled === prev[i].disabled && matches(r.route, prev[i].route)) ? prev : found)
        }
        const click = event => {
          if (!editor || !editor.card.contains(event.target)) return
          const { apply, entry } = editor
          const clicked = event.target.closest('button')
          if (clicked?.textContent.trim() === native('cancel')) { reset(); setDrafts(new Map()); return }
          if (clicked !== apply || apply.disabled) return
          reset()
          const edits = new Map(latest.current.drafts)
          for (const [key, route] of editor.off) {
            if (enabled(latest.current.view, route)) edits.set(key, { route, value: false })
            else edits.delete(key)
          }
          const changes = [...edits.values()].filter(d => entry.models.some(m => matches(m, d.route)))
          if (!changes.length) return
          const label = entry.provider === entry.displayName ? entry.provider : `${entry.displayName} (${entry.provider})`
          pending = { apply, changes, previous: list.previousElementSibling,
            expected: native('savedProvider').replace('{provider}', () => label) }
          timer = setTimeout(() => { if (pending && !list.contains(apply)) latest.current.warn(); reset() }, 30000)
        }
        const observer = new MutationObserver(() => {
          const notice = list.previousElementSibling
          if (pending && !list.contains(pending.apply) && notice !== pending.previous && notice?.matches('p[role="status"][aria-live="polite"]')) {
            const task = pending
            reset()
            if (notice.textContent === task.expected) latest.current.commit(task.changes)
            else latest.current.warn()
          }
          find()
        })
        observer.observe(section, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'aria-expanded', 'value'] })
        list.addEventListener('click', click, true)
        list.addEventListener('input', find)
        list.addEventListener('change', find)
        find()
        return () => {
          reset(); observer.disconnect()
          list.removeEventListener('click', click, true)
          list.removeEventListener('input', find)
          list.removeEventListener('change', find)
        }
      }, [anchor, native, !!view?.entries])
      return { rows, drafts, setDrafts }
    }

    function Settings({ store, t, native }) {
      const view = store.use()
      const anchor = React.useRef(null)
      const [status, setStatus] = React.useState('')
      const commit = async changes => {
        setStatus('saving')
        try { await store.save(changes); setStatus('saved') } catch { setStatus('failedSave') }
      }
      const { rows, drafts, setDrafts } = useEditors(anchor, view, native, commit, () => setStatus('failedSave'))
      const disabled = !view?.writable || status === 'saving'
      return h('div', { ref: anchor, style: { display: 'contents' } },
        status === 'failedSave' && h('p', { role: 'alert', style: subtle }, t(status)),
        rows.length > 0 && h('style', null, `
          [data-row-key] div:has(> [data-persistent-action]) { flex-flow: row wrap; }
          [data-row-key] div:has(> [data-persistent-action]) > :not(button) { flex: 0 0 100%; min-width: 0; }
          [data-row-key] div:has(> [data-persistent-action]) > button { order: 1; }
        `),
        view?.entries && rows.map(({ route, target, key, disabled: locked }) => {
          const draft = drafts.get(key)
          const checked = draft && matches(route, draft.route) ? draft.value : enabled(view, route)
          const add = target.querySelector(':scope > button:not([data-persistent-action])')
          if (!add) return null
          const sample = target.querySelector(':scope > div > select')?.parentElement
          const input = sample?.querySelector('input')
          const remove = sample?.querySelector('button')
          const toggle = () => setDrafts(old => {
            const next = new Map(old)
            if (checked !== enabled(view, route)) next.delete(key)
            else next.set(key, { route, value: !checked })
            return next
          })
          const icon = (source, fallback) => {
            const svg = source?.querySelector('svg')
            return svg ? h('span', { 'aria-hidden': true, style: { display: 'contents' }, ref: el => {
              if (el && !el.firstChild) el.append(svg.cloneNode(true))
            } }) : fallback
          }
          const props = { type: 'button', disabled: disabled || locked, onClick: toggle }
          return createPortal(checked
            ? h('div', { 'data-persistent-action': '', className: sample?.className, title: t('fixed'),
                style: sample ? undefined : { display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 6 } },
              h('input', { readOnly: true, className: input?.className, value: 'Persistent', 'aria-label': 'Persistent', style: { minWidth: 0, fontFamily: 'inherit' } }),
              h('input', { disabled: true, readOnly: true, className: input?.className, value: '24h', 'aria-label': t('fixed'), style: { minWidth: 0 } }),
              h('button', { ...props, className: remove?.className ?? add.className, title: t('remove'), 'aria-label': t('remove') }, icon(remove, '×')))
            : h('button', { ...props, 'data-persistent-action': '', className: add.className }, icon(add, '+'), t('add')), target, key)
        }))
    }

    // ModelSelect derives the trigger, keyboard navigation and radio rows from this
    // session's directory. Keep the synthetic ID out of the Host's effort enum.
    const virtual = 'dsh-responses-persistent:24h'
    function attach(directory, sessionId, state) {
      const source = directory.store
      const original = directory.select
      let live = true, busy = false, writing = false
      let lastGroups, nativeGroups, nativeCurrent
      function lookup(current) {
        const view = state.view
        const route = view?.entries?.find(e => e.provider === current?.provider)?.models.find(m => m.model === current.model)
        if (!route || !enabled(view, route)) return {}
        return { route, active: view.sessions.some(s => s.sessionId === sessionId && matches(s, route)) }
      }
      function sync(force = false) {
        if (writing) return
        const snap = source.getSnapshot()
        const current = snap.current?.reasoningEffort === virtual ? nativeCurrent : snap.current
        const groups = snap.groups === lastGroups ? nativeGroups : snap.groups
        if (!force && snap.groups === lastGroups && (snap.current === nativeCurrent || snap.current?.reasoningEffort === virtual)) return
        nativeCurrent = current
        nativeGroups = groups
        const { route, active } = live ? lookup(current) : {}
        let offered = false
        const expanded = route ? groups.map(g => g.id !== route.provider ? g : { ...g, models: g.models.map(m => {
          if (m.id !== route.model || !m.reasoning) return m
          offered = true
          return { ...m, reasoning: { ...m.reasoning, efforts: [...m.reasoning.efforts, { id: virtual, name: 'Persistent' }] } }
        }) }) : groups
        lastGroups = offered ? expanded : undefined
        const selected = offered && active ? { ...current, reasoningEffort: virtual } : current
        if (snap.groups === (offered ? expanded : groups) && selected === snap.current) return
        writing = true
        try { source.set({ ...snap, groups: offered ? expanded : groups, current: selected }) }
        finally { writing = false }
      }
      const reject = () => ({ ok: false, error: { code: 'persistent/selection', message: state.t('selectionFailed') } })
      async function select(choice) {
        const picking = choice.reasoningEffort === virtual
        const { route, active } = lookup(choice)
        if (!live || busy) return reject()
        if (!picking && !active) return original.call(directory, choice)
        if (!route || !state.view.writable || state.locked) return reject()
        if (picking && (nativeCurrent?.provider !== choice.provider || nativeCurrent.model !== choice.model)) return reject()
        busy = true
        try {
          if (!picking && (nativeCurrent?.provider !== choice.provider || nativeCurrent.model !== choice.model || nativeCurrent.reasoningEffort !== choice.reasoningEffort)) {
            const result = await original.call(directory, choice)
            if (!result.ok || !live) return result
          }
          await state.store.save([{ route, value: picking }], sessionId)
          if (live) { state.view = state.store.peek(); sync(true) }
          return { ok: true, value: undefined }
        } catch { return reject() } finally { busy = false }
      }
      directory.select = select
      const unsubscribe = source.subscribe(() => sync())
      sync(true)
      return { refresh: () => sync(true), dispose() {
        live = false
        unsubscribe()
        if (directory.select === select) directory.select = original
        sync(true)
      } }
    }

    const bindings = new WeakMap()
    function Selection({ store, sessionId, directory, useSession, t }) {
      const view = store.use()
      const locked = useSession(s => s.running)
      const child = useSession(s => s.subagent !== null)
      React.useLayoutEffect(() => {
        if (child) return
        let state = bindings.get(directory)
        if (!state) {
          state = { store, view, locked, t, refs: 0 }
          state.binding = attach(directory, sessionId, state)
          bindings.set(directory, state)
        }
        state.refs++
        return () => {
          if (--state.refs === 0) {
            bindings.delete(directory)
            state.binding.dispose()
          }
        }
      }, [directory, sessionId, store, child])
      React.useLayoutEffect(() => {
        const state = bindings.get(directory)
        if (!state || child) return
        const changed = state.view !== view
        Object.assign(state, { view, locked, t })
        if (changed) state.binding.refresh()
      }, [view, locked, t, directory, child])
      return null
    }

    return {
      inject: ['slots', 'locale', 'remote', serviceKey('remote.settings'), serviceKey('remote.llm'), 'modelDirectories'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(ns, copy), 'Persistent translations')
        const t = ctx.locale.bind(ns)
        const native = ctx.locale.bind('settings.models')
        const store = createStore(ctx.remote)
        ctx.effect(() => {
          const disposers = [ctx.remote.$on('settings/document-updated', store.refresh),
            ctx.remote.$on('llm/adapters-updated', store.refresh), ctx.on('connection/reset', store.refresh)]
          return () => { store.stop(); for (const dispose of disposers) dispose() }
        }, 'Persistent settings invalidation')
        const footer = 'settings.models.footer'
        ctx.slots.inject(footer, () => ctx.slots.register({ name: footer, id: ns, locale: ns },
          () => h(Settings, { store, t, native })))
        const name = 'conversation.input.left'
        ctx.slots.inject(name, () => ctx.slots.register({ name, id: ns, locale: ns,
          inject: sessionId => ({ directory: ctx.modelDirectories.directoryFor(sessionId) }),
        }, props => h(Selection, { ...props, key: props.sessionId, store, t })))
      },
    }
  },
})
