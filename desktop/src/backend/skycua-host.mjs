import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { join } from 'node:path'

// The policy client and pixels stay on the desktop side of the Gateway boundary.
// Never accept a service URL or a raw mouse/keyboard command over IPC.
export function createSkyCuaHost({ endpoint, load = loadMacRuntime }) {
  let active
  async function handle(child, { id, op, goal, inputId, text }) {
    if (!child || !id) return
    const reply = (op, fields = {}) => child.postMessage({ type: 'skycua-event', id, op, ...fields })
    if (op === 'probe') {
      let ok = false
      try {
        const runtime = await load(endpoint())
        ok = (await runtime.client.ready(AbortSignal.timeout(4500)))?.ready === true
      } catch { /* unconfigured or offline */ }
      reply('ready', { ok })
      return
    }
    if (op === 'cancel' || op === 'answer') {
      if (active?.child !== child || active.id !== id) return
      if (op === 'cancel') active.controller.abort()
      else if (inputId && active.inputId === inputId && !active.controller.signal.aborted) {
        active.work.respond(text)
        active.inputId = null
      }
      return
    }
    if (op !== 'run') return
    let url
    try { url = endpoint() } catch { /* configuration may have changed */ }
    if (active || !url) {
      reply('end', { status: 'failed', text: active ? '桌面正在使用中' : 'SkyCUA 未启用或服务地址未配置' })
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    const task = { child, id, controller }
    active = task
    const stop = () => controller.abort()
    child.once('exit', stop)
    let outcome
    try {
      const { agent } = await load(url)
      signal.throwIfAborted()
      if (endpoint() !== url) throw Error('SkyCUA 桌面设置已更改')
      const runner = agent(event => {
        if (signal.aborted || active !== task) return
        if (event.type === 'started') reply('started')
        if (event.type === 'step' && !event.terminal) reply('step', { step: event.step })
        if (event.type === 'needs_user') {
          task.inputId = randomUUID()
          reply('question', { inputId: task.inputId, text: event.text })
        }
      })
      task.work = runner.run(goal, { signal })
      outcome = await task.work.result
    } catch (error) {
      outcome = signal.aborted ? { status: 'cancelled' } : {
        status: 'failed', text: error.message,
      }
    } finally {
      child.off('exit', stop)
      active = null
    }
    reply('end', { status: outcome.status, text: outcome.text })
  }
  return { handle, stop: () => active?.controller.abort() }
}

async function loadMacRuntime(url) {
  if (!url || process.platform !== 'darwin') throw Error('SkyCUA 需要 macOS 桌面端和已配置的服务地址')
  const { SkyCuaAgent, SkyCuaClient } = await import('../../../packages/skycua/src/index.mjs')
  const client = new SkyCuaClient({ endpoint: url })
  const { createMacDesktop } = await import('../../../packages/skycua/desktop/executor.mjs')
  const { app, clipboard, screen, desktopCapturer, systemPreferences } = await import('electron')
  const post = app.isPackaged
    ? createRequire(import.meta.url)(join(process.resourcesPath, 'runtime/native/skycua-input.node'))
    : undefined
  const desktop = createMacDesktop({
    clipboard, screen, desktopCapturer, systemPreferences, post, owner: app.getName(),
  })
  return { client, agent: onEvent => new SkyCuaAgent({ client, desktop, onEvent }) }
}
