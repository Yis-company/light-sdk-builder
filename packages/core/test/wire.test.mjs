import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import {
  createClient,
  endpoint,
  withRetry,
  ValidationError,
  ResponseDecodeError,
  UnexpectedStatusError,
  RequestError,
} from '../dist/index.js'

const baseUrl = 'https://example.org'
const config = {
  name: 'file',
  method: 'POST',
  path: '/file',
  input: z.object({ body: z.unknown().optional() }),
  responses: { 200: z.unknown() },
}
function bind(wire, fetch, overrides = {}) {
  return endpoint({ ...config, ...overrides, wire }).bind(
    createClient({ baseUrl, headers: { 'Content-Type': 'application/json' }, fetch }),
  )
}

test('serialize transformed XML once and validate status-specific text', async () => {
  const file = bind(
    {
      accept: 'application/xml',
      serialize: (body, headers) => {
        headers.set('Content-Type', 'application/xml')
        return body
      },
      decode: { 400: 'text' },
    },
    async (url, init) => {
      const req = new Request(url, init)
      assert.equal(req.headers.get('Accept'), 'application/xml')
      assert.equal(req.headers.get('Content-Type'), 'application/xml')
      assert.equal(await req.text(), '<id>7</id>')
      return new Response('bad', { status: 400 })
    },
    {
      input: z.object({ body: z.number().transform((n) => `<id>${n}</id>`) }),
      responses: { 400: z.string().transform((s) => s.length) },
    },
  )
  assert.deepEqual(Object.keys(file), ['call'])
  assert.deepEqual(await file.call({ body: 7 }), { status: 400, ok: false, data: 3 })
})
test('Fetch owns multipart boundaries', async () => {
  const body = new FormData()
  body.append('file', 'abc')
  await bind({ serialize: (b) => b }, async (url, init) => {
    const req = new Request(url, init)
    assert.match(req.headers.get('content-type'), /^multipart\/form-data; boundary=/)
    assert.equal((await req.formData()).get('file'), 'abc')
    return Response.json(null)
  }).call({ body })
})
test('binary, Blob and streams round trip exact bytes', async () => {
  const bytes = new Uint8Array([0, 255, 42])
  for (const [body, decoder] of [
    [bytes, 'arrayBuffer'],
    [new Blob([bytes]), 'blob'],
    [new Blob([bytes]).stream(), 'stream'],
  ]) {
    const file = bind({ serialize: (b) => b, decode: { 200: decoder } }, async (url, init) => {
      const req = new Request(url, init)
      return new Response(req.body)
    })
    const { data } = await file.call({ body })
    if (decoder === 'stream') assert.equal(data.locked, false)
    if (decoder === 'blob') assert.ok(data instanceof Blob)
    assert.deepEqual(new Uint8Array(await new Response(data).arrayBuffer()), bytes)
  }
})
test('empty responses skip decoding and undeclared errors retain their body', async () => {
  for (const [method, status] of [
    ['HEAD', 200],
    ['GET', 204],
    ['GET', 205],
  ]) {
    const file = bind(
      { decode: { [status]: () => assert.fail() } },
      async () => new Response(null, { status }),
      { method, responses: { [status]: z.undefined() } },
    )
    assert.equal((await file.call({})).data, undefined)
  }
  await assert.rejects(
    bind({}, async () => new Response('oops', { status: 500 })).call({}),
    (e) => e instanceof UnexpectedStatusError && e.body === 'oops',
  )
  assert.throws(() => bind({ decode: { 201: 'text' } }), RequestError)
})
test('failed decoding and validation never retry and release unclaimed streams', async () => {
  for (const [decoder, error] of [
    ['stream', ValidationError],
    [
      () => {
        throw new RangeError()
      },
      RangeError,
    ],
    [undefined, ResponseDecodeError],
  ]) {
    let calls = 0,
      cancelled = false
    const file = bind(
      decoder ? { decode: { 200: decoder } } : {},
      withRetry(
        async () => {
          calls++
          return decoder
            ? new Response(
                new ReadableStream({
                  cancel() {
                    cancelled = true
                  },
                }),
              )
            : new Response('invalid')
        },
        { retryOnNetworkError: () => true },
      ),
      { method: 'GET', responses: { 200: z.number() } },
    )
    await assert.rejects(file.call({}), error)
    assert.equal(calls, 1)
    if (decoder) assert.ok(cancelled)
  }
})

test('an undefined decoder uses the JSON default', async () => {
  const file = bind({ decode: { 200: undefined } }, async () => Response.json(42))
  assert.equal((await file.call({})).data, 42)
})

test('JSON validation errors survive an abort during validation', async () => {
  const controller = new AbortController()
  const file = endpoint({
    name: 'read',
    method: 'GET',
    path: '/read',
    responses: {
      200: z.string().refine(() => {
        controller.abort()
        return false
      }),
    },
  }).bind(createClient({ baseUrl, fetch: async () => Response.json('bad') }))
  await assert.rejects(file.call(undefined, { signal: controller.signal }), ValidationError)
})
