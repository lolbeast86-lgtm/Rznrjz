import { TimelineSection, TrackConfig } from '../types/analysis';
import {
  buildCuesFromTimeline,
  buildMemoryCuesFromTimeline,
  CdjCompatibilityResult,
  CdjModelId,
  evaluateCdjCompatibility,
  generateRekordboxXml,
  ParsedAudioHeader,
  RekordboxExportOptions,
  toCamelotKey,
  UsbTrackEntry,
} from './cdjCompatibility';
import { computeBeatTicksInWindow } from './cdjWaveform';

export interface WaveformViewport {
  /** Horizontal zoom factor (>= 1). 1 = entire track visible. */
  zoom: number;
  /** Left edge of the visible time window in seconds. */
  startSec: number;
}

export interface SubBeatTick {
  timeSec: number;
  isBar: boolean;
  barNumber: number;
  beatInBar: number;
  subdivision: 'bar' | 'beat' | 'half-beat';
}

export const MIN_WAVEFORM_ZOOM = 1;
export const MIN_VISIBLE_DURATION_SEC = 0.25;
export const MAX_ABSOLUTE_ZOOM = 2048;

export const ZOOM_PRESETS = [1, 2, 4, 8, 16, 32, 64, 128] as const;

/** Computes maximum useful horizontal zoom for a track so the user can inspect down to ~250 ms. */
export function computeMaxZoom(durationSec: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= MIN_VISIBLE_DURATION_SEC) {
    return MIN_WAVEFORM_ZOOM;
  }
  return Math.max(
    MIN_WAVEFORM_ZOOM,
    Math.min(MAX_ABSOLUTE_ZOOM, durationSec / MIN_VISIBLE_DURATION_SEC)
  );
}

/** Returns visible window length in seconds for the given track duration and zoom factor. */
export function getVisibleDuration(durationSec: number, zoom: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 0;
  const safeZoom = Math.max(MIN_WAVEFORM_ZOOM, Number.isFinite(zoom) ? zoom : MIN_WAVEFORM_ZOOM);
  return Math.min(durationSec, durationSec / safeZoom);
}

/** Clamps zoom and startSec strictly within valid track bounds. */
export function clampViewport(
  durationSec: number,
  zoom: number,
  startSec: number
): WaveformViewport {
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return { zoom: MIN_WAVEFORM_ZOOM, startSec: 0 };
  }
  const maxZoom = computeMaxZoom(durationSec);
  const clampedZoom = Math.max(
    MIN_WAVEFORM_ZOOM,
    Math.min(maxZoom, Number.isFinite(zoom) ? zoom : MIN_WAVEFORM_ZOOM)
  );
  const visibleDuration = getVisibleDuration(durationSec, clampedZoom);
  const maxStart = Math.max(0, durationSec - visibleDuration);
  const clampedStart = Math.max(0, Math.min(maxStart, Number.isFinite(startSec) ? startSec : 0));
  return { zoom: clampedZoom, startSec: clampedStart };
}

/**
 * Zooms horizontally while keeping the exact audio timestamp under `anchorFraction` (0..1)
 * visually anchored at the same pixel position.
 */
export function zoomViewportAroundAnchor(
  viewport: WaveformViewport,
  durationSec: number,
  nextZoom: number,
  anchorFraction = 0.5
): WaveformViewport {
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return { zoom: MIN_WAVEFORM_ZOOM, startSec: 0 };
  }
  const clampedAnchor = Math.max(0, Math.min(1, Number.isFinite(anchorFraction) ? anchorFraction : 0.5));
  const current = clampViewport(durationSec, viewport.zoom, viewport.startSec);
  const currentVisible = getVisibleDuration(durationSec, current.zoom);
  const anchorTime = current.startSec + clampedAnchor * currentVisible;

  const maxZoom = computeMaxZoom(durationSec);
  const targetZoom = Math.max(
    MIN_WAVEFORM_ZOOM,
    Math.min(maxZoom, Number.isFinite(nextZoom) ? nextZoom : MIN_WAVEFORM_ZOOM)
  );
  const targetVisible = getVisibleDuration(durationSec, targetZoom);
  const targetStart = anchorTime - clampedAnchor * targetVisible;

  return clampViewport(durationSec, targetZoom, targetStart);
}

