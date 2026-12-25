// End-of-turn detection (lib/turn-taking.ts). Run: npm run test:turn-taking
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEFAULT_TURN_OPTIONS, MAX_SILENCE_SECONDS, TurnDetector, soundSeconds } from "../lib/turn-taking.ts";

const BLOCK = 4096 / 48000; // ~85 ms, the recorder's block at 48 kHz
const ROOM = 0.0003;
const SILENCE = DEFAULT_TURN_OPTIONS.silenceSeconds; // 2 s
const EARLY = DEFAULT_TURN_OPTIONS.earlySilenceSeconds; // 3 s (spoken < 3 s)

// Blocks for `seconds` of audio; level(i) gives the RMS of block i.
function blocks(seconds, level) {
  const n = Math.round(seconds / BLOCK);
  return Array.from({ length: n }, (_, i) => (typeof level === "function" ? level(i) : level));
}
const secs = (...parts) => parts.reduce((sum, p) => sum + blocks(p, 0).length, 0) * BLOCK;
// Speech that goes up and down between syllables (never below lo).
const speech = (seconds, lo = 0.012, hi = 0.04) => blocks(seconds, (i) => [hi, lo * 1.4, hi * 0.7, lo][i % 4]);
// Room noise with a little jitter.
const room = (seconds, level = ROOM) => blocks(seconds, (i) => level * (0.8 + 0.4 * ((i * 7) % 5) / 4));

/** Feeds the blocks; returns the time (s) the turn ended and why, or null, and when the turn
 * was first heard (real time). */
function run(levels, opts, onBlock) {
  const d = new TurnDetector(opts);
  let t = 0;
  let heardAt = null;
  for (let i = 0; i < levels.length; i++) {
    onBlock?.(d, t);
    const s = d.push(levels[i], BLOCK);
    t += BLOCK;
    if (heardAt == null && s.heardSpeech) heardAt = t;
    if (s.end) return { at: t, end: s.end, state: s, heardAt };
  }
  return { at: null, end: null, state: d.state, heardAt };
}
const near = (a, b, tol = BLOCK + 1e-9) => Math.abs(a - b) <= tol;

test("speak 2 s, pause 0.6 s, speak 1 s, then silence: ends 2 s after the last word", () => {
  const levels = [...room(0.6), ...speech(2), ...room(0.6), ...speech(1), ...room(5)];
  const lastWord = secs(0.6, 2, 0.6, 1);
  const r = run(levels);
  assert.equal(r.end, "silence");
  assert.ok(near(r.at, lastWord + SILENCE), `ended at ${r.at.toFixed(2)} s, last word ${lastWord.toFixed(2)} s`);
});

test("a pause shorter than the silence time never ends the turn", () => {
  for (const pause of [0.4, 0.8, 1.2, 1.8]) {
    const r = run([...room(0.6), ...speech(3.5), ...room(pause), ...speech(1.5), ...room(0.5)]);
    assert.equal(r.end, null, `pause ${pause} s ended the turn`);
  }
});

test("a thinking pause right after the first words (spoken < 3 s) gets 3 s, later pauses 2 s", () => {
  // 1.5 s of speech, a 2.6 s pause: not the end yet
  let r = run([...room(0.6), ...speech(1.5), ...room(2.6), ...speech(2), ...room(0.5)]);
  assert.equal(r.end, null);
  // 1.5 s of speech then quiet: ends 3 s after it
  r = run([...room(0.6), ...speech(1.5), ...room(5)]);
  assert.equal(r.end, "silence");
  assert.ok(near(r.at, secs(0.6, 1.5) + EARLY), `ended at ${r.at}`);
  // after 3.5 s of speech a 2.6 s pause is the end
  r = run([...room(0.6), ...speech(3.5), ...room(2.6), ...speech(2), ...room(0.5)]);
  assert.equal(r.end, "silence");
  assert.ok(near(r.at, secs(0.6, 3.5) + SILENCE), `ended at ${r.at}`);
});

