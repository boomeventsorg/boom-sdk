# Astro

Astro renders on the server by default, which suits this SDK well: build-time and request-time pages call the platform directly, and only genuinely interactive parts need a client island.

Works with any adapter (Node, Vercel, Netlify, Cloudflare) and with `output: 'static'`.

## Where to put the clients

Both surfaces need the API key, so both modules are server-side. Astro only exposes variables prefixed `PUBLIC_` to the browser, so an unprefixed `BOOM_API_KEY` stays put — but importing one of these modules from a client island would still bundle it, so keep the split honest.

### Read the key through `astro:env`

`import.meta.env` is substituted at build time. That is fine for a static build, and wrong for a server you build once and configure per environment — the value baked in at build time is the one you get. `astro:env` is Astro's answer, and it keeps a secret out of the bundle entirely:

```js
// astro.config.mjs
import { defineConfig, envField } from 'astro/config'

export default defineConfig({
  env: {
    schema: {
      BOOM_API_KEY: envField.string({ context: 'server', access: 'secret' }),
    },
  },
})
```

On a Node adapter `process.env.BOOM_API_KEY` works too. On Cloudflare neither does — see below.

### Build the client on first use, not at import

`createStorefrontClient` throws when the key is missing. At module scope that turns a missing variable into a crash while modules are still evaluating — during a build, before a single page has run, with a stack that points at an import rather than at the config.

```ts
// src/lib/boom.ts
import {
  createStorefrontClient,
  type StorefrontClient,
} from '@boomevents/sdk/storefront'
import { BOOM_API_KEY } from 'astro:env/server'

export const CURRENCY = 'CZK'
export const LANG = 'CS'

let client: StorefrontClient | undefined

/** Request-time client: fail fast, someone is waiting for the page. */
export function storefront(): StorefrontClient {
  client ??= createStorefrontClient({ apiKey: BOOM_API_KEY, locale: 'cs' })
  return client
}
```

Call sites become `storefront().events.listEventsV1(...)`. The client is still a singleton, so the token is still exchanged once and reused.

```ts
// src/lib/boom.server.ts
import {
  createManagementClient,
  type ManagementClient,
} from '@boomevents/sdk/management'
import { BOOM_API_KEY } from 'astro:env/server'

let client: ManagementClient | undefined

export function management(): ManagementClient {
  client ??= createManagementClient({ apiKey: BOOM_API_KEY })
  return client
}
```

### A build and a request want different patience

A `getStaticPaths` that walks the whole catalogue should survive a flaky response. A page rendering for a visitor should not: four extra attempts at a 60-second timeout is over five minutes of a held request, and by then the visitor is long gone. One client cannot be both, so keep the generous settings for the build only:

```ts
let buildClient: StorefrontClient | undefined

/** Build-time only. One 503 mid-`getStaticPaths` should not fail the build. */
export function storefrontForBuild(): StorefrontClient {
  buildClient ??= createStorefrontClient({
    apiKey: BOOM_API_KEY,
    locale: 'cs',
    timeoutMs: 60_000,
    retry: { attempts: 4 },
  })
  return buildClient
}
```

### Cloudflare

Workers have no `process.env`, and `import.meta.env` carries whatever was set at build time — so a module-scope client reads an undefined key and throws as the worker boots. Read the binding instead, which is also why the client has to be lazy: the environment is not there at module-evaluation time.

```ts
import { env } from 'cloudflare:workers'

export function storefront(): StorefrontClient {
  client ??= createStorefrontClient({ apiKey: env.BOOM_API_KEY })
  return client
}
```

Configuring `astro:env` works here too, and is the more portable of the two.

## SSR page

```astro
---
// src/pages/events/index.astro
import { CURRENCY, LANG, storefront } from '../../lib/boom'
import { isBoomApiError } from '@boomevents/sdk'

export const prerender = false

let events = []
let error: string | null = null

try {
  const result = await storefront().events.listEventsV1({
    currency: CURRENCY,
    lang: LANG,
    pageSize: 20,
  })
  events = result.page
} catch (e) {
  error = isBoomApiError(e) ? e.code ?? 'Request failed' : 'Service unavailable'
}
---

<Layout title="Events">
  {error && <p class="error">{error}</p>}
  <ul>
    {events.map((event) => (
      <li>
        <a href={`/events/${event.id}`}>{event.title}</a>
      </li>
    ))}
  </ul>
</Layout>
```

## Static build with dynamic routes

`getStaticPaths` runs at build time, so the whole catalogue can be prerendered. The detail response carries the products, so an event page needs no second call.

The one thing to get right is that a list call returns _a page_, not the catalogue. A single call with a large `pageSize` silently prerenders a prefix and leaves every event past it answering 404, which nothing in the build will tell you. Walk the pages:

