// Thought groups and the chunk-by-chunk player (lib/chunking.ts, lib/chunk-player.ts).
// Run: npm run test:chunking
import { test } from "node:test";
import assert from "node:assert/strict";
import { repeatGapMs, thoughtGroups } from "../lib/chunking.ts";
import { playChunks } from "../lib/chunk-player.ts";

const groups = (s) => thoughtGroups(s).join(" / ");

test("breaks at commas, before a new clause and before a phrase in a long group", () => {
  assert.equal(groups("I usually go to work by bus because it's cheaper than driving."), "I usually go to work by bus / because it's cheaper than driving.");
  assert.equal(groups("To be honest, I don't really like cooking, but my mum and dad love it."), "To be honest, / I don't really like cooking, / but my mum and dad love it.");
  assert.equal(groups("If I had more time, I would learn to play the piano."), "If I had more time, / I would learn to play the piano.");
  assert.equal(groups("I've been working as a software engineer for about five years and I really enjoy it."), "I've been working as a software engineer / for about five years / and I really enjoy it.");
  assert.equal(
    groups("When I was a child, I used to spend most of my free time playing football in the park near my house."),
    "When I was a child, / I used to spend most of my free time / playing football in the park / near my house.",
  );
});

test("never splits a fixed phrase or a noun from its article", () => {
  assert.equal(groups("Salt and pepper."), "Salt and pepper.");
  assert.equal(groups("Well, it depends on the weather."), "Well, / it depends on the weather.");
  assert.equal(groups("I'd like a cup of tea with milk, please."), "I'd like a cup of tea / with milk, / please.");
  assert.equal(groups("So that's why I prefer living in the countryside rather than in a big city."), "So that's why I prefer living / in the countryside rather than in a big city.");
  assert.equal(groups("Although it was raining heavily, we decided to go for a walk along the river."), "Although it was raining heavily, / we decided to go / for a walk along the river.");
  for (const s of ["Yes.", "Good morning.", ""]) assert.equal(groups(s), s);
});

test("any text: groups join back to the text, none is empty, none ends on a word that needs the next one", () => {
  const texts = [
    "My hometown is famous for its beautiful beaches and delicious seafood.",
    "I have two or three close friends who live in the same neighbourhood as me.",
    "  lots   of\n spaces  here and there  ",
    "Honestly I think the most important thing for me is to have enough time to relax with my family at the weekend because during the week I am always very busy at work and I rarely see them",
  ];
  const needsNext = new Set(["a", "an", "the", "my", "of", "to", "very", "than"]);
  for (const s of texts) {
    const g = thoughtGroups(s);
    assert.equal(g.join(" "), s.trim().split(/\s+/).join(" "));
    for (let i = 0; i < g.length; i++) {
      assert.ok(g[i].length > 0);
      const last = g[i].split(" ").pop().toLowerCase();
      if (i < g.length - 1) assert.ok(!needsNext.has(last), `"${g[i]}" ends on "${last}"`);
    }
    assert.ok(g.every((x) => x.split(" ").length <= 12), `a group is too long: ${g.join(" | ")}`);
  }
});

test("repeat gap grows with the group", () => {
  assert.ok(repeatGapMs("by bus") < repeatGapMs("because it's cheaper than driving"));
  assert.ok(repeatGapMs("go") >= 1000);
});

const tick = () => new Promise((r) => setTimeout(r, 0));
function fakeDeps(log) {
  return {
    speak: async (t) => {
      log.push(`say:${t}`);
      await tick();
    },
    wait: async (ms) => {
      log.push(`wait:${ms > 0}`);
      await tick();
    },
    gapMs: () => 5,
    onStep: (s) => log.push(s ? `${s.phase}:${s.index}` : "end"),
  };
}

test("player: each group, a pause to repeat, then the whole text; end reported once", async () => {
  const log = [];
  playChunks(["I go to work", "by bus."], fakeDeps(log));
  for (let i = 0; i < 20; i++) await tick();
  assert.deepEqual(log, [
    "listen:0", "say:I go to work", "repeat:0", "wait:true",
    "listen:1", "say:by bus.", "repeat:1", "wait:true",
    "whole:-1", "say:I go to work by bus.", "end",
  ]);
});

test("player: stop ends at once and nothing more is spoken", async () => {
  const log = [];
  const stop = playChunks(["one two", "three four", "five six"], fakeDeps(log));
  await tick();
  stop();
  stop();
  for (let i = 0; i < 20; i++) await tick();
  assert.equal(log.filter((l) => l === "end").length, 1);
  assert.ok(!log.some((l) => l.startsWith("say:three")), log.join(","));
});

test("player: a speech error ends the run", async () => {
  const log = [];
  const deps = { ...fakeDeps(log), speak: async () => { throw new Error("no voice"); } };
  playChunks(["a b", "c d"], deps);
  for (let i = 0; i < 10; i++) await tick();
  assert.deepEqual(log, ["listen:0", "end"]);
});
