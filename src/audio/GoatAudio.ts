import { GoatPhysicsSnapshot, SurfaceType } from '../types';

const MIN_EXP_GAIN = 0.001;

/**
 * Zero-asset procedural Web Audio synthesizer:
 * - Crisp material-aware hoof-clack impulse grains fired by actual IK foot plants
 * - Dynamic high-altitude wind roar scaling with speed + cliff-edge exposure
 * - Loose scree / snow sliding hiss bed
 * - Slope-pump boost whoosh, checkpoint chime, rockslide roar, and cheeky goat bleats!
 */
export class GoatAudio {
  private static readonly MUTE_STORAGE_KEY = 'apex-goat-audio-muted-v1';
  private static readonly BASE_GAIN = 0.62;
  private static readonly PINBALL_DING_NOTES: readonly number[] = [
    880, 987.77, 1108.73, 1318.51, 1479.98, 1760,
  ];

  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private slideGain: GainNode | null = null;
  private slideFilter: BiquadFilterNode | null = null;
  private masterGain: GainNode | null = null;
  private canyonEchoIn: GainNode | null = null;
  private initialized = false;
  private muted = false;
  private paused = false;
  private stormIntensity = 0;
  private windDuckUntil = 0;

  private readonly onGestureResume = (): void => {
    if (this.ctx && !this.paused && this.ctx.state !== 'running') {
      this.ctx.resume().catch(() => {});
    }
  };

  constructor() {
    try {
      this.muted = window.localStorage.getItem(GoatAudio.MUTE_STORAGE_KEY) === '1';
    } catch {
      this.muted = false;
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', this.onGestureResume);
      window.addEventListener('touchend', this.onGestureResume);
      window.addEventListener('keydown', this.onGestureResume);
    }
  }

