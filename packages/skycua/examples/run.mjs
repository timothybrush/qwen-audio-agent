// Launch with Electron, not Node. --control operates the real desktop.
import { app, clipboard, desktopCapturer, screen, systemPreferences } from 'electron'
import { createInterface } from 'node:readline/promises'
import { SkyCuaAgent, SkyCuaClient } from '../src/index.mjs'
import { createMacDesktop } from '../desktop/executor.mjs'

app.dock?.hide()
app.whenReady().then(async () => {
  const [flag, endpoint, instruction] = process.argv.slice(2)
  if (flag !== '--control' || !endpoint || !instruction?.trim()) {
    throw Error('Usage: electron examples/run.mjs --control <trusted-service-root> "<task>"')
  }
  const client = new SkyCuaClient({ endpoint })
  if (!(await client.ready()).ready) throw Error('SkyCUA is not ready')
  const tty = createInterface({ input: process.stdin, output: process.stdout })
  try {
    console.log('Primary screen images and task history will be sent to ' + client.base)
    console.log('Real keyboard and mouse control. Press Ctrl+C in this terminal to cancel.')
    const desktop = createMacDesktop({ screen, desktopCapturer, systemPreferences, clipboard })
    const agent = new SkyCuaAgent({ client, desktop, onEvent(event) {
      if (event.type === 'step') console.log(event)
      if (event.type === 'needs_user') {
        tty.question(event.text + ' (empty to stop) ')
          .then(answer => answer.trim() ? task.respond(answer) : task.cancel())
          .catch(() => task.cancel())
      }
    } })
    const task = agent.run(instruction)
    tty.on('SIGINT', task.cancel)
    tty.on('close', task.cancel)
    process.once('SIGTERM', task.cancel)
    const result = await task.result
    console.log(result)
    if (result.status !== 'completed') process.exitCode = 1
  } finally {
    tty.close()
  }
}).catch(error => {
  console.error(error.message)
  process.exitCode = 1
}).finally(() => app.exit(process.exitCode ?? 0))
