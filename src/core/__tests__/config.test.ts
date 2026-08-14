import { afterEach, describe, expect, it, vi } from 'vitest'

import { AUTH_PATHS, createBoomConfig, resolveOptions } from '../config'
import {
    BOOM_BASE_URL,
    BOOM_DEV_BASE_URL,
    asBoomBaseUrl,
} from '../environments'
import { BoomConfigError } from '../errors'
import { DEFAULT_RETRY } from '../options'
import { SDK_VERSION } from '../version'

const KEY = { apiKey: 'secret-key' }

afterEach(() => {
    vi.unstubAllGlobals()
})

describe('resolveOptions', () => {
    it('refuses to build a client with no options at all', () => {
        expect(() =>
            resolveOptions(undefined as unknown as typeof KEY),
        ).toThrow(BoomConfigError)
    })

    it('refuses to build a client with no way to authenticate', () => {
        // Every endpoint on these APIs is authenticated, so an anonymous
        // client could only ever produce 401s.
        expect(() => resolveOptions({})).toThrow(/apiKey or token is required/)
    })

    it('accepts either an API key or a bearer token', () => {
        expect(() => resolveOptions(KEY)).not.toThrow()
        expect(() => resolveOptions({ token: 'jwt' })).not.toThrow()
    })

    it('explains itself when no fetch is available', () => {
        vi.stubGlobal('fetch', undefined)

        expect(() => resolveOptions(KEY)).toThrow(/No fetch implementation/)
    })

    it('applies the documented defaults', () => {
        const resolved = resolveOptions(KEY)

        expect(resolved.timeoutMs).toBe(30_000)
        expect(resolved.credentials).toBe('same-origin')
        expect(resolved.retry).toEqual(DEFAULT_RETRY)
        expect(resolved.middleware).toEqual([])
    })

    it('treats retry: false as "never retry"', () => {
        expect(resolveOptions({ ...KEY, retry: false }).retry).toBeNull()
    })

    it('merges partial retry options over the defaults', () => {
        expect(
            resolveOptions({ ...KEY, retry: { attempts: 5 } }).retry,
        ).toEqual({
            ...DEFAULT_RETRY,
            attempts: 5,
        })
    })

    it('ignores retry fields set to undefined rather than blanking a default', () => {
        // `{ attempts: process.env.X ? Number(process.env.X) : undefined }` is
        // ordinary code; a plain spread would leave attempts undefined and
        // switch retrying off without anyone noticing.
        const resolved = resolveOptions({
            ...KEY,
            retry: { attempts: undefined, backoffMs: 50 },
        })

        expect(resolved.retry).toEqual({ ...DEFAULT_RETRY, backoffMs: 50 })
    })

    it('calls a caller-supplied fetch as given, without rebinding it', async () => {
        // A Cloudflare service binding needs its own receiver; binding it to
        // globalThis makes every request throw.
        const binding = {
            name: 'service',
            async fetch(this: { name: string }) {
                return new Response(this.name)
            },
        }

        const { fetch } = resolveOptions({ ...KEY, fetch: binding.fetch })

        await expect(
            fetch.call(binding, 'https://platform.test').then((r) => r.text()),
        ).resolves.toBe('service')
    })

    it('reads the global fetch per call, not once at construction', async () => {
        const { fetch } = resolveOptions(KEY)

        // A client built at module scope must still see a fetch that MSW or a
        // test stub installs afterwards.
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => new Response('stubbed')),
        )

        await expect(
            fetch('https://platform.test').then((r) => r.text()),
        ).resolves.toBe('stubbed')
    })

    it('sets Accept-Language from locale', () => {
        expect(
            resolveOptions({ ...KEY, locale: 'cs' }).headers['Accept-Language'],
        ).toBe('cs')
    })

    it('lets caller headers win over the SDK defaults', () => {
        const resolved = resolveOptions({
            ...KEY,
            locale: 'cs',
            headers: { 'Accept-Language': 'en', 'X-Custom': '1' },
        })

        expect(resolved.headers['Accept-Language']).toBe('en')
        expect(resolved.headers['X-Custom']).toBe('1')
    })

    it('identifies itself on the server but not in a browser', () => {
        expect(resolveOptions(KEY).headers['User-Agent']).toBe(
            `@boomevents/sdk/${SDK_VERSION}`,
        )

        // Browsers reject an author-set User-Agent, so it must be omitted there.
        vi.stubGlobal('window', {})
        expect(resolveOptions(KEY).headers['User-Agent']).toBeUndefined()
    })
})

