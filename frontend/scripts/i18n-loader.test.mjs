// Lazy language loading (lib/i18n/loader.ts) with an injected loader: a failed chunk is never
// kept, a failed switch keeps the current language, the newest choice wins, and the first-render
// fallback reloads at most once before it switches to the default language.
// Run: node --experimental-strip-types --test scripts/i18n-loader.test.mjs (or npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { bootStep, createMessageStore, endBootFallback, switchLanguage } from "../lib/i18n/loader.ts";

const VI = { hi: "Xin chào" };
const EN = { hi: "Hello" };

// A loader whose answers the test controls: fail(n) makes the next n calls reject.
function fakeLoader() {
  const calls = [];
  let failures = 0;
  const pending = [];
  const loader = (lang) => {
    calls.push(lang);
    if (failures > 0) {
      failures--;
      return Promise.reject(new Error(`chunk ${lang} failed`));
    }
    if (loader.manual) return new Promise((resolve) => pending.push({ lang, resolve }));
    return Promise.resolve(EN);
  };
  loader.calls = calls;
  loader.fail = (n) => (failures = n);
  loader.manual = false;
  loader.pending = pending;
  return loader;
}

// The provider's setLang, without React.
function provider(store, start = "vi") {
  const state = { lang: start, saved: [] };
  const wanted = { current: start };
  const setLang = (next, sync = false) =>
    switchLanguage(next, {
      load: store.load,
      wanted,
      current: () => state.lang,
      apply: (l) => (state.lang = l),
      save: sync ? async (l) => void state.saved.push(l) : undefined,
    });
  return { state, setLang, wanted };
}

test("a rejected load is not cached: the language stays, nothing is saved, a retry succeeds", async () => {
  const loader = fakeLoader();
  const store = createMessageStore({ preloaded: { vi: VI }, loader });
  const { state, setLang, wanted } = provider(store);

  loader.fail(1);
  assert.equal(await setLang("en", true), "failed");
  assert.equal(state.lang, "vi", "the language did not switch");
  assert.deepEqual(state.saved, [], "saveLang was not called");
  assert.equal(wanted.current, "vi", "wanted is back on the shown language");
  assert.equal(store.cached("en"), false, "the failed promise was dropped");
  assert.equal(store.loaded("en"), undefined);

  // Choosing en again really loads it again.
  assert.equal(await setLang("en", true), "switched");
  assert.equal(state.lang, "en");
  assert.deepEqual(state.saved, ["en"]);
  assert.deepEqual(loader.calls, ["en", "en"]);
  assert.equal(store.loaded("en"), EN);
  assert.equal(store.cached("en"), true);
});

test("load never resolves to the default language on failure (it rejects)", async () => {
  const loader = fakeLoader();
  const store = createMessageStore({ preloaded: { vi: VI }, loader });
  loader.fail(1);
  await assert.rejects(store.load("en"), /chunk en failed/);
  const m = await store.load("en");
  assert.equal(m, EN);
});

test("a loaded language is one shared promise, already marked fulfilled for use()", async () => {
  const loader = fakeLoader();
  const store = createMessageStore({ preloaded: { vi: VI }, loader });
  assert.equal(store.load("vi").status, "fulfilled");
  assert.equal(store.load("vi").value, VI);
  const p = store.load("en");
  assert.equal(store.load("en"), p, "concurrent calls share one load");
  await p;
  assert.equal(p.status, "fulfilled");
  assert.equal(p.value, EN);
  assert.deepEqual(loader.calls, ["en"]);
});

test("race guard: vi -> en -> vi quickly ends on vi, even when en loads later", async () => {
  const loader = fakeLoader();
  loader.manual = true;
  const store = createMessageStore({ preloaded: { vi: VI }, loader });
  const { state, setLang } = provider(store);

  const toEn = setLang("en", true);
  const toVi = setLang("vi", true);
  assert.equal(await toVi, "switched");
  await new Promise((r) => setTimeout(r, 0)); // let the loader be called
  loader.pending[0].resolve(EN); // en arrives after the newer choice
  assert.equal(await toEn, "stale");
  assert.equal(state.lang, "vi");
  assert.deepEqual(state.saved, ["vi"], "only the newest choice is saved");
});

test("race guard: an older choice that fails after a newer one is not reported as an error", async () => {
  let reject;
  const loader = (lang) => (lang === "en" ? new Promise((_, r) => (reject = r)) : Promise.resolve(VI));
  const store = createMessageStore({ preloaded: { vi: VI }, loader });
  const { state, setLang, wanted } = provider(store);
  const toEn = setLang("en");
  assert.equal(await setLang("vi"), "switched");
  await new Promise((r) => setTimeout(r, 0));
  reject(new Error("late"));
  assert.equal(await toEn, "stale");
  assert.equal(state.lang, "vi");
  assert.equal(wanted.current, "vi");
  assert.equal(store.cached("en"), false);
});

test("boot retries once before giving up", async () => {
  const loader = fakeLoader();
  let failed = 0;
  const store = createMessageStore({ preloaded: { vi: VI }, loader, onBootFail: () => (failed++, Promise.resolve(VI)) });
  loader.fail(1);
  const m = await store.boot("en");
  assert.equal(m, EN, "the retry loaded it");
  assert.equal(failed, 0);
  assert.deepEqual(loader.calls, ["en", "en"]);
  assert.equal(store.boot("en").status, "fulfilled");
});

