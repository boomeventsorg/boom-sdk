#!/usr/bin/env node
/**
 * Rewrites `src/core/version.ts` from `package.json`.
 *
 * Runs from the `version` npm lifecycle script, which fires after the bump and
 * before the release commit, so the constant lands in the same commit as the
 * new version. `src/core/__tests__/version.test.ts` fails the build if the two
 * ever drift anyway — the User-Agent this constant feeds is how the platform
 * tells SDK releases apart, so a stale one misreports every request.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const target = join(root, 'src', 'core', 'version.ts')

const { version } = JSON.parse(
    await readFile(join(root, 'package.json'), 'utf8'),
)

await writeFile(
    target,
    `/** Written by scripts/sync-version.mjs from package.json. */
export const SDK_VERSION = '${version}'
`,
)

console.log(`src/core/version.ts -> ${version}`)
