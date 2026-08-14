# Architecture

## Layers

```
your app
   │
   ├─ @boomevents/sdk/storefront ── createStorefrontClient
   ├─ @boomevents/sdk/management ── createManagementClient
   │        │
   │        └─ src/<surface>/index.ts   generated barrel: API classes + models + factory
   │                │
   ├─ @boomevents/sdk ─ src/core/        hand-written: config, api-key, fetcher, middleware, errors
   │                │
   └────────────────┴─ src/generated/   openapi-generator, typescript-fetch, 2 documents
                              │
                              └─ fetch
```

Three tiers, and the boundaries matter:

| Tier                               | Source              | Regenerated          | Hand-edited |
| ---------------------------------- | ------------------- | -------------------- | ----------- |
| `src/generated`                    | `pnpm run generate` | Every run, wholesale | Never       |
| `src/storefront`, `src/management` | `pnpm run barrels`  | Every run            | Never       |
| `src/core`, `src/index.ts`         | Written by hand     | —                    | Yes         |

Anything hand-written that lives in the first two tiers is lost on the next generation. Everything durable belongs in `src/core`.

## Two documents, not twenty-five

The platform serves a small, versioned pair of OpenAPI documents at `/custom-openapi` for external integrators — `organizer-storefront` and `organizer-management` — rather than the per-service internal swagger. That is what this SDK generates from, and it is why the clients are flat: one document per surface means `boom.events.listEventsV1()` with no service level in between.

The two are separate packages' worth of code on purpose. They authenticate against different token endpoints, and a storefront bundle should never contain management operations.

## Why no domain facade

A hand-written `boom.events.list()` over `events.listEventsV1()` reads better — right up until the platform ships `listEventsV2` and the facade quietly serves the old contract. The generated classes track the API by construction; a facade tracks it only as long as someone maintains it.

So the generated surface is exposed as-is, and the hand-written layer covers only what generation cannot: configuration, authentication, transport concerns and error shape. If a project wants nicer names or a defaulted `currency`, a wrapper in _that_ project is cheap, local and easy to keep honest — see [recipes](recipes.md).

## How a call flows

```
client.events.listEventsV1(params)
  │
  ├─ generated EventsApi builds url + init
  │
  ├─ pre middleware
  │     └─ auth: resolve token (exchanging the API key on first use), set Authorization
  │
  ├─ configuration.fetchApi  ← src/core/fetcher.ts
  │     ├─ compose caller signal with per-attempt timeout
  │     ├─ call the caller's fetch
  │     ├─ retry idempotent methods on 429/5xx, honouring Retry-After
  │     └─ onRequest for every attempt
  │
  ├─ post middleware
  │     ├─ user middleware sees the raw Response
  │     ├─ 401 -> drop the cached token, exchange again, replay once
  │     └─ error: non-2xx -> parse body -> throw BoomApiError
  │
  └─ generated code deserializes the body -> typed result
```

`onError` on the same middleware rethrows whatever the fetcher produced. Without it the generated runtime would wrap `BoomTimeoutError` and `BoomNetworkError` in its own `FetchError` and callers would lose the type.

## Why the API key layer exists at all

The exchange is four lines of `fetch`, so the value is not in doing it — it is in doing it once. `src/core/api-key.ts` caches the token, shares a single in-flight exchange between concurrent callers, exposes the organizer id the platform returns, and hands the retry middleware a `reset()` so a 401 can re-exchange instead of failing.

There is deliberately no timer and no proactive refresh: predicting expiry means trusting a clock the SDK does not control, while reacting to a 401 is always correct. The cost is one wasted request per token lifetime.

The exchange goes through the same fetcher as everything else, so it inherits the caller's `fetch`, the timeout and `onRequest` rather than quietly bypassing them. It does _not_ inherit the retries: the exchange is a `POST`, and `POST` is absent from the default `methods` list, so a 503 from the auth endpoint surfaces immediately. See [error handling](error-handling.md#retries).

## Why per-surface `Configuration`

`typescript-fetch` emits a `runtime.ts` per document, so there are two distinct `Configuration` classes. They look identical but each has a private field, which makes them nominally incompatible in TypeScript — an instance from `storefront` cannot be passed where `management` expects one.

`ConfigurationParameters`, on the other hand, is a plain interface. So `createBoomConfig` produces one parameters object and each surface barrel feeds it to _its own_ `Configuration`:

```ts
const { configuration } = createBoomConfig(options, 'storefront')
const config = new Configuration(configuration) // storefront's own class
```

`src/core/types.ts` mirrors those runtime interfaces so the core layer never imports from either generated surface. `surface` is also what picks the auth path, which is the one place the two documents genuinely differ.

## Why subpath exports

Both documents define `ProblemDetails` and `ApiKeyTokenResponseDto`. A single flat barrel would either clash or need mangled names, so each surface gets its own entry point.

This also means a storefront bundle never contains management code — different entry points, different module graphs.

## Lazy API classes

`createStorefrontClient` exposes each API class as a memoized getter, so constructing a client instantiates nothing:

```ts
get events() {
    return memoize('events', () => new EventsApi(config))
}
```

With three or four classes per surface the saving is small; the reason to keep it is that the cost of a client is then genuinely zero, so module-scope clients are safe in serverless handlers.

## Retry policy

Only idempotent methods (GET, HEAD, OPTIONS, PUT, DELETE) retry by default. Replaying a POST that created an order is worse than surfacing the error, and the platform does not offer idempotency keys.

Backoff is exponential with full jitter, capped, and yields to `Retry-After` when the server sends it. A request whose body is a `ReadableStream` never retries — the stream is gone after the first attempt.

The 401 re-exchange is separate from this and deliberately narrower: one replay, only when the SDK owns the token, and never in a loop.

## What this package deliberately does not do

- **Caching.** Frameworks do it better and with more context. `fetch` is swappable precisely so Next's cache or your own can wrap it.
- **Session management.** It exchanges an API key; it does not know your users. A `token` function is the hook for anything else.
- **React hooks.** They would serve React and nobody else; this SDK targets Astro and Next equally — and with the key server-side, data reaches components through your own endpoints anyway.
- **Retrying writes.** See above.
