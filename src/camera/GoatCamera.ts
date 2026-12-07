import * as THREE from 'three';
import { GoatRig } from '../goat/GoatRig';
import { GoatPhysicsSnapshot } from '../types';
import { AlpineCourse } from '../world/AlpineCourse';

export type CameraMode = 'chase' | 'gopro';

const WORLD_UP = new THREE.Vector3(0, 1, 0);

/**
 * Dual-mode alpine camera:
 * - 'chase' (Default): Crisp, ultra-readable Steep/Trackmania action chase cam that
 *   elevates cleanly over crests and tilts down on steep drops so upcoming ledges &
 *   roller landing slopes are always crystal clear.
 * - 'gopro' (Toggle with C): Elevated, gimbal-stabilized dorsal GoPro cam mounted high
 *   behind the horns & ears (decoupled from vertical hoof bob) so the horns frame the
 *   bottom edge without obscuring the cliff line ahead.
 */
export class GoatCamera {
  public readonly camera: THREE.PerspectiveCamera;
  public mode: CameraMode = 'chase';

  private smoothedPos = new THREE.Vector3();
  private smoothedLook = new THREE.Vector3();
  private smoothedUp = new THREE.Vector3(0, 1, 0);
  private shakeIntensity = 0;
  private initialized = false;
  private victoryOrbitAngle = 0;
  public victoryOrbit = false;
  private startOrbitTime = 0;
  public startOrbit = false;