test("the silence times are configurable", () => {
  const levels = [...room(0.6), ...speech(1.5), ...room(5)];
  const end = secs(0.6, 1.5);
  for (const silenceSeconds of [1, 2.5]) {
    const r = run(levels, { silenceSeconds, earlySilenceSeconds: silenceSeconds });
    assert.equal(r.end, "silence");
    assert.ok(near(r.at, end + silenceSeconds), `${silenceSeconds}: ended at ${r.at}`);
  }
  const r = run(levels, { earlySpeechSeconds: 1 });
  assert.ok(near(r.at, end + SILENCE), `earlySpeechSeconds 1: ended at ${r.at}`);
});

test("no end before any speech; 8 s of nothing = no-speech", () => {
  const r = run(room(12));
  assert.equal(r.end, "no-speech");
  assert.ok(near(r.at, 8), `ended at ${r.at}`);
  assert.equal(r.state.heardSpeech, false);
});

test("speech after a long wait (but within 8 s) still counts, then ends by silence", () => {
  const r = run([...room(6), ...speech(1.5), ...room(4)]);
  assert.equal(r.end, "silence");
});

test("quiet speaker (0.0015-0.003 in a 0.0003 room) starts and ends the turn", () => {
  const levels = [...room(0.6), ...speech(2, 0.0015, 0.003), ...room(0.6), ...speech(1, 0.0015, 0.003), ...room(4)];
  const r = run(levels);
  assert.equal(r.end, "silence");
  assert.equal(r.state.heardSpeech, true);
  assert.ok(near(r.at, secs(0.6, 2, 0.6, 1) + SILENCE), `ended at ${r.at}`);
});

test("a quiet voice that dips below the start level is not cut mid-answer (hysteresis)", () => {
  // peaks 0.0025, most blocks under 0.0008 (the start floor), room 0.0001
  const quiet = (s) => blocks(s, (i) => [0.0025, 0.0007, 0.0012, 0.0004, 0.0006, 0.0009][i % 6]);
  const answer = [...room(0.6, 0.0001), ...quiet(6), ...room(1.2, 0.0001), ...quiet(3)];
  const r = run([...answer, ...room(5, 0.0001)]);
  assert.equal(r.end, "silence");
  // the last block of 0.0009 or more (the softest ones at the very end are below a quarter of
  // the loudest block) + 2 s, and never before
  const lastWord = (answer.findLastIndex((v) => v >= 0.0009) + 1) * BLOCK;
  assert.ok(r.at >= lastWord + SILENCE - 1e-9 && r.at <= secs(0.6, 6, 1.2, 3) + SILENCE + BLOCK, `ended at ${r.at}, last word ${lastWord}`);
});

test("one noise block over the continue level after the answer does not hold the turn open", () => {
  const spikes = blocks(5, (i) => (i % 6 === 3 ? ROOM * 2.4 : ROOM));
  const r = run([...room(0.6), ...speech(3.5, 0.0015, 0.003), ...spikes]);
  assert.equal(r.end, "silence");
  assert.ok(near(r.at, secs(0.6, 3.5) + SILENCE), `ended at ${r.at}`);
});

test("a cough or click (1-2 loud blocks) does not start the turn", () => {
  const cough = [0.08, 0.05];
  const r = run([...room(1), ...cough, ...room(2), 0.1, ...room(2), ...cough, ...room(4)]);
  assert.equal(r.end, "no-speech");
  assert.equal(r.state.heardSpeech, false);
});

// RMS of a block of BLOCK seconds that a tone of `rms` fills for `secs` of it (room noise aside).
const partial = (rms, s) => rms * Math.sqrt(s / BLOCK);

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
  const r = run([...room(1), ...yes, ...room(4)]);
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

