import { GraphicsSettings } from './graphicsSettings';
import { GameViewMode, ShipDeck } from './types';

export const DEFAULT_PROFILE_DURATION_MS = 15_000;
export const MAX_PROFILE_FRAMES = 4096;
export const MAX_WORST_SPIKES = 15;
export const MAX_TIMELINE_EVENTS = 240;
export const MAX_LONGTASKS = 40;

export interface FramePhaseSample {
  rafIntervalMs: number;
  totalCpuMs: number;
  mouseMoveMs: number;
  mouseMoveCount: number;
  inputHoverMs: number;
  engineUpdateMs: number;
  engineAiMs: number;
  engineHudEmitMs: number;
  hudEmitCount: number;
  renderSetupMs: number;
  renderPopulateMs: number;
  renderWorldPassMs: number;
  renderPostBlitMs: number;
  debugUiMs: number;
  lightCount: number;
  particlesCount: number;
  heapMb: number;
}

export interface FrameContextSample {
  deck: ShipDeck;
  room: string;
  viewMode: GameViewMode;
  flashlightOn: boolean;
  pointerLocked: boolean;
  isMoving: boolean;
  isSprinting: boolean;
  isCrouching: boolean;
  isHiding: boolean;
  isPeeking: boolean;
  bruteState: string;
  bruteDistance: number;
}

export interface ProfilerEnvironmentInfo {
  gameVersion: string;
  viewMode: GameViewMode;
  seed: number;
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  targetPixelW: number;
  targetPixelH: number;
  backend: string;
  gpuVendor: string;
  gpuRenderer: string;
  hardwareConcurrency: number;
  deviceMemoryGb: number | null;
  userAgent: string;
  graphicsSettings: GraphicsSettings;
}

export interface ProfilerTimelineEvent {
  tMs: number;
  type: string;
  detail: string;
}

export interface ProfilerLongTaskEntry {
  tMs: number;
  durationMs: number;
  name: string;
}

export interface ProfilerSpikeFrame {
  frameIndex: number;
  tMs: number;
  rafIntervalMs: number;
  totalCpuMs: number;
  gapMs: number;
  mouseMoveMs: number;
  mouseMoveCount: number;
  inputHoverMs: number;
  engineUpdateMs: number;
  engineAiMs: number;
  engineHudEmitMs: number;
  hudEmitCount: number;
  renderSetupMs: number;
  renderPopulateMs: number;
  renderWorldPassMs: number;
  renderPostBlitMs: number;
  debugUiMs: number;
  lightCount: number;
  particlesCount: number;
  heapMb: number;
  deck: ShipDeck;
  room: string;
  flashlightOn: boolean;
  pointerLocked: boolean;
  bruteState: string;
  bruteDistance: number;
  recentEvent: string | null;
}

export interface InteractionCounters {
  keyDownCount: number;
  mouseMoveCount: number;
  mouseMoveTotalMs: number;
  mouseDownCount: number;
  wheelCount: number;
  pointerLockChanges: number;
  flashlightToggles: number;
  crouchToggles: number;
  interactAttempts: number;
  interactHits: number;
  interactByKind: Record<string, number>;
  doorToggles: number;
  containerOpens: number;
  itemPickups: number;
  itemUses: number;
  itemDrops: number;
  slotSwitches: number;
  journalToggles: number;
  paperMapOpens: number;
  pauseOpens: number;
  hudEmits: number;
}

export interface ProfilerSnapshotInput {
  recordedAtIso: string;
  durationTargetMs: number;
  actualDurationMs: number;
  stoppedEarly: boolean;
  frameCount: number;
  environment: ProfilerEnvironmentInfo;
  tMs: ArrayLike<number>;
  rafIntervalMs: ArrayLike<number>;
  totalCpuMs: ArrayLike<number>;
  mouseMoveMs: ArrayLike<number>;
  mouseMoveCount: ArrayLike<number>;
  inputHoverMs: ArrayLike<number>;
  engineUpdateMs: ArrayLike<number>;
  engineAiMs: ArrayLike<number>;
  engineHudEmitMs: ArrayLike<number>;
  hudEmitCount: ArrayLike<number>;
  renderSetupMs: ArrayLike<number>;
  renderPopulateMs: ArrayLike<number>;
  renderWorldPassMs: ArrayLike<number>;
  renderPostBlitMs: ArrayLike<number>;
  debugUiMs: ArrayLike<number>;
  lightCount: ArrayLike<number>;
  particlesCount: ArrayLike<number>;
  heapMb: ArrayLike<number>;
  movingFrames: number;
  sprintingFrames: number;
  crouchingFrames: number;
  hidingFrames: number;
  peekingFrames: number;
  flashlightOnFrames: number;
  deckTimeMs: Record<ShipDeck, number>;
  bruteStatesSeen: string[];
  counters: InteractionCounters;
  timeline: ProfilerTimelineEvent[];
  longTasks: ProfilerLongTaskEntry[];
  worstFrames: ProfilerSpikeFrame[];
}

