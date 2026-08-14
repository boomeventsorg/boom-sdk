import { describe, expect, it, vi } from 'vitest'

import { createApiKeyTokenProvider } from '../api-key'
import { BoomApiError, BoomConfigError } from '../errors'
import type { FetchAPI } from '../types'
import { jsonResponse, problemResponse } from './helpers'

const PATH = '/organizer-storefront/v1/auth/token'

function tokenResponse(overrides: Record<string, unknown> = {}) {
    return jsonResponse({
        accessToken: 'jwt-token-1',
        tokenType: 'Bearer',
        expiresIn: 3600,
        tenantId: 'organizer-1',
        ...overrides,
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

function provider(fetchImpl: FetchAPI, apiKey = 'secret-key') {
    return createApiKeyTokenProvider({
        baseUrl: 'https://platform.test',
        apiKey,
        path: PATH,
        fetch: fetchImpl,
    })
}

describe('createApiKeyTokenProvider', () => {
    it('refuses to build without a key', () => {
        expect(() =>
            createApiKeyTokenProvider({
                baseUrl: 'https://platform.test',
                apiKey: '',
                path: PATH,
                fetch: vi.fn() as unknown as FetchAPI,
            }),
        ).toThrow(BoomConfigError)
    })

    it('exchanges the key for a token via the surface auth endpoint', async () => {
        const upstream = stubFetch(tokenResponse())
        const resolve = provider(upstream.fetchImpl)

        await expect(resolve()).resolves.toBe('jwt-token-1')

        expect(upstream.calls[0].url).toBe(`https://platform.test${PATH}`)
        expect(upstream.calls[0].init?.method).toBe('POST')
        expect(
            new Headers(upstream.calls[0].init?.headers).get('X-Api-Key'),
        ).toBe('secret-key')
    })

    it('sends the key as a header, never in the URL or a body', async () => {
        const upstream = stubFetch(tokenResponse())
        await provider(upstream.fetchImpl)()

        expect(upstream.calls[0].url).not.toContain('secret-key')
        expect(upstream.calls[0].init?.body).toBeUndefined()
    })

    it('exchanges once and reuses the token', async () => {
        const upstream = stubFetch(tokenResponse())
        const resolve = provider(upstream.fetchImpl)

        await resolve()
        await resolve()
        await resolve()

        expect(upstream.count).toBe(1)
    })

    it('shares one exchange between concurrent callers', async () => {
        const upstream = stubFetch(tokenResponse())
        const resolve = provider(upstream.fetchImpl)

        const tokens = await Promise.all([resolve(), resolve(), resolve()])

        // Without single-flight this would stampede the auth endpoint.
        expect(upstream.count).toBe(1)
        expect(tokens).toEqual(['jwt-token-1', 'jwt-token-1', 'jwt-token-1'])
    })

    it('exchanges again after reset', async () => {
        const upstream = stubFetch(
            tokenResponse(),
            tokenResponse({ accessToken: 'jwt-token-2' }),
        )
        const resolve = provider(upstream.fetchImpl)

        expect(await resolve()).toBe('jwt-token-1')
        resolve.reset()
        expect(await resolve()).toBe('jwt-token-2')
        expect(upstream.count).toBe(2)
    })

    it('exposes the organizer id the key belongs to', async () => {
        const upstream = stubFetch(tokenResponse())
        const resolve = provider(upstream.fetchImpl)

        expect(resolve.tenantId()).toBeUndefined()
        await resolve()
        expect(resolve.tenantId()).toBe('organizer-1')
    })

    it('reports a rejected key as an unauthorized BoomApiError', async () => {
        const upstream = stubFetch(
            problemResponse({ title: 'Unauthorized', status: 401 }, 401),
        )
        const resolve = provider(upstream.fetchImpl, 'wrong-key')

        const error = await resolve().catch((e: unknown) => e)

        expect(error).toBeInstanceOf(BoomApiError)
        expect((error as BoomApiError).isUnauthorized).toBe(true)
        expect((error as BoomApiError).url).toContain(PATH)
    })

    it('does not cache a failed exchange', async () => {
        const upstream = stubFetch(
            problemResponse({ title: 'Too Many Requests' }, 429),
            tokenResponse(),
        )
        const resolve = provider(upstream.fetchImpl)

        await expect(resolve()).rejects.toBeInstanceOf(BoomApiError)
        await expect(resolve()).resolves.toBe('jwt-token-1')
    })

    it('notifies onExchange with the platform response', async () => {
        const upstream = stubFetch(tokenResponse())
        const seen: unknown[] = []

        const resolve = createApiKeyTokenProvider({
            baseUrl: 'https://platform.test',
            apiKey: 'secret-key',
            path: PATH,
            fetch: upstream.fetchImpl,
            onExchange: (response) => seen.push(response),
        })

        await resolve()

        expect(seen).toEqual([
            {
                accessToken: 'jwt-token-1',
                tokenType: 'Bearer',
                expiresIn: 3600,
                tenantId: 'organizer-1',
            },
        ])
    })

    it('normalises a baseUrl with a trailing slash', async () => {
        const upstream = stubFetch(tokenResponse())

        const resolve = createApiKeyTokenProvider({
            baseUrl: 'https://platform.test/',
            apiKey: 'secret-key',
            path: PATH,
            fetch: upstream.fetchImpl,
        })
        await resolve()

        expect(upstream.calls[0].url).toBe(`https://platform.test${PATH}`)
    })
})
