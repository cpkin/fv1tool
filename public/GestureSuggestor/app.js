// GestureSuggestor browser demo. Copyright (c) 2026 Clay Pipkin. All rights reserved. Not covered by the FV1Tool MIT license.
//
// Page, camera, hand tracking (MediaPipe) and sound (Tone.js). All decisions about what to play live in engine.js.

import { GestureEngine, GESTURES, ALL_GESTURE_IDS, GESTURE_IDS, SLOTS, DEFAULT_TUNING, DEFAULT_SETTINGS } from './engine.js';

const CDN = 'https://cdn.jsdelivr.net/npm';
const MEDIAPIPE = `${CDN}/@mediapipe/tasks-vision@1.2.3`;
const MODEL = 'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task';
const SIM = new URLSearchParams(location.search).has('sim');
const LOOKAHEAD = 0.08; // seconds of auto-play and clicks scheduled ahead of time
const STORE_KEY = 'gesturesuggestor.v3'; // bumped when shape defaults change, so older saved tuning is not reused

// Built-in sounds. "accent" plays on the first-direction stroke, "soft" on the way back (falls back to accent).
const LIBRARY = {
  shaker: { label: 'Shaker', accent: ['shaker-a1', 'shaker-a2', 'shaker-a3'], soft: ['shaker-b1', 'shaker-b2', 'shaker-b3'] },
  kick: { label: 'Kick drum', accent: ['kick-1', 'kick-2'] },
  clap: { label: 'Hand clap', accent: ['clap-1'] },
  hat: { label: 'Closed hi-hat', accent: ['hat-1'], db: -4 },
  woodblock: { label: 'Woodblock', accent: ['woodblock-1'], db: -3 },
  cowbell: { label: 'Cowbell', accent: ['cowbell-1'], db: -6 },
  // byDirection: the down-strum plays on downward strokes and the up-strum on upward ones.
  ukulele: { label: 'Ukulele strum (C)', accent: ['ukulele-1'], soft: ['ukulele-up-1'], byDirection: true },
  snap: { label: 'Finger snap', accent: ['snap-1', 'snap-2'] },
  bowl: { label: 'Singing bowl', accent: ['bowl-1'], db: -4 },
};
const DEFAULT_SOUND = {
  pinch: 'shaker', fist: 'kick', palm: 'clap', peace: 'hat', point: 'woodblock',
  thumbsUp: 'cowbell', shaka: 'ukulele', ok: 'snap', prayer: 'bowl',
};
const HOW = {
  pinch: 'shake it', fist: 'punch down', palm: 'wave', peace: 'shake', point: 'jab',
  thumbsUp: 'pump', shaka: 'strum', ok: 'shake', prayer: 'both palms together',
};
const HAND_COLOR = { left: '#ff9d5c', right: '#cfe6ff' };
const CONNECTIONS = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20]];

const $ = (id) => document.getElementById(id);
const els = {
  status: $('status'), start: $('start'), intro: $('intro'), err: $('err'), simlink: $('simlink'),
  video: $('video'), canvas: $('overlay'), stage: $('stage'),
  sync: $('sync'), syncSub: $('syncSub'), syncRow: $('syncRow'),
  tempoMode: $('tempoMode'), easyCtl: $('easyCtl'), easyBpm: $('easyBpm'), bpmDown: $('bpmDown'), bpmUp: $('bpmUp'),
  tap: $('tap'), feel: $('feel'), feelAmt: $('feelAmt'), feelAmtRow: $('feelAmtRow'), feelAmtTxt: $('feelAmtTxt'), click: $('click'), clickVol: $('clickVol'),
  bpmShared: $('bpmShared'), bpmSplit: $('bpmSplit'), bpmS: $('bpmS'), hintS: $('hintS'), bpmL: $('bpmL'), bpmR: $('bpmR'),
  lightS: $('lightS'), lightL: $('lightL'), lightR: $('lightR'),
  handL: $('handL'), handLs: $('handLs'), handR: $('handR'), handRs: $('handRs'),
  slots: $('slots'), tuning: $('tuning'),
};

