import { defineConfig } from 'tsup'

/**
 * One entry per subpath in `package.json#exports`, and no more: an entry
 * without a matching `exports` key builds a file Node then refuses to resolve.
 * Adding a surface means adding it in both places.
 */
export default defineConfig({
    entry: [
        'src/index.ts',
        'src/storefront/index.ts',
        'src/management/index.ts',
    ],
    format: ['esm', 'cjs'],
    dts: true,
    sourcemap: true,
    clean: true,
    splitting: true,
    treeshake: true,
    target: 'es2022',
    outDir: 'dist',
    outExtension: ({ format }) => ({ js: format === 'cjs' ? '.cjs' : '.js' }),
})
