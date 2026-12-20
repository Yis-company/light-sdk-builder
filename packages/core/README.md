# light-sdk-builder

A small ESM SDK builder for existing HTTP APIs. Define endpoints with typed input and status-specific responses, validate through Standard Schema v1, and call them without a framework.

**Beta API.** Install with:

```sh
npm install light-sdk-builder@beta
```

```ts
import { createClient, endpoint, unwrap } from 'light-sdk-builder'
import { z } from 'zod' // npm install zod, or use another Standard Schema validator

const ping = endpoint({
  name: 'ping',
  method: 'GET',
  path: '/ping',
  responses: { 200: z.object({ ready: z.boolean() }) },
}).bind(createClient({ baseUrl: 'https://example.com/api' }))

const data = unwrap(await ping.call())
```

Supports Node 22+, Bun, browsers with Fetch/AbortController, and TypeScript 5.5+. React and TanStack are optional separate dependencies of consumers using an adapter. A validator implementation is supplied by the application.

Prefer `createSdkBuilder<Http>()` and its reusable `procedure` helper for multi-module SDKs. Bind the exported definitions once per instance with `sdk.create({ http, routes, plugins })`; shared definitions contain no runtime client. See [reusable authoring](https://github.com/Yis-company/light-sdk-builder/blob/main/docs/reusable-procedures.md).

For low-level callback-based APIs, `createProcedure(createHttpTransport(fetch))` supplies typed path/input builders, application-defined request context and plain async methods. The callback receives your original HTTP client as `http`, preserving its types, results and errors. Native fetch, up-fetch and custom clients are application choices. Inject an auth bridge fetch function to connect existing auth logic.

Initialize with `createSdk({ routes, transport })`. Optional plugins register at initialization; routes stay framework-neutral.

Exports include `withRetry`, `RetryOptions`, `createSdkBuilder`, `createSdk`, `defineSdkPlugin`, `createProcedure`, `createHttpTransport`, `endpoint`, `createClient`, `createOperation`, `validateSchema`, `serializeQuery`, `captureInput`, `unwrap`, error classes, and their public types. `captureInput` copies plain JSON inputs and rejects values whose JSON representation would lose information; adapters can use it to preserve request snapshots.

- [Getting started and API behavior](https://github.com/Yis-company/light-sdk-builder/blob/main/docs/getting-started.md)
- [Optional TanStack Query package](https://github.com/Yis-company/light-sdk-builder/blob/main/docs/tanstack-query.md)
- [Repository and development](https://github.com/Yis-company/light-sdk-builder)

## XML, files and streams

JSON remains the default. Add `wire` to choose formats. The bound endpoint exposes only `.call()` because a stream cannot be safely cached or replayed.

```ts
const upload = endpoint({
  name: 'files.upload',
  method: 'POST',
  path: '/files',
  input: z.object({ body: z.string() }),
  responses: { 200: z.instanceof(ReadableStream), 400: z.string() },
  wire: {
    accept: 'application/zip',
    serialize(body, headers) {
      headers.set('Content-Type', 'application/xml')
      return body
    },
    decode: { 200: 'stream', 400: 'text' },
  },
}).bind(client)

const result = await upload.call({ body: '<invoice/>' })
if (result.ok) await result.data.pipeTo(destination)
```

The serializer receives the validated, transformed body when present. Return any Fetch `BodyInit`, including bytes, a Blob, FormData or a fresh ReadableStream. Set the media type in the serializer as needed. For FormData the SDK removes Content-Type so Fetch generates the boundary. Stream uploads require Fetch support for half duplex.

Choose `text`, `arrayBuffer`, `blob`, `stream` or a function such as `response => response.formData()` per declared status. The result goes through that status's schema. Omitted decoders use JSON. HEAD, 204 and 205 validate undefined. Undeclared statuses still throw UnexpectedStatusError with JSON or text. Only streaming avoids buffering large files. Consume or cancel returned streams, and release any reader your custom decoder locks.

## Optional retries

```ts
import { withRetry } from 'light-sdk-builder'

const client = createClient({ baseUrl, fetch: withRetry(fetch, { maxAttempts: 3 }) })
```

Only bodyless GET and HEAD retry on 429, 502, 503 or 504. Three attempts total is the default. Set `retryOnNetworkError` to a predicate to opt into specific Fetch rejections. Aborts, decoding and schema failures do not retry. Each delay uses 50–100% of an exponential window starting at 250 ms and capped at 30 seconds. Retry-After seconds or dates set a minimum. A longer wait returns the response immediately. Pass a signal to cancel requests and waits.

With authentication, supply `withRetry(fetch)` to `createAuthBridge` and use the bridge's Fetch in the client. Abort on session changes, including while waiting or reading a stream. One auth replay can double the default budget to six attempts.

Apache-2.0. See LICENSE and NOTICE.
