// Voice choice and TTS text cutting (lib/voice-pick.ts). Run: npm run test:voice
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickEnglishVoice, splitForTts, voiceScore } from "../lib/voice-pick.ts";

const v = (name, lang = "en-US", extra = {}) => ({ name, lang, ...extra });

// The en-US voices a Mac reports in Chrome (measured), plus a few others.
const MAC = ["Samantha", "Albert", "Bad News", "Bahh", "Bubbles", "Eddy (English (United States))", "Fred", "Junior", "Zarvox", "Whisper"].map((n) => v(n));

test("on a Mac without extra voices: Samantha, never a novelty voice", () => {
  assert.equal(pickEnglishVoice(MAC).name, "Samantha");
  for (const n of ["Bubbles", "Zarvox", "Fred", "Albert", "Eddy (English (United States))", "Whisper"]) assert.equal(voiceScore(v(n)), -1, n);
});

test("neural / natural voices win: Edge, Chrome, Apple premium and enhanced", () => {
  assert.equal(pickEnglishVoice([...MAC, v("Microsoft Ava Online (Natural) - English (United States)")]).name, "Microsoft Ava Online (Natural) - English (United States)");
  assert.equal(pickEnglishVoice([...MAC, v("Google US English")]).name, "Google US English");
  assert.equal(pickEnglishVoice([...MAC, v("Ava (Premium)")]).name, "Ava (Premium)");
  assert.equal(pickEnglishVoice([...MAC, v("Zoe (Enhanced)")]).name, "Zoe (Enhanced)");
  // Natural beats Google beats enhanced.
  assert.equal(pickEnglishVoice([v("Zoe (Enhanced)"), v("Google US English"), v("Microsoft Jenny Online (Natural) - English (United States)")]).name, "Microsoft Jenny Online (Natural) - English (United States)");
});

test("US before UK before other English; no English voice -> null", () => {
  assert.equal(pickEnglishVoice([v("Google UK English Female", "en-GB"), v("Google US English", "en-US")]).name, "Google US English");
  assert.equal(pickEnglishVoice([v("Karen", "en-AU"), v("Daniel", "en-GB")]).name, "Daniel");
  assert.equal(pickEnglishVoice([v("Linh", "vi-VN"), v("Thomas", "fr-FR")]), null);
  assert.equal(pickEnglishVoice([]), null);
  assert.equal(pickEnglishVoice([v("Samantha", "en_US")]).name, "Samantha");
});

test("splitForTts: short text is one piece; long text is cut at sentence ends, all text kept", () => {
  assert.deepEqual(splitForTts("  Hello   there. "), ["Hello there."]);
  assert.deepEqual(splitForTts(""), []);
  const s = "This is a sentence that is about sixty characters long, more or less.";
  const long = Array(8).fill(s).join(" ");
  const parts = splitForTts(long, 300);
  assert.ok(parts.length >= 2);
  assert.ok(parts.every((p) => [...p].length <= 300), parts.map((p) => p.length).join(","));
  assert.equal(parts.join(" "), long);
  assert.ok(parts.every((p) => p.endsWith(".")), "cut at sentence ends");
});

test("splitForTts: one very long sentence is cut at commas or spaces; a huge word is cut hard", () => {
  const sentence = Array(40).fill("word,").join(" ") + " end";
  const parts = splitForTts(sentence, 50);
  assert.ok(parts.every((p) => [...p].length <= 50));
  assert.equal(parts.join(" "), sentence);
  const huge = "x".repeat(120);
  const hp = splitForTts(huge, 50);
  assert.ok(hp.every((p) => p.length <= 50));
  assert.equal(hp.join(""), huge, "no text is lost");
});
