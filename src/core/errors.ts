/** Everything this SDK throws inherits from `BoomError`. */
export abstract class BoomError extends Error {
    abstract readonly kind: 'api' | 'network' | 'timeout' | 'config'

    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options as ErrorOptions)
        this.name = new.target.name
        Object.setPrototypeOf(this, new.target.prototype)
    }
}

/** ASP.NET `ProblemDetails` / `HttpValidationProblemDetails` payload. */
export interface ProblemDetailsBody {
    type?: string
    title?: string
    status?: number
    detail?: string
    instance?: string
    errors?: Record<string, string[]>
    [key: string]: unknown
}

export interface BoomApiErrorInit {
    status: number
    statusText: string
    url: string
    method: string
    body: unknown
    response: Response
}

/** The server answered with a non-2xx status. */
export class BoomApiError extends BoomError {
    readonly kind = 'api' as const

    readonly status: number
    readonly statusText: string
    readonly url: string
    readonly method: string
    /** Parsed response body — JSON when the server sent JSON, raw text otherwise. */
    readonly body: unknown
    /** Untouched `Response`; its body is still unread. */
    readonly response: Response

    constructor(init: BoomApiErrorInit) {
        super(buildApiErrorMessage(init))
        this.status = init.status
        this.statusText = init.statusText
        this.url = init.url
        this.method = init.method
        this.body = init.body
        this.response = init.response
    }

    /** Field-level validation errors, keyed by field name. Empty when the server sent none. */
    get validationErrors(): Record<string, string[]> {
        const body = this.body as ProblemDetailsBody | null
        if (!body || typeof body !== 'object') return {}
        return body.errors ?? {}
    }

    /** Platform error code (`title` of the problem details), when present. */
    get code(): string | undefined {
        const body = this.body as ProblemDetailsBody | null
        if (!body || typeof body !== 'object') return undefined
        return typeof body.title === 'string' ? body.title : undefined
    }

    get isUnauthorized(): boolean {
        return this.status === 401
    }

    get isForbidden(): boolean {
        return this.status === 403
    }

    get isNotFound(): boolean {
        return this.status === 404
    }

    get isValidationError(): boolean {
        return this.status === 400 || this.status === 422
    }

    get isRateLimited(): boolean {
        return this.status === 429
    }

    get isServerError(): boolean {
        return this.status >= 500
    }
}

/** The request never produced a response (DNS, TLS, offline, CORS). */
export class BoomNetworkError extends BoomError {
    readonly kind = 'network' as const

    constructor(
        readonly url: string,
        readonly method: string,
        options?: { cause?: unknown },
    ) {
        super(`Network request to ${method} ${url} failed`, options)
    }
}

/** The request exceeded `timeoutMs`, or the caller's signal aborted it. */
export class BoomTimeoutError extends BoomError {
    readonly kind = 'timeout' as const

    constructor(
        readonly url: string,
        readonly method: string,
        readonly timeoutMs: number,
    ) {
        super(`Request ${method} ${url} timed out after ${timeoutMs}ms`)
    }
}

/** The client was constructed with invalid options. */
export class BoomConfigError extends BoomError {
    readonly kind = 'config' as const
}

export function isBoomError(error: unknown): error is BoomError {
    return error instanceof BoomError
}

export function isBoomApiError(error: unknown): error is BoomApiError {
    return error instanceof BoomApiError
}

function buildApiErrorMessage({
    status,
    statusText,
    method,
    url,
    body,
}: BoomApiErrorInit): string {
    const head = `${method} ${url} failed with ${status}${statusText ? ` ${statusText}` : ''}`
    const details = describeBody(body)
    return details ? `${head}: ${details}` : head
}

function describeBody(body: unknown): string | undefined {
    if (typeof body === 'string') return body.slice(0, 300) || undefined
    if (!body || typeof body !== 'object') return undefined

    const problem = body as ProblemDetailsBody
    const fieldErrors = problem.errors
        ? Object.entries(problem.errors)
              .map(([field, messages]) => `${field}: ${messages.join(', ')}`)
              .join('; ')
        : undefined

    return problem.detail ?? fieldErrors ?? problem.title
}

/**
 * Reads the body of a failed response without consuming the caller's copy.
 * Never throws — a body that cannot be parsed is reported as `null`.
 */
export async function parseErrorBody(response: Response): Promise<unknown> {
    const contentType = response.headers.get('content-type') ?? ''
    try {
        if (
            contentType.includes('json') ||
            contentType.includes('problem+json')
        ) {
            return await response.json()
        }
        if (contentType.startsWith('text/') || contentType === '') {
            const text = await response.text()
            return text.length > 0 ? text : null
        }
        return null
    } catch {
        return null
    }
}
