import test from 'node:test';
import assert from 'node:assert/strict';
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
  MIN_VISIBLE_DURATION_SEC,
  panViewportByFraction,
  panViewportBySec,
  timeToCanvasX,
  zoomViewportAroundAnchor,
} from './waveformViewport';
import { DEFAULT_SEE_ME_COMING_CONFIG, SEE_ME_COMING_TIMELINE } from '../data/seeMeComingPreset';
import { computeTimelineForConfig } from './reconstruction';
import { inspectAudioHeaderBytes } from './cdjCompatibility';
import { encodeStereoWav } from './audioSeparator';

test('computeMaxZoom allows granular transient inspection down to ~250 ms', () => {
  const durationSec = 240;
  const maxZoom = computeMaxZoom(durationSec);
  const minWindow = getVisibleDuration(durationSec, maxZoom);
  assert.ok(maxZoom >= 900, `expected maxZoom >= 900 for 4m track, got ${maxZoom}`);
  assert.ok(
    Math.abs(minWindow - MIN_VISIBLE_DURATION_SEC) < 1e-6,
    `expected min visible window to equal ${MIN_VISIBLE_DURATION_SEC}s, got ${minWindow}`
  );
});

test('zoomViewportAroundAnchor keeps timestamp under cursor pinned', () => {
  const durationSec = 180;
  const initial = { zoom: 4, startSec: 30 };
  const anchorFraction = 0.35;
  const beforeVisible = getVisibleDuration(durationSec, initial.zoom);
  const anchorTimeBefore = initial.startSec + anchorFraction * beforeVisible;

  const zoomedIn = zoomViewportAroundAnchor(initial, durationSec, 32, anchorFraction);
  const afterVisible = getVisibleDuration(durationSec, zoomedIn.zoom);
  const anchorTimeAfter = zoomedIn.startSec + anchorFraction * afterVisible;

  assert.equal(zoomedIn.zoom, 32);
  assert.ok(
    Math.abs(anchorTimeAfter - anchorTimeBefore) < 1e-6,
    `anchor time drifted: before=${anchorTimeBefore}, after=${anchorTimeAfter}`
  );

  // Zooming back out to 1x resets startSec cleanly to 0
  const reset = zoomViewportAroundAnchor(zoomedIn, durationSec, 1, anchorFraction);
  assert.equal(reset.zoom, 1);
  assert.equal(reset.startSec, 0);
});

test('panViewport and clampViewport strictly enforce track boundaries', () => {
  const durationSec = 120;
  const vp = { zoom: 8, startSec: 0 }; // visible = 15s

  const pannedLeft = panViewportBySec(vp, durationSec, -10);
  assert.equal(pannedLeft.startSec, 0);

  const pannedRight = panViewportByFraction(vp, durationSec, 0.5); // +7.5s
  assert.equal(pannedRight.startSec, 7.5);

  const pannedPastEnd = panViewportBySec(vp, durationSec, 500);
  assert.equal(pannedPastEnd.startSec, 105);

  const centered = centerViewportOnTime(vp, durationSec, 60);
  assert.equal(centered.startSec, 52.5);

  const clamped = clampViewport(durationSec, 0.2, -5);
  assert.equal(clamped.zoom, 1);
  assert.equal(clamped.startSec, 0);
});

test('ensureTimeVisibleInViewport smoothly pages viewport when playhead exits window', () => {
  const durationSec = 200;
  const vp = { zoom: 10, startSec: 20 }; // window 20..40s

  // Inside safe area -> no jump
  const stay = ensureTimeVisibleInViewport(vp, durationSec, 28, 0.2);
  assert.equal(stay.startSec, 20);

  // Past right guard (>38s) -> pages forward placing playhead at 20% from left edge
  const paged = ensureTimeVisibleInViewport(vp, durationSec, 39, 0.2);
  assert.ok(Math.abs(paged.startSec - 35) < 1e-6, `expected startSec=35, got ${paged.startSec}`);

  // Before left edge -> jumps back cleanly
  const jumpedBack = ensureTimeVisibleInViewport(vp, durationSec, 10, 0.2);
  assert.ok(Math.abs(jumpedBack.startSec - 6) < 1e-6);
});

test('timeToCanvasX and canvasXToTime are exact inverses across zoom levels', () => {
  const width = 960;
  const startSec = 42.125;
  const visibleDuration = 1.5;

  for (const t of [42.125, 42.5, 43.0, 43.625]) {
    const x = timeToCanvasX(t, startSec, visibleDuration, width);
    const roundTrip = canvasXToTime(x, startSec, visibleDuration, width);
    assert.ok(Math.abs(roundTrip - t) < 1e-9);
  }
});

