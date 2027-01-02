// Translate the official ActionPlan, never native code, raw_args or model tool text.
// Desktop semantics follow SkyCUA tools/dynamic/desktop.py, with macOS key bindings.
export const capabilities = [
  'click', 'double_click', 'triple_click', 'right_click', 'middle_click', 'hover',
  'drag', 'mouse_down', 'mouse_up', 'long_press', 'scroll', 'swipe', 'type',
  'navigate_back', 'navigate_home', 'open_app', 'key', 'hotkey', 'key_down', 'key_up', 'copy', 'wait', 'screenshot', 'done', 'fail',
]

export function invalid() { throw Error('Invalid computer_use decision') }

function integer(value, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) invalid()
  return value
}

function point(pair, { width, height }) {
  if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(v => Number.isFinite(v) && v >= 0 && v <= 1)) invalid()
  return { x: Math.min(width - 1, Math.floor(pair[0] * width)), y: Math.min(height - 1, Math.floor(pair[1] * height)) }
}

function desktopActions(a, frame) {
  const pos = a.point == null ? {} : point(a.point, frame)
  const button = a.button ?? (a.kind === 'right_click' ? 'right' : a.kind === 'middle_click' ? 'middle' : 'left')
  if (!['left', 'middle', 'right'].includes(button) || a.select || (a.kind !== 'open_app' && a.app != null) || a.url != null || a.index != null) invalid()
  if ([a.clear, a.enter, a.select].some(v => v != null && typeof v !== 'boolean')) invalid()
  if ((a.clear || a.enter) && a.kind !== 'type') invalid()
  if (a.end_point != null) point(a.end_point, frame)
  if (a.text != null && (typeof a.text !== 'string' || a.text.length > 65536 || a.text.includes('\0'))) invalid()
  switch (a.kind) {
    case 'click': case 'double_click': case 'triple_click': case 'right_click': case 'middle_click':
      return [{ op: 'click', ...pos, button, count: a.kind === 'double_click' ? 2 : a.kind === 'triple_click' ? 3 : 1 }]
    case 'hover': return [{ op: 'move', ...point(a.point, frame) }]
    case 'drag': {
      const end = point(a.end_point, frame)
      return [{ op: 'drag', ...pos, button, to_x: end.x, to_y: end.y }]
    }
    case 'mouse_down': case 'mouse_up': return [{ op: a.kind, ...pos, button }]
    case 'long_press':
      return [{ op: 'mouse_down', ...pos, button }, { op: 'wait', ms: integer(a.duration_ms ?? 600, 0, 30000) },
        { op: 'mouse_up', button }]
    case 'scroll': case 'swipe': {
      if (!['up', 'down', 'left', 'right'].includes(a.direction)) invalid()
      // Host scroll deltas are pixels, positive to the right and down.
      const delta = integer(a.amount ?? 3, 0, 4096) * 60
      return [{ op: 'scroll', ...pos, dx: a.direction === 'right' ? delta : a.direction === 'left' ? -delta : 0,
        dy: a.direction === 'down' ? delta : a.direction === 'up' ? -delta : 0 }]
    }
    case 'key': case 'hotkey': case 'key_down': case 'key_up': {
      const keys = a.keys?.length ? a.keys : typeof a.key === 'string' ? a.key.split('+') : []
      if (!Array.isArray(keys) || !keys.length || keys.length > 128 ||
          !keys.every(k => typeof k === 'string' && k.length > 0 && k.length <= 1024)) invalid()
      return a.kind === 'hotkey' ? [{ op: 'hotkey', keys }] : keys.map(key => ({ op: a.kind === 'key' ? 'press' : a.kind, key }))
    }
    case 'type': {
      const ops = []
      if (a.point != null) ops.push({ op: 'click', ...pos, button: 'left', count: 1 })
      if (a.clear) ops.push({ op: 'hotkey', keys: ['Control', 'a'] })
      const text = (a.text ?? '').replace(/\r\n?/g, '\n')
      for (const [i, line] of text.split('\n').entries()) {
        if (i) ops.push({ op: 'press', key: 'enter' })
        if (line) ops.push({ op: 'text', text: line })
      }
      if (a.enter && !text.endsWith('\n')) ops.push({ op: 'press', key: 'enter' })
      if (!text && !a.enter) ops.push({ op: 'wait', ms: 500 })
      return ops
    }
    case 'open_app':
      // A literal app name only; no paths, URLs, commands or raw tool arguments.
      if (typeof a.app !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,79}$/u.test(a.app)) invalid()
      return [{ op: 'open_app', app: a.app }]
    case 'navigate_back': case 'navigate_home': return [{ op: a.kind }]
    case 'copy': return [{ op: 'copy', text: a.text ?? '' }]
    case 'screenshot': return [{ op: 'wait', ms: 0 }] // Next observation, no filesystem access.
    case 'wait': return [{ op: 'wait', ms: Math.min(30000, integer(a.duration_ms ?? 500, 0, Number.MAX_SAFE_INTEGER)) }]
    default: invalid()
  }
}

function terminal(plan) {
  if (plan.terminal == null) return null
  if (plan.terminal_message != null && typeof plan.terminal_message !== 'string') invalid()
  const text = plan.terminal_message?.trim().slice(0, 1200)
  switch (plan.terminal) {
    case 'finished': return { status: 'completed', text: text || '桌面操作已完成。' }
    case 'needs_user': return { status: 'needs_input', text: text || '请补充下一步要执行的操作。' }
    case 'infeasible':
    case 'grounding_refusal': return { status: 'blocked', text: text || '当前无法继续操作。' }
    default: invalid()
  }
}

export function translatePlan(plan, frame) {
  if (plan?.coordinate_protocol !== 'normalized_0_1' || !Array.isArray(plan.actions) ||
      plan.actions.length > 32 || (!plan.actions.length && !plan.terminal) ||
      (plan.raw_text != null && typeof plan.raw_text !== 'string')) invalid()
  const actions = []
  let operations = 0
  for (const a of plan.actions) {
    if (!a || !capabilities.includes(a.kind)) invalid()
    const repeat = integer(a.repeat ?? 1, 1, 128)
    const ops = desktopActions(a, frame)
    // Bound expansion separately: one model action can include many native events.
    if (actions.length + ops.length * repeat > 131072) invalid()
    for (let i = 0; i < repeat; i++) for (const op of ops) actions.push(op)
    operations += repeat
  }
  return { actions, operations, terminal: terminal(plan) }
}