// ---------------------------------------------------------------- saved preferences (this browser only)
const prefs = loadPrefs();
function loadPrefs() {
  const base = {
    sync: true, click: 'playing', clickDb: -12, swapHands: false, skeleton: true, scores: false,
    keepPlayingWhenStill: true, tuning: {},
    tempoMode: 'motion', easyBpm: 120, feel: 'straight', feelAmount: 0.5,
    slots: Object.fromEntries(ALL_GESTURE_IDS.map((g) => [g, { sound: DEFAULT_SOUND[g], ...DEFAULT_SETTINGS.slots[g], db: 0 }])),
  };
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (saved) {
      Object.assign(base, saved, { slots: { ...base.slots, ...saved.slots }, tuning: { ...saved.tuning } });
      for (const g of ALL_GESTURE_IDS) if (!LIBRARY[base.slots[g].sound]) base.slots[g].sound = DEFAULT_SOUND[g];
    }
  } catch { /* storage can be unavailable; defaults are fine */ }
  return base;
}
function savePrefs() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(prefs)); } catch { /* ignore */ }
}

// ---------------------------------------------------------------- engine
let OneEuroFilter = null;
const tuning = { ...DEFAULT_TUNING, ...prefs.tuning };
let engine = null;
function makeEngine() {
  engine = new GestureEngine({
    makeFilter: () => new OneEuroFilter(30, tuning.smoothCutoff, tuning.smoothBeta, 1.0),
    settings: {
      sync: prefs.sync,
      click: prefs.click,
      tempoMode: prefs.tempoMode,
      easyBpm: prefs.easyBpm,
      feel: prefs.feel,
      feelAmount: prefs.feelAmount,
      keepPlayingWhenStill: prefs.keepPlayingWhenStill,
      slots: Object.fromEntries(ALL_GESTURE_IDS.map((g) => [g, { mode: prefs.slots[g].mode, hitsPerBeat: prefs.slots[g].hitsPerBeat }])),
    },
  });
  engine.tuning = tuning; // the tuning panel edits this object directly
}

// ---------------------------------------------------------------- sound
let Tone = null;
const audio = { buffers: {}, channels: {}, click: null, loops: {}, custom: {}, rr: {} };

async function initAudio() {
  Tone = window.Tone;
  // No built-in scheduling delay: hits are triggered the moment a turn is seen.
  Tone.setContext(new Tone.Context({ latencyHint: 'interactive', lookAhead: 0 }));
  await Tone.start();
  const limiter = new Tone.Limiter(-1).toDestination();
  for (const g of ALL_GESTURE_IDS) audio.channels[g] = new Tone.Volume(prefs.slots[g].db).connect(limiter);
  audio.click = new Tone.Volume(prefs.clickDb).connect(limiter);
  const names = new Set(['click-hi', 'click-lo']);
  for (const s of Object.values(LIBRARY)) [...s.accent, ...(s.soft || [])].forEach((n) => names.add(n));
  const urls = {};
  for (const n of names) urls[n] = new URL(`./sounds/${n}.wav`, import.meta.url).href;
  await new Promise((resolve, reject) => {
    audio.bank = new Tone.ToneAudioBuffers({ urls, onload: resolve, onerror: reject });
  });
}

function buffersFor(gesture, accent, down) {
  const custom = audio.custom[gesture];
  if (prefs.slots[gesture].sound === 'file' && custom) return { list: [custom], db: 0 };
  const lib = LIBRARY[prefs.slots[gesture].sound] || LIBRARY[DEFAULT_SOUND[gesture]];
  const main = lib.byDirection && down !== undefined ? down : accent;
  const names = !main && lib.soft ? lib.soft : lib.accent;
  return { list: names.map((n) => audio.bank.get(n)), db: lib.db || 0 };
}

/** Engine times are performance.now() seconds; convert to the audio clock. */
function audioTime(t) {
  const ctx = Tone.getContext();
  return Math.max(ctx.currentTime, ctx.currentTime + (t - performance.now() / 1000));
}

