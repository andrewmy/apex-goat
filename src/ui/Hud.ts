import { CameraMode } from '../camera/GoatCamera';
import { isCompactViewport } from '../input/TouchControls';
import { getSurfaceConfig } from '../physics/SurfaceMaterials';
import { ComboSnapshot } from '../scoring/ComboTracker';
import { GamepadLayout, GoatPhysicsSnapshot, InputDevice, SurfaceType } from '../types';
import { HazardFlavor } from '../world/AlpineHazard';
import { MEDAL_TARGETS, SplitEvent } from '../world/Checkpoints';
import { ScenePreset } from '../world/WeatherPresets';

export type TrickFeedTone = 'cliff' | 'pinball' | 'swipe' | 'trick';

interface TrickFeedEntry {
  el: HTMLDivElement;
  labelEl: HTMLSpanElement;
  metaEl: HTMLSpanElement;
  baseTitle: string;
  count: number;
  totalPoints: number;
  fadeTimer: number;
  removeTimer: number;
}

interface PadGlyphs {
  label: string;
  accel: string;
  brake: string;
  jump: string;
  pump: string;
  back: string;
  ram: string;
  restart: string;
  cp: string;
  cam: string;
  pause: string;
}

const PAD_GLYPHS: Record<GamepadLayout, PadGlyphs> = {
  xbox: {
    label: 'Xbox',
    accel: 'RT',
    brake: 'LT',
    jump: 'A',
    pump: 'RB',
    back: 'B',
    ram: 'X',
    restart: 'Y',
    cp: 'LB',
    cam: 'VIEW',
    pause: 'MENU',
  },
  playstation: {
    label: 'DualSense',
    accel: 'R2',
    brake: 'L2',
    jump: '×',
    pump: 'R1',
    back: '○',
    ram: '□',
    restart: '△',
    cp: 'L1',
    cam: 'CREATE',
    pause: 'OPTIONS',
  },
};

export function formatTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const mins = Math.floor(clamped / 60);
  const rem = clamped - mins * 60;
  const whole = Math.floor(rem);
  const cs = Math.floor((rem - whole) * 100);
  return `${String(mins).padStart(2, '0')}:${String(whole).padStart(
    2,
    '0',
  )}.${String(cs).padStart(2, '0')}`;
}

export class Hud {
  private readonly timerEl = document.getElementById('timer-display')!;
  private readonly cpEl = document.getElementById('cp-display')!;
  private readonly altEl = document.getElementById('alt-display')!;
  private readonly dropEl = document.getElementById('drop-display')!;
  private readonly deltaEl = document.getElementById('split-delta')!;
  private readonly speedEl = document.getElementById('speed-display')!;
  private readonly slopeEl = document.getElementById('slope-display')!;
  private readonly surfaceEl = document.getElementById('surface-display')!;
  private readonly speedoWrapEl = document.getElementById('speedo-wrap')!;
  private readonly mSpeedPillEl = document.getElementById('mobile-speed-pill');
  private readonly mSpeedEl = document.getElementById('m-speed-display');
  private readonly mSurfaceEl = document.getElementById('m-surface-display');
  private readonly pausePbEl = document.getElementById('pause-pb');
  private readonly finishPbEl = document.getElementById('finish-pb');
  private readonly nextMedalEl = document.getElementById('next-medal-target');
  private readonly scenePillTextEl = document.getElementById('scene-pill-text');
  private readonly hazardPillEl = document.getElementById('hazard-pill');
  private readonly hazardPillTextEl = document.getElementById('hazard-pill-text');
  private readonly mobileHazardBtnEl = document.getElementById('mobile-hazard-btn');
  private readonly hazardWarningEl = document.getElementById('hazard-warning');
  private readonly hazardWarnTitleEl = document.getElementById('hazard-warn-title');
  private readonly hazardWarnSubEl = document.getElementById('hazard-warn-sub');
  private readonly pauseSceneBtnEl = document.getElementById('pause-scene-btn');
  private readonly speedArcEl = document.getElementById('speed-arc') as unknown as SVGCircleElement;
  private readonly pumpArcEl = document.getElementById('pump-arc') as unknown as SVGCircleElement;
  private readonly needleEl = document.getElementById('speed-needle') as unknown as SVGGElement;
  private readonly camLabelEl = document.getElementById('cam-label')!;
  private readonly pbEl = document.getElementById('m-pb')!;
  private readonly speedVigEl = document.getElementById('speed-vignette')!;
  private readonly lensOverlayEl = document.getElementById('lens-overlay')!;
  private readonly controlsHintEl = document.getElementById('controls-hint')!;
  private readonly controlsHintBodyEl = document.getElementById('controls-hint-body')!;
  private readonly helpToggleChipEl = document.getElementById('help-toggle-chip');
  private readonly muteIndicatorEl = document.getElementById('mute-indicator');
  private readonly gpStatusEl = document.getElementById('gp-status');
  private readonly startTipsEl = document.getElementById('start-tips');
  private readonly pauseTricksEl = document.getElementById('pause-tricks-list');
  private readonly startBtnEl = document.getElementById('start-btn');
  private readonly resumeBtnEl = document.getElementById('resume-btn');
  private readonly pauseRestartBtnEl = document.getElementById('pause-restart-btn');
  private readonly pauseCamBtnEl = document.getElementById('pause-cam-btn');
  private readonly pauseAudioBtnEl = document.getElementById('pause-audio-btn');
  private readonly finishRetryBtnEl = document.getElementById('finish-retry-btn');
  private readonly bindPadHeadEl = document.getElementById('bind-pad-head');
  private readonly bindPadDriveEl = document.getElementById('bind-pad-drive');
  private readonly bindPadJumpEl = document.getElementById('bind-pad-jump');
  private readonly bindPadPumpEl = document.getElementById('bind-pad-pump');
  private readonly bindPadRamEl = document.getElementById('bind-pad-ram');
  private readonly bindPadResetEl = document.getElementById('bind-pad-reset');
  private readonly bindPadMiscEl = document.getElementById('bind-pad-misc');
  private readonly comboWrapEl = document.getElementById('combo-wrap')!;
  private readonly comboPillEl = document.getElementById('combo-pill')!;
  private readonly comboMultEl = document.getElementById('combo-mult')!;
  private readonly comboPtsEl = document.getElementById('combo-pts')!;
  private readonly comboTotalEl = document.getElementById('combo-total')!;
  private readonly comboChainEl = document.getElementById('combo-chain')!;
  private readonly comboBarFillEl = document.getElementById('combo-bar-fill')!;

