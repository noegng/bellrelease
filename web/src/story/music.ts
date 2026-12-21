// A slow, sparse darkroom loop synthesised with Web Audio: no audio files, nothing to license.
// Browsers only allow sound after a user gesture, so playback starts on the first click or key press.

const STORAGE_KEY = 'bellrelease-music';
const VOLUME = 0.07;
const STEP = 60 / 64 / 4; // one sixteenth note at 64 BPM
const LOOKAHEAD_S = 0.15;

// Dm, Bb, Gm, A: one bar each, as MIDI notes.
const BARS = [
  { bass: 38, chord: [62, 65, 69] },
  { bass: 34, chord: [62, 65, 70] },
  { bass: 31, chord: [62, 67, 70] },
  { bass: 33, chord: [61, 64, 69] },
];
/** Sixteenths of each bar that get a soft plucked note, and which chord tone. */
const PLUCKS: Readonly<Record<number, number>> = { 0: 0, 6: 2, 10: 1, 14: 2 };
/** A drop of water in the developing tray, twice per loop. */
const DRIPS = new Set([16 + 11, 48 + 3]);

const freq = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);

/** Short sound effects the comic plays on story beats. */
export type Cue =
  | 'page' | 'shutter' | 'coin' | 'crack' | 'thud' | 'open' | 'win'
  | 'tick' | 'phone' | 'scan' | 'match' | 'lock' | 'unlock' | 'press';

export interface Music {
  /** The comic plays music; the proof view stays silent. */
  setActive(active: boolean): void;
  /** Plays a sound effect now, if sound is on. */
  cue(cue: Cue): void;
}

