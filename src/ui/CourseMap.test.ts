// @vitest-environment happy-dom
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlpineCourse } from '../world/AlpineCourse';
import { CourseMap } from './CourseMap';

function makeMockCtx(overrides?: Record<string, unknown>) {
  return {
    scale: vi.fn(),
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    arc: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    fillText: vi.fn(),
    setLineDash: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    ...overrides,
  } as unknown as CanvasRenderingContext2D;
}

describe('CourseMap', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.body.innerHTML = `
      <div id="course-map-card"></div>
      <button id="map-toggle-pill"></button>
      <canvas id="minimap-canvas"></canvas>
      <canvas id="elev-canvas"></canvas>
      <canvas id="mobile-elev-canvas"></canvas>
    `;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => makeMockCtx());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('draws the mobile elevation strip on wide tablets with coarse pointer and skips PB lookup when desktop map is hidden', () => {
    const course = new AlpineCourse(new THREE.Scene(), { createRockTexture: () => null });
    const findSpy = vi.spyOn(course, 'findNearestSample');

    // Simulate desktop (wide, fine pointer) with map hidden -> must NOT run findNearestSample(pbPos)
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: false,
        media: '',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    const desktopMap = new CourseMap(course, false);
    desktopMap.setVisible(false);
    desktopMap.update(
      0.05,
      course.startPosition,
      course.startForward,
      0.1,
      [],
      new THREE.Vector3(0, 500, -100),
    );
    expect(findSpy).not.toHaveBeenCalled();

    // Simulate iPad (innerWidth = 1024 > 820, pointer: coarse matches compact media query!)
    Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true });
    vi.stubGlobal(
      'matchMedia',
      vi.fn((q: string) => ({
        matches: q.includes('pointer: coarse'),
        media: q,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    const drawImage = vi.fn();
    const mobileCtx = makeMockCtx({ drawImage });
    const mobileCanvas = document.getElementById('mobile-elev-canvas') as HTMLCanvasElement;
    vi.spyOn(mobileCanvas, 'getContext').mockReturnValue(mobileCtx);

    const tabletMap = new CourseMap(course, true);
    tabletMap.update(
      0.05,
      course.startPosition,
      course.startForward,
      0.1,
      [],
      new THREE.Vector3(0, 500, -100),
    );
    expect(drawImage).toHaveBeenCalled();
  });
});
