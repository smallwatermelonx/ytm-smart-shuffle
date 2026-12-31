import { computeFadeGain } from '../core/audio-fade';

/**
 * Non-invasive Smooth Audio Fader for YouTube Music's `<video>` element.
 * Uses native `video.volume` scaling relative to the live baseline volume
 * (preserving YTM loudness normalization and user volume slider adjustments,
 * with zero CORS/DRM audio silencing risk).
 */
export class YtmAudioFader {
  private enabled = true;
  private fadeDurationSec = 3;

  private video: HTMLVideoElement | null = null;
  private baseVolume = 1;
  private lastSetVolume: number | null = null;
  private lastAppliedGain = 1;
  private resumeStartedAtMs: number | null = null;
  private lastSrc = '';

  private rafId: number | null = null;
  private attachPollTimer: number | null = null;

  start(): void {
    this.tryAttachVideo();
    if (this.attachPollTimer === null) {
      this.attachPollTimer = window.setInterval(() => {
        this.tryAttachVideo();
      }, 1500);
    }
  }

  destroy(): void {
    this.stopLoop();
    if (this.attachPollTimer !== null) {
      window.clearInterval(this.attachPollTimer);
      this.attachPollTimer = null;
    }
    this.restoreBaseVolume();
    this.detachVideo();
  }

  updateConfig(config: { enabled: boolean; durationSec: number }): void {
    const wasEnabled = this.enabled;
    this.enabled = config.enabled;
    this.fadeDurationSec = Math.max(0, config.durationSec);

    if (!this.enabled) {
      this.stopLoop();
      if (wasEnabled) {
        this.restoreBaseVolume();
      }
      return;
    }

    this.tryAttachVideo();
    if (this.video && !this.video.paused && !this.video.ended) {
      this.startLoop();
    }
  }

  /**
   * Coordinates smoothly when transition mute releases onto a newly selected
   * randomized starting track so unmuting never produces an abrupt loudness pop.
   */
  notifyTransitionUnmute(): void {
    if (!this.enabled) return;
    this.tryAttachVideo();
    if (!this.video) return;
    this.resumeStartedAtMs = performance.now();
    this.applyCurrentFrameGain();
    this.startLoop();
  }

  private tryAttachVideo(): void {
    const liveVideo = document.querySelector('video');
    if (!liveVideo || liveVideo === this.video) return;

    this.detachVideo();
    this.video = liveVideo;
    this.baseVolume = this.video.volume > 0 ? this.video.volume : 1;
    this.lastSetVolume = null;
    this.lastAppliedGain = 1;
    this.lastSrc = this.video.currentSrc || this.video.src || '';

    this.video.addEventListener('volumechange', this.onVolumeChange);
    this.video.addEventListener('play', this.onPlay);
    this.video.addEventListener('pause', this.onPause);
    this.video.addEventListener('ended', this.onEnded);
    this.video.addEventListener('loadedmetadata', this.onTrackLoaded);
    this.video.addEventListener('seeked', this.onSeeked);

    if (this.enabled && !this.video.paused && !this.video.ended) {
      this.startLoop();
    }
  }

  private detachVideo(): void {
    if (!this.video) return;
    this.video.removeEventListener('volumechange', this.onVolumeChange);
    this.video.removeEventListener('play', this.onPlay);
    this.video.removeEventListener('pause', this.onPause);
    this.video.removeEventListener('ended', this.onEnded);
    this.video.removeEventListener('loadedmetadata', this.onTrackLoaded);
    this.video.removeEventListener('seeked', this.onSeeked);
    this.video = null;
  }

  private onVolumeChange = (): void => {
    if (!this.video) return;
    const currentVol = this.video.volume;
    // Chrome fires `volumechange` asynchronously after setting `video.volume`.
    // Ignore events that match the exact volume we just wrote during a fade.
    if (
      this.lastSetVolume !== null &&
      Math.abs(currentVol - this.lastSetVolume) < 0.005
    ) {
      return;
    }
    this.lastSetVolume = null;
    // User dragged the volume slider or YTM updated loudness normalization
    if (currentVol > 0 || this.lastAppliedGain >= 0.99) {
      this.baseVolume = Math.max(0, Math.min(1, currentVol));
    }
  };

  private onTrackLoaded = (): void => {
    if (!this.video) return;
    const src = this.video.currentSrc || this.video.src || '';
    if (src && src !== this.lastSrc) {
      this.lastSrc = src;
      this.resumeStartedAtMs = null;
    }
    if (this.enabled && !this.video.paused) {
      this.applyCurrentFrameGain();
      this.startLoop();
    }
  };

  private onPlay = (): void => {
    if (!this.video || !this.enabled) return;
    if (this.video.currentTime > 1.5) {
      this.resumeStartedAtMs = performance.now();
    } else {
      this.resumeStartedAtMs = null;
    }
    this.startLoop();
  };

  private onPause = (): void => {
    this.stopLoop();
    this.resumeStartedAtMs = null;
    this.restoreBaseVolume();
  };

  private onEnded = (): void => {
    this.stopLoop();
    this.resumeStartedAtMs = null;
    this.restoreBaseVolume();
  };

  private onSeeked = (): void => {
    this.resumeStartedAtMs = null;
    if (this.enabled) {
      this.applyCurrentFrameGain();
    }
  };

  private startLoop(): void {
    if (this.rafId !== null || !this.enabled) return;
    const tick = (): void => {
      this.rafId = null;
      if (!this.enabled || !this.video || this.video.paused || this.video.ended) {
        return;
      }
      this.applyCurrentFrameGain();
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private applyCurrentFrameGain(): void {
    if (!this.video || !this.enabled) return;
    const resumeElapsedSec =
      this.resumeStartedAtMs !== null
        ? (performance.now() - this.resumeStartedAtMs) / 1000
        : null;

    if (resumeElapsedSec !== null && resumeElapsedSec >= 0.3) {
      this.resumeStartedAtMs = null;
    }

    const gain = computeFadeGain({
      currentTime: this.video.currentTime,
      duration: this.video.duration,
      fadeDurationSec: this.fadeDurationSec,
      resumeElapsedSec,
    });

    this.lastAppliedGain = gain;
    const targetVol = Math.max(0, Math.min(1, this.baseVolume * gain));
    if (Math.abs(this.video.volume - targetVol) < 0.002) {
      return;
    }

    this.lastSetVolume = targetVol;
    this.video.volume = targetVol;
  }

  private restoreBaseVolume(): void {
    if (!this.video) return;
    this.lastAppliedGain = 1;
    const safeVol = Math.max(0, Math.min(1, this.baseVolume));
    if (Math.abs(this.video.volume - safeVol) < 0.002) return;
    this.lastSetVolume = safeVol;
    this.video.volume = safeVol;
  }
}