  private readonly _mountPos = new THREE.Vector3();
  private readonly _lookTarget = new THREE.Vector3();
  private readonly _desiredPos = new THREE.Vector3();
  private readonly _desiredUp = new THREE.Vector3();
  private readonly _velDir = new THREE.Vector3();
  private readonly _velNorm = new THREE.Vector3();
  private readonly _right = new THREE.Vector3();
  private readonly _ray = new THREE.Ray();
  private readonly _anchor = new THREE.Vector3();
  private readonly _camToDesired = new THREE.Vector3();
  private readonly _outwardBias = new THREE.Vector3();
  private readonly _hitNormal = new THREE.Vector3();

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(80, aspect, 0.08, 4200);
  }

  public toggleMode(rig: GoatRig): CameraMode {
    return this.setMode(this.mode === 'chase' ? 'gopro' : 'chase', rig);
  }

  public setMode(mode: CameraMode, rig: GoatRig): CameraMode {
    this.mode = mode;
    rig.setFirstPersonMode(this.mode === 'gopro' && !this.startOrbit && !this.victoryOrbit);
    if (!this.startOrbit) {
      this.initialized = false;
    }
    return this.mode;
  }

  public addShake(amount: number): void {
    this.shakeIntensity = Math.min(1.0, this.shakeIntensity + amount);
  }

  public reset(preserveSmooth = false): void {
    if (!preserveSmooth) {
      this.initialized = false;
    }
    this.shakeIntensity = 0;
    this.victoryOrbit = false;
    this.victoryOrbitAngle = 0;
  }

  public resize(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  private clampAgainstCliff(
    anchorPos: THREE.Vector3,
    desiredPos: THREE.Vector3,
    course: AlpineCourse | undefined,
    clearance: number,
    normalNudge: number,
  ): void {
    if (!course) return;
    this._anchor.copy(anchorPos).addScaledVector(WORLD_UP, 0.95);
    this._camToDesired.subVectors(desiredPos, this._anchor);
    const targetDist = this._camToDesired.length();
    if (targetDist <= 0.1) return;

    this._camToDesired.divideScalar(targetDist);
    this._ray.set(this._anchor, this._camToDesired);
    const hit = course.bvh.raycastFirst(this._ray, THREE.DoubleSide);
    if (!hit || hit.distance >= targetDist + clearance) return;

    // Never place camera behind the hit point (fixes close walls < 1.35m)
    const maxSafe = Math.max(0.15, hit.distance - 0.12);
    const safeDist = Math.min(maxSafe, Math.max(0.35, hit.distance - clearance));
    desiredPos.copy(this._anchor).addScaledVector(this._camToDesired, safeDist);

    if (normalNudge > 0 && hit.face) {
      this._hitNormal.copy(hit.face.normal);
      // On DoubleSide backface hits, flip normal so we push OUT of rock, never deeper into it
      if (this._hitNormal.dot(this._camToDesired) > 0) {
        this._hitNormal.negate();
      }
      desiredPos.addScaledVector(this._hitNormal, Math.min(normalNudge, hit.distance * 0.25));
    }
  }

  private applySmoothedPose(
    desiredPos: THREE.Vector3,
    desiredLook: THREE.Vector3,
    desiredUp: THREE.Vector3,
    targetFov: number,
    posRate: number,
    lookRate: number,
    upRate: number,
    fovRate: number,
    dt: number,
    shake = 0,
  ): void {
    if (!this.initialized) {
      this.smoothedPos.copy(desiredPos);
      this.smoothedLook.copy(desiredLook);
      this.smoothedUp.copy(desiredUp);
      if (Math.abs(targetFov - this.camera.fov) > 1e-4) {
        this.camera.fov = targetFov;
        this.camera.updateProjectionMatrix();
      }
      this.initialized = true;
    } else {
      this.smoothedPos.lerp(desiredPos, Math.min(1, dt * posRate));
      this.smoothedLook.lerp(desiredLook, Math.min(1, dt * lookRate));
      this.smoothedUp.lerp(desiredUp, Math.min(1, dt * upRate)).normalize();
      const nextFov = this.camera.fov + (targetFov - this.camera.fov) * Math.min(1, dt * fovRate);
      if (Math.abs(nextFov - this.camera.fov) > 1e-4) {
        this.camera.fov = nextFov;
        this.camera.updateProjectionMatrix();
      }
    }

    this.camera.position.copy(this.smoothedPos);
    if (shake > 0.001) {
      this.camera.position.x += (Math.random() - 0.5) * shake;
      this.camera.position.y += (Math.random() - 0.5) * shake;
      this.camera.position.z += (Math.random() - 0.5) * shake;
    }
    this.camera.up.copy(this.smoothedUp);
    this.camera.lookAt(this.smoothedLook);
  }

  private computeRightFromDir(dir: THREE.Vector3): void {
    this._right.crossVectors(dir, WORLD_UP);
    if (this._right.lengthSq() < 1e-5) {
      this._right.set(1, 0, 0);
    } else {
      this._right.normalize();
    }
  }

  public update(dt: number, snap: GoatPhysicsSnapshot, rig: GoatRig, course?: AlpineCourse): void {
    if (this.startOrbit) {
      rig.setFirstPersonMode(false);
      this.startOrbitTime += dt;
      const isPortrait = this.camera.aspect < 1;
      const sway = Math.sin(this.startOrbitTime * 0.28);
      const radius = isPortrait ? 5.9 : 4.8;
      const azimuth = 0.72 + sway * 0.42;

      this._velDir.copy(snap.forward).setY(0);
      if (this._velDir.lengthSq() < 0.001) {
        this._velDir.set(0, 0, -1);
      } else {
        this._velDir.normalize();
      }
      this.computeRightFromDir(this._velDir);

      const backDist = Math.cos(azimuth) * radius;
      const sideDist = Math.sin(azimuth) * radius;
      const heightOff =
        1.95 + Math.cos(this.startOrbitTime * 0.22) * 0.28 + (isPortrait ? 0.35 : 0);

      this._desiredPos
        .copy(snap.position)
        .addScaledVector(this._velDir, -backDist)
        .addScaledVector(this._right, sideDist)
        .addScaledVector(WORLD_UP, heightOff);

      this.clampAgainstCliff(snap.position, this._desiredPos, course, 0.85, 0);

      this._lookTarget
        .copy(snap.position)
        .addScaledVector(this._velDir, 3.6)
        .addScaledVector(this._right, -0.35)
        .addScaledVector(WORLD_UP, 0.35);

      this.applySmoothedPose(
        this._desiredPos,
        this._lookTarget,
        WORLD_UP,
        isPortrait ? 78 : 66,
        3.5,
        4.0,
        5.0,
        3.5,
        dt,
      );
      return;
    }

    if (this.victoryOrbit) {
      rig.setFirstPersonMode(false);
      this.victoryOrbitAngle += dt * 0.52;
      const radius = 5.4;
      this._desiredPos.set(
        snap.position.x + Math.sin(this.victoryOrbitAngle) * radius,
        snap.position.y + 2.4,
        snap.position.z + Math.cos(this.victoryOrbitAngle) * radius,
      );
      this._lookTarget.copy(snap.position).addScaledVector(WORLD_UP, 0.5);
      this.applySmoothedPose(
        this._desiredPos,
        this._lookTarget,
        WORLD_UP,
        70,
        4.5,
        6.0,
        6.0,
        4.0,
        dt,
      );
      return;
    }

    this.shakeIntensity = Math.max(0, this.shakeIntensity - dt * 4.2);
    const speedNorm = THREE.MathUtils.clamp(snap.speed / 42, 0, 1);
    const groundRumble = snap.grounded && snap.speed > 10 ? speedNorm * 0.016 : 0;
    const totalShake = this.shakeIntensity * 0.13 + groundRumble;

    this._velDir.copy(snap.forward);
    if (snap.speed > 4.5 && snap.velocity.lengthSq() > 1e-4) {
      this._velNorm.copy(snap.velocity).normalize();
      if (this._velDir.dot(this._velNorm) > -0.85) {
        this._velDir.lerp(this._velNorm, 0.48);
        if (this._velDir.lengthSq() > 1e-5) {
          this._velDir.normalize();
        } else {
          this._velDir.copy(snap.forward);
        }
      }
    }

    if (this.mode === 'chase') {
      rig.setFirstPersonMode(false);

      const aspect = this.camera.aspect;
      const isPortrait = aspect < 1;
      const portraitPullback = isPortrait ? THREE.MathUtils.clamp((1 - aspect) * 1.6, 0, 0.9) : 0;
      const portraitFovBoost = isPortrait ? THREE.MathUtils.clamp((1 - aspect) * 32, 0, 18) : 0;

      const airPullback = snap.grounded ? 0 : Math.min(2.4, snap.airTime * 1.9);
      const downhillPitch = THREE.MathUtils.clamp(-this._velDir.y, 0, 0.75);
      const backDist = 4.2 + speedNorm * 1.85 + airPullback + portraitPullback;
      const heightOff =
        2.05 +
        speedNorm * 0.5 +
        downhillPitch * 1.45 +
        airPullback * 0.45 +
        portraitPullback * 0.32 -
        snap.crouchAmount * 0.2;

      this._desiredPos
        .copy(snap.position)
        .addScaledVector(this._velDir, -backDist)
        .addScaledVector(WORLD_UP, heightOff);

      const wallBiasStrength = snap.wallRunning
        ? 2.8
        : snap.grounded && snap.slopeDeg > 32
          ? THREE.MathUtils.clamp((snap.slopeDeg - 32) / 30, 0, 1) * 2.4
          : 0;
      if (wallBiasStrength > 0.01) {
        const pushNormal = snap.wallRunning ? snap.wallNormal : snap.groundNormal;
        this._outwardBias.set(pushNormal.x, 0, pushNormal.z);
        if (this._outwardBias.lengthSq() > 0.001) {
          this._outwardBias.normalize();
          this._desiredPos.addScaledVector(this._outwardBias, wallBiasStrength);
        }
      }

      this.clampAgainstCliff(snap.position, this._desiredPos, course, 0.85, 0.45);

      this._lookTarget.copy(snap.position).addScaledVector(this._velDir, 11.5);
      this._lookTarget.y += 0.25 - downhillPitch * 1.6;
      if (wallBiasStrength > 0.01 && this._outwardBias.lengthSq() > 0.001) {
        this._lookTarget.addScaledVector(this._outwardBias, wallBiasStrength * 0.45);
      }

      this.computeRightFromDir(this._velDir);
      const wallRoll = snap.wallRunning ? -snap.wallSide * 0.18 : 0;
      const steerRoll = -snap.steerAngle * (0.06 + 0.06 * speedNorm);
      const swipeRoll = -snap.headbuttSideAnim * 0.11;
      this._desiredUp
        .copy(WORLD_UP)
        .addScaledVector(this._right, wallRoll + steerRoll + swipeRoll)
        .lerp(snap.up, 0.1)
        .normalize();

      const targetFov = Math.min(
        118,
        78 +
          portraitFovBoost +
          speedNorm * 24 +
          snap.pumpBoostFlash * 8.5 +
          (snap.crouching && !snap.grounded ? 5 : 0),
      );
      this.applySmoothedPose(
        this._desiredPos,
        this._lookTarget,
        this._desiredUp,
        targetFov,
        13,
        15,
        9,
        8.5,
        dt,
        totalShake,
      );
      return;
    }

    // GoPro Action POV
    rig.setFirstPersonMode(true);

    this._mountPos
      .copy(snap.position)
      .addScaledVector(WORLD_UP, 0.74 - snap.crouchAmount * 0.14)
      .addScaledVector(this._velDir, -0.35);

    const downhillPitch = THREE.MathUtils.clamp(-this._velDir.y, 0, 0.8);
    this._lookTarget.copy(this._mountPos).addScaledVector(this._velDir, 18);
    this._lookTarget.y += -1.6 - downhillPitch * 2.2;

    this.computeRightFromDir(this._velDir);
    const wallRoll = snap.wallRunning ? -snap.wallSide * 0.25 : 0;
    const swipeRoll = -snap.headbuttSideAnim * 0.14;
    this._desiredUp
      .copy(WORLD_UP)
      .addScaledVector(this._right, wallRoll + swipeRoll)
      .lerp(snap.up, 0.22)
      .normalize();

    const portraitFovBoost =
      this.camera.aspect < 1 ? THREE.MathUtils.clamp((1 - this.camera.aspect) * 24, 0, 14) : 0;
    const targetFov = Math.min(
      128,
      102 + portraitFovBoost + speedNorm * 20 + snap.pumpBoostFlash * 7.5,
    );
    this.applySmoothedPose(
      this._mountPos,
      this._lookTarget,
      this._desiredUp,
      targetFov,
      24,
      16,
      10,
      8.5,
      dt,
      totalShake,
    );
  }
}
