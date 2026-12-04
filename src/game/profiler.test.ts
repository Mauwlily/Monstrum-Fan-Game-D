import assert from 'node:assert/strict';
import test from 'node:test';
import { getDefaultGraphicsSettings } from './graphicsSettings';
import {
  buildProfilerReport,
  formatProfilerReportForCopy,
  ProfilerEnvironmentInfo,
  SessionProfiler,
} from './profiler';

function makeEnv(): ProfilerEnvironmentInfo {
  return {
    gameVersion: '0.3.3',
    viewMode: 'FIRST_PERSON',
    seed: 100000,
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    targetPixelW: 1280,
    targetPixelH: 720,
    backend: 'WebGL2',
    gpuVendor: 'TestVendor',
    gpuRenderer: 'TestGPU',
    hardwareConcurrency: 8,
    deviceMemoryGb: 8,
    userAgent: 'node-test',
    graphicsSettings: getDefaultGraphicsSettings(),
  };
}

test('SessionProfiler records per-frame timings, transitions, interactions, and produces valid report', () => {
  const profiler = new SessionProfiler();
  profiler.start(makeEnv(), 15_000);
  assert.equal(profiler.isRecording(), true);

  profiler.recordInputEvent('KEYDOWN');
  profiler.recordMouseMove(1.25);
  profiler.recordGameAction('FLASHLIGHT_TOGGLE', 'OFF');

  for (let i = 0; i < 20; i++) {
    const isSpike = i === 12;
    profiler.recordFrame(
      1000 + i * 16 + (isSpike ? 60 : 0),
      {
        totalCpuMs: isSpike ? 42 : 4.5,
        inputHoverMs: 0.4,
        engineUpdateMs: 1.1,
        engineAiMs: 0.3,
        engineHudEmitMs: i % 5 === 0 ? 0.4 : 0,
        hudEmitCount: i % 5 === 0 ? 1 : 0,
        renderSetupMs: 0.6,
        renderPopulateMs: 0.9,
        renderWorldPassMs: isSpike ? 37 : 1.1,
        renderPostBlitMs: 0.4,
        debugUiMs: 0,
        lightCount: 8,
        particlesCount: 3,
        heapMb: 120 + i * 0.1,
      },
      {
        deck: i < 10 ? 'DECK_3' : 'DECK_2',
        room: i < 10 ? 'Helideck' : 'Corridor',
        viewMode: 'FIRST_PERSON',
        flashlightOn: i > 0,
        pointerLocked: true,
        isMoving: true,
        isSprinting: i >= 5 && i < 10,
        isCrouching: false,
        isHiding: false,
        isPeeking: false,
        bruteState: i >= 12 ? 'CHASE' : 'ROAM',
        bruteDistance: 420,
      }
    );
  }

  profiler.recordGameAction('INTERACT_ATTEMPT');
  profiler.recordGameAction('INTERACT_HIT', 'DOOR');
  profiler.recordGameAction('DOOR_TOGGLE', 'OPEN');

  const report = profiler.stop(true);
  assert.ok(report);
  assert.equal(report.format, 'MONSTRUM_PROFILE_V1');
  assert.equal(report.stoppedEarly, true);
  assert.equal(report.frameCount, 20);
  assert.ok(report.frameMs.max >= 70);
  assert.ok(report.frameMs.over50ms >= 1);
  assert.equal(report.interactions.counters.flashlightToggles, 1);
  assert.equal(report.interactions.counters.doorToggles, 1);
  assert.equal(report.interactions.counters.interactByKind.DOOR, 1);
  assert.ok(report.interactions.bruteStatesSeen.includes('CHASE'));
  assert.ok(report.interactions.timeline.some((e) => e.type === 'DECK_CHANGE'));
  assert.ok(report.worstFrames[0].rafIntervalMs >= 70);

  const formatted = formatProfilerReportForCopy(report);
  assert.match(formatted, /MONSTRUM PERFORMANCE & INTERACTION PROFILE/);
  const jsonMatch = formatted.match(/```json\n([\s\S]+)\n```/);
  assert.ok(jsonMatch);
  const parsed = JSON.parse(jsonMatch[1]);
  assert.equal(parsed.frameCount, 20);
});

test('buildProfilerReport diagnoses GPU/compositor stall when gap dominates low CPU time', () => {
  const n = 30;
  const raf = new Float64Array(n).fill(45);
  const cpu = new Float64Array(n).fill(4);
  const zeros = new Float64Array(n);
  const world = new Float64Array(n).fill(1.5);
  const post = new Float64Array(n).fill(0.5);

  const report = buildProfilerReport({
    recordedAtIso: '2026-12-04T00:00:00.000Z',
    durationTargetMs: 15_000,
    actualDurationMs: 1350,
    stoppedEarly: false,
    frameCount: n,
    environment: makeEnv(),
    tMs: zeros,
    rafIntervalMs: raf,
    totalCpuMs: cpu,
    mouseMoveMs: zeros,
    mouseMoveCount: zeros,
    inputHoverMs: zeros,
    engineUpdateMs: zeros,
    engineAiMs: zeros,
    engineHudEmitMs: zeros,
    hudEmitCount: zeros,
    renderSetupMs: zeros,
    renderPopulateMs: zeros,
    renderWorldPassMs: world,
    renderPostBlitMs: post,
    debugUiMs: zeros,
    lightCount: zeros,
    particlesCount: zeros,
    heapMb: zeros,
    movingFrames: 0,
    sprintingFrames: 0,
    crouchingFrames: 0,
    hidingFrames: 0,
    peekingFrames: 0,
    flashlightOnFrames: 0,
    deckTimeMs: { DECK_3: 1350, DECK_2: 0, DECK_1: 0 },
    bruteStatesSeen: ['ROAM'],
    counters: {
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
    },
    timeline: [],
    longTasks: [],
    worstFrames: [],
  });

  assert.match(report.primaryBottleneck, /GPU \/ Compositor \/ VSync Stall/);
  assert.ok(report.phases.gpuOrVsyncGap.avgMs > 35);
});

test('SessionProfiler keeps frame interval and phase % consistent even on a slow first frame', () => {
  const profiler = new SessionProfiler();
  profiler.start(makeEnv(), 15_000);
  profiler.recordFrame(
    2000,
    {
      frameWallMs: 120,
      totalCpuMs: 95,
      inputHoverMs: 1,
      engineUpdateMs: 2,
      engineAiMs: 0.5,
      engineHudEmitMs: 0,
      hudEmitCount: 0,
      renderSetupMs: 1,
      renderPopulateMs: 4,
      renderWorldPassMs: 40,
      renderPostBlitMs: 47,
      debugUiMs: 0,
      lightCount: 6,
      particlesCount: 0,
      heapMb: 100,
    },
    {
      deck: 'DECK_3',
      room: 'Helideck',
      viewMode: 'FIRST_PERSON',
      flashlightOn: false,
      pointerLocked: false,
      isMoving: false,
      isSprinting: false,
      isCrouching: false,
      isHiding: false,
      isPeeking: false,
      bruteState: 'ROAM',
      bruteDistance: 500,
    }
  );
  const report = profiler.stop(true);
  assert.ok(report);
  assert.equal(report.frameMs.avg, 120);
  assert.ok(report.phases.renderPostBlit.pctOfFrame <= 100);
  assert.ok(report.fps.low1PctFps < 10);
  assert.equal(report.worstFrames.length, 1);
});

