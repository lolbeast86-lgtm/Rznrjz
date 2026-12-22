import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Disc3,
  Download,
  FileCode2,
  LocateFixed,
  Pause,
  Play,
  RotateCcw,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Volume2,
  VolumeX,
  XCircle,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { AudioFileInfo, TimelineSection, TrackConfig } from '../types/analysis';
import { AudioLevelMeter } from './AudioLevelMeter';
import { formatFileSize, formatTimecode } from '../utils/reconstruction';
import {
  buildCdjWaveform,
  CdjWaveformData,
  snapGridToTransient,
} from '../utils/cdjWaveform';
import {
  CDJ_HARDWARE_PROFILES,
  CdjModelId,
  encodeRekordboxLocation,
  formatRekordboxBpm,
  inspectAudioHeaderBytes,
  inspectRekordboxExportWarnings,
  ParsedAudioHeader,
  RekordboxExportOptions,
  RekordboxKeyFormat,
  validateRekordboxLocationPath,
} from '../utils/cdjCompatibility';
import {
  CdjWavBitDepth,
  encodeAudioBufferToCdjWav,
  pickCdjSampleRate,
} from '../utils/cdjConverter';
import {
  buildTrackCdjEntry,
  canvasXToTime,
  centerViewportOnTime,
  clampViewport,
  computeCdjBeatgridTicks,
  computeGridTimeStepSec,
  computeMaxZoom,
  ensureTimeVisibleInViewport,
  evaluateTrackForAllCdjs,
  formatRulerTime,
  formatWindowDuration,
  generateTrackRekordboxXml,
  getVisibleDuration,
  MIN_WAVEFORM_ZOOM,
  panViewportByFraction,
  timeToCanvasX,
  WaveformViewport,
  zoomViewportAroundAnchor,
} from '../utils/waveformViewport';

interface WaveformPlayerProps {
  audioInfo: AudioFileInfo;
  timeline: TimelineSection[];
  seekTargetSec: number | null;
  onSeekHandled?: () => void;
  trackConfig?: TrackConfig;
  onUpdateDownbeatOffset?: (newOffsetSec: number) => void;
}

type WaveformColorMode = '3band' | 'rgb' | 'classic';

const RULER_HEIGHT = 22;
const DRAG_CLICK_THRESHOLD_PX = 4;

function triggerDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function sanitizeFileBase(name: string): string {
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  return base.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 80) || 'track';
}

