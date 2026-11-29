import { SurfaceConfig, SurfaceType } from '../types';

export const SURFACE_CONFIGS: Record<SurfaceType, SurfaceConfig> = {
  [SurfaceType.Granite]: {
    name: 'GRANITE',
    colorHex: '#d9d2c5',
    lateralGrip: 1.12,
    accelMul: 1.05,
    downhillSlideBoost: 1.0,
    drag: 0.22,
    jumpMul: 1.06,
    landingRetention: 0.94,
    particleColor: 0xbcb5a8,
  },
  [SurfaceType.Scree]: {
    name: 'LOOSE SCREE',
    colorHex: '#ffbe6b',
    lateralGrip: 0.44,
    accelMul: 0.85,
    downhillSlideBoost: 1.62,
    drag: 0.08,
    jumpMul: 0.92,
    landingRetention: 1.04,
    particleColor: 0x6d7078,
  },
  [SurfaceType.Snow]: {
    name: 'ALPINE SNOW',
    colorHex: '#9be7ff',
    lateralGrip: 0.36,
    accelMul: 0.78,
    downhillSlideBoost: 1.48,
    drag: 0.06,
    jumpMul: 0.96,
    landingRetention: 1.06,
    particleColor: 0xeef7ff,
  },
  [SurfaceType.Turf]: {
    name: 'ALPINE TURF',
    colorHex: '#84f09a',
    lateralGrip: 1.25,
    accelMul: 1.1,
    downhillSlideBoost: 0.9,
    drag: 0.34,
    jumpMul: 1.02,
    landingRetention: 0.98,
    particleColor: 0x5c7344,
  },
};

export function getSurfaceConfig(type: SurfaceType): SurfaceConfig {
  return SURFACE_CONFIGS[type] ?? SURFACE_CONFIGS[SurfaceType.Granite];
}
