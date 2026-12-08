import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { GhostRecording } from '../types';
import { PebbleParticles } from '../vfx/PebbleParticles';
import { AlpineCourse } from '../world/AlpineCourse';
import { GhostHerd, SHOVE_TRICK_POWER_THRESHOLD } from './GhostHerd';

function makeStubParticles(): PebbleParticles {
  return {
    emitBurst: vi.fn(),
  } as unknown as PebbleParticles;
}

describe('GhostHerd', () => {
  it('spawns 64 herd goats on desktop and 24 on mobile with mixed fast/slow pace tiers', () => {
    const course = new AlpineCourse(new THREE.Scene());
    const desktopHerd = new GhostHerd(new THREE.Scene(), course, { isMobile: false });
    const mobileHerd = new GhostHerd(new THREE.Scene(), course, { isMobile: true });

    expect(desktopHerd.getHerdProgress()).toHaveLength(64);
    expect(mobileHerd.getHerdProgress()).toHaveLength(24);

    const speeds = (desktopHerd as unknown as { herd: Array<{ baseSpeedT: number }> }).herd.map(
      (m) => m.baseSpeedT,
    );
    const minSpeed = Math.min(...speeds);
    const maxSpeed = Math.max(...speeds);
    expect(minSpeed).toBeLessThan(maxSpeed * 0.55);

    // Within Pack A (first 4 goats) speeds stay tightly matched so packs stay cohesive
    const packASpeeds = speeds.slice(0, 4);
    expect(Math.max(...packASpeeds) / Math.min(...packASpeeds)).toBeLessThan(1.15);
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

  it('hits goats laterally with directional side-swipes, awards cliff-punt once, and chains pinball-punts', () => {
    const course = new AlpineCourse(new THREE.Scene());
    const herd = new GhostHerd(new THREE.Scene(), course, { isMobile: true });
    const particles = makeStubParticles();

    herd.update(1 / 60, 0, true, null, particles);
    const mates = (
      herd as unknown as {
        herd: Array<{
          smoothedPos: THREE.Vector3;
          knocked: boolean;
          knockTimer: number;
          knockVel: THREE.Vector3;
          puntedByPlayer: boolean;
          cliffPuntAwarded: boolean;
        }>;
      }
    ).herd;

    // 1. Place goat 0 slightly ahead & to the player's left (-right), and goat 1 3.1m out to the strike side (outside tightened 1.85m radius)
    const p0 = mates[0].smoothedPos.clone();
    const playerFwd = new THREE.Vector3(0, 0, -1);
    const playerVel = new THREE.Vector3(0, 0, -24);
    const playerPos = new THREE.Vector3(p0.x + 1.5, p0.y + 0.85, p0.z + 1.5);
    mates[1].smoothedPos.set(playerPos.x - 3.1, p0.y, playerPos.z - 0.55);

    const swipeHits = herd.resolvePlayerCollision(playerPos, playerVel, playerFwd, true, -1);
    expect(swipeHits).toHaveLength(1);
    expect(swipeHits[0]?.type).toBe('ram');
    expect(swipeHits[0]?.headbuttSide).toBe(-1);
    expect(mates[0].knocked).toBe(true);
    expect(mates[0].puntedByPlayer).toBe(true);
    // Lateral launch blasts goat violently along -right (-X)
    expect(mates[0].knockVel.x).toBeLessThan(-15);
    expect(mates[1].knocked).toBe(false);

    // 2. Pinball punt: place goat 2 so the punted goat passes at torso height (dy = +1.3m above neighbor's hooves)
    mates[2].smoothedPos.copy(mates[0].smoothedPos).add(new THREE.Vector3(-0.3, -1.3, 0));
    const earlyEvents = herd.update(0.02, 0.02, false, null, particles);
    expect(earlyEvents.some((e) => e.type === 'pinball-punt')).toBe(true);
    expect(mates[2].knocked).toBe(true);
    expect(mates[2].puntedByPlayer).toBe(true);
    // Before 0.25s, cliff-punt must NOT fire yet
    expect(earlyEvents.some((e) => e.type === 'cliff-punt')).toBe(false);

    // 3. Simulate knocked goat 0 flying off the outer (+X) cliff lip past ledge width & >14m below track: cliff-punt fires ONCE
    let cliffPuntCount = 0;
    mates[0].smoothedPos.x += 22;
    mates[0].knockVel.set(18, -24, 0);
    mates[0].knockTimer = 0.3;
    for (let i = 0; i < 40; i++) {
      const evs = herd.update(0.05, 0.5 + i * 0.05, false, null, particles);
      cliffPuntCount += evs.filter((e) => e.type === 'cliff-punt').length;
    }
    // Each goat that went over the edge scores at most once (total events == awarded goats)
    const awardedGoats = mates.filter((m) => m.cliffPuntAwarded).length;
    expect(mates[0].cliffPuntAwarded).toBe(true);
    expect(cliffPuntCount).toBeGreaterThanOrEqual(1);
    expect(cliffPuntCount).toBe(awardedGoats);

    // Extra ticks after awarded must not emit additional cliff-punts for those goats
    mates[0].smoothedPos.y -= 30;
    mates[2].smoothedPos.y -= 30;
    const afterAward = herd.update(0.05, 3.0, false, null, particles);
    expect(afterAward.filter((e) => e.type === 'cliff-punt')).toHaveLength(0);

    // 4. Hazard-knocked goats do NOT trigger cliff-punt
    herd.reset();
    herd.update(1 / 60, 0, true, null, particles);
    const hazTarget = mates[3].smoothedPos.clone();
    herd.applyHazardWave(hazTarget, 2.0, new THREE.Vector3(-1, 0, 0));
    expect(mates[3].puntedByPlayer).toBe(false);
    mates[3].knockTimer = 0.5;
    mates[3].smoothedPos.y -= 40;
    const hazEvs = herd.update(0.05, 0.6, false, null, particles);
    expect(hazEvs.filter((e) => e.type === 'cliff-punt')).toHaveLength(0);
  });

  it('scales passive shoves with impact speed, stays weaker than button punts, recovers, and resets cleanly', () => {
    const course = new AlpineCourse(new THREE.Scene());
    const herdLow = new GhostHerd(new THREE.Scene(), course, { isMobile: true });
    const herdHigh = new GhostHerd(new THREE.Scene(), course, { isMobile: true });
    const particles = makeStubParticles();

    herdLow.update(1 / 60, 0, true, null, particles);
    herdHigh.update(1 / 60, 0, true, null, particles);

    type MateView = {
      smoothedPos: THREE.Vector3;
      velocity: THREE.Vector3;
      lateralOffset: number;
      knocked: boolean;
      shoveTimer: number;
      shoveLatVel: number;
      shoveHopHeight: number;
      shovedByPlayer: boolean;
    };
    const lowMates = (herdLow as unknown as { herd: MateView[] }).herd;
    const highMates = (herdHigh as unknown as { herd: MateView[] }).herd;

    const initialLowLat = lowMates[0].lateralOffset;
    const initialHighLat = highMates[0].lateralOffset;
    const targetLow = lowMates[0].smoothedPos.clone();
    const targetHigh = highMates[0].smoothedPos.clone();
    const playerFwd = new THREE.Vector3(0, 0, -1);

    // Low relative impact speed (5 m/s faster than mate) -> weak brush below trick threshold
    const lowPlayerVel = lowMates[0].velocity.clone().addScaledVector(playerFwd, 5);
    const lowHits = herdLow.resolvePlayerCollision(
      new THREE.Vector3(targetLow.x + 0.5, targetLow.y + 0.85, targetLow.z),
      lowPlayerVel,
      playerFwd,
      false,
    );
    expect(lowHits).toHaveLength(1);
    expect(lowHits[0].type).toBe('bump');
    expect(lowHits[0].impactSpeed).toBeCloseTo(5, 1);
    expect(lowHits[0].shovePower).toBeLessThan(SHOVE_TRICK_POWER_THRESHOLD);

    // High relative impact speed (32 m/s faster than mate) -> strong shoulder shove, still weaker than side-swipe (17.5+ m/s)
    const highPlayerVel = highMates[0].velocity.clone().addScaledVector(playerFwd, 32);
    const highHits = herdHigh.resolvePlayerCollision(
      new THREE.Vector3(targetHigh.x + 0.5, targetHigh.y + 0.85, targetHigh.z),
      highPlayerVel,
      playerFwd,
      false,
    );
    expect(highHits).toHaveLength(1);
    expect(highHits[0].type).toBe('bump');
    expect(highHits[0].shovePower).toBeGreaterThanOrEqual(0.8);
    expect(highMates[0].knocked).toBe(false);
    expect(highMates[0].shovedByPlayer).toBe(true);
    expect(Math.abs(highMates[0].shoveLatVel)).toBeLessThanOrEqual(14.1);
    expect(Math.abs(highMates[0].shoveLatVel)).toBeGreaterThan(
      Math.abs(lowMates[0].shoveLatVel) * 2,
    );

    // Step 0.25s and compare visible lateral displacement & hop
    let cliffPunts = 0;
    let peakHopY = targetHigh.y;
    for (let i = 0; i < 5; i++) {
      herdLow.update(0.05, 0.05 * (i + 1), false, null, particles);
      const evs = herdHigh.update(0.05, 0.05 * (i + 1), false, null, particles);
      cliffPunts += evs.filter((e) => e.type === 'cliff-punt').length;
      if (highMates[0].smoothedPos.y > peakHopY) {
        peakHopY = highMates[0].smoothedPos.y;
      }
    }
    const lowDelta = Math.abs(lowMates[0].lateralOffset - initialLowLat);
    const highDelta = Math.abs(highMates[0].lateralOffset - initialHighLat);
    expect(highDelta).toBeGreaterThan(lowDelta * 2);
    expect(peakHopY).toBeGreaterThan(targetHigh.y + 0.4);
    expect(cliffPunts).toBe(0);

    // After ~0.8s total, shove recovers smoothly back to normal running state
    for (let i = 0; i < 16; i++) {
      const evs = herdHigh.update(0.05, 0.3 + 0.05 * i, false, null, particles);
      cliffPunts += evs.filter((e) => e.type === 'cliff-punt').length;
    }
    expect(highMates[0].shoveTimer).toBe(0);
    expect(highMates[0].shovedByPlayer).toBe(false);
    expect(highMates[0].knocked).toBe(false);
    expect(cliffPunts).toBe(0);

    // Reset mid-shove clears shove state immediately
    herdHigh.resolvePlayerCollision(
      new THREE.Vector3(
        highMates[0].smoothedPos.x + 0.5,
        highMates[0].smoothedPos.y + 0.85,
        highMates[0].smoothedPos.z,
      ),
      highPlayerVel,
      playerFwd,
      false,
    );
    expect(highMates[0].shoveTimer).toBeGreaterThan(0);
    herdHigh.reset();
    expect(highMates.every((m) => m.shoveTimer === 0 && !m.shovedByPlayer)).toBe(true);
  });

  it('triggers domino shove-pinball on strong passive shoves without knocking or firing on gentle brushes', () => {
    const course = new AlpineCourse(new THREE.Scene());
    const herd = new GhostHerd(new THREE.Scene(), course, { isMobile: true });
    const particles = makeStubParticles();

    herd.update(1 / 60, 0, true, null, particles);
    const mates = (
      herd as unknown as {
        herd: Array<{
          smoothedPos: THREE.Vector3;
          velocity: THREE.Vector3;
          knocked: boolean;
          shoveTimer: number;
          shoveStrength: number;
        }>;
      }
    ).herd;

    const playerFwd = new THREE.Vector3(0, 0, -1);

    // 1. Gentle brush (5 m/s relative) does NOT trigger shove-pinball even with a close neighbor
    const p0 = mates[0].smoothedPos.clone();
    const gentleVel = mates[0].velocity.clone().addScaledVector(playerFwd, 5);
    const gentleHits = herd.resolvePlayerCollision(
      new THREE.Vector3(p0.x + 0.5, p0.y + 0.85, p0.z),
      gentleVel,
      playerFwd,
      false,
    );
    expect(gentleHits).toHaveLength(1);
    mates[1].smoothedPos.copy(p0).add(new THREE.Vector3(-0.6, 0, 0));
    const gentleEvents = herd.update(0.02, 0.02, false, null, particles);
    expect(gentleEvents.some((e) => e.type === 'shove-pinball')).toBe(false);
    expect(mates[1].shoveTimer).toBe(0);

    // 2. High-speed passive shove into packmate emits 'shove-pinball' (not 'pinball-punt') and keeps both un-knocked
    herd.reset();
    herd.update(1 / 60, 0, true, null, particles);
    const p0High = mates[0].smoothedPos.clone();
    const strongVel = mates[0].velocity.clone().addScaledVector(playerFwd, 32);
    herd.resolvePlayerCollision(
      new THREE.Vector3(p0High.x + 0.5, p0High.y + 0.85, p0High.z),
      strongVel,
      playerFwd,
      false,
    );
    mates[2].smoothedPos.copy(mates[0].smoothedPos).add(new THREE.Vector3(-0.6, 0, 0));
    const dominoEvents = herd.update(0.02, 0.02, false, null, particles);
    expect(dominoEvents.some((e) => e.type === 'shove-pinball')).toBe(true);
    expect(dominoEvents.some((e) => e.type === 'pinball-punt')).toBe(false);
    expect(mates[0].knocked).toBe(false);
    expect(mates[2].knocked).toBe(false);
    expect(mates[2].shoveTimer).toBeGreaterThan(0);
    expect(mates[2].shoveStrength).toBeGreaterThan(0);
  });
});