  private readonly speedArcLen = 326.73; // 260° of r=72
  private readonly pumpArcLen = 263.2; // 260° of r=58
  private readonly maxDialKmh = 180;
  private smoothedKmh = 0;

  private readonly bannerEl = document.getElementById('center-banner')!;
  private readonly bannerTitleEl = document.getElementById('banner-title')!;
  private readonly bannerSubEl = document.getElementById('banner-sub')!;
  private bannerTimeout: number | null = null;

  private readonly wipeoutToastEl = document.getElementById('wipeout-toast')!;
  private readonly wipeoutTitleEl = document.getElementById('wipeout-title')!;
  private readonly wipeoutSubEl = document.getElementById('wipeout-sub')!;
  private readonly wipeoutBarFillEl = document.getElementById('wipeout-bar-fill')!;

  private readonly microToastEl = document.getElementById('micro-toast')!;
  private microToastTimeout: number | null = null;

  private readonly trickFeedEl = document.getElementById('trick-feed');
  private readonly trickFeedEntries = new Map<string, TrickFeedEntry>();

  private audioMuted = false;
  private controlsHelpVisible = false;
  private currentScenePreset: ScenePreset | null = null;
  private lastTimerText = '';
  private lastCpText = '';
  private lastAltText = '';
  private lastDropText = '';
  private lastHazardPillText = '';
  private lastHazardWarnSub = '';
  private lastHazardVisible = false;
  private lastHazardActive = false;
  private lastHazardCooling = false;

  private lastSpeedText = '';
  private lastSlopeText = '';
  private lastSurface: SurfaceType | null = null;
  private lastSurge = false;
  private lastRedline = false;
  private lastSpeedArcOffset = '';
  private lastNeedleTransform = '';
  private lastPumpArcOffset = '';
  private lastSpeedVigOpacity = '';
  private lastWipeoutTransform = '';
  private lastComboVisible = false;
  private lastComboStateKey = '';
  private lastComboBarTransform = '';
  private lastComboMult = 0;
  private currentCamMode: CameraMode = 'chase';
  private lastFpsDisplay = 0;
  private activeDevice: InputDevice | null = null;
  private activeLayout: GamepadLayout = 'xbox';
  private lastGpConnected: boolean | null = null;

  constructor() {
    this.buildSpeedoTicks();
  }

  /** Generates crisp radial tick marks & scale numbers (0..180 km/h) inside the SVG dial */
  private buildSpeedoTicks(): void {
    const g = document.getElementById('speedo-ticks');
    if (!g) return;
    const ns = 'http://www.w3.org/2000/svg';
    const steps = 18; // every 10 km/h
    for (let i = 0; i <= steps; i++) {
      const frac = i / steps;
      const kmhVal = i * 10;
      const isMajor = kmhVal % 20 === 0;
      const isRedline = kmhVal >= 140;
      const deg = -130 + frac * 260;
      const rad = ((deg - 90) * Math.PI) / 180;

      const rOuter = 82;
      const rInner = isMajor ? 75 : 78;
      const line = document.createElementNS(ns, 'line');
      line.setAttribute('x1', (90 + Math.cos(rad) * rInner).toFixed(1));
      line.setAttribute('y1', (90 + Math.sin(rad) * rInner).toFixed(1));
      line.setAttribute('x2', (90 + Math.cos(rad) * rOuter).toFixed(1));
      line.setAttribute('y2', (90 + Math.sin(rad) * rOuter).toFixed(1));
      line.setAttribute(
        'stroke',
        isRedline
          ? 'rgba(255, 92, 92, 0.85)'
          : isMajor
            ? 'rgba(235, 245, 255, 0.72)'
            : 'rgba(235, 245, 255, 0.28)',
      );
      line.setAttribute('stroke-width', isMajor ? '1.8' : '1');
      line.setAttribute('stroke-linecap', 'round');
      g.appendChild(line);

      // Major speed labels at 0, 60, 120, 180
      if (kmhVal % 60 === 0) {
        const rTxt = 47;
        const txt = document.createElementNS(ns, 'text');
        txt.setAttribute('x', (90 + Math.cos(rad) * rTxt).toFixed(1));
        txt.setAttribute('y', (90 + Math.sin(rad) * rTxt + 3).toFixed(1));
        txt.setAttribute('text-anchor', 'middle');
        txt.setAttribute('font-size', '8.5');
        txt.setAttribute('font-weight', '700');
        txt.setAttribute(
          'fill',
          isRedline ? 'rgba(255, 118, 108, 0.85)' : 'rgba(210, 228, 248, 0.5)',
        );
        txt.textContent = String(kmhVal);
        g.appendChild(txt);
      }
    }
  }

