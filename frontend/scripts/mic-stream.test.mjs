// A failed recorder start must turn the mic off (lib/mic-stream.ts). Run: npm run test:audio
import { test } from "node:test";
import assert from "node:assert/strict";
import { setUpOrRelease, settleWithin, stopTracks } from "../lib/mic-stream.ts";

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

// AudioContext.resume() outside a click may never settle: the start must not wait for ever.
const never = () => new Promise(() => {});
const timeoutErr = () => new Error("audio did not start");

test("settleWithin: a promise that settles in time passes its value or error on", async () => {
  assert.equal(await settleWithin(Promise.resolve(7), 50, timeoutErr), 7);
  await assert.rejects(settleWithin(Promise.reject(new Error("resume failed")), 50, timeoutErr), /resume failed/);
});

test("settleWithin: a promise that never settles is cut off by the timeout", async () => {
  const t0 = Date.now();
  await assert.rejects(settleWithin(never(), 30, timeoutErr), /audio did not start/);
  assert.ok(Date.now() - t0 < 1000);
});

test("settleWithin: an abort ends the wait at once (and an aborted signal fails before waiting)", async () => {
  const ac = new AbortController();
  const p = settleWithin(never(), 10_000, timeoutErr, ac.signal);
  ac.abort();
  await assert.rejects(p, (e) => e.name === "AbortError");
  await assert.rejects(settleWithin(Promise.resolve(1), 50, timeoutErr, ac.signal), (e) => e.name === "AbortError");
});

test("a start whose resume never settles still turns the mic off (setUpOrRelease + settleWithin)", async () => {
  const s = fakeStream();
  let released = 0;
  await assert.rejects(
    setUpOrRelease(s, () => settleWithin(never(), 20, timeoutErr), () => released++),
    /audio did not start/,
  );
  assert.equal(released, 1);
  assert.deepEqual(s.tracks.map((t) => t.stopped), [1, 1]);
});
