# Next.js

Works with the App Router and the Pages Router, in Node and Edge runtimes. The SDK calls `fetch` and nothing else, so Next's caching, revalidation and instrumentation all apply.

## Where to put the client

Both surfaces need the API key, so both clients are server-only:

```ts
// src/lib/boom.ts
import 'server-only'

import { createManagementClient } from '@boomevents/sdk/management'
import { createStorefrontClient } from '@boomevents/sdk/storefront'

const apiKey = process.env.BOOM_API_KEY!

export const storefront = createStorefrontClient({ apiKey })

export const management = createManagementClient({
  apiKey,
  // Organizer data is per-request; never let Next cache it.
  fetch: (url, init) => fetch(url, { ...init, cache: 'no-store' }),
})
```

`import 'server-only'` turns an accidental client-side import into a build error rather than a leaked key.

Module scope is the right place: constructing a client instantiates no API classes, and keeping one alive means the token exchange happens once per lambda instead of once per request.

It does validate, though — a missing `BOOM_API_KEY` throws `BoomConfigError` as the module evaluates, which during a build means a failed build rather than a failed request. That is the outcome you want, as long as the key is present wherever you build.

## Server Component

```tsx
// app/events/page.tsx
import { storefront } from '@/lib/boom'

export default async function EventsPage() {
  const result = await storefront.events.listEventsV1({
    currency: 'CZK',
    lang: 'CS',
    pageSize: 20,
  })

  return (
    <ul>
      {result.page.map((event) => (
        <li key={event.id}>{event.title}</li>
      ))}
    </ul>
  )
}
```

## Caching and revalidation

Next reads its cache directives off the `fetch` call. Pass them per request through `initOverrides`:

```ts
const events = await storefront.events.listEventsV1(
  { currency: 'CZK', pageSize: 20 },
  { next: { revalidate: 60, tags: ['events'] } } as RequestInit,
)
```

Then revalidate on demand from a webhook or Server Action:

```ts
import { revalidateTag } from 'next/cache'

revalidateTag('events')
```

To set a policy once instead of per call, wrap `fetch`:

```ts
export const storefront = createStorefrontClient({
  apiKey,
  fetch: (url, init) =>
    fetch(url, { ...init, next: { revalidate: 300 } } as RequestInit),
})
```

Two things to keep out of a cache: the token exchange (it is a POST, so Next will not cache it anyway) and anything that reflects a specific buyer — orders, and any management read.

### Keep the cache key stable

Next keys the Data Cache on the URL, and the SDK serializes a `Date` parameter to a full ISO timestamp, milliseconds included. So this reads as cached and never is:

```ts
// A different URL on every render: `revalidate` never hits, and
// `revalidateTag('events')` has nothing to invalidate.
await storefront.events.listEventsV1(
  { currency: 'CZK', startFrom: new Date() },
  { next: { revalidate: 60, tags: ['events'] } } as RequestInit,
)
```

Round any date you send to the granularity you actually want to cache at:

```ts
const startFrom = new Date()
startFrom.setMinutes(0, 0, 0) // one cache entry per hour
```

### Request memoization does not apply

Next dedupes identical `fetch` calls within a single render pass — unless the request carries an `AbortSignal`, which is the documented way to opt out of it. The SDK always attaches one, because `timeoutMs` (default 30 s) _is_ a per-attempt signal.

Two identical calls in one render are therefore two HTTP requests rather than one. The Data Cache is unaffected, so with `next: { revalidate }` set the second one is served from it. Where neither applies, pass the data down through props instead of fetching it twice; `timeoutMs: 0` would restore memoization but leaves a hung upstream hanging the render.

## Route Handler

This is how a browser gets event data: your endpoint holds the key, the client gets JSON.

