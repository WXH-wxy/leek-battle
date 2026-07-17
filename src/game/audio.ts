// 纯 WebAudio 合成音效，无需素材
class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  muted = false;

  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.5;
    this.master.connect(this.ctx.destination);
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.master && this.ctx) this.master.gain.value = m ? 0 : 0.5;
  }

  private tone(freq: number, dur: number, type: OscillatorType = 'sine', vol = 0.25, slideTo?: number) {
    if (!this.ctx || !this.master || this.muted) return;
    const t0 = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t0);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    o.connect(g).connect(this.master);
    o.start(t0);
    o.stop(t0 + dur + 0.02);
  }

  private noise(dur: number, vol = 0.3, lowpass = 4000) {
    if (!this.ctx || !this.master || this.muted) return;
    const t0 = this.ctx.currentTime;
    const len = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = lowpass;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t0);
  }

  pickup() { this.tone(620, 0.09, 'square', 0.12, 990); }
  hit() { this.noise(0.1, 0.3, 2500); this.tone(140, 0.12, 'sawtooth', 0.18, 70); }
  explosion() { this.noise(0.45, 0.4, 1200); this.tone(90, 0.35, 'sine', 0.3, 38); }
  emp() { this.tone(1400, 0.35, 'sawtooth', 0.16, 180); this.noise(0.2, 0.14, 5000); }
  dash() { this.noise(0.12, 0.16, 3500); }
  alarm() { this.tone(520, 0.16, 'square', 0.14); setTimeout(() => this.tone(520, 0.16, 'square', 0.14), 200); }
  kill() { this.tone(330, 0.1, 'square', 0.18, 520); setTimeout(() => this.tone(660, 0.12, 'square', 0.16, 880), 90); }
  door() { [523, 784, 1047].forEach((f, i) => setTimeout(() => this.tone(f, 0.18, 'triangle', 0.2), i * 110)); setTimeout(() => this.tone(1568, 0.3, 'triangle', 0.14), 380); }
  win() { [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => this.tone(f, 0.22, 'triangle', 0.2), i * 130)); }
  lose() { [420, 340, 260, 180].forEach((f, i) => setTimeout(() => this.tone(f, 0.28, 'triangle', 0.18), i * 150)); }
}

export const sfx = new Sfx();
