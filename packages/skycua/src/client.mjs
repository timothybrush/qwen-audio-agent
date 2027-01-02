// SkyCUA HttpPolicy v1. Images are multipart files; metadata is a form field,
// not a file (the official server permits exactly ten files and one field).
function multipart({ observation, history_frames, ...request }) {
  const form = new FormData()
  function image({ width, height, encoding, data }, name) {
    form.append(name, new Blob([data]), name)
    return { width, height, encoding, image: name }
  }
  form.append('metadata', JSON.stringify({
    ...request, observation: image(observation, 'current'),
    history_frames: history_frames.map((f, i) => image(f, 'history_' + i)),
  }))
  return form
}

export class SkyCuaClient {
  constructor({ endpoint, timeoutMs = 300_000, fetchImpl = fetch }) {
    const url = new URL(endpoint)
    if (!['http:', 'https:'].includes(url.protocol) || url.search || url.hash || url.username || url.password) {
      throw Error('Expected a SkyCUA HTTP(S) service root')
    }
    this.base = url.href.replace(/\/+$/, '')
    this.timeoutMs = timeoutMs
    this.fetch = fetchImpl
  }

  async request(path, signal, body) {
    const timeout = AbortSignal.timeout(this.timeoutMs)
    const active = signal ? AbortSignal.any([signal, timeout]) : timeout
    active.throwIfAborted()
    const response = await this.fetch(this.base + path, {
      method: body ? 'POST' : 'GET', body, redirect: 'error', signal: active,
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw Error('SkyCUA ' + path + ' HTTP ' + response.status)
    }
    const result = await response.json()
    active.throwIfAborted()
    return result
  }

  ready(signal) { return this.request('/readyz', signal) }

  async act(request, signal) {
    const result = await this.request('/v1/cua/act', signal, multipart(request))
    if (result?.version !== 1 || result.request_id !== request.request_id) throw Error('Mismatched SkyCUA result')
    if (result.status !== 'ok') {
      const kind = result.failure_kind
      throw Error('SkyCUA prediction failed: ' + (/^[a-z_]{1,40}$/.test(kind ?? '') ? kind : 'unknown'))
    }
    return result
  }
}
