import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ComboTracker } from './ComboTracker';

function installMemoryStorage(): { store: Map<string, string>; storage: Storage } {
  const store = new Map<string, string>();
  const storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (idx: number) => Array.from(store.keys())[idx] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  } satisfies Storage;
  vi.stubGlobal('localStorage', storage);
  return { store, storage };
}

describe('ComboTracker', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    installMemoryStorage();
  });

  it('chains tricks, increments multiplier, and caps recentTricks to 4', () => {
    const tracker = new ComboTracker();

    expect(tracker.addTrick('WALL KICK', 220)).toBe(1);
    expect(tracker.addTrick('SLOPE PUMP', 250)).toBe(2);
    expect(tracker.addTrick('FRONTFLIP', 350)).toBe(3);
    expect(tracker.addTrick('APEX BLEAT', 180)).toBe(4);
    expect(tracker.addTrick('HEADBUTT RAM', 250)).toBe(5);

    const snap = tracker.getSnapshot();
    expect(snap.activePoints).toBe(1250);
    expect(snap.multiplier).toBe(5);
    expect(snap.timeRemainingFrac).toBe(1);
    expect(snap.recentTricks).toEqual(['SLOPE PUMP', 'FRONTFLIP', 'APEX BLEAT', 'HEADBUTT RAM']);
    expect(snap.lastEvent).toBe('step');
    expect(snap.eventAge).toBe(0);
  });

  it('ignores zero, negative, or NaN basePoints so the combo never gets stuck at 0%', () => {
    const tracker = new ComboTracker();
    expect(tracker.addTrick('BAD ZERO', 0)).toBe(0);
    expect(tracker.addTrick('BAD NEG', -100)).toBe(0);
    expect(tracker.addTrick('BAD NAN', Number.NaN)).toBe(0);
    expect(tracker.getSnapshot().multiplier).toBe(0);
    expect(tracker.finalizeRun()).toEqual({ totalScore: 0, isNewBestStyle: false });
  });

  it('pauses decay while holdDecay is true and auto-banks when timer expires', () => {
    const tracker = new ComboTracker();
    tracker.addTrick('WALL KICK', 200);
    tracker.addTrick('SLOPE PUMP', 300);

    // Holding decay (airborne / pumping) keeps combo alive indefinitely
    expect(tracker.update(10, true)).toEqual({ bankedAmount: 0 });
    expect(tracker.getSnapshot().timeRemainingFrac).toBe(1);
    expect(tracker.getSnapshot().eventAge).toBeCloseTo(10);

    // Partial decay reduces remaining time without banking yet
    expect(tracker.update(2.3, false)).toEqual({ bankedAmount: 0 });
    expect(tracker.getSnapshot().timeRemainingFrac).toBeCloseTo(0.5, 2);

    // Crossing the 4.6s window banks activePoints * multiplier
    expect(tracker.update(2.4, false)).toEqual({ bankedAmount: 1000 });
    const snap = tracker.getSnapshot();
    expect(snap.totalScore).toBe(1000);
    expect(snap.activePoints).toBe(0);
    expect(snap.multiplier).toBe(0);
    expect(snap.recentTricks).toEqual([]);
    expect(snap.lastEvent).toBe('bank');
    expect(snap.lastBankedAmount).toBe(1000);
    expect(snap.eventAge).toBe(0);
  });

  it('returns 0 when banking an empty combo', () => {
    const tracker = new ComboTracker();
    expect(tracker.bank()).toBe(0);
    expect(tracker.getSnapshot().lastEvent).toBe('none');
  });

  it('busts only unbanked tricks and preserves already-banked totalScore', () => {
    const tracker = new ComboTracker();
    expect(tracker.bust()).toBe(false);

    tracker.addTrick('WALL KICK', 200);
    tracker.bank();
    expect(tracker.totalScore).toBe(200);

    tracker.addTrick('FRONTFLIP', 350);
    tracker.addTrick('360 SPIN', 350);
    expect(tracker.bust()).toBe(true);

    const snap = tracker.getSnapshot();
    expect(snap.totalScore).toBe(200);
    expect(snap.activePoints).toBe(0);
    expect(snap.multiplier).toBe(0);
    expect(snap.recentTricks).toEqual([]);
    expect(snap.lastEvent).toBe('bust');
    expect(snap.eventAge).toBe(0);
  });

  it('finalizes runs, persists new bestStyle, and loads saved bestStyle', () => {
    const { store } = installMemoryStorage();
    const tracker = new ComboTracker();

    tracker.addTrick('FRONTFLIP', 350);
    tracker.addTrick('SLOPE PUMP', 250);
    const first = tracker.finalizeRun();
    expect(first).toEqual({ totalScore: 1200, isNewBestStyle: true });
    expect(tracker.bestStyle).toBe(1200);
    expect(store.get('apex-goat-best-style-v1')).toBe('1200');

    // Reset clears run score but retains personal best style
    tracker.reset();
    expect(tracker.totalScore).toBe(0);
    expect(tracker.bestStyle).toBe(1200);

    // Lower score does not overwrite bestStyle
    tracker.addTrick('WALL KICK', 220);
    expect(tracker.finalizeRun()).toEqual({ totalScore: 220, isNewBestStyle: false });
    expect(tracker.bestStyle).toBe(1200);

    // New instance loads persisted bestStyle
    const reloaded = new ComboTracker();
    expect(reloaded.bestStyle).toBe(1200);
  });

  it('tolerates invalid or throwing localStorage without crashing', () => {
    const { store } = installMemoryStorage();
    store.set('apex-goat-best-style-v1', 'not-a-number');
    expect(new ComboTracker().bestStyle).toBe(0);

    store.set('apex-goat-best-style-v1', '-500');
    expect(new ComboTracker().bestStyle).toBe(0);

    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota');
      },
    });
    const safeTracker = new ComboTracker();
    safeTracker.addTrick('WALL KICK', 220);
    expect(safeTracker.finalizeRun()).toEqual({ totalScore: 220, isNewBestStyle: true });
  });
});