```astro
---
// src/pages/events/[id].astro
import { CURRENCY, LANG, storefrontForBuild } from '../../lib/boom'

export async function getStaticPaths() {
  const paths = []

  for (let pageNumber = 0; ; pageNumber += 1) {
    const result = await storefrontForBuild().events.listEventsV1({
      currency: CURRENCY,
      lang: LANG,
      pageNumber, // 0-based
      pageSize: 100,
    })

    paths.push(
      ...result.page.map((event) => ({
        params: { id: event.id },
        props: { event },
      })),
    )

    if (!result.hasNextPage) return paths
  }
}

const { event } = Astro.props
---

<Layout title={event.title}>
  <h1>{event.title}</h1>

  <ul>
    {event.products?.map((product) => (
      <li>{product.name} — {product.basePrice} {product.currency}</li>
    ))}
  </ul>
</Layout>
```

This is where `storefrontForBuild` earns the generous retry and timeout settings: one 503 partway through would otherwise fail the whole build, and a build has time to wait where a request does not.

## Hybrid rendering

Prerender the catalogue, render anything buyer-specific per request. The listing above is written for SSR; prerendering it instead is a two-line change — flip the flag and take the build client, since a page rendered at build time should be the patient one:

```astro
---
// src/pages/events/index.astro — prerendered instead of per request
export const prerender = true

import { storefrontForBuild } from '../../lib/boom'
---
```

```astro
---
// src/pages/checkout.astro — per request
export const prerender = false

import { CURRENCY, LANG, storefront } from '../lib/boom'

const eventId = Astro.url.searchParams.get('event')!

// Fresh prices and availability at the moment the buyer looks
const event = await storefront().events.getEventByIdV1({
  id: eventId,
  currencyCode: CURRENCY,
  langCode: LANG,
})
---
```

## API endpoint

This is how an island gets data without the key ever reaching the browser:

```ts
// src/pages/api/events.ts
import type { APIRoute } from 'astro'

import { isBoomApiError } from '@boomevents/sdk'
import { CURRENCY, LANG, storefront } from '../../lib/boom'

export const prerender = false

export const GET: APIRoute = async ({ url }) => {
  const page = Number(url.searchParams.get('page') ?? 1)

  try {
    const result = await storefront().events.listEventsV1({
      currency: CURRENCY,
      lang: LANG,
      pageNumber: page - 1, // the platform counts pages from 0
      pageSize: 20,
    })

    return new Response(JSON.stringify(result), {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=60',
      },
    })
  } catch (error) {
    const status = isBoomApiError(error) ? error.status : 502
    return new Response(JSON.stringify({ error: 'Upstream failed' }), {
      status,
    })
  }
}
```

## Client island

A React, Svelte, Vue or Solid island fetches from that endpoint — never from the platform, which would need the key:

```tsx
// src/components/EventList.tsx
import { useEffect, useState } from 'react'

type Event = { id: string; title?: string }

export function EventList() {
  const [page, setPage] = useState(1)
  const [events, setEvents] = useState<Event[]>([])

  useEffect(() => {
    const controller = new AbortController()

    fetch(`/api/events?page=${page}`, { signal: controller.signal })
      .then((response) => response.json())
      .then((result) => setEvents(result.page ?? []))
      .catch((error) => {
        if (error.name !== 'AbortError') console.error(error)
      })

    return () => controller.abort()
  }, [page])

  return (
    <>
      <ul>
        {events.map((event) => (
          <li key={event.id}>{event.title}</li>
        ))}
      </ul>
      <button onClick={() => setPage((p) => p + 1)}>Next</button>
    </>
  )
}
```

Mount it with a `client:*` directive:

```astro
<EventList client:visible />
```

Note there is no text search to wire up: `listEventsV1` filters by date, sales channel and orderability, not by name. Filter client-side over a page you already have, or keep a search index of your own.

Keeping the SDK out of islands has a bundle benefit too: nothing from `@boomevents/sdk` ships to the browser at all.

## Environment variables

```bash
# .env — server only, no PUBLIC_ prefix
BOOM_API_KEY=<organizer API key>
```

Declaring it in `env.schema` (see [above](#read-the-key-through-astroenv)) types it for you and fails the build when it is missing, rather than at the first request that needs it.

If you stay on `import.meta.env` instead, type it by hand and remember that the value is fixed at build time:

```ts
// src/env.d.ts
interface ImportMetaEnv {
  readonly BOOM_API_KEY: string
}
```

## A worked example

`boom-frontend-sdk` has an Astro 5 storefront built on this package — frontmatter rendering, Astro Actions for writes, a server-owned httpOnly cart cookie, and the SDK confined to one workspace package so an island cannot import it even by accident.
