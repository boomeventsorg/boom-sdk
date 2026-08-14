/**
 * The gateways this SDK will talk to.
 *
 * Deliberately a closed set rather than a free-form URL. The client sends a
 * long-lived organizer API key on the very first call, so an arbitrary
 * `baseUrl` would turn one wrong environment variable — a typo, a stale
 * `.env`, a value from an untrusted source — into a credential handed to
 * somebody else's host. Two constants cannot do that.
 */

/** Production. Where every organizer's live data lives. */
export const BOOM_BASE_URL = 'https://platform.boomevents.org'

/** Development. Separate data, separate keys — safe to place test orders on. */
export const BOOM_DEV_BASE_URL = 'https://platform.boomevents.dev'

export const BOOM_BASE_URLS = [BOOM_BASE_URL, BOOM_DEV_BASE_URL] as const

/** One of the known gateways. Anything else is a configuration error. */
export type BoomBaseUrl = (typeof BOOM_BASE_URLS)[number]

/**
 * Narrows a string — typically straight out of `process.env` — to a known
 * gateway. Returns `null` when it is not one, so the caller decides whether
 * that is a throw or a fallback.
 */
export function asBoomBaseUrl(value: string | undefined): BoomBaseUrl | null {
    if (!value) return null

    const trimmed = value.replace(/\/+$/, '')
    return (BOOM_BASE_URLS.find((known) => known === trimmed) ??
        null) as BoomBaseUrl | null
}
