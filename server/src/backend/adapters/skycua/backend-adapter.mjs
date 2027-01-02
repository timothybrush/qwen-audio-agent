import { randomUUID } from 'node:crypto'
import { AgentError } from '../../agent-error.mjs'
import { BackendEventType, backendEvent } from '../../../core/backend-events.mjs'
import { InputRequestStatus, normalizeInputRequest, resolveInputRequest } from '../../../core/work-input-request.mjs'

const failure = (message, status = 409) => new AgentError(message, { protocol: 'skycua', status })

// Only task-level messages cross the private Electron channel. The desktop
// owns the policy client, observations, action loop and native input lease.
export function createSkyCuaBackendAdapter({ port = process.parentPort } = {}) {
  const listeners = new Set()
  let active, probe, closed = false
  let runtime = { ok: false, status: 'not_started', protocol: 'skycua' }

  function send(id, op, fields) {
    port.postMessage({ type: 'skycua', id, op, ...fields })
  }
  function publish(task, type, fields) {
    const event = backendEvent(type, { taskId: task.id, ownerId: task.ownerId, ...fields })
    for (const observer of [task.onEvent, ...listeners]) {
      try { observer?.(event) } catch { /* observers cannot interrupt execution */ }
    }
  }
  function progress(task, label) {
    task.activity = { id: 'skycua', kind: 'status', status: 'running', label }
    publish(task, BackendEventType.ACTIVITY, { activity: task.activity })
  }
  function resolveInput(task, status) {
    const input = resolveInputRequest(task.input, status)
    task.input = null
    publish(task, BackendEventType.INPUT_RESOLVED, { input })
    return input
  }
  function receive({ data }) {
    if (data?.type !== 'skycua-event') return
    if (probe && data.id === probe.id && data.op === 'ready') {
      probe.resolve(data.ok === true)
      return
    }
    const task = active
    if (!task || data.id !== task.runId) return
    if (data.op === 'end') {
      task.done.resolve(data)
      return
    }
    if (task.stopping) return
    if (data.op === 'started') progress(task, '正在操作桌面')
    if (data.op === 'step') progress(task, '桌面操作 · 第 ' + (data.step + 1) + ' 步')
    if (data.op === 'question') {
      task.input = normalizeInputRequest({ id: data.inputId, prompt: data.text }, { taskId: task.id })
      publish(task, BackendEventType.INPUT_REQUESTED, { input: task.input })
    }
  }
  port?.on('message', receive)

  async function health() {
    if (closed) return runtime
    if (!port) return { ...runtime, configured: false, error: 'SkyCUA 需要 macOS 桌面版内置 Gateway' }
    if (probe) return probe.promise
    const pending = Promise.withResolvers()
    const timer = setTimeout(() => pending.resolve(false), 6000)
    probe = {
      id: randomUUID(), resolve: pending.resolve,
      promise: pending.promise.then(ok => {
        clearTimeout(timer)
        probe = null
        if (!closed) runtime = { protocol: 'skycua', ok, status: ok ? 'ready' : 'unavailable' }
        return runtime
      }),
    }
    try { send(probe.id, 'probe') } catch { pending.resolve(false) }
    return probe.promise
  }

  // Wait for the host to release input before TaskManager admits the next task.
  function stop(task) {
    if (!task.stopping) {
      task.stopping = true
      task.timeout = setTimeout(() => task.done.reject(failure('SkyCUA 未确认停止桌面操作')), 5000)
      try { send(task.runId, 'cancel') } catch (error) { task.done.reject(error) }
    }
    return task.done.promise
  }

  return {
    protocol: 'skycua', label: 'SkyCUA',
    describe() {
      return {
        enabled: true, configured: Boolean(port), protocol: this.protocol, kind: this.protocol,
        label: this.label, capabilities: {
          cancel: true, inputRequests: true, workUpdates: false, taskUpdates: 'activity',
          authorization: false, backendUi: false, delegation: false, nativeSessionHistory: false,
        },
      }
    },
    health,
    start: health,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    status(taskId, { ownerId } = {}) {
      if (!taskId) return runtime
      if (!active || active.id !== taskId || (ownerId && active.ownerId !== ownerId)) {
        return { taskId, state: 'not_found', activity: [] }
      }
      return { taskId, state: 'working', activity: [active.activity] }
    },
    async submit(work, { signal, onEvent } = {}) {
      const { id, ownerId, instruction, objective, continuity, inputParts } = work
      const goal = (instruction || objective || '').trim()
      if (!id || !ownerId || !goal) throw failure('SkyCUA requires task id, owner and input', 400)
      if (continuity === 'isolated') throw failure('SkyCUA 不接受系统后台作业')
      if (inputParts?.some(part => part.type === 'file')) throw failure('SkyCUA 仅支持桌面操作目标，不接收附件')
      if (!port || closed) throw failure('SkyCUA 需要 macOS 桌面版内置 Gateway', 503)
      if (active) throw failure('SkyCUA desktop already active')
      signal?.throwIfAborted()
      const task = { id, ownerId, onEvent, runId: randomUUID(), done: Promise.withResolvers() }
      active = task
      const abort = () => { stop(task) }
      try {
        send(task.runId, 'run', { goal })
        signal?.addEventListener('abort', abort, { once: true })
        const result = await task.done.promise
        if (task.stopping || result.status === 'cancelled') throw failure('SkyCUA 桌面操作已停止')
        if (result.status !== 'completed') throw failure(result.text || 'SkyCUA 未完成桌面操作')
        return { content: result.text || '桌面操作已完成。', artifacts: [] }
      } finally {
        clearTimeout(task.timeout)
        signal?.removeEventListener('abort', abort)
        active = null
        if (task.input) resolveInput(task, InputRequestStatus.CANCELLED)
      }
    },
    async cancel(taskId, { ownerId } = {}) {
      if (!active || active.id !== taskId) return { taskId, state: 'not_found' }
      if (ownerId && ownerId !== active.ownerId) throw failure('SkyCUA 任务不存在', 404)
      await stop(active)
      return { taskId, state: 'cancelled' }
    },
    async respondInput(taskId, inputId, { text, action = 'accept' }, { ownerId } = {}) {
      const task = active
      if (!task || task.stopping || task.id !== taskId || task.ownerId !== ownerId
          || !task.input || task.input.id !== inputId) throw failure('SkyCUA 追问已失效')
      if (action === 'decline' || action === 'cancel') {
        const resolved = resolveInput(task, action === 'decline' ? InputRequestStatus.DECLINED : InputRequestStatus.CANCELLED)
        await stop(task)
        return resolved
      }
      if (action !== 'accept' || !text?.trim()) throw failure('请提供文字回答', 400)
      send(task.runId, 'answer', { inputId, text: text.trim() })
      return resolveInput(task, InputRequestStatus.ANSWERED)
    },
    async respondAuthorization() {
      throw failure('SkyCUA 不支持任务授权请求', 501)
    },
    async close() {
      if (closed) return
      closed = true
      runtime = { protocol: 'skycua', ok: false, status: 'stopped' }
      probe?.resolve(false)
      try {
        if (active) await stop(active)
      } finally {
        listeners.clear()
        port?.off('message', receive)
      }
    },
  }
}
