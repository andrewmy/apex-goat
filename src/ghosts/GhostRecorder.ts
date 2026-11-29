import { GhostRecording, GhostSample, GoatPhysicsSnapshot } from '../types';

const PB_STORAGE_KEY = 'apex-goat-pb-v1';
const LEGACY_PB_STORAGE_KEY = 'goat-racer-pb-v1';
const MAX_SAMPLES = 4500; // 150 seconds at 30 Hz

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function isValidSample(s: unknown): s is GhostSample {
  if (!s || typeof s !== 'object') return false;
  const g = s as Record<string, unknown>;
  return (
    typeof g.t === 'number' &&
    Number.isFinite(g.t) &&
    typeof g.px === 'number' &&
    Number.isFinite(g.px) &&
    typeof g.py === 'number' &&
    Number.isFinite(g.py) &&
    typeof g.pz === 'number' &&
    Number.isFinite(g.pz) &&
    typeof g.fx === 'number' &&
    Number.isFinite(g.fx) &&
    typeof g.fy === 'number' &&
    Number.isFinite(g.fy) &&
    typeof g.fz === 'number' &&
    Number.isFinite(g.fz) &&
    typeof g.ux === 'number' &&
    Number.isFinite(g.ux) &&
    typeof g.uy === 'number' &&
    Number.isFinite(g.uy) &&
    typeof g.uz === 'number' &&
    Number.isFinite(g.uz) &&
    typeof g.grounded === 'boolean' &&
    typeof g.gait === 'number' &&
    Number.isFinite(g.gait)
  );
}

/**
 * Records runs at 30 Hz and persists Personal Best ghosts to localStorage
 * for classic Trackmania ghost-chasing & live checkpoint deltas.
 */
export class GhostRecorder {
  private samples: GhostSample[] = [];
  private nextSampleTime = 0;
  private readonly sampleInterval = 1 / 30;
  public personalBest: GhostRecording | null = null;

  constructor() {
    this.personalBest = this.loadPersonalBest();
  }

  public reset(): void {
    this.samples = [];
    this.nextSampleTime = 0;
  }

  public record(runTime: number, snap: GoatPhysicsSnapshot): void {
    if (runTime < this.nextSampleTime || this.samples.length >= MAX_SAMPLES) return;
    this.nextSampleTime = runTime + this.sampleInterval;

    this.samples.push({
      t: round3(runTime),
      px: round2(snap.position.x),
      py: round2(snap.position.y),
      pz: round2(snap.position.z),
      fx: round3(snap.forward.x),
      fy: round3(snap.forward.y),
      fz: round3(snap.forward.z),
      ux: round3(snap.up.x),
      uy: round3(snap.up.y),
      uz: round3(snap.up.z),
      grounded: snap.grounded,
      gait: round2(snap.gaitPhase),
    });
  }

  public finishRun(totalTime: number, splits: number[]): boolean {
    if (!Number.isFinite(totalTime) || totalTime <= 0) return false;
    if (this.personalBest === null || totalTime < this.personalBest.totalTime) {
      const rec: GhostRecording = {
        totalTime,
        splits: [...splits],
        samples: [...this.samples],
      };
      this.personalBest = rec;
      try {
        localStorage.setItem(PB_STORAGE_KEY, JSON.stringify(rec));
      } catch {
        // Ignore quota errors
      }
      return true;
    }
    return false;
  }

  private loadPersonalBest(): GhostRecording | null {
    try {
      const raw =
        localStorage.getItem(PB_STORAGE_KEY) ?? localStorage.getItem(LEGACY_PB_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<GhostRecording> | null;
      if (
        !parsed ||
        typeof parsed.totalTime !== 'number' ||
        !Number.isFinite(parsed.totalTime) ||
        parsed.totalTime <= 0 ||
        !Array.isArray(parsed.splits) ||
        !parsed.splits.every((v) => typeof v === 'number' && Number.isFinite(v)) ||
        !Array.isArray(parsed.samples) ||
        parsed.samples.length <= 5 ||
        !parsed.samples.every(isValidSample)
      ) {
        return null;
      }
      return {
        totalTime: parsed.totalTime,
        splits: parsed.splits,
        samples: parsed.samples,
      };
    } catch {
      // Corrupted storage
    }
    return null;
  }
}
