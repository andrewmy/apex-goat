import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { SurfaceType } from '../types';
import { AlpineCourse } from './AlpineCourse';

describe('AlpineCourse', () => {
  it('constructs headlessly in Node without a DOM canvas and accepts custom rock textures', () => {
    const scene = new THREE.Scene();
    const course = new AlpineCourse(scene);
    const mat = course.collisionMesh.material as THREE.MeshStandardMaterial;

    expect(mat.map).toBeNull();
    expect(scene.children).toContain(course.collisionMesh);
    expect(scene.children).toContain(course.decorGroup);

    const customTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const factory = vi.fn(() => customTex);
    const textured = new AlpineCourse(new THREE.Scene(), { createRockTexture: factory });
    expect(factory).toHaveBeenCalledTimes(1);
    expect((textured.collisionMesh.material as THREE.MeshStandardMaterial).map).toBe(customTex);
  });

  it('produces valid geometry, normals, faceSurfaces, and a raycastable BVH', () => {
    const course = new AlpineCourse(new THREE.Scene());
    const geo = course.collisionMesh.geometry;
    const pos = geo.attributes.position;
    const norm = geo.attributes.normal;
    const index = geo.index;

    expect(pos.count).toBeGreaterThan(1000);
    expect(index).not.toBeNull();
    expect(course.faceSurfaces.length).toBe(index!.count / 3);

    for (let i = 0; i < pos.array.length; i++) {
      expect(Number.isFinite(pos.array[i])).toBe(true);
    }
    for (let i = 0; i < norm.array.length; i++) {
      expect(Number.isFinite(norm.array[i])).toBe(true);
    }

    // Raycast directly underneath startPosition must hit the starting turf ridge
    const ray = new THREE.Ray(course.startPosition.clone(), new THREE.Vector3(0, -1, 0));
    const hit = course.bvh.raycastFirst(ray, THREE.FrontSide);
    expect(hit).not.toBeNull();
    expect(hit!.distance).toBeGreaterThan(0.5);
    expect(hit!.distance).toBeLessThan(3.0);
  });

  it('orders checkpoints monotonically with a single finish gate and valid Chasm Leap gap', () => {
    const course = new AlpineCourse(new THREE.Scene());

    expect(course.checkpoints).toHaveLength(6);
    for (let i = 1; i < course.checkpoints.length; i++) {
      expect(course.checkpoints[i].t).toBeGreaterThan(course.checkpoints[i - 1].t);
      expect(course.checkpoints[i].index).toBe(i);
    }
    const finishGates = course.checkpoints.filter((cp) => cp.isFinish);
    expect(finishGates).toHaveLength(1);
    expect(finishGates[0]?.index).toBe(course.checkpoints.length - 1);

    const gapSamples = course.samples.filter((s) => s.hasGap);
    expect(gapSamples.length).toBeGreaterThan(0);
    for (const s of gapSamples) {
      expect(s.t).toBeGreaterThan(course.gapStartT);
      expect(s.t).toBeLessThan(course.gapEndT);
    }
  });

  it('clamps getSampleAt, smoothly interpolates getInterpolatedSampleAt, and matches brute-force nearest lookup', () => {
    const course = new AlpineCourse(new THREE.Scene());

    expect(course.getSampleAt(-0.5)).toBe(course.samples[0]);
    expect(course.getSampleAt(1.5)).toBe(course.samples[course.samples.length - 1]);

    const outPos = new THREE.Vector3();
    const outTan = new THREE.Vector3();
    const outRight = new THREE.Vector3();
    const outUp = new THREE.Vector3();
    const midT = 0.5 / (course.samples.length - 1);
    const info = course.getInterpolatedSampleAt(midT, outPos, outTan, outRight, outUp);

    const expectedMid = course.samples[0].position.clone().lerp(course.samples[1].position, 0.5);
    expect(outPos.distanceTo(expectedMid)).toBeLessThan(1e-5);
    expect(outTan.length()).toBeCloseTo(1, 5);
    expect(outRight.length()).toBeCloseTo(1, 5);
    expect(outUp.length()).toBeCloseTo(1, 5);
    expect(info.width).toBeGreaterThan(0);

    // Compare findNearestSample against exhaustive scan across several probe points
    for (const t of [0.05, 0.27, 0.53, 0.77, 0.94]) {
      const base = course.getSampleAt(t).position;
      const probe = base.clone().add(new THREE.Vector3(3.5, -2, 1.2));
      const found = course.findNearestSample(probe);

      let bruteBestDistSq = Infinity;
      for (const s of course.samples) {
        const dx = probe.x - s.position.x;
        const dz = probe.z - s.position.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bruteBestDistSq) bruteBestDistSq = dSq;
      }
      expect(found.horizDistSq).toBeCloseTo(bruteBestDistSq, 4);
    }
  });

  it('falls back to Granite for out-of-range face indices, clamps weather glow, uses instanced landmarks, and emits no MeshBVH deprecation warnings', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const course = new AlpineCourse(new THREE.Scene());
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();

    expect(course.getSurfaceForFace(-1)).toBe(SurfaceType.Granite);
    expect(course.getSurfaceForFace(course.faceSurfaces.length)).toBe(SurfaceType.Granite);
    expect(Object.values(SurfaceType)).toContain(course.getSurfaceForFace(0));

    // Visual landmarks should be instanced into a tiny number of draw calls (<= 12) instead of ~157 meshes
    expect(course.decorGroup.children.length).toBeLessThanOrEqual(12);
    expect(course.decorGroup.children.some((c) => c instanceof THREE.InstancedMesh)).toBe(true);

    // setWeatherGlow should clamp out-of-range intensities cleanly
    course.setWeatherGlow(-5);
    const lowGlow = (course as unknown as { beaconMat: THREE.MeshStandardMaterial }).beaconMat
      .emissiveIntensity;
    course.setWeatherGlow(0);
    expect(
      (course as unknown as { beaconMat: THREE.MeshStandardMaterial }).beaconMat.emissiveIntensity,
    ).toBeCloseTo(lowGlow, 5);

    course.setWeatherGlow(5);
    const highGlow = (course as unknown as { beaconMat: THREE.MeshStandardMaterial }).beaconMat
      .emissiveIntensity;
    course.setWeatherGlow(1);
    expect(
      (course as unknown as { beaconMat: THREE.MeshStandardMaterial }).beaconMat.emissiveIntensity,
    ).toBeCloseTo(highGlow, 5);
    expect(highGlow).toBeGreaterThan(lowGlow);
  });

  it('reuses caller-supplied out objects in getInterpolatedSampleAt and findNearestSample', () => {
    const course = new AlpineCourse(new THREE.Scene());
    const outPos = new THREE.Vector3();
    const outTan = new THREE.Vector3();
    const outRight = new THREE.Vector3();
    const outUp = new THREE.Vector3();
    const infoOut = { width: 0, surface: SurfaceType.Granite, hasGap: false };
    const returned = course.getInterpolatedSampleAt(0.5, outPos, outTan, outRight, outUp, infoOut);
    expect(returned).toBe(infoOut);
    expect(infoOut.width).toBeGreaterThan(0);

    const nearestOut = { sample: course.samples[0], horizDistSq: 0 };
    const nearest = course.findNearestSample(course.startPosition, nearestOut);
    expect(nearest).toBe(nearestOut);
    expect(nearestOut.horizDistSq).toBeGreaterThanOrEqual(0);
  });
});
