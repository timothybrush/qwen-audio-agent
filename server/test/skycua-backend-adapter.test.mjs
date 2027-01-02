import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate as tick } from 'node:timers/promises'
import { createSkyCuaHost } from '../../desktop/src/backend/skycua-host.mjs'
import { SkyCuaAgent } from '../../packages/skycua/src/index.mjs'
import { backendDefinition } from '../../shared/backend/catalog.mjs'
import { createAgentClient } from '../src/backend/adapters/agent-client.mjs'
import { BackendWorkRuntime, verifyBackendAdapterConformance } from '../src/backend/backend-adapter-sdk.mjs'
import { TaskManager } from '../src/task/task-manager.mjs'
import { TaskOperations } from '../src/orchestration/task-operations.mjs'
import { AgentTaskRuntime } from '../src/frontend/tools/agent-task-runtime.mjs'
import { frontendTools, buildFrontendInstructions } from '../src/frontend/frontend-tools.mjs'

const finish = { terminal: 'finished', terminal_message: '完成' }
const ask = { terminal: 'needs_user', terminal_message: '哪一个？' }
const click = { actions: [{ kind: 'click', point: [0.5, 0.5] }] }
const user = { ownerId: 'owner', sessionId: 'main' }
const work = { id: 'a', ownerId: user.ownerId, instruction: '打开浏览器' }

// Real tool handler, TaskManager, BackendPort and SkyCUA loop, with only
// Electron IPC, OS input and the remote policy replaced by local doubles.
function fixture(plans, { loading, execute, endpoint = () => 'http://local' } = {}) {
  const wire = [], requests = [], calls = [], receipts = []
  const port = new EventEmitter()
  const child = new EventEmitter()
  const started = Promise.withResolvers()
  const client = {
    ready: async () => ({ ready: true }),
    async act(request) {
      requests.push(request)
      started.resolve()
      const plan = await plans.shift()
      return { route: { accepted: 'fast' }, plan: { coordinate_protocol: 'normalized_0_1', actions: [], ...plan } }
    },
  }
  const desktop = {
    open() {
      calls.push('open')
      return {
        capture: () => ({ width: 400, height: 300, data: Buffer.from('private-screen') }),
        execute(actions, signal) {
          calls.push('execute')
          return execute?.(actions, signal)
        },
        close() { calls.push('release') },
      }
    },
  }
  const host = createSkyCuaHost({
    endpoint,
    load: async () => {
      if (loading) await loading
      return { client, agent: onEvent => new SkyCuaAgent({ desktop, client, onEvent }) }
    },
  })
  child.postMessage = data => {
    wire.push(data)
    queueMicrotask(() => port.emit('message', { data }))
  }
  port.postMessage = data => {
    wire.push(data)
    queueMicrotask(() => host.handle(child, data))
  }
  const backend = createAgentClient({ protocol: 'skycua', parentPort: port })
  const taskManager = new TaskManager({ maxConcurrent: backendDefinition('skycua').maxConcurrent })
  const backendRuntime = new BackendWorkRuntime({ backend })
  const taskOperations = new TaskOperations({
    taskManager, backendRuntime, respondInput: (...args) => backend.respondInput(...args),
    conversationSnapshot: () => [{ text: 'private-conversation' }],
  })
  const tools = new AgentTaskRuntime({
    ...user, taskOperations, spawnResponseByTurn: new Map(), cancelResponseByTurn: new Map(),
    cancelAgentTask: (...args) => tools.cancelAgentTask(...args), transcripts: { parts: () => [] },
    createWork: input => tools.createWork(input),
    sendOutput: (_, receipt) => receipts.push(receipt),
    beginDeferredToolResponse() {}, completeDeferredToolResponse() {},
  })
  async function spawn(turnId, objective) {
    await tools.executeSpawnThinkingToolCall({
      turnId, callId: turnId, args: { objective }, callContext: { responseId: turnId }, event: {},
    })
    return receipts.at(-1)
  }
  return { backend, taskManager, taskOperations, host, tools, spawn, port, child,
    calls, wire, requests, receipts, started: started.promise }
}

