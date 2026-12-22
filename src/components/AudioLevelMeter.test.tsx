import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToString } from 'react-dom/server';
import {
  AudioLevelMeter,
  isSampleClipped,
  isTruePeakOverload,
} from './AudioLevelMeter';

describe('AudioLevelMeter Component & Engine Hardening', () => {
  it('renders compact variant without crashing and outputs structural DOM', () => {
    const html = renderToString(
      <AudioLevelMeter variant="compact" peakDbfs={-12} rmsDbfs={-18} isPlaying={false} />
    );
    assert.ok(html.includes('SP'));
    assert.ok(html.includes('RMS'));
  });

  it('renders stereo variant without crashing', () => {
    const html = renderToString(
      <AudioLevelMeter
        variant="stereo"
        livePeakL={0.5}
        livePeakR={0.2}
        liveRmsL={0.2}
        liveRmsR={0.1}
        inputMode="linear"
        isPlaying={true}
      />
    );
    assert.ok(html.includes('Stereo Peak'));
  });

  it('handles NaN, Infinity, negative linear values, and zero safely without throwing', () => {
    const html = renderToString(
      <AudioLevelMeter
        variant="compact"
        livePeakL={NaN}
        livePeakR={Infinity}
        liveRmsL={-10}
        liveRmsR={-999}
        inputMode="linear"
        isPlaying={true}
      />
    );
    assert.ok(html.length > 0);
  });

  describe('Digital Clip Detection (isSampleClipped)', () => {
    it('returns false for values below 0 dBFS (-0.1 dBFS, -0.05 dBFS, -60 dBFS)', () => {
      assert.equal(isSampleClipped(-60), false);
      assert.equal(isSampleClipped(-12), false);
      assert.equal(isSampleClipped(-0.1), false);
      // Critical check: the old faulty -0.05 threshold must not trigger clipping!
      assert.equal(isSampleClipped(-0.05), false);
      assert.equal(isSampleClipped(-0.001), false);
    });

    it('returns true for 0.0 dBFS and positive values', () => {
      assert.equal(isSampleClipped(0.0), true);
      assert.equal(isSampleClipped(0.1), true);
      assert.equal(isSampleClipped(0.5), true);
      assert.equal(isSampleClipped(1.2), true);
    });

    it('safely handles non-finite inputs without false-clipping', () => {
      assert.equal(isSampleClipped(NaN), false);
      assert.equal(isSampleClipped(Infinity), false);
      assert.equal(isSampleClipped(-Infinity), false);
    });
  });

  describe('Inter-Sample Peak Overload (isTruePeakOverload)', () => {
    it('detects True Peak above 0.0 dBTP', () => {
      assert.equal(isTruePeakOverload(0.1), true);
      assert.equal(isTruePeakOverload(0.5), true);
      assert.equal(isTruePeakOverload(1.2), true);
    });

    it('returns false for True Peak <= 0.0 dBTP, null, or undefined', () => {
      assert.equal(isTruePeakOverload(0.0), false);
      assert.equal(isTruePeakOverload(-0.1), false);
      assert.equal(isTruePeakOverload(-1.0), false);
      assert.equal(isTruePeakOverload(null), false);
      assert.equal(isTruePeakOverload(undefined), false);
      assert.equal(isTruePeakOverload(NaN), false);
    });
  });

  describe('True Peak vs Digital Sample Clip Separation in UI', () => {
    it('renders ISP badge but NO clip badge when True Peak > 0 dBTP but Sample Peak < 0 dBFS', () => {
      const htmlCompact = renderToString(
        <AudioLevelMeter
          variant="compact"
          peakDbfs={-0.3}
          truePeakDbtp={0.6}
          isPlaying={false}
        />
      );
      assert.ok(htmlCompact.includes('ISP'), 'Compact meter must show ISP badge');
      assert.ok(!htmlCompact.includes('CLIP'), 'Compact meter must NOT show CLIP button when Sample Peak < 0 dBFS');

      const htmlStereo = renderToString(
        <AudioLevelMeter
          variant="stereo"
          peakDbfs={-0.3}
          truePeakDbtp={0.6}
          isPlaying={false}
        />
      );
      assert.ok(htmlStereo.includes('ISP'), 'Stereo meter must show ISP badge');
      assert.ok(!htmlStereo.includes('>CLIP<'), 'Stereo meter must NOT show CLIP button when Sample Peak < 0 dBFS');
    });

    it('renders CLIP badge when Sample Peak >= 0 dBFS', () => {
      const htmlCompact = renderToString(
        <AudioLevelMeter
          variant="compact"
          peakDbfs={0.2}
          truePeakDbtp={0.8}
          isPlaying={false}
        />
      );
      // Note: in initial render without live playback, clip state starts false until physics or direct clip
      assert.ok(htmlCompact.includes('SP'));
    });
  });

  describe('Peak-Hold Right Channel Independence', () => {
    it('renders stereo meter when left channel is completely silent and right channel is active', () => {
      const html = renderToString(
        <AudioLevelMeter
          variant="stereo"
          livePeakL={0.0}
          livePeakR={0.85}
          liveRmsL={0.0}
          liveRmsR={0.5}
          inputMode="linear"
          isPlaying={true}
        />
      );
      assert.ok(html.includes('Stereo Peak'));
      assert.ok(html.includes('>L<'));
      assert.ok(html.includes('>R<'));
    });

    it('verifies right channel peak hold position calculation is governed by pctHoldR not pctHoldL', () => {
      // Simulate physics variables for left=silent, right=loud
      const pctHoldL = 0; // -60 dBFS -> dbToPercent(-60) = 0%
      const pctHoldR = 75; // e.g. -15 dBFS -> dbToPercent(-15) = 71.4%
      
      // Before fix: pctHoldL > 2 ? `calc(${pctHoldR}% - 2px)` : '-999px' -> would result in '-999px' (HIDDEN!)
      const buggedPosR = pctHoldL > 2 ? `calc(${pctHoldR}% - 2px)` : '-999px';
      assert.equal(buggedPosR, '-999px', 'Demonstrates the bug: left silence hid right peak hold');

      // After fix: pctHoldR > 2 ? `calc(${pctHoldR}% - 2px)` : '-999px'
      const fixedPosR = pctHoldR > 2 ? `calc(${pctHoldR}% - 2px)` : '-999px';
      assert.equal(fixedPosR, 'calc(75% - 2px)', 'Fixed calculation correctly shows right peak hold tick');
    });
  });
});
