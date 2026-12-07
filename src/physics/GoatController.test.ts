import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { describe, expect, it, vi } from 'vitest';
import { CourseSplineSample, createEmptySnapshot, InputState, SurfaceType } from '../types';
import { CourseCollision } from '../world/AlpineCourse';
import { GoatController, JumpEvent, LandingEvent, TrickWhooshEvent } from './GoatController';

const FIXED_DT = 1 / 120;

function makeInput(overrides: Partial<InputState> = {}): InputState {
  return {
    device: 'keyboard',
    gamepadConnected: false,
    gamepadLayout: 'xbox',
    throttle: 0,
    steer: 0,
    airPitch: 0,
    airSpin: 0,
    jumpHeld: false,
    jumpJustPressed: false,
    jumpJustReleased: false,
    crouchHeld: false,
    headbuttJustPressed: false,
    bleatJustPressed: false,
    restartJustPressed: false,
    checkpointJustPressed: false,
    cameraToggleJustPressed: false,
    pauseJustPressed: false,
    backJustPressed: false,
    muteToggleJustPressed: false,
    helpToggleJustPressed: false,
    sceneCycleJustPressed: false,
    mapToggleJustPressed: false,
    hazardTriggerJustPressed: false,
    screenshotJustPressed: false,
    confirmJustPressed: false,
    ...overrides,
  };
}

/**
 * Builds a synthetic planar BVH course facing -Z, optionally tilted downhill by `slopeDeg`
 * and optionally accompanied by a vertical cliff wall on the left (-X) side.
 */
function makeSyntheticCourse(options?: {
  slopeDeg?: number;
  surface?: SurfaceType;
  wallAtX?: number;
  sampleY?: number;
}): CourseCollision {
  const slopeRad = THREE.MathUtils.degToRad(options?.slopeDeg ?? 0);
  const surface = options?.surface ?? SurfaceType.Granite;

  // Floor mesh: 200m wide (X) × 400m long (Z)
  const floorGeo = new THREE.PlaneGeometry(200, 400, 4, 8);
  // PlaneGeometry lies in XY facing +Z; rotate -90° around X so normal faces +Y,
  // then tilt forward by -slopeRad around X so -Z slopes DOWNHILL.
  floorGeo.rotateX(-Math.PI / 2 - slopeRad);

  const positions: number[] = Array.from(floorGeo.attributes.position.array);
  const indices: number[] = floorGeo.index ? Array.from(floorGeo.index.array) : [];

  if (options?.wallAtX !== undefined) {
    // Vertical cliff wall along x = wallAtX with normal pointing +X (toward track center)
    const wallGeo = new THREE.PlaneGeometry(400, 80, 1, 1);
    wallGeo.rotateY(Math.PI / 2);
    wallGeo.translate(options.wallAtX, 30, 0);
    const baseVert = positions.length / 3;
    positions.push(...Array.from(wallGeo.attributes.position.array));
    const wallIndices = wallGeo.index ? Array.from(wallGeo.index.array) : [];
    for (const idx of wallIndices) {
      indices.push(baseVert + idx);
    }
  }

  const combined = new THREE.BufferGeometry();
  combined.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  combined.setIndex(indices);
  combined.computeVertexNormals();
  const bvh = new MeshBVH(combined, { targetLeafSize: 4 });

  const startPosition = new THREE.Vector3(0, 0.9, 0);
  const startForward = new THREE.Vector3(0, 0, -1);

  return {
    bvh,
    startPosition,
    startForward,
    getSurfaceForFace: () => surface,
    findNearestSample: (pos: THREE.Vector3) => {
      const y = options?.sampleY ?? pos.z * Math.tan(slopeRad);
      const sample: CourseSplineSample = {
        t: 0.5,
        position: new THREE.Vector3(0, y, pos.z),
        tangent: new THREE.Vector3(0, -Math.sin(slopeRad), -Math.cos(slopeRad)).normalize(),
        right: new THREE.Vector3(1, 0, 0),
        up: new THREE.Vector3(0, Math.cos(slopeRad), -Math.sin(slopeRad)).normalize(),
        width: 20,
        bankRad: 0,
        surface,
        hasGap: false,
      };
      return { sample, horizDistSq: pos.x * pos.x };
    },
  };
}

