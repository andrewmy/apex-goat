// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptySnapshot, SurfaceType } from '../types';
import { GoatAudio } from './GoatAudio';

function makeAudioParam() {
  let val = 0;
  return {
    get value() {
      return val;
    },
    set value(v: number) {
      val = v;
    },
    setValueAtTime: vi.fn((v: number) => {
      val = v;
    }),
    linearRampToValueAtTime: vi.fn((v: number) => {
      val = v;
    }),
    exponentialRampToValueAtTime: vi.fn((v: number) => {
      if (v <= 0 || val <= 0) throw new RangeError('Cannot exponentialRamp to/from <= 0');
      val = v;
    }),
    setTargetAtTime: vi.fn((v: number) => {
      val = v;
    }),
  };
}

function makeFakeAudioContext() {
  const counts = { osc: 0, bufferSrc: 0, delay: 0 };
  const ctx = {
    state: 'running' as AudioContextState,
    sampleRate: 44100,
    currentTime: 1.0,
    destination: { connect: vi.fn() },
    resume: vi.fn(() => {
      ctx.state = 'running';
      return Promise.resolve();
    }),
    suspend: vi.fn(() => {
      ctx.state = 'suspended';
      return Promise.resolve();
    }),
    createGain: vi.fn(() => ({ gain: makeAudioParam(), connect: vi.fn(), disconnect: vi.fn() })),
    createBiquadFilter: vi.fn(() => ({
      type: 'lowpass',
      frequency: makeAudioParam(),
      Q: makeAudioParam(),
      gain: makeAudioParam(),
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createDelay: vi.fn(() => {
      counts.delay++;
      return { delayTime: makeAudioParam(), connect: vi.fn(), disconnect: vi.fn() };
    }),
    createBuffer: vi.fn((_ch: number, len: number) => ({
      getChannelData: () => new Float32Array(len),
    })),
    createBufferSource: vi.fn(() => {
      counts.bufferSrc++;
      return {
        buffer: null,
        loop: false,
        addEventListener: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
    }),
    createOscillator: vi.fn(() => {
      counts.osc++;
      return {
        type: 'sine',
        frequency: makeAudioParam(),
        addEventListener: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
    }),
  };
  return { ctx, counts };
}

describe('GoatAudio', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('suppresses node spawning while muted, paused, or suspended and suspends context on pause', () => {
    const { ctx, counts } = makeFakeAudioContext();
    vi.stubGlobal(
      'AudioContext',
      vi.fn(function () {
        return ctx;
      }),
    );

    const audio = new GoatAudio();
    audio.unlock();
    const baseSrc = counts.bufferSrc;
    const baseDelays = counts.delay;
    expect(baseDelays).toBe(3); // shared 3-tap canyon echo bus created once

    // Muted -> no one-shot nodes spawned
    audio.setMuted(true);
    audio.playHoofClack(SurfaceType.Granite, 0.8);
    audio.playJump(0.5);
    audio.playApexBleat();
    audio.playSideSwipeSwing();
    audio.playCliffPuntBleat();
    audio.playPinballClack(1);
    audio.playPinballClack(4);
    audio.playShoveHit(SurfaceType.Granite, 0.8);
    audio.playSpinWhoosh(0.8, false);
    audio.playSpinWhoosh(0.7, true);
    expect(counts.osc).toBe(0);
    expect(counts.bufferSrc).toBe(baseSrc);

    // Unmuted & running -> spawns nodes and reuses shared echo bus (0 new DelayNodes)
    audio.setMuted(false);
    const srcBeforeWhoosh = counts.bufferSrc;
    audio.playSpinWhoosh(0.8, false);
    audio.playSpinWhoosh(0.7, true);
    expect(counts.bufferSrc).toBe(srcBeforeWhoosh + 2);

    audio.playHoofClack(SurfaceType.Granite, 0.8);
    audio.playJump(0.5);
    audio.playLanding(12, true);
    audio.playTrickStomp(2);
    audio.playComboStep(3);
    audio.playComboBank();
    audio.playComboBust();
    audio.playCheckpoint(true, true);
    audio.playBleat();
    audio.playApexBleat();
    audio.playHeadbuttSwing();
    audio.playSideSwipeSwing();
    audio.playHeadbuttHit();
    audio.playCliffPuntBleat();
    const oscBeforePinball = counts.osc;
    audio.playPinballClack(1);
    audio.playPinballClack(4);
    expect(counts.osc).toBe(oscBeforePinball + 6); // 3 tones per pinball clack + rising ding

    // Scaled pinball clack for domino shove spawns 3 tones at reduced intensity, 0 when intensity=0
    const oscBeforeScaledPinball = counts.osc;
    audio.playPinballClack(2, 0.65);
    expect(counts.osc).toBe(oscBeforeScaledPinball + 3);
    audio.playPinballClack(1, 0);
    expect(counts.osc).toBe(oscBeforeScaledPinball + 3);

    // Passive shove audio: low power plays hoof clack only; high power adds thud + light startled bleat
    const oscBeforeShove = counts.osc;
    const srcBeforeShove = counts.bufferSrc;
    audio.playShoveHit(SurfaceType.Granite, 0.1);
    expect(counts.osc).toBe(oscBeforeShove);
    expect(counts.bufferSrc).toBe(srcBeforeShove + 1);
    audio.playShoveHit(SurfaceType.Granite, 0.8);
    expect(counts.osc).toBeGreaterThan(oscBeforeShove);
    expect(counts.bufferSrc).toBeGreaterThan(srcBeforeShove + 1);

    audio.playHazardRoar(4, true);
    audio.playShutter();
    expect(counts.osc).toBeGreaterThan(0);
    expect(counts.bufferSrc).toBeGreaterThan(baseSrc);
    expect(counts.delay).toBe(baseDelays);

    // Paused -> suspends AudioContext and suppresses sounds
    const oscBeforePause = counts.osc;
    audio.setPaused(true);
    expect(ctx.suspend).toHaveBeenCalled();
    audio.playJump(1);
    expect(counts.osc).toBe(oscBeforePause);

    // Suspended context -> suppresses sounds even if unpaused
    audio.setPaused(false);
    ctx.state = 'suspended';
    audio.playBleat();
    expect(counts.osc).toBe(oscBeforePause);

    audio.dispose();
  });

  it('handles zero/negative intensities safely without RangeError and tolerates AudioContext constructor failure', () => {
    const { ctx } = makeFakeAudioContext();
    vi.stubGlobal(
      'AudioContext',
      vi.fn(function () {
        return ctx;
      }),
    );

    const audio = new GoatAudio();
    audio.unlock();
    expect(() => audio.playHoofClack(SurfaceType.Granite, 0)).not.toThrow();
    expect(() => audio.playBleat(0, 0)).not.toThrow();
    expect(() => audio.playShoveHit(SurfaceType.Granite, -1)).not.toThrow();
    expect(() => audio.playShoveHit(SurfaceType.Granite, Number.NaN)).not.toThrow();
    expect(() => audio.playPinballClack(1, Number.NaN)).not.toThrow();
    expect(() => audio.updateContinuous(createEmptySnapshot())).not.toThrow();
    audio.dispose();

    // Failing AudioContext constructor must not crash
    vi.stubGlobal(
      'AudioContext',
      vi.fn(function () {
        throw new Error('blocked');
      }),
    );
    const blocked = new GoatAudio();
    expect(() => blocked.unlock()).not.toThrow();
    blocked.dispose();
  });
});
