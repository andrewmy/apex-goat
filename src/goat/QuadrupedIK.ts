import * as THREE from 'three';
import { GoatPhysicsSnapshot, SurfaceType } from '../types';
import { CourseCollision } from '../world/AlpineCourse';
import { GoatRig, LegJoints } from './GoatRig';

export const GAIT_PHASE_OFFSETS: readonly [number, number, number, number] = [
  0.0, 0.22, 0.52, 0.74,
];

const _basisRight = new THREE.Vector3();
const _basisOrthoUp = new THREE.Vector3();
const _basisNegFwd = new THREE.Vector3();
const _basisMat = new THREE.Matrix4();

/**
 * Zero-GC orthonormal orientation quaternion from forward (-Z) and up (+Y) vectors.
 * Safely handles collinear or zero inputs without producing NaN.
 */
export function orientFromForwardUp(
  forward: THREE.Vector3,
  up: THREE.Vector3,
  outQuat: THREE.Quaternion,
): THREE.Quaternion {
  _basisNegFwd.copy(forward);
  if (_basisNegFwd.lengthSq() < 1e-6) {
    _basisNegFwd.set(0, 0, -1);
  } else {
    _basisNegFwd.normalize();
  }

  _basisRight.crossVectors(_basisNegFwd, up);
  if (_basisRight.lengthSq() < 1e-6) {
    // Fallback axis perpendicular to forward when forward and up are collinear
    const altX = Math.abs(_basisNegFwd.x) < 0.9 ? 1 : 0;
    const altZ = altX === 0 ? 1 : 0;
    _basisOrthoUp.set(altX, 0, altZ);
    _basisRight.crossVectors(_basisNegFwd, _basisOrthoUp);
  }
  _basisRight.normalize();
  _basisOrthoUp.crossVectors(_basisRight, _basisNegFwd).normalize();
  _basisNegFwd.negate();

  _basisMat.makeBasis(_basisRight, _basisOrthoUp, _basisNegFwd);
  return outQuat.setFromRotationMatrix(_basisMat);
}

export interface HoofStepEvent {
  position: THREE.Vector3;
  surface: SurfaceType;
  intensity: number;
}

interface LegRuntime {
  phaseOffset: number;
  wasSwing: boolean;
}

/**
 * Procedural 4-Leg Predictive Raycast IK + Spine/Neck/Head Stabilization.
 * Snaps hooves onto actual rock ledges & steep cliff faces via the course BVH,
 * and triggers HoofStepEvents for material-aware clack audio and pebble bursts.
 */
export class QuadrupedIK {
  private readonly rig: GoatRig;
  private readonly course: Pick<CourseCollision, 'bvh' | 'getSurfaceForFace'>;
  private readonly legStates: LegRuntime[];

  private readonly _ray = new THREE.Ray();
  private readonly _hipWorld = new THREE.Vector3();
  private readonly _targetWorld = new THREE.Vector3();
  private readonly _targetLocal = new THREE.Vector3();
  private readonly _down = new THREE.Vector3();
  private readonly _invBodyMat = new THREE.Matrix4();
  private readonly _stepEvent: HoofStepEvent = {
    position: new THREE.Vector3(),
    surface: SurfaceType.Granite,
    intensity: 0.5,
  };

  constructor(rig: GoatRig, course: Pick<CourseCollision, 'bvh' | 'getSurfaceForFace'>) {
    this.rig = rig;
    this.course = course;

    this.legStates = GAIT_PHASE_OFFSETS.map((phaseOffset) => ({
      phaseOffset,
      wasSwing: false,
    }));
  }

