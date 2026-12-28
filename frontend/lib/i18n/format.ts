// Fills a message template: plural blocks first, then {name} placeholders.
// Pure (no @/ imports), so it is tested in node (scripts/i18n-plural.test.mjs).
//
// Plural block (ICU-lite): "{n, plural, one {# card} other {# cards}} due"
//   - the form is picked with Intl.PluralRules for the language (en: one / other);
//   - "=0 {...}" style exact matches win over the plural category;
//   - "#" inside a form is the number; other {name} placeholders work inside a form too;
//   - "other" is required and is the fallback for any missing category.
// Vietnamese does not inflect: vi messages write "{n} thẻ" and never use a block (a test checks it;
// CLDR 49 / ICU 79 even reports a "one" category for vi, so a vi block would depend on the engine).
//
// A message must never show the raw block. So: missing param -> the "other" form (without the
// number; a warning in development); a broken block (unknown selector, unclosed, no "other")
// -> its "other" form if that part parses, else the block is dropped.

export type Params = Record<string, string | number>;

/** The one pattern for the start of a block, used by both the quick check and the parser. */
const BLOCK_START = String.raw`\{\s*(\w+)\s*,\s*plural\s*,`;
const SELECTOR = /^\s*(=\d+(?:\.\d+)?|zero|one|two|few|many|other)\s*\{/;

const rulesCache = new Map<string, Intl.PluralRules>();

// Languages with no grammatical plural: a block always takes "other". Not left to
// Intl.PluralRules, because newer ICU data (ICU 79 / CLDR 48, e.g. Node 26 and new browsers)
// gives Vietnamese a "one" category, which would pick a "one" form the vi text never meant.
const NO_PLURAL = new Set(["vi"]);

function pluralCategory(locale: string, value: number): string {
  if (NO_PLURAL.has(locale.toLowerCase().split(/[-_]/)[0])) return "other";
  return pluralRules(locale).select(value);
}

function pluralRules(locale: string): Intl.PluralRules {
  let r = rulesCache.get(locale);
  if (!r) {
    r = new Intl.PluralRules(locale);
    rulesCache.set(locale, r);
  }
  return r;
}

function warn(msg: string) {
  if (process.env.NODE_ENV === "production") return; // inlined by Next at build time
  console.warn(`[i18n] ${msg}`);
}

/** True when the template has a plural block (same pattern as the parser). */
export function hasPluralBlock(s: string): boolean {
  return new RegExp(BLOCK_START).test(s);
}

/** Index of the "}" that closes the "{" at `open`, or -1. */
function closing(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}" && --depth === 0) return i;
  }
  return -1;
}

/**
 * Parses "one {..} other {..}" into selector -> form text. Lenient: stops at the first part it
 * cannot read (unknown selector, unclosed form) and keeps what it read before. `clean` is false
 * when something was skipped.
 */
function parseForms(body: string): { forms: Map<string, string>; clean: boolean } {
  const forms = new Map<string, string>();
  let i = 0;
  while (i < body.length) {
    const rest = body.slice(i);
    if (/^\s*$/.test(rest)) break;
    const sel = SELECTOR.exec(rest);
    if (!sel) return { forms, clean: false };
    const open = i + sel[0].length - 1;
    const end = closing(body, open);
    if (end < 0) return { forms, clean: false };
    forms.set(sel[1], body.slice(open + 1, end));
    i = end + 1;
  }
  return { forms, clean: true };
}

/** Picks the plural form for `value` ("other" when nothing else matches). */
function pickForm(forms: Map<string, string>, value: number, locale: string): string | undefined {
  if (Number.isFinite(value)) {
    const exact = forms.get(`=${value}`);
    if (exact !== undefined) return exact;
    const cat = forms.get(pluralCategory(locale, value));
    if (cat !== undefined) return cat;
  }
  return forms.get("other");
}

/** Replaces every plural block in `s` with the chosen form ("#" -> the number). */
export function resolvePlurals(s: string, params: Params, locale: string): string {
  const re = new RegExp(BLOCK_START, "g"); // local: the function recurses into forms
  let out = "";
  let last = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const name = m[1];
    const close = closing(s, m.index);
    const end = close < 0 ? s.length : close; // unclosed: the block runs to the end
    const { forms, clean } = parseForms(s.slice(m.index + m[0].length, end));
    const valid = close >= 0 && clean && forms.has("other");
    if (!valid) warn(`broken plural block for {${name}} in "${s}"`);
    const other = forms.get("other");
    let text = "";
    if (!Object.hasOwn(params, name)) {
      warn(`missing param {${name}} for a plural block in "${s}"`);
      // No number to show: drop "#" and tidy the spaces it leaves.
      if (other !== undefined) text = resolvePlurals(other, params, locale).split("#").join("").replace(/\s{2,}/g, " ").trim();
    } else {
      const raw = params[name];
      const form = valid ? pickForm(forms, Number(raw), locale) : other;
      if (form !== undefined) text = resolvePlurals(form, params, locale).split("#").join(String(raw));
    }
    out += s.slice(last, m.index) + text;
    last = Math.min(end + 1, s.length);
    re.lastIndex = last;
  }
  return out + s.slice(last);
}

/** The whole message: plural blocks, then {name} placeholders. Never shows a raw block. */
export function formatMessage(template: string, params: Params | undefined, locale: string): string {
  const p: Params = params ?? {};
  let s = hasPluralBlock(template) ? resolvePlurals(template, p, locale) : template;
  for (const k of Object.keys(p)) s = s.split(`{${k}}`).join(String(p[k]));
  return s;
}