  public setPersonalBest(pbSec: number | null): void {
    const formatted = pbSec !== null ? formatTime(pbSec) : '--:--.--';
    this.pbEl.textContent = formatted;
    if (this.pausePbEl) {
      this.pausePbEl.textContent = formatted;
    }
    if (this.finishPbEl) {
      this.finishPbEl.textContent = formatted;
    }
    if (this.nextMedalEl) {
      if (pbSec === null || pbSec > MEDAL_TARGETS.bronze) {
        this.nextMedalEl.textContent = `BRONZE ${formatTime(MEDAL_TARGETS.bronze)}`;
        this.nextMedalEl.style.color = '#f0a675';
      } else if (pbSec > MEDAL_TARGETS.silver) {
        this.nextMedalEl.textContent = `SILVER ${formatTime(MEDAL_TARGETS.silver)}`;
        this.nextMedalEl.style.color = '#d8e3f0';
      } else if (pbSec > MEDAL_TARGETS.gold) {
        this.nextMedalEl.textContent = `GOLD ${formatTime(MEDAL_TARGETS.gold)}`;
        this.nextMedalEl.style.color = '#ffd447';
      } else {
        this.nextMedalEl.textContent = `★ GOLD ${formatTime(MEDAL_TARGETS.gold)}`;
        this.nextMedalEl.style.color = '#47ff9c';
      }
    }
  }

  public setScenePreset(preset: ScenePreset): void {
    this.currentScenePreset = preset;
    if (this.scenePillTextEl) {
      this.scenePillTextEl.textContent = `${preset.icon} ${preset.shortLabel} · ${preset.clock}`;
    }
    this.renderPauseSceneButton();
  }

  private renderPauseSceneButton(): void {
    if (!this.pauseSceneBtnEl || !this.currentScenePreset) return;
    const isKeyboard = this.activeDevice === null || this.activeDevice === 'keyboard';
    const keySuffix = isKeyboard ? ' (T)' : '';
    this.pauseSceneBtnEl.textContent = `${this.currentScenePreset.icon} ${this.currentScenePreset.shortLabel}${keySuffix}`;
  }

  public setAudioMuted(muted: boolean): void {
    this.audioMuted = muted;
    if (this.muteIndicatorEl) {
      this.muteIndicatorEl.classList.toggle('hidden', !muted);
    }
    this.renderPauseAudioButton();
  }

  private renderPauseAudioButton(): void {
    if (!this.pauseAudioBtnEl) return;
    const isKeyboard = this.activeDevice === null || this.activeDevice === 'keyboard';
    const keySuffix = isKeyboard ? ' (U)' : '';
    this.pauseAudioBtnEl.textContent = this.audioMuted
      ? `🔇 Audio: Off${keySuffix}`
      : `🔊 Audio: On${keySuffix}`;
    this.pauseAudioBtnEl.classList.toggle('muted', this.audioMuted);
  }

  public setControlsHelpVisible(visible: boolean): void {
    this.controlsHelpVisible = visible;
    this.controlsHintEl.classList.toggle('visible', visible);
    if (this.helpToggleChipEl) {
      this.helpToggleChipEl.classList.toggle('hidden', visible);
    }
  }

  public toggleControlsHelp(): boolean {
    this.setControlsHelpVisible(!this.controlsHelpVisible);
    return this.controlsHelpVisible;
  }

  public showMicroToast(message: string, durationMs = 1350): void {
    this.microToastEl.textContent = message;
    this.microToastEl.classList.add('visible');
    if (this.microToastTimeout !== null) {
      window.clearTimeout(this.microToastTimeout);
    }
    this.microToastTimeout = window.setTimeout(() => {
      this.microToastEl.classList.remove('visible');
    }, durationMs);
  }

  public showWipeout(title: string, reason: string): void {
    const isTouch = this.activeDevice === 'touch';
    const isPad = this.activeDevice === 'gamepad';
    const g = PAD_GLYPHS[this.activeLayout];
    const skipHint = isTouch
      ? 'Tap LEAP to skip'
      : isPad
        ? `${g.jump} / ${g.restart} to recover`
        : 'SPACE / R to recover';
    this.wipeoutTitleEl.textContent = title;
    this.wipeoutSubEl.textContent = `${reason} · ${skipHint}`;
    this.wipeoutBarFillEl.style.transform = 'scaleX(1.00)';
    this.lastWipeoutTransform = 'scaleX(1.00)';
    this.wipeoutToastEl.classList.add('visible');
  }

  public updateWipeoutProgress(remainingFrac: number): void {
    const clamped = Math.max(0, Math.min(1, remainingFrac));
    const transform = `scaleX(${clamped.toFixed(2)})`;
    if (transform !== this.lastWipeoutTransform) {
      this.lastWipeoutTransform = transform;
      this.wipeoutBarFillEl.style.transform = transform;
    }
  }

  public hideWipeout(): void {
    this.wipeoutToastEl.classList.remove('visible');
  }