export interface PhaseTimingSummary {
  avgMs: number;
  p95Ms: number;
  maxMs: number;
  pctOfCpu: number;
  pctOfFrame: number;
}

export interface ProfilerReport {
  format: 'MONSTRUM_PROFILE_V1';
  recordedAtIso: string;
  durationTargetMs: number;
  actualDurationMs: number;
  stoppedEarly: boolean;
  frameCount: number;
  environment: ProfilerEnvironmentInfo;
  fps: {
    avgFps: number;
    p50Fps: number;
    low1PctFps: number;
  };
  frameMs: {
    avg: number;
    p50: number;
    p95: number;
    p99: number;
    max: number;
    over16ms: number;
    over33ms: number;
    over50ms: number;
    over100ms: number;
  };
  cpuMs: {
    avg: number;
    p50: number;
    p95: number;
    p99: number;
    max: number;
  };
  phases: {
    mouseMove: PhaseTimingSummary;
    inputHover: PhaseTimingSummary;
    engineUpdate: PhaseTimingSummary;
    engineAi: PhaseTimingSummary;
    engineHudEmit: PhaseTimingSummary;
    renderSetup: PhaseTimingSummary;
    renderPopulate: PhaseTimingSummary;
    renderWorldPass: PhaseTimingSummary;
    renderPostBlit: PhaseTimingSummary;
    debugUi: PhaseTimingSummary;
    gpuOrVsyncGap: PhaseTimingSummary;
  };
  primaryBottleneck: string;
  longTasks: {
    count: number;
    totalMs: number;
    maxMs: number;
    entries: ProfilerLongTaskEntry[];
  };
  heapMb: {
    supported: boolean;
    start: number;
    end: number;
    peak: number;
    delta: number;
  };
  interactions: {
    counters: InteractionCounters;
    pctMoving: number;
    pctSprinting: number;
    pctCrouching: number;
    pctHiding: number;
    pctPeeking: number;
    pctFlashlightOn: number;
    deckTimeMs: Record<ShipDeck, number>;
    bruteStatesSeen: string[];
    timeline: ProfilerTimelineEvent[];
  };
  worstFrames: ProfilerSpikeFrame[];
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function computeStats(values: ArrayLike<number>, count: number): {
  avg: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  sum: number;
} {
  if (count <= 0) {
    return { avg: 0, p50: 0, p95: 0, p99: 0, max: 0, sum: 0 };
  }
  const sorted = new Array<number>(count);
  let sum = 0;
  let max = 0;
  for (let i = 0; i < count; i++) {
    const v = Math.max(0, Number(values[i]) || 0);
    sorted[i] = v;
    sum += v;
    if (v > max) max = v;
  }
  sorted.sort((a, b) => a - b);
  const idx = (q: number) => sorted[Math.min(count - 1, Math.max(0, Math.floor(q * (count - 1))))];
  return {
    avg: sum / count,
    p50: idx(0.5),
    p95: idx(0.95),
    p99: idx(0.99),
    max,
    sum,
  };
}

function buildPhaseSummary(
  values: ArrayLike<number>,
  count: number,
  totalCpuAvg: number,
  totalFrameAvg: number
): PhaseTimingSummary {
  const s = computeStats(values, count);
  return {
    avgMs: round2(s.avg),
    p95Ms: round2(s.p95),
    maxMs: round2(s.max),
    pctOfCpu: totalCpuAvg > 0.001 ? round1((s.avg / totalCpuAvg) * 100) : 0,
    pctOfFrame: totalFrameAvg > 0.001 ? round1((s.avg / totalFrameAvg) * 100) : 0,
  };
}

export function diagnoseBottleneck(report: {
  frameAvgMs: number;
  cpuAvgMs: number;
  phases: ProfilerReport['phases'];
  longTasksCount: number;
  longTasksMaxMs: number;
}): string {
  const { frameAvgMs, cpuAvgMs, phases, longTasksCount, longTasksMaxMs } = report;
  if (frameAvgMs <= 18.5 && phases.gpuOrVsyncGap.maxMs < 40 && cpuAvgMs < 10) {
    return 'Smooth (no major frame bottleneck detected in sample)';
  }
  const candidates: Array<{ name: string; score: number }> = [
    { name: 'World Shader / GPU Pass (renderWorldPass)', score: phases.renderWorldPass.avgMs },
    { name: 'Post-Processing / Bloom / Blit Pass (renderPostBlit)', score: phases.renderPostBlit.avgMs },
    { name: 'CPU World Populate & Object Sync (renderPopulate)', score: phases.renderPopulate.avgMs },
    { name: 'Render Setup / Lighting Pack (renderSetup)', score: phases.renderSetup.avgMs },
    { name: 'Engine Simulation & AI (engineUpdate)', score: phases.engineUpdate.avgMs },
    { name: 'Pointer 3D Raycast Hover (inputHover)', score: phases.inputHover.avgMs },
    { name: 'High-Frequency MouseMove Handler (mouseMove)', score: phases.mouseMove.avgMs },
  ];
  candidates.sort((a, b) => b.score - a.score);
  const topCpu = candidates[0];

  const gapDominates =
    phases.gpuOrVsyncGap.avgMs > Math.max(8, cpuAvgMs * 1.45) &&
    frameAvgMs > 22;
  if (gapDominates) {
    return `GPU / Compositor / VSync Stall (avg gap ${phases.gpuOrVsyncGap.avgMs}ms vs CPU ${round2(cpuAvgMs)}ms; top JS pass: ${topCpu.name})`;
  }
  if (longTasksCount > 0 && longTasksMaxMs >= 80 && cpuAvgMs < 16) {
    return `Intermittent Main-Thread Spike / GC / Shader Compile (${longTasksCount} long tasks, max ${round1(longTasksMaxMs)}ms; top JS pass: ${topCpu.name})`;
  }
  return `${topCpu.name} (${topCpu.score}ms avg, ${phases.renderWorldPass.p95Ms}ms world p95)`;
}

export function buildProfilerReport(input: ProfilerSnapshotInput): ProfilerReport {
  const n = Math.min(input.frameCount, MAX_PROFILE_FRAMES);
  const frameStats = computeStats(input.rafIntervalMs, n);
  const cpuStats = computeStats(input.totalCpuMs, n);

  let over16ms = 0;
  let over33ms = 0;
  let over50ms = 0;
  let over100ms = 0;
  const gapArr = new Float64Array(n);
  const sortedFrame = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    const f = Math.max(0, Number(input.rafIntervalMs[i]) || 0);
    const c = Math.max(0, Number(input.totalCpuMs[i]) || 0);
    gapArr[i] = Math.max(0, f - c);
    sortedFrame[i] = f;
    if (f > 16.7) over16ms += 1;
    if (f > 33.3) over33ms += 1;
    if (f > 50.0) over50ms += 1;
    if (f > 100.0) over100ms += 1;
  }
  sortedFrame.sort((a, b) => b - a);
  const worst1PctCount = Math.max(1, Math.ceil(n * 0.01));
  let worst1PctSum = 0;
  for (let i = 0; i < worst1PctCount && i < sortedFrame.length; i++) {
    worst1PctSum += sortedFrame[i];
  }
  const low1PctFrameMs = worst1PctCount > 0 ? worst1PctSum / worst1PctCount : 0;

