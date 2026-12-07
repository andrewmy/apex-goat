import { GamepadLayout, GoatPhysicsSnapshot, InputDevice, InputState } from '../types';
import { TouchControls } from './TouchControls';

interface HapticGamepad extends Omit<Gamepad, 'vibrationActuator' | 'hapticActuators'> {
  vibrationActuator?: {
    playEffect?: (
      type: string,
      params: {
        startDelay?: number;
        duration: number;
        weakMagnitude: number;
        strongMagnitude: number;
      },
    ) => Promise<string>;
  };
  hapticActuators?: Array<{
    pulse?: (value: number, duration: number) => Promise<boolean>;
  }>;
}

interface PendingActions {
  jumpPressed: boolean;
  jumpReleased: boolean;
  headbutt: boolean;
  bleat: boolean;
  restart: boolean;
  checkpoint: boolean;
  camToggle: boolean;
  pause: boolean;
  muteToggle: boolean;
  helpToggle: boolean;
  sceneCycle: boolean;
  mapToggle: boolean;
  hazardTrigger: boolean;
  screenshot: boolean;
  confirm: boolean;
}

function createPendingActions(): PendingActions {
  return {
    jumpPressed: false,
    jumpReleased: false,
    headbutt: false,
    bleat: false,
    restart: false,
    checkpoint: false,
    camToggle: false,
    pause: false,
    muteToggle: false,
    helpToggle: false,
    sceneCycle: false,
    mapToggle: false,
    hazardTrigger: false,
    screenshot: false,
    confirm: false,
  };
}

const KEY_TO_ACTION: Record<string, keyof PendingActions> = {
  Space: 'jumpPressed',
  KeyF: 'headbutt',
  KeyB: 'bleat',
  KeyR: 'restart',
  Backspace: 'checkpoint',
  KeyC: 'camToggle',
  Escape: 'pause',
  KeyP: 'pause',
  KeyU: 'muteToggle',
  KeyH: 'helpToggle',
  KeyT: 'sceneCycle',
  KeyM: 'mapToggle',
  KeyG: 'hazardTrigger',
  Enter: 'confirm',
};

const PREVENT_DEFAULT_KEYS = new Set([
  'Space',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Backspace',
  'F2',
]);

function detectGamepadLayout(padId: string): GamepadLayout {
  const id = padId.toLowerCase();
  if (
    id.includes('dualsense') ||
    id.includes('dualshock') ||
    id.includes('playstation') ||
    id.includes('sony') ||
    id.includes('054c')
  ) {
    return 'playstation';
  }
  return 'xbox';
}

function selectActiveGamepad(pads: ArrayLike<Gamepad | null>): Gamepad | null {
  let fallback: Gamepad | null = null;
  for (let i = 0; i < pads.length; i++) {
    const pad = pads[i];
    if (!pad || !pad.connected) continue;
    if (pad.mapping === 'standard') return pad;
    if (!fallback) fallback = pad;
  }
  return fallback;
}

export class InputManager {
  public readonly touch: TouchControls;
  private keys = new Set<string>();
  private activeDevice: InputDevice = 'keyboard';
  private gamepadLayout: GamepadLayout = 'xbox';
  private userTouchedKeyboard = false;
  private rumblePriorityUntil = 0;
  private lastScreeRumbleAt = 0;
  private prevGp = {
    jump: false,
    headbutt: false,
    bleat: false,
    restart: false,
    checkpoint: false,
    camToggle: false,
    pause: false,
    back: false,
    hazard: false,
    screenshot: false,
  };
  private keyboardScreenshotHandler: (() => void) | null = null;
  private pendingActions: PendingActions = createPendingActions();

  private readonly onKeyDownBound = (e: KeyboardEvent): void => this.onKeyDown(e);
  private readonly onKeyUpBound = (e: KeyboardEvent): void => this.onKeyUp(e);
  private readonly onBlurBound = (): void => this.onBlur();
  private readonly onVisibilityChangeBound = (): void => {
    if (document.hidden) this.onBlur();
  };

  constructor() {
    this.touch = new TouchControls();
    if (this.touch.isTouchDevice) {
      this.activeDevice = 'touch';
      document.body.classList.add('touch-device');
    }

    window.addEventListener('keydown', this.onKeyDownBound, { passive: false });
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('blur', this.onBlurBound);
    document.addEventListener('visibilitychange', this.onVisibilityChangeBound);
  }

