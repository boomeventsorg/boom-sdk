import { defineConfig } from 'vitest/config'

export default defineConfig({
    test: {
        include: ['src/**/__tests__/**/*.test.ts'],
        environment: 'node',
        // Generated clients are contract output, not something unit tests assert on.
        coverage: {
            include: ['src/core/**/*.ts'],
            // version.ts is a constant; types.ts declares types only.
            exclude: [
                'src/core/version.ts',
                'src/core/types.ts',
                'src/core/__tests__/**',
            ],
            reporter: ['text', 'html'],
        },
    },
})
