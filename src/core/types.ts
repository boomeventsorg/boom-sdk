/**
 * Structural mirrors of what openapi-generator's `typescript-fetch` runtime emits.
 *
 * Each generated surface ships its own `runtime.ts`, so its `Configuration`
 * class is nominally distinct from the other's (it has a private field). The
 * *parameters* it accepts are plain interfaces though, so a single object
 * built here can be fed to either surface's own `Configuration` constructor.
 */

export type HTTPHeaders = { [key: string]: string }

export type HTTPQuery = {
    [key: string]:
        | string
        | number
        | null
        | boolean
        | Array<string | number | null | boolean>
        | Set<string | number | null | boolean>
        | HTTPQuery
}

export type FetchAPI = (url: string, init?: RequestInit) => Promise<Response>

export interface FetchParams {
    url: string
    init: RequestInit
}

export interface RequestContext {
    fetch: FetchAPI
    url: string
    init: RequestInit
}

export interface ResponseContext {
    fetch: FetchAPI
    url: string
    init: RequestInit
    response: Response
}

export interface ErrorContext {
    fetch: FetchAPI
    url: string
    init: RequestInit
    error: unknown
    response?: Response
}

export interface Middleware {
    pre?(context: RequestContext): Promise<FetchParams | void>
    post?(context: ResponseContext): Promise<Response | void>
    onError?(context: ErrorContext): Promise<Response | void>
}

export interface ConfigurationParameters {
    basePath?: string
    fetchApi?: FetchAPI
    middleware?: Middleware[]
    queryParamsStringify?: (params: HTTPQuery) => string
    username?: string
    password?: string
    apiKey?:
        string | Promise<string> | ((name: string) => string | Promise<string>)
    accessToken?:
        | string
        | Promise<string>
        | ((name?: string, scopes?: string[]) => string | Promise<string>)
    headers?: HTTPHeaders
    credentials?: RequestCredentials
}

/**
 * Minimal shape of a generated `Configuration` class constructor. Used to
 * bind a service's own Configuration to the shared parameters object.
 */
export type ConfigurationCtor<TConfiguration> = new (
    parameters?: ConfigurationParameters,
) => TConfiguration

/** Minimal shape of a generated `*Api` class constructor. */
export type ApiCtor<TApi, TConfiguration> = new (
    configuration?: TConfiguration,
) => TApi
