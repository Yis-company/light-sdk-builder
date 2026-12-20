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
  const base = document.createElement('base')
  base.href = 'https://api.invalid/team-a/'
  document.head.append(base)
  const destinations = []
  await withRetry(async (input, init) => {
    destinations.push(new Request(input, init).url)
    base.href = 'https://api.invalid/team-b/'
    return new Response(null, { status: destinations.length === 1 ? 503 : 200 })
  })('report')
  base.remove()
  const upload = endpoint({
    name: 'multipart',
    method: 'POST',
    path: '/form',
    input: schema,
    responses: { 200: schema },
    wire: {
      serialize: (body, headers) => {
        if ('getReader' in body) headers.set('Content-Type', 'application/octet-stream')
        return body
      },
      decode: { 200: 'text' },
    },
  }).bind(
    createClient({
      baseUrl: 'https://fixture.invalid',
      headers: { 'Content-Type': 'application/json' },
      fetch: async (url, init) => {
        const request = new Request(url, init)
        if (request.headers.get('content-type')?.startsWith('application/octet-stream'))
          return new Response(await request.text())
        const form = await request.formData()
        return new Response(form.get('message'))
      },
    }),
  )
  const body = new frame.contentWindow.FormData()
  body.append('message', '<hello/>')
  const xml = (await upload.call({ body })).data
  const stream = new frame.contentWindow.ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('streamed'))
      controller.close()
    },
  })
  const streamed = (await upload.call({ body: stream })).data
  frame.remove()
  const localeKey = (await read.prepare({ params: { id: 'a/b' }, query: { ch: 1, h: 2 } })).key
  return {
    attempts,
    destinations,
    streamed,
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
