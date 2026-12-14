// Tests for the GestureSuggestor engine using simulated hands (no camera, no audio).
import { describe, expect, it } from 'vitest';
import { OneEuroFilter } from '1eurofilter';
import { classify, GestureEngine, DEFAULT_TUNING } from '../public/GestureSuggestor/engine.js';
import { pose, place, scenario, tiltPalm, world } from '../public/GestureSuggestor/sim.js';

const ASPECT = 4 / 3;
const makeFilter = () => new OneEuroFilter(30, DEFAULT_TUNING.smoothCutoff, DEFAULT_TUNING.smoothBeta, 1.0);

/** Play a simulated performance through the engine at the camera's frame rate. */
function perform(frame, duration, { fps = 30, settings = {}, screenHz = 60 } = {}) {
  const engine = new GestureEngine({ makeFilter, settings });
  const hits = [];
  const clicks = [];
  const frameDt = 1 / fps;
  let nextFrame = 0;
  for (let t = 0; t < duration; t += 1 / screenHz) {
    if (t >= nextFrame) {
      nextFrame += frameDt;
      const out = engine.update(t, frame(t), ASPECT);
      hits.push(...out.hits.map((h) => ({ ...h, auto: false })));
    }
    const s = engine.schedule(t, 0.08);
    hits.push(...s.hits.map((h) => ({ ...h, auto: true })));
    clicks.push(...s.clicks);
  }
  return { engine, hits, clicks };
}
const between = (list, a, b, slot) => list.filter((h) => h.time >= a && h.time < b && (!slot || h.slot === slot));
const gaps = (list) => list.slice(1).map((h, i) => h.time - list[i].time);

describe('shape recognition', () => {
  const lm = (name) => place(pose(name), { center: [0.5, 0.55], aspect: ASPECT });
  it('scores an Italian pinch as a pinch, not a fist', () => {
    const s = classify(lm('pinch'), [{ categoryName: 'None', score: 0.7 }], ASPECT);
    expect(s.pinch).toBeGreaterThan(0.8);
    expect(s.fist).toBeLessThan(0.2);
  });
  it('scores a fist as a fist, not a pinch', () => {
    const s = classify(lm('fist'), [{ categoryName: 'Closed_Fist', score: 0.85 }], ASPECT);
    expect(s.fist).toBeGreaterThan(0.8);
    expect(s.pinch).toBeLessThan(0.1);
  });
  it('a curled hand still reads as a fist when MediaPipe is unsure', () => {
    const s = classify(lm('fist'), [{ categoryName: 'None', score: 0.5 }], ASPECT);
    expect(s.fist).toBeGreaterThan(0.7);
  });
  it('a pinch held up in front of the face (palm tilted, fingers up) still scores as a pinch', () => {
    const pts = tiltPalm(pose('pinch'), 65);
    const flat = place(pts, { center: [0.5, 0.55], aspect: ASPECT });
    const s = classify(flat, [{ categoryName: 'None', score: 0.7 }], ASPECT, DEFAULT_TUNING, world(pts));
    expect(s.pinch).toBeGreaterThan(0.8);
  });
  it('the fingers-together pinch from the second real test scores as a pinch, even if MediaPipe calls it a fist', () => {
    for (const tilt of [0, 65]) {
      const pts = tilt ? tiltPalm(pose('together'), tilt) : pose('together');
      const s = classify(place(pts, { center: [0.5, 0.55], aspect: ASPECT }), [{ categoryName: 'Closed_Fist', score: 0.8 }], ASPECT, DEFAULT_TUNING, world(pts));
      expect(s.pinch).toBeGreaterThan(0.8);
      expect(s.fist).toBe(0);
    }
  });
  it('a flat hand with the fingers together and the thumb along the side is not a pinch', () => {
    const pts = pose('flat');
    for (const mpSays of ['Open_Palm', 'None']) {
      const s = classify(place(pts, { center: [0.5, 0.55], aspect: ASPECT }), [{ categoryName: mpSays, score: 0.8 }], ASPECT, DEFAULT_TUNING, world(pts));
      expect(s.pinch).toBeLessThan(0.3);
    }
  });
  it('a fist is still a fist when judged from the real 3D points', () => {
    const pts = pose('fist');
    const s = classify(place(pts, { center: [0.5, 0.55], aspect: ASPECT }), [{ categoryName: 'None', score: 0.5 }], ASPECT, DEFAULT_TUNING, world(pts));
    expect(s.pinch).toBeLessThan(0.1);
    expect(s.fist).toBeGreaterThan(0.7);
  });
  it('an open hand is neither', () => {
    const s = classify(lm('open'), [{ categoryName: 'Open_Palm', score: 0.9 }], ASPECT);
    expect(s.pinch).toBeLessThan(0.2);
    expect(s.fist).toBeLessThan(0.2);
  });
});

