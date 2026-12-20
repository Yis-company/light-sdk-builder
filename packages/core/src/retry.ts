import { discardResponse } from './response.js'
export type RetryOptions = {
  maxAttempts?: number
  retryOnNetworkError?: (error: unknown) => boolean
}

const limit = 30_000

function retryAfter(response: Response) {
  const value = response.headers.get('Retry-After')
  if (!value) return 0
  if (/^\d+$/.test(value)) return Number(value) * 1000
  const date = Date.parse(value)
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0
}

function wait(ms: number, signal?: AbortSignal | null) {
  signal?.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, ms)
    function abort() {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', abort, { once: true })
  })
}

/** Only replay bodyless reads. The caller owns the final response. */
export function withRetry(
  send: typeof fetch,
  { maxAttempts = 3, retryOnNetworkError }: RetryOptions = {},
): typeof fetch {
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1)
    throw new RangeError('maxAttempts must be a positive safe integer')
  return async (input, init) => {
    // Requests from another window have a different Request prototype.
    const request = typeof input === 'object' && 'method' in input ? input : undefined
    const signal = init?.signal === undefined ? request?.signal : init.signal
    signal?.throwIfAborted()
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase()
    if (
      maxAttempts === 1 ||
      (method !== 'GET' && method !== 'HEAD') ||
      init?.body != null ||
      request?.body ||
      request?.bodyUsed
    )
      return send(input, init)

    // Node 24 resets referrer settings even when new Request receives no overrides.
    const target = request
      ? init === undefined
        ? request.clone()
        : new Request(request, init)
      : String(input)
    const options = request ? undefined : { ...init, method, headers: new Headers(init?.headers) }
    for (let attempt = 1; ; attempt++) {
      signal?.throwIfAborted()
      let response: Response | undefined
      try {
        response = await send(target, options)
      } catch (error) {
        signal?.throwIfAborted()
        if (
          attempt === maxAttempts ||
          (typeof error === 'object' &&
            error !== null &&
            'name' in error &&
            error.name === 'AbortError') ||
          !retryOnNetworkError?.(error)
        )
          throw error
      }
      let minimum = 0
      if (response) {
        if (signal?.aborted) {
          discardResponse(response)
          signal.throwIfAborted()
        }
        if (
          attempt === maxAttempts ||
          ![429, 502, 503, 504].includes(response.status) ||
          response.bodyUsed ||
          response.body?.locked
        )
          return response
        minimum = retryAfter(response)
        if (minimum > limit) return response
        discardResponse(response)
      }
      const backoff = Math.min(limit, 250 * 2 ** (attempt - 1))
      await wait(Math.max(minimum, backoff * (0.5 + Math.random() / 2)), signal)
    }
  }
}
