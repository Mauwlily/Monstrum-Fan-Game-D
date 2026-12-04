import React, { useMemo, useRef, useState } from 'react';
import { Activity, Check, Copy, Download, RotateCcw, X } from 'lucide-react';
import { formatProfilerReportForCopy, ProfilerReport } from '../game/profiler';

interface ProfilerModalProps {
  report: ProfilerReport;
  onClose: () => void;
  onRecordAgain: () => void;
}

export const ProfilerModal: React.FC<ProfilerModalProps> = ({
  report,
  onClose,
  onRecordAgain,
}) => {
  const [copied, setCopied] = useState(false);
  const [showRaw, setShowRaw] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const formattedText = useMemo(() => formatProfilerReportForCopy(report), [report]);

  const handleCopy = async () => {
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(formattedText);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.select();
        try {
          ok = document.execCommand('copy');
        } catch {
          ok = false;
        }
      } else {
        setShowRaw(true);
      }
    }
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } else {
      setShowRaw(true);
    }
  };

  const handleDownloadJson = () => {
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `monstrum_profile_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const p = report.phases;
  const phaseRows = [
    { label: 'World Shader Pass (GPU)', data: p.renderWorldPass },
    { label: 'Post / Bloom / Blit Pass', data: p.renderPostBlit },
    { label: 'World Populate & Objects', data: p.renderPopulate },
    { label: 'Render Setup & Lights', data: p.renderSetup },
    { label: 'Engine Update (Total)', data: p.engineUpdate },
    { label: '  └ Brute AI', data: p.engineAi },
    { label: '  └ React HUD Sync', data: p.engineHudEmit },
    { label: '3D Raycast Hover', data: p.inputHover },
    { label: 'MouseMove Input', data: p.mouseMove },
    { label: 'GPU / VSync Wait Gap', data: p.gpuOrVsyncGap },
  ];

  const c = report.interactions.counters;

  return (
    <div
      data-testid="profiler-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/88 p-4 text-slate-100"
    >
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-slate-700/80 bg-[#0b1018] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Activity className="h-4 w-4 text-amber-400" />
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Performance &amp; Interaction Profile
              </h2>
              <p className="text-[11px] text-slate-400">
                {(report.actualDurationMs / 1000).toFixed(1)}s · {report.frameCount} frames ·{' '}
                {report.environment.viewMode === 'FIRST_PERSON' ? 'First-Person' : 'Top-Down'} ·{' '}
                {report.environment.backend}
                {report.environment.gpuRenderer ? ` (${report.environment.gpuRenderer})` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close profiler report"
            className="flex h-8 w-8 items-center justify-center rounded border border-slate-800 text-slate-400 hover:border-slate-700 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {/* Primary Bottleneck Callout */}
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-amber-300">
              Top Detected Bottleneck
            </div>
            <div className="mt-0.5 text-xs font-medium text-amber-100">
              {report.primaryBottleneck}
            </div>
          </div>

          {/* Key Summary Metrics */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 font-mono-num">
            <div className="rounded border border-slate-800 bg-[#070a10] p-2.5">
              <div className="text-[10px] text-slate-400">Avg / 1% Low FPS</div>
              <div className="mt-1 text-sm font-semibold text-slate-100">
                {report.fps.avgFps} <span className="text-xs text-slate-400">/ {report.fps.low1PctFps}</span>
              </div>
            </div>
            <div className="rounded border border-slate-800 bg-[#070a10] p-2.5">
              <div className="text-[10px] text-slate-400">Frame Avg / P95</div>
              <div className="mt-1 text-sm font-semibold text-slate-100">
                {report.frameMs.avg}ms <span className="text-xs text-slate-400">/ {report.frameMs.p95}ms</span>
              </div>
            </div>
            <div className="rounded border border-slate-800 bg-[#070a10] p-2.5">
              <div className="text-[10px] text-slate-400">Max Frame / CPU</div>
              <div className="mt-1 text-sm font-semibold text-orange-300">
                {report.frameMs.max}ms <span className="text-xs text-slate-400">/ {report.cpuMs.max}ms</span>
              </div>
            </div>
            <div className="rounded border border-slate-800 bg-[#070a10] p-2.5">
              <div className="text-[10px] text-slate-400">Stutters &gt;33 / &gt;100ms</div>
              <div className="mt-1 text-sm font-semibold text-rose-300">
                {report.frameMs.over33ms} <span className="text-xs text-slate-400">/ {report.frameMs.over100ms}</span>
              </div>
            </div>
          </div>

          {/* Phase Breakdown */}
          <div className="rounded border border-slate-800 bg-[#070a10] p-3">
            <div className="mb-2 flex items-center justify-between text-[11px] font-semibold text-slate-300">
              <span>Per-Frame Millisecond Breakdown</span>
              <span className="font-mono-num text-[10px] text-slate-400">avg · p95 · max · %frame</span>
            </div>
            <div className="space-y-1 font-mono-num text-[11px]">
              {phaseRows.map((row) => (
                <div
                  key={row.label}
                  className="flex items-center justify-between border-b border-slate-900/90 py-1 last:border-0"
                >
                  <span className="text-slate-300">{row.label}</span>
                  <span className="text-slate-200">
                    {row.data.avgMs.toFixed(2)} · {row.data.p95Ms.toFixed(2)} ·{' '}
                    <span className={row.data.maxMs >= 16 ? 'text-amber-300' : 'text-slate-300'}>
                      {row.data.maxMs.toFixed(2)}ms
                    </span>{' '}
                    <span className="text-slate-500">({row.data.pctOfFrame}%)</span>
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Player Interaction Summary */}
          <div className="rounded border border-slate-800 bg-[#070a10] p-3 font-mono-num text-[11px]">
            <div className="mb-1.5 font-sans text-[11px] font-semibold text-slate-300">
              Player Interaction Summary
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-slate-300 sm:grid-cols-3">
              <div>Moving: {report.interactions.pctMoving}%</div>
              <div>Sprinting: {report.interactions.pctSprinting}%</div>
              <div>Flashlight ON: {report.interactions.pctFlashlightOn}%</div>
              <div>Doors toggled: {c.doorToggles}</div>
              <div>Interacts: {c.interactHits}/{c.interactAttempts}</div>
              <div>Flashlight toggles: {c.flashlightToggles}</div>
              <div>MouseMove events: {c.mouseMoveCount}</div>
              <div>HUD emits: {c.hudEmits}</div>
              <div>LongTasks &ge;50ms: {report.longTasks.count}</div>
            </div>
          </div>

          {/* Raw Textarea (always accessible fallback) */}
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={() => setShowRaw((prev) => !prev)}
              className="text-[11px] font-medium text-sky-400 hover:text-sky-300 cursor-pointer"
            >
              {showRaw ? 'Hide raw report text' : 'Show raw report text (manual copy fallback)'}
            </button>
            <textarea
              ref={textareaRef}
              readOnly
              value={formattedText}
              onClick={(e) => e.currentTarget.select()}
              className={`${
                showRaw ? 'block' : 'sr-only'
              } h-40 w-full rounded border border-slate-800 bg-[#05070b] p-2.5 font-mono-num text-[10px] text-slate-300 focus:border-amber-500/70 focus:outline-none`}
            />
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-[#080c12] px-5 py-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadJson}
              className="flex items-center gap-1.5 rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-500 hover:text-white cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Save JSON</span>
            </button>
            <button
              type="button"
              onClick={onRecordAgain}
              className="flex items-center gap-1.5 rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-500 hover:text-white cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Record 15s Again</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-500 hover:text-white cursor-pointer"
            >
              Resume
            </button>
            <button
              type="button"
              data-testid="profiler-copy-btn"
              onClick={() => void handleCopy()}
              className={`flex items-center gap-1.5 rounded border px-4 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                copied
                  ? 'border-emerald-500 bg-emerald-600 text-white'
                  : 'border-amber-400 bg-amber-500 text-slate-950 hover:bg-amber-400'
              }`}
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copied ? 'Copied! Paste in Chat' : 'Copy Report'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
