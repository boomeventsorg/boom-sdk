# Recipes

Working patterns for the things most storefronts and back-offices need. All of them assume a server-side module holding the clients:

```ts
// src/lib/boom.ts
import { createStorefrontClient } from '@boomevents/sdk/storefront'
import { createManagementClient } from '@boomevents/sdk/management'

const apiKey = process.env.BOOM_API_KEY!

export const storefront = createStorefrontClient({ apiKey })
export const management = createManagementClient({ apiKey })
```

The organizer is resolved from the key, so no call below passes a tenant.

Module scope works wherever `process.env` is readable while modules evaluate — Node, and Next.js in both runtimes. Astro and Cloudflare need the client built on first use instead; [the Astro guide](astro.md#build-the-client-on-first-use-not-at-import) shows that shape, and every recipe below reads the same with `storefront()` in place of `storefront`.

## Default the currency once

The storefront event endpoints need a `currency`, and they spell it differently on list and detail. Bake both into your own data layer rather than remembering them at every call site:

```ts
const CURRENCY = 'CZK'
const LANG = 'CS'

export const listEvents = (params: ListEventsV1Request = {}) =>
  storefront.events.listEventsV1({ currency: CURRENCY, lang: LANG, ...params })

export const getEvent = (id: string) =>
  storefront.events.getEventByIdV1({
    id,
    currencyCode: CURRENCY,
    langCode: LANG,
  })
```

`ListEventsV1Request` comes from `@boomevents/sdk/storefront`, so the wrapper keeps every filter the operation supports.

## List events on sale

```ts
const result = await listEvents({
  startFrom: new Date(),
  isOrderableViaApi: true,
  pageSize: 20,
  pageNumber: 0, // 0-based
})

for (const event of result.page) {
  console.log(event.title, event.start, event.venue?.city)
}
```

Filters worth knowing: `startFrom` / `startTo`, `endFrom` / `endTo`, `isOrderable`, `isOrderableViaApi`, `salesChannel`, `lang`, `currency`.

`isOrderableViaApi` is the one that matters before you render a buy button — an event can be published and still not orderable through this API.

## Walk every page

```ts
async function* allEvents(pageSize = 100) {
  let pageNumber = 0 // 0-based

  for (;;) {
    const result = await listEvents({ pageNumber, pageSize })

    yield* result.page

    pageNumber += 1
    if (pageNumber >= result.pages) return
  }
}

for await (const event of allEvents()) {
  // ...
}
```

Pages are sequential on purpose — firing them in parallel invites rate limiting, and the retry defaults are tuned for one request at a time.

## One event, with its products

The detail call returns the products inline, so an event page is a single request:

```ts
const event = await getEvent(eventId)

const onSale = (event.products ?? []).filter(
  (product) => product.orderableViaApi && !product.soldOut,
)

for (const product of onSale) {
  product.name
  product.basePrice // in the currency you asked for
  product.maxPerOrder
  product.orderableUntil
}
```

When `event.hasPricelist` is true, the price lives on the pricing options instead, and their ids are what an order needs:

```ts
const option = product.pricingOptions?.[0]

option?.amount
option?.pricingPriceCategoryId
option?.pricingPriceId
```

## Place a direct order

One call, no basket: items, customer, and the platform answers with an order number and a payment link.

```ts
import { CurrencyEnum, LangEnum } from '@boomevents/sdk/storefront'

const order = await storefront.orders.createDirectOrderV1({
  createDirectOrderOrganizerStorefrontApiCommand: {
    eventId,
    currency: CurrencyEnum.Czk,
    lang: LangEnum.Cs,
    items: [
      {
        productId,
        quantity: '2', // a string, like every numeric field on this API
        assignationName: null,
        // Only for events with a price list — take them from pricingOptions
        pricingPriceCategoryId: null,
        pricingPriceId: null,
      },
    ],
    customer: {
      email: 'buyer@example.com',
      firstName: 'Jana',
      lastName: 'Nováková',
      phone: '+420777123456',
    },
    discountCode: null,
  },
})

order.orderNumber
order.totalAmount
order.redirectLink // send the buyer here to pay
```

`invoiceTo` carries billing details (`name`, `vatPayer`, `country`, `street`, `city`, `zipCode`, tax numbers) when the buyer wants an invoice.

The order call is a POST, so it is never retried automatically — a rejection surfaces as `BoomApiError` with the field map in `validationErrors`. See [error handling](error-handling.md) for the shape a checkout form wants.

## Create an event, then publish it

```ts
const created = await management.events.createEventV1({
  createEventV1Request: {
    start: new Date('2026-09-01T18:00:00Z'),
    end: new Date('2026-09-01T22:00:00Z'),
    orderableFrom: new Date(),
    orderableUntil: new Date('2026-09-01T18:00:00Z'),
    timeZone: 'Europe/Prague',
    localizations: [
      { lang: 'CS', title: 'Letní koncert', description: 'Na zahradě.' },
      { lang: 'EN', title: 'Summer concert' },
    ],
    venue: { city: 'Praha', fullAddress: 'Náměstí Míru 1', country: 'CZ' },
    products: [
      {
        localizations: [{ lang: 'CS', name: 'Vstupenka' }],
        visible: true,
        visibleOnline: true,
        visibleCashDesk: false,
        assignationRequired: false,
        quantityMax: 200,
        quantityMaxPerOrder: 10,
        vatPercent: '21',
        basePrices: [{ amount: '450', currency: 'CZK' }],
      },
    ],
  },
})

await management.events.publishEventV1({
  eventId: created.id,
  publishRequest: { published: true },
})
```

`createEventV1` accepts products inline, which saves a round trip for the common case. `created.connectUrl` and `created.workspaceUrl` link into the BOOM apps if your dashboard wants to hand off.

Visibility is separate from publishing — a published event can still be hidden from listings:

```ts
await management.events.setEventVisibilityV1({
  eventId,
  setVisibilityRequest: { hidden: true },
})
```

## Update an event or a product

Both updates are PATCH-shaped: send the groups you are changing, leave the rest out.

```ts
await management.events.updateEventV1({
  eventId,
  updateEventV1Request: {
    markedAsSoldOut: true,
    dates: {
      start: newStart,
      end: newEnd,
      orderableFrom,
      orderableUntil,
      timeZone: 'Europe/Prague',
    },
  },
})

await management.products.updateEventProductV1({
  eventId,
  productId,
  updateProductV1Request: {
    visibleOnline: false,
    quantities: { quantityMax: 300 },
    basePrices: [{ amount: '490', currency: 'CZK' }],
  },
})
```

Note that `dates` is all-or-nothing — the group requires `start`, `end`, `orderableFrom` and `orderableUntil` together, so read the current values before changing one of them.

## List products of an event

```ts
import { ProductSortByV1 } from '@boomevents/sdk/management'

const products = await management.products.listEventProductsV1({
  eventId,
  visibleOnline: true,
  orderable: true,
  sortBy: ProductSortByV1.Sorting,
  pageSize: 50,
})

for (const product of products.page) {
  product.localizations?.find((l) => l.lang === 'CS')?.name
  product.prices?.[0]?.amount
  product.quantityMax
  product.quantityUsed
}
```

Management DTOs keep every localization instead of resolving one, so pick the language you want rather than reading a top-level `name`.

## Find a customer

```ts
const customers = await management.customers.listCustomersV1({
  email: 'buyer@example.com',
  pageSize: 20,
})

customers.page[0]?.id
customers.page[0]?.newsletterConsent
```

`name`, `firstName`, `lastName`, `email` and `phone` all filter; combine them as needed.

## Per-request correlation ID

```ts
await storefront.events.listEventsV1(
  { currency: 'CZK', pageSize: 20 },
  { headers: { 'X-Correlation-Id': correlationId } },
)
```

Or for every request from a given client:

```ts
const boom = createStorefrontClient({
  apiKey,
  headers: { 'X-Correlation-Id': correlationId },
})
```

## Mocking in tests

Swap `fetch` — no interceptors, no module mocking. Remember the token exchange goes through the same fetch, so a mock has to answer it too:

```ts
const boom = createStorefrontClient({
  apiKey: 'test-key',
  retry: false,
  fetch: async (url) => {
    const href = String(url)

    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        headers: { 'Content-Type': 'application/json' },
      })

    if (href.endsWith('/auth/token')) {
      return json({
        accessToken: 'test-token',
        tokenType: 'Bearer',
        expiresIn: 3600,
        tenantId: 'test-tenant',
      })
    }

    if (href.includes('/events')) {
      return json({
        page: [{ id: '1', title: 'Test event' }],
        actual: 0,
        pages: 1,
      })
    }

    return new Response('{}', { status: 404 })
  },
})
```

Passing `token: 'test-token'` instead of `apiKey` skips the exchange entirely when the test does not care about it.

`retry: false` keeps a deliberately failing test from waiting out the backoff.

To assert on error handling, return the error shape the platform sends:

```ts
fetch: async () =>
  new Response(
    JSON.stringify({
      title: 'Validation failed',
      status: 400,
      errors: { email: ['Email is required'] },
    }),
    { status: 400, headers: { 'Content-Type': 'application/problem+json' } },
  )
```

## Logging every call

```ts
const boom = createStorefrontClient({
  apiKey,
  onRequest: ({ method, url, status, durationMs, attempt }) => {
    logger.info({ method, url, status, durationMs, attempt }, 'boom request')
  },
})
```

Every attempt fires, including the token exchange and any retry, so this is also how you see whether a 401 re-exchange happened.

## Rewriting requests

For anything `headers` and `fetch` cannot express, add generated-runtime middleware:

```ts
const boom = createStorefrontClient({
  apiKey,
  middleware: [
    {
      async pre({ url, init }) {
        return { url: url.replace('/v1/', '/v1-canary/'), init }
      },
      async post({ response }) {
        if (response.status === 204)
          return new Response('null', { status: 200 })
        return response
      },
    },
  ],
})
```

Your middleware runs after the SDK's auth middleware and before its error mapping, so a `post` hook still sees the raw response — and the 401 re-exchange still gets its chance afterwards.
