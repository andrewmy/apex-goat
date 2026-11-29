const BEST_STYLE_KEY = 'apex-goat-best-style-v1';

export interface ComboSnapshot {
  totalScore: number;
  bestStyle: number;
  activePoints: number;
  multiplier: number;
  timeRemainingFrac: number; // 0..1
  recentTricks: string[];
  lastEvent: 'none' | 'step' | 'bank' | 'bust';
  lastBankedAmount: number;
  eventAge: number;
}

export interface ComboTickResult {
  bankedAmount: number;
}

/**
 * Tony Hawk × Steep style trick-chain tracker:
 * - Chains Wall-Kicks, Slope-Pumps, Headbutt Rams, Apex Bleats, and Mid-Air Flips/Spins
 * - Pauses combo decay while airborne or actively ground-pumping
 * - Banks `activePoints × multiplier` when the timer expires or at the Finish Arch
 * - Busts unbanked points on Wipeout / Off-Cliff
 */
export class ComboTracker {
  public totalScore = 0;
  public bestStyle = 0;

  private activePoints = 0;
  private multiplier = 0;
  private timer = 0;
  private readonly maxWindow = 4.6;
  private recentTricks: string[] = [];

  private lastEvent: ComboSnapshot['lastEvent'] = 'none';
  private lastBankedAmount = 0;
  private eventAge = 99;
  private readonly _tickResult: ComboTickResult = { bankedAmount: 0 };
  private readonly _snapshot: ComboSnapshot = {
    totalScore: 0,
    bestStyle: 0,
    activePoints: 0,
    multiplier: 0,
    timeRemainingFrac: 0,
    recentTricks: this.recentTricks,
    lastEvent: 'none',
    lastBankedAmount: 0,
    eventAge: 99,
  };

  constructor() {
    try {
      const saved = Number(localStorage.getItem(BEST_STYLE_KEY) ?? '0');
      if (Number.isFinite(saved) && saved > 0) this.bestStyle = saved;
    } catch {
      // Ignore storage errors
    }
  }

  public reset(): void {
    this.totalScore = 0;
    this.activePoints = 0;
    this.multiplier = 0;
    this.timer = 0;
    this.recentTricks = [];
    this.lastEvent = 'none';
    this.lastBankedAmount = 0;
    this.eventAge = 99;
  }

  /** Adds a trick to the current chain and returns the new multiplier. */
  public addTrick(label: string, basePoints: number): number {
    if (!Number.isFinite(basePoints) || basePoints <= 0) return this.multiplier;
    this.activePoints += basePoints;
    this.multiplier += 1;
    this.timer = this.maxWindow;
    this.recentTricks.push(label);
    if (this.recentTricks.length > 4) {
      this.recentTricks.shift();
    }
    this.lastEvent = 'step';
    this.eventAge = 0;
    return this.multiplier;
  }

  public update(dt: number, holdDecay: boolean): ComboTickResult {
    this.eventAge += dt;
    this._tickResult.bankedAmount = 0;
    if (this.multiplier <= 0) {
      return this._tickResult;
    }

    if (!holdDecay) {
      this.timer -= dt;
      if (this.timer <= 0) {
        this._tickResult.bankedAmount = this.bank();
      }
    }
    return this._tickResult;
  }

  public bank(): number {
    if (this.multiplier <= 0 || this.activePoints <= 0) return 0;
    const banked = this.activePoints * this.multiplier;
    this.totalScore += banked;
    this.lastBankedAmount = banked;
    this.lastEvent = 'bank';
    this.eventAge = 0;
    this.activePoints = 0;
    this.multiplier = 0;
    this.timer = 0;
    this.recentTricks = [];
    return banked;
  }

  public bust(): boolean {
    if (this.multiplier <= 0) return false;
    this.activePoints = 0;
    this.multiplier = 0;
    this.timer = 0;
    this.recentTricks = [];
    this.lastEvent = 'bust';
    this.eventAge = 0;
    return true;
  }

  public finalizeRun(): { totalScore: number; isNewBestStyle: boolean } {
    this.bank();
    let isNewBestStyle = false;
    if (this.totalScore > this.bestStyle && this.totalScore > 0) {
      this.bestStyle = this.totalScore;
      isNewBestStyle = true;
      try {
        localStorage.setItem(BEST_STYLE_KEY, String(this.bestStyle));
      } catch {
        // Ignore storage errors
      }
    }
    return { totalScore: this.totalScore, isNewBestStyle };
  }

  public getSnapshot(): ComboSnapshot {
    const s = this._snapshot;
    s.totalScore = this.totalScore;
    s.bestStyle = this.bestStyle;
    s.activePoints = this.activePoints;
    s.multiplier = this.multiplier;
    s.timeRemainingFrac = this.multiplier > 0 ? Math.max(0, this.timer / this.maxWindow) : 0;
    s.recentTricks = this.recentTricks;
    s.lastEvent = this.lastEvent;
    s.lastBankedAmount = this.lastBankedAmount;
    s.eventAge = this.eventAge;
    return s;
  }
}
