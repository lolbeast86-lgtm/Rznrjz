import React, { useEffect, useRef, useState } from 'react';

export interface AudioLevelMeterProps {
  /** Mode: 'stereo' for dual L/R meters, 'compact' for inline metric cards, 'master' for deck transport */
  variant?: 'stereo' | 'compact' | 'master';
  /** Target True Peak ceiling in dBTP (default -1.0) */
  targetCeilingDbtp?: number;
  /** Target Loudness in LUFS (default -8.0) */
  targetLufs?: number;
  /** Measured or live Sample Peak in dBFS (e.g. -0.2) */
  peakDbfs?: number | null;
  /** Measured or live RMS in dBFS (e.g. -8.5) */
  rmsDbfs?: number | null;
  /** Optional Left channel live peak (linear 0..1+ or dBFS depending on inputMode) */
  livePeakL?: number | null;
  /** Optional Right channel live peak */
  livePeakR?: number | null;
  /** Optional Left channel live RMS */
  liveRmsL?: number | null;
  /** Optional Right channel live RMS */
  liveRmsR?: number | null;
  /** Input format for live values: 'linear' (0..1+ amplitude) or 'dbfs' (decibels) */
  inputMode?: 'linear' | 'dbfs';
  /** True Peak in dBTP */
  truePeakDbtp?: number | null;
  /** True when audio is actively playing */
  isPlaying?: boolean;
  className?: string;
}

const MIN_DB = -60;
const MAX_DB = 3;
const DB_RANGE = MAX_DB - MIN_DB;

function dbToPercent(db: number): number {
  if (!Number.isFinite(db)) return 0;
  const clamped = Math.max(MIN_DB, Math.min(MAX_DB, db));
  return ((clamped - MIN_DB) / DB_RANGE) * 100;
}

