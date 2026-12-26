// Fills a message template: plural blocks first, then {name} placeholders.
// Pure (no @/ imports), so it is tested in node (scripts/i18n-plural.test.mjs).
//
// Plural block (ICU-lite): "{n, plural, one {# card} other {# cards}} due"
//   - the form is picked with Intl.PluralRules for the language (en: one / other);
//   - "=0 {...}" style exact matches win over the plural category;
//   - "#" inside a form is the number; other {name} placeholders work inside a form too;
//   - "other" is required and is the fallback for any missing category.
// Languages without plural forms (Vietnamese) just write "{n} thẻ" and never need a block.

export type Params = Record<string, string | number>;

const rulesCache = new Map<string, Intl.PluralRules>();

function pluralRules(locale: string): Intl.PluralRules {
  let r = rulesCache.get(locale);
  if (!r) {
    r = new Intl.PluralRules(locale);
    rulesCache.set(locale, r);
  }
  return r;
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

/** Parses "one {..} other {..}" into a map of selector -> form text. Null when malformed. */
function parseForms(body: string): Map<string, string> | null {
  const forms = new Map<string, string>();
  let i = 0;
  while (i < body.length) {
    while (i < body.length && /\s/.test(body[i])) i++;
    if (i >= body.length) break;
    const sel = /^(=\d+|zero|one|two|few|many|other)\s*\{/.exec(body.slice(i));
    if (!sel) return null;
    const open = i + sel[0].length - 1;
    const end = closing(body, open);
    if (end < 0) return null;
    forms.set(sel[1], body.slice(open + 1, end));
    i = end + 1;
  }
  return forms.has("other") ? forms : null;
}

/** Picks the plural form for `value` from a parsed block. */
export function pickForm(forms: Map<string, string>, value: number, locale: string): string {
  const exact = forms.get(`=${value}`);
  if (exact !== undefined) return exact;
  if (Number.isFinite(value)) {
    const cat = forms.get(pluralRules(locale).select(value));
    if (cat !== undefined) return cat;
  }
  return forms.get("other") as string;
}

/** Replaces every plural block in `s` with the chosen form ("#" -> the number). */
export function resolvePlurals(s: string, params: Params, locale: string): string {
  let out = "";
  let last = 0;
  const BLOCK = /\{(\w+),\s*plural,/g; // local: the function recurses into forms
  for (let m = BLOCK.exec(s); m; m = BLOCK.exec(s)) {
    const end = closing(s, m.index);
    if (end < 0) break;
    const forms = parseForms(s.slice(m.index + m[0].length, end));
    if (!forms || !(m[1] in params)) continue; // leave it as written: easy to spot
    const raw = params[m[1]];
    const form = pickForm(forms, Number(raw), locale);
    out += s.slice(last, m.index) + resolvePlurals(form, params, locale).split("#").join(String(raw));
    last = end + 1;
    BLOCK.lastIndex = end + 1;
  }
  return out + s.slice(last);
}

/** The whole message: plural blocks, then {name} placeholders. */
export function formatMessage(template: string, params: Params | undefined, locale: string): string {
  if (!params) return template;
  let s = template.includes(", plural,") ? resolvePlurals(template, params, locale) : template;
  for (const [k, v] of Object.entries(params)) s = s.split(`{${k}}`).join(String(v));
  return s;
}