  public update(
    dt: number,
    snap: GoatPhysicsSnapshot,
    onHoofStep?: (e: HoofStepEvent) => void,
  ): void {
    // 1. Place rig root at interpolated physics position (feet level = pos - 0.84m)
    const feetOffset = 0.84;
    this.rig.root.position.copy(snap.position).addScaledVector(snap.up, -feetOffset);
    orientFromForwardUp(snap.forward, snap.up, this.rig.root.quaternion);

    // 2. Dynamic body suspension (crouch compression, gallop bounce, steer/wall-run lean)
    const speedNorm = THREE.MathUtils.clamp(snap.speed / 38, 0, 1);
    const gallopBounce =
      snap.grounded || snap.wallRunning
        ? Math.sin(snap.gaitPhase * Math.PI * 2) * (0.04 + 0.065 * speedNorm)
        : 0;
    const crouchDrop = snap.crouchAmount * 0.24;

    this.rig.bodyPivot.position.y = 0.88 - crouchDrop + gallopBounce;
    const wallLean = snap.wallRunning ? -snap.wallSide * 0.42 : 0;
    const spinVelNorm = !snap.grounded ? THREE.MathUtils.clamp(snap.spinVel / 10, -1, 1) : 0;
    const flipVelNorm = !snap.grounded ? THREE.MathUtils.clamp(snap.flipVel / 9, -1, 1) : 0;
    const spinBank = spinVelNorm * 0.09;
    const swipe = snap.headbuttSideAnim;
    const swipeAbs = Math.abs(swipe);
    const fwdRam = snap.headbuttAnim * (1 - swipeAbs * 0.75);
    this.rig.bodyPivot.rotation.z =
      -snap.steerAngle * (0.15 + 0.16 * speedNorm) + wallLean + spinBank - swipe * 0.34;

    // Pitch body subtly during gallop, aerial dive tuck, headbutt charge, or FULL 360° mid-air flips & spins!
    const aerialDivePitch = !snap.grounded && snap.crouching ? -0.35 : 0;
    const airPitch = snap.grounded
      ? Math.cos(snap.gaitPhase * Math.PI * 2) * 0.08 * speedNorm
      : THREE.MathUtils.clamp(snap.velocity.y * 0.03, -0.45, 0.45) + aerialDivePitch;
    // Note: in Three.js local space (-Z forward), negative X rotation pitches nose DOWN (frontflip!)
    this.rig.bodyPivot.rotation.order = 'YXZ';
    this.rig.bodyPivot.rotation.y = snap.grounded ? snap.landSpinOffset : snap.spinAngle;
    this.rig.bodyPivot.rotation.x =
      airPitch -
      snap.crouchAmount * 0.1 -
      fwdRam * 0.22 -
      (snap.grounded ? snap.landFlipOffset : snap.flipAngle);

    // Neck & Head lunge forward on Headbutt Ram, whip laterally on Side-Swipe, tilt on Bleat, and subtly lead spins/flips!
    this.rig.neckPivot.rotation.y = spinVelNorm * 0.06 - swipe * 0.72;
    this.rig.neckPivot.rotation.x =
      -fwdRam * 0.52 - swipeAbs * 0.14 + snap.bleatAnim * 0.28 - flipVelNorm * 0.05;
    this.rig.neckPivot.position.z = -0.45 - fwdRam * 0.16 - swipeAbs * 0.08;

    // 3. Head & Horn Stabilization + Subtle Spin Lead / Landing Spotting
    const twoPi = Math.PI * 2;
    const spinRem = !snap.grounded
      ? snap.spinAngle - Math.round(snap.spinAngle / twoPi) * twoPi
      : snap.landSpinOffset;
    const spotYaw = !snap.grounded
      ? -Math.sin(spinRem) * 0.12
      : -THREE.MathUtils.clamp(snap.landSpinOffset, -0.6, 0.6) * 0.2;

    const baseHeadYaw = THREE.MathUtils.clamp(
      -snap.steerAngle * 0.42 + spinVelNorm * 0.14 + spotYaw,
      -0.45,
      0.45,
    );
    const targetHeadYaw = THREE.MathUtils.clamp(baseHeadYaw - swipe * 0.35, -0.95, 0.95);
    const slopePitchComp = THREE.MathUtils.clamp((snap.slopeDeg / 90) * 0.45, -0.35, 0.45);
    const targetHeadPitch =
      -airPitch * 0.65 +
      slopePitchComp * 0.35 +
      Math.sin(snap.gaitPhase * Math.PI * 2 + 0.4) * 0.045 * speedNorm -
      fwdRam * 0.45 -
      swipeAbs * 0.18 +
      snap.bleatAnim * 0.38 -
      flipVelNorm * 0.11;
    const targetHeadRoll = snap.steerAngle * 0.18 + swipe * 0.48;

    const smooth = Math.min(1, dt * 16);
    this.rig.headPivot.rotation.y += (targetHeadYaw - this.rig.headPivot.rotation.y) * smooth;
    this.rig.headPivot.rotation.x += (targetHeadPitch - this.rig.headPivot.rotation.x) * smooth;
    this.rig.headPivot.rotation.z += (targetHeadRoll - this.rig.headPivot.rotation.z) * smooth;

    // Wind-pinned ears & bouncy tail!
    const earSweep = 0.18 + speedNorm * 0.68;
    const earFlutter = Math.sin(snap.gaitPhase * 12) * 0.07 * speedNorm;
    this.rig.leftEar.rotation.y = -earSweep + earFlutter;
    this.rig.rightEar.rotation.y = earSweep - earFlutter;
    this.rig.leftEar.rotation.z = 0.12 - speedNorm * 0.22;
    this.rig.rightEar.rotation.z = -0.12 + speedNorm * 0.22;
    this.rig.tailPivot.rotation.y = -spinVelNorm * 0.18;
    this.rig.tailPivot.rotation.x =
      0.25 +
      Math.sin(snap.gaitPhase * 9) * 0.22 +
      Math.abs(spinVelNorm) * 0.08 +
      flipVelNorm * 0.07;

    // Update world matrices so hip transforms are accurate for raycast IK
    this.rig.root.updateMatrixWorld(true);
    this._invBodyMat.copy(this.rig.bodyPivot.matrixWorld).invert();

    // 4. Solve 4-Leg Predictive Raycast IK (projects into wall when wall-running!)
    if (snap.wallRunning) {
      this._down.copy(snap.wallNormal).negate();
    } else {
      this._down.copy(snap.up).negate();
    }
    const strideLen = THREE.MathUtils.lerp(0.14, 0.56, speedNorm);
    const liftHeight = THREE.MathUtils.lerp(0.08, 0.28, speedNorm);

    for (let i = 0; i < this.rig.legs.length; i++) {
      const leg = this.rig.legs[i];
      const st = this.legStates[i];
      const cycle = (snap.gaitPhase + st.phaseOffset) % 1;
      const isSwing = cycle < 0.45;

      leg.hip.getWorldPosition(this._hipWorld);

      if (!snap.grounded && !snap.wallRunning) {
        // Mid-air pose: tucked tight when diving/spinning rapidly, stretched when soaring!
        const rotSpeedNorm = THREE.MathUtils.clamp(
          (Math.abs(snap.spinVel) + Math.abs(snap.flipVel)) / 12,
          0,
          1,
        );
        const tuckScale = (snap.crouching ? 0.55 : 1.0) * (1 - rotSpeedNorm * 0.1);
        const reach = (leg.isFront ? -0.34 : 0.36) * tuckScale;
        const spinTuckLift = rotSpeedNorm * 0.04;
        const legX =
          leg.hipLocalOffset.x * (snap.crouching ? 0.9 : 1.0) +
          (leg.isFront ? 1 : -1) * spinVelNorm * 0.03;
        const tuck = leg.isFront
          ? -0.44 +
            (snap.crouching ? 0.14 : 0) +
            THREE.MathUtils.clamp(snap.velocity.y * 0.015, -0.15, 0.18)
          : -0.56 +
            (snap.crouching ? 0.16 : 0) -
            THREE.MathUtils.clamp(snap.velocity.y * 0.015, -0.12, 0.15);
        this._targetLocal.set(legX, tuck + spinTuckLift, leg.hipLocalOffset.z + reach);
        this.solveTwoBoneLeg(leg, this._targetLocal);
        st.wasSwing = true;
        continue;
      }

      // Compute ideal foot target along forward stride cycle
      const swingProgress = isSwing ? cycle / 0.45 : (cycle - 0.45) / 0.55;
      const strideOffset = isSwing
        ? THREE.MathUtils.lerp(-strideLen * 0.65, strideLen * 0.9, swingProgress)
        : THREE.MathUtils.lerp(strideLen * 0.9, -strideLen * 0.65, swingProgress);

      // Probe cliff BVH underneath predicted hoof position
      const probeStart = this._targetWorld
        .copy(this._hipWorld)
        .addScaledVector(snap.forward, strideOffset)
        .addScaledVector(snap.up, 0.35);

      this._ray.set(probeStart, this._down);
      const hit = this.course.bvh.raycastFirst(this._ray, THREE.FrontSide);

      if (hit && hit.distance < 1.75) {
        this._targetWorld.copy(hit.point);
        if (isSwing) {
          const arc = Math.sin(swingProgress * Math.PI) * liftHeight;
          this._targetWorld.addScaledVector(snap.up, arc);
        } else if (st.wasSwing && snap.speed > 1.8 && onHoofStep) {
          this._stepEvent.position.copy(hit.point);
          this._stepEvent.surface = this.course.getSurfaceForFace(hit.faceIndex ?? -1);
          this._stepEvent.intensity = THREE.MathUtils.clamp(0.28 + speedNorm * 0.85, 0.25, 1.0);
          onHoofStep(this._stepEvent);
        }
      } else {
        // Fallback under hip if hovering off a razor ledge edge
        this._targetWorld
          .copy(this._hipWorld)
          .addScaledVector(snap.up, -0.74)
          .addScaledVector(snap.forward, strideOffset * 0.5);
      }

      st.wasSwing = isSwing;

      // Convert target into bodyPivot local space & solve 2-bone IK in sagittal (Y-Z) plane
      this._targetLocal.copy(this._targetWorld).applyMatrix4(this._invBodyMat);
      if (swipeAbs > 0.05 && leg.isFront) {
        if (leg.hipLocalOffset.x * swipe > 0) {
          this._targetLocal.x += swipe * 0.18;
          this._targetLocal.z -= swipeAbs * 0.12;
        } else {
          this._targetLocal.y += swipeAbs * 0.08;
        }
      }
      this.solveTwoBoneLeg(leg, this._targetLocal);
    }
  }