export const WaveformPlayer: React.FC<WaveformPlayerProps> = ({
  audioInfo,
  timeline,
  seekTargetSec,
  onSeekHandled,
  trackConfig,
  onUpdateDownbeatOffset,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overviewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const decodedAudioRef = useRef<AudioBuffer | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [audioError, setAudioError] = useState<string | null>(null);

  // Horizontal zoom & pan viewport state
  const [viewport, setViewport] = useState<WaveformViewport>({
    zoom: MIN_WAVEFORM_ZOOM,
    startSec: 0,
  });
  const [followPlayhead, setFollowPlayhead] = useState(true);
  const [colorMode, setColorMode] = useState<WaveformColorMode>('3band');
  const [showBeatgrid, setShowBeatgrid] = useState(true);
  const [showOnsets, setShowOnsets] = useState(false);
  const [hoverTimeSec, setHoverTimeSec] = useState<number | null>(null);
  const [canvasWidth, setCanvasWidth] = useState(800);

  // High-res decoded CDJ waveform & binary header inspection
  const [hiResWave, setHiResWave] = useState<CdjWaveformData | null>(null);
  const [isDecodingHiRes, setIsDecodingHiRes] = useState(false);
  const [parsedHeader, setParsedHeader] = useState<ParsedAudioHeader | null>(null);
  const [localDownbeatOffset, setLocalDownbeatOffset] = useState<number | null>(null);

  // Pioneer CDJ hardware compatibility & export state
  const [targetCdjModel, setTargetCdjModel] = useState<CdjModelId>('cdj-3000');
  const [cdjWavBitDepth, setCdjWavBitDepth] = useState<CdjWavBitDepth>(24);
  const [isExportingWav, setIsExportingWav] = useState(false);
  const [cdjActionNotice, setCdjActionNotice] = useState<string | null>(null);
  const [showRbPanel, setShowRbPanel] = useState(false);
  const [rbBasePath, setRbBasePath] = useState('');
  const [rbKeyFormat, setRbKeyFormat] = useState<RekordboxKeyFormat>('classic');
  const [rbDuplicateHotCues, setRbDuplicateHotCues] = useState(true);
  const [rbMp3ShiftMs, setRbMp3ShiftMs] = useState(0);

  const [showStereoMeter, setShowStereoMeter] = useState(false);
  const [liveLevels, setLiveLevels] = useState<{
    peakL: number | null;
    peakR: number | null;
    rmsL: number | null;
    rmsR: number | null;
  }>({
    peakL: null,
    peakR: null,
    rmsL: null,
    rmsR: null,
  });

  // Drag & Multi-Touch Pinch state refs (main canvas pan + pinch-to-zoom + overview minimap drag)
  const activePointersRef = useRef<Map<number, { clientX: number; clientY: number }>>(new Map());
  const pinchStateRef = useRef<{
    initialDistance: number;
    initialZoom: number;
    anchorFraction: number;
  } | null>(null);

  const mainDragRef = useRef<{
    active: boolean;
    pointerId: number;
    startClientX: number;
    startViewportSec: number;
    moved: boolean;
  }>({
    active: false,
    pointerId: -1,
    startClientX: 0,
    startViewportSec: 0,
    moved: false,
  });
  const [isDraggingMain, setIsDraggingMain] = useState(false);

  const overviewDragRef = useRef<{
    active: boolean;
    pointerId: number;
    mode: 'grab-window' | 'jump';
    grabOffsetSec: number;
  }>({
    active: false,
    pointerId: -1,
    mode: 'jump',
    grabOffsetSec: 0,
  });

  const duration = Math.max(0.1, audioInfo.durationSec);
  const maxZoom = useMemo(() => computeMaxZoom(duration), [duration]);
  const safeViewport = useMemo(
    () => clampViewport(duration, viewport.zoom, viewport.startSec),
    [duration, viewport.zoom, viewport.startSec]
  );
  const visibleDuration = useMemo(
    () => getVisibleDuration(duration, safeViewport.zoom),
    [duration, safeViewport.zoom]
  );
  const viewEndSec = safeViewport.startSec + visibleDuration;
  const msPerPixel = canvasWidth > 0 ? (visibleDuration * 1000) / canvasWidth : 0;

  const bpm = trackConfig?.bpm ?? audioInfo.tempoAnalysis?.primaryBpm ?? 0;
  const effectiveDownbeatSec =
    localDownbeatOffset !== null
      ? localDownbeatOffset
      : audioInfo.tempoAnalysis?.downbeatOffsetSec ?? trackConfig?.preRollSeconds ?? 0;

  // Build verified Pioneer CDJ entry & compatibility matrix across all 3 generations
  const cdjEntry = useMemo(() => {
    if (!trackConfig) return null;
    return buildTrackCdjEntry(
      trackConfig,
      timeline,
      parsedHeader,
      effectiveDownbeatSec,
      targetCdjModel
    );
  }, [trackConfig, timeline, parsedHeader, effectiveDownbeatSec, targetCdjModel]);

  const cdjCompatibilityMap = useMemo(() => {
    if (!cdjEntry) return null;
    return evaluateTrackForAllCdjs(cdjEntry);
  }, [cdjEntry]);

  const activeCdjResult = cdjCompatibilityMap ? cdjCompatibilityMap[targetCdjModel] : null;
  const cues = useMemo(() => cdjEntry?.cues ?? [], [cdjEntry]);

  const rbExportOptions = useMemo<RekordboxExportOptions>(
    () => ({
      baseDirectoryPath: rbBasePath.trim() || undefined,
      keyFormat: rbKeyFormat,
      targetModel: targetCdjModel,
      duplicateHotCuesAsMemoryCues: rbDuplicateHotCues,
      maxMemoryCues: 10,
      mp3OffsetCompensationMs: rbMp3ShiftMs,
    }),
    [rbBasePath, rbKeyFormat, targetCdjModel, rbDuplicateHotCues, rbMp3ShiftMs]
  );

  const rbWarnings = useMemo(() => {
    if (!cdjEntry) return [];
    return inspectRekordboxExportWarnings([cdjEntry], rbExportOptions);
  }, [cdjEntry, rbExportOptions]);

  const rbSampleLocation = useMemo(() => {
    if (!cdjEntry) return null;
    const loc = encodeRekordboxLocation(cdjEntry.relativePath, rbBasePath.trim() || undefined);
    return { loc, check: validateRekordboxLocationPath(loc) };
  }, [cdjEntry, rbBasePath]);

  const isMp3Track = useMemo(
    () => Boolean(cdjEntry && (cdjEntry.header.format === 'MP3' || cdjEntry.extension.toLowerCase() === '.mp3')),
    [cdjEntry]
  );

  // Reset state when audio source changes
  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setAudioError(null);
    setViewport({ zoom: MIN_WAVEFORM_ZOOM, startSec: 0 });
    setHoverTimeSec(null);
    setLocalDownbeatOffset(null);
    setCdjActionNotice(null);
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
  }, [audioInfo.sourceUrl, audioInfo.fileName]);

  // Keep localDownbeatOffset synced when external config updates
  useEffect(() => {
    setLocalDownbeatOffset(null);
  }, [audioInfo.tempoAnalysis?.downbeatOffsetSec, trackConfig?.preRollSeconds]);

  // Decode high-resolution 3-band CDJ waveform & inspect actual binary audio headers
  useEffect(() => {
    decodedAudioRef.current = null;
    setHiResWave(null);
    setParsedHeader(null);

    const sourceUrl = audioInfo.sourceUrl;
    if (!sourceUrl) {
      setIsDecodingHiRes(false);
      return;
    }

    let cancelled = false;
    setIsDecodingHiRes(true);

    (async () => {
      let audioCtx: AudioContext | null = null;
      try {
        const res = await fetch(sourceUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const arrayBuffer = await res.arrayBuffer();
        if (cancelled) return;

        // Real binary header inspection for Pioneer CDJ hardware verification
        const headerSlice = new Uint8Array(
          arrayBuffer,
          0,
          Math.min(65536, arrayBuffer.byteLength)
        );
        const header = inspectAudioHeaderBytes(headerSlice, audioInfo.fileName);
        if (!cancelled) {
          setParsedHeader(header);
        }

        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;

        audioCtx = new AudioCtx();
        // Copy buffer before decodeAudioData detaches it
        const decodeCopy = arrayBuffer.slice(0);
        const decoded = await audioCtx.decodeAudioData(decodeCopy);
        if (cancelled) return;

        decodedAudioRef.current = decoded;
        const chL = decoded.getChannelData(0);
        const chR = decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : chL;
        const targetBins = Math.min(32768, Math.max(4096, Math.round(decoded.duration * 150)));
        const wave = buildCdjWaveform(chL, chR, decoded.sampleRate, targetBins);

        if (!cancelled) {
          setHiResWave(wave);
        }
      } catch {
        // Clean fallback to audioInfo.waveformPeaks if decoding fails or runs in restricted env
      } finally {
        if (audioCtx) {
          audioCtx.close().catch(() => {});
        }
        if (!cancelled) {
          setIsDecodingHiRes(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [audioInfo.sourceUrl, audioInfo.fileName]);

  // Observe container width for sharp HiDPI canvas sizing
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateWidth = () => {
      const w = canvasRef.current?.clientWidth || el.clientWidth;
      if (w > 0) setCanvasWidth(w);
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 60fps smooth playhead tracking & real-time level meter sampling while playing
  useEffect(() => {
    if (!isPlaying) {
      setLiveLevels({ peakL: null, peakR: null, rmsL: null, rmsR: null });
      return;
    }
    let rafId = 0;
    const tick = () => {
      const el = audioRef.current;
      if (el) {
        const t = el.currentTime;
        setCurrentTime(t);
        if (followPlayhead) {
          setViewport((prev) => ensureTimeVisibleInViewport(prev, duration, t, 0.18));
        }

        // Live Audio Peak & RMS sampling for ballistic audio level meter
        const buf = decodedAudioRef.current;
        if (buf && buf.length > 0) {
          const sampleIdx = Math.floor(t * buf.sampleRate);
          const ch0 = buf.getChannelData(0);
          const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : ch0;
          const windowSize = 2048;
          const start = Math.max(0, sampleIdx - 1024);
          const end = Math.min(buf.length, start + windowSize);
          let p0 = 0;
          let p1 = 0;
          let sum0 = 0;
          let sum1 = 0;
          const len = end - start;
          if (len > 0) {
            for (let i = start; i < end; i++) {
              const v0 = Math.abs(ch0[i]);
              if (v0 > p0) p0 = v0;
              sum0 += v0 * v0;
              const v1 = Math.abs(ch1[i]);
              if (v1 > p1) p1 = v1;
              sum1 += v1 * v1;
            }
            setLiveLevels({
              peakL: p0,
              peakR: p1,
              rmsL: Math.sqrt(sum0 / len),
              rmsR: Math.sqrt(sum1 / len),
            });
          }
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, followPlayhead, duration]);

  // Handle external section seek targets
  useEffect(() => {
    if (seekTargetSec === null || !Number.isFinite(seekTargetSec)) return;
    const clamped = Math.max(0, Math.min(duration, seekTargetSec));
    setCurrentTime(clamped);
    if (audioRef.current && audioInfo.sourceUrl) {
      audioRef.current.currentTime = clamped;
    }
    setViewport((prev) =>
      prev.zoom > MIN_WAVEFORM_ZOOM + 1e-6
        ? centerViewportOnTime(prev, duration, clamped)
        : prev
    );
    onSeekHandled?.();
  }, [seekTargetSec, duration, audioInfo.sourceUrl, onSeekHandled]);

  // Non-passive wheel listener on main canvas for cursor-anchored zoom & horizontal pan
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0) return;

      // Shift+wheel or horizontal trackpad gesture pans horizontally
      const isHorizontalPan =
        e.shiftKey || (Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 0);

      if (isHorizontalPan) {
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        const panFraction = (delta / rect.width) * 0.6;
        setViewport((prev) => panViewportByFraction(prev, duration, panFraction));
        return;
      }

      if (e.deltaY === 0) return;
      const anchorFraction = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const zoomMultiplier = e.deltaY < 0 ? 1.35 : 1 / 1.35;

      setViewport((prev) =>
        zoomViewportAroundAnchor(prev, duration, prev.zoom * zoomMultiplier, anchorFraction)
      );
    };

    canvas.addEventListener('wheel', handleWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', handleWheel);
  }, [duration]);

  // Render Main Inspection Waveform Canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || canvasWidth || 800;
    const height = canvas.clientHeight || 152;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const bodyTop = RULER_HEIGHT;
    const bodyHeight = Math.max(24, height - bodyTop);
    const centerY = bodyTop + bodyHeight / 2;
    const maxAmpH = bodyHeight * 0.44;
    const startSec = safeViewport.startSec;
    const visDur = Math.max(0.001, visibleDuration);

    // Clear & backgrounds
    ctx.fillStyle = '#141518';
    ctx.fillRect(0, 0, width, height);

    // Top time ruler strip
    ctx.fillStyle = '#101216';
    ctx.fillRect(0, 0, width, RULER_HEIGHT);
    ctx.strokeStyle = '#262932';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, RULER_HEIGHT - 0.5);
    ctx.lineTo(width, RULER_HEIGHT - 0.5);
    ctx.stroke();

    // Time ruler ticks & vertical subtle guide lines
    const stepSec = computeGridTimeStepSec(visDur, Math.max(5, Math.floor(width / 110)));
    const firstTick = Math.ceil(startSec / stepSec) * stepSec;
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';

    for (let t = firstTick; t <= startSec + visDur + stepSec * 0.001; t += stepSec) {
      const x = timeToCanvasX(t, startSec, visDur, width);
      if (x < -2 || x > width + 2) continue;

      ctx.strokeStyle = 'rgba(255,255,255,0.045)';
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, bodyTop);
      ctx.lineTo(Math.round(x) + 0.5, height);
      ctx.stroke();

      ctx.strokeStyle = '#3B4252';
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, RULER_HEIGHT - 6);
      ctx.lineTo(Math.round(x) + 0.5, RULER_HEIGHT);
      ctx.stroke();

      if (x > 6 && x < width - 50) {
        ctx.fillStyle = '#8B93A4';
        ctx.fillText(formatRulerTime(t, stepSec), x + 4, RULER_HEIGHT / 2);
      }
    }

    // Center axis hairline
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.beginPath();
    ctx.moveTo(0, centerY);
    ctx.lineTo(width, centerY);
    ctx.stroke();

    // Arrangement section dividers
    for (const sec of timeline) {
      if (sec.startSec <= 0) continue;
      if (sec.startSec < startSec || sec.startSec > startSec + visDur) continue;
      const x = timeToCanvasX(sec.startSec, startSec, visDur, width);
      ctx.strokeStyle =
        sec.category === 'Drop'
          ? 'rgba(245, 158, 11, 0.42)'
          : 'rgba(156, 163, 178, 0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, bodyTop);
      ctx.lineTo(Math.round(x) + 0.5, height);
      ctx.stroke();
    }

    // Pioneer Beatgrid Overlay (adaptive density: subtle 4/8-bar markers when zoomed out, full Bar/Beat/1/2-beat when zoomed in)
    if (showBeatgrid && bpm >= 40 && bpm <= 260) {
      const includeHalfBeats = visDur <= 12;
      const showBeats = visDur <= 32;
      const barStep = visDur > 150 ? 16 : visDur > 75 ? 8 : visDur > 36 ? 4 : 1;
      const ticks = computeCdjBeatgridTicks(
        bpm,
        effectiveDownbeatSec,
        startSec,
        startSec + visDur,
        duration,
        includeHalfBeats
      );

      for (const tick of ticks) {
        const x = timeToCanvasX(tick.timeSec, startSec, visDur, width);
        if (x < 0 || x > width) continue;
        const px = Math.round(x) + 0.5;

        if (tick.subdivision === 'bar') {
          const isMajorBar = (tick.barNumber - 1) % barStep === 0;
          if (!isMajorBar) continue;
          ctx.strokeStyle =
            barStep === 1 ? 'rgba(239, 68, 68, 0.65)' : 'rgba(239, 68, 68, 0.28)';
          ctx.lineWidth = barStep === 1 ? 1.25 : 1;
          ctx.beginPath();
          ctx.moveTo(px, bodyTop);
          ctx.lineTo(px, height);
          ctx.stroke();

          // Pioneer bar marker cap on ruler
          ctx.fillStyle = '#EF4444';
          ctx.fillRect(px - 1, 0, 2, 5);
          if (visDur <= 90 || (tick.barNumber - 1) % (barStep * 2) === 0) {
            ctx.fillStyle = '#FCA5A5';
            ctx.fillText(`B${tick.barNumber}`, px + 3, bodyTop + 10);
          }
        } else if (tick.subdivision === 'beat') {
          if (!showBeats) continue;
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(px, bodyTop);
          ctx.lineTo(px, height);
          ctx.stroke();
        } else {
          ctx.save();
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.moveTo(px, bodyTop);
          ctx.lineTo(px, height);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    // Waveform rendering:
    // Stage 1 (Ultra-granular transient mode): direct PCM sample min/max when deeply zoomed in
    const decoded = decodedAudioRef.current;
    const useDirectPcm = Boolean(decoded && visDur <= 2.5);

    if (useDirectPcm && decoded) {
      const sr = decoded.sampleRate;
      const chL = decoded.getChannelData(0);
      const chR = decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : chL;
      const totalSamples = chL.length;
      const cols = Math.max(1, Math.floor(width));

      for (let x = 0; x < cols; x++) {
        const t0 = startSec + (x / cols) * visDur;
        const t1 = startSec + ((x + 1) / cols) * visDur;
        const s0 = Math.max(0, Math.min(totalSamples - 1, Math.floor(t0 * sr)));
        const s1 = Math.max(s0 + 1, Math.min(totalSamples, Math.ceil(t1 * sr)));

        let minVal = 1;
        let maxVal = -1;
        let sumAbsDiff = 0;
        let sumAbs = 0;
        let prev = (chL[s0] + chR[s0]) * 0.5;
        const stride = Math.max(1, Math.floor((s1 - s0) / 128));

        for (let s = s0; s < s1; s += stride) {
          const v = (chL[s] + chR[s]) * 0.5;
          if (v < minVal) minVal = v;
          if (v > maxVal) maxVal = v;
          sumAbs += Math.abs(v);
          sumAbsDiff += Math.abs(v - prev);
          prev = v;
        }

        const yTop = centerY - Math.max(-1, Math.min(1, maxVal)) * maxAmpH;
        const yBot = centerY - Math.max(-1, Math.min(1, minVal)) * maxAmpH;
        const segH = Math.max(1.5, yBot - yTop);
        const isPlayed = t0 <= currentTime;

        if (colorMode === 'classic') {
          ctx.fillStyle = isPlayed ? '#F59E0B' : '#64748B';
        } else {
          // Local brightness proxy (high delta = transient/high-freq click, smooth = low-freq sub body)
          const roughness = sumAbs > 1e-5 ? Math.min(1, sumAbsDiff / (sumAbs * 0.9)) : 0;
          if (colorMode === '3band') {
            ctx.fillStyle =
              roughness > 0.58
                ? '#F8FAFC'
                : roughness > 0.24
                ? '#F59E0B'
                : '#2563EB';
          } else {
            ctx.fillStyle =
              roughness > 0.58
                ? '#38BDF8'
                : roughness > 0.24
                ? '#22C55E'
                : '#EF4444';
          }
        }
        ctx.fillRect(x, yTop, 1.2, segH);
      }
    } else if (hiResWave && hiResWave.bins > 0) {
      // Stage 2: High-res Pioneer CDJ 3Band / RGB / Classic waveform from decoded 3-band bins
      const cols = Math.max(1, Math.floor(width));
      const waveDur = Math.max(0.01, hiResWave.durationSec);
      const bins = hiResWave.bins;

      for (let x = 0; x < cols; x++) {
        const t0 = startSec + (x / cols) * visDur;
        const t1 = startSec + ((x + 1) / cols) * visDur;
        const b0 = Math.max(0, Math.min(bins - 1, Math.floor((t0 / waveDur) * bins)));
        const b1 = Math.max(b0 + 1, Math.min(bins, Math.ceil((t1 / waveDur) * bins)));

        let low = 0;
        let mid = 0;
        let high = 0;
        let overall = 0;

        for (let b = b0; b < b1; b++) {
          if (hiResWave.low[b] > low) low = hiResWave.low[b];
          if (hiResWave.mid[b] > mid) mid = hiResWave.mid[b];
          if (hiResWave.high[b] > high) high = hiResWave.high[b];
          if (hiResWave.overall[b] > overall) overall = hiResWave.overall[b];
        }

        const isPlayed = t0 <= currentTime;

        if (colorMode === 'classic') {
          const h = Math.max(2, overall * maxAmpH * 2);
          ctx.fillStyle = isPlayed ? '#F59E0B' : '#4B5262';
          ctx.fillRect(x, centerY - h / 2, 1.2, h);
        } else if (colorMode === '3band') {
          // Pioneer CDJ-3000 3Band: Blue Low, Amber Mid, White High layered
          const lowH = low * maxAmpH;
          const midH = mid * maxAmpH * 0.88;
          const highH = high * maxAmpH * 0.72;

          if (lowH > 0.6) {
            ctx.fillStyle = isPlayed ? '#3B82F6' : '#1D4ED8';
            ctx.fillRect(x, centerY - lowH, 1.2, lowH * 2);
          }
          if (midH > 0.6) {
            ctx.fillStyle = isPlayed ? '#F59E0B' : '#B45309';
            ctx.fillRect(x, centerY - midH, 1.2, midH * 2);
          }
          if (highH > 0.6) {
            ctx.fillStyle = isPlayed ? 'rgba(248,250,252,0.92)' : 'rgba(226,232,240,0.68)';
            ctx.fillRect(x, centerY - highH, 1.2, highH * 2);
          }
        } else {
          // Pioneer CDJ-2000NXS2 RGB: Red Low, Green Mid, Blue High weighted blend
          const sum = low + mid + high + 1e-5;
          const r = Math.min(255, Math.round((low / sum) * 255 + 45));
          const g = Math.min(255, Math.round((mid / sum) * 245 + 35));
          const b = Math.min(255, Math.round((high / sum) * 255 + 40));
          const alpha = isPlayed ? 0.96 : 0.74;
          const h = Math.max(2, overall * maxAmpH * 2);
          ctx.fillStyle = `rgba(${r},${g},${b},${alpha})`;
          ctx.fillRect(x, centerY - h / 2, 1.2, h);
        }
      }
    } else {
      // Stage 3: Fallback coarse peaks when no audio buffer is decoded
      const peaks = audioInfo.waveformPeaks.length > 0 ? audioInfo.waveformPeaks : [0.2];
      const totalPeaks = peaks.length;
      const startIdx = Math.max(0, Math.floor((startSec / duration) * totalPeaks));
      const endIdx = Math.min(totalPeaks - 1, Math.ceil(((startSec + visDur) / duration) * totalPeaks));
      const visibleCount = Math.max(1, endIdx - startIdx + 1);
      const barWidth = Math.max(1.5, width / visibleCount - 1);

      for (let i = startIdx; i <= endIdx; i++) {
        const t = (i / totalPeaks) * duration;
        const x = timeToCanvasX(t, startSec, visDur, width);
        const amp = Math.max(0.04, Math.min(1, peaks[i]));
        const barH = amp * maxAmpH * 2;
        ctx.fillStyle = t <= currentTime ? '#F59E0B' : '#4B5262';
        ctx.fillRect(x, centerY - barH / 2, barWidth, barH);
      }
    }

    // Optional Detected Transient / Onset Markers
    if (showOnsets && audioInfo.detectedOnsets && audioInfo.detectedOnsets.length > 0) {
      for (const onset of audioInfo.detectedOnsets) {
        if (onset.timeSec < startSec || onset.timeSec > startSec + visDur) continue;
        const x = Math.round(timeToCanvasX(onset.timeSec, startSec, visDur, width)) + 0.5;
        const color =
          onset.candidateClass === 'kick-candidate'
            ? '#F59E0B'
            : onset.candidateClass === 'percussion-candidate'
            ? '#38BDF8'
            : onset.candidateClass === 'hat-candidate'
            ? '#34D399'
            : '#A78BFA';

        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, height - 10);
        ctx.lineTo(x, height);
        ctx.stroke();

        ctx.fillStyle = color;
        ctx.fillRect(x - 1.5, height - 12, 3, 3);
      }
    }

    // Pioneer Hot Cue Flags (A-H)
    for (const cue of cues) {
      if (cue.timeSec < startSec || cue.timeSec > startSec + visDur) continue;
      const x = timeToCanvasX(cue.timeSec, startSec, visDur, width);
      const letter = String.fromCharCode(65 + Math.max(0, Math.min(7, cue.hotCueIndex)));
      const [cr, cg, cb] = cue.colorRgb;
      ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
      ctx.fillRect(x, bodyTop, 1.5, bodyHeight);
      ctx.fillRect(x, bodyTop, 13, 13);
      ctx.fillStyle = '#0B0D11';
      ctx.font = 'bold 9px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(letter, x + 3.5, bodyTop + 7);
    }

    // Hover cursor crosshair
    if (hoverTimeSec !== null && hoverTimeSec >= startSec && hoverTimeSec <= startSec + visDur) {
      const hx = Math.round(timeToCanvasX(hoverTimeSec, startSec, visDur, width)) + 0.5;
      ctx.strokeStyle = 'rgba(243, 244, 246, 0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, bodyTop);
      ctx.lineTo(hx, height);
      ctx.stroke();
    }

    // Playhead cursor
    if (currentTime >= startSec && currentTime <= startSec + visDur) {
      const playX = Math.max(0, Math.min(width - 1, timeToCanvasX(currentTime, startSec, visDur, width)));
      ctx.fillStyle = '#FBBF24';
      ctx.fillRect(playX - 0.5, bodyTop, 2, bodyHeight);

      // Playhead cap triangle in ruler
      ctx.beginPath();
      ctx.moveTo(playX - 4.5, RULER_HEIGHT - 8);
      ctx.lineTo(playX + 5.5, RULER_HEIGHT - 8);
      ctx.lineTo(playX + 0.5, RULER_HEIGHT);
      ctx.closePath();
      ctx.fill();
    }
  }, [
    audioInfo.waveformPeaks,
    audioInfo.detectedOnsets,
    hiResWave,
    timeline,
    cues,
    currentTime,
    duration,
    safeViewport.startSec,
    visibleDuration,
    colorMode,
    showBeatgrid,
    showOnsets,
    bpm,
    effectiveDownbeatSec,
    hoverTimeSec,
    canvasWidth,
  ]);

  // Render Full-Track Overview Minimap Canvas with Draggable Viewport Window
  useEffect(() => {
    const canvas = overviewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || canvasWidth || 800;
    const height = canvas.clientHeight || 36;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#111317';
    ctx.fillRect(0, 0, width, height);

    const centerY = height / 2;
    const maxH = height * 0.4;
    const cols = Math.max(1, Math.floor(width));

    if (hiResWave && hiResWave.bins > 0) {
      const bins = hiResWave.bins;
      for (let x = 0; x < cols; x++) {
        const b0 = Math.floor((x / cols) * bins);
        const b1 = Math.max(b0 + 1, Math.floor(((x + 1) / cols) * bins));
        let low = 0;
        let mid = 0;
        let high = 0;
        let overall = 0;
        for (let b = b0; b < b1; b++) {
          if (hiResWave.low[b] > low) low = hiResWave.low[b];
          if (hiResWave.mid[b] > mid) mid = hiResWave.mid[b];
          if (hiResWave.high[b] > high) high = hiResWave.high[b];
          if (hiResWave.overall[b] > overall) overall = hiResWave.overall[b];
        }

        if (colorMode === '3band') {
          ctx.fillStyle = '#1E40AF';
          ctx.fillRect(x, centerY - low * maxH, 1, low * maxH * 2);
          ctx.fillStyle = '#D97706';
          ctx.fillRect(x, centerY - mid * maxH * 0.8, 1, mid * maxH * 1.6);
          ctx.fillStyle = 'rgba(226,232,240,0.6)';
          ctx.fillRect(x, centerY - high * maxH * 0.65, 1, high * maxH * 1.3);
        } else {
          ctx.fillStyle = '#4B5262';
          const h = Math.max(1.5, overall * maxH * 2);
          ctx.fillRect(x, centerY - h / 2, 1, h);
        }
      }
    } else {
      const peaks = audioInfo.waveformPeaks.length > 0 ? audioInfo.waveformPeaks : [0.2];
      const barW = Math.max(1, width / peaks.length);
      ctx.fillStyle = '#4B5262';
      for (let i = 0; i < peaks.length; i++) {
        const x = (i / peaks.length) * width;
        const h = Math.max(1.5, Math.min(1, peaks[i]) * maxH * 2);
        ctx.fillRect(x, centerY - h / 2, barW, h);
      }
    }

    // Section markers on minimap
    for (const sec of timeline) {
      if (sec.startSec <= 0) continue;
      const x = (sec.startSec / duration) * width;
      ctx.fillStyle = sec.category === 'Drop' ? 'rgba(245,158,11,0.55)' : 'rgba(156,163,178,0.28)';
      ctx.fillRect(x, 0, 1, height);
    }

    // Highlighted visible viewport rectangle + outside dimming when zoomed
    const vx0 = (safeViewport.startSec / duration) * width;
    const vw = Math.max(8, (visibleDuration / duration) * width);
    const vx1 = Math.min(width, vx0 + vw);

    if (safeViewport.zoom > MIN_WAVEFORM_ZOOM + 1e-4) {
      ctx.fillStyle = 'rgba(10, 12, 16, 0.58)';
      ctx.fillRect(0, 0, vx0, height);
      ctx.fillRect(vx1, 0, Math.max(0, width - vx1), height);

      ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
      ctx.fillRect(vx0, 0, vx1 - vx0, height);

      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(vx0 + 0.75, 0.75, Math.max(4, vx1 - vx0 - 1.5), height - 1.5);
    }

    // Playhead needle on minimap
    const playX = Math.max(0, Math.min(width - 1, (currentTime / duration) * width));
    ctx.fillStyle = '#FBBF24';
    ctx.fillRect(playX, 0, 1.5, height);
  }, [
    audioInfo.waveformPeaks,
    hiResWave,
    timeline,
    duration,
    safeViewport.startSec,
    safeViewport.zoom,
    visibleDuration,
    currentTime,
    colorMode,
    canvasWidth,
  ]);

  const togglePlay = async () => {
    if (!audioRef.current || !audioInfo.sourceUrl) return;
    setAudioError(null);
    if (isPlaying) {
      audioRef.current.pause();
      setIsPlaying(false);
    } else {
      try {
        await audioRef.current.play();
        setIsPlaying(true);
      } catch {
        setAudioError('Playback could not start in this browser context.');
        setIsPlaying(false);
      }
    }
  };

  const toggleMute = () => {
    if (!audioRef.current) return;
    const next = !isMuted;
    audioRef.current.muted = next;
    setIsMuted(next);
  };

  const seekTo = useCallback(
    (sec: number) => {
      const clamped = Math.max(0, Math.min(duration, sec));
      setCurrentTime(clamped);
      if (audioRef.current && audioInfo.sourceUrl) {
        audioRef.current.currentTime = clamped;
      }
    },
    [duration, audioInfo.sourceUrl]
  );

  // Zoom actions (anchored on playhead if visible, else center)
  const getPreferredAnchorFraction = useCallback(() => {
    if (currentTime >= safeViewport.startSec && currentTime <= viewEndSec && visibleDuration > 0) {
      return (currentTime - safeViewport.startSec) / visibleDuration;
    }
    return 0.5;
  }, [currentTime, safeViewport.startSec, viewEndSec, visibleDuration]);

  const handleZoomByFactor = useCallback(
    (factor: number) => {
      const anchor = getPreferredAnchorFraction();
      setViewport((prev) => zoomViewportAroundAnchor(prev, duration, prev.zoom * factor, anchor));
    },
    [duration, getPreferredAnchorFraction]
  );

  const handleSetExactZoom = useCallback(
    (targetZoom: number) => {
      const anchor = getPreferredAnchorFraction();
      setViewport((prev) => zoomViewportAroundAnchor(prev, duration, targetZoom, anchor));
    },
    [duration, getPreferredAnchorFraction]
  );

  const handleResetZoom = useCallback(() => {
    setViewport({ zoom: MIN_WAVEFORM_ZOOM, startSec: 0 });
  }, []);

  const handlePanStep = useCallback(
    (direction: -1 | 1) => {
      setViewport((prev) => panViewportByFraction(prev, duration, direction * 0.35));
    },
    [duration]
  );

  const handleCenterOnPlayhead = useCallback(() => {
    setViewport((prev) => centerViewportOnTime(prev, duration, currentTime));
  }, [duration, currentTime]);

  // Logarithmic slider conversion (0..100 <-> 1..maxZoom)
  const zoomSliderValue = useMemo(() => {
    if (maxZoom <= 1.001) return 0;
    return Math.round((Math.log(safeViewport.zoom) / Math.log(maxZoom)) * 100);
  }, [safeViewport.zoom, maxZoom]);

  const handleZoomSliderChange = (val: number) => {
    const ratio = Math.max(0, Math.min(1, val / 100));
    const nextZoom = Math.pow(maxZoom, ratio);
    handleSetExactZoom(nextZoom);
  };

  // Main Canvas Multi-Touch Pinch-to-Zoom + Pointer Drag (Pan) + Short Click (Seek)
  const handleMainPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    activePointersRef.current.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });

    // Multi-touch pinch detection (2 fingers on mobile Safari / Android)
    if (activePointersRef.current.size === 2) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[1].clientX - pts[0].clientX, pts[1].clientY - pts[0].clientY);
      const rect = e.currentTarget.getBoundingClientRect();
      const midX = (pts[0].clientX + pts[1].clientX) / 2;
      const anchor = rect.width > 0 ? Math.max(0, Math.min(1, (midX - rect.left) / rect.width)) : 0.5;

      pinchStateRef.current = {
        initialDistance: Math.max(10, dist),
        initialZoom: safeViewport.zoom,
        anchorFraction: anchor,
      };
      mainDragRef.current.active = false;
      mainDragRef.current.moved = false;
      setIsDraggingMain(false);
      return;
    }

    if (activePointersRef.current.size === 1) {
      mainDragRef.current = {
        active: true,
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startViewportSec: safeViewport.startSec,
        moved: false,
      };
    }
  };

  const handleMainPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width > 0) {
      const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      setHoverTimeSec(canvasXToTime(x, safeViewport.startSec, visibleDuration, rect.width));
    }

    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });
    }

    // Active pinch-to-zoom update
    if (activePointersRef.current.size === 2 && pinchStateRef.current) {
      const pts = Array.from(activePointersRef.current.values());
      const currentDist = Math.hypot(pts[1].clientX - pts[0].clientX, pts[1].clientY - pts[0].clientY);
      const scale = currentDist / pinchStateRef.current.initialDistance;
      const targetZoom = pinchStateRef.current.initialZoom * scale;
      setViewport((prev) =>
        zoomViewportAroundAnchor(prev, duration, targetZoom, pinchStateRef.current!.anchorFraction)
      );
      return;
    }

    // Single pointer pan drag
    const drag = mainDragRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId || rect.width <= 0) return;

    const dx = e.clientX - drag.startClientX;
    if (Math.abs(dx) > DRAG_CLICK_THRESHOLD_PX && safeViewport.zoom > MIN_WAVEFORM_ZOOM + 1e-4) {
      if (!drag.moved) {
        drag.moved = true;
        setIsDraggingMain(true);
      }
      const deltaSec = -(dx / rect.width) * visibleDuration;
      setViewport((prev) =>
        clampViewport(duration, prev.zoom, drag.startViewportSec + deltaSec)
      );
    }
  };

  const handleMainPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2) {
      pinchStateRef.current = null;
    }

    const drag = mainDragRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId) return;

    const wasDrag = drag.moved;
    drag.active = false;
    drag.moved = false;
    setIsDraggingMain(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if already released
    }

    // If single tap without drag or pinch, seek to tapped position
    if (!wasDrag && activePointersRef.current.size === 0) {
      const rect = e.currentTarget.getBoundingClientRect();
      if (rect.width > 0) {
        const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
        seekTo(canvasXToTime(x, safeViewport.startSec, visibleDuration, rect.width));
      }
    }
  };

  const handleMainPointerCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2) {
      pinchStateRef.current = null;
    }
    const drag = mainDragRef.current;
    if (drag.pointerId === e.pointerId) {
      drag.active = false;
      drag.moved = false;
      setIsDraggingMain(false);
    }
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleMainLostPointerCapture = (e: React.PointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2) {
      pinchStateRef.current = null;
    }
    const drag = mainDragRef.current;
    if (drag.pointerId === e.pointerId) {
      drag.active = false;
      drag.moved = false;
      setIsDraggingMain(false);
    }
  };

  const handleMainDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const anchor = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    if (safeViewport.zoom > MIN_WAVEFORM_ZOOM + 0.05) {
      handleResetZoom();
    } else {
      setViewport((prev) => zoomViewportAroundAnchor(prev, duration, Math.min(16, maxZoom), anchor));
    }
  };

  const handleMainKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      handleZoomByFactor(2);
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      handleZoomByFactor(0.5);
    } else if (e.key === '0') {
      e.preventDefault();
      handleResetZoom();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const step = e.shiftKey ? -0.1 : -0.25;
      setViewport((prev) => panViewportByFraction(prev, duration, step));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      const step = e.shiftKey ? 0.1 : 0.25;
      setViewport((prev) => panViewportByFraction(prev, duration, step));
    } else if (e.key === ' ') {
      e.preventDefault();
      void togglePlay();
    }
  };

  // Overview Minimap Pointer Interactions (Drag Viewport Box or Jump)
  const handleOverviewPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);

    const clickSec = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * duration;

    if (safeViewport.zoom <= MIN_WAVEFORM_ZOOM + 1e-4) {
      seekTo(clickSec);
      overviewDragRef.current = {
        active: true,
        pointerId: e.pointerId,
        mode: 'jump',
        grabOffsetSec: 0,
      };
      return;
    }

    const insideViewport = clickSec >= safeViewport.startSec && clickSec <= viewEndSec;
    if (insideViewport) {
      overviewDragRef.current = {
        active: true,
        pointerId: e.pointerId,
        mode: 'grab-window',
        grabOffsetSec: clickSec - safeViewport.startSec,
      };
    } else {
      overviewDragRef.current = {
        active: true,
        pointerId: e.pointerId,
        mode: 'grab-window',
        grabOffsetSec: visibleDuration * 0.5,
      };
      setViewport((prev) => centerViewportOnTime(prev, duration, clickSec));
    }
  };

  const handleOverviewPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = overviewDragRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pointerSec = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * duration;

    if (safeViewport.zoom <= MIN_WAVEFORM_ZOOM + 1e-4) {
      seekTo(pointerSec);
      return;
    }
    setViewport((prev) => clampViewport(duration, prev.zoom, pointerSec - drag.grabOffsetSec));
  };

  const handleOverviewPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = overviewDragRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId) return;
    drag.active = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  // Pioneer Beatgrid Calibration Actions
  const commitDownbeatOffset = (nextSec: number) => {
    const clamped = Math.max(0, Math.min(duration, Math.round(nextSec * 10000) / 10000));
    setLocalDownbeatOffset(clamped);
    onUpdateDownbeatOffset?.(clamped);
  };

  const handleSnapGridToTransient = () => {
    const decoded = decodedAudioRef.current;
    if (!decoded || bpm < 40) {
      setCdjActionNotice('Upload an audio file to snap beatgrid directly to kick transients.');
      return;
    }
    const chL = decoded.getChannelData(0);
    const chR = decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : chL;
    const snapped = snapGridToTransient(chL, chR, decoded.sampleRate, bpm, effectiveDownbeatSec);
    commitDownbeatOffset(snapped.snappedOffsetSec);
    const deltaMs = Math.round(snapped.shiftMs);
    setCdjActionNotice(
      `Beatgrid snapped to transient (${deltaMs >= 0 ? '+' : ''}${deltaMs} ms · Inizio ${snapped.snappedOffsetSec.toFixed(3)}s).`
    );
  };

  const handleSetDownbeatAtPlayhead = () => {
    commitDownbeatOffset(currentTime);
    setCdjActionNotice(`Bar 1.1 (Inizio) set to ${currentTime.toFixed(3)}s.`);
  };

  const handleNudgeDownbeat = (deltaMs: number) => {
    const next = Math.max(0, effectiveDownbeatSec + deltaMs / 1000);
    commitDownbeatOffset(next);
  };

  // Pioneer rekordbox 7 XML Export
  const handleExportRekordboxXml = () => {
    if (!cdjEntry) return;
    const xml = generateTrackRekordboxXml(
      cdjEntry,
      `${trackConfig?.trackTitle || cdjEntry.fileName} – Pioneer CDJ`,
      rbExportOptions
    );
    const blob = new Blob([xml], { type: 'application/xml;charset=utf-8' });
    triggerDownload(blob, `${sanitizeFileBase(cdjEntry.fileName)}_rekordbox.xml`);
    const memCount = cdjEntry.memoryCues?.length ?? (rbDuplicateHotCues ? cdjEntry.cues.length : 0);
    setCdjActionNotice(
      `Exported rekordbox 7 XML (${formatRekordboxBpm(cdjEntry.bpm ?? bpm)} BPM · Inizio ${(
        cdjEntry.downbeatOffsetSec ?? effectiveDownbeatSec
      ).toFixed(3)}s · ${cdjEntry.cues.length} Hot / ${memCount} Memory Cues). Import into rekordbox 7 & export via Sync Manager for CDJs.`
    );
  };

  // Pioneer CDJ-Safe Integer PCM WAV Export (16/24-bit, 44.1/48 kHz, Stereo RIFF PCM)
  const handleExportCdjWav = async () => {
    const decoded = decodedAudioRef.current;
    if (!decoded) {
      setCdjActionNotice('Load an audio file first to export a Pioneer CDJ-compatible PCM WAV.');
      return;
    }
    setIsExportingWav(true);
    setCdjActionNotice(null);
    try {
      const targetSr = pickCdjSampleRate(decoded.sampleRate);
      const converted = await encodeAudioBufferToCdjWav(decoded, audioInfo.fileName, {
        bitDepth: cdjWavBitDepth,
        targetSampleRate: targetSr,
      });
      triggerDownload(converted.blob, converted.fileName);
      setCdjActionNotice(
        `Exported ${converted.fileName} (${converted.bitDepth}-bit Integer PCM · ${(
          converted.sampleRateHz / 1000
        ).toFixed(1)} kHz Stereo · CDJ-3000 / NXS2 / NXS ready).`
      );
    } catch {
      setCdjActionNotice('Failed to encode CDJ PCM WAV in this browser context.');
    } finally {
      setIsExportingWav(false);
    }
  };

  const jumpSection = (dir: -1 | 1) => {
    if (timeline.length === 0) return;
    if (dir === 1) {
      const next = timeline.find((s) => s.startSec > currentTime + 0.4);
      const target = next ? next.startSec : 0;
      seekTo(target);
      if (safeViewport.zoom > MIN_WAVEFORM_ZOOM + 1e-4) {
        setViewport((prev) => centerViewportOnTime(prev, duration, target));
      }
    } else {
      const prevs = timeline.filter((s) => s.startSec < currentTime - 0.8);
      const target = prevs.length > 0 ? prevs[prevs.length - 1].startSec : 0;
      seekTo(target);
      if (safeViewport.zoom > MIN_WAVEFORM_ZOOM + 1e-4) {
        setViewport((prev) => centerViewportOnTime(prev, duration, target));
      }
    }
  };

  const activeSection =
    timeline.find((s) => currentTime >= s.startSec && currentTime < s.endSec) ??
    timeline[0];

  const isZoomed = safeViewport.zoom > MIN_WAVEFORM_ZOOM + 1e-3;
  const canPanLeft = isZoomed && safeViewport.startSec > 0.001;
  const canPanRight = isZoomed && viewEndSec < duration - 0.001;

  return (
    <div ref={containerRef} className="rounded-lg border border-[#2B2F38] bg-[#1B1D22] p-4 space-y-3">
      {audioInfo.sourceUrl && (
        <audio
          ref={audioRef}
          src={audioInfo.sourceUrl}
          preload="metadata"
          onTimeUpdate={(e) => {
            if (!isPlaying) setCurrentTime(e.currentTarget.currentTime);
          }}
          onEnded={() => setIsPlaying(false)}
          onError={() => setAudioError('Audio stream unavailable for playback.')}
        />
      )}

      {/* Header Row: Track Metadata & Transport */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm font-medium text-[#F3F4F6] truncate">
            <span className="truncate">{audioInfo.fileName}</span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#9CA3B2] font-mono tabular-nums">
            <span>{audioInfo.sampleRate.toLocaleString()} Hz</span>
            <span aria-hidden="true">·</span>
            <span>{audioInfo.channels === 2 ? 'Stereo' : `${audioInfo.channels} ch`}</span>
            {audioInfo.bitrateKbps ? (
              <>
                <span aria-hidden="true">·</span>
                <span>{audioInfo.bitrateKbps} kbps</span>
              </>
            ) : null}
            <span aria-hidden="true">·</span>
            <span>{formatFileSize(audioInfo.fileSizeBytes)}</span>
            {activeSection ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-amber-400 font-sans">{activeSection.name}</span>
              </>
            ) : null}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => jumpSection(-1)}
            aria-label="Previous section"
            className="h-9 w-9 inline-flex items-center justify-center rounded-md border border-[#2B2F38] bg-[#22252C] text-[#D1D5DB] hover:bg-[#2A2E37] hover:text-white transition-colors focus-visible:outline-2 focus-visible:outline-amber-500"
          >
            <SkipBack className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={togglePlay}
            disabled={!audioInfo.sourceUrl}
            aria-label={isPlaying ? 'Pause audio' : 'Play audio'}
            className="h-9 px-3.5 inline-flex items-center gap-2 rounded-md bg-amber-500 text-[#141518] text-xs font-semibold hover:bg-amber-400 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-500"
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>

          <button
            type="button"
            onClick={() => jumpSection(1)}
            aria-label="Next section"
            className="h-9 w-9 inline-flex items-center justify-center rounded-md border border-[#2B2F38] bg-[#22252C] text-[#D1D5DB] hover:bg-[#2A2E37] hover:text-white transition-colors focus-visible:outline-2 focus-visible:outline-amber-500"
          >
            <SkipForward className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={toggleMute}
            disabled={!audioInfo.sourceUrl}
            aria-label={isMuted ? 'Unmute audio' : 'Mute audio'}
            className="h-9 w-9 inline-flex items-center justify-center rounded-md border border-[#2B2F38] bg-[#22252C] text-[#D1D5DB] hover:bg-[#2A2E37] hover:text-white disabled:opacity-40 transition-colors focus-visible:outline-2 focus-visible:outline-amber-500"
          >
            {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>

          <div className="ml-2 font-mono text-xs tabular-nums text-[#E5E7EB] whitespace-nowrap">
            <span>{formatTimecode(currentTime)}</span>
            <span className="text-[#6B7280]"> / {formatTimecode(duration)}</span>
          </div>

          {/* Real-time Studio Peak & RMS Decay Meter */}
          <div className="hidden sm:block ml-2 w-36 lg:w-44 pl-2 border-l border-[#2B2F38]">
            <AudioLevelMeter
              variant="compact"
              peakDbfs={audioInfo.samplePeakDbfs ?? audioInfo.peakDbfs}
              rmsDbfs={audioInfo.rmsDbfs}
              livePeakL={liveLevels.peakL}
              livePeakR={liveLevels.peakR}
              liveRmsL={liveLevels.rmsL}
              liveRmsR={liveLevels.rmsR}
              truePeakDbtp={audioInfo.truePeakDbtp}
              isPlaying={isPlaying}
              targetCeilingDbtp={-1.0}
            />
          </div>
        </div>
      </div>

      {/* Horizontal Zoom, Pan & Pioneer CDJ Display Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#262932]">
        {/* Left: Zoom & Pan Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          <div
            role="group"
            aria-label="Waveform horizontal zoom controls"
            className="inline-flex items-center rounded-md border border-[#2B2F38] bg-[#141518] p-0.5"
          >
            <button
              type="button"
              onClick={() => handleZoomByFactor(0.5)}
              disabled={!isZoomed}
              aria-label="Zoom out waveform"
              title="Zoom out (-)"
              className="h-7 w-7 inline-flex items-center justify-center rounded text-[#D1D5DB] hover:bg-[#262A34] hover:text-white disabled:opacity-35 disabled:cursor-not-allowed transition-colors focus-visible:outline-2 focus-visible:outline-amber-500"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>

            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={zoomSliderValue}
              onChange={(e) => handleZoomSliderChange(Number(e.target.value))}
              aria-label="Waveform horizontal zoom level"
              className="w-20 sm:w-24 mx-1.5 accent-amber-500 cursor-pointer h-1.5"
            />

            <button
              type="button"
              onClick={() => handleZoomByFactor(2)}
              disabled={safeViewport.zoom >= maxZoom - 0.01}
              aria-label="Zoom in waveform"
              title="Zoom in (+)"
              className="h-7 w-7 inline-flex items-center justify-center rounded text-[#D1D5DB] hover:bg-[#262A34] hover:text-white disabled:opacity-35 disabled:cursor-not-allowed transition-colors focus-visible:outline-2 focus-visible:outline-amber-500"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={handleResetZoom}
              disabled={!isZoomed}
              aria-label="Reset zoom to full track"
              title="Reset zoom (1×)"
              className="h-7 px-2 inline-flex items-center gap-1 rounded text-[11px] font-mono tabular-nums text-[#D1D5DB] hover:bg-[#262A34] hover:text-white disabled:opacity-35 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-amber-500"
            >
              <RotateCcw className="w-3 h-3" />
              <span>1×</span>
            </button>
          </div>

          {/* Quick Transient Zoom Presets */}
          <div
            role="group"
            aria-label="Zoom presets"
            className="hidden sm:inline-flex items-center rounded-md border border-[#2B2F38] bg-[#141518] p-0.5"
          >
            {([1, 4, 16, 64] as const).map((preset) => {
              const clampedPreset = Math.min(preset, maxZoom);
              const active = Math.abs(safeViewport.zoom - clampedPreset) / clampedPreset < 0.12;
              return (
                <button
                  key={preset}
                  type="button"
                  onClick={() => handleSetExactZoom(clampedPreset)}
                  className={`h-7 px-2 rounded text-[11px] font-mono tabular-nums transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-amber-500 ${
                    active
                      ? 'bg-[#262A34] text-amber-400 font-semibold'
                      : 'text-[#9CA3B2] hover:text-white'
                  }`}
                >
                  {preset}×
                </button>
              );
            })}
          </div>

          {/* Horizontal Pan Controls */}
          <div
            role="group"
            aria-label="Waveform horizontal pan controls"
            className="inline-flex items-center rounded-md border border-[#2B2F38] bg-[#141518] p-0.5"
          >
            <button
              type="button"
              onClick={() => handlePanStep(-1)}
              disabled={!canPanLeft}
              aria-label="Pan waveform left"
              title="Pan left (←)"
              className="h-7 w-7 inline-flex items-center justify-center rounded text-[#D1D5DB] hover:bg-[#262A34] hover:text-white disabled:opacity-35 disabled:cursor-not-allowed transition-colors focus-visible:outline-2 focus-visible:outline-amber-500"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleCenterOnPlayhead}
              disabled={!isZoomed}
              aria-label="Center viewport on playhead"
              title="Center on playhead"
              className="h-7 px-2 inline-flex items-center gap-1 rounded text-[11px] text-[#D1D5DB] hover:bg-[#262A34] hover:text-white disabled:opacity-35 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-amber-500"
            >
              <LocateFixed className="w-3 h-3" />
              <span className="hidden md:inline">Center</span>
            </button>
            <button
              type="button"
              onClick={() => handlePanStep(1)}
              disabled={!canPanRight}
              aria-label="Pan waveform right"
              title="Pan right (→)"
              className="h-7 w-7 inline-flex items-center justify-center rounded text-[#D1D5DB] hover:bg-[#262A34] hover:text-white disabled:opacity-35 disabled:cursor-not-allowed transition-colors focus-visible:outline-2 focus-visible:outline-amber-500"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setFollowPlayhead((v) => !v)}
            aria-pressed={followPlayhead}
            className={`h-8 px-2.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-amber-500 ${
              followPlayhead
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                : 'border-[#2B2F38] bg-[#141518] text-[#9CA3B2] hover:text-white'
            }`}
          >
            Follow
          </button>
        </div>

        {/* Right: Pioneer CDJ Color Modes & Inspection Overlays */}
        <div className="flex flex-wrap items-center gap-1.5">
          <div
            role="group"
            aria-label="Pioneer waveform color mode"
            className="inline-flex items-center rounded-md border border-[#2B2F38] bg-[#141518] p-0.5"
          >
            {(
              [
                { id: '3band', label: 'CDJ 3Band' },
                { id: 'rgb', label: 'CDJ RGB' },
                { id: 'classic', label: 'Classic' },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setColorMode(m.id)}
                aria-pressed={colorMode === m.id}
                className={`h-7 px-2 rounded text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-amber-500 ${
                  colorMode === m.id
                    ? 'bg-[#262A34] text-amber-400'
                    : 'text-[#9CA3B2] hover:text-white'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {bpm >= 40 && (
            <button
              type="button"
              onClick={() => setShowBeatgrid((v) => !v)}
              aria-pressed={showBeatgrid}
              className={`h-8 px-2.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-amber-500 ${
                showBeatgrid
                  ? 'border-rose-500/45 bg-rose-500/15 text-rose-300'
                  : 'border-[#2B2F38] bg-[#141518] text-[#9CA3B2] hover:text-white'
              }`}
            >
              Grid
            </button>
          )}

          {audioInfo.detectedOnsets && audioInfo.detectedOnsets.length > 0 && (
            <button
              type="button"
              onClick={() => setShowOnsets((v) => !v)}
              aria-pressed={showOnsets}
              className={`h-8 px-2.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-amber-500 ${
                showOnsets
                  ? 'border-sky-500/45 bg-sky-500/15 text-sky-300'
                  : 'border-[#2B2F38] bg-[#141518] text-[#9CA3B2] hover:text-white'
              }`}
            >
              Onsets
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowStereoMeter((v) => !v)}
            aria-pressed={showStereoMeter}
            title="Toggle full dual-channel stereo peak & RMS meter"
            className={`h-8 px-2.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-amber-500 ${
              showStereoMeter
                ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
                : 'border-[#2B2F38] bg-[#141518] text-[#9CA3B2] hover:text-white'
            }`}
          >
            Meter
          </button>
        </div>
      </div>

      {/* Optional Expanded Dual-Channel Stereo Studio Console Meter */}
      {showStereoMeter && (
        <div className="pt-2">
          <AudioLevelMeter
            variant="stereo"
            peakDbfs={audioInfo.samplePeakDbfs ?? audioInfo.peakDbfs}
            rmsDbfs={audioInfo.rmsDbfs}
            livePeakL={liveLevels.peakL}
            livePeakR={liveLevels.peakR}
            liveRmsL={liveLevels.rmsL}
            liveRmsR={liveLevels.rmsR}
            truePeakDbtp={audioInfo.truePeakDbtp}
            isPlaying={isPlaying}
            targetCeilingDbtp={-1.0}
            targetLufs={-8.0}
          />
        </div>
      )}

      {/* Main Zoomable / Pannable Waveform Inspection Canvas */}
      <div className="space-y-1.5">
        <canvas
          ref={canvasRef}
          data-testid="waveform-canvas"
          tabIndex={0}
          onPointerDown={handleMainPointerDown}
          onPointerMove={handleMainPointerMove}
          onPointerUp={handleMainPointerUp}
          onPointerCancel={handleMainPointerCancel}
          onLostPointerCapture={handleMainLostPointerCapture}
          onPointerLeave={() => setHoverTimeSec(null)}
          onDoubleClick={handleMainDoubleClick}
          onKeyDown={handleMainKeyDown}
          aria-label="Interactive zoomable audio waveform inspection canvas. Scroll to zoom, drag to pan, click to seek."
          className={`w-full h-[152px] rounded border border-[#262932] block touch-none focus-visible:outline-2 focus-visible:outline-amber-500 ${
            isDraggingMain
              ? 'cursor-grabbing'
              : isZoomed
              ? 'cursor-grab'
              : 'cursor-crosshair'
          }`}
        />

        {/* Interactive Full-Track Overview Minimap (Drag Viewport Window to Pan) */}
        <canvas
          ref={overviewCanvasRef}
          data-testid="waveform-overview-canvas"
          onPointerDown={handleOverviewPointerDown}
          onPointerMove={handleOverviewPointerMove}
          onPointerUp={handleOverviewPointerUp}
          onPointerCancel={handleOverviewPointerUp}
          aria-label="Full track waveform overview navigator"
          className="w-full h-[36px] rounded border border-[#262932] block cursor-pointer touch-none"
        />

        {/* Granular Viewport & Cursor Inspection Readout */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#9CA3B2] font-mono tabular-nums">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-[#E5E7EB]">
              {safeViewport.zoom >= 10
                ? `${Math.round(safeViewport.zoom)}×`
                : `${safeViewport.zoom.toFixed(1)}×`}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Window {formatRulerTime(safeViewport.startSec, visibleDuration < 10 ? 0.05 : 1)}–
              {formatRulerTime(viewEndSec, visibleDuration < 10 ? 0.05 : 1)} (
              {formatWindowDuration(visibleDuration)})
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {msPerPixel < 10 ? `${msPerPixel.toFixed(2)} ms/px` : `${msPerPixel.toFixed(1)} ms/px`}
            </span>
            {decodedAudioRef.current && visibleDuration <= 2.5 ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-amber-400">Sample PCM</span>
              </>
            ) : isDecodingHiRes ? (
              <>
                <span aria-hidden="true">·</span>
                <span>Decoding hi-res 3Band…</span>
              </>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            {hoverTimeSec !== null ? (
              <span className="text-[#E5E7EB]">
                Cursor {formatRulerTime(hoverTimeSec, 0.01)}
              </span>
            ) : (
              <span className="font-sans text-[#6B7280]">
                Scroll: zoom · Drag: pan · Click: seek · Dbl-click: 16×/1×
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Pioneer CDJ / Player Compatibility, Beatgrid Calibration & Export Strip */}
      {trackConfig && cdjEntry && cdjCompatibilityMap && activeCdjResult && (
        <div className="pt-3 border-t border-[#262932] space-y-2.5">
          {/* Row 1: Beatgrid (Inizio) Precision Alignment */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-[#E5E7EB]">
                <Disc3 className="w-3.5 h-3.5 text-amber-400" />
                <span>Pioneer CDJ &amp; Beatgrid</span>
              </span>
              <span className="text-[#6B7280]" aria-hidden="true">
                ·
              </span>
              <span className="font-mono tabular-nums text-[#D1D5DB]">
                {formatRekordboxBpm(cdjEntry.bpm ?? bpm)} BPM
              </span>
              <span className="text-[#6B7280]" aria-hidden="true">
                ·
              </span>
              <span className="font-mono tabular-nums text-[#D1D5DB]">
                Inizio {(cdjEntry.downbeatOffsetSec ?? effectiveDownbeatSec).toFixed(3)}s
              </span>
              <span className="text-[#6B7280]" aria-hidden="true">
                ·
              </span>
              <span className="font-mono tabular-nums text-amber-300">
                {cdjEntry.camelotKey ?? cdjEntry.keyLabel ?? '—'}
              </span>
              <span className="text-[#6B7280]" aria-hidden="true">
                ·
              </span>
              <span className="font-mono tabular-nums text-[#9CA3B2]">
                {cdjEntry.cues.length} Hot · {cdjEntry.memoryCues?.length ?? 0} Mem Cues
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={handleSnapGridToTransient}
                disabled={!hiResWave}
                title="Auto-align Pioneer beatgrid Inizio to the sharpest kick transient"
                className="h-7 px-2.5 inline-flex items-center gap-1.5 rounded border border-[#2B2F38] bg-[#22252C] text-[11px] font-medium text-[#E5E7EB] hover:bg-[#2A2E37] disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-amber-500"
              >
                <Crosshair className="w-3 h-3 text-amber-400" />
                <span>Auto Snap</span>
              </button>

              <button
                type="button"
                onClick={handleSetDownbeatAtPlayhead}
                title="Set Bar 1.1 (rekordbox Inizio) to current playhead position"
                className="h-7 px-2 rounded border border-[#2B2F38] bg-[#22252C] text-[11px] font-medium text-[#D1D5DB] hover:bg-[#2A2E37] hover:text-white transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-amber-500"
              >
                Set 1.1
              </button>

              <div className="inline-flex items-center rounded border border-[#2B2F38] bg-[#141518] p-0.5 font-mono text-[11px]">
                <button
                  type="button"
                  onClick={(e) => handleNudgeDownbeat(e.shiftKey ? -1 : -10)}
                  title="Nudge beatgrid -10 ms (Shift-click: -1 ms)"
                  className="h-6 px-1.5 rounded text-[#D1D5DB] hover:bg-[#262A34] hover:text-white transition-colors"
                >
                  -10ms
                </button>
                <button
                  type="button"
                  onClick={(e) => handleNudgeDownbeat(e.shiftKey ? 1 : 10)}
                  title="Nudge beatgrid +10 ms (Shift-click: +1 ms)"
                  className="h-6 px-1.5 rounded text-[#D1D5DB] hover:bg-[#262A34] hover:text-white transition-colors"
                >
                  +10ms
                </button>
              </div>
            </div>
          </div>

          {/* Row 2: Pioneer Hardware Profile Verification & Guaranteed CDJ Exports */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-md border border-[#262932] bg-[#141518] px-3 py-2">
            <div className="flex flex-wrap items-center gap-2.5 min-w-0">
              <div
                role="group"
                aria-label="Pioneer CDJ hardware compatibility target"
                className="inline-flex items-center rounded border border-[#2B2F38] bg-[#1B1D22] p-0.5"
              >
                {(
                  [
                    { id: 'cdj-3000', label: 'CDJ-3000' },
                    { id: 'cdj-2000nxs2', label: 'NXS2 / XDJ' },
                    { id: 'cdj-2000nxs', label: 'NXS Legacy' },
                  ] as const
                ).map((hw) => {
                  const hwRes = cdjCompatibilityMap[hw.id];
                  const isSelected = targetCdjModel === hw.id;
                  return (
                    <button
                      key={hw.id}
                      type="button"
                      onClick={() => setTargetCdjModel(hw.id)}
                      aria-pressed={isSelected}
                      className={`h-7 px-2 inline-flex items-center gap-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-amber-500 ${
                        isSelected
                          ? 'bg-[#262A34] text-[#F3F4F6]'
                          : 'text-[#9CA3B2] hover:text-white'
                      }`}
                    >
                      {hwRes.status === 'compatible' ? (
                        <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                      ) : hwRes.status === 'warning' ? (
                        <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0" />
                      ) : (
                        <XCircle className="w-3 h-3 text-rose-400 shrink-0" />
                      )}
                      <span>{hw.label}</span>
                    </button>
                  );
                })}
              </div>

              <div className="text-xs min-w-0">
                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                  {activeCdjResult.status === 'compatible' ? (
                    <span className="font-medium text-emerald-400">
                      {CDJ_HARDWARE_PROFILES[targetCdjModel].label}: Playable
                    </span>
                  ) : activeCdjResult.status === 'warning' ? (
                    <span className="font-medium text-amber-400">
                      {CDJ_HARDWARE_PROFILES[targetCdjModel].label}: Warning
                    </span>
                  ) : (
                    <span className="font-medium text-rose-400">
                      {CDJ_HARDWARE_PROFILES[targetCdjModel].label}: Convert to PCM WAV
                    </span>
                  )}
                  <span className="text-[#6B7280]" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-[#9CA3B2] font-mono text-[11px]">
                    {cdjEntry.header.codecLabel}
                    {cdjEntry.header.sampleRateHz
                      ? ` · ${(cdjEntry.header.sampleRateHz / 1000).toFixed(1)} kHz`
                      : ''}
                    {parsedHeader ? ' (Header verified)' : ' (Metadata estimate)'}
                  </span>
                </div>
                {activeCdjResult.issues.length > 0 && (
                  <p className="text-[11px] text-[#9CA3B2] mt-0.5 truncate max-w-[460px]">
                    {activeCdjResult.issues[0].message}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setShowRbPanel((v) => !v)}
                aria-expanded={showRbPanel}
                title="Configure rekordbox 7 XML export path, key format, cues & import guide"
                className={`h-8 px-2 inline-flex items-center gap-1 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-amber-500 ${
                  showRbPanel
                    ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                    : 'border-[#2B2F38] bg-[#22252C] text-[#D1D5DB] hover:bg-[#2A2E37]'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Options</span>
              </button>

              <button
                type="button"
                onClick={handleExportRekordboxXml}
                className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md border border-[#2B2F38] bg-[#22252C] text-xs font-medium text-[#E5E7EB] hover:bg-[#2A2E37] hover:text-white transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-amber-500"
              >
                <FileCode2 className="w-3.5 h-3.5 text-amber-400" />
                <span>rekordbox 7 XML</span>
              </button>

              <div className="inline-flex items-center rounded-md border border-[#2B2F38] bg-[#1B1D22] overflow-hidden">
                <select
                  aria-label="CDJ WAV bit depth"
                  value={cdjWavBitDepth}
                  onChange={(e) => setCdjWavBitDepth(Number(e.target.value) as CdjWavBitDepth)}
                  className="h-8 bg-transparent pl-2 pr-1 text-[11px] font-mono text-[#D1D5DB] focus:outline-none cursor-pointer"
                >
                  <option value={24} className="bg-[#1B1D22]">
                    24-bit
                  </option>
                  <option value={16} className="bg-[#1B1D22]">
                    16-bit
                  </option>
                </select>
                <button
                  type="button"
                  onClick={handleExportCdjWav}
                  disabled={!hiResWave || isExportingWav}
                  title="Export strict stereo Integer PCM WAV (44.1/48 kHz) playable on all Pioneer CDJ & XDJ players"
                  className="h-8 px-2.5 inline-flex items-center gap-1.5 border-l border-[#2B2F38] bg-amber-500/15 text-xs font-medium text-amber-300 hover:bg-amber-500/25 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-amber-500"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{isExportingWav ? 'Encoding…' : 'CDJ WAV'}</span>
                </button>
              </div>
            </div>
          </div>

          {showRbPanel && (
            <div className="rounded-md border border-amber-500/30 bg-[#141518] p-3 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#252932] pb-1.5">
                <span className="font-medium text-[#F3F4F6]">
                  rekordbox 7 XML Export Options &amp; Import Guide
                </span>
                <span className="text-[11px] text-[#9CA3B2]">
                  XML ≠ direct CDJ USB export (Sync Manager required for PIONEER/ Device Library)
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-2.5">
                <label className="space-y-1 lg:col-span-2">
                  <span className="block text-[11px] text-[#9CA3B2]">
                    Absolute Base Folder Path (for Location URI)
                  </span>
                  <input
                    type="text"
                    value={rbBasePath}
                    onChange={(e) => setRbBasePath(e.target.value)}
                    placeholder="/Volumes/USB_STICK or D:\Music"
                    className="w-full h-7 rounded border border-[#2B2F38] bg-[#101217] px-2 font-mono text-[11px] text-[#F3F4F6] placeholder:text-[#555B66] focus:outline-none focus:ring-1 focus:ring-amber-500"
                  />
                  {rbSampleLocation && (
                    <span
                      className={`block font-mono text-[10px] truncate ${
                        rbSampleLocation.check.isAbsolute ? 'text-emerald-400' : 'text-amber-400'
                      }`}
                    >
                      {rbSampleLocation.loc}
                    </span>
                  )}
                </label>

                <label className="space-y-1">
                  <span className="block text-[11px] text-[#9CA3B2]">Key Format (Tonality)</span>
                  <select
                    aria-label="Track rekordbox XML key format"
                    value={rbKeyFormat}
                    onChange={(e) => setRbKeyFormat(e.target.value as RekordboxKeyFormat)}
                    className="w-full h-7 rounded border border-[#2B2F38] bg-[#101217] px-2 text-[11px] text-[#F3F4F6] focus:outline-none focus:ring-1 focus:ring-amber-500"
                  >
                    <option value="classic">Classic (Bm, F#m)</option>
                    <option value="camelot">Camelot (10A, 11A)</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="block text-[11px] text-[#9CA3B2]">
                    MP3 Padding Shift (ms){isMp3Track ? ' *' : ''}
                  </span>
                  <input
                    type="number"
                    min={-100}
                    max={100}
                    step={1}
                    value={rbMp3ShiftMs}
                    onChange={(e) =>
                      setRbMp3ShiftMs(Math.max(-100, Math.min(100, Number(e.target.value) || 0)))
                    }
                    className="w-full h-7 rounded border border-[#2B2F38] bg-[#101217] px-2 font-mono text-[11px] text-[#F3F4F6] focus:outline-none focus:ring-1 focus:ring-amber-500"
                  />
                </label>
              </div>

              <label className="inline-flex items-center gap-2 text-[11px] text-[#D1D5DB] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={rbDuplicateHotCues}
                  onChange={(e) => setRbDuplicateHotCues(e.target.checked)}
                  className="accent-amber-500 rounded"
                />
                <span>Mirror Hot Cues A–H as Memory Cues (Num=&quot;-1&quot;)</span>
              </label>

              {rbWarnings.length > 0 && (
                <div className="rounded border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 space-y-1">
                  {rbWarnings.map((warn, idx) => (
                    <div key={idx} className="flex items-start gap-2 text-[11px] text-amber-200">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                      <span>{warn}</span>
                    </div>
                  ))}
                </div>
              )}

              <ol className="list-decimal list-inside space-y-0.5 text-[11px] text-[#9CA3B2] border-t border-[#252932] pt-2">
                <li>rekordbox 7: <span className="text-[#E5E7EB]">View → Layout</span> → enable <span className="font-mono text-[#E5E7EB]">rekordbox xml</span>.</li>
                <li><span className="text-[#E5E7EB]">Preferences → Advanced → Database</span> → select the downloaded XML file.</li>
                <li>Reload <span className="font-mono text-[#E5E7EB]">rekordbox xml</span> → right-click playlist → <span className="text-[#E5E7EB]">Import Playlist</span>.</li>
                <li>Verify beatgrid (Bar 1.1) &amp; export via <span className="text-[#E5E7EB]">Sync Manager</span> to build <span className="font-mono text-[#E5E7EB]">PIONEER/</span> (FAT32/HFS+ required for NXS/NXS2).</li>
              </ol>
            </div>
          )}

          {cdjActionNotice && (
            <p className="text-xs text-amber-300/90 font-mono">{cdjActionNotice}</p>
          )}
        </div>
      )}

      {audioError && (
        <p role="alert" className="text-xs text-rose-400">
          {audioError}
        </p>
      )}
    </div>
  );
};