```ts
// app/api/events/route.ts
import { NextResponse } from 'next/server'

import { storefront } from '@/lib/boom'
import { isBoomApiError } from '@boomevents/sdk'

export async function GET(request: Request) {
  const page = Number(new URL(request.url).searchParams.get('page') ?? 1)

  try {
    const result = await storefront.events.listEventsV1({
      currency: 'CZK',
      lang: 'CS',
      pageNumber: page - 1, // the platform counts pages from 0
      pageSize: 20,
    })

    return NextResponse.json(result)
  } catch (error) {
    if (isBoomApiError(error)) {
      return NextResponse.json({ error: error.code }, { status: error.status })
    }
    return NextResponse.json({ error: 'Upstream unavailable' }, { status: 502 })
  }
}
```

Return only what the page needs rather than the whole DTO — it keeps the payload small and stops internal fields leaking into a public response.

## Server Action

```ts
// app/events/actions.ts
'use server'

import { revalidateTag } from 'next/cache'

import { management } from '@/lib/boom'
import { isBoomApiError } from '@boomevents/sdk'
import type { CreateEventV1Request } from '@boomevents/sdk/management'

export async function createEvent(request: CreateEventV1Request) {
  try {
    const event = await management.events.createEventV1({
      createEventV1Request: request,
    })

    revalidateTag('events')
    return { ok: true as const, id: event.id }
  } catch (error) {
    if (isBoomApiError(error) && error.isValidationError) {
      // { 'localizations[0].title': ['The Title field is required.'] }
      return { ok: false as const, fieldErrors: error.validationErrors }
    }
    throw error
  }
}
```

An event is a wide object — localizations, venue, products and a sales window — so take the typed request from your form model rather than mapping `FormData` field by field.

## Client Component

The API key must not reach the browser, so a client component talks to your Route Handler, not to the platform:

```tsx
'use client'

import { useEffect, useState } from 'react'

type Event = { id: string; title?: string }

export function EventPicker() {
  const [events, setEvents] = useState<Event[]>([])

  useEffect(() => {
    const controller = new AbortController()

    fetch('/api/events?page=1', { signal: controller.signal })
      .then((response) => response.json())
      .then((result) => setEvents(result.page ?? []))
      .catch((error) => {
        if (error.name !== 'AbortError') console.error(error)
      })

    return () => controller.abort()
  }, [])

  return (
    <ul>
      {events.map((event) => (
        <li key={event.id}>{event.title}</li>
      ))}
    </ul>
  )
}
```

There is no text search to expose here: `listEventsV1` filters by date, sales channel and orderability, not by name. Filter client-side over a page you already have, or keep a search index of your own.

## TanStack Query

The SDK has no opinion about data fetching, so it drops straight into a query function on the server side of the boundary — and on the client, the query function calls your endpoint:

```ts
import { useQuery } from '@tanstack/react-query'

export function useEvents(page: number) {
  return useQuery({
    queryKey: ['events', page],
    queryFn: ({ signal }) =>
      fetch(`/api/events?page=${page}`, { signal }).then((r) => r.json()),
  })
}
```

`signal` from TanStack Query cancels the request when the query is discarded — the SDK composes the same signal with its own per-attempt timeout when you use it server-side through `initOverrides`.

## Edge runtime

```ts
export const runtime = 'edge'
```

Works as-is: no Node built-ins, no `axios`. Set `timeoutMs` below your platform's edge limit so a slow upstream surfaces as a `BoomTimeoutError` rather than a killed worker. Note that a cold edge instance pays for one token exchange before its first call.

## Environment variables

```bash
# .env.local — server-side only, never NEXT_PUBLIC_
BOOM_API_KEY=<organizer API key>
```

The key is the only secret the SDK needs. To develop against the development gateway, add `BOOM_API_URL` and narrow it where you build the client:

```ts
import { asBoomBaseUrl, BOOM_BASE_URL } from '@boomevents/sdk'

const baseUrl = asBoomBaseUrl(process.env.BOOM_API_URL) ?? BOOM_BASE_URL
```

See [authentication](authentication.md).

## A worked example

`boom-frontend-sdk` has a Next.js 16 App Router storefront built on this package — server-rendered pages, Server Actions for writes, a server-owned httpOnly cart cookie, and the SDK confined to one workspace package so client code cannot import it even by accident.