  const avgFps =
    input.actualDurationMs > 0 && n > 0
      ? (n / input.actualDurationMs) * 1000
      : frameStats.avg > 0
        ? 1000 / frameStats.avg
        : 0;
  const p50Fps = frameStats.p50 > 0 ? 1000 / frameStats.p50 : 0;
  const low1PctFps = low1PctFrameMs > 0 ? 1000 / low1PctFrameMs : 0;

  const phases: ProfilerReport['phases'] = {
    mouseMove: buildPhaseSummary(input.mouseMoveMs, n, cpuStats.avg, frameStats.avg),
    inputHover: buildPhaseSummary(input.inputHoverMs, n, cpuStats.avg, frameStats.avg),
    engineUpdate: buildPhaseSummary(input.engineUpdateMs, n, cpuStats.avg, frameStats.avg),
    engineAi: buildPhaseSummary(input.engineAiMs, n, cpuStats.avg, frameStats.avg),
    engineHudEmit: buildPhaseSummary(input.engineHudEmitMs, n, cpuStats.avg, frameStats.avg),
    renderSetup: buildPhaseSummary(input.renderSetupMs, n, cpuStats.avg, frameStats.avg),
    renderPopulate: buildPhaseSummary(input.renderPopulateMs, n, cpuStats.avg, frameStats.avg),
    renderWorldPass: buildPhaseSummary(input.renderWorldPassMs, n, cpuStats.avg, frameStats.avg),
    renderPostBlit: buildPhaseSummary(input.renderPostBlitMs, n, cpuStats.avg, frameStats.avg),
    debugUi: buildPhaseSummary(input.debugUiMs, n, cpuStats.avg, frameStats.avg),
    gpuOrVsyncGap: buildPhaseSummary(gapArr, n, cpuStats.avg, frameStats.avg),
  };

  let longTotal = 0;
  let longMax = 0;
  for (const lt of input.longTasks) {
    longTotal += lt.durationMs;
    if (lt.durationMs > longMax) longMax = lt.durationMs;
  }

  let heapStart = 0;
  let heapEnd = 0;
  let heapPeak = 0;
  let heapSupported = false;
  for (let i = 0; i < n; i++) {
    const h = Number(input.heapMb[i]) || 0;
    if (h > 0) {
      if (!heapSupported) {
        heapStart = h;
        heapSupported = true;
      }
      heapEnd = h;
      if (h > heapPeak) heapPeak = h;
    }
  }

  const pct = (frames: number) => (n > 0 ? round1((frames / n) * 100) : 0);

