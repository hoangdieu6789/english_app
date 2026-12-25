// Mic stream clean-up (no DOM here, so node tests can run it: scripts/mic-stream.test.mjs).

/** The part of a MediaStream this needs (a fake in tests). */
export type TrackStream = { getTracks(): { stop(): void }[] };

/** Stops every track, so the browser turns the mic (and its light) off. */
export function stopTracks(stream: TrackStream | null | undefined): void {
  stream?.getTracks().forEach((t) => {
    try {
      t.stop();
    } catch {
      // a track that cannot stop is already gone
    }
  });
}

/** The part of an AbortSignal this needs (a fake in tests). */
export type AbortLike = {
  aborted: boolean;
  reason?: unknown;
  addEventListener(type: "abort", fn: () => void): void;
  removeEventListener(type: "abort", fn: () => void): void;
};

function abortError(signal: AbortLike): unknown {
  return signal.reason ?? Object.assign(new Error("aborted"), { name: "AbortError" });
}

/**
 * Waits for p, but at most ms: then it rejects with onTimeout(). It also rejects at once when
 * signal aborts. Used for AudioContext.resume(), which never settles in some browsers when it
 * is not called from a click (the page would wait for ever with the mic on).
 */
export function settleWithin<T>(p: Promise<T>, ms: number, onTimeout: () => Error, signal?: AbortLike): Promise<T> {
  if (signal?.aborted) return Promise.reject(abortError(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => done(() => reject(abortError(signal!)));
    const timer = setTimeout(() => done(() => reject(onTimeout())), ms);
    function done(fn: () => void) {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn();
    }
    signal?.addEventListener("abort", onAbort);
    p.then(
      (v) => done(() => resolve(v)),
      (e) => done(() => reject(e)),
    );
  });
}

/** Runs setup with the mic already open. When setup throws, release runs first (for example
 * to close the AudioContext), then the tracks stop, then the error is passed on: a failed
 * start must not leave the mic on. */
export async function setUpOrRelease<T>(stream: TrackStream, setup: () => T | Promise<T>, release?: () => void): Promise<T> {
  try {
    return await setup();
  } catch (err) {
    try {
      release?.();
    } catch {
      // the first error is the one that matters
    }
    stopTracks(stream);
    throw err;
  }
}
