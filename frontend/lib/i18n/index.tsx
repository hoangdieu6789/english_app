"use client";

import { createContext, use, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { LANGUAGES, DEFAULT_LANG, DEFAULT_MESSAGES, LANG_COOKIE, isLang, loadMessages, loadedMessages, type Lang, type MessageKey, type Messages } from "./languages";
import { apiFetch } from "@/lib/http";
import { getCurrentLang, setCurrentLang } from "./current";
import { formatMessage, type Params } from "./format";

export { LANGUAGES, DEFAULT_LANG, isLang, type Lang, type MessageKey } from "./languages";

const STORAGE_KEY = "speakup.lang";

// A page served in another language than the default (<html lang> from the root layout): start
// loading its messages now, while React is still starting, so hydration waits as little as possible.
if (typeof document !== "undefined") {
  const l = document.documentElement.lang;
  if (isLang(l) && l !== DEFAULT_LANG) void loadMessages(l);
}

export function getLang(): Lang {
  const l = getCurrentLang();
  return isLang(l) ? l : DEFAULT_LANG;
}

export type { Params } from "./format";

function localeOf(lang: Lang): string {
  return (LANGUAGES.find((l) => l.code === lang) ?? LANGUAGES[0]).locale;
}

function format(messages: Messages, lang: Lang, key: MessageKey, params?: Params): string {
  const s: string = messages[key] ?? DEFAULT_MESSAGES[key] ?? key;
  return formatMessage(s, params, localeOf(lang));
}

/** The message for key in lang, with {name} placeholders and plural blocks filled (lib/i18n/format.ts).
 *  Outside React: a language whose messages are not loaded yet falls back to the default language. */
export function translate(lang: Lang, key: MessageKey, params?: Params): string {
  return format(loadedMessages(lang) ?? DEFAULT_MESSAGES, lang, key, params);
}

/** True when key is a message key (for keys built at run time, e.g. "tip.ae"). */
export function hasMessage(key: string): key is MessageKey {
  return key in DEFAULT_MESSAGES;
}

type I18n = {
  lang: Lang;
  locale: string; // for dates and numbers (vi-VN, en-US, ...)
  t: (key: MessageKey, params?: Params) => string;
  /** Changes the language (after its messages are loaded); sync=true also saves it on the server
   *  (signed-in pages). */
  setLang: (lang: Lang, sync?: boolean) => Promise<void>;
};

const I18nContext = createContext<I18n | null>(null);

/**
 * initialLang comes from the root layout: the speakup_lang cookie, else the browser's
 * Accept-Language on a first visit, so the first render is already in the right language.
 * A language other than the default suspends this first render until its chunk is loaded: the
 * server waits before it sends the HTML, and hydration keeps the server's HTML on screen meanwhile.
 */
export function I18nProvider({ initialLang, children }: { initialLang: Lang; children: React.ReactNode }) {
  const [lang, setLangState] = useState<Lang>(initialLang);
  // The latest language asked for: a slower load of an older choice must not win.
  const wanted = useRef<Lang>(initialLang);
  setCurrentLang(lang);
  // Always one use() call (React needs the same calls on every render): the promise of a loaded
  // language is already fulfilled, so only the first render of a language that is not loaded waits.
  const messages = use(loadMessages(lang));

  useEffect(() => {
    setCurrentLang(lang);
    document.documentElement.lang = lang;
    document.cookie = `${LANG_COOKIE}=${lang}; path=/; max-age=31536000; samesite=lax`;
    window.localStorage.setItem(STORAGE_KEY, lang);
  }, [lang]);

  const setLang = useCallback(async (next: Lang, sync = false) => {
    wanted.current = next;
    await loadMessages(next);
    if (wanted.current !== next) return;
    setCurrentLang(next);
    setLangState(next);
    if (sync) await saveLang(next);
  }, []);

  const value = useMemo<I18n>(
    () => ({ lang, locale: localeOf(lang), t: (key, params) => format(messages, lang, key, params), setLang }),
    [lang, messages, setLang],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18n {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("useI18n must be used inside I18nProvider");
  return ctx;
}

/** Saves the learner's language on the server (UI, AI feedback, meanings). */
export async function saveLang(lang: Lang): Promise<void> {
  await apiFetch("/settings/lang", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lang }),
  }).catch(() => undefined);
}
