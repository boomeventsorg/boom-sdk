# Getting started

## Install

```bash
pnpm add @boomevents/sdk
```

Node 18+ or any runtime with a global `fetch`. The package ships ESM and CJS builds plus full type declarations, and pulls in no runtime dependencies.

## Pick a surface

| You are building                         | Import                       | Covers                                    |
| ---------------------------------------- | ---------------------------- | ----------------------------------------- |
| A ticket shop, event listing, checkout   | `@boomevents/sdk/storefront` | `events`, `orders`, `auth`                |
| An organizer dashboard, back-office tool | `@boomevents/sdk/management` | `events`, `products`, `customers`, `auth` |

Each surface is one OpenAPI document, so the client is flat — `boom.events.listEventsV1()`, not a service-then-class hierarchy. Both are created the same way and share every option below.

```ts
import { createStorefrontClient } from '@boomevents/sdk/storefront'

const boom = createStorefrontClient({
  apiKey: process.env.BOOM_API_KEY!,
})
```

Every request goes to `https://platform.boomevents.org` by default:

```ts
import { BOOM_BASE_URL } from '@boomevents/sdk'
```

## Choosing a gateway

`baseUrl` points the client at development instead. It accepts one of two known hosts, not an arbitrary URL — the first call sends your API key to whatever it names, so a typo or a stale `.env` must not be able to leak it:

```ts
import { BOOM_DEV_BASE_URL } from '@boomevents/sdk'

const boom = createStorefrontClient({ apiKey, baseUrl: BOOM_DEV_BASE_URL })
```

| Export              | Host                                                        |
| ------------------- | ----------------------------------------------------------- |
| `BOOM_BASE_URL`     | `https://platform.boomevents.org` — production, the default |
| `BOOM_DEV_BASE_URL` | `https://platform.boomevents.dev` — development             |
| `BOOM_BASE_URLS`    | both, as a tuple                                            |

Anything else throws `BoomConfigError` while the client is being built, not at the first request.

Coming from an environment variable, a value is a plain `string` and will not typecheck. `asBoomBaseUrl` narrows it, returning `null` when it is not a known gateway:

```ts
import { asBoomBaseUrl, BOOM_BASE_URL } from '@boomevents/sdk'

const baseUrl = asBoomBaseUrl(process.env.BOOM_API_URL) ?? BOOM_BASE_URL
```

The token exchange follows the gateway you pick, so a development key never reaches production and vice versa.

## The one thing to know first: the organizer comes from the key

Every endpoint on both APIs is authenticated, and the organizer — the _tenant_ — is resolved from the bearer token. There is no `tenant` parameter to pass, and no way to read another organizer's data with your key.

Give the client your API key and it does the exchange for you: one `POST /…/v1/auth/token` on the first call, the token reused afterwards, and a fresh one fetched if the platform answers 401. Concurrent calls share a single exchange.

```ts
const boom = createStorefrontClient({ apiKey: process.env.BOOM_API_KEY! })

await boom.events.listEventsV1({ currency: 'CZK' })

boom.tenantId() // the organizer the key belongs to, once a token has been issued
```

The two surfaces issue their own tokens from their own endpoints, so a storefront token is not valid against management and vice versa — that is why they are separate clients.

If you manage tokens yourself, pass `token` instead of `apiKey`; see [authentication](authentication.md).

## Calling an operation

Every client is `client.<api>.<operation>(params, initOverrides?)`.

```ts
const result = await boom.events.listEventsV1({
  currency: 'CZK',
  lang: 'CS',
  pageSize: 20,
  pageNumber: 0, // 0-based — see "Paginated responses" below
})
```

Parameters go in one object, whether they end up in the path, the query or the body. Request bodies arrive as a named property:

```ts
import { CurrencyEnum } from '@boomevents/sdk/storefront'

await boom.orders.createDirectOrderV1({
  createDirectOrderOrganizerStorefrontApiCommand: {
    eventId,
    currency: CurrencyEnum.Czk,
    items: [{ productId, quantity: '2' }], // quantities are strings here
  },
})
```

The second argument is a plain `RequestInit`, forwarded to `fetch`. Use it for per-call cache directives, headers or an `AbortSignal`:

```ts
await boom.events.listEventsV1(
  { currency: 'CZK', pageSize: 20 },
  { signal: AbortSignal.timeout(5_000) },
)
```

## Always send `currency` on the storefront

The storefront prices everything it returns, so the event endpoints need a currency even though the OpenAPI document lists the parameter among the optional ones. A call without it answers `400` with `{"InvalidCurrency": ["Currency is not valid."]}`.

Mind the naming, which differs between list and detail:

```ts
await boom.events.listEventsV1({ currency: 'CZK', lang: 'CS' })
await boom.events.getEventByIdV1({ id, currencyCode: 'CZK', langCode: 'CS' })
```

A three-line wrapper in your own data layer beats remembering it at every call site — see [recipes](recipes.md).

## Paginated responses

List operations return a page envelope, not a bare array:

```ts
const result = await boom.events.listEventsV1({ currency: 'CZK', pageSize: 20 })

result.page // the items
result.actual // current page index — 0-based
result.pages // total pages
result.elements // total items
result.pageSize
result.hasNextPage // no arithmetic needed
result.hasPreviousPage
```

`pageNumber` is **0-based** — the first page is `0`, and `actual` reports the index you got back. URLs are usually nicer 1-based, so convert at the edge:

```ts
const uiPage = Number(searchParams.page ?? 1)

const result = await boom.events.listEventsV1({
  currency: 'CZK',
  pageNumber: uiPage - 1,
  pageSize: 20,
})
```

