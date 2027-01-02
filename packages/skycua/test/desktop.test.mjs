import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createMacDesktop } from '../desktop/executor.mjs'
import { translatePlan } from '../src/actions.mjs'
import { SkyCuaAgent } from '../src/agent.mjs'

function mac() {
  const display = { id: 9, size: { width: 1600, height: 900 }, scaleFactor: 2 }
  const posts = [], captures = [], clipboard = []
  const thumbnail = { isEmpty: () => false, getSize: () => ({ width: 800, height: 450 }), toPNG: () => Buffer.from('png') }
  const desktop = createMacDesktop({
    screen: { getPrimaryDisplay: () => display, getCursorScreenPoint: () => ({ x: 17, y: 22 }) },
    desktopCapturer: { getSources: async options => {
      captures.push(options.thumbnailSize)
      return [{ display_id: '9', thumbnail }]
    } },
    systemPreferences: { getMediaAccessStatus: () => 'granted' },
    post: (op, ...args) => op === 0 || posts.push([op, ...args]),
    clipboard: { writeText: text => clipboard.push(text) },
  })
  return { desktop, posts, captures, display, clipboard }
}

const click = { kind: 'click', point: [0.5, 0.5] }
const plan = actions => ({ coordinate_protocol: 'normalized_0_1', actions })
async function lease(t) {
  const env = mac()
  const ctrl = new AbortController()
  const host = env.desktop.open()
  t.after(host.close)
  const frame = await host.capture(ctrl.signal)
  const execute = actions => host.execute(translatePlan(plan(actions), frame).actions, ctrl.signal)
  return { env, host, execute, signal: ctrl.signal, abort: () => ctrl.abort() }
}

test('macOS consumes one observation per complete plan and checks display identity', async t => {
  const { env, host, execute, signal } = await lease(t)
  assert.deepEqual(env.captures[0], { width: 1920, height: 1080 })
  assert.throws(() => env.desktop.open(), /already in use/)
  await execute([click, { kind: 'middle_click' }])
  assert.deepEqual(env.posts, [[1,800,450], [2,800,450,0,1], [3,800,450,0,1], [1,17,22], [2,17,22,2,1], [3,17,22,2,1]])
  await assert.rejects(execute([click]), /fresh/)
  await host.capture(signal)
  env.display.id++
  await assert.rejects(execute([click]), /Display changed/)
  assert.equal(env.posts.length, 6)
})

test('a late unsupported key or mismatched button invalidates all earlier operations', async t => {
  const { env, execute, host, signal } = await lease(t)
  await assert.rejects(execute([click, { kind: 'key', key: 'BadKey' }]), /Unknown key/)
  await host.capture(signal)
  await assert.rejects(execute([click, { kind: 'mouse_up' }]), /matching/)
  assert.deepEqual(env.posts, [])
})

test('typing clears with Command-A and handles Unicode and CRLF without an extra Enter', async t => {
  const { env, execute } = await lease(t)
  await execute([{ kind: 'type', text: '中\r\n文\n', enter: true, clear: true }, { kind: 'copy', text: 'OK' }])
  assert.deepEqual(env.clipboard, ['OK'])
  assert.deepEqual(env.posts.filter(a => a[0] === 6).map(a => a[5] ?? a[1]), [55, 0, '中', 36, '文', 36])
})

test('held input survives a prediction boundary and is released in reverse order on close', async t => {
  const { env, host, execute, signal } = await lease(t)
  await execute([{ kind: 'key_down', key: 'Shift' }, { kind: 'mouse_down', point: [0.25,0.5] }])
  await host.capture(signal)
  await execute([{ kind: 'hover', point: [0.75,0.5] }])
  host.close()
  host.close()
  assert.deepEqual(env.posts.map(x => x[0]), [6, 1, 2, 4, 3, 7])
  assert.deepEqual(env.posts[1].slice(1), [400,450,0,0,1<<17])
  assert.deepEqual(env.posts[3].slice(1), [1200,450,0,1,1<<17])
  env.desktop.open().close()
})

test('cancel during wait releases the held button and suppresses the rest of the plan', async () => {
  const env = mac()
  const agent = new SkyCuaAgent({ desktop: env.desktop, client: {
    act: () => ({ route: { accepted: 'native' },
      plan: { ...plan([{ kind: 'long_press', duration_ms: 4000 }, click]), raw_text: 'native' } }),
  } })
  const task = agent.run('Hold')
  await tick()
  task.cancel()
  assert.equal((await task.result).status, 'cancelled')
  assert.deepEqual(env.posts.map(x => x[0]), [2,3])
  env.desktop.open().close()
})

test('aborting a drag releases the button and stops movement', async t => {
  const { env, execute, abort } = await lease(t)
  const action = execute([{ kind: 'drag', point: [0,0], end_point: [1,1] }])
  abort()
  await assert.rejects(action, /Computer mode ended/)
  assert.deepEqual(env.posts.map(x => x[0]), [1,2,3])
})
