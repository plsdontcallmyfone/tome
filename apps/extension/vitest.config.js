import path from 'path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: 'src/**/*.spec.{ts,tsx}',
    coverage: {
      provider: 'istanbul',
      reporter: ['text', 'json-summary', 'json', 'html'],
      reportsDirectory: './coverage',
    },
    globals: true,
    environment: 'node',
    setupFiles: './tests/unit/unit-test.setup.js',
    deps: { interopDefault: true },
    silent: false,
    // The vault cipher and keyring specs run the real KDF; under `pnpm checks` (eight jobs at
    // once) they took over the 5 s default and timed out.
    testTimeout: 30000,
  },
  resolve: {
    alias: {
      '@shared': path.resolve('./src/shared'),
      '@background': path.resolve('./src/background'),
      '@content-scripts': path.resolve('./src/content-scripts'),
      '@inpage': path.resolve('./src/inpage'),
      '@app': path.resolve('./src/app'),
      '@tests': path.resolve('./tests'),
      '@cadre/ui': path.resolve('./src/vendor/ui.ts'),
      '@cadre/utils': path.resolve('./src/vendor/utils.ts'),
      '@cadre/tokens': path.resolve('./src/vendor/tokens.ts'),
      'cadre-styles': path.resolve('./leather-styles'),
    },
  },
});
