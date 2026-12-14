// GestureSuggestor engine. Copyright (c) 2026 Clay Pipkin. All rights reserved. Not covered by the FV1Tool MIT license.
//
// Pure logic, no page, camera or audio code, so it can be tested on its own and later ported to the plugin.
// Input each camera frame: the hands MediaPipe found. Output: when to play which sound, and the tempo.
//
// Words used below:
//   hs        "hand size", the distance from the wrist to the base of the middle finger. Motion is measured in hand
//             sizes so it does not matter how far you sit from the camera.
//   stroke    one movement in one direction.
//   turn      the moment the hand changes direction at the end of a stroke. Turns are what play the sound.
//   cycle     a full back-and-forth (two strokes). One cycle is one beat, so tempo = 60 / cycle seconds.
//   accented  strokes in the same direction as the first stroke of the hold. One-hit-per-beat sounds play only these.

export const GESTURES = {
  pinch: { id: 'pinch', label: 'Italian pinch' },
  fist: { id: 'fist', label: 'Fist' },
  palm: { id: 'palm', label: 'Open palm' },
  peace: { id: 'peace', label: 'Peace' },
  point: { id: 'point', label: 'Point' },
  thumbsUp: { id: 'thumbsUp', label: 'Thumbs up' },
  shaka: { id: 'shaka', label: 'Shaka' },
  ok: { id: 'ok', label: 'OK' },
  prayer: { id: 'prayer', label: 'Prayer', twoHands: true },
};
/** Every gesture, including two-hand ones (for settings and the page). */
export const ALL_GESTURE_IDS = Object.keys(GESTURES);
/** One-hand gestures (what a single hand can hold). */
export const GESTURE_IDS = ALL_GESTURE_IDS.filter((id) => !GESTURES[id].twoHands);
export const SLOTS = ['left', 'right'];

export const DEFAULT_TUNING = {
  // Shape recognition
  // Italian pinch = fingers straight-ish (not curled like a fist) + the four fingertips gathered + thumb at the tips.
  pinchTight: 0.32, // four fingertips: spread (hs from their center) at or below which they count as gathered
  pinchLoose: 0.5, // spread at or above which they count as apart
  pinchStraight: 0.8, // finger straightness (tip-to-knuckle distance / finger length) that counts as straight
  pinchCurled: 0.6, // straightness at or below which a finger counts as curled (fist)
  pinchThumbNear: 0.45, // thumb tip this close to the fingertips (hs) counts fully
  pinchThumbFar: 0.75, // thumb tip this far away counts as not pinching
  thumbOutNear: 0.4, // thumb tip distance from the index knuckle (hs): at or below this the thumb is tucked in
  thumbOutFar: 0.6, // at or above this the thumb is sticking out (thumbs up, shaka, open palm)
  okTouchFar: 0.35, // OK: thumb and index tips this far apart (hs) do not count as touching
  okTouchNear: 0.18, // OK: this close counts fully
  prayerFar: 1.2, // prayer: palm centers this far apart (hs, on screen) do not count as together
  prayerNear: 0.7, // prayer: this close counts fully
  latchOn: 0.6, // score needed to start holding a gesture
  latchOff: 0.35, // score below which a held gesture lets go
  latchOnTime: 0.07, // seconds above latchOn before it counts
  latchOffTime: 0.18, // seconds below latchOff before it lets go
  lostTime: 0.3, // seconds a hand can vanish from view (motion blur) before its gesture is released
  // Motion
  minTravel: 0.18, // a stroke must cover this many hand sizes to count
  minReverseSpeed: 0.5, // hs per second the hand must move back the other way to confirm a turn
  minTurnGap: 0.07, // seconds; ignore turns closer than this
  stillSpeed: 0.6, // hs per second; slower than this is "holding still"
  stillTime: 0.12, // seconds of stillness before auto-play takes over
  smoothCutoff: 6.0, // smoothing filter: lowest cutoff in Hz (more = less lag, more jitter)
  smoothBeta: 0.3, // smoothing filter: how fast the cutoff opens up with speed
  graceFrac: 0.35, // a missing stroke this late (fraction of the hit spacing) also switches to auto-play
  easyStopTime: 0.3, // easy mode: seconds of holding still before the sound stops
  easyStopNoTurn: 1.0, // easy mode: seconds without a change of direction before the sound stops
  // Tempo
  minBpm: 40,
  maxBpm: 240,
  tempoWindow: 4, // cycles averaged
};

