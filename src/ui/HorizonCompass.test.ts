// @vitest-environment happy-dom
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CheckpointDef } from '../types';
import { HorizonCompass } from './HorizonCompass';

function makeMockCtx(overrides?: Record<string, unknown>) {
  return {
    setTransform: vi.fn(),
    scale: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    fillText: vi.fn(),
    strokeText: vi.fn(),
    ...overrides,
  } as unknown as CanvasRenderingContext2D;
}

describe('HorizonCompass', () => {
  beforeEach(() => {
    document.body.innerHTML = `<canvas id="horizon-compass"></canvas>`;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('sizes backing store to compact dimensions on mobile and skips redundant redraws when heading/pos are unchanged', () => {
    const clearMock = vi.fn();
    const fillTextMock = vi.fn();
    const ctx = makeMockCtx({ clearRect: clearMock, fillText: fillTextMock });
    const canvas = document.getElementById('horizon-compass') as HTMLCanvasElement;
    vi.spyOn(canvas, 'getContext').mockReturnValue(ctx);
    vi.stubGlobal(
      'matchMedia',
      vi.fn((q: string) => ({
        matches: q.includes('max-width: 820px'),
        media: q,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );

    const compass = new HorizonCompass();
    expect(canvas.width).toBe(192);
    expect(canvas.height).toBe(24);

    const cam = new THREE.PerspectiveCamera(80, 1, 0.1, 1000);
    cam.lookAt(0, 0, -10);
    cam.updateMatrixWorld();

    const cp: CheckpointDef = {
      index: 0,
      name: 'RAZOR LEDGE',
      t: 0.2,
      position: new THREE.Vector3(100, 0, 10), // off-axis right -> triggers chevron
      forward: new THREE.Vector3(0, 0, -1),
      right: new THREE.Vector3(1, 0, 0),
      up: new THREE.Vector3(0, 1, 0),
      width: 14,
      isFinish: false,
    };

    const playerPos = new THREE.Vector3(0, 0, 0);
    compass.update(cam, playerPos, cp);
    expect(clearMock).toHaveBeenCalledTimes(1);
    expect(fillTextMock.mock.calls.some((args) => String(args[0]).includes('▶'))).toBe(true);

    // Same camera & player position -> dirty check skips redundant canvas redraw!
    compass.update(cam, playerPos, cp);
    expect(clearMock).toHaveBeenCalledTimes(1);
  });
});
