// How language messages are loaded, kept free of imports so node tests can run it with any loader
// (scripts/i18n-loader.test.mjs). lib/i18n/languages.ts wires it to the real message chunks.

/** A promise React's use() can read at once when it is already loaded (status/value set in place). */
export type MessagesThenable<M> = Promise<M> & { status?: "fulfilled"; value?: M };

function settle<M>(p: MessagesThenable<M>, m: M): M {
  p.status = "fulfilled";
  p.value = m;
  return m;
}

/** What the first render does when a language still cannot load after one retry. */
export type BootFallback<L extends string, M> = (lang: L, err: unknown) => Promise<M>;

export type MessageStore<L extends string, M> = {
  /** The messages of lang when they are loaded. */
  loaded: (lang: L) => M | undefined;
  /** One shared promise per language. A load that fails is NOT kept: it rejects, and the next call tries again. */
  load: (lang: L) => MessagesThenable<M>;
  /** For the first render (hydration): one retry, then onBootFail decides. One shared promise per
   *  language, kept also when it settles with onBootFail's messages (dropped only when that rejects). */
  boot: (lang: L) => MessagesThenable<M>;
  /** True while a promise is kept for lang (for tests). */
  cached: (lang: L) => boolean;
};

export function createMessageStore<L extends string, M>(opts: {
  preloaded: Partial<Record<L, M>>;
  loader: (lang: L) => Promise<M>;
  onBootFail?: BootFallback<L, M>;
  onBootOk?: (lang: L) => void;
}): MessageStore<L, M> {
  const loaded: Partial<Record<L, M>> = { ...opts.preloaded };
  const promises: Partial<Record<L, MessagesThenable<M>>> = {};
  const boots: Partial<Record<L, MessagesThenable<M>>> = {};
  for (const lang of Object.keys(loaded) as L[]) {
    const p: MessagesThenable<M> = Promise.resolve(loaded[lang] as M);
    settle(p, loaded[lang] as M);
    promises[lang] = p;
  }

  function load(lang: L): MessagesThenable<M> {
    const kept = promises[lang];
    if (kept) return kept;
    const next: MessagesThenable<M> = Promise.resolve()
      .then(() => opts.loader(lang))
      .then(
        (m) => settle(next, (loaded[lang] = m)),
        (err) => {
          // Never keep a failed load: the next switch or render tries again.
          if (promises[lang] === next) delete promises[lang];
          throw err;
        },
      );
    promises[lang] = next;
    return next;
  }

  function boot(lang: L): MessagesThenable<M> {
    if (loaded[lang] !== undefined) return load(lang);
    const kept = boots[lang];
    if (kept) return kept;
    const next: MessagesThenable<M> = load(lang)
      .catch(() => load(lang)) // one retry (a lost chunk request, a deploy in between)
      .then(
        (m) => {
          opts.onBootOk?.(lang);
          return settle(next, m);
        },
        (err) => {
          const drop = (e: unknown) => {
            if (boots[lang] === next) delete boots[lang];
            throw e;
          };
          if (!opts.onBootFail) return drop(err);
          // The fallback's answer stays the boot result of lang: React renders again after a
          // suspend and calls boot(lang) each time, so a new promise here would load the chunk
          // again, fail, and suspend again, forever (the page would never hydrate). A fallback
          // that waits for a reload never settles, and keeping it stops a second load meanwhile.
          // Only a rejected fallback (the server) is dropped, so the next request tries again.
          return opts.onBootFail(lang, err).then((m) => settle(next, m), drop);
        },
      );
    boots[lang] = next;
    return next;
  }

  return { loaded: (lang) => loaded[lang], load, boot, cached: (lang) => promises[lang] !== undefined };
}

export type SwitchResult = "switched" | "stale" | "failed";

/**
 * Changes the language once its messages are loaded. wanted: the latest language asked for (a
 * slower load of an older choice must not win). A failed load keeps the current language and
 * does not save anything ("failed"; the caller shows an error).
 */
export async function switchLanguage<L extends string>(
  next: L,
  d: {
    load: (lang: L) => Promise<unknown>;
    wanted: { current: L };
    current: () => L;
    apply: (lang: L) => void;
    save?: (lang: L) => Promise<void>;
  },
): Promise<SwitchResult> {
  d.wanted.current = next;
  try {
    await d.load(next);
  } catch {
    if (d.wanted.current !== next) return "stale";
    d.wanted.current = d.current();
    return "failed";
  }
  if (d.wanted.current !== next) return "stale";
  d.apply(next);
  if (d.save) await d.save(next);
  return "switched";
}

/** Browser bits the first-render fallback needs (injected in tests). */
export type BootEnv = {
  /** sessionStorage get/set; null from get, or a throw from set, when there is no storage. */
  getFlag: () => string | null;
  setFlag: (v: string) => void;
  /** Saves the default language in the cookie; true when the cookie reads back (the server will see it). */
  saveDefaultLang: () => boolean;
  reload: () => void;
};

export type BootStep = "reload" | "fallback-reload" | "render-default";

/**
 * The page came from the server in lang, but its messages cannot load in the browser even after a
 * retry. Hydrating that HTML with other texts would be a hydration error, so:
 *  1. reload once (flag "<lang>" in sessionStorage, so it cannot loop);
 *  2. still failing: save the default language in the cookie and reload, so the server sends the
 *     page in the default language and hydration matches (flag "<lang>:fallback", which also lets
 *     the language picker say why);
 *  3. no storage or no cookie (nothing can stop a loop): render the default language's messages.
 *     React then reports one hydration mismatch and renders the page again in the browser; the
 *     page stays usable.
 */
export function bootStep(lang: string, env: BootEnv): BootStep {
  let flag: string | null = null;
  let storage = true;
  try {
    flag = env.getFlag();
  } catch {
    storage = false;
  }
  if (storage && flag !== lang && flag !== `${lang}:fallback`) {
    try {
      env.setFlag(lang);
      env.reload();
      return "reload";
    } catch {
      storage = false;
    }
  }
  if (flag !== `${lang}:fallback` && env.saveDefaultLang()) {
    try {
      env.setFlag(`${lang}:fallback`);
    } catch {
      // no storage: the cookie alone stops the loop (the next page is in the default language)
    }
    env.reload();
    return "fallback-reload";
  }
  return "render-default";
}

/**
 * A page booted in the default language. A "<lang>:fallback" flag has then done its job (stopped
 * the reload loop): clear it, or it would stay for the tab's life and make a later single failure
 * of lang skip the reload and cookie steps of bootStep. True when the flag was set, so the
 * language picker can say once why the page is in the default language.
 */
export function endBootFallback(env: { getFlag: () => string | null; clearFlag: () => void }): boolean {
  try {
    const flag = env.getFlag();
    if (!flag?.endsWith(":fallback")) return false;
    env.clearFlag();
    return true;
  } catch {
    return false; // no storage: no flag
  }
}
