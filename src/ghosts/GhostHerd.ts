import * as THREE from 'three';
import { GoatRig } from '../goat/GoatRig';
import { GAIT_PHASE_OFFSETS, orientFromForwardUp } from '../goat/QuadrupedIK';
import { GhostRecording, SurfaceType } from '../types';
import { AlpineCourse, InterpolatedSampleInfo, NearestSampleResult } from '../world/AlpineCourse';
import { PebbleParticles } from '../vfx/PebbleParticles';

export interface HerdCollisionEvent {
  type: 'ram' | 'bump';
  headbuttSide: -1 | 0 | 1;
  position: THREE.Vector3;
  pushDir: THREE.Vector3;
  surface: SurfaceType;
  impactSpeed: number;
  shovePower: number;
}

export interface HerdPuntEvent {
  type: 'cliff-punt' | 'pinball-punt' | 'shove-pinball';
  position: THREE.Vector3;
  surface: SurfaceType;
}

export interface HerdProgressDot {
  t: number;
  x: number;
  y: number;
  z: number;
  knocked: boolean;
}

interface HerdMate {
  rig: GoatRig;
  /** Progress along spline 0..1 */
  t: number;
  baseSpeedT: number;
  initialLateralOffset: number;
  lateralOffset: number;
  lateralPhase: number;
  gaitPhase: number;
  particleTimer: number;
  startLeadT: number;
  smoothedPos: THREE.Vector3;
  smoothedQuat: THREE.Quaternion;
  initialized: boolean;
  // Physical knockback / ragdoll tumble state when rammed!
  knocked: boolean;
  culled: boolean;
  knockTimer: number;
  knockVel: THREE.Vector3;
  knockAngVel: THREE.Vector3;
  bumpCooldown: number;
  startleHopTimer: number;
  currentSurface: SurfaceType;
  puntedByPlayer: boolean;
  puntOriginY: number;
  cliffPuntAwarded: boolean;
  pinballCount: number;
  // Passive impact-scaled shoulder shove / stumble-skid state (weaker than button punt)
  velocity: THREE.Vector3;
  shoveTimer: number;
  shoveDuration: number;
  shoveLatVel: number;
  shoveFwdVel: number;
  shoveHopHeight: number;
  shoveRollPeak: number;
  shoveStrength: number;
  shovedByPlayer: boolean;
}

const MAX_LATERAL_OFFSET = 4.6;
export const SHOVE_TRICK_POWER_THRESHOLD = 0.3;
const SHOVE_PINBALL_STRENGTH_THRESHOLD = 0.25;
const SHOVE_SPEED_MIN = 4.0;
const SHOVE_SPEED_MAX = 28.0;
const SHOVE_DAMP_RATE = 3.6;

/**
 * Populates the mountain with:
 * 1. A lively 64-goat (24 on mobile) physical alpine herd grouped in mixed-speed shoulder-to-shoulder
 *    packs across the descent—solid hitboxes you can shoulder-bump or BLAST sideways off the cliff!
 * 2. Your translucent cyan Personal Best Trackmania ghost (always intangible).
 */
export class GhostHerd {
  private readonly course: AlpineCourse;
  private readonly herd: HerdMate[] = [];
  private readonly progressBuffer: HerdProgressDot[] = [];
  private readonly collisionBuffer: HerdCollisionEvent[] = [];
  private readonly puntEventBuffer: HerdPuntEvent[] = [];
  private readonly puntEventPool: HerdPuntEvent[] = [];
  private readonly pbRig: GoatRig;
  private readonly courseLength: number;
  private readonly _ray = new THREE.Ray();
  private readonly _down = new THREE.Vector3(0, -1, 0);
  private readonly _upAxis = new THREE.Vector3(0, 1, 0);
  private readonly _targetQuat = new THREE.Quaternion();
  private readonly _spinQuat = new THREE.Quaternion();
  private readonly _spinEuler = new THREE.Euler();
  private readonly _shoveTiltEuler = new THREE.Euler();
  private readonly _shoveTiltQuat = new THREE.Quaternion();
  private readonly _relVel = new THREE.Vector3();
  private readonly _samplePos = new THREE.Vector3();
  private readonly _sampleTan = new THREE.Vector3();
  private readonly _sampleRight = new THREE.Vector3();
  private readonly _sampleUp = new THREE.Vector3();
  private readonly _sampleInfo: InterpolatedSampleInfo = {
    width: 0,
    surface: SurfaceType.Granite,
    hasGap: false,
  };
  private readonly _up = new THREE.Vector3();
  private readonly _fwd = new THREE.Vector3();
  private readonly _right = new THREE.Vector3();
  private readonly _pos = new THREE.Vector3();
  private readonly _rayOrigin = new THREE.Vector3();
  private readonly _hitCenter = new THREE.Vector3();
  private readonly _diff = new THREE.Vector3();
  private readonly _emitVel = new THREE.Vector3();
  private _nearestOut?: NearestSampleResult;

