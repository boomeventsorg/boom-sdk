import { describe, expect, it, vi } from 'vitest'

import type { ApiKeyTokenProvider } from '../api-key'
import { BoomApiError } from '../errors'
import {
    createAuthMiddleware,
    createErrorMiddleware,
    createRetryOnUnauthorizedMiddleware,
} from '../middleware'
import type { RequestContext, ResponseContext } from '../types'
import { jsonResponse, problemResponse } from './helpers'

function requestContext(init: RequestInit = {}): RequestContext {
    return {
        fetch: vi.fn() as unknown as RequestContext['fetch'],
        url: 'https://platform.test/acts',
        init,
    }
}

function responseContext(
    response: Response,
    init: RequestInit = {},
): ResponseContext {
    return {
        fetch: vi.fn() as unknown as ResponseContext['fetch'],
        url: 'https://platform.test/acts',
        init,
        response,
    }
}

function authHeader(result: { init: RequestInit } | void): string | null {
    if (!result) return null
    return new Headers(result.init.headers).get('Authorization')
}

describe('auth middleware', () => {
    it('attaches a bearer token given as a string', async () => {
        const middleware = createAuthMiddleware('static-token')

        const result = await middleware.pre!(requestContext())

        expect(authHeader(result)).toBe('Bearer static-token')
    })

    it('resolves a token function on every request', async () => {
        const provider = vi
            .fn()
            .mockResolvedValueOnce('first')
            .mockResolvedValueOnce('second')
        const middleware = createAuthMiddleware(provider)

        expect(authHeader(await middleware.pre!(requestContext()))).toBe(
            'Bearer first',
        )
        expect(authHeader(await middleware.pre!(requestContext()))).toBe(
            'Bearer second',
        )
        expect(provider).toHaveBeenCalledTimes(2)
    })

    it('sends no header when the provider yields nothing', async () => {
        for (const value of [null, undefined, '']) {
            const middleware = createAuthMiddleware(() => value)
            expect(
                authHeader(await middleware.pre!(requestContext())),
            ).toBeNull()
        }
    })

    it('leaves an Authorization header set on the call alone', async () => {
        const provider = vi.fn().mockResolvedValue('client-token')
        const middleware = createAuthMiddleware(provider)

        const result = await middleware.pre!(
            requestContext({
                headers: { Authorization: 'Bearer per-call-token' },
            }),
        )

        expect(authHeader(result)).toBe('Bearer per-call-token')
        // The provider is not even consulted, so impersonation costs nothing.
        expect(provider).not.toHaveBeenCalled()
    })

    it('preserves headers already on the request', async () => {
        const middleware = createAuthMiddleware('token')

        const result = await middleware.pre!(
            requestContext({ headers: { 'X-Correlation-Id': 'abc' } }),
        )

        const headers = new Headers(result!.init.headers)
        expect(headers.get('X-Correlation-Id')).toBe('abc')
        expect(headers.get('Authorization')).toBe('Bearer token')
    })
})

