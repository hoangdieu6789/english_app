// Minimal-pair data and drill helpers (lib/minimal-pairs.ts). Run: npm run test:pairs
import { test } from "node:test";
import assert from "node:assert/strict";
import { AZURE_PHONEMES, CONTRASTS, listenRounds, listenScore, orderByWeakness, sayItems, targetSoundScore } from "../lib/minimal-pairs.ts";
import { phonemeToIpa } from "../lib/phonemes.ts";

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
  assert.ok(known.has("h") && known.has("hh"), "Azure returns /h/ as h or hh");
  for (const c of CONTRASTS) {
    assert.ok(known.has(c.a.phoneme), `${c.id}: ${c.a.phoneme}`);
    assert.ok(known.has(c.b.phoneme), `${c.id}: ${c.b.phoneme}`);
    assert.notEqual(c.a.ipa, c.b.ipa);
    assert.ok(c.tip.vi.trim() && c.tip.en.trim(), `${c.id}: tip`);
    assert.ok(c.occurrence === "first" || c.occurrence === "last");
  }
});

test("IPA labels use the lib/phonemes.ts symbols (a cluster contains its scored sound)", () => {
  for (const c of CONTRASTS) {
    for (const s of [c.a, c.b]) {
      const ipa = phonemeToIpa(s.phoneme).slice(1, -1);
      const cluster = /^[a-z]{2,3}$/.test(s.ipa) && s.ipa !== ipa;
      assert.ok(s.ipa === ipa || (cluster && s.ipa.includes(ipa)), `${c.id}: /${s.ipa}/ but lib/phonemes.ts says /${ipa}/ for ${s.phoneme}`);
    }
    // Tips write the same symbols (no length marks or the ligature ʧ).
    assert.doesNotMatch(c.tip.vi + c.tip.en, /[ːʧ]|\/e\//, `${c.id}: tip uses another IPA style`);
  }
});

test("occurrence: 'last' only for contrasts named -end, 'first' for the rest", () => {
  // The id says where the contrast is; occurrence must agree, or a word with the phoneme twice
  // (treat, kick, nine) scores the wrong match.
  for (const c of CONTRASTS) assert.equal(c.occurrence, c.id.endsWith("-end") ? "last" : "first", c.id);
});

test("replaced weak pairs stay out (soot/suit, catch/cash)", () => {
  const all = CONTRASTS.flatMap((c) => c.pairs.map((p) => p.join("/")));
  for (const bad of ["soot/suit", "catch/cash"]) assert.ok(!all.includes(bad), bad);
  assert.ok(CONTRASTS.find((c) => c.id === "uh-uw").pairs.some((p) => p.join("/") === "nook/nuke"));
  assert.ok(CONTRASTS.find((c) => c.id === "ch-sh").pairs.some((p) => p.join("/") === "witch/wish"));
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
  assert.equal(ordered[0].weakSound.ipa, "z"); // the sound the score belongs to
  assert.deepEqual(ordered.slice(1, 3).map((x) => x.contrast.id), ["th-s", "th-t"]);
  assert.equal(ordered[1].weakSound.ipa, "θ");
  assert.equal(ordered[3].weakest, null);
  assert.equal(ordered[3].weakSound, null);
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

test("listen rounds: never the same pair twice in a row, also when the pool reshuffles", () => {
  for (const c of CONTRASTS) {
    for (let seed = 1; seed <= 60; seed++) {
      const rounds = listenRounds(c, 40, seeded(seed));
      for (let k = 1; k < rounds.length; k++) assert.notEqual(rounds[k].pair, rounds[k - 1].pair, `${c.id} seed ${seed} round ${k}`);
    }
  }
});

test("listen score: each round counts once, never below 0", () => {
  assert.equal(listenScore(10, []), 10);
  assert.equal(listenScore(10, [2, 2, 2, 5]), 8); // a double click on a round does not count twice
  assert.equal(listenScore(3, [0, 1, 2, 3, 4]), 0);
});

test("say items: every word once with its side", () => {
  const c = CONTRASTS[1];
  const items = sayItems(c, seeded(1));
  assert.equal(items.length, c.pairs.length * 2);
  for (const it of items) assert.equal(c.pairs.find((p) => p.includes(it.word))[it.side], it.word);
});

test("target sound score picks the first or last match, null without one", () => {
  const kick = [{ phoneme: "k", score: 90 }, { phoneme: "ih", score: 80 }, { phoneme: "k", score: 30 }];
  assert.equal(targetSoundScore(kick, "k", "last"), 30);
  assert.equal(targetSoundScore(kick, "k", "first"), 90);
  assert.equal(targetSoundScore([{ phoneme: "TH", score: 12 }], "th", "first"), 12);
  assert.equal(targetSoundScore(kick, "th", "first"), null);
  assert.equal(targetSoundScore([], "th", "first"), null);
  // /h/: Azure can say "h" or "hh".
  assert.equal(targetSoundScore([{ phoneme: "h", score: 44 }], "hh", "first"), 44);
  assert.equal(targetSoundScore([{ phoneme: "hh", score: 45 }], "h", "first"), 45);
});
