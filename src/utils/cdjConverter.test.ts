import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  downmixToStereo,
  encodeAudioBufferToCdjWav,
  makeCdjWavFileName,
  pickCdjSampleRate,
  resampleChannelsFallback,
  type AudioBufferLike,
} from './cdjConverter';

function parseWavHeader(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const readStr = (offset: number, len: number) => {
    let s = '';
    for (let i = 0; i < len; i++) s += String.fromCharCode(view.getUint8(offset + i));
    return s;
  };
  return {
    riff: readStr(0, 4),
    riffChunkSize: view.getUint32(4, true),
    wave: readStr(8, 4),
    fmt: readStr(12, 4),
    fmtChunkSize: view.getUint32(16, true),
    audioFormat: view.getUint16(20, true),
    numChannels: view.getUint16(22, true),
    sampleRate: view.getUint32(24, true),
    byteRate: view.getUint32(28, true),
    blockAlign: view.getUint16(32, true),
    bitsPerSample: view.getUint16(34, true),
    data: readStr(36, 4),
    dataChunkSize: view.getUint32(40, true),
  };
}

function makeMockAudioBuffer(
  sampleRate: number,
  durationSec: number,
  channels: Float32Array[]
): AudioBufferLike {
  return {
    sampleRate,
    numberOfChannels: channels.length,
    duration: durationSec,
    length: channels[0].length,
    getChannelData(ch: number) {
      return channels[ch];
    },
  };
}

describe('CDJ WAV Converter Audit — sample rate pick, downmixing & file naming', () => {
  it('selects CDJ sample rate preserving 44.1k/48k and adapting high/low rates', () => {
    assert.equal(pickCdjSampleRate(44100), 44100);
    assert.equal(pickCdjSampleRate(48000), 48000);
    assert.equal(pickCdjSampleRate(88200), 48000);
    assert.equal(pickCdjSampleRate(96000), 48000);
    assert.equal(pickCdjSampleRate(192000), 48000);
    assert.equal(pickCdjSampleRate(32000), 44100);
    assert.equal(pickCdjSampleRate(22050), 44100);
    assert.equal(pickCdjSampleRate(null), 48000);
  });

  it('builds clean, filesystem-safe CDJ file names', () => {
    assert.equal(
      makeCdjWavFileName('My Track.mp3', 44100, 24),
      'My Track_CDJ_24bit_44k1.wav'
    );
    assert.equal(
      makeCdjWavFileName('Artist - Track [Special:Mix]?.flac', 48000, 16),
      'Artist - Track [Special_Mix]__CDJ_16bit_48k.wav'
    );
  });

  it('downmixes mono to stereo duplicating left to right', () => {
    const mono = new Float32Array([0.1, 0.5, -0.3]);
    const { left, right } = downmixToStereo([mono]);
    assert.equal(left.length, 3);
    assert.equal(right.length, 3);
    assert.deepEqual(Array.from(left), Array.from(mono));
    assert.deepEqual(Array.from(right), Array.from(mono));
  });

  it('downmixes stereo without alteration', () => {
    const l = new Float32Array([0.2, 0.4]);
    const r = new Float32Array([-0.2, -0.4]);
    const { left, right } = downmixToStereo([l, r]);
    assert.equal(left, l);
    assert.equal(right, r);
  });

  it('downmixes 5.1 multichannel audio with safe energy scaling to prevent clipping', () => {
    const len = 100;
    const chs = Array.from({ length: 6 }, () => new Float32Array(len).fill(0.9));
    const { left, right } = downmixToStereo(chs);
    assert.equal(left.length, len);
    assert.equal(right.length, len);
    // Peak must stay strictly within [-1.0, 1.0]
    for (let i = 0; i < len; i++) {
      assert.ok(Math.abs(left[i]) <= 1.0, `Left sample ${left[i]} exceeded 1.0`);
      assert.ok(Math.abs(right[i]) <= 1.0, `Right sample ${right[i]} exceeded 1.0`);
    }
  });
});

