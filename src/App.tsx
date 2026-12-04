import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { DebugPanel, DebugTelemetry, ProbeReading } from './components/DebugPanel';
import { EscapeCutsceneModal } from './components/EscapeCutsceneModal';
import { EscapeJournalModal } from './components/EscapeJournalModal';
import { GameHud } from './components/GameHud';
import { EndModal, PauseModal } from './components/GameModals';
import { PaperMapModal } from './components/PaperMapModal';
import { ProfilerModal } from './components/ProfilerModal';
import { TitleMenu } from './components/TitleMenu';
import { HorrorAudioEngine } from './game/audio';
import { MonstrumGameEngine } from './game/engine';
import {
  getDefaultGraphicsSettings,
  GraphicsSettings,
  loadGraphicsSettings,
  saveGraphicsSettings,
} from './game/graphicsSettings';
import { isTileWalkable } from './game/mapGen';
import {
  DEFAULT_PROFILE_DURATION_MS,
  formatProfilerReportForCopy,
  ProfilerReport,
  readJsHeapMb,
  SessionProfiler,
} from './game/profiler';
import { GameRenderer } from './game/renderer';
import {
  BruteTuningNumbers,
  buildBruteTuningFromDifficulty,
  DIFFICULTY_PRESETS,
  DebugOverlayConfig,
  DebugScenarioId,
  DifficultyConfig,
  GAME_VERSION,
  GameStatus,
  GameViewMode,
  HudSnapshot,
  ItemId,
  RaycastDebugInfo,
  RaycastInteractTarget,
  RaycastTargetKind,
  RunStats,
  ShipDeck,
} from './game/types';

declare global {
  interface Window {
    __monstrumDebug?: {
      loadScenario: (id: DebugScenarioId) => void;
      setOverlays: (patch: Partial<DebugOverlayConfig>) => void;
      setEscapeState: (patch: Partial<{
        heliParts: ItemId[];
        heliChainsRemaining: number;
        heliState: 'IDLE' | 'ACTIVATING' | 'READY';
        heliActivationProgress: number;
        lifeboatParts: ItemId[];
        lifeboatState: 'IDLE' | 'ACTIVATING' | 'READY';
        lifeboatActivationProgress: number;
        submarineParts: ItemId[];
        submarineState: 'IDLE' | 'ACTIVATING' | 'READY';
        submarineActivationProgress: number;
      }>) => void;
      step: (dtSec?: number) => void;
      tryInteract: () => void;
      holdInteract: (holding: boolean) => void;
      toggleFlashlight: () => void;
      toggleJournal: () => void;
      dropSelectedItem: () => void;
      selectSlot: (idx: number) => void;
      useSelectedItem: () => void;
      getEscapeInfo: () => {
        heliPos: { tx: number; ty: number; x: number; y: number };
        lifeboatPos: { tx: number; ty: number; x: number; y: number };
        submarinePos: {
          tx: number;
          ty: number;
          x: number;
          y: number;
          leverTx: number;
          leverTy: number;
          leverX: number;
          leverY: number;
        };
        tileDist: number;
        inventory: ItemId[];
        maxInventorySlots: number;
        hasBackpack: boolean;
        journalOpen: boolean;
        openPaperMapDeck: string | null;
        worldPickupsCount: number;
        heliParts: ItemId[];
        lifeboatParts: ItemId[];
        submarineParts: ItemId[];
        heliState: string;
        lifeboatState: string;
        submarineState: string;
        heliChainsRemaining: number;
        poweredDecks: Record<string, boolean>;
        fuseSockets: Array<{ id: string; deck: string; x: number; y: number; hasFuse: boolean }>;
      } | null;
      getRuntimeDetails: () => {
        bruteTuning: BruteTuningNumbers;
        customBruteTuning: boolean;
        difficulty: DifficultyConfig;
        effectiveZoom: number;
        baseZoom: number;
        bloodStreakCount: number;
        steamPipesCount: number;
        paperMapsCount: number;
        playerX: number;
        playerY: number;
        steamStaggerTimer: number;
        peekingStairId: string | null;
        bruteState: string;
        brutePos: { x: number; y: number };
        brutePathLength: number;
        investigateTarget: { x: number; y: number } | null;
        observedEscape: {
          heliRepairs: number;
          heliActive: boolean;
          lifeboatRepairs: number;
          lifeboatActive: boolean;
          subRepairs: number;
          subActive: boolean;
        };
        activeNoiseRipples: Array<{ x: number; y: number; maxRadius: number }>;
        maxAcousticRadius: number;
        lockedOnlyRoomIds: number[];
        poweredDecks: Record<string, boolean>;
        bruteKnownFuseDecks: string[];
        bruteFiddleSwitchId: string | null;
        nearestDoor: {
          id: string;
          x: number;
          y: number;
          orientation: 'H' | 'V';
          isOpen: boolean;
          openProgress: number;
        } | null;
      } | null;
      setBrutePose: (x: number, y: number, angle?: number) => void;
      setPlayerPose: (x: number, y: number) => void;
      testPositionInNearestDoor: (offsetFromCenterPx?: number) => {
        doorId: string;
        orientation: 'H' | 'V';
        doorCenterX: number;
        doorCenterY: number;
        playerX: number;
        playerY: number;
      } | null;
      focusDoor: (idxOrId?: number | string) => {
        id: string;
        orientation: 'H' | 'V';
        isLocked: boolean;
        isWatertight: boolean;
        isBroken: boolean;
        isOpen: boolean;
        x: number;
        y: number;
        deck: string;
      } | null;
      focusStair: (directionOrId?: 'UP' | 'DOWN' | string, index?: number) => {
        id: string;
        direction: 'UP' | 'DOWN';
        deck: string;
        x: number;
        y: number;
      } | null;
      toggleNearestDoor: () => {
        id: string;
        isOpen: boolean;
        openProgress: number;
        isLocked: boolean;
      } | null;
      getStructureSummary: () => {
        doorsTotal: number;
        doorsByKind: { normal: number; locked: number; watertight: number; broken: number };
        stairwellsTotal: number;
        doors: Array<{
          id: string;
          deck: string;
          orientation: 'H' | 'V';
          isLocked: boolean;
          isWatertight: boolean;
          isBroken: boolean;
          isOpen: boolean;
          x: number;
          y: number;
        }>;
        stairwells: Array<{
          id: string;
          deck: string;
          direction: 'UP' | 'DOWN';
          x: number;
          y: number;
        }>;
      } | null;
      getTelemetry: () => DebugTelemetry | null;
      getStatus: () => GameStatus;
      getRendererBackend: () => string;
      setGraphicsSettings: (patch: Partial<GraphicsSettings>) => void;
      getGraphicsInfo: () => {
        settings: GraphicsSettings;
        display: ReturnType<GameRenderer['getDisplayTelemetry']> | null;
      };
      getContainersState: () => {
        cursorTarget: unknown;
        containers: Array<{
          id: string;
          type: string;
          deck: string;
          x: number;
          y: number;
          isOpen: boolean;
          openProgress: number;
          searched: boolean;
          item: ItemId | null;
        }>;
      } | null;
      aimAtContainer: (
        containerId: string,
        targetPart?: 'CONTAINER' | 'CONTAINER_ITEM'
      ) => {
        screenX: number;
        screenY: number;
        cursorTarget: unknown;
      } | null;
      startWithViewMode: (mode: GameViewMode, seed?: number) => void;
      getViewMode: () => GameViewMode | null;
      setFirstPersonPose: (
        x: number,
        y: number,
        yawDeg: number,
        pitchDeg?: number
      ) => void;
      getRaycastDebugState: () => {
        target: RaycastInteractTarget | null;
        debug: RaycastDebugInfo;
      } | null;
      getCeilingStats: () => Record<ShipDeck, { tiles: number; visible: boolean }> | null;
      aimAtInteractable: (
        kind: RaycastTargetKind,
        targetId: string,
        subTarget?: RaycastInteractTarget['subTarget']
      ) => {
        screenX: number;
        screenY: number;
        raycastTarget: RaycastInteractTarget | null;
        raycastDebug: RaycastDebugInfo;
      } | null;
      probePixels: () => ProbeReading[];
      probePixelsAsync: () => Promise<ProbeReading[]>;
      captureCanvasDataUrl: () => string | null;
      captureCanvasDataUrlAsync: () => Promise<string | null>;
      teleportRandomSpot: (deckFilter?: ShipDeck | 'ANY') => {
        deck: ShipDeck;
        room: string;
        tileType: string;
        x: number;
        y: number;
        yawDeg: number;
      } | null;
      startProfiling: (durationMs?: number) => boolean;
      stopProfiling: () => ProfilerReport | null;
      getProfilerReport: () => ProfilerReport | null;
      getProfilerFormatted: () => string | null;
    };
  }
}

