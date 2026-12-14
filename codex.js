// Codex CLI 0.177.4 compatibility for all Responses endpoints. No hosted clock.
const hour = 3600000
const utc = ms => new Date(ms).toISOString().slice(0,19).replace('T',' ') + ' UTC'
const developer = text => ({ type: 'message', role: 'developer', content: [{ type: 'input_text', text }] })
const reminder = ms => developer(`<current_time_reminder>It is ${utc(ms)}.</current_time_reminder>`)
const result = x => ['function_call_output','custom_tool_call_output'].includes(x.type)
const mode = `Persistent mode is active for this task. Work carefully toward the requested outcome. Check assumptions, use relevant tools, verify results and adapt to evidence. Carry unfinished parts forward across tool calls. Respect the user's scope, requests to stop and all approval requirements. Finish promptly when the request is satisfied; the time budget is not a minimum. Do not schedule background automations. If blocked, explain what is needed. The model-visible deadline renews after 12 hours of active work; this does not extend external runtime limits.`

export function budget(now = Date.now()) {
  return { start: now, reminders: [] }
}

export function prepareCodex(body, state, now = Date.now()) {
  if (!Array.isArray(body.input) || body.stream !== true || body.previous_response_id || body.conversation) {
    throw new Error('Responses Persistent: expected stateless streaming input')
  }
  if (now - state.start >= 12*hour) state.start = now
  state.deadline = utc(state.start + 24*hour)
  body.reasoning = { effort: 'disabled', context: 'all_turns' }
  delete body.reasoning_effort
  delete body.truncation
  body.store = false
  body.include = [...new Set([...(body.include ?? []), 'reasoning.encrypted_content'])]
  if (body.tools) body.tools = body.tools.filter(t => t.type !== 'clock')
  const tools = new Set(body.tools?.map(t => t.name))
  const clock = tools.has('clock__curr_time') ? ' Use clock__curr_time for the current UTC time.' : ''
  const instruction = developer(`<developer_instructions>${mode}${clock}</developer_instructions>\n\nThe task deadline is ${state.deadline}.`)
  const input = body.input.filter(x => x.type !== 'configuration_update')
  // Rebuild only our developer messages. The SDK owns the original transcript,
  // including attachments and tool IDs. Anchor reminders to durable boundaries.
  const user = input.findLastIndex(i => i.role === 'user')
  const boundaries = new Map()
  if (user >= 0) boundaries.set('user', user)
  for (let i = user + 1; i < input.length; i++) {
    const item = input[i]
    if (result(item) && item.call_id) boundaries.set('tool:' + item.call_id, i)
  }
  const previous = state.reminders.at(-1)
  const anchor = [...boundaries.keys()].at(-1) ?? 'end'
  if (!previous || now - previous.at >= 1000 || !boundaries.has(previous.anchor)) {
    if (previous?.anchor === anchor) state.reminders.pop()
    state.reminders.push({ anchor, at: now })
  }
  const times = new Map(state.reminders.map(x => [x.anchor,x.at]))
  const restored = []
  if (user < 0) restored.push(instruction)
  for (const [i,item] of input.entries()) {
    if (i === user) restored.push(instruction)
    restored.push(item)
    const key = i === user ? 'user' : result(item) && item.call_id ? 'tool:' + item.call_id : null
    if (key && times.has(key)) restored.push(reminder(times.get(key)))
  }
  if (anchor === 'end') restored.push(reminder(now))
  body.input = restored
  return body
}
