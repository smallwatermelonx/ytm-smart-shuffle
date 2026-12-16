import { describe, expect, it } from 'vitest';
import { computeFadeGain } from '../../src/core/audio-fade';

describe('Smooth Audio Fade (computeFadeGain)', () => {
  it('fades in smoothly during track intro and reaches 1.0 in the middle', () => {
    const start = computeFadeGain({
      currentTime: 0,
      duration: 210,
      fadeDurationSec: 3,
    });
    const midIntro = computeFadeGain({
      currentTime: 0.9,
      duration: 210,
      fadeDurationSec: 3,
    });
    const middle = computeFadeGain({
      currentTime: 60,
      duration: 210,
      fadeDurationSec: 3,
    });

    expect(start).toBe(0);
    expect(midIntro).toBeGreaterThan(0.5);
    expect(midIntro).toBeLessThan(1);
    expect(middle).toBe(1);
  });

  it('fades out smoothly during the final fadeDurationSec seconds', () => {
    const beforeOutro = computeFadeGain({
      currentTime: 205,
      duration: 210,
      fadeDurationSec: 3,
    });
    const midOutro = computeFadeGain({
      currentTime: 208.5,
      duration: 210,
      fadeDurationSec: 3,
    });
    const end = computeFadeGain({
      currentTime: 210,
      duration: 210,
      fadeDurationSec: 3,
    });

    expect(beforeOutro).toBe(1);
    expect(midOutro).toBeGreaterThan(0.5);
    expect(midOutro).toBeLessThan(1);
    expect(end).toBe(0);
  });

  it('skips fade on very short tracks or disabled fadeDurationSec', () => {
    expect(
      computeFadeGain({ currentTime: 1, duration: 5, fadeDurationSec: 3 })
    ).toBe(1);
    expect(
      computeFadeGain({ currentTime: 0, duration: 200, fadeDurationSec: 0 })
    ).toBe(1);
  });

  it('applies subtle micro fade-in when resuming mid-track', () => {
    const atResume = computeFadeGain({
      currentTime: 50,
      duration: 200,
      fadeDurationSec: 3,
      resumeElapsedSec: 0,
    });
    const afterResume = computeFadeGain({
      currentTime: 50.3,
      duration: 200,
      fadeDurationSec: 3,
      resumeElapsedSec: 0.3,
    });
    expect(atResume).toBeCloseTo(0.25, 2);
    expect(afterResume).toBe(1);
  });
});