function playHit(gesture, t, accent, down, slot) {
  if (!Tone || !gesture) return;
  const { list, db } = buffersFor(gesture, accent, down);
  if (!list.length) return;
  const key = gesture + (accent ? 'a' : 's');
  audio.rr[key] = ((audio.rr[key] || 0) + 1) % list.length; // rotate through variations
  // Small random level changes so repeated hits do not sound machine-gunned.
  const gain = new Tone.Gain(Tone.dbToGain(db + (Math.random() - 0.5) * 2.5)).connect(audio.channels[gesture]);
  const src = new Tone.ToneBufferSource(list[audio.rr[key]]).connect(gain);
  src.onended = () => { src.dispose(); gain.dispose(); };
  src.start(audioTime(t));
  flashSlot(gesture, slot);
}

/** Loop mode repeats the sound while held; ring mode plays it once. Either way it fades out when you let go. */
function startLoop(slot, gesture, loop = true) {
  stopLoop(slot);
  const { list, db } = buffersFor(gesture, true);
  if (!list.length) return;
  const p = new Tone.Player(list[0]).connect(audio.channels[gesture]);
  p.loop = loop;
  p.volume.value = db;
  p.fadeIn = 0.01;
  p.fadeOut = loop ? 0.12 : 0.6;
  p.start();
  audio.loops[slot] = p;
  flashSlot(gesture, slot);
}
function stopLoop(slot) {
  const p = audio.loops[slot];
  if (!p) return;
  if (p.state === 'started') p.stop();
  setTimeout(() => p.dispose(), 1000);
  audio.loops[slot] = null;
}

function playClick(source, t) {
  const name = source === 'right' ? 'click-lo' : 'click-hi';
  const src = new Tone.ToneBufferSource(audio.bank.get(name)).connect(audio.click);
  src.onended = () => src.dispose();
  src.start(audioTime(t));
}

function handle(ev) {
  for (const h of ev.hits) playHit(h.gesture, h.time, h.accent, h.down, h.slot);
  for (const l of ev.loopStops || []) stopLoop(l.slot);
  for (const l of ev.loopStarts || []) startLoop(l.slot, l.gesture, l.loop !== false);
  for (const c of ev.clicks || []) playClick(c.source, c.time);
  if (SIM) {
    for (const h of ev.hits) simStats.hits[h.slot] = (simStats.hits[h.slot] || 0) + 1;
    for (const l of ev.loopStarts || []) simStats.rings[l.gesture] = (simStats.rings[l.gesture] || 0) + 1;
  }
}

// ---------------------------------------------------------------- hands: camera or simulation
let recognizer = null;
let lastVideoTime = -1;
let aspect = 4 / 3;
let latestHands = [];
let simFrame = null;
let simStart = 0;
let simNext = 0;
const simStats = { hits: { left: 0, right: 0 }, rings: {} };

async function initCamera() {
  status('Asking for the camera…');
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 960 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, audio: false });
  els.video.srcObject = stream;
  await els.video.play();
  aspect = els.video.videoWidth / els.video.videoHeight || 4 / 3;
  status('Loading the hand tracker…');
  let vision, files;
  try {
    vision = await import(`${MEDIAPIPE}/vision_bundle.mjs`);
    files = await vision.FilesetResolver.forVisionTasks(`${MEDIAPIPE}/wasm`);
  } catch {
    throw new Error('The hand tracker could not download. Check your connection and reload.');
  }
  const options = (delegate) => ({
    baseOptions: { modelAssetPath: MODEL, delegate },
    runningMode: 'VIDEO',
    numHands: 2,
    minHandDetectionConfidence: 0.5,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
    cannedGesturesClassifierOptions: { maxResults: 8, scoreThreshold: 0 },
  });
  try {
    recognizer = await vision.GestureRecognizer.createFromOptions(files, options('GPU'));
  } catch {
    try {
      recognizer = await vision.GestureRecognizer.createFromOptions(files, options('CPU'));
    } catch {
      throw new Error('The hand tracking model could not download. Check your connection and reload.');
    }
  }
}

/** Assign each detected hand to the player's left or right. */
function assignSlots(list) {
  // MediaPipe labels hands as the player's own left and right when given the camera's (unmirrored) picture.
  const out = list.map((h) => {
    let slot = h.label === 'Left' ? 'left' : 'right';
    if (prefs.swapHands) slot = slot === 'left' ? 'right' : 'left';
    return { ...h, slot };
  });
  if (out.length === 2 && out[0].slot === out[1].slot) {
    // Both labeled the same: the hand on the camera's right side of the picture is the player's left.
    const wx = (h) => h.landmarks[0].x;
    const [a, b] = wx(out[0]) > wx(out[1]) ? [out[0], out[1]] : [out[1], out[0]];
    a.slot = 'left';
    b.slot = 'right';
  }
  return out;
}