describe('CDJ WAV Converter Audit — sample rate conversion matrix & fallback', () => {
  it('resamples 96 kHz -> 48 kHz accurately preserving duration and frequency content', () => {
    const durationSec = 0.5;
    const inRate = 96000;
    const outRate = 48000;
    const inLen = inRate * durationSec;
    const left = new Float32Array(inLen);
    const right = new Float32Array(inLen);

    // 1 kHz sine wave
    for (let i = 0; i < inLen; i++) {
      const s = Math.sin((2 * Math.PI * 1000 * i) / inRate);
      left[i] = s * 0.8;
      right[i] = s * 0.5;
    }

    const { left: outL, right: outR } = resampleChannelsFallback(left, right, inRate, outRate);
    assert.equal(outL.length, outRate * durationSec);
    assert.equal(outR.length, outRate * durationSec);
    // Peak energy preserved without clipping
    const maxL = Math.max(...outL);
    assert.ok(maxL > 0.75 && maxL <= 0.85, `Expected ~0.8 peak, got ${maxL}`);
  });

  it('resamples 192 kHz -> 48 kHz accurately', () => {
    const durationSec = 0.25;
    const inRate = 192000;
    const outRate = 48000;
    const inLen = inRate * durationSec;
    const left = new Float32Array(inLen).fill(0.6);
    const right = new Float32Array(inLen).fill(-0.6);

    const { left: outL, right: outR } = resampleChannelsFallback(left, right, inRate, outRate);
    assert.equal(outL.length, outRate * durationSec);
    assert.equal(outR.length, outRate * durationSec);
    assert.ok(Math.abs(outL[10] - 0.6) < 0.05);
    assert.ok(Math.abs(outR[10] - (-0.6)) < 0.05);
  });

  it('upsamples 32 kHz -> 44.1 kHz accurately', () => {
    const durationSec = 0.5;
    const inRate = 32000;
    const outRate = 44100;
    const inLen = inRate * durationSec;
    const left = new Float32Array(inLen);
    const right = new Float32Array(inLen);
    for (let i = 0; i < inLen; i++) {
      left[i] = Math.sin((2 * Math.PI * 440 * i) / inRate);
      right[i] = left[i];
    }

    const { left: outL, right: outR } = resampleChannelsFallback(left, right, inRate, outRate);
    assert.equal(outL.length, Math.round(inLen * (outRate / inRate)));
    assert.equal(outR.length, outL.length);
    assert.ok(Math.abs(outL.length / outRate - durationSec) < 0.001);
  });
});

