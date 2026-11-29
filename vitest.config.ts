import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: [
        'src/physics/**/*.ts',
        'src/scoring/**/*.ts',
        'src/ghosts/**/*.ts',
        'src/input/**/*.ts',
        'src/goat/QuadrupedIK.ts',
        'src/world/AlpineCourse.ts',
        'src/world/AlpineHazard.ts',
        'src/world/Checkpoints.ts',
        'src/world/WeatherPresets.ts',
        'src/ui/OnboardingPointers.ts',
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