  return {
    format: 'MONSTRUM_PROFILE_V1',
    recordedAtIso: input.recordedAtIso,
    durationTargetMs: Math.round(input.durationTargetMs),
    actualDurationMs: Math.round(input.actualDurationMs),
    stoppedEarly: input.stoppedEarly,
    frameCount: n,
    environment: input.environment,
    fps: {
      avgFps: round1(avgFps),
      p50Fps: round1(p50Fps),
      low1PctFps: round1(low1PctFps),
    },
    frameMs: {
      avg: round2(frameStats.avg),
      p50: round2(frameStats.p50),
      p95: round2(frameStats.p95),
      p99: round2(frameStats.p99),
      max: round2(frameStats.max),
      over16ms,
      over33ms,
      over50ms,
      over100ms,
    },
    cpuMs: {
      avg: round2(cpuStats.avg),
      p50: round2(cpuStats.p50),
      p95: round2(cpuStats.p95),
      p99: round2(cpuStats.p99),
      max: round2(cpuStats.max),
    },
    phases,
    primaryBottleneck: diagnoseBottleneck({
      frameAvgMs: frameStats.avg,
      cpuAvgMs: cpuStats.avg,
      phases,
      longTasksCount: input.longTasks.length,
      longTasksMaxMs: longMax,
    }),
    longTasks: {
      count: input.longTasks.length,
      totalMs: round1(longTotal),
      maxMs: round1(longMax),
      entries: input.longTasks.slice(0, MAX_LONGTASKS),
    },
    heapMb: {
      supported: heapSupported,
      start: round1(heapStart),
      end: round1(heapEnd),
      peak: round1(heapPeak),
      delta: round1(heapEnd - heapStart),
    },
    interactions: {
      counters: {
        ...input.counters,
        mouseMoveTotalMs: round2(input.counters.mouseMoveTotalMs),
        interactByKind: { ...input.counters.interactByKind },
      },
      pctMoving: pct(input.movingFrames),
      pctSprinting: pct(input.sprintingFrames),
      pctCrouching: pct(input.crouchingFrames),
      pctHiding: pct(input.hidingFrames),
      pctPeeking: pct(input.peekingFrames),
      pctFlashlightOn: pct(input.flashlightOnFrames),
      deckTimeMs: {
        DECK_3: Math.round(input.deckTimeMs.DECK_3),
        DECK_2: Math.round(input.deckTimeMs.DECK_2),
        DECK_1: Math.round(input.deckTimeMs.DECK_1),
      },
      bruteStatesSeen: [...input.bruteStatesSeen],
      timeline: input.timeline.slice(0, MAX_TIMELINE_EVENTS),
    },
    worstFrames: input.worstFrames.slice(0, MAX_WORST_SPIKES),
  };
}

export function formatProfilerReportForCopy(report: ProfilerReport): string {
  const env = report.environment;
  const p = report.phases;
  const lines = [
    `=== MONSTRUM PERFORMANCE & INTERACTION PROFILE (${report.format}) ===`,
    `Version: ${env.gameVersion} | Mode: ${env.viewMode} | Backend: ${env.backend} | GPU: ${env.gpuRenderer || 'Unknown'}`,
    `Viewport: ${env.innerWidth}x${env.innerHeight} @ DPR ${env.devicePixelRatio} (RT ${env.targetPixelW}x${env.targetPixelH}, scale=${env.graphicsSettings.resolutionScale}, preset=${env.graphicsSettings.qualityPreset}, ao=${env.graphicsSettings.aoQuality}, bloom=${env.graphicsSettings.bloomEnabled}, fpsCap=${env.graphicsSettings.fpsCap})`,
    `Duration: ${(report.actualDurationMs / 1000).toFixed(2)}s (${report.frameCount} frames${report.stoppedEarly ? ', stopped early' : ''})`,
    `FPS: avg ${report.fps.avgFps} | p50 ${report.fps.p50Fps} | 1% low ${report.fps.low1PctFps}`,
    `Frame ms: avg ${report.frameMs.avg} | p50 ${report.frameMs.p50} | p95 ${report.frameMs.p95} | max ${report.frameMs.max} (>16ms:${report.frameMs.over16ms}, >33ms:${report.frameMs.over33ms}, >50ms:${report.frameMs.over50ms}, >100ms:${report.frameMs.over100ms})`,
    `CPU ms: avg ${report.cpuMs.avg} | p95 ${report.cpuMs.p95} | max ${report.cpuMs.max} | LongTasks: ${report.longTasks.count} (max ${report.longTasks.maxMs}ms)`,
    `Phases (avg/max ms): worldPass ${p.renderWorldPass.avgMs}/${p.renderWorldPass.maxMs} | postBlit ${p.renderPostBlit.avgMs}/${p.renderPostBlit.maxMs} | populate ${p.renderPopulate.avgMs}/${p.renderPopulate.maxMs} | setup ${p.renderSetup.avgMs}/${p.renderSetup.maxMs} | engine ${p.engineUpdate.avgMs}/${p.engineUpdate.maxMs} (ai ${p.engineAi.avgMs}, hud ${p.engineHudEmit.avgMs}) | hover ${p.inputHover.avgMs}/${p.inputHover.maxMs} | mouse ${p.mouseMove.avgMs}/${p.mouseMove.maxMs} | gap ${p.gpuOrVsyncGap.avgMs}/${p.gpuOrVsyncGap.maxMs}`,
    `Bottleneck: ${report.primaryBottleneck}`,
    '',
    '```json',
    JSON.stringify(report),
    '```',
  ];
  return lines.join('\n');
}