describe('401 retry middleware', () => {
    /** A provider holding `issued`, handing out `fresh` after a reset. */
    function tokenProvider(issued: string | null, fresh = 'fresh-token') {
        let token = issued
        const provider = vi.fn(async () => {
            token = fresh
            return fresh
        }) as unknown as ApiKeyTokenProvider

        provider.current = () => token
        provider.tenantId = () => 'organizer-1'
        provider.reset = vi.fn(() => {
            token = null
        })

        return provider
    }

    function unauthorized(headers: Record<string, string>) {
        return responseContext(
            problemResponse({ title: 'Unauthorized' }, 401),
            {
                headers,
            },
        )
    }

    it('re-exchanges and replays a call it authenticated itself', async () => {
        const provider = tokenProvider('stale-token')
        const middleware = createRetryOnUnauthorizedMiddleware(provider)
        const replayed = jsonResponse({ ok: 1 })

        const context = unauthorized({ Authorization: 'Bearer stale-token' })
        context.fetch = vi.fn(async () => replayed) as typeof context.fetch

        await expect(middleware.post!(context)).resolves.toBe(replayed)

        const sent = new Headers(
            (context.fetch as unknown as ReturnType<typeof vi.fn>).mock
                .calls[0][1].headers,
        )
        expect(sent.get('Authorization')).toBe('Bearer fresh-token')
        expect(sent.get('X-Boom-Retry')).toBe('1')
    })

    it('leaves a call made with someone else’s token alone', async () => {
        const provider = tokenProvider('our-token')
        const middleware = createRetryOnUnauthorizedMiddleware(provider)

        const context = unauthorized({ Authorization: 'Bearer other-token' })
        const response = await middleware.post!(context)

        // Retrying would silently answer as the organizer instead.
        expect(response).toBe(context.response)
        expect(provider.reset).not.toHaveBeenCalled()
    })

    it('does not exchange a first token just because a call came back 401', async () => {
        const provider = tokenProvider(null)
        const middleware = createRetryOnUnauthorizedMiddleware(provider)

        const context = unauthorized({})
        await expect(middleware.post!(context)).resolves.toBe(context.response)
        expect(provider).not.toHaveBeenCalled()
    })

    it('does not replay a request whose body is a stream', async () => {
        const provider = tokenProvider('stale-token')
        const middleware = createRetryOnUnauthorizedMiddleware(provider)

        const body = new ReadableStream({
            start(controller) {
                controller.enqueue(new TextEncoder().encode('x'))
                controller.close()
            },
        })

        const context = responseContext(
            problemResponse({ title: 'Unauthorized' }, 401),
            {
                method: 'PUT',
                body,
                headers: { Authorization: 'Bearer stale-token' },
            },
        )

        // The first attempt consumed it; replaying would send an empty body.
        await expect(middleware.post!(context)).resolves.toBe(context.response)
        expect(provider.reset).not.toHaveBeenCalled()
    })

    it('retries once, then gives up', async () => {
        const provider = tokenProvider('stale-token')
        const middleware = createRetryOnUnauthorizedMiddleware(provider)

        const context = unauthorized({
            Authorization: 'Bearer stale-token',
            'X-Boom-Retry': '1',
        })

        await expect(middleware.post!(context)).resolves.toBe(context.response)
        expect(provider.reset).not.toHaveBeenCalled()
    })
})

describe('error middleware', () => {
    it('passes a successful response through untouched', async () => {
        const middleware = createErrorMiddleware()
        const response = jsonResponse({ ok: 1 })

        await expect(middleware.post!(responseContext(response))).resolves.toBe(
            response,
        )
    })

    it('throws BoomApiError with the body already parsed', async () => {
        const middleware = createErrorMiddleware()
        const response = problemResponse(
            {
                title: 'One or more validation errors occurred.',
                errors: { email: ['Required'] },
            },
            400,
        )

        const error = await middleware.post!(
            responseContext(response, { method: 'POST' }),
        ).catch((e: unknown) => e)

        expect(error).toBeInstanceOf(BoomApiError)
        const apiError = error as BoomApiError
        expect(apiError.status).toBe(400)
        expect(apiError.method).toBe('POST')
        expect(apiError.validationErrors).toEqual({ email: ['Required'] })
    })

    it('leaves the response body on the error readable by the caller', async () => {
        const middleware = createErrorMiddleware()
        const response = problemResponse({ title: 'Nope' }, 404)

        const error = (await middleware.post!(responseContext(response)).catch(
            (e: unknown) => e,
        )) as BoomApiError

        // The middleware read a clone, so this one is still unconsumed.
        expect(response.bodyUsed).toBe(false)
        await expect(error.response.json()).resolves.toEqual({ title: 'Nope' })
    })

    it('rethrows a fetch-layer failure so the generated runtime cannot swallow it', async () => {
        const middleware = createErrorMiddleware()
        const original = new Error('boom')

        await expect(
            middleware.onError!({
                fetch: vi.fn() as never,
                url: 'https://platform.test/acts',
                init: {},
                error: original,
            }),
        ).rejects.toBe(original)
    })

    it('yields to a replacement response from an earlier middleware', async () => {
        const middleware = createErrorMiddleware()
        const fallback = jsonResponse({ cached: true })

        await expect(
            middleware.onError!({
                fetch: vi.fn() as never,
                url: 'https://platform.test/acts',
                init: {},
                error: new Error('boom'),
                response: fallback,
            }),
        ).resolves.toBe(fallback)
    })
})