test('SkyCUA satisfies the shared BackendPort contract', () => verifyBackendAdapterConformance({
  createFixture({ hold }) {
    const h = fixture(hold ? [new Promise(() => {})] : [finish, finish])
    return { ...h, work, nextWork: { ...work, id: 'b' } }
  },
}))

test('only the spawn_thinking description changes, no provider or desktop prompt required', () => {
  const { spawnThinkingDescription } = backendDefinition('skycua')
  const context = { frontend: { spawnThinkingDescription, backendConfigured: true } }
  const normal = { frontend: { backendConfigured: true } }
  const tools = frontendTools(context)
  const index = tools.findIndex(tool => tool.function.name === 'spawn_thinking')
  assert.match(tools[index].function.description, /主屏幕/)
  const expected = structuredClone(frontendTools(normal))
  expected[index].function.description = spawnThinkingDescription
  assert.deepEqual(tools, expected)
  assert.equal(buildFrontendInstructions(context), buildFrontendInstructions(normal))
})

test('spawn receipts are immediate; only a matching answer resumes the same episode before the queue drains', async t => {
  const h = fixture([click, ask, finish, finish])
  t.after(() => h.backend.close())
  const first = await h.spawn('1', '打开浏览器')
  assert.equal(first.status, 'accepted')
  const a = first.task_id
  const duplicate = await h.spawn('1', '打开浏览器')
  assert.equal(duplicate.task_id, a)
  assert.equal(duplicate.status, 'duplicate')
  const { task_id: b } = await h.spawn('2', '打开设置')
  await tick()
  const task = h.taskOperations.get(a, user)
  assert.equal(task.status, 'running')
  assert.equal(h.taskOperations.get(b, user).status, 'queued')
  assert.deepEqual(h.calls, ['open', 'execute', 'release'])
  assert.equal(task.inputRequest.prompt, '哪一个？')
  const id = task.inputRequest.id
  assert.equal(h.requests[0].task, '打开浏览器')
  assert.match(task.activity.at(-1).label, /第 1 步/)
  assert.throws(() => h.taskOperations.update({ taskId: a, instruction: '改目标' }, user), /不支持/)
  await assert.rejects(h.backend.respondInput(a, id, { text: '1' }, { ownerId: 'other' }))
  await assert.rejects(h.backend.respondInput(a, 'stale', { text: '1' }, user))
  await h.tools.executeUpdateToolCall({ callId: '3', turnId: '3',
    args: { task_id: a, input_request_id: id, instruction: 'Safari' }, event: {} })
  assert.equal(h.receipts.at(-1).status, 'accepted')
  await h.taskManager.wait(a)
  await h.taskManager.wait(b)
  assert.equal(h.taskOperations.get(a, user).result, '完成')
  assert.equal(h.taskOperations.get(a, user).inputRequest, null)
  assert.equal(h.taskOperations.get(b, user).status, 'completed')
  assert.equal(h.requests[2].episode_id, h.requests[0].episode_id)
  assert.match(h.requests[2].task, /User reply: Safari/)
  assert.notEqual(h.requests[3].episode_id, h.requests[0].episode_id)
  assert.equal(h.requests[3].task, '打开设置')
  assert.doesNotMatch(JSON.stringify(h.wire), /private-|observation|screenshot|history|episode_id/)
  assert.equal(h.child.listenerCount('exit'), 0)
})

test('cancellation holds scheduler capacity through native release', async t => {
  const barrier = Promise.withResolvers()
  const h = fixture([click, finish], { execute: () => barrier.promise })
  t.after(() => h.backend.close())
  const { task_id: a } = await h.spawn('1', 'A')
  const { task_id: b } = await h.spawn('2', 'B')
  await tick()
  const cancelled = h.taskOperations.cancel(a, user)
  await tick()
  assert.equal(h.taskOperations.get(b, user).status, 'queued')
  assert.deepEqual(h.calls, ['open', 'execute'])
  barrier.resolve()
  assert.equal((await cancelled).status, 'cancelled')
  await h.taskManager.wait(b)
  assert.deepEqual(h.calls, ['open', 'execute', 'release', 'open', 'release'])
  assert.equal(h.taskOperations.get(b, user).status, 'completed')
})

