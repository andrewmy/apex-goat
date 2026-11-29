// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScreenshotCapture } from './ScreenshotCapture';

function makeMockCtx() {
  return {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    fillRect: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn(() => ({ width: 50 })),
    beginPath: vi.fn(),
    arc: vi.fn(),
    arcTo: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    roundRect: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
  } as unknown as CanvasRenderingContext2D;
}

describe('ScreenshotCapture', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = `<div id="shutter-flash"></div>`;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => makeMockCtx());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('guards against concurrent toBlob overwrite races, handles null blobs, and keeps object URLs alive >= 30s', async () => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const revokeSpy = vi.fn();
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-snap');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revokeSpy);

    let pendingCb: BlobCallback | null = null;
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => {
      pendingCb = cb;
    });

    const capture = new ScreenshotCapture();
    const webgl = document.createElement('canvas');
    webgl.width = 1280;
    webgl.height = 720;

    expect(capture.canCapture()).toBe(true);
    const firstPromise = capture.capture(webgl);
    // Even after cooldown elapses, canCapture() MUST stay false while toBlob is still in flight!
    now = 5000;
    expect(capture.canCapture()).toBe(false);

    // Finish encoding first blob
    pendingCb!(new Blob(['png'], { type: 'image/png' }));
    const res = await firstPromise;
    expect(res.savedToFile).toBe(true);
    expect(res.filename).toMatch(/^apex-goat-\d{8}-\d{6}\.png$/);
    expect(capture.canCapture()).toBe(true);

    // URL must NOT be revoked after only 4s (iOS Safari download prompt safety), but revoked by 30s
    vi.advanceTimersByTime(10_000);
    expect(revokeSpy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(25_000);
    expect(revokeSpy).toHaveBeenCalledWith('blob:mock-snap');

    // Null blob from toBlob resolves gracefully with savedToFile: false
    now = 10_000;
    const failedPromise = capture.capture(webgl);
    pendingCb!(null);
    const failed = await failedPromise;
    expect(failed.savedToFile).toBe(false);
    expect(failed.copiedToClipboard).toBe(false);
  });
});
