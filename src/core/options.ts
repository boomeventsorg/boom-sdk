import type { BoomBaseUrl } from './environments'
import type { FetchAPI, HTTPHeaders, Middleware } from './types'

/** Token, or anything that can produce one — sync or async, per request. */
export type TokenProvider =
    | string
    | (() => string | null | undefined | Promise<string | null | undefined>)

export interface RetryOptions {
    /** Extra attempts after the first one. `0` disables retrying. Default `2`. */
    attempts?: number
    /** Base delay in ms; grows exponentially per attempt. Default `300`. */
    backoffMs?: number
    /** Upper bound for a single backoff delay. Default `5000`. */
    maxBackoffMs?: number
    /** Statuses worth retrying. Default `[408, 425, 429, 500, 502, 503, 504]`. */
    statuses?: number[]
    /**
     * HTTP methods allowed to retry. Non-idempotent verbs are excluded by
     * default so a half-applied POST is never replayed.
     * Default `['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE']`.
     */
    methods?: string[]
    /** Honour a `Retry-After` header when the server sends one. Default `true`. */
    respectRetryAfter?: boolean
}

export interface BoomClientOptions {
    /**
     * Organizer API key. The SDK exchanges it for a short-lived bearer token
     * on the first call and keeps that token. There is no timer: when the
     * platform eventually answers 401, the token is exchanged again and the
     * call replayed once.
     *
     * This is the normal way to authenticate. The key is long-lived and grants
     * access to the organizer's data, so it must stay on a server.
     */
    apiKey?: string

    /**
     * Bearer token, when you already have one — e.g. exchanged elsewhere, or
     * taken from a user session. Pass a function to resolve it per request.
     *
     * Mutually exclusive with `apiKey`; if both are set, `token` wins.
     */
    token?: TokenProvider

    /**
     * Which gateway to call. Defaults to production (`BOOM_BASE_URL`).
     *
     * Only the known gateways are accepted — production and development — and
     * anything else throws `BoomConfigError` at construction. The client sends
     * your API key to this host on its first call, so it is not a free-form
     * URL. Reading one from an environment variable? Narrow it with
     * `asBoomBaseUrl` first.
     */
    baseUrl?: BoomBaseUrl

    /** Headers merged into every request. Per-request headers win. */
    headers?: HTTPHeaders

    /**
     * `fetch` implementation to use. Defaults to the global one.
     * Next.js: pass a wrapper to set `next: { revalidate }` or `cache`.
     */
    fetch?: FetchAPI

    /** Abort a single attempt after this many ms. `0` disables. Default `30000`. */
    timeoutMs?: number

    /** Retry behaviour, or `false` to switch retrying off entirely. */
    retry?: RetryOptions | false

    /** `credentials` passed to every `fetch` call. Default `'same-origin'`. */
    credentials?: RequestCredentials

    /**
     * Called for every completed request. Handy for logging, tracing and
     * request-duration metrics. Errors thrown here are swallowed.
     */
    onRequest?: (info: RequestInfoEvent) => void

    /** Extra generated-runtime middleware, appended after the SDK's own. */
    middleware?: Middleware[]

    /** Language for `Accept-Language`, e.g. `cs`, `en`. */
    locale?: string

    /** Identifies the caller in platform logs. Default `@boomevents/sdk/<version>`. */
    userAgent?: string
}

export interface RequestInfoEvent {
    method: string
    url: string
    status?: number
    durationMs: number
    attempt: number
    error?: unknown
}

export type ResolvedRetryOptions = Required<RetryOptions>

export interface ResolvedOptions {
    apiKey?: string
    token?: TokenProvider
    baseUrl: string
    headers: HTTPHeaders
    fetch: FetchAPI
    timeoutMs: number
    retry: ResolvedRetryOptions | null
    credentials: RequestCredentials
    onRequest?: (info: RequestInfoEvent) => void
    middleware: Middleware[]
}

export const DEFAULT_RETRY: ResolvedRetryOptions = {
    attempts: 2,
    backoffMs: 300,
    maxBackoffMs: 5000,
    statuses: [408, 425, 429, 500, 502, 503, 504],
    methods: ['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE'],
    respectRetryAfter: true,
}
