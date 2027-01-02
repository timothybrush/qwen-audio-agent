import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { SkyCuaAgent, SkyCuaClient } from '../src/index.mjs'

const click = { kind: 'click', point: [1, 0] }
const finish = { terminal: 'finished', terminal_message: 'Saved' }

function rig(plans, options = {}) {
  const events = [], calls = [], requests = [], executions = []
  let i = 0
  const desktop = {
    open() {
      calls.push('open')
      return {
        capture() {
          calls.push('capture')
          return { width: 100, height: 60, data: Buffer.from(String(i)) }
        },
        execute(actions, signal) {
          calls.push('execute')
          executions.push(actions)
          return options.execute?.(actions, signal)
        },
        close() { calls.push('close') },
      }
    },
  }
  const client = { act(request, signal) {
    requests.push(request)
    const item = plans[i++]
    if (typeof item === 'function') return item(signal)
    const { route = { accepted: 'fast' }, ...plan } = item
    return { route, plan: { coordinate_protocol: 'normalized_0_1', actions: [], ...plan } }
  } }
  const agent = new SkyCuaAgent({ desktop, client, maxSteps: options.maxSteps, onEvent(e) { events.push(e) } })
  return { agent, events, calls, requests, executions }
}

test('complete native plans are committed once, with raw history but not executable raw args', async () => {
  const { agent, executions, requests, events } = rig([
    { route: { accepted: 'native' }, raw_text: 'native-turn',
      actions: [{ ...click, repeat: 2, raw_args: { op: 'press' } }, { kind: 'key', key: 'Tab' }] },
    { ...finish, actions: [click] }, finish,
  ])
  const task = agent.run('Save')
  assert.throws(() => agent.run('conflict'), /occupied/)
  assert.deepEqual(await task.result, { status: 'completed', text: 'Saved' })
  const [a, b] = requests
  assert.deepEqual(a.history, [])
  assert.equal(a.episode_id, b.episode_id)
  assert.notEqual(a.request_id, b.request_id)
  assert.deepEqual(b.history_frames, [a.observation])
  assert.equal(b.history[0].native_response, 'native-turn')
  assert.equal(b.history[0].plan.actions[0].repeat, 2)
  assert.equal(b.routing.escalations_used, 1)
  assert.deepEqual(executions.map(x => x.map(a => a.op)), [['click', 'click', 'press'], ['click']])
  assert.deepEqual(events.map(e => e.type), ['started', 'step', 'step', 'completed'])
  assert.ok(!JSON.stringify(events).includes('native-turn'))
  const second = agent.run('Next')
  await second.result
  assert.notEqual(second.id, task.id)
  assert.deepEqual(requests[2].history, [])
})

test('needs_user releases the desktop; only an explicit response resumes the same task', async () => {
  const { agent, calls, requests } = rig([{ terminal: 'needs_user', terminal_message: 'Which?' }, finish])
  const task = agent.run('Choose')
  await tick()
  assert.deepEqual(calls, ['open', 'capture', 'close'])
  assert.throws(() => task.respond(' '))
  task.respond('blue')
  assert.throws(() => task.respond('again'))
  await task.result
  assert.deepEqual(calls, ['open', 'capture', 'close', 'open', 'capture', 'close'])
  assert.equal(requests[1].episode_id, task.id)
  assert.match(requests[1].task, /Which\?.*[\n]User reply: blue/)
  assert.deepEqual(requests[1].history, [])
})

test('cancellation suppresses late model output and unblocks a pending question', async () => {
  for (const asking of [true, false]) {
    let signal
    const late = Promise.withResolvers()
    const { agent, executions, calls } = rig([asking ? { terminal: 'needs_user' } : s => {
      signal = s
      return late.promise
    }])
    const task = agent.run('Click')
    await tick()
    task.cancel()
    assert.equal((await task.result).status, 'cancelled')
    if (!asking) {
      assert.ok(signal.aborted)
      late.resolve({ route: { accepted: 'fast' }, plan: { actions: [click] } })
    }
    await tick()
    assert.throws(() => task.respond('yes'))
    assert.deepEqual(executions, [])
    assert.deepEqual(calls, ['open', 'capture', 'close'])
  }
})

test('a question following input preserves the executed plan on resume', async () => {
  const { agent, requests, executions } = rig([
    { terminal: 'needs_user', terminal_message: 'Next?', actions: [click] }, finish,
  ])
  const task = agent.run('Click and ask')
  await tick()
  task.respond('done')
  await task.result
  assert.equal(executions.length, 1)
  assert.equal(requests[1].step, 1)
  assert.deepEqual(requests[1].history[0].plan.actions, [click])
})

test('step and operation limits stop loops without running the over-budget plan', async () => {
  for (const [repeat, reason, count] of [[1, 'step_limit', 1], [5, 'operation_limit', 0]]) {
    const { agent, executions } = rig([{ actions: [{ ...click, repeat }] }], { maxSteps: 1 })
    assert.deepEqual(await agent.run('Click').result, { status: 'failed', reason })
    assert.equal(executions.length, count)
  }
})

test('an execution failure never retries a potentially destructive plan', async () => {
  const { agent, requests, calls } = rig([{ actions: [click] }, finish], { execute() { throw Error('lost ack') } })
  await assert.rejects(agent.run('Click').result, /lost ack/)
  assert.equal(requests.length, 1)
  assert.equal(calls.at(-1), 'close')
})

test('HTTP multipart v1 carries exactly ten binary images, including nine pre-action frames', async () => {
  let i = 0
  const endpoint = 'http://localhost:8000'
  const agent = new SkyCuaAgent({
    endpoint, desktop: { open: () => ({
      capture: () => ({ width: 3, height: 4, data: Buffer.from([i]) }),
      execute() {}, close() {},
    }) },
    async fetchImpl(url, { body, method, redirect }) {
      assert.equal(url, endpoint + '/v1/cua/act')
      assert.equal(method, 'POST')
      assert.equal(redirect, 'error')
      const r = JSON.parse(body.get('metadata'))
      assert.equal(r.step, i)
      assert.equal(r.history.length, i)
      assert.equal(r.history_frames.length, Math.min(i, 9))
      assert.equal(r.context.visual_profile.max_images, 10)
      assert.equal(r.routing.repeat_action_count, Math.max(0, i - 1))
      for (const [j, f] of [...r.history_frames, r.observation].entries()) {
        assert.equal(Buffer.from(await body.get(f.image).arrayBuffer())[0], i - r.history_frames.length + j)
      }
      return Response.json({ version: 1, status: 'ok', request_id: r.request_id, route: { accepted: 'fast' },
        plan: { coordinate_protocol: 'normalized_0_1', ...(++i === 12 ? { ...finish, actions: [] } : { actions: [click] }) } })
    },
  })
  assert.equal((await agent.run('test').result).status, 'completed')
  assert.equal(i, 12)
})

test('reject redirects, mismatched IDs, wrong versions and policy failures', async () => {
  const req = { request_id: 'one', observation: { data: new Uint8Array([1]) }, history_frames: [] }
  for (const response of [
    new Response(null, { status: 307 }),
    Response.json({ version: 1, request_id: 'other', status: 'ok' }),
    Response.json({ version: 2, request_id: 'one', status: 'ok' }),
    Response.json({ version: 1, request_id: 'one', status: 'error', failure_kind: 'unsupported_action' }),
  ]) {
    const client = new SkyCuaClient({ endpoint: 'https://example.org/', fetchImpl: () => response })
    await assert.rejects(client.act(req), /307|Mismatched|unsupported_action/)
  }
})
