// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComboSnapshot } from '../scoring/ComboTracker';
import { createEmptySnapshot, SurfaceType } from '../types';
import { Hud, formatTime } from './Hud';

function setupHudDom(): void {
  document.body.innerHTML = `
    <div id="lens-overlay"></div>
    <div id="speed-vignette"></div>
    <div id="timer-display"></div>
    <div id="cp-display"></div>
    <div id="alt-display"></div>
    <div id="drop-display"></div>
    <div id="split-delta"></div>
    <div id="speed-display"></div>
    <div id="slope-display"></div>
    <div id="surface-display"></div>
    <div id="speedo-wrap">
      <svg><g id="speedo-ticks"></g><circle id="speed-arc"></circle><circle id="pump-arc"></circle><g id="speed-needle"></g></svg>
    </div>
    <div id="mobile-speed-pill"><span id="m-speed-display"></span><span id="m-surface-display"></span></div>
    <div id="cam-label"></div>
    <div id="m-pb"></div>
    <div id="pause-pb"></div>
    <div id="finish-pb"></div>
    <div id="next-medal-target"></div>
    <div id="scene-pill-text"></div>
    <div id="hazard-pill"><span id="hazard-pill-text"></span></div>
    <button id="mobile-hazard-btn"></button>
    <div id="hazard-warning"><div id="hazard-warn-title"></div><div id="hazard-warn-sub"></div></div>
    <button id="pause-scene-btn"></button>
    <div id="controls-hint"><div id="controls-hint-body"></div></div>
    <button id="help-toggle-chip"></button>
    <button id="mute-indicator"></button>
    <div id="gp-status"></div>
    <div id="start-tips"></div>
    <div id="pause-tricks-list"></div>
    <button id="start-btn"></button>
    <button id="resume-btn"></button>
    <button id="pause-restart-btn"></button>
    <button id="pause-cam-btn"></button>
    <button id="pause-audio-btn"></button>
    <button id="finish-retry-btn"></button>
    <div id="bind-pad-ram"></div>
    <div id="combo-wrap"><div id="combo-pill"><span id="combo-mult"></span><span id="combo-pts"></span><span id="combo-total"></span><div id="combo-chain"></div><div id="combo-bar-fill"></div></div></div>
    <div id="center-banner"><div id="banner-title"></div><div id="banner-sub"></div></div>
    <div id="wipeout-toast"><div id="wipeout-title"></div><div id="wipeout-sub"></div><div id="wipeout-bar-fill"></div></div>
    <div id="micro-toast"></div>
    <div id="trick-feed"></div>
  `;
}

describe('formatTime', () => {
  it('formats seconds as MM:SS.CC and clamps negative inputs to zero', () => {
    expect(formatTime(-5)).toBe('00:00.00');
    expect(formatTime(0)).toBe('00:00.00');
    expect(formatTime(9.05)).toBe('00:09.05');
    expect(formatTime(31.999)).toBe('00:31.99');
    expect(formatTime(65.5)).toBe('01:05.50');
    expect(formatTime(125.12)).toBe('02:05.12');
  });
});