test('stopping a task drops late decisions and releases pending questions', async () => {
  for (const mode of ['cancel', 'exit', 'stop', 'question', 'close']) {
    const late = Promise.withResolvers()
    const h = fixture([mode === 'question' ? ask : late.promise])
    const result = assert.rejects(h.backend.submit(work), /停止/)
    await tick()
    if (mode === 'exit') h.child.emit('exit')
    else if (mode === 'stop') h.host.stop()
    else if (mode === 'close') await h.backend.close()
    else await h.backend.cancel(work.id, user)
    await result
    late.resolve(click)
    await tick()
    assert.deepEqual(h.calls, ['open', 'release'])
    await h.backend.close()
    assert.equal(h.port.listenerCount('message'), 0)
  }
})

test('each task runs directly without an authorization step', async t => {
  const h = fixture([click, finish, click, finish])
  t.after(() => h.backend.close())
  for (const id of ['first', 'second']) {
    const { task_id } = await h.spawn(id, '打开计算器')
    const task = await h.taskManager.wait(task_id)
    assert.equal(task.status, 'completed')
    assert.doesNotMatch(JSON.stringify(task.activity), /授权|等待在本机确认/)
  }
  assert.deepEqual(h.calls, ['open', 'execute', 'release', 'open', 'execute', 'release'])
  assert.equal(h.backend.describe().capabilities.authorization, false)
})

test('no control on inactive host, attachments or isolated system jobs', async () => {
  const h = fixture([finish], { endpoint: () => '' })
  await assert.rejects(h.backend.submit(work), /未启用/)
  await assert.rejects(h.backend.submit({ ...work, continuity: 'isolated' }), /系统/)
  await assert.rejects(h.backend.submit({ ...work, inputParts: [{ type: 'file' }] }), /附件/)
  await assert.rejects(h.backend.respondAuthorization(), /不支持任务授权/)
  assert.deepEqual(h.calls, [])
  await h.backend.close()
  const client = createAgentClient({ protocol: 'skycua' })
  assert.equal((await client.health()).ok, false)
  await assert.rejects(client.submit(work), /内置 Gateway/)
  await client.close()
})

test('cancelling while the desktop runtime loads prevents late execution', async t => {
  const loading = Promise.withResolvers()
  const h = fixture([finish], { loading: loading.promise })
  t.after(() => h.backend.close())
  const { task_id: id } = await h.spawn('1', '打开文件')
  await tick()
  assert.deepEqual(h.calls, [])
  const cancellation = h.taskOperations.cancel(id, user)
  await tick()
  loading.resolve()
  assert.equal((await cancellation).status, 'cancelled')
  await tick()
  assert.deepEqual(h.calls, [])
})

test('the standard frontend cancel tool stops SkyCUA and lets the next task run', async t => {
  const h = fixture([new Promise(() => {}), finish])
  t.after(() => h.backend.close())
  const { task_id: a } = await h.spawn('1', 'A')
  const { task_id: b } = await h.spawn('2', 'B')
  await h.started
  await h.tools.executeCancelToolCall({
    callId: '3', turnId: '3', args: { task_id: a }, callContext: { responseId: '3' }, event: {},
  })
  assert.equal(h.receipts.at(-1).status, 'cancelled')
  assert.equal(h.receipts.at(-1).task_id, a)
  const task = await h.taskManager.wait(a)
  assert.equal(task.status, 'cancelled')
  assert.equal(task.error, null)
  assert.equal(task.notificationStatus, 'none')
  await h.taskManager.wait(b)
  assert.equal(h.taskOperations.get(b, user).status, 'completed')
})

test('policy refusal fails the task instead of announcing success', async t => {
  const h = fixture([{ terminal: 'infeasible', terminal_message: '未找到目标' }])
  t.after(() => h.backend.close())
  const { task_id: id } = await h.spawn('1', '打开文件')
  await h.taskManager.wait(id)
  assert.equal(h.taskOperations.get(id, user).status, 'failed')
  assert.match(h.taskOperations.get(id, user).error, /未找到目标/)
})
