#!/usr/bin/env node
/**
 * Hits the platform with the built package to prove the wiring works end to
 * end: config -> api-key exchange -> fetcher -> generated client -> error mapping.
 *
 *   BOOM_API_KEY=... node scripts/smoke.mjs
 */
import { BOOM_BASE_URL, isBoomApiError } from '../dist/index.js'
import { createManagementClient } from '../dist/management/index.js'
import { createStorefrontClient } from '../dist/storefront/index.js'

const apiKey = process.env.BOOM_API_KEY
if (!apiKey) {
    console.error('BOOM_API_KEY is required — every endpoint is authenticated.')
    process.exit(1)
}

const requests = []
const onRequest = (info) => requests.push(info)

const storefront = createStorefrontClient({
    apiKey,
    timeoutMs: 15_000,
    onRequest,
})

const management = createManagementClient({
    apiKey,
    timeoutMs: 15_000,
    onRequest,
})

let failures = 0

function report(name, ok, detail) {
    if (!ok) failures += 1
    console.log(
        `  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`,
    )
}

console.log(`Smoke testing against ${BOOM_BASE_URL}\n`)

let firstEventId

try {
    const result = await storefront.events.listEventsV1({
        currency: 'CZK',
        lang: 'CS',
        pageSize: 3,
    })
    firstEventId = result.page?.[0]?.id
    report(
        'storefront.events.listEventsV1',
        Array.isArray(result.page),
        `${result.page?.length ?? '?'} of ${result.elements ?? '?'} event(s)`,
    )
} catch (error) {
    report('storefront.events.listEventsV1', false, String(error))
}

try {
    report(
        'API key exchanged for a token',
        typeof storefront.tenantId() === 'string',
        `tenant ${storefront.tenantId() ?? 'n/a'}`,
    )
} catch (error) {
    report('API key exchanged for a token', false, String(error))
}

if (firstEventId) {
    try {
        const event = await storefront.events.getEventByIdV1({
            id: firstEventId,
            currencyCode: 'CZK',
            langCode: 'CS',
        })
        report(
            'storefront.events.getEventByIdV1',
            event?.id === firstEventId,
            `${event.products?.length ?? 0} product(s)`,
        )
    } catch (error) {
        report('storefront.events.getEventByIdV1', false, String(error))
    }
} else {
    report('storefront.events.getEventByIdV1', true, 'skipped — no events')
}

try {
    const result = await management.events.listEventsV1({ pageSize: 3 })
    report(
        'management.events.listEventsV1',
        Array.isArray(result.page),
        `${result.page?.length ?? '?'} event(s)`,
    )
} catch (error) {
    report('management.events.listEventsV1', false, String(error))
}

try {
    // The currency is optional in the document and rejected by the platform.
    await storefront.events.listEventsV1({ pageSize: 1 })
    report('missing currency is rejected', false, 'expected a 400')
} catch (error) {
    report(
        'missing currency is rejected',
        isBoomApiError(error) && error.status === 400,
        isBoomApiError(error)
            ? `status ${error.status}, ${JSON.stringify(error.body)}`
            : String(error),
    )
}

try {
    await storefront.events.getEventByIdV1({
        id: '00000000-0000-0000-0000-000000000000',
        currencyCode: 'CZK',
    })
    report('BoomApiError on a missing event', false, 'expected a throw')
} catch (error) {
    report(
        'BoomApiError on a missing event',
        isBoomApiError(error),
        isBoomApiError(error)
            ? `status ${error.status}, code ${error.code ?? 'n/a'}`
            : String(error),
    )
}

try {
    const controller = new AbortController()
    controller.abort()
    await storefront.events.listEventsV1(
        { currency: 'CZK', pageSize: 1 },
        { signal: controller.signal },
    )
    report('caller abort propagates', false, 'expected a throw')
} catch (error) {
    report('caller abort propagates', error?.name === 'AbortError', error?.name)
}

console.log(`\n${requests.length} HTTP request(s) observed via onRequest:`)
for (const info of requests) {
    console.log(
        `  ${info.method} ${info.status ?? 'ERR'} ${info.durationMs}ms attempt=${info.attempt} ${info.url}`,
    )
}

console.log(
    failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`,
)
process.exit(failures === 0 ? 0 : 1)