  public dispose(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerdown', this.onGestureResume);
      window.removeEventListener('touchend', this.onGestureResume);
      window.removeEventListener('keydown', this.onGestureResume);
    }
    if (this.ctx && this.ctx.state === 'running') {
      this.ctx.suspend().catch(() => {});
    }
  }

  public unlock(): void {
    if (this.initialized) {
      if (this.ctx && !this.paused && this.ctx.state !== 'running') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    let ctx: AudioContext;
    try {
      ctx = new AudioCtx();
    } catch {
      return;
    }
    this.ctx = ctx;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.muted || this.paused ? 0.0 : GoatAudio.BASE_GAIN;
    this.masterGain.connect(ctx.destination);

    // Pre-generate 2 seconds of white noise for wind, scree, and clacks
    const sr = ctx.sampleRate;
    this.noiseBuffer = ctx.createBuffer(1, sr * 2, sr);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    // Continuous alpine wind rush layer
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = this.noiseBuffer;
    windSrc.loop = true;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 320;
    this.windFilter.Q.value = 0.9;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0.0;
    windSrc.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.masterGain);
    windSrc.start();

    // Continuous scree gravel / snow surf grain bed
    const slideSrc = ctx.createBufferSource();
    slideSrc.buffer = this.noiseBuffer;
    slideSrc.loop = true;
    this.slideFilter = ctx.createBiquadFilter();
    this.slideFilter.type = 'bandpass';
    this.slideFilter.frequency.value = 1800;
    this.slideFilter.Q.value = 1.4;
    this.slideGain = ctx.createGain();
    this.slideGain.gain.value = 0.0;
    slideSrc.connect(this.slideFilter);
    this.slideFilter.connect(this.slideGain);
    this.slideGain.connect(this.masterGain);
    slideSrc.start();

    // Shared 3-tap alpine canyon echo bus (allocated once instead of per Apex Bleat!)
    this.canyonEchoIn = ctx.createGain();
    this.canyonEchoIn.gain.value = 1.0;
    const echoTimes = [0.24, 0.52, 0.82];
    const echoGains = [0.46, 0.25, 0.12];
    for (let i = 0; i < echoTimes.length; i++) {
      const delay = ctx.createDelay(1.2);
      delay.delayTime.value = echoTimes[i];
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1800 - i * 420;
      const eGain = ctx.createGain();
      eGain.gain.value = echoGains[i];
      this.canyonEchoIn.connect(delay);
      delay.connect(lp);
      lp.connect(eGain);
      eGain.connect(this.masterGain);
    }

    if (!this.paused && ctx.state !== 'running') {
      ctx.resume().catch(() => {});
    }

    this.initialized = true;
  }

  private canPlay(): boolean {
    return (
      this.initialized &&
      !this.muted &&
      !this.paused &&
      this.ctx !== null &&
      this.masterGain !== null &&
      this.ctx.state === 'running'
    );
  }

  private updateMasterGain(): void {
    if (!this.initialized || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const target = this.muted || this.paused ? 0.0 : GoatAudio.BASE_GAIN;
    this.masterGain.gain.setTargetAtTime(target, now, 0.03);
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    try {
      window.localStorage.setItem(GoatAudio.MUTE_STORAGE_KEY, muted ? '1' : '0');
    } catch {
      // Ignore storage failures in restricted browsing modes
    }
    this.updateMasterGain();
  }

  public toggleMuted(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
    this.updateMasterGain();
    if (!this.ctx) return;
    if (paused && this.ctx.state === 'running') {
      this.ctx.suspend().catch(() => {});
    } else if (!paused && this.ctx.state !== 'running') {
      this.ctx.resume().catch(() => {});
    }
  }

  public setStormIntensity(intensity: number): void {
    this.stormIntensity = Math.max(0, Math.min(1, intensity));
  }

  public updateContinuous(snap: GoatPhysicsSnapshot): void {
    if (
      !this.canPlay() ||
      !this.ctx ||
      !this.windGain ||
      !this.windFilter ||
      !this.slideGain ||
      !this.slideFilter
    ) {
      return;
    }
    const now = this.ctx.currentTime;
    const speedNorm = Math.min(1, snap.speed / 36);
    const exposureNorm = Math.min(1, snap.exposureHeight / 120);
    const duckMul = now < this.windDuckUntil ? 0.42 : 1.0;
    const airBonus = snap.grounded ? 0 : 0.08;
    const stormBed = this.stormIntensity * 0.135;
    const targetWindVol =
      (0.02 + speedNorm * speedNorm * 0.19 + exposureNorm * 0.04 + airBonus + stormBed) * duckMul;
    const targetWindFreq =
      240 + speedNorm * 1050 + (snap.grounded ? 0 : 240) + this.stormIntensity * 260;
    this.windGain.gain.setTargetAtTime(targetWindVol, now, 0.05);
    this.windFilter.frequency.setTargetAtTime(targetWindFreq, now, 0.06);

    let slideVol = 0;
    let slideFreq = 1800;
    if (snap.grounded && snap.speed > 5) {
      if (snap.surface === SurfaceType.Scree) {
        slideVol = Math.min(0.28, (snap.speed / 30) * 0.24);
        slideFreq = 1600 + speedNorm * 1400;
      } else if (snap.surface === SurfaceType.Snow) {
        slideVol = Math.min(0.2, (snap.speed / 30) * 0.18);
        slideFreq = 2600 + speedNorm * 1500;
      } else if (Math.abs(snap.steerAngle) > 0.45 && snap.speed > 14) {
        slideVol = 0.08 * speedNorm;
        slideFreq = 2200;
      }
    }
    this.slideGain.gain.setTargetAtTime(slideVol, now, 0.05);
    this.slideFilter.frequency.setTargetAtTime(slideFreq, now, 0.05);
  }

  private playTone(opts: {
    type: OscillatorType;
    startFreq: number;
    endFreq?: number;
    gain: number;
    duration: number;
    delay?: number;
    lowpassFreq?: number;
  }): void {
    if (!this.canPlay() || !this.ctx || !this.masterGain) return;
    const t0 = this.ctx.currentTime + (opts.delay ?? 0);
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = opts.type;
    osc.frequency.setValueAtTime(Math.max(20, opts.startFreq), t0);
    if (opts.endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(
        Math.max(20, opts.endFreq),
        t0 + opts.duration * 0.9,
      );
    }
    gain.gain.setValueAtTime(Math.max(MIN_EXP_GAIN, opts.gain), t0);
    gain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, t0 + opts.duration);

    if (opts.lowpassFreq !== undefined) {
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = opts.lowpassFreq;
      osc.connect(lp);
      lp.connect(gain);
      osc.addEventListener(
        'ended',
        () => {
          osc.disconnect();
          lp.disconnect();
          gain.disconnect();
        },
        { once: true },
      );
    } else {
      osc.connect(gain);
      osc.addEventListener(
        'ended',
        () => {
          osc.disconnect();
          gain.disconnect();
        },
        { once: true },
      );
    }
    gain.connect(this.masterGain);
    osc.start(t0);
    osc.stop(t0 + opts.duration + 0.02);
  }

  private playArpeggio(
    notes: readonly number[],
    stepSec: number,
    gain: number,
    duration: number,
  ): void {
    if (!this.canPlay()) return;
    for (let i = 0; i < notes.length; i++) {
      this.playTone({
        type: 'triangle',
        startFreq: notes[i],
        gain,
        duration,
        delay: i * stepSec,
      });
    }
  }

  private playNoiseBurst(opts: {
    filterType: BiquadFilterType;
    freq: number;
    endFreq?: number;
    q?: number;
    gain: number;
    duration: number;
    delay?: number;
    offsetRange?: number;
  }): void {
    if (!this.canPlay() || !this.ctx || !this.noiseBuffer || !this.masterGain) return;
    const t0 = this.ctx.currentTime + (opts.delay ?? 0);
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = opts.filterType;
    filter.frequency.setValueAtTime(Math.max(20, opts.freq), t0);
    if (opts.endFreq !== undefined) {
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(20, opts.endFreq),
        t0 + opts.duration * 0.75,
      );
    }
    if (opts.q !== undefined) filter.Q.value = opts.q;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(Math.max(MIN_EXP_GAIN, opts.gain), t0);
    gain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, t0 + opts.duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.addEventListener(
      'ended',
      () => {
        src.disconnect();
        filter.disconnect();
        gain.disconnect();
      },
      { once: true },
    );
    src.start(t0, Math.random() * (opts.offsetRange ?? 1.0), opts.duration + 0.015);
  }

  /** Crisp material-aware hoof-clack impulse triggered directly by IK footfalls! */
  public playHoofClack(surface: SurfaceType, intensity: number): void {
    if (!this.canPlay() || intensity <= 0) return;
    const rand = 0.86 + Math.random() * 0.28;
    const vol = Math.min(0.45, intensity * (surface === SurfaceType.Granite ? 0.36 : 0.24));
    if (vol < MIN_EXP_GAIN) return;

    switch (surface) {
      case SurfaceType.Granite:
        this.playNoiseBurst({
          filterType: 'bandpass',
          freq: 1750 * rand,
          q: 4.2,
          gain: vol,
          duration: 0.038,
          offsetRange: 1.2,
        });
        break;
      case SurfaceType.Scree:
        this.playNoiseBurst({
          filterType: 'bandpass',
          freq: 1150 * rand,
          q: 1.6,
          gain: vol,
          duration: 0.07,
          offsetRange: 1.2,
        });
        break;
      case SurfaceType.Snow:
        this.playNoiseBurst({
          filterType: 'lowpass',
          freq: 780 * rand,
          gain: vol,
          duration: 0.065,
          offsetRange: 1.2,
        });
        break;
      case SurfaceType.Turf:
        this.playNoiseBurst({
          filterType: 'lowpass',
          freq: 540 * rand,
          gain: vol,
          duration: 0.055,
          offsetRange: 1.2,
        });
        break;
    }
  }

  public playJump(charge: number): void {
    this.playTone({
      type: 'triangle',
      startFreq: 140 + charge * 60,
      endFreq: 340 + charge * 140,
      gain: 0.16,
      duration: 0.14,
    });
  }

  public playLanding(impactSpeed: number, pumped: boolean): void {
    const strength = Math.min(1, Math.max(0, impactSpeed) / 22);
    this.playTone({
      type: 'sine',
      startFreq: 115,
      endFreq: 38,
      gain: 0.18 + strength * 0.22,
      duration: 0.16,
    });
    if (pumped) {
      this.playTone({
        type: 'sawtooth',
        startFreq: 220,
        endFreq: 520,
        gain: 0.11,
        duration: 0.24,
        lowpassFreq: 1200,
      });
    }
  }

  /** Crisp celebratory arpeggio when stomping a mid-air flip or 360 spin! */
  public playTrickStomp(tier: number): void {
    const notes = tier >= 2 ? [523.25, 659.25, 783.99, 1046.5] : [440, 587.33, 880];
    this.playArpeggio(notes, 0.045, 0.16, 0.2);
  }

  /** Rising musical ping as combo multiplier climbs (x2, x3, x4...) */
  public playComboStep(multiplier: number): void {
    if (multiplier < 2) return;
    const freq = 440 * Math.pow(2, Math.min(14, multiplier - 2) / 12);
    this.playTone({
      type: 'sine',
      startFreq: freq,
      endFreq: freq * 1.12,
      gain: 0.11,
      duration: 0.13,
    });
  }

  /** Warm banking chord when a trick chain locks into total Style Score */
  public playComboBank(): void {
    this.playArpeggio([523.25, 659.25, 783.99], 0.03, 0.1, 0.24);
  }

  /** Quick descending womp when a wipeout busts an unbanked combo */
  public playComboBust(): void {
    this.playTone({
      type: 'sawtooth',
      startFreq: 240,
      endFreq: 95,
      gain: 0.14,
      duration: 0.26,
      lowpassFreq: 650,
    });
  }

  public playCheckpoint(isFinish: boolean, ahead: boolean): void {
    const notes = isFinish
      ? [523.25, 659.25, 783.99, 1046.5]
      : ahead
        ? [587.33, 880]
        : [493.88, 659.25];
    this.playArpeggio(notes, 0.065, 0.14, 0.22);
  }

  private playVocalBleat(opts: {
    basePitch: number;
    pitchRise: number;
    pitchFall: number;
    riseAt: number;
    duration: number;
    sustainAt: number;
    vibRate: number;
    vibDepth: number;
    f1Start: number;
    f1Peak: number;
    f1End: number;
    f1Q: number;
    f1Gain: number;
    f2Freq: number;
    f2Q: number;
    peakGain: number;
    duckSec: number;
    echo?: boolean;
    dryGain?: number;
    echoGain?: number;
    delaySec?: number;
  }): void {
    if (!this.canPlay() || !this.ctx || !this.masterGain) return;
    if (opts.peakGain < MIN_EXP_GAIN || opts.basePitch <= 0) return;

    const now = this.ctx.currentTime + (opts.delaySec ?? 0);
    this.windDuckUntil = Math.max(this.windDuckUntil, now + opts.duckSec);

    const osc = this.ctx.createOscillator();
    const subOsc = this.ctx.createOscillator();
    const vibrato = this.ctx.createOscillator();
    const vibGain = this.ctx.createGain();
    const f1 = this.ctx.createBiquadFilter();
    const f2 = this.ctx.createBiquadFilter();
    const env = this.ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(opts.basePitch, now);
    osc.frequency.linearRampToValueAtTime(opts.basePitch * opts.pitchRise, now + opts.riseAt);
    osc.frequency.exponentialRampToValueAtTime(
      Math.max(40, opts.basePitch * opts.pitchFall),
      now + opts.duration,
    );

    subOsc.type = 'triangle';
    subOsc.frequency.setValueAtTime(opts.basePitch * 0.5, now);
    subOsc.frequency.linearRampToValueAtTime(
      opts.basePitch * 0.5 * opts.pitchRise,
      now + opts.riseAt,
    );
    subOsc.frequency.exponentialRampToValueAtTime(
      Math.max(20, opts.basePitch * 0.5 * opts.pitchFall),
      now + opts.duration,
    );

    vibrato.frequency.value = opts.vibRate;
    vibGain.gain.value = opts.vibDepth;
    vibrato.connect(vibGain);
    vibGain.connect(osc.frequency);

    f1.type = 'peaking';
    f1.frequency.setValueAtTime(opts.f1Start, now);
    f1.frequency.linearRampToValueAtTime(opts.f1Peak, now + opts.riseAt + 0.02);
    f1.frequency.linearRampToValueAtTime(opts.f1End, now + opts.duration);
    f1.Q.value = opts.f1Q;
    f1.gain.value = opts.f1Gain;

    f2.type = 'lowpass';
    f2.frequency.setValueAtTime(opts.f2Freq, now);
    f2.Q.value = opts.f2Q;

    env.gain.setValueAtTime(MIN_EXP_GAIN, now);
    env.gain.linearRampToValueAtTime(opts.peakGain, now + 0.03);
    env.gain.linearRampToValueAtTime(opts.peakGain * 0.88, now + opts.sustainAt);
    env.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + opts.duration + 0.02);

    osc.connect(f1);
    subOsc.connect(f1);
    f1.connect(f2);
    f2.connect(env);
    let dryGainNode: GainNode | null = null;
    if (opts.dryGain !== undefined) {
      dryGainNode = this.ctx.createGain();
      dryGainNode.gain.value = opts.dryGain;
      env.connect(dryGainNode);
      dryGainNode.connect(this.masterGain);
    } else {
      env.connect(this.masterGain);
    }
    let echoGainNode: GainNode | null = null;
    if (opts.echo && this.canyonEchoIn) {
      if (opts.echoGain !== undefined) {
        echoGainNode = this.ctx.createGain();
        echoGainNode.gain.value = opts.echoGain;
        env.connect(echoGainNode);
        echoGainNode.connect(this.canyonEchoIn);
      } else {
        env.connect(this.canyonEchoIn);
      }
    }

    const stopAt = now + opts.duration + 0.04;
    osc.addEventListener(
      'ended',
      () => {
        osc.disconnect();
        subOsc.disconnect();
        vibrato.disconnect();
        vibGain.disconnect();
        f1.disconnect();
        f2.disconnect();
        env.disconnect();
        dryGainNode?.disconnect();
        echoGainNode?.disconnect();
      },
      { once: true },
    );
    osc.start(now);
    subOsc.start(now);
    vibrato.start(now);
    osc.stop(stopAt);
    subOsc.stop(stopAt);
    vibrato.stop(stopAt);
  }

  /** Cheeky, unmistakable dual-formant goat bleat ("MAAA-AAA-AH!") that cuts cleanly over wind */
  public playBleat(pitchMul = 1.0, volumeMul = 1.0, delaySec = 0): void {
    const safePitch = Math.max(0.25, pitchMul);
    const peak = Math.min(0.95, 0.52 * Math.max(0, volumeMul));
    if (peak < MIN_EXP_GAIN) return;

    this.playVocalBleat({
      basePitch: (295 + Math.random() * 50) * safePitch,
      pitchRise: 1.14,
      pitchFall: 0.78,
      riseAt: 0.13,
      duration: 0.44,
      sustainAt: 0.28,
      vibRate: 21 + Math.random() * 4,
      vibDepth: 28 * safePitch,
      f1Start: 760 * safePitch,
      f1Peak: 1020 * safePitch,
      f1End: 680 * safePitch,
      f1Q: 2.4,
      f1Gain: 10,
      f2Freq: 2400 * safePitch,
      f2Q: 2.2,
      peakGain: peak,
      duckSec: 0.55,
      delaySec,
    });
  }

  /** Heroic, loud echoing mountain-canyon Apex Bleat ("BAAA-AA-AA!") with shared alpine echoes */
  public playApexBleat(): void {
    this.playVocalBleat({
      basePitch: 340 + Math.random() * 40,
      pitchRise: 1.24,
      pitchFall: 0.84,
      riseAt: 0.16,
      duration: 0.58,
      sustainAt: 0.36,
      vibRate: 24,
      vibDepth: 34,
      f1Start: 920,
      f1Peak: 1420,
      f1End: 840,
      f1Q: 2.6,
      f1Gain: 12,
      f2Freq: 2800,
      f2Q: 2.0,
      peakGain: 0.68,
      duckSec: 1.05,
      echo: true,
    });
  }

  /** Snappy horn-lunge whoosh when initiating a Headbutt Ram */
  public playHeadbuttSwing(): void {
    this.playNoiseBurst({
      filterType: 'bandpass',
      freq: 340,
      endFreq: 1100,
      q: 2.0,
      gain: 0.22,
      duration: 0.16,
    });
  }

  /** Crisp, higher-pitched lateral horn-whip whoosh when initiating a Side-Swipe */
  public playSideSwipeSwing(): void {
    if (!this.canPlay()) return;
    this.playNoiseBurst({
      filterType: 'bandpass',
      freq: 520,
      endFreq: 210,
      q: 2.6,
      gain: 0.24,
      duration: 0.11,
    });
    this.playTone({
      type: 'triangle',
      startFreq: 520,
      endFreq: 210,
      gain: 0.08,
      duration: 0.11,
    });
  }

  /** Panicked Doppler pitch-drop bleat routed heavily into the shared canyon echo bus */
  public playCliffPuntBleat(): void {
    this.playVocalBleat({
      basePitch: 410 + Math.random() * 25,
      pitchRise: 1.04,
      pitchFall: 0.57,
      riseAt: 0.06,
      duration: 0.65,
      sustainAt: 0.28,
      vibRate: 26,
      vibDepth: 32,
      f1Start: 1080,
      f1Peak: 1180,
      f1End: 620,
      f1Q: 2.4,
      f1Gain: 10,
      f2Freq: 2200,
      f2Q: 1.8,
      peakGain: 0.56,
      duckSec: 0.7,
      echo: true,
      dryGain: 0.38,
      echoGain: 1.15,
    });
  }

  /** Crisp double-clack horn crunch + subtle rising pinball ding when punted goats bowl through packs */
  public playPinballClack(chainStep = 1, intensity = 1.0): void {
    if (!this.canPlay()) return;
    const scale = Number.isFinite(intensity) ? Math.max(0, Math.min(1, intensity)) : 1.0;
    if (scale <= 0.02) return;
    this.playNoiseBurst({
      filterType: 'bandpass',
      freq: 1850,
      q: 3.2,
      gain: 0.24 * scale,
      duration: 0.055,
    });
    this.playNoiseBurst({
      filterType: 'bandpass',
      freq: 2350,
      q: 3.0,
      gain: 0.2 * scale,
      duration: 0.055,
      delay: 0.065,
    });
    this.playTone({
      type: 'triangle',
      startFreq: 280,
      endFreq: 130,
      gain: 0.16 * scale,
      duration: 0.12,
    });
    const notes = GoatAudio.PINBALL_DING_NOTES;
    const idx = Math.max(0, Math.min(notes.length - 1, chainStep - 1));
    const dingNote = notes[idx];
    this.playTone({
      type: 'sine',
      startFreq: dingNote,
      endFreq: dingNote * 1.015,
      gain: 0.13 * scale,
      duration: 0.24,
    });
    this.playTone({
      type: 'triangle',
      startFreq: dingNote * 2,
      gain: 0.045 * scale,
      duration: 0.12,
    });
  }

  /** Speed-scaled passive shoulder-shove thud + light startled bleat (distinctly softer than Headbutt Ram) */
  public playShoveHit(surface: SurfaceType, power: number): void {
    if (!this.canPlay()) return;
    const p = Number.isFinite(power) ? Math.max(0, Math.min(1, power)) : 0;
    this.playHoofClack(surface, 0.55 + p * 0.35);
    if (p <= 0.15) return;
    this.playTone({
      type: 'sine',
      startFreq: 130 + p * 25,
      endFreq: 54,
      gain: 0.11 + p * 0.15,
      duration: 0.11 + p * 0.03,
    });
    this.playNoiseBurst({
      filterType: 'bandpass',
      freq: 950 + p * 450,
      q: 1.9,
      gain: 0.09 + p * 0.13,
      duration: 0.055,
    });
    if (p >= 0.45) {
      this.playBleat(1.32 + Math.random() * 0.18, 0.28 + p * 0.24, 0.03);
    }
  }

  /** Speed-scaled air-whoosh cue when whipping through mid-air spin/flip half-turns */
  public playSpinWhoosh(intensity: number, isFlip = false): void {
    if (!this.canPlay() || intensity <= 0) return;
    const i = Math.min(1, Math.max(0.25, intensity));
    if (isFlip) {
      this.playNoiseBurst({
        filterType: 'bandpass',
        freq: 200 + i * 140,
        endFreq: 560 + i * 520,
        q: 2.0,
        gain: 0.1 + i * 0.11,
        duration: 0.16 + (1 - i) * 0.08,
      });
    } else {
      this.playNoiseBurst({
        filterType: 'bandpass',
        freq: 260 + i * 180,
        endFreq: 760 + i * 680,
        q: 2.4,
        gain: 0.09 + i * 0.11,
        duration: 0.14 + (1 - i) * 0.08,
      });
    }
  }

  /** Meaty horn-crack + sub-bass punch + sample-accurate startled victim bleat! */
  public playHeadbuttHit(): void {
    if (!this.canPlay()) return;
    this.playTone({
      type: 'sine',
      startFreq: 175,
      endFreq: 42,
      gain: 0.42,
      duration: 0.18,
    });
    this.playNoiseBurst({
      filterType: 'bandpass',
      freq: 2100,
      q: 2.8,
      gain: 0.38,
      duration: 0.075,
    });
    this.playBleat(1.28 + Math.random() * 0.18, 1.0, 0.035);
  }

  /** Rumbling alpine rockslide / snow-slab avalanche roar with fracture cracks */
  public playHazardRoar(durationSec = 6.5, isAvalanche = false): void {
    if (!this.canPlay() || !this.ctx || !this.noiseBuffer || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const dur = Math.max(2.0, durationSec);

    const rumbleSrc = this.ctx.createBufferSource();
    rumbleSrc.buffer = this.noiseBuffer;
    rumbleSrc.loop = true;

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(isAvalanche ? 340 : 210, now);
    lp.frequency.linearRampToValueAtTime(isAvalanche ? 540 : 340, now + 1.1);
    lp.frequency.exponentialRampToValueAtTime(95, now + dur);
    lp.Q.value = 1.6;

    const rGain = this.ctx.createGain();
    rGain.gain.setValueAtTime(MIN_EXP_GAIN, now);
    rGain.gain.linearRampToValueAtTime(isAvalanche ? 0.52 : 0.58, now + 0.45);
    rGain.gain.linearRampToValueAtTime(isAvalanche ? 0.44 : 0.48, now + dur * 0.52);
    rGain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + dur);

    rumbleSrc.connect(lp);
    lp.connect(rGain);
    rGain.connect(this.masterGain);
    rumbleSrc.addEventListener(
      'ended',
      () => {
        rumbleSrc.disconnect();
        lp.disconnect();
        rGain.disconnect();
      },
      { once: true },
    );
    rumbleSrc.start(now, Math.random() * 0.5, dur + 0.1);

    const cracks = isAvalanche ? 3 : 5;
    for (let i = 0; i < cracks; i++) {
      this.playNoiseBurst({
        filterType: 'bandpass',
        freq: (isAvalanche ? 1200 : 760) + Math.random() * 520,
        q: isAvalanche ? 1.2 : 2.4,
        gain: isAvalanche ? 0.24 : 0.34,
        duration: isAvalanche ? 0.24 : 0.16,
        delay: i * (isAvalanche ? 0.14 : 0.1) + Math.random() * 0.05,
      });
    }
  }

  /** Snappy dual-curtain mechanical DSLR shutter click for quick screenshots */
  public playShutter(): void {
    this.playNoiseBurst({
      filterType: 'bandpass',
      freq: 3400,
      q: 2.4,
      gain: 0.28,
      duration: 0.026,
      offsetRange: 0.8,
    });
    this.playNoiseBurst({
      filterType: 'bandpass',
      freq: 2450,
      q: 2.0,
      gain: 0.22,
      duration: 0.026,
      delay: 0.032,
      offsetRange: 0.8,
    });
  }
}