describe('Hud', () => {
  beforeEach(() => {
    setupHudDom();
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: false,
        media: '',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('updates Personal Best medal targets and input device glyphs (keyboard, gamepad, touch)', () => {
    const hud = new Hud();
    hud.setPersonalBest(null);
    expect(document.getElementById('next-medal-target')!.textContent).toBe('BRONZE 00:46.00');
    hud.setPersonalBest(42);
    expect(document.getElementById('next-medal-target')!.textContent).toBe('SILVER 00:38.00');
    hud.setPersonalBest(35);
    expect(document.getElementById('next-medal-target')!.textContent).toBe('GOLD 00:32.00');
    hud.setPersonalBest(30);
    expect(document.getElementById('next-medal-target')!.textContent).toBe('★ GOLD 00:32.00');

    hud.setInputDevice('gamepad', true, 'playstation');
    expect(document.getElementById('start-btn')!.textContent).toContain('×');
    expect(document.getElementById('controls-hint-body')!.textContent).toContain('↓');
    expect(document.getElementById('bind-pad-ram')!.textContent).toBe('□ / STEER+□');
    expect(document.getElementById('pause-tricks-list')!.textContent).toContain('PINBALL PUNT!');

    hud.setInputDevice('keyboard', false, 'xbox');
    expect(document.getElementById('start-btn')!.textContent).toContain('Space');
    expect(document.getElementById('controls-hint-body')!.textContent).toContain('A/D+F');

    hud.setInputDevice('touch', false, 'xbox');
    expect(document.getElementById('start-btn')!.textContent).toBe('Drop In');
    expect(document.getElementById('controls-hint-body')!.textContent).toContain('Stick+RAM');
  });

  it('updates speedometer, clue priorities, wipeout toast, hazard status, and combo with compositor scaleX', () => {
    const hud = new Hud();
    const snap = createEmptySnapshot();
    snap.grounded = true;
    snap.speed = 30; // 108 km/h
    snap.surface = SurfaceType.Scree;
    snap.pumpingNow = true;
    snap.slopeDeg = 28;
    snap.position.set(0, 650, 0);

    hud.update(12.5, 2, 6, snap, 120, 60, 1 / 60);
    expect(document.getElementById('timer-display')!.textContent).toBe('00:12.50');
    expect(document.getElementById('cp-display')!.textContent).toBe('CP 2/6');
    expect(document.getElementById('alt-display')!.textContent).toBe('ALT 2760m');
    expect(document.getElementById('speed-display')!.textContent).toBe('108');
    expect(document.getElementById('slope-display')!.textContent).toContain('PUMPING ++');
    expect(document.getElementById('speed-arc')!.style.strokeDashoffset).not.toBe('');

    // Wipeout show/progress/hide
    hud.showWipeout('WIPEOUT', 'Hard impact');
    expect(document.getElementById('wipeout-toast')!.classList.contains('visible')).toBe(true);
    hud.updateWipeoutProgress(0.5);
    expect(document.getElementById('wipeout-bar-fill')!.style.transform).toBe('scaleX(0.50)');
    hud.hideWipeout();
    expect(document.getElementById('wipeout-toast')!.classList.contains('visible')).toBe(false);

    // Hazard status active vs cooldown
    hud.updateHazardStatus(true, 'avalanche', 140, 0);
    expect(document.getElementById('hazard-warning')!.classList.contains('visible')).toBe(true);
    expect(document.getElementById('hazard-warn-title')!.textContent).toContain('AVALANCHE');
    hud.updateHazardStatus(false, 'rockslide', 0, 5.2);
    expect(document.getElementById('hazard-pill-text')!.textContent).toContain('6S');

    // Combo active -> bank -> bust -> idle
    const combo: ComboSnapshot = {
      totalScore: 500,
      bestStyle: 1200,
      activePoints: 350,
      multiplier: 2,
      timeRemainingFrac: 0.75,
      recentTricks: ['FRONTFLIP', 'SLOPE PUMP'],
      lastEvent: 'step',
      lastBankedAmount: 0,
      eventAge: 0.1,
    };
    hud.updateCombo(combo);
    expect(document.getElementById('combo-wrap')!.classList.contains('visible')).toBe(true);
    expect(document.getElementById('combo-pill')!.classList.contains('pop')).toBe(true);
    expect(document.getElementById('combo-mult')!.textContent).toBe('×2');
    expect(document.getElementById('combo-bar-fill')!.style.transform).toBe('scaleX(0.75)');

    hud.updateCombo({ ...combo, multiplier: 0, lastEvent: 'bust', eventAge: 0.2 });
    expect(document.getElementById('combo-mult')!.textContent).toBe('BUSTED');
  });

  it('stacks distinct trick feed items, escalates repeated keys, caps at 4, and expires or clears cleanly', () => {
    vi.useFakeTimers();
    const hud = new Hud();
    const feed = document.getElementById('trick-feed')!;

    hud.pushTrickFeed({
      key: 'side-swipe',
      title: 'SIDE-SWIPE!',
      points: 250,
      mult: 1,
      tone: 'swipe',
      durationMs: 2000,
    });
    hud.pushTrickFeed({
      key: 'pinball-punt',
      title: '⚡ PINBALL PUNT!',
      points: 300,
      mult: 2,
      tone: 'pinball',
      durationMs: 2000,
    });
    expect(feed.children).toHaveLength(2);

    // Repeat pinball-punt escalates in place (×2, +600) instead of adding a duplicate row
    hud.pushTrickFeed({
      key: 'pinball-punt',
      title: '⚡ PINBALL PUNT!',
      points: 300,
      mult: 3,
      tone: 'pinball',
      durationMs: 2000,
    });
    expect(feed.children).toHaveLength(2);
    const pinballEl = feed.children[1] as HTMLElement;
    expect(pinballEl.classList.contains('tone-pinball')).toBe(true);
    expect(pinballEl.textContent).toContain('⚡ PINBALL PUNT ×2!');
    expect(pinballEl.textContent).toContain('+600 · ×3');

    // Exceeding 4 distinct keys evicts oldest
    hud.pushTrickFeed({
      key: 'cliff-punt',
      title: '⛰💨 CLIFF PUNT!',
      points: 350,
      mult: 4,
      tone: 'cliff',
    });
    hud.pushTrickFeed({
      key: 'wall-kick',
      title: 'WALL KICK!',
      points: 220,
      mult: 5,
      tone: 'trick',
    });
    hud.pushTrickFeed({
      key: 'slope-pump',
      title: 'SLOPE PUMP!',
      points: 280,
      mult: 6,
      tone: 'trick',
    });
    expect(feed.children).toHaveLength(4);
    expect(feed.textContent).not.toContain('SIDE-SWIPE');

    // Auto-fades and removes after duration
    vi.advanceTimersByTime(2200);
    expect(feed.children).toHaveLength(0);

    // clearSplitDelta() also clears active feed items immediately
    hud.pushTrickFeed({
      key: 'cliff-punt',
      title: '⛰💨 CLIFF PUNT!',
      points: 350,
      mult: 2,
      tone: 'cliff',
    });
    expect(feed.children).toHaveLength(1);
    hud.clearSplitDelta();
    expect(feed.children).toHaveLength(0);
  });
});
