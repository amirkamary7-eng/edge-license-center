import path from 'node:path';
import { defineConfig } from 'vitest/config';

const runtimeAdapterPath = path.resolve(
  import.meta.dirname,
  'testing/tgcloudSqliteRuntime.ts'
);

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    globals: false,
    testTimeout: 15000,
  },
  resolve: {
    alias: [
      { find: /^sdk\/db$/, replacement: runtimeAdapterPath },
      { find: /^sdk$/, replacement: runtimeAdapterPath },
    ],
  },
});