function readHands(now) {
  if (SIM) {
    if (now < simNext) return null;
    simNext = now + 1 / 30;
    return simFrame(now - simStart);
  }
  if (!recognizer || els.video.readyState < 2 || els.video.currentTime === lastVideoTime) return null;
  lastVideoTime = els.video.currentTime;
  aspect = els.video.videoWidth / els.video.videoHeight || aspect;
  const res = recognizer.recognizeForVideo(els.video, performance.now());
  return assignSlots(res.landmarks.map((lm, i) => ({
    landmarks: lm,
    world: res.worldLandmarks?.[i],
    label: res.handedness[i]?.[0]?.categoryName,
    gestures: res.gestures[i] || [],
  })));
}

// ---------------------------------------------------------------- drawing
const ctx2d = els.canvas.getContext('2d');
const hitGlow = { left: 0, right: 0 };

function fitCanvas() {
  const r = els.stage.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
  if (els.canvas.width !== w || els.canvas.height !== h) { els.canvas.width = w; els.canvas.height = h; }
  return { w, h, dpr };
}

/** Where the camera picture sits inside the stage (letterboxed), so points line up with the video. */
function pictureBox(w, h) {
  const boxW = Math.min(w, h * aspect);
  const boxH = boxW / aspect;
  return { x: (w - boxW) / 2, y: (h - boxH) / 2, w: boxW, h: boxH };
}

