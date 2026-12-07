import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { describe, expect, it } from 'vitest';
import { createEmptySnapshot, SurfaceType } from '../types';
import { AlpineCourse } from '../world/AlpineCourse';
import { CarveTrails } from './CarveTrails';
import { PebbleParticles } from './PebbleParticles';

function makeFloorCourse(): AlpineCourse {
  const geo = new THREE.PlaneGeometry(100, 100, 2, 2);
  geo.rotateX(-Math.PI / 2);
  const bvh = new MeshBVH(geo, { targetLeafSize: 4 });
  return { bvh } as unknown as AlpineCourse;
}

describe('PebbleParticles & CarveTrails', () => {
  it('skips idle updates, wraps ring buffer cleanly, expires particles, and clears on reset()', () => {
    const scene = new THREE.Scene();
    const particles = new PebbleParticles(scene);
    const mesh = scene.children[0];
    if (!(mesh instanceof THREE.InstancedMesh)) throw new Error('expected InstancedMesh');
    const v0 = mesh.instanceMatrix.version;

    // Idle update must not re-upload GPU matrices
    particles.update(0.016);
    expect(mesh.instanceMatrix.version).toBe(v0);

    // Emit past capacity (320) to verify ring wraparound
    const origin = new THREE.Vector3(0, 2, 0);
    const bias = new THREE.Vector3(0, 0, -5);
    particles.emitBurst(origin, bias, SurfaceType.Scree, 340);
    particles.update(0.05);
    expect(mesh.instanceMatrix.version).toBeGreaterThan(v0);

    // Reset collapses all active particles and returns to idle O(1)
    particles.reset();
    const vAfterReset = mesh.instanceMatrix.version;
    particles.update(0.016);
    expect(mesh.instanceMatrix.version).toBe(vAfterReset);

    // Natural expiry returns to idle (and optional colorOverrideHex works cleanly)
    particles.emitBurst(origin, bias, SurfaceType.Snow, 8, 0xf4efe4);
    particles.update(2.0); // exceeds max life (1.0s)
    const vAfterExpiry = mesh.instanceMatrix.version;
    particles.update(0.016);
    expect(mesh.instanceMatrix.version).toBe(vAfterExpiry);
  });

  it('emits carve ribbons on Snow/Scree, breaks on teleport or breakRibbon(), and resets cleanly', () => {
    const scene = new THREE.Scene();
    const trails = new CarveTrails(scene, makeFloorCourse());
    const mesh = scene.children[0];
    if (!(mesh instanceof THREE.Mesh)) throw new Error('expected Mesh');
    const posAttr = mesh.geometry.attributes.position as THREE.BufferAttribute;
    const v0 = posAttr.version;

    const snap = createEmptySnapshot();
    snap.grounded = true;
    snap.speed = 18;
    snap.surface = SurfaceType.Snow;
    snap.position.set(0, 0.84, 0);

    // First sample establishes ribbon start; second step emits twin quads
    trails.update(0.05, snap);
    snap.position.set(0, 0.84, -1.2);
    trails.update(0.05, snap);
    const vAfterEmit = posAttr.version;
    expect(vAfterEmit).toBeGreaterThan(v0);

    // Teleport (> 4.2m) breaks ribbon instead of stretching across the world
    snap.position.set(0, 0.84, -20);
    trails.update(0.05, snap);
    expect(posAttr.version).toBe(vAfterEmit);

    // breakRibbon() + reset() clears active state
    trails.breakRibbon();
    trails.reset();
    const vAfterReset = posAttr.version;
    snap.grounded = false;
    trails.update(0.05, snap);
    expect(posAttr.version).toBe(vAfterReset);
  });
});
