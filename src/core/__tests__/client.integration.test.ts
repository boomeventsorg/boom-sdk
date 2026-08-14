import { describe, expect, it, vi } from 'vitest'

import { createManagementClient } from '../../management'
import { createStorefrontClient } from '../../storefront'
import { BoomApiError, BoomTimeoutError } from '../errors'
import type { FetchAPI } from '../types'
import { jsonResponse, problemResponse } from './helpers'

/**
 * Exercises the whole chain against a stubbed `fetch`: config -> fetcher ->
 * token exchange -> auth middleware -> generated client -> error mapping.
 * Unit tests cover each link; these check they are wired together.
 */

const EVENT = {
    id: 'event-1',
    title: 'Summer Fest',
    description: 'A festival',
    type: 'Default',
    start: '2026-08-01T18:00:00Z',
    end: '2026-08-01T22:00:00Z',
    timeZone: 'Europe/Prague',
    venue: { name: 'Kampus', city: 'Praha', country: 'CZ' },
    imageUrl: null,
    logoUrl: null,
    isSeating: false,
    hasPricelist: true,
    orderableViaApi: true,
    soldOut: false,
    products: [],
}

const PAGE = {
    page: [EVENT],
    actual: 0,
    pages: 1,
    elements: 1,
    pageSize: 20,
    hasPreviousPage: false,
    hasNextPage: false,
    isFirst: true,
    isLast: true,
}

function tokenResponse(accessToken = 'jwt-1') {
    return jsonResponse({
        accessToken,
        tokenType: 'Bearer',
        expiresIn: 3600,
        tenantId: 'organizer-1',
    })
}

function stubFetch(...responses: Array<Response | Error>) {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    let index = 0

    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init })
        const next = responses[Math.min(index, responses.length - 1)]
        index += 1
        if (next instanceof Error) throw next
        return next.clone()
    }) as unknown as FetchAPI

    return {
        fetchImpl,
        calls,
        get count() {
            return index
        },
    }
}

function authOf(call: { init?: RequestInit } | undefined): string | null {
    return new Headers(call?.init?.headers).get('Authorization')
}