describe('CDJ WAV Converter Audit — full end-to-end WAV encoding matrix & header checks', () => {
  const cases: Array<{
    name: string;
    sourceSr: number;
    targetSr: 44100 | 48000;
    bitDepth: 16 | 24;
    numCh: number;
    durationSec: number;
  }> = [
    { name: '44.1k -> 44.1k (16-bit stereo)', sourceSr: 44100, targetSr: 44100, bitDepth: 16, numCh: 2, durationSec: 1.0 },
    { name: '44.1k -> 44.1k (24-bit stereo)', sourceSr: 44100, targetSr: 44100, bitDepth: 24, numCh: 2, durationSec: 1.0 },
    { name: '48k -> 48k (16-bit stereo)', sourceSr: 48000, targetSr: 48000, bitDepth: 16, numCh: 2, durationSec: 1.0 },
    { name: '48k -> 48k (24-bit stereo)', sourceSr: 48000, targetSr: 48000, bitDepth: 24, numCh: 2, durationSec: 1.0 },
    { name: '96k -> 48k (24-bit stereo)', sourceSr: 96000, targetSr: 48000, bitDepth: 24, numCh: 2, durationSec: 1.0 },
    { name: '192k -> 48k (24-bit stereo)', sourceSr: 192000, targetSr: 48000, bitDepth: 24, numCh: 2, durationSec: 0.5 },
    { name: '32k -> 44.1k (16-bit mono -> stereo)', sourceSr: 32000, targetSr: 44100, bitDepth: 16, numCh: 1, durationSec: 1.0 },
    { name: '48k -> 48k (24-bit 5.1 multichannel -> stereo)', sourceSr: 48000, targetSr: 48000, bitDepth: 24, numCh: 6, durationSec: 0.5 },
  ];

  for (const tc of cases) {
    it(`encodes ${tc.name} with exact RIFF headers, block-align, byte-rate, and duration`, async () => {
      const inFrames = Math.round(tc.sourceSr * tc.durationSec);
      const chs: Float32Array[] = [];
      for (let ch = 0; ch < tc.numCh; ch++) {
        const arr = new Float32Array(inFrames);
        for (let i = 0; i < inFrames; i++) {
          arr[i] = Math.sin((2 * Math.PI * (220 * (ch + 1)) * i) / tc.sourceSr) * 0.9;
        }
        chs.push(arr);
      }

      const mockBuffer = makeMockAudioBuffer(tc.sourceSr, tc.durationSec, chs);
      const converted = await encodeAudioBufferToCdjWav(mockBuffer, 'test_track.flac', {
        bitDepth: tc.bitDepth,
        targetSampleRate: tc.targetSr,
      });

      assert.equal(converted.sampleRateHz, tc.targetSr);
      assert.equal(converted.bitDepth, tc.bitDepth);
      assert.ok(Math.abs(converted.durationSec - tc.durationSec) < 0.005, 'Duration mismatch');

      const header = parseWavHeader(converted.wavBytes);
      assert.equal(header.riff, 'RIFF');
      assert.equal(header.wave, 'WAVE');
      assert.equal(header.fmt, 'fmt ');
      assert.equal(header.fmtChunkSize, 16);
      assert.equal(header.audioFormat, 1, 'AudioFormat must be 1 (Integer PCM, never 3 Float)');
      assert.equal(header.numChannels, 2, 'Pioneer CDJ requires 2 channels (Stereo)');
      assert.equal(header.sampleRate, tc.targetSr);

      const expectedBlockAlign = 2 * (tc.bitDepth / 8);
      const expectedByteRate = tc.targetSr * expectedBlockAlign;
      assert.equal(header.blockAlign, expectedBlockAlign);
      assert.equal(header.byteRate, expectedByteRate);
      assert.equal(header.bitsPerSample, tc.bitDepth);
      assert.equal(header.data, 'data');

      const expectedDataBytes = Math.round(converted.durationSec * tc.targetSr) * expectedBlockAlign;
      assert.equal(header.dataChunkSize, expectedDataBytes);
      assert.equal(header.riffChunkSize, 36 + expectedDataBytes);
      assert.equal(converted.wavBytes.byteLength, 44 + expectedDataBytes);
    });
  }

  it('guarantees peak audio clamping without wrap-around distortion when hot signals exceed 0 dBFS', async () => {
    // Intentionally create hot signals that exceed +6 dBFS (+2.0 linear)
    const inFrames = 4800;
    const hotLeft = new Float32Array(inFrames).fill(2.5);
    const hotRight = new Float32Array(inFrames).fill(-3.0);
    const mockBuffer = makeMockAudioBuffer(48000, 0.1, [hotLeft, hotRight]);

    const converted = await encodeAudioBufferToCdjWav(mockBuffer, 'hot_signal.wav', {
      bitDepth: 24,
      targetSampleRate: 48000,
    });

    // Inspect the 24-bit samples: must be clamped to +8388607 and -8388608
    const bytes = converted.wavBytes;
    for (let pos = 44; pos < bytes.byteLength; pos += 6) {
      const il = bytes[pos] | (bytes[pos + 1] << 8) | ((bytes[pos + 2] << 24) >> 8);
      const ir = bytes[pos + 3] | (bytes[pos + 4] << 8) | ((bytes[pos + 5] << 24) >> 8);
      assert.equal(il, 8388607, 'Positive clipping must be clamped to 24-bit max');
      assert.equal(ir, -8388608, 'Negative clipping must be clamped to 24-bit min');
    }
  });
});
