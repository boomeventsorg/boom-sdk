import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { SDK_VERSION } from '../version'

/**
 * `SDK_VERSION` goes out as the default User-Agent, which is how the platform
 * attributes traffic to an SDK release. A bump that forgets the constant would
 * misreport every request from then on, and nothing else would notice.
 */
describe('SDK_VERSION', () => {
    it('matches the version in package.json', () => {
        const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
        const { version } = JSON.parse(
            readFileSync(join(root, 'package.json'), 'utf8'),
        ) as { version: string }

        expect(SDK_VERSION).toBe(version)
    })
})
