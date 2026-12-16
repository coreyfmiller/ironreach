import type { SimEvent } from '@sim/events';
import type { PlayerId } from '@sim/types';

/**
 * Sound, synthesised rather than sampled.
 *
 * There are no audio assets in this project and nothing to licence, so every
 * sound here is generated from oscillators and filtered noise at runtime. That
 * is a real constraint and also a reasonable one: a cannon is a noise burst with
 * a low thump under it, and an explosion is the same thing slower with the
 * filter swept down. Neither needs a recording.
 *
 * Audio is the cheapest large gain in game feel available, and it was the other
 * half of not being able to tell what was happening: a fight off-screen now
 * makes a noise even before you look at the minimap.
 *
 * Browsers refuse to start audio without a user gesture, so the context stays
 * suspended until the first click and every entry point tolerates being called
 * before then.
 */

/** Hard cap on shots per second, or forty tanks firing becomes white noise. */
const MAX_SHOTS_PER_SECOND = 9;
const ALERT_COOLDOWN_SECONDS = 6;

export interface Sfx {
  /** Must be called from a user gesture before anything will be audible. */
  unlock: () => void;
  /** Turn a step's events into sound. */
  consume: (events: readonly SimEvent[], localPlayer: PlayerId) => void;
  /** Warn the player they are being attacked. Rate limited internally. */
  alert: () => void;
  setMuted: (muted: boolean) => void;
  readonly muted: boolean;
  dispose: () => void;
}

export const createSfx = (): Sfx => {
  let context: AudioContext | null = null;
  let master: GainNode | null = null;
  let noiseBuffer: AudioBuffer | null = null;
  let muted = false;

  let shotBudget = MAX_SHOTS_PER_SECOND;
  let lastBudgetRefill = 0;
  let lastAlert = -Infinity;

  const now = (): number => (context === null ? 0 : context.currentTime);

  const unlock = (): void => {
    if (context !== null) {
      if (context.state === 'suspended') void context.resume();
      return;
    }

    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (Ctor === undefined) return;

    context = new Ctor();
    master = context.createGain();
    master.gain.value = muted ? 0 : 0.22;
    master.connect(context.destination);

    // One second of white noise, reused as the source for every percussive
    // sound. Generating it per shot would allocate constantly.
    const frames = context.sampleRate;
    noiseBuffer = context.createBuffer(1, frames, context.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < frames; i++) data[i] = Math.random() * 2 - 1;

    lastBudgetRefill = context.currentTime;
  };

  const ready = (): boolean =>
    context !== null && master !== null && context.state === 'running';

  /** Filtered noise burst: the body of anything that goes bang. */
  const burst = (
    startGain: number,
    duration: number,
    filterStart: number,
    filterEnd: number,
  ): void => {
    if (context === null || master === null || noiseBuffer === null) return;
    const t = context.currentTime;

    const source = context.createBufferSource();
    source.buffer = noiseBuffer;
    source.loop = true;

    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(filterStart, t);
    filter.frequency.exponentialRampToValueAtTime(Math.max(filterEnd, 40), t + duration);

    const gain = context.createGain();
    gain.gain.setValueAtTime(startGain, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);

    source.connect(filter).connect(gain).connect(master);
    source.start(t);
    source.stop(t + duration + 0.02);
  };

  /** Sine thump, for the weight under a burst. */
  const thump = (
    startFreq: number,
    endFreq: number,
    gainValue: number,
    duration: number,
  ): void => {
    if (context === null || master === null) return;
    const t = context.currentTime;

    const osc = context.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(startFreq, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(endFreq, 20), t + duration);

    const gain = context.createGain();
    gain.gain.setValueAtTime(gainValue, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);

    osc.connect(gain).connect(master);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  };

  const blip = (freq: number, duration: number, gainValue: number): void => {
    if (context === null || master === null) return;
    const t = context.currentTime;

    const osc = context.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, t);

    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(gainValue, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);

    osc.connect(gain).connect(master);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  };

  const refillBudget = (): void => {
    if (context === null) return;
    const elapsed = context.currentTime - lastBudgetRefill;
    if (elapsed <= 0) return;
    shotBudget = Math.min(
      MAX_SHOTS_PER_SECOND,
      shotBudget + elapsed * MAX_SHOTS_PER_SECOND,
    );
    lastBudgetRefill = context.currentTime;
  };

  const alert = (): void => {
    if (!ready()) return;
    if (now() - lastAlert < ALERT_COOLDOWN_SECONDS) return;
    lastAlert = now();
    // Two rising tones: distinct from anything else in the mix, so it reads as
    // information rather than as another explosion.
    blip(660, 0.12, 0.3);
    window.setTimeout(() => blip(880, 0.16, 0.3), 110);
  };

  const consume = (
    events: readonly SimEvent[],
    localPlayer: PlayerId,
  ): void => {
    if (!ready()) return;
    refillBudget();

    let underAttack = false;

    for (const event of events) {
      switch (event.kind) {
        case 'shotFired': {
          if (shotBudget < 1) break;
          shotBudget -= 1;
          burst(0.5, 0.11, 2600, 400);
          thump(190, 70, 0.4, 0.1);
          break;
        }

        case 'damaged': {
          if (event.owner === localPlayer) underAttack = true;
          break;
        }

        case 'destroyed': {
          if (event.what === 'refinery') {
            burst(1, 1.5, 1600, 50);
            thump(90, 28, 0.9, 1.1);
          } else {
            burst(0.75, 0.55, 1800, 120);
            thump(130, 42, 0.6, 0.4);
          }
          break;
        }

        case 'produced': {
          if (event.owner === localPlayer) blip(520, 0.12, 0.22);
          break;
        }
      }
    }

    if (underAttack) alert();
  };

  const setMuted = (next: boolean): void => {
    muted = next;
    if (master !== null) master.gain.value = next ? 0 : 0.22;
  };

  const dispose = (): void => {
    void context?.close();
    context = null;
    master = null;
    noiseBuffer = null;
  };

  return {
    unlock,
    consume,
    alert,
    setMuted,
    get muted() {
      return muted;
    },
    dispose,
  };
};
