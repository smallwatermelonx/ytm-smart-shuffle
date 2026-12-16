export interface FadeGainInput {
  currentTime: number;
  duration: number;
  fadeDurationSec: number;
  /**
   * Seconds elapsed since the user resumed playback mid-track (optional).
   * Produces a gentle 0.25s micro fade-in on resume to avoid audio clicks.
   */
  resumeElapsedSec?: number | null;
}

const RESUME_MICRO_FADE_SEC = 0.25;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0, Math.min(1, value));
}

/**
 * Equal-power sine curve: perceptually smoother than linear volume ramping.
 */
function equalPowerCurve(t: number): number {
  const c = clamp01(t);
  return Math.sin((c * Math.PI) / 2);
}

/**
 * Computes the target volume multiplier in [0, 1] for Smooth Audio Fade.
 * - Track intro: fades in smoothly over ~65% of `fadeDurationSec` (capped at 2.5s)
 *   so punchy song intros are preserved while eliminating hard cuts.
 * - Track outro: fades out smoothly over the last `fadeDurationSec` seconds.
 * - Short clips (`duration <= fadeDurationSec * 2 + 2`): skips fade (returns 1).
 */
export function computeFadeGain(input: FadeGainInput): number {
  const { currentTime, duration, fadeDurationSec, resumeElapsedSec } = input;
  if (
    !Number.isFinite(fadeDurationSec) ||
    fadeDurationSec <= 0 ||
    !Number.isFinite(duration) ||
    !Number.isFinite(currentTime) ||
    currentTime < 0 ||
    duration <= fadeDurationSec * 2 + 2
  ) {
    return 1;
  }

  let gain = 1;

  // 1. Intro fade-in
  const fadeInSec = Math.min(fadeDurationSec, Math.min(2.5, Math.max(0.8, fadeDurationSec * 0.65)));
  if (currentTime < fadeInSec) {
    gain = Math.min(gain, equalPowerCurve(currentTime / fadeInSec));
  }

  // 2. Outro fade-out
  const remaining = duration - currentTime;
  if (remaining < fadeDurationSec) {
    gain = Math.min(gain, equalPowerCurve(remaining / fadeDurationSec));
  }

  // 3. Subtle resume micro fade-in (only when resuming mid-track)
  if (
    typeof resumeElapsedSec === 'number' &&
    resumeElapsedSec >= 0 &&
    resumeElapsedSec < RESUME_MICRO_FADE_SEC &&
    currentTime >= fadeInSec &&
    remaining >= fadeDurationSec
  ) {
    const t = resumeElapsedSec / RESUME_MICRO_FADE_SEC;
    const resumeGain = 0.25 + 0.75 * equalPowerCurve(t);
    gain = Math.min(gain, resumeGain);
  }

  return clamp01(gain);
}
