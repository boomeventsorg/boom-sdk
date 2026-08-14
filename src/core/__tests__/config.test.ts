import { afterEach, describe, expect, it, vi } from 'vitest'

import {
    AUTH_PATHS,
    BOOM_BASE_URL,
    createBoomConfig,
    resolveOptions,
} from '../config'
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

describe('createBoomConfig', () => {
    it('produces the parameter object a generated Configuration accepts', () => {
        const { configuration } = createBoomConfig(KEY, 'storefront')

        // The gateway is fixed — there is nothing to point elsewhere.
        expect(configuration.basePath).toBe(BOOM_BASE_URL)
        expect(typeof configuration.fetchApi).toBe('function')
        expect(configuration.credentials).toBe('same-origin')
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
