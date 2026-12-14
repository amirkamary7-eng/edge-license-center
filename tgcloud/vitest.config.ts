import path from 'node:path';
import { defineConfig } from 'vitest/config';

const stubsDir = path.resolve(import.meta.dirname, 'testing/sdkStubs');

export default defineConfig({
  root: import.meta.dirname,
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    globals: false,
    testTimeout: 20000,
  },
  resolve: {
    alias: [
      { find: /^sdk\/db$/, replacement: path.resolve(stubsDir, 'sdkDb.ts') },
      { find: /^sdk\/tasks$/, replacement: path.resolve(stubsDir, 'sdkTasks.ts') },
      { find: /^sdk\/fetch$/, replacement: path.resolve(stubsDir, 'sdkFetch.ts') },
      { find: /^sdk$/, replacement: path.resolve(stubsDir, 'sdk.ts') },
    ],
  },
});