/** Pans the viewport by a delta in seconds. */
export function panViewportBySec(
  viewport: WaveformViewport,
  durationSec: number,
  deltaSec: number
): WaveformViewport {
  const current = clampViewport(durationSec, viewport.zoom, viewport.startSec);
  return clampViewport(durationSec, current.zoom, current.startSec + deltaSec);
}

/** Pans the viewport by a fraction of the currently visible window width (e.g. -0.25 or +0.25). */
export function panViewportByFraction(
  viewport: WaveformViewport,
  durationSec: number,
  deltaFraction: number
): WaveformViewport {
  const current = clampViewport(durationSec, viewport.zoom, viewport.startSec);
  const visible = getVisibleDuration(durationSec, current.zoom);
  return clampViewport(durationSec, current.zoom, current.startSec + visible * deltaFraction);
}

/** Centers the current zoom window on a specific audio timestamp. */
export function centerViewportOnTime(
  viewport: WaveformViewport,
  durationSec: number,
  centerSec: number
): WaveformViewport {
  const current = clampViewport(durationSec, viewport.zoom, viewport.startSec);
  const visible = getVisibleDuration(durationSec, current.zoom);
  return clampViewport(durationSec, current.zoom, centerSec - visible * 0.5);
}

/**
 * Keeps the playhead visible when Follow mode is enabled (pages smoothly like a Pioneer CDJ view).
 */
export function ensureTimeVisibleInViewport(
  viewport: WaveformViewport,
  durationSec: number,
  timeSec: number,
  leadMarginFraction = 0.18
): WaveformViewport {
  const current = clampViewport(durationSec, viewport.zoom, viewport.startSec);
  if (current.zoom <= MIN_WAVEFORM_ZOOM + 1e-6) return current;
  const visible = getVisibleDuration(durationSec, current.zoom);
  const endSec = current.startSec + visible;
  const rightGuard = endSec - visible * 0.1;

  if (timeSec < current.startSec || timeSec > rightGuard) {
    return clampViewport(durationSec, current.zoom, timeSec - visible * leadMarginFraction);
  }
  return current;
}

/** Maps an audio timestamp (seconds) to an X pixel coordinate inside the waveform viewport. */
export function timeToCanvasX(
  timeSec: number,
  startSec: number,
  visibleDurationSec: number,
  widthPx: number
): number {
  if (visibleDurationSec <= 0 || widthPx <= 0) return 0;
  return ((timeSec - startSec) / visibleDurationSec) * widthPx;
}

/** Maps an X pixel coordinate inside the waveform viewport back to an audio timestamp (seconds). */
export function canvasXToTime(
  xPx: number,
  startSec: number,
  visibleDurationSec: number,
  widthPx: number
): number {
  if (visibleDurationSec <= 0 || widthPx <= 0) return startSec;
  const ratio = Math.max(0, Math.min(1, xPx / widthPx));
  return startSec + ratio * visibleDurationSec;
}

const RULER_STEPS_SEC = [
  0.01,
  0.025,
  0.05,
  0.1,
  0.25,
  0.5,
  1,
  2,
  5,
  10,
  15,
  30,
  60,
] as const;

/** Picks a clean, readable time-ruler grid spacing for the visible window duration. */
export function computeGridTimeStepSec(visibleDurationSec: number, targetTickCount = 8): number {
  if (!Number.isFinite(visibleDurationSec) || visibleDurationSec <= 0) return 1;
  const ideal = visibleDurationSec / Math.max(2, targetTickCount);
  for (const step of RULER_STEPS_SEC) {
    if (step >= ideal) return step;
  }
  return 60;
}