  public updateHazardStatus(
    active: boolean,
    flavor: HazardFlavor,
    speedKmh: number,
    cooldownSec: number,
  ): void {
    const isAvalanche = flavor === 'avalanche';

    if (this.hazardWarningEl) {
      if (active !== this.lastHazardVisible) {
        this.lastHazardVisible = active;
        this.hazardWarningEl.classList.toggle('visible', active);
        if (active && this.hazardWarnTitleEl) {
          this.hazardWarnTitleEl.textContent = isAvalanche
            ? '⚠ SLAB AVALANCHE'
            : '⚠ ROCKSLIDE WARNING';
        }
      }
      if (active && this.hazardWarnSubEl) {
        const sub =
          speedKmh > 15
            ? `${speedKmh} KM/H · DODGE LATERALLY OR LEAP!`
            : 'FRACTURING ABOVE · DODGE LATERALLY OR LEAP!';
        if (sub !== this.lastHazardWarnSub) {
          this.lastHazardWarnSub = sub;
          this.hazardWarnSubEl.textContent = sub;
        }
      }
    }

    const cooling = !active && cooldownSec > 0.05;
    let pillText: string;
    let mobileText: string;
    if (active) {
      pillText = isAvalanche ? '⚠ AVALANCHE' : '⚠ ROCKSLIDE';
      mobileText = '⚠ LIVE';
    } else if (cooling) {
      const sec = Math.ceil(cooldownSec);
      pillText = `${isAvalanche ? '❄' : '⛰'} ${sec}S`;
      mobileText = `⛰ ${sec}S`;
    } else {
      pillText = isAvalanche ? '❄ AVALANCHE' : '⛰ ROCKSLIDE';
      mobileText = isAvalanche ? '❄ SLAB' : '⛰ SLIDE';
    }

    if (pillText !== this.lastHazardPillText) {
      this.lastHazardPillText = pillText;
      if (this.hazardPillTextEl) this.hazardPillTextEl.textContent = pillText;
      if (this.mobileHazardBtnEl) this.mobileHazardBtnEl.textContent = mobileText;
    }

    if (active !== this.lastHazardActive || cooling !== this.lastHazardCooling) {
      this.lastHazardActive = active;
      this.lastHazardCooling = cooling;
      if (this.hazardPillEl) {
        this.hazardPillEl.classList.toggle('active', active);
        this.hazardPillEl.classList.toggle('cooldown', cooling);
      }
      if (this.mobileHazardBtnEl) {
        this.mobileHazardBtnEl.classList.toggle('active', active);
        this.mobileHazardBtnEl.classList.toggle('cooldown', cooling);
      }
    }
  }

  public setCameraMode(mode: CameraMode): void {
    this.currentCamMode = mode;
    this.renderCamLabel(this.lastFpsDisplay);
    this.lensOverlayEl.style.opacity = mode === 'gopro' ? '1' : '0.35';
  }

  private renderCamLabel(fps: number): void {
    const camName = this.currentCamMode === 'gopro' ? 'GOPRO POV' : 'CHASE CAM';
    const fpsStr = fps > 0 ? `${fps} FPS` : '-- FPS';
    this.camLabelEl.textContent = `${camName} · ${fpsStr}`;
  }

  public showBanner(title: string, sub: string, durationMs = 1750): void {
    this.bannerTitleEl.textContent = title;
    this.bannerSubEl.textContent = sub;
    this.bannerEl.classList.add('visible');
    if (this.bannerTimeout !== null) {
      window.clearTimeout(this.bannerTimeout);
    }
    this.bannerTimeout = window.setTimeout(() => {
      this.bannerEl.classList.remove('visible');
    }, durationMs);
  }

  public onSplit(ev: SplitEvent): void {
    let deltaText = '';
    if (ev.deltaVsPb !== null) {
      const sign = ev.deltaVsPb <= 0 ? '-' : '+';
      deltaText = `${sign}${Math.abs(ev.deltaVsPb).toFixed(2)}s`;
      this.deltaEl.textContent = deltaText;
      this.deltaEl.className = `split-delta ${ev.deltaVsPb <= 0 ? 'delta-fast' : 'delta-slow'}`;
    } else {
      this.deltaEl.textContent = formatTime(ev.splitTime);
      this.deltaEl.className = 'split-delta delta-fast';
    }

    this.showBanner(
      ev.checkpoint.name,
      deltaText ? `${deltaText} VS PB` : formatTime(ev.splitTime),
      1400,
    );
  }

  public clearSplitDelta(): void {
    this.deltaEl.textContent = '';
    this.bannerEl.classList.remove('visible');
    this.hideWipeout();
    this.clearTrickFeed();
  }

  public clearTrickFeed(): void {
    for (const entry of this.trickFeedEntries.values()) {
      window.clearTimeout(entry.fadeTimer);
      window.clearTimeout(entry.removeTimer);
      entry.el.remove();
    }
    this.trickFeedEntries.clear();
  }

  public pushTrickFeed(opts: {
    key: string;
    title: string;
    points: number;
    mult: number;
    tone: TrickFeedTone;
    durationMs?: number;
  }): void {
    if (!this.trickFeedEl) return;
    const durationMs = opts.durationMs ?? 2100;
    const fadeDelay = Math.max(0, durationMs - 240);

    const scheduleRemoval = (entry: TrickFeedEntry, key: string) => {
      entry.fadeTimer = window.setTimeout(() => {
        entry.el.classList.add('fading');
      }, fadeDelay);
      entry.removeTimer = window.setTimeout(() => {
        entry.el.remove();
        this.trickFeedEntries.delete(key);
      }, durationMs);
    };

    const existing = this.trickFeedEntries.get(opts.key);
    if (existing) {
      window.clearTimeout(existing.fadeTimer);
      window.clearTimeout(existing.removeTimer);
      existing.count += 1;
      existing.totalPoints += opts.points;
      existing.labelEl.textContent = `${existing.baseTitle} ×${existing.count}!`;
      existing.metaEl.textContent = `+${existing.totalPoints.toLocaleString()} · ×${opts.mult}`;
      existing.el.classList.remove('fading', 'pop');
      existing.el.getBoundingClientRect();
      existing.el.classList.add('pop');
      scheduleRemoval(existing, opts.key);
      return;
    }

    const el = document.createElement('div');
    el.className = `trick-feed-item tone-${opts.tone} pop`;
    const labelEl = document.createElement('span');
    labelEl.className = 'trick-feed-label';
    labelEl.textContent = opts.title;
    const metaEl = document.createElement('span');
    metaEl.className = 'trick-feed-meta';
    metaEl.textContent = `+${opts.points.toLocaleString()} · ×${opts.mult}`;
    el.appendChild(labelEl);
    el.appendChild(metaEl);

    const entry: TrickFeedEntry = {
      el,
      labelEl,
      metaEl,
      baseTitle: opts.title.replace(/!+$/, ''),
      count: 1,
      totalPoints: opts.points,
      fadeTimer: 0,
      removeTimer: 0,
    };
    this.trickFeedEntries.set(opts.key, entry);
    this.trickFeedEl.appendChild(el);

    while (this.trickFeedEntries.size > 4) {
      const oldestKey = this.trickFeedEntries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.trickFeedEntries.get(oldestKey);
      if (oldest) {
        window.clearTimeout(oldest.fadeTimer);
        window.clearTimeout(oldest.removeTimer);
        oldest.el.remove();
      }
      this.trickFeedEntries.delete(oldestKey);
    }

    scheduleRemoval(entry, opts.key);
  }

