import * as THREE from 'three';
import { isCompactViewport } from '../input/TouchControls';
import { CheckpointDef } from '../types';

interface HorizonPeak {
  name: string;
  position: THREE.Vector3;
}

const CARDINALS: ReadonlyArray<{ deg: number; label: string; major: boolean }> = [
  { deg: 0, label: 'N', major: true },
  { deg: 45, label: 'NE', major: false },
  { deg: 90, label: 'E', major: true },
  { deg: 135, label: 'SE', major: false },
  { deg: 180, label: 'S', major: true },
  { deg: -135, label: 'SW', major: false },
  { deg: -90, label: 'W', major: true },
  { deg: -45, label: 'NW', major: false },
];

/** Fixed world-space peaks matching Environment.ts ridges & valley geography */
const ALPINE_PEAKS: readonly HorizonPeak[] = [
  { name: 'GLACIER HORN', position: new THREE.Vector3(-220, 960, -1720) },
  { name: 'EASTERN CRAG', position: new THREE.Vector3(960, 740, -680) },
  { name: 'GOAT SPIRE', position: new THREE.Vector3(-120, 665, 35) },
];

function wrapAngleRad(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * Whisper-thin borderless top-center horizon compass:
 * - Adapts logical backing canvas size to compact mobile (192×24) vs desktop (340×28)
 * - Dirty-checks yaw & checkpoint distance to avoid redundant 60-120fps Canvas redraws
 */
export class HorizonCompass {
  private readonly canvas: HTMLCanvasElement | null;
  private readonly ctx: CanvasRenderingContext2D | null;
  private dpr = 1;
  private width = 340;
  private height = 28;
  private compact = false;
  private readonly halfFovRad = (65 * Math.PI) / 180;
  private readonly _camDir = new THREE.Vector3();

  private lastYawBucket = Number.NaN;
  private lastCpIndex = -2;
  private lastCpDistM = -1;
  private lastPosKey = '';

  constructor() {
    this.canvas = document.getElementById('horizon-compass') as HTMLCanvasElement | null;
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
    this.syncDimensions();
  }

  public syncDimensions(): void {
    if (!this.canvas || !this.ctx) return;
    const nextCompact = isCompactViewport();
    const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
    const nextW = nextCompact ? 192 : 340;
    const nextH = nextCompact ? 24 : 28;
    const targetW = Math.round(nextW * nextDpr);
    const targetH = Math.round(nextH * nextDpr);

    if (
      this.canvas.width === targetW &&
      this.canvas.height === targetH &&
      nextCompact === this.compact &&
      nextDpr === this.dpr
    ) {
      return;
    }

    this.compact = nextCompact;
    this.dpr = nextDpr;
    this.width = nextW;
    this.height = nextH;
    this.canvas.width = targetW;
    this.canvas.height = targetH;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.lastYawBucket = Number.NaN;
  }

  private drawOutlinedText(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    fillStyle: string,
  ): void {
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.86)';
    ctx.lineWidth = 2.4;
    ctx.lineJoin = 'round';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = fillStyle;
    ctx.fillText(text, x, y);
  }

  public update(
    camera: THREE.Camera,
    playerPos: THREE.Vector3,
    nextCheckpoint: CheckpointDef | null,
  ): void {
    const ctx = this.ctx;
    if (!ctx) return;

    camera.getWorldDirection(this._camDir);
    const camYaw = Math.atan2(this._camDir.x, -this._camDir.z);
    const yawBucket = Math.round(camYaw * 450);

    let cpDistM = -1;
    const cpIdx = nextCheckpoint ? nextCheckpoint.index : -1;
    if (nextCheckpoint) {
      const dx = nextCheckpoint.position.x - playerPos.x;
      const dy = nextCheckpoint.position.y - playerPos.y;
      const dz = nextCheckpoint.position.z - playerPos.z;
      cpDistM = Math.round(Math.sqrt(dx * dx + dy * dy + dz * dz));
    }
    const posKey = `${Math.round(playerPos.x * 0.2)},${Math.round(playerPos.z * 0.2)}`;

    if (
      yawBucket === this.lastYawBucket &&
      cpIdx === this.lastCpIndex &&
      cpDistM === this.lastCpDistM &&
      posKey === this.lastPosKey
    ) {
      return;
    }
    this.lastYawBucket = yawBucket;
    this.lastCpIndex = cpIdx;
    this.lastCpDistM = cpDistM;
    this.lastPosKey = posKey;

    const w = this.width;
    const h = this.height;
    const cx = w * 0.5;
    const baseY = this.compact ? 13.5 : 15.5;
    const scaleX = (w * 0.48) / this.halfFovRad;

    ctx.clearRect(0, 0, w, h);

    // Hairline horizon baseline
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(8, baseY);
    ctx.lineTo(w - 8, baseY);
    ctx.stroke();

    // Minor 15° heading ticks
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    for (let deg = -180; deg < 180; deg += 15) {
      if (deg % 45 === 0) continue;
      const diff = wrapAngleRad((deg * Math.PI) / 180 - camYaw);
      if (Math.abs(diff) > this.halfFovRad) continue;
      const x = cx + diff * scaleX;
      ctx.beginPath();
      ctx.moveTo(x, baseY - 2.5);
      ctx.lineTo(x, baseY + 0.5);
      ctx.stroke();
    }

    // Cardinal & intercardinal markers
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i < CARDINALS.length; i++) {
      const c = CARDINALS[i];
      const diff = wrapAngleRad((c.deg * Math.PI) / 180 - camYaw);
      if (Math.abs(diff) > this.halfFovRad) continue;
      const x = cx + diff * scaleX;
      ctx.strokeStyle = c.major ? 'rgba(255, 255, 255, 0.72)' : 'rgba(255, 255, 255, 0.44)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, baseY - (c.major ? 5 : 3.5));
      ctx.lineTo(x, baseY + 0.5);
      ctx.stroke();

      ctx.font = c.major
        ? '800 8.5px Inter, -apple-system, sans-serif'
        : '700 7.5px Inter, -apple-system, sans-serif';
      this.drawOutlinedText(
        ctx,
        c.label,
        x,
        baseY + 1.2,
        c.major ? 'rgba(255, 255, 255, 0.92)' : 'rgba(236, 245, 255, 0.68)',
      );
    }

    let cpX: number | null = null;
    let cpDiff = 0;
    if (nextCheckpoint) {
      const dx = nextCheckpoint.position.x - playerPos.x;
      const dz = nextCheckpoint.position.z - playerPos.z;
      const cpYaw = Math.atan2(dx, -dz);
      cpDiff = wrapAngleRad(cpYaw - camYaw);
      const clampedDiff = THREE.MathUtils.clamp(
        cpDiff,
        -this.halfFovRad * 0.9,
        this.halfFovRad * 0.9,
      );
      cpX = cx + clampedDiff * scaleX;
    }

    // Distant iconic alpine peaks (upper rail)
    const minPeakGap = this.compact ? 62 : 76;
    for (let i = 0; i < ALPINE_PEAKS.length; i++) {
      const peak = ALPINE_PEAKS[i];
      const dx = peak.position.x - playerPos.x;
      const dz = peak.position.z - playerPos.z;
      const distKm = Math.sqrt(dx * dx + dz * dz) / 1000;
      const peakYaw = Math.atan2(dx, -dz);
      const diff = wrapAngleRad(peakYaw - camYaw);
      if (Math.abs(diff) > this.halfFovRad * 0.88) continue;

      const x = cx + diff * scaleX;
      if (cpX !== null && Math.abs(x - cpX) < minPeakGap) continue;

      ctx.fillStyle = 'rgba(185, 224, 255, 0.65)';
      ctx.beginPath();
      ctx.moveTo(x, baseY - 6);
      ctx.lineTo(x - 3, baseY - 1);
      ctx.lineTo(x + 3, baseY - 1);
      ctx.closePath();
      ctx.fill();

      ctx.font = '700 7.5px Inter, -apple-system, sans-serif';
      this.drawOutlinedText(ctx, `${peak.name} ${distKm.toFixed(1)}KM`, x, 0.5, '#eaf6ff');
    }

    // Active Next Checkpoint marker (highest priority)
    if (nextCheckpoint && cpX !== null) {
      const accent = nextCheckpoint.isFinish ? '#47ff9c' : '#5ff3ff';
      const offLeft = cpDiff < -this.halfFovRad * 0.9;
      const offRight = cpDiff > this.halfFovRad * 0.9;

      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.moveTo(cpX, baseY - 5.5);
      ctx.lineTo(cpX + 3.5, baseY - 1.7);
      ctx.lineTo(cpX, baseY + 2.1);
      ctx.lineTo(cpX - 3.5, baseY - 1.7);
      ctx.closePath();
      ctx.fill();

      const prefix = offLeft ? '◀ ' : '';
      const suffix = offRight ? ' ▶' : '';
      ctx.font = '800 8.5px Inter, -apple-system, sans-serif';
      this.drawOutlinedText(
        ctx,
        `${prefix}${nextCheckpoint.name} · ${cpDistM}M${suffix}`,
        cpX,
        0.5,
        accent,
      );
    }

    // Center heading reticle tick
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.beginPath();
    ctx.moveTo(cx, baseY);
    ctx.lineTo(cx - 2.6, baseY - 3.3);
    ctx.lineTo(cx + 2.6, baseY - 3.3);
    ctx.closePath();
    ctx.fill();
  }
}
