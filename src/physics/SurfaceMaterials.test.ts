import { describe, expect, it } from 'vitest';
import { SurfaceType } from '../types';
import { getSurfaceConfig, SURFACE_CONFIGS } from './SurfaceMaterials';

describe('SurfaceMaterials', () => {
  it('defines valid physical configs for every SurfaceType', () => {
    const surfaces = [SurfaceType.Granite, SurfaceType.Scree, SurfaceType.Snow, SurfaceType.Turf];

    for (const s of surfaces) {
      const cfg = getSurfaceConfig(s);
      expect(cfg).toBe(SURFACE_CONFIGS[s]);
      expect(cfg.name.length).toBeGreaterThan(0);
      expect(cfg.lateralGrip).toBeGreaterThan(0);
      expect(cfg.accelMul).toBeGreaterThan(0);
      expect(cfg.downhillSlideBoost).toBeGreaterThan(0);
      expect(cfg.landingRetention).toBeGreaterThan(0);
      expect(cfg.jumpMul).toBeGreaterThan(0);
    }
    expect(SURFACE_CONFIGS[SurfaceType.Scree].downhillSlideBoost).toBeGreaterThan(
      SURFACE_CONFIGS[SurfaceType.Turf].downhillSlideBoost,
    );
  });

  it('falls back to Granite for unknown SurfaceType values', () => {
    expect(getSurfaceConfig(999 as SurfaceType)).toBe(SURFACE_CONFIGS[SurfaceType.Granite]);
  });
});
