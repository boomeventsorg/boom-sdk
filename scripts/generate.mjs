#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { mkdir, rm } from 'node:fs/promises'
import { cpus } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { SPEC_BASE_URL, SPEC_EXTENSION, servicesFor } from './services.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outRoot = join(root, 'src', 'generated')

const args = Object.fromEntries(
    process.argv
        .slice(2)
        .filter((a) => a.startsWith('--'))
        .map((a) => {
            const [k, v] = a.replace(/^--/, '').split('=')
            return [k, v ?? true]
        }),
)

/**
 * Never pass `withoutRuntimeChecks=false` here. The generator treats the flag
 * as set regardless of its value and drops the `mapValues` helper that every
 * model file imports, which breaks the whole build. Omitting it keeps the
 * runtime checks (and `mapValues`) in place.
 */
const GENERATOR_PROPS = [
    'supportsES6=true',
    'useSingleRequestParameter=true',
    'legacyDiscriminatorBehavior=true',
    'disallowAdditionalPropertiesIfNotPresent=false',
    'sortParamsByRequiredFlag=true',
    'stringEnums=false',
    'nullSafeAdditionalProps=true',
].join(',')

const defaultConcurrency = Math.max(2, cpus().length - 2)
const concurrency = Number(args.concurrency ?? defaultConcurrency)

// `--concurrency=auto` would otherwise become NaN, spawn no workers at all and
// still report success — a regeneration that quietly generated nothing.
if (!Number.isInteger(concurrency) || concurrency < 1) {
    console.error(
        `--concurrency must be a positive integer, got "${args.concurrency}".`,
    )
    process.exit(1)
}

const services = servicesFor(args.surface)
const only = typeof args.only === 'string' ? args.only.split(',') : null
const targets = only
    ? services.filter(
          (s) => only.includes(s.spec) || only.includes(s.namespace),
      )
    : services

if (targets.length === 0) {
    console.error('No matching services. Check --surface / --only.')
    process.exit(1)
}

function generate(service) {
    const input = `${SPEC_BASE_URL}/${service.spec}${SPEC_EXTENSION}`
    const output = join(outRoot, service.dir)

    return new Promise((resolve) => {
        const child = spawn(
            'npx',
            [
                '--yes',
                '@openapitools/openapi-generator-cli',
                'generate',
                '-i',
                input,
                '-g',
                'typescript-fetch',
                '-o',
                output,
                '--skip-validate-spec',
                `--additional-properties=${GENERATOR_PROPS}`,
            ],
            { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] },
        )

        let stderr = ''
        child.stdout.on('data', () => {})
        child.stderr.on('data', (chunk) => {
            stderr += chunk.toString()
        })
        child.on('close', (code) => {
            if (code === 0) {
                console.log(
                    `  ok   ${service.spec} -> src/generated/${service.dir}`,
                )
                resolve({ service, ok: true })
            } else {
                console.error(`  FAIL ${service.spec} (exit ${code})`)
                console.error(stderr.split('\n').slice(-15).join('\n'))
                resolve({ service, ok: false })
            }
        })
    })
}

async function stripGeneratorArtifacts(service) {
    const output = join(outRoot, service.dir)
    await Promise.all(
        ['.openapi-generator', '.openapi-generator-ignore', '.npmignore'].map(
            (f) => rm(join(output, f), { recursive: true, force: true }),
        ),
    )
}

async function run() {
    console.log(
        `Generating ${targets.length} service(s) from ${SPEC_BASE_URL} (concurrency ${concurrency})`,
    )
    await mkdir(outRoot, { recursive: true })

    const queue = [...targets]
    const results = []

    await Promise.all(
        Array.from(
            { length: Math.min(concurrency, queue.length) },
            async () => {
                while (queue.length > 0) {
                    const service = queue.shift()
                    const result = await generate(service)
                    if (result.ok) await stripGeneratorArtifacts(service)
                    results.push(result)
                }
            },
        ),
    )

    const failed = results.filter((r) => !r.ok)
    if (failed.length > 0) {
        console.error(
            `\n${failed.length} service(s) failed: ${failed.map((f) => f.service.spec).join(', ')}`,
        )
        process.exit(1)
    }
    console.log(
        `\nDone. Run "pnpm run barrels" to refresh the surface barrels.`,
    )
}

run()