describe('shaking the pinch plays the shaker and sets the tempo', () => {
  for (const bpm of [60, 90, 120, 150]) {
    it(`${bpm} BPM`, () => {
      const from = 0.5;
      const cyc = 60 / bpm;
      const frame = scenario([{ slot: 'left', gesture: 'pinch', from, to: 9, bpm, shakeUntil: 9 }]);
      const { engine, hits } = perform(frame, 9);
      expect(engine.view().tempo.shared.bpm).toBeGreaterThan(bpm * 0.97);
      expect(engine.view().tempo.shared.bpm).toBeLessThan(bpm * 1.03);
      // Two hits per beat (both directions), none from auto-play while shaking.
      const window = between(hits, 2, 8, 'left');
      expect(Math.abs(window.length - (2 * 6) / cyc)).toBeLessThanOrEqual(2);
      expect(window.every((h) => !h.auto)).toBe(true);
      // Delay from the real turn (the moment the hand reverses) to the sound being triggered.
      const turns = [];
      for (let n = 0; ; n++) {
        const tt = from + ((Math.PI / 2 + n * Math.PI) * cyc) / (2 * Math.PI);
        if (tt > 9) break;
        turns.push(tt);
      }
      const delays = window.map((h) => Math.min(...turns.filter((tt) => tt <= h.time + 0.01).map((tt) => h.time - tt)));
      const avg = delays.reduce((a, b) => a + b, 0) / delays.length;
      console.log(`${bpm} BPM: ${window.length} hits, average delay after the turn ${(avg * 1000).toFixed(0)} ms, worst ${(Math.max(...delays) * 1000).toFixed(0)} ms`);
      expect(avg).toBeLessThan(0.11);
      expect(Math.max(...delays)).toBeLessThan(0.15);
    });
  }
});

describe('the tilted pinch from the first real test', () => {
  it('keeps holding the pinch the whole time while shaking', () => {
    const frame = scenario([{ slot: 'right', gesture: 'pinch', from: 0.5, to: 9, bpm: 120, shakeUntil: 9, tilt: 65 }]);
    const engine = new GestureEngine({ makeFilter });
    let dropped = 0;
    for (let i = 0; i < 270; i++) {
      const t = i / 30;
      engine.update(t, frame(t), ASPECT);
      if (t > 1 && engine.view().hands.right.gesture !== 'pinch') dropped++;
    }
    expect(dropped).toBe(0);
    expect(engine.view().tempo.shared.bpm).toBeGreaterThan(116);
    expect(engine.view().tempo.shared.bpm).toBeLessThan(124);
  });
});

describe('a slower, uneven camera', () => {
  it('still reads the tempo at 24 frames per second with one frame in ten dropped', () => {
    const bpm = 110;
    const base = scenario([{ slot: 'left', gesture: 'pinch', from: 0.5, to: 9, bpm, shakeUntil: 9 }], { jitter: 0.003, seed: 3 });
    let n = 0;
    const frame = (t) => (++n % 10 === 0 ? [] : base(t)); // a dropped frame looks like the hand vanished
    const { engine, hits } = perform(frame, 9, { fps: 24 });
    expect(engine.view().tempo.shared.bpm).toBeGreaterThan(bpm * 0.96);
    expect(engine.view().tempo.shared.bpm).toBeLessThan(bpm * 1.04);
    expect(Math.abs(between(hits, 2, 8, 'left').length - (2 * 6 * bpm) / 60)).toBeLessThanOrEqual(3);
  });
});

describe('fist punches', () => {
  it('play one kick per beat, on the punch', () => {
    const bpm = 100;
    const frame = scenario([{ slot: 'right', gesture: 'fist', from: 0.5, to: 8, bpm, shakeUntil: 8, amplitude: 0.5 }]);
    const { engine, hits } = perform(frame, 8);
    const window = between(hits, 2, 7, 'right');
    expect(Math.abs(window.length - 5 / (60 / bpm))).toBeLessThanOrEqual(1);
    expect(engine.view().tempo.shared.bpm).toBeGreaterThan(97);
    expect(engine.view().tempo.shared.bpm).toBeLessThan(103);
  });
});

