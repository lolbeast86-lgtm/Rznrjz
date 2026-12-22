import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeFullLengthRhythmAndFeatures, analyzeMultiResolutionSpectrum } from './dspCore';
import { analyzeKickGrid } from './kickGrid';

const SR = 44_100;
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function wrapError(value: number, period: number): number {
  let wrapped = ((value % period) + period) % period;
  if (wrapped > period / 2) wrapped -= period;
  return wrapped;
}

function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
}

function add(
  left: Float32Array,
  right: Float32Array,
  startSec: number,
  durationSec: number,
  fn: (timeInEvent: number) => number,
  gainLeft = 1,
  gainRight = 1
): void {
  const start = Math.floor(startSec * SR);
  const count = Math.floor(durationSec * SR);
  for (let i = 0; i < count && start + i < left.length; i++) {
    if (start + i < 0) continue;
    const value = fn(i / SR);
    left[start + i] += value * gainLeft;
    right[start + i] += value * gainRight;
  }
}

function renderHardTechno(
  bpm: number,
  offsetSec: number,
  seed: number,
  realistic: boolean,
  downbeatAccent = false
): { left: Float32Array; right: Float32Array } {
  const durationSec = 24;
  const count = Math.floor(durationSec * SR);
  const left = new Float32Array(count);
  const right = new Float32Array(count);
  const random = rng(seed);
  const beatSec = 60 / bpm;
  const beats = Math.floor((durationSec - offsetSec) / beatSec);

  for (let beat = 0; beat < beats; beat++) {
    const beatTime = offsetSec + beat * beatSec;
    const kickGain = downbeatAccent && beat % 4 === 0 ? 1.10 : 0.72;
    let kickPhase = 0;
    add(left, right, beatTime, 0.30, (time) => {
      const frequency = 48 + 120 * Math.exp(-time * 38);
      kickPhase += (2 * Math.PI * frequency) / SR;
      return kickGain * Math.sin(kickPhase) * Math.exp(-time * 9);
    });

    if (realistic) {
      add(left, right, beatTime, 0.004, () => kickGain * 0.34 * (random() * 2 - 1));
      for (const subdivision of [0.25, 0.75]) {
        add(left, right, beatTime + subdivision * beatSec, 0.025, (time) =>
          0.065 * (random() * 2 - 1) * Math.exp(-time * 120)
        );
      }
    }

    for (const subdivision of realistic ? [0.25, 0.5, 0.75] : [0.5, 0.75]) {
      let bassPhase = 0;
      const start = beatTime + subdivision * beatSec;
      const rootHz = 55;
      add(left, right, start, beatSec * 0.22, (time) => {
        bassPhase += (2 * Math.PI * rootHz) / SR;
        return (realistic ? 0.42 : 0.32) * Math.sin(bassPhase) * Math.exp(-time * 7);
      });
    }

    if (beat % 4 === 1 || beat % 4 === 3) {
      add(left, right, beatTime, 0.09, (time) =>
        0.12 * (random() * 2 - 1) * Math.exp(-time * 55)
      );
    }
    add(left, right, beatTime + beatSec * 0.5, 0.035, (time) =>
      0.075 * (random() * 2 - 1) * Math.exp(-time * 100)
    );
  }

  return { left, right };
}

function renderChord(root: number, scale: 'Minor' | 'Major'): Float32Array {
  const durationSec = 8;
  const mono = new Float32Array(Math.floor(durationSec * SR));
  const intervals = scale === 'Minor' ? [0, 3, 7] : [0, 4, 7];
  const scaleNotes =
    scale === 'Minor' ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];

  // Repeated triad plus scale tones makes the key ground truth unambiguous without kick energy.
  for (const interval of intervals) {
    const frequency = 440 * Math.pow(2, (60 + root + interval - 69) / 12);
    for (let i = 0; i < mono.length; i++) {
      const time = i / SR;
      mono[i] += 0.055 * Math.sin(2 * Math.PI * frequency * time);
      mono[i] += 0.022 * Math.sin(2 * Math.PI * frequency * 2 * time);
    }
  }
  for (let note = 0; note < scaleNotes.length; note++) {
    const frequency = 440 * Math.pow(2, (60 + root + scaleNotes[note] - 69) / 12);
    const start = Math.floor(note * 0.75 * SR);
    const end = Math.min(mono.length, start + Math.floor(0.65 * SR));
    for (let i = start; i < end; i++) {
      const localTime = (i - start) / SR;
      const envelope = Math.min(1, localTime * 30) * Math.exp(-localTime * 0.8);
      mono[i] += 0.08 * envelope * Math.sin(2 * Math.PI * frequency * localTime);
    }
  }
  return mono;
}

