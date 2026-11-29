import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { describe, expect, it, vi } from 'vitest';
import { CourseSplineSample, GoatPhysicsSnapshot, InputState, SurfaceType } from '../types';
import { CourseCollision } from '../world/AlpineCourse';
import { GoatController, JumpEvent, LandingEvent } from './GoatController';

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
    ...overrides,
  };
}

function makeEmptySnapshot(): GoatPhysicsSnapshot {
  return {
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    forward: new THREE.Vector3(0, 0, -1),
    up: new THREE.Vector3(0, 1, 0),
    speed: 0,
    grounded: false,
    crouching: false,
    crouchAmount: 0,
    jumpCharge: 0,
    pumpBoostFlash: 0,
    pumpingNow: false,
    pumpReady: false,
    lastPumpGainKmh: 0,
    slopeDeg: 0,
    surface: SurfaceType.Turf,
    groundNormal: new THREE.Vector3(0, 1, 0),
    wallRunning: false,
    wallNormal: new THREE.Vector3(),
    wallSide: 0,
    steerAngle: 0,
    bailedOut: false,
    bailTimer: 0,
    outOfBounds: false,
    airTime: 0,
    gaitPhase: 0,
    headbuttAnim: 0,
    bleatAnim: 0,
    apexBleatReady: false,
    flipAngle: 0,
    spinAngle: 0,
    exposureHeight: 0,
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
        wallSide: -1,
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

    const snap = makeEmptySnapshot();
    ctrl.getInterpolatedSnapshot(0.5, snap);
    expect(snap.position.x).toBeCloseTo(5);
    expect(snap.position.y).toBeCloseTo(2);
    expect(snap.position.z).toBeCloseTo(-10);
    expect(snap.forward.length()).toBeCloseTo(1);
    expect(snap.forward.x).toBeCloseTo(Math.SQRT1_2, 4);
    expect(snap.forward.z).toBeCloseTo(-Math.SQRT1_2, 4);
  });
});
