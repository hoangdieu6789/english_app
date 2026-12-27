// Plural blocks in messages (lib/i18n/format.ts) and the message files that use them.
// Run: node --experimental-strip-types --test scripts/i18n-plural.test.mjs (or npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { formatMessage } from "../lib/i18n/format.ts";

const CARDS = "{n, plural, one {# card due} other {# cards due}}";

test("English picks one / other with Intl.PluralRules", () => {
  assert.equal(formatMessage(CARDS, { n: 1 }, "en-US"), "1 card due");
  assert.equal(formatMessage(CARDS, { n: 0 }, "en-US"), "0 cards due");
  assert.equal(formatMessage(CARDS, { n: 2 }, "en-US"), "2 cards due");
  assert.equal(formatMessage(CARDS, { n: 21 }, "en-US"), "21 cards due");
  assert.equal(formatMessage(CARDS, { n: 1.5 }, "en-US"), "1.5 cards due");
});

test("a number given as a string still picks the form", () => {
  assert.equal(formatMessage(CARDS, { n: "1" }, "en-US"), "1 card due");
  assert.equal(formatMessage(CARDS, { n: "3" }, "en-US"), "3 cards due");
});

// Vietnamese plural categories depend on the ICU/CLDR inside the JS engine: CLDR 48 (Node
// <= 26.12, ICU 78) gives only "other"; CLDR 49 (Node 26.15, ICU 79) gives "one" for 1 too.
// So this test follows Intl instead of pinning one CLDR's data, and the next one makes sure no
// vi message depends on it.
test("Vietnamese: the form is whatever Intl.PluralRules picks (CLDR 48 'other', CLDR 49 'one')", () => {
  const block = "{n, plural, one {# thẻ (one)} other {# thẻ}}";
  for (const n of [0, 1, 2, 5]) {
    const cat = new Intl.PluralRules("vi-VN").select(n);
    assert.equal(formatMessage(block, { n }, "vi-VN"), cat === "one" ? `${n} thẻ (one)` : `${n} thẻ`, `n=${n} (${cat})`);
  }
  // A plain vi message (the normal case) is only placeholder substitution.
  assert.equal(formatMessage("{n} thẻ cần ôn", { n: 1 }, "vi-VN"), "1 thẻ cần ôn");
});

