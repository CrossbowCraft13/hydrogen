import { defineConfig } from 'vitest/config';
/** Installs the real programs from the internet. Meant for a throwaway Windows machine. */
export default defineConfig({ test: { include: ['tests/windows/**/*.test.ts'], testTimeout: 1_800_000, hookTimeout: 60_000 } });