export default function App() {
  const [status, setStatus] = useState<GameStatus>('TITLE_MENU');
  const [difficulty, setDifficulty] = useState<DifficultyConfig>({ ...DIFFICULTY_PRESETS.STANDARD });
  const [viewMode, setViewMode] = useState<GameViewMode>(() => {
    const params = new URLSearchParams(window.location.search);
    const v = (params.get('view') ?? '').toLowerCase();
    return v === 'fp' || v === 'first_person' || params.get('fp') === '1'
      ? 'FIRST_PERSON'
      : 'TOP_DOWN';
  });
  const [devModeUnlocked, setDevModeUnlocked] = useState<boolean>(
    () => new URLSearchParams(window.location.search).get('debug') === '1'
  );
  const [bruteTuning, setBruteTuning] = useState<BruteTuningNumbers>(() =>
    buildBruteTuningFromDifficulty(DIFFICULTY_PRESETS.STANDARD)
  );
  const [customTuningActive, setCustomTuningActive] = useState(false);
  const [graphicsSettings, setGraphicsSettings] = useState<GraphicsSettings>(() =>
    loadGraphicsSettings()
  );
  const [seedInput, setSeedInput] = useState('');
  const [muted, setMuted] = useState(false);
  const [hud, setHud] = useState<HudSnapshot | null>(null);
  const [runStats, setRunStats] = useState<RunStats | null>(null);
  const [debugOpen, setDebugOpen] = useState(false);
  const [debugTelemetry, setDebugTelemetry] = useState<DebugTelemetry | null>(null);
  const [lastCaptureUrl, setLastCaptureUrl] = useState<string | null>(null);
  const [profilerRecording, setProfilerRecording] = useState(false);
  const [profilerRemainingSec, setProfilerRemainingSec] = useState(15);
  const [profilerReport, setProfilerReport] = useState<ProfilerReport | null>(null);
  const [profilerModalOpen, setProfilerModalOpen] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<MonstrumGameEngine | null>(null);
  const rendererRef = useRef<GameRenderer | null>(null);
  const audioRef = useRef<HorrorAudioEngine | null>(null);
  const profilerRef = useRef<SessionProfiler>(new SessionProfiler());
  const lastProfilerUiTickRef = useRef(0);
  const profilerModalOpenRef = useRef(false);
  const cachedProbesRef = useRef<ProbeReading[]>([]);
  const probePromiseRef = useRef<Promise<ProbeReading[]> | null>(null);
  const lastProbeTimeRef = useRef(0);
  const lastTelemetryTimeRef = useRef(0);
  const lastRenderedFrameTimeRef = useRef(0);
  const groundScratchRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const graphicsSettingsRef = useRef<GraphicsSettings>(graphicsSettings);
  const statusRef = useRef<GameStatus>('TITLE_MENU');
  const viewModeRef = useRef<GameViewMode>(viewMode);
  const debugOpenRef = useRef(false);
  const devModeUnlockedRef = useRef(devModeUnlocked);
  const doorCycleIdxRef = useRef(-1);
  const stairCycleIdxRef = useRef<{ UP: number; DOWN: number }>({ UP: -1, DOWN: -1 });
  const dragOrbitRef = useRef<{
    active: boolean;
    mode: 'orbit' | 'pan';
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  }>({ active: false, mode: 'orbit', startX: 0, startY: 0, lastX: 0, lastY: 0, moved: false });
  const fpDragLookRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  }>({ active: false, startX: 0, startY: 0, lastX: 0, lastY: 0, moved: false });
  const intentionalUnlockRef = useRef(false);
  const justPausedByLockReleaseAtRef = useRef(0);

  const exitFpPointerLock = useCallback(() => {
    if (document.pointerLockElement) {
      intentionalUnlockRef.current = true;
      try {
        document.exitPointerLock?.();
      } catch {
        intentionalUnlockRef.current = false;
      }
    }
  }, []);

  const tryRequestFpPointerLock = useCallback(() => {
    const engine = engineRef.current;
    const canvas = canvasRef.current;
    if (!engine || !canvas) return;
    const isFpLive =
      engine.viewMode === 'FIRST_PERSON' &&
      !(engine.debugConfig.enabled && engine.debugConfig.freeCamEnabled);
    if (
      !isFpLive ||
      statusRef.current !== 'PLAYING' ||
      debugOpenRef.current ||
      profilerModalOpenRef.current ||
      engine.journalOpen ||
      engine.player.openPaperMapDeck !== null ||
      engine.isEnded()
    ) {
      return;
    }
    if (document.pointerLockElement === canvas) return;
    intentionalUnlockRef.current = false;
    try {
      void Promise.resolve(canvas.requestPointerLock?.()).catch(() => {});
    } catch {
      // Ignore rejected pointer lock in restricted/headless contexts
    }
  }, []);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    viewModeRef.current = viewMode;
  }, [viewMode]);

  useEffect(() => {
    devModeUnlockedRef.current = devModeUnlocked;
  }, [devModeUnlocked]);

  useEffect(() => {
    debugOpenRef.current = debugOpen;
    if (engineRef.current) {
      engineRef.current.debugConfig.enabled = debugOpen;
    }
  }, [debugOpen]);

  useEffect(() => {
    profilerModalOpenRef.current = profilerModalOpen;
  }, [profilerModalOpen]);

  const stopProfilingSession = useCallback(
    (stoppedEarly: boolean, openModal = true) => {
      const report = profilerRef.current.stop(stoppedEarly);
      setProfilerRecording(false);
      setProfilerRemainingSec(0);
      if (report) {
        setProfilerReport(report);
        if (openModal) {
          exitFpPointerLock();
          profilerModalOpenRef.current = true;
          setProfilerModalOpen(true);
        }
      }
      return report;
    },
    [exitFpPointerLock]
  );

  const startProfilingSession = useCallback((durationMs = DEFAULT_PROFILE_DURATION_MS): boolean => {
    const engine = engineRef.current;
    const renderer = rendererRef.current;
    if (!engine) return false;
    const diag = renderer?.getProfilerDiagnostics();
    const nav = navigator as Navigator & { deviceMemory?: number };
    profilerModalOpenRef.current = false;
    setProfilerModalOpen(false);
    lastProfilerUiTickRef.current = performance.now();
    profilerRef.current.start(
      {
        gameVersion: GAME_VERSION,
        viewMode: engine.viewMode,
        seed: engine.map.seed,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        devicePixelRatio: window.devicePixelRatio || 1,
        targetPixelW: diag?.targetPixelW ?? window.innerWidth,
        targetPixelH: diag?.targetPixelH ?? window.innerHeight,
        backend: diag?.backend ?? 'Initializing',
        gpuVendor: diag?.gpuVendor ?? '',
        gpuRenderer: diag?.gpuRenderer ?? '',
        hardwareConcurrency: navigator.hardwareConcurrency || 0,
        deviceMemoryGb: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
        userAgent: navigator.userAgent,
        graphicsSettings: graphicsSettingsRef.current,
      },
      durationMs
    );
    setProfilerRecording(true);
    setProfilerRemainingSec(Math.ceil(durationMs / 1000));
    return true;
  }, []);

  const toggleProfilingSession = useCallback(() => {
    if (profilerRef.current.isRecording()) {
      stopProfilingSession(true, true);
    } else {
      startProfilingSession(DEFAULT_PROFILE_DURATION_MS);
    }
  }, [startProfilingSession, stopProfilingSession]);

  const getAudio = useCallback(() => {
    if (!audioRef.current) {
      audioRef.current = new HorrorAudioEngine();
    }
    return audioRef.current;
  }, []);

  const toggleMute = useCallback(() => {
    const audio = getAudio();
    const next = !audio.isMuted();
    audio.setMuted(next);
    setMuted(next);
  }, [getAudio]);

  const handleSelectDifficulty = useCallback((nextCfg: DifficultyConfig) => {
    setDifficulty(nextCfg);
    setBruteTuning(buildBruteTuningFromDifficulty(nextCfg));
    setCustomTuningActive(false);
  }, []);

  const handleChangeBruteTuning = useCallback((next: BruteTuningNumbers) => {
    setBruteTuning(next);
    setCustomTuningActive(true);
  }, []);

  const handleResetBruteTuning = useCallback(() => {
    setBruteTuning(buildBruteTuningFromDifficulty(difficulty));
    setCustomTuningActive(false);
  }, [difficulty]);

  const handleToggleDevMode = useCallback(() => {
    setDevModeUnlocked((prev) => {
      const next = !prev;
      if (!next) {
        setDebugOpen(false);
        setBruteTuning(buildBruteTuningFromDifficulty(difficulty));
        setCustomTuningActive(false);
      }
      return next;
    });
  }, [difficulty]);

  const startNewRun = useCallback(
    (
      overrideRandomSeed = false,
      forcedSeed?: number,
      openDebugAfter = false,
      forcedViewMode?: GameViewMode
    ) => {
      audioRef.current?.dispose();
      audioRef.current = null;

      const audio = getAudio();
      audio.init();
      audio.setMuted(muted);

      if (!rendererRef.current) {
        rendererRef.current = new GameRenderer();
      }
      const gfx = graphicsSettingsRef.current;
      rendererRef.current.applyGraphicsSettings(gfx);

      const parsedSeed =
        forcedSeed !== undefined
          ? forcedSeed
          : !overrideRandomSeed && seedInput.trim().length > 0
            ? Number.parseInt(seedInput.trim(), 10)
            : undefined;

      const activeViewMode = forcedViewMode ?? viewModeRef.current;
      if (forcedViewMode) {
        setViewMode(forcedViewMode);
        viewModeRef.current = forcedViewMode;
      }

      const engine = new MonstrumGameEngine(
        difficulty,
        audio,
        {
          onHudUpdate: (snapshot) => {
            if (snapshot.paperMapDeck !== null || snapshot.journalOpen) {
              exitFpPointerLock();
            }
            setHud(snapshot);
          },
          onGameOver: (stats) => {
            exitFpPointerLock();
            if (profilerRef.current.isRecording()) {
              stopProfilingSession(true, false);
            }
            setRunStats(stats);
            statusRef.current = 'GAME_OVER';
            setStatus('GAME_OVER');
          },
          onVictory: (stats) => {
            exitFpPointerLock();
            if (profilerRef.current.isRecording()) {
              stopProfilingSession(true, false);
            }
            setRunStats(stats);
            statusRef.current = 'VICTORY_CUTSCENE';
            setStatus('VICTORY_CUTSCENE');
          },
          onProfilerAction: (action, detail) => {
            profilerRef.current.recordGameAction(action, detail);
          },
        },
        Number.isFinite(parsedSeed) ? parsedSeed : undefined,
        bruteTuning,
        customTuningActive,
        activeViewMode
      );

      engine.setParticleDensity(gfx.particleDensity);
      engine.debugConfig.cameraPitchDeg = gfx.cameraPitchDeg;
      engine.debugConfig.cameraYawDeg = gfx.cameraYawDeg;
      engine.debugConfig.cameraFovDeg = gfx.cameraFovDeg;
      engine.debugConfig.enabled = openDebugAfter || debugOpenRef.current;
      engineRef.current = engine;

      const applyStartState = () => {
        setRunStats(null);
        if (openDebugAfter) {
          debugOpenRef.current = true;
          setDebugOpen(true);
        }
        statusRef.current = 'PLAYING';
        setStatus('PLAYING');
      };
      if (openDebugAfter) {
        applyStartState();
      } else {
        flushSync(applyStartState);
      }

      if (activeViewMode === 'FIRST_PERSON' && !openDebugAfter && !debugOpenRef.current) {
        tryRequestFpPointerLock();
      }
    },
    [
      bruteTuning,
      customTuningActive,
      difficulty,
      exitFpPointerLock,
      getAudio,
      muted,
      seedInput,
      tryRequestFpPointerLock,
    ]
  );

  const buildDebugTelemetry = useCallback((probes: ProbeReading[]): DebugTelemetry | null => {
    const engine = engineRef.current;
    if (!engine) return null;
    return {
      scenario: engine.debugScenario,
      viewMode: engine.viewMode,
      fpYawDeg: Math.round(((engine.player.angle * 180) / Math.PI) * 10) / 10,
      fpPitchDeg: Math.round(engine.fpPitchDeg * 10) / 10,
      fpEyeZ: Math.round(engine.fpEyeZ * 10) / 10,
      pointerLocked: engine.pointerLocked,
      playerX: engine.player.x,
      playerY: engine.player.y,
      hidingSpotId: engine.player.hidingSpotId,
      peekingSpotId: engine.player.peekingSpotId,
      peekingDoorId: engine.player.peekingDoorId,
      peekingStairId: engine.player.peekingStairId,
      flashlightOn: engine.player.flashlightOn,
      battery: engine.player.battery,
      bruteState: engine.brute.state,
      bruteGoal: engine.brain.activeGoal,
      watchedHideSpotId: engine.brute.watchedPlayerHideSpotId,
      inspectSpotId: engine.brute.currentInspectSpotId,
      inspectTimer: engine.brute.inspectTimer,
      bruteDistance: engine.getEffectiveBruteDistance(),
      raycast: { ...engine.raycastDebug },
      ceilingStats: rendererRef.current?.getCeilingStats() ?? null,
      probes,
    };
  }, []);

  const syncDebugTelemetry = useCallback(
    (probesOverride?: ProbeReading[]) => {
      const snap = buildDebugTelemetry(probesOverride ?? cachedProbesRef.current);
      setDebugTelemetry(snap);
      return snap;
    },
    [buildDebugTelemetry]
  );

  const renderImmediateFrame = useCallback(() => {
    const engine = engineRef.current;
    const renderer = rendererRef.current;
    if (!engine || !renderer || !renderer.isInitialized()) return;
    renderer.render(engine, window.innerWidth, window.innerHeight, performance.now() / 1000);
  }, []);

  const applyGraphicsToRuntime = useCallback((next: GraphicsSettings) => {
    saveGraphicsSettings(next);
    graphicsSettingsRef.current = next;
    rendererRef.current?.applyGraphicsSettings(next);
    const eng = engineRef.current;
    if (eng) {
      eng.setParticleDensity(next.particleDensity);
      eng.debugConfig.cameraPitchDeg = next.cameraPitchDeg;
      eng.debugConfig.cameraYawDeg = next.cameraYawDeg;
      eng.debugConfig.cameraFovDeg = next.cameraFovDeg;
    }
  }, []);

  const handleChangeGraphicsSettings = useCallback(
    (next: GraphicsSettings) => {
      setGraphicsSettings(next);
      applyGraphicsToRuntime(next);
      renderImmediateFrame();
    },
    [applyGraphicsToRuntime, renderImmediateFrame]
  );

  const handleResetGraphicsSettings = useCallback(() => {
    handleChangeGraphicsSettings(getDefaultGraphicsSettings());
  }, [handleChangeGraphicsSettings]);

  const refreshProbesAsync = useCallback(async (): Promise<ProbeReading[]> => {
    const engine = engineRef.current;
    const renderer = rendererRef.current;
    if (!engine || !renderer || !renderer.isInitialized() || engine.debugProbePoints.length === 0) {
      cachedProbesRef.current = [];
      return [];
    }
    if (probePromiseRef.current) {
      return probePromiseRef.current;
    }
    lastProbeTimeRef.current = performance.now();
    const pending = (async () => {
      try {
        const probes = await renderer.probePixelsAsync(engine);
        cachedProbesRef.current = probes;
        if (debugOpenRef.current) {
          setDebugTelemetry(buildDebugTelemetry(probes));
        }
        return probes;
      } catch (err) {
        console.warn('GPU pixel probe warning:', err);
        return cachedProbesRef.current;
      } finally {
        probePromiseRef.current = null;
      }
    })();
    probePromiseRef.current = pending;
    return pending;
  }, [buildDebugTelemetry]);

  const handleLoadScenario = useCallback(
    (id: DebugScenarioId) => {
      if (!engineRef.current) {
        startNewRun(false, 100000, true);
      }
      const engine = engineRef.current;
      if (!engine) return;
      if (statusRef.current !== 'PLAYING') {
        setRunStats(null);
        setStatus('PLAYING');
      }
      engine.applyDebugScenario(id);
      cachedProbesRef.current = [];
      renderImmediateFrame();
      syncDebugTelemetry([]);
      void refreshProbesAsync();
    },
    [refreshProbesAsync, renderImmediateFrame, startNewRun, syncDebugTelemetry]
  );

  const handleUpdateDebugConfig = useCallback(
    (patch: Partial<DebugOverlayConfig>) => {
      const engine = engineRef.current;
      if (!engine) return;
      if (patch.freeCamEnabled && !engine.debugConfig.freeCamEnabled) {
        if (patch.freeCamX === undefined) patch.freeCamX = engine.cameraX;
        if (patch.freeCamY === undefined) patch.freeCamY = engine.cameraY;
        if (patch.freeCamZoom === undefined) patch.freeCamZoom = engine.zoom;
      }
      Object.assign(engine.debugConfig, patch);
      engine.update(0.016, window.innerWidth, window.innerHeight);
      renderImmediateFrame();
      syncDebugTelemetry();
      void refreshProbesAsync();
    },
    [refreshProbesAsync, renderImmediateFrame, syncDebugTelemetry]
  );

  const focusDoorInDebug = useCallback(
    (idxOrId?: number | string) => {
      const engine = engineRef.current;
      if (!engine || engine.map.doors.length === 0) return null;
      const targetDeck =
        engine.debugConfig.debugDeckOverride !== 'AUTO'
          ? engine.debugConfig.debugDeckOverride
          : engine.getCurrentDeck();
      const deckDoors = engine.map.doors.filter(
        (d) => (engine.map.deckGrid[d.ty]?.[d.tx] ?? 'DECK_2') === targetDeck
      );
      let door =
        typeof idxOrId === 'string'
          ? engine.map.doors.find((d) => d.id === idxOrId)
          : typeof idxOrId === 'number'
            ? engine.map.doors[(idxOrId % engine.map.doors.length + engine.map.doors.length) % engine.map.doors.length]
            : undefined;
      if (!door) {
        const list = deckDoors.length > 0 ? deckDoors : engine.map.doors;
        doorCycleIdxRef.current = (doorCycleIdxRef.current + 1) % list.length;
        door = list[doorCycleIdxRef.current];
      }
      const ts = engine.map.tileSize;
      const x = (door.tx + 0.5) * ts;
      const y = (door.ty + 0.5) * ts;
      const deck = engine.map.deckGrid[door.ty]?.[door.tx] ?? 'DECK_2';
      handleUpdateDebugConfig({
        enabled: true,
        freeCamEnabled: true,
        freeCamX: x,
        freeCamY: y,
        freeCamZoom: Math.max(engine.debugConfig.freeCamZoom, 2.1),
        debugDeckOverride: deck,
      });
      return {
        id: door.id,
        orientation: door.orientation,
        isLocked: door.isLocked,
        isWatertight: Boolean(door.isWatertight),
        isBroken: door.isBroken,
        isOpen: door.isOpen,
        x,
        y,
        deck,
      };
    },
    [handleUpdateDebugConfig]
  );

  const focusStairInDebug = useCallback(
    (directionOrId?: 'UP' | 'DOWN' | string, index?: number) => {
      const engine = engineRef.current;
      if (!engine || engine.map.stairwells.length === 0) return null;
      let st =
        directionOrId && directionOrId !== 'UP' && directionOrId !== 'DOWN'
          ? engine.map.stairwells.find((s) => s.id === directionOrId)
          : undefined;
      if (!st) {
        const dir: 'UP' | 'DOWN' = directionOrId === 'UP' ? 'UP' : 'DOWN';
        const targetDeck =
          engine.debugConfig.debugDeckOverride !== 'AUTO'
            ? engine.debugConfig.debugDeckOverride
            : engine.getCurrentDeck();
        const sameDeck = engine.map.stairwells.filter(
          (s) => s.direction === dir && s.deck === targetDeck
        );
        const list = sameDeck.length > 0 ? sameDeck : engine.map.stairwells.filter((s) => s.direction === dir);
        if (list.length === 0) return null;
        if (typeof index === 'number') {
          st = list[(index % list.length + list.length) % list.length];
        } else {
          stairCycleIdxRef.current[dir] = (stairCycleIdxRef.current[dir] + 1) % list.length;
          st = list[stairCycleIdxRef.current[dir]];
        }
      }
      handleUpdateDebugConfig({
        enabled: true,
        freeCamEnabled: true,
        freeCamX: st.x,
        freeCamY: st.y,
        freeCamZoom: Math.max(engine.debugConfig.freeCamZoom, 2.1),
        debugDeckOverride: st.deck,
      });
      return {
        id: st.id,
        direction: st.direction,
        deck: st.deck,
        x: st.x,
        y: st.y,
      };
    },
    [handleUpdateDebugConfig]
  );

  const toggleNearestDoorInDebug = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return null;
    const refX = engine.debugConfig.freeCamEnabled ? engine.debugConfig.freeCamX : engine.player.x;
    const refY = engine.debugConfig.freeCamEnabled ? engine.debugConfig.freeCamY : engine.player.y;
    const targetDeck =
      engine.debugConfig.debugDeckOverride !== 'AUTO'
        ? engine.debugConfig.debugDeckOverride
        : engine.getCurrentDeck();
    const ts = engine.map.tileSize;
    let bestDoor = null;
    let bestD = Infinity;
    for (const d of engine.map.doors) {
      const deck = engine.map.deckGrid[d.ty]?.[d.tx] ?? 'DECK_2';
      if (deck !== targetDeck) continue;
      const dist = Math.hypot((d.tx + 0.5) * ts - refX, (d.ty + 0.5) * ts - refY);
      if (dist < bestD) {
        bestD = dist;
        bestDoor = d;
      }
    }
    if (!bestDoor) return null;
    if (bestDoor.isBroken) {
      return {
        id: bestDoor.id,
        isOpen: bestDoor.isOpen,
        openProgress: bestDoor.openProgress,
        isLocked: bestDoor.isLocked,
      };
    }
    bestDoor.isOpen = !bestDoor.isOpen;
    bestDoor.openProgress = bestDoor.isOpen ? 1 : 0;
    renderImmediateFrame();
    syncDebugTelemetry();
    return {
      id: bestDoor.id,
      isOpen: bestDoor.isOpen,
      openProgress: bestDoor.openProgress,
      isLocked: bestDoor.isLocked,
    };
  }, [renderImmediateFrame, syncDebugTelemetry]);

  const teleportRandomInDebug = useCallback(
    (deckFilter?: ShipDeck | 'ANY') => {
      const engine = engineRef.current;
      if (!engine) return null;
      const { map } = engine;
      const ts = map.tileSize;
      const effectiveFilter =
        deckFilter && deckFilter !== 'ANY'
          ? deckFilter
          : !deckFilter && engine.debugConfig.debugDeckOverride !== 'AUTO'
            ? engine.debugConfig.debugDeckOverride
            : null;
      const yMin = effectiveFilter ? map.deckBounds[effectiveFilter].y1 : 0;
      const yMax = effectiveFilter ? map.deckBounds[effectiveFilter].y2 : map.height - 1;
      const occupiedTiles = new Set<number>();
      for (const h of map.hidingSpots) occupiedTiles.add(h.ty * map.width + h.tx);
      for (const c of map.containers) occupiedTiles.add(c.ty * map.width + c.tx);
      for (const s of map.stairwells) occupiedTiles.add(s.ty * map.width + s.tx);
      for (const f of map.fuseSockets) occupiedTiles.add(f.ty * map.width + f.tx);
      for (const pr of map.props) {
        if (!pr.blocking) continue;
        for (let dy = 0; dy < pr.th; dy++) {
          for (let dx = 0; dx < pr.tw; dx++) {
            occupiedTiles.add((pr.ty + dy) * map.width + (pr.tx + dx));
          }
        }
      }
      const candidates: Array<{ tx: number; ty: number }> = [];
      for (let ty = yMin; ty <= yMax; ty++) {
        for (let tx = 0; tx < map.width; tx++) {
          const t = map.tiles[ty][tx];
          if (!isTileWalkable(t)) continue;
          const idx = ty * map.width + tx;
          if (engine.doorsByTile.has(idx) || occupiedTiles.has(idx)) continue;
          candidates.push({ tx, ty });
        }
      }
      if (candidates.length === 0) return null;
      const pick = candidates[Math.floor(Math.random() * candidates.length)];
      const wx = (pick.tx + 0.5) * ts;
      const wy = (pick.ty + 0.5) * ts;

      // Pick the direction with the longest walkable sightline so camera doesn't face directly into an adjacent wall
      let bestYawDeg = 0;
      let bestClear = -1;
      for (let a = 0; a < 360; a += 30) {
        const rad = (a * Math.PI) / 180;
        let clear = 0;
        for (let step = 1; step <= 8; step++) {
          const sx = Math.floor((wx + Math.cos(rad) * step * ts * 0.7) / ts);
          const sy = Math.floor((wy + Math.sin(rad) * step * ts * 0.7) / ts);
          const st = map.tiles[sy]?.[sx] ?? 'VOID';
          if (!isTileWalkable(st)) break;
          clear = step;
        }
        if (clear > bestClear) {
          bestClear = clear;
          bestYawDeg = a;
        }
      }

      engine.player.hidingSpotId = null;
      engine.player.peekingSpotId = null;
      engine.player.peekingDoorId = null;
      engine.player.peekingStairId = null;
      engine.player.climbingStairId = null;
      engine.player.x = wx;
      engine.player.y = wy;
      engine.cameraX = wx;
      engine.cameraY = wy;
      engine.player.angle = (bestYawDeg * Math.PI) / 180;
      engine.fpPitchDeg = -3;
      if (engine.debugConfig.freeCamEnabled) {
        engine.debugConfig.freeCamX = wx;
        engine.debugConfig.freeCamY = wy;
      }

      const renderer = rendererRef.current;
      if (renderer?.isInitialized()) {
        const isFpLive =
          engine.viewMode === 'FIRST_PERSON' &&
          !(engine.debugConfig.enabled && engine.debugConfig.freeCamEnabled);
        renderer.updatePointerHover(
          engine,
          isFpLive ? window.innerWidth * 0.5 : engine.mouseScreenX,
          isFpLive ? window.innerHeight * 0.5 : engine.mouseScreenY,
          window.innerWidth,
          window.innerHeight
        );
      }
      renderImmediateFrame();
      syncDebugTelemetry();
      return {
        deck: map.deckGrid[pick.ty]?.[pick.tx] ?? 'DECK_2',
        room: map.roomGrid[pick.ty]?.[pick.tx] ?? 'Unknown',
        tileType: map.tiles[pick.ty][pick.tx],
        x: wx,
        y: wy,
        yawDeg: bestYawDeg,
      };
    },
    [renderImmediateFrame, syncDebugTelemetry]
  );

  const handleStepDebugFrame = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const prevFreeze = engine.debugConfig.freezeAi;
    engine.debugConfig.freezeAi = false;
    engine.update(0.05, window.innerWidth, window.innerHeight);
    engine.debugConfig.freezeAi = prevFreeze;
    renderImmediateFrame();
    syncDebugTelemetry();
    void refreshProbesAsync();
  }, [refreshProbesAsync, renderImmediateFrame, syncDebugTelemetry]);

  const handleCaptureScreenshot = useCallback(async () => {
    renderImmediateFrame();
    const renderer = rendererRef.current;
    if (!renderer || !renderer.isInitialized()) return null;
    try {
      const url = await renderer.capturePngDataUrlAsync();
      if (!url) return null;
      setLastCaptureUrl(url);
      const a = document.createElement('a');
      a.href = url;
      a.download = `monstrum_debug_${engineRef.current?.debugScenario ?? 'live'}_${Date.now()}.png`;
      a.click();
      syncDebugTelemetry();
      return url;
    } catch (err) {
      console.warn('Screenshot capture warning:', err);
      return null;
    }
  }, [renderImmediateFrame, syncDebugTelemetry]);

  const returnToTitle = useCallback(() => {
    exitFpPointerLock();
    profilerRef.current.dispose();
    setProfilerRecording(false);
    setProfilerModalOpen(false);
    try {
      audioRef.current?.dispose();
    } catch (err) {
      console.warn('Audio dispose warning:', err);
    }
    audioRef.current = null;

    try {
      rendererRef.current?.dispose();
    } catch (err) {
      console.warn('Renderer dispose warning:', err);
    }
    rendererRef.current = null;
    activeCanvasRef.current = null;

    engineRef.current = null;
    cachedProbesRef.current = [];
    setHud(null);
    setDebugOpen(false);
    setDebugTelemetry(null);
    statusRef.current = 'TITLE_MENU';
    setStatus('TITLE_MENU');
  }, [exitFpPointerLock]);

  // Ensure initial telemetry populates immediately whenever DebugPanel is toggled open
  useEffect(() => {
    if (debugOpen && status !== 'TITLE_MENU') {
      syncDebugTelemetry();
      void refreshProbesAsync();
    }
  }, [debugOpen, refreshProbesAsync, status, syncDebugTelemetry]);

  // Main Three.js WebGPU / WebGL2 animation loop
  useEffect(() => {
    if (status === 'TITLE_MENU') return;

    const canvas = canvasRef.current;
    if (!canvas) return;

    let cancelled = false;
    let rafId = 0;
    let lastTime = performance.now();

    if (!rendererRef.current || activeCanvasRef.current !== canvas) {
      rendererRef.current?.dispose();
      rendererRef.current = new GameRenderer();
      activeCanvasRef.current = canvas;
    }
    const activeRenderer = rendererRef.current;
    activeRenderer.applyGraphicsSettings(graphicsSettingsRef.current);

    if (!activeRenderer.isInitialized()) {
      void activeRenderer
        .init(canvas)
        .then(() => {
          if (cancelled || activeRenderer !== rendererRef.current) return;
          activeRenderer.applyGraphicsSettings(graphicsSettingsRef.current);
          const eng = engineRef.current;
          if (eng) {
            activeRenderer.render(eng, window.innerWidth, window.innerHeight, performance.now() / 1000);
            if (debugOpenRef.current) {
              syncDebugTelemetry();
              void refreshProbesAsync();
            }
          }
        })
        .catch((err) => {
          console.error('Failed to initialize Three.js WebGPU/WebGL2 renderer:', err);
        });
    }

    const syncCanvasCssSize = () => {
      const target = canvasRef.current;
      if (!target) return;
      target.style.width = `${window.innerWidth}px`;
      target.style.height = `${window.innerHeight}px`;
    };

    syncCanvasCssSize();
    window.addEventListener('resize', syncCanvasCssSize);

    const isSoftwareGl = (() => {
      try {
        const probe = document.createElement('canvas');
        const gl = probe.getContext('webgl2') || probe.getContext('webgl');
        if (!gl) return false;
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        const r = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
        return /SwiftShader|llvmpipe|Software Rasterizer/i.test(r);
      } catch {
        return false;
      }
    })();

    let timerId = 0;
    let prevFrameEndPerf = 0;
    const afterDraw = (fn: () => void) => {
      const gl = canvas.getContext('webgl2') as WebGL2RenderingContext | null;
      const sync = gl ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      if (gl && sync) gl.flush();
      const poll = () => {
        if (cancelled) return;
        if (gl && sync) {
          const st = gl.getSyncParameter(sync, gl.SYNC_STATUS);
          if (st === gl.UNSIGNALED) {
            timerId = window.setTimeout(poll, 5);
            return;
          }
          gl.deleteSync(sync);
        }
        timerId = window.setTimeout(() => {
          if (!cancelled) rafId = requestAnimationFrame(fn);
        }, 80);
      };
      timerId = window.setTimeout(poll, 5);
    };

    const frame = (now: number) => {
      if (cancelled) return;
      const fpsCap = graphicsSettingsRef.current.fpsCap;
      if (
        !isSoftwareGl &&
        fpsCap > 0 &&
        lastRenderedFrameTimeRef.current > 0 &&
        now - lastRenderedFrameTimeRef.current < 1000 / fpsCap - 0.5
      ) {
        rafId = requestAnimationFrame(frame);
        return;
      }
      lastRenderedFrameTimeRef.current = now;

      const dt = (now - lastTime) / 1000;
      lastTime = now;

      const engine = engineRef.current;
      const renderer = rendererRef.current;
      const prof = profilerRef.current;
      const recording = prof.isRecording();
      const frameCpuStart = recording ? performance.now() : 0;
      let inputHoverMs = 0;
      let engineUpdateMs = 0;
      let debugUiMs = 0;

      if (engine && renderer) {
        const w = window.innerWidth;
        const h = window.innerHeight;
        if (statusRef.current === 'PLAYING') {
          const isFpLive =
            engine.viewMode === 'FIRST_PERSON' &&
            !(engine.debugConfig.enabled && engine.debugConfig.freeCamEnabled);
          if (!isFpLive && engine.mouseMoved && renderer.isInitialized()) {
            const tGroundStart = recording ? performance.now() : 0;
            if (
              renderer.screenToWorldGround(
                engine.mouseScreenX,
                engine.mouseScreenY,
                w,
                h,
                groundScratchRef.current,
                16
              )
            ) {
              engine.setWorldMouse(groundScratchRef.current.x, groundScratchRef.current.y);
            } else {
              engine.clearWorldMouse();
            }
            if (recording) inputHoverMs += performance.now() - tGroundStart;
          }
          const tEngStart = recording ? performance.now() : 0;
          engine.update(dt, w, h);
          if (recording) engineUpdateMs = performance.now() - tEngStart;
        }

        if (renderer.isInitialized()) {
          if (statusRef.current === 'PLAYING') {
            const isFpLive =
              engine.viewMode === 'FIRST_PERSON' &&
              !(engine.debugConfig.enabled && engine.debugConfig.freeCamEnabled);
            const tHoverStart = recording ? performance.now() : 0;
            renderer.updatePointerHover(
              engine,
              isFpLive ? w * 0.5 : engine.mouseScreenX,
              isFpLive ? h * 0.5 : engine.mouseScreenY,
              w,
              h
            );
            if (recording) inputHoverMs += performance.now() - tHoverStart;
          }
          renderer.render(engine, w, h, now / 1000);
          if (debugOpenRef.current) {
            const tDbgStart = recording ? performance.now() : 0;
            if (now - lastTelemetryTimeRef.current >= 100) {
              lastTelemetryTimeRef.current = now;
              syncDebugTelemetry();
            }
            if (engine.debugConfig.showBlackProbes && now - lastProbeTimeRef.current >= 500) {
              void refreshProbesAsync();
            }
            if (recording) debugUiMs = performance.now() - tDbgStart;
          }
        }

        const frameEndPerf = performance.now();
        const frameWallMs =
          prevFrameEndPerf > 0
            ? Math.max(frameEndPerf - frameCpuStart, frameEndPerf - prevFrameEndPerf)
            : Math.max(16.67, frameEndPerf - frameCpuStart);
        prevFrameEndPerf = frameEndPerf;

        if (recording && statusRef.current === 'PLAYING') {
          const rp = renderer.lastFrameProfile;
          const diag = renderer.getProfilerDiagnostics();
          prof.updateEnvironmentSize(w, h, diag.targetPixelW, diag.targetPixelH);
          prof.recordFrame(
            frameEndPerf,
            {
              frameWallMs,
              totalCpuMs: frameEndPerf - frameCpuStart,
              inputHoverMs,
              engineUpdateMs,
              engineAiMs: engine.lastAiTimeMs,
              engineHudEmitMs: engine.lastHudEmitTimeMs,
              hudEmitCount: engine.lastHudEmitCount,
              renderSetupMs: rp.setupMs,
              renderPopulateMs: rp.populateMs,
              renderWorldPassMs: rp.worldPassMs,
              renderPostBlitMs: rp.postBlitMs,
              debugUiMs,
              lightCount: rp.lightCount,
              particlesCount: engine.particles.length,
              heapMb: readJsHeapMb(),
            },
            {
              deck: engine.getCurrentDeck(),
              room: engine.getCurrentRoom(),
              viewMode: engine.viewMode,
              flashlightOn: engine.player.flashlightOn,
              pointerLocked: engine.pointerLocked,
              isMoving: engine.player.isMoving,
              isSprinting: engine.player.sprinting,
              isCrouching: engine.player.crouching,
              isHiding: engine.player.hidingSpotId !== null,
              isPeeking:
                engine.player.peekingDoorId !== null ||
                engine.player.peekingSpotId !== null ||
                engine.player.peekingStairId !== null,
              bruteState: engine.brute.state,
              bruteDistance: engine.getEffectiveBruteDistance(),
            }
          );

          if (prof.shouldAutoStop(frameEndPerf)) {
            stopProfilingSession(false, true);
          } else if (frameEndPerf - lastProfilerUiTickRef.current >= 500) {
            lastProfilerUiTickRef.current = frameEndPerf;
            const prog = prof.getProgress();
            setProfilerRemainingSec(Math.ceil(prog.remainingMs / 1000));
          }
        }
      } else {
        prevFrameEndPerf = performance.now();
      }

      if (isSoftwareGl) {
        afterDraw(() => {
          if (!cancelled) frame(performance.now());
        });
      } else {
        rafId = requestAnimationFrame(frame);
      }
    };

    rafId = requestAnimationFrame(frame);

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
      window.removeEventListener('resize', syncCanvasCssSize);
    };
  }, [refreshProbesAsync, status, stopProfilingSession, syncDebugTelemetry]);

  // Auto-boot into deterministic debug mode when ?debug=1 is present
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('debug') === '1' && statusRef.current === 'TITLE_MENU') {
      const v = (params.get('view') ?? '').toLowerCase();
      const forcedMode: GameViewMode | undefined =
        v === 'fp' || v === 'first_person' || params.get('fp') === '1'
          ? 'FIRST_PERSON'
          : undefined;
      startNewRun(false, 100000, true, forcedMode);
    }
  }, [startNewRun]);

  // Expose live debug bridge on window for automated headless verification & screenshots
  useEffect(() => {
    window.__monstrumDebug = {
      loadScenario: (id) => handleLoadScenario(id),
      setOverlays: (patch) => handleUpdateDebugConfig(patch),
      setEscapeState: (patch) => {
        const engine = engineRef.current;
        if (!engine) return;
        Object.assign(engine.escape, patch);
        engine.emitHud();
        renderImmediateFrame();
        syncDebugTelemetry();
      },
      step: (dtSec = 0.05) => {
        const engine = engineRef.current;
        if (!engine) return;
        engine.update(dtSec, window.innerWidth, window.innerHeight);
        renderImmediateFrame();
        syncDebugTelemetry();
      },
      tryInteract: () => {
        const engine = engineRef.current;
        const renderer = rendererRef.current;
        if (!engine) return;
        if (renderer?.isInitialized()) {
          const isFpLive =
            engine.viewMode === 'FIRST_PERSON' &&
            !(engine.debugConfig.enabled && engine.debugConfig.freeCamEnabled);
          renderer.updatePointerHover(
            engine,
            isFpLive ? window.innerWidth * 0.5 : engine.mouseScreenX,
            isFpLive ? window.innerHeight * 0.5 : engine.mouseScreenY,
            window.innerWidth,
            window.innerHeight
          );
        }
        engine.tryInteract();
        engine.update(0.016, window.innerWidth, window.innerHeight);
        renderImmediateFrame();
        syncDebugTelemetry();
      },
      holdInteract: (holding: boolean) => {
        const engine = engineRef.current;
        if (!engine) return;
        engine.holdingInteract = holding;
      },
      toggleFlashlight: () => {
        const engine = engineRef.current;
        if (!engine) return;
        engine.toggleFlashlight();
        renderImmediateFrame();
        syncDebugTelemetry();
      },
      toggleJournal: () => {
        const engine = engineRef.current;
        if (!engine) return;
        engine.toggleJournal();
        renderImmediateFrame();
        syncDebugTelemetry();
      },
      dropSelectedItem: () => {
        const engine = engineRef.current;
        if (!engine) return;
        engine.dropSelectedItem();
        renderImmediateFrame();
        syncDebugTelemetry();
      },
      selectSlot: (idx: number) => {
        const engine = engineRef.current;
        if (!engine) return;
        engine.selectSlot(idx);
        renderImmediateFrame();
      },
      useSelectedItem: () => {
        const engine = engineRef.current;
        if (!engine) return;
        engine.useSelectedItem();
        renderImmediateFrame();
        syncDebugTelemetry();
      },
      getEscapeInfo: () => {
        const engine = engineRef.current;
        if (!engine) return null;
        const h = engine.map.heliPos;
        const b = engine.map.lifeboatPos;
        const s = engine.map.submarinePos;
        return {
          heliPos: { tx: h.tx, ty: h.ty, x: h.x, y: h.y },
          lifeboatPos: { tx: b.tx, ty: b.ty, x: b.x, y: b.y },
          submarinePos: { ...s },
          tileDist: Math.hypot(h.tx - b.tx, h.ty - b.ty),
          inventory: [...engine.player.inventory],
          maxInventorySlots: engine.player.maxInventorySlots,
          hasBackpack: engine.player.hasBackpack,
          journalOpen: engine.journalOpen,
          openPaperMapDeck: engine.player.openPaperMapDeck,
          worldPickupsCount: engine.worldPickups.length,
          heliParts: [...engine.escape.heliParts],
          lifeboatParts: [...engine.escape.lifeboatParts],
          submarineParts: [...engine.escape.submarineParts],
          heliState: engine.escape.heliState,
          lifeboatState: engine.escape.lifeboatState,
          submarineState: engine.escape.submarineState,
          heliChainsRemaining: engine.escape.heliChainsRemaining,
          poweredDecks: { ...engine.poweredDecks },
          fuseSockets: engine.map.fuseSockets.map((f) => ({
            id: f.id,
            deck: f.deck,
            x: f.x,
            y: f.y,
            hasFuse: f.hasFuse,
          })),
        };
      },
      getRuntimeDetails: () => {
        const engine = engineRef.current;
        if (!engine) return null;
        const ts = engine.map.tileSize;
        let nearestDoor: {
          id: string;
          x: number;
          y: number;
          orientation: 'H' | 'V';
          isOpen: boolean;
          openProgress: number;
        } | null = null;
        let bestD = Infinity;
        for (const door of engine.map.doors) {
          if (door.isBroken || door.isLocked) continue;
          const dx = (door.tx + 0.5) * ts;
          const dy = (door.ty + 0.5) * ts;
          const dist = Math.hypot(dx - engine.player.x, dy - engine.player.y);
          if (dist < bestD) {
            bestD = dist;
            nearestDoor = {
              id: door.id,
              x: dx,
              y: dy,
              orientation: door.orientation,
              isOpen: door.isOpen,
              openProgress: door.openProgress,
            };
          }
        }
        return {
          bruteTuning: {
            ...(engine.bruteTuning ?? buildBruteTuningFromDifficulty(engine.difficulty)),
          },
          customBruteTuning: engine.customBruteTuning,
          difficulty: { ...engine.difficulty },
          effectiveZoom: engine.getEffectiveZoom(window.innerWidth, window.innerHeight),
          baseZoom: engine.zoom,
          bloodStreakCount: engine.map.bloodStreaks.length,
          steamPipesCount: engine.map.steamPipes.length,
          paperMapsCount: engine.map.paperMaps.length,
          playerX: engine.player.x,
          playerY: engine.player.y,
          steamStaggerTimer: engine.player.steamStaggerTimer,
          peekingStairId: engine.player.peekingStairId,
          bruteState: engine.brute.state,
          brutePos: { x: engine.brute.x, y: engine.brute.y },
          brutePathLength: engine.brute.path.length,
          investigateTarget: engine.brute.investigateTarget
            ? {
                x: engine.brute.investigateTarget.x,
                y: engine.brute.investigateTarget.y,
              }
            : null,
          observedEscape: {
            heliRepairs: engine.brain.observedHeliRepairs,
            heliActive: engine.brain.observedHeliActive,
            lifeboatRepairs: engine.brain.observedLifeboatRepairs,
            lifeboatActive: engine.brain.observedLifeboatActive,
            subRepairs: engine.brain.observedSubRepairs,
            subActive: engine.brain.observedSubActive,
          },
          activeNoiseRipples: engine.ripples.map((r) => ({
            x: r.x,
            y: r.y,
            maxRadius: r.maxRadius,
          })),
          maxAcousticRadius: engine.maxEmittedAcousticRadius,
          lockedOnlyRoomIds: [...engine.map.lockedOnlyRoomIds],
          poweredDecks: { ...engine.poweredDecks },
          bruteKnownFuseDecks: Array.from(engine.brain.knownFuseDecks),
          bruteFiddleSwitchId: engine.brute.fiddleSwitchId,
          nearestDoor,
        };
      },
      setBrutePose: (x: number, y: number, angle?: number) => {
        const engine = engineRef.current;
        if (!engine) return;
        engine.brute.x = x;
        engine.brute.y = y;
        if (angle !== undefined) engine.brute.angle = angle;
        engine.brute.path = [];
        engine.brute.pathRecalcTimer = 0;
        renderImmediateFrame();
        syncDebugTelemetry();
      },
      setPlayerPose: (x: number, y: number) => {
        const engine = engineRef.current;
        if (!engine) return;
        engine.player.x = x;
        engine.player.y = y;
        engine.cameraX = x;
        engine.cameraY = y;
        const renderer = rendererRef.current;
        if (renderer?.isInitialized()) {
          const isFpLive =
            engine.viewMode === 'FIRST_PERSON' &&
            !(engine.debugConfig.enabled && engine.debugConfig.freeCamEnabled);
          renderer.updatePointerHover(
            engine,
            isFpLive ? window.innerWidth * 0.5 : engine.mouseScreenX,
            isFpLive ? window.innerHeight * 0.5 : engine.mouseScreenY,
            window.innerWidth,
            window.innerHeight
          );
        }
        renderImmediateFrame();
        syncDebugTelemetry();
      },
      testPositionInNearestDoor: (offsetFromCenterPx = 6) => {
        const engine = engineRef.current;
        if (!engine) return null;
        const ts = engine.map.tileSize;
        let bestDoor = null;
        let bestD = Infinity;
        for (const door of engine.map.doors) {
          if (door.isBroken || door.isLocked) continue;
          const dx = (door.tx + 0.5) * ts;
          const dy = (door.ty + 0.5) * ts;
          const dist = Math.hypot(dx - engine.player.x, dy - engine.player.y);
          if (dist < bestD) {
            bestD = dist;
            bestDoor = door;
          }
        }
        if (!bestDoor) return null;
        const cx = (bestDoor.tx + 0.5) * ts;
        const cy = (bestDoor.ty + 0.5) * ts;
        bestDoor.isOpen = true;
        bestDoor.openProgress = 1;
        if (bestDoor.orientation === 'H') {
          engine.player.x = cx;
          engine.player.y = cy + offsetFromCenterPx;
        } else {
          engine.player.x = cx + offsetFromCenterPx;
          engine.player.y = cy;
        }
        engine.player.hidingSpotId = null;
        renderImmediateFrame();
        return {
          doorId: bestDoor.id,
          orientation: bestDoor.orientation,
          doorCenterX: cx,
          doorCenterY: cy,
          playerX: engine.player.x,
          playerY: engine.player.y,
        };
      },
      focusDoor: (idxOrId) => focusDoorInDebug(idxOrId),
      focusStair: (directionOrId, index) => focusStairInDebug(directionOrId, index),
      toggleNearestDoor: () => toggleNearestDoorInDebug(),
      getStructureSummary: () => {
        const engine = engineRef.current;
        if (!engine) return null;
        const ts = engine.map.tileSize;
        let normal = 0;
        let locked = 0;
        let watertight = 0;
        let broken = 0;
        const doors = engine.map.doors.map((d) => {
          if (d.isBroken) broken++;
          else if (d.isLocked) locked++;
          else if (d.isWatertight) watertight++;
          else normal++;
          return {
            id: d.id,
            deck: engine.map.deckGrid[d.ty]?.[d.tx] ?? 'DECK_2',
            orientation: d.orientation,
            isLocked: d.isLocked,
            isWatertight: Boolean(d.isWatertight),
            isBroken: d.isBroken,
            isOpen: d.isOpen,
            x: (d.tx + 0.5) * ts,
            y: (d.ty + 0.5) * ts,
          };
        });
        return {
          doorsTotal: doors.length,
          doorsByKind: { normal, locked, watertight, broken },
          stairwellsTotal: engine.map.stairwells.length,
          doors,
          stairwells: engine.map.stairwells.map((s) => ({
            id: s.id,
            deck: s.deck,
            direction: s.direction,
            x: s.x,
            y: s.y,
          })),
        };
      },
      getTelemetry: () => syncDebugTelemetry(),
      getStatus: () => statusRef.current,
      getRendererBackend: () => rendererRef.current?.getBackendLabel() ?? 'Uninitialized',
      setGraphicsSettings: (patch) => {
        const next = { ...graphicsSettingsRef.current, ...patch };
        handleChangeGraphicsSettings(next);
      },
      getGraphicsInfo: () => ({
        settings: { ...graphicsSettingsRef.current },
        display: rendererRef.current?.getDisplayTelemetry() ?? null,
      }),
      getContainersState: () => {
        const engine = engineRef.current;
        if (!engine) return null;
        return {
          cursorTarget: engine.cursorTarget ? { ...engine.cursorTarget } : null,
          containers: engine.map.containers.map((c) => ({
            id: c.id,
            type: c.type,
            deck: engine.map.deckGrid[c.ty]?.[c.tx] ?? 'DECK_2',
            x: c.x,
            y: c.y,
            isOpen: c.isOpen,
            openProgress: c.openProgress,
            searched: c.searched,
            item: c.item,
          })),
        };
      },
      aimAtContainer: (containerId: string, targetPart: 'CONTAINER' | 'CONTAINER_ITEM' = 'CONTAINER') => {
        const engine = engineRef.current;
        const renderer = rendererRef.current;
        if (!engine || !renderer || !renderer.isInitialized()) return null;
        renderImmediateFrame();
        const pt = renderer.getContainerScreenPoint(
          containerId,
          targetPart,
          window.innerWidth,
          window.innerHeight
        );
        if (!pt) return null;
        if (engine.viewMode !== 'FIRST_PERSON' || engine.debugConfig.freeCamEnabled) {
          engine.mouseScreenX = pt.x;
          engine.mouseScreenY = pt.y;
          engine.mouseMoved = true;
          if (
            renderer.screenToWorldGround(
              pt.x,
              pt.y,
              window.innerWidth,
              window.innerHeight,
              groundScratchRef.current,
              16
            )
          ) {
            engine.setWorldMouse(groundScratchRef.current.x, groundScratchRef.current.y);
          }
        }
        renderer.updatePointerHover(
          engine,
          engine.viewMode === 'FIRST_PERSON' && !engine.debugConfig.freeCamEnabled
            ? window.innerWidth * 0.5
            : pt.x,
          engine.viewMode === 'FIRST_PERSON' && !engine.debugConfig.freeCamEnabled
            ? window.innerHeight * 0.5
            : pt.y,
          window.innerWidth,
          window.innerHeight
        );
        renderImmediateFrame();
        return {
          screenX: pt.x,
          screenY: pt.y,
          cursorTarget: engine.cursorTarget ? { ...engine.cursorTarget } : null,
        };
      },
      startWithViewMode: (mode: GameViewMode, seed = 100000) => {
        startNewRun(false, seed, debugOpenRef.current, mode);
      },
      getViewMode: () => engineRef.current?.viewMode ?? null,
      setFirstPersonPose: (x: number, y: number, yawDeg: number, pitchDeg = 0) => {
        const engine = engineRef.current;
        if (!engine) return;
        engine.player.x = x;
        engine.player.y = y;
        engine.cameraX = x;
        engine.cameraY = y;
        let rad = (yawDeg * Math.PI) / 180;
        while (rad > Math.PI) rad -= Math.PI * 2;
        while (rad < -Math.PI) rad += Math.PI * 2;
        engine.player.angle = rad;
        engine.fpPitchDeg = Math.max(-75, Math.min(75, pitchDeg));
        renderImmediateFrame();
        const renderer = rendererRef.current;
        if (renderer?.isInitialized()) {
          renderer.updatePointerHover(
            engine,
            window.innerWidth * 0.5,
            window.innerHeight * 0.5,
            window.innerWidth,
            window.innerHeight
          );
        }
        renderImmediateFrame();
        syncDebugTelemetry();
      },
      getRaycastDebugState: () => {
        const engine = engineRef.current;
        if (!engine) return null;
        return {
          target: engine.raycastTarget ? { ...engine.raycastTarget } : null,
          debug: { ...engine.raycastDebug },
        };
      },
      getCeilingStats: () => rendererRef.current?.getCeilingStats() ?? null,
      aimAtInteractable: (
        kind: RaycastTargetKind,
        targetId: string,
        subTarget?: RaycastInteractTarget['subTarget']
      ) => {
        const engine = engineRef.current;
        const renderer = rendererRef.current;
        if (!engine || !renderer || !renderer.isInitialized()) return null;
        renderImmediateFrame();
        let screenPt = renderer.getInteractableScreenPoint(
          kind,
          targetId,
          subTarget,
          window.innerWidth,
          window.innerHeight,
          engine
        );
        if (
          engine.viewMode === 'FIRST_PERSON' &&
          !engine.debugConfig.freeCamEnabled
        ) {
          // Orient player yaw toward target world XY if known so it sits near center reticle
          let wx: number | null = null;
          let wy: number | null = null;
          if (kind === 'DOOR') {
            const d = engine.map.doors.find((item) => item.id === targetId);
            if (d) {
              wx = (d.tx + 0.5) * engine.map.tileSize;
              wy = (d.ty + 0.5) * engine.map.tileSize;
            }
          } else if (kind === 'STAIRWELL') {
            const st = engine.map.stairwells.find((s) => s.id === targetId);
            if (st) {
              wx = st.x;
              wy = st.y;
            }
          } else if (
            kind === 'CONTAINER' ||
            kind === 'CONTAINER_ITEM'
          ) {
            const c = engine.map.containers.find((item) => item.id === targetId);
            if (c) {
              wx = c.x;
              wy = c.y;
            }
          } else if (kind === 'HIDING') {
            const h = engine.map.hidingSpots.find((item) => item.id === targetId);
            if (h) {
              wx = h.x;
              wy = h.y;
            }
          } else if (kind === 'PAPER_MAP') {
            const pm = engine.map.paperMaps.find((item) => item.id === targetId);
            if (pm) {
              wx = pm.x;
              wy = pm.y;
            }
          } else if (kind === 'FUSE_SOCKET') {
            const fs = engine.map.fuseSockets.find((item) => item.id === targetId);
            if (fs) {
              wx = fs.x;
              wy = fs.y;
            }
          } else if (kind === 'LIGHT_SWITCH') {
            const ls = engine.map.lightSwitches.find((item) => item.id === targetId);
            if (ls) {
              wx = (ls.tx + 0.5) * engine.map.tileSize;
              wy = (ls.ty + 0.5) * engine.map.tileSize;
            }
          } else if (kind === 'PICKUP') {
            const pk = engine.worldPickups.find((item) => String(item.id) === targetId);
            if (pk) {
              wx = pk.x;
              wy = pk.y;
            }
          } else if (kind === 'ESCAPE_HELI') {
            wx = engine.map.heliPos.x;
            wy = engine.map.heliPos.y;
          } else if (kind === 'ESCAPE_LIFEBOAT') {
            wx = engine.map.lifeboatPos.x;
            wy = engine.map.lifeboatPos.y;
          } else if (kind === 'ESCAPE_SUBMARINE') {
            wx =
              subTarget === 'LEVER'
                ? engine.map.submarinePos.leverX
                : engine.map.submarinePos.x;
            wy =
              subTarget === 'LEVER'
                ? engine.map.submarinePos.leverY
                : engine.map.submarinePos.y;
          }
          if (wx !== null && wy !== null) {
            engine.player.angle = Math.atan2(wy - engine.player.y, wx - engine.player.x);
            engine.fpPitchDeg = kind === 'PICKUP' || kind === 'STAIRWELL' ? -22 : -4;
            renderImmediateFrame();
            screenPt = renderer.getInteractableScreenPoint(
              kind,
              targetId,
              subTarget,
              window.innerWidth,
              window.innerHeight,
              engine
            );
          }
        }
        const sx =
          engine.viewMode === 'FIRST_PERSON' && !engine.debugConfig.freeCamEnabled
            ? window.innerWidth * 0.5
            : (screenPt?.x ?? window.innerWidth * 0.5);
        const sy =
          engine.viewMode === 'FIRST_PERSON' && !engine.debugConfig.freeCamEnabled
            ? window.innerHeight * 0.5
            : (screenPt?.y ?? window.innerHeight * 0.5);
        if (engine.viewMode !== 'FIRST_PERSON' || engine.debugConfig.freeCamEnabled) {
          engine.mouseScreenX = sx;
          engine.mouseScreenY = sy;
          engine.mouseMoved = true;
        }
        renderer.updatePointerHover(engine, sx, sy, window.innerWidth, window.innerHeight);
        renderImmediateFrame();
        syncDebugTelemetry();
        return {
          screenX: sx,
          screenY: sy,
          raycastTarget: engine.raycastTarget ? { ...engine.raycastTarget } : null,
          raycastDebug: { ...engine.raycastDebug },
        };
      },
      probePixels: () => {
        renderImmediateFrame();
        void refreshProbesAsync();
        return cachedProbesRef.current;
      },
      probePixelsAsync: async () => {
        renderImmediateFrame();
        return await refreshProbesAsync();
      },
      captureCanvasDataUrl: () => {
        renderImmediateFrame();
        return canvasRef.current?.toDataURL('image/png') ?? null;
      },
      captureCanvasDataUrlAsync: async () => {
        renderImmediateFrame();
        return (await rendererRef.current?.capturePngDataUrlAsync()) ?? null;
      },
      teleportRandomSpot: (deckFilter?: ShipDeck | 'ANY') => teleportRandomInDebug(deckFilter),
      startProfiling: (durationMs?: number) => startProfilingSession(durationMs),
      stopProfiling: () => stopProfilingSession(true, true),
      getProfilerReport: () => profilerRef.current.getLastReport(),
      getProfilerFormatted: () => {
        const rep = profilerRef.current.getLastReport();
        return rep ? formatProfilerReportForCopy(rep) : null;
      },
    };
    return () => {
      delete window.__monstrumDebug;
    };
  }, [
    focusDoorInDebug,
    focusStairInDebug,
    handleChangeGraphicsSettings,
    handleLoadScenario,
    handleUpdateDebugConfig,
    refreshProbesAsync,
    renderImmediateFrame,
    startNewRun,
    startProfilingSession,
    stopProfilingSession,
    syncDebugTelemetry,
    teleportRandomInDebug,
    toggleNearestDoorInDebug,
  ]);

  // Pointer lock lifecycle for First-Person FPS look + clean Esc pause
  useEffect(() => {
    const onPointerLockChange = () => {
      const locked =
        canvasRef.current !== null && document.pointerLockElement === canvasRef.current;
      const engine = engineRef.current;
      if (locked) {
        intentionalUnlockRef.current = false;
        fpDragLookRef.current.active = false;
      }
      if (engine) {
        engine.setPointerLocked(locked);
        profilerRef.current.recordInputEvent('POINTER_LOCK', locked ? 'LOCKED' : 'UNLOCKED');
        if (!locked) {
          engine.holdingInteract = false;
          fpDragLookRef.current.active = false;
        }
      }
      if (!locked) {
        const wasIntentional = intentionalUnlockRef.current;
        intentionalUnlockRef.current = false;
        const isFpLive =
          engine !== null &&
          engine.viewMode === 'FIRST_PERSON' &&
          !(engine.debugConfig.enabled && engine.debugConfig.freeCamEnabled);
        if (
          !wasIntentional &&
          isFpLive &&
          statusRef.current === 'PLAYING' &&
          !debugOpenRef.current &&
          !profilerModalOpenRef.current &&
          !engine.journalOpen &&
          engine.player.openPaperMapDeck === null &&
          !engine.isEnded()
        ) {
          engine.keys.clear();
          justPausedByLockReleaseAtRef.current = performance.now();
          statusRef.current = 'PAUSED';
          setStatus('PAUSED');
        }
      }
    };
    document.addEventListener('pointerlockchange', onPointerLockChange);
    return () => {
      document.removeEventListener('pointerlockchange', onPointerLockChange);
    };
  }, []);

  useEffect(() => {
    const shouldReleaseLock =
      status !== 'PLAYING' ||
      debugOpen ||
      profilerModalOpen ||
      Boolean(hud?.journalOpen) ||
      hud?.paperMapDeck !== null;
    if (shouldReleaseLock) {
      exitFpPointerLock();
    }
  }, [status, debugOpen, profilerModalOpen, hud?.journalOpen, hud?.paperMapDeck, exitFpPointerLock]);

  // Keyboard & mouse handlers
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        if (statusRef.current === 'PLAYING') {
          const eng = engineRef.current;
          if (eng?.player.openPaperMapDeck !== null && eng?.player.openPaperMapDeck !== undefined) {
            flushSync(() => {
              eng.closePaperMap(true);
            });
            tryRequestFpPointerLock();
            return;
          }
          if (eng?.journalOpen) {
            flushSync(() => {
              eng.toggleJournal();
            });
            tryRequestFpPointerLock();
            return;
          }
          exitFpPointerLock();
          statusRef.current = 'PAUSED';
          setStatus('PAUSED');
          return;
        }
        if (statusRef.current === 'PAUSED') {
          if (performance.now() - justPausedByLockReleaseAtRef.current < 250) {
            return;
          }
          flushSync(() => {
            statusRef.current = 'PLAYING';
            setStatus('PLAYING');
          });
          tryRequestFpPointerLock();
          return;
        }
      }

      if (e.code === 'Escape' && profilerModalOpenRef.current) {
        profilerModalOpenRef.current = false;
        setProfilerModalOpen(false);
        tryRequestFpPointerLock();
        return;
      }

      if (e.code === 'F8' && statusRef.current === 'PLAYING') {
        e.preventDefault();
        if (!profilerModalOpenRef.current) {
          toggleProfilingSession();
        }
        return;
      }

      if ((e.code === 'F9' || e.code === 'Backquote') && statusRef.current === 'PLAYING') {
        if (devModeUnlockedRef.current) {
          e.preventDefault();
          const nextOpen = !debugOpenRef.current;
          if (nextOpen) {
            exitFpPointerLock();
          }
          flushSync(() => {
            debugOpenRef.current = nextOpen;
            setDebugOpen(nextOpen);
          });
          if (!nextOpen) {
            tryRequestFpPointerLock();
          }
        }
        return;
      }

      if (e.code === 'KeyM' && statusRef.current !== 'TITLE_MENU') {
        toggleMute();
        return;
      }

      const engine = engineRef.current;
      if (!engine || statusRef.current !== 'PLAYING' || profilerModalOpenRef.current) return;

      if (
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)
      ) {
        e.preventDefault();
      }

      if (!e.repeat) {
        profilerRef.current.recordInputEvent('KEYDOWN');
      }
      engine.keys.add(e.code);

      if (!e.repeat) {
        if (e.code === 'KeyJ') {
          const closingJournal = engine.journalOpen;
          if (!closingJournal) {
            exitFpPointerLock();
          }
          flushSync(() => {
            engine.toggleJournal();
          });
          if (closingJournal) {
            tryRequestFpPointerLock();
          }
        } else if (e.code === 'KeyF') {
          engine.toggleFlashlight();
        } else if (e.code === 'KeyC' || e.code === 'ControlLeft' || e.code === 'ControlRight') {
          engine.toggleCrouch();
        } else if (e.code === 'KeyE' || e.code === 'Space') {
          if (rendererRef.current?.isInitialized()) {
            const isFpLive =
              engine.viewMode === 'FIRST_PERSON' &&
              !(engine.debugConfig.enabled && engine.debugConfig.freeCamEnabled);
            rendererRef.current.updatePointerHover(
              engine,
              isFpLive ? window.innerWidth * 0.5 : engine.mouseScreenX,
              isFpLive ? window.innerHeight * 0.5 : engine.mouseScreenY,
              window.innerWidth,
              window.innerHeight
            );
          }
          engine.holdingInteract = true;
          engine.tryInteract();
        } else if (e.code === 'KeyG') {
          engine.dropSelectedItem();
        } else if (e.code === 'Digit1') {
          engine.selectSlot(0);
        } else if (e.code === 'Digit2') {
          engine.selectSlot(1);
        } else if (e.code === 'Digit3') {
          engine.selectSlot(2);
        } else if (e.code === 'Digit4') {
          engine.selectSlot(3);
        } else if (e.code === 'Digit5') {
          engine.selectSlot(4);
        } else if (e.code === 'Digit6') {
          engine.selectSlot(5);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const engine = engineRef.current;
      if (!engine) return;
      engine.keys.delete(e.code);
      if (e.code === 'KeyE' || e.code === 'Space') {
        engine.holdingInteract = false;
      }
    };

    const onBlur = () => {
      const engine = engineRef.current;
      if (!engine) return;
      engine.keys.clear();
      engine.holdingInteract = false;
      fpDragLookRef.current.active = false;
    };

    const onWheel = (e: WheelEvent) => {
      const engine = engineRef.current;
      if (!engine || statusRef.current !== 'PLAYING') return;
      e.preventDefault();
      profilerRef.current.recordInputEvent('WHEEL');
      engine.adjustZoom(e.deltaY);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    window.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('wheel', onWheel);
    };
  }, [exitFpPointerLock, toggleMute, toggleProfilingSession, tryRequestFpPointerLock]);

  useEffect(() => {
    return () => {
      exitFpPointerLock();
      profilerRef.current.dispose();
      audioRef.current?.dispose();
      rendererRef.current?.dispose();
      rendererRef.current = null;
      activeCanvasRef.current = null;
    };
  }, [exitFpPointerLock]);

  if (status === 'TITLE_MENU') {
    return (
      <TitleMenu
        difficulty={difficulty}
        onSelectDifficulty={handleSelectDifficulty}
        viewMode={viewMode}
        onChangeViewMode={setViewMode}
        seedInput={seedInput}
        onSeedInputChange={setSeedInput}
        muted={muted}
        onToggleMute={toggleMute}
        devModeUnlocked={devModeUnlocked}
        onToggleDevMode={handleToggleDevMode}
        bruteTuning={bruteTuning}
        customTuningActive={customTuningActive}
        onChangeBruteTuning={handleChangeBruteTuning}
        onResetBruteTuning={handleResetBruteTuning}
        graphicsSettings={graphicsSettings}
        onChangeGraphicsSettings={handleChangeGraphicsSettings}
        onResetGraphicsSettings={handleResetGraphicsSettings}
        rendererBackend={rendererRef.current?.getBackendLabel()}
        onStartGame={() => startNewRun(false)}
      />
    );
  }

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-black">
      <canvas
        ref={canvasRef}
        className={`block h-full w-full ${viewMode === 'FIRST_PERSON' ? 'cursor-none' : 'cursor-crosshair'}`}
        onMouseMove={(e) => {
          const engine = engineRef.current;
          if (!engine || statusRef.current !== 'PLAYING' || profilerModalOpenRef.current) return;
          const prof = profilerRef.current;
          const mmStart = prof.isRecording() ? performance.now() : 0;
          if (dragOrbitRef.current.active) {
            const dx = e.clientX - dragOrbitRef.current.lastX;
            const dy = e.clientY - dragOrbitRef.current.lastY;
            dragOrbitRef.current.lastX = e.clientX;
            dragOrbitRef.current.lastY = e.clientY;
            if (
              Math.abs(e.clientX - dragOrbitRef.current.startX) > 3 ||
              Math.abs(e.clientY - dragOrbitRef.current.startY) > 3
            ) {
              dragOrbitRef.current.moved = true;
            }
            if (dragOrbitRef.current.mode === 'orbit') {
              let nextYaw = engine.debugConfig.cameraYawDeg + dx * 0.45;
              if (nextYaw > 180) nextYaw -= 360;
              if (nextYaw < -180) nextYaw += 360;
              const nextPitch = Math.max(0, Math.min(80, engine.debugConfig.cameraPitchDeg + dy * 0.4));
              engine.debugConfig.cameraYawDeg = nextYaw;
              engine.debugConfig.cameraPitchDeg = nextPitch;
            } else {
              const yawRad = (engine.debugConfig.cameraYawDeg * Math.PI) / 180;
              const cosY = Math.cos(yawRad);
              const sinY = Math.sin(yawRad);
              const zScale = 1 / Math.max(0.35, engine.debugConfig.freeCamZoom);
              engine.debugConfig.freeCamX -= (dx * cosY + dy * sinY) * zScale;
              engine.debugConfig.freeCamY -= (-dx * sinY + dy * cosY) * zScale;
            }
          } else {
            const isFpLive =
              engine.viewMode === 'FIRST_PERSON' &&
              !(engine.debugConfig.enabled && engine.debugConfig.freeCamEnabled);
            if (isFpLive) {
              const sens = Math.max(0.01, graphicsSettingsRef.current.mouseSensitivity || 1);
              if (document.pointerLockElement === canvasRef.current) {
                let nextAngle = engine.player.angle + e.movementX * 0.0024 * sens;
                while (nextAngle > Math.PI) nextAngle -= Math.PI * 2;
                while (nextAngle < -Math.PI) nextAngle += Math.PI * 2;
                engine.player.angle = nextAngle;
                engine.fpPitchDeg = Math.max(
                  -75,
                  Math.min(75, engine.fpPitchDeg - e.movementY * 0.14 * sens)
                );
              } else if (fpDragLookRef.current.active) {
                const dx = e.clientX - fpDragLookRef.current.lastX;
                const dy = e.clientY - fpDragLookRef.current.lastY;
                fpDragLookRef.current.lastX = e.clientX;
                fpDragLookRef.current.lastY = e.clientY;
                if (
                  Math.abs(e.clientX - fpDragLookRef.current.startX) > 3 ||
                  Math.abs(e.clientY - fpDragLookRef.current.startY) > 3
                ) {
                  fpDragLookRef.current.moved = true;
                }
                let nextAngle = engine.player.angle + dx * 0.0045 * sens;
                while (nextAngle > Math.PI) nextAngle -= Math.PI * 2;
                while (nextAngle < -Math.PI) nextAngle += Math.PI * 2;
                engine.player.angle = nextAngle;
                engine.fpPitchDeg = Math.max(
                  -75,
                  Math.min(75, engine.fpPitchDeg - dy * 0.25 * sens)
                );
              }
            } else {
              engine.mouseScreenX = e.clientX;
              engine.mouseScreenY = e.clientY;
              engine.mouseMoved = true;
              const renderer = rendererRef.current;
              if (
                renderer?.isInitialized() &&
                renderer.screenToWorldGround(
                  e.clientX,
                  e.clientY,
                  window.innerWidth,
                  window.innerHeight,
                  groundScratchRef.current,
                  16
                )
              ) {
                engine.setWorldMouse(groundScratchRef.current.x, groundScratchRef.current.y);
              }
            }
          }
          if (mmStart > 0) prof.recordMouseMove(performance.now() - mmStart);
        }}
        onMouseDown={(e) => {
          const engine = engineRef.current;
          if (!engine || statusRef.current !== 'PLAYING' || profilerModalOpenRef.current) return;
          profilerRef.current.recordInputEvent('MOUSEDOWN');
          const gfx = graphicsSettingsRef.current;
          const debugViewportActive =
            debugOpenRef.current &&
            engine.debugConfig.enabled &&
            (engine.debugConfig.freeCamEnabled ||
              e.altKey ||
              Math.abs(engine.debugConfig.cameraPitchDeg - gfx.cameraPitchDeg) > 0.5 ||
              Math.abs(engine.debugConfig.cameraYawDeg - gfx.cameraYawDeg) > 0.5);
          if (debugViewportActive && (e.button === 2 || (e.button === 0 && e.altKey))) {
            dragOrbitRef.current = {
              active: true,
              mode: 'orbit',
              startX: e.clientX,
              startY: e.clientY,
              lastX: e.clientX,
              lastY: e.clientY,
              moved: false,
            };
            return;
          }
          if (debugOpenRef.current && engine.debugConfig.freeCamEnabled && (e.button === 1 || (e.button === 0 && e.shiftKey))) {
            dragOrbitRef.current = {
              active: true,
              mode: 'pan',
              startX: e.clientX,
              startY: e.clientY,
              lastX: e.clientX,
              lastY: e.clientY,
              moved: false,
            };
            return;
          }
          const isFpLive =
            engine.viewMode === 'FIRST_PERSON' &&
            !(engine.debugConfig.enabled && engine.debugConfig.freeCamEnabled);
          if (e.button === 0) {
            const wasLocked = document.pointerLockElement === canvasRef.current;
            if (isFpLive) {
              if (!wasLocked && !debugOpenRef.current) {
                fpDragLookRef.current = {
                  active: true,
                  startX: e.clientX,
                  startY: e.clientY,
                  lastX: e.clientX,
                  lastY: e.clientY,
                  moved: false,
                };
                tryRequestFpPointerLock();
                return;
              }
            } else {
              engine.mouseScreenX = e.clientX;
              engine.mouseScreenY = e.clientY;
              engine.mouseMoved = true;
            }
            if (rendererRef.current?.isInitialized()) {
              rendererRef.current.updatePointerHover(
                engine,
                isFpLive ? window.innerWidth * 0.5 : e.clientX,
                isFpLive ? window.innerHeight * 0.5 : e.clientY,
                window.innerWidth,
                window.innerHeight
              );
            }
            if (engine.raycastTarget?.inReach && engine.raycastTarget.hasLos) {
              engine.holdingInteract = true;
              engine.tryInteract();
            } else if (!isFpLive || wasLocked) {
              engine.useSelectedItem();
            }
          } else if (e.button === 2) {
            engine.toggleFlashlight();
          }
        }}
        onMouseUp={(e) => {
          if (e.button === 0 && engineRef.current) {
            engineRef.current.holdingInteract = false;
            fpDragLookRef.current.active = false;
          }
          if (dragOrbitRef.current.active) {
            const wasClick = e.button === 2 && !dragOrbitRef.current.moved;
            dragOrbitRef.current.active = false;
            if (wasClick && engineRef.current && statusRef.current === 'PLAYING') {
              engineRef.current.toggleFlashlight();
            }
          }
        }}
        onContextMenu={(e) => e.preventDefault()}
      />

      {hud && status === 'PLAYING' && (
        <GameHud
          hud={hud}
          muted={muted}
          showDebugButton={devModeUnlocked}
          debugOpen={debugOpen}
          profilerRecording={profilerRecording}
          profilerRemainingSec={profilerRemainingSec}
          hasProfilerReport={profilerReport !== null}
          onToggleMute={toggleMute}
          onToggleDebug={() => {
            const nextOpen = !debugOpenRef.current;
            if (nextOpen) exitFpPointerLock();
            flushSync(() => {
              debugOpenRef.current = nextOpen;
              setDebugOpen(nextOpen);
            });
            if (!nextOpen) tryRequestFpPointerLock();
          }}
          onToggleProfiling={toggleProfilingSession}
          onOpenProfilerReport={() => {
            if (profilerReport) {
              exitFpPointerLock();
              profilerModalOpenRef.current = true;
              setProfilerModalOpen(true);
            }
          }}
          onToggleJournal={() => {
            const opening = !engineRef.current?.journalOpen;
            if (opening) exitFpPointerLock();
            flushSync(() => {
              engineRef.current?.toggleJournal();
            });
            if (!opening) tryRequestFpPointerLock();
          }}
          onPause={() => {
            exitFpPointerLock();
            profilerRef.current.recordInputEvent('PAUSE', 'PAUSE_BTN');
            statusRef.current = 'PAUSED';
            setStatus('PAUSED');
          }}
          onSelectSlot={(idx) => engineRef.current?.selectSlot(idx)}
          onUseSelected={() => engineRef.current?.useSelectedItem()}
          onDropSelected={() => engineRef.current?.dropSelectedItem()}
        />
      )}

      {hud && status === 'PLAYING' && hud.journalOpen && (
        <EscapeJournalModal
          hud={hud}
          onClose={() => {
            flushSync(() => {
              if (engineRef.current?.journalOpen) {
                engineRef.current.toggleJournal();
              }
            });
            tryRequestFpPointerLock();
          }}
        />
      )}

      {hud && status === 'PLAYING' && hud.paperMapDeck && hud.paperMapStandPos && engineRef.current && (
        <PaperMapModal
          map={engineRef.current.map}
          initialDeck={hud.paperMapDeck}
          standPos={hud.paperMapStandPos}
          devModeUnlocked={devModeUnlocked}
          onClose={() => {
            flushSync(() => {
              engineRef.current?.closePaperMap(true);
            });
            tryRequestFpPointerLock();
          }}
        />
      )}

      {debugOpen && status === 'PLAYING' && engineRef.current && debugTelemetry && (
        <DebugPanel
          config={engineRef.current.debugConfig}
          telemetry={debugTelemetry}
          lastCaptureUrl={lastCaptureUrl}
          onClose={() => {
            flushSync(() => {
              debugOpenRef.current = false;
              setDebugOpen(false);
            });
            tryRequestFpPointerLock();
          }}
          onLoadScenario={handleLoadScenario}
          onUpdateConfig={handleUpdateDebugConfig}
          onRestartWithViewMode={(mode) => {
            startNewRun(false, engineRef.current?.map.seed ?? 100000, true, mode);
          }}
          onStepFrame={handleStepDebugFrame}
          onFocusDoor={() => {
            focusDoorInDebug();
          }}
          onFocusStair={(dir) => {
            focusStairInDebug(dir);
          }}
          onToggleNearestDoor={() => {
            toggleNearestDoorInDebug();
          }}
          onTeleportRandom={() => {
            teleportRandomInDebug();
          }}
          onCaptureScreenshot={() => {
            void handleCaptureScreenshot();
          }}
          onRefreshProbes={() => {
            renderImmediateFrame();
            void refreshProbesAsync();
          }}
          profilerRecording={profilerRecording}
          profilerRemainingSec={profilerRemainingSec}
          hasProfilerReport={profilerReport !== null}
          onToggleProfiling={toggleProfilingSession}
          onOpenProfilerReport={() => {
            if (profilerReport) {
              exitFpPointerLock();
              profilerModalOpenRef.current = true;
              setProfilerModalOpen(true);
            }
          }}
        />
      )}

      {profilerModalOpen && profilerReport && status === 'PLAYING' && (
        <ProfilerModal
          report={profilerReport}
          onClose={() => {
            profilerModalOpenRef.current = false;
            setProfilerModalOpen(false);
            tryRequestFpPointerLock();
          }}
          onRecordAgain={() => {
            profilerModalOpenRef.current = false;
            setProfilerModalOpen(false);
            startProfilingSession(DEFAULT_PROFILE_DURATION_MS);
            tryRequestFpPointerLock();
          }}
        />
      )}

      {status === 'PAUSED' && engineRef.current && (
        <PauseModal
          seed={engineRef.current.map.seed}
          viewMode={engineRef.current.viewMode}
          graphicsSettings={graphicsSettings}
          onChangeGraphicsSettings={handleChangeGraphicsSettings}
          onResetGraphicsSettings={handleResetGraphicsSettings}
          rendererBackend={rendererRef.current?.getBackendLabel()}
          onResume={() => {
            flushSync(() => {
              statusRef.current = 'PLAYING';
              setStatus('PLAYING');
            });
            tryRequestFpPointerLock();
          }}
          onRestart={() => startNewRun(true)}
          onMainMenu={returnToTitle}
        />
      )}

      {status === 'VICTORY_CUTSCENE' && runStats && (
        <EscapeCutsceneModal
          stats={runStats}
          onAdvanceFrame={() => getAudio().playCutsceneProjectorClick(true)}
          onComplete={() => setStatus('VICTORY')}
        />
      )}

      {(status === 'GAME_OVER' || status === 'VICTORY') && runStats && (
        <EndModal
          outcome={status}
          stats={runStats}
          viewMode={engineRef.current?.viewMode ?? viewMode}
          onPlayAgain={() => startNewRun(true)}
          onMainMenu={returnToTitle}
        />
      )}
    </div>
  );
}
