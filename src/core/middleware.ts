import type { ApiKeyTokenProvider } from './api-key'
import { BoomApiError, parseErrorBody } from './errors'
import type { TokenProvider } from './options'
import type { Middleware } from './types'

/**
 * Attaches `Authorization: Bearer <token>`, resolving the token per request so
 * a server-side caller can read it from the current session on every call.
 * A header set explicitly on the request always wins.
 */
export function createAuthMiddleware(token: TokenProvider): Middleware {
    return {
        async pre({ url, init }) {
            const headers = new Headers(init.headers)
            if (headers.has('Authorization')) return { url, init }

            const value = typeof token === 'function' ? await token() : token
            if (!value) return { url, init }

            headers.set('Authorization', `Bearer ${value}`)
            return { url, init: { ...init, headers } }
        },
    }
}

/**
 * Retries once with a freshly exchanged token when the platform answers 401.
 *
 * This is what makes a proactive refresh unnecessary: instead of predicting
 * when the token lapses, the SDK reacts to the server saying it has. One retry
 * only — a key that is genuinely invalid must surface as an error rather than
 * loop against the auth endpoint.
 *
 * Must sit before the error middleware, which converts a 401 into a throw.
 */
export function createRetryOnUnauthorizedMiddleware(
    provider: ApiKeyTokenProvider,
): Middleware {
    return {
        async post({ fetch, url, init, response }) {
            if (response.status !== 401) return response

            const headers = new Headers(init.headers)
            // One retry only.
            if (headers.get('X-Boom-Retry') === '1') return response

            // A caller-supplied Authorization is not ours to replace: falling
            // back to the organizer token would answer a call made as somebody
            // else. `current()` never exchanges, so an unauthenticated 401
            // stays a 401.
            const issued = provider.current()
            if (
                !issued ||
                headers.get('Authorization') !== `Bearer ${issued}`
            ) {
                return response
            }

            // The first attempt consumed a stream body; replaying would send
            // an empty one. The caller sees the 401 and can decide.
            if (
                typeof ReadableStream !== 'undefined' &&
                init.body instanceof ReadableStream
            ) {
                return response
            }

            provider.reset()

            const token = await provider()
            headers.set('Authorization', `Bearer ${token}`)
            headers.set('X-Boom-Retry', '1')

            return fetch(url, { ...init, headers })
        },
    }
}

/**
 * Turns non-2xx responses into `BoomApiError` with the body already parsed,
 * replacing the generated runtime's bare `ResponseError`.
 *
 * The `onError` half exists because the generated runtime wraps anything the
 * fetch layer throws into its own `FetchError`. Rethrowing from here escapes
 * that catch block, so callers keep the `BoomTimeoutError` / `BoomNetworkError`
 * / `AbortError` the fetcher produced. Must stay last in the middleware list:
 * a replacement response from an earlier `onError` wins.
 */
export function createErrorMiddleware(): Middleware {
    return {
        async onError({ error, response }) {
            if (response) return response
            throw error
        },

        async post({ url, init, response }) {
            if (response.ok) return response

            const body = await parseErrorBody(response.clone())

            throw new BoomApiError({
                status: response.status,
                statusText: response.statusText,
                url,
                method: (init.method ?? 'GET').toUpperCase(),
                body,
                response,
            })
        },
    }
}
