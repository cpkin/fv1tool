# GestureSuggestor: notes for the proof of concept

Hand gestures as instruments. The gesture picks the sound and the motion plays it. Web demo first, VST3 later
(plugin form undecided).

## What the proof of concept does

**The kit** (defaults; every sound and play mode can be changed per gesture):

| Gesture | Sound | Plays when you | Hits per back-and-forth |
|---|---|---|---|
| Italian pinch | Shaker | shake | 2 |
| Fist | Kick drum | punch down | 1 |
| Open palm | Hand clap | wave | 1 |
| Peace | Closed hi-hat | shake | 2 |
| Point | Woodblock | jab down or sideways | 1 |
| Thumbs up | Cowbell | pump | 1 |
| Shaka | Ukulele strum (down-strum on downward strokes, up-strum on upward) | strum | 2 |
| OK | Finger snap | shake | 1 |
| Prayer (both hands) | Singing bowl | press palms together: rings once, fades when hands part | - |

Fist, open palm, peace, point and thumbs up come from MediaPipe's own recognizer, each backed up by a finger-position
check. Pinch, shaka and OK come only from finger positions. Prayer needs both hands flat with palm centers close
together; while it forms, one-hand shapes are switched off.

- Two gestures: **Italian pinch** (shaker) and **fist** (kick drum). Up to two hands at once.
- **Shake to play.** Every change of direction is a "turn." The shaker plays on both directions; the kick plays
  only on strokes in the same direction as your first stroke (punch downward). Forming a shape without moving is
  silent.
- **Tempo from motion.** One full back-and-forth = one beat. Rolling average of the last 4 beats, 40 to 240 BPM.
  A single odd beat is ignored; two odd beats in a row that agree count as a tempo change.
- **Holding still keeps time.** After you have shaken, stop moving but keep the shape and it keeps playing at
  your tempo, picking up exactly where your playing left off. Open the hand to stop.
- **Sync hands** (on by default, on the main screen): one shared tempo from both hands, and a held hand follows
  the other hand's beat. Off: each hand measures and keeps its own tempo (two readouts, two click pitches).
- **Easy mode** (Tempo: From motion / Easy, next to the tempo number): you set the tempo (type it, step it, or
  click Tap in rhythm), default 120. Moving starts the sound and stopping ends it (after 0.3 s still, or 1 s without
  a change of direction); your strokes never change the tempo. The first hand's first stroke plays right away and
  starts the beat grid; a second hand joins on the next beat. Both hands share the tempo. The shaker's two hits per
  beat stay evenly spaced unless a feel is chosen.
- **Feel** (easy mode only, both gestures together): Straight, Swing (second hit of each beat moves from halfway to
  three quarters through the beat at 100%), Behind or In front of the beat (every hit moves up to an eighth of a
  beat later or earlier; the click stays on the beat), with an Amount slider.
- **Tempo display**: number, flashing beat light, metronome click (Off / While playing / Always) with level.
- **Reassignable sounds** per gesture: 8 built-in sounds or your own audio file. Play mode per gesture: when you
  move (default), once on making the shape, or looping while held. Hits: both directions or one.
- **Fine tuning** panel for stroke size, turn firmness, smoothing, pinch thresholds; optional on-screen shape
  scores for tuning against real hands. Settings are remembered in the browser.
- `demo.html?sim=1` runs simulated hands with no camera (used by the automated tests too).

## Choices made without asking (easy to change)

- Click default is "While playing" (not running when no shape is held).
- With sync off, the right hand's click is the lower pitch.
- Custom audio files are not remembered between visits (kits come next).
- OK plays one snap per back-and-forth. Ring mode fades out over 0.6 s when you let go.
- Sound settings are collapsed into one line per gesture; click a gesture to change it.
- Hit sounds trigger the moment a turn is seen; nothing is nudged onto the beat in "from motion" mode.
- Feel only applies in easy mode, and the Amount slider is shared by all three feels.
- Shapes are judged from MediaPipe's real 3D hand points, so a pinch held with the palm tilted still counts.
- Pinch = fingers straight-ish (bending only at the big knuckles is fine) + the four fingertips gathered + thumb up at
  the fingertips. Fist = curled fingers (or MediaPipe's fist call). A pinch always wins over a fist.

## Known limits

- **Delay.** In simulation, the sound follows the real turn by about 50 ms (150 BPM) to 100 ms (60 BPM). The camera
  and tracker add roughly another 50 to 100 ms in the browser. The next step to cut this is predicting the turn
  from the tempo once it is steady.
- **Speed ceiling.** A 30 frame-per-second webcam can follow about 5 to 6 strokes per second; fast shaking also
  blurs the picture. Expect the shaker to work up to roughly 150 BPM.
- **Punch direction.** Punches straight at the camera barely move in the picture. Punch downward.
- The pinch thresholds were set from hand models shaped like the two real-test photos. Turn on "Show shape scores" to tune.

## Sounds

`scripts/gesturesuggestor-sounds.py` builds the kit from physical models (bead shaker, drum head, plucked strings,
bowl partials). Swap in recordings by overwriting the WAVs in `public/GestureSuggestor/sounds/`.

## Files

- `public/GestureSuggestor/engine.js`: everything that decides what plays (shape scores, turns, tempo, auto-play,
  clicks). No camera, audio or page code, so it can be tested alone and ported to the plugin.
- `public/GestureSuggestor/app.js`: camera, MediaPipe hand tracking, Tone.js sound, screen.
- `public/GestureSuggestor/sim.js`: simulated hands.
- `tests/gesturesuggestor.test.js`: `npx vitest run tests/gesturesuggestor.test.js`

Libraries (loaded from jsDelivr at pinned versions): MediaPipe Tasks Vision 1.2.3, Tone.js 15.1.22,
1€ Filter 1.3.0, lil-gui 0.21.0. The hand model comes from Google's MediaPipe model storage.

## Next

1. Real-hand tuning pass on the pinch and fist thresholds.
2. Real-hand tuning pass on the new shapes (shaka, OK and prayer especially).
3. Advanced mode: pointing hand height sets pitch on a selectable scale, the other hand sets tempo.
4. Saved kits.
5. Landing page at fv1tool.com/GestureSuggestor/ (the iframe will need `allow="camera"`).
