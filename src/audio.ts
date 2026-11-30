const resumeTimeoutMs = 220;
const clockSampleMs = 60;

type Recovery = { activated: boolean; context?: AudioContext; onReady: (() => void)[] };
type ScheduleSound = (context: AudioContext, elapsed: number) => void;

async function resume(context: AudioContext) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      context.resume().then(() => context.state === 'running'),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), resumeTimeoutMs); }),
    ]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export class AudioLifecycle {
  private context?: AudioContext;
  private recovery?: Recovery;
  private checkClock = false;
  private active = true;
  private generation = 0;
  private readonly enabled: () => boolean;
  private readonly release: (replacing: boolean) => void;
  private readonly createContext: () => AudioContext;

  constructor(
    enabled: () => boolean,
    release: (replacing: boolean) => void,
    createContext = () => new AudioContext(),
  ) {
    this.enabled = enabled;
    this.release = release;
    this.createContext = createContext;
  }

  beginAnswer() {
    this.cancel();
    this.prepare();
    return this.generation;
  }

  private get available() { return this.active && this.enabled(); }

  cancel() {
    this.generation++;
    if (this.recovery) this.recovery.onReady.length = 0;
  }

  hide() {
    this.active = false;
    this.mute();
  }

  mute() {
    this.recovery = undefined;
    this.checkClock = true;
    this.cancel();
    this.release(false);
  }

  show() {
    this.active = true;
    if (this.context) this.prepare(false);
  }

  prepare(activated = true) {
    if (!this.available) return;
    if (this.recovery) {
      const { context } = this.recovery;
      if (activated && !this.recovery.activated) {
        this.recovery.activated = true;
        if (context && context.state !== 'running' && context.state !== 'closed') {
          void resume(context);
        }
      }
      return;
    }

    if (!this.context) {
      if (!activated) return;
      try {
        this.context = this.createContext();
        this.checkClock = false;
      } catch {
        return;
      }
    }
    if (this.context?.state === 'running' && !this.checkClock) return;
    const recovery: Recovery = { activated, onReady: [] };
    this.recovery = recovery;
    void this.recover(this.context, recovery);
  }

  play(answer: number, maxDelay: number, schedule: ScheduleSound) {
    if (!this.available || answer !== this.generation) return;
    const requested = performance.now();
    const play = (elapsed: number) => {
      const context = this.context;
      if (this.available && answer === this.generation && !this.recovery && !this.checkClock && context?.state === 'running') {
        try { schedule(context, elapsed); } catch {}
      }
    };
    if (!this.recovery) {
      play(0);
      return;
    }
    this.recovery.onReady.push(() => {
      const elapsed = performance.now() - requested;
      if (elapsed <= maxDelay) play(elapsed);
    });
  }

  private async usable(context: AudioContext, recovery: Recovery, checkClock: boolean) {
    if (context.state === 'closed') return false;
    if (context.state !== 'running') {
      this.release(false);
      if (!await resume(context)) return false;
    }
    if (!checkClock) return true;

    const start = context.currentTime;
    for (let sample = 0; sample < 2; sample++) {
      await new Promise(resolve => setTimeout(resolve, clockSampleMs));
      if (!this.isCurrent(recovery) || context.state !== 'running') return false;
      if (context.currentTime > start) return true;
    }
    return false;
  }

  private isCurrent(recovery: Recovery) {
    return this.available && this.recovery === recovery;
  }

  private replaceContext() {
    const previous = this.context;
    this.context = undefined;
    if (previous) {
      this.release(true);
      if (previous.state !== 'closed') {
        try { void previous.close().catch(() => undefined); } catch {}
      }
    }
    return this.context = this.createContext();
  }

  private async recover(existing: AudioContext, recovery: Recovery) {
    let ready = false;
    try {
      const context = recovery.context = existing.state === 'closed' ? this.replaceContext() : existing;
      ready = await this.usable(context, recovery, this.checkClock);
      if (!ready && this.isCurrent(recovery) && context === existing) {
        const replacement = recovery.context = this.replaceContext();
        recovery.activated = false;
        ready = await this.usable(replacement, recovery, this.checkClock);
      }
    } catch {} finally {
      if (this.recovery === recovery) {
        this.recovery = undefined;
        this.checkClock = !ready;
        if (ready) recovery.onReady.forEach(play => play());
      }
    }
  }
}

const notes = {
  place: [523.25, 659.25],
  incorrect: [440, 329.63],
  ten: [523.25, 659.25, 783.99, 1046.5],
};

export function initializeAudio(enabled: () => boolean) {
  let output: GainNode | undefined;
  const tones = new Map<OscillatorNode, GainNode>();
  const lifecycle = new AudioLifecycle(enabled, stopSound, () => {
    const safari = (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    const Audio = window.AudioContext ?? safari;
    return new Audio();
  });

  const updateVisibility = () => {
    if (document.visibilityState === 'visible') lifecycle.show();
    else lifecycle.hide();
  };
  document.addEventListener('visibilitychange', updateVisibility);
  window.addEventListener('pagehide', () => lifecycle.hide());
  window.addEventListener('pageshow', updateVisibility);
  updateVisibility();

  return {
    beginAnswer: () => lifecycle.beginAnswer(),
    prepare: () => lifecycle.prepare(),
    settingsChanged(enabled: boolean) {
      if (enabled) lifecycle.prepare();
      else lifecycle.mute();
    },
    cancel: () => lifecycle.cancel(),
    play: (answer: number, name: keyof typeof notes) =>
      lifecycle.play(answer, 150, context => scheduleSound(context, name)),
  };

  function scheduleSound(context: AudioContext, name: keyof typeof notes) {
    if (!output) {
      output = context.createGain();
      output.gain.value = 0.24;
      output.connect(context.destination);
    }
    const destination = output;
    const spacing = name === 'place' ? 0.032 : name === 'incorrect' ? 0.08 : 0.06;
    const peak = name === 'incorrect' ? 0.24 : 0.45;
    const startTime = context.currentTime;
    notes[name].forEach((frequency, index) => {
      const start = startTime + index * spacing;
      const tone = context.createOscillator();
      const envelope = context.createGain();
      tone.frequency.value = frequency;
      envelope.gain.setValueAtTime(0.001, start);
      envelope.gain.exponentialRampToValueAtTime(peak, start + 0.012);
      envelope.gain.exponentialRampToValueAtTime(0.001, start + 0.14);
      tone.connect(envelope);
      envelope.connect(destination);
      tones.set(tone, envelope);
      tone.onended = () => releaseTone(tone, envelope);
      tone.start(start);
      tone.stop(start + 0.15);
    });
  }

  function stopSound() {
    output?.disconnect();
    output = undefined;
    for (const [tone, envelope] of tones) {
      try { tone.stop(); } catch {}
      releaseTone(tone, envelope);
    }
  }

  function releaseTone(tone: OscillatorNode, envelope: GainNode) {
    tone.onended = null;
    tone.disconnect();
    envelope.disconnect();
    tones.delete(tone);
  }
}