  constructor(scene: THREE.Scene, course: AlpineCourse, options?: { isMobile?: boolean }) {
    this.course = course;
    let totalLen = 0;
    for (let i = 1; i < course.samples.length; i++) {
      totalLen += course.samples[i - 1].position.distanceTo(course.samples[i].position);
    }
    this.courseLength = Math.max(100, totalLen);
    const isMobile = options?.isMobile ?? false;

    // Share 12 palette materials across all 64 herd goats (instead of allocating 128 separate materials!)
    const coatPalette: ReadonlyArray<readonly [number, number]> = [
      [0xf7f5f0, 0xded9ce],
      [0xeae2d2, 0xd5c8b4],
      [0xf5f2ea, 0xe3dcd0],
      [0xe3d8c5, 0xc9bca6],
      [0xf0ece2, 0xd7cfc0],
      [0xdfd7c8, 0xc4b9a6],
    ];
    const paletteMats = coatPalette.map(([coat, accent]) => ({
      coatMat: new THREE.MeshStandardMaterial({
        color: coat,
        roughness: 0.9,
        metalness: 0.02,
        flatShading: true,
      }),
      accentMat: new THREE.MeshStandardMaterial({
        color: accent,
        roughness: 0.94,
        flatShading: true,
      }),
    }));

    const herdSpecs: Array<{
      palIdx: number;
      startLeadT: number;
      durationSec: number;
      lat: number;
    }> = [
      // Immediate start-ridge Pack A (4-wide cohesive wall at ~50s pace)
      { palIdx: 0, startLeadT: 0.008, durationSec: 49.5, lat: -2.2 },
      { palIdx: 1, startLeadT: 0.0094, durationSec: 50.0, lat: -0.6 },
      { palIdx: 2, startLeadT: 0.0108, durationSec: 50.5, lat: 0.9 },
      { palIdx: 3, startLeadT: 0.012, durationSec: 51.0, lat: 2.3 },
      // Immediate start-ridge Pack B (4-wide fast pacer wall ahead at ~37s pace)
      { palIdx: 4, startLeadT: 0.02, durationSec: 36.5, lat: -2.0 },
      { palIdx: 5, startLeadT: 0.0214, durationSec: 37.0, lat: -0.5 },
      { palIdx: 0, startLeadT: 0.0228, durationSec: 37.5, lat: 1.0 },
      { palIdx: 1, startLeadT: 0.024, durationSec: 38.0, lat: 2.4 },
    ];

    // Add tight 2-4 goat cohesive packs down the spire (shared speed per pack, varied speed across packs)
    const extraCount = isMobile ? 16 : 56;
    const packSize = isMobile ? 2 : 4;
    const packCount = Math.ceil(extraCount / packSize);
    const slotLatOffsets = [-2.3, -0.75, 0.75, 2.3];
    const speedTiersSec = [36, 52, 70, 92];
    for (let i = 0; i < extraCount; i++) {
      const packIdx = Math.floor(i / packSize);
      const slotInPack = i % packSize;
      const packFrac = (packIdx + 0.5) / packCount;
      const startLeadT = THREE.MathUtils.clamp(
        0.032 + packFrac * 0.8 + slotInPack * 0.0014,
        0.03,
        0.86,
      );
      const packCenterLat = ((packIdx % 5) - 2) * 0.35;
      const lat = THREE.MathUtils.clamp(packCenterLat + slotLatOffsets[slotInPack], -3.2, 3.2);
      const tierBase = speedTiersSec[packIdx % speedTiersSec.length];
      const durationSec = tierBase + (slotInPack - 1.5) * 0.45 + packFrac * 5;
      herdSpecs.push({
        palIdx: i % paletteMats.length,
        startLeadT,
        durationSec,
        lat,
      });
    }

    for (let i = 0; i < herdSpecs.length; i++) {
      const sp = herdSpecs[i];
      const mats = paletteMats[sp.palIdx];
      const rig = new GoatRig({
        coatMat: mats.coatMat,
        accentMat: mats.accentMat,
        castShadow: !isMobile,
      });
      rig.setFirstPersonMode(false);
      scene.add(rig.root);

      this.herd.push({
        rig,
        t: sp.startLeadT,
        baseSpeedT: (0.935 - sp.startLeadT) / sp.durationSec,
        initialLateralOffset: sp.lat,
        lateralOffset: sp.lat,
        lateralPhase: i * 1.45,
        gaitPhase: i * 0.27,
        particleTimer: 0,
        startLeadT: sp.startLeadT,
        smoothedPos: new THREE.Vector3(),
        smoothedQuat: new THREE.Quaternion(),
        initialized: false,
        knocked: false,
        culled: false,
        knockTimer: 0,
        knockVel: new THREE.Vector3(),
        knockAngVel: new THREE.Vector3(),
        bumpCooldown: 0,
        startleHopTimer: 0,
        currentSurface: SurfaceType.Granite,
        puntedByPlayer: false,
        puntOriginY: 0,
        cliffPuntAwarded: false,
        pinballCount: 0,
        velocity: new THREE.Vector3(),
        shoveTimer: 0,
        shoveDuration: 0,
        shoveLatVel: 0,
        shoveFwdVel: 0,
        shoveHopHeight: 0,
        shoveRollPeak: 0,
        shoveStrength: 0,
        shovedByPlayer: false,
      });
      this.progressBuffer.push({ t: sp.startLeadT, x: 0, y: 0, z: 0, knocked: false });
    }

    for (let i = 0; i < 96; i++) {
      this.puntEventPool.push({
        type: 'cliff-punt',
        position: new THREE.Vector3(),
        surface: SurfaceType.Granite,
      });
    }

    // Translucent cyan Personal Best ghost (always intangible)
    this.pbRig = new GoatRig({
      coatColor: 0x5df2ff,
      accentColor: 0x3ad4ff,
      opacity: 0.42,
      castShadow: false,
    });
    this.pbRig.root.visible = false;
    scene.add(this.pbRig.root);
  }

