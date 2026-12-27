// Browser-voice pause after a failed Azure clip (lib/tts-pause.ts). Run: npm test (scripts/*.test.mjs)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTtsPause, errorStatus, ttsPauseMs, TTS_ERROR_PAUSE_MS, TTS_LIMIT_PAUSE_MS } from "../lib/tts-pause.ts";

test("the daily TTS limit (429) pauses longer than other failures", () => {
  assert.equal(ttsPauseMs(429), TTS_LIMIT_PAUSE_MS);
  assert.equal(ttsPauseMs(502), TTS_ERROR_PAUSE_MS);
  assert.equal(ttsPauseMs(undefined), TTS_ERROR_PAUSE_MS);
  assert.ok(TTS_LIMIT_PAUSE_MS > TTS_ERROR_PAUSE_MS);
});

test("errorStatus reads the status errorFrom attaches", () => {
  assert.equal(errorStatus(Object.assign(new Error("limit"), { status: 429 })), 429);
  assert.equal(errorStatus(new Error("network")), undefined);
  assert.equal(errorStatus(null), undefined);
  assert.equal(errorStatus(new DOMException("blocked", "NotAllowedError")), undefined);
});

test("no retry storm: while paused, the backend is not asked again", () => {
  let now = 1_000;
  const pause = createTtsPause(() => now);
  assert.equal(pause.isDown(), false);
  pause.mark(ttsPauseMs(429));
  now += 14 * 60_000;
  assert.equal(pause.isDown(), true);
  now += 60_001;
  assert.equal(pause.isDown(), false);
});

test("a short failure never shortens a longer pause", () => {
  let now = 0;
  const pause = createTtsPause(() => now);
  pause.mark(TTS_LIMIT_PAUSE_MS);
  now += 1_000;
  pause.mark(TTS_ERROR_PAUSE_MS); // a later 502 or a play error
  now += 5 * 60_000;
  assert.equal(pause.isDown(), true, "still in the 15-minute limit pause");
});