test("talking as the mic goes live: the room is found later and the start is set back to t=0", () => {
  // The first blocks are all speech, so the first room guess is a dip between syllables
  // (0.012): nothing is 2.5x over it. The pause after the answer shows the real room, and the
  // answer counts from its first block (not no-speech after 8 s, no late end).
  for (const len of [1.5, 2, 2.5]) {
    const r = run([...speech(len), ...room(8)]);
    assert.equal(r.end, "silence", `${len} s`);
    assert.equal(r.state.speechStart, 0, `${len} s: start ${r.state.speechStart}`);
    assert.ok(near(r.at, secs(len) + EARLY), `${len} s: ended at ${r.at}`);
  }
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
  const r = run([...blocks(0.3, 0), ...room(0.6), ...speech(1.5), ...room(4)]);
  assert.equal(r.end, "silence");
  assert.ok(r.state.room > 0);
});

test("hold gives more silence for this turn (also before the first word)", () => {
  // after speech: a 3 s pause does not end the turn once hold() was pressed
  const levels = [...room(0.6), ...speech(1.5), ...room(3), ...speech(1), ...room(9)];
  const holdAt = secs(0.6, 1.5) + 2 * BLOCK;
  let held = false;
  const r = run(levels, {}, (d, t) => {
    if (!held && t >= holdAt) {
      held = true;
      assert.equal(d.hold().silenceLimit, EARLY + 5);
    }
  });
  assert.equal(r.end, "silence");
  // 5.5 s from the first word to the last: 2 s + 5 s
  assert.ok(near(r.at, secs(0.6, 1.5, 3, 1) + SILENCE + 5), `ended at ${r.at}`);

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
  assert.ok(near(end, 13), `no-speech at ${end}`);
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
  assert.ok(near(r.at, 55));
});

