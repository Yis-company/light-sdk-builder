import { discardResponse } from './response.js'
export type RetryOptions = {
  maxAttempts?: number
  retryOnNetworkError?: (error: unknown) => boolean
}

const maxDelayMs = 30_000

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

// Fetch reads inherited dictionary members too. Keep custom options from the
// injected client and evaluate each getter only once, before deciding to retry.
function snapshotInit(init: RequestInit): RequestInit {
  const options = { ...init }
  for (const key of [
    'body',
    'cache',
    'credentials',
    'headers',
    'integrity',
    'keepalive',
    'method',
    'mode',
    'priority',
    'redirect',
    'referrer',
    'referrerPolicy',
    'signal',
    'window',
  ] as const) {
    if (!Object.hasOwn(options, key) && key in init) Reflect.set(options, key, init[key])
  }
  return options
}

function resolveUrl(input: RequestInfo | URL) {
  const base = globalThis.document?.baseURI ?? globalThis.location?.href
  return base ? new URL(String(input), base).href : String(input)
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
    const options = init && snapshotInit(init)
    const signal = options?.signal === undefined ? request?.signal : options.signal
    signal?.throwIfAborted()
    if (maxAttempts === 1 || request?.body || request?.bodyUsed) return send(input, options)
    const method = (options?.method ?? request?.method ?? 'GET').toUpperCase()
    if ((method !== 'GET' && method !== 'HEAD') || options?.body != null)
      return send(input, options)

    // Preserve the caller's Request implementation or send a stable URL string.
    const target = request ? request.clone() : resolveUrl(input)
    if (options?.headers !== undefined) options.headers = new Headers(options.headers)
    for (let attempt = 1; ; attempt++) {
      signal?.throwIfAborted()
      let response: Response | undefined
      try {
        response = await send(target, options && { ...options })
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
        if (minimum > maxDelayMs) return response
        discardResponse(response)
      }
      const backoff = Math.min(maxDelayMs, 250 * 2 ** (attempt - 1))
      await wait(Math.max(minimum, backoff * (0.5 + Math.random() / 2)), signal)
    }
  }
}
