/**
 * Looping New-Order Alarm Engine (Web Audio API — zero external MP3 dependency!)
 * Plays a crisp, urgent two-tone retail order bell loop until provider acknowledges.
 */
class OrderAlarmEngine {
  private ctx: AudioContext | null = null;
  private loopTimer: any = null;
  private running = false;

  private ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  private playChimeBurst() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const notes = [880, 1174.66, 880, 1318.51];
    notes.forEach((freq, idx) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.28, now + idx * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 0.22);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.24);
    });
  }

  start() {
    this.ensureContext();
    if (this.running) return;
    this.running = true;
    this.playChimeBurst();
    this.loopTimer = setInterval(() => {
      if (!this.running) return;
      this.playChimeBurst();
    }, 1800);
  }

  stop() {
    this.running = false;
    if (this.loopTimer) {
      clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
  }

  testOnce() {
    this.ensureContext();
    this.playChimeBurst();
  }
}

export const orderAlarm = new OrderAlarmEngine();
