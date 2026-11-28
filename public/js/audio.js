class CasinoAudio {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.voiceEnabled = true;
    this.cachedVoice = null;
  }

  unlock() {
    this.#ensureCtx();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.getVoices();
      } catch {
        // Ignore
      }
    }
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

  playTone(freq, duration = 0.09, type = 'triangle', volume = 0.14, delay = 0, slideToFreq = null) {
    const ctx = this.#ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (slideToFreq) {
      osc.frequency.exponentialRampToValueAtTime(slideToFreq, now + duration);
    }
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(volume, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.01);
  }

  // Crisp ceramic casino chip placement click
  playChip() {
    this.playTone(1350, 0.032, 'triangle', 0.16, 0, 720);
    this.playTone(2200, 0.025, 'sine', 0.1, 0.014, 1500);
  }

  // Mechanical roulette wheel peg click
  playTick() {
    this.playTone(880, 0.024, 'square', 0.065, 0, 420);
    this.playTone(1760, 0.018, 'triangle', 0.04, 0.004);
  }

  // Exact bright arcade bell chime heard on button actions / round start in the reference video
  playChime() {
    this.playTone(587.33, 0.11, 'triangle', 0.12, 0);     // D5
    this.playTone(739.99, 0.11, 'triangle', 0.12, 0.065); // F#5
    this.playTone(880.00, 0.14, 'triangle', 0.14, 0.13);  // A5
    this.playTone(1174.66, 0.24, 'sine', 0.15, 0.195);    // D6 shimmer
  }

  // Upbeat login / terminal boot casino bell arpeggio
  playLoginFanfare() {
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5];
    notes.forEach((n, i) => {
      this.playTone(n, 0.16, 'triangle', 0.14, i * 0.07);
      this.playTone(n * 2, 0.12, 'sine', 0.06, i * 0.07 + 0.01);
    });
  }

  // Final 5-second lock warning pip
  playCountdownBeep() {
    this.playTone(960, 0.07, 'sine', 0.11, 0);
  }

  // Winning celebration bell + coin cascade
  playWin() {
    const fanfare = [523.25, 659.25, 783.99, 1046.5, 1318.5, 1567.98];
    fanfare.forEach((n, idx) => {
      this.playTone(n, 0.22, 'triangle', 0.16, idx * 0.08);
      this.playTone(n * 2, 0.16, 'sine', 0.08, idx * 0.08 + 0.02);
    });
  }

  // Demo wallet deposit / withdrawal coin jingle
  playCoin(isWithdraw = false) {
    if (isWithdraw) {
      this.playTone(784, 0.09, 'triangle', 0.14, 0);
      this.playTone(659.25, 0.14, 'triangle', 0.14, 0.07);
      this.playTone(987.77, 0.2, 'sine', 0.12, 0.14);
    } else {
      this.playTone(987.77, 0.08, 'sine', 0.15, 0);
      this.playTone(1318.51, 0.16, 'sine', 0.16, 0.065);
      this.playTone(1760.0, 0.22, 'triangle', 0.11, 0.13);
    }
  }

  playError() {
    this.playTone(230, 0.14, 'sawtooth', 0.09, 0, 165);
    this.playTone(175, 0.16, 'sawtooth', 0.08, 0.08, 130);
  }

  #pickVoice() {
    if (this.cachedVoice) return this.cachedVoice;
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
    const voices = window.speechSynthesis.getVoices() || [];
    const preferred =
      voices.find((v) => /female|zira|samantha|victoria|karen|google uk english female|google us english/i.test(v.name)) ||
      voices.find((v) => /^en/i.test(v.lang)) ||
      voices[0] ||
      null;
    this.cachedVoice = preferred;
    return preferred;
  }

  speak(text) {
    if (!this.enabled || !this.voiceEnabled) return;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        const voice = this.#pickVoice();
        if (voice) utter.voice = voice;
        utter.rate = 1.02;
        utter.pitch = 1.12;
        utter.volume = 0.9;
        window.speechSynthesis.speak(utter);
      } catch {
        // Ignore speech synthesis failures
      }
    }
  }
}

export const casinoAudio = new CasinoAudio();
