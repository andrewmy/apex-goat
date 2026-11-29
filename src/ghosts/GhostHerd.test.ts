import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { GhostRecording } from '../types';
import { PebbleParticles } from '../vfx/PebbleParticles';
import { AlpineCourse } from '../world/AlpineCourse';
import { GhostHerd } from './GhostHerd';

function makeStubParticles(): PebbleParticles {
  return {
    emitBurst: vi.fn(),
  } as unknown as PebbleParticles;
}

describe('GhostHerd', () => {
  it('spawns 28 herd goats on desktop and 12 on mobile', () => {
    const course = new AlpineCourse(new THREE.Scene());
    const desktopHerd = new GhostHerd(new THREE.Scene(), course, { isMobile: false });
    const mobileHerd = new GhostHerd(new THREE.Scene(), course, { isMobile: true });

    expect(desktopHerd.getHerdProgress()).toHaveLength(28);
    expect(mobileHerd.getHerdProgress()).toHaveLength(12);
  });

  it('interpolates Personal Best ghost via binary search and hides outside valid time range', () => {
    const course = new AlpineCourse(new THREE.Scene());
    const herd = new GhostHerd(new THREE.Scene(), course, { isMobile: true });
    const particles = makeStubParticles();

    const pb: GhostRecording = {
      totalTime: 2.0,
      splits: [2.0],
      samples: [
        {
          t: 0.0,
          px: 0,
          py: 10,
          pz: 0,
          fx: 0,
          fy: 0,
          fz: -1,
          ux: 0,
          uy: 1,
          uz: 0,
          grounded: true,
          gait: 0,
        },
        {
          t: 1.0,
          px: 10,
          py: 20,
          pz: -30,
          fx: 0,
          fy: 0,
          fz: -1,
          ux: 0,
          uy: 1,
          uz: 0,
          grounded: true,
          gait: 2,
        },
        // Duplicate timestamp edge case (span clamped to >= 0.0001)
        {
          t: 1.0,
          px: 10,
          py: 20,
          pz: -30,
          fx: 0,
          fy: 0,
          fz: -1,
          ux: 0,
          uy: 1,
          uz: 0,
          grounded: true,
          gait: 2,
        },
        {
          t: 2.0,
          px: 20,
          py: 30,
          pz: -60,
          fx: 0,
          fy: 0,
          fz: -1,
          ux: 0,
          uy: 1,
          uz: 0,
          grounded: false,
          gait: 4,
        },
      ],
    };

    // Hidden before run starts or when pb is null
    herd.update(1 / 60, 0.5, false, pb, particles);
    expect(herd.getPbGhostPosition()).toBeNull();

    herd.update(1 / 60, 0.5, true, null, particles);
    expect(herd.getPbGhostPosition()).toBeNull();

    // Midpoint at t = 0.5 -> pos = (5, 15 - 0.84, -15)
    herd.update(1 / 60, 0.5, true, pb, particles);
    const midPos = herd.getPbGhostPosition();
    expect(midPos).not.toBeNull();
    expect(midPos!.x).toBeCloseTo(5, 3);
    expect(midPos!.y).toBeCloseTo(15 - 0.84, 3);
    expect(midPos!.z).toBeCloseTo(-15, 3);

    // At duplicate timestamp t = 1.0 -> remains finite (no NaN)
    herd.update(1 / 60, 1.0, true, pb, particles);
    const dupPos = herd.getPbGhostPosition();
    expect(dupPos).not.toBeNull();
    expect(Number.isFinite(dupPos!.x)).toBe(true);

    // Past final sample -> ghost hides
    herd.update(1 / 60, 2.0, true, pb, particles);
    expect(herd.getPbGhostPosition()).toBeNull();
  });

  it('distinguishes shoulder bumps (with cooldown) from headbutt rams (knockouts)', () => {
    const course = new AlpineCourse(new THREE.Scene());
    const herd = new GhostHerd(new THREE.Scene(), course, { isMobile: true });
    const particles = makeStubParticles();

    // Initialize herd world positions
    herd.update(1 / 60, 0, true, null, particles);
    const first = herd.getHerdProgress()[0];
    const matePos = new THREE.Vector3(first.x, first.y + 0.85, first.z);
    const playerVel = new THREE.Vector3(0, 0, -20);
    const playerFwd = new THREE.Vector3(0, 0, -1);

    // Shoulder bump
    const bumpHits = herd.resolvePlayerCollision(
      matePos.clone().add(new THREE.Vector3(0.5, 0, 0)),
      playerVel,
      playerFwd,
      false,
    );
    expect(bumpHits.length).toBeGreaterThanOrEqual(1);
    expect(bumpHits[0]?.type).toBe('bump');
    expect(herd.getHerdProgress()[0]?.knocked).toBe(false);

    // Immediate second check on same goat is suppressed by bumpCooldown
    const suppressed = herd.resolvePlayerCollision(
      matePos.clone().add(new THREE.Vector3(0.5, 0, 0)),
      playerVel,
      playerFwd,
      false,
    );
    expect(suppressed).toHaveLength(0);

    // Expire bumpCooldown (0.28s) then ram a goat with headbutt active
    herd.update(0.35, 0.35, false, null, particles);
    const target = herd.getHerdProgress()[0];
    const ramPos = new THREE.Vector3(target.x, target.y + 0.85, target.z).addScaledVector(
      playerFwd,
      -0.9,
    );
    const ramHits = herd.resolvePlayerCollision(ramPos, playerVel, playerFwd, true);
    expect(ramHits.length).toBeGreaterThanOrEqual(1);
    expect(ramHits[0]?.type).toBe('ram');
    expect(herd.getHerdProgress()[0]?.knocked).toBe(true);

    // Reset restores all herd goats to un-knocked state
    herd.reset();
    expect(herd.getHerdProgress().every((g) => !g.knocked)).toBe(true);
  });

  it('startles nearby goats once per hop timer and knocks out goats in a hazard wave', () => {
    const course = new AlpineCourse(new THREE.Scene());
    const herd = new GhostHerd(new THREE.Scene(), course, { isMobile: true });
    const particles = makeStubParticles();

    herd.update(1 / 60, 0, true, null, particles);
    const target = herd.getHerdProgress()[0];
    const center = new THREE.Vector3(target.x, target.y + 0.8, target.z);

    const startledFirst = herd.startleNear(center, 3.0);
    expect(startledFirst).toBeGreaterThanOrEqual(1);
    // Immediate repeat ignores goats still in startleHopTimer
    expect(herd.startleNear(center, 3.0)).toBe(0);

    const knocked = herd.applyHazardWave(center, 3.0, new THREE.Vector3(1, 0, -1).normalize());
    expect(knocked).toBeGreaterThanOrEqual(1);
    expect(herd.getHerdProgress()[0]?.knocked).toBe(true);
    // Already-knocked goats are not counted again
    expect(herd.applyHazardWave(center, 1.0, new THREE.Vector3(1, 0, 0))).toBe(0);
  });

  it('restores lateralOffset on reset, culls fallen knocked goats, and offsets PB ghost along local up', () => {
    const course = new AlpineCourse(new THREE.Scene());
    const herd = new GhostHerd(new THREE.Scene(), course, { isMobile: true });
    const particles = makeStubParticles();

    herd.update(1 / 60, 0, true, null, particles);
    const initialX = herd.getHerdProgress()[0].x;
    const center = new THREE.Vector3(
      herd.getHerdProgress()[0].x,
      herd.getHerdProgress()[0].y + 0.8,
      herd.getHerdProgress()[0].z,
    );
    // Repeatedly startle -> mutates lateralOffset
    for (let i = 0; i < 4; i++) {
      herd.startleNear(center, 5.0);
      herd.update(0.6, 0.6 * (i + 1), false, null, particles);
    }

    // Knock goat 0 and simulate long fall -> should cull/hide below y < -260
    const target = herd.getHerdProgress()[0];
    herd.applyHazardWave(
      new THREE.Vector3(target.x, target.y + 0.8, target.z),
      3.0,
      new THREE.Vector3(1, 0, 0),
    );
    for (let i = 0; i < 200; i++) {
      herd.update(0.1, i * 0.1, true, null, particles);
    }
    const mates = (
      herd as unknown as { herd: Array<{ rig: { root: THREE.Group }; culled: boolean }> }
    ).herd;
    expect(mates[0].culled).toBe(true);
    expect(mates[0].rig.root.visible).toBe(false);

    // Reset restores both visibility and original lateralOffset
    herd.reset();
    herd.update(1 / 60, 0, true, null, particles);
    expect(mates[0].culled).toBe(false);
    expect(mates[0].rig.root.visible).toBe(true);
    expect(herd.getHerdProgress()[0].x).toBeCloseTo(initialX, 1);

    // PB ghost with tilted up vector (0, 0, 1) offsets along local up, not world Y
    const tiltedPb: GhostRecording = {
      totalTime: 1.0,
      splits: [1.0],
      samples: [
        {
          t: 0,
          px: 0,
          py: 10,
          pz: 0,
          fx: 0,
          fy: 1,
          fz: 0,
          ux: 0,
          uy: 0,
          uz: 1,
          grounded: true,
          gait: 0,
        },
        {
          t: 1,
          px: 0,
          py: 10,
          pz: 0,
          fx: 0,
          fy: 1,
          fz: 0,
          ux: 0,
          uy: 0,
          uz: 1,
          grounded: true,
          gait: 1,
        },
      ],
    };
    herd.update(1 / 60, 0.5, true, tiltedPb, particles);
    const pbPos = herd.getPbGhostPosition()!;
    expect(pbPos.y).toBeCloseTo(10, 3);
    expect(pbPos.z).toBeCloseTo(-0.84, 3);
  });
});
