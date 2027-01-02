import assert from 'node:assert/strict'
import test from 'node:test'
import { SkyCuaAgent } from '../src/agent.mjs'

const desktop = { open: () => ({
  capture: () => ({ width: 100, height: 50, data: Buffer.from('private') }),
  execute() {}, close() {},
}) }

test('diagnostics correlate repeated clicks with the following observation, never raw tool input', async () => {
  const steps = []
  const client = { act(req) {
    const done = req.step === 2
    return {
      route: { attempted: done ? ['fast', 'native'] : ['fast'], accepted: done ? 'native' : 'fast' },
      timing_ms: { model_total: 25, server_total: 42, queue: 0, debug: 'private' },
      plan: { coordinate_protocol: 'normalized_0_1', raw_text: 'private', actions: done ? [] :
        [{ kind: 'click', point: [0.6, 0.2], raw_args: { text: 'private' } }],
        terminal: done ? 'finished' : null },
    }
  } }
  const agent = new SkyCuaAgent({ desktop, client, onEvent(e) { if (e.type === 'step') steps.push(e) } })
  await agent.run('private').result
  assert.equal(steps.length, 3)
  assert.deepEqual(steps[0].clicks, [{ x: 60, y: 10, button: 'left', count: 1, atCursor: false }])
  assert.equal(steps[1].frame.unchanged, true)
  assert.equal(steps[2].routing.repeats, 1)
  assert.equal(steps[2].routing.sameFrames, 2)
  assert.deepEqual(steps[2].routing.attempted, ['fast', 'native'])
  assert.deepEqual(steps[2].serviceMs, { server_total: 42, queue: 0, model_total: 25 })
  assert.equal(new Set(steps.map(step => step.requestId)).size, 3)
  assert.doesNotMatch(JSON.stringify(steps), /private/)
})

test('failed requests identify the stage and code without copying the error message', async () => {
  const events = []
  const client = { act() { throw Error('SkyCUA /v1/cua/act HTTP 422') } }
  const agent = new SkyCuaAgent({ desktop, client, onEvent: e => events.push(e) })
  await assert.rejects(agent.run('do not log').result)
  assert.equal(events.at(-1).stage, 'policy')
  assert.equal(events.at(-1).code, 'http_422')
  assert.equal(events.at(-1).step, 0)
  assert.doesNotMatch(JSON.stringify(events), /do not log|\/v1\/cua/)
})
