import { afterEach, describe, expect, it, vi } from 'vitest'

import { BoomNetworkError, BoomTimeoutError } from '../errors'
import { createFetcher } from '../fetcher'
import { DEFAULT_RETRY, type ResolvedOptions } from '../options'
import { fetchSequence, jsonResponse } from './helpers'

function options(overrides: Partial<ResolvedOptions> = {}): ResolvedOptions {
    return {
        baseUrl: 'https://platform.boomevents.org',
        headers: {},
        fetch: fetchSequence(jsonResponse({})).fetch,
        timeoutMs: 0,
        retry: { ...DEFAULT_RETRY, backoffMs: 1, maxBackoffMs: 2 },
        credentials: 'same-origin',
        middleware: [],
        ...overrides,
    }
}

afterEach(() => {
    vi.useRealTimers()
    // Restoring here, not at the end of a test body: a failing assertion would
    // otherwise leak a stubbed setTimeout into every test that follows.
    vi.restoreAllMocks()
})

describe('createFetcher', () => {
    it('passes a successful response straight through', async () => {
        const upstream = fetchSequence(jsonResponse({ ok: 1 }))
        const fetcher = createFetcher(options({ fetch: upstream.fetch }))

        const response = await fetcher('https://platform.test/acts')

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ ok: 1 })
        expect(upstream.callCount).toBe(1)
    })

    it('retries a retryable status on an idempotent method', async () => {
        const upstream = fetchSequence(
            jsonResponse({}, { status: 503 }),
            jsonResponse({}, { status: 503 }),
            jsonResponse({ ok: 1 }),
        )
        const fetcher = createFetcher(options({ fetch: upstream.fetch }))

        const response = await fetcher('https://platform.test/acts', {
            method: 'GET',
        })

        expect(response.status).toBe(200)
        expect(upstream.callCount).toBe(3)
    })

    it('gives up after the configured number of attempts', async () => {
        const upstream = fetchSequence(jsonResponse({}, { status: 500 }))
        const fetcher = createFetcher(
            options({
                fetch: upstream.fetch,
                retry: {
                    ...DEFAULT_RETRY,
                    attempts: 2,
                    backoffMs: 1,
                    maxBackoffMs: 2,
                },
            }),
        )

        const response = await fetcher('https://platform.test/acts', {
            method: 'GET',
        })

        expect(response.status).toBe(500)
        // One initial attempt plus two retries.
        expect(upstream.callCount).toBe(3)
    })

    it('never replays a POST, so a half-applied write is not repeated', async () => {
        const upstream = fetchSequence(jsonResponse({}, { status: 503 }))
        const fetcher = createFetcher(options({ fetch: upstream.fetch }))

        const response = await fetcher('https://platform.test/orders', {
            method: 'POST',
        })

        expect(response.status).toBe(503)
        expect(upstream.callCount).toBe(1)
    })

    it('does not retry when retrying is switched off', async () => {
        const upstream = fetchSequence(jsonResponse({}, { status: 503 }))
        const fetcher = createFetcher(
            options({ fetch: upstream.fetch, retry: null }),
        )

        await fetcher('https://platform.test/acts', { method: 'GET' })

        expect(upstream.callCount).toBe(1)
    })

    it('only retries the statuses it was configured with', async () => {
        const upstream = fetchSequence(jsonResponse({}, { status: 418 }))
        const fetcher = createFetcher(options({ fetch: upstream.fetch }))

        const response = await fetcher('https://platform.test/acts', {
            method: 'GET',
        })

        expect(response.status).toBe(418)
        expect(upstream.callCount).toBe(1)
    })

    it('honours Retry-After in seconds', async () => {
        const upstream = fetchSequence(
            jsonResponse({}, { status: 429, headers: { 'Retry-After': '2' } }),
            jsonResponse({ ok: 1 }),
        )
        const sleeps: number[] = []
        vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
            handler: () => void,
            ms?: number,
        ) => {
            sleeps.push(ms ?? 0)
            handler()
            return 0
        }) as unknown as typeof setTimeout)

        const fetcher = createFetcher(
            options({
                fetch: upstream.fetch,
                retry: { ...DEFAULT_RETRY, backoffMs: 1, maxBackoffMs: 60_000 },
            }),
        )

        await fetcher('https://platform.test/acts', { method: 'GET' })

        expect(sleeps).toEqual([2000])
    })

    it('caps Retry-After at maxBackoffMs', async () => {
        const upstream = fetchSequence(
            jsonResponse(
                {},
                { status: 429, headers: { 'Retry-After': '3600' } },
            ),
            jsonResponse({ ok: 1 }),
        )
        const sleeps: number[] = []
        vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
            handler: () => void,
            ms?: number,
        ) => {
            sleeps.push(ms ?? 0)
            handler()
            return 0
        }) as unknown as typeof setTimeout)

        const fetcher = createFetcher(
            options({
                fetch: upstream.fetch,
                retry: { ...DEFAULT_RETRY, backoffMs: 1, maxBackoffMs: 5_000 },
            }),
        )

        await fetcher('https://platform.test/acts', { method: 'GET' })

        expect(sleeps).toEqual([5000])
    })

    it('honours Retry-After given as an HTTP date', async () => {
        const upstream = fetchSequence(
            jsonResponse(
                {},
                {
                    status: 503,
                    headers: {
                        'Retry-After': new Date(
                            Date.now() + 3_000,
                        ).toUTCString(),
                    },
                },
            ),
            jsonResponse({ ok: 1 }),
        )
        const sleeps: number[] = []
        vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
            handler: () => void,
            ms?: number,
        ) => {
            sleeps.push(ms ?? 0)
            handler()
            return 0
        }) as unknown as typeof setTimeout)

        const fetcher = createFetcher(
            options({
                fetch: upstream.fetch,
                retry: { ...DEFAULT_RETRY, backoffMs: 1, maxBackoffMs: 60_000 },
            }),
        )

        await fetcher('https://platform.test/acts', { method: 'GET' })

        // Second granularity, so allow a little slack around the 3s target.
        expect(sleeps[0]).toBeGreaterThan(1_500)
        expect(sleeps[0]).toBeLessThanOrEqual(3_000)
    })

    it('falls back to backoff when Retry-After is not a value it understands', async () => {
        const upstream = fetchSequence(
            jsonResponse(
                {},
                { status: 503, headers: { 'Retry-After': 'soon-ish' } },
            ),
            jsonResponse({ ok: 1 }),
        )
        const sleeps: number[] = []
        vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
            handler: () => void,
            ms?: number,
        ) => {
            sleeps.push(ms ?? 0)
            handler()
            return 0
        }) as unknown as typeof setTimeout)

        const fetcher = createFetcher(
            options({
                fetch: upstream.fetch,
                retry: {
                    ...DEFAULT_RETRY,
                    backoffMs: 400,
                    maxBackoffMs: 5_000,
                },
            }),
        )

        await fetcher('https://platform.test/acts', { method: 'GET' })

        // Full jitter: somewhere in [50%, 100%] of the 400ms base delay.
        expect(sleeps[0]).toBeGreaterThanOrEqual(200)
        expect(sleeps[0]).toBeLessThanOrEqual(400)
    })

    it('leaves the caller signal untouched when timeouts are disabled', async () => {
        const controller = new AbortController()
        const seen: Array<AbortSignal | null | undefined> = []

        const recordingFetch = (async (_url: string, init?: RequestInit) => {
            seen.push(init?.signal)
            return jsonResponse({ ok: 1 })
        }) as unknown as ResolvedOptions['fetch']

        const fetcher = createFetcher(
            options({ fetch: recordingFetch, timeoutMs: 0, retry: null }),
        )

        await fetcher('https://platform.test/acts', {
            signal: controller.signal,
        })

        expect(seen[0]).toBe(controller.signal)
    })

    it('composes caller and timeout signals without AbortSignal.any', async () => {
        // Node 18 and older browsers lack AbortSignal.any; the fallback path
        // has to abort on whichever signal fires first.
        const original = AbortSignal.any
        // @ts-expect-error — deliberately simulating a runtime without it
        AbortSignal.any = undefined

        try {
            const controller = new AbortController()
            const abortingFetch = (async (_url: string, init?: RequestInit) =>
                new Promise<Response>((_resolve, reject) => {
                    init?.signal?.addEventListener('abort', () => {
                        const error = new Error('aborted')
                        error.name = 'AbortError'
                        reject(error)
                    })
                })) as unknown as ResolvedOptions['fetch']

            const fetcher = createFetcher(
                options({
                    fetch: abortingFetch,
                    timeoutMs: 5_000,
                    retry: null,
                }),
            )

            const promise = fetcher('https://platform.test/acts', {
                signal: controller.signal,
            })
            controller.abort()

            await expect(promise).rejects.toMatchObject({ name: 'AbortError' })
        } finally {
            AbortSignal.any = original
        }
    })

    it('handles a caller signal that was already aborted', async () => {
        const original = AbortSignal.any
        // @ts-expect-error — exercising the fallback path
        AbortSignal.any = undefined

        try {
            const controller = new AbortController()
            controller.abort()

            const abortingFetch = (async (_url: string, init?: RequestInit) => {
                if (init?.signal?.aborted) {
                    const error = new Error('aborted')
                    error.name = 'AbortError'
                    throw error
                }
                return jsonResponse({ ok: 1 })
            }) as unknown as ResolvedOptions['fetch']

            const fetcher = createFetcher(
                options({
                    fetch: abortingFetch,
                    timeoutMs: 5_000,
                    retry: null,
                }),
            )

            await expect(
                fetcher('https://platform.test/acts', {
                    signal: controller.signal,
                }),
            ).rejects.toMatchObject({ name: 'AbortError' })
        } finally {
            AbortSignal.any = original
        }
    })

    it('does not replay a request whose body is a stream', async () => {
        const upstream = fetchSequence(jsonResponse({}, { status: 503 }))
        const fetcher = createFetcher(options({ fetch: upstream.fetch }))

        const body = new ReadableStream({
            start(controller) {
                controller.enqueue(new TextEncoder().encode('x'))
                controller.close()
            },
        })

        await fetcher('https://platform.test/upload', { method: 'PUT', body })

        // The stream is consumed by the first attempt; replaying would send nothing.
        expect(upstream.callCount).toBe(1)
    })

    it('reports a network failure as BoomNetworkError', async () => {
        const upstream = fetchSequence(new TypeError('fetch failed'))
        const fetcher = createFetcher(
            options({ fetch: upstream.fetch, retry: null }),
        )

        await expect(
            fetcher('https://platform.test/acts'),
        ).rejects.toBeInstanceOf(BoomNetworkError)
    })

    it('retries a network failure and can still succeed', async () => {
        const upstream = fetchSequence(
            new TypeError('fetch failed'),
            jsonResponse({ ok: 1 }),
        )
        const fetcher = createFetcher(options({ fetch: upstream.fetch }))

        const response = await fetcher('https://platform.test/acts', {
            method: 'GET',
        })

        expect(response.status).toBe(200)
        expect(upstream.callCount).toBe(2)
    })

    it('reports a timeout as BoomTimeoutError', async () => {
        const slowFetch = (async (_url: string, init?: RequestInit) =>
            new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => {
                    reject(init.signal?.reason ?? new Error('aborted'))
                })
            })) as unknown as ResolvedOptions['fetch']

        const fetcher = createFetcher(
            options({ fetch: slowFetch, timeoutMs: 10, retry: null }),
        )

        await expect(
            fetcher('https://platform.test/acts'),
        ).rejects.toBeInstanceOf(BoomTimeoutError)
    })

    it('lets the caller cancel without dressing it up as an SDK error', async () => {
        const controller = new AbortController()

        const abortingFetch = (async (_url: string, init?: RequestInit) =>
            new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => {
                    const error = new Error('aborted')
                    error.name = 'AbortError'
                    reject(error)
                })
            })) as unknown as ResolvedOptions['fetch']

        const fetcher = createFetcher(
            options({ fetch: abortingFetch, retry: null }),
        )

        const promise = fetcher('https://platform.test/acts', {
            signal: controller.signal,
        })
        controller.abort()

        await expect(promise).rejects.toMatchObject({ name: 'AbortError' })
    })

    it('keeps the caller’s own deadline theirs, not a BoomTimeoutError', async () => {
        // AbortSignal.timeout aborts with a TimeoutError. Reading that as the
        // SDK's own timeout would retry a dead signal and then report the
        // client-wide timeoutMs instead of the caller's.
        const upstream = fetchSequence(
            (() => {
                const error = new Error(
                    'The operation was aborted due to timeout',
                )
                error.name = 'TimeoutError'
                return error
            })(),
        )

        const fetcher = createFetcher(
            options({ fetch: upstream.fetch, timeoutMs: 30_000 }),
        )

        const error = await fetcher('https://platform.test/acts', {
            method: 'GET',
            signal: AbortSignal.timeout(1),
        }).catch((e: unknown) => e)

        await new Promise((resolve) => setTimeout(resolve, 5))

        expect(error).toMatchObject({ name: 'TimeoutError' })
        expect(error).not.toBeInstanceOf(BoomTimeoutError)
        expect(upstream.callCount).toBe(1)
    })

    it('passes a custom abort reason through instead of retrying it', async () => {
        const controller = new AbortController()
        const reason = new Error('user navigated away')
        controller.abort(reason)

        const upstream = fetchSequence(reason)
        const fetcher = createFetcher(options({ fetch: upstream.fetch }))

        await expect(
            fetcher('https://platform.test/acts', {
                method: 'GET',
                signal: controller.signal,
            }),
        ).rejects.toBe(reason)

        // A deliberate cancellation is not a network failure worth repeating.
        expect(upstream.callCount).toBe(1)
    })

    it('stops waiting out the backoff when the caller gives up', async () => {
        const controller = new AbortController()
        const upstream = fetchSequence(
            jsonResponse({}, { status: 429, headers: { 'Retry-After': '30' } }),
            jsonResponse({ ok: 1 }),
        )

        const fetcher = createFetcher(
            options({
                fetch: upstream.fetch,
                retry: { ...DEFAULT_RETRY, maxBackoffMs: 30_000 },
            }),
        )

        const promise = fetcher('https://platform.test/acts', {
            method: 'GET',
            signal: controller.signal,
        })

        // The fetcher is now sitting in a 30s backoff.
        await new Promise((resolve) => setTimeout(resolve, 5))
        controller.abort()

        await expect(promise).rejects.toMatchObject({ name: 'AbortError' })
        expect(upstream.callCount).toBe(1)
    })

    it('reports every attempt through onRequest', async () => {
        const upstream = fetchSequence(
            jsonResponse({}, { status: 503 }),
            jsonResponse({ ok: 1 }),
        )
        const seen: Array<{ status?: number; attempt: number }> = []

        const fetcher = createFetcher(
            options({
                fetch: upstream.fetch,
                onRequest: ({ status, attempt }) =>
                    seen.push({ status, attempt }),
            }),
        )

        await fetcher('https://platform.test/acts', { method: 'GET' })

        expect(seen).toEqual([
            { status: 503, attempt: 0 },
            { status: 200, attempt: 1 },
        ])
    })

    it('releases the body of a response it is about to retry over', async () => {
        // An unread body holds its connection out of the pool until the GC
        // gets to it, which on a long-lived server is long enough to matter.
        let cancelled = false

        const failing = new Response(
            new ReadableStream({
                start(controller) {
                    controller.enqueue(new TextEncoder().encode('{"busy":1}'))
                },
                cancel() {
                    cancelled = true
                },
            }),
            { status: 503 },
        )

        let call = 0
        const fetch = (async () => {
            call += 1
            return call === 1 ? failing : jsonResponse({ ok: 1 })
        }) as ResolvedOptions['fetch']

        const fetcher = createFetcher(options({ fetch }))

        const response = await fetcher('https://platform.test/acts', {
            method: 'GET',
        })

        expect(response.status).toBe(200)
        expect(cancelled).toBe(true)
    })

    it('does not let a throwing onRequest break the call it observes', async () => {
        const upstream = fetchSequence(jsonResponse({ ok: 1 }))
        const fetcher = createFetcher(
            options({
                fetch: upstream.fetch,
                onRequest: () => {
                    throw new Error('metrics backend is down')
                },
            }),
        )

        const response = await fetcher('https://platform.test/acts')

        expect(response.status).toBe(200)
    })
})
