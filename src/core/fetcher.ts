import { BoomNetworkError, BoomTimeoutError } from './errors'
import type { ResolvedOptions, ResolvedRetryOptions } from './options'
import type { FetchAPI } from './types'

/**
 * Wraps the caller's `fetch` with per-attempt timeouts, retries and the
 * `onRequest` hook. Sits at the `Configuration.fetchApi` slot, so the
 * generated code never sees the retry loop.
 */
export function createFetcher(options: ResolvedOptions): FetchAPI {
    return async function boomFetch(url, init = {}) {
        const method = (init.method ?? 'GET').toUpperCase()
        const retry = retryPlanFor(options.retry, method, init.body)

        let attempt = 0

        for (;;) {
            const startedAt = Date.now()
            const { signal, dispose, timedOut } = withTimeout(
                init.signal ?? undefined,
                options.timeoutMs,
            )

            // Set when this attempt is to be retried. The wait happens outside
            // the try, so a cancellation during backoff is not reported as a
            // second failure of the attempt that already finished.
            let delayMs: number | null = null

            try {
                const response = await options.fetch(url, { ...init, signal })

                report(options, {
                    method,
                    url,
                    status: response.status,
                    durationMs: Date.now() - startedAt,
                    attempt,
                })

                if (
                    !retry ||
                    attempt >= retry.attempts ||
                    !shouldRetryStatus(retry, response.status)
                ) {
                    return response
                }

                attempt += 1
                delayMs = delayFor(retry, attempt, response)

                // Nothing will ever read this one: the retry replaces it. An
                // unread body keeps its connection out of the pool until the
                // GC happens to collect it, which on a long-lived server is
                // long enough to matter.
                discard(response)
            } catch (error) {
                report(options, {
                    method,
                    url,
                    durationMs: Date.now() - startedAt,
                    attempt,
                    error,
                })

                // The caller cancelled: their reason travels out untouched,
                // whatever it is named. `AbortSignal.timeout` on the caller's
                // side reads as a TimeoutError, which is theirs and not ours.
                if (init.signal?.aborted) throw error

                const retryable = retry !== null && attempt < retry.attempts

                // Ours only — `timedOut` reports on the signal this attempt
                // created, so a caller deadline can never be mistaken for it.
                if (timedOut() && !retryable) {
                    throw new BoomTimeoutError(url, method, options.timeoutMs)
                }

                if (!retryable) {
                    throw new BoomNetworkError(url, method, { cause: error })
                }

                attempt += 1
                delayMs = delayFor(retry, attempt)
            } finally {
                dispose()
            }

            await sleep(delayMs, init.signal)
        }
    }
}

function retryPlanFor(
    retry: ResolvedRetryOptions | null,
    method: string,
    body: BodyInit | null | undefined,
): ResolvedRetryOptions | null {
    if (!retry || retry.attempts < 1) return null
    if (!retry.methods.includes(method)) return null
    // A stream body cannot be replayed once the first attempt consumed it.
    if (
        typeof ReadableStream !== 'undefined' &&
        body instanceof ReadableStream
    ) {
        return null
    }
    return retry
}

function shouldRetryStatus(
    retry: ResolvedRetryOptions,
    status: number,
): boolean {
    return retry.statuses.includes(status)
}

function delayFor(
    retry: ResolvedRetryOptions,
    attempt: number,
    response?: Response,
): number {
    if (retry.respectRetryAfter && response) {
        const retryAfter = parseRetryAfter(response.headers.get('retry-after'))
        if (retryAfter !== null) return Math.min(retryAfter, retry.maxBackoffMs)
    }

    const exponential = retry.backoffMs * 2 ** (attempt - 1)
    const capped = Math.min(exponential, retry.maxBackoffMs)
    // Full jitter, so a fleet of clients does not retry in lockstep.
    return Math.round(capped * (0.5 + Math.random() * 0.5))
}

function parseRetryAfter(header: string | null): number | null {
    if (!header) return null

    const seconds = Number(header)
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)

    const date = Date.parse(header)
    if (Number.isNaN(date)) return null
    return Math.max(0, date - Date.now())
}

function withTimeout(
    callerSignal: AbortSignal | undefined,
    timeoutMs: number,
): {
    signal: AbortSignal | undefined
    dispose: () => void
    /** True when *this attempt's* timeout fired — never a caller deadline. */
    timedOut: () => boolean
} {
    if (timeoutMs <= 0) {
        return {
            signal: callerSignal,
            dispose: () => {},
            timedOut: () => false,
        }
    }

    const timeoutSignal = AbortSignal.timeout(timeoutMs)
    const timedOut = () => timeoutSignal.aborted

    if (!callerSignal) {
        return { signal: timeoutSignal, dispose: () => {}, timedOut }
    }

    if (typeof AbortSignal.any === 'function') {
        return {
            signal: AbortSignal.any([callerSignal, timeoutSignal]),
            dispose: () => {},
            timedOut,
        }
    }

    const controller = new AbortController()
    const abort = (reason: unknown) => controller.abort(reason)
    const onCaller = () => abort(callerSignal.reason)
    const onTimeout = () => abort(timeoutSignal.reason)

    if (callerSignal.aborted) abort(callerSignal.reason)
    else callerSignal.addEventListener('abort', onCaller, { once: true })
    timeoutSignal.addEventListener('abort', onTimeout, { once: true })

    return {
        signal: controller.signal,
        dispose: () => {
            callerSignal.removeEventListener('abort', onCaller)
            timeoutSignal.removeEventListener('abort', onTimeout)
        },
        timedOut,
    }
}

/**
 * Releases a response the caller will never see. `cancel()` rejects if the
 * body was already read or locked, which is not a failure worth surfacing —
 * the point is only to let the connection go.
 */
function discard(response: Response): void {
    try {
        void response.body?.cancel().catch(() => {})
    } catch {
        // Body already locked; nothing to release.
    }
}

function report(
    options: ResolvedOptions,
    info: Parameters<NonNullable<ResolvedOptions['onRequest']>>[0],
): void {
    if (!options.onRequest) return
    try {
        options.onRequest(info)
    } catch {
        // Observability must never break the call it observes.
    }
}

/**
 * Waits out the backoff, but not past a caller who has given up: a `Retry-After`
 * of several seconds would otherwise hold a request-scoped handler open long
 * after it was cancelled. Rejects with the caller's own reason, which the loop
 * lets through untouched.
 */
function sleep(ms: number, callerSignal?: AbortSignal | null): Promise<void> {
    if (!callerSignal) {
        return new Promise((resolve) => setTimeout(resolve, ms))
    }

    if (callerSignal.aborted) return Promise.reject(abortReason(callerSignal))

    return new Promise((resolve, reject) => {
        const onAbort = () => {
            clearTimeout(timer)
            reject(abortReason(callerSignal))
        }

        const timer = setTimeout(() => {
            callerSignal.removeEventListener('abort', onAbort)
            resolve()
        }, ms)

        callerSignal.addEventListener('abort', onAbort, { once: true })
    })
}

function abortReason(signal: AbortSignal): unknown {
    if (signal.reason !== undefined) return signal.reason

    const error = new Error('The operation was aborted.')
    error.name = 'AbortError'
    return error
}
