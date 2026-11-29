// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isTouchCapableDevice, TouchControls } from './TouchControls';

function setupTouchDom(): void {
  document.body.innerHTML = `
    <div id="touch-controls">
      <div id="touch-stick-zone">
        <div id="touch-stick-base">
          <div id="touch-stick-knob"></div>
        </div>
      </div>
      <div id="touch-btn-pump"></div>
      <div id="touch-btn-leap"></div>
      <div id="touch-btn-ram"></div>
      <div id="touch-btn-bleat"></div>
    </div>
    <button id="hud-btn-pause"></button>
  `;
  const zone = document.getElementById('touch-stick-zone')!;
  vi.spyOn(zone, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 200,
    height: 200,
    right: 200,
    bottom: 200,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
}

function pointerEvent(
  type: string,
  init: { pointerId: number; clientX?: number; clientY?: number; pointerType?: string },
): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: init.pointerId,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    pointerType: init.pointerType ?? 'touch',
    button: 0,
  });
}

function mockMatchMedia(coarse: boolean, noHover: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches:
        (query.includes('pointer: coarse') && coarse) || (query.includes('hover: none') && noHover),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

describe('TouchControls', () => {
  beforeEach(() => {
    setupTouchDom();
    vi.stubGlobal('navigator', { maxTouchPoints: 0 });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('detects touch-primary devices without misclassifying touchscreen laptops', () => {
    // Desktop mouse + no touch -> false
    mockMatchMedia(false, false);
    vi.stubGlobal('navigator', { maxTouchPoints: 0 });
    expect(isTouchCapableDevice()).toBe(false);

    // Windows touchscreen laptop (pointer: fine, hover: hover, maxTouchPoints: 10) -> false!
    mockMatchMedia(false, false);
    vi.stubGlobal('navigator', { maxTouchPoints: 10 });
    expect(isTouchCapableDevice()).toBe(false);

    // Phone / tablet with coarse pointer -> true
    mockMatchMedia(true, true);
    vi.stubGlobal('navigator', { maxTouchPoints: 5 });
    expect(isTouchCapableDevice()).toBe(true);

    // Touch screen with hover: none -> true
    mockMatchMedia(false, true);
    vi.stubGlobal('navigator', { maxTouchPoints: 5 });
    expect(isTouchCapableDevice()).toBe(true);
  });

  it('tracks floating stick steering, braking, airPitch, and ignores competing pointers', () => {
    const touch = new TouchControls();
    const zone = document.getElementById('touch-stick-zone')!;

    // Engage stick at (100, 100) with pointer 1
    zone.dispatchEvent(pointerEvent('pointerdown', { pointerId: 1, clientX: 100, clientY: 100 }));
    // Second pointer on stick zone must be ignored while pointer 1 is active
    zone.dispatchEvent(pointerEvent('pointerdown', { pointerId: 2, clientX: 60, clientY: 60 }));
    zone.dispatchEvent(pointerEvent('pointermove', { pointerId: 2, clientX: 10, clientY: 10 }));
    expect(touch.poll().steer).toBe(0);

    // Drag pointer 1 past maxRadius (46px) to the right (+80px) -> clamped full right steer + auto-sprint
    zone.dispatchEvent(pointerEvent('pointermove', { pointerId: 1, clientX: 180, clientY: 100 }));
    const rightState = touch.poll();
    expect(rightState.anyTouchUsed).toBe(true);
    expect(rightState.steer).toBeCloseTo(1, 3);
    expect(rightState.throttle).toBe(1);

    // Pull stick fully down (+60px) -> brakes (throttle = -1) and tilts backflip (airPitch = -1)
    zone.dispatchEvent(pointerEvent('pointermove', { pointerId: 1, clientX: 100, clientY: 160 }));
    const brakeState = touch.poll();
    expect(brakeState.throttle).toBeCloseTo(-1, 3);
    expect(brakeState.airPitch).toBeCloseTo(-1, 3);

    // Release pointer 1 -> resets stick to neutral and stops reporting anyTouchUsed!
    zone.dispatchEvent(pointerEvent('pointerup', { pointerId: 1 }));
    const released = touch.poll();
    expect(released.steer).toBe(0);
    expect(released.throttle).toBe(1);
    expect(released.airPitch).toBe(0);
    expect(released.anyTouchUsed).toBe(false);
    touch.dispose();
  });

  it('handles pump hold + horizontal 360 spin deadzone, leap edges, utility pressed reset, and dispose', () => {
    const touch = new TouchControls();
    const pumpBtn = document.getElementById('touch-btn-pump')!;
    const leapBtn = document.getElementById('touch-btn-leap')!;
    const pauseBtn = document.getElementById('hud-btn-pause')!;

    // Pump button down + slide inside 15px deadzone -> crouchHeld=true, airSpin=0
    pumpBtn.dispatchEvent(pointerEvent('pointerdown', { pointerId: 10, clientX: 100 }));
    pumpBtn.dispatchEvent(pointerEvent('pointermove', { pointerId: 10, clientX: 110 }));
    let state = touch.poll();
    expect(state.crouchHeld).toBe(true);
    expect(state.airSpin).toBe(0);

    // Slide past deadzone + full range (15 + 42 = 57px) -> airSpin = +1
    pumpBtn.dispatchEvent(pointerEvent('pointermove', { pointerId: 10, clientX: 160 }));
    state = touch.poll();
    expect(state.airSpin).toBeCloseTo(1, 3);

    // Leap press emits jumpJustPressed once; release emits jumpJustReleased once
    leapBtn.dispatchEvent(pointerEvent('pointerdown', { pointerId: 11 }));
    state = touch.poll();
    expect(state.jumpHeld).toBe(true);
    expect(state.jumpJustPressed).toBe(true);
    expect(touch.poll().jumpJustPressed).toBe(false);

    leapBtn.dispatchEvent(pointerEvent('pointerup', { pointerId: 11 }));
    state = touch.poll();
    expect(state.jumpHeld).toBe(false);
    expect(state.jumpJustReleased).toBe(true);

    // Utility pause tap adds .pressed; resetAllPointers() must clear it too
    pauseBtn.dispatchEvent(pointerEvent('pointerdown', { pointerId: 12 }));
    expect(pauseBtn.classList.contains('pressed')).toBe(true);
    touch.resetAllPointers();
    expect(pauseBtn.classList.contains('pressed')).toBe(false);

    // Window blur resets active pump/spin pointers
    pumpBtn.dispatchEvent(pointerEvent('pointerdown', { pointerId: 13, clientX: 100 }));
    window.dispatchEvent(new Event('blur'));
    const afterBlur = touch.poll();
    expect(afterBlur.crouchHeld).toBe(false);
    expect(afterBlur.airSpin).toBe(0);

    // dispose() removes global blur listener cleanly
    const spy = vi.spyOn(window, 'removeEventListener');
    touch.dispose();
    expect(spy).toHaveBeenCalledWith('blur', expect.any(Function));
  });
});