test("boot hands a double failure to onBootFail, and keeps its answer (no load loop on React's re-renders)", async () => {
  const loader = fakeLoader();
  const seen = [];
  const store = createMessageStore({ preloaded: { vi: VI }, loader, onBootFail: (lang) => (seen.push(lang), Promise.resolve(VI)) });
  loader.fail(2);
  const first = store.boot("en");
  const m = await first;
  assert.equal(m, VI);
  assert.deepEqual(seen, ["en"]);
  assert.equal(store.cached("en"), false, "the failed load itself is not kept");
  // React renders again after the suspend: every render must get the same fulfilled thenable.
  for (let i = 0; i < 5; i++) {
    const again = store.boot("en");
    assert.equal(again, first, "the same promise");
    assert.equal(again.status, "fulfilled");
    assert.equal(again.value, VI);
  }
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(loader.calls, ["en", "en"], "the chunk is not loaded again");
  assert.deepEqual(seen, ["en"], "the fallback ran once");
  // A switch (load, not boot) still tries the chunk again.
  assert.equal(await store.load("en"), EN);
  assert.equal(await store.boot("en"), EN, "once loaded, boot gives the real messages");
});

test("boot keeps a fallback that waits for a reload: later renders do not load again", async () => {
  const loader = fakeLoader();
  let fails = 0;
  const store = createMessageStore({ preloaded: { vi: VI }, loader, onBootFail: () => (fails++, new Promise(() => {})) });
  loader.fail(2);
  const first = store.boot("en");
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  assert.equal(store.boot("en"), first);
  assert.equal(first.status, undefined, "still pending (the reload replaces the page)");
  assert.deepEqual(loader.calls, ["en", "en"]);
  assert.equal(fails, 1);
});

test("boot drops a fallback that rejects (the server): the next request tries again", async () => {
  const loader = fakeLoader();
  const store = createMessageStore({ preloaded: { vi: VI }, loader, onBootFail: (_l, err) => Promise.reject(err) });
  loader.fail(2);
  await assert.rejects(store.boot("en"));
  assert.equal(await store.boot("en"), EN, "a later boot tries again");
});

// A fake browser for bootStep.
function env({ storage = true, cookie = true } = {}) {
  const e = { flag: null, reloads: 0, cookieLang: null };
  return Object.assign(e, {
    getFlag: () => {
      if (!storage) throw new Error("SecurityError");
      return e.flag;
    },
    setFlag: (v) => {
      if (!storage) throw new Error("SecurityError");
      e.flag = v;
    },
    saveDefaultLang: () => {
      if (cookie) e.cookieLang = "vi";
      return cookie;
    },
    reload: () => e.reloads++,
  });
}

test("bootStep: reload once, then save the default language and reload, then render the default", () => {
  const e = env();
  assert.equal(bootStep("en", e), "reload");
  assert.equal(e.flag, "en");
  assert.equal(e.cookieLang, null, "the first reload keeps the learner's choice");
  // The reloaded page fails again.
  assert.equal(bootStep("en", e), "fallback-reload");
  assert.equal(e.cookieLang, "vi", "the server will send the default language");
  assert.equal(e.flag, "en:fallback");
  assert.equal(e.reloads, 2);
  // Only if the server still sent en: no more reloads.
  assert.equal(bootStep("en", e), "render-default");
  assert.equal(e.reloads, 2);
});

test("bootStep without sessionStorage: no loop guard, so go straight to the cookie fallback", () => {
  const e = env({ storage: false });
  assert.equal(bootStep("en", e), "fallback-reload");
  assert.equal(e.reloads, 1);
});

test("bootStep without storage nor cookies: never reloads (no loop)", () => {
  const e = env({ storage: false, cookie: false });
  assert.equal(bootStep("en", e), "render-default");
  assert.equal(e.reloads, 0);
});

test("endBootFallback: the default-language page clears the fallback flag, so a later en failure reloads again", () => {
  const e = env();
  const flags = { getFlag: () => e.getFlag(), clearFlag: () => (e.flag = null) };
  bootStep("en", e);
  assert.equal(bootStep("en", e), "fallback-reload");
  assert.equal(e.flag, "en:fallback");
  // The reloaded page is in vi and boots: the flag has done its job.
  assert.equal(endBootFallback(flags), true, "the picker may say why, once");
  assert.equal(e.flag, null);
  assert.equal(endBootFallback(flags), false);
  // Later the learner is back on en and one chunk load fails twice (a short network blip):
  // the full ladder runs again (reload first), not the last-resort render in the default language.
  e.cookieLang = "en";
  assert.equal(bootStep("en", e), "reload");
  assert.equal(e.cookieLang, "en", "the learner's choice is kept on the first reload");
});

test("bootStep with a stale fallback flag left over (the old bug) skips to render-default: endBootFallback prevents it", () => {
  const e = env();
  e.flag = "en:fallback";
  assert.equal(bootStep("en", e), "render-default", "why the flag must not outlive the fallback page");
  const e2 = env();
  e2.flag = "en:fallback";
  endBootFallback({ getFlag: () => e2.getFlag(), clearFlag: () => (e2.flag = null) });
  assert.equal(bootStep("en", e2), "reload");
});

test("endBootFallback keeps a plain retry flag and survives blocked storage", () => {
  const e = env();
  e.flag = "en";
  assert.equal(endBootFallback({ getFlag: () => e.getFlag(), clearFlag: () => (e.flag = null) }), false);
  assert.equal(e.flag, "en");
  const blocked = env({ storage: false });
  assert.equal(endBootFallback({ getFlag: () => blocked.getFlag(), clearFlag: () => blocked.setFlag(null) }), false);
});