describe('storefront client', () => {
    it('exchanges the API key, then calls the endpoint with the token', async () => {
        const upstream = stubFetch(tokenResponse(), jsonResponse(PAGE))

        const boom = createStorefrontClient({
            apiKey: 'secret-key',
            fetch: upstream.fetchImpl,
        })

        const result = await boom.events.listEventsV1({ pageSize: 20 })

        expect(result.page[0].title).toBe('Summer Fest')
        expect(result.page[0].start).toBeInstanceOf(Date)

        expect(upstream.calls[0].url).toContain(
            '/organizer-storefront/v1/auth/token',
        )
        expect(
            new Headers(upstream.calls[0].init?.headers).get('X-Api-Key'),
        ).toBe('secret-key')
        expect(upstream.calls[1].url).toContain(
            '/organizer-storefront/v1/events',
        )
        expect(authOf(upstream.calls[1])).toBe('Bearer jwt-1')
    })

    it('exchanges once across several calls', async () => {
        const upstream = stubFetch(tokenResponse(), jsonResponse(PAGE))

        const boom = createStorefrontClient({
            apiKey: 'secret-key',
            fetch: upstream.fetchImpl,
        })

        await boom.events.listEventsV1({})
        await boom.events.listEventsV1({})
        await boom.events.listEventsV1({})

        const exchanges = upstream.calls.filter((c) =>
            c.url.includes('/auth/token'),
        )
        expect(exchanges).toHaveLength(1)
    })

    it('re-exchanges and retries once when the platform answers 401', async () => {
        const upstream = stubFetch(
            tokenResponse('stale-jwt'),
            problemResponse({ title: 'Unauthorized' }, 401),
            tokenResponse('fresh-jwt'),
            jsonResponse(PAGE),
        )

        const boom = createStorefrontClient({
            apiKey: 'secret-key',
            fetch: upstream.fetchImpl,
            retry: false,
        })

        const result = await boom.events.listEventsV1({})

        expect(result.page).toHaveLength(1)
        // Expired token surfaced as 401, was swapped, and the call went through.
        expect(authOf(upstream.calls[1])).toBe('Bearer stale-jwt')
        expect(authOf(upstream.calls[3])).toBe('Bearer fresh-jwt')
    })

    it('gives up rather than looping when the key itself is rejected', async () => {
        const upstream = stubFetch(
            tokenResponse(),
            problemResponse({ title: 'Unauthorized' }, 401),
            tokenResponse(),
            problemResponse({ title: 'Unauthorized' }, 401),
        )

        const boom = createStorefrontClient({
            apiKey: 'wrong-key',
            fetch: upstream.fetchImpl,
            retry: false,
        })

        const error = await boom.events
            .listEventsV1({})
            .catch((e: unknown) => e)

        expect(error).toBeInstanceOf(BoomApiError)
        expect((error as BoomApiError).isUnauthorized).toBe(true)
    })

    it('surfaces the organizer id once a token has been issued', async () => {
        const upstream = stubFetch(tokenResponse(), jsonResponse(PAGE))

        const boom = createStorefrontClient({
            apiKey: 'secret-key',
            fetch: upstream.fetchImpl,
        })

        expect(boom.tenantId()).toBeUndefined()
        await boom.events.listEventsV1({})
        expect(boom.tenantId()).toBe('organizer-1')
    })

    it('skips the exchange when a bearer token is supplied directly', async () => {
        const upstream = stubFetch(jsonResponse(PAGE))

        const boom = createStorefrontClient({
            token: 'supplied-jwt',
            fetch: upstream.fetchImpl,
        })

        await boom.events.listEventsV1({})

        expect(upstream.calls[0].url).not.toContain('/auth/token')
        expect(authOf(upstream.calls[0])).toBe('Bearer supplied-jwt')
        expect(boom.tenantId()).toBeUndefined()
    })

    it('turns a platform error into BoomApiError with the body parsed', async () => {
        const upstream = stubFetch(
            tokenResponse(),
            problemResponse({ title: 'Not Found', status: 404 }, 404),
        )

        const boom = createStorefrontClient({
            apiKey: 'secret-key',
            fetch: upstream.fetchImpl,
            retry: false,
        })

        const error = await boom.events
            .getEventByIdV1({ id: 'nope' })
            .catch((e: unknown) => e)

        expect(error).toBeInstanceOf(BoomApiError)
        expect((error as BoomApiError).status).toBe(404)
        expect((error as BoomApiError).code).toBe('Not Found')
    })

    it('surfaces a timeout as BoomTimeoutError', async () => {
        const hanging = (async (_url: string, init?: RequestInit) =>
            new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () =>
                    reject(init.signal?.reason ?? new Error('aborted')),
                )
            })) as unknown as FetchAPI

        const boom = createStorefrontClient({
            apiKey: 'secret-key',
            fetch: hanging,
            timeoutMs: 10,
            retry: false,
        })

        await expect(boom.events.listEventsV1({})).rejects.toBeInstanceOf(
            BoomTimeoutError,
        )
    })

    it('instantiates an API class once and caches it', () => {
        const upstream = stubFetch(tokenResponse())
        const boom = createStorefrontClient({
            apiKey: 'secret-key',
            fetch: upstream.fetchImpl,
        })

        expect(boom.events).toBe(boom.events)
        expect(boom.orders).not.toBe(boom.events)
    })
})

describe('management client', () => {
    it('exchanges against its own auth endpoint', async () => {
        const upstream = stubFetch(tokenResponse(), jsonResponse(PAGE))

        const boom = createManagementClient({
            apiKey: 'secret-key',
            fetch: upstream.fetchImpl,
        })

        await boom.events.listEventsV1({})

        // Tokens are issued per API, so the path must match the surface.
        expect(upstream.calls[0].url).toContain(
            '/organizer-management/v1/auth/token',
        )
        expect(upstream.calls[1].url).toContain(
            '/organizer-management/v1/events',
        )
    })

    it('exposes the write operations the storefront does not have', async () => {
        const upstream = stubFetch(tokenResponse(), jsonResponse(PAGE))
        const boom = createManagementClient({
            apiKey: 'secret-key',
            fetch: upstream.fetchImpl,
        })

        expect(typeof boom.events.createEventV1).toBe('function')
        expect(typeof boom.events.publishEventV1).toBe('function')
        expect(typeof boom.products.createEventProductV1).toBe('function')
        expect(typeof boom.customers.listCustomersV1).toBe('function')
    })
})