describe('holding still', () => {
  it('keeps playing at the last tempo until the shape is released', () => {
    const bpm = 120;
    const frame = scenario([{ slot: 'left', gesture: 'pinch', from: 0.5, to: 9, bpm, shakeUntil: 5 }]);
    const { hits } = perform(frame, 11);
    const held = between(hits, 5.6, 9, 'left');
    expect(held.length).toBeGreaterThanOrEqual(12); // 3.4 s at 4 hits per second
    expect(held.every((h) => h.auto)).toBe(true);
    for (const g of gaps(held)) expect(Math.abs(g - 0.25)).toBeLessThan(0.02);
    // The handoff from shaking to auto-play leaves no gap longer than one beat and no double hit.
    const around = between(hits, 4, 6.5, 'left');
    for (const g of gaps(around)) {
      expect(g).toBeGreaterThan(0.15);
      expect(g).toBeLessThan(0.55);
    }
    expect(between(hits, 9.5, 11, 'left')).toHaveLength(0);
  });

  it('stays silent if the pinch is formed but never shaken', () => {
    const frame = scenario([{ slot: 'left', gesture: 'pinch', from: 0.5, to: 6, bpm: 120, shakeUntil: 0.5 }], { jitter: 0.004 });
    expect(perform(frame, 6).hits).toHaveLength(0);
  });

  it('does not play when the hand slides across once and stops', () => {
    const lm0 = pose('pinch');
    const frame = (t) => {
      const x = 0.3 + 0.3 * Math.min(1, Math.max(0, (t - 1) / 0.5));
      return [{ slot: 'left', landmarks: place(lm0, { center: [x, 0.55], aspect: ASPECT, jitter: 0.002 }), gestures: [] }];
    };
    expect(perform(frame, 4).hits).toHaveLength(0);
  });
});

describe('two hands', () => {
  it('sync on: one shared tempo from both hands, one click per beat', () => {
    const frame = scenario([
      { slot: 'left', gesture: 'pinch', from: 0.5, to: 8, bpm: 120, shakeUntil: 8 },
      { slot: 'right', gesture: 'fist', from: 0.5, to: 8, bpm: 120, shakeUntil: 8, amplitude: 0.5, startPhase: 1 },
    ]);
    const { engine, hits, clicks } = perform(frame, 8);
    const v = engine.view();
    expect(v.tempo.shared.bpm).toBeGreaterThan(116);
    expect(v.tempo.shared.bpm).toBeLessThan(124);
    expect(between(hits, 2, 7, 'left').length).toBeGreaterThan(17);
    expect(between(hits, 2, 7, 'right').length).toBeGreaterThan(8);
    const c = clicks.filter((k) => k.time > 3 && k.time < 7);
    expect(c.every((k) => k.source === 'shared')).toBe(true);
    expect(Math.abs(c.length - 8)).toBeLessThanOrEqual(1);
  });

  it('sync off: each hand keeps its own tempo', () => {
    const frame = scenario([
      { slot: 'left', gesture: 'pinch', from: 0.5, to: 9, bpm: 120, shakeUntil: 9 },
      { slot: 'right', gesture: 'fist', from: 0.5, to: 9, bpm: 90, shakeUntil: 9, amplitude: 0.5 },
    ]);
    const { engine, clicks } = perform(frame, 9, { settings: { sync: false } });
    const v = engine.view();
    expect(v.tempo.left.bpm).toBeGreaterThan(116);
    expect(v.tempo.left.bpm).toBeLessThan(124);
    expect(v.tempo.right.bpm).toBeGreaterThan(87);
    expect(v.tempo.right.bpm).toBeLessThan(93);
    expect(clicks.some((k) => k.source === 'left')).toBe(true);
    expect(clicks.some((k) => k.source === 'right')).toBe(true);
  });

  it('a held hand follows the other hand\'s tempo when synced', () => {
    // Left shakes at 100 then holds still; right keeps punching at 100. Left's auto-play stays on the shared beat.
    const frame = scenario([
      { slot: 'left', gesture: 'pinch', from: 0.5, to: 9, bpm: 100, shakeUntil: 4 },
      { slot: 'right', gesture: 'fist', from: 0.5, to: 9, bpm: 100, shakeUntil: 9, amplitude: 0.5 },
    ]);
    const { hits } = perform(frame, 9);
    const held = between(hits, 5, 8.5, 'left');
    expect(held.length).toBeGreaterThanOrEqual(10);
    for (const g of gaps(held)) expect(Math.abs(g - 0.3)).toBeLessThan(0.05);
  });
});