/** Formats ruler timestamps with millisecond precision when zoomed in for transient inspection. */
export function formatRulerTime(sec: number, stepSec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  if (stepSec < 0.1) {
    const wholeSec = Math.floor(rem);
    const ms = Math.round((rem - wholeSec) * 1000);
    const carrySec = ms === 1000 ? wholeSec + 1 : wholeSec;
    const finalMs = ms === 1000 ? 0 : ms;
    return `${mins}:${String(carrySec).padStart(2, '0')}.${String(finalMs).padStart(3, '0')}`;
  }
  if (stepSec < 1) {
    const wholeSec = Math.floor(rem);
    const tenths = Math.floor((rem - wholeSec) * 10 + 1e-6);
    return `${mins}:${String(wholeSec).padStart(2, '0')}.${tenths}`;
  }
  const wholeSec = Math.round(rem);
  const carryMin = wholeSec === 60 ? mins + 1 : mins;
  const finalSec = wholeSec === 60 ? 0 : wholeSec;
  return `${carryMin}:${String(finalSec).padStart(2, '0')}`;
}

/** Formats a window duration compactly for toolbar readouts (e.g. "420 ms", "3.8 s", "4:16"). */
export function formatWindowDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0 ms';
  if (sec < 1) return `${Math.round(sec * 1000)} ms`;
  if (sec < 10) return `${sec.toFixed(2)} s`;
  if (sec < 60) return `${sec.toFixed(1)} s`;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Generates Pioneer CDJ beatgrid markers (Bar 1.1, Beats 1.2–1.4, and optional 1/2-beat offbeat subdivisions)
 * within the currently visible waveform viewport.
 */
export function computeCdjBeatgridTicks(
  bpm: number,
  downbeatOffsetSec: number,
  windowStartSec: number,
  windowEndSec: number,
  durationSec: number,
  includeHalfBeats: boolean
): SubBeatTick[] {
  const clampedEnd = Math.min(windowEndSec, durationSec);
  const baseTicks = computeBeatTicksInWindow(
    bpm,
    downbeatOffsetSec,
    windowStartSec,
    clampedEnd,
    durationSec
  ).filter((t) => t.timeSec >= windowStartSec - 1e-6 && t.timeSec <= clampedEnd + 1e-6);

  const out: SubBeatTick[] = [];
  const halfBeatSec = bpm > 0 ? 30 / bpm : 0;

  for (const tick of baseTicks) {
    out.push({
      timeSec: tick.timeSec,
      isBar: tick.isBar,
      barNumber: tick.barNumber,
      beatInBar: tick.beatInBar,
      subdivision: tick.isBar ? 'bar' : 'beat',
    });

    if (includeHalfBeats && halfBeatSec > 0) {
      const halfTime = tick.timeSec + halfBeatSec;
      if (halfTime >= windowStartSec && halfTime <= clampedEnd) {
        out.push({
          timeSec: halfTime,
          isBar: false,
          barNumber: tick.barNumber,
          beatInBar: tick.beatInBar,
          subdivision: 'half-beat',
        });
      }
    }
  }

  // Also check if a half-beat precedes the first beat inside the visible window
  if (includeHalfBeats && halfBeatSec > 0 && baseTicks.length > 0) {
    const prevHalf = baseTicks[0].timeSec - halfBeatSec;
    if (prevHalf >= windowStartSec && prevHalf >= 0 && prevHalf <= clampedEnd) {
      out.unshift({
        timeSec: prevHalf,
        isBar: false,
        barNumber: baseTicks[0].barNumber,
        beatInBar: baseTicks[0].beatInBar,
        subdivision: 'half-beat',
      });
    }
  }

  return out;
}

function inferExtensionWithDot(fileName: string, mimeType: string): string {
  const dot = fileName.lastIndexOf('.');
  if (dot >= 0 && dot < fileName.length - 1) {
    return fileName.slice(dot).toLowerCase();
  }
  const lowerMime = (mimeType || '').toLowerCase();
  if (lowerMime.includes('wav')) return '.wav';
  if (lowerMime.includes('aiff')) return '.aiff';
  if (lowerMime.includes('flac')) return '.flac';
  if (lowerMime.includes('mpeg') || lowerMime.includes('mp3')) return '.mp3';
  if (lowerMime.includes('mp4') || lowerMime.includes('aac') || lowerMime.includes('m4a')) return '.m4a';
  if (lowerMime.includes('ogg')) return '.ogg';
  return '.wav';
}

