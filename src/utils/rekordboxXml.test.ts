import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCuesFromTimeline,
  buildMemoryCuesFromTimeline,
  encodeRekordboxLocation,
  evaluateCdjCompatibility,
  formatRekordboxBpm,
  generateRekordboxXml,
  getMp3PaddingWarning,
  inspectRekordboxExportWarnings,
  isMinorFamilyScale,
  normalizeRekordboxMetro,
  rekordboxKindForFormat,
  resolveRelativePathSegments,
  sanitizeCueName,
  stripIllegalXmlChars,
  toCamelotKey,
  toClassicRekordboxKey,
  validateRekordboxLocationPath,
  type ParsedAudioHeader,
  type UsbTrackEntry,
} from './cdjCompatibility';
import { buildTrackCdjEntry, generateTrackRekordboxXml } from './waveformViewport';
import { DEFAULT_SEE_ME_COMING_CONFIG, SEE_ME_COMING_TIMELINE } from '../data/seeMeComingPreset';
import type { TimelineSection } from '../types/analysis';

// ---------------------------------------------------------------------------
// Strict Zero-Dependency XML 1.0 Well-Formedness & DOM Validator
// ---------------------------------------------------------------------------
interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
}

function unescapeXmlAttr(raw: string): string {
  // Reject raw unescaped '&' that isn't one of the 5 standard XML entities or numeric char ref
  const badAmp = raw.match(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/);
  assert.equal(badAmp, null, `Unescaped ampersand in XML attribute: ${raw}`);
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseStrictXml(xml: string): XmlNode {
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'), 'Missing UTF-8 XML declaration');
  // Verify NO illegal XML 1.0 control characters anywhere in the output
  // eslint-disable-next-line no-control-regex
  const illegalMatch = xml.match(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/);
  assert.equal(illegalMatch, null, 'XML contains illegal XML 1.0 control character');

  const body = xml.replace(/^<\?xml[^>]*\?>\s*/, '');
  const tokenRe = /<\/?([A-Za-z_][A-Za-z0-9_.-]*)([^>]*?)(\/?)>/g;
  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  let lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(body)) !== null) {
    const between = body.slice(lastIndex, match.index);
    assert.equal(between.trim(), '', `Unexpected stray text in XML: "${between.trim()}"`);
    lastIndex = tokenRe.lastIndex;

    const full = match[0];
    const tag = match[1];
    const rawAttrs = match[2];
    const selfClosing = match[3] === '/';

    if (full.startsWith('</')) {
      const top = stack.pop();
      assert.ok(top, `Unexpected closing tag </${tag}>`);
      assert.equal(top.tag, tag, `Mismatched closing tag: expected </${top.tag}>, got </${tag}>`);
      assert.equal(rawAttrs.trim(), '', `Closing tag </${tag}> must not have attributes`);
      continue;
    }

    const attrs: Record<string, string> = {};
    const attrRe = /([A-Za-z_][A-Za-z0-9_.-]*)="([^"]*)"/g;
    let consumed = rawAttrs;
    let am: RegExpExecArray | null;
    while ((am = attrRe.exec(rawAttrs)) !== null) {
      const key = am[1];
      const val = am[2];
      assert.equal(Object.prototype.hasOwnProperty.call(attrs, key), false, `Duplicate attribute "${key}" on <${tag}>`);
      assert.equal(val.includes('<'), false, `Unescaped '<' in attribute ${key} on <${tag}>`);
      attrs[key] = unescapeXmlAttr(val);
      consumed = consumed.replace(am[0], '');
    }
    assert.equal(consumed.trim(), '', `Malformed attributes on <${tag}>: "${consumed.trim()}"`);

    const node: XmlNode = { tag, attrs, children: [] };
    if (stack.length === 0) {
      assert.equal(root, null, 'XML must have a single root element');
      root = node;
    } else {
      stack[stack.length - 1].children.push(node);
    }
    if (!selfClosing) stack.push(node);
  }

  assert.equal(stack.length, 0, `Unclosed XML tags remaining: ${stack.map((n) => n.tag).join(', ')}`);
  assert.equal(body.slice(lastIndex).trim(), '', 'Trailing garbage after root element');
  assert.ok(root, 'Empty XML document');
  return root;
}

