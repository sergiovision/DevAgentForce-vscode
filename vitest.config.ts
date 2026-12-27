import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/unit/**/*.test.ts', 'test/unit/**/*.test.tsx'],
    environment: 'node',
    testTimeout: 15_000,
    css: false,
    // React's test helpers exist only in its development build.
    env: { NODE_ENV: 'test' },
  },
  oxc: { jsx: { runtime: 'automatic' } },
});
