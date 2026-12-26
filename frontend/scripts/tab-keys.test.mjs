// Tab row key handling (lib/tab-keys.ts, used by lib/use-tabs.ts).
// Run: node --experimental-strip-types --test scripts/tab-keys.test.mjs (or npm run test:tabs)
import { test } from "node:test";
import assert from "node:assert/strict";
import { nextTabIndex, tabStopIndex } from "../lib/tab-keys.ts";

test("Right / Left move one tab and wrap around", () => {
  assert.equal(nextTabIndex("ArrowRight", 0, 4), 1);
  assert.equal(nextTabIndex("ArrowRight", 3, 4), 0);
  assert.equal(nextTabIndex("ArrowLeft", 2, 4), 1);
  assert.equal(nextTabIndex("ArrowLeft", 0, 4), 3);
});

test("Home / End go to the first / last tab", () => {
  assert.equal(nextTabIndex("Home", 2, 4), 0);
  assert.equal(nextTabIndex("End", 1, 4), 3);
  assert.equal(nextTabIndex("Home", 0, 4), 0);
});

test("other keys are not handled (Up / Down still scroll, Enter / Space click)", () => {
  for (const k of ["ArrowUp", "ArrowDown", "Enter", " ", "Tab", "a"]) assert.equal(nextTabIndex(k, 1, 4), null);
});

test("disabled tabs are skipped", () => {
  const off = (i) => i === 1 || i === 2;
  assert.equal(nextTabIndex("ArrowRight", 0, 4, off), 3);
  assert.equal(nextTabIndex("ArrowLeft", 3, 4, off), 0);
  assert.equal(nextTabIndex("Home", 3, 4, (i) => i === 0), 1);
  assert.equal(nextTabIndex("End", 0, 4, (i) => i === 3), 2);
});

test("nothing to move to: null", () => {
  assert.equal(nextTabIndex("ArrowRight", 0, 1), null);
  assert.equal(nextTabIndex("ArrowRight", 0, 3, (i) => i !== 0), null);
  assert.equal(nextTabIndex("Home", 0, 3, () => true), null);
  assert.equal(nextTabIndex("ArrowRight", 0, 0), null);
});

test("two tabs: Right and Left both go to the other one", () => {
  assert.equal(nextTabIndex("ArrowRight", 0, 2), 1);
  assert.equal(nextTabIndex("ArrowLeft", 0, 2), 1);
  assert.equal(nextTabIndex("ArrowRight", 1, 2), 0);
});

test("the Tab stop is the selected tab, else the first enabled one", () => {
  assert.equal(tabStopIndex(2, 4), 2);
  assert.equal(tabStopIndex(-1, 4), 0);
  assert.equal(tabStopIndex(0, 4, (i) => i === 0), 1);
  assert.equal(tabStopIndex(-1, 3, (i) => i < 2), 2);
  // All disabled (Practice while recording): stays on the selected tab.
  assert.equal(tabStopIndex(1, 3, () => true), 1);
});