describe('baseUrl', () => {
    it('defaults to production', () => {
        expect(resolveOptions(KEY).baseUrl).toBe(BOOM_BASE_URL)
    })

    it('accepts the development gateway', () => {
        expect(
            resolveOptions({ ...KEY, baseUrl: BOOM_DEV_BASE_URL }).baseUrl,
        ).toBe(BOOM_DEV_BASE_URL)
    })

    it('refuses a host that is not one of ours', () => {
        // The API key goes to this host on the first call, so an arbitrary one
        // is a credential leak, not a misconfiguration to shrug at.
        expect(() =>
            resolveOptions({
                ...KEY,
                baseUrl: 'https://evil.example.com' as never,
            }),
        ).toThrow(BoomConfigError)
    })

    it('names the allowed gateways when it refuses one', () => {
        expect(() =>
            resolveOptions({
                ...KEY,
                baseUrl: 'http://localhost:3000' as never,
            }),
        ).toThrow(
            /platform\.boomevents\.org or https:\/\/platform\.boomevents\.dev/,
        )
    })

    it('exchanges the API key against the gateway it was given', async () => {
        const calls: string[] = []
        const fetch = (async (url: string) => {
            calls.push(url)
            return new Response(
                JSON.stringify({
                    accessToken: 'jwt',
                    tokenType: 'Bearer',
                    expiresIn: 3600,
                }),
                { headers: { 'Content-Type': 'application/json' } },
            )
        }) as never

        const { tokenProvider } = createBoomConfig(
            { ...KEY, baseUrl: BOOM_DEV_BASE_URL, fetch },
            'storefront',
        )

        await tokenProvider!()

        // The token endpoint must follow the gateway; exchanging against
        // production and then calling development would fail every request.
        expect(calls[0]).toBe(
            `${BOOM_DEV_BASE_URL}/organizer-storefront/v1/auth/token`,
        )
    })
})

describe('asBoomBaseUrl', () => {
    it('narrows a known gateway, with or without a trailing slash', () => {
        expect(asBoomBaseUrl(BOOM_DEV_BASE_URL)).toBe(BOOM_DEV_BASE_URL)
        expect(asBoomBaseUrl(`${BOOM_BASE_URL}/`)).toBe(BOOM_BASE_URL)
    })

    it('returns null for anything else, including undefined', () => {
        expect(asBoomBaseUrl(undefined)).toBeNull()
        expect(asBoomBaseUrl('')).toBeNull()
        expect(asBoomBaseUrl('https://platform.boomevents.com')).toBeNull()
    })
})

describe('createBoomConfig', () => {
    it('produces the parameter object a generated Configuration accepts', () => {
        const { configuration } = createBoomConfig(KEY, 'storefront')

        expect(configuration.basePath).toBe(BOOM_BASE_URL)
        expect(typeof configuration.fetchApi).toBe('function')
        expect(configuration.credentials).toBe('same-origin')
    })

    it('points at the development gateway when asked', () => {
        const { configuration } = createBoomConfig(
            { ...KEY, baseUrl: BOOM_DEV_BASE_URL },
            'storefront',
        )

        expect(configuration.basePath).toBe(BOOM_DEV_BASE_URL)
    })

    it('builds a token provider from an API key', () => {
        const { tokenProvider } = createBoomConfig(KEY, 'storefront')

        expect(tokenProvider).toBeDefined()
        expect(tokenProvider!.tenantId()).toBeUndefined()
    })

    it('skips the token provider when a bearer token is supplied', () => {
        const { tokenProvider } = createBoomConfig(
            { token: 'jwt' },
            'storefront',
        )

        expect(tokenProvider).toBeUndefined()
    })

    it('lets an explicit token win over an API key', () => {
        const { tokenProvider } = createBoomConfig(
            { ...KEY, token: 'jwt' },
            'storefront',
        )

        expect(tokenProvider).toBeUndefined()
    })

    it('orders middleware auth -> caller -> 401 retry -> error mapping', () => {
        const custom = { post: async () => undefined }
        const { configuration } = createBoomConfig(
            { ...KEY, middleware: [custom] },
            'storefront',
        )

        expect(configuration.middleware).toHaveLength(4)
        expect(configuration.middleware![1]).toBe(custom)
        // Error mapping stays last so caller middleware sees the raw response.
        expect(configuration.middleware![3].onError).toBeDefined()
    })

    it('omits the 401 retry when there is no key to re-exchange', () => {
        const { configuration } = createBoomConfig(
            { token: 'jwt' },
            'storefront',
        )

        expect(configuration.middleware).toHaveLength(2)
    })
})

describe('AUTH_PATHS', () => {
    it('points each surface at its own token endpoint', () => {
        expect(AUTH_PATHS.storefront).toBe(
            '/organizer-storefront/v1/auth/token',
        )
        expect(AUTH_PATHS.management).toBe(
            '/organizer-management/v1/auth/token',
        )
    })
})

describe('BOOM_BASE_URL', () => {
    it('points at the platform gateway without a trailing slash', () => {
        expect(BOOM_BASE_URL).toMatch(/^https:\/\//)
        expect(BOOM_BASE_URL.endsWith('/')).toBe(false)
    })
})
