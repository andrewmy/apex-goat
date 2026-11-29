import { defineConfig } from 'vitest/config';

const VIRTUAL_BUILD_INFO_ID = 'virtual:build-info';
const RESOLVED_VIRTUAL_BUILD_INFO_ID = '\0' + VIRTUAL_BUILD_INFO_ID;

export default defineConfig({
  plugins: [
    {
      name: 'vitest-virtual-build-info',
      resolveId(id) {
        if (id === VIRTUAL_BUILD_INFO_ID) return RESOLVED_VIRTUAL_BUILD_INFO_ID;
        return null;
      },
      load(id) {
        if (id === RESOLVED_VIRTUAL_BUILD_INFO_ID) {
          return 'export const BUILD_STAMP = "20260101000000";';
        }
        return null;
      },
    },
  ],
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: [
        'src/audio/**/*.ts',
        'src/camera/**/*.ts',
        'src/physics/**/*.ts',
        'src/scoring/**/*.ts',
        'src/ghosts/**/*.ts',
        'src/input/**/*.ts',
        'src/goat/**/*.ts',
        'src/vfx/**/*.ts',
        'src/world/**/*.ts',
        'src/ui/**/*.ts',
        'src/analytics.ts',
      ],
      exclude: ['src/**/*.test.ts'],
      thresholds: {
        lines: 70,
        functions: 70,
      },
    },
  },
});