export class SessionProfiler {
  private active = false;
  private startPerfMs = 0;
  private lastRafMs = 0;
  private durationTargetMs = DEFAULT_PROFILE_DURATION_MS;
  private environment: ProfilerEnvironmentInfo | null = null;
  private frameCount = 0;

  // Pre-allocated typed columns (zero GC per frame while recording)
  private tMs = new Float64Array(MAX_PROFILE_FRAMES);
  private rafIntervalMs = new Float64Array(MAX_PROFILE_FRAMES);
  private totalCpuMs = new Float64Array(MAX_PROFILE_FRAMES);
  private mouseMoveMs = new Float64Array(MAX_PROFILE_FRAMES);
  private mouseMoveCount = new Float64Array(MAX_PROFILE_FRAMES);
  private inputHoverMs = new Float64Array(MAX_PROFILE_FRAMES);
  private engineUpdateMs = new Float64Array(MAX_PROFILE_FRAMES);
  private engineAiMs = new Float64Array(MAX_PROFILE_FRAMES);
  private engineHudEmitMs = new Float64Array(MAX_PROFILE_FRAMES);
  private hudEmitCount = new Float64Array(MAX_PROFILE_FRAMES);
  private renderSetupMs = new Float64Array(MAX_PROFILE_FRAMES);
  private renderPopulateMs = new Float64Array(MAX_PROFILE_FRAMES);
  private renderWorldPassMs = new Float64Array(MAX_PROFILE_FRAMES);
  private renderPostBlitMs = new Float64Array(MAX_PROFILE_FRAMES);
  private debugUiMs = new Float64Array(MAX_PROFILE_FRAMES);
  private lightCount = new Float64Array(MAX_PROFILE_FRAMES);
  private particlesCount = new Float64Array(MAX_PROFILE_FRAMES);
  private heapMb = new Float64Array(MAX_PROFILE_FRAMES);

  // Per-frame accumulator for events happening between RAF ticks (e.g. onMouseMove)
  private pendingMouseMoveMs = 0;
  private pendingMouseMoveCount = 0;

  // Context & interaction accumulators
  private movingFrames = 0;
  private sprintingFrames = 0;
  private crouchingFrames = 0;
  private hidingFrames = 0;
  private peekingFrames = 0;
  private flashlightOnFrames = 0;
  private deckTimeMs: Record<ShipDeck, number> = { DECK_3: 0, DECK_2: 0, DECK_1: 0 };
  private bruteStatesSet = new Set<string>();
  private lastDeck: ShipDeck | null = null;
  private lastRoom: string | null = null;
  private lastBruteState: string | null = null;
  private lastRecentEvent: string | null = null;

  private counters: InteractionCounters = this.makeEmptyCounters();
  private timeline: ProfilerTimelineEvent[] = [];
  private longTasks: ProfilerLongTaskEntry[] = [];
  private worstFrames: ProfilerSpikeFrame[] = [];
  private longTaskObserver: PerformanceObserver | null = null;
  private lastReport: ProfilerReport | null = null;

  private makeEmptyCounters(): InteractionCounters {
    return {
      keyDownCount: 0,
      mouseMoveCount: 0,
      mouseMoveTotalMs: 0,
      mouseDownCount: 0,
      wheelCount: 0,
      pointerLockChanges: 0,
      flashlightToggles: 0,
      crouchToggles: 0,
      interactAttempts: 0,
      interactHits: 0,
      interactByKind: {},
      doorToggles: 0,
      containerOpens: 0,
      itemPickups: 0,
      itemUses: 0,
      itemDrops: 0,
      slotSwitches: 0,
      journalToggles: 0,
      paperMapOpens: 0,
      pauseOpens: 0,
      hudEmits: 0,
    };
  }

  public isRecording(): boolean {
    return this.active;
  }

  public getLastReport(): ProfilerReport | null {
    return this.lastReport;
  }

  public getProgress(): {
    active: boolean;
    elapsedMs: number;
    remainingMs: number;
    durationMs: number;
    frameCount: number;
  } {
    if (!this.active) {
      return {
        active: false,
        elapsedMs: 0,
        remainingMs: 0,
        durationMs: this.durationTargetMs,
        frameCount: this.lastReport?.frameCount ?? 0,
      };
    }
    const elapsed = Math.max(0, performance.now() - this.startPerfMs);
    return {
      active: true,
      elapsedMs: elapsed,
      remainingMs: Math.max(0, this.durationTargetMs - elapsed),
      durationMs: this.durationTargetMs,
      frameCount: this.frameCount,
    };
  }

