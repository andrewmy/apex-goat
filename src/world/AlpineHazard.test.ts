import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { SurfaceType } from '../types';
import { GhostHerd } from '../ghosts/GhostHerd';
import { PebbleParticles } from '../vfx/PebbleParticles';
import { AlpineCourse } from './AlpineCourse';
import { AlpineHazard } from './AlpineHazard';

function makeStubParticles(): PebbleParticles {
  return {
    emitBurst: vi.fn(),
  } as unknown as PebbleParticles;
}

function makeSeededRng(seed = 123456789): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

describe('AlpineHazard', () => {
  it('selects avalanche flavor on Snow or inside Snow Bowl spline range and rockslide elsewhere', () => {
    const course = new AlpineCourse(new THREE.Scene());
    const hazard = new AlpineHazard(new THREE.Scene(), course, {
      isMobile: true,
      rng: makeSeededRng(),
    });

    expect(hazard.getFlavorForLocation(0.2, SurfaceType.Granite)).toBe('rockslide');
    expect(hazard.getFlavorForLocation(0.5, SurfaceType.Scree)).toBe('rockslide');
    expect(hazard.getFlavorForLocation(0.2, SurfaceType.Snow)).toBe('avalanche');
    expect(hazard.getFlavorForLocation(0.75, SurfaceType.Granite)).toBe('avalanche');
    expect(hazard.getFlavorForLocation(0.86, SurfaceType.Turf)).toBe('rockslide');
  });

  it('enforces single active hazard, transitions into 8s cooldown, and re-enables after cooldown expires', () => {
    const course = new AlpineCourse(new THREE.Scene());
    const herd = new GhostHerd(new THREE.Scene(), course, { isMobile: true });
    const hazard = new AlpineHazard(new THREE.Scene(), course, {
      isMobile: true,
      rng: makeSeededRng(),
    });
    const particles = makeStubParticles();
    const farPlayer = new THREE.Vector3(999, 999, 999);

    expect(hazard.canTrigger()).toBe(true);
    expect(hazard.trigger(0.3, SurfaceType.Granite)).toBe('rockslide');
    expect(hazard.isActive()).toBe(true);
    expect(hazard.canTrigger()).toBe(false);
    // Cannot re-trigger while active
    expect(hazard.trigger(0.3, SurfaceType.Granite)).toBeNull();

    // Advance past HAZARD_DURATION_SEC (7.4s) + puff lifetimes (~2.2s)
    for (let i = 0; i < 120; i++) {
      hazard.update(0.1, farPlayer, false, herd, particles);
    }

    expect(hazard.isActive()).toBe(false);
    expect(hazard.getCooldownRemaining()).toBeGreaterThan(0);
    expect(hazard.canTrigger()).toBe(false);

    // Tick down the 8s cooldown
    for (let i = 0; i < 85; i++) {
      hazard.update(0.1, farPlayer, false, herd, particles);
    }
    expect(hazard.getCooldownRemaining()).toBe(0);
    expect(hazard.canTrigger()).toBe(true);
  });

  it('awards slideDodged deterministically only after all boulders have spawned and player clears the slide', () => {
    const course = new AlpineCourse(new THREE.Scene());
    const herd = new GhostHerd(new THREE.Scene(), course, { isMobile: true });
    // Constant RNG = 0.5 guarantees deterministic boulder heights/trajectories every run
    const hazard = new AlpineHazard(new THREE.Scene(), course, {
      isMobile: true,
      rng: () => 0.5,
    });
    const particles = makeStubParticles();

    hazard.trigger(0.3, SurfaceType.Granite);

    // Hover 10m above the track at t=0.336 (within 12.5m near-miss, safely clear of deterministic boulders)
    const sample = course.getSampleAt(0.336);
    const nearPos = sample.position.clone().add(new THREE.Vector3(0, 10, 0));

    let sawNearProximity = false;
    let dodgeCount = 0;
    let wasHit = false;
    // First 0.5s: early boulders spawn while later boulders still have delay > 0
    for (let i = 0; i < 10; i++) {
      const res = hazard.update(0.05, nearPos, false, herd, particles);
      if (res.proximity > 0.7) sawNearProximity = true;
      if (res.hitPlayer) wasHit = true;
      if (res.slideDodged) dodgeCount++;
    }
    // Pulling away early while delayed boulders are still pending must NOT award slideDodged yet
    const clearPos = sample.position.clone().add(new THREE.Vector3(0, 45, 0));
    const earlyClear = hazard.update(0.05, clearPos, false, herd, particles);
    expect(earlyClear.slideDodged).toBe(false);

    // Return near the slide until all boulders have spawned (> 1.15s)
    for (let i = 0; i < 30; i++) {
      const res = hazard.update(0.05, nearPos, false, herd, particles);
      if (res.proximity > 0.7) sawNearProximity = true;
      if (res.hitPlayer) wasHit = true;
      if (res.slideDodged) dodgeCount++;
    }
    expect(sawNearProximity).toBe(true);
    expect(wasHit).toBe(false);

    // Now pull > 20m clear -> awards slideDodged exactly once across the entire hazard
    for (let i = 0; i < 10; i++) {
      const res = hazard.update(0.05, clearPos, false, herd, particles);
      if (res.slideDodged) dodgeCount++;
    }
    expect(dodgeCount).toBe(1);
  });

  it('detects direct player hits once per hazard, returns normalized impactDir, suppresses slideDodged, and respects playerBailed', () => {
    const course = new AlpineCourse(new THREE.Scene());
    const herd = new GhostHerd(new THREE.Scene(), course, { isMobile: true });
    const hazard = new AlpineHazard(new THREE.Scene(), course, {
      isMobile: true,
      rng: () => 0.5,
    });
    const particles = makeStubParticles();

    hazard.trigger(0.3, SurfaceType.Granite);
    // Advance until boulder 0 is active and tumbling across the track, then place player directly on its path
    const sample = course.getSampleAt(0.336);
    const farPos = new THREE.Vector3(999, 999, 999);
    for (let i = 0; i < 12; i++) {
      hazard.update(0.05, farPos, false, herd, particles);
    }

    // While playerBailed = true, even standing in the middle of the corridor never registers a hit
    const trackPos = sample.position.clone().add(new THREE.Vector3(0, 1.5, 0));
    for (let i = 0; i < 10; i++) {
      const res = hazard.update(0.02, trackPos, true, herd, particles);
      expect(res.hitPlayer).toBe(false);
    }

    // Trigger fresh hazard and step with player on the cliff-drop impact zone
    hazard.reset();
    hazard.trigger(0.3, SurfaceType.Granite);
    let hits = 0;
    let dodges = 0;
    const hitDir = new THREE.Vector3();
    for (let i = 0; i < 60; i++) {
      // Track boulder 0's instanced position via its matrix so the test reliably tests collision response
      const mat = new THREE.Matrix4();
      const bPos = new THREE.Vector3();
      const bScale = new THREE.Vector3();
      const bQuat = new THREE.Quaternion();
      const mesh = (hazard as unknown as { boulderMesh: THREE.InstancedMesh }).boulderMesh;
      mesh.getMatrixAt(0, mat);
      mat.decompose(bPos, bQuat, bScale);
      const probe = bScale.x > 0.1 ? bPos : farPos;
      const res = hazard.update(0.02, probe, false, herd, particles);
      if (res.hitPlayer) {
        hits++;
        hitDir.copy(res.impactDir);
      }
      if (res.slideDodged) dodges++;
    }
    expect(hits).toBe(1);
    expect(hitDir.length()).toBeCloseTo(1, 4);
    expect(dodges).toBe(0);
  });

  it('resets active state and cooldown cleanly', () => {
    const course = new AlpineCourse(new THREE.Scene());
    const hazard = new AlpineHazard(new THREE.Scene(), course, {
      isMobile: true,
      rng: makeSeededRng(),
    });

    hazard.trigger(0.75, SurfaceType.Snow);
    expect(hazard.isActive()).toBe(true);
    expect(hazard.getFlavor()).toBe('avalanche');

    hazard.reset();
    expect(hazard.isActive()).toBe(false);
    expect(hazard.getCooldownRemaining()).toBe(0);
    expect(hazard.canTrigger()).toBe(true);
  });
});
