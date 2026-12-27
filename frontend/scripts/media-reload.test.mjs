// Reloading stored audio after the access cookie expired (lib/media-reload.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createMediaReload } from "../lib/media-reload.ts";

function fakeAudio(src, at = 0) {
  const el = {
    src, currentTime: at, loads: 0, listeners: [],
    load() { this.loads++; },
    addEventListener(type, fn) { this.listeners.push([type, fn]); },
    fire(type) { for (const [t, fn] of this.listeners) if (t === type) fn(); },
  };
  return el;
}

test("a failed load renews the session once and loads again at the same position", async () => {
  let renews = 0;
  const reload = createMediaReload(async () => { renews++; return true; });
  const el = fakeAudio("/uploads/a.wav", 42);
  assert.equal(await reload(el), true);
  assert.equal(renews, 1);
  assert.equal(el.loads, 1);
  el.currentTime = 0; // load() resets the position
  el.fire("loadedmetadata");
  assert.equal(el.currentTime, 42);
});

test("a source that still fails after the renew is not retried (no loop)", async () => {
  let renews = 0;
  const reload = createMediaReload(async () => { renews++; return true; });
  const el = fakeAudio("/uploads/a.wav");
  assert.equal(await reload(el), true);
  // No loadedmetadata: the reload failed too (deleted file, not the owner) -> real error.
  assert.equal(await reload(el), false);
  assert.equal(renews, 1);
  assert.equal(el.loads, 1);
});

test("after a load that worked, a later expiry (long lesson page) renews again", async () => {
  let renews = 0;
  const reload = createMediaReload(async () => { renews++; return true; });
  const el = fakeAudio("/uploads/a.wav", 5);
  assert.equal(await reload(el), true);
  el.fire("loadedmetadata");
  assert.equal(await reload(el), true);
  assert.equal(renews, 2);
  assert.equal(el.loads, 2);
});

test("a new source gets its own retry", async () => {
  const reload = createMediaReload(async () => true);
  const el = fakeAudio("/uploads/a.wav");
  assert.equal(await reload(el), true);
  el.src = "/uploads/b.wav";
  assert.equal(await reload(el), true);
});

test("no reload when the session cannot be renewed (signed out)", async () => {
  const reload = createMediaReload(async () => false);
  const el = fakeAudio("/uploads/a.wav");
  assert.equal(await reload(el), false);
  assert.equal(el.loads, 0);
});

test("an element without a source is left alone", async () => {
  let renews = 0;
  const reload = createMediaReload(async () => { renews++; return true; });
  assert.equal(await reload(fakeAudio("")), false);
  assert.equal(renews, 0);
});