  public start(environment: ProfilerEnvironmentInfo, durationMs = DEFAULT_PROFILE_DURATION_MS): void {
    this.detachLongTaskObserver();
    this.active = true;
    this.startPerfMs = performance.now();
    this.lastRafMs = 0;
    this.durationTargetMs = Math.max(1000, durationMs);
    this.environment = {
      ...environment,
      graphicsSettings: { ...environment.graphicsSettings },
    };
    this.frameCount = 0;
    this.pendingMouseMoveMs = 0;
    this.pendingMouseMoveCount = 0;
    this.movingFrames = 0;
    this.sprintingFrames = 0;
    this.crouchingFrames = 0;
    this.hidingFrames = 0;
    this.peekingFrames = 0;
    this.flashlightOnFrames = 0;
    this.deckTimeMs = { DECK_3: 0, DECK_2: 0, DECK_1: 0 };
    this.bruteStatesSet.clear();
    this.lastDeck = null;
    this.lastRoom = null;
    this.lastBruteState = null;
    this.lastRecentEvent = null;
    this.counters = this.makeEmptyCounters();
    this.timeline = [];
    this.longTasks = [];
    this.worstFrames = [];
    this.attachLongTaskObserver();
  }

  public stop(stoppedEarly = false): ProfilerReport | null {
    if (!this.active || !this.environment) {
      return this.lastReport;
    }
    this.active = false;
    this.detachLongTaskObserver();
    const actualDurationMs = Math.max(1, performance.now() - this.startPerfMs);
    const report = buildProfilerReport({
      recordedAtIso: new Date().toISOString(),
      durationTargetMs: this.durationTargetMs,
      actualDurationMs,
      stoppedEarly,
      frameCount: this.frameCount,
      environment: this.environment,
      tMs: this.tMs,
      rafIntervalMs: this.rafIntervalMs,
      totalCpuMs: this.totalCpuMs,
      mouseMoveMs: this.mouseMoveMs,
      mouseMoveCount: this.mouseMoveCount,
      inputHoverMs: this.inputHoverMs,
      engineUpdateMs: this.engineUpdateMs,
      engineAiMs: this.engineAiMs,
      engineHudEmitMs: this.engineHudEmitMs,
      hudEmitCount: this.hudEmitCount,
      renderSetupMs: this.renderSetupMs,
      renderPopulateMs: this.renderPopulateMs,
      renderWorldPassMs: this.renderWorldPassMs,
      renderPostBlitMs: this.renderPostBlitMs,
      debugUiMs: this.debugUiMs,
      lightCount: this.lightCount,
      particlesCount: this.particlesCount,
      heapMb: this.heapMb,
      movingFrames: this.movingFrames,
      sprintingFrames: this.sprintingFrames,
      crouchingFrames: this.crouchingFrames,
      hidingFrames: this.hidingFrames,
      peekingFrames: this.peekingFrames,
      flashlightOnFrames: this.flashlightOnFrames,
      deckTimeMs: this.deckTimeMs,
      bruteStatesSeen: Array.from(this.bruteStatesSet),
      counters: this.counters,
      timeline: this.timeline,
      longTasks: this.longTasks,
      worstFrames: this.worstFrames,
    });
    this.lastReport = report;
    return report;
  }

  public updateEnvironmentSize(
    innerWidth: number,
    innerHeight: number,
    targetPixelW: number,
    targetPixelH: number
  ): void {
    if (!this.active || !this.environment) return;
    this.environment.innerWidth = innerWidth;
    this.environment.innerHeight = innerHeight;
    if (targetPixelW > 0) this.environment.targetPixelW = targetPixelW;
    if (targetPixelH > 0) this.environment.targetPixelH = targetPixelH;
  }

  public shouldAutoStop(nowPerfMs: number): boolean {
    return this.active && nowPerfMs - this.startPerfMs >= this.durationTargetMs;
  }

  public recordMouseMove(durationMs: number): void {
    if (!this.active) return;
    this.pendingMouseMoveCount += 1;
    this.pendingMouseMoveMs += durationMs;
    this.counters.mouseMoveCount += 1;
    this.counters.mouseMoveTotalMs += durationMs;
  }

  public recordInputEvent(kind: 'KEYDOWN' | 'MOUSEDOWN' | 'WHEEL' | 'POINTER_LOCK' | 'PAUSE', detail?: string): void {
    if (!this.active) return;
    if (kind === 'KEYDOWN') this.counters.keyDownCount += 1;
    else if (kind === 'MOUSEDOWN') this.counters.mouseDownCount += 1;
    else if (kind === 'WHEEL') this.counters.wheelCount += 1;
    else if (kind === 'POINTER_LOCK') {
      this.counters.pointerLockChanges += 1;
      this.pushTimeline('POINTER_LOCK', detail ?? '');
    } else if (kind === 'PAUSE') {
      this.counters.pauseOpens += 1;
      this.pushTimeline('PAUSE', detail ?? '');
    }
  }

