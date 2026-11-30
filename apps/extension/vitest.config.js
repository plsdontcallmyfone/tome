import path from 'path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: 'src/**/*.spec.{ts,tsx}',
    globals: true,
    environment: 'node',
  },
  define: {
    TOME_API: JSON.stringify('http://127.0.0.1:12201'),
    TOME_CONFIG_URL: JSON.stringify('https://pointer.test/tome.json'),
  },
  resolve: {
    alias: {
      '@shared': path.resolve('./src/shared'),
      '@tome/ui-chat': path.resolve('../../packages/ui-chat/src/index.ts'),
      '@tome/vault/ui': path.resolve('../../packages/vault/src/ui.tsx'),
      '@tome/vault/react': path.resolve('../../packages/vault/src/react.ts'),
      '@tome/vault': path.resolve('../../packages/vault/src/index.ts'),
    },
  },
});
