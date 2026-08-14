import { vi } from 'vitest'

import type { FetchAPI } from '../types'

/** Builds a `Response` the way the platform would send one. */
export function jsonResponse(
    body: unknown,
    init: { status?: number; headers?: Record<string, string> } = {},
): Response {
    return new Response(JSON.stringify(body), {
        status: init.status ?? 200,
        headers: { 'Content-Type': 'application/json', ...init.headers },
    })
}

export function problemResponse(
    body: unknown,
    status: number,
    headers: Record<string, string> = {},
): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/problem+json', ...headers },
    })
}

/**
 * A `fetch` that replays the given responses in order, recording every call.
 * A response may be an `Error`, which is thrown instead — that models a
 * network failure rather than an HTTP error.
 */
export function fetchSequence(...responses: Array<Response | Error>) {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = []
    let index = 0

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init })

        const next = responses[Math.min(index, responses.length - 1)]
        index += 1

        if (next instanceof Error) throw next
        // Each attempt needs its own body; a Response can only be read once.
        return next.clone()
    }) as unknown as FetchAPI

    return {
        fetch: fetchMock,
        calls,
        get callCount() {
            return index
        },
    }
}

/** Collapses the wait between retries so tests do not sit through backoff. */
export function withoutBackoff() {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 10_000 })
    return () => vi.useRealTimers()
}
