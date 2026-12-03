import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { initializeAudio } from '../src/audio.ts';

class Gain {
  gain = {
    value: 0,
    setValueAtTime() {},
    exponentialRampToValueAtTime() {},
  };
  connect(target) { this.target = target; }
  disconnect() { this.target = undefined; }
}

class Tone {
  frequency = { value: 0 };
  stops = [];
  connect(target) { this.target = target; }
  disconnect() { this.target = undefined; }
  start(time) { this.startTime = time; }
  stop(time) { this.stops.push(time); }
}

function setup(t) {
  const contexts = [];
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const window = new EventTarget();
  const globals = {
    window,
    document,
    webkitAudioContext: class {
      state = 'running';
      destination = {};
      tones = [];
      gains = [];

      constructor() { contexts.push(this); }
      get currentTime() { return performance.now() / 1000; }
      async resume() { this.state = 'running'; }
      async close() { this.state = 'closed'; }
      createGain() {
        const gain = new Gain();
        this.gains.push(gain);
        return gain;
      }
      createOscillator() {
        const tone = new Tone();
        this.tones.push(tone);
        return tone;
      }
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => Reflect.deleteProperty(globalThis, name));
  }

  let enabled = true;
  const audio = initializeAudio(() => enabled);
  return {
    audio, contexts, document, window,
    setSound(value) {
      enabled = value;
      audio.settingsChanged(value);
    },
  };
}

const frequencies = context => context.tones.map(tone => tone.frequency.value);
const correctFrequencies = [523.25, 659.25, 523.25, 659.25, 783.99, 1046.5];

async function until(condition) {
  const deadline = performance.now() + 1500;
  while (!condition()) {
    assert.ok(performance.now() < deadline, 'Timed out waiting for audio recovery');
    await delay(5);
  }
}

function assertReleased(tones, gains) {
  for (const tone of tones) {
    assert.equal(tone.stops.at(-1), undefined);
    assert.equal(tone.target, undefined);
    assert.equal(tone.onended, null);
  }
  for (const gain of gains) assert.equal(gain.target, undefined);
}

test('healthy answers preserve both cues and cancel only pending audio', t => {
  const { audio, contexts } = setup(t);
  assert.equal(contexts.length, 0);
  const answer = audio.beginAnswer();
  audio.play(answer, 'place');
  audio.play(answer, 'ten');
  const [context] = contexts;
  assert.deepEqual(frequencies(context), correctFrequencies);
  assert.equal(context.gains[0].gain.value, 0.24);
  assert.ok(Math.abs(context.tones[1].startTime - context.tones[0].startTime - 0.032) < 1e-6);
  assert.ok(Math.abs(context.tones[3].startTime - context.tones[2].startTime - 0.06) < 1e-6);

  audio.cancel();
  audio.play(answer, 'incorrect');
  audio.play(audio.beginAnswer(), 'incorrect');
  assert.deepEqual(frequencies(context), [...correctFrequencies, 440, 329.63]);
  assert.ok(context.tones.every(tone => tone.stops.length === 1));
  assert.equal(contexts.length, 1);

  const tone = context.tones[0];
  const envelope = tone.target;
  tone.onended();
  assert.equal(tone.target, undefined);
  assert.equal(envelope.target, undefined);
  assert.equal(context.gains[0].target, context.destination);
});

test('interrupted audio restores both current cues after checking the clock', async t => {
  const { audio, contexts } = setup(t);
  audio.prepare();
  const [context] = contexts;
  context.state = 'interrupted';
  audio.play(audio.beginAnswer(), 'incorrect');
  const canceled = audio.beginAnswer();
  audio.play(canceled, 'incorrect');
  audio.cancel();
  audio.play(canceled, 'incorrect');
  const answer = audio.beginAnswer();
  audio.play(answer, 'place');
  audio.play(answer, 'ten');
  assert.deepEqual(frequencies(context), []);
  await until(() => context.tones.length === 6);
  assert.deepEqual(frequencies(context), correctFrequencies);
  assert.equal(contexts.length, 1);
});

test('a cue waiting longer than 150 ms is discarded', async t => {
  const { audio, contexts } = setup(t);
  audio.prepare();
  const [context] = contexts;
  context.state = 'suspended';
  let resume;
  context.resume = () => new Promise(resolve => {
    resume = () => { context.state = 'running'; resolve(); };
  });
  const answer = audio.beginAnswer();
  audio.play(answer, 'incorrect');
  await delay(100);
  resume();
  await delay(80);
  audio.play(answer, 'place');
  await until(() => context.tones.length >= 2);
  assert.deepEqual(frequencies(context), [523.25, 659.25]);
});

test('page events, mute and replacement release tones and rebuild output', async t => {
  const { audio, contexts, document, window, setSound } = setup(t);
  const initial = audio.beginAnswer();
  audio.play(initial, 'place');
  const [context] = contexts;

  document.visibilityState = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
  assertReleased(context.tones, context.gains);
  audio.play(audio.beginAnswer(), 'incorrect');
  assert.deepEqual(frequencies(context), [523.25, 659.25]);

  document.visibilityState = 'visible';
  window.dispatchEvent(new Event('pageshow'));
  audio.play(audio.beginAnswer(), 'ten');
  await until(() => context.tones.length === 6);
  assert.equal(context.gains[3].target, context.destination);

  setSound(false);
  assertReleased(context.tones, context.gains);
  audio.play(audio.beginAnswer(), 'incorrect');
  assert.equal(context.tones.length, 6);
  setSound(true);
  audio.play(audio.beginAnswer(), 'place');
  await until(() => context.tones.length === 8);

  const tones = context.tones.slice(-2);
  context.state = 'closed';
  audio.play(audio.beginAnswer(), 'incorrect');
  await until(() => contexts[1]?.tones.length === 2);
  assertReleased(tones, context.gains);
  assert.deepEqual(frequencies(contexts[1]), [440, 329.63]);
  assert.equal(contexts[1].gains[0].target, contexts[1].destination);

  window.dispatchEvent(new Event('pagehide'));
  assertReleased(contexts[1].tones, contexts[1].gains);
});
