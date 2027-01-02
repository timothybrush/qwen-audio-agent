import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { SkyCuaAgent } from '../src/index.mjs'

if (!process.argv[2]) throw Error('Pass the path to a checkout of Accio-org/SkyCUA')
const oracle = fileURLToPath(new URL('reference.py', import.meta.url))
const cases = JSON.parse(execFileSync(process.env.PYTHON || 'python3', ['-B', oracle, process.argv[2]]))
let checked = 0
for (const turns of cases) {
  let i = 0
  const desktop = {
    open: () => ({
      capture() {
        const { width, height, data } = turns[i].request.observation
        return { width, height, data: Buffer.from(data, 'base64') }
      },
      execute() {}, close() {},
    }),
  }
  const agent = new SkyCuaAgent({
    desktop, endpoint: 'http://localhost',
    async fetchImpl(_, { body }) {
      const { request: expected, result } = turns[i++]
      const actual = JSON.parse(body.get('metadata'))
      for (const key of ['version', 'step', 'task', 'mode', 'domain', 'context']) assert.deepEqual(actual[key], expected[key])
      for (const [k, v] of Object.entries(expected.routing)) assert.equal(actual.routing[k] ?? 0, v)
      assert.equal(actual.history.length, expected.history.length)
      actual.history.forEach((item, j) => {
        const ref = expected.history[j]
        for (const k of ['step', 'accepted_route', 'native_response']) assert.equal(item[k], ref[k])
        assert.deepEqual(item.plan.actions[0].point, ref.plan.actions[0].point)
      })
      const images = [actual.observation, ...actual.history_frames]
      const refs = [expected.observation, ...expected.history_frames]
      assert.equal(images.length, refs.length)
      for (const [j, meta] of images.entries()) {
        const data = await body.get(meta.image).arrayBuffer()
        assert.equal(Buffer.from(data).toString('base64'), refs[j].data)
      }
      checked++
      return Response.json({ ...result, request_id: actual.request_id })
    },
  })
  assert.equal((await agent.run('Test').result).status, 'completed')
  assert.equal(i, turns.length)
}
console.log('Matched official run_episode:', cases.length, 'episodes,', checked, 'turns')
