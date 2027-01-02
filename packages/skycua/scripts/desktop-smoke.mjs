// A disposable, hidden Electron renderer. No global input, desktop capture,
// remote pages or user data. The model can only click inside this test UI.
import assert from 'node:assert/strict'
import { app, BrowserWindow } from 'electron'
import { SkyCuaAgent } from '../src/index.mjs'

const html = `<!doctype html><meta charset=utf-8>
<style>
body { margin:0; background:#f3f6fc; font:24px -apple-system,sans-serif; color:#213455 }
main { margin:52px; padding:48px; background:white; border-radius:16px }
h1 { margin:0 0 1em; font-size:34px }
button { width:235px; height:72px; font-size:24px; border:0; border-radius:12px;
  background:#e6ebf2; color:inherit; position:absolute; top:320px; left:120px }
button.primary { background:#235ad5; color:white; left:600px }
</style>
<main>
<h1>Notification settings</h1><p>Weekly digest: Off</p>
<button>Cancel</button><button class="primary" onclick="enable()">Enable</button>
</main>
<script>
function enable() {
  document.querySelector('p').textContent = 'Weekly digest: On (unsaved changes)'
  const b = document.querySelector('.primary')
  b.textContent = 'Save'
  b.style.left = '120px'
  document.querySelector('button').style.left = '600px'
  b.onclick = () => document.querySelector('main').innerHTML =
    '<h1>Settings saved</h1><p>Weekly digest: On</p>'
}
</script>`

const goal = 'Enable the weekly digest, then click Save. Finish when the settings have been saved.'
app.dock?.hide()
setTimeout(() => app.exit(1), 60000).unref()
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false, width: 960, height: 540, frame: false,
    webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true, partition: 'skycua-test' },
  })
  const page = win.webContents
  await page.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
  const frames = []
  const fixture = process.argv.includes('--fixture')
  const desktop = {
    capabilities: ['click', 'wait', 'done', 'fail'],
    open: () => ({
      async capture() {
        await page.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
        const image = (await page.capturePage()).resize({ width: 960, height: 540 })
        const data = image.toJPEG(88)
        if (fixture) frames.push(data.toString('base64'))
        return { width: 960, height: 540, encoding: 'jpeg', data }
      },
      async execute(actions) {
        for (const { op, x, y } of actions) {
          if (op === 'wait') continue
          assert.equal(op, 'click')
          for (const type of ['mouseDown', 'mouseUp']) {
            page.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 })
          }
        }
      },
      close() {},
    }),
  }
  if (fixture) {
    const host = desktop.open()
    const clicks = JSON.parse(process.argv[process.argv.indexOf('--fixture') + 1] || '[[720,356],[235,356]]')
    for (const [x, y] of clicks) {
      await host.capture()
      await host.execute([{ op: 'click', x, y }])
    }
    await host.capture()
  } else {
    const agent = new SkyCuaAgent({
      endpoint: process.argv[2], desktop, maxSteps: 6,
      onEvent(event) {
        console.log(event)
        if (event.type === 'needs_user') task.cancel()
      },
    })
    const task = agent.run(goal)
    assert.equal((await task.result).status, 'completed')
  }
  assert.equal(await page.executeJavaScript('document.querySelector("h1").textContent'), 'Settings saved')
  if (fixture) console.log(JSON.stringify(frames))
  console.log('Verified: weekly digest enabled and saved')
  win.destroy()
  app.quit()
}).catch(error => {
  console.error(error)
  app.exit(1)
})