  /** Analytical 2-bone IK solver in the leg's local sagittal plane */
  private solveTwoBoneLeg(leg: LegJoints, targetInBody: THREE.Vector3): void {
    const dx = targetInBody.x - leg.hipLocalOffset.x;
    const dy = targetInBody.y - leg.hipLocalOffset.y;
    const dz = targetInBody.z - leg.hipLocalOffset.z;

    const L1 = leg.upperLen;
    const L2 = leg.lowerLen;
    const maxReach = (L1 + L2) * 0.98;
    const minReach = Math.abs(L1 - L2) + 0.08;

    const dist = THREE.MathUtils.clamp(Math.sqrt(dy * dy + dz * dz), minReach, maxReach);

    // Base angle from straight down (-Y) toward forward (-Z)
    const baseAngle = Math.atan2(-dz, -dy);

    // Law of cosines for shoulder/hip flexion & knee/hock bend
    const cosA = THREE.MathUtils.clamp((L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist), -1, 1);
    const angleA = Math.acos(cosA);

    const cosB = THREE.MathUtils.clamp((L1 * L1 + L2 * L2 - dist * dist) / (2 * L1 * L2), -1, 1);
    const kneeInterior = Math.acos(cosB);

    // Front knees bend slightly backward, hind hocks bend forward-backward
    const bendSign = leg.isFront ? 1 : -1;
    const hipPitch = baseAngle + bendSign * angleA;
    const kneePitch = -bendSign * (Math.PI - kneeInterior);

    leg.upper.rotation.x = hipPitch;
    leg.upper.rotation.z = THREE.MathUtils.clamp(dx * 0.85, -0.35, 0.35);
    leg.lower.rotation.x = kneePitch;
  }
}
