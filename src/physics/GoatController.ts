import * as THREE from 'three';
import { GoatPhysicsSnapshot, InputState, SurfaceType } from '../types';
import { CourseCollision, NearestSampleResult } from '../world/AlpineCourse';
import { getSurfaceConfig } from './SurfaceMaterials';

export interface LandingEvent {
  position: THREE.Vector3;
  impactSpeed: number;
  surface: SurfaceType;
  pumped: boolean;
  pumpGainKmh: number;
  bailed: boolean;
  trickBail: boolean;
  trickLabel: string | null;
  trickBoostKmh: number;
  trickCount: number;
}

export interface JumpEvent {
  position: THREE.Vector3;
  charge: number;
  surface: SurfaceType;
  wallKick: boolean;
}

export interface TrickWhooshEvent {
  axis: 'spin' | 'flip';
  intensity: number; // 0.25..1
  halfTurns: number; // 1, 2, 3...
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);

/**
 * Deterministic 120Hz mountain-goat movement & cliff-physics controller.
 *
 * Key feel pillars:
 * - Clean separation between climbable slopes (<= 72°) and vertical wall-run cliffs (> 72°)
 * - Horizon-stabilized steering so climbing or traversing steep rock always feels intuitive
 * - Active Goat Climbing Traction: pressing W on steep rock genuinely claws upward instead of slipping
 * - Juicy Tiny-Wings/Steep Slope-Pumping: hold SHIFT in air to tuck/fast-dive onto steep faces,
 *   and land crouched on any downhill transition for a massive speed surge!
 * - Snappy Out-of-Bounds detection (> 22m below course) so falls never drag out painfully
 */
export class GoatController {
  public position = new THREE.Vector3();
  public prevPosition = new THREE.Vector3();
  public velocity = new THREE.Vector3();
  public forward = new THREE.Vector3(0, 0, -1);
  public prevForward = new THREE.Vector3(0, 0, -1);
  public up = new THREE.Vector3(0, 1, 0);
  public prevUp = new THREE.Vector3(0, 1, 0);

  public grounded = false;
  public groundNormal = new THREE.Vector3(0, 1, 0);
  public surface: SurfaceType = SurfaceType.Turf;
  public slopeDeg = 0;

  public wallRunning = false;
  public wallNormal = new THREE.Vector3();
  public wallSide: -1 | 0 | 1 = 0;

  public crouching = false;
  public crouchAmount = 0;
  public jumpCharge = 0;
  public pumpBoostFlash = 0;
  public steerAngle = 0;
  public airTime = 0;
  public gaitPhase = 0;
  public exposureHeight = 0;

  public bailedOut = false;
  public outOfBounds = false;
  public bailTimer = 0;
  public finishedMode = false;
  public activeGroundPump = 0; // 0..1 glow when actively pumping down a steep face!
  public pumpReady = false;
  public headbuttTimer = 0;
  public headbuttCooldown = 0;
  public headbuttAnim = 0;
  public headbuttSide: -1 | 0 | 1 = 0;
  public headbuttSideAnim = 0;
  public bleatAnim = 0;
  public apexBleatCooldown = 0;
  public flipAngle = 0; // + frontflip, - backflip (radians)
  public spinAngle = 0; // accumulated 360 spin (radians)
  private flipVel = 0;
  private spinVel = 0;
  private prevFlipAngle = 0;
  private prevSpinAngle = 0;
  private landSpinOffset = 0;
  private prevLandSpinOffset = 0;
  private landSpinVel = 0;
  private landFlipOffset = 0;
  private prevLandFlipOffset = 0;
  private landFlipVel = 0;
  private spinHoldTime = 0;
  private flipHoldTime = 0;
  private airTuckAmount = 0;
  private preWoundAirTrick = false;
  private spinWhooshHalf = 0;
  private flipWhooshHalf = 0;

  private coyoteTimer = 0;
  private wallCoyoteTimer = 0;
  private jumpBufferTimer = 0;
  private justJumpedTimer = 0;
  private exposureTick = 0;

  private readonly bodyRadius = 0.56;
  private readonly capsuleHalfHeight = 0.28;
  private readonly sphereOffsetsY: readonly [number, number] = [-0.28, 0.28];
  private readonly sideSigns: readonly [-1, 1] = [-1, 1];

  // Scratch vectors & collision accumulators (zero GC allocations per tick)
  private readonly _box = new THREE.Box3();
  private readonly _triClosest = new THREE.Vector3();
  private readonly _delta = new THREE.Vector3();
  private readonly _normal = new THREE.Vector3();
  private readonly _right = new THREE.Vector3();
  private readonly _slopeForward = new THREE.Vector3();
  private readonly _gravSlope = new THREE.Vector3();
  private readonly _ray = new THREE.Ray();
  private readonly _rayOrigin = new THREE.Vector3();
  private readonly _rayDir = new THREE.Vector3();
  private readonly _tmpA = new THREE.Vector3();
  private readonly _tmpB = new THREE.Vector3();
  private readonly _preImpactVel = new THREE.Vector3();
  private readonly _yawAxis = new THREE.Vector3();
  private readonly _floorNormalSum = new THREE.Vector3();
  private readonly _wallNormalSum = new THREE.Vector3();
  private readonly _firstContactNormal = new THREE.Vector3();
  private _nearestOut?: NearestSampleResult;
  private _scSphereOy = 0;
  private _scFoundGround = false;
  private _scBestGroundDot = -1;
  private _scBestSurface: SurfaceType = SurfaceType.Turf;
  private _scFoundWall = false;
  private _scHasFirstContact = false;
  private _scPinchedInCrevice = false;
  private readonly _shapecastCallbacks = {
    intersectsBounds: (box: THREE.Box3) => box.intersectsBox(this._box),
    intersectsTriangle: (tri: THREE.Triangle, faceIndex: number) =>
      this.resolveTriangleContact(tri, faceIndex),
  };
  private recentCrouchTimer = 0;

  private readonly course: CourseCollision;

  constructor(course: CourseCollision) {
    this.course = course;
    this.resetTo(course.startPosition, course.startForward);
  }

