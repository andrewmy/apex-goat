import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CheckpointDef } from '../types';
import { CheckpointManager } from './Checkpoints';

function makeCheckpoints(): CheckpointDef[] {
  return [
    {
      index: 0,
      name: 'RAZOR LEDGE',
      t: 0.3,
      position: new THREE.Vector3(0, 100, -100),
      forward: new THREE.Vector3(0, 0, -1),
      right: new THREE.Vector3(1, 0, 0),
      up: new THREE.Vector3(0, 1, 0),
      width: 16,
      isFinish: false,
    },
    {
      index: 1,
      name: 'VALLEY FINISH',
      t: 0.9,
      position: new THREE.Vector3(0, 0, -300),
      forward: new THREE.Vector3(0, 0, -1),
      right: new THREE.Vector3(1, 0, 0),
      up: new THREE.Vector3(0, 1, 0),
      width: 20,
      isFinish: true,
    },
  ];
}

describe('CheckpointManager', () => {
  it('only advances runTime while started and not finished', () => {
    const mgr = new CheckpointManager(makeCheckpoints());
    const farPos = new THREE.Vector3(0, 100, 0);

    mgr.update(1.5, farPos, null);
    expect(mgr.runTime).toBe(0);

    mgr.startRun();
    mgr.update(1.5, farPos, null);
    expect(mgr.runTime).toBeCloseTo(1.5);

    // Cross checkpoint 0 then finish checkpoint 1
    mgr.update(10.0, new THREE.Vector3(0, 100, -102), null);
    const finish = mgr.update(18.5, new THREE.Vector3(0, 0, -301), null);
    expect(finish?.isFinish).toBe(true);
    expect(mgr.runFinished).toBe(true);
    const finalTime = mgr.runTime;

    // Timer stops advancing after finish
    mgr.update(5.0, new THREE.Vector3(0, 0, -350), null);
    expect(mgr.runTime).toBe(finalTime);
  });

  it('enforces gate corridor bounds (forward, lateral, vertical) and sequential order', () => {
    const mgr = new CheckpointManager(makeCheckpoints());
    mgr.startRun();

    // Skipping directly to finish gate (cp 1) before cp 0 must not trigger
    expect(mgr.update(1.0, new THREE.Vector3(0, 0, -300), null)).toBeNull();
    expect(mgr.nextIndex).toBe(0);

    // Too far behind cp 0 (forwardDist = -2.0 < -1.2)
    expect(mgr.update(0.5, new THREE.Vector3(0, 100, -98), null)).toBeNull();

    // Too far past cp 0 (forwardDist = 15.0 > 14.0)
    expect(mgr.update(0.5, new THREE.Vector3(0, 100, -115), null)).toBeNull();

    // Too far laterally (width * 0.85 = 13.6; x = 14.0 fails)
    expect(mgr.update(0.5, new THREE.Vector3(14.0, 100, -101), null)).toBeNull();

    // Too far vertically (|dy| = 19.0 > 18.0)
    expect(mgr.update(0.5, new THREE.Vector3(0, 119, -101), null)).toBeNull();

    // Inside corridor triggers cp 0
    const split = mgr.update(0.5, new THREE.Vector3(13.0, 117, -101), [5.0, 35.0]);
    expect(split).not.toBeNull();
    expect(split?.checkpoint.name).toBe('RAZOR LEDGE');
    expect(split?.isFinish).toBe(false);
    expect(split?.medal).toBeNull();
    expect(split?.splitTime).toBeCloseTo(3.5);
    expect(split?.deltaVsPb).toBeCloseTo(-1.5);
    expect(mgr.nextIndex).toBe(1);
    expect(mgr.getLastCheckpoint()?.index).toBe(0);
    expect(mgr.currentSplits[0]).toBeCloseTo(3.5);
  });

  it.each([
    { finishTime: 32.0, expectedMedal: 'GOLD' },
    { finishTime: 32.01, expectedMedal: 'SILVER' },
    { finishTime: 38.0, expectedMedal: 'SILVER' },
    { finishTime: 38.01, expectedMedal: 'BRONZE' },
    { finishTime: 46.0, expectedMedal: 'BRONZE' },
    { finishTime: 46.01, expectedMedal: 'NONE' },
  ] as const)(
    'awards $expectedMedal medal for finish time $finishTime s',
    ({ finishTime, expectedMedal }) => {
      const mgr = new CheckpointManager(makeCheckpoints());
      mgr.startRun();
      mgr.update(10.0, new THREE.Vector3(0, 100, -100), null);
      const finishEvent = mgr.update(
        finishTime - 10.0,
        new THREE.Vector3(0, 0, -300),
        [11.0, 34.0],
      );

      expect(finishEvent?.isFinish).toBe(true);
      expect(finishEvent?.medal).toBe(expectedMedal);
      expect(finishEvent?.deltaVsPb).toBeCloseTo(finishTime - 34.0);
    },
  );

  it('resets all run progress cleanly', () => {
    const mgr = new CheckpointManager(makeCheckpoints());
    mgr.startRun();
    mgr.update(10.0, new THREE.Vector3(0, 100, -100), null);
    mgr.update(20.0, new THREE.Vector3(0, 0, -300), null);

    mgr.reset();
    expect(mgr.nextIndex).toBe(0);
    expect(mgr.runTime).toBe(0);
    expect(mgr.runStarted).toBe(false);
    expect(mgr.runFinished).toBe(false);
    expect(mgr.currentSplits).toEqual([]);
    expect(mgr.getLastCheckpoint()).toBeNull();
  });
});