  public setKeyboardScreenshotHandler(handler: (() => void) | null): void {
    this.keyboardScreenshotHandler = handler;
  }

  public updateTouchVisuals(snap: GoatPhysicsSnapshot): void {
    this.touch.updateVisuals(snap);
  }

  private onKeyDown(e: KeyboardEvent): void {
    // Never hijack browser shortcuts (Cmd/Ctrl/Alt+R/T/W/M/C/Q) or stick keys on macOS
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const code = e.code;
    if (PREVENT_DEFAULT_KEYS.has(code)) {
      e.preventDefault();
    }

    if (!this.keys.has(code)) {
      this.activeDevice = 'keyboard';
      this.userTouchedKeyboard = true;
      const action = KEY_TO_ACTION[code];
      if (action) {
        this.pendingActions[action] = true;
      }
      if (!e.repeat && (code === 'KeyQ' || code === 'F2')) {
        if (this.keyboardScreenshotHandler) {
          this.keyboardScreenshotHandler();
        } else {
          this.pendingActions.screenshot = true;
        }
      }
    }
    this.keys.add(code);
  }

  private onKeyUp(e: KeyboardEvent): void {
    if (e.key === 'Meta') {
      // macOS browsers suppress keyup for letter keys pressed while Meta is held
      this.keys.clear();
      return;
    }
    if (e.code === 'Space' && this.keys.has('Space')) {
      this.pendingActions.jumpReleased = true;
    }
    this.keys.delete(e.code);
  }

  private onBlur(): void {
    this.keys.clear();
  }

  private resetGamepadEdges(): void {
    this.prevGp.jump = false;
    this.prevGp.headbutt = false;
    this.prevGp.bleat = false;
    this.prevGp.restart = false;
    this.prevGp.checkpoint = false;
    this.prevGp.camToggle = false;
    this.prevGp.pause = false;
    this.prevGp.back = false;
    this.prevGp.hazard = false;
    this.prevGp.screenshot = false;
  }

