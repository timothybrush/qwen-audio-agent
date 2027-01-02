import assert from 'node:assert/strict'
import test from 'node:test'
import { routing } from '../src/routing.mjs'
import { Session } from '../src/session.mjs'

function item(x, route = 'fast', button = 'left') {
  return { accepted_route: route, plan: { actions: [{ kind: 'click', point: [x, 0.5], button }] } }
}

test('nearby clicks, repeated actions and A/B cycles detect stalls only in the fast suffix', () => {
  const a = item(0.2), b = item(0.8)
  for (const [history, expected] of [
    [[a, item(0.224)], 1], [[a, item(0.23)], 0], [[a, item(0.2, 'fast', 'right')], 0],
    [[a, b, a, b], 1], [[a, b, a], 0], [[a, a, a], 2], [[a, item(0.2, 'native'), a], 0],
  ]) {
    const state = routing(history, 0, 1)
    assert.equal(state.repeat_action_count, expected)
    assert.equal(state.stall_detected, expected > 0)
    assert.equal(state.stall_count, expected)
    assert.equal(state.escalations_used, 1)
  }
})

test('canonical action equality ignores raw tool arguments but not key names', () => {
  const event = action => ({ accepted_route: 'fast', plan: { actions: [{ kind: 'key', key: 'Tab', ...action }] } })
  assert.equal(routing([event({}), event({ repeat: 1, raw_args: { id: 3 } })], 0, 0).stall_detected, true)
  assert.equal(routing([event({}), event({ key: 'Enter' })], 0, 0).stall_detected, false)
})

test('native attempts include fallbacks, unchanged frames reset after native, stale commits are rejected', () => {
  const session = new Session('Test')
  const observe = () => session.request({ data: Buffer.from('frame'), width: 100, height: 100 })
  const decision = accepted => session.predict(observe(), {
    route: { accepted, attempted: ['fast', 'native'] },
    plan: { coordinate_protocol: 'normalized_0_1', actions: [{ kind: 'wait' }] },
  })
  const first = decision('fast')
  assert.equal(observe().history.length, 0)
  first.record()
  assert.throws(() => first.record())
  assert.equal(observe().routing.same_frame_count, 1)
  decision('native').record()
  const next = observe()
  assert.equal(next.routing.same_frame_count, 0)
  assert.equal(next.context.screen_unchanged, true)
  assert.equal(next.routing.escalations_used, 2)
  assert.equal(next.routing.verify_before_finish, true)
})
