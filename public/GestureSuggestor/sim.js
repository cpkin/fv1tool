// GestureSuggestor simulated hands, used by the automated tests and by demo.html?sim=1 (no camera needed).
// Copyright (c) 2026 Clay Pipkin. All rights reserved. Not covered by the FV1Tool MIT license.
//
// Builds 21 MediaPipe-style hand points for a few poses, then moves them the way a player would.
// Units inside a pose are hand sizes (wrist to the base of the middle finger = 1), fingers pointing up.

const KNUCKLES = { // x, y of each finger's base knuckle
  index: [-0.3, -0.95], middle: [0, -1], ring: [0.25, -0.95], pinky: [0.47, -0.85],
};
const ORDER = ['index', 'middle', 'ring', 'pinky'];
const LENGTH = { index: 0.92, middle: 1.0, ring: 0.93, pinky: 0.75 }; // finger length relative to the middle finger

function lerp(a, b, f) { return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, (a[2] || 0) + ((b[2] || 0) - (a[2] || 0)) * f]; }

// One-hand shapes as finger states (index, middle, ring, pinky): S straight, C curled, O index curved to meet the thumb.
const SHAPES = {
  open: { fingers: 'SSSS', thumb: 'open' },
  palm: { fingers: 'SSSS', thumb: 'open' },
  fist: { fingers: 'CCCC', thumb: 'tucked' },
  peace: { fingers: 'SSCC', thumb: 'tucked' },
  point: { fingers: 'SCCC', thumb: 'tucked' },
  thumbsUp: { fingers: 'CCCC', thumb: 'up' },
  shaka: { fingers: 'CCCS', thumb: 'open' },
  ok: { fingers: 'OSSS', thumb: 'ok' },
  pinch: { fingers: 'PPPP', thumb: 'pinch' },
};
const THUMBS = {
  open: [[-0.35, -0.3, 0], [-0.62, -0.5, -0.05], [-0.8, -0.72, -0.1], [-0.92, -0.92, -0.15]],
  pinch: [[-0.35, -0.3, 0], [-0.55, -0.6, -0.05], [-0.35, -1.25, -0.1], [-0.06, -1.5, -0.15]],
  tucked: [[-0.35, -0.3, 0], [-0.55, -0.55, -0.05], [-0.42, -0.72, -0.1], [-0.12, -0.7, -0.15]],
  up: [[-0.35, -0.3, 0], [-0.6, -0.55, -0.05], [-0.7, -1.0, -0.05], [-0.75, -1.45, -0.05]],
  ok: [[-0.35, -0.3, 0], [-0.6, -0.6, -0.05], [-0.65, -1.0, -0.2], [-0.58, -1.27, -0.33]],
};

/**
 * pose: any key of SHAPES, or 'together' / 'flat'. Returns 21 [x, y, z] points in hand sizes.
 * 'together' is the pinch from the second real test: straight fingers side by side, tipped forward at the big
 * knuckles, thumb tip tucked up behind the fingertips. 'flat' is a flat hand with the fingers together and the thumb
 * along the side (not a pinch; two of them pressed together make the prayer).
 */
export function pose(name) {
  if (name === 'together' || name === 'flat') return fingersTogether(name === 'together');
  const shape = SHAPES[name];
  const pts = new Array(21);
  pts[0] = [0, 0, 0];
  THUMBS[shape.thumb].forEach((pt, i) => { pts[1 + i] = pt; });
  ORDER.forEach((f, fi) => {
    const base = 5 + fi * 4;
    const k = [...KNUCKLES[f], 0];
    pts[base] = k;
    const len = 0.95 * LENGTH[f];
    const state = shape.fingers[fi];
    if (state === 'S') {
      pts[base + 1] = [k[0] * 1.05, k[1] - len * 0.45, 0];
      pts[base + 2] = [k[0] * 1.08, k[1] - len * 0.75, 0];
      pts[base + 3] = [k[0] * 1.1, k[1] - len, 0];
    } else if (state === 'P') { // pinch: all tips meet just above the palm, with a little natural scatter
      const tip = [-0.02 + fi * 0.04 - 0.06, -1.55 + (fi % 2) * 0.05, -0.25];
      pts[base + 1] = [k[0] * 0.85, k[1] - 0.38, -0.12];
      pts[base + 2] = lerp(pts[base + 1], tip, 0.55);
      pts[base + 3] = tip;
    } else if (state === 'O') { // index curved over to touch the thumb tip
      pts[base + 1] = [-0.4, -1.3, -0.1];
      pts[base + 2] = [-0.5, -1.45, -0.25];
      pts[base + 3] = [-0.55, -1.3, -0.35];
    } else { // curled into the palm, knuckles toward the camera
      pts[base + 1] = [k[0], k[1] - 0.22, -0.3];
      pts[base + 2] = [k[0], k[1] + 0.05, -0.38];
      pts[base + 3] = [k[0] * 0.9, k[1] + 0.32, -0.25];
    }
  });
  return pts;
}

/**
 * Tilt the palm toward the camera while the fingers stay pointing up, as in a typical Italian pinch held in front
 * of the face. On screen the palm then looks much shorter than it is. deg = how far the wrist swings toward the camera.
 */
export function tiltPalm(pts, deg) {
  const a = (deg * Math.PI) / 180;
  return pts.map((pt, i) => {
    if (![0, 1, 2].includes(i)) return pt; // wrist and thumb base move with the palm; knuckles and fingers stay
    const [x, y, z] = pt;
    const dy = y + 1; // relative to the knuckle line at y = -1
    return [x, -1 + dy * Math.cos(a), z - dy * Math.sin(a)];
  });
}

