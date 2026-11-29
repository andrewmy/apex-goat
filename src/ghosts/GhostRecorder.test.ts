import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptySnapshot, GoatPhysicsSnapshot, SurfaceType } from '../types';
import { GhostRecorder } from './GhostRecorder';

function installMemoryStorage(): Map<string, string> {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (idx: number) => Array.from(store.keys())[idx] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  } satisfies Storage);
  return store;
}

function makeSnapshot(overrides: Partial<GoatPhysicsSnapshot> = {}): GoatPhysicsSnapshot {
  return {
    ...createEmptySnapshot(),
    position: new THREE.Vector3(1.2345, 2.3456, -3.4567),
    velocity: new THREE.Vector3(0, 0, -10),
    forward: new THREE.Vector3(0.1234, 0.2345, -0.9643),
    up: new THREE.Vector3(0.0111, 0.9999, 0.0022),
    speed: 10,
    grounded: true,
    crouchAmount: 0.4567,
    surface: SurfaceType.Granite,
    gaitPhase: Math.PI,
    ...overrides,
  };
}

describe('GhostRecorder', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    installMemoryStorage();
  });

  it('throttles recordings to 30 Hz and rounds stored sample fields', () => {
    const recorder = new GhostRecorder();
    const snap = makeSnapshot();

    recorder.record(0.0, snap);
    recorder.record(0.01, snap); // skipped (< 1/30s)
    recorder.record(0.03, snap); // still skipped (< 0.0333s)
    recorder.record(0.04, makeSnapshot({ grounded: false, position: new THREE.Vector3(5, 6, 7) }));

    const saved = recorder.finishRun(29.5, [10.1, 29.5]);
    expect(saved).toBe(true);
    expect(recorder.personalBest?.samples).toHaveLength(2);
    expect(recorder.personalBest?.samples[0]).toEqual({
      t: 0,
      px: 1.23,
      py: 2.35,
      pz: -3.46,
      fx: 0.123,
      fy: 0.235,
      fz: -0.964,
      ux: 0.011,
      uy: 1,
      uz: 0.002,
      grounded: true,
      gait: 3.14,
    });
    expect(recorder.personalBest?.samples[1]?.grounded).toBe(false);
  });

  it('clones samples on finishRun, rejects invalid totalTime, caps sample length, and validates corrupted storage payloads', () => {
    const store = installMemoryStorage();
    const recorder = new GhostRecorder();
    for (let i = 0; i < 6; i++) {
      recorder.record(i * 0.05, makeSnapshot());
    }
    expect(recorder.finishRun(0, [0])).toBe(false);
    expect(recorder.finishRun(Number.NaN, [10])).toBe(false);
    expect(recorder.finishRun(28.0, [28.0])).toBe(true);
    const savedLen = recorder.personalBest!.samples.length;

    // Recording more samples after finishRun must not mutate personalBest.samples
    recorder.record(10.0, makeSnapshot());
    expect(recorder.personalBest!.samples.length).toBe(savedLen);

    // Corrupted payloads: invalid totalTime, non-array splits, null/NaN samples
    const goodSamples = Array.from({ length: 6 }, (_, i) => ({
      t: i * 0.1,
      px: 0,
      py: 0,
      pz: -i,
      fx: 0,
      fy: 0,
      fz: -1,
      ux: 0,
      uy: 1,
      uz: 0,
      grounded: true,
      gait: 0,
    }));

    store.set(
      'apex-goat-pb-v1',
      JSON.stringify({ totalTime: -5, splits: [10], samples: goodSamples }),
    );
    expect(new GhostRecorder().personalBest).toBeNull();

    store.set(
      'apex-goat-pb-v1',
      JSON.stringify({ totalTime: 30, splits: 'bad', samples: goodSamples }),
    );
    expect(new GhostRecorder().personalBest).toBeNull();

    store.set(
      'apex-goat-pb-v1',
      JSON.stringify({ totalTime: 30, splits: [30], samples: [null, ...goodSamples] }),
    );
    expect(new GhostRecorder().personalBest).toBeNull();

    // Sample cap prevents unbounded memory/storage growth on idle runs
    const longRec = new GhostRecorder();
    for (let i = 0; i < 10_000; i++) {
      longRec.record(i * 0.05, makeSnapshot());
    }
    longRec.finishRun(500, [500]);
    expect(longRec.personalBest!.samples.length).toBeLessThanOrEqual(4500);
  });

  it('only replaces Personal Best on strictly faster runs and clones splits', () => {
    const store = installMemoryStorage();
    const recorder = new GhostRecorder();
    const splits = [10, 20, 35];

    for (let i = 0; i < 8; i++) {
      recorder.record(i * 0.05, makeSnapshot());
    }
    expect(recorder.finishRun(35.0, splits)).toBe(true);
    splits.push(999);
    expect(recorder.personalBest?.splits).toEqual([10, 20, 35]);

    // Slower or equal runs do not replace PB
    recorder.reset();
    recorder.record(0, makeSnapshot());
    expect(recorder.finishRun(35.0, [10, 20, 35])).toBe(false);
    expect(recorder.finishRun(36.2, [11, 21, 36.2])).toBe(false);
    expect(recorder.personalBest?.totalTime).toBe(35.0);

    // Faster run replaces PB and writes to storage
    recorder.reset();
    for (let i = 0; i < 7; i++) {
      recorder.record(i * 0.05, makeSnapshot());
    }
    expect(recorder.finishRun(31.4, [9, 18, 31.4])).toBe(true);
    expect(recorder.personalBest?.totalTime).toBe(31.4);
    expect(store.has('apex-goat-pb-v1')).toBe(true);
  });

  it('loads PB from primary key, falls back to legacy key, and rejects short/corrupt data', () => {
    const store = installMemoryStorage();
    const validSamples = Array.from({ length: 6 }, (_, i) => ({
      t: i * 0.05,
      px: 0,
      py: 0,
      pz: -i,
      fx: 0,
      fy: 0,
      fz: -1,
      ux: 0,
      uy: 1,
      uz: 0,
      crouch: 0,
      grounded: true,
      gait: i,
    }));

    // Legacy key migration
    store.set(
      'goat-racer-pb-v1',
      JSON.stringify({
        name: 'LEGACY',
        totalTime: 40.2,
        splits: [40.2],
        samples: validSamples,
      }),
    );
    expect(new GhostRecorder().personalBest?.totalTime).toBe(40.2);

    // Primary key takes precedence over legacy key
    store.set(
      'apex-goat-pb-v1',
      JSON.stringify({
        name: 'PRIMARY',
        totalTime: 33.1,
        splits: [33.1],
        samples: validSamples,
      }),
    );
    expect(new GhostRecorder().personalBest?.totalTime).toBe(33.1);

    // Too few samples (<= 5) is ignored
    store.set(
      'apex-goat-pb-v1',
      JSON.stringify({
        name: 'SHORT',
        totalTime: 12.0,
        splits: [12.0],
        samples: validSamples.slice(0, 5),
      }),
    );
    expect(new GhostRecorder().personalBest).toBeNull();

    // Corrupted JSON is ignored safely
    store.set('apex-goat-pb-v1', '{broken-json');
    expect(new GhostRecorder().personalBest).toBeNull();
  });

  it('handles localStorage quota/access errors gracefully', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota exceeded');
      },
    });
    const recorder = new GhostRecorder();
    expect(recorder.personalBest).toBeNull();
    recorder.record(0, makeSnapshot());
    expect(recorder.finishRun(30.0, [30.0])).toBe(true);
    expect(recorder.personalBest?.totalTime).toBe(30.0);
  });
});