test('time ruler switches to millisecond precision for granular transient inspection', () => {
  const fineStep = computeGridTimeStepSec(0.5, 8);
  assert.ok(fineStep <= 0.1, `expected <= 100ms step for 500ms view, got ${fineStep}`);
  assert.equal(formatRulerTime(42.125, 0.05), '0:42.125');

  const coarseStep = computeGridTimeStepSec(180, 8);
  assert.ok(coarseStep >= 15);
  assert.equal(formatRulerTime(125, coarseStep), '2:05');

  assert.equal(formatWindowDuration(0.35), '350 ms');
  assert.equal(formatWindowDuration(3.456), '3.46 s');
});

test('computeCdjBeatgridTicks outputs Pioneer 4/4 bars, beats, and 1/2-beat subdivisions', () => {
  const bpm = 150; // 0.4s per beat, 1.6s per bar
  const downbeatOffsetSec = 0.05;
  const ticks = computeCdjBeatgridTicks(bpm, downbeatOffsetSec, 0, 2.0, 120, true);

  const bars = ticks.filter((t) => t.subdivision === 'bar');
  const beats = ticks.filter((t) => t.subdivision === 'beat');
  const halfBeats = ticks.filter((t) => t.subdivision === 'half-beat');

  assert.equal(bars.length, 2); // 0.05s (Bar 1) and 1.65s (Bar 2)
  assert.ok(Math.abs(bars[0].timeSec - 0.05) < 1e-6);
  assert.ok(Math.abs(bars[1].timeSec - 1.65) < 1e-6);
  assert.equal(beats.length, 3); // beats 2, 3, 4 of Bar 1
  assert.ok(halfBeats.length >= 4);
});

test('TrackAnalysis Pioneer CDJ compatibility & rekordbox XML export cover all CDJ profiles', () => {
  const config = DEFAULT_SEE_ME_COMING_CONFIG;
  const timeline = computeTimelineForConfig(config, SEE_ME_COMING_TIMELINE);

  // 1) Simulate a 32-bit float WAV config -> flagged incompatible on ALL Pioneer CDJ players
  const floatConfig = {
    ...config,
    bitDepth: '32-bit float' as const,
    audioInfo: {
      ...config.audioInfo,
      fileName: 'industrial_test_32f.wav',
      sampleRate: 48000,
      channels: 2,
    },
  };
  const floatEntry = buildTrackCdjEntry(floatConfig, timeline, null, 0.018);
  const floatEval = evaluateTrackForAllCdjs(floatEntry);
  assert.equal(floatEval['cdj-3000'].status, 'incompatible');
  assert.equal(floatEval['cdj-2000nxs2'].status, 'incompatible');
  assert.equal(floatEval['cdj-2000nxs'].status, 'incompatible');

  // 2) Encode a real 24-bit 48 kHz stereo Integer PCM WAV and inspect its binary header
  const left = new Float32Array(4800);
  const right = new Float32Array(4800);
  const wavBytes = encodeStereoWav(left, right, 48000, 24);
  const parsedHeader = inspectAudioHeaderBytes(wavBytes, 'industrial_test_CDJ_24bit_48k.wav');
  assert.equal(parsedHeader.isFloatPcm, false);
  assert.equal(parsedHeader.bitDepth, 24);
  assert.equal(parsedHeader.sampleRateHz, 48000);
  assert.equal(parsedHeader.channels, 2);

  const safeConfig = {
    ...config,
    bitDepth: '24-bit' as const,
    audioInfo: {
      ...config.audioInfo,
      fileName: 'industrial_test_CDJ_24bit_48k.wav',
      sampleRate: 48000,
      channels: 2,
    },
  };
  const safeEntry = buildTrackCdjEntry(safeConfig, timeline, parsedHeader, 0.024);
  const safeEval = evaluateTrackForAllCdjs(safeEntry);
  assert.equal(safeEval['cdj-3000'].status, 'compatible');
  assert.equal(safeEval['cdj-2000nxs2'].status, 'compatible');
  assert.equal(safeEval['cdj-2000nxs'].status, 'compatible');

  // 3) Generate Pioneer rekordbox XML and verify BPM, snapped Inizio, Camelot key, and Hot Cues
  const xml = generateTrackRekordboxXml(safeEntry, 'TrackSpec Test Playlist');
  assert.ok(xml.includes('<DJ_PLAYLISTS Version="1.0.0">'));
  assert.ok(xml.includes(`AverageBpm="${safeConfig.bpm.toFixed(2)}"`));
  assert.ok(xml.includes('Inizio="0.024"'));
  assert.ok(xml.includes(`Tonality="${safeEntry.camelotKey}"`));
  assert.ok(xml.includes('<POSITION_MARK'), 'expected Hot/Memory cue POSITION_MARK tags');
});
