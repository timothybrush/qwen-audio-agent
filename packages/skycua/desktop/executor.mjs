import { setTimeout as wait } from 'node:timers/promises'
import { capture } from './capture.mjs'
import { createInput, loadNativeInput } from './native-input.mjs'
import { capabilities } from '../src/actions.mjs'

// Map OSWorld desktop conventions to macOS, never evaluate tool text as code.
function macInput(action) {
  if (action.op === 'navigate_back') return { op: 'hotkey', keys: ['cmd', '['] }
  if (action.op === 'navigate_home') return { op: 'hotkey', keys: ['cmd', 'space'] }
  if (action.op !== 'hotkey') return action
  const chord = action.keys.join('+').toLowerCase()
  if (chord === 'alt+tab') return { op: 'hotkey', keys: ['cmd', 'tab'] }
  if (chord === 'alt+f4') return { op: 'hotkey', keys: ['cmd', 'w'] }
  if (/^(ctrl|control)\+(shift\+)?([a-z]|enter)$/.test(chord)) {
    return { op: 'hotkey', keys: ['cmd', ...action.keys.slice(1)] }
  }
  return action
}

export function createMacDesktop(options) {
  const { screen, desktopCapturer, systemPreferences, post = loadNativeInput(), owner = 'Electron' } = options
  let leased = false
  return {
    capabilities,
    open() {
      if (leased) throw Error('Desktop already in use')
      if (systemPreferences.getMediaAccessStatus('screen') !== 'granted') throw Error(owner + ' 缺少屏幕录制权限')
      const input = createInput(post, owner, options)
      leased = true
      let view, active = true
      function close() {
        if (!active) return
        active = false
        view = null
        try { input.release() } finally { leased = false }
      }
      function check(signal) {
        signal.throwIfAborted()
        if (!active) throw Error('Desktop lease ended')
      }
      return {
        close,
        async capture(signal) {
          check(signal)
          view = null
          const display = screen.getPrimaryDisplay()
          const frame = await capture(desktopCapturer, display)
          check(signal)
          view = { width: frame.width, height: frame.height, display: display.id,
            w: display.size.width, h: display.size.height }
          return frame
        },
        async execute(actions, signal) {
          check(signal)
          const current = view
          view = null
          if (!current) throw Error('No fresh desktop observation')
          const valid = () => {
            const display = screen.getPrimaryDisplay()
            return active && !signal.aborted && display.id === current.display &&
              display.size.width === current.w && display.size.height === current.h
          }
          const plan = actions.map(macInput)
          input.validate(plan, current)
          for (const action of plan) {
            check(signal)
            if (!valid()) throw Error('Display changed since capture')
            if (action.op === 'wait') await wait(action.ms, undefined, { signal })
            else await input.execute(action, current, valid)
          }
        },
      }
    },
  }
}
