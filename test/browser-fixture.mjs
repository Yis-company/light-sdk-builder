import { createClient, endpoint, withRetry } from 'light-sdk-builder'
const schema = {
  '~standard': { version: 1, vendor: 'browser-fixture', validate: (value) => ({ value }) },
}
window.sdkSmoke = (async () => {
  const requests = []
  const headers = { 'X-Workspace': '7' }
  const client = createClient({
    baseUrl: 'https://fixture.invalid/api',
    keyContext: [7],
    headers,
    fetch: async (url, init) => {
      requests.push({ url, workspace: init.headers.get('X-Workspace') })
      return Response.json({ name: 'Ada' })
    },
  })
  const read = endpoint({
    name: 'user',
    method: 'GET',
    path: '/users/:id',
    input: schema,
    responses: { 200: schema },
  }).bind(client)
  const value = await read.call({ params: { id: 'a/b' } })
  const prepared = await read.prepare({ params: { id: 'a/b' } })
  headers['X-Workspace'] = '9'
  await prepared.call()
  const controller = new AbortController()
  controller.abort()
  let cancelled = false
  try {
    await read.call({ params: { id: '1' } }, { signal: controller.signal })
  } catch (error) {
    cancelled = error.name === 'AbortError'
  }
  const nativeEndpoint = endpoint({
    name: 'native-fetch',
    method: 'GET',
    path: '/native',
    responses: { 200: schema },
  })
  const nativeDefault = await nativeEndpoint
    .bind(createClient({ baseUrl: 'https://fixture.invalid/api' }))
    .call()
  const nativeInjected = await nativeEndpoint
    .bind(
      createClient({ baseUrl: 'https://fixture.invalid/api', fetch: withRetry(globalThis.fetch) }),
    )
    .call()
  const frame = document.createElement('iframe')
  document.documentElement.append(frame)
  const foreign = new frame.contentWindow.Request('https://api.invalid/users/1', {
    headers: { 'X-Tenant': 'one' },
  })
  const attempts = []
  await withRetry(async (input, init) => {
    const request = new Request(input, init)
    attempts.push([request.url, request.headers.get('X-Tenant')])
    return new Response(null, { status: attempts.length === 1 ? 503 : 200 })
  })(foreign)
  frame.remove()
  const upload = endpoint({
    name: 'multipart',
    method: 'POST',
    path: '/form',
    input: schema,
    responses: { 200: schema },
    wire: { serialize: (body) => body, decode: { 200: 'text' } },
  }).bind(
    createClient({
      baseUrl: 'https://fixture.invalid',
      headers: { 'Content-Type': 'application/json' },
      fetch: async (url, init) => {
        const form = await new Request(url, init).formData()
        return new Response(form.get('message'))
      },
    }),
  )
  const body = new FormData()
  body.append('message', '<hello/>')
  const xml = (await upload.call({ body })).data
  const localeKey = (await read.prepare({ params: { id: 'a/b' }, query: { ch: 1, h: 2 } })).key
  return {
    attempts,
    xml,
    value,
    requests,
    cancelled,
    key: prepared.key,
    nativeDefault,
    nativeInjected,
    localeKey,
  }
})()
