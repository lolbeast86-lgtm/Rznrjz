import type { TimelineSection } from '../types/analysis';

export type CdjModelId = 'cdj-3000' | 'cdj-2000nxs2' | 'cdj-2000nxs';

export interface CdjHardwareProfile {
  id: CdjModelId;
  label: string;
  shortLabel: string;
  supportedExtensions: string[];
  maxSampleRateHz: number;
  maxBitDepthPcm: number;
  allowsFloatWav: boolean;
  allowsFlac: boolean;
  allowsAlac: boolean;
  notes: string;
}

export const CDJ_HARDWARE_PROFILES: Record<CdjModelId, CdjHardwareProfile> = {
  'cdj-3000': {
    id: 'cdj-3000',
    label: 'Pioneer CDJ-3000',
    shortLabel: 'CDJ-3000',
    supportedExtensions: ['.wav', '.aiff', '.aif', '.mp3', '.aac', '.m4a', '.flac'],
    maxSampleRateHz: 96000,
    maxBitDepthPcm: 24,
    allowsFloatWav: false,
    allowsFlac: true,
    allowsAlac: true,
    notes: 'Supports WAV/AIFF/FLAC/ALAC up to 24-bit / 96 kHz, MP3, AAC. 32-bit float WAV is NOT supported.',
  },
  'cdj-2000nxs2': {
    id: 'cdj-2000nxs2',
    label: 'CDJ-2000NXS2 / XDJ-1000MK2 / XDJ-RX3',
    shortLabel: 'NXS2 / XDJ',
    supportedExtensions: ['.wav', '.aiff', '.aif', '.mp3', '.aac', '.m4a', '.flac'],
    maxSampleRateHz: 96000,
    maxBitDepthPcm: 24,
    allowsFloatWav: false,
    allowsFlac: true,
    allowsAlac: true,
    notes: 'Supports WAV/AIFF/FLAC/ALAC up to 24-bit / 96 kHz, MP3, AAC. 32-bit float WAV is NOT supported.',
  },
  'cdj-2000nxs': {
    id: 'cdj-2000nxs',
    label: 'CDJ-2000NXS / CDJ-900NXS (Legacy)',
    shortLabel: 'NXS (Legacy)',
    supportedExtensions: ['.wav', '.aiff', '.aif', '.mp3', '.aac', '.m4a'],
    maxSampleRateHz: 48000,
    maxBitDepthPcm: 24,
    allowsFloatWav: false,
    allowsFlac: false,
    allowsAlac: false,
    notes: 'No FLAC/ALAC and max 48 kHz / 24-bit PCM WAV/AIFF. Convert FLAC or 96 kHz files for guaranteed playback.',
  },
};

export interface ParsedAudioHeader {
  format: 'WAV' | 'AIFF' | 'FLAC' | 'MP3' | 'M4A/AAC' | 'UNKNOWN';
  codecLabel: string;
  sampleRateHz: number | null;
  channels: number | null;
  bitDepth: number | null;
  bitrateKbps: number | null;
  isFloatPcm: boolean;
  isExtensibleWav: boolean;
}

export type CompatibilitySeverity = 'ok' | 'warning' | 'error';

export interface CompatibilityCheckIssue {
  severity: CompatibilitySeverity;
  code: string;
  message: string;
}

export type CdjVerificationStatus = 'header-verified' | 'metadata-estimate' | 'unverified';

export interface CdjCompatibilityResult {
  status: 'compatible' | 'warning' | 'incompatible';
  verificationLevel: CdjVerificationStatus;
  issues: CompatibilityCheckIssue[];
}

export interface CdjCuePoint {
  name: string;
  timeSec: number;
  category: TimelineSection['category'];
  hotCueIndex: number; // 0=A, 1=B, 2=C...
  colorRgb: [number, number, number];
}

export interface CdjMemoryCuePoint {
  name: string;
  timeSec: number;
  category: TimelineSection['category'];
  colorRgb?: [number, number, number];
}

export type RekordboxKeyFormat = 'camelot' | 'classic';

export interface RekordboxExportOptions {
  /** Optional absolute OS base path (e.g. "/Volumes/USB_STICK" or "D:\\Music"). */
  baseDirectoryPath?: string;
  /** Musical key encoding in <TRACK Tonality="..."> (default 'camelot' for backwards compatibility). */
  keyFormat?: RekordboxKeyFormat;
  /** Target Pioneer CDJ model (influences hardware compatibility & max memory cues guidance). */
  targetModel?: CdjModelId;
  /** Mirror Hot Cues A-H into Memory Cues (Num="-1") for legacy deck usability (default true). */
  duplicateHotCuesAsMemoryCues?: boolean;
  /** Max Memory Cues emitted per track (default 10 per Pioneer CDJ spec, clamped 0..10). */
  maxMemoryCues?: number;
  /** Optional manual MP3 encoder padding compensation in milliseconds (clamped -100..+100 ms). */
  mp3OffsetCompensationMs?: number;
}

export interface UsbTrackEntry {
  id: string;
  fileName: string;
  relativePath: string;
  extension: string;
  sizeBytes: number;
  header: ParsedAudioHeader;
  compatibility: CdjCompatibilityResult;
  /** True when `header` was parsed from actual binary audio bytes (false = inferred from config metadata). */
  headerVerified?: boolean;
  /** Optional explicit track metadata (takes precedence over filename splitting in rekordbox XML). */
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  genre?: string | null;
  /** Optional musical time signature (e.g. '4/4', '3/4', '6/8') emitted to <TEMPO Metro="...">. */
  timeSignature?: string | null;
  // Populated after running full DSP analysis on the track
  analyzed: boolean;
  durationSec: number | null;
  bpm: number | null;
  bpmConfidence: number | null;
  downbeatOffsetSec: number | null;
  keyLabel: string | null;
  camelotKey: string | null;
  integratedLufs: number | null;
  truePeakDbtp: number | null;
  samplePeakDbfs: number | null;
  stereoCorrelation: number | null;
  cues: CdjCuePoint[];
  /** Optional separate list of Memory Cues (up to 10) for tracks with > 8 timeline sections. */
  memoryCues?: CdjMemoryCuePoint[];
}

const CAMELOT_MINOR: Record<string, string> = {
  'G#': '1A', 'Ab': '1A',
  'D#': '2A', 'Eb': '2A',
  'A#': '3A', 'Bb': '3A',
  'F': '4A',
  'C': '5A',
  'G': '6A',
  'D': '7A',
  'A': '8A',
  'E': '9A',
  'B': '10A',
  'F#': '11A', 'Gb': '11A',
  'C#': '12A', 'Db': '12A',
};

