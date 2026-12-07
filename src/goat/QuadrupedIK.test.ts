import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { describe, expect, it, vi } from 'vitest';
import { createEmptySnapshot, GoatPhysicsSnapshot, SurfaceType } from '../types';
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
    ...createEmptySnapshot(),
    position: new THREE.Vector3(0, 0.84, 0),
    velocity: new THREE.Vector3(0, 0, -15),
    speed: 15,
    grounded: true,
    surface: SurfaceType.Scree,
    wallNormal: new THREE.Vector3(1, 0, 0),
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

  it('handles collinear forward/up without NaN, tracks floor height with solved legs, and responds to wall-run/headbutt/bleat/rig toggles', () => {
    const rig = new GoatRig();
    const ik = new QuadrupedIK(rig, makeFlatFloorCourse());

    // Collinear forward and up (e.g. vertical dive) must produce valid unit quaternion (no NaN)
    ik.update(
      1 / 60,
      makeSnapshot({
        forward: new THREE.Vector3(0, 1, 0),
        up: new THREE.Vector3(0, 1, 0),
        grounded: false,
      }),
    );
    expect(Number.isFinite(rig.root.quaternion.x)).toBe(true);
    expect(rig.root.quaternion.length()).toBeCloseTo(1, 4);
    assertAllJointRotationsFinite(rig);

    // Standing on flat y=0 floor: planted legs should bend non-trivially to reach the ground
    ik.update(1 / 60, makeSnapshot({ speed: 0, gaitPhase: 0.75, crouchAmount: 0.5 }));
    const bentLegs = rig.legs.filter((l) => Math.abs(l.lower.rotation.x) > 0.05);
    expect(bentLegs.length).toBeGreaterThanOrEqual(2);

    // Wall-running + headbutt + bleat poses stay finite and apply expected lean/neck lunge
    ik.update(
      1 / 60,
      makeSnapshot({
        grounded: false,
        wallRunning: true,
        wallSide: -1,
        headbuttAnim: 0.8,
        bleatAnim: 0.4,
      }),
    );
    expect(rig.bodyPivot.rotation.z).toBeGreaterThan(0.2);
    expect(rig.neckPivot.position.z).toBeLessThan(-0.5);
    assertAllJointRotationsFinite(rig);

    // GoatRig coat & first-person visibility helpers
    rig.setCoatColors(0x112233, 0x445566);
    rig.setFirstPersonMode(true);
    expect(rig.goproMount.visible).toBe(false);
    rig.setFirstPersonMode(false);
    expect(rig.goproMount.visible).toBe(true);

    // Secondary spin motion: subtle cork bank, head/neck lead, tail whip, and grounded wind-out
    ik.update(
      1 / 60,
      makeSnapshot({
        grounded: false,
        spinAngle: 2.2,
        spinVel: 8.5,
        flipVel: 4.0,
      }),
    );
    expect(rig.bodyPivot.rotation.z).toBeGreaterThan(0.04);
    expect(rig.bodyPivot.rotation.z).toBeLessThan(0.15);
    expect(rig.neckPivot.rotation.y).toBeGreaterThan(0.02);
    expect(rig.neckPivot.rotation.y).toBeLessThan(0.1);
    expect(rig.headPivot.rotation.y).toBeGreaterThan(0);
    expect(rig.headPivot.rotation.y).toBeLessThan(0.1);
    expect(rig.tailPivot.rotation.y).toBeLessThan(-0.08);
    expect(rig.tailPivot.rotation.y).toBeGreaterThan(-0.25);
    assertAllJointRotationsFinite(rig);

    ik.update(
      1 / 60,
      makeSnapshot({
        grounded: true,
        landSpinOffset: 0.42,
        landFlipOffset: -0.18,
      }),
    );
    expect(rig.bodyPivot.rotation.y).toBeCloseTo(0.42, 4);
    assertAllJointRotationsFinite(rig);

    // Lateral Side-Swipe pose: whips neck laterally, leans shoulders, rolls head, braces strike-side hoof
    ik.update(
      1 / 60,
      makeSnapshot({
        grounded: true,
        speed: 20,
        headbuttAnim: 0.9,
        headbuttSide: 1,
        headbuttSideAnim: 0.9,
      }),
    );
    expect(rig.neckPivot.rotation.y).toBeLessThan(-0.5);
    expect(rig.bodyPivot.rotation.z).toBeLessThan(-0.2);
    expect(rig.headPivot.rotation.z).toBeGreaterThan(0.01);
    assertAllJointRotationsFinite(rig);
  });
});
