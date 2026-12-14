import path from 'node:path';
import { defineConfig } from 'vitest/config';

const runtimeAdapterPath = path.resolve(
  import.meta.dirname,
  'testing/localTgcloudRuntime.ts'
);

export default defineConfig({
  test: {
    environment: 'node',
    include: ['staging-probes/phase-1-8-5-1-23/tests/**/*.test.ts'],
    globals: false,
    testTimeout: 20000,
  },
  resolve: {
    alias: [
      { find: /^sdk\/db$/, replacement: runtimeAdapterPath },
      { find: /^sdk\/fetch$/, replacement: runtimeAdapterPath },
      { find: /^sdk\/tasks$/, replacement: runtimeAdapterPath },
      { find: /^sdk$/, replacement: runtimeAdapterPath },
    ],
  },
});
