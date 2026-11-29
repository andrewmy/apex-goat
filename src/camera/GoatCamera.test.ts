import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { describe, expect, it, vi } from 'vitest';
import { GoatRig } from '../goat/GoatRig';
import { createEmptySnapshot } from '../types';
import { AlpineCourse } from '../world/AlpineCourse';
import { GoatCamera } from './GoatCamera';

function makeWallCourse(wallZ: number, facingBackwards = false): AlpineCourse {
  const geo = new THREE.PlaneGeometry(40, 40, 1, 1);
  // Default PlaneGeometry faces +Z; rotateY(PI) faces -Z (backface when raycast from -Z toward +Z)
  if (facingBackwards) {
    geo.rotateY(Math.PI);
  }
  geo.translate(0, 10, wallZ);
  const bvh = new MeshBVH(geo, { targetLeafSize: 4 });
  return { bvh } as unknown as AlpineCourse;
}

describe('GoatCamera', () => {
  it('never places the chase camera behind a close rock wall (< 1.35m) or pushes deeper on backface hits', () => {
    const rig = new GoatRig();
    const snap = createEmptySnapshot();
    snap.position.set(0, 10, 0);
    snap.forward.set(0, 0, -1);

    // Wall sits right behind the goat at z = +0.9m (< 1.35m behind anchor at z = 0)
    const closeWall = makeWallCourse(0.9, false);
    const cam = new GoatCamera(16 / 9);
    cam.update(1 / 60, snap, rig, closeWall);
    expect(cam.camera.position.z).toBeLessThan(0.9);

    // Backface wall at z = +1.8m (face normal points -Z, wait: ray goes +Z so normal pointing +Z is backface!)
    const backfaceWall = makeWallCourse(1.8, false);
    const cam2 = new GoatCamera(16 / 9);
    cam2.update(1 / 60, snap, rig, backfaceWall);
    expect(cam2.camera.position.z).toBeLessThan(1.8);
  });

  it('initializes victoryOrbit cleanly on frame 1, toggles chase/gopro, handles vertical dives, and skips redundant projection updates', () => {
    const rig = new GoatRig();
    const cam = new GoatCamera(16 / 9);
    const snap = createEmptySnapshot();
    snap.position.set(50, 200, -400);
    snap.forward.set(0, 0, -1);

    cam.victoryOrbit = true;
    cam.update(1 / 60, snap, rig);
    // Must snap right onto orbit radius (~5.4m), not lerp from origin (0,0,0)!
    expect(cam.camera.position.distanceTo(snap.position)).toBeLessThan(10);

    cam.reset();
    expect(cam.toggleMode(rig)).toBe('gopro');
    expect(rig.goproMount.visible).toBe(false);

    // Straight-down dive where velocity ≈ -WORLD_UP must stay finite (no NaN)
    snap.velocity.set(0, -35, 0);
    snap.speed = 35;
    cam.update(1 / 60, snap, rig);
    expect(Number.isFinite(cam.camera.position.x)).toBe(true);
    expect(Number.isFinite(cam.camera.quaternion.x)).toBe(true);

    // Stationary steady-state should not call updateProjectionMatrix once FOV converges
    cam.setMode('chase', rig);
    snap.velocity.set(0, 0, 0);
    snap.speed = 0;
    for (let i = 0; i < 60; i++) cam.update(1 / 30, snap, rig);
    const spy = vi.spyOn(cam.camera, 'updateProjectionMatrix');
    cam.update(1 / 60, snap, rig);
    expect(spy).not.toHaveBeenCalled();
  });
});
