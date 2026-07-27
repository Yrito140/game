// Lightweight procedural SFX via WebAudio — keeps the project a self-contained
// zip with no binary audio assets to ship.
let ctx = null;
function getCtx() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  return ctx;
}

function noiseBurst(duration, gainStart) {
  const ac = getCtx();
  const bufferSize = Math.max(1, Math.floor(ac.sampleRate * duration));
  const buffer = ac.createBuffer(1, bufferSize, ac.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < bufferSize; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize);
  const src = ac.createBufferSource();
  src.buffer = buffer;
  const gain = ac.createGain();
  gain.gain.setValueAtTime(gainStart, ac.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + duration);
  src.connect(gain).connect(ac.destination);
  src.start();
}

function tone(freqStart, freqEnd, duration, type, gainStart) {
  const ac = getCtx();
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freqStart, ac.currentTime);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), ac.currentTime + duration);
  gain.gain.setValueAtTime(gainStart, ac.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + duration);
  osc.connect(gain).connect(ac.destination);
  osc.start();
  osc.stop(ac.currentTime + duration);
}

/* ---------------- Looping engine sound (player vehicle) ---------------- */
class EngineLoop {
  constructor() {
    this.started = false;
  }
  start() {
    if (this.started) return;
    const ac = getCtx();
    this.osc = ac.createOscillator();
    this.osc2 = ac.createOscillator();
    this.gain = ac.createGain();
    this.filter = ac.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.value = 640;
    this.osc.type = 'sawtooth';
    this.osc2.type = 'square';
    this.osc.frequency.value = 58;
    this.osc2.frequency.value = 29;
    this.gain.gain.value = 0.0;
    this.osc.connect(this.filter);
    this.osc2.connect(this.filter);
    this.filter.connect(this.gain).connect(ac.destination);
    this.osc.start(); this.osc2.start();
    this.started = true;
  }
  /** @param {number} rpm01 0..1 engine load, @param {number} volume 0..1 */
  set(rpm01, volume) {
    if (!this.started) return;
    const ac = getCtx();
    const f = 48 + rpm01 * 165;
    this.osc.frequency.setTargetAtTime(f, ac.currentTime, 0.08);
    this.osc2.frequency.setTargetAtTime(f * 0.5, ac.currentTime, 0.08);
    this.filter.frequency.setTargetAtTime(420 + rpm01 * 1400, ac.currentTime, 0.1);
    this.gain.gain.setTargetAtTime(volume * 0.16, ac.currentTime, 0.12);
  }
  stop() {
    if (!this.started) return;
    const ac = getCtx();
    this.gain.gain.setTargetAtTime(0, ac.currentTime, 0.15);
  }
}

export const engineLoop = new EngineLoop();

export const sfx = {
  shootRifle() { noiseBurst(0.12, 0.5); tone(180, 60, 0.08, 'square', 0.25); },
  shootPistol() { noiseBurst(0.08, 0.35); tone(260, 90, 0.06, 'square', 0.2); },
  enemyShot() { noiseBurst(0.09, 0.16); tone(150, 55, 0.07, 'square', 0.09); },
  reload() { tone(320, 420, 0.08, 'triangle', 0.12); setTimeout(() => tone(420, 300, 0.08, 'triangle', 0.1), 220); },
  radio() { noiseBurst(0.035, 0.06); tone(520, 380, 0.05, 'square', 0.045); },
  hitmarker() { tone(900, 500, 0.05, 'sine', 0.12); },
  kill() { tone(700, 250, 0.18, 'sawtooth', 0.15); },
  grenadeThrow() { tone(150, 90, 0.12, 'sine', 0.1); },
  explosion() { noiseBurst(0.6, 0.6); tone(90, 30, 0.5, 'sine', 0.3); },
  pickup() { tone(500, 900, 0.12, 'sine', 0.15); },
  hurt() { tone(150, 60, 0.15, 'sawtooth', 0.2); },
  engineStart() { tone(80, 140, 0.4, 'sawtooth', 0.15); engineLoop.start(); },
  step() { noiseBurst(0.05, 0.06); },
  splash() { noiseBurst(0.35, 0.28); tone(420, 120, 0.25, 'sine', 0.1); },
  alert() { tone(700, 980, 0.14, 'square', 0.1); setTimeout(() => tone(980, 700, 0.14, 'square', 0.09), 160); },
  panic() { tone(520, 180, 0.3, 'triangle', 0.12); },
  buy() { tone(660, 990, 0.09, 'sine', 0.14); setTimeout(() => tone(990, 1320, 0.09, 'sine', 0.12), 90); },
  deny() { tone(220, 140, 0.16, 'square', 0.12); },
  repair() { for (let i = 0; i < 3; i++) setTimeout(() => noiseBurst(0.05, 0.18), i * 130); },
  refuel() { noiseBurst(0.5, 0.1); tone(180, 240, 0.4, 'sine', 0.06); },
  metalHit() { noiseBurst(0.06, 0.2); tone(600, 200, 0.09, 'square', 0.1); },
};
