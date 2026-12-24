// A failed recorder start must turn the mic off (lib/mic-stream.ts). Run: npm run test:audio
import { test } from "node:test";
import assert from "node:assert/strict";
import { setUpOrRelease, stopTracks } from "../lib/mic-stream.ts";

function fakeStream(n = 2) {
  const tracks = Array.from({ length: n }, () => ({ stopped: 0, stop() { this.stopped++; } }));
  return { tracks, getTracks: () => tracks };
}

test("setup works: the mic stays on and the value comes back", async () => {
  const s = fakeStream();
  let released = 0;
  const v = await setUpOrRelease(s, async () => 42, () => released++);
  assert.equal(v, 42);
  assert.equal(released, 0);
  assert.deepEqual(s.tracks.map((t) => t.stopped), [0, 0]);
});

test("setup throws (AudioContext, createMediaStreamSource): release runs, tracks stop, error passes on", async () => {
  const s = fakeStream();
  const order = [];
  s.tracks[0].stop = function () { order.push("track"); this.stopped++; };
  await assert.rejects(
    setUpOrRelease(s, () => { throw new Error("createMediaStreamSource failed"); }, () => order.push("release")),
    /createMediaStreamSource failed/,
  );
  assert.deepEqual(order, ["release", "track"]);
  assert.deepEqual(s.tracks.map((t) => t.stopped), [1, 1]);
});

test("tracks stop even when release itself throws", async () => {
  const s = fakeStream();
  await assert.rejects(
    setUpOrRelease(s, async () => { throw new Error("resume failed"); }, () => { throw new Error("close failed"); }),
    /resume failed/,
  );
  assert.deepEqual(s.tracks.map((t) => t.stopped), [1, 1]);
});

test("stopTracks skips a track that cannot stop, and a missing stream", () => {
  const s = fakeStream(2);
  s.tracks[0].stop = () => { throw new Error("gone"); };
  stopTracks(s);
  assert.equal(s.tracks[1].stopped, 1);
  stopTracks(null);
  stopTracks(undefined);
});
