import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { AlpineEnvironment } from './Environment';

describe('AlpineEnvironment', () => {
  it('constructs headlessly in Node without a DOM canvas and switches presets cleanly', () => {
    const scene = new THREE.Scene();
    const env = new AlpineEnvironment(scene, { isMobile: true });
    const fakeRenderer = { toneMappingExposure: 1.0 };

    const squall = env.setPreset('squall', fakeRenderer);
    expect(squall.id).toBe('squall');
    expect(fakeRenderer.toneMappingExposure).toBeCloseTo(squall.exposure, 5);
    expect((scene.fog as THREE.FogExp2).density).toBeCloseTo(squall.fogDensity, 5);

    const noon = env.setPreset('noon', fakeRenderer);
    expect(noon.id).toBe('noon');
    expect(fakeRenderer.toneMappingExposure).toBeCloseTo(noon.exposure, 5);
  });

  it('tracks anchorPos on the sky dome, wraps snow particles around anchorPos, and updates sun anchor', () => {
    const scene = new THREE.Scene();
    const env = new AlpineEnvironment(scene, { isMobile: true });
    const fakeRenderer = { toneMappingExposure: 1.0 };
    env.setPreset('squall', fakeRenderer);

    const anchor = new THREE.Vector3(120, 400, -650);
    env.updateSunAnchor(anchor);
    expect(env.sunLight.target.position.distanceTo(anchor)).toBeCloseTo(0, 5);

    env.update(0.05, anchor);
    const skyMesh = scene.children.find(
      (c) => c instanceof THREE.Mesh && c.material instanceof THREE.ShaderMaterial,
    );
    expect(skyMesh).toBeDefined();
    expect(skyMesh!.position.distanceTo(anchor)).toBeCloseTo(0, 5);

    const snowPoints = scene.children.find((c) => c instanceof THREE.Points) as THREE.Points;
    const pos = snowPoints.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      expect(Math.abs(pos.getX(i) - anchor.x)).toBeLessThanOrEqual(22.01);
      expect(Math.abs(pos.getY(i) - (anchor.y + 3))).toBeLessThanOrEqual(13.01);
      expect(Math.abs(pos.getZ(i) - anchor.z)).toBeLessThanOrEqual(22.01);
    }
  });
});
