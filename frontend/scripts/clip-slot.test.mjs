// One clip at a time (lib/clip-slot.ts), used by playTts and /pairs. Run: npm run test:audio
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClipSlot } from "../lib/clip-slot.ts";

function fakeClip(name) {
  return { name, paused: 0, pause() { this.paused++; } };
}

test("a new turn stops the playing clip at once", () => {
  const slot = createClipSlot();
  const first = slot.take();
  const a = fakeClip("a");
  assert.equal(first.attach(a), true);
  slot.take(); // a newer request, before its clip has loaded
  assert.equal(a.paused, 1);
  assert.equal(first.current(), false);
});

test("the newest request wins when an older one loads later", () => {
  const slot = createClipSlot();
  const slow = slot.take();
  const fast = slot.take();
  const b = fakeClip("b");
  assert.equal(fast.attach(b), true);
  // The slow clip loads after the newer one: it must not play, and the newer one keeps playing.
  const a = fakeClip("a");
  assert.equal(slow.current(), false);
  assert.equal(slow.attach(a), false);
  assert.equal(a.paused, 1);
  assert.equal(b.paused, 0);
  assert.equal(fast.current(), true);
});

test("stop ends the clip and every turn still loading", () => {
  const slot = createClipSlot();
  const turn = slot.take();
  const a = fakeClip("a");
  turn.attach(a);
  const loading = slot.take();
  slot.stop();
  assert.equal(loading.current(), false);
  const late = fakeClip("late");
  assert.equal(loading.attach(late), false);
  assert.equal(late.paused, 1);
  slot.stop(); // nothing playing: still safe
  assert.equal(a.paused, 1);
});

test("every stop and new turn runs onStop (the browser voice is cancelled too)", () => {
  let cancels = 0;
  const slot = createClipSlot(() => cancels++);
  slot.take();
  slot.take();
  slot.stop();
  assert.equal(cancels, 3);
});

test("keepOwner: the next clip of the same player stops the last clip but not the owner", () => {
  let stops = 0;
  const slot = createClipSlot(() => stops++);
  const t1 = slot.take({ keepOwner: true });
  const a = fakeClip("a");
  t1.attach(a);
  const t2 = slot.take({ keepOwner: true });
  assert.equal(a.paused, 1, "the previous clip stops");
  assert.equal(t1.current(), false);
  assert.equal(t2.current(), true);
  assert.equal(stops, 0, "onStop (which would stop the owning player) did not run");
  slot.take(); // someone else speaks: the owner must stop now
  assert.equal(stops, 1);
  assert.equal(t2.current(), false);
});
