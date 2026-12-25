// End-of-turn detection (lib/turn-taking.ts). Run: npm run test:turn-taking
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_SILENCE_SECONDS, TurnDetector, soundSeconds } from "../lib/turn-taking.ts";

const BLOCK = 4096 / 48000; // ~85 ms, the recorder's block at 48 kHz
const ROOM = 0.0003;

// Blocks for `seconds` of audio; level(i) gives the RMS of block i.
function blocks(seconds, level) {
  const n = Math.round(seconds / BLOCK);
  return Array.from({ length: n }, (_, i) => (typeof level === "function" ? level(i) : level));
}
// Speech that goes up and down between syllables (never below lo).
const speech = (seconds, lo = 0.012, hi = 0.04) => blocks(seconds, (i) => [hi, lo * 1.4, hi * 0.7, lo][i % 4]);
// Room noise with a little jitter.
const room = (seconds, level = ROOM) => blocks(seconds, (i) => level * (0.8 + 0.4 * ((i * 7) % 5) / 4));

/** Feeds the blocks; returns the time (s) the turn ended and why, or null. */
function run(levels, opts, onBlock) {
  const d = new TurnDetector(opts);
  let t = 0;
  for (let i = 0; i < levels.length; i++) {
    onBlock?.(d, t);
    const s = d.push(levels[i], BLOCK);
    t += BLOCK;
    if (s.end) return { at: t, end: s.end, state: s };
  }
  return { at: null, end: null, state: d.state };
}

test("speak 2 s, pause 0.6 s, speak 1 s, then silence: ends ~1.5 s after the last word", () => {
  const levels = [...room(0.6), ...speech(2), ...room(0.6), ...speech(1), ...room(5)];
  const lastWord = (blocks(0.6, 0).length + blocks(2, 0).length + blocks(0.6, 0).length + blocks(1, 0).length) * BLOCK;
  const r = run(levels);
  assert.equal(r.end, "silence");
  assert.ok(Math.abs(r.at - (lastWord + 1.5)) <= BLOCK + 1e-9, `ended at ${r.at.toFixed(2)} s, last word ${lastWord.toFixed(2)} s`);
});

test("a pause shorter than the silence time never ends the turn", () => {
  for (const pause of [0.4, 0.8, 1.2, 1.35]) {
    const r = run([...room(0.6), ...speech(1.5), ...room(pause), ...speech(1.5), ...room(0.5)]);
    assert.equal(r.end, null, `pause ${pause} s ended the turn`);
  }
});

test("the silence time is configurable", () => {
  const levels = [...room(0.6), ...speech(1.5), ...room(5)];
  const end = (blocks(0.6, 0).length + blocks(1.5, 0).length) * BLOCK;
  for (const silenceSeconds of [1, 2.5]) {
    const r = run(levels, { silenceSeconds });
    assert.equal(r.end, "silence");
    assert.ok(Math.abs(r.at - (end + silenceSeconds)) <= BLOCK + 1e-9, `${silenceSeconds}: ended at ${r.at}`);
  }
});

test("no end before any speech; 8 s of nothing = no-speech", () => {
  const r = run(room(12));
  assert.equal(r.end, "no-speech");
  assert.ok(Math.abs(r.at - 8) <= BLOCK + 1e-9, `ended at ${r.at}`);
  assert.equal(r.state.heardSpeech, false);
});

test("speech after a long wait (but within 8 s) still counts, then ends by silence", () => {
  const r = run([...room(6), ...speech(1.5), ...room(3)]);
  assert.equal(r.end, "silence");
});

test("quiet speaker (0.0015-0.003 in a 0.0003 room) starts and ends the turn", () => {
  const levels = [...room(0.6), ...speech(2, 0.0015, 0.003), ...room(0.6), ...speech(1, 0.0015, 0.003), ...room(4)];
  const lastWord = (blocks(0.6, 0).length + blocks(2, 0).length + blocks(0.6, 0).length + blocks(1, 0).length) * BLOCK;
  const r = run(levels);
  assert.equal(r.end, "silence");
  assert.equal(r.state.heardSpeech, true);
  assert.ok(Math.abs(r.at - (lastWord + 1.5)) <= BLOCK + 1e-9, `ended at ${r.at}`);
});

test("a cough or click (1-2 loud blocks) does not start the turn", () => {
  const cough = [0.08, 0.05];
  const r = run([...room(1), ...cough, ...room(2), 0.1, ...room(2), ...cough, ...room(4)]);
  assert.equal(r.end, "no-speech");
  assert.equal(r.state.heardSpeech, false);
});

// RMS of a block of BLOCK seconds that a tone of `rms` fills for `secs` of it (room noise aside).
const partial = (rms, secs) => rms * Math.sqrt(secs / BLOCK);

test("a 120 ms cough that touches 3 blocks does not start the turn", () => {
  // 10 ms at the end of one block, a whole block, 25 ms of the next
  const cough = [partial(0.021, 0.01), 0.021, partial(0.021, 0.025)];
  assert.ok(Math.abs(soundSeconds(cough.map((rms) => ({ rms, seconds: BLOCK }))) - 0.21) < 0.02);
  const r = run([...room(1), ...cough, ...room(3), ...cough, ...room(5)]);
  assert.equal(r.end, "no-speech");
  assert.equal(r.state.heardSpeech, false);
});

