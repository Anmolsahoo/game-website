import { casinoAudio } from './audio.js';

export const WHEEL_ORDER = [7, 9, 2, 5, 4, 8, 0, 6, 3, 1];
export const DIGIT_COLORS = {
  0: '#d4e92b',
  1: '#ffe033',
  2: '#39e639',
  3: '#ff3b30',
  4: '#8a4fff',
  5: '#ff7f1f',
  6: '#e622b8',
  7: '#1de2ff',
  8: '#f5b82e',
  9: '#2255ff',
};

export class SpinWheelCanvas {
  constructor(canvas, centerOrbEl) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.centerOrbEl = centerOrbEl;
    this.rotation = 0; // radians; 0 means index 0 (number 7) is centered at top (-PI/2)
    this.animFrame = null;
    this.draw();
  }

  setCenterDigit(digit) {
    if (this.centerOrbEl) {
      this.centerOrbEl.textContent = String(digit);
    }
  }

  snapToDigit(digit) {
    const idx = WHEEL_ORDER.indexOf(Number(digit));
    if (idx === -1) return;
    const sliceAngle = (Math.PI * 2) / WHEEL_ORDER.length;
    this.rotation = -idx * sliceAngle;
    this.setCenterDigit(digit);
    this.draw();
  }

  spinToDigit(targetDigit, durationMs = 6000) {
    return new Promise((resolve) => {
      if (this.animFrame) {
        cancelAnimationFrame(this.animFrame);
      }
      const idx = WHEEL_ORDER.indexOf(Number(targetDigit));
      const sliceAngle = (Math.PI * 2) / WHEEL_ORDER.length;

      // Target angle so slice `idx` aligns with 12 o'clock (-PI/2)
      const desiredBase = -idx * sliceAngle;
      const currentMod = ((this.rotation % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const desiredMod = ((desiredBase % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      let delta = desiredMod - currentMod;
      if (delta <= 0) delta += Math.PI * 2;

      const extraRotations = 6 * Math.PI * 2;
      const startRotation = this.rotation;
      const targetRotation = startRotation + extraRotations + delta;
      const startTime = performance.now();
      let lastSliceTick = -1;

      const step = (now) => {
        const elapsed = now - startTime;
        const t = Math.min(1, elapsed / durationMs);
        // Quartic ease-out for crisp realistic deceleration
        const eased = 1 - Math.pow(1 - t, 4);
        this.rotation = startRotation + (targetRotation - startRotation) * eased;

        const currentSlice = Math.floor(this.rotation / sliceAngle);
        if (currentSlice !== lastSliceTick) {
          lastSliceTick = currentSlice;
          if (t < 0.96) casinoAudio.playTick();
        }

        this.draw();

        if (t < 1) {
          this.animFrame = requestAnimationFrame(step);
        } else {
          this.animFrame = null;
          this.setCenterDigit(targetDigit);
          resolve();
        }
      };

      this.animFrame = requestAnimationFrame(step);
    });
  }

  draw() {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const outerRadius = Math.min(cx, cy) - 10;
    const wheelRadius = outerRadius - 22;
    const sliceAngle = (Math.PI * 2) / WHEEL_ORDER.length;

    ctx.clearRect(0, 0, w, h);

    // Outer metallic ring
    const rimGrad = ctx.createRadialGradient(cx, cy, wheelRadius, cx, cy, outerRadius);
    rimGrad.addColorStop(0, '#0f2554');
    rimGrad.addColorStop(0.5, '#dbe7f5');
    rimGrad.addColorStop(0.85, '#64748b');
    rimGrad.addColorStop(1, '#1e293b');
    ctx.beginPath();
    ctx.arc(cx, cy, outerRadius, 0, Math.PI * 2);
    ctx.fillStyle = rimGrad;
    ctx.fill();

    // Rim indicator dots
    for (let i = 0; i < 20; i++) {
      const a = (i * Math.PI * 2) / 20 + this.rotation * 0.5;
      const dx = cx + Math.cos(a) * (outerRadius - 11);
      const dy = cy + Math.sin(a) * (outerRadius - 11);
      ctx.beginPath();
      ctx.arc(dx, dy, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = i % 2 === 0 ? '#ffe066' : '#ffffff';
      ctx.fill();
    }

    // Inner dark bezel around slices
    ctx.beginPath();
    ctx.arc(cx, cy, wheelRadius + 4, 0, Math.PI * 2);
    ctx.fillStyle = '#091533';
    ctx.fill();

    // 10 Colored Segments
    WHEEL_ORDER.forEach((digit, i) => {
      const centerAngle = -Math.PI / 2 + i * sliceAngle + this.rotation;
      const startAngle = centerAngle - sliceAngle / 2;
      const endAngle = centerAngle + sliceAngle / 2;

      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, wheelRadius, startAngle, endAngle);
      ctx.closePath();

      ctx.fillStyle = DIGIT_COLORS[digit];
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#0c162d';
      ctx.stroke();

      // Digit label rotated along radial spoke
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(centerAngle + Math.PI / 2);
      ctx.fillStyle = '#0a0f1c';
      ctx.font = 'bold 34px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(digit), 0, -wheelRadius * 0.72);
      ctx.restore();
    });

    // Subtle glossy overlay
    const gloss = ctx.createRadialGradient(cx - 40, cy - 50, 15, cx, cy, wheelRadius);
    gloss.addColorStop(0, 'rgba(255,255,255,0.22)');
    gloss.addColorStop(0.55, 'rgba(255,255,255,0.03)');
    gloss.addColorStop(1, 'rgba(0,0,0,0.18)');
    ctx.beginPath();
    ctx.arc(cx, cy, wheelRadius, 0, Math.PI * 2);
    ctx.fillStyle = gloss;
    ctx.fill();
  }
}