function inferBitDepthFromConfig(bitDepth: TrackConfig['bitDepth']): {
  bits: number | null;
  isFloat: boolean;
} {
  if (bitDepth === '16-bit') return { bits: 16, isFloat: false };
  if (bitDepth === '24-bit') return { bits: 24, isFloat: false };
  if (bitDepth === '32-bit float') return { bits: 32, isFloat: true };
  return { bits: null, isFloat: false };
}

function buildFallbackHeaderFromConfig(config: TrackConfig, ext: string): ParsedAudioHeader {
  const audioInfo = config.audioInfo;
  const configBits = inferBitDepthFromConfig(config.bitDepth);
  const sampleRateHz = audioInfo.sampleRate || config.sampleRate || 44100;
  const channels = audioInfo.channels || 2;
  const bitrateKbps = audioInfo.bitrateKbps ?? null;

  if (ext === '.wav') {
    return {
      format: 'WAV',
      codecLabel: configBits.isFloat
        ? 'WAV IEEE 32-bit Float (Metadata)'
        : `WAV PCM ${configBits.bits ?? 24}-bit (Metadata)`,
      sampleRateHz,
      channels,
      bitDepth: configBits.bits,
      bitrateKbps,
      isFloatPcm: configBits.isFloat,
      isExtensibleWav: false,
    };
  }
  if (ext === '.aiff' || ext === '.aif') {
    return {
      format: 'AIFF',
      codecLabel: configBits.isFloat
        ? 'AIFC Float PCM (Metadata)'
        : `AIFF PCM ${configBits.bits ?? 24}-bit (Metadata)`,
      sampleRateHz,
      channels,
      bitDepth: configBits.bits,
      bitrateKbps,
      isFloatPcm: configBits.isFloat,
      isExtensibleWav: false,
    };
  }
  if (ext === '.flac') {
    return {
      format: 'FLAC',
      codecLabel: `FLAC ${configBits.bits ?? 24}-bit (Metadata)`,
      sampleRateHz,
      channels,
      bitDepth: configBits.bits,
      bitrateKbps,
      isFloatPcm: false,
      isExtensibleWav: false,
    };
  }
  if (ext === '.mp3') {
    return {
      format: 'MP3',
      codecLabel: bitrateKbps ? `MP3 ${bitrateKbps} kbps` : 'MP3',
      sampleRateHz,
      channels,
      bitDepth: null,
      bitrateKbps,
      isFloatPcm: false,
      isExtensibleWav: false,
    };
  }
  if (ext === '.m4a' || ext === '.aac') {
    return {
      format: 'M4A/AAC',
      codecLabel: 'M4A / AAC',
      sampleRateHz,
      channels,
      bitDepth: null,
      bitrateKbps,
      isFloatPcm: false,
      isExtensibleWav: false,
    };
  }
  return {
    format: 'UNKNOWN',
    codecLabel: ext.replace('.', '').toUpperCase() || 'Unknown',
    sampleRateHz,
    channels,
    bitDepth: null,
    bitrateKbps,
    isFloatPcm: false,
    isExtensibleWav: false,
  };
}

/**
 * Builds a verified Pioneer CDJ / rekordbox UsbTrackEntry directly from TrackAnalysis state
 * (including snapped beatgrid offset `Inizio`, Hot Cues A–H, Memory Cues, Camelot key, and optional
 * inspected binary header metadata).
 */
