class CasinoAudio {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.voiceEnabled = false;
  }

  #ensureCtx() {
    if (!this.enabled) return null;
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  playTone(freq, duration = 0.08, type = 'sine', volume = 0.12, delay = 0) {
    const ctx = this.#ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration);
  }

  playChip() {
    this.playTone(980, 0.045, 'triangle', 0.14);
    this.playTone(1480, 0.035, 'sine', 0.08, 0.02);
  }

  playTick() {
    this.playTone(720, 0.025, 'square', 0.06);
  }

  playChime() {
    this.playTone(523.25, 0.12, 'triangle', 0.11, 0);
    this.playTone(659.25, 0.12, 'triangle', 0.11, 0.08);
    this.playTone(783.99, 0.18, 'triangle', 0.13, 0.16);
  }

  playWin() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, idx) => this.playTone(n, 0.18, 'triangle', 0.15, idx * 0.09));
  }

  playError() {
    this.playTone(220, 0.16, 'sawtooth', 0.1);
  }

  speak(text) {
    if (!this.enabled || !this.voiceEnabled) return;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.rate = 1.05;
        utter.pitch = 1.05;
        window.speechSynthesis.speak(utter);
      } catch {
        // Ignore speech synthesis failures
      }
    }
  }
}

export const casinoAudio = new CasinoAudio();