  public resetTo(pos: THREE.Vector3, dir: THREE.Vector3): void {
    this.position.copy(pos);
    this.prevPosition.copy(pos);
    this.velocity.set(0, 0, 0);
    this.forward.copy(dir).setY(0).normalize();
    if (this.forward.lengthSq() < 0.001) this.forward.set(0, 0, -1);
    this.prevForward.copy(this.forward);
    this.up.copy(WORLD_UP);
    this.prevUp.copy(WORLD_UP);
    this.groundNormal.copy(WORLD_UP);

    this.grounded = false;
    this.wallRunning = false;
    this.wallSide = 0;
    this.wallNormal.set(0, 0, 0);
    this.crouching = false;
    this.crouchAmount = 0;
    this.jumpCharge = 0;
    this.pumpBoostFlash = 0;
    this.steerAngle = 0;
    this.airTime = 0;
    this.gaitPhase = 0;
    this.coyoteTimer = 0;
    this.wallCoyoteTimer = 0;
    this.jumpBufferTimer = 0;
    this.justJumpedTimer = 0;
    this.recentCrouchTimer = 0;
    this.exposureHeight = 0;
    this.exposureTick = 0;
    this.surface = SurfaceType.Turf;
    this.bailedOut = false;
    this.outOfBounds = false;
    this.bailTimer = 0;
    this.finishedMode = false;
    this.activeGroundPump = 0;
    this.pumpReady = false;
    this.headbuttTimer = 0;
    this.headbuttCooldown = 0;
    this.headbuttAnim = 0;
    this.headbuttSide = 0;
    this.headbuttSideAnim = 0;
    this.bleatAnim = 0;
    this.apexBleatCooldown = 0;
    this.flipAngle = 0;
    this.spinAngle = 0;
    this.flipVel = 0;
    this.spinVel = 0;
    this.prevFlipAngle = 0;
    this.prevSpinAngle = 0;
    this.landSpinOffset = 0;
    this.prevLandSpinOffset = 0;
    this.landSpinVel = 0;
    this.landFlipOffset = 0;
    this.prevLandFlipOffset = 0;
    this.landFlipVel = 0;
    this.spinHoldTime = 0;
    this.flipHoldTime = 0;
    this.airTuckAmount = 0;
    this.preWoundAirTrick = false;
    this.spinWhooshHalf = 0;
    this.flipWhooshHalf = 0;
    this.slopeDeg = 0;
  }

  public isHeadbutting(): boolean {
    return this.headbuttTimer > 0;
  }

  /**
   * Triggers either a classic bleat, a mid-air APEX BLEAT (boost + canyon echo),
   * or a HERD TAUNT when bleating close to rival goats!
   */
  public triggerBleat(startledHerdCount: number): 'apex-air' | 'herd-taunt' | 'normal' {
    if (this.bailedOut || this.finishedMode) return 'normal';
    this.bleatAnim = 1.0;

    if (
      !this.grounded &&
      this.airTime >= 0.22 &&
      this.velocity.y > -8 &&
      this.apexBleatCooldown <= 0
    ) {
      this.apexBleatCooldown = 1.4;
      this.velocity.addScaledVector(this.forward, 4.4);
      this.pumpBoostFlash = Math.max(this.pumpBoostFlash, 0.9);
      return 'apex-air';
    }

    if (startledHerdCount > 0 && this.apexBleatCooldown <= 0) {
      this.apexBleatCooldown = 1.4;
      this.velocity.addScaledVector(this.forward, 3.6);
      this.pumpBoostFlash = Math.max(this.pumpBoostFlash, 0.7);
      return 'herd-taunt';
    }

    return 'normal';
  }

  /** Called when the player rams a solid herd goat or shoulders into one */
  public applyHerdBump(pushDir: THREE.Vector3, isRamHit: boolean): void {
    if (isRamHit) {
      // Crisp forward speed boost + surge flash for nailing a Headbutt Ram!
      this.velocity.addScaledVector(this.forward, 5.2);
      this.pumpBoostFlash = Math.max(this.pumpBoostFlash, 0.85);
    } else {
      // Gentle physical shoulder pushout (feels solid without killing your speed!)
      this.position.addScaledVector(pushDir, 0.14);
      this.velocity.addScaledVector(pushDir, 2.4);
    }
  }

  public enterFinishState(): void {
    this.finishedMode = true;
    this.bailedOut = false;
    this.outOfBounds = false;
  }

  /** Dramatic knockback wipeout when struck by a triggered rockslide boulder or avalanche slab */
  public triggerHazardWipeout(impactDir: THREE.Vector3): void {
    if (this.bailedOut || this.finishedMode) return;
    this.bailedOut = true;
    this.outOfBounds = false;
    this.bailTimer = 0;
    this.grounded = false;
    this.wallRunning = false;
    this.crouching = false;
    this.activeGroundPump = 0;
    this.flipVel = (Math.random() > 0.5 ? 1 : -1) * 9.5;
    this.spinVel = (Math.random() > 0.5 ? 1 : -1) * 11.0;
    this.velocity.copy(impactDir).normalize().multiplyScalar(17.5).addScaledVector(WORLD_UP, 8.8);
  }

  public step(
    dt: number,
    input: InputState,
    callbacks?: {
      onLand?: (e: LandingEvent) => void;
      onJump?: (e: JumpEvent) => void;
      onOutOfBounds?: () => void;
      onHeadbuttStart?: (side: -1 | 0 | 1) => void;
      onTrickWhoosh?: (e: TrickWhooshEvent) => void;
    },
  ): void {
    this.prevPosition.copy(this.position);
    this.prevForward.copy(this.forward);
    this.prevUp.copy(this.up);
    this.prevFlipAngle = this.flipAngle;
    this.prevSpinAngle = this.spinAngle;
    this.prevLandSpinOffset = this.landSpinOffset;
    this.prevLandFlipOffset = this.landFlipOffset;

    this.pumpBoostFlash = Math.max(0, this.pumpBoostFlash - dt * 1.9);
    this.justJumpedTimer = Math.max(0, this.justJumpedTimer - dt);
    this.headbuttTimer = Math.max(0, this.headbuttTimer - dt);
    if (this.headbuttTimer <= 0) {
      this.headbuttSide = 0;
    }
    this.headbuttCooldown = Math.max(0, this.headbuttCooldown - dt);
    this.bleatAnim = Math.max(0, this.bleatAnim - dt * 2.2);
    this.apexBleatCooldown = Math.max(0, this.apexBleatCooldown - dt);
    const targetHeadbuttAnim = this.headbuttTimer > 0 ? 1 : 0;
    this.headbuttAnim += (targetHeadbuttAnim - this.headbuttAnim) * Math.min(1, dt * 24);
    const targetHeadbuttSide = this.headbuttTimer > 0 ? this.headbuttSide : 0;
    this.headbuttSideAnim += (targetHeadbuttSide - this.headbuttSideAnim) * Math.min(1, dt * 26);
    if (this.headbuttTimer <= 0 && Math.abs(this.headbuttSideAnim) < 0.005) {
      this.headbuttSideAnim = 0;
    }

    if (this.bailedOut) {
      this.stepBailout(dt);
      return;
    }

    // Proper Finish Celebration Coast: smoothly decelerates goat in the finish meadow,
    // locking out player drive/jump/OOB so it can NEVER run off or loop!
    if (this.finishedMode) {
      this.crouching = false;
      this.crouchAmount *= Math.max(0, 1 - dt * 8);
      this.activeGroundPump = 0;
      if (this.grounded) {
        // Gentle celebratory braking right inside the Valley Finish Meadow
        this.velocity.multiplyScalar(Math.max(0, 1 - dt * 2.8));
        if (this.velocity.lengthSq() < 0.08) this.velocity.set(0, 0, 0);
      } else {
        this.velocity.y -= 28 * dt;
      }
      this.position.addScaledVector(this.velocity, dt);
      this.resolveCollisions(this.grounded);
      this.up.lerp(this.grounded ? this.groundNormal : WORLD_UP, Math.min(1, dt * 10)).normalize();
      this.forward.projectOnPlane(this.up);
      if (this.forward.lengthSq() > 0.001) this.forward.normalize();
      if (this.grounded) {
        this.gaitPhase += this.velocity.length() * 0.52 * dt;
      }
      return;
    }

    if (input.jumpJustPressed) {
      this.jumpBufferTimer = 0.14;
    } else {
      this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);
    }

