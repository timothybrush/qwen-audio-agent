# Qwen Audio Agent · SkyCUA 桌面操作示例

[English](README.md) | 中文

[SkyCUA](https://github.com/Accio-org/SkyCUA) 是开源的计算机操作（Computer Use）模型。它根据任务目标、屏幕截图和操作历史预测下一步动作，并按需进行额外推理。

本示例介绍如何在 GPU 服务器上部署 SkyCUA 推理服务，并将其接入 Qwen Audio Agent 的 macOS 桌面版，通过语音控制 Mac 上的应用。

## 核心能力

- 通过语音委派桌面任务，例如打开应用、点击控件和输入文字。
- 执行期间可继续对话、查询进度、回答追问或取消任务。
- 同一时间只有一个任务控制键鼠，后续任务排队执行。

## 架构边界

| 组件 | 职责 |
| --- | --- |
| 语音前台与内置 Gateway | 通过 `spawn_thinking` 委派操作目标，管理任务并播报结果。 |
| [Mac 上的 SkyCUA Agent](../../packages/skycua/README.md) | 采集主屏幕，在本机执行键鼠动作，重新截图并请求下一步。 |
| 自行部署的 [SkyCUA 服务](https://github.com/Accio-org/SkyCUA/blob/main/src/skycua/serving/client.py) | 提供 `GET /readyz` 和 `POST /v1/cua/act`，返回动作计划或结束状态。由部署者启停。 |

## 快速开始

假设 GPU 服务器的内网 IP 为 `192.168.1.100`，Mac 可访问其 TCP 端口 `8000`。请将示例 IP 替换为实际地址，并仅允许可信客户端访问。

### 1. GPU 服务器：启动推理服务

在配有 NVIDIA GPU 和 CUDA 工具链的 Linux x86-64 服务器上，按[官方部署指南](https://github.com/Accio-org/SkyCUA#quick-start-with-the-skycua-vllm-engine)安装 vLLM 环境，下载完整的 [SkyCUA-27B 模型](https://huggingface.co/Accio-Lab/SkyCUA-27B)。

在 SkyCUA 仓库根目录激活虚拟环境，指定模型目录，监听服务器的内网地址：

```bash
source .venv/bin/activate
export MODEL="$PWD/models/SkyCUA-27B"
skycua-serve --model "$MODEL" --backend vllm --host 192.168.1.100 --port 8000
```

### 2. Mac：验证服务连接

在 Mac 终端执行：

```bash
curl -fsS http://192.168.1.100:8000/readyz
```

返回 `"ready":true` 表示服务已就绪。

### 3. Mac：配置桌面版

打开 [macOS 桌面版](../../docs/desktop/overview.zh.md)，使用内置 Gateway。先按供应商要求配置支持工具调用的 [Realtime 语音前台](../../docs/configuration/frontend.zh.md)，再打开「设置 → 后台 Agent」：

| 设置项 | 值 |
| --- | --- |
| 后台 Agent | **SkyCUA** |
| 服务地址 | `http://192.168.1.100:8000` |

点击「应用」。服务地址只填根地址，无需修改 Gateway 地址或另填后台模型名。
如果安装包尚未提供 SkyCUA，可按[源码安装说明](../../docs/getting-started/install.zh.md#从源码安装)运行 `npm run desktop`。

在 macOS「系统设置 → 隐私与安全性」中为应用开启麦克风、屏幕录制和辅助功能权限。
移开主屏幕上的敏感内容，说「打开计算器，算一下 17 加 25」。检查计算器是否显示 **42**，并核对任务卡和语音回复。

退出时，从 Mac 菜单栏退出桌面版，在 GPU 服务器的服务终端按 Ctrl+C 停止推理服务。

## 配置与数据

桌面版将后台选择（`AGENT_PROTOCOL=skycua`）和服务地址（`SKYCUA_URL`）保存到与 CLI 共享的
`~/.config/qwaudio/config.env`，重启后保留。SkyCUA 依赖 macOS 桌面版内置 Gateway。
单独启动 CLI Gateway 时，请用 `--backend` 指定其他后台或 `none`，无需修改共享配置。
桌面任务与会话记录默认在 `~/.config/qwaudio/state/desktop/`，详见[数据目录](../../docs/configuration.zh.md)。

语音由所选语音服务处理。桌面任务直接执行，不再弹窗确认。操作目标、主屏幕截图和操作历史会发给 SkyCUA 服务。
只连接可信服务；服务端的数据留存由部署者管理，清理本地记录不会删除服务端数据。

## 验证与限制

- 健康检查只验证服务就绪。若任务没有执行，检查是否使用内置 Gateway，以及 macOS 权限是否生效。
- 取消不会撤销已执行的动作。改变目标时，取消原任务后重新下达。

## 替换扩展

更换模型时，按官方说明重启推理服务；更换服务地址时，在 Mac 上重新验证并更新「服务地址」。
服务需实现 SkyCUA 的动作协议，不能直接填写通用聊天模型地址。
要停用，切回原后台或「不使用后台 Agent」并应用。若不再使用，可在退出后移除
`config.env` 中的 `SKYCUA_URL`；模型文件由部署者单独管理。

## 作者与致谢

- [SkyCUA 项目及其贡献者](https://github.com/Accio-org/SkyCUA)：创建并开源 SkyCUA，
  为本示例提供视觉推理与桌面操作决策能力。
- [Li Xu](https://github.com/x-lixu)：实现 SkyCUA 后台 Agent 及其与语音交互框架的集成。