const CAMELOT_MAJOR: Record<string, string> = {
  'B': '1B',
  'F#': '2B', 'Gb': '2B',
  'C#': '3B', 'Db': '3B',
  'G#': '4B', 'Ab': '4B',
  'D#': '5B', 'Eb': '5B',
  'A#': '6B', 'Bb': '6B',
  'F': '7B',
  'C': '8B',
  'G': '9B',
  'D': '10B',
  'A': '11B',
  'E': '12B',
};

const CLASSIC_ROOT_MAP: Record<string, string> = {
  C: 'C',
  'C#': 'C#',
  Db: 'Db',
  D: 'D',
  'D#': 'Eb',
  Eb: 'Eb',
  E: 'E',
  F: 'F',
  'F#': 'F#',
  Gb: 'Gb',
  G: 'G',
  'G#': 'Ab',
  Ab: 'Ab',
  A: 'A',
  'A#': 'Bb',
  Bb: 'Bb',
  B: 'B',
};

function normalizeNoteRoot(root: string): string {
  const trimmed = (root || '').trim();
  if (!trimmed) return '';
  const first = trimmed[0].toUpperCase();
  const accidental = trimmed.slice(1).replace('♯', '#').replace('♭', 'b');
  return `${first}${accidental}`;
}

/**
 * Classifies musical scales/modes accurately into minor-third vs major-third families.
 * Minor-family modes include Minor, Phrygian, Dorian, Aeolian, and Locrian.
 */
export function isMinorFamilyScale(scale: string): boolean {
  const lower = (scale || '').trim().toLowerCase();
  return (
    lower.includes('min') ||
    lower.includes('phryg') ||
    lower.includes('dorian') ||
    lower.includes('aeol') ||
    lower.includes('locr')
  );
}

export function toCamelotKey(root: string, scale: string): string | null {
  const cleanRoot = normalizeNoteRoot(root);
  if (!cleanRoot) return null;
  const map = isMinorFamilyScale(scale) ? CAMELOT_MINOR : CAMELOT_MAJOR;
  return map[cleanRoot] ?? null;
}

/**
 * Converts a root + scale pair to rekordbox-native Classic musical key notation
 * (e.g. "B" + "Minor" -> "Bm", "F#" + "Phrygian" -> "F#m", "G" + "Major" -> "G").
 */
export function toClassicRekordboxKey(root: string, scale: string): string | null {
  const cleanRoot = normalizeNoteRoot(root);
  const mappedRoot = CLASSIC_ROOT_MAP[cleanRoot];
  if (!mappedRoot) return null;
  return isMinorFamilyScale(scale) ? `${mappedRoot}m` : mappedRoot;
}