function makeTimeline(count: number, bpm = 150): TimelineSection[] {
  const secPerBar = (60 / bpm) * 4;
  const cats: TimelineSection['category'][] = ['Intro', 'Build-up', 'Drop', 'Break', 'Build-up', 'Drop', 'Break', 'Outro'];
  const list: TimelineSection[] = [];
  let bar = 1;
  for (let i = 0; i < count; i++) {
    const category = i === count - 1 ? 'Outro' : cats[i % (cats.length - 1)];
    const lenBars = 8;
    const startSec = Number(((bar - 1) * secPerBar).toFixed(3));
    const endSec = Number(((bar + lenBars - 1) * secPerBar).toFixed(3));
    list.push({
      id: `sec-${i + 1}`,
      name: `${category} ${Math.floor(i / 2) + 1}`,
      category,
      startBar: bar,
      lengthBars: lenBars,
      startSec,
      endSec,
      durationSec: Number((endSec - startSec).toFixed(3)),
      lufs: -8.5,
      timeStatus: 'Measured DSP',
      summary: '',
    });
    bar += lenBars;
  }
  return list;
}

function makeEntry(
  id: string,
  fileName: string,
  relativePath: string,
  header: ParsedAudioHeader,
  overrides: Partial<UsbTrackEntry> = {},
  model: 'cdj-3000' | 'cdj-2000nxs2' | 'cdj-2000nxs' = 'cdj-3000'
): UsbTrackEntry {
  const ext = fileName.slice(Math.max(0, fileName.lastIndexOf('.'))).toLowerCase();
  const sizeBytes = overrides.sizeBytes ?? 48_000_000;
  return {
    id,
    fileName,
    relativePath,
    extension: ext,
    sizeBytes,
    header,
    compatibility: evaluateCdjCompatibility(fileName, relativePath, sizeBytes, header, model),
    headerVerified: true,
    analyzed: true,
    durationSec: 240,
    bpm: 150,
    bpmConfidence: 0.96,
    downbeatOffsetSec: 0.125,
    keyLabel: 'B Minor',
    camelotKey: '10A',
    integratedLufs: -7.5,
    truePeakDbtp: -0.3,
    samplePeakDbfs: -0.4,
    stereoCorrelation: 0.72,
    cues: [],
    ...overrides,
  };
}

describe('Rekordbox XML compatibility — key mapping (48-case matrix)', () => {
  const ROOTS: Array<{ root: string; minorCamelot: string; majorCamelot: string; classicMinor: string; classicMajor: string }> = [
    { root: 'C', minorCamelot: '5A', majorCamelot: '8B', classicMinor: 'Cm', classicMajor: 'C' },
    { root: 'C#', minorCamelot: '12A', majorCamelot: '3B', classicMinor: 'C#m', classicMajor: 'C#' },
    { root: 'D', minorCamelot: '7A', majorCamelot: '10B', classicMinor: 'Dm', classicMajor: 'D' },
    { root: 'D#', minorCamelot: '2A', majorCamelot: '5B', classicMinor: 'Ebm', classicMajor: 'Eb' },
    { root: 'E', minorCamelot: '9A', majorCamelot: '12B', classicMinor: 'Em', classicMajor: 'E' },
    { root: 'F', minorCamelot: '4A', majorCamelot: '7B', classicMinor: 'Fm', classicMajor: 'F' },
    { root: 'F#', minorCamelot: '11A', majorCamelot: '2B', classicMinor: 'F#m', classicMajor: 'F#' },
    { root: 'G', minorCamelot: '6A', majorCamelot: '9B', classicMinor: 'Gm', classicMajor: 'G' },
    { root: 'G#', minorCamelot: '1A', majorCamelot: '4B', classicMinor: 'Abm', classicMajor: 'Ab' },
    { root: 'A', minorCamelot: '8A', majorCamelot: '11B', classicMinor: 'Am', classicMajor: 'A' },
    { root: 'Bb', minorCamelot: '3A', majorCamelot: '6B', classicMinor: 'Bbm', classicMajor: 'Bb' },
    { root: 'B', minorCamelot: '10A', majorCamelot: '1B', classicMinor: 'Bm', classicMajor: 'B' },
  ];

  const SCALES: Array<{ scale: string; expectMinor: boolean }> = [
    { scale: 'Major', expectMinor: false },
    { scale: 'Minor', expectMinor: true },
    { scale: 'Phrygian', expectMinor: true },
    { scale: 'Dorian', expectMinor: true },
  ];

  it('maps all 48 root x scale combinations accurately for Camelot and Classic notation', () => {
    for (const r of ROOTS) {
      for (const s of SCALES) {
        assert.equal(isMinorFamilyScale(s.scale), s.expectMinor, `Scale family failed for ${s.scale}`);
        const expectedCamelot = s.expectMinor ? r.minorCamelot : r.majorCamelot;
        const expectedClassic = s.expectMinor ? r.classicMinor : r.classicMajor;
        assert.equal(
          toCamelotKey(r.root, s.scale),
          expectedCamelot,
          `Camelot mismatch for ${r.root} ${s.scale}`
        );
        assert.equal(
          toClassicRekordboxKey(r.root, s.scale),
          expectedClassic,
          `Classic mismatch for ${r.root} ${s.scale}`
        );
      }
    }
  });

  it('explicitly maps B Phrygian and B Dorian to minor family (10A / Bm), never B Major (1B)', () => {
    assert.equal(toCamelotKey('B', 'Phrygian'), '10A');
    assert.equal(toCamelotKey('B', 'Dorian'), '10A');
    assert.equal(toClassicRekordboxKey('B', 'Phrygian'), 'Bm');
    assert.equal(toClassicRekordboxKey('B', 'Dorian'), 'Bm');
    assert.notEqual(toCamelotKey('B', 'Phrygian'), '1B');
  });
});