function draw(now) {
  const { w, h, dpr } = fitCanvas();
  ctx2d.clearRect(0, 0, w, h);
  if (!running) return;
  const box = pictureBox(w, h);
  if (SIM) {
    ctx2d.strokeStyle = '#1a1d22';
    ctx2d.lineWidth = 1;
    ctx2d.strokeRect(box.x + 0.5, box.y + 0.5, box.w - 1, box.h - 1);
  }
  // The video is shown mirrored (like a mirror), so flip x when drawing on top of it.
  const P = (p) => [box.x + (1 - p.x) * box.w, box.y + p.y * box.h];
  const view = engine.view();
  for (const hand of latestHands) {
    const color = HAND_COLOR[hand.slot];
    const pts = hand.landmarks.map(P);
    if (prefs.skeleton) {
      ctx2d.strokeStyle = color;
      ctx2d.globalAlpha = 0.75;
      ctx2d.lineWidth = 2 * dpr;
      ctx2d.beginPath();
      for (const [a, b] of CONNECTIONS) { ctx2d.moveTo(...pts[a]); ctx2d.lineTo(...pts[b]); }
      ctx2d.stroke();
      ctx2d.globalAlpha = 1;
      ctx2d.fillStyle = color;
      for (const [x, y] of pts) { ctx2d.beginPath(); ctx2d.arc(x, y, 2.6 * dpr, 0, Math.PI * 2); ctx2d.fill(); }
    }
    // Hit ring around the palm.
    const hv = view.hands[hand.slot];
    const glow = Math.max(0, 1 - (now - hitGlow[hand.slot]) / 0.18);
    const palm = [0, 5, 9, 13, 17].map((i) => pts[i]).reduce((a, b) => [a[0] + b[0] / 5, a[1] + b[1] / 5], [0, 0]);
    const size = Math.hypot(pts[0][0] - pts[9][0], pts[0][1] - pts[9][1]);
    if (hv.gesture || view.prayer) {
      ctx2d.strokeStyle = color;
      ctx2d.lineWidth = (1.5 + glow * 4) * dpr;
      ctx2d.globalAlpha = 0.35 + glow * 0.65;
      ctx2d.beginPath();
      ctx2d.arc(palm[0], palm[1], size * (1.25 + glow * 0.25), 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.globalAlpha = 1;
    }
    // Label under the wrist.
    if (view.prayer && hand.slot === 'right') continue; // one "Prayer" label for both hands
    const label = view.prayer ? 'Prayer'
      : hv.gesture ? `${GESTURES[hv.gesture].label}${hv.auto ? ' · keeping time' : ''}` : (hand.slot === 'left' ? 'Left hand' : 'Right hand');
    ctx2d.font = `${13 * dpr}px Helvetica Neue, Helvetica, Arial, sans-serif`;
    ctx2d.textAlign = 'center';
    ctx2d.fillStyle = 'rgba(5,6,7,.7)';
    const tw = ctx2d.measureText(label).width + 14 * dpr;
    const ly = Math.min(h - 12 * dpr, pts[0][1] + 28 * dpr);
    ctx2d.fillRect(pts[0][0] - tw / 2, ly - 15 * dpr, tw, 21 * dpr);
    ctx2d.fillStyle = color;
    ctx2d.fillText(label, pts[0][0], ly);
    if (prefs.scores && hv.scores) {
      ctx2d.fillStyle = '#9b968d';
      ctx2d.font = `${11 * dpr}px ui-monospace, Menlo, monospace`;
      const top = GESTURE_IDS.map((id) => [id, hv.scores[id]]).sort((a, b) => b[1] - a[1]).slice(0, 3)
        .map(([id, v]) => `${id} ${v.toFixed(2)}`).join('  ');
      ctx2d.fillText(`${top}  |  straight ${hv.scores.straight.toFixed(2)}  tips ${hv.scores.spread.toFixed(2)}  thumb ${hv.scores.thumbGap.toFixed(2)}`, pts[0][0], ly + 17 * dpr);
    }
  }
}

// ---------------------------------------------------------------- panel
function status(text, bad = false) {
  els.status.textContent = text;
  els.status.classList.toggle('bad', bad);
}

const slotEls = {};
function buildSlots() {
  const tpl = $('slotTpl');
  for (const g of ALL_GESTURE_IDS) {
    const node = tpl.content.firstElementChild.cloneNode(true);
    const q = (s) => node.querySelector(s);
    q('h4').textContent = GESTURES[g].label;
    q('.how').textContent = HOW[g];
    const sel = q('.snd');
    for (const [id, s] of Object.entries(LIBRARY)) sel.add(new Option(s.label, id));
    sel.add(new Option('Your own file…', 'file'));
    sel.value = prefs.slots[g].sound;
    let previous = sel.value;
    const cur = q('.cur');
    const paintCur = () => { cur.textContent = prefs.slots[g].sound === 'file' ? 'Your file' : LIBRARY[prefs.slots[g].sound]?.label || ''; };
    paintCur();
    sel.addEventListener('change', paintCur);
    sel.addEventListener('change', () => {
      if (sel.value === 'file') { q('.pick').click(); sel.value = previous; return; }
      prefs.slots[g].sound = previous = sel.value;
      q('.file').hidden = true;
      savePrefs();
    });
    q('.pick').addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const raw = await f.arrayBuffer();
        const decoded = await (Tone ? Tone.getContext().rawContext : new AudioContext()).decodeAudioData(raw);
        audio.custom[g] = Tone ? new Tone.ToneAudioBuffer(decoded) : null;
        audio.pendingFile = audio.pendingFile || {};
        if (!Tone) audio.pendingFile[g] = decoded;
        if (![...sel.options].some((o) => o.value === 'file')) sel.add(new Option('Your own file…', 'file'));
        sel.value = previous = 'file';
        prefs.slots[g].sound = 'file';
        paintCur();
        q('.file').textContent = `Your file: ${f.name} (not saved; load it again next visit)`;
        q('.file').hidden = false;
      } catch {
        q('.file').textContent = `Could not read ${f.name} as audio.`;
        q('.file').hidden = false;
      }
      e.target.value = '';
    });
    q('.try').addEventListener('click', async () => {
      if (!(await ensureAudio())) return;
      playHit(g, performance.now() / 1000, true);
    });
    const mode = q('.mode');
    if (GESTURES[g].twoHands) mode.querySelector('option[value=motion]').remove(); // nothing to shake
    mode.value = prefs.slots[g].mode;
    const per = q('.per');
    per.hidden = mode.value !== 'motion';
    mode.addEventListener('change', () => {
      prefs.slots[g].mode = mode.value;
      if (engine) engine.settings.slots[g].mode = mode.value;
      per.hidden = mode.value !== 'motion';
      savePrefs();
    });
    const segButtons = [...node.querySelectorAll('.per button')];
    const paintSeg = () => segButtons.forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.v) === prefs.slots[g].hitsPerBeat)));
    segButtons.forEach((b) => b.addEventListener('click', () => {
      prefs.slots[g].hitsPerBeat = Number(b.dataset.v);
      if (engine) engine.settings.slots[g].hitsPerBeat = prefs.slots[g].hitsPerBeat;
      paintSeg();
      savePrefs();
    }));
    paintSeg();
    const vol = q('.vol');
    vol.value = prefs.slots[g].db;
    vol.addEventListener('input', () => {
      prefs.slots[g].db = Number(vol.value);
      if (audio.channels[g]) audio.channels[g].volume.value = prefs.slots[g].db;
      savePrefs();
    });
    slotEls[g] = { flash: q('.flash') };
    els.slots.append(node);
  }
}

