import { execFileSync } from 'node:child_process'
import { statSync } from 'node:fs'

// Development only. The signed app ships its own universal addon.
if (process.platform === 'darwin') {
  const cwd = new URL('../', import.meta.url)
  const modified = file => statSync(new URL(file, cwd), { throwIfNoEntry: false })?.mtimeMs ?? 0
  try {
    if (modified('dist/pixel-input.node') < Math.max(modified('native/pixel-input.cc'), modified('scripts/build-pixel-input.sh'))) {
      execFileSync('/bin/sh', ['scripts/build-pixel-input.sh'], { cwd, stdio: 'inherit' })
    }
  } catch {
    console.warn('SkyCUA native input unavailable. Continuing without SkyCUA.')
  }
}
