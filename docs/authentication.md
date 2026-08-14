# Authentication

## The short version

Both APIs are authenticated on every endpoint, and both resolve the organizer from the token — there is no anonymous surface and no `tenant` parameter.

| Surface    | Credential                                     | Where the client may live |
| ---------- | ---------------------------------------------- | ------------------------- |
| Storefront | API key, or a bearer token you issued from one | **Server only**           |
| Management | API key, or a bearer token you issued from one | **Server only**           |

The key is long-lived and grants full access to the organizer's data — including placing orders. It belongs in an environment variable on a server, never in client-side JavaScript. The bearer token it produces is short-lived but can place orders too, so it should not reach the browser either.

## API key, the normal way

```ts
import { createStorefrontClient } from '@boomevents/sdk/storefront'

const boom = createStorefrontClient({ apiKey: process.env.BOOM_API_KEY! })
```

That is the whole setup. On the first call the SDK does:

```
POST /organizer-storefront/v1/auth/token
X-Api-Key: <your key>

-> { accessToken, tokenType: 'Bearer', expiresIn, tenantId }
```

and sends `Authorization: Bearer <accessToken>` on everything afterwards.

- **Exchanged once.** The token is kept for the client's lifetime.
- **Concurrent calls share one exchange.** Ten parallel requests on a cold client produce one token request, not ten.
- **401 re-exchanges and replays.** There is no timer and no proactive refresh — expiry is handled by reacting to the platform's own answer, once.
- **A failed exchange is not cached.** The next call tries again.

`tenantId()` gives you the organizer id the key belongs to, once a token has been issued:

```ts
await boom.events.listEventsV1({ currency: 'CZK' })

boom.tenantId() // '3f1c…' — undefined before the first call
```

Each surface exchanges against its own endpoint (`/organizer-storefront/v1/auth/token`, `/organizer-management/v1/auth/token`) and the tokens are not interchangeable. Two clients with the same key is the expected setup:

```ts
const key = process.env.BOOM_API_KEY!

export const storefront = createStorefrontClient({ apiKey: key })
export const management = createManagementClient({ apiKey: key })
```

## Bringing your own token

Pass `token` when you already have one — exchanged elsewhere, cached in a shared store, or taken from a user session. It wins over `apiKey` when both are set.

A string, when the token is fixed for the client's lifetime:

```ts
const boom = createManagementClient({ token: process.env.BOOM_API_TOKEN })
```

A function, when it isn't:

```ts
const boom = createManagementClient({
  token: async () => {
    const session = await getSession()
    return session?.accessToken
  },
})
```

The function runs **per request**, so:

- a long-lived module-scope client still picks up a fresh token,
- a token that expires mid-process gets replaced on the next call,
- returning `null` or `undefined` simply sends no `Authorization` header.

With `token` the SDK does no exchange at all, which also means no 401 recovery and no `tenantId()` — both come from owning the exchange. Refreshing is yours to do in the provider function:

```ts
let cached: { token: string; expiresAt: number } | null = null

async function getAccessToken() {
  if (cached && cached.expiresAt > Date.now() + 30_000) return cached.token

  const fresh = await exchangeApiKey()
  cached = {
    token: fresh.accessToken,
    expiresAt: Date.now() + fresh.expiresIn * 1000,
  }
  return cached.token
}

const boom = createManagementClient({ token: getAccessToken })
```

To do the exchange by hand — for a token you want to share across processes, say — the operation is on the client like any other:

```ts
const { accessToken, expiresIn, tenantId } = await boom.auth.exchangeTokenV1({
  xApiKey: process.env.BOOM_API_KEY!,
})
```

## Keeping the key off the browser

Anything bundled into client-side JavaScript is public — `NEXT_PUBLIC_*`, `PUBLIC_*` in Astro, or a key embedded in a component all leak it. Since neither surface has public endpoints, both clients belong on the server:

- Next.js — Server Components, Route Handlers, Server Actions ([details](nextjs.md))
- Astro — `.astro` frontmatter, `src/pages/api/*` endpoints ([details](astro.md))

When a browser needs event data, put your own endpoint in front of it: your endpoint calls the SDK server-side and returns only the fields that visitor may see. Both framework guides show that shape.

`boom-frontend-sdk` takes it further and makes the boundary structural rather than a code-review rule: the SDK is imported by exactly one workspace package, so client code cannot reach it through the module graph at all. Its `verify:no-leak` step then scans the built client bundles and fails if the key, the platform hostname or SDK internals appear in them.

## Overriding the header

The SDK sets `Authorization` itself, but an explicit one on a single call wins — occasionally useful when you hold a token for a different organizer:

```ts
await boom.events.listEventsV1(
  { lang: 'CS' },
  { headers: { Authorization: `Bearer ${otherToken}` } },
)
```

Note that the 401 re-exchange leaves such a call alone: the SDK only replaces a token it issued itself.
