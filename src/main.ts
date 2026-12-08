import './styles/hud.css';
import * as THREE from 'three';
import { InputManager } from './input/InputManager';
import { isTouchCapableDevice } from './input/TouchControls';
import { AlpineEnvironment } from './world/Environment';
import { AlpineCourse, NearestSampleResult } from './world/AlpineCourse';
import { AlpineHazard } from './world/AlpineHazard';
import { CheckpointManager } from './world/Checkpoints';
import {
  getNextScenePresetId,
  loadSavedScenePresetId,
  SCENE_STORAGE_KEY,
  ScenePresetId,
} from './world/WeatherPresets';
import { GoatController } from './physics/GoatController';
import { GOAT_COAT_PRESETS, GoatCoatId, GoatRig } from './goat/GoatRig';
import { QuadrupedIK } from './goat/QuadrupedIK';
import { CameraMode, GoatCamera } from './camera/GoatCamera';
import { GoatAudio } from './audio/GoatAudio';
import { PebbleParticles } from './vfx/PebbleParticles';
import { CarveTrails } from './vfx/CarveTrails';
import { GhostRecorder } from './ghosts/GhostRecorder';
import { GhostHerd, SHOVE_TRICK_POWER_THRESHOLD } from './ghosts/GhostHerd';
import { Hud, formatTime } from './ui/Hud';
import { CourseMap } from './ui/CourseMap';
import { HorizonCompass } from './ui/HorizonCompass';
import { OnboardingPointers } from './ui/OnboardingPointers';
import { BuildBadge } from './ui/BuildBadge';
import { ScreenshotCapture } from './ui/ScreenshotCapture';
import { ComboTracker } from './scoring/ComboTracker';
import { trackEvent, trackEventOnce } from './analytics';
import { createEmptySnapshot, InputDevice, InputState, SurfaceType } from './types';

const COAT_STORAGE_KEY = 'apex-goat-coat-v1';

function loadSavedCoatId(): GoatCoatId {
  try {
    const raw = window.localStorage.getItem(COAT_STORAGE_KEY);
    if (raw && GOAT_COAT_PRESETS.some((p) => p.id === raw)) {
      return raw as GoatCoatId;
    }
  } catch {
    // Ignore storage errors
  }
  return 'alpine';
}

class ApexGoatGame {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly input: InputManager;
  private readonly env: AlpineEnvironment;
  private readonly course: AlpineCourse;
  private readonly hazard: AlpineHazard;
  private readonly checkpoints: CheckpointManager;
  private readonly controller: GoatController;
  private readonly rig: GoatRig;
  private readonly ik: QuadrupedIK;
  private readonly goatCam: GoatCamera;
  private readonly audio: GoatAudio;
  private readonly particles: PebbleParticles;
  private readonly carveTrails: CarveTrails;
  private readonly recorder: GhostRecorder;
  private readonly herd: GhostHerd;
  private readonly hud: Hud;
  private readonly courseMap: CourseMap;
  private readonly horizonCompass: HorizonCompass;
  private readonly onboarding: OnboardingPointers;
  private readonly combo: ComboTracker;
  private readonly screenshot: ScreenshotCapture;
  public readonly buildBadge: BuildBadge;

  private readonly snapshot = createEmptySnapshot();
  private readonly isMobileProfile: boolean;
  private started = false;
  private paused = false;
  private landscapeDismissed = false;
  private rotateOverlayVisible = false;
  private startOverlayEl!: HTMLElement;
  private pauseOverlayEl!: HTMLElement;
  private finishOverlayEl!: HTMLElement;
  private rotateOverlayEl!: HTMLElement;
  private togglePauseTab!: () => void;
  private syncStartCamPills!: (mode: CameraMode) => void;
  private syncStartScenePills!: (id: ScenePresetId) => void;
  private currentCoatId: GoatCoatId = loadSavedCoatId();
  private currentSceneId: ScenePresetId = loadSavedScenePresetId();
  private maxRunSpeedKmh = 0;
  private lastTrackedInputDevice: InputDevice | null = null;
  private accumulator = 0;
  private lastFrameTime = performance.now();
  private fpsFrameCount = 0;
  private fpsSampleStart = performance.now();
  private currentFps = 0;
  private contextLost = false;
  private rafId: number | null = null;
  private readonly fixedDt = 1 / 120; // Deterministic 120 Hz physics!

  // Latched edge-triggered inputs so >120Hz frames with 0 physics substeps never drop presses!
  private latchedJumpPress = false;
  private latchedJumpRelease = false;
  private latchedHeadbutt = false;
  private pinballDingChain = 0;
  private pinballDingTimer = 0;
  private lastCliffBleatTime = -1;

  // Reusable zero-GC scratch buffers for render/physics loops
  private readonly _emitPos = new THREE.Vector3();
  private readonly _emitVel = new THREE.Vector3();
  private readonly _swipeRight = new THREE.Vector3();
  private _nearestOut?: NearestSampleResult;
  private readonly _subInput: InputState = {
    device: 'keyboard',
    gamepadConnected: false,
    gamepadLayout: 'xbox',
    throttle: 0,
    steer: 0,
    airPitch: 0,
    airSpin: 0,
    jumpHeld: false,
    jumpJustPressed: false,
    jumpJustReleased: false,
    crouchHeld: false,
    headbuttJustPressed: false,
    bleatJustPressed: false,
    restartJustPressed: false,
    checkpointJustPressed: false,
    cameraToggleJustPressed: false,
    pauseJustPressed: false,
    backJustPressed: false,
    muteToggleJustPressed: false,
    helpToggleJustPressed: false,
    sceneCycleJustPressed: false,
    mapToggleJustPressed: false,
    hazardTriggerJustPressed: false,
    screenshotJustPressed: false,
    confirmJustPressed: false,
  };