export const DEFAULT_SETTINGS = {
  sync: true,
  keepPlayingWhenStill: true,
  click: 'playing', // 'off' | 'playing' | 'always'
  // Tempo: 'motion' measures it from your movement. 'easy' uses a set tempo; moving just turns the sound on.
  tempoMode: 'motion',
  easyBpm: 120,
  feel: 'straight', // easy mode only: 'straight' | 'swing' | 'behind' | 'ahead'
  feelAmount: 0.5, // 0..1
  // mode: 'motion' (moving plays it) | 'once' (plays once on making the shape) | 'ring' (once, fades when you let go)
  //       | 'loop' (loops while held). hitsPerBeat: hits per back-and-forth in motion mode.
  slots: {
    pinch: { mode: 'motion', hitsPerBeat: 2 },
    fist: { mode: 'motion', hitsPerBeat: 1 },
    palm: { mode: 'motion', hitsPerBeat: 1 },
    peace: { mode: 'motion', hitsPerBeat: 2 },
    point: { mode: 'motion', hitsPerBeat: 1 },
    thumbsUp: { mode: 'motion', hitsPerBeat: 1 },
    shaka: { mode: 'motion', hitsPerBeat: 2 },
    ok: { mode: 'motion', hitsPerBeat: 1 },
    prayer: { mode: 'ring', hitsPerBeat: 1 },
  },
};

// ---------------------------------------------------------------- geometry helpers

const FINGERS = [ // [tip, knuckle] for the four fingers
  [8, 5], [12, 9], [16, 13], [20, 17],
];
const PALM = [0, 5, 9, 13, 17];

function toPoints(lm, aspect) {
  // Normalized image coordinates have x and y on different scales unless the frame is square.
  return lm.map((p) => ({ x: p.x * aspect, y: p.y, z: (p.z || 0) * aspect }));
}
function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}
function ramp(v, zeroAt, oneAt) {
  const r = (v - zeroAt) / (oneAt - zeroAt);
  return r <= 0 ? 0 : r >= 1 ? 1 : r;
}

