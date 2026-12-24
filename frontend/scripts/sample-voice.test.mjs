// Sample voice choice (lib/sample-voice.ts). Run: npm run test:sample-voice
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULT_SAMPLE_VOICE,
  NO_VOICE_SAVE,
  SAMPLE_VOICES,
  chooseVoice,
  nextVoiceIndex,
  previewText,
  sampleVoiceOf,
  shownVoice,
  ttsVoiceParam,
  voiceSaveDone,
} from "../lib/sample-voice.ts";

const [AVA, ANDREW, SONIA, RYAN] = SAMPLE_VOICES.map((v) => v.id);

// Plays a list of events through the save queue; returns the PUTs sent and the shown voice.
function run(saved, events) {
  let s = NO_VOICE_SAVE;
  const puts = [];
  for (const e of events) {
    const r = e.pick ? chooseVoice(s, e.pick, saved) : voiceSaveDone(s, (saved = e.ok ? s.saving : saved));
    s = r.next;
    if (r.start) puts.push(r.start);
  }
  return { puts, s, shown: shownVoice(s, saved), saved };
}

test("voice save: quick picks while a save is in flight, the latest wins", () => {
  // Ava saved; ArrowRight twice fast (Andrew, Sonia) before the first PUT ends.
  let r = run(AVA, [{ pick: ANDREW }, { pick: SONIA }]);
  assert.deepEqual(r.puts, [ANDREW]); // one PUT at a time
  assert.equal(r.shown, SONIA); // the focused radio is the checked one
  r = run(AVA, [{ pick: ANDREW }, { pick: SONIA }, { ok: true }]);
  assert.deepEqual(r.puts, [ANDREW, SONIA]); // Sonia is sent after Andrew
  assert.equal(r.shown, SONIA);
  r = run(AVA, [{ pick: ANDREW }, { pick: SONIA }, { pick: RYAN }, { ok: true }, { ok: true }]);
  assert.deepEqual(r.puts, [ANDREW, RYAN]); // Sonia was replaced before it was sent
  assert.equal(r.saved, RYAN);
  assert.deepEqual(r.s, NO_VOICE_SAVE);
});

test("voice save: no PUT for the voice already saved or being saved", () => {
  assert.deepEqual(run(AVA, [{ pick: AVA }]).puts, []);
  // Andrew in flight, then back to Andrew: nothing waits.
  let r = run(AVA, [{ pick: ANDREW }, { pick: SONIA }, { pick: ANDREW }, { ok: true }]);
  assert.deepEqual(r.puts, [ANDREW]);
  assert.equal(r.shown, ANDREW);
  // Andrew in flight, back to Ava: Ava is sent after Andrew (the server has Andrew by then).
  r = run(AVA, [{ pick: ANDREW }, { pick: AVA }, { ok: true }, { ok: true }]);
  assert.deepEqual(r.puts, [ANDREW, AVA]);
  assert.equal(r.saved, AVA);
});

test("voice save: a failed save shows the saved voice again; a waiting voice is still sent", () => {
  let r = run(AVA, [{ pick: ANDREW }, { ok: false }]);
  assert.equal(r.shown, AVA);
  assert.deepEqual(r.s, NO_VOICE_SAVE);
  r = run(AVA, [{ pick: ANDREW }, { pick: SONIA }, { ok: false }, { ok: true }]);
  assert.deepEqual(r.puts, [ANDREW, SONIA]);
  assert.equal(r.saved, SONIA);
  // Andrew failed while Ava (the saved one) waited: nothing more to send.
  r = run(AVA, [{ pick: ANDREW }, { pick: AVA }, { ok: false }]);
  assert.deepEqual(r.puts, [ANDREW]);
  assert.equal(r.shown, AVA);
});

test("four voices, Ava (US, female) first and the default", () => {
  assert.deepEqual(
    SAMPLE_VOICES.map((v) => `${v.name} ${v.accent} ${v.gender}`),
    ["Ava us female", "Andrew us male", "Sonia uk female", "Ryan uk male"],
  );
  assert.equal(DEFAULT_SAMPLE_VOICE, "en-US-AvaMultilingualNeural");
});

test("the list matches the backend (service, migration CHECK)", () => {
  const go = readFileSync(new URL("../../backend/internal/service/sample_voice.go", import.meta.url), "utf8");
  const sql = readFileSync(new URL("../../backend/db/migrations/000020_sample_voice.up.sql", import.meta.url), "utf8");
  for (const v of SAMPLE_VOICES) {
    assert.ok(go.includes(`"${v.id}"`), `${v.id} in sample_voice.go`);
    assert.ok(sql.includes(`'${v.id}'`), `${v.id} in the migration`);
  }
  assert.equal((go.match(/"en-(US|GB)-\w+Neural"/g) ?? []).length, SAMPLE_VOICES.length);
});

test("sampleVoiceOf: the saved voice, else the default", () => {
  assert.equal(sampleVoiceOf("en-GB-RyanNeural"), "en-GB-RyanNeural");
  assert.equal(sampleVoiceOf("en-US-AndrewMultilingualNeural"), "en-US-AndrewMultilingualNeural");
  for (const bad of [undefined, null, "", "en-US-GuyNeural", "ryan", "en-gb-ryanneural"]) {
    assert.equal(sampleVoiceOf(bad), DEFAULT_SAMPLE_VOICE, String(bad));
  }
});

test("ttsVoiceParam: no ?voice= for the default, so old cached clips still match", () => {
  assert.equal(ttsVoiceParam(undefined), "");
  assert.equal(ttsVoiceParam(DEFAULT_SAMPLE_VOICE), "");
  assert.equal(ttsVoiceParam("unknown"), "");
  assert.equal(ttsVoiceParam("en-GB-SoniaNeural"), "en-GB-SoniaNeural");
});

test("previewText names the voice and fits one TTS piece", () => {
  for (const v of SAMPLE_VOICES) {
    assert.match(previewText(v), new RegExp(`I'm ${v.name}\\.`));
    assert.ok(previewText(v).length < 300);
  }
});

test("nextVoiceIndex: arrows wrap, Home/End jump, other keys do nothing", () => {
  assert.equal(nextVoiceIndex(0, "ArrowRight"), 1);
  assert.equal(nextVoiceIndex(3, "ArrowDown"), 0);
  assert.equal(nextVoiceIndex(0, "ArrowLeft"), 3);
  assert.equal(nextVoiceIndex(2, "ArrowUp"), 1);
  assert.equal(nextVoiceIndex(2, "Home"), 0);
  assert.equal(nextVoiceIndex(0, "End"), 3);
  assert.equal(nextVoiceIndex(1, "Enter"), null);
  assert.equal(nextVoiceIndex(1, "Tab"), null);
  assert.equal(nextVoiceIndex(0, "ArrowRight", 0), null);
});