function flashSlot(g, slot) {
  const now = performance.now() / 1000;
  if (slot === 'both') SLOTS.forEach((s) => { hitGlow[s] = now; });
  else if (slot) hitGlow[slot] = now;
  const f = slotEls[g]?.flash;
  if (!f) return;
  f.classList.add('on');
  clearTimeout(f._t);
  f._t = setTimeout(() => f.classList.remove('on'), 90);
}

/** Wire a row of buttons that behaves like a selector. */
function selector(group, get, set) {
  const buttons = [...group.querySelectorAll('button')];
  const paint = () => buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === get())));
  buttons.forEach((b) => b.addEventListener('click', () => { set(b.dataset.v); paint(); savePrefs(); }));
  paint();
}

function bindTempoControls() {
  const easy = () => prefs.tempoMode === 'easy';
  const paintSync = () => {
    els.sync.setAttribute('aria-checked', String(prefs.sync));
    els.syncSub.textContent = prefs.sync ? 'one tempo for both' : 'each hand keeps its own';
    els.syncRow.hidden = easy(); // easy mode always shares one tempo
    els.bpmShared.hidden = !prefs.sync && !easy();
    els.bpmSplit.hidden = prefs.sync || easy();
    els.easyCtl.hidden = !easy();
  };
  selector(els.tempoMode, () => prefs.tempoMode, (v) => {
    prefs.tempoMode = v;
    if (engine) engine.settings.tempoMode = v;
    paintSync();
  });

  // Set tempo: type it, step it, or tap it.
  const setBpm = (b) => {
    prefs.easyBpm = Math.round(Math.min(240, Math.max(40, b)));
    els.easyBpm.value = prefs.easyBpm;
    if (engine) engine.settings.easyBpm = prefs.easyBpm;
    savePrefs();
  };
  els.easyBpm.value = prefs.easyBpm;
  els.easyBpm.addEventListener('change', () => setBpm(Number(els.easyBpm.value) || prefs.easyBpm));
  els.bpmDown.addEventListener('click', () => setBpm(prefs.easyBpm - 1));
  els.bpmUp.addEventListener('click', () => setBpm(prefs.easyBpm + 1));
  let taps = [];
  els.tap.addEventListener('pointerdown', () => {
    const t = performance.now() / 1000;
    if (taps.length && t - taps[taps.length - 1] > 2) taps = []; // a long pause starts a new count
    taps.push(t);
    if (taps.length > 5) taps.shift();
    if (taps.length >= 2) setBpm((60 * (taps.length - 1)) / (taps[taps.length - 1] - taps[0]));
    els.tap.classList.add('hit');
    setTimeout(() => els.tap.classList.remove('hit'), 90);
  });

  const paintFeel = () => {
    els.feelAmtRow.hidden = prefs.feel === 'straight';
    els.feelAmt.value = Math.round(prefs.feelAmount * 100);
    els.feelAmtTxt.textContent = `${Math.round(prefs.feelAmount * 100)}%`;
  };
  selector(els.feel, () => prefs.feel, (v) => {
    prefs.feel = v;
    if (engine) engine.settings.feel = v;
    paintFeel();
  });
  els.feelAmt.addEventListener('input', () => {
    prefs.feelAmount = Number(els.feelAmt.value) / 100;
    if (engine) engine.settings.feelAmount = prefs.feelAmount;
    paintFeel();
    savePrefs();
  });
  paintFeel();
  els.sync.addEventListener('click', () => {
    prefs.sync = !prefs.sync;
    engine?.setSync(prefs.sync);
    paintSync();
    savePrefs();
  });
  paintSync();
  const clickButtons = [...els.click.querySelectorAll('button')];
  const paintClick = () => clickButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === prefs.click)));
  clickButtons.forEach((b) => b.addEventListener('click', () => {
    prefs.click = b.dataset.v;
    if (engine) engine.settings.click = prefs.click;
    paintClick();
    savePrefs();
  }));
  paintClick();
  els.clickVol.value = prefs.clickDb;
  els.clickVol.addEventListener('input', () => {
    prefs.clickDb = Number(els.clickVol.value);
    if (audio.click) audio.click.volume.value = prefs.clickDb;
    savePrefs();
  });
}

