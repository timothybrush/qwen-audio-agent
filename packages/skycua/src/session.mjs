import { randomUUID } from 'node:crypto'
import { routing } from './routing.mjs'
import { translatePlan, invalid } from './actions.mjs'

// Accio-org/SkyCUA 41490cd: examples/predict.py and tools/evaluate_dynamic.py.
// The policy determines the route. Supply observations, not local model guesses.
const visualProfile = {
  max_images: 10, min_pixels: 65536, max_pixels: 2073600, history_max_pixels: 589824,
  far_history_max_pixels: 131072, recent_history_frames: 1,
}

export class Session {
  id = randomUUID()
  history = []
  frames = []
  slow = 0
  unchanged = 0

  constructor(task, capabilities) {
    this.task = task
    this.capabilities = capabilities
  }

  request({ data, width, height, encoding = 'png' }) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || Math.min(width, height) < 1 ||
        width * height > 16777216 || !(data instanceof Uint8Array) || !data.length ||
        !['png', 'jpeg', 'rgb'].includes(encoding) || (encoding === 'rgb' && data.length !== width * height * 3)) {
      throw Error('Invalid SkyCUA observation')
    }
    const previous = this.frames.at(-1)
    const same = !!previous && width === previous.width && height === previous.height &&
      encoding === previous.encoding && Buffer.compare(data, previous.data) === 0
    const streak = same && this.history.at(-1).accepted_route === 'fast' ? this.unchanged + 1 : 0
    return {
      version: 1, request_id: randomUUID(), episode_id: this.id, step: this.history.length,
      domain: 'desktop', mode: 'skycua_dual', task: this.task,
      observation: { data, width, height, encoding }, history: this.history.slice(),
      history_frames: this.frames.slice(), capabilities: this.capabilities,
      context: {
        slow_plan_handoff: true, preserve_thinking: false, screen_unchanged: same,
        fast_system_prompt_variant: 'compact', native_system_prompt_variant: 'full',
        visual_profile: visualProfile,
      },
      routing: routing(this.history, streak, this.slow),
    }
  }

  // A prediction is not evidence of execution. Only commit after the host
  // acknowledges the entire plan, including repeats and held input changes.
  predict(request, { route, plan }) {
    if (!['fast', 'native'].includes(route?.accepted)) invalid()
    const decision = translatePlan(plan, request.observation)
    if (this.capabilities && plan.actions.some(a => !this.capabilities.includes(a.kind))) invalid()
    const native = route.accepted === 'native' ? plan.raw_text : null
    // The server's history_events() can project a single fast action but
    // requires the original native reply for any replayable compound turn.
    if (plan.actions.length > 1 && !native && (!plan.terminal || plan.terminal === 'needs_user')) invalid()
    if (route.accepted === 'native' || route.attempted?.includes('native')) this.slow++
    return {
      ...decision,
      record: () => {
        if (request.step !== this.history.length || !decision.operations) invalid()
        this.unchanged = request.routing.same_frame_count
        this.history.push({ step: request.step, accepted_route: route.accepted, plan, native_response: native ?? null })
        this.frames.push(request.observation)
        if (this.frames.length >= visualProfile.max_images) this.frames.shift()
      },
    }
  }
}
