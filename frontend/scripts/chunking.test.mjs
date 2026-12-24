// Thought groups and the chunk-by-chunk player (lib/chunking.ts, lib/chunk-player.ts).
// Run: npm run test:chunking
import { test } from "node:test";
import assert from "node:assert/strict";
import { repeatGapMs, thoughtGroups } from "../lib/chunking.ts";
import { claimSpeech, interruptSpeech, playChunks, releaseSpeech } from "../lib/chunk-player.ts";
import { canSavePhrase, sentenceWith } from "../lib/save-phrase.ts";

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

test("abbreviations do not end a group; a preposition stays with its noun", () => {
  assert.equal(groups("I met Mr. Smith yesterday at 7 p.m. in the park."), "I met Mr. Smith yesterday / at 7 p.m. in the park.");
  assert.ok(!thoughtGroups("I like reading, e.g. novels and poems.").includes("e.g."));
  assert.ok(!thoughtGroups("We went to the U.S. last summer with my family.").some((g) => g.endsWith("U.S.")));
  const byAuthor = thoughtGroups("The book that I read last year was written by a famous author from Japan.");
  assert.ok(!byAuthor.some((g) => / by$/.test(g)), byAuthor.join(" | "));
  const allTime = thoughtGroups("People should spend more time with their families instead of working all the time.");
  assert.ok(!allTime.some((g) => / all$/.test(g)), allTime.join(" | "));
});

test("a sentence that ends with an abbreviation or initials still ends its group", () => {
  assert.equal(groups("I visited the U.S. It was amazing."), "I visited the U.S. / It was amazing.");
  assert.equal(groups("We had dinner at 7 p.m. Then we went home."), "We had dinner at 7 p.m. / Then we went home.");
  assert.ok(!thoughtGroups("I talked to Dr. Brown about it.").some((g) => g.endsWith("Dr.")));
  assert.ok(!thoughtGroups("Last week my sister and I went to see Dr. Manning at the clinic.").some((g) => g.endsWith("Dr.")));
});

test("save button only for phrases the backend notebook accepts", () => {
  // Go trims anything but letters/digits at the ends first, so "½ an hour" -> "an hour", "what?!" -> "what".
  for (const ok of ["to be honest", "I'm not a big fan of", "it depends on...", "  well-known  ", "I’d say", "in 2020", "½ an hour", "what?!"]) assert.ok(canSavePhrase(ok), ok);
  for (const no of ["", "2020", "1,000", "an hour ½ later", "sb/sth", "be keen on (doing)", "one two three four five six seven", "x".repeat(61)])
    assert.ok(!canSavePhrase(no), no);
});

test("a long run with no phrase start still breaks (hard limit)", () => {
  const g = thoughtGroups("Honestly one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen.");
  assert.ok(g.length >= 2 && g.every((x) => x.split(" ").length <= 12), g.join(" | "));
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

test("speech queue: a new owner stops the old one; Listen (interrupt) stops the owner; release only by the owner", async () => {
  const stopped = [];
  const a = () => stopped.push("a");
  const b = () => stopped.push("b");
  claimSpeech(a);
  claimSpeech(b); // player B starts: A must stop
  assert.deepEqual(stopped, ["a"]);
  releaseSpeech(a); // A no longer owns: no effect
  interruptSpeech(); // "Listen" button: B must stop
  assert.deepEqual(stopped, ["a", "b"]);
  interruptSpeech(); // nobody owns: nothing happens
  claimSpeech(a);
  releaseSpeech(a);
  interruptSpeech();
  assert.deepEqual(stopped, ["a", "b"]);

  // A real player stopped from outside speaks nothing more.
  const log = [];
  let stopPlayer;
  const owner = () => stopPlayer();
  stopPlayer = playChunks(["one two", "three four"], { ...fakeDeps(log), onStep: (s) => { log.push(s ? `${s.phase}:${s.index}` : "end"); if (!s) releaseSpeech(owner); } });
  claimSpeech(owner);
  await tick();
  interruptSpeech();
  for (let i = 0; i < 20; i++) await tick();
  assert.ok(!log.includes("say:three four"), log.join(","));
  assert.equal(log.filter((l) => l === "end").length, 1);
});

test("player: a speech error ends the run", async () => {
  const log = [];
  const deps = { ...fakeDeps(log), speak: async () => { throw new Error("no voice"); } };
  playChunks(["a b", "c d"], deps);
  for (let i = 0; i < 10; i++) await tick();
  assert.deepEqual(log, ["listen:0", "end"]);
});

test("sentenceWith: the sentence holding a saved phrase is its context", () => {
  const answer = "I live in Hanoi. To be honest, I’m not a big fan of crowded places! But it depends on the day.";
  assert.equal(sentenceWith(answer, "I'm not a big fan of"), "To be honest, I’m not a big fan of crowded places!");
  assert.equal(sentenceWith(answer, "it depends on..."), "But it depends on the day.");
  // an upgrade from the coach often ends with a comma or full stop
  assert.equal(sentenceWith(answer, "To be honest,"), "To be honest, I’m not a big fan of crowded places!");
  assert.equal(sentenceWith(answer, "in the countryside"), "");
  assert.equal(sentenceWith(answer, "..."), "");
});
