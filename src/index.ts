/**
 * `@boomevents/sdk` — shared core.
 *
 * The two APIs live behind subpath exports:
 *
 * ```ts
 * import { createStorefrontClient } from '@boomevents/sdk/storefront'
 * import { createManagementClient } from '@boomevents/sdk/management'
 * ```
 */

export {
    type ApiKeyTokenProvider,
    type ApiKeyTokenResponse,
    createApiKeyTokenProvider,
    type TokenExchangeOptions,
} from './core/api-key'
export {
    AUTH_PATHS,
    type BoomConfigResult,
    type BoomSurface,
    createBoomConfig,
    resolveOptions,
} from './core/config'
export {
    asBoomBaseUrl,
    BOOM_BASE_URL,
    BOOM_BASE_URLS,
    BOOM_DEV_BASE_URL,
    type BoomBaseUrl,
} from './core/environments'
export {
    BoomApiError,
    type BoomApiErrorInit,
    BoomConfigError,
    BoomError,
    BoomNetworkError,
    BoomTimeoutError,
    isBoomApiError,
    isBoomError,
    parseErrorBody,
    type ProblemDetailsBody,
} from './core/errors'
export {
    type BoomClientOptions,
    DEFAULT_RETRY,
    type RequestInfoEvent,
    type ResolvedOptions,
    type ResolvedRetryOptions,
    type RetryOptions,
    type TokenProvider,
} from './core/options'
export type {
    ApiCtor,
    ConfigurationCtor,
    ConfigurationParameters,
    ErrorContext,
    FetchAPI,
    FetchParams,
    HTTPHeaders,
    HTTPQuery,
    Middleware,
    RequestContext,
    ResponseContext,
} from './core/types'
export { SDK_VERSION } from './core/version'
