// Phone bottom bar (lib/nav.ts): every tab label is short enough to fit at 320px. Run: npm run test:nav
import { test } from "node:test";
import assert from "node:assert/strict";
import { NAV_ITEMS, PHONE_MORE, PHONE_TABS, SHORT_LABEL_MAX } from "../lib/nav.ts";
import { nav as viNav } from "../lib/i18n/messages/vi/nav.ts";
import { nav as enNav } from "../lib/i18n/messages/en/nav.ts";
import { pairs as viPairs } from "../lib/i18n/messages/vi/pairs.ts";
import { pairs as enPairs } from "../lib/i18n/messages/en/pairs.ts";

const LANGS = { vi: { ...viNav, ...viPairs }, en: { ...enNav, ...enPairs } };

test("five tabs plus More on phones", () => {
  assert.equal(PHONE_TABS.length, 5);
  assert.equal(PHONE_TABS.length + PHONE_MORE.length, NAV_ITEMS.length);
});

for (const [lang, m] of Object.entries(LANGS)) {
  test(`${lang}: bottom-tab labels are at most ${SHORT_LABEL_MAX} letters`, () => {
    for (const key of [...PHONE_TABS.map((i) => i.key), "more"]) {
      const label = m[`nav.short.${key}`];
      assert.ok(label, `missing nav.short.${key}`);
      assert.ok([...label].length <= SHORT_LABEL_MAX, `nav.short.${key} = "${label}" (${[...label].length} > ${SHORT_LABEL_MAX})`);
    }
  });
}
