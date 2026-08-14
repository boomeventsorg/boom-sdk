# Regenerating from the platform specs

`src/generated` is machine output. Every file in it is overwritten whenever the generator runs, so a hand edit there survives exactly until the next `pnpm run generate`.

## Requirements

- **Java 11+** — `openapi-generator-cli` is a Java tool. `java -version` should answer.
- Network access to `platform.boomevents.org`, where the documents are served from.

## The loop

```bash
pnpm run generate      # both OpenAPI documents -> src/generated
pnpm run barrels       # rebuild src/storefront and src/management over it
pnpm run typecheck
pnpm run docs:surface  # refresh docs/api-surface.md
pnpm run build
pnpm run smoke         # optional: hit the platform with the built package
```

`generate` and `barrels` are separate on purpose — regeneration spawns the Java generator and takes a while, rebuilding barrels takes milliseconds, and you often only need the second.

## Generating one surface

```bash
pnpm run generate:storefront            # organizer-storefront only
pnpm run generate:management            # organizer-management only

node scripts/generate.mjs --only=organizer-storefront   # by spec name
node scripts/generate.mjs --only=storefront             # or by namespace
node scripts/generate.mjs --concurrency=1               # calmer on a small machine
```

## Where the documents come from

Both are hand-written documents served from `https://platform.boomevents.org/custom-openapi`, not the per-service internal swagger — a deliberately small, versioned surface for external integrators. `BOOM_SPEC_BASE_URL` overrides the location if you need to generate from a local copy:

```bash
BOOM_SPEC_BASE_URL=http://localhost:5000/custom-openapi pnpm run generate
```

## Adding a document

Only needed if the platform starts serving a third one.

1. Confirm it is served:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' \
     https://platform.boomevents.org/custom-openapi/<spec-name>.json
   ```

2. Add an entry to `STOREFRONT_SERVICES` or `MANAGEMENT_SERVICES` in `scripts/services.mjs`:

   ```js
   {
     spec: 'organizer-reporting',      // document name under /custom-openapi
     dir: 'reporting',                 // folder under src/generated
     namespace: 'reporting',           // subpath export
     classPrefix: '',                  // shared prefix of the generated *Api classes
     title: 'Organizer Reporting',
     summary: 'One line, shown in the docs and JSDoc.',
   }
   ```

3. Generate it, then rebuild the barrels:

   ```bash
   node scripts/generate.mjs --only=organizer-reporting
   pnpm run barrels
   ```

4. Add the subpath to `exports` in `package.json`, and an `AUTH_PATHS` entry in `src/core/config.ts` if the document has its own token endpoint.

`classPrefix` is what strips a shared prefix off the generated class names to derive the client property — `EventsApi` becomes `client.events` with an empty prefix. Check the generated `apis/` folder if you are unsure what the classes are called; a wrong prefix produces awkward property names but nothing breaks.

## Generator settings

In `scripts/generate.mjs`:

```js
const GENERATOR_PROPS = [
  'supportsES6=true',
  'useSingleRequestParameter=true', // all params in one object
  'legacyDiscriminatorBehavior=true', // matches the platform's polymorphism
  'disallowAdditionalPropertiesIfNotPresent=false',
  'sortParamsByRequiredFlag=true',
  'stringEnums=false',
  'nullSafeAdditionalProps=true',
].join(',')
```

**Do not add `withoutRuntimeChecks=false`.** The generator treats the flag as set no matter its value and drops the `mapValues` helper that every model file imports, which breaks the build with hundreds of `TS2305` errors. Omit it entirely to keep runtime checks on.

The generator version is pinned in `openapitools.json`. It must be **7.7.0 or newer** — 7.6.0 has the `mapValues` bug independently of the flag above.

## What to review after regenerating

- `git diff --stat src/generated` — a big diff usually means a platform release, a tiny one a single endpoint.
- Renamed or removed operations: those are breaking changes for anyone depending on this package. Bump the version accordingly and note them in the changelog.
- `pnpm run typecheck` catches most breakage before it reaches consumers; `pnpm run docs:surface` shows exactly which operations came and went.
- New required parameters on an existing operation — those are breaking too, even though the diff looks small.

## Should `src/generated` be committed?

Yes, and it is. It keeps `pnpm install` from needing Java, makes the diff of a platform change reviewable, and lets anyone build the package offline.