function stepN(
  ctrl: GoatController,
  steps: number,
  inputOrFn: InputState | ((i: number) => InputState),
  callbacks?: Parameters<GoatController['step']>[2],
): void {
  for (let i = 0; i < steps; i++) {
    const inp = typeof inputOrFn === 'function' ? inputOrFn(i) : inputOrFn;
    ctrl.step(FIXED_DT, inp, callbacks);
  }
}

function landWithRotation(flipAngle: number, spinAngle: number): LandingEvent {
  const ctrl = new GoatController(makeSyntheticCourse({ slopeDeg: 20 }));
  ctrl.resetTo(new THREE.Vector3(0, 3.0, 0), new THREE.Vector3(0, 0, -1));
  ctrl.velocity.set(0, -10, -10);
  ctrl.airTime = 0.5;
  ctrl.flipAngle = flipAngle;
  ctrl.spinAngle = spinAngle;

  const landings: LandingEvent[] = [];
  stepN(ctrl, 60, makeInput(), { onLand: (e) => landings.push(e) });
  expect(landings.length).toBeGreaterThanOrEqual(1);
  return landings[0];
}

describe('GoatController', () => {
  it('grounds onto flat terrain, accelerates with throttle, brakes without reversing, and caps terminal velocity', () => {
    const ctrl = new GoatController(makeSyntheticCourse());
    stepN(ctrl, 30, makeInput());
    expect(ctrl.grounded).toBe(true);
    expect(ctrl.slopeDeg).toBeCloseTo(0, 1);

    // Sprint forward
    stepN(ctrl, 90, makeInput({ throttle: 1 }));
    const sprintSpeed = ctrl.velocity.length();
    expect(sprintSpeed).toBeGreaterThan(12);
    expect(ctrl.velocity.z).toBeLessThan(0);

    // Brake smoothly down to 0 without overshooting past 0 on the stopping frame
    let crossedZeroCleanly = false;
    for (let i = 0; i < 240; i++) {
      const prevFwd = ctrl.velocity.dot(ctrl.forward);
      ctrl.step(FIXED_DT, makeInput({ throttle: -1 }));
      const nextFwd = ctrl.velocity.dot(ctrl.forward);
      if (prevFwd > 0 && nextFwd <= 0) {
        expect(nextFwd).toBeCloseTo(0, 4);
        crossedZeroCleanly = true;
        break;
      }
    }
    expect(crossedZeroCleanly).toBe(true);

    // Terminal velocity cap at 52 m/s
    ctrl.velocity.set(0, 0, -90);
    ctrl.step(FIXED_DT, makeInput({ throttle: 1 }));
    expect(ctrl.velocity.length()).toBeLessThanOrEqual(52.01);
  });

  it('executes regular jumps, stronger crouch-charged jumps, and steep-slope wall-kicks', () => {
    // 1. Regular vs charged jump on flat ground
    const normalCtrl = new GoatController(makeSyntheticCourse());
    stepN(normalCtrl, 30, makeInput());
    const normalEvents: JumpEvent[] = [];
    normalCtrl.step(FIXED_DT, makeInput({ jumpJustPressed: true, jumpHeld: true }), {
      onJump: (e) => normalEvents.push(e),
    });
    expect(normalEvents).toHaveLength(1);
    expect(normalEvents[0]?.wallKick).toBe(false);
    const normalVy = normalCtrl.velocity.y;

    const chargedCtrl = new GoatController(makeSyntheticCourse());
    stepN(chargedCtrl, 30, makeInput());
    stepN(chargedCtrl, 60, makeInput({ crouchHeld: true }));
    expect(chargedCtrl.jumpCharge).toBeGreaterThan(0.8);
    const chargedEvents: JumpEvent[] = [];
    chargedCtrl.step(
      FIXED_DT,
      makeInput({ crouchHeld: true, jumpJustPressed: true, jumpHeld: true }),
      { onJump: (e) => chargedEvents.push(e) },
    );
    expect(chargedCtrl.velocity.y).toBeGreaterThan(normalVy * 1.15);

    // 2. Steep-slope wall-kick (>= 40° slope while moving >= 6 m/s)
    const steepCtrl = new GoatController(makeSyntheticCourse({ slopeDeg: 45 }));
    stepN(steepCtrl, 40, makeInput({ throttle: 1 }));
    expect(steepCtrl.grounded).toBe(true);
    expect(steepCtrl.slopeDeg).toBeGreaterThanOrEqual(40);
    expect(steepCtrl.velocity.length()).toBeGreaterThanOrEqual(6);

    const kickEvents: JumpEvent[] = [];
    steepCtrl.step(FIXED_DT, makeInput({ throttle: 1, jumpJustPressed: true }), {
      onJump: (e) => kickEvents.push(e),
    });
    expect(kickEvents).toHaveLength(1);
    expect(kickEvents[0]?.wallKick).toBe(true);
  });

  it('honors jump buffering right before landing and coyote time right after leaving ground', () => {
    const ctrl = new GoatController(makeSyntheticCourse());
    stepN(ctrl, 25, makeInput());
    expect(ctrl.grounded).toBe(true);

    // Simulate stepping off a ledge: grounded becomes false, but coyoteTimer stays active for 0.13s
    ctrl.grounded = false;
    ctrl.position.y = 5;
    ctrl.step(FIXED_DT, makeInput()); // 1 frame off ledge
    const jumped: JumpEvent[] = [];
    ctrl.step(FIXED_DT, makeInput({ jumpJustPressed: true }), {
      onJump: (e) => jumped.push(e),
    });
    expect(jumped).toHaveLength(1);

    // Jump buffer: press jump slightly above the ground while descending, then touch down within 0.14s
    const bufCtrl = new GoatController(makeSyntheticCourse());
    bufCtrl.resetTo(new THREE.Vector3(0, 1.35, 0), new THREE.Vector3(0, 0, -1));
    bufCtrl.velocity.set(0, -10, 0);
    const bufferedJumps: JumpEvent[] = [];
    bufCtrl.step(FIXED_DT, makeInput({ jumpJustPressed: true }), {
      onJump: (e) => bufferedJumps.push(e),
    });
    expect(bufferedJumps).toHaveLength(0);
    stepN(bufCtrl, 12, makeInput(), { onJump: (e) => bufferedJumps.push(e) });
    expect(bufferedJumps).toHaveLength(1);
  });

  it('wall-runs along a sheer vertical cliff at speed and allows a wall-kick', () => {
    const ctrl = new GoatController(makeSyntheticCourse({ wallAtX: -2 }));
    // Airborne, skimming right beside the vertical wall at x = -2 moving forward (-Z)
    ctrl.resetTo(new THREE.Vector3(-1.45, 15, -20), new THREE.Vector3(0, 0, -1));
    ctrl.velocity.set(-3, 0, -18);

    stepN(ctrl, 6, makeInput({ throttle: 1 }));
    expect(ctrl.wallRunning).toBe(true);
    expect(ctrl.wallSide).toBe(-1);

    const kicks: JumpEvent[] = [];
    ctrl.step(FIXED_DT, makeInput({ throttle: 1, jumpJustPressed: true }), {
      onJump: (e) => kicks.push(e),
    });
    expect(kicks).toHaveLength(1);
    expect(kicks[0]?.wallKick).toBe(true);
    expect(ctrl.wallRunning).toBe(false);
    expect(ctrl.velocity.x).toBeGreaterThan(2); // kicked away from -X wall toward +X
  });

  it('gains extra downhill acceleration from active ground slope-pumping when crouching', () => {
    const upright = new GoatController(
      makeSyntheticCourse({ slopeDeg: 32, surface: SurfaceType.Scree }),
    );
    const pumping = new GoatController(
      makeSyntheticCourse({ slopeDeg: 32, surface: SurfaceType.Scree }),
    );

    stepN(upright, 120, makeInput({ throttle: 1, crouchHeld: false }));
    stepN(pumping, 120, makeInput({ throttle: 1, crouchHeld: true }));

    expect(pumping.activeGroundPump).toBeGreaterThan(0.5);
    expect(upright.pumpReady).toBe(true);
    expect(pumping.velocity.length()).toBeGreaterThan(upright.velocity.length() + 4);
  });

  it('awards a juicy slope-pump boost when landing crouched on a downhill slope', () => {
    const ctrl = new GoatController(
      makeSyntheticCourse({ slopeDeg: 28, surface: SurfaceType.Snow }),
    );
    ctrl.resetTo(new THREE.Vector3(0, 6.0, 0), new THREE.Vector3(0, 0, -1));
    ctrl.velocity.set(0, -14, -12);

    const landings: LandingEvent[] = [];
    stepN(ctrl, 80, makeInput({ crouchHeld: true }), {
      onLand: (e) => landings.push(e),
    });

    expect(landings.length).toBeGreaterThanOrEqual(1);
    expect(landings[0]?.bailed).toBe(false);
    expect(landings[0]?.pumped).toBe(true);
    expect(landings[0]?.pumpGainKmh).toBeGreaterThan(10);
  });

  it('evaluates clean mid-air flips/spins and triggers trickBail on upside-down landings', () => {
    const frontflip = landWithRotation(Math.PI * 2, 0);
    expect(frontflip.bailed).toBe(false);
    expect(frontflip.trickLabel).toBe('FRONTFLIP!');
    expect(frontflip.trickCount).toBe(1);
    expect(frontflip.trickBoostKmh).toBeGreaterThan(0);

    const doubleBack360 = landWithRotation(-Math.PI * 4, Math.PI * 2);
    expect(doubleBack360.bailed).toBe(false);
    expect(doubleBack360.trickLabel).toBe('DOUBLE BACKFLIP 360!');
    expect(doubleBack360.trickCount).toBe(3);

    const spinOnly = landWithRotation(0, Math.PI * 2);
    expect(spinOnly.bailed).toBe(false);
    expect(spinOnly.trickLabel).toBe('360 SPIN!');
    expect(spinOnly.trickCount).toBe(1);

    const faceplant = landWithRotation(Math.PI, 0);
    expect(faceplant.bailed).toBe(true);
    expect(faceplant.trickBail).toBe(true);
    expect(faceplant.trickLabel).toBeNull();
    expect(faceplant.trickCount).toBe(0);
  });

  it('bails out on extreme vertical impact onto flat ground when uncrouched', () => {
    const ctrl = new GoatController(makeSyntheticCourse({ slopeDeg: 0 }));
    ctrl.resetTo(new THREE.Vector3(0, 2.2, 0), new THREE.Vector3(0, 0, -1));
    ctrl.velocity.set(0, -42, 0);
    ctrl.airTime = 1.0;

    const landings: LandingEvent[] = [];
    stepN(ctrl, 30, makeInput(), { onLand: (e) => landings.push(e) });

    expect(landings[0]?.bailed).toBe(true);
    expect(landings[0]?.trickBail).toBe(false);
    expect(ctrl.bailedOut).toBe(true);
  });

  it('handles bleat types (apex-air, herd-taunt, normal) with cooldown enforcement', () => {
    const ctrl = new GoatController(makeSyntheticCourse());
    ctrl.grounded = false;
    ctrl.airTime = 0.3;

    expect(ctrl.triggerBleat(0)).toBe('apex-air');
    expect(ctrl.velocity.length()).toBeGreaterThan(4);
    expect(ctrl.bleatAnim).toBe(1);

    // Cooldown prevents spamming boosts
    expect(ctrl.triggerBleat(2)).toBe('normal');

    // Once cooldown expires on ground near herd, triggers herd-taunt
    ctrl.grounded = true;
    ctrl.apexBleatCooldown = 0;
    expect(ctrl.triggerBleat(2)).toBe('herd-taunt');

    ctrl.apexBleatCooldown = 0;
    expect(ctrl.triggerBleat(0)).toBe('normal');
  });

  it('applies herd ram boost vs shoulder bump and respects hazard wipeout / finish lockout', () => {
    const ctrl = new GoatController(makeSyntheticCourse());
    stepN(ctrl, 25, makeInput());

    ctrl.applyHerdBump(new THREE.Vector3(1, 0, 0), true);
    expect(ctrl.velocity.z).toBeLessThan(-4);
    expect(ctrl.pumpBoostFlash).toBeGreaterThanOrEqual(0.85);

    const prevX = ctrl.position.x;
    ctrl.applyHerdBump(new THREE.Vector3(1, 0, 0), false);
    expect(ctrl.position.x).toBeGreaterThan(prevX);
    expect(ctrl.velocity.x).toBeGreaterThan(2);

    // Enter finish state: ignores drive/jump and blocks hazard wipeout
    ctrl.enterFinishState();
    ctrl.triggerHazardWipeout(new THREE.Vector3(1, 0, 0));
    expect(ctrl.bailedOut).toBe(false);

    const speedBefore = ctrl.velocity.length();
    stepN(ctrl, 90, makeInput({ throttle: 1, jumpJustPressed: true }));
    expect(ctrl.velocity.length()).toBeLessThan(speedBefore);

    // Outside finish state, hazard triggers bailout with knockback
    ctrl.resetTo(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, -1));
    ctrl.triggerHazardWipeout(new THREE.Vector3(1, 0, 0));
    expect(ctrl.bailedOut).toBe(true);
    expect(ctrl.outOfBounds).toBe(false);
    expect(ctrl.velocity.y).toBeGreaterThan(8);
  });

  it('fires onOutOfBounds when plummeting more than 22m below the course', () => {
    const ctrl = new GoatController(makeSyntheticCourse({ sampleY: 100 }));
    ctrl.resetTo(new THREE.Vector3(0, 70, 0), new THREE.Vector3(0, 0, -1));

    const onOutOfBounds = vi.fn();
    stepN(ctrl, 6, makeInput(), { onOutOfBounds });

    expect(onOutOfBounds).toHaveBeenCalledTimes(1);
    expect(ctrl.bailedOut).toBe(true);
    expect(ctrl.outOfBounds).toBe(true);
  });

  it('interpolates prev and current transforms in getInterpolatedSnapshot', () => {
    const ctrl = new GoatController(makeSyntheticCourse());
    ctrl.prevPosition.set(0, 0, 0);
    ctrl.position.set(10, 4, -20);
    ctrl.prevForward.set(0, 0, -1);
    ctrl.forward.set(1, 0, 0);
    ctrl.prevUp.set(0, 1, 0);
    ctrl.up.set(0, 1, 0);

    const snap = createEmptySnapshot();
    ctrl.getInterpolatedSnapshot(0.5, snap);
    expect(snap.position.x).toBeCloseTo(5);
    expect(snap.position.y).toBeCloseTo(2);
    expect(snap.position.z).toBeCloseTo(-10);
    expect(snap.forward.length()).toBeCloseTo(1);
    expect(snap.forward.x).toBeCloseTo(Math.SQRT1_2, 4);
    expect(snap.forward.z).toBeCloseTo(-Math.SQRT1_2, 4);
  });

  it('resets airTime on micro-hop landings so small bumps do not accumulate into air tricks', () => {
    const ctrl = new GoatController(makeSyntheticCourse());
    stepN(ctrl, 20, makeInput());
    expect(ctrl.grounded).toBe(true);

    // Simulate a brief 0.05s micro-hop landing (<= 0.1s)
    ctrl.grounded = false;
    ctrl.airTime = 0.05;
    ctrl.position.y = 0.88;
    ctrl.velocity.set(0, -1.5, -5);
    stepN(ctrl, 4, makeInput());
    expect(ctrl.grounded).toBe(true);
    expect(ctrl.airTime).toBe(0);
  });

  it('keeps bailed-out goat ungrounded, integrates tumble rotation, and avoids double-firing OOB on landing bailout', () => {
    // 1. Hazard wipeout integrates flipAngle/spinAngle and never re-grounds during bailout
    const ctrl = new GoatController(makeSyntheticCourse());
    stepN(ctrl, 20, makeInput());
    ctrl.triggerHazardWipeout(new THREE.Vector3(1, 0, 0));
    stepN(ctrl, 45, makeInput());
    expect(ctrl.bailedOut).toBe(true);
    expect(ctrl.grounded).toBe(false);
    expect(ctrl.wallRunning).toBe(false);
    expect(Math.abs(ctrl.flipAngle) + Math.abs(ctrl.spinAngle)).toBeGreaterThan(0.5);

    // 2. Landing bailout near a deep drop must not fall through to onOutOfBounds on the same tick
    const dropCtrl = new GoatController(makeSyntheticCourse({ slopeDeg: 0, sampleY: 100 }));
    dropCtrl.resetTo(new THREE.Vector3(0, 1.0, 0), new THREE.Vector3(0, 0, -1));
    dropCtrl.velocity.set(0, -42, 0);
    dropCtrl.airTime = 1.0;
    const onLand = vi.fn();
    const onOutOfBounds = vi.fn();
    // Run 6 ticks so exposureTick hits % 6 === 0 right around landing
    stepN(dropCtrl, 10, makeInput(), { onLand, onOutOfBounds });
    expect(onLand).toHaveBeenCalled();
    expect(dropCtrl.bailedOut).toBe(true);
    expect(dropCtrl.outOfBounds).toBe(false);
    expect(onOutOfBounds).not.toHaveBeenCalled();
  });

  it('clears exposureHeight, surface, and recent crouch state in resetTo(), blocks bleats while bailed/finished, and triggers headbutt lunge', () => {
    const ctrl = new GoatController(makeSyntheticCourse({ surface: SurfaceType.Snow }));
    stepN(ctrl, 20, makeInput({ crouchHeld: true }));
    ctrl.exposureHeight = 140;
    expect(ctrl.surface).toBe(SurfaceType.Snow);

    ctrl.resetTo(new THREE.Vector3(0, 2, 0), new THREE.Vector3(0, 0, -1));
    expect(ctrl.exposureHeight).toBe(0);
    expect(ctrl.surface).toBe(SurfaceType.Turf);

    // Headbutt lunge fires callback and adds forward velocity with cooldown
    const onHeadbuttStart = vi.fn();
    stepN(ctrl, 60, makeInput());
    expect(ctrl.grounded).toBe(true);
    const fwdBefore = ctrl.velocity.dot(ctrl.forward);
    ctrl.step(FIXED_DT, makeInput({ headbuttJustPressed: true }), { onHeadbuttStart });
    expect(onHeadbuttStart).toHaveBeenCalledTimes(1);
    expect(ctrl.isHeadbutting()).toBe(true);
    expect(ctrl.velocity.dot(ctrl.forward)).toBeGreaterThan(fwdBefore + 4.0);
    // Cooldown prevents immediate re-trigger
    ctrl.step(FIXED_DT, makeInput({ headbuttJustPressed: true }), { onHeadbuttStart });
    expect(onHeadbuttStart).toHaveBeenCalledTimes(1);

    // Bleat is ignored while bailed out or in finished mode
    ctrl.grounded = false;
    ctrl.airTime = 0.5;
    ctrl.enterFinishState();
    expect(ctrl.triggerBleat(3)).toBe('normal');
    ctrl.resetTo(new THREE.Vector3(0, 2, 0), new THREE.Vector3(0, 0, -1));
    ctrl.triggerHazardWipeout(new THREE.Vector3(1, 0, 0));
    ctrl.airTime = 0.5;
    expect(ctrl.triggerBleat(3)).toBe('normal');
  });

  it('clears pumpReady during wall-running and does not over-depenetrate across floor triangle seams', () => {
    const wallCtrl = new GoatController(makeSyntheticCourse({ wallAtX: -2 }));
    wallCtrl.resetTo(new THREE.Vector3(-1.45, 15, -20), new THREE.Vector3(0, 0, -1));
    wallCtrl.velocity.set(-3, 0, -18);
    wallCtrl.pumpReady = true;
    stepN(wallCtrl, 6, makeInput({ throttle: 1 }));
    expect(wallCtrl.wallRunning).toBe(true);
    expect(wallCtrl.pumpReady).toBe(false);

    // Sitting right on a shared diagonal seam (x = 0, z = 0 of PlaneGeometry 4x8) must rest cleanly at y = bodyRadius + capsuleHalfHeight (~0.84)
    const seamCtrl = new GoatController(makeSyntheticCourse({ slopeDeg: 0 }));
    seamCtrl.resetTo(new THREE.Vector3(0, 0.72, 0), new THREE.Vector3(0, 0, -1));
    seamCtrl.velocity.set(0, -1, 0);
    seamCtrl.step(FIXED_DT, makeInput());
    expect(seamCtrl.position.y).toBeCloseTo(0.84, 1);
    expect(seamCtrl.position.y).toBeLessThan(0.95);
  });

  it('ramps spin/flip acceleration organically, conserves momentum on tuck, fires whooshes, winds out smoothly on landing, and interpolates snapshots', () => {
    const snap = createEmptySnapshot();

    // 1. Ease-in acceleration curve, whoosh events, and 360 completion within ~0.8s uncrouched
    const ctrl = new GoatController(makeSyntheticCourse());
    ctrl.resetTo(new THREE.Vector3(0, 80, 0), new THREE.Vector3(0, 0, -1));
    ctrl.airTime = 0.2;
    const whooshes: TrickWhooshEvent[] = [];

    stepN(ctrl, 10, makeInput({ airSpin: -1 }), { onTrickWhoosh: (e) => whooshes.push(e) });
    ctrl.getInterpolatedSnapshot(1, snap);
    const earlyVel = snap.spinVel;
    expect(earlyVel).toBeGreaterThan(0.3);
    expect(earlyVel).toBeLessThan(2.5);

    stepN(ctrl, 86, makeInput({ airSpin: -1 }), { onTrickWhoosh: (e) => whooshes.push(e) });
    ctrl.getInterpolatedSnapshot(1, snap);
    const peakVel = snap.spinVel;
    expect(peakVel).toBeGreaterThan(earlyVel * 4);
    expect(Math.abs(ctrl.spinAngle) + 1.05).toBeGreaterThanOrEqual(Math.PI * 2);
    expect(whooshes.some((w) => w.axis === 'spin' && w.halfTurns >= 1)).toBe(true);

    // 2. Conservation of angular momentum: tucking mid-spin boosts spinVel even while coasting, and untucking slows it
    const beforeTuckVel = snap.spinVel;
    stepN(ctrl, 10, makeInput({ airSpin: 0, crouchHeld: true }));
    ctrl.getInterpolatedSnapshot(1, snap);
    const tuckedVel = snap.spinVel;
    expect(tuckedVel).toBeGreaterThan(beforeTuckVel);

    stepN(ctrl, 10, makeInput({ airSpin: 0, crouchHeld: false }));
    ctrl.getInterpolatedSnapshot(1, snap);
    expect(snap.spinVel).toBeLessThan(tuckedVel * 0.8);

    // 3. Takeoff pre-spin gives immediate angular velocity when jumping while holding airSpin
    const jumpCtrl = new GoatController(makeSyntheticCourse());
    stepN(jumpCtrl, 20, makeInput());
    expect(jumpCtrl.grounded).toBe(true);
    jumpCtrl.step(FIXED_DT, makeInput({ jumpJustPressed: true, airSpin: 1 }));
    jumpCtrl.getInterpolatedSnapshot(1, snap);
    expect(jumpCtrl.grounded).toBe(false);
    expect(snap.spinVel).toBeLessThan(-1.0);

    // 4. Damped spring coast & smooth landing wind-out (plus snapshot interpolation)
    const landCtrl = new GoatController(makeSyntheticCourse({ slopeDeg: 20 }));
    landCtrl.resetTo(new THREE.Vector3(0, 6.0, 0), new THREE.Vector3(0, 0, -1));
    landCtrl.velocity.set(0, -1, -10);
    landCtrl.airTime = 0.4;
    landCtrl.spinAngle = Math.PI * 2 - 0.5;
    stepN(landCtrl, 36, makeInput());
    expect(landCtrl.grounded).toBe(false);
    // Spring assist should pull closer to 2*PI without snapping
    expect(Math.abs(Math.PI * 2 - landCtrl.spinAngle)).toBeLessThan(0.35);

    // Force a clean landing with residual spin (~0.5 rad) and verify gradual grounded wind-out
    const windCtrl = new GoatController(makeSyntheticCourse({ slopeDeg: 20 }));
    windCtrl.resetTo(new THREE.Vector3(0, 2.0, 0), new THREE.Vector3(0, 0, -1));
    windCtrl.velocity.set(0, -15, -10);
    windCtrl.airTime = 0.5;
    windCtrl.spinAngle = Math.PI * 2 + 0.5;
    windCtrl.flipAngle = 0.35;

    let landed = false;
    for (let i = 0; i < 30; i++) {
      windCtrl.step(FIXED_DT, makeInput(), {
        onLand: () => {
          landed = true;
        },
      });
      if (landed) break;
    }
    expect(landed).toBe(true);
    windCtrl.getInterpolatedSnapshot(1, snap);
    const initialResidual = snap.landSpinOffset;
    expect(Math.abs(initialResidual)).toBeGreaterThan(0.2);
    expect(Math.abs(snap.landFlipOffset)).toBeGreaterThan(0.15);

    // Snapshot interpolation midpoint between prevLandSpinOffset and landSpinOffset
    windCtrl.step(FIXED_DT, makeInput());
    const snapMid = createEmptySnapshot();
    const snapEnd = createEmptySnapshot();
    windCtrl.getInterpolatedSnapshot(0.5, snapMid);
    windCtrl.getInterpolatedSnapshot(1.0, snapEnd);
    expect(Math.abs(snapMid.landSpinOffset - snapEnd.landSpinOffset)).toBeGreaterThan(1e-4);

    // Over grounded steps, residual wind-out settles cleanly toward 0
    stepN(windCtrl, 60, makeInput());
    windCtrl.getInterpolatedSnapshot(1, snap);
    expect(Math.abs(snap.landSpinOffset)).toBeLessThan(0.05);
    expect(Math.abs(snap.landFlipOffset)).toBeLessThan(0.05);

    // 5. Snapshot interpolation for airborne spinAngle & flipAngle
    const interpCtrl = new GoatController(makeSyntheticCourse());
    interpCtrl.resetTo(new THREE.Vector3(0, 60, 0), new THREE.Vector3(0, 0, -1));
    interpCtrl.airTime = 0.5;
    interpCtrl.spinAngle = 1.0;
    interpCtrl.flipAngle = 0.6;
    interpCtrl.step(FIXED_DT, makeInput({ airSpin: -1, airPitch: 1 }));
    interpCtrl.getInterpolatedSnapshot(0.5, snapMid);
    interpCtrl.getInterpolatedSnapshot(1.0, snapEnd);
    expect(snapMid.spinAngle).toBeGreaterThan(1.0);
    expect(snapMid.spinAngle).toBeLessThan(snapEnd.spinAngle);
    expect(snapMid.flipAngle).toBeGreaterThan(0.6);
    expect(snapMid.flipAngle).toBeLessThan(snapEnd.flipAngle);
  });

  it('latches directional side-swipes past steer threshold, applies lateral impulses, and clears on resetTo', () => {
    const ctrl = new GoatController(makeSyntheticCourse());
    stepN(ctrl, 30, makeInput());
    expect(ctrl.grounded).toBe(true);

    // Sub-threshold steer (|0.2| <= 0.35) triggers classic forward ram (side = 0)
    const sides: Array<-1 | 0 | 1> = [];
    ctrl.step(FIXED_DT, makeInput({ steer: 0.2, headbuttJustPressed: true }), {
      onHeadbuttStart: (side) => sides.push(side),
    });
    expect(sides).toEqual([0]);
    expect(ctrl.headbuttSide).toBe(0);
    expect(ctrl.headbuttTimer).toBeCloseTo(0.28, 3);
    expect(ctrl.headbuttCooldown).toBeCloseTo(0.55, 3);

    // Expire forward ram cooldown and trigger left lateral swipe (steer = -0.8)
    stepN(ctrl, 70, makeInput());
    expect(ctrl.headbuttCooldown).toBe(0);
    expect(ctrl.headbuttSide).toBe(0);

    const vxBeforeLeft = ctrl.velocity.x;
    const vzBeforeLeft = ctrl.velocity.z;
    ctrl.step(FIXED_DT, makeInput({ steer: -0.8, headbuttJustPressed: true }), {
      onHeadbuttStart: (side) => sides.push(side),
    });
    expect(sides).toEqual([0, -1]);
    expect(ctrl.headbuttSide).toBe(-1);
    expect(ctrl.headbuttTimer).toBeCloseTo(0.26, 3);
    expect(ctrl.headbuttCooldown).toBeCloseTo(0.48, 3);
    // Forward is -Z, so right is +X; left swipe pushes along -X and forward along -Z
    expect(ctrl.velocity.x).toBeLessThan(vxBeforeLeft - 3.0);
    expect(ctrl.velocity.z).toBeLessThan(vzBeforeLeft - 1.5);

    // Releasing steer immediately must NOT cancel the latched swipe mid-swing
    stepN(ctrl, 6, makeInput({ steer: 0 }));
    expect(ctrl.headbuttSide).toBe(-1);
    const snap = createEmptySnapshot();
    ctrl.getInterpolatedSnapshot(1, snap);
    expect(snap.headbuttSide).toBe(-1);
    expect(snap.headbuttSideAnim).toBeLessThan(-0.3);

    // Shorter 0.48s side-swipe cooldown allows right swipe while airborne
    stepN(ctrl, 58, makeInput());
    ctrl.grounded = false;
    ctrl.position.y = 20;
    const vxBeforeAirRight = ctrl.velocity.x;
    ctrl.step(FIXED_DT, makeInput({ steer: 0.7, headbuttJustPressed: true }), {
      onHeadbuttStart: (side) => sides.push(side),
    });
    expect(sides).toEqual([0, -1, 1]);
    expect(ctrl.headbuttSide).toBe(1);
    expect(ctrl.velocity.x).toBeGreaterThan(vxBeforeAirRight + 2.0);

    // resetTo clears headbuttSide and headbuttSideAnim
    ctrl.resetTo(new THREE.Vector3(0, 2, 0), new THREE.Vector3(0, 0, -1));
    expect(ctrl.headbuttSide).toBe(0);
    expect(ctrl.headbuttSideAnim).toBe(0);
  });
});
