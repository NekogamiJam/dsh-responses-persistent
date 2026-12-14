// Codex CLI 0.177.4 compatibility for all Responses endpoints. No hosted clock.
import { createHash } from 'node:crypto'

const hour = 3600000
const utc = ms => new Date(ms).toISOString().slice(0,19).replace('T',' ') + ' UTC'
const developer = text => ({ type: 'message', role: 'developer', content: [{ type: 'input_text', text }] })
const reminder = ms => developer(`<current_time_reminder>It is ${utc(ms)}.</current_time_reminder>`)
const mode = `Persistent mode is active for this task. Work carefully toward the requested outcome. Check assumptions, use relevant tools, verify results and adapt to evidence. Carry unfinished parts forward across tool calls. Respect the user's scope, requests to stop and all approval requirements. Finish promptly when the request is satisfied; the time budget is not a minimum. Do not schedule background automations. If blocked, explain what is needed. The model-visible deadline renews after 12 hours of active work; this does not extend external runtime limits. Only the most recent task deadline applies.`

// Keep only hashes, offsets and clock values. Never retain user messages, tool
// results, media bytes or reasoning. A DSH turn, not a wire role, starts a task.
export function budget(now = Date.now(), history = []) {
  return { start: now, marks: history, current: history.length }
}

// Rebuild the old inserts at exactly the same wire boundaries. A mismatch
// invalidates that mark and every later mark, never the active turn's budget.
function restore(input, state, out) {
  const hash = createHash('sha256')
  let kept = 0
  for (let i = 0; i <= input.length; i++) {
    if (i) {
      const item = input[i-1]
      out.push(item)
      hash.update(JSON.stringify(item)).update('\n')
    }
    while (state.marks[kept]?.end === i) {
      const mark = state.marks[kept]
      if (hash.copy().digest('hex') !== mark.digest) break
      render(mark, out)
      kept++
    }
  }
  state.marks.length = kept
  state.current = Math.min(state.current, kept)
  return hash.digest('hex')
}

function render(mark, out) {
  if (mark.deadline) {
    const clock = mark.clock ? ' Use clock__curr_time for the current UTC time.' : ''
    const intro = mark.initial ? `<developer_instructions>${mode}${clock}</developer_instructions>\n\n` : 'Updated budget. This supersedes the earlier deadline. '
    out.push(developer(`${intro}The task deadline is ${mark.deadline}.`))
  }
  out.push(reminder(mark.at))
}

export function prepareCodex(body, state, now = Date.now()) {
  if (!Array.isArray(body.input) || body.stream !== true || body.previous_response_id || body.conversation) {
    throw new Error('Responses Persistent: expected stateless streaming input')
  }
  const renewal = now - state.start >= 12*hour
  if (renewal) state.start = now
  state.deadline = utc(state.start + 24*hour)
  body.reasoning = { effort: 'disabled', context: 'all_turns' }
  delete body.reasoning_effort
  delete body.truncation
  body.store = false
  body.include = [...new Set([...(body.include ?? []), 'reasoning.encrypted_content'])]
  if (body.tools) body.tools = body.tools.filter(t => t.type !== 'clock')
  const input = body.input.filter(x => x.type !== 'configuration_update')
  const out = []
  const digest = restore(input, state, out)
  const initial = state.current === state.marks.length
  const previous = state.marks.at(-1)
  const deadlineChanged = renewal || state.marks.findLast(m => m.deadline)?.deadline !== state.deadline
  // Identical retries reuse the old timestamp. Never edit an earlier reminder.
  if (initial || deadlineChanged || (previous.end < input.length && now - previous.at >= 1000)) {
    const mark = { end: input.length, digest, at: now }
    if (initial || deadlineChanged) {
      mark.initial = initial
      mark.deadline = state.deadline
      mark.clock = !!body.tools?.some(t => t.name === 'clock__curr_time')
    }
    state.marks.push(mark)
    render(mark, out)
  }
  body.input = out
  return body
}