    // Trigger Headbutt Ram (forward) or Directional Side-Swipe (left/right lateral horn whip!)
    if (input.headbuttJustPressed && this.headbuttCooldown <= 0) {
      const side: -1 | 0 | 1 = Math.abs(input.steer) > 0.35 ? (input.steer < 0 ? -1 : 1) : 0;
      this.headbuttSide = side;
      if (side === 0) {
        this.headbuttTimer = 0.28;
        this.headbuttCooldown = 0.55;
        this.velocity.addScaledVector(this.forward, this.grounded ? 4.8 : 3.2);
      } else {
        this.headbuttTimer = 0.26;
        this.headbuttCooldown = 0.48;
        this._right.crossVectors(this.forward, WORLD_UP);
        if (this._right.lengthSq() < 1e-5) {
          this._right.set(1, 0, 0);
        } else {
          this._right.normalize();
        }
        const sideImpulse = this.grounded ? 3.8 : 2.6;
        const fwdImpulse = this.grounded ? 2.2 : 1.6;
        this.velocity.addScaledVector(this._right, side * sideImpulse);
        this.velocity.addScaledVector(this.forward, fwdImpulse);
      }
      callbacks?.onHeadbuttStart?.(side);
    }

    this.crouching = input.crouchHeld;
    if (this.crouching) {
      this.recentCrouchTimer = 0.12;
    } else {
      this.recentCrouchTimer = Math.max(0, this.recentCrouchTimer - dt);
    }
    const targetCrouch = this.crouching ? 1 : 0;
    this.crouchAmount += (targetCrouch - this.crouchAmount) * Math.min(1, dt * 16);

    if (this.crouching && this.grounded) {
      this.jumpCharge = Math.min(1, this.jumpCharge + dt * 2.4);
    } else {
      this.jumpCharge = Math.max(0, this.jumpCharge - dt * 2.8);
    }

    const surfCfg = getSurfaceConfig(this.surface);
    const speed = this.velocity.length();
    const speedFactor = THREE.MathUtils.clamp(speed / 36, 0, 1);

    // Horizon-stabilized steering axis (80% WORLD_UP + 20% groundNormal)
    // Air steering turns smoothly and never gets hijacked by 360 spins!
    const turnRate =
      THREE.MathUtils.lerp(3.1, 1.55, speedFactor) *
      (this.grounded ? THREE.MathUtils.lerp(0.76, 1.15, surfCfg.lateralGrip) : 0.48);

    this.steerAngle += (input.steer - this.steerAngle) * Math.min(1, dt * 14);

    if (Math.abs(input.steer) > 0.01) {
      this._yawAxis
        .copy(WORLD_UP)
        .multiplyScalar(0.8)
        .addScaledVector(this.grounded ? this.groundNormal : WORLD_UP, 0.2)
        .normalize();
      this.forward.applyAxisAngle(this._yawAxis, -input.steer * turnRate * dt).normalize();
    }

    // Gentle drift heading alignment on slippery scree/snow
    if (this.grounded && speed > 5.0) {
      this._tmpA.copy(this.velocity).projectOnPlane(this.groundNormal);
      if (this._tmpA.lengthSq() > 1.0) {
        this._tmpA.normalize();
        const alignRate = surfCfg.lateralGrip < 0.6 ? 1.7 : 3.6;
        if (this._tmpA.dot(this.forward) > 0.3) {
          this.forward.lerp(this._tmpA, Math.min(1, dt * alignRate * 0.4)).normalize();
        }
      }
    }

    if (this.grounded) {
      this.stepGround(dt, input, surfCfg, speed);
    } else if (this.wallRunning) {
      this.activeGroundPump = Math.max(0, this.activeGroundPump - dt * 5.0);
      this.pumpReady = false;
      this.velocity.y = Math.max(-6.5, this.velocity.y - 13.5 * dt);
      this._tmpA.copy(this.forward).projectOnPlane(this.wallNormal).normalize();
      if (input.throttle > 0.01) {
        this.velocity.addScaledVector(this._tmpA, 14.0 * dt);
      }
      this.velocity.addScaledVector(this.wallNormal, -6.0 * dt);
      this.airTime = Math.min(this.airTime, 0.25);
    } else {
      this.stepAir(dt, input, callbacks?.onTrickWhoosh);
    }

    // Coyote windows for ledges & wall-kicks
    this.coyoteTimer = this.grounded ? 0.13 : Math.max(0, this.coyoteTimer - dt);
    this.wallCoyoteTimer = this.wallRunning ? 0.16 : Math.max(0, this.wallCoyoteTimer - dt);

    // Execute Athletic Goat Jump OR Repeatable Steep-Cliff Wall-Kick!
    if (this.jumpBufferTimer > 0 && (this.coyoteTimer > 0 || this.wallCoyoteTimer > 0)) {
      this.executeJump(surfCfg.jumpMul, input, callbacks?.onJump);
    }

    // Cap terminal velocity at 52 m/s (187 km/h!)
    const curSpd = this.velocity.length();
    if (curSpd > 52) {
      this.velocity.multiplyScalar(52 / curSpd);
    }

    this.position.addScaledVector(this.velocity, dt);

    const wasGrounded = this.grounded;
    const prevAirTime = this.airTime;
    // Dedicated vector (never aliased with _tmpA used inside resolveCollisions!)
    this._preImpactVel.copy(this.velocity);

    this.resolveCollisions(wasGrounded);

