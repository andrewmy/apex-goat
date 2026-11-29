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

describe('AlpineHazard', () => {
  it('selects avalanche flavor on Snow or inside Snow Bowl spline range and rockslide elsewhere', () => {
    const course = new AlpineCourse(new THREE.Scene());
    const hazard = new AlpineHazard(new THREE.Scene(), course, { isMobile: true });

    expect(hazard.getFlavorForLocation(0.2, SurfaceType.Granite)).toBe('rockslide');
    expect(hazard.getFlavorForLocation(0.5, SurfaceType.Scree)).toBe('rockslide');
    expect(hazard.getFlavorForLocation(0.2, SurfaceType.Snow)).toBe('avalanche');
    expect(hazard.getFlavorForLocation(0.75, SurfaceType.Granite)).toBe('avalanche');
    expect(hazard.getFlavorForLocation(0.86, SurfaceType.Turf)).toBe('rockslide');
  });

  it('enforces single active hazard, transitions into 8s cooldown, and re-enables after cooldown expires', () => {
    const course = new AlpineCourse(new THREE.Scene());
    const herd = new GhostHerd(new THREE.Scene(), course, { isMobile: true });
    const hazard = new AlpineHazard(new THREE.Scene(), course, { isMobile: true });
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

  it('awards slideDodged after a close near-miss when the player survives without being hit', () => {
    const course = new AlpineCourse(new THREE.Scene());
    const herd = new GhostHerd(new THREE.Scene(), course, { isMobile: true });
    const hazard = new AlpineHazard(new THREE.Scene(), course, { isMobile: true });
    const particles = makeStubParticles();

    hazard.trigger(0.3, SurfaceType.Granite);

    // Track corridor ahead where boulders cascade (~t = 0.336)
    const sample = course.getSampleAt(0.336);
    // Hover 8m above the track (within 12.5m near-miss sphere, safely above boulder hitboxes)
    const nearPos = sample.position.clone().add(new THREE.Vector3(0, 8, 0));

    let sawNearProximity = false;
    let dodgeCount = 0;
    let wasHit = false;
    for (let i = 0; i < 40; i++) {
      const res = hazard.update(0.05, nearPos, false, herd, particles);
      if (res.proximity > 0.7) sawNearProximity = true;
      if (res.hitPlayer) wasHit = true;
      if (res.slideDodged) dodgeCount++;
    }
    expect(sawNearProximity).toBe(true);
    expect(wasHit).toBe(false);

    // Pull player > 20m clear -> awards slideDodged exactly once across the entire hazard
    const clearPos = sample.position.clone().add(new THREE.Vector3(0, 40, 0));
    for (let i = 0; i < 10; i++) {
      const res = hazard.update(0.05, clearPos, false, herd, particles);
      if (res.slideDodged) dodgeCount++;
    }
    expect(dodgeCount).toBe(1);
  });

  it('resets active state and cooldown cleanly', () => {
    const course = new AlpineCourse(new THREE.Scene());
    const hazard = new AlpineHazard(new THREE.Scene(), course, { isMobile: true });

    hazard.trigger(0.75, SurfaceType.Snow);
    expect(hazard.isActive()).toBe(true);
    expect(hazard.getFlavor()).toBe('avalanche');

    hazard.reset();
    expect(hazard.isActive()).toBe(false);
    expect(hazard.getCooldownRemaining()).toBe(0);
    expect(hazard.canTrigger()).toBe(true);
  });
});