function formatDbfsText(db: number | null | undefined): string {
  if (db === null || db === undefined || !Number.isFinite(db) || db <= -58) {
    return '—';
  }
  return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dBFS`;
}

function convertInputToDbfs(val: number | null | undefined, mode: 'linear' | 'dbfs'): number {
  if (val === null || val === undefined || !Number.isFinite(val)) {
    return MIN_DB;
  }
  if (mode === 'dbfs') {
    return Math.max(MIN_DB, Math.min(MAX_DB, val));
  }
  // Linear mode: 0.0 or negative -> -60 dBFS, 1.0 -> 0 dBFS, >1.0 -> positive dBFS
  const abs = Math.abs(val);
  if (abs <= 1e-5) return MIN_DB;
  const db = 20 * Math.log10(abs);
  return Math.max(MIN_DB, Math.min(MAX_DB, db));
}

/**
 * Definition of Digital Clipping:
 * Clip detection requires actual digital sample overload (Sample Peak >= 0 dBFS / linear amplitude >= 1.0).
 * True Peak > 0 dBTP represents inter-sample reconstruction peaks during D/A conversion and does not
 * automatically constitute a clipped PCM sample in the digital domain.
 */
export function isSampleClipped(peakDbfsVal: number): boolean {
  if (!Number.isFinite(peakDbfsVal)) return false;
  return peakDbfsVal >= 0.0;
}

export function isTruePeakOverload(truePeakDbtpVal: number | null | undefined): boolean {
  if (truePeakDbtpVal === null || truePeakDbtpVal === undefined || !Number.isFinite(truePeakDbtpVal)) {
    return false;
  }
  return truePeakDbtpVal > 0.0;
}

export const AudioLevelMeter: React.FC<AudioLevelMeterProps> = ({
  variant = 'compact',
  targetCeilingDbtp = -1.0,
  targetLufs = -8.0,
  peakDbfs,
  rmsDbfs,
  livePeakL,
  livePeakR,
  liveRmsL,
  liveRmsR,
  inputMode = 'linear',
  truePeakDbtp,
  isPlaying = false,
  className = '',
}) => {
  const [clipped, setClipped] = useState(() => {
    const p = peakDbfs !== undefined && peakDbfs !== null && Number.isFinite(peakDbfs) ? peakDbfs : -60;
    return isSampleClipped(p);
  });

  const [displayText, setDisplayText] = useState(() => {
    const fallbackPeak =
      peakDbfs !== undefined && peakDbfs !== null && Number.isFinite(peakDbfs) ? peakDbfs : null;
    const fallbackRms =
      rmsDbfs !== undefined && rmsDbfs !== null && Number.isFinite(rmsDbfs) ? rmsDbfs : null;
    return {
      peak: formatDbfsText(fallbackPeak),
      rms: formatDbfsText(fallbackRms),
    };
  });

  const lastTextUpdateRef = useRef<number | null>(null);

  // DOM element refs for direct 60fps frame updates without React re-renders
  const peakBarLRef = useRef<HTMLDivElement | null>(null);
  const peakBarRRef = useRef<HTMLDivElement | null>(null);
  const rmsBarLRef = useRef<HTMLDivElement | null>(null);
  const rmsBarRRef = useRef<HTMLDivElement | null>(null);
  const holdTickLRef = useRef<HTMLDivElement | null>(null);
  const holdTickRRef = useRef<HTMLDivElement | null>(null);

  // Physics state refs
  const physicsRef = useRef({
    peakL: MIN_DB,
    peakR: MIN_DB,
    rmsL: MIN_DB,
    rmsR: MIN_DB,
    holdL: MIN_DB,
    holdR: MIN_DB,
    holdTimerL: 0,
    holdTimerR: 0,
  });

  const lastTimeRef = useRef<number | null>(null);
  const animFrameRef = useRef<number | null>(null);

  // Compute target levels whenever props change
  const targets = React.useMemo(() => {
    let tPeakL = MIN_DB;
    let tPeakR = MIN_DB;
    let tRmsL = MIN_DB;
    let tRmsR = MIN_DB;

    if (isPlaying) {
      tPeakL = convertInputToDbfs(livePeakL, inputMode);
      tPeakR = convertInputToDbfs(livePeakR !== undefined && livePeakR !== null ? livePeakR : livePeakL, inputMode);
      tRmsL = convertInputToDbfs(liveRmsL, inputMode);
      tRmsR = convertInputToDbfs(liveRmsR !== undefined && liveRmsR !== null ? liveRmsR : liveRmsL, inputMode);
    } else {
      const fallbackPeak = peakDbfs !== undefined && peakDbfs !== null && Number.isFinite(peakDbfs) ? peakDbfs : MIN_DB;
      const fallbackRms = rmsDbfs !== undefined && rmsDbfs !== null && Number.isFinite(rmsDbfs) ? rmsDbfs : fallbackPeak - 6;
      tPeakL = fallbackPeak;
      tPeakR = fallbackPeak;
      tRmsL = fallbackRms;
      tRmsR = fallbackRms;
    }

    return {
      peakL: Number.isFinite(tPeakL) ? tPeakL : MIN_DB,
      peakR: Number.isFinite(tPeakR) ? tPeakR : MIN_DB,
      rmsL: Number.isFinite(tRmsL) ? tRmsL : MIN_DB,
      rmsR: Number.isFinite(tRmsR) ? tRmsR : MIN_DB,
    };
  }, [isPlaying, livePeakL, livePeakR, liveRmsL, liveRmsR, inputMode, peakDbfs, rmsDbfs]);

  // 60fps high-performance animation loop separated from React render cycle
  useEffect(() => {
    let isMounted = true;

    const updatePhysics = (timestamp: number) => {
      if (!isMounted) return;

      // Handle document visibility / tab background pausing
      if (typeof document !== 'undefined' && document.hidden) {
        lastTimeRef.current = null;
        animFrameRef.current = requestAnimationFrame(updatePhysics);
        return;
      }

      if (lastTimeRef.current === null) {
        lastTimeRef.current = timestamp;
      }
      const dt = Math.min(0.1, (timestamp - lastTimeRef.current) / 1000);
      lastTimeRef.current = timestamp;

      const p = physicsRef.current;
      const t = targets;

      // Ballistic decay: instant attack (0ms), ~25 dB/s smooth exponential decay
      const decayRate = isPlaying ? 28 : 22;
      const decayFactor = Math.exp(-decayRate * dt);

      // Peak L
      if (t.peakL >= p.peakL) {
        p.peakL = t.peakL; // instant attack
      } else {
        p.peakL = p.peakL - (p.peakL - t.peakL) * (1 - decayFactor);
      }

      // Peak R
      if (t.peakR >= p.peakR) {
        p.peakR = t.peakR;
      } else {
        p.peakR = p.peakR - (p.peakR - t.peakR) * (1 - decayFactor);
      }

      // RMS smoothing (~300ms integration)
      const rmsDecay = Math.exp(-12 * dt);
      p.rmsL = t.rmsL >= p.rmsL ? t.rmsL : p.rmsL - (p.rmsL - t.rmsL) * (1 - rmsDecay);
      p.rmsR = t.rmsR >= p.rmsR ? t.rmsR : p.rmsR - (p.rmsR - t.rmsR) * (1 - rmsDecay);

      // Peak Hold with 1.2s retention
      p.holdTimerL -= dt;
      if (p.peakL >= p.holdL || p.holdTimerL <= 0) {
        p.holdL = p.peakL;
        p.holdTimerL = 1.2;
      } else {
        p.holdL = Math.max(MIN_DB, p.holdL - 15 * dt);
      }

      p.holdTimerR -= dt;
      if (p.peakR >= p.holdR || p.holdTimerR <= 0) {
        p.holdR = p.peakR;
        p.holdTimerR = 1.2;
      } else {
        p.holdR = Math.max(MIN_DB, p.holdR - 15 * dt);
      }

      // Check sample clipping (digital sample peak >= 0 dBFS)
      if (isSampleClipped(p.peakL) || isSampleClipped(p.peakR)) {
        setClipped(true);
      }

      // Direct DOM style updates for 60fps rendering without React reconciliation overhead
      const pctPeakL = dbToPercent(p.peakL);
      const pctPeakR = dbToPercent(p.peakR);
      const pctRmsL = dbToPercent(p.rmsL);
      const pctRmsR = dbToPercent(p.rmsR);
      const pctHoldL = dbToPercent(p.holdL);
      const pctHoldR = dbToPercent(p.holdR);

      if (peakBarLRef.current) peakBarLRef.current.style.width = `${pctPeakL}%`;
      if (peakBarRRef.current) peakBarRRef.current.style.width = `${pctPeakR}%`;
      if (rmsBarLRef.current) rmsBarLRef.current.style.width = `${pctRmsL}%`;
      if (rmsBarRRef.current) rmsBarRRef.current.style.width = `${pctRmsR}%`;
      if (holdTickLRef.current) {
        holdTickLRef.current.style.left = pctHoldL > 2 ? `calc(${pctHoldL}% - 2px)` : '-999px';
      }
      if (holdTickRRef.current) {
        holdTickRRef.current.style.left = pctHoldR > 2 ? `calc(${pctHoldR}% - 2px)` : '-999px';
      }

      // Smooth throttled readout update (~100ms / 10 fps) keeping React fiber tree 100% in sync
      if (lastTextUpdateRef.current === null || timestamp - lastTextUpdateRef.current >= 100) {
        lastTextUpdateRef.current = timestamp;
        const dispPeak = Math.max(p.peakL, p.peakR);
        const dispRms = Math.max(p.rmsL, p.rmsR);
        setDisplayText({
          peak: formatDbfsText(dispPeak),
          rms: formatDbfsText(dispRms),
        });
      }

      animFrameRef.current = requestAnimationFrame(updatePhysics);
    };

    animFrameRef.current = requestAnimationFrame(updatePhysics);

    return () => {
      isMounted = false;
      if (animFrameRef.current !== null) {
        cancelAnimationFrame(animFrameRef.current);
      }
    };
  }, [targets, isPlaying]);

  // Sync static readout text when playback is paused or props change
  useEffect(() => {
    if (!isPlaying) {
      const fallbackPeak =
        peakDbfs !== undefined && peakDbfs !== null && Number.isFinite(peakDbfs) ? peakDbfs : null;
      const fallbackRms =
        rmsDbfs !== undefined && rmsDbfs !== null && Number.isFinite(rmsDbfs) ? rmsDbfs : null;
      setDisplayText({
        peak: formatDbfsText(fallbackPeak),
        rms: formatDbfsText(fallbackRms),
      });
      if (fallbackPeak !== null && isSampleClipped(fallbackPeak)) {
        setClipped(true);
      }
    }
  }, [isPlaying, peakDbfs, rmsDbfs]);

  const resetClip = () => {
    setClipped(false);
  };

  const ceilingPct = dbToPercent(targetCeilingDbtp);
  const hasIsp = isTruePeakOverload(truePeakDbtp);
  const meterGradient =
    'linear-gradient(90deg, #10B981 0%, #10B981 55%, #F59E0B 72%, #F97316 88%, #EF4444 95%, #DC2626 100%)';

  if (variant === 'compact') {
    return (
      <div className={`space-y-1.5 ${className}`}>
        {/* Meter Bar Container */}
        <div className="relative h-2 w-full rounded bg-[#0F1014] border border-[#262A33] overflow-hidden">
          {/* Target Reference Line (-1.0 dBTP) */}
          <div
            className="absolute top-0 bottom-0 w-0.5 bg-amber-400/80 z-20 pointer-events-none"
            style={{ left: `${ceilingPct}%` }}
            title={`Ceiling: ${targetCeilingDbtp.toFixed(1)} dBTP`}
          />
          {/* RMS Bar */}
          <div
            ref={rmsBarLRef}
            className="absolute top-0.5 bottom-0.5 left-0 rounded-sm opacity-50 z-10"
            style={{ width: '0%', background: meterGradient }}
          />
          {/* Peak Bar */}
          <div
            ref={peakBarLRef}
            className="absolute top-0 bottom-0 left-0 rounded-sm opacity-90 z-10"
            style={{ width: '0%', background: meterGradient }}
          />
          {/* Peak Hold Tick */}
          <div
            ref={holdTickLRef}
            className="absolute top-0 bottom-0 w-1 bg-white shadow-sm z-30"
            style={{ left: '-999px' }}
          />
        </div>

        {/* Readout row */}
        <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[#9CA3B2]">
          <div className="flex items-center gap-2">
            <span>
              SP <span>{displayText.peak}</span>
            </span>
            <span className="text-[#6B7280]">·</span>
            <span>
              RMS <span>{displayText.rms}</span>
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {clipped && (
              <button
                type="button"
                onClick={resetClip}
                title="Sample clip detected (>= 0 dBFS). Click to reset."
                className="px-1 py-0.2 rounded text-[10px] font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/50 hover:bg-rose-500/30 transition-colors"
              >
                CLIP
              </button>
            )}
            {hasIsp && (
              <span
                title={`Inter-Sample-Peak warning (${truePeakDbtp?.toFixed(1)} dBTP > 0 dBTP). D/A reconstruction peak detected.`}
                className="px-1 py-0.2 rounded text-[10px] font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/50"
              >
                ISP
              </span>
            )}
            <span className="text-[10px] text-[#6B7280] font-sans">
              Ceiling {targetCeilingDbtp.toFixed(1)}
            </span>
          </div>
        </div>
      </div>
    );
  }

  // Dual-channel Stereo Deck variant
  return (
    <div className={`rounded border border-[#262A33] bg-[#0E1015] p-2 space-y-1.5 select-none ${className}`}>
      <div className="flex items-center justify-between text-[10px] font-mono text-[#9CA3B2]">
        <span className="font-semibold text-[#D1D5DB]">Stereo Peak &amp; RMS</span>
        <div className="flex items-center gap-2">
          <span>
            Peak: <span>{displayText.peak}</span>
          </span>
          {clipped && (
            <button
              type="button"
              onClick={resetClip}
              title="Click to reset clip latch"
              className="px-1 rounded bg-rose-500 text-white font-bold text-[9px] animate-pulse"
            >
              CLIP
            </button>
          )}
          {hasIsp && (
            <span
              title={`Inter-Sample-Peak warning (${truePeakDbtp?.toFixed(1)} dBTP > 0 dBTP)`}
              className="px-1 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[9px] font-semibold"
            >
              ISP
            </span>
          )}
          {!clipped && !hasIsp && (
            <span className="text-emerald-400 text-[9px] font-semibold">OK</span>
          )}
        </div>
      </div>

      {/* Channel L */}
      <div className="space-y-1">
        <div className="flex items-center gap-1.5">
          <span className="text-[9px] font-mono text-[#6B7280] w-2.5">L</span>
          <div className="relative flex-1 h-2 rounded bg-[#090A0D] border border-[#1E2129] overflow-hidden">
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-amber-400/70 z-20 pointer-events-none"
              style={{ left: `${ceilingPct}%` }}
            />
            <div
              ref={rmsBarLRef}
              className="absolute top-0.5 bottom-0.5 left-0 rounded-sm opacity-50 z-10"
              style={{ width: '0%', background: meterGradient }}
            />
            <div
              ref={peakBarLRef}
              className="absolute top-0 bottom-0 left-0 rounded-sm opacity-90 z-10"
              style={{ width: '0%', background: meterGradient }}
            />
            <div
              ref={holdTickLRef}
              className="absolute top-0 bottom-0 w-1 bg-white shadow-sm z-30"
              style={{ left: '-999px' }}
            />
          </div>
        </div>

        {/* Channel R */}
        <div className="flex items-center gap-1.5">
          <span className="text-[9px] font-mono text-[#6B7280] w-2.5">R</span>
          <div className="relative flex-1 h-2 rounded bg-[#090A0D] border border-[#1E2129] overflow-hidden">
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-amber-400/70 z-20 pointer-events-none"
              style={{ left: `${ceilingPct}%` }}
            />
            <div
              ref={rmsBarRRef}
              className="absolute top-0.5 bottom-0.5 left-0 rounded-sm opacity-50 z-10"
              style={{ width: '0%', background: meterGradient }}
            />
            <div
              ref={peakBarRRef}
              className="absolute top-0 bottom-0 left-0 rounded-sm opacity-90 z-10"
              style={{ width: '0%', background: meterGradient }}
            />
            <div
              ref={holdTickRRef}
              className="absolute top-0 bottom-0 w-1 bg-white shadow-sm z-30"
              style={{ left: '-999px' }}
            />
          </div>
        </div>
      </div>

      {/* Scale ticks */}
      <div className="relative h-2.5 w-full text-[8px] font-mono text-[#555B66] flex justify-between px-3">
        <span>-60</span>
        <span>-36</span>
        <span>-24</span>
        <span>-18</span>
        <span>-12</span>
        <span>-6</span>
        <span className="text-amber-400">-1</span>
        <span className="text-rose-400">0</span>
      </div>
    </div>
  );
};
