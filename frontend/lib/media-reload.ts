// Stored audio (/uploads/...) needs the access cookie, which lives 15 minutes. An <audio> that
// loads (or seeks with a new Range request) after it expired gets 401, i.e. a media error.
// reloadAfterRenew renews the session once per element and source and loads it again at the
// same position. Pure (the renew call is passed in), so scripts/media-reload.test.mjs tests it.

export type ReloadableMedia = {
  src: string;
  currentSrc?: string;
  currentTime: number;
  load(): void;
  addEventListener(type: "loadedmetadata", fn: () => void, opts: { once: boolean }): void;
};

/** Returns reload(el): true when the session was renewed and el is loading again; false when
 * this source was already retried (a real error: missing file, no access) or renewing failed. */
export function createMediaReload(renew: () => Promise<boolean>): (el: ReloadableMedia) => Promise<boolean> {
  const retried = new WeakMap<object, string>();
  return async (el) => {
    const src = el.currentSrc || el.src;
    if (!src || retried.get(el) === src) return false;
    retried.set(el, src);
    if (!(await renew())) return false;
    const at = el.currentTime;
    el.load();
    // A load that worked clears the mark, so a later expiry (long lesson page) renews again;
    // a source that still fails never reaches loadedmetadata, so it is not retried in a loop.
    el.addEventListener(
      "loadedmetadata",
      () => {
        if (retried.get(el) === src) retried.delete(el);
        if (at > 0) el.currentTime = at;
      },
      { once: true },
    );
    return true;
  };
}