  public recordGameAction(action: string, detail = ''): void {
    if (!this.active) return;
    switch (action) {
      case 'FLASHLIGHT_TOGGLE':
        this.counters.flashlightToggles += 1;
        this.pushTimeline(action, detail);
        break;
      case 'CROUCH_TOGGLE':
        this.counters.crouchToggles += 1;
        this.pushTimeline(action, detail);
        break;
      case 'INTERACT_ATTEMPT':
        this.counters.interactAttempts += 1;
        break;
      case 'INTERACT_HIT':
        this.counters.interactHits += 1;
        if (detail) {
          this.counters.interactByKind[detail] = (this.counters.interactByKind[detail] ?? 0) + 1;
        }
        this.pushTimeline(action, detail);
        break;
      case 'DOOR_TOGGLE':
        this.counters.doorToggles += 1;
        this.pushTimeline(action, detail);
        break;
      case 'CONTAINER_OPEN':
        this.counters.containerOpens += 1;
        this.pushTimeline(action, detail);
        break;
      case 'ITEM_PICKUP':
        this.counters.itemPickups += 1;
        this.pushTimeline(action, detail);
        break;
      case 'ITEM_USE':
        this.counters.itemUses += 1;
        this.pushTimeline(action, detail);
        break;
      case 'ITEM_DROP':
        this.counters.itemDrops += 1;
        this.pushTimeline(action, detail);
        break;
      case 'SLOT_SWITCH':
        this.counters.slotSwitches += 1;
        break;
      case 'JOURNAL_TOGGLE':
        this.counters.journalToggles += 1;
        this.pushTimeline(action, detail);
        break;
      case 'PAPER_MAP_OPEN':
        this.counters.paperMapOpens += 1;
        this.pushTimeline(action, detail);
        break;
      default:
        this.pushTimeline(action, detail);
        break;
    }
  }

  private pushTimeline(type: string, detail: string): void {
    if (!this.active) return;
    const tMs = Math.round(Math.max(0, performance.now() - this.startPerfMs));
    this.lastRecentEvent = detail ? `${type}:${detail}@${tMs}ms` : `${type}@${tMs}ms`;
    if (this.timeline.length < MAX_TIMELINE_EVENTS) {
      this.timeline.push({ tMs, type, detail });
    }
  }