function dist2(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// Bones used to measure how big the hand looks on screen. Tilting the hand toward or away from the camera makes
// some bones look shorter (the palm, when the fingers point up and the palm faces sideways). The bone that looks
// longest compared with its real length is the least tilted, so it sets the scale.
const BONES = [[0, 5], [0, 9], [0, 13], [0, 17], [5, 9], [9, 13], [13, 17], [5, 17],
  [1, 2], [2, 3], [5, 6], [6, 7], [9, 10], [10, 11], [13, 14], [17, 18]];

/**
 * lm: MediaPipe image landmarks (0..1). world: MediaPipe world landmarks (real 3D, in meters), optional.
 * size: hand size (wrist to the base of the middle finger) as it would look on screen if the hand faced the camera.
 */
export function handGeometry(lm, aspect, world) {
  const p = toPoints(lm, aspect);
  let size = 0;
  if (world && world.length === 21) {
    const real = dist(world[0], world[9]);
    let screenPerMeter = 0;
    for (const [a, b] of BONES) {
      const w = dist(world[a], world[b]);
      if (w > 0.01) screenPerMeter = Math.max(screenPerMeter, dist2(p[a], p[b]) / w);
    }
    size = screenPerMeter * real;
  }
  if (!(size > 0)) size = Math.max(dist2(p[0], p[9]), dist2(p[5], p[17]) / 0.8); // palm width as a backup
  let cx = 0, cy = 0;
  for (const i of PALM) { cx += p[i].x; cy += p[i].y; }
  return { p, size: size || 1e-6, palm: { x: cx / PALM.length, y: cy / PALM.length } };
}

/**
 * Scores in 0..1 for each gesture on one hand. `mp` is MediaPipe's built-in gesture list for that hand.
 * With world landmarks (real 3D), the shape is judged from the real hand, so tilting it does not matter.
 * MediaPipe recognizes fist, open palm, peace (Victory), pointing up and thumbs up on its own; each of those also gets
 * a backup check from finger positions. Italian pinch, shaka and OK come only from finger positions.
 */
export function classify(lm, mp, aspect, tuning = DEFAULT_TUNING, world = null) {
  const tu = tuning;
  const useWorld = world && world.length === 21;
  const p = useWorld ? world : handGeometry(lm, aspect).p;
  const size = useWorld ? dist(world[0], world[9]) || 1e-6 : handGeometry(lm, aspect).size;
  const mpScore = {};
  for (const g of mp || []) mpScore[g.categoryName] = Math.max(mpScore[g.categoryName] || 0, g.score);
  const m = (name) => mpScore[name] || 0;

  // How straight each finger is (index, middle, ring, pinky): 1 = straight, about 0.4 = curled into a fist.
  // Bending only at the big knuckle (fingers tipped forward) keeps a finger straight by this measure.
  const sf = FINGERS.map(([tip, knuckle]) => {
    const length = dist(p[knuckle], p[knuckle + 1]) + dist(p[knuckle + 1], p[knuckle + 2]) + dist(p[knuckle + 2], p[tip]);
    return dist(p[tip], p[knuckle]) / (length || 1e-6);
  });
  const straight = sf.reduce((a, b) => a + b, 0) / 4;
  const S = sf.map((v) => ramp(v, tu.pinchCurled, tu.pinchStraight)); // finger is straight
  const C = sf.map((v) => 1 - ramp(v, tu.pinchCurled - 0.1, tu.pinchStraight - 0.1)); // finger is curled
  const allStraight = (S[0] + S[1] + S[2] + S[3]) / 4;
  const allCurled = C[0] * C[1] * C[2] * C[3];
  const thumbReach = dist(p[4], p[5]) / size;
  const thumbOut = ramp(thumbReach, tu.thumbOutNear, tu.thumbOutFar);
  const thumbUp = ramp((p[2].y - p[4].y) / size, 0.15, 0.4); // thumb tip above its knuckle (y grows downward)
  const okGap = dist(p[4], p[8]) / size;
  const okTouch = ramp(okGap, tu.okTouchFar, tu.okTouchNear);

  // Italian pinch: straight-ish fingers, the four fingertips gathered, and the thumb up at the fingertips.
  const c = { x: 0, y: 0, z: 0 };
  for (const [tip] of FINGERS) { c.x += p[tip].x / 4; c.y += p[tip].y / 4; c.z += p[tip].z / 4; }
  let spread = 0;
  for (const [tip] of FINGERS) spread = Math.max(spread, dist(p[tip], c));
  spread /= size;
  const gathered = ramp(spread, tu.pinchLoose, tu.pinchTight);
  const thumbGap = dist(p[4], c) / size;
  const thumbAtTips = ramp(thumbGap, tu.pinchThumbFar, tu.pinchThumbNear);
  const flatHand = m('Open_Palm') > 0.7 ? 0.3 : 1; // a flat hand with the fingers together is not a pinch
  const pinch = ramp(straight, tu.pinchCurled, tu.pinchStraight) * gathered * thumbAtTips * flatHand;
  const notPinch = pinch >= 0.5 ? 0 : 1 - pinch; // a pinch always wins

  const otherShape = ['Thumb_Up', 'Thumb_Down', 'Pointing_Up', 'Victory', 'ILoveYou', 'Open_Palm'].some((n) => m(n) > 0.6);
  const fist = Math.max(m('Closed_Fist'), otherShape ? 0 : allCurled * (1 - thumbOut) * 0.9) * notPinch;
  const palm = Math.max(m('Open_Palm'), allStraight * thumbOut * 0.85) * (1 - okTouch) * notPinch;
  const peace = Math.max(m('Victory'), S[0] * S[1] * C[2] * C[3] * 0.85) * notPinch;
  const point = Math.max(m('Pointing_Up'), S[0] * C[1] * C[2] * C[3] * 0.85) * notPinch;
  const thumbsUp = Math.max(m('Thumb_Up'), allCurled * thumbOut * thumbUp * 0.85) * (1 - S[3]) * notPinch;
  const shaka = C[0] * C[1] * C[2] * S[3] * thumbOut * notPinch;
  const ok = okTouch * S[1] * S[2] * S[3] * notPinch;

  return {
    pinch, fist, palm, peace, point, thumbsUp, shaka, ok,
    // Diagnostics for the on-screen readout and the prayer check
    straight, spread, thumbGap, thumbReach, okGap, allStraight,
  };
}

const ZERO_SCORES = Object.fromEntries(GESTURE_IDS.map((id) => [id, 0]));

// ---------------------------------------------------------------- holding a gesture (with hysteresis)

export class GestureLatch {
  constructor(ids = GESTURE_IDS) { this.ids = ids; this.reset(); }
  reset() {
    this.gesture = null;
    this.candidate = null;
    this.candidateSince = 0;
    this.belowSince = null;
    this.lastSeen = -Infinity;
  }
  /** scores: {pinch, fist} or null when the hand is not in view. Returns the held gesture or null. */
  update(t, scores, tu) {
    if (!scores) {
      if (this.gesture && t - this.lastSeen > tu.lostTime) this.gesture = null;
      this.candidate = null;
      return this.gesture;
    }
    this.lastSeen = t;
    if (this.gesture) {
      if (scores[this.gesture] < tu.latchOff) {
        if (this.belowSince === null) this.belowSince = t;
        if (t - this.belowSince >= tu.latchOffTime) { this.gesture = null; this.belowSince = null; }
      } else {
        this.belowSince = null;
      }
      if (this.gesture) return this.gesture;
    }
    let best = null, bestScore = tu.latchOn;
    for (const id of this.ids) if (scores[id] >= bestScore) { best = id; bestScore = scores[id]; }
    if (best !== this.candidate) { this.candidate = best; this.candidateSince = t; }
    if (best && t - this.candidateSince >= tu.latchOnTime) {
      this.gesture = best;
      this.candidate = null;
      this.belowSince = null;
    }
    return this.gesture;
  }
}

// ---------------------------------------------------------------- strokes and turns

export class StrokeDetector {
  /** makeFilter(): returns an object with filter(value, timeSeconds), e.g. a 1€ filter. */
  constructor(makeFilter) {
    this.makeFilter = makeFilter;
    this.reset();
  }
  reset() {
    this.fx = this.makeFilter();
    this.fy = this.makeFilter();
    this.prev = null; // {t, x, y}
    this.prevV = null; // {x, y}
    this.dir = null; // unit vector of the current stroke
    this.start = null; // where the current stroke started
    this.travel = 0; // farthest distance covered along dir
    this.zeroT = null; // when the velocity along dir last crossed zero
    this.lastTurnT = -Infinity;
    this.stillSince = null;
    this.speed = 0;
    this.scale = null; // hand size when this hold started; positions are divided by it
  }
  get isStill() { return this.stillSince !== null; }
  stillFor(t) { return this.stillSince === null ? 0 : t - this.stillSince; }

  /**
   * palm: palm center in image units, size: current hand size in image units.
   * Returns a turn {t, dir} (t = estimated moment of reversal) or null.
   */
  update(t, palm, size, tu) {
    // Divide by a fixed hand size for the whole hold. Dividing by each frame's size would turn the tracker's
    // frame-to-frame wobble in hand size into fake motion.
    if (this.scale === null) this.scale = size;
    const x = this.fx.filter(palm.x / this.scale, t);
    const y = this.fy.filter(palm.y / this.scale, t);
    const prev = this.prev;
    this.prev = { t, x, y };
    if (!prev || t <= prev.t) return null;
    const dt = t - prev.t;
    const v = { x: (x - prev.x) / dt, y: (y - prev.y) / dt };
    const speed = Math.hypot(v.x, v.y);
    this.speed = speed;
    const prevV = this.prevV;
    this.prevV = v;

    if (speed < tu.stillSpeed) { if (this.stillSince === null) this.stillSince = t; } else this.stillSince = null;

    if (!this.dir) {
      if (speed > tu.minReverseSpeed) this.beginStroke(prev, v, speed);
      return null;
    }
    const along = v.x * this.dir.x + v.y * this.dir.y;
    const covered = (x - this.start.x) * this.dir.x + (y - this.start.y) * this.dir.y;
    this.travel = Math.max(this.travel, covered);

    if (along > 0) {
      this.zeroT = null;
      // Let the stroke direction follow a curved path a little.
      if (speed > tu.minReverseSpeed) {
        const nx = this.dir.x * 0.8 + (v.x / speed) * 0.2;
        const ny = this.dir.y * 0.8 + (v.y / speed) * 0.2;
        const n = Math.hypot(nx, ny);
        this.dir = { x: nx / n, y: ny / n };
      }
      return null;
    }
    if (this.zeroT === null) {
      // Estimate when the velocity along the stroke passed through zero, between the last two frames.
      const before = prevV ? prevV.x * this.dir.x + prevV.y * this.dir.y : 0;
      this.zeroT = before > 0 ? prev.t + dt * (before / (before - along)) : prev.t;
    }
    if (-along < tu.minReverseSpeed) return null;

    if (this.travel >= tu.minTravel && this.zeroT - this.lastTurnT >= tu.minTurnGap) {
      const turn = { t: this.zeroT, dir: this.dir, travel: this.travel };
      this.lastTurnT = this.zeroT;
      this.beginStroke({ x, y }, v, speed);
      return turn;
    }
    // Moved back the other way without a full stroke first: just a wiggle, start over from here.
    this.beginStroke({ x, y }, v, speed);
    return null;
  }

  beginStroke(at, v, speed) {
    this.dir = { x: v.x / speed, y: v.y / speed };
    this.start = { x: at.x, y: at.y };
    this.travel = 0;
    this.zeroT = null;
  }
}

// ---------------------------------------------------------------- tempo

export class TempoTracker {
  constructor() { this.reset(); }
  reset() {
    this.cycles = [];
    this.pending = [];
    this.cycle = null; // seconds per beat once known
    this.anchor = null; // time of the latest beat (accented turn)
  }
  get bpm() { return this.cycle ? 60 / this.cycle : null; }

  /** One measured cycle (seconds between accented turns). Returns true if it was used. */
  push(c, tu) {
    if (c < 60 / tu.maxBpm || c > 60 / tu.minBpm) return false;
    const n = tu.tempoWindow;
    if (this.cycle === null) {
      this.pending.push(c);
      if (this.pending.length > 2) this.pending.shift();
      if (this.pending.length === 2 && agree(this.pending[0], this.pending[1], 0.3)) {
        this.cycles = this.pending.slice();
        this.pending = [];
        this.cycle = mean(this.cycles);
      }
      return this.cycle !== null;
    }
    if (agree(c, this.cycle, 0.3)) {
      this.cycles.push(c);
      while (this.cycles.length > n) this.cycles.shift();
      this.cycle = mean(this.cycles);
      this.pending = [];
      return true;
    }
    // Far from the current tempo: a mistake, or a real tempo change. Two in a row that agree mean a change.
    this.pending.push(c);
    if (this.pending.length > 2) this.pending.shift();
    if (this.pending.length === 2 && agree(this.pending[0], this.pending[1], 0.25)) {
      this.cycles = this.pending.slice();
      this.pending = [];
      this.cycle = mean(this.cycles);
      return true;
    }
    return false;
  }
}
function mean(a) { return a.reduce((s, v) => s + v, 0) / a.length; }
function agree(a, b, tol) { const r = a / b; return r > 1 - tol && r < 1 / (1 - tol); }

// ---------------------------------------------------------------- the whole instrument

function newHand() {
  return {
    gesture: null,
    holdId: 0,
    shook: false, // has this hold been played by motion yet
    firstDir: null, // direction of the first stroke of this hold (the accented direction)
    lastAccentT: null,
    lastHitT: -Infinity,
    lastSeenT: -Infinity,
    auto: false,
    hits: 0,
    easyOn: false, // easy mode: this hand is playing on the set-tempo grid
    easyGridT: -Infinity, // easy mode: grid time of this hand's last hit (-Infinity = waiting for the next beat)
    lastTurnT: -Infinity,
    scores: null,
    geometry: null,
  };
}

export class GestureEngine {
  constructor({ makeFilter, tuning = {}, settings = {} } = {}) {
    this.tuning = { ...DEFAULT_TUNING, ...tuning };
    this.settings = structuredClone(DEFAULT_SETTINGS);
    Object.assign(this.settings, settings);
    this.makeFilter = makeFilter;
    this.hands = {};
    this.latches = {};
    this.strokes = {};
    this.tempo = { left: new TempoTracker(), right: new TempoTracker(), shared: new TempoTracker() };
    this.lastClick = { left: -Infinity, right: -Infinity, shared: -Infinity };
    this.easyAnchor = null; // easy mode: time of a beat on the set-tempo grid
    this.prayerLatch = new GestureLatch(['prayer']);
    this.prayer = null;
    this.prayerGap = null;
    this.prayerHits = 0;
    for (const s of SLOTS) {
      this.hands[s] = newHand();
      this.latches[s] = new GestureLatch();
      this.strokes[s] = new StrokeDetector(makeFilter);
    }
  }

  get easy() { return this.settings.tempoMode === 'easy'; }
  easyBeat() { return 60 / this.settings.easyBpm; }

  /**
   * Easy mode feel: how far (seconds) grid hit number k is moved from the grid.
   * Swing pushes the second hit of each beat later (from evenly spaced to three quarters of the way through the beat).
   * Behind / in front of the beat moves every hit later / earlier by up to an eighth of a beat. The click stays put.
   */
  feelOffset(k, perBeat) {
    const beat = this.easyBeat();
    const a = Math.min(1, Math.max(0, this.settings.feelAmount));
    switch (this.settings.feel) {
      case 'swing': return perBeat === 2 && ((k % 2) + 2) % 2 === 1 ? a * 0.25 * beat : 0;
      case 'behind': return (a * beat) / 8;
      case 'ahead': return (-a * beat) / 8;
      default: return 0;
    }
  }

  /** The tempo that applies to a hand right now (shared when sync is on). */
  trackerFor(slot) { return this.settings.sync ? this.tempo.shared : this.tempo[slot]; }

  hitInterval(slot) {
    const h = this.hands[slot];
    const tr = this.trackerFor(slot);
    if (!tr.cycle || !h.gesture) return null;
    return tr.cycle / this.settings.slots[h.gesture].hitsPerBeat;
  }

  /**
   * One camera frame. frameHands: [{slot, landmarks, world, gestures:[{categoryName, score}]}], aspect = width / height.
   * world (MediaPipe's real-3D hand points) is optional but makes shapes and motion reliable when the hand is tilted.
   * Returns events to act on now: {hits:[{slot, gesture, time, accent}], loopStarts:[{slot, gesture}], loopStops:[...]}.
   */
  update(t, frameHands, aspect) {
    const tu = this.tuning;
    const out = { hits: [], loopStarts: [], loopStops: [] };
    const seen = {};
    for (const fh of frameHands) seen[fh.slot] = fh;

    // 1. Shape scores for each hand in view.
    for (const slot of SLOTS) {
      const h = this.hands[slot];
      const fh = seen[slot];
      h.scores = null;
      if (fh) {
        h.scores = classify(fh.landmarks, fh.gestures, aspect, tu, fh.world);
        h.geometry = handGeometry(fh.landmarks, aspect, fh.world);
        h.lastSeenT = t;
      }
    }

    // 2. Prayer: both hands flat with straight fingers, palms pressed together. Two-hand shapes win over one-hand ones.
    const L = this.hands.left, R = this.hands.right;
    let prayerScore = 0;
    if (seen.left && seen.right) {
      const gap = dist2(L.geometry.palm, R.geometry.palm) / ((L.geometry.size + R.geometry.size) / 2);
      prayerScore = L.scores.allStraight * R.scores.allStraight * (1 - L.scores.pinch) * (1 - R.scores.pinch)
        * ramp(gap, tu.prayerFar, tu.prayerNear);
      this.prayerGap = gap;
    }
    const prayerBefore = this.prayer;
    this.prayer = this.prayerLatch.update(t, seen.left || seen.right ? { prayer: prayerScore } : null, tu);
    const forming = !!this.prayer || prayerScore >= tu.latchOn * 0.8;
    if (this.prayer !== prayerBefore) {
      const mode = this.settings.slots.prayer.mode;
      if (prayerBefore && (mode === 'ring' || mode === 'loop')) out.loopStops.push({ slot: 'both', gesture: 'prayer', fade: true });
      if (this.prayer) {
        for (const slot of SLOTS) { // let go of whatever each hand was holding
          const g = this.hands[slot].gesture;
          if (g && ['ring', 'loop'].includes(this.settings.slots[g].mode)) out.loopStops.push({ slot, gesture: g, fade: true });
          if (g) { this.beginHold(slot, null); this.latches[slot].reset(); }
        }
        if (mode === 'ring' || mode === 'loop') out.loopStarts.push({ slot: 'both', gesture: 'prayer', loop: mode === 'loop' });
        else out.hits.push({ slot: 'both', gesture: 'prayer', time: t, accent: true });
        this.prayerHits++;
      }
    }

    // 3. Each hand: hold a shape, then play it.
    for (const slot of SLOTS) {
      const h = this.hands[slot];
      const fh = seen[slot];
      const scores = !h.scores ? null : forming ? ZERO_SCORES : h.scores;
      const before = h.gesture;
      const now = this.latches[slot].update(t, scores, tu);

      if (now !== before) {
        const beforeMode = before && this.settings.slots[before].mode;
        if (beforeMode === 'loop' || beforeMode === 'ring') out.loopStops.push({ slot, gesture: before, fade: true });
        this.beginHold(slot, now);
        if (now) {
          const mode = this.settings.slots[now].mode;
          if (mode === 'once') out.hits.push(this.hit(slot, t, true));
          if (mode === 'loop' || mode === 'ring') out.loopStarts.push({ slot, gesture: now, loop: mode === 'loop' });
        }
      }
      if (!fh || !now || this.settings.slots[now].mode !== 'motion') continue;

      // Motion: measure in hand sizes from the palm center.
      const g = h.geometry;
      if (t - (this.strokes[slot].prev?.t ?? -Infinity) > 0.15) this.strokes[slot].reset(); // tracking gap
      const turn = this.strokes[slot].update(t, g.palm, g.size, tu);
      if (this.easy) { this.easyStep(slot, t, turn, out); continue; }
      if (turn) this.onTurn(slot, t, turn, out);
      this.checkAuto(slot, t);
    }
    return out;
  }

  beginHold(slot, gesture) {
    const h = this.hands[slot];
    h.gesture = gesture;
    h.holdId++;
    h.shook = false;
    h.firstDir = null;
    h.lastAccentT = null;
    h.auto = false;
    h.easyOn = false;
    this.strokes[slot].reset();
  }

  /** Easy mode, one camera frame for one hand: moving turns the hand on, stopping turns it off. */
  easyStep(slot, t, turn, out) {
    const h = this.hands[slot];
    if (turn) {
      h.lastTurnT = t;
      if (h.easyOn) return;
      h.easyOn = true;
      h.shook = true;
      const perBeat = this.settings.slots[h.gesture].hitsPerBeat;
      if (SLOTS.some((s) => s !== slot && this.hands[s].easyOn)) {
        h.easyGridT = -Infinity; // the other hand is already playing: join on its next beat
        return;
      }
      // Nobody else playing: the first stroke plays right away and the beat grid starts there.
      this.easyAnchor = t - this.feelOffset(0, perBeat);
      h.easyGridT = this.easyAnchor;
      out.hits.push(this.hit(slot, t, true));
      return;
    }
    const tu = this.tuning;
    if (h.easyOn && (this.strokes[slot].stillFor(t) >= tu.easyStopTime || t - h.lastTurnT > tu.easyStopNoTurn)) {
      h.easyOn = false;
    }
  }

  hit(slot, time, accent) {
    const h = this.hands[slot];
    h.lastHitT = time;
    h.hits++;
    return { slot, gesture: h.gesture, time, accent };
  }

  onTurn(slot, t, turn, out) {
    const h = this.hands[slot];
    const tu = this.tuning;
    if (!h.firstDir) h.firstDir = turn.dir;
    const accent = turn.dir.x * h.firstDir.x + turn.dir.y * h.firstDir.y > 0;

    if (accent) {
      if (h.lastAccentT !== null) {
        const c = turn.t - h.lastAccentT;
        this.tempo[slot].push(c, tu);
        this.tempo.shared.push(c, tu);
      }
      h.lastAccentT = turn.t;
      // The beat grid lines up with when the hit was heard (now), not the earlier moment of reversal, so
      // auto-play and the click continue exactly where your playing left off.
      this.tempo[slot].anchor = t;
      this.tempo.shared.anchor = t;
    }

    const perBeat = this.settings.slots[h.gesture].hitsPerBeat;
    const wasAuto = h.auto;
    h.auto = false;
    h.shook = true;
    if (perBeat === 1 && !accent) return;
    // Coming out of auto-play: if an auto hit just played (or is about to), let it stand in for this one.
    const iv = this.hitInterval(slot);
    if (wasAuto && iv && Math.abs(h.lastHitT - t) < 0.35 * iv) return;
    // down: the stroke that just ended was moving downward (used for down- and up-strums).
    out.hits.push({ ...this.hit(slot, t, accent), down: turn.dir.y > 0 });
  }

  checkAuto(slot, t) {
    const h = this.hands[slot];
    const tu = this.tuning;
    if (h.auto || !h.shook || !this.settings.keepPlayingWhenStill) return;
    const iv = this.hitInterval(slot);
    if (!iv) return;
    const st = this.strokes[slot];
    if (st.stillFor(t) >= tu.stillTime || t > h.lastHitT + iv * (1 + tu.graceFrac)) h.auto = true;
  }

  /**
   * Called often (every screen refresh). Returns future events inside [t, t + horizon] that have not been returned
   * before: auto-play hits and metronome clicks, with exact times so audio can schedule them precisely.
   */
  schedule(t, horizon) {
    const out = { hits: [], clicks: [] };
    if (this.easy) {
      this.scheduleEasy(t, horizon, out);
      return out;
    }
    for (const slot of SLOTS) {
      const h = this.hands[slot];
      if (!h.auto || !h.gesture) continue;
      if (t - h.lastSeenT > this.tuning.lostTime) continue;
      const tr = this.trackerFor(slot);
      const iv = this.hitInterval(slot);
      if (!iv || tr.anchor === null) continue;
      const perBeat = this.settings.slots[h.gesture].hitsPerBeat;
      // Next slot on the beat grid that is safely after the last hit.
      const after = Math.max(h.lastHitT + 0.5 * iv, t - 0.02);
      const k = Math.ceil((after - tr.anchor) / iv);
      const time = tr.anchor + k * iv;
      if (time <= t + horizon) {
        const accent = perBeat === 1 || ((k % 2) + 2) % 2 === 0;
        out.hits.push(this.hit(slot, time, accent));
      }
    }
    const mode = this.settings.click;
    if (mode !== 'off') {
      const sources = this.settings.sync ? ['shared'] : SLOTS;
      for (const src of sources) {
        const tr = this.tempo[src];
        if (!tr.cycle || tr.anchor === null) continue;
        const playing = src === 'shared' ? SLOTS.some((s) => this.hands[s].gesture) : !!this.hands[src].gesture;
        if (mode === 'playing' && !playing) continue;
        const after = Math.max(this.lastClick[src] + 0.5 * tr.cycle, t - 0.02);
        const k = Math.ceil((after - tr.anchor) / tr.cycle);
        const time = tr.anchor + k * tr.cycle;
        if (time <= t + horizon) {
          this.lastClick[src] = time;
          out.clicks.push({ source: src, time });
        }
      }
    }
    return out;
  }

  scheduleEasy(t, horizon, out) {
    const beat = this.easyBeat();
    for (const slot of SLOTS) {
      const h = this.hands[slot];
      if (!h.easyOn || !h.gesture || this.easyAnchor === null) continue;
      if (t - h.lastSeenT > this.tuning.lostTime) continue;
      const perBeat = this.settings.slots[h.gesture].hitsPerBeat;
      const iv = beat / perBeat;
      const a = this.easyAnchor;
      const waiting = h.easyGridT === -Infinity;
      let k = Math.floor((t - a) / iv) - 1;
      if (!waiting) k = Math.max(k, Math.ceil((h.easyGridT + 0.5 * iv - a) / iv));
      while (a + k * iv + this.feelOffset(k, perBeat) < t - 0.02 || (waiting && k % perBeat !== 0)) k++;
      const time = a + k * iv + this.feelOffset(k, perBeat);
      if (time <= t + horizon) {
        h.easyGridT = a + k * iv;
        out.hits.push(this.hit(slot, time, perBeat === 1 || k % 2 === 0));
      }
    }
    const mode = this.settings.click;
    const playing = SLOTS.some((s) => this.hands[s].gesture);
    if (mode === 'off' || (mode === 'playing' && !playing)) return;
    if (this.easyAnchor === null) this.easyAnchor = t;
    const after = Math.max(this.lastClick.shared + 0.5 * beat, t - 0.02);
    const k = Math.ceil((after - this.easyAnchor) / beat);
    const time = this.easyAnchor + k * beat;
    if (time <= t + horizon) {
      this.lastClick.shared = time;
      out.clicks.push({ source: 'shared', time });
    }
  }

  /** Snapshot for the screen. */
  view() {
    const hands = {};
    for (const s of SLOTS) {
      const h = this.hands[s];
      hands[s] = { gesture: h.gesture, auto: !this.easy && h.auto, easyOn: this.easy && h.easyOn, scores: h.scores, hits: h.hits };
    }
    const tempo = {};
    for (const k of ['left', 'right', 'shared']) {
      tempo[k] = this.easy
        ? { bpm: this.settings.easyBpm, cycle: this.easyBeat(), anchor: this.easyAnchor }
        : { bpm: this.tempo[k].bpm, cycle: this.tempo[k].cycle, anchor: this.tempo[k].anchor };
    }
    return { hands, tempo, sync: this.easy || this.settings.sync, easy: this.easy, prayer: !!this.prayer, prayerHits: this.prayerHits };
  }

  setSync(on) { this.settings.sync = on; }
}