async function buildTuning() {
  let GUI;
  try {
    GUI = (await import(`${CDN}/lil-gui@0.21.0/dist/lil-gui.esm.min.js`)).default;
  } catch {
    return; // the instrument works without the tuning panel
  }
  const gui = new GUI({ container: els.tuning, title: 'Fine tuning', width: 340 });
  const save = () => {
    prefs.tuning = { ...tuning };
    savePrefs();
  };
  const m = gui.addFolder('Movement');
  m.add(tuning, 'minTravel', 0.06, 0.6, 0.01).name('Shortest stroke (hand sizes)').onChange(save);
  m.add(tuning, 'minReverseSpeed', 0.2, 2, 0.05).name('Turn firmness').onChange(save);
  m.add(tuning, 'smoothCutoff', 1, 15, 0.5).name('Smoothing (lower = smoother)').onChange(save);
  m.add(tuning, 'stillTime', 0.05, 0.5, 0.01).name('Still time before auto (s)').onChange(save);
  m.add(prefs, 'keepPlayingWhenStill').name('Keep playing when still').onChange((v) => {
    if (engine) engine.settings.keepPlayingWhenStill = v;
    savePrefs();
  });
  const s = gui.addFolder('Shapes');
  s.add(tuning, 'pinchTight', 0.1, 0.6, 0.01).name('Pinch: tips together at').onChange(save);
  s.add(tuning, 'pinchLoose', 0.2, 1, 0.01).name('Pinch: tips apart at').onChange(save);
  s.add(tuning, 'pinchThumbFar', 0.3, 1.5, 0.01).name('Pinch: thumb too far at').onChange(save);
  s.add(tuning, 'pinchStraight', 0.5, 1, 0.01).name('Pinch: fingers straight at').onChange(save);
  s.add(tuning, 'pinchCurled', 0.3, 0.9, 0.01).name('Fist: fingers curled at').onChange(save);
  s.add(tuning, 'latchOn', 0.3, 0.95, 0.01).name('Shape on at score').onChange(save);
  s.add(tuning, 'latchOff', 0.1, 0.8, 0.01).name('Shape off below score').onChange(save);
  const v = gui.addFolder('View');
  v.add(prefs, 'skeleton').name('Show hand skeleton').onChange(savePrefs);
  v.add(prefs, 'scores').name('Show shape scores').onChange(savePrefs);
  v.add(prefs, 'swapHands').name('Swap left and right').onChange(savePrefs);
  gui.add({ reset: () => { Object.assign(tuning, DEFAULT_TUNING); prefs.tuning = {}; savePrefs(); gui.controllersRecursive().forEach((c) => c.updateDisplay()); } }, 'reset').name('Reset tuning');
  gui.close();
}

