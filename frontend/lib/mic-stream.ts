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
