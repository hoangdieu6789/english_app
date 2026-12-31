// The languages of the app. To add one:
//   1. copy messages/en/ to messages/<code>/ and translate every file (TypeScript fails until
//      every key of the Vietnamese source is present);
//   2. add it to LANGUAGES and LOADERS below;
//   3. add it to the backend list (backend/internal/i18n) so the AI writes in it.
//
// Only the default language (vi) is in every page's bundle: it is the fallback for a missing key
// and the language of most learners. Every other language is a chunk of its own, loaded with
// import() when a page is shown in it (lib/i18n/index.tsx waits for it before the first render,
// on the server and in the browser, so no text shows in the wrong language).
import { vi } from "./messages/vi";

export type MessageKey = keyof typeof vi;
export type Messages = Record<MessageKey, string>;

export const LANGUAGES = [
  { code: "vi", label: "Tiếng Việt", locale: "vi-VN" },
  { code: "en", label: "English", locale: "en-US" },
] as const satisfies readonly { code: string; label: string; locale: string }[];

export type Lang = (typeof LANGUAGES)[number]["code"];

export const DEFAULT_LANG: Lang = "vi";
export const LANG_COOKIE = "speakup_lang";

/** The default language's messages (always loaded). */
export const DEFAULT_MESSAGES: Messages = vi;

// The type makes every language's messages have every key of the Vietnamese source.
const LOADERS: Record<Exclude<Lang, "vi">, () => Promise<Messages>> = {
  en: () => import("./messages/en").then((m) => m.en),
};

const loaded: Partial<Record<Lang, Messages>> = { vi };

// One promise per language, marked fulfilled once loaded (React's thenable fields), so React's
// use() returns the messages at once, with no suspend, after the first load.
type MessagesPromise = Promise<Messages> & { status?: "fulfilled"; value?: Messages };
function settle(p: MessagesPromise, m: Messages): Messages {
  p.status = "fulfilled";
  p.value = m;
  return m;
}
const promises: Partial<Record<Lang, MessagesPromise>> = {};
const viPromise: MessagesPromise = Promise.resolve(vi);
settle(viPromise, vi);
promises.vi = viPromise;

/** The messages of lang when they are already loaded (always for the default language). */
export function loadedMessages(lang: Lang): Messages | undefined {
  return loaded[lang];
}

/**
 * Loads the messages of lang: one shared promise per language, fulfilled in place, for React's
 * use(). A chunk that cannot load gives the default language's messages: the page stays usable
 * (in Vietnamese) until the next page load.
 */
export function loadMessages(lang: Lang): Promise<Messages> {
  let p = promises[lang];
  if (!p) {
    const next: MessagesPromise = LOADERS[lang as Exclude<Lang, "vi">]().then(
      (m) => settle(next, (loaded[lang] = m)),
      () => settle(next, DEFAULT_MESSAGES),
    );
    p = promises[lang] = next;
  }
  return p;
}

export function isLang(v: unknown): v is Lang {
  return typeof v === "string" && LANGUAGES.some((l) => l.code === v);
}