describe('Rekordbox XML compatibility — URIs, paths & helpers', () => {
  it('encodes Windows paths preserving drive colon verbatim and RFC 3986 segments', () => {
    const uri = encodeRekordboxLocation(
      'Sets\\DJ A & B\\Track #1 (Mix)! [2026].wav',
      'D:\\Music Library\\'
    );
    assert.equal(
      uri,
      'file://localhost/D:/Music%20Library/Sets/DJ%20A%20%26%20B/Track%20%231%20%28Mix%29%21%20%5B2026%5D.wav'
    );
    assert.equal(uri.includes('%3A'), false);
    assert.equal(uri.includes('Contents/'), false);
    const check = validateRekordboxLocationPath(uri);
    assert.equal(check.isAbsolute, true);
    assert.equal(check.platform, 'windows');
    assert.equal(check.warning, null);
  });

  it('encodes macOS/POSIX absolute base paths and flags relative paths honestly', () => {
    const macUri = encodeRekordboxLocation('Techno/Track_01.wav', '/Volumes/USB_STICK/');
    assert.equal(macUri, 'file://localhost/Volumes/USB_STICK/Techno/Track_01.wav');
    assert.deepEqual(validateRekordboxLocationPath(macUri), {
      isAbsolute: true,
      platform: 'macos-posix',
      warning: null,
    });

    const relUri = encodeRekordboxLocation('Techno/Track_01.wav');
    const relCheck = validateRekordboxLocationPath(relUri);
    assert.equal(relCheck.isAbsolute, false);
    assert.equal(relCheck.platform, 'relative-invalid');
    assert.ok(relCheck.warning);

    const encodedColonCheck = validateRekordboxLocationPath('file://localhost/C%3A/Music/a.wav');
    assert.equal(encodedColonCheck.isAbsolute, false);
  });

  it('resolves safe relative USB subfolder segments and strips traversal attempts', () => {
    assert.deepEqual(resolveRelativePathSegments('Hard Techno\\Set 01/Track.wav'), {
      dirs: ['Hard Techno', 'Set 01'],
      fileName: 'Track.wav',
    });
    assert.deepEqual(resolveRelativePathSegments('../../etc/../Club/./Mix.wav'), {
      dirs: ['etc', 'Club'],
      fileName: 'Mix.wav',
    });
    assert.deepEqual(resolveRelativePathSegments('single.wav'), {
      dirs: [],
      fileName: 'single.wav',
    });
  });

  it('formats BPM precision, Metro, audio Kind, cue sanitization and XML control char stripping', () => {
    assert.equal(formatRekordboxBpm(160), '160.00');
    assert.equal(formatRekordboxBpm(148.5), '148.50');
    assert.equal(formatRekordboxBpm(145.327), '145.327');

    assert.equal(normalizeRekordboxMetro('3/4'), '3/4');
    assert.equal(normalizeRekordboxMetro('6/8'), '6/8');
    assert.equal(normalizeRekordboxMetro('invalid'), '4/4');
    assert.equal(normalizeRekordboxMetro(undefined), '4/4');

    assert.equal(rekordboxKindForFormat('WAV', '.wav'), 'WAV File');
    assert.equal(rekordboxKindForFormat('AIFF', '.aiff'), 'AIFF File');
    assert.equal(rekordboxKindForFormat('FLAC', '.flac'), 'FLAC File');
    assert.equal(rekordboxKindForFormat('MP3', '.mp3'), 'MP3 File');
    assert.equal(rekordboxKindForFormat('M4A/AAC', '.m4a', 'ALAC 24-bit'), 'ALAC File');
    assert.equal(rekordboxKindForFormat('M4A/AAC', '.aac', 'AAC'), 'AAC File');
    assert.equal(rekordboxKindForFormat('UNKNOWN', '.ogg', 'OGG'), 'OGG File');
    assert.equal(rekordboxKindForFormat('UNKNOWN', '.opus', 'OPUS'), 'OPUS File');
    assert.equal(rekordboxKindForFormat('UNKNOWN', '.wma', 'WMA'), 'WMA File');
    assert.equal(rekordboxKindForFormat('UNKNOWN', '.xyz', 'XYZ'), 'Audio File');
    assert.notEqual(rekordboxKindForFormat('UNKNOWN', '.ogg', 'OGG'), 'MP3 File');

    assert.equal(stripIllegalXmlChars('Kick\u0007\u000B\u001FDrop\u007F'), 'KickDrop');
    const longCue = sanitizeCueName('Super Long Arrangement Section Name Exceeding Thirty Two Characters', 32);
    assert.ok(longCue.length <= 32 && longCue.length > 0);
  });
});

