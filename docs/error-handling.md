# Error handling

Every failure the SDK raises inherits from `BoomError`, so one `catch` covers all of them and `error.kind` tells you which you got.

| Class              | `kind`      | Raised when                                  |
| ------------------ | ----------- | -------------------------------------------- |
| `BoomApiError`     | `'api'`     | The server answered with a non-2xx status    |
| `BoomNetworkError` | `'network'` | No response at all — DNS, TLS, offline, CORS |
| `BoomTimeoutError` | `'timeout'` | The attempt exceeded `timeoutMs`             |
| `BoomConfigError`  | `'config'`  | The client was built with invalid options    |

An `AbortError` from a signal _you_ aborted passes through untouched — cancelling your own request is not an SDK failure.

## `BoomApiError`

```ts
import { isBoomApiError } from '@boomevents/sdk'

try {
  await boom.events.getEventByIdV1({ id, currencyCode: 'CZK' })
} catch (error) {
  if (!isBoomApiError(error)) throw error

  error.status // 404
  error.statusText // 'Not Found'
  error.method // 'GET'
  error.url // full request URL
  error.body // parsed response body (JSON when the server sent JSON)
  error.code // platform error code, e.g. 'Resource not found.'
  error.validationErrors // { email: ['Email is required'] }
  error.response // untouched Response, body still unread
}
```

The body is read and parsed for you before the error is thrown, so you never have to `await error.response.json()`.

Convenience guards, for the cases you actually branch on:

```ts
error.isUnauthorized // 401
error.isForbidden // 403
error.isNotFound // 404
error.isValidationError // 400 or 422
error.isRateLimited // 429
error.isServerError // >= 500
```

## A realistic handler

```ts
import {
  BoomApiError,
  BoomNetworkError,
  BoomTimeoutError,
} from '@boomevents/sdk'

try {
  return await boom.orders.createDirectOrderV1({
    createDirectOrderOrganizerStorefrontApiCommand: command,
  })
} catch (error) {
  if (error instanceof BoomApiError) {
    if (error.isValidationError) {
      return { formErrors: error.validationErrors }
    }
    if (error.isNotFound) {
      return { error: 'This event is no longer on sale.' }
    }
    if (error.isRateLimited) {
      return { error: 'Too many attempts. Try again in a moment.' }
    }
    throw error
  }

  if (error instanceof BoomTimeoutError || error instanceof BoomNetworkError) {
    return { error: 'The ticketing service is unreachable. Please retry.' }
  }

  throw error
}
```

## Validation errors

The platform returns ASP.NET problem details, and `validationErrors` surfaces the field map directly:

```ts
if (error.isValidationError) {
  for (const [field, messages] of Object.entries(error.validationErrors)) {
    form.setError(field, { message: messages.join(' ') })
  }
}
```

`error.body` keeps the full payload (`type`, `title`, `status`, `detail`, `instance`, `errors`) if you need more than the field map.

## Retries

Idempotent requests retry automatically. Defaults:

|                          |                                              |
| ------------------------ | -------------------------------------------- |
| Attempts after the first | 2                                            |
| Statuses                 | 408, 425, 429, 500, 502, 503, 504            |
| Methods                  | GET, HEAD, OPTIONS, PUT, DELETE              |
| Backoff                  | 300 ms, doubling, capped at 5 s, full jitter |
| `Retry-After`            | Honoured when present                        |

POST and PATCH are excluded on purpose — replaying a half-applied order or payment is worse than surfacing the error.

```ts
// Turn it off
createStorefrontClient({ apiKey, retry: false })

// Or tune it
createStorefrontClient({
  apiKey,
  retry: { attempts: 4, backoffMs: 500, maxBackoffMs: 10_000 },
})
```

The token exchange goes through the same fetcher, so it inherits your `fetch`, the timeout and `onRequest` — but not the retries: it is a `POST`, and POST is not in `methods`. A 503 from the auth endpoint therefore surfaces immediately. Add `'POST'` to `methods` if you would rather have it retried, accepting that order creation becomes retryable too.

A request whose body is a `ReadableStream` is never retried — the stream is already consumed by the time the first attempt fails.

## Timeouts and cancellation

`timeoutMs` (default 30 s) applies **per attempt**, so three attempts can take up to three timeouts plus backoff. Set `timeoutMs: 0` to disable.

Your own signal composes with it:

```ts
const controller = new AbortController()

const promise = boom.events.listEventsV1(
  { currency: 'CZK', pageSize: 50 },
  { signal: controller.signal },
)

controller.abort() // promise rejects with AbortError, not a BoomError
```

In React, abort on unmount — against your own endpoint, since the SDK's credentials never reach the browser:

```ts
useEffect(() => {
  const controller = new AbortController()

  fetch('/api/events?page=1', { signal: controller.signal })
    .then((response) => response.json())
    .then(setEvents)
    .catch((error) => {
      if (error.name !== 'AbortError') setError(error)
    })

  return () => controller.abort()
}, [])
```

## Observing every request

`onRequest` fires once per attempt, including failures, and never throws into your call path:

```ts
const boom = createStorefrontClient({
  apiKey,
  onRequest: ({ method, url, status, durationMs, attempt, error }) => {
    metrics.histogram('boom.request', durationMs, {
      method,
      status: status ?? 'error',
      retry: attempt > 0,
    })
  },
})
```