  public poll(): InputState {
    let throttle = 0;
    if (this.keys.has('KeyW')) throttle += 1;
    if (this.keys.has('KeyS')) throttle -= 1;

    let steer = 0;
    if (this.keys.has('KeyA')) steer -= 1;
    if (this.keys.has('KeyD')) steer += 1;

    // Dedicated keyboard trick controls (decoupled from A/D air-steering!):
    // ArrowUp = Frontflip, ArrowDown / S = Backflip, ArrowLeft / ArrowRight = 360 Spins!
    let airPitch = 0;
    if (this.keys.has('ArrowUp')) airPitch += 1;
    if (this.keys.has('ArrowDown') || this.keys.has('KeyS')) airPitch -= 1;

    let airSpin = 0;
    if (this.keys.has('ArrowLeft')) airSpin -= 1;
    if (this.keys.has('ArrowRight')) airSpin += 1;

    let jumpHeld = this.keys.has('Space');
    let crouchHeld =
      this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.keys.has('ControlLeft');

    const p = this.pendingActions;
    let jumpJustPressed = p.jumpPressed;
    let jumpJustReleased = p.jumpReleased;
    let headbuttJustPressed = p.headbutt;
    let bleatJustPressed = p.bleat;
    let restartJustPressed = p.restart;
    let checkpointJustPressed = p.checkpoint;
    let cameraToggleJustPressed = p.camToggle;
    let pauseJustPressed = p.pause;
    let backJustPressed = false;
    const muteToggleJustPressed = p.muteToggle;
    const helpToggleJustPressed = p.helpToggle;
    const sceneCycleJustPressed = p.sceneCycle;
    const mapToggleJustPressed = p.mapToggle;
    let hazardTriggerJustPressed = p.hazardTrigger;
    let screenshotJustPressed = p.screenshot;
    const confirmJustPressed = p.confirm;

    // Poll HTML5 Gamepad API, preferring 'standard' mapped pads over virtual slot-0 HIDs
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = selectActiveGamepad(pads);
    const gamepadConnected = pad !== null;

    if (pad) {
      this.gamepadLayout = detectGamepadLayout(pad.id);
      if (!this.userTouchedKeyboard && this.activeDevice === 'keyboard') {
        this.activeDevice = 'gamepad';
      }
      const rawStickX = pad.axes[0] ?? 0;
      const rawStickY = pad.axes[1] ?? 0;
      const rawRightX = pad.axes[2] ?? 0;
      const rawRightY = pad.axes[3] ?? 0;
      const dpadLeft = pad.buttons[14]?.pressed ? -1 : 0;
      const dpadRight = pad.buttons[15]?.pressed ? 1 : 0;
      const stickX = Math.abs(rawStickX) > 0.14 ? rawStickX : dpadLeft + dpadRight;
      const stickY = Math.abs(rawStickY) > 0.22 ? -rawStickY : 0;
      const rightX = Math.abs(rawRightX) > 0.2 ? rawRightX : 0;
      const rightY = Math.abs(rawRightY) > 0.2 ? -rawRightY : 0;
      const rt = pad.buttons[7]?.value ?? 0;
      const lt = pad.buttons[6]?.value ?? 0;

      const gpJump = pad.buttons[0]?.pressed ?? false;
      const gpBack = pad.buttons[1]?.pressed ?? false;
      const gpCrouch = gpBack || (pad.buttons[5]?.pressed ?? false);
      const gpHeadbutt = pad.buttons[2]?.pressed ?? false;
      const gpRestart = pad.buttons[3]?.pressed ?? false;
      const gpCp = pad.buttons[4]?.pressed ?? false;
      const gpCam = pad.buttons[8]?.pressed ?? false;
      const gpPause = pad.buttons[9]?.pressed ?? false;
      const gpBleat = (pad.buttons[12]?.pressed || pad.buttons[11]?.pressed) ?? false;
      const gpHazard = pad.buttons[13]?.pressed ?? false;
      const rawL3 = pad.buttons[10]?.pressed ?? false;
      const rawTouchpad = pad.buttons[17]?.pressed ?? false;
      const rawGpScreenshot = rawL3 || rawTouchpad;
      const l3Safe =
        Math.abs(rawStickX) <= 0.28 && Math.abs(rawStickY) <= 0.28 && !gpHeadbutt && lt <= 0.15;

      if (
        Math.abs(stickX) > 0.15 ||
        Math.abs(stickY) > 0.22 ||
        Math.abs(rightX) > 0.22 ||
        Math.abs(rightY) > 0.22 ||
        rt > 0.08 ||
        lt > 0.08 ||
        gpJump ||
        gpCrouch ||
        gpHeadbutt ||
        gpBleat ||
        gpRestart ||
        gpCp ||
        gpCam ||
        gpPause ||
        gpHazard ||
        rawGpScreenshot
      ) {
        this.activeDevice = 'gamepad';
      }

      if (Math.abs(stickX) > Math.abs(steer)) steer = stickX;
      const gpPitch = Math.abs(rightY) > Math.abs(stickY) ? rightY : stickY;
      if (Math.abs(gpPitch) > Math.abs(airPitch)) airPitch = gpPitch;
      if (Math.abs(rightX) > Math.abs(airSpin)) airSpin = rightX;
      if (rt > 0.05 || lt > 0.05) {
        throttle = Math.max(-1, Math.min(1, rt - lt));
      }

      if (gpJump) jumpHeld = true;
      if (gpCrouch) crouchHeld = true;
      if (gpJump && !this.prevGp.jump) jumpJustPressed = true;
      if (!gpJump && this.prevGp.jump) jumpJustReleased = true;
      if (gpHeadbutt && !this.prevGp.headbutt) headbuttJustPressed = true;
      if (gpBleat && !this.prevGp.bleat) bleatJustPressed = true;
      if (gpRestart && !this.prevGp.restart) restartJustPressed = true;
      if (gpCp && !this.prevGp.checkpoint) checkpointJustPressed = true;
      if (gpCam && !this.prevGp.camToggle) cameraToggleJustPressed = true;
      if (gpPause && !this.prevGp.pause) pauseJustPressed = true;
      if (gpBack && !this.prevGp.back) backJustPressed = true;
      if (gpHazard && !this.prevGp.hazard) hazardTriggerJustPressed = true;
      if (rawGpScreenshot && !this.prevGp.screenshot && (rawTouchpad || l3Safe)) {
        screenshotJustPressed = true;
      }

      this.prevGp.jump = gpJump;
      this.prevGp.headbutt = gpHeadbutt;
      this.prevGp.bleat = gpBleat;
      this.prevGp.restart = gpRestart;
      this.prevGp.checkpoint = gpCp;
      this.prevGp.camToggle = gpCam;
      this.prevGp.pause = gpPause;
      this.prevGp.back = gpBack;
      this.prevGp.hazard = gpHazard;
      this.prevGp.screenshot = rawGpScreenshot;
    } else {
      this.resetGamepadEdges();
    }

    // Poll touch controls
    const touchState = this.touch.poll();
    if (touchState.anyTouchUsed) {
      this.activeDevice = 'touch';
    }
    if (this.activeDevice === 'touch' && !gamepadConnected) {
      if (throttle === 0) throttle = touchState.throttle;
      if (Math.abs(touchState.steer) > Math.abs(steer)) steer = touchState.steer;
      if (Math.abs(touchState.airPitch) > Math.abs(airPitch)) airPitch = touchState.airPitch;
      if (Math.abs(touchState.airSpin) > Math.abs(airSpin)) airSpin = touchState.airSpin;
    } else if (touchState.anyTouchUsed) {
      if (Math.abs(touchState.steer) > Math.abs(steer)) steer = touchState.steer;
      if (Math.abs(touchState.airPitch) > Math.abs(airPitch)) airPitch = touchState.airPitch;
      if (Math.abs(touchState.airSpin) > Math.abs(airSpin)) airSpin = touchState.airSpin;
      if (touchState.throttle < 0) throttle = touchState.throttle;
    }
    if (touchState.jumpHeld) jumpHeld = true;
    if (touchState.crouchHeld) crouchHeld = true;
    if (touchState.jumpJustPressed) jumpJustPressed = true;
    if (touchState.jumpJustReleased) jumpJustReleased = true;
    if (touchState.headbuttJustPressed) headbuttJustPressed = true;
    if (touchState.bleatJustPressed) bleatJustPressed = true;
    if (touchState.restartJustPressed) restartJustPressed = true;
    if (touchState.checkpointJustPressed) checkpointJustPressed = true;
    if (touchState.cameraToggleJustPressed) cameraToggleJustPressed = true;
    if (touchState.pauseJustPressed) pauseJustPressed = true;

    this.pendingActions = createPendingActions();

    return {
      device: this.activeDevice,
      gamepadConnected,
      gamepadLayout: this.gamepadLayout,
      throttle,
      steer,
      airPitch,
      airSpin,
      jumpHeld,
      jumpJustPressed,
      jumpJustReleased,
      crouchHeld,
      headbuttJustPressed,
      bleatJustPressed,
      restartJustPressed,
      checkpointJustPressed,
      cameraToggleJustPressed,
      pauseJustPressed,
      backJustPressed,
      muteToggleJustPressed,
      helpToggleJustPressed,
      sceneCycleJustPressed,
      mapToggleJustPressed,
      hazardTriggerJustPressed,
      screenshotJustPressed,
      confirmJustPressed,
    };
  }

