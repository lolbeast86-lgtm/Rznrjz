/**
 * Time-domain kick-grid refinement for club/electronic material.
 *
 * The STFT/autocorrelation estimator remains the fallback. This module is deliberately
 * independent of the UI and only returns a refinement when a coherent, repeated low-end
 * transient train is measurable.
 */
export interface KickGridResult {
  bpm: number;
  phaseSec: number;
  confidence: number;
  beatCount: number;
  inlierRatio: number;
  medianTimingErrorMs: number;
  firstSustainedKickSec: number | null;
  /** Null when the recording contains no measurable 4-beat accent pattern. */
  firstSustainedDownbeatSec: number | null;
  downbeatConfidence: number;
}

interface KickEvent {
  timeSec: number;
  weight: number;
}

interface PhaseFit {
  bpm: number;
  periodSec: number;
  phaseSec: number;
  score: number;
  precision: number;
  coverage: number;
}

interface BeatMatch {
  beatIndex: number;
  timeSec: number;
  weight: number;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

const modulo = (value: number, period: number): number =>
  ((value % period) + period) % period;

function percentile(values: Float32Array, q: number): number {
  const maxSamples = 30_000;
  const stride = Math.max(1, Math.floor(values.length / maxSamples));
  const sample: number[] = [];
  for (let i = 0; i < values.length; i += stride) {
    const value = values[i];
    if (Number.isFinite(value) && value > 0) sample.push(value);
  }
  if (sample.length === 0) return 0;
  sample.sort((a, b) => a - b);
  return sample[Math.min(sample.length - 1, Math.floor((sample.length - 1) * q))];
}

function meanRange(values: Float32Array, start: number, end: number): number {
  const a = Math.max(0, start);
  const b = Math.min(values.length, end);
  if (b <= a) return 0;
  let sum = 0;
  for (let i = a; i < b; i++) sum += values[i];
  return sum / (b - a);
}

function collectKickEvents(
  chL: Float32Array,
  chR: Float32Array,
  sampleRate: number,
  isStereo: boolean
): KickEvent[] {
  const sourceLength = Math.min(chL.length, isStereo ? chR.length : chL.length);
  const decimation = Math.max(1, Math.floor(sampleRate / 4_000));
  const fs = sampleRate / decimation;
  const count = Math.floor(sourceLength / decimation);
  if (count < fs * 3) return [];

  const envLow = new Float32Array(count);
  const envClick = new Float32Array(count);
  const lowRise = new Float32Array(count);
  const clickRise = new Float32Array(count);

  const lowCutAlpha = 1 - Math.exp((-2 * Math.PI * 150) / fs);
  const clickCutAlpha = 1 - Math.exp((-2 * Math.PI * 1_200) / fs);
  const lowEnvAlpha = 1 - Math.exp(-1 / (fs * 0.008));
  const clickEnvAlpha = 1 - Math.exp(-1 / (fs * 0.0025));
  const lowRiseDelay = Math.max(1, Math.round(fs * 0.014));
  const clickRiseDelay = Math.max(1, Math.round(fs * 0.004));

  let lowState = 0;
  let clickLowState = 0;
  let lowEnvelope = 0;
  let clickEnvelope = 0;

  // Downsample by averaging, then track low-end body and broadband attack separately.
  for (let i = 0; i < count; i++) {
    const base = i * decimation;
    let mono = 0;
    for (let j = 0; j < decimation; j++) {
      const index = base + j;
      const left = Number.isFinite(chL[index]) ? chL[index] : 0;
      const right =
        isStereo && index < chR.length && Number.isFinite(chR[index]) ? chR[index] : left;
      mono += isStereo ? 0.5 * (left + right) : left;
    }
    mono /= decimation;

    lowState += lowCutAlpha * (mono - lowState);
    clickLowState += clickCutAlpha * (mono - clickLowState);
    const lowMagnitude = Math.abs(lowState);
    const clickMagnitude = Math.abs(mono - clickLowState);

    lowEnvelope += lowEnvAlpha * (lowMagnitude - lowEnvelope);
    clickEnvelope += clickEnvAlpha * (clickMagnitude - clickEnvelope);
    envLow[i] = lowEnvelope;
    envClick[i] = clickEnvelope;

    if (i >= lowRiseDelay) {
      lowRise[i] = Math.max(0, lowEnvelope - envLow[i - lowRiseDelay]);
    }
    if (i >= clickRiseDelay) {
      clickRise[i] = Math.max(0, clickEnvelope - envClick[i - clickRiseDelay]);
    }
  }

  const lowScale = percentile(lowRise, 0.97) + 1e-9;
  const clickScale = percentile(clickRise, 0.99) + 1e-9;
  if (lowScale < 1e-7 && clickScale < 1e-7) return [];

  const score = new Float32Array(count);
  let maxScore = 0;
  for (let i = 0; i < count; i++) {
    // Low-frequency attack is the main cue; a click is corroborating evidence, not a requirement.
    const value = lowRise[i] / lowScale + 0.65 * (clickRise[i] / clickScale);
    score[i] = Number.isFinite(value) ? value : 0;
    if (score[i] > maxScore) maxScore = score[i];
  }
  if (maxScore < 0.12) return [];

  const threshold = Math.max(0.10, maxScore * 0.12);
  const minGap = Math.max(1, Math.round(fs * 0.065));
  const preA = Math.round(fs * 0.040);
  const preB = Math.round(fs * 0.010);
  const peakWindow = Math.round(fs * 0.050);
  const lateA = Math.round(fs * 0.070);
  const lateB = Math.round(fs * 0.145);

  const events: KickEvent[] = [];
  let lastIndex = -minGap;

  for (let i = 2; i < count - 2; i++) {
    const value = score[i];
    if (value < threshold || value < score[i - 1] || value < score[i + 1]) continue;
    if (i - lastIndex < minGap) continue;

    const pre = meanRange(envLow, i - preA, i - preB);
    let peak = 0;
    for (let j = i; j < Math.min(count, i + peakWindow); j++) {
      if (envLow[j] > peak) peak = envLow[j];
    }
    const late = meanRange(envLow, i + lateA, i + lateB);
    const rise = Math.max(1e-8, peak - pre);
    const decayRatio = (peak - late) / rise;
    const clickSupport = clamp(clickRise[i] / clickScale, 0, 1);
    const decaySupport = clamp((decayRatio - 0.12) / 0.62, 0, 1);

    // Reject slow sidechain swells with neither a measurable decay nor an attack click.
    if (decaySupport < 0.08 && clickSupport < 0.18) continue;

    // Give a corroborating attack click substantial weight: rolling bass notes can have
    // a steep low-frequency envelope too, but are usually much less broadband than a kick.
    // Decay remains a secondary cue so low-passed / click-light kicks are not discarded.
    const weight =
      clamp(value / maxScore, 0, 1) * (0.12 + 0.78 * clickSupport + 0.10 * decaySupport);
    if (weight >= 0.035) {
      events.push({ timeSec: i / fs, weight });
      lastIndex = i;
    }
  }

  // Retain a bounded set for predictable analysis cost on long recordings.
  if (events.length > 12_000) {
    const stride = Math.ceil(events.length / 12_000);
    return events.filter((_, index) => index % stride === 0);
  }
  return events;
}

function fitPhase(events: KickEvent[], durationSec: number, bpm: number): PhaseFit | null {
  if (!Number.isFinite(bpm) || bpm < 65 || bpm > 210) return null;
  const period = 60 / bpm;
  const tolerance = Math.min(0.050, period * 0.115);
  const totalWeight = events.reduce((sum, event) => sum + event.weight, 0);
  if (totalWeight <= 1e-8) return null;

  const phaseStep = Math.max(0.0015, Math.min(0.003, period / 180));
  let best: PhaseFit | null = null;

  for (let phase = 0; phase < period; phase += phaseStep) {
    let alignedWeight = 0;
    let previousBeat = Number.NEGATIVE_INFINITY;
    let alignedBeats = 0;

    for (const event of events) {
      const beatIndex = Math.round((event.timeSec - phase) / period);
      const expected = phase + beatIndex * period;
      const error = Math.abs(event.timeSec - expected);
      if (error <= tolerance) {
        alignedWeight += event.weight * (1 - 0.25 * error / tolerance);
        if (beatIndex !== previousBeat) {
          alignedBeats++;
          previousBeat = beatIndex;
        }
      }
    }

    const precision = clamp(alignedWeight / totalWeight, 0, 1);
    const expectedBeats = Math.max(1, Math.floor((durationSec - phase) / period) + 1);
    const coverage = clamp(alignedBeats / expectedBeats, 0, 1);
    const score = 0.68 * precision + 0.32 * coverage;

    if (!best || score > best.score) {
      best = { bpm, periodSec: period, phaseSec: phase, score, precision, coverage };
    }
  }

  return best;
}

function matchesForFit(events: KickEvent[], fit: PhaseFit, tolerance: number): BeatMatch[] {
  const byBeat = new Map<number, BeatMatch>();
  for (const event of events) {
    const beatIndex = Math.round((event.timeSec - fit.phaseSec) / fit.periodSec);
    const expected = fit.phaseSec + beatIndex * fit.periodSec;
    if (Math.abs(event.timeSec - expected) > tolerance) continue;
    const previous = byBeat.get(beatIndex);
    if (!previous || event.weight > previous.weight) {
      byBeat.set(beatIndex, { beatIndex, timeSec: event.timeSec, weight: event.weight });
    }
  }
  return Array.from(byBeat.values()).sort((a, b) => a.beatIndex - b.beatIndex);
}

function linearFit(matches: BeatMatch[]): { intercept: number; period: number } | null {
  if (matches.length < 6) return null;
  const meanBeat = matches.reduce((sum, item) => sum + item.beatIndex, 0) / matches.length;
  const meanTime = matches.reduce((sum, item) => sum + item.timeSec, 0) / matches.length;
  let numerator = 0;
  let denominator = 0;
  for (const item of matches) {
    const dx = item.beatIndex - meanBeat;
    numerator += dx * (item.timeSec - meanTime);
    denominator += dx * dx;
  }
  if (denominator <= 1e-9) return null;
  const period = numerator / denominator;
  if (!Number.isFinite(period) || period <= 0) return null;
  return { intercept: meanTime - period * meanBeat, period };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : 0.5 * (sorted[middle - 1] + sorted[middle]);
}

export function analyzeKickGrid(
  chL: Float32Array,
  chR: Float32Array,
  sampleRate: number,
  isStereo: boolean,
  bpmHint: number
): KickGridResult | null {
  if (
    chL.length < sampleRate * 4 ||
    !Number.isFinite(sampleRate) ||
    sampleRate < 8_000 ||
    !Number.isFinite(bpmHint) ||
    bpmHint < 45 ||
    bpmHint > 240
  ) {
    return null;
  }

  const events = collectKickEvents(chL, chR, sampleRate, isStereo);
  if (events.length < 8) return null;

  const durationSec = chL.length / sampleRate;
  const ratios = [0.5, 1, 2];
  const candidateBpms: number[] = [];
  for (const ratio of ratios) {
    const center = bpmHint * ratio;
    for (let delta = -0.50; delta <= 0.501; delta += 0.10) {
      const candidate = center + delta;
      if (candidate < 70 || candidate > 205) continue;
      if (!candidateBpms.some((existing) => Math.abs(existing - candidate) < 0.025)) {
        candidateBpms.push(candidate);
      }
    }
  }

  let best: PhaseFit | null = null;
  for (const candidate of candidateBpms) {
    const fit = fitPhase(events, durationSec, candidate);
    if (!fit) continue;
    if (
      !best ||
      fit.score > best.score + 0.012 ||
      (Math.abs(fit.score - best.score) <= 0.012 &&
        Math.abs(fit.bpm - bpmHint) < Math.abs(best.bpm - bpmHint))
    ) {
      best = fit;
    }
  }
  if (!best) return null;

  // Fine tempo search around the best metrical family, then fit onset times over the full track.
  const coarseBpm = best.bpm;
  for (let delta = -0.12; delta <= 0.1201; delta += 0.02) {
    const fit = fitPhase(events, durationSec, coarseBpm + delta);
    if (fit && fit.score > best.score) best = fit;
  }

  const tolerance = Math.min(0.050, best.periodSec * 0.115);
  let matches = matchesForFit(events, best, tolerance);
  if (matches.length < 8) return null;

  let regression = linearFit(matches);
  if (!regression) return null;

  const residualLimit = Math.max(0.018, regression.period * 0.045);
  let inliers = matches.filter(
    (item) =>
      Math.abs(item.timeSec - (regression!.intercept + regression!.period * item.beatIndex)) <=
      residualLimit
  );
  if (inliers.length >= 8) {
    const refined = linearFit(inliers);
    if (refined) regression = refined;
  }

  const residuals = inliers.map((item) =>
    Math.abs(item.timeSec - (regression!.intercept + regression!.period * item.beatIndex))
  );
  const medianErrorSec = median(residuals);
  const inlierRatio = inliers.length / Math.max(1, matches.length);
  const finalBpm = 60 / regression.period;
  if (!Number.isFinite(finalBpm) || finalBpm < 70 || finalBpm > 205) return null;

  const expectedBeats = Math.max(1, Math.floor(durationSec / regression.period));
  const coverage = clamp(inliers.length / expectedBeats, 0, 1);
  const confidence = clamp(
    0.12 +
      0.43 * best.precision +
      0.28 * coverage +
      0.17 * inlierRatio -
      Math.min(0.12, medianErrorSec * 2),
    0.10,
    0.97
  );
  if (inliers.length < 8 || best.precision < 0.30 || confidence < 0.38) return null;

  // A run of eight consecutive verified beats is a reliable kick-grid anchor. It is NOT
  // automatically a musical downbeat: four-on-the-floor kicks can be metrically identical.
  let firstSustainedKickSec: number | null = null;
  let firstSustainedDownbeatSec: number | null = null;
  let downbeatConfidence = 0;
  let runStart: BeatMatch | null = null;
  let runLength = 0;
  let previousBeat = Number.NEGATIVE_INFINITY;
  for (const item of inliers) {
    const predicted = regression.intercept + regression.period * item.beatIndex;
    const onGrid = Math.abs(item.timeSec - predicted) <= 0.015;
    if (onGrid && item.beatIndex === previousBeat + 1) {
      runLength++;
    } else if (onGrid) {
      runStart = item;
      runLength = 1;
    } else {
      runStart = null;
      runLength = 0;
    }
    previousBeat = onGrid ? item.beatIndex : Number.NEGATIVE_INFINITY;
    if (runLength >= 8 && runStart) {
      firstSustainedKickSec = runStart.timeSec;
      break;
    }
  }

  // Infer bar phase only when a repeatable four-beat accent is measurable. Beat indices have
  // an arbitrary integer origin, so the four class averages are compared and the winning class
  // is mapped back through the regression intercept. Otherwise the caller must retain the STFT
  // downbeat estimate and lower its confidence rather than inventing a bar-1 position.
  if (firstSustainedKickSec !== null) {
    const classWeight = new Float64Array(4);
    const classCount = new Uint32Array(4);
    for (const item of inliers) {
      const beatClass = modulo(item.beatIndex, 4);
      classWeight[beatClass] += item.weight;
      classCount[beatClass]++;
    }
    const classMeans = Array.from({ length: 4 }, (_, index) =>
      classCount[index] > 0 ? classWeight[index] / classCount[index] : 0
    );
    const ranked = classMeans
      .map((value, index) => ({ value, index }))
      .sort((a, b) => b.value - a.value);
    const bestClass = ranked[0];
    const secondClass = ranked[1];
    const meanClass = classMeans.reduce((sum, value) => sum + value, 0) / 4;
    const classContrast =
      (bestClass.value - secondClass.value) / (bestClass.value + 1e-9);
    const relativeAccent = bestClass.value / (meanClass + 1e-9);
    const enoughBars = classCount[bestClass.index] >= 3 && classCount[secondClass.index] >= 3;

    if (enoughBars && classContrast >= 0.14 && relativeAccent >= 1.12) {
      const barSec = regression.period * 4;
      firstSustainedDownbeatSec = modulo(
        regression.intercept + bestClass.index * regression.period,
        barSec
      );
      downbeatConfidence = clamp(
        confidence * (0.45 + 1.8 * classContrast),
        0.20,
        0.92
      );
    }
  }

  return {
    bpm: Number(finalBpm.toFixed(3)),
    phaseSec: Number(modulo(regression.intercept, regression.period).toFixed(4)),
    confidence: Number(confidence.toFixed(2)),
    beatCount: inliers.length,
    inlierRatio: Number(inlierRatio.toFixed(3)),
    medianTimingErrorMs: Number((medianErrorSec * 1_000).toFixed(2)),
    firstSustainedKickSec:
      firstSustainedKickSec === null ? null : Number(firstSustainedKickSec.toFixed(4)),
    firstSustainedDownbeatSec:
      firstSustainedDownbeatSec === null ? null : Number(firstSustainedDownbeatSec.toFixed(4)),
    downbeatConfidence: Number(downbeatConfidence.toFixed(2)),
  };
}
