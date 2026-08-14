import { type ApiKeyTokenProvider, createApiKeyTokenProvider } from './api-key'
import { BOOM_BASE_URL, BOOM_BASE_URLS } from './environments'
import { BoomConfigError } from './errors'
import { createFetcher } from './fetcher'
import {
    createAuthMiddleware,
    createErrorMiddleware,
    createRetryOnUnauthorizedMiddleware,
} from './middleware'
import {
    type BoomClientOptions,
    DEFAULT_RETRY,
    type ResolvedOptions,
    type ResolvedRetryOptions,
    type RetryOptions,
} from './options'
import type { ConfigurationParameters, FetchAPI, HTTPHeaders } from './types'
import { SDK_VERSION } from './version'

/** Auth endpoint per surface — where an API key is exchanged for a token. */
export const AUTH_PATHS = {
    storefront: '/organizer-storefront/v1/auth/token',
    management: '/organizer-management/v1/auth/token',
} as const

export type BoomSurface = keyof typeof AUTH_PATHS

export interface BoomConfigResult {
    configuration: ConfigurationParameters
    /** Present when `apiKey` was used; exposes the organizer id after exchange. */
    tokenProvider?: ApiKeyTokenProvider
}

/**
 * Builds the parameter object the generated `Configuration` accepts.
 *
 * `surface` decides which `/auth/token` endpoint an API key is exchanged
 * against — the two APIs issue their own tokens.
 *
 * ```ts
 * const { configuration } = createBoomConfig({ apiKey }, 'storefront')
 * ```
 */
export function createBoomConfig(
    options: BoomClientOptions,
    surface: BoomSurface,
): BoomConfigResult {
    const resolved = resolveOptions(options)
    const fetcher = createFetcher(resolved)

    // An explicit token wins; otherwise exchange the API key for one.
    const tokenProvider = resolved.token
        ? undefined
        : resolved.apiKey
          ? createApiKeyTokenProvider({
                baseUrl: resolved.baseUrl,
                apiKey: resolved.apiKey,
                path: AUTH_PATHS[surface],
                // Exchange goes through the same fetcher, so it inherits the
                // caller's fetch, timeouts and onRequest hook. Not the retries:
                // it is a POST, which the default `methods` list excludes.
                fetch: fetcher,
            })
          : undefined

    const token = resolved.token ?? tokenProvider

    return {
        tokenProvider,
        configuration: {
            basePath: resolved.baseUrl,
            headers: resolved.headers,
            credentials: resolved.credentials,
            fetchApi: fetcher,
            middleware: [
                ...(token ? [createAuthMiddleware(token)] : []),
                ...resolved.middleware,
                // Before the error middleware, which turns a 401 into a throw.
                ...(tokenProvider
                    ? [createRetryOnUnauthorizedMiddleware(tokenProvider)]
                    : []),
                createErrorMiddleware(),
            ],
        },
    }
}

export function resolveOptions(options: BoomClientOptions): ResolvedOptions {
    if (!options) {
        throw new BoomConfigError(
            'Client options are required — at least an apiKey or a token',
        )
    }

    if (!options.fetch && typeof globalThis.fetch !== 'function') {
        throw new BoomConfigError(
            'No fetch implementation available. Upgrade to Node 18+ or pass `fetch` explicitly.',
        )
    }

    // A caller's fetch is called as given: rebinding it would break a method
    // that needs its own receiver, such as a Cloudflare service binding. The
    // global one is read per call so a `fetch` patched later — MSW, a test
    // stub — still applies to a client built at module scope.
    const fetchImpl: FetchAPI =
        options.fetch ?? ((url, init) => globalThis.fetch(url, init))

    if (!options.apiKey && !options.token) {
        throw new BoomConfigError(
            'Either apiKey or token is required — every endpoint on these APIs is authenticated',
        )
    }

    // Checked rather than trusted: `baseUrl` usually arrives from an env
    // variable, and the API key goes out on the first request to whatever it
    // names. A value that is not one of ours must never get that key.
    const baseUrl = options.baseUrl ?? BOOM_BASE_URL

    if (!(BOOM_BASE_URLS as readonly string[]).includes(baseUrl)) {
        throw new BoomConfigError(
            `baseUrl must be one of ${BOOM_BASE_URLS.join(' or ')}, got "${baseUrl}"`,
        )
    }

    return {
        apiKey: options.apiKey,
        token: options.token,
        baseUrl,
        headers: buildHeaders(options),
        fetch: fetchImpl,
        timeoutMs: options.timeoutMs ?? 30_000,
        retry: options.retry === false ? null : mergeRetry(options.retry),
        credentials: options.credentials ?? 'same-origin',
        onRequest: options.onRequest,
        middleware: options.middleware ?? [],
    }
}

/**
 * Overlays the caller's retry options on the defaults, ignoring keys set to
 * `undefined`. A plain spread would let `{ attempts: undefined }` — easy to
 * produce from an env lookup — overwrite the default and silently switch
 * retrying off, since `Required<RetryOptions>` cannot catch it.
 */
function mergeRetry(retry: RetryOptions | undefined): ResolvedRetryOptions {
    const merged = { ...DEFAULT_RETRY }

    for (const [key, value] of Object.entries(retry ?? {})) {
        if (value !== undefined) {
            merged[key as keyof ResolvedRetryOptions] = value as never
        }
    }

    return merged
}

function buildHeaders(options: BoomClientOptions): HTTPHeaders {
    const headers: HTTPHeaders = {}

    if (options.locale) headers['Accept-Language'] = options.locale

    // Browsers forbid setting User-Agent and will warn if we try.
    if (typeof window === 'undefined') {
        headers['User-Agent'] =
            options.userAgent ?? `@boomevents/sdk/${SDK_VERSION}`
    }

    return { ...headers, ...options.headers }
}
