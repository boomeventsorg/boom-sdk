import { describe, expect, it } from 'vitest'

import {
    BoomApiError,
    BoomConfigError,
    BoomNetworkError,
    BoomTimeoutError,
    isBoomApiError,
    isBoomError,
    parseErrorBody,
} from '../errors'
import { jsonResponse, problemResponse } from './helpers'

function apiError(body: unknown, status = 400): BoomApiError {
    return new BoomApiError({
        status,
        statusText: 'Bad Request',
        url: 'https://platform.test/acts',
        method: 'POST',
        body,
        response: new Response(null, { status }),
    })
}

describe('BoomApiError', () => {
    it('exposes the platform error code from problem details', () => {
        const error = apiError(
            { title: 'Resource not found.', status: 404 },
            404,
        )

        expect(error.code).toBe('Resource not found.')
        expect(error.status).toBe(404)
        expect(error.isNotFound).toBe(true)
    })

    it('exposes field-level validation errors', () => {
        const error = apiError({
            title: 'One or more validation errors occurred.',
            errors: {
                'localizations[0].title': ['The Title field is required.'],
                email: ['Invalid email'],
            },
        })

        expect(error.validationErrors).toEqual({
            'localizations[0].title': ['The Title field is required.'],
            email: ['Invalid email'],
        })
        expect(error.isValidationError).toBe(true)
    })

    it('reports no validation errors when the body carries none', () => {
        expect(apiError({ title: 'Nope' }).validationErrors).toEqual({})
        expect(apiError('plain text').validationErrors).toEqual({})
        expect(apiError(null).validationErrors).toEqual({})
    })

    it('maps statuses onto the guards callers branch on', () => {
        expect(apiError({}, 401).isUnauthorized).toBe(true)
        expect(apiError({}, 403).isForbidden).toBe(true)
        expect(apiError({}, 404).isNotFound).toBe(true)
        expect(apiError({}, 422).isValidationError).toBe(true)
        expect(apiError({}, 429).isRateLimited).toBe(true)
        expect(apiError({}, 503).isServerError).toBe(true)
        expect(apiError({}, 200).isServerError).toBe(false)
    })

    it('puts something useful in the message', () => {
        const withDetail = apiError({ detail: 'Act is already published' })
        expect(withDetail.message).toContain('POST https://platform.test/acts')
        expect(withDetail.message).toContain('Act is already published')

        const withFields = apiError({ errors: { email: ['Required'] } })
        expect(withFields.message).toContain('email: Required')
    })

    it('survives instanceof across the class hierarchy', () => {
        const error = apiError({})

        expect(error).toBeInstanceOf(BoomApiError)
        expect(error).toBeInstanceOf(Error)
        expect(isBoomApiError(error)).toBe(true)
        expect(isBoomError(error)).toBe(true)
        expect(error.name).toBe('BoomApiError')
        expect(error.kind).toBe('api')
    })
})

describe('the other error kinds', () => {
    it('are distinguishable from an API error', () => {
        const network = new BoomNetworkError('https://platform.test', 'GET')
        const timeout = new BoomTimeoutError(
            'https://platform.test',
            'GET',
            30_000,
        )
        const config = new BoomConfigError('baseUrl is required')

        for (const error of [network, timeout, config]) {
            expect(isBoomError(error)).toBe(true)
            expect(isBoomApiError(error)).toBe(false)
        }

        expect(network.kind).toBe('network')
        expect(timeout.kind).toBe('timeout')
        expect(config.kind).toBe('config')
        expect(timeout.message).toContain('30000ms')
    })

    it('keeps the original failure as the cause', () => {
        const cause = new TypeError('fetch failed')
        const error = new BoomNetworkError('https://platform.test', 'GET', {
            cause,
        })

        expect(error.cause).toBe(cause)
    })

    it('is not mistaken for an SDK error when it is a plain Error', () => {
        expect(isBoomError(new Error('something else'))).toBe(false)
        expect(isBoomError(null)).toBe(false)
        expect(isBoomError('string')).toBe(false)
    })
})

describe('parseErrorBody', () => {
    it('parses JSON and problem+json', async () => {
        expect(
            await parseErrorBody(jsonResponse({ title: 'x' }, { status: 400 })),
        ).toEqual({
            title: 'x',
        })
        expect(
            await parseErrorBody(problemResponse({ title: 'y' }, 400)),
        ).toEqual({
            title: 'y',
        })
    })

    it('returns text bodies as text', async () => {
        const response = new Response('upstream exploded', {
            status: 502,
            headers: { 'Content-Type': 'text/plain' },
        })

        expect(await parseErrorBody(response)).toBe('upstream exploded')
    })

    it('returns null rather than throwing on a body it cannot read', async () => {
        const malformed = new Response('{not json', {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
        })
        expect(await parseErrorBody(malformed)).toBeNull()

        const empty = new Response('', {
            status: 500,
            headers: { 'Content-Type': 'text/plain' },
        })
        expect(await parseErrorBody(empty)).toBeNull()

        const binary = new Response(new Uint8Array([1, 2, 3]), {
            status: 500,
            headers: { 'Content-Type': 'application/pdf' },
        })
        expect(await parseErrorBody(binary)).toBeNull()
    })
})
