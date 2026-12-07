import * as THREE from 'three';

export enum SurfaceType {
  Granite = 0,
  Scree = 1,
  Snow = 2,
  Turf = 3,
}

export interface SurfaceConfig {
  name: string;
  colorHex: string;
  /** Lateral grip multiplier (1 = sharp carving, lower = wide drift) */
  lateralGrip: number;
  /** Forward acceleration multiplier */
  accelMul: number;
  /** Extra downhill gravity boost (huge on Scree!) */
  downhillSlideBoost: number;
  /** Rolling/hoof drag when coasting */
  drag: number;
  /** Jump impulse multiplier */
  jumpMul: number;
  /** Landing speed retention (higher = smoother energy transfer) */
  landingRetention: number;
  /** Pebble/dust particle color */
  particleColor: number;
}

export type InputDevice = 'keyboard' | 'gamepad' | 'touch';
export type GamepadLayout = 'xbox' | 'playstation';

export interface InputState {
  device: InputDevice;
  gamepadConnected: boolean;
  gamepadLayout: GamepadLayout;
  throttle: number; // -1..1
  steer: number; // -1..1 (-1 left, +1 right)
  airPitch: number; // -1..1 (-1 backflip, +1 frontflip)
  airSpin: number; // -1..1 (dedicated 360 spin decoupled from air-steering!)
  jumpHeld: boolean;
  jumpJustPressed: boolean;
  jumpJustReleased: boolean;
  crouchHeld: boolean;
  headbuttJustPressed: boolean;
  bleatJustPressed: boolean;
  restartJustPressed: boolean;
  checkpointJustPressed: boolean;
  cameraToggleJustPressed: boolean;
  pauseJustPressed: boolean;
  backJustPressed: boolean;
  muteToggleJustPressed: boolean;
  helpToggleJustPressed: boolean;
  sceneCycleJustPressed: boolean;
  mapToggleJustPressed: boolean;
  hazardTriggerJustPressed: boolean;
  screenshotJustPressed: boolean;
  confirmJustPressed: boolean;
}

export interface GoatPhysicsSnapshot {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  forward: THREE.Vector3;
  up: THREE.Vector3;
  speed: number;
  grounded: boolean;
  crouching: boolean;
  crouchAmount: number; // 0..1
  jumpCharge: number; // 0..1
  pumpBoostFlash: number; // 0..1 visual indicator of landing pump boost
  pumpingNow: boolean;
  pumpReady: boolean;
  slopeDeg: number;
  surface: SurfaceType;
  groundNormal: THREE.Vector3;
  wallRunning: boolean;
  wallNormal: THREE.Vector3;
  wallSide: -1 | 0 | 1;
  steerAngle: number;
  bailedOut: boolean;
  bailTimer: number;
  outOfBounds: boolean;
  airTime: number;
  gaitPhase: number;
  headbuttAnim: number; // 0..1 horn-charge lunge animation
  headbuttSide: -1 | 0 | 1; // -1 left swipe, 0 forward ram, +1 right swipe
  headbuttSideAnim: number; // smoothed -1..1 lateral swipe animation factor
  bleatAnim: number; // 0..1 proud skyward bleat animation
  apexBleatReady: boolean;
  flipAngle: number; // accumulated mid-air pitch flip radians (+ frontflip, - backflip)
  spinAngle: number; // accumulated mid-air 360 spin radians
  flipVel: number; // current mid-air flip angular velocity (rad/s, + frontflip / - backflip)
  spinVel: number; // current mid-air spin angular velocity (rad/s, + left / - right)
  landSpinOffset: number; // residual grounded spin wind-out (radians)
  landFlipOffset: number; // residual grounded flip pitch wind-out (radians)
  exposureHeight: number; // estimated cliff drop distance right beside player
}

export interface GhostSample {
  t: number;
  px: number;
  py: number;
  pz: number;
  fx: number;
  fy: number;
  fz: number;
  ux: number;
  uy: number;
  uz: number;
  grounded: boolean;
  gait: number;
}

export interface GhostRecording {
  totalTime: number;
  splits: number[];
  samples: GhostSample[];
}

export interface CheckpointDef {
  index: number;
  name: string;
  t: number; // spline parameter 0..1
  position: THREE.Vector3;
  forward: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  width: number;
  isFinish: boolean;
}

export interface CourseSplineSample {
  t: number;
  position: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  width: number;
  bankRad: number;
  surface: SurfaceType;
  hasGap: boolean;
}

export function createEmptySnapshot(): GoatPhysicsSnapshot {
  return {
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    forward: new THREE.Vector3(0, 0, -1),
    up: new THREE.Vector3(0, 1, 0),
    speed: 0,
    grounded: false,
    crouching: false,
    crouchAmount: 0,
    jumpCharge: 0,
    pumpBoostFlash: 0,
    pumpingNow: false,
    pumpReady: false,
    slopeDeg: 0,
    surface: SurfaceType.Turf,
    groundNormal: new THREE.Vector3(0, 1, 0),
    wallRunning: false,
    wallNormal: new THREE.Vector3(),
    wallSide: 0,
    steerAngle: 0,
    bailedOut: false,
    bailTimer: 0,
    outOfBounds: false,
    airTime: 0,
    gaitPhase: 0,
    headbuttAnim: 0,
    headbuttSide: 0,
    headbuttSideAnim: 0,
    bleatAnim: 0,
    apexBleatReady: false,
    flipAngle: 0,
    spinAngle: 0,
    flipVel: 0,
    spinVel: 0,
    landSpinOffset: 0,
    landFlipOffset: 0,
    exposureHeight: 0,
  };
}
