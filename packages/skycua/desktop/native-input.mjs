import { createRequire } from 'node:module'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'

const launch = promisify(execFile)

export function loadNativeInput() {
  return createRequire(import.meta.url)('../dist/pixel-input.node')
}

const codes = {
  a:0,s:1,d:2,f:3,h:4,g:5,z:6,x:7,c:8,v:9,b:11,q:12,w:13,e:14,r:15,y:16,t:17,
  1:18,2:19,3:20,4:21,6:22,5:23,'=':24,9:25,7:26,'-':27,8:28,0:29,']':30,o:31,u:32,
  '[':33,i:34,p:35,enter:36,return:36,l:37,j:38,"'":39,k:40,';':41,'\\':42,',':43,
  '/':44,n:45,m:46,'.':47,tab:48,space:49,'`':50,backspace:51,escape:53,esc:53,
  cmd:55,shift:56,alt:58,ctrl:59,home:115,pageup:116,delete:117,end:119,pagedown:121,
  left:123,right:124,down:125,up:126,f1:122,f2:120,f3:99,f4:118,f5:96,f6:97,
  f7:98,f8:100,f9:101,f10:109,f11:103,f12:111,
}
const flags = { cmd:1<<20, shift:1<<17, alt:1<<19, ctrl:1<<18 }
function keyName(value) {
  if (value === ' ') return 'space'
  if (value === '\t') return 'tab'
  if (value === '\n' || value === '\r') return 'enter'
  if (typeof value !== 'string') throw Error('Expected a key name')
  const name = value.trim().toLowerCase().replace(/^arrow/, '').replace(/_[lr]$/, '')
    .replace(/^(?:command|meta|commandorcontrol|win|windows|super|⌘)$/, 'cmd')
    .replace(/^option$/, 'alt').replace(/^control$/, 'ctrl')
    .replace(/^forwarddelete$/, 'delete').replace(/^back_space$/, 'backspace')
    .replace(/^(pgup|prior|page_up)$/, 'pageup').replace(/^(pgdn|next|page_down)$/, 'pagedown')
  if (!Object.hasOwn(codes, name)) throw Error('Unknown key: ' + name)
  return name
}
function hotkeyKeys(value) {
  const names = typeof value === 'string' ? value.split('+') : value
  if (!Array.isArray(names) || !names.length || names.length > 128) throw Error('Expected 1–128 keys')
  // Validate the complete chord before pressing even the first modifier.
  return [...new Set(names.map(keyName))]
}
function integer(value, low, high) {
  if (!Number.isInteger(value) || value < low || value > high) throw Error('Invalid coordinate or input value')
  return value
}
export function createInput(post, owner = 'Electron', { screen, clipboard } = {}) {
  const held = new Set()
  const mask = () => [...held].reduce((m,k) => m | (flags[k] || 0), 0)
  const mouse = (op, ...args) => {
    const mods = mask()
    if (mods) post(op, args[0], args[1], args[2] ?? 0, args[3] ?? 0, mods)
    else post(op, ...args)
  }
  function key(name, down) {
    if (down) held.add(name)
    else held.delete(name)
    post(down ? 6 : 7, codes[name], mask())
  }
  let drag
  function move(p) {
    if (!drag) return mouse(1, ...p)
    drag = [...p, drag[2], 1]
    mouse(4, ...drag)
  }
  function release() {
    if (drag) mouse(3, ...drag)
    drag = null
    for (const name of [...held].reverse()) key(name, false)
  }

  // Validate the entire sequence, including platform key names and held
  // buttons, before the first event (not merely each event as it arrives).
  function validate(actions, view) {
    let down = drag?.[2]
    const point = (x, y) => {
      integer(x, 0, view.width - 1)
      integer(y, 0, view.height - 1)
    }
    for (const a of actions) {
      const button = integer(['left','right','middle'].indexOf(a.button ?? 'left'), 0, 2)
      if (a.x != null || a.y != null) point(a.x, a.y)
      switch (a.op) {
        case 'wait': integer(a.ms, 0, 30000); break
        case 'open_app':
          if (typeof a.app !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,79}$/u.test(a.app)) throw Error('Invalid app name')
          break
        case 'move': point(a.x, a.y); break
        case 'mouse_down': case 'click': case 'drag':
          if (down != null) throw Error('Mouse button already held')
          if (a.op === 'mouse_down') down = button
          if (a.op === 'click') integer(a.count ?? 1, 1, 3)
          if (a.op === 'drag') point(a.to_x, a.to_y)
          break
        case 'mouse_up':
          if (down !== button) throw Error('No matching held mouse button')
          down = undefined
          break
        case 'scroll': integer(a.dx ?? 0,-245760,245760); integer(a.dy ?? 0,-245760,245760); break
        case 'press': case 'key_down': case 'key_up': keyName(a.key); break
        case 'hotkey': hotkeyKeys(a.keys); break
        case 'text': case 'copy':
          if (typeof a.text !== 'string' || a.text.length > 65536) throw Error('Expected up to 65536 characters')
          if (a.op === 'copy') {
            if (!clipboard?.writeText) throw Error('Clipboard unavailable')
          }
          break
        default: throw Error('Unsupported SkyCUA action')
      }
    }
  }
  async function execute(a, view, valid) {
    // Check in the process posting the event, including when a long
    // drag or text operation resumes. Never cache the launch-time grant.
    const check = () => {
      if (!valid()) throw Error('Computer mode ended')
      if (!post(0)) {
        const error = Error('请在 macOS「系统设置 → 隐私与安全性 → 辅助功能」中允许 ' + owner + ' 控制电脑，然后重新下达指令。')
        error.code = 'input_permission_denied'
        throw error
      }
    }
    check()
    const point = (x,y) => [
      Math.floor(integer(x,0,view.width-1)*view.w/view.width),
      Math.floor(integer(y,0,view.height-1)*view.h/view.height),
    ]
    const button = integer(['left','right','middle'].indexOf(a.button ?? 'left'),0,2)
    const start = () => {
      if (a.x != null || a.y != null) return point(a.x, a.y)
      const { x, y } = screen.getCursorScreenPoint()
      return [integer(x, 0, view.w - 1), integer(y, 0, view.h - 1)]
    }
    switch (a.op) {
      case 'open_app': return launch('/usr/bin/open', ['-a', a.app], { timeout: 5000 })
      case 'mouse_down': {
        const p = start()
        if (a.x != null) move(p)
        drag = [...p, button, 1]
        mouse(2, ...drag)
        return
      }
      case 'mouse_up':
        if (a.x != null) move(start())
        mouse(3, ...drag)
        drag = null
        return
      case 'move': return move(point(a.x,a.y))
      case 'click': {
        const p = start()
        const count = integer(a.count ?? 1,1,3)
        move(p)
        for (let i=1;i<=count;i++) {
          mouse(2,...p,button,i)
          mouse(3,...p,button,i)
        }
        return
      }
      case 'drag': {
        const p = start()
        const end = point(a.to_x,a.to_y)
        move(p)
        drag = [...p,button,1]
        mouse(2,...drag)
        try {
          for (let i=1;i<=10;i++) {
            await delay(8)
            check()
            drag = [...p.map((v,j)=>Math.round(v+(end[j]-v)*i/10)),button,1]
            mouse(4,...drag)
          }
        } finally { if (drag) mouse(3,...drag); drag = null }
        return
      }
      case 'scroll':
        if (a.x != null || a.y != null) move(point(a.x,a.y))
        return mouse(5,integer(a.dx ?? 0,-245760,245760),integer(a.dy ?? 0,-245760,245760))
      case 'key_down': case 'key_up': {
        const name = keyName(a.key)
        if (held.has(name) !== (a.op === 'key_down')) key(name, a.op === 'key_down')
        return
      }
      case 'copy': return clipboard.writeText(a.text)
      case 'text':
        if (typeof a.text !== 'string' || a.text.length > 65536) throw Error('Expected up to 65536 characters')
        for (const [index, chunk] of (a.text.match(/.{1,14}/gsu) || []).entries()) {
          if (index) {
            await delay(4)
            check()
          }
          post(6,0,mask(),0,0,chunk)
          post(7,0,mask(),0,0,chunk)
        }
        return
      case 'press': case 'hotkey': {
        const keys = a.op === 'press' ? [keyName(a.key)] : hotkeyKeys(a.keys)
        const pressed = keys.filter(k => !held.has(k))
        try { for (const k of pressed) key(k,true) }
        finally { for (const k of pressed.reverse()) if (held.has(k)) key(k,false) }
        return
      }
      default: throw Error('Unknown desktop action')
    }
  }
  return { validate, execute, release }
}