  public setInputDevice(
    device: InputDevice,
    gamepadConnected: boolean,
    layout: GamepadLayout,
  ): void {
    const g = PAD_GLYPHS[layout];
    const layoutChanged = layout !== this.activeLayout;

    if (this.gpStatusEl && (gamepadConnected !== this.lastGpConnected || layoutChanged)) {
      this.lastGpConnected = gamepadConnected;
      this.gpStatusEl.textContent = gamepadConnected
        ? `● ${g.label.toUpperCase()} CONTROLLER CONNECTED`
        : '○ NO CONTROLLER DETECTED (PLUG IN & PRESS ANY BUTTON)';
      this.gpStatusEl.style.color = gamepadConnected ? '#47ff9c' : 'rgba(215, 230, 250, 0.55)';
    }

    if (layoutChanged || this.activeDevice === null) {
      this.activeLayout = layout;
      if (this.bindPadHeadEl) this.bindPadHeadEl.textContent = g.label;
      if (this.bindPadDriveEl) this.bindPadDriveEl.textContent = `${g.accel} / ${g.brake}`;
      if (this.bindPadJumpEl) this.bindPadJumpEl.textContent = g.jump;
      if (this.bindPadPumpEl) this.bindPadPumpEl.textContent = `${g.pump} / ${g.back}`;
      if (this.bindPadRamEl) this.bindPadRamEl.textContent = `${g.ram} / STEER+${g.ram}`;
      if (this.bindPadResetEl) this.bindPadResetEl.textContent = `${g.restart} / ${g.cp}`;
      if (this.bindPadMiscEl) this.bindPadMiscEl.textContent = `${g.cam} / ↑ / ${g.pause}`;
    }

    if (device === this.activeDevice && !layoutChanged) return;
    this.activeDevice = device;

    if (device === 'touch') {
      this.controlsHintBodyEl.innerHTML = `
        <div><strong>Stick</strong> Carve &amp; Brake · <strong>↑/↓ Air</strong> Flips</div>
        <div><strong>PUMP</strong> Slope-Pump / Dive · <strong>Slide ↔</strong> 360 Spins</div>
        <div><strong>LEAP</strong> Jump / Wall-Kick · <strong>Stick+RAM</strong> Side-Swipe · <strong>BLEAT</strong> Taunt</div>
      `;
      if (this.startTipsEl) {
        this.startTipsEl.innerHTML = `
          <div><strong>Floating Stick:</strong> Drag left/right to carve; drag up/down mid-air for <strong>Flips</strong>.</div>
          <div><strong>Slope-Pump &amp; Spins:</strong> Hold <strong>PUMP</strong> on steep drops; slide left/right on <strong>PUMP</strong> mid-air to spin.</div>
          <div><strong>Leap, Ram &amp; Bleat:</strong> Tap <strong>LEAP</strong> to Wall-Kick, <strong>Stick+RAM</strong> to Side-Swipe herd goats off cliffs, and <strong>BLEAT</strong> mid-air.</div>
        `;
      }
      if (this.pauseTricksEl) {
        this.pauseTricksEl.innerHTML = `
          <div><strong>Flips &amp; 360° Spins:</strong> Drag the <strong>Left Stick</strong> up/down mid-air to Flip, or slide left/right on <strong>PUMP/DIVE</strong> for 360&deg; Spins—stomp upright for a boost!</div>
          <div><strong>Headbutt Ram &amp; Side-Swipe:</strong> Tap <strong>RAM</strong> (or steer <strong>Stick+RAM</strong>) to bowl rival herd goats sideways into packmates for a <strong>PINBALL PUNT!</strong> (+18 km/h boost)!</div>
          <div><strong>Apex Bleat Taunt:</strong> Tap <strong>BLEAT</strong> mid-air for an echoing canyon boost, or near herd goats to scatter them!</div>
          <div><strong>Slope-Pump &amp; Wall-Kick:</strong> Hold <strong>PUMP</strong> on steep downhills (&ge;15&deg;) to pump; tap <strong>LEAP</strong> off steep cliffs (&ge;40&deg;) to Wall-Kick.</div>
        `;
      }
      if (this.startBtnEl) this.startBtnEl.textContent = 'Drop In';
      if (this.resumeBtnEl) this.resumeBtnEl.textContent = 'Resume';
      if (this.pauseRestartBtnEl) this.pauseRestartBtnEl.textContent = 'Restart';
      if (this.pauseCamBtnEl) this.pauseCamBtnEl.textContent = 'Camera';
      if (this.finishRetryBtnEl) this.finishRetryBtnEl.textContent = 'Race Your Ghost';
    } else if (device === 'gamepad') {
      this.controlsHintBodyEl.innerHTML = `
        <div><kbd>${g.accel}</kbd>/<kbd>${g.brake}</kbd> Sprint &amp; Brake · <kbd>L-STICK</kbd> Carve · <kbd>${g.jump}</kbd> Leap</div>
        <div><kbd>${g.pump}</kbd>/<kbd>${g.back}</kbd> Pump / Dive · <kbd>STEER+${g.ram}</kbd> Swipe · <kbd>↑</kbd> Bleat · <kbd>↓</kbd> Slide · <kbd>L3</kbd> Snap</div>
        <div><kbd>${g.restart}</kbd> Restart · <kbd>${g.cp}</kbd> CP · <kbd>${g.cam}</kbd> Cam · <kbd>${g.pause}</kbd> Pause</div>
      `;
      if (this.startTipsEl) {
        this.startTipsEl.innerHTML = `
          <div><strong>Slope-Pump (${g.pump} / ${g.back}):</strong> Fast-dive onto steep backsides to convert drop into a massive speed surge.</div>
          <div><strong>Ram / Side-Swipe (L-STICK + ${g.ram}) &amp; Wall-Kick (${g.jump}):</strong> Punt herd goats off cliffs (+18 km/h) or kick off steep walls.</div>
          <div><strong>Quick Controls:</strong> <strong>L3</strong> Screenshot · <strong>${g.cam}</strong> Cam · <strong>${g.restart}</strong> Restart · <strong>${g.cp}</strong> Checkpoint · <strong>${g.pause}</strong> Pause.</div>
        `;
      }
      if (this.pauseTricksEl) {
        this.pauseTricksEl.innerHTML = `
          <div><strong>Flips &amp; Spins:</strong> Tilt <strong>L-STICK &uarr;/&darr;</strong> to Flip &amp; <strong>R-STICK</strong> for 360 Spins/Flips while steering freely with L-STICK &larr;/&rarr;—stomp upright for a speed burst!</div>
          <div><strong>Headbutt Ram &amp; Side-Swipe:</strong> Tap <strong>${g.ram}</strong> (or steer <strong>L-STICK + ${g.ram}</strong>) to bowl rival herd goats sideways into packmates for a <strong>PINBALL PUNT!</strong> (+18 km/h boost)!</div>
          <div><strong>Apex Bleat Taunt:</strong> Tap <strong>&uarr; / R3</strong> mid-air for an echoing canyon boost, or near herd goats to scatter them!</div>
          <div><strong>Slope-Pump &amp; Wall-Kick:</strong> Hold <strong>${g.pump} / ${g.back}</strong> on steep downhills (&ge;15&deg;) to pump; tap <strong>${g.jump}</strong> off steep cliffs (&ge;40&deg;) to Wall-Kick.</div>
        `;
      }
      if (this.startBtnEl) this.startBtnEl.textContent = `Drop In (Press ${g.jump} / ${g.pause})`;
      if (this.resumeBtnEl) this.resumeBtnEl.textContent = `Resume (${g.pause} / ${g.back})`;
      if (this.pauseRestartBtnEl) this.pauseRestartBtnEl.textContent = `Restart (${g.restart})`;
      if (this.pauseCamBtnEl) this.pauseCamBtnEl.textContent = `Camera (${g.cam})`;
      if (this.finishRetryBtnEl) {
        this.finishRetryBtnEl.textContent = `Race Your Ghost (${g.jump} / ${g.restart})`;
      }
    } else {
      this.controlsHintBodyEl.innerHTML = `
        <div><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> Sprint &amp; Carve · <kbd>SPACE</kbd> Leap</div>
        <div><kbd>SHIFT</kbd> Pump / Dive · <kbd>A/D+F</kbd> Side-Swipe · <kbd>B</kbd> Bleat · <kbd>G</kbd> Rockslide</div>
        <div><kbd>Q</kbd> Snap · <kbd>R</kbd> Restart · <kbd>BKSP</kbd> CP · <kbd>C</kbd> Cam · <kbd>T</kbd> Scene · <kbd>M</kbd> Map · <kbd>U</kbd> Audio</div>
      `;
      if (this.startTipsEl) {
        this.startTipsEl.innerHTML = `
          <div><strong>Slope-Pump (SHIFT):</strong> Dive onto steep backsides to convert drop into a massive speed surge.</div>
          <div><strong>Ram / Side-Swipe (A/D+F) &amp; Wall-Kick (SPACE):</strong> Punt herd goats off cliffs (+18 km/h) or kick off steep walls.</div>
          <div><strong>Quick Keys:</strong> <strong>Q</strong> Screenshot · <strong>T</strong> Scene · <strong>M</strong> Map · <strong>G</strong> Rockslide · <strong>C</strong> Cam · <strong>U</strong> Audio.</div>
        `;
      }
      if (this.pauseTricksEl) {
        this.pauseTricksEl.innerHTML = `
          <div><strong>Flips &amp; Spins:</strong> Use <strong>Arrow Keys</strong> (or <strong>S</strong> to Backflip) mid-air while steering freely with <strong>A/D</strong>—stomp upright for a speed burst!</div>
          <div><strong>Headbutt Ram &amp; Side-Swipe:</strong> Tap <strong>F</strong> (or hold <strong>A/D + F</strong>) to bowl rival herd goats sideways into packmates for a <strong>PINBALL PUNT!</strong> (+18 km/h boost)!</div>
          <div><strong>Apex Bleat Taunt:</strong> Tap <strong>B</strong> mid-air for an echoing canyon boost, or near herd goats to scatter them!</div>
          <div><strong>Slope-Pump &amp; Wall-Kick:</strong> Hold <strong>SHIFT</strong> on steep downhills (&ge;15&deg;) to pump; tap <strong>SPACE</strong> off steep cliffs (&ge;40&deg;) to Wall-Kick.</div>
        `;
      }
      if (this.startBtnEl) this.startBtnEl.textContent = 'Drop In (Click or Press Space)';
      if (this.resumeBtnEl) this.resumeBtnEl.textContent = 'Resume (ESC / P)';
      if (this.pauseRestartBtnEl) this.pauseRestartBtnEl.textContent = 'Restart (R)';
      if (this.pauseCamBtnEl) this.pauseCamBtnEl.textContent = 'Camera (C)';
      if (this.finishRetryBtnEl) this.finishRetryBtnEl.textContent = 'Race Your Ghost (R / Space)';
    }
    this.renderPauseAudioButton();
    this.renderPauseSceneButton();
  }

