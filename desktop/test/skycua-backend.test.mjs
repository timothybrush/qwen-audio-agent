import test from 'node:test'
import assert from 'node:assert/strict'
import { parseEnv } from 'node:util'
import { parseArguments } from '../../cli/src/arguments.mjs'
import { inspectBackendSetups } from '../../shared/backend/setup.mjs'
import { withBackendLifecycle } from '../../shared/backend/install.mjs'
import { backendNames } from '../../shared/backend/catalog.mjs'
import { desktopBackendEnvironment } from '../src/backend/management.mjs'
import { backendOptionStates } from '../src/backend/options.mjs'
import { createDesktopSelection, COMPUTER_BACKEND, desktopBackendReport } from '../src/backend/desktop-selection.mjs'
import { normalizeSettings, parseSettings, updateSettingsContent } from '../src/settings-config.mjs'

test('SkyCUA is a macOS backend independent of Skydive, not an ACP executable or CLI install', () => {
  const env = desktopBackendEnvironment({ env: {} })
  const platform = 'darwin'
  assert.equal(backendNames().includes('skycua'), false)
  assert.equal(backendNames({ desktopPlatform: 'win32' }).includes('skycua'), false)
  assert.ok(backendNames({ desktopPlatform: platform }).includes('skycua'))
  const report = inspectBackendSetups({ env, platform, backend: 'skycua', find: () => assert.fail('no executable') })
  const enriched = withBackendLifecycle(report, { env, platform })
  const options = backendOptionStates(desktopBackendReport(enriched, true, { realtimeProvider: 'openai' }))
  const sky = options.find(item => item.id === 'skycua')
  assert.equal(sky.ready, true)
  assert.equal(sky.installable, false)
  assert.equal(sky.configurationRequired, false)
  assert.equal(options.find(item => item.id === COMPUTER_BACKEND).ready, false)
  const selection = createDesktopSelection('skycua')
  assert.equal(selection.computer, false)
  selection.select(COMPUTER_BACKEND)
  assert.equal(selection.previous, 'skycua')
  selection.select(selection.previous)
  assert.equal(selection.current, 'skycua')
})

test('SkyCUA settings save only the HTTP policy root independently of Skydive and the voice provider', () => {
  const text = updateSettingsContent('QWEN_AUDIO_COMPUTER_BASE_URL=https://vision.test\n', {
    agentProtocol: 'skycua', backendUrl: 'http://127.0.0.1:8000/',
  })
  assert.match(text, /SKYCUA_URL=http:\/\/127.0.0.1:8000/)
  assert.match(text, /QWEN_AUDIO_COMPUTER_BASE_URL=https:\/\/vision.test/)
  const settings = parseSettings(text)
  assert.equal(settings.agentProtocol, 'skycua')
  assert.equal(settings.backendUrl, 'http://127.0.0.1:8000')
  assert.equal(settings.backendOwnership, 'owned')
  const sharedEnv = parseEnv(text)
  assert.throws(() => parseArguments(['gateway', 'run'], sharedEnv), /SkyCUA 仅支持桌面版内置 Gateway/)
  assert.equal(parseArguments(['--backend', 'none'], sharedEnv).backend, '')
  assert.equal(sharedEnv.AGENT_PROTOCOL, 'skycua')
  assert.equal(sharedEnv.SKYCUA_URL, settings.backendUrl)
  for (const url of ['', 'ws://invalid', 'https://a:b@test', 'http://test?a=b', 'http://test/#x']) {
    assert.throws(() => normalizeSettings({ agentProtocol: 'skycua', backendUrl: url }))
  }
})