function parseKeyLabelParts(keyLabel: string | null | undefined): { root: string; scale: string } | null {
  if (!keyLabel) return null;
  const trimmed = keyLabel.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/\s+/);
  if (parts.length >= 2) {
    return { root: parts[0], scale: parts.slice(1).join(' ') };
  }
  const m = /^([A-Ga-g][#b♯♭]?)(m|min|minor)?$/i.exec(trimmed);
  if (!m) return null;
  return { root: m[1], scale: m[2] ? 'Minor' : 'Major' };
}

function readAscii(view: DataView, offset: number, len: number): string {
  let s = '';
  const max = Math.min(view.byteLength, offset + len);
  for (let i = offset; i < max; i++) {
    s += String.fromCharCode(view.getUint8(i));
  }
  return s;
}

/** Parses 80-bit IEEE 754 extended float (used for AIFF sample rate). */
function readIeee80Extended(view: DataView, offset: number): number {
  if (offset + 10 > view.byteLength) return 0;
  const exp = ((view.getUint8(offset) & 0x7f) << 8) | view.getUint8(offset + 1);
  const hiMant = view.getUint32(offset + 2, false);
  const loMant = view.getUint32(offset + 6, false);
  if (exp === 0x7fff) return 0; // NaN / Infinity
  if (exp === 0 && hiMant === 0 && loMant === 0) return 0;
  const exponent = exp - 16383;
  const f = hiMant * Math.pow(2, exponent - 31) + loMant * Math.pow(2, exponent - 63);
  if (!Number.isFinite(f) || f <= 0 || f > 384000) return 0;
  return Math.round(f);
}

const MP3_BITRATES_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MP3_BITRATES_V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const MP3_SR_V1 = [44100, 48000, 32000, 0];
const MP3_SR_V2 = [22050, 24000, 16000, 0];
const MP3_SR_V25 = [11025, 12000, 8000, 0];

/** Returns the byte offset right after an ID3v2 header (including optional footer), or null if none. */
export function readId3v2EndOffset(bytes: Uint8Array): number | null {
  if (bytes.byteLength < 10) return null;
  if (bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return null; // "ID3"
  const flags = bytes[5];
  const size =
    ((bytes[6] & 0x7f) << 21) |
    ((bytes[7] & 0x7f) << 14) |
    ((bytes[8] & 0x7f) << 7) |
    (bytes[9] & 0x7f);
  const footer = (flags & 0x10) !== 0 ? 10 : 0;
  return 10 + size + footer;
}

/**
 * Parses an MPEG Layer III frame header starting from the beginning of `bytes`.
 * Used both by inspectAudioHeaderBytes and when jumping past oversized ID3v2 album art.
 */
export function parseMp3FrameHeader(bytes: Uint8Array, startOff = 0): ParsedAudioHeader | null {
  const scanLimit = Math.min(bytes.byteLength - 4, startOff + 32768);
  for (let i = Math.max(0, startOff); i < scanLimit; i++) {
    const b0 = bytes[i];
    const b1 = bytes[i + 1];
    if (b0 === 0xff && (b1 & 0xe0) === 0xe0) {
      const verBits = (b1 >> 3) & 0x03;
      const layerBits = (b1 >> 1) & 0x03;
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      const brIdx = (b2 >> 4) & 0x0f;
      const srIdx = (b2 >> 2) & 0x03;
      const chMode = (b3 >> 6) & 0x03;
      if (verBits === 1 || layerBits !== 1 || brIdx === 0 || brIdx === 15 || srIdx === 3) {
        continue;
      }
      const bitrateKbps =
        verBits === 3 ? MP3_BITRATES_V1_L3[brIdx] : MP3_BITRATES_V2_L3[brIdx];
      const sampleRateHz =
        verBits === 3 ? MP3_SR_V1[srIdx] : verBits === 2 ? MP3_SR_V2[srIdx] : MP3_SR_V25[srIdx];
      const channels = chMode === 3 ? 1 : 2;
      return {
        format: 'MP3',
        codecLabel: `MP3 ${bitrateKbps} kbps`,
        sampleRateHz,
        channels,
        bitDepth: null,
        bitrateKbps,
        isFloatPcm: false,
        isExtensibleWav: false,
      };
    }
  }
  return null;
}

/**
 * Fast zero-decode binary header inspector for WAV, AIFF, FLAC, MP3, and M4A/AAC.
 * Reads only the initial header bytes (~64 KB max) so scanning large USB sticks is near-instant.
 */
export function inspectAudioHeaderBytes(bytes: Uint8Array, fileName: string): ParsedAudioHeader {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ext = fileName.slice(Math.max(0, fileName.lastIndexOf('.'))).toLowerCase();

  // WAV (RIFF / WAVE)
  if (bytes.byteLength >= 44 && readAscii(view, 0, 4) === 'RIFF' && readAscii(view, 8, 4) === 'WAVE') {
    let off = 12;
    while (off + 8 <= view.byteLength) {
      const chunkId = readAscii(view, off, 4);
      const chunkSize = view.getUint32(off + 4, true);
      if (chunkId === 'fmt ' && off + 24 <= view.byteLength) {
        const audioFormat = view.getUint16(off + 8, true);
        const channels = view.getUint16(off + 10, true);
        const sampleRateHz = view.getUint32(off + 12, true);
        const byteRate = view.getUint32(off + 16, true);
        const bitDepth = view.getUint16(off + 22, true);
        let isFloat = audioFormat === 3;
        const isExt = audioFormat === 65534;
        if (isExt && chunkSize >= 40 && off + 34 <= view.byteLength) {
          const subFormat = view.getUint16(off + 32, true);
          if (subFormat === 3) isFloat = true;
        }
        return {
          format: 'WAV',
          codecLabel: isFloat ? `WAV ${bitDepth}-bit Float` : `WAV ${bitDepth}-bit PCM`,
          sampleRateHz,
          channels,
          bitDepth,
          bitrateKbps: byteRate > 0 ? Math.round((byteRate * 8) / 1000) : null,
          isFloatPcm: isFloat,
          isExtensibleWav: isExt,
        };
      }
      off += 8 + chunkSize + (chunkSize % 2);
      if (chunkSize === 0) break;
    }
  }

  // AIFF / AIFC (FORM)
  if (bytes.byteLength >= 30 && readAscii(view, 0, 4) === 'FORM') {
    const formType = readAscii(view, 8, 4);
    if (formType === 'AIFF' || formType === 'AIFC') {
      let off = 12;
      while (off + 8 <= view.byteLength) {
        const chunkId = readAscii(view, off, 4);
        const chunkSize = view.getUint32(off + 4, false);
        if (chunkId === 'COMM' && off + 26 <= view.byteLength) {
          const channels = view.getUint16(off + 8, false);
          const bitDepth = view.getUint16(off + 14, false);
          const sampleRateHz = readIeee80Extended(view, off + 16);
          const compType =
            formType === 'AIFC' && off + 30 <= view.byteLength ? readAscii(view, off + 26, 4) : '';
          const isFloat = compType === 'fl32' || compType === 'FL32' || compType === 'fl64' || compType === 'FL64';
          const bitrateKbps =
            sampleRateHz && channels && bitDepth
              ? Math.round((sampleRateHz * channels * bitDepth) / 1000)
              : null;
          return {
            format: 'AIFF',
            codecLabel: isFloat ? `${formType} ${bitDepth}-bit Float` : `${formType} ${bitDepth}-bit`,
            sampleRateHz: sampleRateHz || null,
            channels,
            bitDepth,
            bitrateKbps,
            isFloatPcm: isFloat,
            isExtensibleWav: false,
          };
        }
        off += 8 + chunkSize + (chunkSize % 2);
        if (chunkSize === 0) break;
      }
    }
  }

  // FLAC (fLaC STREAMINFO)
  if (bytes.byteLength >= 42 && readAscii(view, 0, 4) === 'fLaC') {
    const sr =
      (view.getUint8(18) << 12) |
      (view.getUint8(19) << 4) |
      ((view.getUint8(20) & 0xf0) >> 4);
    const channels = ((view.getUint8(20) & 0x0e) >> 1) + 1;
    const bitDepth =
      (((view.getUint8(20) & 0x01) << 4) | ((view.getUint8(21) & 0xf0) >> 4)) + 1;
    return {
      format: 'FLAC',
      codecLabel: `FLAC ${bitDepth}-bit`,
      sampleRateHz: sr || null,
      channels,
      bitDepth,
      bitrateKbps: null,
      isFloatPcm: false,
      isExtensibleWav: false,
    };
  }

  // M4A / AAC (MP4 box)
  if (bytes.byteLength >= 12 && readAscii(view, 4, 4) === 'ftyp') {
    const brand = readAscii(view, 8, 4).trim();
    return {
      format: 'M4A/AAC',
      codecLabel: brand === 'M4A' ? 'M4A (AAC/ALAC)' : `MP4 Audio (${brand})`,
      sampleRateHz: null,
      channels: null,
      bitDepth: null,
      bitrateKbps: null,
      isFloatPcm: false,
      isExtensibleWav: false,
    };
  }

  // MP3 (skip ID3v2 tag if present, find MPEG frame sync)
  if (ext === '.mp3' || (bytes.byteLength >= 4 && readAscii(view, 0, 3) === 'ID3')) {
    const id3End = readId3v2EndOffset(bytes);
    const startOff = id3End ?? 0;
    const parsed = parseMp3FrameHeader(bytes, startOff);
    if (parsed) return parsed;
    return {
      format: 'MP3',
      codecLabel: 'MP3',
      sampleRateHz: null,
      channels: null,
      bitDepth: null,
      bitrateKbps: null,
      isFloatPcm: false,
      isExtensibleWav: false,
    };
  }

  return {
    format: 'UNKNOWN',
    codecLabel: ext ? ext.toUpperCase().replace('.', '') : 'Unknown',
    sampleRateHz: null,
    channels: null,
    bitDepth: null,
    bitrateKbps: null,
    isFloatPcm: false,
    isExtensibleWav: false,
  };
}

/**
 * Evaluates a track against official Pioneer CDJ/XDJ compatibility rules.
 */
export function evaluateCdjCompatibility(
  fileName: string,
  relativePath: string,
  sizeBytes: number,
  header: ParsedAudioHeader,
  modelId: CdjModelId,
  verificationLevelOrVerified?: CdjVerificationStatus | boolean
): CdjCompatibilityResult {
  const profile = CDJ_HARDWARE_PROFILES[modelId];
  const ext = fileName.slice(Math.max(0, fileName.lastIndexOf('.'))).toLowerCase();
  const issues: CompatibilityCheckIssue[] = [];

  const verificationLevel: CdjVerificationStatus =
    verificationLevelOrVerified === true || verificationLevelOrVerified === 'header-verified'
      ? 'header-verified'
      : verificationLevelOrVerified === false || verificationLevelOrVerified === 'metadata-estimate'
      ? 'metadata-estimate'
      : 'unverified';

  if (verificationLevel === 'metadata-estimate') {
    issues.push({
      severity: 'ok',
      code: 'verification-metadata-estimate',
      message: 'Compatibility evaluated from track metadata estimate. Binary audio header was not inspected.',
    });
  } else if (verificationLevel === 'unverified') {
    issues.push({
      severity: 'warning',
      code: 'verification-unverified',
      message: 'Track compatibility is unverified. Inspect audio header or upload file before CDJ USB export.',
    });
  }

  if (!profile.supportedExtensions.includes(ext)) {
    issues.push({
      severity: 'error',
      code: 'unsupported-format',
      message: `${ext || 'Format'} is not supported on ${profile.shortLabel}.`,
    });
  }

  if (header.format === 'FLAC' && !profile.allowsFlac) {
    issues.push({
      severity: 'error',
      code: 'flac-unsupported',
      message: `FLAC is not playable on ${profile.shortLabel}. Convert to WAV/AIFF (16/24-bit, 44.1/48 kHz).`,
    });
  }

  if ((header.format === 'M4A/AAC' || ext === '.m4a') && !profile.allowsAlac) {
    issues.push({
      severity: 'warning',
      code: 'alac-possible-unsupported',
      message: `.m4a may contain Apple Lossless (ALAC), which is not playable on ${profile.shortLabel}. Convert to WAV/AIFF (16/24-bit) or verify AAC encoding.`,
    });
  }

  if (
    header.isFloatPcm ||
    ((header.format === 'WAV' || header.format === 'AIFF') &&
      header.bitDepth !== null &&
      header.bitDepth > 24)
  ) {
    issues.push({
      severity: 'error',
      code: 'bit-depth-unsupported',
      message: `${header.codecLabel} is NOT supported on Pioneer CDJs. Re-export as 16-bit or 24-bit PCM.`,
    });
  }

  if (header.sampleRateHz !== null) {
    if (header.sampleRateHz > profile.maxSampleRateHz) {
      issues.push({
        severity: 'error',
        code: 'sample-rate-unsupported',
        message: `${(header.sampleRateHz / 1000).toFixed(1)} kHz exceeds ${profile.shortLabel} limit (${profile.maxSampleRateHz / 1000} kHz).`,
      });
    } else if (header.sampleRateHz !== 44100 && header.sampleRateHz !== 48000) {
      issues.push({
        severity: 'warning',
        code: 'sample-rate-nonstandard',
        message: `${(header.sampleRateHz / 1000).toFixed(1)} kHz works on ${profile.shortLabel}, but 44.1/48 kHz is safest across all club rigs.`,
      });
    }
  }

  if (header.channels !== null && header.channels > 2) {
    issues.push({
      severity: 'error',
      code: 'multichannel-unsupported',
      message: `${header.channels}-channel audio is not supported on CDJs (stereo or mono only).`,
    });
  }

  if (header.format === 'MP3' && header.bitrateKbps !== null && header.bitrateKbps < 192) {
    issues.push({
      severity: 'warning',
      code: 'low-bitrate',
      message: `Low MP3 bitrate (${header.bitrateKbps} kbps). 320 kbps CBR or lossless WAV/AIFF recommended for club PA systems.`,
    });
  }

  if (header.isExtensibleWav) {
    issues.push({
      severity: 'warning',
      code: 'wav-extensible',
      message: 'WAVE_FORMAT_EXTENSIBLE header detected — some older CDJs prefer standard PCM WAV/AIFF headers.',
    });
  }

  // FAT32 single-file limit (4 GiB - 1)
  if (sizeBytes >= 4 * 1024 * 1024 * 1024 - 1) {
    issues.push({
      severity: 'error',
      code: 'fat32-size',
      message: 'File exceeds the 4 GB FAT32 USB drive limit.',
    });
  }

  if (relativePath.length > 220) {
    issues.push({
      severity: 'warning',
      code: 'path-length',
      message: 'File path is longer than 220 characters; shorten folder/file names for older CDJs.',
    });
  }

  const hasError = issues.some((i) => i.severity === 'error');
  const hasWarning = issues.some((i) => i.severity === 'warning');
  return {
    status: hasError ? 'incompatible' : hasWarning ? 'warning' : 'compatible',
    verificationLevel,
    issues,
  };
}

/**
 * Removes illegal XML 1.0 control characters (0x00-0x08, 0x0B-0x0C, 0x0E-0x1F, 0x7F)
 * that would break XML parsers in rekordbox or third-party tools.
 */
export function stripIllegalXmlChars(val: string): string {
  // eslint-disable-next-line no-control-regex
  return String(val ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

/** Sanitizes and truncates Cue labels for safe display on CDJ-2000NXS / NXS2 / CDJ-3000 screens. */
export function sanitizeCueName(name: string, maxLen = 32): string {
  const cleaned = stripIllegalXmlChars(name).replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Cue';
  if (cleaned.length <= maxLen) return cleaned;
  const sliced = cleaned.slice(0, maxLen).trimEnd();
  const lastSpace = sliced.lastIndexOf(' ');
  if (lastSpace >= Math.floor(maxLen * 0.6)) {
    return sliced.slice(0, lastSpace).trimEnd();
  }
  return sliced;
}

const CUE_COLOR_BY_CATEGORY: Record<TimelineSection['category'], [number, number, number]> = {
  Intro: [40, 226, 20],
  Break: [48, 90, 255],
  'Build-up': [255, 165, 0],
  Drop: [230, 40, 40],
  Outro: [160, 160, 160],
};

/** Builds up to 8 Pioneer Hot Cues (A-H) from detected arrangement sections. */
export function buildCuesFromTimeline(timeline: TimelineSection[]): CdjCuePoint[] {
  const cues: CdjCuePoint[] = [];
  const active = timeline
    .filter((s) => s.startBar > 0 && Number.isFinite(s.startSec) && s.startSec >= 0)
    .sort((a, b) => a.startSec - b.startSec);

  for (let i = 0; i < Math.min(8, active.length); i++) {
    const sec = active[i];
    cues.push({
      name: sanitizeCueName(sec.name, 32),
      timeSec: Number(Math.max(0, sec.startSec).toFixed(3)),
      category: sec.category,
      hotCueIndex: i,
      colorRgb: CUE_COLOR_BY_CATEGORY[sec.category] ?? [245, 158, 11],
    });
  }
  return cues;
}

/**
 * Builds up to 10 Pioneer Memory Cues (Num="-1") covering the full arrangement,
 * prioritizing key structural anchors (Intro, Breaks, Drops, Build-ups, Outro)
 * so late sections (Break 2, Drop 2, Outro) are not lost when timeline > 8 sections.
 */
export function buildMemoryCuesFromTimeline(
  timeline: TimelineSection[],
  maxMemoryCues = 10
): CdjMemoryCuePoint[] {
  const limit = Math.max(0, Math.min(10, Math.floor(maxMemoryCues)));
  if (limit === 0) return [];
  const active = timeline
    .filter((s) => s.startBar > 0 && Number.isFinite(s.startSec) && s.startSec >= 0)
    .sort((a, b) => a.startSec - b.startSec);

  if (active.length <= limit) {
    return active.map((sec) => ({
      name: sanitizeCueName(sec.name, 32),
      timeSec: Number(Math.max(0, sec.startSec).toFixed(3)),
      category: sec.category,
      colorRgb: CUE_COLOR_BY_CATEGORY[sec.category] ?? [245, 158, 11],
    }));
  }

  // Always preserve first section & last section (Outro), plus evenly distributed key landmarks in between
  const pickedIndices = new Set<number>([0, active.length - 1]);
  const priorityScore = (sec: TimelineSection): number => {
    if (sec.category === 'Drop') return 5;
    if (sec.category === 'Break') return 4;
    if (sec.category === 'Build-up') return 3;
    if (sec.category === 'Outro') return 4;
    return 2;
  };

  // Pick high-priority sections spread across the arrangement
  const candidates = active
    .map((sec, idx) => ({ idx, sec, score: priorityScore(sec) }))
    .filter((c) => !pickedIndices.has(c.idx));

  // First ensure at least one Break, Drop, Build-up if available
  for (const cat of ['Drop', 'Break', 'Build-up'] as const) {
    if (pickedIndices.size >= limit) break;
    const match = candidates.find((c) => c.sec.category === cat && !pickedIndices.has(c.idx));
    if (match) pickedIndices.add(match.idx);
  }

  // Fill remaining slots evenly by index so late Drop 2 / Break 2 sections are represented
  const remainingNeeded = limit - pickedIndices.size;
  if (remainingNeeded > 0) {
    const inner = active.length - 1;
    for (let k = 1; k <= remainingNeeded; k++) {
      const targetIdx = Math.round((k / (remainingNeeded + 1)) * inner);
      // Snap to nearest unpicked index with highest priority within ±1
      let best = targetIdx;
      let bestScore = -1;
      for (let d = -1; d <= 1; d++) {
        const cand = Math.max(1, Math.min(active.length - 2, targetIdx + d));
        if (!pickedIndices.has(cand)) {
          const s = priorityScore(active[cand]);
          if (s > bestScore) {
            bestScore = s;
            best = cand;
          }
        }
      }
      pickedIndices.add(best);
    }
  }

  // Fallback fill if rounding collided
  for (let i = 0; i < active.length && pickedIndices.size < limit; i++) {
    pickedIndices.add(i);
  }

  return Array.from(pickedIndices)
    .sort((a, b) => a - b)
    .slice(0, limit)
    .map((idx) => {
      const sec = active[idx];
      return {
        name: sanitizeCueName(sec.name, 32),
        timeSec: Number(Math.max(0, sec.startSec).toFixed(3)),
        category: sec.category,
        colorRgb: CUE_COLOR_BY_CATEGORY[sec.category] ?? [245, 158, 11],
      };
    });
}

/** Strict XML 1.0 text/attribute escaping (also strips forbidden control characters). */
export function escapeXml(val: string): string {
  return stripIllegalXmlChars(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Splits a relative file path into safe directory segments + filename, rejecting
 * traversal (".."), empty segments, and backslashes so USB writes stay strictly aligned with XML paths.
 */
export function resolveRelativePathSegments(relativePath: string): {
  dirs: string[];
  fileName: string;
} {
  const normalized = String(relativePath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  const parts = normalized
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== '.' && s !== '..');
  if (parts.length === 0) return { dirs: [], fileName: 'track.wav' };
  return {
    dirs: parts.slice(0, -1),
    fileName: parts[parts.length - 1],
  };
}

/** Encodes a single URI path segment per RFC 3986 (also encoding ! ' ( ) *). */
function encodeUriPathSegment(seg: string): string {
  return encodeURIComponent(seg).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

/**
 * Generates a rekordbox-compatible `file://localhost/...` URI.
 * - Preserves Windows drive letters verbatim (`C:/...`, never `C%3A/...`).
 * - Supports macOS/Linux absolute base paths (`/Volumes/USB`, `/Users/dj/Music`).
 * - Normalizes backslashes and avoids duplicate slashes.
 * - Properly RFC-3986 percent-encodes every path segment.
 */
export function encodeRekordboxLocation(
  relativePath: string,
  baseDirectoryPath?: string
): string {
  const cleanRel = String(relativePath || '')
    .replace(/\\/g, '/')
    .replace(/^file:\/\/localhost\//i, '')
    .replace(/^\/+/, '');

  const rawBase = String(baseDirectoryPath || '')
    .trim()
    .replace(/^file:\/\/localhost\//i, '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');

  const combined = rawBase
    ? cleanRel
      ? `${rawBase}/${cleanRel}`
      : rawBase
    : cleanRel;

  const trimmed = combined.replace(/^\/+/, '');
  const segments = trimmed
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.');

  const encoded = segments
    .map((seg, idx) => {
      // Preserve Windows drive letter colon verbatim (e.g. "C:" or "D:")
      if (idx === 0 && /^[A-Za-z]:$/.test(seg)) {
        return seg.toUpperCase();
      }
      return encodeUriPathSegment(seg);
    })
    .join('/');

  return `file://localhost/${encoded}`;
}

export interface RekordboxLocationCheck {
  isAbsolute: boolean;
  platform: 'windows' | 'macos-posix' | 'relative-invalid';
  warning: string | null;
}

const KNOWN_POSIX_ROOTS = new Set([
  'Volumes',
  'Users',
  'home',
  'mnt',
  'media',
  'opt',
  'var',
  'tmp',
  'private',
  'Library',
  'Music',
  'Desktop',
  'Documents',
]);

/** Validates whether a generated rekordbox XML `Location` URI contains a real absolute OS root. */
export function validateRekordboxLocationPath(locationUri: string): RekordboxLocationCheck {
  const raw = String(locationUri || '');
  if (!raw.startsWith('file://localhost/')) {
    return {
      isAbsolute: false,
      platform: 'relative-invalid',
      warning: 'Location must begin with "file://localhost/" per AlphaTheta rekordbox XML spec.',
    };
  }
  const rest = raw.slice('file://localhost/'.length);
  if (/^[A-Za-z]:\//.test(rest)) {
    return { isAbsolute: true, platform: 'windows', warning: null };
  }
  if (/^[A-Za-z]%3A\//i.test(rest)) {
    return {
      isAbsolute: false,
      platform: 'relative-invalid',
      warning: 'Windows drive letter colon must not be percent-encoded (%3A).',
    };
  }
  const firstSeg = rest.split('/')[0] ?? '';
  if (firstSeg && KNOWN_POSIX_ROOTS.has(firstSeg)) {
    return { isAbsolute: true, platform: 'macos-posix', warning: null };
  }
  return {
    isAbsolute: false,
    platform: 'relative-invalid',
    warning:
      'No absolute folder path set (e.g. "/Volumes/USB_STICK" or "D:\\Music"). rekordbox 7 cannot locate files from a relative URI without setting the base folder first.',
  };
}

/**
 * Formats BPM for rekordbox XML: keeps ".00" for exact 2-decimal BPMs (e.g. "160.00")
 * while preserving up to 3 decimals for fractional BPMs (e.g. "145.327") to prevent drift on long tracks.
 */
export function formatRekordboxBpm(bpm: number): string {
  const rounded3 = Number(bpm.toFixed(3));
  const rounded2 = Number(bpm.toFixed(2));
  if (Math.abs(rounded3 - rounded2) > 1e-6) {
    return rounded3.toFixed(3);
  }
  return rounded2.toFixed(2);
}

/** Validates time signature string for <TEMPO Metro="..."> (defaults to "4/4"). */
export function normalizeRekordboxMetro(timeSignature?: string | null): string {
  const clean = String(timeSignature ?? '').trim();
  if (/^[1-9]\d?\/(1|2|4|8|16|32)$/.test(clean)) {
    return clean;
  }
  return '4/4';
}

/** Returns an explicit warning when exporting MP3 files due to decoder/encoder padding mismatch risk. */
export function getMp3PaddingWarning(entry: Pick<UsbTrackEntry, 'header' | 'extension'>): string | null {
  if (entry.header.format === 'MP3' || entry.extension.toLowerCase() === '.mp3') {
    return 'MP3 encoder/decoder padding can shift beatgrids and cues by ~13–50 ms between browser Web Audio and rekordbox 7. Prefer 16/24-bit PCM WAV or verify Bar 1.1 inside rekordbox 7.';
  }
  return null;
}

/**
 * Maps audio format + extension + codec metadata to the official rekordbox XML `Kind` string.
 * Never fabricates "MP3 File" for unknown/unsupported containers.
 */
export function rekordboxKindForFormat(
  format: ParsedAudioHeader['format'],
  extension?: string,
  codecLabel?: string
): string {
  switch (format) {
    case 'WAV':
      return 'WAV File';
    case 'AIFF':
      return 'AIFF File';
    case 'FLAC':
      return 'FLAC File';
    case 'M4A/AAC': {
      const lowerCodec = (codecLabel || '').toLowerCase();
      const lowerExt = (extension || '').toLowerCase();
      if (lowerCodec.includes('alac') && !lowerCodec.includes('aac/alac')) {
        return 'ALAC File';
      }
      if (lowerExt === '.aac') return 'AAC File';
      return 'M4A File';
    }
    case 'MP3':
      return 'MP3 File';
    case 'UNKNOWN':
    default: {
      const lowerExt = (extension || '').toLowerCase();
      if (lowerExt === '.wav') return 'WAV File';
      if (lowerExt === '.aiff' || lowerExt === '.aif') return 'AIFF File';
      if (lowerExt === '.flac') return 'FLAC File';
      if (lowerExt === '.mp3') return 'MP3 File';
      if (lowerExt === '.aac') return 'AAC File';
      if (lowerExt === '.m4a') return 'M4A File';
      if (lowerExt === '.ogg') return 'OGG File';
      if (lowerExt === '.opus') return 'OPUS File';
      if (lowerExt === '.wma') return 'WMA File';
      return 'Audio File';
    }
  }
}

/** Summarizes honest pre-import warnings for a rekordbox XML export batch. */
export function inspectRekordboxExportWarnings(
  tracks: UsbTrackEntry[],
  options?: RekordboxExportOptions
): string[] {
  const warnings: string[] = [];
  if (tracks.length === 0) {
    warnings.push('No tracks selected for rekordbox XML export.');
    return warnings;
  }
  const sampleLoc = encodeRekordboxLocation(tracks[0].relativePath, options?.baseDirectoryPath);
  const locCheck = validateRekordboxLocationPath(sampleLoc);
  if (!locCheck.isAbsolute && locCheck.warning) {
    warnings.push(locCheck.warning);
  }
  const mp3Count = tracks.filter((t) => getMp3PaddingWarning(t) !== null).length;
  if (mp3Count > 0) {
    warnings.push(
      `${mp3Count} MP3 track${mp3Count === 1 ? '' : 's'}: browser vs. rekordbox decoder padding may shift beatgrids/cues by ~13–50 ms. Verify Bar 1.1 in rekordbox 7 or convert to PCM WAV.`
    );
  }
  const unverifiedCount = tracks.filter((t) => t.headerVerified === false).length;
  if (unverifiedCount > 0) {
    warnings.push(
      `${unverifiedCount} track${unverifiedCount === 1 ? '' : 's'} checked from metadata only (binary header not read yet).`
    );
  }
  return warnings;
}

/**
 * Generates a Pioneer / AlphaTheta rekordbox XML collection (`rekordbox_collection.xml`)
 * importable via rekordbox 7 -> Preferences -> View -> Layout -> enable "rekordbox xml",
 * Preferences -> Advanced -> Database -> select file -> Reload -> Import Playlist.
 *
 * Supports:
 * - Absolute Windows/macOS `file://localhost/...` URIs (no percent-encoded `C:` drive colon)
 * - Accurate `Name`, `Artist`, `Album`, `Genre`, and `Kind` detection
 * - Classic (`Bm`) or Camelot (`10A`) `Tonality` (fixing Phrygian/Dorian minor modes)
 * - Dynamic `<TEMPO Metro="...">` and fractional BPM precision
 * - Optional MP3 encoder padding compensation (ms)
 * - Up to 8 Hot Cues (A-H, deduplicated) and up to 10 Memory Cues (`Num="-1"`)
 * - Optional Hot-Cue-to-Memory-Cue mirroring
 * - Honest `header-verified` vs `metadata-est` compatibility comments
 */
export function generateRekordboxXml(
  tracks: UsbTrackEntry[],
  playlistName = 'TrackSpec CDJ Prep',
  options?: RekordboxExportOptions
): string {
  const keyFormat: RekordboxKeyFormat = options?.keyFormat ?? 'camelot';
  const duplicateHotCues = options?.duplicateHotCuesAsMemoryCues ?? true;
  const maxMemoryCues = Math.max(0, Math.min(10, Math.floor(options?.maxMemoryCues ?? 10)));
  const rawMp3ShiftMs = Number(options?.mp3OffsetCompensationMs ?? 0);
  const mp3ShiftSec = Number.isFinite(rawMp3ShiftMs)
    ? Math.max(-0.1, Math.min(0.1, rawMp3ShiftMs / 1000))
    : 0;

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<DJ_PLAYLISTS Version="1.0.0">',
    '  <PRODUCT Name="TrackSpec Studio" Version="2.0.0" Company="TrackSpec"/>',
    `  <COLLECTION Entries="${tracks.length}">`,
  ];

  tracks.forEach((tr, idx) => {
    const trackId = idx + 1;
    const baseName = tr.fileName.replace(/\.[^.]+$/, '');
    const parts = baseName.split(' - ');
    const fallbackArtist = parts.length >= 2 ? parts[0].trim() : '';
    const fallbackTitle = parts.length >= 2 ? parts.slice(1).join(' - ').trim() : baseName.trim();

    const title = tr.title?.trim() || fallbackTitle || 'Untitled Track';
    const artist = tr.artist !== undefined && tr.artist !== null ? tr.artist.trim() : fallbackArtist;
    const albumAttr = tr.album?.trim() ? ` Album="${escapeXml(tr.album.trim())}"` : '';
    const genreAttr = tr.genre?.trim() ? ` Genre="${escapeXml(tr.genre.trim())}"` : '';

    const totalTime =
      tr.durationSec !== null && Number.isFinite(tr.durationSec) && tr.durationSec >= 0
        ? Math.round(tr.durationSec)
        : 0;
    const srAttr =
      tr.header.sampleRateHz !== null &&
      Number.isFinite(tr.header.sampleRateHz) &&
      tr.header.sampleRateHz > 0
        ? ` SampleRate="${Math.round(tr.header.sampleRateHz)}"`
        : '';
    const br =
      tr.header.bitrateKbps !== null && Number.isFinite(tr.header.bitrateKbps) && tr.header.bitrateKbps >= 0
        ? Math.round(tr.header.bitrateKbps)
        : 0;

    const safeBpm = tr.bpm !== null && Number.isFinite(tr.bpm) && tr.bpm > 0 ? tr.bpm : null;
    const bpm = safeBpm !== null ? formatRekordboxBpm(safeBpm) : '0.00';
    const metro = normalizeRekordboxMetro(tr.timeSignature);

    // Key formatting (Classic e.g. "Bm" or Camelot e.g. "10A")
    let tonality = '';
    const parsedKey = parseKeyLabelParts(tr.keyLabel);
    if (keyFormat === 'classic') {
      tonality = parsedKey
        ? toClassicRekordboxKey(parsedKey.root, parsedKey.scale) || tr.keyLabel || ''
        : tr.keyLabel || tr.camelotKey || '';
    } else {
      tonality =
        tr.camelotKey ||
        (parsedKey ? toCamelotKey(parsedKey.root, parsedKey.scale) || '' : '') ||
        tr.keyLabel ||
        '';
    }

    const isMp3 = tr.header.format === 'MP3' || tr.extension.toLowerCase() === '.mp3';
    const timeShiftSec = isMp3 ? mp3ShiftSec : 0;

    const rawInizio =
      tr.downbeatOffsetSec !== null && Number.isFinite(tr.downbeatOffsetSec) && tr.downbeatOffsetSec >= 0
        ? tr.downbeatOffsetSec
        : 0;
    const shiftedInizio = Math.max(0, rawInizio + timeShiftSec);
    const inizio = shiftedInizio.toFixed(3);

    const compatTag =
      tr.headerVerified === false
        ? `CDJ:${tr.compatibility.status}(meta-est)`
        : tr.headerVerified === true
        ? `CDJ:${tr.compatibility.status}(header-verified)`
        : `CDJ:${tr.compatibility.status}`;

    const clipTag =
      tr.truePeakDbtp !== null && Number.isFinite(tr.truePeakDbtp) && tr.truePeakDbtp > 0
        ? `CLIP:${tr.truePeakDbtp.toFixed(1)}dBTP`
        : null;

    const comments = [
      tr.integratedLufs !== null && Number.isFinite(tr.integratedLufs)
        ? `LUFS ${tr.integratedLufs.toFixed(1)}`
        : null,
      tr.truePeakDbtp !== null && Number.isFinite(tr.truePeakDbtp)
        ? `TP ${tr.truePeakDbtp.toFixed(1)}dBTP`
        : null,
      clipTag,
      compatTag,
    ]
      .filter(Boolean)
      .join(' | ');

    const kind = rekordboxKindForFormat(tr.header.format, tr.extension, tr.header.codecLabel);
    const sizeBytes = Number.isFinite(tr.sizeBytes) && tr.sizeBytes >= 0 ? Math.round(tr.sizeBytes) : 0;
    const location = encodeRekordboxLocation(tr.relativePath, options?.baseDirectoryPath);

    lines.push(
      `    <TRACK TrackID="${trackId}" Name="${escapeXml(title)}" Artist="${escapeXml(artist)}"${albumAttr}${genreAttr} Kind="${escapeXml(
        kind
      )}" Size="${sizeBytes}" TotalTime="${totalTime}" BitRate="${br}"${srAttr} AverageBpm="${bpm}" Tonality="${escapeXml(
        tonality
      )}" Comments="${escapeXml(comments)}" Location="${escapeXml(location)}">`
    );
    if (safeBpm !== null) {
      lines.push(`      <TEMPO Inizio="${inizio}" Bpm="${bpm}" Metro="${escapeXml(metro)}" Battito="1"/>`);
    }

    // 1. Hot Cues A-H (Num="0..7"), deduplicated by slot index & clamped to valid bounds
    const usedHotSlots = new Set<number>();
    const safeHotCues = tr.cues
      .filter((c) => Number.isFinite(c.timeSec) && c.timeSec >= 0)
      .map((c) => ({
        ...c,
        slot: Math.max(0, Math.min(7, Math.floor(c.hotCueIndex))),
        shiftedSec: Math.max(
          0,
          tr.durationSec && tr.durationSec > 0
            ? Math.min(tr.durationSec, c.timeSec + timeShiftSec)
            : c.timeSec + timeShiftSec
        ),
        safeName: sanitizeCueName(c.name, 32),
      }))
      .sort((a, b) => a.slot - b.slot);

    for (const cue of safeHotCues) {
      if (usedHotSlots.has(cue.slot)) continue;
      usedHotSlots.add(cue.slot);
      const [r, g, b] = cue.colorRgb;
      lines.push(
        `      <POSITION_MARK Name="${escapeXml(cue.safeName)}" Type="0" Start="${cue.shiftedSec.toFixed(3)}" Num="${cue.slot}" Red="${r}" Green="${g}" Blue="${b}"/>`
      );
    }

    // 2. Memory Cues (Num="-1"), capped at maxMemoryCues (default 10), deduplicated by millisecond Start
    if (maxMemoryCues > 0) {
      const hotCueMs = new Set(safeHotCues.map((c) => c.shiftedSec.toFixed(3)));
      const memorySource: Array<{ name: string; shiftedSec: number }> = [];
      if (tr.memoryCues && tr.memoryCues.length > 0) {
        for (const mc of tr.memoryCues) {
          if (!Number.isFinite(mc.timeSec) || mc.timeSec < 0) continue;
          const shifted = Math.max(
            0,
            tr.durationSec && tr.durationSec > 0
              ? Math.min(tr.durationSec, mc.timeSec + timeShiftSec)
              : mc.timeSec + timeShiftSec
          );
          if (!duplicateHotCues && hotCueMs.has(shifted.toFixed(3))) {
            continue;
          }
          memorySource.push({ name: sanitizeCueName(mc.name, 32), shiftedSec: shifted });
        }
      } else if (duplicateHotCues) {
        for (const cue of safeHotCues) {
          memorySource.push({ name: cue.safeName, shiftedSec: cue.shiftedSec });
        }
      }

      const seenMemMs = new Set<string>();
      const dedupedMemory = memorySource
        .sort((a, b) => a.shiftedSec - b.shiftedSec)
        .filter((mc) => {
          const key = mc.shiftedSec.toFixed(3);
          if (seenMemMs.has(key)) return false;
          seenMemMs.add(key);
          return true;
        })
        .slice(0, maxMemoryCues);

      for (const mc of dedupedMemory) {
        lines.push(
          `      <POSITION_MARK Name="${escapeXml(mc.name)}" Type="0" Start="${mc.shiftedSec.toFixed(3)}" Num="-1"/>`
        );
      }
    }

    lines.push('    </TRACK>');
  });

  lines.push('  </COLLECTION>');
  lines.push('  <PLAYLISTS>');
  lines.push('    <NODE Type="0" Name="ROOT" Count="1">');
  lines.push(
    `      <NODE Name="${escapeXml(sanitizeCueName(playlistName, 64))}" Type="1" KeyType="0" Entries="${tracks.length}">`
  );
  tracks.forEach((_tr, idx) => {
    lines.push(`        <TRACK Key="${idx + 1}"/>`);
  });
  lines.push('      </NODE>');
  lines.push('    </NODE>');
  lines.push('  </PLAYLISTS>');
  lines.push('</DJ_PLAYLISTS>');

  return lines.join('\n');
}

export function generateM3u8Playlist(tracks: UsbTrackEntry[]): string {
  const lines = ['#EXTM3U'];
  for (const tr of tracks) {
    const dur = tr.durationSec !== null ? Math.round(tr.durationSec) : -1;
    const title = tr.fileName.replace(/\.[^.]+$/, '');
    lines.push(`#EXTINF:${dur},${title}`);
    lines.push(tr.relativePath.replace(/\\/g, '/'));
  }
  return lines.join('\n');
}

export function generateCdjReportCsv(tracks: UsbTrackEntry[]): string {
  const csvEsc = (v: unknown) => {
    const s = String(v ?? '');
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const header = [
    'File',
    'Path',
    'Format',
    'SampleRateHz',
    'BitDepth',
    'BitrateKbps',
    'CDJStatus',
    'BPM',
    'Key',
    'Camelot',
    'LUFS',
    'TruePeak_dBTP',
    'DurationSec',
    'Issues',
  ];
  const rows = tracks.map((t) => [
    t.fileName,
    t.relativePath,
    t.header.codecLabel,
    t.header.sampleRateHz ?? '',
    t.header.bitDepth ?? '',
    t.header.bitrateKbps ?? '',
    t.compatibility.status,
    t.bpm !== null ? t.bpm.toFixed(2) : '',
    t.keyLabel ?? '',
    t.camelotKey ?? '',
    t.integratedLufs !== null ? t.integratedLufs.toFixed(1) : '',
    t.truePeakDbtp !== null ? t.truePeakDbtp.toFixed(2) : '',
    t.durationSec !== null ? t.durationSec.toFixed(2) : '',
    t.compatibility.issues.map((i) => i.message).join(' | '),
  ]);
  return [header, ...rows].map((r) => r.map(csvEsc).join(',')).join('\n');
}