describe('other play modes', () => {
  it('"once when formed" plays a single hit and ignores shaking', () => {
    const frame = scenario([{ slot: 'left', gesture: 'pinch', from: 0.5, to: 4, bpm: 120, shakeUntil: 4 }]);
    const { hits } = perform(frame, 5, { settings: { slots: { pinch: { mode: 'once', hitsPerBeat: 2 }, fist: { mode: 'motion', hitsPerBeat: 1 } } } });
    expect(hits).toHaveLength(1);
  });
});

describe('easy mode (set tempo, moving turns the sound on)', () => {
  const easy = (extra = {}) => ({ tempoMode: 'easy', easyBpm: 120, ...extra });
  const near = (v, target, tol) => Math.abs(v - target) < tol;

  it('plays exactly on the set tempo whatever speed you shake at', () => {
    const frame = scenario([{ slot: 'left', gesture: 'pinch', from: 0.5, to: 7, bpm: 97, shakeUntil: 7 }]);
    const { engine, hits } = perform(frame, 7, { settings: easy() });
    expect(engine.view().tempo.shared.bpm).toBe(120);
    const left = hits.filter((h) => h.slot === 'left' && h.time < 6.9);
    // The shape takes a moment to register, so the first full stroke is the one ending at three quarters of a cycle.
    expect(left[0].time).toBeLessThan(0.5 + 0.75 * (60 / 97) + 0.12); // and it plays right away
    for (const g of gaps(left)) expect(near(g, 0.25, 0.002)).toBe(true);
  });

  it('keeps going for slow shaking at a fast set tempo, and stops soon after you stop moving', () => {
    const frame = scenario([{ slot: 'left', gesture: 'pinch', from: 0.5, to: 9, bpm: 60, shakeUntil: 5 }]);
    const { hits } = perform(frame, 9, { settings: easy({ easyBpm: 150 }) });
    const playing = hits.filter((h) => h.time > 1.5 && h.time < 5);
    for (const g of gaps(playing)) expect(near(g, 0.2, 0.002)).toBe(true);
    const last = Math.max(...hits.map((h) => h.time));
    expect(last).toBeGreaterThan(5);
    expect(last).toBeLessThan(5.8);
  });

  it('a second hand joins on the next beat', () => {
    const frame = scenario([
      { slot: 'left', gesture: 'pinch', from: 0.5, to: 8, bpm: 100, shakeUntil: 8 },
      { slot: 'right', gesture: 'fist', from: 2.33, to: 8, bpm: 85, shakeUntil: 8, amplitude: 0.5 },
    ]);
    const { engine, hits } = perform(frame, 8, { settings: easy() });
    const a = engine.easyAnchor;
    const right = hits.filter((h) => h.slot === 'right');
    expect(right.length).toBeGreaterThan(8);
    for (const h of right) {
      const beats = (h.time - a) / 0.5;
      expect(near(beats, Math.round(beats), 0.004)).toBe(true);
    }
  });

  it('swing pushes the second hit of each beat to three quarters of the way through at full amount', () => {
    const frame = scenario([{ slot: 'left', gesture: 'pinch', from: 0.5, to: 6, bpm: 110, shakeUntil: 6 }]);
    const { hits } = perform(frame, 6, { settings: easy({ feel: 'swing', feelAmount: 1 }) });
    const g = gaps(hits.filter((h) => h.time < 5.9));
    g.forEach((v, i) => expect(near(v, i % 2 === 0 ? 0.375 : 0.125, 0.002)).toBe(true));
  });

  for (const [feel, sign] of [['behind', 1], ['ahead', -1]]) {
    it(`${feel === 'behind' ? 'behind' : 'in front of'} the beat moves hits an eighth of a beat ${feel === 'behind' ? 'after' : 'before'} the click`, () => {
      const frame = scenario([{ slot: 'left', gesture: 'pinch', from: 0.5, to: 6, bpm: 110, shakeUntil: 6 }]);
      const { hits, clicks } = perform(frame, 6, { settings: easy({ feel, feelAmount: 1, click: 'playing' }) });
      const accents = hits.filter((h) => h.accent && h.time > 1.5 && h.time < 5.5);
      expect(clicks.length).toBeGreaterThan(5);
      for (const h of accents) {
        const nearest = clicks.reduce((b, c) => (Math.abs(c.time - h.time) < Math.abs(b.time - h.time) ? c : b));
        expect(near(h.time - nearest.time, sign * 0.0625, 0.002)).toBe(true);
      }
    });
  }
});

