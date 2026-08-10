import { defineConfig, mergeConfig } from 'vitest/config'
import viteConfig from './vite.config.ts'

// Kept separate from vite.config.ts (rather than adding a `test` block there)
// so the dev/build config stays free of test-only concerns; `mergeConfig`
// reuses the existing plugin setup (React, Tailwind) instead of duplicating it.
export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
      css: false,
    },
  })
)