/** MediaPipe-style world landmarks: real 3D in meters, centered on the hand. Hand size about 9 cm. */
export function world(pts, mirror = false) {
  return pts.map(([x, y, z]) => ({ x: (mirror ? -x : x) * 0.09, y: (y + 0.5) * 0.09, z: z * 0.09 }));
}

function fingersTogether(thumbAtTips) {
  const pts = new Array(21);
  pts[0] = [0, 0, 0];
  const tipX = [-0.25, -0.08, 0.08, 0.24];
  ORDER.forEach((f, fi) => {
    const base = 5 + fi * 4;
    const k = [...KNUCKLES[f], 0];
    const len = 0.95 * LENGTH[f];
    // Straight finger leaning in toward the others and tipped forward (toward the camera) by about 30 degrees.
    const tip = [tipX[fi], k[1] - len * 0.87, -len * 0.5];
    pts[base] = k;
    pts[base + 1] = lerp(k, tip, 0.45);
    pts[base + 2] = lerp(k, tip, 0.75);
    pts[base + 3] = tip;
  });
  const thumb = thumbAtTips
    ? [[-0.35, -0.3, -0.05], [-0.5, -0.6, -0.15], [-0.4, -1.1, -0.35], [-0.2, -1.5, -0.5]]
    : [[-0.35, -0.3, 0], [-0.5, -0.55, 0], [-0.52, -0.82, 0], [-0.47, -1.05, 0]];
  thumb.forEach((pt, i) => { pts[1 + i] = pt; });
  return pts;
}

// What MediaPipe's own recognizer would call each shape (shapes it does not know come back as "None").
const MP_NAME = { fist: 'Closed_Fist', palm: 'Open_Palm', open: 'Open_Palm', peace: 'Victory', point: 'Pointing_Up', thumbsUp: 'Thumb_Up' };

/** Seeded random numbers so tests repeat exactly. */
export function rng(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let r = Math.imul(s ^ (s >>> 15), 1 | s);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Turn a pose into MediaPipe-style normalized landmarks.
 * center: [x, y] in image units (0..1), size: hand size as a fraction of image height, aspect: width / height,
 * jitter: random wobble per point in image-height units (real trackers wobble about 0.002).
 */
export function place(pts, { center, size = 0.15, aspect = 4 / 3, jitter = 0, rand = Math.random, mirror = false }) {
  return pts.map(([x, y, z]) => ({
    x: center[0] + ((mirror ? -x : x) * size + (rand() - 0.5) * 2 * jitter) / aspect,
    y: center[1] + y * size + (rand() - 0.5) * 2 * jitter,
    z: (z * size) / aspect,
  }));
}

/**
 * A scripted performance. Each part: {slot, gesture, from, to, bpm, shakeUntil, amplitude, axis, startPhase, tilt}.
 * Between `from` and `to` the hand holds the gesture; until `shakeUntil` it moves back and forth along `axis`
 * at one full cycle per beat, then holds still. Returns frame(t) -> hands, like the camera path produces.
 */
export function scenario(parts, { aspect = 4 / 3, jitter = 0.002, seed = 7 } = {}) {
  const rand = rng(seed);
  return function frame(t) {
    const hands = [];
    for (const p of parts) {
      if (t < p.from || t >= p.to) continue;
      const cyc = 60 / p.bpm;
      const moveT = Math.min(t, p.shakeUntil ?? p.to) - p.from;
      const amp = p.amplitude ?? 0.35; // hand sizes, half the full back-and-forth distance
      const s = Math.sin((2 * Math.PI * moveT) / cyc + (p.startPhase ?? 0));
      const size = p.size ?? 0.15;
      const axis = p.axis ?? [0, 1];
      const home = p.slot === 'left' ? [0.68, 0.55] : [0.32, 0.55]; // camera view: your left hand is on the right
      const center = [home[0] + (axis[0] * amp * s * size) / aspect, home[1] + axis[1] * amp * s * size];
      let pts = pose(p.pose ?? (p.gesture === 'prayer' ? 'flat' : p.gesture));
      if (p.tilt) pts = tiltPalm(pts, p.tilt);
      const lm = place(pts, { center: p.center ? [p.center[0] + (center[0] - home[0]), p.center[1] + (center[1] - home[1])] : center, size, aspect, jitter, rand, mirror: p.slot === 'right' });
      const mpName = p.mp ?? MP_NAME[p.gesture];
      const gestures = [{ categoryName: mpName ?? 'None', score: mpName ? 0.85 : 0.6 }];
      hands.push({ slot: p.slot, landmarks: lm, world: p.noWorld ? undefined : world(pts, p.slot === 'right'), gestures });
    }
    return hands;
  };
}

/** The performance shown by demo.html?sim=1: a shaker on the left hand, then a kick joins on the right. */
export function demoScenario(bpm = 120) {
  const loop = 16;
  const parts = [
    { slot: 'left', gesture: 'pinch', from: 0.5, to: 12, bpm, shakeUntil: 7, tilt: 65 },
    { slot: 'right', gesture: 'fist', from: 3, to: 14, bpm, shakeUntil: 10, amplitude: 0.5, startPhase: 0.4 },
    // Then both palms pressed together: the singing bowl.
    { slot: 'left', gesture: 'prayer', from: 14.4, to: 15.9, bpm, shakeUntil: 14.4, center: [0.52, 0.5], mp: 'Open_Palm' },
    { slot: 'right', gesture: 'prayer', from: 14.4, to: 15.9, bpm, shakeUntil: 14.4, center: [0.48, 0.5], mp: 'Open_Palm' },
  ];
  const f = scenario(parts);
  return (t) => f(t % loop);
}
