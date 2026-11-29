import { describe, expect, it } from 'vitest';
import { SurfaceType } from '../types';
import { getSurfaceConfig, SURFACE_CONFIGS } from './SurfaceMaterials';

describe('SurfaceMaterials', () => {
  it('defines valid physical configs for every SurfaceType with higher crouch slope limits', () => {
    const surfaces = [SurfaceType.Granite, SurfaceType.Scree, SurfaceType.Snow, SurfaceType.Turf];

    for (const s of surfaces) {
      const cfg = getSurfaceConfig(s);
      expect(cfg).toBe(SURFACE_CONFIGS[s]);
      expect(cfg.id).toBe(s);
      expect(cfg.lateralGrip).toBeGreaterThan(0);
      expect(cfg.accelMul).toBeGreaterThan(0);
      expect(cfg.maxCrouchSlopeDeg).toBeGreaterThan(cfg.maxUprightSlopeDeg);
    }
  });

  it('falls back to Granite for unknown SurfaceType values', () => {
    expect(getSurfaceConfig(999 as SurfaceType)).toBe(SURFACE_CONFIGS[SurfaceType.Granite]);
  });
});
