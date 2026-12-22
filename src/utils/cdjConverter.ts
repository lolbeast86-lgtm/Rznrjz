import { encodeStereoWav } from './audioSeparator';

export type CdjWavBitDepth = 16 | 24;
export type CdjTargetSampleRate = 44100 | 48000;

export interface AudioBufferLike {
  sampleRate: number;
  numberOfChannels: number;
  length: number;
  duration: number;
  getChannelData(channel: number): Float32Array;
}

export interface CdjConvertedTrack {
  fileName: string;
  wavBytes: Uint8Array;
  blob: Blob;
  sampleRateHz: CdjTargetSampleRate;
  bitDepth: CdjWavBitDepth;
  durationSec: number;
}

/**
 * Selects the optimal Pioneer CDJ-safe sample rate without unnecessary resampling.
 * - Keeps 44.1 kHz sources at 44.1 kHz.
 * - Keeps 48 kHz sources and downsamples > 48 kHz (e.g. 88.2/96/192 kHz) to 48 kHz.
 * - Upsamples low-rate sources (< 44.1 kHz) to 44.1 kHz.
 */
export function pickCdjSampleRate(sourceSampleRateHz: number | null): CdjTargetSampleRate {
  if (sourceSampleRateHz === 44100) return 44100;
  if (sourceSampleRateHz !== null && sourceSampleRateHz > 0 && sourceSampleRateHz < 44100) {
    return 44100;
  }
  return 48000;
}

/**
 * Produces a CDJ-safe stereo pair from mono, stereo, or multichannel channel arrays.
 */
export function downmixToStereo(channels: Float32Array[]): {
  left: Float32Array;
  right: Float32Array;
} {
  if (channels.length === 0) {
    return { left: new Float32Array(0), right: new Float32Array(0) };
  }
  if (channels.length === 1) {
    return { left: channels[0], right: channels[0] };
  }
  if (channels.length === 2) {
    return { left: channels[0], right: channels[1] };
  }

  // Multichannel (>2ch) fold-down: L/R + equal-power center & balanced LFE/surround, normalized to prevent clipping
  let len = channels[0].length;
  for (let ch = 1; ch < channels.length; ch++) {
    if (channels[ch].length < len) len = channels[ch].length;
  }
  const left = new Float32Array(len);
  const right = new Float32Array(len);
  const is51 = channels.length === 6;
  const ch2 = channels[2]; // Center in 5.1 / 4.0 / 3.0 layouts
  const extraPerSide = is51
    ? 0.5 + 0.35 // LFE (0.5 equal L+R) + Ls/Rs (0.35 each)
    : Math.max(0, Math.ceil((channels.length - 3) / 2)) * 0.35;
  const scale = 1 / (1 + (ch2 ? 0.7071 : 0) + extraPerSide);

  for (let i = 0; i < len; i++) {
    let l = Number.isFinite(channels[0][i]) ? channels[0][i] : 0;
    let r = Number.isFinite(channels[1][i]) ? channels[1][i] : 0;
    if (ch2) {
      const c = (Number.isFinite(ch2[i]) ? ch2[i] : 0) * 0.7071;
      l += c;
      r += c;
    }
    if (is51) {
      // Standard 5.1 channel order: [L, R, C, LFE, Ls, Rs]
      const lfe = (Number.isFinite(channels[3][i]) ? channels[3][i] : 0) * 0.5;
      const ls = (Number.isFinite(channels[4][i]) ? channels[4][i] : 0) * 0.35;
      const rs = (Number.isFinite(channels[5][i]) ? channels[5][i] : 0) * 0.35;
      l += lfe + ls;
      r += lfe + rs;
    } else {
      for (let ch = 3; ch < channels.length; ch++) {
        const raw = channels[ch][i];
        const v = (Number.isFinite(raw) ? raw : 0) * 0.35;
        if (ch % 2 === 1) l += v;
        else r += v;
      }
    }
    left[i] = l * scale;
    right[i] = r * scale;
  }

  return { left, right };
}

