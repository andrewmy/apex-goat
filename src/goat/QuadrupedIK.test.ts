import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { describe, expect, it, vi } from 'vitest';
import { GoatPhysicsSnapshot, SurfaceType } from '../types';
import { CourseCollision } from '../world/AlpineCourse';
import { GoatRig } from './GoatRig';
import { HoofStepEvent, QuadrupedIK } from './QuadrupedIK';

function makeFlatFloorCourse(
  surface: SurfaceType = SurfaceType.Scree,
): Pick<CourseCollision, 'bvh' | 'getSurfaceForFace'> {
  const geo = new THREE.PlaneGeometry(100, 100, 2, 2);
  geo.rotateX(-Math.PI / 2);
  const bvh = new MeshBVH(geo, { targetLeafSize: 4 });
  return {
    bvh,
    getSurfaceForFace: () => surface,
  };
}

function makeSnapshot(overrides: Partial<GoatPhysicsSnapshot> = {}): GoatPhysicsSnapshot {
  return {
    position: new THREE.Vector3(0, 0.84, 0),
    velocity: new THREE.Vector3(0, 0, -15),
    forward: new THREE.Vector3(0, 0, -1),
    up: new THREE.Vector3(0, 1, 0),
    speed: 15,
    grounded: true,
    crouching: false,
    crouchAmount: 0,
    jumpCharge: 0,
    pumpBoostFlash: 0,
    pumpingNow: false,
    pumpReady: false,
    lastPumpGainKmh: 0,
    slopeDeg: 0,
    surface: SurfaceType.Scree,
    groundNormal: new THREE.Vector3(0, 1, 0),
    wallRunning: false,
    wallNormal: new THREE.Vector3(1, 0, 0),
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
    ...overrides,
  };
}

function assertAllJointRotationsFinite(rig: GoatRig): void {
  for (const leg of rig.legs) {
    expect(Number.isFinite(leg.upper.rotation.x)).toBe(true);
    expect(Number.isFinite(leg.upper.rotation.z)).toBe(true);
    expect(Number.isFinite(leg.lower.rotation.x)).toBe(true);
  }
  expect(Number.isFinite(rig.bodyPivot.rotation.x)).toBe(true);
  expect(Number.isFinite(rig.headPivot.rotation.x)).toBe(true);
}

describe('QuadrupedIK', () => {
  it('solves finite 2-bone leg rotations and emits HoofStepEvents across a gallop cycle', () => {
    const rig = new GoatRig();
    const ik = new QuadrupedIK(rig, makeFlatFloorCourse(SurfaceType.Scree));
    const steps: HoofStepEvent[] = [];

    // Advance gaitPhase through a full 0 -> 1.2 cycle while galloping at 18 m/s
    for (let i = 0; i < 30; i++) {
      ik.update(1 / 60, makeSnapshot({ gaitPhase: i * 0.04, speed: 18 }), (ev) => steps.push(ev));
      assertAllJointRotationsFinite(rig);
    }

    // All 4 legs should transition from swing to stance at least once
    expect(steps.length).toBeGreaterThanOrEqual(4);
    expect(steps.every((s) => s.surface === SurfaceType.Scree)).toBe(true);
    expect(steps.every((s) => s.intensity >= 0.25 && s.intensity <= 1.0)).toBe(true);
  });

  it('suppresses hoof step events when stationary or airborne, and keeps airborne/fallback IK finite', () => {
    const rig = new GoatRig();
    const ik = new QuadrupedIK(rig, makeFlatFloorCourse());
    const onStep = vi.fn();

    // Stationary on ground (speed <= 1.8)
    for (let i = 0; i < 25; i++) {
      ik.update(1 / 60, makeSnapshot({ gaitPhase: i * 0.05, speed: 0.5 }), onStep);
      assertAllJointRotationsFinite(rig);
    }
    expect(onStep).not.toHaveBeenCalled();

    // Airborne tucked dive with mid-air flip & spin
    ik.update(
      1 / 60,
      makeSnapshot({
        grounded: false,
        crouching: true,
        velocity: new THREE.Vector3(0, -18, -20),
        flipAngle: 2.1,
        spinAngle: 1.5,
      }),
      onStep,
    );
    expect(onStep).not.toHaveBeenCalled();
    assertAllJointRotationsFinite(rig);
    expect(rig.bodyPivot.rotation.y).toBeCloseTo(1.5, 4);

    // High above ground (raycast misses -> ledge-edge fallback branch)
    ik.update(
      1 / 60,
      makeSnapshot({
        position: new THREE.Vector3(0, 50, 0),
        grounded: true,
        speed: 20,
      }),
      onStep,
    );
    assertAllJointRotationsFinite(rig);
  });
});