let lastPanel = 0;
function updatePanel(now) {
  const v = engine.view();
  const light = (el, tr) => {
    const on = tr.cycle && tr.anchor !== null && (((now - tr.anchor) / tr.cycle) % 1 + 1) % 1 < 0.14;
    el.classList.toggle('on', !!on);
  };
  if (v.sync) light(els.lightS, v.tempo.shared);
  else { light(els.lightL, v.tempo.left); light(els.lightR, v.tempo.right); }
  if (now - lastPanel < 0.1) return;
  lastPanel = now;
  const fmt = (b) => (b ? String(Math.round(b)) : '--');
  els.bpmS.textContent = fmt(v.tempo.shared.bpm);
  els.hintS.hidden = !!v.tempo.shared.bpm;
  els.bpmL.textContent = fmt(v.tempo.left.bpm);
  els.bpmR.textContent = fmt(v.tempo.right.bpm);
  for (const s of SLOTS) {
    const hv = v.hands[s];
    const seen = latestHands.some((x) => x.slot === s);
    const name = s === 'left' ? els.handL : els.handR;
    const st = s === 'left' ? els.handLs : els.handRs;
    if (v.prayer) {
      name.textContent = 'Prayer (both hands)';
      st.textContent = prefs.slots.prayer.mode === 'loop' ? 'looping' : 'ringing';
      continue;
    }
    name.textContent = hv.gesture ? GESTURES[hv.gesture].label : seen ? 'In view, no shape' : 'Not in view';
    const mode = hv.gesture ? prefs.slots[hv.gesture].mode : null;
    st.textContent = !hv.gesture ? '' : mode !== 'motion' ? ({ loop: 'looping', ring: 'ringing' }[mode] || 'played once')
      : v.easy ? (hv.easyOn ? 'playing on the set tempo' : 'ready: shake or punch')
        : hv.auto ? 'holding still, keeping time' : engine.hands[s].shook ? 'playing' : 'ready: shake or punch';
  }
}

// ---------------------------------------------------------------- start and main loop
let running = false;

async function ensureAudio() {
  if (Tone) return true;
  try {
    await initAudio();
    for (const [g, decoded] of Object.entries(audio.pendingFile || {})) audio.custom[g] = new Tone.ToneAudioBuffer(decoded);
    return true;
  } catch (e) {
    showError(`Sound could not start: ${e?.message || e}`);
    return false;
  }
}

async function start() {
  els.start.disabled = true;
  els.err.hidden = true;
  try {
    if (!window.Tone) throw new Error('The sound library did not load. Check your connection and reload.');
    status('Starting sound…');
    if (!(await ensureAudio())) { els.start.disabled = false; return; }
    if (SIM) {
      const { demoScenario } = await import('./sim.js');
      const bpm = Number(new URLSearchParams(location.search).get('bpm')) || 112;
      simFrame = demoScenario(bpm);
      simStart = performance.now() / 1000;
      els.video.hidden = true;
    } else {
      await initCamera();
    }
    els.intro.hidden = true;
    running = true;
    status(SIM ? 'Simulated hands: shaker on the left, kick on the right, then both palms together' : 'Show your hands to the camera');
  } catch (e) {
    const name = e?.name;
    const msg = name === 'NotAllowedError' ? 'Camera permission was turned down. Allow the camera for this page in your browser and try again.'
      : name === 'NotFoundError' ? 'No camera was found.'
        : e?.message || String(e);
    showError(msg);
    els.start.disabled = false;
  }
}

function showError(msg) {
  els.err.textContent = msg;
  els.err.hidden = false;
  status(msg, true);
}

function loop() {
  requestAnimationFrame(loop);
  const now = performance.now() / 1000;
  if (running) {
    const hands = readHands(now);
    if (hands) {
      latestHands = hands;
      handle(engine.update(now, hands, aspect));
    }
    handle(engine.schedule(now, LOOKAHEAD));
    updatePanel(now);
  }
  draw(now);
}

async function boot() {
  buildSlots();
  bindTempoControls();
  if (SIM) {
    els.start.textContent = 'Start simulated hands';
    els.simlink.textContent = 'Use the camera instead';
    els.simlink.href = location.pathname;
  }
  try {
    const mod = await import(`${CDN}/1eurofilter@1.3.0/+esm`);
    OneEuroFilter = mod.OneEuroFilter || mod.default?.OneEuroFilter;
    if (!OneEuroFilter) throw new Error('missing export');
  } catch {
    showError('Part of the page did not load (motion smoothing). Check your connection and reload.');
    return;
  }
  makeEngine();
  buildTuning();
  els.start.disabled = false;
  els.start.addEventListener('click', start);
  status(SIM ? 'Ready (no camera needed)' : 'Ready');
  if (SIM) window.__gs = { get engine() { return engine; }, stats: simStats, start };
  requestAnimationFrame(loop);
}

boot();