/** Builds a clean filename for a converted CDJ-compatible PCM WAV export. */
export function makeCdjWavFileName(originalFileName: string, sampleRateHz: CdjTargetSampleRate, bitDepth: CdjWavBitDepth): string {
  const dot = originalFileName.lastIndexOf('.');
  const base = dot > 0 ? originalFileName.slice(0, dot) : originalFileName;
  const srTag = sampleRateHz === 44100 ? '44k1' : '48k';
  // Keep names concise & safe for older CDJ FAT32 filesystems
  const cleanBase = base
    .replace(/[<>:"/\\|?*]+/g, '_')
    .replace(/_CDJ_\d+bit_\d+k\d*$/i, '')
    .trim()
    .slice(0, 120);
  return `${cleanBase || 'track'}_CDJ_${bitDepth}bit_${srTag}.wav`;
}

/**
export interface AudioBufferLike {
  sampleRate: number;
  numberOfChannels: number;
  duration: number;
  length?: number;
  getChannelData(channel: number): Float32Array;
}

/**
 * High-quality bandlimited windowed-sinc resampling fallback with anti-aliasing filtering.
 * Used when OfflineAudioContext is unavailable (e.g. Node.js tests, background workers) or fails.
 * Guarantees that target sample rate and actual audio duration/pitch are 100% synchronized.
 */
export function resampleChannelsFallback(
  left: Float32Array,
  right: Float32Array,
  sourceSr: number,
  targetSr: number
): { left: Float32Array; right: Float32Array } {
  if (sourceSr === targetSr || left.length === 0) {
    return { left, right };
  }
  if (!Number.isFinite(sourceSr) || sourceSr <= 0 || !Number.isFinite(targetSr) || targetSr <= 0) {
    throw new Error(`Invalid sample rates for resampling: source=${sourceSr}, target=${targetSr}`);
  }

  const inLen = Math.min(left.length, right.length);
  const ratio = targetSr / sourceSr;
  const outLen = Math.max(1, Math.round(inLen * ratio));
  const outLeft = new Float32Array(outLen);
  const outRight = new Float32Array(outLen);

  // Bandlimiting cutoff: if downsampling, cut off at Nyquist of target rate; if upsampling, cut off at source rate.
  const isDownsampling = targetSr < sourceSr;
  const cutoff = isDownsampling ? (0.45 * targetSr) / sourceSr : 0.45;
  const halfFilterLen = isDownsampling
    ? Math.min(32, Math.max(8, Math.round(16 / ratio)))
    : 16;

  for (let j = 0; j < outLen; j++) {
    const t = j / ratio;
    const center = Math.floor(t);
    const minK = Math.max(0, center - halfFilterLen);
    const maxK = Math.min(inLen - 1, center + halfFilterLen);

    let sumL = 0;
    let sumR = 0;
    let weightSum = 0;

    for (let k = minK; k <= maxK; k++) {
      const diff = t - k;
      const x = diff * 2 * cutoff;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const winArg = (Math.PI * diff) / halfFilterLen;
      const window = Math.cos(winArg * 0.5) ** 2;
      const w = sinc * window;

      sumL += left[k] * w;
      sumR += right[k] * w;
      weightSum += w;
    }

    if (weightSum > 1e-6) {
      outLeft[j] = sumL / weightSum;
      outRight[j] = sumR / weightSum;
    } else {
      outLeft[j] = left[Math.min(inLen - 1, Math.round(t))];
      outRight[j] = right[Math.min(inLen - 1, Math.round(t))];
    }
  }

  return { left: outLeft, right: outRight };
}

/**
 * Re-encodes an AudioBuffer (or AudioBufferLike) into a strict standard integer PCM WAV
 * (RIFF WAVE, format=1, stereo, 16/24-bit, 44.1/48 kHz) guaranteed playable on all Pioneer CDJs/XDJs.
 * Guaranteed: If resampling is required, it is ALWAYS performed (via OfflineAudioContext or the sinc fallback);
 * it is NEVER skipped while writing mismatched sample rates into the WAV header.
 */
export async function encodeAudioBufferToCdjWav(
  decoded: AudioBuffer | AudioBufferLike,
  originalFileName: string,
  options?: {
    bitDepth?: CdjWavBitDepth;
    targetSampleRate?: CdjTargetSampleRate;
  }
): Promise<CdjConvertedTrack> {
  const bitDepth: CdjWavBitDepth = options?.bitDepth ?? 24;
  const targetSr: CdjTargetSampleRate =
    options?.targetSampleRate ?? pickCdjSampleRate(decoded.sampleRate);

  const rawChannels: Float32Array[] = [];
  for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
    rawChannels.push(decoded.getChannelData(ch));
  }
  let { left, right } = downmixToStereo(rawChannels);

  // Resample cleanly if source sample rate differs from target sample rate
  if (decoded.sampleRate !== targetSr) {
    let resampled = false;
    const OfflineCtx =
      typeof OfflineAudioContext !== 'undefined'
        ? OfflineAudioContext
        : typeof window !== 'undefined'
        ? (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
            .webkitOfflineAudioContext
        : undefined;

    if (OfflineCtx) {
      try {
        const targetFrames = Math.max(1, Math.round(decoded.duration * targetSr));
        const offline = new OfflineCtx(2, targetFrames, targetSr);
        const srcBuf = offline.createBuffer(2, left.length, decoded.sampleRate);
        srcBuf.copyToChannel(new Float32Array(left), 0);
        srcBuf.copyToChannel(new Float32Array(right), 1);

        const srcNode = offline.createBufferSource();
        srcNode.buffer = srcBuf;
        srcNode.connect(offline.destination);
        srcNode.start(0);

        const rendered = await offline.startRendering();
        left = rendered.getChannelData(0);
        right = rendered.getChannelData(1);
        resampled = true;
      } catch {
        // Fall back to standalone software sinc resampler below
        resampled = false;
      }
    }

    if (!resampled) {
      const fallback = resampleChannelsFallback(left, right, decoded.sampleRate, targetSr);
      left = fallback.left;
      right = fallback.right;
    }
  }

  const wavBytes = encodeStereoWav(left, right, targetSr, bitDepth);
  const wavArrayBuf = wavBytes.buffer.slice(
    wavBytes.byteOffset,
    wavBytes.byteOffset + wavBytes.byteLength
  ) as ArrayBuffer;
  const blob = new Blob([wavArrayBuf], { type: 'audio/wav' });
  const fileName = makeCdjWavFileName(originalFileName, targetSr, bitDepth);

  return {
    fileName,
    wavBytes,
    blob,
    sampleRateHz: targetSr,
    bitDepth,
    durationSec: left.length / targetSr,
  };
}

/**
 * Decodes any browser-supported audio file (32-bit float WAV, AIFC float, FLAC, 96 kHz,
 * MP3, M4A/AAC, OGG, multichannel) and re-encodes it as a strict standard integer PCM WAV
 * (RIFF WAVE, format=1, stereo, 16/24-bit, 44.1/48 kHz) playable on all Pioneer CDJs/XDJs.
 */
export async function convertAudioFileToCdjWav(
  file: File,
  options?: {
    bitDepth?: CdjWavBitDepth;
    targetSampleRate?: CdjTargetSampleRate;
  }
): Promise<CdjConvertedTrack> {
  const arrayBuffer = await file.arrayBuffer();

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();

  try {
    const decoded = await ctx.decodeAudioData(arrayBuffer);
    return await encodeAudioBufferToCdjWav(decoded, file.name, options);
  } finally {
    await ctx.close();
  }
}
