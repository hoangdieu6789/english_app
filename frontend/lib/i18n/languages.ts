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
import { bootStep, createMessageStore, endBootFallback, type BootEnv } from "./loader";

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

// sessionStorage flag of the first-render fallback (lib/i18n/loader.ts → bootStep).
const BOOT_FLAG = "speakup.langBoot";

function bootEnv(): BootEnv {
  return {
    getFlag: () => window.sessionStorage.getItem(BOOT_FLAG),
    setFlag: (v) => window.sessionStorage.setItem(BOOT_FLAG, v),
    saveDefaultLang: () => {
      try {
        document.cookie = `${LANG_COOKIE}=${DEFAULT_LANG}; path=/; max-age=31536000; samesite=lax`;
        window.localStorage.setItem("speakup.lang", DEFAULT_LANG);
      } catch {
        // localStorage may be blocked; the cookie is what the server reads
      }
      return document.cookie.split("; ").includes(`${LANG_COOKIE}=${DEFAULT_LANG}`);
    },
    reload: () => window.location.reload(),
  };
}

// One promise per language, marked fulfilled once loaded (React's thenable fields), so React's
// use() returns the messages at once, with no suspend, after the first load.
const store = createMessageStore<Lang, Messages>({
  preloaded: { vi },
  loader: (lang) => LOADERS[lang as Exclude<Lang, "vi">](),
  onBootOk: (lang) => {
    try {
      const f = window.sessionStorage.getItem(BOOT_FLAG);
      if (f === lang || f === `${lang}:fallback`) window.sessionStorage.removeItem(BOOT_FLAG);
    } catch {
      // no storage: nothing to clear
    }
  },
  onBootFail: (lang, err) => {
    if (typeof window === "undefined") return Promise.reject(err); // server: an error page, never mixed texts
    const step = bootStep(lang, bootEnv());
    // A reload is coming: keep the server's HTML on screen (never hydrate it with other texts).
    if (step !== "render-default") return new Promise<Messages>(() => {});
    return Promise.resolve(DEFAULT_MESSAGES);
  },
});

/** The messages of lang when they are already loaded (always for the default language). */
export function loadedMessages(lang: Lang): Messages | undefined {
  return store.loaded(lang);
}

/**
 * Loads the messages of lang: one shared promise per language, fulfilled in place, for React's
 * use(). It rejects when the chunk cannot load, and that failure is not kept: the next call tries
 * again (lib/i18n/index.tsx keeps the current language and shows an error).
 */
export function loadMessages(lang: Lang): Promise<Messages> {
  return store.load(lang);
}

/**
 * The messages for the first render of a page the server sent in lang: one retry, then a guarded
 * reload, then the default language (lib/i18n/loader.ts → bootStep). Never rejects in the browser.
 */
export function bootMessages(lang: Lang): Promise<Messages> {
  return store.boot(lang);
}

/** True once, on the page after the first-render fallback switched to the default language
 *  because lang could not load (the language picker shows why). The sessionStorage flag itself is
 *  cleared as soon as the default language boots (noteDefaultBoot), so it never goes stale. */
export function takeBootFallback(): boolean {
  const n = fallbackNotice;
  fallbackNotice = false;
  return n;
}

// Set by noteDefaultBoot, read once by takeBootFallback (memory only: one page load).
let fallbackNotice = false;

/** The page booted in the default language (lib/i18n/index.tsx, in the browser): ends a
 *  first-render fallback (lib/i18n/loader.ts → endBootFallback) and keeps its notice in memory. */
export function noteDefaultBoot(): void {
  const ended = endBootFallback({
    getFlag: () => window.sessionStorage.getItem(BOOT_FLAG),
    clearFlag: () => window.sessionStorage.removeItem(BOOT_FLAG),
  });
  if (ended) fallbackNotice = true;
}

export function isLang(v: unknown): v is Lang {
  return typeof v === "string" && LANGUAGES.some((l) => l.code === v);
}
