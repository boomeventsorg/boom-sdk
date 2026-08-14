import { BoomApiError, BoomConfigError, parseErrorBody } from './errors'
import type { FetchAPI } from './types'

/**
 * Exchanging an API key for a bearer token.
 *
 * Both APIs authenticate the same way: `POST <surface>/v1/auth/token` with an
 * `X-Api-Key` header returns a JWT and the organizer (tenant) the key belongs
 * to. Every other call carries that JWT as a bearer.
 *
 * The token is fetched once and kept. There is no timer and no proactive
 * refresh — if the server ever rejects it, the next call exchanges again (see
 * `createRetryOnUnauthorizedMiddleware`), which covers expiry without the SDK
 * having to predict it.
 *
 * The API key is long-lived and grants access to the organizer's data, so it
 * belongs on a server. See docs/authentication.md.
 */

export interface ApiKeyTokenResponse {
    accessToken: string
    tokenType: string
    /** Lifetime in seconds, as reported by the platform. */
    expiresIn: number
    /** Organizer the key belongs to. Handy for logging; not needed for calls. */
    tenantId?: string
}

export interface TokenExchangeOptions {
    /** Gateway origin. `createBoomConfig` always passes `BOOM_BASE_URL`. */
    baseUrl: string
    apiKey: string
    /** Auth path for the surface, e.g. `/organizer-storefront/v1/auth/token`. */
    path: string
    fetch: FetchAPI
    /** Called after every successful exchange. Useful for logging. */
    onExchange?: (response: ApiKeyTokenResponse) => void
}

export interface ApiKeyTokenProvider {
    /** Resolves the bearer token, exchanging on first use. */
    (): Promise<string>
    /** The cached token, if one was issued. Never triggers an exchange. */
    current: () => string | null
    /** Organizer id from the most recent exchange, once one has happened. */
    tenantId: () => string | undefined
    /** Drops the cached token, so the next call exchanges again. */
    reset: () => void
}

export function createApiKeyTokenProvider(
    options: TokenExchangeOptions,
): ApiKeyTokenProvider {
    if (!options.apiKey) {
        throw new BoomConfigError('apiKey is required to exchange for a token')
    }

    const url = `${options.baseUrl.replace(/\/+$/, '')}${options.path}`

    let token: string | null = null
    let tenantId: string | undefined
    // Concurrent callers share one exchange instead of each firing their own.
    let inFlight: Promise<string> | null = null

    async function exchange(): Promise<string> {
        const response = await options.fetch(url, {
            method: 'POST',
            headers: {
                'X-Api-Key': options.apiKey,
                Accept: 'application/json',
            },
        })

        if (!response.ok) {
            throw new BoomApiError({
                status: response.status,
                statusText: response.statusText,
                url,
                method: 'POST',
                body: await parseErrorBody(response.clone()),
                response,
            })
        }

        const body = (await response.json()) as ApiKeyTokenResponse
        options.onExchange?.(body)

        tenantId = body.tenantId
        return body.accessToken
    }

    const provider = async function resolveToken(): Promise<string> {
        if (token) return token

        if (!inFlight) {
            inFlight = exchange().finally(() => {
                inFlight = null
            })
        }

        token = await inFlight
        return token
    } as ApiKeyTokenProvider

    provider.current = () => token
    provider.tenantId = () => tenantId
    provider.reset = () => {
        token = null
    }

    return provider
}