  public reset(): void {
    for (const mate of this.herd) {
      mate.t = mate.startLeadT;
      mate.lateralOffset = mate.initialLateralOffset;
      mate.particleTimer = 0;
      mate.initialized = false;
      mate.knocked = false;
      mate.culled = false;
      mate.rig.root.visible = true;
      mate.knockTimer = 0;
      mate.knockVel.set(0, 0, 0);
      mate.bumpCooldown = 0;
      mate.startleHopTimer = 0;
      mate.puntedByPlayer = false;
      mate.puntOriginY = 0;
      mate.cliffPuntAwarded = false;
      mate.pinballCount = 0;
      mate.velocity.set(0, 0, 0);
      this.clearShoveState(mate);
    }
    this.puntEventBuffer.length = 0;
  }

  private clearShoveState(mate: HerdMate): void {
    mate.shoveTimer = 0;
    mate.shoveDuration = 0;
    mate.shoveLatVel = 0;
    mate.shoveFwdVel = 0;
    mate.shoveHopHeight = 0;
    mate.shoveRollPeak = 0;
    mate.shoveStrength = 0;
    mate.shovedByPlayer = false;
  }

  private applyShoveToMate(
    mate: HerdMate,
    sideSign: -1 | 1,
    power: number,
    fwdVel: number,
    fromPlayer: boolean,
  ): void {
    const p = THREE.MathUtils.clamp(power, 0, 1);
    mate.lateralOffset = THREE.MathUtils.clamp(
      mate.lateralOffset + sideSign * (0.28 + p * 0.42),
      -MAX_LATERAL_OFFSET,
      MAX_LATERAL_OFFSET,
    );
    const duration = 0.26 + p * 0.46;
    mate.shoveTimer = duration;
    mate.shoveDuration = duration;
    mate.shoveLatVel = sideSign * (3.6 + p * 10.4);
    mate.shoveFwdVel = Math.max(0, Math.min(7.0, fwdVel));
    mate.shoveHopHeight = 0.14 + p * 1.28;
    // Negative Z roll tilts local +Y toward local +X (right) since orientFromForwardUp maps +Z = -forward
    mate.shoveRollPeak = -sideSign * (0.18 + p * 0.87);
    mate.shoveStrength = p;
    mate.shovedByPlayer = fromPlayer;
  }

  private pushPuntEvent(
    type: HerdPuntEvent['type'],
    pos: THREE.Vector3,
    surface: SurfaceType,
  ): void {
    const idx = this.puntEventBuffer.length;
    if (idx >= this.puntEventPool.length) return;
    const ev = this.puntEventPool[idx];
    ev.type = type;
    ev.position.copy(pos);
    ev.surface = surface;
    this.puntEventBuffer.push(ev);
  }

  /** Zero-GC snapshot of all herd goat positions & spline progress for the minimap/elevation profile */
  public getHerdProgress(): readonly HerdProgressDot[] {
    for (let i = 0; i < this.herd.length; i++) {
      const mate = this.herd[i];
      const out = this.progressBuffer[i];
      out.t = mate.t;
      out.x = mate.smoothedPos.x;
      out.y = mate.smoothedPos.y;
      out.z = mate.smoothedPos.z;
      out.knocked = mate.knocked;
    }
    return this.progressBuffer;
  }

  /** Returns the live Personal Best ghost world position when active, else null */
  public getPbGhostPosition(): THREE.Vector3 | null {
    return this.pbRig.root.visible ? this.pbRig.root.position : null;
  }