  public recordFrame(
    nowRafMs: number,
    phases: Omit<FramePhaseSample, 'rafIntervalMs' | 'mouseMoveMs' | 'mouseMoveCount'> & {
      frameWallMs?: number;
    },
    ctx: FrameContextSample
  ): void {
    if (!this.active) return;
    const mmMs = this.pendingMouseMoveMs;
    const mmCount = this.pendingMouseMoveCount;
    this.pendingMouseMoveMs = 0;
    this.pendingMouseMoveCount = 0;

    const effectiveCpu = phases.totalCpuMs + mmMs;
    const measuredInterval =
      typeof phases.frameWallMs === 'number' && phases.frameWallMs > 0
        ? phases.frameWallMs
        : this.lastRafMs > 0
          ? Math.max(0, nowRafMs - this.lastRafMs)
          : 16.67;
    const rafDelta = Math.max(effectiveCpu, measuredInterval);
    this.lastRafMs = nowRafMs;

    this.counters.hudEmits += phases.hudEmitCount;
    if (ctx.isMoving) this.movingFrames += 1;
    if (ctx.isSprinting) this.sprintingFrames += 1;
    if (ctx.isCrouching) this.crouchingFrames += 1;
    if (ctx.isHiding) this.hidingFrames += 1;
    if (ctx.isPeeking) this.peekingFrames += 1;
    if (ctx.flashlightOn) this.flashlightOnFrames += 1;
    this.deckTimeMs[ctx.deck] = (this.deckTimeMs[ctx.deck] ?? 0) + rafDelta;
    this.bruteStatesSet.add(ctx.bruteState);

    if (this.lastDeck !== ctx.deck) {
      if (this.lastDeck !== null) this.pushTimeline('DECK_CHANGE', `${this.lastDeck}->${ctx.deck}`);
      this.lastDeck = ctx.deck;
    }
    if (this.lastRoom !== ctx.room) {
      if (this.lastRoom !== null) this.pushTimeline('ROOM_CHANGE', ctx.room);
      this.lastRoom = ctx.room;
    }
    if (this.lastBruteState !== ctx.bruteState) {
      if (this.lastBruteState !== null) {
        this.pushTimeline('BRUTE_STATE', `${this.lastBruteState}->${ctx.bruteState}`);
      }
      this.lastBruteState = ctx.bruteState;
    }

    const relTMs = Math.max(0, nowRafMs - this.startPerfMs);
    const i = this.frameCount;
    if (i < MAX_PROFILE_FRAMES) {
      this.tMs[i] = relTMs;
      this.rafIntervalMs[i] = rafDelta;
      this.totalCpuMs[i] = effectiveCpu;
      this.mouseMoveMs[i] = mmMs;
      this.mouseMoveCount[i] = mmCount;
      this.inputHoverMs[i] = phases.inputHoverMs;
      this.engineUpdateMs[i] = phases.engineUpdateMs;
      this.engineAiMs[i] = phases.engineAiMs;
      this.engineHudEmitMs[i] = phases.engineHudEmitMs;
      this.hudEmitCount[i] = phases.hudEmitCount;
      this.renderSetupMs[i] = phases.renderSetupMs;
      this.renderPopulateMs[i] = phases.renderPopulateMs;
      this.renderWorldPassMs[i] = phases.renderWorldPassMs;
      this.renderPostBlitMs[i] = phases.renderPostBlitMs;
      this.debugUiMs[i] = phases.debugUiMs;
      this.lightCount[i] = phases.lightCount;
      this.particlesCount[i] = phases.particlesCount;
      this.heapMb[i] = phases.heapMb;
      this.frameCount = i + 1;
    }

    if (
      (i >= 1 || rafDelta >= 33 || effectiveCpu >= 20) &&
      (rafDelta >= 22 || effectiveCpu >= 10 || this.worstFrames.length < 5)
    ) {
      const candidate: ProfilerSpikeFrame = {
        frameIndex: i,
        tMs: Math.round(relTMs),
        rafIntervalMs: round2(rafDelta),
        totalCpuMs: round2(effectiveCpu),
        gapMs: round2(Math.max(0, rafDelta - effectiveCpu)),
        mouseMoveMs: round2(mmMs),
        mouseMoveCount: mmCount,
        inputHoverMs: round2(phases.inputHoverMs),
        engineUpdateMs: round2(phases.engineUpdateMs),
        engineAiMs: round2(phases.engineAiMs),
        engineHudEmitMs: round2(phases.engineHudEmitMs),
        hudEmitCount: phases.hudEmitCount,
        renderSetupMs: round2(phases.renderSetupMs),
        renderPopulateMs: round2(phases.renderPopulateMs),
        renderWorldPassMs: round2(phases.renderWorldPassMs),
        renderPostBlitMs: round2(phases.renderPostBlitMs),
        debugUiMs: round2(phases.debugUiMs),
        lightCount: phases.lightCount,
        particlesCount: phases.particlesCount,
        heapMb: round1(phases.heapMb),
        deck: ctx.deck,
        room: ctx.room,
        flashlightOn: ctx.flashlightOn,
        pointerLocked: ctx.pointerLocked,
        bruteState: ctx.bruteState,
        bruteDistance: Math.round(ctx.bruteDistance),
        recentEvent: this.lastRecentEvent,
      };
      this.insertWorstSpike(candidate);
    }
  }

  private insertWorstSpike(candidate: ProfilerSpikeFrame): void {
    const score = (s: ProfilerSpikeFrame) => Math.max(s.rafIntervalMs, s.totalCpuMs);
    if (this.worstFrames.length < MAX_WORST_SPIKES) {
      this.worstFrames.push(candidate);
      this.worstFrames.sort((a, b) => score(b) - score(a));
      return;
    }
    const minWorst = this.worstFrames[this.worstFrames.length - 1];
    if (score(candidate) > score(minWorst)) {
      this.worstFrames[this.worstFrames.length - 1] = candidate;
      this.worstFrames.sort((a, b) => score(b) - score(a));
    }
  }

  private attachLongTaskObserver(): void {
    if (typeof PerformanceObserver === 'undefined') return;
    try {
      const supported = PerformanceObserver.supportedEntryTypes;
      if (!supported || !supported.includes('longtask')) return;
      this.longTaskObserver = new PerformanceObserver((list) => {
        if (!this.active) return;
        for (const entry of list.getEntries()) {
          if (this.longTasks.length >= MAX_LONGTASKS) break;
          const tMs = Math.round(Math.max(0, performance.now() - this.startPerfMs));
          const durationMs = round1(entry.duration);
          this.longTasks.push({
            tMs,
            durationMs,
            name: entry.name || 'self',
          });
          this.pushTimeline('LONGTASK', `${durationMs}ms`);
        }
      });
      this.longTaskObserver.observe({ entryTypes: ['longtask'] });
    } catch {
      this.longTaskObserver = null;
    }
  }

  private detachLongTaskObserver(): void {
    if (!this.longTaskObserver) return;
    try {
      this.longTaskObserver.disconnect();
    } catch {
      // ignore
    }
    this.longTaskObserver = null;
  }

  public dispose(): void {
    this.active = false;
    this.detachLongTaskObserver();
  }
}

export function readJsHeapMb(): number {
  const perf = performance as Performance & {
    memory?: { usedJSHeapSize?: number };
  };
  const used = perf.memory?.usedJSHeapSize;
  return typeof used === 'number' && Number.isFinite(used) ? used / (1024 * 1024) : 0;
}