export function buildTrackCdjEntry(
  config: TrackConfig,
  timeline: TimelineSection[],
  parsedHeader: ParsedAudioHeader | null,
  overrideDownbeatSec?: number,
  targetModel: CdjModelId = 'cdj-3000'
): UsbTrackEntry {
  const audioInfo = config.audioInfo;
  const fileName = audioInfo.fileName || `${config.trackTitle || 'Track'}.wav`;
  const relativePath = fileName;
  const extension = inferExtensionWithDot(fileName, audioInfo.mimeType);

  const fallbackHeader = buildFallbackHeaderFromConfig(config, extension);
  const headerVerified = parsedHeader !== null;
  const header: ParsedAudioHeader = parsedHeader
    ? {
        ...parsedHeader,
        sampleRateHz: parsedHeader.sampleRateHz ?? fallbackHeader.sampleRateHz,
        channels: parsedHeader.channels ?? fallbackHeader.channels,
        bitrateKbps: parsedHeader.bitrateKbps ?? fallbackHeader.bitrateKbps,
      }
    : fallbackHeader;

  const sizeBytes = audioInfo.fileSizeBytes || 0;
  const compatibility = evaluateCdjCompatibility(
    fileName,
    relativePath,
    sizeBytes,
    header,
    targetModel,
    headerVerified
  );

  const downbeatOffsetSec =
    overrideDownbeatSec !== undefined
      ? overrideDownbeatSec
      : audioInfo.tempoAnalysis?.downbeatOffsetSec ?? config.preRollSeconds ?? 0;

  const keyLabel = `${config.keyRoot} ${config.keyScale}`;
  const camelotKey = toCamelotKey(config.keyRoot, config.keyScale);

  return {
    id: config.id || 'track-analysis-current',
    fileName,
    relativePath,
    extension,
    sizeBytes,
    header,
    compatibility,
    headerVerified,
    title: config.trackTitle || null,
    artist: config.artistOrProject || null,
    timeSignature: config.timeSignature || '4/4',
    analyzed: true,
    durationSec: audioInfo.durationSec || 0,
    bpm: config.bpm,
    bpmConfidence: audioInfo.tempoAnalysis?.confidence ?? 1,
    downbeatOffsetSec: Math.max(0, downbeatOffsetSec),
    keyLabel,
    camelotKey,
    integratedLufs: audioInfo.integratedLufs ?? null,
    truePeakDbtp: audioInfo.truePeakDbtp ?? null,
    samplePeakDbfs: audioInfo.samplePeakDbfs ?? audioInfo.peakDbfs ?? null,
    stereoCorrelation: audioInfo.stereoCorrelation ?? null,
    cues: buildCuesFromTimeline(timeline),
    memoryCues: buildMemoryCuesFromTimeline(timeline, 10),
  };
}

/** Evaluates compatibility against all three Pioneer CDJ hardware generations simultaneously. */
export function evaluateTrackForAllCdjs(
  entry: UsbTrackEntry
): Record<CdjModelId, CdjCompatibilityResult> {
  const verification =
    entry.compatibility?.verificationLevel ??
    (entry.headerVerified ? 'header-verified' : 'metadata-estimate');
  return {
    'cdj-3000': evaluateCdjCompatibility(
      entry.fileName,
      entry.relativePath,
      entry.sizeBytes,
      entry.header,
      'cdj-3000',
      verification
    ),
    'cdj-2000nxs2': evaluateCdjCompatibility(
      entry.fileName,
      entry.relativePath,
      entry.sizeBytes,
      entry.header,
      'cdj-2000nxs2',
      verification
    ),
    'cdj-2000nxs': evaluateCdjCompatibility(
      entry.fileName,
      entry.relativePath,
      entry.sizeBytes,
      entry.header,
      'cdj-2000nxs',
      verification
    ),
  };
}

/** Generates a Pioneer rekordbox-importable XML containing exact BPM, Inizio beatgrid, key, Hot Cues A–H, and up to 10 Memory Cues. */
export function generateTrackRekordboxXml(
  entry: UsbTrackEntry,
  playlistName = 'TrackSpec Pioneer CDJ Export',
  options?: RekordboxExportOptions
): string {
  return generateRekordboxXml([entry], playlistName, options);
}