## Enums

Enums are generated as TypeScript enums, not string unions, so pass the member rather than a bare string:

```ts
import { CurrencyEnum, LangEnum } from '@boomevents/sdk/storefront'

await boom.orders.createDirectOrderV1({
  createDirectOrderOrganizerStorefrontApiCommand: {
    eventId,
    currency: CurrencyEnum.Czk, // not 'CZK'
    lang: LangEnum.Cs,
    items,
  },
})
```

| Enum              | Values                                               | Where                                         |
| ----------------- | ---------------------------------------------------- | --------------------------------------------- |
| `CurrencyEnum`    | `CZK`, `EUR`, `GBP`, `PLN`, `USD`                    | storefront order command                      |
| `LangEnum`        | `CA`, `CS`, `EN`, `DE`, `IT`, `PL`, `RO`, `SK`, `ES` | storefront order command                      |
| `EventStatusV1`   | `Draft`, `Published`, `Hidden`                       | management `events.listEventsV1` filter       |
| `EventTypeV1`     | event type on a management event                     | management responses                          |
| `ProductSortByV1` | `Sorting`, `Name`, `ExternalProductType`             | management `products.listEventProductsV1`     |
| `CountryEnum`     | `CZ`, `ES`, `OT` (other)                             | storefront order command, `invoiceTo.country` |

The query parameters on the storefront event endpoints are plain strings, not enums — `{ currency: 'CZK', lang: 'CS' }` is what those expect.

## Reading values out of responses

**A storefront event carries its products.** One call gives you everything an event page needs:

```ts
const event = await boom.events.getEventByIdV1({
  id,
  currencyCode: 'CZK',
  langCode: 'CS',
})

event.title // already localized to langCode
event.description
event.start // Date, UTC
event.venue?.city
event.imageUrl

for (const product of event.products ?? []) {
  product.name // localized
  product.basePrice // in the requested currency
  product.currency
  product.soldOut
  product.orderableViaApi
  product.maxPerOrder
}
```

`orderableViaApi` is the one to filter on before rendering a buy button: an event or product can be visible and still not orderable through this API — seating events, for instance.

**Pricing options replace `basePrice` when the event has a price list.** `hasPricelist` on the event tells you which case you are in, and the order command wants the ids from the option, not the product:

```ts
for (const option of product.pricingOptions ?? []) {
  option.name
  option.amount
  option.pricingPriceCategoryId // both go into the order item
  option.pricingPriceId
}
```

**Management DTOs are not localized for you.** Where the storefront hands you `title` in the language you asked for, management returns every localization and you pick:

```ts
const event = await boom.events.getEventByIdV1({ eventId, lang: 'CS' })

event.title // localized to `lang`
event.localizations?.find((l) => l.lang === 'EN')?.title

const products = await boom.products.listEventProductsV1({ eventId })
products.page[0].localizations?.find((l) => l.lang === 'CS')?.name
```

**Money is a string in the models** — `basePrice`, `amount`, `vatPercent`. Keep it a string until you format it; parsing to a float and back is how rounding errors get into a receipt.

## Client options

```ts
const boom = createStorefrontClient({
  // Exchanged for a bearer token on the first call. Server-side only.
  apiKey: process.env.BOOM_API_KEY!,

  // Or a token you manage yourself. A function is resolved per request —
  // see docs/authentication.md. Wins over apiKey if both are set.
  token: () => getAccessToken(),

  // Which gateway to call. BOOM_BASE_URL (production) by default; only the
  // known gateways are accepted
  baseUrl: BOOM_DEV_BASE_URL,

  // Merged into every request; per-request headers win
  headers: { 'X-Correlation-Id': correlationId },

  // Sets Accept-Language
  locale: 'cs',

  // Swap the fetch implementation — framework caching, tracing, mocks
  fetch: myFetch,

  // Per attempt, composed with any signal you pass in. 0 disables. Default 30000
  timeoutMs: 30_000,

  // false disables retrying entirely
  retry: {
    attempts: 2,
    backoffMs: 300,
    maxBackoffMs: 5_000,
    statuses: [408, 425, 429, 500, 502, 503, 504],
    methods: ['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE'],
    respectRetryAfter: true,
  },

  // 'same-origin' by default
  credentials: 'omit',

  // Fires for every completed attempt — logging, tracing, metrics
  onRequest: ({ method, url, status, durationMs, attempt, error }) => {
    console.log(`${method} ${url} -> ${status ?? 'ERR'} in ${durationMs}ms`)
  },

  // Extra generated-runtime middleware, appended after the SDK's own
  middleware: [],

  // Node only; browsers forbid setting User-Agent
  userAgent: 'my-storefront/1.0',
})
```

`config` on the client exposes the resolved configuration if you ever need to hand-roll a request the generated classes do not cover.

## Importing types

Models and API classes live on the surface subpath, which keeps identically-named types from the two documents apart:

```ts
import type {
  OrganizerStorefrontApiEventDto,
  OrganizerStorefrontApiProductDto,
} from '@boomevents/sdk/storefront'

import type { ProductV1Dto } from '@boomevents/sdk/management'
```

Both surfaces define `ProblemDetails` and `ApiKeyTokenResponseDto`; importing them from the right subpath is what keeps them distinct.

## Next

- [Authentication](authentication.md) — API keys, tokens, where they may live
- [Error handling](error-handling.md) — what gets thrown, and what to catch
- [Recipes](recipes.md) — listing, ordering, publishing, testing
- [Next.js](nextjs.md) / [Astro](astro.md) — framework wiring
- [API surface](api-surface.md) — all 16 operations
