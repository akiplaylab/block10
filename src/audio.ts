import { AudioLifecycle } from '@akiplaylab/web-common/audio';

const notes = {
  place: [523.25, 659.25],
  incorrect: [440, 329.63],
  ten: [523.25, 659.25, 783.99, 1046.5],
};

export function initializeAudio(enabled: () => boolean) {
  let output: GainNode | undefined;
  const tones = new Map<OscillatorNode, GainNode>();
  const lifecycle = new AudioLifecycle({ enabled, release: stopSound });
  lifecycle.bindPageEvents();

  return {
    beginAnswer: () => lifecycle.begin('pending'),
    prepare: () => lifecycle.prepare(),
    settingsChanged(enabled: boolean) {
      if (enabled) lifecycle.prepare();
      else lifecycle.mute();
    },
    cancel: () => lifecycle.cancel('pending'),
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