test("no Vietnamese message uses a plural block (vi does not inflect; CLDR changes can't touch it)", async () => {
  const vi = await load("vi");
  const withBlocks = Object.keys(vi).filter((k) => /\{\s*\w+\s*,\s*plural\s*,/.test(vi[k]));
  assert.deepEqual(withBlocks, []);
});

test("text around the block, other placeholders inside and outside a form", () => {
  const s = "Added {n, plural, one {# word for {who}} other {# words for {who}}}: {words}.";
  assert.equal(formatMessage(s, { n: 1, who: "you", words: "cat" }, "en-US"), "Added 1 word for you: cat.");
  assert.equal(formatMessage(s, { n: 2, who: "you", words: "cat, dog" }, "en-US"), "Added 2 words for you: cat, dog.");
});

test("a form may use words instead of the number", () => {
  const s = "Forgot {n, plural, one {once} other {# times}}";
  assert.equal(formatMessage(s, { n: 1 }, "en-US"), "Forgot once");
  assert.equal(formatMessage(s, { n: 4 }, "en-US"), "Forgot 4 times");
});

test("exact =N matches win over the category", () => {
  const s = "{n, plural, =0 {no cards} one {# card} other {# cards}}";
  assert.equal(formatMessage(s, { n: 0 }, "en-US"), "no cards");
  assert.equal(formatMessage(s, { n: 1 }, "en-US"), "1 card");
});

test("two blocks with different variables", () => {
  const s = "{a, plural, one {# line} other {# lines}} and {b, plural, one {# word} other {# words}}";
  assert.equal(formatMessage(s, { a: 1, b: 3 }, "en-US"), "1 line and 3 words");
});

// Run fn with console.warn captured; returns [result, warnings].
function withWarnings(fn) {
  const orig = console.warn;
  const seen = [];
  console.warn = (...a) => seen.push(a.join(" "));
  try {
    return [fn(), seen];
  } finally {
    console.warn = orig;
  }
}

test("the raw block is never shown: missing param renders 'other' and warns", () => {
  const [a, w1] = withWarnings(() => formatMessage(CARDS, { m: 1 }, "en-US"));
  assert.equal(a, "cards due");
  assert.equal(w1.length, 1);
  const [b] = withWarnings(() => formatMessage(CARDS, undefined, "en-US"));
  assert.equal(b, "cards due");
  const [c] = withWarnings(() => formatMessage("You have {n, plural, one {# card} other {# cards}} left", {}, "en-US"));
  assert.equal(c, "You have cards left");
});

test("params are read as own properties only", () => {
  const [s] = withWarnings(() => formatMessage("{constructor, plural, one {# x} other {# xs}}", {}, "en-US"));
  assert.equal(s, "xs");
  assert.ok(!s.includes("function"));
});

test("no spaces around the commas: same parser, still resolved", () => {
  assert.equal(formatMessage("{n,plural,one {# card} other {# cards}}", { n: 1 }, "en-US"), "1 card");
  assert.equal(formatMessage("{ n , plural , one {# card} other {# cards}}", { n: 2 }, "en-US"), "2 cards");
});

test("broken blocks: 'other' when it parses, otherwise the block is dropped", () => {
  const quiet = (s, p) => withWarnings(() => formatMessage(s, p, "en-US"));
  // no "other": dropped, the rest of the message stays
  assert.deepEqual(quiet("A {n, plural, one {# card}} B", { n: 1 })[0], "A  B");
  // unclosed outer block, "other" readable
  assert.equal(quiet("{n, plural, one {# card} other {# cards}", { n: 1 })[0], "1 cards");
  // unknown selector before "other": nothing after it can be trusted -> dropped
  assert.equal(quiet("x {n, plural, lots {# many} other {# cards}} y", { n: 2 })[0], "x  y");
  // unknown selector after "other": "other" is used
  assert.equal(quiet("{n, plural, one {# card} other {# cards} lots {# many}}", { n: 1 })[0], "1 cards");
  // unclosed form: dropped
  assert.equal(quiet("{n, plural, other {# cards", { n: 1 })[0], "");
  // warnings were raised for every broken block
  assert.equal(quiet("{n, plural, one {# card}}", { n: 1 })[1].length, 1);
  for (const s of ["{n, plural, one {# card}}", "{n,plural,", "{n, plural, other {", "{n, plural, one {a} other {b} {"]) {
    const [out] = quiet(s, { n: 1 });
    assert.ok(!/plural/.test(out), `raw block shown for ${JSON.stringify(s)}: ${JSON.stringify(out)}`);
  }
});

test("a valid block raises no warning", () => {
  const [, w] = withWarnings(() => formatMessage(CARDS, { n: 1 }, "en-US"));
  assert.equal(w.length, 0);
});

test("a non-number falls back to 'other'", () => {
  assert.equal(formatMessage(CARDS, { n: "many" }, "en-US"), "many cards due");
});

// Every message file of every language: blocks must resolve for 0, 1 and 2, and the
// variable a block counts must also appear in the Vietnamese source for the same key.
const dir = new URL("../lib/i18n/messages/", import.meta.url);
async function load(lang) {
  const all = {};
  for (const f of readdirSync(new URL(`${lang}/`, dir))) {
    if (f === "index.ts" || !f.endsWith(".ts")) continue;
    const mod = await import(new URL(`${lang}/${f}`, dir).href);
    for (const v of Object.values(mod)) Object.assign(all, v);
  }
  return all;
}

test("every plural block in the message files resolves and matches the vi placeholders", async () => {
  const vi = await load("vi");
  const en = await load("en");
  let blocks = 0;
  for (const [lang, msgs, locale] of [["vi", vi, "vi-VN"], ["en", en, "en-US"]]) {
    for (const [key, s] of Object.entries(msgs)) {
      const vars = [...s.matchAll(/\{\s*(\w+)\s*,\s*plural\s*,/g)].map((m) => m[1]);
      if (!vars.length) continue;
      blocks += vars.length;
      for (const n of [0, 1, 2]) {
        const params = Object.fromEntries(vars.map((v) => [v, n]));
        const [out, warnings] = withWarnings(() => formatMessage(s, params, locale));
        assert.deepEqual(warnings, [], `${lang} ${key}: broken block`);
        assert.ok(!/plural/.test(out), `${lang} ${key}: block did not resolve`);
        assert.ok(!out.includes("#"), `${lang} ${key}: '#' left in "${out}"`);
      }
      // A unit-only block ("{n, plural, one {day} other {days}}") never shows the number, so vi may not either.
      if (s.includes("#")) for (const v of vars) assert.ok(vi[key]?.includes(`{${v}}`) || vi[key]?.includes(`{${v},`), `${lang} ${key}: vi has no {${v}}`);
    }
  }
  assert.ok(blocks >= 20, `expected the English plural blocks to be found, got ${blocks}`);
});

test("the known English mistakes read correctly for 1", async () => {
  const en = await load("en");
  const f = (key, params) => formatMessage(en[key], params, "en-US");
  assert.equal(f("review.dueCount", { n: 1 }), "1 card due");
  assert.equal(f("review.streak", { n: 1 }), "Remembered 1 time in a row");
  assert.equal(f("review.next.days", { n: 1 }), "Review again in 1 day");
  assert.equal(f("games.hud.hearts", { n: 1 }), "1 life left");
  assert.equal(f("games.hud.hearts", { n: 3 }), "3 lives left");
  assert.equal(f("listen.lines", { n: 1 }), "1 line");
  assert.equal(f("review.total", { n: 2 }), "2 cards in My words");
});