test('kick-grid refines BPM and phase on a realistic 155 BPM hard-techno fixture', () => {
  const truthBpm = 155;
  const truthOffset = 0.173;
  const { left, right } = renderHardTechno(truthBpm, truthOffset, 1550, true);

  const grid = analyzeKickGrid(left, right, SR, true, truthBpm);
  assert.ok(grid, 'a repeated kick train should produce a grid');
  assert.ok(Math.abs(grid.bpm - truthBpm) <= 0.25, `BPM error: ${grid.bpm - truthBpm}`);
  assert.ok(
    Math.abs(wrapError(grid.phaseSec - truthOffset, 60 / truthBpm)) <= 0.025,
    `phase error: ${wrapError(grid.phaseSec - truthOffset, 60 / truthBpm) * 1_000} ms`
  );
  assert.ok(grid.confidence >= 0.38);
  assert.ok(grid.beatCount >= 8);
});

test('kick-grid resolves a half-time STFT hint to the actual four-on-the-floor tempo', () => {
  const truthBpm = 160;
  const truthOffset = 0.119;
  const { left, right } = renderHardTechno(truthBpm, truthOffset, 1600, true);

  const grid = analyzeKickGrid(left, right, SR, true, truthBpm / 2);
  assert.ok(grid, 'the double-time kick family should be detected');
  assert.ok(Math.abs(grid.bpm - truthBpm) <= 0.30, `BPM error: ${grid.bpm - truthBpm}`);
});

test('kick-grid detects bar-1 only when a repeatable four-beat accent exists', () => {
  const truthBpm = 140;
  const truthOffset = 0.217;
  const accented = renderHardTechno(truthBpm, truthOffset, 1400, true, true);
  const grid = analyzeKickGrid(accented.left, accented.right, SR, true, truthBpm);

  assert.ok(grid, 'the accented kick train should produce a grid');
  assert.ok(grid.firstSustainedDownbeatSec !== null, 'the repeated bar accent should establish bar-1');
  assert.ok(
    Math.abs(wrapError(grid.firstSustainedDownbeatSec! - truthOffset, (60 / truthBpm) * 4)) <= 0.030
  );
  assert.ok(grid.downbeatConfidence >= 0.40);

  const uniform = renderHardTechno(128, 0, 1280, true, false);
  const uniformGrid = analyzeKickGrid(uniform.left, uniform.right, SR, true, 128);
  assert.ok(uniformGrid);
  assert.equal(uniformGrid.firstSustainedDownbeatSec, null);
  assert.equal(uniformGrid.downbeatConfidence, 0);
});

test('integrated rhythm analyzer exposes the refined tempo and bar-1 anchor', () => {
  const truthBpm = 140;
  const truthOffset = 0.217;
  const { left, right } = renderHardTechno(truthBpm, truthOffset, 1400, true, true);
  const result = analyzeFullLengthRhythmAndFeatures(left, right, SR, true);

  const barSec = (60 / truthBpm) * 4;
  assert.ok(Math.abs(result.tempoAnalysis.primaryBpm - truthBpm) <= 0.30);
  assert.ok(
    Math.abs(wrapError(result.tempoAnalysis.downbeatOffsetSec - truthOffset, barSec)) <= 0.030,
    `downbeat error: ${wrapError(result.tempoAnalysis.downbeatOffsetSec - truthOffset, barSec) * 1_000} ms`
  );
});

test('whitened fractional-bin chroma identifies isolated minor and major triads', () => {
  const fixtures: Array<{ root: number; scale: 'Minor' | 'Major' }> =
    Array.from({ length: 10 }, (_, root) => [
      { root, scale: 'Minor' as const },
      { root, scale: 'Major' as const },
    ]).flat();

  for (const fixture of fixtures) {
    const mono = renderChord(fixture.root, fixture.scale);
    const estimate = analyzeMultiResolutionSpectrum(mono, mono, SR, false).keyEstimate;
    const expectedRoot = NOTE_NAMES[fixture.root];
    assert.equal(
      `${estimate.root} ${estimate.scale}`,
      `${expectedRoot} ${fixture.scale}`,
      `wrong key for ${expectedRoot} ${fixture.scale}; confidence=${estimate.confidence}`
    );
    assert.ok(estimate.confidence >= 0.20);
  }
});
