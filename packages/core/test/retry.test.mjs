import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withRetry } from '../dist/index.js'

const url = 'https://example.org'
const flush = () => new Promise((resolve) => setImmediate(resolve))
test('cancel discarded bodies, respect server seconds and dates, leave final body readable', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
  let calls = 0,
    cancelled = 0
  const send = withRetry(async () => {
    calls++
    if (calls === 3) return new Response('final', { status: 504 })
    return new Response(
      new ReadableStream({
        cancel() {
          cancelled++
        },
      }),
      {
        status: calls === 1 ? 429 : 502,
        headers: { 'Retry-After': calls === 1 ? '1' : new Date(3000).toUTCString() },
      },
    )
  })
  const result = send(new Request(url, { method: 'HEAD' }))
  for (const [i, ms] of [1000, 2000].entries()) {
    await flush()
    t.mock.timers.tick(ms - 1)
    await flush()
    assert.equal(calls, i + 1)
    assert.equal(cancelled, calls)
    t.mock.timers.tick(1)
  }
  assert.equal(await (await result).text(), 'final')
})
test('network errors require opt-in and back off exponentially with jitter', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(Math, 'random', () => 0)
  let calls = 0
  const failure = new TypeError()
  const send = async () => {
    calls++
    throw failure
  }
  await assert.rejects(withRetry(send)(url), failure)
  const pending = withRetry(send, { retryOnNetworkError: (e) => e === failure })(url)
  const rejected = assert.rejects(pending, failure)
  for (const [i, ms] of [125, 250].entries()) {
    await flush()
    t.mock.timers.tick(ms - 1)
    await flush()
    assert.equal(calls, i + 2)
    t.mock.timers.tick(1)
  }
  await rejected
  assert.equal(calls, 4)
})
test('no replay of writes, bodies, used responses, aborts or excessive Retry-After', async () => {
  assert.throws(() => withRetry(fetch, { maxAttempts: 0 }), RangeError)
  for (const init of [{ method: 'POST' }, { body: '' }, undefined, { method: 'PUT' }]) {
    let calls = 0
    await withRetry(async () => {
      calls++
      const r = new Response('busy', { status: 503 })
      if (!init) await r.text()
      return r
    })(url, init)
    assert.equal(calls, 1)
  }
  const busy = new Response('busy', { status: 503, headers: { 'Retry-After': '31' } })
  assert.equal(await (await withRetry(async () => busy)(url)).text(), 'busy')
  const abort = new DOMException('stop', 'AbortError')
  await assert.rejects(
    withRetry(
      async () => {
        throw abort
      },
      { retryOnNetworkError: () => assert.fail() },
    )(url),
    abort,
  )
})
test('abort interrupts backoff', async () => {
  const controller = new AbortController()
  let calls = 0
  const result = withRetry(async () => {
    calls++
    return new Response(null, { status: 503, headers: { 'Retry-After': '30' } })
  })(url, { signal: controller.signal })
  await flush()
  controller.abort()
  await assert.rejects(result, { name: 'AbortError' })
  assert.equal(calls, 1)
})

test('retries keep the original destination and headers when caller inputs change', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const target = new URL('https://one.invalid')
  const headers = new Headers({ 'x-tenant': 'one' })
  const seen = []
  const result = withRetry(async (input, init) => {
    const request = new Request(input, init)
    seen.push([request.url, request.headers.get('x-tenant')])
    return new Response(null, { status: seen.length === 1 ? 503 : 200 })
  })(target, { headers })
  await flush()
  target.hostname = 'two.invalid'
  headers.set('x-tenant', 'two')
  t.mock.timers.tick(250)
  await result
  assert.deepEqual(seen, [
    ['https://one.invalid/', 'one'],
    ['https://one.invalid/', 'one'],
  ])
})

test('wrapping a Request preserves Fetch referrer settings on every attempt', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const original = new Request(url, { referrer: '', referrerPolicy: 'no-referrer' })
  let calls = 0
  const result = withRetry(async (input, init) => {
    // Inspect the dispatched Request directly. Reconstructing it resets these fields on Node 24.
    assert.equal(init, undefined)
    assert.equal(input.referrer, '')
    assert.equal(input.referrerPolicy, 'no-referrer')
    return new Response(null, { status: ++calls === 1 ? 502 : 200 })
  })(original)
  await flush()
  t.mock.timers.tick(250)
  await result
  assert.equal(calls, 2)
})

test('inherited Fetch options and in-flight cancellation survive wrapping', async () => {
  const controller = new AbortController()
  const init = new Request(url, {
    credentials: 'omit',
    redirect: 'error',
    signal: controller.signal,
  })
  let dispatched
  const send = withRetry(async (input, options) => {
    dispatched = new Request(input, options)
    controller.abort()
    return new Response(null)
  })
  await assert.rejects(send(url, init), { name: 'AbortError' })
  assert.equal(dispatched.credentials, 'omit')
  assert.equal(dispatched.redirect, 'error')
  assert.ok(dispatched.signal.aborted)
})

test('retry eligibility and dispatch use the same method snapshot', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let reads = 0
  const init = Object.create({
    get method() {
      return ++reads === 1 ? 'GET' : 'POST'
    },
  })
  const methods = []
  const result = withRetry(async (input, options) => {
    methods.push(new Request(input, options).method)
    return new Response(null, { status: methods.length === 1 ? 503 : 200 })
  })(url, init)
  await flush()
  t.mock.timers.tick(250)
  await result
  assert.deepEqual(methods, ['GET', 'GET'])
  assert.equal(reads, 1)
})

test('HEAD retries preserve inherited credentials and redirect settings', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let reads = 0
  const init = Object.create({
    credentials: 'omit',
    redirect: 'error',
    get method() {
      return ++reads === 1 ? 'HEAD' : 'POST'
    },
  })
  const seen = []
  const result = withRetry(async (input, options) => {
    const request = new Request(input, options)
    seen.push([request.method, request.credentials, request.redirect])
    return new Response(null, { status: seen.length === 1 ? 503 : 200 })
  })(url, init)
  await flush()
  t.mock.timers.tick(250)
  assert.equal((await result).status, 200)
  assert.equal(reads, 1)
  assert.deepEqual(seen, Array(2).fill(['HEAD', 'omit', 'error']))
})

test('injected Fetch receives a URL string and its custom options on every attempt', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const seen = []
  const result = withRetry(async (input, init) => {
    seen.push([input, init?.next?.revalidate])
    return new Response(null, { status: seen.length === 1 ? 503 : 200 })
  })(url + '/report', { next: { revalidate: 60 } })
  await flush()
  t.mock.timers.tick(250)
  await result
  assert.deepEqual(seen, Array(2).fill([url + '/report', 60]))
})