  /**
   * Triggers DualSense / Xbox dual-rumble haptic feedback via the HTML5 Gamepad API.
   * Priority impacts (ram hits, landings, wall-kicks) automatically override subtle surface texture rumble.
   */
  public rumble(
    strongMagnitude: number,
    weakMagnitude: number,
    durationMs: number,
    isSurfaceTexture = false,
  ): void {
    const now = performance.now();
    if (isSurfaceTexture) {
      if (now < this.rumblePriorityUntil || now - this.lastScreeRumbleAt < 90) return;
      this.lastScreeRumbleAt = now;
    } else {
      this.rumblePriorityUntil = Math.max(this.rumblePriorityUntil, now + durationMs);
    }

    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = selectActiveGamepad(pads) as HapticGamepad | null;
    if (!pad) return;

    const s = Math.max(0, Math.min(1, strongMagnitude));
    const w = Math.max(0, Math.min(1, weakMagnitude));

    if (pad.vibrationActuator && typeof pad.vibrationActuator.playEffect === 'function') {
      pad.vibrationActuator
        .playEffect('dual-rumble', {
          startDelay: 0,
          duration: durationMs,
          strongMagnitude: s,
          weakMagnitude: w,
        })
        .catch(() => {});
      return;
    }

    if (pad.hapticActuators?.[0] && typeof pad.hapticActuators[0].pulse === 'function') {
      pad.hapticActuators[0].pulse(Math.max(s, w), durationMs).catch(() => {});
    }
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('blur', this.onBlurBound);
    document.removeEventListener('visibilitychange', this.onVisibilityChangeBound);
    this.touch.dispose();
  }
}
