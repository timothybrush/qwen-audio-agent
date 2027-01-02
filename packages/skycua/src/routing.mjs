// Adapted from Accio-org/SkyCUA tools/evaluate_dynamic.py (41490cd, Apache-2.0).
// Compare the canonical AtomicAction fields, not annotations or raw tool arguments.
import { isDeepStrictEqual } from 'node:util'

function canonical({ raw_args: _raw, ...action }) {
  return {
    point: null, end_point: null, text: null, key: null, keys: [], direction: null,
    amount: null, repeat: 1, duration_ms: null, enter: false, clear: false, select: false,
    app: null, url: null, index: null, button: null, ...action,
  }
}

function equivalent(left, right) {
  if (left.length === 1 && right.length === 1) {
    const [a] = left, [b] = right
    if (a.kind === b.kind && a.kind.endsWith('click') && a.point && b.point) {
      return (a.button ?? null) === (b.button ?? null)
        && a.point.every((v, i) => Math.abs(v - b.point[i]) <= 0.025)
    }
  }
  return isDeepStrictEqual(left.map(canonical), right.map(canonical))
}

export function routing(history, unchanged, slow) {
  const recent = []
  for (let i = history.length - 1; i >= 0 && history[i].accepted_route === 'fast'; i--) {
    recent.push(history[i].plan.actions)
  }
  let repeats = 0
  while (repeats + 1 < recent.length && equivalent(recent[repeats], recent[repeats + 1])) repeats++
  if (recent.length >= 4 && equivalent(recent[0], recent[2]) && equivalent(recent[1], recent[3])) {
    repeats = Math.max(repeats, 1)
  }
  const count = Math.max(unchanged, repeats)
  return {
    escalations_used: slow, verify_before_finish: true, stall_detected: count > 0,
    stall_count: count, same_frame_count: unchanged, repeat_action_count: repeats,
  }
}
