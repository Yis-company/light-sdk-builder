import { endpoint, createClient, withRetry } from 'light-sdk-builder'
import { z } from 'zod'
const client = createClient({ baseUrl: 'https://example.org', fetch: withRetry(fetch) })
const config = {
  name: 'file',
  method: 'POST',
  path: '/file',
  input: z.object({ body: z.number().transform(String) }),
  responses: { 200: z.string().transform(Number), 400: z.string() },
} as const
const file = endpoint({
  ...config,
  wire: {
    serialize: (body, headers) => {
      headers.set('Content-Type', 'application/xml')
      return body.toUpperCase()
    },
    decode: { 200: 'text', 400: (response) => response.text() },
  },
}).bind(client)
const result = await file.call({ body: 1 })
if (result.status === 200) result.data.toFixed()
else result.data.toUpperCase()
// @ts-expect-error input precedes transformation
file.call({ body: '1' })
// @ts-expect-error wire endpoints have no key
file.key({ body: 1 })
// @ts-expect-error wire endpoints cannot be replayed
file.prepare({ body: 1 })
// @ts-expect-error undeclared status
endpoint({ ...config, wire: { decode: { 201: 'text' } } })
// @ts-expect-error invalid decoder
endpoint({ ...config, wire: { decode: { 200: 'bytes' } } })
// @ts-expect-error not a Fetch body
endpoint({ ...config, wire: { serialize: () => 42 } })
