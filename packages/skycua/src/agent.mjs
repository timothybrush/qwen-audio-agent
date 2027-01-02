import { SkyCuaClient } from './client.mjs'
import { Session } from './session.mjs'
import { failureCode, stepDetails } from './diagnostics.mjs'

const elapsed = start => Math.round(performance.now() - start)

// An injected policy may ignore AbortSignal. Only race inference, never a
// desktop effect: the lease must not be released while input is in flight.
async function predict(client, request, signal) {
  signal.throwIfAborted()
  const cancelled = Promise.withResolvers()
  const abort = () => cancelled.reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await Promise.race([client.act(request, signal), cancelled.promise])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

export class SkyCuaAgent {
  #busy = false

  constructor({ desktop, onEvent, maxSteps = 100, client, ...options }) {
    if (!desktop?.open) throw Error('Expected a desktop environment')
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 1) throw Error('Invalid step budget')
    this.desktop = desktop
    this.client = client ?? new SkyCuaClient(options)
    this.maxSteps = maxSteps
    this.onEvent = onEvent
  }

  run(instruction, { signal: parent } = {}) {
    if (this.#busy) throw Error('SkyCUA desktop already occupied')
    if (typeof instruction !== 'string' || !instruction.trim()) throw Error('Expected a text instruction')
    const session = new Session(instruction, this.desktop.capabilities)
    const controller = new AbortController()
    const cancel = () => controller.abort()
    const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal
    const trace = { stage: 'start' }
    let pending
    const emit = (type, fields) => this.onEvent?.({ type, episodeId: session.id, ...fields })
    const respond = answer => {
      if (!pending || signal.aborted || typeof answer !== 'string' || !answer.trim()) throw Error('No matching SkyCUA reply')
      pending.resolve(answer.trim())
      pending = undefined
    }
    const ask = async text => {
      signal.throwIfAborted()
      const reply = pending = Promise.withResolvers()
      const abort = () => reply.reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      try {
        emit('needs_user', { text })
        return await reply.promise
      } finally {
        pending = undefined
        signal.removeEventListener('abort', abort)
      }
    }
    this.#busy = true
    const result = Promise.resolve().then(async () => {
      try {
        signal.throwIfAborted()
        emit('started')
        return await this.#loop(session, { signal, emit, ask, trace })
      } catch (error) {
        if (signal.aborted) return { status: 'cancelled' }
        emit('failed', { ...trace, code: failureCode(error) })
        throw error
      } finally {
        this.#busy = false
      }
    }).then(outcome => {
      emit(outcome.status, { text: outcome.text, reason: outcome.reason })
      return outcome
    })
    return { id: session.id, result, cancel, respond }
  }

  async #loop(session, { signal, emit, ask, trace }) {
    let host, operations = 0
    async function release() {
      const lease = host
      host = null
      await lease?.close()
    }
    try {
      for (let step = 0; step < this.maxSteps; step++) {
        Object.assign(trace, { step, stage: 'open', requestId: undefined })
        signal.throwIfAborted()
        host ??= await this.desktop.open({ signal })
        signal.throwIfAborted()
        trace.stage = 'capture'
        const start = performance.now()
        const frame = await host.capture(signal)
        signal.throwIfAborted()
        const captureMs = elapsed(start)
        trace.stage = 'request'
        const request = session.request(frame)
        trace.requestId = request.request_id
        trace.stage = 'policy'
        const sent = performance.now()
        const response = await predict(this.client, request, signal)
        signal.throwIfAborted()
        const policyMs = elapsed(sent)
        trace.stage = 'translate'
        const decision = session.predict(request, response)
        operations += decision.operations
        if (operations > this.maxSteps * 4) return { status: 'failed', reason: 'operation_limit' }

        trace.stage = 'execute'
        const dispatch = performance.now()
        if (decision.actions.length) await host.execute(decision.actions, signal)
        const executeMs = elapsed(dispatch)
        signal.throwIfAborted()
        trace.stage = 'record'
        if (decision.operations && (!decision.terminal || decision.terminal.status === 'needs_input')) decision.record()
        emit('step', {
          ...stepDetails(request, response, decision),
          step, route: response.route.accepted, reason: response.route.reason,
          actions: response.plan.actions.map(a => a.kind), terminal: response.plan.terminal ?? null,
          timing: { captureMs, policyMs, modelMs: response.timing_ms?.model_total,
            executeMs, totalMs: elapsed(start) },
        })
        signal.throwIfAborted()
        if (!decision.terminal) continue
        const { status, text } = decision.terminal
        if (status === 'completed') return { status, text }
        if (status !== 'needs_input') return { status: 'failed', reason: response.plan.terminal, text }
        // CallUser ends the policy turn. Suspend locally without retaining
        // a desktop lease or inventing an executed action in the history.
        await release()
        const answer = await ask(text)
        session.task += '\nQuestion: ' + text + '\nUser reply: ' + answer
      }
      return { status: 'failed', reason: 'step_limit' }
    } finally {
      await release()
    }
  }
}