  /**
   * Knocks out and ragdolls any herd goats caught in a triggered rockslide/avalanche wave!
   * Returns how many goats were sent flying.
   */
  public applyHazardWave(center: THREE.Vector3, radius: number, impulseDir: THREE.Vector3): number {
    const rSq = radius * radius;
    let knockedCount = 0;
    for (const mate of this.herd) {
      if (!mate.initialized || mate.knocked) continue;
      const dx = mate.smoothedPos.x - center.x;
      const dy = mate.smoothedPos.y + 0.8 - center.y;
      const dz = mate.smoothedPos.z - center.z;
      if (dx * dx + dy * dy + dz * dz > rSq) continue;

      mate.knocked = true;
      mate.knockTimer = 0;
      mate.puntedByPlayer = false;
      mate.cliffPuntAwarded = false;
      mate.pinballCount = 0;
      this.clearShoveState(mate);
      const scatterX = dx === 0 && dz === 0 ? 1 : dx;
      const scatterZ = dz;
      const scatterLen = Math.max(0.01, Math.hypot(scatterX, scatterZ));
      mate.knockVel.set(
        impulseDir.x * 20 + (scatterX / scatterLen) * 9.5,
        10.5 + Math.random() * 5.5,
        impulseDir.z * 20 + (scatterZ / scatterLen) * 9.5,
      );
      mate.knockAngVel.set(
        (Math.random() - 0.5) * 18,
        (Math.random() - 0.5) * 18,
        (Math.random() > 0.5 ? 1 : -1) * (10 + Math.random() * 8),
      );
      knockedCount++;
    }
    return knockedCount;
  }

  /**
   * Startles nearby herd goats when the player hits Bleat—making them hop in surprise
   * and scatter slightly sideways out of your racing line! Returns number startled.
   */
  public startleNear(playerPos: THREE.Vector3, radius = 9.0): number {
    const rSq = radius * radius;
    let count = 0;
    for (const mate of this.herd) {
      if (!mate.initialized || mate.knocked || mate.startleHopTimer > 0) continue;
      const dx = mate.smoothedPos.x - playerPos.x;
      const dy = mate.smoothedPos.y + 0.8 - playerPos.y;
      const dz = mate.smoothedPos.z - playerPos.z;
      if (dx * dx + dy * dy + dz * dz <= rSq) {
        mate.startleHopTimer = 0.55;
        const sample = this.course.getSampleAt(mate.t);
        const sideSign = dx * sample.right.x + dz * sample.right.z >= 0 ? 1 : -1;
        mate.lateralOffset = THREE.MathUtils.clamp(
          mate.lateralOffset + sideSign * 1.35,
          -MAX_LATERAL_OFFSET,
          MAX_LATERAL_OFFSET,
        );
        count++;
      }
    }
    return count;
  }

  /**
   * Checks real sphere hitboxes against the entire physical herd.
   * Returns ALL collisions this tick so a single Headbutt Ram can bowl through a tight cluster of goats!
   */
  public resolvePlayerCollision(
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    playerFwd: THREE.Vector3,
    isHeadbutting: boolean,
    headbuttSide: -1 | 0 | 1 = 0,
  ): readonly HerdCollisionEvent[] {
    this.collisionBuffer.length = 0;
    this._right.crossVectors(playerFwd, this._upAxis);
    if (this._right.lengthSq() < 1e-5) {
      this._right.set(1, 0, 0);
    } else {
      this._right.normalize();
    }

    const activeSide: -1 | 0 | 1 = isHeadbutting ? headbuttSide : 0;
    this._hitCenter.copy(playerPos);
    let checkRadius = 1.12;
    if (isHeadbutting) {
      if (activeSide !== 0) {
        this._hitCenter
          .addScaledVector(this._right, activeSide * 0.95)
          .addScaledVector(playerFwd, 0.55);
        checkRadius = 1.85;
      } else {
        this._hitCenter.addScaledVector(playerFwd, 0.9);
        checkRadius = 1.8;
      }
    }
    const checkRadiusSq = checkRadius * checkRadius;

    for (const mate of this.herd) {
      if (!mate.initialized || mate.knocked || mate.bumpCooldown > 0) continue;

      const mx = mate.smoothedPos.x;
      const my = mate.smoothedPos.y + 0.85;
      const mz = mate.smoothedPos.z;

      this._diff.set(this._hitCenter.x - mx, this._hitCenter.y - my, this._hitCenter.z - mz);
      const distSq = this._diff.lengthSq();
      if (distSq >= checkRadiusSq) continue;

      const dist = Math.max(0.01, Math.sqrt(distSq));
      const pushDir = this._diff.divideScalar(dist).clone();
      pushDir.y = 0;
      if (pushDir.lengthSq() < 0.001) {
        pushDir.set(1, 0, 0);
      } else {
        pushDir.normalize();
      }

      this._relVel.copy(playerVel).sub(mate.velocity);
      const impactSpeed = this._relVel.length();

      if (isHeadbutting) {
        mate.knocked = true;
        mate.knockTimer = 0;
        mate.puntedByPlayer = true;
        mate.puntOriginY = mate.smoothedPos.y;
        mate.cliffPuntAwarded = false;
        mate.pinballCount = 0;
        this.clearShoveState(mate);

        const playerSpd = playerVel.length();
        if (activeSide !== 0) {
          const sideLaunch = 17.5 + Math.min(8.0, playerSpd * 0.22);
          const fwdCarry = Math.max(6.0, playerSpd * 0.55);
          mate.knockVel.set(
            this._right.x * activeSide * sideLaunch + playerFwd.x * fwdCarry,
            6.2 + Math.min(3.2, playerSpd * 0.09),
            this._right.z * activeSide * sideLaunch + playerFwd.z * fwdCarry,
          );
          mate.knockAngVel.set(
            (Math.random() - 0.5) * 6,
            (Math.random() - 0.5) * 6,
            -activeSide * (14.5 + Math.random() * 3.0),
          );
        } else {
          const launchFwd = Math.max(14, playerSpd * 0.9 + 10);
          mate.knockVel.set(
            playerFwd.x * launchFwd - pushDir.x * 11.5,
            10.5 + Math.min(6, playerSpd * 0.16),
            playerFwd.z * launchFwd - pushDir.z * 11.5,
          );
          mate.knockAngVel.set(
            (Math.random() - 0.5) * 14,
            (Math.random() - 0.5) * 14,
            (Math.random() > 0.5 ? 1 : -1) * (9 + Math.random() * 6),
          );
        }

        this.collisionBuffer.push({
          type: 'ram',
          headbuttSide: activeSide,
          position: new THREE.Vector3(mx, my, mz),
          pushDir,
          surface: mate.currentSurface,
          impactSpeed,
          shovePower: 0,
        });
      } else {
        mate.bumpCooldown = 0.28;
        const sample = this.course.getSampleAt(mate.t);
        const sideDot = pushDir.x * sample.right.x + pushDir.z * sample.right.z;
        const sideSign: -1 | 1 =
          Math.abs(sideDot) < 0.08
            ? playerVel.x * sample.right.x + playerVel.z * sample.right.z < -0.5
              ? -1
              : 1
            : sideDot > 0
              ? -1
              : 1;
        const shovePower = THREE.MathUtils.clamp(
          (impactSpeed - SHOVE_SPEED_MIN) / (SHOVE_SPEED_MAX - SHOVE_SPEED_MIN),
          0,
          1,
        );
        const relFwd = this._relVel.dot(sample.tangent);
        const shoveFwd = Math.max(0, Math.min(7.0, relFwd * 0.28 * (0.35 + 0.65 * shovePower)));
        this.applyShoveToMate(mate, sideSign, shovePower, shoveFwd, true);
        this.collisionBuffer.push({
          type: 'bump',
          headbuttSide: 0,
          position: new THREE.Vector3(mx, my, mz),
          pushDir,
          surface: mate.currentSurface,
          impactSpeed,
          shovePower,
        });
      }
    }

    return this.collisionBuffer;
  }