    // LANDING, TRICK STOMP EVALUATION & JUICY SLOPE-PUMPING SURGE!
    if (!wasGrounded && this.grounded && prevAirTime > 0.1) {
      const bailedOnLanding = this.evaluateLanding(callbacks?.onLand);
      this.airTime = 0;
      if (bailedOnLanding) return;
    } else if (this.grounded) {
      // Clear micro-hop airTime & smoothly decay any tiny residual air rotation
      this.airTime = 0;
      this.flipAngle *= Math.max(0, 1 - dt * 20);
      this.spinAngle *= Math.max(0, 1 - dt * 20);
      this.flipVel = 0;
      this.spinVel = 0;
      this.spinHoldTime = 0;
      this.flipHoldTime = 0;
      this.airTuckAmount = 0;
      this.preWoundAirTrick = false;
      this.spinWhooshHalf = 0;
      this.flipWhooshHalf = 0;

      // Critically-damped landing wind-out for crisp touchdown with zero wobble
      if (this.landSpinOffset !== 0 || this.landSpinVel !== 0) {
        this.landSpinVel += (-130 * this.landSpinOffset - 24 * this.landSpinVel) * dt;
        this.landSpinOffset += this.landSpinVel * dt;
        if (Math.abs(this.landSpinOffset) < 0.002 && Math.abs(this.landSpinVel) < 0.01) {
          this.landSpinOffset = 0;
          this.landSpinVel = 0;
        }
      }
      if (this.landFlipOffset !== 0 || this.landFlipVel !== 0) {
        this.landFlipVel += (-145 * this.landFlipOffset - 26 * this.landFlipVel) * dt;
        this.landFlipOffset += this.landFlipVel * dt;
        if (Math.abs(this.landFlipOffset) < 0.002 && Math.abs(this.landFlipVel) < 0.01) {
          this.landFlipOffset = 0;
          this.landFlipVel = 0;
        }
      }
    }

    // Visual UP vector: cleanly follows slope normal (clamped slightly for pleasant camera/rig feel)
    let targetUp = WORLD_UP;
    if (this.grounded) {
      targetUp = this.groundNormal;
    } else if (this.wallRunning) {
      targetUp = this._tmpA
        .copy(WORLD_UP)
        .multiplyScalar(0.55)
        .addScaledVector(this.wallNormal, 0.45)
        .normalize();
    }
    this.up.lerp(targetUp, Math.min(1, dt * (this.grounded ? 14 : 7))).normalize();

    // Keep forward orthogonal to up
    this.forward.projectOnPlane(this.up);
    if (this.forward.lengthSq() > 0.0001) {
      this.forward.normalize();
    } else {
      this.forward.set(0, 0, -1);
    }

    // Advance quadruped gait cycle
    if (this.grounded || this.wallRunning) {
      this.gaitPhase += (this.velocity.length() * 0.52 + 0.4) * dt;
    } else {
      this.gaitPhase += 1.5 * dt;
    }

