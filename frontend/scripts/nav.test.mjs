// Phone bottom bar and sidebar (lib/nav.ts): one name per page, and every phone tab label (the
// page's name) fits at 320px. Run: npm run test:nav
import { test } from "node:test";
import assert from "node:assert/strict";
import { NAV_GROUPS, NAV_ITEMS, OTHER_PAGES, PHONE_MORE, PHONE_TABS, TAB_WORD_MAX_PX } from "../lib/nav.ts";
// The files that hold nav.* keys (index.ts uses extensionless imports, which node can't load).
import { nav as viNav } from "../lib/i18n/messages/vi/nav.ts";
import { nav as enNav } from "../lib/i18n/messages/en/nav.ts";
import { pairs as viPairs } from "../lib/i18n/messages/vi/pairs.ts";
import { pairs as enPairs } from "../lib/i18n/messages/en/pairs.ts";
import { sounds as viSounds } from "../lib/i18n/messages/vi/sounds.ts";
import { sounds as enSounds } from "../lib/i18n/messages/en/sounds.ts";

const LANGS = { vi: { ...viNav, ...viPairs, ...viSounds }, en: { ...enNav, ...enPairs, ...enSounds } };

// Advance width in px of each letter in the tab font (Nunito 700, 14px, letter-spacing -0.01em),
// measured in Chrome with canvas measureText. Vietnamese letters are as wide as their base letter
// (measured: the marks never change the width), so a label is normalised to NFD and its marks
// dropped; đ / Đ are as wide as d / D.
const WIDTH = {"a": 7.52, "b": 8.26, "c": 6.47, "d": 8.26, "e": 7.45, "f": 4.96, "g": 8.32, "h": 8.05, "i": 3.43, "j": 3.49, "k": 7.36, "l": 4.33, "m": 12.14, "n": 8.05, "o": 7.92, "p": 8.26, "q": 8.26, "r": 5.35, "s": 6.69, "t": 5.24, "u": 7.97, "v": 7.24, "w": 11.8, "x": 7.5, "y": 7.22, "z": 6.5, "A": 10.28, "B": 9.49, "C": 9.38, "D": 10.53, "E": 8.22, "F": 7.73, "G": 10.16, "H": 10.68, "I": 3.81, "J": 4.82, "K": 9.17, "L": 7.73, "M": 12.01, "N": 10.33, "O": 10.85, "P": 8.99, "Q": 10.85, "R": 9.46, "S": 8.69, "T": 8.55, "U": 10.19, "V": 9.84, "W": 15.44, "X": 9.27, "Y": 8.51, "Z": 8.33, " ": 3.65};

function wordPx(word) {
  const base = word.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D");
  let px = 0;
  for (const ch of base) {
    assert.ok(ch in WIDTH, `no measured width for "${ch}" (in "${word}"): measure it and add it to WIDTH`);
    px += WIDTH[ch];
  }
  return px;
}

test("five tabs plus More on phones", () => {
  assert.equal(PHONE_TABS.length, 5);
  assert.equal(PHONE_TABS.length + PHONE_MORE.length, NAV_ITEMS.length);
});

test("every sidebar group has at least two pages, Home is above them", () => {
  assert.equal(NAV_ITEMS[0].key, "dashboard");
  assert.equal(NAV_ITEMS[0].group, null);
  for (const g of NAV_GROUPS) assert.ok(NAV_ITEMS.filter((i) => i.group === g).length >= 2, `group ${g}`);
  // Pages of one group sit next to each other (the sidebar renders them in NAV_ITEMS order).
  const order = NAV_ITEMS.filter((i) => i.group).map((i) => i.group);
  assert.deepEqual([...new Set(order)], NAV_GROUPS);
  for (let i = 1; i < order.length; i++) if (order[i] !== order[i - 1]) assert.ok(!order.slice(0, i).includes(order[i]), `group ${order[i]} is split`);
});

for (const [lang, m] of Object.entries(LANGS)) {
  test(`${lang}: one name per page, and no two pages share a name`, () => {
    const names = new Map();
    for (const { key } of [...NAV_ITEMS, ...OTHER_PAGES]) {
      const name = m[`nav.${key}`];
      assert.ok(name, `missing nav.${key}`);
      assert.ok(!names.has(name), `"${name}" names both ${names.get(name)} and ${key}`);
      names.set(name, key);
      // The old second names (title / short label per page) must not come back.
      assert.equal(m[`nav.title.${key}`], undefined, `nav.title.${key}: the title is nav.${key}`);
      assert.equal(m[`nav.short.${key}`], undefined, `nav.short.${key}: the phone tab shows nav.${key}`);
      assert.ok(m[`nav.sub.${key}`], `missing nav.sub.${key}`);
    }
    for (const g of NAV_GROUPS) assert.ok(m[`nav.group.${g}`], `missing nav.group.${g}`);
  });

  test(`${lang}: phone tab labels fit at 320px (each word <= ${TAB_WORD_MAX_PX}px, at most two lines)`, () => {
    const labels = [...PHONE_TABS.map((i) => m[`nav.${i.key}`]), m["nav.short.more"]];
    for (const label of labels) {
      assert.ok(label, "missing label");
      // Greedy line fill, as the browser wraps.
      let lines = 1;
      let line = 0;
      for (const word of label.split(" ")) {
        const w = wordPx(word);
        assert.ok(w <= TAB_WORD_MAX_PX, `"${word}" in "${label}" is ${w.toFixed(1)}px > ${TAB_WORD_MAX_PX}px`);
        const next = line ? line + WIDTH[" "] + w : w;
        if (next > TAB_WORD_MAX_PX) {
          lines++;
          line = w;
        } else line = next;
      }
      assert.ok(lines <= 2, `"${label}" needs ${lines} lines`);
    }
  });
}
