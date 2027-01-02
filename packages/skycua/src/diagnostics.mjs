// Keep execution diagnostics separate from raw prompts, responses and screenshots.
export function stepDetails(request, response, decision) {
  const { width, height, data } = request.observation
  const { route, timing_ms: timing = {} } = response
  const clicks = decision.actions.filter(a => a.op === 'click').map(({ x, y, button, count }) =>
    ({ x, y, button, count, atCursor: x == null }))
  return {
    requestId: request.request_id,
    frame: { width, height, bytes: data.byteLength, history: request.history_frames.length,
      unchanged: request.context.screen_unchanged },
    routing: {
      stalled: request.routing.stall_detected, repeats: request.routing.repeat_action_count,
      sameFrames: request.routing.same_frame_count, escalations: request.routing.escalations_used,
      attempted: route.attempted?.filter?.(r => r === 'fast' || r === 'native'),
      fallback: route.fallback === true, uncertainty: route.uncertainty, entropy: route.entropy,
    },
    clicks,
    serviceMs: Object.fromEntries(['server_total', 'queue', 'preprocess', 'vision', 'prefill', 'head', 'decode', 'model_total']
      .filter(name => Number.isFinite(timing[name])).map(name => [name, timing[name]])),
  }
}

// Never log arbitrary provider error text: it may contain model output or input data.
export function failureCode(error) {
  if (/^[A-Z_][A-Z_0-9]{0,48}$/i.test(error?.code ?? '')) return error.code
  const message = error?.message ?? ''
  const status = message.match(/^SkyCUA \S+ HTTP (\d{3})$/)
  if (status) return 'http_' + status[1]
  const kind = message.match(/^SkyCUA prediction failed: ([a-z_]+)$/)
  if (kind) return kind[1]
  if (/^Unknown key:/.test(message)) return 'unsupported_key'
  if (/^Invalid computer_use/.test(message)) return 'invalid_plan'
  if (/^Display changed/.test(message)) return 'display_changed'
  if (/^No matching held mouse|^Mouse button/.test(message)) return 'mouse_state'
  if (/^Primary screen/.test(message)) return 'screen_capture'
  return error?.name === 'TimeoutError' ? 'timeout' : 'unexpected_error'
}
