// Sample voice choice (lib/sample-voice.ts). Run: npm run test:sample-voice
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEFAULT_SAMPLE_VOICE, SAMPLE_VOICES, nextVoiceIndex, previewText, sampleVoiceOf, ttsVoiceParam } from "../lib/sample-voice.ts";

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
