// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InputManager } from './InputManager';

function makeMockGamepad(options?: {
  id?: string;
  index?: number;
  mapping?: GamepadMappingType;
  axes?: number[];
  pressedButtons?: number[];
  buttonValues?: Record<number, number>;
  playEffect?: ReturnType<typeof vi.fn>;
  legacyPulse?: ReturnType<typeof vi.fn>;
}): Gamepad {
  const buttons: GamepadButton[] = Array.from({ length: 18 }, (_, idx) => {
    const value = options?.buttonValues?.[idx] ?? (options?.pressedButtons?.includes(idx) ? 1 : 0);
    return {
      pressed: value > 0,
      touched: value > 0,
      value,
    };
  });

  return {
    id: options?.id ?? 'Xbox Wireless Controller',
    index: options?.index ?? 0,
    connected: true,
    timestamp: 0,
    mapping: options?.mapping ?? 'standard',
    axes: options?.axes ?? [0, 0, 0, 0],
    buttons,
    hapticActuators: options?.legacyPulse ? [{ pulse: options.legacyPulse }] : [],
    vibrationActuator: options?.playEffect ? { playEffect: options.playEffect } : undefined,
  } as unknown as Gamepad;
}

describe('InputManager', () => {
  let manager: InputManager;

  beforeEach(() => {
    document.body.innerHTML = '';
    vi.stubGlobal('navigator', {
      maxTouchPoints: 0,
      getGamepads: vi.fn(() => []),
    });
    manager = new InputManager();
  });

  afterEach(() => {
    manager.dispose();
    vi.unstubAllGlobals();
  });

  it('tracks WASD/Arrow axes, consumes edge-triggered actions once, and clears keys on blur', () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyF' }));

    const first = manager.poll();
    expect(first.device).toBe('keyboard');
    expect(first.throttle).toBe(1);
    expect(first.steer).toBe(1);
    expect(first.jumpHeld).toBe(true);
    expect(first.jumpJustPressed).toBe(true);
    expect(first.headbuttJustPressed).toBe(true);

    // Second poll while still held: held remains true, edge triggers are cleared
    const second = manager.poll();
    expect(second.jumpHeld).toBe(true);
    expect(second.jumpJustPressed).toBe(false);
    expect(second.headbuttJustPressed).toBe(false);

    // Releasing Space triggers jumpJustReleased once
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space' }));
    const third = manager.poll();
    expect(third.jumpHeld).toBe(false);
    expect(third.jumpJustReleased).toBe(true);
    expect(manager.poll().jumpJustReleased).toBe(false);

    // Window blur clears all stuck held keys
    window.dispatchEvent(new Event('blur'));
    const afterBlur = manager.poll();
    expect(afterBlur.throttle).toBe(0);
    expect(afterBlur.steer).toBe(0);
  });

  it('routes screenshot hotkeys to handler (ignoring repeats and modified combos) or pending flag', () => {
    const handler = vi.fn();
    manager.setKeyboardScreenshotHandler(handler);

    // Modified Cmd+Q must NOT trigger screenshot
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyQ', metaKey: true }));
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyQ', metaKey: true }));
    expect(handler).not.toHaveBeenCalled();

    // Repeat event must NOT trigger screenshot
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'F2', repeat: true }));
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'F2' }));
    expect(handler).not.toHaveBeenCalled();

    // Clean KeyQ invokes handler synchronously
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyQ' }));
    expect(handler).toHaveBeenCalledTimes(1);

    // Without handler, queues screenshotJustPressed in poll()
    manager.setKeyboardScreenshotHandler(null);
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'F2' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'F2' }));
    expect(manager.poll().screenshotJustPressed).toBe(true);
    expect(manager.poll().screenshotJustPressed).toBe(false);
  });

  it('detects PlayStation vs Xbox gamepad layout, applies deadzones, and emits button edges', () => {
    const getGamepads = vi.fn<() => (Gamepad | null)[]>();
    vi.stubGlobal('navigator', { maxTouchPoints: 0, getGamepads });

    // DualSense connected with small noise inside deadzone (< 0.14) and RT trigger pressed
    getGamepads.mockReturnValue([
      makeMockGamepad({
        id: 'Sony Interactive Entertainment DualSense Wireless Controller (054c)',
        axes: [0.05, -0.8, 0.6, 0],
        pressedButtons: [0, 2], // A/Cross (jump), X/Square (headbutt)
        buttonValues: { 7: 0.9, 6: 0.2 }, // RT - LT = 0.7
      }),
    ]);

    const first = manager.poll();
    expect(first.gamepadConnected).toBe(true);
    expect(first.device).toBe('gamepad');
    expect(first.gamepadLayout).toBe('playstation');
    expect(first.steer).toBe(0); // within 0.14 deadzone
    expect(first.airPitch).toBeCloseTo(0.8);
    expect(first.airSpin).toBeCloseTo(0.6);
    expect(first.throttle).toBeCloseTo(0.7);
    expect(first.jumpJustPressed).toBe(true);
    expect(first.headbuttJustPressed).toBe(true);

    // Next frame with same buttons held: edge flags do not re-fire
    const second = manager.poll();
    expect(second.jumpHeld).toBe(true);
    expect(second.jumpJustPressed).toBe(false);
    expect(second.headbuttJustPressed).toBe(false);

    // Switch to Xbox controller and release jump
    getGamepads.mockReturnValue([makeMockGamepad({ id: 'Xbox 360 Controller' })]);
    const third = manager.poll();
    expect(third.gamepadLayout).toBe('xbox');
    expect(third.jumpJustReleased).toBe(true);
  });

  it('prioritizes impact rumble over surface texture rumble and supports legacy hapticActuators', () => {
    const playEffect = vi.fn(() => Promise.resolve('complete'));
    const legacyPulse = vi.fn(() => Promise.resolve(true));
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);

    const getGamepads = vi.fn<() => (Gamepad | null)[]>(() => [makeMockGamepad({ playEffect })]);
    vi.stubGlobal('navigator', { maxTouchPoints: 0, getGamepads });

    // Priority impact rumble locks out surface texture rumble for 200ms
    manager.rumble(1.5, -0.2, 200, false);
    expect(playEffect).toHaveBeenCalledTimes(1);
    expect(playEffect).toHaveBeenCalledWith('dual-rumble', {
      startDelay: 0,
      duration: 200,
      strongMagnitude: 1,
      weakMagnitude: 0,
    });

    // Suppressed during priority window
    now = 1100;
    manager.rumble(0.2, 0.3, 80, true);
    expect(playEffect).toHaveBeenCalledTimes(1);

    // Allowed after priority window expires, then throttled for 90ms
    now = 1250;
    manager.rumble(0.2, 0.3, 80, true);
    expect(playEffect).toHaveBeenCalledTimes(2);
    now = 1300;
    manager.rumble(0.2, 0.3, 80, true);
    expect(playEffect).toHaveBeenCalledTimes(2);

    // Legacy fallback when vibrationActuator is absent
    getGamepads.mockReturnValue([makeMockGamepad({ legacyPulse })]);
    now = 1500;
    manager.rumble(0.4, 0.7, 120, false);
    expect(legacyPulse).toHaveBeenCalledWith(0.7, 120);
  });

  it('ignores modified browser shortcuts (Cmd/Ctrl/Alt), clears held keys on Meta release, and supports Enter confirm', () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyR', metaKey: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyT', metaKey: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyM', ctrlKey: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', metaKey: true }));

    const state = manager.poll();
    expect(state.restartJustPressed).toBe(false);
    expect(state.sceneCycleJustPressed).toBe(false);
    expect(state.mapToggleJustPressed).toBe(false);
    expect(state.throttle).toBe(0); // Cmd+W must NOT stick W down!

    // Pressing W then releasing Meta clears keys (macOS suppressed-keyup safety)
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
    expect(manager.poll().throttle).toBe(1);
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Meta', code: 'MetaLeft' }));
    expect(manager.poll().throttle).toBe(0);

    // Enter emits confirmJustPressed once
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter' }));
    expect(manager.poll().confirmJustPressed).toBe(true);
    expect(manager.poll().confirmJustPressed).toBe(false);
  });

  it('clears gamepad edge flags on disconnect and prefers standard-mapped pads over virtual slot-0 HID', () => {
    const getGamepads = vi.fn<() => (Gamepad | null)[]>();
    vi.stubGlobal('navigator', { maxTouchPoints: 0, getGamepads });

    // Hold Jump on pad, then disconnect, then reconnect with Jump released -> must NOT emit phantom jumpJustReleased
    getGamepads.mockReturnValue([makeMockGamepad({ pressedButtons: [0] })]);
    expect(manager.poll().jumpJustPressed).toBe(true);
    getGamepads.mockReturnValue([]);
    expect(manager.poll().gamepadConnected).toBe(false);
    getGamepads.mockReturnValue([makeMockGamepad({ pressedButtons: [] })]);
    expect(manager.poll().jumpJustReleased).toBe(false);

    // Non-standard HID at slot 0 must not shadow a real 'standard' controller at slot 1
    const virtualHid = makeMockGamepad({ id: 'RGB Keyboard HID', mapping: '', index: 0 });
    const realPad = makeMockGamepad({
      id: 'DualSense Wireless Controller',
      pressedButtons: [0],
      mapping: 'standard',
      index: 1,
    });
    getGamepads.mockReturnValue([virtualHid, realPad]);
    const polled = manager.poll();
    expect(polled.gamepadLayout).toBe('playstation');
    expect(polled.jumpJustPressed).toBe(true);
  });

  it('guards L3 screenshot against accidental stick/trigger/ram presses and supports Touchpad click', () => {
    const getGamepads = vi.fn<() => (Gamepad | null)[]>();
    vi.stubGlobal('navigator', { maxTouchPoints: 0, getGamepads });

    // L3 clicked while steering left -> suppressed
    getGamepads.mockReturnValue([
      makeMockGamepad({
        id: 'DualSense Wireless Controller',
        axes: [-0.8, 0, 0, 0],
        pressedButtons: [10],
      }),
    ]);
    expect(manager.poll().screenshotJustPressed).toBe(false);

    // Centering stick while L3 is still held must NOT trigger a delayed screenshot
    getGamepads.mockReturnValue([
      makeMockGamepad({
        id: 'DualSense Wireless Controller',
        axes: [0, 0, 0, 0],
        pressedButtons: [10],
      }),
    ]);
    expect(manager.poll().screenshotJustPressed).toBe(false);

    // Release L3, then click L3 while pressing Ram (buttons[2]) or L2 (buttonValues[6]) -> suppressed
    getGamepads.mockReturnValue([makeMockGamepad({ id: 'DualSense Wireless Controller' })]);
    manager.poll();
    getGamepads.mockReturnValue([
      makeMockGamepad({
        id: 'DualSense Wireless Controller',
        pressedButtons: [2, 10],
      }),
    ]);
    expect(manager.poll().screenshotJustPressed).toBe(false);

    getGamepads.mockReturnValue([makeMockGamepad({ id: 'DualSense Wireless Controller' })]);
    manager.poll();
    getGamepads.mockReturnValue([
      makeMockGamepad({
        id: 'DualSense Wireless Controller',
        pressedButtons: [10],
        buttonValues: { 6: 0.6 },
      }),
    ]);
    expect(manager.poll().screenshotJustPressed).toBe(false);

    // Clean neutral-stick L3 click -> triggers screenshot once
    getGamepads.mockReturnValue([makeMockGamepad({ id: 'DualSense Wireless Controller' })]);
    manager.poll();
    getGamepads.mockReturnValue([
      makeMockGamepad({
        id: 'DualSense Wireless Controller',
        pressedButtons: [10],
      }),
    ]);
    expect(manager.poll().screenshotJustPressed).toBe(true);
    expect(manager.poll().screenshotJustPressed).toBe(false);

    // DualSense Touchpad click (buttons[17]) triggers even while carving
    getGamepads.mockReturnValue([makeMockGamepad({ id: 'DualSense Wireless Controller' })]);
    manager.poll();
    getGamepads.mockReturnValue([
      makeMockGamepad({
        id: 'DualSense Wireless Controller',
        axes: [-0.9, 0, 0, 0],
        pressedButtons: [17],
      }),
    ]);
    expect(manager.poll().screenshotJustPressed).toBe(true);
  });
});