  constructor() {
    this.isMobileProfile = isTouchCapableDevice();
    const container = document.getElementById('app')!;
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.isMobileProfile ? 1.5 : 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = this.isMobileProfile
      ? THREE.PCFShadowMap
      : THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.input = new InputManager();
    this.env = new AlpineEnvironment(this.scene, { isMobile: this.isMobileProfile });
    this.course = new AlpineCourse(this.scene);
    this.hazard = new AlpineHazard(this.scene, this.course, { isMobile: this.isMobileProfile });
    this.checkpoints = new CheckpointManager(this.course.checkpoints);
    this.controller = new GoatController(this.course);

    const initialCoat =
      GOAT_COAT_PRESETS.find((p) => p.id === this.currentCoatId) ?? GOAT_COAT_PRESETS[0];
    this.rig = new GoatRig({
      coatColor: initialCoat.coatColor,
      accentColor: initialCoat.accentColor,
    });
    this.scene.add(this.rig.root);
    this.ik = new QuadrupedIK(this.rig, this.course);

    this.goatCam = new GoatCamera(window.innerWidth / window.innerHeight);
    this.goatCam.startOrbit = true;
    this.audio = new GoatAudio();
    this.particles = new PebbleParticles(this.scene);
    this.carveTrails = new CarveTrails(this.scene, this.course);
    this.recorder = new GhostRecorder();
    this.herd = new GhostHerd(this.scene, this.course, { isMobile: this.isMobileProfile });
    this.hud = new Hud();
    this.courseMap = new CourseMap(this.course, this.isMobileProfile);
    this.horizonCompass = new HorizonCompass();
    this.onboarding = new OnboardingPointers(this.isMobileProfile);
    this.combo = new ComboTracker();
    this.screenshot = new ScreenshotCapture();
    this.buildBadge = new BuildBadge();

    this.input.setKeyboardScreenshotHandler(() => this.captureScreenshot('keyboard'));

    this.hud.setPersonalBest(this.recorder.personalBest?.totalTime ?? null);
    this.hud.setCameraMode(this.goatCam.mode);
    this.hud.setAudioMuted(this.audio.isMuted());
    this.hud.setControlsHelpVisible(false);

    this.bindUiEvents();
    this.applyScenePreset(this.currentSceneId, false);
    const onViewportResize = () => {
      if (this.contextLost) return;
      this.renderer.setSize(window.innerWidth, window.innerHeight);
      this.goatCam.resize(window.innerWidth, window.innerHeight);
      this.horizonCompass.syncDimensions();
      this.updateOrientationGuard();
    };
    window.addEventListener('resize', onViewportResize);
    window.addEventListener('orientationchange', onViewportResize);

    this.renderer.domElement.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      this.contextLost = true;
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      if (this.started && !this.paused && !this.checkpoints.runFinished) {
        this.setPaused(true);
      }
      showWebglFallback(
        'Graphics Context Paused',
        '3D Context Lost',
        'Your browser paused WebGL graphics (often after switching apps or low GPU memory). Wait a moment for automatic recovery or reload the page.',
      );
    });
    this.renderer.domElement.addEventListener('webglcontextrestored', () => {
      this.contextLost = false;
      hideWebglFallback();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
      this.goatCam.resize(window.innerWidth, window.innerHeight);
      this.horizonCompass.syncDimensions();
      this.lastFrameTime = performance.now();
      this.accumulator = 0;
      if (this.rafId === null) {
        this.rafId = requestAnimationFrame(this.loop);
      }
    });

    this.updateOrientationGuard();

    // Render initial dramatic view perched atop The Goat Spire right away
    this.resetRun();
    this.loop(performance.now());
    hideBootLoader();
  }

  private updateTouchControlsVisibility(): void {
    const showControls =
      this.started && !this.paused && !this.checkpoints.runFinished && !this.rotateOverlayVisible;
    this.input.touch.setVisible(showControls);
  }

  private updateOrientationGuard(): void {
    if (!this.rotateOverlayEl) return;
    const isPhoneLandscape =
      this.isMobileProfile && window.innerWidth > window.innerHeight && window.innerHeight <= 520;

    if (!isPhoneLandscape) {
      // Reset dismiss flag when rotated back to portrait so future rotations suggest portrait again
      this.landscapeDismissed = false;
    }

    const shouldShow = isPhoneLandscape && !this.landscapeDismissed;
    const changed = shouldShow !== this.rotateOverlayVisible;
    this.rotateOverlayVisible = shouldShow;
    this.rotateOverlayEl.classList.toggle('hidden', !shouldShow);

    if (shouldShow) {
      this.input.touch.resetAllPointers();
      if (this.started && !this.paused && !this.checkpoints.runFinished) {
        this.setPaused(true);
      }
    }
    if (changed) {
      this.updateTouchControlsVisibility();
    }
  }

  private applyScenePreset(sceneId: ScenePresetId, announce = false): void {
    const preset = this.env.setPreset(sceneId, this.renderer);
    this.currentSceneId = preset.id;
    this.course.setWeatherGlow(preset.beaconGlow);
    this.audio.setStormIntensity(preset.stormWindIntensity);
    this.hud.setScenePreset(preset);
    this.syncStartScenePills(preset.id);
    try {
      window.localStorage.setItem(SCENE_STORAGE_KEY, preset.id);
    } catch {
      // Ignore storage failures
    }
    if (announce) {
      this.hud.showMicroToast(`${preset.icon} SCENE · ${preset.label} (${preset.clock})`);
    }
  }

  private cycleScenePreset(): void {
    const nextId = getNextScenePresetId(this.currentSceneId);
    this.applyScenePreset(nextId, true);
    this.onboarding.dismiss('scene');
    trackEventOnce(`scene/${nextId}`, `Scene: ${nextId}`);
  }

  private captureScreenshot(source: 'keyboard' | 'gamepad'): void {
    if (this.contextLost || !this.screenshot.canCapture()) return;
    if (source === 'keyboard') {
      // Ensure WebGL backbuffer holds the current live frame before synchronous readback
      this.renderer.render(this.scene, this.goatCam.camera);
    }
    const capturePromise = this.screenshot.capture(this.renderer.domElement);
    this.audio.unlock();
    this.audio.playShutter();
    if (source === 'gamepad') {
      this.input.rumble(0.22, 0.48, 60);
    }
    trackEventOnce('screenshot/snap', 'Quick Screenshot');
    void capturePromise.then((res) => {
      if (res.copiedToClipboard && res.savedToFile) {
        this.hud.showMicroToast('📸 SNAP SAVED + COPIED');
      } else if (res.copiedToClipboard) {
        this.hud.showMicroToast('📸 SNAP COPIED TO CLIPBOARD');
      } else if (res.savedToFile) {
        this.hud.showMicroToast('📸 SNAP SAVED');
      } else {
        this.hud.showMicroToast('📸 SNAP FAILED');
      }
    });
  }

  private applyCoat(coatId: GoatCoatId): void {
    const preset = GOAT_COAT_PRESETS.find((p) => p.id === coatId);
    if (!preset) return;
    this.currentCoatId = preset.id;
    this.rig.setCoatColors(preset.coatColor, preset.accentColor);
    try {
      window.localStorage.setItem(COAT_STORAGE_KEY, preset.id);
    } catch {
      // Ignore storage failures
    }
  }

  private toggleAudioMute(): void {
    const muted = this.audio.toggleMuted();
    this.hud.setAudioMuted(muted);
    this.hud.showMicroToast(muted ? '🔇 AUDIO MUTED' : '🔊 AUDIO ON');
  }

  private toggleCourseMap(): void {
    const visible = this.courseMap.toggle();
    this.onboarding.dismiss('map');
    this.hud.showMicroToast(visible ? '🗺 MAP ON' : '🗺 MAP HIDDEN');
  }

  private triggerHazard(): void {
    if (!this.started || this.paused || this.checkpoints.runFinished || this.controller.bailedOut) {
      return;
    }
    if (!this.hazard.canTrigger()) {
      if (!this.hazard.isActive()) {
        const rem = Math.ceil(this.hazard.getCooldownRemaining());
        this.hud.showMicroToast(`⛰ HAZARD RECHARGING (${rem}S)`, 950);
      }
      return;
    }

    const nearest = this.course.findNearestSample(this.snapshot.position, this._nearestOut);
    this._nearestOut = nearest;
    const flavor = this.hazard.trigger(nearest.sample.t, this.snapshot.surface);
    if (!flavor) return;

    this.audio.unlock();
    this.audio.playHazardRoar(6.8, flavor === 'avalanche');
    this.goatCam.addShake(0.36);
    this.input.rumble(0.72, 0.55, 220);
    this.onboarding.dismiss('scene');
    trackEventOnce(`hazard/${flavor}`, `Hazard: ${flavor}`);
  }

  private beginGame(): void {
    if (this.started) return;
    this.started = true;
    this.goatCam.startOrbit = false;
    trackEvent('game/start', 'Game Start');
    this.startOverlayEl.classList.add('hidden');
    this.audio.unlock();
    this.audio.playBleat();
    // Preserve smoothed camera position so dropping in swoops cinematically from the start orbit!
    this.resetRun(true);
    this.rig.setFirstPersonMode(this.goatCam.mode === 'gopro');
    this.updateTouchControlsVisibility();
    this.onboarding.startAfterDropIn();
    this.hud.showBanner('DROP IN!', 'THREAD THE RAZOR LEDGE', 1300);
  }

  private bindUiEvents(): void {
    this.startOverlayEl = document.getElementById('start-overlay')!;
    const startBtn = document.getElementById('start-btn')!;
    this.pauseOverlayEl = document.getElementById('pause-overlay')!;
    this.finishOverlayEl = document.getElementById('finish-overlay')!;
    this.rotateOverlayEl = document.getElementById('rotate-overlay')!;
    const rotateDismissBtn = document.getElementById('rotate-dismiss-btn');
    const resumeBtn = document.getElementById('resume-btn')!;
    const pauseRestartBtn = document.getElementById('pause-restart-btn')!;
    const pauseSceneBtn = document.getElementById('pause-scene-btn');
    const pauseCamBtn = document.getElementById('pause-cam-btn')!;
    const pauseAudioBtn = document.getElementById('pause-audio-btn');
    const scenePillBtn = document.getElementById('scene-pill');
    const hazardPillBtn = document.getElementById('hazard-pill');
    const mobileHazardBtn = document.getElementById('mobile-hazard-btn');
    const mapTogglePillBtn = document.getElementById('map-toggle-pill');
    const courseMapCloseBtn = document.getElementById('course-map-close');
    const muteIndicatorBtn = document.getElementById('mute-indicator');
    const helpToggleChip = document.getElementById('help-toggle-chip');
    const controlsHintClose = document.getElementById('controls-hint-close');
    const finishRetryBtn = document.getElementById('finish-retry-btn')!;

    rotateDismissBtn?.addEventListener('click', () => {
      this.landscapeDismissed = true;
      this.updateOrientationGuard();
    });

    startBtn.addEventListener('click', () => {
      if (this.started) return;
      startBtn.blur();
      this.beginGame();
    });
    resumeBtn.addEventListener('click', () => {
      if (!this.paused) return;
      this.setPaused(false);
    });
    pauseRestartBtn.addEventListener('click', () => {
      if (!this.paused) return;
      trackEvent('run/restart', 'Run Restart');
      this.setPaused(false);
      this.resetRun();
      this.hud.showBanner('RESTART', 'GO!', 650);
    });
    pauseCamBtn.addEventListener('click', () => {
      if (!this.paused) return;
      const mode = this.goatCam.toggleMode(this.rig);
      this.hud.setCameraMode(mode);
      this.syncStartCamPills(mode);
      trackEventOnce(`camera/${mode}`, `Camera: ${mode}`);
    });
    pauseAudioBtn?.addEventListener('click', () => {
      if (!this.paused) return;
      this.toggleAudioMute();
      pauseAudioBtn.blur();
    });
    pauseSceneBtn?.addEventListener('click', () => {
      if (!this.paused) return;
      this.cycleScenePreset();
      pauseSceneBtn.blur();
    });
    scenePillBtn?.addEventListener('click', () => {
      this.cycleScenePreset();
      scenePillBtn.blur();
    });
    hazardPillBtn?.addEventListener('click', () => {
      this.triggerHazard();
      hazardPillBtn.blur();
    });
    mobileHazardBtn?.addEventListener('click', () => {
      this.triggerHazard();
      mobileHazardBtn.blur();
    });
    mapTogglePillBtn?.addEventListener('click', () => {
      this.toggleCourseMap();
      mapTogglePillBtn.blur();
    });
    courseMapCloseBtn?.addEventListener('click', () => {
      this.courseMap.setVisible(false);
      this.hud.showMicroToast('🗺 MAP HIDDEN');
      courseMapCloseBtn.blur();
    });
    muteIndicatorBtn?.addEventListener('click', () => {
      this.toggleAudioMute();
      muteIndicatorBtn.blur();
    });
    helpToggleChip?.addEventListener('click', () => {
      this.hud.setControlsHelpVisible(true);
      this.onboarding.dismiss('help');
      helpToggleChip.blur();
    });
    controlsHintClose?.addEventListener('click', () => {
      this.hud.setControlsHelpVisible(false);
      controlsHintClose.blur();
    });
    finishRetryBtn.addEventListener('click', () => {
      if (!this.checkpoints.runFinished) return;
      trackEvent('run/retry', 'Run Retry');
      this.resetRun();
      this.hud.showBanner('RACE YOUR GHOST!', 'GO!', 850);
    });

    // Live Start Modal Selectors (Scene, Camera & Goat Coat)
    const startSceneBtns = document.querySelectorAll<HTMLButtonElement>('[data-start-scene]');
    this.syncStartScenePills = (sceneId: ScenePresetId) => {
      startSceneBtns.forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.startScene === sceneId);
      });
    };
    this.syncStartScenePills(this.currentSceneId);
    startSceneBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextId = btn.dataset.startScene as ScenePresetId;
        this.applyScenePreset(nextId, false);
        trackEventOnce(`scene/${nextId}`, `Scene: ${nextId}`);
        btn.blur();
      });
    });

    const startCamBtns = document.querySelectorAll<HTMLButtonElement>('[data-start-cam]');
    this.syncStartCamPills = (mode: CameraMode) => {
      startCamBtns.forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.startCam === mode);
      });
    };
    this.syncStartCamPills(this.goatCam.mode);
    startCamBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode: CameraMode = btn.dataset.startCam === 'gopro' ? 'gopro' : 'chase';
        const mode = this.goatCam.setMode(nextMode, this.rig);
        this.hud.setCameraMode(mode);
        this.syncStartCamPills(mode);
        trackEventOnce(`camera/${mode}`, `Camera: ${mode}`);
        btn.blur();
      });
    });

    const startCoatBtns = document.querySelectorAll<HTMLButtonElement>('[data-start-coat]');
    const syncCoatPills = (coatId: GoatCoatId) => {
      startCoatBtns.forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.startCoat === coatId);
      });
    };
    syncCoatPills(this.currentCoatId);
    startCoatBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const coatId = btn.dataset.startCoat as GoatCoatId;
        this.applyCoat(coatId);
        syncCoatPills(this.currentCoatId);
        btn.blur();
      });
    });

    // Segmented Pause Tabs (Tricks | Controls) — clickable OR toggleable with LB on controller!
    const tabBtns = document.querySelectorAll<HTMLButtonElement>('.pause-tab');
    const tricksPanel = document.getElementById('pause-panel-tricks')!;
    const controlsPanel = document.getElementById('pause-panel-controls')!;
    let currentTab: 'tricks' | 'controls' = 'tricks';
    const setTab = (next: 'tricks' | 'controls') => {
      currentTab = next;
      tabBtns.forEach((b) => b.classList.toggle('active', b.dataset.tab === next));
      tricksPanel.classList.toggle('hidden', next !== 'tricks');
      controlsPanel.classList.toggle('hidden', next !== 'controls');
    };
    this.togglePauseTab = () => setTab(currentTab === 'tricks' ? 'controls' : 'tricks');
    tabBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        setTab(btn.dataset.tab === 'controls' ? 'controls' : 'tricks');
      });
    });

    // Auto-pause when switching tabs so timer doesn't run away
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.started && !this.paused && !this.checkpoints.runFinished) {
        this.setPaused(true);
      }
    });
  }

  private setPaused(nextPaused: boolean): void {
    if (!this.started || this.checkpoints.runFinished || this.paused === nextPaused) return;
    this.paused = nextPaused;
    this.pauseOverlayEl.classList.toggle('hidden', !nextPaused);
    this.audio.setPaused(nextPaused);
    this.onboarding.setSuspended(nextPaused);
    this.updateTouchControlsVisibility();
    if (!nextPaused) {
      this.lastFrameTime = performance.now();
      this.accumulator = 0;
    }
  }

  private showFinishCard(
    totalTime: number,
    medal: string,
    isNewPb: boolean,
    deltaVsPb: number | null,
    styleScore: number,
    isNewBestStyle: boolean,
  ): void {
    const timeEl = document.getElementById('fin-time-title')!;
    const medalLabelEl = document.getElementById('fin-medal-label')!;
    const medalEl = document.getElementById('fin-medal-val')!;
    const kickerEl = document.getElementById('fin-medal-kicker')!;
    const noteEl = document.getElementById('fin-pb-note')!;
    const speedEl = document.getElementById('fin-speed-val')!;
    const styleLabelEl = document.getElementById('fin-style-label')!;
    const styleValEl = document.getElementById('fin-style-val')!;

    timeEl.textContent = formatTime(totalTime);
    speedEl.textContent = `${this.maxRunSpeedKmh} KM/H`;
    styleValEl.textContent = styleScore.toLocaleString();
    styleLabelEl.textContent = isNewBestStyle ? 'NEW BEST STYLE!' : 'STYLE';
    styleValEl.style.color = isNewBestStyle ? '#47ff9c' : '#74f0ff';

    if (medal === 'NONE') {
      const slowRanks =
        totalTime >= 60
          ? ['PETTING ZOO', 'LOST SHEEP', 'ALPINE HIKER']
          : ['SCENIC GRAZER', 'TOURIST GOAT', 'HAY ENJOYER'];
      const roasts =
        totalTime >= 60
          ? [
              'The herd already finished dinner and went to bed.',
              'Did you stop halfway down to nibble some moss?',
              'Even the valley pine trees lapped you.',
              'That was less of a cliff descent and more of a nature documentary.',
            ]
          : [
              'Brave of you to take the scenic route down a sheer cliff.',
              'The herd is politely pretending they waited for you.',
              'Tip: SHIFT / RB is the slope-pump button, not the sightseeing brake.',
              'A mountain lamb in slippers could shave 10 seconds off that.',
            ];
      const rank = slowRanks[Math.floor(Math.random() * slowRanks.length)];
      const roast = roasts[Math.floor(Math.random() * roasts.length)];

      kickerEl.textContent = 'CERTIFIED SLOWPOKE · RUN COMPLETE';
      medalLabelEl.textContent = 'TITLE';
      medalEl.textContent = rank;
      medalEl.style.color = '#ff8b7b';
      noteEl.textContent = roast;
      noteEl.style.color = '#ffd29d';
      this.audio.playBleat();
    } else {
      medalLabelEl.textContent = 'MEDAL';
      medalEl.textContent = medal;
      medalEl.style.color =
        medal === 'GOLD' ? '#ffd447' : medal === 'SILVER' ? '#d8e3f0' : '#f0a675';
      kickerEl.textContent = `${medal} MEDAL · RUN COMPLETE`;

      if (isNewPb) {
        noteEl.textContent = 'NEW PERSONAL BEST! YOUR GHOST HAS BEEN SAVED.';
        noteEl.style.color = '#47ff9c';
      } else if (deltaVsPb !== null) {
        const sign = deltaVsPb <= 0 ? '-' : '+';
        noteEl.textContent = `${sign}${Math.abs(deltaVsPb).toFixed(2)}s VS PERSONAL BEST`;
        noteEl.style.color = deltaVsPb <= 0 ? '#47ff9c' : '#ff8686';
      } else {
        noteEl.textContent = 'GHOST RECORDED — RACE AGAIN TO BEAT IT!';
        noteEl.style.color = '#7ac7ff';
      }
    }

    this.finishOverlayEl.classList.remove('hidden');
    this.updateTouchControlsVisibility();
  }

  private resetRun(preserveCameraBlend = false): void {
    this.setPaused(false);
    this.finishOverlayEl.classList.add('hidden');
    this.hud.hideWipeout();
    this.maxRunSpeedKmh = 0;
    this.accumulator = 0;
    this.latchedJumpPress = false;
    this.latchedJumpRelease = false;
    this.latchedHeadbutt = false;
    this.pinballDingChain = 0;
    this.pinballDingTimer = 0;
    this.lastCliffBleatTime = -1;
    this.controller.resetTo(this.course.startPosition, this.course.startForward);
    this.checkpoints.reset();
    if (this.started) {
      this.checkpoints.startRun();
    }
    this.recorder.reset();
    this.herd.reset();
    this.hazard.reset();
    this.particles.reset();
    this.carveTrails.reset();
    this.combo.reset();
    this.goatCam.startOrbit = !this.started;
    this.goatCam.reset(preserveCameraBlend);
    this.hud.clearSplitDelta();
    this.hud.updateHazardStatus(false, 'rockslide', 0, 0);
    this.updateTouchControlsVisibility();
  }

  /** Registers a trick into the live Combo Chain, plays rising chime, and awards flow boost at ×3+! */
  private scoreTrick(label: string, points: number, allowFlowKick = true): number {
    const mult = this.combo.addTrick(label, points);
    this.audio.playComboStep(mult);
    // Flow reward: chaining ×3+ tricks gives a tiny forward adrenaline kick!
    if (allowFlowKick && mult >= 3) {
      this.controller.velocity.addScaledVector(this.controller.forward, 1.35);
    }
    return mult;
  }

  private resetToCheckpoint(): void {
    this.hud.hideWipeout();
    this.carveTrails.breakRibbon();
    // After finishing the run, never respawn into the finish gate in a fall loop —
    // place the goat safely in the flat Valley Finish Meadow!
    if (this.checkpoints.runFinished) {
      const sFin = this.course.getSampleAt(0.925);
      this.controller.resetTo(this.course.finishStopPos, sFin.tangent);
      this.controller.enterFinishState();
      this.goatCam.reset();
      this.goatCam.victoryOrbit = true;
      this.hud.showBanner('FINISH MEADOW', 'PRESS R FOR A NEW RUN', 1200);
      return;
    }

    const cp = this.checkpoints.getLastCheckpoint();
    if (!cp) {
      this.resetRun();
      return;
    }
    const spawnPos = cp.position.clone().add(new THREE.Vector3(0, 1.45, 0));
    this.controller.resetTo(spawnPos, cp.forward);
    this.goatCam.reset();
    this.hud.showBanner('RESPAWNED', cp.name, 950);
  }

  private loop = (now: number): void => {
    this.rafId = null;
    if (this.contextLost) return;
    this.rafId = requestAnimationFrame(this.loop);

    const frameDt = Math.min(0.05, Math.max(0.0001, (now - this.lastFrameTime) / 1000));
    this.lastFrameTime = now;

    // Measure actual render FPS every 400ms
    this.fpsFrameCount++;
    const fpsElapsed = now - this.fpsSampleStart;
    if (fpsElapsed >= 400) {
      this.currentFps = Math.round((this.fpsFrameCount * 1000) / fpsElapsed);
      this.fpsFrameCount = 0;
      this.fpsSampleStart = now;
    }

    const input = this.input.poll();
    this.hud.setInputDevice(input.device, input.gamepadConnected, input.gamepadLayout);

    // Quick mute (U) and scene/weather cycle (T) work everywhere — Start, Play, Pause, and Finish
    if (input.muteToggleJustPressed) {
      this.toggleAudioMute();
    }
    if (input.sceneCycleJustPressed) {
      this.cycleScenePreset();
    }
    if (input.mapToggleJustPressed && this.started) {
      this.toggleCourseMap();
    }

    // Allow camera preview toggle (C) even on the Start overlay
    if (!this.started && input.cameraToggleJustPressed) {
      const mode = this.goatCam.toggleMode(this.rig);
      this.hud.setCameraMode(mode);
      this.syncStartCamPills(mode);
      trackEventOnce(`camera/${mode}`, `Camera: ${mode}`);
    }

    // Start overlay drop-in: Space / Enter / Gamepad A / Start (consumes transition frame cleanly
    // so Start never immediately pauses and Space never jumps off the starting line!)
    let skipPlayThisFrame = false;
    if (
      !this.started &&
      (input.jumpJustPressed || input.pauseJustPressed || input.confirmJustPressed)
    ) {
      this.beginGame();
      skipPlayThisFrame = true;
    }

    if (this.started && !skipPlayThisFrame) {
      if (input.device !== this.lastTrackedInputDevice) {
        this.lastTrackedInputDevice = input.device;
        trackEventOnce(`input/${input.device}`, `Input: ${input.device}`);
      }
      if (input.pauseJustPressed) {
        this.setPaused(!this.paused);
      } else if (this.paused && input.backJustPressed) {
        this.setPaused(false);
      }
      if (input.cameraToggleJustPressed) {
        const mode = this.goatCam.toggleMode(this.rig);
        this.hud.setCameraMode(mode);
        this.syncStartCamPills(mode);
        this.onboarding.dismiss('help');
        trackEventOnce(`camera/${mode}`, `Camera: ${mode}`);
      }
      if (input.helpToggleJustPressed && !this.paused && !this.checkpoints.runFinished) {
        this.hud.toggleControlsHelp();
        this.onboarding.dismiss('help');
      }
      if (input.hazardTriggerJustPressed) {
        this.triggerHazard();
      }
      if (input.restartJustPressed) {
        const isRetry = this.checkpoints.runFinished;
        trackEvent(isRetry ? 'run/retry' : 'run/restart', isRetry ? 'Run Retry' : 'Run Restart');
        this.resetRun();
        this.hud.showBanner('RESTART', 'GO!', 650);
        skipPlayThisFrame = true;
      }

      // On the finish screen, Space, Enter, or Gamepad A triggers an instant restart without jumping!
      if (
        !skipPlayThisFrame &&
        this.checkpoints.runFinished &&
        (input.jumpJustPressed || input.confirmJustPressed)
      ) {
        trackEvent('run/retry', 'Run Retry');
        this.resetRun();
        this.hud.showBanner('RACE YOUR GHOST!', 'GO!', 800);
        skipPlayThisFrame = true;
      }

      if (this.paused) {
        if (input.checkpointJustPressed) {
          this.togglePauseTab();
        }
        this.renderer.render(this.scene, this.goatCam.camera);
        if (input.screenshotJustPressed) {
          this.captureScreenshot('gamepad');
        }
        return;
      }

      if (!skipPlayThisFrame && input.bleatJustPressed) {
        this.audio.unlock();
        const startled = this.herd.startleNear(this.controller.position, 9.5);
        const bleatType = this.controller.triggerBleat(startled);
        if (bleatType === 'apex-air') {
          this.audio.playApexBleat();
          this.goatCam.addShake(0.24);
          this.input.rumble(0.45, 0.7, 110);
          const mult = this.scoreTrick('APEX BLEAT', 180);
          const airTag = this.controller.airTime > 0.7 ? 'SKY GOAT!' : 'BAAA-NZA!';
          this.hud.pushTrickFeed({
            key: 'apex-bleat',
            title: 'APEX BLEAT!',
            points: 180,
            mult,
            tone: 'trick',
          });
          this.hud.showBanner('APEX BLEAT!', `${airTag} · ×${mult} COMBO`, 1200);
        } else if (bleatType === 'herd-taunt') {
          this.audio.playApexBleat();
          this.input.rumble(0.35, 0.55, 95);
          const tauntPts = 150 * Math.min(4, startled);
          const mult = this.scoreTrick(
            startled > 1 ? `HERD TAUNT ×${startled}` : 'HERD TAUNT',
            tauntPts,
          );
          const chorusCount = Math.min(3, startled);
          for (let i = 0; i < chorusCount; i++) {
            this.audio.playBleat(1.18 + Math.random() * 0.25, 1.0, 0.085 + i * 0.075);
          }
          const tauntTitle = startled > 1 ? `HERD TAUNT ×${startled}!` : 'HERD TAUNT!';
          this.hud.pushTrickFeed({
            key: 'herd-taunt',
            title: tauntTitle,
            points: tauntPts,
            mult,
            tone: 'trick',
          });
          this.hud.showBanner(tauntTitle, `SCATTERED · ×${mult} COMBO`, 1100);
        } else {
          this.audio.playBleat();
        }
      }
      if (!skipPlayThisFrame && input.checkpointJustPressed) {
        this.resetToCheckpoint();
      }

      if (!skipPlayThisFrame) {
        // Latch edge-triggered physics actions so >120Hz render frames never drop presses
        if (input.jumpJustPressed) this.latchedJumpPress = true;
        if (input.jumpJustReleased) this.latchedJumpRelease = true;
        if (input.headbuttJustPressed) this.latchedHeadbutt = true;

        // Fixed 120 Hz physics accumulator (zero tunneling, 100% deterministic!)
        this.accumulator += frameDt;
        let steps = 0;
        const maxSteps = 8;

        Object.assign(this._subInput, input);

        while (this.accumulator >= this.fixedDt && steps < maxSteps) {
          this._subInput.jumpJustPressed = steps === 0 ? this.latchedJumpPress : false;
          this._subInput.jumpJustReleased = steps === 0 ? this.latchedJumpRelease : false;
          this._subInput.headbuttJustPressed = steps === 0 ? this.latchedHeadbutt : false;

          this.controller.step(this.fixedDt, this._subInput, {
            onHeadbuttStart: (side) => {
              if (side !== 0) {
                this.audio.playSideSwipeSwing();
                this.goatCam.addShake(0.16);
                this.input.rumble(0.15, 0.32, 55);
              } else {
                this.audio.playHeadbuttSwing();
                this.goatCam.addShake(0.18);
                this.input.rumble(0.18, 0.35, 65);
              }
            },
            onTrickWhoosh: (ev) => {
              this.audio.playSpinWhoosh(ev.intensity, ev.axis === 'flip');
            },
            onJump: (ev) => {
              this.audio.playJump(ev.wallKick ? 0.9 : ev.charge);
              this._emitPos.copy(ev.position);
              this._emitPos.y -= 0.7;
              this._emitVel.copy(this.controller.velocity).multiplyScalar(-0.4);
              this.particles.emitBurst(
                this._emitPos,
                this._emitVel,
                ev.surface,
                ev.wallKick ? 12 : 6,
              );
              if (ev.wallKick) {
                this.goatCam.addShake(0.35);
                this.input.rumble(0.5, 0.72, 100);
                const mult = this.scoreTrick('WALL KICK', 220);
                this.hud.pushTrickFeed({
                  key: 'wall-kick',
                  title: 'WALL KICK!',
                  points: 220,
                  mult,
                  tone: 'trick',
                });
              }
            },
            onLand: (ev) => {
              this.audio.playLanding(ev.impactSpeed, ev.pumped);
              this.goatCam.addShake(
                Math.min(
                  0.95,
                  ev.impactSpeed / 24 + (ev.pumped ? 0.35 : 0) + (ev.trickCount > 0 ? 0.35 : 0),
                ),
              );
              this._emitPos.copy(ev.position);
              this._emitPos.y -= 0.7;
              this._emitVel.copy(this.controller.velocity).multiplyScalar(0.3);
              this.particles.emitBurst(
                this._emitPos,
                this._emitVel,
                ev.surface,
                ev.pumped || ev.trickCount > 0 ? 20 : 8,
              );
              if (ev.bailed) {
                this.input.rumble(0.95, 0.8, 240);
                this.audio.playBleat();
                if (this.combo.bust()) {
                  this.audio.playComboBust();
                }
                this.hud.showWipeout(
                  ev.trickBail ? 'TRICK BAIL' : 'WIPEOUT',
                  ev.trickBail ? 'Under-rotated landing' : 'Hard impact',
                );
              } else if (ev.trickLabel) {
                this.audio.playTrickStomp(ev.trickCount);
                this.input.rumble(0.82, 0.78, 160);
                const cleanLabel = ev.trickLabel.replace(/!$/, '');
                const stompPts = 350 * ev.trickCount;
                let mult = this.scoreTrick(cleanLabel, stompPts);
                this.hud.pushTrickFeed({
                  key: 'air-trick',
                  title: ev.trickLabel,
                  points: stompPts,
                  mult,
                  tone: 'trick',
                });
                if (ev.pumped) {
                  const pumpPts = 200 + ev.pumpGainKmh * 3;
                  mult = this.scoreTrick('SLOPE PUMP', pumpPts);
                  this.hud.pushTrickFeed({
                    key: 'slope-pump',
                    title: 'SLOPE PUMP!',
                    points: pumpPts,
                    mult,
                    tone: 'trick',
                  });
                }
                const totalGain = ev.trickBoostKmh + ev.pumpGainKmh;
                const sub = ev.pumped
                  ? `STOMP + PUMP (+${totalGain} KM/H) · ×${mult}`
                  : `CLEAN STOMP · +${ev.trickBoostKmh} KM/H · ×${mult}`;
                this.hud.showBanner(ev.trickLabel, sub, 1300);
              } else if (ev.pumped) {
                this.input.rumble(0.75, 0.6, 145);
                const pumpPts = 200 + ev.pumpGainKmh * 3;
                const mult = this.scoreTrick('SLOPE PUMP', pumpPts);
                this.hud.pushTrickFeed({
                  key: 'slope-pump',
                  title: `SLOPE PUMP +${ev.pumpGainKmh} KM/H!`,
                  points: pumpPts,
                  mult,
                  tone: 'trick',
                });
              } else if (ev.impactSpeed > 6) {
                const str = Math.min(0.62, ev.impactSpeed / 26);
                this.input.rumble(str, str * 0.65, 85);
              }
            },
            onOutOfBounds: () => {
              this.input.rumble(0.85, 0.6, 200);
              this.audio.playBleat();
              if (this.combo.bust()) {
                this.audio.playComboBust();
              }
              this.hud.showWipeout('OFF CLIFF', 'Snapping back to track');
            },
          });

          // Solid physical herd hitboxes + multi-goat Headbutt Ram / Side-Swipe knockouts!
          if (!this.controller.bailedOut && !this.checkpoints.runFinished) {
            const herdHits = this.herd.resolvePlayerCollision(
              this.controller.position,
              this.controller.velocity,
              this.controller.forward,
              this.controller.isHeadbutting(),
              this.controller.headbuttSide,
            );
            let ramCountThisTick = 0;
            let sideSwipeHit = false;
            for (const herdHit of herdHits) {
              this.controller.applyHerdBump(herdHit.pushDir, herdHit.type === 'ram');
              if (herdHit.type === 'ram') {
                ramCountThisTick++;
                this.audio.playHeadbuttHit();
                if (herdHit.headbuttSide !== 0) {
                  sideSwipeHit = true;
                  this.goatCam.addShake(0.65);
                  this.input.rumble(0.95, 0.9, 165);
                  this._swipeRight.set(-this.controller.forward.z, 0, this.controller.forward.x);
                  if (this._swipeRight.lengthSq() < 1e-5) {
                    this._swipeRight.set(1, 0, 0);
                  } else {
                    this._swipeRight.normalize();
                  }
                  this._emitVel.copy(this._swipeRight).multiplyScalar(herdHit.headbuttSide * 12);
                  this.particles.emitBurst(herdHit.position, this._emitVel, herdHit.surface, 18);
                  this.particles.emitBurst(
                    herdHit.position,
                    this._emitVel,
                    herdHit.surface,
                    4,
                    0xf4efe4,
                  );
                } else {
                  this.goatCam.addShake(0.6);
                  this.input.rumble(0.98, 0.88, 170);
                  this._emitVel.copy(this.controller.velocity).multiplyScalar(0.5);
                  this.particles.emitBurst(herdHit.position, this._emitVel, herdHit.surface, 16);
                }
              } else {
                const power = herdHit.shovePower;
                this.audio.playShoveHit(herdHit.surface, power);
                this.goatCam.addShake(0.14 + power * 0.24);
                this.input.rumble(
                  0.22 + power * 0.36,
                  0.28 + power * 0.36,
                  Math.round(55 + power * 55),
                );
                this._emitVel.copy(herdHit.pushDir).multiplyScalar(-(3 + power * 6));
                this._emitVel.y += 1.5 + power * 2.5;
                this.particles.emitBurst(
                  herdHit.position,
                  this._emitVel,
                  herdHit.surface,
                  Math.round(4 + power * 8),
                );
                if (power >= SHOVE_TRICK_POWER_THRESHOLD) {
                  this.particles.emitBurst(
                    herdHit.position,
                    this._emitVel,
                    herdHit.surface,
                    2,
                    0xf4efe4,
                  );
                  const shovePts = Math.round((80 + power * 60) / 10) * 10;
                  const mult = this.scoreTrick('SHOULDER SHOVE', shovePts, false);
                  this.hud.pushTrickFeed({
                    key: 'shoulder-shove',
                    title: 'SHOULDER SHOVE!',
                    points: shovePts,
                    mult,
                    tone: 'trick',
                    durationMs: 1850,
                  });
                }
              }
            }
            if (ramCountThisTick > 1) {
              const multiPts = 250 * ramCountThisTick;
              const mult = this.scoreTrick(`MULTI-RAM ×${ramCountThisTick}`, multiPts);
              this.hud.pushTrickFeed({
                key: 'multi-ram',
                title: `MULTI-RAM ×${ramCountThisTick}!`,
                points: multiPts,
                mult,
                tone: 'swipe',
                durationMs: 2200,
              });
              this.hud.showBanner(
                `MULTI-RAM ×${ramCountThisTick}!`,
                `×${mult} COMBO · +MASSIVE BOOST`,
                1300,
              );
            } else if (ramCountThisTick === 1) {
              const mult = this.scoreTrick(sideSwipeHit ? 'SIDE-SWIPE' : 'HEADBUTT RAM', 250);
              this.hud.pushTrickFeed({
                key: sideSwipeHit ? 'side-swipe' : 'headbutt-ram',
                title: sideSwipeHit ? 'SIDE-SWIPE!' : 'HEADBUTT RAM!',
                points: 250,
                mult,
                tone: 'swipe',
                durationMs: 2100,
              });
            }
          }

          // Update checkpoints & splits inside the fixed step for exact millisecond timing
          const split = this.checkpoints.update(
            this.fixedDt,
            this.controller.position,
            this.recorder.personalBest?.splits ?? null,
          );
          if (split) {
            let isNewPb = false;
            if (split.isFinish) {
              isNewPb = this.recorder.finishRun(split.splitTime, this.checkpoints.currentSplits);
              if (isNewPb) {
                this.hud.setPersonalBest(split.splitTime);
              }
              const { totalScore, isNewBestStyle } = this.combo.finalizeRun();
              const medal = split.medal ?? 'NONE';
              trackEvent('run/finish', 'Run Finished');
              trackEvent(`run/medal/${medal.toLowerCase()}`, `Medal: ${medal}`);
              if (isNewPb) {
                trackEvent('run/new-pb', 'New Personal Best');
              }
              this.controller.enterFinishState();
              this.goatCam.victoryOrbit = true;
              this.showFinishCard(
                split.splitTime,
                medal,
                isNewPb,
                split.deltaVsPb,
                totalScore,
                isNewBestStyle,
              );
            }
            const ahead = split.deltaVsPb === null || split.deltaVsPb <= 0;
            this.audio.playCheckpoint(split.isFinish, ahead);
            if (!split.isFinish) {
              this.hud.onSplit(split);
            }
          }

          this.accumulator -= this.fixedDt;
          steps++;
        }

        if (steps > 0) {
          this.latchedJumpPress = false;
          this.latchedJumpRelease = false;
          this.latchedHeadbutt = false;
        }

        // Snappy recovery: 0.55s on cliff fall, 0.85s on landing bailout (Space/R skips instantly!)
        if (this.controller.bailedOut) {
          const limit = this.controller.outOfBounds ? 0.55 : 0.85;
          this.hud.updateWipeoutProgress(1 - this.controller.bailTimer / limit);
          if (this.controller.bailTimer > limit || input.jumpJustPressed) {
            this.resetToCheckpoint();
          }
        }
      }
    }

    // Interpolate physics state for buttery smooth rendering at 60/120Hz
    const alpha = this.started ? this.accumulator / this.fixedDt : 1.0;
    this.controller.getInterpolatedSnapshot(alpha, this.snapshot);

    // Track peak run speed for the Finish Results Card
    if (this.started && !this.checkpoints.runFinished) {
      const kmh = Math.round(this.snapshot.speed * 3.6);
      if (kmh > this.maxRunSpeedKmh) this.maxRunSpeedKmh = kmh;
      this.recorder.record(this.checkpoints.runTime, this.snapshot);
    }

    // Update 4-leg procedural IK (and trigger material-aware hoof clacks & rock sprays!)
    this.ik.update(frameDt, this.snapshot, (step) => {
      if (!this.started) return;
      this.audio.playHoofClack(step.surface, step.intensity);
      const count = step.surface === SurfaceType.Scree ? 5 : 2;
      this._emitVel.copy(this.snapshot.velocity).multiplyScalar(-0.35);
      this.particles.emitBurst(step.position, this._emitVel, step.surface, count);
    });

    // Update ghost herd, hazards, then particles (so newly emitted hazard particles update same frame!)
    if (this.pinballDingTimer > 0) {
      this.pinballDingTimer = Math.max(0, this.pinballDingTimer - frameDt);
      if (this.pinballDingTimer === 0) this.pinballDingChain = 0;
    }
    const puntEvents = this.herd.update(
      frameDt,
      this.checkpoints.runTime,
      this.started && this.checkpoints.runStarted,
      this.recorder.personalBest,
      this.particles,
    );
    if (this.started && !this.checkpoints.runFinished && !this.controller.bailedOut) {
      for (const ev of puntEvents) {
        if (ev.type === 'cliff-punt') {
          if (
            this.lastCliffBleatTime < 0 ||
            this.checkpoints.runTime - this.lastCliffBleatTime >= 0.35
          ) {
            this.lastCliffBleatTime = this.checkpoints.runTime;
            this.audio.playCliffPuntBleat();
          }
          if (ev.position.distanceToSquared(this.snapshot.position) <= 45 * 45) {
            this._emitVel.set(0, 4, 0);
            this.particles.emitBurst(ev.position, this._emitVel, ev.surface, 10, 0xf4efe4);
          }
        } else if (ev.type === 'shove-pinball') {
          this.pinballDingChain++;
          this.pinballDingTimer = 2.2;
          const mult = this.scoreTrick('DOMINO SHOVE', 150, false);
          this.audio.playPinballClack(this.pinballDingChain, 0.65);
          this.goatCam.addShake(0.2);
          this.input.rumble(0.32, 0.46, 80);
          this.hud.pushTrickFeed({
            key: 'domino-shove',
            title: '⚡ DOMINO SHOVE!',
            points: 150,
            mult,
            tone: 'pinball',
            durationMs: 2100,
          });
          this._emitVel.set(0, 3, 0);
          this.particles.emitBurst(ev.position, this._emitVel, ev.surface, 6, 0xf4efe4);
        } else {
          this.pinballDingChain++;
          this.pinballDingTimer = 2.2;
          const mult = this.scoreTrick('PINBALL PUNT', 300, false);
          this.audio.playPinballClack(this.pinballDingChain);
          this.goatCam.addShake(0.32);
          this.input.rumble(0.55, 0.72, 110);
          this.hud.pushTrickFeed({
            key: 'pinball-punt',
            title: '⚡ PINBALL PUNT!',
            points: 300,
            mult,
            tone: 'pinball',
            durationMs: 2300,
          });
          this._emitVel.set(0, 4, 0);
          this.particles.emitBurst(ev.position, this._emitVel, ev.surface, 10, 0xf4efe4);
        }
      }
    }
    let hazardSpeedKmh = 0;
    if (this.started) {
      this.carveTrails.update(frameDt, this.snapshot);
      this.onboarding.update(frameDt, this.checkpoints.nextIndex);

      const hazardRes = this.hazard.update(
        frameDt,
        this.snapshot.position,
        this.controller.bailedOut,
        this.herd,
        this.particles,
      );
      hazardSpeedKmh = hazardRes.speedKmh;
      if (hazardRes.hitPlayer && !this.checkpoints.runFinished) {
        this.controller.triggerHazardWipeout(hazardRes.impactDir);
        this.audio.playHeadbuttHit();
        this.audio.playBleat();
        if (this.combo.bust()) {
          this.audio.playComboBust();
        }
        this.goatCam.addShake(0.95);
        this.input.rumble(1.0, 0.9, 280);
        this.hud.showWipeout(
          hazardRes.flavor === 'avalanche' ? 'ENGULFED BY AVALANCHE' : 'CRUSHED BY ROCKSLIDE',
          hazardRes.flavor === 'avalanche' ? 'Buried in snow slab' : 'Struck by falling boulder',
        );
      } else if (hazardRes.slideDodged && !this.checkpoints.runFinished) {
        const mult = this.scoreTrick('SLIDE DODGE', 350);
        this.audio.playTrickStomp(2);
        this.hud.pushTrickFeed({
          key: 'slide-dodge',
          title: 'SLIDE DODGE!',
          points: 350,
          mult,
          tone: 'trick',
        });
        this.hud.showBanner('SLIDE DODGE!', `+350 STYLE · ×${mult} COMBO`, 1300);
      }
      if (hazardRes.herdKnockedCount > 0) {
        this.audio.playBleat(1.24 + Math.random() * 0.22, 0.85);
      }
      if (hazardRes.active && hazardRes.proximity > 0.12) {
        this.goatCam.addShake(hazardRes.proximity * 0.08);
        this.input.rumble(hazardRes.proximity * 0.48, hazardRes.proximity * 0.34, 95, true);
      }
    }
    this.particles.update(frameDt);

    this.env.updateSunAnchor(this.snapshot.position);
    this.goatCam.update(frameDt, this.snapshot, this.rig, this.course);
    this.env.update(frameDt, this.goatCam.camera.position);
    if (this.started) {
      this.audio.updateContinuous(this.snapshot);
      if (
        this.snapshot.grounded &&
        this.snapshot.surface === SurfaceType.Scree &&
        this.snapshot.speed > 12 &&
        !this.checkpoints.runFinished
      ) {
        const spdNorm = Math.min(1, this.snapshot.speed / 42);
        this.input.rumble(0.05 * spdNorm, 0.18 * spdNorm, 85, true);
      }
    }
    if (this.started && !this.checkpoints.runFinished) {
      const holdDecay = !this.snapshot.grounded || this.snapshot.pumpingNow;
      const { bankedAmount } = this.combo.update(frameDt, holdDecay);
      if (bankedAmount > 0) {
        this.audio.playComboBank();
      }
    }

    const nearestSample = this.course.findNearestSample(this.snapshot.position, this._nearestOut);
    this._nearestOut = nearestSample;
    const nextCheckpoint = this.checkpoints.runFinished
      ? null
      : (this.checkpoints.checkpoints[this.checkpoints.nextIndex] ?? null);
    this.courseMap.update(
      frameDt,
      this.snapshot.position,
      this.snapshot.forward,
      nearestSample.sample.t,
      this.herd.getHerdProgress(),
      this.herd.getPbGhostPosition(),
    );
    this.horizonCompass.update(this.goatCam.camera, this.snapshot.position, nextCheckpoint);

    const previewFlavor = this.hazard.isActive()
      ? this.hazard.getFlavor()
      : this.hazard.getFlavorForLocation(nearestSample.sample.t, this.snapshot.surface);
    this.hud.updateHazardStatus(
      this.hazard.isActive(),
      previewFlavor,
      hazardSpeedKmh,
      this.hazard.getCooldownRemaining(),
    );

    const dropMeters = Math.max(
      0,
      Math.round(this.course.startPosition.y - this.snapshot.position.y),
    );
    this.hud.update(
      this.checkpoints.runTime,
      this.checkpoints.nextIndex,
      this.checkpoints.checkpoints.length,
      this.snapshot,
      dropMeters,
      this.currentFps,
      frameDt,
    );
    this.hud.updateCombo(this.combo.getSnapshot());
    this.input.updateTouchVisuals(this.snapshot);

    this.renderer.render(this.scene, this.goatCam.camera);
    if (input.screenshotJustPressed) {
      this.captureScreenshot('gamepad');
    }
  };
}