  public update(
    runTime: number,
    cpIndex: number,
    cpTotal: number,
    snap: GoatPhysicsSnapshot,
    dropMeters: number,
    fps?: number,
    dt = 1 / 60,
  ): void {
    if (fps !== undefined && fps !== this.lastFpsDisplay) {
      this.lastFpsDisplay = fps;
      this.renderCamLabel(fps);
    }
    const timerStr = formatTime(runTime);
    if (timerStr !== this.lastTimerText) {
      this.lastTimerText = timerStr;
      this.timerEl.textContent = timerStr;
    }
    const cpStr = `CP ${cpIndex}/${cpTotal}`;
    if (cpStr !== this.lastCpText) {
      this.lastCpText = cpStr;
      this.cpEl.textContent = cpStr;
    }
    // Alpine altitude readout (summit start ~2760m above sea level)
    const altStr = `ALT ${Math.round(2110 + snap.position.y)}m`;
    if (altStr !== this.lastAltText) {
      this.lastAltText = altStr;
      this.altEl.textContent = altStr;
    }
    const dropStr = `DROP ${dropMeters}m`;
    if (dropStr !== this.lastDropText) {
      this.lastDropText = dropStr;
      this.dropEl.textContent = dropStr;
    }

    const kmh = Math.round(snap.speed * 3.6);
    const speedStr = String(kmh);
    if (speedStr !== this.lastSpeedText) {
      this.lastSpeedText = speedStr;
      this.speedEl.textContent = speedStr;
      if (this.mSpeedEl) this.mSpeedEl.textContent = speedStr;
    }

    const isTouch = this.activeDevice === 'touch';
    const isPad = this.activeDevice === 'gamepad';
    const g = PAD_GLYPHS[this.activeLayout];
    const jumpKey = isTouch ? 'LEAP' : isPad ? g.jump : 'SPACE';
    const pumpKey = isTouch ? 'PUMP' : isPad ? `${g.pump}/${g.back}` : 'SHIFT';
    const bleatKey = isTouch ? 'BLEAT' : isPad ? '↑' : 'B';

    const wallKickReady =
      snap.wallRunning || (snap.grounded && snap.slopeDeg >= 40 && snap.speed >= 6.0);
    let slopeStr: string;
    let slopeColor = '#9be0ff';

    const flipDeg = Math.round(Math.abs((snap.flipAngle * 180) / Math.PI));
    const spinDeg = Math.round(Math.abs((snap.spinAngle * 180) / Math.PI));
    const doingAirTrick = !snap.grounded && (flipDeg >= 65 || spinDeg >= 90);

    if (snap.pumpingNow) {
      slopeStr = `PUMPING ++ (${Math.round(snap.slopeDeg)}°)`;
      slopeColor = '#47ff9c';
    } else if (doingAirTrick) {
      const fLabel =
        flipDeg >= 65 ? `${snap.flipAngle > 0 ? 'FRONTFLIP' : 'BACKFLIP'} ${flipDeg}°` : '';
      const sLabel = spinDeg >= 90 ? `SPIN ${spinDeg}°` : '';
      slopeStr = [fLabel, sLabel].filter(Boolean).join(' · ');
      slopeColor = '#ffd447';
    } else if (wallKickReady) {
      slopeStr = `WALL KICK · ${jumpKey}! (${Math.round(snap.slopeDeg)}°)`;
      slopeColor = '#ffd447';
    } else if (!snap.grounded && snap.crouching) {
      slopeStr = 'DIVE PUMP ↓ LAND ON SLOPE';
      slopeColor = '#47ff9c';
    } else if (snap.apexBleatReady) {
      slopeStr = `APEX BLEAT · ${bleatKey}!`;
      slopeColor = '#ff9be2';
    } else if (snap.pumpReady) {
      slopeStr = snap.grounded
        ? `PUMP · HOLD ${pumpKey}! (${Math.round(snap.slopeDeg)}°)`
        : `DIVE PUMP · HOLD ${pumpKey}!`;
      slopeColor = '#5ff3ff';
    } else if (snap.grounded) {
      slopeStr = `SLOPE ${Math.round(snap.slopeDeg)}°`;
    } else {
      slopeStr = `AIR ${snap.airTime.toFixed(1)}s`;
    }

    if (slopeStr !== this.lastSlopeText) {
      this.lastSlopeText = slopeStr;
      this.slopeEl.textContent = slopeStr;
      this.slopeEl.style.color = slopeColor;
    }

    if (snap.surface !== this.lastSurface) {
      this.lastSurface = snap.surface;
      const cfg = getSurfaceConfig(snap.surface);
      this.surfaceEl.textContent = cfg.name;
      this.surfaceEl.style.color = cfg.colorHex;
      if (this.mSurfaceEl) {
        this.mSurfaceEl.textContent = cfg.name;
        this.mSurfaceEl.style.color = cfg.colorHex;
      }
    }

    const isSurge = snap.pumpingNow || snap.pumpBoostFlash > 0.25;
    const isRedline = kmh >= 130 && !snap.pumpingNow;
    const compactMobile = isCompactViewport();

    if (isSurge !== this.lastSurge || isRedline !== this.lastRedline) {
      this.lastSurge = isSurge;
      this.lastRedline = isRedline;
      if (this.mSpeedPillEl) {
        this.mSpeedPillEl.classList.toggle('surge', isSurge);
        this.mSpeedPillEl.classList.toggle('redline', isRedline);
      }
      this.speedoWrapEl.classList.toggle('surge', isSurge);
      this.speedoWrapEl.classList.toggle('redline', isRedline);
    }

    // Skip SVG arc mutations when desktop dial is hidden by CSS on compact/coarse viewports
    if (!compactMobile) {
      const rawKmh = snap.speed * 3.6;
      const alpha = 1 - Math.exp(-16 * Math.max(0.001, dt));
      this.smoothedKmh += (rawKmh - this.smoothedKmh) * alpha;
      if (Math.abs(this.smoothedKmh - rawKmh) < 0.05) this.smoothedKmh = rawKmh;

      const speedFrac = Math.max(0, Math.min(1, this.smoothedKmh / this.maxDialKmh));
      const speedOffset = (this.speedArcLen * (1 - speedFrac)).toFixed(2);
      if (speedOffset !== this.lastSpeedArcOffset) {
        this.lastSpeedArcOffset = speedOffset;
        this.speedArcEl.style.strokeDashoffset = speedOffset;
      }
      const needleTransform = `rotate(${(-130 + speedFrac * 260).toFixed(1)} 90 90)`;
      if (needleTransform !== this.lastNeedleTransform) {
        this.lastNeedleTransform = needleTransform;
        this.needleEl.setAttribute('transform', needleTransform);
      }

      const pumpFrac = Math.max(
        0,
        Math.min(1, Math.max(snap.jumpCharge, snap.pumpBoostFlash, snap.crouchAmount * 0.55)),
      );
      const pumpOffset = (this.pumpArcLen * (1 - pumpFrac)).toFixed(2);
      if (pumpOffset !== this.lastPumpArcOffset) {
        this.lastPumpArcOffset = pumpOffset;
        this.pumpArcEl.style.strokeDashoffset = pumpOffset;
      }
    }

    // Speed rush vignette above 75 km/h
    const speedRush = Math.max(0, Math.min(1, (kmh - 70) / 70));
    const vigOpacity = Math.min(1, speedRush * 0.85 + snap.pumpBoostFlash * 0.45).toFixed(3);
    if (vigOpacity !== this.lastSpeedVigOpacity) {
      this.lastSpeedVigOpacity = vigOpacity;
      this.speedVigEl.style.opacity = vigOpacity;
    }
  }