  public update(
    dt: number,
    runTime: number,
    runStarted: boolean,
    pb: GhostRecording | null,
    particles: PebbleParticles,
  ): readonly HerdPuntEvent[] {
    this.puntEventBuffer.length = 0;
    const gapSpan = Math.max(0.001, this.course.gapEndT - this.course.gapStartT);

    // 1. Update live physical alpine herd
    for (const mate of this.herd) {
      mate.bumpCooldown = Math.max(0, mate.bumpCooldown - dt);
      if (mate.startleHopTimer > 0) {
        mate.startleHopTimer = Math.max(0, mate.startleHopTimer - dt);
      }

      if (mate.knocked) {
        if (mate.culled) continue;

        mate.knockTimer += dt;
        mate.knockVel.y -= 28.0 * dt;
        mate.smoothedPos.addScaledVector(mate.knockVel, dt);

        // Bounce off cliff surface if it hits rock during tumble
        this._rayOrigin.set(mate.smoothedPos.x, mate.smoothedPos.y + 1.4, mate.smoothedPos.z);
        this._ray.set(this._rayOrigin, this._down);
        const hit = this.course.bvh.raycastFirst(this._ray, THREE.FrontSide);
        if (hit && hit.distance < 1.5 && hit.face && mate.knockVel.y < 0) {
          mate.smoothedPos.y = hit.point.y + 0.15;
          const vn = mate.knockVel.dot(hit.face.normal);
          if (vn < 0) {
            mate.knockVel.addScaledVector(hit.face.normal, -1.45 * vn);
            mate.knockVel.multiplyScalar(0.75);
            this._emitVel.copy(mate.knockVel).multiplyScalar(0.25);
            particles.emitBurst(hit.point, this._emitVel, mate.currentSurface, 6);
          }
        }

        // Pinball Punt: mid-air goat-on-goat chain (1.55m horizontal cylinder over full goat body height)
        if (mate.puntedByPlayer && mate.knockTimer < 1.8) {
          const pinballHorizSq = 1.55 * 1.55;
          for (const other of this.herd) {
            if (other === mate || !other.initialized || other.knocked) continue;
            const dx = mate.smoothedPos.x - other.smoothedPos.x;
            const dy = mate.smoothedPos.y - other.smoothedPos.y;
            const dz = mate.smoothedPos.z - other.smoothedPos.z;
            if (dx * dx + dz * dz <= pinballHorizSq && dy >= -1.2 && dy <= 2.2) {
              other.knocked = true;
              other.knockTimer = 0;
              other.puntedByPlayer = true;
              other.puntOriginY = other.smoothedPos.y;
              other.cliffPuntAwarded = false;
              other.pinballCount = 0;
              this.clearShoveState(other);
              other.knockVel.copy(mate.knockVel).multiplyScalar(0.78);
              other.knockVel.y = Math.max(other.knockVel.y, 0) + 4.8;
              other.knockAngVel.set(
                (Math.random() - 0.5) * 10,
                (Math.random() - 0.5) * 10,
                (Math.random() > 0.5 ? 1 : -1) * (12 + Math.random() * 5),
              );
              mate.pinballCount++;
              this.pushPuntEvent('pinball-punt', other.smoothedPos, other.currentSurface);
            }
          }
        }

        // Cliff Punt: launched off the ledge edge or dropped deep below the track
        if (mate.puntedByPlayer && !mate.cliffPuntAwarded && mate.knockTimer >= 0.25) {
          const nearest = this.course.findNearestSample(mate.smoothedPos, this._nearestOut);
          this._nearestOut = nearest;
          const offTrackHoriz = Math.sqrt(nearest.horizDistSq) > nearest.sample.width * 0.65 + 3.2;
          const belowCourse = mate.smoothedPos.y < nearest.sample.position.y - 5.5;
          const droppedFar = mate.puntOriginY - mate.smoothedPos.y > 14.0 && belowCourse;
          if ((offTrackHoriz && belowCourse) || droppedFar) {
            mate.cliffPuntAwarded = true;
            this.pushPuntEvent('cliff-punt', mate.smoothedPos, mate.currentSurface);
          }
        }

        if (mate.smoothedPos.y < -260 || mate.knockTimer > 8.0) {
          mate.culled = true;
          mate.rig.root.visible = false;
          continue;
        }

        this._spinEuler.set(
          mate.knockAngVel.x * dt,
          mate.knockAngVel.y * dt,
          mate.knockAngVel.z * dt,
        );
        this._spinQuat.setFromEuler(this._spinEuler);
        mate.smoothedQuat.multiply(this._spinQuat).normalize();

        mate.rig.root.position.copy(mate.smoothedPos);
        mate.rig.root.quaternion.copy(mate.smoothedQuat);
        this.animateSimpleQuadruped(mate.rig, mate.gaitPhase + mate.knockTimer * 8, true);

        mate.particleTimer += dt;
        if (mate.particleTimer > 0.1 && mate.knockTimer < 2.2) {
          mate.particleTimer = 0;
          particles.emitBurst(mate.smoothedPos, this._upAxis, mate.currentSurface, 2);
        }
        continue;
      }

      // Skip redundant spline + BVH raycasts on the Start screen once every goat is placed!
      const wasShoved = mate.shoveTimer > 0;
      if (!runStarted && mate.initialized && mate.startleHopTimer <= 0 && !wasShoved) {
        mate.gaitPhase += 0.35 * dt;
        this.animateSimpleQuadruped(mate.rig, mate.gaitPhase, false);
        continue;
      }

      if (mate.shoveTimer > 0) {
        mate.shoveTimer = Math.max(0, mate.shoveTimer - dt);
        const damp = Math.exp(-SHOVE_DAMP_RATE * dt);
        mate.lateralOffset = THREE.MathUtils.clamp(
          mate.lateralOffset + mate.shoveLatVel * dt,
          -MAX_LATERAL_OFFSET,
          MAX_LATERAL_OFFSET,
        );
        if (mate.shoveFwdVel > 0 && mate.t < 0.935) {
          mate.t = Math.min(0.938, mate.t + (mate.shoveFwdVel / this.courseLength) * dt);
        }
        mate.shoveLatVel *= damp;
        mate.shoveFwdVel *= damp;
        mate.shoveStrength *= damp;
        if (mate.shoveTimer === 0) {
          this.clearShoveState(mate);
        }
      }

      const chuteMul = mate.t > 0.44 && mate.t < 0.68 ? 1.35 : mate.t > 0.88 ? 0.48 : 1.0;
      if (runStarted && mate.t < 0.935) {
        mate.t = Math.min(0.938, mate.t + mate.baseSpeedT * chuteMul * dt);
      }

      const info = this.course.getInterpolatedSampleAt(
        mate.t,
        this._samplePos,
        this._sampleTan,
        this._sampleRight,
        this._sampleUp,
        this._sampleInfo,
      );
      mate.currentSurface = info.surface;
      const worldSpeed =
        (runStarted && mate.t < 0.935 ? mate.baseSpeedT * chuteMul * this.courseLength : 0) +
        mate.shoveFwdVel;
      mate.velocity.copy(this._sampleTan).multiplyScalar(worldSpeed);

      const latWave =
        mate.lateralOffset * Math.min(1, info.width / 10) +
        Math.sin(mate.t * 28 + mate.lateralPhase) * (info.width * 0.09);

      this._pos.copy(this._samplePos).addScaledVector(this._sampleRight, latWave);

      let airborne = false;
      if (info.hasGap) {
        airborne = true;
        const gapFrac = THREE.MathUtils.clamp((mate.t - this.course.gapStartT) / gapSpan, 0, 1);
        this._pos.y += Math.sin(gapFrac * Math.PI) * 6.5;
        this._up.set(0, 1, 0);
      } else {
        this._rayOrigin.set(this._pos.x, this._pos.y + 4.5, this._pos.z);
        this._ray.set(this._rayOrigin, this._down);
        const hit = this.course.bvh.raycastFirst(this._ray, THREE.FrontSide);
        if (hit && hit.face && hit.face.normal.y > 0.35) {
          this._pos.y = hit.point.y;
          this._up.copy(hit.face.normal).normalize();
        } else {
          this._up.copy(this._sampleUp);
        }
      }

      if (mate.startleHopTimer > 0) {
        const hopFrac = 1 - mate.startleHopTimer / 0.55;
        this._pos.y += Math.sin(hopFrac * Math.PI) * 1.15;
        airborne = true;
      }

      if (mate.shoveTimer > 0 && mate.shoveDuration > 0) {
        const shoveFrac = 1 - mate.shoveTimer / mate.shoveDuration;
        const hopArc = Math.sin(Math.pow(shoveFrac, 0.78) * Math.PI);
        this._pos.y += hopArc * mate.shoveHopHeight;
        if (hopArc > 0.18 && mate.shoveHopHeight >= 0.25) {
          airborne = true;
        }
      }

      this._fwd.copy(this._sampleTan).projectOnPlane(this._up);
      if (this._fwd.lengthSq() > 1e-6) {
        this._fwd.normalize();
      } else {
        this._fwd.copy(this._sampleTan);
      }
      orientFromForwardUp(this._fwd, this._up, this._targetQuat);

      if (mate.shoveTimer > 0 && mate.shoveDuration > 0) {
        const shoveFrac = 1 - mate.shoveTimer / mate.shoveDuration;
        const tiltEnv = Math.sin(Math.pow(shoveFrac, 0.7) * Math.PI);
        this._shoveTiltEuler.set(
          0.14 * Math.abs(mate.shoveRollPeak) * tiltEnv,
          mate.shoveRollPeak * 0.4 * tiltEnv,
          mate.shoveRollPeak * tiltEnv,
        );
        this._shoveTiltQuat.setFromEuler(this._shoveTiltEuler);
        this._targetQuat.multiply(this._shoveTiltQuat);
      }

      if (!mate.initialized) {
        mate.smoothedPos.copy(this._pos);
        mate.smoothedQuat.copy(this._targetQuat);
        mate.initialized = true;
      } else {
        const posLerp = Math.min(1, dt * (mate.shoveTimer > 0 ? 28 : 18));
        const yLerp = Math.min(1, dt * (mate.shoveTimer > 0 ? 22 : 12));
        const rotLerp = Math.min(1, dt * (mate.shoveTimer > 0 ? 18 : 9));
        mate.smoothedPos.x += (this._pos.x - mate.smoothedPos.x) * posLerp;
        mate.smoothedPos.z += (this._pos.z - mate.smoothedPos.z) * posLerp;
        mate.smoothedPos.y += (this._pos.y - mate.smoothedPos.y) * yLerp;
        mate.smoothedQuat.slerp(this._targetQuat, rotLerp);
      }

      mate.rig.root.position.copy(mate.smoothedPos);
      mate.rig.root.quaternion.copy(mate.smoothedQuat);

      // Domino Shove: strongly shoved herd goat bowls sideways into packmates!
      if (
        mate.shovedByPlayer &&
        mate.shoveTimer > 0 &&
        mate.shoveStrength >= SHOVE_PINBALL_STRENGTH_THRESHOLD
      ) {
        const shoveHorizSq = 1.55 * 1.55;
        for (const other of this.herd) {
          if (
            other === mate ||
            !other.initialized ||
            other.knocked ||
            other.shoveTimer > 0 ||
            other.bumpCooldown > 0
          ) {
            continue;
          }
          const dx = mate.smoothedPos.x - other.smoothedPos.x;
          const dy = mate.smoothedPos.y - other.smoothedPos.y;
          const dz = mate.smoothedPos.z - other.smoothedPos.z;
          if (dx * dx + dz * dz <= shoveHorizSq && dy >= -1.2 && dy <= 2.0) {
            const transferStrength = mate.shoveStrength * 0.72;
            const shoveSign: -1 | 1 =
              Math.abs(mate.shoveLatVel) > 0.1
                ? mate.shoveLatVel > 0
                  ? 1
                  : -1
                : mate.shoveRollPeak < 0
                  ? 1
                  : -1;
            this.applyShoveToMate(
              other,
              shoveSign,
              transferStrength,
              mate.shoveFwdVel * 0.72,
              true,
            );
            other.bumpCooldown = 0.28;
            mate.shoveLatVel *= 0.55;
            mate.shoveStrength *= 0.55;
            this.pushPuntEvent('shove-pinball', other.smoothedPos, other.currentSurface);
          }
        }
      }

      const gallopSpeed =
        runStarted && mate.t < 0.935
          ? THREE.MathUtils.clamp(mate.baseSpeedT * 185, 2.2, 5.2)
          : 0.35;
      mate.gaitPhase += gallopSpeed * dt;
      this.animateSimpleQuadruped(mate.rig, mate.gaitPhase, airborne);

      if (mate.shoveTimer > 0 && mate.shoveStrength >= SHOVE_PINBALL_STRENGTH_THRESHOLD) {
        mate.particleTimer += dt;
        if (mate.particleTimer >= 0.09) {
          mate.particleTimer = 0;
          const skidDir = Math.abs(mate.shoveLatVel) > 0.1 ? -Math.sign(mate.shoveLatVel) : 0;
          this._emitVel.copy(this._sampleRight).multiplyScalar(skidDir * 3);
          this._emitVel.y += 2.2;
          particles.emitBurst(mate.smoothedPos, this._emitVel, info.surface, 2);
        }
      } else if (runStarted && !airborne && mate.t < 0.92) {
        mate.particleTimer += dt;
        const interval = info.surface === SurfaceType.Scree ? 0.1 : 0.24;
        if (mate.particleTimer >= interval) {
          mate.particleTimer = 0;
          this._emitVel.copy(this._fwd).multiplyScalar(-6);
          particles.emitBurst(
            mate.smoothedPos,
            this._emitVel,
            info.surface,
            info.surface === SurfaceType.Scree ? 3 : 2,
          );
        }
      }
    }

    // 2. Update Personal Best translucent ghost
    if (!pb || !runStarted || pb.samples.length < 2) {
      this.pbRig.root.visible = false;
      return this.puntEventBuffer;
    }

    const samples = pb.samples;
    if (runTime >= samples[samples.length - 1].t) {
      this.pbRig.root.visible = false;
      return this.puntEventBuffer;
    }

    this.pbRig.root.visible = true;
    let lo = 0;
    let hi = samples.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (samples[mid].t <= runTime) lo = mid;
      else hi = mid;
    }
    const a = samples[lo];
    const b = samples[hi];
    const span = Math.max(0.0001, b.t - a.t);
    const f = THREE.MathUtils.clamp((runTime - a.t) / span, 0, 1);