export function mountMusic(button: HTMLButtonElement): Music {
  let muted = localStorage.getItem(STORAGE_KEY) === 'off';
  let active = true;
  let audio: { ctx: AudioContext; out: AudioNode; noise: AudioBuffer } | null = null;
  let step = 0;
  let nextAt = 0;

  if (typeof window.AudioContext !== 'function') button.hidden = true;

  /** Starts the loop; a browser without working Web Audio just loses the button. */
  function start(): void {
    if (audio || button.hidden) return;
    try {
      build();
    } catch {
      button.hidden = true;
    }
  }

  function build(): void {
    const ctx = new AudioContext();
    const out = ctx.createGain();
    out.gain.value = VOLUME;
    const soften = ctx.createBiquadFilter();
    soften.type = 'lowpass';
    soften.frequency.value = 2600;
    out.connect(soften).connect(ctx.destination);
    const noise = ctx.createBuffer(1, ctx.sampleRate / 10, ctx.sampleRate);
    const samples = noise.getChannelData(0);
    for (let i = 0; i < samples.length; i += 1) samples[i] = Math.random() * 2 - 1;
    audio = { ctx, out, noise };
    nextAt = ctx.currentTime + 0.05;
    window.setInterval(schedule, 25);
  }

  /** One oscillator with a percussive envelope; `slideTo` bends the pitch over the note. */
  function note(type: OscillatorType, hz: number, at: number, length: number, level: number, attack = 0.005, slideTo?: number): void {
    const { ctx, out } = audio!;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(hz, at);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, at + length);
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(level, at + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, at + length);
    osc.connect(env).connect(out);
    osc.start(at);
    osc.stop(at + length + 0.05);
  }

  /** Filtered noise; the filter sweeps from `from` to `to` Hz. */
  function noise(at: number, length: number, type: BiquadFilterType, from: number, to: number, level: number): void {
    const { ctx, out, noise: buffer } = audio!;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(from, at);
    filter.frequency.exponentialRampToValueAtTime(to, at + length);
    const env = ctx.createGain();
    env.gain.setValueAtTime(level, at);
    env.gain.exponentialRampToValueAtTime(0.0001, at + length);
    src.connect(filter).connect(env).connect(out);
    src.start(at);
    src.stop(at + length + 0.02);
  }

  /** A struck bell: a few inharmonic partials with long decays, like a darkroom timer. */
  function bell(at: number, hz: number, level: number, length: number): void {
    for (const [ratio, gain] of [[1, 1], [2.76, 0.45], [5.4, 0.25]] as const) {
      note('sine', hz * ratio, at, length / ratio ** 0.3, level * gain, 0.002);
    }
  }

  const SFX: Record<Cue, (at: number) => void> = {
    page: (at) => noise(at, 0.08, 'bandpass', 2500, 1200, 0.12),
    shutter: (at) => {
      noise(at, 0.03, 'highpass', 6000, 4000, 0.5);
      note('square', 180, at, 0.05, 0.12);
      noise(at + 0.07, 0.04, 'highpass', 5000, 3000, 0.4);
    },
    coin: (at) => {
      note('triangle', freq(88), at, 0.08, 0.2);
      note('triangle', freq(93), at + 0.06, 0.22, 0.18);
    },
    crack: (at) => {
      noise(at, 0.25, 'lowpass', 3000, 150, 0.7);
      note('sawtooth', 160, at, 0.35, 0.18, 0.005, 45);
    },
    thud: (at) => note('triangle', 220, at, 0.12, 0.25, 0.002, 140),
    open: (at) => {
      note('sawtooth', 70, at, 0.5, 0.1, 0.05, 110);
      noise(at, 0.4, 'bandpass', 400, 900, 0.15);
    },
    win: (at) => [74, 77, 81, 86].forEach((m, k) => note('triangle', freq(m), at + k * 0.14, 0.5, 0.12)),
    tick: (at) => noise(at, 0.03, 'highpass', 5000, 3500, 0.25),
    phone: (at) => {
      for (let k = 0; k < 4; k += 1) note('square', k % 2 ? 480 : 440, at + k * 0.06, 0.06, 0.05);
    },
    scan: (at) => note('sine', 600, at, 0.9, 0.08, 0.05, 1400),
    match: (at) => {
      bell(at, 1568, 0.3, 1.4);
      bell(at + 0.12, 2093, 0.2, 1.2);
    },
    lock: (at) => {
      note('square', 900, at, 0.04, 0.12);
      noise(at + 0.05, 0.12, 'bandpass', 1800, 600, 0.4);
      note('triangle', 160, at + 0.05, 0.15, 0.3, 0.002, 90);
    },
    unlock: (at) => {
      noise(at, 0.08, 'bandpass', 2400, 900, 0.35);
      [69, 74, 78].forEach((m, k) => note('triangle', freq(m), at + 0.1 + k * 0.08, 0.4, 0.12));
    },
    press: (at) => {
      note('triangle', 90, at, 0.25, 0.35, 0.002, 60);
      noise(at, 0.2, 'lowpass', 900, 200, 0.3);
    },
  };

  function play(at: number): void {
    const bar = BARS[Math.floor(step / 16) % BARS.length]!;
    const i = step % 16;
    if (i === 0) for (const n of bar.chord) note('sine', freq(n - 12), at, STEP * 16, 0.06, 0.8);
    if (i === 0 || i === 8) note('triangle', freq(bar.bass + 12), at, STEP * 6, 0.32);
    const pluck = PLUCKS[i];
    if (pluck !== undefined) note('triangle', freq(bar.chord[pluck]! + 12), at, STEP * 3, 0.06);
    if (DRIPS.has(step)) note('sine', 1900, at, 0.12, 0.08, 0.002, 900);
  }

  function schedule(): void {
    if (!audio || audio.ctx.state !== 'running') return;
    while (nextAt < audio.ctx.currentTime + LOOKAHEAD_S) {
      play(nextAt);
      nextAt += STEP;
      step = (step + 1) % (16 * BARS.length);
    }
  }

  function sync(): void {
    button.setAttribute('aria-pressed', String(!muted));
    button.textContent = muted ? '♪ Off' : '♪ On';
    if (!audio) return;
    const audible = !muted && active && !document.hidden;
    void (audible ? audio.ctx.resume() : audio.ctx.suspend());
  }

  function unlock(): void {
    if (muted) return;
    start();
    sync();
  }

  button.addEventListener('click', () => {
    muted = !muted;
    localStorage.setItem(STORAGE_KEY, muted ? 'off' : 'on');
    if (!muted) start();
    sync();
  });
  document.addEventListener('pointerdown', unlock, { once: true });
  document.addEventListener('keydown', unlock, { once: true });
  document.addEventListener('visibilitychange', sync);
  sync();

  return {
    setActive(next: boolean): void {
      active = next;
      sync();
    },
    cue(cue: Cue): void {
      if (muted || !active || !audio || audio.ctx.state !== 'running') return;
      SFX[cue](audio.ctx.currentTime + 0.01);
    },
  };
}