  public updateCombo(combo: ComboSnapshot): void {
    const showBankFlash = combo.lastEvent === 'bank' && combo.eventAge < 1.35;
    const showBustFlash = combo.lastEvent === 'bust' && combo.eventAge < 1.15;
    const isActive = combo.multiplier > 0;
    const visible = isActive || combo.totalScore > 0 || showBankFlash || showBustFlash;

    if (visible !== this.lastComboVisible) {
      this.lastComboVisible = visible;
      this.comboWrapEl.classList.toggle('visible', visible);
    }
    if (!visible) return;

    const mode = isActive ? 'A' : showBankFlash ? 'B' : showBustFlash ? 'X' : 'I';
    const barFrac = isActive ? combo.timeRemainingFrac : showBankFlash ? 1 : 0;
    const barTransform = `scaleX(${Math.max(0, Math.min(1, barFrac)).toFixed(2)})`;
    if (barTransform !== this.lastComboBarTransform) {
      this.lastComboBarTransform = barTransform;
      this.comboBarFillEl.style.transform = barTransform;
    }

    const stateKey = `${mode}|${combo.multiplier}|${combo.activePoints}|${combo.totalScore}|${combo.bestStyle}|${combo.lastBankedAmount}|${combo.recentTricks.length}`;
    if (stateKey === this.lastComboStateKey) return;
    this.lastComboStateKey = stateKey;

    if (combo.multiplier > this.lastComboMult) {
      this.comboPillEl.classList.remove('pop');
      this.comboPillEl.getBoundingClientRect();
      this.comboPillEl.classList.add('pop');
    }
    this.lastComboMult = combo.multiplier;

    this.comboPillEl.classList.toggle('banked', showBankFlash && !isActive);
    this.comboPillEl.classList.toggle('busted', showBustFlash && !isActive);

    if (isActive) {
      this.comboMultEl.textContent = `×${combo.multiplier}`;
      this.comboMultEl.style.color = combo.multiplier >= 4 ? '#47ff9c' : '#ffd447';
      this.comboPtsEl.textContent = `+${(combo.activePoints * combo.multiplier).toLocaleString()}`;
      this.comboChainEl.textContent = combo.recentTricks.join(' → ');
    } else if (showBankFlash) {
      this.comboMultEl.textContent = 'BANKED';
      this.comboMultEl.style.color = '#47ff9c';
      this.comboPtsEl.textContent = `+${combo.lastBankedAmount.toLocaleString()}`;
      this.comboChainEl.textContent = 'CLEAN CHAIN!';
    } else if (showBustFlash) {
      this.comboMultEl.textContent = 'BUSTED';
      this.comboMultEl.style.color = '#ff6b6b';
      this.comboPtsEl.textContent = 'COMBO LOST';
      this.comboChainEl.textContent = 'WIPEOUT BROKE THE CHAIN';
    } else {
      this.comboMultEl.textContent = 'STYLE';
      this.comboMultEl.style.color = '#74f0ff';
      this.comboPtsEl.textContent = combo.totalScore.toLocaleString();
      this.comboChainEl.textContent = '';
    }

    this.comboTotalEl.textContent =
      isActive || showBankFlash || showBustFlash
        ? `STYLE ${combo.totalScore.toLocaleString()}`
        : combo.bestStyle > 0
          ? `BEST ${combo.bestStyle.toLocaleString()}`
          : '';
  }
}
