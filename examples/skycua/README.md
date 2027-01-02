# Qwen Audio Agent · SkyCUA Desktop Control

English | [中文](README_ZH.md)

[SkyCUA](https://github.com/Accio-org/SkyCUA) is an open-source computer-use model that predicts the next action from a task objective, screenshots, and action history. It predicts routine actions directly and uses additional reasoning for complex steps.

This example shows how to deploy SkyCUA on a GPU server and connect it to the Qwen Audio Agent desktop app on macOS to control Mac applications by voice.

## Core capabilities

- Delegate desktop tasks by voice, including opening apps, clicking controls, and typing.
- Keep talking, check progress, answer questions, or cancel while a task runs.
- Only one task controls the mouse and keyboard at a time. Other tasks wait in the queue.

## Architecture and boundaries

| Component | Responsibility |
| --- | --- |
| Voice frontend and embedded Gateway | Delegate the objective through `spawn_thinking`, manage tasks, and announce results. |
| [SkyCUA Agent on the Mac](../../packages/skycua/README.md) | Capture the primary display, execute actions locally, and take a fresh screenshot for the next step. |
| Self-hosted [SkyCUA service](https://github.com/Accio-org/SkyCUA/blob/main/src/skycua/serving/client.py) | Expose `GET /readyz` and `POST /v1/cua/act`. Return an action plan or a terminal state. The operator starts and stops this service. |

## Quick start

Assume the GPU server has the LAN address `192.168.1.100` and the Mac can reach it on TCP port `8000`. Substitute your server’s private IP address and restrict access to trusted clients.

### 1. GPU server: start the inference service

On a Linux x86-64 server with an NVIDIA GPU and a CUDA toolchain, follow the [official deployment guide](https://github.com/Accio-org/SkyCUA#quick-start-with-the-skycua-vllm-engine) to install the vLLM environment and download the complete [SkyCUA-27B model](https://huggingface.co/Accio-Lab/SkyCUA-27B).

From the SkyCUA repository root, activate the environment, set the model directory, and bind the service to the server’s private IP address:

```bash
source .venv/bin/activate
export MODEL="$PWD/models/SkyCUA-27B"
skycua-serve --model "$MODEL" --backend vllm --host 192.168.1.100 --port 8000
```

### 2. Mac: verify connectivity

In Terminal on the Mac, run:

```bash
curl -fsS http://192.168.1.100:8000/readyz
```

The service is ready when the response includes `"ready":true`.

### 3. Mac: configure the desktop app

Open the [macOS desktop app](../../docs/desktop/overview.md). Use the embedded Gateway and a tool-capable [Realtime voice frontend](../../docs/configuration/frontend.md) with its required credentials. Under **Settings → Backend Agent**, enter:

| Setting | Value |
| --- | --- |
| Backend Agent | **SkyCUA** |
| Service URL | `http://192.168.1.100:8000` |

Click **Apply**. Use the service root URL only. Leave the Gateway address unchanged. The server selects the model.
If your release does not include SkyCUA, [install from source](../../docs/getting-started/install.md#install-from-source) and run `npm run desktop`.

Grant the app Microphone, Screen Recording, and Accessibility permissions in macOS **System Settings → Privacy & Security**.
Move sensitive content off the primary display and say “Open Calculator and add 17 and 25.”
Verify that Calculator shows **42** and that the task card and spoken response agree.

To exit, quit the app from the Mac menu bar and press Ctrl+C in the terminal running the service on the GPU server.

## Configuration and data

The app saves the backend selection (`AGENT_PROTOCOL=skycua`) and service URL (`SKYCUA_URL`) in
`~/.config/qwaudio/config.env`, shared with the CLI. Both settings persist across restarts.
SkyCUA requires the embedded macOS Gateway. To start a standalone Gateway, use
`--backend` to select a different backend or `none` without changing the shared configuration.
Desktop task and session records default to `~/.config/qwaudio/state/desktop/`.
See [configuration and data directories](../../docs/configuration.md).

The selected voice provider handles speech. Desktop tasks run without a confirmation dialog.
SkyCUA receives the task objective,
primary display screenshots, and action history. Use a trusted service. Its operator controls
retention; clearing local records does not delete service-side data.

## Validation and limitations

- The health check only verifies service readiness. If nothing happens, check the embedded Gateway and macOS permissions.
- Cancellation does not undo actions. Cancel and resubmit to change the objective.

## Replacement and extension

To change models, restart the service following the upstream instructions. To change endpoints,
verify the new URL from the Mac and update **Service URL**. The endpoint must implement the
SkyCUA action protocol; a generic chat endpoint will not work.

To disable SkyCUA, select the previous backend or **No backend Agent** and apply.
After quitting, you can remove `SKYCUA_URL` from `config.env` if no longer needed.
The operator manages model files separately.

## Authors and acknowledgements

- [The SkyCUA project and its contributors](https://github.com/Accio-org/SkyCUA): created and
  open-sourced SkyCUA, which provides visual reasoning and selects desktop actions for this example.
- [Li Xu](https://github.com/x-lixu): implemented the SkyCUA backend agent and integrated it
  with the voice interaction framework.
