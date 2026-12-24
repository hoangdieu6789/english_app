// Minimal-pair data and drill helpers (lib/minimal-pairs.ts). Run: npm run test:pairs
import { test } from "node:test";
import assert from "node:assert/strict";
import { AZURE_PHONEMES, CONTRASTS, listenRounds, orderByWeakness, sayItems, targetSoundScore } from "../lib/minimal-pairs.ts";

// A fixed random source, so the drill tests do not depend on luck.
function seeded(seed) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

test("at least 14 contrasts, ids unique", () => {
  assert.ok(CONTRASTS.length >= 14, `only ${CONTRASTS.length} contrasts`);
  const ids = CONTRASTS.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("every contrast has 6-10 pairs, no word twice, two different words per pair", () => {
  for (const c of CONTRASTS) {
    assert.ok(c.pairs.length >= 6 && c.pairs.length <= 10, `${c.id}: ${c.pairs.length} pairs`);
    const words = c.pairs.flat().map((w) => w.toLowerCase());
    assert.equal(new Set(words).size, words.length, `${c.id}: a word is used twice`);
    for (const [a, b] of c.pairs) {
      assert.notEqual(a.toLowerCase(), b.toLowerCase());
      // The word endpoint takes one word (no spaces, at most 40 characters).
      for (const w of [a, b]) assert.match(w, /^[A-Za-z]{1,40}$/, `${c.id}: "${w}"`);
    }
  }
});

test("phoneme names are in the Azure en-US set, the two sounds differ, tips in both languages", () => {
  const known = new Set(AZURE_PHONEMES);
  for (const c of CONTRASTS) {
    assert.ok(known.has(c.a.phoneme), `${c.id}: ${c.a.phoneme}`);
    assert.ok(known.has(c.b.phoneme), `${c.id}: ${c.b.phoneme}`);
    assert.notEqual(c.a.ipa, c.b.ipa);
    assert.ok(c.tip.vi.trim() && c.tip.en.trim(), `${c.id}: tip`);
    assert.ok(c.position === "start" || c.position === "end");
  }
});

test("orders by the weakest phoneme, contrasts without data keep the default order", () => {
  const plain = orderByWeakness(CONTRASTS, []).map((x) => x.contrast.id);
  assert.deepEqual(plain, CONTRASTS.map((c) => c.id));
  assert.deepEqual(orderByWeakness(CONTRASTS, undefined).map((x) => x.contrast.id), plain);

  const hard = [
    { phoneme: "z", score: 40 },
    { phoneme: "TH", score: 55 }, // case does not matter
    { phoneme: "xx", score: 1 }, // unknown phonemes are ignored
  ];
  const ordered = orderByWeakness(CONTRASTS, hard);
  assert.equal(ordered[0].contrast.id, "s-z-end");
  assert.equal(ordered[0].weakest, 40);
  assert.deepEqual(ordered.slice(1, 3).map((x) => x.contrast.id), ["th-s", "th-t"]);
  assert.equal(ordered[3].weakest, null);
  assert.equal(ordered.length, CONTRASTS.length);
});

test("listen rounds: n rounds, each from the contrast, every pair before a repeat", () => {
  const c = CONTRASTS[0];
  const rounds = listenRounds(c, 10, seeded(7));
  assert.equal(rounds.length, 10);
  for (const r of rounds) {
    assert.ok(c.pairs.includes(r.pair));
    assert.ok(r.answer === 0 || r.answer === 1);
  }
  const first = rounds.slice(0, c.pairs.length).map((r) => r.pair.join("/"));
  assert.equal(new Set(first).size, c.pairs.length);
  // Both answers show up over many rounds.
  const answers = new Set(listenRounds(c, 40, seeded(3)).map((r) => r.answer));
  assert.equal(answers.size, 2);
});

test("say items: every word once with its side", () => {
  const c = CONTRASTS[1];
  const items = sayItems(c, seeded(1));
  assert.equal(items.length, c.pairs.length * 2);
  for (const it of items) assert.equal(c.pairs.find((p) => p.includes(it.word))[it.side], it.word);
});

test("target sound score picks the first or last match, null without one", () => {
  const kick = [{ phoneme: "k", score: 90 }, { phoneme: "ih", score: 80 }, { phoneme: "k", score: 30 }];
  assert.equal(targetSoundScore(kick, "k", "end"), 30);
  assert.equal(targetSoundScore(kick, "k", "start"), 90);
  assert.equal(targetSoundScore([{ phoneme: "TH", score: 12 }], "th", "start"), 12);
  assert.equal(targetSoundScore(kick, "th", "start"), null);
  assert.equal(targetSoundScore([], "th", "start"), null);
});