describe('the full kit', () => {
  const shake = (gesture, extra = {}) => scenario([{ slot: 'right', gesture, from: 0.5, to: 7, bpm: 100, shakeUntil: 7, amplitude: 0.45, ...extra }]);
  const cases = [
    ['palm', 1], ['peace', 2], ['point', 1], ['thumbsUp', 1], ['shaka', 2], ['ok', 1],
  ];
  for (const [gesture, perBeat] of cases) {
    it(`${gesture}: recognized while moving, ${perBeat} hit${perBeat > 1 ? 's' : ''} per back-and-forth`, () => {
      const { engine, hits } = perform(shake(gesture), 7);
      const w = between(hits, 2, 6.5, 'right');
      expect(w.every((h) => h.gesture === gesture)).toBe(true);
      expect(Math.abs(w.length - (perBeat * 4.5 * 100) / 60)).toBeLessThanOrEqual(1.5);
      expect(engine.view().tempo.shared.bpm).toBeGreaterThan(96);
      expect(engine.view().tempo.shared.bpm).toBeLessThan(104);
    });
  }

  it('shaka plays the down-strum on downward strokes and the up-strum on upward ones', () => {
    const { hits } = perform(shake('shaka'), 7);
    const w = between(hits, 2, 6.5, 'right');
    expect(w.filter((h) => h.down).length).toBeGreaterThan(5);
    expect(w.filter((h) => h.down === false).length).toBeGreaterThan(5);
    w.slice(1).forEach((h, i) => expect(h.down).toBe(!w[i].down)); // alternating
  });

  it('prayer: palms together ring the bowl once, the single-hand shapes stay quiet, parting fades it', () => {
    const frame = scenario([
      { slot: 'left', gesture: 'prayer', from: 0.5, to: 4, bpm: 60, shakeUntil: 0.5, center: [0.52, 0.55], mp: 'Open_Palm' },
      { slot: 'right', gesture: 'prayer', from: 0.5, to: 4, bpm: 60, shakeUntil: 0.5, center: [0.48, 0.55], mp: 'Open_Palm' },
    ]);
    const engine = new GestureEngine({ makeFilter });
    const starts = [], stops = [], hits = [];
    for (let i = 0; i < 180; i++) {
      const t = i / 30;
      const out = engine.update(t, frame(t), ASPECT);
      starts.push(...out.loopStarts); stops.push(...out.loopStops); hits.push(...out.hits);
      if (t > 1 && t < 3.9) {
        expect(engine.view().prayer).toBe(true);
        expect(engine.view().hands.left.gesture).toBe(null);
        expect(engine.view().hands.right.gesture).toBe(null);
      }
    }
    expect(starts).toEqual([{ slot: 'both', gesture: 'prayer', loop: false }]);
    expect(stops.filter((s) => s.gesture === 'prayer')).toHaveLength(1);
    expect(hits).toHaveLength(0);
  });

  it('two open hands apart are not a prayer', () => {
    const frame = scenario([
      { slot: 'left', gesture: 'prayer', from: 0.5, to: 4, bpm: 60, shakeUntil: 0.5, mp: 'Open_Palm' },
      { slot: 'right', gesture: 'prayer', from: 0.5, to: 4, bpm: 60, shakeUntil: 0.5, mp: 'Open_Palm' },
    ]);
    const engine = new GestureEngine({ makeFilter });
    for (let i = 0; i < 120; i++) engine.update(i / 30, frame(i / 30), ASPECT);
    expect(engine.view().prayer).toBe(false);
    expect(engine.view().hands.left.gesture).toBe('palm');
  });
});
