// Plural blocks in messages (lib/i18n/format.ts) and the message files that use them.
// Run: node --experimental-strip-types --test scripts/i18n-plural.test.mjs (or npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { formatMessage, resolvePlurals } from "../lib/i18n/format.ts";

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

test("Vietnamese has only 'other', so a block always takes it", () => {
  assert.equal(formatMessage("{n, plural, one {# thẻ A} other {# thẻ}}", { n: 1 }, "vi-VN"), "1 thẻ");
  // A plain vi message (the normal case) is only placeholder substitution.
  assert.equal(formatMessage("{n} thẻ cần ôn", { n: 1 }, "vi-VN"), "1 thẻ cần ôn");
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

test("missing variable, malformed block or no params: the text is left as written", () => {
  assert.equal(formatMessage(CARDS, { m: 1 }, "en-US"), CARDS);
  assert.equal(formatMessage(CARDS, undefined, "en-US"), CARDS);
  const noOther = "{n, plural, one {# card}}";
  assert.equal(resolvePlurals(noOther, { n: 1 }, "en-US"), noOther);
  const unclosed = "{n, plural, one {# card} other {# cards}";
  assert.equal(resolvePlurals(unclosed, { n: 1 }, "en-US"), unclosed);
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
      const vars = [...s.matchAll(/\{(\w+),\s*plural,/g)].map((m) => m[1]);
      if (!vars.length) continue;
      blocks += vars.length;
      for (const n of [0, 1, 2]) {
        const params = Object.fromEntries(vars.map((v) => [v, n]));
        const out = resolvePlurals(s, params, locale);
        assert.ok(!out.includes(", plural,"), `${lang} ${key}: block did not resolve`);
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
  assert.equal(f("review.total", { n: 2 }), "2 cards in your review list");
});