    // Periodic checks: cliff exposure audio + FAST OUT-OF-BOUNDS FALL CHECK!
    this.exposureTick++;
    if (this.exposureTick % 6 === 0) {
      this.updateCliffExposure();
      const nearest = this.findNearestCached();
      const dropBelowTrack = nearest.sample.position.y - this.position.y;
      const farOffTrack = nearest.horizDistSq > (nearest.sample.width * 2.2 + 28) ** 2;
      // Trigger snappy out-of-bounds respawn as soon as you plummet > 22m below the cliff line!
      if (dropBelowTrack > 22 || (dropBelowTrack > 14 && farOffTrack)) {
        this.triggerBailout(true);
        callbacks?.onOutOfBounds?.();
      }
    }
  }

  private projectSlopeForward(): void {
    this._slopeForward.copy(this.forward).projectOnPlane(this.groundNormal);
    if (this._slopeForward.lengthSq() > 0.0001) {
      this._slopeForward.normalize();
    } else {
      this._slopeForward.copy(this.forward);
    }
  }

  private bendVelocityOntoPlane(normal: THREE.Vector3, vn: number): void {
    const speedBefore = this.velocity.length();
    this.velocity.addScaledVector(normal, -vn);
    const newLen = this.velocity.length();
    if (newLen > 0.2) {
      this.velocity.multiplyScalar(speedBefore / newLen);
    }
  }

  private computeSlopeDeg(normalY: number): number {
    return THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(normalY, -1, 1)));
  }

  private stepTrickAxis(
    angle: number,
    vel: number,
    holdTime: number,
    cmd: number,
    inertia: number,
    baseMaxVel: number,
    baseAccel: number,
    maxCap: number,
    phaseModAmp: number,
    dt: number,
  ): { angle: number; vel: number; holdTime: number } {
    let nextVel = vel;
    let nextHold = holdTime;

    if (Math.abs(cmd) > 0.22) {
      if (nextVel !== 0 && Math.sign(cmd) !== Math.sign(nextVel)) {
        // Counter-torque reversal: reset ramp and apply brisk braking torque
        nextHold = 0;
        nextVel += Math.sign(cmd) * ((baseAccel * 1.35) / inertia) * dt;
      } else {
        nextHold = Math.min(1.0, nextHold + dt);
        const u = THREE.MathUtils.clamp(nextHold / 0.34, 0, 1);
        const ramp = 0.2 + 0.8 * u * u;

        const targetVel = THREE.MathUtils.clamp((cmd * baseMaxVel) / inertia, -maxCap, maxCap);
        const diff = targetVel - nextVel;
        const headroom = Math.min(1, Math.abs(diff) / (baseMaxVel * 0.45) + 0.25);
        const maxStep = ((baseAccel * ramp) / inertia) * headroom * dt;
        nextVel += THREE.MathUtils.clamp(diff, -maxStep, maxStep);
      }
    } else {
      nextHold = Math.max(0, nextHold - dt * 6.0);
      const drag = THREE.MathUtils.lerp(2.2, 0.9, this.airTuckAmount);
      nextVel *= Math.max(0, 1 - drag * dt);

      // Damped spring landing-spot assist when within ~66 deg of upright
      const twoPi = Math.PI * 2;
      const err = Math.round(angle / twoPi) * twoPi - angle;
      if (Math.abs(err) < 1.15 && Math.abs(nextVel) < 6.5) {
        nextVel += (err * 18.0 - nextVel * 5.2) * dt;
      }
    }

    const speedBlend = THREE.MathUtils.clamp((Math.abs(nextVel) - 1.5) / 3.0, 0, 1);
    const phaseMul = 1 - phaseModAmp * speedBlend * Math.cos(angle);

    return {
      angle: angle + nextVel * phaseMul * dt,
      vel: nextVel,
      holdTime: nextHold,
    };
  }

  private findNearestCached(): NearestSampleResult {
    const res = this.course.findNearestSample(this.position, this._nearestOut);
    this._nearestOut = res;
    return res;
  }

  private stepGround(
    dt: number,
    input: InputState,
    surfCfg: ReturnType<typeof getSurfaceConfig>,
    speed: number,
  ): void {
    this.projectSlopeForward();
    this._right.crossVectors(this._slopeForward, this.groundNormal).normalize();

    const forwardPitch = this._slopeForward.y;
    const isSteep = this.slopeDeg > 24;
    this._gravSlope.set(0, -30.0, 0).projectOnPlane(this.groundNormal);

    const isDownhillPumpFace = forwardPitch < -0.14 && this.slopeDeg >= 15;
    this.pumpReady = isDownhillPumpFace && !this.crouching;

    let gravScale = surfCfg.downhillSlideBoost;
    if (isDownhillPumpFace && this.crouching) {
      gravScale *= 1.98;
      this.activeGroundPump = Math.min(1, this.activeGroundPump + dt * 5.0);
      this.velocity.addScaledVector(this._slopeForward, 7.5 * dt);
    } else {
      this.activeGroundPump = Math.max(0, this.activeGroundPump - dt * 4.5);
      if (
        (this.surface === SurfaceType.Granite || this.surface === SurfaceType.Turf) &&
        isSteep &&
        forwardPitch >= -0.08
      ) {
        const climbingEffort = Math.max(0, input.throttle) * 0.65 + (this.crouching ? 0.45 : 0);
        gravScale *= Math.max(0.18, 1.0 - climbingEffort * 0.82);
      }
    }

    this.velocity.addScaledVector(this._gravSlope, gravScale * dt);

    const maxSprintSpeed = this.crouching ? 31.0 : 27.5;
    const forwardSpeed = this.velocity.dot(this._slopeForward);

    if (input.throttle > 0.01) {
      const sprintHeadroom = Math.max(0.22, 1 - Math.max(0, forwardSpeed) / maxSprintSpeed);
      const climbBonus = forwardPitch > 0.15 ? 1.38 : 1.0;
      const accel = 30.0 * surfCfg.accelMul * climbBonus * (0.35 + 0.65 * sprintHeadroom);
      this.velocity.addScaledVector(this._slopeForward, input.throttle * accel * dt);
    } else if (input.throttle < -0.01) {
      const brake = 34.0 * (0.6 + 0.4 * surfCfg.lateralGrip);
      this.velocity.addScaledVector(this._slopeForward, input.throttle * brake * dt);
      if (forwardSpeed > 0 && this.velocity.dot(this._slopeForward) < 0) {
        this.velocity.addScaledVector(this._slopeForward, -this.velocity.dot(this._slopeForward));
      }
    }

    const lateralSpeed = this.velocity.dot(this._right);
    const steepSideGripBonus = isSteep && this.surface === SurfaceType.Granite ? 1.45 : 1.0;
    const gripStrength = (this.crouching ? 13.0 : 8.8) * surfCfg.lateralGrip * steepSideGripBonus;
    this.velocity.addScaledVector(this._right, -lateralSpeed * Math.min(1, gripStrength * dt));

    const dragCoeff = surfCfg.drag * (this.crouching ? 0.55 : 1.0);
    const aeroDrag = 0.0038 * speed * (this.crouching ? 0.58 : 1.0);
    this.velocity.multiplyScalar(Math.max(0, 1 - (dragCoeff + aeroDrag) * dt));

    const stickForce = this.crouching ? 18.0 : 9.0;
    this.velocity.addScaledVector(this.groundNormal, -stickForce * dt);
  }

  private stepAir(
    dt: number,
    input: InputState,
    onTrickWhoosh?: (e: TrickWhooshEvent) => void,
  ): void {
    this.activeGroundPump = Math.max(0, this.activeGroundPump - dt * 5.0);
    this.pumpReady = this.airTime > 0.16 && this.velocity.y < 1.5 && !this.crouching;
    this.velocity.y -= (this.crouching ? 52.0 : 31.5) * dt;
    this.airTime += dt;

    // Quickly decay any residual grounded wind-out once back in the air
    const airDecay = Math.max(0, 1 - dt * 18);
    this.landSpinOffset *= airDecay;
    this.landSpinVel *= airDecay;
    this.landFlipOffset *= airDecay;
    this.landFlipVel *= airDecay;

    // Smoothly track tuck state and conserve angular momentum (I1 * w1 = I2 * w2)
    const prevTuck = this.airTuckAmount;
    const targetTuck = this.crouching ? 1 : 0;
    this.airTuckAmount += (targetTuck - this.airTuckAmount) * Math.min(1, dt * 14);
    const prevSpinI = THREE.MathUtils.lerp(1.0, 0.68, prevTuck);
    const nextSpinI = THREE.MathUtils.lerp(1.0, 0.68, this.airTuckAmount);
    const prevFlipI = THREE.MathUtils.lerp(1.0, 0.72, prevTuck);
    const nextFlipI = THREE.MathUtils.lerp(1.0, 0.72, this.airTuckAmount);

    if (Math.abs(nextSpinI - prevSpinI) > 1e-5) {
      this.spinVel = THREE.MathUtils.clamp((this.spinVel * prevSpinI) / nextSpinI, -16.5, 16.5);
    }
    if (Math.abs(nextFlipI - prevFlipI) > 1e-5) {
      this.flipVel = THREE.MathUtils.clamp((this.flipVel * prevFlipI) / nextFlipI, -14.5, 14.5);
    }

    if (this.airTime > (this.preWoundAirTrick ? 0.05 : 0.12)) {
      const flipRes = this.stepTrickAxis(
        this.flipAngle,
        this.flipVel,
        this.flipHoldTime,
        input.airPitch,
        nextFlipI,
        10.0,
        34.0,
        14.5,
        0.18,
        dt,
      );
      this.flipAngle = flipRes.angle;
      this.flipVel = flipRes.vel;
      this.flipHoldTime = flipRes.holdTime;

      const spinRes = this.stepTrickAxis(
        this.spinAngle,
        this.spinVel,
        this.spinHoldTime,
        -input.airSpin,
        nextSpinI,
        12.0,
        38.0,
        16.5,
        0.2,
        dt,
      );
      this.spinAngle = spinRes.angle;
      this.spinVel = spinRes.vel;
      this.spinHoldTime = spinRes.holdTime;

      const spinHalves = Math.floor(Math.abs(this.spinAngle) / Math.PI);
      if (spinHalves > this.spinWhooshHalf && Math.abs(this.spinVel) > 2.2) {
        this.spinWhooshHalf = spinHalves;
        onTrickWhoosh?.({
          axis: 'spin',
          intensity: THREE.MathUtils.clamp(Math.abs(this.spinVel) / 13.5, 0.25, 1),
          halfTurns: spinHalves,
        });
      }

      const flipHalves = Math.floor(Math.abs(this.flipAngle) / Math.PI);
      if (flipHalves > this.flipWhooshHalf && Math.abs(this.flipVel) > 2.2) {
        this.flipWhooshHalf = flipHalves;
        onTrickWhoosh?.({
          axis: 'flip',
          intensity: THREE.MathUtils.clamp(Math.abs(this.flipVel) / 11.5, 0.25, 1),
          halfTurns: flipHalves,
        });
      }
    }

    this._tmpA.copy(this.forward).setY(0);
    if (this._tmpA.lengthSq() > 0.001) {
      this._tmpA.normalize();
      this._right.crossVectors(this._tmpA, WORLD_UP).normalize();
      this.velocity.addScaledVector(this._tmpA, input.throttle * 5.2 * dt);
      if (Math.abs(input.steer) > 0.05) {
        this.velocity.addScaledVector(this._right, input.steer * 12.5 * dt);
      }
    }
    this.velocity.multiplyScalar(Math.max(0, 1 - 0.04 * dt));
  }

  private executeJump(jumpMul: number, input: InputState, onJump?: (e: JumpEvent) => void): void {
    const steepWallKick = this.grounded && this.slopeDeg >= 40 && this.velocity.length() >= 6.0;
    const isWallKick = (!this.grounded && this.wallCoyoteTimer > 0) || steepWallKick;
    const chargeBonus = 1.0 + this.jumpCharge * 0.22;

    if (isWallKick) {
      const kickNormal = steepWallKick ? this.groundNormal : this.wallNormal;
      this._tmpA.copy(WORLD_UP).multiplyScalar(0.68).addScaledVector(kickNormal, 0.38).normalize();
    } else {
      this._tmpA
        .copy(WORLD_UP)
        .multiplyScalar(0.78)
        .addScaledVector(this.groundNormal, 0.22)
        .normalize();
    }

    const vn = this.velocity.dot(this._tmpA);
    if (vn < 0) {
      this.velocity.addScaledVector(this._tmpA, -vn);
    }
    if (this.velocity.y > 4.5) {
      this.velocity.y = 4.5;
    }

    if (isWallKick) {
      this.velocity.addScaledVector(this._tmpA, 10.6 * chargeBonus);
      this.velocity.addScaledVector(this.forward, 3.8);
      this.wallRunning = false;
      this.wallCoyoteTimer = 0;
    } else {
      this.velocity.addScaledVector(this._tmpA, 9.8 * jumpMul * chargeBonus);
      this.velocity.addScaledVector(this.forward, 1.8 * chargeBonus);
    }

    const usedCharge = this.jumpCharge;
    const hasPreSpin = Math.abs(input.airSpin) > 0.22;
    const hasPreFlip = Math.abs(input.airPitch) > 0.22;
    if (hasPreSpin) {
      this.spinVel = -input.airSpin * (1.4 + usedCharge * 1.2);
      this.spinHoldTime = 0.04;
    }
    if (hasPreFlip) {
      this.flipVel = input.airPitch * (1.2 + usedCharge * 1.0);
      this.flipHoldTime = 0.04;
    }
    this.preWoundAirTrick = hasPreSpin || hasPreFlip;
    this.spinWhooshHalf = 0;
    this.flipWhooshHalf = 0;

    this.coyoteTimer = 0;
    this.grounded = false;
    this.jumpBufferTimer = 0;
    this.justJumpedTimer = 0.15;
    this.jumpCharge = 0;

    onJump?.({
      position: this.position.clone(),
      charge: usedCharge,
      surface: this.surface,
      wallKick: isWallKick,
    });
  }

  private evaluateLanding(onLand?: (e: LandingEvent) => void): boolean {
    const impactNormalSpeed = Math.max(0, -this._preImpactVel.dot(this.groundNormal));
    const verticalFallSpeed = Math.max(0, -this._preImpactVel.y);
    const landSurf = getSurfaceConfig(this.surface);
    const pumpInputActive = this.crouching || this.recentCrouchTimer > 0;

    const twoPi = Math.PI * 2;
    const nearestFlipMultiple = Math.round(this.flipAngle / twoPi) * twoPi;
    const flipResidual = this.flipAngle - nearestFlipMultiple;
    const flipUprightErr = Math.abs(flipResidual);
    const nearestSpinMultiple = Math.round(this.spinAngle / twoPi) * twoPi;
    const spinResidual = this.spinAngle - nearestSpinMultiple;
    const attemptedFlip = Math.abs(this.flipAngle) > 1.35;
    const completedFlips = Math.floor((Math.abs(this.flipAngle) + 0.95) / twoPi);
    const completedSpins = Math.floor((Math.abs(this.spinAngle) + 1.05) / twoPi);
    const trickBail = attemptedFlip && flipUprightErr > 1.38;
    const willBail =
      trickBail || (impactNormalSpeed > 36 && !pumpInputActive && this.slopeDeg < 16);

    let trickLabel: string | null = null;
    let trickBoostKmh = 0;
    const trickCount = trickBail ? 0 : completedFlips + completedSpins;

    if (!trickBail && trickCount > 0) {
      const flipDir = this.flipAngle > 0 ? 'FRONTFLIP' : 'BACKFLIP';
      const flipStr =
        completedFlips >= 2
          ? `${completedFlips === 2 ? 'DOUBLE' : `${completedFlips}×`} ${flipDir}`
          : completedFlips === 1
            ? flipDir
            : '';
      const spinStr = completedSpins > 0 ? `${completedSpins * 360}` : '';
      trickLabel =
        flipStr && spinStr
          ? `${flipStr} ${spinStr}!`
          : flipStr
            ? `${flipStr}!`
            : `${spinStr} SPIN!`;
    }

    if (!willBail) {
      this.landSpinOffset = THREE.MathUtils.clamp(spinResidual, -0.85, 0.85);
      this.landSpinVel = THREE.MathUtils.clamp(this.spinVel * 0.15, -2.5, 2.5);
      this.prevLandSpinOffset = this.landSpinOffset;
      this.landFlipOffset = THREE.MathUtils.clamp(flipResidual, -0.35, 0.35);
      this.landFlipVel = THREE.MathUtils.clamp(this.flipVel * 0.12, -2.0, 2.0);
      this.prevLandFlipOffset = this.landFlipOffset;
    }

    this.flipAngle = 0;
    this.spinAngle = 0;
    this.flipVel = 0;
    this.spinVel = 0;
    this.spinHoldTime = 0;
    this.flipHoldTime = 0;
    this.airTuckAmount = 0;
    this.preWoundAirTrick = false;
    this.spinWhooshHalf = 0;
    this.flipWhooshHalf = 0;

    if (willBail) {
      this.triggerBailout(false);
      onLand?.({
        position: this.position.clone(),
        impactSpeed: impactNormalSpeed,
        surface: this.surface,
        pumped: false,
        pumpGainKmh: 0,
        bailed: true,
        trickBail,
        trickLabel: null,
        trickBoostKmh: 0,
        trickCount: 0,
      });
      return true;
    }

    const downhillDir = this._tmpB.set(0, -1, 0).projectOnPlane(this.groundNormal);
    this.projectSlopeForward();

    if (trickCount > 0) {
      const stompBoost = Math.min(13.5, 5.2 + (trickCount - 1) * 3.8);
      this.velocity.addScaledVector(this._slopeForward, stompBoost);
      trickBoostKmh = Math.round(stompBoost * 3.6);
      this.pumpBoostFlash = 1.0;
    }

    let pumped = false;
    let pumpGainKmh = 0;

    if (downhillDir.lengthSq() > 0.015) {
      downhillDir.normalize();
      const goingDownhill =
        this._slopeForward.y < -0.1 || downhillDir.dot(this._slopeForward) > 0.15;
      if (goingDownhill && this.slopeDeg >= 8) {
        const slopeFactor = THREE.MathUtils.clamp(this.slopeDeg / 28, 0.55, 1.55);
        const energy = Math.max(verticalFallSpeed, impactNormalSpeed);
        const pumpEfficiency = pumpInputActive ? 0.92 : 0.34;
        const boost = Math.min(
          18.0,
          energy * pumpEfficiency * slopeFactor * landSurf.landingRetention,
        );
        this._tmpA
          .copy(this._slopeForward)
          .multiplyScalar(0.75)
          .addScaledVector(downhillDir, 0.25)
          .normalize();
        this.velocity.addScaledVector(this._tmpA, boost);
        if (pumpInputActive && boost > 2.2) {
          pumped = true;
          pumpGainKmh = Math.round(boost * 3.6);
          this.pumpBoostFlash = 1.0;
        }
      }
    }

    onLand?.({
      position: this.position.clone(),
      impactSpeed: Math.max(impactNormalSpeed, verticalFallSpeed * 0.6),
      surface: this.surface,
      pumped,
      pumpGainKmh,
      bailed: false,
      trickBail: false,
      trickLabel,
      trickBoostKmh,
      trickCount,
    });
    return false;
  }

  private resolveTriangleContact(tri: THREE.Triangle, faceIndex: number): boolean {
    const r = this.bodyRadius;
    const cx = this.position.x;
    const cy = this.position.y + this._scSphereOy;
    const cz = this.position.z;

    tri.closestPointToPoint(this._tmpA.set(cx, cy, cz), this._triClosest);
    this._delta.set(cx, cy, cz).sub(this._triClosest);
    const distSq = this._delta.lengthSq();

    if (distSq < r * r) {
      tri.getNormal(this._tmpB);
      let pen: number;
      if (distSq > 1e-10) {
        const dist = Math.sqrt(distSq);
        pen = r - dist;
        this._normal.copy(this._delta).divideScalar(dist);
        if (this._normal.dot(this._tmpB) < 0) {
          this._normal.copy(this._tmpB);
        }
      } else {
        pen = r;
        this._normal.copy(this._tmpB);
      }

      if (!this._scHasFirstContact) {
        this._firstContactNormal.copy(this._normal);
        this._scHasFirstContact = true;
      } else if (this._firstContactNormal.dot(this._normal) < -0.3) {
        this._scPinchedInCrevice = true;
      }

      this.position.addScaledVector(this._normal, pen);

      if (this._normal.y < 0.3) {
        const hLen = Math.hypot(this._normal.x, this._normal.z);
        if (hLen > 0.01) {
          const nx = this._normal.x / hLen;
          const nz = this._normal.z / hLen;
          const vnH = this.velocity.x * nx + this.velocity.z * nz;
          if (vnH < 0) {
            this.velocity.x -= nx * vnH;
            this.velocity.z -= nz * vnH;
          }
        }
        if (this._normal.y < -0.15 && this.velocity.y > 0) {
          this.velocity.y *= 0.65;
        }
      } else if (this._normal.y < 0.78) {
        const vn = this.velocity.dot(this._normal);
        if (vn < 0) {
          this.velocity.addScaledVector(this._normal, -vn);
          if (this.justJumpedTimer <= 0 && -vn > 3.5 && this.velocity.y > 3.0) {
            this.velocity.y = Math.min(this.velocity.y, 3.0);
          }
        }
      } else {
        const vn = this.velocity.dot(this._normal);
        if (vn < 0) {
          this.velocity.addScaledVector(this._normal, -vn);
        }
      }

      if (this._normal.y >= 0.3 && this.justJumpedTimer <= 0) {
        this._scFoundGround = true;
        this._floorNormalSum.add(this._normal);
        if (this._normal.y > this._scBestGroundDot) {
          this._scBestGroundDot = this._normal.y;
          this._scBestSurface = this.course.getSurfaceForFace(faceIndex);
        }
      } else if (this._normal.y > -0.15 && this._normal.y < 0.3) {
        this._scFoundWall = true;
        this._wallNormalSum.add(this._normal);
      }
    }
    return false;
  }

  private resolveCollisions(wasGrounded: boolean): void {
    const bvh = this.course.bvh;
    const r = this.bodyRadius;
    const halfH = this.capsuleHalfHeight;

    this._scFoundGround = false;
    this._scBestGroundDot = -1;
    this._scBestSurface = this.surface;
    this._floorNormalSum.set(0, 0, 0);

    this._scFoundWall = false;
    this._wallNormalSum.set(0, 0, 0);
    this._scHasFirstContact = false;
    this._scPinchedInCrevice = false;

    for (let iter = 0; iter < 2; iter++) {
      for (let s = 0; s < this.sphereOffsetsY.length; s++) {
        const oy = this.sphereOffsetsY[s];
        this._scSphereOy = oy;
        const cx = this.position.x;
        const cy = this.position.y + oy;
        const cz = this.position.z;

        this._box.min.set(cx - r, cy - r, cz - r);
        this._box.max.set(cx + r, cy + r, cz + r);

        bvh.shapecast(this._shapecastCallbacks);
      }
    }

    if (this._scPinchedInCrevice) {
      const { sample } = this.findNearestCached();
      this._tmpA.subVectors(sample.position, this.position);
      this._tmpA.y = 0;
      if (this._tmpA.lengthSq() > 0.01) {
        this._tmpA.normalize();
        this.position.addScaledVector(this._tmpA, 0.25);
        this.position.y += 0.14;
      }
    }

    if (this._scFoundWall && this._wallNormalSum.lengthSq() > 0.001) {
      this.wallNormal.copy(this._wallNormalSum).normalize();
      const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
      if (!this._scFoundGround && horizSpeed > 8.5 && this.justJumpedTimer <= 0) {
        this.wallRunning = true;
        this._right.crossVectors(this.forward, WORLD_UP).normalize();
        this.wallSide = this.wallNormal.dot(this._right) > 0 ? -1 : 1;
      } else {
        this.wallRunning = false;
        this.wallSide = 0;
      }
    } else {
      this.wallRunning = false;
      this.wallSide = 0;
    }

    if (this._scFoundGround && this._floorNormalSum.lengthSq() > 0.0001) {
      this.grounded = true;
      this.groundNormal.copy(this._floorNormalSum).normalize();
      this.surface = this._scBestSurface;
      this.slopeDeg = this.computeSlopeDeg(this.groundNormal.y);
      if (wasGrounded && this.justJumpedTimer <= 0) {
        const vn = this.velocity.dot(this.groundNormal);
        if (this.groundNormal.y >= 0.64 && vn > 0 && vn < 15.0) {
          this.bendVelocityOntoPlane(this.groundNormal, vn);
        } else if (this.groundNormal.y < 0.64 && vn > 0 && vn < 10.0) {
          this.velocity.addScaledVector(this.groundNormal, -vn * 0.85);
        }
      }
      return;
    }

    if (wasGrounded && this.justJumpedTimer <= 0) {
      const probeDir = this._rayDir
        .copy(this.groundNormal)
        .multiplyScalar(-0.55)
        .addScaledVector(WORLD_UP, -0.45)
        .normalize();

      const feetOffset = halfH + r;
      this._rayOrigin.copy(this.position).addScaledVector(probeDir, feetOffset - 0.35);
      this._ray.set(this._rayOrigin, probeDir);

      const hit = bvh.raycastFirst(this._ray, THREE.FrontSide);
      const snapReach = this.crouching ? 1.85 : 1.55;
      if (hit && hit.distance <= 0.35 + snapReach && hit.face) {
        const n = hit.face.normal;
        const liftOut = this.velocity.dot(n);
        const maxCrestHold = this.crouching ? 24.0 : 16.5;

        if (n.y >= 0.3 && n.dot(this.groundNormal) > 0.48 && liftOut < maxCrestHold) {
          this.position.copy(hit.point).addScaledVector(probeDir, -(feetOffset - 0.02));
          this.bendVelocityOntoPlane(n, liftOut);
          this.grounded = true;
          this.groundNormal.copy(n).normalize();
          this.surface = this.course.getSurfaceForFace(hit.faceIndex ?? -1);
          this.slopeDeg = this.computeSlopeDeg(this.groundNormal.y);
          return;
        }
      }
    }

    this.grounded = false;
  }

  private updateCliffExposure(): void {
    this._right.crossVectors(this.forward, WORLD_UP).normalize();
    let maxDrop = 0;

    for (let i = 0; i < this.sideSigns.length; i++) {
      this._rayOrigin.copy(this.position).addScaledVector(this._right, this.sideSigns[i] * 5.2);
      this._rayOrigin.y += 1.0;
      this._rayDir.set(0, -1, 0);
      this._ray.set(this._rayOrigin, this._rayDir);
      const hit = this.course.bvh.raycastFirst(this._ray, THREE.FrontSide);
      const drop = hit ? hit.distance : 180;
      if (drop > maxDrop) maxDrop = drop;
    }

    this.exposureHeight = THREE.MathUtils.clamp(maxDrop, 0, 180);
  }

  private triggerBailout(isOutOfBounds: boolean): void {
    this.bailedOut = true;
    this.outOfBounds = isOutOfBounds;
    this.bailTimer = 0;
    this.grounded = false;
    this.wallRunning = false;
    if (!isOutOfBounds) {
      this.velocity.y = Math.max(this.velocity.y, 4.0);
    }
  }

  private stepBailout(dt: number): void {
    this.bailTimer += dt;
    if (this.outOfBounds) {
      // Gentle slow-mo drift during brief 0.55s reset flash (no ugly tumbling down 400m!)
      this.velocity.multiplyScalar(Math.max(0, 1 - 3.5 * dt));
      this.position.addScaledVector(this.velocity, dt * 0.35);
      return;
    }
    this.velocity.y -= 26 * dt;
    this.velocity.multiplyScalar(Math.max(0, 1 - 1.2 * dt));
    this.position.addScaledVector(this.velocity, dt);
    this.resolveCollisions(false);
    // Keep bailed-out goat visually tumbling instead of leaking grounded/wallRunning state
    this.grounded = false;
    this.wallRunning = false;
    this.wallSide = 0;
    this.flipAngle += this.flipVel * dt;
    this.spinAngle += this.spinVel * dt;
    this.up.applyAxisAngle(this.forward, dt * 5.5).normalize();
  }

  public getInterpolatedSnapshot(alpha: number, out: GoatPhysicsSnapshot): void {
    out.position.lerpVectors(this.prevPosition, this.position, alpha);
    out.velocity.copy(this.velocity);
    out.forward.lerpVectors(this.prevForward, this.forward, alpha).normalize();
    out.up.lerpVectors(this.prevUp, this.up, alpha).normalize();
    out.speed = this.velocity.length();
    out.grounded = this.grounded;
    out.crouching = this.crouching;
    out.crouchAmount = this.crouchAmount;
    out.jumpCharge = this.jumpCharge;
    out.pumpBoostFlash = Math.max(this.pumpBoostFlash, this.activeGroundPump * 0.55);
    out.pumpingNow = this.activeGroundPump > 0.1;
    out.pumpReady = this.pumpReady;
    out.slopeDeg = this.slopeDeg;
    out.surface = this.surface;
    out.groundNormal.copy(this.groundNormal);
    out.wallRunning = this.wallRunning;
    out.wallNormal.copy(this.wallNormal);
    out.wallSide = this.wallSide;
    out.steerAngle = this.steerAngle;
    out.bailedOut = this.bailedOut;
    out.outOfBounds = this.outOfBounds;
    out.bailTimer = this.bailTimer;
    out.airTime = this.airTime;
    out.gaitPhase = this.gaitPhase;
    out.headbuttAnim = this.headbuttAnim;
    out.headbuttSide = this.headbuttSide;
    out.headbuttSideAnim = this.headbuttSideAnim;
    out.bleatAnim = this.bleatAnim;
    out.apexBleatReady =
      !this.grounded &&
      !this.bailedOut &&
      !this.finishedMode &&
      this.airTime >= 0.22 &&
      this.velocity.y > -8 &&
      this.apexBleatCooldown <= 0;
    out.flipAngle = THREE.MathUtils.lerp(this.prevFlipAngle, this.flipAngle, alpha);
    out.spinAngle = THREE.MathUtils.lerp(this.prevSpinAngle, this.spinAngle, alpha);
    out.flipVel = this.flipVel;
    out.spinVel = this.spinVel;
    out.landSpinOffset = THREE.MathUtils.lerp(this.prevLandSpinOffset, this.landSpinOffset, alpha);
    out.landFlipOffset = THREE.MathUtils.lerp(this.prevLandFlipOffset, this.landFlipOffset, alpha);
    out.exposureHeight = this.exposureHeight;
  }
}