test("pause phase is shown only after 0.8 s of quiet, speaking again after it", () => {
  const d = new TurnDetector();
  for (const v of [...room(0.6), ...speech(1)]) d.push(v, BLOCK);
  assert.equal(d.state.phase, "speaking");
  for (const v of room(0.6)) d.push(v, BLOCK);
  assert.equal(d.state.phase, "speaking", "a 0.6 s gap in fluent speech is not shown as pause");
  for (const v of room(0.4)) d.push(v, BLOCK);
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

// --- Real recordings ---------------------------------------------------------------------
// scripts/fixtures/real-envelopes.json: the ~85 ms block RMS (1365 samples at 16 kHz) of 5 real
// answers of a learner, divided by the loudest block (n: 0-1). Each one is played at a normal
// level and at quiet levels in a quiet room, with 1 s of room first and with the speech from
// the first block, at 4 block alignments.
const REAL = JSON.parse(readFileSync(new URL("./fixtures/real-envelopes.json", import.meta.url), "utf8"));
const LEVELS = [
  [0.01, 0.0003],
  [0.0025, 0.0003],
  [0.0025, 0.0001],
  [0.0015, 0.0003],
  [0.0015, 0.0002],
  [0.0015, 0.0001],
];

function realCases() {
  let seed = 7;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const out = [];
  for (const { id, n: env } of REAL) {
    for (const [peak, roomLevel] of LEVELS) {
      for (const lead of [1, 0]) {
        for (const shift of [0, 0.25, 0.5, 0.75]) {
          // the same audio cut into blocks `shift` of a block later
          let n = env.map((v, i) => Math.sqrt((1 - shift) * v * v + shift * (env[i + 1] ?? 0) ** 2));
          if (!lead) n = n.slice(n.findIndex((v) => v >= 0.05));
          n = [...blocks(lead, 0), ...n, ...blocks(7, 0)];
          const levels = n.map((v) => Math.hypot(v * peak, roomLevel * (0.7 + 0.6 * rand())));
          // A word: at least 30% of the loudest block and 2x the room (less is lost in the room).
          const word = (v) => v >= 0.3 && v * peak >= 2 * roomLevel;
          const first = n.findIndex(word) * BLOCK;
          const last = (n.findLastIndex(word) + 1) * BLOCK;
          const lastSound = (n.findLastIndex((v) => v >= 0.1) + 1) * BLOCK;
          out.push({ name: `${id} ${peak}/${roomLevel} lead ${lead} shift ${shift}`, levels, lead, first, last, lastSound });
        }
      }
    }
  }
  return out;
}

test("real answers: the turn starts at the first word and ends only after the last word + the silence time", () => {
  const cases = realCases();
  assert.equal(cases.length, REAL.length * LEVELS.length * 2 * 4);
  for (const c of cases) {
    const r = run(c.levels);
    assert.equal(r.end, "silence", `${c.name}: ${r.end}`);
    assert.ok(Math.abs(r.state.speechStart - c.first) <= 0.5, `${c.name}: speech start ${r.state.speechStart.toFixed(2)}, first word ${c.first.toFixed(2)}`);
    if (c.lead) {
      // with a quiet room first, it is heard (real time) within ~0.5 s of the first word
      assert.ok(r.heardAt - c.first <= 0.5 + BLOCK, `${c.name}: heard at ${r.heardAt.toFixed(2)}, first word ${c.first.toFixed(2)}`);
    } else {
      // talking as the mic goes live: heard at the latest at the first pause (the room is
      // known then); the start is set back to the first word (checked above)
      assert.ok(r.heardAt - c.first <= 2.5, `${c.name}: heard at ${r.heardAt.toFixed(2)}`);
    }
    assert.ok(r.at >= c.last + SILENCE - 1e-9, `${c.name}: ended at ${r.at.toFixed(2)}, mid-answer (last word ${c.last.toFixed(2)})`);
    assert.ok(r.at <= c.lastSound + EARLY + 2 * BLOCK, `${c.name}: ended at ${r.at.toFixed(2)}, last sound ${c.lastSound.toFixed(2)}`);
  }
});

test("real answers: room noise alone at the same levels is never a turn", () => {
  let seed = 11;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (const [, roomLevel] of LEVELS) {
    const r = run(blocks(9, () => roomLevel * (0.7 + 0.6 * rand())));
    assert.equal(r.end, "no-speech", `room ${roomLevel}`);
  }
});

test("noise that rises in the turn (a fan turns on) does not hold the turn open to 55 s", () => {
  // 1 s room, 4 s of soft speech (loudest 0.012), then a fan at 0.004 for 20 s.
  const levels = [...room(1), ...speech(4, 0.005, 0.012), ...room(20, 0.004)]; // fan over 25 % of the loudest block
  const r = run(levels);
  assert.equal(r.end, "silence");
  assert.ok(r.at < secs(1, 4) + 6, `ended at ${r.at?.toFixed(2)} s, answer ended at ${secs(1, 4).toFixed(2)} s`);
});

test("a first block that is partly digital silence, in a noisy room, does not start a turn", () => {
  // The mic fades in: the first block is near zero, then a 0.002 room and a silent learner.
  const levels = [0.00002, ...room(10, 0.002)];
  const r = run(levels);
  assert.equal(r.end, "no-speech");
  assert.ok(r.at < 8.5, `no-speech at ${r.at?.toFixed(2)} s (expected ~8 s, not 55 s)`);
});

test("long fluent soft speech (20 s, no pauses) is not cut mid-answer by a creeping room", () => {
  // Found by review: real speech with its pauses removed (envelopes from #3 on), at the quietest
  // supported level (peak 0.0015 in a 0.0003 room with random jitter). A room that crept up with
  // the learner's own soft speech ended this turn at 15.45 s while they were still talking.
  let seed = 14;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const order = [...REAL.slice(2), ...REAL.slice(0, 2)];
  const body = [];
  for (let k = 0; body.length < Math.round(20 / BLOCK); k++) {
    const env = order[k % order.length].n;
    const a = env.findIndex((v) => v >= 0.1);
    const b = env.findLastIndex((v) => v >= 0.1);
    body.push(...env.slice(a, b + 1).filter((v) => v >= 0.1));
  }
  body.length = Math.round(20 / BLOCK);
  const lead = Math.round(1 / BLOCK);
  const n = [...new Array(lead).fill(0), ...body, ...new Array(Math.round(10 / BLOCK)).fill(0)];
  const levels = n.map((v) => Math.hypot(v * 0.0015, 0.0003 * (0.7 + 0.6 * rand())));
  const speechEnd = (lead + body.length) * BLOCK;
  const r = run(levels);
  assert.equal(r.end, "silence");
  assert.ok(r.at >= speechEnd + SILENCE - BLOCK, `ended at ${r.at?.toFixed(2)} s, speech until ${speechEnd.toFixed(2)} s`);
});

test("a fan that switches on at the end of the answer (noise entering the room in steps) does not hold the turn", () => {
  // Found by review: with +-30 % jitter the fan's noise entered the room estimate in two steps;
  // measuring the jump from the current room left the room stuck under the noise (max at 55 s).
  let seed = 5;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const env = REAL[0].n;
  const last = env.findLastIndex((v) => v >= 0.1);
  const lead = Math.round(1 / BLOCK);
  const n = [...new Array(lead).fill(0), ...env.slice(0, last + 1)];
  const quiet = n.map((v) => Math.hypot(v * 0.01, 0.0003 * (0.7 + 0.6 * rand())));
  const fan = Array.from({ length: Math.round(40 / BLOCK) }, () => 0.003 * (0.7 + 0.6 * rand()));
  const r = run([...quiet, ...fan]);
  assert.equal(r.end, "silence", `ended as ${r.end} at ${r.at?.toFixed(2)} s`);
  assert.ok(r.at < n.length * BLOCK + 25, `ended at ${r.at?.toFixed(2)} s`);
});

test("a mic that fades in does not lock the room floor low (long soft answer not cut)", () => {
  // Found by review: the first 4 live blocks fading in (0.02/0.05/0.2/0.5) set the lowest room
  // since the start; every later rise then counted as a jump and the room crept with speech.
  let seed = 14;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const order = [...REAL.slice(2), ...REAL.slice(0, 2)];
  const body = [];
  for (let k = 0; body.length < Math.round(20 / BLOCK); k++) {
    const env = order[k % order.length].n;
    body.push(...env.filter((v) => v >= 0.1));
  }
  body.length = Math.round(20 / BLOCK);
  const n = [...body, ...new Array(Math.round(10 / BLOCK)).fill(0)];
  const fade = [0.02, 0.05, 0.2, 0.5];
  const levels = n.map((v, i) => Math.hypot(v * 0.0015, 0.0003 * (0.7 + 0.6 * rand())) * (fade[i] ?? 1));
  const speechEnd = body.length * BLOCK;
  const r = run(levels);
  assert.equal(r.end, "silence");
  assert.ok(r.at >= speechEnd + SILENCE - BLOCK, `ended at ${r.at?.toFixed(2)} s, speech until ${speechEnd.toFixed(2)} s`);
});

test("a mic that fades in before a soft answer does not hold the turn open to 55 s", () => {
  // Found by review: the room set before the start took the faded blocks (~0.05x the real room);
  // after the start it could not rise, so with a soft voice (loudest ~3x the room) the room noise
  // after the answer counted as speech and the turn ran to 55 s.
  let seed = 3;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const env = REAL[0].n;
  const lead = Math.round(1 / BLOCK);
  const n = [...new Array(lead).fill(0), ...env, ...new Array(Math.round(15 / BLOCK)).fill(0)];
  const fade = [0.02, 0.05, 0.2, 0.5];
  const levels = n.map((v, i) => Math.hypot(v * 0.0009, 0.0003 * (0.7 + 0.6 * rand())) * (fade[i] ?? 1));
  const speechEnd = (lead + env.findLastIndex((v) => v >= 0.1) + 1) * BLOCK;
  const r = run(levels);
  assert.equal(r.end, "silence", `ended as ${r.end} at ${r.at?.toFixed(2)} s`);
  assert.ok(r.at < speechEnd + 6, `ended at ${r.at?.toFixed(2)} s, speech until ${speechEnd.toFixed(2)} s`);
});