describe('Rekordbox XML compatibility — 12-track comprehensive dataset & strict parser', () => {
  const sixteenSections = makeTimeline(16, 160);
  const sixteenHotCues = buildCuesFromTimeline(sixteenSections);
  const sixteenMemCues = buildMemoryCuesFromTimeline(sixteenSections, 10);

  const tracks: UsbTrackEntry[] = [
    // 1. 24-bit/48k WAV, explicit metadata, 4/4, B Minor
    makeEntry('t1', '01_fallback.wav', 'WAV/01_fallback.wav', {
      format: 'WAV', codecLabel: 'WAV 24-bit PCM', sampleRateHz: 48000, channels: 2, bitDepth: 24, bitrateKbps: 2304, isFloatPcm: false, isExtensibleWav: false,
    }, {
      title: 'Iron Furnace', artist: 'Klangwerk', album: 'Industrial EP', genre: 'Hard Techno',
      timeSignature: '4/4', bpm: 152, keyLabel: 'B Minor', camelotKey: '10A',
      cues: [{ name: 'Intro', timeSec: 0, category: 'Intro', hotCueIndex: 0, colorRgb: [40, 226, 20] }],
    }),
    // 2. 16-bit/44.1k WAV, F# Phrygian -> 11A / F#m
    makeEntry('t2', 'Artist - Acid Phrygian.wav', 'WAV/Artist - Acid Phrygian.wav', {
      format: 'WAV', codecLabel: 'WAV 16-bit PCM', sampleRateHz: 44100, channels: 2, bitDepth: 16, bitrateKbps: 1411, isFloatPcm: false, isExtensibleWav: false,
    }, {
      bpm: 148, keyLabel: 'F# Phrygian', camelotKey: toCamelotKey('F#', 'Phrygian'),
    }),
    // 3. 32-bit float WAV, B Dorian -> 10A / Bm, incompatible + CLIP true peak
    makeEntry('t3', 'Master_32f.wav', 'WAV/Master_32f.wav', {
      format: 'WAV', codecLabel: 'WAV 32-bit Float', sampleRateHz: 48000, channels: 2, bitDepth: 32, bitrateKbps: 3072, isFloatPcm: true, isExtensibleWav: false,
    }, {
      bpm: 155, keyLabel: 'B Dorian', camelotKey: toCamelotKey('B', 'Dorian'),
      truePeakDbtp: 0.8, headerVerified: true,
    }),
    // 4. 96k/24-bit FLAC, 3/4, G Major
    makeEntry('t4', 'Waltz_96k.flac', 'FLAC/Waltz_96k.flac', {
      format: 'FLAC', codecLabel: 'FLAC 24-bit', sampleRateHz: 96000, channels: 2, bitDepth: 24, bitrateKbps: null, isFloatPcm: false, isExtensibleWav: false,
    }, {
      timeSignature: '3/4', bpm: 138, keyLabel: 'G Major', camelotKey: '9B',
    }),
    // 5. 320k MP3 with fractional BPM 145.327, 6/8, C# Minor
    makeEntry('t5', 'Fractional.mp3', 'MP3/Fractional.mp3', {
      format: 'MP3', codecLabel: 'MP3 320 kbps', sampleRateHz: 44100, channels: 2, bitDepth: null, bitrateKbps: 320, isFloatPcm: false, isExtensibleWav: false,
    }, {
      timeSignature: '6/8', bpm: 145.327, downbeatOffsetSec: 0.1, keyLabel: 'C# Minor', camelotKey: '12A',
      cues: [{ name: 'Drop 1', timeSec: 32.0, category: 'Drop', hotCueIndex: 0, colorRgb: [230, 40, 40] }],
    }),
    // 6. 128k MP3 (low-bitrate warning), Windows-like nested path with special chars
    makeEntry('t6', 'Track #1 (Mix) [2026].mp3', 'Sets\\DJ A & B\\Track #1 (Mix) [2026].mp3', {
      format: 'MP3', codecLabel: 'MP3 128 kbps', sampleRateHz: 44100, channels: 2, bitDepth: null, bitrateKbps: 128, isFloatPcm: false, isExtensibleWav: false,
    }, {
      bpm: 140, keyLabel: 'A Minor', camelotKey: '8A',
    }),
    // 7. AIFF 24-bit/48k, Bb Minor -> 3A / Bbm
    makeEntry('t7', 'Warehouse.aiff', 'AIFF/Warehouse.aiff', {
      format: 'AIFF', codecLabel: 'AIFF 24-bit', sampleRateHz: 48000, channels: 2, bitDepth: 24, bitrateKbps: 2304, isFloatPcm: false, isExtensibleWav: false,
    }, {
      bpm: 150, keyLabel: 'Bb Minor', camelotKey: toCamelotKey('Bb', 'Minor'),
    }),
    // 8. M4A / ALAC
    makeEntry('t8', 'Lossless.m4a', 'Apple/Lossless.m4a', {
      format: 'M4A/AAC', codecLabel: 'ALAC 24-bit', sampleRateHz: 44100, channels: 2, bitDepth: 24, bitrateKbps: 900, isFloatPcm: false, isExtensibleWav: false,
    }, {
      headerVerified: false,
    }),
    // 9. AAC
    makeEntry('t9', 'Stream.aac', 'AAC/Stream.aac', {
      format: 'M4A/AAC', codecLabel: 'AAC', sampleRateHz: 44100, channels: 2, bitDepth: null, bitrateKbps: 256, isFloatPcm: false, isExtensibleWav: false,
    }),
    // 10. OGG (UNKNOWN format must NOT become MP3 File!)
    makeEntry('t10', 'Demo.ogg', 'OGG/Demo.ogg', {
      format: 'UNKNOWN', codecLabel: 'OGG', sampleRateHz: null, channels: null, bitDepth: null, bitrateKbps: null, isFloatPcm: false, isExtensibleWav: false,
    }),
    // 11. 16-section timeline (8 Hot Cues + 10 Memory Cues preserving Break 2 / Drop 2 / Outro)
    makeEntry('t11', 'See_Me_Coming_160.wav', 'Sets/See_Me_Coming_160.wav', {
      format: 'WAV', codecLabel: 'WAV 24-bit PCM', sampleRateHz: 48000, channels: 2, bitDepth: 24, bitrateKbps: 2304, isFloatPcm: false, isExtensibleWav: false,
    }, {
      bpm: 160, keyLabel: 'B Minor', camelotKey: '10A',
      durationSec: sixteenSections[sixteenSections.length - 1].endSec,
      cues: sixteenHotCues,
      memoryCues: sixteenMemCues,
    }),
    // 12. Control characters, XML special chars, umlauts, long cue name, colliding slots & duplicate ms timestamps
    makeEntry('t12', 'Röhre & Stahl "Live" <2026>.wav', 'Über/Röhre & Stahl "Live" <2026>.wav', {
      format: 'WAV', codecLabel: 'WAV 24-bit PCM', sampleRateHz: 48000, channels: 2, bitDepth: 24, bitrateKbps: 2304, isFloatPcm: false, isExtensibleWav: false,
    }, {
      title: 'Röhre\u0007 & <Stahl> "Live" \u000B\'Edit\'',
      artist: 'Düsseldorf\u001F Collective',
      cues: [
        { name: 'Very Long Cue Name That Definitely Exceeds Thirty Two Characters Here', timeSec: 12.345, category: 'Drop', hotCueIndex: 0, colorRgb: [230, 40, 40] },
        { name: 'Duplicate Slot Zero Should Be Dropped', timeSec: 24.0, category: 'Break', hotCueIndex: 0, colorRgb: [48, 90, 255] },
        { name: 'Cue\u0007 B & <Test>', timeSec: 40.0, category: 'Build-up', hotCueIndex: 1, colorRgb: [255, 165, 0] },
      ],
      memoryCues: [
        { name: 'Mem 1', timeSec: 12.345, category: 'Drop' },
        { name: 'Mem Dup Same Ms', timeSec: 12.3451, category: 'Drop' },
        { name: 'Mem Late', timeSec: 180.0, category: 'Outro' },
      ],
    }),
  ];

  it('produces strictly valid XML with full referential integrity, Classic keys, MP3 shift & honest metadata', () => {
    const xml = generateRekordboxXml(tracks, 'Röhre\u0007 & Friends <Set>', {
      baseDirectoryPath: 'D:\\ClubUSB',
      keyFormat: 'classic',
      duplicateHotCuesAsMemoryCues: true,
      maxMemoryCues: 10,
      mp3OffsetCompensationMs: 26,
    });

    const root = parseStrictXml(xml);
    assert.equal(root.tag, 'DJ_PLAYLISTS');
    const collection = root.children.find((c) => c.tag === 'COLLECTION')!;
    const playlists = root.children.find((c) => c.tag === 'PLAYLISTS')!;
    assert.equal(collection.attrs.Entries, '12');
    assert.equal(collection.children.length, 12);

    const trackIds = new Set(collection.children.map((t) => t.attrs.TrackID));
    const plNode = playlists.children[0].children[0];
    assert.equal(plNode.attrs.Entries, '12');
    assert.equal(plNode.attrs.Name, 'Röhre & Friends <Set>');
    for (const ref of plNode.children) {
      assert.ok(trackIds.has(ref.attrs.Key), `Dangling playlist Track Key=${ref.attrs.Key}`);
    }

    const byId = (id: string) => collection.children.find((t) => t.attrs.TrackID === id)!;

    // Track 1: explicit metadata overriding filename
    const t1 = byId('1');
    assert.equal(t1.attrs.Name, 'Iron Furnace');
    assert.equal(t1.attrs.Artist, 'Klangwerk');
    assert.equal(t1.attrs.Album, 'Industrial EP');
    assert.equal(t1.attrs.Genre, 'Hard Techno');
    assert.equal(t1.attrs.Tonality, 'Bm');
    assert.ok(t1.attrs.Comments.includes('header-verified'));
    assert.equal(t1.attrs.Location.startsWith('file://localhost/D:/ClubUSB/'), true);
    assert.equal(t1.attrs.Location.includes('Contents/'), false);

    // Track 2 & 3: Phrygian/Dorian Classic minor keys + CLIP comment
    assert.equal(byId('2').attrs.Tonality, 'F#m');
    assert.equal(byId('3').attrs.Tonality, 'Bm');
    assert.ok(byId('3').attrs.Comments.includes('CLIP:0.8dBTP'));
    assert.ok(byId('3').attrs.Comments.includes('CDJ:incompatible(header-verified)'));

    // Track 4: dynamic 3/4 Metro
    const t4Tempo = byId('4').children.find((c) => c.tag === 'TEMPO')!;
    assert.equal(t4Tempo.attrs.Metro, '3/4');
    assert.equal(byId('4').attrs.Tonality, 'G');

    // Track 5: fractional BPM 145.327 + 6/8 Metro + +26ms MP3 shift
    const t5 = byId('5');
    assert.equal(t5.attrs.AverageBpm, '145.327');
    const t5Tempo = t5.children.find((c) => c.tag === 'TEMPO')!;
    assert.equal(t5Tempo.attrs.Metro, '6/8');
    assert.equal(t5Tempo.attrs.Inizio, '0.126'); // 0.100 + 0.026
    const t5HotA = t5.children.find((c) => c.tag === 'POSITION_MARK' && c.attrs.Num === '0')!;
    assert.equal(t5HotA.attrs.Start, '32.026'); // 32.000 + 0.026

    // Track 6: Windows URI special chars properly encoded without %3A
    assert.equal(byId('6').attrs.Location, 'file://localhost/D:/ClubUSB/Sets/DJ%20A%20%26%20B/Track%20%231%20%28Mix%29%20%5B2026%5D.mp3');

    // Track 7: AIFF Bbm
    assert.equal(byId('7').attrs.Kind, 'AIFF File');
    assert.equal(byId('7').attrs.Tonality, 'Bbm');

    // Track 8: ALAC + metadata estimate tag
    assert.equal(byId('8').attrs.Kind, 'ALAC File');
    assert.ok(byId('8').attrs.Comments.includes('meta-est'));

    // Track 9 & 10: AAC File & OGG File (never MP3 File!)
    assert.equal(byId('9').attrs.Kind, 'AAC File');
    assert.equal(byId('10').attrs.Kind, 'OGG File');

    // Track 11: 8 Hot Cues (0..7) + 10 Memory Cues (-1) preserving Outro!
    const t11 = byId('11');
    const t11Hot = t11.children.filter((c) => c.tag === 'POSITION_MARK' && c.attrs.Num !== '-1');
    const t11Mem = t11.children.filter((c) => c.tag === 'POSITION_MARK' && c.attrs.Num === '-1');
    assert.equal(t11Hot.length, 8);
    assert.equal(t11Mem.length, 10);
    assert.equal(t11Mem[t11Mem.length - 1].attrs.Name, sixteenSections[15].name);

    // Track 12: sanitized control chars, deduplicated hot cue slot 0 & deduped memory ms
    const t12 = byId('12');
    assert.equal(t12.attrs.Name, 'Röhre & <Stahl> "Live" \'Edit\'');
    assert.equal(t12.attrs.Artist, 'Düsseldorf Collective');
    const t12Hot = t12.children.filter((c) => c.tag === 'POSITION_MARK' && c.attrs.Num !== '-1');
    const t12Mem = t12.children.filter((c) => c.tag === 'POSITION_MARK' && c.attrs.Num === '-1');
    assert.equal(t12Hot.length, 2);
    assert.ok(t12Hot[0].attrs.Name.length <= 32);
    assert.equal(t12Hot[1].attrs.Name, 'Cue B & <Test>');
    assert.equal(t12Mem.length, 2); // 12.345 duplicate collapsed
  });

  it('honors duplicateHotCuesAsMemoryCues=false for both tracks with and without explicit memoryCues', () => {
    const xmlNoDup = generateRekordboxXml([tracks[0], tracks[11]], 'NoDup', {
      duplicateHotCuesAsMemoryCues: false,
      baseDirectoryPath: '/Volumes/USB',
    });
    const root = parseStrictXml(xmlNoDup);
    const col = root.children.find((c) => c.tag === 'COLLECTION')!;
    const t1Mem = col.children[0].children.filter((c) => c.tag === 'POSITION_MARK' && c.attrs.Num === '-1');
    const t12Mem = col.children[1].children.filter((c) => c.tag === 'POSITION_MARK' && c.attrs.Num === '-1');
    assert.equal(t1Mem.length, 0); // no memoryCues provided -> 0 mirrored
    assert.equal(t12Mem.length, 1); // 12.345 matches Hot Cue A and is suppressed, 180.0 stays!
    assert.equal(t12Mem[0].attrs.Start, '180.000');
  });

  it('reports honest warnings for relative paths, MP3 padding, and metadata-only entries', () => {
    assert.ok(getMp3PaddingWarning(tracks[4]));
    assert.equal(getMp3PaddingWarning(tracks[0]), null);
    const warnings = inspectRekordboxExportWarnings(tracks);
    assert.ok(warnings.some((w) => w.includes('No absolute folder path')));
    assert.ok(warnings.some((w) => w.includes('2 MP3 tracks')));
    assert.ok(warnings.some((w) => w.includes('1 track checked from metadata only')));
  });

  it('generates strictly valid XML from DEFAULT_SEE_ME_COMING_CONFIG & SEE_ME_COMING_TIMELINE with zero fabricated Contents/ paths', () => {
    const entry = buildTrackCdjEntry(
      DEFAULT_SEE_ME_COMING_CONFIG,
      SEE_ME_COMING_TIMELINE,
      null,
      DEFAULT_SEE_ME_COMING_CONFIG.preRollSeconds,
      'cdj-3000'
    );
    assert.equal(entry.relativePath.includes('Contents/'), false);
    assert.equal(entry.headerVerified, false);
    const xml = generateTrackRekordboxXml(entry, 'See Me Coming Check', {
      baseDirectoryPath: '/Volumes/TRACKSPEC_USB',
      keyFormat: 'classic',
    });
    const root = parseStrictXml(xml);
    const track = root.children.find((c) => c.tag === 'COLLECTION')!.children[0];
    assert.equal(track.attrs.Name, DEFAULT_SEE_ME_COMING_CONFIG.trackTitle);
    assert.equal(track.attrs.Artist, DEFAULT_SEE_ME_COMING_CONFIG.artistOrProject);
    assert.equal(track.attrs.Location.includes('Contents/'), false);
    assert.ok(track.attrs.Comments.includes('meta-est'));
    const expectedMemCount = Math.min(10, SEE_ME_COMING_TIMELINE.filter((s) => s.startBar > 0).length);
    assert.equal(
      track.children.filter((c) => c.tag === 'POSITION_MARK' && c.attrs.Num === '-1').length,
      expectedMemCount
    );
  });

  it('correctly maps modal scales (Dorian, Phrygian, Lydian, Mixolydian) to Camelot and Classic keys', () => {
    // D Dorian belongs to Minor family -> 7A (Dm)
    assert.equal(toCamelotKey('D', 'Dorian'), '7A');
    // E Phrygian belongs to Minor family -> 9A (Em)
    assert.equal(toCamelotKey('E', 'Phrygian'), '9A');
    // F Lydian belongs to Major family -> 7B (F)
    assert.equal(toCamelotKey('F', 'Lydian'), '7B');
    // G Mixolydian belongs to Major family -> 9B (G)
    assert.equal(toCamelotKey('G', 'Mixolydian'), '9B');
    // A Minor / Aeolian -> 8A
    assert.equal(toCamelotKey('A', 'Minor'), '8A');
    assert.equal(toCamelotKey('A', 'Aeolian'), '8A');
    // C Major -> 8B
    assert.equal(toCamelotKey('C', 'Major'), '8B');
    // Classic key representations
    assert.equal(toClassicRekordboxKey('D', 'Dorian'), 'Dm');
    assert.equal(toClassicRekordboxKey('E', 'Phrygian'), 'Em');
    assert.equal(toClassicRekordboxKey('F', 'Lydian'), 'F');
    assert.equal(toClassicRekordboxKey('G', 'Mixolydian'), 'G');
    assert.equal(toClassicRekordboxKey('A#', 'Minor'), 'Bbm');
  });

  it('preserves diverse dynamic time signatures in TEMPO Metro attribute', () => {
    assert.equal(normalizeRekordboxMetro('3/4'), '3/4');
    assert.equal(normalizeRekordboxMetro('4/4'), '4/4');
    assert.equal(normalizeRekordboxMetro('6/8'), '6/8');
    assert.equal(normalizeRekordboxMetro('7/8'), '7/8');
    assert.equal(normalizeRekordboxMetro('5/4'), '5/4');
    assert.equal(normalizeRekordboxMetro(undefined), '4/4');
    assert.equal(normalizeRekordboxMetro('invalid'), '4/4');
  });

  it('generates a 50-track export with perfect collection counts, playlist keys, and XML safety', () => {
    const header: ParsedAudioHeader = {
      format: 'WAV',
      codecLabel: 'PCM 24-bit',
      sampleRateHz: 44100,
      channels: 2,
      bitDepth: 24,
      bitrateKbps: 2116,
      isFloatPcm: false,
      isExtensibleWav: false,
    };
    const bulkTracks: UsbTrackEntry[] = [];
    for (let i = 1; i <= 50; i++) {
      bulkTracks.push(
        makeEntry(
          String(i),
          `Track_${i}_[VIP]_&_Dub.wav`,
          `Sets/Festival2026/Track_${i}_[VIP]_&_Dub.wav`,
          header,
          {
            durationSec: 180 + i,
            bpm: 140 + (i % 20),
            camelotKey: `${(i % 12) + 1}A`,
            cues: [
              { name: `Hot Cue ${i}`, timeSec: 16.0, hotCueIndex: 0, colorRgb: [255, 68, 68], category: 'Intro' },
              { name: `Drop ${i}`, timeSec: 64.0, hotCueIndex: 1, colorRgb: [255, 170, 0], category: 'Drop' },
            ],
            memoryCues: [
              { name: `Mem ${i}`, timeSec: 16.0, category: 'Intro' },
              { name: `Break ${i}`, timeSec: 96.0, category: 'Break' },
            ],
          }
        )
      );
    }

    const xml = generateRekordboxXml(bulkTracks, 'Festival 2026 Mainstage', {
      baseDirectoryPath: '/Volumes/PIONEER_DJ',
      keyFormat: 'camelot',
      duplicateHotCuesAsMemoryCues: true,
    });

    const root = parseStrictXml(xml);
    const collection = root.children.find((c) => c.tag === 'COLLECTION')!;
    assert.equal(collection.attrs.Entries, '50');
    assert.equal(collection.children.length, 50);

    const playlists = root.children.find((c) => c.tag === 'PLAYLISTS')!;
    const rootNode = playlists.children.find((c) => c.tag === 'NODE')!;
    const playlistNode = rootNode.children.find((c) => c.tag === 'NODE' && c.attrs.Type === '1')!;
    assert.equal(playlistNode.attrs.Entries, '50');
    assert.equal(playlistNode.children.length, 50);

    // Verify all track keys in playlist match collection TrackIDs 1..50
    for (let i = 0; i < 50; i++) {
      const trackId = String(i + 1);
      assert.equal(collection.children[i].attrs.TrackID, trackId);
      assert.equal(playlistNode.children[i].attrs.Key, trackId);
      assert.ok(collection.children[i].attrs.Location.startsWith('file://localhost/Volumes/PIONEER_DJ/'));
      assert.ok(collection.children[i].attrs.Comments.includes('verified'));
    }
  });
});