    this._fwd.set(
      THREE.MathUtils.lerp(a.fx, b.fx, f),
      THREE.MathUtils.lerp(a.fy, b.fy, f),
      THREE.MathUtils.lerp(a.fz, b.fz, f),
    );
    if (this._fwd.lengthSq() > 1e-6) this._fwd.normalize();
    else this._fwd.set(0, 0, -1);

    this._up.set(
      THREE.MathUtils.lerp(a.ux, b.ux, f),
      THREE.MathUtils.lerp(a.uy, b.uy, f),
      THREE.MathUtils.lerp(a.uz, b.uz, f),
    );
    if (this._up.lengthSq() > 1e-6) this._up.normalize();
    else this._up.set(0, 1, 0);

    // Offset hooves along local up vector (matches QuadrupedIK so PB ghost never sinks into steep slopes!)
    this._pos
      .set(
        THREE.MathUtils.lerp(a.px, b.px, f),
        THREE.MathUtils.lerp(a.py, b.py, f),
        THREE.MathUtils.lerp(a.pz, b.pz, f),
      )
      .addScaledVector(this._up, -0.84);

    this.pbRig.root.position.copy(this._pos);
    orientFromForwardUp(this._fwd, this._up, this.pbRig.root.quaternion);

    const gait = THREE.MathUtils.lerp(a.gait, b.gait, f);
    this.animateSimpleQuadruped(this.pbRig, gait, !a.grounded);
    return this.puntEventBuffer;
  }

  private animateSimpleQuadruped(rig: GoatRig, phase: number, airborne: boolean): void {
    const bounce = airborne ? 0 : Math.sin(phase * Math.PI * 2) * 0.08;
    rig.bodyPivot.position.y = 0.88 + bounce;
    rig.bodyPivot.rotation.x = airborne ? -0.22 : Math.cos(phase * Math.PI * 2) * 0.12;

    for (let i = 0; i < rig.legs.length; i++) {
      const leg = rig.legs[i];
      if (airborne) {
        leg.upper.rotation.x = leg.isFront ? -0.75 : 0.75;
        leg.lower.rotation.x = leg.isFront ? 0.95 : -0.65;
      } else {
        const s = Math.sin((phase + GAIT_PHASE_OFFSETS[i]) * Math.PI * 2);
        leg.upper.rotation.x = s * 0.65;
        leg.lower.rotation.x = Math.max(0, -s * 0.75) * (leg.isFront ? 1 : -1);
      }
    }
  }
}
