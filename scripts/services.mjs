/**
 * Single source of truth for what the SDK covers.
 *
 * Both APIs are hand-written OpenAPI documents served from /custom-openapi/,
 * not the per-service swagger documents under /swagger/docs/v1/. They are a
 * deliberately small, versioned surface for external integrators:
 *
 *   organizer-storefront — read the catalogue, place orders
 *   organizer-management — manage events, products and customers
 *
 * `spec`        – file name under /custom-openapi
 * `dir`         – folder under src/generated
 * `namespace`   – property name on the client and the subpath export
 * `classPrefix` – shared prefix of the generated `*Api` class names, stripped
 *                 to derive the property name
 */

/** Where the two documents are served from. */
export const SPEC_BASE_URL =
    process.env.BOOM_SPEC_BASE_URL ??
    'https://platform.boomevents.org/custom-openapi'

/** Both documents live at <base>/<spec>.json. */
export const SPEC_EXTENSION = '.json'

export const STOREFRONT_SERVICES = [
    {
        spec: 'organizer-storefront',
        dir: 'storefront',
        namespace: 'storefront',
        classPrefix: '',
        title: 'Organizer Storefront',
        summary:
            'Browse published events and place orders on behalf of a buyer.',
    },
]

export const MANAGEMENT_SERVICES = [
    {
        spec: 'organizer-management',
        dir: 'management',
        namespace: 'management',
        classPrefix: '',
        title: 'Organizer Management',
        summary: 'Create and manage events, products and customers.',
    },
]

export const ALL_SERVICES = [...STOREFRONT_SERVICES, ...MANAGEMENT_SERVICES]

export function servicesFor(surface) {
    if (surface === 'storefront') return STOREFRONT_SERVICES
    if (surface === 'management') return MANAGEMENT_SERVICES
    return ALL_SERVICES
}
