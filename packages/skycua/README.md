# SkyCUA desktop agent

An independent Node.js client and action loop for the official [SkyCUA policy service](https://github.com/Accio-org/SkyCUA). Text in, desktop actions and a result out. No voice frontend, Gateway, Skydive, Python runtime or model weights are required on the desktop.

## Run

In the macOS desktop app, select **Settings → Backend Agent → SkyCUA** and set the
policy service root URL (`AGENT_PROTOCOL=skycua`, `SKYCUA_URL`). The embedded
Gateway delegates via `spawn_thinking`. Tasks run directly with the app's macOS permissions.
The Gateway queues work and handles status, cancellation and replies to questions.
The standalone commands below do not start or require the Gateway.

From this directory, use Node.js 22+ and a locally installed Electron. Set `SKYCUA_URL` to the trusted **service root reachable from the machine running Electron**. A loopback address on a remote inference server is not the Mac's loopback address.

```sh
export SKYCUA_URL=http://127.0.0.1:8000
curl -fsS "$SKYCUA_URL/readyz"
electron scripts/desktop-smoke.mjs "$SKYCUA_URL"
```

The smoke test sends only a hidden, disposable settings page. It asks the model to enable the weekly digest and save it, executes clicks inside the renderer, and checks the resulting page. No macOS input or screen permission is required. For an offline renderer check use `electron scripts/desktop-smoke.mjs --fixture`; this prints the three test images as base64.

### Real desktop (macOS)

Requires Xcode command-line tools, Node headers, Screen Recording and Accessibility permission for the Electron host. Remove private content from the primary screen and use a disposable test account. Only connect to a trusted service over a protected connection. The model receives screenshots and task history and can operate real applications, enter text and replace the clipboard. This is **not** a sandbox or a per-action permission system.

```sh
npm run build:native
electron examples/run.mjs --control "$SKYCUA_URL" "Open Calculator and calculate 17 + 25"
```

The command starts the task immediately. Ctrl+C cancels from the terminal. A question releases input and screen capture until answered. Stopping cannot undo actions already posted. A canceled HTTP request does not guarantee that GPU computation has stopped.

## Use as a library

```js
import { SkyCuaAgent } from './src/index.mjs'
import { createMacDesktop } from './desktop/executor.mjs'

// In an Electron main process, after app.whenReady():
const desktop = createMacDesktop({ screen, desktopCapturer, systemPreferences, clipboard })
const agent = new SkyCuaAgent({
  endpoint, desktop,
  onEvent(event) {
    if (event.type === 'step') console.log(event.route, event.actions, event.timing)
    if (event.type === 'needs_user') showQuestion(event.text, answer => task.respond(answer))
  },
})
const task = agent.run('Enable the weekly digest and save')
// task.cancel() is also available while waiting for a reply.
const outcome = await task.result
```

- One active task per agent. Each run creates a new episode. No chat history or images are persisted by the agent.
- Events: `started`, `step`, `needs_user`, `completed`, `failed`, `cancelled`. Step timings are milliseconds. Model time is **part of** policy time.
- Results: `completed`, `failed` (including infeasible, refusal or budget exhaustion), or `cancelled`. Transport, protocol and execution errors reject the promise. No automatic replay of input after an uncertain failure.
- A custom desktop supplies `open({ signal, cancel })` returning a lease with `capture(signal)`, `execute(actions, signal)` and `close()`. Capture returns immutable `{ width, height, encoding, data: Uint8Array }`. Execution acknowledges the entire ordered list, never raw model text. An optional `capabilities` list limits the policy's vocabulary.

## Reference and tests

Based on Accio-org/SkyCUA [41490cd](https://github.com/Accio-org/SkyCUA/tree/41490cd327296e3fdfae4b166487cea679f2cfa6) (Apache-2.0). The HTTP client follows `src/skycua/serving/client.py`; the session, routing and desktop translation adapt `examples/predict.py`, `tools/evaluate_dynamic.py` and `tools/dynamic/desktop.py`.

- Multipart v1: one current frame plus the last nine pre-action observations, full executed history, native turns and stall counters. The server owns fast/native routing, handoff and finish verification. No second local model.
- The OSWorld default is 100 decisions, at most 400 atomic operations including repeats; configure `maxSteps` to change the budget. A question consumes a decision. Answering it locally extends the task instead of executing a fabricated policy action.
- macOS adaptations include Retina coordinates, Command shortcuts, Spotlight, named app launch and native Unicode input. Unknown keys, invalid plans and unsupported actions fail closed. There is no arbitrary command or file-path action. Each observed display is valid for one plan.
- The VM, grading, browser and mobile environments in the upstream benchmark are outside this package.

```sh
npm test
node scripts/check-reference.mjs /path/to/official/SkyCUA
```

The optional differential test needs Python with Pillow and httpx and the pinned upstream checkout. It runs the original Python loop with deterministic observations, bypassing only the benchmark environment loader, then compares the JavaScript requests, routing, visual history and decisions against it. No GPU or personal screenshots are used.