let fallbackReloadBound = false;

function showWebglFallback(kicker: string, title: string, desc: string): void {
  const overlay = document.getElementById('webgl-fallback');
  if (!overlay) return;
  const kickerEl = document.getElementById('webgl-fallback-kicker');
  const titleEl = document.getElementById('webgl-fallback-title');
  const descEl = document.getElementById('webgl-fallback-desc');
  if (kickerEl) kickerEl.textContent = kicker;
  if (titleEl) titleEl.textContent = title;
  if (descEl) descEl.textContent = desc;
  if (!fallbackReloadBound) {
    fallbackReloadBound = true;
    document.getElementById('webgl-fallback-reload')?.addEventListener('click', () => {
      window.location.reload();
    });
  }
  overlay.classList.remove('hidden');
}

function hideWebglFallback(): void {
  document.getElementById('webgl-fallback')?.classList.add('hidden');
}

function hideBootLoader(): void {
  const loader = document.getElementById('boot-loader');
  if (!loader || loader.classList.contains('hidden')) return;
  loader.classList.add('hidden');
  window.setTimeout(() => loader.remove(), 350);
}

function bootGame(): ApexGoatGame | null {
  try {
    return new ApexGoatGame();
  } catch (error) {
    console.error('Failed to initialize APEX GOAT WebGL renderer:', error);
    hideBootLoader();
    document.getElementById('start-overlay')?.classList.add('hidden');
    document.getElementById('hud')?.classList.add('hidden');
    showWebglFallback(
      'Graphics Unavailable',
      'WebGL Required',
      'APEX GOAT needs WebGL hardware graphics to render the 3D alpine course. Enable hardware acceleration in your browser settings or try a modern browser.',
    );
    return null;
  }
}

export const game: ApexGoatGame | null = bootGame();