test("a short answer ('Yes.', ~0.3 s) starts the turn and ends it", () => {
  const yes = [partial(0.03, 0.03), 0.03, 0.03, partial(0.03, 0.07)];
  const r = run([...room(1), ...yes, ...room(3)]);
  assert.equal(r.end, "silence");
  assert.equal(r.state.heardSpeech, true);
});

test("about 250 ms of speech starts the turn", () => {
  const d = new TurnDetector();
  for (const v of room(0.6)) d.push(v, BLOCK);
  d.push(0.02, BLOCK);
  d.push(0.02, BLOCK);
  assert.equal(d.state.heardSpeech, false);
  d.push(0.02, BLOCK);
  assert.equal(d.state.heardSpeech, true);
  assert.equal(d.state.phase, "speaking");
});

test("speaking straight away (no quiet room first) still works", () => {
  const levels = [...speech(2), ...room(0.5), ...speech(1), ...room(4)];
  const r = run(levels);
  assert.equal(r.end, "silence");
  assert.equal(r.state.heardSpeech, true);
});

test("talking from the first block for 8 s, with only short breaths, is heard (not no-speech)", () => {
  const breath = room(0.17);
  const levels = [...speech(2.5), ...breath, ...speech(2.5), ...breath, ...speech(3), ...room(3)];
  const r = run(levels);
  assert.equal(r.end, "silence");
  assert.equal(r.state.heardSpeech, true);
});

test("a noisy room that gets slowly louder does not start the turn", () => {
  // fan noise rising from 0.01 to 0.016 over 8 s
  const levels = blocks(9, (i) => 0.01 + i * 0.00006 * (1 + 0.2 * (i % 3)));
  const r = run(levels);
  assert.equal(r.end, "no-speech");
});

test("speech in a noisy room starts and ends the turn", () => {
  const noisy = (s) => room(s, 0.01);
  const r = run([...noisy(0.6), ...speech(2, 0.04, 0.12), ...noisy(4)]);
  assert.equal(r.end, "silence");
});

test("digital silence while the mic starts is ignored", () => {
  const r = run([...blocks(0.3, 0), ...room(0.6), ...speech(1.5), ...room(3)]);
  assert.equal(r.end, "silence");
  assert.ok(r.state.room > 0);
});

test("hold gives more silence for this turn (also before the first word)", () => {
  // after speech: a 3 s pause does not end the turn once hold() was pressed
  const levels = [...room(0.6), ...speech(1.5), ...room(3), ...speech(1), ...room(8)];
  const holdAt = (blocks(0.6, 0).length + blocks(1.5, 0).length + 2) * BLOCK;
  let held = false;
  const r = run(levels, {}, (d, t) => {
    if (!held && t >= holdAt) {
      held = true;
      assert.equal(d.hold().silenceLimit, 6.5);
    }
  });
  assert.equal(r.end, "silence");
  const lastWord = (blocks(0.6, 0).length + blocks(1.5, 0).length + blocks(3, 0).length + blocks(1, 0).length) * BLOCK;
  assert.ok(Math.abs(r.at - (lastWord + 6.5)) <= BLOCK + 1e-9, `ended at ${r.at}`);

  // before speech: no-speech moves from 8 s to 13 s
  const d = new TurnDetector();
  d.hold();
  let end = null;
  let t = 0;
  for (const v of room(15)) {
    t += BLOCK;
    if (d.push(v, BLOCK).end) {
      end = t;
      break;
    }
  }
  assert.ok(Math.abs(end - 13) <= BLOCK + 1e-9, `no-speech at ${end}`);
});

test("hold() is capped", () => {
  const d = new TurnDetector();
  for (let i = 0; i < 20; i++) d.hold();
  assert.equal(d.state.silenceLimit, MAX_SILENCE_SECONDS);
  assert.ok(d.state.noSpeechLimit <= 55);
});

test("55 s of talking ends the turn as max", () => {
  const r = run([...room(0.5), ...speech(60)]);
  assert.equal(r.end, "max");
  assert.ok(Math.abs(r.at - 55) <= BLOCK + 1e-9);
});

test("pause phase is shown during a gap, speaking again after it", () => {
  const d = new TurnDetector();
  for (const v of [...room(0.6), ...speech(1)]) d.push(v, BLOCK);
  assert.equal(d.state.phase, "speaking");
  for (const v of room(0.6)) d.push(v, BLOCK);
  assert.equal(d.state.phase, "pause");
  for (const v of speech(0.3)) d.push(v, BLOCK);
  assert.equal(d.state.phase, "speaking");
});

test("after the end, more blocks change nothing", () => {
  const d = new TurnDetector();
  for (const v of room(9)) d.push(v, BLOCK);
  const s = d.state;
  assert.equal(s.end, "no-speech");
  d.push(0.5, BLOCK);
  d.hold();
  assert.deepEqual(d.state, s);
});
