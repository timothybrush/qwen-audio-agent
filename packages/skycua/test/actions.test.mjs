import assert from 'node:assert/strict'
import test from 'node:test'
import { translatePlan } from '../src/actions.mjs'
const plan = (actions, extras) => translatePlan({
  actions, coordinate_protocol: 'normalized_0_1', ...extras,
}, { width: 80, height: 60 })

test('point scaling, repeat, scroll and final status keep official plan ordering', () => {
  const { actions, terminal, operations } = plan([
    { kind: 'double_click', point: [1,0], repeat: 2 },
    { kind: 'scroll', direction: 'up' }, { kind: 'swipe', direction: 'right', amount: 2 },
    { kind: 'type', point: [0.24, 0.5], text: 'abc', enter: true },
  ], { terminal: 'finished' })
  assert.equal(operations, 5)
  assert.deepEqual(actions, [
    ...Array(2).fill({ op: 'click', x: 79, y: 0, count: 2, button: 'left' }),
    { op: 'scroll', dx: 0, dy: -180 }, { op: 'scroll', dx: 120, dy: 0 },
    { op: 'click', x: 19, y: 30, count: 1, button: 'left' },
    { op: 'text', text: 'abc' }, { op: 'press', key: 'enter' },
  ])
  assert.equal(terminal.status, 'completed')
})

test('refusals and infeasible tasks cannot be treated as successes', () => {
  for (const terminal of ['infeasible', 'grounding_refusal']) {
    assert.equal(plan([], { terminal }).terminal.status, 'blocked')
  }
})

test('malformed or unsupported plans never dispatch raw model arguments', () => {
  for (const action of [
    { kind: 'click', point: [1.1,0] }, { kind: 'key' }, { kind: 'hotkey', keys: [] },
    { kind: 'hover' }, { kind: 'drag', point: [1,1] }, { kind: 'wait', duration_ms: -1 },
    { kind: 'open_app', app: '/tmp/script' }, { kind: 'type', select: true, text: 'a' },
    { kind: 'click', repeat: 0 }, { kind: 'click', repeat: 129 },
    { kind: 'shell' }, { kind: 'done' }, { raw_args: { kind: 'click' } },
  ]) assert.throws(() => plan([{ kind: 'click' }, action]), /Invalid/)
  assert.throws(() => plan([]))
  assert.throws(() => plan([], { terminal: 'unknown' }))
  assert.throws(() => plan([{ kind: 'click' }], { coordinate_protocol: 'pixel' }))
})
