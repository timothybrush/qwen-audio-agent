import assert from 'node:assert/strict'
import test from 'node:test'
import { createInput } from '../desktop/native-input.mjs'

// No Electron process or native addon is needed to exercise the input boundary.
const view = { width: 640, height: 400, w: 1280, h: 800 }

function fakeInput() {
  const posts = []
  const input = createInput((op, ...args) => {
    if (op === 0) return true
    posts.push([op, ...args])
  })
  return { input, posts }
}

test('the standalone desktop adapter scales input and discards stale actions after a mode switch', async () => {
  const { input, posts } = fakeInput()
  const click = { op: 'click', x: 125, y: 190 }
  await input.execute(click, view, () => true)
  await assert.rejects(input.execute(click, view, () => false), /Computer mode ended/)
  assert.deepEqual(posts, [[1, 250, 380], [2, 250, 380, 0, 1], [3, 250, 380, 0, 1]])
})

test('hotkeys validate every key first and post an alias or repeated modifier only once', async () => {
  const { input, posts } = fakeInput()
  for (const keys of [undefined, [], 'cmd+', ['cmd', 'unknown'], ['cmd', 3]]) {
    await assert.rejects(input.execute({ op: 'hotkey', keys }, view, () => true), /key/)
  }
  assert.deepEqual(posts, [])
  const chord = [[6, 55, 1 << 20], [6, 49, 1 << 20], [7, 49, 1 << 20], [7, 55, 0]]
  for (const keys of ['Command + Space', ['cmd', 'meta', 'space']]) {
    await input.execute({ op: 'hotkey', keys }, view, () => true)
    assert.deepEqual(posts.splice(0), chord)
  }
})

test('revoking input access during text entry stops before the next chunk', async () => {
  const posts = []
  const input = createInput((op, ...args) => op === 0 ? !posts.length : posts.push([op, ...args]))
  await assert.rejects(input.execute({ op: 'text', text: '12345678901234more' }, view, () => true),
    { code: 'input_permission_denied' })
  assert.deepEqual(posts.map(event => event[0]), [6, 7])
})
